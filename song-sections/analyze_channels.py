#!/usr/bin/env python3
"""Split a song into instrument-ish channels and emit envelopes + onsets.

Two methods:
  bands  (default) - harmonic/percussive separation, then frequency bands.
                     Fast (no model download), good enough to drive lights.
  demucs           - real stem separation (drums/bass/other/vocals) via the
                     `demucs` package, then the same band split inside drums.

Usage:
  python analyze_channels.py <audio> [--method bands|demucs] [-o out.json]

Output JSON:
  {
    "method": "bands", "hopMs": 20, "durationMs": 660768,
    "channels": [
      {"id":"kick","label":"Kick","color":"#e4572e",
       "envelope":"<base64 uint8>", "onsetsMs":[...]}
    ]
  }
Envelope is one uint8 per hop (0-255), normalised per channel.
"""
import argparse
import base64
import json
import sys
from pathlib import Path

import numpy as np
import librosa

SR = 22050
HOP = 441          # 20 ms at 22050
N_FFT = 2048

# id, label, colour, (low Hz, high Hz), source: 'p' percussive / 'h' harmonic / 'f' full
BANDS = [
    ("kick",  "Kick",        "#e4572e", (25, 120),     "p"),
    ("bass",  "Bass",        "#f29e38", (30, 200),     "h"),
    ("perc",  "Perc / Snare", "#2eb872", (200, 1200),  "p"),
    ("hats",  "Hats / Tamb", "#4f8cff", (6000, 16000), "p"),
    ("pad",   "Pad / Keys",  "#9b5de5", (250, 3000),   "h"),
    ("air",   "Air / FX",    "#00bbd6", (3000, 11000), "h"),
]


def band_env(S, freqs, lo, hi):
    m = (freqs >= lo) & (freqs < hi)
    if not m.any():
        return np.zeros(S.shape[1])
    return S[m].mean(axis=0)


def to_u8(env):
    env = np.asarray(env, dtype=np.float64)
    if env.size == 0:
        return env.astype(np.uint8)
    env = np.maximum(env, 0)
    # log compress so quiet detail stays visible, then normalise
    env = np.log1p(env / (np.percentile(env, 99) or 1e-9) * 10.0)
    peak = env.max() or 1.0
    return np.clip(env / peak * 255.0, 0, 255).astype(np.uint8)


def onsets_from_env(env, sr, hop, delta_scale=0.6, min_gap_ms=90):
    if env.max() <= 0:
        return []
    e = env / env.max()
    delta = float(np.median(e) + delta_scale * (np.percentile(e, 95) - np.median(e)))
    frames = librosa.onset.onset_detect(
        onset_envelope=e, sr=sr, hop_length=hop, units="frames",
        backtrack=True, delta=max(delta, 0.02), wait=int(min_gap_ms / 1000 * sr / hop),
    )
    times = librosa.frames_to_time(frames, sr=sr, hop_length=hop)
    return [int(round(t * 1000)) for t in times]


def analyse_bands(y, sr, prefix=""):
    """Return list of (id, label, colour, envelope, onsets) from HPSS + bands."""
    print(f"{prefix}hpss ...", file=sys.stderr, flush=True)
    S_full = np.abs(librosa.stft(y, n_fft=N_FFT, hop_length=HOP))
    S_h, S_p = librosa.decompose.hpss(S_full, margin=2.0)
    freqs = librosa.fft_frequencies(sr=sr, n_fft=N_FFT)

    out = []
    for cid, label, colour, (lo, hi), src in BANDS:
        S = S_p if src == "p" else S_h if src == "h" else S_full
        env = band_env(S, freqs, lo, hi)
        if src == "p":
            # percussive lanes: emphasise attacks
            env = np.maximum(0, np.diff(env, prepend=env[:1]))
            env = librosa.util.normalize(env) if env.max() > 0 else env
        else:
            # sustained lanes: smooth
            k = 9
            env = np.convolve(env, np.ones(k) / k, mode="same")
        u8 = to_u8(env)
        ons = onsets_from_env(env.astype(np.float64), sr, HOP) if src == "p" else []
        print(f"{prefix}  {cid}: {len(ons)} onsets", file=sys.stderr, flush=True)
        out.append((cid, label, colour, u8, ons, (lo, hi)))
    return out


def analyse_demucs(path, y, sr):
    """Real stems via demucs, then band-split the drum stem."""
    import torch
    from demucs.pretrained import get_model
    from demucs.apply import apply_model

    print("loading demucs model ...", file=sys.stderr, flush=True)
    model = get_model("htdemucs")
    model.eval()
    wav, msr = librosa.load(path, sr=model.samplerate, mono=False)
    if wav.ndim == 1:
        wav = np.stack([wav, wav])
    ref = torch.tensor(wav, dtype=torch.float32)[None]
    print("separating (this takes a while) ...", file=sys.stderr, flush=True)
    with torch.no_grad():
        stems = apply_model(model, ref, device="cpu", progress=True)[0]
    names = model.sources  # ['drums','bass','other','vocals']

    colours = {"drums": "#e4572e", "bass": "#f29e38", "other": "#9b5de5", "vocals": "#00bbd6"}
    out = []
    for i, name in enumerate(names):
        mono = stems[i].mean(0).numpy()
        mono = librosa.resample(mono, orig_sr=model.samplerate, target_sr=sr)
        S = np.abs(librosa.stft(mono, n_fft=N_FFT, hop_length=HOP))
        if name == "drums":
            freqs = librosa.fft_frequencies(sr=sr, n_fft=N_FFT)
            for cid, label, colour, (lo, hi) in [
                ("kick", "Kick", "#e4572e", (25, 120)),
                ("perc", "Perc / Snare", "#2eb872", (200, 1200)),
                ("hats", "Hats / Tamb", "#4f8cff", (6000, 16000)),
            ]:
                env = band_env(S, freqs, lo, hi)
                env = np.maximum(0, np.diff(env, prepend=env[:1]))
                out.append((cid, label, colour, to_u8(env), onsets_from_env(env, sr, HOP), (lo, hi)))
        else:
            env = S.mean(axis=0)
            k = 9
            env = np.convolve(env, np.ones(k) / k, mode="same")
            # a whole stem is not one band: the client only ducks what it can place
            full = {"bass": (30, 300), "vocals": (150, 6000), "other": (120, 8000)}.get(name, (20, 16000))
            out.append((name, name.capitalize(), colours.get(name, "#888"), to_u8(env), [], full))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("--method", default="bands", choices=["bands", "demucs"])
    ap.add_argument("-o", "--output", default=None)
    args = ap.parse_args()

    path = Path(args.audio)
    print(f"loading {path.name} ...", file=sys.stderr, flush=True)
    y, sr = librosa.load(str(path), sr=SR, mono=True)
    dur_ms = int(round(len(y) / sr * 1000))

    chans = analyse_demucs(str(path), y, sr) if args.method == "demucs" else analyse_bands(y, sr)

    out = {
        "method": args.method,
        "hopMs": HOP / SR * 1000,
        "durationMs": dur_ms,
        "channels": [
            {
                "id": cid, "label": label, "color": colour, "band": [band[0], band[1]],
                "envelope": base64.b64encode(u8.tobytes()).decode("ascii"),
                "onsetsMs": ons,
            }
            for cid, label, colour, u8, ons, band in chans
        ],
    }
    dest = Path(args.output) if args.output else path.with_suffix(".channels.json")
    dest.write_text(json.dumps(out), encoding="utf-8")
    print(f"wrote {dest}", file=sys.stderr)


if __name__ == "__main__":
    main()
