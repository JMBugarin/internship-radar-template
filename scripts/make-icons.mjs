// Renders the app icon to PNG (no dependencies). Run: node scripts/make-icons.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const BG = [0x1f, 0x5f, 0xd1];
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};

// Coverage of white strokes at a point in the 64-unit design space.
function white(x, y) {
  const d = Math.hypot(x - 32, y - 32);
  let a = 0;
  if (Math.abs(d - 20) <= 1.5) a = Math.max(a, 0.45);
  if (Math.abs(d - 11) <= 1.5) a = Math.max(a, 0.75);
  if (d <= 4) a = 1;
  // Sweep line from (32,32) to (48,18), width 4, round caps.
  const vx = 16, vy = -14, len2 = vx * vx + vy * vy;
  const t = Math.max(0, Math.min(1, ((x - 32) * vx + (y - 32) * vy) / len2));
  if (Math.hypot(x - 32 - t * vx, y - 32 - t * vy) <= 2) a = 1;
  return a;
}

function inside(x, y, full) {
  if (full) return true;
  const r = 14;
  const cx = Math.min(Math.max(x, r), 64 - r);
  const cy = Math.min(Math.max(y, r), 64 - r);
  return Math.hypot(x - cx, y - cy) <= r;
}

function png(size, full) {
  const S = 4;
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, al = 0;
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        const x = ((px + (sx + 0.5) / S) / size) * 64;
        const y = ((py + (sy + 0.5) / S) / size) * 64;
        if (!inside(x, y, full)) continue;
        const w = white(x, y);
        r += BG[0] * (1 - w) + 255 * w;
        g += BG[1] * (1 - w) + 255 * w;
        b += BG[2] * (1 - w) + 255 * w;
        al += 1;
      }
      const o = 1 + px * 4;
      const n = S * S;
      if (al) {
        row[o] = Math.round(r / al);
        row[o + 1] = Math.round(g / al);
        row[o + 2] = Math.round(b / al);
      }
      row[o + 3] = Math.round((al / n) * 255);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

writeFileSync('public/apple-touch-icon.png', png(180, true));
writeFileSync('public/icon-192.png', png(192, false));
writeFileSync('public/icon-512.png', png(512, false));
console.log('icons written');
