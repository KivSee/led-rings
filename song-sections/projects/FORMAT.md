# Reading a song, from any tool

A song file is self-describing JSON. Nothing here needs the Section Splitter to
read it — this page is the contract, so a renderer, an exporter or a script can
take a production and know exactly what it was asked to do.

All times in the file are **milliseconds**. The tool works in seconds at
runtime; divide once at the edge and stop thinking about it.

## The shape

| | |
|---|---|
| `durationMs`, `estimatedBpm`, `beatsMs` | the song and its beat grid (one ms per beat) |
| `boundariesMs` | **n + 1** marks for n sections, ascending. Section *i* runs `[boundariesMs[i], boundariesMs[i+1])` |
| `labels` | n names, one per section |
| `pois` | the named moments: `{ms, label, kind}` |
| `plan` | **everything the rings are asked to do.** The rest is material |

Outside `plan` is the analysis — the grid, the stems, the prose notes. If you
only want the direction, read `plan`.

## plan

```
plan.sections[]   one per section: the bed
plan.elements{}   motifs that follow the music, keyed by id
plan.streams{}    drum channels read from the audio, keyed by channel
plan.cues[]       one-shots, each on a point of interest
plan.staging      how loud each of the above is, section by section
```

### A stop list

Several fields are written as **stops**: `[[u, value], …]` where `u` runs 0 → 1
across the section. Read them with linear interpolation, clamped at both ends:

```js
function atStops(stops, u, fallback) {
  if (!stops?.length) return fallback;
  if (u <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [a, va] = stops[i - 1], [b, vb] = stops[i];
    if (u <= b) return b === a ? vb : va + (vb - va) * ((u - a) / (b - a));
  }
  return stops.at(-1)[1];
}
```

**Hue stops are a circle.** `0.97 → 0.04` means "carry on through red", not
"travel backwards through green". Before interpolating, shift each stop by ±1 so
no step is longer than half a lap.

### plan.sections[i] — the bed

```json
{ "i": 6, "preset": "background/green", "stepSec": 16,
  "brightStops": [[0, 0.45], [0.6, 0.75], [1, 1.0]],
  "hueStops":    [[0, 0.301], [0.5, 0.481], [0.8, 0.631], [1, 0.741]],
  "sat": 1.25 }
```

`preset` names a file under `../../presets`. It is the controllers' own format
and runs as-is. The rest bends it across the section: `brightStops` scales
brightness, `hueStops` (or a flat `hue`) offsets hue, `satStops` / `sat`
multiply saturation, `speedStops` / `speed` change how fast the preset runs.
`stepSec` is how long one pass of the preset takes.

> **Saturation is not linear.** The renderer applies `sat⁴`, so a preset written
> at 0.8 shows 0.41 of the chroma. `sat` here is a *multiplier*: `1.25` restores
> a 0.8 preset to full. Most "it looks like mud" is this and nothing else.

### plan.elements — motifs

Keyed by id. Every element has an `effect` and a list of moments taken from the
audio; the rest are that effect's own parameters.

| `effect` | what it is | its moments |
|---|---|---|
| `halo` | one band on `rad` whose radius tracks the melody-to-bass interval | `notes` + `bass`, read continuously |
| `figure` | a ring expanding outward, one per bass note | `notes`: `[ms, lenMs, rank]` |
| `quarter` | a quarter of the picture lighting on a hit | `hits`: `[ms, which, of]` |
| `pipering` | a run along a segment | `segs`: `[startMs, endMs, …]` |
| `spoke` | a tick stepping round the installation | `times`: `[ms, …]` |
| `bloom` | a swell on the bar grid — **follows nothing**, `barSec × bars` from 0:00 | none |

A halo is **not** a burst per note. It is one continuous band; its radius glides
and is only ever one value at a time. Costing it per note overstates it several
times over — see `../budget/README.md`.

An element can be copied per section when it needs its own colour. `halo4`,
`halo5`, `halo8`, `glow6` are one idea in different clothes.

### plan.cues[] — one-shots

```json
{ "ms": 352642, "label": "Timbs", "effect": "rain",
  "durMs": 2000, "amount": 0.9, "band": 0.16, "wipe": 0.55 }
```

Effects in use: `cross`, `dip`, `rain`, `reset`, `shiver`, `stamp`, `streak`,
`top`.

**A cue's `ms` must equal a point of interest's `ms` exactly.** The point is
what carries its staging row; a cue with no point at that millisecond escapes
staging entirely and plays at full strength, which no level or mute can touch.
When two points share a moment, the cue belongs to the one whose label matches
the cue's.

### plan.staging — how loud, section by section

```json
{ "settleLoops": 3, "spotlight": 100, "duck": 0.55,
  "levels": { "element:halo5": [0,0,0,0,0,0,90,0,…], "poi:Timbs": [...] },
  "debut":  { "poi:Stamps": 7, "element:halo5": -1 } }
```

`levels` is keyed `"<kind>:<id>"` — `sec:`, `element:`, `stream:`, `poi:` — with
one number per section, 0–100. **0 means off: the layer must not run at all.**

`debut[row] = i` means that row enters in section *i*. For `settleLoops` loops
(a loop is 16 s) it plays at `spotlight` and eases down to its own level, and
every other row is multiplied by `duck` and eases back up. Two rules that are
easy to get wrong:

- a row whose level is 0 gets **no** debut — the spotlight must not override an
  off switch;
- the duck starts when the debuting row **first has a moment in that section**,
  not at the section line. A row whose first point is 90 s in should not be
  pushing everything aside while it is silent.

### Putting it together

To render element `id` at time `t`:

```
i    = the section containing t
u    = (t - boundaries[i]) / (boundaries[i+1] - boundaries[i])
g    = levels["element:" + id][i] / 100          // 0 -> draw nothing
g   *= the debut or duck factor, if any
spec = plan.elements[id], with amount scaled by g
       and any …Stops read at u
```

The same for `sec:`, `stream:` and `poi:` rows. A `growStops` on a spec scales
`g` across the section as well, which is how a voice can start as a hint and end
up carrying the place.

## Before you trust a production

Run `../budget/` over it. The controllers cap effects, nesting depth and
function nodes per ring, and the limits are real — the check refuses a send
rather than letting a ring reboot mid-song.
