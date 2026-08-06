'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, FolderOpen, Loader2, Play, Plus, Square, X } from 'lucide-react';
import { MarkdownOutput } from './MarkdownOutput';
import { ModelInput } from './ModelInput';
import { download } from './RouterShared';
import { OCR_INSTRUCTION, OrModel, chat, fileToDataURL, pricingFor, usdCost, userMessage } from '../lib/openrouter';
import { getStored, setStored } from '../lib/settings';
import { isMistralOcrModel, mistralOcr } from '../lib/mistralOcr';
import { isNvidiaOcrModel, nvidiaOcr } from '../lib/nvidiaOcr';
import { activeBaseUrl, activeKey, fetchProviderModels, providerNotReady } from '../lib/providers';
import { useProvider } from '../lib/providerContext';
import { runPool } from '../lib/pool';

type OcrItem = {
  id: string;
  file: File;
  relPath?: string; // set for folder-added files (webkitRelativePath)
  dataUrl: string;
  status: 'idle' | 'running' | 'done' | 'error';
  text?: string;
  error?: string;
  tokens?: number;
  pages?: number;
  latencyMs?: number;
  cost?: number;
};

let idSeq = 0;
const fmtUsd = (c: number) => '$' + c.toFixed(c >= 0.01 ? 4 : 6);
// A folder picker ignores `accept`, so filter by mime with an extension fallback.
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|bmp|tiff?|avif|heic|heif)$/i;
const displayName = (it: OcrItem) => it.relPath || it.file.name;

