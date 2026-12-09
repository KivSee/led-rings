// Round 2 of the drum options for who's hit (beats 48-60), around the pick from round 1, "growing · burst", for the
// gallery (ui/background-gallery.html?set=who_hit2), which loops beats 46-62 in time with the song.
// Bars 13-14 stay as picked: a propeller (2 opposite rings, going round) on the eighths of bar 13, every third ring
// (4, stepping clockwise) on the eighths of bar 14. Bar 15's 16 sixteenths get a pattern each option: spins, blades,
// comets, scissors, flickers, scatters. Every flash is a burst: up to full (the dark halves of its rings lit too),
// fading until that ring's next hit, over a floor that rises toward the hit on 60; "burst+" pushes bar 15 harder.
// Run it (npx ts-node src/songs/options/who-hit2-options.ts) to write ui/public/who_hit2-options.json.
import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import { Animation } from "../../animation/animation";
import { cycleOf, drumEffects, EVERY_THIRD, PROPELLER, rise, type Grouping, type Style } from "./who-hit-options";

const SET = "who_hit2";
// As in who.ts.
const BPM = 146, LENGTH = 168.07, OFFSET_MS = 1726;
const PLAY_FROM = 46, PLAY_TO = 62;

/** The ring at clockwise position i from the top (ring 12 is 0), wrapping. */
const R = (i: number) => [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11][((i % 12) + 12) % 12];
/** The rings at clockwise positions i, i+1, … (n of them). */
const run = (i: number, n: number) => Array.from({ length: n }, (_, d) => R(i + d));
/** Mirror pairs from the top down: [12, 11], [1, 10], … [5, 6]. */
const pair = (p: number) => [R(p), R(11 - p)];
const TOP_BOTTOM = [11, 12, 5, 6], SIDES = [2, 3, 8, 9], DIAGONALS = [1, 4, 7, 10];
/** A fixed scatter: 6 rings per hit picked by a seeded shuffle, never the same 6 twice in a row. */
const SCATTER = (() => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  return Array.from({ length: 16 }, () => [...Array(12).keys()].sort(() => rand() - 0.5).slice(0, 6).map(R));
})();

/** Bar 15's patterns, the rings on sixteenth j (0-15). */
interface Pattern { name: string; desc: string; at: (j: number) => number[] }
const PATTERNS: Pattern[] = [
  { name: "spinning half", desc: "half the circle (6 neighbouring rings) spinning clockwise, a ring per hit", at: j => run(j, 6) },
  { name: "fast spinning half", desc: "half the circle spinning two rings per hit (2 1/2 laps)", at: j => run(2 * j, 6) },
  { name: "spin-up", desc: "half the circle spinning, a ring per hit for 2 beats, then two per hit", at: j => run(j < 8 ? j : 2 * j - 8, 6) },
  { name: "pendulum", desc: "half the circle swinging clockwise and back, a beat each way", at: j => run([0, 1, 2, 3, 4, 3, 2, 1][j % 8], 6) },
  { name: "spinning cross", desc: "4 rings a quarter apart spinning clockwise", at: j => [0, 3, 6, 9].map(d => R(j + d)) },
  { name: "three blades", desc: "three blades two rings wide spinning clockwise (6 rings)", at: j => [0, 1, 4, 5, 8, 9].map(d => R(j + d)) },
  { name: "two comets", desc: "two comets of 3 rings on opposite sides, chasing round", at: j => [...run(j, 3), ...run(j + 6, 3)] },
  { name: "scissors", desc: "two pairs of rings going round opposite ways, crossing at the top and bottom",
    at: j => [R(j), R(j + 1), R(11 - j), R(10 - j)] },
  { name: "flicker", desc: "every other ring, odd and even trading every hit (6 rings)", at: j => run(0, 12).filter((_, i) => i % 2 === j % 2) },
  { name: "bounce", desc: "top and bottom, diagonals, sides, diagonals, … (4 rings), bouncing between them", at: j => [TOP_BOTTOM, DIAGONALS, SIDES, DIAGONALS][j % 4] },
  { name: "waterfall", desc: "mirror pairs pouring down from the top, two pairs at a time (4 rings)", at: j => [...pair(j % 6), ...pair((j + 3) % 6)] },
  { name: "scatter", desc: "6 rings picked at random every hit", at: j => SCATTER[j] },
  { name: "opening", desc: "a spinning block growing every beat: 6 rings, 8, 10, then all 12", at: j => run(j, 6 + 2 * Math.floor(j / 4)) },
  { name: "half, then everything", desc: "half the circle spinning for 2 beats, then every ring on every hit", at: j => j < 8 ? run(j, 6) : run(0, 12) },
];

