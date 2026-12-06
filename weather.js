// Outside-temperature data (Open-Meteo: free, no API key) + temperature-based usage model.
// Pure functions are testable in Node; fetchers use the browser fetch().
import { DAY, refillsOf, intervalsOf } from './stats.js';

const HOUR = 3600000;
const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Temperature lookup over layered maps { 'YYYY-MM-DD': [24 hourly temps or null] }. First map with a value wins.
export function makeGetT(...maps) {
  return (ts) => {
    const d = new Date(ts);
    const key = dayKey(d), h = d.getHours();
    for (const m of maps) {
      const v = m?.[key]?.[h];
      if (typeof v === 'number') return v;
    }
    return null;
  };
}

// ---------- Open-Meteo ----------
export function parseHourly(json) {
  const out = {};
  const times = json?.hourly?.time || [], temps = json?.hourly?.temperature_2m || [];
  times.forEach((tm, i) => {
    const day = tm.slice(0, 10), h = Number(tm.slice(11, 13));
    (out[day] ??= Array(24).fill(null))[h] = typeof temps[i] === 'number' ? temps[i] : null;
  });
  return out;
}

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('Weather HTTP ' + r.status);
  return r.json();
}
export const fetchArchive = async (lat, lon, startDay, endDay) =>
  parseHourly(await getJson(`https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${startDay}&end_date=${endDay}&hourly=temperature_2m&timezone=auto`));
export const fetchRecentAndForecast = async (lat, lon) =>
  parseHourly(await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=temperature_2m&past_days=8&forecast_days=16&timezone=auto`));
export async function findPlace(name) {
  const j = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=5&language=en`);
  return (j.results || []).map((r) => ({ name: [r.name, r.admin1, r.country].filter(Boolean).join(', '), lat: r.latitude, lon: r.longitude }));
}

// Split hourly data into hours that already happened (observed, stored forever) and future hours (forecast, memory only)
export function splitObservedForecast(map, now = Date.now()) {
  const obs = {}, fc = {};
  for (const [day, arr] of Object.entries(map)) {
    arr.forEach((v, h) => {
      if (typeof v !== 'number') return;
      const end = new Date(`${day}T${pad(h)}:00:00`).getTime() + HOUR;
      ((end <= now ? obs : fc)[day] ??= Array(24).fill(null))[h] = v;
    });
  }
  return { obs, fc };
}

// Merge `add` into `target` (mutates target). Returns the list of day keys that changed.
export function mergeDays(target, add) {
  const changed = [];
  for (const [day, arr] of Object.entries(add)) {
    const cur = target[day] ? [...target[day]] : Array(24).fill(null);
    let diff = false;
    arr.forEach((v, h) => { if (typeof v === 'number' && cur[h] !== v) { cur[h] = v; diff = true; } });
    if (diff) { target[day] = cur; changed.push(day); }
  }
  return changed;
}

// Fetch everything we are missing: old days from the archive API, last ~8 days + 16-day forecast from the forecast API.
export async function collectTemps({ lat, lon, firstTs, stored, now = Date.now() }) {
  const obs = {};
  const recentFrom = dayKey(new Date(now - 8 * DAY));
  const missing = [];
  const d = new Date(firstTs); d.setHours(12, 0, 0, 0);
  while (dayKey(d) < recentFrom) {
    const k = dayKey(d);
    if ((stored[k] || []).filter((v) => typeof v === 'number').length < 20) missing.push(k);
    d.setDate(d.getDate() + 1);
  }
  if (missing.length) Object.assign(obs, await fetchArchive(lat, lon, missing[0], missing[missing.length - 1]));
  const live = await fetchRecentAndForecast(lat, lon);
  const { obs: recentObs, fc } = splitObservedForecast(live, now);
  mergeDays(obs, recentObs);
  return { obs, fc, live };
}

// ---------- model: bags/day = k * max(0, base - T) + b ----------
// Heating degree-days between two timestamps (hourly resolution), plus mean temperature. Missing hours reuse the last known value.
export function hddBetween(getT, start, end, base) {
  let hdd = 0, tSum = 0, tW = 0, missing = 0, total = 0, last = null;
  for (let t = Math.floor(start / HOUR) * HOUR; t < end; t += HOUR) {
    const frac = (Math.min(t + HOUR, end) - Math.max(t, start)) / HOUR;
    total += frac;
    let T = getT(t + 1);
    if (typeof T !== 'number') { if (last == null) { missing += frac; continue; } T = last; } else last = T;
    hdd += (frac * Math.max(0, base - T)) / 24;
    tSum += frac * T; tW += frac;
  }
  return { hdd, meanT: tW ? tSum / tW : null, missing: total ? missing / total : 1 };
}

