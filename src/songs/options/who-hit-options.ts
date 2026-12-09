// Drum options for who's hit (beats 48-60), for the gallery (ui/background-gallery.html?set=who_hit), which loops
// beats 46-62 with every option side by side, in time with the song.
// The drum: eighth notes through bars 13-14 (48-56), sixteenths through bar 15 (56-60), the last hit on 60. Each option
// works on brightness only, on top of who.ts as it is: on every drum hit a group of rings (or pixels) jumps up and then
// fades, slowly, until its own next hit, while the rest sits at a floor; the floor (or the peaks) rise so the energy
// climbs to the hit on 60, where everything is back at full.
// An option is a grouping (who flashes on each hit) and a style (how it flashes).
// Run it (npx ts-node src/songs/options/who-hit-options.ts) to write ui/public/who_hit-options.json.
import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import { Animation } from "../../animation/animation";
import { beats } from "../../time/time";
import { elements, segment } from "../../objects/elements";
import { addEffect } from "../../effects/effect";

const SET = "who_hit";
// As in who.ts.
const BPM = 146, LENGTH = 168.07, OFFSET_MS = 1726;
export const FROM = 48, TO = 60;
// The gallery plays a little around it: the end of the build into the hit's last bar.
const PLAY_FROM = 46, PLAY_TO = 62;

/** The drum hits of the hit, before the last one on 60: 16 eighths, then 16 sixteenths. */
export const HITS = [
  ...Array.from({ length: 16 }, (_, k) => 48 + k / 2),
  ...Array.from({ length: 16 }, (_, k) => 56 + k / 4),
];

type Fn = object;
const K = (value: number): Fn => ({ const_value: { value } });
const L = (start: number, end: number): Fn => ({ linear: { start, end } });

const ALL = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const RIGHT = [12, 1, 2, 3, 4, 5], LEFT = [6, 7, 8, 9, 10, 11];
const TOP = [9, 10, 11, 12, 1, 2], BOTTOM = [3, 4, 5, 6, 7, 8];
const TOP_BOTTOM = [11, 12, 5, 6], SIDES = [2, 3, 8, 9], DIAGONALS = [1, 4, 7, 10];
export const EVERY_THIRD = [[12, 3, 6, 9], [1, 4, 7, 10], [2, 5, 8, 11]];
const EVERY_FOURTH = [[12, 4, 8], [1, 5, 9], [2, 6, 10], [3, 7, 11]];
export const PROPELLER = [[12, 6], [1, 7], [2, 8], [3, 9], [4, 10], [5, 11]];
const MIRROR_PAIRS = [[12, 11], [1, 10], [2, 9], [3, 8], [4, 7], [5, 6]];

/** Who flashes on hit k (0-31; 16 and on are bar 15's sixteenths): rings, on a segment (default all). */
export interface Group { rings: number[]; seg?: string }
export interface Grouping { name: string; desc: string; at: (k: number) => Group }
export const cycleOf = (list: number[][]) => (k: number): Group => ({ rings: list[k % list.length] });
const pingPong = (list: number[][]) => (k: number): Group => {
  const n = 2 * list.length - 2;
  const i = k % n;
  return { rings: list[i < list.length ? i : n - i] };
};
const bar15 = (k: number) => k >= 16;

