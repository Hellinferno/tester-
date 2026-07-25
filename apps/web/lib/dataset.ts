// Dataset import: CSV / JSON / JSONL parsing, plus the image+voice folder pairing.
// No React here — this is pure parsing so it can be reasoned about (and fixed) on
// its own. The CSV half has to round-trip our OWN exports, which quote every field
// and happily put newlines inside them, so a split('\n') parser is not an option.

import { fileToAudio, fileToDataURL } from './openrouter';

export interface DatasetImage {
  name: string;
  dataUrl: string;
}
export interface DatasetVoice {
  name: string;
  data: string;
  format: string;
}
export interface MediaPair {
  images: DatasetImage[];
  voice: DatasetVoice | null;
}
export interface DatasetRowInit {
  prompt: string;
  expected: string;
}
export interface ParsedDataset {
  rows: DatasetRowInit[];
  /** Non-fatal feedback worth showing the user (header guesses, skipped rows, truncation). */
  note?: string;
}

/** 500 rows × 3 prompts × 2 calls (answer + judge) = 3000 requests. That is already
 *  a lot of money; past this we refuse rather than let a stray file drain a key. */
export const MAX_DATASET_ROWS = 500;

/** Quote every field and double interior quotes — matches the `esc` used by the
 *  existing CSV exports, kept next to the parser so round-tripping stays honest. */
export const csvEscape = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;

const DELIMS = [',', ';', '\t'] as const;

/** Most frequent delimiter on the first logical line, counted outside quotes, so a
 *  semicolon export (European Excel) or pasted TSV doesn't collapse into one column. */
function sniffDelimiter(src: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"') {
      if (quoted && src[i + 1] === '"') i++;
      else quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (c === '\n' || c === '\r') break;
    if (c in counts) counts[c]++;
  }
  let best = ',';
  for (const d of DELIMS) if (counts[d] > counts[best]) best = d;
  return best;
}

/** RFC4180-ish CSV → rows of raw cells. Handles quoted fields containing the
 *  delimiter, newlines and "" escapes; CRLF / LF / bare CR; a UTF-8 BOM; and a
 *  trailing newline. Never throws — an unterminated quote just runs to EOF, so a
 *  truncated file still yields whatever it had. */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const d = delimiter || sniffDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else if (c === '\r') {
        if (src[i + 1] === '\n') i++;
        field += '\n';
      } else field += c;
      continue;
    }
    // A quote only opens a field at its start, so `a"b` stays literal.
    if (c === '"' && field.trim() === '') {
      quoted = true;
      field = '';
      continue;
    }
    if (c === d) {
      row.push(field);
      field = '';
      continue;
    }
    if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      continue;
    }
    field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  // Drops blank lines and the phantom row left by a trailing newline.
  return rows.filter((r) => r.some((c) => c !== ''));
}

const PROMPT_KEYS = ['prompt', 'query', 'input', 'question', 'text', 'user'];
const EXPECTED_KEYS = [
  'expected',
  'expected_answer',
  'expected_output',
  'answer',
  'reference',
  'ground_truth',
  'gold',
  'target',
  'label',
];

