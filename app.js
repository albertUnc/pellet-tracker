import { t, setLang, getLang, applyI18n } from './i18n.js';
import * as store from './store.js';
import * as S from './stats.js';
import * as VW from './weather.js';

const $ = (s) => document.querySelector(s);
const SKEY = 'pellet.settings';
const defaults = { lang: navigator.language?.startsWith('hu') ? 'hu' : 'en', horizon: 14, capacity: 4, levelAfter: '', kgPerBag: 15, defaultBags: 2, skipRestarts: true, place: '', lat: '', lon: '' };
let settings = { ...defaults, ...JSON.parse(localStorage.getItem(SKEY) || '{}') };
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
const fmtNum = (n, d = 2) => n.toLocaleString(locale(), { maximumFractionDigits: d });

function getRange() {
  const f = $('#from').value, to = $('#to').value;
  return {
    from: f ? new Date(f + 'T00:00:00').getTime() : -Infinity,
    to: to ? new Date(to + 'T23:59:59.999').getTime() : Infinity,
  };
}

function resetForm() {
  editingId = null;
  $('#ts').value = toLocalInput(Date.now());
  $('#bags').value = settings.defaultBags;
  $('#cleaned').checked = false;
  $('#restarted').checked = false;
  $('#note').value = '';
  $('#formErr').textContent = '';
  $('#btnCancel').hidden = true;
  $('#formTitle').textContent = t('add');
  $('#btnSave').textContent = t('save');
}

function startEdit(e) {
  editingId = e.id;
  $('#ts').value = toLocalInput(e.ts);
  $('#bags').value = e.bags;
  $('#cleaned').checked = !!e.cleaned;
  $('#restarted').checked = !!e.restarted;
  $('#note').value = e.note || '';
  $('#btnCancel').hidden = false;
  $('#formTitle').textContent = t('edit');
  $('#btnSave').textContent = t('update');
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
  try {
    if (editingId) await store.update(editingId, entry); else await store.add(entry);
    resetForm();
    if (hasLoc()) syncTemps({ quiet: true, extraTs: entry.ts });   // adds any temperature days not stored yet
  } catch (err) { $('#formErr').textContent = String(err.message || err); }
}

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
  if (sc) statRow(dl, t('sinceClean'), `${fmtNum(sc.days, 1)} ${t('daysUnit')}`, `${sc.bags} ${t('bagsUnit')} · ${fmtDate(sc.ts)}`);
  else statRow(dl, t('sinceClean'), '—', t('neverCleaned'));
  const rateAll = S.weightedRate(entries, settings.horizon, Date.now(), settings.skipRestarts);
  const gT = getT(), m = currentModel();
  let p = null;
  if (m) p = VW.predictWithModel(entries, m, gT, { levelAfter: settings.levelAfter, fallbackT: VW.recentMean(gT) ?? 5 });
  if (!p) p = S.predict(entries, rateAll, settings);
  if (p) statRow(dl, t('nextRefill'), (p.ts < Date.now() ? '⚠ ' : '') + fmtDate(p.ts), `${t('suggest', { n: p.bags })} · ${t({ temp: 'basisTemp', level: 'basisLevel', routine: 'basisRoutine' }[p.basis])}`);
  else statRow(dl, t('nextRefill'), '—', t('noData'));
  if (hasLoc()) {
    const Tnow = gT(Date.now());
    if (typeof Tnow === 'number') statRow(dl, t('outsideNow'), `${fmtNum(Tnow, 1)} °C`, m ? t('expectedUse', { r: fmtNum(VW.rateAt(m, Tnow)) }) : null);
    if (m) statRow(dl, t('tempModel'), '✓', t('modelFit', { r2: fmtNum(m.r2), n: m.n, b: m.base }));
    else statRow(dl, t('tempModel'), '—', t('modelNeed'));
  }
}

