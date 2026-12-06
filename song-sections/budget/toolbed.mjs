/* The tool's bed, computed exactly, with no canvas in the way.

   Scraping the tool's canvas does not work: it draws each LED as a disc about
   2.4 px across on a 567 px canvas, so the discs overlap and sampling an LED's
   centre reads its neighbours. Every "lit" count taken that way is inflated.

   app.js's bed is short enough to state outright, so this states it: render the
   preset at the tool's phase, then apply the section's own walk. Compare that
   against what the converter emits, LED by LED.                              */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadSegments, renderRing, newLeds, presetDuration } from '../www/ring/render.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SPLIT = path.join(HERE, '..') + '/';
const REPO = [path.join(HERE,'..','..'), path.join(HERE,'..','..','..','led-rings')]
  .find(p => fs.existsSync(path.join(p,'presets'))) + '/';
await loadSegments('http://localhost:4411/ring/segments.json');

const P = JSON.parse(fs.readFileSync(path.join(SPLIT,'projects','Lalitha.json'),'utf8'));
const plan = P.plan, lv = plan.staging.levels, B = P.boundariesMs, ST = plan.staging;
const SETTLE = ST.settleLoops??3, DUCK = ST.duck??0.55, SPOT = (ST.spotlight??100)/100, LOOPMS = 16000;
const smooth = k => k*k*(3-2*k);
const atStops = (st,u,fb) => { if(!Array.isArray(st)||!st.length) return fb;
  if(u<=st[0][0]) return st[0][1];
  for(let i=1;i<st.length;i++){ const [a,va]=st[i-1],[c,vc]=st[i];
    if(u<=c) return c===a?vc:va+(vc-va)*((u-a)/(c-a)); }
  return st[st.length-1][1]; };
const hueWalk = st => { const o=[[st[0][0],st[0][1]]];
  for(let i=1;i<st.length;i++){ let v=st[i][1]; const p=o[i-1][1];
    while(v-p>0.5) v-=1; while(v-p<-0.5) v+=1; o.push([st[i][0],v]); } return o; };
const debutAtMs = (key,i) => { if(!key.startsWith('poi:')) return B[i];
  const want=key.slice(4); let at=Infinity;
  for(const q of (P.pois||[])){ if(q.ms<B[i]||q.ms>=B[i+1]) continue;
    if(String(q.label||q.kind||'')!==want) continue; if(q.ms<at) at=q.ms; } return at; };
export const gainAt = (key,i,ms) => { const row=lv[key]; if(!row) return 1;
  let g=(row[i]??0)/100; if(g<=0) return 0;
  const loopsIn=(ms-B[i])/LOOPMS;
  if(ST.debut?.[key]===i && loopsIn<SETTLE){ const k=Math.min(1,Math.max(0,loopsIn/SETTLE));
    g=SPOT+(g-SPOT)*smooth(k); }
  else { let from=Infinity;
    for(const [k2,d] of Object.entries(ST.debut||{})){ if(k2===key||d!==i) continue;
      if(((lv[k2]||[])[i]??0)>0) from=Math.min(from,debutAtMs(k2,i)); }
    const since=(ms-from)/LOOPMS;
    if(since>=0&&since<SETTLE){ const k=Math.min(1,Math.max(0,since/SETTLE));
      g*=DUCK+(1-DUCK)*smooth(k); } }
  return g; };

const presets = {};
const secAt = ms => { for(let i=0;i<B.length-1;i++) if(ms>=B[i]&&ms<B[i+1]) return i; return -1; };

export const sectionAt = secAt;

