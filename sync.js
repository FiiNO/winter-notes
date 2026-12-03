/* Travel Dossier score sync client (31 Oct 2026; pictures 1 Nov). Talks to the Worker in ../sync/worker.js: the one
   place this app reaches beyond its own origin, and only when the family blob carries a sync address. It sends the
   facts this device authored (quest ticks, food notes, approvals: names, ids, dates; journal pages and picture index
   facts sealed by media.js) and pulls every device's facts for Quests.mergeRemote. After each sync it runs the
   `work` hook (media.js uploads pending pictures). No trip data, no vault data, no location ever goes out. Offline
   it simply waits.

   v62 (3 Dec 2026): a guest's phone (guests.js) is started with a PASS and never learns the room. It reads
   {url}/gr/{pass}, the room cut down by the relay to what a guest may see, and sends only its own short list of
   reactions, replies and names to {url}/gr/{pass}/{its id}; pictures come from {url}/gm/{pass}/{id}, reading only.
   A family phone's answer now also carries what the guests wrote ("guests") and the passes ("passes"); both go to
   `apply` beside the devices.

   v63 (3 Dec 2026): a guest's phone is sparing with the relay, which allows a pass only so many guest writes a day and
   pays for every read. It asks every ten minutes while open, not five; coming to the front asks at most once a minute;
   it sends only when its list differs from the one the relay last took (guests.js pending/sign/sent), where it used to
   send its list at every start; and it gathers twenty seconds of taps into one send, sent at once if the app is put
   away. A family phone is untouched by all of this. */
