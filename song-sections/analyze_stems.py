#!/usr/bin/env python3
"""Turn separated stems into the tool's channels, aligned to the mix.

The stems come from an outside separator, so they can sit a few dozen
milliseconds off the mix and can be shorter than it. Each stem is matched
against the mix by FFT cross-correlation, its offset is reported in ms, and
every channel it produces is shifted onto the song's own clock.

  python analyze_stems.py <mix> --stem vocals=F:\\x [vocals].mp3 ... -o out.json

Drums are split into kick / perc / hats; the other stems become one lane each.
Output matches analyze_channels.py so the front end needs no special case.
"""
import argparse
import base64
import json
import sys

import numpy as np
import librosa

SR = 22050
HOP = 441          # 20 ms
N_FFT = 2048
PROBE = 30.0       # seconds of audio used to measure a stem's offset

# stem id -> (label, colour, band for the audio ducking)
STEM_INFO = {
    "vocals": ("Vocals", "#ff5d8f", (120, 8000)),
    "bass":   ("Bass", "#f29e38", (25, 300)),
    "music":  ("Music / Keys", "#9b5de5", (80, 12000)),
    "other":  ("Other", "#9b5de5", (80, 12000)),
    "piano":  ("Piano", "#7b61ff", (80, 6000)),
    "guitar": ("Guitar", "#00bbd6", (80, 8000)),
}
DRUM_BANDS = [
    ("kick", "Kick", "#e4572e", (25, 120)),
    ("perc", "Perc / Snare", "#2eb872", (200, 1200)),
    ("hats", "Hats / Tamb", "#4f8cff", (6000, 16000)),
]


def to_u8(env):
    env = np.asarray(env, dtype=np.float64)
    if env.size == 0:
        return env.astype(np.uint8)
    env = np.maximum(env, 0)
    env = np.log1p(env / (np.percentile(env, 99) or 1e-9) * 10.0)
    peak = env.max() or 1.0
    return np.clip(env / peak * 255.0, 0, 255).astype(np.uint8)


def onsets_from_env(env, hop=HOP, delta_scale=0.6, min_gap_ms=90):
    env = np.asarray(env, dtype=np.float64)
    if env.size == 0 or env.max() <= 0:
        return []
    e = env / env.max()
    delta = float(np.median(e) + delta_scale * (np.percentile(e, 95) - np.median(e)))
    try:
        frames = librosa.onset.onset_detect(
            onset_envelope=e, sr=SR, hop_length=hop, units="frames",
            backtrack=True, delta=max(delta, 0.02), wait=int(min_gap_ms / 1000 * SR / hop),
        )
    except Exception:          # a lane with no peak at all
        return np.zeros(0)
    if len(frames) == 0:
        return np.zeros(0)
    return librosa.frames_to_time(frames, sr=SR, hop_length=hop)


def band_env(S, freqs, lo, hi):
    m = (freqs >= lo) & (freqs < hi)
    return S[m].mean(axis=0) if m.any() else np.zeros(S.shape[1])


