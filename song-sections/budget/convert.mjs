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
/* ONLY=beds lets the bed be checked on its own against the tool with every
   layer muted. Everything rests on the bed, so a bed that is wrong makes every
   later comparison unreadable. */
const ONLY = process.env.ONLY || '';
const want = part => !ONLY || ONLY.split(',').includes(part);
/* ONLY says which kinds of thing to build; ONLYEL and ONLYCUE narrow it to
   named elements and to one kind of cue, which is what a layer has to be cut
   down to before it can be measured against the tool on its own. */
const ONLYEL = process.env.ONLYEL || '';
const wantEl = id => !ONLYEL || ONLYEL.split(',').includes(id);
const ONLYCUE = process.env.ONLYCUE || '';
const wantCue = k => !ONLYCUE || ONLYCUE.split(',').includes(k);
/* Where each d1 ring sits in the picture, so a gesture that crosses the
   installation can reach them one at a time instead of all at once.

   Normalised over the PIXELS, which is what overCanvas in the tool does - not
   over the ring centres, which is a tighter box and a different scale. RR is
   how far a ring reaches from its centre, 0.099 of the picture: a ring is
   touched by a shape its centre sits outside of, and measuring centres alone
   lost the stamp entirely. */
import { RING_CENTER, PIXEL_POS, presetDuration } from '../www/ring/render.js';
import { radiusSampler, fitHarmonics } from './halofit.mjs';
const RX=[], RY=[], RR=[], RANG=[];
{ let x0=1e9,x1=-1e9,y0=1e9,y1=-1e9;
  for(const q of PIXEL_POS){ x0=Math.min(x0,q.x);x1=Math.max(x1,q.x);y0=Math.min(y0,q.y);y1=Math.max(y1,q.y); }
  const nx=v=>(v-x0)/(x1-x0), ny=v=>(v-y0)/(y1-y0);
  for(let r=1;r<=12;r++){ RX[r]=nx(RING_CENTER[r].x); RY[r]=ny(RING_CENTER[r].y); RR[r]=0; }
  // where each ring sits round the circle, measured the way the tool measures
  // c.ang: zero at the top, increasing clockwise
  for(let r=1;r<=12;r++){ const dx=RX[r]-0.5, dy=RY[r]-0.5;
    RANG[r]=((Math.atan2(dx,-dy)/(2*Math.PI))+1)%1; }
  for(const q of PIXEL_POS){ const d=Math.hypot(nx(q.x)-RX[q.r],ny(q.y)-RY[q.r]);
    if(d>RR[q.r]) RR[q.r]=d; } }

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
/* One effect per ring, each ring's own, counted once: the tally is effects per
   ring and not calls. Anything that differs ring by ring - a drum front that
   arrives late, a bloom whose petals are pushed on - is written this way.
   It lives up here because the elements use it; declared below them, the first
   one to run would read it in its dead zone. */
const addPer=(tag,fn)=>{ let any=false;
  for(const r of RINGS){ const e=fn(r); if(e){ seq[r].push(e); any=true; } }
  if(any) tally[tag]=(tally[tag]||0)+1; };

/* --- colour ------------------------------------------------------------------
   Every hue effect the controller has is an OFFSET: hue, timed_hue, snake_hue
   and position_hue all carry offset_factor. Only const_color names a hue
   outright, and that would wipe the bed it lands on. So a layer cannot say
   "I am orange" - it can only push the bed's hue toward orange, which means it
   has to know what the bed under it is. A layer already the bed's colour needs
   no effect at all, and gets none. */
const bedHue=[], bedSat=[];                      // per section, or null if unreadable
const shortWay=d=>((d%1)+1.5)%1-0.5;             // the short way round the circle
const toHue=(target,i)=>bedHue[i]==null?null:shortWay(target-bedHue[i]);
const colourless=o=>o==null||Math.abs(o)<0.02;   // below this an offset is nothing
/* The twelve small rings only occupy canvas radii 0.672 to 0.985 - the middle
   of the picture is hollow. Every layer that works in canvas space has to be
   carried into a ring's own rad segment through here. Needed from the elements
   onward, so it lives with the other helpers rather than beside the streams. */
const CANVAS_LO = 0.672, CANVAS_HI = 0.985;
const toRad = c => Math.min(1, Math.max(0, (c - CANVAS_LO) / (CANVAS_HI - CANVAS_LO)));
const RAD_MEAN = (CANVAS_LO + CANVAS_HI) / 2;   // what a ring feels on average
/* Saturation is a multiplier, not an offset, so a layer reaches its own by
   scaling the bed's: every bed here sits at 1.0, so every layer is a decrease.
   The floor is higher than hue's because a saturation effect buys less per
   effect than a hue one, and effects are what this song is short of: 0.95
   against a bed of 1.0 is not worth one, 0.78 is. */
const toSat=(own,i)=>own==null||bedSat[i]==null?null:own/bedSat[i];
const flatSat=v=>v==null||Math.abs(1-v)<0.08;

/* --- staging ------------------------------------------------------------------
   What the tool actually plays a row at: its level, the swell it gets on its
   own debut, and the step back it takes while somebody else is having one.
   Ported from app.js's stageGain and staged().

   All of it scales an amount that is already being written, so carrying it
   costs no effects at all - which is the only reason the whole of it fits.
   Mute and solo are deliberately absent: those are listening aids in the
   browser, not decisions about a production. */
const ST=plan.staging||{}, LOOPMS=16000;
const SETTLE=ST.settleLoops??3, DUCK=ST.duck??0.55, SPOT=(ST.spotlight??100)/100;
const smooth=k=>k*k*(3-2*k);
const atStops=(stops,u,fb)=>{ if(!Array.isArray(stops)||!stops.length) return fb;
  if(u<=stops[0][0]) return stops[0][1];
  for(let i=1;i<stops.length;i++){ const [a,va]=stops[i-1],[c,vc]=stops[i];
    if(u<=c) return c===a?vc:va+(vc-va)*((u-a)/(c-a)); }
  return stops[stops.length-1][1]; };
const uIn=(ms,i)=>Math.min(1,Math.max(0,(ms-B[i])/Math.max(1,B[i+1]-B[i])));
// hue is a circle: no step between stops may take the long way round
const hueWalk=stops=>{ const out=[[stops[0][0],stops[0][1]]];
  for(let i=1;i<stops.length;i++){ let v=stops[i][1]; const prev=out[i-1][1];
    while(v-prev>0.5) v-=1; while(v-prev<-0.5) v+=1; out.push([stops[i][0],v]); }
  return out; };
