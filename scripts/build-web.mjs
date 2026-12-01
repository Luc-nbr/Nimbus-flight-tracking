// Builds kronosflight.nl: the website (website/) with the web companion (the
// app built for the browser) under /app/. Output: website/dist.
//   VITE_SUPABASE_URL=… VITE_SUPABASE_ANON_KEY=… node scripts/build-web.mjs
import { execSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";

const run = (cmd, env = {}) => execSync(cmd, { stdio: "inherit", env: { ...process.env, ...env } });

if (!process.env.VITE_SUPABASE_URL || !process.env.VITE_SUPABASE_ANON_KEY) {
  console.warn("VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are not set: the web companion will not be able to sign in.");
}

run("npm run build -w website");
run("npm run build -w app", { WEB_BASE: "/app/" });

const out = "website/dist/app";
if (existsSync(out)) rmSync(out, { recursive: true });
cpSync("app/dist", out, { recursive: true });
console.log("Built website/dist (website + web companion at /app/).");
