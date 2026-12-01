"""Soundtrack for the promo spot: original music and sound effects, made from
code (no samples, no licences), timed to the scenes in spot.html.

    python3 marketing/spot/sound.py /tmp/spot.wav

Then mux it into the video (see README.md). Needs numpy only.

Music: D major, 150 BPM, 8th notes of 0.2 s. Each scene starts its own grid at
its cut, so the beat always lands on the cut. Chords: D (logo, globe), Bm (main
screen), G (SimBrief profile), A (landing), G-A (friends), D (end card).
"""
import sys
import wave

import numpy as np

SR = 48000
DUR = 26.0
N = int(SR * DUR)
rng = np.random.default_rng(7)

L = np.zeros(N)
R = np.zeros(N)
SEND_L = np.zeros(N)  # reverb send
SEND_R = np.zeros(N)


def hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def tt(dur):
    return np.arange(int(dur * SR)) / SR


def add(t0, sig, gain=1.0, pan=0.0, verb=0.0):
    """Mono signal at time t0 (s), equal-power pan -1..1, plus a reverb send."""
    i = int(round(t0 * SR))
    if i >= N or len(sig) == 0:
        return
    if i < 0:
        sig = sig[-i:]
        i = 0
    sig = sig[: N - i]
    a = (pan + 1) * np.pi / 4
    gl, gr = np.cos(a) * gain, np.sin(a) * gain
    L[i : i + len(sig)] += sig * gl
    R[i : i + len(sig)] += sig * gr
    if verb:
        SEND_L[i : i + len(sig)] += sig * gl * verb
        SEND_R[i : i + len(sig)] += sig * gr * verb


def fft_filter(x, lo=None, hi=None):
    """Static band filter with soft (cosine) edges, done in the frequency domain."""
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    g = np.ones_like(f)
    if hi:
        g *= np.clip(1 - (f - hi) / hi, 0, 1) ** 2
    if lo:
        g *= np.clip(f / lo, 0, 1) ** 2
    return np.fft.irfft(X * g, len(x))


def sweep_lp(x, f0, f1):
    """One-pole low-pass whose cutoff glides exponentially from f0 to f1."""
    n = len(x)
    fc = f0 * (f1 / f0) ** (np.arange(n) / max(1, n - 1))
    a = 1 - np.exp(-2 * np.pi * fc / SR)
    y = np.empty(n)
    s = 0.0
    for k in range(n):
        s += a[k] * (x[k] - s)
        y[k] = s
    return y


def env(n, att, rel_tau):
    t = np.arange(n) / SR
    return np.minimum(1, t / max(att, 1e-4)) * np.exp(-t / rel_tau)


# ---------------------------------------------------------------- instruments
def pluck(m, dur=0.9, bright=1.0):
    t = tt(dur)
    f = hz(m)
    s = np.sin(2 * np.pi * f * t) + 0.35 * bright * np.sin(4 * np.pi * f * t) + 0.12 * bright * np.sin(6 * np.pi * f * t)
    return s * env(len(t), 0.003, 0.16)


def bell(m, dur=2.0):
    t = tt(dur)
    f = hz(m)
    parts = [(1, 1.0, 0.9), (2.0, 0.45, 0.5), (3.01, 0.22, 0.3), (4.2, 0.12, 0.18), (5.4, 0.06, 0.1)]
    s = sum(a * np.sin(2 * np.pi * f * r * t) * np.exp(-t / d) for r, a, d in parts)
    return s * np.minimum(1, t / 0.002)


def kick(dur=0.45):
    t = tt(dur)
    f = 45 + 95 * np.exp(-t / 0.035)
    ph = 2 * np.pi * np.cumsum(f) / SR
    s = np.sin(ph) * np.exp(-t / 0.18)
    click = rng.standard_normal(len(t)) * np.exp(-t / 0.003) * 0.25
    return np.tanh(1.6 * (s + click))


def hat(dur=0.08):
    n = rng.standard_normal(int(dur * SR))
    n = n - sweep_lp(n, 7000, 7000)  # high-pass
    return n * env(len(n), 0.0005, 0.018)


def clap():
    n = rng.standard_normal(int(0.25 * SR))
    n = fft_filter(n, lo=900, hi=5000)
    e = np.zeros(len(n))
    for d in (0, 0.011, 0.022):
        i = int(d * SR)
        e[i:] += np.exp(-np.arange(len(n) - i) / SR / (0.006 if d < 0.02 else 0.07))
    return n * e * 0.6


