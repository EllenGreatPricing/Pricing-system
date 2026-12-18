import { randomUUID } from 'node:crypto';
import type { Database } from '../db/types';
import { withContext, type DbContext } from '../db/context';
import type { Storage } from '../lib/storage';
import { runExport, type ExportJob } from './export';

/** How long a claimed job is held before another instance may take it over. */
export const LEASE_SECONDS = 15 * 60;
/** Tries before a job is marked failed for good. */
export const MAX_ATTEMPTS = 3;
/** Wait before retry n is 30 s × n. */
const RETRY_DELAY_SECONDS = 30;
const POLL_MS = 5000;

const SYSTEM: DbContext = { role: 'super_admin', actorId: null, businessId: null };

/**
 * A durable queue for exports. The export_jobs row is the queue entry, so a job requested
 * before a restart or a deploy still runs afterwards. Each job is claimed under a lease with
 * FOR UPDATE SKIP LOCKED: several API instances can poll at once without running a job twice,
 * and a job held by an instance that died is taken over once its lease runs out.
 *
 * Exports are read-only and write their file under the job's own key, so running one again
 * after an interrupted attempt is safe.
 */
export class JobQueue {
  readonly instanceId = randomUUID().slice(0, 8);
  private timer: ReturnType<typeof setInterval> | null = null;
  private active: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(
    private db: Database,
    private storage: Storage,
    private onError: (err: unknown) => void = () => {},
  ) {}

  /** Polls for work until stop(). Not started in tests; there, wake() and drain() run jobs. */
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.wake(), POLL_MS);
    this.timer.unref?.();
    this.wake();
  }

  /** A job was just added: look for work now instead of at the next poll. */
  wake() {
    if (this.stopped) return;
    if (this.active) { this.again = true; return; }
    this.active = this.work()
      .catch(this.onError)
      .finally(() => {
        this.active = null;
        if (this.again) { this.again = false; this.wake(); }
      });
  }

  /** Runs every job that can run now, and returns when none is left (tests, scripts). */
  async drain() {
    do {
      this.wake();
      while (this.active) await this.active;
    } while (await this.claimable());
  }

  /** Stops polling and waits for the job in hand. Queued jobs stay queued for the next start. */
  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    while (this.active) await this.active;
  }

  private async work() {
    await this.giveUpExhausted();
    for (;;) {
      if (this.stopped) return;
      const job = await this.claim();
      if (!job) return;
      await this.run(job);
    }
  }

  private async claimable(): Promise<boolean> {
    return withContext(this.db, SYSTEM, async (q) =>
      (await q.query(
        `SELECT 1 FROM export_jobs WHERE attempts < $1 AND (locked_until IS NULL OR locked_until < now())
           AND status IN ('queued', 'running') LIMIT 1`, [MAX_ATTEMPTS])).rows.length > 0);
  }

  /** The oldest job that is queued and due, or running under a lease that has run out. */
  private async claim(): Promise<ExportJob | null> {
    return withContext(this.db, SYSTEM, async (q) =>
      (await q.query<ExportJob>(
        `UPDATE export_jobs SET status = 'running', attempts = attempts + 1, locked_by = $3,
                locked_until = now() + make_interval(secs => $2)
         WHERE id = (
           SELECT id FROM export_jobs
           WHERE status IN ('queued', 'running') AND attempts < $1 AND (locked_until IS NULL OR locked_until < now())
           ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
         RETURNING id, business_id, requested_by_type, requested_by, audience, format, attempts`,
        [MAX_ATTEMPTS, LEASE_SECONDS, this.instanceId])).rows[0] ?? null);
  }

  /** A job whose last attempt was cut off (its lease ran out) with no tries left. */
  private async giveUpExhausted() {
    await withContext(this.db, SYSTEM, (q) =>
      q.query(
        `UPDATE export_jobs SET status = 'failed', locked_until = NULL, locked_by = NULL,
                error = COALESCE(error, 'The export was interrupted too many times. Request it again.')
         WHERE status = 'running' AND attempts >= $1 AND locked_until < now()`, [MAX_ATTEMPTS]));
  }

  private async run(job: ExportJob) {
    try {
      const ctx = await this.contextFor(job);
      await runExport(this.db, this.storage, ctx, job);
    } catch (err) {
      const final = job.attempts >= MAX_ATTEMPTS || err instanceof PermanentJobError;
      const message = err instanceof PermanentJobError ? err.message : String(err).slice(0, 500);
      await withContext(this.db, SYSTEM, (q) =>
        q.query(
          final
            ? `UPDATE export_jobs SET status = 'failed', error = $2, locked_until = NULL, locked_by = NULL WHERE id = $1`
            : `UPDATE export_jobs SET status = 'queued', error = $2, locked_by = NULL, locked_until = now() + make_interval(secs => $3) WHERE id = $1`,
          final ? [job.id, message] : [job.id, message, RETRY_DELAY_SECONDS * job.attempts]));
      this.onError(err);
    }
  }

  /**
   * The job runs under its requester's database context, so row-level security limits it to
   * what they may see, as it did when the export ran inside the request. Permission was checked
   * when it was requested; a staff member deactivated since then no longer gets the file.
   */
  private async contextFor(job: ExportJob): Promise<DbContext> {
    if (job.requested_by_type === 'client') return { role: 'client', actorId: job.requested_by, businessId: job.business_id };
    const staff = await withContext(this.db, SYSTEM, async (q) =>
      (await q.query<{ role: DbContext['role']; status: string }>('SELECT role, status FROM staff_accounts WHERE id = $1', [job.requested_by])).rows[0]);
    if (!staff || staff.status !== 'active') throw new PermanentJobError('The person who requested this export is no longer active.');
    return { role: staff.role, actorId: job.requested_by, businessId: job.business_id };
  }
}

/** A failure that another attempt cannot fix. */
export class PermanentJobError extends Error {}
