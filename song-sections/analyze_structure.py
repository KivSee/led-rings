#!/usr/bin/env python3
"""Split a song into N non-overlapping sections and emit beats + structure JSON.

Usage:
  python analyze_structure.py <audio> [-n 20] [-o out.json]

Output JSON:
  {
    "file": "...", "durationMs": 123456, "estimatedBpm": 124.0,
    "beatTimestampsMs": [...],            # beat grid
    "downbeatTimestampsMs": [...],        # every 4th beat from the first beat
    "boundariesMs": [0, ..., durationMs], # n+1 boundaries -> n sections, contiguous
    "sections": [ {"index":0,"startMs":0,"endMs":1234,"label":"A","energy":0.42} ]
  }

Boundaries come from a Laplacian/spectral-clustering structure analysis (Mcfee &
Ellis style), then snapped to the nearest downbeat so section edges land musically.
"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np
import librosa
import scipy.cluster.hierarchy
import scipy.sparse.csgraph
from scipy import linalg
from scipy.ndimage import median_filter

HOP = 512


def beat_grid(y, sr):
    """Beat times (seconds) on a steady grid, plus BPM."""
    tempo, beats = librosa.beat.beat_track(y=y, sr=sr, hop_length=HOP, trim=False)
    bpm = float(np.atleast_1d(tempo)[0])
    times = librosa.frames_to_time(beats, sr=sr, hop_length=HOP)
    return bpm, times


def structure_boundaries(y, sr, beat_frames, k):
    """Laplacian segmentation -> k beat-synchronous segment boundaries."""
    # Beat-synchronous CQT + MFCC features
    cqt = np.abs(librosa.cqt(y=y, sr=sr, hop_length=HOP, bins_per_octave=12 * 3, n_bins=7 * 12 * 3))
    cqt = librosa.amplitude_to_db(cqt, ref=np.max)
    csync = librosa.util.sync(cqt, beat_frames, aggregate=np.median)

    mfcc = librosa.feature.mfcc(y=y, sr=sr, hop_length=HOP, n_mfcc=13)
    msync = librosa.util.sync(mfcc, beat_frames)

    n = csync.shape[1]
    if n < k * 2:
        return None

    # Recurrence (repetition) graph + local (sequence) graph
    R = librosa.segment.recurrence_matrix(csync, width=3, mode="affinity", sym=True)
    R = median_filter(R, size=(1, 7))

    path_distance = np.sum(np.diff(msync, axis=1) ** 2, axis=0)
    sigma = np.median(path_distance) or 1.0
    path_sim = np.exp(-path_distance / sigma)
    Rpath = np.diag(path_sim, 1) + np.diag(path_sim, -1)

    deg_path = np.sum(Rpath, axis=1)
    deg_rec = np.sum(R, axis=1)
    mu = deg_path.dot(deg_path + deg_rec) / np.sum((deg_path + deg_rec) ** 2)
    A = mu * R + (1 - mu) * Rpath

    # Normalized Laplacian eigenvectors
    L = scipy.sparse.csgraph.laplacian(A, normed=True)
    evals, evecs = linalg.eigh(L)
    evecs = median_filter(evecs, size=(9, 1))

    Cnorm = np.cumsum(evecs ** 2, axis=1) ** 0.5
    Cnorm[Cnorm == 0] = 1e-9
    kk = min(k, evecs.shape[1])
    X = evecs[:, :kk] / Cnorm[:, kk - 1:kk]

    seg_ids = scipy.cluster.hierarchy.fcluster(
        scipy.cluster.hierarchy.ward(X), kk, criterion="maxclust"
    )
    bound_beats = 1 + np.flatnonzero(seg_ids[:-1] != seg_ids[1:])
    bound_beats = librosa.util.fix_frames(bound_beats, x_min=0, x_max=n - 1)
    return bound_beats, seg_ids


def pick_n(candidates, n, n_beats):
    """Force exactly n sections: merge the shortest, or split the longest."""
    b = sorted(set(int(x) for x in candidates) | {0, n_beats - 1})
    while len(b) - 1 > n:  # too many sections -> drop the boundary with the shortest neighbour
        spans = [(b[i + 1] - b[i], i) for i in range(len(b) - 1)]
        _, i = min(spans)
        drop = i if 0 < i else i + 1
        if drop in (0, len(b) - 1):
            drop = 1
        b.pop(drop)
    while len(b) - 1 < n:  # too few -> split the longest section in half
        spans = [(b[i + 1] - b[i], i) for i in range(len(b) - 1)]
        _, i = max(spans)
        b.insert(i + 1, (b[i] + b[i + 1]) // 2)
        b = sorted(set(b))
    return b


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("-n", "--sections", type=int, default=20)
    ap.add_argument("-o", "--output", default=None)
    args = ap.parse_args()

    path = Path(args.audio)
    print(f"loading {path.name} ...", file=sys.stderr)
    y, sr = librosa.load(str(path), sr=22050, mono=True)
    dur = len(y) / sr

    print("beat tracking ...", file=sys.stderr)
    bpm, beat_times = beat_grid(y, sr)
    beat_frames = librosa.time_to_frames(beat_times, sr=sr, hop_length=HOP)
    print(f"  bpm={bpm:.2f} beats={len(beat_times)}", file=sys.stderr)

    print("structure analysis ...", file=sys.stderr)
    res = structure_boundaries(y, sr, beat_frames, args.sections)
    if res is None:
        bound_beats = np.linspace(0, len(beat_times) - 1, args.sections + 1).astype(int)
        seg_ids = np.zeros(len(beat_times), dtype=int)
    else:
        bound_beats, seg_ids = res

    bound_beats = pick_n(bound_beats, args.sections, len(beat_times))

    # beat index -> time, then snap to the nearest downbeat (every 4th beat)
    downbeat_idx = np.arange(0, len(beat_times), 4)
    def snap(bi):
        if bi <= 0:
            return 0.0
        if bi >= len(beat_times) - 1:
            return dur
        j = downbeat_idx[np.argmin(np.abs(downbeat_idx - bi))]
        return float(beat_times[j])

    bounds = [snap(bi) for bi in bound_beats]
    bounds[0], bounds[-1] = 0.0, dur
    # keep strictly increasing after snapping
    for i in range(1, len(bounds)):
        if bounds[i] <= bounds[i - 1]:
            bounds[i] = min(bounds[i - 1] + 0.5, dur)

    rms = librosa.feature.rms(y=y, hop_length=HOP)[0]
    rms_t = librosa.frames_to_time(np.arange(len(rms)), sr=sr, hop_length=HOP)
    peak = float(rms.max()) or 1.0

    sections = []
    for i in range(len(bounds) - 1):
        s, e = bounds[i], bounds[i + 1]
        m = (rms_t >= s) & (rms_t < e)
        energy = float(rms[m].mean() / peak) if m.any() else 0.0
        sections.append({
            "index": i,
            "startMs": int(round(s * 1000)),
            "endMs": int(round(e * 1000)),
            "label": chr(ord("A") + i % 26),
            "energy": round(energy, 3),
        })

    out = {
        "file": path.name,
        "durationMs": int(round(dur * 1000)),
        "estimatedBpm": round(bpm, 2),
        "beatTimestampsMs": [int(round(t * 1000)) for t in beat_times],
        "downbeatTimestampsMs": [int(round(beat_times[j] * 1000)) for j in downbeat_idx],
        "boundariesMs": [int(round(b * 1000)) for b in bounds],
        "sections": sections,
    }

    dest = Path(args.output) if args.output else path.with_suffix(".structure.json")
    dest.write_text(json.dumps(out, indent=1), encoding="utf-8")
    print(f"wrote {dest} ({len(sections)} sections)", file=sys.stderr)


if __name__ == "__main__":
    main()
