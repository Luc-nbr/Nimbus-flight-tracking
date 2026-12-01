"""Soundtrack for the promo spot: original music and sound effects, made from
code (no samples, no licences), timed to the scenes in spot.html.

    python3 marketing/spot/sound.py /tmp/spot.wav [--friends]

Then mux it into the video (see README.md). Needs numpy only.

No held pad: chords are short hits that decay every bar, so nothing drones.
The effects are kept clean and mostly tonal (bells, pops, soft swishes).

Music: D major, 150 BPM, 8th notes of 0.2 s. Each scene starts its own grid at
its cut, so the beat always lands on the cut. Chords: D (logo, globe), Bm (main
screen), G (SimBrief profile), A (landing), G-A (friends), D (end card).
"""
import sys
import wave

import numpy as np

SR = 48000
FRIENDS = "--friends" in sys.argv  # friends edition: 30 s, quote after the end card
DUR = 30.0 if FRIENDS else 26.0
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


# Keys: soft chord hits that decay, on each chord change and every bar
# (1.6 s), instead of a held pad, so nothing drones between the notes.
def keys_chord(notes, dur=1.5, soft=1.0):
    t = tt(dur)
    s = np.zeros(len(t))
    for m in notes:
        f = hz(m)
        s += (np.sin(2 * np.pi * f * t) + 0.18 * np.sin(4 * np.pi * f * t)) * np.exp(-t / (0.55 * soft))
    att = np.minimum(1, t / 0.012)
    return s * att / len(notes)


KEYS = [  # (start, end, level)
    (0.15, 3.3, 0.8),
    (3.3, 7.0, 0.7),
    (7.0, 15.4, 0.45),
    (16.2, 21.6, 0.45),
]
for k0, k1, g in KEYS:
    t0 = k0
    while t0 < k1 - 0.05:
        v = CH[chord_at(t0 + 0.01)][0]
        add(t0, keys_chord(v), g, pan=-0.15, verb=0.35)
        add(t0 + 0.012, keys_chord([m + 12 for m in v[1:4]], 1.0), g * 0.35, pan=0.2, verb=0.35)
        nxt = [c for c, _ in CHORDS if t0 + 0.05 < c < t0 + 1.6]
        t0 = nxt[0] if nxt and nxt[0] < k1 else t0 + 1.6
# Landing tension: one quiet chord, then the touchdown. End card: one long hit.
add(15.4, keys_chord(CH["A"][0], 1.0, 0.8), 0.35, verb=0.4)
add(22.0, keys_chord(CH["D"][0] + [74, 78], 3.6, 2.6), 0.9, verb=0.6)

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
            add(t0, hat(), 0.07 if k % 4 == 3 else 0.045, pan=0.25)
        if claps and k % 4 == 2:
            add(t0, clap(), 0.13, verb=0.2)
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
for t0, d, m in ((22.0, 2.2, 38),):
    t = tt(d)
    s = np.sin(2 * np.pi * hz(m) * t) * np.minimum(1, t / 0.02) * np.exp(-t / (d * 0.3))
    i = int(t0 * SR)
    bass[i : i + len(t)] += s[: N - i] * 0.9
bass = np.tanh(1.5 * bass) * 0.3

L += bass * duck
R += bass * duck

# Arpeggio: 8ths from the globe to the end card, with a dotted-8th echo.
PATTERN = [0, 2, 4, 1, 3, 4, 2, 5]
ARP = [(3.4, 7.0, 0.14), (7.0, 11.4, 0.09), (11.4, 15.4, 0.1), (16.2, 18.8, 0.1), (18.8, 21.8, 0.11), (22.4, 25.2, 0.06)]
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
# Kept clean: mostly tonal, little noise, short tails, modest reverb.


def swish(dur=0.5, f0=500, f1=2400):
    """Soft air movement: band-limited noise, gentle swell, no harsh top."""
    n = fft_filter(rng.standard_normal(int(dur * SR)), lo=f0, hi=f1)
    t = np.arange(len(n)) / len(n)
    return n * np.sin(np.pi * t) ** 2.5


def glide(f0, f1, dur, tau=None):
    t = tt(dur)
    f = f0 * (f1 / f0) ** (t / dur)
    s = np.sin(2 * np.pi * np.cumsum(f) / SR)
    return s * (np.exp(-t / tau) if tau else np.sin(np.pi * t / dur) ** 2) * np.minimum(1, t / 0.004)


def thump(f=60, dur=0.5):
    t = tt(dur)
    fr = f + f * 0.8 * np.exp(-t / 0.03)
    return np.sin(2 * np.pi * np.cumsum(fr) / SR) * np.exp(-t / 0.14) * np.minimum(1, t / 0.002)


