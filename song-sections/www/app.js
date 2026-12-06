// Section Splitter — song sectioning / POI / channel analysis front-end.
import { loadSegments, renderRing, presetDuration, newLeds, hsvRgb, PIXEL_POS, segRelPos, setLedCurve } from './ring/render.js';
const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt = t => {
  if (!isFinite(t)) return '0:00.00';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
};
const fmtShort = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const parseTime = str => {
  const s = String(str).trim();
  if (!s) return NaN;
  if (s.includes(':')) { const [m, sec] = s.split(':'); return (+m) * 60 + (+sec); }
  return +s;
};
const api = async (url, opts) => {
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (j && j.error) throw new Error(j.error);
  return j;
};
const post = (url, body) => api(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

let toastTimer;
function toast(msg, ms = 2200) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, ms);
}

// ---------------------------------------------------------------- transport
const transport = {
  ac: null, buf: null, src: null, startAt: 0, offset: 0, rate: 1, playing: false,
  onchange: null,
  mixIn: null, mixFilters: [],
  load(ac, buf) {
    this.ac = ac; this.buf = buf; this.offset = 0; this.playing = false;
    if (!this.mixIn) { this.mixIn = ac.createGain(); this.setFilters([]); }
  },
  /** Re-wire source → filters → speakers. Safe to call while playing. */
  setFilters(specs) {
    if (!this.ac || !this.mixIn) return;
    this.mixIn.disconnect();
    this.mixFilters.forEach(f => f.disconnect());
    this.mixFilters = specs.map(sp => {
      const f = this.ac.createBiquadFilter();
      f.type = sp.type; f.frequency.value = sp.freq;
      if (sp.Q) f.Q.value = sp.Q;
      f.gain.value = sp.gain;
      return f;
    });
    let node = this.mixIn;
    for (const f of this.mixFilters) { node.connect(f); node = f; }
    node.connect(this.ac.destination);
  },
  get duration() { return this.buf ? this.buf.duration : 0; },
  get paused() { return !this.playing; },
  set playbackRate(r) {
    const t = this.currentTime; this.rate = r;
    if (this.playing) { this._stop(); this._start(t); } else { this.offset = t; }
  },
  get currentTime() {
    if (!this.playing) return this.offset;
    return Math.min(this.duration, this.offset + (this.ac.currentTime - this.startAt) * this.rate);
  },
  set currentTime(t) {
    if (!this.buf) return;
    t = clamp(t, 0, this.duration - 0.01);
    if (this.playing) { this._stop(); this._start(t); } else { this.offset = t; }
  },
  _start(t) {
    const s = this.ac.createBufferSource();
    s.buffer = this.buf; s.playbackRate.value = this.rate;
    s.connect(this.mixIn || this.ac.destination);
    s.onended = () => { if (this.src === s && this.playing && this.currentTime >= this.duration - 0.05) this.pause(); };
    s.start(0, t);
    this.src = s; this.offset = t; this.startAt = this.ac.currentTime; this.playing = true;
  },
  _stop() {
    if (this.src) { this.src.onended = null; try { this.src.stop(); } catch {} this.src = null; }
    this.playing = false;
  },
  play() {
    if (!this.buf || this.playing) return;
    // parked at the end there is nothing left to play, so start over; the
    // window is a whole second because the decoded buffer and the song's own
    // length never agree to the millisecond
    if (this.offset >= this.duration - 1) this.offset = 0;
    this.ac.resume(); this._start(this.offset); this.onchange?.();
  },
  pause() { if (!this.playing) return; const t = this.currentTime; this._stop(); this.offset = t; this.onchange?.(); },
  toggle() { this.paused ? this.play() : this.pause(); },
};

// ---------------------------------------------------------------- state
const BLANK = () => ({
  id: null, name: 'Untitled', songPath: null, songFile: null,
  durationMs: 0, estimatedBpm: 120, barOffsetBeats: 0,
  beatsMs: [], boundariesMs: [], labels: [], labelEdits: [], pois: [], channelsCache: null,
  presets: [],          // one preset id per section, graded along the song
  streams: {},          // per channel: { name, on } — the Streams tab
  muteOff: true,        // a switched-off stream is also ducked in what you hear
  stems: [],            // separated stems: [{id, path, name}] — real lanes instead of bands
  notes: [],            // one direction per section, written on the Direction tab
  streamNotes: {},      // one direction per stream, by channel id
  elements: [],         // the motifs this song is built on: [{id, name, what, note}]
  silent: false,        // no audio: run on the stored grid alone
  plan: null,           // the staging plan: section presets, stream layers, cue one-shots
});
let P = BLANK();
let beats = [];          // seconds
let bounds = [];         // seconds
let channels = null;     // {hopMs, channels:[{id,label,color,env:Uint8Array,onsetsMs}]}
let peaks = null, PEAK_N = 0, DUR = 0;
let sel = 0, selEdge = 1, selPoi = -1;
let viewStart = 0, zoomSec = 30;
let looping = false, dragging = null, dirty = false, stopAt = null;
let directing = false;        // step 6: the tables turn into the direction sheet
/* Which wizard step you are standing in. Kept on its own rather than read back
   off the open panels, so the rings can keep playing while you step away. */
let atStep = null;
let lanesOpen = false;        // the per-channel lanes under the master waveform
let ringShare = 50;           // per cent of the lower row the ring preview takes
let soloSaved = null;         // the stream switches to put back after a solo listen
let serverState = { projects: [], startDirs: [] };

/* A project imported from the repo has a beat grid and a length but no audio.
   It still has a timeline, so the tool runs it on a silent track of the right
   length: everything works except the sound and the waveform. */
const hasSong = () => (!!P.songPath || !!P.silent) && !!peaks;
const nSec = () => Math.max(0, bounds.length - 1);
const barSec = () => 4 * 60 / (P.estimatedBpm || 120);
const barOffset = () => P.barOffsetBeats | 0;
const snapMode = () => $('snap').value;
const hue = i => `hsl(${(i * 47) % 360} 62% ${document.documentElement.dataset.theme === 'dark' ? 52 : 44}%)`;

function markDirty() { dirty = true; debutAtCache.sig = ''; renderBudget(); $('saveNote').textContent = 'unsaved changes'; }

// ---------------------------------------------------------------- beats / snap
function beatIndexAt(t) {
  if (!beats.length) return 0;
  let lo = 0, hi = beats.length - 1;
  if (t <= beats[0]) return 0;
  if (t >= beats[hi]) return hi;
  while (lo < hi - 1) { const m = (lo + hi) >> 1; beats[m] <= t ? lo = m : hi = m; }
  return lo;
}
const isDownbeat = i => ((i - barOffset()) % 4 + 4) % 4 === 0;
function snapTime(t, mode) {
  if (mode === 'off' || !beats.length) return clamp(t, 0, DUR);
  const i = beatIndexAt(t);
  let best = null;
  for (let k = -5; k <= 5; k++) {
    const j = i + k;
    if (j < 0 || j >= beats.length) continue;
    if (mode === 'bar' && !isDownbeat(j)) continue;
    if (best === null || Math.abs(beats[j] - t) < Math.abs(best - t)) best = beats[j];
  }
  return clamp(best === null ? t : best, 0, DUR);
}

// ---------------------------------------------------------------- section ops
function setBoundary(bi, t, mode) {
  if (bi <= 0 || bi >= bounds.length - 1) return;
  bounds[bi] = clamp(snapTime(t, mode), bounds[bi - 1] + 0.1, bounds[bi + 1] - 0.1);
  markDirty();
}
function nextLabel() {
  for (let i = 0; i < 52; i++) {
    const l = (i < 26 ? '' : 'A') + String.fromCharCode(65 + i % 26);
    if (!P.labels.includes(l)) return l;
  }
  return 'X';
}
function splitAt(t) {
  if (!hasSong()) return;
  const ti = snapTime(t, snapMode());
  if (bounds.some(b => Math.abs(b - ti) < 0.05)) return;
  const i = bounds.findIndex(b => b > ti);
  if (i < 1) return;
  bounds.splice(i, 0, ti);
  P.labels.splice(i, 0, nextLabel());
  sel = i - 1; selEdge = i; markDirty(); renderTable();
}
function mergeSel() {
  if (nSec() <= 1 || sel >= nSec() - 1) return;
  bounds.splice(sel + 1, 1); P.labels.splice(sel + 1, 1);
  markDirty(); renderTable();
}
// delete the split that STARTS section i: its time goes to the previous section
function dropBoundary(i) {
  if (i < 1 || i >= nSec()) return;
  bounds.splice(i, 1); P.labels.splice(i, 1);
  sel = Math.min(i - 1, nSec() - 1); selEdge = sel + 1;
  markDirty(); renderTable();
}
function playSection(i) {
  if (!hasSong()) return;
  sel = i; selEdge = i + 1;
  looping = false; $('loop').classList.remove('on');
  stopAt = bounds[i + 1];
  seekTo(bounds[i]); transport.play(); renderTable();
}
function sectionAt(t) {
  for (let i = 0; i < nSec(); i++) if (t >= bounds[i] && t < bounds[i + 1]) return i;
  return Math.max(0, nSec() - 1);
}

// ---------------------------------------------------------------- POIs
const POI_KINDS = ['drop', 'build', 'break', 'fill', 'accent', 'cue'];
function addPoi(t) {
  if (!hasSong()) return;
  const ms = Math.round(snapTime(t, snapMode() === 'off' ? 'off' : 'beat') * 1000);
  if (P.pois.some(p => Math.abs(p.ms - ms) < 30)) return;
  // with a point row soloed the lane shows only that row, so a new point joins it
  const f = stageFocus(), born = { ms, label: '', kind: 'cue' };
  if (f?.kind === 'poi') { if (POI_KINDS.includes(f.id)) born.kind = f.id; else born.label = f.id; }
  P.pois.push(born);
  P.pois.sort((a, b) => a.ms - b.ms);
  selPoi = P.pois.findIndex(p => p.ms === ms);
  markDirty(); renderPoiTable();
}

// ---------------------------------------------------------------- loading
/** Run a project that has no audio: a silent track as long as the song was. */
async function loadSilent(d) {
  const secs = Math.max(1, (d.durationMs || 0) / 1000);
  const ac = transport.ac || new AudioContext();
  const buf = ac.createBuffer(1, Math.max(1, Math.round(ac.sampleRate * secs)), ac.sampleRate);
  transport.load(ac, buf);
  DUR = buf.duration;
  P.silent = true; P.songFile = d.importedFrom?.audio || 'no audio';
  beats = (P.beatsMs || []).map(ms => ms / 1000);
  bounds = (P.boundariesMs || []).map(ms => ms / 1000);
  // a flat line, so the view is honest about there being nothing to hear
  PEAK_N = 2000; peaks = new Float32Array(PEAK_N * 2);
  if (!bounds.length) { bounds = [0, DUR]; P.labels = ['A']; }
  zoomFit();
  toast('no audio for this one — playing silent on the stored beat grid');
}

async function loadSong(path, name) {
  const swapping = !!P.songPath && P.songPath !== path;
  dlgProgress('Loading audio', 'decoding…');
  const buf = await fetch(`/api/audio?path=${encodeURIComponent(path)}`).then(r => {
    if (!r.ok) throw new Error(`could not read ${path}`);
    return r.arrayBuffer();
  });
  const ac = transport.ac || new AudioContext();
  const decoded = await ac.decodeAudioData(buf.slice(0));
  transport.load(ac, decoded);
  DUR = decoded.duration;
  P.songPath = path;
  P.songFile = name || path.split(/[\\/]/).pop();
  P.durationMs = Math.round(DUR * 1000);
  buildPeaks(decoded);
  if (!P.name || P.name === 'Untitled') P.name = P.songFile.replace(/\.[^.]+$/, '');
  if (swapping) {
    // another song: its sections, beats, POIs and channels belong to the old one
    bounds = []; beats = []; P.beatsMs = []; P.boundariesMs = []; P.labels = [];
    P.labelEdits = []; P.pois = []; P.presets = []; P.streams = {};
    channels = null; P.channelsCache = null; $('channels').style.height = '0px';
    nowSec = -1; nowPoi = -1;
  }
  if (!bounds.length) { bounds = [0, DUR]; P.labels = ['A']; }
  zoomFit();
  markDirty();
}
function buildPeaks(decoded) {
  PEAK_N = Math.min(24000, Math.max(4000, Math.round(decoded.duration * 30)));
  peaks = new Float32Array(PEAK_N * 2);
  const ch = decoded.getChannelData(0);
  const step = ch.length / PEAK_N;
  for (let i = 0; i < PEAK_N; i++) {
    let lo = 1, hi = -1;
    const a = Math.floor(i * step), b = Math.min(ch.length, Math.floor((i + 1) * step));
    for (let j = a; j < b; j++) { const v = ch[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
    peaks[i * 2] = lo; peaks[i * 2 + 1] = hi;
  }
}
// every label the user typed is remembered with the time it was typed at,
// so a later re-detect can put it back on whichever section covers that time.
function noteLabelEdit(t, label) {
  P.labelEdits = (P.labelEdits || []).filter(e => Math.abs(e.atMs - t * 1000) > 50);
  if (label) P.labelEdits.push({ atMs: Math.round(t * 1000), label });
}
function applyLabelEdits() {
  const edits = P.labelEdits || [];
  if (!edits.length) return 0;
  let n = 0;
  for (let i = 0; i < nSec(); i++) {
    const s0 = bounds[i] * 1000, s1 = bounds[i + 1] * 1000;
    const hit = edits.filter(e => e.atMs >= s0 && e.atMs < s1)
                     .sort((a, b) => a.atMs - b.atMs)[0];
    if (hit) { P.labels[i] = hit.label; n++; }
  }
  return n;
}
// ---------------------------------------------------------------- tempo from a drum lane
/** Circular concentration of the onsets around a grid of this period: 1 = dead on. */
function gridFit(ms, period) {
  let re = 0, im = 0;
  for (const t of ms) { const a = 2 * Math.PI * ((t % period) / period); re += Math.cos(a); im += Math.sin(a); }
  return Math.hypot(re, im) / (ms.length || 1);
}
function gridPhase(ms, period) {
  let re = 0, im = 0;
  for (const t of ms) { const a = 2 * Math.PI * ((t % period) / period); re += Math.cos(a); im += Math.sin(a); }
  let ph = Math.atan2(im, re) / (2 * Math.PI) * period;
  return ((ph % period) + period) % period;
}
/** The lane the beat is clearest in: kick first, else the busiest percussive lane. */
function beatLane() {
  if (!channels) return null;
  const byId = id => channels.channels.find(c => c.id === id && (c.onsetsMs || []).length > 20);
  return byId('kick') || byId('perc')
    || channels.channels.filter(c => (c.onsetsMs || []).length > 20)
       .sort((a, b) => b.onsetsMs.length - a.onsetsMs.length)[0] || null;
}
/** Measure the real tempo from that lane: {bpm, period, phase, fit, lane}. */
function measureTempo() {
  const lane = beatLane();
  if (!lane) return null;
  const ms = lane.onsetsMs;
  const gaps = [];
  for (let i = 1; i < ms.length; i++) { const g = ms[i] - ms[i - 1]; if (g > 250 && g < 900) gaps.push(g); }
  if (gaps.length < 20) return null;
  gaps.sort((a, b) => a - b);
  const seed = gaps[gaps.length >> 1];
  // refine: the period within ±3% of the median gap that the onsets sit on most tightly
  let best = { fit: -1 };
  for (let d = -300; d <= 300; d++) {
    const period = seed * (1 + d / 10000);
    const fit = gridFit(ms, period);
    if (fit > best.fit) best = { fit, period };
  }
  const phase = gridPhase(ms, best.period);
  return { lane, period: best.period, phase, fit: best.fit, bpm: 60000 / best.period };
}
function tempoDialog() {
  const m = measureTempo();
  if (!m) return toast('no drum lane to measure — analyze the channels first');
  const bpm = Math.round(m.bpm * 100) / 100;
  const same = Math.abs(bpm - (P.estimatedBpm || 0)) < 0.02;
  const round = Math.abs(bpm - Math.round(bpm)) < 0.06 ? Math.round(bpm) : null;
  showDialog('Tempo from the drums', `
    <p>The <b>${esc(streamName(m.lane))}</b> lane has ${m.lane.onsetsMs.length} hits.
    They sit on a grid of <b>${(m.period).toFixed(1)} ms</b> — <b>${bpm.toFixed(2)} BPM</b>,
    first beat at ${Math.round(m.phase)} ms.</p>
    <p class="tiny">Grid fit ${m.fit.toFixed(3)} (1.000 is perfect). The project says
    ${(P.estimatedBpm || 0).toFixed(2)} BPM, fit ${gridFit(m.lane.onsetsMs, 60000 / (P.estimatedBpm || 120)).toFixed(3)}.
    ${same ? 'That already matches.' : 'Re-gridding replaces the beat marks; sections, names and POIs are untouched.'}</p>
    ${round ? `<label><input type="checkbox" id="tempoRound" checked> snap to a round ${round} BPM</label>` : ''}`, [
    { label: 'Cancel', onClick: () => dlg.close() },
    { label: 'Use it', primary: true, onClick: () => {
        const useRound = round && $('tempoRound')?.checked;
        const period = useRound ? 60000 / round : m.period;
        const phase = useRound ? gridPhase(m.lane.onsetsMs, period) : m.phase;
        regridBeats(period, phase);
        dlg.close();
        toast(`${(60000 / period).toFixed(2)} BPM · ${beats.length} beats`);
      } },
  ]);
}
/** Lay the beat marks on a steady grid and tell the rest of the tool about it. */
function regridBeats(periodMs, phaseMs) {
  const out = [];
  for (let t = phaseMs % periodMs; t <= P.durationMs; t += periodMs) out.push(Math.round(t));
  P.beatsMs = out;
  beats = out.map(ms => ms / 1000);
  P.estimatedBpm = Math.round((60000 / periodMs) * 100) / 100;
  markDirty(); updateHeader(); renderWizard();   // the canvas repaints itself each frame
}

function applyStructure(s, { keepSections = false } = {}) {
  P.estimatedBpm = s.estimatedBpm || P.estimatedBpm;
  P.beatsMs = s.beatTimestampsMs || [];
  beats = P.beatsMs.map(ms => ms / 1000);
  if (!keepSections && s.boundariesMs?.length > 1) {
    bounds = s.boundariesMs.map(ms => ms / 1000);
    P.labels = (s.sections || []).map(x => x.label);
    while (P.labels.length < nSec()) P.labels.push(nextLabel());
    applyLabelEdits();
    sel = 0; selEdge = 1;
  }
  markDirty();
}
function setChannels(res, cacheKey) {
  if (!res) { channels = null; return; }
  channels = {
    hopMs: res.hopMs,
    channels: res.channels.map(c => {
      const bin = atob(c.envelope);
      const env = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) env[i] = bin.charCodeAt(i);
      return { ...c, env };
    }),
  };
  if (cacheKey) P.channelsCache = cacheKey;
  sizeChannels(); renderStreams(); applyMute();
}

// ---------------------------------------------------------------- project io
async function refreshState() {
  try { serverState = await api('/api/state'); } catch {}
}
function projectPayload() {
  return {
    ...P,
    boundariesMs: bounds.map(b => Math.round(b * 1000)),
    sections: Array.from({ length: nSec() }, (_, i) => ({
      index: i, label: P.labels[i] ?? String(i),
      startMs: Math.round(bounds[i] * 1000), endMs: Math.round(bounds[i + 1] * 1000),
    })),
  };
}
async function saveProject({ askName = false } = {}) {
  if (!hasSong()) return toast('load a song first');
  if (askName || !P.id) {
    const name = await askProjectName(P.name);
    if (name === null) return;
    P.name = name; P.id = null;              // a new name is a new project file
  }
  const r = await post('/api/project', projectPayload());
  P.id = r.id; dirty = false;
  $('saveNote').textContent = `saved ${new Date().toLocaleTimeString()}`;
  toast(`saved “${P.name}”`);
  refreshState(); renderWizard();
}
/** Ask what to call the project; null when the user backs out. */
function askProjectName(suggested) {
  return new Promise(resolve => {
    const taken = serverState.projects.map(p => p.name);
    showDialog('Name this project', `
      <label>name <input id="projName" value="${esc(suggested || '')}" style="flex:1"></label>
      <p class="tiny" style="margin-top:8px">It is saved as its own file, so each song keeps its own sections.
      ${taken.length ? `Already here: ${esc(taken.join(', '))}.` : ''}</p>`, [
      { label: 'Cancel', onClick: () => { dlg.close(); resolve(null); } },
      { label: 'Save', primary: true, onClick: () => {
          const v = ($('projName').value || '').trim() || suggested || 'project';
          dlg.close(); resolve(v);
        } },
    ]);
    setTimeout(() => { const el = $('projName'); if (el) { el.focus(); el.select(); } }, 30);
  });
}
async function openProject(id) {
  const d = await api(`/api/project/${encodeURIComponent(id)}`);
  P = { ...BLANK(), ...d };
  bounds = (d.boundariesMs || []).map(ms => ms / 1000);
  beats = (d.beatsMs || []).map(ms => ms / 1000);
  P.labels = d.labels?.length ? d.labels : (d.sections || []).map(s => s.label);
  P.labelEdits = d.labelEdits || [];
  P.presets = d.presets || [];
  P.streams = d.streams || {};
  P.muteOff = d.muteOff !== false;
  P.stems = d.stems || [];
  P.notes = d.notes || [];
  P.streamNotes = d.streamNotes || {};
  P.elements = d.elements || [];
  P.silent = false;
  P.plan = d.plan || null;
  P.pois = d.pois || [];
  channels = null; $('channels').style.height = '0px';
  // a project brought in from the repo arrives with its grid and its direction
  // but no audio yet: open it anyway, so the sections can be read, and say so
  if (d.songPath) await loadSong(d.songPath, d.songFile);
  else await loadSilent(d);
  if (d.channels) setChannels(d.channels, d.channelsCache);
  else if (P.stems.length) runStems(P.stems, true);
  dirty = false;
  sel = 0; selEdge = 1;
  if (dlg.open) dlg.close();
  $('saveNote').textContent = `opened “${P.name}”`;
  renderTable(); renderPoiTable(); renderWizard(); updateHeader(); renderBudget();
}

// ---------------------------------------------------------------- dialog
const dlg = $('dlg');
function showDialog(title, bodyHtml, footButtons) {
  dlg.classList.remove('wide');          // only the window that asks for it is wide
  $('dlgTitle').textContent = title;
  $('dlgBody').innerHTML = bodyHtml;
  const foot = $('dlgFoot'); foot.innerHTML = '';
  for (const b of footButtons || []) {
    const el = document.createElement('button');
    el.textContent = b.label;
    if (b.primary) el.className = 'primary';
    if (b.id) el.id = b.id;
    if (b.disabled) el.disabled = true;
    el.onclick = () => b.onClick?.(el);
    foot.appendChild(el);
  }
  if (!dlg.open) dlg.showModal();
}
function dlgProgress(title, text) {
  showDialog(title, `<div class="bar"><i></i></div><div class="log" id="dlgLog">${text || ''}</div>`, []);
}
async function waitForJob(jobId, onLog) {
  for (;;) {
    const j = await api(`/api/job/${jobId}`);
    onLog?.(j.log.join('\n'));
    if (j.status === 'done') return j.result;
    if (j.status === 'error') throw new Error(j.error || 'job failed');
    await new Promise(r => setTimeout(r, 700));
  }
}

// ---- song browser
async function songBrowser() {
  let dir = serverState.startDirs?.[0] || '';
  let picked = null;
  const render = async () => {
    const d = await api(`/api/browse?dir=${encodeURIComponent(dir)}`);
    const rows = [
      ...(d.parent ? [`<div class="item" data-dir="${esc(d.parent)}"><span>⬆</span><span class="nm">..</span></div>`] : []),
      ...d.dirs.map(x => `<div class="item" data-dir="${esc(x.path)}"><span>📁</span><span class="nm">${esc(x.name)}</span></div>`),
      ...d.files.map(x => `<div class="item" data-file="${esc(x.path)}" data-name="${esc(x.name)}">
            <span>🎵</span><span class="nm">${esc(x.name)}</span>
            <span class="sub">${(x.size / 1048576).toFixed(1)} MB</span></div>`),
    ].join('');
    showDialog('Load a song', `<div class="path">${esc(d.dir || 'start folders')}</div><div class="list">${rows || '<div class="item"><span class="nm sub">no audio here</span></div>'}</div>`, [
      { label: 'Cancel', onClick: () => dlg.close() },
      { label: 'Load', primary: true, id: 'loadOk', disabled: true, onClick: () => doLoad() },
    ]);
    $('dlgBody').querySelectorAll('.item').forEach(el => {
      el.onclick = () => {
        if (el.dataset.dir !== undefined) { dir = el.dataset.dir; render(); return; }
        $('dlgBody').querySelectorAll('.item').forEach(x => x.classList.remove('sel'));
        el.classList.add('sel');
        picked = { path: el.dataset.file, name: el.dataset.name };
        $('loadOk').disabled = false;
      };
      el.ondblclick = () => { if (el.dataset.file) { picked = { path: el.dataset.file, name: el.dataset.name }; doLoad(); } };
    });
  };
  const doLoad = async () => {
    if (!picked) return;
    try {
      await loadSong(picked.path, picked.name);
      dlg.close();
      renderTable(); renderPoiTable(); renderWizard(); updateHeader();
      toast('song loaded — step 2: split into sections');
      autoDetectDialog();
    } catch (e) { showDialog('Could not load', `<div class="log">${esc(e.message)}</div>`, [{ label: 'Close', onClick: () => dlg.close() }]); }
  };
  await render();
}

// ---- auto detect
function autoDetectDialog() {
  if (!hasSong()) return toast('load a song first');
  const have = nSec() > 1;
  const named = (P.labelEdits || []).length;

  // Coming back to step 2 with sections already in place: nothing is replaced
  // unless the user picks a replacing action here, and it asks again first.
  if (have) {
    showDialog('Split into sections', `
      <p>This project already has <b>${nSec()} sections</b>${named ? ` and <b>${named}</b> ${named === 1 ? 'name you typed' : 'names you typed'}` : ''}.
      Nothing here is changed unless you choose one of the replacing actions.</p>
      <p class="tiny">Edit the sections in the table and on the waveform: drag a boundary, <b>S</b> to split
      at the playhead, <b>✕</b> on a row to delete that split, <b>⌄</b> to merge with the next one.</p>
      <label style="margin:10px 0">re-detect with <input type="number" id="nSecIn" min="2" max="80" value="${nSec()}"> sections</label>
      <p class="tiny">Re-detecting replaces every boundary. Names you typed yourself are carried over to
      whichever new section covers the same moment in the song.</p>`, [
      { label: 'Re-detect (replaces)', onClick: () => {
          const n = +$('nSecIn').value || nSec();   // read it before the dialog is replaced
          confirmReplace(`Replace the ${nSec()} sections with ${n} freshly detected ones?`, () => runDetect(n));
        } },
      { label: 'Clear to one section', onClick: () => confirmReplace(
          'Delete every boundary and start from a single section?', () => { manualReset(); dlg.close(); }) },
      { label: 'Keep my sections', primary: true, onClick: () => dlg.close() },
    ]);
    return;
  }

  showDialog('Split into sections', `
    <p class="tiny">Automatic analysis finds where the arrangement changes (spectral clustering over the
    beat grid) and snaps every boundary to a downbeat. You can move every boundary afterwards.</p>
    <label style="margin:10px 0">how many sections <input type="number" id="nSecIn" min="2" max="80" value="20"></label>
    <p class="tiny">Or start from a single section and cut it yourself with <b>S</b> at the playhead.</p>`, [
    { label: 'Cancel', onClick: () => dlg.close() },
    { label: 'Manual', onClick: () => { manualReset(); dlg.close(); } },
    { label: 'Auto-detect', primary: true, onClick: () => runDetect(+$('nSecIn').value || 20) },
  ]);
}
function manualReset() {
  bounds = [0, DUR]; P.labels = ['A']; sel = 0; selEdge = 1;
  applyLabelEdits(); markDirty(); renderTable(); renderWizard();
}
function confirmReplace(question, go) {
  showDialog('Are you sure?', `<p>${esc(question)}</p><p class="tiny">This cannot be undone (the saved project only changes when you press Save).</p>`, [
    { label: 'Cancel', onClick: () => autoDetectDialog() },
    { label: 'Yes, replace', primary: true, onClick: () => go() },
  ]);
}
async function runDetect(n) {
  dlgProgress('Analyzing the song', 'starting…');
  try {
    const r = await post('/api/analyze', { path: P.songPath, sections: n });
    const res = r.result || await waitForJob(r.jobId, txt => { const l = $('dlgLog'); if (l) l.textContent = txt; });
    applyStructure(res);
    dlg.close();
    renderTable(); renderWizard(); updateHeader();
    const kept = (P.labelEdits || []).length;
    toast(`${nSec()} sections · ${P.estimatedBpm} BPM${kept ? ` · ${kept} of your names kept` : ''}`);
  } catch (e) {
    showDialog('Analysis failed', `<div class="log">${esc(e.message)}</div>`, [{ label: 'Close', onClick: () => dlg.close() }]);
  }
}

// ---- channels
function channelsDialog() {
  if (!hasSong()) return toast('load a song first');
  showDialog('Analyze the sound channels', `
    <p class="tiny">Each channel gets its own lane under the main waveform, aligned to the same timeline.</p>
    <div class="list">
      <div class="item sel" data-m="bands"><span class="nm"><b>Frequency bands</b><br>
        <span class="sub">kick · bass · perc/snare · hats/tamb · pad/keys · air — harmonic/percussive split, then bands.
        Runs locally in about a minute, nothing to download.</span></span></div>
      <div class="item" data-m="demucs"><span class="nm"><b>Demucs stem separation</b><br>
        <span class="sub">real drums / bass / other / vocals stems, then kick·perc·hats inside the drums.
        Needs the <code>demucs</code> package (~2 GB with PyTorch) and several minutes of CPU.</span></span></div>
    </div>`, [
    { label: 'Cancel', onClick: () => dlg.close() },
    { label: 'Analyze', primary: true, onClick: () => runChannels($('dlgBody').querySelector('.item.sel')?.dataset.m || 'bands') },
  ]);
  $('dlgBody').querySelectorAll('.item').forEach(el => el.onclick = () => {
    $('dlgBody').querySelectorAll('.item').forEach(x => x.classList.remove('sel'));
    el.classList.add('sel');
  });
}
/** Pick one separated stem; the server finds the rest of the set beside it. */
async function stemsDialog() {
  if (!hasSong()) return toast('load a song first');
  let dir = serverState.startDirs?.[0] || '';
  let picked = null;
  const render = async () => {
    const d = await api(`/api/browse?dir=${encodeURIComponent(dir)}`);
    const rows = [
      ...(d.parent ? [`<div class="item" data-dir="${esc(d.parent)}"><span>⬆</span><span class="nm">..</span></div>`] : []),
      ...d.dirs.map(x => `<div class="item" data-dir="${esc(x.path)}"><span>📁</span><span class="nm">${esc(x.name)}</span></div>`),
      ...d.files.map(x => `<div class="item" data-file="${esc(x.path)}"><span>🎚</span><span class="nm">${esc(x.name)}</span>
            <span class="sub">${(x.size / 1048576).toFixed(1)} MB</span></div>`),
    ].join('');
    showDialog('Use separated stems', `
      <p class="tiny">Pick any one of the stems — the others beside it are picked up with it.
      Each stem becomes its own lane, drums split into kick · perc · hats, and the tool measures how far
      the stems run behind the mix before it uses them.</p>
      <div class="path">${esc(d.dir || 'start folders')}</div>
      <div class="list">${rows || '<div class="item"><span class="nm sub">no audio here</span></div>'}</div>`, [
      { label: 'Cancel', onClick: () => dlg.close() },
      { label: 'Next', primary: true, id: 'stemOk', disabled: true, onClick: () => scan() },
    ]);
    $('dlgBody').querySelectorAll('.item').forEach(el => {
      el.onclick = () => {
        if (el.dataset.dir !== undefined) { dir = el.dataset.dir; render(); return; }
        $('dlgBody').querySelectorAll('.item').forEach(x => x.classList.remove('sel'));
        el.classList.add('sel'); picked = el.dataset.file; $('stemOk').disabled = false;
      };
      el.ondblclick = () => { if (el.dataset.file) { picked = el.dataset.file; scan(); } };
    });
  };
  const scan = async () => {
    const r = await api(`/api/stemscan?path=${encodeURIComponent(picked)}`);
    const rows = r.stems.map(st => `<div class="item"><span class="nm">
        <input type="checkbox" class="pick" data-id="${esc(st.id)}" data-path="${esc(st.path)}" checked>
        <b>${esc(st.id)}</b> — ${esc(st.name)}</span></div>`).join('');
    showDialog('Use separated stems', `
      <p class="tiny">${r.stems.length} stem(s) found. Drums are split into kick · perc · hats; every other
      stem becomes one lane.</p><div class="list">${rows}</div>`, [
      { label: 'Back', onClick: () => render() },
      { label: 'Analyze', primary: true, onClick: () => {
          const stems = [...$('dlgBody').querySelectorAll('.pick:checked')]
            .map(el => ({ id: el.dataset.id, path: el.dataset.path }));
          if (stems.length) runStems(stems);
        } },
    ]);
  };
  await render();
}

async function runStems(stems, quiet = false) {
  if (!quiet) dlgProgress('Analyzing stems', 'starting…');
  try {
    const r = await post('/api/stems', { path: P.songPath, stems });
    const res = r.result || await waitForJob(r.jobId, txt => { const l = $('dlgLog'); if (l) l.textContent = txt; });
    setChannels(res, r.cacheKey);
    P.stems = stems.map(st => ({ ...st }));
    stemReport = res.stems || [];
    if (!quiet) { markDirty(); dlg.close(); }   // re-loading a project's own stems changes nothing
    renderWizard(); renderStreams();
    if (!quiet) toast(`${channels.channels.length} lanes from ${stems.length} stems`);
  } catch (e) {
    if (quiet) return;
    showDialog('Stem analysis failed', `<div class="log">${esc(e.message)}</div>`, [{ label: 'Close', onClick: () => dlg.close() }]);
  }
}
let stemReport = [];

async function runChannels(method) {
  dlgProgress('Analyzing channels', 'starting…');
  try {
    const r = await post('/api/channels', { path: P.songPath, method });
    const res = r.result || await waitForJob(r.jobId, txt => { const l = $('dlgLog'); if (l) l.textContent = txt; });
    setChannels(res, r.cacheKey);
    markDirty(); dlg.close(); renderWizard();
    toast(`${channels.channels.length} channels`);
  } catch (e) {
    showDialog('Channel analysis failed', `<div class="log">${esc(e.message)}</div>`, [{ label: 'Close', onClick: () => dlg.close() }]);
  }
}

// ---- open / new
async function openDialog() {
  await refreshState();
  const rows = serverState.projects.map(p => `<div class="item" data-id="${esc(p.id)}">
      <span class="nm"><b>${esc(p.name)}</b><br><span class="sub">${esc(p.songFile || '')} · ${p.sections} sections · ${p.pois} POIs${p.hasChannels ? ' · channels' : ''}</span></span>
      <span class="sub">${esc((p.updatedAt || '').replace('T', ' '))}</span></div>`).join('');
  showDialog('Open a project', `<div class="list">${rows || '<div class="item"><span class="nm sub">nothing saved yet</span></div>'}</div>
    <p class="tiny" style="margin-top:10px">Every project keeps its own song, sections, names, POIs, channel settings and presets.</p>`, [
    { label: 'Close', onClick: () => dlg.close() },
    { label: '＋ New project', primary: true, onClick: () => { dlg.close(); blankProject(); songBrowser(); } },
  ]);
  $('dlgBody').querySelectorAll('.item[data-id]').forEach(el => el.onclick = async () => {
    dlgProgress('Opening', el.dataset.id);
    try { await openProject(el.dataset.id); dlg.close(); toast(`opened “${P.name}”`); }
    catch (e) { showDialog('Could not open', `<div class="log">${esc(e.message)}</div>`, [{ label: 'Close', onClick: () => dlg.close() }]); }
  });
}
function blankProject() {
  P = BLANK(); beats = []; bounds = []; peaks = null; channels = null; DUR = 0;
  nowSec = -1; nowPoi = -1;
  transport.pause(); transport.buf = null;
  $('channels').style.height = '0px';
  presetCache.clear();
  if (previewOn) renderPresetTable();
  dirty = false; $('saveNote').textContent = '';
  renderTable(); renderPoiTable(); renderStreams(); renderWizard(); updateHeader();
}
/** Run `go` once the unsaved work is dealt with (the pane blocks window.confirm, so we ask ourselves). */
function guardUnsaved(what, go) {
  if (!dirty || !hasSong()) return go();
  showDialog('Unsaved changes', `<p>“${esc(P.name)}” has changes that are not saved. ${esc(what)}</p>`, [
    { label: 'Cancel', onClick: () => dlg.close() },
    { label: 'Discard them', onClick: () => { dirty = false; dlg.close(); go(); } },
    { label: 'Save first', primary: true, onClick: async () => {
        try { await saveProject(); dlg.close(); go(); }
        catch (e) { toast(e.message); }
      } },
  ]);
}
function newProject() {
  guardUnsaved('Save it before starting a new project?', () => { blankProject(); songBrowser(); });
}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------------------------------------------------------------- wizard
function wizardSteps() {
  return [
    {
      n: 1, title: 'Load a song', done: hasSong(), locked: false,
      desc: hasSong() ? P.songFile : 'pick an audio file from disk',
      run: songBrowser,
    },
    {
      n: 2, title: 'Split into sections', done: hasSong() && nSec() > 1, locked: !hasSong(),
      desc: !hasSong() ? 'load a song first' : nSec() > 1 ? `${nSec()} sections · ${P.estimatedBpm} BPM` : 'automatic or manual',
      run: autoDetectDialog,
    },
    {
      n: 3, title: 'Analyze the sound channels', done: !!channels, locked: !hasSong(),
      desc: !hasSong() ? 'load a song first'
        : channels ? `${channels.channels.length} lanes (${channels.channels.map(c => c.label).join(', ')})`
        : 'kick, percussion, pad, hats… each on its own lane',
      run: channelsDialog,
    },
    {
      n: 4, title: 'Points of interest', done: P.pois.length > 0, locked: !hasSong(),
      desc: !hasSong() ? 'load a song first' : P.pois.length ? `${P.pois.length} marked` : 'drops, builds, accents — anywhere, not only at section edges',
      run: () => {
        showTab('pois'); setEditing(true);
        toast(P.pois.some(p => p.label) ? 'POI mode on — or press “find more like mine”' : 'POI mode on — click the waveform, or press P');
      },
    },
    {
      n: 5, title: 'Rings preview', locked: !hasSong(),
      done: P.presets.filter(Boolean).length > 0,
      desc: !hasSong() ? 'load a song first'
        : P.presets.filter(Boolean).length ? `${P.presets.filter(Boolean).length} presets on the sections — press Play to watch`
        : 'one preset per section, played on the rings while the song runs',
      run: () => { setDirecting(false); togglePreview(true); },
    },
    {
      n: 6, title: 'Direction', locked: !hasSong() || nSec() < 2,
      // every section carries a direction: the points and streams are optional extras
      done: nSec() > 1 && P.notes.filter(Boolean).length >= nSec(),
      desc: !hasSong() ? 'load a song first' : nSec() < 2 ? 'split the song first'
        : countDirections() ? `${countDirections()} of ${directionSlots()} written`
          + ` · ${P.notes.filter(Boolean).length} of ${nSec()} sections`
          + (planOf() ? ` · plan: ${(planOf().cues || []).length} cues` : '')
        : 'write what each section, point and stream should do on the rings',
      run: () => setDirecting(true),
    },
  ];
}
/** The step you are standing in right now, if any. */
function stepYouAreIn() {
  if (directing) return 6;
  return atStep;
}
function renderWizard() {
  const steps = wizardSteps();
  const here = stepYouAreIn();
  const firstOpen = steps.find(s => s.n === here) || steps.find(s => !s.done && !s.locked);
  $('wizPop').innerHTML = steps.map(s => `
    <div class="step ${s.done ? 'done' : ''} ${s.locked ? 'locked' : ''} ${s === firstOpen ? 'active' : ''}" data-n="${s.n}">
      <div class="num">${s.done ? '✓' : s.n}</div>
      <div><div class="t">${esc(s.title)}</div><div class="d">${esc(s.desc)}</div></div>
    </div>`).join('');
  $('wizPop').querySelectorAll('.step').forEach(el => el.onclick = () => {
    const s = steps.find(x => x.n === +el.dataset.n);
    if (!s || s.locked || !s.run) return;
    $('wizPop').hidden = true;
    // the direction sheet takes over the tables, so leaving step 6 puts them
    // back - but the preview is not a step you are trapped in: it stays up
    atStep = s.n;
    if (s.n !== 6 && directing) setDirecting(false);
    renderWizard();          // leaving a step has to show on the button at once
    s.run();
  });
  const pending = steps.find(s => !s.done && !s.locked);
  const at = here ?? pending?.n;
  $('wizBtn').innerHTML = at
    ? `<span>Wizard</span> <span class="nb">step ${at} ▾</span>`
    : '<span class="nb">Wizard ▾</span>';
  $('wizBtn').classList.toggle('instep', here != null);
}
function updateHeader() {
  $('projname').textContent = P.name || 'untitled';
  $('projname').title = P.name ? `project “${P.name}”` : 'this project has no name yet';
  $('songinfo').textContent = hasSong()
    ? `${P.songFile} · ${P.estimatedBpm} BPM · ${beats.length} beats · ${fmtShort(DUR)}`
    : 'no song loaded';
  $('duration').textContent = fmtShort(DUR);
}

// ---------------------------------------------------------------- drawing
function fit(c) {
  const dpr = devicePixelRatio || 1, r = c.getBoundingClientRect();
  if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) {
    c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
  }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, r.width, r.height);
  return { ctx, w: r.width, h: r.height };
}
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

