"""
Rings show controller: triggers with RFID interaction, then songs.

Cycle (the live show opens with the first song of the order, then step 1)
  1. Trigger phase (PHASE_SECONDS): a trigger from TRIGGER_LIST plays and RFID is
     live (boxes show "ready").
  2. No interaction: when the phase ends, the next song in the order plays (skipping
     it if it is the song that just played), then after a dark pause of SONG_GAP_SECONDS
     the next trigger starts. Each song has a chance (control page): when its turn comes it
     plays with that chance, otherwise the order goes on to the next song (which rolls its own).
  3. First chip (A): agent (AGENT_SONG) plays at once and A is remembered. Until agent ends plus
     SECOND_CHIP_GRACE seconds, a different chip (B) may be tapped (boxes show a
     rainbow). More taps of A do nothing. The trigger phase clock is paused while
     agent plays.
  4. Second chip (B != A) in time: agent is cut, an agent_story (one of
     STORY_SONGS, at random) plays (boxes show confetti), then the song picked for the pair (A, B) from PAIR_SONGS
     (boxes off), then the next trigger.
  5. No second chip in time: A is forgotten and the trigger we were on resumes with
     the time it had left.
  RFID is ignored while agent_story or a song plays, and in the pause after a song.
  Special chip (SPECIAL_UIDS) as a first chip: SPECIAL_AUDIO plays (boxes confetti, trigger clock paused, chips
    ignored), then the trigger goes on with its time left. As a second chip it pairs like any chip.
  Chip taps: every tap is a row in TAPS_FILE (CSV: time, uid, box, result, detail, show mode, data, special), never
    reset; every pair one in PAIRS_FILE (time, chip A, chip B, song), listed on the page. Counters (taps, different
    chips, per result, special chips, song plays and those for a pair) are kept in STATS_FILE until reset on the page.

Brightness: the rings take the retained MQTT "brightness" topic ({"global_brightness": 0-1}; 0.1 until one comes).
  The control page's slider sets it, and when let go also sets the retained "manual_brightness" topic, which Home
  Assistant's Brightness slider follows. A move of Home Assistant's slider (published on manual_brightness) is passed
  on to "brightness" (this script is the relay, as rings_of_power.py and brightness_control.py were). The broker keeps
  no retained messages over a restart, so the level is also kept in SETTINGS_FILE and published at start when the
  broker has none.

Control page (http://<pi>:SHOW_UI_PORT/): shows what plays and the next song.
  Play now: during a trigger phase (or the pause after a song), ends it and plays the next song at once.
  Stop: a song stops and the next trigger starts (so does the pause after a song); agent / agent_story stop and the
    trigger we were on resumes (chip and pair song dropped).
  Next song: pick any song to play next; it plays for sure (its chance doesn't apply, even 0); the order continues
    after it.
  Chance per song (CHANCE_STEPS, 0-100 %): how likely the song plays when its turn comes in the order. 0 = off: left
    out of the order. The next song is rolled ahead, so the page shows what will really play; changing a chance or
    the order rolls again. A song that is playing when set to 0 plays on.
  Order: drag the songs to reorder them; the order goes on from the song that was next.
  Pause: the show lets go of the rings, for working on other things without killing the script. Nothing is sent
    (no triggers, no songs, no re-send when the trigger topic goes empty), chips are ignored and the boxes go off;
    what plays goes on until something else replaces it. The page shows what the rings play meanwhile. Resume starts
    a trigger phase (the next one if a song was cut); Play now while paused plays the next song. Settings still work.
  Volume: the Pi's sound card volume (amixer -M, VOLUME_CARD / VOLUME_CONTROL: the HiFiBerry DAC's Digital control,
    which wavplayeralsa plays through) and mute. Set from the page, it is applied again when the script starts.
  Brightness: see above.
  Audio buttons (PAGE_AUDIOS): play one now, between songs (not during agent_story, a song or the pause after it).
    It drops a chip waiting for a second one; the trigger clock waits for it (the phase end doesn't cut it); a chip
    cuts it as it would a trigger; then the trigger goes on with its time left.
  Phase time (PHASE_STEPS): the trigger phase's length; the phase going on takes it too, counted from its start.
  Last chip tapped, the pairs, the counters (reset button) and how long the show has run.
  Order, chances, pause, volume, brightness and the phase time are kept in SETTINGS_FILE across restarts (SONG_ORDER is the default order), so
  a paused show stays paused after a restart or a reboot.

Pair -> song uses rendezvous hashing over the two chip UIDs (order-independent), over PAIR_SONGS (the chances
don't apply): a pair always gets the same song, pairs spread evenly over the songs, and adding a song later only
moves about 1/n of the pairs to it.

Song ends are read from the trigger service's retained MQTT "trigger" topic: the
song's name while it plays, {} once it has ended.

Usage
  python scripts/rings_show.py                 # run the show (Ctrl+C to quit)
  python scripts/rings_show.py --selftest      # run the scenario tests, no network
  TRIGGER_SERVICE_URL / MQTT_BROKER / SHOW_UI_PORT env vars override the defaults.
"""

import csv
import hashlib
import json
import os
import queue
import random
import re
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# --- show configuration -------------------------------------------------------

TRIGGER_LIST = ["background", "background2", "background3"]
SONG_ORDER = ["el_jaguar", "loop", "aladdin", "alor", "inequal", "jamaican_bam_bam", "buttons", "shemesh", "children"]
PAIR_SONGS = list(SONG_ORDER)  # the songs a pair of chips can get, evenly (its own list; for now all the songs)
CHANCE_STEPS = (0, 10, 25, 50, 75, 100)   # the chances the control page offers, in %
ORDER_ROLL_PASSES = 20        # rounds of the order to roll through before playing the first song on regardless
PHASE_SECONDS = 3 * 60       # the phase time at first; the control page sets it (saved with the settings)
PHASE_STEPS = (60, 90, 120, 180, 300)  # the page's choices; set_phase_seconds takes PHASE_MIN-PHASE_MAX
PHASE_MIN, PHASE_MAX = 60, 300
AGENT_SONG = "agent1"
STORY_SONGS = ["agent_story1", "agent_story2"]   # one picked at random per second chip
# Special chips (SPECIAL_UIDS; rings_mission.py takes this list too): SPECIAL_AUDIO plays for them. UIDs as the box
# sends them (lowercase hex, e.g. "a1b2c3d4"); case, spaces and colons don't matter.
SPECIAL_AUDIO = "br26_sheep"
SPECIAL_UIDS = {
    "58:9A:F0:03", "90:CD:65:70", "90:1C:63:70", "FB:8B:F7:3C", "64:C2:65:70", "87:52:62:70",
    "9D:FC:F0:03", "76:E8:62:70", "45:E5:61:70", "97:D2:F0:03", "E8:A1:F6:3C", "53:BB:62:70",
    "83:42:62:70", "0E:6F:62:70", "5C:3D:62:70", "FA:99:F0:03", "FE:15:F0:03", "A8:C7:F6:3C",
    "2A:A7:62:70", "F3:15:62:70", "A5:ED:62:70", "8E:83:62:70",
}
PAGE_AUDIOS = [AGENT_SONG] + STORY_SONGS + [SPECIAL_AUDIO]  # the control page's audio buttons (between songs)
SECOND_CHIP_GRACE = 10.0      # seconds after agent ends to tap the second chip
SONG_START_TIMEOUT = 20.0     # a song that never shows up on the trigger topic counts as ended
SONG_GAP_SECONDS = 3.0        # dark pause after a song before the next trigger starts
TRIGGER_RESEND_GUARD = 3.0    # don't re-send a trigger more often than this

TRIGGER_SERVICE_URL = os.environ.get("TRIGGER_SERVICE_URL", "http://localhost:8083")
MQTT_BROKER = os.environ.get("MQTT_BROKER", "localhost")
MQTT_TRIGGER_TOPIC = "trigger"
MQTT_RFID_TOPIC = "sensors/rfid"
MQTT_BRIGHTNESS_TOPIC = "brightness"                # what the rings take
MQTT_MANUAL_BRIGHTNESS_TOPIC = "manual_brightness"  # Home Assistant's slider (both ways)
BRIGHTNESS_FIELD = "global_brightness"
BRIGHTNESS_SAVE_AFTER = 2.0   # seconds the brightness has to stay put before it is written to SETTINGS_FILE
NUM_BOXES = 3  # box1-3
DEVICE_QUIET_SECONDS = 20  # rings report every 5 s; this long without a report shows them as quiet
SHOW_UI_PORT = int(os.environ.get("SHOW_UI_PORT", "8090"))
SETTINGS_FILE = os.environ.get("SHOW_SETTINGS_FILE", os.path.expanduser("~/rings_show_settings.json"))
TAPS_FILE = os.environ.get("SHOW_TAPS_FILE", os.path.expanduser("~/rings_show_taps.csv"))      # every tap, never reset
STATS_FILE = os.environ.get("SHOW_STATS_FILE", os.path.expanduser("~/rings_show_stats.json"))   # the counters
PAIRS_FILE = os.environ.get("SHOW_PAIRS_FILE", os.path.expanduser("~/rings_show_pairs.csv"))    # every pair
PAIRS_SHOWN = 50  # the latest pairs listed on the control page
# the on/off list from before the chances: its songs start at 0 % when there is no SETTINGS_FILE yet
DISABLED_FILE = os.environ.get("SHOW_DISABLED_FILE", os.path.expanduser("~/rings_show_disabled.json"))
# the volume knob: the songs play through ALSA card 0 (HiFiBerry DAC+), whose hardware volume is "Digital"
VOLUME_CARD = os.environ.get("SHOW_VOLUME_CARD", "0")
VOLUME_CONTROL = os.environ.get("SHOW_VOLUME_CONTROL", "Digital")
VOLUME_REFRESH_SECONDS = 3.0  # re-read the volume this often (it can be changed outside the page, e.g. alsamixer)

# Box LEDs (esp32-Kivsee-box/include/LED_control.h): master_state 0 = off, 1 = confetti
# (random warm sparkles), 2 = color: color 1-5 solid hue with a chasing glow, color > 127
# = rainbow with white sparkles. Looks per stage:
#   ready     trigger phase, RFID live: solid color, changes with the trigger
#   rainbow   after chip A (agent + wait): invites the second chip
#   confetti  second chip, agent_story
#   off       songs
BOX_OFF, BOX_PATTERN, BOX_COLOR = 0, 1, 2
# Ready colors cycled per trigger: red, blue, purple. Some box pixels have a dead green
# LED, so yellow (2) and green (3) show red/blue dots there; these hues barely use green.
BOX_READY_COLORS = (1, 4, 5)
BOX_RAINBOW_COLOR = 128


def log(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def pick_song(chip_a, chip_b, songs):
    """Song for a pair of chips: rendezvous hashing, independent of tap order."""
    pair = "|".join(sorted([str(chip_a), str(chip_b)]))
    return max(songs, key=lambda s: hashlib.sha256(f"{pair}|{s}".encode()).digest())


def _read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def load_settings(path, disabled_path=None):
    """(order, chances) from the control page: the song order (SONG_ORDER's songs; any missing are added at the end)
    and each song's chance in % (100 for a song not in the file). With no settings file yet, the songs of the old
    on/off file (disabled_path) start at 0. Stale names and bad values are dropped."""
    order = list(SONG_ORDER)
    chances = {s: 100 for s in SONG_ORDER}
    saved = _read_json(path)
    if isinstance(saved, dict):
        if isinstance(saved.get("order"), list):
            names = [x for x in saved["order"] if x in chances]
            names = list(dict.fromkeys(names))
            order = names + [x for x in SONG_ORDER if x not in names]
        for song, chance in (saved.get("chances") if isinstance(saved.get("chances"), dict) else {}).items():
            if song in chances and isinstance(chance, (int, float)) and not isinstance(chance, bool):
                chances[song] = int(max(0, min(100, chance)))
    elif disabled_path:
        off = _read_json(disabled_path)
        for song in off if isinstance(off, list) else []:
            if song in chances:
                chances[song] = 0
    if not any(chances.values()):
        chances = {s: 100 for s in SONG_ORDER}  # never leave the show with nothing to play
    return order, chances


def load_saved(path):
    """The rest of the settings file: {"paused": bool, "volume": {"percent", "muted"}, "brightness": 0-1}, the keys
    that are there."""
    saved = _read_json(path)
    out = {}
    if isinstance(saved, dict):
        if isinstance(saved.get("paused"), bool):
            out["paused"] = saved["paused"]
        v = saved.get("volume")
        if isinstance(v, dict) and isinstance(v.get("percent"), int) and not isinstance(v.get("percent"), bool) \
                and 0 <= v["percent"] <= 100:
            out["volume"] = {"percent": v["percent"], "muted": v.get("muted") is True}
        b = saved.get("brightness")
        if isinstance(b, (int, float)) and not isinstance(b, bool) and 0 <= b <= 1:
            out["brightness"] = b
        for key in ("phase_seconds", "story_chance"):  # numbers the caller checks the range of
            v = saved.get(key)
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                out[key] = v
    return out


def save_settings(path, order, chances, **extra):
    """Write the order and chances, and the extra keys that aren't None (paused, volume)."""
    data = {"order": order, "chances": chances}
    data.update({k: v for k, v in extra.items() if v is not None})
    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=1)
        os.replace(tmp, path)
    except OSError as e:
        log(f"could not save the song order and chances: {e}")


# --- chip taps: special chips, counters and CSV logs (rings_mission.py uses these too) ---

def uid_key(uid):
    """A UID as the box sends it: lowercase hex, no spaces or colons."""
    return "".join(c for c in str(uid).lower() if c not in " :-")


def is_special(uid, special_uids=()):
    """A special chip: its UID is in special_uids (any case, spaces or colons)."""
    return uid_key(uid) in {uid_key(u) for u in special_uids}


def _stamp(t):
    return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(t))


class TapStats:
    """The counters: total taps, unique chips, taps per result, taps by special chips (and which), and plays per song
    (the plays a chip flow brought, a win or a pair, counted apart too in song_wins), since `since` (epoch seconds).
    Saved to path on every change (kept over restarts) until reset from the control page. path None: in memory only."""

    def __init__(self, path=None, clock=time.time):
        self.path, self.clock = path, clock
        self._fresh()
        saved = _read_json(path) if path else None
        if isinstance(saved, dict):
            try:
                self.since = float(saved.get("since", self.since))
                self.taps = int(saved.get("taps", 0))
                self.counts = {str(k): int(v) for k, v in (saved.get("counts") or {}).items()}
                self.chips = set(str(x) for x in saved.get("chips") or [])
                self.songs = {str(k): int(v) for k, v in (saved.get("songs") or {}).items()}
                self.song_wins = {str(k): int(v) for k, v in (saved.get("song_wins") or {}).items()}
                self.special_taps = int(saved.get("special_taps", 0))
                self.special_chips = set(str(x) for x in saved.get("special_chips") or [])
            except (TypeError, ValueError):
                log(f"tap counters in {path} unreadable: starting from zero")
                self._fresh()

    def _fresh(self):
        self.since, self.taps, self.counts, self.chips = self.clock(), 0, {}, set()
        self.songs, self.song_wins = {}, {}  # plays per song, and those a chip flow brought (a win, a pair)
        self.special_taps, self.special_chips = 0, set()  # taps by special chips (any result), and which ones

    def record_song(self, song, winner=False):
        self.songs[song] = self.songs.get(song, 0) + 1
        if winner:
            self.song_wins[song] = self.song_wins.get(song, 0) + 1
        self.save()

    def record(self, result, uid, special=False):
        self.taps += 1
        self.counts[result] = self.counts.get(result, 0) + 1
        self.chips.add(uid)
        if special:
            self.special_taps += 1
            self.special_chips.add(uid)
        self.save()

    def reset(self):
        self._fresh()
        self.save()

    def view(self):
        return {"since": self.since, "taps": self.taps, "chips": len(self.chips), "counts": dict(self.counts),
                "songs": dict(self.songs), "song_wins": dict(self.song_wins), "special_taps": self.special_taps,
                "special_chips": len(self.special_chips)}

    def save(self):
        if not self.path:
            return
        try:
            tmp = self.path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"since": self.since, "taps": self.taps, "counts": self.counts, "chips": sorted(self.chips),
                           "songs": self.songs, "song_wins": self.song_wins, "special_taps": self.special_taps,
                           "special_chips": sorted(self.special_chips)}, f, indent=1)
            os.replace(tmp, self.path)
        except OSError as e:
            log(f"could not save the tap counters: {e}")


