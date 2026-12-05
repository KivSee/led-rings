import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const HERE = path.dirname(fileURLToPath(import.meta.url));   // song-sections/budget
const SPLIT = path.join(HERE, '..') + '/';                   // the tool
const REPO  = path.join(HERE, '..', '..', 'led-rings') + '/';// Amir's repo
const SONG  = process.argv[2] || 'Lalitha';

const { nestingDepth, functionCount, compactEffects } = await import('./compact.ts');
const { functionDepth, MAX_FUNCTION_DEPTH } = await import('./depth.ts');
const { sequence } = JSON.parse(fs.readFileSync(path.join(HERE,'lalitha.sequence.json'),'utf8'));
const r = sequence.ring1; r.num_repeats = 1; r.effects = compactEffects(r.effects);
const fd = Math.max(...r.effects.map(functionDepth));
const nd = Math.max(...r.effects.map(nestingDepth));
const fns = functionCount(r);
const row=(n,v,lim,ok)=>console.log('  '+n.padEnd(22)+String(v).padStart(6)+'   '+lim.padEnd(22)+(ok?'ok':'OVER'));
console.log('ring1');
row('effects', r.effects.length, 'limit < 1000', r.effects.length<1000);
row('function depth', fd, `hard limit <= ${MAX_FUNCTION_DEPTH}`, fd<=MAX_FUNCTION_DEPTH);
row('function nodes', fns, 'limit <= 3500', fns<=3500);
row('JSON nesting', nd, "children's own <= 10", nd<=10);
console.log('\nsequence.ts checkFunctionDepth (the one every send runs): ' + (fd>MAX_FUNCTION_DEPTH?'THROWS':'PASSES'));
console.log('children.ts gate:                                       ' + ((r.effects.length>=1000||nd>10||fns>3500)?'THROWS':'PASSES'));
