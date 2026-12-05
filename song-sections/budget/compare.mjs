/* Does the sequence look like the tool?

   preview.mjs answers "is this a light show or is it noise". This answers the
   only question that matters after that: is it THIS light show.

   Do NOT read the tool's picture off its canvas. It draws each LED as a disc
   wider than the gap to its neighbour, so sampling a pixel at an LED's centre
   reads the discs around it, and every count taken that way comes out high.
   Measuring that way made the bed look wrong where it was right, and right
   where it was wrong.

   app.js hands back the array the frame was drawn from instead:

     window.__ringLeds()   -> 12 rings of 144 {hue, sat, val}

   The whole comparison is easiest done in the page, where both pictures exist.
   Copy the sequence in so it can be fetched:

     cp budget/lalitha.sequence.json www/_cmp.json      (gitignored)

   then in the console, with the song loaded and Preview on: fetch /_cmp.json,
   seek to each moment, renderRing it per ring, and diff against __ringLeds().
   Seeking is a click on #view in PLAY MODE; do it in batches, a whole song of
   samples does not fit in one call.

   SAMPLE DENSELY. A stream's flare lasts 73 ms and fires every 500, so at one
   sample every 12 s it is missed nine times in ten and the score cannot see
   the streams at all: two changes to the kick scored identically to four
   decimal places while the emitted effects plainly differed. One sample every
   4 s, 165 over the song, is the least that measures them - and the short
   sections still only get four samples each, so Start and Perc 1 stay noisy.

   Where it stands, by that measure:
     the bed alone   0.0179 mean |dval| per pixel  (toolbed.mjs, score.mjs)
     the whole thing 0.1259 at 165 samples, coming down as each layer is rewritten:
       0.2976  before any layer was looked at
       0.2119  after the figure travelled through canvas radius, not the ring's
       0.1640  after the pipe ring became a held band on rad, not a snake on centric
       0.1385  after the halo followed the music instead of sweeping
       0.1300  after the halo stopped playing where there is no music to play
       0.1290  after the spoke found the right ring and the quarter stood still
       0.1259  after the drum pulses were phased onto the beat grid
                (measured at 165 samples; the figures above are at 55, so the
                 last step is not comparable with the ones before it)

   The streams were checked rather than assumed: built without them, the error
   at the moments where they are loudest goes UP (0.2007 to 0.2938 at 5.6 s),
   so the evenly-spaced pulse train is worth more than nothing, even out of
   phase with the drummer.

   toolbed.mjs states the tool's bed outright, in node, and score.mjs scores it
   per section. There is no equivalent for the layers yet; that is the next job.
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
