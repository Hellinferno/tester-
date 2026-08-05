// Client-side settings: the user's own OpenRouter key (BYOK) lives only in the
// browser's localStorage and is sent per-request as the X-OpenRouter-Key header.
// It is never persisted server-side. SSR-safe (guards `window`).

const OPENROUTER_KEY_STORAGE = 'slm_openrouter_key';

export function getOpenRouterKey(): string {
  if (typeof window === 'undefined') return '';
  return window.localStorage.getItem(OPENROUTER_KEY_STORAGE) || '';
}

export function setOpenRouterKey(key: string): void {
  if (typeof window === 'undefined') return;
  const trimmed = key.trim();
  if (trimmed) {
    window.localStorage.setItem(OPENROUTER_KEY_STORAGE, trimmed);
  } else {
    window.localStorage.removeItem(OPENROUTER_KEY_STORAGE);
  }
}

export function hasOpenRouterKey(): boolean {
  return getOpenRouterKey().length > 0;
}

// Custom OpenAI-compatible endpoints (any hosted router: Mistral, Groq,
// Together, …). Several can be saved; exactly one is "active" and is what
// every custom-provider call uses.
const CUSTOM_ENDPOINTS_STORAGE = 'slm_custom_endpoints';
const CUSTOM_ACTIVE_STORAGE = 'slm_custom_active';
// pre-multi-endpoint storage, migrated on first read
const LEGACY_BASE_STORAGE = 'slm_custom_base';
const LEGACY_KEY_STORAGE = 'slm_custom_key';

export interface CustomEndpoint {
  id: string;
  name: string; // optional display name; falls back to the URL host
  baseUrl: string;
  key: string;
}

export const newEndpointId = () => `ep-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function getCustomEndpoints(): CustomEndpoint[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_ENDPOINTS_STORAGE);
    if (raw !== null) return JSON.parse(raw) as CustomEndpoint[];
  } catch {
    return [];
  }
  // First read on a browser that used the single-endpoint storage: migrate it.
  const legacyBase = window.localStorage.getItem(LEGACY_BASE_STORAGE) || '';
  if (!legacyBase) return [];
  const migrated: CustomEndpoint[] = [
    { id: newEndpointId(), name: '', baseUrl: legacyBase, key: window.localStorage.getItem(LEGACY_KEY_STORAGE) || '' },
  ];
  setCustomEndpoints(migrated);
  setActiveEndpointId(migrated[0].id);
  window.localStorage.removeItem(LEGACY_BASE_STORAGE);
  window.localStorage.removeItem(LEGACY_KEY_STORAGE);
  return migrated;
}

export function setCustomEndpoints(list: CustomEndpoint[]): void {
  if (typeof window === 'undefined') return;
  const cleaned = list
    .map((e) => ({ ...e, name: e.name.trim(), baseUrl: e.baseUrl.trim().replace(/\/+$/, ''), key: e.key.trim() }))
    .filter((e) => e.baseUrl || e.key || e.name);
  window.localStorage.setItem(CUSTOM_ENDPOINTS_STORAGE, JSON.stringify(cleaned));
}

export function getActiveEndpointId(): string {
  if (typeof window === 'undefined') return '';
  return window.localStorage.getItem(CUSTOM_ACTIVE_STORAGE) || '';
}

export function setActiveEndpointId(id: string): void {
  if (typeof window === 'undefined') return;
  if (id) window.localStorage.setItem(CUSTOM_ACTIVE_STORAGE, id);
  else window.localStorage.removeItem(CUSTOM_ACTIVE_STORAGE);
}

/** The endpoint every custom-provider call targets. Falls back to the first
 *  saved endpoint when the active id is stale or unset. */
export function getActiveEndpoint(): CustomEndpoint | null {
  const list = getCustomEndpoints();
  if (!list.length) return null;
  return list.find((e) => e.id === getActiveEndpointId()) || list[0];
}

/** Display name for an endpoint: explicit name, else the URL host. */
export function endpointLabel(e: CustomEndpoint): string {
  if (e.name) return e.name;
  try {
    return new URL(e.baseUrl).host;
  } catch {
    return e.baseUrl || 'custom endpoint';
  }
}

export function getCustomBaseUrl(): string {
  return getActiveEndpoint()?.baseUrl || '';
}

export function getCustomKey(): string {
  return getActiveEndpoint()?.key || '';
}

const GEMINI_KEY_STORAGE = 'slm_gemini_key';

export function getGeminiKey(): string {
  if (typeof window === 'undefined') return '';
  return window.localStorage.getItem(GEMINI_KEY_STORAGE) || '';
}

export function setGeminiKey(key: string): void {
  if (typeof window === 'undefined') return;
  const trimmed = key.trim();
  if (trimmed) window.localStorage.setItem(GEMINI_KEY_STORAGE, trimmed);
  else window.localStorage.removeItem(GEMINI_KEY_STORAGE);
}

// Generic localStorage JSON store (SSR-safe). Used to persist model choices,
// system prompt, temperature, etc. across sessions.
export function getStored<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const v = window.localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}

export function setStored<T>(key: string, value: T): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* quota / private mode — ignore */
  }
}
