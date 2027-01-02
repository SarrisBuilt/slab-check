// One question about one card, to the provider, model and effort that were picked for it. Over HTTP it goes out on the user's own key, with plain fetch,
// and is counted against the monthly limit before it is sent. A subscription CLI (cli-providers.mjs) has neither key nor price here.
import { randomUUID } from 'node:crypto';
import { CLI_TIMEOUT_MS } from './cli-exec.mjs';
import { cliMessage } from './cli-providers.mjs';
import { modelWords } from './config.mjs';
import { AppError } from './errors.mjs';
import { AS_OF, actualUsd, estimateUsd } from './pricing.mjs';
import { SCHEMA, SCHEMA_NAME, SYSTEM, forAnthropic, jsonInstructions, photoLine, questionFor, readVision } from './prompts.mjs';

const MAX_OUT = 8192, TIMEOUT_MS = 90_000, MAX_REPLY = 2 * 1024 * 1024;
/** Thinking takes time, and over HTTP it counts as output: how many times the usual of each a run gets, by its effort. agy has that in the name of the model. */
const PACE = { high: 2, xhigh: 4, max: 4, ultra: 6 };
const paceOf = ({ effort, model }) => PACE[effort ?? /\((\w+)\)$/.exec(model)?.[1].toLowerCase()] ?? 1;
/** The effort as part of a request, or nothing at all: "default" and null are never sent. */
const withEffort = ({ effort }, build) => (effort && effort !== 'default' ? build(effort) : {});
/** Answers that mean the request was turned away before any work was done. */
const NOT_BILLED = [400, 401, 403, 404];
/** Network errors that can only happen before a single byte of the request has left. */
const NEVER_SENT = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'];

/** Text made safe to show or log: every configured key and anything that looks like a key, a token, an email address or a path on this machine removed, one line, short. */
export function redact(value, secrets = [], max = 300) {
  let out = String(value);
  for (const key of [...secrets].sort((a, b) => b.length - a.length)) out = out.replaceAll(key, '[hidden]').replaceAll(encodeURIComponent(key), '[hidden]');
  return out.replace(/\b(?:access|refresh|id)_token["']?\s*[:=]\s*["']?[^\s"',}]+/gi, '[hidden]').replace(/\bBearer\s+\S+/gi, '[hidden]').replace(/\b(?:sk-|AIza|ya29\.|eyJ)[\w*.-]+/g, '[hidden]')
    .replace(/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[hidden]') // the look back keeps it fast on megabytes without an @
    .replace(/\/(?:home|Users|root|tmp|var|etc|mnt|opt|srv)\/[^\s"'`<>|;:,)]+|[A-Za-z]:\\(?:[^\\\r\n"'`<>|:*?]*\\)*[^\s"'`<>|;:,)]*/g, '[hidden]').replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, max);
}

/** The body of a reply as text, or null when it is larger than MAX_REPLY. The rest of such a reply is never read. */
async function readReply(res) {
  if (!res.body) return '';
  const reader = res.body.getReader(), parts = [];
  const giveUp = () => { reader.cancel().catch(() => {}); return null; };
  if (Number(res.headers.get('content-length')) > MAX_REPLY) return giveUp();
  for (let size = 0; ;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts).toString('utf8');
    size += value.length; if (size > MAX_REPLY) return giveUp(); // counted as it comes in: the length above is only a claim
    parts.push(value);
  }
}

/** The error message fields of a reply, or "" when it has none. */
function upstreamError(json) {
  const body = (Array.isArray(json) ? json[0] : json) ?? {}, e = body.error !== null && typeof body.error === 'object' ? body.error : { message: body.error ?? body.message };
  const t = (v) => (typeof v === 'string' ? v : '');
  return { message: t(e.message), about: [e.message, e.param, e.code].map(t).join(' ') };
}
// Both halves must match, so a bad model or a too long prompt is not mistaken for a server without this response format.
const NAMES_FORMAT = /response[ _]format|json_schema/i;
const SAYS_UNSUPPORTED = /unsupported|(?:not|n't) (?:currently )?support|unavailable|not (?:available|allowed|permitted|implemented)|unknown|unrecogni[sz]ed|unexpected|extra inputs|must be (?:one of|'|")|should be '/i;

// ---- one adapter per provider: the request it wants, and where its answer keeps things ----
// read() returns { text, usage, stop }, where stop is 'refused', 'length' or null.
const GEMINI_REFUSALS = ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY'];
const sum = (...n) => n.reduce((a, b) => a + (b ?? 0), 0);

const gemini = {
  request: ({ ai, system, question, photos, maxOut }) => ({
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(ai.model)}:generateContent`,
    headers: { 'x-goog-api-key': ai.apiKey },
    body: {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: question }, ...photos.flatMap((p) => [{ text: photoLine(p) }, { inlineData: { mimeType: p.mime, data: p.data } }])] }],
      generationConfig: { maxOutputTokens: maxOut, responseMimeType: 'application/json', responseJsonSchema: SCHEMA, ...withEffort(ai, (thinkingLevel) => ({ thinkingConfig: { thinkingLevel: thinkingLevel.toUpperCase() } })) },
    },
  }),
  read(reply) {
    const c = reply.candidates?.[0], u = reply.usageMetadata;
    return {
      text: (c?.content?.parts ?? []).filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join(''),
      usage: u && { input: u.promptTokenCount, output: sum(u.candidatesTokenCount, u.thoughtsTokenCount), total: u.totalTokenCount },
      stop: reply.promptFeedback?.blockReason || GEMINI_REFUSALS.includes(c?.finishReason) ? 'refused' : c?.finishReason === 'MAX_TOKENS' ? 'length' : null,
    };
  },
};