// when the row debuting in section i first actually speaks - a point that says
// nothing in its own section never ducks anyone
const debutAtMs=(key,i)=>{
  if(!key.startsWith('poi:')) return B[i];
  const want=key.slice(4); let at=Infinity;
  for(const q of (P.pois||[])){ if(q.ms<B[i]||q.ms>=B[i+1]) continue;
    if(String(q.label||q.kind||'')!==want) continue; if(q.ms<at) at=q.ms; }
  return at; };
// who steps back in section i, and from when
const duckFrom=(key,i)=>{ let from=Infinity;
  for(const [k2,d] of Object.entries(ST.debut||{})){
    if(k2===key||d!==i) continue;
    if(((lv[k2]||[])[i]??0)>0) from=Math.min(from,debutAtMs(k2,i)); }
  return from; };
const gainAt=(key,i,ms,noDuck)=>{
  const row=lv[key]; if(!row) return 1;
  let g=(row[i]??0)/100; if(g<=0) return 0;
  const loopsIn=(ms-B[i])/LOOPMS;
  if(ST.debut?.[key]===i&&loopsIn<SETTLE){      // its own debut: start lifted
    const k=Math.min(1,Math.max(0,loopsIn/SETTLE));
    g=SPOT+(g-SPOT)*smooth(k);
  } else {
    const since=(ms-duckFrom(key,i))/LOOPMS;
    if(!noDuck&&since>=0&&since<SETTLE){
      const k=Math.min(1,Math.max(0,since/SETTLE));
      g*=DUCK+(1-DUCK)*smooth(k); }
  }
  return g; };
// a layer may also walk a curve across the section it is in
const playAt=(spec,key,i,ms)=>{
  let g=gainAt(key,i,ms,spec.noDuck);
  if(g>0&&Array.isArray(spec.growStops)&&spec.growStops.length) g*=atStops(spec.growStops,uIn(ms,i),1);
  return g; };
// a per-section layer is one effect, so it is read at the middle of its section
const midOf=i=>(B[i]+B[i+1])/2;
const hueOf=(spec,i)=>Array.isArray(spec.hueStops)&&spec.hueStops.length
  ? atStops(hueWalk(spec.hueStops),0.5,spec.hue??0) : spec.hue;
/* The same colour read at a place in the section rather than at its middle.
   The stops have to go through hueWalk first: written straight, [.., 1.02]
   after 0.92 is a walk forward, but read as a bare number it is 0.02 and the
   layer turns round and goes back the other way. */
const hueAtU=(spec,i,u)=>Array.isArray(spec.hueStops)&&spec.hueStops.length
  ? atStops(hueWalk(spec.hueStops),Math.min(1,Math.max(0,u)),spec.hue??0)
  : spec.hue;
/* The tool lifts saturation to the layer's own floor and never pulls it down:
   q.sat = max(q.sat, sat). So a layer duller than the bed beneath it needs no
   saturation effect at all - and mult_factor_decrease, which is what was being
   emitted, was washing the bed out where the tool leaves it alone. Returns the
   increase factor that lands exactly on the layer's saturation, or null. */
const satLift=(own,i)=>{ if(own==null||bedSat[i]==null) return null;
  if(own<=bedSat[i]+0.01) return null;
  return Math.min(1,(own-bedSat[i])/Math.max(0.001,1-bedSat[i])); };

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
/* A halo sits at the radius the music asks for and glides there: the interval
   between melody and bass picks a tension, the tension picks a radius. It is
   not a sweep. This used to write the head as a sawtooth repeating as many
   times as the interval changed - the right amount of busyness, in the wrong
   shape, at the wrong place.

   The controller cannot write an arbitrary curve. comb2 over fixed_windows
   can, but fixed_window tests `t > end`, so at every seam two windows claim the
   point and the sum doubles - in a head function that throws the band to the
   edge for a frame. Sines have no seams, and the radius is slow, so a few
   harmonics of the 16 s loop carry it: measured over Lalitha's nine halos, six
   terms land within 0.010 to 0.035 of journeys spanning 0.23 to 0.71.
   `halofit.mjs` is that measurement.

   a0 + A1 sin(2pi(k1 x + p1)) + ... , summed with comb2, which is what comb2 is
   for. Thirteen nodes and no seam. */
/* Six terms, not more: a0 and six sines balance into a tree that nests ten
   deep, and eleven leaves nest twelve, which is past what children.ts accepts.
   The fidelity is bought by cutting the section shorter instead. */
const HARMONICS = 6;
const PIECE_MS = 40000;        // no fit is stretched further than this
const hold = spec => spec.holdSec ?? 1.6;
const haloHead = (spec, aMs, spanMs, shift) => {
  const fit = fitHarmonics(radiusSampler(spec), aMs/1000, spanMs/1000, HARMONICS, 512);
  if (!fit) return null;
  // summed as a balanced tree, not a chain: a chain of seven nests sixteen
  // deep, which is past what children.ts will accept, and a balanced one eight
  let lvl = [K(fit.a0 + shift),
    ...fit.keep.map(t => ({ sin: { min:-t.amp, max:t.amp, phase:t.phase, repeats:t.k } }))];
  while (lvl.length > 1) { const up = [];
    for (let i = 0; i < lvl.length; i += 2)
      up.push(i + 1 < lvl.length ? { comb2: { amount1:1, amount2:1, f1:lvl[i], f2:lvl[i+1] } } : lvl[i]);
    lvl = up; }
  return lvl[0];
};

