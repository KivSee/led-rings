/* Is a cue the tool's cue?

   A cue is a one-shot a few hundred milliseconds long. The song score samples
   every four seconds, so it steps over nearly all of them: 73 cues, almost
   none of them measured, and every one still "fine". This takes one kind at a
   time, samples inside the windows where that kind actually fires, and states
   the tool's own canvasCue in node to diff against.

   Most cues MULTIPLY what is under them - reset and dip dim the picture - so
   they cannot be measured on black. The bed goes underneath, from toolbed.mjs,
   which is the bed already measured at 0.0179.

     ONLY=beds,cues ONLYCUE=reset node convert.mjs Lalitha
     node cuecheck.mjs reset

   The bed-only error at the same moments is printed beside it: a cue has made
   things better only if the figure with it is below that.

   Rebuild the whole sequence afterwards; the converter writes over it. */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadSegments, renderRing, newLeds, PIXEL_POS } from '../www/ring/render.js';
import { toolBed, gainAt, sectionAt } from './toolbed.mjs';
await loadSegments('http://localhost:4411/ring/segments.json');

const here = path.dirname(fileURLToPath(import.meta.url));
const proj = JSON.parse(fs.readFileSync(path.join(here,'..','projects','Lalitha.json'),'utf8'));
const plan = proj.plan;
const seq = JSON.parse(fs.readFileSync(path.join(here,'lalitha.sequence.json'),'utf8'));
const KIND = process.argv[2] || 'reset';

const clamp01 = v => Math.min(1, Math.max(0, v));
const lift = (q,k) => { if (k>0) q.val = clamp01(q.val + k*(1-q.val)); };
function hash01(a,b){ let x=(a*374761393+b*668265263)|0;
  x=(x^(x>>13))*1274126177|0; return ((x^(x>>16))>>>0)/4294967296; }

/* app.js's canvasPos, written out */
const CANVAS = (() => {
  let x0=1e9,x1=-1e9,y0=1e9,y1=-1e9;
  for (const q of PIXEL_POS){ x0=Math.min(x0,q.x); x1=Math.max(x1,q.x); y0=Math.min(y0,q.y); y1=Math.max(y1,q.y); }
  const C = Array.from({length:12},()=>[]);
  for (const q of PIXEL_POS){
    const x=(q.x-x0)/(x1-x0), y=(q.y-y0)/(y1-y0), dx=x-0.5, dy=y-0.5;
    C[q.r-1][q.index]={x,y,rad:Math.min(1,Math.hypot(dx,dy)/0.5),
      ang:((Math.atan2(dx,-dy)/6.283185)+1)%1};
  }
  return C;
})();
const overCanvas = (leds,f) => {
  for (let r=0;r<12;r++){ const px=leds[r], pos=CANVAS[r];
    for (let i=0;i<px.length;i++) f(px[i],pos[i]); } };

