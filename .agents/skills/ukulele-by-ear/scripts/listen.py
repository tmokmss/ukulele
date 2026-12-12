"""Inspect a recording on a beat grid, or compare it with preview.ts note events."""
# /// script
# dependencies = ["numpy>=1.24"]
# ///
import argparse
import json
import subprocess
from pathlib import Path

import numpy as np

RATE = 22050
NFFT = 16384
NAMES = "C C# D D# E F F# G G# A A# B".split()
FREQ = np.fft.rfftfreq(NFFT, 1 / RATE)


def name(m):
    return NAMES[m % 12] + str(m // 12 - 1)


def decode(path, start, duration):
    cmd = ["ffmpeg", "-v", "error", "-ss", str(start), "-i", str(path)]
    if duration is not None:
        cmd += ["-t", str(duration)]
    raw = subprocess.check_output(cmd + [
        "-vn", "-ac", "2", "-ar", str(RATE), "-f", "f32le", "-"
    ])
    return np.frombuffer(raw, "<f4").reshape(-1, 2)


def tempo(x):
    # Use energy in both channels so antiphase attacks survive.
    hop = 110
    frames = np.lib.stride_tricks.sliding_window_view(x, 1024, axis=0)[::hop]
    last = np.zeros((1, 2, 513))
    flux = []
    for k in range(0, len(frames), 256):
        mag = np.log1p(abs(np.fft.rfft(frames[k:k+256] * np.hanning(1024))))
        flux.extend(np.maximum(0, np.diff(mag, axis=0, prepend=last)).sum((1, 2)))
        last = mag[-1:]
    y = np.asarray(flux) - np.mean(flux)
    n = len(y)*2
    r = np.fft.irfft(abs(np.fft.rfft(y, n))**2, n)
    if r[0] <= 0:
        raise SystemExit("No measurable onsets")
    peaks = [i for i in range(55, 302) if r[i-1] < r[i] >= r[i+1]]
    for i in sorted(peaks, key=lambda i: -r[i])[:8]:
        lag = i + .5*(r[i-1]-r[i+1])/(r[i-1]-2*r[i]+r[i+1])
        print(f"{60*RATE/hop/lag:7.2f} BPM  correlation {r[i]/r[0]:.3f}")


def spectrum(x, t, length):
    start = round((t + min(.01, length*.07))*RATE)
    y = x[start:start + round(min(.48, .85*length)*RATE)]
    if len(y) < 128:
        return None
    z = np.fft.rfft(y*np.hanning(len(y))[:, None], NFFT, axis=0)
    left, right = z.T
    return np.array([abs(left+right), abs(left-right)]) * 1000 / len(y)


def peaks(row, lo, hi):
    indices = np.where((row[1:-1] > row[:-2]) & (row[1:-1] >= row[2:]))[0]+1
    ranked = []
    used = set()
    for i in indices[np.argsort(-row[indices])]:
        pitch = round(69+12*np.log2(FREQ[i]/440))
        if lo <= pitch <= hi and pitch not in used and row[i] >= .15:
            ranked.append(f"{name(pitch)}={row[i]:.1f}")
            used.add(pitch)
            if len(ranked) == 4:
                break
    return " ".join(ranked) or "-"


def strength(spec, midi):
    f = 440*2**((midi-69)/12)
    bins = abs(FREQ-f) <= max(2., f*.027)
    return spec[:, bins].max(axis=1).sum() if bins.any() else 0.


def audit(x, args, score, q):
    print("bar sec source mid+side lower8 upper8")
    end = (args.bar-1+args.bars)*score["meter"]
    count = 0
    for note in score["notes"]:
        beat = note["beat"]
        if not (args.bar-1)*score["meter"] <= beat < end:
            continue
        t = (beat-(args.bar-1)*score["meter"])*q
        spec = spectrum(x, t, min(q/args.div, q*note["beats"]))
        if spec is None:
            raise SystemExit("Recording ends before the selected notes")
        m = note["midi"]-args.shift
        values = [strength(spec, m+i) for i in (0,-12,12)]
        print(int(beat//score["meter"])+1, f"{args.start+t:.3f}", name(m),
              *(f"{v:.1f}" for v in values))
        count += 1
    if not count:
        raise SystemExit("No melody onsets in selected bars")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("audio", type=Path)
    p.add_argument("--start", type=float, default=0, help="recording seconds at start of --bar")
    p.add_argument("--seconds", type=float, help="limit audio decoded")
    p.add_argument("--bpm", type=float, help="source tempo; omit with no --notes for tempo search")
    p.add_argument("--meter", type=int, default=4)
    p.add_argument("--div", type=int, default=2, help="steps per quarter")
    p.add_argument("--bar", type=int, default=1)
    p.add_argument("--bars", type=int, default=8)
    p.add_argument("--lo", type=int, default=55, help="lowest MIDI pitch for mid and side")
    p.add_argument("--hi", type=int, default=100)
    p.add_argument("--notes", type=Path, help="notes.json from preview.ts")
    p.add_argument("--shift", type=int, help="score MIDI minus original MIDI, including octaves")
    a = p.parse_args()
    score = json.loads(a.notes.read_text()) if a.notes else None
    if score:
        if a.shift is None:
            p.error("--notes needs --shift (0 for untransposed)")
        a.meter = score["meter"]
        if a.bpm is None:
            a.bpm = score["bpm"]
    if min(a.div, a.bar, a.bars, a.meter) < 1 or a.start < 0 or a.lo > a.hi:
        p.error("Check bar, beat and pitch ranges")
    if a.bpm is not None and a.bpm <= 0:
        p.error("BPM must be positive")
    q = 60/a.bpm if a.bpm else None
    duration = a.seconds if a.seconds is not None else (q*a.meter*a.bars if q else None)
    x = decode(a.audio, a.start, duration)
    if len(x) < (RATE*3 if q is None else 256):
        p.error("Insufficient audio in selected range")
    if q is None:
        return tempo(x)
    if score:
        return audit(x, a, score, q)
    print("bar.step time | bass | mid | side")
    for step in range(a.bars*a.meter*a.div):
        t = step*q/a.div
        spec = spectrum(x, t, q/a.div)
        if spec is None:
            break
        bar, pos = divmod(step, a.meter*a.div)
        print(f"{bar+a.bar}.{pos+1} {a.start+t:.3f}", peaks(spec[0], 28, 54),
              *(peaks(row, a.lo, a.hi) for row in spec), sep=" | ")


if __name__ == "__main__":
    main()