class CsvLog:
    """A CSV file rows are appended to, with a header (FIELDS). A file from before the last columns gets them on the
    first write (empty for the old rows). path None: no file."""
    FIELDS = ()

    def __init__(self, path=None, clock=time.time):
        self.path, self.clock = path, clock
        self.checked = False

    def _upgrade(self):
        self.checked = True
        try:
            with open(self.path, encoding="utf-8", newline="") as f:
                rows = list(csv.reader(f))
        except OSError:
            return
        if not rows or len(rows[0]) >= len(self.FIELDS) or rows[0] != list(self.FIELDS[:len(rows[0])]):
            return
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            w.writerow(self.FIELDS)
            w.writerows(r + [""] * (len(self.FIELDS) - len(r)) for r in rows[1:])
        os.replace(tmp, self.path)
        log(f"{self.path}: columns {', '.join(self.FIELDS[len(rows[0]):])} added")

    def _append(self, row):
        if not self.path:
            return
        if not self.checked:
            try:
                self._upgrade()
            except OSError as e:
                log(f"could not upgrade {self.path}: {e}")
        try:
            new = not os.path.exists(self.path) or os.path.getsize(self.path) == 0
            with open(self.path, "a", encoding="utf-8", newline="") as f:
                w = csv.writer(f)
                if new:
                    w.writerow(self.FIELDS)
                w.writerow(row)
        except OSError as e:
            log(f"could not write {self.path}: {e}")

    def _read(self):
        """The rows as dicts (for reading a log back at start)."""
        if not self.path or not os.path.exists(self.path):
            return []
        try:
            with open(self.path, encoding="utf-8", newline="") as f:
                return list(csv.DictReader(f))
        except (OSError, csv.Error) as e:
            log(f"could not read {self.path}: {e}")
            return []


class TapLog(CsvLog):
    """Every chip tap: time (local, ms), uid, box, result (TAP_RESULTS), detail, show_mode, data (the chip's data
    block as the box read it, hex; empty if it couldn't), special (1 for a chip on the special list). Never reset."""
    FIELDS = ("time", "uid", "box", "result", "detail", "show_mode", "data", "special")

    def write(self, uid, box, result, detail, mode, data=None, special=False):
        t = self.clock()
        self._append((_stamp(t) + f".{int(t % 1 * 1000):03d}", uid, box or "", result, detail, mode, data or "",
                      "1" if special else ""))


class PairLog(CsvLog):
    """Every pair: time (local), chip_a (the first chip), chip_b, song. Never cleared; read back at start so the page
    can list the latest PAIRS_SHOWN."""
    FIELDS = ("time", "chip_a", "chip_b", "song")

    def __init__(self, path=None, clock=time.time):
        super().__init__(path, clock)
        self.pairs = [{"time": r.get("time", ""), "a": r["chip_a"], "b": r.get("chip_b", ""), "song": r.get("song", "")}
                      for r in self._read() if r.get("chip_a")]  # oldest first

    def write(self, a, b, song):
        pair = {"time": _stamp(self.clock()), "a": a, "b": b, "song": song}
        self.pairs.append(pair)
        self._append((pair["time"], a, b, song))


# --- the show state machine (no I/O: actions are injected, time is passed in) ---

# What the show did with a tap (the tap log's result column and the counters):
#   agent     the first chip: agent plays                    pair      a second chip: agent_story, then the pair song
#   same_chip the first chip again (does nothing)            special   a special chip: SPECIAL_AUDIO
#   ignored   not taken (detail: why)
TAP_RESULTS = ("agent", "pair", "same_chip", "special", "ignored")


class Show:
    def __init__(self, actions, now, start_with_song=False, chances=None, order=None, rng=None, paused=False,
                 stats=None, taplog=None, pairlog=None, phase_seconds=PHASE_SECONDS):
        self.a = actions
        self.stats = stats or TapStats()
        self.taplog = taplog or TapLog()
        self.pairlog = pairlog or PairLog()
        self.phase_seconds = phase_seconds
        self.started = now
        self.last_chip = None  # (uid, when): the last chip tapped, taken or ignored (for the control page)
        self.tap = None        # (result, detail) of the tap being handled
        # the song order and each song's chance in % (control page); 0 = off
        self.order = list(order) if order and sorted(order) == sorted(SONG_ORDER) else list(SONG_ORDER)
        self.chances = {s: 100 for s in SONG_ORDER}
        self.chances.update({s: c for s, c in (chances or {}).items() if s in self.chances})
        self.rng = rng or random.Random()
        self._roll = None                # (key, (song, order_idx after it)): the next order song, rolled ahead
        # trigger | agent | story | song | gap (dark pause after a song) | paused | special (a special chip's audio)
        # | audio (one played from the control page)
        self.mode = "trigger"
        self.gap_until = None            # when the pause after a song ends
        self.trig_idx = 0
        self.phase_left = phase_seconds  # seconds left in the current trigger phase
        self.phase_since = None          # when the phase clock last (re)started; None = paused
        self.order_idx = 0               # where the order goes on: the next song in self.order
        self.next_pick = None            # song picked on the control page to play next
        self.last_song = None
        self.chip_a = None               # first chip, waiting for a second one
        self.window_until = None         # second-chip deadline once agent has ended
        self.pair_song = None            # song to play after agent_story
        self.pair_chips = None           # the chips that picked it
        self.expect = None               # song we started and are watching
        self.expect_seen = False
        self.expect_since = 0.0
        self.last_trigger_sent = -1e9
        self.on_air = None               # what the trigger topic says the rings play (whoever started it)
        if paused:
            # paused (kept from before a restart): send nothing; resume starts the first trigger
            self.mode = "paused"
            self._boxes("off")
            log("show paused (resume on the control page)")
        elif start_with_song:
            # the song's end advances trig_idx, so start one before the first trigger
            self.trig_idx = -1
            self.phase_since = None
            self._play(now, self._next_order_song(), "song")
        else:
            self._start_trigger(now, fresh=True)

    # -- helpers --
    def trigger_name(self):
        return TRIGGER_LIST[self.trig_idx % len(TRIGGER_LIST)]

    def _box_color(self):
        return BOX_READY_COLORS[self.trig_idx % len(BOX_READY_COLORS)]

    def _boxes(self, look):
        if look == "ready":
            self.a.boxes(BOX_COLOR, self._box_color())
        elif look == "rainbow":
            self.a.boxes(BOX_COLOR, BOX_RAINBOW_COLOR)
        elif look == "confetti":
            self.a.boxes(BOX_PATTERN, self._box_color())
        else:
            self.a.boxes(BOX_OFF, self._box_color())

    def _phase_elapsed(self, now):
        return 0.0 if self.phase_since is None else now - self.phase_since

    def _pause_phase(self, now):
        self.phase_left -= self._phase_elapsed(now)
        self.phase_since = None

    def _start_trigger(self, now, fresh):
        if fresh:
            self.phase_left = self.phase_seconds
        self.mode = "trigger"
        self.expect = None
        self.phase_since = now
        self.last_trigger_sent = now
        self.a.trigger(self.trigger_name())
        self._boxes("rainbow" if self.chip_a else "ready")
        log(f"trigger '{self.trigger_name()}' ({self.phase_left:.0f}s left in phase)")

    def _play(self, now, song, mode, pair=False):
        """pair: the pair's song (counted apart too)."""
        self.mode = mode
        self.expect, self.expect_seen, self.expect_since = song, False, now
        self._boxes({"agent": "rainbow", "story": "confetti", "special": "confetti", "audio": "ready"}.get(mode, "off"))
        ok = self.a.play_song(song)
        log(f"{mode}: playing '{song}'" + ("" if ok else " (FAILED to start)"))
        if not ok:
            self._song_ended(now, song)
        elif mode == "song":
            self.stats.record_song(song, pair)

    def _enabled_songs(self):
        """Songs with a chance above 0, in order."""
        return [s for s in self.order if self.chances[s] > 0]

    def _pair_song(self):
        return pick_song(*self.pair_chips, PAIR_SONGS)

    def _recent_song(self):
        """The song the next order song must not repeat: the one playing (or the pair song about to), else the
        one that played last. Taken this way, a song ending doesn't change it, so the roll stays."""
        if self.mode == "song" and self.expect:
            return self.expect
        if self.mode == "story" and self.pair_song:
            return self.pair_song
        return self.last_song

    def _roll_order(self, recent):
        """(song, order_idx after it): from order_idx on, each song in turn plays with its chance. Off songs and
        the recent one (unless it is the only one on) are passed over. If no roll comes up for many rounds, the
        first song that may play does."""
        enabled = self._enabled_songs()
        n = len(self.order)
        fallback = None
        for k in range(ORDER_ROLL_PASSES * n):
            song = self.order[(self.order_idx + k) % n]
            if song not in enabled or (song == recent and len(enabled) > 1):
                continue
            fallback = fallback or (song, (self.order_idx + k + 1) % n)
            if self.rng.random() * 100 < self.chances[song]:
                return song, (self.order_idx + k + 1) % n
        return fallback or (enabled[0], (self.order.index(enabled[0]) + 1) % n)

    def _peek_order_song(self):
        """(next song, order_idx after it), without advancing. Rolled once and kept until something it depends
        on changes (the place in the order, the order, the recent song, the chances). A picked song plays for sure."""
        if self.next_pick is not None:
            return self.next_pick, (self.order.index(self.next_pick) + 1) % len(self.order)
        recent = self._recent_song()
        key = (self.order_idx, tuple(self.order), recent, tuple(self.chances[s] for s in SONG_ORDER))
        if self._roll is None or self._roll[0] != key:
            self._roll = (key, self._roll_order(recent))
        return self._roll[1]

    def _next_order_song(self):
        song, self.order_idx = self._peek_order_song()
        self.next_pick = None
        self._roll = None
        return song

    def _forget_chip(self):
        self.chip_a = None
        self.window_until = None

    # -- events --
    def on_chip(self, now, uid, box=None, data=None):
        """One tap = one message (the box halts the chip after reading it). data: the chip's data block (hex), or None.
        Each tap goes to the tap log and the counters, with what the show did with it (TAP_RESULTS)."""
        uid = str(uid)
        mode = self.mode
        special = is_special(uid, SPECIAL_UIDS)
        self.tap = None
        self.last_chip = (uid, now)
        self._on_chip(now, uid, special)
        result, detail = self.tap or ("unknown", "")
        self.stats.record(result, uid, special)
        self.taplog.write(uid, box, result, detail, mode, data, special)

    def _tap(self, result, detail=""):
        self.tap = (result, detail)

    def _on_chip(self, now, uid, special):
        if self.mode in ("story", "song", "gap", "paused", "special"):
            why = {"gap": "pause after a song", "paused": "show paused",
                   "special": "special audio playing"}.get(self.mode, self.mode + " playing")
            log(f"chip {uid} ignored ({why})")
            self._tap("ignored", why)
            return
        if self.chip_a is None and special:
            # a special chip (not as a second chip, where it pairs like any chip): its audio, trigger clock paused
            log(f"special chip {uid}: '{SPECIAL_AUDIO}'")
            self._tap("special", SPECIAL_AUDIO)
            self._pause_phase(now)
            self._play(now, SPECIAL_AUDIO, "special")
            return
        if self.chip_a is None:
            # first chip: agent now, trigger clock paused
            self.chip_a = uid
            self.window_until = None
            self._pause_phase(now)
            log(f"first chip {uid}")
            self._tap("agent")
            self._play(now, AGENT_SONG, "agent")
            return
        if uid == self.chip_a:
            log(f"chip {uid} is the first chip again, waiting for a different one")
            self._tap("same_chip")
            return
        # second chip: agent_story, then the pair's song
        self.pair_chips = (self.chip_a, uid)
        self.pair_song = self._pair_song()
        log(f"second chip {uid}: pair ({self.chip_a}, {uid}) -> '{self.pair_song}'")
        self._tap("pair", self.pair_song)
        self.pairlog.write(self.chip_a, uid, self.pair_song)
        self._forget_chip()
        if self.mode == "trigger":
            self._pause_phase(now)
        self._play(now, random.choice(STORY_SONGS), "story")

    def on_trigger_status(self, now, name):
        """name = trigger_name on the 'trigger' topic, or None for {}."""
        self.on_air = name
        if self.expect is not None:
            if name == self.expect:
                self.expect_seen = True
            elif self.expect_seen:
                self._song_ended(now, self.expect)
            return
        if self.mode == "trigger" and name is None and now - self.last_trigger_sent > TRIGGER_RESEND_GUARD:
            log("trigger topic went empty during a trigger phase, re-sending")
            self.last_trigger_sent = now
            self.a.trigger(self.trigger_name())

    def _song_ended(self, now, song):
        played = self.expect_seen
        self.expect = None
        if self.mode == "agent":
            # agent finished without a second chip: resume the trigger, keep the window open a bit
            self.window_until = now + SECOND_CHIP_GRACE
            log(f"agent ended, waiting {SECOND_CHIP_GRACE:.0f}s more for a second chip")
            self._start_trigger(now, fresh=False)
        elif self.mode in ("special", "audio"):
            # a special chip's audio or one from the page: back to the trigger we were on, with its time left
            self._start_trigger(now, fresh=False)
        elif self.mode == "story":
            song, self.pair_song = self.pair_song, None
            self._play(now, song, "song", pair=True)
        elif self.mode == "song":
            self.last_song = song
            self.trig_idx += 1
            if played and SONG_GAP_SECONDS > 0:
                # a dark pause (the rings cleared when the song ended) before the next trigger
                self.mode = "gap"
                self.gap_until = now + SONG_GAP_SECONDS
                log(f"'{song}' ended, {SONG_GAP_SECONDS:.0f}s pause")
            else:
                self._start_trigger(now, fresh=True)

    # -- control page --
    def play_now(self, now):
        """Cut the trigger phase (or the pause after a song) and play the next song. Only between songs, or while
        paused (which ends the pause)."""
        if self.mode not in ("trigger", "gap", "paused"):
            return False, f"not between songs ({self.mode} playing)"
        if self.mode in ("gap", "paused"):
            self.trig_idx -= 1  # the song's end moves the rotation on again
        self._forget_chip()
        self.phase_since = None
        song = self._next_order_song()
        log(f"play now: '{song}' (control page)")
        self._play(now, song, "song")
        return True, f"playing {song}"

    def stop(self, now):
        """Stop what plays: a song goes on to the next trigger; agent or agent_story go back
        to the trigger we were on, with its time left, dropping the chip and the pair song."""
        if self.mode == "trigger":
            return False, "nothing playing"
        if self.mode == "paused":
            return False, "the show is paused"
        if self.mode == "gap":
            log("pause after the song skipped (control page)")
            self._start_trigger(now, fresh=True)
            return True, "pause skipped"
        song = self.expect
        log(f"stop '{song}' (control page)")
        self.expect = None
        self.pair_song = None
        self._forget_chip()
        if self.mode == "song":
            self.last_song = song
            self.trig_idx += 1
            self._start_trigger(now, fresh=True)
        else:
            self._start_trigger(now, fresh=False)
        return True, f"stopped {song}"

    def pause(self, now):
        """Let go of the rings: send nothing until resume. What plays goes on (the show doesn't watch it any more);
        a chip and a pair song are dropped. trig_idx stays on the trigger to resume with: the next one if a song
        was cut (it counts as played), the same one if a trigger, agent or agent_story was."""
        if self.mode == "paused":
            return False, "already paused"
        if self.mode == "song" and self.expect:
            self.last_song = self.expect
            self.trig_idx += 1
        self.expect = None
        self.pair_song = None
        self._forget_chip()
        self.phase_since = None
        self.gap_until = None
        self.mode = "paused"
        self._boxes("off")
        log("show paused (control page)")
        return True, "paused"

    def resume(self, now):
        """Back to the show: a trigger phase with a full phase."""
        if self.mode != "paused":
            return False, "not paused"
        log("show resumed (control page)")
        self._start_trigger(now, fresh=True)
        return True, "resumed"

    def play_audio(self, name, now):
        """Play one of PAGE_AUDIOS now, between songs (a trigger phase, agent, a special chip's audio or another page
        audio; not during agent_story, a song or the pause after it). It drops a chip waiting for a second one, the
        trigger clock is paused while it plays (so the phase end doesn't cut it), and a chip cuts it as it would a
        trigger. When it ends, the trigger we were on goes on with its time left."""
        if not isinstance(name, str) or name not in PAGE_AUDIOS:
            return False, f"not an audio: {name}"
        if self.mode not in ("trigger", "agent", "special", "audio"):
            return False, {"story": "agent_story is playing", "song": "a song is playing",
                           "gap": "the pause after a song", "paused": "the show is paused"}.get(self.mode, self.mode)
        if self.chip_a:
            log(f"chip {self.chip_a} dropped: '{name}' from the control page")
        self._forget_chip()
        if self.mode == "trigger":
            self._pause_phase(now)
        log(f"play '{name}' (control page)")
        self._play(now, name, "audio")
        if self.mode != "audio":
            return False, f"{name} did not start"
        return True, f"playing {name}"

    def set_phase_seconds(self, seconds, now):
        """The trigger phase time. The phase going on now takes it too, counted from its start: if that time has
        passed, the song comes next (at once in a trigger phase; after agent or an audio, when it ends)."""
        if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or not PHASE_MIN <= seconds <= PHASE_MAX:
            return False, f"the phase time has to be {PHASE_MIN}-{PHASE_MAX} s"
        seconds = int(seconds)
        if self.mode in ("trigger", "agent", "special", "audio"):  # a phase going on (its clock may be paused)
            left = self.phase_left - self._phase_elapsed(now)
            self.phase_left = left + seconds - self.phase_seconds
            if self.phase_since is not None:
                self.phase_since = now
        self.phase_seconds = seconds
        log(f"phase time set to {seconds}s (control page)")
        self.tick(now)
        return True, f"phase: {seconds // 60}:{seconds % 60:02d}"

    def reset_stats(self, now):
        """Zero the tap and song play counters (the tap log and the pair list keep everything)."""
        before = self.stats.taps
        self.stats.reset()
        log(f"tap counters reset (control page), {before} taps before")
        return True, "counters reset"

    def set_next(self, song):
        """Pick the next song: it plays for sure, whatever its chance (0 included)."""
        if song not in self.order:
            return False, f"unknown song '{song}'"
        self.next_pick = song
        log(f"next song set to '{song}' (control page)")
        return True, f"next song: {song}"

    def set_chance(self, song, chance):
        """Set a song's chance (0-100 %). The next order song is rolled again (a picked song stays picked, and a
        pair song plays whatever the chances)."""
        if song not in self.order:
            return False, f"unknown song '{song}'"
        if isinstance(chance, bool) or not isinstance(chance, (int, float)) or not 0 <= chance <= 100:
            return False, "the chance has to be 0-100"
        chance = int(chance)
        if chance == 0 and self._enabled_songs() == [song]:
            return False, "at least one song has to stay on"
        self.chances[song] = chance
        log(f"song '{song}' chance set to {chance} % (control page)")
        return True, f"{song}: {chance} %"

    def set_order(self, order):
        """Reorder the songs (all of them, each once). The order goes on from the song that was next in it, at its
        new place; the next song is rolled again."""
        if not isinstance(order, list) or sorted(order, key=str) != sorted(self.order):
            return False, "the order has to list every song once"
        coming = self.order[self.order_idx % len(self.order)]
        self.order = list(order)
        self.order_idx = self.order.index(coming)
        log("song order set to " + ", ".join(self.order) + " (control page)")
        return True, "order saved"

    def state(self, now):
        phase_left = None
        if self.mode == "trigger":
            phase_left = max(0.0, self.phase_left - self._phase_elapsed(now))
        return {
            "mode": self.mode,
            "paused": self.mode == "paused",
            "on_air": self.on_air,
            "trigger": self.trigger_name() if self.mode == "trigger" else None,
            "playing": self.expect if self.mode not in ("trigger", "gap") else None,
            "trigger_next": self.trigger_name() if self.mode in ("gap", "paused") else None,
            "phase_left": phase_left,
            "phase_paused": self.mode == "trigger" and self.phase_since is None,
            "waiting_chip": self.chip_a is not None,
            "next_song": self._peek_order_song()[0],
            "next_picked": self.next_pick is not None,
            "last_song": self.last_song,
            "songs": list(self.order),
            "chances": dict(self.chances),
            "chance_steps": list(CHANCE_STEPS),
            "phase_seconds": self.phase_seconds,
            "phase_steps": list(PHASE_STEPS),
            "page_audios": list(PAGE_AUDIOS),
            "audio": self.expect if self.mode == "audio" else None,
            "last_chip": None if self.last_chip is None else {
                "uid": self.last_chip[0], "ago": max(0.0, now - self.last_chip[1]),
                "special": is_special(self.last_chip[0], SPECIAL_UIDS)},
            "pairs": self.pairlog.pairs[-PAIRS_SHOWN:][::-1],  # newest first
            "pair_count": len(self.pairlog.pairs),
            "uptime": max(0.0, now - self.started),
            "stats": self.stats.view(),
        }

    def tick(self, now):
        if self.expect is not None and not self.expect_seen and now - self.expect_since > SONG_START_TIMEOUT:
            log(f"'{self.expect}' never started, moving on")
            self._song_ended(now, self.expect)
            return
        if self.mode == "gap" and now >= self.gap_until:
            self._start_trigger(now, fresh=True)
            return
        if self.mode != "trigger":
            return
        if self.chip_a and self.window_until is not None and now >= self.window_until:
            log(f"no second chip, forgetting {self.chip_a}")
            self._forget_chip()
            self._boxes("ready")
        if self.phase_since is not None and self._phase_elapsed(now) >= self.phase_left:
            self._forget_chip()
            self.phase_since = None
            self._play(now, self._next_order_song(), "song")


