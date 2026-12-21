import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import type { PdfReport } from './report-pdf';

/**
 * Builds report PDFs on a worker thread. A large report takes a second or more of CPU; on the
 * request thread that would hold up every other user. One worker is started on first use and
 * kept; it is replaced if it fails. Jobs queue in the worker, one at a time.
 */
type Opts = { timeZone: string; audience: 'staff' | 'client' };
type Pending = { resolve: (b: Buffer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

const TIMEOUT_MS = 60_000;
let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();

function failAll(err: Error) {
  for (const [id, p] of pending) {
    clearTimeout(p.timer);
    p.reject(err);
    pending.delete(id);
  }
}

function getWorker(): Worker {
  if (worker) return worker;
  // The worker is TypeScript like the rest of the server, so it loads with the same tsx loader.
  const w = new Worker(fileURLToPath(new URL('./pdf-worker.ts', import.meta.url)), { execArgv: ['--import', 'tsx'] });
  w.on('message', (m: { id: number; bytes?: Uint8Array; error?: string }) => {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error !== undefined || !m.bytes) p.reject(new Error(`PDF could not be built: ${m.error ?? 'no output'}`));
    else p.resolve(Buffer.from(m.bytes.buffer, m.bytes.byteOffset, m.bytes.byteLength));
  });
  const drop = (err: Error) => {
    if (worker === w) worker = null;
    failAll(err);
  };
  w.on('error', (e) => drop(e instanceof Error ? e : new Error(String(e))));
  w.on('exit', (code) => drop(new Error(`PDF worker stopped (${code})`)));
  // An idle worker must not keep the process alive at shutdown.
  w.unref();
  worker = w;
  return w;
}

export function renderPdfInWorker(report: PdfReport, opts: Opts): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('PDF took too long to build'));
      // A stuck render would block every later one: start afresh.
      void worker?.terminate();
    }, TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    // The report travels as plain JSON data (structured clone).
    getWorker().postMessage({ id, report, opts });
  });
}

/** Stops the worker (tests and shutdown). */
export async function closePdfWorker() {
  const w = worker;
  worker = null;
  if (w) await w.terminate();
}
