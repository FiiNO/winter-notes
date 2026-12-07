/* Travel Dossier app (Build Plan v2, Phase 3: everything except the live map).
   Plain JS, no libraries, no network requests except this origin (app files, the two blobs, version.json).
   Crypto: WebCrypto PBKDF2-SHA256 (600,000 iterations) -> AES-256-GCM, matching build.py's encrypt_blob.
   Keys are stored as NON-extractable CryptoKeys in IndexedDB after the passphrase is typed once on a device;
   a 4-digit PIN (hashed with PBKDF2 + a device salt, never stored in clear) gates their use. Five wrong PINs wipe
   the stored key for that edition, so the passphrase is needed again. Decrypted content lives in memory only. */
'use strict';

const VERSION = document.body.dataset.version;
const BUILT = document.body.dataset.built;
const PIN_ITER = 150000, PIN_MAX_TRIES = 5, VAULT_LOCK_MS = 5 * 60 * 1000;
const TZ = { 'Vancouver': 'America/Vancouver', 'Whistler': 'America/Vancouver', 'Toronto': 'America/Toronto',
  'Montréal': 'America/Toronto', 'Montreal': 'America/Toronto', 'New York': 'America/New_York', 'Tokyo': 'Asia/Tokyo',
  'Nagoya': 'Asia/Tokyo', 'Calgary': 'America/Edmonton', 'Home': 'Australia/Brisbane', 'Brisbane': 'Australia/Brisbane', 'Cairns': 'Australia/Brisbane', 'Townsville': 'Australia/Brisbane' };   // Calgary: the 30 Dec stopover (globe clock, 3 Nov 2026)
const COUNTRY = { 'Vancouver': 'CA', 'Whistler': 'CA', 'Toronto': 'CA', 'Montréal': 'CA', 'Montreal': 'CA', 'New York': 'US', 'Tokyo': 'JP', 'Nagoya': 'JP', 'Calgary': 'CA', 'Brisbane': 'AU', 'Cairns': 'AU', 'Townsville': 'AU' };
const EMERGENCY_NUMBER = { CA: '911', US: '911', JP: '119', AU: '000' };
/* error log (1 Nov 2026): the last few script errors, kept across reloads, shown in Settings → Photos and journal.
   Andy saw "just a blank page" on the iPad and the Android phone; from here the pane cannot see those devices. */
function logErr(msg) { try { const log = JSON.parse(localStorage.getItem('errlog') || '[]'); log.push(new Date().toISOString().slice(5, 16).replace('T', ' ') + ' ' + String(msg).slice(0, 300)); localStorage.setItem('errlog', JSON.stringify(log.slice(-6))); } catch (e) { /* storage blocked */ } }
window.addEventListener('error', (e) => logErr((e.message || 'error') + ' @ ' + String(e.filename || '').split('/').pop() + ':' + (e.lineno || 0)));
window.addEventListener('unhandledrejection', (e) => logErr('promise: ' + ((e.reason && (e.reason.message || e.reason.stack)) || e.reason)));
const POLICE_NUMBER = { CA: '911', US: '911', JP: '110', AU: '000' };

const S = { family: null, vault: null, guest: false, screen: 'home', vaultTimer: null, pendingPassphraseFor: null, preview: localStorage.getItem('previewDate') || null,
  setupOpen: false };                                 // Grandma and Grandpa's phone (3 Nov 2026): Settings → Set-up (role, PIN-less opening, forget) is open after the device PIN, until Settings is left
/* ------------------------------------------------------------------ home-screen install (6 Nov 2026)
   Grandma and Grandpa's Nokia C02 (Android 12 Go) would not add the app from Chrome's menu. Chrome tells a page when it
   is willing to install it (beforeinstallprompt): the app keeps that offer and shows its own one-tap button on Home and
   in Settings. Where no offer comes, Settings says what to do by hand, and names a mini browser inside another app for
   what it is. Nothing here can force an install the phone refuses. */
const Install = { evt: null, done: false };
function isInstalled() { try { return !!navigator.standalone || matchMedia('(display-mode: standalone)').matches; } catch (e) { return false; } }
function installRedraw() { if (!S.family) return; if (S.screen === 'home') renderHome(); if (S.screen === 'settings') renderSettings(); }
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); Install.evt = e; installRedraw(); });
window.addEventListener('appinstalled', () => { Install.evt = null; Install.done = true; installRedraw(); });
function installHelpHtml() {
  const ua = navigator.userAgent || '', ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1), addr = location.host + location.pathname;
  if (/; wv\)/.test(ua)) return `<p class="small">This is a mini browser inside another app, and it cannot add icons. Open the <b>Chrome</b> app and go to <b>${esc(addr)}</b>.</p>`;
  if (ios) return `<p class="small">In <b>Safari</b>, tap the Share button, then <b>Add to Home Screen</b>.</p>`;
  return `<p class="small">In <b>Chrome</b>, open the ⋮ menu and choose <b>Add to Home screen</b>, then <b>Add</b>. Use the Chrome app itself: a link opened from the Google app, WhatsApp or an email shows in a mini browser with no such choice.</p><p class="small"><b>No such choice in Chrome?</b> Some phones cannot put a web page on the Home screen at all (22 Nov 2026: Grandma and Grandpa's Nokia). Install the small icon app instead. It needs no permissions and does one thing: its icon opens this page in Chrome.</p><div class="row"><a class="btn primary" href="./world-adventure-icon.apk" download="world-adventure-icon.apk">📲 Get the icon app</a></div><p class="tiny muted">After the download, tap Open. Android asks once to allow Chrome to install apps, and may say it does not know the developer: choose Install anyway. The World Adventure icon is then in the phone's list of apps.</p>`;
}
async function promptInstall() {
  const e = Install.evt;
  if (!e) { openModal(`<h2 class="h2">📲 Add to the Home screen</h2>${installHelpHtml()}`); return; }
  Install.evt = null;
  try { e.prompt(); const r = await e.userChoice; if (r && r.outcome === 'accepted') Install.done = true; } catch (err) { /* the browser withdrew the offer */ }
  installRedraw();
}
function installStrip() { return !isInstalled() && !Install.done && Install.evt ? `<div class="photo-strip install-strip"><span>📲 Put World Adventure on the Home screen</span><button id="install-go">Add</button></div>` : ''; }

const settings = {
  get theme() { return localStorage.getItem('theme') || 'auto'; }, set theme(v) { localStorage.setItem('theme', v); applyTheme(); },
  get readerMode() { return localStorage.getItem('readerMode') === '1'; }, set readerMode(v) { localStorage.setItem('readerMode', v ? '1' : '0'); },
  get autoFamily() { return localStorage.getItem('autoFamily') === '1'; }, set autoFamily(v) { localStorage.setItem('autoFamily', v ? '1' : '0'); },
  get bigText() { return localStorage.getItem('bigText') === '1'; }, set bigText(v) { localStorage.setItem('bigText', v ? '1' : '0'); applyBigText(); },
  get ourPins() { return localStorage.getItem('ourPins') === '1'; }, set ourPins(v) { localStorage.setItem('ourPins', v ? '1' : '0'); },   // 29 Nov 2026: Google Maps opens with our own pins (mapButtons)
  get sound() { return FX.soundOn(); }, set sound(v) { FX.setSound(!!v); if (v) FX.sound('yes'); },   // 3 Nov 2026: the few synthesised sound effects (fx.js)
  get lite() { return isLite(); }, set lite(v) { localStorage.setItem('lite', v ? '1' : '0'); location.reload(); },   // 6 Nov 2026: light mode is decided at load (compat.js); the switch pins it for this device
};
/* Light mode and what an old engine cannot run (6 Nov 2026, Drew's kids' tablet: Chrome 75, 1 GB). The map library is
   written in newer JavaScript than Chrome 79 can read, so on such an engine map.js and globe.js never load; and a 1 GB
   tablet should not try a WebGL globe. Wherever the Map or the globe is offered, these decide. */
const isLite = () => document.documentElement.classList.contains('lite');
const hasMap = () => !!window.DossierMap && !isLite();
const hasGlobe = () => !!window.Globe && !isLite();

/* ------------------------------------------------------------------ tiny DOM helpers */
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/* A phone number in running text. The character before it is matched and put back, not looked behind at (15 Nov 2026):
   a look-behind is a syntax error to Safari before 16.4, and one in this file kept the whole app on "Loading…" on such
   an iPhone or iPad. */
