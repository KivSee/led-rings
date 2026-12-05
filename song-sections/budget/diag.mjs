import fs from 'fs';
import { loadSegments, renderRing, newLeds, effectRelTime } from '../www/ring/render.js';
await loadSegments('http://localhost:4411/ring/segments.json');
const seq = JSON.parse(fs.readFileSync('lalitha.sequence.json','utf8'));
const T = Number(process.argv[2] || 360) * 1000;
const ring = seq.ring1;

const active = ring.effects.filter(e => effectRelTime(e.effect_config, T % ring.duration_ms) !== undefined);
const by = {};
for (const e of active) {
  const k = (Object.keys(e).find(k => k !== 'effect_config') || '?') + ' on ' + (e.effect_config.segments || 'all');
  by[k] = (by[k] || 0) + 1;
}
console.log('at ' + (T/1000) + 's, ring1: ' + active.length + ' of ' + ring.effects.length + ' effects are live');
for (const [k,v] of Object.entries(by).sort((a,b)=>b[1]-a[1])) console.log('   ', String(v).padStart(4), k);

// add them one kind at a time and watch the picture change
const leds = newLeds();
const spread = () => { const hs = leds.filter(p=>p.val>0.02).map(p=>p.hue);
  if (!hs.length) return 'nothing lit';
  const uniq = new Set(hs.map(h=>Math.round(((h%1)+1)%1*20))).size;
  const mv = leds.reduce((s,p)=>s+p.val,0)/leds.length;
  const ms = leds.reduce((s,p)=>s+p.sat,0)/leds.length;
  return 'lit ' + hs.length + '  distinct hues ' + uniq + '/20  mean val ' + mv.toFixed(2) + '  mean sat ' + ms.toFixed(2); };

console.log('\nbuilding the frame up, in the order the controller applies it:');
let n = 0;
for (const e of ring.effects) {
  const rel = effectRelTime(e.effect_config, T % ring.duration_ms);
  if (rel === undefined) continue;
  renderRing({ effects: ring.effects.slice(0, ring.effects.indexOf(e)+1), duration_ms: ring.duration_ms }, T, leds);
  n++;
  const kind = Object.keys(e).find(k => k !== 'effect_config');
  if (n <= 14 || n % 25 === 0) console.log('   after ' + String(n).padStart(3) + ' (' + kind + ' on ' + (e.effect_config.segments||'all') + ')  ' + spread());
}
