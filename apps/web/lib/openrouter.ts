// Direct browser client for OpenRouter (BYOK). All AI work — chat, OCR (vision),
// STT (audio), analysis — is a chat-completions call; modality is just the
// content parts you attach. Web search uses OpenRouter's built-in `web` plugin.

import { abortMessage, errorDetail, makeSignal } from './signal';
import { geminiChat, geminiChatStream } from './gemini';

export type Provider = 'openrouter' | 'gemini' | 'custom';

export const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'input_audio'; input_audio: { data: string; format: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  reasoning_tokens?: number;
}

export interface ChatOptions {
  model: string;
  messages: ChatMessage[];
  apiKey: string;
  provider?: Provider;
  baseUrl?: string;
  temperature?: number;
  webSearch?: boolean;
  maxTokens?: number;
  thinkingBudget?: number; // reasoning token budget; 0/undefined = model default
  signal?: AbortSignal;
  timeoutMs?: number;
}

function headers(apiKey: string, custom: boolean): Record<string, string> {
  // Custom endpoints get minimal headers so strict CORS servers don't reject
  // the preflight over the OpenRouter-specific ones.
  if (custom) {
    return { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
  }
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'https://testing-ground.app',
    'X-Title': 'Testing Ground',
  };
}

function requestBody(opts: ChatOptions, stream: boolean) {
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    temperature: opts.temperature ?? 0.7,
    stream,
  };
  // The web-search plugin is OpenRouter-only — don't send it to custom endpoints.
  if (opts.webSearch && opts.provider !== 'custom') body.plugins = [{ id: 'web' }];

  // Thinking budget → OpenRouter's top-level `reasoning` object. Not for custom
  // endpoints (strict servers may reject the unknown key); non-reasoning models
  // silently ignore it.
  const budget = opts.thinkingBudget && opts.thinkingBudget > 0 ? Math.floor(opts.thinkingBudget) : 0;
  if (budget > 0 && opts.provider !== 'custom') body.reasoning = { max_tokens: budget };

  // Anthropic requires the request's max_tokens to EXCEED the reasoning budget,
  // so give the visible answer headroom above it. Other models stay uncapped
  // unless the caller set an explicit maxTokens.
  let maxTok = opts.maxTokens && opts.maxTokens > 0 ? opts.maxTokens : 0;
  if (budget > 0 && /anthropic\/|claude/i.test(opts.model) && maxTok <= budget) maxTok = budget + 4096;
  if (maxTok > 0) body.max_tokens = maxTok;

  if (stream) body.stream_options = { include_usage: true };
  return body;
}

export interface ChatResult {
  text: string;
  usage?: Usage;
  latencyMs: number;
  error?: string;
}

/** Non-streaming completion. Returns text + usage + latency; never throws. */
export async function chat(opts: ChatOptions): Promise<ChatResult> {
  if (opts.provider === 'gemini') return geminiChat(opts);
  const start = Date.now();
  if (!opts.apiKey) return { text: '', latencyMs: 0, error: 'No API key set' };
  const custom = opts.provider === 'custom';
  const base = opts.baseUrl || OPENROUTER_BASE;
  const { signal, done } = makeSignal(opts.signal, opts.timeoutMs);
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: headers(opts.apiKey, custom),
      body: JSON.stringify(requestBody(opts, false)),
      signal,
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return { text: '', latencyMs, error: `HTTP ${res.status}: ${errorDetail(detail)}` };
    }
    const json = await res.json();
    const usage: Usage | undefined = json.usage
      ? { ...json.usage, reasoning_tokens: json.usage.completion_tokens_details?.reasoning_tokens }
      : undefined;
    return { text: json.choices?.[0]?.message?.content ?? '', usage, latencyMs };
  } catch (e: any) {
    return { text: '', latencyMs: Date.now() - start, error: abortMessage(e) || String(e) };
  } finally {
    done();
  }
}

export interface StreamMeta {
  usage?: Usage;
  latencyMs: number;
}

/** Streaming completion. Yields content deltas; calls onDone once with usage +
 *  latency when the stream ends. Throws on non-OK response. */
