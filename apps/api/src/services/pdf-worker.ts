import { parentPort } from 'node:worker_threads';
import { renderReportPdf, type PdfReport } from './report-pdf';

/** Runs in a worker thread: builds one PDF per message, so a long report never stalls the server. */
type Job = { id: number; report: PdfReport; opts: { timeZone: string; audience: 'staff' | 'client' } };

parentPort!.on('message', async ({ id, report, opts }: Job) => {
  try {
    const buf = await renderReportPdf(report, opts);
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
    parentPort!.postMessage({ id, bytes }, [bytes.buffer]);
  } catch (e) {
    parentPort!.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
});
