// Round 2 of the verse snakes (beats 64-124): mixes of the 7 options picked from round 1 (who-verse-options.ts), for
// the gallery (ui/background-gallery.html?set=who_verse2), which loops beats 62-125 in time with the song.
// Mixes: switch (one pick until bar 25, another from bar 25 on, where the laps get down to a beat), odd / even (two
// picks at once on alternate rings), left / right (two picks on the halves of the circle) and layered (two picks on
// top of each other on every ring), and the picks on their own.
// Run it (npx ts-node src/songs/options/who-verse2-options.ts) to write ui/public/who_verse2-options.json.
import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import { Animation } from "../../animation/animation";
import { beats } from "../../time/time";
import { elements, segment } from "../../objects/elements";
import { addEffect } from "../../effects/effect";
import { DEFAULT_COLORING, paintColoring } from "../who-colorings";
import { ALL, FROM, OPTIONS as ROUND1, TO, floorOf, snakeLayer } from "./who-verse-options";

const SET = "who_verse2";
// As in who.ts.
const BPM = 146, LENGTH = 168.07, OFFSET_MS = 1726;
const PLAY_FROM = 62, PLAY_TO = 125;
/** Bar 25: the laps get down to a beat. */
const SWITCH = 96;

/** The picks from round 1, with short names for the mixes. */
const PICKS: { short: string; name: string }[] = [
  { short: "sweeps", name: "sweeps · together · mask" },
  { short: "mirrored sweeps", name: "sweeps · mirrored · glow" },
  { short: "rays + spins", name: "rays + spins · together · mask" },
  { short: "rays + spins opposite", name: "rays + spins · neighbours opposite · mask" },
  { short: "ring + spins scattered", name: "round the ring + spins · scattered · mask" },
  { short: "rays + ring", name: "rays + round the ring · together · mask" },
  { short: "sweeps + blooms", name: "sweeps + blooms · mirrored · mask" },
];
const pickIndex = PICKS.map(p => {
  const i = ROUND1.findIndex(o => o.name === p.name);
  if (i < 0) throw new Error(`who-verse2-options: no round 1 option "${p.name}"`);
  return i;
});

/** A pick's snakes on some rings for a while. */
interface Layer { pick: number; rings: number[]; from: number; to: number }
interface Mix { name: string; category: string; desc: string; layers: Layer[] }
const ODD = [1, 3, 5, 7, 9, 11], EVEN = [2, 4, 6, 8, 10, 12];
const RIGHT = [12, 1, 2, 3, 4, 5], LEFT = [6, 7, 8, 9, 10, 11];
const whole = (pick: number, rings = ALL): Layer => ({ pick, rings, from: FROM, to: TO });

const pairs = PICKS.flatMap((_, a) => PICKS.map((_, b) => [a, b] as [number, number])).filter(([a, b]) => a !== b);
const unordered = pairs.filter(([a, b]) => a < b);
export const MIXES: Mix[] = [
  ...PICKS.map((p, a) => ({ name: p.short, category: "picks", desc: `round 1's "${p.name}" on its own`, layers: [whole(a)] })),
  ...pairs.map(([a, b]) => ({ name: `${PICKS[a].short} → ${PICKS[b].short}`, category: "switch",
    desc: `${PICKS[a].short} through bars 17-24, then ${PICKS[b].short} from bar 25 (where the laps get down to a beat)`,
    layers: [{ pick: a, rings: ALL, from: FROM, to: SWITCH }, { pick: b, rings: ALL, from: SWITCH, to: TO }] })),
  ...unordered.map(([a, b]) => ({ name: `odd ${PICKS[a].short} / even ${PICKS[b].short}`, category: "odd / even",
    desc: `${PICKS[a].short} on the odd rings and ${PICKS[b].short} on the even rings, all through`,
    layers: [whole(a, ODD), whole(b, EVEN)] })),
  ...unordered.map(([a, b]) => ({ name: `right ${PICKS[a].short} / left ${PICKS[b].short}`, category: "left / right",
    desc: `${PICKS[a].short} on the right half of the circle and ${PICKS[b].short} on the left half, all through`,
    layers: [whole(a, RIGHT), whole(b, LEFT)] })),
  ...unordered.map(([a, b]) => ({ name: `${PICKS[a].short} + ${PICKS[b].short}`, category: "layered",
    desc: `${PICKS[a].short} and ${PICKS[b].short} on top of each other on every ring (the scene as dim as the darker of the two)`,
    layers: [whole(a), whole(b)] })),
];

/** Mix `mix` over the verse: the coloring, each ring dimmed as the darkest layer on it wants (one effect per stretch
 *  where its layers stay the same), then every layer's snakes. */
export const mixEffects = (mix: Mix) => {
  paintColoring(DEFAULT_COLORING, ALL, FROM, TO);
  for (const r of ALL) {
    const own = mix.layers.filter(l => l.rings.indexOf(r) >= 0);
    const cuts = [...new Set([FROM, TO, ...own.flatMap(l => [l.from, l.to])])].sort((x, y) => x - y);
    for (let c = 0; c + 1 < cuts.length; c++) {
      const on = own.filter(l => l.from <= cuts[c] && cuts[c + 1] <= l.to);
      const floor = on.length ? Math.min(...on.map(l => floorOf(pickIndex[l.pick]))) : 0;
      elements([r], () => beats(cuts[c], cuts[c + 1], () => segment("all", () =>
        addEffect({ timed_brightness: { mult_factor_decrease: { const_value: { value: floor } } } } as never))));
    }
  }
  for (const l of mix.layers) snakeLayer(pickIndex[l.pick], l.rings, l.from, l.to);
};

/** The mix named `name`, for who.ts. */
export const verseMix = (name: string) => {
  const mix = MIXES.find(m => m.name === name);
  if (!mix) throw new Error(`who-verse2-options: no mix named "${name}"`);
  mixEffects(mix);
};

if (require.main === module) {
  const root = path.join(__dirname, "..", "..", "..");
  // The base: who.ts without its verse (WHO_VERSE=none).
  const basePath = path.join(root, "ui", "public", "who.base-verse2.sequence.json");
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
  const options = MIXES.map(m => ({ name: m.name, category: m.category, tags: [], desc: m.desc, sequence: over(() => mixEffects(m)) }));
  const out = path.join(root, "ui", "public", `${SET}-options.json`);
  fs.writeFileSync(out, JSON.stringify({ loopSeconds: LENGTH, audio: "who.wav", from: toSec(PLAY_FROM), to: toSec(PLAY_TO), options }));
  const counts = options.map(o => Math.max(...Object.values(o.sequence).map((s: any) => s.effects.length)));
  console.log(`Saved ${out}: ${options.length} mixes (${(fs.statSync(out).size / 1e6).toFixed(0)} MB); ` +
    `effects per ring (most) ${Math.min(...counts)}-${Math.max(...counts)}`);
}
