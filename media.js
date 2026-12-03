/* World Adventure media (1 Nov 2026): photos and drawings for the journal, shared between the family's devices.
   Every picture is shrunk on the device (photo: 1280 px JPEG plus a 320 px thumbnail; drawing: PNG up to 1024 px)
   and sealed with AES-GCM under the media key that build.py derives from the family passphrase and ships inside
   the family blob (trip.sync.media). Only ciphertext goes to the Worker (sync/worker.js: PUT and GET
   /m/{room}/{id}, bytes and nothing else) and only ciphertext sits in IndexedDB here; plaintext exists in memory
   alone, as the object URL behind the <img> that shows it. Re-encoding strips EXIF (GPS included). Loaded after
   sync.js and before quests.js; it touches app.js helpers (idb, $) and Sync/Quests at call time only. */
'use strict';
window.Media = (() => {
  const LIMITS = { full: 1280, thumb: 320, draw: 1024, qFull: 0.8, qThumb: 0.72, maxBytes: 1.5 * 1024 * 1024, lru: 80, shareBatch: 12 };
  const M = { key: null, enabled: false, urls: new Map(), order: [], inflight: new Map(), flushing: false, backoffUntil: 0,
    pending: 0, queue: Promise.resolve(), active: 0, waiters: [], onChange: null, last: { up: '', down: '', open: '', add: '' },
    split: (() => { try { return localStorage.getItem('mediaSplit') === '1'; } catch (e) { return false; } })(), preparing: null };
  const enc = (s) => new TextEncoder().encode(String(s));

  /* base64 in chunks: a photo-sized buffer would overflow a spread into String.fromCharCode */
  function b64(buf) { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(s); }
  function unb64(s) { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }

  /* ---------------------------------------------------------------- the key and the two seals */
  async function init(b64key) {
    M.key = null; M.enabled = false;
    if (!b64key) return false;
    try { M.key = await crypto.subtle.importKey('raw', unb64(b64key), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']); M.enabled = true; }
    catch (e) { M.enabled = false; }
    return M.enabled;
  }
  const need = () => { if (!M.enabled) throw new Error('Photos and pages need a full rebuild of the app: this build has no media key.'); };
  async function sealBytes(bytes, aad) {             // object bytes: IV(12) || AES-GCM(ct || tag), AAD = the object id
    need();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc(aad) }, M.key, bytes));
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
    return out.buffer;
  }
  function openBytes(buf, aad) {
    need();
    const u = new Uint8Array(buf);
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12), additionalData: enc(aad) }, M.key, u.subarray(12));
  }
  async function seal(obj, aad) {                    // a fact value: {iv, ct} base64, AAD = the fact key (a value cannot be moved under another key)
    need();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc(aad) }, M.key, enc(JSON.stringify(obj)));
    return { iv: b64(iv), ct: b64(ct) };
  }
  async function open(v, aad) {                      // null on anything wrong: never throws into a render
    if (!M.enabled || !v || typeof v !== 'object' || !v.iv || !v.ct) return null;
    try { const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv), additionalData: enc(aad) }, M.key, unb64(v.ct)); return JSON.parse(new TextDecoder().decode(pt)); }
    catch (e) { return null; }
  }

  /* ---------------------------------------------------------------- IndexedDB store "media" (app.js idb(), database version 2)
     A picture is two records since 15 Nov 2026: its facts under its id ({id, k: 'photo'|'thumb'|'drawing'|'orig', n,
     up: 0|1|2, bad, at, p, d, tag, w, h, and for an original x, name, type}) and its bytes under '~' + id ({id,
     k: 'blob', up: 2, ct}). '~' sorts after every id (ids are base 36), so one bounded getAll() lists every picture's
     facts without touching a byte. Before this the lists that run on every sync and at start-up loaded every
     ciphertext on the device into memory: a phone holding a hundred full-size originals could not have opened the
     app. Records written earlier keep their bytes inline until migrate() moves them, and every reader takes either
     form. up: 2 on a bytes record keeps the previous build's "pending" and "clear downloaded" filters off it, should
     an old page ever meet the new layout. Writes resolve when the transaction commits, not when a request succeeds. */
  const BLOB = '~';
  const factsRange = () => IDBKeyRange.upperBound(BLOB, true);
  const lean = (rec) => { if (!rec || rec.ct === undefined) return rec || null; const o = Object.assign({}, rec); delete o.ct; return o; };
  function tx(mode, fn) {
    return idbRun('media', mode, (t) => new Promise((res, rej) => {     // app.js: one transaction, reopened once if the system dropped the connection
      let out;
      t.oncomplete = () => res(out);
      t.onabort = t.onerror = () => rej(t.error || new Error('The pictures could not be saved on this device. Is its storage full?'));
      fn(t.objectStore('media'), (v) => { out = v; });
    }));
  }
  const req = (r, fn) => { r.onsuccess = () => fn(r.result); };
  const dbFacts = () => tx('readonly', (s, done) => req(s.getAll(factsRange()), (all) => done(all.map(lean))));     // every picture's facts, no bytes
  const dbFact = (id) => tx('readonly', (s, done) => req(s.get(id), (rec) => done(lean(rec))));
  const dbHas = (id) => tx('readonly', (s, done) => req(s.count(id), (n) => done(n > 0)));
  const dbGet = (id) => tx('readonly', (s, done) => req(s.get(id), (rec) => {                                       // facts and bytes together; null when either is missing
    if (!rec || rec.ct) { done(rec || null); return; }
    req(s.get(BLOB + id), (b) => done(b && b.ct ? Object.assign({}, rec, { ct: b.ct }) : null));
  }));
  const dbPut = (rec) => tx('readwrite', (s) => { s.put({ id: BLOB + rec.id, k: 'blob', up: 2, ct: rec.ct }); s.put(lean(rec)); });   // both or neither
  const dbPatch = (id, change) => tx('readwrite', (s, done) => req(s.get(id), (rec) => {                            // change: fields to merge, or a function of the record returning them (null leaves it alone); the bytes are not rewritten
    if (!rec) { done(null); return; }
    const c = typeof change === 'function' ? change(rec) : change;
    if (c) s.put(Object.assign(rec, c));
    done(lean(rec));
  }));
  const dbDelMany = (ids) => tx('readwrite', (s) => { for (const id of ids) { s.delete(id); s.delete(BLOB + id); } });
  const dbDel = (id) => dbDelMany([id]);
  const dbClear = () => tx('readwrite', (s) => { s.clear(); });
  async function migrate() {                         // once per device: inline bytes move beside their record, a few megabytes per transaction
    if (M.split) return 0;
    let from = null, moved = 0;
    for (;;) {
      const next = await tx('readwrite', (s, done) => {
        let bytes = 0;
        const c = s.openCursor(from === null ? factsRange() : IDBKeyRange.bound(from, BLOB, true, true));
        c.onsuccess = () => {
          const cur = c.result;
          if (!cur) { done(null); return; }
          const rec = cur.value;
          if (rec.ct) { s.put({ id: BLOB + rec.id, k: 'blob', up: 2, ct: rec.ct }); bytes += rec.ct.byteLength || 0; cur.update(lean(rec)); moved++; }
          if (bytes > 8 * 1024 * 1024) { done(cur.key); return; }       // commit this batch; the loop carries on after this key
          cur.continue();
        };
      });
      if (next === null || next === undefined) break;
      from = next;
    }
    M.split = true;
    try { localStorage.setItem('mediaSplit', '1'); } catch (e) { /* blocked: it runs again next time and finds nothing to move */ }
    return moved;
  }

  /* ---------------------------------------------------------------- pictures in: decode, shrink, seal, store */
  function loadImage(file) {                         // through <img>: iOS and Chrome apply the EXIF orientation there
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file), img = new Image();
      let done = false;
      img._url = url;                                 // revoked by dropImage() after the shrink, not here: revoking at onload left phones drawing white (1 Nov)
      const ok = () => { if (done) return; done = true; res(img); };
      const bad = () => { if (done) return; done = true; dropImage(img); rej(new Error('That photo could not be read. Try the camera button, or pick a JPEG.')); };
      img.onload = ok; img.onerror = bad; img.src = url;
      if (img.decode) img.decode().then(ok, () => { /* onload or onerror decides */ });
    });
  }
  function dropImage(src) {
    if (!src) return;
    if (src._url) { URL.revokeObjectURL(src._url); src._url = null; }
    if (typeof src.close === 'function') src.close();                 // an ImageBitmap
    else if ('src' in src) src.src = '';
  }
  function looksBlank(c) {                           // every sampled pixel white: the draw produced nothing (the phones, 1 Nov)
    try {
      const g = c.getContext('2d'), w = c.width, h = c.height, n = 12;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const px = g.getImageData(Math.floor((x + 0.5) * w / n), Math.floor((y + 0.5) * h / n), 1, 1).data;
        if (px[0] < 250 || px[1] < 250 || px[2] < 250) return false;
      }
      return true;
    } catch (e) { return false; }
  }
  async function bitmapOf(file) {                   // the bytes decoded directly, orientation applied where the browser can
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { return createImageBitmap(file); }
  }
  let canvas = null;                                 // one reused canvas, zeroed after each use (iOS counts canvas memory tightly)
  function fit(w, h, max) { const s = Math.min(1, max / Math.max(w, h, 1)); return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))]; }
  function toBlob(c, type, q) { return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the picture.'))), type, q)); }
  async function shrink(src, max, type, q) {
    canvas = canvas || document.createElement('canvas');
    const [w, h] = fit(src.naturalWidth || src.width, src.naturalHeight || src.height, max);
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext('2d');
    if (type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); }
    try { g.drawImage(src, 0, 0, w, h); } catch (e) { /* a dropped bitmap: the blank check below catches it */ }
    const blank = type === 'image/jpeg' && looksBlank(canvas);
    const blob = await toBlob(canvas, type, q);
    canvas.width = canvas.height = 0;
    return { blob, w, h, blank };
  }
  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function enqueue(fn) { const p = M.queue.then(fn, fn); M.queue = p.catch(() => {}); return p; }
  async function storeObject(id, blob, meta) {
    const ct = await sealBytes(new Uint8Array(await blob.arrayBuffer()), id);
    await dbPut({ id, ct, n: ct.byteLength, up: 0, bad: 0, k: meta.k, p: meta.p, d: meta.d, tag: meta.tag || '', w: meta.w, h: meta.h, at: meta.at });
  }
  /* one tap on a hidden file input: call this synchronously inside the tap handler (iOS opens nothing otherwise) */
  function pick(opts) {
    const input = $(opts && opts.camera ? '#pick-camera' : '#pick-library');
    return new Promise((res) => {
      input.value = '';
      input.onchange = () => { const files = [...(input.files || [])]; input.value = ''; if (opts && opts.keep && files[0]) { try { opts.keep(files[0]); } catch (e) { /* the small copy still goes in */ } } res(files); };
      input.oncancel = () => res([]);
      input.click();
    });
  }
  function addImage(file, meta) {
    return enqueue(async () => {
      need();
      if (!file || !(/^image\//.test(file.type || '') || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(file.name || ''))) throw new Error('That is not a photo.');
      let src = await loadImage(file), via = 'img';
      let full = await shrink(src, LIMITS.full, 'image/jpeg', LIMITS.qFull);
      if (full.blank && window.createImageBitmap) {                       // the <img> drew nothing: decode the bytes directly instead
        dropImage(src);
        try { src = await bitmapOf(file); via = 'bitmap'; full = await shrink(src, LIMITS.full, 'image/jpeg', LIMITS.qFull); }
        catch (e) { via = 'bitmap failed'; }
      }
      const th = full.blank ? full : await shrink(src, LIMITS.thumb, 'image/jpeg', LIMITS.qThumb);
      dropImage(src);
      M.last.add = `${via} ${full.blank ? 'BLANK' : 'ok'} ${full.w}x${full.h} ${Math.round(file.size / 1024)}KB`;
      if (full.blank) throw new Error('That photo came out blank, so it was not kept. Try again, or add it from the gallery.');
      const id = meta.id || newId(), at = Date.now();
      await storeObject(id + 't', th.blob, { k: 'thumb', p: meta.p, d: meta.d, tag: meta.tag, w: th.w, h: th.h, at });
      await storeObject(id, full.blob, { k: 'photo', p: meta.p, d: meta.d, tag: meta.tag, w: full.w, h: full.h, at });
      M.pending += 2; changed(); Sync.poke();
      return { id, w: full.w, h: full.h, n: full.blob.size };
    });
  }
  function addCanvas(cv, meta) {
    return enqueue(async () => {
      need();
      const out = await shrink(cv, LIMITS.draw, 'image/png');
      const id = newId(), at = Date.now();
      await storeObject(id, out.blob, { k: 'drawing', p: meta.p, d: meta.d, tag: meta.tag, w: out.w, h: out.h, at });
      M.pending += 1; changed(); Sync.poke();
      return { id, w: out.w, h: out.h, n: out.blob.size };
    });
  }

  /* ---------------------------------------------------------------- the full-size original (1 Nov 2026)
     Andy: "snap a photo, it links to the device's camera, then automatically saves the photo... I DO NOT want extra
     steps." A web app cannot write into the phone's gallery. Android: Chrome saves a file to Downloads without a tap,
     so Snap drops the full-size JPEG there (Gallery and Google Photos list the Download album). Apple: iOS only lets a
     web page hand pictures to Photos through the share sheet, so Snap keeps the original here (sealed, never
     uploaded, record k:'orig', up:2) and "Save to Photos" hands every waiting original over in one go: one tap for
     the lot. The bytes stay until "Clear saved originals". */
  const UA = navigator.userAgent || '';
  const IOS = /iPad|iPhone|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  M.origMode = IOS ? 'share' : /Android/i.test(UA) ? 'download' : (navigator.share && navigator.canShare ? 'share' : 'download');
  M.orig = { waiting: 0, waitingBytes: 0, saved: 0, savedBytes: 0 };
  M.prepared = null;
  function origName(meta, id) { return `WorldAdventure_${meta.d || 'photo'}_${String(meta.p || 'family').toLowerCase()}_${id}.jpg`; }
  /* a picture out of the app and into the phone (2 Nov 2026, the viewer's ⬇️): Android and desktop download the decrypted copy straight
     to Downloads; iOS hands it to the share sheet, where Photos is one tap. It is the app-size picture, not the camera original. */
  async function saveCopy(id, kind, meta) {
    const u = await url(id, kind); if (!u) throw new Error('That picture is not on this device yet (needs internet).');
    const blob = await (await fetch(u)).blob();
    const name = kind === 'drawing' ? origName(meta || {}, id).replace(/\.jpg$/, '.png') : origName(meta || {}, id);
    return saveFile(new File([blob], name, { type: kind === 'drawing' ? 'image/png' : 'image/jpeg', lastModified: Date.now() }));
  }
  async function saveFile(file) {                   // any picture file out to the phone the same way (3 Nov 2026: the grandparents' postcard)
    if (M.origMode === 'share' && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'World Adventure' }); return 'shared'; }
    saveDownload(file, file.name); return 'downloaded';
  }
  function saveDownload(file, name) {               // Android Chrome: straight to Downloads, no dialog
    const url = URL.createObjectURL(file), a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function keepOriginal(file, meta) {               // called synchronously from the file input's change event (closest to the tap)
    const id = meta.id || newId(), name = origName(meta, id), at = Date.now();
    if (M.origMode === 'download') { try { saveDownload(file, name); } catch (e) { /* no Downloads here */ } return; }
    if (M.origMode !== 'share') return;
    enqueue(async () => {
      need();
      const ct = await sealBytes(new Uint8Array(await file.arrayBuffer()), id + 'o');
      await dbPut({ id: id + 'o', k: 'orig', ct, n: ct.byteLength, up: 2, bad: 0, x: 0, p: meta.p, d: meta.d, tag: meta.tag || '', at, name, type: 'image/jpeg' });
      M.prepared = null;
      await countPending();
    });
  }
  async function originals() { return (await dbFacts()).filter((r) => r.k === 'orig'); }   // their facts only; the bytes are read one at a time when they are handed over
  function originalsSummary() { return M.orig; }
  function canSaveOriginals() { return M.origMode === 'share' && !!(navigator.share && navigator.canShare); }
  function origHint() {
    if (M.origMode === 'download') return "Snap keeps the full-size photo in this phone's Downloads (Gallery shows it) and a small copy here.";
    if (canSaveOriginals()) return 'Snap keeps the full-size photo here too; save them all to Photos in one tap from Postcards.';
    return '';
  }
  function prepareOriginals() {                    // decrypt the next batch ahead of the tap, so the share sheet opens inside the tap; one preparation at a time
    if (M.prepared) return Promise.resolve(M.prepared);
    if (M.preparing) return M.preparing;
    const p = (async () => {
      const wait = (await originals()).filter((r) => !r.x).sort((a, b) => a.at - b.at).slice(0, LIMITS.shareBatch);
      const files = [], recs = [];
      for (const r of wait) {
        try { const full = await dbGet(r.id); const pt = await openBytes(full.ct, r.id); files.push(new File([pt], r.name, { type: r.type || 'image/jpeg', lastModified: r.at })); recs.push(r); }
        catch (e) { await dbPatch(r.id, { x: -1 }); }
      }
      M.prepared = { files, recs };
      return M.prepared;
    })();
    M.preparing = p;
    const clear = () => { if (M.preparing === p) M.preparing = null; };
    p.then(clear, clear);
    return p;
  }
  async function saveOriginals() {                 // one share sheet per batch; iOS shows "Save N Images"
    const batch = M.prepared || await prepareOriginals();
    if (!batch.files.length) { M.prepared = null; await countPending(); return { saved: 0, left: 0 }; }
    if (navigator.canShare && !navigator.canShare({ files: batch.files })) throw new Error('This phone cannot hand photos to its gallery from the app.');
    await navigator.share({ files: batch.files, title: 'World Adventure photos' });   // resolves when the sheet is done; AbortError on cancel leaves the batch prepared, so the next tap still shares inside the tap (15 Nov 2026)
    for (const r of batch.recs) await dbPatch(r.id, (cur) => (cur.x === -1 ? null : { x: 1 }));
    M.prepared = null;
    await countPending();
    return { saved: batch.files.length, left: M.orig.waiting };
  }
  async function clearSavedOriginals() { await dbDelMany((await originals()).filter((r) => r.x === 1).map((r) => r.id)); M.prepared = null; await countPending(); }

  /* ---------------------------------------------------------------- pictures out: local or fetched ciphertext → object URL (capped, revoked on release) */
  function remember(oid, u) {
    M.urls.set(oid, u); M.order.push(oid);
    while (M.order.length > LIMITS.lru) { const old = M.order.shift(); if (old !== oid && M.urls.has(old)) { URL.revokeObjectURL(M.urls.get(old)); M.urls.delete(old); } }
  }
  function release() { for (const u of M.urls.values()) URL.revokeObjectURL(u); M.urls.clear(); M.order.length = 0; }
  function gate() { if (M.active < 2) { M.active++; return Promise.resolve(); } return new Promise((res) => M.waiters.push(res)).then(() => { M.active++; }); }
  function ungate() { M.active--; const w = M.waiters.shift(); if (w) w(); }
  async function download(oid, kind) {
    const ep = Sync.endpoint();
    if (!ep.enabled || !navigator.onLine) { M.last.down = ep.enabled ? 'offline' : 'sync off'; return null; }
    await gate();
    try {
      const r = await fetch(`${ep.media}/${oid}`);        // a guest's phone reads through its pass (sync.js endpoint)
      M.last.down = `${oid.slice(-6)} → ${r.status}`;
      if (!r.ok) return null;
      const ct = await r.arrayBuffer();
      if (ct.byteLength < 29) return null;
      const rec = { id: oid, ct, n: ct.byteLength, up: 1, bad: 0, k: kind || 'photo', at: Date.now() };
      try { await dbPut(rec); } catch (e) { M.last.down = 'not kept (storage): ' + oid.slice(-6); }   // a full device still shows the picture; it is fetched again next time
      return rec;
    } catch (e) { M.last.down = 'network: ' + ((e && e.message) || e); return null; } finally { ungate(); }
  }
  function url(oid, kind) {
    if (!oid || !M.enabled) return Promise.resolve(null);
    if (M.urls.has(oid)) return Promise.resolve(M.urls.get(oid));
    if (M.inflight.has(oid)) return M.inflight.get(oid);
    const p = (async () => {
      let rec = await dbGet(oid);
      if (!rec) rec = await download(oid, kind);
      if (!rec) return null;
      try {
        const pt = await openBytes(rec.ct, oid);
        const u = URL.createObjectURL(new Blob([pt], { type: rec.k === 'drawing' ? 'image/png' : 'image/jpeg' }));
        remember(oid, u);
        return u;
      } catch (e) { M.last.open = 'decrypt failed ' + oid.slice(-6); return null; }
    })();
    M.inflight.set(oid, p);
    return p.finally(() => M.inflight.delete(oid));
  }
  const has = (oid) => dbHas(oid);
  async function ensure(oid, kind) { if (await dbHas(oid)) return true; return !!(await download(oid, kind)); }

  /* ---------------------------------------------------------------- upload: after each sync (Sync's work hook), thumbs first
     The index fact media|<id> is written once a photo's two parts are up (a drawing's at once), so other devices
     never see an id they cannot fetch. Ids are fixed at capture, so a retry is an overwrite, never a duplicate. */
  async function flush() {
    if (M.flushing || !M.enabled || !navigator.onLine || Date.now() < M.backoffUntil) return;
    const ep = Sync.endpoint();
    if (!ep.enabled || ep.guest) return;             // a guest's phone has nothing to send: it never adds a picture, and its pass could not send one
    M.flushing = true;
    try {
      const all = await dbFacts();
      const pend = all.filter((r) => !r.up && (r.bad || 0) < 3).sort((a, b) => ((a.k === 'thumb' ? 0 : 1) - (b.k === 'thumb' ? 0 : 1)) || (a.at - b.at));
      M.pending = pend.length; changed();
      for (const rec of pend) {
        const full = await dbGet(rec.id);                                                      // the bytes, one picture at a time
        if (!full || !full.ct) { await dbPatch(rec.id, { bad: 3 }); continue; }               // facts with no bytes behind them: nothing to send
        let r;
        try { r = await fetch(`${ep.url}/m/${ep.room}/${rec.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: full.ct }); M.last.up = `${rec.id.slice(-6)} → ${r.status}`; }
        catch (e) { M.last.up = 'network: ' + ((e && e.message) || e); M.backoffUntil = Date.now() + 60000; break; }                      // the connection dropped: a minute, then again
        if (r.status === 413 || r.status === 400) { await dbPatch(rec.id, { bad: 3 }); continue; }   // the Worker will never take this one (too big, or malformed); the rest go on
        /* anything else that is not a yes is the Worker's trouble, not the picture's (15 Nov 2026: three such answers used to shelve a
           picture for good, so a few minutes of outage could strand every waiting photo): wait and try them all again. KV quota: ten minutes. */
        if (!r.ok) { M.backoffUntil = Date.now() + (r.status === 503 || r.status === 429 ? 600000 : 120000); break; }
        await dbPatch(rec.id, { up: 1, bad: 0 }); rec.up = 1; M.pending = Math.max(0, M.pending - 1); changed();
        await indexFact(rec);
      }
      /* an uploaded picture of this device's with no index fact (the page closed between the upload and the fact): index it now.
         Never one from before the last stories wipe: its fact is gone on purpose, and its record is about to follow. */
      const indexed = Quests.factsByPrefix('media|'), wiped = Quests.storiesWipedAt();
      for (const r of all) if (r.up === 1 && r.p && r.at > wiped && (r.k === 'photo' || r.k === 'drawing') && !indexed['media|' + r.id]) await indexFact(r);
    } finally { M.flushing = false; changed(); }
  }
  async function indexFact(rec) {
    const base = rec.k === 'thumb' ? rec.id.slice(0, -1) : rec.id;
    let main = rec;
    if (rec.k !== 'drawing') { const a = await dbFact(base), b = await dbFact(base + 't'); if (!(a && a.up && b && b.up)) return; main = a; }
    const key = 'media|' + base;
    if (Quests.getFact(key)) return;
    Quests.setFact(key, await seal({ on: true, k: main.k, p: main.p, d: main.d, tag: main.tag || '', n: main.n, w: main.w, h: main.h, t: main.at }, key));
  }
  async function pendingList() { return (await dbFacts()).filter((r) => !r.up && r.k !== 'thumb' && r.p); }
  function pendingCount() { return M.pending; }
  async function countPending() {
    try {
      try { await migrate(); } catch (e) { M.last.open = 'migrate: ' + ((e && e.message) || e); }   // a failed move leaves the old layout, which still reads
      const all = await dbFacts(), o = all.filter((r) => r.k === 'orig');
      M.pending = all.filter((r) => !r.up).length;
      M.orig = { waiting: o.filter((r) => !r.x).length, waitingBytes: o.filter((r) => !r.x).reduce((n, r) => n + (r.n || 0), 0), saved: o.filter((r) => r.x === 1).length, savedBytes: o.filter((r) => r.x === 1).reduce((n, r) => n + (r.n || 0), 0) };
    } catch (e) { M.pending = 0; }
    changed(); return M.pending;
  }
  async function usage() { const all = await dbFacts().then((a) => a.filter((r) => r.k !== 'orig')); return { count: all.filter((r) => r.k !== 'thumb').length, bytes: all.reduce((n, r) => n + (r.n || 0), 0), pending: all.filter((r) => !r.up).length }; }
  async function remove(id) { for (const u of [id, id + 't']) { const v = M.urls.get(u); if (v) { URL.revokeObjectURL(v); M.urls.delete(u); } } await dbDelMany([id, id + 't']); }
  /* A stories wipe (15 Nov 2026): the pictures of the wiped stories go. Anything stored since `before` (the wipe's own time, when
     it arrives by sync) stays, and so does every full-size original still waiting for Photos: on an iPhone that original exists
     nowhere else. The wipe used to clear the whole store, pictures taken since and originals included. */
  async function wipe(before) {
    release(); M.prepared = null;
    try { await dbDelMany((await dbFacts()).filter((r) => r.k !== 'orig' && !(before && r.at >= before)).map((r) => r.id)); } catch (e) { /* no store yet */ }
    await countPending();
  }
  async function wipeAll() { release(); M.prepared = null; try { await dbClear(); } catch (e) { /* no store yet */ } M.pending = 0; await countPending(); }   // "Forget this device": everything, originals too (their key goes with the device)
  async function clearDownloaded() { release(); await dbDelMany((await dbFacts()).filter((r) => r.up === 1).map((r) => r.id)); }
  function changed() { if (M.onChange) { try { M.onChange(); } catch (e) { /* UI not ready */ } } }

  return { init, get enabled() { return M.enabled; }, seal, open, pick, addImage, addCanvas, url, has, ensure, release, flush, pendingList, pendingCount,
    countPending, usage, remove, wipe, wipeAll, clearDownloaded, onChange: (fn) => { M.onChange = fn; }, LIMITS,
    newId, keepOriginal, originals, originalsSummary, canSaveOriginals, origHint, prepareOriginals, saveOriginals, clearSavedOriginals, saveCopy, saveDownload, saveFile,
    get ios() { return IOS; }, get origMode() { return M.origMode; }, setOrigMode: (m) => { M.origMode = m; M.prepared = null; },
    diag: () => ({ up: M.last.up, down: M.last.down, open: M.last.open, add: M.last.add, mode: M.origMode, enabled: M.enabled, pending: M.pending, split: M.split }) };
})();
