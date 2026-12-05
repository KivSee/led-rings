/* Corrected model. A halo is ONE band whose radius glides - one effect per
   section, with a control point per radius change - not a burst per note.
   A figure/quarter/pipering/spoke IS per event. */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const HERE = path.dirname(fileURLToPath(import.meta.url));   // song-sections/budget
const SPLIT = path.join(HERE, '..') + '/';                   // the tool
// the led-rings repo, whether this tool sits inside it or beside it
const REPO  = [path.join(HERE, '..', '..'), path.join(HERE, '..', '..', '..', 'led-rings')]
  .find(p => fs.existsSync(path.join(p, 'presets'))) + '/';
const SONG  = process.argv[2] || 'Lalitha';

const P=JSON.parse(fs.readFileSync(path.join(SPLIT,'projects',SONG+'.json'),'utf8'));
const plan=P.plan, lv=plan.staging.levels, B=P.boundariesMs, L=P.labels;
const RINGS=[...Array(12)].map((_,i)=>i+1);
const seq={}; for(const r of RINGS) seq[r]=[];
const tally={};
const T=[0.00,1.00,0.72,0.56,0.48,0.40,0.88,0.33,0.62,0.52,0.76,0.94];
const cfg=(s,a,b,x)=>Object.assign({segments:s,start_time:Math.round(a),end_time:Math.round(b)},x||{});
const K=v=>({const_value:{value:v}}), lin=(s,e)=>({linear:{start:s,end:e}});
const secAt=ms=>{for(let i=0;i<B.length-1;i++) if(ms>=B[i]&&ms<B[i+1]) return i; return -1;};
const onIn=(k,i)=>(lv[k]?(lv[k][i]||0):0)>0;
const add=(rings,tag,e)=>{for(const r of rings) seq[r].push(e); tally[tag]=(tally[tag]||0)+1;};

/* --- colour ------------------------------------------------------------------
   Every hue effect the controller has is an OFFSET: hue, timed_hue, snake_hue
   and position_hue all carry offset_factor. Only const_color names a hue
   outright, and that would wipe the bed it lands on. So a layer cannot say
   "I am orange" - it can only push the bed's hue toward orange, which means it
   has to know what the bed under it is. A layer already the bed's colour needs
   no effect at all, and gets none. */
const bedHue=[];                                 // per section, or null if unreadable
const shortWay=d=>((d%1)+1.5)%1-0.5;             // the short way round the circle
const toHue=(target,i)=>bedHue[i]==null?null:shortWay(target-bedHue[i]);
const colourless=o=>o==null||Math.abs(o)<0.02;   // below this an offset is nothing

// --- the halo's radius journey, from app.js's own maths ---------------------
function changes(spec,a,b){
  const notes=spec.notes||[],bass=spec.bass||[],pLo=spec.pitchLo??52,pHi=spec.pitchHi??78.2;
  const glide=spec.glideSec??0.6,hold=spec.holdSec??1.6;
  const want=tt=>{let bv=null;for(const sg of bass){if(sg[0]/1000<=tt&&tt<=sg[1]/1000){bv=sg[2];break;}}
    if(bv==null)return null;let mv=null;
    for(let i=notes.length-1;i>=0;i--){const nt=notes[i][0]/1000;if(nt>tt)continue;if(tt-nt>0.4)break;mv=pLo+notes[i][1]*(pHi-pLo);break;}
    if(mv==null)return null;let iv=Math.round(mv-bv)%12;if(iv<0)iv+=12;return T[iv];};
  const lb=tt=>{for(let k=0;k<=16;k++){const v=want(tt-hold*k/16);if(v!=null)return v;}return null;};
  const HZ=20,N=Math.round((b-a)*HZ);let prev=null,n=0;
  for(let k=0;k<N;k++){let s=0,c=0;
    for(let j=0;j<6;j++){const v=lb(a+k/HZ-glide*j/6);if(v!=null){s+=v;c++;}}
    const v=c?s/c:null; if(v!=null&&prev!=null&&Math.abs(v-prev)>0.02)n++; if(v!=null)prev=v;}
  return n;
}
/* A halo's head sweeps the radius `pts` times across its window.

   This used to be built as `pts` fixed_windows, each holding the same
   linear(0,1), summed together with a balanced comb2 tree. That is a sawtooth
   written the long way round: every window held the identical ramp, so the sum
   is simply a ramp repeating `pts` times - which is what `repeat` is for. The
   tree cost 104 function nodes at pts=35 and nested 16 deep; the repeat costs
   2 and nests 4, and evaluates the same to within 1e-14 everywhere.

   Everywhere but the boundaries, where the tree was also wrong. fixed_window
   ends with `t > end`, not `t >= end`, so at each interior boundary both the
   window ending there and the window starting there claimed the point: one
   returned 1, the other 0, and the sum spiked to 1. Zero-width in continuous
   time, but a controller samples, and a sample can land on it. The repeat has
   no boundaries to double-count. (`budget/envtest.mjs` is the comparison.) */
