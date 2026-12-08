// Static colorings for who: a palette (4 colors, A-D) laid out by a layout (which mapping carries which colors).
// who.ts paints its lit rings with one of them (WHO_COLORING=<"palette · layout">, else DEFAULT_COLORING); the
// gallery (who-coloring-options.ts, ui/background-gallery.html?set=who_coloring) shows them all side by side.
// A gradient between colors costs an effect per channel that changes: const_color with the base, then position_hue
// (offsets the short way round, never below hue 0: the rings wrap hues above 1 but not below 0), and
// position_saturation / position_brightness multiplying down from the brightest of the colors.
import { addEffect } from "../effects/effect";
import { elements, segment } from "../objects/elements";
import { beats } from "../time/time";

type Fn = object;
const K = (value: number): Fn => ({ const_value: { value } });
const L = (start: number, end: number): Fn => ({ linear: { start, end } });
const HALF = (f1: Fn, f2: Fn): Fn => ({ half: { f1, f2 } });

interface HSV { hue: number; sat: number; val: number }
const hsv = (hue: number, sat = 1, val = 1): HSV => ({ hue, sat, val });

/** A: the main color (the core), B: the second (the rim), C and D: accents. */
export interface Palette { name: string; desc: string; colors: [HSV, HSV, HSV, HSV] }
export const PALETTES: Palette[] = [
  { name: "leaf mandala", desc: "red-orange, leaf green, gold, lime (the picture)", colors: [hsv(0.035), hsv(0.28), hsv(0.11), hsv(0.19)] },
  { name: "autumn", desc: "deep red, amber, rust, olive", colors: [hsv(0.0), hsv(0.09), hsv(0.05, 1, 0.7), hsv(0.17, 0.9, 0.75)] },
  { name: "sunset", desc: "hot pink, orange, violet, gold", colors: [hsv(0.93), hsv(0.06), hsv(0.8), hsv(0.12)] },
  { name: "ocean", desc: "deep blue, teal, cyan, sea green", colors: [hsv(0.64), hsv(0.48), hsv(0.53), hsv(0.42)] },
  { name: "forest", desc: "deep green, emerald, lime, teal", colors: [hsv(0.33, 1, 0.8), hsv(0.39), hsv(0.22), hsv(0.46)] },
  { name: "fire", desc: "red, orange, yellow, white-gold", colors: [hsv(0.0), hsv(0.13), hsv(0.06), hsv(0.11, 0.35)] },
  { name: "tropical", desc: "magenta, lime, cyan, orange", colors: [hsv(0.88), hsv(0.23), hsv(0.5), hsv(0.07)] },
  { name: "royal", desc: "purple, gold, blue, pink", colors: [hsv(0.78), hsv(0.12), hsv(0.66), hsv(0.9)] },
  { name: "ice", desc: "blue, icy white, cyan, lavender", colors: [hsv(0.62), hsv(0.56, 0.2), hsv(0.52), hsv(0.72, 0.45)] },
  { name: "pastel", desc: "pink, mint, lavender, peach, all soft", colors: [hsv(0.95, 0.5), hsv(0.4, 0.5), hsv(0.75, 0.5), hsv(0.07, 0.5)] },
  { name: "neon", desc: "hot pink, electric blue, green, violet", colors: [hsv(0.93), hsv(0.6), hsv(0.33), hsv(0.76)] },
  { name: "desert", desc: "terracotta, sand, sky, sage", colors: [hsv(0.03, 0.85), hsv(0.1, 0.5), hsv(0.56, 0.6), hsv(0.25, 0.45, 0.8)] },
  { name: "peacock", desc: "teal, royal blue, emerald, gold", colors: [hsv(0.47), hsv(0.64), hsv(0.38), hsv(0.12)] },
  { name: "blossom", desc: "blossom pink, white, magenta, leaf green", colors: [hsv(0.94, 0.6), hsv(0.0, 0.08), hsv(0.9), hsv(0.3)] },
  { name: "aurora", desc: "green, teal, violet, pink", colors: [hsv(0.36), hsv(0.47), hsv(0.78), hsv(0.9)] },
  { name: "lava", desc: "deep red, orange, dark red, yellow", colors: [hsv(0.99), hsv(0.07), hsv(0.0, 1, 0.5), hsv(0.14)] },
];

