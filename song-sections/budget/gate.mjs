import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const HERE = path.dirname(fileURLToPath(import.meta.url));   // song-sections/budget
const SPLIT = path.join(HERE, '..') + '/';                   // the tool
const REPO  = path.join(HERE, '..', '..', 'led-rings') + '/';// Amir's repo
const SONG  = process.argv[2] || 'Lalitha';

const { nestingDepth, functionCount, compactEffects } = await import('./compact.ts');
const { functionDepth, MAX_FUNCTION_DEPTH } = await import('./depth.ts');
const seq = JSON.parse(fs.readFileSync(path.join(HERE,'lalitha.sequence.json'),'utf8'));

/* Every ring, not just ring1. A spoke steps round the installation and lands on
   one ring at a time, so the rings do not carry the same load and ring1 is not
   automatically the worst. A send is refused per thing, so the worst ring is
   the one that decides. */
let worst = null;
for (const [name, ring] of Object.entries(seq)) {
  const r = { ...ring, num_repeats: 1, effects: compactEffects(ring.effects) };
  const m = {
    name,
    effects: r.effects.length,
    fd: Math.max(...r.effects.map(functionDepth)),
    nd: Math.max(...r.effects.map(nestingDepth)),
    fns: functionCount(r),
  };
  if (!worst || m.effects > worst.effects || m.fns > worst.fns) worst = m;
}
const { name, effects: count, fd, nd, fns } = worst;
const r = { effects: { length: count } };
const row=(n,v,lim,ok)=>console.log('  '+n.padEnd(22)+String(v).padStart(6)+'   '+lim.padEnd(22)+(ok?'ok':'OVER'));
console.log(`${name}  (the heaviest of ${Object.keys(seq).length} rings)`);
row('effects', count, 'limit < 1000', count<1000);
row('function depth', fd, `hard limit <= ${MAX_FUNCTION_DEPTH}`, fd<=MAX_FUNCTION_DEPTH);
row('function nodes', fns, 'limit <= 3500', fns<=3500);
row('JSON nesting', nd, "children's own <= 10", nd<=10);
console.log('\nsequence.ts checkFunctionDepth (the one every send runs): ' + (fd>MAX_FUNCTION_DEPTH?'THROWS':'PASSES'));
console.log('children.ts gate:                                       ' + ((count>=1000||nd>10||fns>3500)?'THROWS':'PASSES'));
