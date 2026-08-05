'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ImageIcon, Mic, Play, Square, Upload, X } from 'lucide-react';
import { DatasetRow, PromptTesterDataset } from './PromptTesterDataset';
import { OrModel, fileToAudio, fileToDataURL, pricingFor, userMessage } from '../lib/openrouter';
import { getStored, setStored } from '../lib/settings';
import { activeBaseUrl, activeKey, fetchProviderModels, providerNotReady } from '../lib/providers';
import { useProvider } from '../lib/providerContext';
import { runPool } from '../lib/pool';
import {
  CardResult,
  IDLE3,
  LABELS,
  PromptResultCard,
  PromptSetupBar,
  runPromptTask,
  usePromptTesterConfig,
} from './PromptTesterShared';

export const PromptTesterView: React.FC = () => {
  const [mode, setMode] = useState<'single' | 'dataset'>('single');
  const [running, setRunning] = useState(false);
  // Rows live in the shell so flipping modes doesn't destroy an imported dataset.
  const [rows, setRows] = useState<DatasetRow[]>([]);
  const [results, setResults] = useState<Record<string, CardResult[]>>({});

  useEffect(() => setMode(getStored('or.prompttester.mode', 'single')), []);
  const switchMode = (m: 'single' | 'dataset') => {
    setMode(m);
    setStored('or.prompttester.mode', m);
  };

  const modeSwitch = (
    <div className="flex gap-1 rounded-lg border border-studio-border p-0.5">
      {(['single', 'dataset'] as const).map((m) => (
        <button
          key={m}
          onClick={() => switchMode(m)}
          disabled={running}
          title={running ? 'Stop the run first' : undefined}
          className={`rounded-md px-3 py-1 text-xs transition-colors disabled:opacity-40 ${mode === m ? 'bg-studio-bluesoft font-medium text-studio-bluetext' : 'text-studio-muted hover:bg-studio-hover'}`}
        >
          {m === 'single' ? 'Single' : 'Dataset'}
        </button>
      ))}
    </div>
  );

  return mode === 'single' ? (
    <SinglePanel modeSwitch={modeSwitch} running={running} setRunning={setRunning} />
  ) : (
    <PromptTesterDataset
      modeSwitch={modeSwitch}
      running={running}
      setRunning={setRunning}
      rows={rows}
      setRows={setRows}
      results={results}
      setResults={setResults}
    />
  );
};

