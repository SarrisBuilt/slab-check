import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.mjs';
import { MAX_PHOTOS } from '../src/psa.mjs';
import { AI_BADGE, MODEL_EXAMPLE, billingNote, customNote, effortName, keyRows, modelOf, pickRoute, providerOptions, statusHtml } from '../public/status.js';
import { EMAIL, PLAY, codexSignIn, stub, usage } from '../support/cli-stubs.mjs';
import { KEY, WINDOWS, anthropicReply, chatReply, fakeFetch, geminiReply, serve, tempDir, until, visionAnswer } from '../support/helpers.mjs';

const CLIS = ['agy', 'claude', 'codex'];
/** All three programs, signed in, with the settings that lead to them. */
function programs(t, play = {}) {
  const made = Object.fromEntries(CLIS.map((p) => [p, stub(tempDir(t), p, { ...PLAY[p](visionAnswer()), ...play[p] })]));
  return { ...made, env: Object.fromEntries(CLIS.map((p) => [`${p.toUpperCase()}_BIN`, made[p].bin])), asked: () => CLIS.map((p) => made[p].asked()) };
}
const read = async (a) => (await a.call('GET', '/api/ai/settings')).body, save = (a, body) => a.call('POST', '/api/ai/settings', body), state = async (a) => (await a.call('GET', '/api/state')).body.ai;
const toggles = (s) => Object.fromEntries(s.subscriptions.map((p) => [p.provider, p.enabled])), last = async (a, c) => (await a.card(c.id)).evaluations[0];
const run = async (a, c, body) => { const r = await a.evaluate(c.id, body); assert.equal(r.status, 202, r.text); await a.settle(); return last(a, c); };

test('the settings table comes on top of an older database, and several values are kept together or not at all', (t) => {
  const file = path.join(tempDir(t), 'old.db'), db = openDb(file); db.insert('cards', { id: 'c', title: 'Old card', created_at: 1, updated_at: 1 }); db.raw.exec('DROP TABLE settings; PRAGMA user_version = 1'); db.close(); // as version 1 left it
  const now = openDb(file); assert.equal(now.card('c').title, 'Old card'); assert.deepEqual([now.getSetting('x'), now.allSettings()], [undefined, {}]); now.setSetting('x', 1); now.setSetting('x', '2'); assert.deepEqual([now.getSetting('x'), now.allSettings()], ['2', { x: '2' }]);
  assert.throws(() => now.tx(() => { now.setSetting('x', '3'); now.setSetting('y', '3'); throw new Error('no'); })); assert.deepEqual(now.allSettings(), { x: '2' }); now.close(); const raw = new DatabaseSync(file); assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 2); raw.close();
});

// ---- 1: what is on ----
test('a program is off until .env or Settings turns it on, and what Settings says wins over .env, also after a restart', async (t) => {
  const p = programs(t), dataDir = tempDir(t), start = (more) => serve(t, { dataDir, env: { ...p.env, ...more } }), IN_ENV = { AI_SUB_PROVIDERS: 'claude,codex' };
  let a = await start({}); assert.deepEqual(toggles(await read(a)), { agy: false, claude: false, codex: false }); assert.equal((await state(a)).state, 'disabled'); // found, signed in, and still off
  a = await start(IN_ENV); assert.deepEqual(toggles(await read(a)), { agy: false, claude: true, codex: true }); assert.deepEqual(Object.keys(a.db.allSettings()), ['ai_default']); // no switch was touched
  assert.deepEqual(toggles((await save(a, { subscriptions: { claude: false, agy: true } })).body), { agy: true, claude: false, codex: true });
  a = await start(IN_ENV); assert.deepEqual(toggles(await read(a)), { agy: true, claude: false, codex: true }); // .env still names claude, and does not turn it back on
  a = await start({}); assert.deepEqual(toggles(await read(a)), { agy: true, claude: false, codex: false }); // agy stays on without .env, codex was never touched
  a = await start({ AI_PROVIDER: 'claude' }); assert.equal(toggles(await read(a)).claude, false); assert.equal((await state(a)).state, 'paused');
});

// ---- 2: who may look and change ----
test('the settings are for people who are signed in, on our own page', async (t) => {
  const a = await serve(t, { password: 'correct horse' }), all = [['GET', '/api/ai/settings'], ['POST', '/api/ai/settings'], ['POST', '/api/ai/connections/refresh']];
  for (const [m, u] of all) { const r = await a.call(m, u, m === 'POST' ? {} : undefined); assert.deepEqual([r.status, r.body.code], [401, 'auth'], `${m} ${u}`); }
  await a.call('POST', '/api/auth/login', { password: 'correct horse' }); for (const [m, u] of all) assert.equal((await a.call(m, u, m === 'POST' ? {} : undefined)).status, 200, `${m} ${u}`);
  for (const [, u] of all.slice(1)) { for (const headers of [{ Origin: 'http://evil.com' }, { 'Sec-Fetch-Site': 'cross-site' }]) assert.equal((await a.call('POST', u, { subscriptions: { claude: false } }, headers)).status, 403); const bare = await fetch(a.origin + u, { method: 'POST', headers: { Cookie: a.jar.cookie, 'Content-Type': 'application/json' }, body: '{}' }); assert.equal(bare.status, 403); }
  assert.deepEqual(a.db.allSettings(), {}); assert.equal((await a.call('POST', '/api/ai/settings', { x: 'x'.repeat(5000) })).status, 413); assert.equal((await a.call('DELETE', '/api/ai/settings')).status, 405);
});

// ---- 3: the look at the programs ----
test('the look asks nothing, tells nothing about the account, and is not repeated for 15 seconds unless somebody wants it', async (t) => {
  const p = programs(t), lines = [], a = await serve(t, { env: { ...p.env, GEMINI_API_KEY: KEY }, log: (l) => lines.push(l) }), first = await a.call('GET', '/api/ai/settings');
  assert.deepEqual(first.body.subscriptions.map((s) => [s.provider, s.connected, s.status, s.status_text, s.hint]), [['agy', true, 'connected', 'Connected (ws-gemini-teams-premium-tier)', null], ['claude', true, 'connected', 'Connected (max)', null], ['codex', true, 'connected', 'Connected (ChatGPT)', null]]);
  const checks = () => CLIS.map((c) => p[c].checks().length); assert.deepEqual(checks(), [1, 1, 1]); await read(a); await Promise.all([read(a), read(a)]); assert.deepEqual(checks(), [1, 1, 1]);
  await Promise.all([a.call('POST', '/api/ai/connections/refresh'), a.call('POST', '/api/ai/connections/refresh')]); assert.deepEqual(checks(), [2, 2, 2]); assert.deepEqual(p.asked(), [0, 0, 0]); assert.equal(a.fetchImpl.calls.length, 0);
  p.claude.play({ auth: `Logged in as ${EMAIL}` }); p.codex.play({ auth: `Logged in as ${EMAIL} with pretend` }); p.agy.play({ usage: `no json for ${EMAIL} ya29.pretend` }); const bad = await a.call('POST', '/api/ai/connections/refresh'); assert.deepEqual(bad.body.subscriptions.map((s) => [s.connected, s.status_text]), Array(3).fill([false, 'Could not be checked']));
  for (const { text } of [first, bad, await a.call('GET', '/api/state')]) for (const secret of [EMAIL, 'pretend', KEY, a.home, a.dataDir, '_BIN"', p.claude.bin, p.codex.bin, p.agy.bin]) for (const form of [secret, JSON.stringify(secret).slice(1, -1)]) assert.ok(!text.includes(form), secret);
  for (const c of CLIS) assert.ok(!JSON.stringify(p[c].log()).includes(KEY));
});
test('what is logged about a look that failed is a code and our own words, whatever the program said', async (t) => {
  const token = 'eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjF9.c2ln', leak = `/home/example-user/.auth user@example.com access_token=${token} ${token}`, secrets = ['example-user', 'user@example.com', 'eyJ', 'access_token', 'opaque'];
  const logged = async (who, play, change) => { const p = programs(t, { [who]: play }), lines = [], a = await serve(t, { env: p.env, log: (l) => lines.push(l) }); change?.(a); await read(a); for (const s of secrets) assert.ok(!lines.join('\n').includes(s), `${s} in ${lines}`); return lines; };
  for (const [who, play, line] of [['agy', { usage: leak }, 'Antigravity CLI: quota_unknown'], ['agy', { usage: leak, usageExit: 1 }, 'Antigravity CLI: quota_unknown'], ['agy', { tier: leak }, 'Antigravity CLI: auth_plan (a plan with an unusual name)'], ['agy', { tier: 'ws-paygo-standard-tier' }, 'Antigravity CLI: auth_plan (plan ws-paygo-standard-tier)'], ['claude', { auth: leak }, 'Claude CLI: auth_unknown'], ['claude', { auth: { loggedIn: true, authMethod: leak, email: leak } }, 'Claude CLI: auth_api'], ['codex', { auth: leak }, 'Codex CLI: auth_unknown'],
    ['claude', { help: leak, helpExit: 1 }, 'Claude CLI: options (exit 1, missing: --tools, --setting-sources, --safe-mode, --strict-mcp-config, --mcp-config, --permission-mode, --permission-prompts, --json-schema, --no-session-persistence, --disable-slash-commands, --effort)'], ['codex', { features: leak }, 'Codex CLI: options (exit 0, no list of features)']]) assert.deepEqual(await logged(who, play), [line]);
  assert.deepEqual(await logged('codex', {}, (a) => codexSignIn(a.home, `{"access_token":"opaque ${leak}`)), ['Codex CLI: auth_file']);
  // Something nobody thought of: an error of the system itself, with a path in its message and its stack.
  const p = programs(t), lines = [], a = await serve(t, { env: p.env, log: (l) => lines.push(l) }); rmSync(path.join(a.dataDir, 'tmp'), { recursive: true, force: true }); writeFileSync(path.join(a.dataDir, 'tmp'), ''); await read(a); assert.equal(lines.length, 3); for (const l of lines) assert.match(l, /^\w+ CLI: (?:crashed|options|quota_unknown|auth_unknown)$/); assert.ok(!lines.join().includes(a.dataDir)); rmSync(path.join(a.dataDir, 'tmp'));
});
test('each reason a program cannot be used has its own words, and none of them can be turned on', async (t) => {
  const old = (home) => codexSignIn(home, { tokens: {} }), none = (home) => rmSync(path.join(home, 'auth.json')), open = (home) => chmodSync(path.join(home, 'auth.json'), 0o644);
  for (const [who, play, words, change] of [['claude', { auth: { loggedIn: false } }, 'Not signed in'], ['claude', { auth: { loggedIn: true, authMethod: 'apiKey' } }, 'API-key login blocked'], ['claude', { help: '' }, 'Needs an update'], ['codex', {}, 'Token expiring', old], ['codex', {}, 'Not signed in', none], ...(WINDOWS ? [] : [['codex', {}, 'Could not be checked', open]]), ['codex', { auth: 'Logged in using an API key' }, 'API-key login blocked'], ['agy', { tier: 'ws-paygo-standard-tier' }, 'Plan not accepted'], ['agy', { usage: usage() }, 'Could not be checked']]) {
    const p = programs(t, { [who]: play }), a = await serve(t, { env: p.env }); change?.(a.home); const s = (await read(a)).subscriptions.find((x) => x.provider === who); assert.deepEqual([s.connected, s.status_text], [false, words], JSON.stringify(play)); assert.ok(s.hint);
    const r = await save(a, { subscriptions: { [who]: true } }); assert.deepEqual([r.status, r.body.code, r.body.error], [400, 'not_connected', s.hint]); assert.deepEqual(a.db.allSettings(), {}); assert.deepEqual(p.asked(), [0, 0, 0]);
  }
  const gone = await serve(t); assert.deepEqual((await read(gone)).subscriptions.map((s) => s.status_text), Array(3).fill('Not installed')); const typo = await serve(t, { env: { CLAUDE_BIN: 'a b' } }), claude = (await read(typo)).subscriptions[1]; assert.equal(claude.status_text, 'Check .env'); assert.match(claude.hint, /CLAUDE_BIN/);
});
test('agy that cannot list its models has none on offer, and nothing takes their place', async (t) => {
  const p = programs(t, { agy: { models: undefined } }), a = await serve(t, { env: { ...p.env, AI_PROVIDER: 'agy', AI_MODEL: 'Gemini Helium (High)' } }), c = await a.readyCard(); await read(a);
  const ai = await state(a); assert.ok(['paused', 'checking'].includes(ai.state)); assert.deepEqual(ai.routes[0].models, []); for (const body of [{}, { provider: 'agy' }, { provider: 'agy', model: 'Gemini Helium (High)' }]) { const r = await a.evaluate(c.id, body); assert.deepEqual([r.status, r.body.code], [body.provider ? 400 : 503, 'not_connected']); } assert.deepEqual(p.asked(), [0, 0, 0]);
  p.agy.play({ models: [{ name: 'Gemini Neon (XHigh)', modelId: 'gemini-neon-xhigh' }] }); await a.call('POST', '/api/ai/connections/refresh'); const now = await state(a); assert.deepEqual([now.state, now.routes[0].models.map((m) => m.id)], ['paused', ['Gemini Neon (XHigh)']]); assert.match(now.error, /does not offer the model "Gemini Helium \(High\)"/); // what .env asks for is not swapped for something else
  assert.equal((await run(a, c, { provider: 'agy', model: 'Gemini Neon (XHigh)' })).status, 'done');
});

