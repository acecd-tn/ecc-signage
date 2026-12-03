/*
 * Data sources for data tiles (designed-slide layers that show a headline number, e.g. active calls).
 *
 * - The signage server reads each source's JSON itself. Source addresses and tokens stay in data/content.json on this
 *   computer; screens only ever get the values their tiles pick out, never the address, the token or the whole JSON.
 * - Nothing is read while no screen shows a tile: a screen asks /api/signage/data?slide=<id> every 15 seconds while a
 *   slide with tiles is on screen, and a source is read (every pollSeconds) only within WATCH_MS of the last such ask.
 * - "Stale": the source hasn't been read successfully in staleMinutes, or (with updatedPath) the data's own time stamp
 *   is older than that.
 */
'use strict';

const WATCH_MS = Math.max(1000, Number(process.env.SIGNAGE_DATA_WATCH_MS) || 45e3);
const MAX_BYTES = 2 * 1024 * 1024;

// "calls.active", "months.-1.calls911" (negative: from the end), "lines[0].state", "summary.calls for service"
function pick(obj, path) {
  const p = String(path || '').trim();
  if (!p) return obj;
  let o = obj;
  for (const k of p.replace(/\[(-?\d+)\]/g, '.$1').split('.').map(s => s.trim()).filter(Boolean)) {
    if (o == null || typeof o !== 'object') return undefined;
    if (Array.isArray(o)) { if (!/^-?\d+$/.test(k)) return undefined; const i = +k; o = o[i < 0 ? o.length + i : i]; }
    else if (Object.prototype.hasOwnProperty.call(o, k)) o = o[k];
    else return undefined;
  }
  return o;
}
// What a screen may get for one value: numbers, short text; a list's length; nothing else
function scalar(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'string') return v.slice(0, 200);
  if (Array.isArray(v)) return v.length;
  return null;
}
function timeOf(v) {
  if (typeof v === 'number') return v > 1e12 ? v : v * 1000;       // epoch ms or seconds
  const t = Date.parse(String(v || ''));
  return Number.isFinite(t) ? t : null;
}
// Every leaf path in a JSON value (for the content area's Test button: what a tile can show)
function leaves(o, prefix, out, depth) {
  if (out.length >= 60 || depth > 6) return out;
  if (Array.isArray(o)) {
    if (prefix) out.push({ path: prefix, value: `list of ${o.length}` });
    if (o.length) leaves(o[0], prefix ? prefix + '.0' : '0', out, depth + 1);
  } else if (o && typeof o === 'object') {
    for (const k of Object.keys(o)) { if (out.length >= 60) break; leaves(o[k], prefix ? prefix + '.' + k : k, out, depth + 1); }
  } else out.push({ path: prefix, value: o === null ? 'null' : String(o).slice(0, 60) });
  return out;
}

