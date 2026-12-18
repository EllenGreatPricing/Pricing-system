-- 016 Exports survive a restart (audit: in-process queue). The export_jobs row is the queue
-- entry: a worker claims it with FOR UPDATE SKIP LOCKED under a lease, so several API
-- instances can share the work and a job held by a server that died is picked up again.
ALTER TABLE export_jobs
  ADD COLUMN attempts     int NOT NULL DEFAULT 0,
  -- While running: when the lease runs out. While queued after a failure: not before this time.
  ADD COLUMN locked_until timestamptz,
  -- Which server instance holds the lease, for the logs.
  ADD COLUMN locked_by    text;

CREATE INDEX export_jobs_pending ON export_jobs (created_at) WHERE status IN ('queued', 'running');