// ---- 4: several at once ----
test('subscriptions and keys side by side: switched from run to run, without a restart, each written down as what it was', async (t) => {
  const p = programs(t), a = await serve(t, { env: { ...p.env, AI_API_PROVIDERS: 'gemini,openai', GEMINI_API_KEY: KEY, OPENAI_API_KEY: KEY }, fetchImpl: fakeFetch((url) => (url.includes('google') ? geminiReply() : chatReply())) }), c = await a.readyCard();
  assert.equal((await save(a, { subscriptions: { agy: true, claude: true, codex: true } })).status, 200); const { ai } = await read(a); assert.deepEqual([ai.provider, ai.routes.map((r) => [r.provider, r.billing, r.state])], ['gemini', [['gemini', 'api', 'ready'], ['openai', 'api', 'ready'], ...CLIS.map((x) => [x, 'subscription', 'ready'])]]);
  for (const [provider, model, effort] of [['claude', 'opus', 'max'], ['openai', 'gpt-6.2-sol', 'xhigh'], ['agy', 'Gemini Neon (Medium)', null], ['codex', 'gpt-6-astra', 'ultra'], ['gemini', 'gemini-3.8-flash', 'low'], ['claude', 'haiku', null]]) {
    const e = await run(a, c, { provider, model, effort }); assert.deepEqual([e.status, e.provider, e.model, e.effort], ['done', provider, model, effort], e.error);
    const saved = JSON.parse(a.db.get('SELECT snapshot_json FROM evaluations WHERE id = ?', e.id).snapshot_json).ai; assert.deepEqual([saved.mode, saved.provider, saved.model, saved.effort], [CLIS.includes(provider) ? 'subscription' : 'api', provider, model, effort]);
  }
  assert.deepEqual([p.asked(), a.fetchImpl.calls.length, a.db.get('SELECT count(*) n FROM spend_events').n], [[1, 2, 1], 2, 2]);
});

// ---- 5: the usual ones ----
test('what is left out is filled in: the default route, its model and its effort, or those of the provider that was named', async (t) => {
  const p = programs(t), a = await serve(t, { env: { ...p.env, GEMINI_API_KEY: KEY } }), c = await a.readyCard(), got = async (body) => { const e = await run(a, c, body); return [e.provider, e.model, e.effort]; };
  assert.deepEqual(await got(), ['gemini', 'gemini-3.5-flash-lite', 'default']); await save(a, { subscriptions: { claude: true }, default: { provider: 'claude', model: 'opus', effort: 'low' } });
  assert.deepEqual(await got(), ['claude', 'opus', 'low']); assert.deepEqual(await got({ model: 'sonnet' }), ['claude', 'sonnet', 'high']); assert.deepEqual(await got({ model: 'haiku' }), ['claude', 'haiku', null]); assert.deepEqual(await got({ provider: 'gemini' }), ['gemini', 'gemini-3.5-flash-lite', 'default']);
  const args = p.claude.runs().map((r) => r.args); assert.deepEqual(args.map((x) => (x.includes('--effort') ? x[x.indexOf('--effort') + 1] : null)), ['low', 'high', null]);
});

test('"default" as the effort, from .env or picked, leaves it out of what claude and codex are started with', async (t) => {
  const flags = (cli) => cli.runs().map(({ args }) => args.filter((x) => x === '--effort' || x.startsWith('model_reasoning_effort')));
  for (const [who, name, usual] of [['claude', 'CLAUDE_EFFORT', ['--effort']], ['codex', 'CODEX_EFFORT', ['model_reasoning_effort="medium"']]]) {
    for (const env of [{ AI_EFFORT: 'default' }, { [name]: 'default' }]) { const p = programs(t), a = await serve(t, { env: { ...p.env, AI_PROVIDER: who, ...env } }), c = await a.readyCard(), e = await run(a, c); assert.deepEqual([e.status, e.effort, flags(p[who])], ['done', 'default', [[]]], `${who} ${JSON.stringify(env)}`); }
    const p = programs(t), a = await serve(t, { env: { ...p.env, AI_PROVIDER: who } }), c = await a.readyCard(); await run(a, c); assert.equal((await run(a, c, { effort: 'default' })).effort, 'default'); assert.deepEqual(flags(p[who]), [usual, []]);
  }
});

