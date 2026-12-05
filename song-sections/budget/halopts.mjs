import fs from 'fs';
const P=JSON.parse(fs.readFileSync('../projects/Lalitha.json','utf8'));
const B=P.boundariesMs, lv=P.plan.staging.levels, LOOP=16000;
const T=[0.00,1.00,0.72,0.56,0.48,0.40,0.88,0.33,0.62,0.52,0.76,0.94];

// the meter's cheap estimate, copied from app.js
function meter(spec,aMs,bMs){
  const notes=spec.notes||[],bass=spec.bass||[];
  if(!notes.length||!bass.length) return 2;
  const pLo=spec.pitchLo??52,pHi=spec.pitchHi??78.2;
  let bi=0,prev=null,changes=0;
  for(const n of notes){const ms=n[0]; if(ms<aMs) continue; if(ms>=bMs) break;
    const t=ms/1000;
    while(bi<bass.length&&bass[bi][1]/1000<t) bi++;
    const sg=bass[bi]; if(!sg||sg[0]/1000>t) continue;
    let iv=Math.round((pLo+n[1]*(pHi-pLo))-sg[2])%12; if(iv<0) iv+=12;
    const v=T[iv]; if(prev===null||Math.abs(v-prev)>0.02) changes++; prev=v;}
  const loops=Math.max(1,Math.round((bMs-aMs)/LOOP));
  return Math.max(2,2*Math.round(changes/loops)+1);
}
// the converter's faithful count, copied from convert.mjs
function faithful(spec,a,b){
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
console.log('halo          section        meter  faithful  ratio');
let worst=0;
for(const [id,spec] of Object.entries(P.plan.elements)){
  if(spec.effect!=='halo') continue;
  const row=lv['element:'+id]; if(!row) continue;
  for(let i=0;i<16;i++){ if((row[i]||0)<=0) continue;
    const loops=Math.max(1,Math.round((B[i+1]-B[i])/LOOP));
    const m=meter(spec,B[i],B[i+1]);
    const f=Math.max(2,Math.round(faithful(spec,B[i]/1000,B[i+1]/1000)/loops));
    const r=f/m; worst=Math.max(worst,r);
    console.log(id.padEnd(8),(P.labels[i]||'').padEnd(14),String(m).padStart(7),String(f).padStart(9),r.toFixed(2).padStart(7));}
}
console.log('\nworst ratio faithful/meter:', worst.toFixed(2));
