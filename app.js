/* Vessel Doors — door-to-door map CRM
   Data: Supabase (shared) or localStorage (demo mode, when config.js has no keys). */
(() => {
'use strict';

const CFG = window.VESSEL_CONFIG || {};
const ARRIVED_BY_LINK = /access_token=|type=(invite|magiclink|recovery)/.test(location.hash);
const STATUSES = [
  { k: 'no_answer',      label: 'No Answer',      color: '#8a94a6' },
  { k: 'not_interested', label: 'Not Interested', color: '#e5484d' },
  { k: 'callback',       label: 'Callback',       color: '#f5a524' },
  { k: 'appointment',    label: 'Appt Set',       color: '#3e7bfa' },
  { k: 'sold',           label: 'Sold',           color: '#30a46c' },
  { k: 'dnk',            label: 'Do Not Knock',   color: '#1c1c1c' },
];
const ST = Object.fromEntries(STATUSES.map(s => [s.k, s]));
const DUP_METERS = 12;
const QUICK_SAVE = ['no_answer', 'not_interested', 'dnk'];

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------- data stores ---------------- */
function demoStore() {
  const K = { d: 'vd_doors', v: 'vd_visits' };
  const read = k => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch { return []; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const me = { email: 'demo@local', display_name: 'You (demo)', is_admin: true };
  let listeners = [];
  const emit = () => listeners.forEach(f => f());
  return {
    demo: true,
    async session() { return true; },
    async me() { return me; },
    async team() { return [me]; },
    async doors() { return read(K.d); },
    async visits(sinceIso) { return read(K.v).filter(v => !sinceIso || v.created_at >= sinceIso); },
    async doorVisits(id) { return read(K.v).filter(v => v.door_id === id).sort((a, b) => b.created_at.localeCompare(a.created_at)); },
    async saveDoor(door, visit) {
      const doors = read(K.d); const now = new Date().toISOString();
      let row;
      if (door.id) {
        const i = doors.findIndex(d => d.id === door.id);
        row = { ...doors[i], ...door, updated_at: now, updated_by: me.email };
        doors[i] = row;
      } else {
        row = { ...door, id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()), created_by: me.email, created_at: now, updated_at: now };
        doors.push(row);
      }
      write(K.d, doors);
      if (visit) { const vs = read(K.v); vs.push({ id: String(Date.now()), door_id: row.id, rep: me.email, created_at: now, ...visit }); write(K.v, vs); }
      emit(); return row;
    },
    async deleteDoor(id) { write(K.d, read(K.d).filter(d => d.id !== id)); write(K.v, read(K.v).filter(v => v.door_id !== id)); emit(); },
    subscribe(f) { listeners.push(f); },
    async signOut() {},
  };
}

function supaStore() {
  const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
  let email = null;
  const must = ({ data, error }) => { if (error) throw error; return data; };
  return {
    demo: false,
    async session() { const { data } = await sb.auth.getSession(); email = data.session?.user?.email || null; return !!email; },
    async signIn(e, pw) { must(await sb.auth.signInWithPassword({ email: e.trim(), password: pw })); return this.session(); },
    async setPassword(pw) { must(await sb.auth.updateUser({ password: pw })); },
    async sendLink(e) { must(await sb.auth.signInWithOtp({ email: e.trim(), options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname } })); },
    async signOut() { await sb.auth.signOut(); },
    async me() { const r = must(await sb.from('team_members').select('*').ilike('email', email).maybeSingle()); return r; },
    async team() { return must(await sb.from('team_members').select('*')); },
    async doors() {
      const out = []; let from = 0;
      for (;;) { const page = must(await sb.from('doors').select('*').order('updated_at', { ascending: false }).range(from, from + 999)); out.push(...page); if (page.length < 1000) break; from += 1000; }
      return out;
    },
    async visits(sinceIso) { let q = sb.from('visits').select('id,door_id,status,rep,created_at').order('created_at', { ascending: false }).limit(10000); if (sinceIso) q = q.gte('created_at', sinceIso); return must(await q); },
    async doorVisits(id) { return must(await sb.from('visits').select('*').eq('door_id', id).order('created_at', { ascending: false })); },
    async saveDoor(door, visit) {
      const { id, ...fields } = door;
      const row = id ? must(await sb.from('doors').update(fields).eq('id', id).select().single())
                     : must(await sb.from('doors').insert(fields).select().single());
      if (visit) must(await sb.from('visits').insert({ door_id: row.id, ...visit }));
      return row;
    },
    async deleteDoor(id) { must(await sb.from('doors').delete().eq('id', id)); },
    async water() {
      const { data, error } = await sb.functions.invoke('water', { body: {} });
      if (error) throw new Error('Could not load water reports');
      if (data?.error) throw new Error(data.error);
      return data;
    },
    async wave(action, body = {}) {
      const { data, error } = await sb.functions.invoke('wave', { body: { action, ...body } });
      if (error) {
        let msg = error.message;
        try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch {}
        throw new Error(msg);
      }
      if (data?.error) throw new Error(data.error);
      return data;
    },
    subscribe(f) {
      sb.channel('vessel-doors')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'doors' }, f)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'visits' }, f)
        .subscribe();
    },
  };
}

const store = (CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && window.supabase) ? supaStore() : demoStore();

/* ---------------- state ---------------- */
let me = null, team = [], doors = [], map = null, layer = null, markers = new Map();
let gpsAcc = null, autoAddr = '', movingPin = false, paintStatus = () => {}, pendingQuote = null;
let editing = null, editStatus = 'no_answer', meMarker = null, meCircle = null, watchId = null, firstFix = true;
const filt = { statuses: new Set(STATUSES.map(s => s.k)), who: 'all', days: 'all' };
let listMode = 'follow', statRange = 'today';

const nameOf = email => { const t = team.find(m => (m.email || '').toLowerCase() === (email || '').toLowerCase()); return t ? t.display_name : (email || '').split('@')[0] || 'Unknown'; };
const toast = (msg, ms = 2600) => { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => t.hidden = true, ms); };
const fmt = iso => iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const fmtDay = iso => iso ? new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';
const meters = (a, b) => { const R = 6371000, r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r; const x = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
const startOfDay = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const isMine = d => (d.created_by || '').toLowerCase() === (me?.email || '').toLowerCase() || (d.updated_by || '').toLowerCase() === (me?.email || '').toLowerCase();
const usd = n => n == null || isNaN(n) ? '—' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const INV_LABEL = { DRAFT: 'Draft', SAVED: 'Not sent', SENT: 'Sent', VIEWED: 'Viewed', UNPAID: 'Unpaid', PARTIAL: 'Partly paid', PAID: 'Paid', OVERPAID: 'Paid', OVERDUE: 'Overdue' };
const toLocalInput = iso => { if (!iso) return ''; const d = new Date(iso); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

/* ---------------- boot ---------------- */
async function boot() {
  if (store.demo) { $('#demoBar').hidden = false; return enter(); }
  try { if (await store.session()) return enter(); } catch (e) { console.warn(e); }
  showLogin();
}

function showLogin(msg) {
  $('#app').hidden = true; $('#login').hidden = false; $('#loginMsg').textContent = msg || '';
}

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('#loginMsg'); msg.classList.remove('ok'); msg.textContent = '';
  if (!$('#loginPw').value) { msg.textContent = 'Enter your password, or tap "Email me a link".'; return; }
  const b = e.target.querySelector('button[type=submit]'); b.disabled = true;
  try { await store.signIn($('#loginEmail').value, $('#loginPw').value); await enter(); }
  catch (err) { msg.textContent = /invalid login/i.test(err.message || '') ? 'Wrong email or password. No password yet? Use the email link.' : (err.message || 'Sign-in failed'); }
  finally { b.disabled = false; }
});
$('#linkBtn').addEventListener('click', async () => {
  const msg = $('#loginMsg'); msg.classList.remove('ok'); msg.textContent = '';
  const em = $('#loginEmail').value.trim(); if (!em) { msg.textContent = 'Enter your email first.'; return; }
  const b = $('#linkBtn'); b.disabled = true;
  try { await store.sendLink(em); msg.classList.add('ok'); msg.textContent = 'Check your email and tap the link on this phone.'; }
  catch (err) {
    const m = err.message || '';
    msg.textContent = /rate limit/i.test(m) ? 'Too many emails sent this hour. Try again in up to an hour, or sign in with a password.'
      : /signups not allowed|not found/i.test(m) ? 'This email is not set up yet. Ask Tobin.' : (m || 'Could not send the link');
  } finally { b.disabled = false; }
});
const openPw = () => { $('#pwNew').value = ''; $('#pwMsg').textContent = ''; $('#pwDlg').hidden = false; };
$('#setPwBtn').onclick = openPw;
$('#pwSkip').onclick = () => $('#pwDlg').hidden = true;
$('#pwForm').addEventListener('submit', async e => {
  e.preventDefault(); const pw = $('#pwNew').value;
  if (pw.length < 8) { $('#pwMsg').textContent = 'At least 8 characters.'; return; }
  try { await store.setPassword(pw); $('#pwDlg').hidden = true; toast('Password saved. Use it to sign in on any phone.'); }
  catch (err) { $('#pwMsg').textContent = err.message || 'Could not save password'; }
});

