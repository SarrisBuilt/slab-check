// The settings, read once at startup. Anything unsafe or unreadable stops the server here, with what to change.
// AI settings are the exception: a mistake there turns AI off with a message, and the rest of the app still works.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

export class ConfigError extends Error {}

/** Reads a .env file into env. A variable that is already set is never replaced. */
export function loadDotEnv(file, env = process.env) {
  if (!existsSync(file)) return;
  for (const [k, v] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) if (env[k] === undefined) env[k] = v;
}

const LOOPBACK = ['127.0.0.1', 'localhost', '::1'], WILDCARD = ['0.0.0.0', '::'];
const inUrl = (host) => (host.includes(':') ? `[${host}]` : host);
const isLoopbackName = (entry) => LOOPBACK.some((h) => entry === inUrl(h) || entry.startsWith(`${inUrl(h)}:`));

/** Every Host header this server answers to, and nothing else: that is what stops DNS rebinding. */
export function allowedHosts(host, port, extra = []) {
  const own = LOOPBACK.includes(host) ? LOOPBACK : WILDCARD.includes(host) ? [] : [host];
  // An entry without a port stands for this port and for the bare name, which is what a proxy on 80 or 443 passes on.
  return new Set([...own.map((h) => `${inUrl(h)}:${port}`), ...extra.flatMap((e) => (/:\d+$/.test(e.replace(/^\[.*\]/, '')) ? [e] : [e, `${e}:${port}`]))]);
}

// ---- AI providers ----
const FIVE = ['low', 'medium', 'high', 'xhigh', 'max'];
/** "default" sends no effort at all, so the provider decides. */
const or = (...efforts) => ['default', ...efforts];
/**
 * `models`: the ones on offer without any setting, each with the efforts it takes. pricing.mjs has a price for each one that is paid per use.
 * `other`: the efforts for a model that .env adds, unless ..._CUSTOM_EFFORTS says which. Nobody here knows what such a model takes, so none is offered but
 * "default"; only a server of your own leaves that to you. `usual`: the effort to begin with, instead of "default". `prefix` begins the settings of this
 * provider alone. `detect` is the setting that a provider reached over HTTP needs. Without one it is a program on this machine.
 */
