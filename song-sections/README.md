# Section Splitter

A local tool for directing KivSee LED rings against a song: split the track into
sections, mark the moments inside them, say what the rings should do, and watch
it against the music before anything is sent anywhere.

It holds **two separate things**, and the boundary matters:

| | what it is | where |
|---|---|---|
| **1. The tool** | the platform. Knows nothing about any particular song. | everything here **except** `projects/` |
| **2. A song** | one song's whole direction — sections, points, elements, staging, cues. | one JSON file in `projects/` |

A second song is a second file in `projects/`, and nothing else changes. A fix
to the tool reaches every song at once.

- **[docs/EDITING.md](docs/EDITING.md)** — directing a song, stage by stage.
- **[projects/FORMAT.md](projects/FORMAT.md)** — the song file, for reading a
  production with any tool.
- **[budget/README.md](budget/README.md)** — does this song fit on the rings?

## Getting it

It lives inside the `led-rings` repo, so you already have it:

```sh
git fetch origin && git switch Siso
cd song-sections
```

The presets come from `../presets` in this same repo — nothing to configure.

## What you need

| | for what | |
|---|---|---|
| Python 3.12 | the server | stdlib only |
| `pip install -r requirements.txt` | the analysis: beat grid, structure, drum channels | numpy, librosa, scipy, soundfile |
| `demucs`, `torch` | stem separation only | large, optional |
| ffmpeg on PATH | exporting video | optional |
| Node 22+ | the budget scripts in `budget/` | optional |

A song whose analysis is already cached opens without any of the analysis
packages — the cache carries it. You need them to bring in a **new** song.

## Running it

```sh
python server.py --port 4411
```

then open <http://localhost:4411>. Nothing is sent to the rings; the preview is
the browser's own, running a port of the controllers' renderer.

## The interface in one minute

**PLAY MODE / EDIT MODE**, at the right end of the toolbar, is the one switch
that decides whether a click changes the song or only listens. It opens in PLAY.

| | EDIT | PLAY |
|---|---|---|
| click the wave | drops a point of interest | moves the playhead |
| section edges | drag them | fixed |
| points | drag them | selected only |

**The tabs** are the four things a song is made of — **Sections** (the bed each
part runs), **Points of interest** (named moments), **Streams** (drum channels
off the audio), **Elements** (motifs that follow the music) — and **Staging**,
the grid that says how loud each of them is in each section.

**`rings NN%`** next to the mode button is how much of the controllers' room the
production uses. Green under 80%, amber over, red past the limit.

**RINGS / BRIGHT**, at the far right, is how the preview answers brightness.
**RINGS** squares it, the way the LEDs do: a bed at 30% comes out near 9%, while
a layer at 85% only falls to 72%, so dim beds lose far more than the layers over
them. **BRIGHT** passes it straight through, as this renderer and led-rings' own
UI draw it. It is only a way of looking - the song is identical either way - but
RINGS is the honest one to balance a song against.

## Two things that are easy to get wrong

**Saturation is not linear.** The renderer applies `sat⁴`, so a preset written
at 0.8 shows 0.41 of the chroma you expect. A section's `sat` is a *multiplier*:
`1.25` restores a 0.8 preset to full. Almost every "it looks like mud" is this.

**Hue is a circle.** A journey written `0.97 → 0.04` used to travel backwards
through blue and green. Write it `0.97 → 1.04`; `hueWalk()` also straightens it,
but the honest spelling is clearer.

## The rest of the folder

| | |
|---|---|
| `server.py` | the backend: serves `www/`, runs the analysis, stores projects |
| `www/` | the whole interface — `app.js` is the tool, `ring/render.js` is a port of the controllers' own renderer |
| `analyze_*.py`, `refine_marks.py` | beat, structure, channel and stem analysis |
| `import_led_rings.py` | brings a finished piece from this repo's `src/songs` in as a project |
| `budget/` | does this song fit on the controllers? |
| `LOOPS.md`, `WIPE-PROPOSAL.md` | notes worth keeping |

`cache/`, `videos/` and the audio are not kept in git — derived, heavy, and not
ours to redistribute.
