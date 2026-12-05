# Lalitha

Audio Junkies, Sahar Z — 120 BPM, 1322 beats, 11:00. The loop is 16 s; almost
everything in here is built on it.

16 sections, 73 points of interest, 73 cues, 16 elements.

## The sections

| at | name | bed | elements on it |
|---|---|---|---|
| 0:00.00 | Start | `party/icfz` | perc3 |
| 0:16.14 | Perc 1 | `background/elgd` | fill4 |
| 0:32.14 | Perc 2 | `background/r0nn` | perc3, bass2y |
| 1:04.14 | B | `background/r0nn` | perc3, bass2y |
| 2:08.22 | Lead in | `mystery/ef5d` | pipe4, halo4 |
| 2:40.24 | Lead in 2 | `mystery/ef5d` | pipe4, fill5, halo5p |
| 3:12.24 | Mase | `background/green` | pipe4, bloom6, halo5, glow6 |
| 5:52.62 | Back to Base | `mystery/j4hj` | bass3, pipe4, bloom2 |
| 6:24.20 | Back base | `mystery/shockwave` | pipe4, halo8, bass3s |
| 7:44.01 | M | `psychedelic/plasma` | bass3, pipe4, halo1 |
| 8:16.20 | A | `party/icfz` | bass3, pipe4, halo1 |
| 8:48.10 | C | `party/comet_tunnel` | bass3 |
| 9:20.31 | Last | `party/kx37` | bass3, bloom2, halo1 |
| 9:51.95 | Last2 | `party/u9fx` | bass3, pipe4, halo1 |
| 10:24.18 | Fade | `chill/92l0` | bloom2 |
| 10:40.00 | End | `background/u7nc` | bloom15 |

## What the direction is trying to do

**Mase** is the long one: it opens cold — dark blue, dark purple, a little
yellow — and turns warm by the end, red and orange and fire. Winter into summer.
`halo5` and `bloom6` carry the journey; `glow6` is the yellow, and it *grows*
across the section (`growStops`) so the warmth arrives rather than appears.

**Lead in** and **Lead in 2** are one idea split in two, so the second can
differ a little: Lead in is blue (`halo4`), Lead in 2 brings back the pink
(`halo5p`) and adds `fill5`.

**End** fades out to nothing by the song's end — white with brown touches, like
shimmering gold. Do not change its shapes.

**Back base** carries the three-note bass figure, sharpened: `bass3s` is a copy
of `bass3` with a narrow band (0.06 instead of 0.26) travelling 0.65→1.0 instead
of 0→1, because the rings only exist in the outer third of the picture.

## Things worth knowing before changing it

- Elements are copied per section when they need their own colour. `halo4`,
  `halo5`, `halo5p`, `halo8`, `glow6` are all the same idea in different
  clothes; the same for `bass2y`, `bass3s`, `fill5`, `bloom15`.
- Two rows are kept in step by hand: `P.elements` (what the Elements tab draws)
  and `plan.elements` (what the renderer walks). Same order, same membership.
- Every cue sits on a point of interest. A cue without one bypasses staging and
  plays at full strength — that bug cost a long evening.
- The budget: about half the controllers' room. See `../budget/README.md`.

## Still open

- Nothing enforces that `P.elements` and `plan.elements` stay in step.
- The cues other than the wipe have no recipe in the `led-rings` catalogue yet,
  so what they would look like on the real rings is not settled.