/** Bars 13-14 as picked, then the pattern on bar 15. */
const grouping = (p: Pattern): Grouping => ({
  name: p.name, desc: p.desc,
  at: k => k < 8 ? cycleOf(PROPELLER)(k) : k < 16 ? cycleOf(EVERY_THIRD)(k) : { rings: p.at(k - 16) },
});
const STYLES: Style[] = [
  { name: "burst", desc: "as picked: flashes to full lighting the dark halves too (0.8), floor 0.2 to 0.6",
    peak: () => 1, floor: rise(0.2, 0.6), lift: 0.8 },
  { name: "burst+", desc: "bar 15 pushed: the dark halves lit fully, the floor climbing to 0.7",
    peak: () => 1, floor: rise(0.2, 0.7), lift: k => (k < 16 ? 0.8 : 1) },
];

export const OPTIONS = PATTERNS.flatMap((p, pi) => STYLES.map((s, si) => ({
  name: `${p.name} · ${s.name}`, category: p.name, tags: [s.name],
  desc: `Bars 13-14: propeller, then every third. Bar 15: ${p.desc}. ${s.desc}.`, pattern: pi, style: si,
})));

export const hitDrumEffects2 = (i: number) => drumEffects(grouping(PATTERNS[OPTIONS[i].pattern]), STYLES[OPTIONS[i].style]);

/** The option named `name` (e.g. "waterfall · burst"), for who.ts. */
export const hitDrumOption = (name: string) => {
  const i = OPTIONS.findIndex(o => o.name === name);
  if (i < 0) throw new Error(`who-hit2-options: no option named "${name}"`);
  hitDrumEffects2(i);
};

if (require.main === module) {
  const root = path.join(__dirname, "..", "..", "..");
  const basePath = path.join(root, "ui", "public", "who.base-hit2.sequence.json");
  // The base: who.ts without its hit drum (WHO_HIT_DRUM=none).
  execFileSync("npx", ["ts-node", "src/export-sequence.ts", "src/songs/who.ts", basePath], { cwd: root, env: { ...process.env, WHO_HIT_DRUM: "none" } });
  const base = JSON.parse(fs.readFileSync(basePath, "utf8")).sequence;
  fs.unlinkSync(basePath);
  const over = (effects: () => void) => {
    const anim = new Animation("who", BPM, LENGTH, OFFSET_MS);
    anim.sync(effects);
    const seq = anim.getSequence();
    return Object.fromEntries(Object.entries(base).map(([thing, s]: [string, any]) =>
      [thing, { ...s, effects: [...s.effects, ...(seq[thing]?.effects ?? [])] }]));
  };
  const toSec = (beat: number) => OFFSET_MS / 1000 + (beat * 60) / BPM;
  const picked = over(() => drumEffects({ name: "", desc: "", at: k => k < 8 ? cycleOf(PROPELLER)(k) : k < 16
    ? cycleOf(EVERY_THIRD)(k) : cycleOf([[6, 7, 8, 9, 10, 11], [12, 1, 2, 3, 4, 5]])(k) }, STYLES[0]));
  const options = [
    { name: "Round 1 pick: growing · burst", category: "Round 1 pick", tags: [], desc: "bar 15: the halves trading (left / right)", sequence: picked },
    ...OPTIONS.map((o, i) => ({ name: o.name, category: o.category, tags: o.tags, desc: o.desc, sequence: over(() => hitDrumEffects2(i)) })),
  ];
  const out = path.join(root, "ui", "public", `${SET}-options.json`);
  fs.writeFileSync(out, JSON.stringify({ loopSeconds: LENGTH, audio: "who.wav", from: toSec(PLAY_FROM), to: toSec(PLAY_TO), options }));
  const counts = options.map(o => Math.max(...Object.values(o.sequence).map((s: any) => s.effects.length)));
  console.log(`Saved ${out}: ${options.length} options; effects per ring (most) ${Math.min(...counts)}-${Math.max(...counts)}`);
}
