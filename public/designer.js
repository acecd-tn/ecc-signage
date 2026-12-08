/*
 * The designer for designed slides (content area). Draws with design.js, exactly as the screens do, and adds:
 * selecting, moving and resizing layers on the canvas (with snapping to the edges, the center and other layers),
 * a properties panel, a layer list (order, show/hide, duplicate, delete), the background, undo/redo, and a template
 * picker. window.Designer = { open(design, opts), pickTemplate(onPick), thumb(box, design) }
 */
(function () {
  'use strict';
  var W = 1920, H = 1080, SNAP = 12;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var clone = function (o) { return JSON.parse(JSON.stringify(o)); };
  var SD = function () { return window.SignageDesign; };

  function css() {
    if ($('#dzeStyles')) return;
    var s = document.createElement('style'); s.id = 'dzeStyles';
    s.textContent = [
      '.dze{position:fixed;inset:0;z-index:50;background:#0b0e12;display:flex;flex-direction:column;color:var(--text,#eef0f3)}',
      '.dze-top{display:flex;align-items:center;gap:.4rem;padding:.55rem .8rem;border-bottom:1px solid var(--line,#2a313c);flex-wrap:wrap}',
      '.dze-top h2{font-size:1rem;margin:0 .6rem 0 0}.dze-top .sp{flex:1}.dze-top button{padding:.32rem .6rem;font-size:.9em}',
      '.dze-main{flex:1;min-height:0;display:grid;grid-template-columns:1fr 340px}',
      '.dze-canvas{position:relative;min-width:0;min-height:0;padding:18px;display:flex}',
      '.dze-stage{position:relative;flex:1;min-width:0;min-height:0;overflow:hidden;border-radius:6px}',
      '.dze-over{position:absolute;left:0;top:0;width:1920px;height:1080px;transform-origin:0 0;touch-action:none;cursor:default}',
      '.dze-box{position:absolute;outline:2px solid rgba(78,161,255,0);pointer-events:none}',
      '.dze-box.hov{outline-color:rgba(78,161,255,.45)}.dze-box.sel{outline:var(--ow,4px) solid #4ea1ff;cursor:move;pointer-events:auto}',
      '.dze-h{position:absolute;background:#fff;border:var(--hb,2px) solid #4ea1ff;border-radius:2px;pointer-events:auto}',
      '.dze-guide{position:absolute;background:#ff3fa4;pointer-events:none}',
      '.dze-side{border-left:1px solid var(--line,#2a313c);overflow:auto;padding:.7rem .8rem 2rem;background:var(--panel,#151a21)}',
      '.dze-side h3{font-size:.78rem;text-transform:uppercase;letter-spacing:.08em;color:var(--muted,#95a0ae);margin:1rem 0 .4rem}',
      '.dze-side h3:first-child{margin-top:.2rem}',
      '.dze-g{display:grid;grid-template-columns:1fr 1fr;gap:.45rem .6rem}.dze-g .w{grid-column:1/-1}',
      '.dze-f{display:flex;flex-direction:column;gap:.2rem;font-size:.82rem;color:var(--muted,#95a0ae);min-width:0}',
      '.dze-f input,.dze-f select,.dze-f textarea{font-size:.9rem;padding:.3rem .45rem}.dze-f textarea{min-height:4.5rem}',
      '.dze-f input[type=color]{height:2rem;padding:.1rem}.dze-chk{flex-direction:row;align-items:center;gap:.4rem;color:var(--text,#eef0f3)}.dze-chk input{width:auto}',
      '.dze-seg{display:flex}.dze-seg button{flex:1;border-radius:0;padding:.28rem .3rem;font-size:.85rem}.dze-seg button:first-child{border-radius:8px 0 0 8px}',
      '.dze-seg button:last-child{border-radius:0 8px 8px 0}.dze-seg button.on{background:var(--accent,#4ea1ff);color:var(--accent-ink,#00142b);border-color:var(--accent,#4ea1ff)}',
      '.dze-layers{display:flex;flex-direction:column;gap:.25rem}.dze-lr{display:flex;align-items:center;gap:.3rem;padding:.25rem .35rem;border:1px solid var(--line,#2a313c);border-radius:8px;cursor:pointer;font-size:.86rem}',
      '.dze-lr.on{border-color:var(--accent,#4ea1ff);background:rgba(78,161,255,.12)}.dze-lr .n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dze-lr .k{font-size:.72rem;color:var(--muted,#95a0ae);text-transform:uppercase;letter-spacing:.05em;min-width:4.6rem}.dze-lr button{padding:.05rem .35rem;font-size:.8rem;background:transparent;border-color:transparent}',
      '.dze-lr.off .n{opacity:.45;text-decoration:line-through}',
      '.dze-add{display:flex;flex-wrap:wrap;gap:.3rem}',
      '.dze-tpl{position:fixed;inset:0;z-index:60;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center;padding:2rem}',
      '.dze-tpl .pane{background:var(--panel,#151a21);border:1px solid var(--line,#2a313c);border-radius:12px;max-width:1100px;width:100%;max-height:100%;overflow:auto;padding:1rem 1.1rem}',
      '.dze-tpl .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:.9rem;margin-top:.8rem}',
      '.dze-tpl .t{cursor:pointer;border:1px solid var(--line,#2a313c);border-radius:10px;overflow:hidden;background:#000}.dze-tpl .t:hover{border-color:var(--accent,#4ea1ff)}',
      '.dze-tpl .t .th{aspect-ratio:16/9;position:relative;overflow:hidden}.dze-tpl .t .nm{padding:.45rem .6rem;background:var(--panel-2,#1c222b);font-size:.9rem}',
      '.dz-thumb{position:relative;overflow:hidden;background:#000;display:block!important}',
      '@media (max-width:900px){.dze-main{grid-template-columns:1fr;grid-template-rows:auto 1fr}.dze-canvas{height:46vh}.dze-side{border-left:0;border-top:1px solid var(--line,#2a313c)}}'
    ].join('\n');
    document.head.appendChild(s);
  }

  // A small, still picture of a design (slide list, templates)
  function thumb(box, design) {
    css(); box.innerHTML = '';
    var api = SD().render(design || {}, { editor: true, still: true });
    SD().fitInto(api, box);
    return api;
  }

  function pickTemplate(onPick) {
    css();
    var m = document.createElement('div'); m.className = 'dze-tpl';
    m.innerHTML = '<div class="pane"><div class="row" style="display:flex;align-items:center;gap:.5rem"><h2 style="margin:0;flex:1;font-size:1.1rem">Start a designed slide from…</h2><button data-x>Cancel</button></div>' +
      '<p class="help" style="margin:.3rem 0 0">Pick a layout; then change its words, pictures, colors and layers in the designer. Everything can be moved.</p>' +
      '<label class="row" style="display:flex;gap:.4rem;align-items:center;margin-top:.5rem;font-size:.9rem"><input type="checkbox" data-strip checked style="width:auto"> Office views: add a clock and status strip across the top</label><div class="grid"></div></div>';
    var grid = $('.grid', m), apis = [], strip = $('[data-strip]', m);
    var opt = function () { return { strip: strip.checked }; };
    SD().templates.forEach(function (t) {
      var c = document.createElement('div'); c.className = 't';
      c.innerHTML = '<div class="th"></div><div class="nm">' + esc(t.name) + '</div>';
      c.onclick = function () { close(); onPick(t.make(opt()), t); };
      grid.appendChild(c);
    });
    document.body.appendChild(m);
    function thumbs() { apis.forEach(function (a) { a.destroy(); }); apis = []; [].forEach.call(m.querySelectorAll('.t'), function (c, i) { apis.push(thumb($('.th', c), SD().templates[i].make(opt()))); }); }
    thumbs(); strip.onchange = thumbs;
    function close() { apis.forEach(function (a) { a.destroy(); }); m.remove(); document.removeEventListener('keydown', key); }
    function key(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', key);
    $('[data-x]', m).onclick = close;
    m.addEventListener('click', function (e) { if (e.target === m) close(); });
  }

  // Default sizes for a new layer (centered on the canvas)
  var NEW = {
    text: { w: 1200, h: 200, text: 'Your text here', style: { size: 90, weight: 800, align: 'center' } },
    countdown: { w: 900, h: 260, at: '', style: { size: 200, weight: 800, align: 'center', font: 'Montserrat' } },
    clock: { w: 700, h: 200, format: 'ampm', style: { size: 140, weight: 700, align: 'center' } },
    image: { w: 800, h: 450, style: { radius: 16 } }, video: { w: 800, h: 450, style: { radius: 16 } }, live: { w: 960, h: 540, style: { radius: 16 } },
    events: { w: 1200, h: 620, count: 5, style: { size: 52, valign: 'top' } },
    shape: { w: 700, h: 320, style: { bg: '#000000', bgOpacity: 55, radius: 24 } },
    qr: { w: 420, h: 420, text: 'https://', style: { bg: '#ffffff', radius: 24, padding: 28 } },
    web: { w: 960, h: 540, url: '', fit: 'contain', pageW: 1920, pageH: 1080, zoom: 100, reload: 0, style: {} },
    tile: { w: 440, h: 300, label: 'Active calls', fmt: 'number', path: '', source: '', style: { size: 130, weight: 800, bg: '#111827', radius: 20, padding: 32 } },
    radar: { w: 960, h: 540, view: 'tennessee', loop: 60, speed: 500, warnings: true, legend: true, pin: true, lat: 36.12, lon: -84.2, miles: 100, style: {} },
    outlook: { w: 960, h: 540, day: '1', otype: 'cat', style: {} }
  };
  // A web page's address the server keeps (the same check as signage.js): https or http, no sign-in details in it
  function pageUrlProblem(u) {
    u = String(u || '').trim(); if (!u) return '';
    var m = /^(https?):\/\/([^\/?#]*)([^#]*)/i.exec(u);
    if (!m) return 'Use an address that starts with https:// or http://';
    if (m[2].indexOf('@') >= 0) return 'Take the user name and password out of the address: screens would see them. Use a page that needs no sign-in, or its display/kiosk link.';
    if (/[?&](token|access_?token|auth_?token|api_?key|apikey|secret|client_?secret|password|passwd|pwd)=/i.test(m[3])) return 'This address carries a secret (token, key or password): every screen would get it. Use a page that needs no sign-in, or a data source (its token stays on the server).';
    return '';
  }

  function open(design, opts) {
    css(); opts = opts || {};
    var d = clone(design || { bg: { kind: 'color', color: '#0b0d10' }, layers: [] });
    d.bg = d.bg || { kind: 'color', color: '#0b0d10' }; d.layers = d.layers || [];
    d.layers.forEach(function (l, i) { if (!l.id) l.id = 'l' + Date.now().toString(36) + i; l.style = l.style || {}; });
    var start = JSON.stringify(d), sel = null, api = null, undo = [], redo = [], lastPush = 0, lastKey = '', playing = null;
    var data = opts.data || {}, mediaList = opts.media || [], sources = opts.sources || [], tileVals = {}, tileTimer = null;
    // data tiles: the real values, from the server (the same as the screens get), now and every 15 s
    function refreshTiles() {
      var tl = d.layers.filter(function (x) { return x.kind === 'tile'; });
      if (!opts.tilePreview || !tl.length) return;
      opts.tilePreview(tl).then(function (v) { tileVals = v || {}; if (api && api.tiles) api.tiles(tileVals); }, function () {});
    }
    var tileIv = setInterval(refreshTiles, 15e3);
    // radar and outlooks: the real pictures (the server makes them for each layer's size), when a layer's area or size
    // changes and every minute
    var wxVals = {}, wxKey = '', wxBusy = false;
    function wxLayers() { return d.layers.filter(function (x) { return x.kind === 'radar' || x.kind === 'outlook'; }); }
    function refreshWeather(force) {
      var wl = wxLayers(); if (!opts.weatherPreview || !wl.length || wxBusy) return;
      var key = JSON.stringify(wl.map(function (x) { return [x.id, x.kind, x.view, x.lat, x.lon, x.miles, x.loop, x.warnings, x.pin, x.day, x.otype, x.w, x.h]; }));
      if (!force && key === wxKey) return;
      wxKey = key; wxBusy = true;
      opts.weatherPreview(wl).then(function (v) { wxBusy = false; wxVals = v || {}; if (api && api.weather) api.weather(wxVals); }, function () { wxBusy = false; });
    }
    var wxIv = setInterval(function () { refreshWeather(false); }, 1500), wxIv2 = setInterval(function () { refreshWeather(true); }, 60e3);

    var m = document.createElement('div'); m.className = 'dze';
    m.innerHTML = '<div class="dze-top"><h2>' + esc(opts.title || 'Designed slide') + '</h2><span class="muted" style="font-size:.85rem">Add:</span><div class="dze-add"></div><span class="sp"></span>' +
      '<button data-u title="Undo (Ctrl+Z)">↶ Undo</button><button data-r title="Redo (Ctrl+Shift+Z)">↷ Redo</button><button data-play title="Play the entrance animations">▶ Play</button>' +
      '<button data-cancel>Cancel</button><button class="primary" data-done>Done</button></div>' +
      '<div class="dze-main"><div class="dze-canvas"><div class="dze-stage"></div></div><div class="dze-side"></div></div>';
    document.body.appendChild(m); document.body.style.overflow = 'hidden';
    var stage = $('.dze-stage', m), side = $('.dze-side', m), over = document.createElement('div'); over.className = 'dze-over';
    var add = $('.dze-add', m);
    Object.keys(SD().KINDS).forEach(function (k) { var b = document.createElement('button'); b.textContent = SD().KINDS[k]; b.onclick = function () { addLayer(k); }; add.appendChild(b); });

    var layerById = function (id) { for (var i = 0; i < d.layers.length; i++) if (d.layers[i].id === id) return d.layers[i]; return null; };
    var indexOf = function (id) { for (var i = 0; i < d.layers.length; i++) if (d.layers[i].id === id) return i; return -1; };

    // ---- canvas
    function draw() {
      if (api) api.destroy();
      stage.innerHTML = '';
      api = SD().render(d, playing ? { data: data, tiles: tileVals, weather: wxVals } : { editor: true, data: data, tiles: tileVals, weather: wxVals });   // (countdowns: this computer's clock)
      SD().fitInto(api, stage);
      stage.appendChild(over); syncOver(); drawOver();
    }
    function syncOver() { if (api) { over.style.transform = api.el.style.transform; over.style.setProperty('--ow', 3 / (api.scale || 1) + 'px'); over.style.setProperty('--hb', 2 / (api.scale || 1) + 'px'); } }
    var ro = window.ResizeObserver ? new ResizeObserver(function () { requestAnimationFrame(function () { syncOver(); drawOver(); }); }) : null;
    if (ro) ro.observe(stage);
    function drawOver(guides) {
      if (playing) { over.innerHTML = ''; return; }
      var s = api && api.scale || 1, hs = 14 / s, html = '';
      d.layers.forEach(function (l) {
        var on = l.id === sel;
        html += '<div class="dze-box' + (on ? ' sel' : '') + '" data-id="' + esc(l.id) + '" style="left:' + l.x + 'px;top:' + l.y + 'px;width:' + l.w + 'px;height:' + l.h + 'px">';
        if (on) ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach(function (h) {
          var x = h.indexOf('w') >= 0 ? 0 : h.indexOf('e') >= 0 ? 100 : 50, y = h.indexOf('n') >= 0 ? 0 : h.indexOf('s') >= 0 ? 100 : 50;
          html += '<div class="dze-h" data-h="' + h + '" style="width:' + hs + 'px;height:' + hs + 'px;left:calc(' + x + '% - ' + hs / 2 + 'px);top:calc(' + y + '% - ' + hs / 2 + 'px);cursor:' + h + '-resize"></div>';
        });
        html += '</div>';
      });
      (guides || []).forEach(function (g) { html += g.x != null ? '<div class="dze-guide" style="left:' + (g.x - 1 / s) + 'px;top:0;width:' + 2 / s + 'px;height:1080px"></div>' : '<div class="dze-guide" style="top:' + (g.y - 1 / s) + 'px;left:0;height:' + 2 / s + 'px;width:1920px"></div>'; });
      over.innerHTML = html;
    }
    function point(e) { var r = over.getBoundingClientRect(), s = api.scale || 1; return { x: (e.clientX - r.left) / s, y: (e.clientY - r.top) / s }; }
    function layerAt(p) { for (var i = d.layers.length - 1; i >= 0; i--) { var l = d.layers[i]; if (!l.hidden && p.x >= l.x && p.x <= l.x + l.w && p.y >= l.y && p.y <= l.y + l.h) return l; } return null; }

    // Move / resize with the pointer, snapping to the canvas edges and center and the other layers
    var drag = null;
    over.addEventListener('pointerdown', function (e) {
      if (playing || e.button) return;
      var p = point(e), h = e.target.getAttribute && e.target.getAttribute('data-h'), l = h ? layerById(sel) : layerAt(p);
      if (!l) { select(null); return; }
      if (l.id !== sel) select(l.id);
      push();   // (its own undo step; dropped again below if the layer didn't move)
      drag = { l: l, h: h, p0: p, o: { x: l.x, y: l.y, w: l.w, h: l.h }, ratio: l.w / l.h, moved: false };
      over.setPointerCapture(e.pointerId); e.preventDefault();
    });
    over.addEventListener('pointermove', function (e) {
      if (playing) return;
      if (!drag) { var p0 = point(e), hl = layerAt(p0); [].forEach.call(over.querySelectorAll('.dze-box'), function (b) { b.classList.toggle('hov', !!hl && b.getAttribute('data-id') === hl.id && hl.id !== sel); }); return; }
      var p = point(e), dx = p.x - drag.p0.x, dy = p.y - drag.p0.y, o = drag.o, l = drag.l, g = [];
      if (Math.abs(dx) + Math.abs(dy) > 1) drag.moved = true;
      if (!drag.h) {
        var nx = o.x + dx, ny = o.y + dy, sx = snap([nx, nx + o.w / 2, nx + o.w], 'x', l), sy = snap([ny, ny + o.h / 2, ny + o.h], 'y', l);
        if (sx) { nx += sx.d; g.push({ x: sx.at }); } if (sy) { ny += sy.d; g.push({ y: sy.at }); }
        l.x = Math.round(nx); l.y = Math.round(ny);
      } else {
        var x1 = o.x, y1 = o.y, x2 = o.x + o.w, y2 = o.y + o.h, hh = drag.h;
        if (hh.indexOf('w') >= 0) x1 = o.x + dx; if (hh.indexOf('e') >= 0) x2 = o.x + o.w + dx;
        if (hh.indexOf('n') >= 0) y1 = o.y + dy; if (hh.indexOf('s') >= 0) y2 = o.y + o.h + dy;
        var s1;
        if (hh.indexOf('w') >= 0 && (s1 = snap([x1], 'x', l))) { x1 += s1.d; g.push({ x: s1.at }); }
        if (hh.indexOf('e') >= 0 && (s1 = snap([x2], 'x', l))) { x2 += s1.d; g.push({ x: s1.at }); }
        if (hh.indexOf('n') >= 0 && (s1 = snap([y1], 'y', l))) { y1 += s1.d; g.push({ y: s1.at }); }
        if (hh.indexOf('s') >= 0 && (s1 = snap([y2], 'y', l))) { y2 += s1.d; g.push({ y: s1.at }); }
        if (e.shiftKey && hh.length === 2) {   // corners with Shift: keep the shape
          var w = Math.max(20, x2 - x1), nh = w / drag.ratio;
          if (hh.indexOf('n') >= 0) y1 = y2 - nh; else y2 = y1 + nh;
        }
        l.x = Math.round(Math.min(x1, x2 - 20)); l.y = Math.round(Math.min(y1, y2 - 20));
        l.w = Math.round(Math.max(20, x2 - x1)); l.h = Math.round(Math.max(20, y2 - y1));
      }
      var it = api.layers.filter(function (a) { return a.layer.id === l.id; })[0];   // move just that layer while dragging
      if (it) { it.el.style.left = l.x + 'px'; it.el.style.top = l.y + 'px'; it.el.style.width = l.w + 'px'; it.el.style.height = l.h + 'px'; }
      drawOver(g); posFields();
    });
    over.addEventListener('pointerup', function () { if (!drag) return; var moved = drag.moved; drag = null; if (moved) draw(); else { undo.pop(); drawOver(); } });
    function snap(edges, axis, self) {
      var max = axis === 'x' ? W : H, lines = [0, max / 2, max], best = null, th = SNAP / Math.max(0.35, api.scale || 1) * 0.5;
      d.layers.forEach(function (o) { if (o === self || o.hidden) return; var a = axis === 'x' ? o.x : o.y, b = axis === 'x' ? o.w : o.h; lines.push(a, a + b / 2, a + b); });
      edges.forEach(function (e) { lines.forEach(function (ln) { var dd = ln - e; if (Math.abs(dd) <= th && (!best || Math.abs(dd) < Math.abs(best.d))) best = { d: dd, at: ln }; }); });
      return best;
    }

    // ---- undo / redo
    function push(key) {
      var now = Date.now();
      if (key && key === lastKey && now - lastPush < 800) { lastPush = now; return; }   // typing into one box: one step
      undo.push(JSON.stringify(d)); if (undo.length > 80) undo.shift(); redo = []; lastPush = now; lastKey = key || '';
    }
    function back(from, to) { if (!from.length) return; to.push(JSON.stringify(d)); d = JSON.parse(from.pop()); lastKey = ''; if (sel && !layerById(sel)) sel = null; draw(); panel(); }
    $('[data-u]', m).onclick = function () { back(undo, redo); };
    $('[data-r]', m).onclick = function () { back(redo, undo); };

    // ---- layers
    function addLayer(kind) {
      push();
      var n = NEW[kind] || {}, l = SD().newLayer(kind, Math.round((W - n.w) / 2), Math.round((H - n.h) / 2), n.w, n.h, clone(n.style || {}), {});
      ['text', 'at', 'format', 'count', 'url', 'fit', 'pageW', 'pageH', 'zoom', 'reload', 'label', 'fmt', 'path', 'source', 'view', 'loop', 'speed', 'warnings', 'legend', 'pin', 'lat', 'lon', 'miles', 'day', 'otype'].forEach(function (k) { if (n[k] != null) l[k] = n[k]; });
      if (kind === 'tile' && !l.source && sources.length) l.source = sources[0].id;
      if (kind === 'qr') l.light = '';   // (on the white box)
      if ((kind === 'image' || kind === 'video') && !l.media) { var first = mediaList.filter(function (x) { return x.type === (kind === 'image' ? 'image' : 'video'); })[0]; if (first) l.media = first.name; }
      d.layers.push(l); sel = l.id; draw(); panel();
    }
    function select(id) { sel = id; drawOver(); panel(); }
    function move(id, by) { var i = indexOf(id), j = i + by; if (i < 0 || j < 0 || j >= d.layers.length) return; push(); var t = d.layers[i]; d.layers[i] = d.layers[j]; d.layers[j] = t; draw(); panel(); }
    function dup(id) { var l = layerById(id); if (!l) return; push(); var c = clone(l); c.id = 'l' + Math.random().toString(36).slice(2, 8); c.x += 40; c.y += 40; d.layers.splice(indexOf(id) + 1, 0, c); sel = c.id; draw(); panel(); }
    function del(id) { var i = indexOf(id); if (i < 0) return; push(); d.layers.splice(i, 1); if (sel === id) sel = null; draw(); panel(); }

    // ---- the panel: the selected layer, or the background
    function f(label, html, wide) { return '<label class="dze-f' + (wide ? ' w' : '') + '"><span>' + label + '</span>' + html + '</label>'; }
    function input(path, type, attrs) { var v = val(path); return '<input type="' + (type || 'text') + '" data-p="' + path + '" value="' + esc(v == null ? '' : v) + '"' + (attrs || '') + '>'; }
    function select2(path, opts2) { var v = val(path); return '<select data-p="' + path + '">' + opts2.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(v) === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>'; }
    function seg(path, opts2) { var v = val(path); return '<div class="dze-seg">' + opts2.map(function (o) { return '<button type="button" data-seg="' + path + '" data-v="' + esc(o[0]) + '"' + (String(v) === String(o[0]) ? ' class="on"' : '') + '>' + o[1] + '</button>'; }).join('') + '</div>'; }
    function chk(path, label) { return '<label class="dze-f dze-chk w"><input type="checkbox" data-p="' + path + '"' + (val(path) ? ' checked' : '') + '>' + label + '</label>'; }
    function color(path, none) { var v = none ? get(path) : val(path); return none ? '<div style="display:flex;gap:.3rem;align-items:center"><input type="color" data-p="' + path + '" value="' + esc(v || '#000000') + '" style="flex:1' + (v ? '' : ';opacity:.35') + '"><button type="button" data-clear="' + path + '" title="None">✕</button></div>' : '<input type="color" data-p="' + path + '" value="' + esc(v || '#ffffff') + '">'; }
    function mediaOpts(type) { return [['', '— choose —']].concat(mediaList.filter(function (x) { return x.type === type; }).map(function (x) { return [x.name, x.name]; })); }
    // paths: "bg.color", "l.text", "l.style.size" (l = the selected layer)
    function target(path) { var parts = path.split('.'), o = parts[0] === 'bg' ? d.bg : layerById(sel); for (var i = 1; i < parts.length - 1; i++) { o[parts[i]] = o[parts[i]] || {}; o = o[parts[i]]; } return { o: o, k: parts[parts.length - 1] }; }
    function get(path) { var t = target(path); return t.o ? t.o[t.k] : undefined; }
    // What the renderer uses when a setting isn't set: shown in the panel as the value
    var DEF = { 'l.style.size': 64, 'l.style.weight': 700, 'l.style.lineHeight': 115, 'l.style.bgOpacity': 100, 'l.style.radius': 0, 'l.style.padding': 0,
      'l.style.border': 0, 'l.style.blur': 0, 'l.style.opacity': 100, 'l.style.spacing': 0, 'l.style.angle': 90, 'l.style.font': 'Inter', 'l.style.align': 'left',
      'l.style.valign': 'middle', 'l.style.color': '#ffffff', 'l.style.borderColor': '#ffffff', 'l.anim': 'none', 'l.delay': 0, 'l.count': 4, 'l.groupDays': true,
      'l.format': 'ampm', 'l.dark': '#000000', 'bg.angle': 135, 'bg.dim': 0, 'bg.tintOpacity': 0, 'bg.fit': 'cover', 'bg.motion': 'none', 'bg.color': '#0b0d10', 'bg.color2': '#14213d' };
    function val(path) {
      var v = get(path);
      if (v != null && v !== '') return v;
      if (path === 'l.fit') { var l = layerById(sel); return l && l.kind === 'text' ? true : 'cover'; }
      return DEF[path];
    }
    function set(path, v) { var t = target(path); if (t.o) t.o[t.k] = v; }

    function panel() {
      var l = sel && layerById(sel), h = '';
      if (!l) {
        var b = d.bg;
        h += '<h3>Background</h3><div class="dze-g">' + f('Kind', select2('bg.kind', [['color', 'Color'], ['gradient', 'Gradient'], ['image', 'Picture'], ['video', 'Video'], ['live', 'Live video']]), true);
        if (b.kind === 'gradient') h += f('From', color('bg.color')) + f('To', color('bg.color2')) + f('Angle (°)', input('bg.angle', 'number', ' min="0" max="360"'), true);
        else h += f(b.kind === 'color' ? 'Color' : 'Color behind it', color('bg.color'), true);
        if (b.kind === 'image' || b.kind === 'video') h += f(b.kind === 'image' ? 'Picture' : 'Video', select2('bg.media', mediaOpts(b.kind === 'image' ? 'image' : 'video')), true) + f('Fit', select2('bg.fit', [['cover', 'Fill (crop)'], ['contain', 'Show it all']]), true);
        if (b.kind === 'image') h += f('Motion', select2('bg.motion', [['none', 'Still'], ['zoom', 'Slow zoom (Ken Burns)']]), true);
        if (b.kind === 'live') h += chk('bg.sound', 'Sound (if the screen’s browser allows it)');
        if (b.kind !== 'color' && b.kind !== 'gradient') h += f('Darken (%) for readable text', input('bg.dim', 'range', ' min="0" max="90" step="5"'), true) + f('Tint', color('bg.tint', true)) + f('Tint strength (%)', input('bg.tintOpacity', 'number', ' min="0" max="100"'));
        h += '</div><p class="muted" style="font-size:.82rem;margin-top:1rem">Click a layer on the canvas to change it, or add one above. Drag to move, drag the corners to resize (Shift keeps the shape), arrows to nudge.</p>';
      } else {
        var k = l.kind, st = l.style;
        h += '<h3>' + esc(SD().KINDS[k]) + '</h3><div class="dze-g">';
        if (k === 'text') h += f('Text', '<textarea data-p="l.text">' + esc(l.text || '') + '</textarea>', true) + chk('l.fit', 'Make smaller when it doesn’t fit');
        if (k === 'countdown') h += f('Counts down to (date and time)', input('l.at', 'datetime-local'), true) + f('At zero, show', input('l.after', 'text', ' placeholder="Now"'), true);
        if (k === 'clock') h += f('Shows', select2('l.format', [['ampm', '9:41 AM'], ['time', '9:41'], ['date', 'Monday, November 23'], ['datetime', 'Date and time']]), true);
        if (k === 'image' || k === 'video') h += f(k === 'image' ? 'Picture' : 'Video (plays muted, loops)', select2('l.media', mediaOpts(k === 'image' ? 'image' : 'video')), true) + f('Fit', select2('l.fit', [['cover', 'Fill (crop)'], ['contain', 'Show it all']]), true);
        if (k === 'live') h += chk('l.sound', 'Sound (if the screen’s browser allows it)');
        if (k === 'qr') h += f('Link or text (what a phone opens)', '<textarea data-p="l.text" style="min-height:3rem">' + esc(l.text || '') + '</textarea>', true) +
          f('Code color', color('l.dark')) + f('Background (✕ = see-through)', color('l.light', true)) +
          '<p class="muted w" style="font-size:.8rem;margin:0">Dark on light scans best. Keep it at least about 300 px on a TV for phones across a room.</p>';
        if (k === 'events') h += f('How many', input('l.count', 'number', ' min="1" max="12"')) + chk('l.groupDays', 'Group by day');
        if (k === 'web') {
          var pr = pageUrlProblem(l.url);
          h += f('Page address', input('l.url', 'url', ' placeholder="https://…"'), true) +
            (pr ? '<p class="w" style="font-size:.8rem;margin:0;color:#f87171">' + esc(pr) + '</p>' : '') +
            f('Size', select2('l.fit', [['contain', 'Page of a set size, scaled to fit'], ['cover', 'Page of a set size, filling the box'], ['zoom', 'The box’s size, zoomed']]), true) +
            (l.fit === 'zoom' ? f('Zoom (%)', input('l.zoom', 'number', ' min="10" max="400" step="5"'), true)
              : f('Page width', input('l.pageW', 'number', ' min="320" max="3840"')) + f('Page height', input('l.pageH', 'number', ' min="240" max="2160"'))) +
            f('Reload every (minutes, 0 = never)', input('l.reload', 'number', ' min="0" max="1440"'), true) +
            '<p class="muted w" style="font-size:.8rem;margin:0">The page loads on the screens (here it’s a placeholder). A full-size dashboard as a quarter tile: 1920 × 1080, scaled to fit. Some sites refuse to be shown inside another page (X-Frame-Options or frame-ancestors): they stay blank.</p>';
        }
        if (k === 'radar') {
          h += f('Area', select2('l.view', [['national', 'United States'], ['southeast', 'Southeast (regional)'], ['tennessee', 'Tennessee (state)'], ['local', 'Local: 100 miles around Anderson County'], ['custom', 'Custom: a center and a width']]), true) +
            (l.view === 'custom' ? f('Center latitude', input('l.lat', 'number', ' min="18" max="50" step="0.01"')) + f('Center longitude', input('l.lon', 'number', ' min="-130" max="-60" step="0.01"')) +
              f('Width (miles)', input('l.miles', 'number', ' min="10" max="3000" step="10"'), true) : '') +
            f('Title (blank = the area’s name)', input('l.label', 'text', ' maxlength="80"'), true) +
            f('Loop', select2('l.loop', [[0, 'Latest picture only'], [30, '30 minutes'], [60, '1 hour'], [90, '1½ hours'], [120, '2 hours'], [180, '3 hours']])) +
            f('Frame time (ms)', input('l.speed', 'number', ' min="150" max="2000" step="50"')) +
            chk('l.warnings', 'Warnings and watches (NWS)') + chk('l.legend', 'Legend: warnings in view, colors, source') +
            chk('l.pin', 'Pin where the center is (its location: Display settings, in the content area)') +
            '<p class="muted w" style="font-size:.8rem;margin:0">NOAA’s radar mosaic, made for this box’s size. If NOAA nowCOAST doesn’t answer, the next source is used (NCEP, then NWS map services, then Iowa State); the source shows in the corner. A red banner shows when the newest picture is over 10 minutes old.</p>';
        }
        if (k === 'outlook') {
          var days = [['1', 'Day 1 (today)'], ['2', 'Day 2 (tomorrow)'], ['3', 'Day 3'], ['48', 'Days 4–8']];
          var types = String(l.day) === '48' ? [['prob', 'Severe weather probability']] : String(l.day) === '3' ? [['cat', 'Categorical (risk levels)'], ['prob', 'Severe weather probability']]
            : [['cat', 'Categorical (risk levels)'], ['torn', 'Tornado probability'], ['hail', 'Hail probability'], ['wind', 'Wind probability']];
          h += f('Day', select2('l.day', days)) + f('Map', select2('l.otype', types)) +
            '<p class="muted w" style="font-size:.8rem;margin:0">The Storm Prediction Center’s outlook map, read every 10 minutes.</p>';
        }
        if (k === 'tile') {
          h += f('Label', input('l.label'), true) +
            f('Data source', select2('l.source', [['', sources.length ? '— choose —' : '— add one under Data sources —']].concat(sources.map(function (x) { return [x.id, x.name || x.id]; }))), true) +
            f('Value (path in the JSON)', input('l.path', 'text', ' placeholder="e.g. active.law or months.-1.calls911"'), true) +
            f('Shown as', select2('l.fmt', [['number', 'Number'], ['duration', 'Duration (seconds)'], ['percent', 'Percent (0–100)'], ['fraction', 'Percent (0–1)'], ['text', 'Text']])) +
            f('Decimals', input('l.decimals', 'number', ' min="0" max="3"')) + f('Unit after it', input('l.unit', 'text', ' placeholder="e.g. calls"'), true) +
            f('Amber at', input('l.warn', 'number', ' step="any"')) + f('Red at', input('l.alarm', 'number', ' step="any"')) +
            chk('l.low', 'Lower is worse (e.g. % answered in time)') +
            f('List (optional: path to a list)', input('l.listPath', 'text', ' placeholder="e.g. calls.lines"'), true) +
            (l.listPath ? f('Columns (fields, comma-separated)', input('l.listFields', 'text', ' placeholder="e.g. time, type, address"'), true) + f('Rows (at most)', input('l.count', 'number', ' min="1" max="12"')) : '') +
            '<p class="muted w" style="font-size:.8rem;margin:0">The test button under Data sources lists the paths. Paths: dots between names, numbers for list items (-1 = the last). “Stale” shows when the source hasn’t updated in its set time.</p>';
        }
        h += '</div>';
        if (k !== 'image' && k !== 'video' && k !== 'live' && k !== 'shape' && k !== 'qr' && k !== 'web' && k !== 'radar' && k !== 'outlook') {
          h += '<h3>Text style</h3><div class="dze-g">' + f('Font', select2('l.style.font', Object.keys(SD().FONTS).map(function (n) { return [n, n]; })), true) +
            f('Size', input('l.style.size', 'number', ' min="8" max="600"')) + f('Weight', select2('l.style.weight', [[300, 'Light'], [400, 'Regular'], [500, 'Medium'], [600, 'Semibold'], [700, 'Bold'], [800, 'Extra bold'], [900, 'Black']])) +
            f('Color', color('l.style.color')) + f('Line height (%)', input('l.style.lineHeight', 'number', ' min="70" max="250"')) +
            f('Align', seg('l.style.align', [['left', '⇤'], ['center', '↔'], ['right', '⇥']])) + f('Vertical', seg('l.style.valign', [['top', '⤒'], ['middle', '↕'], ['bottom', '⤓']])) +
            f('Letter spacing', input('l.style.spacing', 'number', ' min="-10" max="100"')) + '<span></span>' + chk('l.style.upper', 'UPPERCASE') + chk('l.style.shadow', 'Text shadow (for busy backgrounds)') + '</div>';
        }
        h += '<h3>Box</h3><div class="dze-g">' + f('Background', color('l.style.bg', true)) + f('Opacity (%)', input('l.style.bgOpacity', 'number', ' min="0" max="100"')) +
          (st.bg ? f('Fade to', color('l.style.bg2', true)) + f('Angle (°)', input('l.style.angle', 'number', ' min="0" max="360"')) : '') +
          f('Rounded corners', input('l.style.radius', 'number', ' min="0" max="1000"')) + (k === 'image' || k === 'video' || k === 'live' || k === 'web' ? '<span></span>' : f('Padding', input('l.style.padding', 'number', ' min="0" max="400"'))) +
          f('Border', input('l.style.border', 'number', ' min="0" max="40"')) + f('Border color', color('l.style.borderColor')) +
          f('Frosted glass (blur)', input('l.style.blur', 'number', ' min="0" max="40"')) + f('Layer opacity (%)', input('l.style.opacity', 'number', ' min="0" max="100"')) +
          chk('l.style.boxShadow', 'Drop shadow') + '</div>';
        h += '<h3>Entrance</h3><div class="dze-g">' + f('Animation', select2('l.anim', [['none', 'None'], ['fade', 'Fade in'], ['rise', 'Rise'], ['zoom', 'Zoom'], ['left', 'Slide in']])) +
          f('Delay (ms)', input('l.delay', 'number', ' min="0" max="5000" step="100"')) + '</div>';
        h += '<h3>Position</h3><div class="dze-g">' + f('X', input('l.x', 'number')) + f('Y', input('l.y', 'number')) + f('Width', input('l.w', 'number', ' min="8"')) + f('Height', input('l.h', 'number', ' min="8"')) +
          '<div class="w" style="display:flex;gap:.3rem;flex-wrap:wrap"><button type="button" data-al="cx">Center ↔</button><button type="button" data-al="cy">Center ↕</button><button type="button" data-al="full">Fill the canvas</button></div></div>';
      }
      h += '<h3>Layers (top first)</h3><div class="dze-layers">' + d.layers.slice().reverse().map(function (x) {
        var nm = x.kind === 'text' || x.kind === 'qr' ? (x.text || '').split('\n')[0] : x.kind === 'countdown' ? (x.at ? x.at.replace('T', ' ') : 'no date set') : x.kind === 'image' || x.kind === 'video' ? (x.media || '—') :
          x.kind === 'web' ? (x.name || '') + (x.url ? ' · ' + x.url.replace(/^https?:\/\//, '').split(/[\/?#]/)[0] : ' · no address') : x.kind === 'tile' ? (x.label || x.path || '') :
          x.kind === 'radar' ? (x.label || { national: 'United States', southeast: 'Southeast', tennessee: 'Tennessee', local: 'Local', custom: 'Custom area' }[x.view] || '') :
          x.kind === 'outlook' ? 'Day ' + (String(x.day) === '48' ? '4–8' : x.day || 1) : x.name || '';
        return '<div class="dze-lr' + (x.id === sel ? ' on' : '') + (x.hidden ? ' off' : '') + '" data-l="' + esc(x.id) + '"><span class="k">' + esc(SD().KINDS[x.kind]) + '</span><span class="n">' + esc(nm) + '</span>' +
          '<button type="button" data-act="hide" title="' + (x.hidden ? 'Show' : 'Hide') + '">' + (x.hidden ? '◌' : '●') + '</button><button type="button" data-act="up" title="Bring forward">↑</button>' +
          '<button type="button" data-act="down" title="Send backward">↓</button><button type="button" data-act="dup" title="Duplicate (Ctrl+D)">⧉</button><button type="button" data-act="del" title="Delete (Del)">✕</button></div>';
      }).join('') + (d.layers.length ? '' : '<p class="muted" style="font-size:.85rem">No layers yet: add one with the buttons at the top.</p>') +
      '</div>' + (l ? '<p style="margin-top:.8rem"><button type="button" data-bg>Background…</button></p>' : '');
      side.innerHTML = h;
    }
    function posFields() { ['x', 'y', 'w', 'h'].forEach(function (k) { var i = side.querySelector('[data-p="l.' + k + '"]'), l = layerById(sel); if (i && l && document.activeElement !== i) i.value = l[k]; }); }

    side.addEventListener('input', function (e) {
      var p = e.target.getAttribute('data-p'); if (!p) return;
      var t = e.target, v = t.type === 'checkbox' ? t.checked : t.type === 'number' || t.type === 'range' ? (t.value === '' ? null : Number(t.value)) : t.value;
      if (t.tagName === 'SELECT' && /^\d+$/.test(v)) v = Number(v);
      push(p); set(p, v);
      if (t.type === 'color' && t.style.opacity) t.style.opacity = '';
      if (/^l\.(source|path|listPath|listFields|count)$/.test(p)) { clearTimeout(tileTimer); tileTimer = setTimeout(refreshTiles, 600); }
      draw();
      if (t.tagName === 'SELECT' || t.type === 'checkbox') panel();
    });
    // typed boxes that change what the panel shows (an address's warning, a tile's list options): once done typing
    side.addEventListener('change', function (e) { var p = e.target.getAttribute('data-p'); if (p === 'l.url' || p === 'l.listPath') panel(); });
    side.addEventListener('click', function (e) {
      var s = e.target.closest('[data-seg]'); if (s) { push(); set(s.getAttribute('data-seg'), s.getAttribute('data-v')); draw(); panel(); return; }
      var c = e.target.closest('[data-clear]'); if (c) { push(); set(c.getAttribute('data-clear'), ''); draw(); panel(); return; }
      if (e.target.closest('[data-bg]')) return select(null);
      var al = e.target.closest('[data-al]'), l = sel && layerById(sel);
      if (al && l) { push(); var a = al.getAttribute('data-al'); if (a === 'cx') l.x = Math.round((W - l.w) / 2); if (a === 'cy') l.y = Math.round((H - l.h) / 2); if (a === 'full') { l.x = 0; l.y = 0; l.w = W; l.h = H; } draw(); panel(); return; }
      var row = e.target.closest('[data-l]'); if (!row) return;
      var id = row.getAttribute('data-l'), act = e.target.closest('[data-act]');
      if (!act) return select(id);
      var what = act.getAttribute('data-act');
      if (what === 'hide') { push(); var x = layerById(id); x.hidden = !x.hidden; draw(); panel(); }
      if (what === 'up') move(id, 1); if (what === 'down') move(id, -1); if (what === 'dup') dup(id); if (what === 'del') del(id);
    });

    // ---- keyboard
    function key(e) {
      var typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement && document.activeElement.tagName);
      var mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) back(redo, undo); else back(undo, redo); return; }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); back(redo, undo); return; }
      if (typing) return;
      if (e.key === 'Escape') { if (sel) select(null); return; }
      var l = sel && layerById(sel); if (!l) return;
      if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); dup(sel); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); del(sel); return; }
      var step = e.shiftKey ? 10 : 1, mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (mv) { e.preventDefault(); push('nudge'); l.x += mv[0]; l.y += mv[1]; draw(); posFields(); }
    }
    document.addEventListener('keydown', key);

    // ---- play the entrance animations (and real videos), then back to editing
    $('[data-play]', m).onclick = function () {
      clearTimeout(playing); playing = setTimeout(function () { playing = null; draw(); }, 6000); draw();
    };
    function close() { clearTimeout(playing); clearInterval(tileIv); clearInterval(wxIv); clearInterval(wxIv2); clearTimeout(tileTimer); if (api) api.destroy(); if (ro) ro.disconnect(); clearInterval(tk); document.removeEventListener('keydown', key); m.remove(); document.body.style.overflow = ''; }
    $('[data-cancel]', m).onclick = function () { if (JSON.stringify(d) !== start && !confirm('Leave the designer without keeping the changes?')) return; close(); };
    $('[data-done]', m).onclick = function () { var out = clone(d); close(); if (opts.onDone) opts.onDone(out); };
    var tk = setInterval(function () { if (api) api.tick(); }, 1000);
    draw(); panel(); refreshTiles(); refreshWeather(true);
    return { close: close };
  }

  window.Designer = { open: open, pickTemplate: pickTemplate, thumb: thumb };
})();