const PHONE_RE = /(^|[^\w#])(\+\d[\d\s\-]{7,}\d|(?:1[\s\-])?\(?\d{3}\)?[\s\-]\d{3}[\s\-]\d{4}|1\d{3}[\s\-]\d{3}[\s\-]\d{4}|0\d{1,4}(?:[\s\-]\d{2,4}){2,3}|911|811|311|110|119|000)(?![\w\-])/g;
const dial = (n) => String(n == null ? '' : n).replace(/[^\d+]/g, '');   // what goes in a tel: link
function tel(text) {
  return esc(text).replace(PHONE_RE, (all, pre, m) => {
    let d = dial(m);
    if (!d.startsWith('+') && (d.length === 10 || d.length === 11) && /^[1-9(]/.test(m.trim())) d = '+1' + d.slice(-10);
    return `${pre}<a href="tel:${d}">${m}</a>`;
  });
}
const nl = (s) => esc(s).replace(/\n/g, '<br>');
/* An Australian mobile typed as 04xx xxx xxx becomes +61 4xx xxx xxx: that is what a police officer in Tokyo or a shop in
   Whistler can dial as written (1 Nov 2026, Andy: a memorised 04 number is no use abroad). */
function intlNum(n) {
  const d = dial(n);
  if (/^04\d{8}$/.test(d)) return `+61 ${d.slice(1, 4)} ${d.slice(4, 7)} ${d.slice(7)}`;
  if (/^\+614\d{8}$/.test(d)) return `+61 ${d.slice(3, 6)} ${d.slice(6, 9)} ${d.slice(9)}`;
  return String(n || '');
}
function kv(rows) {
  return '<div class="kv">' + rows.filter((r) => r[1] !== undefined && r[1] !== null && String(r[1]) !== '').map(([k, v, raw]) =>
    `<div class="k">${esc(k)}</div><div class="v">${raw ? v : tel(v)}</div>`).join('') + '</div>';
}
/* Hand-off links, the same everywhere. 21 Nov 2026 (Andy: "make Google Maps the default... switch to Organic Maps only
   when no internet"): ONE map button. It is Google Maps while there is internet and Organic Maps when there is not (every
   device carries Organic Maps with its regions downloaded). There used to be both side by side, because a phone on Wi-Fi
   with no internet behind it still says it is online; now the app asks for itself (Net, below) and the button follows.
   Google Earth, for a look at the building, shows only while there is internet. */
const MAP_GO = ['🗺️ Google Maps', '🗺️ Organic Maps (offline)'];
/* Our own pins inside Google Maps (29 Nov 2026, Andy: "I want to have our pins overlaid with the public transport layers...
   can this be opened when clicking the google map link from the app?"). The trip's pins also live in a Google "My Maps"
   map in a parent's Google account. Its id travels in the sealed family data (trip.my_map.id, from extra.yaml) and is never
   written in this file. With the Settings switch on, the Google Maps button opens Google Maps at the place with that map
   drawn over it and the Public transport layer on. Google Maps draws EITHER its own red marker (with Directions) OR a My
   Map from one link, not both (tried 29 Nov 2026: the My Map part is dropped), and this link form is not one of Google's
   documented ones. So the documented link stays right beside it as "This place only". The switch is per device and off
   until someone turns it on: the map is private, and a phone whose Google Maps is not signed in to an account that can
   see it gets no pins. */
function myMapId() {
  const id = String((((S.family || {}).trip || {}).my_map || {}).id || '');
  return /^[\w-]{10,80}$/.test(id) ? id : '';
}
function ourPinsOn() { return settings.ourPins && !!myMapId(); }
function gmapsView(lat, lon, zoom) {                 // Google Maps at a spot with no marker of its own (map.js uses it too)
  const at = `https://www.google.com/maps/@${(+lat).toFixed(6)},${(+lon).toFixed(6)},${zoom}z`;
  return ourPinsOn() ? `${at}/data=!4m2!6m1!1s${myMapId()}!5m1!1e2` : at;   // !4m2!6m1!1s<id> = the My Map, !5m1!1e2 = Public transport
}
function mapButtons(lat, lon, label) {
  const q = `${(+lat).toFixed(6)},${(+lon).toFixed(6)}`, n = encodeURIComponent(label || 'Here');
  const plain = `https://www.google.com/maps/search/?api=1&query=${q}`, pins = ourPinsOn(), gm = pins ? gmapsView(lat, lon, 16) : plain;
  const om = `om://map?v=1&ll=${q}&n=${n}`, on = Net.on, blank = ' target="_blank" rel="noopener"';
  Net.wanted();
  return `<a class="btn primary mapgo" href="${on ? gm : om}" data-gm="${gm}" data-om="${om}" data-plain="${plain}" data-ll="${q}"${on ? blank : ''}>${MAP_GO[on ? 0 : 1]}</a>` +
    `<a class="btn mapplain${on && pins ? '' : ' hidden'}" href="${plain}" target="_blank" rel="noopener">📍 This place only</a>` +
    `<a class="btn mapearth${on ? '' : ' hidden'}" href="https://earth.google.com/web/search/${q}" target="_blank" rel="noopener">Google Earth</a>`;
}
function syncMapButtons() {                          // the connection changed, or the "our pins" switch: every map button on the page follows
  const on = Net.on, pins = ourPinsOn();
  document.querySelectorAll('a.mapgo').forEach((a) => {
    if (a.dataset.ll) { const ll = a.dataset.ll.split(','); a.dataset.gm = pins ? gmapsView(ll[0], ll[1], 16) : a.dataset.plain; }
    a.href = on ? a.dataset.gm : a.dataset.om; a.textContent = MAP_GO[on ? 0 : 1];
    if (on) { a.target = '_blank'; a.rel = 'noopener'; } else { a.removeAttribute('target'); a.removeAttribute('rel'); }
  });
  document.querySelectorAll('a.mapearth').forEach((a) => a.classList.toggle('hidden', !on));
  document.querySelectorAll('a.mapplain').forEach((a) => a.classList.toggle('hidden', !(on && pins)));
}
/* Is there really internet? navigator.onLine only knows whether the phone is connected to something. So the app fetches its
   own small version.json past the cache (sw.js lets "probe=" requests straight through to the network) and reads it: a
   hotel's sign-in page answers too, but not with this file. Asked when the app opens or comes back, when the connection
   changes, and every 15 seconds while a map button is on a screen that is showing. */
const Net = {
  on: navigator.onLine !== false, at: 0, asking: null, timer: null,
  set(on) { Net.at = Date.now(); if (Net.on === on) return; Net.on = on; syncMapButtons(); },
  ask() {
    if (navigator.onLine === false) { Net.set(false); return Promise.resolve(false); }
    if (Net.asking) return Net.asking;
    const giveUp = new Promise((res) => setTimeout(() => res(null), 4000));
    const got = fetch('./version.json?probe=' + Date.now(), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((v) => !!(v && v.label)).catch(() => false);
    Net.asking = Promise.race([got, giveUp]).then((ok) => { Net.asking = null; Net.set(ok === true); return Net.on; });
    return Net.asking;
  },
  wanted() {                                         // a map button was just drawn: keep the answer fresh while one is on show
    if (Date.now() - Net.at > 15000) Net.ask();
    if (Net.timer) return;
    Net.timer = setInterval(() => {
      if (document.hidden) return;
      const showing = [].some.call(document.querySelectorAll('a.mapgo'), (a) => a.offsetParent !== null);
      if (showing) Net.ask(); else { clearInterval(Net.timer); Net.timer = null; }
    }, 15000);
  },
};
window.addEventListener('online', () => Net.ask());
window.addEventListener('offline', () => Net.set(false));
document.addEventListener('visibilitychange', () => { if (!document.hidden) Net.ask(); });
function mapsLink(lat, lon, label) {
  if (lat == null || lat === '') return '';
  return `<div class="row">${mapButtons(lat, lon, label)}</div>`;
}
const isMontreal = (s) => /montr[eé]al/i.test(String(s || ''));
/* ---- the Book's one way of writing things down (21 Nov 2026)
   Andy: "less text walls and more simple coloured text for different info, like addresses one colour, property names
   another... a consistent formula across the different info tabs." Every Book screen says the same kind of thing the
   same way:
     a name (a place, a property, a carrier)    ikName   teal, bold
     an address                                 ikAddr   violet, after 📍
     a date or a time                           ikTime   amber, after 🕒
     a phone number                             ikPhone  a tap-to-call link, after 📞
     a booking code, a seat, a PIN              ikCode   a small chip in fixed-width type, after 🔖
     notes and how-to text                      note     grey and smaller, under a fold when there is a lot of it
   A card is its heading, then one line per fact (fact), then the long text under a fold (fold). What is over (a stay we
   have left, a move that has gone, a day that has passed) folds down to one line, and the entry that matters now carries
   data-now: show() scrolls the list to it. */
const fact = (icon, html, cls) => (html ? `<div class="fact${cls ? ' ' + cls : ''}"><span class="fi" aria-hidden="true">${icon}</span><span class="fv">${html}</span></div>` : '');
const lbl = (t) => `<span class="lbl">${esc(t)}</span> `;
const ikName = (t) => `<span class="ik-name">${esc(t)}</span>`;
const ikTime = (t) => `<span class="ik-time">${nl(t)}</span>`;
const ikCode = (t) => (t === undefined || t === null || String(t) === '' ? '' : `<span class="ik-code">${esc(t)}</span>`);
const ikAddr = (t) => fact('📍', t ? `<span class="ik-addr">${esc(t)}</span>` : '');
const ikPhone = (t) => fact('📞', t ? tel(t) : '');
const note = (label, text) => (text ? `<div class="ik-note">${label ? `<b>${esc(label)}</b>` : ''}${tel(text).replace(/\n/g, '<br>')}</div>` : '');
const fold = (label, inner, open) => (inner ? `<details class="fold"${open ? ' open' : ''}><summary>${esc(label)}</summary><div class="fold-in">${inner}</div></details>` : '');
const cityTag = (city) => `<span class="citytag" style="background: var(--c-${Quests.CITY_KEY[city] || 'home'})">${Quests.CITY_EMOJI[city] || '📍'} ${esc(city)}</span>`;
const inkKey = () => `<div class="inkkey" aria-hidden="true"><span class="ik-name">Names</span><span class="ik-addr">📍 Addresses</span><span class="ik-time">🕒 Dates and times</span><span>📞 <a>Phones</a></span><span>🔖 <span class="ik-code">Codes</span></span></div>`;
/* A booking code is typed into airline and hotel sites again and again: a tap on one copies it (21 Nov 2026). */
function copyText(t) {
  const old = () => { try { const ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok; } catch (e) { return false; } };
  if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t).then(() => true, old);
  return Promise.resolve(old());
}
document.addEventListener('click', (e) => {
  const c = e.target && e.target.closest ? e.target.closest('.ik-code') : null;
  if (!c || c.closest('.inkkey') || c.dataset.busy) return;
  const text = c.textContent;
  copyText(text).then((ok) => {
    if (!ok) return;
    c.dataset.busy = '1'; c.classList.add('copied'); c.textContent = '✓ copied';
    setTimeout(() => { c.textContent = text; c.classList.remove('copied'); delete c.dataset.busy; }, 1100);
  });
});
/* open a list at one entry (a search result, the "next up" tile): the screen, then that card, opened if it is folded */
function jumpTo(screen, id) {
  show(screen);
  const t = id ? document.getElementById(id) : null;
  if (!t) return;
  if (t.tagName === 'DETAILS') t.open = true;
  let y = 0; for (let n = t; n && n !== document.body; n = n.offsetParent) y += n.offsetTop;
  const top = $('#top');
  window.scrollTo(0, Math.max(0, y - (top ? top.offsetHeight : 0) - 10));
  t.classList.add('found'); setTimeout(() => t.classList.remove('found'), 1600);
}
/* ---- search the Book (21 Nov 2026): one box for "pharmacy", a hotel's name, a booking code
   Everything the Book shows goes into one list of entries (built when the box is first used, from the trip data that
   is already open): what it is, a title, a line under it, the words to match, and where a tap goes. Every word typed
   must be in the entry; accents and capitals do not matter. The Vault is not searched: it is locked. */
const plain = (t) => String(t == null ? '' : t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
let bookIndex = null, bookIndexFor = null;
function buildBookIndex() {
  const F = S.family, out = [];
  const add = (kind, icon, title, sub, words, go) => out.push({ kind, icon, title: String(title || ''), sub: String(sub || ''), hay: plain([kind, title, sub].concat(words).join(' ')), go });
  F.days.forEach((d) => add('Day', '📅', `${d.label} · ${d.where}`, String(d.plan || '').split('\n')[0], [d.sleep, d.plan, d.travel, d.heads_up], () => jumpTo('days', 'day-' + d.date)));
  (F.events || []).forEach((e) => add('Event', '🎟️', e.event, `${fmtDate(e.date)} · ${e.time || ''}`, [e.venue, e.who, e.seats], () => jumpTo('days', 'day-' + e.date)));
  F.stays.forEach((st) => add('Stay', '🛏️', st.property, `${st.city} · ${fmtDate(st.checkin_date)} → ${fmtDate(st.checkout_date)}`, [st.address, st.address_ja, st.phone, st.conf, st.notes, st.arrive, st.leave], () => jumpTo('stays', 'stay-' + st.n)));
  F.moves.forEach((m, i) => add('Move', moveGlyph(m.mode), `${m.frm} → ${m.to}`, `${m.label} · ${m.depart} · ${m.carrier}`, [m.ref, m.seats, m.notes, m.check, m.status], () => jumpTo('moves', 'move-' + i)));
  (F.transfers || []).forEach((t) => add('Transfer', '🚆', t.route, `${t.label} · ${t.time || ''}`, [t.how, t.status], () => jumpTo('moves', 'transfers')));
  (F.taxi_cards || []).forEach((c) => add('Taxi card', '🚕', c.title_en, c.address_en, [c.name_ja, c.name_fr, c.address_ja, c.notes, c.base], () => openTaxiCard(c)));
  (F.phrases || []).forEach((ph) => add('Phrase', '🗣️', ph.en, ph.ja || ph.fr || '', [ph.romaji, ph.say], () => jumpTo('taxi', 'phrases')));
  (F.gates || []).forEach((g) => add('To do', '✅', g.what, [g.label, g.when].filter(Boolean).join(' · '), [g.where, g.need, g.priority, g.status], () => show('gates')));
  for (const [cc, E] of Object.entries(F.emergency || {})) {
    const where = COUNTRY_LABEL[cc] || E.name || cc, num = () => openNumbers();
    (E.numbers || []).forEach((n) => add('Number', '📞', n.who, `${n.phone} · ${where}`, [n.ref], num));
    (E.hospitals || []).forEach((h) => add('Hospital', '🏥', h.name, h.address_en, [h.phone, h.notes, h.base, where, 'doctor emergency sick'], num));
    (E.pharmacies || []).forEach((h) => add('Pharmacy', '💊', h.name, h.address_en, [h.phone, h.hours, h.notes, h.base, where, 'chemist medicine'], num));
    (E.health_lines || []).forEach((h) => add('Health line', '📞', h.name, `${h.number} · ${h.region || where}`, [h.hours, 'nurse advice'], num));
    (E.consulates_verified || []).concat(E.consulates || []).forEach((c) => add('Consulate', '🏛️', c.who || c.name, c.address_en || c.phone, [c.phone, c.ref, c.hours, where, 'embassy australian'], num));
    (E.insurers || []).forEach((c) => add('Insurance', '🛡️', c.who, c.phone, [c.ref, 'insurer claim'], num));
  }
  const P = F.protocols || {};
  for (const [id, title, words] of [['lost_kid', 'Lost kid', 'missing child'], ['sick', 'Sick or hurt', 'ill injured doctor'], ['phone_stolen', 'Phone stolen', 'lost phone sim'], ['pace', 'PACE: how we find each other', 'contact plan']]) if (P[id]) add('Protocol', '📋', title, 'Protocols', [words, JSON.stringify(P[id])], () => show(id === 'sick' ? 'sos' : 'protocols'));
  (P.disasters || []).forEach((d) => add('Protocol', '⚠️', d.title, 'SOS · disasters', [(d.steps || []).join(' ')], () => show('sos')));
  return out;
}
function searchBook(q) {
  if (!bookIndex || bookIndexFor !== S.family) { bookIndex = buildBookIndex(); bookIndexFor = S.family; }
  const words = plain(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits = bookIndex.filter((e) => words.every((w) => e.hay.indexOf(w) >= 0));
  /* best first: the more of the words are in the title the better, and a place to sleep or a way to travel before a day that mentions it */
  const WEIGHT = { Stay: 5, Move: 5, 'Taxi card': 4, Event: 4, Hospital: 4, Pharmacy: 4, Day: 1 };
  const score = (e) => { const t = plain(e.title); return words.filter((w) => t.indexOf(w) >= 0).length * 10 + (WEIGHT[e.kind] || 3); };
  return hits.map((e, i) => [score(e), i, e]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, 40).map((x) => x[2]);
}
/* the list scrolls to the entry marked data-now, just under the header (Andy: "users need to scroll a long way to find the current dates entry") */
function scrollToNow(root) {
  const t = root && root.querySelector('[data-now]');
  if (!t) return;
  let y = 0; for (let n = t; n && n !== document.body; n = n.offsetParent) y += n.offsetTop;
  const top = $('#top'), bn = $('#banner');
  const head = (top ? top.offsetHeight : 0) + (bn && !bn.classList.contains('hidden') ? bn.offsetHeight : 0);
  window.scrollTo(0, Math.max(0, y - head - 10));
}
const moveGlyph = (mode) => (/train|rail|shinkansen/i.test(mode || '') ? '🚆' : /coach|bus/i.test(mode || '') ? '🚌' : '✈️');   // one move's picture, everywhere (Home, Postcards, the globe)
/* One phrase card. Japanese cards carry ja + romaji, French cards (Montréal) fr + a plain pronunciation line. */
function phraseCard(p, show) {
  const lang = p.lang || 'ja', main = lang === 'fr' ? p.fr : p.ja, sub = lang === 'fr' ? p.say : p.romaji;
  return `<div class="card phrase${lang !== show ? ' hidden' : ''}" data-lang="${lang}"><div class="small muted">${esc(p.en || '')}</div><div class="${lang}">${esc(main || '')}</div><div class="tiny muted">${esc(sub || '')}</div></div>`;
}
function coordLine(c) { return c && c.lat != null && c.lat !== '' ? `${(+c.lat).toFixed(5)}, ${(+c.lon).toFixed(5)}` : ''; }
/* ------------------------------------------------------------------ the back gesture
   1 Nov 2026, Andy: "by habit I swipe backwards on the android phone all the time to go to the previous page, but this
   always crashed the app and it needs to be reloaded every time." An installed PWA with nothing in its history closes
   on Android's back gesture (it looks like a crash). Every screen change, modal and overlay now pushes a history entry
   and popstate walks back through them: overlay → modal → the screen we came from → Home. Back from Home with nothing
   open stays in the app (Android's home gesture leaves it). A modal or overlay closed with its own button leaves a
   stale entry behind; the next open reuses it when it is on top, and a pop that lands on one keeps going back. */
const Nav = {
  push(nav, screen) { try { history.pushState({ nav, screen: screen || null, t: Date.now() }, ''); } catch (e) {} },
  top() { return (history.state && history.state.nav) || ''; },
  modalOpen() { return !$('#modal').classList.contains('hidden'); },
  pushModal() { if (!Nav.modalOpen() && Nav.top() !== 'modal') Nav.push('modal'); },
  pushOverlay() { if (Nav.top() !== 'overlay') Nav.push('overlay'); },
  start() {
    try { history.replaceState({ nav: 'root' }, ''); history.pushState({ nav: 'screen', screen: 'home' }, ''); } catch (e) {}
    window.addEventListener('popstate', (e) => Nav.onPop(e.state));
  },
  onPop(st) {
    if (!st || !st.nav) { history.back(); return; }                         // not one of ours (a # link): keep going
    if (st.nav === 'root') { Nav.push('screen', 'home'); if (S.family && S.screen !== 'home') show('home', true); return; }
    if (!S.family) return;                                                  // locked: nothing to walk back through
    const overlay = window.Journal && Journal.overlayOpen();
    if (overlay) {
      if (st.nav === 'overlay') return;
      if (!Journal.overlayBack()) { Nav.push('overlay'); return; }          // kept the drawing: put the entry back
      if (st.nav === 'modal' && Nav.modalOpen()) return;                    // back to the modal underneath
    } else if (st.nav === 'overlay') { history.back(); return; }            // stale: closed with its own ✕
    if (Nav.modalOpen()) closeModal();
    if (st.nav === 'modal') { history.back(); return; }                     // stale: closed with its own button
    if (st.nav === 'screen' && st.screen !== S.screen) show(st.screen, true);
  },
};

const GUEST_SCREENS = ['home', 'map', 'quests', 'passport', 'story', 'book', 'days', 'moves', 'stays', 'where', 'settings'];   // v62: everything a guest's phone can open; the rest of the app is not drawn there at all (v68: the Passport too, for reading)
function show(screen, fromHistory) {
  if (S.guest && GUEST_SCREENS.indexOf(screen) < 0) screen = 'home';
  if (!fromHistory && S.screen !== screen) Nav.push('screen', screen);
  if (S.screen !== screen && window.Journal) Journal.onLeave(S.screen);
  if (S.screen === 'where' && screen !== 'where' && window.Globe) Globe.leave();   // frees the globe's WebGL map
  document.querySelectorAll('.screen').forEach((el) => el.classList.add('hidden'));
  const el = $('#screen-' + screen);
  if (el) { el.classList.remove('hidden'); if (S.screen !== screen) { el.classList.add('enter'); clearTimeout(el._enter); el._enter = setTimeout(() => el.classList.remove('enter'), 1100); } }
  const BOOK = ['days', 'moves', 'stays', 'taxi', 'protocols', 'vault', 'tickets', 'settings', 'gates', 'where'], QUEST = ['quests', 'passport'];
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.screen === screen || (b.dataset.screen === 'book' && BOOK.includes(screen)) || (b.dataset.screen === 'quests' && QUEST.includes(screen))));
  S.screen = screen;
  if (screen !== 'settings') S.setupOpen = false;    // the grandparents' PIN-gated set-up closes with Settings
  window.scrollTo(0, 0);
  if (screen === 'days') renderDays();               // drawn afresh, so "today", "now" and "next" are right at the tap, then scrolled to
  if (screen === 'moves') renderMoves();
  if (screen === 'stays') renderStays();
  if (screen === 'days' || screen === 'moves' || screen === 'stays') scrollToNow(el);
  if (screen === 'sos') renderSOS();
  if (screen === 'home') renderHome();
  if (screen === 'quests') Quests.renderQuests();
  if (screen === 'passport') Quests.renderPassport();
  if (screen === 'book') renderBook();
  if (screen === 'gates') renderGates();
  if (screen === 'vault') renderVault();
  if (screen === 'tickets') Tickets.render();
  if (screen === 'settings') renderSettings();
  if (screen === 'story') Journal.renderStory();
  if (screen === 'map') { mountMap(); if (S.guest && S.mapMounted) guestDot(); }
  if (screen === 'where' && window.Globe) Globe.enter(currentContext(), S.family);
  if (window.DossierMap) window.DossierMap.setVisible(screen === 'map');
}
function focusOnMap(placeId) { if (!hasMap()) return; show('map'); const go = () => window.DossierMap && window.DossierMap.focusPlace(placeId); S.mapMounted ? setTimeout(go, 400) : setTimeout(go, 1500); }
function openModal(html) { endAsk(null); Nav.pushModal(); $('#modal-inner').innerHTML = `<button class="btn close" id="modal-close">Close</button>${html}`; $('#modal').classList.remove('hidden'); $('#modal-close').onclick = closeModal; }
function closeModal() { $('#modal').classList.add('hidden'); $('#modal-inner').innerHTML = ''; endAsk(null); }
/* A question asked in the app's own modal (15 Nov 2026), in place of the browser's prompt(): some app views, the kids'
   tablet's among them, show no prompt at all, so "+1 new food" and the PIN questions did nothing there. Resolves to the
   text typed, or null when it is cancelled, closed, or replaced by another modal. */
function endAsk(v) { const done = S.ask; if (done) { S.ask = null; done(v); } }
function askText(title, opts) {
  opts = opts || {};
  return new Promise((resolve) => {
    openModal(`<h2 class="h2">${esc(title)}</h2><form id="ask-form" autocomplete="off"><input id="ask-in" class="input${opts.pin ? ' pin' : ''}" ${opts.pin ? 'type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4"' : `type="text" maxlength="${opts.max || 60}"`} placeholder="${esc(opts.placeholder || '')}"><div class="row"><button class="btn primary" type="submit">${esc(opts.ok || 'OK')}</button><button class="btn" type="button" id="ask-cancel">Cancel</button></div></form>`);
    S.ask = resolve;
    const input = $('#ask-in');
    $('#ask-form').onsubmit = (e) => { e.preventDefault(); const v = input.value; S.ask = null; closeModal(); resolve(v); };
    $('#ask-cancel').onclick = closeModal;
    setTimeout(() => { try { input.focus(); } catch (e) { /* no keyboard yet */ } }, 60);
  });
}
function applyTheme() { const t = settings.theme; if (t === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t); }
function applyBigText() { document.documentElement.classList.toggle('big-text', settings.bigText); }

/* ------------------------------------------------------------------ dates and time zones */
/* One clock formatter per time zone and use, kept (15 Nov 2026): building one is the slow part, the screens ask for the date
   dozens of times per redraw, and the old tablet builds them slowly. */
const dtfCache = {};
function dtf(kind, tz) {
  const k = kind + '|' + tz;
  return dtfCache[k] || (dtfCache[k] = kind === 'date' ? new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    : new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }));
}
function localDate(tz, d = new Date()) {
  if (S.preview) return S.preview;            // Settings: preview a trip day
  const p = dtf('date', tz).formatToParts(d);
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
function localTime(tz, d = new Date()) { if (S.preview) return '12:00'; return dtf('time', tz).format(d); }
const fmtDateMemo = {};
function fmtDate(iso) { if (!iso) return ''; return fmtDateMemo[iso] || (fmtDateMemo[iso] = new Date(iso + 'T12:00:00Z').toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })); }
function tzOf(city) { return TZ[city] || TZ.Home; }
function currentStay(now = new Date()) {
  for (const s of S.family.stays) {
    const ld = localDate(tzOf(s.city), now);
    if (s.checkin_date <= ld && ld < s.checkout_date) return s;
  }
  return null;
}
/* A move, by the clock of the place it leaves from: the city named in its "from" gives the time zone and the country. */
function placeCity(text) { const s = String(text || '').toLowerCase(); return Object.keys(TZ).find((c) => c !== 'Home' && s.includes(c.toLowerCase())) || null; }
const placeCountry = (text) => COUNTRY[placeCity(text)] || 'AU';
function moveDeparted(m, now = new Date()) {
  const tz = tzOf(placeCity(m.frm)), ld = localDate(tz, now);
  if (ld !== m.date) return ld > m.date;
  const dep = (String(m.depart || '').match(/\d{1,2}:\d{2}/) || ['99:99'])[0].padStart(5, '0');   // no time given: not gone until the day is over
  return localTime(tz, now) >= dep;
}
/* Where the beds say we are. On a day with no bed, or the first hours of a new one, this is already the next place. */
function bedContext(now) {
  const stay = currentStay(now);
  if (stay) return { stay, city: stay.city, tz: tzOf(stay.city), country: COUNTRY[stay.city] || 'CA', date: localDate(tzOf(stay.city), now) };
  const F = S.family, first = F.stays[0];
  const homeDate = localDate(TZ.Home, now);
  if (homeDate < first.checkin_date) return { stay: null, city: 'Home', tz: TZ.Home, country: 'AU', date: homeDate, before: true };
  // travel day without a bed (30 Dec in the air) or after the trip
  const next = F.stays.find((s) => s.checkin_date >= homeDate);
  const city = next ? next.city : 'Home';
  let date = localDate(tzOf(city), now);
  if (date < F.trip.start) date = F.trip.start;      // flying east over the date line: the calendar there is still on yesterday, but the trip has begun
  return { stay: null, city, tz: tzOf(city), country: COUNTRY[city] || 'AU', date, inAir: !!next };
}
/* The place we are leaving today, while the last move out of its country has not gone yet (15 Nov 2026). The beds alone put
   the family in the next country from midnight: on the morning of the flight to Japan the SOS screen offered 119 and
   Japanese phrases in Toronto, on the first morning it offered 911 at home, and on the last it offered 000 in Tokyo. */
function leavingContext(now) {
  const F = S.family;
  let from = null;
  for (const s of F.stays) { const tz = tzOf(s.city); if (localDate(tz, now) === s.checkout_date) from = { stay: null, city: s.city, tz, country: COUNTRY[s.city] || 'CA', date: s.checkout_date, leaving: true }; }
  if (!from) { const homeDate = localDate(TZ.Home, now); if (homeDate === F.trip.start && homeDate <= F.stays[0].checkin_date) from = { stay: null, city: 'Home', tz: TZ.Home, country: 'AU', date: homeDate, leaving: true }; }
  if (!from) return null;
  const outs = (F.moves || []).filter((m) => m.date === from.date && placeCountry(m.frm) === from.country);
  return outs.some((m) => !moveDeparted(m, now)) ? from : null;
}
let ctxMemo = null;                                  // the answer holds for a few seconds: one redraw asks for it many times
function currentContext(now) {
  const live = !now, key = live ? Math.floor(Date.now() / 5000) + '|' + (S.preview || '') : null;
  if (live && ctxMemo && ctxMemo.key === key && ctxMemo.F === S.family) return ctxMemo.ctx;
  now = now || new Date();
  let ctx = bedContext(now);
  const from = leavingContext(now);
  if (from && from.country !== ctx.country) ctx = Object.assign(from, { stay: ctx.stay || null });   // only across a border (within a country tonight's bed is the better answer); the bed for tonight stays on the Tonight tile
  if (live) ctxMemo = { key, F: S.family, ctx };
  return ctx;
}
function nextMove() { return S.family.moves.find((m) => !moveDeparted(m)) || null; }   // the first one that has not left yet, by its own clock

/* ------------------------------------------------------------------ the legs of the trip, by their own clocks (v61, 2 Dec 2026)
   Andy, in Vancouver on the morning of the bus to Whistler: "the cards said whistler… This should be timed as per the
   itinerary like the world map". A postcard asks where the family was when it was written (journal.js placeAt), so the
   moves are read here once into legs with real instants. It is the reading globe.js makes for the globe (its legs()),
   kept in this file as well because the old tablet has no globe. A move between two places in one city is not a leg. */
const AIRPORT_CITY = { TSV: 'Townsville', BNE: 'Brisbane', CNS: 'Cairns', YVR: 'Vancouver', YYZ: 'Toronto', YTZ: 'Toronto', LGA: 'New York', JFK: 'New York', EWR: 'New York', YYC: 'Calgary', NRT: 'Tokyo', HND: 'Tokyo', NGO: 'Nagoya', YUL: 'Montréal' };
const LEG_CITIES = ['Townsville', 'Brisbane', 'Cairns', 'Vancouver', 'Whistler', 'Toronto', 'New York', 'Montréal', 'Montreal', 'Calgary', 'Tokyo', 'Nagoya', 'Newark', 'Narita', 'Haneda'];
const LEG_ALIAS = { Montreal: 'Montréal', Newark: 'New York', Narita: 'Tokyo', Haneda: 'Tokyo' };
function moveCity(text) {                            // a move's frm or to → the city it means: the airport code first, then a name in it
  const s = String(text || ''), code = s.match(/\(([A-Z]{3})\)/), low = s.toLowerCase();
  const c = (code && AIRPORT_CITY[code[1]]) || LEG_CITIES.find((x) => low.includes(x.toLowerCase())) || null;
  return LEG_ALIAS[c] || c;
}
function dateAt(tz, ms) {                            // the calendar date there at that instant (localDate answers for a previewed day; this never does)
  const p = dtf('date', tz).formatToParts(new Date(ms)), g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
function wallMs(date, text, tz) {                    // "2026-12-30" and "14:45" (or "~14:45", "16:55 +1") on the clocks of tz → that instant; null when there is no time in it
  const m = String(text || '').match(/(\d{1,2}):(\d{2})/);
  if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return null;
  const plus = +((String(text).match(/\+\s*(\d)/) || [0, 0])[1]), p = date.split('-').map(Number), wall = Date.UTC(p[0], p[1] - 1, p[2] + plus, +m[1], +m[2]);
  let at = wall;
  for (let i = 0; i < 2; i++) {                      // what the clocks there read at the guess, and how far that is from the time wanted; twice settles a clock change
    const d = dateAt(tz, at).split('-').map(Number), t = dtf('time', tz).format(new Date(at)).split(':').map(Number);
    at -= Date.UTC(d[0], d[1] - 1, d[2], t[0] % 24, t[1]) - wall;
  }
  return at;
}
let legMemo = null;                                  // read once per set of family data
function tripLegs() {
  const F = S.family;
  if (legMemo && legMemo.F === F) return legMemo.L;
  const L = [];
  for (const m of ((F && F.moves) || [])) {
    const from = moveCity(m.frm), to = moveCity(m.to);
    if (!from || !to || from === to || !/^\d{4}-\d{2}-\d{2}$/.test(String(m.date || ''))) continue;
    let dep = wallMs(m.date, m.depart, tzOf(from)), arr = wallMs(m.date, m.arrive, tzOf(to));
    const timed = dep != null || arr != null;        // a move with no times in it moves nothing on the clock: its day keeps the day's place
    if (dep == null && arr == null) dep = arr = wallMs(Quests.addDays(m.date, 1), '00:00', tzOf(from));   // no times at all: not gone until the day is over (as moveDeparted has it)
    else if (dep == null) dep = arr;                 // only an arrival: there from then
    else if (arr == null) arr = dep;                 // only a departure: gone, and there, from then
    else if (arr <= dep) arr += 86400000;            // an arrival past midnight written without "+1"
    L.push({ from, to, dep, arr, timed, date: m.date, mode: m.mode || '', air: moveGlyph(m.mode) === '✈️' });
  }
  L.sort((a, b) => a.dep - b.dep);
  legMemo = { F, L };
  return L;
}

/* ------------------------------------------------------------------ IndexedDB key store */
let dbOpen = null;                                  // one connection, shared with media.js
function idb() {
  if (dbOpen) return dbOpen;
  dbOpen = new Promise((res, rej) => {
    const r = indexedDB.open('dossier', 2);           // v2 (1 Nov 2026): the media store for photos and drawings
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('media')) db.createObjectStore('media', { keyPath: 'id' });
    };
    r.onsuccess = () => {
      const db = r.result;
      db.onversionchange = () => { db.close(); dbOpen = null; };
      db.onclose = () => { dbOpen = null; };          // iOS drops the connection after a spell in the background: the next call opens a new one (15 Nov 2026; it used to fail until the app was closed)
      res(db);
    };
    r.onerror = () => { dbOpen = null; rej(r.error); };
  });
  return dbOpen;
}
/* One transaction on one store: run(transaction) is called in the same breath that creates it, so its requests are placed
   while it is still open. A connection the system has closed without telling the page throws at that point: a fresh one is
   opened and it is tried once more (media.js uses this too). */
async function idbRun(store, mode, run) {
  let db = await idb(), t;
  try { t = db.transaction(store, mode); }
  catch (e) { dbOpen = null; db = await idb(); t = db.transaction(store, mode); }
  return run(t);
}
function kvDo(mode, fn) { return idbRun('kv', mode, (t) => new Promise((res, rej) => { const r = fn(t.objectStore('kv')); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); })); }
const kvGet = (k) => kvDo('readonly', (s) => s.get(k));
const kvSet = (k, v) => kvDo('readwrite', (s) => s.put(v, k)).then(() => {});
const kvDel = (k) => kvDo('readwrite', (s) => s.delete(k)).then(() => {});
const kvKeys = () => kvDo('readonly', (s) => s.getAllKeys());   // vaultdocs.js: the sealed documents kept under "vdoc:<id>"

