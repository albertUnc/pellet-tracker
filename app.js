import { t, setLang, getLang, applyI18n } from './i18n.js';
import * as store from './store.js';
import * as S from './stats.js';
import * as VW from './weather.js';

const $ = (s) => document.querySelector(s);
const SKEY = 'pellet.settings';
const defaults = { lang: navigator.language?.startsWith('hu') ? 'hu' : 'en', horizon: 14, capacity: 4, levelAfter: '', kgPerBag: 15, defaultBags: 2, skipRestarts: true, mergeHours: 12, place: '', lat: '', lon: '' };
let settings = { ...defaults, ...JSON.parse(localStorage.getItem(SKEY) || '{}') };
S.setMergeHours(settings.mergeHours);
let entries = [];
let editingId = null;
let unsub = null;
let unsubSettings = null;
let unsubWeather = null;
let weatherMap = {};      // observed hourly temps, shared via the database
let liveMap = {};         // last ~8 days + 16-day forecast from one API call, memory only (never stored)
let liveLoaded = false;
let model = null;
let modelDirty = true;
let flashId = null;       // history row to highlight after it is rendered
let listLimit = 20;
let page = null;

const PAGES = ['log', 'stats', 'settings'];
const PAGE_TITLE = { log: 'navLog', stats: 'navStats', settings: 'navSettings' };
const NS = 'http://www.w3.org/2000/svg';

const hasLoc = () => settings.lat !== '' && settings.lon !== '' && Number.isFinite(Number(settings.lat)) && Number.isFinite(Number(settings.lon));
const getT = () => VW.makeGetT(weatherMap, liveMap);
function currentModel() {
  if (modelDirty) {
    model = hasLoc() ? VW.fitModel(S.intervalsOf(entries, settings.skipRestarts), getT()) : null;
    modelDirty = false;
  }
  return model;
}

const saveSettings = () => localStorage.setItem(SKEY, JSON.stringify(settings));
const pad = (n) => String(n).padStart(2, '0');
const toLocalInput = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const toDateInput = (ts) => toLocalInput(ts).slice(0, 10);
const locale = () => (getLang() === 'hu' ? 'hu-HU' : 'en-GB');
const fmtDate = (ts) => new Date(ts).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
const fmtShort = (ts) => {
  const d = new Date(ts);
  const o = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
  if (d.getFullYear() !== new Date().getFullYear()) o.year = '2-digit';
  return d.toLocaleString(locale(), o);
};
const fmtNum = (n, d = 2) => n.toLocaleString(locale(), { maximumFractionDigits: d });
const fmtDur = (days) => {
  const d = Math.floor(days), h = Math.round((days - d) * 24);
  return d >= 1 ? `${d} ${t('dayShort')} ${h} ${t('hoursUnit')}` : `${Math.max(1, Math.round(days * 24))} ${t('hoursUnit')}`;
};
const bagsLabel = (n) => `${n} ${t(n === 1 ? 'bagOne' : 'bagsUnit')}`;
const ivKey = (x) => `${x.start}|${x.end}`;

function icon(name) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'ic');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}
function mk(parent, tag, attrs = {}, text) {
  const el = document.createElementNS(NS, tag);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  if (text != null) el.textContent = text;
  parent.append(el);
  return el;
}
function iconButton(name, label, cls, onClick) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = `icon-btn act ${cls}`; b.title = label; b.setAttribute('aria-label', label);
  b.append(icon(name));
  b.onclick = onClick;
  return b;
}

function getRange() {
  const f = $('#from').value, to = $('#to').value;
  return {
    from: f ? new Date(f + 'T00:00:00').getTime() : -Infinity,
    to: to ? new Date(to + 'T23:59:59.999').getTime() : Infinity,
  };
}

// ---------- toast + confirm ----------
let toastTimer = null;
function toast(key) {
  const el = $('#toast');
  $('#toastTxt').textContent = t(key);
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}
function askConfirm(text) {
  return new Promise((resolve) => {
    const d = $('#confirmDlg');
    $('#confirmTxt').textContent = text;
    let settled = false;
    const done = (v) => { if (settled) return; settled = true; if (d.open) d.close(); resolve(v); };
    $('#confirmYes').onclick = () => done(true);
    $('#confirmNo').onclick = () => done(false);
    d.onclick = (ev) => { if (ev.target === d) done(false); };
    d.oncancel = () => done(false);
    d.showModal();
  });
}