function renderScatter(m) {
  const svg = $('#scatter'); svg.replaceChildren();
  svg.style.display = m ? '' : 'none';
  $('#scatterTitle').hidden = !m;
  if (!m) return;
  const ns = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs, text) => { const el = document.createElementNS(ns, tag); for (const k in attrs) el.setAttribute(k, attrs[k]); if (text != null) el.textContent = text; svg.append(el); return el; };
  const Wd = 600, H = 170, L = 34, B = 22, T = 8;
  const xmin = Math.floor(Math.min(...m.pts.map((p) => p.meanT)) - 1), xmax = Math.ceil(Math.max(...m.pts.map((p) => p.meanT)) + 1);
  const ymax = Math.max(...m.pts.map((p) => p.y), VW.rateAt(m, xmin)) * 1.1 || 1;
  const X = (v) => L + ((v - xmin) / (xmax - xmin)) * (Wd - L - 8), Y = (v) => H - B - (v / ymax) * (H - B - T);
  mk('line', { x1: L, y1: H - B, x2: Wd, y2: H - B });
  mk('text', { x: 2, y: T + 8 }, fmtNum(ymax, 1));
  mk('text', { x: 2, y: H - B }, '0');
  mk('text', { x: L, y: H - 6 }, `${xmin}°C`);
  mk('text', { x: Wd - 8, y: H - 6, 'text-anchor': 'end' }, `${xmax}°C`);
  const xs = [xmin, Math.min(Math.max(m.base, xmin), xmax), xmax];
  mk('polyline', { class: 'fit', points: xs.map((x) => `${X(x)},${Y(VW.rateAt(m, x))}`).join(' ') });
  for (const p of m.pts) {
    const c = mk('circle', { class: 'dot', cx: X(p.meanT), cy: Y(p.y), r: 3 });
    const ti = document.createElementNS(ns, 'title');
    ti.textContent = `${fmtNum(p.meanT, 1)} °C → ${fmtNum(p.y)} ${t('perDay')}`;
    c.append(ti);
  }
}

function renderList(ranged) {
  const ul = $('#list'); ul.replaceChildren();
  if (!ranged.length) { const li = document.createElement('li'); li.textContent = t('empty'); ul.append(li); return; }
  for (const e of [...ranged].sort((a, b) => b.ts - a.ts)) {
    const li = document.createElement('li');
    const left = document.createElement('div');
    const top = document.createElement('div');
    const bags = document.createElement('strong'); bags.textContent = `${e.bags} ${t('bagsUnit')} `;
    top.append(bags);
    if (e.cleaned) { const c = document.createElement('span'); c.className = 'chip'; c.textContent = t('cleaned'); top.append(c); }
    if (e.restarted) { const c = document.createElement('span'); c.className = 'chip alt'; c.textContent = t('restarted'); top.append(c); }
    const meta = document.createElement('div'); meta.className = 'meta';
    meta.textContent = fmtDate(e.ts) + (e.note ? ` · ${e.note}` : '');
    left.append(top, meta);
    const acts = document.createElement('div'); acts.className = 'acts';
    const be = document.createElement('button'); be.className = 'ghost'; be.textContent = '✎'; be.onclick = () => startEdit(e);
    const bd = document.createElement('button'); bd.className = 'ghost'; bd.textContent = '🗑'; bd.title = t('del');
    bd.onclick = async () => { if (confirm(t('confirmDel'))) await store.remove(e.id); };
    acts.append(be, bd);
    li.append(left, acts);
    ul.append(li);
  }
}

