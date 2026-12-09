import { sendSequence } from "../services/sequence";
import { startSong } from "../services/trigger";
import { Animation } from "../animation/animation";
import { addEffect } from "../effects/effect";
import { elements, segment } from "../objects/elements";
import { beats, marks, section } from "../time/time";
import { hitDrumOption } from "./options/who-hit2-options";
import { scratchOption } from "./options/who-scratch-options";
import { verseMix } from "./options/who-verse2-options";
import { DEFAULT_COLORING, paintColoring } from "./who-colorings";

// who (Mi Yimalel remix): 146 BPM, 4-beat bars, beat 0 = the first hit at 1726 ms into the audio (ui/public/who.wav).
// The song comes twice: intro / build / hit / verse / build / drop 1, then breakdown (the intro again) / build / hit /
// rise / drop 2.
// Colors: "tropical · bands" from who-colorings.ts (picked in the gallery): every big ring in 4 solid bands from its
// inner side (facing the middle of the installation) out: magenta, cyan, orange, lime, dimming toward the rim, so
// the whole circle reads as rings of color around the center.

const BPM = 146;
const OFFSET_MS = 1726;
const ALL_RINGS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

const BAR = 4;
/** How long the opening flash (beat 0) takes to fade out, in beats. */
const OPENING_FADE = 1;
const linear = (start: number, end: number) => ({ linear: { start, end } });
const constant = (value: number) => ({ const_value: { value } });

// The intro grows out from the left and right sides of the circle (3 and 9 o'clock): the middle pair on each side
// first, then the pair above and below it. Ring 12 is the top right, ring 6 the bottom left.
const SIDES_MIDDLE = { right: [2, 3], left: [8, 9] };
const SIDES_OUTER = { right: [1, 4], left: [7, 10] };

/** The intro's vocal phrase: "mi" for 2 bars, then "ain" for 2 bars. */
const PHRASE_BARS = 2;
/** The words of a phrase, [word, start, end] in beats from the phrase's start (both phrases sing to this rhythm). */
const WORDS: [string, number, number][] = [
  ["mi", 0, 0.5], ["yemallel", 0.5, 1], ["gvo", 1.25, 1.75], ["rot", 1.75, 2.25], ["israel", 2.25, 3],
  ["o", 3.25, 3.5], ["tan", 3.5, 5], ["mi", 5, 6], ["yim", 6, 7], ["ne", 7, 8],
];
/** How the half moves in a phrase, [beat, pixels forward]: the first bar steps 2 pixels on every word, the second
 *  bar flips to the other half (6 pixels) on every beat. */
const FIRST_BAR_MOVES = WORDS.filter(([, w0]) => w0 < BAR).map(([, w0]): [number, number] => [w0, 2]);
const SECOND_BAR_MOVES: [number, number][] = [0, 1, 2, 3].map((b): [number, number] => [b, 6]);
const MOVES: [number, number][] = [...FIRST_BAR_MOVES, ...SECOND_BAR_MOVES.map(([b, px]): [number, number] => [BAR + b, px])];

/** Three groups of 4 rings: the top and bottom pairs, the left and right pairs (the sides), and the diagonals between
 *  them. */
const TOP_BOTTOM = [11, 12, 5, 6];
const SIDES = [2, 3, 8, 9];
const DIAGONALS = [1, 4, 7, 10];
/** The build sings the first bar of the phrase 4 times: a bar each for the top and bottom rings, the diagonals, the
 *  sides, then all the rings together into the hit. */
const BUILD_GROUPS = [TOP_BOTTOM, DIAGONALS, SIDES];
/** The hit sings it 3 more times, spread out: groups of every third ring (one yes, two no), a different group
 *  jumping on each word, going round clockwise, so the motion is all over the circle. */
