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

// Action list and category icons: white on transparent.
const icon = (size, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>\n`;
const printer = '<path d="M6 8V3h8v5"/><rect x="2.5" y="8" width="15" height="6.5" rx="1.2"/><path d="M6 12h8v5H6z"/>';
write("imgs/actions/print.svg", icon(20, printer));
write("imgs/actions/reload.svg", icon(20, '<path d="M16.5 10a6.5 6.5 0 1 1-1.9-4.6"/><path d="M16.5 3v4h-4"/>'));
write("imgs/actions/status.svg", icon(20, '<rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M5.5 8h9M5.5 11h6M5.5 14h4"/>'));
write("imgs/actions/start.svg", icon(20, '<path d="M6 4l10 6-10 6z" fill="#FFFFFF"/>'));
// The category: a swept wing, Kronos Flight's mark in one line.
write("imgs/category.svg", icon(28, '<path d="M2 12.5l16-7-5 9-3-2.5-4 4 .5-4.5z"/>'));

// The plugin icon in Stream Deck's preferences: the app icon.
copyFileSync("../app/src-tauri/icons/128x128@2x.png", join(PLUGIN, "imgs/plugin.png"));
copyFileSync("../app/src-tauri/icons/icon.png", join(PLUGIN, "imgs/plugin@2x.png"));
console.log("images written");