function renderChart(ranged) {
  const svg = $('#chart'); svg.replaceChildren();
  const ns = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs, text) => { const el = document.createElementNS(ns, tag); for (const k in attrs) el.setAttribute(k, attrs[k]); if (text != null) el.textContent = text; svg.append(el); return el; };
  const iv = S.intervalsOf(ranged).map((x) => ({ ...x, rate: x.bags / x.dt }));
  $('#chartTitle').hidden = svg.style.display = iv.length ? '' : 'none';
  if (!iv.length) return;
  const W = 600, H = 150, L = 34, B = 22, T = 8;
  const max = Math.max(...iv.map((x) => x.rate)) * 1.1 || 1;
  mk('line', { x1: L, y1: H - B, x2: W, y2: H - B });
  mk('text', { x: 2, y: T + 8 }, fmtNum(max, 1));
  mk('text', { x: 2, y: H - B }, '0');
  const slot = (W - L) / iv.length, bw = Math.min(40, slot * 0.7);
  iv.forEach((x, i) => {
    const h = (x.rate / max) * (H - B - T);
    const cx = L + slot * i + slot / 2;
    const r = mk('rect', { class: x.restarted ? 'bar alt' : 'bar', x: cx - bw / 2, y: H - B - h, width: bw, height: h, rx: 3 });
    const title = document.createElementNS(ns, 'title');
    title.textContent = `${fmtDate(x.start)} → ${fmtDate(x.end)}: ${fmtNum(x.rate)} ${t('perDay')}`;
    r.append(title);
    if (iv.length <= 12 || i % Math.ceil(iv.length / 8) === 0)
      mk('text', { x: cx, y: H - 6, 'text-anchor': 'middle' }, new Date(x.end).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }));
  });
}

function render() {
  const range = getRange();
  const ranged = entries.filter((e) => e.ts >= range.from && e.ts <= range.to);
  renderStats(ranged, range);
  renderChart(ranged);
  renderScatter(currentModel());
  renderList(ranged);
}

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

function setPreset(days) {
  if (!days) { $('#from').value = ''; $('#to').value = ''; }
  else { $('#to').value = toDateInput(Date.now()); $('#from').value = toDateInput(Date.now() - (days - 1) * S.DAY); }
  render();
}

function applyLang() {
  setLang(settings.lang);
  $('#lang').value = settings.lang;
  applyI18n();
  if (!editingId) { $('#formTitle').textContent = t('add'); $('#btnSave').textContent = t('save'); }
  render();
}

function openSettings() {
  $('#sHorizon').value = settings.horizon;
  $('#sCapacity').value = settings.capacity;
  $('#sLevel').value = settings.levelAfter;
  $('#sKg').value = settings.kgPerBag;
  $('#sDefault').value = settings.defaultBags;
  $('#sSkip').checked = !!settings.skipRestarts;
  $('#sPlace').value = settings.place || '';
  $('#sLat').value = settings.lat;
  $('#sLon').value = settings.lon;
  $('#placeInfo').textContent = '';
  $('#settingsDlg').showModal();
}
function closeSettings() {
  const n = (id, d) => { const v = Number($(id).value); return Number.isFinite(v) && v > 0 ? v : d; };
  const oldLoc = `${settings.lat},${settings.lon}`;
  settings.horizon = n('#sHorizon', 14);
  settings.capacity = n('#sCapacity', 4);
  settings.levelAfter = $('#sLevel').value === '' ? '' : n('#sLevel', '');
  settings.kgPerBag = n('#sKg', 15);
  settings.defaultBags = Math.max(0, Math.round(Number($('#sDefault').value) || 0));
  settings.skipRestarts = $('#sSkip').checked;
  settings.place = $('#sPlace').value.trim();
  const la = $('#sLat').value, lo = $('#sLon').value;
  settings.lat = la !== '' && Number.isFinite(Number(la)) ? Number(la) : '';
  settings.lon = lo !== '' && Number.isFinite(Number(lo)) ? Number(lo) : '';
  modelDirty = true;
  saveSettings();
  const { lang, ...shared } = settings;
  store.saveSettings(shared).catch((err) => console.error(err));
  if (!editingId) $('#bags').value = settings.defaultBags;
  render();
  if (`${settings.lat},${settings.lon}` !== oldLoc) { liveLoaded = false; liveMap = {}; loadLive(); }
}