const chatContent = (question, photos) => [
  { type: 'text', text: question },
  ...photos.flatMap((p) => [{ type: 'text', text: photoLine(p) }, { type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.data}`, detail: 'high' } }]),
];
const STRICT_FORMAT = { type: 'json_schema', json_schema: { name: SCHEMA_NAME, strict: true, schema: SCHEMA } };
function readChat(reply) {
  const c = reply.choices?.[0], content = c?.message?.content ?? '', u = reply.usage, parts = Array.isArray(content) ? content : [{ text: String(content) }];
  return {
    text: parts.map((p) => p?.text ?? '').join(''),
    usage: u && { input: u.prompt_tokens, output: u.completion_tokens, total: u.total_tokens },
    stop: c?.message?.refusal || c?.finish_reason === 'content_filter' || parts.some((p) => p?.type === 'refusal') ? 'refused' : c?.finish_reason === 'length' ? 'length' : null,
  };
}
const openai = {
  request: ({ ai, system, question, photos, maxOut }) => ({
    url: 'https://api.openai.com/v1/chat/completions',
    headers: { Authorization: `Bearer ${ai.apiKey}` },
    body: { model: ai.model, max_completion_tokens: maxOut, ...withEffort(ai, (reasoning_effort) => ({ reasoning_effort })), messages: [{ role: 'system', content: system }, { role: 'user', content: chatContent(question, photos) }], response_format: STRICT_FORMAT },
  }),
  read: readChat,
};
const compatible = {
  request: ({ ai, system, question, photos, mode, maxOut }) => ({
    url: `${ai.baseUrl}/chat/completions`,
    // Only AI_API_KEY ever goes here, never another provider's key.
    headers: ai.apiKey ? { Authorization: `Bearer ${ai.apiKey}` } : {},
    body: {
      model: ai.model, max_tokens: maxOut, ...withEffort(ai, (reasoning_effort) => ({ reasoning_effort })),
      messages: [{ role: 'system', content: system + (mode === 'json_schema' ? '' : jsonInstructions) }, { role: 'user', content: chatContent(question, photos) }],
      ...(mode === 'json_schema' && { response_format: STRICT_FORMAT }),
      ...(mode === 'json_object' && { response_format: { type: 'json_object' } }),
    },
  }),
  read: readChat,
};

const anthropic = {
  request: ({ ai, system, question, photos, maxOut }) => ({
    url: 'https://api.anthropic.com/v1/messages',
    headers: { 'x-api-key': ai.apiKey, 'anthropic-version': '2023-06-01' },
    body: {
      model: ai.model, max_tokens: maxOut, system,
      messages: [{ role: 'user', content: [{ type: 'text', text: question }, ...photos.flatMap((p) => [{ type: 'text', text: photoLine(p) }, { type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } }])] }],
      output_config: { format: { type: 'json_schema', schema: forAnthropic(SCHEMA) }, ...withEffort(ai, (effort) => ({ effort })) },
    },
  }),
  read(reply) {
    const u = reply.usage;
    return {
      text: (reply.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join(''),
      usage: u && { input: sum(u.input_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens), output: u.output_tokens },
      stop: reply.stop_reason === 'refusal' ? 'refused' : reply.stop_reason === 'max_tokens' ? 'length' : null,
    };
  },
};
const ADAPTERS = { gemini, openai, anthropic, 'openai-compatible': compatible };

/** routes: from createRoutes. secrets: every configured key. timeoutMs: one limit for every run, instead of the ones that go by provider and effort. */
export function createVision({ routes, db, secrets = [], monthlyBudgetUsd = 10, fetchImpl = globalThis.fetch, now = () => new Date(), timeoutMs }) {
  const month = () => now().toISOString().slice(0, 7);
  const clean = (s, max) => redact(s, secrets, max);
  /** detail is for the server log only. Both texts are free of keys. */
  const fail = (status, message, code, detail = '') => Object.assign(new AppError(status, clean(message), code), { detail: clean(detail, 600) });

  /** Checks the limit and writes the reservation in one transaction, so two requests at once cannot both take the last of it. */
  const reserve = ({ provider, model }, evaluation_id, est_usd) => db.tx(() => {
    const m = month(), at = now().getTime();
    if (est_usd > 0 && monthlyBudgetUsd > 0 && db.monthSpend(m) + est_usd > monthlyBudgetUsd + 1e-9) throw fail(429, 'Monthly local budget limit reached. Raise MONTHLY_BUDGET_USD in .env to continue.', 'budget_limit');
    return db.insert('spend_events', { id: randomUUID(), month: m, evaluation_id, provider, model, status: 'reserved', est_usd, created_at: at, updated_at: at }).id;
  });
  const settle = (id, status, actual_usd) => db.update('spend_events', id, { status, actual_usd, updated_at: now().getTime() });

  function classify({ label, provider, model }, status, said) {
    const detail = `HTTP ${status}: ${said}`;
    if (status === 401 || status === 403 || /API_KEY_INVALID|API key not valid|API key expired/i.test(said)) return fail(502, `${label} refused the API key. Check it in .env and restart.`, 'bad_key', detail);
    if (status === 404) return fail(502, provider === 'openai-compatible' ? 'The AI server does not know this address or model. Check AI_BASE_URL, including its prefix such as /v1, and the model names in .env.' : `${label} does not offer ${modelWords(model)} to this key. Pick another one, or check the model names in .env.`, 'bad_model', detail);
    if (status === 429) return fail(502, `${label} says too many requests, or no credit left. Wait a minute, then try again.`, 'rate_limit', detail);
    const why = clean(said, 200);
    return fail(502, `${label} returned an error (HTTP ${status})${why ? `: ${why}` : '.'}`, 'provider', detail);
  }

  /** One request, with its own reservation. Until there is a clear answer the reservation stays: the work may have been done, and billed. */
  async function send({ url, headers, body }, { asked, evaluationId, est, limitMs, signal }) {
    if (signal?.aborted) throw fail(499, 'Stopped.', 'stopped');
    const payload = JSON.stringify(body);
    try { headers = new Headers({ 'Content-Type': 'application/json', ...headers }); } catch { throw fail(502, 'The API key has characters that cannot be sent. Check it in .env.', 'bad_key'); }
    const spend = reserve(asked, evaluationId, est), timeout = AbortSignal.timeout(limitMs);
    let res, raw;
    try {
      // Following a redirect could hand the key and the photos to another host.
      res = await fetchImpl(url, { method: 'POST', headers, body: payload, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      raw = await readReply(res);
    } catch (e) {
      if (signal?.aborted) throw fail(499, 'Stopped.', 'stopped');
      if (timeout.aborted || e?.name === 'TimeoutError') throw fail(504, `${asked.label} did not answer within ${Math.round(limitMs / 1000)} seconds. Try again.`, 'timeout');
      const why = e?.cause?.code ?? e?.code ?? '';
      if (!res && NEVER_SENT.includes(why)) settle(spend, 'released', 0);
      throw fail(502, `Could not reach ${asked.label}${why ? ` (${why})` : ''}. Check the server's connection, then try again.`, 'network', `${e?.message ?? e} ${e?.cause?.message ?? ''}`);
    }
    // Whatever its status says: what was billed for it is unknown, so the reservation stays.
    if (raw === null) throw fail(502, 'The AI provider returned a response that was too large.', 'too_large', `HTTP ${res.status}`);
    let json = null;
    try { json = JSON.parse(raw); } catch { /* a proxy's error page, or a cut-off answer */ }
    const isJson = json !== null && typeof json === 'object';
    if (!res.ok || !isJson || json.error) { // some gateways report a failure with status 200
      if (NOT_BILLED.includes(res.status) && isJson) settle(spend, 'released', 0);
      if (res.ok && !isJson) throw fail(502, `${asked.label} gave an answer this app could not read. Try again.`, 'provider', 'the answer was not JSON');
      const { message, about } = upstreamError(json);
      throw Object.assign(classify(asked, res.status, message), { formatUnsupported: res.status === 400 && NAMES_FORMAT.test(about) && SAYS_UNSUPPORTED.test(about) });
    }
    const answer = ADAPTERS[asked.provider].read(json), actual = actualUsd(asked, answer.usage);
    if (actual !== null) settle(spend, 'settled', actual); // without usable counts the estimate stands
    return answer;
  }

  return {
    budget: () => ({ spent_usd: Math.round(db.monthSpend(month()) * 1e4) / 1e4, limit_usd: monthlyBudgetUsd, as_of: AS_OF }),

    /** route: from routes.pick. photos: [{ id, slot, label, mime, data }] with data in base64. Resolves to the checked answer. */
    async inspect({ route, evaluationId, card, centering, photos, signal }) {
      const asked = { ...routes.config(route.provider), ...route }; // the settings as this run uses them: its own model, and so its own price
      const subscription = asked.mode === 'subscription', pace = paceOf(asked), limitMs = timeoutMs ?? (subscription ? CLI_TIMEOUT_MS : TIMEOUT_MS) * pace, maxOut = MAX_OUT * pace;
      const question = questionFor({ card, centering, photoCount: photos.length }), ids = photos.map((p) => p.id);
      if (subscription) {
        let text;
        try { text = await routes.ask(asked.provider, { model: asked.model, effort: asked.effort, system: SYSTEM, question, photos, signal, timeoutMs: limitMs }); } catch (e) {
          if (signal?.aborted || e.code === 'stopped') throw fail(499, 'Stopped.', 'stopped');
          // Cleaned as a whole before it is cut, so that no half of a token is left. What went wrong stands at the end.
          throw Object.assign(fail(e.code === 'timeout' ? 504 : 502, cliMessage(e.code, asked), e.code ?? 'crashed'), { detail: clean(e.detail ?? e.stack, Infinity).slice(-600) });
        }
        if (!text.trim()) throw fail(502, cliMessage('no_answer', asked), 'no_answer');
        return readVision(text, ids);
      }
      const est = estimateUsd(asked, { chars: JSON.stringify(SCHEMA).length * 2 + SYSTEM.length + question.length + photos.map(photoLine).join('').length, images: photos.length, maxOut });
      const ask = (mode) => send(ADAPTERS[asked.provider].request({ ai: asked, system: SYSTEM, question, photos, mode, maxOut }), { asked, evaluationId, est, limitMs, signal });

      let answer;
      if (asked.outputMode !== 'auto') answer = await ask(asked.outputMode);
      else {
        try { answer = await ask('json_schema'); } catch (e) {
          if (!e.formatUnsupported) throw e;
          answer = await ask('json_object'); // once, and with its own place in the budget
        }
      }
      if (answer.stop === 'refused') throw fail(502, `${asked.label} declined to answer for these photos.`, 'refused');
      if (answer.stop === 'length') throw fail(502, `${asked.label} ran out of room before finishing its answer. Try again, or use a different model.`, 'too_long');
      if (!answer.text.trim()) throw fail(502, `${asked.label} sent an empty answer. Try again.`, 'no_answer');
      return readVision(answer.text, ids);
    },
  };
}
