# Promo spot

`spot.html` is a 26-second animation (1920×1080) driven by `window.render(t)`:
every element is set for time `t`, so frames render exactly. To render it again
after changing text or timing:

```bash
node marketing/spot/render.cjs 30 /tmp/frames
ffmpeg -framerate 30 -i /tmp/frames/%04d.jpg -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -movflags +faststart /tmp/spot-video.mp4
```

`main.png` is the app's main screen (blue accent, dark map); `land-dots.js` the
dotted globe. Fonts come from the repository's node_modules (run `npm install`).

## Sound

`sound.py` makes the soundtrack from code (numpy only, no samples or licences):
original music in D major at 150 BPM plus sound effects timed to the scenes
(the aircraft flying into the logo, a soft swish on every cut, T/C and T/D
chimes, the touchdown, the leaderboard rows, the end card). There is no held
pad: chords are short hits that decay every bar, and the effects stay clean
and mostly tonal. If you change the timing in
`spot.html`, change the times in `sound.py` too.

```bash
python3 marketing/spot/sound.py /tmp/spot-raw.wav
ffmpeg -i /tmp/spot-raw.wav -af loudnorm=I=-14:TP=-1.5:LRA=11 -ar 48000 /tmp/spot.wav
ffmpeg -i /tmp/spot-video.mp4 -i /tmp/spot.wav -map 0:v -map 1:a -c:v copy -c:a aac -b:a 192k -shortest -movflags +faststart marketing/kronos-flight-spot.mp4
```

For `kronos-flight-spot-discord.mp4` (under Discord's 10 MB): encode the video
with `-crf 28` and the sound with `-b:a 128k`.

## Private edition

`spot.html?friends=1` adds four seconds with a quote card after the end card,
for sharing privately. The text lives in `friends.local.js`
(`window.QUOTE = { line1, line2, accent, sub }`), which is git-ignored, as are
the rendered `marketing/*friends*` videos: none of it goes into this public
repository.

```bash
FRIENDS=1 node marketing/spot/render.cjs 30 /tmp/frames
python3 marketing/spot/sound.py /tmp/spot-raw.wav --friends
```