const envelope=pts=>({repeat:{numberOfTimes:Math.max(1,pts),funcToRepeat:lin(0,1)}});

// --- beds -------------------------------------------------------------------
for(const s of plan.sections){
  const i=s.i,a=B[i],b=B[i+1];
  const p=path.join(REPO,'presets',s.preset+'.json');
  let base=null;                                 // the preset's own hue
  if(fs.existsSync(p)){const pre=JSON.parse(fs.readFileSync(p,'utf8'));
    for(const r of RINGS) for(const e of ((pre['ring'+r]||{}).effects||[]))
      seq[r].push({...e,effect_config:cfg(e.effect_config.segments,a,b,{repeat_num:Math.max(1,Math.round((b-a)/((s.stepSec||16)*1000)))})});
    tally['beds']=(tally['beds']||0)+((pre.ring1||{}).effects||[]).length;
    /* An offset can only carry a layer onto its colour if the bed under it has
       ONE colour to carry. mystery/j4hj (Back to Base) paints two, party/u9fx
       (Last2) a rainbow, background/u7nc (End) two. Over those a band can only
       brighten whatever the bed already is, and no single offset is right for
       both halves - so those sections get no hue at all. Better a layer that
       keeps the bed's colour than one confidently pushed to the wrong one. */
    const es=((pre.ring1||{}).effects||[]), cc=es.filter(e=>e.const_color);
    base=(cc.length===1&&!es.some(e=>e.rainbow))?cc[0].const_color.color.hue:null;}
  // where the section's own shift leaves that hue. A section that sweeps gets
  // the middle of the sweep, so a layer sits right on average rather than at
  // one end of it.
  const shift=s.hueStops?(s.hueStops[0][1]+s.hueStops.at(-1)[1])/2:(s.hue||0);
  bedHue[i]=base==null?null:((base+shift)%1+1)%1;
  if(s.brightStops) add(RINGS,'section modifiers',{effect_config:cfg('all',a,b),timed_brightness:{mult_factor_decrease:lin(s.brightStops[0][1],s.brightStops.at(-1)[1])}});
  if(s.hue!==undefined||s.hueStops) add(RINGS,'section modifiers',{effect_config:cfg('all',a,b),hue:{offset:s.hueStops?lin(s.hueStops[0][1],s.hueStops.at(-1)[1]):K(s.hue)}});
}
// --- elements ---------------------------------------------------------------
for(const [id,spec] of Object.entries(plan.elements)){
  const key='element:'+id; if(!lv[key]||Math.max(...lv[key])<=0) continue;
  if(spec.effect==='halo'){
    for(let i=0;i<16;i++){ if(!onIn(key,i)) continue;
      // The journey repeats on the song's 16 s loop (measured: one loop apart it
      // differs by 0.043 on a journey that spans 0.940). So express ONE loop and
      // let the controller repeat it, instead of spelling out the whole section.
      const loops=Math.max(1,Math.round((B[i+1]-B[i])/16000));
      const n=Math.max(2,Math.round(changes(spec,B[i]/1000,B[i+1]/1000)/loops));
      const hc=cfg('rad',B[i],B[i+1],{repeat_num:loops,repeat_start:0,repeat_end:1});
      add(RINGS,`${id} (halo, ${L[i]})`,{effect_config:hc,
        snake_brightness:{head:envelope(n),tail_length:K(spec.half??0.17),cyclic:false,mult_factor_increase:K(spec.amount??0.8)}});
      /* The colour rides the identical head, so the coloured band and the lit
         band are the same band. An earlier version gave the hue a quarter of
         the sweeps to save nodes on the comb2 tree; once that tree turned out
         to be a sawtooth, a quarter of the sweeps meant the colour crossing the
         radius at a quarter of the speed, drifting away from the light it was
         meant to colour. The repeat costs the same at any count, so there is
         nothing to buy by differing. */
      const o=toHue(spec.hue,i);
      if(!colourless(o)) add(RINGS,`${id} hue`,{effect_config:hc,
        snake_hue:{head:envelope(n),tail_length:K(spec.half??0.17),cyclic:false,offset_factor:K(o)}});
    } continue; }
  if(spec.effect==='bloom'){ for(let i=0;i<16;i++){ if(!onIn(key,i)) continue;
      const bc=cfg('all',B[i],B[i+1],{repeat_num:Math.max(1,Math.round((B[i+1]-B[i])/((spec.barSec||2)*(spec.bars||1)*1000))),repeat_start:0,repeat_end:1});
      add(RINGS,'blooms',{effect_config:bc,
        timed_brightness:{mult_factor_increase:{sin:{min:0,max:spec.amount??0.5,phase:-0.25,repeats:1}}}});
      // a bloom swells over the whole ring at once, so its colour swells with
      // it on the same sin rather than on a snake
      const o=toHue(spec.hue,i);
      if(!colourless(o)) add(RINGS,'bloom hue',{effect_config:bc,
        timed_hue:{offset_factor:{sin:{min:0,max:o,phase:-0.25,repeats:1}}}});
    } continue; }
  const list=spec.notes||spec.times||spec.hits||spec.segs||[]; let walk=0;
  const seg={figure:'rad',quarter:'arc',pipering:'centric',spoke:'ind'}[spec.effect]||'all';
  // a pipering glides its hue with pitch, so one event takes the middle of it
  const own=spec.hue??((spec.hueLow!=null&&spec.hueHigh!=null)?(spec.hueLow+spec.hueHigh)/2:null);
  for(const e of list){ const ms=Array.isArray(e)?e[0]:e; const i=secAt(ms);
    if(i<0||!onIn(key,i)) continue;
    const len=Array.isArray(e)&&e.length>1&&e[1]>5?e[1]:400;
    const who=spec.effect==='spoke'?[RINGS[(walk++)%12]]:RINGS, ec=cfg(seg,ms,ms+len);
    add(who,`${id} (${spec.effect})`,
      {effect_config:ec,snake_brightness:{head:lin(0,1),tail_length:K(spec.tail??0.3),cyclic:false,mult_factor_increase:K(spec.amount??0.7)}});
    // the same snake on the hue channel: only the pixels the figure lights turn
    const o=own==null?null:toHue(own,i);
    if(!colourless(o)) add(who,`${id} hue`,
      {effect_config:ec,snake_hue:{head:lin(0,1),tail_length:K(spec.tail??0.3),cyclic:false,offset_factor:K(o)}});}
}
// --- streams ----------------------------------------------------------------
/* The three layers the drums drive. In the tool each is a canvas layer that
   flares on every onset of its channel and decays: 1156 kicks, 2160 percussion
   hits and 1169 hats across the song. One effect per hit is 4,485 effects
   against a limit of 1000, so a hit list is not a shape a controller can hold.

   They are periodic, so each becomes one effect per section: a pulse train
   whose repeat_num is the real number of onsets that channel has in that
   section, counted from the analysis cache. The rate is therefore measured -
   about 1.9/s for the kick, 4/s for the percussion - rather than guessed off
   the beat grid. What is lost is the placing: the pulses come out evenly
   spaced where the drummer was not. The density and the character are right,
   the individual hit is not.

   Unlike every other layer these do read the staging level instead of treating
   it as on or off, because a stream's whole contribution is one amount and
   scaling it costs nothing. */
