/* Is the emitted bloom the tool's bloom?

   The bloom is the one layer whose whole content is spatial - twelve mirrored
   petals per ring - so a score over the song cannot tell a right bloom from a
   wrong one: both are "some light, some of the time". This states the tool's
   bloomLayer outright, in node, and diffs it pixel by pixel against what the
   converter emits for the same moment, with the amplitude taken from the
   emitted effect itself so that the staging gain cancels and what is left is
   the shape alone.

     ONLY=elements ONLYEL=bloom2 node convert.mjs Lalitha
     node bloomcheck.mjs bloom2

   Needs the server up for segments.json. Rebuild the whole sequence afterwards
   - the converter writes over lalitha.sequence.json. */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadSegments, segRelPos, newLeds, evalFloat } from '../www/ring/render.js';
await loadSegments('http://localhost:4411/ring/segments.json');

const here = path.dirname(fileURLToPath(import.meta.url));
const id = process.argv[2] || 'bloom2';
const proj = JSON.parse(fs.readFileSync(path.join(here, '..', 'projects', 'Lalitha.json'), 'utf8'));
const plan = proj.plan || proj;
const spec = plan.elements[id];
if (!spec || spec.effect !== 'bloom') { console.error(id + ' is not a bloom'); process.exit(1); }
const seq = JSON.parse(fs.readFileSync(path.join(here, 'lalitha.sequence.json'), 'utf8'));
const ARC = segRelPos('arc');
const MAXREL = 6 / 7;

/* app.js's bloomLayer, for one ring, with the amplitude handed in */
function toolRing(r, t, amt) {
  const barSec = spec.barSec ?? 2, bars = spec.bars ?? 1;
  const cycle = barSec * bars;
  const tail = spec.tail ?? 0.33, scatter = spec.scatter ?? 0;
  const every = Math.max(1, spec.every ?? 1);
  const out = new Array(144).fill(0);
  const off = scatter * (((r - 1) * 0.618033988749895) % 1);
  const head = (((t / cycle) + off) % 1) * MAXREL;
  for (let i = 0; i < 144; i++) {
    if (every > 1 && (((i / 12) | 0) + (r - 1)) % every !== 0) continue;
    const rp = ARC[i]; if (rp == null) continue;
    let d = head - rp; if (d < 0) d += MAXREL;
    if (d > tail * MAXREL) continue;
    const u = 1 - d / (tail * MAXREL);
    out[i] = amt * Math.sin(Math.PI * u);        // the lift, onto val 0
  }
  return out;
}

/* the emitted arc effect live at this moment, rendered the renderer's way */
function ringsRing(r, tms) {
  const thing = seq['ring' + r];
  const dur = thing.duration_ms;
  const t = tms % dur;
  const out = new Array(144).fill(0);
  let amt = null;
  for (const e of thing.effects) {
    const c = e.effect_config;
    if (c.segments !== 'arc' || !e.snake_brightness) continue;
    if (t < c.start_time || t > c.end_time) continue;
    let rel = (t - c.start_time) / Math.max(1, c.end_time - c.start_time);
    const cfg = e.snake_brightness;
    let head = evalFloat(cfg.head, rel);
    if (cfg.cyclic) head -= Math.trunc(head);
    const tl = evalFloat(cfg.tail_length, rel);
    // the hump is a fitted pair now, so its amplitude is read off the fit
    const mf = cfg.mult_factor_increase;
    amt = mf?.sin?.max ?? (mf?.comb2 ? mf.comb2.amount1 / 1.0736 : null);
    for (let i = 0; i < 144; i++) {
      const rp = ARC[i]; if (rp == null) continue;
      let idx; const tail = head - tl;
      if (cfg.cyclic && tail < 0) {
        const wt = tail + 1;
        if (rp >= wt) idx = (rp - wt) / tl;
        else if (rp <= head) idx = (1 - wt + rp) / tl;
        else continue;
      } else {
        if (rp < tail || rp > head) continue;
        idx = (rp - tail) / tl;
      }
      idx = Math.min(1, Math.max(0, idx));
      // the lift, the renderer's way, so two snakes meeting read as one
      const k = evalFloat(cfg.mult_factor_increase, idx);
      out[i] = out[i] + (1 - out[i]) * k;
    }
  }
  return { out, amt };
}

/* every moment this bloom is actually emitted at, sampled across it */
const live = [];
for (const e of seq.ring1.effects)
  if (e.effect_config.segments === 'arc' && e.snake_brightness)
    live.push([e.effect_config.start_time, e.effect_config.end_time]);
if (!live.length) { console.error('nothing on arc - build with ONLY=elements ONLYEL=' + id); process.exit(1); }
live.sort((a, b) => a[0] - b[0]);
console.log(id + ': ' + live.length + ' windows on arc, '
  + (live[0][0] / 1000).toFixed(1) + 's to ' + (live.at(-1)[1] / 1000).toFixed(1) + 's');

let sum = 0, n = 0, worst = 0, worstAt = null, litT = 0, litR = 0;
for (const [a, b] of live) {
  for (let q = 0; q < 24; q++) {
    const ms = a + (b - a) * (q + 0.5) / 24;
    for (let r = 1; r <= 12; r++) {
      const { out, amt } = ringsRing(r, ms);
      if (amt == null) continue;
      const tl = toolRing(r, ms / 1000, amt);
      for (let i = 0; i < 144; i++) {
        if (ARC[i] == null) continue;
        const d = Math.abs(out[i] - tl[i]);
        sum += d; n++;
        if (tl[i] > 0.02) litT++;
        if (out[i] > 0.02) litR++;
        if (d > worst) { worst = d; worstAt = [r, i, (ms / 1000).toFixed(2)]; }
      }
    }
  }
}
console.log('mean |dval| per arc pixel  ' + (sum / n).toFixed(4));
console.log('lit pixels   tool ' + litT + '   rings ' + litR
  + '   (' + (litR / Math.max(1, litT)).toFixed(2) + 'x)');
console.log('worst single pixel ' + worst.toFixed(3) + '  at ring ' + worstAt[0]
  + ' pixel ' + worstAt[1] + ' ' + worstAt[2] + 's');