/* ------------------------------------------------------------------ crypto */
const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64e = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(s); };
async function loadEnvelope(edition) { const r = await fetch(`./${edition}.enc`); if (!r.ok) throw new Error(`${edition}.enc not found`); return r.json(); }
async function deriveKey(passphrase, env) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: b64d(env.salt), iterations: env.iter }, base,
    { name: 'AES-GCM', length: 256 }, false, ['decrypt']);   // non-extractable: it can be stored, never read out
}
async function decryptWith(key, env) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(env.iv) }, key, b64d(env.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}
async function pinHash(pin, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return b64e(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PIN_ITER }, base, 256));
}
async function setPin(edition, pin) { const salt = crypto.getRandomValues(new Uint8Array(16)); await kvSet('pin:' + edition, { salt, hash: await pinHash(pin, salt), tries: 0 }); }
async function checkPin(edition, pin) {
  const rec = await kvGet('pin:' + edition);
  if (!rec) return 'nopin';
  if ((await pinHash(pin, rec.salt)) === rec.hash) { rec.tries = 0; await kvSet('pin:' + edition, rec); return 'ok'; }
  rec.tries = (rec.tries || 0) + 1;
  if (rec.tries >= PIN_MAX_TRIES) { await kvDel('pin:' + edition); await kvDel('key:' + edition); return 'wiped'; }
  await kvSet('pin:' + edition, rec);
  return `wrong:${PIN_MAX_TRIES - rec.tries}`;
}
async function forgetDevice() {
  for (const k of ['key:family', 'key:vault', 'pin:family', 'pin:vault', 'guest:env', 'key:follow']) await kvDel(k);
  if (window.Guests) await Guests.forget();           // what the guests wrote, as this phone last heard it
  if (window.VaultDocs) await VaultDocs.forget();     // the sealed tickets and their key
  try { await Media.wipeAll(); } catch (e) { /* no media store yet */ }   // everything, the full-size originals too: their key leaves with the device
  localStorage.clear();
  location.reload();
}
/* The trip book (book.js): made here, then handed over by a tap of its own, because the share sheet only opens straight
   after a tap and collecting the pictures takes a while. */
async function makeTripBook() {
  const b = $('#opt-book'), msg = $('#book-msg');
  if (!b || !window.TripBook || b.disabled) return;
  b.disabled = true; msg.textContent = 'Collecting the postcards…';
  let file = null;
  try { file = await TripBook.make((done, total) => { const m = $('#book-msg'); if (m) m.textContent = `Collecting pictures: ${done} of ${total}…`; }); }
  catch (e) { const m = $('#book-msg'); if (m) m.textContent = 'Could not make the book: ' + ((e && e.message) || e); const bb = $('#opt-book'); if (bb) bb.disabled = false; return; }
  const box = $('#book-msg'); if (!box) return;
  const mb = file.size / 1048576;
  box.innerHTML = `<div>Ready: ${mb < 1 ? Math.round(file.size / 1024) + ' KB' : mb.toFixed(1) + ' MB'}.</div><button class="btn primary block" id="book-save">📤 Save the trip book</button><div class="tiny muted">Keep it somewhere safe (Files, Drive, email to yourself). Open it in a browser and use Print, then Save as PDF, for a printable book.</div>`;
  const bb = $('#opt-book'); if (bb) bb.disabled = false;
  $('#book-save').onclick = async () => {
    try {
      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: 'World Adventure trip book' });
      else Media.saveDownload(file, file.name);
    } catch (e) { if (!e || e.name !== 'AbortError') Media.saveDownload(file, file.name); }
  };
}
function forgetQuestion() {                          // says what would be lost for good (15 Nov 2026)
  const up = Media.pendingCount(), orig = Media.originalsSummary().waiting, lost = [];
  if (up) lost.push(`${up} picture${up === 1 ? ' has' : 's have'} not been uploaded yet`);
  if (orig) lost.push(`${orig} full-size photo${orig === 1 ? ' is' : 's are'} not in Photos yet`);
  return 'Forget this device? You will need the passphrase again.' + (lost.length ? `\n\n${lost.join(' and ')}: ${up + orig === 1 ? 'it' : 'they'} would be lost for good. Sync and save to Photos first.` : '');
}

/* ------------------------------------------------------------------ unlock flow (family) */
const ui = { sub: $('#unlock-sub'), fpp: $('#form-passphrase'), fset: $('#form-setpin'), fpin: $('#form-pin'), fguest: $('#form-guest'), err: $('#unlock-error'), alt: $('#unlock-alt'), sw: $('#unlock-switch') };
function unlockMode(mode, msg) {                     // 'passphrase' | 'setpin' | 'pin' | 'guest' (the guest door) | 'closed' (a message only)
  [ui.fpp, ui.fset, ui.fpin, ui.fguest].forEach((f) => f.classList.add('hidden'));
  ui.err.classList.add('hidden');
  if (mode === 'passphrase') ui.fpp.classList.remove('hidden');
  if (mode === 'setpin') ui.fset.classList.remove('hidden');
  if (mode === 'pin') { ui.fpin.classList.remove('hidden'); setTimeout(() => $('#pin').focus(), 50); }
  if (mode === 'guest') { ui.fguest.classList.remove('hidden'); setTimeout(() => { try { (S.joinInvite ? $('#gpin') : $('#gcode')).focus(); } catch (e) { /* no keyboard yet */ } }, 50); }
  const other = mode === 'passphrase' ? 'guest' : (mode === 'guest' || mode === 'closed') ? 'family' : '';   // the small link under the form: the other door
  ui.alt.classList.toggle('hidden', !other);
  ui.sw.dataset.to = other;
  ui.sw.textContent = other === 'guest' ? 'Following along as a guest? Enter a guest code' : 'One of the family? Use the family passphrase';
  ui.sub.textContent = msg || '';
  const door = mode === 'guest' || mode === 'closed';                       // the guest door: no SOS or points button above it, and it does not say "Family"
  document.documentElement.classList.toggle('guest-door', door);
  const ed = $('#top-edition'); if (ed) ed.textContent = door ? 'Guest' : 'Family';
}
function unlockError(msg) { ui.err.textContent = msg; ui.err.classList.remove('hidden'); }

/* ---- the guest copy is gone (28 Nov 2026, v60; Andy: "remove the guest login completely"). From 21 Nov a friend could
   look around in a copy of the trip, opened with a code on the first screen and kept in this phone's own store
   ('guest:env', localStorage.edition = 'guest'). A phone that opened one starts again as a new phone: everything it
   kept is cleared and it asks for the family passphrase like any other. */
async function wipeLocal() {                         // forgetDevice without the reload
  for (const k of ['key:family', 'key:vault', 'pin:family', 'pin:vault', 'guest:env', 'key:follow']) await kvDel(k);
  if (window.Guests) await Guests.forget();
  if (window.VaultDocs) await VaultDocs.forget();
  try { await Media.wipeAll(); } catch (e) { /* no media store yet */ }
  localStorage.clear();
  S.preview = null; Quests.reload();
}
/* ------------------------------------------------------------------ the guest door (v62, 3 Dec 2026)
   Andy: "Let build a guest login. This is for friends and family to follow along." A guest is sent a link that ends in
   #join=<invite> and is told the guest PIN. The two together ("follow:<invite>:<pin>") open follow.enc, a small sealed
   file of its own made by build.py from what the kids' tablet already shows: the days, moves and stays, with no
   address, phone number, booking, ticket or Vault in it. The key is kept on the phone, so it opens without the PIN
   from then on. A guest's phone never sees family.enc's key, the room of the sync relay, or the Vault.
   A phone that already holds the family's key ignores a guest link. The code can also be typed on the first screen
   (an iPhone's Home Screen icon starts without the link). Until follow.enc is on the site the door says "not open yet".
   When the family ends guest access (the relay answers 410, or follow.enc has been sealed again with a new invitation)
   the phone clears what it kept and returns to the first screen. */
