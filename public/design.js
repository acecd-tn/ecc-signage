/*
 * Designed slides: a 1920x1080 canvas with a background and layers (text, countdown, clock, picture, video, live
 * video, calendar events, QR codes, shapes), drawn the same way by the player (signage.html) and the editor
 * (signage-admin.html), so what is designed is what the screens show. Plain older JavaScript, for TV browsers.
 *
 * SignageDesign.render(slide, opts) -> { el, tick(), mute(on), tiles(values), hasTiles, destroy() }
 *   opts: { editor, still (thumbnails: videos and web pages don't load), live(box, sound) -> { mute, destroy } (player only),
 *           remaining(at) -> { secs } | null (the player: its clock, set by the server's), data: { events },
 *           tiles: { layerId: { v, list, stale, err } } (data tiles' values, from the server; also later with api.tiles()) }
 * Web page layers are iframes in their own box: at the box's size and zoomed, or a page of pageW x pageH scaled to fit
 * (contain) or to fill (cover) the box, e.g. a full-size dashboard as a quarter-screen tile.
 * A countdown counts down to its own date and time (layer.at, "YYYY-MM-DDTHH:MM", this screen's local time).
 * SignageDesign.templates: starting points for new designed slides.
 */
(function () {
  'use strict';
  var W = 1920, H = 1080;
  var FONTS = { Inter: "'Inter', system-ui, sans-serif", Montserrat: "'Montserrat', system-ui, sans-serif", Oswald: "'Oswald', 'Arial Narrow', sans-serif",
    'Playfair Display': "'Playfair Display', Georgia, serif", System: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" };
  var KINDS = { text: 'Text', countdown: 'Countdown', clock: 'Clock', image: 'Picture', video: 'Video', live: 'Live video', events: 'Calendar events',
    qr: 'QR code', shape: 'Shape', web: 'Web page', tile: 'Data tile' };

  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function hm(t, ampm) { var d = new Date(t), h = d.getHours() % 12 || 12; return h + ':' + pad(d.getMinutes()) + (ampm ? ' ' + (d.getHours() >= 12 ? 'PM' : 'AM') : ''); }
  function dayName(t) {
    var d = new Date(t), today = new Date(); today.setHours(0, 0, 0, 0);
    var diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - today) / 86400e3);
    return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  }
  // 754 -> "12:34", 5400 -> "1:30:00", 2 days and more -> "2d 03:04:05"
  function fmt(secs) {
    secs = Math.max(0, Math.round(secs)); var d = Math.floor(secs / 86400), h = Math.floor(secs % 86400 / 3600), m = Math.floor(secs % 3600 / 60), x = secs % 60;
    return d ? d + 'd ' + pad(h) + ':' + pad(m) + ':' + pad(x) : h ? h + ':' + pad(m) + ':' + pad(x) : m + ':' + pad(x);
  }
  // "2026-12-31T23:59" (a datetime-local value) -> epoch ms in this screen's local time, or null. Parsed by hand: older
  // TV browsers read a date-time without a zone as UTC.
  function atMs(at) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(at || ''));
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : null;
  }
  function rgba(hex, alpha) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '')); if (!m) return 'transparent';
    var n = parseInt(m[1], 16); return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + (alpha == null ? 1 : alpha) + ')';
  }
  // A QR code as SVG (sharp at any size), with a 2-module quiet zone; text as UTF-8 (vendor/qrcode.js)
  function qrSvg(text, dark, light) {
    var Q = window.qrcode;
    if (!Q) return '<div class="dz-ph">QR</div>';
    Q.stringToBytes = function (s) { var u = unescape(encodeURIComponent(s)), b = []; for (var i = 0; i < u.length; i++) b.push(u.charCodeAt(i)); return b; };
    var q; try { q = Q(0, 'M'); q.addData(String(text || ' ')); q.make(); } catch (e) { return '<div class="dz-ph">QR<small>too much text</small></div>'; }
    var n = q.getModuleCount(), d = '', z = 2;
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (q.isDark(r, c)) d += 'M' + (c + z) + ',' + (r + z) + 'h1v1h-1z';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (n + 2 * z) + ' ' + (n + 2 * z) + '" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" shape-rendering="crispEdges">' +
      (light ? '<rect width="100%" height="100%" fill="' + light + '"/>' : '') + '<path d="' + d + '" fill="' + (dark || '#000000') + '"/></svg>';
  }
  function media(name) { return '/signage/media/' + encodeURIComponent(name || ''); }
  function el(tag, css, cls) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (cls) e.className = cls; return e; }

  // One-time styles (animations, list rows)
  function styles() {
    if (document.getElementById('dzStyles')) return;
    var s = document.createElement('style'); s.id = 'dzStyles';
    s.textContent = '.dz{position:relative;width:1920px;height:1080px;overflow:hidden;transform-origin:0 0;background:#000}' +
      '.dz *{box-sizing:border-box}.dz-bg,.dz-dim{position:absolute;inset:0}.dz-bg img,.dz-bg video,.dz-l img,.dz-l video{width:100%;height:100%;display:block}' +
      '.dz-l{position:absolute;display:flex;overflow:hidden;white-space:pre-line;overflow-wrap:anywhere}' +
      '.dz-l .dz-in{width:100%}.dz-rows{display:flex;flex-direction:column;gap:.45em;width:100%}' +
      '.dz-row{display:grid;grid-template-columns:auto 1fr;gap:.8em;align-items:baseline}.dz-row .t{opacity:.72;font-variant-numeric:tabular-nums;white-space:nowrap}' +
      '.dz-row small{display:block;font-size:.62em;opacity:.7;font-weight:500}.dz-day{font-size:.62em;letter-spacing:.12em;text-transform:uppercase;opacity:.65;font-weight:800;margin-top:.5em}' +
      '.dz-num{font-variant-numeric:tabular-nums}' +
      '@keyframes dzFade{from{opacity:0}}@keyframes dzRise{from{opacity:0;transform:translateY(60px)}}@keyframes dzZoom{from{opacity:0;transform:scale(.85)}}' +
      '@keyframes dzLeft{from{opacity:0;transform:translateX(-120px)}}@keyframes dzKen{from{transform:scale(1)}to{transform:scale(1.12)}}' +
      '.dz-live{position:relative;width:100%;height:100%;background:#000}.dz-live .lmsg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#9aa4b2;font-size:28px}' +
      '.dz-ph{width:100%;height:100%;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px;font:700 34px Inter,system-ui,sans-serif;' +
      'color:rgba(255,255,255,.85);background:repeating-linear-gradient(45deg,#1c2430,#1c2430 24px,#222c3a 24px,#222c3a 48px);border:3px dashed rgba(255,255,255,.35)}' +
      '.dz-ph small{font-size:22px;font-weight:600;opacity:.7;max-width:90%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.dz-web{position:relative;width:100%;height:100%;overflow:hidden;border-radius:inherit;background:#000;contain:strict}' +
      '.dz-web iframe{position:absolute;left:0;top:0;border:0;transform-origin:0 0;background:#fff;display:block}' +
      '.dz-tile{display:flex;flex-direction:column;justify-content:center;width:100%;height:100%;min-width:0;gap:.08em}.dz-tile.has-list{justify-content:flex-start}' +
      '.dz-tile .lb{flex-shrink:0;font-size:.2em;font-weight:700;letter-spacing:.05em;text-transform:uppercase;line-height:1.2;white-space:normal;display:flex;gap:.6em;align-items:flex-start;justify-content:space-between}' +
      '.dz-tile .lb>span:first-child{opacity:.8;overflow:hidden;max-height:2.4em}' +
      '.dz-tile .v{flex-shrink:0;font-variant-numeric:tabular-nums;line-height:1;white-space:nowrap}.dz-tile .v small{font-size:.36em;font-weight:600;opacity:.75;margin-left:.15em}' +
      '.dz-tile.warn .v{color:#fbbf24}.dz-tile.alarm .v{color:#f87171}.dz-tile.stale .v{opacity:.4}' +
      '.dz-tile .st{flex-shrink:0;font-size:.85em;letter-spacing:.08em;padding:.1em .45em;border-radius:.3em;background:#6b7280;color:#fff;font-weight:800;white-space:nowrap}' +
      '.dz-tile.warn .st.lvl{background:#b45309}.dz-tile.alarm .st.lvl{background:#b91c1c}' +
      '.dz-tile .ls{flex:1 1 auto;font-size:.2em;font-weight:500;line-height:1.25;display:flex;flex-direction:column;gap:.3em;margin-top:.4em;min-height:0;overflow:hidden}' +
      '.dz-tile .ls div{flex-shrink:0;display:flex;gap:.8em;white-space:nowrap;overflow:hidden;border-top:1px solid rgba(255,255,255,.14);padding-top:.3em}' +
      '.dz-tile .ls span{overflow:hidden;text-overflow:ellipsis}.dz-tile .ls span:first-child{opacity:.75;font-variant-numeric:tabular-nums}';
    document.head.appendChild(s);
  }

  // ---- what a layer shows
  function clockText(f, now) {
    var d = new Date(now);
    if (f === 'date') return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    if (f === 'time') return hm(now, false);
    if (f === 'datetime') return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) + '\n' + hm(now, true);
    return hm(now, true);
  }
  function countdownText(l, opts) {
    var t = atMs(l.at), r = opts.remaining ? opts.remaining(l.at) : t == null ? null : { secs: (t - Date.now()) / 1000 };
    if (!r) return opts.editor ? fmt(754) : '';   // no date and time set yet: a sample in the editor, nothing on screens
    if (r.secs <= 0) return l.after || 'Now';
    return fmt(r.secs);
  }
  function listHtml(l, opts) {
    var d = opts.data || {}, n = Math.max(1, Math.min(12, l.count || 4)), esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
    var html = '<div class="dz-rows">';
    var evs = (d.events || []).filter(function (e) { return e.end >= Date.now(); }).slice(0, n), last = '';
    if (!evs.length && opts.editor) evs = [{ title: 'CPR refresher', start: Date.now() + 86400e3, location: 'Training room' }, { title: 'Staff meeting', start: Date.now() + 3 * 86400e3 }].slice(0, n);
    evs.forEach(function (e) {
      var dn = dayName(e.start);
      if (l.groupDays !== false && dn !== last) { html += '<div class="dz-day">' + esc(dn) + '</div>'; last = dn; }
      html += '<div class="dz-row"><span class="t">' + (e.allDay ? 'All day' : (l.groupDays === false ? esc(dn) + ' ' : '') + hm(e.start, true)) + '</span><span>' + esc(e.title) +
        (e.location ? '<small>' + esc(e.location) + '</small>' : '') + '</span></div>';
    });
    if (!evs.length) html += '<div>Nothing on the calendar</div>';
    return html + '</div>';
  }

  // ---- data tiles: format a value, and its level (thresholds: warn = amber, alarm = red; low: lower is worse)
  function tileText(l, v) {
    if (v == null || v === '') return '—';
    var n = typeof v === 'number' ? v : Number(v), dec = l.decimals || 0;
    if (l.fmt === 'text' || !isFinite(n) || (typeof v === 'string' && !/^\s*-?[\d.]+\s*$/.test(v))) return String(v);
    if (l.fmt === 'duration') {
      if (Math.abs(n) < 60) return n.toFixed(dec) + ' s';
      return fmt(n);
    }
    if (l.fmt === 'percent') return n.toFixed(dec) + '%';
    if (l.fmt === 'fraction') return (n * 100).toFixed(dec) + '%';
    return n.toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  function tileLevel(l, v) {
    var n = typeof v === 'number' ? v : Number(v);
    if (v == null || v === '' || !isFinite(n)) return '';
    if (l.fmt === 'fraction') n = n * 100;
    var past = function (t) { return t != null && t !== '' && (l.low ? n <= t : n >= t); };
    return past(l.alarm) ? 'alarm' : past(l.warn) ? 'warn' : '';
  }
  function tileHtml(l, d, editor) {
    var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
    if (!d && editor) d = { v: l.fmt === 'percent' || l.fmt === 'fraction' ? (l.fmt === 'fraction' ? 0.942 : 94.2) : l.fmt === 'duration' ? 7 : 12, sample: true };
    d = d || {};
    var lvl = tileLevel(l, d.v), badge = d.stale && !d.sample ? '<span class="st">' + (d.err && d.at == null ? 'NO DATA' : 'STALE') + '</span>' : lvl === 'alarm' ? '<span class="st lvl">ALERT</span>' : '';
    var rows = d.list || (editor && l.listPath ? [['10:42', 'Sample call', 'Main St'], ['10:37', 'Sample call', 'Oak Ave']] : null);
    var h = '<div class="dz-tile ' + lvl + (d.stale && !d.sample ? ' stale' : '') + (rows ? ' has-list' : '') + '">' + (l.label || badge ? '<div class="lb"><span>' + esc(l.label) + '</span>' + badge + '</div>' : '') +
      '<div class="v">' + esc(tileText(l, d.v)) + (l.unit ? '<small>' + esc(l.unit) + '</small>' : '') + '</div>';
    if (rows && rows.length) h += '<div class="ls">' + rows.slice(0, Math.max(1, Math.min(12, l.count || 5))).map(function (r) { return '<div>' + r.map(function (c) { return '<span>' + esc(c) + '</span>'; }).join('') + '</div>'; }).join('') + '</div>';
    else if (d.list && !d.list.length) h += '<div class="ls"><div><span>None</span></div></div>';
    return h + '</div>';
  }
  // ---- web pages: the iframe's size and scale inside a w x h box
  function webBox(l, w, h) {
    if (l.fit === 'contain' || l.fit === 'cover') {
      var pw = l.pageW || 1920, ph = l.pageH || 1080, s = l.fit === 'contain' ? Math.min(w / pw, h / ph) : Math.max(w / pw, h / ph);
      return { w: pw, h: ph, s: s, x: (w - pw * s) / 2, y: (h - ph * s) / 2 };
    }
    var z = (l.zoom || 100) / 100;
    return { w: w / z, h: h / z, s: z, x: 0, y: 0 };
  }
  function hostOf(u) { var m = /^https?:\/\/([^\/?#]+)/i.exec(String(u || '')); return m ? m[1] : ''; }

  function render(slide, opts) {
    styles(); opts = opts || {};
    var root = el('div', '', 'dz'), lives = [], ticks = [], fits = [], timers = [], tiles = [], bg = slide.bg || {};
    // ---- background
    var b = el('div', '', 'dz-bg');
    if (bg.kind === 'gradient') b.style.background = 'linear-gradient(' + (bg.angle == null ? 135 : bg.angle) + 'deg,' + (bg.color || '#14213d') + ',' + (bg.color2 || '#0b0d10') + ')';
    else b.style.background = bg.color || '#0b0d10';
    if ((bg.kind === 'image' || bg.kind === 'video') && bg.media) {
      var m = el(bg.kind === 'image' ? 'img' : 'video', 'object-fit:' + (bg.fit === 'contain' ? 'contain' : 'cover'));
      if (bg.kind === 'video') { m.muted = true; m.loop = true; m.autoplay = !opts.still; m.preload = opts.still ? 'metadata' : 'auto'; m.setAttribute('playsinline', ''); m.setAttribute('muted', ''); }
      m.src = media(bg.media) + (bg.kind === 'video' && opts.still ? '#t=1' : '');
      if (bg.kind === 'image' && bg.motion === 'zoom') m.style.animation = 'dzKen ' + (slide.seconds || 12) * 1.4 + 's ease-out forwards';
      b.appendChild(m);
    } else if (bg.kind === 'live') {
      var lw = el('div', '', 'dz-live'); b.appendChild(lw);
      if (opts.editor) lw.innerHTML = '<div class="dz-ph">● LIVE VIDEO<small>(the live feed shows here on the screens)</small></div>';
      else if (opts.live) lives.push(opts.live(lw, !!bg.sound));
    }
    root.appendChild(b);
    if (bg.dim) root.appendChild(el('div', 'background:rgba(0,0,0,' + Math.min(0.9, bg.dim / 100) + ')', 'dz-dim'));
    if (bg.tint && bg.tintOpacity) root.appendChild(el('div', 'background:' + rgba(bg.tint, bg.tintOpacity / 100), 'dz-dim'));

    // ---- layers, bottom to top
    var layers = slide.layers || [], out = [];
    for (var i = 0; i < layers.length; i++) {
      var l = layers[i]; if (l.hidden && !opts.editor) continue;
      var st = l.style || {}, e = el('div', '', 'dz-l');
      e.setAttribute('data-layer', l.id || i);
      e.style.left = (l.x || 0) + 'px'; e.style.top = (l.y || 0) + 'px'; e.style.width = (l.w || 400) + 'px'; e.style.height = (l.h || 200) + 'px';
      e.style.zIndex = 10 + i;
      e.style.fontFamily = FONTS[st.font] || FONTS.Inter;
      e.style.fontSize = (st.size || 64) + 'px'; e.style.fontWeight = st.weight || 700; e.style.color = st.color || '#ffffff';
      e.style.lineHeight = (st.lineHeight || 115) / 100; e.style.letterSpacing = (st.spacing || 0) / 100 + 'em';
      if (st.upper) e.style.textTransform = 'uppercase';
      e.style.textAlign = st.align || 'left';
      e.style.justifyContent = st.align === 'center' ? 'center' : st.align === 'right' ? 'flex-end' : 'flex-start';
      e.style.alignItems = st.valign === 'top' ? 'flex-start' : st.valign === 'bottom' ? 'flex-end' : 'center';
      if (st.bg) e.style.background = rgba(st.bg, st.bgOpacity == null ? 1 : st.bgOpacity / 100);
      if (st.bg2 && st.bg) e.style.background = 'linear-gradient(' + (st.angle == null ? 90 : st.angle) + 'deg,' + rgba(st.bg, st.bgOpacity == null ? 1 : st.bgOpacity / 100) + ',' + rgba(st.bg2, st.bgOpacity == null ? 1 : st.bgOpacity / 100) + ')';
      if (st.radius) e.style.borderRadius = st.radius + 'px';
      e.style.padding = (st.padding || 0) + 'px';
      if (st.border) e.style.border = st.border + 'px solid ' + (st.borderColor || '#ffffff');
      if (st.shadow) e.style.textShadow = '0 4px 24px rgba(0,0,0,.55), 0 2px 4px rgba(0,0,0,.5)';
      if (st.boxShadow) e.style.boxShadow = '0 20px 60px rgba(0,0,0,.45)';
      if (st.opacity != null && st.opacity < 100) e.style.opacity = st.opacity / 100;
      if (st.blur) { e.style.backdropFilter = 'blur(' + st.blur + 'px)'; e.style.webkitBackdropFilter = 'blur(' + st.blur + 'px)'; }
      if (!opts.editor && l.anim && l.anim !== 'none') {
        var A = { fade: 'dzFade', rise: 'dzRise', zoom: 'dzZoom', left: 'dzLeft' }[l.anim];
        if (A) e.style.animation = A + ' .9s cubic-bezier(.2,.7,.2,1) ' + (l.delay || 0) / 1000 + 's both';
      }
      var inner = el('div', '', 'dz-in');
      if (l.kind === 'text') inner.textContent = l.text || '';
      else if (l.kind === 'countdown' || l.kind === 'clock') {
        // changing text on one line, made smaller when it doesn't fit (e.g. the words shown at zero)
        inner.className = 'dz-in dz-num'; if (l.kind === 'countdown' || l.format !== 'datetime') e.style.whiteSpace = 'nowrap';
        (function (l, inner, fit) { var f = function () { var t = l.kind === 'countdown' ? countdownText(l, opts) : clockText(l.format, Date.now()); if (inner.textContent !== t) { inner.textContent = t; if (fit.e.isConnected) shrink(fit); } }; f(); ticks.push(f); fits.push(fit); })(l, inner, { e: e, size: st.size || 64 });
      }
      else if (l.kind === 'events') inner.innerHTML = listHtml(l, opts);
      else if (l.kind === 'image' || l.kind === 'video') {
        if (l.media) {
          var mm = el(l.kind === 'image' ? 'img' : 'video', 'object-fit:' + (l.fit === 'contain' ? 'contain' : 'cover') + ';border-radius:inherit');
          if (l.kind === 'video') { mm.muted = true; mm.loop = true; mm.autoplay = !opts.still; mm.preload = opts.still ? 'metadata' : 'auto'; mm.setAttribute('playsinline', ''); mm.setAttribute('muted', ''); }
          mm.src = media(l.media) + (l.kind === 'video' && opts.still ? '#t=1' : ''); inner.style.height = '100%'; inner.appendChild(mm);
        } else if (opts.editor) inner.innerHTML = '<div class="dz-ph">' + KINDS[l.kind] + '<small>choose one in the panel</small></div>', inner.style.height = '100%';
      } else if (l.kind === 'qr') {
        inner.style.height = '100%'; inner.innerHTML = qrSvg(l.text, l.dark, l.light == null ? '#ffffff' : l.light);
      } else if (l.kind === 'live') {
        inner.style.height = '100%'; var lv = el('div', 'border-radius:inherit;overflow:hidden', 'dz-live'); inner.appendChild(lv);
        if (opts.editor) lv.innerHTML = '<div class="dz-ph">● LIVE<small>live video</small></div>';
        else if (opts.live) lives.push(opts.live(lv, !!l.sound));
      }
      else if (l.kind === 'web') {
        inner.style.height = '100%'; var wb = el('div', '', 'dz-web'); inner.appendChild(wb);
        if (!l.url || opts.editor || opts.still) {
          // the designer and thumbnails show where the page goes (it loads on the screens)
          wb.innerHTML = '<div class="dz-ph">Web page<small>' + (l.url ? hostOf(l.url) : 'enter its address in the panel') + '</small>' +
            (l.url ? '<small>' + (l.fit === 'zoom' || !l.fit ? 'zoom ' + (l.zoom || 100) + '%' : (l.pageW || 1920) + '×' + (l.pageH || 1080) + (l.fit === 'cover' ? ', filling the box' : ', scaled to fit')) + (l.reload ? ' · reloads every ' + l.reload + ' min' : '') + '</small>' : '') + '</div>';
        } else {
          var b2 = (st.border || 0) * 2, g = webBox(l, Math.max(1, (l.w || 400) - b2), Math.max(1, (l.h || 200) - b2));
          var fr = document.createElement('iframe');
          // the same as a web page slide, plus a sandbox: the page can't navigate the screen away or open windows
          fr.setAttribute('allow', 'autoplay; fullscreen'); fr.setAttribute('referrerpolicy', 'no-referrer');
          fr.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
          fr.setAttribute('title', l.name || hostOf(l.url) || 'Web page'); fr.setAttribute('scrolling', 'no'); fr.tabIndex = -1;
          fr.style.width = Math.round(g.w) + 'px'; fr.style.height = Math.round(g.h) + 'px';
          fr.style.transform = 'translate(' + g.x + 'px,' + g.y + 'px) scale(' + g.s + ')';
          fr.src = l.url; wb.appendChild(fr);
          if (l.reload) (function (fr, u) { timers.push(setInterval(function () { fr.src = 'about:blank'; setTimeout(function () { fr.src = u; }, 50); }, l.reload * 60e3)); })(fr, l.url);
        }
      } else if (l.kind === 'tile') {
        inner.style.height = '100%'; inner.innerHTML = tileHtml(l, (opts.tiles || {})[l.id], opts.editor);
        var tf = { e: e, size: st.size || 64 }; tiles.push({ layer: l, inner: inner, fit: tf }); fits.push(tf);   // (a long value gets smaller)
      }
      if (l.kind === 'image' || l.kind === 'video' || l.kind === 'live' || l.kind === 'web') e.style.padding = '0';
      if (l.hidden && opts.editor) e.style.opacity = 0.25;
      e.appendChild(inner); root.appendChild(e); out.push({ layer: l, el: e });
      // text that doesn't fit its box gets smaller (never bigger than set)
      if (l.kind === 'text' && l.fit !== false) fits.push({ e: e, size: st.size || 64 });
    }
    var api = {
      el: root, layers: out,
      tick: function () { for (var k = 0; k < ticks.length; k++) ticks[k](); },
      fit: function () { for (var k = 0; k < fits.length; k++) shrink(fits[k]); },   // (once it's in the page)
      mute: function (on) { for (var k = 0; k < lives.length; k++) if (lives[k]) lives[k].mute(on); },
      hasLive: lives.length > 0 || bg.kind === 'live' || layers.some(function (x) { return x.kind === 'live' && !x.hidden; }),
      hasTiles: tiles.length > 0,
      // new values for the data tiles: { layerId: { v, list, stale, err, at } }
      tiles: function (vals) { for (var k = 0; k < tiles.length; k++) { var h2 = tileHtml(tiles[k].layer, (vals || {})[tiles[k].layer.id], opts.editor); if (tiles[k].inner.innerHTML !== h2) { tiles[k].inner.innerHTML = h2; if (tiles[k].fit.e.isConnected) shrink(tiles[k].fit); } } },
      destroy: function () {
        for (var k = 0; k < lives.length; k++) if (lives[k]) lives[k].destroy();
        for (k = 0; k < timers.length; k++) clearInterval(timers[k]);
        // stop the pages (and anything they play) right away
        var frs = root.querySelectorAll('iframe'); for (k = 0; k < frs.length; k++) frs[k].src = 'about:blank';
        lives = []; ticks = []; timers = [];
      }
    };
    return api;
  }
  function shrink(f) {
    var e = f.e, size = f.size, guard = 0;
    e.style.fontSize = size + 'px';
    var inner = e.firstChild, over = function () { return e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1 || (inner && inner.scrollWidth > inner.clientWidth + 1); };
    while (over() && size > 12 && guard++ < 60) { size = Math.floor(size * 0.94); e.style.fontSize = size + 'px'; }
  }
  // Place the 1920x1080 canvas in a box (letterboxed) and keep it there when the box changes size
  function fitInto(api, box) {
    function place() {
      var bw = box.clientWidth, bh = box.clientHeight; if (!bw || !bh) return;
      var s = Math.min(bw / W, bh / H);
      api.el.style.transform = 'translate(' + (bw - W * s) / 2 + 'px,' + (bh - H * s) / 2 + 'px) scale(' + s + ')';
      api.scale = s;
    }
    box.appendChild(api.el); place(); api.fit();
    // follow the box (e.g. the bottom bar or an alert strip appears or goes away), not just the window
    var ro = window.ResizeObserver ? new ResizeObserver(place) : null;
    if (ro) ro.observe(box); else window.addEventListener('resize', place);
    var old = api.destroy; api.destroy = function () { if (ro) ro.disconnect(); else window.removeEventListener('resize', place); old(); };
    api.place = place;
    return api;
  }

  // ---- templates: starting points (pictures and texts are placeholders to replace)
  var T = function (o) { return o; };
  function L(kind, x, y, w, h, style, more) { var l = { id: 'l' + Math.random().toString(36).slice(2, 8), kind: kind, x: x, y: y, w: w, h: h, style: style || {} }; for (var k in more) l[k] = more[k]; return l; }
  var templates = [
    { id: 'countdown-photo', name: 'Countdown over a picture', make: function () { return T({ bg: { kind: 'image', color: '#0b0d10', dim: 45, motion: 'zoom' }, layers: [
      L('text', 160, 300, 1600, 120, { font: 'Montserrat', size: 64, weight: 600, align: 'center', upper: true, spacing: 18, shadow: true }, { text: 'Telecommunicators Week in', anim: 'fade' }),
      L('countdown', 360, 420, 1200, 320, { font: 'Montserrat', size: 300, weight: 800, align: 'center', shadow: true }, { at: '', after: 'It’s here!', anim: 'zoom', delay: 200 }),
      L('text', 160, 790, 1600, 90, { font: 'Inter', size: 44, weight: 500, align: 'center', opacity: 85, shadow: true }, { text: 'Thank you for answering the call', anim: 'fade', delay: 500 })] }); } },
    { id: 'countdown-video', name: 'Countdown over a video', make: function () { return T({ bg: { kind: 'video', color: '#0b0d10', dim: 35 }, layers: [
      L('shape', 0, 760, 1920, 320, { bg: '#000000', bgOpacity: 55 }),
      L('text', 120, 800, 900, 80, { font: 'Oswald', size: 56, weight: 500, upper: true, spacing: 10, color: '#cbd5e1' }, { text: 'System upgrade in', anim: 'left' }),
      L('countdown', 120, 860, 900, 180, { font: 'Oswald', size: 170, weight: 700 }, { at: '', after: 'Underway', anim: 'left', delay: 150 }),
      L('clock', 1300, 860, 500, 180, { font: 'Oswald', size: 90, weight: 500, align: 'right', color: '#cbd5e1' }, { format: 'ampm' })] }); } },
    { id: 'welcome-live', name: 'Welcome + live video', make: function () { return T({ bg: { kind: 'gradient', color: '#14213d', color2: '#0b0d10', angle: 135 }, layers: [
      L('text', 120, 140, 760, 260, { font: 'Playfair Display', size: 110, weight: 700, valign: 'top' }, { text: 'Welcome to the ECC', anim: 'rise' }),
      L('text', 120, 420, 720, 300, { font: 'Inter', size: 42, weight: 400, valign: 'top', color: '#cbd5e1', lineHeight: 140 }, { text: 'Visitors, please sign in at the front desk.\nThe dispatch floor is a quiet area.', anim: 'rise', delay: 200 }),
      L('live', 940, 190, 860, 484, { radius: 24, boxShadow: true }, { anim: 'zoom', delay: 300 }),
      L('text', 940, 700, 860, 60, { font: 'Inter', size: 30, weight: 700, color: '#ff5a5a', upper: true, spacing: 12 }, { text: '● Live' })] }); } },
    { id: 'announce-photo', name: 'Announcement with a picture', make: function () { return T({ bg: { kind: 'color', color: '#f4efe6' }, layers: [
      L('image', 0, 0, 900, 1080, {}, {}),
      L('text', 1000, 220, 800, 120, { font: 'Montserrat', size: 36, weight: 800, color: '#b4532a', upper: true, spacing: 16, valign: 'bottom' }, { text: 'This week', anim: 'left' }),
      L('text', 1000, 350, 820, 320, { font: 'Playfair Display', size: 104, weight: 700, color: '#1f2937', valign: 'top', lineHeight: 105 }, { text: 'CPR refresher training', anim: 'left', delay: 150 }),
      L('text', 1000, 680, 780, 220, { font: 'Inter', size: 40, weight: 400, color: '#374151', valign: 'top', lineHeight: 140 }, { text: 'Sign up with your shift supervisor.', anim: 'left', delay: 300 })] }); } },
    { id: 'events', name: 'Coming up (calendar)', make: function () { return T({ bg: { kind: 'image', color: '#0b0d10', dim: 70 }, layers: [
      L('text', 140, 110, 1640, 140, { font: 'Oswald', size: 96, weight: 600, upper: true, spacing: 6 }, { text: 'Coming up', anim: 'rise' }),
      L('shape', 140, 270, 160, 10, { bg: '#4ea1ff', radius: 5 }),
      L('events', 140, 320, 1640, 680, { font: 'Inter', size: 52, weight: 700, valign: 'top' }, { count: 6, anim: 'fade', delay: 200 })] }); } },
    { id: 'lower-third', name: 'Live video with a lower third', make: function () { return T({ bg: { kind: 'live', color: '#000000' }, layers: [
      L('shape', 80, 860, 1100, 150, { bg: '#0b0d10', bgOpacity: 78, radius: 18, blur: 12 }),
      L('shape', 80, 860, 14, 150, { bg: '#4ea1ff', radius: 7 }),
      L('text', 130, 870, 1040, 70, { font: 'Montserrat', size: 46, weight: 800 }, { text: 'Briefing', anim: 'left' }),
      L('text', 130, 935, 1040, 60, { font: 'Inter', size: 32, weight: 500, color: '#cbd5e1' }, { text: 'Live from the Emergency Operations Center', anim: 'left', delay: 150 })] }); } },
    { id: 'quote', name: 'Big statement', make: function () { return T({ bg: { kind: 'gradient', color: '#3b1d60', color2: '#0f172a', angle: 160 }, layers: [
      L('text', 200, 240, 1520, 460, { font: 'Playfair Display', size: 120, weight: 600, align: 'center', lineHeight: 110 }, { text: '“The first of the first responders.”', anim: 'fade' }),
      L('text', 200, 740, 1520, 80, { font: 'Inter', size: 40, weight: 600, align: 'center', color: '#c4b5fd', upper: true, spacing: 20 }, { text: 'Public safety telecommunicators', anim: 'fade', delay: 400 })] }); } },
    { id: 'clock-calendar', name: 'Clock and calendar', make: function () { return T({ bg: { kind: 'gradient', color: '#0f2027', color2: '#203a43', angle: 120 }, layers: [
      L('clock', 160, 200, 1600, 300, { font: 'Inter', size: 260, weight: 800, align: 'center' }, { format: 'time' }),
      L('clock', 160, 500, 1600, 90, { font: 'Inter', size: 54, weight: 500, align: 'center', color: '#a5b4c3' }, { format: 'date' }),
      L('events', 460, 640, 1000, 340, { font: 'Inter', size: 40, weight: 700, valign: 'top', bg: '#000000', bgOpacity: 30, radius: 24, padding: 36 }, { count: 3, groupDays: false, anim: 'rise' })] }); } },
    { id: 'qr', name: 'Scan me (QR code)', make: function () { return T({ bg: { kind: 'gradient', color: '#0f766e', color2: '#0b1220', angle: 135 }, layers: [
      L('text', 140, 230, 980, 140, { font: 'Montserrat', size: 40, weight: 800, upper: true, spacing: 16, color: '#99f6e4', valign: 'bottom' }, { text: 'Stay informed', anim: 'left' }),
      L('text', 140, 380, 980, 320, { font: 'Montserrat', size: 104, weight: 800, valign: 'top', lineHeight: 105 }, { text: 'Scan to sign up\nfor emergency\nnotifications', anim: 'left', delay: 150 }),
      L('text', 140, 760, 980, 90, { font: 'Inter', size: 36, weight: 500, color: '#cbd5e1' }, { text: 'Point your phone’s camera at the code', anim: 'left', delay: 300 }),
      L('qr', 1240, 250, 540, 540, { bg: '#ffffff', radius: 36, padding: 36, boxShadow: true }, { text: 'https://example.org/alerts', dark: '#0b1220', light: '', anim: 'zoom', delay: 200 })] }); } },
    // Situation-awareness views (office screens): web pages side by side, with an optional clock and status strip
    { id: 'quad', name: 'Quad view (four pages)', strip: true, make: function (o) { var g = grid(o); return T({ bg: { kind: 'color', color: '#05070a' }, layers: [
      web(g[0], 'Top left page'), web(g[1], 'Top right page'), web(g[2], 'Bottom left page'), web(g[3], 'Bottom right page')].concat(strip(o)) }); } },
    { id: 'one-plus-three', name: 'One large + three small', strip: true, make: function (o) {
      var top = o && o.strip ? STRIP : 0, h = H - top, sh = Math.floor(h / 3);
      return T({ bg: { kind: 'color', color: '#05070a' }, layers: [
        web({ x: 0, y: top, w: 1280, h: h }, 'Large page', { fit: 'zoom', zoom: 67 }),
        web({ x: 1280, y: top, w: 640, h: sh }, 'Small page 1'), web({ x: 1280, y: top + sh, w: 640, h: sh }, 'Small page 2'),
        web({ x: 1280, y: top + 2 * sh, w: 640, h: h - 2 * sh }, 'Small page 3')].concat(strip(o)) }); } },
    { id: 'three-plus-live', name: 'Three pages + live video', strip: true, make: function (o) { var g = grid(o); return T({ bg: { kind: 'color', color: '#05070a' }, layers: [
      web(g[0], 'Top left page'), web(g[1], 'Top right page'), web(g[2], 'Bottom left page'),
      L('live', g[3].x, g[3].y, g[3].w, g[3].h, {}, { name: 'Live video' })].concat(strip(o)) }); } },
    { id: 'status-numbers', name: 'Status numbers (data tiles)', strip: true, make: function (o) {
      var top = o && o.strip ? STRIP : 0, pad = 24, tw = (W - pad * 5) / 4, th = 300, y2 = top + pad * 2 + th;
      var tile = function (i, label, fmt2, more) { var m = { name: label, label: label, fmt: fmt2, path: '', source: '' }; for (var k in more) m[k] = more[k];
        return L('tile', Math.round(pad + i * (tw + pad)), top + pad, Math.round(tw), th, { font: 'Inter', size: 130, weight: 800, bg: '#111827', radius: 20, padding: 32 }, m); };
      return T({ bg: { kind: 'color', color: '#05070a' }, layers: [
        tile(0, 'Active calls', 'number', { warn: 10, alarm: 20 }), tile(1, 'Calls today', 'number'),
        tile(2, '911 answered ≤ 15 s', 'percent', { decimals: 1, warn: 95, alarm: 90, low: true }), tile(3, 'Average answer time', 'duration', { decimals: 1, warn: 10, alarm: 15 }),
        web({ x: pad, y: y2, w: (W - pad * 3) / 2, h: H - y2 - pad }, 'Left page', { style: { radius: 16 } }),
        web({ x: pad * 2 + (W - pad * 3) / 2, y: y2, w: (W - pad * 3) / 2, h: H - y2 - pad }, 'Right page', { style: { radius: 16 } })].concat(strip(o)) }); } },
    { id: 'blank', name: 'Blank', make: function () { return T({ bg: { kind: 'color', color: '#0b0d10' }, layers: [] }); } }
  ];
  // the situation-awareness templates' parts
  var STRIP = 64;
  function grid(o) { var top = o && o.strip ? STRIP : 0, h1 = Math.floor((H - top) / 2); return [{ x: 0, y: top, w: 960, h: h1 }, { x: 960, y: top, w: 960, h: h1 }, { x: 0, y: top + h1, w: 960, h: H - top - h1 }, { x: 960, y: top + h1, w: 960, h: H - top - h1 }]; }
  function web(r, name, more) {
    // a 1920-wide page with the box's shape: it fills the box, no bars (the page lays itself out for that size)
    var m = { name: name, url: '', fit: 'contain', pageW: 1920, pageH: Math.round(1920 * r.h / r.w), zoom: 100, reload: 0 }, st = (more && more.style) || {};
    for (var k in more) if (k !== 'style') m[k] = more[k];
    return L('web', Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h), st, m);
  }
  // A strip across the top: the center's name, the date and the time (drawn last, above the pages)
  function strip(o) {
    if (!o || !o.strip) return [];
    return [L('shape', 0, 0, W, STRIP, { bg: '#0f172a' }, { name: 'Status strip' }),
      L('shape', 0, STRIP - 4, W, 4, { bg: '#1d4ed8' }, { name: 'Status strip line' }),
      L('text', 28, 0, 720, STRIP - 4, { font: 'Inter', size: 30, weight: 800, upper: true, spacing: 8 }, { name: 'Center name', text: 'Emergency Communications Center' }),
      L('clock', 760, 0, 700, STRIP - 4, { font: 'Inter', size: 28, weight: 600, align: 'center', color: '#cbd5e1' }, { name: 'Date', format: 'date' }),
      L('clock', 1520, 0, 372, STRIP - 4, { font: 'Inter', size: 34, weight: 800, align: 'right' }, { name: 'Time', format: 'ampm' })];
  }

  window.SignageDesign = { W: W, H: H, FONTS: FONTS, KINDS: KINDS, render: render, fitInto: fitInto, templates: templates, newLayer: L, fmt: fmt, atMs: atMs };
})();
