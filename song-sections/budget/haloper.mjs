import fs from 'fs';
import { radiusSampler, fitHarmonics } from './halofit.mjs';
const P = JSON.parse(fs.readFileSync('../projects/Lalitha.json','utf8'));
const B = P.boundariesMs, lv = P.plan.staging.levels;
console.log('halo     section        loops   err over 1 loop   err over the whole section');
for (const [id, spec] of Object.entries(P.plan.elements)) {
  if (spec.effect !== 'halo') continue;
  const row = lv['element:' + id] || [];
  for (let i = 0; i < 16; i++) {
    if ((row[i] || 0) <= 0) continue;
    const s = radiusSampler(spec);
    const a = B[i] / 1000, len = (B[i+1] - B[i]) / 1000;
    const loops = Math.max(1, Math.round(len / 16));
    const fit = fitHarmonics(s, a, 16, 6);
    if (!fit) continue;
    const approx = x => fit.a0 + fit.keep.reduce((t, k) => t + k.amp * Math.sin(2*Math.PI*(k.k*x + k.phase)), 0);
    // the controller repeats the loop fit; score it against the real section
    let err = 0, n = 0, last = fit.a0;
    for (let q = 0; q < 400; q++) {
      const t = a + len * q / 400;
      const v = s(t); const real = v == null ? last : (last = v);
      const x = ((t - a) / 16) % 1;
      err += Math.abs(real - approx(x)); n++;
    }
    console.log(id.padEnd(8), (P.labels[i]||'').padEnd(14), String(loops).padStart(5),
      fit.meanErr.toFixed(4).padStart(16), (err/n).toFixed(4).padStart(26),
      (err/n > 0.12 ? '   <- not periodic' : ''));
  }
}
