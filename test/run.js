#!/usr/bin/env node
/*
 * Tests for the signage tool: starts the real server.js on a spare port with temporary settings and data, and a
 * stand-in production dashboard for the service times. Run: node test/run.js
 */
'use strict';
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'signage-test-'));
let failed = 0, passed = 0, child = null, cookie = '';
const HAVE_FFMPEG = (() => { try { require('child_process').execFileSync('ffmpeg', ['-hide_banner', '-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const ok = (c, m) => { if (c) passed++; else { failed++; console.log('FAIL ' + m); } };
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const wait = ms => new Promise(r => setTimeout(r, ms));

// A stand-in dashboard: /api/dashboard/plan-times
let svc = { name: 'Sunday 9:00', type: 'service', startsAt: new Date(Date.now() + 26 * 3600e3).toISOString(), endsAt: null };
const dash = http.createServer((req, res) => {
  if (req.url === '/api/dashboard/plan-times') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, plan: { serviceType: 'Sunday', title: 'Week 3' }, planTimes: [svc] })); }
  if (req.url === '/api/dashboard/pp-timers') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ connected: true, timers: [{ name: 'Service Countdown', type: 'countdown', seconds: 290, state: 'running' }] })); }
  res.writeHead(404); res.end();
});

async function main() {
  // ---- live video: picking a capture mode the device supports (Mac), and readable errors
  const { pickMode, explain } = require('../live');
  ok(JSON.stringify(pickMode(['Supported modes:', '  1280x720@[1.000000 30.000000]fps', '  640x480@[1.000000 30.000000]fps'])) === '{"size":"1280x720","rate":"30"}', 'FaceTime-style camera: 720p at 30');
  ok(JSON.stringify(pickMode(['Supported modes:', '  1920x1080@[59.940060 59.940060]fps', '  1280x720@[59.940060 59.940060]fps'])) === '{"size":"1920x1080","rate":"59.940060"}', 'capture box: its own rate');
  ok(pickMode(['Error opening input files: Input/output error']) === null, 'no mode list: nothing to pick');
  ok(JSON.stringify(pickMode(['Supported modes:', '  1552x1552@[1.000000 30.000000]fps', '  1920x1080@[1.000000 30.000000]fps', '  1280x720@[1.000000 30.000000]fps', '  1080x1920@[1.000000 30.000000]fps'])) === '{"size":"1920x1080","rate":"30"}', 'newer Mac camera: 1080p, not the square Center Stage mode');
  ok(/Privacy & Security/.test(explain(['Cannot use FaceTime HD Camera (not authorized)'])), 'camera permission explained');
  const port = await freePort();
  await new Promise(r => dash.listen(0, r));
  const dashUrl = 'http://127.0.0.1:' + dash.address().port;
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port, dataDir: path.join(tmp, 'data') }));
  const start = () => {
    child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--config=' + path.join(tmp, 'config.json'), '--no-import'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SIGNAGE_LIVE_TEST_INPUT: 'lavfi', SIGNAGE_LIVE_IDLE_MS: '6000' } });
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
  const A = { 'x-dashboard-admin': '1', 'content-type': 'application/json' };

  // ---- sign-in: first visit sets the password
  let r = await call('/api/signage/session/status'); ok(r.j && !r.j.hasPassword && r.j.canSetup, 'no password at first');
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
  r = await fetch(base + '/signage'); ok(!r.headers.get('x-frame-options'), 'player can be framed by the dashboard');

  // ---- the dashboard's service times
  r = await call('/api/tool/test-dashboard', { method: 'POST', headers: A, body: JSON.stringify({ dashboardUrl: dashUrl }) }); ok(r.j.ok && /next is/.test(r.j.message), 'dashboard test: ' + (r.j && r.j.message));
  r = await call('/api/tool/test-dashboard', { method: 'POST', headers: A, body: JSON.stringify({ dashboardUrl: base }) }); ok(!r.j.ok, 'a non-dashboard address is refused');
  r = await call('/api/tool/settings', { method: 'POST', headers: A, body: JSON.stringify({ dashboardUrl: dashUrl + '/' }) }); ok(r.j.ok && r.j.dashboardUrl === dashUrl && r.j.dashboard.ok, 'dashboard address saved');
  r = await call('/api/signage/now'); ok(r.j.planTimes.length === 1 && r.j.planTimes[0].name === 'Sunday 9:00' && r.j.planTimes[0].plan === 'Sunday · Week 3', 'player gets the service times');
  r = await call('/api/signage/session/status'); ok(r.j.settingsUrl === dashUrl + '/settings', 'link to the dashboard settings');

  // ---- content
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify({ slides: [{ type: 'text', heading: 'Welcome', body: 'Hello' }], alerts: { enabled: true, sources: [{ kind: 'webhook', name: 'Emergent', only: 'Lockdown, Shelter in Place, Evacuate, Hold' }, { kind: 'webhook', name: 'Other' }] } }) });
  ok(r.code === 200, 'content saved');
  const [tokE3, tokOther] = r.j.content.alerts.sources.map(s => s.token);
  r = await call('/api/signage/now'); ok(r.j.slides.length === 1 && r.j.slides[0].heading === 'Welcome', 'player gets the slides');
  ok(!JSON.stringify(r.j).includes(tokE3), 'webhook secret not on screens');

  // ---- webhooks
  const scr = async () => (await call('/api/signage/alerts')).j.alerts;
  const hook = (tok, b, ct = 'application/json', extra = {}) => call('/api/signage/cap-webhook/' + tok, { method: 'POST', headers: { 'content-type': ct, ...extra }, body: b });
  ok((await call('/api/signage/cap-webhook/' + 'a'.repeat(40), { method: 'POST', body: '{}' })).code === 404, 'wrong secret: not found');
  ok((await call('/api/signage/cap-webhook/' + tokE3)).code === 200, 'GET on the webhook says what it is');
  const e3 = (event, id, type, drill = false) => JSON.stringify({ event, alert: { id, name: type, created_at: new Date().toISOString(), account: { id: 1, name: 'County Schools' },
    group: { id: 2, name: 'Lincoln Elementary' }, alert_type: { id: null, name: type }, launched_by: { id: 0, name: 'Front office' }, is_drill: drill, is_external: false } });
  const cap = (id, event, msgType, type, drill = false) => `<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>e3-alert-${id}-${event}</identifier><sender>emergent</sender><sent>2026-11-21T15:00:00-05:00</sent><status>${drill ? 'Exercise' : 'Actual'}</status><msgType>${msgType}</msgType><scope>Private</scope><info><event>${type}</event><urgency>Immediate</urgency><severity>Unknown</severity><certainty>Observed</certainty><parameter><valueName>alert_id</valueName><value>${id}</value></parameter><parameter><valueName>group_name</valueName><value>Lincoln Elementary</value></parameter></info></alert>`;
  // Emergent E3 Standard
  await hook(tokE3, e3('alert.created', 101, 'Lockdown'), 'application/json', { authorization: 'Basic ZTM6eA==' }); let s = await scr();
  ok(s.length === 1 && s[0].event === 'Lockdown' && s[0].area === 'Lincoln Elementary' && s[0].takeover && s[0].expires > Date.now() + 23 * 3600e3, 'E3 lockdown fills the screen until ended');
  await hook(tokE3, e3('alert.created', 101, 'Lockdown')); ok((await scr()).length === 1, 'E3 retry not doubled');
  await hook(tokE3, e3('alert.cancelled', 101, 'Lockdown')); await hook(tokE3, e3('alert.updated', 101, 'Shelter in Place')); s = await scr();
  ok(s.length === 1 && s[0].event === 'Shelter in Place', 'E3 type change');
  await hook(tokE3, e3('alert.created', 102, 'Hold')); await hook(tokE3, e3('alert.updated', 102, 'Evacuate')); await hook(tokE3, e3('alert.cancelled', 102, 'Hold')); s = await scr();
  ok(s.some(x => x.event === 'Evacuate') && !s.some(x => x.event === 'Hold'), 'E3 type change out of order');
  // restart in the middle of an emergency
  child.kill(); await wait(300); start(); await up();
  ok((await scr()).length === 2, 'alerts survive a restart');
  await hook(tokE3, e3('alert.ended', 101, 'Shelter in Place')); s = await scr(); ok(s.length === 1 && s[0].event === 'Evacuate', 'E3 end takes only that alert down');
  await hook(tokE3, e3('alert.updated', 101, 'Shelter in Place')); ok(!(await scr()).some(x => x.event === 'Shelter in Place'), 'late webhook after the end ignored');
  await hook(tokE3, e3('alert.ended', 102, 'Evacuate')); ok((await scr()).length === 0, 'all ended');
  r = await hook(tokE3, e3('alert.created', 103, 'Silent Panic')); ok((await scr()).length === 0 && r.j.added === 0, 'type not in “only these” (silent) not shown');
  r = await hook(tokE3, e3('alert.created', 104, 'Lockdown', true)); ok((await scr()).length === 0 && r.j.tests === 1, 'drill hidden');
  // Emergent CAP Standard
  await hook(tokE3, cap(201, 'alert.created', 'Alert', 'Lockdown'), 'application/xml'); ok((await scr()).length === 1, 'E3 CAP alert');
  await hook(tokE3, cap(201, 'alert.ended', 'Cancel', 'Lockdown'), 'application/xml'); ok((await scr()).length === 0, 'E3 CAP end');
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
  await call('/api/signage/admin/clear-test-alert', { method: 'POST', headers: A, body: '{}' }); ok((await scr()).length === 0, 'test alert ended');
  // ---- countdowns: ProPresenter timers through the dashboard
  r = await call('/api/signage/timers'); ok(r.j.connected && r.j.timers[0].name === 'Service Countdown' && r.j.timers[0].seconds === 290, 'timers from the dashboard');
  r = await call('/api/signage/admin/timer-names'); ok(r.j.names.includes('Service Countdown'), 'timer names for the content area');

  // ---- service-aware slides and the live box
  const c2 = (await call('/api/signage/admin/content')).j.content;
  c2.slides = [{ type: 'text', heading: 'Welcome', when: 'noservice' }, { type: 'countdown', source: 'Service Countdown', when: 'noservice' }, { type: 'live', when: 'service', sound: true }];
  c2.display.box = { when: 'noservice', corner: 'br', size: 'medium' }; c2.display.countdown = { source: 'service', within: 30 };
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c2) }); ok(r.code === 200 && r.j.content.slides[2].sound === true && r.j.content.display.countdown.within === 30, 'live/countdown content saved');
  r = await call('/api/signage/now'); ok(!r.j.serviceOn && r.j.slides.map(x => x.type).join() === 'text,countdown' && !r.j.live.enabled && !r.j.live.box, 'no service: slides outside services; live off');
  svc = { ...svc, startsAt: new Date(Date.now() - 10 * 60e3).toISOString() };   // a service started 10 minutes ago
  await call('/api/tool/settings', { method: 'POST', headers: A, body: JSON.stringify({ dashboardUrl: dashUrl }) });   // (re-reads the times now)
  r = await call('/api/signage/now'); ok(r.j.serviceOn && r.j.slides.map(x => x.type).join() === 'live' && r.j.nextChange > Date.now(), 'service on: only the live slide, and when it ends');
  ok((await call('/signage/live/index.m3u8')).code === 404, 'live video off: nothing');
  ok((await call('/api/tool/settings', { method: 'POST', headers: A, body: JSON.stringify({ dashboardUrl: dashUrl, ffmpegPath: 'C:\\Windows\\notepad.exe' }) })).code === 400, 'ffmpeg location must be ffmpeg');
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
             { kind: 'script', text: 'nope' }, { kind: 'countdown', source: 'Service Countdown', style: {} }] } }];
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c3) });
  const dz = r.j.content.slides[0].design, l0 = dz.layers[0];
  ok(r.code === 200 && dz.bg.media === 'config.json' && dz.bg.dim === 90 && dz.bg.color === '#0b0d10', 'design background cleaned (file name only, limits, colors)');
  ok(dz.layers.length === 2 && l0.x === 3840 && l0.w === 8 && l0.style.font === 'Inter' && l0.style.size === 600 && l0.style.color === '#ffffff' && l0.style.bg === '#123456', 'design layers cleaned (unknown kinds dropped, sizes, fonts, colors)');
  ok(r.j.content.slides[0].bar === true, 'bottom bar choice kept');
  for (const f of ['/signage/design.js', '/signage/designer.js', '/signage/vendor/fonts/fonts.css', '/signage/vendor/fonts/inter.woff2'])
    ok((await fetch(base + f)).status === 200, 'served: ' + f);
  ok((await fetch(base + '/signage/vendor/fonts/..%2F..%2Fconfig.json')).status === 404, 'only font files');
  r = await call('/api/signage/now'); ok(r.j.slides[0].type === 'design' && r.j.slides[0].design.layers.length === 2, 'the player gets the design');
  // ---- QR code layers, playlists for different screens
  c3.playlists = [{ name: 'Lobby' }, { name: 'Lobby' }, { name: '  ' }, { name: 'Green Room!' }];
  c3.slides = [{ id: 'q', type: 'design', playlists: ['lobby', 'nope'], design: { layers: [{ kind: 'qr', text: 'https://example.org', dark: '#112233', light: '', style: {} }] } },
               { id: 'g', type: 'text', heading: 'G', playlists: ['green-room'] }, { id: 'e', type: 'text', heading: 'E' }];
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c3) });
  const qr = r.j.content.slides[0].design.layers[0];
  ok(qr.kind === 'qr' && qr.text === 'https://example.org' && qr.dark === '#112233' && qr.light === '', 'QR layer kept (colors, see-through background)');
  ok(JSON.stringify(r.j.content.playlists.map(x => x.id)) === '["lobby","lobby-2","green-room"]', 'playlists: ids from names, unique, empty names dropped');
  ok(JSON.stringify(r.j.content.slides[0].playlists) === '["lobby"]', 'a slide keeps only existing playlists');
  const ids = async q => (await call('/api/signage/now' + q)).j.slides.map(x => x.id).join();
  ok(await ids('?p=lobby') === 'q,e' && await ids('?p=green-room') === 'g,e' && await ids('') === 'q,g,e' && await ids('?p=unknown') === 'q,g,e', 'each screen gets its playlist (and slides for every screen)');
  ok((await fetch(base + '/signage/vendor/qrcode.js')).status === 200, 'QR library served');

  // ---- SRP format (Standard Response Protocol): webhook sources on by default, others off
  const { srpOf } = require('../cap');
  ok(srpOf({ event: 'Lockdown' }) === 'lockdown' && srpOf({ headline: 'LOCKOUT now' }) === 'secure' && srpOf({ event: 'Fire', instruction: 'Evacuate to the field' }) === 'evacuate' &&
     srpOf({ event: 'Shelter in Place' }) === 'shelter' && srpOf({ headline: 'Hold in your room', description: 'secure your things' }) === 'hold' && srpOf({ event: 'Medical', description: 'household' }) === '', 'SRP actions found in an alert');
  const keepSources = c3.alerts.sources;
  c3.alerts.enabled = true; c3.alerts.srp = { enabled: true, lockdown: { color: '#aa0000', text: 'Changed wording', icon: '../x.png', local: 'not for lockdown' },
    shelter: { local: 'Tornado: interior hallways' }, hold: { icon: 'none' } };
  c3.alerts.sources = [{ kind: 'webhook', name: 'School' }, { kind: 'webhook', name: 'Weather relay', srp: false }, { kind: 'nws', area: 'TN' }];
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c3) });
  const sa = r.j.content.alerts;
  ok(sa.srp.lockdown.icon === 'x.png' && sa.srp.hold.icon === 'none' && sa.srp.secure.icon === 'official' && sa.sources.map(x => x.srp).join() === 'true,false,false', 'SRP settings: the official icon by default, or none, or a file name only; on for webhooks, off for weather');
  ok(sa.srp.lockdown.text === 'Locks, Lights, Out of Sight' && sa.srp.hold.text === 'In Your Room or Area. Clear the Halls' && sa.srp.lockdown.local === '' && sa.srp.shelter.local === 'Tornado: interior hallways', 'SRP directives are the official ones and fixed; local details only for Evacuate/Shelter');
  for (const k of ['hold', 'secure', 'lockdown', 'evacuate', 'shelter']) { const rr = await fetch(base + '/signage/srp/' + k + '.png'); ok(rr.status === 200 && rr.headers.get('content-type') === 'image/png', 'SRP icon served: ' + k); }
  await hook(sa.sources[1].token, JSON.stringify({ title: 'Wind Advisory', message: 'Secure loose objects', severity: 'moderate' }));
  await hook(sa.sources[0].token, e3('alert.created', 900, 'Lockdown'));
  r = await call('/api/signage/alerts');
  const lk = r.j.alerts.find(x => x.event === 'Lockdown'), wx = r.j.alerts.find(x => x.event === 'Wind Advisory');
  ok(lk && lk.srp === 'lockdown' && lk.takeover && r.j.srp.lockdown.color === '#aa0000', 'a school lockdown shows in SRP format, full screen');
  ok(wx && !wx.srp && !wx.takeover, 'a weather "secure" from a non-SRP source stays a normal alert');
  await hook(sa.sources[0].token, e3('alert.ended', 900, 'Lockdown'));
  await call('/api/signage/admin/send-test-alert', { method: 'POST', headers: A, body: JSON.stringify({ srp: 'evacuate' }) });
  r = await call('/api/signage/alerts'); ok(r.j.alerts[0].test && r.j.alerts[0].srp === 'evacuate' && r.j.alerts[0].takeover, 'SRP test alert (Evacuate)');
  await call('/api/signage/admin/clear-test-alert', { method: 'POST', headers: A, body: '{}' });
  c3.alerts.sources = keepSources; c3.alerts.srp = { enabled: false };

  // ---- in a browser (if Playwright is installed): a design fills the screen, and an emergency alert stays above every layer
  let pw = null; try { pw = require('playwright'); } catch { /* not installed */ }
  if (pw) {
    c3.slides = [{ type: 'design', design: { bg: { kind: 'color', color: '#223344' }, layers: [
      { kind: 'shape', x: -200, y: -200, w: 2400, h: 1500, style: { bg: '#ff00ff' } },
      { kind: 'text', text: 'TOP LAYER', x: 0, y: 0, w: 1920, h: 1080, style: { size: 200, bg: '#00ff00', bgOpacity: 60 } }] } }];
    await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(c3) });
    const br = await pw.chromium.launch(), pg = await br.newPage({ viewport: { width: 1280, height: 720 } });
    await pg.goto(base + '/signage'); await pg.waitForTimeout(1500);
    const fill = await pg.evaluate(() => { const r = document.querySelector('.layer.on .dz').getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); });
    ok(fill.join() === '0,0,1280,720', 'a design fills the screen (' + fill + ')');
    await call('/api/signage/admin/send-test-alert', { method: 'POST', headers: A, body: '{"takeover":true}' });
    await pg.evaluate(() => new Promise(r => setTimeout(r, 0))); await pg.reload(); await pg.waitForTimeout(1500);
    const cover = await pg.evaluate(() => { let n = 0, a = 0; for (let x = 10; x < innerWidth; x += 90) for (let y = 10; y < innerHeight; y += 70) { n++; const e = document.elementFromPoint(x, y); if (e && e.closest('#alert')) a++; } return [a, n]; });
    ok(cover[0] === cover[1], `a full-screen alert covers every layer (${cover[0]}/${cover[1]} points)`);
    await call('/api/signage/admin/clear-test-alert', { method: 'POST', headers: A, body: '{}' });
    await br.close();
  } else console.log('(Playwright not installed: the in-browser checks were skipped)');

  // re-saving keeps the secrets
  const cur = (await call('/api/signage/admin/content')).j.content;
  r = await call('/api/signage/admin/content', { method: 'POST', headers: A, body: JSON.stringify(cur) }); ok(r.j.content.alerts.sources[0].token === tokE3, 'secret kept on save');
}

main().catch(e => { failed++; console.log('FAIL ' + e.stack); }).finally(() => {
  if (child) child.kill(); dash.close(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} failed, ${passed} passed` : `All ${passed} checks passed`);
  process.exit(failed ? 1 : 0);
});
