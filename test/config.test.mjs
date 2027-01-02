import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HTTP_PROVIDERS, MAX_MODELS, allowedHosts, badApiModelName, defaultModel, loadDotEnv, modelsOf, readAi as readAll, readConfig } from '../src/config.mjs';
import { KEY, WINDOWS, systemEnv, tempDir, until } from '../support/helpers.mjs';

const PASSWORD = 'correct horse', LAN = '192.168.1.50';
const refused = (env, words) => assert.throws(() => readConfig(env), (e) => { assert.match(e.message, words); return true; }, JSON.stringify(env));

test('the defaults are this computer only, without a password and without AI', () => {
  const c = readConfig({}); assert.deepEqual([c.host, c.port, c.password, c.trustProxy, c.monthlyBudgetUsd, c.ai.state], ['127.0.0.1', 3034, '', false, 10, 'disabled']); assert.deepEqual([...c.hosts], ['127.0.0.1:3034', 'localhost:3034', '[::1]:3034']);
  for (const HOST of ['localhost', '::1', '[::1]', ' 127.0.0.1 ', '']) assert.equal(readConfig({ HOST }).hosts.size, 3, HOST);
});
test('nothing opens to a network without a password and a list of names', () => {
  for (const HOST of ['0.0.0.0', '::', '[::]', LAN, 'mybox.local', '127.0.0.1.evil.com', '0', '*']) refused({ HOST, ALLOWED_HOSTS: 'x' }, /APP_PASSWORD[\s\S]*ALLOWED_HOSTS/);
  refused({ HOST: LAN, APP_PASSWORD: 'short' }, /at least 8/); refused({ APP_PASSWORD: 'short' }, /at least 8/); refused({ TRUST_PROXY: '1' }, /password/); refused({ ALLOWED_HOSTS: 'cards.example.com' }, /password/); // loopback, but a proxy brings the outside in
  for (const HOST of ['0.0.0.0', '::']) { refused({ HOST, APP_PASSWORD: PASSWORD }, /ALLOWED_HOSTS must say/); refused({ HOST, ALLOW_UNAUTHENTICATED_LAN: '1' }, /ALLOWED_HOSTS must say/); }
  assert.ok(readConfig({ ALLOWED_HOSTS: 'localhost:8080' })); assert.ok(readConfig({ HOST: LAN, ALLOW_UNAUTHENTICATED_LAN: '1' })); refused({ HOST: LAN, ALLOW_UNAUTHENTICATED_LAN: '0' }, /password/); assert.equal(readConfig({ TRUST_PROXY: '1', APP_PASSWORD: PASSWORD }).trustProxy, true);
  assert.deepEqual([...readConfig({ HOST: LAN, APP_PASSWORD: PASSWORD }).hosts], [`${LAN}:3034`]); assert.deepEqual([...readConfig({ HOST: '0.0.0.0', APP_PASSWORD: PASSWORD, ALLOWED_HOSTS: ` ${LAN}:3034, Cards.Example.com ` }).hosts], [`${LAN}:3034`, 'cards.example.com', 'cards.example.com:3034']);
  assert.deepEqual([...allowedHosts('fd00::1', 80, ['[fd00::2]'])], ['[fd00::1]:80', '[fd00::2]', '[fd00::2]:80']);
});
test('what cannot be read is refused, not guessed', () => {
  for (const e of ['*', 'http://x', '*.example.com', 'a b', 'x:port', 'x/y']) refused({ APP_PASSWORD: PASSWORD, ALLOWED_HOSTS: e }, /not a host name/);
  for (const PORT of ['x', '0', '70000', '1.5']) refused({ PORT }, /PORT/); for (const MONTHLY_BUDGET_USD of ['ten', '-1', 'Infinity']) refused({ MONTHLY_BUDGET_USD }, /MONTHLY_BUDGET_USD/); assert.equal(readConfig({ MONTHLY_BUDGET_USD: '0' }).monthlyBudgetUsd, 0);
});
test('.env fills in what is not set already', (t) => {
  const file = path.join(tempDir(t), '.env'), env = { PORT: '1', EMPTY: '' }; writeFileSync(file, 'PORT=2\nEMPTY=x\nAI_MODEL=m # comment\n'); loadDotEnv(file, env); loadDotEnv(`${file}-missing`, env); assert.deepEqual(env, { PORT: '1', EMPTY: '', AI_MODEL: 'm' });
  const windows = {}; writeFileSync(file, "CLAUDE_BIN=C:\\Program Files\\new tools\\claude.exe\r\nCODEX_BIN='C:\\tools\\codex.js'\r\nPORT=1\r\n"); loadDotEnv(file, windows); assert.deepEqual(windows, { CLAUDE_BIN: 'C:\\Program Files\\new tools\\claude.exe', CODEX_BIN: 'C:\\tools\\codex.js', PORT: '1' });
});

