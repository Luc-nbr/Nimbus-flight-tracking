# Promo spot

`spot.html` is a 26-second animation (1920×1080) driven by `window.render(t)`:
every element is set for time `t`, so frames render exactly. To render it again
after changing text or timing:

```bash
node marketing/spot/render.cjs 30 /tmp/frames
ffmpeg -framerate 30 -i /tmp/frames/%04d.jpg -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -movflags +faststart marketing/kronos-flight-spot.mp4
```

`main.png` is the app's main screen (blue accent, dark map); `land-dots.js` the
dotted globe. Fonts come from the repository's node_modules (run `npm install`).
