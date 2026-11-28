/*
 * Live video for the signage player: an SDI (or HDMI) feed through a USB capture box on this computer, or a stream
 * from an encoder on the network, for every screen, under a second behind.
 *
 * - One ffmpeg (H.264 + AAC) for all screens, started when a screen asks for the video and stopped ~45 s after the
 *   last one stops. Nothing runs otherwise.
 * - Low latency: ffmpeg writes fragmented MP4 in ~0.1 s pieces to its stdout; this module splits it into pieces
 *   (init = ftyp+moov, then moof+mdat fragments) and sends each one straight on to every screen connected to
 *   /signage/live/stream.mp4 (one long HTTP response). A screen that joins gets the init and the fragments since the
 *   last keyframe (one a second), so it starts at once; the player (Media Source Extensions) stays at the live edge.
 * - Fallback for browsers without MSE (older iPhones, some TVs): HLS at /signage/live/index.m3u8, made from the same
 *   pieces by a second ffmpeg that only copies (no second encode), started only while such a screen asks (~2-3 s).
 * - Capture devices: DirectShow (Windows), AVFoundation (Mac), V4L2 + ALSA (Linux). Interlaced SDI (1080i) is
 *   de-interlaced. A network stream: rtsp/rtmp/srt/udp/rtp/http(s) addresses only (never local files).
 * - Testing without a capture box: SIGNAGE_LIVE_TEST_INPUT=lavfi uses ffmpeg's test pattern and tone.
 */
'use strict';
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const IDLE_MS = Number(process.env.SIGNAGE_LIVE_IDLE_MS) || 45e3;   // (shorter in tests)
const QUALITY = { 480: 1200, 720: 3000, 1080: 5500 };   // height -> video kbit/s
const URL_OK = /^(rtsps?|rtmps?|srt|udp|rtp|https?):\/\/\S+$/i;
const PROTOCOLS = 'http,https,tcp,tls,crypto,udp,rtp,rtsp,rtsps,srt,rtmp,rtmps,hls,data';

