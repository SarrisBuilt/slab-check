// Who may be asked, and who is: .env and the Settings page together. A route is one provider, one of its models and an effort.
// Nothing here ever moves a run to another provider. When the one it is meant for is off, the answer is no.
import { CliError } from './cli-exec.mjs';
import { cliMessage, createCli } from './cli-providers.mjs';
import { HTTP_PROVIDERS, MAX_MODELS, SUBSCRIPTIONS, badApiModelName, defaultModel, isKnownModel, looksLikeKey, modelWords, modelsOf, providerLabel } from './config.mjs';
import { AppError } from './errors.mjs';

const FRESH_MS = 15_000, LOOK_MS = 45_000;
const ON = (provider) => `ai_sub_enabled:${provider}`, API_MODELS = (provider) => `ai_api_models:${provider}`, DEFAULT = 'ai_default';
const blank = (v) => v === undefined || v === null || v === '';
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** How a program that cannot be used is shown in Settings, by the code of what went wrong. */
const STATUS = {
  not_found: ['not_installed', 'Not installed'], auth: ['not_signed_in', 'Not signed in'], auth_none: ['not_signed_in', 'Not signed in'],
  auth_api: ['api_key_login', 'API-key login blocked'], auth_settings: ['api_key_login', 'API-key login blocked'], auth_old: ['token_expiring', 'Token expiring'],
  auth_plan: ['plan_refused', 'Plan not accepted'], tier: ['plan_refused', 'Plan not accepted'], options: ['needs_update', 'Needs an update'],
  unsupported_windows_shim: ['set_path', 'Set its path in .env'], jobs: ['blocked', 'Blocked on this computer'], config: ['invalid', 'Check .env'],
};

/** Why an API provider cannot be picked, by its status. */
const BLOCKED = { configured: null, excluded: 'excluded by .env', not_set: 'not set in .env', invalid: 'check .env' };

