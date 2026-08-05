// Mistral's dedicated OCR API (POST <base>/ocr). Unlike the chat-completions
// vision path it takes a `document` payload and returns per-page markdown;
// billing is per page, so there is no token usage to report.

import { abortMessage, errorDetail, makeSignal } from './signal';

export const isMistralOcrModel = (model: string) => /^mistral-ocr/i.test(model.trim());

export interface MistralOcrResult {
  text: string;
  pages?: number;
  latencyMs: number;
  error?: string;
}

export async function mistralOcr(opts: {
  model: string;
  apiKey: string;
  baseUrl: string;
  imageDataUrl: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<MistralOcrResult> {
  const start = Date.now();
  if (!opts.apiKey) return { text: '', latencyMs: 0, error: 'No API key set' };
  const { signal, done } = makeSignal(opts.signal, opts.timeoutMs);
  try {
    const res = await fetch(`${opts.baseUrl}/ocr`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${opts.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: opts.model,
        document: { type: 'image_url', image_url: opts.imageDataUrl },
      }),
      signal,
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return { text: '', latencyMs, error: `HTTP ${res.status}: ${errorDetail(detail)}` };
    }
    const json = await res.json();
    const pages: Array<{ markdown?: string }> = Array.isArray(json.pages) ? json.pages : [];
    return {
      text: pages.map((p) => p.markdown ?? '').join('\n\n').trim(),
      pages: json.usage_info?.pages_processed ?? pages.length,
      latencyMs,
    };
  } catch (e: any) {
    return { text: '', latencyMs: Date.now() - start, error: abortMessage(e) || String(e) };
  } finally {
    done();
  }
}
