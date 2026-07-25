// Small concurrency pool. Runs `worker` over `items` with at most `size` calls
// in flight at once, preserving input order in the returned array. Used by every
// batch runner (Evals, OCR, STT, Router) so per-model "batch size" is honoured.
//
// A worker that throws rejects the whole pool; callers that want per-item error
// capture (all of ours do) should catch inside the worker and return an error
// result instead of throwing.

export async function runPool<T, R>(
  items: T[],
  size: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const n = items.length;
  const results: R[] = new Array(n);
  if (n === 0) return results;
  const width = Math.max(1, Math.min(Math.floor(size) || 1, n));
  let next = 0;
  async function lane(): Promise<void> {
    while (true) {
      const i = next++;
      if (i >= n) return;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: width }, () => lane()));
  return results;
}

/** Discrete batches, unlike runPool's sliding window: every item in a batch starts
 *  together and the whole batch must settle before the next one begins, optionally
 *  pausing `delayMs` in between. Slower than runPool (each batch waits on its own
 *  slowest item) but it paces requests predictably, which is what keeps providers
 *  from returning 429. Same worker contract as runPool — catch inside the worker.
 *
 *  `onBatch` fires as each batch starts ('run') and during the gap after it ('wait').
 *  `stopped` is polled between batches and during the pause so Stop is responsive. */
export async function runBatches<T, R>(
  items: T[],
  size: number,
  worker: (item: T, index: number) => Promise<R>,
  opts: {
    delayMs?: number;
    onBatch?: (batch: number, batches: number, phase: 'run' | 'wait') => void;
    stopped?: () => boolean;
  } = {},
): Promise<R[]> {
  const n = items.length;
  const results: R[] = new Array(n);
  if (n === 0) return results;
  const width = Math.max(1, Math.min(Math.floor(size) || 1, n));
  const batches = Math.ceil(n / width);
  const delay = Math.max(0, opts.delayMs || 0);

  for (let b = 0; b < batches; b++) {
    if (opts.stopped?.()) break;
    const start = b * width;
    const slice = items.slice(start, start + width);
    opts.onBatch?.(b + 1, batches, 'run');
    const settled = await Promise.all(slice.map((item, j) => worker(item, start + j)));
    settled.forEach((r, j) => {
      results[start + j] = r;
    });
    if (delay > 0 && b < batches - 1 && !opts.stopped?.()) {
      opts.onBatch?.(b + 1, batches, 'wait');
      await sleep(delay, opts.stopped);
    }
  }
  return results;
}

/** setTimeout in short hops so a Stop mid-pause is noticed within ~100ms. */
async function sleep(ms: number, stopped?: () => boolean): Promise<void> {
  const step = 100;
  for (let waited = 0; waited < ms; waited += step) {
    if (stopped?.()) return;
    await new Promise((r) => setTimeout(r, Math.min(step, ms - waited)));
  }
}
