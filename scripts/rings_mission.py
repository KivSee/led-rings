"""
Rings mission show: songs, and between them a phase with a story and the chip mission.
(rings_show.py is the earlier show, with agent / agent_story and pair songs; only one of them runs at a time.)

Cycle
  Phase (between songs; its time is set on the control page, PHASE_SECONDS at first, and counts from its start): one of STORY_AUDIO (in turn) plays at its start (in story_chance % of the
  phases, set on the control page; the others start on the background), then the background (TRIGGER_LIST, in turn
  per phase). Chips are accepted all through the phase, the story included (a chip cuts it).
  When the phase time is up the next song in the order plays (each song with its chance, as in rings_show.py). If a
  chip flow is still going on, no new chips are taken and the song waits until the flow is over. After a song, a dark
  pause of SONG_GAP_SECONDS (chips ignored), then the next phase.

Chips (two lists in CHIPS_FILE: on mission, winners)
  New chip (on neither list): EXPLAIN_AUDIO (the mission; asks for the same chip again). The same chip again while
    it plays or up to REPEAT_GRACE seconds after it: ACCEPTED_AUDIO, and the chip goes on the mission list. The same
    chip within REPEAT_MIN seconds of the first tap is ignored (a chip wobbling on the reader is read again). Another
    chip meanwhile: the first one is dropped and the new one starts its own flow. Chips are ignored while
    ACCEPTED_AUDIO plays (as during the count audio).
  On-mission chip: a group starts (the boxes turn one ring off) and SPEECH_AUDIO plays, if there is one (None: no
    speech; an audio that plays is cut and the group waits on the background at once). Other chips join the group (any
    chip not in it yet, new or winner chips too; a chip already in the group does nothing). The first one to join cuts
    the speech. Once the speech is over (ended or cut) the group waits GROUP_WAIT seconds, and each chip that joins adds GROUP_EXTRA
    seconds. While it waits WAIT_AUDIO plays once (chips joining don't restart it) and the boxes count the time down.
    With a JOIN_AUDIO, each chip that joins cuts it with that, after which WAIT_AUDIO plays again.
    At the end, or at once with the 4th chip, the count audio plays: COUNT_AUDIO[1-4] (not cut by chips).
  Four chips (an on-mission chip and 3 more) = win: the on-mission chip that started the group goes on the winners
    list (off the mission list); the other 3 keep whatever status they had (new, on the mission or winner), and
    after the count audio the first chip's winner song plays.
  Special chip (SPECIAL_UIDS): SPECIAL_AUDIO plays, cutting the story, the background or a new chip's explanation,
    then the background again. It never gets the mission (can't start a group), but joins a group like any chip;
    ignored during the count, the accepted audio or another special chip's audio. It overrules the chip lists and
    changes none of them.
  Winner chip: its winner song plays (per chip: rendezvous hashing over WINNER_SONGS, not the song that just played).
  A winner song ends the phase; a new phase (story included) starts after it. It doesn't take the order song's
  place, and the order doesn't play the same song twice in a row.
  Audios (story, explain, speech) are cut by the next chip's audio (JOIN_AUDIO when a chip joins a group). All the
  audios play through the trigger service as songs: each needs a .wav or .mp3 on the Pi and a sequence.

Boxes (esp32-Kivsee-box): ready color per phase, all 4 rings lit; a group turns one ring off per chip in it (bits
  4-5 of color, firmware with the number field); rainbow while waiting for a new chip to be tapped again and for the
  win; confetti for the count audio; off during songs and the pause after them. Without that firmware, the boxes
  just keep the ready color in a group.

Control page (http://<pi>:SHOW_UI_PORT/): as rings_show.py (play now, stop, pause, next song, chances, order,
  brightness, volume, devices), plus the story chance, what the chip flow is doing and the two lists, which can be
  cleared. The last chip tapped (taken or ignored) is shown, with buttons to take it off either list. Chip taps:
  how long the show has run, and tap counters (taps, different chips, per result) kept in STATS_FILE over restarts
  until reset on the page. Every tap is also a row in TAPS_FILE (CSV: time, uid, box, status before, result, detail,
  show mode), which is never reset. Every win is a row in WINS_FILE (time, leader, agent2-4), listed on the page.
  Stop: a song goes on to the next phase; in a phase, the audio and chip flow stop (the background goes on); in the
  pause after a song, the next phase starts.

Usage
  python scripts/rings_mission.py               # run the show (Ctrl+C to quit); needs rings_show.py beside it
  python scripts/rings_mission.py --selftest    # run the scenario tests, no network
"""

import csv
import hashlib
import json
import os
import queue
import random
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rings_show as rs  # noqa: E402  the shared I/O: trigger service, MQTT boxes, devices, volume, brightness

# --- show configuration -------------------------------------------------------

TRIGGER_LIST = ["background", "background2", "background3"]
SONG_ORDER = ["el_jaguar", "loop", "aladdin", "alor", "inequal", "jamaican_bam_bam", "buttons", "shemesh", "children"]
WINNER_SONGS = list(SONG_ORDER)   # the songs winner chips get, per chip
CHANCE_STEPS = (0, 10, 25, 50, 75, 100)
ORDER_ROLL_PASSES = 20
PHASE_SECONDS = 2 * 60         # the default; set on the control page (saved with the settings)
PHASE_STEPS = (60, 90, 120, 180, 300)  # the page's choices; set_phase_seconds takes PHASE_MIN-PHASE_MAX
PHASE_MIN, PHASE_MAX = 60, 300  # under a minute a story (30-39 s) leaves no time for chips
SONG_GAP_SECONDS = 3.0
SONG_START_TIMEOUT = 20.0
TRIGGER_RESEND_GUARD = 3.0

# Audios (each is a .wav in ~/Music plus a dark sequence, src/songs/mission_audio.ts)
STORY_AUDIO = ["story1", "story2", "story3", "story4"]  # in turn, one per phase
STORY_CHANCE = 100  # % of phases that start with a story (the next one in turn); the rest go straight to the background.
                    # The control page sets it (saved with the settings).
EXPLAIN_AUDIO = "mission"         # a new chip: the mission, tap the same chip again
ACCEPTED_AUDIO = "op_stages"      # the same chip again: on the mission
# Special chips (SPECIAL_UIDS): SPECIAL_AUDIO plays for them (a phase audio, as the mission's; then the background
# again). They never get the mission, but they join a group like any chip. Special overrules the chip lists.
# UIDs as the box sends them (lowercase hex, e.g. "a1b2c3d4"); case, spaces and colons don't matter.
SPECIAL_AUDIO = "br26_sheep"
SPECIAL_UIDS = {
    "58:9A:F0:03", "90:CD:65:70", "90:1C:63:70", "FB:8B:F7:3C", "64:C2:65:70", "87:52:62:70",
    "9D:FC:F0:03", "76:E8:62:70", "45:E5:61:70", "97:D2:F0:03", "E8:A1:F6:3C", "53:BB:62:70",
    "83:42:62:70", "0E:6F:62:70", "5C:3D:62:70", "FA:99:F0:03", "FE:15:F0:03", "A8:C7:F6:3C",
    "2A:A7:62:70", "F3:15:62:70", "A5:ED:62:70", "8E:83:62:70",
}
# the control page's audio buttons (between songs; each plays as a story)
PAGE_AUDIOS = STORY_AUDIO + [EXPLAIN_AUDIO, ACCEPTED_AUDIO, SPECIAL_AUDIO]
SPEECH_AUDIO = "join"            # an on-mission chip back: before the wait (None: no speech, the group waits at once)
WAIT_AUDIO = "clock_ticking"      # the group waits for chips: plays once, chips don't cut it (None: silent). 25.2 s, the
                                  # longest wait ~26 s (GROUP_WAIT + 2 x GROUP_EXTRA, the 4th chip ends it): its end is silent
JOIN_AUDIO = None                 # a chip joins the group: cuts WAIT_AUDIO, plays once, then WAIT_AUDIO again (None: none)
COUNT_AUDIO = {1: "one_agent", 2: "two_agents", 3: "three_agents", 4: "win"}  # 4 = win
MAX_GROUP = 4
REPEAT_GRACE = 10.0   # seconds after EXPLAIN_AUDIO to tap the same chip again
REPEAT_MIN = 5.0      # the same chip sooner than this after the first tap is ignored (not taken as the second tap)
GROUP_WAIT = 10.0     # seconds the group waits for more chips once the speech is over
GROUP_EXTRA = 8.0     # seconds more for each chip that joins

SHOW_UI_PORT = int(os.environ.get("SHOW_UI_PORT", "8090"))
SETTINGS_FILE = os.environ.get("MISSION_SETTINGS_FILE", os.path.expanduser("~/rings_mission_settings.json"))
CHIPS_FILE = os.environ.get("MISSION_CHIPS_FILE", os.path.expanduser("~/rings_mission_chips.json"))
TAPS_FILE = os.environ.get("MISSION_TAPS_FILE", os.path.expanduser("~/rings_chip_taps.csv"))      # every tap, never reset
STATS_FILE = os.environ.get("MISSION_STATS_FILE", os.path.expanduser("~/rings_mission_stats.json"))  # the counters
WINS_FILE = os.environ.get("MISSION_WINS_FILE", os.path.expanduser("~/rings_mission_wins.csv"))  # every win: leader, agents
WINS_SHOWN = 50  # the control page lists the latest wins

BOX_OFF, BOX_PATTERN, BOX_COLOR = rs.BOX_OFF, rs.BOX_PATTERN, rs.BOX_COLOR
BOX_READY_COLORS = rs.BOX_READY_COLORS
BOX_RAINBOW_COLOR = rs.BOX_RAINBOW_COLOR
BOX_RINGS_OFF_SHIFT = 4   # color bits 4-5: how many of the box's 4 rings to turn off


def log(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def winner_song(uid, songs, avoid=None):
    """A winner chip's song: rendezvous hashing over songs, the best one that isn't `avoid`."""
    ranked = sorted(songs, key=lambda s: hashlib.sha256(f"{uid}|{s}".encode()).digest(), reverse=True)
    return next((s for s in ranked if s != avoid), ranked[0])


def load_settings(path):
    """(order, chances): as rings_show.load_settings, over this show's SONG_ORDER."""
    order = list(SONG_ORDER)
    chances = {s: 100 for s in SONG_ORDER}
    saved = rs._read_json(path)
    if isinstance(saved, dict):
        if isinstance(saved.get("order"), list):
            names = list(dict.fromkeys(x for x in saved["order"] if x in chances))
            order = names + [x for x in SONG_ORDER if x not in names]
        for song, chance in (saved.get("chances") if isinstance(saved.get("chances"), dict) else {}).items():
            if song in chances and isinstance(chance, (int, float)) and not isinstance(chance, bool):
                chances[song] = int(max(0, min(100, chance)))
    if not any(chances.values()):
        chances = {s: 100 for s in SONG_ORDER}
    return order, chances


class ChipLists:
    """The on-mission and winner chips, kept in a JSON file (path None: memory only, for the tests)."""

    def __init__(self, path=None):
        self.path = path
        self.on_mission, self.winners = [], []
        saved = rs._read_json(path) if path else None
        if isinstance(saved, dict):
            self.winners = list(dict.fromkeys(str(x) for x in saved.get("winners") or [] if isinstance(x, (str, int))))
            self.on_mission = [x for x in dict.fromkeys(str(x) for x in saved.get("on_mission") or []
                                                        if isinstance(x, (str, int))) if x not in self.winners]

    def status(self, uid):
        return "winner" if uid in self.winners else "on_mission" if uid in self.on_mission else "new"

    def add_mission(self, uid):
        if uid not in self.on_mission and uid not in self.winners:
            self.on_mission.append(uid)
            self.save()

    def win(self, uids):
        for uid in uids:
            if uid in self.on_mission:
                self.on_mission.remove(uid)
            if uid not in self.winners:
                self.winners.append(uid)
        self.save()

    def remove(self, uid, which):
        """Take one chip off a list (on_mission or winners); True if it was on it."""
        lst = self.on_mission if which == "on_mission" else self.winners
        if uid not in lst:
            return False
        lst.remove(uid)
        self.save()
        return True

    def clear(self, which):
        if which in ("on_mission", "all"):
            self.on_mission = []
        if which in ("winners", "all"):
            self.winners = []
        self.save()

    def save(self):
        if not self.path:
            return
        try:
            tmp = self.path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"on_mission": self.on_mission, "winners": self.winners}, f, indent=1)
            os.replace(tmp, self.path)
        except OSError as e:
            log(f"could not save the chip lists: {e}")


# What the show did with a tap (the tap log's result column and the counters):
#   explain      a new chip: the mission explained          accepted     the same chip again: on the mission
#   too_soon     the same chip again under REPEAT_MIN       group_start  an on-mission chip starts a group
#   join         a chip joins a group (detail: n of 4)      win          the 4th chip joins: a win
#   in_group     a chip already in the group                winner_song  a winner chip: its song (detail)
#   ignored      not taken (detail: song, gap, paused, count audio, accepted audio, phase over)
#   special      a special chip: SPECIAL_AUDIO (in a group it joins; ignored during the count, the accepted audio or
#                another special chip's audio)
TAP_RESULTS = ("explain", "accepted", "too_soon", "group_start", "join", "win", "in_group", "winner_song", "special",
               "ignored")


