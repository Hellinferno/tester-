'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, ImageIcon, Mic, Play, Plus, Square, Upload, X } from 'lucide-react';
import { ChatMessage, OrModel, fileToAudio, fileToDataURL, pricingFor, userMessage } from '../lib/openrouter';
import { getStored, setStored } from '../lib/settings';
import { activeBaseUrl, activeKey, fetchProviderModels, providerNotReady } from '../lib/providers';
import { useProvider } from '../lib/providerContext';
import { runBatches } from '../lib/pool';
import {
  DatasetImage,
  DatasetVoice,
  MAX_DATASET_ROWS,
  csvEscape,
  nextRowId,
  pairFolderMedia,
  parseDatasetFile,
} from '../lib/dataset';
import { download, fmtUsd } from './RouterShared';
import {
  CardResult,
  IDLE3,
  LABELS,
  PromptResultCard,
  PromptSetupBar,
  runPromptTask,
  usePromptTesterConfig,
} from './PromptTesterShared';

export type DatasetRow = {
  id: string;
  images: DatasetImage[];
  voice: DatasetVoice | null;
  prompt: string;
  expected: string;
};

/** Aggregate for one of the three system prompts, across every row that ran. */
interface VariantAgg {
  index: number;
  ran: number;
  errors: number;
  aborted: number;
  scored: number;
  judgeFailed: number;
  meanAccuracy: number | null;
  avgLatencyMs: number | null;
  totalCost: number;
  costedCells: number;
}

const CONFIRM_ABOVE = 150;

interface Props {
  modeSwitch: React.ReactNode;
  running: boolean;
  setRunning: (b: boolean) => void;
  rows: DatasetRow[];
  setRows: React.Dispatch<React.SetStateAction<DatasetRow[]>>;
  results: Record<string, CardResult[]>;
  setResults: React.Dispatch<React.SetStateAction<Record<string, CardResult[]>>>;
}

