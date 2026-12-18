// Reading travel packs and writing return files (both are zip files).
// Packs can be large (hundreds of PDFs), so they are never loaded whole: the zip's table of
// contents is read from its end, and each PDF is cut straight out of the file (Blob.slice).

const u16 = (dv, o) => dv.getUint16(o, true);
const u32 = (dv, o) => dv.getUint32(o, true);
const u64 = (dv, o) => Number(dv.getBigUint64(o, true));

async function bytes(blob, start, end) {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

/** Table of contents of a zip file: Map name -> {offset, csize, size, method}. */
export async function readZip(file) {
  const tailLen = Math.min(file.size, 65557 + 20);
  const tail = await bytes(file, file.size - tailLen, file.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (u32(tail, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("This is not a RefME travel pack (no zip directory found).");
  let count = u16(tail, eocd + 10), cdSize = u32(tail, eocd + 12), cdOff = u32(tail, eocd + 16);
  if (cdOff === 0xffffffff || count === 0xffff || cdSize === 0xffffffff) {
    // ZIP64 (packs over 4 GB or with very many files)
    const loc = eocd - 20;
    if (loc < 0 || u32(tail, loc) !== 0x07064b50) throw new Error("Unsupported zip file.");
    const e64Off = u64(tail, loc + 8);
    const e64 = await bytes(file, e64Off, e64Off + 56);
    if (u32(e64, 0) !== 0x06064b50) throw new Error("Unsupported zip file.");
    count = u64(e64, 32); cdSize = u64(e64, 40); cdOff = u64(e64, 48);
  }
  const cd = await bytes(file, cdOff, cdOff + cdSize);
  const out = new Map();
  const dec = new TextDecoder();
  let p = 0;
  for (let i = 0; i < count && p + 46 <= cd.byteLength; i++) {
    if (u32(cd, p) !== 0x02014b50) break;
    const method = u16(cd, p + 10);
    let csize = u32(cd, p + 20), size = u32(cd, p + 24);
    const nlen = u16(cd, p + 28), xlen = u16(cd, p + 30), clen = u16(cd, p + 32);
    let off = u32(cd, p + 42);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nlen));
    // ZIP64 extra field holds the real values of fields set to 0xFFFFFFFF
    let x = p + 46 + nlen;
    const xend = x + xlen;
    while (x + 4 <= xend) {
      const id = u16(cd, x), len = u16(cd, x + 2);
      if (id === 0x0001) {
        let q = x + 4;
        if (size === 0xffffffff) { size = u64(cd, q); q += 8; }
        if (csize === 0xffffffff) { csize = u64(cd, q); q += 8; }
        if (off === 0xffffffff) { off = u64(cd, q); q += 8; }
      }
      x += 4 + len;
    }
    out.set(name, { offset: off, csize, size, method });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

/** One file from the zip, as a Blob of its own.
 *  The bytes are copied out: Safari (WebKit) can lose a slice's start position when a slice of a
 *  picked file is saved in IndexedDB, so every saved PDF became the pack's first one. */
export async function entryBlob(file, entry, type = "application/octet-stream") {
  const h = await bytes(file, entry.offset, entry.offset + 30);
  if (u32(h, 0) !== 0x04034b50) throw new Error("Damaged travel pack.");
  const start = entry.offset + 30 + u16(h, 26) + u16(h, 28);
  const raw = file.slice(start, start + entry.csize, type);
  if (entry.method === 0) return new Blob([await raw.arrayBuffer()], { type });
  if (entry.method === 8 && typeof DecompressionStream !== "undefined") {
    const s = raw.stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Blob([await new Response(s).arrayBuffer()], { type });
  }
  throw new Error("Unsupported compression in the travel pack.");
}

export async function entryText(file, entry) {
  return (await entryBlob(file, entry)).text();
}

// ------------------------------------------------------------------ writing (return files)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip (stored, not compressed) of [{name, data: Uint8Array}], as a Blob. */
export function writeZip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = f.data;
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); // UTF-8 names
    lh.setUint16(8, 0, true); lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(lh, name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true); ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
    central.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((n, x) => n + x.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/octet-stream" });
}

export async function sha1Hex(data) {
  const buf = data instanceof Blob ? await data.arrayBuffer() : data;
  const h = await crypto.subtle.digest("SHA-1", buf);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join("");
}
