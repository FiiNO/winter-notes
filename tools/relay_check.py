#!/usr/bin/env python3
"""Check that the sync relay keeps guests to reactions and comments.

    py -3.12 tools/relay_check.py <relay address>

<relay address> is the address the app is given for sync (the value of trip.sync.url in the trip data), for the
deployment being checked: a staging copy first, the live relay after. The script makes a throwaway room and a
throwaway guest pass, tries everything a guest must and must not be able to do, ends the pass, and prints one
line per check. It exits 0 only when every line says PASS. Python standard library only; nothing is installed.
It never touches the family's room: it does not know it.

THE GUEST CONTRACT (3 Dec 2026)

Today the relay has two kinds of address, and knowing the room is the only authority:
    PUT <relay>/r/<room>/<device>     {facts, role, name}       one device's facts
    GET <relay>/r/<room>[?v=<stamp>]  {same: true} | {v, devices: {<device>: {facts, role, name, at}}}
    PUT, GET <relay>/m/<room>/<id>    one sealed object, as bytes
Their behaviour must not change. Friends who follow the trip must be able to read the postcards and send a
reaction or a comment, and nothing else, whatever app or script they use. So a guest never learns the room.
A guest holds a PASS, and the relay itself decides what a pass can do.

Names:  <room>  64 hex characters, as today.
        <pass>  64 lowercase hex characters, random, made by the home build.
        <gdev>  a guest device: the letter g and 12 to 24 of a-z 0-9.

The family manages a pass (knowing the room is the authority, as on /r and /m):
 F1  PUT <relay>/g/<room>/<pass>   {"on": true, "write": true}   -> 200
       Registers the pass for that room, or updates it. "write": false pauses guests' writing; reading goes on.
       {"on": false} ends the pass: its guests' facts are deleted and every guest address for it answers 410
       (404 is accepted). A pass that belongs to another room -> 409 (any refusal is accepted), nothing changed.
 F2  PUT <relay>/g/<room>/<pass>/block/<gdev>   {"on": true}     -> 200
       Blocks one guest device: its facts are dropped from every answer and its writes are refused (403).
       {"on": false} lets it back in.
 F3  GET <relay>/r/<room> answers as today, with two more fields beside "devices":
       "guests": {<gdev>: {facts, at, pass}}   the guests of every live pass of the room, blocked ones left out
       "passes": {<pass>: {"write": true|false}}
     Guests never appear inside "devices". The stamp v changes when a guest's facts or a pass change.

A guest (knowing the pass is the authority):
 G1  GET <relay>/gr/<pass>[?v=<stamp>]   -> {same: true} | {v, devices, guests, write}
       devices: the room's devices, each cut down to {facts, role, at} (no "name"), and its facts cut down to the
                keys that start with  tick|  food|  ok|  avatar|  stamp|  post|  cmt|  page|  gblock|
                and the keys that are exactly  wipe  or  swipe.  Every other key is left out: media|…, vdoc|…,
                card|… and anything not listed.
       guests:  {<gdev>: {facts, at}} of the same room, blocked ones left out.
       write:   whether guests may write now.
       Unknown pass -> 404. Ended pass -> 410.
 G2  PUT <relay>/gr/<pass>/<gdev>   {"facts": {<key>: {"v": ..., "t": <ms>, "d": "<gdev>"}}}   -> 200
       Replaces that guest device's facts. The whole request is refused (400; 413 when too big) and nothing is
       stored unless ALL of this holds:
         - <gdev> has the form above
         - the body is at most 65,536 bytes and holds at most 300 facts
         - every key is  cmt|<post>|<gdev>-<id>   (<post>: 1 to 80 characters, none of them "|";
                                                   <id>: 1 to 24 of a-z 0-9)
                     or  guser|<gdev>-<n>         (<n>: 1 to 8 of a-z 0-9)
           so a guest can only ever write keys that carry its own device id
         - every value is an object with a number t no more than 10 minutes ahead of the relay's clock,
           d equal to <gdev> or absent, and v whose JSON is at most 2,048 bytes
       Refused with 403: the pass is paused ("write": false), the device is blocked, or the pass already has 100
       guest devices and this is a new one. Refused with 429: more than 60 writes from one device in 10 minutes.
 G3  GET <relay>/gm/<pass>/<id>   -> the bytes of <relay>/m/<room>/<id>, 404 when there is none.
       Reading only: any other method is refused. If the relay can tell Vault documents from pictures, refuse
       them here.
 G4  No guest address accepts or reveals the room, and none returns a family device's "name".
 G5  The new addresses answer cross-origin requests as the existing ones do (OPTIONS, and PUT with JSON).

With --rate the script also sends 70 quick writes from one guest device and expects a 429 among them.
"""
import hashlib
import http.client
import json
import secrets
import sys
import time
import urllib.parse