# --- real I/O -----------------------------------------------------------------

class LiveActions:
    def __init__(self, mqtt_client):
        import requests
        self.requests = requests
        self.mqtt = mqtt_client

    def trigger(self, name):
        try:
            r = self.requests.post(f"{TRIGGER_SERVICE_URL}/trigger/{name}", timeout=3)
            if r.status_code >= 400:
                log(f"trigger '{name}' failed: HTTP {r.status_code} {r.text[:80]}")
        except self.requests.RequestException as e:
            log(f"trigger '{name}' failed: {e}")

    def play_song(self, name):
        try:
            r = self.requests.post(f"{TRIGGER_SERVICE_URL}/song/{name}/play", json={"start_offset_ms": 0}, timeout=5)
            if r.status_code >= 400:
                log(f"song '{name}' failed: HTTP {r.status_code} {r.text[:80]}")
                return False
            return True
        except self.requests.RequestException as e:
            log(f"song '{name}' failed: {e}")
            return False

    def boxes(self, master_state, color, countdown_ms=None):
        """countdown_ms: the boxes drain their lit rings over this time (box firmware with the countdown;
        older firmware ignores it). Each message sets it: a new value refills them, None = no countdown."""
        msg = {"color": color, "master_state": master_state}
        if countdown_ms:
            msg["countdown_ms"] = int(countdown_ms)
        payload = json.dumps(msg)
        for n in range(1, NUM_BOXES + 1):
            self.mqtt.publish(f"{MQTT_RFID_TOPIC}/box{n}/leds", payload, retain=True)


class Devices:
    """Which devices are online, for the control page, from MQTT. Rings and lilums: retained
    thing/<name>/status ({"alive", "fw"}, with a last will of alive false), and every 5 s
    thing/<name>/debug, whose now.trig is the trigger the device plays. RFID boxes: retained
    sensors/rfid/<box>/monitor ({"alive"}). Written by the MQTT thread, read by the show loop."""

    def __init__(self):
        self.lock = threading.Lock()
        self.things = {f"box{n}": {"kind": "box", "alive": None} for n in range(1, NUM_BOXES + 1)}

    def on_message(self, topic, data, now):
        parts = topic.split("/")
        if not isinstance(data, dict):
            return
        with self.lock:
            if len(parts) == 3 and parts[0] == "thing":
                name = parts[1]
                kind = "ring" if name.startswith("ring") else "lilum" if name.startswith("lilum") else "other"
                d = self.things.setdefault(name, {"kind": kind, "alive": None})
                if parts[2] == "status":
                    d["alive"] = bool(data.get("alive"))
                    d["fw"] = data.get("fw")
                elif parts[2] == "debug":
                    d["trig"] = (data.get("now") or {}).get("trig")
                    d["seen"] = now
            elif topic.startswith(MQTT_RFID_TOPIC + "/") and parts[-1] == "monitor":
                self.things.setdefault(parts[-2], {"kind": "box"})["alive"] = bool(data.get("alive"))

    def any_box_alive(self):
        """True when at least one RFID box says it is alive (retained monitor topic; unknown counts as not)."""
        with self.lock:
            return any(d["kind"] == "box" and d.get("alive") is True for d in self.things.values())

    def view(self, now):
        """[{name, kind, state: on / off / quiet / unknown, fw, trig}], rings first, by number.
        quiet: says it is alive but its 5 s debug report stopped (DEVICE_QUIET_SECONDS)."""
        order = {"ring": 0, "lilum": 1, "box": 2}
        num = lambda name: int("".join(c for c in name if c.isdigit()) or 0)
        with self.lock:
            out = []
            for name, d in self.things.items():
                state = {True: "on", False: "off", None: "unknown"}[d.get("alive")]
                if state == "on" and "seen" in d and now - d["seen"] > DEVICE_QUIET_SECONDS:
                    state = "quiet"
                out.append({"name": name, "kind": d["kind"], "state": state, "fw": d.get("fw"),
                            "trig": d.get("trig") if state == "on" else None})
        return sorted(out, key=lambda x: (order.get(x["kind"], 3), num(x["name"]), x["name"]))


def parse_amixer(text):
    """{percent, db, muted} from `amixer sget/sset` output (its first channel line), or None."""
    m = re.search(r"\[(\d+)%\](?:\s*\[(-?[\d.]+)dB\])?(?:\s*\[(on|off)\])?", text or "")
    if not m:
        return None
    return {"percent": int(m.group(1)), "db": float(m.group(2)) if m.group(2) else None, "muted": m.group(3) == "off"}


def _run_amixer(args):
    r = subprocess.run(args, capture_output=True, text=True, timeout=3)
    if r.returncode:
        raise OSError((r.stderr or "").strip() or f"amixer exit code {r.returncode}")
    return r.stdout


class Volume:
    """The sound card volume through amixer. -M: the percent is mapped to how loud it sounds (the DAC's raw steps
    are 0.5 dB, so raw 50 % would be about -52 dB). Used by the show loop only."""

    def __init__(self, card=VOLUME_CARD, control=VOLUME_CONTROL, run=_run_amixer):
        self.base = ["amixer", "-M", "-c", str(card)]
        self.control = control
        self.run = run
        self.cached = None       # {percent, db, muted}, None if amixer can't be read
        self.read_at = -1e9
        self.last_error = None

    def _call(self, *args):
        try:
            out = parse_amixer(self.run(self.base + list(args)))
            if out is None:
                raise OSError(f"no volume in amixer's answer for '{self.control}'")
            self.last_error = None
            return out
        except (OSError, subprocess.SubprocessError) as e:
            if str(e) != self.last_error:  # log each new problem once
                log(f"volume: {e}")
            self.last_error = str(e)
            return None

    def get(self, now):
        if now - self.read_at >= VOLUME_REFRESH_SECONDS:
            self.read_at = now
            self.cached = self._call("sget", self.control)
        return self.cached

    def set(self, percent=None, muted=None, source="control page"):
        """Set the percent (0-100) and/or mute; (ok, message)."""
        args = []
        if percent is not None:
            if isinstance(percent, bool) or not isinstance(percent, (int, float)) or not 0 <= percent <= 100:
                return False, "the volume has to be 0-100"
            args.append(f"{int(round(percent))}%")
        if muted is not None:
            if not isinstance(muted, bool):
                return False, "muted has to be true or false"
            args.append("mute" if muted else "unmute")
        if not args:
            return False, "nothing to set"
        out = self._call("sset", self.control, *args)
        if out is None:
            return False, f"could not set the volume: {self.last_error}"
        self.cached = out
        log(f"volume {out['percent']} %" + (" (muted)" if out["muted"] else "") + f" ({source})")
        return True, f"volume {out['percent']} %" + (", muted" if out["muted"] else "")

    def saved(self):
        """What to keep in the settings file: the volume as last read or set."""
        return {"percent": self.cached["percent"], "muted": self.cached["muted"]} if self.cached else None


def _brightness_of(data):
    """global_brightness from a brightness message, or None if it isn't a number 0-1."""
    v = data.get(BRIGHTNESS_FIELD) if isinstance(data, dict) else None
    try:
        v = float(v)
    except (TypeError, ValueError):
        return None
    return v if 0 <= v <= 1 else None


class Brightness:
    """The rings' global brightness. set() is called by the show loop, on_message by the MQTT thread.
    publish(topic, payload) sends a retained message."""

    def __init__(self, publish):
        self.publish = publish
        self.lock = threading.Lock()
        self.value = None        # as last set or seen on the brightness topic; None until known
        self.changed_at = -1e9

    def _send(self, value, to_ha):
        payload = json.dumps({BRIGHTNESS_FIELD: value})
        self.publish(MQTT_BRIGHTNESS_TOPIC, payload)
        if to_ha:
            self.publish(MQTT_MANUAL_BRIGHTNESS_TOPIC, payload)

    def set(self, value, final=True, source="control page", now=None):
        """Set the rings' brightness (0-1). final (the slider let go): Home Assistant's slider follows too."""
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value <= 1:
            return False, "the brightness has to be 0-1"
        value = round(float(value), 3)
        with self.lock:
            self.value = value
            self.changed_at = time.monotonic() if now is None else now
            self._send(value, final)
        if final:
            log(f"brightness {value:.2f} ({source})")
        return True, f"brightness {round(value * 100)} %"

    def on_message(self, topic, data, now):
        v = _brightness_of(data)
        if v is None:
            return
        with self.lock:
            same = self.value is not None and abs(v - self.value) < 0.0005
            if topic == MQTT_BRIGHTNESS_TOPIC:
                self.value = v  # what the rings have (our own message back, or someone else's)
            elif topic == MQTT_MANUAL_BRIGHTNESS_TOPIC and not same:
                # Home Assistant's slider moved (our own messages come back the same): pass it on to the rings
                self.value = round(v, 3)
                self._send(self.value, False)
                log(f"brightness {self.value:.2f} (Home Assistant)")
            else:
                return
            if not same:
                self.changed_at = now


