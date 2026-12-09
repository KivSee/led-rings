// Snake options for who's verse (beats 64-112), for the gallery (ui/background-gallery.html?set=who_verse), which
// loops beats 62-125 in time with the song.
// The verse chops the "mi" phrase shorter and shorter, 4 bars each: its first bar 4 times (64-80), its first 2 beats
// 8 times (80-96), its first beat 16 times (96-112), then bars 29-30 (112-120) twice as fast again and bar 31
// (120-124) twice that. Snakes run continuously (not on the words), a lap per loop of the part: every 4 beats, then
// 2, 1, 1/2 and 1/4, so the motion speeds up as the phrase gets chopped. An option is
// a mapping (the segment or two the snakes run along), a ring phase (how the 12 rings are timed and turned against
// each other) and a style (mask: only the snakes lit; glow: the snakes lighting up a dim scene), over the song's
// coloring.
// Run it (npx ts-node src/songs/options/who-verse-options.ts) to write ui/public/who_verse-options.json.
import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import { Animation } from "../../animation/animation";
import { beats, cycle } from "../../time/time";
import { elements, segment } from "../../objects/elements";
import { addEffect } from "../../effects/effect";
import { DEFAULT_COLORING, paintColoring } from "../who-colorings";

const SET = "who_verse";
// As in who.ts.
const BPM = 146, LENGTH = 168.07, OFFSET_MS = 1726;
export const FROM = 64, TO = 124;
const PLAY_FROM = 62, PLAY_TO = 125;

/** The verse's parts: [start, end, lap length in beats] (the length of the loop of the phrase), then bars 29-30 twice
 *  as fast again and bar 31 twice that. */
export const PARTS: [number, number, number][] = [[64, 80, 4], [80, 96, 2], [96, 112, 1], [112, 120, 0.5], [120, 124, 0.25]];

type Fn = object;
const K = (value: number): Fn => ({ const_value: { value } });
const L = (start: number, end: number): Fn => ({ linear: { start, end } });

export const ALL = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const GOLDEN = 0.6180339887;

/** A snake: the segment it runs along and its length. */
interface Snake { seg: string; tail: number }
interface Mapping { name: string; desc: string; snakes: Snake[] }
const RAYS = { seg: "rad", tail: 0.4 }, SPINS = { seg: "centric", tail: 0.35 }, ROUND = { seg: "ind", tail: 0.3 };
const BLOOMS = { seg: "arc", tail: 0.45 }, SWEEPS = { seg: "updown", tail: 0.4 }, SPARKLES = { seg: "rand", tail: 0.25 };
const PIXELS = { seg: "all", tail: 0.2 };
const MAPPINGS: Mapping[] = [
  { name: "rays", desc: "rays flowing out from the inner side of every big ring to its rim (rad)", snakes: [RAYS] },
  { name: "spins", desc: "a snake spinning round every small ring (centric)", snakes: [SPINS] },
  { name: "round the ring", desc: "a snake going round every big ring, small ring by small ring (ind)", snakes: [ROUND] },
  { name: "blooms", desc: "every small ring opening from one end to the other, both sides at once (arc)", snakes: [BLOOMS] },
  { name: "sweeps", desc: "a sweep across every small ring in the same direction in space (updown)", snakes: [SWEEPS] },
  { name: "sparkles", desc: "a trail of sparkles through the pixels in a random order (rand)", snakes: [SPARKLES] },
  { name: "through the pixels", desc: "a comet through every pixel in order, small ring after small ring (all)", snakes: [PIXELS] },
  { name: "rays + spins", desc: "two snakes at once: rays out of every big ring and a spin round every small ring", snakes: [RAYS, { ...SPINS, tail: 0.25 }] },
  { name: "round the ring + spins", desc: "two snakes at once: one round every big ring and one round every small ring", snakes: [ROUND, { ...SPINS, tail: 0.25 }] },
  { name: "rays + round the ring", desc: "two snakes at once: rays out of every big ring and one going round it", snakes: [RAYS, { ...ROUND, tail: 0.2 }] },
  { name: "sweeps + blooms", desc: "two snakes at once: a sweep in one direction and a bloom inside every small ring", snakes: [SWEEPS, { ...BLOOMS, tail: 0.3 }] },
];

