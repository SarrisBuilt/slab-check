// The job list, kept in SQLite so a restart loses nothing. Two evaluations run at a time, oldest first.
import { publicMessage } from './errors.mjs';

export const RESTARTED = 'The server restarted during this run. Run it again.';
const DELETED = 'Deleted.';

export function createQueue({ db, evaluate, limit = 2, log = console.error }) {
  const running = new Map(); // job id → { stop, done }
  let open = false;

  /** Closes a job and its evaluation together, so the two can never disagree. */
  const finish = (job, { error = null, result = null }) => db.tx(() => {
    const status = error ? 'failed' : 'done', finished_at = Date.now();
    db.update('jobs', job.id, { status, error, finished_at });
    db.update('evaluations', job.target_id, { status, error, result_json: result && JSON.stringify(result), finished_at });
  });

  function start(job) {
    const stop = new AbortController(), entry = { stop, done: null }, started_at = Date.now();
    db.tx(() => { db.update('jobs', job.id, { status: 'running', started_at }); db.update('evaluations', job.target_id, { status: 'running', started_at }); });
    running.set(job.id, entry);
    entry.done = (async () => {
      let out;
      try { out = { result: await evaluate({ job, signal: stop.signal }) }; } catch (e) {
        out = { error: publicMessage(e) };
        if (!stop.signal.aborted) log(`evaluation ${job.target_id}: ${e.code ?? ''} ${e.detail || e.stack || e}`);
      }
      // Whatever a stopped run still came back with is not used.
      finish(job, stop.signal.aborted ? { error: String(stop.signal.reason) } : out);
    })().catch((e) => log(`job ${job.id} could not be closed: ${e.stack}`)).finally(() => { running.delete(job.id); pump(); });
  }
  function pump() {
    if (!open || running.size >= limit) return;
    for (const job of db.all("SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT ?", limit - running.size)) start(job);
  }
  return {
    pump,
    /** After a restart, a run that was cut off has failed: the provider may have billed it, so it is not sent again by itself. */
    open() {
      for (const job of db.all("SELECT * FROM jobs WHERE status = 'running'")) finish(job, { error: RESTARTED });
      open = true; pump();
    },
    /** Stops all work for a card that is being deleted, and waits until it has really stopped. */
    async cancel(cardId) {
      const jobs = db.openJobs(cardId);
      for (const job of jobs) if (job.status === 'queued') finish(job, { error: DELETED });
      await Promise.all(jobs.map((job) => { const r = running.get(job.id); r?.stop.abort(DELETED); return r?.done; }));
    },
    async close() {
      open = false;
      const all = [...running.values()];
      for (const r of all) r.stop.abort(RESTARTED);
      await Promise.all(all.map((r) => r.done));
    },
  };
}
