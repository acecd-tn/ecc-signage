#!/usr/bin/env node
/*
 * Tests for the ECC signage tool: starts the real server.js on a spare port with temporary settings and data.
 * Run: node test/run.js
 */
'use strict';
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'signage-test-'));
let failed = 0, passed = 0, child = null, cookie = '', stand = null;
const HAVE_FFMPEG = (() => { try { require('child_process').execFileSync('ffmpeg', ['-hide_banner', '-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const ok = (c, m) => { if (c) passed++; else { failed++; console.log('FAIL ' + m); } };
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const wait = ms => new Promise(r => setTimeout(r, ms));

// ---- a stand-in for NOAA (radar, warnings, outlooks): what each source answers is set by the tests (wx)
const wx = { nowcoast: 'ok', ncep: 'ok', iem: 'ok', ua: '' };
const wxSeen = [];
function png(w, h, rgba) {
  const crc = b => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const chunk = (t, d) => { const len = Buffer.alloc(4), td = Buffer.concat([Buffer.from(t), d]), c = Buffer.alloc(4); len.writeUInt32BE(d.length); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) Buffer.from(rgba).copy(raw, y * (w * 4 + 1) + 1 + x * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', require('zlib').deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const RADAR_PNG = png(8, 8, [0, 200, 0, 90]), SPC_PNG = png(8, 6, [240, 240, 200, 255]);
function noaa(u, q, s2) {
  const host = u.pathname.split('/')[1], req = (u.searchParams.get('request') || '').toLowerCase();
  wxSeen.push(host + ' ' + (req || u.pathname.split('/').pop())); wx.ua = q.headers['user-agent'] || '';
  const send = (code, type, body) => { s2.writeHead(code, { 'content-type': type }); s2.end(body); };
  // time steps: nowCOAST every 4 minutes up to 3 minutes ago, NCEP every 2 minutes up to 14 minutes ago (old: "stale")
  const steps = (last, step) => { const out = []; for (let t = last - 3 * 3600e3; t <= last; t += step) out.push(new Date(t).toISOString()); return out.join(','); };
  const caps = (layer, last, step) => `<WMS_Capabilities><Capability><Layer><Layer><Name>${layer}</Name><Dimension name="time" units="ISO8601">${steps(last, step)}</Dimension></Layer></Layer></Capability></WMS_Capabilities>`;
  const now = Math.floor(Date.now() / 60e3) * 60e3;
  const map = mode => mode === 'ok' ? send(200, 'image/png', RADAR_PNG) : mode === 'xml' ? send(200, 'text/xml', '<ServiceExceptionReport><ServiceException>Layer not found</ServiceException></ServiceExceptionReport>') : send(500, 'text/plain', 'down');
  if (host === 'nowcoast.noaa.gov') return req === 'getcapabilities' ? send(200, 'text/xml', caps('base_reflectivity_mosaic', now - 3 * 60e3, 4 * 60e3)) : map(wx.nowcoast);
  if (host === 'opengeo.ncep.noaa.gov') return req === 'getcapabilities' ? send(200, 'text/xml', caps('conus_bref_qcd', now - 14 * 60e3, 2 * 60e3)) : map(wx.ncep);
  if (host === 'mapservices.weather.noaa.gov') return send(200, 'application/json', '{"features":[]}');   // no time steps: skipped
  if (host === 'mesonet.agron.iastate.edu') return map(wx.iem);
  if (host === 'www.spc.noaa.gov') return /day1otlk\.png$/.test(u.pathname) ? send(200, 'image/png', SPC_PNG) : send(404, 'text/html', 'not found');
  if (host === 'api.weather.gov') return send(200, 'application/geo+json', JSON.stringify({ features: [
    // a tornado warning over Clinton, a tornado watch on Anderson and Knox counties, one that has ended, and one not shown
    { geometry: { type: 'Polygon', coordinates: [[[-84.25, 36.05], [-84.05, 36.05], [-84.05, 36.18], [-84.25, 36.18], [-84.25, 36.05]]] }, properties: { event: 'Tornado Warning', ends: new Date(Date.now() + 1800e3).toISOString(), geocode: { SAME: ['047001'] } } },
    { geometry: null, properties: { event: 'Tornado Watch', expires: new Date(Date.now() + 3600e3).toISOString(), geocode: { SAME: ['047001', '047093'] } } },
    { geometry: { type: 'Polygon', coordinates: [[[-84.3, 36], [-84.2, 36], [-84.2, 36.1], [-84.3, 36]]] }, properties: { event: 'Severe Thunderstorm Warning', ends: new Date(Date.now() - 60e3).toISOString() } },
    { geometry: null, properties: { event: 'Winter Storm Warning', geocode: { SAME: ['047001'] } } }] }));
  send(404, 'text/plain', 'no');
}

async function main() {
  // ---- weather: the area math and the frames picked (no network)
  {
    const W = require('../weather'), w0 = W.createWeather({ fetchWithTimeout: () => { throw new Error('no network in this test'); }, log: () => {} }), T = w0._test;
    const bb = T.boxOf(T.viewOf({ view: 'tennessee' }), 960, 508), asp = (bb[2] - bb[0]) / (bb[3] - bb[1]);
    ok(Math.abs(asp - 960 / 508) < 1e-4, 'radar: the area takes the layer’s shape');
    const R = 6378137, mx = lon => lon * Math.PI / 180 * R, my = lat => Math.log(Math.tan((90 + lat) * Math.PI / 360)) * R, tn = T.viewOf({ view: 'tennessee' }).b;
    const holds = b => b[0] <= mx(tn[0]) + 1 && b[2] >= mx(tn[2]) - 1 && b[1] <= my(tn[1]) + 1 && b[3] >= my(tn[3]) - 1;
    ok(holds(bb) && holds(T.boxOf(T.viewOf({ view: 'tennessee' }), 1920, 300)) && holds(T.boxOf(T.viewOf({ view: 'tennessee' }), 500, 900)), 'radar: any box shape shows the whole state (more around it, never less)');
    ok(JSON.stringify(T.sizeOf({ w: 3840, h: 2160 })) === '[1920,1080]' && JSON.stringify(T.sizeOf({ w: 960, h: 540 })) === '[960,540]', 'radar: pictures at most 1920×1080');
    const cu = T.viewOf({ view: 'custom', lat: 36, lon: -84, miles: 99999 }); ok(cu.miles === 3000 && cu.cities === 4 && !cu.counties, 'custom area: width capped, fewer details when wide');
    ok(T.viewOf({ view: 'nope' }).name === 'Anderson County area', 'unknown area: the local one');
    const ts = []; for (let i = 0; i < 90; i++) ts.push(1e12 + i * 120e3);   // every 2 minutes for 3 hours
    const p60 = T.pickTimes(ts, 60), p0 = T.pickTimes(ts, 0);
    ok(p60[p60.length - 1] === ts[ts.length - 1] && p60.length <= 12 && p60.length >= 8 && p60[0] >= ts[ts.length - 1] - 60 * 60e3, 'radar loop: the newest frame, about an hour back, at most 12 (' + p60.length + ')');
    ok(p0.length === 1 && p0[0] === ts[ts.length - 1], 'loop "latest only": one frame');
    ok(T.pickTimes([], 60).length === 0, 'no time steps: no frames');
    const svg = T.mapSvgs(T.viewOf({ view: 'local' }), T.boxOf(T.viewOf({ view: 'local' }), 960, 540), 960, 540);
    ok(/^\/signage\/wx\/img\/[0-9a-f]{20}$/.test(svg.under) && /^\/signage\/wx\/img\/[0-9a-f]{20}$/.test(svg.over), 'map pictures: served by id');
    let body = ''; w0.serve({ writeHead() {}, end(b) { body = String(b); } }, svg.over.split('/').pop());
    const nums = (body.match(/M(-?[\d.]+) (-?[\d.]+)/g) || []).map(m => m.slice(1).split(' ').map(Number));
    ok(body.length > 20000 && /Clinton/.test(body) && /Oak Ridge/.test(body) && nums.some(([x, y]) => x > 0 && x < 960 && y > 0 && y < 540), 'map lines and towns fall inside the picture (local)');
    w0.stop();
  }
  // ---- live video: picking a capture mode the device supports (Mac), and readable errors
  const { pickMode, explain } = require('../live');
  ok(JSON.stringify(pickMode(['Supported modes:', '  1280x720@[1.000000 30.000000]fps', '  640x480@[1.000000 30.000000]fps'])) === '{"size":"1280x720","rate":"30"}', 'FaceTime-style camera: 720p at 30');
  ok(JSON.stringify(pickMode(['Supported modes:', '  1920x1080@[59.940060 59.940060]fps', '  1280x720@[59.940060 59.940060]fps'])) === '{"size":"1920x1080","rate":"59.940060"}', 'capture box: its own rate');
  ok(pickMode(['Error opening input files: Input/output error']) === null, 'no mode list: nothing to pick');
  ok(JSON.stringify(pickMode(['Supported modes:', '  1552x1552@[1.000000 30.000000]fps', '  1920x1080@[1.000000 30.000000]fps', '  1280x720@[1.000000 30.000000]fps', '  1080x1920@[1.000000 30.000000]fps'])) === '{"size":"1920x1080","rate":"30"}', 'newer Mac camera: 1080p, not the square Center Stage mode');
  ok(/Privacy & Security/.test(explain(['Cannot use FaceTime HD Camera (not authorized)'])), 'camera permission explained');
  // ---- a stand-in for the other projects: JSON with headline numbers, and web pages to frame
  const hits = {}, seen = [];
  let liveJson = { updated: new Date().toISOString(), active: { law: 7, fire: 2, ems: 4 }, today: { law: 61 },
    calls: { lines: [{ time: '10:42', type: 'Medical', address: '100 Main St', secret: 'x' }, { time: '10:40', type: 'Fire alarm', address: '2 Oak Ave' }, { time: '10:31', type: 'MVA', address: 'I-75' }] },
    months: [{ month: '2026-10', pct15: 97.2 }, { month: '2026-11', pct15: 93.4, answered: 0.934 }] };
  stand = http.createServer((q, s2) => {
    const u = new URL(q.url, 'http://x'); hits[u.pathname] = (hits[u.pathname] || 0) + 1; seen.push({ path: u.pathname, auth: q.headers.authorization || '', key: q.headers['x-api-key'] || '' });
    if (/^\/(nowcoast\.noaa\.gov|opengeo\.ncep\.noaa\.gov|mapservices\.weather\.noaa\.gov|mesonet\.agron\.iastate\.edu|api\.weather\.gov|www\.spc\.noaa\.gov)\//.test(u.pathname)) return noaa(u, q, s2);
    if (u.pathname === '/live.json') { s2.writeHead(200, { 'content-type': 'application/json' }); return s2.end(JSON.stringify(liveJson)); }
    if (u.pathname === '/old.json') { s2.writeHead(200, { 'content-type': 'application/json' }); return s2.end(JSON.stringify({ updated: '2020-01-01T00:00:00Z', n: 3 })); }
    if (u.pathname === '/keyed.json') { const okk = q.headers['x-api-key'] === 'k-123'; s2.writeHead(okk ? 200 : 403, { 'content-type': 'application/json' }); return s2.end(okk ? '{"n":5}' : '{}'); }
    if (u.pathname === '/broken.json') { s2.writeHead(500); return s2.end('oops'); }
    if (u.pathname === '/page') { s2.writeHead(200, { 'content-type': 'text/html' }); return s2.end(`<!doctype html><body style="margin:0;background:#0a3;color:#fff;font:60px sans-serif">Page ${u.searchParams.get('n')}<script>window.__w=innerWidth</script></body>`); }
    s2.writeHead(404); s2.end();
  });
  await new Promise(r => stand.listen(0, '127.0.0.1', r));
  const SB = 'http://127.0.0.1:' + stand.address().port;
  const port = await freePort();
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port, dataDir: path.join(tmp, 'data') }));
  const start = () => {
    child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--config=' + path.join(tmp, 'config.json')], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SIGNAGE_LIVE_TEST_INPUT: 'lavfi', SIGNAGE_LIVE_IDLE_MS: '6000', SIGNAGE_DATA_WATCH_MS: '2000', SIGNAGE_WEATHER_TEST_BASE: SB } });
    child.stdout.on('data', d => process.env.VERBOSE && process.stdout.write(d)); child.stderr.on('data', d => process.stderr.write(d));
  };
  const base = 'http://127.0.0.1:' + port;
  const call = async (p, o = {}) => {
    const r = await fetch(base + p, { redirect: 'manual', ...o, headers: { ...(o.headers || {}), cookie } });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* html */ }
    return { code: r.status, j, t, loc: r.headers.get('location') };
  };
  const up = async () => { for (let i = 0; i < 50; i++) { try { await fetch(base + '/health'); return; } catch { await wait(100); } } throw new Error('server did not start'); };
  start(); await up();
  const A = { 'x-signage-admin': '1', 'content-type': 'application/json' };

  // ---- sign-in: first visit sets the password
  let r = await call('/api/signage/session/status'); ok(r.j && !r.j.hasPassword, 'no password at first');
  ok((await call('/api/signage/admin/content')).code === 401, 'content area needs sign-in');
  ok((await call('/api/signage/session/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"password":"secret1"}' })).code === 403, 'setup needs the header');
  ok((await call('/api/signage/session/setup', { method: 'POST', headers: A, body: '{"password":"123"}' })).code === 400, 'short password refused');
  ok((await call('/api/signage/session/setup', { method: 'POST', headers: A, body: '{"password":"secret1"}' })).code === 200, 'password set');
  ok((await call('/api/signage/session/setup', { method: 'POST', headers: A, body: '{"password":"other12"}' })).code === 409, 'second setup refused');
  ok((await call('/api/signage/admin/content')).code === 200, 'signed in after setup');
  const cfgOnDisk = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  ok(cfgOnDisk.admin && cfgOnDisk.admin.passwordHash && !JSON.stringify(cfgOnDisk).includes('secret1'), 'password stored hashed');
  await call('/api/signage/session/logout', { method: 'POST', headers: A, body: '{}' });
  ok((await call('/api/signage/admin/content')).code === 401, 'signed out');
  ok((await call('/api/signage/session/login', { method: 'POST', headers: A, body: '{"password":"nope"}' })).code === 401, 'wrong password');
  ok((await call('/api/signage/session/login', { method: 'POST', headers: A, body: '{"password":"secret1"}' })).code === 200, 'right password');

  // ---- pages and addresses
  ok((await call('/')).loc === '/signage', '/ goes to the player');
  r = await call('/signage'); ok(r.code === 200 && /<html/i.test(r.t), 'player page');
  r = await call('/signage/admin'); ok(r.code === 200 && /Signage content/.test(r.t), 'content area page');
  r = await fetch(base + '/signage/admin'); ok(r.headers.get('x-frame-options') === 'SAMEORIGIN', 'content area cannot be framed');
  r = await fetch(base + '/signage'); ok(!r.headers.get('x-frame-options'), 'player can be framed');

  // ---- removed: the production dashboard link, ProPresenter timers, the SRP icons
  for (const [p, m] of [['/api/tool/test-dashboard', 'POST'], ['/api/signage/timers', 'GET'], ['/api/signage/admin/timer-names', 'GET'], ['/signage/srp/lockdown.png', 'GET']])
    ok((await call(p, { method: m, headers: A, body: m === 'POST' ? '{}' : undefined })).code === 404, 'gone: ' + p);
  r = await call('/api/tool/settings'); ok(r.code === 200 && !('dashboardUrl' in r.j) && !('dashboard' in r.j), 'tool settings: no dashboard address');
  r = await call('/health'); ok(r.code === 200 && JSON.stringify(r.j) === '{"ok":true}', 'health');
  r = await call('/api/signage/session/status'); ok(!('settingsUrl' in r.j) && !('standalone' in r.j), 'no link to dashboard settings');

  // ---- content
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify({ slides: [{ type: 'text', heading: 'Welcome', body: 'Hello' }], alerts: { enabled: true, sources: [{ kind: 'webhook', name: 'County alerting', only: 'Shelter in Place, Evacuation, Hazmat' }, { kind: 'webhook', name: 'Other' }] } }) });
  ok(r.code === 200, 'content saved');
  const [tokOnly, tokOther] = r.j.content.alerts.sources.map(s => s.token);
  r = await call('/api/signage/now'); ok(r.j.slides.length === 1 && r.j.slides[0].heading === 'Welcome', 'player gets the slides');
  ok(!JSON.stringify(r.j).includes(tokOnly), 'webhook secret not on screens');
  ok(!('planTimes' in r.j) && !('serviceOn' in r.j) && !('nextChange' in r.j), 'player gets no service times');

  // ---- webhooks
  const scr = async () => (await call('/api/signage/alerts')).j.alerts;
  const hook = (tok, b, ct = 'application/json', extra = {}) => call('/api/signage/cap-webhook/' + tok, { method: 'POST', headers: { 'content-type': ct, ...extra }, body: b });
  ok((await call('/api/signage/cap-webhook/' + 'a'.repeat(40), { method: 'POST', body: '{}' })).code === 404, 'wrong secret: not found');
  ok((await call('/api/signage/cap-webhook/' + tokOnly)).code === 200, 'GET on the webhook says what it is');
  const cap = (id, type, { msgType = 'Alert', status = 'Actual', refs = '' } = {}) => `<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${id}</identifier><sender>county</sender><sent>2026-11-21T15:00:00-05:00</sent><status>${status}</status><msgType>${msgType}</msgType>${refs ? `<references>county,${refs},2026-11-21T15:00:00-05:00</references>` : ''}<scope>Public</scope><info><event>${type}</event><urgency>Immediate</urgency><severity>Unknown</severity><certainty>Observed</certainty><area><areaDesc>Anderson County</areaDesc></area></info></alert>`;
  await hook(tokOnly, cap('C-101', 'Shelter in Place'), 'application/xml', { authorization: 'Basic ZTM6eA==' }); let s = await scr();
  ok(s.length === 1 && s[0].event === 'Shelter in Place' && s[0].area === 'Anderson County' && s[0].takeover && s[0].severity === 'Severe', 'pushed CAP with no level: “No level given” (Severe) fills the screen');
  ok(s[0].expires > Date.now() + 55 * 60e3 && s[0].expires < Date.now() + 61 * 60e3, 'no end time: shown for the webhook’s minutes');
  ok(!('srp' in s[0]), 'no SRP field on alerts');
  await hook(tokOnly, cap('C-101', 'Shelter in Place'), 'application/xml'); ok((await scr()).length === 1, 'a retry is not doubled');
  await hook(tokOnly, cap('C-102', 'Evacuation'), 'application/xml'); ok((await scr()).length === 2, 'a second alert');
  // restart in the middle of an emergency
  child.kill(); await wait(300); start(); await up();
  ok((await scr()).length === 2, 'alerts survive a restart');
  await hook(tokOnly, cap('C-103', 'Shelter in Place', { msgType: 'Cancel', refs: 'C-101' }), 'application/xml'); s = await scr();
  ok(s.length === 1 && s[0].event === 'Evacuation', 'a CAP cancel takes only that alert down');
  await hook(tokOnly, cap('C-104', 'Evacuation', { msgType: 'Cancel' }), 'application/xml'); ok((await scr()).length === 0, 'a cancel naming nothing clears this webhook');
  r = await hook(tokOnly, cap('C-105', 'Silent Panic'), 'application/xml'); ok((await scr()).length === 0 && r.j.added === 0, 'type not in “only these” not shown');
  r = await hook(tokOnly, cap('C-106', 'Hazmat', { status: 'Exercise' }), 'application/xml'); ok((await scr()).length === 0 && r.j.tests === 1, 'drill hidden');
  r = await hook(tokOther, JSON.stringify({ event: 'alert.created', alert: { id: 7, alert_type: { name: 'Hazmat' }, group: { name: 'X' } } })); s = await scr();
  ok(r.j.added === 1 && s.length === 1 && !s[0].id.startsWith('e3-'), 'no Emergent (E3) format: read as plain JSON');
  await call('/api/signage/admin/clear-pushed', { method: 'POST', headers: A, body: JSON.stringify({ token: tokOther }) }); ok((await scr()).length === 0, 'taken down');
  const capMod = require('../cap');
  ok(!('srpOf' in capMod) && capMod.parsePush(cap('Z', 'Lockdown'), 'application/xml')[0].event === 'Lockdown' && !('e3' in capMod.parsePush(cap('Z', 'Lockdown'), 'application/xml')[0]), 'cap.js: no SRP or E3 left');
  // Other platforms: plain CAP, own JSON, form fields
  const plain = `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>X-1</identifier><sender>s</sender><sent>2026-11-21T10:00:00-05:00</sent><status>Actual</status><msgType>Alert</msgType><info><event>Tornado Warning</event><urgency>Immediate</urgency><severity>Extreme</severity><certainty>Observed</certainty><area><areaDesc>Anderson</areaDesc></area></info></alert>`;
  await hook(tokOther, plain, 'application/cap+xml'); s = await scr(); ok(s.length === 1 && s[0].event === 'Tornado Warning' && s[0].takeover, 'plain CAP alert');
  await hook(tokOther, plain.replace('X-1', 'X-2').replace('<msgType>Alert</msgType>', '<msgType>Cancel</msgType><references>s,X-1,2026-11-21T10:00:00-05:00</references>'), 'application/xml'); ok((await scr()).length === 0, 'plain CAP cancel');
  await hook(tokOther, JSON.stringify({ data: { id: 7, title: 'Shelter in place', message: 'Move to interior rooms.', location: 'Main' } })); s = await scr();
  ok(s.length === 1 && s[0].event === 'Shelter in place' && s[0].severity === 'Severe', 'own JSON');
  await hook(tokOther, JSON.stringify({ status: 'All Clear', title: 'All clear' })); ok((await scr()).length === 0, 'own JSON all clear');
  await call('/api/signage/cap-webhook', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-webhook-token': tokOther }, body: 'title=Evacuate&message=Leave+now&severity=critical' });
  s = await scr(); ok(s.length === 1 && s[0].severity === 'Extreme', 'form fields with header secret');
  await call('/api/signage/admin/clear-pushed', { method: 'POST', headers: A, body: JSON.stringify({ token: tokOther }) }); ok((await scr()).length === 0, 'take down by hand');
  ok((await hook(tokOther, 'hello', 'text/plain')).code === 400, 'junk refused');
  // test alerts from the content area
  await call('/api/signage/admin/send-test-alert', { method: 'POST', headers: A, body: '{"takeover":true}' }); s = await scr(); ok(s.length === 1 && s[0].test && s[0].takeover, 'test alert');
  await call('/api/signage/admin/send-test-alert', { method: 'POST', headers: A, body: '{"srp":"lockdown"}' }); s = await scr(); ok(s.length === 1 && s[0].event === 'Test alert' && !s[0].takeover, 'no SRP test alerts (a plain strip test)');
  await call('/api/signage/admin/clear-test-alert', { method: 'POST', headers: A, body: '{}' }); ok((await scr()).length === 0, 'test alert ended');
  // ---- countdowns to a date and time, the clock slide, schedules without services
  const c2 = (await call('/api/signage/admin/content')).j.content;
  c2.slides = [{ type: 'text', heading: 'Welcome', when: 'noservice' }, { type: 'countdown', at: '2027-04-11T08:00', source: 'Service Countdown', when: 'noservice' },
               { type: 'countdown', at: 'next Sunday' }, { type: 'services' }, { type: 'clock' }, { type: 'live', when: 'service', sound: true }];
  c2.display.box = { when: 'service', corner: 'br', size: 'medium' }; c2.display.countdown = { enabled: true, at: '2027-04-11 08:00:00', label: 'Starts in', within: 30, source: 'service', timer: 'x' };
  c2.display.serviceMinutes = 90; c2.display.tickerPlanTimes = true;
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c2) });
  const sl = r.j.content.slides, dd = r.j.content.display;
  ok(r.code === 200 && sl[5].sound === true && sl.every(x => !('when' in x) && !('source' in x)), 'slides saved without service scheduling or timer sources');
  ok(sl[1].at === '2027-04-11T08:00' && sl[2].at === '' && sl[3].type === 'text' && sl[4].type === 'clock', 'countdown date and time kept (bad ones emptied); no services slide; clock slide');
  ok(dd.countdown.enabled && dd.countdown.at === '2027-04-11T08:00' && dd.countdown.within === 30 && !('source' in dd.countdown) && !('timer' in dd.countdown), 'corner countdown to a date and time');
  ok(dd.box.when === 'off' && !('serviceMinutes' in dd) && !('tickerPlanTimes' in dd), 'no service options left in the display settings');
  c2.display.countdown = { enabled: true, at: '' };
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c2) }); ok(!r.j.content.display.countdown.enabled, 'corner countdown without a date stays off');
  r = await call('/api/signage/now'); ok(r.j.slides.map(x => x.type).join() === 'text,countdown,countdown,text,clock,live' && !r.j.live.enabled && !r.j.live.box, 'every enabled slide shows; live off');
  ok((await call('/signage/live/index.m3u8')).code === 404, 'live video off: nothing');
  ok((await call('/api/tool/settings', { method: 'POST', headers: A, body: JSON.stringify({ ffmpegPath: 'C:\\Windows\\notepad.exe' }) })).code === 400, 'ffmpeg location must be ffmpeg');
  r = await call('/api/tool/settings', { method: 'POST', headers: A, body: JSON.stringify({ ffmpegPath: '/usr/local/bin/ffmpeg' }) }); ok(r.j.ok && r.j.ffmpegPath === '/usr/local/bin/ffmpeg', 'ffmpeg location saved');
  await call('/api/tool/settings', { method: 'POST', headers: A, body: JSON.stringify({ ffmpegPath: '' }) });
  ok((await call('/signage/vendor/hls.light.min.js')).t.includes('Hls'), 'player library served');
  c2.live = { source: 'url', url: 'file:///etc/passwd' };
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c2) }); ok(r.j.content.live.url === '', 'local files refused as a stream');
  if (HAVE_FFMPEG) {
    c2.live = { source: 'device', video: 'test', quality: '480' };
    await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c2) });
    r = await call('/api/signage/now'); ok(r.j.live.enabled, 'live video on');
    // low latency: fragmented MP4 straight from ffmpeg, starting at a keyframe, for every screen
    const { boxSplitter, isKeyFragment } = require('../live');
    const readStream = async (need) => {
      const t0 = Date.now(), res = await fetch(base + '/signage/live/stream.mp4'), rd = res.body.getReader();
      let init = null, n = 0; const frags = [];
      const sp = boxSplitter(bx => { if (bx.type === 'ftyp' || bx.type === 'moov') init = init ? Buffer.concat([init, bx.buf]) : bx.buf; if (bx.type === 'moof') frags.push(isKeyFragment(bx.buf, init)); });
      while (frags.length < need && Date.now() - t0 < 25000) { const x = await rd.read(); if (x.done) break; n += x.value.length; sp(Buffer.from(x.value)); }
      rd.cancel().catch(() => {});
      return { res, init, frags, n, ms: Date.now() - t0 };
    };
    let s1 = await readStream(12);
    ok(s1.res.status === 200 && s1.res.headers.get('content-type') === 'video/mp4' && /^avc1\.[0-9a-f]{6},mp4a\.40\.2$/.test(s1.res.headers.get('x-live-codecs')), 'low-latency stream: video/mp4 with its codecs');
    ok(s1.init && s1.init.toString('latin1', 4, 8) === 'ftyp' && s1.frags[0] === true && s1.frags.length >= 12, 'starts with the init and a keyframe');
    ok(s1.frags.filter(Boolean).length >= 1 && s1.frags.filter(x => !x).length >= 5, 'small fragments between keyframes');
    const s2 = await readStream(2); ok(s2.frags[0] === true && s2.ms < 1500, 'a screen joining later starts at once, at a keyframe (' + s2.ms + ' ms)');
    // fallback: HLS made from the same stream
    let pl = null; for (let i = 0; i < 40 && !(pl && pl.code === 200); i++) { pl = await call('/signage/live/index.m3u8'); if (pl.code !== 200) await wait(500); }
    ok(pl.code === 200 && /#EXTM3U/.test(pl.t), 'HLS fallback playlist ready');
    const seg = (pl.t.match(/seg_\d+\.ts/g) || [])[0], sr = seg && await fetch(base + '/signage/live/' + seg);
    ok(sr && sr.status === 200 && (await sr.arrayBuffer()).byteLength > 1000, 'live segment served');
    ok((await call('/signage/live/..%2Fconfig.json')).code === 404, 'only stream files');
    r = await call('/api/signage/admin/live-status'); ok(r.j.running && r.j.ready, 'live status');
    r = await call('/api/signage/admin/live-frame'); ok(r.j.ok && /^data:image\/jpeg/.test(r.j.image) && r.j.brightness > 3 && !r.j.black && r.j.audio, 'picture check: a frame from the stream');
    await wait(13000); r = await call('/api/signage/admin/live-status'); ok(!r.j.running, 'ffmpeg stops when no screen watches');
  } else console.log('(ffmpeg not installed: live video stream not tested)');

  // ---- designed slides: cleaned on save; renderer, designer and fonts served
  const c3 = (await call('/api/signage/admin/content')).j.content;
  c3.live = { source: 'off' };
  c3.slides = [{ type: 'design', bar: true, design: { bg: { kind: 'image', media: '../../config.json', dim: 500, color: 'red' },
    layers: [{ kind: 'text', text: 'Hi', x: 99999, y: 10, w: 1, h: 200, style: { font: 'Comic Sans', size: 9000, color: 'javascript:x', bg: '#123456', bgOpacity: 50 } },
             { kind: 'script', text: 'nope' }, { kind: 'services', count: 3 }, { kind: 'countdown', source: 'Service Countdown', at: '2027-01-01T00:00', style: {} }] } }];
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c3) });
  const dz = r.j.content.slides[0].design, l0 = dz.layers[0];
  ok(r.code === 200 && dz.bg.media === 'config.json' && dz.bg.dim === 90 && dz.bg.color === '#0b0d10', 'design background cleaned (file name only, limits, colors)');
  ok(dz.layers.length === 2 && l0.x === 3840 && l0.w === 8 && l0.style.font === 'Inter' && l0.style.size === 600 && l0.style.color === '#ffffff' && l0.style.bg === '#123456', 'design layers cleaned (unknown kinds dropped, sizes, fonts, colors)');
  ok(r.j.content.slides[0].bar === true, 'bottom bar choice kept');
  ok(dz.layers[1].kind === 'countdown' && dz.layers[1].at === '2027-01-01T00:00' && !('source' in dz.layers[1]), 'service-times layer dropped; countdown layer keeps its date and time');
  for (const f of ['/signage/design.js', '/signage/designer.js', '/signage/vendor/fonts/fonts.css', '/signage/vendor/fonts/inter.woff2'])
    ok((await fetch(base + f)).status === 200, 'served: ' + f);
  ok((await fetch(base + '/signage/vendor/fonts/..%2F..%2Fconfig.json')).status === 404, 'only font files');
  r = await call('/api/signage/now'); ok(r.j.slides[0].type === 'design' && r.j.slides[0].design.layers.length === 2, 'the player gets the design');
  // ---- QR code layers, playlists for different screens
  c3.playlists = [{ name: 'Dispatch floor' }, { name: 'Dispatch floor' }, { name: '  ' }, { name: 'Break Room!' }];
  c3.slides = [{ id: 'q', type: 'design', playlists: ['dispatch-floor', 'nope'], design: { layers: [{ kind: 'qr', text: 'https://example.org', dark: '#112233', light: '', style: {} }] } },
               { id: 'g', type: 'text', heading: 'G', playlists: ['break-room'] }, { id: 'e', type: 'text', heading: 'E' }];
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c3) });
  const qr = r.j.content.slides[0].design.layers[0];
  ok(qr.kind === 'qr' && qr.text === 'https://example.org' && qr.dark === '#112233' && qr.light === '', 'QR layer kept (colors, see-through background)');
  ok(JSON.stringify(r.j.content.playlists.map(x => x.id)) === '["dispatch-floor","dispatch-floor-2","break-room"]', 'playlists: ids from names, unique, empty names dropped');
  ok(JSON.stringify(r.j.content.slides[0].playlists) === '["dispatch-floor"]', 'a slide keeps only existing playlists');
  const ids = async q => (await call('/api/signage/now' + q)).j.slides.map(x => x.id).join();
  ok(await ids('?p=dispatch-floor') === 'q,e' && await ids('?p=break-room') === 'g,e' && await ids('') === 'q,g,e' && await ids('?p=unknown') === 'q,g,e', 'each screen gets its playlist (and slides for every screen)');
  ok((await fetch(base + '/signage/vendor/qrcode.js')).status === 200, 'QR library served');

  // ---- web page layers: cleaned on save (http(s) only, no sign-in details or secrets in the address, limits)
  c3.playlists = [];
  const webL = (url, more) => ({ kind: 'web', url, x: 0, y: 0, w: 960, h: 540, style: {}, ...more });
  c3.slides = [{ id: 'w', type: 'design', design: { layers: [
    webL('https://example.org/dash?view=display', { fit: 'contain', pageW: 99999, pageH: 10, reload: 99999 }), webL('javascript:alert(1)'), webL('https://user:pw@example.org/'),
    webL('https://example.org/?token=abc'), webL('https://example.org/?api_key=abc'), webL('ftp://example.org/', { fit: 'odd', zoom: 1 })] } },
    { id: 'ws', type: 'web', url: 'https://u:p@example.org/' }, { id: 'ws2', type: 'web', url: 'https://example.org/board' }];
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c3) });
  let wl = r.j.content.slides[0].design.layers;
  ok(wl[0].url === 'https://example.org/dash?view=display' && wl[0].fit === 'contain' && wl[0].pageW === 3840 && wl[0].pageH === 240 && wl[0].reload === 1440, 'web layer kept, its sizes and reload limited');
  ok(wl.slice(1).every(l => l.url === ''), 'web layer: no javascript:, ftp:, user name and password, or token in the address');
  ok(wl[5].fit === 'zoom' && wl[5].zoom === 10, 'web layer: fit and zoom cleaned');
  ok(r.j.content.slides[1].url === '' && r.j.content.slides[2].url === 'https://example.org/board', 'web page slide: no user name and password in the address');
  // ---- data sources and data tiles
  const src = (name, url, more) => ({ name, url, pollSeconds: 5, staleMinutes: 5, ...more });
  const many = Array.from({ length: 14 }, (_, i) => src('Extra ' + i, SB + '/x' + i));
  c3.dataSources = [src('Live calls', SB + '/live.json', { token: 'tok-SECRET-1', updatedPath: 'updated', pollSeconds: 1, header: 'bad header!' }), src('Live calls', SB + '/old.json', { updatedPath: 'updated' }),
    src('Keyed', SB + '/keyed.json', { header: 'X-Api-Key', token: 'k-123' }), src('Broken', SB + '/broken.json'), src('Creds', 'https://u:p@example.org/x.json'), src('FTP', 'ftp://example.org/x.json'), ...many];
  const tile = (id, source, path, more) => ({ id, kind: 'tile', source, path, x: 0, y: 0, w: 400, h: 300, style: {}, ...more });
  c3.slides = [{ id: 'tiles', type: 'design', design: { layers: [
    tile('t1', 'live-calls', 'active.law', { label: 'Law', fmt: 'weird', warn: 'abc', alarm: 5, listPath: 'calls.lines', listFields: 'time, type, address', count: 2 }),
    tile('t2', 'live-calls', 'months.-1.answered', { fmt: 'fraction', low: true, warn: 95 }), tile('t3', 'live-calls', 'calls.lines'), tile('t4', 'live-calls', 'active'),
    tile('t5', 'live-calls-2', 'n'), tile('t6', 'keyed', 'n'), tile('t7', 'broken', 'n'), tile('t8', 'nope', 'n'), tile('t9', 'live-calls', 'nothing.here'),
    tile('t10', 'live-calls', 'active.law', { hidden: true })] } }, { id: 'plain', type: 'text', heading: 'x' }];
  const before = Object.keys(hits).length;
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c3) });
  const ds = r.j.content.dataSources;
  if (process.env.VERBOSE) console.log(ds.map(x => x.url).join(' '));
  ok(ds.length === 10 && ds.every(x => /^http:\/\/127/.test(x.url)), 'data sources: at most 12 entries; http(s) only, none with a user name and password');
  ok(ds[0].id === 'live-calls' && ds[1].id === 'live-calls-2' && ds[0].pollSeconds === 5 && ds[0].header === 'Authorization' && ds[2].header === 'X-Api-Key', 'data sources: ids, poll limits, header names');
  ok(ds.every(x => x.token === '') && ds[0].hasToken && ds[2].hasToken && !ds[1].hasToken, 'tokens are never sent back to the content area');
  ok(!JSON.stringify((await call('/api/signage/admin/content')).j).includes('tok-SECRET-1'), 'the content area never gets a token');
  ok(JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'content.json'), 'utf8')).dataSources[0].token === 'tok-SECRET-1', 'the token is kept in data/');
  const tl = r.j.content.slides[0].design.layers, tilesDesign = r.j.content.slides[0].design;
  ok(tl[0].fmt === 'number' && tl[0].warn === null && tl[0].alarm === 5 && tl[0].count === 2 && tl[1].fmt === 'fraction' && tl[1].low === true, 'tile layers cleaned');
  await wait(1500);
  ok(Object.keys(hits).length === before, 'no data source is read while no screen shows a tile');
  r = await call('/api/signage/data?slide=plain'); ok(JSON.stringify(r.j.tiles) === '{}', 'a slide without tiles: nothing');
  ok(Object.keys(hits).length === before, 'still nothing read');
  r = await call('/api/signage/data?slide=tiles'); let tv = r.j.tiles;
  ok(tv.t1.v === 7 && !tv.t1.stale && JSON.stringify(tv.t1.list) === '[["10:42","Medical","100 Main St"],["10:40","Fire alarm","2 Oak Ave"]]', 'tile: value and list (columns picked, rows capped)');
  ok(tv.t2.v === 0.934 && tv.t3.v === 3 && tv.t4.v === null && tv.t9.v === null, 'tile: last list item, a list’s length; objects and missing paths show nothing');
  ok(tv.t5.stale === true && tv.t5.v === 3, 'stale: the data’s own time stamp is too old');
  ok(tv.t6.v === 5, 'a token in its own header (X-Api-Key)');
  ok(tv.t7.err && tv.t7.stale && tv.t7.v === null && tv.t8.err && !('t10' in tv), 'a broken or unknown source: no data, shown as stale; hidden tiles skipped');
  const sawAuth = seen.filter(x => x.path === '/live.json');
  ok(sawAuth.length === 1 && sawAuth[0].auth === 'Bearer tok-SECRET-1', 'the server sends the token (Authorization: Bearer)');
  const screens = JSON.stringify(r.j) + JSON.stringify((await call('/api/signage/now')).j);
  ok(!screens.includes('tok-SECRET-1') && !screens.includes('k-123') && !screens.includes(SB) && !screens.includes('live.json') && !screens.includes('Main St","x'), 'screens get no tokens, addresses, or fields not asked for');
  ok(!r.j.tiles.t1.list.flat().includes('x'), 'list: only the columns asked for');
  // read again at its own pace while a screen shows it, and not at all once none does
  for (const ms of [1500, 1500, 1500, 1200]) { await wait(ms); await call('/api/signage/data?slide=tiles'); }
  await wait(1300);
  const h1 = hits['/live.json'];
  ok(h1 >= 2, 'read again every pollSeconds while on screen (' + h1 + ' reads)');
  liveJson = { ...liveJson, active: { law: 9 } }; await wait(6000);
  r = await call('/api/signage/data?slide=tiles');
  ok(hits['/live.json'] === h1 && r.j.tiles.t1.v !== 9, 'not read while no screen shows it (' + hits['/live.json'] + ' reads)');
  await wait(5600); r = await call('/api/signage/data?slide=tiles'); ok(r.j.tiles.t1.v === 9, 'on screen again: read again, new value');
  // re-saving keeps tokens; clearing removes them; a new address with the same id is a new source
  let cur2 = (await call('/api/signage/admin/content')).j.content;
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(cur2) });
  ok(JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'content.json'), 'utf8')).dataSources[0].token === 'tok-SECRET-1', 'token kept when saved with the box empty');
  r = await call('/api/signage/admin/test-data-source', { method: 'POST', headers: A, body: JSON.stringify({ source: cur2.dataSources[0] }) });
  ok(r.j.ok && r.j.paths.some(p => p.path === 'active.law' && p.value === '9') && seen[seen.length - 1].auth === 'Bearer tok-SECRET-1', 'test button: works with the saved token, lists the paths');
  ok(!JSON.stringify(r.j).includes('tok-SECRET-1'), 'test button: no token in the answer');
  r = await call('/api/signage/admin/test-data-source', { method: 'POST', headers: A, body: JSON.stringify({ source: { url: SB + '/broken.json' } }) }); ok(!r.j.ok && /HTTP 500/.test(r.j.message), 'test button: a broken source');
  r = await call('/api/signage/admin/test-data-source', { method: 'POST', headers: A, body: JSON.stringify({ source: { url: 'https://a:b@example.org/' } }) }); ok(!r.j.ok, 'test button: no user name and password in the address');
  ok((await call('/api/signage/admin/test-data-source', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).code === 403, 'test button: needs the header');
  cur2.dataSources[2].clearToken = true;
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(cur2) });
  ok(!r.j.content.dataSources[2].hasToken && r.j.content.dataSources[0].hasToken, 'a token can be removed');
  r = await call('/api/signage/admin/data-preview', { method: 'POST', headers: A, body: JSON.stringify({ layers: [tile('p', 'live-calls', 'today.law')] }) }); ok(r.j.tiles.p.v === 61, 'the designer’s preview of a tile');
  ok((await call('/api/signage/data?slide=nope')).j.tiles && JSON.stringify((await call('/api/signage/data?slide=nope')).j.tiles) === '{}', 'an unknown slide: nothing');
  c3.dataSources = (await call('/api/signage/admin/content')).j.content.dataSources;

  // ---- SRP settings are gone (and old ones are dropped on save)
  c3.alerts.srp = { enabled: true }; c3.alerts.sources = c3.alerts.sources.map(x => ({ ...x, srp: true }));
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c3) });
  ok(!('srp' in r.j.content.alerts) && r.j.content.alerts.sources.length === 2 && r.j.content.alerts.sources.every(x => !('srp' in x)), 'no SRP settings saved');
  ok(!('srp' in (await call('/api/signage/alerts')).j), 'screens get no SRP settings');
  delete c3.alerts.srp;

  // ---- in a browser (if Playwright is installed): a design fills the screen, and an emergency alert stays above every layer
  let pw = null; try { pw = require('playwright'); } catch { /* not installed */ }
  if (pw) {
    // a countdown layer two hours and five minutes out (in this computer's local time, like a datetime-local field)
    const t = new Date(Date.now() + (2 * 3600 + 5 * 60 + 30) * 1000), p2 = n => String(n).padStart(2, '0');
    const at = `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}T${p2(t.getHours())}:${p2(t.getMinutes())}`;
    c3.slides = [{ type: 'design', design: { bg: { kind: 'color', color: '#223344' }, layers: [
      { kind: 'shape', x: -200, y: -200, w: 2400, h: 1500, style: { bg: '#ff00ff' } },
      { kind: 'text', text: 'TOP LAYER', x: 0, y: 0, w: 1920, h: 1080, style: { size: 200, bg: '#00ff00', bgOpacity: 60 } },
      { kind: 'countdown', at, x: 100, y: 100, w: 900, h: 200, style: { size: 120 } }] } }];
    await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c3) });
    const br = await pw.chromium.launch(), pg = await br.newPage({ viewport: { width: 1280, height: 720 } });
    const errs = []; pg.on('pageerror', e => errs.push(e.message));
    await pg.goto(base + '/signage'); await pg.waitForTimeout(1500);
    const cd = await pg.evaluate(() => [...document.querySelectorAll('.layer.on .dz-num')].map(e => e.textContent).join('|'));
    ok(/^2:0[45]:\d\d$/.test(cd), 'a countdown layer counts down to its date and time (' + cd + ')');
    const fill = await pg.evaluate(() => { const r = document.querySelector('.layer.on .dz').getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); });
    ok(fill.join() === '0,0,1280,720', 'a design fills the screen (' + fill + ')');
    await call('/api/signage/admin/send-test-alert', { method: 'POST', headers: A, body: '{"takeover":true}' });
    await pg.evaluate(() => new Promise(r => setTimeout(r, 0))); await pg.reload(); await pg.waitForTimeout(1500);
    const cover = await pg.evaluate(() => { let n = 0, a = 0; for (let x = 10; x < innerWidth; x += 90) for (let y = 10; y < innerHeight; y += 70) { n++; const e = document.elementFromPoint(x, y); if (e && e.closest('#alert')) a++; } return [a, n]; });
    ok(cover[0] === cover[1], `a full-screen alert covers every layer (${cover[0]}/${cover[1]} points)`);
    await call('/api/signage/admin/clear-test-alert', { method: 'POST', headers: A, body: '{}' });
    ok(!errs.length, 'player: no script errors ' + errs.join('; '));
    // the content area: signs in, draws every section, no SRP or dashboard settings, the designer opens
    const ctx2 = await br.newContext({ viewport: { width: 1280, height: 900 } }), ad = await ctx2.newPage(), aerr = [];
    ad.on('pageerror', e => aerr.push(e.message));
    await ad.goto(base + '/signage/admin'); await ad.fill('#gatePw', 'secret1'); await ad.click('#gateBtn'); await ad.waitForSelector('#app:not(.hidden)');
    const txt = await ad.evaluate(() => document.body.innerText);
    ok(!/SRP|dashboard|ProPresenter|Planning Center|(?<!Weather )service/i.test(txt) && /Emergency alerts/.test(txt) && /Countdown in a corner/.test(txt), 'content area: no SRP, dashboard or service settings');
    await ad.click('.slide [data-edit]'); await ad.click('[data-design]'); await ad.waitForSelector('.dze');
    ok(await ad.evaluate(() => [...document.querySelectorAll('.dze-add button')].map(b => b.textContent).join()) === 'Text,Countdown,Clock,Picture,Video,Live video,Calendar events,QR code,Shape,Web page,Data tile,Weather radar,Severe outlook', 'designer: layer kinds without service times');
    await ad.click('[data-cancel]');
    await ad.click('[data-add="design"]'); await ad.waitForSelector('.dze-tpl .t');
    // the templates' names and wording (not the sample calendar events, whose day names change)
    const names = await ad.evaluate(() => SignageDesign.templates.map(t => t.name + '\n' + t.make({ strip: true }).layers.map(l => [l.text, l.label, l.name, l.after].filter(Boolean).join('\n')).join('\n')).join('\n'));
    ok(/Clock and calendar/.test(names) && /Quad view/.test(names) && /One large \+ three small/.test(names) && /Three pages \+ live video/.test(names) && !/(?<!Weather )service|sunday|worship|church|sermon/i.test(names), 'templates (with the office views) without service wording');
    // the quad view: four pages, each a full-size page scaled into its quarter; a full-screen alert covers all of them
    await ad.click('.dze-tpl [data-x]');
    const quad = await ad.evaluate(() => SignageDesign.templates.find(t => t.id === 'quad').make({ strip: false }));
    quad.layers.forEach((l, i) => { l.url = `${SB}/page?n=${i + 1}`; });
    c3.slides = [{ id: 'quad', type: 'design', design: quad }, { id: 'tiles', type: 'design', enabled: false, design: tilesDesign }];
    r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c3) });
    ok(r.j.content.slides[0].design.layers.length === 4 && r.j.content.slides[0].design.layers.every(l => l.kind === 'web' && l.w === 960 && l.h === 540 && l.url), 'quad view: four web layers of 960×540');
    const pq = await br.newPage({ viewport: { width: 1280, height: 720 } }), qerr = []; pq.on('pageerror', e => qerr.push(e.message));
    await pq.goto(base + '/signage'); await pq.waitForFunction(() => document.querySelectorAll('.layer.on iframe').length === 4); await pq.waitForTimeout(800);
    const boxes = await pq.evaluate(() => [...document.querySelectorAll('.layer.on iframe')].map(f => { const r2 = f.getBoundingClientRect(); return [r2.left, r2.top, r2.width, r2.height].map(Math.round).join(); }));
    ok(boxes.join(' ') === '0,0,640,360 640,0,640,360 0,360,640,360 640,360,640,360', 'quad view: four pages, one in each quarter (' + boxes.join(' ') + ')');
    const inner = await Promise.all(pq.frames().filter(f => /\/page\?n=/.test(f.url())).map(f => f.evaluate(() => [innerWidth, innerHeight, document.body.firstChild.textContent].join())));
    ok(inner.length === 4 && inner.every(x => /^1920,1080,Page \d$/.test(x)), 'each page sees a full 1920×1080 window, scaled down (' + inner.join(' | ') + ')');
    const attrs = await pq.evaluate(() => { const f = document.querySelector('.layer.on iframe'); return [f.getAttribute('allow'), f.getAttribute('referrerpolicy'), f.getAttribute('sandbox')].join('|'); });
    ok(attrs === 'autoplay; fullscreen|no-referrer|allow-scripts allow-same-origin allow-forms', 'web layer: the web page slide’s embed attributes, sandboxed (no top navigation or pop-ups)');
    const clipped = await pq.evaluate(() => [...document.querySelectorAll('.layer.on .dz-l')].every(e => getComputedStyle(e).overflow === 'hidden'));
    ok(clipped, 'web layer: clipped to its box');
    await call('/api/signage/admin/send-test-alert', { method: 'POST', headers: A, body: '{"takeover":true}' });
    await pq.waitForFunction(() => { const a = document.getElementById('alert'); return a && getComputedStyle(a).display !== 'none' && a.offsetWidth > 0; }, null, { timeout: 20000 });
    const qcover = await pq.evaluate(() => { let n = 0, a = 0, fr = 0; for (let x = 10; x < innerWidth; x += 60) for (let y = 10; y < innerHeight; y += 45) { n++; const e = document.elementFromPoint(x, y); if (e && e.closest('#alert')) a++; if (e && e.tagName === 'IFRAME') fr++; } return [a, n, fr]; });
    ok(qcover[0] === qcover[1] && qcover[2] === 0, `a full-screen alert covers all four pages (${qcover[0]}/${qcover[1]} points, ${qcover[2]} on a page)`);
    await call('/api/signage/admin/clear-test-alert', { method: 'POST', headers: A, body: '{}' });
    ok(!qerr.length, 'quad view: no script errors ' + qerr.join('; '));
    // data tiles on a screen: the values, their colors, the list, "stale"
    c3.slides = [{ ...c3.slides[1], enabled: true }];
    await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c3) });
    await pq.goto(base + '/signage'); await pq.waitForFunction(() => document.querySelectorAll('.layer.on .dz-tile').length >= 8 && /\d/.test(document.querySelector('.layer.on [data-layer="t1"] .v').textContent));
    const tiles2 = await pq.evaluate(() => Object.fromEntries([...document.querySelectorAll('.layer.on [data-layer]')].map(e => [e.getAttribute('data-layer'), { cls: e.querySelector('.dz-tile').className, v: e.querySelector('.v').textContent, rows: e.querySelectorAll('.ls div').length, txt: e.innerText }])));
    ok(tiles2.t1.v === '9' && /alarm/.test(tiles2.t1.cls) && tiles2.t1.rows === 2, 'tile on a screen: value, red past its threshold, two list rows');
    ok(tiles2.t2.v === '93%' && /warn/.test(tiles2.t2.cls), 'tile: percent (0–1), amber below its threshold (lower is worse)');
    ok(/stale/.test(tiles2.t5.cls) && /STALE/.test(tiles2.t5.txt) && /NO DATA/.test(tiles2.t7.txt) && tiles2.t7.v === '—', 'tile: stale and no-data shown');
    await pq.close();
    ok(!aerr.length, 'content area: no script errors ' + aerr.join('; '));
    await br.close();
  } else console.log('(Playwright not installed: the in-browser checks were skipped)');

  // ---- weather: radar loops (with failover between sources), warnings and outlooks, through the server
  {
    const before = (await call('/api/signage/admin/content')).j.content;
    const radarA = { id: 'ra', kind: 'radar', view: 'local', x: 0, y: 0, w: 960, h: 540, loop: 60, speed: 300, warnings: true, legend: true, style: {} };
    const olA = { id: 'oa', kind: 'outlook', day: 1, otype: 'nope', x: 960, y: 0, w: 960, h: 540, style: {} };
    const wxSlide = { id: 'wx', type: 'design', seconds: 60, design: { bg: { kind: 'color', color: '#000000' }, layers: [radarA, olA, { ...radarA, id: 'rh', hidden: true }] } };
    const wxSlide2 = { ...wxSlide, id: 'wxoff', enabled: false };
    r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify({ ...before, display: { ...before.display, pinLat: 'x', pinLon: -84.1319, pinLabel: 'ECC' }, slides: [wxSlide] }) });
    ok(r.j.content.display.pinLat === '' && r.j.content.display.pinLon === -84.1319, 'radar pin: a latitude that isn’t a number is dropped');
    r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify({ ...before, display: { ...before.display, pinLat: '36.1034', pinLon: '-84.1319', pinLabel: '  ECC  ' }, slides: [wxSlide, wxSlide2] }) });
    ok(r.j.content.display.pinLat === 36.1034 && r.j.content.display.pinLon === -84.1319 && r.j.content.display.pinLabel === 'ECC', 'radar pin: its location and label saved');
    const sl = r.j.content.slides[0].design.layers;
    ok(sl[0].view === 'local' && sl[0].loop === 60 && sl[0].speed === 300 && sl[1].day === '1' && sl[1].otype === 'cat', 'weather layers saved (an unknown outlook map: categorical)');
    const t0 = Date.now(); r = await call('/api/signage/weather?slide=wx'); const took = Date.now() - t0;
    const ra = r.j.layers.ra, oa = r.j.layers.oa;
    ok(r.code === 200 && ra && oa && !r.j.layers.rh, 'weather for a slide: its visible radar and outlook layers (' + took + ' ms)');
    ok(ra.source === 'NOAA nowCOAST' && !ra.fallback && !ra.stale && ra.ageMin <= 4 && ra.frames.length >= 8 && ra.frames.length <= 12, 'radar: nowCOAST first, fresh, an hour of frames (' + ra.frames.length + ', ' + ra.ageMin + ' min old)');
    ok(ra.frames.every((f, i) => i === 0 || f.t > ra.frames[i - 1].t) && ra.frames[ra.frames.length - 1].t === ra.newest, 'radar frames: oldest to newest');
    const wn = ra.warnings.map(x => x.event).sort().join();
    ok(wn === 'Tornado Warning,Tornado Watch' && ra.counts['Tornado Warning'] === 1 && ra.counts['Tornado Watch'] === 1 && ra.warningsOk, 'warnings: the tornado warning and watch; not the ended one or other kinds');
    const tw = ra.warnings.find(x => x.event === 'Tornado Warning'), pts = (tw.d.match(/[ML](-?[\d.]+) (-?[\d.]+)/g) || []).map(m => m.slice(1).split(' ').map(Number));
    ok(pts.length >= 4 && pts.every(([x, y]) => x > 380 && x < 600 && y > 160 && y < 380), 'tornado warning drawn over Clinton, near the middle of the local map');
    ok(ra.warnings.find(x => x.watch).d.split('M').length - 1 >= 2, 'tornado watch: its counties shaded');
    ok(ra.pin && ra.pin.label === 'ECC' && Math.abs(ra.pin.x - tw.d.match(/M(-?[\d.]+)/)[1]) < 200 && ra.pin.x > 430 && ra.pin.x < 560 && ra.pin.y > 200 && ra.pin.y < 330, 'radar pin: on Clinton, inside the tornado warning box (' + JSON.stringify(ra.pin) + ')');
    r = await call('/api/signage/admin/weather-preview', { method: 'POST', headers: A, body: JSON.stringify({ layers: [{ ...radarA, id: 'np', pin: false }, { ...radarA, id: 'far', view: 'custom', lat: 45, lon: -100, miles: 200 }] }) });
    ok(r.j.layers.np.pin === null && r.j.layers.far.pin === null, 'radar pin: off for a layer that turns it off, and none when the center is outside the map');
    ok(oa.title === 'Day 1 convective outlook' && /^\/signage\/wx\/img\/[0-9a-f]{20}\?t=\d+$/.test(oa.src) && !oa.err, 'outlook: the SPC map, served by the tool');
    ok(wx.ua === 'ECC-signage/1.0 (weather wall)', 'NOAA asked with the tool’s own name (User-Agent), nothing personal');
    let pic = await fetch(base + ra.frames[0].src); ok(pic.status === 200 && pic.headers.get('content-type') === 'image/png' && (await pic.arrayBuffer()).byteLength === RADAR_PNG.length, 'a radar frame is served');
    pic = await fetch(base + ra.map.over); const ov = await pic.text(); ok(pic.headers.get('content-type') === 'image/svg+xml' && /Clinton/.test(ov) && ov.length > 20000, 'the map’s lines and towns are served');
    ok((await fetch(base + '/signage/wx/img/..%2Fconfig.json')).status === 404 && (await fetch(base + '/signage/wx/img/0123456789abcdef0123')).status === 404, 'pictures: only cached ones, by id');
    ok(JSON.stringify((await call('/api/signage/weather?slide=wxoff')).j.layers) === '{}' && JSON.stringify((await call('/api/signage/weather?slide=nope')).j.layers) === '{}', 'weather: nothing for a turned-off or unknown slide');
    const n0 = wxSeen.length; await call('/api/signage/weather?slide=wx'); ok(wxSeen.length === n0, 'asked again within a minute: nothing re-read from NOAA');
    if (pw) {
      const br = await pw.chromium.launch(), pg = await br.newPage({ viewport: { width: 1280, height: 720 } }), errs = []; pg.on('pageerror', e => errs.push(e.message));
      await pg.goto(base + '/signage');
      await pg.waitForFunction(() => { const t = document.querySelector('.layer.on .wx-time'); const o = document.querySelector('.layer.on .dz-ol img'); return t && t.textContent && o && o.naturalWidth > 0; }, null, { timeout: 15000 }).catch(() => {});
      await pg.waitForTimeout(1200);
      const st = await pg.evaluate(() => { const b = document.querySelector('.layer.on .dz-wx'); if (!b) return null; const imgs = [...b.querySelectorAll('img')];
        return { loaded: imgs.filter(i => i.naturalWidth > 0).length, imgs: imgs.length, shown: imgs.filter(i => i.closest('.wx-fr') && getComputedStyle(i).visibility === 'visible').length,
          paths: b.querySelectorAll(':scope > svg path').length, tor: b.querySelectorAll(':scope > svg path.tor').length, legend: b.querySelector('.wx-ft').textContent, banner: b.querySelector('.wx-ban').textContent,
          title: b.querySelector('.wx-t').textContent, pin: (p => p && getComputedStyle(p).display !== 'none' ? p.textContent + '@' + Math.round(parseFloat(p.style.left)) + ',' + Math.round(parseFloat(p.style.top)) : '')(b.querySelector('.wx-pin')), bgs: imgs.map(i => getComputedStyle(i).backgroundColor) }; });
      ok(st && st.imgs >= 10 && st.loaded === st.imgs && st.shown === 1, 'radar on a screen: the map and every frame load, one frame at a time (' + (st && st.loaded) + '/' + (st && st.imgs) + ')');
      ok(st && /^ECC@(4[5-9]|5\d),(4\d|5\d)$/.test(st.pin), 'radar on a screen: the center’s pin, at its spot (' + (st && st.pin) + ')');
      ok(st && st.bgs.every(c => c === 'rgba(0, 0, 0, 0)'), 'radar pictures are see-through (the land shows under the radar)');
      ok(st && st.paths === 2 && st.tor === 1 && /1 Tornado Warning/.test(st.legend) && /1 Tornado Watch/.test(st.legend) && /NOAA nowCOAST/.test(st.legend) && !st.banner && /Anderson County area/i.test(st.title), 'radar on a screen: warnings outlined, the legend, no banner');
      const seen2 = new Set(); for (let i = 0; i < 12; i++) { seen2.add(await pg.evaluate(() => document.querySelector('.layer.on .wx-time').textContent)); await pg.waitForTimeout(250); }
      ok(seen2.size >= 3, 'radar on a screen: the loop plays (' + seen2.size + ' frame times seen)');
      ok(!errs.length, 'radar on a screen: no script errors ' + errs.join('; '));
      await br.close();
    }
    // nowCOAST answers with an error page instead of a picture: the next source (NCEP, older: stale)
    wx.nowcoast = 'xml';
    r = await call('/api/signage/admin/weather-preview', { method: 'POST', headers: A, body: JSON.stringify({ layers: [{ ...radarA, id: 'rb', w: 800, h: 450 }] }) });
    const rb = r.j.layers.rb;
    ok(rb.source === 'NOAA NCEP' && rb.fallback && rb.frames.length >= 8 && !rb.failed, 'radar: nowCOAST sends an error page, NCEP is used (marked backup)');
    ok(rb.stale && rb.ageMin >= 13, 'radar: NCEP’s newest is 14 minutes old: stale (' + rb.ageMin + ' min)');
    const stt = (await call('/api/signage/admin/weather-status')).j;
    ok(stt.sources[0].resting && /not a picture/.test(stt.sources[0].err), 'weather status: nowCOAST resting, with its error');
    // every source down: a new area has no radar; an area shown before keeps its last loop, marked failed
    wx.ncep = 'down'; wx.iem = 'down';
    r = await call('/api/signage/admin/weather-preview', { method: 'POST', headers: A, body: JSON.stringify({ layers: [{ ...radarA, id: 'rc', w: 700, h: 400 }, { ...radarA, id: 'rd' }] }) });
    ok(r.j.layers.rc.failed && !r.j.layers.rc.frames.length && r.j.layers.rc.stale, 'every source down: no radar, and it says so');
    ok(r.j.layers.rd.failed && r.j.layers.rd.frames.length >= 8 && r.j.layers.rd.source === 'NOAA nowCOAST', 'every source down: an area shown before keeps its last loop, marked');
    ok((await call('/api/signage/weather?slide=wx', { headers: {} })).code === 200 && (await fetch(base + '/api/signage/admin/weather-preview', { method: 'POST', headers: A, body: '{}' })).status === 401, 'weather preview needs sign-in');
    wx.nowcoast = wx.ncep = wx.iem = 'ok';
    await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(before) });
  }

  // re-saving keeps the secrets
  const cur = (await call('/api/signage/admin/content')).j.content;
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(cur) }); ok(r.j.content.alerts.sources[0].token === tokOnly, 'secret kept on save');
}

main().catch(e => { failed++; console.log('FAIL ' + e.stack); }).finally(() => {
  try { stand.close(); } catch { /* not started */ }
  if (child) child.kill(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} failed, ${passed} passed` : `All ${passed} checks passed`);
  process.exit(failed ? 1 : 0);
});