def best_lag(ref, sig, max_lag_sec=1.5):
    """Samples `sig` must be shifted by (np.roll) to line up with `ref`."""
    n = min(len(ref), len(sig))
    if n < SR:
        return 0, 0.0
    a, b = ref[:n] - ref[:n].mean(), sig[:n] - sig[:n].mean()
    size = 1 << int(np.ceil(np.log2(2 * n)))
    c = np.fft.irfft(np.fft.rfft(a, size) * np.conj(np.fft.rfft(b, size)), size)
    w = min(int(max_lag_sec * SR), size // 2)
    cand = np.concatenate([c[:w], c[-w:]])
    i = int(np.argmax(cand))
    lag = i if i < w else i - 2 * w
    den = np.linalg.norm(a) * np.linalg.norm(b) or 1.0
    return lag, float(cand[i] / den)


def measure_offset(mix, stem):
    """Offset in samples, measured on the loudest shared stretch of the stem."""
    win = int(PROBE * SR)
    n = min(len(mix), len(stem))
    if n <= win:
        return best_lag(mix[:n], stem[:n])
    # pick the probe window where the stem is loudest, so silence can not mislead it
    step = win // 2
    starts = range(0, n - win, step)
    at = max(starts, key=lambda s: float(np.abs(stem[s:s + win]).mean()))
    return best_lag(mix[at:at + win], stem[at:at + win])


def shift_times(times, offset_ms, limit_ms):
    out = []
    for t in times:
        ms = int(round(t * 1000)) - offset_ms
        if 0 <= ms <= limit_ms:
            out.append(ms)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mix")
    ap.add_argument("--stem", action="append", required=True,
                    help="id=path, e.g. vocals=F:/x [vocals].mp3")
    ap.add_argument("-o", "--output", required=True)
    ap.add_argument("--no-align", action="store_true", help="trust the stems' own clock")
    args = ap.parse_args()

    print(f"loading the mix: {args.mix}", flush=True)
    mix, _ = librosa.load(args.mix, sr=SR, mono=True)
    dur_ms = int(len(mix) / SR * 1000)

    loaded = []
    for spec in args.stem:
        sid, _, path = spec.partition("=")
        sid = sid.strip().lower()
        print(f"loading {sid}: {path}", flush=True)
        loaded.append((sid, librosa.load(path, sr=SR, mono=True)[0]))

    # the stems come out of one separator run, so one offset fits them all, and
    # their sum lines up with the mix far more clearly than any single stem
    n = max(len(y) for _, y in loaded)
    total = np.zeros(n)
    for _, y in loaded:
        total[:len(y)] += y
    off_samp, corr = (0, 0.0) if args.no_align else measure_offset(mix, total)
    offset_ms_all = int(round(-off_samp / SR * 1000))
    print(f"stems run {offset_ms_all:+d} ms against the mix (match {corr:.3f})", flush=True)

    channels, report = [], []
    for sid, y in loaded:
        label, colour, band = STEM_INFO.get(sid, (sid.capitalize(), "#888", (20, 16000)))
        offset_ms = offset_ms_all     # the stem runs this many ms behind the mix
        covers_ms = int(len(y) / SR * 1000) - offset_ms
        print(f"  offset {offset_ms:+d} ms (match {corr:.3f}), covers {covers_ms/1000:.1f}s of "
              f"{dur_ms/1000:.1f}s", flush=True)
        report.append({"id": sid, "offsetMs": offset_ms, "match": round(corr, 4),
                       "coversMs": max(0, covers_ms)})

        S = np.abs(librosa.stft(y, n_fft=N_FFT, hop_length=HOP))
        freqs = librosa.fft_frequencies(sr=SR, n_fft=N_FFT)
        # the envelope grid is the song's, so a late stem lands where it belongs
        frames = int(dur_ms / 1000 * SR / HOP) + 1
        shift = int(round(offset_ms / 1000 * SR / HOP))

        def lane(cid, label, colour, band, env, percussive):
            if percussive:
                env = np.maximum(0, np.diff(env, prepend=env[:1]))
                times = onsets_from_env(env)
            else:
                env = np.convolve(env, np.ones(9) / 9, mode="same")
                # a sung or played lane rises instead of hitting: its entries are
                # where the smoothed level climbs, and they sit further apart
                rise = np.maximum(0, np.diff(env, prepend=env[:1]))
                times = onsets_from_env(rise, delta_scale=1.1, min_gap_ms=400)
            grid = np.zeros(frames)
            src = env[max(0, shift):]
            n = min(len(src), frames)
            grid[:n] = src[:n]
            ons = shift_times(times, offset_ms, dur_ms)
            print(f"  {cid}: {len(ons)} onsets", flush=True)
            channels.append({
                "id": cid, "label": label, "color": colour, "band": [band[0], band[1]],
                "envelope": base64.b64encode(to_u8(grid).tobytes()).decode("ascii"),
                "onsetsMs": ons, "stem": sid, "offsetMs": offset_ms,
                "coversMs": max(0, covers_ms),
            })

        if sid == "drums":
            for cid, dlabel, dcolour, (lo, hi) in DRUM_BANDS:
                lane(cid, dlabel, dcolour, (lo, hi), band_env(S, freqs, lo, hi), True)
        else:
            lane(sid, label, colour, band, S.mean(axis=0), sid in ("perc",))

    out = {"method": "stems", "hopMs": HOP / SR * 1000, "durationMs": dur_ms,
           "stems": report, "channels": channels}
    with open(args.output, "w", encoding="utf-8") as f:
        json.dump(out, f)
    print(f"wrote {args.output}", flush=True)


if __name__ == "__main__":
    main()
