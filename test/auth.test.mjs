import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { clientIp, isHttps, refuse } from '../src/app.mjs';
import { createAuth } from '../src/auth.mjs';
import { serve } from '../support/helpers.mjs';

const PASSWORD = 'correct horse', LAN = '192.168.1.50';
const req = (method, headers, remoteAddress = '127.0.0.1') => ({ method, headers, socket: { remoteAddress } });

test('who may call: exact names, and changes only from our own pages', () => {
  const me = `${LAN}:3034`, hosts = new Set([me]), ask = (method, headers, ...more) => refuse(req(method, headers), hosts, ...more);
  assert.equal(ask('GET', { host: me }), null); for (const host of [undefined, '', LAN, 'evil.com', 'evil.com:3034', `${me}.evil.com`, '127.0.0.1:3034']) assert.ok(ask('GET', { host }), String(host));
  for (const m of ['POST', 'PATCH', 'DELETE', 'PUT']) { assert.equal(ask(m, { host: me, origin: `http://${me}` }), null); assert.ok(ask(m, { host: me })); }
  for (const x of [{ origin: 'http://evil.com' }, { origin: 'null' }, { origin: `https://${me}` }, { origin: `http://${LAN}:3000` }, { origin: `http://${me}`, 'sec-fetch-site': 'cross-site' }, { origin: `http://${me}`, 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' }]) assert.ok(ask('POST', { host: me, ...x }), JSON.stringify(x));
  assert.equal(ask('POST', { host: me, 'sec-fetch-site': 'same-origin' }), null);
});
test('a proxy is believed only when it is ours and on this machine', () => {
  const host = 'cards.example.com', hosts = new Set([host]), h = { host, origin: `https://${host}`, 'x-forwarded-proto': 'https', 'x-forwarded-for': '6.6.6.6, 203.0.113.9' };
  for (const local of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) { assert.equal(refuse(req('POST', h, local), hosts, true), null); assert.equal(isHttps(req('GET', h, local), true), true); assert.equal(clientIp(req('GET', h, local), true), '203.0.113.9'); }
  for (const [r, trust] of [[req('POST', h, '192.168.1.9'), true], [req('POST', h), false], [req('POST', h), undefined], [req('POST', h, '172.17.0.1'), true]]) { assert.match(refuse(r, hosts, trust), /TRUST_PROXY/); assert.equal(isHttps(r, trust), false); assert.equal(clientIp(r, trust), r.socket.remoteAddress); }
  assert.ok(refuse(req('POST', { ...h, origin: `http://${host}` }), hosts, true)); assert.ok(refuse(req('POST', { ...h, host: 'evil.com', 'x-forwarded-host': host }), hosts, true)); assert.equal(clientIp(req('GET', { 'x-forwarded-for': 'nonsense' }), true), '127.0.0.1');
});
test('password: right and wrong, a cookie that cannot be made up, and an end after 30 days', () => {
  let t = 1e12; const auth = createAuth({ password: PASSWORD, now: () => t }), withCookie = (c) => ({ headers: { cookie: c } });
  for (const x of ['', 'wrong', `${PASSWORD} `, undefined, null, 5, [PASSWORD]]) assert.throws(() => auth.login(x, String(x)), { status: 401 });
  const set = auth.login(PASSWORD, 'a', true), pair = set.split(';')[0], [name, token] = pair.split('='); assert.match(set, /; HttpOnly; SameSite=Strict; Secure$/); assert.match(set, /Max-Age=2592000/); assert.doesNotMatch(auth.login(PASSWORD, 'a', false), /Secure/); assert.ok(!set.includes(PASSWORD));
  assert.equal(auth.signedIn(withCookie(`x=1; ${pair}; y=2`)), true); const [id, sig] = token.split('.');
  for (const c of [undefined, '', `${name}=`, `${name}=${id}`, `${name}=${id}.${'A'.repeat(sig.length)}`, `${name}=${id}x.${sig}`, `${name}=${id}.${sig}x`, `other=${token}`, `x${pair}`]) assert.equal(auth.signedIn(withCookie(c)), false, String(c));
  assert.equal(createAuth({ password: PASSWORD, now: () => t }).signedIn(withCookie(pair)), false); // another run has another key
  t += 30 * 24 * 3600e3; assert.equal(auth.signedIn(withCookie(pair)), false); const again = auth.login(PASSWORD, 'a').split(';')[0]; assert.match(auth.logout(withCookie(again)), /Max-Age=0/); assert.equal(auth.signedIn(withCookie(again)), false);
});
test('password: 8 wrong tries from one address in 15 minutes, 60 from everywhere in an hour', () => {
  let t = 1e12; const auth = createAuth({ password: PASSWORD, now: () => t }), wrong = (ip) => { try { auth.login('nope', ip); } catch (e) { return e.status; } };
  for (let i = 0; i < 8; i++) assert.equal(wrong('a'), 401); assert.equal(wrong('a'), 429); assert.throws(() => auth.login(PASSWORD, 'a'), { status: 429 }); assert.ok(auth.login(PASSWORD, 'b')); // the others are not locked out
  t += 15 * 60e3; assert.ok(auth.login(PASSWORD, 'a')); for (let i = 0; i < 7; i++) wrong('c'); auth.login(PASSWORD, 'c'); assert.equal(wrong('c'), 401); // getting in clears the count
  t += 3600e3; for (let i = 0; i < 60; i++) assert.equal(wrong(`ip${i}`), 401); assert.equal(wrong('fresh'), 429); t += 3600e3; assert.equal(wrong('fresh'), 401);
});
test('signed out: the page loads, nothing else does; signing in and out over HTTP', async (t) => {
  const a = await serve(t, { password: PASSWORD }), get = (u) => a.call('GET', u); assert.deepEqual((await get('/api/auth/status')).body, { auth_required: true, authenticated: false });
  for (const u of ['/', '/app.js', '/centering.js', '/perspective.js', '/saves.js', '/status.js', '/psa.mjs', '/styles.css', '/healthz']) assert.equal((await get(u)).status, 200, u);
  for (const [m, u] of [['GET', '/api/state'], ['GET', '/api/cards/x'], ['GET', '/media/photos/x'], ['POST', '/api/cards'], ['PATCH', '/api/cards/x'], ['DELETE', '/api/cards/x'], ['POST', '/api/cards/x/photos'], ['DELETE', '/api/cards/x/photos/y'], ['POST', '/api/cards/x/evaluate'], ['GET', '/api/nothing']]) { const r = await a.call(m, u); assert.deepEqual([r.status, r.body.code], [401, 'auth'], `${m} ${u}`); }
  const no = await a.call('POST', '/api/auth/login', { password: 'nope' }); assert.deepEqual([no.status, no.headers.get('set-cookie')], [401, null]); assert.equal((await a.call('POST', '/api/auth/login', { password: PASSWORD }, { Origin: 'http://evil.com' })).status, 403); assert.equal((await a.call('POST', '/api/auth/login', { password: 'x'.repeat(5000) })).status, 413);
  assert.equal((await a.call('POST', '/api/auth/login', { password: PASSWORD })).status, 200); const c = await a.readyCard(), photo = c.photos[0].url; assert.equal((await get(photo)).status, 200);
  const old = a.jar.cookie; await a.call('POST', '/api/auth/logout'); a.jar.cookie = old; assert.equal((await get('/api/state')).status, 401); assert.equal((await get(photo)).status, 401);
  for (let i = 0; i < 9; i++) await a.call('POST', '/api/auth/login', { password: 'nope' }); assert.equal((await a.call('POST', '/api/auth/login', { password: PASSWORD })).status, 429);
});
test('without a password the app opens straight away', async (t) => { const a = await serve(t); assert.deepEqual((await a.call('GET', '/api/auth/status')).body, { auth_required: false, authenticated: true }); assert.equal((await a.call('GET', '/api/state')).status, 200); assert.equal((await a.call('POST', '/api/auth/login', { password: 'x' })).headers.get('set-cookie'), null); });

/** fetch will not send another Host, so these go out by hand. */
const raw = (a, headers, { method = 'GET', path = '/api/state', body } = {}) => new Promise((resolve, reject) => { const r = http.request({ host: '127.0.0.1', port: a.port, method, path, headers }, (res) => { res.resume(); resolve({ status: res.statusCode, cookie: res.headers['set-cookie']?.[0] }); }); r.on('error', reject); r.end(body); });
test('the running server: a rebound name is turned away, HTTPS counts only through a trusted proxy', async (t) => {
  const host = 'cards.example.com', h = { Host: host, Origin: `https://${host}`, 'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json' }, login = { method: 'POST', path: '/api/auth/login', body: JSON.stringify({ password: PASSWORD }) };
  const a = await serve(t, { password: PASSWORD, trustProxy: true, moreHosts: [host] }); assert.equal((await raw(a, { Host: 'evil.com' })).status, 403); assert.equal((await raw(a, { Host: 'evil.com' }, { path: '/' })).status, 403); const yes = await raw(a, h, login); assert.equal(yes.status, 200); assert.match(yes.cookie, /; Secure$/);
  const b = await serve(t, { password: PASSWORD, moreHosts: [host] }); assert.equal((await raw(b, h, login)).status, 403);
});
