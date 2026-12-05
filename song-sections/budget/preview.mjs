/* Render the sequence this folder produces, through the same renderer the
   controllers run, and write it out as a picture.

   Counting effects says whether a song fits. It says nothing about whether it
   looks like anything - 43 of Lalitha's cues were brightening where they should
   have dimmed, and every count was green throughout. One frame would have shown
   it. This is that frame.

   Needs the tool's server up for the segment map:  python server.py --port 4411
   Usage: node preview.mjs <out.png> [sec,sec,sec...]                            */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { loadSegments, renderRing, newLeds, hsvRgb, PIXEL_POS } from '../www/ring/render.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2] || path.join(HERE, 'preview.png');
const TIMES = (process.argv[3] || '8,40,100,200,360,400,500,644').split(',').map(Number);

await loadSegments('http://localhost:4411/ring/segments.json');
const seq = JSON.parse(fs.readFileSync(path.join(HERE, 'lalitha.sequence.json'), 'utf8'));

// --- the smallest PNG writer that is still a PNG -----------------------------
const CRC = (() => { const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return b => { let c = -1; for (const x of b) c = t[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
})();
function png(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(CRC(td), 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// --- one frame of the wall ----------------------------------------------------
const CELL = 300, COLS = 4, DOT = 3;
const rows = Math.ceil(TIMES.length / COLS);
const W = CELL * COLS, H = CELL * rows;
const img = Buffer.alloc(W * H * 3, 10);                      // near-black ground

const leds = {}; for (let r = 1; r <= 12; r++) leds[r] = newLeds();
const stats = [];
TIMES.forEach((sec, k) => {
  const ox = (k % COLS) * CELL, oy = Math.floor(k / COLS) * CELL;
  let lit = 0, sum = 0;
  for (let r = 1; r <= 12; r++) renderRing(seq['ring' + r], sec * 1000, leds[r]);
  for (const q of PIXEL_POS) {
    const px = leds[q.r][q.index];
    const [R, G, Bl] = hsvRgb(px);
    if (px.val > 0.02) { lit++; sum += px.val; }
    const cx = ox + Math.round((q.x * 0.5 + 0.5) * (CELL - 8)) + 4;
    const cy = oy + Math.round((q.y * 0.5 + 0.5) * (CELL - 8)) + 4;
    for (let dy = -DOT; dy <= DOT; dy++) for (let dx = -DOT; dx <= DOT; dx++) {
      if (dx * dx + dy * dy > DOT * DOT) continue;
      const x = cx + dx, y = cy + dy;
      if (x < ox || y < oy || x >= ox + CELL || y >= oy + CELL) continue;
      const o = (y * W + x) * 3;
      img[o] = Math.max(img[o], R | 0);
      img[o + 1] = Math.max(img[o + 1], G | 0);
      img[o + 2] = Math.max(img[o + 2], Bl | 0);
    }
  }
  stats.push({ sec, lit, mean: lit ? sum / lit : 0 });
});
fs.writeFileSync(OUT, png(W, H, img));
console.log('wrote ' + OUT + '  (' + COLS + ' per row, in this order)');
for (const s of stats)
  console.log('  ' + String(s.sec + 's').padStart(6) + '  pixels lit ' + String(s.lit).padStart(5)
    + ' of 1728   mean val ' + s.mean.toFixed(3));