test('a model that .env adds runs with the efforts it is known for, or that .env gives it, and with no other', async (t) => {
  const go = async (env) => { const p = programs(t), a = await serve(t, { env: { ...p.env, ...env } }), c = await a.readyCard(); await read(a); return { p, a, c, refused: async (effort) => { const r = await a.evaluate(c.id, { effort }); return [r.status, r.body.code]; } }; }, sent = (cli) => cli.runs().map(({ args }) => args.slice(args.indexOf('--model'))), NO = [400, 'bad_effort'];
  const full = await go({ AI_PROVIDER: 'claude', AI_MODEL: 'claude-sonnet-4-6', AI_EFFORT: 'high' }); await run(full.a, full.c); await run(full.a, full.c, { effort: 'max' }); assert.deepEqual(sent(full.p.claude), [['--model', 'claude-sonnet-4-6', '--effort', 'high'], ['--model', 'claude-sonnet-4-6', '--effort', 'max']]); assert.deepEqual(await full.refused('xhigh'), NO);
  for (const name of ['AI_CUSTOM_EFFORTS', 'CLAUDE_CUSTOM_EFFORTS']) { const own = await go({ AI_PROVIDER: 'claude', AI_MODEL: 'mine', [name]: 'low, max' }); await run(own.a, own.c); await run(own.a, own.c, { effort: 'max' }); assert.deepEqual(sent(own.p.claude), [['--model', 'mine'], ['--model', 'mine', '--effort', 'max']]); assert.deepEqual(await own.refused('high'), NO); }
  const none = await go({ AI_PROVIDER: 'claude', AI_MODEL: 'mine' }); assert.deepEqual(await none.refused('high'), NO); assert.deepEqual(none.p.asked(), [0, 0, 0]);
});
test('AI_MODEL, AI_MODELS and AI_EFFORT reach a program that only Settings turned on, and leave the other two alone', async (t) => {
  const offer = (ai) => Object.fromEntries(ai.routes.map((r) => [r.provider, [r.state, r.model, r.effort, r.models.map((m) => m.id).join()]])), AGY = ['ready', 'Gemini Helium (High)', null, 'Gemini Helium (High),Gemini Neon (Medium)'], CODEX = ['ready', 'gpt-6-astra', 'medium', 'gpt-6-astra,gpt-5.6-luna'], CLAUDE = ['ready', 'sonnet', 'high', 'sonnet,opus,haiku'];
  const start = async (env, order) => { const p = programs(t), a = await serve(t, { env: { ...p.env, ...env } }); assert.ok((await read(a)).subscriptions.every((s) => s.connected && !s.enabled)); for (const x of order) { const r = await save(a, { subscriptions: { [x]: true } }); assert.equal(r.status, 200, r.text); } const s = await read(a); assert.ok(s.subscriptions.every((x) => x.connected && x.hint === null)); return { p, a, ai: s.ai, offer: offer(s.ai) }; };
  const shared = { AI_MODEL: 'opus', AI_MODELS: 'custom-claude' }, one = await start(shared, ['claude']), c = await one.a.readyCard(); assert.deepEqual([one.ai.provider, one.offer], ['claude', { claude: ['ready', 'opus', 'high', 'opus,sonnet,haiku,custom-claude'] }]);
  assert.deepEqual([(await run(one.a, c)).model, (await run(one.a, c, { model: 'custom-claude' })).model], ['opus', 'custom-claude']);
  for (const order of [['claude', 'codex', 'agy'], ['agy', 'codex', 'claude']]) for (const [AI_EFFORT, effort] of [['max', 'max'], ['default', 'default'], ['', 'high']]) assert.deepEqual((await start({ ...shared, AI_EFFORT }, order)).offer, { agy: AGY, claude: ['ready', 'opus', effort, 'opus,sonnet,haiku,custom-claude'], codex: CODEX }, `${order} ${AI_EFFORT}`); // whoever was first
  assert.deepEqual((await start({ ...shared, AI_EFFORT: 'max', CLAUDE_MODEL: 'sonnet', CLAUDE_MODELS: 'mine', CLAUDE_EFFORT: 'low' }, ['claude'])).offer.claude, ['ready', 'sonnet', 'low', 'sonnet,opus,haiku,mine']); // its own settings win
  for (const env of [{ AI_MODEL: 'haiku', AI_EFFORT: 'high' }, { AI_MODEL: 'opus', CLAUDE_MODEL: 'haiku', CLAUDE_EFFORT: 'high' }]) { // an effort that its model does not take: it cannot be turned on, and nothing is asked
    const p = programs(t), a = await serve(t, { env: { ...p.env, ...env } }), r = await save(a, { subscriptions: { claude: true } }); assert.deepEqual([r.status, r.body.code], [400, 'not_connected']); assert.match(r.body.error, /^(AI|CLAUDE)_EFFORT in \.env asks for the effort "high", which the model haiku /); assert.equal(p.claude.runs().length, 0);
  }
  assert.deepEqual((await start({ AI_MODEL: 'gemini-neon-medium' }, CLIS)).offer, { agy: ['ready', 'Gemini Neon (Medium)', null, 'Gemini Neon (Medium),Gemini Helium (High)'], claude: CLAUDE, codex: CODEX }); assert.deepEqual((await start({ AI_MODEL: 'gemini-3.8-flash' }, ['agy'])).offer.agy, AGY); // one that agy does not have
  assert.deepEqual((await start({ AI_MODEL: 'gpt-5.6-luna', AI_EFFORT: 'xhigh' }, CLIS)).offer, { agy: AGY, claude: CLAUDE, codex: ['ready', 'gpt-5.6-luna', 'xhigh', 'gpt-5.6-luna,gpt-6-astra'] });
  // Names that say nothing go to the default in Settings, and to nobody else.
  assert.deepEqual((await start({ AI_MODEL: 'mine' }, ['claude', 'codex', 'agy'])).offer, { agy: AGY, claude: ['ready', 'mine', 'default', 'mine,sonnet,opus,haiku'], codex: CODEX }); assert.deepEqual((await start({ AI_MODEL: 'mine' }, ['agy', 'claude'])).offer, { agy: AGY, claude: CLAUDE }); assert.deepEqual((await start({ AI_EFFORT: 'max' }, ['codex', 'claude'])).offer, { claude: CLAUDE, codex: ['ready', 'gpt-6-astra', 'max', CODEX[3]] });
  // With a provider in .env they are about that one, as always.
  assert.deepEqual((await start({ GEMINI_API_KEY: KEY, AI_MODEL: 'gemini-3.8-flash', CLAUDE_MODEL: 'opus' }, ['claude'])).offer.claude, ['ready', 'opus', 'high', 'opus,sonnet,haiku']);
});
test('an AI_EFFORT that does not fit stops a program from being turned on or made the default in Settings, and nothing of that is kept', async (t) => {
  const serving = async (env) => { const p = programs(t), a = await serve(t, { env: { ...p.env, ...env } }); return { p, a, refused: async (body, words) => { await read(a); const before = a.db.allSettings(), r = await save(a, body); assert.equal(r.status, 400, r.text); assert.match(r.body.error, words); assert.deepEqual([a.db.allSettings(), p.asked()], [before, [0, 0, 0]]); } }; }, on = (x) => ({ subscriptions: { [x]: true } });
  for (const [who, env, words] of [['agy', { AI_MODEL: 'Gemini Neon (High)', AI_EFFORT: 'not-a-level' }, /^AI_EFFORT in \.env has an effort that the configured model \(Antigravity CLI\) does not take/], ['agy', { AI_MODEL: 'gemini-3.8-flash', AI_EFFORT: 'high' }, /^AI_EFFORT .*part of its name/], ['agy', { AI_EFFORT: 'high' }, /^AI_EFFORT .*part of its name/],
    ['claude', { CLAUDE_MODEL: 'haiku', AI_EFFORT: 'high' }, /^AI_EFFORT in \.env asks for the effort "high", which the model haiku \(Claude CLI\) does not take/], ['claude', { AI_MODEL: 'mine', AI_EFFORT: 'max' }, /^AI_EFFORT .*the configured model/], ['claude', { AI_MODELS: 'custom-claude', AI_EFFORT: 'ultra' }, /^AI_EFFORT .*the model sonnet/], ['codex', { CODEX_MODEL: 'gpt-5.6-luna', AI_EFFORT: 'ultra' }, /^AI_EFFORT .*the model gpt-5\.6-luna/]]) {
    const x = await serving(env); await x.refused(on(who), words); await x.refused({ ...on(who), default: { provider: who } }, words); assert.deepEqual([(await state(x.a)).routes, toggles(await read(x.a))[who]], [[], false]);
    const { AI_EFFORT, ...rest } = env, fine = await serving(rest); assert.equal((await save(fine.a, on(who))).status, 200, who); assert.equal((await state(fine.a)).state, 'ready'); // the effort was the only thing wrong
  }
  // It is about the default. One that is on next to it has its own settings, until it is made the default itself.
  const { a, refused } = await serving({ AI_EFFORT: 'max', CLAUDE_MODEL: 'haiku' }); for (const x of ['codex', 'claude', 'agy']) assert.equal((await save(a, on(x))).status, 200, x);
  for (const provider of ['claude', 'agy']) await refused({ default: { provider } }, /^AI_EFFORT in /); const s = await state(a); assert.deepEqual([s.state, s.provider, s.effort], ['ready', 'codex', 'max']);
  // Kept by an earlier version: paused now, and it says why.
  const dataDir = tempDir(t), p = programs(t), old = await serve(t, { dataDir, env: p.env }); assert.equal((await save(old, on('claude'))).status, 200);
  const b = await serve(t, { dataDir, env: { ...p.env, CLAUDE_MODEL: 'haiku', AI_EFFORT: 'high' } }), c = await b.readyCard(), later = await state(b); assert.deepEqual([later.state, later.provider], ['invalid', 'claude']); assert.match(later.error, /^AI_EFFORT in /); assert.equal((await b.evaluate(c.id)).status, 503); assert.deepEqual(p.asked(), [0, 0, 0]);
});
test('a key that was pasted into a model setting never reaches the browser', async (t) => {
  const PASTED = 'sk-synthetic-pasted-0123456789', clean = async (a, subs = []) => { for (const x of subs) { const r = await save(a, { subscriptions: { [x]: true } }); assert.doesNotMatch(r.text, /pasted/i); } const c = await a.readyCard(); for (const r of [await a.call('GET', '/api/state'), await a.call('GET', '/api/ai/settings'), await a.call('POST', '/api/ai/connections/refresh', {}), await a.evaluate(c.id)]) assert.doesNotMatch(r.text, /pasted/i); };
  for (const AI_EFFORT of ['high', '']) {
    for (const env of [{ GEMINI_API_KEY: PASTED }, { OPENAI_API_KEY: 'pasted-of-no-known-form', AI_MODEL: 'pasted-of-no-known-form' }, { ANTHROPIC_API_KEY: KEY }, { AI_BASE_URL: 'http://127.0.0.1:1/v1' }, { AI_PROVIDER: 'claude' }, { AI_PROVIDER: 'codex' }, { AI_PROVIDER: 'agy' }]) { const p = programs(t), a = await serve(t, { env: { ...p.env, AI_MODEL: PASTED, AI_EFFORT, ...env } }); await clean(a); assert.equal((await state(a)).state, 'invalid'); assert.deepEqual([a.fetchImpl.calls.length, p.asked()], [0, [0, 0, 0]]); }
    for (const env of [{ AI_MODEL: PASTED }, { AI_MODELS: PASTED }, { CLAUDE_MODEL: PASTED, CODEX_MODEL: PASTED, AGY_MODEL: PASTED }]) { const p = programs(t); await clean(await serve(t, { env: { ...p.env, ...env, AI_EFFORT } }), CLIS); }
  }
  const p = programs(t); await clean(await serve(t, { env: { ...p.env, GEMINI_API_KEY: KEY, AI_MODEL: 'unknown-form-pasted', AI_EFFORT: 'high' } })); // not seen to be a key, and still not repeated
});
test('a key that an earlier version saved as a model stays saved and is never shown, whatever became of its provider', async (t) => {
  const PASTED = 'sk-synthetic-pasted-0123456789', ODD = 'unheard-of-pasted', GEMINI = { GEMINI_API_KEY: KEY };
  for (const [provider, model, env, states] of [['gemini', PASTED, { ...GEMINI, AI_MODEL: PASTED }, ['invalid']], ['gemini', PASTED, GEMINI, ['paused']], ['gemini', ODD, GEMINI, ['paused']], ['gemini', 'pasted-and-set-as-key', { GEMINI_API_KEY: 'pasted-and-set-as-key' }, ['paused']], ['gemini', PASTED, { ...GEMINI, OPENAI_API_KEY: KEY, AI_PROVIDER: 'openai' }, ['paused']], ['gemini', PASTED, {}, ['paused']],
    ['claude', PASTED, { AI_SUB_PROVIDERS: 'claude' }, ['paused']], ['claude', PASTED, { ...GEMINI, AI_MODEL: PASTED }, ['paused']], ['codex', ODD, { AI_SUB_PROVIDERS: 'codex' }, ['paused']], ['agy', ODD, { AI_SUB_PROVIDERS: 'agy' }, ['paused']], ['agy', PASTED, {}, ['paused']]]) {
    const dataDir = tempDir(t), p = programs(t), old = await serve(t, { dataDir, env: p.env }), c = await old.readyCard(), saved = JSON.stringify({ provider, model, effort: 'default' }); old.db.setSetting('ai_default', saved); old.db.setSetting('ai_api_models:gemini', JSON.stringify([PASTED, 'mine']));
    const a = await serve(t, { dataDir, env: { ...p.env, ...env } }), first = await a.call('GET', '/api/state'), settings = await a.call('GET', '/api/ai/settings'), after = await a.call('GET', '/api/state'), why = `${provider} ${model} ${Object.keys(env)}`;
    for (const r of [first, settings, after, await a.evaluate(c.id), await a.evaluate(c.id, { provider, model }), await a.call('GET', `/api/cards/${c.id}`)]) assert.doesNotMatch(r.text, /pasted/i, why);
    const { ai } = after.body; assert.deepEqual([states.includes(ai.state), ai.provider, ai.model], [true, provider, ai.state === 'invalid' ? ai.model : null], why); assert.equal(a.db.getSetting('ai_default'), saved); assert.deepEqual([a.fetchImpl.calls.length, p.asked()], [0, [0, 0, 0]]); // the choice is kept, and nobody else is asked
    const words = statusHtml({ ai, budget: { spent_usd: 0, limit_usd: 10 } }, String); assert.doesNotMatch(words, /pasted/i); assert.match(words, /class="ai (paused|invalid)"/);
  }
  // A run from then is still in the history, without the key.
  const a = await serve(t), c = await a.readyCard(), e = await run(a, c); a.db.update('evaluations', e.id, { model: PASTED }); const r = await a.call('GET', `/api/cards/${c.id}`); assert.equal(r.body.evaluations[0].model, '[hidden]'); assert.doesNotMatch(r.text, /pasted/);
  for (const add of [PASTED, KEY]) for (const provider of ['openai', 'openai-compatible']) { const b = await serve(t, { env: { OPENAI_API_KEY: 'k', AI_BASE_URL: 'http://127.0.0.1:1/v1', COMPATIBLE_MODEL: 'own', AI_API_PROVIDERS: 'openai,local', AI_API_KEY: KEY } }), x = await save(b, { api_models: { [provider]: { add } } }); assert.equal(x.status, 400); assert.ok(!x.text.includes(add)); assert.equal(b.db.getSetting(`ai_api_models:${provider}`), undefined); }
});
test('a model in .env that a connected agy does not have: paused, and its name is not repeated, by the server or the page', async (t) => {
  for (const env of [{ AI_PROVIDER: 'agy', AI_MODEL: 'unheard-of-pasted' }, { AI_SUB_PROVIDERS: 'agy', AGY_MODEL: 'unheard-of-pasted', AI_EFFORT: '' }]) {
    const p = programs(t), a = await serve(t, { env: { ...p.env, ...env } }), c = await a.readyCard(), early = await a.call('GET', '/api/state'), settings = await a.call('GET', '/api/ai/settings'), { ai } = settings.body;
    assert.equal(settings.body.subscriptions.find((s) => s.provider === 'agy').connected, true); assert.deepEqual([ai.state, ai.provider, ai.model, ai.routes[0].model], ['paused', 'agy', null, null]); assert.match(ai.error, /^Antigravity CLI does not offer the chosen model\. Pick another one, or check the model names in \.env\.$/); assert.ok(ai.routes[0].models.length);
    for (const r of [early, settings, await a.call('POST', '/api/ai/connections/refresh', {}), await a.evaluate(c.id), await a.evaluate(c.id, { provider: 'agy' })]) assert.doesNotMatch(r.text, /pasted/); assert.deepEqual(p.asked(), [0, 0, 0]);
    for (const saved of [{}, { provider: 'agy' }, { provider: 'agy', model: 'unheard-of-pasted' }]) { const pick = pickRoute(ai, saved); assert.deepEqual([pick.ready, pick.model, pick.error], [false, null, 'Antigravity CLI does not offer the chosen model. Pick another one.']); assert.doesNotMatch(statusHtml({ ai, budget: {} }, String, saved), /pasted/); }
    assert.equal((await run(a, c, { provider: 'agy', model: ai.routes[0].models[0].id })).status, 'done'); // one that it has, picked by somebody
  }
});

