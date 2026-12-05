/**
 * The ring renderer, ported to plain JS from led-rings/ui/src/player/render.ts
 * (itself a port of kivsee-render, the C++ renderer on the ring controllers),
 * plus the pixel geometry from ui/src/player/geometry.ts.
 *
 * Every frame starts all pixels black, then renders a ring's effects in order,
 * each one changing the pixels of its segment in place — exactly as a d1 ring does.
 */

let SEGMENTS = {};
export let PIXELS_PER_RING = 144;

export async function loadSegments(url = 'ring/segments.json') {
  const d = await fetch(url).then(r => r.json());
  SEGMENTS = {};
  for (const seg of d.segments) SEGMENTS[seg.name] = seg.pixels.map(p => ({ index: p.index, relPos: p.relPos }));
  PIXELS_PER_RING = d.numberOfPixels;
  return PIXELS_PER_RING;
}

/** relPos of every pixel index in one segment, or null where the pixel is not in it.
    The elements that are written against a real segment need this, so they address
    pixels the way an effect on the rings would rather than by place on the screen. */
export function segRelPos(name) {
  const seg = SEGMENTS[name];
  if (!seg) return null;
  const out = new Array(PIXELS_PER_RING).fill(null);
  for (const p of seg) out[p.index] = p.relPos;
  return out;
}

export function evalFloat(f, x) {
  if (!f) return 0;
  if (f.const_value) return f.const_value.value ?? 0;
  if (f.constValue) return f.constValue.value ?? 0;
  if (f.linear) return (f.linear.start ?? 0) + x * ((f.linear.end ?? 0) - (f.linear.start ?? 0));
  if (f.sin) {
    const { min = 0, max = 0, phase = 0, repeats = 0 } = f.sin;
    return ((Math.sin((x * repeats + phase) * 2 * Math.PI) + 1) / 2) * (max - min) + min;
  }
  if (f.steps) {
    const { num_steps = 0, diff_per_step = 0, first_step_value = 0 } = f.steps;
    return first_step_value + diff_per_step * Math.trunc(x * num_steps);
  }
  if (f.repeat) return evalFloat(f.repeat.funcToRepeat, (x * (f.repeat.numberOfTimes ?? 0)) % 1);
  if (f.half) return x < 0.5 ? evalFloat(f.half.f1, x * 2) : evalFloat(f.half.f2, (x - 0.5) * 2);
  if (f.comb2) return (f.comb2.amount1 ?? 0) * evalFloat(f.comb2.f1, x) + (f.comb2.amount2 ?? 0) * evalFloat(f.comb2.f2, x);
  if (f.fixed_window) {
    const { start = 0, end = 0, cyclic, outside_value = 0, func } = f.fixed_window;
    const length = end - start;
    if (length <= 0) return outside_value;
    let t = x;
    if (cyclic) { const fromStart = t - start; t = start + (fromStart - Math.floor(fromStart)); }
    if (t < start || t > end) return outside_value;
    return evalFloat(func, (t - start) / length);
  }
  if (f.moving_window) {
    const { inside_value = 0, outside_value = 0, cyclic } = f.moving_window;
    const start = evalFloat(f.moving_window.start, x), end = evalFloat(f.moving_window.end, x);
    if (end < start) return outside_value;
    let t = x;
    if (cyclic) { const fromStart = t - start; t = start + (fromStart - Math.floor(fromStart)); }
    return t >= start && t <= end ? inside_value : outside_value;
  }
  return 0;
}

/** Where a pixel falls on a snake: undefined outside it, else 0 (tail) … 1 (head). */
function snakeIndex(relPos, head, tailLength, cyclic) {
  const tail = head - tailLength;
  let idx;
  if (cyclic && tail < 0) {
    const wrappedTail = tail + 1;
    if (relPos >= wrappedTail) idx = (relPos - wrappedTail) / tailLength;
    else if (relPos <= head) idx = (1 - wrappedTail + relPos) / tailLength;
    else return undefined;
  } else {
    if (relPos < tail || relPos > head) return undefined;
    idx = tailLength > 0 ? (relPos - tail) / tailLength : 1;
  }
  return Math.min(1, Math.max(0, idx));
}
const snakeHead = (cfg, t) => { const h = evalFloat(cfg.head, t); return cfg.cyclic ? h - Math.trunc(h) : h; };
// the preset files in the repo write some fields in camelCase
const tailLen = (cfg, t) => evalFloat(cfg.tail_length ?? cfg.tailLength, t);

