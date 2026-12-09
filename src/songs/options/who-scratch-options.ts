// Hue-shift options for the scratch on beats 62 and 63 of who (the end of the hit), for the gallery
// (ui/background-gallery.html?set=who_scratch), which loops beats 56-65 in time with the song.
// Each option shifts hues only (timed_hue, added to whatever is there), last in the song, on beats 62-64: a grouping
// (which rings or pixels shift, in parts: one part per beat, or two per beat), a shape (how the hue moves within a
// part: a jump, climbing jumps, a bend, a bend and back, a scratch wobble, a stutter) and an amount (how far round the
// color wheel). After 64 every hue is back.
// Run it (npx ts-node src/songs/options/who-scratch-options.ts) to write ui/public/who_scratch-options.json.
import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import { Animation } from "../../animation/animation";
import { beats } from "../../time/time";
import { elements, segment } from "../../objects/elements";
import { addEffect } from "../../effects/effect";

const SET = "who_scratch";
// As in who.ts.
const BPM = 146, LENGTH = 168.07, OFFSET_MS = 1726;
export const FROM = 62, TO = 64;
const PLAY_FROM = 56, PLAY_TO = 65;

type Fn = object;
const K = (value: number): Fn => ({ const_value: { value } });
const L = (start: number, end: number): Fn => ({ linear: { start, end } });
const HALF = (f1: Fn, f2: Fn): Fn => ({ half: { f1, f2 } });
const REPEAT = (n: number, f: Fn): Fn => ({ repeat: { numberOfTimes: n, funcToRepeat: f } });
const SIN = (min: number, max: number, phase: number, repeats: number): Fn => ({ sin: { min, max, phase, repeats } });

const ALL = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const RIGHT = [12, 1, 2, 3, 4, 5], LEFT = [6, 7, 8, 9, 10, 11];
const TOP = [9, 10, 11, 12, 1, 2], BOTTOM = [3, 4, 5, 6, 7, 8];
const ODD = [1, 3, 5, 7, 9, 11], EVEN = [2, 4, 6, 8, 10, 12];
const EVERY_FOURTH = [[12, 4, 8], [1, 5, 9], [2, 6, 10], [3, 7, 11]];
/** The inner half of a big ring (small rings 0-5, rad below 0.5) and its outer half (small rings 6-11), as segments. */
const INNER = ["0", "1", "2", "3", "4", "5"], OUTER = ["6", "7", "8", "9", "10", "11"];

/** A part of the scratch: which rings shift, on which segments (default all). */
interface Part { rings: number[]; segs?: string[] }
interface Grouping { name: string; desc: string; parts: Part[] }
const GROUPINGS: Grouping[] = [
  { name: "everything", desc: "every ring shifts, on both beats", parts: [{ rings: ALL }, { rings: ALL }] },
  { name: "left, then right", desc: "the left half shifts on 62, the right half on 63", parts: [{ rings: LEFT }, { rings: RIGHT }] },
  { name: "top, then bottom", desc: "the top half on 62, the bottom half on 63", parts: [{ rings: TOP }, { rings: BOTTOM }] },
  { name: "odd, then even", desc: "every other ring on 62, the others on 63", parts: [{ rings: ODD }, { rings: EVEN }] },
  { name: "inner, then outer", desc: "the inner half of every ring (facing the middle) on 62, the outer half on 63",
    parts: [{ rings: ALL, segs: INNER }, { rings: ALL, segs: OUTER }] },
  { name: "dots, then rest", desc: "every third pixel (b1) on 62, the other pixels (b2) on 63",
    parts: [{ rings: ALL, segs: ["b1"] }, { rings: ALL, segs: ["b2"] }] },
  { name: "halves in halves", desc: "half a beat each: left, right, top, bottom",
    parts: [{ rings: LEFT }, { rings: RIGHT }, { rings: TOP }, { rings: BOTTOM }] },
  { name: "inner / outer in halves", desc: "half a beat each: inner, outer, inner, outer",
    parts: [{ rings: ALL, segs: INNER }, { rings: ALL, segs: OUTER }, { rings: ALL, segs: INNER }, { rings: ALL, segs: OUTER }] },
  { name: "every fourth, stepping", desc: "half a beat each, 3 spread rings at a time, stepping clockwise", parts: EVERY_FOURTH.map(rings => ({ rings })) },
];