const GROUPINGS: Grouping[] = [
  { name: "left / right", desc: "the halves of the circle trade the hits", at: cycleOf([LEFT, RIGHT]) },
  { name: "top / bottom", desc: "the top and bottom halves trade the hits", at: cycleOf([TOP, BOTTOM]) },
  { name: "four halves", desc: "left, right, top, bottom, round and round", at: cycleOf([LEFT, RIGHT, TOP, BOTTOM]) },
  { name: "every third, stepping", desc: "4 spread rings (one yes, two no), the pattern stepping a ring clockwise per hit",
    at: cycleOf(EVERY_THIRD) },
  { name: "every fourth, stepping", desc: "3 spread rings (one yes, three no), the pattern stepping a ring clockwise per hit",
    at: cycleOf(EVERY_FOURTH) },
  { name: "sides, diagonals, top+bottom", desc: "4 rings at a time bouncing between the sides, the diagonals and top and bottom",
    at: cycleOf([SIDES, DIAGONALS, TOP_BOTTOM, DIAGONALS]) },
  { name: "propeller", desc: "two opposite rings, going round clockwise: a spinning propeller", at: cycleOf(PROPELLER) },
  { name: "chase", desc: "one ring at a time, clockwise from the top", at: k => ({ rings: [ALL[k % 12]] }) },
  { name: "falling pairs", desc: "mirror pairs from the top down to the bottom and back up", at: pingPong(MIRROR_PAIRS) },
  { name: "everything", desc: "all the rings pump together on every hit", at: () => ({ rings: ALL }) },
  { name: "dots / rest", desc: "inside every ring: every third pixel (b1) and the other pixels (b2) trade the hits",
    at: k => ({ rings: ALL, seg: k % 2 ? "b2" : "b1" }) },
  { name: "growing", desc: "more rings each bar: a propeller (2) in bar 13, every third (4) in bar 14, halves (6) in bar 15",
    at: k => k < 8 ? cycleOf(PROPELLER)(k) : k < 16 ? cycleOf(EVERY_THIRD)(k) : cycleOf([LEFT, RIGHT])(k) },
  { name: "halves, then stepping", desc: "left / right through the eighths, every fourth stepping round through the sixteenths",
    at: k => bar15(k) ? cycleOf(EVERY_FOURTH)(k) : cycleOf([LEFT, RIGHT])(k) },
  { name: "propeller, then chase", desc: "the propeller through the eighths, then a single ring racing round on the sixteenths",
    at: k => bar15(k) ? { rings: [ALL[k % 12]] } : cycleOf(PROPELLER)(k) },
];

/** How a group flashes: its level right on hit k and the floor at beat b (what the others sit at, and what a flash fades
 *  down to by its group's next hit); `lift` also lights the dark halves of the hit group, fading the same way;
 *  `shadow` turns it round: the hit group dips and recovers to full while the others stay full. */
export interface Style { name: string; desc: string; peak: (k: number) => number; floor: (b: number) => number; lift?: number | ((k: number) => number); shadow?: boolean }
export const rise = (from: number, to: number) => (b: number) => from + (to - from) * Math.min(1, Math.max(0, (b - FROM) / (TO - FROM)));
const STYLES: Style[] = [
  { name: "glow", desc: "flashes to full and fades; the floor rises from 0.2 to 0.6 toward the hit", peak: () => 1, floor: rise(0.2, 0.6) },
  { name: "climb", desc: "the floor stays low (0.15); the flashes climb: half in bar 13, three quarters in bar 14, full in bar 15",
    peak: k => k < 8 ? 0.5 : k < 16 ? 0.75 : 1, floor: () => 0.15 },
  { name: "burst", desc: "glow, and each flash also lights the dark halves of its rings, fading with it",
    peak: () => 1, floor: rise(0.2, 0.6), lift: 0.8 },
  { name: "shadow", desc: "everything full; each hit dips its group to 0.2 and it recovers by its next hit (deeper toward the end)",
    peak: () => 1, floor: () => 1, shadow: true },
];

export const OPTIONS = GROUPINGS.flatMap((g, gi) => STYLES.flatMap((s, si) => {
  // Shadow for a few groupings only (it is the opposite of flashing).
  if (s.shadow && ["left / right", "every third, stepping", "propeller", "chase", "growing"].indexOf(g.name) < 0) return [];
  return [{ name: `${g.name} · ${s.name}`, category: g.name, tags: [s.name], desc: `${g.desc}. ${s.desc}.`, grouping: gi, style: si }];
}));

/** Option i over beats 48-60, last in the song so it only changes the brightness of what is under it. */
export const hitDrumEffects = (i: number) => drumEffects(GROUPINGS[OPTIONS[i].grouping], STYLES[OPTIONS[i].style]);