// weighted least squares: y = k*x + b with k >= 0, b >= 0
function wls(pts) {
  const S = (f) => pts.reduce((s, p) => s + f(p), 0);
  const sw = S((p) => p.w), sx = S((p) => p.w * p.x), sy = S((p) => p.w * p.y);
  const sxx = S((p) => p.w * p.x * p.x), sxy = S((p) => p.w * p.x * p.y);
  const den = sw * sxx - sx * sx;
  if (!(den > 1e-9)) return null;
  let k = (sw * sxy - sx * sy) / den, b = (sy - k * sx) / sw;
  if (b < 0) { b = 0; k = sxy / sxx; }
  if (!(k > 0)) return null;
  const sse = S((p) => p.w * (p.y - k * p.x - b) ** 2);
  const ybar = sy / sw, sst = S((p) => p.w * (p.y - ybar) ** 2);
  return { k, b, sse, r2: sst > 0 ? 1 - sse / sst : 0 };
}

// intervals: output of intervalsOf(entries, skipRestarts). Picks the heating-limit temperature (base) that fits best.
export function fitModel(intervals, getT, { minPoints = 6, minR2 = 0.15 } = {}) {
  let best = null;
  for (let base = 10; base <= 20; base++) {
    const pts = [];
    for (const iv of intervals) {
      const { hdd, meanT, missing } = hddBetween(getT, iv.start, iv.end, base);
      if (missing > 0.2 || meanT == null) continue;
      pts.push({ x: hdd / iv.dt, y: iv.bags / iv.dt, w: iv.dt, meanT, start: iv.start, end: iv.end });
    }
    if (pts.length < minPoints) continue;
    const fit = wls(pts);
    if (fit && (!best || fit.sse < best.sse)) best = { ...fit, base, n: pts.length, pts };
  }
  return best && best.r2 >= minR2 ? best : null;
}

export const rateAt = (model, T) => model.k * Math.max(0, model.base - T) + model.b;

// Walk forward hour by hour from the last refill (real temps so far, forecast after) until the expected use equals what was added.
export function predictWithModel(entries, model, getT, { levelAfter, now = Date.now(), fallbackT = 5 } = {}) {
  const rs = refillsOf(entries);
  if (!model || rs.length < 2) return null;
  const last = rs[rs.length - 1];
  const level = Number(levelAfter) > 0 ? Number(levelAfter) : last.bags;
  const T = (ts) => { const v = getT(ts); return typeof v === 'number' ? v : fallbackT; };
  const perHour = (hourStart) => rateAt(model, T(hourStart + 1)) / 24;
  const use = (from, to) => {
    let sum = 0;
    for (let t = from; t < to;) {
      const hs = Math.floor(t / HOUR) * HOUR, end = Math.min(hs + HOUR, to);
      sum += perHour(hs) * ((end - t) / HOUR);
      t = end;
    }
    return sum;
  };
  let cum = 0, refillTs = null;
  const limit = last.endTs + 30 * DAY;
  for (let t = last.endTs; t < limit;) {
    const hs = Math.floor(t / HOUR) * HOUR, end = hs + HOUR;
    const u = perHour(hs) * ((end - t) / HOUR);
    if (u > 0 && cum + u >= level) { refillTs = t + ((level - cum) / u) * (end - t); break; }
    cum += u; t = end;
  }
  if (refillTs == null) return null;
  const gaps = intervalsOf(entries).slice(-5).map((x) => x.dt);
  const gap = gaps.length ? gaps.reduce((s, x) => s + x, 0) / gaps.length : 2;
  return {
    ts: refillTs,
    bags: Math.max(1, Math.round(use(refillTs, refillTs + gap * DAY))),
    basis: 'temp',
    rateNow: rateAt(model, T(now)),
  };
}

// Mean temperature of the last `days` days of known data (used when the forecast runs out)
export function recentMean(getT, now = Date.now(), days = 7) {
  let s = 0, n = 0;
  for (let t = now - days * DAY; t < now; t += HOUR) { const v = getT(t); if (typeof v === 'number') { s += v; n++; } }
  return n ? s / n : null;
}