const JOIN_ABC = 'abcdefghjkmnpqrstvwxyz23456789';
function cleanInvite(v) { const c = String(v || '').toLowerCase().replace(/[^a-z0-9]/g, ''); return c.length === 20 && c.split('').every((ch) => JOIN_ABC.indexOf(ch) >= 0) ? c : ''; }
function readJoin() { const m = /[#&]join=([^&]*)/.exec(location.hash || ''); if (!m) return ''; let v = m[1]; try { v = decodeURIComponent(v); } catch (e) { /* as written */ } return cleanInvite(v); }
function stripJoin() { try { if (/join=/.test(location.hash)) history.replaceState(history.state, '', location.pathname + location.search); } catch (e) { /* the link stays in the bar */ } }
async function loadFollow() {                         // → the sealed guest file; null: the site has none (the door is closed). Throws when the site could not be asked.
  const r = await fetch('./follow.enc');
  if (r.status === 404 || r.status === 410) return null;
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
/* What a guest's phone keeps of the guest file: these fields by name and no others, whatever the file holds (build.py
   already leaves the rest out; this is the second lock). Everything the screens expect to find is there, empty. */
function guestData(d) {
  const str = (v) => String(v == null ? '' : v), take = (list, keys) => (Array.isArray(list) ? list : []).filter((x) => x && typeof x === 'object').map((x) => { const o = {}; for (const k of keys) o[k] = str(x[k]); return o; });
  const t = (d && d.trip) || {}, sy = t.sync || {};
  return { guest: 1,
    trip: { start: str(t.start), end: str(t.end), people: Array.isArray(t.people) && t.people.length ? t.people.map(str) : undefined, sync: { url: str(sy.url), pass: str(sy.pass), media: sy.media } },
    days: take(d.days, ['date', 'label', 'where', 'sleep', 'plan', 'travel', 'heads_up']),
    moves: take(d.moves, ['date', 'label', 'carrier', 'frm', 'to', 'depart', 'arrive', 'mode', 'status']),
    stays: take(d.stays, ['n', 'city', 'property', 'nights', 'checkin_date', 'checkin_from', 'checkout_date', 'checkout_by']),
    events: take(d.events, ['date', 'time', 'event', 'venue']),
    transfers: [], taxi_cards: [], phrases: [], gates: [], protocols: {}, emergency: {}, journal: {}, overlay: { type: 'FeatureCollection', features: [] } };
}
function guestDoor(invite, msg) {
  S.joinInvite = cleanInvite(invite);
  $('#guest-code-row').classList.toggle('hidden', !!S.joinInvite);
  unlockMode('guest', msg || (S.joinInvite ? 'You are invited to follow along. The guest PIN, please.' : 'Following along as a guest'));
}
function takeEndedNote() { let was = false; try { was = sessionStorage.getItem('guestEnded') === '1'; sessionStorage.removeItem('guestEnded'); } catch (e) { was = false; } return was; }
async function guestEnded() {                         // the family ended guest access: nothing of it stays on this phone
  try { sessionStorage.setItem('guestEnded', '1'); } catch (e) { /* the first screen then says less */ }
  try { await kvDel('key:follow'); if (window.Guests) await Guests.forget(); await Media.wipeAll(); } catch (e) { /* what could be cleared has been */ }
  try { localStorage.clear(); } catch (e) { /* blocked */ }
  location.reload();
}
async function startGuest(invite) {
  let env;
  try { env = await loadFollow(); } catch (e) { env = undefined; }
  S.followEnv = env || null;
  const key = await kvGet('key:follow');
  if (key) {
    if (env === undefined) return unlockMode('closed', 'Could not reach the guest view just now. Check the internet and open the app again.');
    if (!env) return unlockMode('closed', 'Guest access is closed just now. Open the app again later.');   // the site has no guest file at this moment (between two builds, say): nothing on this phone is cleared for that
    let d = null;
    try { d = await decryptWith(key, env); if (!d || d.guest !== 1) d = null; } catch (e) { d = null; }
    if (!d) return guestEnded();                     // sealed again with a new invitation: this phone's key no longer opens it
    S.family = guestData(d); S.guest = true; stripJoin();
    return enterApp();
  }
  const ended = takeEndedNote();
  if (env === undefined) return unlockMode('closed', 'Could not reach the guest view just now. Check the internet and open the link again.');
  if (!env) return unlockMode('closed', ended ? 'Guest access has ended. Thank you for following along.' : 'Guest access is not open yet. The family will say when it is.');
  guestDoor(invite, ended ? 'Guest access with the old invitation has ended. A new link and PIN from the family open it again.' : '');
}
async function start() {
  if (localStorage.getItem('edition') === 'guest') return startFamily();   // the copy of 21 Nov: startFamily clears it
  const join = readJoin();
  let fam = null, fol = null;
  try { fam = await kvGet('key:family'); fol = await kvGet('key:follow'); } catch (e) { /* no key store: the family screen says so */ }
  if (!fam && (fol || join)) return startGuest(join);                     // a phone that holds the family's key stays a family phone, whatever link it is given
  return startFamily();
}
async function startFamily() {
  const wasGuest = localStorage.getItem('edition') === 'guest';
  if (wasGuest) await wipeLocal();
  const env = await loadEnvelope('family');
  S.familyEnv = env;
  const key = await kvGet('key:family');
  const pinRec = await kvGet('pin:family');
  if (key && (settings.autoFamily || !pinRec)) {
    try { S.family = await decryptWith(key, env); return enterApp(); } catch (e) { await kvDel('key:family'); await kvDel('guest:env'); }
  }
  if (key && pinRec) { unlockMode('pin', 'Family view'); $('#pin-hint').textContent = ''; return; }
  unlockMode('passphrase', wasGuest ? 'The guest copy has ended. The app now needs the family passphrase.' : takeEndedNote() ? 'Guest access has ended. Thank you for following along.' : 'First unlock on this device');
}
ui.sw.onclick = () => {                               // the other door
  const go = ui.sw.dataset.to === 'guest' ? startGuest(readJoin()) : startFamily();
  go.catch((e) => { unlockError(String((e && e.message) || e)); });
};
let ppBusy = false;                                   // one check at a time: each takes seconds, and a second tap used to start a second one whose answer landed on top of the first
ui.fpp.onsubmit = async (e) => {
  e.preventDefault();
  if (ppBusy) return;
  ppBusy = true; ui.err.classList.add('hidden');      // the last answer goes while the new one is worked out
  const pp = $('#pp').value;
  ui.sub.textContent = 'Checking… (a few seconds)';
  try {
    const key = await deriveKey(pp, S.familyEnv);
    S.family = await decryptWith(key, S.familyEnv);
    await kvSet('key:family', key);
    $('#pp').value = '';
    unlockMode('setpin', 'Passphrase accepted. Now a PIN for everyday use.');
  } catch (err) {
    S.family = null;
    unlockMode('passphrase', 'First unlock on this device');
    unlockError('That passphrase did not open the family data.');
  } finally { ppBusy = false; }
};
ui.fguest.onsubmit = async (e) => {                   // the invitation and the guest PIN, once per phone
  e.preventDefault();
  if (ppBusy) return;
  const invite = S.joinInvite || cleanInvite($('#gcode').value), pin = String($('#gpin').value || '').replace(/\D/g, '');
  if (!invite) return unlockError('That guest code is not complete: 20 letters and numbers, in four groups of five.');
  if (pin.length < 4) return unlockError('The guest PIN, please.');
  ppBusy = true; ui.err.classList.add('hidden');
  ui.sub.textContent = 'Checking… (a few seconds)';
  try {
    const env = S.followEnv || await loadFollow();
    if (!env) throw new Error('closed');
    const key = await deriveKey('follow:' + invite + ':' + pin, env);
    const d = await decryptWith(key, env);
    if (!d || d.guest !== 1) throw new Error('not a guest file');
    await kvSet('key:follow', key);
    S.family = guestData(d); S.guest = true;
    $('#gpin').value = ''; $('#gcode').value = '';
    stripJoin();
    enterApp();
  } catch (err) {
    S.family = null; S.guest = false;
    guestDoor(invite);
    unlockError(err && err.message === 'closed' ? 'Guest access is not open just now.' : 'That code and PIN did not open the guest view. Check them with the family.');
  } finally { ppBusy = false; }
};
let pinBusy = false;                                  // the PIN hash takes a second on a slow tablet: a second tap meanwhile is ignored
ui.fset.onsubmit = async (e) => {
  e.preventDefault();
  if (pinBusy) return;
  const a = $('#pin1').value, b = $('#pin2').value;
  if (!/^\d{4}$/.test(a)) return unlockError('Four digits, please.');
  if (a !== b) return unlockError('The two PINs differ.');
  pinBusy = true;
  try { await setPin('family', a); } finally { pinBusy = false; }
  $('#pin1').value = $('#pin2').value = '';
  enterApp();
};
ui.fpin.onsubmit = async (e) => {
  e.preventDefault();
  if (pinBusy) return;
  const pin = $('#pin').value; $('#pin').value = '';
  let r;
  pinBusy = true;
  try { r = await checkPin('family', pin); } finally { pinBusy = false; }
  if (r === 'ok') {
    const key = await kvGet('key:family');
    try { S.family = await decryptWith(key, S.familyEnv); return enterApp(); } catch (err) { await kvDel('key:family'); return unlockMode('passphrase', 'Stored key no longer matches this build. Passphrase again, please.'); }
  }
  if (r === 'wiped') return unlockMode('passphrase', 'Too many wrong PINs. The passphrase is needed again.');
  unlockError(r === 'nopin' ? 'No PIN set.' : `Wrong PIN. ${r.split(':')[1]} tries left before the passphrase is needed again.`);
};

function applyRoleChrome() {                         // 2 Nov 2026: the chrome follows the device role (Grandma and Grandpa's phone hides what it cannot use)
  document.documentElement.dataset.role = Quests.role() || 'none';
  document.documentElement.classList.remove('guest-door');
  document.documentElement.dataset.nomap = hasMap() ? '0' : '1';       // 6 Nov 2026: the nav's Map and the globe entries go where they cannot run
  document.documentElement.dataset.noglobe = hasGlobe() ? '0' : '1';
  const ed = $('#top-edition'); if (ed) ed.textContent = S.guest ? 'Guest' : Quests.isGrandDevice() ? 'Grandparents' : 'Family';   // the dot between the two is the stylesheet's (wide screens only)
}
window.addEventListener('load', () => { if (S.family) { applyRoleChrome(); if (S.screen === 'home') renderHome(); } });   // the map modules finish loading after app.js; a quick unlock must not hide them by mistake
let entered = false;
async function enterApp() {
  if (entered) return;                               // once: a second run found the media key already removed and switched photos and stories off
  entered = true;
  const sy = (S.family.trip || {}).sync || {};
  await Media.init(sy.media); delete sy.media;       // the raw media key leaves the plaintext family object at once
  if (window.Guests) {                               // v62: what the guests wrote (a family phone), or who is on this phone (a guest's)
    try { await Guests.init(!!S.guest); } catch (e) { logErr('guests: ' + ((e && e.message) || e)); }
    Guests.onChange(() => { if (S.screen === 'settings' && !Nav.modalOpen()) { const y = window.scrollY; renderSettings(); window.scrollTo(0, y); } });
  }
  Journal.init();
  $('#screen-unlock').classList.add('hidden');
  $('#nav').classList.remove('hidden');
  applyRoleChrome();
  renderAll();
  Quests.refreshTop();
  Journal.refreshBadge();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().then((ok) => { S.persisted = ok; }).catch(() => {});   // 6 Nov 2026: ask the phone to keep the keys and pictures (a low-storage phone may clear a site that has no icon)
  show('home');
  if (S.guest) { if (!Guests.hasUsers()) Guests.openUser(null); }                              // a guest's phone: a name and a face first (it can be closed: reading needs neither)
  else if (!Quests.role()) { openModal(Quests.roleCard()); Quests.wireRole($('#modal-inner')); }   // 2 Nov 2026: a fresh device says whose it is first
  else if (!Quests.isGrandDevice()) { Quests.checkNewBadges(currentContext()); setTimeout(() => Quests.checkLevelUp(), 2500); }   // badges earned by the date can tip a level too (3 Nov 2026); the show waits for the map and stories to settle
  Quests.startSync();                                // no-op unless the family blob carries a sync address
  if (window.VaultDocs && !S.guest) setTimeout(() => VaultDocs.sync(), 4000);   // sealed tickets not yet sent or fetched (again after every sync: quests.js)
  checkForUpdate();
  S.today = currentContext().date;
  setInterval(clockTick, 60000);
}
/* The app left open (15 Nov 2026): it used to keep showing the day it was opened on, yesterday's bed and plan and a stopped
   clock, until something else redrew it. Every minute while it is on screen, and whenever it comes back to the front: a new
   day redraws everything (and may bring a date badge); otherwise Home's clock line is brought up to date. */
function clockTick() {
  if (!S.family || document.hidden) return;
  const ctx = currentContext();
  if (ctx.date !== S.today) {
    S.today = ctx.date;
    rerender(); Quests.refreshTop();
    if (S.screen === 'quests') Quests.renderQuests();
    if (S.screen === 'passport') Quests.renderPassport();
    if (S.screen === 'story') Journal.renderStory();
    if (!Quests.isGrandDevice()) { Quests.checkNewBadges(ctx); Quests.checkLevelUp(); }
  } else if (S.screen === 'home' && !Nav.modalOpen() && !Journal.overlayOpen()) renderHome();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) clockTick(); });
/* The device PIN as the gate for making a device a parent phone, and for the grandparents' set-up. It only compares: it never
   touches the lock screen's try counter (15 Nov 2026: five wrong guesses here used to delete the PIN and the stored key, and
   the sixth guess, anything at all, then passed, so a child could turn the kids' tablet into a parent phone, which can
   delete every story). Five wrong guesses close this gate for five minutes. */
const pinGate = { wrong: 0, until: 0 };
async function askPin(question) {
  if (Date.now() < pinGate.until) { alert('Too many wrong tries. Try again in a few minutes.'); return false; }
  const pin = await askText(question, { pin: true });
  if (pin === null) return false;
  let ok = false;
  try { const rec = await kvGet('pin:family'); ok = !!rec && (await pinHash(String(pin), rec.salt)) === rec.hash; } catch (e) { ok = false; }
  if (ok) { pinGate.wrong = 0; return true; }
  if (++pinGate.wrong >= PIN_MAX_TRIES) { pinGate.wrong = 0; pinGate.until = Date.now() + 5 * 60 * 1000; }
  alert('That is not the PIN.');
  return false;
}

/* ------------------------------------------------------------------ rendering */
function renderAll() { rerender(); renderMap(); }
/* everything except the map (which must not be re-created once mounted) */
function rerender() {
  if (S.guest) { renderHome(); renderDays(); renderMoves(); renderStays(); renderBook(); return; }   // the only screens a guest's phone has
  renderHome(); renderDays(); renderMoves(); renderStays(); renderTaxi(); renderSOS(); renderProtocols(); renderBook(); renderGates();
}

/* ------------------------------------------------------------------ home: the "today board" (31 Oct 2026)
   Four questions, one tile each: where do we sleep, what is next, what is on today, who do we call. Plus quests,
   passport, the taxi card for tonight, the kid's own card and SOS. The header and hero take the colour of the city. */
function cityKeyOf(city) { return Quests.CITY_KEY[city] || 'home'; }
function dayOf(date) { return S.family.days.find((d) => d.date === date); }
function eventsOn(date) { return (S.family.events || []).filter((e) => e.date === date); }
function sleepsUntil(ctx, iso) { return Math.max(0, Quests.daysBetween(ctx.date, iso)); }
function setCityColour(city) {
  const key = cityKeyOf(city);
  document.documentElement.style.setProperty('--city', `var(--c-${key})`);
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.content = getComputedStyle(document.documentElement).getPropertyValue(`--c-${key}`).trim() || '#2A9D8F';
}
function dayStrip(ctx) {
  const days = S.family.days;
  let i = days.findIndex((d) => d.date === ctx.date);
  if (i < 0) i = ctx.before ? 0 : days.length - 1;
  const from = Math.max(0, Math.min(i - 3, days.length - 7));
  return `<div class="strip">` + days.slice(from, from + 7).map((d) => {
    const c = Quests.dayCity(d), cls = d.date === ctx.date ? ' today' : (d.date < ctx.date ? ' past' : '');
    return `<button class="day${cls}" data-day="${d.date}"><span class="de">${Quests.CITY_EMOJI[c] || '📍'}</span><span class="dn">${+d.date.slice(8, 10)}</span><span class="dw">${esc(fmtDate(d.date).slice(0, 3))}</span></button>`;
  }).join('') + `<button class="day more" data-go="days"><span class="de">📅</span><span class="dn">All</span><span class="dw">days</span></button></div>`;
}
function openDay(date) {
  const d = dayOf(date); if (!d) return;
  const c = Quests.dayCity(d), ev = eventsOn(date);
  openModal(`<div class="hero mini" style="--city:var(--c-${cityKeyOf(c)})"><div class="hero-emoji">${Quests.CITY_EMOJI[c] || '📍'}</div><div class="hero-text"><div class="hero-kicker">${esc(d.where)}</div><div class="hero-date">${esc(d.label)}</div><div class="hero-sub">Sleep: ${esc(d.sleep)}</div></div></div>
    <div class="card"><div class="h3">The plan</div><div>${nl(d.plan)}</div>${d.travel ? `<div class="small muted">${nl(d.travel)}</div>` : ''}${d.heads_up ? `<div class="small red">${nl(d.heads_up)}</div>` : ''}</div>` +
    ev.map((e) => `<div class="card"><div class="h3">🎟️ ${esc(e.time)} · ${esc(e.event)}</div><div>${esc(e.venue)}</div><div class="small muted">${esc(e.who)}${e.seats ? ' · ' + esc(e.seats) : ''}</div></div>`).join(''));
}
/* Grandma and Grandpa's phone (2 Nov 2026): a quiet Home. Where the family is, the time there, tonight's bed, the next move,
   the postcards. No quests, no SOS, no day strip: everything on this phone arrives through the sync and is read only. */
function whereLine(ctx, fallback) {                    // the Where tile's subtitle from the globe's clock (3 Nov 2026): on a leg, or the last arrival city
  try {
    const w = window.Globe && Globe.whereNow ? Globe.whereNow(ctx, S.family) : null;
    if (w && w.riding) { const g = w.riding; return `${g.word} ${g.glyph} · ${g.from} → ${g.to} · ${Math.round(g.f * 100)}% of the way`; }
    if (w && w.here && !ctx.before) return `Spin the globe to ${w.here}`;
  } catch (e) { /* the globe is optional */ }
  return fallback;
}
function renderGrandHome() {
  const F = S.family, ctx = currentContext(), nm = nextMove(ctx);
  const city = ctx.inAir ? 'Air' : ctx.city;
  setCityColour(city);
  const total = Quests.daysBetween(F.trip.start, F.trip.end) + 1, dayN = Quests.daysBetween(F.trip.start, ctx.date) + 1;
  let html = '';
  if (ctx.before) {
    const sleeps = sleepsUntil(ctx, F.trip.start);
    html += `<div class="hero"><div class="hero-emoji">🛫</div><div class="hero-text"><div class="hero-kicker">Getting ready · ${esc(fmtDate(ctx.date))}</div><div class="hero-date">${sleeps} sleep${sleeps === 1 ? '' : 's'} to go</div><div class="hero-sub">They fly on ${esc(fmtDate(F.trip.start))}</div></div></div>`;
  } else if (dayN > total) {
    html += `<div class="hero"><div class="hero-emoji">🏡</div><div class="hero-text"><div class="hero-kicker">Home again</div><div class="hero-date">${esc(fmtDate(ctx.date))}</div><div class="hero-sub">${total} days of adventure live on in the postcards</div></div></div>`;
  } else {
    html += `<div class="hero"><div class="hero-emoji">${Quests.CITY_EMOJI[city] || '📍'}</div><div class="hero-text"><div class="hero-kicker">Day ${dayN} of ${total} · ${esc(ctx.inAir ? 'In the air' : ctx.city)}${S.preview ? ' · preview' : ''}</div><div class="hero-date">${esc(fmtDate(ctx.date))}</div><div class="hero-sub">${esc(localTime(ctx.tz))} there · ${esc(localTime(TZ.Home))} at home</div></div></div>`;
  }
  html += installStrip();
  html += `<div class="tiles">`;
  if (hasGlobe()) html += `<button class="tile ht wide t1" data-go="where"><span class="ico">🌏</span><span class="tt">Where are they?</span><span class="ts">${esc(ctx.before ? 'The whole route on the globe' : whereLine(ctx, ctx.inAir ? 'In the air right now' : 'Spin the globe to ' + ctx.city))}</span></button>`;
  html += Journal.storiesTileHtml(ctx);
  if (!ctx.before && ctx.stay) html += `<div class="tile wide t3"><span class="ico">🛏️</span><span class="tt">Tonight</span><span class="ts">${esc(ctx.stay.property || '')}${ctx.stay.city ? ', ' + esc(ctx.stay.city) : ''}</span></div>`;
  if (nm) html += `<div class="tile wide t2"><span class="ico">${moveGlyph(nm.mode)}</span><span class="tt">Next move</span><span class="ts">${esc(nm.frm || '')} → ${esc(nm.to || '')} · ${esc(fmtDate(nm.date))}${nm.depart ? ' · ' + esc(nm.depart) : ''}</span></div>`;
  html += `</div>`;
  html += `<p class="tiny muted">Everything here arrives from the family's phones when this one syncs. Built ${esc(BUILT)} · ${esc(VERSION)}</p>`;
  const el = $('#screen-home'); el.innerHTML = html;
  const ig = $('#install-go'); if (ig) ig.onclick = promptInstall;
  wireGo(el);
  Journal.fill(el);                                // the little print on the Postcards tile (17 Nov 2026)
}
/* A guest's Home (v62). Andy: "They can see dates and calendar and full itinerary next up, tonight, next move, postcards,
   where are we", and no SOS, taxi card, I'm lost, Call or tickets. Tonight is the place's name and its town, never the
   address. Everything on it is for reading. */
function renderGuestHome() {
  const F = S.family, ctx = currentContext(), nm = nextMove();
  const city = ctx.inAir ? 'Air' : ctx.city;
  setCityColour(city);
  const total = Quests.daysBetween(F.trip.start, F.trip.end) + 1, dayN = Quests.daysBetween(F.trip.start, ctx.date) + 1;
  let html = '';
  if (ctx.before) {
    const sleeps = sleepsUntil(ctx, F.trip.start);
    html += `<div class="hero"><div class="hero-emoji">🛫</div><div class="hero-text"><div class="hero-kicker">Getting ready · ${esc(fmtDate(ctx.date))}</div><div class="hero-date">${sleeps} sleep${sleeps === 1 ? '' : 's'} to go</div><div class="hero-sub">They fly on ${esc(fmtDate(F.trip.start))}</div></div></div>`;
  } else if (dayN > total) {
    html += `<div class="hero"><div class="hero-emoji">🏡</div><div class="hero-text"><div class="hero-kicker">Home again</div><div class="hero-date">${esc(fmtDate(ctx.date))}</div><div class="hero-sub">${total} days of adventure live on in the postcards</div></div></div>`;
  } else {
    html += `<div class="hero"><div class="hero-emoji">${Quests.CITY_EMOJI[city] || '📍'}</div><div class="hero-text"><div class="hero-kicker">Day ${dayN} of ${total} · ${esc(ctx.inAir ? 'In the air' : ctx.city)}</div><div class="hero-date">${esc(fmtDate(ctx.date))}</div><div class="hero-sub">${esc(localTime(ctx.tz))} there · ${esc(localTime(TZ.Home))} in Townsville</div></div></div>`;
  }
  html += dayStrip(ctx) + installStrip();
  html += `<div class="tiles">`;
  const nu = nextUp(ctx);
  html += nextUpTile(nu);
  if (ctx.stay) html += `<button class="tile ht t1" data-go="stays"><span class="ico">🛏️</span><span class="tt">Tonight</span><span class="ts">${esc(ctx.stay.property)}</span><span class="ts small">${esc(ctx.stay.city)}</span></button>`;
  else if (!ctx.before) html += `<button class="tile ht t1" data-go="moves"><span class="ico">✈️</span><span class="tt">Tonight</span><span class="ts">In the air or between beds · see Moves</span></button>`;
  if (nm) {
    const sl = sleepsUntil(ctx, nm.date);
    html += `<button class="tile ht t2" data-go="moves"><span class="ico">${moveGlyph(nm.mode)}</span><span class="tt">Next move</span><span class="ts">${esc(String(nm.carrier || '').split('·')[0].trim())} · ${esc(nm.frm)} → ${esc(nm.to)}</span><span class="ts small">${esc(fmtDate(nm.date))} ${esc(nm.depart)}${sl === 0 ? ' · today!' : sl === 1 ? ' · tomorrow' : ` · in ${sl} sleeps`}</span></button>`;
  }
  const day = dayOf(ctx.date), ev = eventsOn(ctx.date);
  if (day) html += `<button class="tile ht wide t3" data-day="${day.date}"><span class="ico">${ev.length ? '🎟️' : '📅'}</span><span class="tt">Today${ev.length ? ' · ' + esc(ev[0].time) + ' ' + esc(ev[0].event) : ''}</span><span class="ts">${esc(day.plan)}</span>${day.heads_up ? `<span class="ts small">⚠️ ${esc(day.heads_up)}</span>` : ''}</button>`;
  html += `</div>`;
  html += `<div class="tiles">${Journal.storiesTileHtml(ctx)}${hasGlobe() ? `<button class="tile ht wide t2" data-go="where"><span class="ico">🌏</span><span class="tt">Where are they?</span><span class="ts">${esc(ctx.before ? 'The whole route on the globe' : whereLine(ctx, ctx.inAir ? 'In the air right now' : 'Spin the globe to ' + ctx.city))}</span></button>` : ''}</div>`;
  html += `<p class="tiny muted">You are following along as a guest. Everything here is for reading; on Postcards you can tap ❤️ and write back. ${esc(VERSION)}</p>`;
  const el = $('#screen-home'); el.innerHTML = html;
  const ig = $('#install-go'); if (ig) ig.onclick = promptInstall;
  el.querySelectorAll('[data-day]').forEach((b) => b.onclick = () => openDay(b.dataset.day));
  el.querySelectorAll('[data-next]').forEach((b) => b.onclick = () => jumpTo(b.dataset.next, b.dataset.nextId));
  wireGo(el);
  Journal.fill(el);
}
function renderHome() {
  if (S.guest) return renderGuestHome();
  if (Quests.isGrandDevice()) return renderGrandHome();
  const F = S.family, ctx = currentContext(), nm = nextMove(ctx);
  const city = ctx.inAir ? 'Air' : ctx.city;
  setCityColour(city);
  const total = Quests.daysBetween(F.trip.start, F.trip.end) + 1, dayN = Quests.daysBetween(F.trip.start, ctx.date) + 1;
  const photoKey = 'photo:' + ctx.date;
  let html = '';
  if (ctx.before) {
    const sleeps = sleepsUntil(ctx, F.trip.start), m0 = F.moves[0] || {};
    html += `<div class="hero"><div class="hero-emoji">🛫</div><div class="hero-text"><div class="hero-kicker">Getting ready · ${esc(fmtDate(ctx.date))}</div><div class="hero-date">${sleeps} sleep${sleeps === 1 ? '' : 's'} to go</div><div class="hero-sub">Wheels up ${esc(fmtDate(F.trip.start))} · ${esc(m0.depart || '')} from ${esc(m0.frm || 'home')}</div></div></div>`;
  } else {
    html += `<div class="hero"><div class="hero-emoji">${Quests.CITY_EMOJI[city] || '📍'}</div><div class="hero-text"><div class="hero-kicker">Day ${dayN} of ${total} · ${esc(ctx.inAir ? 'In the air' : ctx.city)}${S.preview ? ' · preview' : ''}</div><div class="hero-date">${esc(fmtDate(ctx.date))}</div><div class="hero-sub">${esc(localTime(ctx.tz))} here · ${esc(localTime(TZ.Home))} at home</div></div></div>`;
  }
  html += dayStrip(ctx);
  html += installStrip();
  /* 3 Nov 2026 (Andy: "a lot of info… how could we tidy it up"): Home is right now only. Tonight, the next move and today's
     plan; a slim row of Taxi card / Call / I'm lost; Postcards. Quests, Passport, Where, SOS and the build line live in the
     nav, the header and the Book. The morning photo is one line until it is done, then nothing. */
  const morning = Media.enabled ? Journal.index().filter((m) => m.k === 'photo' && m.tag === 'morning' && m.d === ctx.date).length : 0;
  const parentish = !Quests.role() || Quests.isParentDevice();
  if (!ctx.before && parentish && !morning && !localStorage.getItem(photoKey)) html += `<div class="photo-strip"><span>📸 Morning photo for the lost-kid card</span>${Media.enabled ? `<button id="photo-snap">📷 Snap</button>` : ''}<button id="photo-done">Done</button></div>`;
  html += `<div class="tiles">`;
  const landed = Quests.stampsReady(ctx);        // we have landed somewhere and nobody has stamped the passport yet
  if (landed.length) html += `<button class="tile ht wide stampt" data-go="passport"><span class="ico">${Quests.CITY_EMOJI[landed[0]] || '🛬'}</span><span class="tt">We made it to ${esc(landed.join(' and '))}!</span><span class="ts">Tap to stamp the passport${Quests.isParentDevice() ? '' : ' (Mum or Dad say yes)'}</span></button>`;
  const nu = nextUp(ctx);
  html += nextUpTile(nu);
  const fly = flyingSoon();
  if (fly && parentish) html += `<button class="tile ht wide t8" data-fly="1"><span class="ico">🛫</span><span class="tt">Flying ${esc(fly)}: ready for airplane mode?</span><span class="ts small">Check what this phone has saved</span></button>`;
  if (ctx.stay) {
    html += `<button class="tile ht t1" data-go="stays"><span class="ico">🛏️</span><span class="tt">Tonight</span><span class="ts">${esc(ctx.stay.property)}</span><span class="ts small">${esc(ctx.stay.address)}</span></button>`;
  } else if (!ctx.before) {
    html += `<button class="tile ht t1" data-go="moves"><span class="ico">✈️</span><span class="tt">Tonight</span><span class="ts">In the air or between beds · see Moves</span></button>`;
  }
  if (nm) {
    const sl = sleepsUntil(ctx, nm.date), ico = moveGlyph(nm.mode);
    html += `<button class="tile ht t2" data-go="moves"><span class="ico">${ico}</span><span class="tt">Next move</span><span class="ts">${esc(nm.carrier.split('·')[0].trim())} · ${esc(nm.frm)} → ${esc(nm.to)}</span><span class="ts small">${esc(fmtDate(nm.date))} ${esc(nm.depart)}${sl === 0 ? ' · today!' : sl === 1 ? ' · tomorrow' : ` · in ${sl} sleeps`}</span></button>`;
  }
  const day = dayOf(ctx.date), ev = eventsOn(ctx.date);
  if (day) html += `<button class="tile ht wide t3" data-day="${day.date}"><span class="ico">${ev.length ? '🎟️' : '📅'}</span><span class="tt">Today${ev.length ? ' · ' + esc(ev[0].time) + ' ' + esc(ev[0].event) : ''}</span><span class="ts">${esc(day.plan)}</span>${day.heads_up ? `<span class="ts small">⚠️ ${esc(day.heads_up)}</span>` : ''}</button>`;
  html += `</div>`;
  const mob = ((F.trip || {}).family || {}).mobiles || {};
  const calls = [['Mum', intlNum(mob.sarah)], ['Dad', intlNum(mob.andy)], ctx.stay && ctx.stay.phone ? ['Host', ctx.stay.phone] : null, ['Emergency', EMERGENCY_NUMBER[ctx.country]]].filter((c) => c && c[1]);
  const quick = [];                                // the slim row: parent phones get the taxi card too; the kids' device keeps Call and I'm lost
  if (parentish) quick.push(`<button class="tile ht sm t4" data-taxi="${esc(ctx.stay ? (ctx.stay.ja_id || 'stay-' + ctx.stay.n) : '')}"><span class="ico">🚕</span><span class="tt">Taxi card</span></button>`);
  quick.push(`<button class="tile ht sm t5" data-call="1"><span class="ico">📞</span><span class="tt">Call</span></button>`);
  quick.push(`<button class="tile ht sm t6" data-kid="1"><span class="ico">🙋</span><span class="tt">I'm lost</span></button>`);
  if (Tickets.visible()) quick.push(`<button class="tile ht sm t7" data-go="tickets"><span class="ico">🎟️</span><span class="tt">Tickets</span></button>`);   // 22 Nov 2026: the codes to scan, behind the Vault PIN
  html += `<div class="tiles quick${quick.length === 2 ? ' two' : quick.length === 4 ? ' four' : ''}">${quick.join('')}</div>`;
  html += `<div class="tiles">${Journal.storiesTileHtml(ctx)}${hasGlobe() ? `<button class="tile ht wide t2" data-go="where"><span class="ico">🌏</span><span class="tt">Where are we</span><span class="ts">${esc(ctx.before ? "The globe, the route and today's dot" : whereLine(ctx, "The globe, the route and today's dot"))}</span></button>` : ''}</div>`;   // back on Home (Andy, 3 Nov 2026); not where the globe cannot run
  if (S.preview) html += `<p class="tiny muted">Previewing ${esc(S.preview)} · clear it in Settings</p>`;
  const el = $('#screen-home'); el.innerHTML = html;
  const ig = $('#install-go'); if (ig) ig.onclick = promptInstall;
  const pd = $('#photo-done'); if (pd) pd.onclick = () => { localStorage.setItem(photoKey, '1'); Quests.complete(Quests.state().active, 'photo', ctx.date); renderHome(); };
  const ps = $('#photo-snap'); if (ps) ps.onclick = () => Journal.addPhoto(Quests.state().active, ctx.date, 'morning', true).then((id) => { if (!id) return; localStorage.setItem(photoKey, '1'); if (Quests.isParentDevice()) Quests.complete(Quests.state().active, 'photo', ctx.date); renderHome(); });
  el.querySelectorAll('[data-day]').forEach((b) => b.onclick = () => openDay(b.dataset.day));
  el.querySelectorAll('[data-taxi]').forEach((b) => b.onclick = () => { if (b.dataset.taxi) openTaxiById(b.dataset.taxi); else show('taxi'); });
  el.querySelectorAll('[data-kid]').forEach((b) => b.onclick = () => openKidCard());
  el.querySelectorAll('[data-next]').forEach((b) => b.onclick = () => jumpTo(b.dataset.next, b.dataset.nextId));
  el.querySelectorAll('[data-fly]').forEach((b) => b.onclick = () => openFlyCheck());
  el.querySelectorAll('[data-call]').forEach((b) => b.onclick = () => openCalls(calls));
  wireGo(el);
  Journal.fill(el);                                // the little print on the Postcards tile (17 Nov 2026)
}
/* ---- "next up" on Home (21 Nov 2026): the next thing with a clock on it, and how long until then
   What is still to come today: a check-out, a check-in, an event, a move that leaves today. The soonest of them, counted
   down. Times are read on the clock of the place they happen in. The tile is redrawn with Home every minute (clockTick).
   v64 (4 Dec 2026; Andy, with Thursday's Home in front of him: "Shouldn't next up have details for our next day? Or why
   do we have a next up and next move?"). With nothing on the clock it used to fall back to the next move, up to two days
   off, so on a quiet day "Next up" and "Next move" were the same bus twice. Now, once today has nothing left on the
   clock, "Next up" is tomorrow: that day's plan from the itinerary, with whatever has a time on it, and it opens that
   day. The next leg of the trip is "Next move" and nothing else. */
function minutesUntil(date, hhmm, tz) {
  const t = String(hhmm || '').match(/(\d{1,2}):(\d{2})/), now = String(localTime(tz)).match(/(\d{1,2}):(\d{2})/);
  if (!t || !now) return null;
  return Quests.daysBetween(localDate(tz), date) * 1440 + (+t[1] * 60 + +t[2]) - (+now[1] * 60 + +now[2]);
}
/* v63 (3 Dec 2026; Andy, in Whistler on Thursday afternoon: "why does next move say tomorrow? It's on Saturday"). It
   said "tomorrow" for anything 24 to 48 hours away, and Saturday 13:00 is 47 hours after Thursday 14:26. A day is a day
   on the calendar of the place it happens in, not 24 hours: the day after today is "tomorrow", and anything later is
   named by its weekday. */
function untilText(m, days, date) {
  if (m <= 0) return 'now';
  if (m < 60) return `in ${m} min`;
  if (m < 1440) { const h = Math.floor(m / 60), r = m % 60; return `in ${h} h${r ? ' ' + r + ' min' : ''}`; }
  if (days === undefined) days = Math.floor(m / 1440);
  if (days <= 1) return 'tomorrow';
  let wd = ''; try { wd = date ? new Date(date + 'T12:00:00Z').toLocaleDateString('en-AU', { weekday: 'long', timeZone: 'UTC' }) : ''; } catch (e) { wd = ''; }
  return wd || `in ${days} days`;
}
function nextUp(ctx) {
  const F = S.family, out = [];
  const add = (date, hhmm, tz, icon, title, sub, screen, id) => {           // date and time on the clock of the place (tz) it happens in
    const mins = minutesUntil(date, hhmm, tz);
    if (mins !== null && mins >= -5) out.push({ mins, days: Quests.daysBetween(localDate(tz), date), date, icon, title, sub, screen, id });
  };
  for (const s of F.stays) {
    const tz = tzOf(s.city), ld = localDate(tz);
    if (s.checkout_date === ld) add(ld, s.checkout_by, tz, '🧳', `Check out of ${s.property}`, `by ${s.checkout_by}`, 'stays', 'stay-' + s.n);
    if (s.checkin_date === ld) add(ld, s.checkin_from, tz, '🛏️', `Check in at ${s.property}`, `from ${s.checkin_from}`, 'stays', 'stay-' + s.n);
  }
  const nm = nextMove();
  if (nm) add(nm.date, nm.depart, tzOf(placeCity(nm.frm)), moveGlyph(nm.mode), `${String(nm.carrier || '').split('·')[0].trim()} to ${nm.to}`, `leaves ${nm.frm} at ${nm.depart}`, 'moves', 'move-' + F.moves.indexOf(nm));
  for (const e of eventsOn(ctx.date)) add(ctx.date, e.time, ctx.tz, '🎟️', e.event, `at ${e.time}${e.venue ? ' · ' + e.venue : ''}`, 'days', 'day-' + ctx.date);
  out.sort((a, b) => a.mins - b.mins);
  const now = out.filter((o) => o.days <= 0 || o.mins <= 180)[0];           // today; or a move in the small hours of tomorrow, three hours off or less
  if (now) { now.label = untilText(now.mins, now.days, now.date); now.soon = now.mins <= 90; return now; }
  return nextDay(ctx);
}
/* Tomorrow, for the tile: the plan as the itinerary has it, and under it what has a time on it, in the order of the
   clock. Nothing is worked out here that the Days screen does not already show. */
function nextDay(ctx) {
  const F = S.family, date = Quests.addDays(ctx.date, 1), day = dayOf(date);
  if (!day) return null;                                                     // the day before the trip it is day one; after the last day there is none
  const bits = [], at = (t) => (String(t || '').match(/\d{1,2}:\d{2}/) || ['99:99'])[0].padStart(5, '0');
  const first = (t) => (String(t || '').match(/\d{1,2}:\d{2}/) || [String(t || '')])[0];   // "16:00–23:00" is "from 16:00" on this line; the Stays card has the whole window
  const tie = (t) => String(t).replace(/ /g, '\u00a0');                       // a short piece stays on one line: the row breaks between pieces, not inside "in from 15:00"
  for (const s of F.stays || []) {
    if (s.checkout_date === date && s.checkout_by) bits.push([at(s.checkout_by), tie(`🧳 out by ${first(s.checkout_by)}`)]);
    if (s.checkin_date === date && s.checkin_from) bits.push([at(s.checkin_from), tie(`🛏️ in from ${first(s.checkin_from)}`)]);
  }
  for (const m of F.moves || []) if (m.date === date) bits.push([at(m.depart), tie(`${moveGlyph(m.mode)} ${m.depart ? m.depart + ' ' : ''}to`) + ' ' + (moveCity(m.to) || m.to)]);
  for (const e of eventsOn(date)) bits.push([at(e.time), tie(`🎟️ ${e.time || ''}`.trim()) + ' ' + e.event]);
  bits.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const mins = minutesUntil(date, '00:00', ctx.tz);
  return { day: date, mins: mins === null ? 1440 : mins, days: 1, date, icon: '🌅', title: day.plan || day.where || '', sub: bits.map((b) => b[1]).join(' · '), warn: day.heads_up || '',
    label: 'tomorrow, ' + fmtDate(date).replace(',', ''), soon: false, screen: 'days', id: 'day-' + date };
}
function nextUpTile(nu) {
  if (!nu) return '';
  const go = nu.day ? `data-day="${esc(nu.day)}"` : `data-next="${esc(nu.screen)}" data-next-id="${esc(nu.id)}"`;
  return `<button class="tile ht wide nextup${nu.soon ? ' soon' : ''}${nu.day ? ' day' : ''}" ${go}><span class="ico">${nu.icon}</span><span class="tt">Next up · ${esc(nu.label)}</span><span class="ts plan">${esc(nu.title)}</span>${nu.sub ? `<span class="ts small">${esc(nu.sub)}</span>` : ''}${nu.warn ? `<span class="ts small">⚠️ ${esc(nu.warn)}</span>` : ''}</button>`;
}
/* ---- "Ready to fly?" (21 Nov 2026): what this phone has saved, looked at while there is still internet
   The Book has it always; Home offers it when the next move is a flight within a day and a half. Each line is a check
   this phone can make for itself: the app's own files, a newer build waiting, changes and pictures not yet sent or
   fetched, the map of where we are going, and whether the phone has promised to keep the data. */
function flyingSoon() {
  const nm = nextMove();
  if (!nm || moveGlyph(nm.mode) !== '✈️') return '';
  const tz = tzOf(placeCity(nm.frm)), m = minutesUntil(nm.date, nm.depart, tz);
  if (m === null || m > 36 * 60) return '';
  const d = Quests.daysBetween(localDate(tz), nm.date);
  return d <= 0 ? 'today' : d === 1 ? 'tomorrow' : 'soon';
}
async function flyChecks() {
  const out = [], add = (state, title, detail, act, label) => out.push({ state, title, detail: detail || '', act: act || '', label: label || '' });
  /* 1. the app itself */
  let shell = false;
  try {
    if (window.caches && navigator.serviceWorker && navigator.serviceWorker.controller) {
      const c = await caches.open('dossier-' + VERSION);
      shell = true;
      for (const u of ['./index.html', './app.js', './styles.css', './quests.js', './journal.js', './postcard.js', './media.js', './sync.js', './family.enc', './vault.enc', './tickets.js', './tickets.enc']) if (!(await c.match(u))) { shell = false; break; }
    }
  } catch (e) { shell = false; }
  if (shell) add('ok', 'The app is saved on this phone', 'It opens with no signal at all.');
  else add('bad', 'The app is not saved on this phone yet', 'With internet: close it, open it again and give it a minute. Opening it from its Home screen icon helps the phone keep it.');
  /* 2. a newer build */
  const online = await Net.ask();
  if (online) {
    try { const v = await (await fetch('./version.json?probe=' + Date.now(), { cache: 'no-store' })).json(); if (v.label !== VERSION) add('warn', `A newer build (${v.label}) is waiting`, 'Update before you fly: the banner at the top of Home.'); else add('ok', 'This is the latest build', VERSION); }
    catch (e) { add('info', 'Could not check for a newer build'); }
  } else add('info', 'No internet right now', 'The lines below show what is already on the phone. Look again with internet to be sure nothing is waiting.');
  /* 3. what has not been sent or fetched */
  const sy = Sync.status();
  if (sy.enabled) {
    const up = Media.pendingCount();
    if (sy.dirty || up) add('warn', `${[sy.dirty ? 'Scores and postcards' : '', up ? `${up} picture${up === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ')} not sent yet`, 'They are safe on this phone, but the others cannot see them until it syncs.', 'sync', 'Sync now');
    else add('ok', 'Everything from this phone has been sent', sy.last ? 'Last sync ' + new Date(sy.last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
    let missing = 0;
    try { for (const m of Journal.index()) if (!(await Media.has(m.id))) missing++; } catch (e) { missing = 0; }
    if (missing) add('warn', `${missing} picture${missing === 1 ? '' : 's'} from the others not on this phone`, 'Postcards show a grey box for them until they are fetched.', 'pics', 'Fetch them now');
    else if (Media.enabled) add('ok', 'Every picture is on this phone');
  } else add('info', 'This phone does not sync', 'What is written here stays here.');
  /* 3b. tickets and documents in the Vault: their sealed bytes can be counted without opening it */
  if (window.VaultDocs) {
    try {
      const vd = await VaultDocs.status();
      if (vd.missing) add('warn', `${vd.missing} ticket${vd.missing === 1 ? '' : 's'} or document${vd.missing === 1 ? '' : 's'} in the Vault not on this phone yet`, 'Added on another phone. They cannot be opened here without internet until they are fetched.', 'vdocs', 'Fetch them now');
      else if (vd.total) add('ok', `All ${vd.total} ticket${vd.total === 1 ? '' : 's'} and document${vd.total === 1 ? '' : 's'} in the Vault are on this phone`);
      if (vd.waiting && vd.syncs) add('warn', `${vd.waiting} ticket${vd.waiting === 1 ? '' : 's'} or document${vd.waiting === 1 ? '' : 's'} not sent to the other phones yet`, '', 'vdocs', 'Send them now');
    } catch (e) { /* cannot tell */ }
  }
  /* 4. the map of where we are and where we are going */
  const nm = nextMove(), ctx = currentContext(), want = [];
  for (const c of [ctx.city, nm ? placeCity(nm.to) : null]) if (c && c !== 'Home' && COUNTRY[c] && COUNTRY[c] !== 'AU' && want.indexOf(c) < 0) want.push(c);
  if (hasMap() && window.DossierMap.packReport) {
    const packs = await window.DossierMap.packReport().catch(() => null);
    if (packs) for (const city of want) {
      const mine = packs.filter((k) => k.city === city);
      if (!mine.length) continue;
      const lack = mine.filter((k) => !k.have), old = lack.length > 0 && lack.every((k) => k.old);   // old: the smaller map from before 23 Nov 2026 is on the phone and still works
      if (lack.length) add('warn', old ? `A bigger ${city} map is ready` : `The ${city} map is not on this phone`, `${lack.map((k) => k.title).join(', ')}: ${(lack.reduce((n, k) => n + (k.size || 0), 0) / 1e6).toFixed(0)} MB, best on Wi-Fi.${old ? ' The smaller map already on this phone still works.' : ''}`, 'map', 'Open the Map to download');
      else add('ok', `The ${city} map is on this phone`);
    }
  }
  if (want.length) add('info', 'Organic Maps is its own app', `Check in Organic Maps that ${want.join(' and ')} ${want.length === 1 ? 'is' : 'are'} downloaded: this app cannot look inside it.`);
  /* 5. will the phone keep it? */
  try { if (navigator.storage && navigator.storage.persisted) { if (await navigator.storage.persisted()) add('ok', 'The phone has promised to keep this data'); else add('warn', 'The phone may clear this data if it runs low on space', 'Adding the app to the Home screen (Settings) makes the phone keep it.'); } } catch (e) { /* cannot tell */ }
  return out;
}
async function openFlyCheck() {
  const ICON = { ok: '✅', warn: '⚠️', bad: '❌', info: 'ℹ️' };
  openModal(`<h1 class="h1">🛫 Ready to fly?</h1><div id="fly-body"><div class="card">Checking this phone…</div></div>`);
  const run = async () => {
    const rows = await flyChecks(), body = $('#fly-body');
    if (!body) return;                               // closed meanwhile
    const todo = rows.filter((r) => r.state === 'warn' || r.state === 'bad').length;
    body.innerHTML = `<div class="card flysum ${todo ? 'todo' : 'good'}">${todo ? `${todo} thing${todo === 1 ? '' : 's'} to sort out while there is still internet` : 'All set for airplane mode'}</div>` +
      rows.map((r) => `<div class="flyrow ${r.state}"><span class="fi" aria-hidden="true">${ICON[r.state]}</span><div class="fv"><div class="ft">${esc(r.title)}</div>${r.detail ? `<div class="small muted">${esc(r.detail)}</div>` : ''}${r.act ? `<button class="btn small-btn" data-fly-act="${r.act}">${esc(r.label)}</button>` : ''}</div></div>`).join('') +
      `<div class="row"><button class="btn" id="fly-again">Check again</button></div>`;
    $('#fly-again').onclick = () => { body.innerHTML = '<div class="card">Checking this phone…</div>'; run(); };
    body.querySelectorAll('[data-fly-act]').forEach((b) => b.onclick = async () => {
      const a = b.dataset.flyAct;
      if (a === 'map') { closeModal(); show('map'); return; }
      b.disabled = true; b.textContent = 'Working…';
      try { if (a === 'vdocs') await VaultDocs.sync(); if (a === 'sync') await Sync.sync(); if (a === 'pics') await Journal.downloadAll((done, total) => { b.textContent = `Fetching ${done} of ${total}…`; }); } catch (e) { /* the next check says what is left */ }
      run();
    });
  };
  run();
}
function openCalls(calls) {
  let html = `<h1 class="h1">📞 Call</h1>`;
  if (!calls.some((c) => c[0] === 'Mum' || c[0] === 'Dad')) html += `<div class="card red">Mum and Dad's numbers appear here once they are in extra.yaml (family.mobiles).</div>`;
  html += calls.map((c) => `<a class="btn block sos" href="tel:${dial(c[1])}">${esc(c[0])} · ${esc(c[1])}</a>`).join('');
  html += `<div class="row" style="margin-top:14px"><a class="btn" href="#" data-go="sos">All emergency numbers</a></div>`;
  openModal(html);
  $('#modal-inner').querySelectorAll('[data-go]').forEach((a) => a.onclick = (e) => { e.preventDefault(); closeModal(); show(a.dataset.go); });
}
/* A guest's Book (v62). Andy: "they can see days, moves and stays, everything else below that is locked except for where
   are we, for family only". The shelf is the family's, in the family's order; what a guest may not open is shown shut. */
function renderGuestBook() {
  const rows = [['days', '📅', 'Days', 'The plan, day by day'], ['moves', '✈️', 'Moves', 'Flights, trains and buses'], ['stays', '🛏️', 'Stays', 'Where they sleep, and when'],
    ['', '🚕', 'Taxi cards', ''], ['', '📋', 'Protocols', ''], ['', '✅', 'Before we go', ''], ['', '🛫', 'Ready to fly?', ''],
    ['where', '🌏', 'Where are they?', 'The globe and the route'], ['', '🎟️', 'Tickets', ''], ['', '🔒', 'Vault', '']].filter((r) => !(r[0] === 'where' && !hasGlobe()));
  $('#screen-book').innerHTML = `<h1 class="h1">📖 Book</h1><p class="small muted">The family's plan, for reading. The rows with a lock are for the family only.</p><div class="booklist">` +
    rows.map((r, k) => (r[0] ? `<button class="bkrow c${k % 8}" data-go="${r[0]}"><span class="ico">${r[1]}</span><span class="bt"><span class="tt">${esc(r[2])}</span><span class="ts">${esc(r[3])}</span></span><span class="chev">›</span></button>`
      : `<div class="bkrow locked" aria-disabled="true"><span class="ico">${r[1]}</span><span class="bt"><span class="tt">${esc(r[2])}</span><span class="ts">Family only</span></span><span class="chev" aria-hidden="true">🔒</span></div>`)).join('') + `</div>`;
  wireGo($('#screen-book'));
}
function renderBook() {                              // 3 Nov 2026: the reference shelf only, one screen of compact rows (Map, Quests, Passport and Settings live in the nav and the header)
  if (S.guest) return renderGuestBook();
  const items = [['days', '📅', 'Days', 'The plan, day by day'], ['moves', '✈️', 'Moves', 'Flights, trains, buses, taxis'], ['stays', '🛏️', 'Stays', 'Every bed, check-in times'],
    ['taxi', '🚕', 'Taxi cards', 'Japanese and French, phrases'], ['protocols', '📋', 'Protocols', 'Lost kid, PACE, phone stolen'], ['gates', '✅', 'Before we go', "Mum and Dad's to-do list"],
    ['fly', '🛫', 'Ready to fly?', 'What this phone has saved for airplane mode'],
    ['where', '🌏', 'Where are we', 'The globe and the route'], ['tickets', '🎟️', 'Tickets', 'The codes to scan at the gate'], ['vault', '🔒', 'Vault', 'PINs and document numbers']];
  const shelf = items.filter((i) => !(i[0] === 'vault' && settings.readerMode) && !(i[0] === 'tickets' && !Tickets.visible()) && !(i[0] === 'where' && !hasGlobe()) && !(i[0] === 'fly' && Quests.isGrandDevice())).map((i, k) => `<button class="bkrow c${k % 8}" data-go="${i[0]}"><span class="ico">${i[1]}</span><span class="bt"><span class="tt">${esc(i[2])}</span><span class="ts">${esc(i[3])}</span></span><span class="chev">›</span></button>`).join('');
  $('#screen-book').innerHTML = `<h1 class="h1">📖 Book</h1>
    <div class="booksearch"><input id="book-q" class="input" type="search" placeholder="Search: a hotel, a booking code, pharmacy…" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="search" aria-label="Search the Book" value="${esc(S.bookQ || '')}"></div>
    <div id="book-hits"></div><div id="book-shelf">${inkKey()}<div class="booklist">${shelf}</div></div>`;
  const q = $('#book-q'), hitsEl = $('#book-hits'), shelfEl = $('#book-shelf');
  let hits = [];
  const draw = () => {
    S.bookQ = q.value;
    const typed = q.value.trim().length > 0;
    hits = typed ? searchBook(q.value) : [];
    shelfEl.classList.toggle('hidden', typed);
    hitsEl.innerHTML = !typed ? '' : hits.length ? `<div class="small muted hitcount">${hits.length === 40 ? 'The first 40 matches' : hits.length + (hits.length === 1 ? ' match' : ' matches')}</div>` + hits.map((h, i) => `<button class="bkrow hit" data-hit="${i}"><span class="ico">${h.icon}</span><span class="bt"><span class="tk">${esc(h.kind)}</span><span class="tt ik-name">${esc(h.title)}</span><span class="ts">${esc(h.sub)}</span></span><span class="chev">›</span></button>`).join('')
      : `<div class="card">Nothing in the Book matches "${esc(q.value.trim())}". The Vault is not searched: it is locked.</div>`;
  };
  q.oninput = draw;
  q.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); q.blur(); } };
  hitsEl.onclick = (e) => { const b = e.target.closest('[data-hit]'); if (b && hits[+b.dataset.hit]) hits[+b.dataset.hit].go(); };
  draw();
  $('#screen-book').querySelectorAll('[data-go]').forEach((a) => a.onclick = (e) => { e.preventDefault(); if (a.dataset.go === 'fly') openFlyCheck(); else show(a.dataset.go); });
}
function renderGates() {
  const g = S.family.gates || [];
  $('#screen-gates').innerHTML = `<h1 class="h1">✅ Before we go</h1><p class="small muted">Open gates from the planner's Next Steps tab (Done ones drop off at the next build). Tick them off in the planner.</p>` +
    (g.length ? `<ul class="list gates">` + g.map((x) => `<li><div class="cardhead">${ikName(x.what)}<span class="chip${/critical|high/i.test(x.priority) ? ' red' : ''}">${esc(x.priority || x.status)}</span></div><div class="small muted">${esc(x.label)}</div>${fact('🕒', x.when ? ikTime(x.when) : '')}${ikAddr(x.where)}${note('Need', x.need)}</li>`).join('') + `</ul>` : `<div class="card">Nothing open. 🎉</div>`);
}
function wireGo(root) {
  root.querySelectorAll('[data-go]').forEach((a) => a.onclick = (e) => { e.preventDefault(); show(a.dataset.go); });
  root.querySelectorAll('[data-focus]').forEach((a) => a.onclick = (e) => { e.preventDefault(); closeModal(); focusOnMap(a.dataset.focus); });
}

/* ------------------------------------------------------------------ SOS: one screen for everything urgent (Andy, 10 Oct)
   Big call button, then tiles: Lost kid, I'm lost (the kid's own card), Sick or hurt, Disasters (most likely first for
   the country we are in), Say it (the local-language lines, full screen to hold up), Numbers (the old Emergency page).
   Text comes from extra.yaml protocols: short lines, {em}/{pol} filled with today's numbers. */
const SOS_ICON = { lost: '🧒', kid: '🙋', sick: '🤕', disasters: '⚠️', say: '🗣️', numbers: '📒' };
const COUNTRY_LABEL = { CA: 'Canada', US: 'USA', JP: 'Japan', AU: 'Australia' };
function emNum(ctx) { return EMERGENCY_NUMBER[ctx.country] || '112'; }
function fill(s, ctx) { return String(s || '').replace(/\{em\}/g, emNum(ctx)).replace(/\{pol\}/g, POLICE_NUMBER[ctx.country] || emNum(ctx)); }
function sayLang(ctx) { return ctx.country === 'JP' ? 'ja' : (isMontreal(ctx.city) ? 'fr' : null); }
/* The "say it" lines of a card for where we are: Japanese in Japan, French in Montréal, both before the trip, else English. */
function sayLines(card, ctx) {
  const lang = sayLang(ctx), out = [];
  if ((!lang || lang === 'ja') && card.say_ja) out.push({ lang: 'ja', local: card.say_ja, sub: card.say_romaji || '', en: card.say_en || '' });
  if ((!lang || lang === 'fr') && card.say_fr) out.push({ lang: 'fr', local: card.say_fr, sub: '', en: card.say_en || '' });
  if (!out.length && card.say_en) out.push({ lang: 'en', local: card.say_en, sub: '', en: '' });
  return out;
}
function sayBlock(card, ctx) {
  return sayLines(card, ctx).map((l) => `<div class="say"><div class="${l.lang === 'en' ? 'big' : l.lang}">${esc(l.local)}</div>${l.sub ? `<div class="tiny muted">${esc(l.sub)}</div>` : ''}${l.en && l.lang !== 'en' ? `<div class="small muted">${esc(l.en)}</div>` : ''}<button class="btn small-btn" data-say="${esc(l.local)}" data-say-en="${esc(l.en)}" data-say-sub="${esc(l.sub)}" data-say-lang="${l.lang}">Show big</button></div>`).join('');
}
function wireSay(root) { root.querySelectorAll('[data-say]').forEach((b) => b.onclick = () => openSayCard(b.dataset.say, b.dataset.sayEn, b.dataset.saySub, b.dataset.sayLang)); }
function openSayCard(local, en, sub, lang) {
  openModal(`<div class="say-full"><div class="local ${lang === 'en' ? '' : esc(lang || '')}">${esc(local)}</div>${sub ? `<div class="sub muted">${esc(sub)}</div>` : ''}${en ? `<div class="en">${esc(en)}</div>` : ''}</div>`);
}
function stepsList(steps, ctx) { return `<ol class="steps kid">${(steps || []).map((s) => `<li>${tel(fill(s, ctx))}</li>`).join('')}</ol>`; }
function linesBlock(lines) { return (lines || []).length ? `<div class="row">${lines.map((l) => `<a class="btn" href="tel:${dial(l.number)}">📞 ${esc(l.who)} ${esc(l.number)}</a>`).join('')}</div>` : ''; }
function callButtons(ctx) {
  const em = emNum(ctx), pol = POLICE_NUMBER[ctx.country];
  return `<a class="btn danger block sos" href="tel:${em}">📞 Call ${em}</a>` + (pol && pol !== em ? `<a class="btn block sos" href="tel:${pol}">👮 Police ${pol}</a>` : '');
}

function renderSOS() {
  const F = S.family, ctx = currentContext();
  const where = ctx.before ? 'Before the trip: every country is shown' : `${ctx.city} · ${COUNTRY_LABEL[ctx.country] || ''}`;
  let html = `<h1 class="h1 red">🆘 SOS</h1><div class="small muted">${esc(where)}</div>` + callButtons(ctx);
  html += `<div class="tiles">` + [['lost', 'Lost kid'], ['kid', "I'm lost"], ['sick', 'Sick or hurt'], ['disasters', 'Disasters'], ['say', 'Say it'], ['numbers', 'Numbers']]
    .map(([k, label]) => `<button class="tile${k === 'lost' ? ' red' : ''}" data-sos="${k}"><span class="ico">${SOS_ICON[k]}</span>${label}</button>`).join('') + `</div>`;
  html += `<div class="card small muted">Photo of each kid every morning, in today's clothes. Insurance, consulate and pharmacy numbers are under Numbers.</div>`;
  $('#screen-sos').innerHTML = html;
  const open = { lost: openLostKid, kid: openKidCard, sick: openSick, disasters: openDisasters, say: openSayList, numbers: openNumbers };
  $('#screen-sos').querySelectorAll('[data-sos]').forEach((b) => b.onclick = () => open[b.dataset.sos]());
}
function openLostKid() {
  const F = S.family, ctx = currentContext(), lk = (F.protocols || {}).lost_kid || {};
  const base = ctx.city.toLowerCase();
  const cardIds = new Set(F.taxi_cards.filter((c) => (c.base || '').toLowerCase() === base).map((c) => c.id));
  const kobans = (F.koban || []).filter((k) => cardIds.has(k.venue_id));
  const stayKoban = ctx.stay ? kobans.find((k) => k.venue_id === (ctx.stay.ja_id || '')) : null;
  let html = `<h1 class="h1 red">🧒 Lost kid</h1>` + callButtons(ctx);
  html += `<div class="card">${stepsList(lk.steps, ctx)}</div>`;
  html += `<div class="card"><div class="h3">Say</div>${sayBlock(lk, ctx)}</div>`;
  if (stayKoban || kobans.length) {
    const onMap = (k) => (F.overlay.features || []).some((f) => f.properties.id === 'koban-' + k.venue_id) ? ` <a class="btn small-btn" href="#" data-focus="koban-${esc(k.venue_id)}">Map</a>` : '';
    html += `<div class="card"><div class="h3">Nearest police box</div>${stayKoban ? `<div>${tel(stayKoban.note)}${onMap(stayKoban)}</div>` : ''}${kobans.filter((k) => k !== stayKoban).slice(0, 4).map((k) => `<div class="small muted" style="margin-top:6px">${esc(k.venue_id)}: ${tel(k.note)}${onMap(k)}</div>`).join('')}</div>`;
  }
  html += Journal.morningHtml(ctx.date) || `<div class="card red"><b>This morning's photo</b>: open Photos now and have it ready to show.</div>`;
  openModal(html); wireGo($('#modal-inner')); wireSay($('#modal-inner')); Journal.fill($('#modal-inner'));
}
function openKidCard() {
  const F = S.family, ctx = currentContext(), kc = (F.protocols || {}).kid_card || {}, mob = ((F.trip || {}).family || {}).mobiles || {};
  const nums = [['Mum', intlNum(mob.sarah)], ['Dad', intlNum(mob.andy)]].filter((x) => x[1]);
  let html = `<div class="kid-card"><h1 class="h1">🙋 ${esc(kc.title || "I'm lost")}</h1>${stepsList(kc.steps, ctx)}`;
  html += sayLines(kc, ctx).map((l) => `<div class="say-full"><div class="local ${l.lang === 'en' ? '' : l.lang}">${esc(l.local)}</div>${l.sub ? `<div class="sub muted">${esc(l.sub)}</div>` : ''}${l.en && l.lang !== 'en' ? `<div class="en">${esc(l.en)}</div>` : ''}</div>`).join('');
  html += nums.length ? nums.map(([who, n]) => `<a class="btn danger block sos" href="tel:${dial(n)}">📞 ${esc(who)} ${esc(n)}</a>`).join('')
    : `<div class="card red">Mum and dad's numbers go here once they are in extra.yaml (family.mobiles).</div>`;
  html += `</div>`;
  openModal(html);
}
function openSick() {
  const F = S.family, ctx = currentContext(), sk = (F.protocols || {}).sick || {}, E = cityEmergency(hereCity(ctx)) || F.emergency[ctx.country === 'AU' ? 'JP' : ctx.country] || {};
  let html = `<h1 class="h1 red">🤕 Sick or hurt</h1>` + callButtons(ctx);
  html += `<div class="card">${stepsList(sk.steps, ctx)}</div>`;
  if (E.hospitals && E.hospitals.length) html += `<div class="card"><div class="h3">Children's hospital</div>${E.hospitals.slice(0, 2).map((h) => `<div class="hosp"><b>${esc(h.name)}</b><div>${tel(h.address_en + ' · ' + h.phone)}</div>${h.address_ja ? `<div class="ja">${esc(h.address_ja)}</div>` : ''}${h.coord && h.coord.lat != null ? mapsLink(h.coord.lat, h.coord.lon, h.name) : ''}</div>`).join('<hr>')}</div>`;
  html += `<div class="card"><div class="h3">Say</div>${sayBlock(sk, ctx)}</div>`;
  if (E.health_lines && E.health_lines.length) html += `<div class="card"><div class="h3">Nurse / health line</div>${kv(E.health_lines.map((h) => [h.name, `${h.number} · ${h.hours}`]))}</div>`;
  html += `<div class="small muted">Pharmacies, insurance and more: SOS → Numbers.</div>`;
  openModal(html); wireSay($('#modal-inner'));
}
function disasterOrder(ctx) {
  const all = ((S.family.protocols || {}).disasters || []), cc = ctx.country;
  const rk = (d, c) => ((d.rank || {})[c] || 99), minRank = (d) => Math.min(...Object.values(d.rank || {}), 99);
  const here = all.filter((d) => (d.where || []).includes(cc)).sort((a, b) => rk(a, cc) - rk(b, cc));
  const rest = all.filter((d) => !here.includes(d)).sort((a, b) => minRank(a) - minRank(b));
  return { here, rest };
}
function openDisasters() {
  const ctx = currentContext(), { here, rest } = disasterOrder(ctx);
  const btn = (d) => `<button class="tile wide" data-dis="${esc(d.id)}"><span class="ico">${d.icon || '⚠️'}</span><span class="label">${esc(d.title)}</span><span class="tiny muted">${esc((d.where || []).map((c) => COUNTRY_LABEL[c] || c).join(' · '))}</span></button>`;
  let html = `<h1 class="h1 red">⚠️ Disasters</h1>`;
  if (here.length) html += `<div class="small muted">Most likely first, here in ${esc(ctx.city)}.</div><div class="tiles">${here.map(btn).join('')}</div>`;
  if (rest.length) html += `<div class="small muted" style="margin-top:12px">${here.length ? 'Elsewhere on the trip' : 'Most likely first'}</div><div class="tiles">${rest.map(btn).join('')}</div>`;
  openModal(html);
  $('#modal-inner').querySelectorAll('[data-dis]').forEach((b) => b.onclick = () => openDisasterCard(b.dataset.dis));
}
function openDisasterCard(id) {
  const F = S.family, ctx = currentContext(), d = ((F.protocols || {}).disasters || []).find((x) => x.id === id);
  if (!d) return;
  let html = `<h1 class="h1 red">${d.icon || '⚠️'} ${esc(d.title)}</h1><div class="small muted">${esc((d.where || []).map((c) => COUNTRY_LABEL[c] || c).join(' · '))}</div>` + linesBlock(d.lines);
  html += `<div class="card">${stepsList(d.steps, ctx)}</div>`;
  if (d.say_ja || d.say_fr || d.say_en) html += `<div class="card"><div class="h3">Say</div>${sayBlock(d, ctx)}</div>`;
  if ((d.notes || []).length) html += `<div class="card small">${d.notes.map((n) => `<div>${tel(n)}</div>`).join('')}</div>`;
  html += `<button class="btn block" id="dis-back">← All disasters</button>`;
  openModal(html); wireSay($('#modal-inner')); $('#dis-back').onclick = openDisasters;
}
function openSayList() {
  const F = S.family, ctx = currentContext(), P = F.protocols || {};
  const cards = [['🧒 Lost kid', P.lost_kid], ["🙋 I'm lost", P.kid_card], ['🤕 Sick or hurt', P.sick], ['📞 Calling for help', P.call]].concat((P.disasters || []).map((d) => [`${d.icon || '⚠️'} ${d.title}`, d]));
  let html = `<h1 class="h1">🗣️ Say it</h1><div class="small muted">Tap Show big, then hold the screen up.</div>`;
  for (const [label, c] of cards) {
    if (!c || !sayLines(c, ctx).some((l) => l.lang !== 'en')) continue;
    html += `<div class="card"><div class="h3">${esc(label)}</div>${sayBlock(c, ctx)}</div>`;
  }
  openModal(html); wireSay($('#modal-inner'));
}
/* Numbers by city (1 Nov 2026). Andy: "on a date when we are in Montreal we go to Numbers and have to scroll through
   all the Canada numbers from Vancouver, Toronto before we get to any Montreal numbers." The blob groups the emergency
   data by country (F.emergency[cc]); every hospital, pharmacy and consulate carries its base and every health line a
   region, so the app regroups it per city here, at render time. The Sick card uses the same view. */
const BASE_OF_CITY = { Vancouver: 'vancouver', Whistler: 'whistler', Toronto: 'toronto', 'New York': 'newyork', 'Montréal': 'montreal', Montreal: 'montreal', Tokyo: 'tokyo', Nagoya: 'nagoya' };
const REGION_BASES = [['aichi', ['nagoya']], ['nagoya', ['nagoya']], ['tokyo', ['tokyo']], ['japan', ['tokyo', 'nagoya']],
  ['nyc', ['newyork']], ['new york', ['newyork']], ['usa', ['newyork']], ['united states', ['newyork']],
  ['québec', ['montreal']], ['quebec', ['montreal']], ['ontario', ['toronto']], ['british columbia', ['vancouver', 'whistler']], ['bc', ['vancouver', 'whistler']],
  ['canada', ['vancouver', 'whistler', 'toronto', 'montreal']]];
const CONSULATE_BASE = { whistler: 'vancouver', nagoya: 'tokyo' };   // bases without an Australian post of their own
function regionBases(region) { const r = String(region || '').toLowerCase(); const hit = REGION_BASES.find(([k]) => r.includes(k)); return hit ? hit[1] : []; }
function hereCity(ctx) {
  const day = S.family.days.find((d) => d.date === ctx.date), c = day ? Quests.dayCity(day) : '';
  return BASE_OF_CITY[c] ? c : ctx.city;             // a Nagoya day trip counts as Nagoya, not the Tokyo bed
}
function tripCities() {
  const out = [];
  for (const d of S.family.days) { const c = Quests.dayCity(d); if (BASE_OF_CITY[c] && !out.includes(c)) out.push(c); }
  for (const s of S.family.stays) if (BASE_OF_CITY[s.city] && !out.includes(s.city)) out.push(s.city);
  return out;
}
function cityEmergency(city) {
  const F = S.family, base = BASE_OF_CITY[city], cc = COUNTRY[city], E = (F.emergency || {})[cc];
  if (!base || !E) return null;
  const mine = (list, b = base) => (list || []).filter((x) => x.base === b);
  let consulates = mine(E.consulates_verified);
  if (!consulates.length && CONSULATE_BASE[base]) consulates = mine(E.consulates_verified, CONSULATE_BASE[base]);
  if (!consulates.length) consulates = E.consulates || [];
  return { city, base, cc, country: E.name, numbers: E.numbers || [], hospitals: mine(E.hospitals), pharmacies: mine(E.pharmacies),
    health_lines: (E.health_lines || []).filter((h) => regionBases(h.region).includes(base)),
    consulates, insurers: E.insurers || [], medicine: E.medicine || [] };
}
function openNumbers() {
  const ctx = currentContext(), here = hereCity(ctx), cities = tripCities();
  const order = cities.includes(here) ? [here].concat(cities.filter((c) => c !== here)) : cities;
  let html = `<h1 class="h1">📒 Numbers</h1><p class="small muted">${order.includes(here) ? `${esc(here)} is open. Tap another city for its numbers.` : 'Tap a city for its numbers.'}</p>`;
  for (const city of order) {
    const E = cityEmergency(city);
    if (!E) continue;
    const isHere = city === here, key = Quests.CITY_KEY[city] || 'home';
    html += `<details class="numbers-city" style="border-left-color: var(--c-${esc(key)})"${isHere ? ' open' : ''}><summary>${Quests.CITY_EMOJI[city] || '📍'} ${esc(city)} <span class="muted">· ${esc(E.country)}</span>${isHere ? '<span class="chip red">here</span>' : ''}</summary>`;
    html += kv(E.numbers.map((c) => [c.who, c.phone + (c.ref ? ' · ' + c.ref : '')]));
    if (E.hospitals.length) html += `<div class="h3">Hospital for a sick child</div>` + E.hospitals.map((h) => `<div class="card slim"><div class="cardhead">${ikName(h.name)}${h.open_24h ? '<span class="chip">24 h</span>' : ''}</div>${ikAddr(h.address_en)}${h.address_ja ? `<div class="ja ik-addr">${esc(h.address_ja)}</div>` : ''}${ikPhone(h.phone)}${note('', h.notes)}${h.coord && h.coord.lat != null ? mapsLink(h.coord.lat, h.coord.lon, h.name) : ''}</div>`).join('');
    if (E.pharmacies.length) html += `<div class="h3">Pharmacy at night</div>` + E.pharmacies.map((p) => `<div class="card slim"><div class="cardhead">${ikName(p.name)}</div>${ikAddr(p.address_en)}${p.address_ja ? `<div class="ja ik-addr">${esc(p.address_ja)}</div>` : ''}${ikPhone(p.phone)}${fact('🕒', p.hours ? ikTime(p.hours) : '')}${note('', p.notes)}</div>`).join('');
    if (E.medicine.length) html += E.medicine.map((m) => `<div class="small muted">${esc(m)}</div>`).join('');
    if (E.health_lines.length) html += `<div class="h3">Health lines</div>` + kv(E.health_lines.map((h) => [h.name, `${h.number} · ${h.hours}`]));
    if (E.consulates.length) html += `<div class="h3">Australian consulate</div>` + E.consulates.map((c) => `<div class="card slim"><div class="cardhead">${ikName(c.who || c.name)}</div>${ikAddr(c.address_en)}${ikPhone(c.phone)}${fact('🕒', c.hours ? ikTime(c.hours) : '')}${note('', c.ref)}${note('After hours', c.after_hours)}</div>`).join('');
    if (E.insurers.length) html += `<div class="h3">Insurance</div>` + kv(E.insurers.map((c) => [c.who, c.phone + (c.ref ? ' · ' + c.ref : '')]));
    html += `</details>`;
  }
  openModal(html);
}
function openTaxiCard(c) {
  const F = S.family;
  const take = (F.phrases || []).find((p) => p.id === 'take-us-here'), takeFr = (F.phrases || []).find((p) => p.id === 'fr-take-us-here'), kb = (F.koban || []).find((k) => k.venue_id === c.id);
  openModal(`<div class="taxi-full"><div class="muted">${esc(c.title_en)}</div>${c.name_ja ? `<div class="ja">${esc(c.name_ja)}</div>` : ''}${c.name_fr ? `<div class="fr">${esc(c.name_fr)}</div>` : ''}${c.address_ja ? `<div class="addr-ja">${esc(c.address_ja)}</div>${take ? `<div class="ja">${esc(take.ja)}</div>` : ''}` : ''}<div class="big">${esc(c.address_en)}</div>${isMontreal(c.base) && takeFr ? `<div class="fr">${esc(takeFr.fr)}</div>` : ''}${coordLine(c.coord) ? `<div class="mono">${coordLine(c.coord)}</div>` : ''}${c.notes ? `<div class="small muted" style="margin-top:8px">${tel(c.notes)}</div>` : ''}${kb ? `<div class="small" style="margin-top:8px"><b>Police box:</b> ${tel(kb.note)}</div>` : ''}${c.coord && c.coord.lat != null ? mapsLink(c.coord.lat, c.coord.lon, c.title_en) : ''}${c.coord && c.coord.lat != null ? `<div class="row"><a class="btn" href="#" data-focus="${esc(c.id)}">Show on our map</a></div>` : ''}</div>`);
  wireGo($('#modal-inner'));
}
function openTaxiById(id) { const c = (S.family.taxi_cards || []).find((x) => x.id === id); if (c) openTaxiCard(c); }
$('#btn-sos').onclick = () => { if (S.family) show('sos'); };

function renderDays() {
  /* 21 Nov 2026: an agenda. One line per day under a heading per place; a tap opens the day. Today is open. */
  const ctx = currentContext(), days = S.family.days;
  const body = (d) => fact('🛏️', lbl('Sleep') + ikName(d.sleep)) + `<div class="plan">${nl(d.plan)}</div>` +
    eventsOn(d.date).map((e) => fact('🎟️', (e.time ? ikTime(e.time) + ' ' : '') + ikName(e.event) + (e.venue ? ` <span class="muted">· ${esc(e.venue)}</span>` : ''))).join('') +
    fact('🕒', d.travel ? ikTime(d.travel) : '') + fact('⚠️', d.heads_up ? nl(d.heads_up) : '', 'ik-warn');
  let html = `<h1 class="h1">Days</h1>`, leg = null;
  days.forEach((d, i) => {
    const city = Quests.dayCity(d);
    if (city !== leg) {
      let j = i; while (j + 1 < days.length && Quests.dayCity(days[j + 1]) === city) j++;
      html += `<div class="leghead">${cityTag(city)}<span class="muted small">${esc(fmtDate(d.date))}${j > i ? ' → ' + esc(fmtDate(days[j].date)) : ''}</span></div>`;
      leg = city;
    }
    const today = d.date === ctx.date, past = d.date < ctx.date;
    html += `<details class="card dayrow${past ? ' past' : ''}${today ? ' today-now' : ''}" id="day-${d.date}"${today ? ' data-now open' : ''}>
      <summary><span class="when">${esc(d.label)}</span>${today ? '<span class="chip red">today</span>' : ''}${d.where !== city ? ikName(d.where) : ''}${eventsOn(d.date).length ? '<span class="dayflag">🎟️</span>' : ''}${d.heads_up ? '<span class="dayflag">⚠️</span>' : ''}<span class="daypeek">${esc(String(d.plan || '').split('\n')[0])}</span></summary>${body(d)}</details>`;
  });
  $('#screen-days').innerHTML = html;
}

function renderMoves() {
  const F = S.family, nm = nextMove(), iNext = nm ? F.moves.indexOf(nm) : F.moves.length;
  const body = (m, open) => {
    const parts = m.carrier.split('·'), num = parts.slice(1).join('·').trim();
    const bags = m.bags ? (m.bags.checked.startsWith('None') || m.bags.checked.startsWith('—') ? 'No checked bags. Cabin: ' + m.bags.cabin : `Checked: ${m.bags.checked} (${m.bags.who}). Cabin: ${m.bags.cabin}`) : '';
    const checkin = m.checkin ? `Opens ${m.checkin.opens}. Closes ${m.checkin.closes}.${m.checkin.bag_drop_closes ? ' Bag drop closes ' + m.checkin.bag_drop_closes + '.' : ''}` : '';
    return fact('🕒', ikTime(`${m.depart} → ${m.arrive}`), 'bigfact') +
      fact('🔖', [num ? lbl(/train|rail|shinkansen|coach|bus/i.test(m.mode || '') ? 'Service' : 'Flight') + ikCode(num) : '', m.ref ? lbl('Booking') + ikCode(m.ref) : ''].filter(Boolean).join(' ')) +
      fact('💺', m.seats ? lbl('Seats') + ikCode(m.seats) : '') +
      fact('⚠️', m.check ? lbl('Check') + esc(m.check) : '', 'ik-warn') +
      fold('Bags, check-in and notes', note('Bags', bags) + note('Check-in', checkin) + note('Notes', m.notes), open);
  };
  let html = `<h1 class="h1">Moves</h1><p class="small muted">${S.guest ? 'All times are the local time of the place.' : 'All times local. Clock times only; check the boarding pass where it says "check".'}</p>`;
  html += F.moves.map((m, i) => {
    const who = `${moveGlyph(m.mode)} ${esc(m.carrier.split('·')[0].trim())}`, route = `${ikName(m.frm)} <span class="arrow">→</span> ${ikName(m.to)}`;
    if (i < iNext) return `<details class="card past" id="move-${i}"><summary><span class="when">${esc(m.label)}</span><span class="muted">${moveGlyph(m.mode)}</span>${route}</summary>${body(m)}</details>`;
    const next = m === nm;
    return `<div class="card${next ? ' today-now' : ''}" id="move-${i}"${next ? ' data-now' : ''}>
      <div class="cardhead"><span class="when">${esc(m.label)}</span><span class="muted">${who}</span><span class="chip">${esc(m.status)}</span>${next ? '<span class="chip red">next</span>' : ''}</div>
      <div class="cardtitle">${route}</div>${body(m)}</div>`;
  }).join('');
  if (!S.guest) html += `<h2 class="h2" id="transfers">Getting between airports, stations and beds</h2>` + F.transfers.map((t) => `<div class="card slim">
    <div class="cardhead"><span class="when">${esc(t.label)}</span>${ikTime(t.time)}<span class="chip">${esc(t.status)}</span></div>
    <div>${ikName(t.route)}</div>${note('', t.how)}</div>`).join('');
  $('#screen-moves').innerHTML = html;
}

function renderStays() {
  const F = S.family;
  if (!F) return;                                    // hidden before unlock: lockVault() calls this with nothing to draw
  const pins = {};
  if (S.vault) for (const p of S.vault.stay_pins) pins[p.conf] = p.pin;
  const today = currentContext().date;
  /* the one that matters now: the bed for tonight, else the next one */
  const now = F.stays.find((s) => s.checkin_date <= today && today < s.checkout_date) || F.stays.find((s) => s.checkin_date > today) || null;
  const body = (s, open) =>
    ikAddr(s.address) + (s.address_ja ? `<div class="ja ik-addr">${esc(s.address_ja)}</div>` : '') +
    fact('🕒', lbl('In') + ikTime(`${fmtDate(s.checkin_date)} · from ${s.checkin_from}`)) +
    fact('🕒', lbl('Out') + ikTime(`${fmtDate(s.checkout_date)} · by ${s.checkout_by}`)) +
    ikPhone(s.phone) +
    (S.guest ? '' : fact('🔖', (s.conf ? lbl('Confirmation') + ikCode(s.conf) + ' ' : '') + (pins[s.conf] ? lbl('PIN') + ikCode(pins[s.conf]) : '<span class="muted small">PIN in the vault</span>'))) +   // a guest's file has no address, phone, booking or note: only the name, the town and the times
    fold('Getting there, leaving and notes', note('You arrive', s.arrive) + note('You leave', s.leave) + note('Notes', s.notes) + (coordLine(s.coord) ? `<div class="ik-note"><b>Where</b><span class="mono">${coordLine(s.coord)}</span></div>` : ''), open) +
    (s.coord && s.coord.lat != null ? mapsLink(s.coord.lat, s.coord.lon, s.property) : '');
  $('#screen-stays').innerHTML = `<h1 class="h1">Stays</h1>` + F.stays.map((s) => {
    if (s.checkout_date <= today) return `<details class="card past" id="stay-${esc(s.n)}"><summary>${cityTag(s.city)}${ikName(s.property)}<span class="muted small">${esc(fmtDate(s.checkin_date))} → ${esc(fmtDate(s.checkout_date))}</span></summary>${body(s)}</details>`;
    const mark = s === now ? (s.checkin_date <= today ? 'now' : 'next') : '';
    return `<div class="card${mark ? ' today-now' : ''}" id="stay-${esc(s.n)}"${mark ? ' data-now' : ''}>
      <div class="cardhead">${cityTag(s.city)}<span class="chip">${esc(s.nights)} night${String(s.nights) === '1' ? '' : 's'}</span>${mark ? `<span class="chip red">${mark}</span>` : ''}</div>
      <div class="cardtitle">${ikName(s.property)}</div>${body(s)}</div>`;
  }).join('');
}

function currentTheme() { const t = settings.theme; if (t !== 'auto') return t; return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; }
const vaultPins = () => (S.vault && (S.vault.overlay || {}).features) || [];   // the map pins only an open vault adds
function mountMap() {
  if (S.mapMounted || !window.DossierMap) return;
  S.mapMounted = true;
  window.DossierMap.mount({ container: $('#screen-map'), family: S.family, theme: currentTheme(), today: currentContext().date, onTaxi: openTaxiById, guest: !!S.guest })
    .then(() => { if (S.guest) { const ll = guestDot(); if (ll) window.DossierMap.focus(ll[1], ll[0], 11); } else if (S.vault) window.DossierMap.setVaultFeatures(vaultPins()); })
    .catch((e) => { S.mapMounted = false; const b = $('#map-packbar'); if (b) b.textContent = 'Map failed: ' + (e.message || e) + ' · open the Map again to retry'; });   // the next visit tries again (it used to stay failed until the app was restarted)
}
/* A guest's Map (v62). Andy: "They can see maps and our current location but not the full maps location lists". The
   basemap and one dot: the town the family is in by the timetable (the globe's reading), at the town's own centre.
   No list of places, no pin for a bed, a venue or a hospital (the guest file carries none), and the guest's own
   location is never asked for. */
function guestDot() {
  if (!S.guest || !window.DossierMap || !window.Globe || !Globe.cityLL) return null;
  const ctx = currentContext();
  let city = ctx.city === 'Home' ? 'Townsville' : ctx.city, name = '';
  try { const w = Globe.whereNow(ctx, S.family); if (w && w.riding) { city = w.riding.from; name = `${w.riding.word} ${w.riding.glyph} · ${w.riding.from} → ${w.riding.to}`; } else if (w && w.here) city = w.here; } catch (e) { /* the day's town will do */ }
  const ll = Globe.cityLL(city);
  window.DossierMap.setVaultFeatures(ll ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: ll }, properties: { id: 'here', layer: 'here', name_en: name || `The family is in ${city}`, notes: `${fmtDate(ctx.date)} · the town only: guests are not shown addresses.` } }] : []);
  return ll;
}
function renderGuestMap() {
  $('#screen-map').innerHTML = `<h1 class="h1">Map</h1><p class="small muted">The red dot is the town the family is in today.</p>
    <div id="map-wrap"><div id="map"></div><div id="map-packbar">Loading map…</div>
      <div id="map-outside" class="hidden">Outside the trip's maps here. <a class="btn" href="#" target="_blank" rel="noopener">Open in Google Maps</a></div>
      <div id="map-card" class="hidden"></div></div>
    <p class="tiny muted">The map needs internet. It shows towns, never addresses.</p>`;
}
function renderMap() {
  if (S.guest) return renderGuestMap();
  const F = S.family;
  const layers = {};
  for (const f of (F.overlay && F.overlay.features) || []) (layers[f.properties.layer] = layers[f.properties.layer] || []).push(f.properties);
  const titles = { stays: 'Stays', moves: 'Airports, stations, pickups', venues: 'Venues', emergency: 'Hospitals, police, pharmacies, consulates, evacuation', rally: 'Rally points (proposed)' };
  let html = `<h1 class="h1">Map</h1>
    <div id="map-wrap"><div id="map"></div><div id="map-packbar">Loading map…</div>
      <button class="btn primary" id="map-me" title="Centre on me">◉ Me</button><div id="map-gps-state"></div>
      <div id="map-outside" class="hidden">Outside the offline packs here. <a class="btn" href="#" target="_blank" rel="noopener">Open in Google Maps</a></div>
      <div id="map-card" class="hidden"></div></div>
    <div class="row" id="map-filter"><button class="pill" id="map-packs-toggle">Offline maps</button></div>
    <div id="map-packs" class="card hidden"></div>
    <p class="tiny muted">Directions and search: use the map button on a place. It opens Google Maps while there is internet and Organic Maps when there is not. Location is used only on this screen and never stored.</p>
    <h2 class="h2">All places as a list</h2>`;
  for (const layer of ['stays', 'moves', 'venues', 'emergency', 'rally']) {
    if (!layers[layer]) continue;
    html += `<details><summary>${esc(titles[layer])} <span class="chip">${layers[layer].length}</span></summary>` + layers[layer].map((p) => `
      <div style="padding:8px 0;border-top:1px solid var(--border)"><b>${esc(p.name_en)}</b>${p.name_ja ? ` <span class="ja small">${esc(p.name_ja)}</span>` : ''}
      <div class="small">${esc(p.address_en)}</div>${p.address_ja ? `<div class="small">${esc(p.address_ja)}</div>` : ''}
      <div class="mono small">${(+p.lat).toFixed(5)}, ${(+p.lon).toFixed(5)} · ${esc(p.plus_code)}</div>${p.notes ? `<div class="tiny muted">${esc(p.notes)}</div>` : ''}
      ${mapsLink(p.lat, p.lon, p.name_en)}</div>`).join('') + `</details>`;
  }
  $('#screen-map').innerHTML = html;
}