// ---------- pages ----------
function updateTitle() { if (page) $('#pageTitle').textContent = t(PAGE_TITLE[page]); }
function route() {
  if ($('#app').hidden) return;
  const [p, id] = location.hash.slice(1).split('/');
  const next = PAGES.includes(p) ? p : 'log';
  const changed = next !== page;
  if (page === 'settings' && changed) commitSettings();
  page = next;
  for (const n of PAGES) $(`#page-${n}`).hidden = n !== next;
  document.querySelectorAll('#tabs a').forEach((a) => {
    if (a.dataset.page === next) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  updateTitle();
  if (next === 'settings' && changed) fillSettings();
  if (next === 'log' && id) focusEntry(id);
  else if (changed) window.scrollTo(0, 0);
}
function focusEntry(id) {
  const idx = sortedEntries().findIndex((e) => e.id === id);
  if (idx < 0) return;
  if (idx >= listLimit) listLimit = idx + 5;
  flashId = id;
  renderList();
  requestAnimationFrame(() => $(`#list li[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
}

// ---------- entry form ----------
function setFormMode() {
  $('#formTitle').textContent = t(editingId ? 'edit' : 'add');
  $('#btnSaveTxt').textContent = t(editingId ? 'update' : 'save');
  $('#btnCancel').hidden = !editingId;
}
function resetForm() {
  editingId = null;
  $('#ts').value = toLocalInput(Date.now());
  $('#bags').value = settings.defaultBags;
  $('#cleaned').checked = false;
  $('#restarted').checked = false;
  $('#note').value = '';
  $('#formErr').textContent = '';
  setFormMode();
}

function startEdit(e) {
  editingId = e.id;
  $('#ts').value = toLocalInput(e.ts);
  $('#bags').value = e.bags;
  $('#cleaned').checked = !!e.cleaned;
  $('#restarted').checked = !!e.restarted;
  $('#note').value = e.note || '';
  $('#formErr').textContent = '';
  setFormMode();
  if (location.hash !== '#log') location.hash = '#log';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function onSubmit(ev) {
  ev.preventDefault();
  const bags = Number($('#bags').value);
  if (!Number.isInteger(bags) || bags < 0) { $('#formErr').textContent = t('badBags'); return; }
  const entry = {
    ts: new Date($('#ts').value).getTime(),
    bags,
    cleaned: $('#cleaned').checked,
    restarted: $('#restarted').checked,
    note: $('#note').value.trim(),
  };
  if (!Number.isFinite(entry.ts)) return;
  const wasEdit = editingId;
  try {
    const id = wasEdit ? (await store.update(wasEdit, entry), wasEdit) : await store.add(entry);
    flashId = id;
    resetForm();
    render();
    toast(wasEdit ? 'updated' : 'added');
    const btn = $('#btnSave');
    btn.classList.remove('done'); void btn.offsetWidth; btn.classList.add('done');
    if (hasLoc()) syncTemps({ quiet: true, extraTs: entry.ts });   // adds any temperature days not stored yet
  } catch (err) { $('#formErr').textContent = String(err.message || err) || t('saveFail'); }
}

// ---------- statistics ----------
function statRow(dl, label, value, sub) {
  const dt = document.createElement('dt'); dt.textContent = label;
  const dd = document.createElement('dd'); dd.textContent = value;
  if (sub) { const s = document.createElement('small'); s.textContent = sub; dd.append(s); }
  dl.append(dt, dd);
}

function rateText(r) {
  if (r == null) return ['—', t('noData')];
  return [`${fmtNum(r)} ${t('perDay')}`, `≈ ${fmtNum(r * settings.kgPerBag, 1)} ${t('kgDay')}`];
}

function renderStats(ranged, range) {
  const dl = $('#statsOut'); dl.replaceChildren();
  const end = Number.isFinite(range.to) ? Math.min(range.to, Date.now()) : Date.now();
  const plain = S.plainRate(ranged, settings.skipRestarts);
  const weighted = S.weightedRate(ranged, settings.horizon, end, settings.skipRestarts);
  let [v, s] = rateText(plain); statRow(dl, t('avgPlain'), v, s);
  [v, s] = rateText(weighted); statRow(dl, t('avgWeighted'), v, s);
  statRow(dl, t('totalBags'), String(ranged.reduce((a, e) => a + e.bags, 0)));
  statRow(dl, t('refills'), String(ranged.filter((e) => e.bags > 0).length));
  statRow(dl, t('cleanings'), String(ranged.filter((e) => e.cleaned).length));
  statRow(dl, t('restarts'), String(ranged.filter((e) => e.restarted).length));
  const sc = S.sinceClean(entries);
  if (sc) statRow(dl, t('sinceClean'), `${fmtNum(sc.days, 1)} ${t('daysUnit')}`, `${sc.bags} ${t('bagsUnit')} · ${fmtShort(sc.ts)}`);
  else statRow(dl, t('sinceClean'), '—', t('neverCleaned'));
  const rateAll = S.weightedRate(entries, settings.horizon, Date.now(), settings.skipRestarts);
  const gT = getT(), m = currentModel();
  let p = null;
  if (m) p = VW.predictWithModel(entries, m, gT, { levelAfter: settings.levelAfter, fallbackT: VW.recentMean(gT) ?? 5 });
  if (!p) p = S.predict(entries, rateAll, settings);
  if (p) statRow(dl, t('nextRefill'), (p.ts < Date.now() ? '⚠ ' : '') + fmtShort(p.ts), `${t('suggest', { n: p.bags })} · ${t({ temp: 'basisTemp', level: 'basisLevel', routine: 'basisRoutine' }[p.basis])}`);
  else statRow(dl, t('nextRefill'), '—', t('noData'));
  if (hasLoc()) {
    const Tnow = gT(Date.now());
    if (typeof Tnow === 'number') statRow(dl, t('outsideNow'), `${fmtNum(Tnow, 1)} °C`, m ? t('expectedUse', { r: fmtNum(VW.rateAt(m, Tnow)) }) : null);
    if (m) statRow(dl, t('tempModel'), '✓', t('modelFit', { r2: fmtNum(m.r2), n: m.n, b: m.base }));
    else statRow(dl, t('tempModel'), '—', t('modelNeed'));
  }
}

const markSelected = (key) => {
  document.querySelectorAll('#chart .sel, #scatter .sel').forEach((el) => el.classList.remove('sel'));
  document.querySelectorAll('#chart g, #scatter g').forEach((el) => { if (el.dataset.key === key) el.classList.add('sel'); });
};
// Taps land on the nearest column/dot even if the finger misses the thin shape.
const svgPoint = (svg, ev, W, H) => {
  const r = svg.getBoundingClientRect();
  return { x: ((ev.clientX - r.left) / r.width) * W, y: ((ev.clientY - r.top) / r.height) * H };
};
const onKey = (g, fn) => g.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); fn(); } });

function renderChart(ranged) {
  const svg = $('#chart'); svg.replaceChildren();
  const iv = S.intervalsOf(ranged).map((x) => ({ ...x, rate: x.bags / x.dt }));
  svg.closest('.card').hidden = !iv.length;
  if (!iv.length) return;
  const W = 600, H = 170, L = 40, B = 26, T = 10;
  const top = Math.max(...iv.map((x) => x.rate)) || 1;
  const max = top * 1.1;
  const Y = (v) => H - B - (v / max) * (H - B - T);
  for (const v of [top / 2, top]) {
    mk(svg, 'line', { class: 'gl', x1: L, y1: Y(v), x2: W, y2: Y(v) });
    mk(svg, 'text', { x: 2, y: Y(v) + 4 }, fmtNum(v, 1));
  }
  mk(svg, 'line', { class: 'axis', x1: L, y1: H - B, x2: W, y2: H - B });
  mk(svg, 'text', { x: 2, y: H - B + 4 }, '0');
  const slot = (W - L) / iv.length, bw = Math.min(36, slot * 0.7);
  const open = (x) => { markSelected(ivKey(x)); openInterval(x); };
  iv.forEach((x, i) => {
    const cx = L + slot * i + slot / 2;
    const h = Math.max(2, (x.rate / max) * (H - B - T));
    const label = `${fmtShort(x.start)} → ${fmtShort(x.end)}: ${fmtNum(x.rate)} ${t('perDay')}`;
    const g = mk(svg, 'g', { class: 'b', tabindex: 0, role: 'button', 'data-key': ivKey(x), 'aria-label': label });
    mk(g, 'rect', { class: x.restarted ? 'bar alt' : 'bar', x: cx - bw / 2, y: H - B - h, width: bw, height: h, rx: Math.min(4, bw / 2) });
    mk(g, 'rect', { class: 'hit', x: L + slot * i, y: T, width: slot, height: H - B - T });
    mk(g, 'title', {}, label);
    onKey(g, () => open(x));
    if (iv.length <= 5 || i % Math.ceil(iv.length / 5) === 0)
      mk(svg, 'text', { x: Math.min(Math.max(cx, L + 22), W - 22), y: H - 6, 'text-anchor': 'middle' }, new Date(x.end).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }));
  });
  svg.onclick = (ev) => {
    const p = svgPoint(svg, ev, W, H);
    const i = Math.floor((p.x - L) / slot);
    if (i >= 0 && i < iv.length && p.y < H - B + 4) open(iv[i]);
  };
}

function renderScatter(m) {
  const svg = $('#scatter'); svg.replaceChildren();
  $('#scatterCard').hidden = !m;
  if (!m) return;
  const ivMap = new Map(S.intervalsOf(entries, settings.skipRestarts).map((x) => [ivKey(x), x]));
  const Wd = 600, H = 180, L = 40, B = 26, T = 10;
  const xmin = Math.floor(Math.min(...m.pts.map((p) => p.meanT)) - 1), xmax = Math.ceil(Math.max(...m.pts.map((p) => p.meanT)) + 1);
  const ytop = Math.max(...m.pts.map((p) => p.y), VW.rateAt(m, xmin)) || 1;
  const ymax = ytop * 1.1;
  const X = (v) => L + ((v - xmin) / (xmax - xmin)) * (Wd - L - 10), Y = (v) => H - B - (v / ymax) * (H - B - T);
  for (const v of [ytop / 2, ytop]) {
    mk(svg, 'line', { class: 'gl', x1: L, y1: Y(v), x2: Wd, y2: Y(v) });
    mk(svg, 'text', { x: 2, y: Y(v) + 4 }, fmtNum(v, 1));
  }
  mk(svg, 'line', { class: 'axis', x1: L, y1: H - B, x2: Wd, y2: H - B });
  mk(svg, 'text', { x: 2, y: H - B + 4 }, '0');
  mk(svg, 'text', { x: L, y: H - 6 }, `${xmin}°C`);
  mk(svg, 'text', { x: Wd - 10, y: H - 6, 'text-anchor': 'end' }, `${xmax}°C`);
  const xs = [xmin, Math.min(Math.max(m.base, xmin), xmax), xmax];
  mk(svg, 'polyline', { class: 'fit', points: xs.map((x) => `${X(x)},${Y(VW.rateAt(m, x))}`).join(' ') });
  const dots = [];
  for (const p of m.pts) {
    const x = ivMap.get(ivKey(p));
    const label = `${fmtNum(p.meanT, 1)} °C → ${fmtNum(p.y)} ${t('perDay')}`;
    const g = mk(svg, 'g', { class: 'd', tabindex: 0, role: 'button', 'data-key': ivKey(p), 'aria-label': label });
    mk(g, 'circle', { class: 'dot', cx: X(p.meanT), cy: Y(p.y), r: 3.5 });
    mk(g, 'circle', { class: 'hit', cx: X(p.meanT), cy: Y(p.y), r: 12 });
    mk(g, 'title', {}, label);
    if (x) {
      const open = () => { markSelected(ivKey(p)); openInterval(x); };
      onKey(g, open);
      dots.push({ px: X(p.meanT), py: Y(p.y), open });
    }
  }
  svg.onclick = (ev) => {
    const q = svgPoint(svg, ev, Wd, H);
    let best = null, bd = 28;
    for (const d of dots) { const dist = Math.hypot(d.px - q.x, d.py - q.y); if (dist < bd) { bd = dist; best = d; } }
    best?.open();
  };
}

// ---------- interval details (opened from the charts) ----------
function chipsFor(e, parent) {
  if (e.cleaned) { const c = document.createElement('span'); c.className = 'chip'; c.textContent = t('cleaned'); parent.append(c); }
  if (e.restarted) { const c = document.createElement('span'); c.className = 'chip alt'; c.textContent = t('restarted'); parent.append(c); }
}
function logRow(e) {
  const row = document.createElement('div'); row.className = 'logrow';
  const info = document.createElement('div'); info.className = 'info';
  const top = document.createElement('div'); top.className = 'toprow';
  const b = document.createElement('strong'); b.textContent = bagsLabel(e.bags);
  top.append(b); chipsFor(e, top);
  const meta = document.createElement('div'); meta.className = 'meta';
  meta.textContent = fmtDate(e.ts) + (e.note ? ` · ${e.note}` : '');
  info.append(top, meta);
  const go = document.createElement('button'); go.type = 'button'; go.className = 'small';
  go.append(icon('arrow'), Object.assign(document.createElement('span'), { textContent: t('showInHistory') }));
  go.onclick = () => { $('#detailDlg').close(); location.hash = `#log/${e.id}`; };
  row.append(info, go);
  return row;
}
function openInterval(x) {
  const rate = x.bags / x.dt;
  $('#detailTitle').textContent = t('detailTitle');
  const body = $('#detailBody'); body.replaceChildren();
  const wrap = document.createElement('div'); wrap.className = 'detail';
  const big = document.createElement('div'); big.className = 'big';
  big.append(`${fmtNum(rate)} `, Object.assign(document.createElement('small'), { textContent: `${t('perDay')} · ≈ ${fmtNum(rate * settings.kgPerBag, 1)} ${t('kgDay')}` }));
  const dl = document.createElement('dl'); dl.className = 'grid';
  statRow(dl, t('duration'), fmtDur(x.dt));
  statRow(dl, t('bagsUsed'), bagsLabel(x.bags));
  if (hasLoc()) {
    const r = VW.hddBetween(getT(), x.start, x.end, 15);
    if (r.meanT != null && r.missing <= 0.2) statRow(dl, t('avgTemp'), `${fmtNum(r.meanT, 1)} °C`);
  }
  wrap.append(big, dl);
  if (x.restarted) {
    const n = document.createElement('div'); n.className = 'note';
    n.textContent = `${t('endedRestart')}${settings.skipRestarts ? ' ' + t('ignoredInAvg') : ''}`;
    wrap.append(n);
  }
  if (x.dt < 1) { const n = document.createElement('div'); n.className = 'note'; n.textContent = t('shortHint'); wrap.append(n); }
  const section = (key, logs) => {
    const h = document.createElement('h3'); h.textContent = t(key); wrap.append(h);
    if (logs.length > 1) { const m = document.createElement('p'); m.className = 'meta'; m.textContent = t('mergedLogs', { n: logs.length }); wrap.append(m); }
    logs.forEach((e) => wrap.append(logRow(e)));
  };
  section('refillStart', x.from);
  section('refillEnd', x.to);
  body.append(wrap);
  $('#detailDlg').showModal();
}

// ---------- history ----------
const sortedEntries = () => [...entries].sort((a, b) => b.ts - a.ts);
function renderList() {
  const ul = $('#list'); ul.replaceChildren();
  const all = sortedEntries();
  $('#btnMore').hidden = all.length <= listLimit;
  if (!all.length) { const li = document.createElement('li'); li.className = 'meta'; li.textContent = t('empty'); ul.append(li); return; }
  for (const e of all.slice(0, listLimit)) {
    const li = document.createElement('li');
    li.dataset.id = e.id;
    if (e.id === flashId) { li.classList.add('flash'); flashId = null; }
    const main = document.createElement('div'); main.className = 'main';
    const top = document.createElement('div'); top.className = 'toprow';
    const bags = document.createElement('strong'); bags.textContent = bagsLabel(e.bags);
    top.append(bags); chipsFor(e, top);
    const meta = document.createElement('div'); meta.className = 'meta';
    meta.textContent = fmtShort(e.ts) + (e.note ? ` · ${e.note}` : '');
    main.append(top, meta);
    const acts = document.createElement('div'); acts.className = 'acts';
    acts.append(
      iconButton('pencil', t('edit'), 'edit', () => startEdit(e)),
      iconButton('trash', t('del'), 'del', async () => { if (await askConfirm(t('confirmDel'))) { await store.remove(e.id); toast('deleted'); } }),
    );
    li.append(main, acts);
    ul.append(li);
  }
}

function render() {
  const range = getRange();
  const ranged = entries.filter((e) => e.ts >= range.from && e.ts <= range.to);
  renderStats(ranged, range);
  renderChart(ranged);
  renderScatter(currentModel());
  renderList();
}

// ---------- export / import ----------
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
}
function exportCsv() {
  const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const rows = [...entries].sort((a, b) => a.ts - b.ts).map((e) => [new Date(e.ts).toISOString(), e.bags, e.cleaned ? 1 : 0, e.restarted ? 1 : 0, q(e.note)].join(','));
  download('pellet-log.csv', ['iso_time,bags,cleaned,restarted,note', ...rows].join('\n'), 'text/csv');
}

function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f); f = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else f += c;
  }
  row.push(f);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

// Accepts the same CSV/JSON that the export buttons produce (columns: iso_time,bags,cleaned,restarted,note)
async function importFile(file) {
  const text = (await file.text()).replace(/^\uFEFF/, '');
  let items;
  try {
    if (file.name.toLowerCase().endsWith('.json') || text.trim().startsWith('[')) items = JSON.parse(text);
    else {
      const [head, ...rows] = parseCsv(text);
      const h = head.map((x) => x.trim().toLowerCase());
      items = rows.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]])));
    }
    if (!Array.isArray(items)) throw new Error('not a list');
  } catch { alert(t('importBad')); return; }
  const flag = (v) => v === true || v === 1 || ['1', 'true', 'yes', 'y'].includes(String(v).trim().toLowerCase());
  const have = new Set(entries.map((e) => `${e.ts}|${e.bags}`));
  let n = 0, skipped = 0;
  for (const it of items) {
    const ts = typeof it.ts === 'number' ? it.ts : new Date(it.iso_time ?? it.ts ?? it.time).getTime();
    const bags = Number(it.bags);
    const key = `${ts}|${bags}`;
    if (!Number.isFinite(ts) || !Number.isInteger(bags) || bags < 0 || have.has(key)) { skipped++; continue; }
    have.add(key);
    await store.add({ ts, bags, cleaned: flag(it.cleaned), restarted: flag(it.restarted), note: String(it.note ?? '').trim() });
    n++;
  }
  alert(t('importDone', { n, s: skipped }));
}

