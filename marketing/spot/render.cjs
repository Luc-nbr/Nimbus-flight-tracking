// Renders spot.html frame by frame: window.render(t) sets every element for time t.
//   node render.cjs <fps> <outDir> [only comma-separated seconds for stills]
//   FRIENDS=1 node render.cjs ...   renders the friends edition (30 s, with the quote)
const { chromium } = require("playwright");
const fs = require("fs");
const [, , fps, outDir, stills] = process.argv;
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const errs = [];
  p.on("pageerror", (e) => errs.push(String(e)));
  await p.goto("file://" + __dirname + "/spot.html" + (process.env.FRIENDS === "1" ? "?friends=1" : ""));
  await p.waitForFunction(() => document.body.dataset.ready === "1");
  await p.evaluate(() => document.fonts.ready);
  fs.mkdirSync(outDir, { recursive: true });
  const times = stills ? stills.split(",").map(Number) : null;
  const dur = await p.evaluate(() => window.DUR);
  const n = times ? times.length : Math.round(dur * Number(fps));
  for (let i = 0; i < n; i++) {
    const t = times ? times[i] : i / Number(fps);
    await p.evaluate((t) => window.render(t), t);
    await p.screenshot({ path: `${outDir}/${String(i).padStart(4, "0")}.jpg`, type: "jpeg", quality: 92 });
  }
  console.log(JSON.stringify({ frames: n, errs }));
  await b.close();
})();