// --- gradients -----------------------------------------------------------------------------------------------

/** How colors are placed along a segment: a blend from the first to the last, up and back (the middle color in the
 *  middle, no seam where the segment wraps), or 4 solid bands. */
type Shape = "blend" | "tri" | "bands";
/** Highest relPos of a segment, so a blend ends on its last color (arc only reaches 6/7). */
const SEG_END: Record<string, number> = { arc: 6 / 7 };

const shapeFn = (shape: Shape, v: number[], seg: string): Fn => {
  if (shape === "bands") return HALF(HALF(K(v[0]), K(v[1])), HALF(K(v[2]), K(v[3])));
  if (shape === "tri") return HALF(L(v[0], v[1]), L(v[1], v[0]));
  const end = SEG_END[seg] ?? 1;
  return L(v[0], v[0] + (v[1] - v[0]) / end);
};

/** Hue change h0 -> h1 the short way round. */
const hueDelta = (h0: number, h1: number) => ((((h1 - h0) + 0.5) % 1) + 1) % 1 - 0.5;

const fx = (seg: string, effect: object) => segment(seg, () => addEffect(effect as never));

/** Colors `cs` placed along `seg` by `shape` (blend: [from, to]; tri: [ends, middle]; bands: 4 colors, inside out). */
const gradient = (seg: string, shape: Shape, cs: HSV[]) => {
  const deltas = cs.map(c => hueDelta(cs[0].hue, c.hue));
  // Keep every hue at 0 or above: lift the base a turn if an offset would take it below.
  const base = cs[0].hue + (Math.min(...deltas.map(d => cs[0].hue + d)) < 0 ? 1 : 0);
  const satMax = Math.max(...cs.map(c => c.sat)), valMax = Math.max(...cs.map(c => c.val));
  fx("all", { const_color: { color: { hue: base, sat: satMax, val: valMax } } });
  const same = (v: number[]) => v.every(x => Math.abs(x - v[0]) < 1e-9);
  if (!same(deltas)) fx(seg, { position_hue: { offset_factor: shapeFn(shape, deltas, seg) } });
  const sats = cs.map(c => (satMax ? c.sat / satMax : 1)), vals = cs.map(c => (valMax ? c.val / valMax : 1));
  if (!same(sats)) fx(seg, { position_saturation: { mult_factor_decrease: shapeFn(shape, sats, seg) } });
  if (!same(vals)) fx(seg, { position_brightness: { mult_factor_decrease: shapeFn(shape, vals, seg) } });
};
/** One solid color. */
const solid = (c: HSV) => fx("all", { const_color: { color: { hue: c.hue, sat: c.sat, val: c.val } } });
/** Dimmer toward the rim (rad 1, a big ring's outermost pixel), as in the picture, which fades to dark at its edges. */
const rimDim = (rimVal = 0.45) => fx("rad", { position_brightness: { mult_factor_decrease: L(1, rimVal) } });

/** A ring's height on the circle: 1 at the top (between rings 11 and 12), -1 at the bottom. */
const height = (r: number) => Math.cos(((r + 0.5) * Math.PI) / 6);
/** Color a to b by t (0-1), the hue the short way round. */
const mix = (a: HSV, b: HSV, t: number): HSV =>
  hsv(((a.hue + hueDelta(a.hue, b.hue) * t) % 1 + 1) % 1, a.sat + (b.sat - a.sat) * t, a.val + (b.val - a.val) * t);

// --- layouts -------------------------------------------------------------------------------------------------