function createData({ sources, fetchWithTimeout, log }) {
  const state = new Map();   // id -> { sig, json, okAt, at, err, wantedAt, inflight, reads }
  const sig = s => JSON.stringify([s.url, s.header, s.token]);
  function st(src) {
    let s = state.get(src.id);
    if (!s || s.sig !== sig(src)) { s = { sig: sig(src), json: undefined, okAt: 0, at: 0, err: '', wantedAt: 0, inflight: null, reads: 0 }; state.set(src.id, s); }
    return s;
  }
  function headers(src) {
    const h = { Accept: 'application/json' };
    if (src.token) h[src.header || 'Authorization'] = (src.header || 'Authorization').toLowerCase() === 'authorization' && !/\s/.test(src.token) ? 'Bearer ' + src.token : src.token;
    return h;
  }
  async function read(src) {
    const r = await fetchWithTimeout(src.url, { headers: headers(src) }, 10000);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const text = await r.text();
    if (text.length > MAX_BYTES) throw new Error('over 2 MB');
    try { return JSON.parse(text); } catch { throw new Error('that address didn’t return JSON'); }
  }
  function refresh(src) {
    const s = st(src);
    if (s.inflight) return s.inflight;
    s.at = Date.now(); s.reads++;
    s.inflight = read(src).then(j => { s.json = j; s.okAt = Date.now(); s.err = ''; },
      e => { if (s.err !== e.message) log(`Signage: data source "${src.name || src.id}": ${e.message}`); s.err = e.message; })
      .finally(() => { s.inflight = null; });
    return s.inflight;
  }
  // Read the sources a screen showed recently, each at its own pace
  const timer = setInterval(() => {
    const now = Date.now();
    for (const src of sources()) {
      const s = state.get(src.id);
      if (!s || s.sig !== sig(src) || now - s.wantedAt > WATCH_MS || s.inflight) continue;
      if (now - s.at >= src.pollSeconds * 1000) refresh(src);
    }
  }, 1000);
  if (timer.unref) timer.unref();

  function staleOf(src, s, now) {
    if (!s.okAt) return true;
    const lim = src.staleMinutes * 60e3;
    if (now - s.okAt > lim) return true;
    if (src.updatedPath) { const t = timeOf(pick(s.json, src.updatedPath)); if (t == null || now - t > lim) return true; }
    return false;
  }
  // The values for a slide's tiles: { layerId: { v, list?, stale, at, err? } }
  async function values(tiles) {
    const byId = new Map(sources().map(s => [s.id, s])), now = Date.now(), first = [];
    for (const t of tiles) {
      const src = byId.get(t.source); if (!src) continue;
      const s = st(src); s.wantedAt = now;
      if (!s.okAt && !s.err) first.push(refresh(src));   // shown for the first time: read it now
    }
    if (first.length) await Promise.race([Promise.allSettled(first), new Promise(r => setTimeout(r, 8000))]);
    const out = {};
    for (const t of tiles) {
      const src = byId.get(t.source);
      if (!src) { out[t.id] = { v: null, stale: true, err: true }; continue; }
      const s = st(src), o = { v: null, stale: staleOf(src, s, Date.now()), at: s.okAt || null };
      if (s.err) o.err = true;
      if (s.json !== undefined) {
        o.v = scalar(pick(s.json, t.path));
        if (t.listPath) {
          const arr = pick(s.json, t.listPath), fields = String(t.listFields || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 6);
          if (Array.isArray(arr)) o.list = arr.slice(0, Math.max(1, Math.min(12, t.count || 5))).map(it => {
            const cells = it && typeof it === 'object' ? (fields.length ? fields.map(f => pick(it, f)) : Object.values(it).filter(x => x == null || typeof x !== 'object').slice(0, 4)) : [it];
            return cells.map(c => (c == null ? '' : typeof c === 'object' ? '' : String(c).slice(0, 80)));
          });
        }
      }
      out[t.id] = o;
    }
    return out;
  }
  // The content area's Test button
  async function test(src) {
    try {
      const j = await read(src);
      const l = leaves(j, '', [], 0);
      const up = src.updatedPath ? timeOf(pick(j, src.updatedPath)) : null;
      return { ok: true, message: `Works: ${l.length} value${l.length === 1 ? '' : 's'} a tile can show` + (src.updatedPath ? (up ? ` · updated ${new Date(up).toLocaleString()}` : ` · no time stamp at “${src.updatedPath}”`) : ''), paths: l };
    } catch (e) { return { ok: false, message: 'Couldn’t read it: ' + e.message }; }
  }
  function status() {
    return sources().map(src => { const s = state.get(src.id) || {}; return { id: src.id, okAt: s.okAt || null, err: s.err || '', watched: !!s.wantedAt && Date.now() - s.wantedAt <= WATCH_MS, reads: s.reads || 0 }; });
  }
  return { values, test, status, stop: () => clearInterval(timer) };
}

module.exports = { createData, pick, scalar };
