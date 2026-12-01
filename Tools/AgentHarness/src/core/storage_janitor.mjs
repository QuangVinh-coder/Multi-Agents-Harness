/**
 * Core chuyển lịch sử của task đã tích hợp lâu ngày từ SQLite sang tệp JSONL.
 * Harness đọc lại tệp và so từng hàng với DB ngay trước khi xóa hàng đã lưu trữ.
 */
import fileSystem from 'node:fs/promises';
import filePath from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { createFileSystemError, isSafeId, pathKey, sha256 } from './safe_file_system_operation.mjs';
import { withImmediateTransaction } from '../models/harness_database.mjs';

const RETENTION_MS = 14 * 86_400_000;
const DEFAULT_BATCH_SIZE = 300;
/** Nhận diện SQLite đang bận để janitor dời công việc sang lượt chạy sau. */
const busy = (error) => error?.errcode === 5 || error?.errcode === 6 || /\b(?:busy|locked)\b/i.test(error?.message ?? '');
const activeWorker = "state IN ('RESERVED','RUNNING','START_UNKNOWN')";
const openSteering = "state <> 'CONSUMED'";
const deferred = { archivedRows: 0, prunedRows: 0, deferred: true, archiveId: null };

/**
 * Mở janitor để chuyển timeline đã tích hợp quá 14 ngày sang các tệp JSONL.
 * @param options.dbPath Đường dẫn tuyệt đối tới DB Harness.
 * @param options.archiveDir Thư mục tuyệt đối chứa archive JSONL.
 * @param [options.batchSize=300] Số hàng mỗi lượt, từ 200 đến 500.
 * @returns Hàm chạy một lượt, đọc archive và đóng janitor.
 */