const CANVAS_LO = 0.672, CANVAS_HI = 0.985;   // where the small rings sit on the arch
const toRad = c => Math.min(1, Math.max(0, (c - CANVAS_LO) / (CANVAS_HI - CANVAS_LO)));
const onsets = {};
for (const ext of ['.stems.json', '.channels.json']) {
  const f = path.join(SPLIT, 'cache', (P.channelsCache || '') + ext);
  if (!fs.existsSync(f)) continue;
  for (const c of (JSON.parse(fs.readFileSync(f, 'utf8')).channels || [])) onsets[c.id] = c.onsetsMs || [];
  break;
}
for (const [id, spec] of Object.entries(plan.streams || {})) {
  const row = lv['stream:' + id]; if (!row) continue;
  const hits = onsets[id] || [];
  for (let i = 0; i < 16; i++) {
    const level = row[i] || 0; if (level <= 0) continue;
    const a = B[i], b = B[i + 1];
    const n = hits.filter(ms => ms >= a && ms < b).length;
    if (!n) continue;                       // the channel says nothing here
    const amt = (spec.amount ?? 0.5) * (level / 100);
    const ec = cfg(spec.effect === 'glow' ? 'all' : spec.effect === 'rim' ? 'rad' : 'rand',
      a, b, { repeat_num: n, repeat_start: 0, repeat_end: 1 });
    if (spec.effect === 'glow') {
      // the whole picture lifts and falls back - there is no position in it
      const fall = Math.min(0.9, (spec.fallMs ?? 160) / ((b - a) / n));
      add(RINGS, `${id} (glow)`, { effect_config: ec, timed_brightness: { mult_factor_increase:
        { fixed_window: { start: 0, end: fall, cyclic: false, outside_value: 0, func: lin(amt, 0) } } } });
    } else {
      /* The hats live on the outer edge of the picture - canvas rad >= 0.78,
         which is 0.35 along a ring's own rad segment, since the small rings
         only occupy canvas radii 0.672 to 0.985. The percussion lands on
         scattered points, which is what the rand segment already is. Both
         become a snake flicking across that ground once per pulse. */
      const lo = spec.effect === 'rim' ? toRad(spec.inner ?? 0.78) : 0;
      add(RINGS, `${id} (${spec.effect})`, { effect_config: ec,
        snake_brightness: { head: lin(lo, 1), tail_length: K(spec.effect === 'rim' ? 0.2 : 0.12),
          cyclic: false, mult_factor_increase: K(amt) } });
    }
  }
}