// ---- 6: what is refused ----
test('a route that is off, unknown or not on offer is refused with 400, before anything is written down or sent', async (t) => {
  const p = programs(t), a = await serve(t, { env: { ...p.env, GEMINI_API_KEY: KEY, OPENAI_API_KEY: '', AI_SUB_PROVIDERS: 'codex', AI_PROVIDER: 'gemini' } }), c = await a.readyCard();
  for (const [body, code] of [[{ provider: 'claude' }, 'provider_off'], [{ provider: 'claude', model: 'opus', effort: 'low' }, 'provider_off'], [{ provider: 'openai' }, 'provider_off'], [{ provider: 'grok' }, 'provider_off'], [{ provider: 'constructor' }, 'provider_off'], [{ provider: '__proto__' }, 'provider_off'], [{ provider: 5 }, 'provider_off'], [{ provider: ['codex'] }, 'provider_off'], [{ provider: {} }, 'provider_off'],
    [{ provider: 'codex', model: 'gemini-3.8-flash' }, 'bad_model'], [{ provider: 'codex', model: '--flag' }, 'bad_model'], [{ model: 'gpt-6-astra' }, 'bad_model'], [{ provider: 'codex', model: 'gpt-5.6-luna', effort: 'ultra' }, 'bad_effort'], [{ provider: 'codex', effort: 'minimal' }, 'bad_effort'], [{ provider: 'codex', effort: 'low"' }, 'bad_effort'], [{ provider: 'codex', effort: ['low'] }, 'bad_effort'], [{ model: 'gemini-3.8-flash', effort: 'minimal' }, 'bad_effort'], [{ effort: 'max' }, 'bad_effort']]) { const r = await a.evaluate(c.id, body); assert.deepEqual([r.status, r.body.code], [400, code], JSON.stringify(body)); }
  assert.deepEqual([(await a.card(c.id)).evaluations, a.db.get('SELECT count(*) n FROM jobs').n, a.fetchImpl.calls.length, p.asked()], [[], 0, 0, [0, 0, 0]]);
  for (const body of [{ nope: 1 }, { subscriptions: { gemini: true } }, { subscriptions: { claude: 'yes' } }, { subscriptions: { claude: null } }, { subscriptions: [] }, { subscriptions: null }, { subscriptions: 'claude' }, { default: null }, { default: 'claude' }, { default: {} }, { default: { provider: 5 } }, { default: { model: 'opus' } }, { default: { provider: 'claude' } }, { default: { provider: 'codex', model: 'x' } }, { default: { provider: 'codex', effort: 'x' } }, { subscriptions: { codex: false }, default: { provider: 'codex' } }]) assert.equal((await save(a, body)).status, 400, JSON.stringify(body));
  assert.deepEqual(a.db.allSettings(), {}); // the last one was turned away as a whole
});

// ---- 7: nobody else is asked, or billed, instead ----
test('a default that is turned off, signed out or gone from .env pauses the app, and a key that is there is never used instead', async (t) => {
  const p = programs(t), dataDir = tempDir(t), env = { ...p.env, AI_API_PROVIDERS: 'gemini', GEMINI_API_KEY: KEY }, a = await serve(t, { dataDir, env }), c = await a.readyCard(); await save(a, { subscriptions: { claude: true, codex: true }, default: { provider: 'claude', model: 'opus', effort: 'max' } }); assert.equal((await run(a, c)).provider, 'claude');
  const paused = async (b, provider, words) => { const ai = await state(b); assert.deepEqual([ai.state, ai.provider], ['paused', provider]); assert.match(ai.error, words); const r = await b.evaluate(c.id); assert.equal(r.status, 503); assert.match(r.body.error, words); const named = await b.evaluate(c.id, { provider }); assert.equal(named.status, 400); assert.equal(b.fetchImpl.calls.length, 0); };
  await save(a, { subscriptions: { claude: false } }); await paused(a, 'claude', /turned off/); assert.deepEqual((await state(a)).routes.map((r) => r.provider), ['gemini', 'codex']); assert.equal(p.codex.asked(), 0);
  const again = await serve(t, { dataDir, env }); await paused(again, 'claude', /turned off/);
  await save(again, { subscriptions: { claude: true } }); assert.equal((await state(again)).state, 'ready'); p.claude.play({ auth: { loggedIn: false } }); await again.call('POST', '/api/ai/connections/refresh'); const out = await again.evaluate(c.id); assert.deepEqual([out.status, out.body.code], [503, 'not_connected']); assert.equal(again.fetchImpl.calls.length, 0);
  // A key as the default, and then the key goes: the other key does not step in.
  const other = tempDir(t), both = { AI_API_PROVIDERS: 'gemini,openai', GEMINI_API_KEY: KEY, OPENAI_API_KEY: KEY }, k = await serve(t, { dataDir: other, env: both }), d = await k.readyCard(); await save(k, { default: { provider: 'openai', model: 'gpt-6-luna', effort: 'low' } }); assert.equal((await state(k)).effort, 'low');
  const left = await serve(t, { dataDir: other, env: { GEMINI_API_KEY: KEY } }), ai = await state(left); assert.deepEqual([ai.state, ai.provider], ['paused', 'openai']); assert.match(ai.error, /not set up in \.env\./); assert.equal((await left.evaluate(d.id)).status, 503); assert.equal(left.fetchImpl.calls.length, 0); assert.equal((await left.evaluate(d.id, { provider: 'gemini' })).status, 202); // only when somebody says so
});
test('a default from .env that was turned off stays the default when .env stops naming it, so a key that is left is not billed', async (t) => {
  for (const named of [{ AI_SUB_PROVIDERS: 'claude' }, { AI_PROVIDER: 'claude', AI_API_PROVIDERS: 'gemini' }]) {
    const p = programs(t), dataDir = tempDir(t), a = await serve(t, { dataDir, env: { ...p.env, GEMINI_API_KEY: KEY, ...named } }), c = await a.readyCard(); await save(a, { subscriptions: { codex: true } }); assert.equal((await state(a)).provider, 'claude');
    await save(a, { subscriptions: { claude: false } }); const b = await serve(t, { dataDir, env: { ...p.env, GEMINI_API_KEY: KEY } }), ai = await state(b); assert.deepEqual([ai.state, ai.provider, ai.routes.map((r) => r.provider)], ['paused', 'claude', ['gemini', 'codex']]);
    await assert.rejects(b.routes.pick(), { status: 503, code: 'provider_off' }); assert.equal((await b.evaluate(c.id)).status, 503); assert.deepEqual([b.fetchImpl.calls.length, b.db.get('SELECT count(*) n FROM spend_events').n, p.asked()], [0, 0, [0, 0, 0]]);
    await save(b, { subscriptions: { claude: true } }); assert.equal((await run(b, c)).provider, 'claude'); // and it is there again once it is back on
  }
});
test('a program that .env made the default stays it over a restart without its name there, although nobody ever opened Settings', async (t) => {
  const p = programs(t), key = { ...p.env, GEMINI_API_KEY: KEY }, on = async (dataDir, env, broken) => { const b = await serve(t, { dataDir, env }); if (broken) b.db.setSetting('ai_default', broken); return b; }, who = async (b) => { const { state: s, provider } = await state(b); return [s === 'checking' ? 'ready' : s, provider]; };
  for (const before of [{ AI_SUB_PROVIDERS: 'claude' }, { AI_PROVIDER: 'claude' }, { AI_SUB_PROVIDERS: 'claude,codex' }]) {
    const dataDir = tempDir(t); await on(dataDir, { ...key, ...before }); const b = await on(dataDir, key), c = await b.readyCard(); assert.deepEqual(await who(b), ['paused', 'claude']); await assert.rejects(b.routes.pick(), { status: 503, code: 'provider_off' }); assert.equal((await b.evaluate(c.id)).status, 503); assert.deepEqual([b.fetchImpl.calls.length, b.db.get('SELECT count(*) n FROM spend_events').n, p.asked()], [0, 0, [0, 0, 0]]);
    assert.deepEqual(await who(await on(dataDir, { ...key, AI_SUB_PROVIDERS: 'codex' })), ['paused', 'claude']); // nor another program
    const typo = await state(await on(dataDir, { ...key, AI_PROVIDER: 'cluade' })); assert.deepEqual([typo.state, typo.provider], ['paused', 'claude']); assert.match(typo.error, /^AI_PROVIDER in \.env/);
    const asked = tempDir(t); await on(asked, { ...key, ...before }); assert.deepEqual(await who(await on(asked, { ...key, AI_MODE: 'api' })), ['ready', 'gemini']);
    assert.deepEqual(await who(await on(dataDir, { ...key, AI_PROVIDER: 'gemini' })), ['ready', 'gemini']); assert.deepEqual(await who(await on(dataDir, key)), ['ready', 'gemini']); // somebody said so
  }
  // What cannot be read counts as nothing, and is written anew.
  const odd = tempDir(t); await on(odd, key, '{'); assert.deepEqual(await who(await on(odd, { ...key, AI_SUB_PROVIDERS: 'claude' })), ['ready', 'claude']); assert.deepEqual(await who(await on(odd, key)), ['paused', 'claude']);
  // A default saved in Settings is never replaced, not even by AI_PROVIDER.
  const kept = tempDir(t), a = await on(kept, { ...key, AI_SUB_PROVIDERS: 'claude' }); await save(a, { default: { provider: 'gemini' } }); assert.deepEqual(await who(await on(kept, { ...key, AI_PROVIDER: 'claude', AI_API_PROVIDERS: 'gemini' })), ['ready', 'gemini']);
  // From one key to another: both are paid for by use, and .env has only the one.
  const keys = tempDir(t); await on(keys, key); const swapped = await on(keys, { ...p.env, OPENAI_API_KEY: KEY }); assert.deepEqual(await who(swapped), ['ready', 'openai']); assert.deepEqual(swapped.db.allSettings(), {});
});
test('AI_MODE=api that comes to no API provider leaves the app without a default, and no subscription steps in', async (t) => {
  for (const keys of [{}, { ANTHROPIC_API_KEY: KEY, OPENAI_API_KEY: KEY }]) {
    const p = programs(t), dataDir = tempDir(t), subs = { ...p.env, AI_SUB_PROVIDERS: 'claude' }, first = await serve(t, { dataDir, env: subs }); await save(first, { subscriptions: { claude: true } }); assert.equal((await state(first)).provider, 'claude'); // written down from .env, and turned on by hand
    const a = await serve(t, { dataDir, env: { ...subs, ...keys, AI_MODE: 'api' } }), c = await a.readyCard(), nobody = async () => { const ai = await state(a), r = await a.evaluate(c.id); assert.deepEqual([ai.state, ai.provider, r.status, r.body.code], ['invalid', null, 503, 'not_configured']); };
    await nobody(); assert.equal((await save(a, { subscriptions: { codex: true } })).status, 200); await nobody(); assert.deepEqual([p.asked(), a.fetchImpl.calls.length], [[0, 0, 0], 0]); // a switch does not make a default here
    await save(a, { default: { provider: 'claude' } }); assert.equal((await run(a, c)).provider, 'claude'); // somebody who says so does
  }
});
test('the first program turned on becomes the default for good, when there was none', async (t) => {
  const p = programs(t), a = await serve(t, { env: p.env }), c = await a.readyCard(); await save(a, { subscriptions: { codex: true } }); assert.deepEqual([(await state(a)).provider, (await run(a, c)).provider], ['codex', 'codex']); await save(a, { subscriptions: { claude: true } }); assert.equal((await state(a)).provider, 'codex');
  await save(a, { subscriptions: { codex: false } }); const ai = await state(a); assert.deepEqual([ai.state, ai.provider], ['paused', 'codex']); assert.equal((await a.evaluate(c.id)).status, 503); assert.equal(p.claude.asked(), 0); // claude is on, and is not picked by itself
  const key = await serve(t, { env: { ...p.env, GEMINI_API_KEY: KEY } }); await save(key, { subscriptions: { claude: true } }); assert.equal((await state(key)).provider, 'gemini'); // a default that .env set stays
});
test('a waiting run whose program is turned off meanwhile fails, and goes nowhere else', async (t) => {
  const p = programs(t), dataDir = tempDir(t), env = { ...p.env, GEMINI_API_KEY: KEY }, a = await serve(t, { dataDir, env }), c = await a.readyCard(); await save(a, { subscriptions: { claude: true } }); await a.queue.close(); assert.equal((await a.evaluate(c.id, { provider: 'claude', model: 'opus', effort: 'max' })).status, 202); await save(a, { subscriptions: { claude: false } });
  const b = await serve(t, { dataDir, env }); await b.settle(); const e = await last(b, c); assert.equal(e.status, 'failed'); assert.match(e.error, /provider settings changed/); assert.deepEqual([p.asked(), b.fetchImpl.calls.length], [[0, 0, 0], 0]);
  await save(b, { subscriptions: { claude: true } }); await b.queue.close(); await b.evaluate(c.id, { provider: 'claude', model: 'opus', effort: 'max' }); await save(b, { default: { provider: 'gemini' } }); const d = await serve(t, { dataDir, env }); await d.settle(); assert.deepEqual([(await last(d, c)).status, p.claude.runs()[0].args.slice(-4)], ['done', ['--model', 'opus', '--effort', 'max']]); // another default changes nothing about it
});
// ---- 8: a run never relies on an older look ----
test('a run checks the sign-in again, whatever Settings last saw', async (t) => {
  const p = programs(t), a = await serve(t, { env: { ...p.env, GEMINI_API_KEY: KEY } }), c = await a.readyCard(); await save(a, { subscriptions: { claude: true, codex: true, agy: true } });
  p.claude.play({ auth: { loggedIn: true, authMethod: 'apiKey' } }); p.agy.play({ tier: 'ws-paygo-standard-tier' }); codexSignIn(a.home, { auth_mode: 'apikey', OPENAI_API_KEY: 'pretend' });
  for (const provider of CLIS) { const e = await run(a, c, { provider }); assert.equal(e.status, 'failed'); assert.match(e.error, /othing was sent/); } assert.deepEqual([p.asked(), a.fetchImpl.calls.length], [[0, 0, 0], 0]);
});

