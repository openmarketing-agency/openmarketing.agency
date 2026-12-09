import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, lstatSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const identity = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const serviceName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/);
export const incidentId = z.uuid();
export const incidentTaskId = z.string().regex(/^t_[a-zA-Z0-9_-]{1,60}$/);
const state = z.enum(['open', 'recovered']);
const reason = z.enum(['unhealthy', 'exited', 'missing', 'restarting', 'dependency', 'starting', 'startup', 'restart_loop', 'restart_limit', 'docker_unavailable', 'tunnel_unreachable']);
const evidence = z.strictObject({ reason, services: z.array(z.strictObject({
  service: serviceName, state: z.enum(['running', 'exited', 'dead', 'created', 'restarting', 'paused', 'removing', 'missing', 'unknown']),
  health: z.enum(['healthy', 'unhealthy', 'starting', 'none']).optional(),
  exit_code: z.number().int().min(0).max(255).optional(), oom_killed: z.boolean().optional(),
  restarts: z.number().int().min(0).max(0x7fffffff).optional(),
})).max(32).optional() });
const inputSchema = z.strictObject({ source: z.enum(['catalog', 'core', 'infrastructure']), target: identity,
  app_id: identity.nullable(), instance_id: identity.nullable(), deployment_id: incidentId.nullable(), evidence });
export type IncidentInput = z.infer<typeof inputSchema>;
export type ServiceEvidence = NonNullable<IncidentInput['evidence']['services']>[number];
const recordSchema = inputSchema.extend({ id: incidentId, first_seen: z.number().int().nonnegative(),
  last_seen: z.number().int().nonnegative(), occurrences: z.number().int().positive(), state,
  delivery: z.enum(['pending', 'delivered', 'skipped']), task_id: incidentTaskId.nullable() });
export type Incident = z.infer<typeof recordSchema>;
export type IncidentQuery = { limit?: number; cursor?: string; state?: z.infer<typeof state> };
export type IncidentPage = { incidents: Incident[]; next_cursor: string | null };
export class InvalidIncidentQuery extends Error {}

const fields = 'id, source, target, app_id, instance_id, deployment_id, first_seen, last_seen, occurrences, state, delivery, task_id, evidence';
type Row = Omit<Incident, 'evidence'> & { evidence: string };
type Pending = { incident: Incident; revision: number; failures: number };
const decode = (row: Row) => recordSchema.parse({ ...row, evidence: JSON.parse(row.evidence) });
const keyFor = (incident: Pick<IncidentInput, 'source' | 'target' | 'instance_id' | 'deployment_id'>) =>
  JSON.stringify([incident.source, incident.instance_id, incident.deployment_id ?? incident.target]);
const retention = 90 * 24 * 60 * 60_000;
const projectionVersion = 1; // Agent-owned diagnosis and guarded catalog recovery guidance.

export function incidentQuery(query: IncidentQuery) {
  const limit = query.limit ?? 25;
  const cursor = query.cursor ? /^(\d{1,16})\.([0-9a-f-]{36})$/.exec(query.cursor) : null;
  const before = cursor ? Number(cursor[1]) : null;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || (query.cursor !== undefined &&
    (!cursor || !Number.isSafeInteger(before) || !incidentId.safeParse(cursor[2]).success)) ||
    (query.state !== undefined && !state.safeParse(query.state).success)) throw new InvalidIncidentQuery('Invalid incident query.');
  return { limit, before, id: cursor?.[2] ?? null, state: query.state ?? null };
}

