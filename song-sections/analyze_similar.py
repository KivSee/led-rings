#!/usr/bin/env python3
"""Find the other places in a song that sound like the points the user marked.

Every marked POI with the same label becomes one template (a short mel-spectrogram
patch around the marker). The templates of a label are matched against the whole
song with normalized cross-correlation; peaks that score high enough and do not sit
on an existing marker are returned as suggestions.

  python analyze_similar.py <audio> --marks marks.json -o out.json

marks.json: {"marks": [{"label": "Vocal 1", "ms": 256230}, ...],
             "pre": 0.25, "post": 0.9}
"""
import argparse
import base64
import json
import sys

import numpy as np
import librosa

SR = 22050
HOP = 256
N_MELS = 64


def log_mel(y):
    m = librosa.feature.melspectrogram(y=y, sr=SR, n_fft=1024, hop_length=HOP, n_mels=N_MELS, fmin=60, fmax=10000)
    return librosa.power_to_db(m, ref=np.max).astype(np.float32)


def norm_patch(p):
    p = p - p.mean()
    n = np.linalg.norm(p)
    return p / n if n > 1e-6 else p


def match(S, patch):
    """Normalized correlation of `patch` against every frame offset of S."""
    w = patch.shape[1]
    if w < 2 or S.shape[1] <= w:
        return np.zeros(0, dtype=np.float32)
    pv = norm_patch(patch).ravel()
    # sliding windows without copying the whole song
    frames = np.lib.stride_tricks.sliding_window_view(S, w, axis=1)      # (mel, T-w+1, w)
    frames = np.moveaxis(frames, 1, 0)                                   # (T-w+1, mel, w)
    flat = frames.reshape(frames.shape[0], -1)
    flat = flat - flat.mean(axis=1, keepdims=True)
    norms = np.linalg.norm(flat, axis=1)
    norms[norms < 1e-6] = 1e-6
    return (flat @ pv) / norms


def peaks(score, min_gap_frames, floor):
    out = []
    order = np.argsort(score)[::-1]
    taken = []
    for i in order:
        if score[i] < floor:
            break
        if any(abs(i - t) < min_gap_frames for t in taken):
            continue
        taken.append(i)
        out.append((int(i), float(score[i])))
        if len(out) > 400:
            break
    return sorted(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("--marks", required=True, help="json file with the marked points")
    ap.add_argument("-o", "--out", required=True)
    args = ap.parse_args()

    cfg = json.loads(open(args.marks, encoding="utf-8").read())
    marks = cfg.get("marks") or []
    pre = float(cfg.get("pre", 0.25))
    post = float(cfg.get("post", 0.9))
    # how close a suggestion may come to a marker of the same label, and how sure it must be
    gap = float(cfg.get("minGapSec", 1.2))
    rel = float(cfg.get("threshold", 0.86))      # share of the weakest self-match a peak must reach

    print(f"loading {args.audio}", flush=True)
    y, _ = librosa.load(args.audio, sr=SR, mono=True)
    dur = len(y) / SR
    print(f"{dur:.1f}s · building the mel spectrogram", flush=True)
    S = log_mel(y)
    fps = SR / HOP

    by_label = {}
    for m in marks:
        lab = (m.get("label") or "").strip()
        if lab:
            by_label.setdefault(lab, []).append(float(m["ms"]) / 1000.0)

    # score every label over the whole song first, so the labels can compete
    scored = {}
    for label, times in sorted(by_label.items()):
        w = int(round((pre + post) * fps))
        patches = []
        for t in times:
            a = int(round((t - pre) * fps))
            if a < 0 or a + w >= S.shape[1]:
                continue
            patches.append(S[:, a:a + w])
        if not patches:
            continue
        print(f"{label}: {len(patches)} example(s), window {(pre + post):.2f}s", flush=True)
        scored[label] = (times, np.max(np.stack([match(S, p) for p in patches]), axis=0))

    all_marks = [t for ts in by_label.values() for t in ts]
    results = []
    for label, (times, scores) in scored.items():
        # a peak belongs to the label that matches it best, so two labels that
        # sound alike (Vocal 1 / Vocal 2) do not both claim the same moment
        best_other = np.zeros_like(scores)
        for other, (_, sc) in scored.items():
            if other != label:
                best_other = np.maximum(best_other, sc[:len(scores)])

        selfs = [scores[int(round((t - pre) * fps))] for t in times
                 if 0 <= int(round((t - pre) * fps)) < len(scores)]
        bar = max(float(np.min(selfs)) * rel if selfs else 0.75, 0.55)

        # keep suggestions at least as far apart as the examples are
        spacing = min((b - a for a, b in zip(sorted(times), sorted(times)[1:])), default=gap)
        min_gap = max(gap, min(spacing * 0.5, 8.0))

        found = []
        for i, sc in peaks(scores, int(min_gap * fps), bar):
            t = i / fps + pre
            if sc < best_other[i]:          # another label owns this moment
                continue
            if any(abs(t - e) < min_gap for e in all_marks):
                continue
            found.append({"ms": int(round(t * 1000)), "score": round(sc, 4)})
        found.sort(key=lambda x: x["ms"])
        print(f"{label}: {len(found)} more place(s) above {bar:.3f}", flush=True)
        results.append({"label": label, "examples": [int(t * 1000) for t in times],
                        "bar": round(bar, 4), "found": found})

    out = {"durationMs": int(dur * 1000), "windowSec": pre + post, "labels": results}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(out, f)
    print(f"wrote {args.out}", flush=True)


if __name__ == "__main__":
    main()
