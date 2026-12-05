#!/usr/bin/env python3
"""Tighten the points the user marked, and find every other place they happen.

Run against the stem the sound actually lives in (the vocals stem for a vocal,
the drums stem for a drum hit), so nothing else in the mix can muddy the match.

Three passes per label:
  1. snap   - each mark slides to the strongest version of itself nearby, so a
              mark dropped by ear lands on the sound instead of near it.
  2. learn  - the snapped marks become mel templates.
  3. sweep  - the templates run over the whole stem; peaks that clear the bar and
              do not sit on a mark already kept are new points.

  python refine_marks.py <stem> --marks marks.json -o out.json

marks.json: {"marks":[{"label":"Vocal 1","ms":256230}], "offsetMs":78,
             "pre":0.25,"post":0.9,"snapSec":0.6,"threshold":0.82}
`offsetMs` is how far the stem runs behind the song: every time in and out of
this script is song time, so the caller never deals with the stem's own clock.
"""
import argparse
import json

import numpy as np
import librosa

SR = 22050
HOP = 256
N_MELS = 64


def log_mel(y):
    m = librosa.feature.melspectrogram(y=y, sr=SR, n_fft=1024, hop_length=HOP,
                                       n_mels=N_MELS, fmin=60, fmax=10000)
    return librosa.power_to_db(m, ref=np.max).astype(np.float32)


def norm(p):
    p = p - p.mean()
    n = np.linalg.norm(p)
    return p / n if n > 1e-6 else p


def match(S, patch):
    """Normalized correlation of `patch` at every frame offset of S."""
    w = patch.shape[1]
    if w < 2 or S.shape[1] <= w:
        return np.zeros(0, dtype=np.float32)
    pv = norm(patch).ravel()
    frames = np.lib.stride_tricks.sliding_window_view(S, w, axis=1)
    frames = np.moveaxis(frames, 1, 0).reshape(S.shape[1] - w + 1, -1)
    frames = frames - frames.mean(axis=1, keepdims=True)
    n = np.linalg.norm(frames, axis=1)
    n[n < 1e-6] = 1e-6
    return (frames @ pv) / n


def peaks(score, min_gap, floor, cap=600):
    out, taken = [], []
    for i in np.argsort(score)[::-1]:
        if score[i] < floor:
            break
        if any(abs(i - t) < min_gap for t in taken):
            continue
        taken.append(i)
        out.append((int(i), float(score[i])))
        if len(out) >= cap:
            break
    return sorted(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("stem")
    ap.add_argument("--marks", required=True)
    ap.add_argument("-o", "--out", required=True)
    args = ap.parse_args()

    cfg = json.loads(open(args.marks, encoding="utf-8").read())
    marks = cfg.get("marks") or []
    offset = float(cfg.get("offsetMs", 0)) / 1000.0      # stem = song + offset
    pre = float(cfg.get("pre", 0.25))
    post = float(cfg.get("post", 0.9))
    snap_win = float(cfg.get("snapSec", 0.6))
    rel = float(cfg.get("threshold", 0.82))
    gap = float(cfg.get("minGapSec", 1.2))

    print(f"loading {args.stem}", flush=True)
    y, _ = librosa.load(args.stem, sr=SR, mono=True)
    S = log_mel(y)

    # A steady loop matches itself everywhere, so a template taken from it finds
    # nothing real. Cancelling the loop leaves only what a bar does NOT share with
    # its neighbours — which is where a fill or a one-off hit lives.
    loop = float(cfg.get("loopSec", 0) or 0)
    if loop > 0:
        P = int(round(loop * SR / HOP))
        stack = []
        for k in (-4, -3, -2, -1, 1, 2, 3, 4):
            stack.append(np.roll(S, k * P, axis=1))
        S = S - np.median(np.stack(stack), axis=0)
        print(f"loop cancelled at {loop:.3f}s ({P} frames)", flush=True)
    fps = SR / HOP
    dur_ms = int(len(y) / SR * 1000)
    w = int(round((pre + post) * fps))

    by_label = {}
    for m in marks:
        lab = (m.get("label") or "").strip()
        if lab:
            by_label.setdefault(lab, []).append(float(m["ms"]) / 1000.0 + offset)

    def patch_at(t):
        a = int(round((t - pre) * fps))
        if a < 0 or a + w >= S.shape[1]:
            return None
        return S[:, a:a + w]

    out_labels = []
    scored = {}

    for label, times in sorted(by_label.items()):
        # --- 1. snap: the average of the marks is the first idea of the sound,
        #        and every mark slides to where that idea fits best nearby
        seeds = [p for p in (patch_at(t) for t in sorted(times)) if p is not None]
        if not seeds:
            print(f"{label}: no usable example", flush=True)
            continue
        mean_patch = np.mean(np.stack(seeds), axis=0)
        sc_mean = match(S, mean_patch)
        snapped, moves = [], []
        for t in sorted(times):
            centre = int(round((t - pre) * fps))
            lo = max(0, centre - int(snap_win * fps))
            hi = min(len(sc_mean) - 1, centre + int(snap_win * fps))
            if hi <= lo:
                snapped.append(t)
                moves.append(0.0)
                continue
            best = lo + int(np.argmax(sc_mean[lo:hi + 1]))
            t2 = best / fps + pre
            snapped.append(t2)
            moves.append(t2 - t)
        print(f"{label}: snapped {len(snapped)} marks, "
              f"largest move {max(abs(m) for m in moves) * 1000:.0f} ms", flush=True)

        # --- 2. learn from where they actually are
        pats = [p for p in (patch_at(t) for t in snapped) if p is not None]
        scored[label] = (snapped, moves, np.max(np.stack([match(S, p) for p in pats]), axis=0))

    all_snapped = [t for (ts, _, _) in scored.values() for t in ts]

    for label, (snapped, moves, score) in scored.items():
        # a moment belongs to whichever label fits it best
        other = np.zeros_like(score)
        for lab2, (_, _, sc2) in scored.items():
            if lab2 != label:
                other = np.maximum(other, sc2[:len(score)])

        selfs = [score[int(round((t - pre) * fps))] for t in snapped
                 if 0 <= int(round((t - pre) * fps)) < len(score)]
        bar = max(float(np.min(selfs)) * rel if selfs else 0.75, 0.5)
        spacing = min((b - a for a, b in zip(snapped, snapped[1:])), default=gap)
        min_gap = max(gap, min(spacing * 0.5, 8.0))

        found = []
        for i, sc in peaks(score, int(min_gap * fps), bar):
            t = i / fps + pre
            if sc < other[i]:
                continue
            if any(abs(t - e) < min_gap for e in all_snapped):
                continue
            found.append({"ms": int(round((t - offset) * 1000)), "score": round(sc, 4)})
        found.sort(key=lambda x: x["ms"])
        print(f"{label}: {len(found)} more above {bar:.3f}", flush=True)

        out_labels.append({
            "label": label,
            "bar": round(bar, 4),
            "kept": [{"ms": int(round((t - offset) * 1000)), "movedMs": int(round(mv * 1000)),
                      "score": round(float(score[min(len(score) - 1, int(round((t - pre) * fps)))]), 4)}
                     for t, mv in zip(snapped, moves)],
            "found": found,
        })

    json.dump({"durationMs": dur_ms, "windowSec": pre + post, "offsetMs": int(offset * 1000),
               "labels": out_labels}, open(args.out, "w", encoding="utf-8"))
    print(f"wrote {args.out}", flush=True)


if __name__ == "__main__":
    main()
