/*
 * Digital signage for off-hours: the green room / side stage TV (or any screen) shows slides, videos, web pages,
 * announcements and upcoming calendar events when no service or rehearsal is near, with the next service and
 * rehearsal times along the bottom.
 *
 * Kept apart from the production dashboard on purpose:
 * - Its content and schedules live in data/ (content.json and media/), edited at /signage/admin (its own password).
 *   The dashboard's Settings → Pages only says which pages switch to it, and when.
 * - It does no work while nobody uses it: calendar feeds are read every 15 minutes only if there are any; the player
 *   (/signage) is a separate page that a dashboard page loads only while it's in off-hours mode.
 * - Calendar feeds are iCal addresses (Google Calendar's "secret address in iCal format", Planning Center Calendar's
 *   iCal feed, Outlook...). They stay on the server; screens only get the events.
 * - It's a separate tool (server.js next to this file), on the dashboard's computer or another one. The dashboard
 *   shows its player (/signage) in a frame during off-hours, and gives it the next service times
 *   (/api/dashboard/plan-times on the dashboard); nothing else is shared.
 * - Emergency alerts (cap.js) are read from feeds, or pushed by an alerting platform to
 *   /api/signage/cap-webhook/<secret>: the only signage address worth opening to the internet (see README).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createCap } = require('./cap');
const { createLive, URL_OK } = require('./live');

const MEDIA_EXT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
                    '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };
const MAX_UPLOAD = 2 * 1024 * 1024 * 1024;          // 2 GB per file
const TYPES = ['image', 'video', 'web', 'text', 'calendar', 'services', 'live', 'countdown', 'design'];
// Designed slides (public/design.js): a 1920x1080 canvas with a background and layers
const LAYER_KINDS = ['text', 'countdown', 'clock', 'image', 'video', 'live', 'events', 'services', 'shape', 'qr'];
const FONTS = ['Inter', 'Montserrat', 'Oswald', 'Playfair Display', 'System'];
// SRP actions (cap.js matches them) and the format each is shown in. The actions and directives are the
// Foundation's, word for word, and can't be changed (its terms of use: public/srp/NOTICE.txt); Evacuate and Shelter
// may add a local line. The icons are the Foundation's (public/srp/*.png); the colors are theirs, and can be changed.
const SRP_ACTIONS = ['hold', 'secure', 'lockdown', 'evacuate', 'shelter'];
const SRP_DEFAULTS = {
  hold: { color: '#5c2e77', text: 'In Your Room or Area. Clear the Halls' },
  secure: { color: '#4070d6', text: 'Get Inside. Lock Outside Doors' },
  lockdown: { color: '#c01f25', text: 'Locks, Lights, Out of Sight' },
  evacuate: { color: '#477e26', text: 'To the Announced Location' },
  shelter: { color: '#d87a1d', text: 'Stating Hazard and Safety Strategy' },
};
const SRP_LOCAL = ['evacuate', 'shelter'];   // (localization the terms allow)
const hex = v => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : '');
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : d; };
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
        text: txt(l.text, 2000), source: txt(l.source, 80).trim(), after: txt(l.after, 120), format: ['ampm', 'time', 'date', 'datetime'].includes(l.format) ? l.format : 'ampm',
        media: path.basename(txt(l.media, 200)), fit: l.kind === 'text' ? l.fit !== false : l.fit === 'contain' ? 'contain' : 'cover', sound: l.sound === true,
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
const WHEN = ['', 'service', 'noservice'];   // a slide or the live box: any time, only while a service is on, only when none is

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
  //        pco(): { planTimes, plan } (the next service times, from the dashboard),
  //        ppTimers(): Promise<{ connected, at, timers: [{ name, type, seconds, state }] }> (ProPresenter, via the dashboard),
  //        ffmpegPath(): the ffmpeg program, for live video,
  //        auth: { hasPassword(), check(pw), signedIn(req), signIn(res), signOut(res), setup(pw) },
  //        info: { standalone, settingsUrl, passwordHelp } for the content area's page }
  const dir = ctx.dataDir, mediaDir = path.join(dir, 'media'), file = path.join(dir, 'content.json');
  const blankDisplay = () => ({ defaultSeconds: 10, transition: 'fade', ticker: true, tickerPlanTimes: true, tickerEvents: true, eventDays: 14, serviceMinutes: 75,
    box: { when: 'off', corner: 'br', size: 'medium', sound: false },
    countdown: { source: 'off', timer: '', label: 'Service starts in', within: 60, corner: 'tr' } });
  const blankLive = () => ({ source: 'off', video: '', audio: '', url: '', quality: '720' });
  const blank = () => ({ display: blankDisplay(),
                         calendars: [], slides: [], playlists: [], alerts: blankAlerts(), live: blankLive() });
  const blankSrp = () => ({ enabled: false, ...Object.fromEntries(SRP_ACTIONS.map(k => [k, { ...SRP_DEFAULTS[k], icon: 'official', local: '' }])) });
  const blankAlerts = () => ({ enabled: false, sources: [], minSeverity: 'Moderate', takeover: 'now', always: '', ignore: '', pollSeconds: 60, publicBase: '', srp: blankSrp() });
  let content = blank();
  try { const c = JSON.parse(fs.readFileSync(file, 'utf8')); content = { ...blank(), ...c, alerts: { ...blankAlerts(), ...(c.alerts || {}), srp: { ...blankSrp(), ...((c.alerts || {}).srp || {}) } }, live: { ...blankLive(), ...(c.live || {}) },
    display: { ...blankDisplay(), ...(c.display || {}), box: { ...blankDisplay().box, ...((c.display || {}).box || {}) }, countdown: { ...blankDisplay().countdown, ...((c.display || {}).countdown || {}) } } }; } catch { /* first time */ }
  // Emergency alerts (CAP): only fetched while turned on with a source added
  const pushedFile = path.join(dir, 'pushed-alerts.json');
  const cap = createCap({ config: () => content.alerts, fetchWithTimeout: ctx.fetchWithTimeout, log: ctx.log, store: {
    load: () => JSON.parse(fs.readFileSync(pushedFile, 'utf8')),
    save: o => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(pushedFile + '.tmp', JSON.stringify(o)); fs.renameSync(pushedFile + '.tmp', pushedFile); } } });
  // Live video (live.js): ffmpeg only while a screen shows it
  const live = createLive({ config: () => content.live, ffmpegPath: () => (ctx.ffmpegPath && ctx.ffmpegPath()) || 'ffmpeg', log: ctx.log });
  let events = [], eventsAt = 0, eventsErr = {};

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
                 ticker: d.ticker !== false, tickerPlanTimes: d.tickerPlanTimes !== false, tickerEvents: d.tickerEvents !== false,
                 eventDays: Math.max(1, Math.min(60, Number(d.eventDays) || 14)), serviceMinutes: Math.max(15, Math.min(360, Number(d.serviceMinutes) || 75)),
                 box: (b => ({ when: ['off', 'always', 'service', 'noservice'].includes(b.when) ? b.when : 'off', corner: CORNERS.includes(b.corner) ? b.corner : 'br',
                   size: ['small', 'medium', 'large'].includes(b.size) ? b.size : 'medium', sound: b.sound === true }))(d.box || {}),
                 countdown: (k => ({ source: ['off', 'service', 'timer'].includes(k.source) ? k.source : 'off', timer: clip(k.timer, 80).trim(), label: clip(k.label, 80),
                   within: Math.max(1, Math.min(1440, Number(k.within) || 60)), corner: CORNERS.includes(k.corner) ? k.corner : 'tr' }))(d.countdown || {}) },
      live: (l => ({ source: ['off', 'device', 'url'].includes(l.source) ? l.source : 'off', video: clip(l.video, 300), audio: clip(l.audio, 300),
        url: URL_OK.test(String(l.url || '').trim()) ? clip(l.url, 2000).trim() : '', quality: ['480', '720', '1080'].includes(String(l.quality)) ? String(l.quality) : '720' }))(c.live || {}),
      calendars: (Array.isArray(c.calendars) ? c.calendars : []).slice(0, 12).map(x => ({ name: clip(x.name, 60), url: clip(x.url, 2000).trim(), color: clip(x.color, 20) }))
        .filter(x => /^(https?|webcal):\/\//i.test(x.url)),
      alerts: cleanAlerts(c.alerts || {}),
      playlists,
      slides: (Array.isArray(c.slides) ? c.slides : []).slice(0, 200).map((s, i) => ({
        id: clip(s.id || ('s' + Date.now().toString(36) + i), 40).replace(/[^\w-]/g, ''),
        type: TYPES.includes(s.type) ? s.type : 'text', title: clip(s.title, 120), enabled: s.enabled !== false,
        media: path.basename(clip(s.media, 200)), url: clip(s.url, 2000).trim(), fit: s.fit === 'contain' ? 'contain' : 'cover',
        seconds: s.seconds === '' || s.seconds == null ? null : Math.max(3, Math.min(3600, Number(s.seconds) || 10)),
        heading: clip(s.heading, 200), body: clip(s.body, 2000), bg: clip(s.bg, 30), color: clip(s.color, 30),
        days: (Array.isArray(s.days) ? s.days : []).map(Number).filter(x => x >= 0 && x <= 6),
        from: hhmm(s.from), to: hhmm(s.to), startDate: ymd(s.startDate), endDate: ymd(s.endDate), when: WHEN.includes(s.when) ? s.when : '',
        sound: s.sound === true, source: clip(s.source, 80).trim(), after: clip(s.after, 120),
        playlists: (Array.isArray(s.playlists) ? s.playlists : []).map(String).filter(id => pids.has(id)),   // [] = every screen
        ...(s.type === 'design' ? { design: cleanDesign(s.design || {}), bar: s.bar === true } : {}),
      })),
    };
  }
  function cleanAlerts(a) {
    const SEVS = ['Extreme', 'Severe', 'Moderate', 'Minor', 'Unknown'];
    return { enabled: a.enabled === true, minSeverity: SEVS.includes(a.minSeverity) ? a.minSeverity : 'Moderate',
      takeover: ['now', 'severe', 'extreme', 'off'].includes(a.takeover) ? a.takeover : 'now',
      always: clip(a.always, 600), ignore: clip(a.ignore, 600), pollSeconds: Math.max(30, Math.min(900, Number(a.pollSeconds) || 60)),
      publicBase: /^https?:\/\/[^\s/]+/i.test(String(a.publicBase || '').trim()) ? clip(a.publicBase, 300).trim().replace(/\/+$/, '') : '',
      srp: (r => ({ enabled: r.enabled === true, ...Object.fromEntries(SRP_ACTIONS.map(k => { const x = r[k] || {};
        const icon = !x.icon || x.icon === 'official' ? 'official' : x.icon === 'none' ? 'none' : path.basename(clip(x.icon, 200));   // the Foundation's icon unless another is chosen
        return [k, { color: hex(x.color) || SRP_DEFAULTS[k].color, text: SRP_DEFAULTS[k].text, icon, local: SRP_LOCAL.includes(k) ? clip(x.local, 160).trim() : '' }]; })) }))(a.srp || {}),
      sources: (Array.isArray(a.sources) ? a.sources : []).slice(0, 8).map(x => {
        const kind = ['url', 'webhook'].includes(x.kind) ? x.kind : 'nws', s = { name: clip(x.name, 60), kind, area: clip(x.area, 300).trim(), url: clip(x.url, 2000).trim(), match: clip(x.match, 300),
          srp: kind === 'webhook' ? x.srp !== false : x.srp === true };   // SRP format: on for webhooks (school systems), off for weather unless chosen
        if (kind === 'webhook') Object.assign(s, {
          token: /^[a-f0-9]{32,64}$/.test(String(x.token || '')) ? x.token : crypto.randomBytes(20).toString('hex'),   // empty = make a new secret
          minutes: Math.max(5, Math.min(1440, Number(x.minutes) || 60)), severity: ['Extreme', 'Severe', 'Moderate', 'Minor'].includes(x.severity) ? x.severity : 'Severe',
          tests: x.tests === true, fields: clip(x.fields, 600), only: clip(x.only, 600) });
        return s;
      }).filter(x => x.kind === 'webhook' || (x.kind === 'nws' ? x.area : /^https?:\/\//i.test(x.url))) };
  }
  // (saved before the directives were fixed: the official wording and icons, as the terms of use ask)
  content.alerts.srp = cleanAlerts({ srp: content.alerts.srp }).srp;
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
    if (s.when && (s.when === 'service') !== serviceOn(now.getTime())) return false;
    const p2 = n => String(n).padStart(2, '0'), today = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`, hm = `${p2(now.getHours())}:${p2(now.getMinutes())}`;
    if (s.startDate && today < s.startDate) return false;
    if (s.endDate && today > s.endDate) return false;
    if (s.days.length && !s.days.includes(now.getDay())) return false;
    if (s.from && s.to) return s.from <= s.to ? hm >= s.from && hm < s.to : hm >= s.from || hm < s.to;   // (overnight windows too)
    if (s.from) return hm >= s.from;
    if (s.to) return hm < s.to;
    return true;
  }

  // Is a service on right now (from the plan times; one without an end time lasts display.serviceMinutes)?
  function services() {
    const len = (content.display.serviceMinutes || 75) * 60e3;
    return ((ctx.pco() || {}).planTimes || []).filter(t => t.type === 'service').map(t => ({ start: Date.parse(t.startsAt), end: t.endsAt ? Date.parse(t.endsAt) : Date.parse(t.startsAt) + len }))
      .filter(t => Number.isFinite(t.start) && Number.isFinite(t.end));
  }
  const serviceOn = (now = Date.now()) => services().some(t => now >= t.start && now < t.end);
  // The next time "service on" changes (so screens switch right on time instead of at their next minute check)
  const nextChange = (now = Date.now()) => services().flatMap(t => [t.start, t.end]).filter(x => x > now && x - now < 6 * 3600e3).sort((a, b) => a - b)[0] || null;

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

  // The next plan times from Planning Center (services, rehearsals, calls), for the ticker and the "services" slide
  function planTimes() {
    const pco = ctx.pco() || {}, now = Date.now();
    return (pco.planTimes || []).map(t => ({ name: t.name || (t.type === 'service' ? 'Service' : t.type === 'rehearsal' ? 'Rehearsal' : ''), type: t.type,
      start: Date.parse(t.startsAt), end: t.endsAt ? Date.parse(t.endsAt) : null })).filter(t => t.start && (t.end || t.start + 2 * 3600e3) > now)
      .sort((a, b) => a.start - b.start).slice(0, 8)
      .map(t => ({ ...t, plan: [pco.plan && pco.plan.serviceType, pco.plan && pco.plan.title].filter(Boolean).join(' · ') }));
  }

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
      const now = Date.now(), d = content.display;
      const on = serviceOn(now), b = d.box || {};
      // which screen: /signage?p=lobby -> that playlist's slides (and those for every screen); unknown or none: all of them
      const pl = (content.playlists || []).find(x => x.id === String(url.searchParams.get('p') || '').toLowerCase()) || null;
      const forScreen = s => !pl || !(s.playlists || []).length || s.playlists.includes(pl.id);
      return json(res, 200, { display: d, now, planTimes: planTimes(), serviceOn: on, nextChange: nextChange(now), playlist: pl,
        live: { enabled: live.enabled(), box: live.enabled() && (b.when === 'always' || (b.when === 'service' && on) || (b.when === 'noservice' && !on)) },
        slides: content.slides.filter(s => forScreen(s) && onNow(s)).map(({ url, ...s }) => ({ ...s, url: s.type === 'web' ? url : '' })),
        events: events.filter(e => e.end >= now && e.start <= now + d.eventDays * 86400e3).slice(0, 60) }), true;
    }
    // Emergency alerts: asked for often (every 15 s) by each screen, so tiny
    if (p === '/api/signage/alerts') return json(res, 200, { alerts: cap.forScreens(), srp: content.alerts.srp || null }), true;
    // Live video (HLS) and the ProPresenter timers (from the dashboard), for screens
    if (p.startsWith('/signage/live/')) return live.handle(req, res, p), true;
    if (/^\/signage\/vendor\/[\w.-]+\.js$/.test(p)) return ctx.serveFile(res, p.slice('/signage/'.length)), true;   // hls.js, qrcode.js
    if (/^\/signage\/srp\/(hold|secure|lockdown|evacuate|shelter)\.png$/.test(p)) return ctx.serveFile(res, p.slice('/signage/'.length)), true;   // the SRP icons
    if (p === '/signage/design.js' || p === '/signage/designer.js') return ctx.serveFile(res, p.slice('/signage/'.length)), true;
    if (p === '/signage/vendor/fonts/fonts.css' || /^\/signage\/vendor\/fonts\/[a-z-]+\.woff2$/.test(p)) return ctx.serveFile(res, p.slice('/signage/'.length)), true;
    if (p === '/api/signage/timers') return json(res, 200, await ctx.ppTimers()), true;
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
    // Sign-in for the content area: the dashboard's Settings password, or (on its own) signage's own password
    if (p.startsWith('/api/signage/session/')) {
      const r = p.slice('/api/signage/session/'.length), A = ctx.auth, info = ctx.info || {};
      if (r === 'status') return json(res, 200, { hasPassword: A.hasPassword(), signedIn: A.signedIn(req), canSetup: !!A.setup, standalone: !!info.standalone,
        settingsUrl: info.settingsUrl || '', passwordHelp: info.passwordHelp || '' }), true;
      if (req.method !== 'POST' || req.headers['x-dashboard-admin'] !== '1') return json(res, 403, { error: 'Missing header' }), true;
      let b; try { b = await readBody(req, 4000); } catch { return json(res, 400, { error: 'Bad request' }), true; }
      if (r === 'setup') {
        if (!A.setup) return json(res, 400, { error: 'Set the password in the dashboard’s Settings first' }), true;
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
    if (req.method !== 'GET' && req.headers['x-dashboard-admin'] !== '1') return json(res, 403, { error: 'Missing header' }), true;
    const route = p.slice('/api/signage/admin/'.length);
    try {
      if (route === 'content' && req.method === 'GET') return json(res, 200, { content, media: mediaList(), calendarErrors: eventsErr }), true;
      if (route === 'live-status' && req.method === 'GET') return json(res, 200, live.status()), true;
      if (route === 'live-frame' && req.method === 'GET') return json(res, 200, await live.frame()), true;
      if (route === 'live-devices' && req.method === 'GET') return json(res, 200, await live.devices()), true;
      if (route === 'timer-names' && req.method === 'GET') { const t = await ctx.ppTimers(); return json(res, 200, { connected: t.connected, error: t.error || '', names: t.timers.map(x => x.name) }), true; }
      if (route === 'alerts' && req.method === 'GET') return json(res, 200, { status: cap.status(), active: cap.forScreens() }), true;
      if (route === 'test-alert-source' && req.method === 'POST') {
        const src = cleanAlerts({ sources: [(await readBody(req, 8000)).source || {}] }).sources[0];
        if (!src) return json(res, 200, { ok: false, message: 'Enter an area (NWS) or a feed address (https://…) first' }), true;
        return json(res, 200, await cap.testSource(src)), true;
      }
      if (route === 'send-test-alert' && req.method === 'POST') { const b = await readBody(req, 2000); cap.sendTest(b.seconds, b.takeover, b.srp); return json(res, 200, { ok: true }), true; }
      if (route === 'clear-test-alert' && req.method === 'POST') { cap.clearTest(); return json(res, 200, { ok: true }), true; }
      if (route === 'clear-pushed' && req.method === 'POST') {   // take down what a webhook pushed (if the platform's all clear never came)
        const src = webhookFor((await readBody(req, 2000)).token);
        if (src) cap.clearPushed(src);
        return json(res, 200, { ok: !!src }), true;
      }
      if (route === 'content' && req.method === 'POST') {
        const next = clean(await readBody(req, 2e6));
        save(next); refreshEvents(true).catch(() => {}); cap.poll(true).catch(() => {});
        ctx.log(`Signage: content saved (${next.slides.length} slide${next.slides.length === 1 ? '' : 's'}, ${next.calendars.length} calendar${next.calendars.length === 1 ? '' : 's'})`);
        return json(res, 200, { ok: true, content: next }), true;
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
  return { handle, stop: () => live.stop('the tool is closing'), _test: { parseIcs, eventsBetween, onNow, clean } };
}


module.exports = { createSignage, eventsBetween, parseIcs };
