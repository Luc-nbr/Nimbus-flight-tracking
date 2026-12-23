/**
 * A small ZIP reader for imports. Only the file list is read up front; each
 * entry is unpacked when asked for, so a large archive never sits in memory
 * as a whole.
 */
export interface ZipEntry {
  name: string;
  /** Unpacked size in bytes, as the archive states it. */
  size: number;
  text: () => Promise<string>;
}

/** Nothing we import comes near this; it stops an archive that unpacks endlessly. */
const MAX_ENTRY = 256 * 1024 * 1024;

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

const view = async (b: Blob) => new DataView(await b.arrayBuffer());

export async function isZip(file: Blob): Promise<boolean> {
  if (file.size < 22) return false;
  const sig = (await view(file.slice(0, 4))).getUint32(0, true);
  return sig === LOCAL || sig === EOCD;
}

export async function readZip(file: Blob): Promise<ZipEntry[]> {
  // The end record sits at the very end, before a comment of at most 64 KB.
  const tailAt = Math.max(0, file.size - 65_557);
  const tail = await view(file.slice(tailAt));
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== EOCD) end--;
  if (end < 0) throw new Error("This is not a complete ZIP file. Download it again and retry.");
  const count = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const at = tail.getUint32(end + 16, true);
  if (count === 0xffff || size === 0xffffffff || at === 0xffffffff) throw new Error("This ZIP file is too large to read (over 4 GB or 65,535 files).");

  const dir = await view(file.slice(at, at + size));
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > dir.byteLength || dir.getUint32(p, true) !== CENTRAL) throw new Error("This ZIP file is damaged. Download it again and retry.");
    const flags = dir.getUint16(p + 8, true);
    const method = dir.getUint16(p + 10, true);
    const packed = dir.getUint32(p + 20, true);
    const unpacked = dir.getUint32(p + 24, true);
    const nameLen = dir.getUint16(p + 28, true);
    const local = dir.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nameLen)).replace(/\\/g, "/");
    p += 46 + nameLen + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
    if (name.endsWith("/")) continue;
    entries.push({ name, size: unpacked, text: () => unpack(file, name, { encrypted: Boolean(flags & 1), method, packed, unpacked, local }) });
  }
  return entries;
}

async function unpack(file: Blob, name: string, e: { encrypted: boolean; method: number; packed: number; unpacked: number; local: number }): Promise<string> {
  if (e.encrypted) throw new Error("This ZIP file has a password. Unpack it first and make a new ZIP without one.");
  if (e.unpacked > MAX_ENTRY) throw new Error(`${name} is too large to import.`);
  // The local header repeats the name, with its own extra field length.
  const head = await view(file.slice(e.local, e.local + 30));
  if (head.byteLength < 30 || head.getUint32(0, true) !== LOCAL) throw new Error(`${name} is damaged.`);
  const from = e.local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const body = file.slice(from, from + e.packed);
  if (e.method === 0) return body.text();
  if (e.method !== 8) throw new Error(`${name} uses a compression this app cannot read.`);
  const reader = body.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const utf8 = new TextDecoder();
  let out = "";
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + utf8.decode();
    read += value.byteLength;
    if (read > MAX_ENTRY) {
      void reader.cancel();
      throw new Error(`${name} is too large to import.`);
    }
    out += utf8.decode(value, { stream: true });
  }
}
