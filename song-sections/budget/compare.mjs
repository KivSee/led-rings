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

   The whole comparison belongs in the page, where both pictures exist, and
   app.js carries it: copy the sequence in so the page can fetch it,

     cp budget/lalitha.sequence.json www/_cmp.json      (gitignored)

   then in the console

     await __score()            mean |dval| per pixel, whole song and per section
     await __probe([640,645])   a few moments in detail: how much light each
                                side is putting out, and on how many pixels

   WARM THE PRESETS FIRST - __score does, and anything else measuring this way
   has to. drawRings reads the section's preset out of a cache and does not
   wait for it, and the cache only fills as the playhead passes through. A
   measurement that jumps about the song therefore reads a BLACK BED in every
   section it has not visited, and scores the rings against a picture the tool
   never shows. That fault was in every figure this file used to quote: the
   "0.1259" was the rings being marked down for lighting sections the tool was
   showing as empty. Measured properly the same build scores 0.0978.

   SAMPLE DENSELY. A stream's flare lasts 73 ms and fires every 500, so at one
   sample every 12 s it is missed nine times in ten and the score cannot see
   the streams at all: two changes to the kick scored identically to four
   decimal places while the emitted effects plainly differed. One sample every
   4 s, 166 over the song, is the least that measures them - and the short
   sections still only get four samples each, so Start and Perc 1 stay noisy.

   Where it stands, by that measure, with the presets warm:

     the bed alone   0.0179 mean |dval| per pixel  (toolbed.mjs, score.mjs)
     the whole thing 0.0978 -> 0.0705, by this pass:
       the bloom became what it is in the tool - a snake on the mirrored `arc`
       segment, twelve petals a ring, the hump carried in the snake's own
       mult_factor_increase and the per-ring scatter written into the head
       the halo band got its profile: it was flat across its whole width where
       the tool holds a core and falls away as cos squared
       the rain stopped running through the wiring and ran down the picture
       no section got worse; End went 0.0587 -> 0.0128, M 0.1026 -> 0.0524

   What is left is nearly all in the sections with a bent clock (speedStops:
   Lead in 2 0.123, Back base 0.111, Last2 0.107) and in C 0.126, which is
   chainMs. Both are named limits, not oversights - there is no phase field in
   effect_config and no way to bend the controller's clock.

   Measuring one layer on its own:
     bloomcheck.mjs   states the tool's bloomLayer in node, diffs it pixel by
                      pixel against what is emitted, with the staging taken out
     cuecheck.mjs     the same for one kind of cue, over the bed, with the
                      bed-only error printed beside it - a cue is worth having
                      only if the figure with it is lower
   Both need the converter cut down first: ONLY, ONLYEL and ONLYCUE do that.

   The one thing neither can score is `shiver`: the tool lights a quarter of
   the picture at random and redraws the lottery forty times a second, so any
   honest implementation disagrees with it pixel for pixel and the metric
   prefers doing nothing. Its coverage is right by construction; leave it.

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