// ---- 9: changes at the same time ----
test('changes at the same time do not undo each other, and one that is half wrong changes nothing', async (t) => {
  const p = programs(t), a = await serve(t, { env: { ...p.env, GEMINI_API_KEY: KEY } }); const all = await Promise.all([...CLIS.map((x) => save(a, { subscriptions: { [x]: true } })), save(a, { default: { provider: 'gemini', model: 'gemini-3.8-flash', effort: 'high' } })]); assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200]);
  const s = await read(a); assert.deepEqual([toggles(s), s.ai.provider, s.ai.model, s.ai.effort], [{ agy: true, claude: true, codex: true }, 'gemini', 'gemini-3.8-flash', 'high']);
  const before = a.db.allSettings(); assert.equal((await save(a, { subscriptions: { claude: false }, default: { provider: 'gemini', model: 'nope' } })).status, 400); assert.deepEqual(a.db.allSettings(), before);
  await Promise.all(Array.from({ length: 10 }, (_, i) => save(a, { subscriptions: { claude: i % 2 === 0, codex: i % 2 === 0 } }))); const end = toggles(await read(a)); assert.equal(end.claude, end.codex); // always both halves of the same change
});
test('a page that opens while a program is looked at says so, and then has the answer', async (t) => {
  const p = programs(t), a = await serve(t, { env: { ...p.env, AI_PROVIDER: 'claude' } }), first = await state(a); assert.deepEqual([first.state, first.error, first.routes[0].models], ['checking', 'Checking Claude CLI...', []]); await until(async () => (await state(a)).state === 'ready'); assert.deepEqual((await state(a)).routes[0].models.map((m) => m.id), ['sonnet', 'opus', 'haiku']);
});

// ---- the page ----
const MODEL = (id, efforts = ['low', 'high'], defaultEffort = efforts.length ? 'high' : null) => ({ id, label: id, efforts, defaultEffort });
const AI = { state: 'ready', provider: 'claude', label: 'Claude CLI', model: 'a', effort: 'low', billing: 'subscription', error: null, routes: [{ provider: 'claude', label: 'Claude CLI', billing: 'subscription', state: 'ready', error: null, model: 'a', effort: 'low', models: [MODEL('a'), MODEL('b'), MODEL('c', [])] }, { provider: 'gemini', label: 'Gemini API', billing: 'api', state: 'ready', error: null, model: 'g', effort: 'high', models: [MODEL('g')] }] };
test('the page asks for what was picked on it, as long as that is on offer, and never moves to another provider', () => {
  const what = (saved, ai = AI) => { const { ready, provider, model, effort } = pickRoute(ai, saved); return [ready, provider, model, effort]; };
  assert.deepEqual(what({}), [true, 'claude', 'a', 'low']); assert.deepEqual(what({ provider: 'gemini' }), [true, 'gemini', 'g', 'high']); assert.deepEqual(what({ provider: 'claude', model: 'b' }), [true, 'claude', 'b', 'high']); assert.deepEqual(what({ provider: 'claude', model: 'b', effort: 'low' }), [true, 'claude', 'b', 'low']);
  assert.deepEqual(what({ provider: 'claude', model: 'c', effort: 'low' }), [true, 'claude', 'c', null]); assert.deepEqual(what({ provider: 'claude', model: '', effort: 'high' }), [true, 'claude', 'a', 'high']); assert.deepEqual(what({ provider: 'claude', model: 'gone', effort: 'high' }), [false, 'claude', null, null]); // not "a" instead
  assert.deepEqual(what({ provider: 'claude', effort: 'high' }), [true, 'claude', 'a', 'high']); const off = { ...AI, routes: AI.routes.slice(1) }; assert.deepEqual(what({ provider: 'claude', model: 'b' }, off).slice(0, 2), [false, 'claude']); assert.match(pickRoute(off, { provider: 'claude' }).error, /turned off or not set up any more/); assert.equal(pickRoute({ ...off, state: 'paused', error: 'Claude CLI is turned off.' }, {}).error, 'Claude CLI is turned off.');
  const asleep = { ...AI, routes: [{ ...AI.routes[0], state: 'paused', error: 'Not signed in.', models: [] }, AI.routes[1]] }; assert.deepEqual([pickRoute(asleep, {}).ready, pickRoute(asleep, {}).error], [false, 'Not signed in.']);
  const missing = { ...AI, routes: [{ ...AI.routes[0], model: 'gone' }] }; assert.deepEqual(what({}, missing), [false, 'claude', null, null]); assert.deepEqual(what({ provider: 'claude', model: 'b' }, missing), [true, 'claude', 'b', 'high']); assert.deepEqual(pickRoute({ state: 'disabled', provider: null, error: 'Off.', routes: [] }, {}).error, 'Off.');
  assert.deepEqual([modelOf({ model: 'opus', effort: 'max' }), modelOf({ model: 'haiku', effort: null }), modelOf({ model: 'x', effort: 'default' })], ['opus (max)', 'haiku', 'x']);
});
test('a model that was picked and is gone blocks the next run, and no other one takes its place', () => {
  const esc = (s) => String(s), budget = { spent_usd: 0, limit_usd: 10 };
  for (const [saved, label] of [[{ provider: 'claude', model: 'gone', effort: 'max' }, 'Claude CLI'], [{ provider: 'gemini', model: 'gone' }, 'Gemini API'], [{ model: 'gone' }, 'Claude CLI']]) { // the last one: picked for the default provider
    const pick = pickRoute(AI, saved), words = `${label} does not offer the chosen model. Pick another one.`; assert.deepEqual([pick.ready, pick.model, pick.effort, pick.error, pick.route.label], [false, null, null, words, label]); assert.ok(statusHtml({ ai: AI, budget }, esc, saved).includes(`<span class="ai paused">${words}</span>`));
  }
  assert.equal(pickRoute(AI, { provider: 'gemini', model: 'g' }).ready, true);
});
test('the page says who answers, and plainly that a subscription is not tracked here', () => {
  const esc = (s) => String(s).replaceAll('<', '&lt;'), budget = { spent_usd: 1.5, limit_usd: 10 }, html = (saved, b = budget) => statusHtml({ ai: { ...AI, routes: [{ ...AI.routes[0], models: [MODEL('<a>', [])], model: '<a>' }, AI.routes[1]] }, budget: b }, esc, saved);
  assert.match(html({}), /Claude CLI <small>&lt;a><.*Subscription CLI \(billing not tracked here\)/); assert.doesNotMatch(html({}), /\$|free/i);
  assert.match(html({ provider: 'gemini' }), /Gemini API <small>g \(high\)<.*<b>\$1\.50<\/b> of \$10\.00 this month \(est\.\)</); assert.match(html({ provider: 'gemini' }, { ...budget, limit_usd: 0 }), /<b>\$1\.50<\/b> this month \(est\.\), no limit set</);
  assert.match(statusHtml({ ai: { state: 'invalid', provider: null, error: 'a <b>', routes: [] }, budget }, esc, {}), /class="ai invalid">a &lt;b>/);
});