const EVERY_THIRD = [[12, 3, 6, 9], [1, 4, 7, 10], [2, 5, 8, 11]];
/** The right and left halves of the circle (ring 12 is the top right, ring 6 the bottom left). */
const RIGHT_HALF = [12, 1, 2, 3, 4, 5];
const LEFT_HALF = [6, 7, 8, 9, 10, 11];
/** The top and bottom halves of the circle (the top falls between rings 11 and 12, the bottom between 5 and 6). */
const TOP_HALF = [9, 10, 11, 12, 1, 2];
const BOTTOM_HALF = [3, 4, 5, 6, 7, 8];

/** Where each ring's half stands: the head of its dark snake, per ring. Right rings start on one half, left rings
 *  on the other. Heads sit half a pixel off the pixels (moves are whole pixels), so a half is exactly 6 pixels. */
const head = new Map<number, number>();
const headOf = (ring: number) => head.get(ring) ?? ((ring >= 6 && ring <= 11) ? 6.5 / 12 : 0.5 / 12);

/** Half of every small ring of `rings` lit over beats [a, b), standing where its head is (segment `centric`: pixel p
 *  of each small ring at relPos p / 12; the other half masked dark by a cyclic snake half a small ring long). */
const standing = (rings: number[], a: number, b: number) => rings.forEach(ring =>
  elements([ring], () => beats(a, b, () => segment("centric", () =>
    addEffect({ snake_brightness: { head: constant(headOf(ring)), tail_length: constant(0.5), cyclic: true,
      mult_factor_decrease: constant(0) } })))));

/** The halves of `rings` move over beats [start, start + len) as `moves` says ([beat from start, pixels forward]),
 *  standing between moves. */
const move = (rings: number[], start: number, len: number, moves: [number, number][]) => {
  if (moves[0][0] > 0) standing(rings, start, start + moves[0][0]);
  moves.forEach(([m, px], i) => {
    for (const ring of rings) head.set(ring, (headOf(ring) + px / 12) % 1);
    standing(rings, start + m, start + (i + 1 < moves.length ? moves[i + 1][0] : len));
  });
};

/** Phrases of PHRASE_BARS take turns over beats [from, to), "mi" on the right rings and "ain" on the left: in its
 *  phrase a side's halves move as MOVES says, standing between moves; the other side's halves stand where its last
 *  phrase left them. */
const phrases = (from: number, to: number, sides: { right: number[]; left: number[] }) => {
  const len = PHRASE_BARS * BAR;
  for (let start = from, k = 0; start < to; start += len, k++) {
    const moving = k % 2 === 0 ? sides.right : sides.left;
    standing(k % 2 === 0 ? sides.left : sides.right, start, start + len);
    move(moving, start, len, MOVES);
  }
};

/** The phrase's first bar `bars` times from beat `from`, each word moving the next group of `groups` (cycling on
 *  across the bars) while every other ring stands. Each ring gets one effect per stand, from its jump to its next. */
const scattered = (from: number, bars: number, groups: number[][]) => {
  const keys: [number, number[]][] = [];
  for (let b = 0; b < bars; b++) {
    for (const [m] of FIRST_BAR_MOVES) keys.push([from + b * BAR + m, groups[keys.length % groups.length]]);
  }
  const to = from + bars * BAR;
  for (const ring of ALL_RINGS) {
    const own = keys.filter(([, g]) => g.indexOf(ring) >= 0).map(([beat]) => beat);
    if (!own.length || own[0] > from) standing([ring], from, own.length ? own[0] : to);
    own.forEach((beat, i) => {
      head.set(ring, (headOf(ring) + FIRST_BAR_MOVES[0][1] / 12) % 1);
      standing([ring], beat, i + 1 < own.length ? own[i + 1] : to);
    });
  }
};

/** Rounds of the phrase's first bar from beat `from`, a bar per group of `groups`: the group's halves move as
 *  FIRST_BAR_MOVES says while every other ring stands where it is. */
const rounds = (from: number, groups: number[][]) => groups.forEach((group, b) => {
  const start = from + b * BAR;
  standing(ALL_RINGS.filter(r => group.indexOf(r) < 0), start, start + BAR);
  move(group, start, BAR, FIRST_BAR_MOVES);
});

