# Songs

One file per song. It is the whole direction — sections and their presets,
points of interest, streams, elements, the staging table, and the cues — so a
song can be copied, diffed and argued with on its own.

It does **not** hold the audio or any analysis cache: those live outside and are
rebuilt from the audio file the project points at.

**[FORMAT.md](FORMAT.md)** is the contract: every field, how to read the stop
lists and the staging table, and the two rules that are easy to get wrong. A
renderer or an exporter written in anything can take a song from here and know
exactly what it was asked to do.

| | |
|---|---|
| `Lalitha.json` | the one that is actually directed — see `Lalitha.md` |
| `Lalitha V1.json` | an earlier state, kept for comparison |
| `Shemesh.json` | imported from the `led-rings` repo by `import_led_rings.py` |
| the rest | first passes, not directed |