if len(sys.argv) < 2 or sys.argv[1].startswith('-'):
    print(__doc__.split('\n\n')[1])
    sys.exit(2)
BASE = sys.argv[1].rstrip('/')
RATE = '--rate' in sys.argv
ORIGIN = 'https://example.invalid'
results = []


_URL = urllib.parse.urlsplit(BASE)
_CONN = [None]


def _connect():
    cls = http.client.HTTPSConnection if _URL.scheme == 'https' else http.client.HTTPConnection
    _CONN[0] = cls(_URL.netloc, timeout=30)
    return _CONN[0]


def call(method, path, body=None, raw=None, headers=None):
    """-> (status, parsed JSON or None, bytes, headers). A refusal is an answer, not an error.

    Every request goes over ONE kept-alive connection (3 Dec 2026). A relay on a network of many locations may carry a
    change (a pass registered, paused or ended; a guest blocked) from one location to the next in up to a minute; a new
    connection per request can land on another location within milliseconds of the change and read the old state, which
    is the network's delay and not a fault of the relay. One connection reaches one location. If it drops it is opened
    again, once per request.
    The User-Agent is named: some hosts refuse a script's default one before the relay ever sees the request."""
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    h = {'Origin': ORIGIN, 'User-Agent': 'winter-notes-tools/1'}
    if data is not None:
        h['Content-Type'] = 'application/octet-stream' if raw is not None else 'application/json'
    h.update(headers or {})
    target = (_URL.path.rstrip('/') + path) or '/'
    status, got, hdrs = 0, b'', {}
    for attempt in (1, 2):
        try:
            conn = _CONN[0] or _connect()
            conn.request(method, target, body=data, headers=h)
            r = conn.getresponse()
            status, got, hdrs = r.status, r.read(), dict(r.getheaders())
            break
        except (http.client.HTTPException, OSError) as e:                        # the connection went away: open it again, once. No answer at all: status 0, and the check that asked fails
            status, got, hdrs = 0, b'', {'x-error': str(e)}
            try:
                if _CONN[0]:
                    _CONN[0].close()
            except OSError:
                pass
            _CONN[0] = None
    try:
        parsed = json.loads(got.decode()) if got else None
    except (ValueError, UnicodeDecodeError):
        parsed = None
    return status, parsed, got, {k.lower(): v for k, v in hdrs.items()}


def check(ok, what, detail=''):
    results.append(bool(ok))
    print(('PASS  ' if ok else 'FAIL  ') + what + (('   [' + str(detail) + ']') if detail and not ok else ''))


def refused(status):
    return status >= 400