/** A flash toward white on the whole of `rings` at `beat` (dark pixels too: saturation down to `sat`, brightness pushed
 *  to full), fading back to what is under it over `fade` beats. Add it after the effects it covers. */
const flash = (rings: number[], beat: number, fade = 0.5, sat = 0.5) =>
  elements(rings, () => beats(beat, beat + fade, () => segment("all", () => {
    addEffect({ timed_saturation: { mult_factor_decrease: linear(sat, 1) } });
    addEffect({ timed_brightness: { mult_factor_increase: linear(1, 0) } });
  })));

/** The coloring of `rings` over beats [from, to): one of who-colorings.ts, WHO_COLORING or the default. */
const COLORING = process.env.WHO_COLORING ?? DEFAULT_COLORING;
const paint = (rings: number[], from: number, to: number) => paintColoring(COLORING, rings, from, to);

const who = async () => {
  const anim = new Animation("who", BPM, 168.07, OFFSET_MS);
  // Play once (the rings stay dark after it), the length of the audio, so the start does not come round again.
  anim.playOnce();
  anim.sync(() => {
    // Named sections for the player.
    section("intro", { start: 0, end: 32 }, () => {});
    section("build", { start: 32, end: 48 }, () => {});
    section("hit", { start: 48, end: 64 }, () => {});
    section("verse", { start: 64, end: 112 }, () => {});
    section("build 2", { start: 112, end: 136 }, () => {});
    section("drop 1", { start: 136, end: 204 }, () => {});
    section("breakdown", { start: 204, end: 248 }, () => {});
    section("build 3", { start: 248, end: 264 }, () => {});
    section("hit 2", { start: 264, end: 280 }, () => {});
    section("rise", { start: 280, end: 308 }, () => {});
    section("drop 2", { start: 308, end: 378 }, () => {});

    // Intro 0-32 (8 bars): the phrase "mi" (2 bars) / "ain" (2 bars), twice. Half of every small ring is lit; in each
    // phrase its own side's halves move, and the other side's stand still. It grows: bars 1-4 only the middle pair
    // of rings on each side; bars 5-8 those stand where they stopped and the pairs above and below them move. The
    // top and bottom rings (12, 11, 5, 6) stay dark.
    const middle = [...SIDES_MIDDLE.right, ...SIDES_MIDDLE.left];
    const outer = [...SIDES_OUTER.right, ...SIDES_OUTER.left];
    paint(middle, 0, 32);
    phrases(0, 16, SIDES_MIDDLE);
    standing(middle, 16, 32);
    paint(outer, 16, 32);
    phrases(16, 32, SIDES_OUTER);

    // The opening drum on beat 0: the whole scene lit in full color (every ring, the dark halves too), fading out over
    // a beat, before the intro brings its rings in. Last in each ring's list for that beat, so it covers the intro.
    marks("drum", [[0, 1]]);
    paint(ALL_RINGS, 0, OPENING_FADE);
    elements(ALL_RINGS, () => beats(0, OPENING_FADE, () => segment("all", () =>
      addEffect({ timed_brightness: { mult_factor_decrease: linear(1, 0) } }))));

    // The drum in the build, found in the audio (percussive part, 150 Hz-5 kHz onsets, snapped to sixteenths): it
    // comes in 4 beats in, a fill on every sixteenth of beat 39. [beat, strength]
    marks("drum", [[36, 1], [39, 0.9], [39.25, 0.55], [39.5, 0.7], [39.75, 0.65], [40, 0.8], [41.5, 0.8], [42.5, 0.75],
      [43.25, 0.5], [44, 0.6], [47, 0.65]]);
    // The drum in the hit: an eighth-note roll for 2 bars (48-56), a sixteenth roll for a bar (56-60, a little softer,
    // its on-beats stronger), one last hit on 60, then nothing to the end of the bar.
    marks("drum", [
      ...Array.from({ length: 16 }, (_, k): [number, number] => [48 + k / 2, 0.95]),
      ...Array.from({ length: 16 }, (_, k): [number, number] => [56 + k / 4, k % 4 === 0 ? 0.9 : 0.75]),
      [60, 1],
    ]);

    // Build 32-48: the first bar of the phrase 4 times. All the rings are lit (the top and bottom ones come in); a
    // bar each, a group jumps on the words while the rest stand (top and bottom, the diagonals, left and right), then
    // all of them together.
    paint(ALL_RINGS, 32, 48);
    rounds(32, [...BUILD_GROUPS, ALL_RINGS]);

    // Hit 48-64: the first bar of the phrase 3 more times (48-60), each word jumping a different group of every third
    // ring, going round clockwise; then the phrase's second bar (60-64): every ring's half flips on every beat.
    paint(ALL_RINGS, 48, 64);
    scattered(48, 3, EVERY_THIRD);
    move(ALL_RINGS, 60, BAR, SECOND_BAR_MOVES);

    // The drum in the build, on top of everything: a pastel flash on its first hit (36), then the fill on beat 39 and
    // the hit on 40 flashing 4 rings each: the sides, the diagonals, top and bottom, the diagonals, the sides.
    flash(ALL_RINGS, 36);
    const fill = [SIDES, DIAGONALS, TOP_BOTTOM, DIAGONALS, SIDES];
    [39, 39.25, 39.5, 39.75, 40].forEach((b, k) => flash(fill[k], b, k < 4 ? 0.25 : 0.5));
    // The drums after it (41.5, 42.5, 43.25 and 44, into the last bar): each flashes one half of the circle, left,
    // right, top, bottom.
    const halves = [LEFT_HALF, RIGHT_HALF, TOP_HALF, BOTTOM_HALF];
    [41.5, 42.5, 43.25, 44].forEach((b, k) => flash(halves[k], b, 0.5));
    // The last drum of the build (47), the bar before the hit: every ring flashes.
    flash(ALL_RINGS, 47);

    // The drum in the hit (48-60), picked in the gallery (who-hit2-options.ts, ui/background-gallery.html?set=who_hit2),
    // brightness only, last so it works on everything under it: a burst on every hit (up to full, the dark halves of
    // its rings lit too, fading until their next hit) over a floor rising from 0.2 to 0.6. The eighths of bar 13 go
    // round as a propeller (2 opposite rings), bar 14's every third ring stepping clockwise; bar 15's sixteenths
    // pour mirror pairs down from the top, two pairs at a time. The galleries build their base without it
    // (WHO_HIT_DRUM=none).
    if (process.env.WHO_HIT_DRUM !== "none") hitDrumOption("waterfall · burst");

    // The scratch on beats 62-63, picked in the gallery (who-scratch-options.ts, background-gallery.html?set=who_scratch):
    // hues only, last: every ring jumps a quarter turn round the color wheel on 62, then half a turn (to the opposite
    // colors) on 63; all back at 64. The gallery builds its base without it (WHO_SCRATCH=none).
    if (process.env.WHO_SCRATCH !== "none") scratchOption("everything · climbing jumps · opposite");

    // Verse 64-124, picked in the gallery (who-verse2-options.ts, background-gallery.html?set=who_verse2): the song's
    // colors under snakes running continuously, a lap per loop of the chopped phrase: every 4 beats (64-80), 2 (80-96),
    // 1 (96-112), 1/2 (bars 29-30, 112-120) and 1/4 (bar 31, 120-124). The odd rings sweep across their small rings,
    // the left half mirroring the right, over a dim glow; the even rings shoot rays out from the middle and a snake
    // round the ring, on black. The galleries build their base without it (WHO_VERSE=none).
    if (process.env.WHO_VERSE !== "none") verseMix("odd mirrored sweeps / even rays + ring");
  });

  console.log("sending sequence");
  await sendSequence("who", anim.getSequence());
  if (!process.env.SEND_ONLY) {
    await startSong("who", 0);
  }
};

(async () => {
  await who();
})();
