import fs from 'fs';
import { radiusSampler, fitHarmonics } from './halofit.mjs';
const P = JSON.parse(fs.readFileSync('../projects/Lalitha.json','utf8'));
const B = P.boundariesMs, lv = P.plan.staging.levels;
console.log('fitting the WHOLE section (repeat_num 1), error by number of terms');
console.log('halo     section        len     K=6     K=10    K=14    K=20    K=28');
for (const [id, spec] of Object.entries(P.plan.elements)) {
  if (spec.effect !== 'halo') continue;
  const row = lv['element:' + id] || [];
  for (let i = 0; i < 16; i++) {
    if ((row[i] || 0) <= 0) continue;
    const s = radiusSampler(spec);
    const a = B[i] / 1000, len = (B[i+1] - B[i]) / 1000;
    const out = [6,10,14,20,28].map(K => {
      const f = fitHarmonics(s, a, len, K, 512);
      return f ? f.meanErr.toFixed(4) : '  -  ';
    });
    console.log(id.padEnd(8), (P.labels[i]||'').padEnd(14), String(Math.round(len)).padStart(4),
      '  ' + out.map(x => String(x).padStart(6)).join('  '));
  }
}