/** ai: what readAi returned. env: what the environment of the programs is picked from. log gets details that no browser sees. */
export function createRoutes({ ai, db, dataDir, env = process.env, now = Date.now, log = () => {} }) {
  const clis = Object.fromEntries(SUBSCRIPTIONS.map((p) => [p, createCli({ ai: ai.routes[p], dataDir, env })]));
  const isSub = (provider) => SUBSCRIPTIONS.includes(provider);
  /** The settings of one provider, with AI_MODEL and the like when they are about it. */
  const routeOf = (provider) => (ai.shared && (ai.shared.owner ?? standard()?.provider) === provider ? ai.shared.routes : ai.routes)[provider];

  // ---- what the programs say about themselves ----
  const seen = new Map(), going = new Map(); // provider → { at, connected, code, plan, models }, provider → the look that is on its way
  /** Looks at one program, without asking it anything. Two at once share one look. What it finds is for showing and choosing: a run checks everything again. */
  function look(provider, force = false) {
    const was = seen.get(provider), route = routeOf(provider);
    if (going.has(provider)) return going.get(provider);
    if (was && !force && now() - was.at < FRESH_MS) return Promise.resolve(was);
    const run = (async () => {
      let found;
      try {
        if (route.error) throw new CliError('config');
        const { plan, models } = await clis[provider].who({ signal: AbortSignal.timeout(LOOK_MS) });
        found = { connected: true, code: null, plan, models };
      } catch (e) {
        found = { connected: false, code: e instanceof CliError ? e.code : 'crashed' };
        // Never e.detail or a stack: they can hold what the program said about the account, or where things are on this machine.
        if (!['not_found', 'config'].includes(found.code)) log(`${route.label}: ${found.code}${e.reason ? ` (${e.reason})` : ''}`);
      }
      seen.set(provider, { ...found, at: now() });
      return found;
    })().finally(() => going.delete(provider));
    going.set(provider, run);
    return run;
  }
  const connected = (provider) => seen.get(provider)?.connected === true;
  const whyNot = (provider) => routeOf(provider).error ?? (['stopped', 'timeout'].includes(seen.get(provider)?.code) ? `${providerLabel(provider)} did not answer in time. Try again.` : cliMessage(seen.get(provider)?.code, ai.routes[provider]));

  // ---- what is turned on ----
  /** The one place that decides. What was set in Settings wins over .env, also after a restart; without either a program is off. */
  function isOn(provider) {
    if (!Object.hasOwn(ai.routes, provider)) return false;
    const chosen = isSub(provider) ? db.getSetting(ON(provider)) : undefined;
    return chosen === undefined ? ai.routes[provider].optIn : chosen === '1';
  }
  /** d: the default, when that is what was asked for. A mistake in .env can be the reason that it is off. */
  const offMessage = (provider, d) => (d?.from === 'env' && ai.state === 'invalid' ? ai.error : isSub(provider) ? `${providerLabel(provider)} is turned off. Turn it on in Settings, or pick another provider there.`
    : `${providerLabel(provider)} is ${ai.apis.find((a) => a.provider === provider)?.status === 'excluded' ? 'excluded by' : 'not set up in'} .env. Pick another provider in Settings.`);
  /** The models that were added in Settings. What cannot be read, or would not be taken today, counts as not there. */
  function savedApiModels(provider) {
    let saved = null; try { saved = JSON.parse(db.getSetting(API_MODELS(provider)) ?? 'null'); } catch { /* as if nothing was saved */ }
    return Array.isArray(saved) ? [...new Set(saved.filter((id) => !badApiModelName(provider, id) && !looksLikeKey(id, ai.secrets)))] : [];
  }
  const models = (provider) => modelsOf(routeOf(provider), seen.get(provider)?.models, savedApiModels(provider));
  /** The default that was saved, else the one in .env, else null. It stays the same when its provider is turned off. */
  const standard = () => savedDefault() ?? (ai.provider ? { provider: ai.provider, from: 'env' } : null);
  function savedDefault() {
    let saved = null; try { saved = JSON.parse(db.getSetting(DEFAULT) ?? 'null'); } catch { /* as if nothing was saved */ }
    return isObject(saved) && typeof saved.provider === 'string' ? { ...saved, from: saved.from_env ? 'env' : 'settings' } : null;
  }
  // A subscription that .env makes the default is written down at once. When its name goes from .env later, a key that is left there must not step in and be
  // billed. Only somebody who says so changes that: AI_PROVIDER with another name, AI_MODE=api, or a default saved in Settings, which .env never replaces.
  db.tx(() => {
    const saved = savedDefault(); if (saved && !(saved.from === 'env' && ai.named)) return;
    if (isSub(ai.provider)) db.setSetting(DEFAULT, JSON.stringify({ provider: ai.provider, from_env: true })); else if (saved) db.setSetting(DEFAULT, 'null');
  });
  /** What a provider is asked unless something else is picked. */
  function usual(provider) {
    const d = standard(), saved = d?.from === 'settings' && d.provider === provider ? d : null;
    const model = saved?.model ?? defaultModel(routeOf(provider), seen.get(provider)?.models), record = models(provider).find((m) => m.id === model);
    return { model, effort: record?.efforts.includes(saved?.effort) ? saved.effort : record?.defaultEffort ?? null };
  }

  /** Checks a request against what is on, connected and on offer right now. Resolved in one go, so nothing can change in between. */
  function choose({ provider, model, effort } = {}) {
    const d = standard(), name = blank(provider) ? d?.provider : provider;
    if (!name) throw new AppError(503, ai.error, 'not_configured');
    const no = (message, code) => new AppError(blank(provider) ? 503 : 400, message, code);
    if (typeof name !== 'string' || (!blank(provider) && !isSub(name) && !HTTP_PROVIDERS.includes(name))) throw no('That AI provider is not available.', 'provider_off');
    if (!isOn(name)) throw no(offMessage(name, blank(provider) ? d : null), 'provider_off');
    const route = routeOf(name);
    if (route.error) throw no(route.error, 'not_configured');
    if (isSub(name) && !connected(name)) throw no(whyNot(name), 'not_connected');
    const standing = usual(name), id = blank(model) ? standing.model : model, record = models(name).find((m) => m.id === id);
    if (!record) throw new AppError(400, 'That model is not available for the current AI provider.', 'bad_model');
    const level = !blank(effort) ? effort : id === standing.model ? standing.effort : record.defaultEffort;
    if (record.efforts.length ? !record.efforts.includes(level) : level !== null) throw new AppError(400, 'That effort is not available for this model.', 'bad_effort');
    return Object.freeze({ mode: route.billing, provider: name, model: id, effort: level, base_url: route.baseUrl, bin: route.bin });
  }
  /** Makes sure that a program was looked at before something is chosen from it. */
  async function ready(provider) { if (isSub(provider) && isOn(provider) && !connected(provider)) await look(provider); }

  // ---- what the browser sees: no key, no address, no path, no account ----
  /** A model as the browser may see it: one of the app's own, or one that is on offer. Any other name, from .env or saved, could be a key that was pasted there: null. What is saved stays as it is, and nothing takes its place. */
  const shownModel = (provider, id) => (isKnownModel(id) || (Object.hasOwn(ai.routes, provider) && models(provider).some((m) => m.id === id)) ? id : null);
  function show(provider) {
    const route = routeOf(provider), off = isSub(provider) && !connected(provider), { model, effort } = usual(provider);
    const state = route.error ? 'invalid' : !off ? 'ready' : going.has(provider) || !seen.has(provider) ? 'checking' : 'paused';
    return { provider, label: route.label, billing: route.billing, state, error: state === 'checking' ? `Checking ${route.label}...` : route.error ?? (off ? whyNot(provider) : null), model: shownModel(provider, model), effort, models: off || route.error ? [] : models(provider) };
  }
  /** All seven, in the order of the Settings page: { provider, label, billing, blocked }. blocked says in a few words why it cannot be picked now, or is null. Those with a key have their status too. */
  const everyone = () => [
    ...SUBSCRIPTIONS.map((p) => ({ provider: p, label: providerLabel(p), billing: 'subscription', blocked: routeOf(p).error ? 'check .env' : connected(p) ? (isOn(p) ? null : 'off') : seen.has(p) ? 'not connected' : isOn(p) ? 'checking' : 'off' })),
    ...ai.apis.map((a) => ({ ...a, billing: 'api', blocked: BLOCKED[a.status] })),
  ];
  /** The default route with its state, every route that is on, and every provider there is. */
  function status() {
    const on = Object.keys(ai.routes).filter(isOn), d = standard();
    for (const p of on) if (isSub(p) && !connected(p)) look(p); // in the background: somebody may have signed in since
    return { ...current(on.map(show), d), providers: everyone() };
  }
  function current(routes, d) {
    const none = { state: ai.state, provider: null, label: null, model: null, effort: null, billing: null, error: ai.error, routes };
    if (!d) return none;
    const route = routes.find((r) => r.provider === d.provider);
    if (!route) return { ...none, state: 'paused', provider: d.provider, label: providerLabel(d.provider), model: shownModel(d.provider, d.model), effort: d.effort ?? null, error: offMessage(d.provider, d) };
    const { models: offered, ...rest } = route;
    if (route.state === 'ready' && !offered.some((m) => m.id === route.model)) return { ...rest, routes, state: 'paused', error: `${route.label} does not offer ${modelWords(route.model ?? '')}. Pick another one, or check the model names in .env.` };
    return { ...rest, routes };
  }
  /** Every program, whether it is on or not. Nothing it said about the account is in here but the name of the plan. */
  async function probeSubscriptions(force = false) {
    await Promise.all(SUBSCRIPTIONS.map((p) => look(p, force)));
    return SUBSCRIPTIONS.map((provider) => {
      const { connected: yes, code, plan, at } = seen.get(provider), [state, words] = yes ? ['connected', `Connected${plan ? ` (${plan})` : ''}`] : STATUS[code] ?? ['unknown', 'Could not be checked'];
      return { provider, label: ai.routes[provider].label, connected: yes, status: state, status_text: words, hint: yes ? null : whyNot(provider), checked_at: at, enabled: isOn(provider), in_env: ai.routes[provider].optIn };
    });
  }
  /** Everything the Settings page needs. force: look again, whatever is known. */
  const settings = async (force = false) => ({ subscriptions: await probeSubscriptions(force), api_providers: ai.apis, ai: status() });

  /** Adds a model to one API provider, or takes one away that was added here. Only inside a transaction: a later part of the same change can still undo it. */
  function changeModels(provider, { add, remove }) {
    const no = (message, code = 'bad_model') => new AppError(400, message, code), keep = (list) => db.setSetting(API_MODELS(provider), JSON.stringify(list));
    if (!isOn(provider)) throw no(offMessage(provider), 'provider_off');
    if (routeOf(provider).error) throw no(routeOf(provider).error, 'not_configured');
    if (remove !== undefined) {
      const saved = savedApiModels(provider); if (!saved.includes(remove)) throw no('Only a model that was added in Settings can be removed there.');
      keep(saved.filter((id) => id !== remove)); // when it was the default it stays that, so runs pause until somebody picks another one
    }
    if (add === undefined) return;
    if (badApiModelName(provider, add) || looksLikeKey(add, ai.secrets)) throw no(`That is not a model ID this app can use. It can have 120 characters, without spaces, ?, #, % or two dots in a row, and cannot start with a dash.${provider === 'gemini' ? ' For Gemini only letters, digits, dots, dashes and underscores work.' : ''}`);
    const saved = savedApiModels(provider), offered = models(provider); if (saved.includes(add) || offered.some((m) => m.id === add)) return;
    if (offered.length >= MAX_MODELS) throw no(`The app can offer ${MAX_MODELS} models of one provider in all. Remove one first.`);
    keep([...saved, add]);
  }
  /**
   * Changes from the Settings page: { subscriptions: { claude: true }, api_models: { gemini: { add, remove } }, default: { provider, model, effort } }, each part
   * optional. All of it is kept, or none.
   */
  async function update(change) {
    const bad = () => new AppError(400, 'That setting could not be read.');
    const { subscriptions = {}, api_models = {}, default: wanted, ...rest } = change, [toggles, lists] = [subscriptions, api_models].map((part) => (isObject(part) ? Object.entries(part) : [['']]));
    if (Object.keys(rest).length || toggles.some(([p, v]) => !isSub(p) || typeof v !== 'boolean')) throw bad();
    if (lists.some(([p, v]) => !HTTP_PROVIDERS.includes(p) || !isObject(v) || !Object.keys(v).length || Object.entries(v).some(([k, id]) => !['add', 'remove'].includes(k) || typeof id !== 'string'))) throw bad();
    if (wanted !== undefined && (!isObject(wanted) || blank(wanted.provider) || typeof wanted.provider !== 'string')) throw bad();
    await Promise.all([...toggles.filter(([, on]) => on).map(([p]) => p), ...(isSub(wanted?.provider) ? [wanted.provider] : [])].map((p) => look(p))); // once more when the last look is not fresh: somebody may have signed out since
    // From here to the end nothing else can run in between.
    db.tx(() => {
      const had = standard();
      for (const [p, on] of toggles) {
        if (on && !connected(p)) throw new AppError(400, whyNot(p), 'not_connected');
        db.setSetting(ON(p), on ? '1' : '0');
      }
      for (const [p, v] of lists) changeModels(p, v); // before the default, which may be the one that was just added
      const first = toggles.find(([, on]) => on)?.[0], keep = (o) => db.setSetting(DEFAULT, JSON.stringify(o));
      if (wanted) { const { provider, model, effort } = choose(wanted); keep({ provider, model, effort }); }
      // Written down, so that turning it off later leaves no doubt and picks nobody else. Not when .env asks for an API provider and has none: a switch alone does not say otherwise.
      else if (!had && first && !ai.named) keep({ provider: first });
      // Being the default can make AI_MODEL and AI_EFFORT its own. When it cannot do what they ask for, nothing of this is kept.
      for (const p of [...toggles.filter(([, on]) => on).map(([p]) => p), ...(wanted ? [wanted.provider] : [])]) if (routeOf(p).error) throw new AppError(400, routeOf(p).error, 'not_configured');
    });
  }

  return {
    status, settings, probeSubscriptions, update,
    /** Resolves to { mode, provider, model, effort, base_url, bin }, which never changes again. A blank provider is the default one, a blank model or effort the usual one. */
    async pick(asked = {}) { await ready(blank(asked.provider) ? standard()?.provider : asked.provider); return choose(asked); },
    /** The model of an earlier run, which may not be on offer any more. */
    shownPast: (model) => (looksLikeKey(model, ai.secrets) ? '[hidden]' : model),
    /** Where a provider that is on would be reached, without looking at it. null when it is off. */
    where: (provider) => (isOn(provider) ? { mode: ai.routes[provider].billing, base_url: ai.routes[provider].baseUrl, bin: ai.routes[provider].bin } : null),
    /** With its key, for the one that sends the request. */
    config: (provider) => ai.routes[provider],
    ask: (provider, question) => clis[provider].ask(question),
  };
}