// ---------- stats range ----------
function markPreset() {
  const f = $('#from').value, to = $('#to').value;
  document.querySelectorAll('[data-days]').forEach((b) => {
    const d = Number(b.dataset.days);
    const on = d === 0 ? !f && !to : to === toDateInput(Date.now()) && f === toDateInput(Date.now() - (d - 1) * S.DAY);
    b.classList.toggle('on', on);
  });
}
function setPreset(days) {
  if (!days) { $('#from').value = ''; $('#to').value = ''; }
  else { $('#to').value = toDateInput(Date.now()); $('#from').value = toDateInput(Date.now() - (days - 1) * S.DAY); }
  markPreset();
  render();
}

function applyLang() {
  setLang(settings.lang);
  $('#lang').value = settings.lang;
  applyI18n();
  setFormMode();
  updateTitle();
  render();
}

// ---------- settings page (saved as soon as a field changes) ----------
function fillSettings() {
  $('#lang').value = settings.lang;
  $('#sHorizon').value = settings.horizon;
  $('#sCapacity').value = settings.capacity;
  $('#sLevel').value = settings.levelAfter;
  $('#sKg').value = settings.kgPerBag;
  $('#sDefault').value = settings.defaultBags;
  $('#sMerge').value = settings.mergeHours;
  $('#sSkip').checked = !!settings.skipRestarts;
  $('#sPlace').value = settings.place || '';
  $('#sLat').value = settings.lat;
  $('#sLon').value = settings.lon;
}
function commitSettings() {
  const n = (id, d) => { const v = Number($(id).value); return Number.isFinite(v) && v > 0 ? v : d; };
  const oldLoc = `${settings.lat},${settings.lon}`;
  settings.horizon = n('#sHorizon', 14);
  settings.capacity = n('#sCapacity', 4);
  settings.levelAfter = $('#sLevel').value === '' ? '' : n('#sLevel', '');
  settings.kgPerBag = n('#sKg', 15);
  settings.defaultBags = Math.max(0, Math.round(Number($('#sDefault').value) || 0));
  const mh = $('#sMerge').value;
  settings.mergeHours = mh === '' ? 12 : Math.max(0, Number(mh) || 0);
  settings.skipRestarts = $('#sSkip').checked;
  settings.place = $('#sPlace').value.trim();
  const la = $('#sLat').value, lo = $('#sLon').value;
  settings.lat = la !== '' && Number.isFinite(Number(la)) ? Number(la) : '';
  settings.lon = lo !== '' && Number.isFinite(Number(lo)) ? Number(lo) : '';
  S.setMergeHours(settings.mergeHours);
  modelDirty = true;
  saveSettings();
  const { lang, ...shared } = settings;
  store.saveSettings(shared).catch((err) => console.error(err));
  if (!editingId) $('#bags').value = settings.defaultBags;
  render();
  if (`${settings.lat},${settings.lon}` !== oldLoc) { liveLoaded = false; liveMap = {}; loadLive(); }
}

