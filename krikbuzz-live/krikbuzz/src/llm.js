// Tiny LLM client (Anthropic or any OpenAI-compatible API) with timeout, concurrency cap and circuit breaker.
import { config } from './config.js';

const L = config.llm;
let inflight = 0, failures = 0, openUntil = 0;

export const llmEnabled = () => L.provider !== 'none' && !!L.apiKey && !!L.model;

export async function complete(system, user, { maxTokens = 200 } = {}) {
  if (!llmEnabled() || inflight >= 8 || Date.now() < openUntil) return null;
  inflight++;
  try {
    const anthropic = L.provider === 'anthropic';
    const url = anthropic
      ? `${L.baseUrl || 'https://api.anthropic.com'}/v1/messages`
      : `${L.baseUrl || 'https://api.openai.com/v1'}/chat/completions`;
    const res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(L.timeoutMs),
      headers: {
        'content-type': 'application/json',
        ...(anthropic ? { 'x-api-key': L.apiKey, 'anthropic-version': '2023-06-01' }
          : { authorization: `Bearer ${L.apiKey}` }),
      },
      body: JSON.stringify(anthropic
        ? { model: L.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }
        : { model: L.model, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
    });
    if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
    const j = await res.json();
    failures = 0;
    const text = anthropic ? j.content?.find((b) => b.type === 'text')?.text : j.choices?.[0]?.message?.content;
    return text?.trim() || null;
  } catch (err) {
    console.error(err.message);
    if (++failures >= 5) { openUntil = Date.now() + 30000; failures = 0; }
    return null;                         // every caller has a non-LLM fallback
  } finally { inflight--; }
}
