# The sequence, and whether it fits on the rings

`convert.mjs` turns a song in `../projects/` into **a sequence you can send**:
one key per thing at the top level, each `{duration_ms, num_repeats, effects}`,
the same shape as every file in `../../pi-sequences/sequences`. No wrapper, no
reshaping. Write it, check it, send it.

    node convert.mjs Lalitha        # -> lalitha.sequence.json, ready to send

It is not committed - it is 3 MB of generated JSON and one command rebuilds it.

**It carries every layer the tool shows**, not only the section beds: the
figures, spokes, quarter-runs, pipe rings, halos, blooms and cues, each with its
own colour. What it does not carry is listed under *What the model does and does
not claim* below - read that before trusting it on a wall.

The browser preview will draw anything. The ring controllers will not: a
controller decodes a whole song as one list of effects per ring, on a fixed
stack, and it has hard room for it. `gate.mjs` answers that question with
Amir's own code rather than a guess, over every ring and reporting the heaviest.
The live meter in the tool's toolbar (`rings NN%`) is a cheap running estimate;
this folder is the slow, faithful check behind it.

## The limits

| | limit | where it is written |
|---|---|---|
| nested float functions | **20** | `led-rings/src/services/sequence.ts` — `MAX_FUNCTION_DEPTH`, refused on every send: *"the rings would overflow their decode stack and reboot"* |
| effects per controller | **< 1000** | `led-rings/docs/children-controller-budget.md`, checked in `src/songs/children.ts` |
| function nodes per controller | **<= 3500** | same |
| bytes per ring | **< 50000** | same — but measured on the Pi's binary encoder, *not* on JSON, so these scripts cannot judge it |

For scale, the songs that ship in the repo sit at 160–280 effects per ring.

## Running it

    node convert.mjs [SongName]            # default: Lalitha
    node --experimental-strip-types gate.mjs

`convert.mjs` reads `../projects/<Song>.json` and the presets from
`../../led-rings/presets`, and writes `lalitha.sequence.json` in the send shape.
`gate.mjs` runs Amir's own checks over every ring in it and reports the
heaviest - a send is refused per thing, so that is the ring that decides.

    node --experimental-strip-types halo-journey.mjs

shows how many control points a halo's radius journey needs, what simplifying it
would cost, and whether the journey repeats on the song's 16 s loop.

    node preview.mjs out.png [8,40,100,200,360,400,500,644]

renders the sequence through the same renderer the controllers run and writes
it out as a picture, one frame per second you name. **Look at this before
believing any of the numbers above.** Counting effects says whether a song fits;
it says nothing about whether it looks like anything. Three separate faults -
every bed silently dropped, every preset's internal timing overwritten, and
pipe4's end times read as durations - all sat behind a completely green set of
counts, and the first frame showed all three at once. It needs the tool's
server up, for the segment map.

    node diag.mjs 360

lists what is actually live at one moment and builds the frame up an effect at a
time, which is how you find out which layer is doing it.

`compact.ts` and `depth.ts` are his files, copied so these run without
installing the repo. `compact.ts` is byte-identical apart from a removed
type-only import; `depth.ts` holds `functionDepth` and `MAX_FUNCTION_DEPTH`
verbatim. **If his limits change, copy them again.**

## Colour

Every hue effect the controllers have is an **offset**: `hue`, `timed_hue`,
`snake_hue` and `position_hue` all carry `offset_factor`. Only `const_color`
names a hue outright, and that would wipe the bed it lands on. So a layer cannot
say *I am orange*; it can only push the bed's hue toward orange, which means it
has to know what the bed under it is.

Each layer therefore costs a second effect - the same snake, on the hue channel -
and the converter works out `layer hue - bed hue` the short way round the circle.
Two consequences:

- **A layer already the bed's colour costs nothing.** Below 0.02 of the circle
  an offset is dropped.
- **A bed with more than one hue cannot take one.** `mystery/j4hj` (Back to
  Base) paints two colours, `background/u7nc` (End) two, `party/u9fx` (Last2) a
  rainbow. No single offset is right for both halves, so layers in those three
  sections keep the bed's own colour and get no hue at all. A cue's `hueShift`
  still applies there, because a relative nudge needs no knowledge of the bed.

## What the model does and does not claim

It emits effects of the real kinds, in the shape the catalogue prescribes, so
the **counts, the depth and the node totals are real**. It does not claim each
effect looks like the browser layer it stands for - in particular it carries
each layer's hue but not its saturation.

Some things to know before trusting a number:

