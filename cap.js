/*
 * Emergency alerts for the signage player, in the Common Alerting Protocol (CAP 1.2, OASIS).
 *
 * Sources (set in the content area, /signage/admin):
 * - "nws": the National Weather Service's active alerts (api.weather.gov, free, no key). The area is a state ("TN"),
 *   NWS zone / county codes ("TNZ062", "TNC001"), or a point ("36.10,-84.13").
 * - "url": any CAP feed: a single CAP 1.2 <alert>, a document holding several <alert>s (IPAWS public feeds), an ATOM
 *   feed with CAP fields in its entries, or NWS-style GeoJSON. "Only areas containing" keeps alerts whose area text or
 *   geocodes (SAME / FIPS like 047001, UGC like TNZ062) contain one of the words, for statewide or national feeds.
 * - "webhook": for alerting platforms that only push (a mass-notification or CAD/alerting system). Nothing is
 *   fetched: the platform POSTs to /api/signage/cap-webhook/<secret> (signage.js checks the secret) and receive()
 *   reads the body: CAP 1.2 XML, CAP-shaped or NWS GeoJSON JSON, or the platform's own JSON / form fields (common
 *   names like title, message, severity are found by themselves; "fields" maps any others). An all-clear / cancel
 *   message takes the alert down; otherwise it stays until it expires (or for "minutes" when the message has no end).
 *   What was pushed is kept in data/pushed-alerts.json, so a restart in the middle of an emergency keeps it.
 *
 * The addresses stay on the server (an IPAWS address can carry an access pin); screens only get the alert text.
 * Nothing is fetched unless alerts are turned on and a source is added.
 */
'use strict';

const SEV = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1, Unknown: 0 };

const UA = 'ECC-signage/1.0 (information display)';

// ---------------------------------------------------------------- tiny XML reading (CAP is flat and regular)
function decode(s) {
  return String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}