export const PromptTesterDataset: React.FC<Props> = ({ modeSwitch, running, setRunning, rows, setRows, results, setResults }) => {
  const { provider, endpointsVersion } = useProvider();
  const cfg = usePromptTesterConfig();
  const [batchSize, setBatchSize] = useState(3);
  const [batchDelaySec, setBatchDelaySec] = useState(0);
  const [temperature, setTemperature] = useState(0.2);
  const [timeoutSec, setTimeoutSec] = useState(90);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [modelList, setModelList] = useState<OrModel[]>([]);
  const stopRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const itemImageInput = useRef<HTMLInputElement>(null);
  const itemVoiceInput = useRef<HTMLInputElement>(null);
  const targetRow = useRef<string>('');

  // Config persists; rows deliberately do not — base64 media blows the ~5MB
  // localStorage quota, and setStored swallows the quota error, so it would be
  // silent data loss on reload rather than a visible failure.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    setBatchSize(getStored('or.prompttester.batch', 3));
    setBatchDelaySec(getStored('or.prompttester.batchdelay', 0));
    setTemperature(getStored('or.prompttester.temp', 0.2));
    setTimeoutSec(getStored('or.prompttester.timeout', 90));
    setHydrated(true);
  }, []);
  useEffect(() => { if (hydrated) setStored('or.prompttester.batch', batchSize); }, [hydrated, batchSize]);
  useEffect(() => { if (hydrated) setStored('or.prompttester.batchdelay', batchDelaySec); }, [hydrated, batchDelaySec]);
  useEffect(() => { if (hydrated) setStored('or.prompttester.temp', temperature); }, [hydrated, temperature]);
  useEffect(() => { if (hydrated) setStored('or.prompttester.timeout', timeoutSec); }, [hydrated, timeoutSec]);
  useEffect(() => {
    fetchProviderModels(provider).then(setModelList);
  }, [provider, endpointsVersion]);
  useEffect(() => () => abortRef.current?.abort(), []);

  // Stable callbacks — inline arrows here would silently defeat the row memo.
  const updateRow = useCallback(
    (id: string, p: Partial<DatasetRow>) => setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...p } : r))),
    [setRows],
  );
  const removeRow = useCallback((id: string) => setRows((prev) => prev.filter((r) => r.id !== id)), [setRows]);
  const pickImage = useCallback((id: string) => { targetRow.current = id; itemImageInput.current?.click(); }, []);
  const pickVoice = useCallback((id: string) => { targetRow.current = id; itemVoiceInput.current?.click(); }, []);

  // Rebuild only the touched row's array so untouched rows keep referential
  // identity and React.memo can skip them.
  const patchCell = useCallback(
    (rowId: string, i: number, p: Partial<CardResult>) =>
      setResults((prev) => {
        const cur = prev[rowId] ?? IDLE3;
        return { ...prev, [rowId]: cur.map((c, x) => (x === i ? { ...c, ...p } : c)) };
      }),
    [setResults],
  );

  const addBlankRow = () =>
    setRows((prev) => [...prev, { id: nextRowId(), images: [], voice: null, prompt: '', expected: '' }]);

  const onUpload = async (f: File | undefined) => {
    if (!f) return;
    setError('');
    setNote('');
    if (f.size > 5_000_000) return setError('That file is over 5 MB — trim it or split it first.');
    try {
      const parsed = parseDatasetFile(f.name, await f.text(), MAX_DATASET_ROWS - rows.length);
      // A folder import followed by a matching answer key is the exact workflow
      // this is for, so fill the existing media rows in order instead of appending.
      const mediaOnly = rows.length > 0 && rows.every((r) => !r.prompt && !r.expected && (r.images.length > 0 || r.voice));
      if (mediaOnly && parsed.rows.length === rows.length) {
        setRows((prev) => prev.map((r, i) => ({ ...r, prompt: parsed.rows[i].prompt, expected: parsed.rows[i].expected })));
        setNote(`Filled the ${rows.length} imported media rows in file order. ${parsed.note ?? ''}`.trim());
      } else {
        setRows((prev) => [
          ...prev,
          ...parsed.rows.map((p) => ({ id: nextRowId(), images: [], voice: null, prompt: p.prompt, expected: p.expected })),
        ]);
        setNote(`Imported ${parsed.rows.length} rows. ${parsed.note ?? ''}`.trim());
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const onFolder = async (files: FileList | null) => {
    if (!files || !files.length) return;
    setError('');
    setNote('');
    try {
      const pairs = await pairFolderMedia(files);
      setRows((prev) => [
        ...prev,
        ...pairs.slice(0, MAX_DATASET_ROWS - prev.length).map((p) => ({ id: nextRowId(), ...p, prompt: '', expected: '' })),
      ]);
      setNote(`Imported ${pairs.length} media rows. Upload a .csv/.json with the same number of rows to fill in prompts and answers.`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const addImagesToTarget = async (files: FileList | null) => {
    const id = targetRow.current;
    if (!files || !id) return;
    const imgs: DatasetImage[] = [];
    for (const file of Array.from(files)) imgs.push({ name: file.name, dataUrl: await fileToDataURL(file) });
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, images: [...r.images, ...imgs] } : r)));
  };

  const setVoiceForTarget = async (file: File | null) => {
    const id = targetRow.current;
    if (!id) return;
    updateRow(id, { voice: file ? { name: file.name, ...(await fileToAudio(file)) } : null });
  };

  const usable = useMemo(() => rows.filter((r) => r.prompt.trim() || r.images.length > 0 || r.voice), [rows]);
  const callCount = useMemo(() => usable.reduce((n, r) => n + 3 * (r.expected.trim() ? 2 : 1), 0), [usable]);
  const anyExpected = useMemo(() => rows.some((r) => r.expected.trim()), [rows]);

  const runAll = async () => {
    setError('');
    const notReady = providerNotReady(provider);
    if (notReady) return setError(notReady);
    if (!cfg.model.trim()) return setError('Pick a model first.');
    if (!rows.length) return setError('Add rows — upload a .csv/.json, import a folder, or add one by hand.');
    if (!usable.length) return setError('Every row is empty — add text, an image, or voice.');
    if (callCount > CONFIRM_ABOVE && !window.confirm(`This will make about ${callCount} API calls. Continue?`)) return;

    const apiKey = activeKey(provider);
    const baseUrl = activeBaseUrl(provider);
    const pricing = pricingFor(modelList, cfg.model);
    stopRef.current = false;
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setResults({});

    // One user message per row — identical across A/B/C, so build it once.
    const userMsgs = new Map<string, ChatMessage>(
      usable.map((r) => [
        r.id,
        userMessage(r.prompt, r.images.map((i) => i.dataUrl), r.voice ? { data: r.voice.data, format: r.voice.format } : undefined),
      ]),
    );

    // Grouped by row, so a batch size of 3 is exactly one row's A/B/C.
    const tasks = usable.flatMap((row) => [0, 1, 2].map((variant) => ({ row, variant })));
    const total = tasks.length;
    let done = 0;
    let batchLabel = '';

    try {
      await runBatches(
        tasks,
        batchSize,
        async ({ row, variant }) => {
          if (stopRef.current) return;
          patchCell(row.id, variant, { status: 'running' });
          const cell = await runPromptTask({
            model: cfg.model,
            apiKey,
            provider,
            baseUrl,
            system: cfg.prompts[variant].trim(),
            user: userMsgs.get(row.id)!,
            expected: row.expected,
            temperature,
            thinkingBudget: cfg.thinkingBudget,
            timeoutMs: timeoutSec > 0 ? timeoutSec * 1000 : undefined,
            pricing,
            signal: controller.signal,
            stopped: () => stopRef.current,
            onPartial: (p) => patchCell(row.id, variant, p),
          });
          patchCell(row.id, variant, cell);
          done++;
          setProgress(`${batchLabel}${done} / ${total}`);
        },
        {
          delayMs: batchDelaySec * 1000,
          stopped: () => stopRef.current,
          onBatch: (batch, batches, phase) => {
            batchLabel = batches > 1 ? `Batch ${batch} / ${batches} — ` : '';
            setProgress(phase === 'wait' ? `${batchLabel}waiting ${batchDelaySec}s…` : `${batchLabel}${done} / ${total}`);
          },
        },
      );
    } finally {
      // Promise.all inside runBatches rejects if a worker throws, so without this
      // the UI would be stuck on "Stop" with no way back.
      setRunning(false);
      setProgress('');
    }
  };

  const summary = useMemo<VariantAgg[]>(
    () =>
      [0, 1, 2].map((i) => {
        let ran = 0, errors = 0, aborted = 0, scored = 0, judgeFailed = 0;
        let accSum = 0, latSum = 0, latN = 0, cost = 0, costedCells = 0;
        for (const r of rows) {
          const c = results[r.id]?.[i];
          if (!c || c.status === 'idle' || c.status === 'running' || c.status === 'judging') continue;
          ran++;
          if (c.status === 'error') {
            errors++;
            if (c.error === 'Aborted') aborted++;
          }
          if (c.cost != null) { cost += c.cost; costedCells++; }
          if (c.status === 'done' && c.latencyMs != null) { latSum += c.latencyMs; latN++; }
          if (c.accuracy === null) judgeFailed++;
          else if (typeof c.accuracy === 'number') { scored++; accSum += c.accuracy; }
          // accuracy === undefined → row had no expected answer → excluded entirely
        }
        return {
          index: i,
          ran, errors, aborted, scored, judgeFailed,
          meanAccuracy: scored ? accSum / scored : null,
          avgLatencyMs: latN ? Math.round(latSum / latN) : null,
          totalCost: cost,
          costedCells,
        };
      }),
    [rows, results],
  );

  const hasResults = summary.some((a) => a.ran > 0);
  // Only crown a winner when it is actually ahead. Breaking an accuracy tie on a
  // few ms of latency would present noise as a result, which is the one thing a
  // summary like this must not do.
  const ranked = summary.filter((a) => a.meanAccuracy != null).sort((a, b) => b.meanAccuracy! - a.meanAccuracy!);
  const margin = ranked.length >= 2 ? ranked[0].meanAccuracy! - ranked[1].meanAccuracy! : 0;
  const bestIndex = ranked.length >= 2 && margin > 0.05 ? ranked[0].index : -1;
  const tied = ranked.length >= 2 && margin <= 0.05;
  const uneven = new Set(summary.filter((a) => a.ran).map((a) => a.ran)).size > 1;
  const judgeStruggling = summary.some((a) => a.judgeFailed > a.scored && a.judgeFailed > 0);

  const exportCsv = () => {
    const header = ['row', 'prompt', 'expected', 'images', 'voice', 'variant', 'system_prompt', 'status', 'answer', 'accuracy', 'total_tokens', 'reasoning_tokens', 'latency_ms', 'cost_usd', 'error'];
    const lines = [header.map(csvEscape).join(',')];
    rows.forEach((r, idx) => {
      [0, 1, 2].forEach((v) => {
        const c = results[r.id]?.[v] ?? { status: 'idle' as const };
        lines.push(
          [
            idx + 1, r.prompt, r.expected,
            r.images.map((i) => i.name).join('; '), r.voice?.name ?? '',
            LABELS[v], cfg.prompts[v], c.status,
            c.text ?? '', c.accuracy ?? '', c.totalTokens ?? '', c.reasoningTokens ?? '',
            c.latencyMs ?? '', c.cost ?? '', c.error ?? '',
          ]
            .map(csvEscape)
            .join(','),
        );
      });
    });
    download('prompt-tester.csv', lines.join('\n'), 'text/csv;charset=utf-8');
  };

  const exportJson = () => {
    const payload = {
      model: cfg.model,
      temperature,
      thinkingBudget: cfg.thinkingBudget,
      prompts: { A: cfg.prompts[0], B: cfg.prompts[1], C: cfg.prompts[2] },
      summary: summary.map((a) => ({ variant: LABELS[a.index], ...a })),
      rows: rows.map((r, idx) => ({
        index: idx + 1,
        prompt: r.prompt,
        expected: r.expected,
        images: r.images.map((i) => i.name), // names only — base64 would be a huge file
        voice: r.voice?.name ?? null,
        results: [0, 1, 2].map((v) => ({ variant: LABELS[v], ...(results[r.id]?.[v] ?? { status: 'idle' }) })),
      })),
    };
    download('prompt-tester.json', JSON.stringify(payload, null, 2), 'application/json');
  };

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-studio-canvas">
      <header className="flex items-center justify-between border-b border-studio-line px-6 py-[13px]">
        <div className="flex items-center gap-3">
          <div className="font-display text-[15px] font-medium">Prompt tester</div>
          {modeSwitch}
        </div>
        <div className="flex items-center gap-2">
          {!running && callCount > 0 && <span className="text-xs text-studio-faint">~{callCount} calls</span>}
          {progress && <span className="text-xs text-studio-muted" role="status" aria-live="polite">{progress}</span>}
          <button onClick={exportCsv} disabled={!rows.length} className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover disabled:opacity-40">
            <Download className="h-3.5 w-3.5" /> CSV
          </button>
          <button onClick={exportJson} disabled={!rows.length} className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover disabled:opacity-40">
            <Download className="h-3.5 w-3.5" /> JSON
          </button>
          {running ? (
            <button onClick={() => { stopRef.current = true; abortRef.current?.abort(); }} className="flex items-center gap-1.5 rounded-full bg-red-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-red-700">
              <Square className="h-3.5 w-3.5" /> Stop
            </button>
          ) : (
            <button onClick={runAll} className="flex items-center gap-1.5 rounded-full bg-studio-blue px-4 py-1.5 text-xs font-medium text-white hover:bg-studio-bluehover">
              <Play className="h-3.5 w-3.5" /> Run all
            </button>
          )}
        </div>
      </header>

      <div className="flex-1 overflow-auto px-6 py-6">
        {error && <div className="mb-3 text-sm text-red-600" role="alert">{error}</div>}
        {note && <div className="mb-3 text-xs text-amber-600" aria-live="polite">{note}</div>}
        <p className="mb-4 text-xs text-studio-faint">
          Every row runs against <strong>all three system prompts</strong>, in batches. Each row&apos;s image / voice is re-sent
          once per prompt, so media rows cost 3× what a single run does.
        </p>

        <PromptSetupBar cfg={cfg}>
          <div className="mt-4 flex flex-wrap items-center gap-6">
            <label className="flex items-center gap-2 text-xs text-studio-muted" title="Lower = less run-to-run noise when comparing prompts.">
              Temperature
              <input type="number" min={0} max={2} step={0.1} value={temperature} onChange={(e) => setTemperature(Math.min(2, Math.max(0, Number(e.target.value))))} className="w-14 rounded-md border border-studio-border bg-white px-2 py-1 text-right text-sm text-studio-text focus:border-studio-blue focus:outline-none" />
            </label>
            <label className="flex items-center gap-2 text-xs text-studio-muted" title="Per call. 0 = no limit. A whole batch waits on its slowest row.">
              Timeout (s)
              <input type="number" min={0} step={5} value={timeoutSec} onChange={(e) => setTimeoutSec(Math.max(0, Number(e.target.value)))} className="w-16 rounded-md border border-studio-border bg-white px-2 py-1 text-right text-sm text-studio-text focus:border-studio-blue focus:outline-none" />
            </label>
            <label className="flex items-center gap-2 text-xs text-studio-muted" title="How many runs go out together. 3 = one row's A/B/C per batch.">
              Batch size
              <input type="number" min={1} max={12} value={batchSize} onChange={(e) => setBatchSize(Math.max(1, Math.min(12, Number(e.target.value))))} className="w-14 rounded-md border border-studio-border bg-white px-2 py-1 text-right text-sm text-studio-text focus:border-studio-blue focus:outline-none" />
            </label>
            <label className="flex items-center gap-2 text-xs text-studio-muted" title="Pause between batches. 0 = no pause. Raise it if you hit rate limits (429).">
              Batch delay (s)
              <input type="number" min={0} step={1} value={batchDelaySec} onChange={(e) => setBatchDelaySec(Math.max(0, Number(e.target.value)))} className="w-14 rounded-md border border-studio-border bg-white px-2 py-1 text-right text-sm text-studio-text focus:border-studio-blue focus:outline-none" />
            </label>
          </div>
        </PromptSetupBar>

        {/* summary */}
        {hasResults && (
          <div className="mb-6 rounded-xl border border-studio-border bg-studio-surface p-4">
            <div className="mb-3 text-xs font-medium text-studio-muted">Across the dataset</div>
            <div className="grid gap-3 md:grid-cols-3">
              {summary.map((a) => (
                <div key={a.index} className="rounded-lg border border-studio-border bg-white p-3">
                  <div className="mb-1 flex items-center gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-studio-muted">Prompt {LABELS[a.index]}</span>
                    {a.index === bestIndex && (
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">best</span>
                    )}
                  </div>
                  <div className="text-lg font-medium text-studio-text">
                    {a.meanAccuracy == null ? '—' : `${a.meanAccuracy.toFixed(1)}%`}
                  </div>
                  <div className="text-[11px] text-studio-muted">
                    {a.meanAccuracy == null ? 'not graded' : `mean accuracy · n = ${a.scored} of ${rows.length}`}
                  </div>
                  {(a.judgeFailed > 0 || a.errors > 0) && (
                    <div className="mt-1 text-[11px] text-amber-600">
                      {a.judgeFailed > 0 && `${a.judgeFailed} judge failed`}
                      {a.judgeFailed > 0 && a.errors > 0 && ' · '}
                      {a.errors > 0 && `${a.errors - a.aborted > 0 ? `${a.errors - a.aborted} failed` : ''}${a.errors - a.aborted > 0 && a.aborted > 0 ? ' · ' : ''}${a.aborted > 0 ? `${a.aborted} stopped` : ''}`}
                    </div>
                  )}
                  <div className="mt-1 font-mono text-[11px] text-studio-faint">
                    {a.avgLatencyMs != null ? `${a.avgLatencyMs} ms avg` : '—'}
                    {' · '}
                    {a.costedCells > 0 ? fmtUsd(a.totalCost) : '—'}
                  </div>
                </div>
              ))}
            </div>
            {tied && (
              <div className="mt-3 text-[11px] text-studio-muted">
                No clear winner — the top prompts scored within 0.05% of each other on this dataset.
              </div>
            )}
            {uneven && (
              <div className="mt-3 text-[11px] text-amber-600">
                The prompts ran on different numbers of rows ({summary.map((a) => a.ran).join(' / ')}) — this comparison is partial.
              </div>
            )}
            {judgeStruggling && (
              <div className="mt-2 text-[11px] text-amber-600">
                The grader returned no score on most rows. It is capped at 16 tokens, which a reasoning model can spend before
                answering — try a non-reasoning model.
              </div>
            )}
            <div className="mt-2 text-[11px] text-studio-faint">
              Graded by the same model that produced the answers, so the ranking is meaningful but the absolute % is not calibrated.
            </div>
          </div>
        )}

        {/* dataset toolbar */}
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-xs font-medium text-studio-muted">Dataset — rows ({rows.length})</h3>
          <div className="flex gap-2">
            <button onClick={addBlankRow} className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover">
              <Plus className="h-3.5 w-3.5" /> Add row
            </button>
            <button onClick={() => uploadInput.current?.click()} title="A .csv with prompt / expected columns, or a .json / .jsonl array." className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover">
              <Upload className="h-3.5 w-3.5" /> Upload .csv/.json
            </button>
            <button onClick={() => folderInput.current?.click()} title="Pick a folder (with images + voice subfolders). Pairs image 1 with voice 1, etc." className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover">
              <Upload className="h-3.5 w-3.5" /> Folder (img+voice)
            </button>
          </div>
        </div>

        {!rows.length ? (
          <div className="rounded-xl border border-dashed border-studio-border py-16 text-center text-sm text-studio-faint">
            Upload a .csv / .json of prompts (and expected answers), import a folder of images + voice, or add a row by hand.
            <br />
            Every row runs against all three system prompts.
          </div>
        ) : (
          <div className="space-y-3" aria-busy={running}>
            {rows.map((row, idx) => (
              <RowCard
                key={row.id}
                row={row}
                index={idx}
                cells={results[row.id]}
                showAccuracy={anyExpected}
                onChange={updateRow}
                onRemove={removeRow}
                onPickImage={pickImage}
                onPickVoice={pickVoice}
              />
            ))}
          </div>
        )}
      </div>

      <input ref={uploadInput} type="file" accept=".csv,.json,.jsonl,text/csv,application/json" hidden onChange={(e) => { onUpload(e.target.files?.[0]); e.currentTarget.value = ''; }} />
      <input ref={itemImageInput} type="file" accept="image/*" multiple hidden onChange={(e) => { addImagesToTarget(e.target.files); e.currentTarget.value = ''; }} />
      <input ref={itemVoiceInput} type="file" accept="audio/*" hidden onChange={(e) => { setVoiceForTarget(e.target.files?.[0] || null); e.currentTarget.value = ''; }} />
      <input ref={folderInput} type="file" multiple hidden {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} onChange={(e) => { onFolder(e.target.files); e.currentTarget.value = ''; }} />
    </section>
  );
};

