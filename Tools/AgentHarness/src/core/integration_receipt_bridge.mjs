/**
 * Core đối chiếu biên lai Company với cây tệp đã tích hợp và lưu bằng chứng vào DB SQLite.
 * Lượt duyệt QA/CTO phải thuộc đúng bản đang xét và đến từ người ngoài nhóm tác giả.
 */
import fileSystem from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import filePath from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fenceOrchestrator, withImmediateTransaction } from '../models/harness_database.mjs';
import { writeFileAtomicallyOnSameVolume, createFileSystemError, inspectTreePath, isSafeId, isSafeRelativePath, isSha256, readFileStatusOrNullWhenMissing,
  isPathWithin, pathKey, readRegularFile, requirePhysicalDirectory, sha256, syncDirectory, windows } from './safe_file_system_operation.mjs';
import { hashProjectRoot } from './workspace_isolation.mjs';
import { readIntegrationJournal } from './rollback_journal.mjs';
import { verifyAcceptanceEvidencePacket } from './acceptance_evidence_gate.mjs';

/**
 * Chia sẻ một khóa liên tiến trình giữa Company CLI và các thao tác tích hợp của Harness.
 * @param projectRoot Gốc dự án đã được phân giải về thư mục vật lý.
 * @param action Thao tác cần chạy trong lúc đang giữ khóa.
 * @returns Kết quả của action sau khi action hoàn tất.
 * @throws ERR_INVALID_ARG_VALUE nếu gốc hoặc action không hợp lệ; ERR_COMPANY_WRITER_LOCK_UNAVAILABLE nếu khóa đã có chủ.
 */