const re = name => new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}\\s*>`, 'gi');
const blocks = (x, name) => { const out = []; let m; const r = re(name); while ((m = r.exec(x))) out.push(m[1]); return out; };
const tag = (x, name) => { const b = blocks(x, name)[0]; return b == null ? '' : decode(b).trim(); };
const ms = v => { const t = Date.parse(v); return Number.isFinite(t) ? t : null; };

function capInfo(alert) {   // the English <info> (or the first)
  const infos = blocks(alert, 'info');
  return infos.find(i => /^en/i.test(tag(i, 'language') || 'en')) || infos[0] || '';
}
function fromCapXml(x) {
  const info = capInfo(x), areas = blocks(info, 'area');
  return norm({
    id: tag(x, 'identifier'), sender: tag(x, 'sender'), sent: tag(x, 'sent'), status: tag(x, 'status'), msgType: tag(x, 'msgType'),
    references: tag(x, 'references'), event: tag(info, 'event'), headline: tag(info, 'headline'), description: tag(info, 'description'),
    instruction: tag(info, 'instruction'), severity: tag(info, 'severity'), urgency: tag(info, 'urgency'), certainty: tag(info, 'certainty'),
    onset: tag(info, 'onset') || tag(info, 'effective'), expires: tag(info, 'expires'), senderName: tag(info, 'senderName'),
    area: areas.map(a => tag(a, 'areaDesc')).filter(Boolean).join('; '),
    geocodes: areas.flatMap(a => blocks(a, 'geocode').map(g => tag(g, 'value'))).filter(Boolean),
  });
}
function fromAtomEntry(e) {   // NWS-style ATOM: the CAP fields are in the entry itself
  return norm({
    id: tag(e, 'identifier') || tag(e, 'id'), sent: tag(e, 'sent') || tag(e, 'published') || tag(e, 'updated'), status: tag(e, 'status') || 'Actual',
    msgType: tag(e, 'msgType') || 'Alert', event: tag(e, 'event'), headline: tag(e, 'headline') || tag(e, 'title'),
    description: tag(e, 'description') || tag(e, 'summary'), instruction: tag(e, 'instruction'), severity: tag(e, 'severity'),
    urgency: tag(e, 'urgency'), certainty: tag(e, 'certainty'), onset: tag(e, 'onset') || tag(e, 'effective'), expires: tag(e, 'expires'),
    area: tag(e, 'areaDesc'), geocodes: blocks(e, 'value').map(decode).map(s => s.trim()).filter(Boolean),
  });
}
function fromGeoJson(f) {
  const p = (f && f.properties) || {}, g = p.geocode || {};
  return norm({
    id: p.id || f.id, sender: p.sender, sent: p.sent, status: p.status, msgType: p.messageType,
    references: (p.references || []).map(r => r.identifier || r['@id'] || '').join(' '), event: p.event, headline: p.headline,
    description: p.description, instruction: p.instruction, severity: p.severity, urgency: p.urgency, certainty: p.certainty,
    onset: p.onset || p.effective, expires: p.ends || p.expires, senderName: p.senderName, area: p.areaDesc,
    geocodes: [...(g.SAME || []), ...(g.UGC || [])],
  });
}
function norm(a) {
  const s = v => String(v == null ? '' : v).replace(/\r/g, '').trim();
  const refs = s(a.references).split(/\s+/).filter(Boolean).map(r => { const p = r.split(','); return p.length >= 2 ? p[1] : p[0]; });
  return {
    id: s(a.id).slice(0, 300), sender: s(a.sender).slice(0, 200), sent: ms(a.sent) || Date.now(), status: s(a.status) || 'Actual',
    msgType: s(a.msgType) || 'Alert', references: refs, event: s(a.event).slice(0, 120) || 'Alert', headline: s(a.headline).slice(0, 400),
    description: s(a.description).slice(0, 4000), instruction: s(a.instruction).slice(0, 3000),
    severity: SEV[s(a.severity)] != null ? s(a.severity) : 'Unknown', urgency: s(a.urgency) || 'Unknown', certainty: s(a.certainty) || 'Unknown',
    onset: ms(a.onset), expires: ms(a.expires), senderName: s(a.senderName).slice(0, 200), area: s(a.area).slice(0, 1500),
    geocodes: (a.geocodes || []).map(s).slice(0, 400),
  };
}
// Any feed -> a list of alerts
function parseFeed(text) {
  const t = String(text || '').trim();
  if (t[0] === '{' || t[0] === '[') {
    const j = JSON.parse(t);
    const feats = Array.isArray(j) ? j : j.features || (j.properties ? [j] : []);
    return feats.map(fromGeoJson);
  }
  if (!t.startsWith('<')) throw new Error('that address didn’t return a CAP feed (XML or JSON)');
  const alerts = blocks(t, 'alert');
  if (alerts.length) return alerts.map(fromCapXml);
  const entries = blocks(t, 'entry');
  if (entries.length) return entries.map(fromAtomEntry);
  if (/<(?:[\w-]+:)?(feed|rss)\b/i.test(t)) return [];   // an empty feed: nothing active
  throw new Error('that address didn’t return CAP alerts');
}

// ---------------------------------------------------------------- pushed alerts (webhooks): CAP or the platform's own JSON
const CLEAR = /\b(cancel(l?ed)?|all[\s_-]*clear|clear(ed)?|end(ed)?|over|resolved?|deactivated?|closed?|lift(ed)?|expired?|inactive|stand[\s_-]*down)\b/i;
const TESTISH = /\b(test|exercise|drill|practice|system)\b/i;
function sevWord(v) {
  const t = String(v == null ? '' : v).trim();
  if (SEV[t] != null && t !== 'Unknown') return t;
  if (/extreme|critical|emergency|lockdown|life[\s-]*threat|evacuat/i.test(t)) return 'Extreme';
  if (/severe|high|urgent|warning|danger|shelter/i.test(t)) return 'Severe';
  if (/moderate|medium|elevated|watch|caution/i.test(t)) return 'Moderate';
  if (/minor|low|advisory|info|notice|routine/i.test(t)) return 'Minor';
  return '';
}
const getPath = (o, p) => String(p).split('.').reduce((v, k) => (v == null ? undefined : Array.isArray(v) && !/^\d+$/.test(k) ? (v[0] || {})[k] : v[k]), o);
const text = v => (v == null ? '' : typeof v === 'object' ? (Array.isArray(v) ? v.map(text).filter(Boolean).join('; ') : text(v.areaDesc || v.name || v.text || v.value || '')) : String(v));
// "headline=data.title, description=data.body" -> { headline: 'data.title', ... }
function fieldMap(s) {
  const m = {};
  for (const part of String(s || '').split(/[,\n]/)) { const [k, v] = part.split('=').map(x => (x || '').trim()); if (k && v) m[k.toLowerCase()] = v; }
  return m;
}
const NAMES = {
  id: ['identifier', 'id', 'alertId', 'alert_id', 'incidentId', 'incident_id', 'messageId', 'message_id', 'uuid', 'guid'],
  event: ['event', 'alertType', 'alert_type', 'eventType', 'event_type', 'type', 'category', 'template', 'templateName', 'scenario', 'name'],
  headline: ['headline', 'title', 'subject', 'summary', 'shortMessage', 'short_message'],
  description: ['description', 'message', 'body', 'text', 'content', 'details', 'longMessage', 'long_message', 'msg'],
  instruction: ['instruction', 'instructions', 'directions', 'whatToDo'],
  severity: ['severity', 'priority', 'level', 'urgencyLevel'],
  urgency: ['urgency'], certainty: ['certainty'],
  area: ['areaDesc', 'area', 'location', 'locations', 'site', 'sites', 'building', 'buildings', 'zone', 'campus', 'school', 'schools'],
  expires: ['expires', 'expiresAt', 'expires_at', 'expiration', 'endTime', 'end_time', 'endsAt', 'ends_at', 'ends'],
  sent: ['sent', 'timestamp', 'createdAt', 'created_at', 'sentAt', 'sent_at', 'time', 'date'],
  onset: ['onset', 'effective', 'startTime', 'start_time', 'startsAt'],
  status: ['status', 'state', 'alertStatus', 'alert_status', 'mode'],
  msgType: ['msgType', 'messageType', 'message_type', 'action', 'eventAction', 'event_action'],
  references: ['references', 'cancels', 'cancelId', 'cancel_id', 'originalId', 'original_id', 'parentId', 'parent_id'],
  sender: ['senderName', 'sender', 'from', 'organization', 'source'],
};
function fromJsonObject(o, fields) {
  // Look in the object itself, then in the usual wrappers ({ alert: {…} }, { data: {…} }, CAP-as-JSON's info / area)
  const scopes = [o];
  for (const w of ['alert', 'data', 'payload', 'event', 'notification', 'message', 'incident', 'body']) if (o[w] && typeof o[w] === 'object') scopes.push(Array.isArray(o[w]) ? o[w][0] || {} : o[w]);
  for (const sc of [...scopes]) if (sc.info) { const i = Array.isArray(sc.info) ? sc.info.find(x => /^en/i.test(x.language || 'en')) || sc.info[0] : sc.info; if (i) { scopes.push(i); if (i.area) scopes.push(Array.isArray(i.area) ? i.area[0] || {} : i.area); } }
  const map = fieldMap(fields);
  const get = k => {
    if (map[k]) { const v = getPath(o, map[k]); return v == null ? '' : v; }
    for (const sc of scopes) for (const n of NAMES[k]) if (sc[n] != null && sc[n] !== '' && (typeof sc[n] !== 'object' || k === 'area' || k === 'references')) return sc[n];
    return '';
  };
  const statusRaw = text(get('status')), typeRaw = text(get('msgType')), refs = get('references');
  const capStatus = ['Actual', 'Exercise', 'System', 'Test', 'Draft'].find(x => x.toLowerCase() === statusRaw.toLowerCase());
  const capType = ['Alert', 'Update', 'Cancel', 'Ack', 'Error'].find(x => x.toLowerCase() === typeRaw.toLowerCase());
  const event = text(get('event')), headline = text(get('headline'));
  return norm({
    id: text(get('id')), sender: text(get('sender')), sent: text(get('sent')), onset: text(get('onset')), expires: text(get('expires')),
    status: capStatus || (TESTISH.test(statusRaw) || /^\s*(\[?test\]?|test:)/i.test(headline) ? 'Test' : 'Actual'),
    msgType: capType || (CLEAR.test(typeRaw) || CLEAR.test(statusRaw) || /^\s*(all[\s-]*clear|cancel)/i.test(event + ' ' + headline) ? 'Cancel' : 'Alert'),
    references: Array.isArray(refs) ? refs.map(text).join(' ') : text(refs), event: event || headline, headline: event ? headline : '',
    description: text(get('description')), instruction: text(get('instruction')), severity: sevWord(text(get('severity'))),
    urgency: text(get('urgency')), certainty: text(get('certainty')), area: text(get('area')), senderName: text(get('sender')),
  });
}
// Body of a push -> alerts. Throws when nothing in it looks like an alert.
function parsePush(body, contentType, fields) {
  let t = String(body || '').trim();
  if (!t) throw new Error('the message was empty');
  if (/x-www-form-urlencoded/i.test(contentType || '') || (!/^[<{\[]/.test(t) && /^[\w.\-\[\]%]+=/.test(t))) {
    const f = Object.fromEntries(new URLSearchParams(t));
    const inner = Object.values(f).find(v => /^\s*[<{\[]/.test(v));                 // e.g. payload={...} or cap=<alert>…
    if (inner && Object.keys(f).length <= 3) t = inner.trim(); else return [fromJsonObject(f, fields)];
  }
  if (t[0] === '<') {
    const alerts = blocks(t, 'alert');
    if (alerts.length) return alerts.map(fromCapXml);
    const entries = blocks(t, 'entry');
    if (entries.length) return entries.map(fromAtomEntry);
    throw new Error('the XML had no CAP <alert>');
  }
  if (t[0] !== '{' && t[0] !== '[') throw new Error('the message wasn’t CAP XML, JSON or form fields');
  const j = JSON.parse(t);
  const list = Array.isArray(j) ? j : j.features ? j.features : [j];
  return list.flatMap(o => {
    if (!o || typeof o !== 'object') return [];
    const cap = Object.values(o).find(v => typeof v === 'string' && /<(?:[\w-]+:)?alert[\s>]/.test(v));   // CAP XML inside a JSON field
    if (cap && !fieldMap(fields).event) return blocks(cap, 'alert').map(fromCapXml);
    if (o.type === 'Feature' && o.properties) return [fromGeoJson(o)];
    return [fromJsonObject(o, fields)];
  });
}

// ---------------------------------------------------------------- polling and what screens see
function nwsUrl(area) {
  const a = String(area || '').trim().toUpperCase().replace(/\s+/g, '');
  const base = 'https://api.weather.gov/alerts/active?status=actual&';
  if (/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(a)) return base + 'point=' + a.split(',').map(n => (+n).toFixed(4)).join(',');
  if (/^[A-Z]{2}(,[A-Z]{2})*$/.test(a)) return base + 'area=' + a;
  if (/^[A-Z]{2}[CZ]\d{3}(,[A-Z]{2}[CZ]\d{3})*$/.test(a)) return base + 'zone=' + a;
  return '';
}
function sourceUrl(src) { return src.kind === 'nws' ? nwsUrl(src.area) : src.kind === 'webhook' ? '' : String(src.url || '').trim(); }
const matchWords = src => String(src.match || '').split(',').map(w => w.trim().toLowerCase()).filter(Boolean);
const inArea = (a, words) => !words.length || words.some(w => (a.area + ' ' + a.geocodes.join(' ')).toLowerCase().includes(w));

function createCap(o) {
  // o: { config: () => content.alerts, fetchWithTimeout, log, store: { load(), save(obj) } (pushed alerts, optional) }
  const state = new Map();   // source key -> { at, ok, error, alerts }
  let test = null;           // a test alert from the content area
  const key = s => s.kind === 'webhook' ? 'webhook|' + s.token : s.kind + '|' + sourceUrl(s) + '|' + (s.match || '');
  const isPush = k => k.startsWith('webhook|');
  // Pushed alerts survive a restart
  try { for (const [k, v] of Object.entries((o.store && o.store.load()) || {})) if (isPush(k) && v && Array.isArray(v.alerts)) state.set(k, { at: +v.at || 0, ok: v.at ? true : null, error: '', note: String(v.note || ''), alerts: v.alerts }); } catch { /* none yet */ }
  function savePushed() {
    if (!o.store) return;
    const out = {}; for (const [k, v] of state) if (isPush(k)) out[k] = { at: v.at, note: v.note, alerts: v.alerts };
    try { o.store.save(out); } catch (e) { o.log(`Signage alerts: couldn’t save pushed alerts: ${e.message}`); }
  }

  async function fetchOne(src) {
    const u = sourceUrl(src);
    if (!u) throw new Error(src.kind === 'nws' ? 'enter a state (TN), NWS zone/county codes (TNZ062, TNC001) or a point (36.10,-84.13)' : 'enter the feed’s address');
    const r = await o.fetchWithTimeout(u, { headers: { 'User-Agent': UA, Accept: 'application/geo+json, application/cap+xml, application/atom+xml, application/xml, text/xml, */*' } }, 15000);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const text = await r.text();
    if (text.length > 8e6) throw new Error('the feed is too large (over 8 MB)');
    const words = matchWords(src);
    return parseFeed(text).filter(a => inArea(a, words));
  }

  let busy = false;
  async function poll(force) {
    const c = o.config();
    const want = new Set(c.enabled ? c.sources.map(key) : c.sources.filter(s => s.kind === 'webhook').map(key));
    let gone = false;
    for (const k of [...state.keys()]) if (!want.has(k)) { state.delete(k); gone = gone || isPush(k); }   // (pushed alerts are kept while alerts are off)
    if (gone) savePushed();
    if (!c.enabled || busy) return;
    busy = true;
    try {
      for (const src of c.sources) {
        if (src.kind === 'webhook') continue;   // nothing to fetch: the platform pushes
        const k = key(src), st = state.get(k) || { at: 0, ok: null, error: '', alerts: [] };
        if (!force && Date.now() - st.at < c.pollSeconds * 1000) continue;
        st.at = Date.now(); state.set(k, st);
        try {
          const list = await fetchOne(src), before = new Set(st.alerts.map(a => a.id));
          st.alerts = list.map(a => ({ ...a, source: src.name || (src.kind === 'nws' ? 'National Weather Service' : 'CAP feed') }));
          for (const a of visible(st.alerts)) if (!before.has(a.id)) o.log(`Signage alert: ${a.event} (${a.severity}) ${a.area ? '— ' + a.area.slice(0, 80) : ''}`);
          if (st.ok === false) o.log(`Signage alerts: "${src.name || k}" working again`);
          st.ok = true; st.error = '';
        } catch (e) {
          if (st.error !== e.message) o.log(`Signage alerts: "${src.name || sourceUrl(src) || src.kind}": ${e.message}`);
          st.ok = false; st.error = e.message;   // keep the last good list until it expires
        }
      }
    } finally { busy = false; }
  }
  setInterval(() => poll(false).catch(() => {}), 15e3);
  setTimeout(() => poll(true).catch(() => {}), 4000);

  // A push from an alerting platform (signage.js has checked the webhook's secret)
  function receive(src, body, contentType) {
    const k = key(src), st = state.get(k) || { at: 0, ok: null, error: '', note: '', alerts: [] }, now = Date.now();
    state.set(k, st);
    let list;
    try { list = parsePush(body, contentType, src.fields); }
    catch (e) { st.at = now; st.note = 'Couldn’t read the last message: ' + e.message; savePushed(); o.log(`Signage alerts: webhook "${src.name || 'webhook'}": ${e.message}`); return { ok: false, error: e.message }; }
    const words = matchWords(src), name = src.name || 'Alert system';
    const only = String(src.only || '').split(',').map(w => w.trim().toLowerCase()).filter(Boolean);
    let added = 0, cleared = 0, tests = 0, elsewhere = 0, skipped = 0;
    for (const a of list) {
      if (a.status === 'Test' || a.status === 'Exercise' || a.status === 'System') {
        if (!src.tests) { tests++; continue; }
        a.status = 'Actual'; a.pushTest = true;
      }
      if (a.status === 'Draft' || a.msgType === 'Ack' || a.msgType === 'Error') continue;
      if (a.msgType === 'Cancel' || a.msgType === 'Update') {
        // CAP: it names what it replaces. The platform's own "all clear": the alert with its id, or everything from this webhook
        const refs = new Set(a.references);
        if (a.msgType === 'Cancel' && !refs.size) { if (a.id && st.alerts.some(x => x.id === a.id)) refs.add(a.id); else st.alerts.forEach(x => refs.add(x.id)); }
        const gone = x => refs.has(x.id);
        const before = st.alerts.length; st.alerts = st.alerts.filter(x => !gone(x)); cleared += before - st.alerts.length;
        if (a.msgType === 'Cancel') continue;
        a.references = [];
      }
      if (!inArea(a, words)) { elsewhere++; continue; }
      if (only.length && !only.includes(a.event.toLowerCase())) { skipped++; continue; }   // e.g. silent alert types
      if (!a.id) a.id = 'push-' + now.toString(36) + '-' + added;
      if (SEV[a.severity] == null || a.severity === 'Unknown') a.severity = src.severity || 'Severe';
      if (a.urgency === 'Unknown') a.urgency = 'Immediate';
      // No end given: show it for a while
      if (!a.expires || a.expires <= now) a.expires = now + (src.minutes || 60) * 60e3;
      a.sent = Math.min(a.sent || now, now);
      a.source = name;
      st.alerts = st.alerts.filter(x => x.id !== a.id).concat(a);
      added++;
      if (visible([a]).length) o.log(`Signage alert (pushed by ${name}): ${a.event} (${a.severity})${a.area ? ' — ' + a.area.slice(0, 80) : ''}`);
    }
    st.alerts = st.alerts.filter(x => x.expires > now).slice(-50);
    st.at = now; st.ok = true; st.error = '';
    st.note = [added && `${added} alert${added === 1 ? '' : 's'}`, cleared && `${cleared} taken down (all clear)`,
      tests && `${tests} test message${tests === 1 ? '' : 's'} not shown (turn on “Show test messages”)`,
      elsewhere && `${elsewhere} for other areas`, skipped && `${skipped} of a type not in “Only these alert types”`].filter(Boolean).join(', ') || 'nothing to show in it';
    if (cleared) o.log(`Signage alerts: ${name}: ${cleared} alert${cleared === 1 ? '' : 's'} taken down`);
    if (tests && !added && !cleared) o.log(`Signage alerts: ${name}: test message received (not shown)`);
    savePushed();
    return { ok: true, received: list.length, added, cleared, tests, showing: visible(st.alerts).length };
  }
  function clearPushed(src) { const st = state.get(key(src)); if (st) { st.alerts = []; st.note = 'Taken down from the content area'; savePushed(); } }

  // The alerts to show, most serious first
  function visible(list) {
    const c = o.config(), now = Date.now();
    const ignore = String(c.ignore || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    const gone = new Set();
    for (const a of list) if (a.msgType === 'Cancel' || a.msgType === 'Update') a.references.forEach(r => gone.add(r));
    return list.filter(a => a.status === 'Actual' && a.msgType !== 'Cancel' && a.msgType !== 'Ack' && a.msgType !== 'Error' && !gone.has(a.id) &&
        (a.expires ? a.expires > now : now - a.sent < 6 * 3600e3) && SEV[a.severity] >= SEV[c.minSeverity] && !ignore.includes(a.event.toLowerCase()));
  }
  function takesOver(a) {
    const c = o.config(), always = String(c.always || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (always.includes(a.event.toLowerCase())) return true;
    if (c.takeover === 'off') return false;
    if (c.takeover === 'extreme') return a.severity === 'Extreme';
    if (c.takeover === 'severe') return SEV[a.severity] >= 3;
    return SEV[a.severity] >= 3 && a.urgency === 'Immediate';   // "now": severe or extreme, happening now (warnings)
  }
  function forScreens() {
    const c = o.config();
    let list = [];
    if (c.enabled) { const seen = new Set(); for (const st of state.values()) for (const a of visible(st.alerts)) if (!seen.has(a.id)) { seen.add(a.id); list.push(a); } }
    if (test && test.until > Date.now()) list.unshift(test.alert); else test = null;
    list.sort((a, b) => (a.test ? -1 : 0) - (b.test ? -1 : 0) || SEV[b.severity] - SEV[a.severity] || b.sent - a.sent);
    return list.slice(0, 20).map(a => ({ id: a.id, event: a.event, headline: a.headline, description: a.description, instruction: a.instruction,
      severity: a.severity, urgency: a.urgency, certainty: a.certainty, onset: a.onset, expires: a.expires, sent: a.sent, area: a.area,
      sender: a.senderName || a.source || '', takeover: a.test ? !!a.testTakeover : takesOver(a), test: !!a.test || !!a.pushTest }));
  }
  function status() {
    const c = o.config();
    return c.sources.map(s => { const st = state.get(key(s)); return { ok: st ? st.ok : null, error: st ? st.error : '', note: st && st.note || '', count: st ? visible(st.alerts).length : 0, all: st ? st.alerts.length : 0, at: st ? st.at : 0 }; });
  }
  async function testSource(src) {
    if (src.kind === 'webhook') {
      const st = state.get(key(src));
      return st && st.at ? { ok: true, message: `Last message ${new Date(st.at).toLocaleString()}: ${st.note}; ${visible(st.alerts).length} showing` }
        : { ok: false, message: 'Nothing received yet. Send a test from the alerting platform (and save here first).' };
    }
    try {
      const list = await fetchOne(src), vis = visible(list.map(a => a));
      const first = list.filter(a => a.status === 'Actual' && a.msgType !== 'Cancel')[0];
      return { ok: true, message: `Works: ${list.length} alert${list.length === 1 ? '' : 's'} in the feed right now` +
        (list.length ? `, ${vis.length} at or above your level` + (first ? ` (e.g. ${first.event}${first.area ? ' — ' + first.area.slice(0, 60) : ''})` : '') : ' (nothing active is normal)') };
    } catch (e) { return { ok: false, message: 'Couldn’t read it: ' + e.message }; }
  }
  function sendTest(seconds, takeover) {
    const now = Date.now(), secs = Math.max(10, Math.min(600, Number(seconds) || 120));
    test = { until: now + secs * 1000, alert: { ...norm({ id: 'test-' + now, event: 'Test alert', severity: takeover ? 'Extreme' : 'Moderate', urgency: 'Immediate',
      headline: 'This is a test of the alert display. No action is needed.', instruction: 'If this were a real alert, instructions would appear here.',
      area: 'This building', expires: new Date(now + secs * 1000).toISOString(), senderName: 'Signage test' }), test: true, testTakeover: !!takeover } };
    o.log(`Signage alerts: test alert sent to screens for ${secs} s`);
  }
  function clearTest() { test = null; }
  return { poll, forScreens, status, testSource, sendTest, clearTest, receive, clearPushed };
}

module.exports = { createCap, parseFeed, parsePush, nwsUrl, SEV };