function drawWave(ctx, w, h, t0, t1, color, y0 = 0, hh = h) {
  if (!peaks) return;
  ctx.fillStyle = color;
  const mid = y0 + hh / 2, amp = hh / 2 * 0.95;
  const n = (t1 - t0) / DUR * PEAK_N;
  const i0 = t0 / DUR * PEAK_N;
  if (w / n >= 1) {
    const px = w / n;
    for (let k = 0; k < Math.ceil(n); k++) {
      const i = Math.floor(i0) + k;
      if (i < 0 || i >= PEAK_N) continue;
      ctx.fillRect((i - i0) * px, mid - peaks[i * 2 + 1] * amp, Math.max(1, px),
        Math.max(1, (peaks[i * 2 + 1] - peaks[i * 2]) * amp));
    }
  } else {
    for (let x = 0; x < w; x++) {
      const a = Math.floor(i0 + x / w * n), b = Math.floor(i0 + (x + 1) / w * n);
      let lo = 1, hi = -1;
      for (let i = a; i <= b; i++) { if (i < 0 || i >= PEAK_N) continue; if (peaks[i*2] < lo) lo = peaks[i*2]; if (peaks[i*2+1] > hi) hi = peaks[i*2+1]; }
      if (hi < lo) continue;
      ctx.fillRect(x, mid - hi * amp, 1, Math.max(1, (hi - lo) * amp));
    }
  }
}
function drawGrid(ctx, w, h, t0, t1, labels) {
  if (!beats.length) return;
  const X = t => (t - t0) / (t1 - t0) * w;
  const i0 = beatIndexAt(t0), i1 = Math.min(beats.length - 1, beatIndexAt(t1) + 1);
  const dense = (i1 - i0) > w / 4;
  for (let i = i0; i <= i1; i++) {
    const x = X(beats[i]), down = isDownbeat(i);
    if (x < -2 || x > w + 2) continue;
    if (!down && dense) continue;
    ctx.fillStyle = down ? cssVar('--barline') : cssVar('--grid');
    ctx.fillRect(x, down ? 0 : h * 0.12, down ? 1.5 : 1, down ? h : h * 0.76);
    if (down && labels && (t1 - t0) <= 34 * barSec()) {
      ctx.fillStyle = cssVar('--barlabel'); ctx.font = '10px Rubik, ui-monospace, monospace';
      ctx.fillText(String(Math.floor((i - barOffset()) / 4) + 1), x + 3, 11);
    }
  }
}
function drawPlayhead(ctx, w, h, t0, t1) {
  const x = (transport.currentTime - t0) / (t1 - t0) * w;
  if (x < 0 || x > w) return;
  ctx.fillStyle = cssVar('--head'); ctx.fillRect(x - 1, 0, 2, h);
}

function drawView() {
  const { ctx, w, h } = fit($('view'));
  if (!hasSong()) { ctx.fillStyle = cssVar('--muted'); ctx.font = '14px Rubik, system-ui'; ctx.fillText('No song loaded — open the Wizard and start with step 1.', 16, h / 2); return; }
  const t0 = viewStart, t1 = viewStart + zoomSec, X = t => (t - t0) / (t1 - t0) * w;
  for (let i = 0; i < nSec(); i++) {
    const a = X(bounds[i]), b = X(bounds[i + 1]);
    if (b < 0 || a > w) continue;
    ctx.fillStyle = hue(i); ctx.globalAlpha = i === sel ? 0.17 : 0.08;
    ctx.fillRect(a, 0, b - a, h); ctx.globalAlpha = 1;
  }
  drawGrid(ctx, w, h, t0, t1, true);
  drawWave(ctx, w, h, t0, t1, cssVar('--wave2'));
  for (const p of P.pois) {
    const x = X(p.ms / 1000);
    if (x < -6 || x > w + 6) continue;
    ctx.fillStyle = '#17a66b'; ctx.fillRect(x - 1, 0, 2, h);
    ctx.beginPath(); ctx.moveTo(x - 5, 0); ctx.lineTo(x + 5, 0); ctx.lineTo(x, 8); ctx.fill();
  }
  for (let i = 0; i < bounds.length; i++) {
    const x = X(bounds[i]);
    if (x < -10 || x > w + 10) continue;
    const s = i === selEdge;
    ctx.fillStyle = s ? cssVar('--boundsel') : cssVar('--bound');
    ctx.fillRect(x - (s ? 1.5 : 1), 0, s ? 3 : 2, h);
    if (i < nSec()) {
      ctx.fillStyle = hue(i); ctx.font = '600 12px Rubik, system-ui';
      ctx.fillText(P.labels[i] ?? String(i), x + 6, h - 8);
    }
  }
  drawPlayhead(ctx, w, h, t0, t1);
}

function drawChannels() {
  const c = $('channels');
  if (!channels || !shownChannels().length) { if (c.height) fit(c); return; }
  const { ctx, w, h } = fit(c);
  const t0 = viewStart, t1 = viewStart + zoomSec, X = t => (t - t0) / (t1 - t0) * w;
  const shown = shownChannels();
  if (!shown.length) return;
  const rowH = (h - 6) / shown.length;
  const hop = channels.hopMs / 1000;
  shown.forEach((ch, r) => {
    const y0 = 3 + r * rowH;
    ctx.fillStyle = r % 2 ? cssVar('--panel2') : cssVar('--panel');
    ctx.fillRect(0, y0, w, rowH - 1);
    ctx.fillStyle = ch.color;
    const n = ch.env.length;
    for (let x = 0; x < w; x++) {
      const ta = t0 + x / w * (t1 - t0), tb = t0 + (x + 1) / w * (t1 - t0);
      let a = Math.floor(ta / hop), b = Math.max(a + 1, Math.ceil(tb / hop));
      let m = 0;
      for (let i = a; i < b; i++) { if (i >= 0 && i < n && ch.env[i] > m) m = ch.env[i]; }
      const vh = (m / 255) * (rowH - 6);
      if (vh > 0.3) ctx.fillRect(x, y0 + rowH - 3 - vh, 1, vh);
    }
    for (const ms of ch.onsetsMs || []) {
      const x = X(ms / 1000);
      if (x < 0 || x > w) continue;
      ctx.globalAlpha = 0.55; ctx.fillRect(x - 0.5, y0 + 1, 1, 4); ctx.globalAlpha = 1;
    }
    ctx.fillStyle = cssVar('--muted'); ctx.font = '10px Rubik, system-ui';
    ctx.fillText(streamName(ch), 5, y0 + 11);
  });
  drawGrid(ctx, w, h, t0, t1, false);
  for (let i = 0; i < bounds.length; i++) {
    const x = X(bounds[i]);
    if (x < 0 || x > w) continue;
    ctx.globalAlpha = 0.5; ctx.fillStyle = cssVar('--bound'); ctx.fillRect(x - 0.5, 0, 1, h); ctx.globalAlpha = 1;
  }
  drawPlayhead(ctx, w, h, t0, t1);
}

function drawLane() {
  const { ctx, w, h } = fit($('lane'));
  if (!hasSong()) return;
  const t0 = viewStart, t1 = viewStart + zoomSec, X = t => (t - t0) / (t1 - t0) * w;
  for (let i = 0; i < nSec(); i++) {
    const a = Math.max(-2, X(bounds[i])), b = Math.min(w + 2, X(bounds[i + 1]));
    if (b < 0 || a > w) continue;
    ctx.fillStyle = hue(i); ctx.globalAlpha = i === sel ? 1 : 0.55;
    ctx.fillRect(a + 1, 5, Math.max(1, b - a - 2), h - 10); ctx.globalAlpha = 1;
    if (b - a > 26) {
      ctx.fillStyle = '#fff'; ctx.font = '600 12px Rubik, system-ui';
      ctx.fillText(P.labels[i] ?? String(i), a + 7, h / 2 + 4);
    }
  }
  for (let i = 0; i < bounds.length; i++) {
    const x = X(bounds[i]);
    if (x < -8 || x > w + 8) continue;
    ctx.fillStyle = i === selEdge ? cssVar('--boundsel') : cssVar('--panel');
    ctx.fillRect(x - 1.5, 2, 3, h - 4);
  }
  drawPlayhead(ctx, w, h, t0, t1);
}

function drawPoiLane() {
  const { ctx, w, h } = fit($('poiLane'));
  if (!hasSong()) return;
  const t0 = viewStart, t1 = viewStart + zoomSec, X = t => (t - t0) / (t1 - t0) * w;
  const keep = focusKeep(), f = keep ? stageFocus() : null;
  ctx.font = '10px Rubik, system-ui';
  ctx.fillStyle = f ? cssVar('--accent') : cssVar('--muted');
  ctx.fillText(f ? 'POI \u00b7 ' + f.label : 'POI', 5, 12);
  // the soloed row's own moments, where it has no points of its own to show
  const ticks = focusTicks();
  if (ticks) {
    ctx.globalAlpha = 0.5; ctx.fillStyle = cssVar('--accent');
    for (const ms of ticks) {
      const x = X(ms / 1000);
      if (x >= 0 && x <= w) ctx.fillRect(x - 0.5, 5, 1, h - 9);
    }
    ctx.globalAlpha = 1;
  }
  P.pois.forEach((p, i) => {
    if (keep && !keep(p)) return;            // not this row's point: out of the way
    const x = X(p.ms / 1000);
    if (x < -40 || x > w + 40) return;
    ctx.fillStyle = i === selPoi ? cssVar('--head') : '#17a66b';
    ctx.beginPath(); ctx.moveTo(x, 4); ctx.lineTo(x + 5, 10); ctx.lineTo(x, 16); ctx.lineTo(x - 5, 10); ctx.closePath(); ctx.fill();
    ctx.fillRect(x - 0.5, 10, 1, h - 10);
    const txt = p.label || p.kind;
    if (txt) { ctx.font = '10px Rubik, system-ui'; ctx.fillText(txt, x + 7, h - 6); }
  });
  drawPlayhead(ctx, w, h, t0, t1);
}

/* Two ways to use the wave, and the button says which is on.
   EDIT: the song is being built - boundaries and points can be dragged, and a
   click on the wave drops a point.
   PLAY: the song is being watched - a click only says where play should start.
   Nothing is editable by accident, which is why PLAY is where it opens. */
const MODEKEY = 'splitter:editMode';
let editing = localStorage.getItem(MODEKEY) === '1';
function setEditing(on) {
  editing = !!on;
  localStorage.setItem(MODEKEY, editing ? '1' : '0');
  const b = $('modeBtn');
  b.textContent = editing ? 'EDIT MODE' : 'PLAY MODE';
  b.className = editing ? 'edit' : 'play';
  $('view').style.cursor = editing ? 'crosshair' : 'pointer';
}