/** The default route on its own: what is in .env for it, and what it has on offer. */
const readAi = (env) => { const { routes, ...ai } = readAll(env), route = routes[ai.provider]; return ai.state === 'ready' ? { ...route, ...ai, model: defaultModel(route), records: modelsOf(route), models: modelsOf(route).map((m) => m.id) } : ai; };
const URL_ = 'http://127.0.0.1:11434/v1', LOCAL = { AI_BASE_URL: URL_, AI_MODEL: 'some-vision-model' };
test('AI: each provider is found by its own key, with its default model', () => {
  for (const [env, provider, model] of [[{ GEMINI_API_KEY: 'k' }, 'gemini', 'gemini-3.5-flash-lite'], [{ OPENAI_API_KEY: 'k' }, 'openai', 'gpt-6-luna'], [{ ANTHROPIC_API_KEY: 'k' }, 'anthropic', 'claude-sonnet-4-6'], [LOCAL, 'openai-compatible', 'some-vision-model']]) { const c = readAi(env); assert.deepEqual([c.state, c.provider, c.model], ['ready', provider, model]); }
  assert.equal(readAi({ GEMINI_API_KEY: 'k', AI_MODEL: 'other' }).model, 'other'); for (const name of ['compatible', 'local', ' OpenAI-Compatible ']) assert.equal(readAi({ ...LOCAL, AI_PROVIDER: name }).provider, 'openai-compatible', name);
  assert.deepEqual([readAi({}).state, readAi({ GEMINI_API_KEY: '  ' }).state, readAi({ AI_API_KEY: 'k' }).state], ['disabled', 'disabled', 'disabled']); assert.match(readAi({}).error, /Centering-only mode/);
});
const invalid = (env, words) => { const c = readAi(env); assert.equal(c.state, 'invalid', JSON.stringify(env)); assert.match(c.error, words); assert.equal(c.apiKey, undefined); return c; };
test('AI: two keys without a choice is a mistake, never a guess', () => {
  const both = { GEMINI_API_KEY: 'gem-key', OPENAI_API_KEY: 'oa-key' }; assert.doesNotMatch(invalid(both, /More than one.*gemini, openai.*AI_PROVIDER/).error, /-key/); invalid({ ...LOCAL, ANTHROPIC_API_KEY: 'k' }, /More than one/); invalid({ AI_PROVIDER: 'gemini,openai', ...both }, /takes one name/);
  const c = readAi({ ...both, AI_PROVIDER: 'openai' }); assert.deepEqual([c.provider, c.apiKey, c.secrets], ['openai', 'oa-key', ['gem-key', 'oa-key']]); // the unused key is still hidden from messages
  invalid({ ...both, AI_PROVIDER: 'anthropic' }, /ANTHROPIC_API_KEY is empty/); for (const AI_PROVIDER of ['grok', 'constructor', 'toString']) invalid({ GEMINI_API_KEY: 'k', AI_PROVIDER }, /not a known provider/); assert.equal(readConfig(both).ai.state, 'invalid'); // and the server still starts
});
test('AI: a server address has to be plain and complete', () => {
  for (const AI_BASE_URL of ['127.0.0.1:11434', 'ftp://x/v1', 'file:///etc/passwd', 'nonsense', '/v1']) invalid({ ...LOCAL, AI_BASE_URL }, /full http/); for (const AI_BASE_URL of [`${URL_}?a=1`, `${URL_}?`, `${URL_}#`, `${URL_}#x`]) invalid({ ...LOCAL, AI_BASE_URL }, /\? or #/);
  for (const AI_BASE_URL of ['http://user:secret@x/v1', 'http://user@x/v1']) assert.doesNotMatch(invalid({ ...LOCAL, AI_BASE_URL }, /username or password/).error, /secret/); invalid({ AI_BASE_URL: URL_ }, /AI_MODEL/); invalid({ ...LOCAL, AI_OUTPUT_MODE: 'xml' }, /AI_OUTPUT_MODE/);
  for (const AI_COST_PER_EVAL_USD of ['-1', 'free', 'Infinity']) invalid({ ...LOCAL, AI_COST_PER_EVAL_USD }, /AI_COST_PER_EVAL_USD/); assert.equal(readAi({ ...LOCAL, AI_COST_PER_EVAL_USD: '0' }).costPerEvalUsd, 0); assert.equal(readAi(LOCAL).costPerEvalUsd, null);
  assert.deepEqual([readAi({ ...LOCAL, AI_BASE_URL: `${URL_}//` }).baseUrl, readAi(LOCAL).outputMode, readAi({ ...LOCAL, AI_OUTPUT_MODE: 'PROMPT' }).outputMode], [URL_, 'auto', 'prompt']);
});

test('AI: a subscription CLI runs only when it is asked for by name, and no key goes near it', () => {
  for (const [names, provider, model] of [[['agy', 'Antigravity'], 'agy', 'Gemini Helium (High)'], [['claude', 'claude-cli'], 'claude', 'sonnet'], [['codex', ' CODEX-CLI '], 'codex', 'gpt-6-astra']]) for (const AI_PROVIDER of names) {
    const c = readAi({ AI_PROVIDER, GEMINI_API_KEY: 'gem-key', ANTHROPIC_API_KEY: 'an-key' }); assert.deepEqual([c.state, c.provider, c.model, c.bin, c.billing, c.apiKey, c.baseUrl, c.secrets], ['ready', provider, model, provider, 'subscription', '', '', ['gem-key', 'an-key']], AI_PROVIDER);
  }
  assert.equal(readAi({ AGY_BIN: 'agy', CLAUDE_BIN: 'claude', CODEX_BIN: '/usr/bin/codex' }).state, 'disabled'); const http = readAi({ GEMINI_API_KEY: 'k', AGY_BIN: '/x/agy' }); assert.deepEqual([http.provider, http.bin, http.billing], ['gemini', '', 'api']); assert.deepEqual([readAi(LOCAL).bin, readAi(LOCAL).billing], ['', 'api']);
  assert.deepEqual([readAi({ AI_PROVIDER: 'claude', AI_MODEL: 'opus', CLAUDE_BIN: '/opt/tools/claude-2.1' }).model, readAi({ AI_PROVIDER: 'claude', CLAUDE_BIN: '/opt/tools/claude-2.1' }).bin], ['opus', '/opt/tools/claude-2.1']);
});
test('AI: a program name that a shell could read as more than a name is turned away', () => {
  for (const bin of ['a b', 'agy;id', '$(id)', '`id`', 'a|b', 'a&b', 'a>b', 'a\nb', 'a\0b', '"agy"', "a'b", '~/agy', 'agy*', '-agy', './agy', 'bin/agy', 'a\\b']) for (const who of ['agy', 'claude', 'codex']) { const name = `${who.toUpperCase()}_BIN`; assert.ok(!invalid({ AI_PROVIDER: who, [name]: bin }, new RegExp(`${name}.*program name or a full path`)).error.includes(bin)); }
  assert.equal(readAi({ AI_PROVIDER: 'agy', AGY_BIN: ' ' }).bin, 'agy'); invalid({ AI_PROVIDER: 'claude', AI_MODEL: '--flag' }, /AI_MODEL/);
});
test('AI: the quota reserve and the plan name for agy', () => {
  const agy = (o) => readAi({ AI_PROVIDER: 'agy', ...o }); assert.deepEqual([agy().quotaReserve, agy().requireTier, agy({ AGY_QUOTA_RESERVE: '0' }).quotaReserve, agy({ AGY_QUOTA_RESERVE: '0.95' }).quotaReserve, agy({ AGY_REQUIRE_TIER: ' My Plan ' }).requireTier], [0.03, '', 0, 0.95, 'My Plan']);
  for (const AGY_QUOTA_RESERVE of ['-0.1', '0.96', 'x', 'Infinity', 'NaN']) invalid({ AI_PROVIDER: 'agy', AGY_QUOTA_RESERVE }, /AGY_QUOTA_RESERVE/); for (const AGY_REQUIRE_TIER of ['x'.repeat(121), 'a\nb']) invalid({ AI_PROVIDER: 'agy', AGY_REQUIRE_TIER }, /AGY_REQUIRE_TIER/);
});

const OFFERED = { // provider → what is in the list without any setting
  gemini: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'], openai: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol'], anthropic: ['claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'],
  claude: ['sonnet', 'opus', 'haiku'], codex: ['gpt-6-astra', 'gpt-5.6-luna'],
};
const using = (AI_PROVIDER, more) => ({ AI_PROVIDER, GEMINI_API_KEY: 'k', OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', ...more });
test('AI: the models on offer: the default first, then the known ones, then AI_MODELS, each once', () => {
  for (const [who, models] of Object.entries(OFFERED)) {
    assert.deepEqual(readAi(using(who)).models, models, who); const last = models.at(-1);
    assert.deepEqual(readAi(using(who, { AI_MODEL: last })).models, [last, ...models.slice(0, -1)], who); // still first, and not twice
    assert.deepEqual(readAi(using(who, { AI_MODEL: 'mine', AI_MODELS: ` x/y:1 ,, mine,${last}, x/y:1, z ,` })).models, ['mine', ...models, 'x/y:1', 'z'], who);
  }
  assert.deepEqual(readAi(LOCAL).models, ['some-vision-model']); assert.deepEqual(readAi({ ...LOCAL, AI_MODELS: 'b, a,b' }).models, ['some-vision-model', 'b', 'a']); invalid({ AI_BASE_URL: URL_, AI_MODELS: 'b' }, /AI_MODEL/); // a list is not a default
});
test('AI: a list of models that cannot be right turns AI off, without repeating what was written', () => {
  for (const who of Object.keys(OFFERED)) for (const bad of ['x'.repeat(121), 'a\nb', 'a\u0000b', 'a\u007fb']) assert.ok(!invalid(using(who, { AI_MODELS: `fine,${bad}` }), /^AI_MODELS.*120 characters/).error.includes(bad)); assert.equal(readAi(using('gemini', { AI_MODELS: 'x'.repeat(120) })).models.at(-1).length, 120);
  for (const who of ['agy', 'claude', 'codex']) invalid(using(who, { AI_MODELS: 'fine,--flag' }), /^AI_MODELS/);
  const many = (n) => Array.from({ length: n }, (_, i) => `m${i}`).join(); assert.equal(readAi(using('gemini', { AI_MODELS: many(48) })).models.length, 50); invalid(using('gemini', { AI_MODELS: many(49) }), /AI_MODELS.*50 models/);
  for (const o of [{ AI_MODEL: 'Gemini Orchestrator (High)' }, { AI_MODELS: 'Gemini Helium (Low), gemini-ORCHESTRATOR-high' }]) invalid(using('agy', o), /Orchestrator/); assert.equal(readAi(using('claude', { AI_MODELS: 'orchestrator' })).state, 'ready');
});
test('AI: AI_MODEL follows the same rule as AI_MODELS, for every provider', () => {
  const all = [...[...Object.keys(OFFERED), 'agy'].map((who) => using(who)), { ...LOCAL, AI_PROVIDER: 'openai-compatible' }]; assert.equal(all.length, 7);
  for (const env of all) {
    for (const bad of ['x'.repeat(121), 'a\nb', 'a\u0000b', 'a\u007fb']) assert.ok(!invalid({ ...env, AI_MODEL: bad }, /^AI_MODEL in .*120 characters/).error.includes(bad));
    assert.equal(readAi({ ...env, AI_MODEL: 'x'.repeat(120) }).model.length, 120, env.AI_PROVIDER);
    if (['agy', 'claude', 'codex'].includes(env.AI_PROVIDER)) invalid({ ...env, AI_MODEL: '--flag' }, /^AI_MODEL in /); else assert.equal(readAi({ ...env, AI_MODEL: '-name' }).model, '-name', env.AI_PROVIDER);
  }
});
const FIVE = ['low', 'medium', 'high', 'xhigh', 'max'];
test('AI: every model has the efforts it takes, and one to begin with', () => {
  const efforts = (env) => Object.fromEntries(readAi(env).records.map((m) => [m.id, [m.efforts.join(), m.defaultEffort, m.source]])), or = (...e) => ['default', ...e].join();
  assert.deepEqual(efforts(using('claude', { AI_MODELS: 'mine' })), { sonnet: [or(...FIVE), 'high', 'catalog'], opus: [or(...FIVE), 'high', 'catalog'], haiku: ['', null, 'catalog'], mine: ['default', 'default', 'env'] });
  assert.deepEqual(efforts(using('codex', { AI_MODELS: 'mine' })), { 'gpt-6-astra': [or(...FIVE, 'ultra'), 'medium', 'catalog'], 'gpt-5.6-luna': [or(...FIVE), 'medium', 'catalog'], mine: ['default', 'default', 'env'] });
  for (const who of ['gemini', 'openai', 'anthropic']) assert.deepEqual(efforts(using(who, { AI_MODELS: 'mine' })).mine, ['default', 'default', 'env'], who); // nobody knows what it takes, so nothing is made up
  assert.deepEqual(efforts(using('gemini')), { 'gemini-3.5-flash-lite': [or('minimal', 'low', 'medium', 'high'), 'default', 'catalog'], 'gemini-3.8-flash': [or('low', 'medium', 'high'), 'default', 'catalog'] });
  const an = efforts(using('anthropic')); assert.deepEqual([an['claude-haiku-4-5'][0], an['claude-sonnet-4-6'][0], an['claude-opus-5-6'][0]], ['', or('low', 'medium', 'high', 'max'), or(...FIVE)]); for (const e of [efforts(using('openai')), efforts(LOCAL)]) for (const [list] of Object.values(e)) assert.equal(list, or('low', 'medium', 'high', 'xhigh'));
});
test('AI: AI_EFFORT is where a run begins, for the models that take it, and a wrong one is a mistake', () => {
  const begins = (who, more) => readAi(using(who, more)).records.map((m) => m.defaultEffort); assert.deepEqual(begins('claude', { AI_EFFORT: ' MAX ' }), ['max', 'max', null]); assert.deepEqual(begins('claude', { CLAUDE_EFFORT: 'low', AI_EFFORT: 'max' }), ['low', 'low', null]); assert.deepEqual(begins('codex', { AI_EFFORT: 'ultra' }), ['ultra', 'medium']);
  assert.deepEqual(begins('claude', { AI_MODEL: 'haiku', AI_EFFORT: 'default' }), [null, 'default', 'default']); assert.deepEqual(begins('claude', { AI_EFFORT: 'default' }), ['default', 'default', null]); assert.deepEqual(begins('claude', { CLAUDE_EFFORT: 'default', AI_EFFORT: 'max' }), ['default', 'default', null]); assert.deepEqual(begins('codex', { CODEX_EFFORT: 'default' }), ['default', 'default']);
  invalid(using('claude', { AI_MODEL: 'mine', AI_EFFORT: 'high' }), /^AI_EFFORT.*Use one of: default\./); assert.deepEqual(begins('codex', { AI_MODEL: 'mine', AI_EFFORT: 'high' }), ['default', 'high', 'high']); // codex may still list that one itself
  for (const [who, AI_EFFORT] of [['claude', 'ultra'], ['gemini', 'max'], ['openai', 'max'], ['anthropic', 'xhigh'], ['codex', 'sk-not-a-level'], ['agy', 'huge']]) assert.ok(!invalid(using(who, { AI_EFFORT }), /^AI_EFFORT/).error.includes('sk-')); for (const AI_EFFORT of ['', 'default']) assert.equal(readAi(using('agy', { AI_EFFORT })).state, 'ready');
});
test('AI: an effort that the model in .env does not take turns the provider off, and says which model and which effort', () => {
  for (const [who, model, effort, name, words] of [['anthropic', 'claude-haiku-4-5', 'high', 'AI_EFFORT', 'Leave it blank.'], ['anthropic', 'claude-haiku-4-5', 'High', 'ANTHROPIC_EFFORT', 'Leave it blank.'], ['claude', 'haiku', 'low', 'AI_EFFORT', 'Leave it blank.'], ['claude', 'haiku', 'low', 'CLAUDE_EFFORT', 'Leave it blank.'], ['claude', 'claude-haiku-4-5', 'max', 'AI_EFFORT', 'Leave it blank.'],
    ['gemini', 'gemini-3.8-flash', 'minimal', 'GEMINI_EFFORT', 'Use one of: default, low, medium, high.'], ['codex', 'gpt-5.6-luna', 'ultra', 'AI_EFFORT', 'Use one of: default, low, medium, high, xhigh, max.'], ['agy', 'Gemini Neon (High)', 'high', 'AI_EFFORT', 'The effort is part of its name. Leave it blank.']]) {
    const { error } = invalid(using(who, { AI_MODEL: model, [name]: effort }), new RegExp(`^${name} in \\.env asks for the effort "${effort.toLowerCase()}"`)); assert.ok(error.includes(who === 'agy' ? 'the configured model (' : `the model ${model} (`) && error.endsWith(words), error); // agy's names are not the app's own
    for (const fine of ['', ' ', 'default']) assert.equal(readAi(using(who, { AI_MODEL: model, [name]: fine })).state, 'ready', `${model} ${fine}`);
  }
  // One provider with such a mistake leaves the others alone, and a model that is not the one in .env is no mistake.
  const ai = readAll({ AI_API_PROVIDERS: 'gemini,anthropic', GEMINI_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', ANTHROPIC_MODEL: 'claude-haiku-4-5', ANTHROPIC_EFFORT: 'high' }); assert.deepEqual([ai.state, ai.routes.gemini.error], ['ready', undefined]); assert.match(ai.routes.anthropic.error, /^ANTHROPIC_EFFORT/);
  assert.equal(readAi(using('anthropic', { AI_MODELS: 'claude-haiku-4-5', AI_EFFORT: 'high' })).state, 'ready');
});
test('AI: a key where a model name belongs is a mistake, and no message repeats it, nor any other name that the app does not know', () => {
  const keys = ['sk-ant-pasted-0123456789', 'AIzaPasted0123456789', 'ya29.pasted', 'eyJpasted.x.y', 'plain-pasted-key'], all = ['gemini', 'openai', 'anthropic', 'claude', 'codex', 'agy'];
  for (const who of all) for (const key of keys) for (const [name, value] of [['AI_MODEL', key], [`${who.toUpperCase()}_MODEL`, key], ['AI_MODELS', `fine,${key}`]]) for (const AI_EFFORT of ['', 'high']) {
    const { error } = invalid({ ...using(who, { [name]: value, AI_EFFORT }), AI_API_KEY: 'plain-pasted-key' }, new RegExp(`^${name} in \\.env has an API key where a model name belongs`)); assert.doesNotMatch(error, /pasted/i);
  }
  for (const who of ['gemini', 'openai', 'anthropic', 'claude', 'agy']) { const ai = readAll(using(who, { AI_MODEL: 'unheard-of-pasted', AI_EFFORT: 'high' })); assert.match(ai.error, /^AI_EFFORT in .* the configured model \(/); assert.doesNotMatch(JSON.stringify([ai.error, ai.apis]), /pasted/); } // of no known form, so it could be one
  for (const model of ['task-sk-1', 'provider/sk-model', 'gemini-2.5-pro']) assert.equal(readAi(using('openai', { AI_MODEL: model })).state, 'ready', model);
});
test('AI: several at once, each with its own settings, and AI_MODEL only for the default one', () => {
  const env = { AI_API_PROVIDERS: 'openai, local', AI_SUB_PROVIDERS: 'claude-cli,codex', OPENAI_API_KEY: 'oa', GEMINI_API_KEY: 'gem', AI_BASE_URL: URL_, COMPATIBLE_MODEL: 'mine', AI_MODEL: 'opus', AI_MODELS: 'x', CODEX_MODELS: 'y', OPENAI_MODEL: 'gpt-6.2-sol', OPENAI_EFFORT: 'low' }, ai = readAll(env);
  assert.deepEqual([ai.state, ai.provider, Object.keys(ai.routes)], ['ready', 'claude', ['openai', 'openai-compatible', 'agy', 'claude', 'codex']]); assert.deepEqual(Object.values(ai.routes).filter((r) => r.optIn).map((r) => [r.provider, ...modelsOf(r).map((m) => m.id)]), [['openai', 'gpt-6.2-sol', 'gpt-6-luna', 'gpt-6.1-terra'], ['openai-compatible', 'mine'], ['claude', 'opus', 'sonnet', 'haiku', 'x'], ['codex', 'gpt-6-astra', 'gpt-5.6-luna', 'y']]);
  assert.equal(modelsOf(ai.routes.openai)[0].defaultEffort, 'low'); assert.equal(readAll({ ...env, AI_PROVIDER: 'openai' }).provider, 'openai'); assert.deepEqual(Object.keys(readAll({ GEMINI_API_KEY: 'k', AI_SUB_PROVIDER: 'agy' }).routes), ['gemini', 'agy', 'claude', 'codex']); // the one key there is counts too
  assert.deepEqual(Object.keys(readAll({ GEMINI_API_KEY: 'k', OPENAI_API_KEY: 'k', AI_SUB_PROVIDER: 'agy' }).routes), ['agy', 'claude', 'codex']); // which of two is a guess, so neither
  invalid({ AI_API_PROVIDERS: 'gemini,claude', GEMINI_API_KEY: 'k' }, /^AI_API_PROVIDERS.*Use one of: gemini, openai, anthropic, openai-compatible\./); invalid({ AI_SUB_PROVIDERS: 'gemini' }, /^AI_SUB_PROVIDERS.*agy, claude, codex\./); invalid({ AI_SUB_PROVIDER: 'sk-key' }, /^AI_SUB_PROVIDER /);
  const broken = readAll({ AI_API_PROVIDERS: 'gemini,openai', GEMINI_API_KEY: 'k' }); assert.equal(broken.state, 'ready'); assert.match(broken.routes.openai.error, /OPENAI_API_KEY is empty/); // one mistake leaves the others alone
  for (const env of [{}, { AI_PROVIDER: 'grok' }]) assert.deepEqual(Object.values(readAll(env).routes).map((r) => [r.provider, r.optIn]), [['agy', false], ['claude', false], ['codex', false]]); // still there to be turned on in Settings
});
test('AI: the efforts of a model that .env adds: known by its full name, else as .env says, else none but "default"', () => {
  const efforts = (env, id) => readAi(env).records.find((m) => m.id === id).efforts.join(), begins = (env) => readAi(env).records[0].defaultEffort, or = (...e) => ['default', ...e].join();
  const full = using('claude', { AI_MODEL: 'claude-sonnet-4-6', AI_EFFORT: 'high' }); assert.deepEqual([readAi(full).models, begins(full), efforts(full, 'claude-sonnet-4-6')], [['claude-sonnet-4-6', 'sonnet', 'opus', 'haiku'], 'high', or('low', 'medium', 'high', 'max')]); assert.deepEqual(readAi(using('claude')).models, OFFERED.claude); // looked up, not offered
  assert.equal(efforts(using('claude', { AI_MODELS: 'claude-haiku-4-5' }), 'claude-haiku-4-5'), ''); assert.equal(efforts(using('claude', { AI_MODELS: 'claude-opus-5-6', AI_CUSTOM_EFFORTS: 'low' }), 'claude-opus-5-6'), or(...FIVE)); invalid(using('claude', { AI_MODEL: 'claude-sonnet-4-6', AI_EFFORT: 'xhigh' }), /^AI_EFFORT.*Use one of: default, low, medium, high, max\./);
  for (const [who, prefix] of [['claude', 'CLAUDE'], ['codex', 'CODEX'], ['gemini', 'GEMINI'], ['openai', 'OPENAI'], ['anthropic', 'ANTHROPIC'], ['openai-compatible', 'COMPATIBLE']]) {
    const env = { ...using(who, { AI_BASE_URL: URL_ }), AI_MODEL: 'mine' }; assert.equal(efforts(env, 'mine'), who === 'openai-compatible' ? or('low', 'medium', 'high', 'xhigh') : 'default', who);
    for (const name of ['AI_CUSTOM_EFFORTS', `${prefix}_CUSTOM_EFFORTS`]) {
      const mine = { ...env, [name]: ' MAX,low ,default,low' }; assert.deepEqual([efforts(mine, 'mine'), begins(mine), begins({ ...mine, AI_EFFORT: 'max' })], [or('low', 'max'), 'default', 'max'], name); invalid({ ...mine, AI_EFFORT: 'high' }, /^AI_EFFORT.*Use one of: default, low, max\./);
      assert.ok(!invalid({ ...env, [name]: 'low,sk-huge' }, new RegExp(`^${name} in \\.env must be efforts.*Use any of: default, minimal`)).error.includes('sk-'));
    }
    assert.equal(efforts({ ...env, AI_CUSTOM_EFFORTS: 'low', [`${prefix}_CUSTOM_EFFORTS`]: 'high' }, 'mine'), or('high'));
  }
  assert.equal(efforts(using('claude', { AI_CUSTOM_EFFORTS: 'low' }), 'opus'), or(...FIVE)); assert.equal(readAi(using('agy', { AI_CUSTOM_EFFORTS: 'low' })).state, 'ready'); // nothing changes for what is known
  assert.equal(modelsOf(readAll({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'k', AI_CUSTOM_EFFORTS: 'low', CLAUDE_MODEL: 'mine' }).routes.claude)[0].efforts.join(), 'default'); // the general one is about the default provider
});
test('AI: with nobody turned on in .env, AI_MODEL and the like are kept for the program they are about', () => {
  const owner = (env) => readAll(env).shared?.owner; for (const [env, who] of [[{ AI_MODEL: 'opus', AI_MODELS: 'custom-claude' }, 'claude'], [{ AI_MODEL: 'claude-opus-5-6' }, 'claude'], [{ AI_MODEL: 'Gemini Neon (High)' }, 'agy'], [{ AI_MODELS: 'mine, gpt-6-astra' }, 'codex'], [{ AI_MODEL: 'mine' }, null], [{ AI_EFFORT: 'max' }, null], [{}, null], [{ AI_MODEL: 'opus', AI_SUB_PROVIDERS: 'codex' }, undefined], [{ AI_MODEL: 'opus', GEMINI_API_KEY: 'k' }, undefined], [{ AI_MODEL: 'opus', AI_PROVIDER: 'grok' }, undefined]]) assert.equal(owner(env), who, JSON.stringify(env));
  for (const AI_EFFORT of ['ultra', 'default', 'max', 'huge']) for (const AI_MODEL of ['opus', '']) { // a mistake only for the one that it is about in the end, and then always
    const { routes, shared } = readAll({ AI_MODEL, AI_MODELS: 'custom-claude', AI_EFFORT }), wrong = { ultra: ['agy', 'claude'], default: [], max: ['agy'], huge: ['agy', 'claude', 'codex'] }[AI_EFFORT];
    for (const r of Object.values(routes)) assert.deepEqual([r.error, r.optIn], [undefined, false], r.provider);
    for (const r of Object.values(shared.routes)) { assert.equal(r.optIn, false); if (wrong.includes(r.provider)) assert.match(r.error, /^AI_EFFORT in /); else assert.equal(r.error, undefined, `${r.provider} ${AI_EFFORT}`); }
  }
  assert.match(readAll({ AI_EFFORT: 'max', CLAUDE_EFFORT: 'huge' }).shared.routes.claude.error, /^CLAUDE_EFFORT/); assert.match(readAll({ AI_MODEL: '--flag' }).shared.routes.claude.error, /^AI_MODEL/); // what is wrong for anybody still is
});
test('AI: what a program lists itself takes the place of the names that came with the app', () => {
  const route = (who, more) => readAll({ AI_PROVIDER: who, ...more }).routes[who], found = [{ id: 'Gemini Neon (Low)', label: 'Gemini Neon (Low)', modelId: 'gemini-neon-low', efforts: [] }, { id: 'Gemini Helium (High)', label: 'Gemini Helium (High)', modelId: 'gemini-helium-high', efforts: [] }], ids = (r, f) => modelsOf(r, f).map((m) => m.id);
  assert.deepEqual(ids(route('agy'), found), ['Gemini Helium (High)', 'Gemini Neon (Low)']); assert.deepEqual(ids(route('agy', { AI_MODEL: 'gemini-neon-low' }), found), ['Gemini Neon (Low)', 'Gemini Helium (High)']); assert.deepEqual(modelsOf(route('agy'), found)[0], { id: 'Gemini Helium (High)', label: 'Gemini Helium (High)', efforts: [], defaultEffort: null, source: 'discovered' });
  assert.deepEqual(ids(route('agy'), undefined), []); assert.deepEqual(ids(route('agy', { AI_MODEL: 'gone', AI_MODELS: 'gone-too' }), found), ['Gemini Neon (Low)', 'Gemini Helium (High)']); assert.equal(defaultModel(route('agy', { AI_MODEL: 'gone' }), found), 'gone'); assert.equal(defaultModel(route('agy'), found.slice(0, 1)), 'Gemini Neon (Low)');
  const codex = [{ id: 'new', label: 'new', efforts: ['default', 'low', 'max'], usual: 'low' }], begins = (more, found = codex) => modelsOf(route('codex', more), found).map((m) => [m.id, m.defaultEffort, m.source]); assert.deepEqual(begins({ AI_MODELS: 'mine', AI_EFFORT: 'max' }), [['new', 'max', 'discovered'], ['mine', 'default', 'env']]);
  assert.deepEqual([begins({}), begins({ AI_EFFORT: 'default' }), begins({}, [{ ...codex[0], usual: undefined }]), begins({ AI_MODEL: 'new', AI_EFFORT: 'max' })].map(([[, effort]]) => effort), ['low', 'default', 'default', 'max']);
  assert.equal(modelsOf(route('codex'), Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, label: '', efforts: [] }))).length, MAX_MODELS);
});

test('AI: a model ID from Settings: one plain piece of an address for gemini, / and : for the others, and nothing that could be read as more', () => {
  const taken = (id) => HTTP_PROVIDERS.filter((p) => !badApiModelName(p, id)), OTHERS = ['openai', 'anthropic', 'openai-compatible'];
  for (const id of ['gemini-2.5-pro', 'a', 'A_b.c-1', '_x', 'x'.repeat(120)]) assert.deepEqual(taken(id), HTTP_PROVIDERS, id); for (const id of ['provider/vision-model', 'llama3.2-vision:11b', 'a/b/c:free', '/x', 'a\\b', 'a@b', '.', 'caf\u00e9']) assert.deepEqual(taken(id), OTHERS, id);
  for (const id of ['', ' ', ' a', 'a ', 'a b', 'a\tb', 'a\nb', 'a\u00a0b', 'a\u2028b', 'a\u0000b', 'a\u007fb', 'a\u0085b', '-a', '--flag', 'a?b', 'a?', 'a#b', 'a%b', 'a%2Fb', 'a%3Ab', '%2e%2e', '..', '../x', 'a/../b', 'a..b', '..\\x', 'x'.repeat(121), undefined, null, 5, true, {}, ['a']]) assert.deepEqual(taken(id), [], JSON.stringify(id));
});
test('AI: the models from Settings come last, each once, only for a provider over HTTP, and never past the limit', () => {
  const { routes } = readAll({ AI_API_PROVIDERS: 'gemini,openai,local', AI_SUB_PROVIDERS: 'claude,codex', GEMINI_API_KEY: 'k', GEMINI_MODELS: 'mine', OPENAI_API_KEY: 'k', OPENAI_CUSTOM_EFFORTS: 'low', OPENAI_EFFORT: 'low', AI_BASE_URL: URL_, COMPATIBLE_MODEL: 'own' }), list = (p, ui, found) => modelsOf(routes[p], found, ui).map((m) => [m.id, m.source, m.defaultEffort]);
  assert.deepEqual(list('gemini', ['new', 'mine', 'gemini-3.8-flash', 'new', 'a/b', '..', 5]), [['gemini-3.5-flash-lite', 'catalog', 'default'], ['gemini-3.8-flash', 'catalog', 'default'], ['mine', 'env', 'default'], ['new', 'settings', 'default']]); assert.deepEqual(list('openai', ['new']).at(-1), ['new', 'settings', 'low']);
  assert.deepEqual(modelsOf(routes.openai, undefined, ['new']).at(-1).efforts, ['default', 'low']); assert.deepEqual(modelsOf(routes['openai-compatible'], undefined, ['a/b:c']).at(-1), { id: 'a/b:c', label: 'a/b:c', efforts: ['default', 'low', 'medium', 'high', 'xhigh'], defaultEffort: 'default', source: 'settings' });
  for (const p of ['agy', 'claude', 'codex']) assert.deepEqual(list(p, ['new']), list(p), p); assert.deepEqual(list('agy', ['new'], [{ id: 'x', label: 'x', efforts: [] }]).map(([id]) => id), ['x']);
  const full = modelsOf(routes.gemini, undefined, Array.from({ length: 60 }, (_, i) => `m${i}`)); assert.deepEqual([full.length, full[0].id], [MAX_MODELS, 'gemini-3.5-flash-lite']);
});

const shown = (env) => Object.fromEntries(readAll(env).apis.map((a) => [a.provider, a.status]));
test('AI: all four API providers have a status for Settings, in one order, without a key or an address in it', () => {
  const none = readAll({}).apis; assert.deepEqual(none.map((a) => [a.provider, a.label, a.status, a.hint]), [['anthropic', 'Anthropic API', 'not_set', 'Set ANTHROPIC_API_KEY in .env'], ['openai', 'OpenAI API', 'not_set', 'Set OPENAI_API_KEY in .env'], ['gemini', 'Gemini API', 'not_set', 'Set GEMINI_API_KEY in .env'], ['openai-compatible', 'OpenAI-compatible / local server', 'not_set', 'Set AI_BASE_URL and AI_MODEL in .env']]);
  const keys = { ANTHROPIC_API_KEY: 'an-secret', OPENAI_API_KEY: 'oa-secret', GEMINI_API_KEY: 'gem-secret', AI_BASE_URL: 'http://10.1.2.3:99/v1', AI_API_KEY: 'own-secret', COMPATIBLE_MODEL: 'mine' }, status = (anthropic, openai, gemini, own) => ({ anthropic, openai, gemini, 'openai-compatible': own }), [C, X, N, BAD] = ['configured', 'excluded', 'not_set', 'invalid'];
  for (const [env, want] of [[{ GEMINI_API_KEY: 'k' }, status(N, N, C, N)], [{ ...keys, AI_PROVIDER: 'openai' }, status(X, C, X, X)], [{ ...keys, AI_API_PROVIDERS: 'gemini,local' }, status(X, X, C, C)], [{ ...keys, AI_PROVIDER: 'claude' }, status(X, X, X, X)], [{ ...keys, AI_MODE: 'subscription', AI_API_PROVIDERS: 'gemini' }, status(X, X, X, X)], [keys, status(X, X, X, X)], [{ ...keys, AI_PROVIDER: 'grok' }, status(X, X, X, X)],
    [{ AI_PROVIDER: 'openai', GEMINI_API_KEY: 'k' }, status(N, N, X, N)], [{ AI_BASE_URL: URL_ }, status(N, N, N, BAD)], [{ ...keys, AI_API_PROVIDERS: 'local,openai', AI_BASE_URL: 'http://user:own-secret@10.1.2.3/v1' }, status(X, C, X, BAD)], [{ ...keys, AI_API_PROVIDERS: 'gemini', GEMINI_MODEL: 'a\nb' }, status(X, X, BAD, X)]]) {
    const { apis } = readAll(env); assert.deepEqual(shown(env), want, JSON.stringify(env)); assert.doesNotMatch(JSON.stringify(apis), /secret|10\.1\.2\.3/); for (const a of apis) { assert.equal(a.hint === null, a.status === C); assert.deepEqual(Object.keys(a), ['provider', 'label', 'status', 'env', 'hint']); }
  }
  const why = (env) => readAll(env).apis[2].hint; assert.match(why({ ...keys, AI_PROVIDER: 'claude' }), /Add gemini to AI_API_PROVIDERS/); assert.match(why({ ...keys, AI_MODE: 'subscription' }), /AI_MODE=subscription/); assert.match(why({ ...keys, AI_PROVIDER: 'grok' }), /mistake/);
});
test('AI: AI_MODE leaves every key out, or puts the keys first, and never works against AI_PROVIDER', () => {
  const key = { GEMINI_API_KEY: 'k' }, who = (env) => { const { state, provider, routes } = readAll(env); return [state, provider, Object.values(routes).filter((r) => r.optIn).map((r) => r.provider).join()]; };
  assert.deepEqual(who({ ...key, AI_MODE: ' Subscription ' }), ['disabled', null, '']); assert.match(readAll({ ...key, AI_MODE: 'subscription' }).error, /AI_MODE in \.env is subscription/); assert.deepEqual(who({ ...key, OPENAI_API_KEY: 'k', AI_API_PROVIDERS: 'gemini', AI_MODE: 'subscription', AI_SUB_PROVIDERS: 'claude' }), ['ready', 'claude', 'claude']);
  assert.deepEqual([who({ ...key, AI_SUB_PROVIDERS: 'claude' }), who({ ...key, AI_SUB_PROVIDERS: 'claude', AI_MODE: 'api' })], [['ready', 'claude', 'gemini,claude'], ['ready', 'gemini', 'gemini,claude']]);
  invalid({ ...key, AI_MODE: 'sk-key' }, /^AI_MODE in \.env must be api or subscription/); invalid({ ...key, AI_MODE: 'subscription', AI_PROVIDER: 'gemini' }, /the other kind/); invalid({ AI_MODE: 'api', AI_PROVIDER: 'claude' }, /the other kind/); assert.doesNotMatch(readAll({ AI_MODE: 'sk-key' }).error, /sk-/);
});

const SERVER = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
/** The real server in its own process, with only the settings given here. Empty ones shadow a developer's own .env. */
function start(t, env) {
  const blank = Object.fromEntries(['AI_PROVIDER', 'AI_MODE', 'AI_SUB_PROVIDER', 'AI_SUB_PROVIDERS', 'AI_API_PROVIDERS', 'AI_EFFORT', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AI_BASE_URL', 'AI_API_KEY', 'AI_MODEL', 'AI_MODELS', 'HOST', 'PORT', 'ALLOWED_HOSTS', 'APP_PASSWORD', 'TRUST_PROXY', 'ALLOW_UNAUTHENTICATED_LAN', 'MONTHLY_BUDGET_USD'].map((k) => [k, '']));
  const child = spawn(process.execPath, [SERVER], { windowsHide: true, env: { ...systemEnv(), ...blank, DATA_DIR: tempDir(t), ...env } }), run = { child, out: '', err: '' };
  child.stdout.on('data', (d) => { run.out += d; }); child.stderr.on('data', (d) => { run.err += d; });
  run.exit = new Promise((r) => { child.on('exit', r); }); t.after(() => child.kill('SIGKILL'));
  return run;
}
const freePort = async () => { const s = http.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const { port } = s.address(); await new Promise((r) => s.close(r)); return port; };
test('AI: AI_MODE=api without one clear API provider is a mistake, and never ends up at a subscription', () => {
  const subs = { AI_MODE: 'api', AI_SUB_PROVIDERS: 'claude' }, two = { ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k' };
  for (const [env, words] of [[subs, /^AI_MODE in \.env is api, but no API provider is set up/], [{ AI_MODE: 'api' }, /no API provider is set up/], [{ ...subs, ...two }, /^More than one AI provider is set up \(openai, anthropic\)\. Set AI_PROVIDER/], [{ ...subs, AI_API_PROVIDERS: 'openai' }, /OPENAI_API_KEY is empty/]]) {
    const ai = readAll(env); assert.equal(ai.state, 'invalid', JSON.stringify(env)); assert.match(ai.error, words); assert.ok([null, 'openai'].includes(ai.provider)); assert.equal(ai.named, true);
  }
  for (const more of [{ AI_PROVIDER: 'anthropic' }, { AI_API_PROVIDERS: 'anthropic,openai' }]) { const ai = readAll({ ...subs, ...two, ...more }); assert.deepEqual([ai.state, ai.provider], ['ready', 'anthropic']); } // settled by name
  assert.deepEqual([readAll({ ...two, AI_SUB_PROVIDERS: 'claude' }).provider, readAll({ AI_SUB_PROVIDERS: 'claude' }).provider], ['claude', 'claude']); // as before without AI_MODE
});
test('the server itself refuses to start open to the network, and says why', async (t) => {
  for (const env of [{ HOST: '0.0.0.0' }, { HOST: '0.0.0.0', APP_PASSWORD: PASSWORD }]) { const run = start(t, env); assert.equal(await run.exit, 1); assert.match(run.err, /did not start/); assert.match(run.err, /ALLOWED_HOSTS/); assert.ok(!run.err.includes(PASSWORD)); assert.equal(run.out, ''); }
});
test('the server starts, answers, says which mode it is in, and stops cleanly', async (t) => {
  for (const [env, says, mode] of [[{}, /Centering-only mode/, 'disabled'], [{ GEMINI_API_KEY: KEY }, /Gemini API, gemini-3.5-flash-lite/, 'ready']]) {
    const PORT = String(await freePort()), run = start(t, { PORT, ...env }); await until(() => says.test(run.out)); assert.match(run.out, new RegExp(`http://127\\.0\\.0\\.1:${PORT}/`)); assert.ok(!run.out.includes(KEY));
    const state = await (await fetch(`http://127.0.0.1:${PORT}/api/state`)).json(); assert.deepEqual([state.ai.state, state.budget.limit_usd], [mode, 10]);
    run.child.kill('SIGTERM'); assert.equal(await run.exit, WINDOWS ? null : 0); assert.equal(run.err.replace(/.*(ExperimentalWarning|--trace-warnings).*\n/g, ''), ''); // Windows cannot ask another program to stop, only end it
  }
});
