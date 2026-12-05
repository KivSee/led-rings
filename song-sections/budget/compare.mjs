/* Does the sequence look like the tool?

   preview.mjs answers "is this a light show or is it noise". This answers the
   only question that matters after that: is it THIS light show. It samples the
   same LEDs the tool draws and compares, moment by moment.

   The tool's half is read out of the browser, because the layer code lives in
   app.js and only runs there. With the tool open at localhost:4411, the song
   loaded and Preview on, run this in the console and save what it prints:

     const { PIXEL_POS } = await import('/ring/render.js');
     // seek to each second you want, then for each one:
     //   sample the canvas at W/2*(1+0.96*q.x), W/2*(1+0.96*q.y) for every q
     //   bin the hues into 12, weighted by max(R,G,B); count lit as max > 0.02
     // -> [{ want, at, lit, meanV, hue: [12 numbers] }, ...]

   Then:  node compare.mjs tool.json

   As of this writing it agrees at 0 of 8 moments. That is the honest state of
   it, and it is why nobody should be asked to put this on a wall yet. */
import fs from 'fs';
import { loadSegments, renderRing, newLeds, hsvRgb, PIXEL_POS } from '../www/ring/render.js';
await loadSegments('http://localhost:4411/ring/segments.json');
const seq = JSON.parse(fs.readFileSync('lalitha.sequence.json','utf8'));
const leds = {}; for (let r=1;r<=12;r++) leds[r]=newLeds();

// exactly the measure taken off the tool's own canvas
function sample(sec){
  for (let r=1;r<=12;r++) renderRing(seq['ring'+r], sec*1000, leds[r]);
  let lit=0,sumV=0; const hues=new Array(12).fill(0);
  for (const q of PIXEL_POS){
    const [R8,G8,B8]=hsvRgb(leds[q.r][q.index]);
    const R=R8/255,G=G8/255,B=B8/255;
    const mx=Math.max(R,G,B), mn=Math.min(R,G,B);
    if (mx<=0.02) continue;
    lit++; sumV+=mx;
    if (mx-mn>0.05){ let h;
      if(mx===R) h=((G-B)/(mx-mn))/6; else if(mx===G) h=(2+(B-R)/(mx-mn))/6; else h=(4+(R-G)/(mx-mn))/6;
      hues[Math.floor((((h%1)+1)%1)*12)]+=mx; }
  }
  const tot=hues.reduce((a,b)=>a+b,0)||1;
  return { lit, meanV:+(lit?sumV/lit:0).toFixed(3), hue:hues.map(h=>Math.round(h/tot*100)) };
}
const TOOL = JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
console.log('hue bins 0..11 as percent of the lit colour');
console.log('              0  1  2  3  4  5  6  7  8  9 10 11');
let agree=0;
for (const t of TOOL){
  const m = sample(t.at);
  const topT = t.hue.indexOf(Math.max(...t.hue)), topM = m.hue.indexOf(Math.max(...m.hue));
  const ok = topT===topM;
  if (ok) agree++;
  const bar=a=>a.map(v=>String(v).padStart(3)).join('');
  console.log(String(t.want+'s').padStart(5)+'  tool  '+bar(t.hue)+'   lit '+String(t.lit).padStart(4)+'  v '+t.meanV.toFixed(3));
  console.log('       rings '+bar(m.hue)+'   lit '+String(m.lit).padStart(4)+'  v '+m.meanV.toFixed(3)+(ok?'':'   <- different'));
}
console.log('\ndominant hue agrees at '+agree+' of '+TOOL.length+' moments');