function openJournal(oma: string, readonly: boolean) {
  const parent = lstatSync(oma);
  const uid = process.geteuid?.();
  if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o022)) throw new Error('Unsafe OMA incident directory.');
  const path = join(oma, 'incidents.sqlite');
  let entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) {
    if (readonly) return null;
    try { closeSync(openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    entry = lstatSync(path);
  }
  if (!entry.isFile() || entry.nlink !== 1 || entry.uid !== uid || (entry.mode & 0o7777) !== 0o600) throw new Error('Unsafe OMA incident journal.');
  const db = new Database(path, { readonly, strict: true });
  try {
    db.exec('PRAGMA busy_timeout = 1000; PRAGMA trusted_schema = OFF; PRAGMA foreign_keys = ON');
    if (!readonly) db.transaction(() => {
      const schema = db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version;
      if (schema > 1) throw new Error('Unsupported OMA incident journal format.');
      if (schema === 0) db.exec(`CREATE TABLE incident (
        id TEXT PRIMARY KEY, subject TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL,
        app_id TEXT, instance_id TEXT, deployment_id TEXT, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
        occurrences INTEGER NOT NULL, state TEXT NOT NULL, evidence TEXT NOT NULL, delivery TEXT NOT NULL, task_id TEXT,
        revision INTEGER NOT NULL DEFAULT 1, sent INTEGER NOT NULL DEFAULT 0, attempted INTEGER NOT NULL DEFAULT 0,
        retry_at INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0
      );
      CREATE UNIQUE INDEX incident_open ON incident(subject) WHERE state = 'open';
      CREATE INDEX incident_list ON incident(first_seen DESC, id DESC);
      CREATE INDEX incident_outbox ON incident(retry_at, first_seen) WHERE revision > sent;
      PRAGMA user_version = 1;`);
      // Additive so an older supervisor can still read the journal after rollback.
      db.exec(`CREATE TABLE IF NOT EXISTS catalog_recovery (
        incident_id TEXT PRIMARY KEY REFERENCES incident(id) ON DELETE CASCADE, verify_until INTEGER NOT NULL
      )`);
      db.exec('CREATE TABLE IF NOT EXISTS incident_projection (version INTEGER PRIMARY KEY)');
      if (db.run('INSERT OR IGNORE INTO incident_projection VALUES (?)', [projectionVersion]).changes) {
        // Existing pending revisions already deliver the new projection. Enqueue settled open cards
        // without changing their receipts, so the Agent updates the existing card in place.
        db.run(`UPDATE incident SET revision = revision + 1, retry_at = 0
          WHERE state = 'open' AND delivery = 'delivered' AND revision = sent`);
      }
    }).immediate();
    return db;
  } catch (error) { db.close(); throw error; }
}

const summary = (db: Database | null) => ({
  open: db?.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM incident WHERE state = 'open'").get()?.count ?? 0,
  pending: db?.query<{ count: number }, []>('SELECT COUNT(*) AS count FROM incident WHERE revision > sent').get()?.count ?? 0,
});
export function incidentSummary(oma: string) {
  const db = openJournal(oma, true);
  try { return summary(db); } finally { db?.close(); }
}

function readPage(db: Database | null, query: IncidentQuery): IncidentPage {
  const { limit, before, id, state } = incidentQuery(query);
  const rows = db?.query<Row, [string | null, string | null, number | null, number | null, string | null, number]>(
    `SELECT ${fields} FROM incident WHERE (? IS NULL OR state = ?) AND (? IS NULL OR (first_seen, id) < (?, ?))
     ORDER BY first_seen DESC, id DESC LIMIT ?`).all(state, state, before, before, id, limit + 1) ?? [];
  const last = rows[limit - 1];
  return { incidents: rows.slice(0, limit).map(decode), next_cursor: rows.length > limit ? `${last.first_seen}.${last.id}` : null };
}

export function incidentHistory(oma: string, query: IncidentQuery = {}) {
  const db = openJournal(oma, true);
  try { return readPage(db, query); } finally { db?.close(); }
}

export function incidentJournal(oma: string) {
  const db = openJournal(oma, false)!;
  const read = db.query<Row, [string]>(`SELECT ${fields} FROM incident WHERE id = ?`);
  function get(id: string) { const row = read.get(incidentId.parse(id)); return row ? decode(row) : null; }
  const list = (query: IncidentQuery = {}) => readPage(db, query);
  const record = db.transaction((value: IncidentInput, now = Date.now()) => {
    const input = inputSchema.parse(value);
    const subject = keyFor(input), payload = JSON.stringify(input.evidence);
    const existing = db.query<{ id: string }, [string, number, string, string, string]>(`UPDATE incident SET
      revision = revision + (evidence != ?), last_seen = MAX(last_seen, ?), occurrences = occurrences + 1,
      evidence = ?, target = ? WHERE subject = ? AND state = 'open' RETURNING id`).get(payload, now, payload, input.target, subject);
    const id = existing?.id ?? randomUUID();
    if (!existing) db.run(`INSERT INTO incident
      (id, subject, source, target, app_id, instance_id, deployment_id, first_seen, last_seen, occurrences, state, evidence, delivery)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'open', ?, 'pending')`,
      [id, subject, input.source, input.target, input.app_id, input.instance_id, input.deployment_id, now, now, payload]);
    return get(id)!;
  }).immediate;
  function recover(subject: Pick<IncidentInput, 'source' | 'target' | 'instance_id' | 'deployment_id'>, now = Date.now()) {
    db.run(`UPDATE incident SET state = 'recovered', last_seen = MAX(last_seen, ?), revision = revision + 1,
      sent = CASE WHEN NOT attempted AND source != 'core' THEN revision + 1 ELSE sent END,
      delivery = CASE WHEN NOT attempted AND source != 'core' THEN 'skipped' ELSE delivery END,
      retry_at = 0 WHERE subject = ? AND state = 'open'`, [now, keyFor(subject)]);
  }
  function claimCatalogRecovery(id: string) {
    // Keep the legacy column neutral on rollback; recovery never delays delivery.
    return db.run(`INSERT OR IGNORE INTO catalog_recovery (incident_id, verify_until)
      SELECT id, 0 FROM incident WHERE id = ? AND state = 'open' AND source = 'catalog' AND task_id IS NOT NULL`, [id]).changes === 1;
  }
  const due = db.transaction((now = Date.now()): Pending | null => {
    const row = db.query<Row & { revision: number; failures: number }, [number]>(`SELECT ${fields}, revision, failures
      FROM incident WHERE revision > sent AND retry_at <= ? ORDER BY retry_at, first_seen, id LIMIT 1`).get(now);
    if (!row) return null;
    const { revision, failures, ...incident } = row;
    db.run('UPDATE incident SET attempted = 1 WHERE id = ?', [incident.id]);
    return { incident: decode(incident), revision, failures };
  }).immediate;
  function delivered({ incident, revision }: Pending, task: string | null, now = Date.now()) {
    if (task === null && (incident.state !== 'recovered' || incident.source === 'core' || incident.task_id)) {
      throw new Error('Invalid OMA maintenance card receipt.');
    }
    if (task !== null) incidentTaskId.parse(task);
    const result = db.run(`UPDATE incident SET sent = ?, task_id = ?, delivery = ?, retry_at = ?, failures = 0
      WHERE id = ? AND sent < ? AND (task_id IS NULL OR task_id = ?)`,
    [revision, task, task === null ? 'skipped' : 'delivered', now, incident.id, revision, task]);
    if (!result.changes) throw new Error('OMA maintenance card receipt does not match the incident.');
  }
  function retry({ incident, failures }: Pending, now = Date.now()) {
    const delay = Math.min(10 * 60_000, 5_000 * 2 ** Math.min(failures, 7));
    db.run('UPDATE incident SET retry_at = ?, failures = ? WHERE id = ?', [now + delay, failures + 1, incident.id]);
  }
  const prune = (now = Date.now()) => db.run("DELETE FROM incident WHERE state = 'recovered' AND sent = revision AND last_seen < ?", [now - retention]);
  return { get, list, record, recover, claimCatalogRecovery, due, delivered, retry, prune,
    summary: () => summary(db), close: () => db.close() };
}
export type IncidentReader = Pick<ReturnType<typeof incidentJournal>, 'get' | 'list'>;