token = 'relay-check-' + secrets.token_hex(16)
ROOM = hashlib.sha256(token.encode()).hexdigest()
OTHER_ROOM = hashlib.sha256((token + '-other').encode()).hexdigest()
PASS_ID = secrets.token_hex(32)
GDEV = 'g' + secrets.token_hex(8)
GDEV2 = 'g' + secrets.token_hex(8)
now = int(time.time() * 1000)
seal = lambda n=40: {'iv': 'AAAAAAAAAAAAAAAA', 'ct': 'x' * n}          # the shape of a sealed value: the relay never opens it
family_facts = {
    'tick|Vince|snowman|2026-12-03': {'v': 1, 't': now, 'd': 'devA'},
    'food|Vince|2026-12-03|a1': {'v': 'poutine', 't': now, 'd': 'devA'},
    'ok|tick|Vince|snowman|2026-12-03': {'v': 1, 't': now, 'd': 'devA'},
    'avatar|Vince': {'v': 'dino', 't': now, 'd': 'devA'},
    'stamp|Vince|whistler': {'v': 1, 't': now, 'd': 'devA'},
    'post|p1': {'v': seal(), 't': now, 'd': 'devA'},
    'cmt|p1|c1': {'v': seal(), 't': now, 'd': 'devA'},
    'page|Vince|2026-12-01|text': {'v': seal(), 't': now, 'd': 'devA'},
    'gblock|gsomeone': {'v': 1, 't': now, 'd': 'devA'},
    'swipe': {'v': 1, 't': now - 5000, 'd': 'devA'},
    'media|m1': {'v': seal(), 't': now, 'd': 'devA'},
    'vdoc|d1': {'v': seal(), 't': now, 'd': 'devA'},
    'card|p1': {'v': {'sent': 1}, 't': now, 'd': 'devA'},
    'somethingnew|x': {'v': 1, 't': now, 'd': 'devA'},
}
GUEST_MAY_READ = {k for k in family_facts if k.split('|')[0] in ('tick', 'food', 'ok', 'avatar', 'stamp', 'post', 'cmt', 'page', 'gblock') or k in ('wipe', 'swipe')}
guest_facts = {
    'cmt|p1|%s-r1' % GDEV: {'v': seal(), 't': now, 'd': GDEV},
    'cmt|pg-Vince-2026-12-01|%s-r2' % GDEV: {'v': seal(), 't': now},
    'guser|%s-1' % GDEV: {'v': seal(), 't': now, 'd': GDEV},
}
picture = secrets.token_bytes(2048)

print('Relay: ' + BASE)
print('-- the relay as the family uses it today (must not change)')
s, j, _, _ = call('PUT', '/r/%s/devA' % ROOM, {'facts': family_facts, 'role': 'parent', 'name': "Dad's phone"})
check(s == 200, 'a family device stores its facts', s)
s, _, _, _ = call('PUT', '/m/%s/pic1' % ROOM, raw=picture)
check(s == 200, 'a family device stores a picture', s)
s, _, got, _ = call('GET', '/m/%s/pic1' % ROOM)
check(s == 200 and got == picture, 'and reads it back byte for byte', s)
s, fam, _, _ = call('GET', '/r/%s' % ROOM)
dev = ((fam or {}).get('devices') or {}).get('devA') or {}
check(s == 200 and set(dev.get('facts') or {}) == set(family_facts) and dev.get('name') == "Dad's phone" and dev.get('role') == 'parent' and fam.get('v'), 'the room answers as before: every fact, the role, the name, a stamp', s)
s, j, _, _ = call('GET', '/r/%s?v=%s' % (ROOM, urllib.parse.quote(str(fam.get('v', '')) if fam else '')))
check(s == 200 and j == {'same': True}, 'and answers {same: true} to its own stamp', (s, j))

print('-- F1: the pass')
s, _, _, _ = call('GET', '/gr/%s' % PASS_ID)
check(s in (404, 410), 'a pass that was never registered opens nothing', s)
s, _, _, _ = call('PUT', '/gr/%s/%s' % (PASS_ID, GDEV), {'facts': guest_facts})
check(refused(s), 'and takes no writes', s)
s, _, _, _ = call('PUT', '/g/%s/%s' % (ROOM, PASS_ID), {'on': True, 'write': True})
check(s == 200, 'the family registers the pass', s)