function createLive(o) {
  // o: { config: () => content.live, ffmpegPath: () => 'ffmpeg', log }
  let proc = null, procKey = '', dir = null, wantedAt = 0, startedAt = 0, lastErr = '', errLines = [], restartTimer = null, stopping = false;
  // The stream: init segment, the fragments since the last keyframe (for screens that join), its codecs, the screens
  let init = null, gop = [], codecs = '', lastFragAt = 0, split = null;
  const viewers = new Set();          // { res } of /signage/live/stream.mp4, and HLS's remux ffmpeg
  let hls = null, hlsWantedAt = 0;    // the HLS fallback (a copying ffmpeg fed from the pieces)
  const modeFor = {};
  // What the live video did lately (starts, stops, restarts, ffmpeg's warnings), for the content area as well as the log
  const events = [];
  const note = (m, quiet) => { events.push({ at: Date.now(), m }); if (events.length > 40) events.shift(); if (!quiet) o.log('Live video: ' + m); };   // Mac: a device that turned down ffmpeg's default frame rate/size -> { size, rate } it does support

  const cfg = () => o.config() || {};
  const TEST = process.env.SIGNAGE_LIVE_TEST_INPUT === 'lavfi';   // the test pattern stands in for a capture device
  const enabled = () => (cfg().source === 'device' && (!!cfg().video || TEST)) || (cfg().source === 'url' && URL_OK.test(cfg().url || ''));

  function inputArgs(c) {
    if (TEST && c.source === 'device')
      // (stamped from a made-up start-up time, like a real capture device: see setpts below)
      return ['-re', '-itsoffset', '15283.671', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-re', '-itsoffset', '15283.902', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'];
    if (c.source === 'url') return ['-protocol_whitelist', PROTOCOLS, '-rw_timeout', '15000000', '-i', c.url];
    if (process.platform === 'win32') return ['-f', 'dshow', '-rtbufsize', '512M', '-i', 'video=' + c.video + (c.audio ? ':audio=' + c.audio : '')];
    if (process.platform === 'darwin') {
      const m = modeFor[c.video];
      return ['-f', 'avfoundation', ...(m ? ['-framerate', m.rate, '-video_size', m.size] : []), '-i', c.video + ':' + (c.audio || 'none')];
    }
    return ['-f', 'v4l2', '-i', c.video, ...(c.audio ? ['-f', 'alsa', '-i', c.audio] : [])];
  }
  function args(c) {
    const h = QUALITY[c.quality] ? Number(c.quality) : 720, kbps = QUALITY[h];
    const dev = c.source === 'device', audio = !dev || TEST || !!c.audio;   // a stream may have sound; a device only if one is chosen
    const audioIn = dev && (TEST || (process.platform === 'linux' && c.audio)) ? '1:a:0' : '0:a:0?';
    return ['-hide_banner', '-loglevel', 'warning', '-nostdin', ...inputArgs(c),
      '-map', '0:v:0', ...(audio ? ['-map', audioIn] : ['-an']),
      // Capture devices (Mac especially) stamp frames from the computer's start-up time: start at 0, or ffmpeg fills the gap
      // with copies of the first frame (hours of them) and the stream never appears. And a fixed output frame rate: a
      // camera whose rate ffmpeg can't work out otherwise counts as its clock (1,000,000 fps), with the same result.
      '-vf', `setpts=PTS-STARTPTS,fps=${outRate(c)},yadif=mode=0:deint=interlaced,scale=-2:${h},format=yuv420p`,
      ...(audio ? ['-af', 'asetpts=PTS-STARTPTS'] : []),
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'main',
      '-b:v', kbps + 'k', '-maxrate', kbps + 'k', '-bufsize', kbps * 2 + 'k', '-force_key_frames', 'expr:if(isnan(prev_forced_t),1,gte(t-prev_forced_t,1))', '-g', '60', '-sc_threshold', '0',
      ...(audio ? ['-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000'] : []),
      // fragmented MP4, a fragment every 0.1 s (and at each keyframe), written out at once
      '-f', 'mp4', '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '100000', '-flush_packets', '1', 'pipe:1'];
  }
  // The frame rate sent to the screens: the device's (as picked), 30 otherwise; 50/60 fps sources at half (plenty for a signage screen)
  function outRate(c) {
    const m = c.source === 'device' && modeFor[c.video], r = m ? Number(m.rate) : 30;
    const out = !Number.isFinite(r) || r <= 0 ? 30 : r > 31 ? r / 2 : r;
    return Math.abs(out - 29.97) < 0.02 ? '30000/1001' : Math.abs(out - 30) < 0.02 ? '30' : String(Math.round(out * 1000) / 1000);
  }
  const keyOf = c => JSON.stringify([c.source, c.video, c.audio, c.url, c.quality]);

  function cleanDir() { if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* in use */ } dir = null; } }
  function start() {
    clearTimeout(restartTimer); restartTimer = null;
    if (proc || !enabled()) return;
    const c = cfg();
    procKey = keyOf(c); startedAt = Date.now(); errLines = []; stopping = false;
    init = null; gop = []; codecs = ''; lastFragAt = 0;
    try { proc = spawn(o.ffmpegPath() || 'ffmpeg', args(c), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); }
    catch (e) { lastErr = e.message; proc = null; return; }
    const me = proc;
    split = boxSplitter(onPiece);
    me.stdout.on('data', d => { if (proc === me) split(d); });
    note(`started (${c.source === 'url' ? 'stream' : 'capture ' + (c.video || 'test')})`);
    // the exact command, to try by hand (a password in a stream address is hidden)
    const q = a => /^[\w@%+=:,./-]+$/.test(a) ? a : `"${a.replace(/(["\\$`])/g, '\\$1')}"`;
    note([o.ffmpegPath() || 'ffmpeg', ...args(c)].map(a => q(String(a).replace(/(:\/\/)[^/@\s]+@/, '$1***@'))).join(' '));
    const seen = new Set();
    me.stderr.on('data', d => {
      const lines = String(d).split(/\r?\n/).filter(Boolean);
      errLines.push(...lines); errLines = errLines.slice(-60);
      for (const l of lines) {   // each different warning once per run (a camera can repeat one many times a second)
        const k = l.replace(/0x[0-9a-f]+/gi, '').replace(/\d+/g, '#');
        if (seen.has(k) || seen.size > 12 || /^\s*\[[^\]]*\]\s+\d+x\d+@|Supported (modes|pixel formats)|^\s*\[[^\]]*\]\s+(uyvy|yuyv|nv12|0rgb|bgr0)/i.test(l)) continue;
        seen.add(k); note('ffmpeg: ' + l.replace(/^\[[^\]]*@ 0x[0-9a-f]+\]\s*/i, ''), true);
      }
    });
    me.on('error', e => { lastErr = e.code === 'ENOENT' ? 'ffmpeg wasn’t found. Install it, or set its location under “This signage tool”.' : e.message; });
    me.on('exit', code => {
      if (proc !== me) return;
      proc = null;
      endViewers();   // the next run has a new init: screens reconnect
      if (stopping) return;
      // The device turned down the frame rate or size: use one it listed, and try again straight away
      const fix = process.platform === 'darwin' && c.source === 'device' && pickMode(errLines);
      if (fix && JSON.stringify(fix) !== JSON.stringify(modeFor[c.video])) {
        modeFor[c.video] = fix;
        note(`${c.video} needs a mode it supports; using ${fix.size} at ${fix.rate} fps`);
        restartTimer = setTimeout(start, 300); return;
      }
      if (!/wasn’t found/.test(lastErr)) lastErr = explain(errLines) || (code === 0 ? 'the video source ended (the camera or stream stopped sending)' : `ffmpeg stopped (code ${code})`);
      note(`ffmpeg stopped after ${Math.round((Date.now() - startedAt) / 1000)} s: ${lastErr}` + (Date.now() - wantedAt < IDLE_MS ? ' (trying again)' : ''));
      if (Date.now() - wantedAt < IDLE_MS) restartTimer = setTimeout(start, Date.now() - startedAt < 10e3 ? 10e3 : 3e3);   // keep trying while screens want it
    });
  }
  function stop(why) {
    clearTimeout(restartTimer); restartTimer = null;
    if (proc) { stopping = true; note(`stopped (${why})`); try { proc.kill(); } catch { /* gone */ } proc = null; }
    endViewers(); stopHls();
  }
  // Stop when nobody watches; restart when the settings change
  setInterval(() => {
    for (const v of viewers) if (!v.hls) { wantedAt = Date.now(); break; }   // a screen connected to the stream is watching (HLS screens count by asking)
    if (hls && Date.now() - hlsWantedAt > IDLE_MS) stopHls();
    if (proc && (Date.now() - wantedAt > IDLE_MS || !enabled())) stop(enabled() ? 'no screen is showing it' : 'turned off');
    else if (proc && keyOf(cfg()) !== procKey) { stop('settings changed'); setTimeout(start, 1500); }
  }, 2e3);

  // ---- the pieces from ffmpeg, on to the screens
  function onPiece(box) {
    if (box.type === 'ftyp') { init = box.buf; return; }
    if (box.type === 'moov') {
      init = init ? Buffer.concat([init, box.buf]) : box.buf; codecs = codecsOf(box.buf); gop = [];
      for (const v of viewers) if (!v.started) begin(v);
      return;
    }
    if (box.type === 'moof') { split.pending = box.buf; return; }
    if (box.type !== 'mdat' || !split.pending || !init) return;
    const frag = Buffer.concat([split.pending, box.buf]), key = isKeyFragment(split.pending, init);
    split.pending = null; lastFragAt = Date.now();
    if (key) gop = [frag]; else if (gop.length) gop.push(frag);
    if (gop.length > 200) gop = gop.slice(-200);
    for (const v of viewers) if (v.started) send(v, frag);
  }
  function send(v, buf) {
    if (v.hls) { try { v.stdin.write(buf); } catch { /* closed */ } return; }
    if (v.res.writableLength > 8e6) { v.res.destroy(); viewers.delete(v); return; }   // a screen that can't keep up
    v.res.write(buf);
  }
  function begin(v) {   // a screen's first data: the init, then from the last keyframe on
    if (!init || !gop.length) return;
    v.started = true;
    if (!v.hls) v.res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'X-Live-Codecs': codecs, 'X-Content-Type-Options': 'nosniff' });
    send(v, init); for (const f of gop) send(v, f);
  }
  function endViewers() {
    for (const v of viewers) { if (v.hls) continue; viewers.delete(v); try { v.started ? v.res.end() : (v.res.writeHead(503, { 'Retry-After': '2' }), v.res.end()); } catch { /* gone */ } }
    stopHls();
  }
  // Screens waiting for their first keyframe join at the next one
  setInterval(() => { for (const v of viewers) if (!v.started) { if (init && gop.length) begin(v); else if (Date.now() - v.at > 20e3) { viewers.delete(v); try { v.res.writeHead(503, { 'Retry-After': '2' }); v.res.end(stalled(false) || lastErr || 'Starting…'); } catch { /* gone */ } } } }, 200);

  // ---- HLS fallback: a copying ffmpeg fed from the same pieces
  function startHls() {
    if (hls || !init) return;
    cleanDir(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signage-live-'));
    let p;
    try {
      p = spawn(o.ffmpegPath() || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'mp4', '-i', 'pipe:0', '-c', 'copy', '-f', 'hls', '-hls_time', '1', '-hls_list_size', '6',
        '-hls_flags', 'delete_segments+independent_segments+omit_endlist+temp_file', '-hls_segment_filename', path.join(dir, 'seg_%06d.ts'), path.join(dir, 'index.m3u8')],
        { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    } catch (e) { note('HLS fallback: ' + e.message); return; }
    const v = { hls: true, stdin: p.stdin, started: false, at: Date.now() };
    p.stdin.on('error', () => {});
    p.stderr.on('data', d => note('HLS fallback: ' + String(d).trim().split(/\r?\n/).pop(), true));
    p.on('exit', () => { viewers.delete(v); if (hls && hls.p === p) hls = null; });
    hls = { p, v }; viewers.add(v); begin(v);
    note('HLS fallback started (a screen without low-latency playback)');
  }
  function stopHls() { if (!hls) return; const h = hls; hls = null; viewers.delete(h.v); try { h.p.stdin.end(); h.p.kill(); } catch { /* gone */ } setTimeout(cleanDir, 1500); }

  // GET /signage/live/stream.mp4 (low latency), /signage/live/index.m3u8 and seg_000123.ts (fallback)
  function handle(req, res, p) {
    const name = p.slice('/signage/live/'.length);
    if (!/^(stream\.mp4|index\.m3u8|seg_\d{1,9}\.ts)$/.test(name)) { res.writeHead(404); res.end(); return; }
    if (!enabled()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Live video is off'); return; }
    wantedAt = Date.now();
    if (!proc && !restartTimer) start();
    if (name === 'stream.mp4') {
      const v = { res, started: false, at: Date.now() };
      viewers.add(v);
      res.on('close', () => viewers.delete(v));   // (the response: the screen went away)
      if (init && gop.length) begin(v);
      return;
    }
    hlsWantedAt = Date.now();
    if (!hls) startHls();
    const f = dir && path.join(dir, name);
    fs.readFile(f || '', (err, buf) => {
      if (err) { res.writeHead(503, { 'Content-Type': 'text/plain', 'Retry-After': '2', 'Cache-Control': 'no-store' }); res.end(lastErr && !proc ? lastErr : stalled(false) || 'Starting…'); return; }
      res.writeHead(200, { 'Content-Type': name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
        'Cache-Control': name.endsWith('.m3u8') ? 'no-store' : 'max-age=60' });
      res.end(buf);
    });
  }

  // Running but nothing comes out: the device opened but sends no frames (on a Mac, typically no camera permission)
  const STALL_MS = 12e3;
  const flowing = () => !!init && Date.now() - lastFragAt < 5e3;
  function stalled(ready) {
    if (!proc || ready || Date.now() - Math.max(startedAt, lastFragAt) < STALL_MS) return '';
    const c = cfg();
    if (c.source === 'url') return 'No video is coming from the stream address yet: check the address, and that the encoder is streaming.';
    return 'The capture device opened, but no video is coming from it. ' + (process.platform === 'darwin'
      ? 'On a Mac this usually means camera access isn’t allowed for the app that starts the tool: System Settings → Privacy & Security → Camera → turn on Terminal (or that app), then restart the tool. Also check that no other app (FaceTime, Zoom, a browser tab, OBS) is using it.'
      : 'Check that no other program is using it, and (for a capture box) that it has a signal.');
  }
  function status() {
    const ready = flowing();
    return { enabled: enabled(), running: !!proc, ready, error: proc ? stalled(ready) : lastErr, since: proc ? startedAt : 0, codecs,
      screens: [...viewers].filter(v => !v.hls).length, hls: !!hls, watching: proc ? Date.now() - wantedAt < 10e3 : false, events: events.slice(-15) };
  }

  // A frame from the stream being sent (the newest segment), to tell "the feed is black" from "the player isn't playing"
  function frame() {
    if (!proc) return Promise.resolve({ ok: false, message: 'The live video isn’t running (press Preview first).' });
    if (!flowing() || !gop.length) return Promise.resolve({ ok: false, message: 'No video yet: still starting.' });
    const seg = path.join(os.tmpdir(), `signage-frame-${process.pid}-${Date.now()}.mp4`);
    fs.writeFileSync(seg, Buffer.concat([init, ...gop]));
    return new Promise(resolve => {
      const ff = spawn(o.ffmpegPath() || 'ffmpeg', ['-hide_banner', '-loglevel', 'info', '-nostdin', '-i', seg, '-frames:v', '1',
        '-vf', 'signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG,scale=640:-2', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'], { windowsHide: true });
      const out = [], err = [];
      const t = setTimeout(() => ff.kill(), 10e3);
      ff.stdout.on('data', d => out.push(d)); ff.stderr.on('data', d => err.push(d));
      ff.on('error', e => { clearTimeout(t); resolve({ ok: false, message: e.message }); });
      ff.on('close', () => {
        clearTimeout(t); fs.rm(seg, { force: true }, () => {});
        const log = Buffer.concat(err).toString(), jpg = Buffer.concat(out);
        const y = (log.match(/signalstats\.YAVG=([\d.]+)/) || [])[1], v = log.match(/Video: h264[^\n]*?(\d{2,5}x\d{2,5})[^\n]*?([\d.]+) fps/);
        const a = /Audio: aac/.test(log);
        if (!jpg.length) return resolve({ ok: false, message: 'Couldn’t read a frame from the stream.' });
        const bright = y == null ? null : Math.round((Number(y) - 16) / 2.19);   // 0-100 %
        resolve({ ok: true, image: 'data:image/jpeg;base64,' + jpg.toString('base64'), size: v ? v[1] : '', fps: v ? v[2] : '', audio: a, brightness: bright, black: bright != null && bright < 3 });
      });
    });
  }

  // Capture devices on this computer, for the content area's lists
  function devices() {
    const ff = o.ffmpegPath() || 'ffmpeg';
    const run = a => new Promise(resolve => execFile(ff, a, { timeout: 15000, windowsHide: true }, (err, so, se) => resolve({ err, out: String(se || '') + String(so || '') })));
    if (process.platform === 'win32') return run(['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy']).then(r => parseDshow(r.out, r.err));
    if (process.platform === 'darwin') return run(['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', '']).then(r => parseAvf(r.out, r.err));
    const video = [], audio = [];
    try {
      for (const d of fs.readdirSync('/dev').filter(f => /^video\d+$/.test(f)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
        let n = ''; try { n = fs.readFileSync(`/sys/class/video4linux/${d}/name`, 'utf8').trim(); } catch { /* no name */ }
        video.push({ value: '/dev/' + d, label: (n ? n + ' ' : '') + '(/dev/' + d + ')' });
      }
    } catch { /* none */ }
    try {
      for (const m of fs.readFileSync('/proc/asound/cards', 'utf8').matchAll(/^\s*(\d+)\s+\[[^\]]*\]:\s*(.+)$/gm)) audio.push({ value: 'hw:' + m[1], label: m[2].trim() + ' (hw:' + m[1] + ')' });
    } catch { /* none */ }
    return Promise.resolve({ video, audio, error: '' });
  }
  return { handle, status, devices, frame, stop, enabled };
}

// ---- fragmented MP4: top-level boxes (size + type), whatever the chunk boundaries
function boxSplitter(onBox) {
  let buf = Buffer.alloc(0);
  const fn = chunk => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (buf.length < 8) return;
      let size = buf.readUInt32BE(0), head = 8;
      if (size === 1) { if (buf.length < 16) return; size = Number(buf.readBigUInt64BE(8)); head = 16; }
      if (size < head) { buf = Buffer.alloc(0); return; }   // not MP4 (shouldn't happen): drop it
      if (buf.length < size) return;
      onBox({ type: buf.toString('latin1', 4, 8), buf: buf.subarray(0, size) });
      buf = buf.subarray(size);
    }
  };
  fn.pending = null;
  return fn;
}
// Child boxes of a box's payload
function* children(b, start = 8, end = b.length) {
  for (let i = start; i + 8 <= end;) {
    const size = b.readUInt32BE(i);
    if (size < 8 || i + size > end) return;
    yield { type: b.toString('latin1', i + 4, i + 8), start: i, end: i + size };
    i += size;
  }
}
const find = (b, path, start = 8, end = b.length) => {
  for (const c of children(b, start, end)) if (c.type === path[0]) return path.length === 1 ? c : find(b, path.slice(1), c.start + 8, c.end);
  return null;
};
// The video track's id, from moov
function videoTrack(moov) {
  const m = moov.indexOf('moov', 0, 'latin1') - 4;
  for (const t of children(moov, m + 8)) {
    if (t.type !== 'trak') continue;
    const hdlr = find(moov, ['mdia', 'hdlr'], t.start + 8, t.end), tkhd = find(moov, ['tkhd'], t.start + 8, t.end);
    if (hdlr && tkhd && moov.toString('latin1', hdlr.start + 16, hdlr.start + 20) === 'vide')
      return moov.readUInt32BE(tkhd.start + 8 + (moov[tkhd.start + 8] === 1 ? 20 : 12));
  }
  return 1;
}
// Does this fragment start with a keyframe (so a screen can start with it)?
function isKeyFragment(moof, init) {
  const vt = videoTrack(init);
  for (const traf of children(moof)) {
    if (traf.type !== 'traf') continue;
    const tfhd = find(moof, ['tfhd'], traf.start + 8, traf.end), trun = find(moof, ['trun'], traf.start + 8, traf.end);
    if (!tfhd || !trun || moof.readUInt32BE(tfhd.start + 12) !== vt) continue;
    const tf = moof.readUInt32BE(tfhd.start + 8) & 0xffffff;
    let o = tfhd.start + 16; if (tf & 1) o += 8; if (tf & 2) o += 4; if (tf & 8) o += 4; if (tf & 0x10) o += 4;
    const def = tf & 0x20 ? moof.readUInt32BE(o) : null;
    const rf = moof.readUInt32BE(trun.start + 8) & 0xffffff;
    let p = trun.start + 16; if (rf & 1) p += 4;
    let flags = null;
    if (rf & 4) flags = moof.readUInt32BE(p);
    else if (rf & 0x400) { if (rf & 0x100) p += 4; if (rf & 0x200) p += 4; flags = moof.readUInt32BE(p); }
    else flags = def;
    return flags != null && !(flags & 0x10000);   // sample_is_non_sync_sample not set
  }
  return false;
}
// "avc1.4d401f,mp4a.40.2" for the player's SourceBuffer
function codecsOf(moov) {
  const out = [], i = moov.indexOf('avcC', 0, 'latin1');
  if (i > 0) out.push('avc1.' + [moov[i + 5], moov[i + 6], moov[i + 7]].map(x => x.toString(16).padStart(2, '0')).join(''));
  if (moov.indexOf('mp4a', 0, 'latin1') > 0) out.push('mp4a.40.2');
  return out.join(',') || 'avc1.4d401f';
}

// ffmpeg's most useful line, in plain words where we know it
function explain(lines) {
  const all = lines.join('\n');
  if (/not authorized|permission|denied access|TCC/i.test(all))
    return 'This computer hasn’t allowed the signage tool to use the camera/capture device. Mac: System Settings → Privacy & Security → Camera (and Microphone) → allow Terminal (or the app that starts the tool), then restart the tool.';
  if (/Could not run graph|device already in use|busy|Could not set video options/i.test(all))
    return 'The capture device is busy or refused the settings (close other programs using it, e.g. OBS, Zoom, a browser tab). ' + (lines.filter(l => /error|could not|fail/i.test(l)).slice(-1)[0] || '');
  if (/Selected (framerate|video size)[^\n]*not supported/i.test(all)) return lines.filter(l => /Selected (framerate|video size)/i.test(l)).slice(-1)[0].replace(/^\[[^\]]*\]\s*/, '') + ' (and no listed mode worked)';
  let useful = lines.filter(l => !/^\s*\[[^\]]*\]\s+\d+x\d+@/.test(l) && !/Supported modes|Error opening input files/i.test(l));
  const errs = useful.filter(l => /error|fail|could not|cannot|invalid|not supported|denied|unable|no such|refused|timed? ?out/i.test(l));
  if (errs.length) useful = errs;
  return useful.slice(-2).map(l => l.replace(/^\[[^\]]*\]\s*/, '')).join(' · ');
}
// "Supported modes:" from AVFoundation, e.g. "  1280x720@[1.000000 30.000000]fps" -> the biggest size, at 30 fps where the
// range allows it, otherwise the device's own rate (e.g. 59.94 for a capture box on 1080p59.94)
function pickMode(lines) {
  if (!lines.some(l => /Supported modes/i.test(l))) return null;
  const modes = [];
  for (const l of lines) {
    const m = l.match(/(\d+)x(\d+)@\[([\d.]+)\s+([\d.]+)\]fps/);
    if (!m) continue;
    const lo = +m[3], hi = +m[4];
    const rate = lo <= 30.0001 && hi >= 29.9999 ? (hi >= 30 ? '30' : m[4]) : hi < 30 ? m[4] : lo <= 30 ? '30' : m[3];
    modes.push({ size: m[1] + 'x' + m[2], rate, area: m[1] * m[2], fps: +rate });
  }
  if (!modes.length) return null;
  // 16:9 up to 1920x1080 first (the screens are 16:9 and the stream is at most 1080p), then the biggest
  const good = m => { const [w, h] = m.size.split('x').map(Number); return Math.abs(w / h - 16 / 9) < 0.03 && w * h <= 1920 * 1080; };
  modes.sort((a, b) => good(b) - good(a) || b.area - a.area || Math.abs(a.fps - 30) - Math.abs(b.fps - 30));
  return { size: modes[0].size, rate: modes[0].rate };
}