async function enter() {
  try { me = await store.me(); } catch (e) { me = null; }
  if (!me) { await store.signOut?.(); return showLogin('This email is not on the team list. Ask Tobin to add you.'); }
  $('#login').hidden = true; $('#app').hidden = false;
  $('#meName').textContent = `Signed in as ${me.display_name}`;
  $('#signOut').hidden = store.demo; $('#setPwBtn').hidden = store.demo;
  if (ARRIVED_BY_LINK && !store.demo) setTimeout(openPw, 600);
  try { team = await store.team(); } catch { team = [me]; }
  if (!map) initMap();
  if (store.water) { setWaterChip(null, 'Water report'); loadWater().catch(() => {}); }
  try { if (!localStorage.getItem('vd_hold_tip')) { setTimeout(() => toast('Tip: press and hold on a house to log it', 4000), 1500); localStorage.setItem('vd_hold_tip', '1'); } } catch {}
  await reload();
  let t; store.subscribe(() => { clearTimeout(t); t = setTimeout(reload, 400); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reload(); });
}

async function reload() {
  try { doors = await store.doors(); } catch (e) { toast('Could not load doors: ' + (e.message || e)); return; }
  drawPins(); renderList(); updateBadge();
  if (!$('#view-stats').hidden) renderStats();
}

/* ---------------- map ---------------- */
function initMap() {
  map = L.map('map', { zoomControl: false, attributionControl: true }).setView(CFG.HOME || [32.9343, -97.0781], 16);
  const street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' });
  const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery &copy; Esri' });
  street.addTo(map);
  if (CFG.SATELLITE) {
    const lb = $('#layerBtn'); lb.hidden = false; let onSat = false;
    lb.onclick = () => { onSat = !onSat; if (onSat) { map.removeLayer(street); sat.addTo(map); lb.textContent = 'Street'; } else { map.removeLayer(sat); street.addTo(map); lb.textContent = 'Satellite'; } };
  }
  map.createPane('doors'); map.getPane('doors').style.zIndex = 650;
  layer = L.layerGroup().addTo(map);
  map.on('contextmenu', e => openHold(e.latlng, null));
  map.on('click movestart zoomstart', () => { if (Date.now() - holdOpenedAt > 450) closeHold(); });
  $('#legend').innerHTML = STATUSES.map(s => `<span><i class="dot" style="background:${s.color}"></i>${esc(s.label)}</span>`).join('');
  locate(true);
}

function passes(d) {
  if (!filt.statuses.has(d.status)) return false;
  if (filt.who === 'mine' && !isMine(d)) return false;
  if (filt.days !== 'all') {
    const cut = filt.days === '1' ? startOfDay() : new Date(Date.now() - (+filt.days) * 864e5);
    if (new Date(d.updated_at) < cut) return false;
  }
  return true;
}

function drawPins() {
  layer.clearLayers(); markers.clear();
  for (const d of doors) {
    if (!passes(d)) continue;
    const s = ST[d.status] || ST.no_answer;
    const big = d.status === 'sold' || d.status === 'appointment';
    const m = L.circleMarker([d.lat, d.lng], { pane: 'doors', radius: big ? 11 : 9, color: '#fff', weight: 2.5, fillColor: s.color, fillOpacity: 1 });
    m.on('click', () => openDoor(d));
    m.on('contextmenu', e => { L.DomEvent.stopPropagation(e); L.DomEvent.preventDefault(e.originalEvent || e); openHold(e.latlng, d); });
    m.addTo(layer); markers.set(d.id, m);
  }
  const n = (filt.statuses.size < STATUSES.length ? 1 : 0) + (filt.who !== 'all' ? 1 : 0) + (filt.days !== 'all' ? 1 : 0);
  $('#filterCount').textContent = n ? String(n) : '';
}

function locate(quiet) {
  if (!navigator.geolocation) { if (!quiet) toast('This browser cannot share location'); return; }
  if (watchId !== null) { if (meMarker) map.setView(meMarker.getLatLng(), Math.max(map.getZoom(), 17)); return; }
  firstFix = true;
  watchId = navigator.geolocation.watchPosition(p => {
    const ll = [p.coords.latitude, p.coords.longitude]; gpsAcc = p.coords.accuracy;
    if (!meMarker) {
      meMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [16, 16] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
      meCircle = L.circle(ll, { radius: p.coords.accuracy, color: '#2a7ef5', weight: 1, fillOpacity: .08, interactive: false }).addTo(map);
    } else { meMarker.setLatLng(ll); meCircle.setLatLng(ll).setRadius(p.coords.accuracy); }
    $('#locateBtn').classList.add('live');
    if (firstFix) { firstFix = false; map.setView(ll, 18); }
    if (store.water) cityForLocation(ll[0], ll[1]);
  }, err => {
    watchId !== null && navigator.geolocation.clearWatch(watchId); watchId = null;
    if (!quiet) toast(err.code === 1 ? 'Location is blocked — allow it in your phone settings for this site' : 'Could not get your location');
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
}
$('#locateBtn').onclick = () => locate(false);

/* add-door flow: crosshair at map center, tap "Drop pin here" */
const MAX_ACC = 35; // metres; fuzzier than this and we ask the rep to place the pin
const freshFix = () => new Promise(res => {
  if (!navigator.geolocation) return res(null);
  navigator.geolocation.getCurrentPosition(p => {
    const ll = [p.coords.latitude, p.coords.longitude]; gpsAcc = p.coords.accuracy;
    if (meMarker) { meMarker.setLatLng(ll); meCircle.setLatLng(ll).setRadius(gpsAcc); }
    res(ll);
  }, () => res(null), { enableHighAccuracy: true, maximumAge: 3000, timeout: 2500 });
});
$('#addBtn').onclick = async () => {
  const b = $('#addBtn'); if (b.disabled) return; b.disabled = true;
  try { if (meMarker) await freshFix(); } finally { b.disabled = false; }
  if (!meMarker || gpsAcc == null || gpsAcc > MAX_ACC) {
    if (!meMarker) locate(true);
    toast(meMarker ? `GPS is fuzzy right now (±${Math.round(gpsAcc)} m) — place the pin yourself` : 'Waiting on GPS — place the pin or type the address', 3500);
    $('#addChoice').hidden = false; $('.fabs').hidden = true; return;
  }
  const ll = meMarker.getLatLng(); const here = { lat: ll.lat, lng: ll.lng };
  map.setView(ll, Math.max(map.getZoom(), 18));
  const near = doors.map(d => ({ d, m: meters(here, { lat: d.lat, lng: d.lng }) })).filter(x => x.m < DUP_METERS).sort((a, b) => a.m - b.m)[0];
  if (near) { toast('Already logged — tap a status to log this knock'); return openDoor(near.d); }
  openDoor({ lat: here.lat, lng: here.lng, status: null, address: '' });
  reverseGeocode(here.lat, here.lng);
};
$('#choiceCancel').onclick = () => { $('#addChoice').hidden = true; $('.fabs').hidden = false; };
$('#choiceType').onclick = () => {
  $('#addChoice').hidden = true; $('.fabs').hidden = false;
  openDoor({ status: 'no_answer', address: '', lat: null, lng: null });
  $('#fAddress').placeholder = 'Type the address'; $('#fMeta').textContent = "New door — it goes on the map when you save";
  setTimeout(() => $('#fAddress').focus(), 50);
};
$('#choicePin').onclick = () => { movingPin = false; $('#addChoice').hidden = true; $('#crosshair').hidden = false; $('#dropBar').hidden = false; $('.fabs').hidden = true; if (meMarker && firstFix === false) map.panTo(meMarker.getLatLng()); };
const endDrop = () => { $('#crosshair').hidden = true; $('#dropBar').hidden = true; $('.fabs').hidden = false; };
const reshowSheet = () => { $('#sheet').hidden = false; $('#sheetBack').hidden = false; };
$('#dropCancel').onclick = () => { endDrop(); if (movingPin) { movingPin = false; reshowSheet(); } };
$('#dropHere').onclick = () => {
  const c = map.getCenter(); endDrop();
  if (movingPin && editing) {
    movingPin = false; editing.lat = c.lat; editing.lng = c.lng; reshowSheet();
    if (!$('#fAddress').value || $('#fAddress').value === autoAddr) { $('#fAddress').value = ''; reverseGeocode(c.lat, c.lng); }
    return;
  }
  const near = doors.map(d => ({ d, m: meters(c, { lat: d.lat, lng: d.lng }) })).filter(x => x.m < DUP_METERS).sort((a, b) => a.m - b.m)[0];
  if (near) { toast('A door is already logged here — opened it'); return openDoor(near.d); }
  openDoor({ lat: c.lat, lng: c.lng, status: 'no_answer', address: '' });
  reverseGeocode(c.lat, c.lng);
};

async function geocode(q) {
  if (!/\b(tx|texas)\b/i.test(q)) q += ', TX';
  const u = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=us&viewbox=-97.9,33.5,-96.2,32.3&q=${encodeURIComponent(q)}`;
  const r = await fetch(u, { headers: { 'Accept-Language': 'en' } });
  const j = await r.json();
  return j && j[0] ? { lat: +j[0].lat, lng: +j[0].lon } : null;
}

async function reverseGeocode(lat, lng) {
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat}&lon=${lng}`, { headers: { 'Accept-Language': 'en' } });
    const j = await r.json(); const a = j.address || {};
    const line = [[a.house_number, a.road].filter(Boolean).join(' '), a.city || a.town || a.village || a.suburb].filter(Boolean).join(', ');
    const inp = $('#fAddress');
    if (editing && !editing.id && !inp.value) { inp.value = line || ''; autoAddr = line || ''; }
    if (!line) inp.placeholder = 'Type the address';
  } catch { $('#fAddress').placeholder = 'Type the address'; }
}