function applyMult(px, ch, cfg, x) {
  if (cfg.mult_factor_increase) px[ch] = px[ch] + (1 - px[ch]) * evalFloat(cfg.mult_factor_increase, x);
  else px[ch] *= evalFloat(cfg.mult_factor_decrease, x);
}

function renderEffect(e, seg, leds, t) {
  if (e.const_color) {
    const { hue = 0, sat = 0, val = 0 } = e.const_color.color ?? {};
    for (const { index } of seg) { const px = leds[index]; px.hue = hue; px.sat = sat; px.val = val; }
  } else if (e.rainbow) {
    const start = evalFloat(e.rainbow.hue_start, t), diff = evalFloat(e.rainbow.hue_end, t) - start;
    for (const { index, relPos } of seg) { const px = leds[index]; px.hue = start + diff * relPos; px.sat = 1; px.val = 1; }
  } else if (e.brightness) {
    const m = evalFloat(e.brightness.mult_factor, t);
    for (const { index } of seg) leds[index].val *= m;
  } else if (e.hue || e.timed_hue) {
    const o = evalFloat((e.hue ?? e.timed_hue).offset_factor, t);
    for (const { index } of seg) leds[index].hue += o;
  } else if (e.saturation) {
    const m = evalFloat(e.saturation.mult_factor, t);
    for (const { index } of seg) leds[index].sat *= m;
  } else if (e.timed_brightness || e.timed_saturation) {
    const cfg = e.timed_brightness ?? e.timed_saturation;
    const ch = e.timed_brightness ? 'val' : 'sat';
    for (const { index } of seg) applyMult(leds[index], ch, cfg, t);
  } else if (e.position_brightness || e.position_saturation) {
    const cfg = e.position_brightness ?? e.position_saturation;
    const ch = e.position_brightness ? 'val' : 'sat';
    for (const { index, relPos } of seg) applyMult(leds[index], ch, cfg, relPos);
  } else if (e.position_hue) {
    for (const { index, relPos } of seg) leds[index].hue += evalFloat(e.position_hue.offset_factor, relPos);
  } else if (e.snake_brightness || e.snake_saturation || e.snake_hue) {
    const cfg = e.snake_brightness ?? e.snake_saturation ?? e.snake_hue;
    const head = snakeHead(cfg, t), tail = tailLen(cfg, t);
    for (const { index, relPos } of seg) {
      const idx = snakeIndex(relPos, head, tail, !!cfg.cyclic);
      if (idx === undefined) continue;
      if (e.snake_hue) leds[index].hue += evalFloat(cfg.offset_factor, idx);
      else applyMult(leds[index], e.snake_brightness ? 'val' : 'sat', cfg, idx);
    }
  } else if (e.snake) {
    const head = snakeHead(e.snake, t), tail = tailLen(e.snake, t);
    if (tail === 0) { for (const { index } of seg) leds[index].val = 0; return; }
    let next = Infinity, current = -Infinity;
    for (const { relPos } of seg) {
      if (relPos > head && relPos < next) next = relPos;
      else if (relPos <= head && relPos > current) current = relPos;
    }
    for (const { index, relPos } of seg) {
      if (relPos === next) { leds[index].val *= 1 - (next - head) / (next - current); continue; }
      const h = e.snake.cyclic && relPos > head ? head + 1 : head;
      leds[index].val *= relPos > h || relPos < h - tail ? 0 : (relPos - (h - tail)) / tail;
    }
  }
}

/** The effect's rel_time (0-1) at time t inside the loop, or undefined when it does not render. */
export function effectRelTime(c, t) {
  if (t < c.start_time || t >= c.end_time) return undefined;
  let rel = (t - c.start_time) / (c.end_time - c.start_time);
  const repeats = c.repeat_num ?? 0;
  if (repeats > 0) {
    const inCycle = (rel * repeats) % 1;
    const start = c.repeat_start ?? 0, end = c.repeat_end ?? 0;
    if (inCycle < start || inCycle > end) return undefined;
    rel = (inCycle - start) / (end - start);
  }
  return rel;
}