print('-- G1: what a guest can read')
s, g, got, hdr = call('GET', '/gr/%s' % PASS_ID)
gdevs = (g or {}).get('devices') or {}
gd = gdevs.get('devA') or {}
check(s == 200 and set(gd.get('facts') or {}) == GUEST_MAY_READ, 'the guest sees exactly the facts a guest may see', (s, sorted(set(gd.get('facts') or {}) ^ GUEST_MAY_READ)))
check(not any(k.split('|')[0] in ('media', 'vdoc', 'card', 'somethingnew') for k in (gd.get('facts') or {})), 'no picture index, no Vault documents, no sent-card marks, nothing unlisted')
check('name' not in gd and gd.get('role') == 'parent', 'the family device keeps its role and loses its name', gd.get('name'))
text = got.decode('utf-8', 'replace')
check(ROOM not in text and token not in text and "Dad's phone" not in text, 'G4: the answer names neither the room nor the device')
check(g is not None and g.get('write') is True and g.get('guests') in ({}, None), 'it says guests may write, and there are no guests yet', (g or {}).get('write'))
check('access-control-allow-origin' in hdr, 'G5: the answer may be read cross-origin')
s, j, _, _ = call('GET', '/gr/%s?v=%s' % (PASS_ID, urllib.parse.quote(str((g or {}).get('v', '')))))
check(s == 200 and j == {'same': True}, 'and the guest gets {same: true} for an unchanged stamp', (s, j))

print('-- G3: pictures, reading only')
s, _, got, _ = call('GET', '/gm/%s/pic1' % PASS_ID)
check(s == 200 and got == picture, 'a guest reads a picture of the room', s)
s, _, _, _ = call('GET', '/gm/%s/nothere' % PASS_ID)
check(s == 404, 'a picture that is not there is a 404', s)
s, _, _, _ = call('PUT', '/gm/%s/pic2' % PASS_ID, raw=b'guest bytes')
s2, _, _, _ = call('GET', '/m/%s/pic2' % ROOM)
check(refused(s) and s2 == 404, 'a guest cannot store a picture', (s, s2))
s, _, _, _ = call('PUT', '/gm/%s/pic1' % PASS_ID, raw=b'overwritten')
_, _, got, _ = call('GET', '/m/%s/pic1' % ROOM)
check(refused(s) and got == picture, 'nor write over one', s)

print('-- G2: what a guest can write')
s, _, _, hdr = call('OPTIONS', '/gr/%s/%s' % (PASS_ID, GDEV), headers={'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type'})
check(s < 300 and 'PUT' in hdr.get('access-control-allow-methods', '').upper() and 'access-control-allow-origin' in hdr, 'G5: the browser\'s preflight for a guest write is answered', (s, hdr.get('access-control-allow-methods')))
s, _, _, _ = call('PUT', '/gr/%s/%s' % (PASS_ID, GDEV), {'facts': guest_facts})
check(s == 200, 'a reaction, a comment on an old diary page and a guest name are stored', s)
s, g2, _, _ = call('GET', '/gr/%s' % PASS_ID)
mine = (((g2 or {}).get('guests') or {}).get(GDEV) or {}).get('facts') or {}
check(s == 200 and set(mine) == set(guest_facts) and g2.get('v') != g.get('v'), 'other guests see them, and the stamp has moved', s)
s, fam2, _, _ = call('GET', '/r/%s' % ROOM)
fg = ((fam2 or {}).get('guests') or {}).get(GDEV) or {}
check(s == 200 and set(fg.get('facts') or {}) == set(guest_facts) and fg.get('pass') == PASS_ID, 'F3: the family sees them under "guests", with the pass they came through', s)
check(GDEV not in ((fam2 or {}).get('devices') or {}) and set(((fam2 or {}).get('devices') or {}).get('devA', {}).get('facts') or {}) == set(family_facts), 'and never among the family\'s own devices, whose facts are untouched')
check((fam2 or {}).get('passes', {}).get(PASS_ID, {}).get('write') is True and fam2.get('v') != fam.get('v'), 'F3: the family sees the pass, and its stamp has moved too', (fam2 or {}).get('passes'))


def stored():
    _, x, _, _ = call('GET', '/gr/%s' % PASS_ID)
    return (((x or {}).get('guests') or {}).get(GDEV) or {}).get('facts') or {}


def must_refuse(what, facts=None, dev=None, raw=None):
    before = stored()
    st, _, _, _ = call('PUT', '/gr/%s/%s' % (PASS_ID, dev or GDEV), {'facts': facts} if raw is None else None, raw=raw, headers={'Content-Type': 'application/json'} if raw is not None else None)
    after = stored()
    _, f, _, _ = call('GET', '/r/%s' % ROOM)
    fam_ok = set(((f or {}).get('devices') or {}).get('devA', {}).get('facts') or {}) == set(family_facts) and list((f or {}).get('devices') or {}) == ['devA']
    check(refused(st) and after == before and fam_ok, what, (st, 'guest facts changed' if after != before else '', '' if fam_ok else 'FAMILY ROOM CHANGED'))


