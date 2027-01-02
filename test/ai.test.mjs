import test from 'node:test';
import assert from 'node:assert/strict';
import { createVision, redact } from '../src/ai.mjs';
import { defaultModel, modelsOf, readAi } from '../src/config.mjs';
import { openDb } from '../src/db.mjs';
import { actualUsd, estimateUsd } from '../src/pricing.mjs';
import { SCHEMA, forAnthropic, readVision } from '../src/prompts.mjs';
import { createRoutes } from '../src/routes.mjs';
import { SLOW, KEY, NO_CLIS, anthropicReply, chatReply, errorReply, face, fakeFetch, geminiReply, hang, until, visionAnswer } from '../support/helpers.mjs';

const PHOTOS = [{ id: 'id-front', slot: 'front', label: '', mime: 'image/jpeg', data: 'RlJPTlQ=' }, { id: 'id-side', slot: 'edge_side', label: 'Top\nedge', mime: 'image/png', data: 'U0lERQ==' }];
const CARD = { title: 'Test card', category: 'Baseball', set_name: 'Set A', card_year: '1999', is_foil: true };
const LOCAL = { AI_BASE_URL: 'http://127.0.0.1:11434/v1', AI_MODEL: 'local-vision' }, REMOTE = { AI_BASE_URL: 'https://ai.example.com/v1', AI_MODEL: 'some/model', AI_API_KEY: KEY };
const NO_SCHEMA = () => errorReply(400, "'response_format' of type 'json_schema' is not supported by this model");
function setup(t, env, fetchImpl, more = {}) {
  const db = openDb(':memory:'); t.after(() => db.close());
  const ai = readAi({ ...NO_CLIS, ...env }), routes = createRoutes({ ai, db, env: {} }), vision = createVision({ routes, db, secrets: ai.secrets, fetchImpl, ...more });
  return { db, vision, fetchImpl, inspect: async ({ provider, model, effort, ...o } = {}) => vision.inspect({ route: await routes.pick({ provider, model, effort }), evaluationId: 'e1', card: CARD, centering: { mode: 'measured', front: face(60) }, photos: PHOTOS, ...o }), spend: () => db.all('SELECT status, est_usd, actual_usd FROM spend_events ORDER BY rowid') };
}
/** The settings of the default route, as a run gets them. */
const config = (env, model) => { const { provider, routes } = readAi(env), route = routes[provider]; return { ...route, model: model ?? defaultModel(route) }; };
const statuses = (a) => a.spend().map((s) => s.status);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const failure = async (p) => { try { await p; } catch (e) { return e; } throw new Error('it did not fail'); };
const LABELS = ['Photo id-front | Slot: front | Label: none', 'Photo id-side | Slot: edge_side | Label: Top edge'];