function renderTaxi() {
  const F = S.family;
  const phrases = Object.fromEntries((F.phrases || []).map((p) => [p.id, p]));
  const kobans = Object.fromEntries((F.koban || []).map((k) => [k.venue_id, k]));
  const BASE_LABEL = { vancouver: 'Vancouver', whistler: 'Whistler', toronto: 'Toronto', 'new york': 'New York', newyork: 'New York', 'montréal': 'Montréal', montreal: 'Montréal', tokyo: 'Tokyo', nagoya: 'Nagoya' };
  const bases = [...new Set(F.taxi_cards.map((c) => c.base))].filter((b) => BASE_LABEL[b]);
  let html = `<h1 class="h1">Taxi cards</h1><div class="pill-row" id="taxi-pills"><button class="pill active" data-base="all">All</button>${bases.map((b) => `<button class="pill" data-base="${esc(b)}">${esc(BASE_LABEL[b])}</button>`).join('')}</div>`;
  html += `<ul class="list" id="taxi-list">` + F.taxi_cards.map((c, i) => `<li data-base="${esc(c.base)}"><a href="#" data-card="${i}" class="taxi-go">${ikName(c.title_en)}<span class="chev">›</span></a>${c.name_ja ? `<div class="ja">${esc(c.name_ja)}</div>` : ''}${c.name_fr ? `<div class="fr">${esc(c.name_fr)}</div>` : ''}${ikAddr(c.address_en)}</li>`).join('') + `</ul>`;
  const lang0 = isMontreal(currentContext().city) ? 'fr' : 'ja';
  html += `<h2 class="h2" id="phrases">Phrases</h2><div class="pill-row" id="phrase-pills"><button class="pill${lang0 === 'ja' ? ' active' : ''}" data-lang="ja">Japanese</button><button class="pill${lang0 === 'fr' ? ' active' : ''}" data-lang="fr">French · Montréal</button></div>`;
  html += (F.phrases || []).map((p) => phraseCard(p, lang0)).join('');
  $('#screen-taxi').innerHTML = html;
  $('#phrase-pills').onclick = (e) => { const b = e.target.closest('.pill'); if (!b) return; document.querySelectorAll('#phrase-pills .pill').forEach((p) => p.classList.toggle('active', p === b)); document.querySelectorAll('#screen-taxi .phrase').forEach((c) => c.classList.toggle('hidden', c.dataset.lang !== b.dataset.lang)); };
  $('#taxi-pills').onclick = (e) => { const b = e.target.closest('.pill'); if (!b) return; document.querySelectorAll('#taxi-pills .pill').forEach((p) => p.classList.toggle('active', p === b)); document.querySelectorAll('#taxi-list li').forEach((li) => li.classList.toggle('hidden', b.dataset.base !== 'all' && li.dataset.base !== b.dataset.base)); };
  $('#taxi-list').onclick = (e) => {
    const a = e.target.closest('[data-card]'); if (!a) return; e.preventDefault();
    openTaxiCard(F.taxi_cards[+a.dataset.card]);
  };
}