/** The hue offset over a part: amount d, part k of n, `len` beats long. */
interface Shape { name: string; desc: string; fn: (d: number, k: number, n: number, len: number) => Fn }
const SHAPES: Shape[] = [
  { name: "jump", desc: "the hue jumps and holds", fn: d => K(d) },
  { name: "climbing jumps", desc: "each part jumps further: the shift grows part by part", fn: (d, k, n) => K((d * (k + 1)) / n) },
  { name: "bend", desc: "the hue bends round over the part, like a pitch bend", fn: d => L(0, d) },
  { name: "bend and back", desc: "the hue bends round and back within the part", fn: d => HALF(L(0, d), L(d, 0)) },
  { name: "scratch", desc: "the hue wobbles back and forth like the scratch, twice a beat", fn: (d, _k, _n, len) => SIN(0, d, -0.25, 2 * len) },
  { name: "stutter", desc: "the hue flips on and off every sixteenth", fn: (d, _k, _n, len) => REPEAT(Math.max(1, Math.round(4 * len)), HALF(K(0), K(d))) },
];
const AMOUNTS = [{ name: "subtle", d: 0.12 }, { name: "a quarter turn", d: 0.25 }, { name: "opposite", d: 0.5 }];

export const OPTIONS = GROUPINGS.flatMap((g, gi) => SHAPES.flatMap((s, si) => AMOUNTS.map((a, ai) => ({
  name: `${g.name} · ${s.name} · ${a.name}`, category: g.name, tags: [s.name, a.name],
  desc: `${g.desc}. ${s.desc}. Shift ${a.d} round the color wheel (${a.name}).`, grouping: gi, shape: si, amount: ai,
}))));

/** Option i on beats 62-64, last in the song so it shifts the hues of what is under it. */
export const scratchEffects = (i: number) => {
  const o = OPTIONS[i], g = GROUPINGS[o.grouping], s = SHAPES[o.shape], d = AMOUNTS[o.amount].d;
  const n = g.parts.length, len = (TO - FROM) / n;
  g.parts.forEach((p, k) => {
    const a = FROM + k * len;
    for (const r of p.rings) for (const seg of p.segs ?? ["all"]) {
      elements([r], () => beats(a, a + len, () => segment(seg, () =>
        addEffect({ timed_hue: { offset_factor: s.fn(d, k, n, len) } } as never))));
    }
  });
};

/** The option named `name` (e.g. "odd, then even · climbing jumps · opposite"), for who.ts. */
export const scratchOption = (name: string) => {
  const i = OPTIONS.findIndex(o => o.name === name);
  if (i < 0) throw new Error(`who-scratch-options: no option named "${name}"`);
  scratchEffects(i);
};

if (require.main === module) {
  const root = path.join(__dirname, "..", "..", "..");
  // The base: who.ts without its scratch (WHO_SCRATCH=none).
  const basePath = path.join(root, "ui", "public", "who.base-scratch.sequence.json");
  execFileSync("npx", ["ts-node", "--transpile-only", "src/export-sequence.ts", "src/songs/who.ts", basePath],
    { cwd: root, env: { ...process.env, WHO_SCRATCH: "none" } });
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
  const options = [
    { name: "As it is", category: "As it is", tags: [], desc: "no hue shift on the scratch", sequence: base },
    ...OPTIONS.map((o, i) => ({ name: o.name, category: o.category, tags: o.tags, desc: o.desc, sequence: over(() => scratchEffects(i)) })),
  ];
  const out = path.join(root, "ui", "public", `${SET}-options.json`);
  fs.writeFileSync(out, JSON.stringify({ loopSeconds: LENGTH, audio: "who.wav", from: toSec(PLAY_FROM), to: toSec(PLAY_TO), options }));
  const counts = options.map(o => Math.max(...Object.values(o.sequence).map((s: any) => s.effects.length)));
  console.log(`Saved ${out}: ${options.length} options (${(fs.statSync(out).size / 1e6).toFixed(0)} MB); ` +
    `effects per ring (most) ${Math.min(...counts)}-${Math.max(...counts)}`);
}