const SinglePanel: React.FC<{ modeSwitch: React.ReactNode; running: boolean; setRunning: (b: boolean) => void }> = ({
  modeSwitch,
  running,
  setRunning,
}) => {
  const { provider, endpointsVersion } = useProvider();
  const cfg = usePromptTesterConfig();
  const [query, setQuery] = useState('');
  const [images, setImages] = useState<File[]>([]);
  const [audio, setAudio] = useState<File | null>(null);
  const [expected, setExpected] = useState('');
  const [results, setResults] = useState<CardResult[]>(IDLE3);
  const [error, setError] = useState('');
  const [modelList, setModelList] = useState<OrModel[]>([]);
  const stopRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const audioInput = useRef<HTMLInputElement>(null);
  const expectedFileInput = useRef<HTMLInputElement>(null);

  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    setExpected(getStored('or.prompttester.expected', ''));
    setHydrated(true);
  }, []);
  useEffect(() => { if (hydrated) setStored('or.prompttester.expected', expected); }, [hydrated, expected]);
  useEffect(() => {
    fetchProviderModels(provider).then(setModelList);
  }, [provider, endpointsVersion]);
  // Leaving the panel mid-run would otherwise keep billing invisibly.
  useEffect(() => () => abortRef.current?.abort(), []);

  const patch = (i: number, p: Partial<CardResult>) =>
    setResults((prev) => prev.map((c, idx) => (idx === i ? { ...c, ...p } : c)));

  const runAll = async () => {
    setError('');
    const notReady = providerNotReady(provider);
    if (notReady) return setError(notReady);
    const apiKey = activeKey(provider);
    const baseUrl = activeBaseUrl(provider);
    if (!cfg.model.trim()) return setError('Pick a model first.');
    const hasQuery = !!query.trim() || images.length > 0 || !!audio;
    if (!hasQuery) return setError('Enter a query — text, image, or voice.');

    stopRef.current = false;
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setResults([{ status: 'running' }, { status: 'running' }, { status: 'running' }]);

    try {
      // Build the shared multimodal user message once (identical across all 3 runs).
      const imageDataUrls = await Promise.all(images.map(fileToDataURL));
      const audioPart = audio ? await fileToAudio(audio) : undefined;
      const userMsg = userMessage(query, imageDataUrls, audioPart);
      const pricing = pricingFor(modelList, cfg.model);

      await runPool([0, 1, 2], 3, async (i) => {
        if (stopRef.current) return;
        const cell = await runPromptTask({
          model: cfg.model,
          apiKey,
          provider,
          baseUrl,
          system: cfg.prompts[i].trim(),
          user: userMsg,
          expected,
          thinkingBudget: cfg.thinkingBudget,
          pricing,
          signal: controller.signal,
          stopped: () => stopRef.current,
          onPartial: (p) => patch(i, p),
        });
        patch(i, cell);
      });
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-studio-canvas">
      <header className="flex items-center justify-between border-b border-studio-line px-6 py-[13px]">
        <div className="flex items-center gap-3">
          <div className="font-display text-[15px] font-medium">Prompt tester</div>
          {modeSwitch}
        </div>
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
            <Play className="h-3.5 w-3.5" /> Run
          </button>
        )}
      </header>

      <div className="flex-1 overflow-auto px-6 py-6">
        {error && <div className="mb-3 text-sm text-red-600" role="alert">{error}</div>}
        <p className="mb-4 text-xs text-studio-faint">
          One model, one query, <strong>three system prompts</strong> — see how each shapes the answer, with latency, tokens,
          cost, and accuracy vs your answer key. Switch to <strong>Dataset</strong> to run many queries at once.
        </p>

        <PromptSetupBar cfg={cfg}>
          {/* expected answer */}
          <div className="mt-4">
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-xs font-medium text-studio-muted">Expected answer (optional — drives accuracy %)</label>
              <button
                onClick={() => expectedFileInput.current?.click()}
                className="flex items-center gap-1 rounded-full border border-studio-border px-2.5 py-1 text-[11px] text-studio-text hover:bg-studio-hover"
              >
                <Upload className="h-3 w-3" /> Upload .txt/.md
              </button>
            </div>
            <textarea
              value={expected}
              onChange={(e) => setExpected(e.target.value)}
              rows={2}
              placeholder="Paste the correct answer, or upload a file. Leave blank to skip accuracy scoring."
              className="w-full resize-none rounded-lg border border-studio-border bg-white px-3 py-2 text-sm text-studio-text placeholder-studio-faint focus:border-studio-blue focus:outline-none"
            />
          </div>
        </PromptSetupBar>

        {/* query composer */}
        <div className="mb-6 rounded-xl border border-studio-border bg-white p-4">
          <label className="mb-1.5 block text-xs font-medium text-studio-muted">Query (same for all 3)</label>
          <textarea
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); if (!running) runAll(); } }}
            rows={2}
            placeholder="Type the question, or leave blank and attach an image / voice…"
            className="w-full resize-none rounded-lg border border-studio-border bg-white px-3 py-2 text-sm text-studio-text placeholder-studio-faint focus:border-studio-blue focus:outline-none"
          />
          {(images.length > 0 || audio) && (
            <div className="mt-2 flex flex-wrap gap-2">
              {images.map((img, i) => (
                <span key={i} className="flex items-center gap-1.5 rounded-full border border-studio-border bg-studio-surface px-2.5 py-1 text-xs">
                  <ImageIcon className="h-3.5 w-3.5" />
                  <span className="max-w-[140px] truncate">{img.name}</span>
                  <button onClick={() => setImages(images.filter((_, x) => x !== i))} aria-label={`Remove ${img.name}`} className="text-studio-muted hover:text-studio-text">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
              {audio && (
                <span className="flex items-center gap-1.5 rounded-full border border-studio-border bg-studio-surface px-2.5 py-1 text-xs">
                  <Mic className="h-3.5 w-3.5" />
                  <span className="max-w-[140px] truncate">{audio.name}</span>
                  <button onClick={() => setAudio(null)} aria-label="Remove audio" className="text-studio-muted hover:text-studio-text">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              )}
            </div>
          )}
          <div className="mt-2 flex items-center gap-2">
            <button onClick={() => imageInput.current?.click()} className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover">
              <ImageIcon className="h-3.5 w-3.5" /> Images
            </button>
            <button onClick={() => audioInput.current?.click()} className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover">
              <Mic className="h-3.5 w-3.5" /> Voice
            </button>
            <span className="text-[11px] text-studio-faint">Ctrl/Cmd+Enter to run</span>
          </div>
        </div>

        {/* results */}
        <div className="grid gap-3 md:grid-cols-3" aria-busy={running}>
          {results.map((c, i) => (
            <PromptResultCard key={i} label={LABELS[i]} cell={c} showAccuracy={!!expected.trim()} />
          ))}
        </div>
      </div>

      <input ref={imageInput} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files) setImages((prev) => [...prev, ...Array.from(e.target.files!)]); e.currentTarget.value = ''; }} />
      <input ref={audioInput} type="file" accept="audio/*" hidden onChange={(e) => { setAudio(e.target.files?.[0] || null); e.currentTarget.value = ''; }} />
      <input ref={expectedFileInput} type="file" accept=".txt,.md,text/plain,text/markdown" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) setExpected(await f.text()); e.currentTarget.value = ''; }} />
    </section>
  );
};