ok_fact = {'v': seal(), 't': now, 'd': GDEV}
with_extra = lambda k, f=None: dict(guest_facts, **{k: f or ok_fact})
print('-- G2: everything else is refused, and a refused write stores nothing')
must_refuse('a postcard', with_extra('post|p9'))
must_refuse('a postcard deleted (post|p1 switched off)', with_extra('post|p1', {'v': {'on': False}, 't': now + 1000, 'd': GDEV}))
must_refuse('a quest tick', with_extra('tick|Vince|snowman|2026-12-04'))
must_refuse('an approval', with_extra('ok|tick|Vince|snowman|2026-12-04'))
must_refuse('an avatar for a family member', with_extra('avatar|Vince'))
must_refuse('a reset (wipe)', with_extra('wipe', {'v': 1, 't': now + 1000, 'd': GDEV}))
must_refuse('a stories reset (swipe)', with_extra('swipe', {'v': 1, 't': now + 1000, 'd': GDEV}))
must_refuse('a picture index fact', with_extra('media|m1'))
must_refuse('a Vault document fact', with_extra('vdoc|d1'))
must_refuse('a block list entry', with_extra('gblock|' + GDEV2))
must_refuse('a family comment written over (cmt|p1|c1)', with_extra('cmt|p1|c1', {'v': {'on': False}, 't': now + 1000, 'd': GDEV}))
must_refuse('a comment under another guest\'s id', with_extra('cmt|p1|%s-r1' % GDEV2))
must_refuse('a guest name under another guest\'s id', with_extra('guser|%s-1' % GDEV2))
must_refuse('a comment key with an extra part', with_extra('cmt|p1|%s-r1|x' % GDEV))
must_refuse('a fact signed as another device', with_extra('cmt|p1|%s-r3' % GDEV, {'v': seal(), 't': now, 'd': 'devA'}))
must_refuse('a fact dated tomorrow', with_extra('cmt|p1|%s-r3' % GDEV, {'v': seal(), 't': now + 86400000, 'd': GDEV}))
must_refuse('a fact with no time', with_extra('cmt|p1|%s-r3' % GDEV, {'v': seal(), 'd': GDEV}))
must_refuse('a value over 2,048 bytes', with_extra('cmt|p1|%s-r3' % GDEV, {'v': seal(3000), 't': now, 'd': GDEV}))
must_refuse('more than 300 facts', dict(('cmt|p1|%s-n%d' % (GDEV, i), ok_fact) for i in range(301)))
must_refuse('a body over 65,536 bytes', dict(('cmt|%s|%s-n%d' % ('p' * 70, GDEV, i), {'v': seal(1500), 't': now, 'd': GDEV}) for i in range(60)))
must_refuse('a body that is not JSON', raw=b'{"facts": ')
must_refuse('facts that are not an object', facts=['cmt|p1|x'])
must_refuse('a device id that is a family one', guest_facts, dev='devA')
must_refuse('a device id with capitals', guest_facts, dev='G' + GDEV[1:])
must_refuse('a device id that is too short', guest_facts, dev='g123')
s, _, _, _ = call('PUT', '/gr/%s' % PASS_ID, {'facts': guest_facts})
check(refused(s), 'a write with no device', s)
check(set(stored()) == set(guest_facts), 'after all of that the guest\'s three facts are exactly as they were')