/** Grouping g flashing in style s over beats 48-60. Each ring (on each segment) gets one effect per stretch between its
 *  own hits (two with a lift). */
export const drumEffects = (g: Grouping, s: Style) => {
  // The hits of every (ring, segment).
  const own = new Map<string, number[]>();
  HITS.forEach((b, k) => {
    const { rings, seg = "all" } = g.at(k);
    for (const r of rings) own.set(`${r}|${seg}`, [...(own.get(`${r}|${seg}`) ?? []), k]);
  });
  const segsUsed = [...new Set([...own.keys()].map(key => key.split("|")[1]))];
  const put = (r: number, seg: string, a: number, b: number, fx: object) =>
    elements([r], () => beats(a, b, () => segment(seg, () => addEffect(fx as never))));
  for (const r of ALL) for (const seg of segsUsed) {
    const ks = own.get(`${r}|${seg}`) ?? [];
    // Before its first hit (or all along, if it is never hit): the floor.
    const first = ks.length ? HITS[ks[0]] : TO;
    if (first > FROM && !s.shadow) put(r, seg, FROM, first, { timed_brightness: { mult_factor_decrease: L(s.floor(FROM), s.floor(first)) } });
    ks.forEach((k, n) => {
      const a = HITS[k], b = n + 1 < ks.length ? HITS[ks[n + 1]] : TO;
      if (s.shadow) {
        const dip = 0.2 + 0.15 * (1 - (a - FROM) / (TO - FROM));
        put(r, seg, a, b, { timed_brightness: { mult_factor_decrease: L(dip, 1) } });
        return;
      }
      put(r, seg, a, b, { timed_brightness: { mult_factor_decrease: L(s.peak(k), s.floor(b)) } });
      const lift = typeof s.lift === "function" ? s.lift(k) : s.lift;
      if (lift) put(r, seg, a, b, { timed_brightness: { mult_factor_increase: L(lift * s.peak(k), 0) } });
    });
  }
};

if (require.main === module) {
  const root = path.join(__dirname, "..", "..", "..");
  // The base: who.ts without its hit drum (WHO_HIT_DRUM=none).
  const basePath = path.join(root, "ui", "public", "who.base-hit.sequence.json");
  execFileSync("npx", ["ts-node", "src/export-sequence.ts", "src/songs/who.ts", basePath], { cwd: root, env: { ...process.env, WHO_HIT_DRUM: "none" } });
  const base = JSON.parse(fs.readFileSync(basePath, "utf8")).sequence;
  fs.unlinkSync(basePath);
  const withOption = (i: number) => {
    const anim = new Animation("who", BPM, LENGTH, OFFSET_MS);
    anim.sync(() => hitDrumEffects(i));
    const over = anim.getSequence();
    return Object.fromEntries(Object.entries(base).map(([thing, s]: [string, any]) =>
      [thing, { ...s, effects: [...s.effects, ...(over[thing]?.effects ?? [])] }]));
  };
  const toSec = (beat: number) => OFFSET_MS / 1000 + (beat * 60000) / BPM / 1000;
  const options = [
    { name: "As it is", category: "As it is", tags: [], desc: "who.ts with nothing on the drum", sequence: base },
    ...OPTIONS.map((o, i) => ({ name: o.name, category: o.category, tags: o.tags, desc: o.desc, sequence: withOption(i) })),
  ];
  const out = path.join(root, "ui", "public", `${SET}-options.json`);
  fs.writeFileSync(out, JSON.stringify({ loopSeconds: LENGTH, audio: "who.wav", from: toSec(PLAY_FROM), to: toSec(PLAY_TO), options }));
  const counts = OPTIONS.map((_, i) => Math.max(...Object.values(withOption(i)).map((s: any) => s.effects.length)));
  console.log(`Saved ${out}: ${options.length} options, playing ${toSec(PLAY_FROM).toFixed(2)}-${toSec(PLAY_TO).toFixed(2)} s; ` +
    `effects per ring (most) ${Math.min(...counts)}-${Math.max(...counts)}`);
}
