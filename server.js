#!/usr/bin/env node
/*
 * Signage tool: digital signage and emergency alerts (CAP) for information screens, as its own program.
 *
 *   node server.js                     run it (port 8090 unless config.json or --port says otherwise)
 *   node server.js --port=8091         another port
 *   node server.js --config=other.json another settings file
 *   node server.js --no-import         don't copy content from a dashboard's old built-in signage (../signage)
 *
 * - The player is http://<this computer>:8090/signage, the content area http://<this computer>:8090/signage/admin.
 * - The production dashboard (optional) shows the player on its pages during off-hours, and gives this tool the next
 *   service and rehearsal times for the bottom bar: set "Production dashboard address" in the content area.
 * - config.json (next to this file, made on first run, never committed) holds the port, the dashboard address and the
 *   hashed password. Content, pictures and videos are in data/ (also not committed).
 * - First run inside a dashboard folder that already had signage: the content is copied over from ../signage.
 * No packages to install: Node.js 18 or newer.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createSignage } = require('./signage');

const ROOT = __dirname;
const ARGS = process.argv.slice(2);
const arg = name => { const a = ARGS.find(x => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null; };
const cfgPath = path.resolve(ROOT, arg('config') || 'config.json');
const COOKIE = 'signage_session';          // not the dashboard's cookie name: on one computer both share cookies
const SESSION_HOURS = 12;
const DEFAULTS = { port: 8090, dashboardUrl: '', dataDir: 'data', ffmpegPath: '' };

if (typeof fetch !== 'function') { console.error('The signage tool needs Node.js 18 or newer (https://nodejs.org).'); process.exit(1); }

// ---------------------------------------------------------------- settings (config.json)
function readCfg() {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(cfgPath, 'utf8')) }; }
  catch (e) { if (e.code !== 'ENOENT') { console.error(`${path.basename(cfgPath)} could not be read: ${e.message}`); process.exit(1); } return { ...DEFAULTS }; }
}
let cfg = readCfg();
function writeCfg(next) {
  fs.writeFileSync(cfgPath + '.tmp', JSON.stringify(next, null, 2) + '\n'); fs.renameSync(cfgPath + '.tmp', cfgPath);
  cfg = next;
}
if (!fs.existsSync(cfgPath)) writeCfg(cfg);
const PORT = Number(arg('port')) || Number(cfg.port) || DEFAULTS.port;
const DATA = path.resolve(ROOT, cfg.dataDir || 'data');

// First run next to a dashboard that had signage built in: bring its content along (copied; the old folder stays)
const OLD = path.resolve(ROOT, '..', 'signage');
if (!ARGS.includes('--no-import') && !fs.existsSync(path.join(DATA, 'content.json')) && fs.existsSync(path.join(OLD, 'content.json'))) {
  try { fs.cpSync(OLD, DATA, { recursive: true }); console.log(`Copied the existing signage content from ${OLD}`); }
  catch (e) { console.warn(`Couldn’t copy the existing signage content from ${OLD}: ${e.message}`); }
}
fs.mkdirSync(DATA, { recursive: true });

// ---------------------------------------------------------------- password + sessions (like the dashboard's Settings)
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 32).toString('hex');
const admin = () => cfg.admin || {};
const auth = {
  hasPassword: () => !!admin().passwordHash,
  check(pw) {
    const a = admin();
    if (!a.passwordHash || !a.salt || pw == null) return false;
    const h = Buffer.from(hashPw(pw, a.salt), 'hex'), want = Buffer.from(a.passwordHash, 'hex');
    return h.length === want.length && crypto.timingSafeEqual(h, want);
  },
  setup(pw) {
    const salt = crypto.randomBytes(16).toString('hex');
    writeCfg({ ...cfg, admin: { salt, passwordHash: hashPw(pw, salt), sessionKey: crypto.randomBytes(32).toString('hex') } });
  },
  signedIn(req) {
    const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
    const [exp, sig] = decodeURIComponent(m ? m[1] : '').split('.');
    const key = admin().sessionKey;
    if (!key || !exp || !sig || Number(exp) < Date.now()) return false;
    const want = crypto.createHmac('sha256', key).update(String(exp)).digest('hex');
    return sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
  },
  signIn(res) {
    const exp = Date.now() + SESSION_HOURS * 3600e3;
    const tok = `${exp}.${crypto.createHmac('sha256', admin().sessionKey || 'x').update(String(exp)).digest('hex')}`;
    res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(tok)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}`);
  },
  signOut(res) { res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`); },
};

// ---------------------------------------------------------------- the next service times, from the dashboard
async function fetchWithTimeout(url, opts = {}, ms = 2000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(t); }
}
const cleanUrl = u => String(u || '').trim().replace(/\/+$/, '');
let pco = { planTimes: [], plan: {} }, pcoState = { ok: null, error: '', at: 0 };
async function readDashboard(u = cleanUrl(cfg.dashboardUrl)) {
  if (!u) throw new Error('no dashboard address set');
  const r = await fetchWithTimeout(u + '/api/dashboard/plan-times', { headers: { Accept: 'application/json' } }, 8000);
  if (r.status === 404) throw new Error('that address answered, but not as a production dashboard (or one too old for the signage tool)');
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  if (!Array.isArray(j.planTimes)) throw new Error('unexpected answer');
  return j;
}
async function pollDashboard() {
  if (!cleanUrl(cfg.dashboardUrl)) { pco = { planTimes: [], plan: {} }; pcoState = { ok: null, error: '', at: 0 }; return; }
  try {
    pco = await readDashboard();
    if (pcoState.ok === false) console.log('Production dashboard: reachable again');
    pcoState = { ok: true, error: '', at: Date.now() };
  } catch (e) {
    if (pcoState.error !== e.message) console.warn(`Production dashboard (${cleanUrl(cfg.dashboardUrl)}): ${e.message}`);
    pcoState = { ok: false, error: e.message, at: Date.now() };   // keep the last times; they age out by themselves
  }
}
// every minute; every 15 s while the dashboard can't be reached (e.g. this tool started first after a power cut)
setInterval(() => { if (pcoState.ok !== false && Date.now() - pcoState.at < 59e3) return; pollDashboard().catch(() => {}); }, 15e3);
pollDashboard().catch(() => {});

// ProPresenter timers, also from the dashboard (it already reads ProPresenter). Only asked for while a screen shows a
// countdown to a timer; one answer serves every screen for a second.
let ppCache = { at: 0, value: null, pending: null };
function ppTimers() {
  const u = cleanUrl(cfg.dashboardUrl);
  if (!u) return Promise.resolve({ connected: false, error: 'no dashboard address set', at: Date.now(), timers: [] });
  if (ppCache.value && Date.now() - ppCache.at < 1000) return Promise.resolve(ppCache.value);
  if (ppCache.pending) return ppCache.pending;
  ppCache.pending = fetchWithTimeout(u + '/api/dashboard/pp-timers', { headers: { Accept: 'application/json' } }, 3000)
    .then(async r => { if (!r.ok) throw new Error(r.status === 404 ? 'the dashboard is too old for ProPresenter timers' : 'HTTP ' + r.status); return r.json(); })
    .then(j => ({ connected: !!j.connected, error: j.error || '', at: Date.now(), timers: (Array.isArray(j.timers) ? j.timers : []).map(t => ({ name: String(t.name || ''), type: t.type || 'countdown', seconds: Number(t.seconds) || 0, state: t.state || '' })) }))
    .catch(e => ({ connected: false, error: e.message, at: Date.now(), timers: [] }))
    .then(v => { ppCache = { at: Date.now(), value: v, pending: null }; return v; });
  return ppCache.pending;
}

// ---------------------------------------------------------------- HTTP
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png' };
function serveFile(res, name) {
  const rel = (/^vendor\/(fonts\/)?[\w.-]+\.(js|css|woff2)$/.test(name) || /^srp\/[a-z]+\.png$/.test(name)) && !name.includes('..') ? name : path.basename(name);   // the pages; the vendored library, fonts; SRP icons
  fs.readFile(path.join(ROOT, 'public', rel), (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    const head = { 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream', 'Cache-Control': /^(vendor|srp)\//.test(rel) ? 'max-age=86400' : 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    if (name === 'signage-admin.html') head['X-Frame-Options'] = 'SAMEORIGIN';   // the player may be framed (by the dashboard); the content area not
    res.writeHead(200, head); res.end(buf);
  });
}
const signage = createSignage({
  dataDir: DATA, serveFile, fetchWithTimeout, log: m => console.log(m), auth,
  pco: () => pco, ppTimers, ffmpegPath: () => String(cfg.ffmpegPath || '').trim() || 'ffmpeg',
  info: { standalone: true, get settingsUrl() { return cleanUrl(cfg.dashboardUrl) ? cleanUrl(cfg.dashboardUrl) + '/settings' : ''; },
          passwordHelp: 'The signage tool’s own password (not the dashboard’s).' },
});
const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
const body = (req, max = 8000) => new Promise((resolve, reject) => {
  let b = ''; req.on('data', d => { b += d; if (b.length > max) { reject(new Error('too large')); req.destroy(); } });
  req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } });
});

// The tool's own settings (signed in): the dashboard address
async function handleTool(req, res, p) {
  if (!auth.signedIn(req)) return json(res, 401, { error: 'Please sign in' });
  if (req.method !== 'GET' && req.headers['x-dashboard-admin'] !== '1') return json(res, 403, { error: 'Missing header' });
  if (p === '/api/tool/settings' && req.method === 'GET') return json(res, 200, { dashboardUrl: cfg.dashboardUrl || '', ffmpegPath: cfg.ffmpegPath || '', port: PORT, dashboard: pcoState });
  if (p === '/api/tool/settings' && req.method === 'POST') {
    const b = await body(req), u = cleanUrl(b.dashboardUrl), ff = String(b.ffmpegPath == null ? cfg.ffmpegPath || '' : b.ffmpegPath).trim().slice(0, 500);
    if (u && !/^https?:\/\/[^\s/]+$/i.test(u)) return json(res, 400, { error: 'Use the dashboard’s address, like http://192.168.1.10:8080' });
    if (ff && !/(^|[\\/])ffmpeg(\.exe)?$/i.test(ff)) return json(res, 400, { error: 'The ffmpeg location should end in ffmpeg (or ffmpeg.exe), e.g. C:\\ffmpeg\\bin\\ffmpeg.exe' });
    writeCfg({ ...cfg, dashboardUrl: u, ffmpegPath: ff }); ppCache = { at: 0, value: null, pending: null }; await pollDashboard();
    return json(res, 200, { ok: true, dashboardUrl: u, ffmpegPath: ff, dashboard: pcoState });
  }
  if (p === '/api/tool/test-dashboard' && req.method === 'POST') {
    const u = cleanUrl((await body(req)).dashboardUrl);
    if (!/^https?:\/\/[^\s/]+$/i.test(u)) return json(res, 200, { ok: false, message: 'Use the dashboard’s address, like http://192.168.1.10:8080' });
    try {
      const j = await readDashboard(u), next = (j.planTimes || []).find(t => Date.parse(t.endsAt || t.startsAt) > Date.now());
      return json(res, 200, { ok: true, message: 'Works' + (next ? `: next is ${next.name || next.type} at ${new Date(next.startsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ' (no upcoming plan times right now)') });
    } catch (e) { return json(res, 200, { ok: false, message: 'Couldn’t read it: ' + e.message }); }
  }
  return json(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    if (p === '/' || p === '/admin') { res.writeHead(302, { Location: p === '/' ? '/signage' : '/signage/admin' }); return res.end(); }
    if (p === '/health') return json(res, 200, { ok: true, dashboard: pcoState });
    if (p.startsWith('/api/tool/')) return await handleTool(req, res, p);
    if (await signage.handle(req, res, url)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found');
  } catch (e) { if (!res.headersSent) json(res, 400, { error: e.message }); else res.end(); }
});
server.requestTimeout = 0;   // video uploads can take a while
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Close the other program, or start with --port=<another port>.` : e.message); process.exit(1); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { signage.stop(); setTimeout(() => process.exit(0), 300); });   // no ffmpeg left behind
server.listen(PORT, () => {
  console.log(`Signage tool running: http://localhost:${PORT}/signage  (content: http://<this computer's IP>:${PORT}/signage/admin)`);
  if (!auth.hasPassword()) console.log('First visit to the content area sets its password.');
  if (!cleanUrl(cfg.dashboardUrl)) console.log('No production dashboard address yet: set it in the content area to show the next service times.');
});