test('Gemini: labels before pictures, key in a header, thinking left out, real usage settled', async (t) => {
  const a = setup(t, { GEMINI_API_KEY: KEY }, fakeFetch(() => geminiReply())), out = await a.inspect(), [{ url, init, headers, body }] = a.fetchImpl.calls; assert.equal(out.summary, 'A clean card.');
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent'); assert.equal(headers.get('x-goog-api-key'), KEY); assert.equal(init.redirect, 'error');
  const [question, ...parts] = body.contents[0].parts; assert.deepEqual(parts, [{ text: LABELS[0] }, { inlineData: { mimeType: 'image/jpeg', data: 'RlJPTlQ=' } }, { text: LABELS[1] }, { inlineData: { mimeType: 'image/png', data: 'U0lERQ==' } }]);
  assert.match(question.text, /Test card[\s\S]*Baseball[\s\S]*Set A[\s\S]*1999[\s\S]*holographic finish: yes[\s\S]*front left\/right 60\/40, top\/bottom 50\/50; back not measured.*ceiling: 9/); assert.deepEqual([body.generationConfig.responseMimeType, body.generationConfig.responseJsonSchema], ['application/json', SCHEMA]);
  const [s] = a.spend(); assert.equal(s.status, 'settled'); near(s.actual_usd, (1000 * 0.3 + 600 * 2.5) / 1e6); assert.ok(s.est_usd > s.actual_usd); assert.deepEqual(a.vision.budget().limit_usd, 10);
});
test('OpenAI: strict schema, high detail pictures, bearer key', async (t) => {
  const a = setup(t, { OPENAI_API_KEY: KEY }, fakeFetch(() => chatReply())); await a.inspect(); const [{ url, init, headers, body }] = a.fetchImpl.calls;
  assert.equal(url, 'https://api.openai.com/v1/chat/completions'); assert.equal(headers.get('authorization'), `Bearer ${KEY}`); assert.equal(init.redirect, 'error'); assert.ok(body.max_completion_tokens && !('max_tokens' in body)); assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'card_condition', strict: true, schema: SCHEMA } });
  assert.deepEqual(body.messages[1].content.slice(1, 3), [{ type: 'text', text: LABELS[0] }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,RlJPTlQ=', detail: 'high' } }]); near(a.spend()[0].actual_usd, (1000 * 0.1 + 600 * 0.5) / 1e6);
});
test('Anthropic: base64 blocks, version header, a schema without the words it refuses', async (t) => {
  const a = setup(t, { ANTHROPIC_API_KEY: KEY }, fakeFetch(() => anthropicReply(undefined, { usage: { input_tokens: 600, cache_read_input_tokens: 400, output_tokens: 600 } }))); await a.inspect(); const [{ url, init, headers, body }] = a.fetchImpl.calls;
  assert.equal(url, 'https://api.anthropic.com/v1/messages'); assert.deepEqual([headers.get('x-api-key'), headers.get('anthropic-version'), headers.get('authorization'), init.redirect], [KEY, '2023-06-01', null, 'error']);
  assert.deepEqual(body.messages[0].content.slice(3), [{ type: 'text', text: LABELS[1] }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'U0lERQ==' } }]);
  const { type, schema } = body.output_config.format; assert.equal(type, 'json_schema'); assert.doesNotMatch(JSON.stringify(schema), /"(minimum|maximum|minLength|maxLength|maxItems)"/); assert.match(JSON.stringify(SCHEMA), /"minimum".*"maxItems"/); assert.deepEqual(schema.required, SCHEMA.required); assert.deepEqual(schema, forAnthropic(SCHEMA)); near(a.spend()[0].actual_usd, (1000 * 3 + 600 * 15) / 1e6);
});
test('every object in the schema is closed and names all its fields, as strict modes demand', () => {
  const walk = (n) => { if (Array.isArray(n)) return n.forEach(walk); if (!n || typeof n !== 'object') return; if (n.type === 'object') { assert.equal(n.additionalProperties, false); assert.deepEqual(n.required, Object.keys(n.properties)); } Object.values(n).forEach(walk); }; walk(SCHEMA);
});

test('effort: sent where each provider wants it, and never when it is "default" or the model has none', async (t) => {
  const five = ['low', 'medium', 'high', 'xhigh', 'max'], sent = async (env, reply, picked) => { const a = setup(t, env, fakeFetch(reply), { monthlyBudgetUsd: 0 }); await a.inspect(picked); return a.fetchImpl.calls[0].body; };
  for (const effort of ['minimal', 'low', 'medium', 'high']) assert.deepEqual((await sent({ GEMINI_API_KEY: 'k' }, () => geminiReply(), { effort })).generationConfig.thinkingConfig, { thinkingLevel: effort.toUpperCase() });
  for (const env of [{ OPENAI_API_KEY: 'k' }, LOCAL]) for (const effort of ['low', 'medium', 'high', 'xhigh']) assert.equal((await sent(env, () => chatReply(), { effort })).reasoning_effort, effort);
  for (const effort of five) { const { output_config } = await sent({ ANTHROPIC_API_KEY: 'k' }, () => anthropicReply(), { model: 'claude-opus-5-6', effort }); assert.deepEqual([output_config.effort, output_config.format.type], [effort, 'json_schema']); }
  for (const picked of [{}, { effort: 'default' }]) { assert.ok(!('thinkingConfig' in (await sent({ GEMINI_API_KEY: 'k' }, () => geminiReply(), picked)).generationConfig)); for (const env of [{ OPENAI_API_KEY: 'k' }, LOCAL]) assert.ok(!('reasoning_effort' in await sent(env, () => chatReply(), picked))); assert.deepEqual(Object.keys((await sent({ ANTHROPIC_API_KEY: 'k' }, () => anthropicReply(), picked)).output_config), ['format']); }
  assert.deepEqual(Object.keys((await sent({ ANTHROPIC_API_KEY: 'k' }, () => anthropicReply(), { model: 'claude-haiku-4-5' })).output_config), ['format']);
  assert.equal((await sent({ GEMINI_API_KEY: 'k', AI_EFFORT: 'High' }, () => geminiReply())).generationConfig.thinkingConfig.thinkingLevel, 'HIGH'); // from .env
});
test('effort: thinking counts as output, so more of it gets more room, and the limit holds that much back', async (t) => {
  const a = setup(t, { OPENAI_API_KEY: KEY }, fakeFetch(() => chatReply())); for (const effort of ['default', 'high', 'xhigh']) await a.inspect({ effort });
  assert.deepEqual(a.fetchImpl.calls.map((c) => c.body.max_completion_tokens), [8192, 16384, 32768]); const [one, two, three] = a.spend().map((s) => s.est_usd); near(two - one, 8192 * 0.5 / 1e6); near(three - two, 16384 * 0.5 / 1e6);
});
test('several providers at once: each run goes to its own, with its own key', async (t) => {
  const a = setup(t, { AI_API_PROVIDERS: 'gemini,openai,anthropic,compatible', GEMINI_API_KEY: 'gem', OPENAI_API_KEY: 'oa', ANTHROPIC_API_KEY: 'an', AI_BASE_URL: 'https://ai.example.com/v1', AI_API_KEY: 'co', COMPATIBLE_MODEL: 'mine' }, fakeFetch(() => geminiReply(), () => chatReply(), () => anthropicReply(), () => chatReply(), () => geminiReply()));
  for (const provider of ['gemini', 'openai', 'anthropic', 'openai-compatible', undefined]) await a.inspect({ provider });
  assert.deepEqual(a.fetchImpl.calls.map(({ url, headers: h }) => [new URL(url).host, h.get('x-goog-api-key') ?? h.get('authorization') ?? h.get('x-api-key')]), [['generativelanguage.googleapis.com', 'gem'], ['api.openai.com', 'Bearer oa'], ['api.anthropic.com', 'an'], ['ai.example.com', 'Bearer co'], ['generativelanguage.googleapis.com', 'gem']]);
  assert.deepEqual(a.db.all('SELECT provider FROM spend_events ORDER BY rowid').map((s) => s.provider), ['gemini', 'openai', 'anthropic', 'openai-compatible', 'gemini']);
});