// ---------- outside temperatures ----------
// Use the location typed in the open settings dialog even if the dialog hasn't been closed yet.
function applyDialogLocation() {
  const la = $('#sLat').value, lo = $('#sLon').value;
  settings.place = $('#sPlace').value.trim();
  settings.lat = la !== '' && Number.isFinite(Number(la)) ? Number(la) : '';
  settings.lon = lo !== '' && Number.isFinite(Number(lo)) ? Number(lo) : '';
  modelDirty = true;
}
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
  } catch { $('#placeInfo').textContent = t('syncFail'); }
}
function useDeviceLocation() {
  if (!navigator.geolocation) { $('#placeInfo').textContent = t('geoFail'); return; }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      $('#sLat').value = pos.coords.latitude.toFixed(4);
      $('#sLon').value = pos.coords.longitude.toFixed(4);
      $('#placeInfo').textContent = t('located', { name: `${pos.coords.latitude.toFixed(2)}, ${pos.coords.longitude.toFixed(2)}` });
    },
    () => { $('#placeInfo').textContent = t('geoFail'); },
  );
}

function showApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#banner').hidden = store.isCloud;
  $('#btnLogout').hidden = !store.isCloud;
  resetForm();
  unsub?.();
  unsub = store.subscribe((list) => { entries = list; modelDirty = true; render(); });
  unsubSettings?.();
  unsubSettings = store.subscribeSettings((remote) => {
    const { lang, ...shared } = remote || {};
    settings = { ...settings, ...shared };
    saveSettings();
    modelDirty = true;
    if (!editingId) $('#bags').value = settings.defaultBags;
    render();
    loadLive();
  });
  unsubWeather?.();
  unsubWeather = store.subscribeWeather((m) => { weatherMap = m; modelDirty = true; render(); });
}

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

async function boot() {
  applyLang();
  setupInstall();
  $('#btnEye').onclick = () => {
    const show = $('#pw').type === 'password';
    $('#pw').type = show ? 'text' : 'password';
    $('#btnEye').textContent = show ? '🙈' : '👁';
    $('#btnEye').setAttribute('aria-pressed', String(show));
    $('#btnEye').setAttribute('aria-label', t(show ? 'hidePw' : 'showPw'));
  };
  $('#lang').onchange = (e) => { settings.lang = e.target.value; saveSettings(); applyLang(); };
  $('#btnSettings').onclick = openSettings;
  $('#settingsDlg').addEventListener('close', closeSettings);
  $('#entryForm').onsubmit = onSubmit;
  $('#btnCancel').onclick = resetForm;
  $('#btnNow').onclick = () => ($('#ts').value = toLocalInput(Date.now()));
  $('#bMinus').onclick = () => ($('#bags').value = Math.max(0, (Number($('#bags').value) || 0) - 1));
  $('#bPlus').onclick = () => ($('#bags').value = (Number($('#bags').value) || 0) + 1);
  $('#from').onchange = $('#to').onchange = render;
  document.querySelectorAll('[data-days]').forEach((b) => (b.onclick = () => setPreset(Number(b.dataset.days))));
  $('#btnCsv').onclick = exportCsv;
  $('#btnSync').onclick = () => { applyDialogLocation(); syncTemps({}); };
  $('#btnResync').onclick = () => { applyDialogLocation(); if (confirm(t('confirmResync'))) syncTemps({ force: true }); };
  $('#btnFind').onclick = findPlace;
  $('#btnGeo').onclick = useDeviceLocation;
  $('#sPlace').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); findPlace(); } });
  $('#btnImport').onclick = () => $('#importFile').click();
  $('#importFile').onchange = async (e) => { const f = e.target.files[0]; if (f) await importFile(f); e.target.value = ''; };
  $('#btnJson').onclick = () => download('pellet-log.json', JSON.stringify(entries, null, 2), 'application/json');
  $('#btnLogout').onclick = async () => { unsub?.(); unsubSettings?.(); unsubWeather?.(); await store.logout(); $('#app').hidden = true; $('#login').hidden = false; };
  $('#loginForm').onsubmit = async (ev) => {
    ev.preventDefault();
    try { await store.login($('#pw').value); $('#pw').value = ''; $('#loginErr').textContent = ''; showApp(); }
    catch { $('#loginErr').textContent = t('wrongPw'); }
  };
  await store.init();
  if (store.needsLogin()) $('#login').hidden = false; else showApp();
}
boot();
