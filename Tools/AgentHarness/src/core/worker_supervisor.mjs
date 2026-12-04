/**
 * Core mở Worker CLI trong workspace riêng sau khi kiểm phân công và quyền điều phối.
 * SQLite giữ lượt đã đặt chỗ và trạng thái tiến trình để chặn chạy trùng lane, kể cả khi Harness mở lại.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fenceOrchestrator, withImmediateTransaction } from '../models/harness_database.mjs';
import { createFileSystemError, isPathWithin, isSafeId, pathKey, sha256 } from './safe_file_system_operation.mjs';
import { isModelId, nativeExecutable, resolveDispatchFastMode, validateSlotWithPolicy } from './model_policy.mjs';
import { isWorkspaceCompatibleForQuota, latestPhysicalUsage } from './usage_probes.mjs';
import { readLaneOwnerBlock } from './steering_router.mjs';
import { hashProjectRoot } from './workspace_isolation.mjs';
import { assertNoAntigravityWindowsFallback, resolveAccountProfileTransport,
  selectAntigravityWindowsSubsystemUsage } from './antigravity_windows_subsystem_transport.mjs';
import { assertComplianceAllowed, evaluateComplianceOperation, evaluateDataBoundaryPolicy,
  isRunnableAccountComplianceStatus } from './provider_compliance_gate.mjs';

const GLOBAL_ACCOUNT_POOL_PROJECT_SENTINEL = 'global-account-pool';

const routingMode = 'live_usage_dynamic';
const live = ['RESERVED', 'RUNNING', 'START_UNKNOWN'];
const routeKeys = ['sessionId', 'orchestratorGeneration', 'requestId', 'taskId', 'laneId', 'grantId', 'role', 'model', 'effort', 'profileId'];
/** Chuyển hàng lượt Worker trong SQLite thành dữ liệu gửi cho controller và View. */
const view = (row) => ({
  runId: row.run_id, projectId: row.project_id, taskId: row.task_id, laneId: row.lane_id, grantId: row.grant_id,
  profileId: row.profile_id, launchGeneration: row.launch_generation, requestId: row.request_id, state: row.state,
  pid: row.pid, processStartMs: row.process_start_ms, exitCode: row.exit_code, exitSignal: row.exit_signal,
  effectiveFastMode: Boolean(row.effective_fast_mode), evaluatedAtUtc: row.evaluated_at_utc, updatedAtUtc: row.updated_at_utc,
});

/**
 * Tạo các hàm giao việc, theo dõi, yêu cầu dừng và ghi nhận kết quả Worker.
 * @param options.broker Bộ cấp quyền giữ thư mục xác thực của CLI trong lúc Worker chạy.
 * @param options.policy Chính sách phân công provider, model và effort.
 * @param options.resolveLaunchSpec Hàm lấy tệp chạy, đối số, thư mục làm việc và dữ liệu đầu vào.
 * @returns Bộ hàm quản lý Worker. `close` ngừng nhận việc và bỏ theo dõi tiến trình còn chạy.
 */