- **A halo is one band, not a burst per note.** Its radius glides with the
  melody-to-bass interval, so it costs one effect and a control point per
  change. Written as a 160 s journey it breaks the node budget; written as one
  16 s loop the controller repeats, it fits. The journey really is periodic —
  one loop apart it differs by 0.043 on a journey that spans 0.940.
- **Every cue has its own shape now**, but two are coarse. `reset`, which is 42
  of Lalitha's 73, draws the picture in towards the middle and comes back; it
  dims deeper the further out a pixel sits, and that radial part is dropped - it
  dims by what the middle of a ring feels. `shiver` is a scatter over the `rand`
  segment rather than a new scatter per frame.
- **The cues that cross the picture are written per ring.** `cross`, `streak`,
  `top` and `stamp` reach the rings at different moments, or not at all, so each
  ring gets the window when the front is actually on it. `top` and `stamp` ask
  whether a ring *reaches* into the shape, not whether its centre is in it - a
  ring is 0.099 of the picture wide, and testing centres alone lost the stamp
  completely.
- **A stream is a pulse train, not a hit list.** `kick`, `perc` and `hats` flare
  on every onset of their channel - 1156, 2160 and 1169 of them across the song,
  which as one effect each would be 4,485 against a limit of 1000. Each becomes
  one effect per section instead, repeating at the real onset rate counted from
  the analysis cache. The density and the character are right; the pulses come
  out evenly spaced where the drummer was not.
- **Staging is carried, but read at one moment per effect.** Levels, the debut
  swell and the step back others take during it all scale an amount that is
  being written anyway, so they cost nothing. A per-event layer reads its gain
  at its own event. A halo, a bloom or a stream is one effect for a whole
  section, so it reads the middle of that section and holds it - a layer that
  the staging moves within a section comes out level. Mute and solo are not
  carried, and should not be: they are listening aids, not decisions.
- **Saturation is carried where it is worth an effect.** Every bed in Lalitha
  sits at 1.0, so a layer reaches its own by scaling down. Below a difference of
  0.08 it is skipped: `pipe4` and `fill5` at 0.95 are not worth an effect each,
  `fill4` at 0.60 and the halos at 0.78 are. That is 41 effects.
- **The bed is exact in eight sections of sixteen.** `toolbed.mjs` states the
  tool's bed outright and `score.mjs` scores every section against it across the
  whole song. Sections 2, 3, 9, 10, 12, 14 and 15 come out at 0.0000 mean
  difference per pixel, and Mase at 0.0016. What is left is named, not guessed:
  - **`chainMs`** spreads the preset's clock around the circle, 2000 ms in C, so
    each ring runs 167 ms ahead of the last. `effect_config` maps time linearly
    onto a window and has no phase field, so this cannot be written: starting a
    ring's window early corrupts the section before it, and rotating the cycle
    puts the snake wrong by most of a sweep. C sits at 0.113, the worst in the
    song, and all of it is this.
  - **`speedStops`** bends the clock - the tool reads the rate at the moment and
    multiplies the whole elapsed time by it, so the phase is not a straight line
    from the section's start. Cutting at the real loop edges gets the edges
    right and drifts inside them. Lead in, Lead in 2, Back to Base, Back base
    and Last2 sit between 0.022 and 0.047.
  - **The duck is eased in the tool and straight here**, which is all that Start
    and Perc 1 are: 0.009 and 0.006.

  Whole song: **0.0179** mean difference per pixel.
- **A halo's journey is a sweep count, not a path.** Its head is one `repeat`
  of a 0-to-1 ramp, sweeping the radius as many times as the melody-to-bass
  interval changes class in a loop. How busy the journey is survives; where the
  radius goes at a given moment does not.

Last run, Lalitha: **966 effects, function depth 2, 2246 function nodes,
nesting 6.** Every check passes, `children.ts`'s included.

## What is tight now

Not the nodes - the **effects**, at 966 of 1000. The node total used to be the
binding number because a halo's head was built as a balanced `comb2` tree of
`fixed_window`s, 104 function nodes at 35 sweeps and nested 16 deep. Every one
of those windows held the same `linear(0,1)`, which makes the sum a sawtooth
written the long way round, and a sawtooth is what `repeat` is: 2 nodes, nested
4, equal to within 1e-14. It also removed a real defect - `fixed_window` tests
`t > end`, so at every interior boundary two windows both claimed the point and
the sum spiked to 1.

That freed about 1,100 nodes and dropped function depth from 9 to 2. Whatever
is added next will run out of effects long before it runs out of room inside
them.
