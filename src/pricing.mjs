// What an evaluation costs, by the providers' public price lists. LOCAL ESTIMATES: the provider's own bill is what counts.
// Sources (standard paid tier, USD): https://ai.google.dev/gemini-api/docs/pricing
// https://developers.openai.com/api/docs/pricing and https://platform.claude.com/docs/en/about-claude/pricing
// Update the numbers and AS_OF together.
export const AS_OF = '2026-12-30';

/** USD per 1M tokens. Output includes thinking tokens. */
const RATES = {
  gemini: {
    'gemini-3.5-flash-lite': { in: 0.30, out: 2.50 },
    'gemini-3.8-flash': { in: 1.50, out: 7.50 }, // the price from 2027-01-01, already counted now
  },
  openai: {
    'gpt-6-luna': { in: 0.10, out: 0.50 },
    'gpt-6.1-terra': { in: 1.00, out: 5.00 },
    'gpt-6.2-sol': { in: 2.00, out: 10.00 },
  },
  anthropic: {
    'claude-sonnet-4-6': { in: 3.00, out: 15.00 },
    'claude-haiku-4-5': { in: 1.00, out: 5.00 },
    'claude-sonnet-5-5': { in: 2.00, out: 10.00 },
    'claude-opus-5-5': { in: 4.00, out: 20.00 },
    'claude-sonnet-5-6': { in: 2.00, out: 10.00 },
    'claude-opus-5-6': { in: 4.00, out: 20.00 },
  },
};
const FALLBACK = { in: 10.00, out: 50.00 }; // a model or server not listed counts at the dearest listed price we know of
const TOKENS_PER_IMAGE = 5000, CHARS_PER_TOKEN = 3; // both on the high side, so a reservation covers the real request

function tokensUsd(ai, tokensIn, tokensOut) {
  const known = Object.hasOwn(RATES, ai.provider) ? RATES[ai.provider] : {}, rate = Object.hasOwn(known, ai.model) ? known[ai.model] : FALLBACK;
  return (tokensIn * rate.in + tokensOut * rate.out) / 1e6;
}

// ai.costPerEvalUsd is the fixed price the owner set for their own server, else null. An address on this machine is not
// free by itself: a gateway running here can pass requests on to a paid service.

/** Before a request: everything it sends plus the longest answer it may give, at full price. */
export const estimateUsd = (ai, { chars, images, maxOut }) =>
  ai.costPerEvalUsd ?? tokensUsd(ai, Math.ceil(chars / CHARS_PER_TOKEN) + images * TOKENS_PER_IMAGE, maxOut);

/** After it: what the provider says it used. null when the counts are missing or do not add up, so nothing is undercounted. */
export function actualUsd(ai, usage) {
  if (ai.costPerEvalUsd !== null) return ai.costPerEvalUsd;
  if (!usage) return null;
  const { input, output, total } = usage;
  if (![input, output].every((n) => Number.isFinite(n) && n > 0)) return null;
  if (total !== undefined && total !== input + output) return null;
  return tokensUsd(ai, input, output);
}
