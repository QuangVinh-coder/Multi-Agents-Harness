import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { fsError, isSafeId, pathKey, sha256 } from './fs_safe.mjs';
import { withImmediateTransaction } from '../db/harness_db.mjs';

const retentionMs = 14 * 86400000;
const busy = (error) => error?.errcode === 5 || error?.errcode === 6 || /\b(?:busy|locked)\b/i.test(error?.message ?? '');
const activeWorker = "state IN ('RESERVED','RUNNING','START_UNKNOWN')";
const openSteering = "state <> 'CONSUMED'";
const deferred = { archivedRows: 0, prunedRows: 0, deferred: true, archiveId: null };

export function openStorageJanitor({ dbPath, archiveDir, batchSize = 300, now = Date.now } = {}) {
  if (!path.isAbsolute(dbPath ?? '') || !path.isAbsolute(archiveDir ?? '') ||
    !Number.isSafeInteger(batchSize) || batchSize < 200 || batchSize > 500 || typeof now !== 'function') {
    throw fsError('ERR_INVALID_JANITOR_OPTIONS');
  }
  const db = new DatabaseSync(dbPath);
  let running;
  let lastDriftedTask;
  let closing;
  let closed = false;
  try { db.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;'); }
  catch (error) { db.close(); throw error; }
  const hot = db.prepare('SELECT rowid, * FROM timeline_events WHERE step_id=?');
  const ready = db.prepare("SELECT * FROM janitor_archives WHERE state='READY' ORDER BY rowid LIMIT 1");
  const integrate = db.prepare("SELECT integrated_receipt_json FROM lanes WHERE task_id=? AND status='INTEGRATED'");
  const lockTask = db.prepare("SELECT 1 FROM tasks WHERE task_id=? AND status='INTEGRATED'");

  function eligible(taskId) {
    if (!lockTask.get(taskId) ||
      db.prepare("SELECT 1 FROM lanes WHERE task_id=? AND status<>'INTEGRATED'").get(taskId) ||
      db.prepare('SELECT 1 FROM worker_runs WHERE task_id=? AND ' + activeWorker).get(taskId) ||
      db.prepare('SELECT 1 FROM steering_events WHERE task_id=? AND ' + openSteering).get(taskId)) return false;
    const receipts = integrate.all(taskId);
    if (!receipts.length) return false;
    return receipts.every(({ integrated_receipt_json: raw }) => {
      try {
        const at = JSON.parse(raw)?.integratedAt;
        return typeof at === 'string' && Date.parse(at) < now() - retentionMs;
      } catch { return false; }
    });
  }

  function archiveError(cause) {
    return fsError('ERR_ARCHIVE_VERIFY_FAILED', {}, cause);
  }

  async function archivePath(rel) {
    if (!/^\d+-[a-f0-9]{64}\.jsonl$/.test(rel)) throw archiveError();
    const root = await fs.realpath(archiveDir);
    if (pathKey(root) !== pathKey(path.normalize(archiveDir))) throw archiveError();
    return path.join(root, rel);
  }

  async function verified(catalog) {
    try {
      const file = await archivePath(catalog.archive_path);
      const physical = await fs.realpath(file);
      const before = await fs.lstat(file, { bigint: true });
      if (pathKey(physical) !== pathKey(file) || !before.isFile() || before.isSymbolicLink()) throw archiveError();
      const fh = await fs.open(file, 'r');
      let bytes;
      try {
        const after = await fh.stat({ bigint: true });
        if (before.dev !== after.dev || before.ino !== after.ino || after.size !== BigInt(catalog.byte_length)) throw archiveError();
        bytes = await fh.readFile();
      } finally { await fh.close(); }
      if (bytes.length !== catalog.byte_length || sha256(bytes) !== catalog.archive_sha256 ||
        bytes.at(-1) !== 10) throw archiveError();
      const rows = bytes.toString('utf8').slice(0, -1).split('\n').map(JSON.parse);
      if (rows.length !== catalog.row_count || !rows.every((row, i) => row.task_id === catalog.task_id &&
        isSafeId(row.step_id) && Number.isSafeInteger(row.rowid) && row.rowid > (rows[i - 1]?.rowid ?? 0))) throw archiveError();
      return rows;
    } catch (cause) { throw archiveError(cause); }
  }

  async function writeArchive(rows) {
    const bytes = Buffer.from(rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
    const hash = sha256(bytes);
    const catalog = { archive_id: hash, task_id: rows[0].task_id, archive_path: rows.at(-1).rowid + '-' + hash + '.jsonl',
      archive_sha256: hash, row_count: rows.length, byte_length: bytes.length };
    await fs.mkdir(archiveDir, { recursive: true });
    const file = await archivePath(catalog.archive_path);
    try {
      await fs.lstat(file);
      await verified(catalog);
      return catalog;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const temp = file + '.' + randomUUID() + '.tmp';
    let handle;
    let created = false;
    try {
      handle = await fs.open(temp, 'wx', 0o600);
      created = true;
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = null;
      const check = await fs.readFile(temp);
      if (!check.equals(bytes) || check.toString('utf8').split('\n').length !== rows.length + 1) throw archiveError();
      await fs.rename(temp, file);
      created = false;
      await verified(catalog);
      return catalog;
    } finally {
      await handle?.close();
      if (created) await fs.unlink(temp).catch(() => {});
    }
  }

  async function runBatch() {
    await new Promise((resolve) => setImmediate(resolve));
    let catalog = ready.get();
    let archivedRows = 0;
    if (!catalog) {
      const taskId = db.prepare('SELECT task_id FROM timeline_events GROUP BY task_id ORDER BY task_id IS ?, MIN(rowid)').all(lastDriftedTask ?? null)
        .find((row) => eligible(row.task_id))?.task_id;
      if (!taskId) return { ...deferred, deferred: false };
      const rows = db.prepare('SELECT rowid, * FROM timeline_events WHERE task_id=? ORDER BY rowid LIMIT ?')
        .all(taskId, batchSize).map((row) => ({ ...row }));
      if (!rows.length) return { ...deferred, deferred: false };
      catalog = await writeArchive(rows);
      archivedRows = withImmediateTransaction(db, () => db.prepare(`
        INSERT INTO janitor_archives (archive_id,task_id,archive_path,archive_sha256,row_count,byte_length,state,created_at_utc)
        VALUES (?,?,?,?,?,?,'READY',?) ON CONFLICT(archive_id) DO NOTHING
      `).run(catalog.archive_id, taskId, catalog.archive_path, catalog.archive_sha256, rows.length,
        catalog.byte_length, new Date(now()).toISOString()).changes) ? rows.length : 0;
    }
    const rows = await verified(catalog);
    const prunedRows = withImmediateTransaction(db, () => {
      const entry = db.prepare('SELECT * FROM janitor_archives WHERE archive_id=?').get(catalog.archive_id);
      if (!['READY', 'PRUNED'].includes(entry?.state) || entry.task_id !== catalog.task_id ||
        entry.archive_path !== catalog.archive_path || entry.archive_sha256 !== catalog.archive_sha256 ||
        entry.row_count !== rows.length || entry.byte_length !== catalog.byte_length) return 0;
      if (!eligible(catalog.task_id) || !rows.every((row) => isDeepStrictEqual({ ...hot.get(row.step_id) }, row))) {
        if (entry.state === 'READY') {
          db.prepare("DELETE FROM janitor_archives WHERE archive_id=? AND state='READY'").run(catalog.archive_id);
        }
        return 0;
      }
      const del = db.prepare('DELETE FROM timeline_events WHERE step_id=?');
      for (const row of rows) del.run(row.step_id);
      const prunedAt = new Date(now()).toISOString();
      if (entry.state === 'READY') {
        db.prepare("UPDATE janitor_archives SET state='PRUNED', pruned_at_utc=? WHERE archive_id=? AND state='READY'")
          .run(prunedAt, catalog.archive_id);
      } else {
        db.prepare("UPDATE janitor_archives SET pruned_at_utc=? WHERE archive_id=? AND state='PRUNED'")
          .run(prunedAt, catalog.archive_id);
      }
      return rows.length;
    });
    if (prunedRows) db.exec('PRAGMA wal_checkpoint(PASSIVE)');
    else lastDriftedTask = catalog.task_id;
    return { archivedRows, prunedRows, deferred: prunedRows === 0, archiveId: catalog.archive_id };
  }

  function runOnce() {
    if (closed) return Promise.reject(fsError('ERR_JANITOR_CLOSING'));
    running ??= runBatch().catch((error) => {
      if (busy(error)) return { ...deferred };
      throw error;
    }).finally(() => { running = null; });
    return running;
  }

  function archiveCatalog(taskId, connection = db) {
    if (!isSafeId(taskId)) throw fsError('ERR_INVALID_JANITOR_OPTIONS');
    return connection.prepare("SELECT * FROM janitor_archives WHERE task_id=? AND state='PRUNED' ORDER BY rowid").all(taskId);
  }

  async function readArchives({ taskId, catalogs = archiveCatalog(taskId) }) {
    const rows = new Map();
    for (const catalog of catalogs) {
      const prunedAt = catalog.pruned_at_utc ?? '';
      for (const row of await verified(catalog)) {
        const current = rows.get(row.step_id);
        if (!current || prunedAt >= current.prunedAt) rows.set(row.step_id, { row, prunedAt });
      }
    }
    return Array.from(rows.values(), ({ row }) => row).sort((a, b) => a.rowid - b.rowid);
  }

  function close() {
    closed = true;
    closing ??= (async () => {
      await Promise.allSettled(running ? [running] : []);
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); }
      finally { db.close(); }
    })();
    return closing;
  }

  return { runOnce, archiveCatalog, readArchives, close };
}