// ---------- outside temperatures ----------
// Normal use: runs automatically (quiet) every time an entry is saved and only fetches days that are missing.
// Settings buttons: "Sync" = fill everything missing (first time / after importing old entries), "Re-download" = force all days again.
async function syncTemps({ quiet = false, force = false, extraTs = null } = {}) {
  const say = (k, v) => { if (!quiet) $('#syncMsg').textContent = k ? t(k, v) : ''; };
  if (!hasLoc()) { say('needLocation'); return; }
  const first = entries.reduce((m, e) => Math.min(m, e.ts), extraTs ?? Infinity);
  if (!Number.isFinite(first)) { say('syncNoEntries'); return; }
  try {
    say('syncing');
    const { obs, live } = await VW.collectTemps({ lat: Number(settings.lat), lon: Number(settings.lon), firstTs: first, stored: force ? {} : weatherMap });
    liveMap = live; liveLoaded = true;
    const changed = VW.mergeDays(weatherMap, obs);
    const byMonth = {};
    for (const day of changed) (byMonth[day.slice(0, 7)] ??= {})['d' + day.slice(8)] = weatherMap[day];
    for (const [month, payload] of Object.entries(byMonth)) await store.saveWeatherMonth(month, payload);
    modelDirty = true;
    render();
    say('syncDone', { n: changed.length });
  } catch (err) {
    console.error(err);
    say('syncFail');
  }
}
// One cheap request per page load (no database writes): current temperature + forecast + last days not stored yet.
async function loadLive() {
  if (liveLoaded || !hasLoc()) return;
  liveLoaded = true;
  try {
    liveMap = await VW.fetchRecentAndForecast(Number(settings.lat), Number(settings.lon));
    modelDirty = true;
    render();
  } catch (err) { console.error(err); liveLoaded = false; }
}