export function openWorkerSupervisor({
  db,
  broker,
  policy,
  resolveLaunchSpec,
  now = Date.now,
  ownerIdentity,
  publish = () => {},
  antigravityWslProfiles = null,
  readProjectDataClassification = () => 'STANDARD',
  stopRecoveredWindowsSubsystemWorker = null,
  spawnWorkerProcess = spawn,
  revalidateBeforeSpawn = null,
}) {
  let closing = false;
  const children = new Map();
  const pending = new Set();
  const windowsSubsystemRecovery = new Map();
  const read = db.prepare('SELECT * FROM worker_runs WHERE run_id = ?');
  const getLane = db.prepare('SELECT * FROM lanes WHERE lane_id = ?');
  const getProfile = db.prepare('SELECT * FROM account_profiles WHERE profile_id = ?');
  const getTask = db.prepare('SELECT * FROM tasks WHERE task_id = ?');
  /** Lấy thời điểm theo đồng hồ được inject và đổi sang chuỗi UTC cho DB. */
  const iso = () => new Date(now()).toISOString();

  /** Kiểm tra hồ sơ trước khi cấp quyền Worker theo cột compliance_status và danh sách thu hồi trong SQLite (POL-05 / POL-08). */
  function assertWorkerProfileCompliance(profile, projectIdentifier) {
    if (!profile) throw createFileSystemError('ERR_PROFILE_NOT_FOUND');
    if (!isRunnableAccountComplianceStatus(profile.compliance_status)) {
      throw createFileSystemError('ERROR_COMPLIANCE_PROHIBITED');
    }
    assertComplianceAllowed(evaluateDataBoundaryPolicy({
      dataClassification: readProjectDataClassification(projectIdentifier), targetWorkspace: profile.workspace_type,
    }));
    let revocations = [];
    try {
      revocations = db.prepare('SELECT policy_key AS policyKey, status, reason FROM compliance_policy_revocations').all();
    } catch {
      revocations = [];
    }
    const isCustomProvider = Boolean(policy?.providers?.[profile.provider]?.custom);
    const transportKind = resolveAccountProfileTransport(antigravityWslProfiles, profile);
    if (transportKind === 'wsl_isolated' && (profile.auth_state === 'UNBOUND' ||
      !selectAntigravityWindowsSubsystemUsage(antigravityWslProfiles ?? new Map(), profile.auth_dir, profile)?.registration)) {
      throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED');
    }
    if (transportKind === 'wsl_isolated' && db.prepare(`SELECT 1 FROM worker_runs AS worker
      JOIN account_profiles AS account ON account.profile_id = worker.profile_id
      WHERE account.physical_dir_key = ? AND worker.state = 'STOP_UNVERIFIED'`).get(profile.physical_dir_key)) {
      throw createFileSystemError('ERR_PROFILE_LEASE_BUSY');
    }
    const decision = evaluateComplianceOperation({
      provider: profile.provider,
      transport: transportKind === 'windows_native' ? 'official_cli' : transportKind,
      planScope: profile.workspace_type === 'BUSINESS' ? 'BUSINESS' : 'PERSONAL',
      operation: 'interactive_chat',
      nowMilliseconds: now(),
      revocations,
    });
    if (!decision.allowed && (!isCustomProvider || decision.errorCode !== 'ERROR_COMPLIANCE_UNKNOWN_POLICY')) {
      throw createFileSystemError(decision.errorCode ?? 'ERROR_COMPLIANCE_PROHIBITED');
    }
  }

  /** Xác minh thời điểm khởi chạy của tiến trình Orchestrator giữ lease. */
  function identity() {
    const inspected = ownerIdentity?.() ?? broker.inspectProcess(process.pid);
    if (inspected?.status !== 'ALIVE') throw createFileSystemError('ERR_PROCESS_IDENTITY_UNKNOWN');
    return { ownerPid: process.pid, ownerProcessStartMs: inspected.startTimeMs };
  }

  /** Nhả claim profile theo cách best-effort để lỗi dọn lease không che trạng thái Worker. */
  function release(claim) {
    try {
      broker.releaseLease(claim);
    } catch {
      // Lỗi nhả quyền giữ không che kết quả Worker. Broker vẫn có dữ liệu để xét thu hồi.
    }
  }

  /** Gửi sự kiện cho dự án nếu lượt Worker vẫn còn trong DB. */
  function notify(runId, type) {
    const row = read.get(runId);
    if (row) publish({ projectId: row.project_id, type, data: view(row) });
  }

  /**
   * Chặn profile đang bị khóa cho subagent hoặc có quota không khớp loại workspace.
   * @param session Phiên Orchestrator đang yêu cầu mở Worker.
   * @param profile Profile tài khoản được chọn cho lượt này.
   * @throws ERR_SUBAGENT_SPAWN_LOCKED hoặc ERR_PROFILE_WORKSPACE_MISMATCH khi profile chưa dùng được.
   */
  function assertProfileRouting(session, profile) {
    if (session.supervisor_state === 'HIBERNATED_WAITING_RESET') {
      const saved = db.prepare(`SELECT from_profile_id FROM orchestrator_checkpoints
        WHERE session_id = ? AND orchestrator_generation = ?`).get(session.session_id, session.orchestrator_generation);
      const waiting = saved && getProfile.get(saved.from_profile_id);
      if (!waiting || (waiting.provider === profile.provider && waiting.physical_dir_key === profile.physical_dir_key)) {
        throw createFileSystemError('ERR_ORCHESTRATOR_HIBERNATED');
      }
    }
    const active = session.active_profile_id && getProfile.get(session.active_profile_id);
    if (session.subagent_spawn_locked && active?.physical_dir_key === profile.physical_dir_key &&
      active.provider === profile.provider) throw createFileSystemError('ERR_SUBAGENT_SPAWN_LOCKED');
    const snapshot = latestPhysicalUsage(db, profile);
    if (snapshot?.reason === 'WORKSPACE_MISMATCH' || snapshot?.reason === 'WORKSPACE_UNVERIFIED' ||
      (snapshot?.probeStatus === 'LIVE' && !isWorkspaceCompatibleForQuota(snapshot, profile))) {
      throw createFileSystemError('ERR_PROFILE_WORKSPACE_MISMATCH');
    }
  }

  /**
   * Chọn tệp CLI đã duyệt; provider tùy chỉnh còn phải khớp đường dẫn và nhận diện tệp.
   * @param adapter Cấu hình provider của lượt Worker.
   * @param requested Đường dẫn CLI do adapter đề xuất.
   * @returns Đường dẫn tệp chạy đã xác minh.
   * @throws ERR_CUSTOM_PROVIDER_NOT_ALLOWED nếu CLI tùy chỉnh không khớp bản đã duyệt.
   */
  function executableFor(adapter, requested) {
    const resolved = nativeExecutable(requested);
    if (!adapter.custom) return resolved;
    if (resolved !== adapter.approvedRealExecutable ||
      nativeExecutable(adapter.launchExecutable) !== adapter.approvedRealExecutable) {
      throw createFileSystemError('ERR_CUSTOM_PROVIDER_NOT_ALLOWED');
    }
    let stat;
    try { stat = fileSystem.lstatSync(resolved, { bigint: true }); }
    catch { throw createFileSystemError('ERR_CUSTOM_PROVIDER_NOT_ALLOWED'); }
    const identity = adapter.approvedExecutableIdentity;
    // So mã thiết bị (dev) và số nhận diện tệp (ino) để bắt trường hợp CLI đổi nội dung bằng cách thay tệp.
    if (stat.dev !== identity.dev || stat.ino !== identity.ino || !stat.isFile() || stat.isSymbolicLink()) {
      throw createFileSystemError('ERR_CUSTOM_PROVIDER_NOT_ALLOWED');
    }
    return resolved;
  }

  /**
   * Ghi lane và lượt Worker sau khi kiểm tra phiên, quyền, slot, xung đột và số Worker đang chạy.
   * @param args Phiên Owner cùng task, lane, grant và request cần chạy.
   * @param requestHash Dấu kiểm các trường định tuyến của request.
   * @param current Task, profile và slot đã được lookup xác minh.
   * @param runId ID mới của lượt Worker.
   * @param fast Chế độ Fast đã được policy tính cho lượt này.
   * @param profile Profile tài khoản được cấp.
   * @param slot Slot model, effort và số Worker của grant.
   * @throws Lỗi quyền điều phối, dự án, lane hoặc grant nếu trạng thái không còn khớp.
   */
  function claimResumeIntentAndReserveWorker(args, requestHash, current, runId, fast, profile, slot) {
    const { sessionId, orchestratorGeneration, requestId, taskId, laneId, grantId } = args;
    return withImmediateTransaction(db, () => {
      // Kiểm phiên và giữ lane trong một lượt ghi SQLite để hai lời gọi cùng lane không đặt chỗ đồng thời.
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const projectId = session.orchestrator_project_id;
      assertProfileRouting(session, profile);
      const isGlobalAntigravityWindowsSubsystem = profile.provider === 'antigravity' &&
        typeof profile.profile_id === 'string' && profile.profile_id.startsWith('antigravity-wsl-');
      if (!projectId || current.projectId !== projectId ||
        (!isGlobalAntigravityWindowsSubsystem && profile.project_id !== GLOBAL_ACCOUNT_POOL_PROJECT_SENTINEL &&
          profile.project_id !== projectId)) {
        throw createFileSystemError('ERR_PROJECT_MISMATCH');
      }
      assertWorkerProfileCompliance(getProfile.get(profile.profile_id), projectId);
      const lane = getLane.get(laneId);
      assertDependencyOwnerDecision(projectId, laneId);
      if (args.resumeIntentId) claimPendingResumeIntent(args, runId, projectId, lane);
      if (!args.resumeIntentId && ['WAIT_DEPENDENCY', 'READY_TO_RESUME', 'BLOCKED_AWAITING_OWNER'].includes(lane?.status)) {
        throw createFileSystemError(lane.status);
      }
      if (lane && (lane.task_id !== taskId || (!args.resumeIntentId && lane.dispatched_generation === null) || lane.status === 'INTEGRATED' ||
        lane.role !== slot.role || lane.model !== slot.model || lane.effort !== slot.effort)) {
        throw createFileSystemError('ERR_GRANT_SLOT_MISMATCH');
      }
      if (db.prepare("SELECT 1 FROM worker_runs WHERE lane_id = ? AND state IN ('RESERVED','RUNNING','START_UNKNOWN')").get(laneId)) {
        throw createFileSystemError('ERR_LANE_ALREADY_RUNNING');
      }
      if (db.prepare("SELECT lane_ids_json FROM steering_events WHERE task_id = ? AND kind = 'SCOPE_CONFLICT' AND state <> 'CONSUMED'")
        .all(taskId).some((event) => JSON.parse(event.lane_ids_json).includes(laneId))) {
        throw createFileSystemError('ERR_SCOPE_CONFLICT_PENDING');
      }
      const otherLanes = db.prepare(`
        SELECT COUNT(DISTINCT w.lane_id) AS count FROM worker_runs w JOIN lanes l ON l.lane_id = w.lane_id
        JOIN account_profiles p ON p.profile_id = w.profile_id
        WHERE w.grant_id = ? AND w.lane_id <> ? AND w.state <> 'FAILED_TO_START'
          AND l.role = ? AND l.model = ? AND l.effort = ? AND p.provider = ?
      `).get(grantId, laneId, slot.role, slot.model, slot.effort, profile.provider).count;
      if (otherLanes >= slot.workerCount) throw createFileSystemError('ERR_GRANT_SLOT_MISMATCH');
      if (!lane) {
        db.prepare(`
          INSERT INTO lanes (lane_id, task_id, role, model, effort, worker_count, author_lineage_json, candidate_revision,
            diff_summary, status, updated_at, dispatched_generation, project_context_json)
          VALUES (?, ?, ?, ?, ?, 1, ?, '', '', 'OPEN', ?, ?, ?)
        `).run(laneId, taskId, slot.role, slot.model, slot.effort, JSON.stringify([profile.profile_id]),
          iso(), orchestratorGeneration, current.task.project_context_json);
      } else {
        if (args.resumeIntentId) db.prepare("UPDATE lanes SET status = 'OPEN' WHERE lane_id = ?").run(laneId);
        const lineage = [...new Set([...JSON.parse(lane.author_lineage_json), profile.profile_id])];
        db.prepare('UPDATE lanes SET dispatched_generation = ?, author_lineage_json = ?, updated_at = ? WHERE lane_id = ?')
          .run(orchestratorGeneration, JSON.stringify(lineage), iso(), laneId);
      }
      db.prepare(`
        INSERT INTO worker_runs (run_id,session_id,project_id,task_id,lane_id,grant_id,profile_id,launch_generation,request_id,
          request_sha256,state,effective_fast_mode,evaluated_at_utc,updated_at_utc)
        VALUES (?,?,?,?,?,?,?,?,?,?,'RESERVED',?,?,?)
      `).run(runId, sessionId, projectId, taskId, laneId, grantId, profile.profile_id, orchestratorGeneration,
        requestId, requestHash, Number(fast.enabled), fast.evaluatedAtUtc, iso());
      db.prepare('INSERT INTO audit_events (event_id, action, actor_id, target_id, outcome, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        randomUUID(), 'WORKER_RESERVED', session.username, runId, 'OK', JSON.stringify({ taskId, laneId,
          profileId: profile.profile_id, effectiveFastMode: fast.enabled, evaluatedAtUtc: fast.evaluatedAtUtc }), iso());
    });
  }

  /** Chặn consumer khi một producer trong cùng project đang cần Owner quyết định. */
  function assertDependencyOwnerDecision(projectId, laneId) {
    const block = readLaneOwnerBlock(db, projectId, laneId);
    // Giữ mã lỗi steering cũ cho lane được Owner nêu đích danh.
    if (!block.allowed && block.blockedByLaneId !== laneId) {
      throw createFileSystemError(block.status, { blockedByLaneId: block.blockedByLaneId });
    }
  }

  /** Nhận intent bên trong giao dịch reserve, để lỗi đặt chỗ tự hoàn tác cả bước nhận intent. */
  function claimPendingResumeIntent(request, runId, projectId, lane) {
    const intent = db.prepare(`
      SELECT * FROM lane_resume_intents WHERE intent_id = ? AND project_id = ? AND task_id = ? AND lane_id = ?
    `).get(request.resumeIntentId, projectId, request.taskId, request.laneId);
    const bundle = JSON.parse(lane?.continuation_bundle_json ?? '{}');
    const unsatisfied = db.prepare(`
      SELECT 1 FROM lane_dependency_edges WHERE project_id = ? AND consumer_lane_id = ? AND status <> 'SATISFIED'
    `).get(projectId, request.laneId);
    if (!intent || !['WAIT_DEPENDENCY', 'READY_TO_RESUME'].includes(lane?.status) || unsatisfied ||
        intent.grant_id !== request.grantId || intent.deterministic_request_id !== request.requestId ||
        intent.checkpoint_revision !== (bundle.checkpointRevision ?? bundle.checkpoint?.revision)) {
      throw createFileSystemError('ERR_RESUME_INTENT_STALE');
    }
    const claimed = db.prepare(`
      UPDATE lane_resume_intents SET status = 'CLAIMED', claimed_by_run_id = ?, updated_at_utc = ?
      WHERE intent_id = ? AND status = 'PENDING'
    `).run(runId, iso(), intent.intent_id);
    if (claimed.changes !== 1) throw createFileSystemError('ERR_RESUME_INTENT_ALREADY_CLAIMED');
  }

  /**
   * Xác minh request với phiên, task, grant, profile và đường dẫn dự án trước khi đặt lượt.
   * @param args Các trường định tuyến do Owner gửi.
   * @returns Dữ liệu đã kiểm tra để dự trữ lane và khởi chạy CLI.
   * @throws Lỗi nếu generation cũ, request trùng nội dung khác hoặc phân công không hợp lệ.
   */
  function lookup(args) {
    const { sessionId, orchestratorGeneration, taskId, profileId, grantId, laneId, role, model, effort } = args;
    const session = db.prepare('SELECT * FROM sessions WHERE session_id = ? AND role = ?').get(sessionId, 'OWNER');
    if (session?.orchestrator_generation !== orchestratorGeneration) throw createFileSystemError('ERR_STALE_ORCHESTRATOR_GENERATION');
    const existing = db.prepare('SELECT * FROM worker_runs WHERE session_id = ? AND request_id = ?').get(sessionId, args.requestId);
    const routingValues = routeKeys.map((key) => args[key]);
    if (args.resumeIntentId) routingValues.push(args.resumeIntentId);
    const requestHash = sha256(JSON.stringify(routingValues));
    // Cùng requestId chỉ dùng lại lượt cũ khi mọi trường định tuyến khớp.
    if (existing) {
      if (existing.request_sha256 !== requestHash) throw createFileSystemError('ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
      return { existing };
    }
    const task = getTask.get(taskId);
    if (!task) throw createFileSystemError('ERR_TASK_NOT_FOUND');
    if (['DRAFT', 'DISCARDED', 'INTEGRATED'].includes(task.status)) throw createFileSystemError('ERR_GRANT_NOT_APPROVED');
    const grant = db.prepare('SELECT * FROM assignment_grants WHERE grant_id = ? AND task_id = ?').get(grantId, taskId);
    const slots = grant && JSON.parse(grant.slots_json);
    if (!slots?.length || slots.some((item) => item.routingMode !== routingMode)) throw createFileSystemError('ERR_GRANT_NOT_APPROVED');
    const profile = getProfile.get(profileId);
    if (!profile) throw createFileSystemError('ERR_PROFILE_NOT_FOUND');
    if (profile.auth_state === 'UNBOUND') throw createFileSystemError('ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED');
    const slot = slots.find((item) => item.role === role && item.model === model && item.effort === effort && item.provider === profile.provider);
    if (!slot || profile.status !== 'ACTIVE') throw createFileSystemError('ERR_GRANT_SLOT_MISMATCH');
    let projectRoot;
    try { projectRoot = fileSystem.realpathSync.native(JSON.parse(task.project_context_json).projectPath); }
    catch { throw createFileSystemError('ERR_PROJECT_MISMATCH'); }
    const projectId = hashProjectRoot(projectRoot);
    const isGlobalAntigravityWindowsSubsystem = profile.provider === 'antigravity' &&
      typeof profile.profile_id === 'string' && profile.profile_id.startsWith('antigravity-wsl-');
    if (session.orchestrator_project_id !== projectId ||
      (!isGlobalAntigravityWindowsSubsystem && profile.project_id !== GLOBAL_ACCOUNT_POOL_PROJECT_SENTINEL &&
        profile.project_id !== projectId)) {
      throw createFileSystemError('ERR_PROJECT_MISMATCH');
    }
    assertWorkerProfileCompliance(profile, projectId);
    return { session, task, profile, slot, projectId, projectRoot, requestHash, lane: getLane.get(laneId) };
  }

  /**
   * Theo dõi các sự kiện mở CLI, cập nhật lease và trạng thái lượt khi tiến trình bắt đầu hoặc thoát.
   * @param child Tiến trình con vừa tạo.
   * @param runId ID lượt Worker trong DB.
   * @param claim Claim profile cần gia hạn hoặc nhả.
   * @param spec Lệnh đã duyệt, gồm dữ liệu gửi qua stdin.
   * @returns Promise hoàn tất khi nhận sự kiện spawn hoặc lỗi tạo tiến trình.
   */
  function awaitLaunch(child, runId, claim, spec) {
    return new Promise((resolve) => {
      const item = { child, spec, onSpawn, onError, onExit, onInputError };
      children.set(runId, item);
      /** Bỏ qua lỗi ghi stdin; sự kiện thoát mới chốt trạng thái của lượt Worker. */
      function onInputError() {
        // CLI có thể đóng đầu vào trước khi gửi xong. Sự kiện thoát vẫn quyết định trạng thái của lượt.
      }
      /** Ghi nhận PID đã chạy, cập nhật lease rồi gửi nội dung request cho CLI. */
      function onSpawn() {
        const processIdentity = broker.inspectProcess(child.pid);
        const start = processIdentity?.status === 'ALIVE' ? processIdentity.startTimeMs : null;
        try {
          if (start === null) throw createFileSystemError('ERR_PROCESS_IDENTITY_UNKNOWN');
          broker.renewLease({ ...claim, claim: { claimId: runId, phase: 'RUNNING', pid: child.pid, startTimeMs: start } });
          db.prepare("UPDATE worker_runs SET state='RUNNING',pid=?,process_start_ms=?,updated_at_utc=? WHERE run_id=? AND state='RESERVED'")
            .run(child.pid, start, iso(), runId);
        } catch {
          db.prepare("UPDATE worker_runs SET state='START_UNKNOWN',pid=?,process_start_ms=?,updated_at_utc=? WHERE run_id=? AND state='RESERVED'")
            .run(child.pid, start, iso(), runId);
        }
        child.stdin.end(spec.stdin);
        notify(runId, 'worker-started');
        resolve();
      }
      /** Nếu chưa có PID, đánh dấu không khởi chạy được và nhả claim profile. */
      function onError() {
        if (!child.pid) {
          db.prepare("UPDATE worker_runs SET state='FAILED_TO_START',updated_at_utc=? WHERE run_id=? AND state='RESERVED'").run(iso(), runId);
          release(claim);
          children.delete(runId);
          notify(runId, 'worker-failed-to-start');
        }
        resolve();
      }
      /** Lưu mã thoát, nhả claim, bỏ theo dõi tiến trình và báo kết quả cho dự án. */
      function finishExit(code, signal, verified) {
        db.prepare(`UPDATE worker_runs SET state=?,exit_code=?,exit_signal=?,updated_at_utc=?
          WHERE run_id=? AND state IN ('RESERVED','RUNNING','START_UNKNOWN','STOP_UNVERIFIED')`)
          .run(verified ? 'EXITED' : 'STOP_UNVERIFIED', code, signal, iso(), runId);
        if (verified) release({ ...claim, cleanupVerified: true });
        else {
          try {
            broker.renewLease({ ...claim, claim: { claimId: runId, phase: 'QUARANTINED', members: [] } });
          } catch { /* SQLite vẫn giữ STOP_UNVERIFIED để khóa lần mở kế. */ }
        }
        children.delete(runId);
        notify(runId, verified ? 'worker-exited' : 'worker-stop-unverified');
      }
      /** Với WSL, mã thoát của bridge không xác nhận unit Linux dừng nếu có lỗi. */
      function onExit(code, signal) {
        if (!spec.confirmWindowsSubsystemStop || (code === 0 && signal === null && !item.stopConfirmation)) {
          finishExit(code, signal, true);
          return;
        }
        const confirmation = requestWindowsSubsystemStop(item).then((verified) => finishExit(code, signal, verified));
        pending.add(confirmation);
        confirmation.then(() => pending.delete(confirmation), () => pending.delete(confirmation));
      }
      child.stdin.on('error', onInputError);
      child.once('spawn', onSpawn);
      child.on('error', onError);
      child.once('exit', onExit);
    });
  }

  /** Gộp các yêu cầu dừng cùng một Worker đang được theo dõi. */
  function requestWindowsSubsystemStop(worker) {
    worker.stopConfirmation ??= Promise.resolve().then(() => worker.spec.confirmWindowsSubsystemStop())
      .then((outcome) => outcome?.stopped === true, () => false);
    return worker.stopConfirmation;
  }

  /**
   * Kiểm tra quyền chạy, giữ profile và mở CLI trong workspace riêng của Worker.
   * @param args Các trường định tuyến của task, lane, grant và profile.
   * @returns Promise chứa run và deduplicated. Lỗi mở tiến trình trước khi có PID trả run ở FAILED_TO_START.
   * Nếu tiến trình đã mở nhưng chưa xác minh được, run có thể ở START_UNKNOWN.
   * @throws Promise bị từ chối khi bước kiểm quyền hoặc chuẩn bị thất bại, ví dụ quyền đã đổi, lane bận hoặc CLI không hợp lệ.
   */
  function readTaskOwnership(taskId) {
    return db.prepare('SELECT * FROM task_ownership_leases WHERE task_id = ?').get(taskId);
  }

  /** Kiểm lại Grant, profile, Fast và quyền sở hữu ở biên tạo tiến trình. Hook phải trả đồng bộ. */
  function assertDispatchBinding(request, initialOwnership, profile, slot, fast, projectId, runId) {
    const currentOwnership = readTaskOwnership(request.taskId);
    const grant = db.prepare('SELECT slots_json FROM assignment_grants WHERE grant_id = ? AND task_id = ?')
      .get(request.grantId, request.taskId);
    const currentSlot = grant && JSON.parse(grant.slots_json).find((entry) =>
      entry.role === slot.role && entry.model === slot.model && entry.effort === slot.effort &&
      entry.provider === profile.provider && entry.presetId === slot.presetId && entry.routingMode === slot.routingMode);
    const profileFast = resolveDispatchFastMode({ provider: profile.provider, workspaceType: profile.workspace_type,
      profileFastMode: profile.fast_mode, policy, nowUtcMs: now() });
    if (!currentSlot || profile.profile_id !== request.profileId || profile.status !== 'ACTIVE' ||
        profileFast.enabled !== fast.enabled) throw createFileSystemError('ERR_GRANT_SLOT_MISMATCH');
    validateSlotWithPolicy({ policy, presetId: currentSlot.presetId, slot: currentSlot, nowUtcMs: now(), scope: currentSlot.scope });
    if ((initialOwnership || currentOwnership || request.ownershipLeaseVersion !== undefined) && (!currentOwnership || currentOwnership.status !== 'ACTIVE' ||
        currentOwnership.project_id !== projectId || currentOwnership.session_id !== request.sessionId ||
        (request.ownershipLeaseVersion !== undefined &&
          (currentOwnership.lease_version !== request.ownershipLeaseVersion ||
            (currentOwnership.writer_lane_id && currentOwnership.writer_lane_id !== request.laneId))) ||
        (initialOwnership && initialOwnership.lease_version !== currentOwnership.lease_version))) {
      throw createFileSystemError('ERROR_TASK_OWNERSHIP_VERSION_STALE');
    }
    if (request.resumeIntentId &&
        !db.prepare("SELECT 1 FROM lane_resume_intents WHERE intent_id = ? AND claimed_by_run_id = ? AND status = 'CLAIMED'")
          .get(request.resumeIntentId, runId)) {
      throw createFileSystemError('ERR_RESUME_INTENT_STALE');
    }
    if (revalidateBeforeSpawn) {
      const result = revalidateBeforeSpawn({ profileId: profile.profile_id, model: currentSlot.model,
        effort: currentSlot.effort, fastMode: profileFast.enabled, taskId: request.taskId,
        laneId: request.laneId, projectId, ownershipLease: currentOwnership ?? null });
      if (result === false || result?.allowed === false || typeof result?.then === 'function') {
        throw createFileSystemError('ERR_DISPATCH_BINDING_STALE');
      }
    }
  }

  async function launch(args) {
    if (closing) throw createFileSystemError('ERR_WORKERS_CLOSING');
    if (!isModelId(args.model) || routeKeys.filter((key) => key !== 'orchestratorGeneration' && key !== 'model')
      .some((key) => !isSafeId(args[key]))) {
      throw createFileSystemError('ERR_INVALID_WORKER_REQUEST');
    }
    if (!Number.isSafeInteger(args.orchestratorGeneration) || args.orchestratorGeneration < 0) {
      throw createFileSystemError('ERR_INVALID_ORCHESTRATOR_GENERATION');
    }
    if (args.resumeIntentId !== undefined && !isSafeId(args.resumeIntentId)) {
      throw createFileSystemError('ERR_INVALID_WORKER_REQUEST');
    }
    const current = lookup(args);
    if (current.existing) return { run: view(current.existing), deduplicated: true };
    const { profile, slot, projectId } = current;
    const adapter = policy.providers[profile.provider];
    const scope = slot.scope;
    validateSlotWithPolicy({ policy, presetId: slot.presetId, slot, nowUtcMs: now(), scope });
    const fast = resolveDispatchFastMode({ provider: profile.provider, workspaceType: profile.workspace_type,
      profileFastMode: profile.fast_mode, policy, nowUtcMs: now() });
    const runId = randomUUID();
    const owner = { ...identity(), projectId, claimId: runId };
    const lease = broker.acquireLease({ ...owner, authDir: profile.auth_dir });
    const claim = { ...owner, physicalDirKey: lease.physicalDirKey, leaseVersion: lease.leaseVersion };
    const initialOwnership = readTaskOwnership(args.taskId);
    let child;
    let reserved = false;
    try {
      if (lease.physicalDirKey !== profile.physical_dir_key) throw createFileSystemError('ERR_AUTH_DIR_NOT_ALLOWED');
      claimResumeIntentAndReserveWorker(args, current.requestHash, current, runId, fast, profile, slot);
      reserved = true;
      const spec = await resolveLaunchSpec({ ...args, projectId, projectRoot: current.projectRoot,
        task: current.task, profile, slot, fastMode: fast, runId, claim });
      if (!spec || !Array.isArray(spec.args) || !spec.args.every((arg) => typeof arg === 'string' && !arg.includes('\0')) ||
        typeof spec.stdin !== 'string' || !filePath.isAbsolute(spec.cwd ?? '') || !spec.env) {
        throw createFileSystemError('ERR_PROVIDER_ADAPTER_UNAVAILABLE');
      }
      const cwd = fileSystem.realpathSync.native(spec.cwd);
      if (isPathWithin(pathKey(current.projectRoot), pathKey(cwd)) || pathKey(cwd) !== pathKey(spec.cwd)) {
        throw createFileSystemError('ERR_WORKSPACE_INSIDE_PROJECT');
      }
      withImmediateTransaction(db, () => {
        // Chờ tạo cấu hình có thể làm phân công cũ đi. Kiểm các điều kiện lần cuối trong cùng lượt mở CLI.
        const session = fenceOrchestrator(db, args.sessionId, args.orchestratorGeneration);
        const row = read.get(runId);
        const lane = getLane.get(args.laneId);
        if (closing || row?.state !== 'RESERVED' || lane?.status !== 'OPEN' ||
          lane.dispatched_generation !== args.orchestratorGeneration || session.orchestrator_project_id !== projectId) {
          throw createFileSystemError('ERR_LANE_ALREADY_RUNNING');
        }
        const freshProfile = getProfile.get(profile.profile_id);
        assertWorkerProfileCompliance(freshProfile, projectId);
        assertProfileRouting(session, freshProfile);
        assertDependencyOwnerDecision(projectId, args.laneId);
        assertDispatchBinding(args, initialOwnership, freshProfile, slot, fast, projectId, runId);
        if (db.prepare("SELECT lane_ids_json FROM steering_events WHERE task_id=? AND kind='SCOPE_CONFLICT' AND state<>'CONSUMED'")
          .all(args.taskId).some((event) => JSON.parse(event.lane_ids_json).includes(args.laneId))) {
          throw createFileSystemError('ERR_SCOPE_CONFLICT_PENDING');
        }
        const auth = broker.describeAuthDir(profile.auth_dir);
        if (auth.physicalDirKey !== claim.physicalDirKey || pathKey(auth.canonicalDir) !== pathKey(profile.auth_dir)) {
          throw createFileSystemError('ERR_AUTH_DIR_NOT_ALLOWED');
        }
        const executable = executableFor(adapter, spec.executable);
        if (!executable) throw createFileSystemError('ERR_PROVIDER_ADAPTER_UNAVAILABLE');
        assertNoAntigravityWindowsFallback(antigravityWslProfiles, {
          provider: profile.provider,
          executablePath: executable,
          profileDirectory: profile.auth_dir,
          ['profileId']: profile.profile_id,
        });
        broker.renewLease({ ...claim, claim: { claimId: runId, phase: 'STARTING' } });
        // Truyền đối số thẳng cho CLI để dữ liệu trong đối số không đi qua trình thông dịch lệnh.
        child = spawnWorkerProcess(executable, spec.args, { cwd, env: spec.env, shell: false, windowsHide: true, detached: true,
          stdio: ['pipe', 'ignore', 'ignore'] });
        if (args.resumeIntentId) {
          db.prepare("UPDATE lane_resume_intents SET status = 'DISPATCHED', updated_at_utc = ? WHERE intent_id = ?")
            .run(iso(), args.resumeIntentId);
        }
      });
      await awaitLaunch(child, runId, claim, spec);
      return { run: view(read.get(runId)), deduplicated: false };
    } catch (error) {
      if (child) {
        child.on('error', () => {});
        child.stdin?.destroy();
        child.unref();
      }
      if (reserved) {
        if (!child && args.resumeIntentId) {
          withImmediateTransaction(db, () => {
            db.prepare("UPDATE lane_resume_intents SET status = 'STALE', updated_at_utc = ? WHERE intent_id = ? AND status = 'CLAIMED'")
              .run(iso(), args.resumeIntentId);
            db.prepare("UPDATE lanes SET status = 'WAIT_DEPENDENCY', updated_at = ? WHERE lane_id = ? AND status = 'OPEN'")
              .run(iso(), args.laneId);
          });
        }
        db.prepare("UPDATE worker_runs SET state=?,pid=?,updated_at_utc=? WHERE run_id=? AND state='RESERVED'")
          .run(child ? 'START_UNKNOWN' : 'FAILED_TO_START', child?.pid ?? null, iso(), runId);
      }
      if (!child) release(claim);
      throw error;
    }
  }

  /** Theo dõi Promise khởi chạy để close có thể chờ các lượt đang thiết lập xong. */
  function dispatchWorker(args) {
    const promise = launch(args);
    pending.add(promise);
    promise.then(() => pending.delete(promise), () => pending.delete(promise));
    return promise;
  }

  /** Đối chiếu lượt đang chạy trong DB với PID sau khi Harness mở lại và thu hồi lượt đã chết. */
  function observeRecovered(row) {
    if (children.has(row.run_id) || !row.pid || !row.process_start_ms) return row;
    const account = getProfile.get(row.profile_id);
    if (resolveAccountProfileTransport(antigravityWslProfiles, account) === 'wsl_isolated') return row;
    const processIdentity = broker.inspectProcess(row.pid);
    if (processIdentity?.status === 'DEAD' ||
      (processIdentity?.status === 'ALIVE' && processIdentity.startTimeMs !== row.process_start_ms)) {
      db.prepare("UPDATE worker_runs SET state='EXITED',updated_at_utc=? WHERE run_id=? AND state IN ('RESERVED','RUNNING','START_UNKNOWN')")
        .run(iso(), row.run_id);
      const key = getProfile.get(row.profile_id)?.physical_dir_key;
      const lease = broker.listLeases().find((item) => item.physicalDirKey === key &&
        item.ownerProjectId === row.project_id && item.claims.some((claim) => claim.claimId === row.run_id));
      if (lease) release({ physicalDirKey: key, projectId: row.project_id, leaseVersion: lease.leaseVersion,
        ownerPid: lease.ownerPid, ownerProcessStartMs: lease.ownerProcessStartMs, claimId: row.run_id });
      return read.get(row.run_id);
    }
    return row;
  }

  /** Liệt kê lượt của dự án và kiểm tra lại PID cho các lượt còn được xem là đang chạy. */
  function listWorkers({ projectId }) {
    return db.prepare('SELECT * FROM worker_runs WHERE project_id=? ORDER BY rowid').all(projectId)
      .map((row) => view(live.includes(row.state) ? observeRecovered(row) : row));
  }

  /**
   * Đánh dấu kết quả đã thoát là COMMITTED rồi phát sự kiện cập nhật cho dự án.
   * @param sessionId Phiên Owner đang ghi kết quả.
   * @param orchestratorGeneration Đời Orchestrator được phép ghi.
   * @param runId Lượt Worker đã kết thúc.
   * @returns Trạng thái lượt sau khi commit.
   * @throws ERR_WORKER_NOT_FOUND, ERR_PROJECT_MISMATCH hoặc ERR_WORKER_NOT_EXITED nếu chưa thể commit.
   */
  function commitWorkerResult({ sessionId, orchestratorGeneration, runId }) {
    const result = withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const row = read.get(runId);
      if (!row) throw createFileSystemError('ERR_WORKER_NOT_FOUND');
      if (row.project_id !== session.orchestrator_project_id) throw createFileSystemError('ERR_PROJECT_MISMATCH');
      if (row.state === 'COMMITTED') return view(row);
      if (row.state !== 'EXITED') throw createFileSystemError('ERR_WORKER_NOT_EXITED');
      db.prepare("UPDATE worker_runs SET state='COMMITTED',updated_at_utc=? WHERE run_id=? AND state='EXITED'").run(iso(), runId);
      return view(read.get(runId));
    });
    notify(runId, 'worker-committed');
    return result;
  }

  /** Dừng sạch cây tiến trình Worker sau khi đối chiếu đúng PID và thời điểm khởi chạy. */
  function terminateWorkerProcessTree({ pid, processStartMs }) {
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    const processIdentity = broker.inspectProcess(pid);
    if (processIdentity?.status === 'DEAD') return true;
    if (processIdentity?.status !== 'ALIVE' || (processStartMs && processIdentity.startTimeMs !== processStartMs)) {
      return false;
    }
    try {
      if (process.platform === 'win32') {
        const result = spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
          shell: false, windowsHide: true, encoding: 'utf8', timeout: 5_000,
        });
        return !result.error;
      }
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        process.kill(pid, 'SIGTERM');
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Gửi yêu cầu dừng Worker: ưu tiên hook adapter nếu có, nếu không dừng trực tiếp cây tiến trình đã xác minh PID.
   * @param runId ID lượt Worker cần dừng.
   * @returns Trạng thái ALREADY_EXITED, STOP_REQUESTED hoặc DRAIN_AT_EXIT.
   * @throws ERR_WORKER_NOT_FOUND nếu lượt không tồn tại.
   */
  function requestSoftStop({ runId }) {
    const row = read.get(runId);
    if (!row) throw createFileSystemError('ERR_WORKER_NOT_FOUND');
    if (!live.includes(row.state) && row.state !== 'STOP_UNVERIFIED') return { state: 'ALREADY_EXITED' };
    const worker = children.get(runId);
    const account = getProfile.get(row.profile_id);
    if (resolveAccountProfileTransport(antigravityWslProfiles, account) === 'wsl_isolated') {
      if (worker?.spec.confirmWindowsSubsystemStop) {
        void requestWindowsSubsystemStop(worker);
        return { state: 'STOP_REQUESTED' };
      }
      void reconcileWindowsSubsystemWorker(row, account).catch(() => {});
      return { state: 'STOP_REQUESTED' };
    }
    if (worker?.spec.requestSoftStop) {
      try {
        const stopAccepted = worker.spec.requestSoftStop({ pid: row.pid, processStartMs: row.process_start_ms });
        if (stopAccepted === true) return { state: 'STOP_REQUESTED' };
        return { state: 'DRAIN_AT_EXIT' };
      } catch {
        return { state: 'DRAIN_AT_EXIT' };
      }
    }
    if (row.pid && terminateWorkerProcessTree({ pid: row.pid, processStartMs: row.process_start_ms })) {
      return { state: 'STOP_REQUESTED', pid: row.pid };
    }
    return { state: 'DRAIN_AT_EXIT' };
  }

  /** Dừng cây tiến trình Worker và xác minh đã thoát thật; chuyển STOP_UNVERIFIED nếu không xác nhận được. */
  async function verifyWorkerStopped({ runId, timeoutMs = 3_000 } = {}) {
    const row = read.get(runId);
    if (!row) throw createFileSystemError('ERR_WORKER_NOT_FOUND');
    if (!live.includes(row.state) && row.state !== 'STOP_UNVERIFIED') {
      return { verified: true, state: row.state };
    }
    requestSoftStop({ runId });
    const deadline = Date.now() + Math.max(200, timeoutMs);
    while (Date.now() <= deadline) {
      const currentRow = read.get(runId);
      if (!currentRow || (!live.includes(currentRow.state) && currentRow.state !== 'STOP_UNVERIFIED')) {
        return { verified: true, state: currentRow?.state ?? 'EXITED' };
      }
      if (!currentRow.pid) {
        db.prepare("UPDATE worker_runs SET state='FAILED_TO_START',updated_at_utc=? WHERE run_id=? AND state IN ('RESERVED','START_UNKNOWN','STOP_UNVERIFIED')")
          .run(iso(), runId);
        return { verified: true, state: 'FAILED_TO_START' };
      }
      const processIdentity = broker.inspectProcess(currentRow.pid);
      if (processIdentity?.status === 'DEAD' ||
        (processIdentity?.status === 'ALIVE' && currentRow.process_start_ms && processIdentity.startTimeMs !== currentRow.process_start_ms)) {
        const account = getProfile.get(currentRow.profile_id);
        if (resolveAccountProfileTransport(antigravityWslProfiles, account) === 'wsl_isolated') {
          const verified = await reconcileWindowsSubsystemWorker(currentRow, account);
          return { verified, state: verified ? 'EXITED' : 'STOP_UNVERIFIED' };
        }
        const updated = observeRecovered(currentRow);
        if (updated?.state === 'STOP_UNVERIFIED') {
          db.prepare("UPDATE worker_runs SET state='EXITED',updated_at_utc=? WHERE run_id=?").run(iso(), runId);
        }
        notify(runId, 'worker-exited');
        return { verified: true, state: 'EXITED' };
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    db.prepare("UPDATE worker_runs SET state='STOP_UNVERIFIED',updated_at_utc=? WHERE run_id=? AND state IN ('RESERVED','RUNNING','START_UNKNOWN')")
      .run(iso(), runId);
    notify(runId, 'worker-stop-unverified');
    return { verified: false, state: 'STOP_UNVERIFIED' };
  }

  /** Chỉ nhả Worker WSL đã mất bridge khi xác minh unit Linux dừng. */
  function reconcileWindowsSubsystemWorker(row, account) {
    const previous = windowsSubsystemRecovery.get(row.run_id);
    if (previous) return previous;
    const recovery = verifyWindowsSubsystemWorker(row, account);
    windowsSubsystemRecovery.set(row.run_id, recovery);
    pending.add(recovery);
    const forget = () => { pending.delete(recovery); windowsSubsystemRecovery.delete(row.run_id); };
    recovery.then(forget, forget);
    return recovery;
  }

  /** Đồng bộ kết quả xác minh unit với trạng thái SQLite và broker. */
  async function verifyWindowsSubsystemWorker(row, account) {
    const current = children.get(row.run_id);
    const verified = current ? await requestWindowsSubsystemStop(current)
      : (await stopRecoveredWindowsSubsystemWorker?.(account, row.run_id))?.stopped === true;
    db.prepare(`UPDATE worker_runs SET state=?,updated_at_utc=? WHERE run_id=?
      AND state IN ('RESERVED','RUNNING','START_UNKNOWN','STOP_UNVERIFIED')`)
      .run(verified ? 'EXITED' : 'STOP_UNVERIFIED', iso(), row.run_id);
    if (verified) {
      const lease = broker.listLeases().find((entry) => entry.physicalDirKey === account.physical_dir_key &&
        entry.ownerProjectId === row.project_id && entry.claims.some((claim) => claim.claimId === row.run_id));
      if (lease) release({ physicalDirKey: account.physical_dir_key, projectId: row.project_id,
        leaseVersion: lease.leaseVersion, ownerPid: lease.ownerPid,
        ownerProcessStartMs: lease.ownerProcessStartMs, claimId: row.run_id, cleanupVerified: true });
    }
    notify(row.run_id, verified ? 'worker-exited' : 'worker-stop-unverified');
    return verified;
  }

  /** Đối soát toàn bộ worker_runs còn mở sau khởi động lại và thu hồi claim của tiến trình đã chết. */
  async function reconcileWorkers() {
    const openRows = db.prepare(
      "SELECT * FROM worker_runs WHERE state IN ('RESERVED','RUNNING','START_UNKNOWN','STOP_UNVERIFIED') ORDER BY rowid",
    ).all();
    let failedToStartCount = 0;
    let exitedCount = 0;
    let aliveCount = 0;
    let stopUnverifiedCount = 0;
    for (const row of openRows) {
      if (children.has(row.run_id)) {
        aliveCount += 1;
        continue;
      }
      if (!row.pid) {
        const updatedAt = iso();
        const failedToStart = withImmediateTransaction(db, () => {
          // Chốt lỗi khởi chạy và trả quyền tiếp tục cho lane trong cùng giao dịch.
          const workerChange = db.prepare(`
            UPDATE worker_runs SET state = 'FAILED_TO_START', updated_at_utc = ?
            WHERE run_id = ? AND pid IS NULL AND state IN ('RESERVED', 'START_UNKNOWN')
          `).run(updatedAt, row.run_id);
          if (workerChange.changes !== 1) return false;

          const releasedIntent = db.prepare(`
            UPDATE lane_resume_intents SET status = 'PENDING', claimed_by_run_id = NULL, updated_at_utc = ?
            WHERE claimed_by_run_id = ? AND status = 'CLAIMED'
          `).run(updatedAt, row.run_id);
          if (releasedIntent.changes > 0) {
            db.prepare("UPDATE lanes SET status = 'READY_TO_RESUME', updated_at = ? WHERE lane_id = ? AND status = 'OPEN'")
              .run(updatedAt, row.lane_id);
          }
          return true;
        });
        if (!failedToStart) {
          if (row.state === 'STOP_UNVERIFIED') stopUnverifiedCount += 1;
          continue;
        }

        // Nhả claim sau khi giao dịch SQLite hoàn tất. Broker có thể đã thu hồi lease.
        const physicalDirectoryKey = getProfile.get(row.profile_id)?.physical_dir_key;
        const lease = broker.listLeases().find((item) => item.physicalDirKey === physicalDirectoryKey &&
          item.ownerProjectId === row.project_id && item.claims.some((claim) => claim.claimId === row.run_id));
        if (lease) {
          release({
            physicalDirKey: physicalDirectoryKey,
            projectId: row.project_id,
            leaseVersion: lease.leaseVersion,
            ownerPid: lease.ownerPid,
            ownerProcessStartMs: lease.ownerProcessStartMs,
            claimId: row.run_id,
          });
        }
        failedToStartCount += 1;
        continue;
      }
      const processIdentity = broker.inspectProcess(row.pid);
      if (processIdentity?.status === 'DEAD' ||
        (processIdentity?.status === 'ALIVE' && row.process_start_ms && processIdentity.startTimeMs !== row.process_start_ms)) {
        const account = getProfile.get(row.profile_id);
        if (resolveAccountProfileTransport(antigravityWslProfiles, account) === 'wsl_isolated') {
          if (await reconcileWindowsSubsystemWorker(row, account)) exitedCount += 1;
          else stopUnverifiedCount += 1;
          continue;
        }
        db.prepare("UPDATE worker_runs SET state='EXITED',updated_at_utc=? WHERE run_id=?").run(iso(), row.run_id);
        const key = getProfile.get(row.profile_id)?.physical_dir_key;
        const lease = broker.listLeases().find((item) => item.physicalDirKey === key &&
          item.ownerProjectId === row.project_id && item.claims.some((claim) => claim.claimId === row.run_id));
        if (lease) {
          release({
            physicalDirKey: key,
            projectId: row.project_id,
            leaseVersion: lease.leaseVersion,
            ownerPid: lease.ownerPid,
            ownerProcessStartMs: lease.ownerProcessStartMs,
            claimId: row.run_id,
          });
        }
        exitedCount += 1;
      } else if (row.state === 'STOP_UNVERIFIED') {
        stopUnverifiedCount += 1;
      } else {
        aliveCount += 1;
      }
    }
    return {
      inspected: openRows.length,
      failedToStart: failedToStartCount,
      exited: exitedCount,
      alive: aliveCount,
      stopUnverified: stopUnverifiedCount,
    };
  }

  /** Ngừng nhận lượt mới, chờ các lần mở CLI xong rồi tháo listener và bỏ theo dõi tiến trình. */
  async function close() {
    closing = true;
    while (pending.size > 0) await Promise.allSettled([...pending]);
    // Khi việc đang chạy đã xong, tháo listener cũ và bỏ qua lỗi đến muộn từ mỗi tiến trình con.
    // Đóng stdin rồi gọi unref để Node.js không phải chờ các tiến trình này.
    for (const { child, onSpawn, onError, onExit, onInputError } of children.values()) {
      child.off('spawn', onSpawn);
      child.off('error', onError);
      child.off('exit', onExit);
      child.stdin.off('error', onInputError);
      child.on('error', () => {});
      child.stdin.on('error', () => {});
      child.stdin.destroy();
      child.unref();
    }
    children.clear();
  }

  return { dispatchWorker, listWorkers, commitWorkerResult, requestSoftStop, verifyWorkerStopped, reconcileWorkers, close };
}
