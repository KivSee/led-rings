# Directing a song, in order

Six stages. Each one leaves something the next one needs, so they are worth
doing in this order — but nothing is locked: you can go back and re-split a
song after you have directed half of it.

The one thing to know before starting: **the PLAY / EDIT button** at the right
end of the toolbar decides whether a click changes the song or only listens. It
opens in PLAY. Everything below that edits anything needs EDIT.

---

## 1. Bring the song in

Project menu → **New from audio**, and pick a file from disk.

The server runs the analysis scripts in the background: the beat grid
(`analyze_structure.py`), the drum channels (`analyze_channels.py`), the stems
if you want them (`analyze_stems.py`). The first pass takes a few minutes on a
long track; the results are cached, so opening it again is instant.

What you get: a tempo, a beat grid, and a first guess at where the parts change.

**Check the grid before anything else.** If `bar 1 · beat 1` does not land where
the music says it should, fix `bar starts at beat` in the toolbar now. Every
snap in the whole session hangs off it.

## 2. Split it into sections

A section is a part of the song with one identity — an intro, a build, a
breakdown. In Lalitha there are sixteen.

- `S` splits at the playhead, `M` merges with the next one.
- Drag a boundary in the section bar; `[` and `]` nudge the selected edge.
- `snap: bar` keeps edges musical. Hold `Alt` to place one off the grid.
- Name each one in the **Sections** tab. The names are what you will be talking
  about for the rest of the song.

**Do not over-split.** A section earns its line when something it does cannot be
said as a change inside its neighbour.

## 3. Mark the moments

The **Points of interest** are the named instants: a vocal entry, a drum
re-entry, the top of a loop. They are what one-shots hang on.

- In EDIT, click the wave to drop one at the playhead, or press `P`.
- Name them in the **Points of interest** tab. **Reuse names** — every `Vocal 1`
  in the song is one row in the staging table, so naming them consistently is
  what lets you turn the whole family up or down later.
- Some arrive automatically from the analysis, marked `auto`, with a confidence
  score. Keep the good ones, delete the rest.

## 4. Say what each section does

In the **Sections** tab, give each one a **preset** — a ready-made look from the
`presets/` library. That is the bed: what the rings do when nothing else is
happening.

Then bend it across the section with the stops: `brightStops` to make it grow or
fade, `hueStops` to move its colour, `sat` to deepen it, `speedStops` to change
its pace. A stop list is `[[0, …], [1, …]]` — position across the section, then
value.

> If a section looks washed out, it is almost always saturation: the renderer
> applies `sat⁴`, so a preset written at 0.8 shows 0.41 of its chroma. `sat` is a
> multiplier — `1.25` brings that preset back to full.

## 5. Add the voices on top

Three kinds, each in its own tab:

**Elements** are motifs that follow the music — a `halo` that tracks the melody
against the bass, a `figure` on the bass notes, a `bloom` on the bar grid. One
element is one idea; when a section needs it in a different colour, copy it
(`halo4`, `halo5`, `halo8` are the same halo in different clothes) rather than
changing the original everywhere.

**Streams** are drum channels straight off the audio — kick, perc, hats.

**Cues** are one-shots at a point of interest: a wipe, a flash, a wave crossing
the picture. **A cue must sit on a point at exactly the same millisecond.** One
that does not escapes the staging table and plays at full strength wherever it
lands.

## 6. Stage it

The **Staging** tab is one grid: every row — section, element, stream, point
family — against every section, 0 to 100. This is where the song gets its shape.

- **0 means off.** Not quiet: off.
- `M` mutes a row, `S` solos it. Both work from any tab.
- A row's **debut** marks the section it enters in: for a few loops it plays at
  full and everything else steps back, so an entrance reads as an entrance.

Work in solo. Turn one row on, listen to it alone against the music, then bring
it back into the picture. Almost every "I cannot see the forest for the trees"
is three rows doing the same job at once.

---

## Checking your work

**Watch it against the music.** Press play and look. The preview is the same
renderer the controllers run, so what you see is close to what you will get.

**Watch the budget.** `rings NN%` next to the mode button is how much of the
controllers' room the production uses. Green under 80%, amber over, red past the
limit. It updates as you edit. If it turns red the song will be refused on the
way to the rings, not quietly truncated.

**Balance against RINGS, not BRIGHT.** The button at the far right of the
toolbar decides whether the preview squares brightness the way the LEDs do. On
**RINGS** a bed at 30% shows near 9% and a layer at 85% shows 72%, so the gap
between a bed and the layers over it opens much wider than it looks on
**BRIGHT**. Balance on RINGS, or a mix that reads well here comes out as bright
layers over a bed that has gone black.

**Save.** Nothing is written until you do; `unsaved changes` in the header is
your reminder.