/* ---------------- Press-and-hold on a house ---------------- */
let holdAt = null, holdDoor = null, holdPing = null, holdOpenedAt = 0;
function closeHold() { $('#holdMenu').hidden = true; if (holdPing) { holdPing.remove(); holdPing = null; } holdAt = null; holdDoor = null; }
function openHold(latlng, door) {
  if (!map || $('#crosshair').hidden === false) return;
  closeHold();
  if (!door) {
    const near = doors.map(d => ({ d, m: meters(latlng, { lat: d.lat, lng: d.lng }) })).filter(x => x.m < DUP_METERS).sort((a, b) => a.m - b.m)[0];
    door = near ? near.d : null;
  }
  holdDoor = door; holdAt = door ? L.latLng(door.lat, door.lng) : latlng; holdOpenedAt = Date.now();
  if (!door) holdPing = L.marker(holdAt, { icon: L.divIcon({ className: '', html: '<div class="hold-ping"></div>', iconSize: [22, 22] }), interactive: false }).addTo(map);
  try { navigator.vibrate && navigator.vibrate(15); } catch {}
  $('#holdTitle').textContent = door ? (door.address || 'Logged door') + ' · ' + (ST[door.status]?.label || '') : 'New door — finding address…';
  $('#holdGrid').innerHTML = STATUSES.map(s => `<button type="button" data-k="${s.k}" class="${door && door.status === s.k ? 'cur' : ''}"><i class="dot" style="background:${s.color}"></i>${esc(s.label)}</button>`).join('');
  // place the menu near the finger, kept inside the map
  const p = map.latLngToContainerPoint(holdAt), box = $('#view-map').getBoundingClientRect(), menu = $('#holdMenu');
  menu.hidden = false;
  const w = menu.offsetWidth, h = menu.offsetHeight;
  let x = p.x - w / 2, y = p.y - h - 22; if (y < 64) y = p.y + 22;
  x = Math.max(8, Math.min(box.width - w - 8, x)); y = Math.max(8, Math.min(box.height - h - 8, y));
  menu.style.left = x + 'px'; menu.style.top = y + 'px';
  if (!door) holdAddress(holdAt);
}
let holdAddrLine = '';
async function holdAddress(ll) {
  holdAddrLine = '';
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${ll.lat}&lon=${ll.lng}`, { headers: { 'Accept-Language': 'en' } });
    const a = (await r.json()).address || {};
    const line = [[a.house_number, a.road].filter(Boolean).join(' '), a.city || a.town || a.village || a.suburb].filter(Boolean).join(', ');
    if (holdAt && holdAt.equals(ll)) { holdAddrLine = line; $('#holdTitle').textContent = line || 'New door'; }
    return line;
  } catch { if (holdAt && holdAt.equals(ll)) $('#holdTitle').textContent = 'New door'; return ''; }
}
$('#holdGrid').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b || !holdAt) return;
  const k = b.dataset.k, door = holdDoor, at = holdAt, addr = holdAddrLine;
  closeHold();
  if (!QUICK_SAVE.includes(k)) {
    // Callback / Appt / Sold need a name and phone — open the full card with the status already picked
    await openDoor(door ? door : { lat: at.lat, lng: at.lng, status: null, address: addr });
    if (!door && !addr) reverseGeocode(at.lat, at.lng);
    editStatus = k; paintStatus(); renderInvBox(); setTimeout(() => $('#fName').focus(), 60);
    return;
  }
  try {
    const row = await store.saveDoor(door ? { id: door.id, status: k } : { lat: at.lat, lng: at.lng, status: k, address: addr || null }, { status: k, note: null });
    toast(`Logged: ${ST[k].label}${(door?.address || addr) ? ' · ' + (door?.address || addr).split(',')[0] : ''}`);
    await reload();
    if (!door && !addr) { const line = await (async () => { try { const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${at.lat}&lon=${at.lng}`, { headers: { 'Accept-Language': 'en' } }); const a = (await r.json()).address || {}; return [[a.house_number, a.road].filter(Boolean).join(' '), a.city || a.town || a.village || a.suburb].filter(Boolean).join(', '); } catch { return ''; } })(); if (line && row?.id) { await store.saveDoor({ id: row.id, address: line }, null); reload(); } }
  } catch (err) { toast('Save failed: ' + (err.message || err), 4000); }
});
$('#holdMore').onclick = async () => {
  const door = holdDoor, at = holdAt, addr = holdAddrLine; closeHold(); if (!at) return;
  await openDoor(door ? door : { lat: at.lat, lng: at.lng, status: null, address: addr });
  if (!door && !addr) reverseGeocode(at.lat, at.lng);
};

/* ---------------- door sheet ---------------- */
$('#fMove').onclick = () => {
  if (!editing) return; movingPin = true;
  $('#sheet').hidden = true; $('#sheetBack').hidden = true;
  if (editing.lat != null) map.setView([editing.lat, editing.lng], Math.max(map.getZoom(), 18));
  $('#crosshair').hidden = false; $('#dropBar').hidden = false; $('.fabs').hidden = true;
};
$('#fTypeAddr').onclick = () => {
  if (!editing) return; editing.lat = null; editing.lng = null;
  $('#fAddress').value = ''; $('#fAddress').placeholder = 'Type the address'; autoAddr = '';
  $('#fMeta').textContent = 'New door — it goes on the map at this address when you save';
  $('#fAddress').focus();
};
const statusBtns = (host, isOn, onTap) => {
  host.innerHTML = STATUSES.map(s => `<button type="button" data-k="${s.k}"><i class="dot" style="background:${s.color}"></i>${esc(s.label)}</button>`).join('');
  const paint = () => host.querySelectorAll('button').forEach(b => { const on = isOn(b.dataset.k); b.classList.toggle('on', on); b.style.background = on && host.id === 'fStatus' ? ST[b.dataset.k].color : ''; b.style.borderColor = on && host.id !== 'fStatus' ? ST[b.dataset.k].color : ''; });
  host.onclick = e => { const b = e.target.closest('button'); if (!b) return; onTap(b.dataset.k); paint(); };
  paint(); return paint;
};

