/*
 * ECC signage: the Emergency Communications Center's screens show slides, designed slides, pictures, videos, web
 * pages, announcements, upcoming calendar events, QR codes, live video, a clock and countdowns, and emergency alerts
 * above everything else.
 *
 * - Content and schedules live in data/ (content.json and media/), edited at /signage/admin (its own password).
 * - It does no work while nobody uses it: calendar feeds are read every 15 minutes only if there are any, alert feeds
 *   only while alerts are on with a source added, ffmpeg only while a screen shows the live video.
 * - Calendar feeds are iCal addresses (Google Calendar's "secret address in iCal format", Outlook / Microsoft 365's
 *   published ICS link...). They stay on the server; screens only get the events.
 * - Data tiles (datasrc.js): JSON data sources read only while a screen shows a tile; addresses and tokens stay on the
 *   server, screens only get the values the tiles pick out.
 * - Weather (weather.js): radar loops and SPC outlook maps as designed-slide layers, read only while a screen shows one.
 * - Emergency alerts (cap.js) are read from feeds, or pushed by an alerting platform to
 *   /api/signage/cap-webhook/<secret>: the only signage address worth opening to the internet (see README).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createCap } = require('./cap');
const { createLive, URL_OK } = require('./live');
const { createData } = require('./datasrc');
const { createWeather } = require('./weather');

const MEDIA_EXT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
                    '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };
const MAX_UPLOAD = 2 * 1024 * 1024 * 1024;          // 2 GB per file
const TYPES = ['image', 'video', 'web', 'text', 'calendar', 'clock', 'live', 'countdown', 'design'];
// Designed slides (public/design.js): a 1920x1080 canvas with a background and layers
const LAYER_KINDS = ['text', 'countdown', 'clock', 'image', 'video', 'live', 'events', 'shape', 'qr', 'web', 'tile', 'radar', 'outlook'];
const RADAR_VIEWS = ['national', 'southeast', 'tennessee', 'local', 'custom'];
// A web page's address (web page slides and layers, which screens load): http(s) only, never with a user name or
// password in it, nor a query parameter that looks like a secret (use a data source's token for that instead)
const SECRET_PARAM = /^(token|access_?token|auth_?token|api_?key|apikey|secret|client_?secret|password|passwd|pwd)$/i;
function pageUrl(v) {
  const t = String(v == null ? '' : v).trim().slice(0, 2000);
  let u; try { u = new URL(t); } catch { return ''; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return '';
  for (const k of u.searchParams.keys()) if (SECRET_PARAM.test(k)) return '';
  return t;
}
// A data source's address: http(s), no user name or password (the token goes in a header instead)
function sourceUrl(v) {
  const t = String(v == null ? '' : v).trim().slice(0, 2000);
  let u; try { u = new URL(t); } catch { return ''; }
  return /^https?:$/.test(u.protocol) && !u.username && !u.password ? t : '';
}
const numOrNull = (v, lo, hi) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Math.max(lo, Math.min(hi, Number(v))));
const FONTS = ['Inter', 'Montserrat', 'Oswald', 'Playfair Display', 'System'];
const hex = v => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : '');
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : d; };
// A countdown's date and time, as a datetime-local input gives it ("2026-12-31T23:59", the screens' local time)
const dateTime = v => { const m = String(v || '').trim().match(/^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)/); return m ? `${m[1]}T${m[2]}:${m[3]}` : ''; };
function cleanDesign(s) {
  const b = s.bg || {}, txt = (v, n) => String(v == null ? '' : v).slice(0, n);
  return {
    bg: { kind: ['color', 'gradient', 'image', 'video', 'live'].includes(b.kind) ? b.kind : 'color', color: hex(b.color) || '#0b0d10', color2: hex(b.color2) || '#14213d',
      angle: num(b.angle, 0, 360, 135), media: path.basename(txt(b.media, 200)), fit: b.fit === 'contain' ? 'contain' : 'cover', motion: b.motion === 'zoom' ? 'zoom' : 'none',
      dim: num(b.dim, 0, 90, 0), tint: hex(b.tint), tintOpacity: num(b.tintOpacity, 0, 100, 0), sound: b.sound === true },
    layers: (Array.isArray(s.layers) ? s.layers : []).slice(0, 40).filter(l => l && LAYER_KINDS.includes(l.kind)).map((l, i) => {
      const st = l.style || {};
      return { id: txt(l.id || 'l' + i, 20).replace(/[^\w-]/g, ''), kind: l.kind, hidden: l.hidden === true, name: txt(l.name, 60),
        x: num(l.x, -1920, 3840, 0), y: num(l.y, -1080, 2160, 0), w: num(l.w, 8, 3840, 400), h: num(l.h, 8, 2160, 200),
        text: txt(l.text, 2000), at: dateTime(l.at), after: txt(l.after, 120), format: ['ampm', 'time', 'date', 'datetime'].includes(l.format) ? l.format : 'ampm',
        media: path.basename(txt(l.media, 200)), sound: l.sound === true,
        fit: l.kind === 'text' ? l.fit !== false : l.kind === 'web' ? (['zoom', 'contain', 'cover'].includes(l.fit) ? l.fit : 'zoom') : l.fit === 'contain' ? 'contain' : 'cover',
        ...(l.kind === 'web' ? { url: pageUrl(l.url), reload: num(l.reload, 0, 1440, 0), zoom: num(l.zoom, 10, 400, 100),   // fit: zoom (zoom %), contain/cover (the page at pageW x pageH, scaled)
          pageW: num(l.pageW, 320, 3840, 1920), pageH: num(l.pageH, 240, 2160, 1080) } : {}),
        ...(l.kind === 'tile' ? { source: txt(l.source, 40).replace(/[^a-z0-9-]/g, ''), path: txt(l.path, 200).trim(), label: txt(l.label, 120),
          fmt: ['number', 'duration', 'percent', 'fraction', 'text'].includes(l.fmt) ? l.fmt : 'number', decimals: num(l.decimals, 0, 3, 0), unit: txt(l.unit, 20),
          warn: numOrNull(l.warn, -1e12, 1e12), alarm: numOrNull(l.alarm, -1e12, 1e12), low: l.low === true,   // low: lower is worse
          listPath: txt(l.listPath, 200).trim(), listFields: txt(l.listFields, 200) } : {}),
        ...(l.kind === 'radar' ? { view: RADAR_VIEWS.includes(l.view) ? l.view : 'local', label: txt(l.label, 80),
          lat: numOrNull(l.lat, 18, 50) ?? 36.12, lon: numOrNull(l.lon, -130, -60) ?? -84.2, miles: num(l.miles, 10, 3000, 100),   // (custom view: its center and width)
          loop: [0, 30, 60, 90, 120, 180].includes(Number(l.loop)) ? Number(l.loop) : 60, speed: num(l.speed, 150, 2000, 500),
          warnings: l.warnings !== false, legend: l.legend !== false, pin: l.pin !== false } : {}),
        ...(l.kind === 'outlook' ? { day: ['1', '2', '3', '48'].includes(String(l.day)) ? String(l.day) : '1',
          otype: ['cat', 'torn', 'hail', 'wind', 'prob'].includes(l.otype) ? l.otype : 'cat' } : {}),
        count: num(l.count, 1, 12, 4), groupDays: l.groupDays !== false,
        dark: hex(l.dark) || '#000000', light: l.light === '' ? '' : hex(l.light) || '#ffffff',   // (QR code; light '' = see-through)
        anim: ['none', 'fade', 'rise', 'zoom', 'left'].includes(l.anim) ? l.anim : 'none', delay: num(l.delay, 0, 5000, 0),
        style: { font: FONTS.includes(st.font) ? st.font : 'Inter', size: num(st.size, 8, 600, 64), weight: num(st.weight, 100, 900, 700), color: hex(st.color) || '#ffffff',
          align: ['left', 'center', 'right'].includes(st.align) ? st.align : 'left', valign: ['top', 'middle', 'bottom'].includes(st.valign) ? st.valign : 'middle',
          bg: hex(st.bg), bg2: hex(st.bg2), angle: num(st.angle, 0, 360, 90), bgOpacity: num(st.bgOpacity, 0, 100, 100), radius: num(st.radius, 0, 1000, 0),
          padding: num(st.padding, 0, 400, 0), border: num(st.border, 0, 40, 0), borderColor: hex(st.borderColor) || '#ffffff', shadow: st.shadow === true,
          boxShadow: st.boxShadow === true, opacity: num(st.opacity, 0, 100, 100), blur: num(st.blur, 0, 40, 0), upper: st.upper === true,
          spacing: num(st.spacing, -10, 100, 0), lineHeight: num(st.lineHeight, 70, 250, 115) } };
    }),
  };
}
const CORNERS = ['tl', 'tr', 'bl', 'br'];

// ---------------------------------------------------------------- iCal (RFC 5545), enough for calendar feeds
// Wall-clock time in an IANA time zone -> epoch ms (DST-safe, no libraries)
function zonedToUtc(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  if (!tz) return new Date(y, mo - 1, d, h, mi, s).getTime();                  // floating time: this computer's zone
  const offsetAt = t => {
    try {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit',
        day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
      return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - t;
    } catch { return -new Date(t).getTimezoneOffset() * 60e3; }               // unknown zone name: this computer's offset
  };
  let t = guess - offsetAt(guess);
  t = guess - offsetAt(t);
  return t;
}
// "20261122T090000Z", "20261122T090000" (+TZID), or "20261122" (all day)
function parseIcsTime(value, params) {
  const v = String(value || '').trim(), tz = params.TZID ? params.TZID.replace(/^"|"$/g, '') : '';
  let m = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m || params.VALUE === 'DATE') { m = m || v.match(/^(\d{4})(\d{2})(\d{2})/); return m ? { ms: new Date(+m[1], +m[2] - 1, +m[3]).getTime(), allDay: true, wall: [+m[1], +m[2], +m[3], 0, 0, 0], tz: '' } : null; }
  m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!m) return null;
  const wall = [+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]];
  if (m[7]) return { ms: Date.UTC(wall[0], wall[1] - 1, wall[2], wall[3], wall[4], wall[5]), allDay: false, wall, tz: 'UTC' };
  return { ms: zonedToUtc(...wall, tz), allDay: false, wall, tz };
}
const unesc = s => String(s || '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim();

function parseIcs(text) {
  const lines = String(text).replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const events = [];
  let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = { exdates: [] }; continue; }
    if (line === 'END:VEVENT') { if (cur) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const head = line.slice(0, i), value = line.slice(i + 1);
    const [name, ...ps] = head.split(';');
    const params = Object.fromEntries(ps.map(p => { const j = p.indexOf('='); return [p.slice(0, j).toUpperCase(), p.slice(j + 1)]; }));
    switch (name.toUpperCase()) {
      case 'SUMMARY': cur.title = unesc(value); break;
      case 'LOCATION': cur.location = unesc(value); break;
      case 'DESCRIPTION': cur.description = unesc(value).slice(0, 400); break;
      case 'UID': cur.uid = value.trim(); break;
      case 'STATUS': cur.status = value.trim().toUpperCase(); break;
      case 'DTSTART': cur.start = parseIcsTime(value, params); break;
      case 'DTEND': cur.end = parseIcsTime(value, params); break;
      case 'DURATION': cur.duration = value.trim(); break;
      case 'RRULE': cur.rrule = Object.fromEntries(value.split(';').map(x => x.split('=')).map(([k, v]) => [k.toUpperCase(), v])); break;
      case 'EXDATE': for (const v of value.split(',')) { const t = parseIcsTime(v, params); if (t) cur.exdates.push(t.ms); } break;
      case 'RECURRENCE-ID': cur.recurrenceId = parseIcsTime(value, params); break;
    }
  }
  return events;
}
function durationMs(d) {   // "PT1H30M", "P1D"
  const m = String(d || '').match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  return m ? (((+m[1] || 0) * 7 + (+m[2] || 0)) * 86400 + (+m[3] || 0) * 3600 + (+m[4] || 0) * 60 + (+m[5] || 0)) * 1000 : 0;
}
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
// Every start (epoch ms) of an event between from and to, following its RRULE (daily, weekly, monthly, yearly)
function occurrences(ev, from, to) {
  const s = ev.start; if (!s) return [];
  if (!ev.rrule) return [s.ms];
  const r = ev.rrule, freq = r.FREQ, iv = Math.max(1, +r.INTERVAL || 1), count = +r.COUNT || 0;
  const until = r.UNTIL ? (parseIcsTime(r.UNTIL, {}) || {}).ms : Infinity;
  const [y0, mo0, d0, h, mi, se] = s.wall;
  // each occurrence at the same wall-clock time in the event's own zone (so DST changes are right)
  const mk = (y, mo, d) => (s.allDay ? new Date(y, mo - 1, d).getTime() : s.tz === 'UTC' ? Date.UTC(y, mo - 1, d, h, mi, se) : zonedToUtc(y, mo, d, h, mi, se, s.tz));
  const byday = r.BYDAY ? r.BYDAY.split(',') : [];
  const out = []; let n = 0;
  const push = t => { if (t < s.ms) return true; if (t > until) return false; n++; if (count && n > count) return false; if (t >= from && t <= to) out.push(t); return t <= to; };
  const date = (y, mo, d) => new Date(Date.UTC(y, mo - 1, d));
  for (let k = 0, guard = 0; guard < 2000; k++, guard++) {
    if (freq === 'DAILY') { const d = date(y0, mo0, d0 + k * iv); if (!push(mk(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()))) break; }
    else if (freq === 'WEEKLY') {
      const wk = date(y0, mo0, d0 + k * 7 * iv), wd0 = wk.getUTCDay();
      const days = byday.length ? byday.map(x => DAYS.indexOf(x.slice(-2))).filter(x => x >= 0).sort((a, b) => ((a - wd0 + 7) % 7) - ((b - wd0 + 7) % 7)) : [wd0];
      let more = true;
      for (const wd of days) { const d = date(wk.getUTCFullYear(), wk.getUTCMonth() + 1, wk.getUTCDate() + ((wd - wd0 + 7) % 7)); if (!push(mk(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()))) { more = false; break; } }
      if (!more) break;
    } else if (freq === 'MONTHLY') {
      const first = date(y0, mo0 + k * iv, 1), y = first.getUTCFullYear(), mo = first.getUTCMonth() + 1, dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
      let days = [];
      if (byday.length) for (const b of byday) {          // "2SU" = second Sunday, "-1FR" = last Friday
        const mm = b.match(/^(-?\d)?(SU|MO|TU|WE|TH|FR|SA)$/); if (!mm) continue;
        const wd = DAYS.indexOf(mm[2]), nth = mm[1] ? +mm[1] : 0;
        const all = []; for (let d = 1; d <= dim; d++) if (date(y, mo, d).getUTCDay() === wd) all.push(d);
        days.push(...(nth > 0 ? [all[nth - 1]] : nth < 0 ? [all[all.length + nth]] : all));
      } else days = (r.BYMONTHDAY ? r.BYMONTHDAY.split(',').map(Number) : [d0]).map(d => (d < 0 ? dim + 1 + d : d));
      days = days.filter(d => d >= 1 && d <= dim).sort((a, b) => a - b);
      let more = true;
      for (const d of days) if (!push(mk(y, mo, d))) { more = false; break; }
      if (!more) break;
    } else if (freq === 'YEARLY') { if (!push(mk(y0 + k * iv, mo0, d0))) break; }
    else break;
  }
  return out;
}
// All events (expanded) from a feed, between from and to
function eventsBetween(text, from, to, cal) {
  const evs = parseIcs(text), out = [], overrides = new Map();
  for (const e of evs) if (e.recurrenceId && e.uid) overrides.set(e.uid + '|' + e.recurrenceId.ms, e);
  for (const e of evs) {
    if (!e.start || e.status === 'CANCELLED') continue;
    const len = e.end ? e.end.ms - e.start.ms : e.duration ? durationMs(e.duration) : (e.start.allDay ? 86400e3 : 0);
    if (e.recurrenceId) { if (e.start.ms + len >= from && e.start.ms <= to) out.push(one(e, e.start.ms, len, cal)); continue; }
    for (const t of occurrences(e, from - len, to)) {
      if (e.exdates.includes(t) || overrides.has(e.uid + '|' + t)) continue;
      if (t + len >= from) out.push(one(e, t, len, cal));
    }
  }
  return out;
}
function one(e, t, len, cal) {
  return { title: e.title || 'Event', start: t, end: t + len, allDay: !!e.start.allDay, location: e.location || '', calendar: cal.name || '', color: cal.color || '' };
}

// ---------------------------------------------------------------- the module
function createSignage(ctx) {
  // ctx: { dataDir (content.json, media/, pushed-alerts.json), serveFile(res, name), log, fetchWithTimeout,
  //        ffmpegPath(): the ffmpeg program, for live video,
  //        auth: { hasPassword(), check(pw), signedIn(req), signIn(res), signOut(res), setup(pw) } }
  const dir = ctx.dataDir, mediaDir = path.join(dir, 'media'), file = path.join(dir, 'content.json');
  const blankDisplay = () => ({ defaultSeconds: 10, transition: 'fade', ticker: true, tickerEvents: true, eventDays: 14,
    pinLat: '', pinLon: '', pinLabel: 'ECC',   // where the center is: a pin on the radar maps (blank = no pin)
    box: { when: 'off', corner: 'br', size: 'medium', sound: false },
    countdown: { enabled: false, at: '', label: 'Starts in', within: 60, corner: 'tr' } });
  const blankLive = () => ({ source: 'off', video: '', audio: '', url: '', quality: '720' });
  const blank = () => ({ display: blankDisplay(),
                         calendars: [], dataSources: [], slides: [], playlists: [], alerts: blankAlerts(), live: blankLive() });
  const blankAlerts = () => ({ enabled: false, sources: [], minSeverity: 'Moderate', takeover: 'now', always: '', ignore: '', pollSeconds: 60, publicBase: '' });
  let content = blank();
  try { const c = JSON.parse(fs.readFileSync(file, 'utf8')); content = { ...blank(), ...c, alerts: { ...blankAlerts(), ...(c.alerts || {}) }, live: { ...blankLive(), ...(c.live || {}) },
    display: { ...blankDisplay(), ...(c.display || {}), box: { ...blankDisplay().box, ...((c.display || {}).box || {}) }, countdown: { ...blankDisplay().countdown, ...((c.display || {}).countdown || {}) } } }; } catch { /* first time */ }
  // Emergency alerts (CAP): only fetched while turned on with a source added
  const pushedFile = path.join(dir, 'pushed-alerts.json');
  const cap = createCap({ config: () => content.alerts, fetchWithTimeout: ctx.fetchWithTimeout, log: ctx.log, store: {
    load: () => JSON.parse(fs.readFileSync(pushedFile, 'utf8')),
    save: o => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(pushedFile + '.tmp', JSON.stringify(o)); fs.renameSync(pushedFile + '.tmp', pushedFile); } } });
  // Live video (live.js): ffmpeg only while a screen shows it
  const live = createLive({ config: () => content.live, ffmpegPath: () => (ctx.ffmpegPath && ctx.ffmpegPath()) || 'ffmpeg', log: ctx.log });
  let events = [], eventsAt = 0, eventsErr = {};
  // Data sources for data tiles (datasrc.js): read only while a screen shows a tile
  const data = createData({ sources: () => content.dataSources || [], fetchWithTimeout: ctx.fetchWithTimeout, log: ctx.log });
  // the center's pin on the radar maps (Display settings), or none
  const pinOf = () => { const d = content.display || {}; return typeof d.pinLat === 'number' && typeof d.pinLon === 'number' ? { lat: d.pinLat, lon: d.pinLon, label: d.pinLabel || '' } : null; };
  const weather = createWeather({ fetchWithTimeout: ctx.fetchWithTimeout, log: ctx.log, mapFile: ctx.weatherMap, testBase: process.env.SIGNAGE_WEATHER_TEST_BASE });

  function save(next) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(next, null, 1)); fs.renameSync(file + '.tmp', file);
    content = next;
  }
  // What the content area may save: tidy and limit everything
  const clip = (v, n) => String(v == null ? '' : v).slice(0, n);
  const hhmm = v => (/^([01]?\d|2[0-3]):[0-5]\d$/.test(String(v || '').trim()) ? String(v).trim().padStart(5, '0') : '');
  const ymd = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim()) ? String(v).trim() : '');
  // Playlists: named lists for different screens (/signage?p=<id>); a slide shows on the ones it names, or on all
  function cleanPlaylists(list) {
    const out = [], ids = new Set();
    for (const x of (Array.isArray(list) ? list : []).slice(0, 30)) {
      const name = clip(x && x.name, 60).trim(); if (!name) continue;
      let id = clip(x.id || name, 40).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'screen', base = id, n = 2;
      while (ids.has(id)) id = base + '-' + n++;
      ids.add(id); out.push({ id, name });
    }
    return out;
  }
  function clean(c) {
    const d = c && c.display || {}, playlists = cleanPlaylists(c.playlists), pids = new Set(playlists.map(x => x.id));
    return {
      display: { defaultSeconds: Math.max(3, Math.min(600, Number(d.defaultSeconds) || 10)), transition: d.transition === 'cut' ? 'cut' : 'fade',
                 ticker: d.ticker !== false, tickerEvents: d.tickerEvents !== false,
                 eventDays: Math.max(1, Math.min(60, Number(d.eventDays) || 14)),
                 pinLat: numOrNull(d.pinLat, 18, 50) ?? '', pinLon: numOrNull(d.pinLon, -130, -60) ?? '', pinLabel: clip(d.pinLabel, 30).trim(),
                 box: (b => ({ when: b.when === 'always' ? 'always' : 'off', corner: CORNERS.includes(b.corner) ? b.corner : 'br',
                   size: ['small', 'medium', 'large'].includes(b.size) ? b.size : 'medium', sound: b.sound === true }))(d.box || {}),
                 countdown: (k => ({ enabled: k.enabled === true && !!dateTime(k.at), at: dateTime(k.at), label: clip(k.label, 80),
                   within: Math.max(1, Math.min(43200, Number(k.within) || 60)), corner: CORNERS.includes(k.corner) ? k.corner : 'tr' }))(d.countdown || {}) },
      live: (l => ({ source: ['off', 'device', 'url'].includes(l.source) ? l.source : 'off', video: clip(l.video, 300), audio: clip(l.audio, 300),
        url: URL_OK.test(String(l.url || '').trim()) ? clip(l.url, 2000).trim() : '', quality: ['480', '720', '1080'].includes(String(l.quality)) ? String(l.quality) : '720' }))(c.live || {}),
      calendars: (Array.isArray(c.calendars) ? c.calendars : []).slice(0, 12).map(x => ({ name: clip(x.name, 60), url: clip(x.url, 2000).trim(), color: clip(x.color, 20) }))
        .filter(x => /^(https?|webcal):\/\//i.test(x.url)),
      dataSources: cleanSources(c.dataSources),
      alerts: cleanAlerts(c.alerts || {}),
      playlists,
      slides: (Array.isArray(c.slides) ? c.slides : []).slice(0, 200).map((s, i) => ({
        id: clip(s.id || ('s' + Date.now().toString(36) + i), 40).replace(/[^\w-]/g, ''),
        type: TYPES.includes(s.type) ? s.type : 'text', title: clip(s.title, 120), enabled: s.enabled !== false,
        media: path.basename(clip(s.media, 200)), url: s.type === 'web' ? pageUrl(s.url) : clip(s.url, 2000).trim(), fit: s.fit === 'contain' ? 'contain' : 'cover',
        seconds: s.seconds === '' || s.seconds == null ? null : Math.max(3, Math.min(3600, Number(s.seconds) || 10)),
        heading: clip(s.heading, 200), body: clip(s.body, 2000), bg: clip(s.bg, 30), color: clip(s.color, 30),
        days: (Array.isArray(s.days) ? s.days : []).map(Number).filter(x => x >= 0 && x <= 6),
        from: hhmm(s.from), to: hhmm(s.to), startDate: ymd(s.startDate), endDate: ymd(s.endDate),
        sound: s.sound === true, at: dateTime(s.at), after: clip(s.after, 120),
        playlists: (Array.isArray(s.playlists) ? s.playlists : []).map(String).filter(id => pids.has(id)),   // [] = every screen
        ...(s.type === 'design' ? { design: cleanDesign(s.design || {}), bar: s.bar === true } : {}),
      })),
    };
  }
  // Data sources: an address, how often to read it, an optional header token (kept here, never sent to screens)
  function cleanSources(list) {
    const out = [], ids = new Set();
    for (const x of (Array.isArray(list) ? list : []).slice(0, 12)) {
      if (!x) continue;
      const url = sourceUrl(x.url); if (!url) continue;
      const name = clip(x.name, 60).trim();
      let id = clip(x.id || name || 'source', 40).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'source', base = id, n = 2;
      while (ids.has(id)) id = base + '-' + n++;
      ids.add(id);
      out.push({ id, name, url, pollSeconds: num(x.pollSeconds, 5, 3600, 60), staleMinutes: num(x.staleMinutes, 1, 1440, 10),
        header: /^[A-Za-z0-9-]{1,60}$/.test(String(x.header || '')) ? String(x.header) : 'Authorization',
        token: clip(x.token, 2000).replace(/[\r\n]/g, '').trim(), updatedPath: clip(x.updatedPath, 200).trim() });
    }
    return out;
  }
  // The content area never gets a token back, only whether there is one; saving with the token box empty keeps it
  const forAdmin = c => ({ ...c, dataSources: (c.dataSources || []).map(({ token, ...s }) => ({ ...s, token: '', hasToken: !!token })) });
  function keepTokens(incoming) {
    for (const x of (Array.isArray(incoming && incoming.dataSources) ? incoming.dataSources : [])) {
      if (!x || x.token || x.clearToken === true) continue;
      const old = (content.dataSources || []).find(o => o.id === x.id);
      if (old && old.token) x.token = old.token;
    }
    return incoming;
  }
  function cleanAlerts(a) {
    const SEVS = ['Extreme', 'Severe', 'Moderate', 'Minor', 'Unknown'];
    return { enabled: a.enabled === true, minSeverity: SEVS.includes(a.minSeverity) ? a.minSeverity : 'Moderate',
      takeover: ['now', 'severe', 'extreme', 'off'].includes(a.takeover) ? a.takeover : 'now',
      always: clip(a.always, 600), ignore: clip(a.ignore, 600), pollSeconds: Math.max(30, Math.min(900, Number(a.pollSeconds) || 60)),
      publicBase: /^https?:\/\/[^\s/]+/i.test(String(a.publicBase || '').trim()) ? clip(a.publicBase, 300).trim().replace(/\/+$/, '') : '',
      sources: (Array.isArray(a.sources) ? a.sources : []).slice(0, 8).map(x => {
        const kind = ['url', 'webhook'].includes(x.kind) ? x.kind : 'nws', s = { name: clip(x.name, 60), kind, area: clip(x.area, 300).trim(), url: clip(x.url, 2000).trim(), match: clip(x.match, 300) };
        if (kind === 'webhook') Object.assign(s, {
          token: /^[a-f0-9]{32,64}$/.test(String(x.token || '')) ? x.token : crypto.randomBytes(20).toString('hex'),   // empty = make a new secret
          minutes: Math.max(5, Math.min(1440, Number(x.minutes) || 60)), severity: ['Extreme', 'Severe', 'Moderate', 'Minor'].includes(x.severity) ? x.severity : 'Severe',
          tests: x.tests === true, fields: clip(x.fields, 600), only: clip(x.only, 600) });
        return s;
      }).filter(x => x.kind === 'webhook' || (x.kind === 'nws' ? x.area : /^https?:\/\//i.test(x.url))) };
  }
  // A webhook's secret, checked in constant time
  function webhookFor(token) {
    const t = Buffer.from(String(token || ''));
    return content.alerts.sources.find(s => s.kind === 'webhook' && s.token.length === t.length && crypto.timingSafeEqual(Buffer.from(s.token), t)) || null;
  }
  const hits = new Map();   // ip -> [times]: a webhook gets at most 60 messages a minute from one address
  function tooMany(ip) {
    const now = Date.now(), l = (hits.get(ip) || []).filter(t => now - t < 60e3); l.push(now); hits.set(ip, l);
    if (hits.size > 500) for (const [k, v] of hits) if (now - v[v.length - 1] > 60e3) hits.delete(k);
    return l.length > 60;
  }
  // Is a slide scheduled to show at this moment (this computer's local time)?
  function onNow(s, now = new Date()) {
    if (!s.enabled) return false;
    const p2 = n => String(n).padStart(2, '0'), today = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`, hm = `${p2(now.getHours())}:${p2(now.getMinutes())}`;
    if (s.startDate && today < s.startDate) return false;
    if (s.endDate && today > s.endDate) return false;
    if (s.days.length && !s.days.includes(now.getDay())) return false;
    if (s.from && s.to) return s.from <= s.to ? hm >= s.from && hm < s.to : hm >= s.from || hm < s.to;   // (overnight windows too)
    if (s.from) return hm >= s.from;
    if (s.to) return hm < s.to;
    return true;
  }

  // Calendar feeds: read every 15 minutes, only when there are any
  async function refreshEvents(force) {
    const cals = content.calendars || [];
    if (!cals.length) { events = []; return; }
    if (!force && Date.now() - eventsAt < 15 * 60e3) return;
    eventsAt = Date.now();
    const from = Date.now() - 6 * 3600e3, to = Date.now() + (content.display.eventDays || 14) * 86400e3;
    const all = [];
    for (const c of cals) {
      try {
        const r = await ctx.fetchWithTimeout(c.url.replace(/^webcal:/i, 'https:'), {}, 15000);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const text = await r.text();
        if (!/BEGIN:VCALENDAR/.test(text)) throw new Error('that address didn’t return a calendar (iCal)');
        all.push(...eventsBetween(text, from, to, c));
        delete eventsErr[c.url];
      } catch (e) { eventsErr[c.url] = e.message; ctx.log(`Signage: calendar "${c.name || c.url.slice(0, 40)}": ${e.message}`); }
    }
    events = all.sort((a, b) => a.start - b.start).slice(0, 300);
  }
  setInterval(() => refreshEvents(false).catch(() => {}), 60e3);
  setTimeout(() => refreshEvents(true).catch(() => {}), 3000);

  // ---- HTTP
  const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  const readRaw = (req, max) => new Promise((resolve, reject) => {
    const parts = []; let n = 0;
    req.on('data', d => { n += d.length; if (n > max) { reject(new Error('too large')); req.destroy(); } else parts.push(d); });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8'))); req.on('error', reject);
  });
  const readBody = (req, max) => new Promise((resolve, reject) => {
    let b = ''; req.on('data', d => { b += d; if (b.length > max) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } });
  });
  function sendMedia(req, res, name) {   // with byte ranges, which Safari needs to play video
    const f = path.join(mediaDir, path.basename(name)), type = MEDIA_EXT[path.extname(f).toLowerCase()];
    let st; try { st = fs.statSync(f); } catch { res.writeHead(404); return res.end(); }
    if (!type) { res.writeHead(404); return res.end(); }
    const range = String(req.headers.range || '').match(/^bytes=(\d*)-(\d*)$/);
    const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' };
    if (range) {
      let a = range[1] === '' ? st.size - +range[2] : +range[1], z = range[1] !== '' && range[2] !== '' ? +range[2] : st.size - 1;
      if (a < 0) a = 0; if (z >= st.size) z = st.size - 1;
      if (a > z) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...head, 'Content-Range': `bytes ${a}-${z}/${st.size}`, 'Content-Length': z - a + 1 });
      return fs.createReadStream(f, { start: a, end: z }).pipe(res);
    }
    res.writeHead(200, { ...head, 'Content-Length': st.size });
    fs.createReadStream(f).pipe(res);
  }
  function mediaList() {
    try { return fs.readdirSync(mediaDir).filter(f => MEDIA_EXT[path.extname(f).toLowerCase()]).map(f => { const st = fs.statSync(path.join(mediaDir, f)); return { name: f, size: st.size, type: MEDIA_EXT[path.extname(f).toLowerCase()].split('/')[0], at: st.mtimeMs }; }).sort((a, b) => b.at - a.at); }
    catch { return []; }
  }

  async function handle(req, res, url) {
    const p = url.pathname;
    if (p === '/signage' || p === '/signage/') return ctx.serveFile(res, 'signage.html'), true;
    if (p === '/signage/admin' || p === '/signage/admin/') return ctx.serveFile(res, 'signage-admin.html'), true;
    if (p.startsWith('/signage/media/')) return sendMedia(req, res, decodeURIComponent(p.slice('/signage/media/'.length))), true;
    // What a screen shows now (no sign-in: screens; no calendar addresses)
    if (p === '/api/signage/now') {
      await refreshEvents(false).catch(() => {});
      const now = Date.now(), d = content.display, b = d.box || {};
      // which screen: /signage?p=dispatch-floor -> that playlist's slides (and those for every screen); unknown or none: all of them
      const pl = (content.playlists || []).find(x => x.id === String(url.searchParams.get('p') || '').toLowerCase()) || null;
      const forScreen = s => !pl || !(s.playlists || []).length || s.playlists.includes(pl.id);
      return json(res, 200, { display: d, now, playlist: pl,
        live: { enabled: live.enabled(), box: live.enabled() && b.when === 'always' },
        slides: content.slides.filter(s => forScreen(s) && onNow(s)).map(({ url, ...s }) => ({ ...s, url: s.type === 'web' ? url : '' })),
        events: events.filter(e => e.end >= now && e.start <= now + d.eventDays * 86400e3).slice(0, 60) }), true;
    }
    // Data tiles: the values for one designed slide's tiles, asked for every 15 s while it's on screen. Only that slide's
    // tiles, only the values they pick out: no addresses, tokens or whole JSON.
    if (p === '/api/signage/data') {
      const s = content.slides.find(x => x.id === String(url.searchParams.get('slide') || '') && x.type === 'design' && x.enabled);
      const tiles = s ? s.design.layers.filter(l => l.kind === 'tile' && !l.hidden) : [];
      return json(res, 200, { now: Date.now(), tiles: tiles.length ? await data.values(tiles) : {} }), true;
    }
    // Weather layers: radar loops and outlook maps for one designed slide, asked for every minute while it's on screen
    if (p === '/api/signage/weather') {
      const s = content.slides.find(x => x.id === String(url.searchParams.get('slide') || '') && x.type === 'design' && x.enabled);
      const wl = s ? s.design.layers.filter(l => (l.kind === 'radar' || l.kind === 'outlook') && !l.hidden) : [];
      return json(res, 200, { now: Date.now(), layers: wl.length ? await weather.values(wl, pinOf()) : {} }), true;
    }
    if (p.startsWith('/signage/wx/img/')) return weather.serve(res, p.slice('/signage/wx/img/'.length)), true;
    // Emergency alerts: asked for often (every 15 s) by each screen, so tiny
    if (p === '/api/signage/alerts') return json(res, 200, { alerts: cap.forScreens() }), true;
    // Live video, for screens
    if (p.startsWith('/signage/live/')) return live.handle(req, res, p), true;
    if (/^\/signage\/vendor\/[\w.-]+\.js$/.test(p)) return ctx.serveFile(res, p.slice('/signage/'.length)), true;   // hls.js, qrcode.js
    if (p === '/signage/design.js' || p === '/signage/designer.js') return ctx.serveFile(res, p.slice('/signage/'.length)), true;
    if (p === '/signage/vendor/fonts/fonts.css' || /^\/signage\/vendor\/fonts\/[a-z-]+\.woff2$/.test(p)) return ctx.serveFile(res, p.slice('/signage/'.length)), true;
    // Alerts pushed by an alerting platform: the secret is the last part of the address (or an X-Webhook-Token /
    // Authorization: Bearer header on /api/signage/cap-webhook). A wrong secret looks like any unknown address.
    if (p === '/api/signage/cap-webhook' || p.startsWith('/api/signage/cap-webhook/')) {
      const auth = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)/i);
      const src = webhookFor(p.slice('/api/signage/cap-webhook/'.length) || req.headers['x-webhook-token'] || (auth && auth[1]));
      if (!src) return json(res, 404, { error: 'Not found' }), true;
      if (req.method === 'GET' || req.method === 'HEAD') return json(res, 200, { ok: true, message: 'Signage alert webhook. Send alerts with POST (CAP XML or JSON).' }), true;
      if (req.method !== 'POST' && req.method !== 'PUT') return json(res, 405, { error: 'Use POST' }), true;
      if (tooMany(String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim())) return json(res, 429, { error: 'Too many messages' }), true;
      let body; try { body = await readRaw(req, 1e6); } catch { return json(res, 413, { error: 'Over 1 MB' }), true; }
      const r = cap.receive(src, body, req.headers['content-type']);
      return json(res, r.ok ? 200 : 400, r), true;
    }
    // Sign-in for the content area: the signage tool's own password
    if (p.startsWith('/api/signage/session/')) {
      const r = p.slice('/api/signage/session/'.length), A = ctx.auth;
      if (r === 'status') return json(res, 200, { hasPassword: A.hasPassword(), signedIn: A.signedIn(req) }), true;
      if (req.method !== 'POST' || req.headers['x-signage-admin'] !== '1') return json(res, 403, { error: 'Missing header' }), true;
      let b; try { b = await readBody(req, 4000); } catch { return json(res, 400, { error: 'Bad request' }), true; }
      if (r === 'setup') {
        if (A.hasPassword()) return json(res, 409, { error: 'A password is already set' }), true;
        if (!b.password || String(b.password).length < 6) return json(res, 400, { error: 'Use at least 6 characters' }), true;
        A.setup(String(b.password)); A.signIn(res); return json(res, 200, { ok: true }), true;
      }
      if (r === 'login') {
        if (!A.check(b.password)) { await new Promise(t => setTimeout(t, 1000)); return json(res, 401, { error: 'Wrong password' }), true; }
        A.signIn(res); return json(res, 200, { ok: true }), true;
      }
      if (r === 'logout') { A.signOut(res); return json(res, 200, { ok: true }), true; }
      return json(res, 404, { error: 'Not found' }), true;
    }
    if (!p.startsWith('/api/signage/admin/')) return false;
    if (!ctx.auth.signedIn(req)) return json(res, 401, { error: 'Please sign in' }), true;
    if (req.method !== 'GET' && req.headers['x-signage-admin'] !== '1') return json(res, 403, { error: 'Missing header' }), true;
    const route = p.slice('/api/signage/admin/'.length);
    try {
      if (route === 'content' && req.method === 'GET') return json(res, 200, { content: forAdmin(content), media: mediaList(), calendarErrors: eventsErr, dataStatus: data.status() }), true;
      if (route === 'data-status' && req.method === 'GET') return json(res, 200, { sources: data.status() }), true;
      // the designer's preview of tiles (the same values a screen gets)
      if (route === 'data-preview' && req.method === 'POST') {
        const b = await readBody(req, 200000);
        const tiles = cleanDesign({ layers: Array.isArray(b.layers) ? b.layers : [] }).layers.filter(l => l.kind === 'tile');
        return json(res, 200, { now: Date.now(), tiles: tiles.length ? await data.values(tiles) : {} }), true;
      }
      if (route === 'test-data-source' && req.method === 'POST') {
        const b = (await readBody(req, 8000)).source || {}, old = (content.dataSources || []).find(o => o.id === b.id);
        const src = cleanSources([{ ...b, token: b.token || (b.clearToken ? '' : old ? old.token : '') }])[0];
        if (!src) return json(res, 200, { ok: false, message: 'Enter the JSON address (https://… or http://…), without a user name or password in it' }), true;
        return json(res, 200, await data.test(src)), true;
      }
      if (route === 'weather-preview' && req.method === 'POST') {   // the designer: weather layers not saved yet
        const b = await readBody(req, 200000);
        const wl = cleanDesign({ layers: Array.isArray(b.layers) ? b.layers : [] }).layers.filter(l => l.kind === 'radar' || l.kind === 'outlook');
        return json(res, 200, { now: Date.now(), layers: wl.length ? await weather.values(wl, pinOf()) : {} }), true;
      }
      if (route === 'weather-status' && req.method === 'GET') return json(res, 200, weather.status()), true;
      if (route === 'live-status' && req.method === 'GET') return json(res, 200, live.status()), true;
      if (route === 'live-frame' && req.method === 'GET') return json(res, 200, await live.frame()), true;
      if (route === 'live-devices' && req.method === 'GET') return json(res, 200, await live.devices()), true;
      if (route === 'alerts' && req.method === 'GET') return json(res, 200, { status: cap.status(), active: cap.forScreens() }), true;
      if (route === 'test-alert-source' && req.method === 'POST') {
        const src = cleanAlerts({ sources: [(await readBody(req, 8000)).source || {}] }).sources[0];
        if (!src) return json(res, 200, { ok: false, message: 'Enter an area (NWS) or a feed address (https://…) first' }), true;
        return json(res, 200, await cap.testSource(src)), true;
      }
      if (route === 'send-test-alert' && req.method === 'POST') { const b = await readBody(req, 2000); cap.sendTest(b.seconds, b.takeover); return json(res, 200, { ok: true }), true; }
      if (route === 'clear-test-alert' && req.method === 'POST') { cap.clearTest(); return json(res, 200, { ok: true }), true; }
      if (route === 'clear-pushed' && req.method === 'POST') {   // take down what a webhook pushed (if the platform's all clear never came)
        const src = webhookFor((await readBody(req, 2000)).token);
        if (src) cap.clearPushed(src);
        return json(res, 200, { ok: !!src }), true;
      }
      if (route === 'content' && req.method === 'POST') {
        const next = clean(keepTokens(await readBody(req, 2e6)));
        save(next); refreshEvents(true).catch(() => {}); cap.poll(true).catch(() => {});
        ctx.log(`Signage: content saved (${next.slides.length} slide${next.slides.length === 1 ? '' : 's'}, ${next.calendars.length} calendar${next.calendars.length === 1 ? '' : 's'})`);
        return json(res, 200, { ok: true, content: forAdmin(next) }), true;
      }
      if (route === 'upload' && req.method === 'POST') {
        const name = path.basename(String(url.searchParams.get('name') || '')).replace(/[^\w.\- ]/g, '_').slice(0, 120);
        const ext = path.extname(name).toLowerCase();
        if (!MEDIA_EXT[ext]) return json(res, 400, { error: 'Pictures (PNG, JPEG, GIF, WebP) and videos (MP4, MOV, WebM) only' }), true;
        const len = Number(req.headers['content-length'] || 0);
        if (len > MAX_UPLOAD) return json(res, 413, { error: 'That file is over 2 GB' }), true;
        fs.mkdirSync(mediaDir, { recursive: true });
        let final = name, k = 1;
        while (fs.existsSync(path.join(mediaDir, final))) final = path.basename(name, ext) + '-' + (k++) + ext;   // never overwrite
        const tmp = path.join(mediaDir, '.' + final + '.part');
        await new Promise((resolve, reject) => {
          let got = 0; const out = fs.createWriteStream(tmp);
          req.on('data', d => { got += d.length; if (got > MAX_UPLOAD) { req.destroy(); out.destroy(); reject(new Error('That file is over 2 GB')); } });
          req.pipe(out); out.on('finish', resolve); out.on('error', reject); req.on('error', reject);
        }).catch(e => { try { fs.unlinkSync(tmp); } catch { /* fine */ } throw e; });
        fs.renameSync(tmp, path.join(mediaDir, final));
        return json(res, 200, { ok: true, name: final, media: mediaList() }), true;
      }
      if (route.startsWith('media/') && req.method === 'DELETE') {
        const f = path.join(mediaDir, path.basename(decodeURIComponent(route.slice(6))));
        if (content.slides.some(s => s.media === path.basename(f))) return json(res, 409, { error: 'A slide still uses this file. Remove it from the slide first.' }), true;
        try { fs.unlinkSync(f); } catch { /* gone */ }
        return json(res, 200, { ok: true, media: mediaList() }), true;
      }
      if (route === 'test-calendar' && req.method === 'POST') {
        const { url: u } = await readBody(req, 4000);
        if (!/^(https?|webcal):\/\//i.test(String(u || ''))) return json(res, 400, { ok: false, message: 'Paste the calendar’s iCal address (starts with https:// or webcal://)' }), true;
        try {
          const r = await ctx.fetchWithTimeout(String(u).replace(/^webcal:/i, 'https:'), {}, 15000);
          if (!r.ok) return json(res, 200, { ok: false, message: `The calendar answered HTTP ${r.status}` }), true;
          const text = await r.text();
          if (!/BEGIN:VCALENDAR/.test(text)) return json(res, 200, { ok: false, message: 'That address didn’t return a calendar. Use the iCal (.ics) address, not the calendar’s web page.' }), true;
          const next = eventsBetween(text, Date.now(), Date.now() + 14 * 86400e3, {}).sort((a, b) => a.start - b.start);
          const t = e => new Date(e.start).toLocaleString([], { weekday: 'short', hour: e.allDay ? undefined : 'numeric', minute: e.allDay ? undefined : '2-digit' });
          return json(res, 200, { ok: true, message: `Works: ${next.length} event${next.length === 1 ? '' : 's'} in the next 2 weeks` + (next.length ? ` (next: ${next[0].title}, ${t(next[0])})` : '') }), true;
        } catch (e) { return json(res, 200, { ok: false, message: 'Couldn’t read it: ' + e.message }), true; }
      }
      return json(res, 404, { error: 'Not found' }), true;
    } catch (e) { return json(res, 400, { error: e.message }), true; }
  }
  return { handle, stop: () => { data.stop(); weather.stop(); live.stop('the tool is closing'); }, _test: { parseIcs, eventsBetween, onNow, clean } };
}


module.exports = { createSignage, eventsBetween, parseIcs };
