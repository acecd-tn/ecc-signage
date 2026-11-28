#!/usr/bin/env node
/*
 * ECC signage: digital signage and emergency alerts (CAP) for the Emergency Communications Center's screens.
 *
 *   node server.js                     run it (port 8090 unless config.json or --port says otherwise)
 *   node server.js --port=8091         another port
 *   node server.js --config=other.json another settings file
 *
 * - The player is http://<this computer>:8090/signage, the content area http://<this computer>:8090/signage/admin.
 * - config.json (next to this file, made on first run, never committed) holds the port, the ffmpeg location and the
 *   hashed password. Content, pictures and videos are in data/ (also not committed).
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
const COOKIE = 'signage_session';          // (cookies are per host, not per port: a name of its own)
const SESSION_HOURS = 12;
const DEFAULTS = { port: 8090, dataDir: 'data', ffmpegPath: '' };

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

fs.mkdirSync(DATA, { recursive: true });

// ---------------------------------------------------------------- password + sessions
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

// ---------------------------------------------------------------- outgoing requests (alert feeds, calendars)
async function fetchWithTimeout(url, opts = {}, ms = 2000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(t); }
}

// ---------------------------------------------------------------- HTTP
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' };
function serveFile(res, name) {
  const rel = /^vendor\/(fonts\/)?[\w.-]+\.(js|css|woff2)$/.test(name) && !name.includes('..') ? name : path.basename(name);   // the pages; the vendored libraries and fonts
  fs.readFile(path.join(ROOT, 'public', rel), (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    const head = { 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream', 'Cache-Control': /^vendor\//.test(rel) ? 'max-age=86400' : 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    if (name === 'signage-admin.html') head['X-Frame-Options'] = 'SAMEORIGIN';   // the player may be framed (e.g. by another page); the content area not
    res.writeHead(200, head); res.end(buf);
  });
}
const signage = createSignage({
  dataDir: DATA, serveFile, fetchWithTimeout, log: m => console.log(m), auth,
  ffmpegPath: () => String(cfg.ffmpegPath || '').trim() || 'ffmpeg',
});
const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
const body = (req, max = 8000) => new Promise((resolve, reject) => {
  let b = ''; req.on('data', d => { b += d; if (b.length > max) { reject(new Error('too large')); req.destroy(); } });
  req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } });
});

// The tool's own settings (signed in): the ffmpeg location
async function handleTool(req, res, p) {
  if (!auth.signedIn(req)) return json(res, 401, { error: 'Please sign in' });
  if (req.method !== 'GET' && req.headers['x-signage-admin'] !== '1') return json(res, 403, { error: 'Missing header' });
  if (p === '/api/tool/settings' && req.method === 'GET') return json(res, 200, { ffmpegPath: cfg.ffmpegPath || '', port: PORT });
  if (p === '/api/tool/settings' && req.method === 'POST') {
    const b = await body(req), ff = String(b.ffmpegPath == null ? cfg.ffmpegPath || '' : b.ffmpegPath).trim().slice(0, 500);
    if (ff && !/(^|[\\/])ffmpeg(\.exe)?$/i.test(ff)) return json(res, 400, { error: 'The ffmpeg location should end in ffmpeg (or ffmpeg.exe), e.g. C:\\ffmpeg\\bin\\ffmpeg.exe' });
    writeCfg({ ...cfg, ffmpegPath: ff });
    return json(res, 200, { ok: true, ffmpegPath: ff });
  }
  return json(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    if (p === '/' || p === '/admin') { res.writeHead(302, { Location: p === '/' ? '/signage' : '/signage/admin' }); return res.end(); }
    if (p === '/health') return json(res, 200, { ok: true });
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
});