test('compatible server: auto falls back once, and each try has its own place in the budget', async (t) => {
  const a = setup(t, REMOTE, fakeFetch(NO_SCHEMA, () => chatReply())); await a.inspect(); const [one, two] = a.fetchImpl.calls;
  assert.deepEqual([one.url, one.body.response_format.type, two.body.response_format, a.fetchImpl.calls.length], ['https://ai.example.com/v1/chat/completions', 'json_schema', { type: 'json_object' }, 2]); assert.ok(one.body.max_tokens); assert.doesNotMatch(one.body.messages[0].content, /JSON schema/); assert.match(two.body.messages[0].content, /JSON schema:\n\{/); assert.deepEqual([one.init.redirect, two.init.redirect], ['error', 'error']);
  assert.deepEqual(statuses(a), ['released', 'settled']);
  const b = setup(t, REMOTE, fakeFetch(NO_SCHEMA)); await failure(b.inspect()); assert.equal(b.fetchImpl.calls.length, 2); // never a third try
});
test('compatible server: other refusals are not mistaken for a missing format', async (t) => {
  for (const reply of [() => errorReply(400, 'This model has a maximum context length'), () => errorReply(400, 'unknown model'), () => errorReply(500, 'json_schema is not supported'), () => errorReply(400, 'json_schema: too large')]) { const a = setup(t, REMOTE, fakeFetch(reply)); await failure(a.inspect()); assert.equal(a.fetchImpl.calls.length, 1); }
});
test('compatible server: the chosen output mode is used as it is, code fences are taken off', async (t) => {
  const a = setup(t, { ...LOCAL, AI_OUTPUT_MODE: 'prompt' }, fakeFetch(() => chatReply(`\`\`\`json\n${JSON.stringify(visionAnswer())}\n\`\`\``))); assert.equal((await a.inspect()).summary, 'A clean card.'); const [{ body, headers }] = a.fetchImpl.calls; assert.ok(!('response_format' in body)); assert.match(body.messages[0].content, /JSON schema/); assert.equal(headers.get('authorization'), null);
  for (const mode of ['json_object', 'json_schema']) { const b = setup(t, { ...LOCAL, AI_OUTPUT_MODE: mode }, fakeFetch(NO_SCHEMA)); await failure(b.inspect()); assert.deepEqual(b.fetchImpl.calls.map((c) => c.body.response_format.type), [mode]); }
  const c = setup(t, { ...LOCAL, GEMINI_API_KEY: 'gem', AI_PROVIDER: 'local' }, fakeFetch(() => chatReply())); await c.inspect(); assert.doesNotMatch(JSON.stringify([...c.fetchImpl.calls[0].headers]), /gem/); // another provider's key stays home
});

test('prices: known models by the list, unknown ones and every other server high, or whatever you say', () => {
  const size = { chars: 3000, images: 2, maxOut: 1000 }, est = (env) => estimateUsd(config(env), size), dear = (11000 * 10 + 1000 * 50) / 1e6; near(est({ GEMINI_API_KEY: 'k' }), (11000 * 0.3 + 1000 * 2.5) / 1e6);
  for (const env of [{ GEMINI_API_KEY: 'k', AI_MODEL: 'new' }, { OPENAI_API_KEY: 'k', AI_MODEL: 'constructor' }, REMOTE, ...['127.0.0.1', 'localhost', '[::1]', '192.168.1.9'].map((h) => ({ ...LOCAL, AI_BASE_URL: `http://${h}:1/v1` }))]) near(est(env), dear); assert.equal(est({ ...LOCAL, AI_COST_PER_EVAL_USD: '0' }), 0);
  assert.equal(est({ ...REMOTE, AI_COST_PER_EVAL_USD: '0.02' }), 0.02); assert.equal(actualUsd(config({ ...REMOTE, AI_COST_PER_EVAL_USD: '0.02' }), undefined), 0.02);
  const ai = config({ GEMINI_API_KEY: 'k' }); for (const u of [undefined, null, {}, { input: 0, output: 5 }, { input: 5 }, { input: 5, output: NaN }, { input: 5, output: 5, total: 11 }, { input: -5, output: 5 }]) assert.equal(actualUsd(ai, u), null, JSON.stringify(u)); near(actualUsd(ai, { input: 5, output: 5, total: 10 }), 14e-6);
});
test('prices: a run is reserved and settled at the price of the model it asks, never of the default', async (t) => {
  const paid = (model, rate, env, reply = () => geminiReply()) => ({ model, rate, env, reply }), dear = [10, 50], gemini = { GEMINI_API_KEY: KEY, AI_MODELS: 'my-own-model' };
  for (const { model, rate: [input, output], env, reply } of [paid('gemini-3.5-flash-lite', [0.3, 2.5], gemini), paid('gemini-3.8-flash', [1.5, 7.5], gemini), paid('my-own-model', dear, gemini), paid('gpt-6.2-sol', [2, 10], { OPENAI_API_KEY: KEY }, () => chatReply()), paid('claude-opus-5-5', [4, 20], { ANTHROPIC_API_KEY: KEY }, () => anthropicReply()), paid('second', dear, { ...REMOTE, AI_MODELS: 'second' }, () => chatReply())]) {
    const a = setup(t, env, fakeFetch(reply)); await a.inspect({ model }); const [{ url, body }] = a.fetchImpl.calls, [s] = a.db.all('SELECT * FROM spend_events'); assert.equal(env.GEMINI_API_KEY ? url.split('/models/')[1] : body.model, env.GEMINI_API_KEY ? `${model}:generateContent` : model);
    assert.deepEqual([s.model, s.status], [model, 'settled']); near(s.actual_usd, (1000 * input + 600 * output) / 1e6); assert.ok(s.est_usd > (2 * 5000 * input + 8192 * output) / 1e6, `${model}: ${s.est_usd} is too little`);
  }
  const b = setup(t, gemini, fakeFetch(() => geminiReply()), { monthlyBudgetUsd: 0.05 }); assert.equal((await failure(b.inspect({ model: 'gemini-3.8-flash' }))).code, 'budget_limit'); await b.inspect(); assert.equal(b.fetchImpl.calls.length, 1); // the limit knows the difference too
  const c = setup(t, gemini, fakeFetch(() => errorReply(404, 'no'))), e = await failure(c.inspect({ model: 'my-own-model' })); assert.match(e.message, /does not offer the chosen model to this key/); assert.doesNotMatch(e.message, /my-own/); // only names that are the app's own are repeated
  const free = setup(t, { ...LOCAL, AI_MODELS: 'second', AI_COST_PER_EVAL_USD: '0.02' }, fakeFetch(() => chatReply())); await free.inspect({ model: 'second' }); assert.equal(free.spend()[0].actual_usd, 0.02); // the owner's own price holds for the whole server
});
test('prices: every paid model the app offers by itself is on the price list', () => {
  for (const env of [{ GEMINI_API_KEY: 'k' }, { OPENAI_API_KEY: 'k' }, { ANTHROPIC_API_KEY: 'k' }]) { const est = (model) => estimateUsd(config(env, model), { chars: 3000, images: 2, maxOut: 1000 }); for (const { id } of modelsOf(config(env))) assert.ok(est(id) < est('not on the list'), id); }
});
test('the monthly limit is checked before every request, the fallback included', async (t) => {
  const a = setup(t, { GEMINI_API_KEY: KEY }, fakeFetch(() => geminiReply()), { monthlyBudgetUsd: 0.001 }), e = await failure(a.inspect()); assert.deepEqual([e.code, a.fetchImpl.calls.length, a.spend().length], ['budget_limit', 0, 0]); assert.match(e.message, /MONTHLY_BUDGET_USD/);
  let b; b = setup(t, { ...REMOTE, AI_COST_PER_EVAL_USD: '1' }, fakeFetch(() => { b.db.insert('spend_events', { id: 'x', month: '2026-12', provider: 'p', model: 'm', status: 'settled', est_usd: 1, actual_usd: 1, created_at: 1, updated_at: 1 }); return NO_SCHEMA(); }, () => chatReply()), { monthlyBudgetUsd: 1.5, now: () => new Date('2026-12-30') }); // someone else spent it meanwhile
  assert.equal((await failure(b.inspect())).code, 'budget_limit'); assert.equal(b.fetchImpl.calls.length, 1); assert.deepEqual(statuses(b), ['released', 'settled']);
  const free = setup(t, { GEMINI_API_KEY: KEY }, fakeFetch(() => geminiReply()), { monthlyBudgetUsd: 0 }); await free.inspect(); // 0 turns the limit off
  const both = setup(t, { ...REMOTE, AI_COST_PER_EVAL_USD: '1' }, fakeFetch(() => chatReply()), { monthlyBudgetUsd: 1.5 }), done = await Promise.allSettled([both.inspect(), both.inspect()]); assert.deepEqual(done.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
});
test('a gateway on this machine counts against the limit until it is said to be free', async (t) => {
  const a = setup(t, LOCAL, fakeFetch(() => chatReply()), { monthlyBudgetUsd: 0.01 }); assert.equal((await failure(a.inspect())).code, 'budget_limit'); assert.deepEqual([a.fetchImpl.calls.length, a.spend()], [0, []]);
  const b = setup(t, LOCAL, fakeFetch(() => chatReply())); await b.inspect(); assert.equal(b.spend()[0].status, 'settled'); near(b.spend()[0].actual_usd, (1000 * 10 + 600 * 50) / 1e6); // its own counts, at the high price
  const free = setup(t, { ...LOCAL, AI_COST_PER_EVAL_USD: '0' }, fakeFetch(() => chatReply()), { monthlyBudgetUsd: 0.01 }); await free.inspect(); assert.deepEqual(free.spend().map((s) => ({ ...s })), [{ status: 'settled', est_usd: 0, actual_usd: 0 }]);
});
test('a clear refusal gives the money back; everything unclear keeps it reserved', async (t) => {
  for (const status of [400, 401, 403, 404]) { const a = setup(t, { OPENAI_API_KEY: KEY }, fakeFetch(() => errorReply(status, 'no'))); await failure(a.inspect()); assert.deepEqual(statuses(a), ['released'], String(status)); assert.equal(a.vision.budget().spent_usd, 0); }
  for (const reply of [() => errorReply(429, 'slow down'), () => errorReply(500, 'oops'), () => new Response('<html>', { status: 400 }), () => new Response('<html>'), () => Response.json({ error: { message: 'late' } }), () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); }]) { const a = setup(t, { OPENAI_API_KEY: KEY }, fakeFetch(reply)); await failure(a.inspect()); assert.deepEqual(statuses(a), ['reserved']); assert.ok(a.vision.budget().spent_usd > 0); }
  for (const code of ['ECONNREFUSED', 'ENOTFOUND']) { const a = setup(t, REMOTE, fakeFetch(() => { throw Object.assign(new TypeError('fetch failed'), { cause: { code } }); })); assert.match((await failure(a.inspect())).message, new RegExp(code)); assert.deepEqual(statuses(a), ['released']); } // it never left
  const odd = setup(t, { OPENAI_API_KEY: KEY }, fakeFetch(() => chatReply(undefined, { usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 99 } }))); await odd.inspect(); assert.deepEqual(odd.spend().map((s) => [s.status, s.actual_usd]), [['reserved', null]]);
  const bad = setup(t, { OPENAI_API_KEY: 'k\u0000一' }, fakeFetch(() => chatReply())); assert.equal((await failure(bad.inspect())).code, 'bad_key'); assert.deepEqual(bad.spend(), []);
});
test('a timeout or a stop ends the request and leaves the budget reserved', async (t) => {
  const a = setup(t, { GEMINI_API_KEY: KEY }, fakeFetch(hang), { timeoutMs: 30 }), late = await failure(a.inspect()); assert.deepEqual([late.code, statuses(a)], ['timeout', ['reserved']]);
  const b = setup(t, { GEMINI_API_KEY: KEY }, fakeFetch(hang)), stop = new AbortController(), going = failure(b.inspect({ signal: stop.signal })); await until(() => b.fetchImpl.calls.length); stop.abort('Deleted.'); assert.deepEqual([(await going).code, statuses(b)], ['stopped', ['reserved']]);
  assert.equal((await failure(b.inspect({ signal: AbortSignal.abort() }))).code, 'stopped'); assert.equal(b.fetchImpl.calls.length, 1); // stopped before it was sent: nothing reserved
  assert.equal(b.spend().length, 1);
});