// --- cues -------------------------------------------------------------------
for(const c of plan.cues){ const ci=secAt(c.ms); if(ci<0) continue; const a=c.ms,b=c.ms+(c.durMs??700);
  if(c.effect==='rain'){
    add(RINGS,'cues',{effect_config:cfg('all',a,b),snake_brightness:{head:lin(0,1),tail_length:lin(0,1),cyclic:false,mult_factor_decrease:K(1-(c.wipe??0.55))}});
    add(RINGS,'cues',{effect_config:cfg('all',a,b),snake_brightness:{head:lin(0,1),tail_length:K(c.band??0.16),cyclic:false,mult_factor_increase:K(c.amount??0.9)}});
  } else { const ec=cfg(c.effect==='cross'?'updown':'all',a,b);
    add(RINGS,'cues',{effect_config:ec,
      snake_brightness:{head:lin(0,1),tail_length:K(0.3),cyclic:false,mult_factor_increase:K(c.amount??0.6)}});
    // a cue's hueShift is already an offset; a cue's hue is a colour to reach
    const o=c.hueShift!=null?c.hueShift:(c.hue!=null?toHue(c.hue,ci):null);
    if(!colourless(o)) add(RINGS,'cue hue',{effect_config:ec,
      snake_hue:{head:lin(0,1),tail_length:K(0.3),cyclic:false,offset_factor:K(o)}});}
}
/* The shape a send actually takes: one key per thing at the top level, each
   {duration_ms, num_repeats, effects}. That is how all eleven files in
   led-rings/pi-sequences/sequences are written, and how sequence.ts reads one -
   `for (const [thing, sequence] of Object.entries(sequencePerThing))`. There is
   no "sequence" wrapper around it. This file used to carry one, which made it
   something to reshape before it could go anywhere. */
fs.writeFileSync(path.join(HERE,'lalitha.sequence.json'),
  JSON.stringify(Object.fromEntries(RINGS.map(r=>['ring'+r,
    {duration_ms:P.durationMs,num_repeats:1,effects:seq[r]}]))));
fs.writeFileSync(path.join(HERE,'tally.json'),JSON.stringify(tally,null,1));
console.log('ring1 effects: '+seq[1].length);