export function openStorageJanitor({ dbPath, archiveDir, batchSize = DEFAULT_BATCH_SIZE, now = Date.now } = {}) {
  if (!filePath.isAbsolute(dbPath ?? '') || !filePath.isAbsolute(archiveDir ?? '') ||
    !Number.isSafeInteger(batchSize) || batchSize < 200 || batchSize > 500 || typeof now !== 'function') {
    throw createFileSystemError('ERR_INVALID_JANITOR_OPTIONS');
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

  /**
   * Chỉ lưu trữ task đã tích hợp khi không còn lane chưa tích hợp, Worker đang chạy hoặc chỉ đạo chưa xử lý.
   * @param taskId Task cần xét.
   * @returns true khi task vượt các kiểm tra trên, có ít nhất một biên nhận và mọi biên nhận đều cũ hơn 14 ngày.
   */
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
        return typeof at === 'string' && Date.parse(at) < now() - RETENTION_MS;
      } catch { return false; }
    });
  }

  /** Gói lỗi đọc, ghi hoặc xác minh archive thành mã lỗi thống nhất. */
  function archiveError(cause) {
    return createFileSystemError('ERR_ARCHIVE_VERIFY_FAILED', {}, cause);
  }

  /**
   * Kiểm tra tên file và thư mục archive vật lý trước khi tạo đường dẫn đọc/ghi.
   * @param rel Tên archive dạng `<rowid>-<sha256>.jsonl`.
   * @returns Đường dẫn tuyệt đối dưới thư mục archive đã xác minh.
   * @throws ERR_ARCHIVE_VERIFY_FAILED nếu tên file hoặc thư mục không khớp.
   */
  async function archivePath(rel) {
    if (!/^\d+-[a-f0-9]{64}\.jsonl$/.test(rel)) throw archiveError();
    const root = await fileSystem.realpath(archiveDir);
    if (pathKey(root) !== pathKey(filePath.normalize(archiveDir))) throw archiveError();
    return filePath.join(root, rel);
  }

  /**
   * Xác minh file archive, hash, kích thước và từng hàng trước khi dùng hoặc xóa DB.
   * @param catalog Dòng catalog chứa tên file, hash và số hàng mong đợi.
   * @returns Các hàng JSONL đã kiểm tra theo thứ tự rowid.
   * @throws ERR_ARCHIVE_VERIFY_FAILED nếu file, hash hoặc nội dung không khớp catalog.
   */
  async function verified(catalog) {
    try {
      const file = await archivePath(catalog.archive_path);
      const physical = await fileSystem.realpath(file);
      const before = await fileSystem.lstat(file, { bigint: true });
      if (pathKey(physical) !== pathKey(file) || !before.isFile() || before.isSymbolicLink()) throw archiveError();
      const handle = await fileSystem.open(file, 'r');
      let bytes;
      try {
        const after = await handle.stat({ bigint: true });
        // So mã thiết bị (dev) và số nhận diện tệp (ino) sau khi mở vì đường dẫn vừa kiểm có thể đã bị thay.
        if (before.dev !== after.dev || before.ino !== after.ino || after.size !== BigInt(catalog.byte_length)) throw archiveError();
        bytes = await handle.readFile();
      } finally { await handle.close(); }
      if (bytes.length !== catalog.byte_length || sha256(bytes) !== catalog.archive_sha256 ||
        bytes.at(-1) !== 10) throw archiveError();
      const rows = bytes.toString('utf8').slice(0, -1).split('\n').map(JSON.parse);
      if (rows.length !== catalog.row_count || !rows.every((row, i) => row.task_id === catalog.task_id &&
        isSafeId(row.step_id) && Number.isSafeInteger(row.rowid) && row.rowid > (rows[i - 1]?.rowid ?? 0))) throw archiveError();
      return rows;
    } catch (cause) { throw archiveError(cause); }
  }

  /**
   * Ghi các hàng thành JSONL, kiểm tra bản tạm rồi xác minh file archive cuối.
   * @param rows Hàng timeline của một task theo thứ tự DB.
   * @returns Catalog có tên file, SHA-256, số hàng và số byte.
   * @throws ERR_ARCHIVE_VERIFY_FAILED nếu file đã có nhưng không khớp dữ liệu cần lưu.
   */
  async function writeArchive(rows) {
    const bytes = Buffer.from(rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
    const hash = sha256(bytes);
    const catalog = { archive_id: hash, task_id: rows[0].task_id, archive_path: rows.at(-1).rowid + '-' + hash + '.jsonl',
      archive_sha256: hash, row_count: rows.length, byte_length: bytes.length };
    await fileSystem.mkdir(archiveDir, { recursive: true });
    const file = await archivePath(catalog.archive_path);
    try {
      await fileSystem.lstat(file);
      await verified(catalog);
      return catalog;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const temp = file + '.' + randomUUID() + '.tmp';
    let handle;
    let created = false;
    try {
      handle = await fileSystem.open(temp, 'wx', 0o600);
      created = true;
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = null;
      const check = await fileSystem.readFile(temp);
      if (!check.equals(bytes) || check.toString('utf8').split('\n').length !== rows.length + 1) throw archiveError();
      await fileSystem.rename(temp, file);
      created = false;
      await verified(catalog);
      return catalog;
    } finally {
      await handle?.close();
      if (created) await fileSystem.unlink(temp).catch(() => {});
    }
  }

  /**
   * Tạo hoặc tiếp tục một archive, rồi chỉ xóa timeline nếu file và hàng DB vẫn khớp.
   * @returns Số hàng đã lưu, số hàng đã xóa, trạng thái trì hoãn và ID archive.
   * @throws Lỗi đọc/ghi archive hoặc lỗi SQLite khác lỗi bận.
   */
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
      const wasAdded = withImmediateTransaction(db, () => db.prepare(`
        INSERT INTO janitor_archives (archive_id,task_id,archive_path,archive_sha256,row_count,byte_length,state,created_at_utc)
        VALUES (?,?,?,?,?,?,'READY',?) ON CONFLICT(archive_id) DO NOTHING
      `).run(catalog.archive_id, taskId, catalog.archive_path, catalog.archive_sha256, rows.length,
        catalog.byte_length, new Date(now()).toISOString()).changes);
      if (wasAdded) archivedRows = rows.length;
    }
    const rows = await verified(catalog);
    const prunedRows = withImmediateTransaction(db, () => {
      const entry = db.prepare('SELECT * FROM janitor_archives WHERE archive_id=?').get(catalog.archive_id);
      if (!['READY', 'PRUNED'].includes(entry?.state) || entry.task_id !== catalog.task_id ||
        entry.archive_path !== catalog.archive_path || entry.archive_sha256 !== catalog.archive_sha256 ||
        entry.row_count !== rows.length || entry.byte_length !== catalog.byte_length) return 0;
      // Đọc tệp diễn ra ngoài giao dịch. Nếu task hoặc hàng đã đổi trong lúc đó, giữ dữ liệu trong DB.
      if (!eligible(catalog.task_id) || !rows.every((row) => isDeepStrictEqual({ ...hot.get(row.step_id) }, row))) {
        if (entry.state === 'READY') {
          db.prepare("DELETE FROM janitor_archives WHERE archive_id=? AND state='READY'").run(catalog.archive_id);
        }
        return 0;
      }
      const del = db.prepare('DELETE FROM timeline_events WHERE step_id=?');
      // Xóa từng event chỉ sau khi archive đã xác minh và các hàng vẫn khớp dữ liệu trong DB.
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

  /**
   * Chạy một lượt janitor; các lời gọi đồng thời dùng chung Promise đang chạy.
   * @returns Promise chứa số hàng lưu, số hàng xóa và trạng thái trì hoãn.
   * @throws Promise bị từ chối với ERR_JANITOR_CLOSING ngay khi bắt đầu đóng.
   */
  function runOnce() {
    if (closed) return Promise.reject(createFileSystemError('ERR_JANITOR_CLOSING'));
    running ??= runBatch().catch((error) => {
      if (busy(error)) return { ...deferred };
      throw error;
    }).finally(() => { running = null; });
    return running;
  }

  /**
   * Đọc catalog đã prune của task từ DB kết nối được chọn.
   * @param taskId Task cần tra catalog.
   * @param [connection=db] Kết nối DB dùng để truy vấn.
   * @returns Các dòng catalog đã prune theo thứ tự lưu.
   * @throws ERR_INVALID_JANITOR_OPTIONS nếu taskId không an toàn.
   */
  function archiveCatalog(taskId, connection = db) {
    if (!isSafeId(taskId)) throw createFileSystemError('ERR_INVALID_JANITOR_OPTIONS');
    return connection.prepare("SELECT * FROM janitor_archives WHERE task_id=? AND state='PRUNED' ORDER BY rowid").all(taskId);
  }

  /**
   * Đọc các archive đã xác minh, giữ bản ghi trùng từ lần prune mới nhất và sắp theo rowid.
   * @param taskId Task cần khôi phục lịch sử.
   * @param [catalogs] Catalog cần đọc; mặc định lấy các archive đã prune của task.
   * @returns Các hàng timeline đã lưu trữ theo thứ tự ban đầu.
   * @throws ERR_ARCHIVE_VERIFY_FAILED nếu một archive không vượt qua kiểm tra.
   */
  async function readArchives({ taskId, catalogs = archiveCatalog(taskId) }) {
    const rows = new Map();
    // Gộp các catalog theo step_id và giữ hàng thuộc lần prune mới nhất.
    for (const catalog of catalogs) {
      const prunedAt = catalog.pruned_at_utc ?? '';
      // Đọc từng hàng đã xác minh hash; thay bản trùng chỉ khi catalog này được prune muộn hơn.
      for (const row of await verified(catalog)) {
        const current = rows.get(row.step_id);
        if (!current || prunedAt >= current.prunedAt) rows.set(row.step_id, { row, prunedAt });
      }
    }
    return Array.from(rows.values(), ({ row }) => row).sort((a, b) => a.rowid - b.rowid);
  }

  /**
   * Chờ lượt janitor hiện tại, checkpoint WAL rồi đóng kết nối DB.
   * @returns Promise hoàn tất sau khi DB được đóng.
   */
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