# 1. Logo: the aircraft flies in from the left, a soft bell as it settles.
add(0.35, swish(1.15, 400, 2200), 0.1, pan=-0.6, verb=0.15)
add(0.45, glide(900, 1300, 1.0), 0.035, pan=-0.4, verb=0.2)
add(1.45, bell(86, 2.0), 0.1, pan=0.1, verb=0.5)
add(1.45, bell(81, 2.0), 0.07, pan=-0.1, verb=0.5)
for i, c in enumerate("KRONOS FLIGHT"):
    if c != " ":
        add(1.3 + i * 0.045, tick(3000 + 100 * (i % 5)), 0.025, pan=-0.6 + i * 0.1, verb=0.2)

# Scene changes: a short, soft swish into every cut.
for c in CUTS[:-1]:
    add(c - 0.3, swish(0.45, 600, 2600), 0.07, pan=0.15, verb=0.15)

# 3. Main window rises: a low upward glide.
add(7.1, glide(220, 330, 0.9), 0.05, verb=0.2)

# 4. SimBrief profile: T/C and T/D chimes, the time pill pops.
add(12.5, bell(81, 1.5), 0.1, pan=-0.3, verb=0.5)
add(13.6, bell(78, 1.5), 0.1, pan=0.3, verb=0.5)
add(14.05, pop(), 0.12, verb=0.15)

# 5. Landing: touchdown thump, a few counter ticks, "smooth" chime.
add(16.2, thump(55, 0.6), 0.45)
tc, k = 16.2, 0
while tc < 17.3:  # the counter, slowing down as the number settles
    add(tc, tick(2000), 0.02, pan=0.2)
    k += 1
    tc += 0.06 + 0.02 * k
add(17.35, bell(86, 1.6), 0.09, verb=0.5)
add(17.35, bell(90, 1.6), 0.05, verb=0.5)

# 6. Friends: one pop per leaderboard row.
for i in range(4):
    add(19.3 + i * 0.15, pop(700 + 90 * i, 380 + 50 * i), 0.09, pan=-0.3 + 0.2 * i, verb=0.15)

# 7. End card: a short tonal lift into the hit, a low thump, call to action.
add(21.2, glide(300, 1200, 0.8), 0.04, verb=0.3)
add(22.0, thump(48, 1.0), 0.55)
for m, g, p in ((78, 0.07, -0.3), (81, 0.07, 0.3), (86, 0.05, 0)):
    add(22.0, bell(m, 2.5), g, pan=p, verb=0.6)
add(23.25, pop(1000, 500), 0.12, verb=0.2)

# 8. Friends edition: a hit with a full chord as the quote lands.
if FRIENDS:
    add(25.75, thump(48, 1.0), 0.5)
    add(25.75, keys_chord(CH["D"][0] + [74, 78, 81], 3.8, 2.8), 0.85, verb=0.6)
    for m, g, pn in ((81, 0.07, -0.3), (86, 0.06, 0.3), (90, 0.04, 0)):
        add(25.8, bell(m, 2.6), g, pan=pn, verb=0.6)
    add(26.25, pop(800, 420), 0.08, verb=0.2)
    add(27.0, bell(93, 1.4), 0.04, verb=0.6)

# ---------------------------------------------------------------- reverb + master
ir_t = tt(2.4)
irs = []
for _ in range(2):
    ir = rng.standard_normal(len(ir_t)) * np.exp(-ir_t / 0.32)
    ir = fft_filter(ir, lo=200, hi=6500)
    ir[: int(0.02 * SR)] = 0
    irs.append(ir / np.sqrt(np.sum(ir**2)))
size = 1 << int(np.ceil(np.log2(N + len(ir_t))))
for send, ir, out in ((SEND_L, irs[0], L), (SEND_R, irs[1], R)):
    wet = np.fft.irfft(np.fft.rfft(send, size) * np.fft.rfft(ir, size), size)[:N]
    out += wet * 0.4

gt = np.arange(N) / SR
fade = np.interp(gt, [0, 0.02, DUR - 1.4, DUR], [0, 1, 1, 0])
mix = np.stack([L, R]) * fade
mix = np.tanh(mix * 1.2) / 1.2
mix /= np.max(np.abs(mix)) / 0.89

args = [x for x in sys.argv[1:] if not x.startswith("--")]
out = args[0] if args else "spot.wav"
with wave.open(out, "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes((mix.T * 32767).astype("<i2").tobytes())
print(out)