/** How ring r is timed (its phase, a fraction of a lap) and which way its snakes turn (1 forward, -1 back). */
interface RingPhase { name: string; desc: string; phase: (r: number) => number; dir: (r: number) => number }
const pos = (r: number) => ALL.indexOf(r);
const right = (r: number) => r === 12 || r <= 5;
const RING_PHASES: RingPhase[] = [
  { name: "together", desc: "every ring in step", phase: () => 0, dir: () => 1 },
  { name: "round the circle", desc: "each ring a twelfth of a lap after the one before, clockwise from the top", phase: r => pos(r) / 12, dir: () => 1 },
  { name: "mirrored", desc: "the left half the mirror of the right (turning the other way), mirror pairs in step",
    phase: r => (right(r) ? pos(r) : 11 - pos(r)) / 12, dir: r => (right(r) ? 1 : -1) },
  { name: "neighbours opposite", desc: "every other ring turning the other way", phase: () => 0, dir: r => (r % 2 ? 1 : -1) },
  { name: "scattered", desc: "every ring at its own point of the lap", phase: r => (r * GOLDEN) % 1, dir: () => 1 },
];

/** The scene under the snakes dims to `floor` (0: only the snakes lit); the snakes light it up toward full. */
interface Style { name: string; desc: string; floor: number }
const STYLES: Style[] = [
  { name: "mask", desc: "only the snakes are lit, the rest of the scene dark", floor: 0 },
  { name: "glow", desc: "the scene glows dim and the snakes light it up", floor: 0.25 },
];

export const OPTIONS = MAPPINGS.flatMap((m, mi) => RING_PHASES.flatMap((ph, pi) => STYLES.map((s, si) => ({
  name: `${m.name} · ${ph.name} · ${s.name}`, category: m.name, tags: [ph.name, s.name],
  desc: `${m.desc}; ${ph.desc}; a lap every 4 beats, then 2, 1, 1/2 and 1/4; ${s.desc}.`, mapping: mi, phase: pi, style: si,
}))));

/** Option i over the verse: the coloring, the scene dimmed, then the snakes. */
export const verseEffects = (i: number) => {
  paintColoring(DEFAULT_COLORING, ALL, FROM, TO);
  for (const r of ALL) elements([r], () => beats(FROM, TO, () =>
    segment("all", () => addEffect({ timed_brightness: { mult_factor_decrease: K(floorOf(i)) } } as never))));
  snakeLayer(i, ALL, FROM, TO);
};

/** How dim option i keeps the scene under its snakes. */
export const floorOf = (i: number) => STYLES[OPTIONS[i].style].floor;

/** Option i's snakes on `rings` over beats [from, to) (within the verse), a lap per loop of each part (one repeating
 *  effect per snake per part). A snake lights its pixels toward full, brightest at its leading end. No coloring and no
 *  dimming: put those under it. */
export const snakeLayer = (i: number, rings: number[], from: number, to: number) => {
  const o = OPTIONS[i], m = MAPPINGS[o.mapping], ph = RING_PHASES[o.phase];
  for (const r of rings) {
    const p = ph.phase(r), dir = ph.dir(r);
    elements([r], () => PARTS.forEach(([start, end, lap]) => {
      const a = Math.max(start, from), b = Math.min(end, to);
      if (b > a) beats(a, b, () => cycle(lap, () => {
        for (const sn of m.snakes) segment(sn.seg, () => addEffect({ snake_brightness: {
          // Kept above 0 (the rings wrap cyclic heads above 1, not below 0).
          head: dir > 0 ? L(1 + p, 2 + p) : L(2 - p, 1 - p),
          tail_length: K(sn.tail), cyclic: true,
          mult_factor_increase: dir > 0 ? L(0, 1) : L(1, 0),
        } } as never));
      }));
    }));
  }
};

/** The option named `name`, for who.ts. */
export const verseOption = (name: string) => {
  const i = OPTIONS.findIndex(o => o.name === name);
  if (i < 0) throw new Error(`who-verse-options: no option named "${name}"`);
  verseEffects(i);
};

if (require.main === module) {
  const root = path.join(__dirname, "..", "..", "..");
  // The base: who.ts without its verse (WHO_VERSE=none).
  const basePath = path.join(root, "ui", "public", "who.base-verse.sequence.json");
  execFileSync("npx", ["ts-node", "--transpile-only", "src/export-sequence.ts", "src/songs/who.ts", basePath],
    { cwd: root, env: { ...process.env, WHO_VERSE: "none" } });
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
  const options = OPTIONS.map((o, i) => ({ name: o.name, category: o.category, tags: o.tags, desc: o.desc, sequence: over(() => verseEffects(i)) }));
  const out = path.join(root, "ui", "public", `${SET}-options.json`);
  fs.writeFileSync(out, JSON.stringify({ loopSeconds: LENGTH, audio: "who.wav", from: toSec(PLAY_FROM), to: toSec(PLAY_TO), options }));
  const counts = options.map(o => Math.max(...Object.values(o.sequence).map((s: any) => s.effects.length)));
  console.log(`Saved ${out}: ${options.length} options (${(fs.statSync(out).size / 1e6).toFixed(0)} MB); ` +
    `effects per ring (most) ${Math.min(...counts)}-${Math.max(...counts)}`);
}
