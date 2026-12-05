import fs from 'fs';
import { score } from './toolbed.mjs';
const P = JSON.parse(fs.readFileSync('../projects/Lalitha.json','utf8'));
const acc = score(2000);
let tot = 0, fr = 0;
console.log('sec  label           speedStops  mean |dval| vs the tool');
for (const [i, a] of Object.entries(acc)) {
  const s = P.plan.sections.find(x => x.i === +i);
  const m = a.sum / a.frames; tot += a.sum; fr += a.frames;
  const bar = '#'.repeat(Math.min(40, Math.round(m * 400)));
  console.log(String(i).padStart(3), (P.labels[i]||'').padEnd(15),
    (s?.speedStops ? 'yes' : '-').padStart(10), '  ' + m.toFixed(4).padStart(7) + '  ' + bar);
}
console.log('\nwhole song mean |dval|:', (tot/fr).toFixed(4));