// ---------------------------------------------------------------- tables
const FIELDS = ['INPUT', 'SELECT', 'BUTTON', 'TEXTAREA', 'OPTION'];
function renderTable() {
  const tb = $('tbody'); tb.innerHTML = '';
  for (let i = 0; i < nSec(); i++) {
    const s = bounds[i], e = bounds[i + 1];
    const tr = document.createElement('tr');
    tr.dataset.i = i;
    if (i === sel) tr.className = 'sel';
    tr.innerHTML = `
      <td class="ix"><span class="chip" style="background:${hue(i)}"></span>${i}${msButtons('sec:' + i)}</td>
      <td><input class="lbl" value="${esc(P.labels[i] ?? '')}"></td>
      <td><input class="t s" value="${fmt(s)}" ${i === 0 ? 'disabled' : ''}></td>
      <td><input class="t e" value="${fmt(e)}" ${i === nSec() - 1 ? 'disabled' : ''}></td>
      <td>${(e - s).toFixed(1)}s</td>
      <td>${((e - s) / barSec()).toFixed(1)}</td>
      <td class="act"><button class="pl" title="play this section">▶</button></td>
      <td class="act"><button class="rm" title="delete this split — the time goes to the section above" ${i === 0 ? 'disabled' : ''}>✕</button></td>
      <td class="act"><button class="mg" title="merge with the next section">⌄</button></td>`;
    wireMS(tr);
    // a click inside a field must reach it: re-rendering here would take the focus away
    tr.onmousedown = ev => { if (!FIELDS.includes(ev.target.tagName)) { sel = i; selEdge = i + 1; renderTable(); } };
    tr.ondblclick = ev => { if (ev.target.tagName !== 'INPUT') seekTo(bounds[i]); };
    tr.querySelector('.lbl').onchange = ev => {
      P.labels[i] = ev.target.value; noteLabelEdit(bounds[i], ev.target.value);
      markDirty(); renderTable();
    };
    const sIn = tr.querySelector('.s'), eIn = tr.querySelector('.e');
    if (!sIn.disabled) sIn.onchange = ev => { const v = parseTime(ev.target.value); if (isFinite(v)) setBoundary(i, v, 'off'); renderTable(); };
    if (!eIn.disabled) eIn.onchange = ev => { const v = parseTime(ev.target.value); if (isFinite(v)) setBoundary(i + 1, v, 'off'); renderTable(); };
    tr.querySelector('.pl').onclick = () => playSection(i);
    if (directing) directRow(tr, [0, 1, 6, 7], 1, P.notes[i], v => { P.notes[i] = v; markDirty(); }, 'sec', i);
    tr.querySelector('.mg').onclick = () => { sel = i; mergeSel(); };
    const rm = tr.querySelector('.rm');
    if (!rm.disabled) rm.onclick = () => dropBoundary(i);
    tb.appendChild(tr);
  }
  directHead('secHead', directing ? ['', 'label', 'on', 'prompt', '', '']
    : ['', 'label', 'start', 'end', 'len', 'bars', '', '', ''], directing ? 'sec' : null, 'tbody');
  if (typeof nowSec === 'number') paintNow(tb, nowSec, 'sections');
  renderWizard();
}
function renderPoiTable() {
  const tb = $('poiBody'); tb.innerHTML = '';
  const keep = focusKeep();
  P.pois.forEach((p, i) => {
    if (keep && !keep(p)) return;            // the table follows the lane
    const tr = document.createElement('tr');
    tr.dataset.i = i;
    if (i === selPoi) tr.className = 'sel';
    tr.innerHTML = `
      <td class="ix">${i}${msButtons('poi:' + String(p.label || p.kind || ''))}</td>
      <td><input class="lbl" value="${esc(p.label)}" placeholder="name"></td>
      <td><select class="kind">${POI_KINDS.map(k => `<option ${k === p.kind ? 'selected' : ''}>${k}</option>`).join('')}</select></td>
      <td><input class="t" value="${fmt(p.ms / 1000)}"></td>
      <td class="act"><button class="pl" title="play from this point">▶</button></td>
      <td class="act"><button class="rm" title="delete">✕</button></td>`;
    wireMS(tr);     // the points of one name are one row in the staging table
    tr.onmousedown = ev => { if (!FIELDS.includes(ev.target.tagName)) { selPoi = i; renderPoiTable(); } };
    tr.ondblclick = ev => { if (ev.target.tagName === 'TD') seekTo(p.ms / 1000); };
    tr.querySelector('.lbl').onchange = ev => { p.label = ev.target.value; markDirty(); };
    tr.querySelector('.kind').onchange = ev => { p.kind = ev.target.value; markDirty(); };
    tr.querySelector('.t').onchange = ev => {
      const v = parseTime(ev.target.value);
      if (isFinite(v)) { p.ms = Math.round(clamp(v, 0, DUR) * 1000); P.pois.sort((a, b) => a.ms - b.ms); markDirty(); renderPoiTable(); }
    };
    tr.querySelector('.pl').onclick = () => {
      selPoi = i; stopAt = Math.min(DUR, p.ms / 1000 + 6);
      seekTo(Math.max(0, p.ms / 1000 - 0.4)); transport.play();
    };
    tr.querySelector('.rm').onclick = () => { P.pois.splice(i, 1); selPoi = -1; markDirty(); renderPoiTable(); };
    if (directing) directRow(tr, [0, 1, 4, 5], 1, p.note, v => { p.note = v; markDirty(); }, 'poi', p.ms);
    tb.appendChild(tr);
  });
  directHead('poiHead', directing ? ['', 'label', 'on', 'prompt', '', '']
    : ['', 'label', 'kind', 'time', '', ''], directing ? 'poi' : null, 'poiBody');
  if (typeof nowPoi === 'number') paintNow(tb, nowPoi, 'pois');
  // say plainly that points are hidden, so nobody reads a filter as a deletion
  const note = $('poiFocus');
  if (note) {
    const f = keep ? stageFocus() : null;
    note.hidden = !f;
    if (f) {
      const shown = P.pois.filter(keep).length;
      const ticks = f.owns ? null : (focusTicks() || []);
      note.innerHTML = (f.owns
        ? `showing only <b>${esc(f.label)}</b> \u2014 ${shown} of ${P.pois.length} points`
        : ticks.length
          ? `<b>${esc(f.label)}</b> keeps its own moments \u2014 the pale ticks in the lane \u2014 and the ${P.pois.length} points are out of the way`
          : `<b>${esc(f.label)}</b> has no moments of its own, so the lane stays empty while it holds it`)
        + ' <button id="poiFocusOff">show all</button>';
      note.querySelector('#poiFocusOff').onclick = () => {
        setStageSolo(null); renderStaging(); renderPoiTable();
      };
    }
  }
  renderWizard();
}
let shownTab = 'sections';
function showTab(which) {
  shownTab = which;
  const tabs = { sections: ['panelSections', 'tabSections'], pois: ['panelPois', 'tabPois'],
                 streams: ['panelStreams', 'tabStreams'], elements: ['panelElements', 'tabElements'],
                 staging: ['panelStaging', 'tabStaging'] };
  for (const [name, [panel, btn]] of Object.entries(tabs)) {
    $(panel).hidden = name !== which;
    $(btn).classList.toggle('on', name === which);
  }
  if (which === 'streams') renderStreams();
  if (which === 'elements') renderElements();
  if (which === 'staging') renderStaging();
}


// ---------------------------------------------------------------- staging
/* Who is in front, section by section.

   Every effect in the direction plays all the way through once it has material,
   which means the moment a new one arrives it has to fight everything already
   running, and the thing you most want to hear is the thing you can least see.
   This table fixes that by giving each effect a LEVEL per section, and one rule:
   an effect's first section is its debut. For the first few loops of that debut
   it plays at full and everyone else steps back; then it settles to its ordinary
   level and joins the others. After that nothing is special about it.

   The levels are a number 0-100 per section per effect. The renderer multiplies
   the effect's `amount` by it, so a level is a real mix level, not a switch. */

const STAGE_DEF = { settleLoops: 3, spotlight: 100, settled: 72, duck: 0.55 };

/* Mute and solo are a way of listening, not an edit of the direction, so they
   are kept per project outside the file - the same place the stream switches
   live. Nothing you do with M or S changes a single level in the table. */
const MUTEKEY = 'splitter:stageMute:', SOLOKEY = 'splitter:stageSolo:';
function stageMuted() {
  try { return new Set(JSON.parse(localStorage.getItem(MUTEKEY + P.id) || '[]')); }
  catch { return new Set(); }
}
const stageSolo = () => localStorage.getItem(SOLOKEY + P.id) || null;
function setStageMuted(set) { localStorage.setItem(MUTEKEY + P.id, JSON.stringify([...set])); }
function setStageSolo(k) {
  if (k) localStorage.setItem(SOLOKEY + P.id, k); else localStorage.removeItem(SOLOKEY + P.id);
}
const stageOf = () => (planOf()?.staging) || null;

/* M and S belong to the row, not to the staging table, so each tab carries the
   same pair for its own rows. There is one store behind them: pressing S on an
   element in the Elements tab is the same press as in Staging, and every tab
   that shows the row redraws together. */
function msButtons(key) {
  const muted = stageMuted().has(key), soloed = stageSolo() === key;
  return `<span class="ms">` +
    `<button class="mb${muted ? ' on' : ''}" data-m="${esc(key)}" title="mute this row">M</button>` +
    `<button class="sb${soloed ? ' on' : ''}" data-s="${esc(key)}" title="solo: everything else off">S</button></span>`;
}
function wireMS(root) {
  root.querySelectorAll('button[data-m]').forEach(b => b.onclick = ev => {
    ev.stopPropagation();
    const set = stageMuted(), k = b.dataset.m;
    set.has(k) ? set.delete(k) : set.add(k);
    setStageMuted(set); refreshMS();
  });
  root.querySelectorAll('button[data-s]').forEach(b => b.onclick = ev => {
    ev.stopPropagation();
    setStageSolo(stageSolo() === b.dataset.s ? null : b.dataset.s);   // again lets go
    refreshMS();
  });
}
function refreshMS() {
  renderStaging(); renderTable(); renderPoiTable(); renderStreams(); renderElements();
}

/* Soloing a row is also a way of looking. The marker lane clears down to the one
   row you pressed S on, so the points you are about to edit stand on their own
   instead of inside seventy others. A stream or an element owns no points - its
   moments are read from the audio - so those are drawn as pale ticks you can see
   but not move, and the points step out of the way behind them. */
function stageFocus() {
  const k = stageSolo(); if (!k) return null;
  const c = k.indexOf(':');
  const kind = k.slice(0, c), id = k.slice(c + 1);
  for (const g of stageRows()) for (const r of g.rows)
    if (r.kind === kind && r.id === id) return { kind, id, label: r.label, owns: kind === 'poi' || kind === 'sec' };
  return { kind, id, label: id, owns: kind === 'poi' || kind === 'sec' };
}
/** Which points belong to the soloed row - null when nothing is soloed. */
function focusKeep() {
  const f = stageFocus(); if (!f) return null;
  if (f.kind === 'poi') return p => String(p.label || p.kind || '') === f.id;
  if (f.kind === 'sec') {
    const b = P.boundariesMs || bounds?.map(x => x * 1000) || [], i = +f.id;
    return p => p.ms >= b[i] && p.ms < b[i + 1];
  }
  return () => false;
}
/** A stream's or an element's own moments, so the lane is not simply empty. */
function focusTicks() {
  const f = stageFocus();
  if (!f || f.owns) return null;
  const out = [];
  if (f.kind === 'stream') {
    const ch = channels?.channels.find(c => c.id === f.id);
    for (const ms of ch?.onsetsMs || []) out.push(ms);
    return out;
  }
  const spec = planOf()?.elements?.[f.id];
  const list = spec && (spec.notes || spec.times || spec.hits || spec.segs || spec.events);
  if (Array.isArray(list)) for (const e of list) out.push(Array.isArray(e) ? e[0] : e);
  // the bloom and the sweep listen to nothing: they turn on the bar grid, from
  // the top of the song, so that grid is where their moments are
  const cyc = (spec?.barSec || 0) * (spec?.bars || 0);
  if (!out.length && cyc > 0 && DUR) for (let t = 0; t <= DUR; t += cyc) out.push(t * 1000);
  return out;
}

/** Which sections an effect has anything to say in. */
function stageActive(kind, id) {
  const n = nSec(), out = new Array(n).fill(false);
  const b = P.boundariesMs || bounds?.map(x => x * 1000) || [];
  const mark = ms => { for (let i = 0; i < n; i++) if (ms >= b[i] && ms < b[i + 1]) { out[i] = true; return; } };
  if (kind === 'sec') {                        // a section only plays in itself
    const i = +id;
    if (i >= 0 && i < n) out[i] = true;
    return out;
  }
  if (kind === 'poi') {
    for (const x of P.pois || []) if (String(x.label || x.kind || '') === id) mark(x.ms);
    return out;
  }
  const plan = planOf(); if (!plan) return out;
  if (kind === 'stream') {
    // the channel analysis is loaded lazily, and a missing one must not read as
    // "this stream is silent everywhere" - that quietly zeroes the whole row
    const ch = channels?.channels.find(c => c.id === id);
    if (!ch) return out.fill(true);
    for (const ms of ch.onsetsMs || []) mark(ms);
    return out;
  }
  const spec = plan.elements?.[id]; if (!spec) return out;
  // an effect that needs two voices is only alive where BOTH are: the halo is the
  // distance between the melody and the bass, and a distance needs two things
  if (spec.bass && spec.notes) {
    const other = new Array(n).fill(false), keep = mark;
    for (const sg of spec.bass) for (let i = 0; i < n; i++)
      if (sg[0] < b[i + 1] && sg[1] >= b[i]) other[i] = true;
    for (const e of spec.notes) keep(e[0]);
    for (let i = 0; i < n; i++) out[i] = out[i] && other[i];
    return out;
  }
  const list = spec.notes || spec.times || spec.hits || spec.segs || spec.events;
  if (Array.isArray(list) && list.length) {
    for (const e of list) mark(Array.isArray(e) ? e[0] : e);
    return out;
  }
  return out.fill(true);                     // no event list: it plays throughout
}

/** How much an effect has to say in one section - used to pick who gets the floor. */
function stageWeight(kind, id, i) {
  const b = P.boundariesMs || [];
  const inSec = ms => ms >= b[i] && ms < b[i + 1];
  if (kind === 'poi') return (P.pois || []).filter(x => String(x.label || x.kind || '') === id && inSec(x.ms)).length;
  if (kind === 'stream') {
    const ch = channels?.channels.find(c => c.id === id);
    return (ch?.onsetsMs || []).filter(inSec).length;
  }
  const spec = planOf()?.elements?.[id];
  const list = spec && (spec.times || spec.hits || spec.segs || spec.events || spec.notes);
  return Array.isArray(list) ? list.filter(e => inSec(Array.isArray(e) ? e[0] : e)).length : 0;
}

/** Every row of the table, in its three groups. */
function stageRows() {
  const plan = planOf();
  const poiNames = [];
  for (const x of P.pois || []) {
    const k = String(x.label || x.kind || '');
    if (!poiNames.includes(k)) poiNames.push(k);
  }
  return [
    // The section's own preset is a channel like any other: it is the bed the
    // rest play over, and when it sits at full there is no room above it. Its
    // row only means anything in its own column, so the others are left dark.
    { group: 'sections (the preset underneath)',
      rows: P.labels.map((L, i) => ({ kind: 'sec', id: String(i), label: `${i} · ${L}`, only: i })) },
    { group: 'points of interest',
      rows: poiNames.map(k => ({ kind: 'poi', id: k,
        label: k + ' ×' + (P.pois || []).filter(x => String(x.label || x.kind || '') === k).length })) },
    { group: 'streams',
      rows: Object.keys(plan?.streams || {}).map(id => ({ kind: 'stream', id,
        label: (channels?.channels.find(c => c.id === id)?.label) || id })) },
    { group: 'elements',
      rows: Object.keys(plan?.elements || {}).map(id => ({ kind: 'element', id,
        label: (P.elements || []).find(e => e.id === id)?.name || id })) },
  ];
}

/** The suggestion: a debut at full, everyone else ducked, then it settles in. */
function stageSuggest() {
  const plan = planOf(); if (!plan) return;
  const n = nSec();
  const st = plan.staging = Object.assign({}, STAGE_DEF, { levels: {}, debut: {} });
  const all = [];
  for (const g of stageRows()) for (const r of g.rows) {
    const on = stageActive(r.kind, r.id);
    all.push({ key: r.kind + ':' + r.id, kind: r.kind, id: r.id, on, first: on.indexOf(true) });
  }
  // Only ONE effect takes the floor in any section. Eleven things arriving at once
  // in the opening is true of the music, but a spotlight on all of them is a
  // spotlight on none - so the section goes to whichever has the most to say in it,
  // and the rest simply come in at their ordinary level.
  const byFirst = {};
  for (const e of all) if (e.first >= 0) (byFirst[e.first] ||= []).push(e);
  const floor = {};
  for (const [i, list] of Object.entries(byFirst)) {
    list.sort((a, b2) => stageWeight(b2.kind, b2.id, +i) - stageWeight(a.kind, a.id, +i));
    floor[list[0].key] = +i;
  }
  for (const e of all) {
    const deb = floor[e.key] ?? -1;
    st.debut[e.key] = deb;
    st.levels[e.key] = e.on.map((v, i) => !v ? 0 : i === deb ? st.spotlight : st.settled);
  }
  // The bed gives way in proportion to what is standing on it: a section with
  // three things playing keeps its preset at full, one with eighteen comes down,
  // so the room above it stays the same however much is in it.
  const crowd = new Array(n).fill(0);
  for (const e of all) if (e.kind !== 'sec') for (let i = 0; i < n; i++) if (e.on[i]) crowd[i]++;
  for (const e of all) if (e.kind === 'sec') {
    const i = +e.id;
    st.levels[e.key] = st.levels[e.key].map((v, j) =>
      j === i ? clamp(100 - 4 * Math.max(0, crowd[i] - 3), 55, 100) : 0);
    st.debut[e.key] = -1;
  }
  markDirty();
}

function stageFlatten() {
  const plan = planOf(); if (!plan) return;
  const st = plan.staging = Object.assign({}, STAGE_DEF, { levels: {}, debut: {} });
  for (const g of stageRows()) for (const r of g.rows) {
    const key = r.kind + ':' + r.id;
    st.debut[key] = -1;
    st.levels[key] = stageActive(r.kind, r.id).map(v => v ? st.settled : 0);
  }
  markDirty();
}


/* When does a row that debuts in section i first actually say anything?
   An element, a stream or the bed is playing from the section line, so that is
   its answer. A row of points is silent until its first point arrives - and a
   voice that has not spoken yet has no floor to be given. Before the fix the
   duck began at the section line, so a row whose first point came fifteen
   seconds later was already pushing everything else aside while silent. */
let debutAtCache = { sig: '', map: new Map() };
function debutAt(key, i) {
  const sig = (P?.id || '') + '|' + bounds.length;
  if (debutAtCache.sig !== sig) debutAtCache = { sig, map: new Map() };
  const ck = key + '|' + i;
  const had = debutAtCache.map.get(ck);
  if (had !== undefined) return had;
  let at = bounds[i];
  if (key.startsWith('poi:')) {
    const want = key.slice(4), lo = bounds[i], hi = bounds[i + 1];
    at = Infinity;                       // says nothing here, so it never ducks
    for (const p of P.pois || []) {
      const pt = p.ms / 1000;
      if (pt < lo || pt >= hi) continue;
      if (String(p.label || p.kind || '') !== want) continue;
      if (pt < at) at = pt;
    }
  }
  debutAtCache.map.set(ck, at);
  return at;
}


/* ---------------------------------------------------------------- the rings' room
   A controller decodes the whole song as one list of effects, and it has hard
   limits: led-rings/src/services/sequence.ts refuses more than 20 nested float
   functions ("the rings would overflow their decode stack and reboot"), and
   docs/children-controller-budget.md records what export checks - under 1000
   effects and at most 3500 function nodes per controller.

   Nothing here sends anything. It is a meter, so the wall is visible before it
   is hit. It counts the production the way it would have to be written for the
   rings: a bed is its preset's own effects; an element that fires on events is
   one effect per event; a halo is ONE band whose radius glides, so it costs one
   effect and a control point per change, written as a 16 s loop the controller
   repeats; a bloom repeats natively. Where the shape is not settled - the cues
   other than the wipe have no recipe in the catalogue yet - it assumes one
   snake, which is the cheapest honest guess, so the real number can only be
   higher. Treat it as a floor, not a promise. */
const RING_LIMITS = { effects: 1000, nodes: 3500, depth: 20 };
/* Every hue effect the controllers have is an offset, so a layer's colour costs
   nothing when it already matches the bed under it, and one more effect when it
   does not. The converter in budget/ decides this the same way, and the meter
   has to agree with it or the number here means nothing. */
const shortWay = d => ((d % 1) + 1.5) % 1 - 0.5;
const colourless = o => o == null || Math.abs(o) < 0.02;
const ownHue = spec => spec.hue ?? ((spec.hueLow != null && spec.hueHigh != null)
  ? (spec.hueLow + spec.hueHigh) / 2 : null);

/** What one ring would carry, and which rows it is spent on. */
async function ringBudget() {
  const plan = planOf();
  if (!plan || !nSec()) return null;
  let effects = 0, nodes = 0, depth = 0, unknown = 0;
  // the staging table, needed from the beds onward
  const lv = plan.staging?.levels || {};
  const bedHue = [];        // per section, when the bed has one hue to shift
  const bedSat = [];        // and the saturation a layer there would scale
  const bedRead = [];       // whether the preset was there to read at all
  const rows = [];
  const spend = (label, e, n, d) => {
    effects += e; nodes += n; depth = Math.max(depth, d || 0);
    if (e) rows.push([label, e]);
  };
  // the beds
  for (const s of plan.sections || []) {
    const pre = s.preset ? (presetCache.get(s.preset) ?? await getPreset(s.preset)) : null;
    const n = pre ? ((pre.ring1 || {}).effects || []).length : 0;
    if (s.preset && !n) unknown++;
    // Only a bed with one colour can be shifted onto a layer's hue. Two
    // const_colors or a rainbow, and a band there can only brighten what is
    // already under it - the converter in budget/ makes the same call.
    const es = pre ? ((pre.ring1 || {}).effects || []) : [];
    const cc = es.filter(e => e.const_color);
    const shift = s.hueStops ? (s.hueStops[0][1] + s.hueStops.at(-1)[1]) / 2 : (s.hue || 0);
    bedRead[s.i] = !!pre;
    const one = cc.length === 1 && !es.some(e => e.rainbow);
    bedHue[s.i] = one ? ((cc[0].const_color.color.hue + shift) % 1 + 1) % 1 : null;
    bedSat[s.i] = one ? cc[0].const_color.color.sat * (s.sat ?? 1) : null;
    /* A preset loops on its own duration, and an effect whose repeat_num is
       fractional needs one effect per loop so the tool's restart is kept - as
       does every effect in a section whose speed walks. The converter in
       budget/ decides it the same way; see the bed there. */
    const dur = pre ? (Math.max(0, ...Object.values(pre).map(r => (r && r.duration_ms) || 0)) || 30000) : 30000;
    const rate = (P.estimatedBpm || 120) / 120 *
      (s.speedStops ? (s.speedStops[0][1] + s.speedStops.at(-1)[1]) / 2 : (s.speed ?? 1));
    const loops = Math.max(1, (bounds[s.i + 1] - bounds[s.i]) * 1000 * rate / dur);
    let bed = 0;
    for (const e of es) {
      const k = e.effect_config?.repeat_num ?? 0;
      const whole = k <= 0 || Math.abs(k - Math.round(k)) < 1e-9;
      bed += ((whole && !s.speedStops) || loops <= 1) ? 1 : Math.ceil(loops);
    }
    spend('bed ' + (P.labels[s.i] ?? s.i), bed, bed * 2, 4);
    let mods = 0;
    const steps = s.stepSec
      ? Math.max(1, Math.round((bounds[s.i + 1] - bounds[s.i]) / s.stepSec)) : 0;
    const walks = ch => ch === 'bright'
        ? (s.brightStops ? s.brightStops.length - 1 : 1)
        : ch === 'hue' ? (s.hueStops ? s.hueStops.length - 1 : 1)
        : (s.satStops ? s.satStops.length - 1 : 1);
    // stepped: a value per step on each channel that moves. smooth: one per leg.
    const lvl = ((lv['sec:' + s.i] || [])[s.i] ?? 100) / 100;
    const movesB = s.brightStops || Math.abs((s.bright ?? 1) * lvl - 1) > 0.005;
    const movesH = s.hueStops || Math.abs(s.hue ?? 0) > 0.005;
    const movesS = s.satStops || Math.abs((s.sat ?? 1) - 1) > 0.005;
    if (steps > 0) mods += steps * ((movesB ? 1 : 0) + (movesH ? 1 : 0) + (movesS ? 1 : 0));
    else mods += (movesB ? walks('bright') : 0) + (movesH ? walks('hue') : 0) + (movesS ? walks('sat') : 0);
    // and the step back it takes while a debutant has the floor is a ramp, so
    // it cannot ride on a constant like the rest of the staging does
    const st = plan.staging || {};
    for (const [k, d] of Object.entries(st.debut || {})) {
      if (d !== s.i || k === 'sec:' + s.i) continue;
      if (((st.levels?.[k] || [])[s.i] ?? 0) > 0) { mods++; break; }
    }
    spend('', mods, mods * 2, 4);
  }
  // A bed we could not read is assumed to need colour; a bed that has no single
  // hue cannot take one at all. This badge is allowed to be pessimistic, never
  // optimistic, so the two cases must not be confused.
  const tints = (target, i) => target == null ? false
    : !bedRead[i] ? true
    : bedHue[i] == null ? false
    : !colourless(shortWay(target - bedHue[i]));
  // saturation is a multiplier, and carries a higher floor than hue: it buys
  // less per effect, and effects are the scarce thing
  const dulls = (own, i) => own == null ? false
    : !bedRead[i] ? true
    : bedSat[i] == null ? false
    : Math.abs(1 - own / bedSat[i]) >= 0.08;
  // the elements
  for (const [id, spec] of Object.entries(plan.elements || {})) {
    const row = lv['element:' + id];
    if (!row || Math.max(...row) <= 0) continue;
    if (spec.effect === 'halo') {
      for (let i = 0; i < nSec(); i++) {
        if ((row[i] || 0) <= 0) continue;
        // The head is one `repeat` however many times it sweeps, so a halo
        // costs the same whether its journey is busy or still. It used to be a
        // comb2 tree whose size grew with the sweep count, which is why this
        // once needed an estimate of that count at all.
        spend(`${id} · ${P.labels[i] ?? i}`, 1, 4, 4);
        if (tints(spec.hue, i)) spend(`${id} · ${P.labels[i] ?? i} colour`, 1, 4, 4);
        if (dulls(spec.sat, i)) spend(`${id} · ${P.labels[i] ?? i} sat`, 1, 4, 4);
      }
      continue;
    }
    if (spec.effect === 'bloom') {
      let on = 0, lit = 0, dull = 0;
      for (let i = 0; i < nSec(); i++) {
        if ((row[i] || 0) <= 0) continue;
        on++; if (tints(spec.hue, i)) lit++; if (dulls(spec.sat, i)) dull++;
      }
      /* A bloom is a snake on `arc` now, one effect per ring per leg, and a
         bloom whose colour or loudness walks across its section is cut into
         four legs because a snake function is read at a place, not at a time.
         The head is a sawtooth with the ring's own offset written into it:
         repeat, comb2, two windows and two ramps, so eight nodes with the
         tail and the hump. */
      const legs = (Array.isArray(spec.hueStops) && spec.hueStops.length > 1) ||
                   (Array.isArray(spec.growStops) && spec.growStops.length > 1) ? 4 : 1;
      spend(id, on * legs, on * legs * 8, 4);
      spend(id + ' colour', lit * legs, lit * legs * 8, 4);
      spend(id + ' sat', dull * legs, dull * legs * 8, 4);
      continue;
    }
    const list = spec.notes || spec.times || spec.hits || spec.segs || spec.events || [];
    const own = ownHue(spec);
    let hits = 0, lit = 0, dull = 0;
    for (const e of list) {
      const ms = Array.isArray(e) ? e[0] : e;
      const i = sectionAt(ms / 1000);
      if (i < 0 || (row[i] || 0) <= 0) continue;
      hits++; if (tints(own, i)) lit++; if (dulls(spec.sat, i)) dull++;
    }
    // a spoke is one tick stepping round the installation: it lands on one ring
    const share = n => spec.effect === 'spoke' ? Math.ceil(n / 12) : n;
    const mine = share(hits), colour = share(lit), sat = share(dull);
    spend(id, mine, mine * 3, 5);
    spend(id + ' colour', colour, colour * 3, 5);
    spend(id + ' sat', sat, sat * 3, 5);
  }
  // The streams. Each is one pulse train per section it plays in, so the count
  // is simply the sections it is up in - the onset rate rides in repeat_num and
  // costs nothing extra. A section where the channel turns out to have no hits
  // emits nothing, so this can only be high, which is the right way to be wrong.
  for (const [id, spec] of Object.entries(plan.streams || {})) {
    const row = lv['stream:' + id];
    if (!row) continue;
    let on = 0;
    for (let i = 0; i < nSec(); i++) if ((row[i] || 0) > 0) on++;
    spend(id + ' (' + (spec.effect || 'stream') + ')', on, on * 3, 5);
  }
  // the cues
  let cue = 0, cueColour = 0;
  for (const c of plan.cues || []) {
    const i = sectionAt(c.ms / 1000);
    if (i < 0) continue;
    cue += c.effect === 'rain' ? 2 : 1;
    // a cue's hueShift is already an offset; a cue's hue is a colour to reach
    if (c.effect !== 'rain' &&
        (c.hueShift != null ? !colourless(c.hueShift) : tints(c.hue ?? null, i))) cueColour++;
  }
  spend('cues', cue, cue * 3, 5);
  spend('cue colour', cueColour, cueColour * 3, 5);
  rows.sort((a, b) => b[1] - a[1]);
  return { effects, nodes, depth, unknown, rows };
}