export interface Layout { name: string; desc: string; ring: (r: number, p: HSV[]) => void }
export const LAYOUTS: Layout[] = [
  { name: "mandala", desc: "rad: A on every big ring's inner side (facing the middle) blending to B on its outer side, dimmer toward the rim",
    ring: (_, [a, b]) => { gradient("rad", "blend", [a, b]); rimDim(); } },
  { name: "inside out", desc: "rad, the other way: B inside, A outside",
    ring: (_, [a, b]) => { gradient("rad", "blend", [b, a]); rimDim(0.55); } },
  { name: "bands", desc: "rad in 4 solid bands from the inside out: A, C, D, B",
    ring: (_, [a, b, c, d]) => { gradient("rad", "bands", [a, c, d, b]); rimDim(); } },
  { name: "middle band", desc: "rad up and back: A inside and at the rim, a band of B between",
    ring: (_, [a, b]) => { gradient("rad", "tri", [a, b]); rimDim(0.6); } },
  { name: "pale core", desc: "rad: a pale (half white) A core blending to full B at the rim",
    ring: (_, [a, b]) => { gradient("rad", "blend", [hsv(a.hue, a.sat * 0.45, a.val), b]); rimDim(); } },
  { name: "wheels", desc: "centric: every small ring a little wheel from A round to B, the same on all; the moving halves change color as they turn",
    ring: (_, [a, b]) => { gradient("centric", "blend", [a, b]); rimDim(0.6); } },
  { name: "leaves", desc: "arc: every small ring mirrored like a leaf, A at both its ends, B in the middle",
    ring: (_, [a, b]) => { gradient("arc", "blend", [a, b]); rimDim(0.6); } },
  { name: "sunlight", desc: "updown: every small ring A on the same side in space and B on the other, as if lit from one direction",
    ring: (_, [a, b]) => { gradient("updown", "tri", [a, b]); rimDim(0.6); } },
  { name: "solid small rings", desc: "ind: each small ring one color, A next to the inner side through to B on the outer side",
    ring: (_, [a, b]) => gradient("ind", "tri", [a, b]) },
  { name: "scatter", desc: "rand: every pixel its own shade between A and B, dimmer toward the rim",
    ring: (_, [a, b]) => { gradient("rand", "blend", [a, b]); rimDim(); } },
  { name: "dots", desc: "the mandala (A to B) with every third pixel (b1) in C",
    ring: (_, [a, b, c]) => { gradient("rad", "blend", [a, b]); fx("b1", { const_color: { color: { ...c } } }); rimDim(); } },
  { name: "by height", desc: "each ring one color by its height on the circle: A at the top through to B at the bottom, dimmer toward its rim",
    ring: (r, [a, b]) => { solid(mix(a, b, (1 - height(r)) / 2)); rimDim(); } },
  { name: "alternating", desc: "every other ring turned inside out: odd rings A inside and B outside, even rings the other way",
    ring: (r, [a, b]) => { gradient("rad", "blend", r % 2 ? [a, b] : [b, a]); rimDim(0.5); } },
  { name: "two halves", desc: "the right half of the circle the mandala in A to B, the left half in C to D",
    ring: (r, [a, b, c, d]) => { gradient("rad", "blend", r === 12 || r <= 5 ? [a, b] : [c, d]); rimDim(); } },
  { name: "accent rings", desc: "the mandala in A to B, every third ring (12, 3, 6, 9) in C to D",
    ring: (r, [a, b, c, d]) => { gradient("rad", "blend", r % 3 === 0 ? [c, d] : [a, b]); rimDim(); } },
];

// --- choosing one --------------------------------------------------------------------------------------------

export interface Coloring { name: string; palette: Palette; layout: Layout }
export const COLORINGS: Coloring[] = PALETTES.flatMap(palette => LAYOUTS.map(layout =>
  ({ name: `${palette.name} · ${layout.name}`, palette, layout })));

export const DEFAULT_COLORING = "tropical · bands";

/** Paint `rings` over beats [from, to) with the coloring named `name` ("palette · layout"). */
export const paintColoring = (name: string, rings: number[], from: number, to: number) => {
  const c = COLORINGS.find(c => c.name === name);
  if (!c) throw new Error(`who-colorings: no coloring named "${name}"`);
  for (const r of rings) elements([r], () => beats(from, to, () => c.layout.ring(r, c.palette.colors)));
};