// ---- what Settings shows ----
const SEVEN = [...CLIS, 'anthropic', 'openai', 'gemini', 'openai-compatible'], plain = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** The options as a browser would read them: [provider, can it be picked, words]. */
const listed = (ai, value) => [...providerOptions(ai.providers, plain, value).matchAll(/<option value="([^"]+)"( selected)?( disabled)?>([^<]+)</g)].map(([, id, , off, words]) => [id, !off, words]);
test('Settings lists all seven providers, and those that cannot be picked say why', async (t) => {
  const p = programs(t, { codex: { auth: { loggedIn: false } } }), a = await serve(t, { env: { ...p.env, AI_API_PROVIDERS: 'gemini,local', GEMINI_API_KEY: KEY, OPENAI_API_KEY: KEY, AI_BASE_URL: 'http://user:x@10.1.2.3/v1', COMPATIBLE_MODEL: 'm' } });
  rmSync(path.join(a.home, 'auth.json')); const s = await read(a), set = await save(a, { subscriptions: { agy: true } }); assert.equal(set.status, 200);
  assert.deepEqual(s.api_providers.map((x) => [x.provider, x.status]), [['anthropic', 'not_set'], ['openai', 'excluded'], ['gemini', 'configured'], ['openai-compatible', 'invalid']]); assert.deepEqual(set.body.ai.providers.map((x) => x.provider), SEVEN);
  assert.deepEqual(listed(set.body.ai), [['agy', true, 'Antigravity CLI'], ['claude', false, 'Claude CLI (off)'], ['codex', false, 'Codex CLI (not connected)'], ['anthropic', false, 'Anthropic API (not set in .env)'], ['openai', false, 'OpenAI API (excluded by .env)'], ['gemini', true, 'Gemini API'], ['openai-compatible', false, 'OpenAI-compatible / local server (check .env)']]);
  const html = providerOptions(set.body.ai.providers, plain, 'agy'); assert.match(html, /^<optgroup label="Subscription">.*<\/optgroup><optgroup label="API key or own server">.*<\/optgroup>$/); assert.deepEqual(html.match(/value="\w+" selected/g), ['value="agy" selected']);
  const rows = keyRows(set.body.ai.providers, plain); assert.deepEqual([...rows.matchAll(/<b>([^<]+)<\/b> <span class="badge (\w*)">([^<]+)</g)].map((m) => m.slice(1)), [['Anthropic API', '', 'Not set'], ['OpenAI API', '', 'Excluded'], ['Gemini API', 'yes', 'Configured'], ['OpenAI-compatible / local server', 'warn', 'Needs a fix']]); assert.match(rows, /Set ANTHROPIC_API_KEY in \.env/);
  for (const text of [JSON.stringify(s), set.text, html, rows]) for (const secret of [KEY, '10.1.2.3']) assert.ok(!text.includes(secret)); assert.deepEqual([p.asked(), a.fetchImpl.calls.length], [[0, 0, 0], 0]);
  // With nothing set up at all the list is just as long.
  const bare = await serve(t, { env: {} }), { ai } = await read(bare); assert.deepEqual([ai.state, listed(ai).map(([id, can]) => [id, can])], ['disabled', SEVEN.map((id) => [id, false])]);
  for (const state_ of ['ready', 'paused', 'invalid', 'disabled', 'checking']) assert.ok(AI_BADGE[state_]); assert.deepEqual([billingNote('api').includes('billed'), billingNote('subscription').includes('not tracked'), billingNote()], [true, true, '']); assert.deepEqual([effortName('xhigh'), effortName('default'), effortName('odd')], ['Extra high', 'Provider default', 'odd']);
});
test('a program that lost its sign-in can still be turned off, and then not on again', async (t) => {
  const p = programs(t), a = await serve(t, { env: { ...p.env, GEMINI_API_KEY: KEY } }); await save(a, { subscriptions: { claude: true }, default: { provider: 'claude' } }); p.claude.play({ auth: { loggedIn: false } });
  const lost = (await a.call('POST', '/api/ai/connections/refresh')).body, claude = (s) => s.subscriptions.find((x) => x.provider === 'claude'); assert.deepEqual([claude(lost).connected, claude(lost).enabled, listed(lost.ai)[1]], [false, true, ['claude', false, 'Claude CLI (not connected)']]);
  const off = await save(a, { subscriptions: { claude: false } }); assert.deepEqual([off.status, claude(off.body).enabled, off.body.ai.state, off.body.ai.provider], [200, false, 'paused', 'claude']); const on = await save(a, { subscriptions: { claude: true } }); assert.deepEqual([on.status, on.body.code, toggles(await read(a)).claude], [400, 'not_connected', false]); assert.equal(a.fetchImpl.calls.length, 0);
});
test('a sign-in that was lost since the last look is noticed when Settings saves, without a refresh', async (t) => {
  let at = 1e12; const p = programs(t), a = await serve(t, { env: { ...p.env, GEMINI_API_KEY: KEY }, now: () => at }); assert.equal((await save(a, { subscriptions: { claude: true } })).status, 200);
  const before = a.db.allSettings(), checks = p.claude.checks().length, lost = { status: 400, code: 'not_connected' }, late = () => { at += 15_000; }, signedOut = { auth: { loggedIn: false } }, signedIn = { auth: { loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' } };
  p.claude.play(signedOut); late(); await assert.rejects(a.routes.update({ default: { provider: 'claude', model: 'opus', effort: 'max' } }), lost); assert.deepEqual([a.db.allSettings(), p.claude.checks().length], [before, checks + 1]);
  p.claude.play(signedIn); late(); await a.routes.update({ subscriptions: { claude: true } }); p.claude.play(signedOut); late(); // seen as connected again, and then lost again
  await assert.rejects(a.routes.update({ subscriptions: { claude: true } }), lost); assert.deepEqual(a.db.allSettings(), before);
  const looks = p.claude.checks().length; late(); await a.routes.update({ subscriptions: { claude: false } }); assert.deepEqual([a.db.getSetting('ai_sub_enabled:claude'), p.claude.checks().length], ['0', looks]); // off needs no sign-in, and no look
  // Off, and last seen as connected: it does not come back on either.
  p.claude.play(signedIn); late(); await read(a); p.claude.play(signedOut); late(); await assert.rejects(a.routes.update({ subscriptions: { claude: true } }), lost); assert.equal(a.db.getSetting('ai_sub_enabled:claude'), '0'); assert.deepEqual(p.asked(), [0, 0, 0]);
});
test('an old or made-up page that asks for a provider shown as disabled is turned away with the reason, and nobody else is asked', async (t) => {
  const p = programs(t, { codex: { auth: 'Logged in using an API key' } }), a = await serve(t, { env: { ...p.env, AI_PROVIDER: 'gemini', GEMINI_API_KEY: KEY, OPENAI_API_KEY: KEY, AI_SUB_PROVIDERS: 'codex' } }), c = await a.readyCard(); await read(a); const before = a.db.allSettings();
  for (const [provider, code, words] of [['openai', 'provider_off', /excluded by \.env/], ['anthropic', 'provider_off', /not set up in \.env/], ['openai-compatible', 'provider_off', /not set up in \.env/], ['claude', 'provider_off', /turned off/], ['codex', 'not_connected', /not signed in to a subscription/]]) for (const send of [() => a.evaluate(c.id, { provider }), () => save(a, { default: { provider } })]) { const r = await send(); assert.deepEqual([r.status, r.body.code], [400, code], provider); assert.match(r.body.error, words); }
  assert.deepEqual([a.db.allSettings(), (await a.card(c.id)).evaluations, a.fetchImpl.calls.length, p.asked()], [before, [], 0, [0, 0, 0]]);
  // A key that .env leaves out later on pauses the default that was saved with it, also by AI_MODE.
  const dataDir = tempDir(t), keys = { ...p.env, GEMINI_API_KEY: KEY }, first = await serve(t, { dataDir, env: keys }), d = await first.readyCard(); await save(first, { default: { provider: 'gemini' } });
  const later = await serve(t, { dataDir, env: { ...keys, AI_MODE: 'subscription', AI_SUB_PROVIDERS: 'claude' } }), { ai } = await read(later); assert.deepEqual([ai.state, ai.provider], ['paused', 'gemini']); assert.match(ai.error, /excluded by \.env/); const r = await later.evaluate(d.id); assert.deepEqual([r.status, r.body.code, later.fetchImpl.calls.length, p.asked()], [503, 'provider_off', 0, [0, 0, 0]]);
});

// ---- models that are added in Settings ----
const SAVED = (a, p = 'gemini') => a.db.getSetting(`ai_api_models:${p}`), offered = (ai, p = 'gemini') => ai.routes.find((r) => r.provider === p).models.map((m) => m.id), KEYS = { GEMINI_API_KEY: KEY, OPENAI_API_KEY: KEY, ANTHROPIC_API_KEY: KEY, AI_BASE_URL: 'http://127.0.0.1:1/v1', COMPATIBLE_MODEL: 'own' }, ALL = { ...KEYS, AI_API_PROVIDERS: 'gemini,openai,anthropic,local' };
const NO_MODEL = [400, 'That model is not available for the current AI provider.'];
test('a model added in Settings is the default at once and after a restart, runs, and is paid for at the high estimate', async (t) => {
  const reply = (url) => (url.includes('google') ? geminiReply() : url.includes('anthropic') ? anthropicReply() : chatReply()), dear = 1000 * 10 + 600 * 50;
  for (const [provider, id] of [['gemini', 'gemini-2.5-pro'], ['openai', 'ft:gpt-5.4:me'], ['anthropic', 'claude-opus-4-6'], ['openai-compatible', 'provider/vision:free']]) {
    const dataDir = tempDir(t), a = await serve(t, { dataDir, env: ALL, fetchImpl: fakeFetch(reply) }), c = await a.readyCard(); const early = await a.evaluate(c.id, { provider, model: id }); assert.deepEqual([early.status, early.body.error], NO_MODEL);
    const r = await save(a, { api_models: { [provider]: { add: id } }, default: { provider, model: id } }); assert.equal(r.status, 200, r.text); assert.deepEqual([r.body.ai.state, r.body.ai.provider, r.body.ai.model, r.body.ai.effort, offered(r.body.ai, provider).at(-1), SAVED(a, provider)], ['ready', provider, id, 'default', id, JSON.stringify([id])]);
    assert.deepEqual(r.body.ai.routes.flatMap((x) => x.models.filter((m) => m.source === 'settings').map((m) => [x.provider, m.id])), [[provider, id]]); // and with nobody else
    const b = await serve(t, { dataDir, env: ALL, fetchImpl: fakeFetch(reply) }), e = await run(b, c); assert.deepEqual([e.status, e.provider, e.model, e.effort], ['done', provider, id, 'default'], e.error); const { url, body } = b.fetchImpl.calls[0]; if (provider === 'gemini') assert.ok(url.endsWith(`/models/${id}:generateContent`)); else assert.equal(body.model, id);
    const spent = b.db.get('SELECT * FROM spend_events'); assert.deepEqual([spent.model, spent.status, Math.round(spent.actual_usd * 1e6)], [id, 'settled', dear]); const other = await b.evaluate(c.id, { provider, model: 'not-added' }); assert.deepEqual([other.status, other.body.error], NO_MODEL);
  }
});
test('the one price for an own server counts for a model added in Settings too, also when it is 0', async (t) => {
  for (const price of [0, 0.02]) {
    const a = await serve(t, { env: { AI_BASE_URL: KEYS.AI_BASE_URL, AI_MODEL: 'own', AI_COST_PER_EVAL_USD: String(price) }, monthlyBudgetUsd: 0.03, fetchImpl: fakeFetch(() => chatReply()) }), c = await a.readyCard(); await save(a, { api_models: { 'openai-compatible': { add: 'llama3.2-vision:11b' } } });
    assert.equal((await state(a)).model, 'own'); const e = await run(a, c, { model: 'llama3.2-vision:11b' }); assert.deepEqual([e.status, e.model], ['done', 'llama3.2-vision:11b'], e.error); const s = a.db.get('SELECT est_usd, actual_usd FROM spend_events'); assert.deepEqual([s.est_usd, s.actual_usd], [price, price]);
  }
});
test('a model ID for gemini stays one piece of the address, and one that would not is turned away before anything is sent', async (t) => {
  const a = await serve(t), c = await a.readyCard(), before = a.db.allSettings();
  for (const id of ['a%2Fb', 'a%3Ab', '%2e%2e', '..', '.', '../x', 'a/b', 'a:b', 'a\\b', 'a b', ' a', 'a ', 'a\nb', 'a\u0000b', '-a', 'a?b', 'a#b', '', 'x'.repeat(121)]) { const r = await save(a, { api_models: { gemini: { add: id } }, default: { provider: 'gemini', model: id } }); assert.deepEqual([r.status, r.body.code], [400, 'bad_model'], JSON.stringify(id)); if (id.length > 2) assert.ok(!r.body.error.includes(id)); const e = await a.evaluate(c.id, { model: id || '..' }); assert.equal(e.status, 400); }
  assert.deepEqual([a.db.allSettings(), a.fetchImpl.calls.length], [before, 0]);
  for (const id of ['gemini-2.5-pro', 'A_b.c-1']) { await save(a, { api_models: { gemini: { add: id } } }); assert.equal((await run(a, c, { model: id })).status, 'done'); const { pathname, search, hash } = new URL(a.fetchImpl.calls.at(-1).url); assert.deepEqual([pathname.split('/'), search, hash], [['', 'v1beta', 'models', `${id}:generateContent`], '', '']); }
});
test('a change with models in it is kept as a whole or not at all', async (t) => {
  const p = programs(t), a = await serve(t, { env: { ...p.env, ...ALL } }); await save(a, { api_models: { gemini: { add: 'first' } }, default: { provider: 'gemini', model: 'first' } }); const before = a.db.allSettings();
  for (const [wanted, code] of [[{ provider: 'gemini', model: 'nope' }, 'bad_model'], [{ provider: 'gemini', model: 'new', effort: 'high' }, 'bad_effort'], [{ provider: 'gemini', model: 'first' }, 'bad_model'], [{ provider: 'claude' }, 'provider_off'], [{ provider: 'openai', model: 'new' }, 'bad_model']]) {
    const r = await save(a, { subscriptions: { codex: true }, api_models: { gemini: { remove: 'first', add: 'new' } }, default: wanted }); assert.deepEqual([r.status, r.body.code], [400, code], JSON.stringify(wanted)); assert.deepEqual(a.db.allSettings(), before);
  }
  assert.equal((await save(a, { api_models: { gemini: { add: 'new' }, openai: { remove: 'gone' } } })).status, 400); assert.deepEqual(a.db.allSettings(), before); // one provider is right, the other is not
  const all = await Promise.all(['a', 'b', 'c'].map((id) => save(a, { api_models: { openai: { add: id } } }))); assert.deepEqual([all.map((r) => r.status), JSON.parse(SAVED(a, 'openai')).sort()], [[200, 200, 200], ['a', 'b', 'c']]); // at the same time
});
test('at the limit of 50 a model that is there already is fine, and a new one is not', async (t) => {
  const env = { GEMINI_API_KEY: KEY, AI_MODELS: Array.from({ length: 46 }, (_, i) => `m${i}`).join() }, a = await serve(t, { env }), add = (id, more) => save(a, { api_models: { gemini: { add: id, ...more } } }); for (const id of ['s1', 's2']) assert.equal((await add(id)).status, 200); assert.equal(offered(await state(a)).length, 50); const before = SAVED(a);
  for (const id of ['s1', 'm0', 'gemini-3.8-flash']) { const r = await save(a, { api_models: { gemini: { add: id } }, default: { provider: 'gemini', model: id } }); assert.deepEqual([r.status, r.body.ai.model, SAVED(a)], [200, id, before]); }
  const r = await add('s3'); assert.deepEqual([r.status, r.body.code, SAVED(a)], [400, 'bad_model', before]); assert.match(r.body.error, /50 models/);
  assert.equal((await add('s3', { remove: 's1' })).status, 200); assert.equal(SAVED(a), '["s2","s3"]'); // the one that goes makes room first
});
test('what is not a change to the models of an API provider that is on is refused, and changes nothing', async (t) => {
  const p = programs(t), a = await serve(t, { env: { ...p.env, GEMINI_API_KEY: KEY, GEMINI_MODELS: 'from-env', OPENAI_API_KEY: KEY, AI_API_PROVIDERS: 'gemini,local', AI_BASE_URL: 'http://user:x@10.1.2.3/v1', COMPATIBLE_MODEL: 'own', AI_SUB_PROVIDERS: 'claude' } }); await save(a, { api_models: { gemini: { add: 'mine' } } }); const before = a.db.allSettings();
  for (const api_models of [null, [], 'gemini', 5, { gemini: null }, { gemini: 'x' }, { gemini: [] }, { gemini: ['x'] }, { gemini: {} }, { gemini: { add: 5 } }, { gemini: { add: null } }, { gemini: { add: ['x'] } }, { gemini: { remove: {} } }, { gemini: { add: 'x', remove: null } }, { gemini: { add: 'x', more: 'y' } }, { gemini: { set: 'x' } }, { grok: { add: 'x' } }, { constructor: { add: 'x' } }, JSON.parse('{"__proto__":{"add":"x"}}'), JSON.parse('{"gemini":{"__proto__":"x"}}'),
    ...CLIS.map((c) => ({ [c]: { add: 'x' } })), { gemini: { add: 'x' }, claude: { add: 'x' } }, { openai: { add: 'x' } }, { anthropic: { add: 'x' } }, { 'openai-compatible': { add: 'x' } }, { 'openai-compatible': { remove: 'own' } }, { gemini: { remove: 'gemini-3.8-flash' } }, { gemini: { remove: 'from-env' } }, { gemini: { remove: 'gone' } }, { gemini: { remove: '' } }, { gemini: { remove: 'gone', add: 'x' } }]) { const r = await save(a, { api_models }); assert.equal(r.status, 400, JSON.stringify(api_models)); assert.deepEqual(a.db.allSettings(), before, JSON.stringify(api_models)); }
  assert.match((await save(a, { api_models: { openai: { add: 'x' } } })).body.error, /excluded by \.env/); assert.equal((await save(a, { api_models: {} })).status, 200); assert.deepEqual(a.db.allSettings(), before);
});
test('what is saved about models and cannot be read counts as nothing, and the rest of it still works', async (t) => {
  const a = await serve(t), usual = offered(await state(a)); for (const bad of ['{', '', 'null', '5', '"x"', '{"a":1}', '[5,null,"a b","..","a/b","-x",["y"]]']) { a.db.setSetting('ai_api_models:gemini', bad); assert.deepEqual(offered(await state(a)), usual, bad); }
  a.db.setSetting('ai_api_models:gemini', '["ok","a%2Fb","ok"]'); assert.deepEqual(offered(await state(a)), [...usual, 'ok']); await save(a, { api_models: { gemini: { add: 'new' } } }); assert.equal(SAVED(a), '["ok","new"]');
});
test('a default that is removed pauses the app until somebody picks another one, in the same change or later', async (t) => {
  const dataDir = tempDir(t), a = await serve(t, { dataDir }), c = await a.readyCard(), use = (id) => save(a, { api_models: { gemini: { add: id } }, default: { provider: 'gemini', model: id } }); await use('mine'); const chosen = a.db.getSetting('ai_default'); await save(a, { api_models: { gemini: { add: 'other' } } });
  const gone = await save(a, { api_models: { gemini: { remove: 'mine' } } }); assert.deepEqual([gone.status, gone.body.ai.state, gone.body.ai.model, a.db.getSetting('ai_default')], [200, 'paused', null, chosen]); assert.match(gone.body.ai.error, /does not offer the chosen model\./);
  for (const b of [a, await serve(t, { dataDir })]) { const ai = await state(b), r = await b.evaluate(c.id); assert.deepEqual([ai.state, pickRoute(ai, {}).ready, r.status, r.body.error, b.fetchImpl.calls.length], ['paused', false, ...NO_MODEL, 0]); }
  await use('mine'); const swap = await save(a, { api_models: { gemini: { remove: 'mine' } }, default: { provider: 'gemini', model: 'other' } }); assert.deepEqual([swap.status, swap.body.ai.state, swap.body.ai.model, SAVED(a)], [200, 'ready', 'other', '["other"]']);
  const both = await save(a, { api_models: { gemini: { remove: 'other', add: 'third' } }, default: { provider: 'gemini', model: 'third' } }); assert.deepEqual([both.status, both.body.ai.model, SAVED(a)], [200, 'third', '["third"]']);
  assert.deepEqual([pickRoute(both.body.ai, { provider: 'gemini', model: 'other' }).ready, pickRoute(both.body.ai, {}).model], [false, 'third']); // another browser that had picked the one that is gone
});
test('a model that another session removes blocks the next run here, until another one is picked', async (t) => {
  const a = await serve(t), c = await a.readyCard(), mine = { provider: 'gemini', model: 'mine' }; await save(a, { api_models: { gemini: { add: 'mine' } } }); assert.equal(pickRoute(await state(a), mine).ready, true); // what this browser remembers
  await save(a, { api_models: { gemini: { remove: 'mine' } } }); const ai = await state(a), pick = pickRoute(ai, mine); assert.deepEqual([ai.state, pick.ready, pick.model, pick.error], ['ready', false, null, 'Gemini API does not offer the chosen model. Pick another one.']); // the default is fine, and is still not used instead
  const stale = await a.evaluate(c.id, mine); assert.deepEqual([stale.status, stale.body.error, (await a.card(c.id)).evaluations, a.fetchImpl.calls.length], [...NO_MODEL, [], 0]); // a page that has not noticed yet
  const { ready, provider, model, effort } = pickRoute(ai, { provider: 'gemini', model: 'gemini-3.8-flash' }); assert.equal(ready, true); assert.deepEqual([(await run(a, c, { provider, model, effort })).model, a.fetchImpl.calls.length], ['gemini-3.8-flash', 1]);
});
test('removing a model in Settings keeps what this browser picked, so the next run is blocked and does not go to the default', async (t) => {
  const a = await serve(t); await save(a, { api_models: { gemini: { add: 'mine' } } }); const before = await state(a); assert.notEqual(before.model, 'mine');
  // The page's own functions, as they are in app.js, with this server behind them and nothing on screen.
  const lines = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8').split(/\r?\n/);
  const own = (name) => { const from = lines.findIndex((l) => new RegExp(`^(async )?(function|const) ${name}\\b`).test(l)); assert.ok(from >= 0, name); const to = /[;}]$/.test(lines[from]) ? from : lines.findIndex((l, i) => i > from && l.startsWith('}')); return lines.slice(from, to + 1).join('\n'); };
  const stored = JSON.stringify({ provider: 'gemini', models: { gemini: { model: 'mine' } } }), store = new Map([['slab-check-picks', stored]]), seen = { drawn: [], focus: 0 };
  const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }, api = async (method, url, body) => { const r = await save(a, body); assert.equal(r.status, 200); return r.body; };
  const page = new Function('pickRoute', 'localStorage', 'api', 'seen', 'ai', `let state = { ai }, changes = 0; const ui = { busy: new Set(), picks: null, want: { provider: 'gemini', model: 'mine' }, said: null };
    const draw = () => seen.drawn.push(ui.want), refresh = () => {}, locked = () => false, toast = (m) => { throw new Error(m); }, $ = () => ({ focus: () => { seen.focus++; } });
    ${['PICKS', 'picks', 'route', 'setPicks', 'act', 'isAdded', 'settingsCall', 'removeModel'].map(own).join('\n')}
    return { ui, route, removeModel, ai: () => state.ai };`)(pickRoute, localStorage, api, seen, before);
  assert.deepEqual([page.route().ready, page.route().model], [true, 'mine']);
  page.removeModel(); await until(() => seen.focus);
  assert.equal(store.get('slab-check-picks'), stored); assert.deepEqual([page.ui.want, seen.drawn.at(-1)], [{ provider: 'gemini' }, { provider: 'gemini' }]); // and Settings was drawn with it
  const pick = page.route(); assert.deepEqual([pick.ready, pick.model, pick.error], [false, null, 'Gemini API does not offer the chosen model. Pick another one.']);
  assert.deepEqual([pickRoute(page.ai(), {}).ready, pickRoute(page.ai(), {}).model], [true, before.model]); // the default itself is fine, it is just not what was picked here
});
test('a model that comes with a default that is refused leaves nothing behind, also when nothing was saved before', async (t) => {
  const a = await serve(t, { env: ALL }); for (const p of ['gemini', 'openai', 'anthropic', 'openai-compatible']) for (const [wanted, code] of [[{ model: 'nope' }, 'bad_model'], [{ model: 'new', effort: 'max' }, 'bad_effort']]) { const r = await save(a, { api_models: { [p]: { add: 'new' } }, default: { provider: p, ...wanted } }); assert.deepEqual([r.status, r.body.code, SAVED(a, p), a.db.allSettings()], [400, code, undefined, {}], p); }
});
test('a waiting run whose model is removed in Settings fails without a restart too', async (t) => {
  const a = await serve(t), c = await a.readyCard(); await save(a, { api_models: { gemini: { add: 'mine' } } }); await a.queue.close(); assert.equal((await a.evaluate(c.id, { model: 'mine' })).status, 202); await save(a, { api_models: { gemini: { remove: 'mine' } } }); a.queue.open(); await a.settle();
  const e = await last(a, c); assert.equal(e.status, 'failed'); assert.match(e.error, /provider settings changed/); assert.deepEqual([a.fetchImpl.calls.length, a.db.get('SELECT count(*) n FROM spend_events').n], [0, 0]);
});
test('a waiting run whose model is removed in Settings fails, and no other model is asked', async (t) => {
  const dataDir = tempDir(t), lines = [], a = await serve(t, { dataDir }), c = await a.readyCard(), d = await a.readyCard(); await save(a, { api_models: { gemini: { add: 'mine' } } }); await a.queue.close(); for (const [x, model] of [[c, 'mine'], [d, 'gemini-3.8-flash']]) assert.equal((await a.evaluate(x.id, { model })).status, 202);
  await save(a, { api_models: { gemini: { remove: 'mine' } } }); const b = await serve(t, { dataDir, log: (l) => lines.push(l) }); await b.settle(); const e = await last(b, c); assert.deepEqual([e.status, e.model], ['failed', 'mine']); assert.match(e.error, /provider settings changed/); assert.match(lines.join(), /provider_changed/);
  assert.deepEqual([(await last(b, d)).status, b.fetchImpl.calls.length, b.db.all('SELECT model FROM spend_events').map((s) => s.model)], ['done', 1, ['gemini-3.8-flash']]);
});
test('Settings says what an added model counts for, by provider', () => {
  for (const p of ['gemini', 'openai', 'anthropic']) { assert.match(customNote(p), new RegExp(`MONTHLY_BUDGET_USD.*not your provider's bill.*Provider default, unless ${p.toUpperCase()}_CUSTOM_EFFORTS`)); assert.ok(MODEL_EXAMPLE[p]); } assert.match(customNote('openai-compatible'), /AI_COST_PER_EVAL_USD/); assert.ok(MODEL_EXAMPLE['openai-compatible']);
});