def pop(f0=900, f1=420, dur=0.09):
    t = tt(dur)
    f = f1 + (f0 - f1) * np.exp(-t / 0.02)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * env(len(t), 0.001, 0.03)


def tick(f=2600, dur=0.03):
    t = tt(dur)
    return np.sin(2 * np.pi * f * t) * env(len(t), 0.0005, 0.006)


def whoosh(dur=0.8, peak=0.5, f0=300, f1=6000):
    """Filtered noise that swells to `peak` (fraction of dur) and falls away."""
    n = rng.standard_normal(int(dur * SR))
    k = int(peak * len(n))
    up = sweep_lp(n[:k], f0, f1)
    down = sweep_lp(n[k:], f1, f0 * 0.6)
    s = np.concatenate([up, down])
    s = s - sweep_lp(s, 120, 120)
    t = np.arange(len(s)) / len(s)
    shape = np.where(t < peak, (t / peak) ** 2.2, ((1 - t) / (1 - peak)) ** 1.4)
    return s * shape


def riser(dur=1.1):
    n = rng.standard_normal(int(dur * SR))
    s = sweep_lp(n, 250, 9000)
    t = tt(dur)
    tone = np.sin(2 * np.pi * np.cumsum(220 * 4 ** (t / dur)) / SR) * 0.25
    shape = (t / dur) ** 2.5
    return (s + tone) * shape


def boom(dur=1.6):
    t = tt(dur)
    f = 38 + 50 * np.exp(-t / 0.08)
    s = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.55)
    noise = fft_filter(rng.standard_normal(len(t)), hi=900) * np.exp(-t / 0.12) * 0.5
    return np.tanh(1.3 * (s + noise))


# ---------------------------------------------------------------- the score
CH = {  # pad voicing (midi), bass root (midi)
    "D": ([54, 57, 61, 64, 66], 38),
    "Bm": ([54, 57, 62, 64, 66], 35),
    "G": ([55, 59, 62, 66, 69], 31),
    "A": ([57, 61, 64, 66, 71], 33),
}
CHORDS = [(0.0, "D"), (7.0, "Bm"), (11.4, "G"), (15.4, "A"), (18.8, "G"), (20.4, "A"), (22.0, "D")]
CUTS = [3.3, 7.0, 11.4, 15.4, 18.8, 22.0]


def chord_at(t):
    name = CHORDS[0][1]
    for t0, c in CHORDS:
        if t >= t0:
            name = c
    return name


# Pad: detuned saws per chord, cross-faded, low-passed once at the end.
pad = np.zeros((2, N))
for i, (t0, c) in enumerate(CHORDS):
    t1 = CHORDS[i + 1][0] if i + 1 < len(CHORDS) else DUR
    a, b = max(0, t0 - 0.25), min(DUR, t1 + 0.35)
    t = tt(b - a)
    seg = np.zeros((2, len(t)))
    for m in CH[c][0]:
        for d, side in ((-0.09, 0), (0.0, None), (0.08, 1)):
            f = hz(m) * 2 ** (d / 12)
            saw = 2 * ((f * t + rng.random()) % 1) - 1
            if side is None:
                seg += saw * 0.5
            else:
                seg[side] += saw
    fade = np.minimum(1, np.minimum(t / 0.35, (b - a - t) / 0.35))
    seg *= np.clip(fade, 0, 1)
    ia = int(a * SR)
    pad[:, ia : ia + len(t)] += seg[:, : N - ia]
pad = np.array([fft_filter(ch, lo=90, hi=1900) for ch in pad])
gt = np.arange(N) / SR
pad_level = np.interp(gt, [0, 1.2, 3.3, 7.0, 15.4, 16.2, 21.6, 22.0, 23.0, 24.6, 26.0], [0, 1.3, 1.15, 0.65, 0.45, 0.65, 0.55, 1.0, 0.85, 0.5, 0])
pad *= pad_level * (1 + 0.06 * np.sin(2 * np.pi * 0.23 * gt))

# Section grids: (start, end, kick every n 8ths or 0, hats, claps)
SECTIONS = [
    (7.0, 11.4, 4, False, False),
    (11.4, 15.4, 2, True, False),
    (16.2, 18.8, 2, True, False),
    (18.8, 21.6, 2, True, True),
]
STEP = 0.2

