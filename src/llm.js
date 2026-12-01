// Minimal OpenAI-compatible chat client for the homelab llama-server.

import { log } from './util.js';

export async function chat(cfg, system, user, maxTokens = 512) {
  const url = `${cfg.llmBaseUrl}/chat/completions`;
  const base = {
    model: cfg.llmModel,
    temperature: 0,
    max_tokens: maxTokens,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  };

  // Prefer strict JSON mode; fall back if the server rejects it.
  for (const jsonMode of [true, false]) {
    const body = jsonMode ? { ...base, response_format: { type: 'json_object' } } : base;
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.llmApiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(cfg.llmTimeoutMs),
      });
      if (r.status === 400 && jsonMode) continue;
      if (!r.ok) throw new Error(`llama-server HTTP ${r.status}`);
      const j = await r.json();
      return j.choices?.[0]?.message?.content ?? null;
    } catch (e) {
      if (!jsonMode) {
        log.error('LLM request failed:', e.message);
        return null;
      }
    }
  }
  return null;
}

export function extractJson(text) {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export async function chatJson(cfg, system, user, maxTokens = 512) {
  const text = await chat(cfg, system, user, maxTokens);
  return text ? extractJson(text) : null;
}
