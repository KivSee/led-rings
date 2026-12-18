# Beat sync: putting light on the beat

How to make an effect land on the beat, on a bar, off the beat, or on one hit. This page puts in one place what is
spread across the code. Most of it is Amir's: he wrote `cycleBeats` and `phase()`, the layer docs, and the
commented examples in `src/songs/shemesh.ts`. **When this page and his docs disagree, his docs win:**
[layer-options.md](../../docs/layer-options.md) (which layer does what),
[background-layer.md](../../docs/background-layer.md) (cycles, breaths, ring scatter),
[motion-layer.md](../../docs/motion-layer.md) (snakes per cycle, ring phases),
[transition-layer.md](../../docs/transition-layer.md).

## 1. The clock: beats, not ms

Write times in beats. `beats(a, b, cb)` (`src/time/time.ts`) turns beats into ms with the song's grid: its
`beatTimestampsMs` if it has them (they follow tempo drift), else `bpm` and `startOffsetMs`. Beat 0 is bar 1,
beat 1; a bar is 4 beats.

To find which beats: `songcues` numbers beats the same way (see [../music_analysis/](../music_analysis/README.md)),
so its `start_beat` and `beat` columns go straight into `beats()`:

```sh
songcues sections who                          # drop_2 starts at beat 136
songcues onsets who kick drop_2 --min 0.5      # each strong kick with its beat: 136.07, 143.07, 144.06 …
```

## 2. Repeating on the beat: `cycle` and `cycleBeats`

An effect's functions get `x`, which runs from 0 to 1 over the effect. Inside a cycle, `x` runs 0 to 1 again in
every cycle.

- `cycle(n, cb)`: the effect repeats every `n` beats (`repeat_num` = section beats / n). `cycle(1)` is once a beat,
  and `cycle(4)` once a bar.
- `cycleBeats(n, a, b, cb)`: in every `n`-beat cycle the effect plays only from beat `a` to beat `b` of it, and `x`
  runs 0 to 1 over just that window. This is the pulse tool.
- Cycles count from the start of the `beats()` they're in. **Start the section on a bar line**, or `cycle(4)`
  flashes on beat 3 instead of the downbeat.
- With beat timestamps, `cycleBeats` splits a long section into chunks by itself when the tempo drifts. Don't
  compute ms by hand.

## 3. Pulse recipes from shemesh.ts

`L(a, b)` = `{ linear: { start: a, end: b } }`. `mult_factor_increase` f moves brightness toward full
(`v + (1 − v)·f`). `mult_factor_decrease` f multiplies it (`v·f`).

| what | code | where in shemesh.ts |
|---|---|---|
| lift on every beat, gone in half a beat | `cycleBeats(1, 0, 0.5, () => addEffect({ timed_brightness: { mult_factor_increase: L(0.15, 0) } }))` | chorus 3 |
| flash on every downbeat | `cycleBeats(4, 0, 0.5, … L(0.5, 0) …)` | chorus 3 |
| dip on the beat, back to full in a quarter beat | `cycle(1, … mult_factor_decrease: { half: { f1: { half: { f1: L(0.75, 1), f2: K(1) } }, f2: K(1) } } …)` | verse 1 |
| off-beat cymbals, two pixel groups taking turns | `cycleBeats(2, k + 0.5, k + 0.5 + hitBeats, … timed_saturation decrease L(sat, 1) …)` for k = 0, 1 | `cymbals` |
| a drum fill: hits speeding up | `beats(190.45, 190.95, () => cycle(0.25, flash)); beats(191.45, 192.075, () => cycle(0.125, flash))` | the fill into verse 1 |
| one shape per ring group, turning round the circle on the beats | `cycleBeats(4, g, g + 2, …)` with g = the ring's group 0–3 | chorus 3, bars 13–15 |

The shape is the same every time: **the attack lands on the beat, and the light decays after it** (`L(peak, 0)`). A
pulse that ramps up into the beat looks late.

## 4. Hits that don't repeat

For a fill, a vocal word or a stop, put one short `beats(t, t + len, …)` per event at the beats you hear. `who.ts`
keeps a word list in beats (`WORDS`) and moves the rings on each word. To take the times from the audio, use
`songcues onsets SONG kick RANGE --min 0.5` and its `beat` column. Snare and hat hits are noisier, so listen before
putting a flash on every one.

## 5. Rings in step or not

- `phase(intensity, cb)` offsets ring `i` by `i / N × intensity` of a cycle, so a pulse travels round the circle
  instead of hitting every ring at once. A negative intensity mirrors it. It shifts the brightness/hue functions,
  not a snake's head ([background-layer.md](../../docs/background-layer.md)). Never put it on raw
  `snake_brightness` / `snake_saturation` amounts (CLAUDE.md, Ring limits).
- To keep a texture from pulsing together, scatter the rings by the golden ratio: ring `r` adds
  `frac(r × 0.618) × scatter` to its phase ([background-layer.md](../../docs/background-layer.md)).

## 6. Traps on the real LEDs

- The firmware lights LEDs at val². A lift fading on a dark scene shows only its lowest, flickery levels: fade it
  fast, or keep it off dark blocks (chorus 3 leaves its beat lift out of the dark "ticks" block for this reason).
- On a full-brightness color a brightness increase is invisible. Dim first, or flash toward white with saturation.
- Order matters: later effects act on earlier ones. Pulses go after the coloring and background, and transitions
  go last ([transition-layer.md](../../docs/transition-layer.md)).
- In the Section Lab, an option's `hit` timing (`beat`, `offbeat`, `twice`, `two`, `none`) moves all its beat-level
  hits at once. `none` leaves them out so a vocal can carry the rhythm.

## 7. Check it

- `/sync.html?song=` plays the song over its beat grid. If the grid is off, everything here is off.
- `/player.html?song=` draws exactly what the rings render. Watch a pulse against the kick there before sending
  anything to the Pi.