async function findPlace() {
  const q = $('#sPlace').value.trim();
  if (!q) return;
  try {
    const res = await VW.findPlace(q);
    if (!res.length) { $('#placeInfo').textContent = t('notFound'); return; }
    $('#sLat').value = res[0].lat.toFixed(4);
    $('#sLon').value = res[0].lon.toFixed(4);
    $('#sPlace').value = res[0].name;
    $('#placeInfo').textContent = t('located', { name: res[0].name });
    commitSettings();
  } catch { $('#placeInfo').textContent = t('syncFail'); }
}
function useDeviceLocation() {
  if (!navigator.geolocation) { $('#placeInfo').textContent = t('geoFail'); return; }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      $('#sLat').value = pos.coords.latitude.toFixed(4);
      $('#sLon').value = pos.coords.longitude.toFixed(4);
      $('#placeInfo').textContent = t('located', { name: `${pos.coords.latitude.toFixed(2)}, ${pos.coords.longitude.toFixed(2)}` });
      commitSettings();
    },
    () => { $('#placeInfo').textContent = t('geoFail'); },
  );
}

function showApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#tabs').hidden = false;
  $('#banner').hidden = store.isCloud;
  $('#btnLogout').hidden = !store.isCloud;
  resetForm();
  fillSettings();
  unsub?.();
  unsub = store.subscribe((list) => { entries = list; modelDirty = true; render(); });
  unsubSettings?.();
  unsubSettings = store.subscribeSettings((remote) => {
    const { lang, ...shared } = remote || {};
    settings = { ...settings, ...shared };
    S.setMergeHours(settings.mergeHours);
    saveSettings();
    modelDirty = true;
    if (!editingId) $('#bags').value = settings.defaultBags;
    if (page !== 'settings') fillSettings();
    render();
    loadLive();
  });
  unsubWeather?.();
  unsubWeather = store.subscribeWeather((m) => { weatherMap = m; modelDirty = true; render(); });
  page = null;
  route();
}

