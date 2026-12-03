/* World Adventure: friends and family who follow along (v62, 3 Dec 2026).
   Andy: "Let build a guest login. This is for friends and family to follow along… under no circumstances can a guest
   user edit or modify anything other than the stated items above… They can react and comment and download images they
   can switch guest users and multiple guest users can be registered in one device."

   What a guest is. A guest's phone opens its own sealed file (follow.enc: the days, moves and stays, no tickets, Vault,
   addresses or phone numbers) and holds a PASS for the sync relay, never the family's room. With the pass the relay hands
   out the postcards, the pictures and the scores, and takes back two kinds of fact only, each under the guest phone's
   own id (the rules, and the checker for them, are in tools/relay_check.py):
       guser|<gdev>-<n>            a person on that phone: a name and a face, sealed
       cmt|<post>|<gdev>-<id>      a reaction or a reply by one of them, sealed: { on, p: "<gdev>-<n>", t, text }
   A guest phone sends its whole list each time, so taking a reaction back is simply leaving it out.

   This file is the one place both sides go through. On a family phone it keeps what the relay says the guests wrote,
   checks every line again (the relay already has: a family phone still trusts nothing from a guest but these two kinds
   of fact, text only, never a picture), and gives parents the three controls: take one guest reply off every screen,
   block a guest's phone, pause all guest replies. The first two are family facts ("gblock|…"), so every phone, the
   guests' included, hides the same things; the relay is told as well, so a blocked phone's writes are refused there.
   On a guest phone it keeps the people on that phone and what they wrote.

   Nothing a guest writes ever becomes a family fact, and no guest id can be a quest player: guests never score. */
