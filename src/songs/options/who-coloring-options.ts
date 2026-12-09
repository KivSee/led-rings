// Coloring options for who (who-colorings.ts: every palette with every layout) for the gallery
// (ui/background-gallery.html?set=who_coloring), which loops the song so far (beats 0-64: intro, build, hit) with
// every coloring side by side, in time with the song; filter by palette or by layout. Each card is who.ts exported
// with WHO_COLORING=<the coloring>, so the motion and the drums play on top as in the song.
// Run it (npx ts-node src/songs/options/who-coloring-options.ts) to write ui/public/who_coloring-options.json.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { COLORINGS, DEFAULT_COLORING } from "../who-colorings";

const SET = "who_coloring";
// As in who.ts.
const BPM = 146, LENGTH = 168.07, OFFSET_MS = 1726;
const PLAY_FROM = 0, PLAY_TO = 64;
const PARALLEL = 8;

const root = path.join(__dirname, "..", "..", "..");
const run = promisify(execFile);
const toSec = (beat: number) => OFFSET_MS / 1000 + (beat * 60) / BPM;

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "who-coloring-"));
  const sequences: unknown[] = new Array(COLORINGS.length);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < COLORINGS.length) {
      const i = next++;
      const out = path.join(tmp, `${i}.json`);
      await run("npx", ["ts-node", "--transpile-only", "src/export-sequence.ts", "src/songs/who.ts", out],
        { cwd: root, env: { ...process.env, WHO_COLORING: COLORINGS[i].name } });
      sequences[i] = JSON.parse(fs.readFileSync(out, "utf8")).sequence;
      if (++done % 20 === 0) console.log(`  ${done} / ${COLORINGS.length}`);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  fs.rmSync(tmp, { recursive: true });
  // The one in the song first.
  const order = COLORINGS.map((_, i) => i).sort((a, b) =>
    Number(COLORINGS[b].name === DEFAULT_COLORING) - Number(COLORINGS[a].name === DEFAULT_COLORING));
  const options = order.map(i => {
    const c = COLORINGS[i], now = c.name === DEFAULT_COLORING;
    return { name: now ? `${c.name} (now)` : c.name, category: c.palette.name, tags: [c.layout.name],
      desc: `${c.palette.name}: ${c.palette.desc}. ${c.layout.desc}.`, sequence: sequences[i] as Record<string, { effects: unknown[] }> };
  });
  const file = path.join(root, "ui", "public", `${SET}-options.json`);
  fs.writeFileSync(file, JSON.stringify({ loopSeconds: LENGTH, audio: "who.wav", from: toSec(PLAY_FROM), to: toSec(PLAY_TO), options }));
  const counts = options.map(o => Math.max(...Object.values(o.sequence).map(s => s.effects.length)));
  console.log(`Saved ${file}: ${options.length} colorings (${(fs.statSync(file).size / 1e6).toFixed(0)} MB); ` +
    `effects per ring (most) ${Math.min(...counts)}-${Math.max(...counts)}`);
})();
