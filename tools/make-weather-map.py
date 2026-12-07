# Census cartographic boundaries + TIGER primary roads -> weather-map.json (Web Mercator, simplified, delta-encoded)
# Makes the map under and over the radar. Public-domain files from the U.S. Census Bureau, unzipped into one folder:
#   https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_state_5m.zip
#   https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_county_5m.zip
#   https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_county_500k.zip   (more detail around Tennessee)
#   https://www2.census.gov/geo/tiger/TIGER2024/PRIMARYROADS/tl_2024_us_primaryroads.zip
# Run: python3 -I tools/make-weather-map.py <folder> weather-map.json   (no packages needed)
import struct, math, json, sys, os
D = sys.argv[1]; OUT = sys.argv[2]
Q = 20  # coordinate unit: 20 m
def merc(lon, lat):
    lat = max(-85, min(85, lat))
    return lon * 20037508.34 / 180, math.log(math.tan((90 + lat) * math.pi / 360)) * 20037508.34 / math.pi
def dbf(path):
    b = open(path, 'rb').read(); n, hl, rl = struct.unpack('<xxxxIHH', b[:12]); fields = []; o = 32
    while b[o] != 0x0D:
        name = b[o:o+11].split(b'\0')[0].decode(); ln = b[o+16]; fields.append((name, ln)); o += 32
    rows = []
    for i in range(n):
        p = hl + i * rl + 1; r = {}
        for name, ln in fields: r[name] = b[p:p+ln].decode('latin1').strip(); p += ln
        rows.append(r)
    return rows
def shp(path):
    b = open(path, 'rb').read(); o = 100; out = []
    while o < len(b):
        _, clen = struct.unpack('>ii', b[o:o+8]); rec = b[o+8:o+8+clen*2]; o += 8 + clen * 2
        t = struct.unpack('<i', rec[:4])[0]
        if t == 0: out.append([]); continue
        nparts, npts = struct.unpack('<ii', rec[36:44]); parts = list(struct.unpack('<%di' % nparts, rec[44:44+4*nparts]))
        pts = struct.unpack('<%dd' % (2*npts), rec[44+4*nparts:44+4*nparts+16*npts])
        parts.append(npts); out.append([[ (pts[2*k], pts[2*k+1]) for k in range(parts[j], parts[j+1]) ] for j in range(nparts)])
    return out
def dp(pts, tol):
    if len(pts) < 3: return pts
    keep = [False]*len(pts); keep[0] = keep[-1] = True; st = [(0, len(pts)-1)]
    while st:
        a, z = st.pop(); ax, ay = pts[a]; zx, zy = pts[z]; dx, dy = zx-ax, zy-ay; L = math.hypot(dx, dy) or 1e-9; best, bi = -1, -1
        for i in range(a+1, z):
            px, py = pts[i]; d = abs(dy*px - dx*py + zx*ay - zy*ax) / L if (dx or dy) else math.hypot(px-ax, py-ay)
            if d > best: best, bi = d, i
        if best > tol: keep[bi] = True; st += [(a, bi), (bi, z)]
    return [p for p, k in zip(pts, keep) if k]
def enc(ring, tol, closed):
    m = [merc(x, y) for x, y in ring]; s = dp(m, tol)
    if closed and len(s) < 4: return None
    out, px, py = [], 0, 0
    for x, y in s:
        ix, iy = round(x / Q), round(y / Q)
        if out and ix == px and iy == py: continue
        out += [ix - px, iy - py]; px, py = ix, iy
    return out if len(out) >= 4 else None
SKIP = {'02', '15', '60', '66', '69', '72', '78'}   # lower 48 + DC only
DETAIL = {'47', '21', '51', '37', '13', '01', '28', '05', '29'}   # TN and around it: finer county lines
res = {'about': 'State and county outlines (US Census Bureau cartographic boundary files 2024) and interstates (TIGER/Line 2024 primary roads), '
                'public domain. Web Mercator (EPSG:3857) in units of %d m; each line is [x, y, dx, dy, dx, dy, ...]. Made by tools/make-weather-map.py.' % Q,
       'unit': Q, 'states': [], 'counties': [], 'roads': []}
rows, shapes = dbf(D + '/cb_2024_us_state_5m.dbf'), shp(D + '/cb_2024_us_state_5m.shp')
for r, s in zip(rows, shapes):
    if r['STATEFP'] in SKIP: continue
    rings = [e for e in (enc(p, 600, True) for p in s) if e]
    res['states'].append({'id': r['STATEFP'], 'n': r['NAME'], 'a': r['STUSPS'], 'r': rings})
for fn, want, tol in [('cb_2024_us_county_5m', lambda f: f not in SKIP and f not in DETAIL, 900), ('cb_2024_us_county_500k', lambda f: f in DETAIL, 120)]:
    rows, shapes = dbf(D + '/' + fn + '.dbf'), shp(D + '/' + fn + '.shp')
    for r, s in zip(rows, shapes):
        if not want(r['STATEFP']): continue
        rings = [e for e in (enc(p, tol, True) for p in s) if e]
        if rings: res['counties'].append({'id': r['GEOID'], 'n': r['NAME'], 'r': rings})
rows, shapes = dbf(D + '/tl_2024_us_primaryroads.dbf'), shp(D + '/tl_2024_us_primaryroads.shp')
roads = {}
for r, s in zip(rows, shapes):
    if r['RTTYP'] != 'I': continue
    for p in s:
        if not any(-96 <= x <= -74 and 28 <= y <= 42 for x, y in p): continue   # the Southeast view and closer
        e = enc(p, 150, False)
        if e: roads.setdefault(r['FULLNAME'].replace('I- ', 'I-'), []).append(e)
res['roads'] = [{'n': k, 'r': v} for k, v in sorted(roads.items())]
res['states'].sort(key=lambda x: x['id']); res['counties'].sort(key=lambda x: x['id'])
open(OUT, 'w').write(json.dumps(res, separators=(',', ':')))
print(len(res['states']), 'states', len(res['counties']), 'counties', len(res['roads']), 'interstates', os.path.getsize(OUT), 'bytes')