async function openDoor(d) {
  editing = { ...d }; editStatus = d.status || null; autoAddr = '';
  $('#fAddress').value = d.address || '';
  $('#fAddress').placeholder = d.id ? 'Address' : 'Finding address…';
  $('#fName').value = d.homeowner || ''; $('#fPhone').value = d.phone || ''; $('#fEmail').value = d.email || '';
  $('#fFollow').value = toLocalInput(d.follow_up); $('#fNote').value = '';
  $('#fMeta').textContent = d.id ? `Logged by ${nameOf(d.created_by)} · ${fmtDay(d.created_at)} · last update ${fmt(d.updated_at)}${d.updated_by ? ' by ' + nameOf(d.updated_by) : ''}` : 'New door';
  $('#fDelete').hidden = !(d.id && me?.is_admin);
  $('#fQuick').hidden = !!d.id;
  if (!d.id) $('#fMeta').textContent = 'New door — tap a status. No Answer, Not Interested and Do Not Knock save right away.';
  const call = $('#fCall'); call.hidden = !d.phone; if (d.phone) call.href = 'tel:' + d.phone.replace(/[^\d+]/g, '');
  paintStatus = statusBtns($('#fStatus'), k => k === editStatus, k => {
    editStatus = k; renderInvBox();
    if (QUICK_SAVE.includes(k)) setTimeout(() => saveCurrentDoor(false), 120); // one-tap knock
    else if (!$('#fName').value) setTimeout(() => $('#fName').focus(), 50);
  });
  $('#fHistory').innerHTML = d.id ? '<li class="h1">Loading…</li>' : '<li class="h1">No visits yet.</li>';
  renderInvBox();
  $('#sheet').hidden = false; $('#sheetBack').hidden = false;
  if (d.id) {
    try {
      const vs = await store.doorVisits(d.id);
      if (editing?.id !== d.id) return;
      $('#fHistory').innerHTML = vs.length ? vs.map(v => `<li style="border-color:${(ST[v.status] || ST.no_answer).color}"><div class="h1">${esc(fmt(v.created_at))} · ${esc(nameOf(v.rep))} · ${esc((ST[v.status] || {}).label || v.status)}</div>${v.note ? `<div class="n">${esc(v.note)}</div>` : ''}</li>`).join('') : '<li class="h1">No visits yet.</li>';
    } catch { $('#fHistory').innerHTML = '<li class="h1">Could not load history.</li>'; }
  }
}
const closeSheet = () => { movingPin = false; $('#quoteSheet').hidden = true; $('#waterSheet').hidden = true; $('#invSheet').hidden = true; $('#sheet').hidden = true; $('#filterSheet').hidden = true; $('#sheetBack').hidden = true; editing = null; };
$('#sheetClose').onclick = closeSheet; $('#sheetBack').onclick = closeSheet;

$('#doorForm').addEventListener('submit', e => { e.preventDefault(); saveCurrentDoor(false); });

let saving = false;
async function saveCurrentDoor(keepOpen) {
  if (!editing || saving) return false; saving = true;
  try { return await saveCurrentDoorInner(keepOpen); } finally { saving = false; }
}
async function saveCurrentDoorInner(keepOpen) {
  const btn = $('#fSave'); btn.disabled = true;
  const fol = $('#fFollow').value;
  if (!editing.id && editing.lat == null) {
    const addr = $('#fAddress').value.trim();
    if (!addr) { btn.disabled = false; toast('Type the address first'); $('#fAddress').focus(); return false; }
    let ll = null;
    try { ll = await geocode(addr); } catch {}
    if (!ll) {
      const fb = meMarker ? meMarker.getLatLng() : map.getCenter();
      ll = { lat: fb.lat, lng: fb.lng };
      toast(meMarker ? "Couldn't find that address — pinned at your location" : "Couldn't find that address — pinned at map center", 4000);
    }
    editing.lat = ll.lat; editing.lng = ll.lng;
    const near = doors.map(d => ({ d, m: meters(ll, { lat: d.lat, lng: d.lng }) })).filter(x => x.m < DUP_METERS).sort((a, b) => a.m - b.m)[0];
    if (near) {
      const ex = near.d;
      editing = { ...ex };
      if (!$('#fName').value.trim()) $('#fName').value = ex.homeowner || '';
      if (!$('#fPhone').value.trim()) $('#fPhone').value = ex.phone || '';
      if (!$('#fEmail').value.trim()) $('#fEmail').value = ex.email || '';
      toast('That house was already logged — added to its history', 3500);
    }
  }
  const door = {
    ...(editing.id ? { id: editing.id } : { lat: editing.lat, lng: editing.lng }),
    address: $('#fAddress').value.trim() || null, status: editStatus || (editStatus = 'no_answer'),
    homeowner: $('#fName').value.trim() || null, phone: $('#fPhone').value.trim() || null,
    email: $('#fEmail').value.trim() || null, follow_up: fol ? new Date(fol).toISOString() : null,
  };
  const note = $('#fNote').value.trim();
  const isKnock = !editing.id || editStatus !== editing.status || note;
  try {
    const row = await store.saveDoor(door, isKnock ? { status: editStatus, note: note || null } : null);
    if (keepOpen) {
      editing = { ...editing, ...row }; $('#fNote').value = '';
      await reload(); return true;
    }
    const at = [door.lat ?? editing.lat, door.lng ?? editing.lng];
    closeSheet(); if (!$('#toast').hidden && /address|already/.test($('#toast').textContent)) {} else toast(isKnock ? `Logged: ${ST[editStatus].label}${door.address ? ' · ' + door.address.split(',')[0] : ''}` : 'Saved');
    await reload(); if (at[0] != null && !door.id) map.setView(at, Math.max(map.getZoom(), 17));
    return true;
  } catch (err) { toast('Save failed: ' + (err.message || err), 4000); return false; }
  finally { btn.disabled = false; }
}

$('#fDelete').onclick = () => {
  if (!editing?.id) return;
  $('#dlgText').textContent = `Delete ${editing.address || 'this door'} and all its history? This cannot be undone.`;
  $('#dlg').hidden = false;
};
$('#dlgNo').onclick = () => $('#dlg').hidden = true;
$('#dlgYes').onclick = async () => {
  $('#dlg').hidden = true; const id = editing?.id; if (!id) return;
  try { await store.deleteDoor(id); closeSheet(); toast('Door deleted'); reload(); } catch (err) { toast('Delete failed: ' + (err.message || err)); }
};


/* ---------------- Wave invoices ---------------- */
function renderInvBox() {
  const box = $('#invBox'); const d = editing;
  if (!d || !d.id || store.demo || !store.wave) { box.hidden = true; return; }
  if (d.wave_invoice_id) {
    const st = d.invoice_status || 'SENT';
    box.innerHTML = `<div class="inv-row"><strong class="grow">Invoice #${esc(d.invoice_number)}</strong><span class="pill ${esc(st)}">${esc(INV_LABEL[st] || st)}</span></div>
      <div class="inv-row"><span class="grow">Total ${esc(usd(d.invoice_total))}${d.invoice_due > 0 ? ' · Due ' + esc(usd(d.invoice_due)) : ''}</span></div>
      <div class="inv-row">${/^https:\/\//.test(d.invoice_url || '') ? `<a class="btn grow" href="${esc(d.invoice_url)}" target="_blank" rel="noopener">View invoice</a>` : ''}<button id="invRefresh" class="btn grow" type="button">Check payment</button></div>
      <div class="meta">Sent ${esc(fmt(d.invoiced_at))}${d.invoiced_by ? ' by ' + esc(nameOf(d.invoiced_by)) : ''}</div>`;
    box.hidden = false;
    $('#invRefresh').onclick = async () => {
      const b = $('#invRefresh'); b.disabled = true; b.textContent = 'Checking…';
      try { await store.wave('refresh', { door_ids: [d.id] }); await reload(); const nd = doors.find(x => x.id === d.id); if (nd && editing?.id === d.id) { editing = { ...editing, ...pickInv(nd) }; renderInvBox(); } toast('Invoice status updated'); }
      catch (e) { toast(e.message, 4000); b.disabled = false; b.textContent = 'Check payment'; }
    };
    return;
  }
  if (editStatus !== 'sold') { box.hidden = true; return; }
  box.innerHTML = `<div class="inv-row"><span class="grow"><strong>Sold!</strong> Send the customer a Wave invoice.</span></div><button id="invOpen" class="btn primary" type="button">Send Wave invoice</button>`;
  box.hidden = false;
  $('#invOpen').onclick = () => openInvoice(pendingQuote && pendingQuote.door === editing.id ? pendingQuote : null);
}
const pickInv = d => ({ wave_invoice_id: d.wave_invoice_id, invoice_number: d.invoice_number, invoice_url: d.invoice_url, invoice_status: d.invoice_status, invoice_total: d.invoice_total, invoice_due: d.invoice_due, invoiced_at: d.invoiced_at, invoiced_by: d.invoiced_by });

