"""
Rings mission show: songs, and between them a phase with a story and the chip mission.
(rings_show.py is the earlier show, with agent / agent_story and pair songs; only one of them runs at a time.)

Cycle
  Phase (PHASE_SECONDS, between songs): one of STORY_AUDIO (in turn) plays at its start, then the background
  (TRIGGER_LIST, in turn per phase). Chips are accepted all through the phase, the story included (a chip cuts it).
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
    seconds. At the end, or at once with the 4th chip, the count audio plays: COUNT_AUDIO[1-4] (not cut by chips).
  Four chips (an on-mission chip and 3 more) = win: the 4 chips go on the winners list (off the mission list), and
    after the count audio the first chip's winner song plays.
  Winner chip: its winner song plays (per chip: rendezvous hashing over WINNER_SONGS, not the song that just played).
  A winner song ends the phase; a new phase (story included) starts after it. It doesn't take the order song's
  place, and the order doesn't play the same song twice in a row.
  Audios (story, explain, speech) are cut by the next chip's audio, or by the background when a chip only
  joins a group. All the audios play through the trigger service as songs: each needs a .wav on the Pi and a sequence.

Boxes (esp32-Kivsee-box): ready color per phase, all 4 rings lit; a group turns one ring off per chip in it (bits
  4-5 of color, firmware with the number field); rainbow while waiting for a new chip to be tapped again and for the
  win; confetti for the count audio; off during songs and the pause after them. Without that firmware, the boxes
  just keep the ready color in a group.

Control page (http://<pi>:SHOW_UI_PORT/): as rings_show.py (play now, stop, pause, next song, chances, order,
  brightness, volume, devices), plus what the chip flow is doing and the two lists, which can be cleared.
  Stop: a song goes on to the next phase; in a phase, the audio and chip flow stop (the background goes on); in the
  pause after a song, the next phase starts.

Usage
  python scripts/rings_mission.py               # run the show (Ctrl+C to quit); needs rings_show.py beside it
  python scripts/rings_mission.py --selftest    # run the scenario tests, no network
"""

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
PHASE_SECONDS = 2 * 60
SONG_GAP_SECONDS = 3.0
SONG_START_TIMEOUT = 20.0
TRIGGER_RESEND_GUARD = 3.0

# Audios (each is a .wav in ~/Music plus a dark sequence, src/songs/mission_audio.ts)
STORY_AUDIO = ["story1", "story2", "story3", "story4"]  # in turn, one per phase
EXPLAIN_AUDIO = "mission"         # a new chip: the mission, tap the same chip again
ACCEPTED_AUDIO = "op_stages"      # the same chip again: on the mission
SPEECH_AUDIO = None               # an on-mission chip: waiting for more chips (None: no speech, the group waits at once)
COUNT_AUDIO = {1: "one_agent", 2: "two_agents", 3: "three_agents", 4: "win"}  # 4 = win
MAX_GROUP = 4
REPEAT_GRACE = 10.0   # seconds after EXPLAIN_AUDIO to tap the same chip again
REPEAT_MIN = 5.0      # the same chip sooner than this after the first tap is ignored (not taken as the second tap)
GROUP_WAIT = 10.0     # seconds the group waits for more chips once the speech is over
GROUP_EXTRA = 8.0     # seconds more for each chip that joins

SHOW_UI_PORT = int(os.environ.get("SHOW_UI_PORT", "8090"))
SETTINGS_FILE = os.environ.get("MISSION_SETTINGS_FILE", os.path.expanduser("~/rings_mission_settings.json"))
CHIPS_FILE = os.environ.get("MISSION_CHIPS_FILE", os.path.expanduser("~/rings_mission_chips.json"))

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


# --- the show state machine (no I/O: actions are injected, time is passed in) ---