export async function* chatStream(
  opts: ChatOptions,
  onDone?: (m: StreamMeta) => void,
): AsyncGenerator<string> {
  if (opts.provider === 'gemini') {
    yield* geminiChatStream(opts, onDone);
    return;
  }
  if (!opts.apiKey) throw new Error('No API key set');
  const start = Date.now();
  let usage: Usage | undefined;
  let finished = false;
  const finish = () => {
    if (!finished) {
      finished = true;
      onDone?.({ usage, latencyMs: Date.now() - start });
    }
  };
  const custom = opts.provider === 'custom';
  const base = opts.baseUrl || OPENROUTER_BASE;
  const { signal, done } = makeSignal(opts.signal, opts.timeoutMs);
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: headers(opts.apiKey, custom),
      body: JSON.stringify(requestBody(opts, true)),
      signal,
    });
    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${errorDetail(detail)}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done: rdone, value } = await reader.read();
      if (rdone) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const data = t.slice(5).trim();
        if (data === '[DONE]') return;
        try {
          const obj = JSON.parse(data);
          if (obj.usage) usage = obj.usage;
          const delta = obj.choices?.[0]?.delta?.content;
          if (delta) yield delta as string;
        } catch {
          /* keepalive / partial line */
        }
      }
    }
  } finally {
    finish();
    done();
  }
}

/** Build a user message with optional image (data URL) and audio (base64). */
export function userMessage(
  text: string,
  images?: string | string[],
  audio?: { data: string; format: string },
): ChatMessage {
  const imgs = images ? (Array.isArray(images) ? images : [images]) : [];
  if (!imgs.length && !audio) return { role: 'user', content: text };
  const parts: ContentPart[] = [];
  if (text) parts.push({ type: 'text', text });
  for (const url of imgs) parts.push({ type: 'image_url', image_url: { url } });
  if (audio) parts.push({ type: 'input_audio', input_audio: audio });
  return { role: 'user', content: parts };
}

export function fileToDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result as string);
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
}

/** base64 payload + format from an audio File (for the input_audio content part). */
export async function fileToAudio(file: File): Promise<{ data: string; format: string }> {
  const dataUrl = await fileToDataURL(file);
  const base64 = dataUrl.split(',')[1] || '';
  const format = (file.name.split('.').pop() || 'mp3').toLowerCase();
  return { data: base64, format };
}

export interface OrModel {
  id: string;
  name?: string;
  pricing?: { prompt: number; completion: number };
  inputs?: string[];
}

// ── Staged pipeline: OCR / STT run as their own visible steps ─────────
export type StageName = 'ocr' | 'stt' | 'answer';

export interface Stage {
  name: StageName;
  label: string;
  text: string;
  usage?: Usage;
  latencyMs: number;
  error?: string;
}

export interface PipelineResult {
  stages: Stage[];
  answer: string;
  totalLatencyMs: number;
  totalTokens: number;
  totalCost?: number;
  error?: string;
}

export interface PipelineInput {
  model: string;
  apiKey: string;
  provider?: Provider;
  baseUrl?: string;
  prompt: string;
  system?: string;
  temperature?: number;
  webSearch?: boolean;
  images?: string[];
  audio?: { data: string; format: string };
  maxTokens?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  pricing?: { prompt: number; completion: number };
}

export const OCR_INSTRUCTION =
  'Extract ALL text from this image, verbatim, preserving line breaks. If the image contains no text, briefly describe it. Output only the result — no preamble or commentary.';
export const STT_INSTRUCTION =
  'Transcribe this audio verbatim. Output only the transcript — no preamble or commentary.';

/** Run OCR (if image) and/or STT (if audio) as separate steps, then answer the
 *  prompt using the extracted text. Each step reports its own text + usage + ms. */
