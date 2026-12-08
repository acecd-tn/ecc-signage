/*
 * Weather for the wall: radar loops and the Storm Prediction Center's outlook maps, as designed-slide layers.
 *
 * - Nothing is read while no screen shows a weather layer: a screen asks /api/signage/weather?slide=<id> every
 *   minute while such a slide is on screen, and only then does this read radar, warnings or outlooks.
 * - Radar: the national radar mosaic (MRMS base reflectivity, quality-controlled), as finished pictures of exactly the
 *   layer's area, one per time step. Sources, in order; the next is used when one fails or falls behind:
 *     1. NOAA nowCOAST          2. NOAA NCEP GeoServer          3. NWS map services          4. Iowa State (unfiltered)
 *   The screens only ever get pictures from this computer, never the sources' addresses.
 * - Warnings: NWS tornado, severe thunderstorm and flash flood warnings (their polygons) and tornado and severe
 *   thunderstorm watches (their counties), from api.weather.gov, drawn over the radar.
 * - Map: state and county lines, interstates and towns, drawn here from weather-map.json (Census Bureau, public domain).
 * - Outlooks: SPC's own published Day 1–3 and Day 4–8 maps.
 * - Age: every radar picture keeps its time. When the newest is more than STALE_MIN old, screens say so plainly.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UA = 'ECC-signage/1.0 (weather wall)';   // api.weather.gov asks every program to name itself
const STALE_MIN = 10;                          // newest radar picture older than this: say so on screen
const GIVE_UP_MIN = 20;                        // a source whose newest picture is older than this: use the next one
const MAX_FRAMES = 12;
const CACHE_BYTES = 200 * 1024 * 1024;
const R = 20037508.342789244;
const merc = (lon, lat) => [lon * R / 180, Math.log(Math.tan((90 + Math.max(-85, Math.min(85, lat))) * Math.PI / 360)) * R / Math.PI];

// ---------------------------------------------------------------- the views
const VIEWS = {
  national: { name: 'United States', b: [-125, 24.2, -66.8, 49.6], cities: 4 },
  southeast: { name: 'Southeast', b: [-93.5, 29.6, -76, 40.2], cities: 3, roads: true },
  tennessee: { name: 'Tennessee', b: [-90.4, 34.75, -81.55, 36.85], cities: 2, roads: true, counties: true, home: true },
  local: { name: 'Anderson County area', c: [36.12, -84.2], miles: 100, cities: 1, roads: true, counties: true, home: true },
};
// Anderson County, TN (its FIPS code): outlined more strongly on the state and local maps
const HOME_COUNTY = '47001';
// The map's towns: [name, lat, lon, from which view on: 1 local, 2 state, 3 region, 4 national]
const CITIES = [
  ['Clinton', 36.1034, -84.1319, 1], ['Oak Ridge', 36.0104, -84.2696, 1], ['Oliver Springs', 36.0445, -84.3444, 1], ['Rocky Top', 36.2134, -84.158, 1],
  ['Norris', 36.1959, -84.068, 1], ['LaFollette', 36.3828, -84.1199, 1], ['Maryville', 35.7565, -83.9705, 1], ['Lenoir City', 35.7973, -84.256, 1],
  ['Harriman', 35.9339, -84.5524, 1], ['Kingston', 35.8812, -84.5085, 1], ['Wartburg', 36.1048, -84.5958, 1], ['Maynardville', 36.2501, -83.8002, 1],
  ['Sevierville', 35.8681, -83.5618, 1], ['Huntsville', 36.4098, -84.4894, 1], ['Tazewell', 36.4542, -83.5694, 1],
  ['Clarksville', 36.5298, -87.3595, 2], ['Jackson', 35.6145, -88.8139, 2], ['Johnson City', 36.3134, -82.3535, 2], ['Kingsport', 36.5484, -82.5618, 2],
  ['Cookeville', 36.1628, -85.5016, 2], ['Murfreesboro', 35.8456, -86.3903, 2], ['Morristown', 36.214, -83.2949, 2], ['Crossville', 35.949, -85.0269, 2],
  ['Knoxville', 35.9606, -83.9207, 3], ['Chattanooga', 35.0456, -85.3097, 3], ['Memphis', 35.1495, -90.049, 3],
  ['Birmingham', 33.5186, -86.8104, 3], ['Louisville', 38.2527, -85.7585, 3], ['Lexington', 38.0406, -84.5037, 3], ['Asheville', 35.5951, -82.5515, 3],
  ['Huntsville AL', 34.7304, -86.5861, 3], ['Raleigh', 35.7796, -78.6382, 3], ['Jackson MS', 32.2988, -90.1848, 3], ['Little Rock', 34.7465, -92.2896, 3],
  ['Roanoke', 37.271, -79.9414, 3], ['Columbia', 34.0007, -81.0348, 3], ['Montgomery', 32.3792, -86.3077, 3], ['Savannah', 32.0809, -81.0912, 3],
  ['Evansville', 37.9716, -87.5711, 3], ['Charleston WV', 38.3498, -81.6326, 3],
  ['Nashville', 36.1627, -86.7816, 4], ['Atlanta', 33.749, -84.388, 4], ['Charlotte', 35.2271, -80.8431, 4], ['St. Louis', 38.627, -90.1994, 4],
  ['Cincinnati', 39.1031, -84.512, 4], ['New York', 40.7128, -74.006, 4], ['Chicago', 41.8781, -87.6298, 4], ['Dallas', 32.7767, -96.797, 4],
  ['Denver', 39.7392, -104.9903, 4], ['Los Angeles', 34.0522, -118.2437, 4], ['Seattle', 47.6062, -122.3321, 4], ['Miami', 25.7617, -80.1918, 4],
  ['Phoenix', 33.4484, -112.074, 4], ['Minneapolis', 44.9778, -93.265, 4], ['Kansas City', 39.0997, -94.5786, 4], ['Houston', 29.7604, -95.3698, 4],
  ['Washington', 38.9072, -77.0369, 4], ['Boston', 42.3601, -71.0589, 4], ['San Francisco', 37.7749, -122.4194, 4], ['Salt Lake City', 40.7608, -111.891, 4],
  ['Oklahoma City', 35.4676, -97.5164, 4],
];
// What a layer is showing: its view (or its own center and width), as a Web Mercator box with the layer's shape
function viewOf(l) {
  if (l.view === 'custom') {
    const miles = Math.max(10, Math.min(3000, Number(l.miles) || 100));
    return { name: 'Radar', c: [Number(l.lat) || 36.12, Number(l.lon) || -84.2], miles, cities: miles > 1500 ? 4 : miles > 600 ? 3 : miles > 250 ? 2 : 1, roads: miles <= 900, counties: miles <= 450, home: miles <= 450 };
  }
  return VIEWS[l.view] || VIEWS.local;
}
// The picture size for a layer: its shape, at most 1920 wide or 1080 high (radar is ~1 km per pixel anyway)
function sizeOf(l) {
  const w = Math.max(64, Number(l.w) || 960), h = Math.max(64, Number(l.h) || 540), s = Math.min(1, 1920 / w, 1080 / h);
  return [Math.round(w * s), Math.round(h * s)];
}
function boxOf(v, w, h) {
  let x0, y0, x1, y1;
  if (v.b) { [x0, y0] = merc(v.b[0], v.b[1]); [x1, y1] = merc(v.b[2], v.b[3]); }
  else {
    const [cx, cy] = merc(v.c[1], v.c[0]), half = v.miles * 1609.344 / Math.cos(v.c[0] * Math.PI / 180) / 2;
    x0 = cx - half; x1 = cx + half; y0 = cy - half * h / w; y1 = cy + half * h / w;
  }
  // the whole view shows; the shorter side grows to the layer's shape
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2; let bw = x1 - x0, bh = y1 - y0;
  if (bw / bh > w / h) bh = bw * h / w; else bw = bh * w / h;
  return [cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2].map(n => Math.round(n));
}

// ---------------------------------------------------------------- radar sources
const iso = t => new Date(t).toISOString().replace(/\.\d+Z$/, 'Z');
const wmsTimes = (xml, layer) => {
  const m = new RegExp('<Name>' + layer + '</Name>[\\s\\S]*?<Dimension name="time"[^>]*>([^<]+)<').exec(xml);
  return m ? m[1].split(',').map(s => Date.parse(s.trim())).filter(Number.isFinite).sort((a, b) => a - b) : [];
};
const SOURCES = [
  { id: 'nowcoast', name: 'NOAA nowCOAST',
    times: async get => wmsTimes(await get('https://nowcoast.noaa.gov/geoserver/observations/weather_radar/ows?service=WMS&version=1.3.0&request=GetCapabilities', 'text'), 'base_reflectivity_mosaic'),
    url: (bb, w, h, t) => `https://nowcoast.noaa.gov/geoserver/observations/weather_radar/ows?service=WMS&version=1.3.0&request=GetMap&layers=base_reflectivity_mosaic&styles=&crs=EPSG:3857&bbox=${bb}&width=${w}&height=${h}&format=image/png&transparent=true&time=${iso(t)}` },
  { id: 'ncep', name: 'NOAA NCEP',
    times: async get => wmsTimes(await get('https://opengeo.ncep.noaa.gov/geoserver/conus/conus_bref_qcd/ows?service=WMS&version=1.3.0&request=GetCapabilities', 'text'), 'conus_bref_qcd'),
    url: (bb, w, h, t) => `https://opengeo.ncep.noaa.gov/geoserver/conus/conus_bref_qcd/ows?service=WMS&version=1.3.0&request=GetMap&layers=conus_bref_qcd&styles=&crs=EPSG:3857&bbox=${bb}&width=${w}&height=${h}&format=image/png&transparent=true&time=${iso(t)}` },
  { id: 'nws', name: 'NWS map services',
    times: async get => {
      const j = JSON.parse(await get('https://mapservices.weather.noaa.gov/eventdriven/rest/services/radar/radar_base_reflectivity_time/ImageServer/query?where=1%3D1&outFields=idp_validtime&returnGeometry=false&f=json', 'text'));
      const all = [...new Set((j.features || []).map(f => f.attributes && f.attributes.idp_validtime).filter(Number.isFinite))].sort((a, b) => a - b);
      return all.filter((t, i) => i === all.length - 1 || all[i + 1] - t > 90e3);   // a time step's pieces arrive over a minute or so: keep the last of each
    },
    url: (bb, w, h, t) => `https://mapservices.weather.noaa.gov/eventdriven/rest/services/radar/radar_base_reflectivity_time/ImageServer/exportImage?bbox=${bb}&bboxSR=3857&imageSR=3857&size=${w},${h}&format=png&transparent=true&f=image&time=${t}` },
  { id: 'iem', name: 'Iowa State (unfiltered)',
    // every 5 minutes, about 5 minutes behind
    times: async () => { const last = Math.floor((Date.now() - 6 * 60e3) / 300e3) * 300e3, out = []; for (let t = last - 3 * 3600e3; t <= last; t += 300e3) out.push(t); return out; },
    url: (bb, w, h, t) => `https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q-t.cgi?service=WMS&version=1.1.1&request=GetMap&layers=nexrad-n0q-wmst&styles=&srs=EPSG:3857&bbox=${bb}&width=${w}&height=${h}&format=image/png&transparent=true&time=${iso(t)}` },
];

// ---------------------------------------------------------------- SPC outlooks (their own maps)
const OUTLOOKS = {
  '1-cat': ['Day 1 convective outlook', 'products/outlook/day1otlk.png'], '1-torn': ['Day 1 tornado probability', 'products/outlook/day1probotlk_torn.png'],
  '1-hail': ['Day 1 hail probability', 'products/outlook/day1probotlk_hail.png'], '1-wind': ['Day 1 wind probability', 'products/outlook/day1probotlk_wind.png'],
  '2-cat': ['Day 2 convective outlook', 'products/outlook/day2otlk.png'], '2-torn': ['Day 2 tornado probability', 'products/outlook/day2probotlk_torn.png'],
  '2-hail': ['Day 2 hail probability', 'products/outlook/day2probotlk_hail.png'], '2-wind': ['Day 2 wind probability', 'products/outlook/day2probotlk_wind.png'],
  '3-cat': ['Day 3 convective outlook', 'products/outlook/day3otlk.png'], '3-prob': ['Day 3 severe probability', 'products/outlook/day3prob.png'],
  '48-prob': ['Day 4–8 severe probability', 'products/exper/day4-8/day48prob.gif'],
};
const outlookKey = l => (OUTLOOKS[`${l.day}-${l.otype}`] ? `${l.day}-${l.otype}` : OUTLOOKS[`${l.day}-cat`] ? `${l.day}-cat` : l.day === '48' ? '48-prob' : '1-cat');

// ---------------------------------------------------------------- warnings and watches
const WARN = { 'Tornado Warning': '#ff2020', 'Extreme Wind Warning': '#ff8c00', 'Severe Thunderstorm Warning': '#ffa500', 'Flash Flood Warning': '#22e06b', 'Snow Squall Warning': '#e040fb' };
const WATCH = { 'Tornado Watch': '#ffff00', 'Severe Thunderstorm Watch': '#db7093' };
const ALERTS_URL = 'https://api.weather.gov/alerts/active?status=actual&event=' + encodeURIComponent(Object.keys(WARN).concat(Object.keys(WATCH)).join(','));

function createWeather({ fetchWithTimeout, log, mapFile, testBase }) {
  // tests only: every NOAA address goes to a stand-in on this computer instead (http://127.0.0.1:port/<host>/<path>)
  const base = /^http:\/\/127\.0\.0\.1:\d+$/.test(testBase || '') ? testBase : '';
  // ---- a small picture cache: frames never change, so they're kept while screens use them
  const cache = new Map();   // id -> { buf, type, used }
  let bytes = 0;
  const idOf = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 20);
  function put(id, buf, type) { const old = cache.get(id); if (old) bytes -= old.buf.length; cache.set(id, { buf, type, used: Date.now() }); bytes += buf.length; }
  function prune() {
    const now = Date.now();
    for (const [k, v] of cache) if (now - v.used > 30 * 60e3) { cache.delete(k); bytes -= v.buf.length; }
    if (bytes > CACHE_BYTES) for (const [k, v] of [...cache].sort((a, b) => a[1].used - b[1].used)) { if (bytes <= CACHE_BYTES * 0.8) break; cache.delete(k); bytes -= v.buf.length; }
  }
  const timer = setInterval(prune, 60e3); if (timer.unref) timer.unref();

  async function get(url, as, ms = 15000) {
    if (base) url = url.replace(/^https:\/\//, base + '/');
    const r = await fetchWithTimeout(url, { headers: { 'User-Agent': UA, Accept: as === 'text' ? '*/*' : as === 'geo' ? 'application/geo+json' : 'image/*' } }, ms);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    if (as === 'text' || as === 'geo') return r.text();
    const type = String(r.headers.get('content-type') || '');
    const buf = Buffer.from(await r.arrayBuffer());
    if (!/^image\//.test(type) || buf.length < 60) throw new Error('not a picture (' + (type.split(';')[0] || 'nothing') + ')');
    return { buf, type: type.split(';')[0] };
  }

  // ---- radar: each source's time steps (read at most once a minute), and whether it works
  const src = new Map(SOURCES.map(s => [s.id, { times: [], at: 0, err: '', downUntil: 0, inflight: null, okAt: 0 }]));
  async function timesOf(s) {
    const st = src.get(s.id);
    if (Date.now() - st.at < 60e3 || st.inflight) return st.inflight || st.times;
    st.inflight = s.times(get).then(t => { st.times = t; st.at = Date.now(); st.err = t.length ? '' : 'no time steps listed'; return t; },
      e => { st.at = Date.now(); if (st.err !== e.message) log(`Weather: radar source ${s.name}: ${e.message}`); st.err = e.message; return st.times; })
      .finally(() => { st.inflight = null; });
    return st.inflight;
  }
  const failing = new Map();   // picture id -> the fetch in progress
  function frame(s, bb, w, h, t) {
    const id = idOf(`${s.id}|${bb}|${w}x${h}|${t}`), have = cache.get(id);
    if (have) { have.used = Date.now(); return Promise.resolve(id); }
    if (failing.has(id)) return failing.get(id);
    const p = get(s.url(bb, w, h, t), 'image', 20000).then(x => { put(id, x.buf, x.type); src.get(s.id).okAt = Date.now(); return id; })
      .finally(() => failing.delete(id));
    failing.set(id, p);
    return p;
  }
  // The time steps a loop shows: the newest, then back through the loop's length, at least loop/MAX_FRAMES apart
  function pickTimes(all, loopMin) {
    if (!all.length) return [];
    const newest = all[all.length - 1];
    if (!loopMin) return [newest];
    const from = newest - loopMin * 60e3, gap = loopMin * 60e3 / MAX_FRAMES * 0.9, out = [newest];
    for (let i = all.length - 2; i >= 0 && all[i] >= from; i--) if (out[0] - all[i] >= gap) out.unshift(all[i]);
    return out.slice(-MAX_FRAMES);
  }
  const lastGood = new Map();   // the layer's area -> its last good radar (shown, marked old, if every source fails)
  async function radar(l) {
    const v = viewOf(l), [w, h] = sizeOf(l), bb = boxOf(v, w, h).join(','), area = `${bb}|${w}x${h}|${l.loop}`;
    const loop = [0, 30, 60, 90, 120, 180].includes(Number(l.loop)) ? Number(l.loop) : 60;
    const tried = [];
    for (const s of SOURCES) {
      const st = src.get(s.id);
      if (st.downUntil > Date.now()) { tried.push(s.name + ': ' + (st.err || 'not answering')); continue; }
      const all = await timesOf(s);
      if (!all.length || Date.now() - all[all.length - 1] > GIVE_UP_MIN * 60e3) { tried.push(s.name + ': ' + (st.err || 'its newest picture is old')); continue; }
      const want = pickTimes(all, loop);
      const got = await Promise.race([Promise.allSettled(want.map(t => frame(s, bb, w, h, t))), new Promise(r => setTimeout(() => r(null), 12000))]);
      const ids = got ? want.map((t, i) => (got[i].status === 'fulfilled' ? { t, id: got[i].value } : null)) : want.map(t => { const id = idOf(`${s.id}|${bb}|${w}x${h}|${t}`); return cache.has(id) ? { t, id } : null; });
      const frames = ids.filter(Boolean);
      if (!frames.length || frames[frames.length - 1].t !== want[want.length - 1]) {
        // the newest picture didn't come: try the next source (this one gets a 2-minute rest)
        const e = got && got[got.length - 1].status === 'rejected' ? got[got.length - 1].reason.message : 'too slow';
        st.err = e; st.downUntil = Date.now() + 120e3; log(`Weather: radar source ${s.name}: ${e}`);
        tried.push(s.name + ': ' + e); continue;
      }
      const out = { frames: frames.map(f => ({ t: f.t, src: '/signage/wx/img/' + f.id })), newest: frames[frames.length - 1].t, source: s.name, fallback: s !== SOURCES[0] };
      lastGood.set(area, out);
      return out;
    }
    const old = lastGood.get(area);
    return old ? { ...old, failed: true, problems: tried } : { frames: [], newest: null, source: '', failed: true, problems: tried };
  }

  // ---- warnings and watches (read at most once a minute, while a screen shows radar)
  let alerts = { at: 0, okAt: 0, list: [], err: '', inflight: null };
  function readAlerts() {
    if (Date.now() - alerts.at < 60e3 || alerts.inflight) return alerts.inflight || Promise.resolve();
    alerts.inflight = get(ALERTS_URL, 'geo').then(t => {
      const j = JSON.parse(t), now = Date.now();
      alerts.list = (j.features || []).map(f => {
        const p = f.properties || {}, ends = Date.parse(p.ends || p.expires || '');
        return { event: p.event, ends, geom: f.geometry && /Polygon/.test(f.geometry.type) ? f.geometry : null,
          counties: (p.geocode && p.geocode.SAME || []).map(s => String(s).slice(1)) };
      }).filter(a => (WARN[a.event] || WATCH[a.event]) && !(a.ends < now));
      alerts.okAt = now; alerts.err = '';
    }, e => { if (alerts.err !== e.message) log('Weather: NWS warnings: ' + e.message); alerts.err = e.message; })
      .finally(() => { alerts.at = Date.now(); alerts.inflight = null; });
    return alerts.inflight;
  }

  // ---- the map: weather-map.json, read once
  let map = null;
  function mapData() {
    if (map) return map;
    let j; try { j = JSON.parse(fs.readFileSync(mapFile || path.join(__dirname, 'weather-map.json'), 'utf8')); } catch (e) { log('Weather: weather-map.json: ' + e.message); j = { unit: 20, states: [], counties: [], roads: [] }; }
    const U = j.unit || 20;
    const dec = r => { const out = new Float64Array(r.length); let x = 0, y = 0; for (let i = 0; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; out[i] = x * U; out[i + 1] = y * U; } return out; };
    const box = rings => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (const r of rings) for (let i = 0; i < r.length; i += 2) { if (r[i] < a) a = r[i]; if (r[i] > c) c = r[i]; if (r[i + 1] < b) b = r[i + 1]; if (r[i + 1] > d) d = r[i + 1]; } return [a, b, c, d]; };
    const feat = f => { const rings = f.r.map(dec); return { id: f.id, n: f.n, rings, box: box(rings) }; };
    map = { states: j.states.map(feat), counties: j.counties.map(feat), roads: j.roads.map(feat) };
    map.countyById = new Map(map.counties.map(c => [c.id, c]));
    return map;
  }
  // Web Mercator -> the picture's pixels
  function projector(bb, w, h) {
    const [x0, y0, x1, y1] = bb, sx = w / (x1 - x0), sy = h / (y1 - y0);
    return { px: x => (x - x0) * sx, py: y => (y1 - y) * sy, inBox: b => !(b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1) };
  }
  function pathOf(rings, P, closed, min = 0.8) {
    let d = '';
    for (const r of rings) {
      let lx = NaN, ly = NaN, n = 0, seg = '';
      for (let i = 0; i < r.length; i += 2) {
        const x = P.px(r[i]), y = P.py(r[i + 1]);
        if (n && Math.abs(x - lx) < min && Math.abs(y - ly) < min && i < r.length - 2) continue;
        seg += (n ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1); lx = x; ly = y; n++;
      }
      if (n > 1) d += seg + (closed ? 'Z' : '');
    }
    return d;
  }
  const xmlEsc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // Two pictures per view: the land under the radar, and the lines and towns over it
  function mapSvgs(v, bb, w, h) {
    const key = `${bb}|${w}x${h}|${v.counties ? 1 : 0}${v.roads ? 1 : 0}${v.home ? 1 : 0}${v.cities}`, under = idOf('under|' + key), over = idOf('over|' + key);
    if (cache.has(under) && cache.has(over)) { cache.get(under).used = cache.get(over).used = Date.now(); return { under: '/signage/wx/img/' + under, over: '/signage/wx/img/' + over }; }
    const M = mapData(), P = projector(bb, w, h), k = Math.max(0.6, Math.min(2.2, Math.sqrt(w * h) / 1000));
    const states = M.states.filter(s => P.inBox(s.box));
    const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`;
    let u = head + `<rect width="${w}" height="${h}" fill="#0a0f16"/><path fill="#1a2330" d="${states.map(s => pathOf(s.rings, P, true)).join('')}"/></svg>`;
    let o = head;
    if (v.counties) o += `<path fill="none" stroke="#9aa7b8" stroke-opacity=".45" stroke-width="${(0.8 * k).toFixed(2)}" d="${M.counties.filter(c => P.inBox(c.box)).map(c => pathOf(c.rings, P, true)).join('')}"/>`;
    if (v.roads) o += `<path fill="none" stroke="#c2853a" stroke-opacity=".55" stroke-width="${(1.3 * k).toFixed(2)}" stroke-linejoin="round" d="${M.roads.filter(r => P.inBox(r.box)).map(r => pathOf(r.rings, P, false)).join('')}"/>`;
    o += `<path fill="none" stroke="#e2e8f0" stroke-opacity=".8" stroke-width="${(1.6 * k).toFixed(2)}" stroke-linejoin="round" d="${states.map(s => pathOf(s.rings, P, true)).join('')}"/>`;
    const home = v.home && M.countyById.get(HOME_COUNTY);
    if (home) o += `<path fill="none" stroke="#ffffff" stroke-opacity=".9" stroke-width="${(2.2 * k).toFixed(2)}" stroke-linejoin="round" d="${pathOf(home.rings, P, true)}"/>`;
    const fs2 = Math.round(15 * k), top = Math.max(fs2, Math.round(Math.sqrt(w * h) / 30 * 2.1));   // (not under the title and time)
    for (const [n, lat, lon, lvl] of CITIES) {
      if (lvl < v.cities) continue;
      const [x, y] = merc(lon, lat), X = P.px(x), Y = P.py(y);
      if (X < 4 || Y < top || X > w - 4 || Y > h - 4) continue;
      o += `<circle cx="${X.toFixed(1)}" cy="${Y.toFixed(1)}" r="${(3 * k).toFixed(1)}" fill="#fff" stroke="#000" stroke-width="${k.toFixed(1)}"/>` +
        `<text x="${(X + 6 * k).toFixed(1)}" y="${(Y - 4 * k).toFixed(1)}" font-family="Inter,Arial,sans-serif" font-size="${fs2}" font-weight="700" fill="#fff" stroke="#000" stroke-opacity=".8" stroke-width="${(3 * k).toFixed(1)}" paint-order="stroke"${X > w - 140 * k ? ' text-anchor="end" dx="' + (-12 * k).toFixed(1) + '"' : ''}>${xmlEsc(n)}</text>`;
    }
    o += '</svg>';
    put(under, Buffer.from(u), 'image/svg+xml'); put(over, Buffer.from(o), 'image/svg+xml');
    return { under: '/signage/wx/img/' + under, over: '/signage/wx/img/' + over };
  }
  // The warnings and watches over one view, in its pixels: [{ event, color, d, watch }] and a count of each kind
  function warningsFor(bb, w, h) {
    const M = mapData(), P = projector(bb, w, h), out = [], counts = {};
    for (const a of alerts.list) {
      let d = '';
      if (WATCH[a.event]) d = a.counties.map(id => M.countyById.get(id)).filter(c => c && P.inBox(c.box)).map(c => pathOf(c.rings, P, true, 1.5)).join('');
      else if (a.geom) {
        const polys = a.geom.type === 'Polygon' ? [a.geom.coordinates] : a.geom.coordinates;
        const rings = polys.flat().map(r => { const f = new Float64Array(r.length * 2); r.forEach((p, i) => { const m = merc(p[0], p[1]); f[2 * i] = m[0]; f[2 * i + 1] = m[1]; }); return f; });
        let a0 = Infinity, b0 = Infinity, c0 = -Infinity, d0 = -Infinity;
        for (const r of rings) for (let i = 0; i < r.length; i += 2) { a0 = Math.min(a0, r[i]); c0 = Math.max(c0, r[i]); b0 = Math.min(b0, r[i + 1]); d0 = Math.max(d0, r[i + 1]); }
        if (P.inBox([a0, b0, c0, d0])) d = pathOf(rings, P, true, 0.5);
      }
      if (!d) continue;
      counts[a.event] = (counts[a.event] || 0) + 1;
      out.push({ event: a.event, color: WARN[a.event] || WATCH[a.event], d, watch: !!WATCH[a.event] });
    }
    out.sort((a, b) => (a.watch === b.watch ? 0 : a.watch ? -1 : 1));   // watches under warnings
    return { list: out, counts };
  }

  // ---- SPC outlook maps (read at most every 10 minutes)
  const spc = new Map();   // key -> { id, at, okAt, err, inflight }
  async function outlook(l) {
    const key = outlookKey(l), [title, file] = OUTLOOKS[key], id = idOf('spc|' + key);
    let s = spc.get(key); if (!s) spc.set(key, s = { at: 0, okAt: 0, err: '', inflight: null });
    if (Date.now() - s.at > 10 * 60e3 && !s.inflight) {
      s.inflight = get('https://www.spc.noaa.gov/' + file, 'image').then(x => { put(id, x.buf, x.type); s.okAt = Date.now(); s.err = ''; },
        e => { if (s.err !== e.message) log(`Weather: SPC ${title}: ${e.message}`); s.err = e.message; }).finally(() => { s.at = Date.now(); s.inflight = null; });
      if (!cache.has(id)) await Promise.race([s.inflight, new Promise(r => setTimeout(r, 12000))]);
    }
    const have = cache.get(id); if (have) have.used = Date.now();
    return { title, src: have ? '/signage/wx/img/' + id + '?t=' + s.okAt : '', at: s.okAt || null, err: s.err || (have ? '' : 'not read yet') };
  }

  // What a slide's weather layers show: { layerId: {...} }
  async function values(layers, pin) {
    const out = {}, list = layers.filter(l => l.kind === 'radar' || l.kind === 'outlook');
    if (list.some(l => l.kind === 'radar' && l.warnings !== false)) await Promise.race([readAlerts(), new Promise(r => setTimeout(r, 8000))]);
    await Promise.all(list.map(async l => {
      try {
        if (l.kind === 'outlook') { out[l.id] = { kind: 'outlook', ...(await outlook(l)) }; return; }
        const v = viewOf(l), [w, h] = sizeOf(l), bbA = boxOf(v, w, h);
        const r = await radar(l), now = Date.now();
        const wn = l.warnings !== false ? warningsFor(bbA, w, h) : { list: [], counts: {} };
        // the center's pin: where it falls in this picture (none when it's outside)
        let at = null;
        if (pin && l.pin !== false) { const P = projector(bbA, w, h), [px, py] = merc(pin.lon, pin.lat), x = P.px(px), y = P.py(py); if (x >= 0 && x <= w && y >= 0 && y <= h) at = { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, label: pin.label || '' }; }
        out[l.id] = { kind: 'radar', title: l.label || v.name, w, h, map: mapSvgs(v, bbA, w, h), ...r,
          ageMin: r.newest ? Math.floor((now - r.newest) / 60e3) : null, stale: !r.newest || now - r.newest > STALE_MIN * 60e3,
          warnings: wn.list, counts: wn.counts, pin: at, warningsOk: l.warnings === false || (!!alerts.okAt && now - alerts.okAt < 10 * 60e3) };
      } catch (e) { out[l.id] = { kind: l.kind, err: e.message, frames: [] }; }
    }));
    return out;
  }
  // /signage/wx/img/<id>: a cached picture
  function serve(res, id) {
    const c = cache.get(String(id || '').replace(/[^a-f0-9]/g, ''));
    if (!c) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    c.used = Date.now();
    res.writeHead(200, { 'Content-Type': c.type, 'Content-Length': c.buf.length, 'Cache-Control': 'private, max-age=86400' });
    res.end(c.buf);
  }
  function status() {
    return { sources: SOURCES.map(s => { const st = src.get(s.id); return { id: s.id, name: s.name, newest: st.times.length ? st.times[st.times.length - 1] : null, err: st.err, resting: st.downUntil > Date.now(), okAt: st.okAt || null }; }),
      warnings: { okAt: alerts.okAt || null, err: alerts.err, count: alerts.list.length }, cachedPictures: cache.size, cachedMB: Math.round(bytes / 1048576) };
  }
  return { values, serve, status, stop: () => clearInterval(timer), _test: { boxOf, viewOf, sizeOf, pickTimes, warningsFor, mapSvgs, alerts: () => alerts, setAlerts: l => { alerts.list = l; alerts.okAt = Date.now(); alerts.at = Date.now(); } } };
}

module.exports = { createWeather, VIEWS, OUTLOOKS, SOURCES, STALE_MIN };