function renderProtocols() {
  const P = S.family.protocols || {}, lk = P.lost_kid || {}, pace = P.pace || {}, ps = P.phone_stolen || {};
  let html = `<h1 class="h1">Protocols</h1>`;
  html += `<div class="card"><div class="h2">Lost kid</div>${stepsList(lk.steps, currentContext())}<div><b>Say:</b> ${esc(lk.say_en || '')}</div>${lk.say_ja ? `<div class="ja">${esc(lk.say_ja)}</div>` : ''}${lk.say_romaji ? `<div class="tiny muted">${esc(lk.say_romaji)}</div>` : ''}${lk.say_fr ? `<div class="fr">${esc(lk.say_fr)} <span class="tiny muted">Montréal</span></div>` : ''}<div class="red">${esc(lk.morning_photo || '')}</div></div>`;
  html += `<div class="card small muted">Sick or hurt, the kids' own "I'm lost" card, disasters and the say-it lines are under SOS.</div>`;
  html += `<div class="card"><div class="h2">PACE</div>${kv([['Primary', pace.primary], ['Alternate', pace.alternate], ['Contingency', pace.contingency], ['Emergency', pace.emergency]])}</div>`;
  html += `<div class="card"><div class="h2">Phone stolen</div>${fold('iPhone (Sarah)', (ps.ios || []).length ? `<ol class="steps">${ps.ios.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : '')}${fold('Android (Andy)', (ps.android || []).length ? `<ol class="steps">${ps.android.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : '')}${kv([['SIM / eSIM', ps.sim], ['Wallet cards', ps.wallet_lock], ['Sign out everywhere', ps.sign_out_everywhere]])}${(ps.carriers || []).some((c) => c && (c.carrier || c.lost_sim)) ? `<div class="h3">Carriers: suspend the SIM or eSIM</div>${kv((ps.carriers || []).filter((c) => c && (c.carrier || c.lost_sim)).map((c) => [c.who || 'Carrier', [c.carrier, c.lost_sim].filter(Boolean).join(' · ') + (c.note ? ' — ' + c.note : '')]))}` : ''}<div class="small muted">Card-lock list: in the vault.</div></div>`;
  $('#screen-protocols').innerHTML = html;
}

/* ------------------------------------------------------------------ vault */
function armVaultLock() {
  clearTimeout(S.vaultTimer);
  S.vaultTimer = setTimeout(lockVault, VAULT_LOCK_MS);
}
function lockVault() {
  if (window.VaultDocs) VaultDocs.lock();             // an opened ticket leaves the screen with it
  S.vault = null; clearTimeout(S.vaultTimer);
  $('#screen-vault').innerHTML = '';                 // never leave decrypted vault text in the DOM, even hidden
  if (S.screen === 'vault') renderVault();
  Tickets.lock();                                    // the ticket pack opens with the same key, so it closes with it too
  renderStays();                                     // inline PINs disappear again
  if (window.DossierMap && !S.guest) window.DossierMap.setVaultFeatures([]);   // (a guest's map keeps its one dot there: guestDot)
}
/* choosing a file to add (vaultdocs.js) sends the app to the background for a moment: the Vault stays open for that, up to three minutes */
document.addEventListener('visibilitychange', () => { if (document.hidden && !(S.vaultHold && Date.now() - S.vaultHold < 180000)) lockVault(); });
['click', 'touchstart', 'keydown'].forEach((ev) => document.addEventListener(ev, () => { if (S.vault) armVaultLock(); }, { passive: true }));

async function renderVault() {
  const el = $('#screen-vault');
  if (settings.readerMode) { el.innerHTML = `<h1 class="h1">Vault</h1><div class="card">Reader mode is on for this device, so the vault is hidden. Turn it off in Settings on a parent's phone only.</div>`; return; }
  if (S.vault) {
    const V = S.vault;
    armVaultLock();
    el.innerHTML = `<h1 class="h1">Vault <span class="chip red">locks in 5 min</span></h1>
      <button class="btn block" id="vault-lock">Lock now</button>
      ${Tickets.visible() ? '<button class="btn block" id="vault-tickets">🎟️ Tickets and documents are under Tickets</button>' : ''}
      <div class="card"><div class="h2">Stay PINs and door codes</div><table class="t"><tr><th>Stay</th><th>Conf</th><th>PIN</th></tr>${V.stay_pins.map((p) => `<tr><td>${esc(p.property)}<br><span class="muted small">${esc(p.city)} · ${esc(p.dates)}</span></td><td class="mono">${esc(p.conf)}</td><td class="mono big">${esc(p.pin)}</td></tr>`).join('')}</table>${V.door_codes.map((d) => `<div class="small muted" style="margin-top:6px"><b>${esc(d.stay)}:</b> ${esc(d.note)}</div>`).join('')}</div>
      <div class="card"><div class="h2">Entry documents</div><table class="t"><tr><th>Person</th><th>Document</th><th>Number</th><th>Valid to</th></tr>${V.entry.eta.map((e) => `<tr><td>${esc(e.person)}</td><td>Canada eTA</td><td class="mono">${esc(e.number)}</td><td>${esc(e.valid_to)}</td></tr>`).join('')}${V.entry.esta.map((e) => `<tr><td>${esc(e.person)}</td><td>US ESTA</td><td class="mono">${esc(e.number)}</td><td>${esc(e.valid_to)}</td></tr>`).join('')}</table>${V.entry.esta_group ? `<div class="mono small">ESTA group ${esc(V.entry.esta_group)}</div>` : ''}<div class="small muted">${esc(V.entry.passports)}</div></div>
      <div class="card"><div class="h2">Insurance policies</div>${V.policies.map((p) => `<div class="h3">${esc(p.name)}</div>${kv([['Policy', p.number], ['Covers', p.when], ['Emergency', p.emergency], ['Claims', p.claims]])}`).join('')}</div>
      <div class="card"><div class="h2">5 January: the plan</div>${kv(V.surprise.filter((r) => r.text).map((r) => [r.label || '·', r.text + (r.note ? ' — ' + r.note : '')]))}</div>
      <div class="card"><div class="h2">Card-lock list</div>${(V.card_lock || []).length ? kv(V.card_lock.map((r) => [r.label || '·', r.text + (r.note ? ' — ' + r.note : '')])) : `<div class="small">${esc(V.card_lock_note || '')}</div>`}</div>`;
    $('#vault-lock').onclick = lockVault;
    const vt = $('#vault-tickets'); if (vt) vt.onclick = () => show('tickets');   // the codes from the computer and what is added on the phone share that screen (v58)
    return;
  }
  return vaultGate(el, 'Vault', 'Open vault', '', renderVault);
}
/* The Vault's lock as a form any screen behind it can show (22 Nov 2026: Tickets opens with the Vault's key and PIN).
   `done` runs once S.vault is open. Everything is looked up inside `el`: two of these forms can be in the page at once. */
async function vaultGate(el, title, button, note, done) {
  const key = await kvGet('key:vault'), pinRec = await kvGet('pin:vault');
  const mode = key && pinRec ? 'pin' : 'passphrase';
  const q = (sel) => el.querySelector(sel);
  el.innerHTML = `<h1 class="h1">${title}</h1><div class="card centre">
    ${note ? `<p class="small">${esc(note)}</p>` : ''}
    <p class="muted vg-msg">${mode === 'pin' ? 'Vault PIN' : 'First time on this device: the Vault passphrase, then choose a Vault PIN.'}</p>
    <form class="vg-form" autocomplete="off">
      ${mode === 'pin' ? `<input type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" class="input pin vg-pin" required>`
      : `<input type="password" autocapitalize="none" autocorrect="off" spellcheck="false" class="input vg-pp" placeholder="Vault passphrase" required>
         <input type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" class="input pin vg-pin1" placeholder="PIN" required>
         <input type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" class="input pin vg-pin2" placeholder="PIN again" required>`}
      <button class="btn primary" type="submit">${esc(button)}</button>
    </form><p class="error hidden vg-err"></p></div>`;
  q('.vg-form').onsubmit = async (e) => {
    e.preventDefault();
    const err = q('.vg-err'); err.classList.add('hidden');
    try {
      const env = S.vaultEnv || (S.vaultEnv = await loadEnvelope('vault'));
      if (mode === 'pin') {
        const r = await checkPin('vault', q('.vg-pin').value); q('.vg-pin').value = '';
        if (r === 'wiped') return vaultGate(el, title, button, note, done);
        if (r !== 'ok') { err.textContent = `Wrong PIN. ${r.split(':')[1] || 0} tries left.`; return err.classList.remove('hidden'); }
        try { S.vault = await decryptWith(await kvGet('key:vault'), env); }
        catch (mismatch) { await kvDel('key:vault'); await kvDel('pin:vault'); S.vaultEnv = null; await vaultGate(el, title, button, note, done); const p = q('.vg-msg'); if (p) p.textContent = 'The stored key no longer matches this build. Vault passphrase again, then a new PIN.'; return; }
      } else {
        const a = q('.vg-pin1').value, b = q('.vg-pin2').value;
        if (!/^\d{4}$/.test(a) || a !== b) { err.textContent = 'PIN must be four digits, typed twice the same.'; return err.classList.remove('hidden'); }
        const pp = q('.vg-pp').value, k = await deriveKey(pp, env);
        S.vault = await decryptWith(k, env);
        await kvSet('key:vault', k); await setPin('vault', a);
        if (window.VaultDocs) { try { await VaultDocs.keep(pp); } catch (e2) { /* the Vault card offers to turn documents on */ } }
      }
      armVaultLock();
      renderStays();
      if (window.DossierMap) window.DossierMap.setVaultFeatures(vaultPins());
      done();
    } catch (ex) { err.textContent = 'That did not open the vault.'; err.classList.remove('hidden'); }
  };
}

/* ------------------------------------------------------------------ settings and updates */
/* Settings controls are all buttons (31 Oct): on Andy's phone the checkboxes and the native date input did not take
   taps, so each option is a big switch and the preview day is picked from a strip of day chips. */
function switchRow(opt, text) {
  const on = !!settings[opt];
  return `<button class="switch${on ? ' on' : ''}" data-switch="${opt}" role="switch" aria-checked="${on}"><span class="sw-track"><span class="sw-knob"></span></span><span class="sw-text">${text}</span><span class="sw-state">${on ? 'On' : 'Off'}</span></button>`;
}
function previewPicker() {
  const days = S.family.days, cur = S.preview || '', i = days.findIndex((d) => d.date === cur);
  const chip = (d) => { const c = Quests.dayCity(d); return `<button class="day${d.date === cur ? ' today' : ''}" data-pv="${d.date}"><span class="de">${Quests.CITY_EMOJI[c] || '📍'}</span><span class="dn">${+d.date.slice(8, 10)}</span><span class="dw">${esc(fmtDate(d.date).slice(-3))}</span></button>`; };
  const status = cur && i >= 0 ? `Previewing <b>${esc(fmtDate(cur))}</b> · ${esc(Quests.dayCity(days[i]))} · day ${i + 1} of ${days.length}` : 'Showing the real date.';
  return `<div class="small" id="pv-status">${status}</div>
    <div class="strip pv-strip" id="pv-strip"><button class="day more${cur ? '' : ' today'}" data-pv=""><span class="de">⏰</span><span class="dn">Now</span><span class="dw">real</span></button>${days.map(chip).join('')}</div>
    <div class="row"><button class="btn" id="pv-prev">◀ Day before</button><button class="btn" id="pv-next">Day after ▶</button><button class="btn" id="opt-preview-clear"${cur ? '' : ' disabled'}>Back to today</button></div>`;
}
/* A guest's Settings (v62). Andy: "guest users can only change light mode, text size, confetti animations, sounds and see
   which build and check for new build", and in place of "Whose device is this?" the guests on this phone: add, change,
   remove, pick. Nothing else of the family's Settings is drawn. */
function renderGuestSettings() {
  const root = $('#screen-settings');
  root.innerHTML = `<h1 class="h1">⚙️ Settings</h1>
    <div class="card"><div class="h3">Theme</div><div class="row">${['auto', 'light', 'dark'].map((t) => `<button class="pill${settings.theme === t ? ' active' : ''}" data-theme="${t}">${t}</button>`).join('')}</div></div>
    <div class="card"><div class="h3">Text size</div>${switchRow('bigText', 'Big text')}</div>
    <div class="card"><div class="h3">Confetti, animations and sounds</div><p class="small muted">Auto follows the phone's reduce-motion setting.</p><div class="row">${['auto', 'on', 'off'].map((t) => `<button class="pill${FX.pref() === t ? ' active' : ''}" data-fx="${t}">${t}</button>`).join('')}</div>${switchRow('sound', 'Sound effects')}</div>
    ${Guests.settingsCard()}
    <div class="card"><div class="h3">Build</div><div>${esc(VERSION)} · built ${esc(BUILT)}</div><button class="btn block" id="opt-update">Check for a newer build</button><div class="small muted" id="update-msg"></div><div class="tiny muted" id="sync-line">${esc(Quests.syncText())}</div></div>`;
  const redraw = () => { const y = window.scrollY; renderSettings(); window.scrollTo(0, y); };
  root.querySelectorAll('[data-theme]').forEach((b) => b.onclick = () => { settings.theme = b.dataset.theme; redraw(); if (window.DossierMap) window.DossierMap.setTheme(currentTheme()); });
  root.querySelectorAll('[data-fx]').forEach((b) => b.onclick = () => { FX.setPref(b.dataset.fx); redraw(); });
  root.querySelectorAll('[data-switch]').forEach((b) => b.onclick = () => { const opt = b.dataset.switch; if (opt !== 'bigText' && opt !== 'sound') return; settings[opt] = !settings[opt]; redraw(); });
  Guests.wireChips(root, redraw);
  $('#opt-update').onclick = () => { checkForUpdate(true); if (window.Sync) Sync.sync(); };   // the newest build, and the newest postcards while it is asking
}
/* Mum and Dad's phone (v62): who is following along, and the two switches over them. One guest reply is removed from the
   🗑️ beside it on Postcards; a phone blocked there is let back in here. */
function guestsCard() {
  if (!window.Guests || !Quests.isParentDevice()) return '';
  const g = Guests.summary();
  let h = `<div class="card" id="guests-card"><div class="h3">Guests</div>`;
  if (!g.passes && !g.phones && !g.blocked.length) return h + `<p class="small muted">Friends and family who follow along with a link and a guest PIN. No guest invitation is open for this trip yet.</p></div>`;
  h += `<p class="small muted">Friends and family following along. They read; on Postcards they can tap an emoji and write back in words. The 🗑️ beside anything a guest wrote removes it, or blocks that phone.</p>`;
  h += `<div class="small">${g.phones ? `${g.phones} guest phone${g.phones === 1 ? ' has' : 's have'} reacted or replied${g.people.length ? ': ' + esc(g.people.join(', ')) : ''}.` : 'No guest has reacted or replied yet.'} <span class="muted">A guest who only reads does not show here.</span></div>`;
  if (g.passes) h += `<button class="switch${g.paused ? ' on' : ''}" id="opt-guest-pause" role="switch" aria-checked="${g.paused}"><span class="sw-track"><span class="sw-knob"></span></span><span class="sw-text">Pause guest reactions and replies (they can still read)</span><span class="sw-state">${g.paused ? 'On' : 'Off'}</span></button>`;
  for (const b of g.blocked) h += `<div class="row gblocked"><span class="small">🚫 Blocked: ${esc(b.names.length ? b.names.join(', ') : 'a guest phone')}</span><button class="btn small-btn" data-gunblock="${esc(b.gdev)}">Let back in</button></div>`;
  return h + `<p class="small red hidden" id="guest-msg"></p></div>`;
}
function wireGuestsCard(root, redraw) {
  const say = (e) => { const m = $('#guest-msg'); if (m) { m.textContent = 'That did not go through: ' + ((e && e.message) || e) + ' Try again when online.'; m.classList.remove('hidden'); } };
  const pz = root.querySelector('#opt-guest-pause');
  if (pz) pz.onclick = () => { pz.disabled = true; Guests.pause(pz.getAttribute('aria-checked') !== 'true').then(redraw, (e) => { pz.disabled = false; say(e); }); };
  root.querySelectorAll('[data-gunblock]').forEach((b) => b.onclick = () => { b.disabled = true; Guests.blockDevice(b.dataset.gunblock, false).then(redraw, (e) => { b.disabled = false; say(e); }); });
}
function renderSettings() {
  if (S.guest) return renderGuestSettings();
  /* Grandma and Grandpa's phone (3 Nov 2026) keeps Settings foolproof: no confetti/sound card (nothing there plays), no reader
     mode, and whose phone this is, PIN-less opening and Forget this device sit behind the device PIN (Set-up). */
  const grand = Quests.isGrandDevice(), setup = grand && S.setupOpen;
  $('#screen-settings').innerHTML = `<h1 class="h1">⚙️ Settings</h1>
    <div class="card"><div class="h3">Theme</div><div class="row">${['auto', 'light', 'dark'].map((t) => `<button class="pill${settings.theme === t ? ' active' : ''}" data-theme="${t}">${t}</button>`).join('')}</div></div>
    <div class="card"><div class="h3">Text size</div>${switchRow('bigText', grand ? 'Big text' : 'Big text (for the kids and tired eyes)')}</div>
    <div class="card"><div class="h3">Home screen</div>${isInstalled() ? '<div class="small">✓ Running from its own Home screen icon.</div>' : Install.done ? '<div class="small">✓ Added. Open it from the Home screen icon from now on.</div>' : Install.evt ? '<button class="btn primary block" id="opt-install">📲 Add World Adventure to the Home screen</button>' : installHelpHtml()}</div>
    ${grand ? '' : `<div class="card"><div class="h3">Confetti, animations and sounds</div><p class="small muted">Auto follows the phone's reduce-motion setting.</p><div class="row">${['auto', 'on', 'off'].map((t) => `<button class="pill${FX.pref() === t ? ' active' : ''}" data-fx="${t}">${t}</button>`).join('')}<button class="btn small-btn" id="opt-fx-demo">Show me a level-up</button></div>${switchRow('sound', 'Sound effects: ticks, badges and level-ups')}<p class="tiny muted">Sounds start after the first tap on the phone; the ring/silent switch still wins.</p></div>`}
    ${Quests.settingsCard()}
    ${guestsCard()}
    <div class="card"><div class="h3">Photos and postcards</div><div class="small" id="media-msg">…</div>${grand ? '' : `<div class="tripbook"><button class="btn" id="opt-book">📕 Make the trip book</button><div class="small muted" id="book-msg">Every postcard, picture and score in one file to keep. It opens in any browser and prints as a book.</div></div>`}${Media.canSaveOriginals() ? `<div class="small" id="orig-msg"></div>` : ''}<div class="row"><button class="btn" id="opt-media-dl">Download all pictures (Wi-Fi)</button>${Quests.isParentDevice() || Quests.isGrandDevice() ? `<button class="btn" id="opt-media-clear">Clear downloaded pictures here</button>` : ''}${Media.canSaveOriginals() ? `<button class="btn" id="opt-orig-save">Save originals to Photos</button><button class="btn" id="opt-orig-clear">Clear saved originals</button>` : ''}</div>${Media.origHint() ? `<p class="tiny muted">${esc(Media.origHint())}</p>` : ''}${Quests.isParentDevice() ? `<div class="row"><button class="btn danger" id="opt-stories-wipe">🗑️ Delete all postcards and photos (everyone)</button></div>` : ''}<div class="tiny mono" id="diag" style="margin-top:8px;white-space:pre-wrap"></div><div class="row"><button class="btn" id="opt-errlog-clear">Clear error log</button></div><p class="tiny muted">Pictures and pages are encrypted on this device and in the cloud; only an unlocked device can open them, so the PIN and the phone's own lock are the gate.</p></div>
    ${Quests.isGrandDevice() ? '' : `<div class="card"><div class="h3">Preview a trip day</div><p class="small muted">Shows the app as it will look on that day: for testing and the dry run. Tap a day; tap Now to come back.</p>${previewPicker()}</div>`}
    ${grand && !setup ? `<div class="card"><div class="h3">Set-up</div><p class="small muted">Whose phone this is, opening without a PIN, and forgetting the device sit behind the device PIN, so nothing changes by accident.</p><div class="row"><button class="btn" id="opt-setup">Open set-up (asks for the PIN)</button></div></div>` : ''}
    ${setup ? Quests.roleCard() : ''}
    ${grand && !setup ? '' : `<div class="card"><div class="h3">This device</div>
      ${grand ? '' : switchRow('readerMode', 'Reader mode: hide the Vault (for the iPad)')}
      ${grand || !myMapId() ? '' : switchRow('ourPins', 'Google Maps opens with our pins and the train lines') + '<p class="small muted">Only where this device\'s Google Maps is signed in to the Google account that owns our pin map, or to one it is shared with. Anywhere else, leave it off.</p>'}
      ${switchRow('autoFamily', 'Open the family view without a PIN on this device')}
      ${switchRow('lite', 'Light mode: no animations, globe or map (older or small tablets)')}
      <button class="btn block" id="opt-forget">Forget this device (wipe stored keys, PINs and quest scores)</button></div>`}
    <div class="card"><div class="h3">Build</div><div>${esc(VERSION)} · built ${esc(BUILT)}</div><button class="btn block" id="opt-update">Check for a newer build</button><div class="small muted" id="update-msg"></div></div>
    <div class="card small muted">Storage: <span id="storage-msg">…</span></div>`;
  /* Every lookup below stays inside the Settings screen (15 Nov 2026). `[data-theme]` and `[data-fx]` are also attributes of
     <html> itself, so once a theme or an animation choice was made the whole page carried a click handler that redrew
     Settings on every tap anywhere in the app. */
  const root = $('#screen-settings'), redraw = () => { const y = window.scrollY; renderSettings(); window.scrollTo(0, y); };
  root.querySelectorAll('[data-theme]').forEach((b) => b.onclick = () => { settings.theme = b.dataset.theme; redraw(); if (window.DossierMap) window.DossierMap.setTheme(currentTheme()); });
  root.querySelectorAll('[data-fx]').forEach((b) => b.onclick = () => { FX.setPref(b.dataset.fx); redraw(); });
  const fd = $('#opt-fx-demo'); if (fd) fd.onclick = () => FX.demo();          // absent on Grandma and Grandpa's phone
  const oi = $('#opt-install'); if (oi) oi.onclick = promptInstall;            // only while the browser is offering an install
  root.querySelectorAll('[data-switch]').forEach((b) => b.onclick = () => {
    const opt = b.dataset.switch; settings[opt] = !settings[opt];
    if (opt === 'readerMode') { renderBook(); if (settings.readerMode) lockVault(); }
    if (opt === 'ourPins') syncMapButtons();         // the buttons already on the page change over (the Map screen is never drawn twice)
    redraw();
  });
  const fg = $('#opt-forget'); if (fg) fg.onclick = () => { if (confirm(forgetQuestion())) forgetDevice(); };
  const su = $('#opt-setup');
  if (su) su.onclick = async () => {                   // the grandparents' gate: the device PIN opens the role, PIN-less opening and Forget until Settings is left
    if (!(await askPin('Device PIN to open set-up'))) return;
    S.setupOpen = true; redraw();
  };
  $('#opt-update').onclick = () => checkForUpdate(true);
  const setPreview = (v) => { S.preview = v || null; if (v) localStorage.setItem('previewDate', v); else localStorage.removeItem('previewDate'); S.today = currentContext().date; rerender(); Quests.refreshTop(); redraw(); Quests.checkNewBadges(currentContext()); };
  const dates = S.family.days.map((d) => d.date), pi = dates.indexOf(S.preview || '');
  root.querySelectorAll('[data-pv]').forEach((b) => b.onclick = () => setPreview(b.dataset.pv));
  const pvp = $('#pv-prev'), pvn = $('#pv-next'), pvc = $('#opt-preview-clear');          // absent on Grandma and Grandpa's phone
  if (pvp) pvp.onclick = () => setPreview(pi < 0 ? dates[dates.length - 1] : pi === 0 ? '' : dates[pi - 1]);
  if (pvn) pvn.onclick = () => setPreview(pi < 0 ? dates[0] : pi >= dates.length - 1 ? '' : dates[pi + 1]);
  if (pvc) pvc.onclick = () => setPreview('');
  /* the strip of days slides sideways to the chosen day. It used to be brought into view as a whole (scrollIntoView), which
     also dragged the page down to this card near the bottom every time Settings was opened (22 Nov 2026, Andy). */
  const cur = $('#pv-strip .day.today'), strip = $('#pv-strip');
  if (cur && strip) strip.scrollLeft += cur.getBoundingClientRect().left - strip.getBoundingClientRect().left - (strip.clientWidth - cur.offsetWidth) / 2;
  Quests.wireSettings($('#screen-settings'));
  wireGuestsCard(root, redraw);
  const mm = $('#media-msg');
  const usage = Media.enabled ? Media.usage().catch(() => null) : Promise.resolve(null);   // read once for the line here and the readout below
  if (!Media.enabled) mm.textContent = 'This build has no picture key: pages and photos need a full rebuild of the app.';
  else usage.then((u) => { if (u && mm.isConnected !== false) mm.textContent = `${u.count} picture${u.count === 1 ? '' : 's'} on this device · ${u.bytes < 1048576 ? Math.round(u.bytes / 1024) + ' KB' : (u.bytes / 1048576).toFixed(1) + ' MB'}${u.pending ? ` · ${u.pending} waiting to upload` : ''}`; });
  const ob = $('#opt-book'); if (ob) ob.onclick = makeTripBook;
  const dl = $('#opt-media-dl'); if (dl) dl.onclick = () => { dl.disabled = true; Journal.downloadAll((done, total) => { mm.textContent = `Downloading ${done} of ${total}…`; }).then(() => { dl.disabled = false; renderSettings(); }); };
  const om = $('#orig-msg');
  if (om) { const o = Media.originalsSummary(), mb = (n) => (n / 1048576).toFixed(1) + ' MB'; om.textContent = `${o.waiting} full-size original${o.waiting === 1 ? '' : 's'} not yet in Photos (${mb(o.waitingBytes)})${o.saved ? ` · ${o.saved} already saved (${mb(o.savedBytes)}) can be cleared` : ''}`; if (o.waiting) Media.prepareOriginals(); }   // made ready now, so the button's tap can open the share sheet itself (iOS refuses it after a wait)
  const osv = $('#opt-orig-save'); if (osv) osv.onclick = () => { osv.disabled = true; Media.saveOriginals().then(() => renderSettings()).catch((e) => { osv.disabled = false; if (e && e.name !== 'AbortError') alert(e.message || 'Could not hand the photos over.'); }); };
  const ocl = $('#opt-orig-clear'); if (ocl) ocl.onclick = () => { if (confirm('Remove the full-size originals that are already in Photos from the app?')) Media.clearSavedOriginals().then(() => renderSettings()); };
  const sw = $('#opt-stories-wipe');
  if (sw) sw.onclick = () => {
    if (!confirm('Delete every postcard, reply and picture for the whole family, on every device? This cannot be undone.')) return;
    sw.disabled = true; Quests.wipeStories();
    Media.wipe().then(() => { try { localStorage.removeItem('storyDraft'); localStorage.removeItem('replyDraft'); } catch (e) { /* blocked */ } Journal.warm(); renderSettings(); });   // full-size originals still waiting for Photos are kept
  };
  const mc = $('#opt-media-clear'); if (mc) mc.onclick = () => { if (confirm("Remove downloaded pictures from this device? Cloud copies stay, and so do this device's own pictures that are still waiting to upload.")) Media.clearDownloaded().then(() => renderSettings()); };
  const dg = $('#diag');
  if (dg) {
    const sy = Sync.status ? Sync.status() : {}, md = Media.diag ? Media.diag() : {};
    let log = []; try { log = JSON.parse(localStorage.getItem('errlog') || '[]'); } catch (e) { /* none */ }
    const when = (t) => (t ? new Date(t).toTimeString().slice(0, 8) : 'never');
    usage.then((u) => {
      dg.textContent = [
        `${VERSION} · built ${BUILT} · ${navigator.onLine ? 'online' : 'offline'} · ${navigator.serviceWorker && navigator.serviceWorker.controller ? 'sw on' : 'no sw'} · ${Quests.role() || 'no role'}`,
        `picture key: ${Media.enabled ? 'yes' : 'NO'} · mode ${md.mode || '?'} · pictures here ${u ? u.count : '?'} · waiting to upload ${u ? u.pending : '?'}`,
        `sync: ${sy.enabled ? 'on' : 'OFF'} · last ${when(sy.last)} · ${sy.error ? 'error ' + sy.error : 'ok'}${sy.busy ? ' · busy' : ''}${sy.dirty ? ' · unsent' : ''}`,
        `last add: ${md.add || '-'} · last upload: ${md.up || '-'} · last download: ${md.down || '-'} · last open: ${md.open || '-'}`,
        `journal: ${Journal.diag ? Journal.diag() : '-'}`,
        `share: ${window.Postcard && Postcard.diag ? Postcard.diag() : '-'}`,
        `sound: ${(() => { const s = FX.sfxState(); return `${s.on ? 'on' : 'off'} · audio ${s.ctx} · ${s.played} notes played`; })()}`,
        `install: ${isInstalled() ? 'from the Home screen' : 'browser tab'} · offer ${Install.evt ? 'available' : 'none'} · storage ${S.persisted === true ? 'kept' : S.persisted === false ? 'may be cleared by the phone' : '?'}`,
        `engine: ${window.Compat && Compat.old ? 'old (layout fallbacks on)' : 'modern'} · flex gap ${window.Compat && Compat.noGap ? 'no' : 'yes'} · light mode ${isLite() ? 'on' : 'off'}${window.Compat && Compat.forced ? ' (set here)' : ' (auto)'} · map ${window.DossierMap ? 'yes' : 'no'} · globe ${window.Globe ? 'yes' : 'no'}`,
        log.length ? 'errors:\n' + log.join('\n') : 'errors: none',
      ].join('\n');
    });
  }
  const ec = $('#opt-errlog-clear'); if (ec) ec.onclick = () => { localStorage.removeItem('errlog'); renderSettings(); };
  if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then((e) => { $('#storage-msg').textContent = `${Math.round((e.usage || 0) / 1024)} KB used of ${Math.round((e.quota || 0) / 1048576)} MB available`; });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
}
let UPDATING = false;                                               // Update has been tapped: the banner says "Updating…" until the reload
async function checkForUpdate(manual) {
  const msg = $('#update-msg');
  if (UPDATING) { if (manual && msg) msg.textContent = 'Updating…'; return; }   // not redrawn mid-update: that put the button back to "Update"
  if (!navigator.onLine) { if (msg) msg.textContent = 'Offline: cannot check.'; return; }
  try {
    const r = await fetch('./version.json?t=' + Date.now(), { cache: 'no-store' });
    const v = await r.json();
    if (v.label !== VERSION) {
      $('#banner').innerHTML = `<span>New build ${esc(v.label)} (${esc(v.built)}) is available.</span><button id="banner-update">Update</button>`;
      $('#banner').classList.remove('hidden');
      /* Reload when the new build has taken over, not a moment after asking for it (15 Nov 2026): the download of a new build
         takes a while, and a reload 0.6 s later came back on the old one, PIN, banner and all. */
      $('#banner-update').onclick = async () => {
        const b = $('#banner-update'); b.disabled = true; b.textContent = 'Updating…'; UPDATING = true;
        let gone = false; const go = () => { if (gone) return; gone = true; location.reload(); };
        if (!('serviceWorker' in navigator)) return go();
        navigator.serviceWorker.addEventListener('controllerchange', go);
        /* 18 Nov 2026: the new build is told to take over at the moment its download ends, whenever that is. Its own
           skipWaiting() at the end of the install is not always enough: when the old worker happens to be busy just then,
           Chrome leaves the new one waiting until the old has sat idle for half a minute, and "Updating…" hung that long. */
        const poke = (w) => { if (!w) return; const f = () => { if (w.state === 'installed') w.postMessage('skipWaiting'); }; w.addEventListener('statechange', f); f(); };
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (!reg) return go();
          reg.addEventListener('updatefound', () => poke(reg.installing));
          try { await reg.update(); } catch (e) { /* offline again: the reload below shows what there is */ }
          poke(reg.installing); poke(reg.waiting);
          if (!reg.installing && !reg.waiting) return go();        // nothing newer on its way: a plain reload
        } catch (e) { return go(); }
        setTimeout(go, 90000);                                      // a very slow connection: after a minute and a half, reload whatever is there
      };
    } else if (manual && msg) msg.textContent = 'You have the latest build.';
  } catch (e) { if (msg) msg.textContent = 'Could not reach the host.'; }
}

/* ------------------------------------------------------------------ wiring */
document.querySelectorAll('#nav button').forEach((b) => b.onclick = () => show(b.dataset.screen));
Nav.start();
$('#btn-points').onclick = () => { if (S.family) show('quests'); };
$('#btn-settings').onclick = () => { if (S.family) show('settings'); };
applyTheme();
applyBigText();
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => { const nw = reg.installing; nw && nw.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) checkForUpdate(); }); });
  }).catch(() => {});
}
start().catch((e) => { ui.sub.textContent = 'Could not load the dossier data.'; unlockError(String(e.message || e)); });