// --- beds -------------------------------------------------------------------
for(const s of plan.sections){
  const i=s.i, a=B[i], b=B[i+1], len=b-a;
  const p=path.join(REPO,'presets',s.preset+'.json');
  let base=null;
  if(fs.existsSync(p)){const pre=JSON.parse(fs.readFileSync(p,'utf8'));
    /* The tool runs a preset at the song's tempo from the section's start and
       loops it on the preset's OWN duration - every one of these is 30 s. It
       does NOT loop on stepSec; stepSec is a different thing entirely, below.
       Getting that wrong put the bed on a 16 s loop where it belongs on 30,
       so nothing landed on the colour it should have. */
    const dur=presetDuration(pre)||30000;
    /* The tool's clock for a preset is (t - sectionStart) * rate, with rate read
       at the moment - not integrated over it. Where speed walks across the
       section that makes the phase bend, so it is not a straight line from the
       section's start, and one constant rate cannot stand in for it.

       So the section is cut where the preset's clock actually turns over, found
       by bisection on the tool's own formula. Each cut starts a loop at phase
       zero, which is where the controller starts a window too. Without speed
       stops this is exactly the even spacing it was before. */
    /* Two things about a bed this cannot carry, both named rather than guessed:

       chainMs spreads the preset's clock around the circle - section 11 sets
       2000 ms, so each ring runs 167 ms ahead of the last and the comet chases
       round. effect_config maps time linearly onto a window and has no phase
       field, so a per-ring offset can only be had by starting a ring's window
       before the section, which corrupts the section before it, or by rotating
       the cycle, which puts the snake in the wrong place by up to most of a
       sweep. Neither is better than leaving it out and saying so.

       speedStops bends the clock: the tool reads the rate at the moment and
       multiplies the whole elapsed time by it, so the phase is not a straight
       line from the section's start. Cutting at the real loop edges below gets
       the edges right and still drifts inside them. */
    const rateAt=u=>(P.estimatedBpm||120)/120*atStops(s.speedStops,u,s.speed??1);
    const phaseAt=t=>(t-a)*rateAt((t-a)/Math.max(1,len));
    const totalPhase=phaseAt(b);
    const N=totalPhase/dur;
    const loopEdge=m=>{ const target=m*dur;
      if(target>=totalPhase) return b;
      let lo=a, hi=b;
      for(let it=0;it<40;it++){ const mid=(lo+hi)/2;
        if(phaseAt(mid)<target) lo=mid; else hi=mid; }
      return (lo+hi)/2; };
    /* A preset effect carries its own repeat_num, repeat_start and repeat_end,
       and that timing IS the preset. The window moves onto the section and the
       cycling is scaled: k per loop becomes k*N across N loops. repeat_start
       and repeat_end default to 0, not 0 and 1, so a repeat_num without them
       asks for the empty window [0,0].

       That scaling is only right when k is a whole number. The tool restarts
       the preset's clock every loop, so a snake that sweeps 3.75 times a loop
       starts each loop at the same place. Run continuously instead and it
       drifts three quarters of a sweep per loop, and from the second loop on
       the bed is simply somewhere else - which is what background/r0nn did in
       B, and green in Mase, and j4hj, kx37 and 92l0 elsewhere.

       A whole k commutes with the wrap, so those stay one effect. A fractional
       k gets one effect per loop, which puts the restart back. It costs about
       eleven extra effects across the song. */
    // where each turn of the preset's clock begins and ends, in real time
    const cuts=[a]; for(let m=1;m<=Math.ceil(N);m++) cuts.push(loopEdge(m));
    const bends = !!s.speedStops;
    for(const r of RINGS) for(const e of ((pre['ring'+r]||{}).effects||[])) {
      const ec0=e.effect_config||{}, k=ec0.repeat_num??0;
      const rs = k>0 ? (ec0.repeat_start??0) : 0, re = k>0 ? (ec0.repeat_end??1) : 1;
      const whole = k<=0 || Math.abs(k-Math.round(k))<1e-9;
      /* A whole k commutes with the wrap, so it can stay one effect - unless
         the clock bends, which makes even a whole k land in the wrong place. */
      if((whole && !bends) || N<=1){
        seq[r].push({...e,effect_config:{
          segments:ec0.segments||'all',
          start_time:Math.round(a), end_time:Math.round(b),
          repeat_num: k>0 ? k*N : N, repeat_start: rs, repeat_end: re }});
        continue; }
      for(let j=0;j<cuts.length-1;j++){
        const w0=cuts[j], w1=cuts[j+1]; if(w1-w0<1) continue;
        const turns=(phaseAt(w1)-phaseAt(w0))/dur;    // of a loop, in this slice
        seq[r].push({...e,effect_config:{
          segments:ec0.segments||'all',
          start_time:Math.round(w0), end_time:Math.round(w1),
          repeat_num: k>0 ? k*turns : turns, repeat_start: rs, repeat_end: re }});
      }
    }
    tally['beds']=(tally['beds']||0)+((pre.ring1||{}).effects||[]).length;
    /* An offset can only carry a layer onto its colour if the bed under it has
       ONE colour. mystery/j4hj paints two, party/u9fx a rainbow, u7nc two. */
    const es=((pre.ring1||{}).effects||[]), cc=es.filter(e=>e.const_color);
    const one=cc.length===1&&!es.some(e=>e.rainbow);
    base=one?cc[0].const_color.color.hue:null;
    bedSat[i]=one?cc[0].const_color.color.sat*(s.sat??1):null;}

  /* The section's own walk over the bed: brightness, hue and saturation, each
     reading the same position u. All three were missing or broken - sat was
     never carried at all, the constant `bright` on A, C, Last and Last2 was
     ignored, and the hue was written as `offset` where the field is
     `offset_factor`, so it evaluated to nothing every time.

     With stepSec the walk is a staircase: one value held for a whole loop, so
     a section builds a layer at a time instead of sliding. Without it the walk
     is smooth and each leg of a curve gets its own effect. */
  const secG=((lv['sec:'+i]||[])[i]??100)/100;
  const hueAt=u=>atStops(s.hueStops?hueWalk(s.hueStops):null,u,s.hue??0);
  const brightAt=u=>atStops(s.brightStops,u,s.bright??1)*secG;
  const satAt=u=>atStops(s.satStops,u,s.sat??1);
  const n=s.stepSec?Math.max(1,Math.round(len/1000/s.stepSec)):0;
  const mod=(w0,w1,e)=>add(RINGS,'section modifiers',{effect_config:cfg('all',w0,w1),...e});
  if(n>0){
    for(let j=0;j<n;j++){
      const u=n>1?j/(n-1):0, w0=a+len*j/n, w1=a+len*(j+1)/n;
      const br=brightAt(u), hu=hueAt(u), sa=satAt(u);
      if(Math.abs(br-1)>0.005) mod(w0,w1,{brightness:{mult_factor:K(br)}});
      if(Math.abs(hu)>0.005)   mod(w0,w1,{hue:{offset_factor:K(hu)}});
      if(Math.abs(sa-1)>0.005) mod(w0,w1,{saturation:{mult_factor:K(sa)}});
    }
  } else {
    const legs=(stops,fb,emit)=>{
      if(Array.isArray(stops)&&stops.length>1){
        for(let j=1;j<stops.length;j++){
          const [u0,v0]=stops[j-1],[u1,v1]=stops[j]; if(u1<=u0) continue;
          emit(a+len*u0,a+len*u1,v0,v1); }
      } else emit(a,b,fb,fb); };
    legs(s.brightStops,(s.bright??1),(w0,w1,v0,v1)=>{
      if(Math.abs(v0*secG-1)>0.005||Math.abs(v1*secG-1)>0.005)
        mod(w0,w1,{timed_brightness:{mult_factor_decrease:lin(v0*secG,v1*secG)}}); });
    legs(s.hueStops?hueWalk(s.hueStops):null,(s.hue??0),(w0,w1,v0,v1)=>{
      if(Math.abs(v0)>0.005||Math.abs(v1)>0.005)
        mod(w0,w1,{hue:{offset_factor:lin(v0,v1)}}); });
    legs(s.satStops,(s.sat??1),(w0,w1,v0,v1)=>{
      if(Math.abs(v0-1)>0.005||Math.abs(v1-1)>0.005)
        mod(w0,w1,{saturation:{mult_factor:lin(v0,v1)}}); });
  }
  // where the section's shift leaves the bed's hue, for the layers to aim at
  bedHue[i]=base==null?null:((base+hueAt(0.5))%1+1)%1;

  /* and the bed steps back while a debutant has the floor: a ramp over three
     16 s loops, so unlike the rest of the staging it needs its own effect. */
  const dFrom=duckFrom('sec:'+i,i);
  if(dFrom<Infinity&&!(ST.debut?.['sec:'+i]===i)){
    const dEnd=Math.min(b,dFrom+SETTLE*LOOPMS);
    if(dEnd>dFrom) mod(dFrom,dEnd,{timed_brightness:{mult_factor_decrease:lin(DUCK,1)}});
  }
}
// --- elements ---------------------------------------------------------------
for(const [id,spec] of (want('elements')?Object.entries(plan.elements):[])){
  if(!wantEl(id)) continue;
  const key='element:'+id; if(!lv[key]||Math.max(...lv[key])<=0) continue;
  if(spec.effect==='halo'){
    for(let i=0;i<16;i++){ if(!onIn(key,i)) continue;
      const g=playAt(spec,key,i,midOf(i)); if(g<=0) continue;
      /* The band reaches `skirt` either side of the radius with a cosine
         falloff, so the head carries its outer edge and the tail is its full
         width. The breath is a slow 8 s swell; its average is folded into the
         amount rather than bought as a function.

         The fit covers the section itself, in pieces no longer than 40 s. It
         used to fit one 16 s loop and let the controller repeat it, on the
         belief that the journey is periodic there. It is not: repeating the
         loop fit scores 0.17 against the real section in Back base and 0.12 in
         Lead in, against single-loop errors under 0.035 (`haloper.mjs`). A
         longer piece would need harmonics it cannot afford, so the section is
         cut instead.

         Saturation is not carried for a halo: it would want a third copy of
         the same ten-term head, and effects and nodes are both short. */
      /* A halo only exists while both voices do. haloLayer gives up when
         neither melody nor bass has sounded within `hold`, and in Last2 that
         is most of the section - the tool is dark there and this was shining
         through it at full amount, which made Last2 the worst section in the
         song by a distance. The halo now runs only over the spans where the
         music is actually there; short gaps are bridged, since `hold` bridges
         them in the tool too. */
      const probe=radiusSampler(spec);
      const HZ=10, GAP=hold(spec)*1000;
      const spans=[]; let open=null;
      for(let ms=B[i]; ms<B[i+1]; ms+=1000/HZ){
        if(probe(ms/1000)!=null){ if(!open) open={a:ms,b:ms}; else open.b=ms; }
        else if(open && ms-open.b>GAP){ spans.push(open); open=null; }
      }
      if(open) spans.push(open);
      const o=toHue(hueOf(spec,i),i);
      const skirt=spec.skirt??0.34, band=Math.min(1,2*skirt);
      const breathAvg=1-(spec.breath??0.25)/2;
      /* The band's own profile, which was being emitted flat.
         The tool holds full strength for `core` either side of the radius it
         wants and then falls away as cos squared out to `skirt`:
           k = 1                                        for d <= core
           k = cos((d-core)/(skirt-core) * pi/2)^2       out to skirt
         A snake's mult_factor_increase is read at the pixel's place ALONG the
         snake and not at the time - which is the whole reason this is possible
         without a second effect - and the snake runs from r0-skirt to
         r0+skirt, so d = skirt * |2*idx - 1|. That is symmetric about the
         middle of the snake, which is what `half` is for: each half is the
         same shape, one of them turned round. Inside a half, the plateau and
         the shoulder are two windows side by side, and the shoulder's cos^2 is
         exactly a sin over half a cycle phased to start at its crest. The
         windows are parted by a hair because fixed_window takes both of its
         ends, and two of them meeting on the same value would add up to twice
         the light on that one line of pixels. */
      const prof=amp=>{
        const c=Math.min(0.95,(spec.core??0.11)/Math.max(0.001,skirt)), eps=1e-4;
        const shoulder=ph=>({sin:{min:0,max:1,phase:ph,repeats:0.5}});
        return {half:{
          f1:{comb2:{amount1:amp,amount2:amp,
            f1:{fixed_window:{start:1-c,end:1,cyclic:false,outside_value:0,func:K(1)}},
            f2:{fixed_window:{start:0,end:1-c-eps,cyclic:false,outside_value:0,
                              func:shoulder(-0.25)}}}},
          f2:{comb2:{amount1:amp,amount2:amp,
            f1:{fixed_window:{start:0,end:c,cyclic:false,outside_value:0,func:K(1)}},
            f2:{fixed_window:{start:c+eps,end:1,cyclic:false,outside_value:0,
                              func:shoulder(0.25)}}}}}}; };
      for(const sp of spans){
        const w=Math.min(B[i+1],sp.b+GAP)-sp.a; if(w<400) continue;
        const pieces=Math.max(1,Math.ceil(w/PIECE_MS));
        for(let q=0;q<pieces;q++){
          const w0=sp.a+w*q/pieces, w1=sp.a+w*(q+1)/pieces;
          const head=haloHead(spec,w0,w1-w0,skirt); if(!head) continue;
          const hc=cfg('rad',w0,w1);
          add(RINGS,`${id} (halo, ${L[i]})`,{effect_config:hc,
            snake_brightness:{head,tail_length:K(band),cyclic:false,
              mult_factor_increase:prof((spec.amount??0.8)*g*breathAvg)}});
          if(!colourless(o)) add(RINGS,`${id} hue`,{effect_config:hc,
            snake_hue:{head,tail_length:K(band),cyclic:false,offset_factor:K(o)}});
        }
      }
    } continue; }
  /* Bloom: twelve flowers in every ring, not one ring swelling.
     This was emitted as a sine over the whole ring - the right rhythm and no
     shape whatsoever. The tool's bloom is a snake on `arc`, the MIRRORED
     segment: relPos is min(p,12-p)/7, so pixel 0 and pixel 12 both sit at 0
     and the segment never passes 6/7. A head running 0 to 6/7 therefore does
     not travel round a small ring, it opens a petal outward from pixel 0 in
     both directions at once, in all twelve small rings together.

     Three things turn the sine into that:
       - the snake lives on `arc`, cyclic, tail_length = tail * 6/7;
       - mult_factor_increase is read at the pixel's place ALONG the snake and
         not at the time, which is where the hump belongs: sin with repeats 1
         and phase -0.25 is (1-cos 2pi x)/2, that is sin^2(pi x) - the tool's
         sin(pi x) to within a hair, zero at both ends, and the only hump the
         float vocabulary has;
       - scatter pushes each d1 ring's head on by frac(r*0.618) of a cycle, so
         the blooms ripple round the room instead of pulsing as one. There is
         no phase field anywhere in effect_config, so the offset is written
         into the head function itself, as a sawtooth that starts part-way up.

     Where the controller and the tool still part: a cyclic snake wraps at 1,
     while the tool wraps the window at 6/7, so at the moment the head passes
     the end of `arc` the two disagree about which pixels are still in the
     tail. It is one instant per cycle out of a whole sweep.

     Hue and amplitude may walk across the section (hueStops, growStops) and
     neither can ride a snake function, which is read at a place and not at a
     time. So a walking bloom is cut into legs, each leg holding its own
     colour and its own loudness, and each leg's head picks up the phase where
     the last one left it. */
  if(spec.effect==='bloom'){
    const MAXREL=6/7;
    // frac(x*n + off) * amp + base, as one float function
    const saw=(n,off,amp,base)=>({repeat:{numberOfTimes:n,funcToRepeat:
      off<1e-6 ? lin(base,amp+base)
      : {comb2:{amount1:1,amount2:1,
          f1:{fixed_window:{start:0,end:1-off,cyclic:false,outside_value:0,
                            func:lin(off*amp+base,amp+base)}},
          f2:{fixed_window:{start:1-off,end:1,cyclic:false,outside_value:0,
                            func:lin(base,off*amp+base)}}}}}});
    for(let i=0;i<16;i++){ if(!onIn(key,i)) continue;
      const cycle=(spec.barSec||2)*(spec.bars||1)*1000;
      const walks=(Array.isArray(spec.hueStops)&&spec.hueStops.length>1)
                ||(Array.isArray(spec.growStops)&&spec.growStops.length>1);
      const nLegs=walks?4:1;
      const tail=Math.min(1,spec.tail??0.33)*MAXREL;
      const span=(B[i+1]-B[i])/nLegs;
      for(let j=0;j<nLegs;j++){
        const a0=B[i]+span*j, a1=a0+span, mid=(a0+a1)/2;
        const g=playAt(spec,key,i,mid); if(g<=0) continue;
        const n=Math.max(0.02,span/cycle);
        const o=toHue(hueAtU(spec,i,uIn(mid,i)),i);
        const amt=(spec.amount??0.5)*g;
        const sv=satLift(spec.sat,i);
        const bc=cfg('arc',a0,a1);
        /* The window has to wrap at 6/7, where `arc` ends, and a cyclic snake
           wraps at 1 - so a seventh of the sweep would fall in the empty space
           past the end of the segment and the petals would come out missing a
           third of their light. Two NON-cyclic snakes say it exactly instead:
           one with its head at h, which covers everything at or below the head
           and gives (rp - (h - tail))/tail, the tool's own u; and one with its
           head at h + 6/7, a number past the end of the segment, whose tail
           reaches back to h + 6/7 - tail and so picks up precisely the pixels
           the tool's wrap picks up, with the same u. Where the two meet the
           second is at its tail, which is zero, so nothing is lit twice. */
        const headOf=(r,base)=>{
          const scat=(spec.scatter??0)*((((r-1)*0.618033988749895)%1));
          return saw(n,(scat+(a0-B[i])/cycle)%1,MAXREL,base); };
        /* The tool's light inside the window is sin(pi u): zero at both ends,
           full in the middle. There is no sin(pi x) in the vocabulary - every
           sin runs over whole cycles - and the obvious stand-in, one cycle
           phased to start at its trough, is sin^2(pi u), which is the same
           shape pulled in at the shoulders and wrong by a fifth of the layer's
           own amplitude a quarter of the way along. A triangle carries the
           slope at the ends that no cosine can (they all leave flat), and one
           sin at twice the rate fills the belly it leaves: together they are
           sin(pi u) to within 0.019 on average, 0.074 at worst. */
        const TRI={half:{f1:lin(0,1),f2:lin(1,0)}};
        const hump={comb2:{amount1:amt*1.0736,f1:TRI,
                           amount2:amt*0.1897,
                           f2:{sin:{min:0,max:1,phase:-0.25,repeats:2}}}};
        for(const base of [0,MAXREL]){
          const w=base?' (wrap)':'';
          addPer('blooms'+w,r=>({effect_config:bc,
            snake_brightness:{head:headOf(r,base),tail_length:K(tail),
              cyclic:false,mult_factor_increase:hump}}));
          if(!colourless(o)) addPer('bloom hue'+w,r=>({effect_config:bc,
            snake_hue:{head:headOf(r,base),tail_length:K(tail),cyclic:false,
              offset_factor:K(o)}}));
          if(sv!=null) addPer('bloom sat'+w,r=>({effect_config:bc,
            snake_saturation:{head:headOf(r,base),tail_length:K(tail),
              cyclic:false,mult_factor_increase:K(sv)}}));
        }
      }
    } continue; }
  /* What the second number in an event means depends on which list it came
     from, and it cannot be guessed from its size:

       notes  [ms, durMs, idx]        a duration
       times  ms                      nothing, they are bare
       hits   [ms, idx, count]        an index
       segs   [startMs, endMs, ...]   an end time

     The old rule was "bigger than 5, so it is a duration", which read pipe4's
     end times as lengths and gave every one of its events a window about four
     minutes long. Thirty then overlapped at once, each lifting brightness and
     nudging hue, which compounded into white confetti - and no count could
     show it, because the effects were all present and correct. */
  const kind=spec.notes?'notes':spec.times?'times':spec.hits?'hits':spec.segs?'segs':null;
  const list=kind?spec[kind]:[]; let walk=0;
  const seg={figure:'rad',quarter:'arc',pipering:'centric',spoke:'ind'}[spec.effect]||'all';
  // a pipering glides its hue with pitch, so one event takes the middle of it
  const own=spec.hue??((spec.hueLow!=null&&spec.hueHigh!=null)?(spec.hueLow+spec.hueHigh)/2:null);
  for(const e of list){ const ms=Array.isArray(e)?e[0]:e; const i=secAt(ms);
    if(i<0||!onIn(key,i)) continue;
    // every event is its own effect, so each can carry the gain at its own
    // moment: the level, the swell, the step back and the grow curve
    const g=playAt(spec,key,i,ms); if(g<=0) continue;
    const who=spec.effect==='spoke'?[RINGS[(walk++)%12]]:RINGS;

    if(spec.effect==='figure'){
      /* A figure is a band of half-width `width` travelling outward through the
         CANVAS radius, which runs 0 to 1 - but the small rings only occupy
         0.672 to 0.985 of it, so for most of a note's life the band is in the
         hollow middle and lights nothing. This used to sweep the ring's own rad
         segment from end to end over the whole note, which is a different thing
         happening at a different time.

         So: the window starts when the band first reaches the rings, the head
         carries the band's leading edge, the tail is its full width, and the
         amount fades the way the tool fades it. A held note (rank 2) travels on
         a curve and so reaches the rings earlier. */
      const life=Math.max(60,(e[1]??400)*(spec.hold??1.15));
      const W=spec.width??0.26, slow=spec.slow??0.55;
      const rLow=spec.rLow??0, rHigh=spec.rHigh??1, rank=e[2];
      const rOf=a=>rLow+(rHigh-rLow)*(rank===2?Math.pow(a,slow):a);
      // when the band's leading edge first touches the innermost ring
      let a0=0; for(let q=0;q<=200;q++){ const a=q/200; if(rOf(a)+W>=CANVAS_LO){ a0=a; break; } }
      const t0=ms+a0*life, t1=ms+life; if(t1-t0<30) continue;
      const amtAt=a=>(spec.amount??0.7)*g*(1-0.75*a)*(rank===2?1:0.9);
      const headAt=a=>toRad(rOf(a)+W);
      const band=Math.min(1,2*W/(CANVAS_HI-CANVAS_LO));
      add(who,`${id} (figure)`,{effect_config:cfg('rad',t0,t1),
        snake_brightness:{head:lin(headAt(a0),headAt(1)),tail_length:K(band),
          cyclic:false,mult_factor_increase:lin(amtAt(a0),amtAt(1))}});
      const o=own==null?null:toHue(own,i);
      if(!colourless(o)) add(who,`${id} hue`,{effect_config:cfg('rad',t0,t1),
        snake_hue:{head:lin(headAt(a0),headAt(1)),tail_length:K(band),cyclic:false,offset_factor:K(o)}});
      const sv=toSat(spec.sat,i);
      if(!flatSat(sv)) add(who,`${id} sat`,{effect_config:cfg('rad',t0,t1),
        snake_saturation:{head:lin(headAt(a0),headAt(1)),tail_length:K(band),cyclic:false,mult_factor_decrease:K(sv)}});
      continue; }

    if(spec.effect==='spoke'){
      /* A tick walking round the installation: hit number i lights the wedge at
         angle i/12, and a wedge of 0.045 is wider than one ring's own angular
         width, so in practice it lights the ring nearest that angle. It was
         going to RINGS[walk % 12] instead - the right walk, started at an
         arbitrary ring, so every tick landed on the wrong one. It also ran for
         a flat 400 ms where the tool gives it `fall`, 190. */
      const step=spec.step??1/12, fall=(spec.fall??0.19)*1000;
      const ang=((walk++)*step)%1;
      let pick=1, bestD=9;
      for(let r=1;r<=12;r++){ let d=Math.abs(RANG[r]-ang); if(d>0.5) d=1-d;
        if(d<bestD){ bestD=d; pick=r; } }
      const ec3=cfg('all',ms,ms+fall);
      const amt=(spec.amount??0.85)*g;
      add([pick],`${id} (spoke)`,{effect_config:ec3,
        timed_brightness:{mult_factor_increase:lin(amt,0)}});
      const o3=own==null?null:toHue(own,i);
      if(!colourless(o3)) add([pick],`${id} hue`,{effect_config:ec3,
        timed_hue:{offset_factor:lin(o3,0)}});
      continue; }

    if(spec.effect==='quarter'){
      /* A quarter run is a tap: a wedge standing still at one place on the
         `centric` segment, letting go over `fall`. Its place is k/n - which
         step of the run this hit is - and that is what hits[i][1] and [2] hold.
         It was a snake sweeping `arc`: wrong segment, wrong motion, and 400 ms
         where the tool gives it 500. */
      const fall=(spec.fall??0.5)*1000, wedge=spec.wedge??0.1;
      const k2=e[1]??0, n2=Math.max(1,e[2]??4);
      const at=((k2/n2)%1+1)%1;
      const ec3=cfg('centric',ms,ms+fall);
      const head=K(Math.min(1,at+wedge)), band=K(Math.min(1,2*wedge));
      const amt=(spec.amount??0.5)*g;
      add(who,`${id} (quarter)`,{effect_config:ec3,
        snake_brightness:{head,tail_length:band,cyclic:false,mult_factor_increase:lin(amt,0)}});
      const o3=own==null?null:toHue(own,i);
      if(!colourless(o3)) add(who,`${id} hue`,{effect_config:ec3,
        snake_hue:{head,tail_length:band,cyclic:false,offset_factor:K(o3)}});
      /* No saturation for a quarter run. fill4 is written at 0.60 against a bed
         at 1.0 and would be worth carrying, but it is 32 more effects and the
         heaviest ring is at the ceiling: with it, 1002 of 1000. The same trade
         as the halo, and the first thing to buy back if room appears. */
      continue; }

    if(spec.effect==='pipering'){
      /* A pipe ring is not a sweep. It is a band held from the outer edge of
         the rad segment inward, as deep as the note is high, for as long as the
         note lasts. It was being drawn as a snake crossing `centric`, which is
         the wrong segment and the wrong motion.

         Dropped: the 0.28 s glide between notes and the 0.4 s release, both of
         which would need a second effect each on all 71 of them. */
      const lo=spec.lo??35, hi=spec.hi??40;
      const q01=Math.min(1,Math.max(0,(e[2]-lo)/Math.max(1,hi-lo)));
      const thin=spec.thin??0.2, thick=spec.thick??0.66;
      const depth=thin+(thick-thin)*q01;
      const level=e[3]??1;
      const amt=(spec.amount??0.85)*g*(0.6+0.4*level);
      const ec2=cfg('rad',e[0],e[1]);
      add(who,`${id} (pipering)`,{effect_config:ec2,
        snake_brightness:{head:K(1),tail_length:K(depth),cyclic:false,mult_factor_increase:K(amt)}});
      // its colour rides the same pitch: low notes at hueLow, high at hueHigh
      const hl=spec.hueLow??0.99; let dh=((spec.hueHigh??0.07)-hl)%1;
      if(dh>0.5) dh-=1; if(dh<-0.5) dh+=1;
      const o=toHue(((hl+dh*q01)%1+1)%1,i);
      if(!colourless(o)) add(who,`${id} hue`,{effect_config:ec2,
        snake_hue:{head:K(1),tail_length:K(depth),cyclic:false,offset_factor:K(o)}});
      const sv2=toSat(spec.sat,i);
      if(!flatSat(sv2)) add(who,`${id} sat`,{effect_config:ec2,
        snake_saturation:{head:K(1),tail_length:K(depth),cyclic:false,mult_factor_decrease:K(sv2)}});
      continue; }

    const len=kind==='segs'  ? Math.max(60,e[1]-e[0])
            : kind==='notes' ? Math.max(60,Math.min(4000,e[1]??400))
            : 400;
    const ec=cfg(seg,ms,ms+len);
    add(who,`${id} (${spec.effect})`,
      {effect_config:ec,snake_brightness:{head:lin(0,1),tail_length:K(spec.tail??0.3),cyclic:false,mult_factor_increase:K((spec.amount??0.7)*g)}});
    // the same snake on the hue channel: only the pixels the figure lights turn
    const o=own==null?null:toHue(own,i);
    if(!colourless(o)) add(who,`${id} hue`,
      {effect_config:ec,snake_hue:{head:lin(0,1),tail_length:K(spec.tail??0.3),cyclic:false,offset_factor:K(o)}});
    const sv=toSat(spec.sat,i);
    if(!flatSat(sv)) add(who,`${id} sat`,
      {effect_config:ec,snake_saturation:{head:lin(0,1),tail_length:K(spec.tail??0.3),cyclic:false,mult_factor_decrease:K(sv)}});}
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
// the song's own beat grid, which the drums are written on
const BEATS = P.beatsMs || [];
const BEAT0 = BEATS.length ? BEATS[0] : 0;
const BEAT = BEATS.length > 1 ? (BEATS[BEATS.length-1] - BEATS[0]) / (BEATS.length - 1) : 0;
const onsets = {};
for (const ext of ['.stems.json', '.channels.json']) {
  const f = path.join(SPLIT, 'cache', (P.channelsCache || '') + ext);
  if (!fs.existsSync(f)) continue;
  for (const c of (JSON.parse(fs.readFileSync(f, 'utf8')).channels || [])) onsets[c.id] = c.onsetsMs || [];
  break;
}
for (const [id, spec] of (want('streams')?Object.entries(plan.streams||{}):[])) {
  const row = lv['stream:' + id]; if (!row) continue;
  const hits = onsets[id] || [];
  for (let i = 0; i < 16; i++) {
    const level = row[i] || 0; if (level <= 0) continue;
    const a = B[i], b = B[i + 1];
    const inSec = hits.filter(ms => ms >= a && ms < b);
    if (!inSec.length) continue;            // the channel says nothing here
    const amt = (spec.amount ?? 0.5) * gainAt('stream:' + id, i, midOf(i), spec.noDuck);
    if (amt <= 0) continue;
    /* These drums sit on the beat grid. Measured over the song: every kick is
       within 60 ms of a beat, mean distance 1.9 ms; the percussion is on the
       halves; the hats are a mean 218 ms off a 500 ms beat, which is the
       offbeat. A pulse train with merely the right RATE lands between the hits
       as often as on them. Phased to the grid it lands on them.

       The period is the beat divided by whichever of 1, 2, 3 or 4 is closest
       to the channel's own median gap, and the phase is the median offset its
       onsets actually have from that grid. */
    const beat = BEAT || (b - a) / Math.max(1, inSec.length);
    const gaps = []; for (let k = 1; k < inSec.length; k++) gaps.push(inSec[k] - inSec[k-1]);
    gaps.sort((x, y) => x - y);
    const med = gaps.length ? gaps[gaps.length >> 1] : beat;
    let period = beat, bestD = Infinity;
    for (const div of [1, 2, 3, 4]) { const d = Math.abs(beat / div - med);
      if (d < bestD) { bestD = d; period = beat / div; } }
    const offs = inSec.map(ms => ((ms - BEAT0) % period + period) % period).sort((x, y) => x - y);
    const phase = offs[offs.length >> 1];
    let t0 = BEAT0 + phase + Math.ceil((a - BEAT0 - phase) / period) * period;
    const reps = Math.floor((b - t0) / period);
    if (reps < 1) continue;
    const n = reps;
    const ec = cfg(spec.effect === 'glow' ? 'all' : spec.effect === 'rim' ? 'rad' : 'rand',
      t0, t0 + reps * period, { repeat_num: reps, repeat_start: 0, repeat_end: 1 });
    if (spec.effect === 'glow') {
      // the whole picture lifts and falls back - there is no position in it
      /* The tool's flare is (1 - dt/fall) raised to `curve`, and there is no
         power in the controller's vocabulary - only a straight line. A line
         from the same peak over the same length delivers half the light where
         a squared decay delivers a third, so it would glow half again as
         brightly as it should. The line is shortened to carry the same light
         instead: once the pulses were phased onto the real hits, that error
         stopped averaging out and started showing. */
      const curve = spec.curve ?? 1.6;
      const fall = Math.min(0.9, (spec.fallMs ?? 160) * (2 / (curve + 1)) / period);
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
/* Every gesture gets the shape it actually has. They used to share one
   brightening snake, which for the two that dim was the opposite of the truth -
   and those two are 43 of Lalitha's 73 cues.

   Three of them cross the picture, so the ring they reach first is not the ring
   they reach last. Those are written per ring with the window shifted to when
   the front arrives, which costs nothing: the same effect, timed differently on
   each thing. */
// a window as a fraction of the cue, clipped to it
const slice=(a,dur,u0,u1)=>[a+Math.max(0,Math.min(1,u0))*dur, a+Math.max(0,Math.min(1,u1))*dur];

for(const c of (want('cues')?plan.cues:[])){ const ci=secAt(c.ms); if(ci<0) continue;
  if(!wantCue(c.effect)) continue;
  // a cue is staged under its label, and may refuse the duck - a one-shot that
  // opens a section is not background
  const cg=gainAt('poi:'+String(c.label||c.kind||''),ci,c.ms,c.noDuck); if(cg<=0) continue;
  const dur=c.durMs??700, a=c.ms, b=a+dur, k=c.effect;
  const amt=(c.amount??1)*cg;
  // a rise and fall across the window, which is what every one-shot lift does
  const flare=m=>({sin:{min:0,max:m,phase:-0.25,repeats:1}});

  if(k==='reset'||k==='breathe'){
    /* The picture is drawn in towards the middle and comes back:
       val *= 1 - pull*e*rad, deepest at the hit and deepest at the outside.
       The radial part is dropped - carrying it would need a second effect on
       each of 42 - so it dims by what the middle of a ring feels. */
    const pull=(c.pull??0.55)*cg*RAD_MEAN;
    add(RINGS,'cue reset',{effect_config:cfg('all',a,b),
      timed_brightness:{mult_factor_decrease:lin(1-pull,1)}});
    continue; }

  if(k==='dip'){
    add(RINGS,'cue dip',{effect_config:cfg('all',a,b),
      timed_brightness:{mult_factor_decrease:lin(1-0.5*cg,1)}});
    continue; }

  if(k==='rain'){
    /* Water running down the picture. It was emitted as two snakes on `all`,
       and `all` is the ring's own winding order: the sheet was running through
       the wiring instead of down the room. No segment carries a direction in
       space - measured, every one of them spreads the whole width of a d1 ring
       inside a single relPos level - so a gesture that crosses the picture can
       only be told ring by ring, in time, which is how cross and streak are
       already told. Each ring gets the water when the front reaches its own
       height: a lift while the band is over it, and the wash it leaves behind
       for the rest of the cue. The per-column speeds and the ragged edge are
       inside one ring's own 0.2 of the picture, so they are not told. */
    const band=c.band??0.16, wipe=(c.wipe??0.55)*cg, mist=(c.mist??0.1)*cg;
    const half=band/(1+2*band);
    addPer('cue rain', r=>{                         // the band going over
      const at=(RY[r]+band)/(1+2*band);
      const [s0,s1]=slice(a,dur,at-half,at+half); if(s1<=s0) return null;
      return {effect_config:cfg('all',s0,s1),
        timed_brightness:{mult_factor_increase:flare((c.amount??0.9)*cg*0.82)}}; });
    if(wipe>0.01) addPer('cue rain wash', r=>{      // and what it leaves
      const at=(RY[r]+band)/(1+2*band);
      const [s0,s1]=slice(a,dur,at+half,1); if(s1<=s0) return null;
      return {effect_config:cfg('all',s0,s1),
        timed_brightness:{mult_factor_decrease:K(1-wipe)}}; });
    if(mist>0.01) add(RINGS,'cue rain mist',{       // breath on the glass, at the hit
      effect_config:cfg('all',a,Math.min(b,a+120)),
      timed_brightness:{mult_factor_increase:K(mist)}});
    continue; }

  if(k==='cross'){       // one warm wave over the picture; dir -1 sends it back
    const band=c.band??0.3, dir=c.dir??1, half=band/(1+band);
    addPer('cue cross', r=>{
      const x=dir>0?RX[r]:1-RX[r], at=(x+band)/(1+band);
      const [s0,s1]=slice(a,dur,at-half,at+half); if(s1<=s0) return null;
      return {effect_config:cfg('all',s0,s1),timed_brightness:{mult_factor_increase:flare(amt)}}; });
    // its hueShift is already an offset, so it needs no bed to measure against
    if(!colourless(c.hueShift)) add(RINGS,'cue cross hue',{effect_config:cfg('all',a,b),
      timed_hue:{offset_factor:flare(c.hueShift)}});
    continue; }

  if(k==='streak'){      // a single line straight across and gone
    const ang=(c.angle??0.15)*6.283185, w=c.width??0.06;
    const nx=Math.cos(ang), ny=Math.sin(ang);
    addPer('cue streak', r=>{
      const proj=(RX[r]-0.5)*nx+(RY[r]-0.5)*ny;
      const [s0,s1]=slice(a,dur,(proj+0.5-w+0.2)/1.4,(proj+0.5+w+0.2)/1.4);
      if(s1<=s0) return null;
      return {effect_config:cfg('all',s0,s1),timed_brightness:{mult_factor_increase:flare(amt)}}; });
    const o=c.hue!=null?toHue(c.hue,ci):null;
    if(!colourless(o)) add(RINGS,'cue streak hue',{effect_config:cfg('all',a,b),
      timed_hue:{offset_factor:flare(o)}});
    continue; }

  if(k==='top'){         // only the upper part of the picture lifts
    addPer('cue top', r=>{
      const hi=Math.max(0,RY[r]-RR[r]); if(hi>=0.45) return null;
      // the middle of whatever of this ring lies in the zone
      const mid=(hi+Math.min(0.45,RY[r]+RR[r]))/2;
      return {effect_config:cfg('all',a,b),
        timed_brightness:{mult_factor_increase:lin(amt*(1-mid/0.45),0)}}; });
    continue; }

  if(k==='stamp'){       // two discs, one each side of the picture
    const o=c.hue!=null?toHue(c.hue,ci):null;
    const inStamp=r=>Math.min(Math.hypot(RX[r]-0.18,RY[r]-0.5),
                              Math.hypot(RX[r]-0.82,RY[r]-0.5)) - RR[r] < 0.2;
    addPer('cue stamp', r=>inStamp(r)
      ? {effect_config:cfg('all',a,b),timed_brightness:{mult_factor_increase:lin(amt,0)}} : null);
    if(!colourless(o)) addPer('cue stamp hue', r=>inStamp(r)
      ? {effect_config:cfg('all',a,b),timed_hue:{offset_factor:K(o)}} : null);
    continue; }

  if(k==='shiver'){
    /* Points flickering anywhere: the tool lights a quarter of the picture at
       random and thins that quarter out to nothing over the cue, re-drawing
       the lottery forty times a second. A head cannot jump about, but `rand`
       is already a shuffle, so a window sliding along it holds a random set -
       and the SIZE of the window is what has to be right. A tenth of the
       picture, held, was both too little and too even. Head from 0.25 to 1.25
       against a tail shrinking from 0.25 to 0 covers exactly 0.25 * e of the
       pixels at every moment, which is the tool's own count. */
    add(RINGS,'cue shiver',{effect_config:cfg('rand',a,b),
      snake_brightness:{head:lin(0.25,1.25),tail_length:lin(0.25,0),cyclic:false,
        mult_factor_increase:K(amt*0.8)}});
    continue; }

  // anything with no recipe yet: one lift over the whole picture
  add(RINGS,'cue (generic)',{effect_config:cfg('all',a,b),
    timed_brightness:{mult_factor_increase:lin(amt,0)}});
  const o=c.hueShift!=null?c.hueShift:(c.hue!=null?toHue(c.hue,ci):null);
  if(!colourless(o)) add(RINGS,'cue hue',{effect_config:cfg('all',a,b),
    timed_hue:{offset_factor:K(o)}});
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
