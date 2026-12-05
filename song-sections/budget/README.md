# Does this song fit on the rings?

The browser preview will draw anything. The ring controllers will not: a
controller decodes a whole song as one list of effects per ring, on a fixed
stack, and it has hard room for it.

These scripts answer the question with Amir's own numbers rather than a guess.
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
`../../led-rings/presets`, and writes `lalitha.sequence.json` — the effects one
ring would carry. `gate.mjs` runs Amir's own checks over it.

    node --experimental-strip-types halo-journey.mjs

shows how many control points a halo's radius journey needs, what simplifying it
would cost, and whether the journey repeats on the song's 16 s loop.

    node halopts.mjs

compares the tool's cheap halo estimate against the faithful 20 Hz count, per
halo. The toolbar badge multiplies its own count by the average ratio this
prints, so that it errs high rather than low; re-run it if either count
changes.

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

Three things to know before trusting a number:

- **A halo is one band, not a burst per note.** Its radius glides with the
  melody-to-bass interval, so it costs one effect and a control point per
  change. Written as a 160 s journey it breaks the node budget; written as one
  16 s loop the controller repeats, it fits. The journey really is periodic —
  one loop apart it differs by 0.043 on a journey that spans 0.940.
- **The cues other than the wipe have no recipe yet.** Only the wipe has one
  (`../WIPE-PROPOSAL.md`, a single `snake_brightness`). The rest are counted as
  one snake each, the cheapest honest guess, so the real number can only be
  higher.
- **A halo's colour rides a coarser envelope than its brightness** - a quarter
  of the control points. The envelope is the most expensive thing a halo buys,
  about 105 function nodes against 3 for an ordinary snake, and a halo's hue
  never changes; the envelope is only there to keep the offset on the band.
  Where a coarse envelope is wrong it tints bed pixels just outside the band,
  and those are dim, so the error lands where there is little light to show it.

Last run, Lalitha: **804 effects, depth 9, 3287 function nodes.** It fits.

## One check it does not pass

`gate.mjs` also prints the JSON nesting depth, and Lalitha sits at 20 against
the `depth > 10` throw in `children.ts`. This is **not** the hard limit every
send runs - `checkFunctionDepth` in `sequence.ts` passes at 9 - but a song built
the way `children.ts` builds one would be refused. It comes from the halo's
balanced `comb2` tree and predates the colour work: the 509-effect run before it
reported the same 20. Worth settling with Amir before a real send.
