# LED rings: notes for agents

## Pipeline
Song TS (`src/songs/<name>.ts`, generated from `<name>.json` by the editor) → JSON → led-sequence-service (Pi, 10.0.1.200:8082)
→ protobuf → ESP32 rings (kivsee-render). The C++ renderer applies effects in order: later effects overwrite earlier ones.
`ui/src/player/render.ts` (Sequence Player) matches the renderer exactly; trust it over the editor's effect preview.

## Safety
- Running `src/songs/*.ts` PUTs to the real sequence service on the Pi. Ask before sending anything to the Pi.
  To compile locally: `npx ts-node src/export-sequence.ts src/songs/<name>.ts [out.json]`. This writes
  `ui/public/<name>.sequence.json` for the player at `http://localhost:5173/player.html?song=<name>`.
- Commit or push only when asked.
- Don't use reference song names (e.g. "jaguar") in labels or ids.

## Section-by-section workflow (Section Lab)
Sections are designed one at a time in the Section Lab (`ui/lab.html`, `ui/src/lab/main.ts`). The shared builder is
`src/lab/sectionLab.ts`, which runs in the song runtime too, so keep it ES2016.
Example: `http://localhost:5173/lab.html?song=inequal&name=chase&from=280&to=392&set=chase&marks=312,344,384`
(`marks` = inner sections; without them the lab uses the ones it saved in localStorage).
- A song section is a marker timeframe with a `labSection` field (a SectionSpec recipe). The generated TS calls
  `labSection(anim, from, to, spec)`, and the effects are built when the song runs. The recipe is the whole
  section; nothing else is stored. The lab's "Copy for song" button gives the spec.
- SectionSpec: palette, mix (options taking turns every `barsEach` bars, each with timing/palette), transition,
  shape (base, build-up, fade-out, peak, pace, overlays per inner section, `parts` = shape per inner section),
  blocks (fixed options at given beats, each with its own transition), shuffleColors.
- Transitions: blends (cut, blend-bar, blend-2, dip) and 2-beat markers centred on the switch (streak, streak-in,
  black, flash, strobe, spin, rainbow). A block edge uses the arriving block's transition, else the leaving block's,
  else the mix's. blend-bar is the expensive one (~20 effects per edge); markers cost 1–2.
- Palettes: the ring layout uses only 4 palette colors, except `wheel` palettes (the rainbows), whose colors go round
  the big circle in order; there next/third are a third and two thirds round the palette, and a shuffle turns the
  wheel a quarter. Tintable overlays (Rising tint, Bar wash) also take `pastel` (partway to white) and `rainbow`
  (a full turn of the color wheel, which ends on the ring's own color).
- Lab BAR = 4 beats. On a full base color, brightness increases are invisible: patterns dim first (dimAll), and
  flashes go toward white through saturation.
- Check UI changes in a real browser (headless Chrome over CDP, take a screenshot); typecheck and logic tests
  missed broken CSS before.

## Ring limits
- Rings decode the sequence recursively, on a 32 KB stack (esp32-animations build 134, on all rings 1–13).
  `sendSequence` refuses nesting > 20 float functions.
- Ring diagnostics: `thing/<name>/status` (retained) has only alive + fw build. Memory, reset reason and the
  previous boot's load record (`prev`) are on `thing/<name>/debug` every 5 s (not retained); read with
  `mosquitto_sub` on the Pi. Memory isn't the limit (~1,300 effects fit in internal RAM).
- Keep the effect count per ring reasonable: inequal is ~337–351 per ring (Chase 280–392 ≈ 80 of them, finale
  392–514 ≈ 78–90).
- The firmware lights LEDs at val² (0.07 brightness ≈ off). Never put `phase` on raw snake_brightness/saturation:
  it shifts the amounts (factors > 1 → purple on LEDs while the sim looks fine).

## inequal (branch `inequal`)
- 100 BPM, 4-beat bars, startOffsetMs 0. Beat numbers in conversation are the 100 BPM ones (git history before
  2026-10-28 counts at 150 BPM, ×1.5).
- Section map: intro 0–48 · B1 48–96 · Rebuild 96–144 · Drift 149.33–183.33 · drum rotation from 181.33 ·
  Shimmer 183.33–216 · starry middle 216–280 (lab section) · Chase 280–392 (lab section: Night sky, 7 four-bar
  blocks, build-up 280–312, fade-out 384–392; the "Chase · more motion" options were made for 360–376, which plays
  Rolling waterfall) · finale 392–514 (lab section, outro included; rainbow palettes per block from 408, the drop
  440–472 plays Background glow, background 2's motion); dark to the end (520).
- finale (option set `finale`, lab `lab.html?song=inequal&name=finale`): inner sections breakdown 392–408 (no bass,
  fades in on a color bed), rise 408–440, drop 440–472 (bass back at 440), 472–504, outro 504–514 (last hit at 504,
  the music decays to −25 dB by 512; stepped fade 506–514). It replaced Sapir's Finale Arc, Finale Hue Sweep, Outro
  Arc and Outro Fade. Vocal phrase 408–504 (`VOCAL` in sectionLab.ts); the vocal blocks play without beat hits.
- Songs play once (`anim.playOnce()`, num_repeats 1): looping restarted the intro when the audio outran the timeline.
  Finale options combine mappings (`'ind × centric'`: a snake per mapping) and zones (a window on one mapping cleared
  so another pattern plays there alone; b1 = every third pixel, its own segment).
- Lab links: `at=<beat>` opens at a beat (the cue: play, ⏮ and the loop start there); `spec=<JSON>` loads a recipe.
- Audio `ui/public/inequal.wav` is gitignored; copy it over to hear the song in the editor, lab and player.
- Merging main into inequal conflicts only in `ui/vite.config.ts` (plugins and page entries on both sides).

## Dev server
`ui/vite.config.ts` has a `quiet-song-saves` plugin: saving `src/songs/*.json` must not full-reload the open pages
(the editor's Send to LEDs would reload itself). Pages read songs when they load; reload them to see a save.
