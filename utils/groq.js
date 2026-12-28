// Small Groq helper: one request, a hard timeout, JSON text back.
// Kept separate so the planner can be tested without the network.

// Groq retires models from time to time. Override with GROQ_MODEL in .env without touching code.
export const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
const TIMEOUT_MS = Number(process.env.GROQ_TIMEOUT_MS) || 15000;

function stripFences(text) {
  let t = String(text || '').trim();
  if (t.startsWith('```')) t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return t;
}

/**
 * Sends a system + user prompt and returns the model's text with markdown fences removed.
 * Throws on a network error, a timeout, a non-200 status or an empty reply.
 */
export async function askGroq(systemPrompt, userPrompt) {
  if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY is not set');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const send = (jsonMode) =>
      fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
        },
        body: JSON.stringify({
          model: GROQ_MODEL,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          ...(jsonMode && { response_format: { type: 'json_object' } }),
        }),
      });
    let res = await send(true);
    if (res.status === 400) res = await send(false); // the model or this reply did not work in JSON mode
    if (!res.ok) throw new Error(`Groq returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    const text = stripFences(data.choices?.[0]?.message?.content);
    if (!text) throw new Error('Groq returned an empty reply');
    return text;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`Groq timed out after ${TIMEOUT_MS} ms`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}