// ---- 10: nothing personal ----
test('no em dash, home folder or private name in any file of the project', () => {
  const root = fileURLToPath(new URL('../', import.meta.url)), skip = ['.git', 'data', 'node_modules', 'MANIFEST.sha256', '.env'];
  // Put together here, so that this file does not hold them either.
  const never = [String.fromCharCode(0x2014), ['', 'home', ''].join('/') + 'ja', ['', 'mnt', ''].join('/'), ...['Vl.ad', 'Ig.or', 'vl.ad-prod', 'ja.mes'].map((w) => w.replace('.', ''))].map((w) => w.toLowerCase());
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(root, path.join(f.parentPath, f.name))).filter((f) => !skip.includes(f.split(path.sep)[0])); assert.ok(files.length > 30);
  /** The name of a file and what is in it, in small letters. Of a picture only the name: its bytes are not text. */
  const textOf = (f) => `${f}\n${/\.(jpg|jpeg|png|webp|gif|ico)$/i.test(f) ? '' : readFileSync(path.join(root, f), 'utf8')}`.toLowerCase();
  for (const f of files) { const text = textOf(f); for (const w of never) assert.ok(!text.includes(w), `${f} has "${w}"`); }
  // The owner of the project is named in the license and in addresses, and nowhere else.
  const owner = ['sarris', 'built'].join(''), address = new RegExp(`https://github\\.com/${owner}/[\\w.-]+|slabcheck\\.${owner}\\.com`, 'g'); assert.ok(files.includes('LICENSE'));
  for (const f of files.filter((x) => x !== 'LICENSE')) assert.ok(!textOf(f).replace(address, '').includes(owner), `${f} names the owner`);
});

