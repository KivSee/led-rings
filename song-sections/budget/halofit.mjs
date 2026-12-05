/* How well does a handful of sine terms carry a halo's radius?

   A halo sits at a radius the music chooses and glides there; the controller
   has no way to write an arbitrary curve. comb2 over fixed_windows can, but it
   double-counts at every seam, and a seam in a head function throws the band to
   the edge for a frame. Sines have no seams, and the radius is slow - glide
   0.6 to 2 s, hold 1.6 - so a few harmonics may be enough. This measures it. */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
// resolve against this file, not the shell's cwd: it is imported from elsewhere
const HERE = path.dirname(fileURLToPath(import.meta.url));
const P = JSON.parse(fs.readFileSync(path.join(HERE,'..','projects','Lalitha.json'),'utf8'));
const T=[0.00,1.00,0.72,0.56,0.48,0.40,0.88,0.33,0.62,0.52,0.76,0.94];

export function radiusSampler(spec){
  const notes=spec.notes||[],bass=spec.bass||[],pLo=spec.pitchLo??52,pHi=spec.pitchHi??78.2;
  const glide=spec.glideSec??0.6,hold=spec.holdSec??1.6;
  const rLow=spec.rLow??0.14,rHigh=spec.rHigh??0.9;
  const want=tt=>{let bv=null;for(const sg of bass){if(sg[0]/1000<=tt&&tt<=sg[1]/1000){bv=sg[2];break;}}
    if(bv==null)return null;let mv=null;
    for(let i=notes.length-1;i>=0;i--){const nt=notes[i][0]/1000;if(nt>tt)continue;if(tt-nt>0.4)break;mv=pLo+notes[i][1]*(pHi-pLo);break;}
    if(mv==null)return null;let iv=Math.round(mv-bv)%12;if(iv<0)iv+=12;return T[iv];};
  const lb=tt=>{for(let k=0;k<=16;k++){const v=want(tt-hold*k/16);if(v!=null)return v;}return null;};
  return tt=>{ let s=0,c=0;
    for(let j=0;j<6;j++){const v=lb(tt-glide*j/6);if(v!=null){s+=v;c++;}}
    return c? rLow+(rHigh-rLow)*(s/c) : null; };
}

/** a0 plus the K strongest harmonics of one loop, by plain DFT */
export function fitHarmonics(sample, t0, loopSec, K, N=128){
  const y=[]; let last=null;
  for(let i=0;i<N;i++){ const v=sample(t0+loopSec*i/N); y.push(v==null?last:(last=v)); }
  if(y.some(v=>v==null)){ const f=y.find(v=>v!=null); if(f==null) return null;
    for(let i=0;i<N;i++) if(y[i]==null) y[i]=f; }
  const a0=y.reduce((s,v)=>s+v,0)/N;
  const terms=[];
  for(let k=1;k<=32;k++){
    let re=0,im=0;
    for(let i=0;i<N;i++){ const th=2*Math.PI*k*i/N; re+=y[i]*Math.cos(th); im+=y[i]*Math.sin(th); }
    re=2*re/N; im=2*im/N;
    terms.push({k, amp:Math.hypot(re,im), phase:Math.atan2(re,im)/(2*Math.PI)});
  }
  terms.sort((a,b)=>b.amp-a.amp);
  const keep=terms.slice(0,K);
  const approx=x=>a0+keep.reduce((s,t)=>s+t.amp*Math.sin(2*Math.PI*(t.k*x+t.phase)),0);
  let err=0,span=Math.max(...y)-Math.min(...y);
  for(let i=0;i<N;i++) err+=Math.abs(y[i]-approx(i/N));
  return { a0, keep, meanErr:err/N, span };
}

if (process.argv[1] && process.argv[1].endsWith('halofit.mjs')) {
  console.log('halo     section        span   mean error with K terms');
  console.log('                                K=2     K=4     K=6     K=8');
  const B=P.boundariesMs, lv=P.plan.staging.levels;
  for(const [id,spec] of Object.entries(P.plan.elements)){
    if(spec.effect!=='halo') continue;
    const row=lv['element:'+id]||[];
    for(let i=0;i<16;i++){ if((row[i]||0)<=0) continue;
      const s=radiusSampler(spec);
      const out=[2,4,6,8].map(K=>{ const f=fitHarmonics(s,B[i]/1000,16,K); return f?f.meanErr.toFixed(4):'  -  '; });
      const f2=fitHarmonics(s,B[i]/1000,16,2);
      console.log(id.padEnd(8),(P.labels[i]||'').padEnd(14),(f2?f2.span.toFixed(3):'-').padStart(5),
        '  '+out.map(x=>String(x).padStart(6)).join('  '));
    }
  }
}
