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
        include_image_base64: true,
      }),
      signal,
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return { text: '', latencyMs, error: `HTTP ${res.status}: ${errorDetail(detail)}` };
    }
    const json = await res.json();
    const pages: Array<{ markdown?: string; images?: Array<{ id?: string; image_base64?: string | null }> }> =
      Array.isArray(json.pages) ? json.pages : [];
    // The markdown references extracted figures by id (e.g. ![...](img-0.jpeg));
    // swap those for inline data URLs so diagrams actually display.
    const text = pages
      .map((p) => {
        let md = p.markdown ?? '';
        for (const img of p.images ?? []) {
          if (!img?.id || !img.image_base64) continue;
          const src = img.image_base64.startsWith('data:') ? img.image_base64 : `data:image/jpeg;base64,${img.image_base64}`;
          md = md.split(`(${img.id})`).join(`(${src})`);
        }
        return md;
      })
      .join('\n\n')
      .trim();
    return { text, pages: json.usage_info?.pages_processed ?? pages.length, latencyMs };
  } catch (e: any) {
    return { text: '', latencyMs: Date.now() - start, error: abortMessage(e) || String(e) };
  } finally {
    done();
  }
}