def uid_key(uid):
    """A UID as the box sends it: lowercase hex, no spaces or colons."""
    return "".join(c for c in str(uid).lower() if c not in " :-")


def is_special(uid, special_uids=()):
    """A special chip: its UID is in special_uids (any case, spaces or colons)."""
    return uid_key(uid) in {uid_key(u) for u in special_uids}


class TapStats:
    """The counters: total taps, unique chips, taps per result, and plays per song (winner plays included, and
    counted apart in song_wins), since `since` (epoch seconds). Saved to path
    on every tap (kept over restarts) until reset from the control page. path None: in memory only."""

    def __init__(self, path=None, clock=time.time):
        self.path, self.clock = path, clock
        self._fresh()
        saved = rs._read_json(path) if path else None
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
        self.songs, self.song_wins = {}, {}  # plays per song (winner plays included), and its winner plays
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


class TapLog:
    """Every chip tap, one CSV row: time (local), uid, box, status_before, result (TAP_RESULTS), detail, show_mode,
    data (the chip's data block as the box read it, hex; empty if it couldn't), special (1 for a chip on the special
    list). Appended, never reset. path None: no file."""
    FIELDS = ("time", "uid", "box", "status_before", "result", "detail", "show_mode", "data", "special")

    def __init__(self, path=None, clock=time.time):
        self.path, self.clock = path, clock
        self.checked = False

    def _upgrade(self):
        """A file from before the last columns (data, special): rewrite it with them (empty for the old rows)."""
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
        log(f"tap log {self.path}: columns {', '.join(self.FIELDS[len(rows[0]):])} added")

    def write(self, uid, box, status_before, result, detail, mode, data=None, special=False):
        if not self.path:
            return
        if not self.checked:
            try:
                self._upgrade()
            except OSError as e:
                log(f"could not upgrade the tap log: {e}")
        t = self.clock()
        stamp = _stamp(t) + f".{int(t % 1 * 1000):03d}"
        try:
            new = not os.path.exists(self.path) or os.path.getsize(self.path) == 0
            with open(self.path, "a", encoding="utf-8", newline="") as f:
                w = csv.writer(f)
                if new:
                    w.writerow(self.FIELDS)
                w.writerow((stamp, uid, box or "", status_before, result, detail, mode, data or "",
                            "1" if special else ""))
        except OSError as e:
            log(f"could not write the tap log: {e}")


def _stamp(t):
    return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(t))


class WinLog:
    """Every win, one CSV row: time (local), leader (the on-mission chip that started the group and went on the
    winners list), agent2-4 (the other chips, in the order they joined). Appended, never cleared; read back at start
    so the page can list the latest WINS_SHOWN. path None: in memory only."""
    FIELDS = ("time", "leader", "agent2", "agent3", "agent4")

    def __init__(self, path=None, clock=time.time):
        self.path, self.clock = path, clock
        self.wins = []  # {"time": "...", "leader": uid, "agents": [uid, ...]}, oldest first
        if path and os.path.exists(path):
            try:
                with open(path, encoding="utf-8", newline="") as f:
                    for row in csv.DictReader(f):
                        agents = [row.get(k) for k in self.FIELDS[2:] if row.get(k)]
                        if row.get("leader"):
                            self.wins.append({"time": row.get("time", ""), "leader": row["leader"], "agents": agents})
            except (OSError, csv.Error) as e:
                log(f"could not read the win list {path}: {e}")

    def write(self, leader, agents):
        win = {"time": _stamp(self.clock()), "leader": leader, "agents": list(agents)}
        self.wins.append(win)
        if not self.path:
            return
        try:
            new = not os.path.exists(self.path) or os.path.getsize(self.path) == 0
            with open(self.path, "a", encoding="utf-8", newline="") as f:
                w = csv.writer(f)
                if new:
                    w.writerow(self.FIELDS)
                w.writerow([win["time"], leader] + (list(agents) + ["", "", ""])[:3])
        except OSError as e:
            log(f"could not write the win list: {e}")


# --- the show state machine (no I/O: actions are injected, time is passed in) ---

