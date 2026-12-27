// Minimal Groq (OpenAI-compatible) client. The key lives in a 0600 file on the
// Sprite (outside the repo). It is never logged or returned by any endpoint.
import fs from 'node:fs';
import path from 'node:path';

export const KEY_FILE = process.env.GROQ_KEY_FILE ||
  path.join(process.env.HOME || '/tmp', '.config', 'leftover-legacy', 'groq_key');
export const TEXT_MODEL = process.env.GROQ_TEXT_MODEL || 'openai/gpt-oss-120b';
// Free-tier Groq has per-model tokens-per-minute limits, so on a 429 we hop to
// the next model (each has its own bucket) before waiting.
export const FALLBACK_MODELS = (process.env.GROQ_FALLBACK_MODELS || 'openai/gpt-oss-20b,qwen/qwen3.8-27b').split(',').filter(Boolean);
export const VISION_MODELS = (process.env.GROQ_VISION_MODELS || 'qwen/qwen3.8-27b,meta-llama/llama-4-scout-17b-16e-instruct').split(',');

function key() {
  if (process.env.GROQ_API_KEY) return process.env.GROQ_API_KEY.trim();
  try { return fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch { return ''; }
}
export function hasKey() { return key().length > 10; }

export async function chat(body, { timeoutMs = 45000 } = {}) {
  const k = key();
  if (!k) throw new Error('Groq key not installed on this Sprite yet');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${k}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = json?.error?.message || `HTTP ${res.status}`;
      const err = new Error(`Groq: ${msg}`); err.status = res.status; err.groq = json?.error; throw err;
    }
    return json;
  } finally { clearTimeout(t); }
}

export async function models() {
  const res = await fetch('https://api.groq.com/openai/v1/models', { headers: { authorization: `Bearer ${key()}` } });
  if (!res.ok) throw new Error(`Groq models HTTP ${res.status}`);
  return (await res.json()).data.map(m => m.id);
}

/** Describe a photo with the first vision model that answers. */
export async function describeImage(dataUrl, prompt) {
  let lastErr;
  for (const model of VISION_MODELS) {
    try {
      const r = await chat({
        model,
        temperature: 0.2,
        max_completion_tokens: 700,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: dataUrl } }] }],
      }, { timeoutMs: 40000 });
      let text = r.choices?.[0]?.message?.content || '';
      text = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      return { model, text };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('No vision model available');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Chat with automatic model fallback + one short wait on rate limits. Returns {resp, model}. */
export async function chatResilient(body, models = [TEXT_MODEL, ...FALLBACK_MODELS]) {
  let lastErr; let waited = false;
  for (let pass = 0; pass < 2; pass++) {
    for (const model of models) {
      const b = { ...body, model };
      if (!model.startsWith('openai/gpt-oss')) delete b.reasoning_effort;
      try { return { resp: await chat(b), model }; }
      catch (e) {
        lastErr = e;
        if (e.status !== 429 && !(e.status === 400 && /tool/i.test(e.message))) throw e;
      }
    }
    if (waited) break;
    const m = /try again in ([\d.]+)s/i.exec(lastErr?.message || '');
    const secs = Math.min(20, m ? parseFloat(m[1]) + 0.5 : 8);
    await sleep(secs * 1000); waited = true;
  }
  throw lastErr;
}