'use strict';
window.Sync = (() => {
  const C = { url: '', room: '', device: '', mine: null, apply: null, meta: null, work: null, onStatus: null, stamp: '',
    timer: null, pushTimer: null, dirty: false, busy: false, last: null, error: null, enabled: false, devices: 0, started: false,
    pass: '', guest: false, listed: false, holdUntil: 0, onEnded: null, pending: null, sign: null, sent: null, asked: 0 };

  async function sha256hex(s) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  async function start(cfg) {
    C.url = String(cfg.url || '').trim().replace(/\/+$/, '');
    C.device = cfg.device; C.mine = cfg.mine; C.apply = cfg.apply; C.meta = cfg.meta || (() => ({})); C.work = cfg.work || null;
    C.guest = !!cfg.pass && !cfg.token; C.onEnded = cfg.onEnded || null;
    C.pending = cfg.pending || null; C.sign = cfg.sign || null; C.sent = cfg.sent || null;
    if (!C.url || !(cfg.token || cfg.pass)) { C.enabled = false; note(); return; }
    if (C.guest) { C.pass = /^[0-9a-f]{64}$/.test(cfg.pass) ? cfg.pass : ''; C.room = ''; if (!C.pass || !C.device) { C.enabled = false; note(); return; } }
    else C.room = await sha256hex(cfg.token);
    C.enabled = true;
    if (!C.started) {
      C.started = true;
      C.timer = setInterval(() => { if (!document.hidden) sync(); }, C.guest ? 600000 : 90000);   // a follower's phone asks every ten minutes while it is open, and when it comes to the front
      document.addEventListener('visibilitychange', () => {
        if (!C.guest) { if (!document.hidden) sync(); return; }
        const unsent = C.dirty && !held();                                  // something to send, and allowed to send it
        if (document.hidden) { if (unsent) { clearTimeout(C.pushTimer); sync(); } return; }   // put away with something unsent: it goes now, not at the next opening
        if (unsent || Date.now() - C.asked > 60000) sync();                 // flicking between apps does not ask the relay each time
      });
      window.addEventListener('online', () => sync());
    }
    C.dirty = C.guest && C.pending ? !!C.pending() : true;   // first run: make sure our facts are up there. A guest's phone knows whether the relay already has its list, and sends only if not
    await sync();
  }
  /* a request that gives up after 25 s (15 Nov 2026): one that hung, on hotel Wi-Fi with no internet behind it, held the
     "busy" flag and every later sync was dropped until the app was restarted */
  function request(url, opts) {
    if (typeof AbortController === 'undefined') return fetch(url, opts);
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 25000);
    return fetch(url, Object.assign({ signal: ac.signal }, opts)).then(
      (r) => { clearTimeout(timer); return r; },
      (e) => { clearTimeout(timer); throw (e && e.name === 'AbortError' ? new Error('no answer (timed out)') : e); });
  }
  async function pull() {
    const r = await request(`${C.guest ? C.url + '/gr/' + C.pass : C.url + '/r/' + C.room}${C.stamp ? '?v=' + encodeURIComponent(C.stamp) : ''}`, { cache: 'no-store' });
    if (C.guest && r.status === 410) {              // the family ended this pass: nothing more comes through it
      C.enabled = false; clearInterval(C.timer); C.timer = null;
      if (C.onEnded) { try { C.onEnded(); } catch (e) { /* the app's own problem */ } }
      throw new Error('guest access has ended');
    }
    if (C.guest && r.status === 404) throw new Error('guest access is not open');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (j.same) return;                             // the Worker saw our stamp: nothing changed
    const devices = j.devices || {};
    C.devices = Object.keys(devices).length;
    if (C.guest) {
      C.listed = !!(j.guests && j.guests[C.device]);
      if (C.pending && C.pending((j.guests && j.guests[C.device]) || null)) C.dirty = true;   // the relay shows something other than what this phone last sent
    } else if (C.device && !devices[C.device]) C.dirty = true;   // the room does not list us (new room, or a lost index entry): push again
    C.apply(devices, j);                            // j: what the guests wrote and the passes (a family phone), or the guests and whether they may write (a guest's)
    C.stamp = j.v || '';                            // remembered only once the merge is done: a merge that failed is asked for again, not answered "same"
  }
  async function push() {
    C.dirty = false;                                // cleared before the facts are read: a change made while the request is on its way sets it again and goes with the next push (it used to be cleared afterwards, and that change sat unsent)
    try {
      if (C.guest) return await pushGuest();
      const body = JSON.stringify({ facts: C.mine(), ...C.meta() });
      const r = await request(`${C.url}/r/${C.room}/${C.device}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      C.stamp = '';                                 // our own write changes the stamp: the next pull fetches everything
    } catch (e) { C.dirty = true; throw e; }
  }
  /* A guest's phone sends its whole short list (guests.js mine). Nothing to say and not listed by the relay: nothing is
     sent, so a phone that only reads never takes one of the pass's places. Refused (paused, blocked, too many, a clock that
     runs ahead): it waits ten minutes before asking again; what was written stays on the phone, and reading goes on. */
  async function pushGuest() {
    const facts = C.mine();
    if (facts === null || Date.now() < C.holdUntil) { C.dirty = true; return; }
    const sig = C.sign ? C.sign(facts) : '';        // of the list as it is sent: a tap made while the request is on its way is not counted as sent
    if (!Object.keys(facts).length && !C.listed) { if (C.sent) C.sent(sig); return; }
    const r = await request(`${C.url}/gr/${C.pass}/${C.device}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ facts }) });
    if (!r.ok) { C.holdUntil = Date.now() + (r.status === 429 ? 1800000 : 600000); C.dirty = true; C.stamp = ''; return; }   // refused, whatever the reason (paused, blocked, or this phone's clock runs ahead): ten minutes, and reading goes on. Too many for now (429): half an hour
    if (C.sent) C.sent(sig);
    C.stamp = '';
  }
  const held = () => C.guest && (Date.now() < C.holdUntil || C.mine() === null);   // a guest who may not write just now: reading goes on
  async function sync() {
    if (!C.enabled || C.busy) return;
    if (!navigator.onLine) { C.error = 'offline'; note(); return; }
    C.busy = true; C.asked = Date.now(); note();
    try {
      if (C.dirty && !held()) await push();
      await pull();
      if (C.dirty && !held()) await push();         // something changed while we were pulling
      C.last = Date.now(); C.error = null;
    } catch (e) { C.error = (e && e.message) || String(e); }
    finally { C.busy = false; note(); }
    if (C.work) { try { await C.work(); } catch (e) { /* an upload problem never flips the facts status */ } }
  }
  function touch() {                                // a local fact changed: push soon (debounced)
    if (!C.enabled) return;
    C.dirty = true; clearTimeout(C.pushTimer); C.pushTimer = setTimeout(sync, C.guest ? 20000 : 2500); note();   // a guest's taps are gathered for twenty seconds: one send for a run of reactions
  }
  function poke() {                                 // something to upload, no fact changed yet: sync soon, no push of facts
    if (!C.enabled) return;
    clearTimeout(C.pushTimer); C.pushTimer = setTimeout(sync, 1500);
  }
  function endpoint() { return { url: C.url, room: C.room, enabled: C.enabled, guest: C.guest, media: C.guest ? C.url + '/gm/' + C.pass : C.url + '/m/' + C.room }; }
  function status() { return { enabled: C.enabled, last: C.last, error: C.error, dirty: C.dirty, devices: C.devices, busy: C.busy }; }
  function note() { if (C.onStatus) { try { C.onStatus(status()); } catch (e) { /* UI not ready */ } } }

  return { start, sync, touch, poke, endpoint, status, onStatus: (fn) => { C.onStatus = fn; } };
})();