/* app.js's canvasCue, verbatim in behaviour */
function canvasCue(cue, dt, dur, e, leds){
  const amt = cue.amount ?? 1, hue = cue.hue ?? 0.08;
  const u = 1 - e;
  if (cue.effect === 'rain'){
    const band=cue.band??0.16, mist=cue.mist??0.1, wob=cue.wobble??0.13, vary=cue.vary??0.35;
    const base=-band+u*(1+2*band);
    overCanvas(leds,(q,c)=>{
      const ripple=Math.sin(c.x*11+0.7)*0.5+Math.sin(c.x*23+2.1)*0.33+Math.sin(c.x*41+4.3)*0.17;
      const lane=hash01(Math.round(c.x*47),3);
      const front=base*(1+vary*(lane-0.5))+wob*ripple;
      const w=band*(0.55+0.9*hash01(Math.round(c.x*53),9));
      if (c.y<front-w){ q.val*=1-(cue.wipe??0.55);
        const drip=hash01(Math.round(c.x*613),Math.round(c.y*617));
        if (drip>0.93) lift(q,amt*0.45*clamp01(1-(front-c.y)));
      } else if (c.y<=front){ const k=1-(front-c.y)/w;
        q.sat=clamp01(q.sat*0.35);
        lift(q,amt*k*(0.65+0.35*hash01(Math.round(c.x*59),5))); }
      if (dt<0.12) lift(q,mist);
    });
  } else if (cue.effect === 'cross'){
    const dir=cue.dir??1, band=cue.band??0.3;
    const front=dir>0?-band+u*(1+band):1+band-u*(1+band);
    overCanvas(leds,(q,c)=>{ const k=Math.max(0,1-Math.abs(c.x-front)/band);
      if (k>0){ lift(q,amt*k); q.hue+=(cue.hueShift??0.03)*k; } });
  } else if (cue.effect === 'streak'){
    const ang=(cue.angle??0.15)*6.283185, w=cue.width??0.06;
    const nx=Math.cos(ang), ny=Math.sin(ang), at=-0.2+u*1.4;
    overCanvas(leds,(q,c)=>{
      const d=Math.abs((c.x-0.5)*nx+(c.y-0.5)*ny-(at-0.5));
      if (d<w){ q.hue=hue; q.sat=1; lift(q,amt*(1-d/w)*e); } });
  } else if (cue.effect === 'top'){
    overCanvas(leds,(q,c)=>{ if (c.y<0.45) lift(q,amt*e*(1-c.y/0.45)); });
  } else if (cue.effect === 'shiver'){
    overCanvas(leds,(q,c)=>{ if (hash01(Math.round(c.x*331),Math.round(c.y*337)+Math.floor(dt*40))<0.25*e) lift(q,amt*0.8); });
  } else if (cue.effect === 'stamp'){
    overCanvas(leds,(q,c)=>{
      const d=Math.min(Math.hypot(c.x-0.18,c.y-0.5),Math.hypot(c.x-0.82,c.y-0.5));
      if (d<0.2){ q.hue=hue; q.sat=1; q.val=clamp01(q.val+amt*e); } });
  } else if (cue.effect === 'breathe' || cue.effect === 'reset'){
    const pull=cue.pull??0.55;
    overCanvas(leds,(q,c)=>{ q.val*=1-pull*e*c.rad; });
  } else if (cue.effect === 'dip'){
    overCanvas(leds,q=>{ q.val*=1-0.5*e; });
  }
}

const cues = plan.cues.filter(c => c.effect === KIND);
if (!cues.length){ console.error('no cues of kind '+KIND); process.exit(1); }

let sum=0, bedSum=0, n=0, worst=0, worstAt=null;
const mleds={}; for(let r=1;r<=12;r++) mleds[r]=newLeds();
for (const cue of cues){
  const i = sectionAt(cue.ms); if (i<0) continue;
  const g = gainAt('poi:'+String(cue.label||cue.kind||''), i, cue.ms);
  if (g<=0) continue;
  const dur = (cue.durMs??700)/1000;
  for (let q=0;q<8;q++){
    const dt = dur*(q+0.5)/8, ms = cue.ms + dt*1000;
    const t = toolBed(ms);
    const bed = {}; for(let r=1;r<=12;r++) bed[r]=t[r].map(p=>({...p}));
    // the tool stages a cue by scaling its amount, the way the layers are staged
    const staged = Object.assign({}, cue, {amount: (cue.amount??1)*g, pull: (cue.pull??0.55)*g});
    canvasCue(staged, dt, dur, 1-dt/dur, [...Array(12)].map((_,r)=>t[r+1]));
    for(let r=1;r<=12;r++) renderRing(seq['ring'+r], ms, mleds[r]);
    for(let r=1;r<=12;r++) for(let k=0;k<144;k++){
      const d=Math.abs(t[r][k].val-mleds[r][k].val);
      sum+=d; bedSum+=Math.abs(bed[r][k].val-mleds[r][k].val); n++;
      if(d>worst){ worst=d; worstAt=[r,k,(ms/1000).toFixed(2)]; }
    }
  }
}
console.log(KIND+': '+cues.length+' cues, '+n+' pixel samples');
console.log('  vs tool bed + cue   ' + (sum/n).toFixed(4));
console.log('  vs tool bed alone   ' + (bedSum/n).toFixed(4)
  + '   (the cue helps only if the line above is lower)');
console.log('  worst pixel ' + worst.toFixed(3) + ' at ring ' + worstAt[0]
  + ' pixel ' + worstAt[1] + ' ' + worstAt[2] + 's');
