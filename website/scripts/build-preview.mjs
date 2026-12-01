// Builds a flat, relative-path copy of the site in dist-preview/ (index.html,
// download.html, privacy.html side by side) for hosts that serve one folder,
// such as a claude.ai Artifact preview. The real site uses `npm run build`.
import { execSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";

const out = "dist-preview";
rmSync(out, { recursive: true, force: true });
execSync(`npx vite build --base ./ --outDir ${out}`, { stdio: "inherit", env: { ...process.env, VITE_FLAT: "1" } });
for (const p of ["download", "privacy"]) {
  const src = `${out}/${p}/index.html`;
  writeFileSync(`${out}/${p}.html`, readFileSync(src, "utf8").replaceAll("../", "./"));
  rmSync(`${out}/${p}`, { recursive: true });
}
if (existsSync(`${out}/CNAME`)) rmSync(`${out}/CNAME`);
console.log(`Preview ready in website/${out}/`);