export async function withProjectWriterLock(projectRoot, action) {
  if (typeof projectRoot !== 'string' || typeof action !== 'function') {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  const physicalProjectRoot = requirePhysicalDirectory(projectRoot);
  const lockRoot = windows ? physicalProjectRoot.toLowerCase() : physicalProjectRoot;
  const projectKey = sha256(lockRoot).slice(0, 32);
  // Giữ cả endpoint tương thích để phiên Portable cũ không ghi song song với bản hiện tại.
  const endpointPrefixes = ['do-an3-company-', 'agent-harness-company-'];
  const acquiredServers = [];

  try {
    // Lấy khóa cũ trước để mọi phiên hiện hành và phiên cũ tranh cùng một điểm.
    for (const prefix of endpointPrefixes) {
      const lockId = prefix + projectKey;
      const endpoint = process.platform === 'win32'
        ? '\\\\.\\pipe\\' + lockId
        : process.platform === 'linux' ? '\0' + lockId : filePath.join(os.tmpdir(), lockId + '.sock');
      const lockServer = net.createServer((socket) => socket.destroy());
      await new Promise((resolve, reject) => {
        const onError = () => reject(createFileSystemError('ERR_COMPANY_WRITER_LOCK_UNAVAILABLE'));
        lockServer.once('error', onError);
        lockServer.listen(endpoint, () => {
          lockServer.removeListener('error', onError);
          resolve();
        });
      });
      acquiredServers.push(lockServer);
    }
    return await action();
  } finally {
    // Nhả mọi khóa đã lấy, kể cả khi không thể mở endpoint thứ hai.
    for (const lockServer of acquiredServers.reverse()) {
      await new Promise((resolve) => lockServer.close(resolve));
    }
  }
}

/**
 * Tính hash dự án theo cùng quy tắc mà runtime dùng khi đăng ký gốc vật lý.
 * @param projectRoot Gốc dự án cần xác minh.
 * @returns SHA-256 của khóa đường dẫn vật lý.
 * @throws ERR_FS_UNSAFE_PATH nếu projectRoot không phải thư mục vật lý an toàn.
 */
export function hashPhysicalProjectRoot(projectRoot) {
  return hashProjectRoot(requirePhysicalDirectory(projectRoot));
}

/**
 * Chuẩn hóa danh mục tệp và từ chối đường dẫn trùng hoặc mục không hợp lệ.
 * @param entries Các mục gồm đường dẫn tương đối, quyền thực thi và SHA-256.
 * @returns Danh mục đã sắp theo đường dẫn.
 * @throws ERR_MERKLE_MANIFEST_INVALID nếu danh mục rỗng hoặc có mục sai.
 */
function normalizedManifest(entries) {
  // Tạo cùng một mã lỗi cho mọi danh mục không đạt hợp đồng.
  const invalid = () => createFileSystemError('ERR_MERKLE_MANIFEST_INVALID');
  if (!Array.isArray(entries) || !entries.length) throw invalid();
  const seen = new Set();
  return entries.map(({ relativePath, mode, sha256: digest } = {}) => {
    if (typeof relativePath !== 'string' || relativePath.includes('\\') || !isSafeRelativePath(relativePath) ||
      !['100644', '100755'].includes(mode) || !isSha256(digest) || seen.has(pathKey(relativePath))) throw invalid();
    seen.add(pathKey(relativePath));
    return { relativePath, mode, sha256: digest };
  }).sort((a, b) => Buffer.compare(Buffer.from(a.relativePath), Buffer.from(b.relativePath)));
}

/** Gộp mã băm của danh mục tệp thành một mã SHA-256 đại diện cho cả bản sửa (mã gốc Merkle). */
export function computeMerkleRevision(entries) {
  if (Array.isArray(entries) && entries.some((item) => !item || typeof item !== 'object')) {
    throw createFileSystemError('ERR_MERKLE_MANIFEST_INVALID');
  }
  /**
   * Băm các mảnh byte theo thứ tự, dùng dấu phân biệt nút lá và nút ghép.
   * @param prefix 0 cho nút lá, 1 cho nút ghép.
   * @param bytes Dữ liệu byte cần nối trước khi băm.
   * @returns SHA-256 dạng Buffer.
   */
  const hash = (prefix, ...bytes) => {
    const digest = createHash('sha256').update(Buffer.from([prefix]));
    // Nối từng Buffer theo đúng thứ tự để các phần của nút Merkle cùng tạo một mã băm.
    for (const item of bytes) digest.update(item);
    return digest.digest();
  };
  let nodes = normalizedManifest(entries).map(({ relativePath, mode, sha256: digest }) =>
    hash(0, Buffer.from(JSON.stringify([relativePath, mode, digest]))));
  // Gộp từng lớp mã băm cho đến khi còn một nút đại diện cho toàn bộ manifest.
  while (nodes.length > 1) {
    const layer = [];
    // Ghép các mã băm liền kề; nếu số nút lẻ, nút cuối được giữ nguyên ở nhánh dưới.
    for (let i = 0; i < nodes.length; i += 2) {
      const left = nodes[i];
      if (i + 1 < nodes.length) {
        layer.push(hash(1, left, nodes[i + 1]));
      } else {
        // Nút lẻ được giữ nguyên sang lớp kế tiếp để kết quả khớp trình đối chiếu biên lai.
        layer.push(left);
      }
    }
    nodes = layer;
  }
  return nodes[0].toString('hex');
}

/** Đọc các tệp theo tên khớp trên đĩa và trả danh mục có quyền thực thi cùng mã băm nội dung. */
export function readPhysicalManifest(root, relativePaths) {
  return normalizedManifest(relativePaths.map((relativePath) => {
    const found = inspectTreePath(root, relativePath);
    if (found.kind !== 'file' || found.path !== relativePath) throw createFileSystemError('ERR_MERKLE_MANIFEST_INVALID');
    const bytes = readRegularFile(found.target, found.stat);
    return { relativePath, mode: !windows && (found.stat.mode & 0o111n) !== 0n ? '100755' : '100644', sha256: sha256(bytes) };
  }));
}

/**
 * Tạo các hàm ghi bản ứng viên, ghi nhận tích hợp và kiểm tra lại biên lai.
 * @param options.receiptDir Thư mục lưu biên lai vật lý.
 * @param options.dataDir Thư mục dữ liệu vật lý được Harness cấu hình.
 * @param options.persistCompanyBinding Chỉ bật khi Harness ghi binding vào registry Company vật lý.
 * @param options.readCompanyReceipt Nguồn biên lai Company theo lane và nhánh.
 * @param options.readCandidateManifest Nguồn danh mục tệp của bản ứng viên.
 */
export function createIntegrationReceiptBridge({ db, receiptDir, dataDir, persistCompanyBinding = false,
  readCompanyReceipt, readCandidateManifest }) {
  if (persistCompanyBinding && (typeof dataDir !== 'string' || !filePath.isAbsolute(dataDir))) {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  const controlDataDirectory = persistCompanyBinding ? requirePhysicalDirectory(dataDir) : null;
  const lane = db.prepare('SELECT * FROM lanes WHERE lane_id=?');
  const task = db.prepare('SELECT * FROM tasks WHERE task_id=?');
  // Dùng khi biên lai Company không khớp bản ứng viên đã ghim.
  const mismatch = () => createFileSystemError('ERR_COMPANY_RECEIPT_MISMATCH');
  // Dùng khi lane đã tích hợp hoặc revision và lượt duyệt không còn hợp lệ.
  const invalidRevision = () => createFileSystemError('ERR_REVISION_MISMATCH_OR_MISSING_CTO');
  // Giữ lỗi gốc khi biên lai trên đĩa không khớp bằng chứng trong DB.
  const physicalMismatch = (cause) => createFileSystemError('ERR_PHYSICAL_RECEIPT_MISMATCH', {}, cause);
  const bindingMismatch = () => createFileSystemError('ERR_COMPANY_BINDING_MISMATCH');

  /**
   * Trả đường dẫn registry Company đã có trong cây dự án.
   * @param projectRoot Gốc dự án vật lý đã xác minh.
   * @param branch Đường dẫn Company branch được ghi trong cấu hình.
   * @returns Tệp registry cùng byte đã đọc để phát hiện thay đổi trước khi ghi.
   * @throws ERR_COMPANY_BINDING_MISMATCH nếu registry thiếu, sai loại hoặc không khớp branch.
   */
  function readCompanyRegistry(projectRoot, branch) {
    const relative = 'agents/branches/.control/merge/' + sha256(branch) + '.json';
    const found = inspectTreePath(projectRoot, relative);
    if (found.kind !== 'file' || found.path !== relative) throw bindingMismatch();
    const bytes = readRegularFile(found.target, found.stat);
    let state;
    try { state = JSON.parse(bytes.toString('utf8')); }
    catch (cause) { throw createFileSystemError('ERR_COMPANY_BINDING_MISMATCH', {}, cause); }
    if (state.version !== 1 || state.branch !== branch) throw bindingMismatch();
    return { relative, target: found.target, bytes, state };
  }

  /**
   * Ghi binding Harness vào cùng registry vật lý mà Company CLI dùng để đọc receipt.
   * @param projectRoot Gốc dự án vật lý của phiên Orchestrator.
   * @param binding Binding đầy đủ gồm lane, task, hai revision và manifest đã băm.
   * @throws ERR_COMPANY_BINDING_MISMATCH nếu ticket, branch hoặc registry đã đổi.
   */
  function persistBindingInCompanyRegistry(projectRoot, binding) {
    const current = readCompanyRegistry(projectRoot, binding.branch);
    const state = current.state;
    if (state.ticket !== binding.ticket || state.receipt || state.intent ||
      !Array.isArray(state.allowedFiles) ||
      binding.manifest.some((entry) => !state.allowedFiles.includes(entry.relativePath)) ||
      (state.harnessBindingRequired === true && !state.harnessBinding)) {
      throw bindingMismatch();
    }
    const previousBinding = state.harnessBinding;
    if (previousBinding && (previousBinding.laneId !== binding.laneId ||
      previousBinding.taskId !== binding.taskId || previousBinding.projectHash !== binding.projectHash)) {
      throw bindingMismatch();
    }

    state.harnessBinding = binding;
    state.harnessBindingRequired = true;
    const bytes = Buffer.from(JSON.stringify(state, null, 2) + '\n');
    writeFileAtomicallyOnSameVolume(current.target, bytes, {
      mode: 0o600,
      beforeCommit() {
        const latest = readCompanyRegistry(projectRoot, binding.branch);
        if (sha256(latest.bytes) !== sha256(current.bytes) || latest.state.ticket !== binding.ticket ||
          latest.state.receipt || latest.state.intent) throw bindingMismatch();
      },
    });
    syncDirectory(filePath.dirname(current.target));
  }

  /**
   * Xác nhận lane đã được điều phối và thuộc đúng dự án của phiên.
   * @param laneId Mã lane cần đối chiếu.
   * @param session Phiên điều phối đã qua kiểm tra fencing.
   * @returns Bản ghi lane, task và đường dẫn vật lý của dự án.
   * @throws Lỗi Harness nếu lane chưa tồn tại, chưa có số phiên điều phối hoặc sai dự án.
   */
  function scope(laneId, session) {
    if (!isSafeId(laneId)) throw createFileSystemError('ERR_INVALID_LANE_ID');
    const row = lane.get(laneId);
    if (!row) throw createFileSystemError('ERR_LANE_NOT_FOUND');
    if (row.dispatched_generation === null) throw createFileSystemError('ERR_LANE_NOT_PHYSICAL');
    const taskRow = task.get(row.task_id);
    let projectRoot;
    try { projectRoot = fileSystem.realpathSync.native(JSON.parse(taskRow.project_context_json).projectPath); }
    catch { throw createFileSystemError('ERR_PROJECT_MISMATCH'); }
    if (!isSafeId(taskRow.task_id) || hashProjectRoot(projectRoot) !== session.orchestrator_project_id) {
      throw createFileSystemError('ERR_PROJECT_MISMATCH');
    }
    return { row, taskRow, projectRoot };
  }

  /**
   * Ghi revision của bản ứng viên và thu hồi verdict thuộc revision cũ.
   * @param options Mã phiên, generation điều phối và lane cần ghi nhận.
   * @returns Revision Merkle của danh mục ứng viên.
   * @throws Lỗi Harness nếu phiên, lane hoặc worker đang chạy không hợp lệ.
   */
  function stageCandidate({ sessionId, orchestratorGeneration, laneId }) {
    return withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const { row, taskRow, projectRoot } = scope(laneId, session);
      if (row.status === 'INTEGRATED') throw invalidRevision();
      if (db.prepare("SELECT 1 FROM worker_runs WHERE lane_id=? AND state IN ('RESERVED','RUNNING','START_UNKNOWN')").get(laneId)) {
        throw createFileSystemError('ERR_LANE_ALREADY_RUNNING');
      }
      const source = readCandidateManifest({ laneId, lane: row, task: taskRow, projectRoot, projectId: session.orchestrator_project_id });
      const manifest = normalizedManifest(Array.isArray(source) ? source : source?.entries);
      const revision = computeMerkleRevision(manifest);
      const prior = JSON.parse(row.continuation_bundle_json ?? '{}');
      const configuredBinding = source?.binding ?? null;
      let binding = configuredBinding;
      if (persistCompanyBinding && configuredBinding) {
        if (!isSafeId(configuredBinding.ticket) || typeof configuredBinding.branch !== 'string' ||
          configuredBinding.branch.includes('\\') || !isSafeRelativePath(configuredBinding.branch) ||
          !isSha256(configuredBinding.companyRevision) || !isSafeId(row.lane_id) ||
          !isSafeId(taskRow.task_id) || hashProjectRoot(projectRoot) !== session.orchestrator_project_id ||
          isPathWithin(projectRoot, controlDataDirectory) || isPathWithin(controlDataDirectory, projectRoot)) {
          throw bindingMismatch();
        }
        binding = {
          bindingVersion: 1,
          projectRoot,
          projectHash: session.orchestrator_project_id,
          dataDir: controlDataDirectory,
          laneId: row.lane_id,
          taskId: taskRow.task_id,
          ticket: configuredBinding.ticket,
          branch: configuredBinding.branch,
          companyRevision: configuredBinding.companyRevision,
          candidateRevision: revision,
          merkleRevision: revision,
          manifest,
        };
        persistBindingInCompanyRegistry(projectRoot, binding);
      } else if (persistCompanyBinding && prior.physicalCandidate?.binding) {
        throw createFileSystemError('ERR_COMPANY_BINDING_REQUIRED');
      }
      db.prepare('UPDATE lanes SET candidate_revision=?, merkle_revision=?, continuation_bundle_json=?, updated_at=? WHERE lane_id=?')
        .run(revision, revision, JSON.stringify({ ...prior, physicalCandidate: { manifest, binding } }), new Date().toISOString(), laneId);
      db.prepare("UPDATE verdicts SET status='REVOKED_BY_DIFF' WHERE lane_id=? AND candidate_revision<>? AND status='VALID'")
        .run(laneId, revision);
      return { merkleRevision: revision };
    });
  }

  /**
   * Dừng tích hợp khi hai revision trong DB không khớp revision dự kiến.
   * @param row Bản ghi lane hiện tại.
   * @param expectedRevision SHA-256 mà lượt tích hợp yêu cầu.
   * @throws ERR_REVISION_MISMATCH_OR_MISSING_CTO nếu revision thiếu hoặc lệch.
   */
  function requireRevision(row, expectedRevision) {
    if (row.candidate_revision !== expectedRevision || row.merkle_revision !== expectedRevision || !isSha256(expectedRevision)) {
      throw invalidRevision();
    }
  }

  /**
   * Chọn người duyệt QA và CTO đúng revision, nằm ngoài nhóm tác giả.
   * @param row Bản ghi lane chứa author lineage.
   * @param taskRow Bản ghi task chứa các miền CTO bắt buộc.
   * @param receipt Biên lai Company chứa revision và các lượt duyệt.
   * @returns Người QA và danh sách người duyệt theo từng miền CTO.
   * @throws ERR_REVISION_MISMATCH_OR_MISSING_CTO nếu thiếu lượt duyệt hợp lệ.
   */
  function approvals(row, taskRow, receipt) {
    const lineage = new Set([...JSON.parse(row.author_lineage_json), ...(receipt.authorLineage ?? [])]
      .map((id) => String(id).toLowerCase()));
    const reviews = (Array.isArray(receipt.approvals) ? receipt.approvals : []).filter((review) =>
      review?.revision === receipt.revision && isSha256(review.evidenceSha256) &&
      isSafeId(review.actor) && !lineage.has(review.actor.toLowerCase()));
    const qa = reviews.find((review) => review.role === 'qa' && review.decision === 'PASS');
    const domains = JSON.parse(taskRow.required_cto_domains_json);
    const cto = domains.map((domain) => reviews.find((review) =>
      review.role === 'cto-' + domain && review.decision === 'APPROVE'));
    if (!qa || cto.some((review) => !review)) throw invalidRevision();
    return { qaActor: qa.actor, ctoApprovals: cto.map((review, index) => ({ domain: domains[index], actorId: review.actor })) };
  }

  /**
   * Đọc lại binding trong registry Company và cây ứng viên trước khi chấp nhận receipt.
   * @param options Binding, lane, task và gốc dự án đang được đối chiếu.
   * @throws ERR_COMPANY_RECEIPT_MISMATCH nếu registry hoặc workspace đã đổi sau khi stage.
   */
  function verifyPersistedBinding({ binding, row, taskRow, projectRoot, expectedRevision }) {
    if (binding.bindingVersion === undefined) return;
    if (binding.bindingVersion !== 1 || !isSafeId(binding.laneId) || !isSafeId(binding.taskId) ||
      binding.laneId !== row.lane_id || binding.taskId !== taskRow.task_id ||
      binding.projectRoot !== projectRoot || binding.projectHash !== hashProjectRoot(projectRoot) ||
      binding.candidateRevision !== expectedRevision || binding.merkleRevision !== expectedRevision ||
      typeof binding.dataDir !== 'string' || !filePath.isAbsolute(binding.dataDir) ||
      !Array.isArray(binding.manifest) || !isDeepStrictEqual(binding.manifest,
        normalizedManifest(binding.manifest))) throw mismatch();

    let physicalDataDirectory;
    let physicalLaneDirectory;
    try {
      physicalDataDirectory = requirePhysicalDirectory(binding.dataDir);
      physicalLaneDirectory = requirePhysicalDirectory(filePath.join(physicalDataDirectory, 'projects',
        binding.projectHash, 'workspaces', binding.laneId, 'tree'));
    } catch (cause) { throw createFileSystemError('ERR_COMPANY_RECEIPT_MISMATCH', {}, cause); }
    if (physicalDataDirectory !== binding.dataDir || isPathWithin(projectRoot, physicalDataDirectory) ||
      isPathWithin(physicalDataDirectory, projectRoot)) throw mismatch();

    const currentManifest = readPhysicalManifest(physicalLaneDirectory,
      binding.manifest.map((entry) => entry.relativePath));
    if (!isDeepStrictEqual(currentManifest, binding.manifest)) throw mismatch();

    const registry = readCompanyRegistry(projectRoot, binding.branch);
    if (registry.state.harnessBindingRequired !== true ||
      !isDeepStrictEqual(registry.state.harnessBinding, binding)) throw mismatch();
    return registry;
  }

  /** Đọc registry Company trên đĩa nếu tồn tại để đối chiếu danh sách tiêu chí AC gốc (không chỉ tin trường tự khai trong receipt). */
  function readOptionalCompanyRegistry(projectRoot, branch) {
    const relative = 'agents/branches/.control/merge/' + sha256(branch) + '.json';
    const found = inspectTreePath(projectRoot, relative);
    if (found.kind === 'absent') return null;
    return readCompanyRegistry(projectRoot, branch);
  }

  /** Xác minh receipt M4 trỏ đúng WAL đã áp và snapshot ngoài vùng dữ liệu dự án.
   * @param options Receipt Company, binding, manifest và scope của lane.
   * @returns Integration record đã được đối chiếu với WAL cùng snapshot.
   * @throws ERR_COMPANY_RECEIPT_MISMATCH nếu revision, path, WAL hoặc snapshot lệch.
   */
  function verifyGuardedCompanyIntegration({ integration, receipt, binding, manifest, projectRoot, row, taskRow }) {
    const fields = ['projectRoot', 'projectHash', 'dataDir', 'laneId', 'taskId', 'ticket', 'branch',
      'companyRevision', 'candidateRevision', 'merkleRevision'];
    const stableBinding = Object.fromEntries(fields.map((field) => [field, binding[field]]));
    const receiptBinding = Object.fromEntries(fields.map((field) => [field, integration?.[field]]));
    const runId = integration?.runId;
    if (!isSafeId(runId) || !isDeepStrictEqual(receiptBinding, stableBinding) ||
      stableBinding.projectRoot !== projectRoot || stableBinding.projectHash !== hashProjectRoot(projectRoot) ||
      stableBinding.laneId !== row.lane_id || stableBinding.taskId !== taskRow.task_id ||
      stableBinding.candidateRevision !== row.merkle_revision || stableBinding.merkleRevision !== row.merkle_revision ||
      stableBinding.companyRevision !== receipt.revision || stableBinding.ticket !== receipt.ticket ||
      stableBinding.branch !== receipt.branch) throw mismatch();

    let physicalDataDirectory;
    let runDirectory;
    try {
      physicalDataDirectory = requirePhysicalDirectory(binding.dataDir);
      runDirectory = requirePhysicalDirectory(filePath.join(physicalDataDirectory, 'projects', binding.projectHash,
        'rollback', runId));
    } catch (cause) { throw createFileSystemError('ERR_COMPANY_RECEIPT_MISMATCH', {}, cause); }
    if (physicalDataDirectory !== binding.dataDir || isPathWithin(projectRoot, runDirectory) ||
      isPathWithin(runDirectory, projectRoot)) throw mismatch();

    const expectedJournalPath = filePath.join(runDirectory, 'journal.jsonl');
    const expectedEvidencePath = filePath.join(runDirectory, 'company-apply-evidence.json');
    if (integration.journalPath !== expectedJournalPath || integration.evidencePath !== expectedEvidencePath ||
      !isSha256(integration.evidenceSha256)) throw mismatch();

    let journal;
    try {
      journal = readIntegrationJournal({ dataDir: binding.dataDir, projectHash: binding.projectHash,
        runId, mainDir: projectRoot });
    } catch (cause) { throw createFileSystemError('ERR_COMPANY_RECEIPT_MISMATCH', {}, cause); }
    if (!journal || journal.journalPath !== expectedJournalPath || journal.fileMutationProtocol !== 'm4-file-v1' ||
      journal.pending || journal.rolledBack || journal.hasIncompleteTail || !journal.applyPrefix ||
      !isDeepStrictEqual(journal.applyPrefix, integration.applyPrefix) ||
      !journal.records.some((entry) => entry.type === 'RUN_COMPLETED') ||
      journal.records.some((entry) => entry.type.startsWith('ROLLBACK_') ||
        entry.type === 'CONFLICT_LATE_DRIFT')) throw mismatch();

    const approvedByPath = new Map(receipt.files.map((entry) => [entry.file, entry.sha256]));
    const preparedByPath = new Map(journal.records.filter((entry) => entry.type === 'PREPARING')
      .map((entry) => [entry.path, entry]));
    const appliedByPath = new Map(journal.records.filter((entry) => entry.type === 'APPLIED')
      .map((entry) => [entry.path, entry]));
    // WAL phải có đúng một bước ghi cho mỗi mục đã được Company duyệt.
    if (approvedByPath.size !== receipt.files.length || preparedByPath.size !== approvedByPath.size ||
      appliedByPath.size !== approvedByPath.size) throw mismatch();
    for (const [relativePath, digest] of approvedByPath) {
      const prepared = preparedByPath.get(relativePath);
      const appliedEntry = appliedByPath.get(relativePath);
      if (!prepared || !appliedEntry || prepared.action !== 'APPLY_WRITE' ||
        prepared.intended?.rawSha256 !== digest || appliedEntry.postimageSha256 !== digest ||
        prepared.stepIndex !== appliedEntry.stepIndex) throw mismatch();
    }

    const evidenceFile = inspectTreePath(runDirectory, 'company-apply-evidence.json');
    if (evidenceFile.kind !== 'file' || evidenceFile.path !== 'company-apply-evidence.json') throw mismatch();
    const evidenceBytes = readRegularFile(evidenceFile.target, evidenceFile.stat);
    if (sha256(evidenceBytes) !== integration.evidenceSha256) throw mismatch();
    let evidence;
    try { evidence = JSON.parse(evidenceBytes.toString('utf8')); }
    catch { throw mismatch(); }
    const evidenceBinding = Object.fromEntries(fields.map((field) => [field, evidence.binding?.[field]]));
    const expectedApproved = receipt.files.map((entry) => ({ file: entry.file, sha256: entry.sha256 }));
    const evidencePostByPath = new Map(Array.isArray(evidence.postManifest)
      ? evidence.postManifest.map((entry) => [entry.relativePath, entry]) : []);
    if (evidence?.version !== 1 || evidence.runId !== runId || evidence.journalPath !== expectedJournalPath ||
      !isDeepStrictEqual(evidenceBinding, stableBinding) || !isDeepStrictEqual(evidence.applyPrefix, journal.applyPrefix) ||
      !isDeepStrictEqual(evidence.approvedManifest, expectedApproved) ||
      !Array.isArray(evidence.preimages) || !Array.isArray(evidence.postimages) ||
      evidence.postimages.length !== approvedByPath.size || evidencePostByPath.size !== manifest.length ||
      manifest.some((entry) => !isDeepStrictEqual(evidencePostByPath.get(entry.relativePath), entry))) throw mismatch();

    const expectedPreimages = journal.records.filter((entry) => entry.type === 'PREPARING').map((entry) => ({
      file: entry.path, path: entry.preimagePath, sha256: entry.preimageSha256,
    }));
    if (!isDeepStrictEqual(evidence.preimages, expectedPreimages)) throw mismatch();
    // Đọc lại byte preimage và postimage từ thư mục WAL, không tin metadata riêng lẻ trong receipt.
    for (const preimage of expectedPreimages) {
      if (preimage.path === null) {
        if (preimage.sha256 !== null) throw mismatch();
        continue;
      }
      const found = inspectTreePath(runDirectory, preimage.path);
      if (found.kind !== 'file' || found.path !== preimage.path ||
        sha256(readRegularFile(found.target, found.stat)) !== preimage.sha256) throw mismatch();
    }
    const seenPostimages = new Set();
    for (const [index, postimage] of evidence.postimages.entries()) {
      if (!postimage || !approvedByPath.has(postimage.file) ||
        postimage.sha256 !== approvedByPath.get(postimage.file) || !isSafeRelativePath(postimage.path) ||
        postimage.path !== 'postimages/' + String(index + 1).padStart(6, '0') + '.bin' ||
        seenPostimages.has(postimage.file)) throw mismatch();
      const found = inspectTreePath(runDirectory, postimage.path);
      if (found.kind !== 'file' || found.path !== postimage.path ||
        sha256(readRegularFile(found.target, found.stat)) !== postimage.sha256) throw mismatch();
      seenPostimages.add(postimage.file);
    }
    if (seenPostimages.size !== approvedByPath.size) throw mismatch();
    return integration;
  }

  /**
   * Đối chiếu biên lai Company với ứng viên, người duyệt và tệp đã áp dụng.
   * @param options Lane, task, gốc dự án và revision đang được kiểm tra.
   * @returns Bằng chứng gồm manifest, revision, thời điểm, ticket, nhánh và người duyệt.
   * @throws Lỗi biên lai hoặc revision nếu bất kỳ phần đối chiếu nào lệch.
   */
  function companyProof({ row, taskRow, projectRoot, expectedRevision }) {
    const candidate = JSON.parse(row.continuation_bundle_json ?? '{}').physicalCandidate;
    const binding = candidate?.binding;
    if (!binding || !isSafeId(binding.ticket) || !isSafeRelativePath(binding.branch) || !isSha256(binding.companyRevision) ||
      computeMerkleRevision(candidate.manifest) !== expectedRevision) throw mismatch();
    const authoritativeRegistry = verifyPersistedBinding({ binding, row, taskRow, projectRoot, expectedRevision })
      ?? readOptionalCompanyRegistry(projectRoot, binding.branch);
    const receipt = readCompanyReceipt({ laneId: row.lane_id, binding, task: taskRow, projectRoot });
    const at = receipt?.at ?? receipt?.integratedAt;
    if (!receipt || receipt.ticket !== binding.ticket || receipt.branch !== binding.branch ||
      receipt.revision !== binding.companyRevision || !Array.isArray(receipt.files) ||
      !Number.isFinite(Date.parse(at))) throw mismatch();
    const approvedReviewers = approvals(row, taskRow, receipt);
    const registryRequiredCriteria = Array.isArray(authoritativeRegistry?.state?.requiredAcceptanceCriteria)
      ? authoritativeRegistry.state.requiredAcceptanceCriteria
      : [];
    const receiptRequiredCriteria = Array.isArray(receipt.requiredAcceptanceCriteria)
      ? receipt.requiredAcceptanceCriteria
      : [];
    if (registryRequiredCriteria.length > 0 && !isDeepStrictEqual(receiptRequiredCriteria, registryRequiredCriteria)) {
      throw mismatch();
    }
    const effectiveRequiredCriteria = registryRequiredCriteria.length > 0
      ? registryRequiredCriteria
      : receiptRequiredCriteria;
    if (effectiveRequiredCriteria.length === 0) {
      throw createFileSystemError(
        'ERR_COMPANY_RECEIPT_MISMATCH',
        {},
        createFileSystemError('ERROR_ACCEPTANCE_CRITERIA_REQUIRED'),
      );
    }
    try {
      verifyAcceptanceEvidencePacket({
        requiredAcceptanceCriteria: effectiveRequiredCriteria,
        expectedCandidateRevision: receipt.revision,
        packet: receipt.acceptanceEvidence ?? null,
      });
    } catch (cause) {
      throw createFileSystemError('ERR_COMPANY_RECEIPT_MISMATCH', {}, cause);
    }
    const manifest = candidate.manifest;
    const expectedFiles = new Map(manifest.map((item) => [item.relativePath, item.sha256]));
    if (receipt.files.length !== expectedFiles.size) throw mismatch();
    const hasInvalidFile = receipt.files.some((item) => {
      if (!item || !isSha256(item.sha256) || expectedFiles.get(item.file) !== item.sha256) return true;
      // Bỏ mục đã khớp khỏi bảng để lần kế tiếp gặp cùng đường dẫn sẽ bị từ chối.
      return !expectedFiles.delete(item.file);
    });
    if (hasInvalidFile) throw mismatch();
    let applied;
    try { applied = readPhysicalManifest(projectRoot, manifest.map((item) => item.relativePath)); }
    catch { throw mismatch(); }
    if (!isDeepStrictEqual(applied, manifest)) throw mismatch();
    let integrationProof = null;
    if (binding.bindingVersion === 1) {
      integrationProof = verifyGuardedCompanyIntegration({ integration: receipt.integration, receipt, binding,
        manifest, projectRoot, row, taskRow });
    } else if (receipt.integration !== undefined) {
      throw mismatch();
    }
    return { manifest, companyRevision: binding.companyRevision, ticket: binding.ticket, branch: binding.branch,
      integratedAt: new Date(Date.parse(at)).toISOString(), ...approvedReviewers,
      ...(Array.isArray(authoritativeRegistry?.state?.producedContracts)
        ? { producedContracts: authoritativeRegistry.state.producedContracts } : {}),
      ...(integrationProof === null ? {} : { integration: integrationProof }) };
  }

  // Tạo tên biên lai ổn định theo lane và revision Merkle.
  function receiptPath(laneId, revision) {
    return laneId + '-' + revision + '.json';
  }

  /**
   * Đọc biên lai sau khi xác nhận tệp nằm đúng thư mục và khớp tên yêu cầu.
   * @param relative Tên biên lai tương đối trong thư mục vật lý.
   * @returns Nội dung tệp biên lai dưới dạng Buffer.
   * @throws ERR_PHYSICAL_RECEIPT_MISMATCH nếu đường dẫn không trỏ đúng tệp.
   */
  function readReceiptFile(relative) {
    const root = requirePhysicalDirectory(receiptDir);
    const found = inspectTreePath(root, relative);
    if (found.kind !== 'file' || found.path !== relative) throw physicalMismatch();
    return readRegularFile(found.target, found.stat);
  }

  /** Xác minh lại định danh WAL và tiền tố áp dụng của receipt đã lưu.
   * @param receipt Receipt vật lý đã khớp bản lưu SQLite.
   * @param row Lane đã tích hợp, chứa task và candidate revision.
   * @throws ERR_PHYSICAL_RECEIPT_MISMATCH nếu WAL hoặc bằng chứng ngoài dự án đã đổi.
   */
  function verifyStoredIntegrationProof(receipt, row, { allowRollbackRecovery = false } = {}) {
    const integration = receipt.integration;
    if (!integration) return;
    let taskRow;
    let projectRoot;
    try {
      taskRow = task.get(row.task_id);
      projectRoot = fileSystem.realpathSync.native(JSON.parse(taskRow.project_context_json).projectPath);
    } catch (cause) { throw physicalMismatch(cause); }
    const fields = ['projectRoot', 'projectHash', 'dataDir', 'laneId', 'taskId', 'ticket', 'branch',
      'companyRevision', 'candidateRevision', 'merkleRevision'];
    const stable = Object.fromEntries(fields.map((field) => [field, integration[field]]));
    if (stable.projectRoot !== projectRoot || stable.projectHash !== hashProjectRoot(projectRoot) ||
      stable.laneId !== row.lane_id || stable.taskId !== taskRow.task_id ||
      stable.candidateRevision !== row.merkle_revision || stable.merkleRevision !== row.merkle_revision ||
      stable.companyRevision !== receipt.companyRevision || stable.ticket !== receipt.ticket ||
      stable.branch !== receipt.branch || !isSafeId(integration.runId) ||
      typeof stable.dataDir !== 'string' || !filePath.isAbsolute(stable.dataDir)) throw physicalMismatch();

    let physicalDataDirectory;
    let runDirectory;
    try {
      physicalDataDirectory = requirePhysicalDirectory(stable.dataDir);
      runDirectory = requirePhysicalDirectory(filePath.join(physicalDataDirectory, 'projects', stable.projectHash,
        'rollback', integration.runId));
    } catch (cause) { throw physicalMismatch(cause); }
    if (physicalDataDirectory !== stable.dataDir || isPathWithin(projectRoot, runDirectory) ||
      isPathWithin(runDirectory, projectRoot) || integration.journalPath !== filePath.join(runDirectory, 'journal.jsonl') ||
      integration.evidencePath !== filePath.join(runDirectory, 'company-apply-evidence.json') ||
      !isSha256(integration.evidenceSha256)) throw physicalMismatch();

    let journal;
    try {
      journal = readIntegrationJournal({ dataDir: stable.dataDir, projectHash: stable.projectHash,
        runId: integration.runId, mainDir: projectRoot });
    } catch (cause) { throw physicalMismatch(cause); }
    if (!journal || journal.journalPath !== integration.journalPath || journal.fileMutationProtocol !== 'm4-file-v1' ||
      (!allowRollbackRecovery && (journal.hasIncompleteTail || journal.rolledBack || journal.pending ||
        journal.records.some((entry) => entry.type.startsWith('ROLLBACK_')))) || !journal.applyPrefix ||
      journal.applyPrefix.byteLength > journal.validByteLength ||
      !isDeepStrictEqual(journal.applyPrefix, integration.applyPrefix) ||
      !journal.records.some((entry) => entry.type === 'RUN_COMPLETED')) throw physicalMismatch();

    const expected = new Map(receipt.manifest.map((entry) => [entry.relativePath, entry.sha256]));
    const preparing = new Map(journal.records.filter((entry) => entry.type === 'PREPARING')
      .map((entry) => [entry.path, entry]));
    const applied = new Map(journal.records.filter((entry) => entry.type === 'APPLIED')
      .map((entry) => [entry.path, entry]));
    if (expected.size !== receipt.manifest.length || preparing.size !== expected.size || applied.size !== expected.size ||
      journal.records.some((entry) => entry.type === 'CONFLICT_LATE_DRIFT')) throw physicalMismatch();
    for (const [relativePath, digest] of expected) {
      const prepareRecord = preparing.get(relativePath);
      const appliedRecord = applied.get(relativePath);
      if (!prepareRecord || !appliedRecord || prepareRecord.action !== 'APPLY_WRITE' ||
        prepareRecord.intended?.rawSha256 !== digest || appliedRecord.postimageSha256 !== digest ||
        prepareRecord.stepIndex !== appliedRecord.stepIndex) throw physicalMismatch();
    }

    const evidence = inspectTreePath(runDirectory, 'company-apply-evidence.json');
    if (evidence.kind !== 'file' || evidence.path !== 'company-apply-evidence.json' ||
      sha256(readRegularFile(evidence.target, evidence.stat)) !== integration.evidenceSha256) throw physicalMismatch();
  }

  /**
   * Xác minh biên lai trong DB khớp tệp trên đĩa và revision đã tích hợp.
   * @param options Mã lane cần kiểm tra.
   * @returns Biên lai đã lưu kèm SHA-256 của tệp vật lý.
   * @throws Lỗi lane hoặc ERR_PHYSICAL_RECEIPT_MISMATCH nếu bằng chứng lệch.
   */
  function verifyReceipt({ laneId, allowRollbackRecovery = false }) {
    if (!isSafeId(laneId)) throw createFileSystemError('ERR_INVALID_LANE_ID');
    if (typeof allowRollbackRecovery !== 'boolean') throw createFileSystemError('ERR_INVALID_ARG_VALUE');
    const row = lane.get(laneId);
    if (!row) throw createFileSystemError('ERR_LANE_NOT_FOUND');
    try {
      const relative = receiptPath(laneId, row.merkle_revision);
      if (row.dispatched_generation === null || row.status !== 'INTEGRATED' || !isSha256(row.merkle_revision) ||
        row.merkle_revision !== row.candidate_revision || row.physical_receipt_path !== relative ||
        !isSha256(row.physical_receipt_sha256)) throw physicalMismatch();
      const bytes = readReceiptFile(relative);
      const receipt = JSON.parse(bytes.toString('utf8'));
      const stored = JSON.parse(row.integrated_receipt_json);
      if (sha256(bytes) !== row.physical_receipt_sha256 || !isDeepStrictEqual(receipt, stored) ||
        receipt.laneId !== laneId || receipt.taskId !== row.task_id || receipt.merkleRevision !== row.merkle_revision ||
        receipt.physicalReceiptPath !== relative || !isSha256(receipt.companyRevision) ||
        computeMerkleRevision(receipt.manifest) !== row.merkle_revision) throw physicalMismatch();
      verifyStoredIntegrationProof(receipt, row, { allowRollbackRecovery });
      return { ...receipt, physicalReceiptSha256: row.physical_receipt_sha256 };
    } catch (cause) { throw physicalMismatch(cause); }
  }

  /** Kiểm phiên bản schema để trình đọc cũ vẫn xử lý được biên lai hiện hữu. */
  function hasDependencyTables() {
    return db.prepare(`
      SELECT count(*) AS count FROM sqlite_schema
      WHERE type = 'table' AND name IN ('lane_dependency_edges', 'lane_resume_intents')
    `).get().count === 2;
  }

  /** Đóng cạnh khớp biên lai và tạo intent khi tất cả điều kiện của consumer đã đạt. */
  function satisfyDependencies(projectId, receipt, digest) {
    if (!hasDependencyTables() || !receipt.integration) return;
    const waitingEdges = db.prepare(`
      SELECT * FROM lane_dependency_edges WHERE project_id = ? AND producer_lane_id = ? AND status = 'WAITING'
    `).all(projectId, receipt.laneId);
    const updateEdge = db.prepare(`
      UPDATE lane_dependency_edges SET status = 'SATISFIED', satisfied_receipt_sha256 = ?, updated_at_utc = ?
      WHERE edge_id = ? AND status = 'WAITING'
    `);
    const affectedConsumers = new Set();
    const timestamp = new Date().toISOString();
    // Đối chiếu revision vật lý và bằng chứng digest từ hợp đồng đã gắn với Company.
    for (const edge of waitingEdges) {
      if (edge.required_producer_revision &&
          edge.required_producer_revision.toLowerCase() !== receipt.merkleRevision.toLowerCase()) continue;
      if (edge.contract_identifier || edge.required_contract_revision || edge.required_contract_digest) {
        const contractMatches = receipt.producedContracts?.some((contract) =>
          (!edge.contract_identifier || contract.contractIdentifier === edge.contract_identifier) &&
          (!edge.required_contract_revision || contract.contractRevision === edge.required_contract_revision) &&
          (!edge.required_contract_digest || (isSha256(contract.contractDigest) &&
            contract.contractDigest.toLowerCase() === edge.required_contract_digest.toLowerCase())));
        const publishedFile = !edge.required_contract_revision && edge.contract_identifier && edge.required_contract_digest &&
          receipt.manifest.some((entry) => entry.relativePath === edge.contract_identifier &&
            entry.sha256.toLowerCase() === edge.required_contract_digest.toLowerCase());
        if (!contractMatches && !publishedFile) continue;
      }
      updateEdge.run(digest, timestamp, edge.edge_id);
      affectedConsumers.add(edge.consumer_lane_id);
    }
    const remaining = db.prepare(`
      SELECT 1 FROM lane_dependency_edges
      WHERE project_id = ? AND consumer_lane_id = ? AND status <> 'SATISFIED' LIMIT 1
    `);
    const insertIntent = db.prepare(`
      INSERT OR IGNORE INTO lane_resume_intents (intent_id, project_id, task_id, lane_id,
        checkpoint_revision, grant_id, deterministic_request_id, status, created_at_utc, updated_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)
    `);
    // Lấy checkpoint từ lane đang đợi. Không cấp intent nếu checkpoint hoặc grant đã thiếu.
    for (const consumerId of affectedConsumers) {
      if (remaining.get(projectId, consumerId)) continue;
      const consumer = lane.get(consumerId);
      if (!consumer || consumer.status !== 'WAIT_DEPENDENCY') continue;
      const bundle = JSON.parse(consumer.continuation_bundle_json ?? '{}');
      const checkpointRevision = bundle.checkpointRevision ?? bundle.checkpoint?.revision;
      const grantId = bundle.grantId ?? bundle.checkpoint?.grantId;
      const grant = isSafeId(grantId) && db.prepare('SELECT 1 FROM assignment_grants WHERE task_id = ? AND grant_id = ?')
        .get(consumer.task_id, grantId);
      if (typeof checkpointRevision !== 'string' || !checkpointRevision.trim() || !grant) continue;
      const requestIdentifier = sha256(JSON.stringify([projectId, consumerId, checkpointRevision, grantId]));
      insertIntent.run(requestIdentifier, projectId, consumer.task_id, consumerId, checkpointRevision, grantId,
        requestIdentifier, timestamp, timestamp);
    }
  }

  /** Vô hiệu các cạnh dựa trên producer đã rollback và chặn intent chưa được khởi chạy. */
  function invalidateDependentLanesOnRollback(laneId, reason) {
    if (!isSafeId(laneId)) throw createFileSystemError('ERR_INVALID_LANE_ID');
    if (!hasDependencyTables()) return { invalidatedEdges: 0, cancelledIntents: 0 };
    return withImmediateTransaction(db, () => {
      const producer = lane.get(laneId);
      if (!producer) throw createFileSystemError('ERR_LANE_NOT_FOUND');
      const projectRoot = fileSystem.realpathSync.native(JSON.parse(task.get(producer.task_id).project_context_json).projectPath);
      const projectId = hashProjectRoot(projectRoot);
      const timestamp = new Date().toISOString();
      const consumers = db.prepare(`
        UPDATE lane_dependency_edges SET status = CASE WHEN status = 'SATISFIED' THEN 'STALE' ELSE 'INVALIDATED' END,
          updated_at_utc = ?
        WHERE project_id = ? AND producer_lane_id = ? AND status IN ('SATISFIED', 'WAITING')
        RETURNING consumer_lane_id
      `).all(timestamp, projectId, laneId);
      const cancel = db.prepare(`
        UPDATE lane_resume_intents SET status = CASE WHEN status = 'PENDING' THEN 'CANCELLED' ELSE 'STALE' END,
          updated_at_utc = ?
        WHERE project_id = ? AND lane_id = ? AND status IN ('PENDING', 'CLAIMED')
      `);
      let cancelledIntents = 0;
      // Các lane không dùng producer này giữ nguyên quyền tiếp tục.
      for (const consumerId of new Set(consumers.map((entry) => entry.consumer_lane_id))) {
        const changes = cancel.run(timestamp, projectId, consumerId).changes;
        if (changes > 0) {
          cancelledIntents += changes;
          db.prepare("UPDATE lanes SET status = 'WAIT_DEPENDENCY', updated_at = ? WHERE lane_id = ? AND status = 'OPEN'")
            .run(timestamp, consumerId);
        }
      }
      return { invalidatedEdges: consumers.length, cancelledIntents, reason };
    });
  }

  /**
   * Ghi biên lai vật lý rồi chốt tích hợp trong DB sau khi kiểm tra lại bằng chứng.
   * @param options Phiên, generation, lane và revision ứng viên cần tích hợp.
   * @returns Biên lai tích hợp kèm SHA-256 của tệp đã ghi.
   * @throws Lỗi Harness nếu phiên, revision, biên lai hoặc tệp vật lý không hợp lệ.
   */
  function recordIntegration({ sessionId, orchestratorGeneration, laneId, expectedRevision }) {
    const initial = withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const scoped = scope(laneId, session);
      requireRevision(scoped.row, expectedRevision);
      return scoped;
    });
    const proof = companyProof({ ...initial, expectedRevision });
    if (initial.row.status === 'INTEGRATED') return verifyReceipt({ laneId });
    const physicalReceiptPath = receiptPath(laneId, expectedRevision);
    const envelope = {
      receiptId: sha256(laneId + ':' + expectedRevision), taskId: initial.row.task_id, laneId,
      merkleRevision: expectedRevision, ...proof, physicalReceiptPath,
    };
    const bytes = Buffer.from(JSON.stringify(envelope) + '\n');
    const digest = sha256(bytes);
    fileSystem.mkdirSync(receiptDir, { recursive: true });
    const root = requirePhysicalDirectory(receiptDir);
    const file = filePath.join(root, physicalReceiptPath);
    if (!readFileStatusOrNullWhenMissing(file)) {
      writeFileAtomicallyOnSameVolume(file, bytes, {
        /** Kiểm tra trước khi đổi tên. Dừng nếu lần kiểm tra này thấy biên lai đã xuất hiện. */
        beforeCommit() {
          if (readFileStatusOrNullWhenMissing(file)) throw physicalMismatch();
        }
      });
      syncDirectory(root);
    }
    if (!readReceiptFile(physicalReceiptPath).equals(bytes)) throw physicalMismatch();
    return withImmediateTransaction(db, () => {
      // Khi quay lại DB sau lúc ghi tệp, kiểm tra quyền điều phối, bản ứng viên và biên lai một lần nữa.
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const checked = scope(laneId, session);
      requireRevision(checked.row, expectedRevision);
      if (!isDeepStrictEqual(companyProof({ ...checked, expectedRevision }), proof)) throw mismatch();
      if (checked.row.status === 'INTEGRATED') return verifyReceipt({ laneId });
      if (!readReceiptFile(physicalReceiptPath).equals(bytes)) throw physicalMismatch();
      db.prepare("UPDATE lanes SET integrated_receipt_json=?, physical_receipt_path=?, physical_receipt_sha256=?, status='INTEGRATED', updated_at=? WHERE lane_id=?")
        .run(JSON.stringify(envelope), physicalReceiptPath, digest, proof.integratedAt, laneId);
      if (!db.prepare("SELECT 1 FROM lanes WHERE task_id=? AND status<>'INTEGRATED'").get(checked.row.task_id)) {
        db.prepare("UPDATE tasks SET status='INTEGRATED' WHERE task_id=?").run(checked.row.task_id);
      }
      satisfyDependencies(hashProjectRoot(checked.projectRoot), envelope, digest);
      return { ...envelope, physicalReceiptSha256: digest };
    });
  }

  return { stageCandidate, recordIntegration, verifyReceipt, invalidateDependentLanesOnRollback };
}