// ---------- install + update prompt ----------
let deferredInstall = null;
function setupInstall() {
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) return;
  // Android/Chrome: real install prompt. iOS Safari has no such API, so show how-to instead.
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; $('#btnInstall').hidden = false; });
  window.addEventListener('appinstalled', () => { $('#btnInstall').hidden = true; });
  $('#btnInstall').onclick = async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice;
    deferredInstall = null;
    $('#btnInstall').hidden = true;
  };
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios && localStorage.getItem('pellet.iosHintDismissed') !== '1') {
    $('#iosHint').hidden = false;
    $('#iosHintX').onclick = () => { $('#iosHint').hidden = true; localStorage.setItem('pellet.iosHintDismissed', '1'); };
  }
}

// An installed app can stay open in the background for days and never reload, so it would keep running old code.
// Compare the server's file versions (ETag / Last-Modified) with the ones from when the app loaded; if they differ, offer an update.
const WATCHED = ['index.html', 'style.css', 'app.js', 'stats.js', 'weather.js', 'store.js', 'i18n.js'];
let baseline = null;
async function fingerprint() {
  try {
    const parts = await Promise.all(WATCHED.map(async (f) => {
      const r = await fetch(f, { method: 'HEAD', cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      return r.headers.get('etag') || r.headers.get('last-modified') || '';
    }));
    return parts.every(Boolean) ? parts.join('|') : null;
  } catch { return null; }
}
async function checkForUpdate() {
  const fp = await fingerprint();
  if (!fp) return;
  if (baseline === null) baseline = fp;
  else if (fp !== baseline) $('#updateBar').hidden = false;
}
function setupUpdates() {
  checkForUpdate();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
  setInterval(checkForUpdate, 20 * 60 * 1000);
  $('#btnUpdate').onclick = async () => {
    try {
      await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
      await (await navigator.serviceWorker?.getRegistration())?.update();
    } catch { /* reload anyway */ }
    location.reload();
  };
}

async function boot() {
  applyLang();
  setupInstall();
  setupUpdates();
  $('#btnEye').onclick = () => {
    const show = $('#pw').type === 'password';
    $('#pw').type = show ? 'text' : 'password';
    $('#btnEye use').setAttribute('href', show ? '#i-eyeoff' : '#i-eye');
    $('#btnEye').setAttribute('aria-pressed', String(show));
    $('#btnEye').setAttribute('aria-label', t(show ? 'hidePw' : 'showPw'));
  };
  $('#lang').onchange = (e) => { settings.lang = e.target.value; saveSettings(); applyLang(); };
  $('#settingsForm').addEventListener('change', (e) => { if (e.target.id !== 'lang') commitSettings(); });
  $('#entryForm').onsubmit = onSubmit;
  $('#btnCancel').onclick = resetForm;
  $('#btnMore').onclick = () => { listLimit += 20; renderList(); };
  $('#btnNow').onclick = () => ($('#ts').value = toLocalInput(Date.now()));
  $('#bMinus').onclick = () => ($('#bags').value = Math.max(0, (Number($('#bags').value) || 0) - 1));
  $('#bPlus').onclick = () => ($('#bags').value = (Number($('#bags').value) || 0) + 1);
  $('#from').onchange = $('#to').onchange = () => { markPreset(); render(); };
  document.querySelectorAll('[data-days]').forEach((b) => (b.onclick = () => setPreset(Number(b.dataset.days))));
  markPreset();
  $('#detailX').onclick = () => $('#detailDlg').close();
  $('#detailDlg').addEventListener('click', (ev) => { if (ev.target === ev.currentTarget) ev.currentTarget.close(); });
  $('#detailDlg').addEventListener('close', () => markSelected(null));
  $('#btnCsv').onclick = exportCsv;
  $('#btnSync').onclick = () => { commitSettings(); syncTemps({}); };
  $('#btnResync').onclick = async () => { commitSettings(); if (await askConfirmPlain(t('confirmResync'))) syncTemps({ force: true }); };
  $('#btnFind').onclick = findPlace;
  $('#btnGeo').onclick = useDeviceLocation;
  $('#sPlace').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); findPlace(); } });
  $('#btnImport').onclick = () => $('#importFile').click();
  $('#importFile').onchange = async (e) => { const f = e.target.files[0]; if (f) await importFile(f); e.target.value = ''; };
  $('#btnJson').onclick = () => download('pellet-log.json', JSON.stringify(entries, null, 2), 'application/json');
  $('#btnLogout').onclick = async () => {
    unsub?.(); unsubSettings?.(); unsubWeather?.();
    await store.logout();
    $('#app').hidden = true; $('#tabs').hidden = true; $('#login').hidden = false;
  };
  $('#loginForm').onsubmit = async (ev) => {
    ev.preventDefault();
    try { await store.login($('#pw').value); $('#pw').value = ''; $('#loginErr').textContent = ''; showApp(); }
    catch { $('#loginErr').textContent = t('wrongPw'); }
  };
  window.addEventListener('hashchange', route);
  await store.init();
  if (store.needsLogin()) $('#login').hidden = false; else showApp();
}

// confirm dialog with a neutral confirm button (re-download is not a delete)
async function askConfirmPlain(text) {
  const yes = $('#confirmYes'), label = yes.textContent;
  yes.textContent = t('syncTemps'); yes.classList.remove('danger');
  try { return await askConfirm(text); } finally { yes.textContent = label; yes.classList.add('danger'); }
}
boot();
