# agentic/: tools and notes for agents working on music and light shows

Read this page before you design or change a song's light show. It answers two questions: what do I know
about this song's music, and how do I find out? If you build a new tool, add it here (section 3).

## 1. What is here

| tool / folder | what it answers | how to call it |
|---|---|---|
| [music_analysis/](music_analysis/README.md) (tool: `songcues`) | the song's sections (parts like `drop_2`, phrases like `drop_2.3`, both where the music changes), beats and bars, kick / snare / hat hits, energy per bar; and how to extract all that for a song that isn't here yet | `songcues <question> SONG [RANGE] [--json]` |
| [beat_sync/](beat_sync/README.md) (notes) | how to put light on the beat: `cycle` / `cycleBeats`, pulse recipes from shemesh.ts, single hits, rings in or out of step, the traps on real LEDs | read it before writing beat or notes layers |

Songs analyzed so far: `who`, `shemesh`, `inequal`. The names are the same as in
`src/songs/`, and so are the beat numbers. **Your song isn't here?** Extract its music in one command:
[music_analysis/README.md, "Add a song"](music_analysis/README.md#add-a-song-extract-its-music).

How the rings draw (layers, layout, effect limits) is in [../docs/](../docs/), and the workflow is in [../CLAUDE.md](../CLAUDE.md).

## 2. Using the tools: a worked example

Run these once per shell, from the repo root:

```sh
pip install "songcues[mcp] @ git+ssh://git@github.com/KivSee/songcues"   # private to KivSee; once per machine
export SONGCUES_PATH=$PWD/agentic/music_analysis/songs
```

Suppose the task is "make the second drop of who hit harder on the kicks". Then:

```sh
songcues describe who                           # 1. the whole song on one page: tempo, parts, whether bar 1 checks out
songcues sections who                           # 2. the parts with ms, beats and bars: drop_2 is beats 136-200
songcues onsets who kick drop_2 --min 0.5       # 3. the strong kicks in it, with the beat each falls on
songcues window who drop_2 --step beat          # 4. or everything there, one row per beat
```

Then put the light on those beats: [beat_sync/](beat_sync/README.md).

`songcues guide` explains how to read all of it. Everything also works as JSON (`--json`) and as MCP tools
(`songcues-mcp`).

## 3. Adding your own tool

You may add tools here: a script, a CLI, an MCP server or a notes file. Each one must follow these rules, so
every other agent can use it without reading its code.

1. **Its own folder** `agentic/<tool>/` with a `README.md`. The README says what the tool answers, how to install
   it, the exact commands, and one worked example like the one in section 2.
2. **A row in the table in section 1**, added in the same commit as the tool. A tool with no row in that table
   doesn't exist for other agents.
3. **The same call signature as songcues**, so every tool is called the same way:

   ```
   <tool> <question> SONG [RANGE] [options] [--json]
   ```

   - `SONG` is a song name, the same as in `src/songs/` (`who`, `shemesh`).
   - `RANGE` is optional. Leave it out for **the whole song**, or give one time window:
     - a section name: `drop_2`, `drop_2.3`;
     - bars: `bars 9-16` (inclusive);
     - beats: `beats 280-392` (end excluded; beat 0 = bar 1, beat 1, the count used in `CLAUDE.md`);
     - seconds: `30-45` or `1:00-1:30`.

     Never invent another way to name a window. In Python, `songcues.query.span(bundle, RANGE)` turns any of
     these into `(start_ms, end_ms)`, so use it instead of writing your own parser.
   - **Output:** readable text by default; with `--json`, machine-readable JSON. Each time is given in ms and as
     a beat (`start_ms`, `start_beat`).
4. **Load songs through songcues.** Use `songcues.bundle.load(SONG)` in Python, or `songcues ... --json` from any
   other language. Never read audio or analysis files yourself. Then every song songcues knows works in your tool
   for free.
5. **One grid per song: the one in its song file.** Every beat and time comes from the grid in
   `src/songs/<song>.json` / `.ts`, the grid agreed with the user, on the audio the Pi plays
   (`ui/public/<song>.wav`). Never use a grid songcues tracked itself, another model's beats, or a bundle made
   from another copy of the audio. A song with no agreed grid yet: ask the user for one first.
6. **Notes count too.** Knowledge about music visualization that isn't a tool goes here as a folder with a
   README and a row in the table, for example which effect suits a buildup, or palette rules per part.