let waveProducts = null;
async function loadProducts() {
  if (waveProducts) return waveProducts;
  const r = await store.wave('products'); waveProducts = r.products || []; return waveProducts;
}
function lineHtml(i) {
  const opts = ['<option value="">Choose product…</option>'].concat((waveProducts || []).map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.unitPrice != null ? ' — ' + esc(usd(p.unitPrice)) : ''}</option>`)).join('');
  return `<div class="inv-line" data-i="${i}"><label>Product<select class="ip">${opts}</select></label><label>Qty<input class="iq" type="number" min="1" step="1" value="1" inputmode="numeric"></label><label>Price<input class="iu" type="number" min="0" step="0.01" inputmode="decimal"></label><button class="rm" type="button" aria-label="Remove line">×</button></div>`;
}
function invRecalc() {
  let t = 0;
  $$('#invLines .inv-line').forEach(l => { t += (Number(l.querySelector('.iq').value) || 0) * (Number(l.querySelector('.iu').value) || 0); });
  $('#invTotal').textContent = usd(t);
}
async function openInvoice(prefill) {
  // save the door card first so name/phone/email/status typed in it are in place
  const ok = await saveCurrentDoor(true); if (!ok) return;
  if (prefill) prefill.door = editing.id;
  renderInvBox();
  if (!editing.homeowner) { toast("Add the homeowner's name, then tap Send Wave invoice", 3500); $('#fName').focus(); return; }
  $('#invMsg').textContent = ''; $('#invMemo').value = '';
  $('#invEmail').value = editing.email || '';
  $('#invWho').textContent = `${editing.homeowner}${editing.address ? ' · ' + editing.address : ''}`;
  $('#invLines').innerHTML = '<p class="meta">Loading your Wave products…</p>';
  $('#invTotal').textContent = usd(0);
  $('#invSheet').hidden = false;
  try { await loadProducts(); $('#invLines').innerHTML = lineHtml(0);
    if (prefill) {
      const p = waveProducts.find(x => x.name.toLowerCase() === prefill.name.toLowerCase());
      const l = $('#invLines .inv-line');
      if (p) { l.querySelector('.ip').value = p.id; l.querySelector('.iu').value = prefill.price; invRecalc(); }
      else $('#invMsg').textContent = `"${prefill.name}" isn't in Wave — pick the product by hand.`;
    }
    if (!waveProducts.length) $('#invMsg').textContent = 'No products found in Wave. Add your packages under Sales > Products & Services in Wave.'; }
  catch (e) { $('#invLines').innerHTML = ''; $('#invMsg').textContent = e.message; }
}
$('#invClose').onclick = () => { $('#invSheet').hidden = true; };
$('#invAdd').onclick = () => { if (!waveProducts) return; $('#invLines').insertAdjacentHTML('beforeend', lineHtml($$('#invLines .inv-line').length)); };
$('#invLines').addEventListener('change', e => {
  const sel = e.target.closest('.ip'); if (sel) { const p = (waveProducts || []).find(x => x.id === sel.value); const u = sel.closest('.inv-line').querySelector('.iu'); u.value = p && p.unitPrice != null ? p.unitPrice : ''; }
  invRecalc();
});
$('#invLines').addEventListener('input', invRecalc);
$('#invLines').addEventListener('click', e => { const rm = e.target.closest('.rm'); if (rm && $$('#invLines .inv-line').length > 1) { rm.closest('.inv-line').remove(); invRecalc(); } });
$('#invForm').addEventListener('submit', async e => {
  e.preventDefault(); const msg = $('#invMsg'); msg.textContent = '';
  const items = $$('#invLines .inv-line').map(l => ({ productId: l.querySelector('.ip').value, quantity: l.querySelector('.iq').value, unitPrice: l.querySelector('.iu').value })).filter(x => x.productId);
  if (!items.length) { msg.textContent = 'Choose at least one product.'; return; }
  if (items.some(x => x.unitPrice === '' || Number(x.unitPrice) <= 0)) { msg.textContent = 'Every line needs a price.'; return; }
  const btn = $('#invSend'); btn.disabled = true; btn.textContent = 'Sending…';
  try {
    const r = await store.wave('invoice', { door_id: editing.id, email: $('#invEmail').value.trim(), items, memo: $('#invMemo').value.trim() });
    $('#invSheet').hidden = true; toast(`Invoice #${r.invoiceNumber} emailed (${usd(r.total)})`, 3500);
    await reload(); const nd = doors.find(x => x.id === editing?.id); if (nd) { editing = { ...editing, ...pickInv(nd), email: nd.email }; $('#fEmail').value = nd.email || ''; renderInvBox(); }
  } catch (err) {
    msg.textContent = err.message;
    await reload(); const nd = doors.find(x => x.id === editing?.id); if (nd && nd.wave_invoice_id) { editing = { ...editing, ...pickInv(nd) }; renderInvBox(); }
  } finally { btn.disabled = false; btn.textContent = 'Create & email invoice'; }
});



