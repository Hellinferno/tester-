// NVIDIA-hosted OCR models (nemotron-ocr / nemoretriever-ocr) via the app's
// /api/nvidia-ocr proxy — their API sends no CORS headers, so the browser
// can't call it directly. The response is a list of text detections; we merge
// them (paragraph level) into plain text. No token usage; billed per request.

import { abortMessage, errorDetail, makeSignal } from './signal';

export const isNvidiaOcrModel = (model: string) => /nemotron-ocr|nemoretriever-ocr/i.test(model.trim());

export interface NvidiaOcrResult {
  text: string;
  latencyMs: number;
  error?: string;
}

export async function nvidiaOcr(opts: {
  model: string;
  apiKey: string;
  imageDataUrl: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<NvidiaOcrResult> {
  const start = Date.now();
  if (!opts.apiKey) return { text: '', latencyMs: 0, error: 'No API key set' };
  const model = opts.model.includes('/') ? opts.model.trim() : `nvidia/${opts.model.trim()}`;
  const { signal, done } = makeSignal(opts.signal, opts.timeoutMs);
  try {
    const res = await fetch('/api/nvidia-ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: opts.apiKey, model, imageDataUrl: opts.imageDataUrl }),
      signal,
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return { text: '', latencyMs, error: `HTTP ${res.status}: ${errorDetail(detail)}` };
    }
    const json = await res.json();
    const detections: Array<{ text_prediction?: { text?: string } }> = json.data?.[0]?.text_detections ?? [];
    return {
      text: detections
        .map((d) => d.text_prediction?.text ?? '')
        .filter(Boolean)
        .join('\n\n')
        .trim(),
      latencyMs,
    };
  } catch (e: any) {
    return { text: '', latencyMs: Date.now() - start, error: abortMessage(e) || String(e) };
  } finally {
    done();
  }
}
