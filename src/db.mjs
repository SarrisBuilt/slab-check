import { DatabaseSync } from 'node:sqlite';
import { chmodSync } from 'node:fs';

// One entry per schema version. Add to the end; never change one that has shipped.
const MIGRATIONS = [`
CREATE TABLE cards (
  id TEXT PRIMARY KEY, title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '', set_name TEXT NOT NULL DEFAULT '', card_year TEXT NOT NULL DEFAULT '',
  is_foil INTEGER NOT NULL DEFAULT 0 CHECK (is_foil IN (0,1)), notes TEXT NOT NULL DEFAULT '',
  -- The guides as they were set. Ratios and the ceiling are always worked out from them.
  centering_json TEXT NOT NULL DEFAULT '{"mode":"unmeasured"}',
  -- What PSA said in the end. REAL because PSA also gives half grades.
  actual_psa_grade REAL CHECK (actual_psa_grade BETWEEN 1 AND 10), actual_psa_notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE card_photos (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  slot TEXT NOT NULL CHECK (slot IN ('front','back','front_angled','back_angled','edge_side','corner_closeup')),
  label TEXT NOT NULL DEFAULT '', file_path TEXT NOT NULL, mime TEXT NOT NULL,
  width INTEGER NOT NULL, height INTEGER NOT NULL, sha256 TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX photos_by_card ON card_photos(card_id);
CREATE UNIQUE INDEX one_front_one_back ON card_photos(card_id, slot) WHERE slot IN ('front','back');
CREATE TABLE evaluations (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('queued','running','done','failed')),
  provider TEXT NOT NULL, model TEXT NOT NULL,
  -- The card exactly as it was when the run was asked for. Never changed afterwards.
  snapshot_json TEXT NOT NULL, result_json TEXT, error TEXT,
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER
);
CREATE INDEX evaluations_by_card ON evaluations(card_id, created_at DESC);
CREATE TABLE jobs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('evaluate')), target_id TEXT NOT NULL,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('queued','running','done','failed')),
  error TEXT, started_at INTEGER, finished_at INTEGER, created_at INTEGER NOT NULL
);
CREATE INDEX jobs_open ON jobs(status, created_at) WHERE status IN ('queued','running');
CREATE INDEX jobs_by_card ON jobs(card_id);
-- One row per paid request, written before it is sent. "reserved" counts at its estimate until the answer settles or
-- releases it. No link to the evaluation on purpose: deleting a card does not give the money back.
CREATE TABLE spend_events (
  id TEXT PRIMARY KEY, month TEXT NOT NULL, evaluation_id TEXT, provider TEXT NOT NULL, model TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved','settled','released')),
  est_usd REAL NOT NULL, actual_usd REAL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX spend_by_month ON spend_events(month);
`, `
-- What was chosen in Settings. Read by its exact key only. Never holds a key or a password.
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`];

export function openDb(file) {
  const raw = new DatabaseSync(file);
  if (file !== ':memory:' && process.platform !== 'win32') chmodSync(file, 0o600);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  const tx = (fn) => { raw.exec('BEGIN IMMEDIATE'); try { const r = fn(); raw.exec('COMMIT'); return r; } catch (e) { raw.exec('ROLLBACK'); throw e; } };
  const { user_version: at } = raw.prepare('PRAGMA user_version').get();
  for (let i = at; i < MIGRATIONS.length; i++) tx(() => { raw.exec(MIGRATIONS[i]); raw.exec(`PRAGMA user_version = ${i + 1}`); });

  const cache = new Map();
  const st = (sql) => { let s = cache.get(sql); if (!s) cache.set(sql, s = raw.prepare(sql)); return s; };
  const get = (sql, ...a) => st(sql).get(...a), all = (sql, ...a) => st(sql).all(...a), run = (sql, ...a) => st(sql).run(...a);
  // Table and column names below come from this app's own code, never from a request.
  const insert = (table, row) => { const k = Object.keys(row); run(`INSERT INTO ${table} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, ...Object.values(row)); return row; };
  const update = (table, id, set) => { const k = Object.keys(set); return run(`UPDATE ${table} SET ${k.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...Object.values(set), id).changes; };
  return {
    raw, tx, get, all, run, insert, update,
    close: () => raw.close(),
    /** undefined when it was never set. Several belong in one tx, so that they are kept together or not at all. */
    getSetting: (key) => get('SELECT value FROM settings WHERE key = ?', key)?.value,
    setSetting: (key, value) => run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, String(value)),
    allSettings: () => Object.fromEntries(all('SELECT key, value FROM settings').map((s) => [s.key, s.value])),
    card: (id) => get('SELECT * FROM cards WHERE id = ?', id),
    /** In the order they are shown and sent: front, back, then the detail shots by kind and age. */
    photos: (cardId) => all(`SELECT * FROM card_photos WHERE card_id = ? ORDER BY
      CASE slot WHEN 'front' THEN 0 WHEN 'back' THEN 1 WHEN 'front_angled' THEN 2 WHEN 'back_angled' THEN 3 WHEN 'edge_side' THEN 4 ELSE 5 END, created_at, rowid`, cardId),
    evaluations: (cardId) => all('SELECT * FROM evaluations WHERE card_id = ? ORDER BY created_at DESC, rowid DESC', cardId),
    openJobs: (cardId) => all("SELECT * FROM jobs WHERE card_id = ? AND status IN ('queued','running')", cardId),
    /** What a month has cost so far, by this app's own estimate. A request without a settled price counts at what was reserved for it. */
    monthSpend: (month) => get("SELECT COALESCE(SUM(COALESCE(actual_usd, est_usd)), 0) usd FROM spend_events WHERE month = ? AND status IN ('reserved','settled')", month).usd,
  };
}
