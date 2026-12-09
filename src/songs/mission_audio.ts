import * as fs from "fs";
import * as path from "path";
import { sendSequence, SequencePerThing } from "../services/sequence";
import { Animation } from "../animation/animation";
import { beats } from "../time/time";
import { elements } from "../objects/elements";
import { all } from "../objects/ring-elements";
import { fade } from "../effects/brightness";
import { NUMBER_OF_RINGS } from "../sys-config/sys-config";
import { withSpeed } from "../background-options";
import { optionEffects as background1 } from "../background-options";
import { optionEffects as background2 } from "../background2-options";
import { optionEffects as background3 } from "../background3-options";
import { optionEffects as storyOption } from "./options/agent_story1-options";

// The mission show's audios (scripts/rings_mission.py). Each plays through the trigger service as a song, so each
// needs a sequence. The lengths are those of the audio files in ~/Music on the Pi (story1-4, mission, op_stages: the .mp3 mixes with music, 2.5 s intro and 3 s outro; the rest .wav), in ms. At 60 BPM a beat is a second.
// - story1-4: like the backgrounds. Options starred in a background gallery, one after another with a short dip
//   between them (as background.ts does), each story from another set or another part of one.
// - mission, op_stages: like agent_story1/2, steady options from that gallery (src/songs/options/agent_story1-options.ts).
//   mission is one option; op_stages (the stages of the operation) changes option 4 times.
// - one_agent, two_agents, three_agents, clock_ticking, kivsee, join: dark, as agent1 (every ring gets a part with no effects; a thing without a
//   part gets a 404 when it fetches the sequence, which the pendants show as their green idle dot).
// - br26_sheep (a special chip): like the stories, background2 options one after another.
// - win: the same gallery, but energetic: vivid options with white tops, at twice the speed, a new one every ~7 s.
// Only sends the sequences; it plays nothing.
const BPM = 60;
const LENGTH_MS: { [name: string]: number } = {
  story1: 29663, story2: 36826, story3: 30137, story4: 38537,
  mission: 37889, op_stages: 67723, win: 62777,
  one_agent: 7741, two_agents: 7381, three_agents: 7837,
  // the group's wait for chips: clock_ticking plays once while it waits. kivsee is for JOIN_AUDIO (a sound on each
  // chip that joins; off for now, and its file isn't on the Pi): 10 s of dark covers a short sound
  clock_ticking: 25200, kivsee: 10000,
  // an on-mission chip back: join (SPEECH_AUDIO, join.mp3, 48 kHz stereo) plays before clock_ticking
  join: 10920,
  // a special chip's audio (SPECIAL_AUDIO): br26_sheep.wav, 48 kHz stereo made from the .mp3 (24 kHz mono, which the
  // DAC doesn't take)
  br26_sheep: 68542,
};
const DARK = ["one_agent", "two_agents", "three_agents", "clock_ticking", "kivsee", "join"];
const LILUM_RINGS = [1, 4, 5, 7, 10]; // as agent_story1/2: these rings are also shown on the lilum pendants

const picks = (file: string): number[] =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "..", file), "utf8")).map((p: { option: number }) => p.option);

// Stories: which background set, its speed (as background2.ts and background3.ts play them), and the first pick.
type Slot = (option: number, from: number, to: number) => void;
const STORIES: { [name: string]: { picks: number[]; first: number; play: Slot } } = {
  story1: { picks: picks("background-picks.json"), first: 4, play: (o, f, t) => background1(o - 1, f, t) },
  story2: { picks: picks("background2-picks.json"), first: 4, play: (o, f, t) => background2(o - 1, f, t, 1.6) },
  story3: { picks: picks("background3-picks.json"), first: 4, play: (o, f, t) => background3(o - 1, f, t, 1, 0.5) },
  story4: { picks: picks("background-picks.json"), first: 12, play: (o, f, t) => background1(o - 1, f, t) },
  // not a story, but played as one: background2's starred options from another point of the set
  br26_sheep: { picks: picks("background2-picks.json"), first: 9, play: (o, f, t) => background2(o - 1, f, t, 1.6) },
};
const STORY_SLOT = 12; // about this many seconds an option

// Options from the agent story gallery (1-based, as the gallery numbers them).
const MISSION = [68];             // ripples, hue waves round the small rings, a white small ring travelling; rainbow in every ring
const OP_STAGES = [33, 54, 71, 14];
const WIN = [74, 34, 20, 63, 7, 47, 9, 1];
const WIN_SPEED = 2;

/** Options one after another over `seconds`, in equal slots, each fading in and out over `dip` seconds. */
const inTurn = (count: number, seconds: number, dip: number, play: (k: number, from: number, to: number) => void) => {
  const slot = seconds / count;
  for (let k = 0; k < count; k++) {
    const from = k * slot, to = (k + 1) * slot;
    play(k, from, to);
    elements(all, () => {
      beats(from, from + dip, () => fade({ start: 0, end: 1 }));
      beats(to - dip, to, () => fade({ start: 1, end: 0 }));
    });
  }
};

const build = (name: string): SequencePerThing => {
  const lengthMs = LENGTH_MS[name], seconds = lengthMs / 1000;
  if (DARK.includes(name)) {
    const sequence: SequencePerThing = {};
    for (let ring = 1; ring <= NUMBER_OF_RINGS; ring++) {
      sequence[`ring${ring}`] = { effects: [], duration_ms: lengthMs, num_repeats: 1 };
    }
    return sequence;
  }
  const anim = new Animation(name, BPM, seconds, 0);
  anim.playOnce(); // the rings stay dark after it, so the start does not come round again
  anim.sync(() => {
    const story = STORIES[name];
    if (story) {
      const n = Math.max(1, Math.round(seconds / STORY_SLOT));
      inTurn(n, seconds, 1, (k, f, t) => story.play(story.picks[(story.first + k) % story.picks.length], f, t));
    } else if (name === "mission") {
      inTurn(MISSION.length, seconds, 1, (k, f, t) => storyOption(MISSION[k] - 1, t, f));
    } else if (name === "op_stages") {
      inTurn(OP_STAGES.length, seconds, 1, (k, f, t) => storyOption(OP_STAGES[k] - 1, t, f));
    } else if (name === "win") {
      withSpeed(WIN_SPEED, () => inTurn(WIN.length, seconds, 0.25, (k, f, t) => storyOption(WIN[k] - 1, t, f)));
    }
  });
  anim.mirrorToLilum(LILUM_RINGS);
  const sequence = anim.getSequence();
  // seconds * 1000 can come out as 32389.000000000004, which the sequence service refuses (400): whole ms only.
  Object.values(sequence).forEach(s => { s.duration_ms = Math.round(s.duration_ms); });
  return sequence;
};

const missionAudio = async () => {
  const only = process.argv.slice(2);
  for (const name of Object.keys(LENGTH_MS).filter(n => !only.length || only.includes(n))) {
    const sequence = build(name);
    const counts = Object.values(sequence).map(s => s.effects.length);
    console.log(`sending sequence ${name} (${LENGTH_MS[name]} ms, ${Math.max(...counts)} effects at most per thing)`);
    await sendSequence(name, sequence);
  }
};

(async () => {
  await missionAudio();
})();