'use strict';
window.Guests = (() => {
  const DEV = 'g[a-z0-9]{12,24}';
  const GDEV = new RegExp('^' + DEV + '$'), UID = new RegExp('^(' + DEV + ')-([a-z0-9]{1,8})$');
  const CMT = new RegExp('^cmt\\|([^|]{1,80})\\|(' + DEV + ')-([a-z0-9]{1,24})$'), USER = new RegExp('^guser\\|(' + DEV + ')-([a-z0-9]{1,8})$');
  const MAX_TEXT = 280, MAX_NAME = 24, MAX_FACTS = 300, MAX_DOC = 65536, MAX_VALUE = 2048, MAX_DEVICES = 100, MAX_USERS = 8;
  const MAX_KNOWN = 24;                    // people one phone is known by on a family phone, past and present (the phone itself allows MAX_USERS at a time)
  const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff]/g;   // marks that turn the reading direction round: a name must not scramble the line it stands in, or its "guest" tag
  const OWN_KEY = 'follow:v1', SNAP_KEY = 'guests:snap', ACK_KEY = 'follow:sent';
  const SETTLE = 180000;                   // the relay's network may take a minute to show everywhere what one place took: no second thoughts before three
  const G = { ack: null, on: false, snap: {}, passes: {}, fresh: false, write: true, own: null, users: {}, cmts: [], cache: {}, listeners: [], saving: null, loaded: false, told: {} };

  const rnd = (n) => { const a = crypto.getRandomValues(new Uint8Array(n)), abc = 'abcdefghijklmnopqrstuvwxyz0123456789'; let s = ''; for (let i = 0; i < n; i++) s += abc[a[i] % 36]; return s; };
  const changed = (why) => { if (window.Quests && Quests.forgetFaces) Quests.forgetFaces(); for (const fn of G.listeners) { try { fn(why); } catch (e) { /* a listener's own problem */ } } };
  const onChange = (fn) => { G.listeners.push(fn); };
  const isId = (p) => UID.test(String(p || ''));
  const devOf = (p) => { const m = UID.exec(String(p || '')); return m ? m[1] : ''; };

  /* ---------------------------------------------------------------- what the relay says the guests wrote */
  function clean(guests, own) {            // only the two kinds of fact, each under its own phone's id, within the relay's own limits. own: this phone's kept copy, not the relay's answer
    const out = {}; let n = 0;
    for (const gdev of Object.keys(guests || {})) {
      const doc = guests[gdev], facts = doc && doc.facts;
      if (!GDEV.test(gdev) || !facts || typeof facts !== 'object' || ++n > MAX_DEVICES) continue;
      const keys = Object.keys(facts), keep = {}; let size = 0;
      if (keys.length > MAX_FACTS) continue;
      for (const k of keys) {
        const f = facts[k], mc = CMT.exec(k), mu = mc ? null : USER.exec(k);
        if ((!mc && !mu) || (mc ? mc[2] : mu[1]) !== gdev) continue;
        if (!f || typeof f !== 'object' || typeof f.t !== 'number' || !isFinite(f.t) || f.v == null || (f.d != null && f.d !== gdev)) continue;
        let len = 0; try { len = JSON.stringify(f.v).length; } catch (e) { continue; }
        if (len > MAX_VALUE) continue;
        size += len + k.length; if (size > MAX_DOC) break;
        keep[k] = { v: f.v, t: f.t };
      }
      out[gdev] = { facts: keep, at: +doc.at || 0, pass: typeof doc.pass === 'string' && /^[0-9a-f]{64}$/.test(doc.pass) ? doc.pass : '' };
      if (own && doc.held) out[gdev].held = 1;
    }
    return out;
  }
  function apply(guests, extra) {          // after every pull (quests.js startSync). No "guests" in the answer: a relay that does not know guests yet
    extra = extra || {};
    let touched = false;
    if (guests && typeof guests === 'object') {
      const next = clean(guests);
      if (!G.on) {                                                         // v63: the relay leaves a blocked phone out of its answers (and keeps what it wrote, for the day it is let back in). A family phone keeps its last copy, so the Guests card can still say whose phone is blocked
        const b = blocks();
        for (const d of Object.keys(G.snap)) if (!next[d] && b.devs[d]) next[d] = { facts: G.snap[d].facts, at: G.snap[d].at, pass: G.snap[d].pass, held: 1 };
      }
      const a = JSON.stringify(next);
      if (a !== G.snapJson) { G.snap = next; G.snapJson = a; touched = true; saveSnap(); }
    }
    if (extra.passes && typeof extra.passes === 'object') {
      const p = {}; for (const k of Object.keys(extra.passes)) if (/^[0-9a-f]{64}$/.test(k)) p[k] = { write: !(extra.passes[k] && extra.passes[k].write === false) };
      if (JSON.stringify(p) !== JSON.stringify(G.passes)) { G.passes = p; touched = true; }
      G.fresh = true;                                                      // from the relay, just now: the kept list may name a pass that has since been ended
    }
    if (G.on && typeof extra.write === 'boolean' && extra.write !== G.write) { G.write = extra.write; touched = true; }
    if (touched) changed('remote');
    retryBlocks();
  }
  function saveSnap() {                    // kept for an offline start; in the key store, where a few hundred replies cost localStorage nothing
    if (typeof kvSet !== 'function') return;
    clearTimeout(G.saving);
    G.saving = setTimeout(() => { kvSet(SNAP_KEY, { snap: G.snap, passes: G.passes, write: G.write }).catch(() => { /* shown again after the next sync */ }); }, 800);
  }
  async function init(asGuest) {           // app.js enterApp, before the first sync
    G.on = !!asGuest;
    if (G.on) loadOwn();
    try {
      const s = typeof kvGet === 'function' ? await kvGet(SNAP_KEY) : null;
      if (s && s.snap && !G.snapJson) { G.snap = clean(s.snap, true); G.snapJson = JSON.stringify(G.snap); G.passes = s.passes || {}; if (G.on && s.write === false) G.write = false; }
    } catch (e) { /* nothing kept yet */ }
    G.loaded = true;
    changed('load');
  }

  /* ---------------------------------------------------------------- reading: names, faces, reactions and replies */
  const cleanName = (s) => String(s == null ? '' : s).replace(BIDI, '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  function cleanFace(a) { const list = window.Quests && Quests.avatarList ? Quests.avatarList() : []; return list.indexOf(a) >= 0 ? a : '🙂'; }
  function sources() {                     // [phone id, its facts]: on a guest phone its own list comes from the phone itself, the newest there is
    const out = [], me = G.own ? G.own.gdev : '';
    if (G.on && G.own) out.push([me, G.own.facts]);
    for (const gdev of Object.keys(G.snap)) if (gdev !== me) out.push([gdev, G.snap[gdev].facts]);
    return out;
  }
  function blocks() {                      // the family's "gblock|" facts: whole phones, and single replies
    const devs = {}, ids = {};
    if (!window.Quests) return { devs, ids };
    const fs = Quests.factsByPrefix('gblock|');
    for (const k of Object.keys(fs)) { const id = k.slice(7), v = fs[k].v; if (!v || !v.on) continue; if (GDEV.test(id)) devs[id] = true; else ids[id] = true; }
    return { devs, ids };
  }
  const sig = (v) => { try { return JSON.stringify(v); } catch (e) { return ''; } };
  async function warm() {                  // journal.js warm(): open what is new, keep what is not
    const users = {}, cmts = [], seen = {};
    await Promise.all(sources().map(([gdev, facts]) => Promise.all(Object.keys(facts).map(async (k) => {
      const f = facts[k], c = G.cache[k], s = sig(f.v);
      let v = c && c.t === f.t && c.s === s ? c.v : undefined;            // the same sealed value as last time, not merely the same time: the sender picks the time
      if (v === undefined) { v = window.Media && Media.enabled ? await Media.open(f.v, k) : null; G.cache[k] = { t: f.t, s, v }; }
      seen[k] = 1;
      if (!v || typeof v !== 'object') return;
      const mu = USER.exec(k);
      if (mu) { users[mu[1] + '-' + mu[2]] = { name: cleanName(v.name) || 'Guest', avatar: cleanFace(v.avatar), off: !!v.off, gdev }; return; }
      const mc = CMT.exec(k); if (!mc || !v.on) return;
      const text = String(v.text == null ? '' : v.text).replace(BIDI, '').trim().slice(0, MAX_TEXT), p = String(v.p || '');
      if (!text || devOf(p) !== gdev) return;                             // words or an emoji, by someone on that very phone; never a picture
      cmts.push({ id: mc[2] + '-' + mc[3], postId: mc[1], p, t: Math.min(+v.t || f.t, f.t), text, media: null, _t: f.t, _d: gdev, guest: true });
    }))));
    for (const k of Object.keys(G.cache)) if (!seen[k]) delete G.cache[k];
    const per = {};                                                       // a phone is known by MAX_KNOWN names at most, and only someone it has named can have written
    for (const u of Object.keys(users).sort()) { const d = users[u].gdev; per[d] = (per[d] || 0) + 1; if (per[d] > MAX_KNOWN) delete users[u]; }
    G.users = users; G.cmts = cmts.filter((c) => !!users[c.p]);
    if (window.Quests && Quests.forgetFaces) Quests.forgetFaces();
    return comments();
  }
  function comments() {                    // what every screen shows: nothing a parent took down, nothing from a blocked phone
    const b = blocks();
    return G.cmts.filter((c) => !b.devs[c._d] && !b.ids[c.id]);
  }
  const user = (p) => G.users[p] || null;
  const nameOf = (p) => (G.users[p] ? G.users[p].name : 'Guest');
  const faceOf = (p) => (G.users[p] ? G.users[p].avatar : '🙂');
  const tag = () => '<span class="gtag">guest</span>';

  /* ---------------------------------------------------------------- a family phone: the parents' three controls */
  const relayOn = () => { const ep = window.Sync ? Sync.endpoint() : {}; return !!(ep.enabled && ep.room && !ep.guest); };
  async function relay(path, body) {
    const ep = Sync.endpoint();
    if (!relayOn()) throw new Error('This phone has no sync.');
    const r = await fetch(`${ep.url}/g/${ep.room}/${path}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error('The relay said ' + r.status + '.');
  }
  const knownPasses = () => Object.keys(G.passes);                        // for showing: as last heard, kept through a restart
  const livePasses = () => (G.fresh ? Object.keys(G.passes) : []);        // for telling the relay something: only as the relay listed them in this session (a kept list may name an ended pass, and writing to it could open it again)
  function hideComment(c) {                // one reply or reaction, off every screen (a parent's 🗑️)
    if (!c || !c.guest || !Quests.isParentDevice()) return;
    Quests.setFact('gblock|' + c.id, { on: 1 });
  }
  function tell(gdev, on) {                // the relay refuses that phone's writes, or takes them again
    const known = G.snap[gdev] && G.snap[gdev].pass, ended = known && G.fresh && !G.passes[known];   // the pass that phone came in on is no longer among the relay's: guest access was ended, and perhaps opened anew
    const list = known && !ended ? [known] : livePasses();
    if (!list.length) return !on && G.fresh ? Promise.resolve([]) : Promise.reject(new Error('The relay has not been reached yet.'));   // letting back in with no pass left: nothing at the relay to lift
    return Promise.all(list.map((p) => relay(`${p}/block/${gdev}`, { on: !!on })));
  }
  function blockDevice(gdev, on) {         // everything from one guest phone, and nothing more from it; `on` false lets it back
    if (!GDEV.test(gdev) || !Quests.isParentDevice()) return Promise.resolve();
    const after = () => { if (window.Sync) Sync.sync(); };
    if (on) {                              // hidden on every phone at once, online or not; the relay is told now, or after a later sync (retryBlocks)
      Quests.setFact('gblock|' + gdev, { on: 1 });
      G.told[gdev] = 1;
      return tell(gdev, true).then(after, () => { delete G.told[gdev]; after(); });
    }
    /* Let back in: the relay first. The family's mark comes off only when the relay has agreed; taken off before, the
       phone would look let in on every screen while the relay went on refusing what it sends. A failure reaches the caller. */
    return tell(gdev, false).then(() => { Quests.setFact('gblock|' + gdev, { on: 0 }); delete G.told[gdev]; after(); });
  }
  function retryBlocks() {                 // a blocked phone the relay still lists: the relay has not heard (the parent was offline). Parent phones tell it again.
    if (G.on || !window.Quests || !Quests.isParentDevice || !Quests.isParentDevice() || !relayOn()) return;
    const b = blocks();
    for (const gdev of Object.keys(G.snap)) {
      if (!b.devs[gdev] || !G.snap[gdev].pass || G.told[gdev] || G.snap[gdev].held) continue;   // held: the relay no longer lists it, so it has heard
      G.told[gdev] = 1;                                                   // once per session is plenty
      relay(`${G.snap[gdev].pass}/block/${gdev}`, { on: true }).catch(() => { delete G.told[gdev]; });
    }
  }
  const paused = () => { const l = knownPasses(); return l.length > 0 && l.every((p) => G.passes[p].write === false); };
  function pause(on) {                     // every guest reads on; none can react or reply until it is lifted
    if (!Quests.isParentDevice()) return Promise.reject(new Error('Only on Mum or Dad\'s phone.'));
    if (!G.fresh) return Promise.reject(new Error('The relay has not been reached yet.'));
    const l = livePasses();
    if (!l.length) return Promise.reject(new Error('No guest pass is registered with the relay yet.'));
    return Promise.all(l.map((p) => relay(p, { on: true, write: !on }))).then(() => { for (const p of l) G.passes[p].write = !on; changed('pause'); if (window.Sync) Sync.sync(); });
  }
  function summary() {                     // for the parents' card in Settings
    const b = blocks(), phones = Object.keys(G.snap).filter((d) => !b.devs[d] && Object.keys(G.snap[d].facts).length > 0);   // a phone that took everything back is not counted
    const people = Object.keys(G.users).filter((u) => !G.users[u].off && !b.devs[G.users[u].gdev]).map((u) => G.users[u].name);
    const blocked = Object.keys(b.devs).map((d) => ({ gdev: d, names: Object.keys(G.users).filter((u) => G.users[u].gdev === d).map((u) => G.users[u].name) }));
    return { phones: phones.length, people, blocked, passes: knownPasses().length, paused: paused(), replies: comments().length };
  }

  /* ---------------------------------------------------------------- a guest phone: its people, and what they wrote */
  function loadOwn() {
    let o = null; try { o = JSON.parse(localStorage.getItem(OWN_KEY) || 'null'); } catch (e) { o = null; }
    if (!o || !GDEV.test(o.gdev || '')) o = { gdev: 'g' + rnd(16), n: 0, active: '', facts: {} };
    o.facts = o.facts && typeof o.facts === 'object' ? o.facts : {};
    G.own = o; saveOwn();
    let a = null; try { a = JSON.parse(localStorage.getItem(ACK_KEY) || 'null'); } catch (e) { a = null; }
    G.ack = a && typeof a.s === 'string' ? a : null;
  }
  function saveOwn() { try { localStorage.setItem(OWN_KEY, JSON.stringify(G.own)); } catch (e) { if (window.logErr) logErr('guest list not saved: ' + ((e && e.message) || e)); } }
  const gdev = () => (G.own ? G.own.gdev : '');
  const hasUsers = () => !!G.own && Object.keys(G.own.facts).some((k) => k.indexOf('guser|') === 0);   // known before anything is opened: has a name ever been given on this phone?
  function usersHere() {                   // the people on this phone, in the order they were added
    if (!G.own) return [];
    return Object.keys(G.users).filter((u) => G.users[u].gdev === G.own.gdev && !G.users[u].off).sort((a, b) => parseInt(a.split('-')[1], 36) - parseInt(b.split('-')[1], 36));
  }
  function activeId() { const l = usersHere(); return l.indexOf(G.own && G.own.active) >= 0 ? G.own.active : (l[0] || ''); }
  function setActive(u) { if (!G.own || usersHere().indexOf(u) < 0) return; G.own.active = u; saveOwn(); changed('local'); }
  function blockedHere() { return !!(G.own && blocks().devs[G.own.gdev]); }
  const canWrite = () => G.on && !!G.own && G.write !== false && !blockedHere();
  const whyNot = () => (blockedHere() ? 'Reactions and replies from this phone have been turned off by the family.' : G.write === false ? 'The family has paused guest reactions and replies for now.' : '');
  function room(key, sealed) {             // does the phone's list still fit what the relay takes? (a replaced key frees its old space)
    const f = Object.assign({}, G.own.facts); f[key] = { v: sealed, t: Date.now(), d: G.own.gdev };
    return Object.keys(f).length <= MAX_FACTS - 4 && JSON.stringify({ facts: f }).length <= MAX_DOC - 2048;
  }
  async function putOwn(key, obj) {
    if (!G.own) throw new Error('This phone is not set up as a guest.');
    const sealed = await Media.seal(obj, key), t = Date.now();
    if (JSON.stringify(sealed).length > MAX_VALUE) throw new Error('That is too long to send.');
    if (!room(key, sealed)) throw new Error('This phone has sent as many reactions and replies as it can. Take one of yours back to make room.');
    G.own.facts[key] = { v: sealed, t, d: G.own.gdev };
    G.cache[key] = { t, s: sig(sealed), v: obj };
    saveOwn(); if (window.Sync) Sync.touch();
  }
  async function saveUser(u, name, avatar, off) {   // u: an id to change, or null for a new person
    name = cleanName(name);
    if (!name) throw new Error('A name, please.');
    if (!u) {
      if (usersHere().length >= MAX_USERS) throw new Error(`Up to ${MAX_USERS} people on one phone.`);
      G.own.n = (G.own.n || 0) + 1; u = G.own.gdev + '-' + G.own.n.toString(36);
    } else if (devOf(u) !== G.own.gdev) throw new Error('Not someone on this phone.');
    const v = { name, avatar: cleanFace(avatar) }; if (off) v.off = 1;
    await putOwn('guser|' + u, v);
    G.users[u] = { name: v.name, avatar: v.avatar, off: !!off, gdev: G.own.gdev };
    if (!off) G.own.active = u; else if (G.own.active === u) G.own.active = '';
    saveOwn(); changed('local');
    return u;
  }
  const removeUser = (u) => { const cur = G.users[u]; return cur ? saveUser(u, cur.name, cur.avatar, true) : Promise.resolve(); };   // the name stays on what they wrote; the person leaves the row
  async function addComment(postId, u, text) {
    const why = whyNot(); if (why) throw new Error(why);
    if (!canWrite()) throw new Error('Guests cannot write here.');
    if (usersHere().indexOf(u) < 0) throw new Error('Pick who is writing first.');
    if (!/^[^|]{1,80}$/.test(String(postId || ''))) throw new Error('That postcard cannot take a reply.');
    text = String(text || '').trim().slice(0, MAX_TEXT);
    if (!text) throw new Error('Nothing to send.');
    const t = Date.now(), cid = t.toString(36) + rnd(6), id = G.own.gdev + '-' + cid, v = { on: true, p: u, t, text };
    await putOwn(`cmt|${postId}|${id}`, v);
    G.cmts.push({ id, postId, p: u, t, text, media: null, _t: t, _d: G.own.gdev, guest: true });
    return id;
  }
  function removeComment(postId, id) {     // taking a reaction or a reply back: it leaves the list this phone sends
    if (!G.own) return;
    const key = `cmt|${postId}|${id}`; if (!G.own.facts[key]) return;
    delete G.own.facts[key]; delete G.cache[key];
    G.cmts = G.cmts.filter((c) => c.id !== id);
    saveOwn(); if (window.Sync) Sync.touch();
  }
  function mine() {                        // sync.js: the list to send. null: nothing may be sent just now (paused, or this phone is blocked)
    if (!G.own || !canWrite()) return null;
    return G.own.facts;
  }
  /* v63: has the relay got this phone's list? The relay allows a pass only so many guest writes a day, and until now a
     guest's phone sent its whole list every time the app was opened. Now it remembers a short mark of the list the relay
     last took (which facts, and the time on each) and sends again only when its list no longer matches that mark. The
     relay's own answer is checked as well: if, three minutes or more after a send, the relay shows something else for
     this phone, the list is sent once more, and only once for the same answer, so a relay that keeps showing something
     else (this phone is blocked there, say) is not sent the same list over and over. */
  function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36); }
  function sign(facts) { const ks = Object.keys(facts || {}).sort(); return ks.length + ':' + fnv(ks.map((k) => k + '@' + (facts[k] ? facts[k].t : '')).join('\n')); }
  function saveAck() { try { localStorage.setItem(ACK_KEY, JSON.stringify(G.ack)); } catch (e) { /* then the list is sent once more at the next opening */ } }
  function sent(s) { G.ack = { s: String(s), at: Date.now(), fix: G.ack && G.ack.fix ? G.ack.fix : '' }; saveAck(); }   // sync.js, when the relay has taken the list (or there was nothing to tell it)
  function pending(listed) {               // sync.js. listed: what the relay shows for this phone (null: nothing); left out when the relay has not been asked yet
    if (!G.own) return false;
    const cur = sign(G.own.facts);
    if (!G.ack) return Object.keys(G.own.facts).length > 0;                // never sent: only something to send if there is something
    if (G.ack.s !== cur) return true;
    if (listed === undefined) return false;
    const there = sign(listed && listed.facts);
    if (there === cur) { if (G.ack.fix) { G.ack.fix = ''; saveAck(); } return false; }
    if (Date.now() - (+G.ack.at || 0) < SETTLE || G.ack.fix === there) return false;
    G.ack.fix = there; saveAck();
    return true;
  }
  function forget() { try { localStorage.removeItem(OWN_KEY); localStorage.removeItem(ACK_KEY); } catch (e) { /* blocked */ } G.ack = null; G.own = null; G.snap = {}; G.snapJson = ''; G.users = {}; G.cmts = []; G.cache = {}; return typeof kvDel === 'function' ? kvDel(SNAP_KEY).catch(() => {}) : Promise.resolve(); }

  /* ---------------------------------------------------------------- a guest phone: who is here (the row across the top, the card in Settings) */
  function chipsHtml() {                   // like the player row on the family's Quests: tap a face to be that person
    const cur = activeId(), l = usersHere();
    return `<div class="players gchips">` + l.map((u) => `<button class="player${u === cur ? ' active' : ''}" data-guser="${esc(u)}"><span class="face av">${esc(faceOf(u))}</span><span class="nm">${esc(nameOf(u))}</span></button>`).join('') +
      (l.length < MAX_USERS ? `<button class="player add" data-guser-add="1"><span class="face av">➕</span><span class="nm">${l.length ? 'Add someone' : 'Add your name'}</span></button>` : '') + `</div>`;
  }
  function wireChips(root, redraw) {
    root.querySelectorAll('[data-guser]').forEach((b) => b.onclick = () => { setActive(b.dataset.guser); if (redraw) redraw(); });
    root.querySelectorAll('[data-guser-add]').forEach((b) => b.onclick = () => openUser(null, redraw));
    root.querySelectorAll('[data-guser-edit]').forEach((b) => b.onclick = () => openUser(b.dataset.guserEdit, redraw));
  }
  function openUser(u, done) {             // a name and a face: a new person on this phone, or one of them changed
    const cur = u ? G.users[u] : null, first = !u && !usersHere().length;
    let face = cur ? cur.avatar : '🙂';
    openModal(`<h2 class="h2">${cur ? 'Change ' + esc(cur.name) : first ? '👋 Who is following along?' : '➕ Someone else on this phone'}</h2>
      <p class="small muted">${cur ? 'The family sees this name and face next to your reactions and replies.' : 'Your name and a face. The family sees them next to your reactions and replies, with a small "guest" tag.'}</p>
      <form id="gu-form" autocomplete="off"><label class="label" for="gu-name">Name</label>
      <input id="gu-name" class="input" maxlength="${MAX_NAME}" autocapitalize="words" autocorrect="off" spellcheck="false" placeholder="Nana Jo, Uncle Sam…" value="${esc(cur ? cur.name : '')}" required>
      <div class="row avtop"><span class="avnow" id="gu-face">${esc(face)}</span><span class="muted small">Pick a face below</span></div>
      <p class="error hidden" id="gu-err"></p>
      <div class="row"><button class="btn primary" type="submit">${cur ? 'Save' : 'Add'}</button>${cur ? `<button class="btn danger" type="button" id="gu-remove">Remove from this phone</button>` : ''}</div></form>
      ${Quests.avatarPickHtml(face)}`);
    const inner = $('#modal-inner'), err = inner.querySelector('#gu-err'), say = (e) => { err.textContent = (e && e.message) || String(e); err.classList.remove('hidden'); };
    const finish = () => { closeModal(); if (done) done(); };
    inner.querySelectorAll('[data-pick]').forEach((b) => b.onclick = () => { face = b.dataset.pick; inner.querySelector('#gu-face').textContent = face; inner.querySelectorAll('.avpick').forEach((x) => x.classList.toggle('active', x === b)); });
    inner.querySelector('#gu-form').onsubmit = (e) => { e.preventDefault(); saveUser(u, inner.querySelector('#gu-name').value, face).then(finish, say); };
    const rm = inner.querySelector('#gu-remove');
    if (rm) rm.onclick = () => { if (confirm(`Remove ${cur.name} from this phone? What ${cur.name} already wrote stays under the postcards.`)) removeUser(u).then(finish, say); };
    if (!cur) setTimeout(() => { const n = inner.querySelector('#gu-name'); if (n) n.focus(); }, 60);
  }
  function settingsCard() {                // the guest phone's Settings, where the family's has "Whose device is this?"
    const l = usersHere(), cur = activeId(), why = whyNot();
    return `<div class="card"><div class="h3">Guests on this phone</div><p class="small muted">Tap a name to change it. The one marked is who reacts and replies now; it can also be picked at the top of Postcards.</p>` +
      l.map((u) => `<button class="avrow" data-guser-edit="${esc(u)}" aria-label="Change ${esc(nameOf(u))}"><span class="face av big-av">${esc(faceOf(u))}</span><b>${esc(nameOf(u))}</b>${u === cur ? '<span class="chip">now</span>' : ''}<span class="muted small avgo">Change ›</span></button>`).join('') +
      (l.length ? `<div class="row gpick">${l.length > 1 ? l.map((u) => `<button class="pill${u === cur ? ' active' : ''}" data-guser="${esc(u)}">${esc(faceOf(u))} ${esc(nameOf(u))}</button>`).join('') : ''}</div>` : '') +
      `<div class="row">${l.length < MAX_USERS ? `<button class="btn" data-guser-add="1">➕ Add ${l.length ? 'someone' : 'your name'}</button>` : ''}</div>${why ? `<p class="small red">${esc(why)}</p>` : ''}</div>`;
  }

  return { init, apply, warm, comments, onChange, isId, devOf, user, nameOf, faceOf, tag, hideComment, blockDevice, pause, paused, summary,
    get on() { return G.on; }, gdev, hasUsers, usersHere, activeId, setActive, canWrite, whyNot, addComment, removeComment, mine, pending, sign, sent, forget, saveUser, removeUser,
    chipsHtml, wireChips, openUser, settingsCard, MAX_TEXT, MAX_USERS };
})();