export const OcrView: React.FC = () => {
  const { provider, endpointsVersion } = useProvider();
  const [model, setModel] = useState('');
  const [instruction, setInstruction] = useState(OCR_INSTRUCTION);
  const [maxTokens, setMaxTokens] = useState(0);
  const [batchSize, setBatchSize] = useState(1);
  const [items, setItems] = useState<OcrItem[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [modelList, setModelList] = useState<OrModel[]>([]);
  const [copiedId, setCopiedId] = useState('');
  const [copiedAll, setCopiedAll] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const stopRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setModel(getStored('or.ocr.model', ''));
    setMaxTokens(getStored('or.ocr.maxtok', 0));
    setBatchSize(getStored('or.ocr.batch', 1));
  }, []);
  useEffect(() => setStored('or.ocr.model', model), [model]);
  useEffect(() => setStored('or.ocr.maxtok', maxTokens), [maxTokens]);
  useEffect(() => setStored('or.ocr.batch', batchSize), [batchSize]);
  useEffect(() => {
    fetchProviderModels(provider).then(setModelList);
  }, [provider, endpointsVersion]);

  const addFiles = async (files: FileList | null) => {
    if (!files) return;
    setNotice('');
    const all = Array.from(files);
    const images = all.filter((f) => f.type.startsWith('image/') || IMAGE_EXT.test(f.name));
    const skipped = all.length - images.length;
    if (!images.length) {
      if (skipped) setNotice(`No images found — ${skipped} non-image file${skipped === 1 ? '' : 's'} skipped.`);
      return;
    }
    if (images.length > 150 && !window.confirm(`This adds ${images.length} images — each one is an API call on Run all. Continue?`)) return;
    const relOf = (f: File) => (f as { webkitRelativePath?: string }).webkitRelativePath || '';
    images.sort((a, b) => (relOf(a) || a.name).localeCompare(relOf(b) || b.name));
    const added: OcrItem[] = [];
    for (const file of images) {
      added.push({ id: `ocr-${++idSeq}`, file, relPath: relOf(file) || undefined, dataUrl: await fileToDataURL(file), status: 'idle' });
    }
    setItems((prev) => [...prev, ...added]);
    if (skipped) setNotice(`${images.length} image${images.length === 1 ? '' : 's'} added · ${skipped} non-image file${skipped === 1 ? '' : 's'} skipped.`);
  };

  const patch = (id: string, p: Partial<OcrItem>) =>
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...p } : it)));

  const runAll = async () => {
    setError('');
    const notReady = providerNotReady(provider);
    if (notReady) return setError(notReady);
    const apiKey = activeKey(provider);
    const baseUrl = activeBaseUrl(provider);
    if (!model.trim()) return setError('Pick a vision model first.');
    if (!items.length) return setError('Add at least one image.');
    const useOcrApi = isMistralOcrModel(model);
    if (useOcrApi && provider !== 'custom')
      return setError('mistral-ocr models need the Custom provider with base URL https://api.mistral.ai/v1.');
    const useNvidia = isNvidiaOcrModel(model);
    if (useNvidia) {
      if (provider !== 'custom')
        return setError('NVIDIA OCR models need the Custom provider — add an endpoint with your nvapi- key and select it.');
      if (!apiKey.startsWith('nvapi-'))
        return setError("The active custom endpoint's key isn't an NVIDIA key (nvapi-…). Add an NVIDIA endpoint in the sidebar and select it.");
    }

    stopRef.current = false;
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    const pricing = pricingFor(modelList, model);

    await runPool(items, batchSize, async (item) => {
      if (stopRef.current) return;
      patch(item.id, { status: 'running', text: undefined, error: undefined, tokens: undefined, pages: undefined, cost: undefined });
      if (useNvidia) {
        const r = await nvidiaOcr({
          model,
          apiKey,
          imageDataUrl: item.dataUrl,
          timeoutMs: 90_000,
          signal: controller.signal,
        });
        patch(item.id, { status: r.error ? 'error' : 'done', text: r.text, error: r.error, latencyMs: r.latencyMs });
        return;
      }
      if (useOcrApi) {
        const r = await mistralOcr({
          model,
          apiKey,
          baseUrl: baseUrl || '',
          imageDataUrl: item.dataUrl,
          timeoutMs: 90_000,
          signal: controller.signal,
        });
        patch(item.id, { status: r.error ? 'error' : 'done', text: r.text, error: r.error, pages: r.pages, latencyMs: r.latencyMs });
        return;
      }
      const r = await chat({
        model,
        apiKey,
        provider,
        baseUrl,
        temperature: 0,
        maxTokens,
        timeoutMs: 90_000,
        signal: controller.signal,
        messages: [userMessage(instruction, item.dataUrl)],
      });
      patch(item.id, {
        status: r.error ? 'error' : 'done',
        text: r.text,
        error: r.error,
        tokens: r.usage?.total_tokens,
        latencyMs: r.latencyMs,
        cost: pricing ? usdCost(r.usage, pricing) : undefined,
      });
    });
    setRunning(false);
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(''), 1200);
    } catch {
      /* clipboard unavailable */
    }
  };

  // ── Export: every item keyed by its image name (errors included) ──────
  const finished = items.filter((it) => it.status === 'done' || it.status === 'error');

  const exportJson = () =>
    download(
      'ocr-results.json',
      JSON.stringify(
        items.map((it) => ({
          image: displayName(it),
          status: it.status,
          text: it.text ?? '',
          ...(it.error ? { error: it.error } : {}),
          tokens: it.tokens,
          pages: it.pages,
          latencyMs: it.latencyMs,
          cost: it.cost,
        })),
        null,
        2,
      ),
      'application/json',
    );

  const exportCsv = () => {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['image', 'status', 'text', 'error', 'tokens', 'pages', 'latency_ms', 'cost_usd'].map(esc).join(',')];
    for (const it of items)
      rows.push([displayName(it), it.status, it.text ?? '', it.error ?? '', it.tokens ?? '', it.pages ?? '', it.latencyMs ?? '', it.cost ?? ''].map(esc).join(','));
    download('ocr-results.csv', rows.join('\n'), 'text/csv;charset=utf-8');
  };

  const copyAll = async () => {
    const digest = finished
      .map((it) => `=== ${displayName(it)} ===\n${it.status === 'error' ? `[error] ${it.error}` : it.text || '(no text found)'}`)
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(digest);
      setCopiedAll(true);
      setTimeout(() => setCopiedAll(false), 1200);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-studio-canvas">
      <header className="flex items-center justify-between border-b border-studio-line px-6 py-[13px]">
        <div className="font-display text-[15px] font-medium">OCR — image to text</div>
        {running ? (
          <button
            onClick={() => { stopRef.current = true; abortRef.current?.abort(); }}
            className="flex items-center gap-1.5 rounded-full bg-red-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-red-700"
          >
            <Square className="h-3.5 w-3.5" /> Stop
          </button>
        ) : (
          <button
            onClick={runAll}
            className="flex items-center gap-1.5 rounded-full bg-studio-blue px-4 py-1.5 text-xs font-medium text-white hover:bg-studio-bluehover"
          >
            <Play className="h-3.5 w-3.5" /> Run all
          </button>
        )}
      </header>

      <div className="flex-1 overflow-auto px-6 py-6">
        {error && <div className="mb-3 text-sm text-red-600">{error}</div>}
        {notice && <div className="mb-3 text-sm text-studio-muted">{notice}</div>}

        <div className="mb-6 rounded-xl border border-studio-border bg-studio-surface p-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-studio-muted">Model (vision)</label>
              <ModelInput value={model} onChange={setModel} showVisionToggle />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-studio-muted">Max tokens (0 = default)</label>
              <input
                type="number"
                min={0}
                step={256}
                value={maxTokens}
                onChange={(e) => setMaxTokens(Math.max(0, Number(e.target.value)))}
                className="w-full rounded-lg border border-studio-border bg-white px-3 py-2.5 text-sm text-studio-text focus:border-studio-blue focus:outline-none"
              />
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-studio-muted" title="How many images run at once. Higher = faster, but too high can hit provider rate limits (429).">
              Batch size
              <input type="number" min={1} max={10} value={batchSize} onChange={(e) => setBatchSize(Math.max(1, Math.min(10, Number(e.target.value))))} className="w-16 rounded-md border border-studio-border bg-white px-2 py-1.5 text-right text-sm text-studio-text focus:border-studio-blue focus:outline-none" />
            </label>
            <span className="text-[11px] text-studio-faint">Run this many images at once.</span>
          </div>
          <div className="mt-3">
            <label className="mb-1.5 block text-xs font-medium text-studio-muted">Instruction</label>
            <textarea
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              rows={2}
              className="w-full resize-none rounded-lg border border-studio-border bg-white px-3 py-2 text-sm text-studio-text focus:border-studio-blue focus:outline-none"
            />
            {isMistralOcrModel(model) && (
              <p className="mt-1 text-[11px] text-studio-faint">
                mistral-ocr models use Mistral&apos;s dedicated OCR endpoint: the instruction is ignored and the result is the page&apos;s markdown. Billed per page, not per token.
              </p>
            )}
            {isNvidiaOcrModel(model) && (
              <p className="mt-1 text-[11px] text-studio-faint">
                NVIDIA OCR models run through the app&apos;s server proxy (their API blocks browser calls). The instruction is ignored; the result is plain detected text (PNG/JPEG only). Needs the Custom provider with your nvapi- key selected.
              </p>
            )}
          </div>
        </div>

        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-medium text-studio-muted">Images ({items.length})</h3>
          <div className="flex flex-wrap items-center gap-2">
            {finished.length > 0 && (
              <>
                <label className="flex items-center gap-1.5 text-xs text-studio-muted" title="Show the raw extracted text instead of rendered markdown/math">
                  <input type="checkbox" checked={showRaw} onChange={(e) => setShowRaw(e.target.checked)} className="accent-studio-blue" />
                  Raw
                </label>
                <button
                  onClick={copyAll}
                  title="Copy every result with its image name"
                  className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover"
                >
                  {copiedAll ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />} {copiedAll ? 'Copied' : 'Copy all'}
                </button>
                <button
                  onClick={exportJson}
                  title="Download all results as JSON, keyed by image name"
                  className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover"
                >
                  <Download className="h-3.5 w-3.5" /> JSON
                </button>
                <button
                  onClick={exportCsv}
                  title="Download all results as CSV, keyed by image name"
                  className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover"
                >
                  <Download className="h-3.5 w-3.5" /> CSV
                </button>
              </>
            )}
            <button
              onClick={() => folderInput.current?.click()}
              title="Add every image inside a folder (subfolders included)"
              className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover"
            >
              <FolderOpen className="h-3.5 w-3.5" /> Add folder
            </button>
            <button
              onClick={() => fileInput.current?.click()}
              className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover"
            >
              <Plus className="h-3.5 w-3.5" /> Add images
            </button>
          </div>
          <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(e) => { addFiles(e.target.files); e.currentTarget.value = ''; }} />
          <input ref={folderInput} type="file" hidden {...({ webkitdirectory: '' } as Record<string, string>)} onChange={(e) => { addFiles(e.target.files); e.currentTarget.value = ''; }} />
        </div>

        {items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-studio-border py-12 text-center text-sm text-studio-faint">
            Add images or a whole folder, pick a vision model, then Run all to extract their text.
          </div>
        ) : (
          <div className="space-y-3">
            {items.map((it) => (
              <div key={it.id} className="flex gap-3 rounded-xl border border-studio-border bg-white p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={it.dataUrl} alt={it.file.name} className="h-24 w-24 shrink-0 rounded-lg object-cover ring-1 ring-studio-border" />
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-studio-muted">{displayName(it)}</span>
                    <div className="flex items-center gap-2">
                      {it.status === 'done' && (
                        <span className="font-mono text-[10px] text-studio-faint">
                          {it.tokens != null ? `${it.tokens} tok · ` : ''}{it.pages != null ? `${it.pages} pg · ` : ''}{it.latencyMs} ms
                          {it.cost != null ? ` · ${fmtUsd(it.cost)}` : ''}
                        </span>
                      )}
                      {it.status === 'done' && it.text && (
                        <button
                          onClick={() => copyText(it.id, it.text!)}
                          title="Copy extracted text"
                          className="grid h-7 w-7 place-items-center rounded-full text-studio-muted hover:bg-studio-hover"
                        >
                          {copiedId === it.id ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                        </button>
                      )}
                      <button onClick={() => setItems(items.filter((x) => x.id !== it.id))} className="text-studio-muted hover:text-studio-text">
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  <div className={`max-h-72 overflow-y-auto rounded-lg bg-studio-surface p-2.5 text-[13px] leading-6 text-studio-text ${it.status === 'done' && !showRaw ? '' : 'whitespace-pre-wrap'}`}>
                    {it.status === 'idle' && <span className="text-studio-faint">Not run yet</span>}
                    {it.status === 'running' && (
                      <span className="flex items-center gap-2 text-studio-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading…</span>
                    )}
                    {it.status === 'error' && <span className="text-red-600">{it.error}</span>}
                    {it.status === 'done' &&
                      (it.text ? showRaw ? it.text : <MarkdownOutput text={it.text} /> : '(no text found)')}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
