// Loads the OurAirports database (public domain) into the `airports` table.
//
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npm run db:seed-airports
//
// The service role key is only used on your own machine for this one import.
import { createClient } from '@supabase/supabase-js';

const SOURCE = 'https://davidmegginson.github.io/ourairports-data/airports.csv';
const KEEP = new Set(['large_airport', 'medium_airport', 'small_airport', 'seaplane_base', 'heliport']);

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY first.');
  process.exit(1);
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

console.log('Downloading', SOURCE);
const res = await fetch(SOURCE);
if (!res.ok) throw new Error(`Download failed: ${res.status}`);
const [header, ...rows] = parseCsv(await res.text());
const col = Object.fromEntries(header.map((h, i) => [h, i]));

const airports = rows
  .filter((r) => KEEP.has(r[col.type]))
  .map((r) => ({
    ident: r[col.ident],
    type: r[col.type],
    name: r[col.name],
    latitude: Number(r[col.latitude_deg]),
    longitude: Number(r[col.longitude_deg]),
    elevation_ft: r[col.elevation_ft] ? Math.round(Number(r[col.elevation_ft])) : null,
    iso_country: r[col.iso_country] || null,
    municipality: r[col.municipality] || null,
    iata_code: r[col.iata_code] || null,
  }))
  .filter((a) => a.ident && Number.isFinite(a.latitude) && Number.isFinite(a.longitude));

const supabase = createClient(url, key, { auth: { persistSession: false } });
const BATCH = 2000;
for (let i = 0; i < airports.length; i += BATCH) {
  const { error } = await supabase.from('airports').upsert(airports.slice(i, i + BATCH));
  if (error) throw new Error(error.message);
  process.stdout.write(`\r${Math.min(i + BATCH, airports.length)} / ${airports.length} airports`);
}
console.log('\nDone.');