# --- control page ---------------------------------------------------------------

CONTROL_PAGE = """<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rings Show</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 16px; background: #111; color: #eee; font: 16px system-ui, sans-serif; }
  main { max-width: 480px; margin: 0 auto; }
  h1 { font-size: 18px; color: #888; font-weight: 500; margin: 0 0 12px; }
  .status { background: #1c1c1c; border-radius: 10px; padding: 14px; margin-bottom: 14px; }
  .mode { font-size: 13px; text-transform: uppercase; letter-spacing: .08em; color: #888; }
  .now { font-size: 26px; font-weight: 600; margin: 4px 0; }
  .sub { color: #aaa; font-size: 14px; }
  button { font: inherit; color: inherit; cursor: pointer; border: 0; border-radius: 10px; }
  .controls { display: flex; gap: 8px; margin-bottom: 18px; }
  .controls button { padding: 18px; font-size: 20px; font-weight: 600; }
  #play { flex: 1; background: #2a7; }
  #stop { background: #a33; padding-left: 26px; padding-right: 26px; }
  #pause { background: #444; padding-left: 18px; padding-right: 18px; }
  #pause.resume { background: #c80; color: #111; }
  #play:disabled, #stop:disabled { background: #333; color: #777; cursor: default; }
  .status.paused { outline: 2px solid #c80; background: #2a2210; }
  .status.paused .mode { color: #fc6; }
  .levels { background: #1c1c1c; border-radius: 10px; padding: 4px 12px; margin-bottom: 18px; }
  .level { display: flex; align-items: center; gap: 10px; padding: 6px 0; }
  .level label { width: 76px; flex: none; font-size: 14px; color: #aaa; }
  .level input { flex: 1; min-width: 0; accent-color: #2a7; height: 28px; }
  #brightness input { accent-color: #db6; }
  .level.muted input { accent-color: #777; }
  .level .val { width: 64px; flex: none; text-align: right; font-size: 14px; color: #aaa; font-variant-numeric: tabular-nums; }
  .level .spacer { width: 72px; flex: none; }
  #mute { width: 72px; flex: none; padding: 7px 0; background: #333; font-size: 14px; }
  .level.muted #mute { background: #a33; }
  .level button:disabled { color: #666; cursor: default; }
  h2 { font-size: 14px; color: #888; font-weight: 500; margin: 0 0 8px; }
  .songs { display: grid; gap: 10px; }
  .row { background: #1c1c1c; border-radius: 10px; overflow: hidden; }
  .top { display: flex; }
  .grip { flex: none; display: flex; align-items: center; padding: 0 4px 0 12px; color: #666; font-size: 20px;
    cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; }
  .song { flex: 1; min-width: 0; text-align: left; padding: 12px 14px 8px 6px; background: transparent; display: flex; justify-content: space-between; border-radius: 0; }
  .songs .row.dragging { opacity: .9; outline: 2px dashed #bbb; box-shadow: 0 6px 18px #000a; position: relative; z-index: 1; }
  .songs .row.dragging .grip { cursor: grabbing; color: #eee; }
  .chance { display: flex; gap: 4px; padding: 0 8px 8px; }
  .chance button { flex: 1; padding: 7px 0; background: #262626; color: #999; font-size: 13px; border-radius: 6px; }
  .chance button.sel { background: #264; color: #cfd; font-weight: 600; }
  .chance button.zero.sel { background: #533; color: #fbb; }
  .row.off .song > span:first-child > span:first-child { color: #777; text-decoration: line-through; }
  .pct { color: #8c8; font-size: 12px; margin-left: 8px; }
  .row.off .pct { color: #c77; }
  .row.next { outline: 2px solid #48f; }
  .row.next { background: #234; }
  .row.playing { background: #2a2a1a; }
  .tag { font-size: 12px; color: #8af; }
  .song.playing .tag { color: #db6; }
  #msg { min-height: 20px; color: #f88; font-size: 14px; margin-top: 12px; }
  .devices { margin-top: 18px; }
  .group { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
  .dev { background: #1c1c1c; border-radius: 8px; padding: 6px 9px; font-size: 13px; display: flex; align-items: center; gap: 6px; }
  .dev i { width: 9px; height: 9px; border-radius: 50%; background: #555; flex: none; }
  .dev.on i { background: #3c6; }
  .dev.off { color: #f88; } .dev.off i { background: #e44; }
  .dev.quiet i, .dev.wrong i { background: #db6; }
  .dev.unknown { color: #777; }
  .dev small { color: #db6; }
  .row.audiorow { margin-bottom: 14px; }
  .chance.audios { display: grid; grid-template-columns: repeat(4, 1fr); padding-top: 8px; }
  .chance.audios button { padding: 7px 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chance.audios button:disabled { opacity: .4; }
  .row.phase { margin-bottom: 18px; }
  .row.phase .song { padding-left: 14px; cursor: default; }
  .lists { background: #1c1c1c; border-radius: 10px; padding: 4px 12px; margin-bottom: 18px; }
  .last { padding: 10px 0; border-bottom: 1px solid #2a2a2a; color: #ccc; font-size: 15px; }
  .last .uid { font: 14px ui-monospace, monospace; color: #eee; }
  .last .sp { color: #db6; font-size: 13px; }
  .lists details { padding: 8px 0; }
  .lists summary { cursor: pointer; color: #ccc; font-size: 15px; }
  .uids { margin-top: 6px; color: #999; font: 12px ui-monospace, monospace; word-break: break-all; line-height: 1.6; }
  .pair { padding: 6px 0; border-top: 1px solid #262626; }
  .pair:first-child { border-top: 0; }
  .pair .t { color: #777; }
  .pair .s { color: #db6; }
  .taps { background: #1c1c1c; border-radius: 10px; padding: 10px 12px; margin-bottom: 18px; }
  .tapshead { display: flex; justify-content: space-between; align-items: center; color: #ccc; font-size: 15px; }
  .tapshead button { padding: 5px 10px; background: #333; font-size: 13px; }
  #tapsince, #uptime { color: #888; font-size: 13px; margin-top: 4px; }
  .counts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-top: 10px; }
  .counts div { background: #242424; border-radius: 8px; padding: 6px 8px; }
  .counts b { display: block; font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .counts span { color: #999; font-size: 12px; }
  .counts .main { background: #1f2e26; }
  .songplays { width: 100%; margin-top: 10px; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
  .songplays th { color: #888; font-weight: 500; font-size: 12px; text-align: right; padding: 4px 0; }
  .songplays th:first-child, .songplays td:first-child { text-align: left; }
  .songplays td { text-align: right; padding: 5px 0; border-top: 1px solid #2a2a2a; color: #ccc; }
  .songplays td.zero { color: #666; }
</style></head>
<body><main>
<h1>Rings Show</h1>
<div class="status" id="status"><div class="mode" id="mode">connecting...</div><div class="now" id="now"></div><div class="sub" id="sub"></div></div>
<div class="controls"><button id="play" disabled>Play now</button><button id="stop" disabled>Stop</button><button id="pause">Pause</button></div>
<div class="row audiorow" id="audios" title="Play now, between songs: the trigger clock waits for it, then the trigger goes on">
<div class="chance audios" id="audiobar"></div></div>
<div class="levels">
<div class="level" id="brightness"><label for="bri">Brightness</label>
<input type="range" id="bri" min="0" max="100" step="1" value="0" disabled><span class="val" id="brival"></span>
<span class="spacer"></span></div>
<div class="level" id="volume"><label for="vol">Volume</label>
<input type="range" id="vol" min="0" max="100" step="1" value="0" disabled><span class="val" id="volval"></span>
<button id="mute" disabled>Mute</button></div>
</div>
<div class="lists">
<div class="last">Last chip: <span class="uid" id="lastuid">none</span> <span id="lastsub"></span></div>
<details><summary id="pairssum">Pairs</summary><div class="uids" id="pairslist"></div></details>
</div>
<div class="taps"><div class="tapshead"><span>Counters</span><button id="rststats">Reset counters</button></div>
<div id="tapsince"></div><div id="uptime"></div><div class="counts" id="counts"></div>
<table class="songplays"><thead><tr><th>Song</th><th>Played</th><th>For a pair</th></tr></thead><tbody id="songplays"></tbody></table></div>
<h2>How long a trigger phase (between songs) lasts. A change counts from the start of the phase going on now.</h2>
<div class="row phase" id="phase"><div class="top"><span class="song"><span><span>Phase</span><span class="pct" id="phaseval"></span></span></span></div>
<div class="chance" id="phasebar"></div></div>
<h2>Tap a name to play it next (for sure). The numbers: how likely a song plays when its turn comes (off = never).
Drag &#x2807; to change the order.</h2>
<div class="songs" id="songs"></div>
<div id="msg"></div>
<div class="devices"><h2 id="devsum">Devices</h2><div id="devices"></div></div>
</main>
<script>
const $ = id => document.getElementById(id);
let st = null;
const fmt = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const LABEL = { trigger: 'Between songs', agent: 'Agent', story: 'Agent story', song: 'Playing song', gap: 'Pause after the song',
  paused: 'Show paused', special: 'Special chip', audio: 'From this page' };

function renderAudios() {
  const can = ['trigger', 'agent', 'special', 'audio'].includes(st.mode);
  $('audiobar').replaceChildren(...st.page_audios.map(name => {
    const b = document.createElement('button');
    b.className = st.audio === name ? 'sel' : '';
    b.textContent = name;
    b.disabled = !can;
    b.onclick = () => send('/api/play-audio', { name });
    return b;
  }));
}

function renderPhase() {
  const p = st.phase_seconds;
  $('phaseval').textContent = fmt(p);
  const steps = st.phase_steps.includes(p) ? st.phase_steps : [...st.phase_steps, p].sort((x, y) => x - y);
  $('phasebar').replaceChildren(...steps.map(v => {
    const s = document.createElement('button');
    s.className = v === p ? 'sel' : '';
    s.textContent = fmt(v);
    s.setAttribute('aria-label', 'phase ' + fmt(v) + ' minutes');
    s.onclick = () => { if (v !== p) send('/api/phase-time', { seconds: v }); };
    return s;
  }));
}

function renderLastChip() {
  const c = st.last_chip;
  $('lastuid').textContent = c ? c.uid : 'none';
  $('lastsub').textContent = c ? '(' + (c.special ? 'special, ' : '') + (c.ago < 60 ? Math.round(c.ago) + 's' : fmt(c.ago)) + ' ago)' : '';
}

function renderPairs() {
  $('pairssum').textContent = 'Pairs: ' + st.pair_count + (st.pair_count > st.pairs.length ? ' (latest ' + st.pairs.length + ')' : '');
  const rows = st.pairs.map(p => {
    const d = document.createElement('div'), t = document.createElement('div'), c = document.createElement('div');
    const s = document.createElement('div');
    d.className = 'pair'; t.className = 't'; s.className = 's';
    t.textContent = p.time;
    c.textContent = p.a + '  ' + p.b;
    s.textContent = p.song;
    d.append(t, c, s);
    return d;
  });
  if (rows.length) $('pairslist').replaceChildren(...rows); else $('pairslist').textContent = 'none';
}

// 3d 4h, 2h 05m, 7m 12s
function span(s) {
  s = Math.floor(s);
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  if (d) return d + 'd ' + h + 'h';
  if (h) return h + 'h ' + String(m).padStart(2, '0') + 'm';
  return m + 'm ' + String(s % 60).padStart(2, '0') + 's';
}

const COUNTS = [['taps', 'taps', true], ['chips', 'different chips', true], ['agent', 'first chips'],
  ['pair', 'pairs'], ['special_taps', 'special chip taps'], ['special_chips', 'different special chips'],
  ['special', 'special audio played'], ['ignored', 'ignored'], ['plays', 'songs played'], ['pairplays', 'of them for a pair']];
function renderTaps() {
  const t = st.stats, c = t.counts;
  // every song in the order (and any other that played, e.g. one taken out since), most played first
  const names = [...new Set([...st.songs, ...Object.keys(t.songs)])];
  const pos = new Map(names.map((n, i) => [n, i]));  // ties keep the song order
  names.sort((a, b) => (t.songs[b] || 0) - (t.songs[a] || 0) || pos.get(a) - pos.get(b));
  $('songplays').replaceChildren(...names.map(n => {
    const tr = document.createElement('tr');
    [n, t.songs[n] || 0, t.song_wins[n] || 0].forEach((v, i) => {
      const td = document.createElement('td');
      td.textContent = v;
      if (i && !v) td.className = 'zero';
      tr.append(td);
    });
    return tr;
  }));
  const since = new Date(t.since * 1000);
  $('tapsince').textContent = 'Taps and song plays since ' + since.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  $('uptime').textContent = 'Show running for ' + span(st.uptime);
  const other = (c.same_chip || 0) + (c.unknown || 0);
  const sum = o => Object.values(o).reduce((x, y) => x + y, 0);
  $('counts').replaceChildren(...COUNTS.map(([k, label, main]) => {
    const d = document.createElement('div');
    if (main) d.className = 'main';
    const b = document.createElement('b'), s = document.createElement('span');
    b.textContent = ['taps', 'chips', 'special_taps', 'special_chips'].includes(k) ? (t[k] || 0)
      : k === 'plays' ? sum(t.songs) : k === 'pairplays' ? sum(t.song_wins) : (c[k] || 0) + (k === 'ignored' ? other : 0);
    s.textContent = label;
    if (k === 'ignored') d.title = 'not taken: during agent_story, a song, the pause after it or a special audio, or the first chip again';
    d.append(b, s);
    return d;
  }));
}

function render() {
  if (!st) return;
  $('mode').textContent = LABEL[st.mode] || st.mode;
  $('status').classList.toggle('paused', st.paused);
  document.title = st.paused ? 'Rings Show (paused)' : 'Rings Show';
  if (st.paused) {
    $('now').textContent = st.on_air ? 'rings: ' + st.on_air : 'rings idle';
    $('sub').textContent = 'The show sends nothing and ignores chips. Resume starts ' + st.trigger_next + ', then ' + st.next_song + '.';
  } else if (st.mode === 'trigger') {
    $('now').textContent = st.trigger;
    $('sub').textContent = (st.phase_paused ? 'paused, ' : '') + fmt(st.phase_left) + ' until ' + st.next_song
      + (st.waiting_chip ? ' (waiting for a second chip)' : '');
  } else if (st.mode === 'gap') {
    $('now').textContent = 'rings dark';
    $('sub').textContent = 'then ' + st.trigger_next + ', then ' + st.next_song;
  } else {
    $('now').textContent = st.playing || '';
    $('sub').textContent = st.mode === 'song' ? 'then a background, then ' + st.next_song
      : st.mode === 'story' ? 'then the pair song' : st.mode === 'agent' ? 'waiting for a second chip'
      : 'then the trigger goes on';
  }
  const between = st.mode === 'trigger' || st.mode === 'gap' || st.paused;
  $('play').disabled = !between;
  $('play').textContent = between ? 'Play ' + st.next_song + ' now' : 'Play now (between songs only)';
  $('stop').disabled = st.mode === 'trigger' || st.paused;
  $('pause').textContent = st.paused ? 'Resume' : 'Pause';
  $('pause').classList.toggle('resume', st.paused);
  renderLevels();
  renderAudios();
  renderLastChip();
  renderPairs();
  renderTaps();
  renderPhase();
  if (!drag) $('songs').replaceChildren(...st.songs.map(name => {
    const b = document.createElement('button');
    const playing = st.mode === 'song' && st.playing === name;
    const chance = st.chances[name];
    const off = chance === 0;
    b.className = 'song' + (name === st.next_song ? ' next' : '') + (playing ? ' playing' : '');
    const tag = name === st.next_song ? (st.next_picked ? 'next (picked)' : 'next') : playing ? 'playing' : '';
    b.innerHTML = '<span><span></span><span class="pct"></span></span><span class="tag"></span>';
    b.firstChild.firstChild.textContent = name;
    b.firstChild.lastChild.textContent = off ? 'off' : chance + ' %';
    b.lastChild.textContent = tag;
    b.onclick = () => send('/api/next', { song: name });
    const steps = st.chance_steps.includes(chance) ? st.chance_steps : [...st.chance_steps, chance].sort((x, y) => x - y);
    const bar = document.createElement('div');
    bar.className = 'chance';
    bar.append(...steps.map(c => {
      const s = document.createElement('button');
      s.className = (c === chance ? 'sel' : '') + (c === 0 ? ' zero' : '');
      s.textContent = c === 0 ? 'off' : c + '%';
      s.setAttribute('aria-label', name + ' chance ' + (c === 0 ? 'off' : c + ' percent'));
      s.onclick = () => { if (c !== chance) send('/api/song-chance', { song: name, chance: c }); };
      return s;
    }));
    const row = document.createElement('div');
    row.className = 'row' + (off ? ' off' : '') + (name === st.next_song ? ' next' : '') + (playing ? ' playing' : '');
    row.dataset.song = name;
    const grip = document.createElement('span');
    grip.className = 'grip';
    grip.textContent = '\\u2807';
    grip.title = 'Drag to change the order';
    grip.onpointerdown = e => startDrag(e, row, grip);
    const top = document.createElement('div');
    top.className = 'top';
    top.append(grip, b);
    row.append(top, bar);
    return row;
  }));
  renderDevices();
}

// Reordering: drag a card by its grip (pointer events, so it works with touch too); the list isn't re-rendered
// while a card is dragged, and the new order is sent when it is dropped.
let drag = null;
function startDrag(e, row, grip) {
  e.preventDefault();
  drag = { row, before: st.songs.join('|') };
  row.classList.add('dragging');
  grip.setPointerCapture(e.pointerId);
  // the neighbours move round the dragged card (moving the card itself would lose the pointer capture)
  const mid = r => { const b = r.getBoundingClientRect(); return b.top + b.height / 2; };
  const move = ev => {
    const list = $('songs');
    let n;
    while ((n = row.nextElementSibling) && ev.clientY > mid(n)) list.insertBefore(n, row);
    while ((n = row.previousElementSibling) && ev.clientY < mid(n)) list.insertBefore(n, row.nextSibling);
  };
  const drop = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', drop);
    window.removeEventListener('pointercancel', drop);
    row.classList.remove('dragging');
    const order = [...$('songs').children].map(r => r.dataset.song);
    drag = null;
    if (order.join('|') !== st.songs.join('|')) send('/api/order', { order });
    else render();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', drop);
  window.addEventListener('pointercancel', drop);
}

// Brightness and volume sliders: a slider isn't moved by the polls while it is held; values go out at most every
// 150 ms while dragging, and the last one (final) when it is let go.
function levelSlider(id, valId, body) {
  const el = $(id), s = { held: false, timer: null };
  el.oninput = () => {
    s.held = true;
    $(valId).textContent = el.value + ' %';
    if (!s.timer) s.timer = setTimeout(() => { s.timer = null; send(...body(+el.value, false)); }, 150);
  };
  el.onchange = async () => {
    clearTimeout(s.timer); s.timer = null;
    await send(...body(+el.value, true));
    s.held = false;
    render();
  };
  return s;
}
const briSlider = levelSlider('bri', 'brival', (v, final) => ['/api/brightness', { value: v / 100, final }]);
const volSlider = levelSlider('vol', 'volval', v => ['/api/volume', { percent: v }]);
function renderLevels() {
  const b = st.brightness;
  $('bri').disabled = false;  // also when unknown (no retained brightness yet): setting it is the fix
  if (!briSlider.held) {
    $('bri').value = b == null ? 10 : Math.round(b * 100);  // the rings' own default until a value comes
    $('brival').textContent = b == null ? '? %' : Math.round(b * 100) + ' %';
  }
  const v = st.volume;
  $('vol').disabled = $('mute').disabled = !v;
  if (!v) { $('volval').textContent = 'none'; return; }
  $('volume').classList.toggle('muted', v.muted);
  $('mute').textContent = v.muted ? 'Unmute' : 'Mute';
  if (volSlider.held) return;
  $('vol').value = v.percent;
  $('volval').textContent = v.percent + ' %';
  $('vol').title = v.db == null ? '' : v.db.toFixed(1) + ' dB';
}
$('mute').onclick = () => st && st.volume && send('/api/volume', { muted: !st.volume.muted });

// What the rings should be playing: the song / agent, or the background between songs (nothing in the pause).
const DEV_NOTE = { off: 'offline', quiet: 'no report for a while', unknown: 'never reported' };
function renderDevices() {
  const devs = st.devices || [];
  const expected = st.mode === 'trigger' ? st.trigger : st.playing;
  const kinds = [['ring', 'rings'], ['lilum', 'lilums'], ['box', 'boxes'], ['other', 'other']];
  $('devsum').textContent = 'Devices: ' + kinds.map(([k, label]) => {
    const all = devs.filter(d => d.kind === k);
    return all.length ? all.filter(d => d.state === 'on').length + '/' + all.length + ' ' + label : '';
  }).filter(Boolean).join(', ');
  $('devices').replaceChildren(...kinds.map(([k]) => {
    const g = document.createElement('div');
    g.className = 'group';
    g.append(...devs.filter(d => d.kind === k).map(d => {
      const el = document.createElement('div');
      // a ring playing something else than the show (it takes up to 5 s to report a switch)
      const wrong = d.state === 'on' && d.trig && expected && d.trig !== expected;
      el.className = 'dev ' + d.state + (wrong ? ' wrong' : '');
      el.innerHTML = '<i></i><span></span>';
      el.lastChild.textContent = d.name;
      if (wrong) { const s = document.createElement('small'); s.textContent = d.trig; el.append(s); }
      el.title = [DEV_NOTE[d.state], d.fw ? 'fw ' + d.fw : '', d.trig ? 'playing ' + d.trig : ''].filter(Boolean).join(', ');
      return el;
    }));
    return g;
  }).filter(g => g.childElementCount));
}

async function poll() {
  try {
    st = await (await fetch('/api/state')).json();
    render();
  } catch (e) { $('mode').textContent = 'show script not reachable'; }
}

async function send(path, body) {
  $('msg').textContent = '';
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const res = await r.json();
    if (!res.ok) $('msg').textContent = res.message;
  } catch (e) { $('msg').textContent = 'request failed'; }
  poll();
}

$('play').onclick = () => send('/api/play-now');
$('stop').onclick = () => { if (confirm('Stop ' + (st && st.playing || 'playing') + '?')) send('/api/stop'); };
$('pause').onclick = () => { if (st) send(st.paused ? '/api/resume' : '/api/pause'); };
$('rststats').onclick = () => {
  if (confirm('Reset the tap and song play counters to zero? (The tap log and the pair list keep everything.)')) send('/api/reset-stats');
};
poll();
setInterval(poll, 1000);
</script>
</body></html>
"""