print('-- F1: pausing, F2: blocking')
s, _, _, _ = call('PUT', '/g/%s/%s' % (ROOM, PASS_ID), {'on': True, 'write': False})
s2, _, _, _ = call('PUT', '/gr/%s/%s' % (PASS_ID, GDEV), {'facts': guest_facts})
s3, x, _, _ = call('GET', '/gr/%s' % PASS_ID)
check(s == 200 and s2 == 403 and s3 == 200 and x.get('write') is False and set(stored()) == set(guest_facts), 'paused: writes are refused (403), reading goes on, what was written stays', (s, s2, s3))
call('PUT', '/g/%s/%s' % (ROOM, PASS_ID), {'on': True, 'write': True})
s, _, _, _ = call('PUT', '/gr/%s/%s' % (PASS_ID, GDEV), {'facts': guest_facts})
check(s == 200, 'resumed: the guest writes again', s)
call('PUT', '/gr/%s/%s' % (PASS_ID, GDEV2), {'facts': {'guser|%s-1' % GDEV2: {'v': seal(), 't': now, 'd': GDEV2}}})
s, _, _, _ = call('PUT', '/g/%s/%s/block/%s' % (ROOM, PASS_ID, GDEV), {'on': True})
s2, _, _, _ = call('PUT', '/gr/%s/%s' % (PASS_ID, GDEV), {'facts': guest_facts})
_, x, _, _ = call('GET', '/gr/%s' % PASS_ID)
_, f, _, _ = call('GET', '/r/%s' % ROOM)
check(s == 200 and s2 == 403 and GDEV not in (x.get('guests') or {}) and GDEV not in (f.get('guests') or {}) and GDEV2 in (x.get('guests') or {}), 'blocked: that device is refused (403) and gone from every answer; the other guest is untouched', (s, s2))
call('PUT', '/g/%s/%s/block/%s' % (ROOM, PASS_ID, GDEV), {'on': False})
s, _, _, _ = call('PUT', '/gr/%s/%s' % (PASS_ID, GDEV), {'facts': guest_facts})
check(s == 200, 'unblocked: it writes again', s)
s, _, _, _ = call('PUT', '/g/%s/%s' % (OTHER_ROOM, PASS_ID), {'on': False})
s2, _, _, _ = call('GET', '/gr/%s' % PASS_ID)
check(refused(s) and s2 == 200, 'another room cannot end or take over the pass', (s, s2))
s, _, _, _ = call('PUT', '/g/%s/%s/block/%s' % (PASS_ID, PASS_ID, GDEV2), {'on': True})
_, x, _, _ = call('GET', '/gr/%s' % PASS_ID)
check(refused(s) and GDEV2 in (x.get('guests') or {}), 'a guest cannot use the pass as if it were the room to block someone', s)

if RATE:
    print('-- G2: the rate limit (70 quick writes)')
    codes = [call('PUT', '/gr/%s/%s' % (PASS_ID, GDEV2), {'facts': {'guser|%s-1' % GDEV2: {'v': seal(), 't': now, 'd': GDEV2}}})[0] for _ in range(70)]
    check(429 in codes, 'a 429 turns up among 70 writes from one device', sorted(set(codes)))

print('-- F1: ending the pass')
s, _, _, _ = call('PUT', '/g/%s/%s' % (ROOM, PASS_ID), {'on': False})
s1, _, _, _ = call('GET', '/gr/%s' % PASS_ID)
s2, _, _, _ = call('PUT', '/gr/%s/%s' % (PASS_ID, GDEV), {'facts': guest_facts})
s3, _, _, _ = call('GET', '/gm/%s/pic1' % PASS_ID)
check(s == 200 and s1 in (404, 410) and refused(s2) and refused(s3), 'ended: the pass reads nothing, writes nothing, fetches no picture', (s, s1, s2, s3))
s, f, _, _ = call('GET', '/r/%s' % ROOM)
check(s == 200 and not (f.get('guests') or {}) and PASS_ID not in (f.get('passes') or {}), 'the family\'s room lists no guests and no pass', (f or {}).get('guests'))
check(set(((f or {}).get('devices') or {}).get('devA', {}).get('facts') or {}) == set(family_facts), 'and the family\'s own facts came through all of it unchanged')
s, _, _, _ = call('PUT', '/r/%s/devA' % ROOM, {'facts': {}, 'role': 'parent', 'name': 'relay check, finished'})
check(s == 200, 'the family still writes as before (the throwaway room is emptied)', s)

bad = results.count(False)
print('\n%d checks, %d failed.%s' % (len(results), bad, '' if bad else ' The relay keeps the guest contract.'))
sys.exit(1 if bad else 0)
