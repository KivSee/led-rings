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

`compact.ts` and `depth.ts` are his files, copied so these run without
installing the repo. `compact.ts` is byte-identical apart from a removed
type-only import; `depth.ts` holds `functionDepth` and `MAX_FUNCTION_DEPTH`
verbatim. **If his limits change, copy them again.**

## What the model does and does not claim

It emits effects of the real kinds, in the shape the catalogue prescribes, so
the **counts, the depth and the node totals are real**. It does not claim each
effect looks like the browser layer it stands for.

Two things to know before trusting a number:

- **A halo is one band, not a burst per note.** Its radius glides with the
  melody-to-bass interval, so it costs one effect and a control point per
  change. Written as a 160 s journey it breaks the node budget; written as one
  16 s loop the controller repeats, it fits. The journey really is periodic —
  one loop apart it differs by 0.043 on a journey that spans 0.940.
- **The cues other than the wipe have no recipe yet.** Only the wipe has one
  (`../WIPE-PROPOSAL.md`, a single `snake_brightness`). The rest are counted as
  one snake each, the cheapest honest guess, so the real number can only be
  higher.

Last run, Lalitha: **509 effects, depth 9, 2190 function nodes.** It fits.
