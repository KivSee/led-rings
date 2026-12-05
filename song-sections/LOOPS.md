# Lalitha — the instrumental loops

Measured, not guessed. Two independent passes over the four stems:
a **held-energy / attack map** on the 16 s loop folded into 128 sixteenths,
and a **timbre clustering** of every attack in a stem into voices.
Sixteenth numbers below are 0–15 within the bar, slot 0 = the downbeat,
grid phase 0.142 s, 120 BPM, bar = 2 s.

The stems cover 0:00–9:59.8 of an 11:00.8 song, so the last ~60 s is not
in any of this: 37 whole loops out of 42.

## The perc machine (drums stem, 8 voices)

| voice | centre | sixteenths | hits | lives in |
|---|---|---|---|---|
| low kick | 516 Hz | 0·4·8·12 even | 155 | **Start, Perc 1 only** |
| kick click | 1384 Hz | 0·8 strong, 4·12 weak | 570 | B → end |
| backbeat | 1586 Hz | 4·12 only | 460 | B → end |
| **offbeat perc** | 4025 Hz | **3·7·10** | 770 | every section |
| shaker-ish | 4715 Hz | 5 strong, 14 | 548 | Perc 1 → end |
| hats | 5374 Hz | 2·6 | 893 | every section |
| top tick | 5624 Hz | 1, 9, 13 | 372 | Perc 1 → end |

The four-on-the-floor kick is **only in the opening**. From B onward the
kick plays 1 and 3 while a separate backbeat voice takes 2 and 4.

The 4 kHz offbeat perc is the track's signature: 237 runs of **exactly 3**
hits, at sixteenths 3·7·10, in every single section.

## The music stem (8 voices)

| voice | centre | sixteenths | per loop | lives in |
|---|---|---|---|---|
| 3 | 684 Hz | 3·5·7·10 | 3.8 | Start, Perc 1, Lead in |
| 6 | 1776 Hz | 4·8·11·12 | 7.9 | Start, Perc 1 |
| 0 | 1371 Hz | 0·2·12·13 | 16.2 | B, Lead in |
| 2 | 1183 Hz | 3·5·7·10 | 18.5 | B, Lead in, Lead 2 |
| 1 | 1513 Hz | spread | 49.5 | Lead 2 → end (the sixteenth bed) |
| 5 | 2284 Hz | 0·7·8·15 | 15.1 | Back to Base, Back base |

**Voice 3 is the cleanest figure in the song**: 143 hits, and 28 of them
are runs of **exactly 4**. At 3.8 per loop it fires in one bar out of
eight — a once-a-loop four-hit fill, and it stops after Lead in.

## The pads — they open upward, band by band

Fill = share of the 128 slots carrying energy. A pad is near 1.00 with a
low spike ratio; a struck sound is low fill and spiky.

| section | lowmid | mid | high | air |
|---|---|---|---|---|
| Start | — | — | — | — |
| Perc 1 | 0.93 pad | 0.55 | 0.53 | 0.43 |
| B | **1.00 pad** | 0.51 | 0.41 | 0.63 |
| Lead in | **1.00 pad** | 0.68 | 0.41 | 0.47 |
| Lead 2 | **1.00 pad** | **1.00 pad** | **1.00 pad** | **1.00 pad** |
| Back to Base | 1.00 (lvl .48) | 1.00 (.34) | **0.99 (.63)** | 0.91 (.59) |
| Back base | 1.00 (.50) | 1.00 (.29) | 1.00 (.41) | 1.00 (.40) |

- **Start has no pad at all** — bass figure and kick, nothing else.
- The pad enters at **B**, in the low-mid only.
- At **Lead 2** it opens across every band: the full wash, 10 loops of it.
- **Back to Base / Back base** are the brightest the song gets (high .63).
- From M onward the low-mid pad starts decaying away.

## The bass figure — confirmed a second way

Gaps of **4, 3, 9 sixteenths**: three notes per bar, the third held three
times as long as the others. That matches what you described. It is the
same shape as the 4 kHz offbeat perc, so bass and perc are locked.

Caveat I have not resolved: my earlier pass put these at sixteenths 4·8·11
and this pass puts them at 3·7·10 — one sixteenth apart. The **gaps**
(4, 3, 9) agree in both, so the figure is certain; the absolute slot
numbering differs between the two analyses and one of them is off by one.

## The seven — not found

I searched for it properly this time, rather than tuning a detector until
something appeared. For each of 3 stems × 4 bands × cell lengths of 1, 2
and 4 bars, I counted the attacks per cell and looked at the distribution.

**Nowhere is 7 the most common count.** The modes are 1, 2, 3, 4, 8, 9,
10, 11, 12, 13 — never 7. The best any configuration manages is 25% of
cells holding seven, and in both of those cases the *mode* is 8 or 3.

Nor does any of the 16 timbre voices come in runs of seven: voice 3 runs
in fours (28 times), the perc runs in threes (237 times). Sevens appear
1–3 times each, which is noise.

So `cache/stabs.json` is still provisional and I would not build on it.
