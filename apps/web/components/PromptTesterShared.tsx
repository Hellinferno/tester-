'use client';

// Shared by the Prompt tester's Single and Dataset panels. This lives in its own
// module rather than in PromptTesterView because the shell there imports the
// dataset panel — importing back the other way would be a module cycle, which
// resolves to `undefined` at eval time and crashes with "Element type is invalid".
// Same reason RouterView → RouterDataset → RouterShared only ever points one way.

import React, { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, X } from 'lucide-react';
import { MarkdownOutput } from './MarkdownOutput';
import { ModelInput } from './ModelInput';
import { ChatMessage, Provider, chat, userMessage, usdCost } from '../lib/openrouter';
import { getStored, setStored } from '../lib/settings';
import { fmtUsd } from './RouterShared';

export type Prompts = [string, string, string];

export type CardResult = {
  status: 'idle' | 'running' | 'judging' | 'done' | 'error';
  text?: string;
  latencyMs?: number;
  totalTokens?: number;
  reasoningTokens?: number;
  cost?: number;
  accuracy?: number | null; // number = score; null = judge failed; undefined = not judged
  error?: string;
};

export const LABELS = ['A', 'B', 'C'];

export const IDLE3: CardResult[] = [{ status: 'idle' }, { status: 'idle' }, { status: 'idle' }];

export const JUDGE_SYSTEM =
  'You are a strict grader. Compare a model ANSWER to the reference EXPECTED answer and rate how well ANSWER matches the MEANING of EXPECTED (semantic correctness, not wording). Reply with ONLY an integer from 0 to 100 — 100 = fully correct / semantically identical, 0 = completely wrong. No words, no percent sign, no explanation.';

export function parseScore(text: string): number | null {
  const m = text?.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

// ── Shared config: model + the three system prompts + thinking budget ──────────

export interface PromptTesterConfig {
  model: string;
  setModel: (v: string) => void;
  prompts: Prompts;
  setPrompt: (i: number, v: string) => void;
  activePrompt: number;
  setActivePrompt: (i: number) => void;
  thinkingBudget: number;
  setThinkingBudget: (n: number) => void;
}

export function usePromptTesterConfig(): PromptTesterConfig {
  const [model, setModel] = useState('');
  const [prompts, setPrompts] = useState<Prompts>(['', '', '']);
  const [activePrompt, setActivePrompt] = useState(0);
  const [thinkingBudget, setThinkingBudget] = useState(0);

  // Persist only after restore has run — mount effects commit in declaration order,
  // so the restore below only *schedules* state while the persist effects would fire
  // immediately with the defaults and wipe what was saved.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    setModel(getStored('or.prompttester.model', ''));
    setPrompts(getStored<Prompts>('or.prompttester.prompts', ['', '', '']));
    setThinkingBudget(getStored('or.prompttester.budget', 0));
    setHydrated(true);
  }, []);
  useEffect(() => { if (hydrated) setStored('or.prompttester.model', model); }, [hydrated, model]);
  useEffect(() => { if (hydrated) setStored('or.prompttester.prompts', prompts); }, [hydrated, prompts]);
  useEffect(() => { if (hydrated) setStored('or.prompttester.budget', thinkingBudget); }, [hydrated, thinkingBudget]);

  const setPrompt = useCallback(
    (i: number, v: string) => setPrompts((p) => { const n = [...p] as Prompts; n[i] = v; return n; }),
    [],
  );

  return { model, setModel, prompts, setPrompt, activePrompt, setActivePrompt, thinkingBudget, setThinkingBudget };
}

// ── Config editor: model + budget + the A/B/C prompt tabs ─────────────────────

