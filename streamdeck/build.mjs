// Bundles the plugin into one file the Stream Deck app runs with its own Node.js,
// and writes its images: the default key images (from src/keys.ts, the same
// drawing the plugin uses at runtime), the action list icons and the plugin icon.
import { build } from "esbuild";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const PLUGIN = "com.kronosflight.flight.sdPlugin";

await build({
  entryPoints: ["src/plugin.ts"],
  outfile: `${PLUGIN}/bin/plugin.js`,
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  // Bundled CommonJS dependencies (ws) still call require() for Node's own modules.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  legalComments: "none",
  logLevel: "info",
});

const write = (path, text) => {
  mkdirSync(dirname(join(PLUGIN, path)), { recursive: true });
  writeFileSync(join(PLUGIN, path), text);
};

// Default key images, before the plugin draws the live ones.
const keysJs = await build({ entryPoints: ["src/keys.ts"], bundle: true, format: "esm", platform: "node", write: false });
const keys = await import(`data:text/javascript;base64,${Buffer.from(keysJs.outputFiles[0].text).toString("base64")}`);
const svgOf = (dataUrl) => decodeURIComponent(dataUrl.slice("data:image/svg+xml,".length));
write("imgs/keys/print.svg", svgOf(keys.printKey("PRINT", "flight papers")));
write("imgs/keys/reload.svg", svgOf(keys.reloadKey("SIMBRIEF", "reload plan")));
write("imgs/keys/status.svg", svgOf(keys.statusKey("KRONOS", "STATUS", "your flight", "accent")));
write("imgs/keys/start.svg", svgOf(keys.startKey("START", "flight")));
write("imgs/keys/control.svg", svgOf(keys.controlKey("Your key", "")));
write("imgs/keys/pa-play.svg", svgOf(keys.paKey("speaker", "ANNOUNCE", "cabin PA")));
write("imgs/keys/pa-live.svg", svgOf(keys.paKey("mic", "LIVE PA", "hold to talk")));
write("imgs/keys/pa-record.svg", svgOf(keys.paKey("rec", "RECORD", "start")));
write("imgs/keys/pa-replay.svg", svgOf(keys.paKey("replay", "REPLAY", "last recording")));
write("imgs/keys/pa-music.svg", svgOf(keys.paKey("music", "MUSIC", "boarding")));
write("imgs/keys/pa-volume.svg", svgOf(keys.paKey("speaker", "VOLUME", "cabin PA")));
write("imgs/keys/pa-stop.svg", svgOf(keys.paKey("stop", "STOP", "all sounds")));
write("imgs/keys/pa-chime.svg", svgOf(keys.paKey("chime", "CHIME", "ding dong")));
write("imgs/keys/pa-reset.svg", svgOf(keys.paKey("reset", "NEW FLIGHT", "re-arm all")));

// Action list and category icons: white on transparent.
const icon = (size, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>\n`;
const printer = '<path d="M6 8V3h8v5"/><rect x="2.5" y="8" width="15" height="6.5" rx="1.2"/><path d="M6 12h8v5H6z"/>';
write("imgs/actions/print.svg", icon(20, printer));
write("imgs/actions/reload.svg", icon(20, '<path d="M16.5 10a6.5 6.5 0 1 1-1.9-4.6"/><path d="M16.5 3v4h-4"/>'));
write("imgs/actions/status.svg", icon(20, '<rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M5.5 8h9M5.5 11h6M5.5 14h4"/>'));
write("imgs/actions/start.svg", icon(20, '<path d="M6 4l10 6-10 6z" fill="#FFFFFF"/>'));
write("imgs/actions/control.svg", icon(20, '<circle cx="10" cy="10" r="7.5"/><path d="M10 10V4.5"/>'));
write("imgs/actions/pa-play.svg", icon(20, '<path d="M2.5 7.5h3.5l5-4v13l-5-4H2.5z"/><path d="M14 6.5a4.5 4.5 0 0 1 0 7M16.5 4a8 8 0 0 1 0 12"/>'));
write("imgs/actions/pa-live.svg", icon(20, '<rect x="7" y="2" width="6" height="10" rx="3"/><path d="M4 9.5a6 6 0 0 0 12 0M10 15.5V18M7 18h6"/>'));
write("imgs/actions/pa-record.svg", icon(20, '<circle cx="10" cy="10" r="7.5"/><circle cx="10" cy="10" r="3.5" fill="#FFFFFF"/>'));
write("imgs/actions/pa-replay.svg", icon(20, '<path d="M3.5 10a6.5 6.5 0 1 0 1.9-4.6"/><path d="M3.5 3v4h4"/><path d="M8.5 7.5l4 2.5-4 2.5z" fill="#FFFFFF"/>'));
write("imgs/actions/pa-music.svg", icon(20, '<path d="M7.5 15V4l9-2v11"/><circle cx="5" cy="15" r="2.5"/><circle cx="14" cy="13" r="2.5"/>'));
write("imgs/actions/pa-volume.svg", icon(20, '<path d="M2.5 7.5H5l4-3.5v12l-4-3.5H2.5z"/><path d="M12.5 13l2-6 2 6M12 16.5h6"/>'));
write("imgs/actions/pa-stop.svg", icon(20, '<rect x="4.5" y="4.5" width="11" height="11" rx="1.5" fill="#FFFFFF"/>'));
write("imgs/actions/pa-chime.svg", icon(20, '<path d="M5 14V9a5 5 0 0 1 10 0v5l1.5 2h-13z"/><path d="M8.5 18a1.5 1.5 0 0 0 3 0"/>'));
write("imgs/actions/pa-reset.svg", icon(20, '<path d="M16.5 10a6.5 6.5 0 1 1-1.9-4.6"/><path d="M16.5 3v4h-4"/><circle cx="10" cy="10" r="1.5" fill="#FFFFFF"/>'));
// The category: a swept wing, Kronos Flight's mark in one line.
write("imgs/category.svg", icon(28, '<path d="M2 12.5l16-7-5 9-3-2.5-4 4 .5-4.5z"/>'));

// The plugin icon in Stream Deck's preferences: the app icon.
copyFileSync("../app/src-tauri/icons/128x128@2x.png", join(PLUGIN, "imgs/plugin.png"));
copyFileSync("../app/src-tauri/icons/icon.png", join(PLUGIN, "imgs/plugin@2x.png"));
console.log("images written");
