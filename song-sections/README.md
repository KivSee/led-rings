# Section Splitter

A local tool for directing KivSee LED rings against a song: split the track into
sections, mark the moments inside them, say what the rings should do, and watch
it against the music before anything is sent anywhere.

It holds **two separate things**, and the boundary matters:

| | what it is | where |
|---|---|---|
| **1. The tool** | the platform. Knows nothing about any particular song. | everything in this folder **except** `projects/` |
| **2. A song** | one song's complete direction — sections, points, elements, staging, cues. | one JSON file in `projects/` |

So a second song is a second file in `projects/`, and nothing else changes. A
fix to the tool reaches every song at once.

## Running it

    python server.py --port 4411

then open <http://localhost:4411>. Nothing is sent to the rings; the preview is
the browser's own.

## Using it

**Load a song.** Project menu → pick an audio file from disk. The beat grid and
a first guess at the sections come from the analysis scripts.

**PLAY MODE / EDIT MODE** — the button at the right end of the toolbar. This is
the one switch that decides whether a click changes the song or only listens.

| | EDIT | PLAY |
|---|---|---|
| click the wave | drops a point of interest | moves the playhead |
| section edges | drag them | fixed |
| points | drag them | selected only |

It opens in PLAY, so nothing is edited by accident.

**The four tabs** are the four things a song is made of:

- **Sections** — the named parts, and the preset each one runs. The preset is
  the bed: a ready-made look from `../led-rings/presets`. `brightStops`,
  `hueStops`, `satStops` and `speedStops` bend it across the section.
- **Points of interest** — named moments (`Loop`, `Vocal 1`, `Timbs`, …). A
  **cue** fires a one-shot at a point; a point with no cue does nothing, and a
  cue with no point bypasses the staging table entirely, so keep them paired.
- **Streams** — a drum channel read straight from the audio.
- **Elements** — a motif that follows the music: a `halo` that tracks the
  melody-to-bass interval, a `figure` on the bass notes, a `bloom` on the bar
  grid. One element can be copied per section when it needs its own colour
  (`halo4`, `halo5`, `halo8` … are copies of one idea).
- **Staging** — one level per row per section, 0–100, plus mute and solo. **0
  means off.** A row's *debut* gives it the floor for a few loops and makes
  everything else step back.

**`rings NN%`** next to the mode button is how much of the controllers' room the
production uses. Green under 80%, amber over, red past the limit. Hover it for
the full account. See `budget/README.md` for what it counts and the slow check
behind it.

## Two things that are easy to get wrong

**Saturation is not linear.** The renderer applies `sat⁴`, so a preset written
at 0.8 shows 0.41 of the chroma you expect. A section's `sat` is a *multiplier*:
`1.25` restores a 0.8 preset to full. Almost every "it looks like mud" is this.

**Hue is a circle.** A journey written `0.97 → 0.04` used to travel backwards
through blue and green. Write it `0.97 → 1.04` instead; `hueWalk()` also
straightens it, but the honest spelling is clearer.

## The rest of the folder

| | |
|---|---|
| `server.py` | the backend: serves `www/`, runs the analysis, stores projects |
| `www/` | the whole interface — `app.js` is the tool, `ring/render.js` is a port of the controllers' own renderer |
| `analyze_*.py`, `refine_marks.py` | beat, structure, channel and stem analysis |
| `import_led_rings.py` | brings a finished piece from the `led-rings` repo in as a project |
| `budget/` | does this song fit on the controllers? |
| `LOOPS.md`, `WIPE-PROPOSAL.md` | notes worth keeping |

`cache/`, `videos/` and the audio are not kept here — they are derived or heavy.
