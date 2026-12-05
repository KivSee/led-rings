# Proposal: add **wipe** to the recipe catalogue

**The ask is not a firmware change.** The wipe already runs on the rings today, with the effect
types and float functions that exist now. What is missing is a *name* for it: it is not in
`docs/background-layer.md` or `docs/transition-layer.md`, so nobody reaches for it, and every
use would rediscover the trick. This asks for it to be added to the catalogue as a recipe, with
a builder helper.

## What the wipe is

A front crosses the segment once, and **what it has passed stays dimmer than it was**. Not a band
of light travelling along — a boundary, with a before and an after. It reveals or buries a section
rather than decorating it.

It comes from the Section Splitter, where it is the part of the `rain` cue that does the work:

```js
if (c.y < front - w) q.val *= 1 - wipe;   // washed already
```

In words: the rain is not the drips, it is that the window is cleaner behind the water than in
front of it. Every other transition in the catalogue is uniform in space (`fade`, `steps`) or
switches whole rings (`rings`, `build`). None of them has a moving edge *within* a ring.

## Why it looks impossible, and is not

The rings have no memory: every frame is recomputed from the functions, so "stays dim after the
front passed" sounds like state. And the obvious tools cannot do it —
`position_brightness` evaluates its function at `relPos` and so cannot change with time,
`timed_brightness` evaluates at `t` and so is the same on every pixel
(`ui/src/player/render.ts:133,137`).

The snake is the one effect that mixes the two: `head` and `tail_length` are functions of time,
and the brightness is a function of where the pixel falls in the window. So:

> **A non-cyclic snake whose tail grows at the same rate as its head always covers `[0, head]`.**

`snakeIndex` computes `tail = head - tailLength`; with both `linear(0, 1)` the tail stays pinned
at 0 while the head advances. The covered region is the whole of what the front has passed, and
`mult_factor_decrease` dims it.

## The recipe

```json
{ "effect_config": { "start_time": 0, "end_time": 4000, "segments": "all" },
  "snake_brightness": {
    "head":        { "linear": { "start": 0, "end": 1 } },
    "tail_length": { "linear": { "start": 0, "end": 1 } },
    "cyclic": false,
    "mult_factor_decrease": { "const_value": { "value": 0.45 } } } }
```

**One effect. Function nesting depth 1**, against a `MAX_FUNCTION_DEPTH` of 20
(`src/services/sequence.ts:13`) and a song budget of 10 (`src/songs/children.ts:781`).

Verified by running it through `ui/src/player/render.ts` itself, on the real `segments.json`:

| through the section | pixels at 0.45 | pixels at 1.0 |
|---|---|---|
| 13% | 18 | 126 |
| 25% | 36 | 108 |
| 50% | 72 | 72 |
| 75% | 108 | 36 |
| 98% | 140 | 4 |

The dimmed count tracks the front exactly, on all 144 pixels.

The same recipe was run unchanged on every ordered segment, sampled at the half-way point:

| segment | passed | untouched | |
|---|---|---|---|
| `all` | 72 | 72 | the strip |
| `rad` | 72 | 72 | wipes inward or outward through the depth of the installation |
| `ind` | 72 | 72 | small ring by small ring |
| `centric` | 84 | 60 | round every small ring at once |
| `updown` | 84 | 60 | by direction in space |
| `arc` | 84 | 60 | mirrored about the line to the d1 center |

The three that reach 84 rather than 72 are not a fault in the recipe: `centric` and `updown` stop at
11/12 and `arc` at 6/7, so a head of 0.5 has already passed more than half of them. A builder should
scale the head by `maxRelPos(segment)` — the helper is already in `shared/layouts.ts:57` — so that
"half way" means half way on every segment.

`light` mode was checked too: with `mult_factor_increase` the front reveals instead of dimming,
36 / 72 / 108 pixels at full brightness at a quarter, half and three quarters.

## What it should take

| Parameter | Meaning |
|---|---|
| `amount` | 0-1, how far the passed part is dimmed. 0.55 (leaving 0.45) reads clearly; 1.0 is a hard erase. |
| `segment` | Any ordered segment. `all` sweeps the strip, `rad` wipes inward or outward, `updown` wipes by direction in space, `centric` wipes round each small ring. This is where it earns its keep — one recipe, a different gesture per segment. |
| `bars` | How long the front takes to cross. |
| `direction` | `head` = `linear(1, 0)` with the tail mirrored wipes the other way. |
| `front` | Optional: a second snake with a short tail and `mult_factor_increase`, so the edge itself is lit. Still depth 1, two effects. |
| `mode` | `dark` dims what it passed (above); `light` would use `mult_factor_increase`, so the front *reveals* at full brightness instead — the same shape used as a build-in. |

## Scope: what is not being asked for

The rain cue's other half is **not** achievable and is not part of this. Its front sits at a
different height in every column, with a per-column speed and a ragged edge. A snake has one
`head` per ring per moment, so a per-pixel front cannot be expressed. If that is ever wanted it
is a firmware question (a per-pixel offset on the snake head), and a separate conversation.

The wipe alone is free, and it is the part that carries the meaning.

## Suggested home

- A row in the transition table in `docs/transition-layer.md` — it belongs beside `fade` and
  `steps`, as the transition that has an edge.
- A row in the recipe table in `docs/background-layer.md` if the `light` mode is taken too,
  since a slow reveal is a background feel.
- A builder in the layer compiler next to the other transition markers, taking the parameters
  above, so a song says `wipe` rather than restating the growing-tail trick.
