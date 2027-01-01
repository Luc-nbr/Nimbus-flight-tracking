// The bug reports pilots sent, to read them. Needs a signed-in Supabase CLI
// (npx supabase login) and SUPABASE_PROJECT_ID in the environment.
//   node scripts/bug-reports.mjs            the newest 30
//   node scripts/bug-reports.mjs 1a2b3c4d   one of them, with its log, as a file in bug-reports/
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const id = process.argv[2];
if (id && !/^[0-9a-f-]{4,36}$/i.test(id)) throw new Error("The number of a report has only 0-9, a-f and dashes.");

function query(sql) {
  const dir = mkdtempSync(join(tmpdir(), "kronos-"));
  const file = join(dir, "query.sql");
  try {
    writeFileSync(file, sql);
    const out = execFileSync("npx", ["--no-install", "supabase", "db", "query", "--remote", "--read-only", "-f", `"${file}"`, "--output-format", "json"], { shell: true, maxBuffer: 64e6, encoding: "utf8" });
    const all = JSON.parse(out.slice(out.search(/[[{]/)));
    return Array.isArray(all) ? all : (all.rows ?? all.result ?? []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (!id) {
  const rows = query("select left(id::text, 8) as report, to_char(created_at, 'YYYY-MM-DD HH24:MI') as sent, kind, platform, app_version as version, left(note, 80) as note from public.bug_reports order by created_at desc limit 30");
  if (rows.length) console.table(rows);
  else console.log("No reports.");
} else {
  const [r] = query(`select * from public.bug_reports where id::text like '${id.toLowerCase()}%' order by created_at desc limit 1`);
  if (!r) throw new Error("There is no such report.");
  const log = r.log_gz ? gunzipSync(Buffer.from(r.log_gz, "base64")).toString("utf8") : "No log.";
  mkdirSync("bug-reports", { recursive: true });
  const file = join("bug-reports", `${r.id.slice(0, 8)}.txt`);
  writeFileSync(file, `${r.kind}, ${r.platform} ${r.app_version}, ${r.created_at}\n${r.note ?? ""}\n\n${r.details}\n\nLog\n${log}`);
  console.log(file);
}