/** Render one ring's effects at `timeMs` inside its loop into `leds`. */
export function renderRing(seq, timeMs, leds) {
  for (const px of leds) { px.hue = 0; px.sat = 0; px.val = 0; }
  if (!seq || !seq.effects || timeMs < 0) return;
  const dur = seq.duration_ms || durationOf(seq);
  if (dur <= 0) return;
  const t = timeMs % dur;
  for (const e of seq.effects) {
    const rel = effectRelTime(e.effect_config, t);
    if (rel === undefined) continue;
    const seg = SEGMENTS[e.effect_config.segments || 'all'];
    if (seg) renderEffect(e, seg, leds, rel);
  }
}

/** A preset carries no duration: the last end_time is its loop. */
export function durationOf(seq) {
  let end = 0;
  for (const e of seq?.effects || []) end = Math.max(end, e.effect_config?.end_time || 0);
  return end;
}
export function presetDuration(preset) {
  let end = 0;
  for (const ring of Object.values(preset || {})) end = Math.max(end, durationOf(ring));
  return end;
}
export const newLeds = () => Array.from({ length: PIXELS_PER_RING }, () => ({ hue: 0, sat: 0, val: 0 }));

/* How bright a pixel actually comes out of the rings.

   The renderer above is a faithful port and keeps val linear - which is what
   led-rings' own UI does too, in the player, both galleries and the Song Sync
   page. None of them model the LEDs' response.

   Amir's account of the firmware is that the rings light an LED at val^2,
   scaled by the rig's global_brightness (DEFAULT_BRIGHTNESS = 0.2 in
   led-rings/src/mqtt-brightness.ts, which this repo does confirm). The global
   is a flat scale applied after the square, so it sets how dark the whole wall
   is and changes nothing about the balance between layers. The square is what
   changes the balance: it compresses a bed at 0.30 to 0.09 while a figure at
   0.85 only falls to 0.72, so a dim bed loses far more than a bright layer
   over it. Only the square is modelled here. Folding in the 0.2 as well would
   be truer to one evening's rig setting and would leave a black screen to
   direct against.

   This is his account, not something this repo can check - led-rings carries no
   renderer C++ - and their own UI disagrees with it by omission. That is why it
   is a switch and not a silent correction: RINGS draws the LEDs' curve, BRIGHT
   draws the port's own linear val. The switch cannot change a production, only
   how it is looked at. */
export const LED_VAL_GAMMA = 2;
let ledCurve = true;
export const setLedCurve = on => { ledCurve = !!on; };

/** Seen saturation is sat^4 on the LEDs, like the Song Sync page. */
export function hsvRgb({ hue, sat, val }) {
  const s = Math.pow(Math.min(1, Math.max(0, sat)), 4);
  const v0 = Math.min(1, Math.max(0, val));
  const v = ledCurve ? Math.pow(v0, LED_VAL_GAMMA) : v0;
  const h = (((hue % 1) + 1) % 1) * 6, i = Math.floor(h), f = h - i;
  const p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
  const [r, g, b] = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
  return [r * 255, g * 255, b * 255];
}

// --- the installation: 12 big rings, each 12 small rings of 12 pixels ---------
const D0_OFFSET = 9;
export const PIXEL_POS = [];     // {r, index, x, y} in -1..1
export const RING_CENTER = [];
{
  const at = (cx, cy, R, deg) => { const a = (deg * Math.PI) / 180; return [cx + R * Math.sin(a), cy - R * Math.cos(a)]; };
  for (let r = 1; r <= 12; r++) {
    const A = (r + 0.5) * 30;
    const [x1, y1] = at(0, 0, 500, A);
    RING_CENTER[r] = { x: x1 / 640, y: y1 / 640 };
    for (let i = 0; i < 12; i++) {
      const Ai = A + 180 + (((i + D0_OFFSET) % 12) + 0.5) * 30;
      const [x0, y0] = at(x1, y1, 100, Ai);
      for (let p = 0; p < 12; p++) {
        const [x, y] = at(x0, y0, 20, Ai + 180 + (p + 0.5) * 30);
        PIXEL_POS.push({ r, index: i * 12 + p, x: x / 640, y: y / 640 });
      }
    }
  }
}