const notFound = err => err && err.code === 'ENOENT' ? 'ffmpeg wasn’t found. Install it, or set its location under “This signage tool”.' : '';
function parseDshow(out, err) {
  const video = [], audio = [];
  let section = '';
  for (const line of out.split(/\r?\n/)) {
    if (/DirectShow video devices/i.test(line)) { section = 'video'; continue; }
    if (/DirectShow audio devices/i.test(line)) { section = 'audio'; continue; }
    if (/Alternative name/i.test(line)) continue;
    const m = line.match(/"([^"]+)"\s*(?:\((video|audio|none)\))?/);
    if (!m) continue;
    const kind = m[2] || section;
    if (kind === 'video') video.push({ value: m[1], label: m[1] }); else if (kind === 'audio') audio.push({ value: m[1], label: m[1] });
  }
  return { video, audio, error: notFound(err) };
}
function parseAvf(out, err) {
  const video = [], audio = [];
  let section = '';
  for (const line of out.split(/\r?\n/)) {
    if (/AVFoundation video devices/i.test(line)) { section = 'video'; continue; }
    if (/AVFoundation audio devices/i.test(line)) { section = 'audio'; continue; }
    const m = line.match(/\]\s*\[(\d+)\]\s*(.+)$/);
    if (!m || !section) continue;
    const name = m[2].trim();
    if (section === 'video' && /capture screen/i.test(name)) continue;
    (section === 'video' ? video : audio).push({ value: name, label: name });
  }
  return { video, audio, error: notFound(err) };
}

module.exports = { createLive, parseDshow, parseAvf, pickMode, explain, boxSplitter, isKeyFragment, codecsOf, URL_OK };