class MissionShow:
    """mode: phase (between songs: story, background and chips) | song | gap (dark pause after a song) | paused.
    In a phase, flow is the chip flow going on (None, or a dict with type explain / accepted / group / count) and
    expect the audio or song we started and watch on the trigger topic (expect_kind: story, explain, accepted,
    speech, count, song)."""

    def __init__(self, actions, now, lists=None, start_with_song=False, chances=None, order=None, rng=None,
                 paused=False):
        self.a = actions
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
        if look == "ready":
            self.a.boxes(BOX_COLOR, self._box_color() | (min(rings_off, 3) << BOX_RINGS_OFF_SHIFT),
                         countdown_ms=round(countdown * 1000) if countdown else None)
        elif look == "rainbow":
            self.a.boxes(BOX_COLOR, BOX_RAINBOW_COLOR)
        elif look == "confetti":
            self.a.boxes(BOX_PATTERN, self._box_color())
        else:
            self.a.boxes(BOX_OFF, self._box_color())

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
        self.phase_end = now + PHASE_SECONDS
        self.closing = False
        self.flow = None
        self._boxes("ready")
        story = STORY_AUDIO[self.story_idx % len(STORY_AUDIO)]
        self.story_idx += 1
        log(f"phase: {PHASE_SECONDS}s, background '{self.trigger_name()}'")
        if not self._play(now, story, "story"):
            self._background(now)

    def _play_song(self, now, song):
        self.mode = "song"
        self.flow = None
        self.closing = False
        self._boxes("off")
        if not self._play(now, song, "song"):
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
    def on_chip(self, now, uid):
        """One tap = one message (the box halts the chip after reading it)."""
        uid = str(uid)
        if self.mode != "phase":
            log(f"chip {uid} ignored ({self.mode})")
            return
        if self.closing:
            log(f"chip {uid} ignored (phase over, the song comes after this chip flow)")
            return
        flow = self.flow
        if flow and flow["type"] in ("count", "accepted"):
            log(f"chip {uid} ignored ({flow['type']} audio playing)")
            return
        if flow and flow["type"] == "group":
            self._join_group(now, uid)
            return
        if flow and flow["type"] == "explain":
            if uid == flow["chip"] and now - flow["since"] < REPEAT_MIN:
                log(f"chip {uid} again {now - flow['since']:.1f}s after its first tap: ignored (under {REPEAT_MIN:g}s)")
                return
            if uid == flow["chip"]:
                self.lists.add_mission(uid)
                log(f"chip {uid} tapped again: on the mission")
                self.flow = {"type": "accepted", "chip": uid}
                self._boxes("ready")
                if not self._play(now, ACCEPTED_AUDIO, "accepted"):
                    self._idle(now)
                return
            log(f"chip {flow['chip']} dropped: chip {uid} came instead")
        self._new_flow(now, uid)

    def _new_flow(self, now, uid):
        status = self.lists.status(uid)
        if status == "winner":
            song = winner_song(uid, WINNER_SONGS, avoid=self.last_song)
            log(f"winner chip {uid}: '{song}'")
            self._play_song(now, song)
        elif status == "on_mission":
            log(f"on-mission chip {uid}: a group starts")
            self.flow = {"type": "group", "chips": [uid], "deadline": None}
            self._boxes("ready", rings_off=1)
            if not SPEECH_AUDIO or not self._play(now, SPEECH_AUDIO, "speech"):
                self._speech_over(now)
        else:
            log(f"new chip {uid}: the mission explained")
            self.flow = {"type": "explain", "chip": uid, "since": now, "until": None}
            self._boxes("rainbow")
            if not self._play(now, EXPLAIN_AUDIO, "explain"):
                self._explain_over(now)

    def _join_group(self, now, uid):
        flow = self.flow
        if uid in flow["chips"]:
            log(f"chip {uid} is in the group already")
            return
        flow["chips"].append(uid)
        n = len(flow["chips"])
        log(f"chip {uid} joins the group ({n} chips)")
        if n >= MAX_GROUP:
            self._count(now)
            return
        if flow["deadline"] is None:  # the speech plays: cut it
            self._speech_over(now, boxes=False)
        flow["deadline"] += GROUP_EXTRA
        self._boxes("ready", rings_off=n, countdown=flow["deadline"] - now)

    def _speech_over(self, now, boxes=True):
        """The speech ended, was cut or there is none: the group waits GROUP_WAIT on the background,
        counted down on the boxes."""
        self.flow["deadline"] = now + GROUP_WAIT
        if boxes:
            self._boxes("ready", rings_off=len(self.flow["chips"]), countdown=GROUP_WAIT)
        if self.expect is not None:  # an audio plays (or failed to start): back to the background; else it plays already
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
            self.lists.win(chips)
        self._boxes("rainbow" if n >= MAX_GROUP else "confetti")
        if not self._play(now, COUNT_AUDIO[min(n, MAX_GROUP)], "count"):
            self._count_over(now)

    def _count_over(self, now):
        chips = self.flow["chips"]
        if len(chips) >= MAX_GROUP:
            song = winner_song(chips[0], WINNER_SONGS, avoid=self.last_song)
            log(f"win: '{song}' (chip {chips[0]})")
            self._play_song(now, song)
        else:
            self._idle(now)

    # -- audio ends --
    def _audio_ended(self, now, kind):
        self.expect = self.expect_kind = None
        flow = self.flow
        if kind == "story":
            self._background(now)  # (the phase end is tick's: a story playing then is cut by the song)
        elif kind == "explain" and flow and flow["type"] == "explain":
            self._explain_over(now)
        elif kind == "speech" and flow and flow["type"] == "group" and flow["deadline"] is None:
            self._speech_over(now)
        elif kind == "count" and flow and flow["type"] == "count":
            self._count_over(now)
        else:  # accepted, or an audio whose flow has gone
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
            if self.flow is None:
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
            "on_mission": list(self.lists.on_mission),
            "winners": list(self.lists.winners),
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
  .lists details { padding: 8px 0; }
  .lists details + details { border-top: 1px solid #2a2a2a; }
  .lists summary { cursor: pointer; display: flex; justify-content: space-between; align-items: center; color: #ccc; font-size: 15px; }
  .lists summary button { padding: 5px 10px; background: #333; font-size: 13px; }
  .uids { margin-top: 6px; color: #999; font: 12px ui-monospace, monospace; word-break: break-all; line-height: 1.6; }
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
  .row.next { outline: 2px solid #48f; background: #234; }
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
</style></head>
<body><main>
<h1>Rings Mission</h1>
<div class="status" id="status"><div class="mode" id="mode">connecting...</div><div class="now" id="now"></div>
<div class="sub" id="sub"></div><div class="flow" id="flow"></div></div>
<div class="controls"><button id="play" disabled>Play now</button><button id="stop" disabled>Stop</button><button id="pause">Pause</button></div>
<div class="levels">
<div class="level" id="brightness"><label for="bri">Brightness</label>
<input type="range" id="bri" min="0" max="100" step="1" value="0" disabled><span class="val" id="brival"></span>
<span class="spacer"></span></div>
<div class="level" id="volume"><label for="vol">Volume</label>
<input type="range" id="vol" min="0" max="100" step="1" value="0" disabled><span class="val" id="volval"></span>
<button id="mute" disabled>Mute</button></div>
</div>
<div class="lists">
<details><summary><span id="missum">On mission</span><button id="clrmis">Clear</button></summary><div class="uids" id="misuids"></div></details>
<details><summary><span id="winsum">Winners</span><button id="clrwin">Clear</button></summary><div class="uids" id="winuids"></div></details>
</div>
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
const AUDIO = { story: 'story', explain: 'mission explained', accepted: 'chip accepted', speech: 'speech', count: 'count' };

function flowText() {
  const f = st.flow;
  if (!f) return '';
  const n = f.chips.length, left = f.left != null ? ' (' + Math.ceil(f.left) + 's)' : '';
  if (f.type === 'explain') return 'New chip: ' + (f.left != null ? 'waiting for it again' + left : 'explaining the mission');
  if (f.type === 'accepted') return 'Chip accepted on the mission';
  if (f.type === 'group') return 'Group: ' + n + ' of 4 chips' + (f.left != null ? ', waiting for more' + left : ', speech');
  if (f.type === 'count') return n >= 4 ? 'WIN! 4 chips' : 'Group of ' + n;
  return f.type;
}

function render() {
  if (!st) return;
  $('mode').textContent = LABEL[st.mode] || st.mode;
  $('status').classList.toggle('paused', st.paused);
  document.title = st.paused ? 'Rings Mission (paused)' : 'Rings Mission';
  if (st.paused) {
    $('now').textContent = st.on_air ? 'rings: ' + st.on_air : 'rings idle';
    $('sub').textContent = 'The show sends nothing and ignores chips. Resume starts a story and ' + st.trigger + ', then ' + st.next_song + '.';
  } else if (st.mode === 'phase') {
    $('now').textContent = st.audio ? AUDIO[st.audio_kind] + ': ' + st.audio : st.trigger;
    $('sub').textContent = st.closing ? 'phase over: ' + st.next_song + ' after this chip flow'
      : fmt(st.phase_left) + ' until ' + st.next_song;
  } else if (st.mode === 'gap') {
    $('now').textContent = 'rings dark';
    $('sub').textContent = 'then a story and ' + st.trigger + ', then ' + st.next_song;
  } else {
    $('now').textContent = st.playing || '';
    $('sub').textContent = 'then a story and a background, then ' + st.next_song;
  }
  $('flow').textContent = st.mode === 'phase' ? flowText() : '';
  $('play').disabled = st.mode === 'song';
  $('play').textContent = st.mode === 'song' ? 'Play now (between songs only)' : 'Play ' + st.next_song + ' now';
  $('stop').disabled = st.paused || (st.mode === 'phase' && !st.audio && !st.flow);
  $('pause').textContent = st.paused ? 'Resume' : 'Pause';
  $('pause').classList.toggle('resume', st.paused);
  renderLevels();
  $('missum').textContent = 'On mission: ' + st.on_mission.length;
  $('winsum').textContent = 'Winners: ' + st.winners.length;
  $('misuids').textContent = st.on_mission.join('  ') || 'none';
  $('winuids').textContent = st.winners.join('  ') || 'none';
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
poll();
setInterval(poll, 1000);
</script>
</body></html>
"""

ROUTES = {  # POST path -> (command, takes the body)
    "/api/play-now": ("play_now", False), "/api/stop": ("stop", False), "/api/pause": ("pause", False),
    "/api/resume": ("resume", False), "/api/next": ("set_next", True), "/api/song-chance": ("set_chance", True),
    "/api/order": ("set_order", True), "/api/volume": ("set_volume", True), "/api/brightness": ("set_brightness", True),
    "/api/clear-lists": ("clear_lists", True),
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
    if name == "set_order":
        return show.set_order(arg.get("order"))
    if name == "set_volume":
        return volume.set(arg.get("percent"), arg.get("muted"))
    if name == "set_brightness":
        return brightness.set(arg.get("value"), final=arg.get("final") is not False)
    if name == "clear_lists":
        return show.clear_lists(arg.get("which"))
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
            events.put(("chip", data["UID"]))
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
    show = MissionShow(rs.LiveActions(client), time.monotonic(), lists=lists, start_with_song=True, chances=chances,
                       order=order, paused=saved.get("paused", False))
    log(f"mission show running: phase {PHASE_SECONDS}s, {len(lists.on_mission)} chips on mission, "
        f"{len(lists.winners)} winners")
    log("songs (order, chance): " + ", ".join(f"{s} {chances[s]}%" for s in order))

    snapshot = {}
    saved_brightness = [saved.get("brightness")]

    def refresh():
        now = time.monotonic()
        snapshot["state"] = dict(show.state(now), devices=devices.view(now), volume=volume.get(now),
                                 brightness=brightness.value)

    def save():
        b = brightness.value if brightness.value is not None else saved_brightness[0]
        rs.save_settings(SETTINGS_FILE, show.order, show.chances, paused=show.mode == "paused",
                         volume=volume.saved() or saved.get("volume"), brightness=b)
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
                    show.on_chip(now, value)
                else:
                    (name, arg), reply = value
                    res = run_command(show, volume, brightness, name, arg, now)
                    if res[0] and name in ("set_chance", "set_order", "set_volume", "pause", "resume"):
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
    check("chips don't cut the accepted audio", fa.calls[n:] == [] and s.flow["type"] == "accepted"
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
    global SPEECH_AUDIO
    configured_speech, SPEECH_AUDIO = SPEECH_AUDIO, "test_speech"
    lists = ChipLists(); lists.add_mission("M")
    fa, s = new(lists=lists); audio(s, 1, 10)
    s.on_chip(20, "M")
    check("an on-mission chip: the speech, a group of 1, one box ring off", fa.last("song") == SPEECH_AUDIO
          and s.flow["chips"] == ["M"] and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[0] | 1 << 4))
    audio(s, 20, 10)
    check("after the speech: background, waiting GROUP_WAIT, counted down on the boxes", fa.last("trigger") == TRIGGER_LIST[0]
          and s.flow["deadline"] == 30 + GROUP_WAIT
          and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[0] | 1 << 4, GROUP_WAIT * 1000))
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
    check("a chip joining cuts the speech: background, wait + extra", fa.last("trigger") == TRIGGER_LIST[0]
          and s.expect is None and s.flow["deadline"] == 23 + GROUP_WAIT + GROUP_EXTRA
          and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[0] | 2 << 4, (GROUP_WAIT + GROUP_EXTRA) * 1000))
    s.on_trigger_status(23.5, None)
    check("the cut speech ending changes nothing", s.flow["type"] == "group" and s.flow["deadline"] == 23 + GROUP_WAIT + GROUP_EXTRA)
    s.on_chip(30, "B")
    check("a chip already in the group does nothing", s.flow["chips"] == ["M", "B"])
    s.on_chip(31, "C")
    check("each chip adds GROUP_EXTRA", s.flow["deadline"] == 23 + GROUP_WAIT + 2 * GROUP_EXTRA
          and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[0] | 3 << 4, (23 + GROUP_WAIT + 2 * GROUP_EXTRA - 31) * 1000))
    s.tick(23 + GROUP_WAIT + 2 * GROUP_EXTRA)
    check("the count audio for 3", fa.last("song") == COUNT_AUDIO[3])
    audio(s, 50, 4)
    check("3 chips: no win", s.lists.winners == [] and s.lists.on_mission == ["M"])
    SPEECH_AUDIO = None
    lists = ChipLists(); lists.add_mission("M")
    fa, s = new(lists=lists); audio(s, 1, 10); sent = len(fa.calls); s.on_chip(20, "M")
    check("no speech: the group waits at once, the background not sent again, one box ring off",
          s.flow["deadline"] == 20 + GROUP_WAIT and fa.calls[sent:] == [
              ("boxes", (BOX_COLOR, BOX_READY_COLORS[0] | 1 << 4)),
              ("boxes", (BOX_COLOR, BOX_READY_COLORS[0] | 1 << 4, GROUP_WAIT * 1000))])
    s.on_chip(22, "B")
    check("no speech: a chip joining adds GROUP_EXTRA, the boxes refill to the time left",
          s.flow["deadline"] == 20 + GROUP_WAIT + GROUP_EXTRA
          and fa.last("boxes") == (BOX_COLOR, BOX_READY_COLORS[0] | 2 << 4, (GROUP_WAIT + GROUP_EXTRA - 2) * 1000))
    s.tick(20 + GROUP_WAIT + GROUP_EXTRA)
    check("no speech: then the count", fa.last("song") == COUNT_AUDIO[2])
    fa, s = new(lists=lists); s.on_chip(5, "M")
    check("no speech: an on-mission chip cuts the story", fa.last("trigger") == TRIGGER_LIST[0] and s.expect is None)
    SPEECH_AUDIO = "test_speech"

    # 4. the win: an on-mission chip and 3 more -> winners, count 4, the winner song, then a new phase
    lists = ChipLists(); lists.add_mission("M"); lists.add_mission("N")
    fa, s = new(lists=lists); audio(s, 1, 10); s.on_chip(20, "M")
    s.on_chip(21, "N"); s.on_chip(22, "new1"); s.on_chip(23, "new2")
    check("the 4th chip: the count audio for 4 at once (win)", fa.last("song") == COUNT_AUDIO[4]
          and fa.last("boxes") == (BOX_COLOR, BOX_RAINBOW_COLOR))
    check("all 4 on the winners list, off the mission list", s.lists.winners == ["M", "N", "new1", "new2"]
          and s.lists.on_mission == [])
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

    print(f"\n{len(fails)} failed" if fails else "\nall passed")
    return 1 if fails else 0


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        sys.exit(selftest())
    run_live()