/* ---------------- Quick quote ---------------- */
const PACKAGES = {
  '1.0': { name: 'Whole Home System 1.0', price: 5000 },
  '1.5': { name: 'Whole Home System 1.5', price: 5500 },
  '2.0': { name: 'Whole Home System 2.0', price: 6000 },
  essential: { name: 'Essential Package', price: 3500 },
};
const INCLUDED = ['Whole-home filtration at the main — every tap and every shower', 'Tankless reverse osmosis drinking water at the kitchen sink', 'Alkaline remineralizer — RO water gets its minerals back', 'Professional installation'];
let Q = { bath: 2, big: false, size: '1.0', auto: true, budget: false, price: null };
const sizeFor = () => Q.big || Q.bath >= 4 ? '2.0' : Q.bath >= 3 ? '1.5' : '1.0';
function qPkg() { return Q.budget ? PACKAGES.essential : PACKAGES[Q.size]; }
function listPrice(pkg) { const w = (waveProducts || []).find(x => x.name.toLowerCase() === pkg.name.toLowerCase()); return w && w.unitPrice ? w.unitPrice : pkg.price; }
function renderQuote() {
  if (Q.auto) Q.size = sizeFor();
  $$('#qBath button').forEach(b => b.classList.toggle('on', +b.dataset.k === Q.bath));
  $$('#qSize button').forEach(b => b.classList.toggle('on', b.dataset.k === Q.size && !Q.budget));
  $('#qBig').checked = Q.big;
  const pkg = qPkg(), list = listPrice(pkg), price = Q.price != null ? Q.price : list;
  const c = waterCity;
  let why = '';
  if (c && !Q.budget) {
    const lines = [];
    if (c.g) lines.push(`<div><b>${esc(c.g.v)} ${esc(c.g.u)}</b> ${esc(txt(c.g.m).toLowerCase())} measured in ${esc(c.n)} water — the federal limit is ${esc(c.g.l)}.</div>`);
    else lines.push(`<div><b>${esc(txt(c.big))}</b> — ${esc(txt(c.lab))}</div>`);
    if (c.hd) lines.push(`<div>About <b>${esc(c.hd)} grains</b> hardness.</div>`);
    lines.push(`<div style="color:#b9c8d3;font-size:12px">Source: ${esc(txt(c.src))}</div>`);
    why = `<div class="q-why">${lines.join('')}</div>`;
  }
  $('#qCard').innerHTML = `
    <div class="q-k">${Q.budget ? 'Budget option' : 'Recommended for this home'}</div>
    <div class="q-name">${esc(pkg.name)}</div>
    <div class="q-price"><b>${esc(usd(price).replace('.00', ''))}</b>${price < list ? `<s>${esc(usd(list).replace('.00', ''))}</s>` : ''}<span style="color:#b9c8d3;font-size:14px">installed</span></div>
    ${Q.budget ? `<ul class="q-inc"><li>Essential water filtration package</li><li>Professional installation</li></ul>` : `<ul class="q-inc">${INCLUDED.map(t => `<li>${esc(t)}</li>`).join('')}</ul>`}
    ${why}
    <div class="q-terms">Paid in full at signing — no deposit. You have 3 days to cancel at no cost. Cancelling after 3 days but before installation carries a 35% restocking fee.</div>`;
  $('#qBudget').textContent = Q.budget ? 'Back to recommended' : 'Budget option';
  if (!$('#qAdjBox').hidden) $('#qPrice').value = price;
}
async function openQuote() {
  Q = { bath: 2, big: false, size: '1.0', auto: true, budget: false, price: null };
  $('#qAdjBox').hidden = true;
  $('#quoteSheet').hidden = false; $('#sheet').hidden = true; $('#sheetBack').hidden = false;
  renderQuote();
  if (store.wave && !waveProducts) loadProducts().then(renderQuote).catch(() => {});
}
$('#fQuote').onclick = openQuote;
$('#qClose').onclick = () => { $('#quoteSheet').hidden = true; if (editing) reshowSheet(); else $('#sheetBack').hidden = true; };
$('#qBath').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; Q.bath = +b.dataset.k; Q.auto = true; Q.price = null; renderQuote(); });
$('#qBig').addEventListener('change', () => { Q.big = $('#qBig').checked; Q.auto = true; Q.price = null; renderQuote(); });
$('#qSize').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; Q.size = b.dataset.k; Q.auto = false; Q.budget = false; Q.price = null; renderQuote(); });
$('#qBudget').onclick = () => { Q.budget = !Q.budget; Q.price = null; renderQuote(); };
$('#qAdjust').onclick = () => { const box = $('#qAdjBox'); box.hidden = !box.hidden; if (!box.hidden) { $('#qPrice').value = Q.price != null ? Q.price : listPrice(qPkg()); $('#qPrice').focus(); } };
$('#qPrice').addEventListener('input', () => { const v = Number($('#qPrice').value); Q.price = v > 0 ? v : null; renderQuote(); });
$('#qConvert').onclick = async () => {
  if (!editing) return;
  const pkg = qPkg(), price = Q.price != null ? Q.price : listPrice(pkg);
  if (store.demo || !store.wave) { toast('Invoicing works once signed in to the live app', 3000); return; }
  $('#quoteSheet').hidden = true; reshowSheet();
  editStatus = 'sold'; paintStatus();
  pendingQuote = { name: pkg.name, price };
  await openInvoice(pendingQuote);
};


/* ---------------- Prices tab (menu to show the customer) ---------------- */
const MENU = [
  { key: '1.0', fit: '1–2 bathrooms' },
  { key: '1.5', fit: '2.5–3 bathrooms' },
  { key: '2.0', fit: '3.5+ bathrooms or over 3,000 sq ft' },
];
let showEss = false, pSel = null;
function renderPrices() {
  $('#pInc').innerHTML = INCLUDED.map(t => `<li>${esc(t)}</li>`).join('');
  const cards = MENU.map(m => { const p = PACKAGES[m.key]; return `<button class="p-card${pSel === m.key ? ' sel' : ''}" data-k="${m.key}" type="button"><span class="sz">${esc(m.key)} System</span><span class="fit">${esc(m.fit)}</span><span class="pr">${esc(usd(listPrice(p)).replace('.00', ''))}</span></button>`; });
  if (showEss) { const e = PACKAGES.essential; cards.push(`<button class="p-card ess${pSel === 'essential' ? ' sel' : ''}" data-k="essential" type="button"><span class="sz">Essential</span><span class="fit">Budget option</span><span class="pr">${esc(usd(listPrice(e)).replace('.00', ''))}</span></button>`); }
  $('#pCards').innerHTML = cards.join('');
  $('#pBudget').textContent = showEss ? 'Hide budget option' : 'Budget option';
  if (store.wave && !waveProducts) loadProducts().then(renderPrices).catch(() => {});
}
$('#pCards').addEventListener('click', e => { const b = e.target.closest('.p-card'); if (!b) return; pSel = pSel === b.dataset.k ? null : b.dataset.k; renderPrices(); });
$('#pBudget').onclick = () => { showEss = !showEss; if (!showEss && pSel === 'essential') pSel = null; renderPrices(); };