class MissionShow:
    """mode: phase (between songs: story, background and chips) | song | gap (dark pause after a song) | paused.
    In a phase, flow is the chip flow going on (None, or a dict with type explain / accepted / group / count) and
    expect the audio or song we started and watch on the trigger topic (expect_kind: story, explain, accepted,
    speech, count, song)."""

    def __init__(self, actions, now, lists=None, start_with_song=False, chances=None, order=None, rng=None,
                 paused=False, story_chance=STORY_CHANCE, stats=None, taplog=None, winlog=None,
                 phase_seconds=PHASE_SECONDS):
        self.a = actions
        self.phase_seconds = phase_seconds
        self.phase_start = None
        self.started = now
        self.stats = stats or TapStats()    # no file unless given one
        self.taplog = taplog or TapLog()
        self.winlog = winlog or WinLog()
        self.story_chance = story_chance
        self.lists = lists or ChipLists()
        self.order = list(order) if order and sorted(order) == sorted(SONG_ORDER) else list(SONG_ORDER)
        self.chances = {s: 100 for s in SONG_ORDER}
        self.chances.update({s: c for s, c in (chances or {}).items() if s in self.chances})
        self.rng = rng or random.Random()
        self._roll = None
        self.order_idx = 0
        self.next_pick = None
        self.last_song = None
        self.mode = "phase"
        self.trig_idx = 0
        self.story_idx = 0
        self.phase_end = None
        self.closing = False          # the phase time is up; the song waits for the chip flow to end
        self.gap_until = None
        self.flow = None
        self.expect = None
        self.expect_kind = None
        self.expect_seen = False
        self.expect_since = 0.0
        self.last_trigger_sent = -1e9
        self.on_air = None
        self.last_chip = None  # (uid, when): the last chip tapped, taken or ignored (for the control page)
        self.box_look = None   # (look, rings_off): the last look sent to the boxes, re-sent after a tap that changes nothing
        if paused:
            self.mode = "paused"
            self._boxes("off")
            log("show paused (resume on the control page)")
        elif start_with_song:
            self.trig_idx = -1        # the song's end moves the rotation on to the first trigger
            self._play_song(now, self._next_order_song())
        else:
            self._start_phase(now)

    # -- boxes --
    def _box_color(self):
        return BOX_READY_COLORS[self.trig_idx % len(BOX_READY_COLORS)]

    def _boxes(self, look, rings_off=0, countdown=None):
        """countdown: seconds left; the lit rings drain over it (refilled by every new value)."""
        self.box_look = (look, rings_off)
        if look == "ready":
            self.a.boxes(BOX_COLOR, self._box_color() | (min(rings_off, 3) << BOX_RINGS_OFF_SHIFT),
                         countdown_ms=round(countdown * 1000) if countdown else None)
        elif look == "rainbow":
            self.a.boxes(BOX_COLOR, BOX_RAINBOW_COLOR)
        elif look == "confetti":
            self.a.boxes(BOX_PATTERN, self._box_color())
        else:
            self.a.boxes(BOX_OFF, self._box_color())

    def _restore_boxes(self, now):
        """A tap that changes nothing: the box turned itself rainbow on reading the chip (firmware), so send its look
        again, the countdown as it is now (the time left of the group's wait)."""
        if self.box_look is None:
            return
        look, rings_off = self.box_look
        flow = self.flow
        countdown = None
        if look == "ready" and flow and flow["type"] == "group" and flow["deadline"] is not None:
            countdown = flow["deadline"] - now if flow["deadline"] > now else None
        self._boxes(look, rings_off=rings_off, countdown=countdown)

    # -- the song order (as rings_show.Show) --
    def _enabled_songs(self):
        return [s for s in self.order if self.chances[s] > 0]

    def _recent_song(self):
        return self.expect if self.mode == "song" and self.expect else self.last_song

    def _roll_order(self, recent):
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

    # -- playing --
    def trigger_name(self):
        return TRIGGER_LIST[self.trig_idx % len(TRIGGER_LIST)]

    def _background(self, now):
        """Back to the phase's background (this also stops an audio that plays)."""
        self.expect = self.expect_kind = None
        self.last_trigger_sent = now
        self.a.trigger(self.trigger_name())

    def _play(self, now, name, kind):
        """Start an audio (or a song: kind 'song'); False if the trigger service refused it."""
        self.expect, self.expect_kind, self.expect_seen, self.expect_since = name, kind, False, now
        ok = self.a.play_song(name)
        log(f"{kind}: playing '{name}'" + ("" if ok else " (FAILED to start)"))
        return ok

    def _start_phase(self, now):
        self.mode = "phase"
        self.phase_start = now
        self.phase_end = now + self.phase_seconds
        self.closing = False
        self.flow = None
        self._boxes("ready")
        log(f"phase: {self.phase_seconds}s, background '{self.trigger_name()}'")
        # (rolled only between 0 and 100 %, so 100 % takes nothing from the random numbers the song order uses)
        if self.story_chance <= 0 or (self.story_chance < 100 and self.rng.random() * 100 >= self.story_chance):
            log(f"no story this phase ({self.story_chance} % chance)")
            self._background(now)
            return
        story = STORY_AUDIO[self.story_idx % len(STORY_AUDIO)]
        self.story_idx += 1  # (only when a story plays, so none is skipped)
        if not self._play(now, story, "story"):
            self._background(now)

    def _play_song(self, now, song, winner=False):
        """winner: a winner chip's song or a win's (counted apart too)."""
        self.mode = "song"
        self.flow = None
        self.closing = False
        self._boxes("off")
        if self._play(now, song, "song"):
            self.stats.record_song(song, winner)
        else:
            self._song_ended(now, song, played=False)

    def _song_ended(self, now, song, played=True):
        self.expect = self.expect_kind = None
        self.last_song = song
        self.trig_idx += 1
        if played and SONG_GAP_SECONDS > 0:
            self.mode = "gap"
            self.gap_until = now + SONG_GAP_SECONDS
            log(f"'{song}' ended, {SONG_GAP_SECONDS:.0f}s pause")
        else:
            self._start_phase(now)

    def _idle(self, now):
        """A chip flow is over: the order song if the phase time is up, else the background."""
        self.flow = None
        if self.closing or now >= self.phase_end:
            self._play_song(now, self._next_order_song())
        else:
            self._boxes("ready")
            self._background(now)

    # -- chips --
    def on_chip(self, now, uid, box=None, data=None):
        """One tap = one message (the box halts the chip after reading it). data: the chip's data block (hex), or None.
        Each tap goes to the tap log and the counters, with what the show did with it (TAP_RESULTS)."""
        uid = str(uid)
        status_before, mode = self.lists.status(uid), self.mode
        self.tap = None
        special = is_special(uid, SPECIAL_UIDS)
        self._on_chip(now, uid, special)
        result, detail = self.tap or ("unknown", "")
        self.stats.record(result, uid, special)
        self.taplog.write(uid, box, status_before, result, detail, mode, data, special)

    def _tap(self, result, detail=""):
        self.tap = (result, detail)

    def _on_chip(self, now, uid, special=False):
        self.last_chip = (uid, now)
        if self.mode != "phase":  # (the boxes are off: the read rainbow doesn't show; paused sends nothing)
            log(f"chip {uid} ignored ({self.mode})")
            self._tap("ignored", self.mode)
            return
        if self.closing:
            log(f"chip {uid} ignored (phase over, the song comes after this chip flow)")
            self._tap("ignored", "phase over")
            self._restore_boxes(now)
            return
        flow = self.flow
        if special:
            self._special(now, uid)
            return
        if flow and flow["type"] == "special":
            log(f"chip {uid} ignored ({SPECIAL_AUDIO} playing)")
            self._tap("ignored", "special audio")
            self._restore_boxes(now)
            return
        if flow and flow["type"] in ("count", "accepted"):
            log(f"chip {uid} ignored ({flow['type']} audio playing)")
            self._tap("ignored", f"{flow['type']} audio")
            self._restore_boxes(now)
            return
        if flow and flow["type"] == "group":
            self._join_group(now, uid)
            return
        if flow and flow["type"] == "explain":
            if uid == flow["chip"] and now - flow["since"] < REPEAT_MIN:
                log(f"chip {uid} again {now - flow['since']:.1f}s after its first tap: ignored (under {REPEAT_MIN:g}s)")
                self._tap("too_soon", f"{now - flow['since']:.1f}s after its first tap")
                self._restore_boxes(now)
                return
            if uid == flow["chip"]:
                self.lists.add_mission(uid)
                log(f"chip {uid} tapped again: on the mission")
                self._tap("accepted")
                self.flow = {"type": "accepted", "chip": uid}
                self._boxes("ready")
                if not self._play(now, ACCEPTED_AUDIO, "accepted"):
                    self._idle(now)
                return
            log(f"chip {flow['chip']} dropped: chip {uid} came instead")
        self._new_flow(now, uid)

    def _special(self, now, uid):
        """A special chip: SPECIAL_AUDIO, cutting the story, the background or a new chip's explanation. In a group it
        joins like any chip. Ignored during the count, the accepted audio or another special chip's audio."""
        flow = self.flow
        if flow and flow["type"] == "group":
            self._join_group(now, uid)
            return
        if flow and flow["type"] in ("count", "accepted", "special"):
            what = "special audio" if flow["type"] == "special" else flow["type"]
            log(f"special chip {uid} ignored ({what} going on)")
            self._tap("ignored", f"special chip, {what}")
            self._restore_boxes(now)
            return
        if flow and flow["type"] == "explain":
            log(f"chip {flow['chip']} dropped: special chip {uid} came instead")
        log(f"special chip {uid}: '{SPECIAL_AUDIO}'")
        self._tap("special", SPECIAL_AUDIO)
        self.flow = {"type": "special", "chip": uid}
        self._boxes("confetti")
        if not self._play(now, SPECIAL_AUDIO, "special"):
            self._idle(now)

    def _new_flow(self, now, uid):
        status = self.lists.status(uid)
        if status == "winner":
            song = winner_song(uid, WINNER_SONGS, avoid=self.last_song)
            log(f"winner chip {uid}: '{song}'")
            self._tap("winner_song", song)
            self._play_song(now, song, winner=True)
        elif status == "on_mission":
            log(f"on-mission chip {uid}: a group starts")
            self._tap("group_start")
            self.flow = {"type": "group", "chips": [uid], "deadline": None}
            self._boxes("ready", rings_off=1)
            if not SPEECH_AUDIO or not self._play(now, SPEECH_AUDIO, "speech"):
                self._speech_over(now)
        else:
            log(f"new chip {uid}: the mission explained")
            self._tap("explain")
            self.flow = {"type": "explain", "chip": uid, "since": now, "until": None}
            self._boxes("rainbow")
            if not self._play(now, EXPLAIN_AUDIO, "explain"):
                self._explain_over(now)

    def _join_group(self, now, uid):
        flow = self.flow
        if uid in flow["chips"]:
            log(f"chip {uid} is in the group already")
            self._tap("in_group", f"{len(flow['chips'])} of {MAX_GROUP}")
            self._restore_boxes(now)
            return
        flow["chips"].append(uid)
        n = len(flow["chips"])
        log(f"chip {uid} joins the group ({n} chips)")
        self._tap("win" if n >= MAX_GROUP else "join", f"{n} of {MAX_GROUP}")
        if n >= MAX_GROUP:
            self._count(now)
            return
        if flow["deadline"] is None:  # the speech plays: the wait starts now (the join audio below cuts the speech)
            flow["deadline"] = now + GROUP_WAIT
        flow["deadline"] += GROUP_EXTRA
        self._boxes("ready", rings_off=n, countdown=flow["deadline"] - now)
        if JOIN_AUDIO and self._play(now, JOIN_AUDIO, "join"):
            return
        if self.expect_kind != "wait":  # the speech (or a refused join audio): the wait audio; it doesn't restart
            self._wait_audio(now)

    def _speech_over(self, now):
        """The speech ended or there is none: the group waits GROUP_WAIT with WAIT_AUDIO, counted down on the boxes."""
        self.flow["deadline"] = now + GROUP_WAIT
        self._boxes("ready", rings_off=len(self.flow["chips"]), countdown=GROUP_WAIT)
        self._wait_audio(now)

    def _wait_audio(self, now):
        """The group's wait: WAIT_AUDIO, or the (silent) background if there is none or it can't play."""
        if not WAIT_AUDIO or not self._play(now, WAIT_AUDIO, "wait"):
            self._background(now)

    def _explain_over(self, now):
        self.flow["until"] = now + REPEAT_GRACE
        self._background(now)

    def _count(self, now):
        chips = list(self.flow["chips"])
        n = len(chips)
        self.flow = {"type": "count", "chips": chips}
        log(f"group of {n}" + (": WIN" if n >= MAX_GROUP else ""))
        if n >= MAX_GROUP:
            self.lists.win(chips[:1])  # only the on-mission chip that started the group wins; the others keep their status
            self.winlog.write(chips[0], chips[1:])
            log(f"win: leader {chips[0]}, agents {', '.join(chips[1:])}")
        self._boxes("rainbow" if n >= MAX_GROUP else "confetti")
        if not self._play(now, COUNT_AUDIO[min(n, MAX_GROUP)], "count"):
            self._count_over(now)

    def _count_over(self, now):
        chips = self.flow["chips"]
        if len(chips) >= MAX_GROUP:
            song = winner_song(chips[0], WINNER_SONGS, avoid=self.last_song)
            log(f"win: '{song}' (chip {chips[0]})")
            self._play_song(now, song, winner=True)
        else:
            self._idle(now)

    # -- audio ends --
    def _audio_ended(self, now, kind):
        self.expect = self.expect_kind = None
        flow = self.flow
        waiting = flow and flow["type"] == "group" and flow["deadline"] is not None
        if kind == "wait" and waiting:
            self._background(now)  # ended (or never started) before the wait: the rest of it is silent
        elif kind == "join" and waiting:
            self._wait_audio(now)
        elif kind == "page" and self.closing:
            self._idle(now)  # the phase ended while it played: the song now
        elif kind in ("story", "page"):
            self._background(now)  # (the phase end is tick's: a story playing then is cut by the song)
        elif kind == "explain" and flow and flow["type"] == "explain":
            self._explain_over(now)
        elif kind == "speech" and flow and flow["type"] == "group" and flow["deadline"] is None:
            self._speech_over(now)
        elif kind == "count" and flow and flow["type"] == "count":
            self._count_over(now)
        else:  # accepted, special, or an audio whose flow has gone
            self._idle(now)

    def _expect_ended(self, now):
        name, kind = self.expect, self.expect_kind
        if self.mode == "song":
            self._song_ended(now, name)
        elif self.mode == "phase":
            self._audio_ended(now, kind)

    def on_trigger_status(self, now, name):
        """name = trigger_name on the 'trigger' topic, or None for {}."""
        self.on_air = name
        if self.expect is not None:
            if name == self.expect:
                self.expect_seen = True
            elif self.expect_seen:
                self._expect_ended(now)
            return
        if self.mode == "phase" and name is None and now - self.last_trigger_sent > TRIGGER_RESEND_GUARD:
            log("trigger topic went empty during the phase, re-sending the background")
            self._background(now)

    def tick(self, now):
        if self.expect is not None and not self.expect_seen and now - self.expect_since > SONG_START_TIMEOUT:
            log(f"'{self.expect}' never started, moving on")
            self._expect_ended(now)
            return
        if self.mode == "gap" and now >= self.gap_until:
            self._start_phase(now)
            return
        if self.mode != "phase":
            return
        flow = self.flow
        if flow and flow["type"] == "explain" and flow["until"] is not None and now >= flow["until"]:
            log(f"chip {flow['chip']} wasn't tapped again, forgotten")
            self._idle(now)
            return
        if flow and flow["type"] == "group" and flow["deadline"] is not None and now >= flow["deadline"]:
            self._count(now)
            return
        if not self.closing and now >= self.phase_end:
            if self.expect_kind == "page":  # an audio from the control page plays to its end
                self.closing = True
                log(f"phase over: the song comes after '{self.expect}' (control page)")
            elif self.flow is None:
                self._play_song(now, self._next_order_song())
            else:
                self.closing = True
                log("phase over: the song comes after this chip flow")

    # -- control page --
    def play_now(self, now):
        if self.mode == "song":
            return False, f"a song is playing ({self.expect})"
        if self.mode in ("gap", "paused"):
            self.trig_idx -= 1  # the song's end moves the rotation on again
        song = self._next_order_song()
        log(f"play now: '{song}' (control page)")
        self._play_song(now, song)
        return True, f"playing {song}"

    def play_audio(self, name, now):
        """Play one of PAGE_AUDIOS now (control page), between songs only. It ends a chip flow going on, a chip cuts
        it (while the phase goes on), and when it ends the background comes back. If the phase time runs out while it
        plays, it plays to its end (chips are ignored then) and the song comes after it."""
        if not isinstance(name, str) or name not in PAGE_AUDIOS:
            return False, f"not an audio: {name}"
        if self.mode != "phase":
            return False, {"song": "a song is playing", "gap": "the pause after a song",
                           "paused": "the show is paused"}.get(self.mode, self.mode)
        if self.flow:
            log(f"{self.flow['type']} flow ended: '{name}' from the control page")
        self.flow = None
        self.closing = False
        self._boxes("ready")
        log(f"play '{name}' (control page)")
        if not self._play(now, name, "page"):
            self._idle(now)
            return False, f"{name} did not start"
        return True, f"playing {name}"

    def stop(self, now):
        if self.mode == "paused":
            return False, "the show is paused"
        if self.mode == "gap":
            log("pause after the song skipped (control page)")
            self._start_phase(now)
            return True, "pause skipped"
        if self.mode == "song":
            song = self.expect
            log(f"stop '{song}' (control page)")
            self.expect = self.expect_kind = None
            self.last_song = song
            self.trig_idx += 1
            self._start_phase(now)
            return True, f"stopped {song}"
        if self.expect is None and self.flow is None:
            return False, "nothing playing"
        what = self.expect or self.flow["type"]
        log(f"stop '{what}' (control page)")
        self._idle(now)
        return True, f"stopped {what}"

    def pause(self, now):
        if self.mode == "paused":
            return False, "already paused"
        if self.mode == "song" and self.expect:
            self.last_song = self.expect
            self.trig_idx += 1
        self.expect = self.expect_kind = None
        self.flow = None
        self.closing = False
        self.mode = "paused"
        self._boxes("off")
        log("show paused (control page)")
        return True, "paused"

    def resume(self, now):
        if self.mode != "paused":
            return False, "not paused"
        log("show resumed (control page)")
        self._start_phase(now)
        return True, "resumed"

    def set_next(self, song):
        if song not in self.order:
            return False, f"unknown song '{song}'"
        self.next_pick = song
        log(f"next song set to '{song}' (control page)")
        return True, f"next song: {song}"

    def set_chance(self, song, chance):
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

    def set_story_chance(self, chance):
        """The % of phases that start with a story (from the next phase on)."""
        if isinstance(chance, bool) or not isinstance(chance, (int, float)) or not 0 <= chance <= 100:
            return False, "the chance has to be 0-100"
        self.story_chance = int(chance)
        log(f"story chance set to {self.story_chance} % (control page)")
        return True, f"story: {self.story_chance} %"

    def set_phase_seconds(self, seconds, now):
        """The phase time (between songs, story included). The phase going on now takes it too, counted from its
        start: if that time has passed, the song comes next (after the chip flow, if one is going on)."""
        if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or not PHASE_MIN <= seconds <= PHASE_MAX:
            return False, f"the phase time has to be {PHASE_MIN}-{PHASE_MAX} s"
        self.phase_seconds = int(seconds)
        if self.phase_start is not None:
            self.phase_end = self.phase_start + self.phase_seconds
            if self.mode == "phase" and self.closing and now < self.phase_end:
                self.closing = False  # longer again: chips are taken until the new end
                log("phase time longer: the phase goes on")
        log(f"phase time set to {self.phase_seconds}s (control page)")
        self.tick(now)
        return True, f"phase: {self.phase_seconds // 60}:{self.phase_seconds % 60:02d}"

    def set_order(self, order):
        if not isinstance(order, list) or sorted(order, key=str) != sorted(self.order):
            return False, "the order has to list every song once"
        coming = self.order[self.order_idx % len(self.order)]
        self.order = list(order)
        self.order_idx = self.order.index(coming)
        log("song order set to " + ", ".join(self.order) + " (control page)")
        return True, "order saved"

    def clear_lists(self, which):
        if which not in ("on_mission", "winners", "all"):
            return False, "which: on_mission, winners or all"
        self.lists.clear(which)
        log(f"chip list cleared: {which} (control page)")
        return True, f"cleared {which}"

    def remove_chip(self, uid, which):
        """Take one chip off the on-mission or winners list (the page sends the uid it shows as the last chip)."""
        if which not in ("on_mission", "winners"):
            return False, "which: on_mission or winners"
        if not isinstance(uid, (str, int)) or isinstance(uid, bool) or str(uid) == "":
            return False, "no chip given"
        uid = str(uid)
        label = "the mission" if which == "on_mission" else "the winners"
        if not self.lists.remove(uid, which):
            return False, f"chip {uid} isn't on {label} list"
        log(f"chip {uid} removed from {label} list (control page)")
        return True, f"chip {uid} removed from {label} list"

    def reset_stats(self, now):
        """Zero the tap counters (the tap log keeps every tap)."""
        before = self.stats.taps
        self.stats.reset()
        log(f"tap counters reset (control page), {before} taps before")
        return True, "counters reset"

    def state(self, now):
        flow = None
        if self.flow:
            f = self.flow
            flow = {"type": f["type"], "chips": f.get("chips") or ([f["chip"]] if f.get("chip") else [])}
            if f["type"] == "explain" and f["until"] is not None:
                flow["left"] = max(0.0, f["until"] - now)
            if f["type"] == "group" and f["deadline"] is not None:
                flow["left"] = max(0.0, f["deadline"] - now)
        return {
            "mode": self.mode,
            "paused": self.mode == "paused",
            "on_air": self.on_air,
            "trigger": self.trigger_name() if self.mode in ("phase", "gap", "paused") else None,
            "audio": self.expect if self.mode == "phase" else None,
            "audio_kind": self.expect_kind if self.mode == "phase" else None,
            "playing": self.expect if self.mode == "song" else None,
            "phase_left": max(0.0, self.phase_end - now) if self.mode == "phase" else None,
            "closing": self.closing,
            "flow": flow,
            "next_song": self._peek_order_song()[0],
            "next_picked": self.next_pick is not None,
            "last_song": self.last_song,
            "songs": list(self.order),
            "chances": dict(self.chances),
            "chance_steps": list(CHANCE_STEPS),
            "story_chance": self.story_chance,
            "phase_seconds": self.phase_seconds,
            "phase_steps": list(PHASE_STEPS),
            "page_audios": list(PAGE_AUDIOS),
            "last_chip": None if self.last_chip is None else {
                "uid": self.last_chip[0], "ago": max(0.0, now - self.last_chip[1]),
                "status": self.lists.status(self.last_chip[0])},
            "on_mission": list(self.lists.on_mission),
            "winners": list(self.lists.winners),
            "wins": self.winlog.wins[-WINS_SHOWN:][::-1],  # newest first
            "win_count": len(self.winlog.wins),
            "uptime": max(0.0, now - self.started),
            "stats": self.stats.view(),
        }