/** Memoised: setResults returns a new object on every one of rows×3 patches, so
 *  without this a 200-row dataset re-renders every row on every patch and locks up. */
const RowCard = React.memo<{
  row: DatasetRow;
  index: number;
  cells?: CardResult[];
  showAccuracy: boolean;
  onChange: (id: string, p: Partial<DatasetRow>) => void;
  onRemove: (id: string) => void;
  onPickImage: (id: string) => void;
  onPickVoice: (id: string) => void;
}>(({ row, index, cells, showAccuracy, onChange, onRemove, onPickImage, onPickVoice }) => (
  <div className="rounded-xl border border-studio-border bg-white p-3">
    <div className="mb-2 flex items-center justify-between">
      <span className="text-xs font-medium text-studio-muted">Row {index + 1}</span>
      <button onClick={() => onRemove(row.id)} aria-label={`Remove row ${index + 1}`} className="text-studio-muted hover:text-studio-text">
        <X className="h-4 w-4" />
      </button>
    </div>

    <div className="mb-2 flex flex-wrap items-center gap-2">
      {row.images.map((im, i) => (
        <div key={i} className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={im.dataUrl} alt={im.name} loading="lazy" className="h-10 w-10 rounded-lg object-cover" />
          <button
            onClick={() => onChange(row.id, { images: row.images.filter((_, x) => x !== i) })}
            aria-label={`Remove ${im.name}`}
            className="absolute -right-1.5 -top-1.5 grid h-4 w-4 place-items-center rounded-full bg-white text-studio-muted shadow ring-1 ring-studio-border hover:text-studio-text"
          >
            <X className="h-2.5 w-2.5" />
          </button>
        </div>
      ))}
      <button onClick={() => onPickImage(row.id)} aria-label={`Add image to row ${index + 1}`} title="Add image(s)" className="grid h-10 w-10 place-items-center rounded-lg border border-dashed border-studio-border text-studio-muted hover:bg-studio-hover">
        <ImageIcon className="h-4 w-4" />
      </button>
      {row.voice ? (
        <span className="flex items-center gap-1.5 rounded-full border border-studio-border bg-studio-surface px-3 py-1 text-xs">
          <Mic className="h-3.5 w-3.5" /> {row.voice.name}
          <button onClick={() => onChange(row.id, { voice: null })} aria-label="Remove voice" className="text-studio-muted hover:text-studio-text">
            <X className="h-3 w-3" />
          </button>
        </span>
      ) : (
        <button onClick={() => onPickVoice(row.id)} className="flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover">
          <Mic className="h-3.5 w-3.5" /> Add voice
        </button>
      )}
    </div>

    <div className="grid gap-2 md:grid-cols-2">
      <textarea
        value={row.prompt}
        onChange={(e) => onChange(row.id, { prompt: e.target.value })}
        rows={2}
        aria-label={`Row ${index + 1} prompt`}
        placeholder="Prompt / question for this row"
        className="w-full resize-none rounded-lg border border-studio-border bg-white px-3 py-2 text-sm text-studio-text placeholder-studio-faint focus:border-studio-blue focus:outline-none"
      />
      <textarea
        value={row.expected}
        onChange={(e) => onChange(row.id, { expected: e.target.value })}
        rows={2}
        aria-label={`Row ${index + 1} expected answer`}
        placeholder="Expected answer (optional — drives accuracy %)"
        className="w-full resize-none rounded-lg border border-studio-border bg-white px-3 py-2 text-sm text-studio-text placeholder-studio-faint focus:border-studio-blue focus:outline-none"
      />
    </div>

    <div className="mt-2 grid gap-2 md:grid-cols-3">
      {(cells ?? IDLE3).map((c, i) => (
        <PromptResultCard key={i} label={LABELS[i]} cell={c} showAccuracy={showAccuracy} compact />
      ))}
    </div>
  </div>
));
RowCard.displayName = 'RowCard';