export const PromptSetupBar: React.FC<{ cfg: PromptTesterConfig; children?: React.ReactNode }> = ({ cfg, children }) => (
  <div className="mb-4 rounded-xl border border-studio-border bg-studio-surface p-4">
    <div className="grid gap-4 md:grid-cols-2">
      <div>
        <label className="mb-1.5 block text-xs font-medium text-studio-muted">Model (used for all 3 prompts)</label>
        <ModelInput value={cfg.model} onChange={cfg.setModel} showVisionToggle />
      </div>
      <div>
        <label className="mb-1.5 block text-xs font-medium text-studio-muted">Thinking budget (0 = model default)</label>
        <input
          type="number"
          min={0}
          step={128}
          value={cfg.thinkingBudget}
          onChange={(e) => cfg.setThinkingBudget(Math.max(0, Number(e.target.value)))}
          title="Reasoning token budget. Anthropic accepts 1024–128000; Gemini caps vary by model; ignored by models without reasoning."
          className="w-full rounded-lg border border-studio-border bg-white px-3 py-2.5 text-sm text-studio-text focus:border-studio-blue focus:outline-none"
        />
      </div>
    </div>

    {/* 3 system-prompt tabs */}
    <div className="mt-4">
      <div className="mb-2 flex items-center gap-1.5" role="tablist" aria-label="System prompts">
        {LABELS.map((lbl, i) => (
          <button
            key={i}
            role="tab"
            aria-selected={cfg.activePrompt === i}
            onClick={() => cfg.setActivePrompt(i)}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition-colors ${cfg.activePrompt === i ? 'bg-studio-bluesoft font-medium text-studio-bluetext' : 'text-studio-muted hover:bg-studio-hover'}`}
          >
            Prompt {lbl}
            {cfg.prompts[i].trim() && <Check className="h-3 w-3 text-emerald-600" />}
          </button>
        ))}
      </div>
      <textarea
        value={cfg.prompts[cfg.activePrompt]}
        onChange={(e) => cfg.setPrompt(cfg.activePrompt, e.target.value)}
        rows={5}
        aria-label={`System prompt ${LABELS[cfg.activePrompt]}`}
        placeholder={`System prompt ${LABELS[cfg.activePrompt]} (leave blank to test with no system prompt)`}
        className="w-full resize-none rounded-lg border border-studio-border bg-white px-3 py-2 text-sm text-studio-text placeholder-studio-faint focus:border-studio-blue focus:outline-none"
      />
    </div>

    {children}
  </div>
);

// ── One unit of work: answer call, then the judge call ────────────────────────

export interface PromptTaskInput {
  model: string;
  apiKey: string;
  provider: Provider;
  baseUrl?: string;
  system: string; // '' → no system message
  user: ChatMessage; // prebuilt via userMessage(text, images, audio)
  expected: string; // '' → skip judging
  temperature?: number;
  thinkingBudget?: number;
  timeoutMs?: number;
  pricing?: { prompt: number; completion: number };
  signal?: AbortSignal;
  stopped?: () => boolean;
  onPartial?: (p: Partial<CardResult>) => void;
}

/** Runs one system prompt against one query and, when an expected answer is given,
 *  grades it. Returns a single terminal CardResult rather than patching twice, so a
 *  Stop landing between the two calls can never strand a card spinning in 'judging'.
 *  A stopped task leaves `accuracy` undefined (not null) so cancellation is never
 *  miscounted as a judge failure in the aggregate. */
export async function runPromptTask(inp: PromptTaskInput): Promise<CardResult> {
  const common = { model: inp.model, apiKey: inp.apiKey, provider: inp.provider, baseUrl: inp.baseUrl, signal: inp.signal };
  const messages: ChatMessage[] = inp.system ? [{ role: 'system', content: inp.system }, inp.user] : [inp.user];

  const r = await chat({
    ...common,
    temperature: inp.temperature ?? 0.7,
    thinkingBudget: inp.thinkingBudget,
    timeoutMs: inp.timeoutMs ?? 120_000,
    messages,
  });
  const answerCost = inp.pricing ? usdCost(r.usage, inp.pricing) : undefined;
  const base: CardResult = {
    status: r.error ? 'error' : 'done',
    text: r.text,
    error: r.error,
    latencyMs: r.latencyMs,
    totalTokens: r.usage?.total_tokens,
    reasoningTokens: r.usage?.reasoning_tokens,
    cost: answerCost,
  };
  if (r.error || !inp.expected.trim() || inp.stopped?.()) return base;

  inp.onPartial?.({ ...base, status: 'judging' });
  // Judge with the same model (cheap call, no thinking budget).
  const jr = await chat({
    ...common,
    temperature: 0,
    maxTokens: 16,
    timeoutMs: 60_000,
    messages: [
      { role: 'system', content: JUDGE_SYSTEM },
      userMessage(`EXPECTED:\n${inp.expected}\n\nANSWER:\n${r.text}\n\nScore (0-100):`),
    ],
  });
  if (inp.stopped?.()) return base;
  const judgeCost = inp.pricing ? usdCost(jr.usage, inp.pricing) : undefined;
  return {
    ...base,
    status: 'done',
    accuracy: jr.error ? null : parseScore(jr.text),
    cost: answerCost != null || judgeCost != null ? (answerCost ?? 0) + (judgeCost ?? 0) : undefined,
  };
}

// ── Presentation ──────────────────────────────────────────────────────────────

export const StatusDot: React.FC<{ status: CardResult['status'] }> = ({ status }) => {
  if (status === 'idle') return <span className="h-2 w-2 rounded-full bg-[#c4c7c5]" />;
  if (status === 'running' || status === 'judging') return <Loader2 className="h-3.5 w-3.5 animate-spin text-studio-blue" />;
  if (status === 'error') return <X className="h-3.5 w-3.5 text-red-600" />;
  return <Check className="h-3.5 w-3.5 text-emerald-600" />;
};

export const PromptResultCard: React.FC<{ label: string; cell: CardResult; showAccuracy: boolean; compact?: boolean }> = ({
  label,
  cell,
  showAccuracy,
  compact,
}) => {
  const settled = cell.status === 'judging' || cell.status === 'done';
  return (
    <div className="rounded-lg border border-studio-border bg-white p-3">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-studio-muted">Prompt {label}</span>
        <StatusDot status={cell.status} />
      </div>
      <div
        className={`${compact ? 'max-h-40' : 'max-h-72'} min-h-[3rem] overflow-y-auto text-[13px] leading-6 text-studio-text`}
      >
        {cell.status === 'idle' && <span className="text-studio-faint">{compact ? '—' : 'Not run yet'}</span>}
        {cell.status === 'running' && (
          <span className="flex items-center gap-2 text-studio-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Running…
          </span>
        )}
        {cell.status === 'error' && <span className="whitespace-pre-wrap text-red-600">{cell.error}</span>}
        {settled && (cell.text ? <MarkdownOutput text={cell.text} /> : <span className="text-studio-faint">(no answer)</span>)}
      </div>
      {settled && (
        <div className="mt-2 font-mono text-[11px] text-studio-faint">
          {cell.totalTokens != null ? `${cell.totalTokens} tok · ` : ''}
          {cell.latencyMs} ms
          {cell.reasoningTokens ? ` · ${cell.reasoningTokens} think` : ''}
          {cell.cost != null ? ` · ${fmtUsd(cell.cost)}` : ''}
        </div>
      )}
      {showAccuracy && settled && (
        <div className="mt-2">
          <div className="mb-1 flex items-center justify-between text-[11px] text-studio-muted">
            <span>Accuracy</span>
            <span>{cell.status === 'judging' ? '…' : cell.accuracy == null ? '—' : `${cell.accuracy}%`}</span>
          </div>
          <div
            className="h-1.5 overflow-hidden rounded-full bg-studio-hover"
            role="progressbar"
            aria-valuenow={cell.accuracy ?? 0}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="h-full bg-emerald-500" style={{ width: `${cell.accuracy ?? 0}%` }} />
          </div>
        </div>
      )}
    </div>
  );
};