const norm = (s: string) =>
  s
    .replace(/^﻿/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

/** First column matching the earliest key in `keys` — keys outer, columns inner, so
 *  a `prompt` column beats a `text` column no matter which comes first in the file. */
function findCol(header: string[], keys: string[]): number {
  const h = header.map(norm);
  for (const k of keys) {
    const i = h.indexOf(k);
    if (i >= 0) return i;
  }
  return -1;
}

/** Deliberately narrow: a false positive silently eats a data row. "Capital of
 *  France" is 3 words so it stays data; "gold answer" reads as a header. */
const looksLikeHeader = (cells: string[]) =>
  cells.length > 0 &&
  cells.every((c) => {
    const t = c.trim();
    return (
      t.length > 0 && t.length <= 30 && !t.includes('\n') && /^[A-Za-z][A-Za-z0-9 _.-]*$/.test(t) && t.split(/\s+/).length <= 2
    );
  });

/** Shared by CSV and JSON-array-of-arrays, so both get header detection. */
function rowsFromTable(cells: string[][], max: number): ParsedDataset {
  if (!cells.length) throw new Error('No rows found in that file.');
  const header = cells[0] ?? [];
  let pi = findCol(header, PROMPT_KEYS);
  let ei = findCol(header, EXPECTED_KEYS);
  let body = cells.slice(1);
  const notes: string[] = [];

  if (pi < 0) {
    const cols = header.length > 1 ? ' and column 2 as the expected answer' : '';
    ei = header.length > 1 ? 1 : -1;
    pi = 0;
    if (cells.length >= 3 && looksLikeHeader(header)) {
      notes.push(`Unrecognised header (${header.join(', ')}) — used column 1 as the prompt${cols}. Rename a column to "prompt" / "expected" to be explicit.`);
    } else {
      body = cells; // row 1 is data, not a header
      notes.push(`No header row found — used column 1 as the prompt${cols}.`);
    }
  }

  const rows: DatasetRowInit[] = [];
  let skipped = 0;
  for (const r of body) {
    const prompt = String(r[pi] ?? '').trim();
    const expected = ei >= 0 ? String(r[ei] ?? '').trim() : '';
    if (!prompt && !expected) {
      skipped++;
      continue;
    }
    rows.push({ prompt, expected });
  }
  if (!rows.length) throw new Error('No rows with a prompt were found in that file.');
  if (skipped) notes.push(`${skipped} empty row${skipped === 1 ? '' : 's'} skipped.`);
  if (rows.length > max) {
    notes.push(`File had ${rows.length} rows — imported the first ${max}.`);
    rows.length = max;
  }
  return { rows, note: notes.join(' ') || undefined };
}

const WRAPPER_KEYS = ['rows', 'data', 'items', 'inputs', 'dataset', 'examples'];

function rowsFromJson(value: unknown, max: number): ParsedDataset {
  // Unwrap { rows: [...] } and friends.
  if (value && !Array.isArray(value) && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const wrapped = WRAPPER_KEYS.map((k) => obj[k]).find(Array.isArray);
    if (wrapped) value = wrapped;
    else if (findCol(Object.keys(obj), PROMPT_KEYS) >= 0) value = [obj];
    else throw new Error('Expected a JSON array of rows, or an object with a "rows" array.');
  }
  if (!Array.isArray(value)) throw new Error('Expected a JSON array of rows.');
  if (!value.length) throw new Error('That file has no rows.');

  // Array of arrays → reuse the table path so it gets header detection for free.
  if (value.every((el) => Array.isArray(el))) {
    return rowsFromTable((value as unknown[][]).map((r) => r.map((c) => String(c ?? ''))), max);
  }

  const rows: DatasetRowInit[] = [];
  const notes: string[] = [];
  let skipped = 0;
  for (const el of value) {
    if (el == null) {
      skipped++;
      continue;
    }
    if (typeof el !== 'object') {
      const prompt = String(el).trim();
      if (prompt) rows.push({ prompt, expected: '' });
      else skipped++;
      continue;
    }
    const obj = el as Record<string, unknown>;
    const keys = Object.keys(obj);
    const pk = findCol(keys, PROMPT_KEYS);
    const ek = findCol(keys, EXPECTED_KEYS);
    let prompt = pk >= 0 ? String(obj[keys[pk]] ?? '').trim() : '';
    if (pk < 0) {
      // One string property is unambiguous enough to accept, e.g. [{ q: "…" }].
      const strKeys = keys.filter((k) => typeof obj[k] === 'string');
      if (strKeys.length === 1) prompt = String(obj[strKeys[0]] ?? '').trim();
      else
        throw new Error(
          `No prompt field found. Looked for: ${PROMPT_KEYS.join(', ')}. Your rows have: ${keys.join(', ') || '(no fields)'}.`,
        );
    }
    const expected = ek >= 0 ? String(obj[keys[ek]] ?? '').trim() : '';
    if (!prompt && !expected) {
      skipped++;
      continue;
    }
    rows.push({ prompt, expected });
  }
  if (!rows.length) throw new Error('No rows with a prompt were found in that file.');
  if (skipped) notes.push(`${skipped} empty row${skipped === 1 ? '' : 's'} skipped.`);
  if (rows.length > max) {
    notes.push(`File had ${rows.length} rows — imported the first ${max}.`);
    rows.length = max;
  }
  return { rows, note: notes.join(' ') || undefined };
}

/** Parse an uploaded dataset. Throws Error with a human message when the file is
 *  unusable; returns a `note` when it worked but something is worth mentioning. */
export function parseDatasetFile(filename: string, text: string, max: number = MAX_DATASET_ROWS): ParsedDataset {
  if (max <= 0) throw new Error(`The dataset is already at the ${MAX_DATASET_ROWS}-row limit.`);
  if (!text.trim()) throw new Error('That file is empty.');
  const ext = (filename.toLowerCase().split('.').pop() || '').trim();
  const looksJson = /^[[{]/.test(text.trim());

  if (ext === 'json' || ext === 'jsonl' || looksJson) {
    // Only a *syntax* failure justifies the JSONL fallback. Letting rowsFromJson's
    // own errors ("no prompt field") fall through here would retry the same text
    // line-by-line and silently produce garbage rows instead of saying what's wrong.
    let value: unknown;
    let syntaxErr: Error | null = null;
    try {
      value = JSON.parse(text);
    } catch (e) {
      syntaxErr = e as Error;
    }
    if (!syntaxErr) return rowsFromJson(value, max);

    // JSONL: one JSON value per line.
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const parsed: unknown[] = [];
    let bad = 0;
    for (const line of lines) {
      try {
        parsed.push(JSON.parse(line));
      } catch {
        bad++;
      }
    }
    if (!parsed.length) throw new Error(`Couldn't read that JSON: ${syntaxErr.message}`);
    const out = rowsFromJson(parsed, max);
    const note = [out.note, bad ? `Skipped ${bad} unreadable line${bad === 1 ? '' : 's'}.` : ''].filter(Boolean).join(' ');
    return { rows: out.rows, note: note || undefined };
  }
  return rowsFromTable(parseCsv(text), max);
}

/** Pair image i with audio i from a picked folder, sorted numerically by relative
 *  path so `img2` lands before `img10`. Leftovers become image-only / voice-only.
 *
 *  NOTE: EvalsConsole.addFolder and RouterDataset.addFolder are byte-identical
 *  copies of this logic and should adopt this helper when either is next touched. */
export async function pairFolderMedia(files: FileList | File[]): Promise<MediaPair[]> {
  const arr = Array.from(files);
  const isImg = (f: File) => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i.test(f.name);
  const isAud = (f: File) => f.type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|opus|flac|aac|webm)$/i.test(f.name);
  const key = (f: File) => (f as unknown as { webkitRelativePath?: string }).webkitRelativePath || f.name;
  const byName = (a: File, b: File) => key(a).localeCompare(key(b), undefined, { numeric: true, sensitivity: 'base' });
  const imgs = arr.filter(isImg).sort(byName);
  const auds = arr.filter(isAud).sort(byName);
  if (!imgs.length && !auds.length) throw new Error('That folder had no images or audio files.');

  const out: MediaPair[] = [];
  const n = Math.min(Math.max(imgs.length, auds.length), MAX_DATASET_ROWS);
  for (let i = 0; i < n; i++) {
    out.push({
      images: imgs[i] ? [{ name: imgs[i].name, dataUrl: await fileToDataURL(imgs[i]) }] : [],
      voice: auds[i] ? { name: auds[i].name, ...(await fileToAudio(auds[i])) } : null,
    });
  }
  return out;
}

let rowSeq = 0;
export const nextRowId = (prefix = 'pt') => `${prefix}-${++rowSeq}`;