/* ---------------- City water reports (live from vesselfiltration.com) ---------------- */
const SITE = 'https://vesselfiltration.com/';
let CITIES = null, waterCity = null, lastGeoCityAt = 0, lastGeoCityLL = null, waterLoading = null;
const txt = s => { try { return new DOMParser().parseFromString(String(s ?? ''), 'text/html').body.textContent || ''; } catch { return String(s ?? ''); } };
const normC = s => (s || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
const cityUrl = c => SITE + (c.slug || c.n.toLowerCase().replace(/[^a-z0-9]+/g, '-')) + '-tx-water-quality.html';
async function loadWater() {
  if (CITIES) return CITIES;
  if (!store.water) return null;
  waterLoading = waterLoading || store.water().then(d => { CITIES = d.cities || []; return CITIES; }).catch(e => { waterLoading = null; throw e; });
  return waterLoading;
}
function findCity(name) {
  if (!CITIES || !name) return null;
  const q = normC(name);
  return CITIES.find(c => normC(c.n) === q) || CITIES.find(c => normC(c.n) === q.replace(/^city of /, '')) || null;
}
function searchCities(q) {
  q = normC(q); if (!q || !CITIES) return [];
  const sc = c => { const n = normC(c.n), su = normC(c.sup), kw = normC(c.kw), co = normC(c.co);
    if (n === q) return 0; if (n.startsWith(q)) return 1; if (n.split(' ').slice(1).some(w => w.startsWith(q))) return 2; if (n.includes(q)) return 3;
    if (co.startsWith(q) || su.startsWith(q)) return 4; if (co.includes(q) || su.includes(q) || kw.includes(q)) return 5; return 99; };
  return CITIES.map(c => [sc(c), c]).filter(x => x[0] < 99).sort((a, b) => a[0] - b[0] || a[1].n.length - b[1].n.length).slice(0, 8).map(x => x[1]);
}
function setWaterChip(c, note) {
  const chip = $('#waterChip'); chip.hidden = false;
  const dot = chip.querySelector('.dot'); dot.className = 'dot' + (c ? ' st-' + c.st : '');
  chip.querySelector('span').textContent = c ? `${c.n} water · ${txt(c.big)}` : (note || 'Water report');
}
// Find the city for a GPS point (OpenStreetMap), at most once a minute and only after moving ~600 m.
async function cityForLocation(lat, lng, force) {
  const here = { lat, lng };
  if (!force && lastGeoCityLL && meters(here, lastGeoCityLL) < 600) return waterCity;
  if (!force && Date.now() - lastGeoCityAt < 60000) return waterCity;
  lastGeoCityAt = Date.now(); lastGeoCityLL = here;
  try {
    await loadWater();
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&addressdetails=1&lat=${lat}&lon=${lng}`, { headers: { 'Accept-Language': 'en' } });
    const a = (await r.json()).address || {};
    const names = [a.city, a.town, a.village, a.hamlet, a.municipality, a.suburb].filter(Boolean);
    let hit = null; for (const n of names) { hit = findCity(n); if (hit) break; }
    if (hit) { waterCity = hit; setWaterChip(hit); }
    else setWaterChip(null, names[0] ? `${names[0]}: no report — tap to pick` : 'Pick a city');
    return hit;
  } catch { return waterCity; }
}
function talkPoints(c) {
  const m = c.g ? c.g.m : '';
  const isPF = /PFOA|PFAS/.test(m) || /over the limit/i.test(c.big);
  const isDBP = /byproduct|TTHM/.test(m);
  const isLead = /Lead/.test(m) || !!c.lead;
  const well = (c.sup || '').includes('Private well');
  if (c.pfs) return { h: 'Short-chain PFAS ("forever chemicals") — they don’t break down in the environment.', z: '0', zt: 'enforceable federal limits for most short-chain PFAS. No limit doesn’t mean no effect.', cite: 'U.S. EPA, PFAS NPDWR, 2024' };
  if (c.rad) return { h: 'Radium is naturally radioactive; long-term exposure above the limit is associated with increased cancer risk, particularly bone cancer.', z: '0', zt: 'is the EPA’s health goal for radium. The enforceable limit is 5 pCi/L.', cite: 'U.S. EPA, Radionuclides Rule' };
  if (well) return { h: 'Wells are where bacteria, E. coli and nitrate actually show up — nitrate is dangerous to infants.', z: '10', zt: 'mg/L is the federal nitrate limit. Nobody is testing a private well but the owner.', cite: 'U.S. EPA, NPDWR' };
  if (isPF) return { h: 'PFOA is classified carcinogenic to humans — the same top evidence category as asbestos and benzene.', z: '0', zt: 'is the EPA’s health-based goal for PFOA and PFOS. The enforceable limit is 4 ppt.', cite: 'IARC/WHO 2023; National Academies 2022' };
  if (isDBP) return { h: 'Long-term exposure to chlorine byproducts above the limit is associated with increased bladder cancer risk. They vaporize in a hot shower — you breathe them.', z: '0', zt: 'is the EPA’s health goal for several of these. The enforceable limit is 80 ppb.', cite: 'U.S. EPA, Stage 1 & 2 DBP Rules' };
  if (isLead) return { h: 'No safe blood lead level in children has ever been identified. Lead comes from the home’s own pipes and solder.', z: '0', zt: 'is the EPA’s health goal for lead. The 15 ppb action level is a utility trigger, not a safety threshold.', cite: 'CDC; U.S. EPA' };
  return { h: 'Hard water is building scale in the water heater, pipes and fixtures right now.', z: '$', zt: 'Every month the scale gets thicker. A softener stops it at the source.', cite: '' };
}
function leadWith(c) {
  const m = c.g ? c.g.m : '';
  const isPF = /PFOA|PFAS/.test(m) || /over the limit/i.test(c.big), isDBP = /byproduct|TTHM/.test(m), isLead = /Lead/.test(m) || !!c.lead;
  const well = (c.sup || '').includes('Private well'), hard = c.hd || 0;
  const pool = []; let s = 0; const add = (r, n, why) => pool.push({ r, s: s++, n, why });
  if (well) { add(1, 'Whole Home Filtration', 'sediment, iron, manganese first'); add(2, 'UV Disinfection', 'bacteria and E. coli'); add(2, 'Tankless RO', 'nitrate at the drinking tap'); if (hard >= 7) add(3, 'Water Softener', `${hard} gpg hardness`); }
  else {
    add((isPF || isDBP) ? 1 : 3, 'Whole Home Filtration', isPF ? 'PFAS at the main, every tap and shower' : isDBP ? 'chlorine byproducts at every tap and shower' : 'chlorine/chloramine at the main');
    if (hard >= 7) add((!c.g && hard >= 7) ? 1 : (hard >= 10 ? 2 : 4), 'Water Softener', `about ${hard} grains hard`);
    add(isLead ? 1 : 5, 'Tankless RO', isLead ? 'city had a home over the lead action level' : 'lead from the home’s own pipes + taste');
  }
  return pool.sort((a, b) => a.r - b.r || a.s - b.s);
}
function renderWaterCard(c) {
  const box = $('#waterCard');
  if (!c) { box.innerHTML = '<p class="meta">Pick a city above, or tap Use my location.</p>'; return; }
  const g = c.g, over = g && g.v > g.l, limitPct = 55, pct = g ? Math.min(100, g.v / g.l * limitPct) : 0;
  const tp = talkPoints(c), lw = leadWith(c);
  box.innerHTML = `<div class="wcard">
    <span class="wbadge${c.ver ? '' : ' no'}">${esc(txt(c.badge || (c.ver ? 'From this city’s own report' : 'Supplier’s profile — city report not read')))}</span>
    <div><div class="wname">${esc(c.n)} · ${esc(c.co)} County</div><div class="wsup">Water from ${esc(txt(c.sup))}</div></div>
    <div class="wbig ${esc(c.st)}">${esc(txt(c.big))}</div>
    <div class="wlab">${esc(txt(c.lab))}</div>
    <div class="wline">${esc(txt(c.line))}</div>
    ${g ? `<div class="wgauge"><div class="wg-h"><b>${esc(txt(g.m))}</b><span>${esc(g.v)} ${esc(g.u)} vs limit ${esc(g.l)}</span></div>
      <div class="wg-bar"><div class="wg-safe" style="width:${limitPct}%"></div><div class="wg-fill${over ? '' : ' under'}" style="width:${pct}%"></div><div class="wg-limit" style="left:${limitPct}%"></div></div>
      <div class="wg-foot">${over ? `${Math.round((g.v / g.l - 1) * 100)}% over the federal limit.` : 'Inside the federal limit.'}</div></div>` : ''}
    ${c.hd ? `<div class="whard"><b>Hardness: about ${esc(c.hd)} grains per gallon</b><div class="wh-bar"><div class="wh-pin" style="left:${Math.min(100, c.hd / 20 * 100)}%"></div></div><div class="wh-lbl"><span>0 soft</span><span>7 hard</span><span>10+ very hard</span><span>20</span></div></div>` : ''}
    <div class="wtalk"><h4>What to tell them</h4><div>${esc(tp.h)}</div><div class="wzero"><b class="z">${esc(tp.z)}</b><span>${esc(tp.zt)}</span></div>${tp.cite ? `<div class="wsrc">${esc(tp.cite)}</div>` : ''}</div>
    <div class="wlead"><h4>Lead with</h4><ol>${lw.map(x => `<li><b>${esc(x.n)}</b> — ${esc(x.why)}</li>`).join('')}</ol></div>
    <div class="wsrc">Source: ${esc(txt(c.src))}</div>
    <div class="wacts"><a class="btn primary" href="${esc(cityUrl(c))}" target="_blank" rel="noopener">Show customer the full page</a></div>
  </div>`;
}
async function openWater() {
  $('#waterSheet').hidden = false; $('#sheetBack').hidden = false;
  $('#waterQ').value = ''; $('#waterList').hidden = true;
  if (!CITIES) { $('#waterCard').innerHTML = '<p class="meta">Loading water reports…</p>'; try { await loadWater(); } catch (e) { $('#waterCard').innerHTML = `<p class="msg">${esc(e.message)}</p>`; return; } }
  if (!waterCity && meMarker) { const ll = meMarker.getLatLng(); await cityForLocation(ll.lat, ll.lng, true); }
  renderWaterCard(waterCity);
}
$('#waterChip').onclick = openWater;
$('#waterClose').onclick = closeSheet;
$('#waterHere').onclick = async () => {
  if (!meMarker) { locate(false); toast('Getting your location…'); return; }
  const ll = meMarker.getLatLng(); const c = await cityForLocation(ll.lat, ll.lng, true);
  if (!c) toast('No report for this exact spot — search the city'); renderWaterCard(c || waterCity);
};
$('#waterQ').addEventListener('input', () => {
  const res = searchCities($('#waterQ').value), ul = $('#waterList');
  if (!$('#waterQ').value.trim()) { ul.hidden = true; return; }
  ul.innerHTML = res.length ? res.map((c, i) => `<li data-i="${i}"><i class="dot st-${esc(c.st)}"></i>${esc(c.n)}<small>${esc(c.co)} · ${esc(txt(c.sup))}</small></li>`).join('') : '<li>No match</li>';
  ul.hidden = false; ul._res = res;
});
$('#waterList').addEventListener('click', e => {
  const li = e.target.closest('li[data-i]'); if (!li) return;
  const c = $('#waterList')._res[+li.dataset.i]; waterCity = c; setWaterChip(c);
  $('#waterList').hidden = true; $('#waterQ').value = ''; renderWaterCard(c);
});

/* ---------------- filters ---------------- */
$('#filterBtn').onclick = () => {
  statusBtns($('#filterStatuses'), k => filt.statuses.has(k), k => { filt.statuses.has(k) ? filt.statuses.delete(k) : filt.statuses.add(k); drawPins(); });
  $('#filterSheet').hidden = false; $('#sheetBack').hidden = false;
};
$('#filterClose').onclick = closeSheet;
const seg = (id, onPick) => $(id).addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $$(id + ' button').forEach(x => x.classList.toggle('on', x === b)); onPick(b.dataset.k); });
seg('#filterWho', k => { filt.who = k; drawPins(); });
seg('#filterWhen', k => { filt.days = k; drawPins(); });

/* ---------------- tabs ---------------- */
$('.tabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  $$('.tabs button').forEach(x => x.classList.toggle('on', x === b));
  ['map', 'list', 'prices', 'stats'].forEach(v => $('#view-' + v).hidden = v !== b.dataset.v);
  if (b.dataset.v === 'prices') renderPrices();
  if (b.dataset.v === 'map') setTimeout(() => map.invalidateSize(), 0);
  if (b.dataset.v === 'list') renderList();
  if (b.dataset.v === 'stats') renderStats();
});

/* ---------------- list ---------------- */
let lastInvRefresh = 0;
seg('#listSeg', k => {
  listMode = k; renderList();
  if (k === 'inv' && store.wave && Date.now() - lastInvRefresh > 60000 && doors.some(d => d.wave_invoice_id && !/PAID/.test(d.invoice_status || ''))) {
    lastInvRefresh = Date.now();
    store.wave('refresh').then(r => { if (r?.updated) { toast(`${r.updated} invoice${r.updated > 1 ? 's' : ''} updated`); } return reload(); }).catch(() => {});
  }
});
$('#search').addEventListener('input', () => renderList());

function renderList() {
  const q = $('#search').value.trim().toLowerCase();
  let rows = doors.slice();
  if (listMode === 'follow') rows = rows.filter(d => d.follow_up && d.status !== 'sold' && d.status !== 'dnk' && d.status !== 'not_interested').sort((a, b) => a.follow_up.localeCompare(b.follow_up));
  else if (listMode === 'inv') rows = rows.filter(d => d.wave_invoice_id).sort((a, b) => { const pa = /PAID/.test(a.invoice_status || '') ? 1 : 0, pb = /PAID/.test(b.invoice_status || '') ? 1 : 0; return pa - pb || (b.invoiced_at || '').localeCompare(a.invoiced_at || ''); });
  else { if (listMode === 'mine') rows = rows.filter(isMine); rows.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || '')); }
  if (q) rows = rows.filter(d => [d.address, d.homeowner, d.phone, d.email].some(v => (v || '').toLowerCase().includes(q)));
  rows = rows.slice(0, 300);
  const ul = $('#doorList');
  if (!rows.length) { ul.innerHTML = `<li class="empty" style="display:block;border:0;background:none">${listMode === 'follow' ? 'No follow-ups scheduled.' : listMode === 'inv' ? 'No invoices yet. Mark a door Sold to send one.' : 'No doors yet. Tap + on the map to log one.'}</li>`; return; }
  const now = new Date().toISOString();
  ul.innerHTML = rows.map(d => {
    const s = ST[d.status] || ST.no_answer;
    if (listMode === 'inv') {
      const st = d.invoice_status || 'SENT';
      const sub = [`#${d.invoice_number}`, d.homeowner, usd(d.invoice_total), d.invoice_due > 0 && !/PAID/.test(st) ? 'due ' + usd(d.invoice_due) : '', nameOf(d.invoiced_by)].filter(Boolean).join(' · ');
      return `<li data-id="${esc(d.id)}"><i class="dot" style="background:${s.color}"></i><span class="a">${esc(d.address || 'No address')}</span><span class="pill ${esc(st)}">${esc(INV_LABEL[st] || st)}</span><span class="s">${esc(sub)}</span></li>`;
    }
    const when = listMode === 'follow' ? fmt(d.follow_up) : fmtDay(d.updated_at);
    const over = listMode === 'follow' && d.follow_up < now;
    const sub = [s.label, d.homeowner, d.phone, listMode !== 'mine' ? nameOf(d.updated_by || d.created_by) : ''].filter(Boolean).join(' · ');
    return `<li data-id="${esc(d.id)}"><i class="dot" style="background:${s.color}"></i><span class="a">${esc(d.address || 'No address')}</span><span class="t${over ? ' over' : ''}">${esc(over ? 'Overdue ' + when : when)}</span><span class="s">${esc(sub)}</span></li>`;
  }).join('');
}
$('#doorList').addEventListener('click', e => {
  const li = e.target.closest('li[data-id]'); if (!li) return;
  const d = doors.find(x => x.id === li.dataset.id); if (!d) return;
  $('.tabs button[data-v="map"]').click();
  setTimeout(() => { map.setView([d.lat, d.lng], 18); openDoor(d); }, 50);
});

