// Who answers the next run, and what is known about the cost.
const usd = (n) => `$${n.toFixed(2)}`;
/** A model with its effort, as it is shown. "default" is what the provider does by itself, so it is left out. */
export const modelOf = ({ model, effort }) => (effort && effort !== 'default' ? `${model} (${effort})` : model);
/**
 * What the next run asks for: { ready, provider, route, model, effort, error }. saved is what was picked on this page: { provider, model, effort }, each only if
 * there is one. A provider that is off, or a model that is gone, stays the answer, with ready false: only a person moves on to another one, which may be billed in another way.
 */
export function pickRoute(ai, saved) {
  const provider = saved.provider ?? ai.provider, route = ai.routes.find((r) => r.provider === provider), no = (error) => ({ ready: false, provider, route, model: null, effort: null, error });
  if (!route) return no((provider === ai.provider || ai.state === 'disabled') && ai.error ? ai.error : 'The provider picked here is turned off or not set up any more. Pick another one, or look in Settings.');
  if (route.state !== 'ready') return no(route.error);
  const wanted = saved.model || route.model, model = route.models.find((m) => m.id === wanted); // one that was picked and is gone stays the answer too
  if (!model) return no(`${route.label} does not offer the chosen model. Pick another one.`); // without its name, which could be anything that was pasted there
  const effort = [saved.effort, model.id === route.model ? route.effort : null].find((e) => model.efforts.includes(e)) ?? model.defaultEffort;
  return { ready: true, provider, route, model: model.id, effort, error: null };
}
/** The line under the header. esc makes text safe to put into HTML. */
export function statusHtml({ ai, budget }, esc, saved = {}) {
  const pick = pickRoute(ai, saved), billing = pick.route?.billing ?? ai.billing, off = pick.route?.state ?? (ai.state === 'ready' ? 'paused' : ai.state);
  const who = pick.ready ? `<span class="ai ready">${esc(pick.route.label)} <small>${esc(modelOf(pick))}</small></span>` : `<span class="ai ${off === 'ready' ? 'paused' : off}">${esc(pick.error)}</span>`;
  // Not "free": a subscription can have paid overage turned on, and only its provider knows.
  if (billing === 'subscription') return `${who}<span class="meter">Subscription CLI (billing not tracked here)</span>`;
  return `${who}<span class="meter" title="This app's own estimate. Your provider's bill is what counts."><b>${usd(budget.spent_usd)}</b>${budget.limit_usd ? ` of ${usd(budget.limit_usd)}` : ''} this month (est.)${budget.limit_usd ? '' : ', no limit set'}</span>`;
}

// ---- the AI lists ----
/** What an effort is called in a list. */
export const effortName = (e) => ({ default: 'Provider default', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' })[e] ?? e;
/** The options of a list of providers, by how each one is paid for. One that cannot be picked now is there as well, with the reason. */
export function providerOptions(list, esc, value) {
  return [['subscription', 'Subscription'], ['api', 'API key or own server']].map(([billing, name]) => {
    const own = list.filter((p) => p.billing === billing).map((p) => `<option value="${esc(p.provider)}"${p.provider === value ? ' selected' : ''}${p.blocked ? ' disabled' : ''}>${esc(p.blocked ? `${p.label} (${p.blocked})` : p.label)}</option>`);
    return own.length ? `<optgroup label="${name}">${own.join('')}</optgroup>` : '';
  }).join('');
}
/** The words and the color of a pill, by state: how the AI as a whole is set up, and what .env has for one API provider. */
export const AI_BADGE = { checking: ['Checking...', ''], disabled: ['Off (optional)', ''], invalid: ['Needs a fix', 'warn'], paused: ['Pick a provider', 'warn'], ready: ['Configured', 'yes'] };
const KEY_BADGE = { configured: ['Configured', 'yes'], excluded: ['Excluded', ''], not_set: ['Not set', ''], invalid: ['Needs a fix', 'warn'] };
/** The rows for the API providers in Settings, those that are not set up included. */
export const keyRows = (list, esc) => list.filter((p) => p.billing === 'api').map((p) => `<li${p.status === 'configured' ? '' : ' class="muted"'}><div class="who"><b>${esc(p.label)}</b> <span class="badge ${KEY_BADGE[p.status][1]}">${KEY_BADGE[p.status][0]}</span></div>${p.hint ? `<p class="fine">${esc(p.hint)}</p>` : ''}</li>`).join('');
/** One line about who pays, by kind of provider. */
export const billingNote = (billing) => (billing === 'subscription' ? "Runs on the subscription this server's CLI is signed in to. Billing is not tracked here." : billing === 'api' ? 'Each request is billed to your own API key, or runs on your own server.' : '');
/** An example of a model ID, by API provider. */
export const MODEL_EXAMPLE = { gemini: 'gemini-2.5-pro', openai: 'gpt-5.4', anthropic: 'claude-opus-4-6', 'openai-compatible': 'llama3.2-vision:11b' };
/** One line about what a model that is added in Settings counts for, and its effort. */
export const customNote = (provider) => (provider === 'openai-compatible' ? "Counts at AI_COST_PER_EVAL_USD when .env sets it, also if that is 0. Otherwise it counts at this app's own high estimate."
  : `A model that is not in this app's price list counts at a high estimate against MONTHLY_BUDGET_USD. That is a local guard, not your provider's bill. Its effort is Provider default, unless ${provider.toUpperCase()}_CUSTOM_EFFORTS in .env names others.`);