let budgetTimer = null;
function renderBudget() {                       // debounced: every edit calls markDirty
  clearTimeout(budgetTimer);
  budgetTimer = setTimeout(async () => {
    const el = $('budget'); if (!el) return;
    const b = await ringBudget().catch(() => null);
    if (!b) { el.textContent = ''; el.className = ''; return; }
    const worst = Math.max(b.effects / RING_LIMITS.effects, b.nodes / RING_LIMITS.nodes,
                           b.depth / RING_LIMITS.depth);
    // the toolbar has room for a number, not a table: the badge carries the
    // tightest of the three, and the whole account is one hover away
    el.textContent = `rings ${Math.round(worst * 100)}%`;
    el.className = worst >= 1 ? 'over' : worst >= 0.8 ? 'warn' : '';
    el.title = `What one ring would carry, against the controllers' limits.\n`
      + `effects ${b.effects} of ${RING_LIMITS.effects}\n`
      + `function nodes ${b.nodes} of ${RING_LIMITS.nodes}\n`
      + `nesting depth ${b.depth} of ${RING_LIMITS.depth}\n`
      + (b.unknown ? `\n${b.unknown} preset(s) not loaded yet - the real number is higher\n` : '')
      + `\nthe biggest spenders:\n`
      + b.rows.filter(r => r[0]).slice(0, 8).map(r => `  ${r[0]}: ${r[1]}`).join('\n');
  }, 400);
}

/** The gain this effect plays at right now: its level, its debut swell, and the
    step back it takes while somebody else is having their debut. */
function stageGain(kind, id, t, noDuck) {
  const key0 = kind + ':' + id;
  const solo = stageSolo();
  if (solo) return solo === key0 ? 1 : 0;        // solo wins over everything
  if (stageMuted().has(key0)) return 0;
  const st = stageOf(); if (!st) return 1;
  const i = sectionAt(t); if (i < 0) return 1;
  const key = kind + ':' + id;
  const lv = st.levels?.[key];
  if (!lv) return 1;
  let g = (lv[i] ?? 0) / 100;
  const loop = 16, secStart = bounds[i];
  const loopsIn = (t - secStart) / loop;
  const settle = st.settleLoops ?? 3;
  // a row that is off does not get a debut: the spotlight used to override its
  // own level, so a layer set to zero in its debut section played at full
  if (g > 0 && st.debut?.[key] === i && loopsIn < settle) {
    // its own debut: start at the spotlight and come down to its level
    const k = Math.min(1, Math.max(0, loopsIn / settle));
    const top = (st.spotlight ?? 100) / 100;
    g = top + (g - top) * (k * k * (3 - 2 * k));
  } else {
    // somebody else's debut: step back while they have the floor - but only
    // from the moment they actually speak, not from the section line
    let from = Infinity;
    for (const [k2, d] of Object.entries(st.debut || {})) {
      if (k2 === key || d !== i) continue;
      if ((st.levels[k2]?.[i] ?? 0) > 0) from = Math.min(from, debutAt(k2, i));
    }
    const since = (t - from) / loop;
    // a one-shot that opens a section is not background: it may refuse the duck
    if (!noDuck && since >= 0 && since < settle) {
      const k = Math.min(1, Math.max(0, since / settle));
      const duck = st.duck ?? 0.55;
      g *= duck + (1 - duck) * (k * k * (3 - 2 * k));
    }
  }
  return g;
}

/** Scale an effect's amount by its staging level, without touching the stored spec. */
function staged(kind, id, spec, t) {
  let g = stageGain(kind, id, t, spec.noDuck);
  if (g <= 0) return null;          // off means off: the layer must not run at all,
  // a level is one number for a whole section, so nothing could arrive quietly
  // and grow. growStops walks a curve across the section the layer is in, which
  // is how a voice can start as a hint and end up carrying the place.
  if (Array.isArray(spec.growStops) && spec.growStops.length) {
    const i = sectionAt(t);
    if (i >= 0) {
      const u = (t - bounds[i]) / Math.max(0.001, bounds[i + 1] - bounds[i]);
      g *= atStops(spec.growStops, Math.min(1, Math.max(0, u)), 1);
    }
  }
  if (g <= 0) return null;
  // a layer can also walk its colour across the section it is in, which is how
  // a whole section can travel from one palette to another without cutting
  let hue = null;
  if (Array.isArray(spec.hueStops) && spec.hueStops.length) {
    const i = sectionAt(t);
    if (i >= 0) {
      const u = (t - bounds[i]) / Math.max(0.001, bounds[i + 1] - bounds[i]);
      hue = atStops(hueWalk(spec.hueStops), Math.min(1, Math.max(0, u)), spec.hue ?? 0);
    }
  }
  if (g >= 0.999 && hue === null) return spec;   // or it still writes hue and sat over everyone
  const out = Object.assign({}, spec);
  if (g < 0.999) out.amount = (spec.amount ?? 0.5) * g;
  if (hue !== null) out.hue = hue;
  return out;
}

function renderStaging() {
  const wrap = $('stageWrap'); if (!wrap) return;
  const plan = planOf();
  if (!plan) { wrap.innerHTML = '<div class="tiny" style="padding:10px">no plan yet</div>'; return; }
  const st = stageOf();
  const MUTED = stageMuted(), SOLO = stageSolo();
  const n = nSec(), W = 46;
  const cls = v => v <= 0 ? 'lv0' : v < 50 ? 'lv1' : v < 85 ? 'lv2' : 'lv3';
  // a colgroup and table-layout:fixed, so the header and the cells cannot drift apart
  const RH = 186;        // room for the name plus M and S
  let h = `<table class="stage" style="width:${RH + n * W}px">` +
          `<colgroup><col style="width:${RH}px">` +
          `${`<col style="width:${W}px">`.repeat(n)}</colgroup>`;
  // the header lives in the same row group as the data. A separate <thead> was
  // computing its own column widths - 580px against the body's 734 - and the
  // labels sat off their columns however the colgroup was written.
  h += '<tbody><tr class="hdr"><td class="rh">effect</td>';
  for (let i = 0; i < n; i++) h += `<td class="col" title="${esc(P.labels[i] || i)}">${esc(P.labels[i] || String(i))}</td>`;
  h += '</tr>';
  for (const g of stageRows()) {
    if (!g.rows.length) continue;
    h += `<tr class="grp"><td class="rh">${g.group}</td><td colspan="${n}"></td></tr>`;
    for (const r of g.rows) {
      const key = r.kind + ':' + r.id;
      const lv = st?.levels?.[key] || stageActive(r.kind, r.id).map(v => v ? STAGE_DEF.settled : 0);
      const deb = st?.debut?.[key];
      const muted = MUTED.has(key), soloed = SOLO === key;
      h += `<tr><td class="rh" title="${esc(r.label)}"><span class="nm">${esc(r.label)}</span>` +
           `<span class="ms">` +
           `<button class="mb${muted ? ' on' : ''}" data-m="${esc(key)}" title="mute this row">M</button>` +
           `<button class="sb${soloed ? ' on' : ''}" data-s="${esc(key)}" title="solo: everything else off">S</button>` +
           `</span></td>`;
      for (let i = 0; i < n; i++) {
        const v = lv[i] ?? 0;
        if (r.only !== undefined && r.only !== i) { h += '<td class="lv0 na"></td>'; continue; }
        const tip = `${r.label} · ${P.labels[i] || i}${deb === i ? ' · debut' : ''}`;
        h += `<td class="${cls(v)}${deb === i ? ' deb' : ''}" title="${esc(tip)}">` +
             `<input type="number" min="0" max="100" step="5" data-k="${esc(key)}" data-i="${i}" value="${v}"></td>`;
      }
      h += '</tr>';
    }
  }
  h += '</tbody></table>';
  wrap.innerHTML = h;

  const setCell = (key, i, v) => {
    const plan = planOf(); if (!plan) return;
    const st = plan.staging || (plan.staging = Object.assign({}, STAGE_DEF, { levels: {}, debut: {} }));
    (st.levels[key] ||= new Array(nSec()).fill(0))[i] = clamp(Math.round(v) || 0, 0, 100);
    markDirty();
  };
  wrap.querySelectorAll('button[data-m]').forEach(b => b.onclick = () => {
    const set = stageMuted(), k = b.dataset.m;
    set.has(k) ? set.delete(k) : set.add(k);
    setStageMuted(set); refreshMS();
  });
  wrap.querySelectorAll('button[data-s]').forEach(b => b.onclick = () => {
    const k = b.dataset.s;
    setStageSolo(stageSolo() === k ? null : k);   // pressing it again lets go
    refreshMS();                                 // the lane and every tab follow
  });
  // light the whole column you are pointing at or typing in
  const hot = on => ev => {
    const td = ev.target.closest('td'); if (!td) return;
    const col = [...td.parentElement.children].indexOf(td);
    wrap.querySelectorAll('tr').forEach(tr => {
      const c = tr.children[col];
      if (c && !tr.classList.contains('grp')) c.classList.toggle('colhot', on);
    });
  };
  wrap.querySelectorAll('td').forEach(td => { td.onmouseenter = hot(true); td.onmouseleave = hot(false); });
  wrap.querySelectorAll('input').forEach(el => {
    el.onfocus = ev => { el.select(); hot(true)(ev); };    // one click, type, done
    el.onblur = ev => hot(false)(ev);
    const paint = () => {                                 // recolour without rebuilding
      const td = el.parentElement, v = +el.value || 0;
      td.className = td.className.replace(/lv\d/, cls(v));
    };
    el.oninput = () => { setCell(el.dataset.k, +el.dataset.i, +el.value); paint(); };
    el.onkeydown = ev => {
      // arrows move around the grid; the number itself steps with the spinner keys
      const dirs = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] };
      if (!(ev.key in dirs) || !ev.shiftKey) return;
      ev.preventDefault();
      const [dr, dc] = dirs[ev.key];
      const td = el.parentElement, tr = td.parentElement;
      const col = [...tr.children].indexOf(td) + dc;
      let row = tr;
      for (let k = 0; k < Math.abs(dr); k++) row = dr > 0 ? row.nextElementSibling : row.previousElementSibling;
      while (row && row.classList.contains('grp')) row = dr > 0 ? row.nextElementSibling : row.previousElementSibling;
      const next = row && row.children[col] && row.children[col].querySelector('input');
      if (next) next.focus();
    };
  });
  const rows = stageRows().reduce((a, g) => a + g.rows.length, 0);
  const live = SOLO ? `<b style="color:var(--gB)">solo: ${esc(SOLO.split(':')[1])}</b> &middot; everything else is off`
    : MUTED.size ? `<b style="color:var(--gB)">${MUTED.size} muted</b>` : '';
  $('stageNote').innerHTML = (live ? `<div style="margin-bottom:4px">${live}</div>` : '') +
    `<span class="stagelegend"><span><i style="background:#12151d;border:1px solid #2d3444"></i>off</span>` +
    `<span><i style="background:#1a2740"></i>back</span>` +
    `<span><i style="background:#21456f"></i>normal</span>` +
    `<span><i style="background:#2f74bf"></i>in front</span>` +
    `<span><i style="box-shadow:inset 0 0 0 2px var(--gB)"></i>debut</span>` +
    `<span style="margin-left:auto">${rows} effects · ${n} sections · click a cell and type; shift+arrows to move</span></span>` +
    (st ? `<div style="margin-top:4px">debut ${st.spotlight}, settles to ${st.settled} over ${st.settleLoops} loops, everyone else steps back to ${Math.round((st.duck ?? 0.55) * 100)}% while it does</div>`
        : '<div style="margin-top:4px">press “suggest” to give each one a debut</div>');
}

// ---------------------------------------------------------------- direction (step 5)
const directionSlots = () => nSec() + P.pois.length + (channels ? channels.channels.length : 0);

/** The ring preview and the writing sheet share the row; drag the bar between them. */
function setRingShare(pc) {
  ringShare = clamp(pc, 20, 80);
  document.documentElement.style.setProperty('--ringshare', `${ringShare}%`);
}
function wireSplitter() {
  const el = $('splitter');
  el.onmousedown = ev => {
    ev.preventDefault();
    const row = $('ringPanel').parentElement;
    const move = e => {
      const r = row.getBoundingClientRect();
      const left = $('ringPanel').getBoundingClientRect().left;
      setRingShare((e.clientX - left) / (r.right - left) * 100);
    };
    const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); saveSpot(); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  };
  el.ondblclick = () => setRingShare(50);
}

/* Each line of the direction sheet can be switched out of the picture while
   you watch. It is a looking choice, not an edit, so it is kept per project
   beside the file and never makes the project dirty. A point is keyed by its
   time rather than its place in the list, so deleting another point above it
   does not silently switch a different one off. */
const DIROFF = 'splitter:dirOff:';
let dirOff = new Set();
const dirKey = (kind, id) => `${kind}:${id}`;
const dirOn = (kind, id) => !dirOff.has(dirKey(kind, id));
function setDirOn(kind, id, on) {
  const k = dirKey(kind, id);
  if (on) dirOff.delete(k); else dirOff.add(k);
  if (P.id) localStorage.setItem(DIROFF + P.id, JSON.stringify([...dirOff]));
}
function loadDirOff() {
  dirOff = new Set();
  if (!P.id) return;
  try { const a = JSON.parse(localStorage.getItem(DIROFF + P.id) || '[]');
        if (Array.isArray(a)) dirOff = new Set(a); } catch { /* keep them all on */ }
}

/* An element is a motif the song is built on - a figure, a riff, a move. It
   is not a channel and not a moment: it has its own times, found by ear and by
   measurement, and its own direction that plays on top of whatever the section
   is doing. */
const elemList = () => P.elements || [];
function renderElements() {
  const tb = $('elemBody');
  if (!tb) return;
  tb.innerHTML = '';
  const specs = planOf()?.elements || {};
  for (const el of elemList()) {
    const spec = specs[el.id];
    const n = (spec?.times || spec?.notes || []).length;
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="ix">${esc(el.id)}${msButtons('element:' + el.id)}</td>
      <td><input value="${esc(el.name || el.id)}"></td>
      <td class="tiny">${esc(el.what || '')}</td>
      <td class="tiny">${n ? n + ' found' : 'not measured'}</td>`;
    wireMS(tr);
    tr.querySelector('input').onchange = ev => { el.name = ev.target.value.trim(); markDirty(); };
    if (directing) directRow(tr, [0, 1], 1, el.note, v => { el.note = v; markDirty(); }, 'elem', el.id);
    tb.appendChild(tr);
  }
  directHead('elemHead', directing ? ['', 'name', 'on', 'prompt']
    : ['', 'name', 'what it is', 'found'], directing ? 'elem' : null, 'elemBody');
  if (!elemList().length) {
    $('elemNote').textContent = 'no elements yet — they are added when a motif in this song is measured';
  } else {
    $('elemNote').textContent = `${elemList().length} elements · each plays on top of the section`;
  }
  renderWizard();
}

/** Turn the side panel into the direction sheet (or back). */
function setDirecting(on) {
  directing = on;
  if (on && !hasSong()) { directing = false; return toast('load a song first'); }
  document.body.classList.toggle('directing', on);
  $('splitter').hidden = !on || !previewOn;
  if (on) setRingShare(ringShare);
  renderTable(); renderPoiTable(); renderStreams(); renderElements(); renderWizard();
  if (on) toast('direction: write into the prompt column — Plan… turns it into the simulation');
}

/** While directing, a row keeps only `keep` and gains a prompt box after `after`. */
/** Every switch one tab owns. Elements were missing here and fell through to
    the stream ids, so a shift-click in the Elements tab set nothing. */
function dirIds(kind) {
  return kind === 'sec' ? P.labels.map((_, i) => i)
    : kind === 'poi' ? (P.pois || []).map(x => x.ms)
    : kind === 'elem' ? elemList().map(e => e.id)
    : (channels?.channels || []).map(c => c.id);
}
/** Throw every switch in one tab at once, and repaint its rows to match. */
function setDirAll(kind, on, body) {
  for (const x of dirIds(kind)) setDirOn(kind, x, on);
  if (!body) return;
  body.querySelectorAll('td.act input[type=checkbox]').forEach(x => { x.checked = on; });
  body.querySelectorAll('tr').forEach(r => r.classList.toggle('muted', !on));
}
function directRow(tr, keep, after, value, onInput, kind, id) {
  [...tr.children].forEach((td, i) => { if (!keep.includes(i)) td.hidden = true; });
  if (kind != null) {
    const sw = document.createElement('td');
    sw.className = 'act';
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = dirOn(kind, id);
    cb.title = 'show this one on the rings  (shift-click: all of them)';
    cb.onclick = ev => {
      if (!ev.shiftKey) return;
      // one click to clear a whole column - with 71 points, one at a time is no offer
      setDirAll(kind, cb.checked, tr.parentElement);
    };
    cb.onchange = () => { setDirOn(kind, id, cb.checked); tr.classList.toggle('muted', !cb.checked); };
    sw.appendChild(cb);
    tr.children[after].after(sw);
    tr.classList.toggle('muted', !cb.checked);
    after += 1;                       // the prompt still goes after the switch
  }
  const td = document.createElement('td');
  td.className = 'prompt';
  const ta = document.createElement('textarea');
  ta.rows = 1;
  ta.placeholder = 'what this should do on the rings';
  ta.value = value || '';
  // scrollHeight can read as nothing before the row is laid out: never shrink below a line
  const grow = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(160, Math.max(28, ta.scrollHeight + 2))}px`; };
  ta.oninput = () => { grow(); onInput(ta.value); renderWizard(); };
  setTimeout(grow, 0);
  td.appendChild(ta);
  tr.children[after].after(td);
}
/** The heading of a table in direction mode. */
function directHead(headId, cols, kind, bodyId) {
  const h = $(headId);
  if (!h) return;
  h.innerHTML = `<tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr>`;
  const at = cols.indexOf('on');
  if (kind == null || at < 0) return;
  // Isolating an effect is the point: "all off" clears the tab, then you switch
  // back on the single one you want to watch and nothing else is in the way.
  const th = h.querySelectorAll('th')[at];
  th.classList.add('allsw');
  const mk = (txt, on, tip) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = txt; b.title = tip;
    b.onclick = () => setDirAll(kind, on, $(bodyId));
    return b;
  };
  const row = document.createElement('div');
  row.className = 'allrow';
  row.append(mk('all on', true, 'show every one of these on the rings'),
             mk('all off', false, 'hide all of them, so you can switch one back on alone'));
  th.appendChild(row);
}
/** Listen to one stream on its own for a few seconds, then put the switches back. */
function soloStream(id) {
  if (!hasSong() || !channels) return;
  if (soloSaved) restoreSolo();
  soloSaved = Object.fromEntries(channels.channels.map(c => [c.id, streamOn(c.id)]));
  channels.channels.forEach(c => { streamPref(c.id).on = c.id === id; });
  applyMute();
  const i = sectionAt(transport.currentTime);
  stopAt = Math.min(bounds[i + 1] ?? DUR, transport.currentTime + 8);
  transport.play();
  renderStreams();
}
function restoreSolo() {
  if (!soloSaved) return;
  Object.entries(soloSaved).forEach(([id, on]) => { streamPref(id).on = on; });
  soloSaved = null;
  applyMute(); sizeChannels(); renderStreams();
}

function wireBriefButtons() {
  $('dirCopy').onclick = async () => {
    try { await navigator.clipboard.writeText(briefText()); toast('the brief is on the clipboard'); }
    catch {
      showDialog('The brief', `<textarea rows="18" style="width:100%">${esc(briefText())}</textarea>`,
        [{ label: 'Close', primary: true, onClick: () => dlg.close() }]);
      setTimeout(() => $('dlgBody').querySelector('textarea')?.select(), 30);
    }
  };
  $('dirSave').onclick = async () => {
    try { const r = await post('/api/brief', { name: P.name, text: briefText() }); toast(`saved: ${r.path}`); }
    catch (e) { toast(e.message); }
  };
}
function countDirections() {
  const n = (P.notes || []).filter(Boolean).length
    + P.pois.filter(p => p.note).length
    + Object.values(P.streamNotes || {}).filter(Boolean).length
    + (P.elements || []).filter(e => e.note).length;
  const all = nSec() + P.pois.length + (channels ? channels.channels.length : 0)
    + (P.elements || []).length;
  const el = $('dirNote');
  if (el) el.textContent = all ? `${n} of ${all} written` : '';
  return n;
}

/** The whole brief as plain text — sections, points and streams with their directions. */
function briefText() {
  const L = [`# ${P.name} — ${P.songFile}`,
    `${P.estimatedBpm} BPM · ${fmtShort(DUR)} · ${nSec()} sections · ${P.pois.length} points`, ''];
  L.push('## Sections');
  for (let i = 0; i < nSec(); i++) {
    L.push(`${i}. ${P.labels[i] || `section ${i}`}  ${fmt(bounds[i])}–${fmt(bounds[i + 1])}  (${((bounds[i + 1] - bounds[i]) / barSec()).toFixed(0)} bars)`);
    if (P.notes[i]) L.push(`   ${P.notes[i]}`);
  }
  L.push('', '## Points of interest');
  P.pois.forEach(p => {
    L.push(`${fmt(p.ms / 1000)}  ${p.label || '(unnamed)'}  [${p.kind}]${p.auto ? ' (auto)' : ''}`);
    if (p.note) L.push(`   ${p.note}`);
  });
  L.push('', '## Streams');
  (channels ? channels.channels : []).forEach(ch => {
    L.push(`${streamName(ch)}  ${(ch.onsetsMs || []).length} onsets${streamOn(ch.id) ? '' : '  (off)'}`);
    if (P.streamNotes[ch.id]) L.push(`   ${P.streamNotes[ch.id]}`);
  });
  return L.join('\n');
}

// ---------------------------------------------------------------- streams (channel lanes)
// a channel with no band from the server (older cache) falls back to this table
const BAND_FALLBACK = {
  kick: [25, 120], bass: [30, 200], perc: [200, 1200], hats: [6000, 16000],
  pad: [250, 3000], air: [3000, 11000],
  drums: [25, 16000], vocals: [150, 6000], other: [120, 8000],
};
const chBand = ch => ch.band || BAND_FALLBACK[ch.id] || null;
// off streams are also pulled out of what you hear — kept with the project
const muteAudio = () => P.muteOff !== false;

/** Biquads that duck the bands of the switched-off channels. */
function muteFilters() {
  if (!muteAudio() || !channels) return [];
  const out = [];
  for (const ch of channels.channels) {
    if (streamOn(ch.id)) continue;
    const band = chBand(ch);
    if (!band) continue;
    const [lo, hi] = band;
    if (lo <= 40) out.push({ type: 'lowshelf', freq: hi, gain: -26 });
    else if (hi >= 15000) out.push({ type: 'highshelf', freq: lo, gain: -26 });
    else {
      const c = Math.sqrt(lo * hi);
      out.push({ type: 'peaking', freq: c, Q: Math.max(0.4, c / (hi - lo)), gain: -26 });
    }
  }
  return out;
}
function applyMute() { transport.setFilters(muteFilters()); }

const streamPref = id => (P.streams[id] ||= { name: null, on: true });
/* The switches are a listening choice, not an edit, so they are kept per project
   outside the file: flipping one survives a refresh with nothing to save. */