# --- control page ---------------------------------------------------------------

CONTROL_PAGE = """<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rings Mission</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 16px; background: #111; color: #eee; font: 16px system-ui, sans-serif; }
  main { max-width: 480px; margin: 0 auto; }
  h1 { font-size: 18px; color: #888; font-weight: 500; margin: 0 0 12px; }
  .status { background: #1c1c1c; border-radius: 10px; padding: 14px; margin-bottom: 14px; }
  .mode { font-size: 13px; text-transform: uppercase; letter-spacing: .08em; color: #888; }
  .now { font-size: 26px; font-weight: 600; margin: 4px 0; }
  .sub { color: #aaa; font-size: 14px; }
  .flow { margin-top: 8px; color: #9cf; font-size: 14px; min-height: 1em; }
  .flow:empty { display: none; }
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
  .levels, .lists { background: #1c1c1c; border-radius: 10px; padding: 4px 12px; margin-bottom: 18px; }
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
  .last { padding: 10px 0; border-bottom: 1px solid #2a2a2a; color: #ccc; font-size: 15px; }
  .last .uid { font: 14px ui-monospace, monospace; color: #eee; }
  #lastsub { color: #999; font-size: 13px; }
  .lastbtns { display: flex; gap: 6px; margin-top: 8px; }
  .lastbtns button { flex: 1; padding: 8px 0; background: #333; font-size: 13px; }
  .lastbtns button:disabled { color: #666; cursor: default; }
  .lists details { padding: 8px 0; }
  .lists details + details { border-top: 1px solid #2a2a2a; }
  .lists summary { cursor: pointer; display: flex; justify-content: space-between; align-items: center; color: #ccc; font-size: 15px; }
  .lists summary button { padding: 5px 10px; background: #333; font-size: 13px; }
  .win { padding: 4px 0; border-top: 1px solid #262626; }
  .win:first-child { border-top: 0; }
  .win .t { color: #777; }
  .win .lead { color: #db6; }
  .uids { margin-top: 6px; color: #999; font: 12px ui-monospace, monospace; word-break: break-all; line-height: 1.6; }
  .taps { background: #1c1c1c; border-radius: 10px; padding: 10px 12px; margin-bottom: 18px; }
  .tapshead { display: flex; justify-content: space-between; align-items: center; color: #ccc; font-size: 15px; }
  .tapshead button { padding: 5px 10px; background: #333; font-size: 13px; }
  #uptime, #tapsince { color: #999; font-size: 13px; margin-top: 2px; }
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
  .row.audiorow { margin-bottom: 14px; }
  .chance.audios { display: grid; grid-template-columns: repeat(4, 1fr); padding-top: 8px; }
  .chance.audios button { padding: 7px 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chance.audios button:disabled { opacity: .4; }
  .row.off .song > span:first-child > span:first-child { color: #777; text-decoration: line-through; }
  .pct { color: #8c8; font-size: 12px; margin-left: 8px; }
  .row.off .pct { color: #c77; }
  .row.next { outline: 2px solid #48f; background: #234; }
  .row.story { margin-bottom: 18px; }
  .row.story .song { padding-left: 14px; cursor: default; }
  .row.playing { background: #2a2a1a; }
  .tag { font-size: 12px; color: #8af; }
  .plays { color: #888; font-size: 12px; margin-left: 8px; }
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
</style></head>
<body><main>
<h1>Rings Mission</h1>
<div class="status" id="status"><div class="mode" id="mode">connecting...</div><div class="now" id="now"></div>
<div class="sub" id="sub"></div><div class="flow" id="flow"></div></div>
<div class="controls"><button id="play" disabled>Play now</button><button id="stop" disabled>Stop</button><button id="pause">Pause</button></div>
<div class="row audiorow" id="audios" title="Play now, between songs: it plays to its end (the song waits for it), then the background">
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
<div class="last"><div>Last chip: <span class="uid" id="lastuid">none</span> <span id="lastsub"></span></div>
<div class="lastbtns"><button id="rmmis" disabled>Remove from mission</button><button id="rmwin" disabled>Remove from winners</button></div></div>
<details><summary><span id="missum">On mission</span><button id="clrmis">Clear</button></summary><div class="uids" id="misuids"></div></details>
<details><summary><span id="winsum">Winners</span><button id="clrwin">Clear</button></summary><div class="uids" id="winuids"></div></details>
<details><summary><span id="winssum">Wins</span></summary><div class="uids" id="winslist"></div></details>
</div>
<div class="taps"><div class="tapshead"><span>Counters</span><button id="rststats">Reset counters</button></div>
<div id="tapsince"></div><div id="uptime"></div><div class="counts" id="counts"></div>
<table class="songplays"><thead><tr><th>Song</th><th>Played</th><th>For a win</th></tr></thead><tbody id="songplays"></tbody></table></div>
<h2>How long a phase (between songs) lasts, the story included. A change counts from the start of the phase going on now.</h2>
<div class="row story" id="phase"><div class="top"><span class="song"><span><span>Phase</span><span class="pct" id="phaseval"></span></span></span></div>
<div class="chance" id="phasebar"></div></div>
<h2>How likely a phase (between songs) starts with a story; otherwise only the background (off = never).</h2>
<div class="row story" id="story"><div class="top"><span class="song"><span><span>Story</span><span class="pct" id="storypct"></span></span></span></div>
<div class="chance" id="storybar"></div></div>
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
const LABEL = { phase: 'Between songs', song: 'Playing song', gap: 'Pause after the song', paused: 'Show paused' };
const AUDIO = { story: 'story', explain: 'mission explained', accepted: 'chip accepted', speech: 'speech', count: 'count',
  wait: 'waiting for chips', join: 'chip joined', special: 'special chip', page: 'from this page' };

function flowText() {
  const f = st.flow;
  if (!f) return '';
  const n = f.chips.length, left = f.left != null ? ' (' + Math.ceil(f.left) + 's)' : '';
  if (f.type === 'explain') return 'New chip: ' + (f.left != null ? 'waiting for it again' + left : 'explaining the mission');
  if (f.type === 'accepted') return 'Chip accepted on the mission';
  if (f.type === 'group') return 'Group: ' + n + ' of 4 chips' + (f.left != null ? ', waiting for more' + left : ', speech');
  if (f.type === 'count') return n >= 4 ? 'WIN! 4 chips' : 'Group of ' + n;
  if (f.type === 'special') return 'Special chip';
  return f.type;
}

// 'a story and ' / 'maybe a story (25 %) and ' / '' (the story chance, for the status lines)
function storyWord() {
  const c = st.story_chance;
  return c >= 100 ? 'a story and ' : c <= 0 ? '' : 'maybe a story (' + c + ' %) and ';
}

function renderStory() {
  const c = st.story_chance, off = c === 0;
  $('storypct').textContent = off ? 'off' : c + ' %';
  $('story').classList.toggle('off', off);
  const steps = st.chance_steps.includes(c) ? st.chance_steps : [...st.chance_steps, c].sort((x, y) => x - y);
  $('storybar').replaceChildren(...steps.map(v => {
    const s = document.createElement('button');
    s.className = (v === c ? 'sel' : '') + (v === 0 ? ' zero' : '');
    s.textContent = v === 0 ? 'off' : v + '%';
    s.setAttribute('aria-label', 'story chance ' + (v === 0 ? 'off' : v + ' percent'));
    s.onclick = () => { if (v !== c) send('/api/story-chance', { chance: v }); };
    return s;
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

function renderAudios() {
  const between = st.mode === 'phase';
  $('audiobar').replaceChildren(...st.page_audios.map(name => {
    const b = document.createElement('button');
    b.className = st.audio === name ? 'sel' : '';
    b.textContent = name;
    b.disabled = !between;
    b.onclick = () => send('/api/play-audio', { name });
    return b;
  }));
}

const CHIP_STATUS ={ new: 'new', on_mission: 'on the mission', winner: 'winner' };
function renderLastChip() {
  const c = st.last_chip;
  $('lastuid').textContent = c ? c.uid : 'none';
  $('lastsub').textContent = c ? '(' + CHIP_STATUS[c.status] + ', ' + (c.ago < 60 ? Math.round(c.ago) + 's' : fmt(c.ago)) + ' ago)' : '';
  $('rmmis').disabled = !c || c.status !== 'on_mission';
  $('rmwin').disabled = !c || c.status !== 'winner';
}

// 3d 4h, 2h 05m, 7m 12s
function span(s) {
  s = Math.floor(s);
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  if (d) return d + 'd ' + h + 'h';
  if (h) return h + 'h ' + String(m).padStart(2, '0') + 'm';
  return m + 'm ' + String(s % 60).padStart(2, '0') + 's';
}
const COUNTS = [['taps', 'taps', true], ['chips', 'different chips', true], ['explain', 'new chips'],
  ['accepted', 'accepted'], ['group_start', 'groups'], ['join', 'joined a group'], ['win', 'wins'],
  ['winner_song', 'winner songs'], ['special_taps', 'special chip taps'], ['special_chips', 'different special chips'],
  ['special', 'special audio played'], ['ignored', 'ignored'], ['plays', 'songs played'], ['winplays', 'of them for a win']];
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
  const other = (c.too_soon || 0) + (c.in_group || 0) + (c.unknown || 0);
  $('counts').replaceChildren(...COUNTS.map(([k, label, main]) => {
    const d = document.createElement('div');
    if (main) d.className = 'main';
    const b = document.createElement('b'), s = document.createElement('span');
    const sum = o => Object.values(o).reduce((x, y) => x + y, 0);
    b.textContent = ['taps', 'chips', 'special_taps', 'special_chips'].includes(k) ? (t[k] || 0) : k === 'plays' ? sum(t.songs) : k === 'winplays' ? sum(t.song_wins)
      : (c[k] || 0) + (k === 'ignored' ? other : 0);
    s.textContent = label;
    if (k === 'ignored') d.title = 'not taken: during a song or a pause, while audio plays, the same chip again too soon or already in the group';
    d.append(b, s);
    return d;
  }));
}

function render() {
  if (!st) return;
  $('mode').textContent = LABEL[st.mode] || st.mode;
  $('status').classList.toggle('paused', st.paused);
  document.title = st.paused ? 'Rings Mission (paused)' : 'Rings Mission';
  if (st.paused) {
    $('now').textContent = st.on_air ? 'rings: ' + st.on_air : 'rings idle';
    $('sub').textContent = 'The show sends nothing and ignores chips. Resume starts ' + storyWord() + st.trigger + ', then ' + st.next_song + '.';
  } else if (st.mode === 'phase') {
    $('now').textContent = st.audio ? AUDIO[st.audio_kind] + ': ' + st.audio : st.trigger;
    $('sub').textContent = st.closing ? 'phase over: ' + st.next_song + ' after this chip flow'
      : fmt(st.phase_left) + ' until ' + st.next_song;
  } else if (st.mode === 'gap') {
    $('now').textContent = 'rings dark';
    $('sub').textContent = 'then ' + storyWord() + st.trigger + ', then ' + st.next_song;
  } else {
    $('now').textContent = st.playing || '';
    $('sub').textContent = 'then ' + storyWord() + 'a background, then ' + st.next_song;
  }
  $('flow').textContent = st.mode === 'phase' ? flowText() : '';
  $('play').disabled = st.mode === 'song';
  $('play').textContent = st.mode === 'song' ? 'Play now (between songs only)' : 'Play ' + st.next_song + ' now';
  $('stop').disabled = st.paused || (st.mode === 'phase' && !st.audio && !st.flow);
  $('pause').textContent = st.paused ? 'Resume' : 'Pause';
  $('pause').classList.toggle('resume', st.paused);
  renderLevels();
  renderAudios();
  renderPhase();
  renderStory();
  renderLastChip();
  renderTaps();
  $('missum').textContent = 'On mission: ' + st.on_mission.length;
  $('winsum').textContent = 'Winners: ' + st.winners.length;
  $('misuids').textContent = st.on_mission.join('  ') || 'none';
  $('winuids').textContent = st.winners.join('  ') || 'none';
  $('winssum').textContent = 'Wins: ' + st.win_count + (st.win_count > st.wins.length ? ' (latest ' + st.wins.length + ')' : '');
  const wins = st.wins.map(w => {
    const d = document.createElement('div'), t = document.createElement('div'), l = document.createElement('div');
    d.className = 'win'; t.className = 't'; l.className = 'lead';
    t.textContent = w.time;
    l.textContent = 'leader ' + w.leader;
    const a = document.createElement('div');
    a.textContent = 'agents ' + (w.agents.join('  ') || 'none');
    d.append(t, l, a);
    return d;
  });
  if (wins.length) $('winslist').replaceChildren(...wins); else $('winslist').textContent = 'none';
  if (!drag) $('songs').replaceChildren(...st.songs.map(name => {
    const b = document.createElement('button');
    const playing = st.mode === 'song' && st.playing === name;
    const chance = st.chances[name];
    const off = chance === 0;
    b.className = 'song' + (name === st.next_song ? ' next' : '') + (playing ? ' playing' : '');
    const tag = name === st.next_song ? (st.next_picked ? 'next (picked)' : 'next') : playing ? 'playing' : '';
    b.innerHTML = '<span><span></span><span class="pct"></span><span class="plays"></span></span><span class="tag"></span>';
    const label = b.firstChild.children;
    label[0].textContent = name;
    label[1].textContent = off ? 'off' : chance + ' %';
    const plays = st.stats.songs[name] || 0, wins = st.stats.song_wins[name] || 0;
    label[2].textContent = 'played ' + plays + (wins ? ' (' + wins + ' win)' : '');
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

let drag = null;
function startDrag(e, row, grip) {
  e.preventDefault();
  drag = { row };
  row.classList.add('dragging');
  grip.setPointerCapture(e.pointerId);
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
  $('bri').disabled = false;
  if (!briSlider.held) {
    $('bri').value = b == null ? 10 : Math.round(b * 100);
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

const DEV_NOTE = { off: 'offline', quiet: 'no report for a while', unknown: 'never reported' };
function renderDevices() {
  const devs = st.devices || [];
  const expected = st.mode === 'song' ? st.playing : st.mode === 'phase' ? (st.audio || st.trigger) : null;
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
$('stop').onclick = () => { if (confirm('Stop ' + (st && (st.playing || st.audio) || 'the chip flow') + '?')) send('/api/stop'); };
$('pause').onclick = () => { if (st) send(st.paused ? '/api/resume' : '/api/pause'); };
const clear = (which, label) => e => {
  e.preventDefault();
  if (confirm('Clear the ' + label + ' list? This cannot be undone.')) send('/api/clear-lists', { which });
};
$('clrmis').onclick = clear('on_mission', 'on-mission');
$('clrwin').onclick = clear('winners', 'winners');
// the uid shown is sent, so a chip tapped meanwhile isn't the one removed
const remove = (which, label) => () => {
  const c = st && st.last_chip;
  if (c && confirm('Remove chip ' + c.uid + ' from the ' + label + ' list?')) send('/api/remove-chip', { uid: c.uid, which });
};
$('rmmis').onclick = remove('on_mission', 'mission');
$('rmwin').onclick = remove('winners', 'winners');
$('rststats').onclick = () => {
  if (confirm('Reset the tap and song play counters to zero? (The tap log and the win list keep everything.)')) send('/api/reset-stats');
};
poll();
setInterval(poll, 1000);
</script>
</body></html>
"""