export async function runPipeline(inp: PipelineInput): Promise<PipelineResult> {
  const stages: Stage[] = [];
  const images = inp.images || [];
  let sttText = '';

  // OCR each image as its own visible step.
  for (let i = 0; i < images.length; i++) {
    const r = await chat({
      model: inp.model,
      apiKey: inp.apiKey,
      provider: inp.provider,
      baseUrl: inp.baseUrl,
      temperature: 0,
      signal: inp.signal,
      timeoutMs: inp.timeoutMs,
      maxTokens: inp.maxTokens,
      messages: [userMessage(OCR_INSTRUCTION, images[i])],
    });
    stages.push({
      name: 'ocr',
      label: images.length > 1 ? `OCR — image ${i + 1}` : 'OCR — read',
      text: r.text,
      usage: r.usage,
      latencyMs: r.latencyMs,
      error: r.error,
    });
  }

  if (inp.audio) {
    const r = await chat({
      model: inp.model,
      apiKey: inp.apiKey,
      provider: inp.provider,
      baseUrl: inp.baseUrl,
      temperature: 0,
      signal: inp.signal,
      timeoutMs: inp.timeoutMs,
      maxTokens: inp.maxTokens,
      messages: [userMessage(STT_INSTRUCTION, undefined, inp.audio)],
    });
    stages.push({ name: 'stt', label: 'STT — transcript', text: r.text, usage: r.usage, latencyMs: r.latencyMs, error: r.error });
    sttText = r.text;
  }

  // Answer sees the actual images (real multimodal response) + the transcript.
  const context = sttText ? `\n\n[Audio transcript]\n${sttText}` : '';
  const answerPrompt = (inp.prompt?.trim() || 'Analyze the provided content.') + context;

  const r = await chat({
    model: inp.model,
    apiKey: inp.apiKey,
    provider: inp.provider,
    baseUrl: inp.baseUrl,
    temperature: inp.temperature,
    webSearch: inp.webSearch,
    signal: inp.signal,
    timeoutMs: inp.timeoutMs,
    maxTokens: inp.maxTokens,
    messages: inp.system
      ? [{ role: 'system', content: inp.system }, userMessage(answerPrompt, images)]
      : [userMessage(answerPrompt, images)],
  });
  stages.push({ name: 'answer', label: 'Answer', text: r.text, usage: r.usage, latencyMs: r.latencyMs, error: r.error });

  const totalLatencyMs = stages.reduce((s, x) => s + (x.latencyMs || 0), 0);
  const totalTokens = stages.reduce((s, x) => s + (x.usage?.total_tokens || 0), 0);
  const totalCost = inp.pricing ? stages.reduce((s, x) => s + usdCost(x.usage, inp.pricing), 0) : undefined;
  const error = stages.find((s) => s.error)?.error;
  return { stages, answer: r.text, totalLatencyMs, totalTokens, totalCost, error };
}

/** Live model list from OpenRouter (public; no key needed). */
export async function fetchModels(): Promise<OrModel[]> {
  try {
    const res = await fetch(`${OPENROUTER_BASE}/models`);
    const json = await res.json();
    return (json.data || [])
      .map((m: any) => ({
        id: m.id as string,
        name: m.name as string,
        pricing: m.pricing
          ? { prompt: Number(m.pricing.prompt) || 0, completion: Number(m.pricing.completion) || 0 }
          : undefined,
        inputs: Array.isArray(m.architecture?.input_modalities) ? m.architecture.input_modalities : undefined,
      }))
      .sort((a: OrModel, b: OrModel) => a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}

let _modelsCache: OrModel[] | null = null;
let _modelsInflight: Promise<OrModel[]> | null = null;

/** Cached model list — shared by the pickers and the cost estimator. */
export function fetchModelsCached(): Promise<OrModel[]> {
  if (_modelsCache) return Promise.resolve(_modelsCache);
  if (!_modelsInflight)
    _modelsInflight = fetchModels().then((m) => {
      _modelsCache = m;
      return m;
    });
  return _modelsInflight;
}

export function pricingFor(models: OrModel[], id: string): { prompt: number; completion: number } | undefined {
  return models.find((m) => m.id === id)?.pricing;
}

/** Model list from a custom OpenAI-compatible endpoint's GET /models. Returns []
 *  if unsupported — the model field still accepts any typed id. No pricing/caps. */
export async function fetchCustomModels(baseUrl: string, key: string): Promise<OrModel[]> {
  if (!baseUrl) return [];
  try {
    const res = await fetch(`${baseUrl}/models`, { headers: key ? { Authorization: `Bearer ${key}` } : {} });
    if (!res.ok) return [];
    const json = await res.json();
    const list = json.data || json.models || [];
    return list
      .map((m: any) => ({ id: String(m.id || m.name || ''), name: m.id || m.name }))
      .filter((m: OrModel) => m.id)
      .sort((a: OrModel, b: OrModel) => a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}

/** Input modalities the model accepts, or undefined if unknown (custom id / not
 *  in the fetched list). Used to warn before sending images/audio to a
 *  text-only model. */
export function modelInputs(models: OrModel[], id: string): string[] | undefined {
  return models.find((m) => m.id === id)?.inputs;
}

export function usdCost(usage: Usage | undefined, pricing?: { prompt: number; completion: number }): number {
  if (!usage || !pricing) return 0;
  return (usage.prompt_tokens || 0) * pricing.prompt + (usage.completion_tokens || 0) * pricing.completion;
}