test('the page: a card that is not there is said to be gone, and the photo limit is counted and explained', async () => {
  // The page's own functions, as they are in app.js, with nothing on screen.
  const lines = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8').split(/\r?\n/);
  const own = (name) => { const from = lines.findIndex((l) => new RegExp(`^(async )?(function|const) ${name}\\b`).test(l)); assert.ok(from >= 0, name); const to = /[;}]$/.test(lines[from]) ? from : lines.findIndex((l, i) => i > from && /^[}\]]/.test(l)); return lines.slice(from, to + 1).join('\n'); };
  const els = {}, $ = (s) => (els[s] ??= { dataset: {}, classList: { toggle() {} } }), inputs = ['corner_closeup', 'edge_side'].map((pick) => ({ dataset: { pick }, parentElement: { classList: { toggle() {} } } })), server = { cards: [], gone: false, calls: [] };
  const page = new Function('$', '$$', 'MAX_PHOTOS', 'server', `const document = { body: { dataset: {} }, hidden: true }, put = (el, html) => { el.innerHTML = html; }, toast = (m) => { throw new Error(m); }, locked = () => false, drawStatus = () => {}, drawList = drawStatus, drawSettings = drawStatus, drawRuler = drawStatus, drawGrade = drawStatus, fillFields = drawStatus, announce = drawStatus;
    let state = { cards: [], ai: { state: 'ready', routes: [] } }, card = null, loaded = false, auth = { auth_required: false }, timer = 0, asking = null, again = false, offline = false, changes = 0; const ui = { id: 'x', missing: null, busy: new Set() };
    const api = async (method, url) => { server.calls.push(url); if (url === '/api/state') return { active_jobs: 0, ai: state.ai, cards: server.cards.map((c) => ({ id: c.id })) }; const found = !server.gone && server.cards.find((c) => url === '/api/cards/' + c.id); if (!found) throw Object.assign(new Error('gone'), { status: 404 }); return found; };
    ${['esc', 'SLOT', 'DETAIL', 'TIERS', 'TIER_NAME', 'NOT_FOUND', 'isActive', 'photoName', 'cardOr404', 'refresh', 'pickers', 'drawPhotos', 'draw'].map(own).join('\n')}
    return { ui, draw, refresh, listed: () => state.cards };`)($, (s) => (s.startsWith('#tiles') ? inputs : []), MAX_PHOTOS, server);
  const empty = () => $('#empty').innerHTML, photos = (n, first) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, slot: i ? 'edge_side' : first, label: '', url: '/p' })), made = (list) => ({ id: 'x', title: 'T', evaluations: [], coverage: { tier: 'baseline', missing_coverage: [] }, photos: list });
  await page.refresh(); assert.match(empty(), /Card not found[\s\S]*data-act="back">Back to cards</); assert.equal($('#workspace').hidden, true); // not in the list
  server.cards = [made(photos(3, 'front'))]; server.gone = true; await page.refresh(); assert.match(empty(), /Card not found/); assert.deepEqual([page.listed(), server.calls.length], [[], 3]); // in the list, and gone when it was asked for: said at once, not asked for ever
  page.ui.missing = null; page.draw(); assert.match(empty(), /Opening/); server.gone = false; await page.refresh(); assert.deepEqual([$('#workspace').hidden, page.ui.missing], [false, null]); // still on its way, then there
  const off = (slot) => $('#slots').innerHTML.split(`data-pick="${slot}"`)[1].split('>')[0].endsWith(' disabled'), shown = () => [/>(\d+ \/ \d+ photos)</.exec($('#coverage').innerHTML)[1], $('#photosFull').hidden, $('#photosFull').innerHTML, inputs.map((x) => x.disabled), off('front'), off('back')];
  assert.deepEqual(shown(), ['3 / 16 photos', true, '', [false, false], false, false]);
  server.cards = [made(photos(16, 'front'))]; await page.refresh(); assert.deepEqual(shown(), ['16 / 16 photos', false, '16-photo limit reached. Remove a photo to add another.', [true, true], false, true]); // the front can still be replaced, a back would be one too many
});