export function toolBed(ms){
  const leds = {}; for(let r=1;r<=12;r++) leds[r]=newLeds();
  const i = secAt(ms); if(i<0) return leds;
  const s = plan.sections.find(x=>x.i===i); if(!s) return leds;
  const a=B[i], b=B[i+1], len=b-a;
  const f = path.join(REPO,'presets',s.preset+'.json');
  if(!fs.existsSync(f)) return leds;
  const pre = presets[s.preset] ||= JSON.parse(fs.readFileSync(f,'utf8'));
  const su = (ms-a)/Math.max(1,len);
  const rate = (P.estimatedBpm||120)/120 * atStops(s.speedStops, su, s.speed??1);
  const dur = presetDuration(pre) || 30000;
  const chain = s.chainMs ?? 0;
  for(let r=1;r<=12;r++)
    renderRing(pre['ring'+r], ((ms-a)*rate + (chain*(r-1))/12 + dur) % dur, leds[r]);
  let u = su;
  if(s.stepSec){ const n=Math.max(1,Math.round(len/1000/s.stepSec));
    u = Math.min(n-1,Math.floor(u*n))/Math.max(1,n-1); }
  const hue = atStops(s.hueStops?hueWalk(s.hueStops):null, u, s.hue??0);
  const bright = atStops(s.brightStops, u, s.bright??1) * gainAt('sec:'+i, i, ms);
  const sat = atStops(s.satStops, u, s.sat??1);
  if(hue || Math.abs(bright-1)>1e-6 || sat!==1)
    for(let r=1;r<=12;r++) for(const q of leds[r]){ q.hue+=hue; q.val*=bright; q.sat*=sat; }
  return leds;
}

if (process.argv[1] && process.argv[1].endsWith('toolbed.mjs')) {
  const mine = JSON.parse(fs.readFileSync(path.join(HERE,'lalitha.sequence.json'),'utf8'));
  const mleds = {}; for(let r=1;r<=12;r++) mleds[r]=newLeds();
  const TIMES=(process.argv[2]||'8,40,100,200,360,400,500,644').split(',').map(Number);
  console.log('  sec   mean |dval|   mean |dhue|   pixels off by >0.05 val   tool lit / mine');
  for(const sec of TIMES){
    const t = toolBed(sec*1000);
    for(let r=1;r<=12;r++) renderRing(mine['ring'+r], sec*1000, mleds[r]);
    let dv=0, dh=0, bad=0, n=0, litT=0, litM=0;
    for(let r=1;r<=12;r++) for(let k=0;k<t[r].length;k++){
      const A=t[r][k], Bb=mleds[r][k];
      const a1=Math.abs(A.val-Bb.val); dv+=a1;
      let hd=Math.abs((((A.hue-Bb.hue)%1)+1.5)%1-0.5); dh+=hd;
      if(a1>0.05) bad++;
      if(A.val>0.02) litT++; if(Bb.val>0.02) litM++; n++; }
    console.log(String(sec+'s').padStart(6), (dv/n).toFixed(4).padStart(12), (dh/n).toFixed(4).padStart(14),
      String(bad).padStart(22), ('   '+litT+' / '+litM));
  }
}

/* A per-section score across the whole song, which is the only honest way to
   tell whether a change to the bed helped: eight cherry-picked moments are not
   a measurement, and tuning on them moves the error somewhere else. */
export function score(step = 2000) {
  const mine = JSON.parse(fs.readFileSync(path.join(HERE,'lalitha.sequence.json'),'utf8'));
  const mleds = {}; for (let r=1;r<=12;r++) mleds[r]=newLeds();
  const acc = {};
  for (let ms = 500; ms < P.durationMs; ms += step) {
    const i = secAt(ms); if (i < 0) continue;
    const t = toolBed(ms);
    for (let r=1;r<=12;r++) renderRing(mine['ring'+r], ms, mleds[r]);
    let dv=0,n=0;
    for (let r=1;r<=12;r++) for (let k=0;k<t[r].length;k++){ dv+=Math.abs(t[r][k].val-mleds[r][k].val); n++; }
    (acc[i] ||= {sum:0,frames:0}).sum += dv/n;
    acc[i].frames++;
  }
  return acc;
}