const SWITCHES = 'splitter:streams:';
function saveSwitches() {
  if (!P.id) return;
  const on = Object.fromEntries(Object.entries(P.streams).map(([k, v]) => [k, v.on !== false]));
  localStorage.setItem(SWITCHES + P.id, JSON.stringify(on));
}
function loadSwitches() {
  if (!P.id) return;
  let d; try { d = JSON.parse(localStorage.getItem(SWITCHES + P.id) || 'null'); } catch { d = null; }
  if (!d) return;
  for (const [id, on] of Object.entries(d)) streamPref(id).on = !!on;
}
const streamOn = id => streamPref(id).on !== false;
const streamName = ch => P.streams[ch.id]?.name || ch.label;
/** The channels drawn under the wave: the ones left on. */
const shownChannels = () => (channels ? channels.channels.filter(c => streamOn(c.id)) : []);

function sizeChannels() {
  const n = lanesOpen ? shownChannels().length : 0;
  $('channels').style.height = n ? `${n * 30 + 6}px` : '0px';
  $('lanesBtn').classList.toggle('on', lanesOpen);
  const have = channels ? shownChannels().length : 0;
  $('lanesBtn').textContent = have ? `lanes ${lanesOpen ? '▴' : '▾'} ${have}` : 'lanes';
  $('lanesBtn').disabled = !have;
}
function toggleLanes(on) {
  lanesOpen = on ?? !lanesOpen;
  sizeChannels();
}
function renderStreams() {
  const tb = $('streamBody'); if (!tb) return;
  tb.innerHTML = '';
  if (!channels) {
    $('streamNote').textContent = 'no channel analysis yet — run step 3 of the wizard';
    return;
  }
  channels.channels.forEach(ch => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="ix"><span class="chip" style="background:${ch.color}"></span>${msButtons('stream:' + ch.id)}</td>
      <td class="act"><input type="checkbox" class="on" ${streamOn(ch.id) ? 'checked' : ''}></td>
      <td><input class="nm" value="${esc(streamName(ch))}"></td>
      <td class="act"><button class="pl" title="hear this stream on its own">▶</button></td>
      <td class="tiny">${(ch.onsetsMs || []).length || ''}</td>`;
    wireMS(tr);
    tr.querySelector('.on').onchange = ev => {
      streamPref(ch.id).on = ev.target.checked;
      saveSwitches();
      markDirty(); applyMute(); sizeChannels(); renderStreams();
    };
    tr.querySelector('.nm').onchange = ev => {
      const v = ev.target.value.trim();
      streamPref(ch.id).name = v && v !== ch.label ? v : null;
      markDirty(); renderStreams();
    };
    tr.querySelector('.pl').onclick = () => soloStream(ch.id);
    if (directing) directRow(tr, [0, 2, 3], 2, P.streamNotes[ch.id], v => { P.streamNotes[ch.id] = v; markDirty(); }, 'stream', ch.id);
    tb.appendChild(tr);
  });
  directHead('streamHead', directing ? ['', 'name', 'on', 'prompt', '']
    : ['', 'on', 'name', '', 'onsets'], directing ? 'stream' : null, 'streamBody');
  const on = shownChannels().length;
  const st = stemReport.find(x => x.coversMs);
  if (st) {
    const late = st.offsetMs, covers = Math.min(...stemReport.map(x => x.coversMs));
    $('streamSrc').textContent = `lanes from ${P.stems.length} stems · they run ${late >= 0 ? '+' : ''}${late} ms behind the mix`
      + (covers < P.durationMs - 1000 ? ` · they stop at ${fmt(covers / 1000)} of ${fmt(P.durationMs / 1000)}` : '');
  } else $('streamSrc').textContent = P.stems.length ? 'lanes from stems' : 'lanes from frequency bands of the mix';
  const off = channels.channels.length - on;
  $('streamNote').textContent = `${on} of ${channels.channels.length} shown under the wave`
    + (off && muteAudio() ? ` · ${off} ducked in what you hear (bands overlap, so it is not a clean solo)` : '');
  $('streamMute').checked = muteAudio();
}

// ---------------------------------------------------------------- view / zoom
function seekTo(t) { transport.currentTime = t; centerView(true); }
function centerView(force) {
  const t = transport.currentTime;
  if (force || t < viewStart + zoomSec * 0.08 || t > viewStart + zoomSec * 0.92)
    viewStart = clamp(t - zoomSec * 0.5, 0, Math.max(0, DUR - zoomSec));
}
function setZoom(sec, anchorT) {
  const a = anchorT ?? transport.currentTime;
  zoomSec = clamp(sec, Math.max(0.5, barSec() / 2), Math.max(1, DUR));
  viewStart = clamp(a - zoomSec / 2, 0, Math.max(0, DUR - zoomSec));
  $('zoomLabel').textContent = zoomSec >= DUR - 0.01 ? 'all' : `${(zoomSec / barSec()).toFixed(zoomSec / barSec() < 4 ? 1 : 0)} bars`;
}
const zoomFit = () => setZoom(DUR || 1, (DUR || 1) / 2);

// ---------------------------------------------------------------- pointer
function timeAtX(c, ev) {
  const r = c.getBoundingClientRect();
  return viewStart + (ev.clientX - r.left) / r.width * zoomSec;
}
function nearestBoundary(t, tol) {
  let bi = -1, best = Infinity;
  for (let i = 1; i < bounds.length - 1; i++) {
    const d = Math.abs(bounds[i] - t);
    if (d < best) { best = d; bi = i; }
  }
  return best <= tol ? bi : -1;
}
function nearestPoi(t, tol) {
  const keep = focusKeep();
  let pi = -1, best = Infinity;
  P.pois.forEach((p, i) => {
    if (keep && !keep(p)) return;            // a point you cannot see is not grabbed
    const d = Math.abs(p.ms / 1000 - t); if (d < best) { best = d; pi = i; }
  });
  return best <= tol ? pi : -1;
}

$('lane').onmousedown = ev => {
  if (!hasSong()) return;
  const t = timeAtX($('lane'), ev), tol = zoomSec * 0.02;
  const bi = editing ? nearestBoundary(t, tol) : -1;   // in PLAY nothing is grabbed
  if (bi > 0) { dragging = { kind: 'bound', bi }; selEdge = bi; sel = bi - 1; }
  else { sel = sectionAt(t); selEdge = sel + 1; }
  renderTable();
};
$('poiLane').onmousedown = ev => {
  if (!hasSong()) return;
  const t = timeAtX($('poiLane'), ev), pi = nearestPoi(t, zoomSec * 0.02);
  if (pi >= 0) { if (editing) dragging = { kind: 'poi', pi }; selPoi = pi; }
  else if (!editing) { seekTo(t); }                    // in PLAY it is a transport
  else {
    // while a stream or an element holds the lane, a new point would land hidden
    const f = stageFocus();
    if (f && !f.owns) { toast(`${f.label} is read from the audio \u2014 its moments are not edited here`); return; }
    addPoi(t);
  }
  showTab('pois'); renderPoiTable();
};
window.addEventListener('mousemove', ev => {
  if (!dragging) return;
  const t = timeAtX($('lane'), ev);
  if (dragging.kind === 'bound') { setBoundary(dragging.bi, t, ev.altKey ? 'off' : snapMode()); renderTable(); }
  else {
    const p = P.pois[dragging.pi];
    if (p) { p.ms = Math.round(clamp(snapTime(t, ev.altKey ? 'off' : 'beat'), 0, DUR) * 1000); markDirty(); renderPoiTable(); }
  }
});
window.addEventListener('mouseup', () => {
  if (dragging?.kind === 'poi') { P.pois.sort((a, b) => a.ms - b.ms); renderPoiTable(); }
  dragging = null;
});

for (const id of ['view', 'channels']) {
  $(id).onmousedown = ev => {
    if (!hasSong()) return;
    const t = timeAtX($(id), ev);
    if (editing) { addPoi(t); showTab('pois'); return; }
    seekTo(ev.altKey ? t : snapTime(t, 'beat'));
    sel = sectionAt(transport.currentTime); selEdge = sel + 1; renderTable();
  };
  $(id).addEventListener('wheel', ev => {
    if (!hasSong()) return;
    ev.preventDefault();
    const anchor = timeAtX($(id), ev);
    // plain wheel zooms around the cursor; Shift (or a horizontal wheel) scrolls
    if (ev.shiftKey || Math.abs(ev.deltaX) > Math.abs(ev.deltaY))
      viewStart = clamp(viewStart + Math.sign(ev.deltaX || ev.deltaY) * zoomSec * 0.15, 0, Math.max(0, DUR - zoomSec));
    else
      setZoom(zoomSec * (ev.deltaY > 0 ? 1.25 : 0.8), anchor);
  }, { passive: false });
}
$('modeBtn').onclick = () => setEditing(!editing);

/* Whether the preview draws the LEDs' own brightness curve or the renderer's
   linear val. It is a way of looking, never a change to the song, so it is
   remembered per browser and touches nothing that gets saved. The tick loop
   redraws every frame, so flipping it shows at once - which makes the button
   its own before and after. */
const CURVEKEY = 'splitter:ledCurve';
let ledCurve = localStorage.getItem(CURVEKEY) !== '0';
function setCurve(on) {
  ledCurve = !!on;
  localStorage.setItem(CURVEKEY, ledCurve ? '1' : '0');
  setLedCurve(ledCurve);
  const b = $('curveBtn');
  b.textContent = ledCurve ? 'RINGS' : 'BRIGHT';
  b.className = ledCurve ? 'rings' : 'bright';
}
$('curveBtn').onclick = () => setCurve(!ledCurve);
setCurve(ledCurve);

// ---------------------------------------------------------------- controls
$('play').onclick = () => { stopAt = null; transport.toggle(); };
// stop is not pause: it puts the song back to the top and drops whatever the
// last play was doing - a section loop, a solo listen, a stop point
$('stop').onclick = () => {
  stopAt = null; looping = false; $('loop').classList.remove('on');
  if (soloSaved) restoreSolo();
  transport.pause(); seekTo(0);
};
transport.onchange = () => $('play').textContent = transport.paused ? '▶ Play' : '❚❚ Pause';
$('speed').onchange = e => transport.playbackRate = +e.target.value;
$('loop').onclick = () => {
  looping = !looping; $('loop').classList.toggle('on', looping);
  if (looping && hasSong()) { seekTo(bounds[sel]); transport.play(); }
};
$('audition').onclick = () => {
  if (!hasSong()) return;
  const b = bounds[selEdge] ?? bounds[1] ?? 0;
  looping = false; $('loop').classList.remove('on');
  seekTo(Math.max(0, b - 2 * barSec())); transport.play();
};
$('zoomIn').onclick = () => setZoom(zoomSec * 0.6);
$('zoomOut').onclick = () => setZoom(zoomSec / 0.6);
$('zoomFit').onclick = () => zoomFit();
$('snap').onchange = () => {};
$('barOffset').onchange = e => { P.barOffsetBeats = +e.target.value; markDirty(); };
$('addBtn').onclick = () => splitAt(transport.currentTime);
$('delBtn').onclick = () => mergeSel();
$('autoBtn').onclick = () => autoDetectDialog();
$('addPoi').onclick = () => addPoi(transport.currentTime);
$('tabSections').onclick = () => showTab('sections');
$('tabPois').onclick = () => showTab('pois');
$('tabStreams').onclick = () => showTab('streams');
$('tabElements').onclick = () => showTab('elements');
$('tabStaging').onclick = () => showTab('staging');
$('stageAuto').onclick = () => {
  stageSuggest(); renderStaging();
  toast(channels ? 'every effect given a debut'
                 : 'given a debut - but the channel analysis is not loaded, so the streams are a guess');
};
$('stageFlat').onclick = () => { stageFlatten(); renderStaging(); toast('levelled - nobody in front'); };
$('streamMute').onchange = ev => { P.muteOff = ev.target.checked; markDirty(); applyMute(); renderStreams(); };
$('streamsAll').onclick = () => { shownAll(true); };
$('streamsNone').onclick = () => { shownAll(false); };
$('streamsRun').onclick = () => channelsDialog();
$('streamsStems').onclick = () => stemsDialog();
$('streamsTempo').onclick = () => tempoDialog();

function shownAll(on) {
  if (!channels) return;
  channels.channels.forEach(c => { streamPref(c.id).on = on; });
  saveSwitches();
  markDirty(); applyMute(); sizeChannels(); renderStreams();
}
$('newBtn').onclick = () => newProject();
$('songBtn').onclick = () => guardUnsaved('Save it before loading another song?', () => songBrowser());
$('openBtn').onclick = () => guardUnsaved('Save it before opening another project?', () => openDialog());
$('saveBtn').onclick = () => saveProject().catch(e => toast(e.message));
$('saveAsBtn').onclick = () => saveProject({ askName: true }).catch(e => toast(e.message));
$('exportBtn').onclick = () => {
  if (!hasSong()) return toast('nothing to export');
  const out = {
    name: P.name, file: P.songFile, durationMs: Math.round(DUR * 1000),
    estimatedBpm: P.estimatedBpm, barOffsetBeats: barOffset(),
    sections: Array.from({ length: nSec() }, (_, i) => ({
      index: i, label: P.labels[i] ?? String(i),
      startMs: Math.round(bounds[i] * 1000), endMs: Math.round(bounds[i + 1] * 1000),
      startBeat: beatIndexAt(bounds[i]), endBeat: beatIndexAt(bounds[i + 1]),
      bars: +((bounds[i + 1] - bounds[i]) / barSec()).toFixed(2),
    })),
    pois: P.pois.map(p => ({ ...p, beat: beatIndexAt(p.ms / 1000) })),
    channels: channels ? channels.channels.map(c => ({ id: c.id, label: c.label, onsetsMs: c.onsetsMs })) : [],
  };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }));
  a.download = `${(P.name || 'song').replace(/\s+/g, '-')}.sections.json`;
  a.click();
};
$('previewBtn').onclick = () => togglePreview();
$('planBtn').onclick = () => planDialog();
$('lanesBtn').onclick = () => toggleLanes();
$('presetShuffle').onclick = () => rollPresets({ graded: $('presetGrade').checked }).catch(e => toast(e.message));
$('presetGrade').onchange = () => rollPresets({ graded: $('presetGrade').checked }).catch(e => toast(e.message));
$('findPoi').onclick = () => findSimilarDialog();
$('themeBtn').onclick = () => {
  const dark = document.documentElement.dataset.theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'light' : 'dark';
  $('themeBtn').textContent = dark ? '☾' : '☀';
  localStorage.setItem('splitter:theme', document.documentElement.dataset.theme);
};
$('wizBtn').onclick = e => { e.stopPropagation(); $('wizPop').hidden = !$('wizPop').hidden; renderWizard(); };
$('fileBtn').onclick = e => { e.stopPropagation(); $('filePop').hidden = !$('filePop').hidden; };
// every item in the project menu does its own thing, then the menu gets out of the way
$('filePop').addEventListener('click', e => { if (e.target.closest('button')) $('filePop').hidden = true; });
document.addEventListener('click', e => {
  if (!e.target.closest('.menu')) { $('wizPop').hidden = true; $('filePop').hidden = true; }
  else if (!e.target.closest('.filemenu')) $('filePop').hidden = true;
});
addEventListener('keydown', e => { if (e.key === 'Escape') $('filePop').hidden = true; });

window.addEventListener('keydown', ev => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(ev.target.tagName)) return;
  // a button keeps the focus after a click and would swallow the space bar,
  // pressing itself again instead of starting the song
  if (ev.key === ' ' && ev.target.tagName === 'BUTTON') ev.target.blur();
  if (dlg.open) return;
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); saveProject().catch(e => toast(e.message)); return; }
  if (!hasSong()) return;
  const bi = beatIndexAt(transport.currentTime), step = ev.shiftKey ? 4 : 1;
  switch (ev.key) {
    case ' ': ev.preventDefault(); transport.toggle(); break;
    case 'ArrowRight': ev.preventDefault(); seekTo(beats[Math.min(beats.length - 1, bi + step)] ?? transport.currentTime); break;
    case 'ArrowLeft': ev.preventDefault(); seekTo(beats[Math.max(0, bi - step)] ?? 0); break;
    case 'Home': ev.preventDefault(); seekTo(0); break;
    case 'Tab': ev.preventDefault();
      sel = clamp(sel + (ev.shiftKey ? -1 : 1), 0, nSec() - 1); selEdge = sel + 1;
      seekTo(bounds[sel]); renderTable(); break;
    case '[': case ']': {
      ev.preventDefault();
      const unit = snapMode() === 'off' ? 0.01 : snapMode() === 'beat' ? 60 / P.estimatedBpm : barSec();
      const cur = bounds[selEdge];
      if (cur !== undefined) { setBoundary(selEdge, cur + (ev.key === ']' ? 0.9 : -0.9) * unit, snapMode()); renderTable(); }
      break;
    }
    case '+': case '=': setZoom(zoomSec * 0.6); break;
    case '-': case '_': setZoom(zoomSec / 0.6); break;
    case '0': zoomFit(); break;
    case 's': case 'S': splitAt(transport.currentTime); break;
    case 'm': case 'M': mergeSel(); break;
    case 'p': case 'P': addPoi(transport.currentTime); showTab('pois'); break;
    case 'Delete': case 'Backspace':
      if (!$('panelPois').hidden && selPoi >= 0) { P.pois.splice(selPoi, 1); selPoi = -1; markDirty(); renderPoiTable(); }
      else mergeSel();
      break;
  }
});
window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });


// ---------------------------------------------------------------- ring preview
// The rings from the led-rings repo, drawn with the repo's own renderer, so a
// section's preset can be watched while the song plays.
let previewOn = false, presetList = [], presetCache = new Map(), segmentsReady = null;
const RING_IDS = Array.from({ length: 12 }, (_, i) => `ring${i + 1}`);
let ringLeds = null, ringPix = null;

/* A way to read what the preview actually computed, for budget/compare.mjs.

   The only other way in is the canvas, and the canvas cannot answer this: each
   LED is drawn as a disc wider than the gap to its neighbour, so sampling a
   pixel at an LED's centre reads the discs around it too, and every count taken
   that way comes out high. Comparing the rings against this preview by scraping
   it was measuring the drawing, not the picture.

   It reads nothing and changes nothing; it hands back the same array the frame
   was drawn from. */
window.__ringLeds = () => ringLeds;
/* The whole-song comparison, run where both pictures exist.

   The tool's frame at any moment is whatever drawRings leaves in ringLeds, so
   the comparison does not need the playhead moved and does not disturb what is
   on the screen for longer than a frame. The rings' own picture comes from the
   sequence the converter wrote, copied to /_cmp.json (gitignored):

     cp budget/lalitha.sequence.json www/_cmp.json

   then in the console: await __score() - mean |dval| per pixel over the song,
   and the same per section. Sample densely: a stream's flare lasts 73 ms and
   fires every 500, so a sample every 12 s misses nine in ten of them. */
let CMP = null;
/* drawRings reads the preset out of the cache and does not wait for it: the
   cache fills as the playhead passes through, so a measurement that jumps
   about the song reads a BLACK bed in every section it has not visited, and
   scores the rings against a picture the tool never shows. Every section's
   preset is pulled in first. */
const warmPresets = async () => {
  const plan = planOf();
  for (let i = 0; i < nSec(); i++) {
    const id = (plan?.sections || []).find(x => x.i === i)?.preset ?? P.presets[i];
    if (id) await getPreset(id);
  }
};
window.__score = async (stepMs = 4000) => {
  await ensureRings();            // the frame does not exist until the segments do
  await warmPresets();
  CMP ||= await (await fetch('/_cmp.json?' + Date.now())).json();
  const mine = Array.from({ length: 12 }, () => newLeds());
  const per = {}; let sum = 0, frames = 0;
  for (let ms = 500; ms < (P.durationMs || 0); ms += stepMs) {
    drawRings(ms / 1000);
    const i = P.boundariesMs ? P.boundariesMs.findIndex((b, k) =>
      ms >= b && ms < P.boundariesMs[k + 1]) : -1;
    let dv = 0, n = 0;
    for (let r = 1; r <= 12; r++) {
      renderRing(CMP['ring' + r], ms, mine[r - 1]);
      const tool = ringLeds[r - 1];
      for (let k = 0; k < tool.length; k++) { dv += Math.abs(tool[k].val - mine[r - 1][k].val); n++; }
    }
    sum += dv / n; frames++;
    (per[i] ||= { sum: 0, frames: 0 }).sum += dv / n;
    per[i].frames++;
  }
  const out = { samples: frames, mean: +(sum / frames).toFixed(4), sections: {} };
  for (const [i, a] of Object.entries(per))
    out.sections[(P.labels && P.labels[i]) || i] = +(a.sum / a.frames).toFixed(4);
  return out;
};

/* A handful of moments in detail: how much light each side is putting out and
   on how many pixels. A score says the two pictures differ; this says whether
   the rings are too dark, too bright, or lighting the wrong places. */
window.__probe = async (secs) => {
  await ensureRings();
  await warmPresets();
  CMP ||= await (await fetch('/_cmp.json?' + Date.now())).json();
  const mine = Array.from({ length: 12 }, () => newLeds());
  return secs.map(sec => {
    drawRings(sec);
    let tv = 0, tl = 0, mv = 0, ml = 0, dv = 0, n = 0;
    for (let r = 1; r <= 12; r++) {
      renderRing(CMP['ring' + r], sec * 1000, mine[r - 1]);
      const tool = ringLeds[r - 1];
      for (let k = 0; k < tool.length; k++) {
        tv += tool[k].val; mv += mine[r - 1][k].val;
        if (tool[k].val > 0.02) tl++; if (mine[r - 1][k].val > 0.02) ml++;
        dv += Math.abs(tool[k].val - mine[r - 1][k].val); n++;
      }
    }
    return { sec, toolVal: +(tv / n).toFixed(3), toolLit: tl,
             ringsVal: +(mv / n).toFixed(3), ringsLit: ml, d: +(dv / n).toFixed(4) };
  });
};

async function ensureRings() {
  if (!segmentsReady) segmentsReady = loadSegments().then(() => {
    ringLeds = RING_IDS.map(() => newLeds());
    ringPix = PIXEL_POS;
  });
  await segmentsReady;
  if (!presetList.length) presetList = (await api('/api/presets')).presets;
  return presetList;
}
async function getPreset(id) {
  if (!id) return null;
  if (presetCache.has(id)) return presetCache.get(id);
  const d = await api(`/api/preset/${id}`).catch(() => null);
  presetCache.set(id, d);
  return d;
}

/** How loud each section is, straight off the waveform peaks — the grading axis. */
function sectionEnergies() {
  const out = [];
  for (let i = 0; i < nSec(); i++) {
    if (!peaks || !PEAK_N || !DUR) { out.push(0); continue; }
    const a = Math.floor(bounds[i] / DUR * PEAK_N), b = Math.max(a + 1, Math.floor(bounds[i + 1] / DUR * PEAK_N));
    let sum = 0, n = 0;
    for (let k = a; k < Math.min(b, PEAK_N); k++) { sum += peaks[k * 2 + 1] - peaks[k * 2]; n++; }
    out.push(n ? sum / n : 0);
  }
  return out;
}

/** Pick a preset per section: random, but ordered so the quiet sections get the
 *  calm presets and the loud ones the busy presets (unless grading is off). */
async function rollPresets({ graded = true } = {}) {
  const all = await ensureRings();
  if (!all.length || !nSec()) return;
  const pool = all.filter(p => p.category !== 'background');
  const pick = [];
  if (!graded) {
    for (let i = 0; i < nSec(); i++) pick.push(pool[Math.floor(Math.random() * pool.length)].id);
  } else {
    const byScore = [...pool].sort((a, b) => a.score - b.score);
    const order = sectionEnergies()
      .map((e, i) => ({ i, e }))
      .sort((a, b) => a.e - b.e)                       // quietest section first
      .map(x => x.i);
    const band = byScore.length / nSec();
    order.forEach((sectionIndex, rank) => {
      const lo = Math.floor(rank * band), hi = Math.max(lo + 1, Math.floor((rank + 1) * band));
      const choice = byScore[lo + Math.floor(Math.random() * (hi - lo))] || byScore[lo] || byScore[0];
      pick[sectionIndex] = choice.id;
    });
  }
  P.presets = pick;
  await Promise.all(pick.map(getPreset));
  markDirty(); renderPresetTable();
}

function presetMeta(id) { return presetList.find(p => p.id === id); }
function renderPresetTable() {
  const tb = $('presetBody'); if (!tb) return;
  tb.innerHTML = '';
  const plan = planOf();
  for (let i = 0; i < nSec(); i++) {
    const id = (plan && (plan.sections || []).find(x => x.i === i)?.preset) || P.presets[i];
    const m = presetMeta(id);
    const tr = document.createElement('tr');
    tr.dataset.i = i;
    tr.innerHTML = `<td class="ix"><span class="chip" style="background:${hue(i)}"></span>${i}</td>
      <td>${esc(P.labels[i] ?? i)}</td>
      <td class="pname">${m ? `${esc(m.category)} · ${esc(m.name)}` : (id ? esc(id) : '—')}</td>`;
    tr.onclick = () => playSection(i);
    tb.appendChild(tr);
  }
  paintNow(tb, nowSec, 'rings');
  if (plan) {
    const n = (plan.sections || []).filter(x => x.preset).length;
    $('presetNote').textContent = `from the plan · ${n} of ${nSec()} sections`;
    return;
  }
  const used = P.presets.filter(Boolean).length;
  $('presetNote').textContent = used
    ? `${used} presets · ${new Set(P.presets.filter(Boolean).map(x => x.split('/')[0])).size} categories, calm to busy along the song`
    : 'no presets yet — press Re-roll';
}

/** Draw the installation at song time t. */
// ---------------------------------------------------------------- the simulation layers
/* A plan turns the written directions into something the rings can play:
     sections[] one preset each, with speed / hue / brightness
     streams{}  a short flare on every onset of that channel
     cues[]     a one-shot at a point of interest
   Nothing here invents a look on its own — it plays back what the plan says. */
const planOf = () => (P.plan && P.plan.version === 1 ? P.plan : null);
const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);
/** Deterministic 0..1 from two integers — sparkle that does not flicker between frames. */
function hash01(a, b) {
  let x = (a * 374761393 + b * 668265263) | 0;
  x = (x ^ (x >> 13)) * 1274126177 | 0;
  return ((x ^ (x >> 16)) >>> 0) / 4294967296;
}
/** 1 right on the hit, falling to 0 over `fall` seconds. */
const flare = (dt, fall) => (dt < 0 || dt > fall ? 0 : 1 - dt / fall);

/** Seconds since this channel's last onset at time t, or null. */
function sinceOnset(ch, t) {
  const ons = ch.onsetsMs;
  if (!ons || !ons.length) return null;
  const ms = t * 1000;
  let lo = 0, hi = ons.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ons[mid] <= ms) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return best < 0 ? null : { dt: (ms - ons[best]) / 1000, index: best };
}

/* ---------------------------------------------------------------- the canvas
   The twelve rings are one picture. CANVAS[r][i] is where that pixel sits in it:
   x,y in 0..1 with y=0 at the top, rad 0 at the middle, ang 0..1 clockwise from
   the top. Every gesture below reads those, so nothing it draws can tell where
   one ring ends and the next begins. */
let CANVAS = null;
function canvasPos() {
  if (CANVAS) return CANVAS;
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (const q of PIXEL_POS) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
  CANVAS = Array.from({ length: 12 }, () => []);
  for (const q of PIXEL_POS) {
    const x = (q.x - x0) / (x1 - x0), y = (q.y - y0) / (y1 - y0);
    const dx = x - 0.5, dy = y - 0.5;
    CANVAS[q.r - 1][q.index] = {
      x, y,
      rad: Math.min(1, Math.hypot(dx, dy) / 0.5),
      ang: ((Math.atan2(dx, -dy) / 6.283185) + 1) % 1,
    };
  }
  return CANVAS;
}
/** Run `f(pixel, position)` over every pixel of the picture. */
function overCanvas(leds, f) {
  const C = canvasPos();
  for (let r = 0; r < 12; r++) {
    const px = leds[r], pos = C[r];
    for (let i = 0; i < px.length; i++) f(px[i], pos[i]);
  }
}
const lift = (q, k) => { if (k > 0) q.val = clamp01(q.val + k * (1 - q.val)); };
/** Hue stops, unwrapped so each step takes the SHORT way round the colour
    circle. Written plainly, 0.97 to 0.04 descends through blue and green on the
    way; lifting the second to 1.04 lets it climb through red instead, which is
    what anyone writing those two numbers meant. */
function hueWalk(stops) {
  const out = [[stops[0][0], stops[0][1]]];
  for (let i = 1; i < stops.length; i++) {
    let v = stops[i][1];
    const prev = out[i - 1][1];
    while (v - prev > 0.5) v -= 1;
    while (v - prev < -0.5) v += 1;
    out.push([stops[i][0], v]);
  }
  return out;
}

/** A value that walks through a list of [position 0..1, value] stops. */
function atStops(stops, u, fallback) {
  if (!Array.isArray(stops) || !stops.length) return fallback;
  if (u <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [a, va] = stops[i - 1], [b, vb] = stops[i];
    if (u <= b) return b === a ? vb : va + (vb - va) * ((u - a) / (b - a));
  }
  return stops[stops.length - 1][1];
}

/** Apply one stream's layer to the rings. */
function streamLayer(spec, ch, t, leds) {
  const hit = sinceOnset(ch, t);
  if (!hit) return;
  const fall = (spec.fallMs ?? 160) / 1000;
  const e = flare(hit.dt, fall) ** (spec.curve ?? 1.6);
  if (e <= 0) return;
  const amt = spec.amount ?? 0.6;
  const rings = ringsOf(spec.rings, hit.index);
  for (const r of rings) {
    const px = leds[r];
    if (spec.effect === 'pulse') {
      for (const q of px) q.val = clamp01(q.val + amt * e * (1 - q.val));
    } else if (spec.effect === 'dim') {
      for (const q of px) q.val = clamp01(q.val * (1 - amt * e));
    } else if (spec.effect === 'sparkle') {
      for (let i = 0; i < px.length; i++) {
        if (hash01(i, hit.index) < amt * e * 0.35) { px[i].val = 1; px[i].sat = clamp01(px[i].sat * 0.3); }
      }
    } else if (spec.effect === 'hue') {
      for (const q of px) q.hue += amt * e;
    } else if (spec.effect === 'color') {
      for (const q of px) { q.hue = spec.hue ?? 0; q.sat = 1; q.val = clamp01(q.val + amt * e * (1 - q.val)); }
    }
  }
}

/** The canvas-wide streams: these ignore rings entirely. */
function canvasStream(spec, ch, t, leds) {
  const hit = sinceOnset(ch, t);
  if (!hit) return;
  const e = flare(hit.dt, (spec.fallMs ?? 160) / 1000) ** (spec.curve ?? 1.6);
  if (e <= 0) return;
  const amt = spec.amount ?? 0.5;
  if (spec.effect === 'glow') {
    overCanvas(leds, q => lift(q, amt * e));
  } else if (spec.effect === 'fill') {
    // the bass pours into the bottom of the picture and drains back
    const top = 1 - (spec.height ?? 0.55) * e;
    overCanvas(leds, (q, c) => { if (c.y >= top) lift(q, amt * (1 - (c.y - top) * 0.6)); });
  } else if (spec.effect === 'rim') {
    // the hats live on the outside edge of the picture
    const inner = spec.inner ?? 0.78;
    overCanvas(leds, (q, c) => { if (c.rad >= inner) { lift(q, amt * e); q.sat = clamp01(q.sat * 0.4); } });
  } else if (spec.effect === 'scatter') {
    // single points anywhere in the picture, in the same places every play
    overCanvas(leds, (q, c) => {
      if (hash01(Math.round(c.x * 997), Math.round(c.y * 991) + hit.index) < amt * e * 0.3) {
        q.val = 1; q.sat = clamp01(q.sat * 0.5);
      }
    });
  } else if (spec.effect === 'warm') {
    // the vocal does not draw: it raises and warms what is already there
    overCanvas(leds, q => { lift(q, amt * e); q.hue += (spec.hue ?? 0.04) * e; });
  }
}

/** A motif of a few notes, drawn as pushes out of the middle.
    Every note sends a ring of light travelling from the centre to the rim and
    fading as it goes, and the note's own length sets how long the journey
    takes - so a figure of two short notes and one long one reads as two quick
    pushes and a slow swell that is still on its way when the next bar starts. */
function figureLayer(spec, t, leds) {
  const live = [];
  for (const [ms, lenMs, rank] of spec.notes || []) {
    const ts = ms / 1000, life = (lenMs / 1000) * (spec.hold ?? 1.15);
    const a = (t - ts) / life;
    if (a < 0) break;                      // the list is in order: nothing later is live
    if (a <= 1) live.push({ a, rank });
  }
  if (!live.length) return;
  const w = spec.width ?? 0.26, amt = spec.amount ?? 0.7;
  const hue = spec.hue ?? 0.08, slow = spec.slow ?? 0.55;
  // The twelve small rings only ever sit between 0.672 and 0.985 of the radius:
  // the middle of the picture is hollow. A note travelling the whole 0..1 is
  // therefore invisible for its first two thirds and then crosses every ring at
  // once. rLow/rHigh put the travel where there is something to light, the same
  // way the halo is given its range. The old 0..1 stays the default.
  const rLow = spec.rLow ?? 0, rHigh = spec.rHigh ?? 1;
  overCanvas(leds, (q, c) => {
    let best = 0;
    for (const n of live) {
      // the long note is the one that is held, so it leaves slowly and lingers
      const r0 = n.rank === 2 ? Math.pow(n.a, slow) : n.a;
      const r = rLow + (rHigh - rLow) * r0;
      const d = Math.abs(c.rad - r);
      // the long note is told apart by how slowly it travels and how long it
      // lasts, not by being the only one bright enough to see
      if (d < w) best = Math.max(best, (1 - d / w) * (1 - 0.75 * n.a) * (n.rank === 2 ? 1 : 0.9));
    }
    if (best > 0) { q.hue = hue; q.sat = Math.max(q.sat, 0.8); lift(q, amt * best); }
  });
}

/** A tick that walks round the big circle, one step for every hit.
    This voice plays in every section of the song, so it must stay out of the
    way: a narrow wedge, on the outside only, gone in a fifth of a second. What
    makes it readable is not any one tick but the walk - the step is always the
    same, so the threes roll it a full lap every four bars. */
function spokeLayer(spec, t, leds) {
  const times = spec.times || [], fall = spec.fall ?? 0.19;
  const live = [];
  for (let i = times.length - 1; i >= 0; i--) {
    const dt = t - times[i] / 1000;
    if (dt < 0) continue;
    if (dt > fall) break;                 // in order, so nothing earlier is live
    live.push({ i, k: 1 - dt / fall });
  }
  if (!live.length) return;
  const step = spec.step ?? 1 / 12, wedge = spec.wedge ?? 0.045;
  const inner = spec.inner ?? 0.58, hue = spec.hue ?? 0.31;
  const amt = spec.amount ?? 0.85, glow = spec.glow ?? 0.3;
  overCanvas(leds, (q, c) => {
    if (c.rad < inner) return;            // never the middle: this is a rim tick
    let best = 0;
    for (const h of live) {
      const a = (h.i * step) % 1;
      let d = Math.abs(c.ang - a);
      if (d > 0.5) d = 1 - d;             // the circle joins up
      if (d < wedge) best = Math.max(best, (1 - d / wedge) * h.k);
    }
    if (best <= 0) return;
    q.hue = hue; q.sat = Math.max(q.sat, 0.85);
    lift(q, amt * best * best + glow * best * 0.25);
  });
}

/** A few hits that complete one thing.
    Each run opens at its own angle and every hit paints the next slice of a
    circle; the slices already painted stay up, dimmed, so the thing can be
    seen being built. The hit that closes the circle lights all of it at once,
    and only then does the whole figure fade. */
function arcRunLayer(spec, t, leds) {
  const hits = spec.hits || [];
  const fall = spec.fall ?? 0.55, close = spec.close ?? 1.0;
  let start = -1, now = -1;
  for (let i = hits.length - 1; i >= 0; i--) {
    if (hits[i][0] / 1000 > t) continue;
    if (now < 0) now = i;
    if (hits[i][1] === 0) { start = i; break; }   // the hit that opened this run
  }
  if (now < 0 || start < 0) return;
  const n = hits[start][2], done = hits[now][1];
  const since = t - hits[now][0] / 1000;
  const whole = done === n - 1;                   // the circle has just closed
  const life = whole ? close : fall + 0.6;
  if (since > life) return;
  const fade = 1 - since / life, fresh = 1 - Math.min(1, since / fall);
  const a0 = hash01(start, 71);
  const band = spec.band ?? 0.17, R = spec.rad ?? 0.74;
  const hue = spec.hue ?? 0.79, amt = spec.amount ?? 0.9, dim = spec.dim ?? 0.45;
  overCanvas(leds, (q, c) => {
    const dr = Math.abs(c.rad - R);
    if (dr > band) return;
    let u = (c.ang - a0) % 1; if (u < 0) u += 1;
    const j = Math.floor(u * n);
    let k;
    if (whole) k = 1;
    else if (j < done) k = dim;
    else if (j === done) k = dim + (1 - dim) * fresh;
    else return;                                  // this slice is not painted yet
    q.hue = hue; q.sat = Math.max(q.sat, 0.7);
    lift(q, amt * k * (1 - dr / band) * fade);
  });
}

/** A wave travelling round the big circle, carried by whole d1 rings.
    The same walk as a snake, but nothing switches on: each ring's brightness is
    a smooth function of how far behind the head it is, so the wave arrives at a
    ring, swells and leaves, and the band is several rings wide rather than one
    lit and the rest held. The head also eases in over `riseSec` instead of
    appearing, which is what made the stepped version feel like a series of
    entrances.

    The first ring lights on the FIRST event of the loop, not the fourth: the
    head is at floor((n - 1) / every), so one event is already a head and the
    step comes every `every` events after it. Counting plain n / every left the
    opening of every loop dark until the fourth note, which read as the wave
    coming in late. */
function ringWaveLayer(spec, t, leds) {
  const loop = spec.loopSec ?? 16, phase = spec.phaseSec ?? 0.142;
  const k = Math.floor((t - phase) / loop);
  if (k < 0) return;
  const start = phase + k * loop, every = spec.every ?? 4;
  let n = 0, lastStepAt = start;
  for (const ms of spec.events || []) {
    const s = ms / 1000;
    if (s < start) continue;
    if (s > t) break;
    n++;
    if ((n - 1) % every === 0) lastStepAt = s;     // when this head arrived
  }
  if (n < 1) return;
  const step = Math.floor((n - 1) / every);        // 0 on the first event
  const first = Math.floor(hash01(k, 17) * 12) % 12;
  const tail = spec.tail ?? 4;                     // how many rings the wave covers
  const amt = spec.amount ?? 0.8, rise = spec.riseSec ?? 0.35;
  const ease = Math.min(1, Math.max(0, (t - lastStepAt) / Math.max(0.001, rise)));
  const headK = ease * ease * (3 - 2 * ease);      // the head swells in
  for (let j = 0; j <= Math.min(step, tail); j++) {
    const r = (((first + step - j) % 12) + 12) % 12;
    // a cosine shoulder: full at the head, nothing at the far edge of the band
    let kk = Math.cos((j / (tail + 1)) * Math.PI / 2);
    kk *= kk;
    if (j === 0) kk *= headK;
    const v = amt * kk;
    if (v <= 0.002) continue;
    const px = leds[r];
    // Lighting a whole d1 ring is 144 pixels at once, and a band of five is 720
    // of 1728 - which is why it took the picture over however quiet it was told
    // to be. At `scale: small` the wave keeps its walk and its shape but carries
    // ONE small ring at each step, a twelfth of the light, and that small ring
    // also advances, so the path spirals instead of flashing whole blocks.
    const small = spec.scale === 'small';
    const from = small ? (((step - j) % 12) + 12) % 12 : 0;
    const to = small ? from + 1 : 12;
    for (let ring = from; ring < to; ring++) {
      for (let p = 0; p < 12; p++) {
        const q = px[ring * 12 + p];
        q.sat = Math.min(q.sat, spec.sat ?? 0.15); // nearly white, not stark white
        q.val = clamp01(q.val + v * (1 - q.val));  // lift, so it blends in
      }
    }
  }
}

/** The lead, written in what the rings can actually address.
    The lead as it stands is a line graph - across is time through the loop, up
    is pitch - and nothing on the rings has an "across" or an "up": an effect can
    only ask a pixel its position in a segment. So both axes move to things that
    do exist. Pitch becomes depth on the `rad` segment, which runs 0 at the pixels
    nearest the middle of the installation to 1 at the outermost, so a low note
    sits deep inside and a high note out at the rim. Time through the loop becomes
    which d1 ring: twelve rings over sixteen seconds, so each ring owns 1.33 s of
    the phrase and the melody writes itself around the installation. A ring holds
    the last note it was given and fades, which is what kept the drawn line
    readable. Nothing is invented; the two axes are only re-housed. */
let RAD_POS = null;
function leadRadLayer(spec, t, leds) {
  if (!RAD_POS) RAD_POS = segRelPos('rad');
  if (!RAD_POS) return;                              // segments not loaded yet
  const loop = spec.loopSec ?? 16, phase = spec.phaseSec ?? 0.142;
  const from = (spec.fromMs ?? 0) / 1000;
  if (t < from) return;
  const k = Math.floor((t - phase) / loop);
  if (k < 0) return;
  const start = phase + k * loop, hold = spec.holdSec ?? 6;
  const live = new Array(12).fill(null);
  for (const [ms, p] of spec.notes || []) {
    const nt = ms / 1000;
    if (nt < start) continue;
    if (nt > t) break;                               // the list is in order
    const fade = 1 - (t - nt) / hold;
    if (fade <= 0) continue;
    const r = Math.min(11, Math.floor(((nt - start) / loop) * 12));
    live[r] = { p, fade };                           // each ring keeps its latest
  }
  const w = spec.width ?? 0.16, amt = spec.amount ?? 0.85;
  const hue = spec.hue ?? 0.52, sat = spec.sat ?? 0.8;
  for (let r = 0; r < 12; r++) {
    const n = live[r];
    if (!n) continue;
    const px = leds[r];
    for (let i = 0; i < px.length; i++) {
      const rp = RAD_POS[i];
      if (rp == null) continue;
      const d = Math.abs(rp - n.p);
      if (d > w) continue;
      const q = px[i];
      q.hue = hue; q.sat = Math.max(q.sat, sat);
      lift(q, amt * (1 - d / w) * n.fade);
    }
  }
}

/** Halo: one round band of light, at the distance between the two voices.
    The lead draws the melody as a line graph and keeps six seconds of it on
    screen, so when the melody does not move - and B3 is held more than half this
    song - the line stops being a line and becomes a smear that grows rightward
    until the loop wipes it. It fills because it accumulates a drawing of
    something standing still.

    This shows the one thing that does move. The melody and the pipe are two
    voices of the same harmony: 43% of the time the melody is simply the bass's
    root two octaves up, so showing its absolute pitch repeats what the pipe
    already says. The INTERVAL between them does not repeat it - the bass can move
    while the melody holds, and the distance jumps without anything else in the
    picture changing.

    Radius is that distance, ordered by tension rather than by semitones: an
    octave sits deep and quiet in the middle, a fifth opens a third of the way
    out, a major seventh is nearly at the rim. Ordering by tension also avoids the
    wrap - 11 semitones and 0 are next to each other as numbers but as far apart
    as intervals get.

    Round and symmetric for free, because `rad` is measured from the centre of the
    installation: every pixel at the same depth gets the same value, on all twelve
    rings at once. Nothing accumulates, so nothing fills. Where only one of the two
    voices sounds there is no interval to show, and it draws nothing. */
const HALO_TENSION = [                     // by interval class, 0 = closed, 1 = tense
  0.00, 1.00, 0.72, 0.56, 0.48, 0.40, 0.88, 0.33, 0.62, 0.52, 0.76, 0.94,
];
let RAD2_POS = null;
function haloLayer(spec, t, leds) {
  if (!RAD2_POS) RAD2_POS = segRelPos('rad');
  if (!RAD2_POS) return;
  const notes = spec.notes || [], bass = spec.bass || [];
  const lo = spec.lo ?? 35, hi = spec.hi ?? 40;
  const pLo = spec.pitchLo ?? 52, pHi = spec.pitchHi ?? 78.2;
  const glide = spec.glideSec ?? 0.6, steps = 6;
  /** the radius the two voices ask for at one moment, or null if one is missing */
  const want = tt => {
    let bv = null;
    for (const sg of bass) { if (sg[0] / 1000 <= tt && tt <= sg[1] / 1000) { bv = sg[2]; break; } }
    if (bv == null) return null;
    let mv = null;
    for (let i = notes.length - 1; i >= 0; i--) {
      const nt = notes[i][0] / 1000;
      if (nt > tt) continue;
      if (tt - nt > 0.4) break;
      mv = pLo + notes[i][1] * (pHi - pLo); break;
    }
    if (mv == null) return null;
    let iv = Math.round(mv - bv) % 12; if (iv < 0) iv += 12;
    return HALO_TENSION[iv];
  };
  // A relationship does not stop existing because the pitch tracker lost the
  // note for a fifth of a second. In Lead in the melody is full of small gaps -
  // measured there, both voices are present only a fifth of the time - and
  // asking for both at this instant made the halo strobe. So each sample looks
  // BACK up to `hold` seconds for the most recent moment when both were
  // sounding, and only a gap longer than that puts it out.
  const hold = spec.holdSec ?? 1.6;
  const lookBack = tt => {
    for (let k = 0; k <= 16; k++) {
      const v = want(tt - hold * k / 16);
      if (v != null) return { v, age: hold * k / 16 };
    }
    return null;
  };
  let sum = 0, n = 0, newest = null;
  for (let k = 0; k < steps; k++) {
    const r = lookBack(t - glide * k / steps);
    if (!r) continue;
    if (newest === null) newest = r.age;
    sum += r.v; n++;
  }
  if (!n) return;                          // a long silence: nothing to show
  const tension = sum / n;
  // and the amplitude follows how stale the reading is, not how many samples
  // happened to land - counting samples was the other half of the flicker
  const freshness = 1 - Math.min(1, (newest ?? 0) / hold);
  const rLow = spec.rLow ?? 0.14, rHigh = spec.rHigh ?? 0.9;
  const r0 = rLow + (rHigh - rLow) * tension;
  const breathSec = spec.breathSec ?? 8;
  const breath = 1 - (spec.breath ?? 0.25) * (0.5 - 0.5 * Math.cos(2 * Math.PI * t / breathSec));
  const half = spec.half ?? 0.17;
  const amt = (spec.amount ?? 0.8) * breath * (0.35 + 0.65 * freshness);
  const hue = spec.hue ?? 0.52, sat = spec.sat ?? 0.7;
  // `rad` hardly varies inside a small ring and jumps between them - ring 3 spans
  // 0.00-0.17, ring 0 spans 0.30-0.47 - so a narrow band does not pick an arc, it
  // picks two or three whole small rings. Move the radius and those rings switch
  // out while others switch in, which is the flicker: nothing travels, the set
  // just changes. A soft skirt fixes it. The core stays narrow so the band still
  // reads as a band, but the falloff reaches much further, so a ring on the way
  // out fades instead of vanishing and the whole thing moves.
  const core = spec.core ?? 0.11, skirt = spec.skirt ?? 0.34;
  for (let r = 0; r < 12; r++) {
    const px = leds[r];
    for (let i = 0; i < px.length; i++) {
      const rp = RAD2_POS[i];
      if (rp == null) continue;
      const d = Math.abs(rp - r0);
      if (d > skirt) continue;
      const k = d <= core ? 1 : Math.pow(Math.cos(((d - core) / (skirt - core)) * Math.PI / 2), 2);
      const q = px[i];
      q.hue = hue; q.sat = Math.max(q.sat, sat);
      lift(q, amt * k);
    }
  }
}

/** The pipe as a floor that rises, not a line that moves.
    A line is the thinnest thing a picture can hold, and this is the lowest and
    most physical voice in the song - the one that holds everything else up. So
    it stops being a line: everything BELOW the note's height is lit, and the
    note sets where the surface is. That is what "hugging from below" looks like
    when you draw it instead of describing it.

    The movement is sharp because there are only three notes and nothing in
    between except the glide, so the floor sits still and then lifts, clearly, by
    a definite amount. The surface itself is brightest - a lit waterline - and
    the body below it falls away, so you read a volume with an edge rather than a
    wash.

    Colour comes from the gut end: the lowest note is a deep ember red, the
    highest an open amber, so the lift is felt as heat as well as height. The
    hue only moves between 0.99 and 0.07 - a narrow, saturated warm band that
    stays a colour at every brightness, which a dim mid-orange does not. */
function pipeFillLayer(spec, t, leds) {
  const segs = spec.segs || [];
  let i = -1;
  for (let j = segs.length - 1; j >= 0; j--) if (segs[j][0] / 1000 <= t) { i = j; break; }
  if (i < 0) return;
  const cur = segs[i], tail = spec.tail ?? 0.4;
  const over = t - cur[1] / 1000;
  if (over > tail) return;
  const lo = spec.lo ?? 35, hi = spec.hi ?? 40;
  const yLow = spec.yLow ?? 0.86, yHigh = spec.yHigh ?? 0.42;   // surface, bottom .. top
  const norm = m => (m - lo) / Math.max(1, hi - lo);
  const yOf = m => yLow + (yHigh - yLow) * norm(m);
  let y = yOf(cur[2]), q01 = norm(cur[2]);
  const glide = spec.glide ?? 0.28, into = t - cur[0] / 1000;
  if (i > 0 && into < glide) {
    const e = into / glide, k = e * e * (3 - 2 * e);
    y = yOf(segs[i - 1][2]) + (y - yOf(segs[i - 1][2])) * k;
    q01 = norm(segs[i - 1][2]) + (q01 - norm(segs[i - 1][2])) * k;
  }
  const H = rowHeights();
  const fade = over > 0 ? 1 - over / tail : 1;
  const level = cur[3] ?? 1;
  const amt = (spec.amount ?? 0.8) * fade * (0.6 + 0.4 * level);
  const hueLow = spec.hueLow ?? 0.99;
  // the warm band crosses zero: 0.99 -> 0.07 is eight hundredths up through red,
  // not ninety-two back down through green. Unwrap before interpolating or the
  // middle note comes out emerald.
  let hueHigh = spec.hueHigh ?? 0.07;
  if (hueHigh < hueLow) hueHigh += 1;
  const hue = (hueLow + (hueHigh - hueLow) * q01) % 1;
  const sat = spec.sat ?? 0.92;                 // kept high: a warm hue goes muddy without it
  const lip = spec.lip ?? 0.1;                  // how thick the lit waterline is
  const deep = spec.deep ?? 0.3;                // how much is left at the very bottom
  for (let r = 0; r < 12; r++) {
    const px = leds[r], ys = H[r];
    for (let ring = 0; ring < 12; ring++) {
      const d = ys[ring] - y;                   // positive = below the surface
      if (d < -lip) continue;                   // above the waterline: untouched
      let k;
      if (d < 0) k = 1 + d / lip;               // the lip just above the surface
      else k = deep + (1 - deep) * Math.exp(-d * (spec.falloff ?? 3.5));
      const v = amt * k;
      if (v <= 0.004) continue;
      for (let p = 0; p < 12; p++) {
        const qq = px[ring * 12 + p];
        qq.hue = hue; qq.sat = Math.max(qq.sat, sat);
        lift(qq, v);
      }
    }
  }
}

/** The pipe as an embrace that closes in from the rim.
    The floor version was right about the movement and wrong about the shape. A
    waterline is a straight horizontal cut, and the installation has no straight
    anything - it is twelve rings on a circle, each made of twelve more. A flat
    edge slices across that structure at an angle it does not have, so whole small
    rings light on one side of an invisible line and not on the other, and the
    result reads as litter rather than as a thing.

    So the only coordinate used here is `rad`, which is measured from the centre
    of the installation. Everything it draws is therefore concentric by
    construction: there is no direction in it, no up or down, nothing that can
    cut across a ring. The note sets how far IN the light reaches from the outer
    rim - a thin band at the lowest note, a deep one at the highest - so the
    movement you liked is kept exactly, and it arrives as the installation
    closing around you instead of a line crossing it.

    The inner edge is the bright one, because that edge is the one that moves. */
function pipeRingLayer(spec, t, leds) {
  if (!RAD2_POS) RAD2_POS = segRelPos('rad');
  if (!RAD2_POS) return;
  const segs = spec.segs || [];
  let i = -1;
  for (let j = segs.length - 1; j >= 0; j--) if (segs[j][0] / 1000 <= t) { i = j; break; }
  if (i < 0) return;
  const cur = segs[i], tail = spec.tail ?? 0.4;
  const over = t - cur[1] / 1000;
  if (over > tail) return;
  const lo = spec.lo ?? 35, hi = spec.hi ?? 40;
  const norm = m => (m - lo) / Math.max(1, hi - lo);
  let q01 = norm(cur[2]);
  const glide = spec.glide ?? 0.28, into = t - cur[0] / 1000;
  if (i > 0 && into < glide) {
    const e = into / glide, k = e * e * (3 - 2 * e);
    const was = norm(segs[i - 1][2]);
    q01 = was + (q01 - was) * k;
  }
  const thin = spec.thin ?? 0.2, thick = spec.thick ?? 0.66;
  const depth = thin + (thick - thin) * q01;     // how far in the embrace reaches
  const inner = 1 - depth;
  const fade = over > 0 ? 1 - over / tail : 1;
  const level = cur[3] ?? 1;
  const amt = (spec.amount ?? 0.85) * fade * (0.6 + 0.4 * level);
  // take the SHORT way round the hue circle. Adding 1 whenever the end is below
  // the start was right for a warm band crossing zero (0.99 -> 0.07) and wrong
  // for anything that simply descends (0.66 -> 0.58), which it would have sent
  // the long way through red and green.
  const hueLow = spec.hueLow ?? 0.99;
  let dh = ((spec.hueHigh ?? 0.07) - hueLow) % 1;
  if (dh > 0.5) dh -= 1; else if (dh < -0.5) dh += 1;
  const hue = ((hueLow + dh * q01) % 1 + 1) % 1;
  const sat = spec.sat ?? 0.92;
  const edge = spec.edge ?? 0.14;                // the lit leading edge, inward
  for (let r = 0; r < 12; r++) {
    const px = leds[r];
    for (let j = 0; j < px.length; j++) {
      const rp = RAD2_POS[j];
      if (rp == null || rp < inner) continue;
      const fromEdge = rp - inner;               // 0 at the leading edge
      const k = fromEdge < edge
        ? 1                                      // the edge that moves, at full
        : (spec.body ?? 0.45) + (1 - (spec.body ?? 0.45)) *
          Math.exp(-(fromEdge - edge) * (spec.falloff ?? 4));
      const q = px[j];
      q.hue = hue; q.sat = Math.max(q.sat, sat);
      lift(q, amt * k);
    }
  }
}

/** Fill 4 as a quarter turn, for a line that is only just there.
    The arcrun version ends each run by lighting a whole ring at once, which is
    the loudest single thing in the catalogue, spent on one of the quietest
    voices in the song. This keeps the run and throws away the shout: each hit
    turns a small soft wedge one step round every small ring, so a run of four
    takes it all the way round and it is gone. Three pixels at a time instead of
    144, and the figure is still "four, and then it is finished".

    It runs on `centric`, which nothing else in the direction uses - so it is
    reading a part of the installation that is otherwise silent. */
let CENT_POS = null;
function quarterLayer(spec, t, leds) {
  if (!CENT_POS) CENT_POS = segRelPos('centric');
  if (!CENT_POS) return;
  const hits = spec.hits || [], fall = spec.fall ?? 0.5;
  let now = -1;
  for (let i = hits.length - 1; i >= 0; i--) if (hits[i][0] / 1000 <= t) { now = i; break; }
  if (now < 0) return;
  const h = hits[now], since = t - h[0] / 1000;
  if (since > fall) return;
  const k = h[1] ?? 0, n = Math.max(1, h[2] ?? 4);
  const at = (k / n) % 1;                        // one step round per hit of the run
  const wedge = spec.wedge ?? 0.1, amt = spec.amount ?? 0.5;
  const hue = spec.hue ?? 0.79, sat = spec.sat ?? 0.6;
  const e = Math.pow(1 - since / fall, 1.6);     // it lets go quickly; it is a tap
  for (let r = 0; r < 12; r++) {
    const px = leds[r];
    for (let i = 0; i < px.length; i++) {
      const rp = CENT_POS[i];
      if (rp == null) continue;
      let dd = Math.abs(rp - at);
      if (dd > 0.5) dd = 1 - dd;                 // the small ring closes up
      if (dd > wedge) continue;
      const q = px[i];
      q.hue = hue; q.sat = Math.max(q.sat, sat);
      lift(q, amt * (1 - dd / wedge) * e);
    }
  }
}

/** Sweep: the room lit from one side, and the side turns.
    The bloom's territory is the texture inside the small rings, running all the
    way through. This holds that place with the opposite idea: instead of 144
    flowers each doing their own thing, there is ONE thing - a soft wave on
    `updown`, the segment that gives every pixel the direction it faces in
    space. All the pixels pointing the same way light together, so what you see
    is the whole installation lit from one side, and that side turning slowly.

    It cannot clutter, because it is a single gradient over the room rather than
    a pattern repeated in every ring, and it is one snake on one segment. */
let UPDOWN_POS = null;
function sweepLayer(spec, t, leds) {
  if (!UPDOWN_POS) UPDOWN_POS = segRelPos('updown');
  if (!UPDOWN_POS) return;
  const barSec = spec.barSec ?? 2, bars = spec.bars ?? 8;
  const head = (t / (barSec * bars)) % 1;
  const tail = spec.tail ?? 0.42, amt = spec.amount ?? 0.6;
  const hue = spec.hue ?? 0.45, sat = spec.sat ?? 0.7;
  for (let r = 0; r < 12; r++) {
    const px = leds[r];
    for (let i = 0; i < px.length; i++) {
      const rp = UPDOWN_POS[i];
      if (rp == null) continue;
      let d = head - rp;
      if (d < 0) d += 1;                         // round the clock
      if (d > tail) continue;
      const u = 1 - d / tail;
      const q = px[i];
      q.hue = hue; q.sat = Math.max(q.sat, sat);
      lift(q, amt * Math.sin(Math.PI * u));      // nothing at either edge
    }
  }
}

/** Bloom: twelve flowers opening and closing, on every ring.
    The trick is the `arc` segment. Its relPos is min(p, 12 - p) / 7, so pixel 0
    and pixel 12 both sit at 0, pixels 1 and 11 both at 1/7, 2 and 10 at 2/7, out
    to pixel 6 at 6/7. The segment is MIRRORED. So a snake whose head runs 0 to 1
    does not travel round the small ring - it opens outward from pixel 0 in both
    directions at once and closes again. That is a pair of wings, or a petal
    opening, and because `arc` gives every small ring the same values it happens
    in all twelve of them together: twelve flowers per d1 ring, 144 in the room.

    Nothing is switched on. The light inside the snake is a sine that is zero at
    both ends, so a flower swells and recedes with no edge anywhere, and the whole
    thing is locked to the bar, which is what keeps it familiar rather than busy.

    `scatter` is the one loose thread: each d1 ring's opening is pushed out of
    step by frac(r * 0.618) of a cycle. The golden ratio spreads the twelve
    offsets instead of lining them up, so the blooms ripple round the installation
    at their own times rather than pulsing as one - random to watch, exact
    underneath. (The repo's own note: offset the HEAD per ring, not the phase.) */
let ARC_POS = null;
function bloomLayer(spec, t, leds) {
  if (!ARC_POS) ARC_POS = segRelPos('arc');
  if (!ARC_POS) return;
  const barSec = spec.barSec ?? 2, bars = spec.bars ?? 1;
  const cycle = barSec * bars;
  const tail = spec.tail ?? 0.33, amt = spec.amount ?? 0.9;
  const hue = spec.hue ?? 0.45, sat = spec.sat ?? 0.85;
  const scatter = spec.scatter ?? 0;
  const maxRel = 6 / 7;                          // arc never reaches 1
  // Two things made this read as grain rather than as flowers: skipping small
  // rings left holes in a fixed-ish pattern, and a narrow window lit two or
  // three isolated pixels per ring. Both are gaps. With `tail` at 1 the window
  // covers the whole of `arc`, so every pixel carries a value and what travels
  // is a smooth hump of brightness rather than a lit edge - continuous
  // everywhere, bright nowhere in particular. Keeping it quiet is then the
  // amplitude's job, which is what amplitude is for.
  const every = Math.max(1, spec.every ?? 1);
  for (let r = 0; r < 12; r++) {
    const off = scatter * ((r * 0.618033988749895) % 1);
    const head = (((t / cycle) + off) % 1) * maxRel;
    const px = leds[r];
    for (let i = 0; i < px.length; i++) {
      if (every > 1 && (((i / 12) | 0) + r) % every !== 0) continue;
      const rp = ARC_POS[i];
      if (rp == null) continue;
      // the renderer's own snake test, cyclic, written out
      let d = head - rp;
      if (d < 0) d += maxRel;                    // the window wraps
      if (d > tail * maxRel) continue;
      const u = 1 - d / (tail * maxRel);         // 0 at the tail, 1 at the head
      const k = Math.sin(Math.PI * u);           // zero at both ends: no edge
      const q = px[i];
      q.hue = hue; q.sat = Math.max(q.sat, sat);
      lift(q, amt * k);
    }
  }
}

/** The pipe, kept as the horizontal bar it is, but made of whole small rings.
    A small ring is lit when its own height in the installation is near the note's
    line - its ABSOLUTE height, not its clock position inside its own d1 ring. That
    distinction is the whole thing: a d1 ring at the top of the big circle needs its
    lowest small rings to reach the line, and one at the bottom needs its highest,
    so every d1 ring picks a different pair. Choosing by clock position instead
    scatters twelve little rows around the picture and no bar appears.

    On the rings this costs nothing extra, because each d1 ring already has its own
    sequence: the line is one snake per ring on `ind`, each with its own head. The
    heights are fixed by where the rings hang, so they are worked out once when the
    song is compiled. */
let ROW_Y = null;
function rowHeights() {
  if (ROW_Y) return ROW_Y;
  const C = canvasPos();
  ROW_Y = [];
  for (let r = 0; r < 12; r++) {
    const ys = [];
    for (let ring = 0; ring < 12; ring++) {
      let sum = 0;
      for (let p = 0; p < 12; p++) sum += C[r][ring * 12 + p].y;
      ys.push(sum / 12);                       // where this small ring sits
    }
    ROW_Y.push(ys);
  }
  return ROW_Y;
}
function pipeRowLayer(spec, t, leds) {
  const segs = spec.segs || [];
  let i = -1;
  for (let j = segs.length - 1; j >= 0; j--) if (segs[j][0] / 1000 <= t) { i = j; break; }
  if (i < 0) return;
  const cur = segs[i], tail = spec.tail ?? 0.4;
  const over = t - cur[1] / 1000;
  if (over > tail) return;
  const lo = spec.lo ?? 35, hi = spec.hi ?? 40;
  const yLow = spec.yLow ?? 0.82, yHigh = spec.yHigh ?? 0.46;   // bottom .. upper
  const yOf = m => yLow + (yHigh - yLow) * ((m - lo) / Math.max(1, hi - lo));
  let y = yOf(cur[2]);
  const glide = spec.glide ?? 0.35, into = t - cur[0] / 1000;
  if (i > 0 && into < glide) {                 // it slides, it does not jump
    const e = into / glide, k = e * e * (3 - 2 * e);
    const was = yOf(segs[i - 1][2]);
    y = was + (y - was) * k;
  }
  const H = rowHeights(), half = spec.half ?? 0.1;
  const fade = over > 0 ? 1 - over / tail : 1;
  const level = cur[3] ?? 1;
  const amt = spec.amount ?? 0.85, hue = spec.hue ?? 0.58, sat = spec.sat ?? 0.5;
  for (let r = 0; r < 12; r++) {
    const px = leds[r], ys = H[r];
    for (let ring = 0; ring < 12; ring++) {
      const d = Math.abs(ys[ring] - y);
      if (d > half) continue;
      const k = 1 - d / half;                  // soft at the edges of the bar
      const v = amt * k * fade * (0.55 + 0.45 * level);
      for (let p = 0; p < 12; p++) {
        const q = px[ring * 12 + p];
        q.hue = hue; q.sat = Math.max(q.sat, sat);
        lift(q, v);
      }
    }
  }
}

/** The hollow pipe underneath the song.
    One low voice holds three notes and almost nothing else, from Lead in to
    the end. It is drawn as what it sounds like: a straight tube lying across
    the picture and seen from the side, so the two walls of it are lit and the
    hollow inside is not. The height of the tube is the note - the lowest one
    lies near the bottom, hugging the picture from below - and it slides
    between the three rather than jumping, because the sound slides too. */
function tubeLine(spec, t, leds) {
  const segs = spec.segs || [];
  let i = -1;
  for (let j = segs.length - 1; j >= 0; j--) if (segs[j][0] / 1000 <= t) { i = j; break; }
  if (i < 0) return;
  const cur = segs[i], tail = spec.tail ?? 0.4;
  const over = t - cur[1] / 1000;          // how long since the note let go
  if (over > tail) return;                 // nothing is sounding down there
  const lo = spec.lo ?? 35, hi = spec.hi ?? 40;
  const yLow = spec.yLow ?? 0.82, yHigh = spec.yHigh ?? 0.46;
  const yOf = m => yLow + (yHigh - yLow) * ((m - lo) / Math.max(1, hi - lo));
  let y = yOf(cur[2]);
  const glide = spec.glide ?? 0.35, into = t - cur[0] / 1000;
  if (i > 0 && into < glide) {
    const e = into / glide, k = e * e * (3 - 2 * e);     // ease in and out
    const was = yOf(segs[i - 1][2]);
    y = was + (y - was) * k;
  }
  const half = spec.half ?? 0.085, wall = spec.wall ?? 0.024;
  const amt = spec.amount ?? 0.46, inside = spec.inside ?? 0.1;
  const hue = spec.hue ?? 0.58, sat = spec.sat ?? 0.5;
  const fade = over > 0 ? 1 - over / tail : 1;
  const level = cur[3] ?? 1;
  overCanvas(leds, (q, c) => {
    const d = Math.abs(c.y - y);
    if (d > half) return;
    // a soft rail along each wall, nearly nothing in the bore between them
    const k = d > half - wall
      ? Math.sin(Math.PI * ((d - (half - wall)) / wall))
      : inside;
    if (k <= 0) return;
    q.hue = hue; q.sat = Math.max(q.sat, sat);
    lift(q, amt * k * fade * (0.6 + 0.4 * level));
  });
}

/** Where a ray leaves the picture: a line is a chord, edge to edge. */
function exitPoint(x, y, ang) {
  const dx = Math.cos(ang), dy = Math.sin(ang);
  let k = Infinity;
  if (dx > 1e-6) k = Math.min(k, (1 - x) / dx); else if (dx < -1e-6) k = Math.min(k, -x / dx);
  if (dy > 1e-6) k = Math.min(k, (1 - y) / dy); else if (dy < -1e-6) k = Math.min(k, -y / dy);
  if (!isFinite(k)) k = 0;
  return { x: clamp01(x + k * dx), y: clamp01(y + k * dy) };
}
/** A point on the rim of the picture, u walking once round the perimeter. */
function edgePoint(u) {
  const v = (u % 1 + 1) % 1, q = v * 4, f = q % 1;
  if (q < 1) return { x: f, y: 0 };
  if (q < 2) return { x: 1, y: f };
  if (q < 3) return { x: 1 - f, y: 1 };
  return { x: 0, y: 1 - f };
}

/** The stab chain.
    A run of stabs draws ONE straight line right across the picture, a step per
    stab. When the run is done the line stays where it is and the next run sets
    off from the point it ended on, heading somewhere else - so the lines chain
    into a path that closes areas as it goes. At the start of every loop the
    whole path is wiped and a new one begins from a new place on the rim. */
function chainLine(spec, t, leds) {
  const loop = spec.loopSec ?? 16, phase = spec.phaseSec ?? 0.142;
  const per = Math.max(1, spec.per ?? 7);
  const k = Math.floor((t - phase) / loop);
  if (k < 0) return;
  const start = phase + k * loop;
  const times = spec.times || [];
  // the first stab of this loop, and how many have landed since
  let i0 = -1, n = 0;
  for (let j = 0; j < times.length; j++) {
    const s = times[j] / 1000;
    if (s < start) continue;
    if (s > t) break;
    if (i0 < 0) i0 = j;
    n++;
  }
  if (n < 1) return;
  const lines = Math.ceil(n / per);
  // The tip flies: a line is handed the stretch of time between the stab that
  // opened it and the stab that will close it, and crosses the picture evenly
  // over that stretch. Inside one line the speed never changes - it does not
  // lurch a seventh forward on each stab and then wait for the next.
  const g = lines - 1;
  const t0 = times[i0 + g * per] / 1000;
  const after = times[i0 + (g + 1) * per];
  const span = after != null ? after / 1000 - t0
    : per * ((times[i0 + n - 1] - times[i0]) / 1000) / Math.max(1, n - 1);
  const grown = span > 0 ? clamp01((t - t0) / span) : 1;

  let p = edgePoint(hash01(k, 101));
  const segs = [];
  for (let g = 0; g < lines; g++) {
    // every line starts on the rim, so its heading is taken from the direction
    // of the middle and thrown off it at random: that keeps the line inside the
    // picture and still lands it somewhere unexpected on the far side
    const mid = Math.atan2(0.5 - p.y, 0.5 - p.x);
    const throwOff = (hash01(k * 97 + g, 307) - 0.5) * 2 * (spec.spread ?? 1.05);
    let ang = mid + throwOff;
    let e = exitPoint(p.x, p.y, ang);
    // a heading that grazes the corner it started from draws nothing: straighten it
    if (Math.hypot(e.x - p.x, e.y - p.y) < 0.3) { ang = mid + throwOff * 0.25; e = exitPoint(p.x, p.y, ang); }
    const last = g === lines - 1, f = last ? grown : 1;
    segs.push({ ax: p.x, ay: p.y, bx: p.x + (e.x - p.x) * f, by: p.y + (e.y - p.y) * f, last });
    p = e;
  }
  // A drawn line, not a lit band: a hard white core with a thin coloured glow
  // just outside it. The core is narrow enough that a pixel either belongs to
  // the line or does not, which is what makes it read as a line at all.
  const w = spec.width ?? 0.014, glow = spec.glow ?? 0.045;
  const amt = spec.amount ?? 0.95, glowAmt = spec.glowAmount ?? 0.3;
  const hue = spec.hue ?? 0.52, dim = spec.dim ?? 0.72;
  overCanvas(leds, (q, c) => {
    let core = 0, halo = 0;
    for (const sg of segs) {
      const vx = sg.bx - sg.ax, vy = sg.by - sg.ay, L = vx * vx + vy * vy;
      const u = L ? clamp01(((c.x - sg.ax) * vx + (c.y - sg.ay) * vy) / L) : 0;
      const d = Math.hypot(c.x - (sg.ax + u * vx), c.y - (sg.ay + u * vy));
      const age = sg.last ? 1 : dim;
      if (d < w) core = Math.max(core, (1 - (d / w) * (d / w)) * age);
      else if (d < glow) halo = Math.max(halo, (1 - (d - w) / (glow - w)) * age);
    }
    if (core > 0) { q.hue = hue; q.sat = clamp01(1 - core); lift(q, amt * core); }
    else if (halo > 0) { q.hue = hue; q.sat = 1; lift(q, glowAmt * halo * halo); }
  });
}

/** The lead line draws the melody.
    Each note of the lead gets a point: how far through the loop it falls sets
    its place across the picture, and how high the note is sets its height. The
    line joins them in order and closes the area behind it, so what you see is
    the shape of the phrase. At every loop start it is wiped and begins again. */
function leadLine(spec, ch, t, leds) {
  const from = (spec.fromMs ?? 0) / 1000;
  if (t < from) return;                       // the lead has not entered yet
  const loop = spec.loopSec ?? 16, phase = spec.phaseSec ?? 0.142;
  const k = Math.floor((t - phase) / loop);
  if (k < 0) return;
  const start = phase + k * loop;
  const notes = spec.notes || [];
  const pts = [];
  for (const [ms, p] of notes) {
    const nt = ms / 1000;
    if (nt < start || nt > t) continue;
    pts.push({ x: 0.06 + 0.88 * ((nt - start) / loop), y: 0.92 - 0.84 * p, t: nt });
  }
  if (pts.length < 2) return;
  const w = spec.width ?? 0.055, amt = spec.amount ?? 0.75;
  const hue = spec.hue ?? 0.52, hold = spec.holdSec ?? 8;
  const segs = [];
  for (let j = 1; j < pts.length; j++) {
    segs.push({ a: pts[j - 1], b: pts[j], fade: clamp01(1 - (t - pts[j].t) / hold) });
  }
  overCanvas(leds, (q, c) => {
    let best = 0;
    for (const sg of segs) {
      if (sg.fade <= 0) continue;
      const vx = sg.b.x - sg.a.x, vy = sg.b.y - sg.a.y;
      const L = vx * vx + vy * vy;
      const u = L ? clamp01(((c.x - sg.a.x) * vx + (c.y - sg.a.y) * vy) / L) : 0;
      const d = Math.hypot(c.x - (sg.a.x + u * vx), c.y - (sg.a.y + u * vy));
      if (d < w) best = Math.max(best, (1 - d / w) * sg.fade);
    }
    if (best > 0) { q.hue = hue; q.sat = 1; lift(q, amt * best); }
  });
}

/** A one-shot at a point of interest. */
function cueLayer(cue, t, leds) {
  const dt = t - cue.ms / 1000;
  const dur = (cue.durMs ?? 700) / 1000;
  if (dt < 0 || dt > dur) return;
  const e = 1 - dt / dur;
  const hue = cue.hue ?? 0.08, amt = cue.amount ?? 1;
  if (cue.effect === 'flash') {
    for (const px of leds) for (const q of px) { q.sat = Math.min(q.sat, 1 - e); q.val = clamp01(q.val + amt * e * (1 - q.val)); }
  } else if (cue.effect === 'bloom') {
    // a wavefront that leaves the middle rings and travels out to the edges
    const front = (1 - e) * 7;
    for (let r = 0; r < 12; r++) {
      const d = Math.abs(r - 5.5);
      const k = amt * Math.max(0, 1 - Math.abs(d - front) / 1.8) * (0.4 + 0.6 * e);
      if (k <= 0) continue;
      for (const q of leds[r]) { q.hue = hue; q.sat = 1; q.val = clamp01(q.val + k * (1 - q.val)); }
    }
  } else if (cue.effect === 'sweep') {
    // one ring at a time, left to right across the installation
    const r = Math.min(11, Math.floor((1 - e) * 12));
    for (const q of leds[r]) { q.hue = hue; q.sat = 1; q.val = 1; }
  } else if (cue.effect === 'strobe') {
    const on = Math.floor(dt / ((cue.periodMs ?? 90) / 1000)) % 2 === 0;
    if (on) for (const px of leds) for (const q of px) { q.sat = 0; q.val = 1; }
  } else if (cue.effect === 'blackout') {
    for (const px of leds) for (const q of px) q.val *= 1 - amt * e;
  } else { canvasCue(cue, dt, dur, e, leds); }
}

/** The gestures that treat the whole picture as one surface. */
function canvasCue(cue, dt, dur, e, leds) {
  const amt = cue.amount ?? 1, hue = cue.hue ?? 0.08;
  const u = 1 - e;                                   // 0 at the hit, 1 at the end
  if (cue.effect === 'rain') {
    // Water running down a window, not a bar crossing it. The front sits at a
    // different height in every column and each column runs at its own speed,
    // so the edge is ragged and the sheet arrives in rivulets. What it has
    // passed is left cleaner than it found it.
    const band = cue.band ?? 0.16, mist = cue.mist ?? 0.1;
    const wob = cue.wobble ?? 0.13, vary = cue.vary ?? 0.35;
    const base = -band + u * (1 + 2 * band);
    overCanvas(leds, (q, c) => {
      // three waves of different length give an edge that never repeats
      const ripple = Math.sin(c.x * 11.0 + 0.7) * 0.5
                   + Math.sin(c.x * 23.0 + 2.1) * 0.33
                   + Math.sin(c.x * 41.0 + 4.3) * 0.17;
      const lane = hash01(Math.round(c.x * 47), 3);          // this column's own speed
      const front = base * (1 + vary * (lane - 0.5)) + wob * ripple;
      const w = band * (0.55 + 0.9 * hash01(Math.round(c.x * 53), 9));
      if (c.y < front - w) {                                  // washed already
        q.val *= 1 - (cue.wipe ?? 0.55);
        const drip = hash01(Math.round(c.x * 613), Math.round(c.y * 617));
        if (drip > 0.93) lift(q, amt * 0.45 * clamp01(1 - (front - c.y)));
      } else if (c.y <= front) {                              // in the water
        const k = 1 - (front - c.y) / w;
        q.sat = clamp01(q.sat * 0.35);
        lift(q, amt * k * (0.65 + 0.35 * hash01(Math.round(c.x * 59), 5)));
      }
      if (dt < 0.12) lift(q, mist);                           // breath on the glass
    });
  } else if (cue.effect === 'cross') {
    // one warm wave crossing the picture; dir -1 sends it back the other way
    const dir = cue.dir ?? 1, band = cue.band ?? 0.3;
    const front = dir > 0 ? -band + u * (1 + band) : 1 + band - u * (1 + band);
    overCanvas(leds, (q, c) => {
      const k = Math.max(0, 1 - Math.abs(c.x - front) / band);
      if (k > 0) { lift(q, amt * k); q.hue += (cue.hueShift ?? 0.03) * k; }
    });
  } else if (cue.effect === 'streak') {
    // a single line straight across and gone
    const ang = (cue.angle ?? 0.15) * 6.283185, w = cue.width ?? 0.06;
    const nx = Math.cos(ang), ny = Math.sin(ang);
    const at = -0.2 + u * 1.4;
    overCanvas(leds, (q, c) => {
      const d = Math.abs((c.x - 0.5) * nx + (c.y - 0.5) * ny - (at - 0.5));
      if (d < w) { q.hue = hue; q.sat = 1; lift(q, amt * (1 - d / w) * e); }
    });
  } else if (cue.effect === 'top') {
    overCanvas(leds, (q, c) => { if (c.y < 0.45) lift(q, amt * e * (1 - c.y / 0.45)); });
  } else if (cue.effect === 'shiver') {
    overCanvas(leds, (q, c) => {
      if (hash01(Math.round(c.x * 331), Math.round(c.y * 337) + Math.floor(dt * 40)) < 0.25 * e) lift(q, amt * 0.8);
    });
  } else if (cue.effect === 'stamp') {
    overCanvas(leds, (q, c) => {
      const d = Math.min(Math.hypot(c.x - 0.18, c.y - 0.5), Math.hypot(c.x - 0.82, c.y - 0.5));
      if (d < 0.2) { q.hue = hue; q.sat = 1; q.val = clamp01(q.val + amt * e); }
    });
  } else if (cue.effect === 'breathe' || cue.effect === 'reset') {
    // the picture draws in towards the middle for a moment and comes back
    const pull = cue.pull ?? 0.55;
    overCanvas(leds, (q, c) => { q.val *= 1 - pull * e * c.rad; });
  } else if (cue.effect === 'dip') {
    overCanvas(leds, q => { q.val *= 1 - 0.5 * e; });
  }
}

function drawRings(t, into) {
  if (!ringLeds) return;
  let ctx, w, ox = 0, oy = 0;
  if (into) {                   // an export frame: the same picture, drawn elsewhere
    ctx = into.ctx; w = into.w; ox = into.x || 0; oy = into.y || 0;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = into.bg || '#07080c';
  } else {
    const c = $('rings'); if (!c) return;
    const dpr = devicePixelRatio || 1;
    w = c.clientWidth || 320;
    if (c.width !== Math.round(w * dpr)) { c.width = c.height = Math.round(w * dpr); }
    ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = getComputedStyle(c).backgroundColor || '#07080c';
  }
  ctx.fillRect(ox, oy, w, w);

  const plan = planOf();
  const i = nSec() ? sectionAt(t) : -1;
  const shot = plan && i >= 0 ? (plan.sections || []).find(x => x.i === i) : null;
  const presetId = shot?.preset ?? (i >= 0 ? P.presets[i] : null);
  const meta = presetMeta(presetId);
  // a section switched off leaves the rings to the streams and the points alone
  const preset = presetId && dirOn('sec', i) ? presetCache.get(presetId) : null;
  if (!into) $('ringNow').textContent = i >= 0
    ? `${P.labels[i] ?? i} · ${meta ? meta.category + ' · ' + meta.name : 'no preset'}${plan ? ' · plan' : ''}`
    : '—';
  if (preset) {
    // the presets are written at 120 BPM; run them at the song's tempo, from the section's start
    const su = (t - bounds[i]) / Math.max(0.001, bounds[i + 1] - bounds[i]);
    const rate = (P.estimatedBpm || 120) / 120 * atStops(shot?.speedStops, su, shot?.speed ?? 1);
    const ms = Math.max(0, (t - bounds[i])) * 1000 * rate;
    const dur = presetDuration(preset) || 30000;
    // chainMs spreads the preset's own clock around the big circle, so a fill
    // that each ring would do on its own runs on from one ring to the next
    const chain = shot?.chainMs ?? 0;
    RING_IDS.forEach((id, r) => renderRing(preset[id], (ms + (chain * r) / 12 + dur) % dur, ringLeds[r]));
    if (shot) {
      // a section is not one still picture: brightness, hue and colour can walk
      // through stops across it, and stepSec holds each value for a whole loop
      // so the section builds a layer at a time instead of sliding
      let u = (t - bounds[i]) / Math.max(0.001, bounds[i + 1] - bounds[i]);
      if (shot.stepSec) {
        const n = Math.max(1, Math.round((bounds[i + 1] - bounds[i]) / shot.stepSec));
        u = Math.min(n - 1, Math.floor(u * n)) / Math.max(1, n - 1);
      }
      const hue = atStops(shot.hueStops ? hueWalk(shot.hueStops) : null, u, shot.hue ?? 0);
      // the section's own staging level: the bed steps back so the rest can be heard
      const bright = atStops(shot.brightStops, u, shot.bright ?? 1) * stageGain('sec', String(i), t);
      const sat = atStops(shot.satStops, u, shot.sat ?? 1);
      if (hue || Math.abs(bright - 1) > 1e-6 || sat !== 1) {
        for (const px of ringLeds) for (const q of px) { q.hue += hue; q.val *= bright; q.sat *= sat; }
      }
    }
  } else {
    ringLeds.forEach(leds => leds.forEach(px => { px.hue = 0; px.sat = 0; px.val = 0; }));
  }

  if (plan) {
    for (const [id, spec] of Object.entries(plan.streams || {})) {
      if (!spec || spec.off) continue;
      // the stab chain is not one stem's doing - it is heard across them, so
      // it carries its own times and needs no channel behind it
      if (!dirOn('stream', id)) continue;
      const sg = staged('stream', id, spec, t);
      if (!sg) continue;
      if (spec.effect === 'chain') { if (streamOn(id)) chainLine(sg, t, ringLeds); continue; }
      const ch = channels?.channels.find(c => c.id === id);
      if (!ch || !streamOn(id)) continue;
      if (spec.effect === 'lead') leadLine(sg, ch, t, ringLeds);
      else if (['glow', 'fill', 'rim', 'scatter', 'warm'].includes(spec.effect)) canvasStream(sg, ch, t, ringLeds);
      else streamLayer(sg, ch, t, ringLeds);
    }
    // the elements sit on top of everything the section and the streams did
    for (const [id, spec] of Object.entries(plan.elements || {})) {
      if (!spec || spec.off || !dirOn('elem', id)) continue;
      const eg = staged('element', id, spec, t);
      if (!eg) continue;
      if (spec.effect === 'chain') chainLine(eg, t, ringLeds);
      else if (spec.effect === 'figure') figureLayer(eg, t, ringLeds);
      else if (spec.effect === 'spoke') spokeLayer(eg, t, ringLeds);
      else if (spec.effect === 'arcrun') arcRunLayer(eg, t, ringLeds);
      else if (spec.effect === 'tube') tubeLine(eg, t, ringLeds);
      else if (spec.effect === 'leadrad') leadRadLayer(eg, t, ringLeds);
      else if (spec.effect === 'ringwave') ringWaveLayer(eg, t, ringLeds);
      else if (spec.effect === 'piperow') pipeRowLayer(eg, t, ringLeds);
      else if (spec.effect === 'pipefill') pipeFillLayer(eg, t, ringLeds);
      else if (spec.effect === 'pipering') pipeRingLayer(eg, t, ringLeds);
      else if (spec.effect === 'bloom') bloomLayer(eg, t, ringLeds);
      else if (spec.effect === 'halo') haloLayer(eg, t, ringLeds);
      else if (spec.effect === 'quarter') quarterLayer(eg, t, ringLeds);
      else if (spec.effect === 'sweep') sweepLayer(eg, t, ringLeds);
    }
    for (const cue of plan.cues || []) {
      if (!dirOn('poi', cue.ms)) continue;
      // two points can share one moment - the cue belongs to the one that
      // carries its own name, so it is staged under that row and no other
      const here = (P.pois || []).filter(x => x.ms === cue.ms);
      const poi = here.find(x => (x.label || x.kind) === cue.label) || here[0];
      const key = String(poi?.label || poi?.kind || '');
      const cg = key ? staged('poi', key, cue, t) : cue;
      if (cg) cueLayer(cg, t, ringLeds);
    }
  }

  const R = w / 2, rad = Math.max(1.2, w / 230);
  for (const { r, index, x, y } of ringPix) {
    const px = ringLeds[r - 1][index];
    if (px.val <= 0.02) continue;
    const [cr, cg, cb] = hsvRgb(px);
    ctx.fillStyle = `rgb(${cr | 0},${cg | 0},${cb | 0})`;
    ctx.beginPath();
    ctx.arc(ox + R + x * R * 0.96, oy + R + y * R * 0.96, rad, 0, 6.2832);
    ctx.fill();
  }
}

/** Paste or drop in a staging plan; it is kept with the project. */
function planDialog() {
  const have = planOf();
  showDialog('Staging plan', `
    <p class="tiny">The plan says which preset each section plays, what every stream's onsets do to the rings,
    and what happens at each point of interest. It is written from the directions in step 6.</p>
    <div class="row" style="margin:8px 0">
      <button id="dirCopy" title="put the whole brief on the clipboard">copy the brief</button>
      <button id="dirSave" title="save the brief as a text file next to the project">save as text…</button>
      <span class="tiny">${countDirections()} of ${directionSlots()} directions written</span>
    </div>
    <textarea id="planText" rows="16" style="width:100%;font-family:ui-monospace,monospace;font-size:11px"
      placeholder='{"version":1,"sections":[],"streams":{},"cues":[]}'>${esc(have ? JSON.stringify(have, null, 1) : '')}</textarea>
    <p class="tiny" id="planMsg"></p>`, [
    { label: 'Close', onClick: () => dlg.close() },
    ...(have ? [{ label: 'Drop the plan', onClick: () => { P.plan = null; markDirty(); dlg.close(); toast('back to the plain presets'); } }] : []),
    { label: 'Use it', primary: true, onClick: async () => {
        let d;
        try { d = JSON.parse($('planText').value); }
        catch (e) { $('planMsg').textContent = `not valid JSON: ${e.message}`; return; }
        if (d.version !== 1) { $('planMsg').textContent = 'the plan needs "version": 1'; return; }
        P.plan = d; markDirty();
        const ids = [...new Set((d.sections || []).map(x => x.preset).filter(Boolean))];
        await ensureRings();
        const missing = ids.filter(id => !presetMeta(id));
        if (missing.length) { $('planMsg').textContent = `no such preset: ${missing.join(', ')}`; P.plan = null; return; }
        await Promise.all(ids.map(getPreset));
        dlg.close();
        if (!previewOn) togglePreview(true);
        toast(`plan: ${(d.sections || []).length} sections · ${Object.keys(d.streams || {}).length} streams · ${(d.cues || []).length} cues`);
      } },
  ]);
  wireBriefButtons();
}

async function togglePreview(on) {
  previewOn = on ?? !previewOn;
  if (previewOn && atStep == null) atStep = 5;
  if (!previewOn && atStep === 5) atStep = null;
  renderWizard();
  $('previewBtn').classList.toggle('on', previewOn);
  $('ringPanel').hidden = !previewOn;
  $('splitter').hidden = !previewOn || !directing;
  if (!previewOn) return;
  try {
    await ensureRings();
    // a plan brings its own presets; without these the rings stay black
    const planIds = [...new Set((planOf()?.sections || []).map(x => x.preset).filter(Boolean))];
    if (planIds.length) await Promise.all(planIds.map(getPreset));
    if (!P.presets.filter(Boolean).length && !planIds.length) await rollPresets({ graded: $('presetGrade').checked });
    else { await Promise.all(P.presets.filter(Boolean).map(getPreset)); renderPresetTable(); }
    drawRings(transport.currentTime);
  } catch (e) {
    toast(`presets: ${e.message}`);
  }
}

// ---------------------------------------------------------------- find more POIs like mine
async function findSimilarDialog() {
  if (!hasSong()) return toast('load a song first');
  const marks = P.pois.filter(p => (p.label || '').trim());
  if (!marks.length) return toast('name a few POIs first — the names are what it looks for');
  const labels = [...new Set(marks.map(p => p.label.trim()))];
  dlgProgress('Looking for more places like these', `${labels.join(', ')} — ${marks.length} examples`);
  try {
    const r = await post('/api/similar', {
      path: P.songPath,
      marks: marks.map(p => ({ label: p.label.trim(), ms: p.ms })),
    });
    const res = r.result || await waitForJob(r.jobId, txt => { const l = $('dlgLog'); if (l) l.textContent = txt; });
    showSuggestions(res);
  } catch (e) {
    showDialog('Search failed', `<div class="log">${esc(e.message)}</div>`, [{ label: 'Close', onClick: () => dlg.close() }]);
  }
}
function showSuggestions(res) {
  const groups = (res.labels || []).filter(g => g.found.length);
  if (!groups.length) return showDialog('Nothing more found',
    '<p>Every place that sounds like your markers is already marked.</p>',
    [{ label: 'Close', onClick: () => dlg.close() }]);
  const body = groups.map(g => `
    <h4 style="margin:12px 0 4px">${esc(g.label)} <span class="tiny">· ${g.examples.length} of yours · ${g.found.length} more</span></h4>
    <div class="list">${g.found.map(f => `
      <label class="sugg"><input type="checkbox" checked data-label="${esc(g.label)}" data-ms="${f.ms}">
        <span class="nm">${fmt(f.ms / 1000)}</span><span class="sc">${(f.score * 100).toFixed(0)}%</span></label>`).join('')}</div>`).join('');
  showDialog('More places that sound the same', `
    <p class="tiny">Each one is matched against the markers you named; a place already marked is left out.
    Untick anything you do not want.</p>${body}`, [
    { label: 'Cancel', onClick: () => dlg.close() },
    { label: 'Add the ticked ones', primary: true, onClick: () => {
        let n = 0;
        $('dlgBody').querySelectorAll('input:checked').forEach(cb => {
          const ms = +cb.dataset.ms;
          if (P.pois.some(p => Math.abs(p.ms - ms) < 300)) return;
          P.pois.push({ ms, label: cb.dataset.label, kind: 'cue', auto: true });
          n++;
        });
        P.pois.sort((a, b) => a.ms - b.ms);
        markDirty(); renderPoiTable(); renderWizard(); dlg.close();
        toast(`${n} points added`);
      } },
  ]);
}

// ---------------------------------------------------------------- now-playing highlight
let nowSec = -1, nowPoi = -1;
const POI_NEAR = 0.6;            // seconds around a POI that count as "on" it
function markNow(t) {
  const si = nSec() ? sectionAt(t) : -1;
  let pi = -1, best = POI_NEAR;
  P.pois.forEach((p, i) => { const d = Math.abs(p.ms / 1000 - t); if (d <= best) { best = d; pi = i; } });
  if (si === nowSec && pi === nowPoi) return;
  nowSec = si; nowPoi = pi;
  paintNow($('tbody'), si, 'sections');
  paintNow($('poiBody'), pi, 'pois');
  paintNow($('presetBody'), si, 'rings');
  $('curSec').textContent = si >= 0
    ? `${P.labels[si] ?? si}${pi >= 0 ? ` · ${P.pois[pi].label || P.pois[pi].kind}` : ''}`
    : '—';
}
function paintNow(tb, idx, tabName) {
  if (!tb) return;
  let row = null;
  const head = $('nowSec');
  if (head) head.textContent = idx >= 0 && idx < nSec() ? `${idx} · ${P.labels[idx] ?? idx}` : '—';
  for (const tr of tb.rows) {
    const on = +tr.dataset.i === idx;
    tr.classList.toggle('now', on);
    if (on) row = tr;
  }
  // keep it in sight while the song plays, but never fight the user's own scrolling
  if (row && !transport.paused && visibleTab() === tabName) {
    const box = row.closest('.side');
    if (box) {
      const rt = row.offsetTop, rb = rt + row.offsetHeight;
      if (rt < box.scrollTop + 24 || rb > box.scrollTop + box.clientHeight - 8)
        box.scrollTo({ top: rt - box.clientHeight / 2, behavior: 'smooth' });
    }
  }
}
const visibleTab = () => $('panelPois').hidden ? 'sections' : 'pois';

// ---------------------------------------------------------------- frame loop
function tick() {
  if (hasSong()) {
    const t = transport.currentTime;
    if (looping && (t < bounds[sel] - 0.05 || t >= bounds[sel + 1])) transport.currentTime = bounds[sel];
    if (stopAt != null) { if (t >= stopAt) { transport.pause(); stopAt = null; } }
    // a solo listen never outlives the playing: stopping it puts the switches back
    if (soloSaved && transport.paused) restoreSolo();
    if (!transport.paused) centerView(false);
    markNow(t);
    if (previewOn) drawRings(t);
    $('time').textContent = fmt(t);
    if (beats.length) {
      const bi = beatIndexAt(t);
      $('barbeat').textContent = `bar ${Math.floor((bi - barOffset()) / 4) + 1} · beat ${((bi - barOffset()) % 4 + 4) % 4 + 1}`;
    } else $('barbeat').textContent = '—';
    const si = sectionAt(t);
    $('curSec').innerHTML = `<span class="chip" style="background:${hue(si)}"></span>${esc(P.labels[si] ?? si)}`;
  }
  drawView(); drawChannels(); drawLane(); drawPoiLane();
  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------- where you were
const SPOT = 'splitter:spot:';
function saveSpot() {
  if (!P.id || !hasSong()) return;
  localStorage.setItem(SPOT + P.id, JSON.stringify({
  tab: shownTab, directing, preview: previewOn, atStep,
    t: +transport.currentTime.toFixed(2), viewStart: +viewStart.toFixed(2), zoomSec,
    sel, selPoi, lanesOpen, ringShare,
  }));
}
async function restoreSpot() {
  if (!P.id) return;
  let d;
  try { d = JSON.parse(localStorage.getItem(SPOT + P.id) || 'null'); } catch { d = null; }
  if (!d) return;
  if (isFinite(d.zoomSec) && d.zoomSec > 0) zoomSec = clamp(d.zoomSec, 1, Math.max(1, DUR));
  if (isFinite(d.viewStart)) viewStart = clamp(d.viewStart, 0, Math.max(0, DUR - zoomSec));
  if (isFinite(d.sel)) { sel = clamp(d.sel, 0, Math.max(0, nSec() - 1)); selEdge = sel + 1; }
  if (isFinite(d.selPoi)) selPoi = Math.min(d.selPoi, P.pois.length - 1);
  if (isFinite(d.t) && d.t > 0) {
    // the song may still be decoding: the playhead only moves once there is a buffer
    for (let i = 0; i < 40 && !transport.buf; i++) await new Promise(r => setTimeout(r, 250));
    // a spot saved at the very end would reopen on a song with nothing left to play
    if (transport.buf) seekTo(d.t >= transport.duration - 1 ? 0 : clamp(d.t, 0, transport.duration - 0.05));
  }
  if (isFinite(d.ringShare)) setRingShare(d.ringShare);
  lanesOpen = !!d.lanesOpen;
  sizeChannels();
  if (isFinite(d.atStep)) atStep = d.atStep;
  if (d.directing) setDirecting(true);
  if (d.tab) showTab(d.tab);
  if (d.preview) togglePreview(true);
  renderTable(); renderPoiTable(); renderStreams();
  toast(`back where you left off — ${fmt(transport.currentTime)}`);
}

// ---------------------------------------------------------------- boot
(async function boot() {
  const th = localStorage.getItem('splitter:theme');
  if (th) { document.documentElement.dataset.theme = th; $('themeBtn').textContent = th === 'dark' ? '☀' : '☾'; }
  setEditing(editing);                 // the button must say which mode it opened in
  renderBudget();
  await refreshState();
  renderTable(); renderPoiTable(); renderWizard(); updateHeader(); showTab('sections');
  wireSplitter(); setRingShare(ringShare); sizeChannels();
  tick();
  // reopen what you had last, otherwise the most recently saved project
  const last = localStorage.getItem('splitter:lastProject');
  const pick = serverState.projects.some(p => p.id === last) ? last : serverState.projects[0]?.id;
  if (pick) {
    try { await openProject(pick); loadSwitches(); loadDirOff(); applyMute(); renderStreams(); toast(`opened “${P.name}”`); restoreSpot(); }
    catch (e) {
      showDialog('Could not open the last project', `<div class="log">${esc(e.message)}</div>
        <p class="tiny">The audio file may have moved. Load it again with step 1.</p>`,
        [{ label: 'Close', onClick: () => dlg.close() },
         { label: 'Load a song', primary: true, onClick: () => songBrowser() }]);
    }
  } else {
    $('wizPop').hidden = false;
  }
  setInterval(() => {
    if (!P.id) return;
    localStorage.setItem('splitter:lastProject', P.id);
    saveSpot();
  }, 2000);
  addEventListener('beforeunload', saveSpot);
})();

// ---------------------------------------------------------------- export video
/* A frame is the rings and almost nothing else. They take 90% of the height; the
   section they belong to stands in the margin as a number and a name, and nothing
   more; the song lies underneath, small, with every mark on it. The frames are
   drawn here and posted one at a time to the server, which hands the folder to
   ffmpeg - so the film runs at the rate it claims to, with the song on it. */
const EXPORT_W = 1440, EXPORT_H = 1080;
let exportStop = false, exporting = false;

function exportFrame(ctx, t) {
  const W = EXPORT_W, H = EXPORT_H;
  const pad = Math.round(H * 0.011), waveH = Math.round(H * 0.07), S = Math.round(H * 0.90);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#07080c'; ctx.fillRect(0, 0, W, H);

  // nothing stands beside the rings, so they sit in the middle of the picture
  drawRings(t, { ctx, w: S, x: Math.round((W - S) / 2), y: pad });
  const i = nSec() ? sectionAt(t) : -1;

  // the song underneath, with its sections, its marks and where we are
  ctx.save();
  ctx.translate(pad, H - pad - waveH);
  const ww = W - pad * 2, hh = waveH, X = s => s / Math.max(0.001, DUR) * ww;
  ctx.fillStyle = '#0c0f16'; ctx.fillRect(0, 0, ww, hh);
  // the sections as a ruler along the top: under the wave they were invisible,
  // because the song is loud all the way through and the wave covered them
  const bar = Math.round(hh * 0.26);
  for (let k = 0; k < nSec(); k++) {
    ctx.fillStyle = hue(k); ctx.globalAlpha = k === i ? 1 : 0.38;
    ctx.fillRect(X(bounds[k]) + 1, 0, Math.max(1, X(bounds[k + 1]) - X(bounds[k]) - 2), bar);
  }
  ctx.globalAlpha = 1;
  ctx.save();
  ctx.translate(0, bar);
  drawWave(ctx, ww, hh - bar, 0, DUR, '#8e9ab3');
  ctx.restore();
  ctx.fillStyle = '#39405a';
  for (const b of bounds) ctx.fillRect(X(b), bar, 1, hh - bar);
  ctx.fillStyle = '#17a66b';
  for (const p of P.pois || []) ctx.fillRect(X(p.ms / 1000), bar, 2, Math.round((hh - bar) * 0.5));
  ctx.fillStyle = '#ffd34d';
  ctx.fillRect(Math.max(0, X(t) - 1.5), 0, 3, hh);
  ctx.restore();
}

/** Draw every frame, post each one, then let ffmpeg make the film. */
async function runExport(from, to, fps, onTick) {
  if (!previewOn || !ringLeds) await togglePreview(true);
  if (!ringLeds) throw new Error('the rings are not ready');
  const job = `${P.id || 'rings'}-${Math.round(from * 1000)}-${Math.round(to * 1000)}`;
  const name = `${P.name || 'rings'} ${fmt(from)}-${fmt(to)}`.replace(/:/g, '.');
  const total = Math.max(1, Math.round((to - from) * fps));
  const c = document.createElement('canvas');
  c.width = EXPORT_W; c.height = EXPORT_H;
  const ctx = c.getContext('2d');
  await post('/api/export/begin', { job });
  const started = performance.now();
  for (let n = 0; n < total; n++) {
    if (exportStop) return null;
    exportFrame(ctx, from + n / fps);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
    await fetch(`/api/export/frame?job=${encodeURIComponent(job)}&n=${n}`, { method: 'POST', body: blob });
    // yielding is what keeps the page alive, but a background tab clamps each
    // yield to a whole second - so it is done rarely enough not to dominate
    if (n % 12 === 0 || n === total - 1) {
      const per = (performance.now() - started) / (n + 1);
      onTick?.(`frame ${n + 1} of ${total} \u00b7 about ${fmtShort(per * (total - n - 1) / 1000)} left`);
      await new Promise(r => setTimeout(r, 0));      // let the page breathe
    }
  }
  onTick?.(`${total} frames drawn \u2014 ffmpeg is encoding\u2026`);
  const r = await post('/api/export/encode', { job, fps, name, audio: P.songPath, startSec: from });
  await waitForJob(r.jobId, txt => onTick?.(`ffmpeg\u2026\n${txt}`));
  return r;
}

function exportDialog() {
  const i = nSec() ? sel : -1;
  const s0 = i >= 0 ? bounds[i] : 0, e0 = i >= 0 ? bounds[i + 1] : DUR;
  showDialog('Export video', `
    <p class="tiny">The rings at 90% of the height, the section in the margin by number and name,
      the song underneath with its marks. ${EXPORT_W}\u00d7${EXPORT_H}, encoded by ffmpeg with the song on it.</p>
    <div class="row" style="margin:8px 0;gap:10px;flex-wrap:wrap;align-items:center">
      <label>from <input id="exFrom" value="${fmt(s0)}" style="width:86px"></label>
      <label>to <input id="exTo" value="${fmt(e0)}" style="width:86px"></label>
      <label>fps <input id="exFps" type="number" value="30" min="5" max="60" style="width:62px"></label>
      <button id="exSec">this section</button>
      <button id="exAll">the whole song</button>
    </div>
    <p class="tiny" id="exMsg"></p>
    <img id="exShot" style="display:none;width:100%;border:1px solid var(--line);border-radius:6px">
    <div class="log" id="dlgLog" style="max-height:110px;white-space:pre-wrap"></div>`, [
    { label: 'Close', onClick: () => { exportStop = true; dlg.close(); } },
    { label: 'One frame to look at', id: 'exShotBtn', onClick: () => exportShot() },
    { label: 'Export', primary: true, id: 'exGo', onClick: el => startExport(el) },
  ]);
  const range = () => {
    const a = clamp(parseTime($('exFrom').value) || 0, 0, DUR);
    const b = clamp(parseTime($('exTo').value) || DUR, 0, DUR);
    return [Math.min(a, b), Math.max(a, b)];
  };
  const say = () => {
    const [a, b] = range(), fps = +$('exFps').value || 30;
    const n = Math.max(1, Math.round((b - a) * fps));
    $('exMsg').textContent = `${n} frames \u00b7 ${fmtShort(b - a)} of film \u00b7 roughly ${fmtShort(n * 0.09)} to draw them`;
  };
  ['exFrom', 'exTo', 'exFps'].forEach(id => { $(id).oninput = say; });
  $('exSec').onclick = () => { $('exFrom').value = fmt(s0); $('exTo').value = fmt(e0); say(); };
  $('exAll').onclick = () => { $('exFrom').value = fmt(0); $('exTo').value = fmt(DUR); say(); };
  say();

  async function exportShot() {
    if (!previewOn || !ringLeds) await togglePreview(true);
    const [a] = range();
    const c = document.createElement('canvas');
    c.width = EXPORT_W; c.height = EXPORT_H;
    exportFrame(c.getContext('2d'), Math.min(DUR, a + 0.25));
    const img = $('exShot');
    img.src = c.toDataURL('image/jpeg', 0.9);
    img.style.display = '';
  }
  async function startExport(el) {
    if (exporting) return;
    exporting = true; exportStop = false;
    el.disabled = true; $('exShotBtn').disabled = true;
    const [a, b] = range(), fps = +$('exFps').value || 30;
    try {
      const r = await runExport(a, b, fps, txt => { $('dlgLog').textContent = txt; });
      if (!r) { $('dlgLog').textContent = 'stopped'; }
      else {
        $('dlgLog').textContent = `${r.path}\n${r.frames} frames${r.audio ? ' \u00b7 with the song' : ' \u00b7 no audio'}`;
        toast('the film is in ' + r.path);
      }
    } catch (e) {
      $('dlgLog').textContent = 'failed: ' + e.message;
    } finally {
      exporting = false; el.disabled = false; $('exShotBtn').disabled = false;
    }
  }
}
$('exportVideo').onclick = () => exportDialog();