const PROVIDERS = {
  gemini: { label: 'Gemini API', prefix: 'GEMINI', detect: 'GEMINI_API_KEY', model: 'gemini-3.5-flash-lite', other: or(), models: { 'gemini-3.5-flash-lite': or('minimal', 'low', 'medium', 'high'), 'gemini-3.8-flash': or('low', 'medium', 'high') } },
  openai: { label: 'OpenAI API', prefix: 'OPENAI', detect: 'OPENAI_API_KEY', model: 'gpt-6-luna', other: or(), models: Object.fromEntries(['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol'].map((m) => [m, or('low', 'medium', 'high', 'xhigh')])) },
  anthropic: { label: 'Anthropic API', prefix: 'ANTHROPIC', detect: 'ANTHROPIC_API_KEY', model: 'claude-sonnet-4-6', other: or(), models: { 'claude-sonnet-4-6': or('low', 'medium', 'high', 'max'), 'claude-haiku-4-5': [], ...Object.fromEntries(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'].map((m) => [m, or(...FIVE)])) } },
  // No default model: only the person running the server knows what it serves.
  'openai-compatible': { label: 'OpenAI-compatible / local server', prefix: 'COMPATIBLE', detect: 'AI_BASE_URL', model: '', other: or('low', 'medium', 'high', 'xhigh'), models: {} },
  // Its models come from agy itself, and the effort is part of their names.
  agy: { label: 'Antigravity CLI', prefix: 'AGY', model: 'Gemini Helium (High)', other: [], models: {} },
  claude: { label: 'Claude CLI', prefix: 'CLAUDE', model: 'sonnet', other: or(), usual: 'high', models: { sonnet: or(...FIVE), opus: or(...FIVE), haiku: [] } },
  codex: { label: 'Codex CLI', prefix: 'CODEX', model: 'gpt-6-astra', other: or(), usual: 'medium', models: { 'gpt-6-astra': or(...FIVE, 'ultra'), 'gpt-5.6-luna': or(...FIVE) } },
};
/** The ones reached over HTTP, and the ones that are programs on this machine. */
export const HTTP_PROVIDERS = Object.keys(PROVIDERS).filter((p) => PROVIDERS[p].detect);
export const SUBSCRIPTIONS = Object.keys(PROVIDERS).filter((p) => !PROVIDERS[p].detect);
/** The order of the API providers in Settings. */
const SHOWN = ['anthropic', 'openai', 'gemini', 'openai-compatible'];
/** The name to show for a provider, also for a run from before the settings changed. */
export const providerLabel = (p) => (Object.hasOwn(PROVIDERS, p) ? PROVIDERS[p].label : p);
/** agy models that hand the work to several agents, which means tools. One card is one question, so they are never used. */
export const ORCHESTRATOR = /orchestrator/i;
/** Whose model it is, going by its name. */
const FAMILY = { agy: /gemini/i, claude: /claude|sonnet|opus|haiku/i, codex: /gpt|codex/i };
export const EFFORTS =['default', 'minimal', ...FIVE, 'ultra'];
export const MAX_MODELS = 50;
/** One rule for every model name, also for one that a program reports. To a program, a name that starts with a dash would be an option. */
export const badModelName = (m, isProgram) => typeof m !== 'string' || !m || m.length > 120 || /\p{Cc}/u.test(m) || (isProgram && m.startsWith('-'));
/**
 * The rule for a model that somebody adds in Settings, over HTTP only. It is stricter than the one for .env: nothing that could turn an address into another
 * one. For gemini the name is a part of the address, so it has to be one plain piece of it. Others need / and :, as in provider/model and model:tag.
 */
export const badApiModelName = (provider, m) => badModelName(m, true) || KEY_SHAPE.test(m) || /[\s?#%]|\.\./.test(m) || (provider === 'gemini' && (m === '.' || !/^[A-Za-z0-9._-]+$/.test(m)));
/** Names that came with the app, so they can be repeated in a message. Any other one could be something else that was pasted into the wrong line. */
const CATALOG = new Set(Object.values(PROVIDERS).flatMap((p) => [p.model, ...Object.keys(p.models)]).filter(Boolean));
export const isKnownModel = (m) => CATALOG.has(m);
/** A model in a message: by its name only when that is one of the app's own. */
export const modelWords = (m) => (isKnownModel(m) ? `the model "${m}"` : 'the chosen model');
const KEY_SHAPE = /^(?:sk-|AIza|ya29\.|eyJ)/;
/** Is it an API key that ended up where a model name belongs? By its look, or because it is one of the keys in .env. */
export const looksLikeKey = (m, secrets) => KEY_SHAPE.test(m) || secrets.includes(m);
const ALIASES = { compatible: 'openai-compatible', local: 'openai-compatible', antigravity: 'agy', 'claude-cli': 'claude', 'codex-cli': 'codex' };
const OUTPUT_MODES = ['auto', 'json_schema', 'json_object', 'prompt'];
const KEY_SETTINGS = ['GEMINI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AI_API_KEY'];
export const AI_DISABLED = 'Centering-only mode: turn on a subscription CLI in Settings, or add an API key in .env, for full AI inspection.';
const AI_NO_SUBSCRIPTION = 'Centering-only mode: AI_MODE in .env is subscription, and no subscription CLI is on. Turn one on in Settings for full AI inspection.';

/**
 * A program name to look up in PATH, or a full path: /opt/claude, C:\Program Files (x86)\Claude\claude.exe. No shell ever sees it, and nothing that would mean
 * something to one is accepted, except the spaces and brackets such folders have. Not a network folder, and not a way up to another one.
 */
export function isBinary(s) {
  const windows = /^[a-z]:[\\/]/i.test(s), full = windows || /^\/(?!\/)/.test(s);
  if (!s || s !== s.trim() || s.startsWith('-') || /[^\S ]|[\p{Cc}"'`$&|;<>[\]{}*?!~#%^]/u.test(s) || s.split(/[\\/]/).includes('..')) return false;
  return windows ? !s.includes(':', 2) : full ? !/[\\()]/.test(s) : !/[\\/:() ]/.test(s);
}

/**
 * The efforts a model takes. custom: what .env says about models that are not known here. claude takes the full names of the models too, and what those can do
 * is known from the API. That is for looking up only: the list in the app has them only when .env adds them.
 */
function effortsOf(provider, id, custom) {
  const { models, other } = PROVIDERS[provider], known = provider === 'claude' ? { ...PROVIDERS.anthropic.models, ...models } : models;
  return Object.hasOwn(known, id) ? known[id] : custom.length ? EFFORTS.filter((e) => e === 'default' || custom.includes(e)) : other;
}
/**
 * What a route has on offer, its default first: [{ id, label, efforts, defaultEffort, source }]. found: what the program itself listed, if it did.
 * efforts is empty and defaultEffort null for a model without such a setting. uiModels: the names added in Settings, which only count for a provider over HTTP.
 */
export function modelsOf(route, found, uiModels = []) {
  const { models, usual } = PROVIDERS[route.provider], first = defaultModel(route, found);
  const make = (id, label, efforts, standing, source) => ({ id, label, efforts, defaultEffort: !efforts.length ? null : efforts.includes(route.effort) ? route.effort : efforts.includes(standing) ? standing : efforts.includes('default') ? 'default' : efforts[0], source });
  const list = found ? found.map((m) => make(m.id, m.label, m.efforts, m.usual, 'discovered')) : Object.entries(models).map(([id, efforts]) => make(id, id, efforts, usual, 'catalog'));
  // agy says itself what it has. A name it does not know could not be asked.
  if (route.provider !== 'agy') for (const id of [route.model, ...route.extra]) if (id && !list.some((m) => m.id === id)) list.push(make(id, id, effortsOf(route.provider, id, route.custom), 'default', 'env'));
  if (HTTP_PROVIDERS.includes(route.provider)) for (const id of uiModels) if (!badApiModelName(route.provider, id) && !list.some((m) => m.id === id)) list.push(make(id, id, effortsOf(route.provider, id, route.custom), 'default', 'settings'));
  return list.sort((a, b) => (b.id === first) - (a.id === first)).slice(0, MAX_MODELS);
}
/** The model a route asks unless another one is picked. One that .env names stays the answer even when it is not on offer, so that nobody gets another one unasked. */
export function defaultModel(route, found) {
  const own = route.model && found?.find((m) => m.id === route.model || m.modelId === route.model)?.id;
  if (own || (route.model && !(route.guessed && found))) return own || route.model;
  const { model } = PROVIDERS[route.provider];
  return !found || found.some((m) => m.id === model) ? model : found[0]?.id ?? model;
}

/**
 * One provider's settings. isMain: AI_MODEL, AI_MODELS and AI_EFFORT are about this one. unsaid: nobody said so in .env, so an AI_MODEL
 * that agy does not have is left out. An effort that does not fit is always a mistake. A mistake is in `error`, and only this provider is off then.
 */
function readRoute(provider, val, isMain, unsaid = false) {
  const { label, prefix, detect, model: standard, models: known } = PROVIDERS[provider];
  const base = { provider, label, billing: detect ? 'api' : 'subscription', bin: '', apiKey: '', baseUrl: '', outputMode: 'json_schema', costPerEvalUsd: null, model: '', extra: [], effort: '', custom: [] };
  // Never repeats the bad value: it could be a key pasted into the wrong line.
  const invalid = (error) => ({ ...base, error });
  const nameOf = (what) => (isMain && !val(`${prefix}_${what}`) ? `AI_${what}` : `${prefix}_${what}`), read = (what) => val(nameOf(what));

  const model = read('MODEL'), extra = [...new Set(read('MODELS').split(',').map((s) => s.trim()).filter(Boolean))], effort = read('EFFORT').toLowerCase();
  if (model && badModelName(model, !detect)) return invalid(`${nameOf('MODEL')} in .env must be a model name of 120 characters or less.`);
  if (extra.some((m) => badModelName(m, !detect))) return invalid(`${nameOf('MODELS')} in .env must be model names of 120 characters or less, separated by commas.`);
  // A model name is shown in the app, so a key must never pass for one.
  const secrets = KEY_SETTINGS.map(val).filter(Boolean), isKey = (m) => looksLikeKey(m, secrets), pasted = isKey(model) ? 'MODEL' : extra.some(isKey) ? 'MODELS' : '';
  if (pasted) return invalid(`${nameOf(pasted)} in .env has an API key where a model name belongs. Put the name of a model there.`);
  if (new Set([...Object.keys(known), ...(model ? [model] : []), ...extra]).size > MAX_MODELS) return invalid(`${nameOf('MODELS')} in .env makes the list too long. The app can offer ${MAX_MODELS} models in all, its own included.`);
  if (provider === 'agy' && [model, ...extra].some((m) => ORCHESTRATOR.test(m))) return invalid(`${nameOf('MODEL')} and ${nameOf('MODELS')} in .env cannot name an Orchestrator model. Those run several agents with tools, and a card is one question to one model.`);
  const custom = provider === 'agy' ? [] : read('CUSTOM_EFFORTS').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean); // agy has the effort in the name
  if (custom.some((e) => !EFFORTS.includes(e))) return invalid(`${nameOf('CUSTOM_EFFORTS')} in .env must be efforts separated by commas. Use any of: ${EFFORTS.join(', ')}.`);
  // codex may list the model itself later on, with its efforts. Until then nothing can be said against one, and it is only used if the model takes it.
  const takes = provider === 'codex' && !custom.length && !Object.hasOwn(known, model || standard) ? EFFORTS : effortsOf(provider, model || standard, custom);
  if (effort && (!EFFORTS.includes(effort) || (effort !== 'default' && !takes.includes(effort)))) {
    return invalid(`${nameOf('EFFORT')} in .env ${EFFORTS.includes(effort) ? `asks for the effort "${effort}", which` : 'has an effort that'} ${CATALOG.has(model || standard) ? `the model ${model || standard}` : 'the configured model'} (${label}) does not take. ${takes.length ? `Use one of: ${takes.join(', ')}.` : `${provider === 'agy' ? 'The effort is part of its name. ' : ''}Leave it blank.`}`);
  }
  const route = { ...base, model, extra, effort, custom, guessed: provider === 'agy' && unsaid && nameOf('MODEL') === 'AI_MODEL' };

  if (!detect) {
    // Whatever keys are set stay out of it: a program runs on its own sign-in.
    const setting = `${prefix}_BIN`, bin = val(setting) || provider;
    if (!isBinary(bin)) return invalid(`${setting} in .env must be a program name or a full path, without special characters.`);
    if (provider !== 'agy') return { ...route, bin };
    const quotaReserve = Number(val('AGY_QUOTA_RESERVE') || 0.03), requireTier = val('AGY_REQUIRE_TIER');
    if (!(quotaReserve >= 0 && quotaReserve <= 0.95)) return invalid('AGY_QUOTA_RESERVE must be a share from 0 to 0.95, like 0.03. 0 holds nothing back.');
    if (requireTier.length > 120 || /\p{Cc}/u.test(requireTier)) return invalid('AGY_REQUIRE_TIER must be a plan name of 120 characters or less.');
    return { ...route, bin, quotaReserve, requireTier };
  }
  const raw = val(detect);
  if (!raw) return invalid(`The AI provider ${provider} is chosen in .env, but ${detect} is empty. Set it there.`);
  if (provider !== 'openai-compatible') return { ...route, apiKey: raw };

  // On the raw text: a bare trailing ? or # leaves url.search and url.hash empty but stays in url.href.
  if (/[?#]/.test(raw)) return invalid('AI_BASE_URL must not contain a ? or # part.');
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol)) return invalid('AI_BASE_URL must be a full http:// or https:// address, such as http://127.0.0.1:11434/v1.');
  if (url.username || url.password) return invalid('AI_BASE_URL must not contain a username or password. Put the key in AI_API_KEY instead.');
  if (!model) return invalid(`AI_BASE_URL needs a model name. Set ${isMain ? 'AI_MODEL' : 'COMPATIBLE_MODEL'} in .env to a vision model your server offers.`);
  const outputMode = val('AI_OUTPUT_MODE').toLowerCase() || 'auto';
  if (!OUTPUT_MODES.includes(outputMode)) return invalid(`AI_OUTPUT_MODE in .env is not valid. Use one of: ${OUTPUT_MODES.join(', ')}.`);
  const cost = val('AI_COST_PER_EVAL_USD'), costPerEvalUsd = cost ? Number(cost) : null;
  if (cost && (!Number.isFinite(costPerEvalUsd) || costPerEvalUsd < 0)) return invalid('AI_COST_PER_EVAL_USD must be an amount in dollars, like 0.02. Use 0 for a server that costs nothing.');
  return { ...route, apiKey: val('AI_API_KEY'), baseUrl: url.href.replace(/\/+$/, ''), outputMode, costPerEvalUsd };
}

/**
 * All four API providers as Settings shows them, whether they are used or not: { provider, label, status, env, hint }. status: 'configured', 'excluded' (set, but
 * .env leaves it out), 'not_set', or 'invalid' (in use, with a mistake). env names the settings it needs. Never a value: no key and no address.
 */
function apiStatus(val, { state, provider: main, routes }) {
  const broken = state === 'invalid' && !main; // .env as a whole, so nobody is in use
  return SHOWN.map((provider) => {
    const { label, detect } = PROVIDERS[provider], env = provider === 'openai-compatible' ? 'AI_BASE_URL and AI_MODEL' : detect, route = routes[provider];
    const [status, hint] = !val(detect) ? ['not_set', `Set ${env} in .env`] : route ? (route.error ? ['invalid', route.error] : ['configured', null])
      : ['excluded', broken ? 'Not used until the mistake in .env is fixed' : val('AI_MODE').toLowerCase() === 'subscription' ? 'Left out by AI_MODE=subscription in .env' : `Left out by .env. Add ${provider} to AI_API_PROVIDERS to use it`];
    return { provider, label, status, env, hint };
  });
}

/**
 * The AI side of .env: { state: 'ready' | 'disabled' | 'invalid', error, provider, routes, apis, secrets }. apis: see apiStatus.
 * provider is the default one, or null, and named says that .env asks for it outright, by AI_PROVIDER or by AI_MODE=api, also when that came to nobody. routes has every API provider that is on, and all three programs: those can be turned on in Settings too, and
 * optIn says whether .env does. shared is there when .env turns nobody on: the programs once more, each as if AI_MODEL, AI_MODELS and AI_EFFORT were about it.
 * owner is the one they are about going by the names of the models, or null when those say nothing: then it is the default one in Settings. `secrets` holds every configured key, also those of providers not in use, so that none can end up in a message.
 */
export function readAi(env = process.env) {
  const val = (k) => (env[k] ?? '').trim(), ai = readProviders(val);
  return { ...ai, apis: apiStatus(val, ai) };
}
function readProviders(val) {
  const secrets = KEY_SETTINGS.map(val).filter(Boolean), mode = val('AI_MODE').toLowerCase();
  const build = (main, on) => Object.fromEntries([...HTTP_PROVIDERS.filter((p) => on.includes(p)), ...SUBSCRIPTIONS].map((p) => [p, { ...readRoute(p, val, p === main), optIn: on.includes(p) }]));
  // Nothing from .env is on then. What was turned on in Settings still is.
  const none = (state, error) => ({ state, error, provider: null, named: mode === 'api', routes: build(null, []), secrets });

  /** The names in some settings, or a complaint about the first one that is not in `known`. */
  let mistake = '';
  const names = (settings, known) => settings.flatMap((setting) => val(setting).toLowerCase().split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const p = Object.hasOwn(ALIASES, s) ? ALIASES[s] : s; if (!known.includes(p)) mistake ||= `${setting} in .env has a name that is not a known provider. Use one of: ${known.join(', ')}.`;
    return p;
  }));
  const chosen = names(['AI_PROVIDER'], Object.keys(PROVIDERS)), subs = names(['AI_SUB_PROVIDER', 'AI_SUB_PROVIDERS'], SUBSCRIPTIONS), apis = names(['AI_API_PROVIDERS'], HTTP_PROVIDERS);
  if (chosen.length > 1) mistake ||= 'AI_PROVIDER in .env takes one name, the default. AI_SUB_PROVIDERS and AI_API_PROVIDERS take several.';
  if (!['', 'api', 'subscription'].includes(mode)) mistake ||= 'AI_MODE in .env must be api or subscription, or blank.';
  if (mode && chosen.length && HTTP_PROVIDERS.includes(chosen[0]) !== (mode === 'api')) mistake ||= `AI_MODE in .env is ${mode}, but AI_PROVIDER names one of the other kind. Change one of the two.`;
  if (mistake) return none('invalid', mistake);
  if (mode === 'subscription') apis.length = 0; // no key is used then, named or not
  else if (!chosen.length && !apis.length) {
    const found = HTTP_PROVIDERS.filter((p) => val(PROVIDERS[p].detect));
    if (found.length === 1) apis.push(found[0]);
    // AI_MODE=api never ends up at a subscription because no key could be settled on.
    else if (mode === 'api' && !found.length) return none('invalid', 'AI_MODE in .env is api, but no API provider is set up there. Add an API key, or leave AI_MODE blank.');
    // Guessing here could bill the wrong account.
    else if (found.length && (mode === 'api' || !subs.length)) return none('invalid', `More than one AI provider is set up (${found.join(', ')}). Set AI_PROVIDER in .env to pick one, or AI_API_PROVIDERS to have several on offer.`);
  }
  const on = [...chosen, ...(mode === 'api' ? [...apis, ...subs] : [...subs, ...apis])], [provider] = on; // a subscription that was asked for comes before a key that only happens to be there
  if (!provider) {
    // AI_MODEL and the like are for a program that is turned on in Settings then. For one only, so that the others keep their own usual models.
    const named = [val('AI_MODEL'), ...val('AI_MODELS').split(',')].map((m) => Object.keys(FAMILY).find((p) => FAMILY[p].test(m))).find(Boolean) ?? null;
    return { ...none('disabled', mode === 'subscription' ? AI_NO_SUBSCRIPTION : AI_DISABLED), shared: { owner: named, routes: Object.fromEntries(SUBSCRIPTIONS.map((p) => [p, { ...readRoute(p, val, true, true), optIn: false }])) } };
  }
  const routes = build(provider, on), { error = null } = routes[provider];
  return { state: error ? 'invalid' : 'ready', error, provider, named: mode === 'api' || chosen.length > 0, routes, secrets };
}

export function readConfig(env = process.env) {
  const val = (k, d = '') => (env[k] ?? '').trim() || d;
  const flag = (k) => /^(1|true|yes|on)$/i.test(val(k));

  const host = val('HOST', '127.0.0.1').toLowerCase().replace(/^\[(.*)\]$/, '$1');
  const port = Number(val('PORT', '3034'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError('PORT must be a number from 1 to 65535.');

  const extra = val('ALLOWED_HOSTS').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  for (const e of extra) if (!/^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(:\d{1,5})?$/.test(e)) throw new ConfigError(`ALLOWED_HOSTS has an entry that is not a host name: "${e}". Write names or addresses only, separated by commas, without http:// and without wildcards. Example: ALLOWED_HOSTS=192.168.1.50:${port},cards.example.com`);

  const password = env.APP_PASSWORD ?? '', trustProxy = flag('TRUST_PROXY');
  if (password && password.length < 8) throw new ConfigError('APP_PASSWORD must have at least 8 characters.');
  // A proxy in front of a loopback address is just as reachable as a LAN address, so it needs the password too.
  const reachable = !LOOPBACK.includes(host) || trustProxy || extra.some((e) => !isLoopbackName(e));
  if (reachable && !password && !flag('ALLOW_UNAUTHENTICATED_LAN')) {
    throw new ConfigError(`These settings let other devices reach Slab Check (HOST=${host}${trustProxy ? ', TRUST_PROXY=1' : ''}${extra.length ? `, ALLOWED_HOSTS=${extra.join(',')}` : ''}), so it needs a password.
Set these in .env:
  APP_PASSWORD=   at least 8 characters
  ALLOWED_HOSTS=  the address you type in the browser, for example 192.168.1.50:${port}
Or set HOST=127.0.0.1 and leave ALLOWED_HOSTS and TRUST_PROXY empty to use it on this computer only.
ALLOW_UNAUTHENTICATED_LAN=1 skips the password: anyone who can reach this address can then see your cards and spend on your API key.`);
  }
  if (WILDCARD.includes(host) && !extra.length) throw new ConfigError(`HOST=${host} listens on every address, so ALLOWED_HOSTS must say which ones are yours. Set it in .env to what you type in the browser, for example ALLOWED_HOSTS=192.168.1.50:${port},localhost:${port}`);

  const monthlyBudgetUsd = Number(val('MONTHLY_BUDGET_USD', '10'));
  if (!Number.isFinite(monthlyBudgetUsd) || monthlyBudgetUsd < 0) throw new ConfigError('MONTHLY_BUDGET_USD must be an amount in dollars, like 10. 0 turns the limit off.');

  return {
    host, port, password, trustProxy, monthlyBudgetUsd,
    hosts: allowedHosts(host, port, extra),
    ai: readAi(env),
    dataDir: val('DATA_DIR', fileURLToPath(new URL('../data/', import.meta.url))),
  };
}
