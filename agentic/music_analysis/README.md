# Music analysis for agents

Each folder under `songs/` holds one song's analysis as a songcues bundle (`<song>/bundle.json`):
- the beat grid (beat 0 = bar 1, beat 1, the same count as the song's `.ts`);
- the parts (`intro`, `drop`, `drop_2` …) and the phrases inside them (`drop_2.1` …), cut where the music changes;
- kick, snare and hat hits, each its own lane;
- energy per bar.

Ask questions about it with [songcues](https://github.com/KivSee/songcues) (private to KivSee). Install it once:

```sh
pip install "songcues[mcp] @ git+ssh://git@github.com/KivSee/songcues"
export SONGCUES_PATH=$PWD/agentic/music_analysis/songs   # from the repo root

songcues describe who                            # the song on one page
songcues sections inequal --level both           # parts and phrases, with beats and bars
songcues at shemesh "beat 120"                   # what is happening at a time
songcues onsets who kick drop_2 --min 0.5        # one lane: kick, snare or hat, with the beat each hit falls on
songcues window who drop_2 --step beat           # one row per beat: hits, energy
songcues guide                                   # how to read all of it
```

Without `SONGCUES_PATH`, give the folder: `songcues describe agentic/music_analysis/songs/inequal`.
Add `--json` for machine-readable output.

## Songs here

All times are in ms on the audio the Pi plays (the same clock as `src/songs/*` and `ui/public/<song>.wav`), and
beat numbers are the song file's own.

| song | audio | grid |
|---|---|---|
| `who` | `ui/public/who.wav` | `src/songs/who.json`: 146 BPM, beat 0 at 1726 ms |
| `shemesh` | `ui/public/shemesh.wav` | `src/songs/shemesh.json`: its `beatTimestampsMs` |
| `inequal` | `ui/public/inequal.wav` | `src/songs/inequal.json`: 100 BPM, beat 0 at 0 ms |

Each was analyzed with "Add a song" below. songcues' bar-1 check agrees with all three grids. The parts, phrases,
hits and energy are automatic.

## Add a song (extract its music)

The rule: **analyze the audio the rings play to, on the grid the song file uses**. Then every time is on the Pi's
clock and every beat number is the one in the `.ts`, so `start_beat` can go straight into `beats(a, b, …)`.

1. **Find the song's grid.** It is in one of two places:
   - `src/songs/<name>.json` (made by the Timeline editor): `song.beatTimestampsMs`, or else `song.bpm` and
     `song.startOffsetMs`. Pass the file: `--grid src/songs/<name>.json`.
   - only in the `.ts`: `new Animation("<name>", BPM, lengthSeconds, OFFSET_MS[, beatTimestampsMs])`. Pass the
     numbers: `--bpm BPM --beat0-ms OFFSET_MS`.
2. **Analyze** the song's audio (`ui/public/<name>.wav`, gitignored; ask for it if it's missing) into this folder:

   ```sh
   songcues analyze ui/public/who.wav --bpm 146 --beat0-ms 1726 --id who --out agentic/music_analysis/songs/who
   songcues analyze ui/public/shemesh.wav --grid src/songs/shemesh.json --id shemesh --out agentic/music_analysis/songs/shemesh
   ```

   It takes under a minute. The sections need MSAF in its own Python: run `songcues setup-msaf` once per
   machine (it needs [uv](https://docs.astral.sh/uv/)). Without it the bundle has the grid, hits and energy but
   **no sections**, and `songcues describe` says so; don't commit a bundle like that. Always pass the song's grid (`--grid` or
   `--bpm`/`--beat0-ms`): without one, songcues tracks its own beats, and that is a second grid. **Never do that
   here.** A song with no agreed grid yet: ask the user for one first.
3. **Check bar 1.** The bundle's `grid_check` (and `songcues describe`) says whether the bass at the drops agrees
   with the song file's bar 1. If it disagrees or says **ASK**, **tell the user**; never change the grid yourself,
   and never run `songcues fix-grid --apply` here. A grid change is the user's decision, made in the song file.
4. **Commit the bundle** with a row in the table above, in the same commit.

## How far to trust it

- **The grid** (beats, bar 1) comes from the song file, so trust it. `songcues describe` warns when the
  bass at the drops says bar 1 is somewhere else.
- **Sections start where the music changes, never by counting bars.** Parts start where 3 of MSAF's 4 boundary
  algorithms agree and where the bass comes back into a drop; phrases start at each change MSAF's OLDA hears inside
  a part, so they have no set length. Every cut is on a bar line. Against hand-drawn boundaries on 9 songs, 73% of
  part starts are within 3 s of a hand boundary (songcues' `docs/quality.md`).
- **The cuts are better than the names.** On inequal the parts start at beats 48, 152, 216, 280, 392 and 440:
  the hand map in `CLAUDE.md` has B1, the starry middle, Chase, the finale and its drop exactly there, and Drift
  2.7 beats earlier (149.33). It misses Rebuild (96), and it names 440 onward `outro` where the hand map has the
  finale drop at 440-472. `part_<n>` means no
  rule was sure of the name.
- **Hand-made section maps win:** where one exists (CLAUDE.md, a lab section's marks, a song's own comments), use
  it, and use songcues for the rest.
- **Kick hits are reliable.** Snare and hat hits are weaker: filter them with `--min 0.5`, and listen before you put
  a flash on every one.