duck = np.ones(N)
for s0, s1, kevery, hats, claps in SECTIONS:
    k = 0
    while s0 + k * STEP < s1 - 1e-6:
        t0 = s0 + k * STEP
        if kevery and k % kevery == 0:
            add(t0, kick(), 0.55)
            i = int(t0 * SR)
            n = min(N - i, int(0.35 * SR))
            duck[i : i + n] = np.minimum(duck[i : i + n], 1 - 0.45 * np.exp(-np.arange(n) / SR / 0.1))
        if hats and k % 2 == 1:
            add(t0, hat(), 0.12 if k % 4 == 3 else 0.08, pan=0.25)
        if claps and k % 4 == 2:
            add(t0, clap(), 0.22, verb=0.4)
        k += 1

# Bass: 8th pulses on the chord root while the drums play, sidechained.
bass = np.zeros(N)
for s0, s1, *_ in SECTIONS:
    k = 0
    while s0 + k * STEP < s1 - 1e-6:
        t0 = s0 + k * STEP
        m = CH[chord_at(t0 + 0.01)][1]
        t = tt(0.19)
        f = hz(m)
        s = (np.sin(2 * np.pi * f * t) + 0.3 * np.sin(4 * np.pi * f * t)) * env(len(t), 0.004, 0.12)
        i = int(t0 * SR)
        bass[i : i + len(t)] += s[: N - i] * (1.0 if k % 2 == 0 else 0.7)
        k += 1
# Held bass note under the landing tension, and the final chord.
for t0, d, m in ((15.4, 0.8, 33), (22.0, 3.8, 26)):
    t = tt(d)
    s = np.sin(2 * np.pi * hz(m) * t) * np.minimum(1, t / 0.05) * np.exp(-t / (d * 0.6))
    i = int(t0 * SR)
    bass[i : i + len(t)] += s[: N - i] * 0.9
bass = np.tanh(1.5 * bass) * 0.3

L += (pad[0] * 0.075 + bass) * duck
R += (pad[1] * 0.075 + bass) * duck
SEND_L += pad[0] * 0.03
SEND_R += pad[1] * 0.03

# Arpeggio: 8ths from the globe to the end card, with a dotted-8th echo.
PATTERN = [0, 2, 4, 1, 3, 4, 2, 5]
ARP = [(3.4, 7.0, 0.11), (7.0, 11.4, 0.09), (11.4, 15.4, 0.1), (16.2, 18.8, 0.1), (18.8, 21.8, 0.11), (22.4, 25.2, 0.06)]
for s0, s1, g in ARP:
    k = 0
    while s0 + k * STEP < s1 - 1e-6:
        t0 = s0 + k * STEP
        v = CH[chord_at(t0 + 0.01)][0]
        notes = v + [v[0] + 12, v[1] + 12]
        m = notes[PATTERN[k % len(PATTERN)]] + 12
        fade = min(1.0, (s1 - t0) / 0.8) if s0 >= 22 else 1.0
        sig = pluck(m)
        pan = 0.35 * np.sin(k * 0.9)
        add(t0, sig, g * fade, pan=pan, verb=0.5)
        add(t0 + 0.3, sig, g * fade * 0.32, pan=-pan, verb=0.6)
        add(t0 + 0.6, sig, g * fade * 0.12, pan=pan, verb=0.6)
        k += 1