function updateBadge() {
  const end = new Date(); end.setHours(23, 59, 59, 999); const e = end.toISOString();
  const n = doors.filter(d => d.follow_up && d.follow_up <= e && !['sold', 'dnk', 'not_interested'].includes(d.status)).length;
  const b = $('#dueBadge'); b.hidden = !n; b.textContent = String(n);
}

/* ---------------- stats ---------------- */
seg('#statSeg', k => { statRange = k; renderStats(); });
async function renderStats() {
  const since = statRange === 'today' ? startOfDay() : new Date(Date.now() - (statRange === 'week' ? 7 : 30) * 864e5);
  let vs = [];
  try { vs = await store.visits(since.toISOString()); } catch (e) { toast('Could not load stats'); }
  const by = {};
  for (const m of team) by[(m.email || '').toLowerCase()] = { knocks: 0, callback: 0, appointment: 0, sold: 0 };
  for (const v of vs) {
    const k = (v.rep || '').toLowerCase(); const r = by[k] || (by[k] = { knocks: 0, callback: 0, appointment: 0, sold: 0 });
    r.knocks++; if (r[v.status] !== undefined && v.status !== 'knocks') r[v.status]++;
  }
  const rows = Object.entries(by).sort((a, b) => b[1].sold - a[1].sold || b[1].appointment - a[1].appointment || b[1].knocks - a[1].knocks);
  const tot = rows.reduce((t, [, r]) => ({ knocks: t.knocks + r.knocks, callback: t.callback + r.callback, appointment: t.appointment + r.appointment, sold: t.sold + r.sold }), { knocks: 0, callback: 0, appointment: 0, sold: 0 });
  $('#statTotals').innerHTML = [['Knocks', tot.knocks], ['Callbacks', tot.callback], ['Appts', tot.appointment], ['Sold', tot.sold]].map(([l, n]) => `<div><b>${n}</b><small>${l}</small></div>`).join('');
  const sinceIso = since.toISOString();
  const inv = doors.filter(d => d.wave_invoice_id && d.invoiced_at >= sinceIso);
  const billed = inv.reduce((t, d) => t + (Number(d.invoice_total) || 0), 0);
  const collected = inv.reduce((t, d) => t + Math.max(0, (Number(d.invoice_total) || 0) - (Number(d.invoice_due) || 0)), 0);
  $('#moneyTotals').innerHTML = store.demo ? '' : `<div><b>${usd(billed)}</b><small>Invoiced (${inv.length})</small></div><div><b>${usd(collected)}</b><small>Collected</small></div>`;
  const pct = r => r.knocks ? Math.round((r.appointment + r.sold) / r.knocks * 100) + '%' : '—';
  $('#board tbody').innerHTML = rows.map(([email, r]) => `<tr><td>${esc(nameOf(email))}</td><td>${r.knocks}</td><td>${r.callback}</td><td>${r.appointment}</td><td>${r.sold}</td><td>${pct(r)}</td></tr>`).join('');
}

$('#signOut').onclick = async () => { await store.signOut(); location.reload(); };

boot();
})();