test('an answer without an end is cut off at 2 MiB, whatever its status, and stays reserved', async (t) => {
  const MiB = 1024 * 1024; let sent = 0, cancelled = 0;
  const stream = () => new ReadableStream({ pull(c) { sent += MiB / 4; c.enqueue(new Uint8Array(MiB / 4).fill(32)); }, cancel() { cancelled++; } }); // would go on forever
  for (const init of [{ status: 200 }, { status: 500 }, { status: 400 }, { status: 200, headers: { 'content-length': String(2 * MiB + 1) } }, { status: 500, headers: { 'content-length': String(9 * MiB) } }]) {
    sent = cancelled = 0; const a = setup(t, { OPENAI_API_KEY: KEY }, fakeFetch(() => new Response(stream(), init))), e = await failure(a.inspect());
    assert.deepEqual([e.code, e.message, cancelled, statuses(a)], ['too_large', 'The AI provider returned a response that was too large.', 1, ['reserved']], JSON.stringify(init)); assert.ok(sent <= (init.headers ? MiB / 4 : 2.5 * MiB), `${sent} read`); assert.ok(a.vision.budget().spent_usd > 0);
  }
  const padded = await chatReply().text(), fits = padded + ' '.repeat(2 * MiB - padded.length), ok = setup(t, { OPENAI_API_KEY: KEY }, fakeFetch(() => new Response(fits))); assert.equal((await ok.inspect()).summary, 'A clean card.'); assert.equal((await failure(setup(t, { OPENAI_API_KEY: KEY }, fakeFetch(() => new Response(`${fits} `))).inspect())).code, 'too_large');
  const none = setup(t, { OPENAI_API_KEY: KEY }, fakeFetch(() => new Response(null))); assert.equal((await failure(none.inspect())).code, 'provider');
});
test('no key ever shows up in an error', async (t) => {
  const quoted = `bad ${KEY} and ${encodeURIComponent(KEY)} other-secret Bearer abc.def sk-proj-123*** AIzaSyFAKE-1`; const check = (e) => { for (const s of [KEY, encodeURIComponent(KEY), 'other-secret', 'abc.def', 'sk-proj', 'AIzaSy']) assert.ok(!`${e.message} ${e.detail}`.includes(s), s); };
  for (const reply of [() => errorReply(400, quoted), () => errorReply(401, quoted), () => errorReply(500, quoted), () => { throw Object.assign(new TypeError(quoted), { cause: { message: quoted } }); }]) check(await failure(setup(t, { OPENAI_API_KEY: KEY, ANTHROPIC_API_KEY: 'other-secret', AI_PROVIDER: 'openai' }, fakeFetch(reply)).inspect()));
  assert.equal(redact('a\n\tb', []), 'a b'); assert.equal(redact('x'.repeat(500)).length, 300);
});
test('no path, email address or token of any kind survives redact, and it stays fast on a flood', () => {
  const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjF9.c2ln';
  for (const [text, left] of [['open /home/example-user/.auth failed', 'open [hidden] failed'], ['at file:///Users/example/app.mjs:12:3', 'at file://[hidden]:12:3'], ['(/tmp/x/y)', '([hidden])'], ['"C:\\Users\\example\\auth.json"', '"[hidden]"'], ['at C:\\Program Files\\Jane Doe\\claude.exe failed: 2', 'at [hidden] failed: 2'], ['C:\\\\Users\\\\Jane Doe\\\\x, D:\\', '[hidden], [hidden]'], ['for user@example.com.', 'for [hidden].'], [`access_token=${jwt} next`, '[hidden] next'], ['{"refresh_token": "opaque-1","id_token":"opaque-2"}', '{"[hidden]","[hidden]"}'], [`bare ${jwt} end`, 'bare [hidden] end'], [`Authorization: Bearer opaque`, 'Authorization: [hidden]'], ['prefix such as /v1, and https://ai.example.com/v1', 'prefix such as /v1, and https://ai.example.com/v1']]) assert.equal(redact(text), left);
  const at = Date.now(); for (const flood of ['x', 'C:\\', 'C:\\a b ', '\\', 'a@', '.', '/home', 'a.', 'eyJ', 'access_token ']) redact(flood.repeat(1024 * 1024 / flood.length), [], Infinity); assert.ok(Date.now() - at < 5000 * SLOW, `${Date.now() - at} ms`);
});
test('an answer that was refused, cut off or empty is an error, not a grade', async (t) => {
  for (const [env, reply, code] of [[{ GEMINI_API_KEY: 'k' }, () => geminiReply(undefined, { promptFeedback: { blockReason: 'SAFETY' } }), 'refused'], [{ GEMINI_API_KEY: 'k' }, () => geminiReply(undefined, { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{' }] } }] }), 'too_long'], [{ GEMINI_API_KEY: 'k' }, () => geminiReply(undefined, { candidates: [] }), 'no_answer'], [{ OPENAI_API_KEY: 'k' }, () => chatReply(undefined, { choices: [{ message: { refusal: 'no' } }] }), 'refused'], [{ OPENAI_API_KEY: 'k' }, () => chatReply(undefined, { choices: [{ finish_reason: 'length', message: { content: '{' } }] }), 'too_long'], [{ ANTHROPIC_API_KEY: 'k' }, () => anthropicReply(undefined, { stop_reason: 'refusal' }), 'refused'], [{ ANTHROPIC_API_KEY: 'k' }, () => anthropicReply(undefined, { stop_reason: 'max_tokens' }), 'too_long'], [{ OPENAI_API_KEY: 'k' }, () => chatReply('not json'), 'bad_output']]) assert.equal((await failure(setup(t, env, fakeFetch(reply)).inspect())).code, code);
  assert.equal((await failure(setup(t, {}, fakeFetch(() => geminiReply())).inspect())).code, 'not_configured');
});
test('the answer is checked field by field, and photos it made up point at nothing', () => {
  const finding = (more) => ({ photo_id: 'id-front', location: 'top-left corner', description: 'soft', severity: 'minor', ...more }), answer = (...findings) => { const a = visionAnswer(); a.pillars.corners.findings = findings; return a; }, read = (a) => readVision(JSON.stringify(a), ['id-front']);
  assert.deepEqual(read(answer(finding(), finding({ photo_id: 'made-up' }), finding({ photo_id: '' }), finding({ photo_id: 7 }))).pillars.corners.findings.map((f) => f.photo_id), ['id-front', null, null, null]);
  const long = read({ ...answer(...Array(30).fill(finding({ description: 'x'.repeat(5000) }))), cannot_verify: Array(50).fill('y'), summary: 'z'.repeat(5000), extra: 1 }); assert.deepEqual([long.pillars.corners.findings.length, long.pillars.corners.findings[0].description.length, long.cannot_verify.length, long.summary.length, long.extra], [8, 400, 8, 800, undefined]);
  const bad = (change) => { const a = answer(finding()); change(a); assert.throws(() => read(a), { code: 'bad_output' }); }, c = (a) => a.pillars.corners;
  for (const v of [0, 11, 8.5, '8', null, undefined]) { bad((a) => { c(a).approx_min = v; }); bad((a) => { c(a).approx_max = v; }); } bad((a) => { c(a).approx_min = 9; c(a).approx_max = 8; });
  for (const v of ['severe', '', null, undefined]) bad((a) => { c(a).findings[0].severity = v; }); bad((a) => { c(a).findings[0].location = 5; }); bad((a) => { c(a).findings[0] = null; }); bad((a) => { c(a).findings = {}; }); bad((a) => { delete c(a).summary; });
  bad((a) => { delete a.pillars.surface; }); bad((a) => { a.pillars = []; }); bad((a) => { a.photo_quality.blur_detected = 'no'; }); bad((a) => { delete a.photo_quality; }); bad((a) => { a.cannot_verify = 'x'; }); bad((a) => { delete a.summary; }); for (const text of ['null', '[]', '5', '', '{']) assert.throws(() => readVision(text, []), { code: 'bad_output' });
});
test('the JSON is found in whatever the model says around it', () => {
  const good = visionAnswer(), json = JSON.stringify(good), pretty = JSON.stringify(good, null, 2), fence = (s, lang = 'json') => `\`\`\`${lang}\n${s}\n\`\`\``, read = (s) => readVision(s, ['id-front']), want = read(json);
  const draft = JSON.stringify(visionAnswer({}, { summary: 'A draft.' })), other = '{"note":"no card here"}';
  for (const said of [
    fence(pretty), fence(pretty, ''), fence(pretty, 'JSON'), fence(pretty, 'js'), `Here is the result:\n\n${fence(pretty)}\n\nLet me know if you need more.`, `Here it is: ${pretty}\nHope that helps!`,
    `I used { as a mark. ${json}`, `A stray {" quote. ${json}`, `In the shape {not json}: ${json} and {done}.`, `{{${json}}}`, `Open { first. ${json} And closed } last.`, `${json} {`, `A \`\`\` too many. ${fence(json)}`,
    `${other}\n${json}`, `${json}\n${other}\n{}`, `${fence(json)}\n${fence(other)}`, `${fence(other)}\n${json}`, `${json}\n${fence(other)}`, `${draft}\n${json}`, `${fence(draft)}\n${fence(json)}`,
  ]) assert.deepEqual(read(said), want, said);
  const summary = 'A "{" or } here, \\ there, {"pillars": {}} and ```json {} ``` too. \\"', odd = JSON.stringify(visionAnswer({}, { summary })); for (const said of [odd, `So: ${odd} That is {all}.`, `So:\n${fence(odd)}\nDone.`]) assert.equal(read(said).summary, summary);
  const no = { code: 'bad_output', status: 502, message: /not valid JSON/ }; for (const said of ['not json', '', '{', '{ "pillars": ', 'Here: {"pillars": {"centering": ', 'So {this} is {it}.', fence('[1]'), fence('nope'), undefined, null, 5, {}, good]) assert.throws(() => read(said), no, String(said));
  for (const said of ['null', '[]', '5', '"{}"', `Here: ${other}`, json.slice(0, -1), fence(json.slice(0, -20))]) assert.throws(() => read(said), { code: 'bad_output' }, said);
});
test('of several answers the last one counts, fenced or not, and never one from inside another', () => {
  const json = (summary) => JSON.stringify(visionAnswer({}, { summary })), fence = (s) => `\`\`\`json\n${s}\n\`\`\``, read = (s) => readVision(s, []).summary, draft = json('Draft.'), final = json('Final.');
  for (const [one, two] of [[fence(draft), final], [draft, fence(final)], [fence(draft), fence(final)], [draft, final], [fence('{"pillars":{}}'), final], ['{"pillars":{}}', fence(final)]]) assert.equal(read(`First: ${one}\nCorrected: ${two}\nDone.`), 'Final.', one);
  const quoting = `Not like ${fence('{"pillars":{}}')} at all.`; assert.equal(read(`So: ${json(quoting)} Done.`), quoting);
});
test('a later answer that is cut off or broken is an error, never the draft before it', () => {
  const json = (summary) => JSON.stringify(visionAnswer({}, { summary })), draft = json('Draft.'), final = json('Final.'), comma = `${final.slice(0, -1)},}`, early = final.slice(0, final.indexOf('"pillars"'));
  for (const broken of [final.slice(0, -1), comma, early, `\`\`\`json\n${comma}\n\`\`\``]) {
    assert.throws(() => readVision(`${draft}\nCorrected:\n${broken}`, []), { code: 'bad_output', message: /not valid JSON/ }, broken);
    assert.equal(readVision(`${draft}\nCorrected:\n${broken}\nAgain:\n${final}`, []).summary, 'Final.', broken); // a good one after it makes up for it
  }
  for (const note of ['Note: ask about {other cards} too.', 'I filled in {pillars}. {', '{"note":"done"}']) assert.equal(readVision(`${final}\n${note}`, []).summary, 'Final.', note);
});
test('a search that had to give up is an error, never the draft it had found by then', () => {
  const json = (summary) => JSON.stringify(visionAnswer({}, { summary })), said = (braces) => `${json('Draft.')} ${'{'.repeat(braces)}${' '.repeat(1_900_000)}${json('Final.')}`;
  assert.ok(said(30).length < 2 * 1024 * 1024); assert.throws(() => readVision(said(30), []), { code: 'bad_output', message: /not valid JSON/ }); assert.equal(readVision(said(3), []).summary, 'Final.');
});
test('a flood of braces or fences does not keep the server busy', () => {
  const at = Date.now(), size = 2 * 1024 * 1024; for (const flood of ['{', '{"a":', '{"\\"', '{}', '{x}', '```', '```json ', '"{']) assert.throws(() => readVision(`x ${flood.repeat(size / flood.length)}`, []), { code: 'bad_output' });
  assert.throws(() => readVision(`\`\`\`json${' '.repeat(size)}`, []), { code: 'bad_output' }); assert.ok(Date.now() - at < 10_000 * SLOW, `${Date.now() - at} ms`);
});