def start_control_server(events, snapshot):
    """Serve the control page. Commands go through `events` to the show loop; state is
    read from snapshot["state"], which the loop refreshes."""

    class Handler(BaseHTTPRequestHandler):
        def _send(self, code, body, ctype="application/json"):
            data = body.encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path in ("/", "/index.html"):
                self._send(200, CONTROL_PAGE, "text/html; charset=utf-8")
            elif self.path == "/api/state":
                self._send(200, json.dumps(snapshot.get("state")))
            else:
                self._send(404, json.dumps({"ok": False, "message": "not found"}))

        def do_POST(self):
            try:
                n = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(n).decode("utf-8") or "{}") if n else {}
            except (ValueError, UnicodeDecodeError):
                body = {}
            if self.path == "/api/play-now":
                cmd = ("play_now", None)
            elif self.path == "/api/stop":
                cmd = ("stop", None)
            elif self.path == "/api/pause":
                cmd = ("pause", None)
            elif self.path == "/api/resume":
                cmd = ("resume", None)
            elif self.path == "/api/volume" and isinstance(body, dict):
                cmd = ("set_volume", body)
            elif self.path == "/api/brightness" and isinstance(body, dict):
                cmd = ("set_brightness", body)
            elif self.path == "/api/next" and isinstance(body, dict):
                cmd = ("set_next", body.get("song"))
            elif self.path == "/api/song-chance" and isinstance(body, dict):
                cmd = ("set_chance", (body.get("song"), body.get("chance")))
            elif self.path == "/api/order" and isinstance(body, dict):
                cmd = ("set_order", body.get("order"))
            elif self.path == "/api/phase-time" and isinstance(body, dict):
                cmd = ("set_phase_seconds", body.get("seconds"))
            elif self.path == "/api/play-audio" and isinstance(body, dict):
                cmd = ("play_audio", body.get("name"))
            elif self.path == "/api/reset-stats":
                cmd = ("reset_stats", None)
            else:
                return self._send(404, json.dumps({"ok": False, "message": "not found"}))
            reply = queue.Queue()
            events.put(("cmd", (cmd, reply)))
            try:
                ok, message = reply.get(timeout=5)
            except queue.Empty:
                ok, message = False, "show loop did not answer"
            self._send(200 if ok else 409, json.dumps({"ok": ok, "message": message}))

        def log_message(self, fmt, *args):
            pass  # keep the show log clean

    server = ThreadingHTTPServer(("0.0.0.0", SHOW_UI_PORT), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    log(f"control page on port {SHOW_UI_PORT}")
    return server


def run_live():
    import paho.mqtt.client as mqtt
    events = queue.Queue()
    devices = Devices()
    brightness = Brightness(lambda topic, payload: client.publish(topic, payload, retain=True))

    def on_connect(client, userdata, flags, reason_code, properties=None):
        log(f"connected to MQTT {MQTT_BROKER}")
        client.subscribe(MQTT_BRIGHTNESS_TOPIC)
        client.subscribe(MQTT_MANUAL_BRIGHTNESS_TOPIC)
        client.subscribe(MQTT_TRIGGER_TOPIC)
        client.subscribe(f"{MQTT_RFID_TOPIC}/+/chip")
        client.subscribe(f"{MQTT_RFID_TOPIC}/+/monitor")
        client.subscribe("thing/+/status")
        client.subscribe("thing/+/debug")

    def on_message(client, userdata, msg):
        try:
            data = json.loads(msg.payload.decode("utf-8") or "{}")
        except (json.JSONDecodeError, UnicodeDecodeError):
            return
        if msg.topic == MQTT_TRIGGER_TOPIC:
            events.put(("status", data.get("trigger_name") if isinstance(data, dict) else None))
        elif msg.topic in (MQTT_BRIGHTNESS_TOPIC, MQTT_MANUAL_BRIGHTNESS_TOPIC):
            brightness.on_message(msg.topic, data, time.monotonic())
        elif msg.topic.endswith("/chip") and isinstance(data, dict) and data.get("UID"):
            events.put(("chip", (data["UID"], msg.topic.split("/")[-2], data.get("data"))))  # .../<box>/chip
        else:
            devices.on_message(msg.topic, data, time.monotonic())

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    client.on_connect = on_connect
    client.on_message = on_message
    while True:
        try:
            client.connect(MQTT_BROKER, 1883, 30)
            break
        except OSError:
            log("waiting for the MQTT broker...")
            time.sleep(2)
    client.loop_start()
    time.sleep(1)  # let the retained trigger status and brightness arrive

    order, chances = load_settings(SETTINGS_FILE, DISABLED_FILE)
    saved = load_saved(SETTINGS_FILE)
    if brightness.value is None and "brightness" in saved:
        # the broker lost the retained brightness (it keeps none over a restart): the rings would stay at 0.1
        brightness.set(saved["brightness"], source="saved")
    elif brightness.value is not None:
        log(f"brightness {brightness.value:.2f} (retained)")
    volume = Volume()
    if "volume" in saved:
        volume.set(saved["volume"]["percent"], saved["volume"]["muted"], source="saved")
    phase_seconds = int(max(PHASE_MIN, min(PHASE_MAX, saved.get("phase_seconds", PHASE_SECONDS))))
    show = Show(LiveActions(client), time.monotonic(), start_with_song=True, chances=chances, order=order,
                paused=saved.get("paused", False), stats=TapStats(STATS_FILE), taplog=TapLog(TAPS_FILE),
                pairlog=PairLog(PAIRS_FILE), phase_seconds=phase_seconds)
    log(f"show running: triggers {TRIGGER_LIST}, phase {phase_seconds}s, {show.stats.taps} taps counted; "
        f"tap log {TAPS_FILE}")
    log("songs (order, chance): " + ", ".join(f"{s} {chances[s]}%" for s in order))

    def refresh():
        now = time.monotonic()
        snapshot["state"] = dict(show.state(now), devices=devices.view(now), volume=volume.get(now),
                                 brightness=brightness.value)

    saved_brightness = [saved.get("brightness")]

    def save():
        # the volume as read, or as saved before if amixer can't be read now
        b = brightness.value if brightness.value is not None else saved_brightness[0]
        save_settings(SETTINGS_FILE, show.order, show.chances, paused=show.mode == "paused",
                      volume=volume.saved() or saved.get("volume"), brightness=b, phase_seconds=show.phase_seconds)
        saved_brightness[0] = b

    snapshot = {}
    refresh()
    try:
        server = start_control_server(events, snapshot)
    except OSError as e:
        server = None
        log(f"control page not started: {e}")
    try:
        while True:
            try:
                kind, value = events.get(timeout=0.2)
                now = time.monotonic()
                if kind == "status":
                    show.on_trigger_status(now, value)
                elif kind == "chip":
                    show.on_chip(now, *value)
                else:
                    (name, arg), reply = value
                    if name in ("set_phase_seconds", "play_audio"):
                        res = getattr(show, name)(arg, now)
                    elif name == "set_next":
                        res = show.set_next(arg)
                    elif name == "set_chance":
                        res = show.set_chance(*arg)
                    elif name == "set_order":
                        res = show.set_order(arg)
                    elif name == "set_volume":
                        res = volume.set(arg.get("percent"), arg.get("muted"))
                    elif name == "set_brightness":
                        res = brightness.set(arg.get("value"), final=arg.get("final") is not False)
                    else:
                        res = getattr(show, name)(now)
                    if res[0] and name in ("set_chance", "set_order", "set_volume", "pause", "resume",
                                           "set_phase_seconds"):
                        save()
                    refresh()  # before answering, so the page's next poll sees the change
                    reply.put(res)
            except queue.Empty:
                pass
            show.tick(time.monotonic())
            # brightness (from the page or Home Assistant) is written once it stays put a moment
            if brightness.value is not None and brightness.value != saved_brightness[0] \
                    and time.monotonic() - brightness.changed_at >= BRIGHTNESS_SAVE_AFTER:
                save()
            refresh()
    except KeyboardInterrupt:
        log("exiting")
    finally:
        if server:
            server.shutdown()
        client.loop_stop()
        client.disconnect()


# --- self-test: every scenario on a fake clock, no network ----------------------

class FakeActions:
    def __init__(self):
        self.calls = []
        self.fail = set()

    def trigger(self, name):
        self.calls.append(("trigger", name))

    def play_song(self, name):
        self.calls.append(("song", name))
        return name not in self.fail

    def boxes(self, master_state, color, countdown_ms=None):
        self.calls.append(("boxes", (master_state, color) if not countdown_ms else (master_state, color, int(countdown_ms))))

    def last(self, kind):
        return next((v for k, v in reversed(self.calls) if k == kind), None)


def selftest():
    global log
    FIRST, SECOND = SONG_ORDER[0], SONG_ORDER[1]
    quiet = []
    log = quiet.append  # keep test output clean
    fails = []

    def check(name, cond):
        print(("PASS " if cond else "FAIL ") + name)
        if not cond:
            fails.append(name)

    def run_song(show, t, song, length=100):
        """Simulate the trigger topic for a song we just started: playing, then {}; then the pause after it."""
        show.on_trigger_status(t, song)
        show.on_trigger_status(t + length, None)
        show.tick(t + length + SONG_GAP_SECONDS)
        return t + length + SONG_GAP_SECONDS

    # 1. no interaction: phase -> order song -> next trigger, songs in order
    fa = FakeActions(); s = Show(fa, 0)
    s.tick(PHASE_SECONDS - 1)
    check("no song before the phase ends", fa.last("song") is None)
    s.tick(PHASE_SECONDS)
    check("first order song is aladdin", fa.last("song") == FIRST and s.mode == "song")
    t = run_song(s, PHASE_SECONDS, FIRST)
    check("next trigger after the song", fa.last("trigger") == TRIGGER_LIST[1] and s.mode == "trigger")
    s.tick(t + PHASE_SECONDS)
    check("second order song is buttons", fa.last("song") == SECOND)

    # 2. order skips the song that just played (e.g. a pair song)
    fa = FakeActions(); s = Show(fa, 0); s.last_song = FIRST
    s.tick(PHASE_SECONDS)
    check("order skips the song that just played", fa.last("song") == SECOND)

    # 3. single chip: agent, clock paused, resume with time left, chip forgotten after the grace
    fa = FakeActions(); s = Show(fa, 0)
    s.on_chip(100, "A")
    check("first chip plays agent", fa.last("song") == AGENT_SONG and s.mode == "agent")
    s.on_trigger_status(101, AGENT_SONG)
    s.tick(100 + PHASE_SECONDS)  # long after the phase would have ended: clock is paused
    check("phase clock paused during agent", s.mode == "agent")
    s.on_trigger_status(160, None)  # agent ended after 60s
    check("trigger resumes after agent", s.mode == "trigger" and fa.last("trigger") == TRIGGER_LIST[0])
    check("time left preserved", abs(s.phase_left - (PHASE_SECONDS - 100)) < 1e-6)
    s.tick(160 + SECOND_CHIP_GRACE - 0.1)
    check("still waiting inside the grace", s.chip_a == "A")
    s.tick(160 + SECOND_CHIP_GRACE)
    check("chip forgotten after the grace", s.chip_a is None and fa.last("boxes") == (BOX_COLOR, 1))
    s.tick(160 + (PHASE_SECONDS - 100) - 0.1)
    check("phase not over before its remaining time", s.mode == "trigger")
    s.tick(160 + (PHASE_SECONDS - 100))
    check("phase ends after its remaining time", s.mode == "song")

    # 4. second chip during agent: cut to agent_story, then the pair song, then next trigger
    fa = FakeActions(); s = Show(fa, 0)
    s.on_chip(10, "A"); s.on_trigger_status(11, AGENT_SONG)
    s.on_chip(20, "B")
    check("second chip cuts to agent_story", fa.last("song") in STORY_SONGS and s.mode == "story")
    pair = pick_song("A", "B", SONG_ORDER)
    s.on_trigger_status(21, s.expect); s.on_trigger_status(80, None)
    check("pair song after agent_story", fa.last("song") == pair and s.mode == "song")
    s.on_trigger_status(81, pair); s.on_trigger_status(300, None); s.tick(300 + SONG_GAP_SECONDS)
    check("next trigger after the pair song", s.mode == "trigger" and fa.last("trigger") == TRIGGER_LIST[1])
    check("pair song counts as last played", s.last_song == pair)

    # 5. second chip within the grace after agent ended
    fa = FakeActions(); s = Show(fa, 0)
    s.on_chip(10, "A"); s.on_trigger_status(11, AGENT_SONG); s.on_trigger_status(70, None)
    s.on_chip(75, "B")
    check("second chip inside the grace plays agent_story", fa.last("song") in STORY_SONGS)
    stories = set()
    for _ in range(50):
        fa = FakeActions(); s = Show(fa, 0); s.on_chip(10, "A"); s.on_chip(20, "B")
        stories.add(fa.last("song"))
    check("both agent_story songs get picked", stories == set(STORY_SONGS))

    # 6. chip A again does nothing until A is forgotten; then A starts over; chips ignored during songs
    fa = FakeActions(); s = Show(fa, 0)
    s.on_chip(10, "A"); s.on_trigger_status(11, AGENT_SONG)
    n = len(fa.calls)
    s.on_chip(11, "A"); s.on_chip(30, "A")                     # during agent, even right after the first tap
    s.on_trigger_status(70, None)                              # agent ends, grace window opens
    n_after_agent = len(fa.calls)
    s.on_chip(71, "A"); s.on_chip(79.9, "A")                   # during the grace window
    check("chip A again during agent and grace does nothing", len(fa.calls) == n_after_agent and n_after_agent > n
          and s.mode == "trigger" and s.chip_a == "A" and fa.calls[n:n_after_agent].count(("song", AGENT_SONG)) == 0)
    s.tick(80)                                                 # grace over: A forgotten
    s.on_chip(80.5, "A")                                       # immediately tapping A again starts a new agent
    check("chip A after being forgotten starts agent again", fa.last("song") == AGENT_SONG and s.mode == "agent" and s.chip_a == "A")
    fa = FakeActions(); s = Show(fa, 0); s.tick(PHASE_SECONDS); s.on_trigger_status(PHASE_SECONDS + 1, FIRST)
    s.on_chip(PHASE_SECONDS + 5, "A")
    check("chips ignored while a song plays", fa.last("song") == FIRST and s.chip_a is None)

    # 7. failures: agent_story missing -> pair song directly; song never starts -> move on
    fa = FakeActions(); fa.fail.update(STORY_SONGS); s = Show(fa, 0)
    s.on_chip(10, "A"); s.on_chip(20, "B")
    check("missing agent_story falls back to the pair song", fa.last("song") == pick_song("A", "B", SONG_ORDER) and s.mode == "song")
    fa = FakeActions(); s = Show(fa, 0); s.tick(PHASE_SECONDS)
    s.tick(PHASE_SECONDS + SONG_START_TIMEOUT + 1)
    check("song that never starts is skipped", s.mode == "trigger" and fa.last("trigger") == TRIGGER_LIST[1])

    # 8. box looks per stage: ready -> rainbow (agent + wait) -> confetti (story) -> off (songs)
    READY, RAINBOW, CONFETTI = (BOX_COLOR, 1), (BOX_COLOR, BOX_RAINBOW_COLOR), (BOX_PATTERN, 1)
    fa = FakeActions(); s = Show(fa, 0)
    check("boxes ready during the trigger", fa.last("boxes") == READY)
    s.on_chip(10, "A"); s.on_trigger_status(11, AGENT_SONG)
    check("boxes rainbow during agent", fa.last("boxes") == RAINBOW)
    s.on_trigger_status(60, None)
    check("boxes stay rainbow during the wait", fa.last("boxes") == RAINBOW and s.mode == "trigger")
    s.on_chip(65, "B")
    check("boxes confetti during agent_story", fa.last("boxes") == CONFETTI)
    s.on_trigger_status(66, s.expect); s.on_trigger_status(120, None)
    check("boxes off during the pair song", fa.last("boxes")[0] == BOX_OFF)
    fa = FakeActions(); s = Show(fa, 0); s.tick(PHASE_SECONDS)
    check("boxes off during an order song", fa.last("boxes")[0] == BOX_OFF)
    s.on_trigger_status(PHASE_SECONDS + 1, FIRST); s.on_trigger_status(PHASE_SECONDS + 200, None)
    check("boxes stay off in the pause after the song", fa.last("boxes")[0] == BOX_OFF)
    s.tick(PHASE_SECONDS + 200 + SONG_GAP_SECONDS)
    check("boxes ready again in the next trigger's color", fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[1]))
    fa = FakeActions(); s = Show(fa, 0)
    s.on_chip(10, "A"); s.on_trigger_status(11, AGENT_SONG); s.on_trigger_status(60, None); s.tick(70)
    check("boxes back to ready when chip A is forgotten", fa.last("boxes") == READY)

    # 9. live start: first order song, then the first trigger with a full phase
    fa = FakeActions(); s = Show(fa, 0, start_with_song=True)
    check("starts with the first order song", fa.last("song") == FIRST and s.mode == "song" and fa.last("trigger") is None)
    check("boxes off during the opening song", fa.last("boxes")[0] == BOX_OFF)
    s.on_trigger_status(1, FIRST); s.tick(PHASE_SECONDS + 1)
    check("opening song is not cut by the phase clock", s.mode == "song")
    s.on_trigger_status(PHASE_SECONDS + 2, None); t = PHASE_SECONDS + 2 + SONG_GAP_SECONDS; s.tick(t)
    check("first trigger after the opening song", fa.last("trigger") == TRIGGER_LIST[0] and s.mode == "trigger" and s.phase_left == PHASE_SECONDS)
    check("boxes ready in the first color after the opening song", fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[0]))
    s.tick(t + PHASE_SECONDS)
    check("next order song after the opening one is buttons", fa.last("song") == SECOND)

    # 10. control page: play now between songs only, picked next song, order continues after it
    fa = FakeActions(); s = Show(fa, 0)
    check("state shows the next order song", s.state(10)["next_song"] == FIRST and s.state(10)["phase_left"] == PHASE_SECONDS - 10)
    ok, _ = s.play_now(10)
    check("play now cuts the trigger phase", ok and fa.last("song") == FIRST and s.mode == "song")
    ok, _ = s.play_now(11)
    check("play now refused while a song plays", not ok and fa.last("song") == FIRST)
    s.on_trigger_status(11, FIRST); t = run_song(s, 11, FIRST)
    check("next trigger with a full phase after play now", s.mode == "trigger" and s.phase_left == PHASE_SECONDS)
    check("unknown song refused", not s.set_next("nope")[0])
    ok, _ = s.set_next("inequal")
    check("picked song shows as next", ok and s.state(t)["next_song"] == "inequal" and s.state(t)["next_picked"])
    s.tick(t + PHASE_SECONDS)
    check("picked song plays at the phase end", fa.last("song") == "inequal")
    t = run_song(s, t + PHASE_SECONDS, "inequal")
    check("order continues after the picked song", s.state(t)["next_song"] == SONG_ORDER[(SONG_ORDER.index("inequal") + 1) % len(SONG_ORDER)]
          and not s.state(t)["next_picked"])
    fa = FakeActions(); s = Show(fa, 0); s.set_next("loop")
    s.on_chip(10, "A")
    check("play now refused during agent", not s.play_now(20)[0])
    s.on_chip(30, "B"); s.on_trigger_status(31, s.expect); s.on_trigger_status(80, None)
    check("pick survives a pair song", s.next_pick == "loop")
    fa = FakeActions(); s = Show(fa, 0); s.on_chip(10, "A"); s.on_trigger_status(11, AGENT_SONG); s.on_trigger_status(60, None)
    s.set_next(SECOND); s.play_now(62)
    check("play now during the chip wait forgets the chip", s.chip_a is None and fa.last("song") == SECOND)
    fa = FakeActions(); s = Show(fa, 0); s.last_song = FIRST; s.set_next(FIRST); s.play_now(5)
    check("a picked song plays even if it just played", fa.last("song") == FIRST)

    # 11. stop: song -> next trigger with a full phase; agent/story -> back to the trigger with its time left
    fa = FakeActions(); s = Show(fa, 0)
    check("stop refused between songs", not s.stop(5)[0])
    s.tick(PHASE_SECONDS); s.on_trigger_status(PHASE_SECONDS + 1, FIRST)
    ok, _ = s.stop(PHASE_SECONDS + 30)
    check("stop during a song goes to the next trigger", ok and s.mode == "trigger" and fa.last("trigger") == TRIGGER_LIST[1]
          and s.phase_left == PHASE_SECONDS and s.last_song == FIRST and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[1]))
    s.on_trigger_status(PHASE_SECONDS + 31, None)  # the stopped song's end must not count as anything
    check("stopped song's end is ignored", s.mode == "trigger" and s.state(PHASE_SECONDS + 31)["next_song"] == SECOND)
    fa = FakeActions(); s = Show(fa, 0)
    s.on_chip(100, "A"); s.on_trigger_status(101, AGENT_SONG)
    s.stop(120)
    check("stop during agent resumes the trigger with its time left", s.mode == "trigger" and s.chip_a is None
          and fa.last("trigger") == TRIGGER_LIST[0] and abs(s.phase_left - (PHASE_SECONDS - 100)) < 1e-6)
    fa = FakeActions(); s = Show(fa, 0)
    s.on_chip(10, "A"); s.on_chip(20, "B"); s.on_trigger_status(21, s.expect)
    s.stop(30)
    check("stop during agent_story drops the pair song", s.mode == "trigger" and s.pair_song is None and fa.last("boxes") == READY)
    s.on_trigger_status(31, None)
    check("no pair song after a stopped agent_story", s.mode == "trigger" and fa.last("song") in STORY_SONGS)

    # 12. the dark pause after a song: no trigger, chips ignored; stop skips it, play now plays from it
    fa = FakeActions(); s = Show(fa, 0); s.tick(PHASE_SECONDS)
    s.on_trigger_status(PHASE_SECONDS + 1, FIRST); end = PHASE_SECONDS + 100
    n = len(fa.calls); s.on_trigger_status(end, None)
    check("pause after the song: no trigger yet", s.mode == "gap" and ("trigger", TRIGGER_LIST[1]) not in fa.calls[n:])
    s.on_chip(end + 1, "A")
    check("chips ignored in the pause", s.chip_a is None and s.mode == "gap")
    s.tick(end + SONG_GAP_SECONDS - 0.1)
    check("pause lasts SONG_GAP_SECONDS", s.mode == "gap")
    s.tick(end + SONG_GAP_SECONDS)
    check("next trigger after the pause, full phase", s.mode == "trigger" and fa.last("trigger") == TRIGGER_LIST[1]
          and s.phase_left == PHASE_SECONDS)
    fa = FakeActions(); s = Show(fa, 0); s.tick(PHASE_SECONDS)
    s.on_trigger_status(PHASE_SECONDS + 1, FIRST); s.on_trigger_status(PHASE_SECONDS + 50, None)
    ok, _ = s.stop(PHASE_SECONDS + 51)
    check("stop skips the pause", ok and s.mode == "trigger" and fa.last("trigger") == TRIGGER_LIST[1])
    fa = FakeActions(); s = Show(fa, 0); s.tick(PHASE_SECONDS)
    s.on_trigger_status(PHASE_SECONDS + 1, FIRST); s.on_trigger_status(PHASE_SECONDS + 50, None)
    ok, _ = s.play_now(PHASE_SECONDS + 51)
    check("play now from the pause plays the next song", ok and s.mode == "song" and fa.last("song") == SECOND)
    run_song(s, PHASE_SECONDS + 52, SECOND)
    check("rotation keeps its order after play now from the pause", fa.last("trigger") == TRIGGER_LIST[1])
    fa = FakeActions(); s = Show(fa, 0); s.tick(PHASE_SECONDS); s.tick(PHASE_SECONDS + SONG_START_TIMEOUT + 1)
    check("no pause after a song that never started", s.mode == "trigger")
    fa = FakeActions(); s = Show(fa, 0); s.tick(PHASE_SECONDS)
    s.on_trigger_status(PHASE_SECONDS + 1, FIRST); s.on_trigger_status(PHASE_SECONDS + 50, None)
    st = s.state(PHASE_SECONDS + 51)
    check("state in the pause", st["mode"] == "gap" and st["playing"] is None and st["trigger_next"] == TRIGGER_LIST[1])

    # 13. song chances: how often a song plays in the order, the roll shown ahead is what plays
    def order_counts(chances, n, seed):
        s = Show(FakeActions(), 0, chances=chances, rng=random.Random(seed))
        counts = {x: 0 for x in SONG_ORDER}
        for _ in range(n):
            song = s._next_order_song()
            s.last_song = song
            counts[song] += 1
        return counts
    c = order_counts({}, 900, 1)
    check("all at 100 %: every song plays in turn", set(c.values()) == {100})
    c = order_counts({FIRST: 25, SECOND: 50}, 6000, 2)
    full = sum(c[x] for x in SONG_ORDER[2:]) / (len(SONG_ORDER) - 2)
    check(f"a 25 % song plays about a quarter as often ({c[FIRST] / full:.2f})", 0.2 < c[FIRST] / full < 0.3)
    check(f"a 50 % song plays about half as often ({c[SECOND] / full:.2f})", 0.43 < c[SECOND] / full < 0.57)
    c = order_counts({x: 10 for x in SONG_ORDER}, 900, 3)
    check("all songs low: the order still plays songs, none twice in a row", sum(c.values()) == 900)
    s = Show(FakeActions(), 0, chances={x: 10 for x in SONG_ORDER}, rng=random.Random(4))
    prev = None
    repeats = 0
    for _ in range(300):
        song = s._next_order_song(); repeats += song == prev; prev = song; s.last_song = song
    check("no song twice in a row with low chances", repeats == 0)
    shown_ok = True
    for seed in range(30):
        fa = FakeActions(); s = Show(fa, 0, chances={x: 50 for x in SONG_ORDER}, rng=random.Random(seed))
        t = 0
        for _ in range(4):
            shown = s.state(t)["next_song"]
            check_again = s.state(t + 1)["next_song"]
            s.tick(t + PHASE_SECONDS); t += PHASE_SECONDS
            shown_ok &= shown == check_again == fa.last("song")
            during = s.state(t + 1)["next_song"]
            t = run_song(s, t, fa.last("song"))
            shown_ok &= s.state(t)["next_song"] == during  # the song ending doesn't roll again
    check("the next song shown is the one that plays, and stays put", shown_ok)
    fa = FakeActions(); s = Show(fa, 0, chances={FIRST: 10}, rng=random.Random(5))
    ok, _ = s.set_next(FIRST); s.play_now(1)
    check("a picked song plays whatever its chance", ok and fa.last("song") == FIRST)
    fa = FakeActions(); s = Show(fa, 0)
    check("bad chances refused", not s.set_chance(FIRST, 101)[0] and not s.set_chance(FIRST, -1)[0]
          and not s.set_chance(FIRST, "50")[0] and not s.set_chance(FIRST, True)[0] and s.chances[FIRST] == 100)
    check("a chance can be set", s.set_chance(FIRST, 25)[0] and s.state(0)["chances"][FIRST] == 25)

    # 14. pair hashing: order-independent, roughly even, adding a song moves few pairs; over PAIR_SONGS, no chances
    check("pair song independent of tap order", pick_song("x1", "y2", SONG_ORDER) == pick_song("y2", "x1", SONG_ORDER))
    pairs = [(f"chip{i}", f"chip{i + 1000}") for i in range(5000)]
    counts = {s_: 0 for s_ in SONG_ORDER}
    for p in pairs:
        counts[pick_song(*p, SONG_ORDER)] += 1
    spread = max(counts.values()) / min(counts.values())
    check(f"pairs spread evenly over songs (max/min {spread:.2f})", spread < 1.15)
    more = SONG_ORDER + ["newsong"]
    moved = sum(pick_song(*p, SONG_ORDER) != pick_song(*p, more) for p in pairs) / len(pairs)
    check(f"adding a song moves only its share of pairs ({moved:.1%})", moved < 1.3 / len(more))
    same = True
    for i, p in enumerate(pairs[:200]):
        low = {x: (0 if x == pick_song(*p, PAIR_SONGS) else 10) for x in SONG_ORDER}  # its song off, the rest low
        fa = FakeActions(); s = Show(fa, 0, chances=low, order=list(reversed(SONG_ORDER)))
        s.on_chip(10, p[0]); s.on_chip(20, p[1])
        same &= s.pair_song == pick_song(*p, PAIR_SONGS)
    check("pair songs come from PAIR_SONGS, whatever the chances and the order", same)
    check("PAIR_SONGS are all show songs", set(PAIR_SONGS) <= set(SONG_ORDER) and PAIR_SONGS)

    # 15. devices for the control page
    dv = Devices()
    dv.on_message("thing/ring10/status", {"thingName": "ring10", "alive": True, "fw": 134}, 0)
    dv.on_message("thing/ring2/status", {"thingName": "ring2", "alive": True, "fw": 134}, 0)
    dv.on_message("thing/ring2/debug", {"now": {"trig": "buttons"}}, 0)
    dv.on_message("thing/lilum4/status", {"alive": False}, 0)
    dv.on_message(f"{MQTT_RFID_TOPIC}/box1/monitor", {"alive": True}, 0)
    v = {d["name"]: d for d in dv.view(5)}
    check("devices: rings by number first, then lilums, then boxes",
          [d["name"] for d in dv.view(5)][:4] == ["ring2", "ring10", "lilum4", "box1"])
    check("devices: states and what a ring plays", v["ring2"]["state"] == "on" and v["ring2"]["trig"] == "buttons"
          and v["lilum4"]["state"] == "off" and v["box1"]["state"] == "on" and v[f"box{NUM_BOXES}"]["state"] == "unknown")
    v = {d["name"]: d for d in dv.view(DEVICE_QUIET_SECONDS + 1)}
    check("devices: a ring whose reports stopped is quiet", v["ring2"]["state"] == "quiet" and v["ring10"]["state"] == "on")

    # 16. songs at 0 % (off): out of the order (a pick and the pair songs still play them)
    OFF = lambda *songs: {x: 0 for x in songs}
    ALL = lambda **kw: dict({x: 100 for x in SONG_ORDER}, **kw)
    fa = FakeActions(); s = Show(fa, 0, chances=OFF(FIRST))
    check("an off song is skipped in the order", s.state(0)["next_song"] == SECOND and s.state(0)["chances"][FIRST] == 0)
    fa = FakeActions(); s = Show(fa, 0, start_with_song=True, chances=OFF(FIRST))
    check("the opening song skips an off song", fa.last("song") == SECOND)
    fa = FakeActions(); s = Show(fa, 0); s.set_chance(SECOND, 0)
    s.tick(PHASE_SECONDS); t = run_song(s, PHASE_SECONDS, FIRST)
    check("the order goes past a song set to 0", s.state(t)["next_song"] == SONG_ORDER[2])
    s.set_chance(SECOND, 100); s.order_idx = 1
    check("a song set back above 0 is back in the order", s.state(t)["next_song"] == SECOND)
    fa = FakeActions(); s = Show(fa, 0); s.set_next(SECOND); s.set_chance(SECOND, 0)
    check("setting the picked song to 0 keeps the pick", s.state(0)["next_picked"] and s.state(0)["next_song"] == SECOND)
    fa = FakeActions(); s = Show(fa, 0, chances=OFF(SECOND))
    ok, _ = s.set_next(SECOND); s.play_now(1)
    check("an off song can be picked, and plays", ok and fa.last("song") == SECOND)
    check("unknown song can't be set", not s.set_chance("nope", 0)[0] and not s.set_next("nope")[0])
    pair = pick_song("A", "B", PAIR_SONGS)
    fa = FakeActions(); s = Show(fa, 0, chances=OFF(pair)); s.on_chip(10, "A"); s.on_chip(20, "B")
    check("an off song still plays as a pair song", s.pair_song == pair)
    fa = FakeActions(); s = Show(fa, 0); s.on_chip(10, "A"); s.on_chip(20, "B"); s.set_chance(pair, 0)
    s.on_trigger_status(21, s.expect); s.on_trigger_status(80, None)
    check("a waiting pair song set to 0 still plays", fa.last("song") == pair)
    fa = FakeActions(); s = Show(fa, 0); s.tick(PHASE_SECONDS); s.on_trigger_status(PHASE_SECONDS + 1, FIRST)
    s.set_chance(FIRST, 0)
    check("a song set to 0 while playing plays on", s.mode == "song" and s.state(PHASE_SECONDS + 2)["playing"] == FIRST)
    fa = FakeActions(); s = Show(fa, 0, chances=OFF(*[x for x in SONG_ORDER if x != FIRST]))
    check("the last song on can't be set to 0", not s.set_chance(FIRST, 0)[0] and s.state(0)["next_song"] == FIRST)
    s.last_song = FIRST
    check("the only song on plays even if it just played", s.state(0)["next_song"] == FIRST)
    s.set_chance(FIRST, 10)
    check("the only song on plays whatever its chance", s.state(0)["next_song"] == FIRST)

    # 17. the order: reordered on the control page, goes on from the song that was next
    REV = list(reversed(SONG_ORDER))
    fa = FakeActions(); s = Show(fa, 0, start_with_song=True, order=REV)
    check("a saved order is used, the show opens with its first song", fa.last("song") == REV[0] and s.state(0)["songs"] == REV)
    fa = FakeActions(); s = Show(fa, 0, order=["nope"] + SONG_ORDER[1:])
    check("a broken order falls back to SONG_ORDER", s.order == SONG_ORDER)
    fa = FakeActions(); s = Show(fa, 0)
    s.tick(PHASE_SECONDS); t = run_song(s, PHASE_SECONDS, FIRST)   # FIRST played, SECOND is coming
    new = [SECOND] + [x for x in SONG_ORDER if x != SECOND]
    new = new[3:] + new[:3]                                       # SECOND somewhere in the middle
    ok, _ = s.set_order(new)
    check("reordering keeps the song that was coming next", ok and s.state(t)["next_song"] == SECOND and s.state(t)["songs"] == new)
    s.tick(t + PHASE_SECONDS); t = run_song(s, t + PHASE_SECONDS, SECOND)
    check("then the order goes on in the new order", s.state(t)["next_song"] == new[(new.index(SECOND) + 1) % len(new)])
    check("bad orders refused", not s.set_order(new[1:])[0] and not s.set_order(new + [new[0]])[0]
          and not s.set_order(new[:-1] + ["nope"])[0] and not s.set_order("x")[0] and s.order == new)
    fa = FakeActions(); s = Show(fa, 0, order=REV); s.set_next(SONG_ORDER[0]); s.play_now(1)
    check("after a picked song the order goes on after it, in the order", s.state(2)["next_song"] == REV[(REV.index(SONG_ORDER[0]) + 1) % len(REV)])

    # 18. order and chances kept across restarts
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        path, old_path = os.path.join(tmp, "settings.json"), os.path.join(tmp, "off.json")
        check("no files: SONG_ORDER, all at 100", load_settings(path, old_path) == (SONG_ORDER, ALL()))
        with open(old_path, "w") as f:
            json.dump([SECOND, "gone"], f)
        check("the old on/off file: its songs start at 0", load_settings(path, old_path) == (SONG_ORDER, ALL(**OFF(SECOND))))
        save_settings(path, REV, ALL(**{FIRST: 25}))
        check("order and chances survive a restart (and the old file is then ignored)",
              load_settings(path, old_path) == (REV, ALL(**{FIRST: 25})))
        with open(path, "w") as f:
            json.dump({"order": [SECOND, "gone", SECOND, FIRST], "chances": {FIRST: 50, "gone": 10, SECOND: "x", SONG_ORDER[2]: 250}}, f)
        check("stale names, repeats and bad values are dropped; missing songs go at the end",
              load_settings(path) == ([SECOND, FIRST] + SONG_ORDER[2:], ALL(**{FIRST: 50})))
        with open(path, "w") as f:
            json.dump({"chances": {x: 0 for x in SONG_ORDER}}, f)
        check("all at 0 in the file: all at 100", load_settings(path) == (SONG_ORDER, ALL()))
        with open(path, "w") as f:
            f.write("{broken")
        check("a broken file: SONG_ORDER, all at 100", load_settings(path) == (SONG_ORDER, ALL()))

    # 19. pause: the show sends nothing, ignores chips; resume starts a trigger phase
    fa = FakeActions(); s = Show(fa, 0)
    s.tick(100); ok, _ = s.pause(100)
    check("pause between songs", ok and s.mode == "paused" and fa.last("boxes")[0] == BOX_OFF and s.state(100)["paused"])
    n = len(fa.calls)
    s.tick(100 + 10 * PHASE_SECONDS)
    s.on_chip(200, "A"); s.on_chip(210, "B")
    s.on_trigger_status(300, "my_test_song"); s.on_trigger_status(400, None); s.on_trigger_status(500, "other")
    check("paused: nothing sent, no songs, no re-sent trigger, chips ignored", len(fa.calls) == n and s.chip_a is None)
    check("paused: the page shows what the rings play", s.state(500)["on_air"] == "other")
    check("pause twice refused, stop refused while paused", not s.pause(501)[0] and not s.stop(501)[0])
    check("the next song can still be picked while paused", s.set_next(SECOND)[0] and s.state(502)["next_song"] == SECOND)
    ok, _ = s.resume(600)
    check("resume starts the same trigger with a full phase", ok and s.mode == "trigger" and fa.last("trigger") == TRIGGER_LIST[0]
          and s.phase_left == PHASE_SECONDS and fa.last("boxes") == READY)
    check("resume when not paused refused", not s.resume(601)[0])
    s.tick(600 + PHASE_SECONDS)
    check("after resume the show goes on (the picked song)", fa.last("song") == SECOND)
    fa = FakeActions(); s = Show(fa, 0); s.tick(PHASE_SECONDS); s.on_trigger_status(PHASE_SECONDS + 1, FIRST)
    s.pause(PHASE_SECONDS + 10)
    s.on_trigger_status(PHASE_SECONDS + 100, None)   # the cut song ends by itself
    check("pause during a song: its end is ignored", s.mode == "paused" and s.last_song == FIRST)
    s.resume(PHASE_SECONDS + 200)
    check("resume after a cut song: the next trigger", fa.last("trigger") == TRIGGER_LIST[1] and s.state(PHASE_SECONDS + 200)["next_song"] == SECOND)
    fa = FakeActions(); s = Show(fa, 0); s.on_chip(10, "A"); s.on_chip(20, "B")
    s.pause(30); s.resume(40)
    check("pause during agent_story drops the chip and the pair song", s.pair_song is None and s.chip_a is None
          and fa.last("trigger") == TRIGGER_LIST[0])
    fa = FakeActions(); s = Show(fa, 0); s.tick(PHASE_SECONDS); s.on_trigger_status(PHASE_SECONDS + 1, FIRST)
    s.on_trigger_status(PHASE_SECONDS + 50, None); s.pause(PHASE_SECONDS + 51)
    s.tick(PHASE_SECONDS + 51 + SONG_GAP_SECONDS)
    check("pause in the pause after a song: no trigger at its end", s.mode == "paused")
    s.resume(PHASE_SECONDS + 60)
    check("then resume plays the next trigger", fa.last("trigger") == TRIGGER_LIST[1])
    fa = FakeActions(); s = Show(fa, 0); s.pause(5)
    ok, _ = s.play_now(10)
    check("play now while paused plays the next song", ok and s.mode == "song" and fa.last("song") == FIRST)
    run_song(s, 10, FIRST)
    check("after it, the trigger the pause had cut", fa.last("trigger") == TRIGGER_LIST[0] and s.mode == "trigger")
    fa = FakeActions(); s = Show(fa, 0, start_with_song=True, paused=True)
    check("starting paused: nothing played or triggered", s.mode == "paused" and fa.last("song") is None
          and fa.last("trigger") is None and fa.last("boxes")[0] == BOX_OFF)
    s.resume(1)
    check("resume after starting paused: the first trigger", fa.last("trigger") == TRIGGER_LIST[0] and s.mode == "trigger")

    # 20. volume through amixer (a fake runner)
    SGET = ("Simple mixer control 'Digital',0\n  Capabilities: pvolume pswitch\n  Limits: Playback 0 - 207\n"
            "  Front Left: Playback 180 [87%] [-13.50dB] [on]\n  Front Right: Playback 180 [87%] [-13.50dB] [on]\n")
    check("amixer output parsed", parse_amixer(SGET) == {"percent": 87, "db": -13.5, "muted": False})
    check("amixer muted parsed", parse_amixer(SGET.replace("[on]", "[off]"))["muted"])
    check("amixer junk: None", parse_amixer("amixer: Unable to find simple control") is None and parse_amixer(None) is None)
    ran = []
    def fake_amixer(args):
        ran.append(args)
        if "fail" in args:
            raise OSError("boom")
        return SGET.replace("[87%]", "[40%]") if "40%" in args else SGET
    vol = Volume(card=0, control="Digital", run=fake_amixer)
    check("volume read", vol.get(0) == {"percent": 87, "db": -13.5, "muted": False} and ran[-1] == ["amixer", "-M", "-c", "0", "sget", "Digital"])
    vol.get(1)
    check("volume read is cached for a few seconds", len(ran) == 1)
    ok, _ = vol.set(40)
    check("volume set", ok and ran[-1][-2:] == ["Digital", "40%"] and vol.get(1)["percent"] == 40 and vol.saved() == {"percent": 40, "muted": False})
    ok, _ = vol.set(muted=True)
    check("mute set", ok and ran[-1][-1] == "mute")
    check("bad volumes refused", not vol.set(101)[0] and not vol.set(-1)[0] and not vol.set("50")[0]
          and not vol.set(True)[0] and not vol.set(muted="yes")[0] and not vol.set()[0])
    vol = Volume(control="fail", run=fake_amixer)
    check("amixer failing: no volume, set refused", vol.get(0) is None and not vol.set(50)[0] and vol.saved() is None)

    # 20b. brightness: the page sets the rings (and Home Assistant when let go), Home Assistant's slider is relayed
    sent = []
    br = Brightness(lambda topic, payload: sent.append((topic, json.loads(payload)[BRIGHTNESS_FIELD])))
    ok, _ = br.set(0.4, final=False, now=1)
    check("brightness while dragging: rings only", ok and sent == [(MQTT_BRIGHTNESS_TOPIC, 0.4)] and br.value == 0.4)
    sent.clear(); br.set(0.45, now=2)
    check("brightness let go: rings and Home Assistant", sent == [(MQTT_BRIGHTNESS_TOPIC, 0.45), (MQTT_MANUAL_BRIGHTNESS_TOPIC, 0.45)])
    sent.clear()
    br.on_message(MQTT_BRIGHTNESS_TOPIC, {BRIGHTNESS_FIELD: 0.45}, 3)
    br.on_message(MQTT_MANUAL_BRIGHTNESS_TOPIC, {BRIGHTNESS_FIELD: 0.45}, 3)
    br.on_message(MQTT_MANUAL_BRIGHTNESS_TOPIC, {BRIGHTNESS_FIELD: "0.4500001"}, 3)  # Home Assistant's echo
    check("our own messages coming back change nothing", sent == [] and br.changed_at == 2)
    br.on_message(MQTT_MANUAL_BRIGHTNESS_TOPIC, {BRIGHTNESS_FIELD: 0.8}, 4)
    check("Home Assistant's slider is passed on to the rings", sent == [(MQTT_BRIGHTNESS_TOPIC, 0.8)] and br.value == 0.8 and br.changed_at == 4)
    sent.clear(); br.on_message(MQTT_BRIGHTNESS_TOPIC, {BRIGHTNESS_FIELD: 0.3}, 5)
    check("someone else's brightness is shown, not re-sent", sent == [] and br.value == 0.3)
    br.on_message(MQTT_MANUAL_BRIGHTNESS_TOPIC, {BRIGHTNESS_FIELD: 7}, 6); br.on_message(MQTT_MANUAL_BRIGHTNESS_TOPIC, {}, 6)
    br.on_message(MQTT_MANUAL_BRIGHTNESS_TOPIC, [1], 6)
    check("bad brightness messages ignored", sent == [] and br.value == 0.3)
    check("bad brightness values refused", not br.set(1.5)[0] and not br.set(-0.1)[0] and not br.set("0.5")[0]
          and not br.set(None)[0] and not br.set(True)[0] and sent == [])
    br = Brightness(lambda topic, payload: sent.append((topic, json.loads(payload)[BRIGHTNESS_FIELD])))
    sent.clear(); br.on_message(MQTT_MANUAL_BRIGHTNESS_TOPIC, {BRIGHTNESS_FIELD: 0.6}, 0)
    check("retained Home Assistant level at start is passed on", sent == [(MQTT_BRIGHTNESS_TOPIC, 0.6)])

    # 21. pause, volume and brightness kept in the settings file
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "settings.json")
        check("no file: nothing saved", load_saved(path) == {})
        save_settings(path, REV, ALL(), paused=True, volume={"percent": 60, "muted": True}, brightness=0.35)
        check("pause, volume and brightness survive a restart",
              load_saved(path) == {"paused": True, "volume": {"percent": 60, "muted": True}, "brightness": 0.35}
              and load_settings(path) == (REV, ALL()))
        save_settings(path, REV, ALL(), paused=False, volume=None)
        check("no volume: none saved", load_saved(path) == {"paused": False})
        with open(path, "w") as f:
            json.dump({"paused": "yes", "volume": {"percent": 300}, "brightness": 2}, f)
        check("bad pause and volume values dropped", load_saved(path) == {})
        with open(path, "w") as f:
            json.dump({"phase_seconds": 90, "story_chance": 25, "paused": False}, f)
        check("the phase time and story chance are kept", load_saved(path) == {"phase_seconds": 90, "story_chance": 25,
                                                                             "paused": False})

    # 20. chip taps: tap log, counters, pairs (kept over a restart)
    SP = "589af003"  # on the special list (as "58:9A:F0:03")
    check("special by uid: case, spaces and colons don't matter", is_special(SP, SPECIAL_UIDS)
          and is_special("58 9A F0 03", SPECIAL_UIDS) and not is_special("589af004", SPECIAL_UIDS))
    with tempfile.TemporaryDirectory() as tmp:
        taps, stats_p, pairs_p = (os.path.join(tmp, n) for n in ("taps.csv", "stats.json", "pairs.csv"))
        zero = lambda: 0.0  # noqa: E731
        fa = FakeActions()
        s = Show(fa, 0, stats=TapStats(stats_p, clock=zero), taplog=TapLog(taps, clock=zero),
                 pairlog=PairLog(pairs_p, clock=zero))
        s.on_chip(10, "A", "box1", "ab" * 16)
        s.on_chip(12, "A", "box2")
        s.on_chip(14, "B", "box3")
        pair = pick_song("A", "B", PAIR_SONGS)
        check("taps counted per result", s.stats.counts == {"agent": 1, "same_chip": 1, "pair": 1}
              and s.stats.taps == 3 and s.stats.view()["chips"] == 2)
        check("the pair listed", s.pairlog.pairs == [{"time": _stamp(0.0), "a": "A", "b": "B", "song": pair}]
              and s.state(15)["pair_count"] == 1 and s.state(15)["pairs"][0]["song"] == pair)
        s.on_trigger_status(15, s.expect)
        s.on_chip(16, "C")
        s.on_trigger_status(40, None)
        check("the pair song counted as a pair play", fa.last("song") == pair and s.stats.songs == {pair: 1}
              and s.stats.song_wins == {pair: 1})
        with open(taps, encoding="utf-8", newline="") as f:
            rows = list(csv.reader(f))
        check("tap log: header, box, result, mode, data", rows[0] == list(TapLog.FIELDS) and len(rows) == 5
              and rows[1][1:] == ["A", "box1", "agent", "", "trigger", "ab" * 16, ""]
              and rows[3][1:6] == ["B", "box3", "pair", pair, "agent"]
              and rows[4][3:5] == ["ignored", "story playing"])
        check("counters and pairs kept over a restart", TapStats(stats_p).view()["counts"] == s.stats.counts
              and PairLog(pairs_p).pairs == s.pairlog.pairs)
        check("last chip shown", s.state(20)["last_chip"] == {"uid": "C", "ago": 4, "special": False})
        s.reset_stats(50)
        check("reset: counters zero, the pair list kept", s.stats.taps == 0 and s.stats.songs == {}
              and len(s.pairlog.pairs) == 1)

    # 21. special chips: their audio as a first chip (clock paused), pair like any chip as a second one
    fa = FakeActions(); s = Show(fa, 0)
    s.on_chip(60, SP)
    check("a special chip: its audio, boxes confetti", fa.last("song") == SPECIAL_AUDIO and s.mode == "special"
          and fa.last("boxes") == (BOX_PATTERN, BOX_READY_COLORS[0]) and s.chip_a is None)
    check("counted as special", s.stats.counts == {"special": 1} and s.stats.special_taps == 1
          and s.state(61)["last_chip"]["special"])
    s.on_chip(61, "X")
    check("a chip during it: ignored", s.mode == "special" and s.tap == ("ignored", "special audio playing"))
    s.on_trigger_status(62, SPECIAL_AUDIO)
    s.tick(60 + PHASE_SECONDS + 10)
    check("the phase clock waits for it", s.mode == "special")
    s.on_trigger_status(300, None)
    check("its end: the trigger goes on with its time left", s.mode == "trigger"
          and fa.last("trigger") == TRIGGER_LIST[0] and s.phase_left == PHASE_SECONDS - 60)
    s.on_chip(310, "A"); s.on_chip(312, SP)
    check("a special chip as the second chip: a pair", s.mode == "story" and s.tap[0] == "pair"
          and s.stats.special_taps == 2 and s.stats.view()["special_chips"] == 1)
    fa = FakeActions(); s = Show(fa, 0); s.on_chip(5, SP); s.stop(6)
    check("stop the special audio: the trigger", s.mode == "trigger" and s.expect is None)

    # 22. audios from the control page
    check("page audios: agent1, the agent stories, br26_sheep", PAGE_AUDIOS == ["agent1", "agent_story1",
                                                                              "agent_story2", "br26_sheep"])
    fa = FakeActions(); s = Show(fa, 0)
    ok, _ = s.play_audio("agent_story1", 30)
    check("play an audio: it plays, boxes ready", ok and s.mode == "audio" and fa.last("song") == "agent_story1"
          and s.state(31)["audio"] == "agent_story1" and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[0]))
    s.on_trigger_status(31, "agent_story1")
    s.tick(30 + PHASE_SECONDS + 50)
    check("the phase end doesn't cut it", s.mode == "audio" and fa.last("song") == "agent_story1")
    s.on_trigger_status(400, None)
    check("its end: the trigger with its time left", s.mode == "trigger" and s.phase_left == PHASE_SECONDS - 30)
    check("not a page audio: refused", not s.play_audio("aladdin", 401)[0] and not s.play_audio(None, 401)[0])
    s.play_audio(SPECIAL_AUDIO, 402); s.on_chip(403, "A")
    check("a chip cuts it: agent", s.mode == "agent" and fa.last("song") == AGENT_SONG and s.chip_a == "A")
    ok, _ = s.play_audio("agent1", 404)
    check("it drops a chip waiting for a second one", ok and s.chip_a is None and s.mode == "audio")
    s.stop(405)
    check("stop it: the trigger", s.mode == "trigger")
    s.tick(405 + PHASE_SECONDS)
    check("not during a song", s.mode == "song" and not s.play_audio("agent1", 406)[0])
    fa = FakeActions(); s = Show(fa, 0, paused=True)
    check("not when paused", not s.play_audio("agent1", 5)[0] and s.mode == "paused")
    fa = FakeActions(); fa.fail.add("agent1"); s = Show(fa, 0)
    ok, _ = s.play_audio("agent1", 5)
    check("an audio that can't start: refused, the trigger goes on", not ok and s.mode == "trigger")

    # 23. the phase time from the control page
    fa = FakeActions(); s = Show(fa, 0)
    ok, _ = s.set_phase_seconds(300, 100)
    s.tick(299)
    check("longer: the phase going on takes it, from its start", ok and s.mode == "trigger" and s.phase_seconds == 300)
    s.tick(300)
    check("then the song", s.mode == "song")
    t = run_song(s, 300, s.expect)
    s.tick(t + 299)
    check("the next phases take it", s.mode == "trigger")
    fa = FakeActions(); s = Show(fa, 0); s.set_phase_seconds(60, 90)
    check("shorter than the phase so far: the song at once", s.mode == "song")
    fa = FakeActions(); s = Show(fa, 0); s.on_chip(30, "A"); s.set_phase_seconds(60, 40)
    s.on_trigger_status(41, AGENT_SONG); s.on_trigger_status(50, None)
    s.tick(50 + 29)
    check("during agent: the trigger after it has what is left of the new time", s.mode == "trigger")
    s.tick(50 + 30)
    check("then the song", s.mode == "song")
    check("bad phase times refused", not s.set_phase_seconds(30, 1)[0] and not s.set_phase_seconds(301, 1)[0]
          and not s.set_phase_seconds(True, 1)[0] and not s.set_phase_seconds("90", 1)[0])
    fa = FakeActions(); s = Show(fa, 0, phase_seconds=90); s.tick(89)
    check("a phase time given at start", s.mode == "trigger" and s.state(1)["phase_seconds"] == 90)
    s.tick(90)
    check("then the song", s.mode == "song")

    print(f"\n{len(fails)} failed" if fails else "\nall passed")
    return 1 if fails else 0


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        sys.exit(selftest())
    run_live()