# ---------------------------------------------------------------- sound effects
# 1. Logo: the aircraft flies in (Doppler), lands in the cloud, letters appear.
jet = whoosh(1.25, peak=0.85, f0=400, f1=5200)
t = tt(1.25)
whine = np.sin(2 * np.pi * np.cumsum(2100 - 500 * (t / 1.25) ** 2) / SR) * (t / 1.25) ** 2 * 0.12
jet = jet + whine
pans = np.linspace(-0.85, 0, len(jet))
for part in range(10):  # pan the fly-by from left to centre in slices
    a, b = part * len(jet) // 10, (part + 1) * len(jet) // 10
    add(0.3 + a / SR, jet[a:b] * np.hanning(b - a) ** 0.05, 0.32, pan=pans[(a + b) // 2], verb=0.3)
add(1.42, boom(1.2), 0.35, verb=0.3)
add(1.45, bell(86, 2.5), 0.12, pan=0.1, verb=0.8)
add(1.45, bell(81, 2.5), 0.09, pan=-0.1, verb=0.8)
for i, c in enumerate("KRONOS FLIGHT"):
    if c != " ":
        add(1.3 + i * 0.045, tick(3200 + 120 * (i % 5)), 0.06, pan=-0.6 + i * 0.1, verb=0.4)
add(2.3, riser(1.0), 0.16, verb=0.3)

# Scene changes: a whoosh peaking on every cut, a soft low thump on it.
for c in CUTS[:-1]:
    add(c - 0.42, whoosh(0.75, peak=0.56), 0.16, pan=0.2, verb=0.35)
    add(c, kick(0.3), 0.18)

# 3. Main window rises.
add(7.1, whoosh(1.4, peak=0.55, f0=150, f1=2200), 0.14, verb=0.3)

# 4. SimBrief profile: T/C and T/D chimes, the time pill pops.
add(12.5, bell(81, 1.8), 0.13, pan=-0.3, verb=0.7)
add(13.6, bell(78, 1.8), 0.13, pan=0.3, verb=0.7)
add(14.05, pop(), 0.22, verb=0.3)
add(14.08, bell(90, 1.2), 0.05, verb=0.6)

# 5. Landing: tension, touchdown thump and tyre chirp, the counter, "smooth".
add(15.4, riser(0.8), 0.1)
add(16.2, boom(1.0), 0.4, verb=0.25)
chirp = fft_filter(rng.standard_normal(int(0.12 * SR)), lo=1800, hi=4500) * env(int(0.12 * SR), 0.002, 0.03)
add(16.22, chirp, 0.18, pan=-0.15)
add(16.29, chirp * 0.6, 0.14, pan=0.15)
tc, k = 16.15, 0
while tc < 17.4:  # counter ticks that slow down as the number settles
    add(tc, tick(2200), 0.05, pan=0.2)
    k += 1
    tc += 0.035 + 0.012 * k
add(17.35, bell(86, 2.0), 0.11, verb=0.8)
add(17.35, bell(90, 2.0), 0.07, verb=0.8)

# 6. Friends: one pop per leaderboard row, a swell as the bars fill.
for i in range(4):
    add(19.3 + i * 0.15, pop(700 + 90 * i, 380 + 50 * i), 0.14, pan=-0.3 + 0.2 * i, verb=0.3)
add(19.6, whoosh(1.6, peak=0.7, f0=200, f1=3000), 0.08, verb=0.3)

# 7. End card: riser into the drop, impact, shimmer, call to action.
add(20.9, riser(1.1), 0.22, verb=0.3)
add(22.0, boom(2.2), 0.6, verb=0.5)
for m, g, p in ((74, 0.16, 0), (78, 0.12, -0.3), (81, 0.12, 0.3), (86, 0.08, 0)):
    add(22.0, bell(m, 3.5), g, pan=p, verb=0.9)
add(23.25, pop(1000, 500), 0.2, verb=0.4)
add(23.28, bell(93, 1.6), 0.05, verb=0.8)

# ---------------------------------------------------------------- reverb + master
ir_t = tt(2.4)
irs = []
for _ in range(2):
    ir = rng.standard_normal(len(ir_t)) * np.exp(-ir_t / 0.5)
    ir = fft_filter(ir, lo=200, hi=6500)
    ir[: int(0.02 * SR)] = 0
    irs.append(ir / np.sqrt(np.sum(ir**2)))
size = 1 << int(np.ceil(np.log2(N + len(ir_t))))
for send, ir, out in ((SEND_L, irs[0], L), (SEND_R, irs[1], R)):
    wet = np.fft.irfft(np.fft.rfft(send, size) * np.fft.rfft(ir, size), size)[:N]
    out += wet * 0.55

fade = np.interp(gt, [0, 0.02, 24.6, 26.0], [0, 1, 1, 0])
mix = np.stack([L, R]) * fade
mix = np.tanh(mix * 1.2) / 1.2
mix /= np.max(np.abs(mix)) / 0.89

out = sys.argv[1] if len(sys.argv) > 1 else "spot.wav"
with wave.open(out, "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes((mix.T * 32767).astype("<i2").tobytes())
print(out)
