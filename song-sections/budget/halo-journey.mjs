import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const HERE = path.dirname(fileURLToPath(import.meta.url));   // song-sections/budget
const SPLIT = path.join(HERE, '..') + '/';                   // the tool
// the led-rings repo, whether this tool sits inside it or beside it
const REPO  = [path.join(HERE, '..', '..'), path.join(HERE, '..', '..', '..', 'led-rings')]
  .find(p => fs.existsSync(path.join(p, 'presets'))) + '/';
const SONG  = process.argv[2] || 'Lalitha';

const { nestingDepth, functionCount } = await import('./compact.ts');
const P=JSON.parse(fs.readFileSync(path.join(SPLIT,'projects',SONG+'.json'),'utf8'));
const T=[0,1,.72,.56,.48,.40,.88,.33,.62,.52,.76,.94];
const K=v=>({const_value:{value:v}}), lin=(s,e)=>({linear:{start:s,end:e}});
const envelope=pts=>{let lvl=[];for(let i=0;i<pts;i++)lvl.push({fixed_window:{start:i/pts,end:(i+1)/pts,cyclic:false,outside_value:0,func:lin(0,1)}});
  while(lvl.length>1){const up=[];for(let i=0;i<lvl.length;i+=2)up.push(i+1<lvl.length?{comb2:{amount1:1,amount2:1,f1:lvl[i],f2:lvl[i+1]}}:lvl[i]);lvl=up;}return lvl[0];};

const spec=P.plan.elements.halo5, a=P.boundariesMs[6]/1000, b=P.boundariesMs[7]/1000;
const notes=spec.notes||[],bass=spec.bass||[],pLo=spec.pitchLo??52,pHi=spec.pitchHi??78.2;
const glide=spec.glideSec??0.6,hold=spec.holdSec??1.6;
const want=tt=>{let bv=null;for(const sg of bass){if(sg[0]/1000<=tt&&tt<=sg[1]/1000){bv=sg[2];break;}}
  if(bv==null)return null;let mv=null;
  for(let i=notes.length-1;i>=0;i--){const nt=notes[i][0]/1000;if(nt>tt)continue;if(tt-nt>0.4)break;mv=pLo+notes[i][1]*(pHi-pLo);break;}
  if(mv==null)return null;let iv=Math.round(mv-bv)%12;if(iv<0)iv+=12;return T[iv];};
const lb=tt=>{for(let k=0;k<=16;k++){const v=want(tt-hold*k/16);if(v!=null)return v;}return null;};
const HZ=20,N=Math.round((b-a)*HZ),v=[];
for(let k=0;k<N;k++){let s=0,c=0;for(let j=0;j<6;j++){const x=lb(a+k/HZ-glide*j/6);if(x!=null){s+=x;c++;}}v.push(c?s/c:0);}

console.log('--- how many control points can one halo afford? ---');
console.log('pts   depth  nodes/halo   9 halos   verdict');
for (const pts of [4,8,16,32,64,128,343]) {
  const eff={effect_config:{segments:'rad',start_time:0,end_time:1000},
    snake_brightness:{head:envelope(pts),tail_length:K(.17),cyclic:false,mult_factor_increase:K(.8)}};
  const d=nestingDepth(eff), n=functionCount(eff);
  console.log(String(pts).padStart(3)+'   '+String(d).padStart(5)+'  '+String(n).padStart(10)+'  '+String(n*9).padStart(8)
    +'   '+((d<=10&&n*9<=3500)?'fits':(d>10?'too deep':'too many nodes')));
}
const err=pts=>{let e=[];for(let k=0;k<N;k++){const u=k/(N-1)*(pts-1),j=Math.min(pts-2,Math.floor(u)),f=u-j;
  const at=p=>v[Math.round(p/(pts-1)*(N-1))];e.push(Math.abs(v[k]-(at(j)+(at(j+1)-at(j))*f)));}
  e.sort((x,y)=>x-y);return [e[Math.floor(e.length/2)],e.at(-1)];};
console.log('\n--- what the simplification costs, on a radius that runs 0..1 ---');
for (const pts of [4,8,16,32,64]) { const [m,w]=err(pts);
  console.log('  '+String(pts).padStart(3)+' points: typically off by '+m.toFixed(3)+', worst '+w.toFixed(3)); }

console.log('\n--- is the journey periodic on the 16 s loop? ---');
const lag=16*HZ; let num=0,den=0;
for(let k=0;k+lag<N;k++){num+=Math.abs(v[k]-v[k+lag]);den++;}
const spread=Math.max(...v)-Math.min(...v);
console.log('  mean difference one loop apart: '+(num/den).toFixed(3)+'  (the journey itself spans '+spread.toFixed(3)+')');
console.log('  => '+((num/den)<spread*0.15?'periodic: one loop + repeat_num would do'
  :'NOT periodic: every loop is different, a repeat would not reproduce it'));
