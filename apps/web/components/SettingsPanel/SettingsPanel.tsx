'use client';

import React, { useEffect, useState } from 'react';
import { Check, Eye, EyeOff, KeyRound, Plus, X } from 'lucide-react';
import {
  CustomEndpoint,
  endpointLabel,
  getActiveEndpoint,
  getActiveEndpointId,
  getCustomEndpoints,
  getGeminiKey,
  getOpenRouterKey,
  newEndpointId,
  setActiveEndpointId,
  setCustomEndpoints,
  setGeminiKey,
  setOpenRouterKey,
} from '../../lib/settings';
import { useProvider } from '../../lib/providerContext';

// Sidebar "Keys & provider" button + modal. All keys/URLs live only in the
// browser's localStorage. The provider toggle chooses which one every call
// uses; several custom endpoints can be saved, with one marked active.
export const SettingsPanel: React.FC = () => {
  const { provider, setProvider, bumpEndpoints } = useProvider();
  const [open, setOpen] = useState(false);
  const [orKey, setOrKey] = useState('');
  const [gemKey, setGemKey] = useState('');
  const [endpoints, setEndpoints] = useState<CustomEndpoint[]>([]);
  const [activeId, setActiveId] = useState('');
  const [reveal, setReveal] = useState(false);
  const [saved, setSaved] = useState(false);
  const [ready, setReady] = useState(false);
  const [customLabel, setCustomLabel] = useState('Custom endpoint');

  const refreshBadge = () => {
    const ep = getActiveEndpoint();
    const ok =
      provider === 'gemini'
        ? getGeminiKey().length > 0
        : provider === 'custom'
          ? !!ep && ep.baseUrl.length > 0 && ep.key.length > 0
          : getOpenRouterKey().length > 0;
    setReady(ok);
    setCustomLabel(ep ? endpointLabel(ep) : 'Custom endpoint');
  };

  useEffect(() => {
    refreshBadge();
    if (open) {
      setOrKey(getOpenRouterKey());
      setGemKey(getGeminiKey());
      const list = getCustomEndpoints();
      // Start with one blank row so there's always something to fill in.
      setEndpoints(list.length ? list : [{ id: newEndpointId(), name: '', baseUrl: '', key: '' }]);
      setActiveId(getActiveEndpointId() || list[0]?.id || '');
      setSaved(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, provider]);

  const patchEndpoint = (id: string, p: Partial<CustomEndpoint>) =>
    setEndpoints((prev) => prev.map((e) => (e.id === id ? { ...e, ...p } : e)));

  const removeEndpoint = (id: string) =>
    setEndpoints((prev) => {
      const next = prev.filter((e) => e.id !== id);
      if (activeId === id) setActiveId(next[0]?.id || '');
      return next;
    });

  const addEndpoint = () => {
    const ep = { id: newEndpointId(), name: '', baseUrl: '', key: '' };
    setEndpoints((prev) => [...prev, ep]);
    if (!activeId) setActiveId(ep.id);
  };

  const handleSave = () => {
    setOpenRouterKey(orKey);
    setGeminiKey(gemKey);
    setCustomEndpoints(endpoints);
    // Blank rows are dropped on save — re-read so the UI matches storage and
    // the active id never points at a dropped row.
    const persisted = getCustomEndpoints();
    const active = persisted.find((e) => e.id === activeId) || persisted[0];
    setActiveEndpointId(active?.id || '');
    setEndpoints(persisted.length ? persisted : [{ id: newEndpointId(), name: '', baseUrl: '', key: '' }]);
    setActiveId(active?.id || '');
    refreshBadge();
    bumpEndpoints();
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  const label = provider === 'gemini' ? 'Gemini key' : provider === 'custom' ? customLabel : 'OpenRouter key';

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-3 rounded-full px-4 py-2.5 text-sm text-studio-text transition-colors hover:bg-studio-hover"
      >
        <KeyRound className="h-[18px] w-[18px] text-studio-muted" />
        <span className="flex-1 truncate text-left">{label}</span>
        <span className={`h-2 w-2 rounded-full ${ready ? 'bg-emerald-500' : 'bg-amber-500'}`} />
      </button>

      {open && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30 p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-studio-border bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-studio-line pb-3">
              <div className="flex items-center gap-2">
                <KeyRound className="h-5 w-5 text-studio-blue" />
                <h3 className="font-display text-[15px] font-medium text-studio-text">Provider & keys</h3>
              </div>
              <button onClick={() => setOpen(false)} className="text-studio-muted hover:text-studio-text">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4">
              <label className="mb-1.5 block text-xs font-medium text-studio-muted">Provider</label>
              <div className="flex gap-1 rounded-lg border border-studio-border p-1">
                {(['openrouter', 'gemini', 'custom'] as const).map((p) => (
                  <button
                    key={p}
                    onClick={() => setProvider(p)}
                    className={`flex-1 rounded-md px-2 py-1.5 text-xs capitalize transition-colors ${
                      provider === p ? 'bg-studio-bluesoft font-medium text-studio-bluetext' : 'text-studio-muted hover:bg-studio-hover'
                    }`}
                  >
                    {p === 'gemini' ? 'Gemini' : p === 'custom' ? 'Custom' : 'OpenRouter'}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-studio-faint">All calls use the selected provider.</p>
            </div>

            <KeyField label="OpenRouter API key" value={orKey} onChange={setOrKey} reveal={reveal} placeholder="sk-or-v1-..." active={provider === 'openrouter'} />
            <KeyField label="Gemini API key" value={gemKey} onChange={setGemKey} reveal={reveal} placeholder="AIza..." active={provider === 'gemini'} />

            {/* custom endpoints */}
            <div className="mt-4">
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-studio-muted">
                Custom endpoints (OpenAI-compatible)
                {provider === 'custom' && <span className="rounded-full bg-studio-bluesoft px-1.5 text-[10px] text-studio-bluetext">active</span>}
              </label>
              <div className="space-y-2">
                {endpoints.map((ep) => (
                  <div
                    key={ep.id}
                    className={`rounded-lg border p-2.5 ${activeId === ep.id ? 'border-studio-blue bg-studio-bluesoft/30' : 'border-studio-border'}`}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="active-endpoint"
                        checked={activeId === ep.id}
                        onChange={() => setActiveId(ep.id)}
                        title="Use this endpoint for all custom calls"
                        className="h-3.5 w-3.5 shrink-0 accent-studio-blue"
                      />
                      <input
                        type="text"
                        value={ep.name}
                        onChange={(e) => patchEndpoint(ep.id, { name: e.target.value })}
                        placeholder="Name — e.g. Mistral"
                        className="min-w-0 flex-1 rounded-md border border-studio-border bg-white px-2.5 py-1.5 text-sm text-studio-text placeholder-studio-faint focus:border-studio-blue focus:outline-none"
                      />
                      <button onClick={() => removeEndpoint(ep.id)} title="Remove endpoint" className="text-studio-muted hover:text-studio-text">
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <input
                      type="text"
                      value={ep.baseUrl}
                      onChange={(e) => patchEndpoint(ep.id, { baseUrl: e.target.value })}
                      placeholder="Base URL — e.g. https://api.mistral.ai/v1"
                      className="mt-2 w-full rounded-md border border-studio-border bg-white px-2.5 py-1.5 text-sm text-studio-text placeholder-studio-faint focus:border-studio-blue focus:outline-none"
                    />
                    <input
                      type={reveal ? 'text' : 'password'}
                      value={ep.key}
                      onChange={(e) => patchEndpoint(ep.id, { key: e.target.value })}
                      placeholder="API key for that endpoint"
                      className="mt-2 w-full rounded-md border border-studio-border bg-white px-2.5 py-1.5 text-sm text-studio-text placeholder-studio-faint focus:border-studio-blue focus:outline-none"
                    />
                  </div>
                ))}
              </div>
              <button
                onClick={addEndpoint}
                className="mt-2 flex items-center gap-1.5 rounded-full border border-studio-border px-3 py-1.5 text-xs text-studio-text hover:bg-studio-hover"
              >
                <Plus className="h-3.5 w-3.5" /> Add endpoint
              </button>
              <p className="mt-1.5 text-xs text-studio-faint">
                Any router with an OpenAI-style /chat/completions (Mistral, Groq, Together…). The selected one is used for all custom calls.
              </p>
            </div>

            <div className="mt-4 flex items-center justify-between">
              <button onClick={() => setReveal((r) => !r)} className="flex items-center gap-1.5 text-xs text-studio-muted hover:text-studio-text">
                {reveal ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {reveal ? 'Hide' : 'Show'} keys
              </button>
              <button onClick={handleSave} className="flex items-center gap-1.5 rounded-lg bg-studio-blue px-4 py-2 text-xs font-medium text-white hover:bg-studio-bluehover">
                {saved ? <Check className="h-3.5 w-3.5" /> : <KeyRound className="h-3.5 w-3.5" />}
                {saved ? 'Saved' : 'Save'}
              </button>
            </div>
            <p className="mt-3 text-xs text-studio-faint">Stored only in this browser, sent per request. Never saved on a server.</p>
          </div>
        </div>
      )}
    </>
  );
};

const KeyField: React.FC<{
  label: string;
  value: string;
  onChange: (v: string) => void;
  reveal: boolean;
  placeholder: string;
  active: boolean;
}> = ({ label, value, onChange, reveal, placeholder, active }) => (
  <div className="mt-4">
    <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-studio-muted">
      {label}
      {active && <span className="rounded-full bg-studio-bluesoft px-1.5 text-[10px] text-studio-bluetext">active</span>}
    </label>
    <input
      type={reveal ? 'text' : 'password'}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full rounded-lg border border-studio-border bg-white p-2.5 text-sm text-studio-text placeholder-studio-faint focus:border-studio-blue focus:outline-none focus:ring-1 focus:ring-studio-blue"
    />
  </div>
);