ROUTES = {  # POST path -> (command, takes the body)
    "/api/play-now": ("play_now", False), "/api/stop": ("stop", False), "/api/pause": ("pause", False),
    "/api/resume": ("resume", False), "/api/next": ("set_next", True), "/api/song-chance": ("set_chance", True),
    "/api/order": ("set_order", True), "/api/volume": ("set_volume", True), "/api/brightness": ("set_brightness", True),
    "/api/clear-lists": ("clear_lists", True), "/api/story-chance": ("set_story_chance", True),
    "/api/remove-chip": ("remove_chip", True), "/api/reset-stats": ("reset_stats", False),
    "/api/phase-time": ("set_phase_seconds", True), "/api/play-audio": ("play_audio", True),
}


def start_control_server(events, snapshot):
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
            route = ROUTES.get(self.path)
            if not route or (route[1] and not isinstance(body, dict)):
                return self._send(404, json.dumps({"ok": False, "message": "not found"}))
            reply = queue.Queue()
            events.put(("cmd", ((route[0], body if route[1] else None), reply)))
            try:
                ok, message = reply.get(timeout=5)
            except queue.Empty:
                ok, message = False, "show loop did not answer"
            self._send(200 if ok else 409, json.dumps({"ok": ok, "message": message}))

        def log_message(self, fmt, *args):
            pass

    server = ThreadingHTTPServer(("0.0.0.0", SHOW_UI_PORT), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    log(f"control page on port {SHOW_UI_PORT}")
    return server


def run_command(show, volume, brightness, name, arg, now):
    """A control page command -> (ok, message)."""
    if name == "set_next":
        return show.set_next(arg.get("song"))
    if name == "set_chance":
        return show.set_chance(arg.get("song"), arg.get("chance"))
    if name == "set_story_chance":
        return show.set_story_chance(arg.get("chance"))
    if name == "set_phase_seconds":
        return show.set_phase_seconds(arg.get("seconds"), now)
    if name == "set_order":
        return show.set_order(arg.get("order"))
    if name == "play_audio":
        return show.play_audio(arg.get("name"), now)
    if name == "set_volume":
        return volume.set(arg.get("percent"), arg.get("muted"))
    if name == "set_brightness":
        return brightness.set(arg.get("value"), final=arg.get("final") is not False)
    if name == "clear_lists":
        return show.clear_lists(arg.get("which"))
    if name == "remove_chip":
        return show.remove_chip(arg.get("uid"), arg.get("which"))
    return getattr(show, name)(now)


def run_live():
    import paho.mqtt.client as mqtt
    events = queue.Queue()
    devices = rs.Devices()
    brightness = rs.Brightness(lambda topic, payload: client.publish(topic, payload, retain=True))

    def on_connect(client, userdata, flags, reason_code, properties=None):
        log(f"connected to MQTT {rs.MQTT_BROKER}")
        for topic in (rs.MQTT_BRIGHTNESS_TOPIC, rs.MQTT_MANUAL_BRIGHTNESS_TOPIC, rs.MQTT_TRIGGER_TOPIC,
                      f"{rs.MQTT_RFID_TOPIC}/+/chip", f"{rs.MQTT_RFID_TOPIC}/+/monitor", "thing/+/status",
                      "thing/+/debug"):
            client.subscribe(topic)

    def on_message(client, userdata, msg):
        try:
            data = json.loads(msg.payload.decode("utf-8") or "{}")
        except (json.JSONDecodeError, UnicodeDecodeError):
            return
        if msg.topic == rs.MQTT_TRIGGER_TOPIC:
            events.put(("status", data.get("trigger_name") if isinstance(data, dict) else None))
        elif msg.topic in (rs.MQTT_BRIGHTNESS_TOPIC, rs.MQTT_MANUAL_BRIGHTNESS_TOPIC):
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
            client.connect(rs.MQTT_BROKER, 1883, 30)
            break
        except OSError:
            log("waiting for the MQTT broker...")
            time.sleep(2)
    client.loop_start()
    time.sleep(1)  # let the retained trigger status and brightness arrive

    order, chances = load_settings(SETTINGS_FILE)
    saved = rs.load_saved(SETTINGS_FILE)
    if brightness.value is None and "brightness" in saved:
        brightness.set(saved["brightness"], source="saved")
    volume = rs.Volume()
    if "volume" in saved:
        volume.set(saved["volume"]["percent"], saved["volume"]["muted"], source="saved")
    lists = ChipLists(CHIPS_FILE)
    story_chance = saved.get("story_chance", STORY_CHANCE)
    if isinstance(story_chance, bool) or not isinstance(story_chance, (int, float)):
        story_chance = STORY_CHANCE
    story_chance = int(max(0, min(100, story_chance)))
    phase_seconds = saved.get("phase_seconds", PHASE_SECONDS)
    if isinstance(phase_seconds, bool) or not isinstance(phase_seconds, (int, float)):
        phase_seconds = PHASE_SECONDS
    phase_seconds = int(max(PHASE_MIN, min(PHASE_MAX, phase_seconds)))
    show = MissionShow(rs.LiveActions(client), time.monotonic(), lists=lists, start_with_song=True, chances=chances,
                       order=order, paused=saved.get("paused", False), story_chance=story_chance,
                       stats=TapStats(STATS_FILE), taplog=TapLog(TAPS_FILE), winlog=WinLog(WINS_FILE),
                       phase_seconds=phase_seconds)
    log(f"mission show running: phase {phase_seconds}s, {len(lists.on_mission)} chips on mission, "
        f"{len(lists.winners)} winners, {show.stats.taps} taps counted; tap log {TAPS_FILE}")
    log("songs (order, chance): " + ", ".join(f"{s} {chances[s]}%" for s in order) + f"; story {story_chance}%")

    snapshot = {}
    saved_brightness = [saved.get("brightness")]

    def refresh():
        now = time.monotonic()
        snapshot["state"] = dict(show.state(now), devices=devices.view(now), volume=volume.get(now),
                                 brightness=brightness.value)

    def save():
        b = brightness.value if brightness.value is not None else saved_brightness[0]
        rs.save_settings(SETTINGS_FILE, show.order, show.chances, paused=show.mode == "paused",
                         volume=volume.saved() or saved.get("volume"), brightness=b, story_chance=show.story_chance,
                         phase_seconds=show.phase_seconds)
        saved_brightness[0] = b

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
                    res = run_command(show, volume, brightness, name, arg, now)
                    if res[0] and name in ("set_chance", "set_order", "set_volume", "pause", "resume", "set_story_chance",
                                                   "set_phase_seconds"):
                        save()
                    refresh()
                    reply.put(res)
            except queue.Empty:
                pass
            show.tick(time.monotonic())
            if brightness.value is not None and brightness.value != saved_brightness[0] \
                    and time.monotonic() - brightness.changed_at >= rs.BRIGHTNESS_SAVE_AFTER:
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

def selftest():
    global log
    quiet = []
    log = rs.log = quiet.append
    fails = []
    FakeActions = rs.FakeActions

    def check(name, cond):
        print(("PASS " if cond else "FAIL ") + name)
        if not cond:
            fails.append(name)

    def new(**kw):
        fa = FakeActions()
        return fa, MissionShow(fa, 0, **kw)

    def audio(s, t, length=20):
        """Let the audio (or song) we started play on the trigger topic, then end."""
        name = s.expect
        s.on_trigger_status(t, name)
        s.on_trigger_status(t + length, None)
        return t + length

    def songs(fa):
        return [v for k, v in fa.calls if k == "song"]

    FIRST, SECOND = SONG_ORDER[0], SONG_ORDER[1]
    READY0 = (BOX_COLOR, BOX_READY_COLORS[0])

    # 1. the phase: a story at its start, then the background; the song when the time is up
    fa, s = new()
    check("a phase opens with the first story", fa.last("song") == STORY_AUDIO[0] and s.expect_kind == "story"
          and fa.last("boxes") == READY0)
    t = audio(s, 1, 30)
    check("the background after the story", fa.last("trigger") == TRIGGER_LIST[0] and s.expect is None)
    s.tick(PHASE_SECONDS - 0.1)
    check("no song before the phase is over", fa.last("song") == STORY_AUDIO[0])
    s.tick(PHASE_SECONDS)
    check("the order song when the phase is over (story time included)", fa.last("song") == FIRST and s.mode == "song")
    t = audio(s, PHASE_SECONDS, 200)
    check("a dark pause after the song", s.mode == "gap")
    s.tick(t + SONG_GAP_SECONDS)
    check("the next phase: the next story and background color", fa.last("song") == STORY_AUDIO[1]
          and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[1]))
    stories = []
    fa, s = new()
    for i in range(5):
        stories.append(fa.last("song"))
        audio(s, s.phase_end - PHASE_SECONDS, 10)
        s.tick(s.phase_end); audio(s, s.phase_end, 10); s.tick(s.gap_until)
    check("the 4 stories take turns", stories == STORY_AUDIO + STORY_AUDIO[:1])
    fa, s = new(); s.on_trigger_status(1, s.expect)
    s.tick(PHASE_SECONDS)
    check("a story still playing when the phase is over is cut by the song", fa.last("song") == FIRST)

    # 2. a new chip: explanation, the same chip again -> accepted and on the mission
    fa, s = new(); audio(s, 1, 10)
    s.on_chip(20, "A")
    check("a new chip: the explanation", fa.last("song") == EXPLAIN_AUDIO and s.flow["type"] == "explain"
          and fa.last("boxes") == (BOX_COLOR, BOX_RAINBOW_COLOR))
    audio(s, 20, 15)
    check("after the explanation: background, waiting for the chip again", fa.last("trigger") == TRIGGER_LIST[0]
          and s.flow["until"] == 35 + REPEAT_GRACE)
    s.on_chip(40, "A")
    check("the same chip again: accepted, on the mission", fa.last("song") == ACCEPTED_AUDIO
          and s.lists.on_mission == ["A"] and fa.last("boxes") == READY0)
    audio(s, 40, 5)
    check("after the accepted audio: background", s.flow is None and fa.last("trigger") == TRIGGER_LIST[0])
    fa, s = new(); audio(s, 1, 10); s.on_chip(20, "A"); s.on_trigger_status(20, EXPLAIN_AUDIO)
    s.on_chip(20.3, "A"); s.on_chip(20 + REPEAT_MIN - 0.1, "A")
    check("the same chip within REPEAT_MIN: ignored", fa.last("song") == EXPLAIN_AUDIO and s.flow["type"] == "explain"
          and s.lists.on_mission == [])
    s.on_chip(20 + REPEAT_MIN, "A")
    check("the same chip again during the explanation cuts it", fa.last("song") == ACCEPTED_AUDIO and s.lists.on_mission == ["A"])
    s.on_trigger_status(26, ACCEPTED_AUDIO); n = len(fa.calls)
    s.on_chip(30, "A"); s.on_chip(31, "B")
    check("chips don't cut the accepted audio (only the boxes' look is sent again)",
          fa.calls[n:] == [("boxes", (BOX_COLOR, BOX_READY_COLORS[0]))] * 2 and s.flow["type"] == "accepted"
          and s.lists.on_mission == ["A"])
    s.on_trigger_status(60, None)
    check("after it: the background, chips taken again", s.flow is None and fa.last("trigger") == TRIGGER_LIST[0])
    s.on_chip(61, "B")
    check("then a new chip is explained", fa.last("song") == EXPLAIN_AUDIO and s.flow["chip"] == "B")
    fa, s = new(); audio(s, 1, 10); s.on_chip(20, "A"); audio(s, 20, 15)
    s.tick(35 + REPEAT_GRACE)
    check("not tapped again in time: forgotten", s.flow is None and s.lists.on_mission == [] and fa.last("boxes") == READY0)
    fa, s = new(); audio(s, 1, 10); s.on_chip(20, "A"); s.on_chip(22, "B")
    check("another chip instead: the first dropped, the new one explained", s.flow["chip"] == "B"
          and songs(fa).count(EXPLAIN_AUDIO) == 2)
    fa, s = new(); s.on_trigger_status(1, s.expect); s.on_chip(5, "A")
    check("a chip cuts the story", fa.last("song") == EXPLAIN_AUDIO and s.expect_kind == "explain")
    s.on_trigger_status(5.5, EXPLAIN_AUDIO)
    check("the cut story's end doesn't count", s.expect_kind == "explain")

    # 3. an on-mission chip: speech, more chips cut it and add time, then the count audio
    global SPEECH_AUDIO, JOIN_AUDIO, SPECIAL_UIDS
    configured_speech, SPEECH_AUDIO = SPEECH_AUDIO, "test_speech"
    lists = ChipLists(); lists.add_mission("M")
    fa, s = new(lists=lists); audio(s, 1, 10)
    s.on_chip(20, "M")
    check("an on-mission chip: the speech, a group of 1, one box ring off", fa.last("song") == SPEECH_AUDIO
          and s.flow["chips"] == ["M"] and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[0] | 1 << 4))
    audio(s, 20, 10)
    check("after the speech: the wait audio, waiting GROUP_WAIT, counted down on the boxes", fa.last("song") == WAIT_AUDIO
          and s.expect == WAIT_AUDIO and s.flow["deadline"] == 30 + GROUP_WAIT
          and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[0] | 1 << 4, GROUP_WAIT * 1000))
    plays = fa.calls.count(("song", WAIT_AUDIO)); trig = fa.calls.count(("trigger", TRIGGER_LIST[0]))
    audio(s, 30, 5)
    check("the wait audio ended before the wait: the rest is silent (the background), no restart",
          fa.calls.count(("song", WAIT_AUDIO)) == plays and s.expect is None
          and fa.calls.count(("trigger", TRIGGER_LIST[0])) == trig + 1)
    s.tick(30 + GROUP_WAIT)
    check("the wait over: the countdown ends (the boxes show the count, no countdown)",
          fa.last("boxes") is not None and len(fa.last("boxes")) == 2)
    check("nobody joined: the count audio for 1", fa.last("song") == COUNT_AUDIO[1] and s.flow["type"] == "count"
          and fa.last("boxes") == (BOX_PATTERN, BOX_READY_COLORS[0]))
    s.on_chip(39, "X")
    check("chips don't cut the count audio", fa.last("song") == COUNT_AUDIO[1])
    audio(s, 38, 4)
    check("after the count: back to the background, nothing won", s.flow is None and s.lists.winners == []
          and fa.last("trigger") == TRIGGER_LIST[0])
    lists = ChipLists(); lists.add_mission("M")
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "M"); s.on_trigger_status(20, SPEECH_AUDIO)
    s.on_chip(23, "B")
    check("a chip joining cuts the speech with the wait audio, wait + extra", fa.last("song") == WAIT_AUDIO
          and s.expect == WAIT_AUDIO and s.flow["deadline"] == 23 + GROUP_WAIT + GROUP_EXTRA
          and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[0] | 2 << 4, (GROUP_WAIT + GROUP_EXTRA) * 1000))
    s.on_trigger_status(23.5, None)
    check("the cut speech ending changes nothing", s.flow["type"] == "group" and s.flow["deadline"] == 23 + GROUP_WAIT + GROUP_EXTRA
          and s.expect == WAIT_AUDIO)
    s.on_trigger_status(24, WAIT_AUDIO)
    s.on_chip(30, "B")
    check("a chip already in the group does nothing", s.flow["chips"] == ["M", "B"] and s.expect == WAIT_AUDIO)
    s.on_chip(31, "C")
    check("each chip adds GROUP_EXTRA, the wait audio plays on (not restarted)",
          s.flow["deadline"] == 23 + GROUP_WAIT + 2 * GROUP_EXTRA and s.expect == WAIT_AUDIO
          and fa.calls.count(("song", WAIT_AUDIO)) == 1
          and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[0] | 3 << 4, (23 + GROUP_WAIT + 2 * GROUP_EXTRA - 31) * 1000))
    s.tick(23 + GROUP_WAIT + 2 * GROUP_EXTRA)
    check("the count audio for 3", fa.last("song") == COUNT_AUDIO[3])
    audio(s, 50, 4)
    check("3 chips: no win", s.lists.winners == [] and s.lists.on_mission == ["M"])
    # with a join audio: each chip that joins cuts the wait audio with it, then the wait audio again
    JOIN_AUDIO = "test_join"
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "M"); s.on_trigger_status(20, SPEECH_AUDIO)
    s.on_chip(23, "B")
    check("join audio: a chip joining cuts the speech with it", s.expect == JOIN_AUDIO and fa.last("song") == JOIN_AUDIO)
    audio(s, 24, 2)
    check("join audio: over, the wait audio again", s.expect == WAIT_AUDIO and fa.last("song") == WAIT_AUDIO)
    s.on_trigger_status(27, WAIT_AUDIO); s.on_chip(30, "C")
    check("join audio: the next chip cuts the wait audio with it", s.expect == JOIN_AUDIO)
    fa, s = new(lists=lists); fa.fail.add(JOIN_AUDIO); audio(s, 1, 10); s.on_chip(20, "M"); s.on_chip(22, "B")
    check("join audio refused: the wait audio at once", s.expect == WAIT_AUDIO and fa.last("song") == WAIT_AUDIO)
    JOIN_AUDIO = None
    SPEECH_AUDIO = None
    lists = ChipLists(); lists.add_mission("M")
    fa, s = new(lists=lists); audio(s, 1, 10); sent = len(fa.calls); s.on_chip(20, "M")
    check("no speech: the group waits at once with the wait audio, one box ring off",
          s.flow["deadline"] == 20 + GROUP_WAIT and fa.calls[sent:] == [
              ("boxes", (BOX_COLOR, BOX_READY_COLORS[0] | 1 << 4)),
              ("boxes", (BOX_COLOR, BOX_READY_COLORS[0] | 1 << 4, GROUP_WAIT * 1000)),
              ("song", WAIT_AUDIO)])
    s.on_chip(22, "B")
    check("no speech: a chip joining adds GROUP_EXTRA, the boxes refill to the time left",
          s.flow["deadline"] == 20 + GROUP_WAIT + GROUP_EXTRA
          and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[0] | 2 << 4, (GROUP_WAIT + GROUP_EXTRA - 2) * 1000))
    s.tick(20 + GROUP_WAIT + GROUP_EXTRA)
    check("no speech: then the count", fa.last("song") == COUNT_AUDIO[2])
    fa, s = new(lists=lists); s.on_chip(5, "M")
    check("no speech: an on-mission chip cuts the story with the wait audio", fa.last("song") == WAIT_AUDIO
          and s.expect == WAIT_AUDIO)
    # the wait audio failing: the group goes on, silent, and it isn't retried in a loop
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "M")
    trig = len([c for c in fa.calls if c[0] == "trigger"])
    s.tick(20 + SONG_START_TIMEOUT + 0.1)
    check("the wait audio never started: the background, not tried again", s.expect is None
          and len([c for c in fa.calls if c[0] == "trigger"]) == trig + 1
          and fa.calls.count(("song", WAIT_AUDIO)) == 1 and s.flow["type"] == "group")
    fa, s = new(lists=lists); fa.fail.add(WAIT_AUDIO); audio(s, 1, 10); s.on_chip(20, "M")
    check("the wait audio refused: the background", s.expect is None and fa.last("trigger") == TRIGGER_LIST[0])
    SPEECH_AUDIO = "test_speech"

    # 4. the win: an on-mission chip and 3 more -> winners, count 4, the winner song, then a new phase
    lists = ChipLists(); lists.add_mission("M"); lists.add_mission("N")
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "M")
    s.on_chip(21, "N"); s.on_chip(22, "new1"); s.on_chip(23, "new2")
    check("the 4th chip: the count audio for 4 at once (win)", fa.last("song") == COUNT_AUDIO[4]
          and fa.last("boxes") == (BOX_COLOR, BOX_RAINBOW_COLOR))
    check("only the group's mission chip wins; the others keep their status (N on the mission, new1/2 new)",
          s.lists.winners == ["M"] and s.lists.on_mission == ["N"]
          and s.lists.status("new1") == "new" and s.lists.status("new2") == "new")
    audio(s, 23, 6)
    check("after the win audio: the first chip's winner song", fa.last("song") == winner_song("M", WINNER_SONGS)
          and s.mode == "song")
    won = fa.last("song")
    t = audio(s, 30, 100); s.tick(t + SONG_GAP_SECONDS)
    check("after the winner song: a new phase with a story", s.mode == "phase" and s.expect_kind == "story")
    check("the order song is still the next one", s.state(t)["next_song"] == (FIRST if won != FIRST else SECOND))

    # 5. a winner chip plays its song; not the same song twice in a row
    lists = ChipLists(); lists.win(["W"])
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "W")
    check("a winner chip: its song", fa.last("song") == winner_song("W", WINNER_SONGS) and s.mode == "song")
    check("per chip: the same chip always gets the same song", winner_song("W", WINNER_SONGS) == winner_song("W", WINNER_SONGS))
    spread = {winner_song(f"chip{i}", WINNER_SONGS) for i in range(200)}
    check("winner songs spread over the songs", spread == set(WINNER_SONGS))
    w = winner_song("W", WINNER_SONGS)
    check("a winner song that just played is skipped", winner_song("W", WINNER_SONGS, avoid=w) != w)
    lists = ChipLists(); lists.win(["W"])
    fa, s = new(lists=lists); s.last_song = winner_song("W", WINNER_SONGS); audio(s, 1, 10); s.on_chip(20, "W")
    check("a winner chip right after its own song gets another", fa.last("song") != s.last_song)
    lists = ChipLists(); lists.add_mission("M"); lists.win(["W"])
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "M"); s.on_chip(21, "W")
    check("a winner chip joining a group just counts", s.flow["chips"] == ["M", "W"] and s.mode == "phase")
    fa, s = new(); audio(s, 1, 10); s.tick(PHASE_SECONDS); t = audio(s, PHASE_SECONDS, 100)
    check("the order skips the song that just played", s.state(t)["next_song"] == SECOND)

    # 6. the phase is over during a chip flow: no new chips, the song after the flow
    lists = ChipLists(); lists.add_mission("M")
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(PHASE_SECONDS - 5, "M")
    s.on_trigger_status(PHASE_SECONDS - 5, SPEECH_AUDIO)
    s.tick(PHASE_SECONDS)
    check("phase over during a group: no song yet", s.closing and fa.last("song") == SPEECH_AUDIO)
    SPEECH_AUDIO = configured_speech
    s.on_chip(PHASE_SECONDS + 1, "B")
    check("no new chips once the phase is over", s.flow["chips"] == ["M"])
    s.on_trigger_status(PHASE_SECONDS + 3, None); s.tick(PHASE_SECONDS + 3 + GROUP_WAIT)
    check("the group still gets its count", fa.last("song") == COUNT_AUDIO[1])
    audio(s, PHASE_SECONDS + 12, 3)
    check("then the order song", fa.last("song") == FIRST and s.mode == "song")
    fa, s = new(); audio(s, 1, 10); s.on_chip(PHASE_SECONDS - 2, "A"); s.tick(PHASE_SECONDS)
    audio(s, PHASE_SECONDS - 2, 10); s.tick(PHASE_SECONDS + 8 + REPEAT_GRACE)
    check("phase over while waiting for the chip again: the song once it's forgotten", fa.last("song") == FIRST)

    # 7. chips ignored during songs and the pause after them; failures
    fa, s = new(); audio(s, 1, 10); s.tick(PHASE_SECONDS); s.on_trigger_status(PHASE_SECONDS + 1, FIRST)
    s.on_chip(PHASE_SECONDS + 5, "A")
    check("chips ignored during a song", s.flow is None and fa.last("song") == FIRST)
    s.on_trigger_status(PHASE_SECONDS + 100, None); s.on_chip(PHASE_SECONDS + 101, "A")
    check("chips ignored in the pause after a song", s.flow is None and s.mode == "gap")
    fa = FakeActions(); fa.fail.add(EXPLAIN_AUDIO); s = MissionShow(fa, 0); audio(s, 1, 10); s.on_chip(20, "A")
    check("an explanation that can't play: still waiting for the chip again", s.flow["until"] == 20 + REPEAT_GRACE)
    fa, s = new(); s.on_chip(5, "A"); s.tick(5 + SONG_START_TIMEOUT + 1)
    check("an audio that never starts counts as ended", s.flow["until"] is not None)
    fa = FakeActions(); fa.fail.update(STORY_AUDIO); s = MissionShow(fa, 0)
    check("a story that can't play: the background", fa.last("trigger") == TRIGGER_LIST[0])

    # 8. control page: play now, stop, pause, lists
    fa, s = new(); audio(s, 1, 10)
    ok, _ = s.play_now(30)
    check("play now in the phase", ok and fa.last("song") == FIRST and s.mode == "song")
    check("play now refused during a song", not s.play_now(31)[0])
    ok, _ = s.stop(40)
    check("stop a song: a new phase", ok and s.mode == "phase" and s.expect_kind == "story" and s.last_song == FIRST)
    lists = ChipLists(); lists.add_mission("M")
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "M"); s.on_chip(21, "B")
    ok, _ = s.stop(22)
    check("stop a chip flow: background", ok and s.flow is None and fa.last("trigger") == TRIGGER_LIST[0])
    check("stop with nothing going on refused", not s.stop(23)[0])
    s.pause(24); s.on_chip(25, "M")
    check("paused: chips ignored, boxes off", s.flow is None and fa.last("boxes")[0] == BOX_OFF)
    s.resume(30)
    check("resume: a phase with a story", s.mode == "phase" and s.expect_kind == "story")
    check("bad list name refused", not s.clear_lists("x")[0])
    s.lists.win(["W"]); s.clear_lists("winners")
    check("lists can be cleared", s.lists.winners == [] and s.lists.on_mission == ["M"])
    fa, s = new(start_with_song=True)
    check("live start: the first order song", fa.last("song") == FIRST and s.mode == "song")
    t = audio(s, 1, 100); s.tick(t + SONG_GAP_SECONDS)
    check("then the first phase", fa.last("song") == STORY_AUDIO[0] and fa.last("boxes") == READY0)
    fa, s = new(paused=True)
    check("starting paused: nothing played", fa.last("song") is None and s.mode == "paused")

    # 9. the chip lists file
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "chips.json")
        l1 = ChipLists(path); l1.add_mission("A"); l1.add_mission("B"); l1.win(["B", "C"])
        l2 = ChipLists(path)
        check("the lists survive a restart", l2.on_mission == ["A"] and l2.winners == ["B", "C"])
        with open(path, "w") as f:
            json.dump({"on_mission": ["A", "A", 7, None, "W"], "winners": ["W"]}, f)
        l3 = ChipLists(path)
        check("repeats, bad values and winners dropped from the mission list", l3.on_mission == ["A", "7"] and l3.winners == ["W"])
        with open(path, "w") as f:
            f.write("{broken")
        check("a broken file: empty lists", ChipLists(path).on_mission == [] and ChipLists(path).winners == [])
        check("rings_show's settings helpers work with this show's songs",
              load_settings(os.path.join(tmp, "none.json")) == (SONG_ORDER, {x: 100 for x in SONG_ORDER}))

    # 10. the control page commands
    fa, s = new(); vol = rs.Volume(run=lambda args: "[50%] [-20.00dB] [on]")
    br = rs.Brightness(lambda topic, payload: None)
    check("commands reach the show", run_command(s, vol, br, "set_next", {"song": SECOND}, 0)[0] and s.next_pick == SECOND)
    check("clear lists command", run_command(s, vol, br, "clear_lists", {"which": "all"}, 0)[0])
    check("brightness command", run_command(s, vol, br, "set_brightness", {"value": 0.3}, 0)[0] and br.value == 0.3)
    check("every page route without a body is a show method", all(r[1] or hasattr(MissionShow, r[0]) for r in ROUTES.values()))

    # 11. the story chance
    class Roll:  # rng.random() returns the next of the given values
        def __init__(self, *values):
            self.values = list(values)

        def random(self):
            return self.values.pop(0)

    fa, s = new(story_chance=0)
    check("story chance off: the phase starts on the background, no story", s.expect is None
          and not any(c[0] == "song" for c in fa.calls) and fa.last("trigger") == TRIGGER_LIST[0])
    fa, s = new(story_chance=100, rng=Roll())
    check("story chance 100: the story, no random number taken", fa.last("song") == STORY_AUDIO[0] and s.expect_kind == "story")
    fa, s = new(story_chance=50, rng=Roll(0.7, 0.3))
    check("story chance 50, rolled over it: no story", s.expect is None and fa.last("trigger") == TRIGGER_LIST[0])
    s._start_phase(200)
    check("story chance 50, rolled under it: the story, the first in turn (none skipped)", fa.last("song") == STORY_AUDIO[0])
    fa, s = new()
    check("story chance command", run_command(s, vol, br, "set_story_chance", {"chance": 25}, 0)[0] and s.story_chance == 25
          and s.state(0)["story_chance"] == 25)
    check("story chance command refuses 150 and true", not run_command(s, vol, br, "set_story_chance", {"chance": 150}, 0)[0]
          and not run_command(s, vol, br, "set_story_chance", {"chance": True}, 0)[0] and s.story_chance == 25)

    # 12. the last chip, and taking it off a list
    lists = ChipLists(); lists.add_mission("M"); lists.win(["W"])
    fa, s = new(lists=lists)
    check("no chip tapped yet: no last chip", s.state(0)["last_chip"] is None)
    s.on_chip(5, "M")
    lc = s.state(9)["last_chip"]
    check("the last chip: uid, status, how long ago", lc == {"uid": "M", "ago": 4, "status": "on_mission"})
    s.mode = "song"; s.on_chip(10, "W"); s.mode = "phase"
    check("an ignored tap is the last chip too", s.state(10)["last_chip"]["uid"] == "W"
          and s.state(10)["last_chip"]["status"] == "winner")
    ok, msg = run_command(s, vol, br, "remove_chip", {"uid": "M", "which": "on_mission"}, 11)
    check("remove from the mission list", ok and s.lists.on_mission == [] and s.lists.status("M") == "new")
    ok, msg = run_command(s, vol, br, "remove_chip", {"uid": "M", "which": "on_mission"}, 11)
    check("remove a chip that isn't on the list: refused", not ok and "isn't on" in msg)
    ok, msg = run_command(s, vol, br, "remove_chip", {"uid": "W", "which": "winners"}, 11)
    check("remove from the winners list", ok and s.lists.winners == [] and s.lists.status("W") == "new")
    check("remove: bad list or no uid refused",
          not run_command(s, vol, br, "remove_chip", {"uid": "W", "which": "all"}, 11)[0]
          and not run_command(s, vol, br, "remove_chip", {"which": "winners"}, 11)[0])

    # 13. a tap that changes nothing: the boxes' look again (the box turns itself rainbow on every read)
    lists = ChipLists(); lists.add_mission("M")
    SPEECH_AUDIO = None
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "M"); s.on_chip(22, "B")  # no speech: waiting
    sent = len(fa.calls)
    s.on_chip(25, "B")
    check("a group chip tapped again: the boxes' look again, the countdown as it is now",
          fa.calls[sent:] == [("boxes", (BOX_COLOR, BOX_READY_COLORS[0] | 2 << 4, (20 + GROUP_WAIT + GROUP_EXTRA - 25) * 1000))])
    SPEECH_AUDIO = "test_speech"
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "M"); sent = len(fa.calls)
    s.on_chip(21, "M")
    check("tapped again during the speech (no wait yet): the look again, no countdown",
          fa.calls[sent:] == [("boxes", (BOX_COLOR, BOX_READY_COLORS[0] | 1 << 4))])
    fa, s = new(lists=lists, start_with_song=True); sent = len(fa.calls)
    s.on_chip(5, "M")
    check("a tap during a song: nothing sent (the boxes are off)", fa.calls[sent:] == [])
    fa, s = new(lists=lists, paused=True); sent = len(fa.calls)
    s.on_chip(5, "M")
    check("a tap while paused: nothing sent", fa.calls[sent:] == [])

    # 14. the tap log and the counters
    import tempfile
    tmp = tempfile.mkdtemp()
    stats_path, taps_path = os.path.join(tmp, "stats.json"), os.path.join(tmp, "taps.csv")
    lists = ChipLists(); lists.add_mission("M"); lists.win(["W"])
    fa, s = new(lists=lists, stats=TapStats(stats_path, clock=lambda: 1000.0), taplog=TapLog(taps_path))
    audio(s, 1, 10)
    s.on_chip(20, "N", "box1"); s.on_chip(21, "W", "box2"); s.on_chip(22, "M", "box3")
    v = s.stats.view()
    check("counters: 3 taps, 3 chips, one new chip explained", v["taps"] == 3 and v["chips"] == 3
          and v["counts"].get("explain") == 1)
    check("every tap has a result", sum(v["counts"].values()) == 3 and "unknown" not in v["counts"])
    with open(taps_path, encoding="utf-8", newline="") as f:
        rows = list(csv.reader(f))
    check("tap log: a header and a row per tap", rows[0] == list(TapLog.FIELDS) and len(rows) == 4)
    check("tap log row: uid, box, status before, result, mode",
          rows[1][1:5] == ["N", "box1", "new", "explain"] and rows[1][6] == "phase"
          and rows[3][1:4] == ["M", "box3", "on_mission"])
    again = TapStats(stats_path)
    check("the counters are kept over a restart", again.view() == v)
    check("reset_stats: zero, saved", s.reset_stats(30)[0] and s.stats.view()["taps"] == 0
          and TapStats(stats_path).view()["taps"] == 0)
    check("reset keeps the tap log", sum(1 for _ in open(taps_path, encoding="utf-8")) == 4)
    st = s.state(40)
    check("state: uptime and stats", st["uptime"] == 40 and st["stats"]["taps"] == 0)
    with open(stats_path, "w") as f:
        f.write("{broken")
    check("an unreadable counters file: start from zero", TapStats(stats_path).view()["taps"] == 0)
    fa, s = new(start_with_song=True); s.on_chip(5, "X")
    check("a tap during a song is counted as ignored", s.stats.view()["counts"] == {"ignored": 1})
    check("reset_stats route", ROUTES["/api/reset-stats"] == ("reset_stats", False))

    # 15. the win list: leader and agents
    wins_path = os.path.join(tmp, "wins.csv")
    SPEECH_AUDIO = None
    lists = ChipLists(); lists.add_mission("M"); lists.win(["W"])
    fa, s = new(lists=lists, winlog=WinLog(wins_path, clock=lambda: 0.0)); audio(s, 1, 10)
    s.on_chip(20, "M"); s.on_chip(21, "A"); s.on_chip(22, "W"); s.on_chip(23, "B")
    check("a win: leader and agents in the order they joined",
          s.winlog.wins == [{"time": _stamp(0.0), "leader": "M", "agents": ["A", "W", "B"]}])
    st = s.state(24)
    check("state: the wins, newest first, and the count", st["win_count"] == 1 and st["wins"][0]["leader"] == "M")
    with open(wins_path, encoding="utf-8", newline="") as f:
        rows = list(csv.reader(f))
    check("win list file: header and the row", rows == [list(WinLog.FIELDS), [_stamp(0.0), "M", "A", "W", "B"]])
    check("the win list is read back at start", WinLog(wins_path).wins == s.winlog.wins)
    lists = ChipLists(); lists.add_mission("M")
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "M"); s.on_chip(21, "A")
    s.tick(20 + GROUP_WAIT + GROUP_EXTRA + 1)
    check("a group of 2 isn't a win", s.winlog.wins == [])
    SPEECH_AUDIO = "test_speech"

    # 15b. song plays in the counters, winner songs included
    stats_path2 = os.path.join(tmp, "stats2.json")
    lists = ChipLists(); lists.win(["W"])
    fa, s = new(lists=lists, stats=TapStats(stats_path2)); audio(s, 1, 10)
    s.tick(PHASE_SECONDS)
    check("an order song is counted", s.stats.songs == {FIRST: 1} and s.stats.song_wins == {})
    t = audio(s, PHASE_SECONDS, 100); s.tick(t + SONG_GAP_SECONDS); audio(s, t + SONG_GAP_SECONDS, 10)
    s.on_chip(t + 20, "W")
    w = winner_song("W", WINNER_SONGS, avoid=FIRST)
    check("a winner song is counted, and as a win", s.stats.songs.get(w) == (2 if w == FIRST else 1)
          and s.stats.song_wins == {w: 1})
    check("song plays kept over a restart", TapStats(stats_path2).view()["songs"] == s.stats.songs
          and TapStats(stats_path2).view()["song_wins"] == {w: 1})
    fa2 = FakeActions(); fa2.fail.add(FIRST); s2 = MissionShow(fa2, 0); audio(s2, 1, 10); s2.tick(PHASE_SECONDS)
    check("a song that fails to start isn't counted", FIRST not in s2.stats.songs)
    s.reset_stats(t + 30)
    check("reset clears the song plays", s.stats.songs == {} and s.stats.song_wins == {})

    # 15c. special chips
    check("special by uid: case, spaces and colons don't matter", is_special("a1b2c3d4", {"A1:B2:C3:D4"})
          and is_special("A1B2C3D4", {"a1 b2 c3 d4"}) and not is_special("a1b2c3d5", {"a1b2c3d4"})
          and not is_special("a1b2c3d4", set()))
    SPECIAL_UIDS = {"S"}
    lists = ChipLists(); lists.add_mission("M"); lists.win(["W"])
    taps_path3 = os.path.join(tmp, "taps3.csv")
    fa, s = new(lists=lists, taplog=TapLog(taps_path3)); audio(s, 1, 10)
    s.on_chip(20, "S", "box2", "ab" * 16)
    check("a special chip: its audio, boxes confetti", fa.last("song") == SPECIAL_AUDIO and s.flow["type"] == "special"
          and s.expect_kind == "special" and fa.last("boxes") == (BOX_PATTERN, BOX_READY_COLORS[0]))
    check("special: counted, no list changed", s.stats.counts.get("special") == 1 and s.lists.status("S") == "new")
    s.on_chip(25, "M")
    check("a chip during the special audio: ignored", s.flow["type"] == "special" and fa.last("song") == SPECIAL_AUDIO)
    audio(s, 20, 30)
    check("special audio over: the background", s.flow is None and fa.last("trigger") == TRIGGER_LIST[0])
    with open(taps_path3, encoding="utf-8", newline="") as f:
        rows = list(csv.reader(f))
    check("tap log: the data and special columns", rows[0][-2:] == ["data", "special"]
          and rows[1][-2:] == ["ab" * 16, "1"] and rows[2][-2:] == ["", ""])
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "N")
    s.on_chip(25, "S")
    check("special cuts a new chip's explanation", s.flow["type"] == "special" and fa.last("song") == SPECIAL_AUDIO)
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "M"); s.on_chip(21, "S")
    check("special during a group: joins it, no special audio", s.flow["type"] == "group"
          and s.flow["chips"] == ["M", "S"] and s.tap[0] == "join" and fa.last("song") != SPECIAL_AUDIO)
    s.on_chip(22, "S")
    check("special already in the group: in_group", s.flow["chips"] == ["M", "S"] and s.tap[0] == "in_group")
    v = s.stats.view()
    check("special taps counted whatever the result; special chips once", v["special_taps"] == 2
          and v["special_chips"] == 1 and v["counts"].get("join") == 1 and v["chips"] == 2)
    stats_path4 = os.path.join(tmp, "stats4.json")
    st4 = TapStats(stats_path4); st4.record("special", "S", True); st4.record("join", "S", True)
    st4b = TapStats(stats_path4)
    check("special counters kept over a restart", st4b.special_taps == 2 and st4b.special_chips == {"S"})
    st4b.reset()
    check("reset clears the special counters", st4b.view()["special_taps"] == 0 and st4b.view()["special_chips"] == 0)
    SPECIAL_UIDS = {"S", "S2", "S3"}
    lists2 = ChipLists(); lists2.add_mission("M")
    fa, s = new(lists=lists2); audio(s, 1, 10); s.on_chip(20, "M")
    for t2, u in ((21, "S"), (22, "S2"), (23, "S3")):
        s.on_chip(t2, u)
    check("a group with 3 special chips wins; only the leader goes on the winners", s.flow["type"] == "count"
          and lists2.winners == ["M"] and all(lists2.status(u) == "new" for u in ("S", "S2", "S3")))
    lists2 = ChipLists(); lists2.add_mission("S")
    fa, s = new(lists=lists2); audio(s, 1, 10); s.on_chip(20, "S")
    check("a special chip on the mission list doesn't start a group: its audio", s.flow["type"] == "special")
    SPECIAL_UIDS = {"S"}
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "W", data=None)
    check("a winner chip that isn't special: its song", s.mode == "song")
    SPECIAL_UIDS = {"W"}
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "W")
    check("special overrules the winner list", s.flow["type"] == "special" and s.mode == "phase")
    SPECIAL_UIDS = {"S"}
    fa, s = new(lists=lists, start_with_song=True); s.on_chip(5, "S")
    check("special during a song: ignored", s.mode == "song")
    SPECIAL_UIDS = set()
    # an old tap log (no data column, or no special column) gets the columns
    old_row = ["t", "U", "box1", "new", "explain", "", "phase"]
    for n, label in ((7, "no data column"), (8, "no special column")):
        old_path = os.path.join(tmp, f"old_taps{n}.csv")
        with open(old_path, "w", encoding="utf-8", newline="") as f:
            csv.writer(f).writerows([TapLog.FIELDS[:n], (old_row + ["ef" * 16])[:n]])
        TapLog(old_path).write("V", "box1", "new", "explain", "", "phase", "cd" * 16, True)
        with open(old_path, encoding="utf-8", newline="") as f:
            rows = list(csv.reader(f))
        check(f"old tap log upgraded ({label})", rows[0] == list(TapLog.FIELDS)
              and rows[1] == (old_row + ["ef" * 16])[:n] + [""] * (len(TapLog.FIELDS) - n)
              and rows[2][1] == "V" and rows[2][-2:] == ["cd" * 16, "1"] and len(rows) == 3)

    # 16. the phase time from the control page
    fa, s = new(phase_seconds=60); audio(s, 1, 10)
    check("phase time given: the phase ends then", s.phase_end == 60 and s.state(5)["phase_seconds"] == 60)
    ok, _ = run_command(s, vol, br, "set_phase_seconds", {"seconds": 180}, 20)
    check("longer: the phase going on takes it, from its start", ok and s.phase_end == 180 and s.mode == "phase")
    s.tick(179)
    check("not over before it", s.mode == "phase")
    s.tick(180)
    check("over at the new time: the song", s.mode == "song")
    fa, s = new(); audio(s, 1, 10)
    run_command(s, vol, br, "set_phase_seconds", {"seconds": 60}, 90)
    check("shorter than the phase so far: the song at once", s.mode == "song" and fa.last("song") == FIRST)
    t = audio(s, 90, 100); s.tick(t + SONG_GAP_SECONDS)
    check("the next phase: the new time", s.mode == "phase" and s.phase_end == t + SONG_GAP_SECONDS + 60)
    lists = ChipLists(); lists.add_mission("M")
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(80, "M")
    run_command(s, vol, br, "set_phase_seconds", {"seconds": 60}, 81)
    check("shorter during a chip flow: the song after the flow", s.mode == "phase" and s.closing)
    run_command(s, vol, br, "set_phase_seconds", {"seconds": 180}, 82)
    check("longer again during the flow: the phase goes on", s.mode == "phase" and not s.closing)
    run_command(s, vol, br, "set_phase_seconds", {"seconds": 60}, 82)
    check("phase time refuses 30, 600, true and text",
          not any(s.set_phase_seconds(v, 82)[0] for v in (30, 600, True, "90")) and s.phase_seconds == 60)
    check("phase time route", ROUTES["/api/phase-time"] == ("set_phase_seconds", True))
    fa, s = new(paused=True)
    check("paused: a phase time is kept for the phase after resume", s.set_phase_seconds(90, 5)[0]
          and s.mode == "paused")
    s.resume(10)
    check("resume: a phase of the new time", s.mode == "phase" and s.phase_end == 100)

    # 17. audios from the control page
    check("page audios: the stories, mission, op_stages, br26_sheep", PAGE_AUDIOS == STORY_AUDIO
          + [EXPLAIN_AUDIO, ACCEPTED_AUDIO, SPECIAL_AUDIO] and ROUTES["/api/play-audio"] == ("play_audio", True))
    fa, s = new(); audio(s, 1, 10)
    ok, _ = run_command(s, vol, br, "play_audio", {"name": SPECIAL_AUDIO}, 20)
    check("play an audio: it plays as 'page'", ok and fa.last("song") == SPECIAL_AUDIO and s.expect_kind == "page"
          and s.state(21)["audio"] == SPECIAL_AUDIO)
    audio(s, 20, 30)
    check("its end: the background", s.expect is None and fa.last("trigger") == TRIGGER_LIST[0] and s.mode == "phase")
    check("not a page audio: refused", not s.play_audio("win", 31)[0] and not s.play_audio(None, 31)[0])
    lists = ChipLists(); lists.add_mission("M")
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "M")
    ok, _ = s.play_audio(STORY_AUDIO[1], 21)
    check("it ends a group going on", ok and s.flow is None and fa.last("song") == STORY_AUDIO[1])
    s.on_chip(22, "N")
    check("a chip cuts it", s.flow["type"] == "explain" and fa.last("song") == EXPLAIN_AUDIO)
    fa, s = new(start_with_song=True)
    check("not during a song", not s.play_audio(EXPLAIN_AUDIO, 5)[0] and s.mode == "song")
    fa, s = new(paused=True)
    check("not when paused", not s.play_audio(EXPLAIN_AUDIO, 5)[0] and s.mode == "paused")
    fa, s = new(); audio(s, 1, 10); s.tick(PHASE_SECONDS - 1)
    s.play_audio(ACCEPTED_AUDIO, PHASE_SECONDS - 1); s.tick(PHASE_SECONDS + 1)
    check("the phase ends while it plays: it isn't cut", s.mode == "phase" and s.closing
          and fa.last("song") == ACCEPTED_AUDIO)
    s.on_chip(PHASE_SECONDS + 2, "N")
    check("a chip then: ignored, the audio goes on", s.flow is None and fa.last("song") == ACCEPTED_AUDIO)
    audio(s, PHASE_SECONDS + 3, PHASE_SECONDS + 40)
    check("its end: the song", s.mode == "song")
    lists = ChipLists(); lists.add_mission("M")
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(PHASE_SECONDS - 2, "M"); s.tick(PHASE_SECONDS + 1)
    ok, _ = s.play_audio(SPECIAL_AUDIO, PHASE_SECONDS + 2); s.tick(PHASE_SECONDS + 3)
    check("pressed after the phase time (a group kept it open): it plays to its end", ok and s.flow is None
          and s.mode == "phase" and s.closing and fa.last("song") == SPECIAL_AUDIO)
    audio(s, PHASE_SECONDS + 4, PHASE_SECONDS + 80)
    check("then the song", s.mode == "song")

    print(f"\n{len(fails)} failed" if fails else "\nall passed")
    return 1 if fails else 0


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        sys.exit(selftest())
    run_live()
