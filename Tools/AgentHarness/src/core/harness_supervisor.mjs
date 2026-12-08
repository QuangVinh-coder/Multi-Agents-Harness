/**
 * Mở phiên điều phối và chọn tài khoản thay thế khi công cụ dòng lệnh báo hết hạn mức (HTTP 429).
 * SQLite lưu trạng thái, số phiên bản của phiên và điểm lưu trước lần đổi hồ sơ.
 * Profile Broker giữ quyền dùng tạm thời (lease) cho thư mục chứa thông tin đăng nhập.
 */
import { randomUUID } from 'node:crypto';
import { fenceOrchestrator, withImmediateTransaction } from '../models/harness_database.mjs';
import { createFileSystemError, isSafeId } from './safe_file_system_operation.mjs';
import { isWorkspaceCompatibleForQuota, latestPhysicalUsage, quotaFloor } from './usage_probes.mjs';
import { evaluateDataBoundaryPolicy, evaluateQuotaPolicy, selectNextPaidProfileByPriority } from './provider_compliance_gate.mjs';

// Chỉ các lỗi lease này cho phép thử hồ sơ tiếp theo. Lỗi khác có thể báo vấn đề cần caller xử lý.
const releasable = ['ERR_PROFILE_LEASE_BUSY', 'ERR_PROFILE_LEASE_STALE', 'ERR_PROCESS_IDENTITY_UNKNOWN', 'ERR_BROKER_BUSY'];

// START_UNKNOWN được giữ như Worker còn hoạt động vì kết quả khởi chạy của tiến trình chưa rõ.
const liveWorker = new Set(['RESERVED', 'RUNNING', 'START_UNKNOWN']);

// Một lần setTimeout của Node.js không nhận được độ trễ lớn hơn giới hạn số nguyên 32 bit tính bằng mili giây.
// Mốc reset xa hơn được chia thành nhiều lần hẹn. Mỗi lần sẽ kiểm tra và đặt tiếp nếu còn sớm.
const MAX_WAKE_TIMER_DELAY_MS = 2_147_483_647;

// Khi hồ sơ vừa báo 429 mà số đo chưa có mốc đặt lại quota, đánh dấu hồ sơ đó nghỉ 60 giây.
const DEFAULT_COOLDOWN_MS = 60_000;

/**
 * Chuyển hàng phiên SQLite sang hình dạng trạng thái mà Core và Controller trả cho caller.
 * @param row Hàng của một phiên OWNER trong bảng sessions.
 * @returns Mã dự án, generation, trạng thái, hồ sơ đang dùng, giờ thức và cờ khóa tạo subagent.
 */
const view = (row) => ({ projectId: row.orchestrator_project_id, orchestratorGeneration: row.orchestrator_generation,
  supervisorState: row.supervisor_state, activeProfileId: row.active_profile_id,
  hibernateUntilUtc: row.hibernate_until_utc, subagentSpawnLocked: Boolean(row.subagent_spawn_locked) });

/**
 * Tạo bộ điều phối tài khoản và khôi phục tài khoản hoặc lịch thử lại từ các phiên đã lưu.
 * Khi tài khoản hết lượt, Harness lưu tình trạng phiên và việc còn dở rồi chuyển sang tài khoản dùng được.
 * Nếu chưa tìm được tài khoản thay thế, phiên tạm chờ. Harness hẹn thử lại khi biết giờ có lượt mới.
 *
 * @param options.db Kết nối SQLite để đọc số liệu hạn mức và lưu trạng thái phiên.
 * @param options.broker Kiểm tra tiến trình và giữ quyền dùng thư mục đăng nhập.
 * @param [options.probes] Đo hạn mức khi thiếu số liệu hoặc thử lại phiên đang chờ. Nếu lần gọi thất bại, dùng số liệu đã lưu.
 * @param options.workers Cung cấp danh sách lượt chạy để ghi lại mã các lượt còn dở khi đổi tài khoản.
 * @param [options.now=Date.now] Lấy giờ hiện tại theo mili giây để xét hạn số liệu và giờ thử lại.
 * @param [options.schedule=setTimeout] Hẹn chạy sau số mili giây đã cho. Trả bộ hẹn giờ hoặc hàm hủy lịch.
 * @param [options.ownerIdentity] Cho biết tiến trình Harness còn chạy không và bắt đầu lúc nào. Mặc định hỏi broker.
 * @param [options.publish] Nhận thông báo về trạng thái phiên. Mặc định bỏ qua thông báo.
 * @param [options.quotaFloorPct=20] Chặn tạo agent con khi số đo còn hiệu lực của tài khoản đang dùng xuống bằng hoặc dưới mức phần trăm này.
 * @returns Các hàm mở phiên, xử lý hạn mức, đọc trạng thái, chờ thao tác đang chạy, dọn lịch thử lại và đóng bộ điều phối.
 * @throws Lỗi đọc dữ liệu, giữ quyền đăng nhập hoặc đặt lịch khi khôi phục phiên.
 */
export function createHarnessSupervisor({ db, broker, probes, workers, now = Date.now, schedule = setTimeout,
  ownerIdentity, publish = () => {}, quotaFloorPct = 20, watchProfileAt = null,
  assertProfileAllowed = () => {}, readProjectDataClassification = () => 'STANDARD',
  readQuotaRevocations = () => [], quotaComplianceRegistry, resolveTransport = () => 'official_cli',
  isSameProviderAutomaticRotationEnabled = null, isOwnerEnabledSameProviderPaidRotation = isSameProviderAutomaticRotationEnabled,
  allowsVerifiedQuotaFailover = () => isSameProviderAutomaticRotationEnabled === null,
  readRotationJitterMilliseconds = () => 20_000 + Math.floor(Math.random() * 25_001),
  readQuotaRotationPlan = (account, snapshot) => snapshot?.planType ?? account.plan_type,
  supportsCheckpointModel = () => false }) {
  // timers giữ thao tác hủy của từng phiên. Pending theo dõi thao tác đang chạy để close của Runtime có thể đợi.
  const timers = new Map();
  const pending = new Set();
  let closed = false;

  // Các câu truy vấn luôn giới hạn theo phiên OWNER hoặc theo cặp hồ sơ-dự án.
  const read = db.prepare("SELECT * FROM sessions WHERE session_id = ? AND role = 'OWNER'");
  const profile = db.prepare(`SELECT * FROM account_profiles WHERE profile_id = ?
    AND (project_id = ? OR project_id = 'global-account-pool'
      OR (provider = 'antigravity' AND profile_id LIKE 'antigravity-wsl-%'))`);

  // Lấy số đo mới nhất và checkpoint mới nhất để quyết định quota hoặc nhận diện lần báo 429 đã ghi xong.
  const latest = db.prepare('SELECT payload_json FROM usage_probe_snapshots WHERE profile_id = ? ORDER BY snapshot_id DESC LIMIT 1');
  const latestLive = db.prepare(`SELECT payload_json FROM usage_probe_snapshots
    WHERE profile_id = ? AND probe_status = 'LIVE' ORDER BY snapshot_id DESC LIMIT 1`);
  const checkpoint = db.prepare('SELECT * FROM orchestrator_checkpoints WHERE session_id = ? ORDER BY orchestrator_generation DESC LIMIT 1');
  const sameProviderProfiles = db.prepare(`SELECT * FROM account_profiles
    WHERE (project_id = ? OR project_id = 'global-account-pool'
      OR (provider = 'antigravity' AND profile_id LIKE 'antigravity-wsl-%'))
      AND provider = ? AND status = 'ACTIVE'
    ORDER BY priority DESC, profile_id ASC`);

  /**
   * Đổi thời điểm mili giây thành chuỗi UTC để lưu vào SQLite.
   * @param [ms=now()] Thời điểm Unix tính bằng mili giây. Nếu bỏ qua, dùng hàm now mà bên gọi đã truyền cho supervisor.
   * @returns Thời điểm ở định dạng ISO UTC.
   * @throws RangeError nếu ms không thể biểu diễn thành ngày hợp lệ.
   */
  const iso = (ms = now()) => new Date(ms).toISOString();

  /**
   * Đọc trạng thái hiện tại của một phiên OWNER.
   * @param options.sessionId Mã phiên cần đọc.
   * @returns Trạng thái công khai đã đổi tên trường từ hàng SQLite.
   * @throws ERR_STALE_ORCHESTRATOR_GENERATION nếu phiên không còn tồn tại hoặc không còn là OWNER.
   */
  function status({ sessionId }) {
    const session = read.get(sessionId);
    if (!session) throw createFileSystemError('ERR_STALE_ORCHESTRATOR_GENERATION');
    return view(session);
  }

  /**
   * Xin quyền dùng thư mục auth của hồ sơ dưới danh tính tiến trình hiện tại.
   * Lease là quyền giữ có hạn, gắn với dự án, PID, thời điểm tiến trình bắt đầu và claim ID của phiên.
   * @param sessionId Mã phiên OWNER dùng làm claim ID.
   * @param selected Hàng hồ sơ đã chọn, gồm project_id, auth_dir và physical_dir_key.
   * @returns Claim kèm khóa thư mục vật lý và leaseVersion để broker xác minh các lần gia hạn hoặc nhả sau này.
   * @throws ERR_PROCESS_IDENTITY_UNKNOWN nếu không xác nhận được tiến trình còn sống.
   * @throws ERR_AUTH_DIR_NOT_ALLOWED nếu thư mục thực tế không khớp physical_dir_key đã lưu.
   *   Các lỗi broker khác được chuyển nguyên trạng cho caller.
   */
  function acquire(sessionId, selected) {
    const inspected = ownerIdentity?.() ?? broker.inspectProcess(process.pid);
    if (inspected?.status !== 'ALIVE') throw createFileSystemError('ERR_PROCESS_IDENTITY_UNKNOWN');
    const identity = { projectId: selected.project_id, ownerPid: process.pid,
      ownerProcessStartMs: inspected.startTimeMs, claimId: sessionId };
    const lease = broker.acquireLease({ ...identity, authDir: selected.auth_dir });
    const claim = { ...identity, physicalDirKey: lease.physicalDirKey, leaseVersion: lease.leaseVersion };
    if (claim.physicalDirKey !== selected.physical_dir_key) {
      // Thư mục auth thực tế đã khác khóa đã lưu. Nhả claim vừa xin trước khi từ chối hồ sơ.
      release(claim);
      throw createFileSystemError('ERR_AUTH_DIR_NOT_ALLOWED');
    }
    return claim;
  }

  /**
   * Khôi phục lease cho phiên ACTIVE khi supervisor khởi động lại hoặc nhận lại cùng hồ sơ.
   * @param session Hàng phiên đang giữ trạng thái ACTIVE.
   * @param selected Hồ sơ đang gắn với phiên, phải còn ở trạng thái ACTIVE.
   * @returns Không có giá trị. Lease được giữ trong broker cho phiên này.
   * @throws Lỗi chọn hồ sơ, định danh tiến trình hoặc broker sau khi thử đưa phiên về IDLE.
   *   Việc đưa phiên về IDLE xóa hồ sơ đang dùng và tăng generation để request cũ không ghi tiếp.
   */
  function restoreActiveLease(session, selected) {
    let lease;
    try {
      if (selected?.status !== 'ACTIVE') throw createFileSystemError('ERR_PROFILE_NOT_FOUND');
      assertProfileAllowed(selected, session.orchestrator_project_id);
      lease = acquire(session.session_id, selected);
      broker.renewLease(lease);
      reconcileClaims(session.session_id, session.orchestrator_project_id, selected.physical_dir_key);
    } catch (error) {
      if (lease) release(lease);
      // Nếu không thể khôi phục lease, ghi lại phiên IDLE trong giao dịch đồng bộ để generation cũ mất hiệu lực.
      withImmediateTransaction(db, () => {
        db.prepare("UPDATE sessions SET supervisor_state='IDLE', active_profile_id=NULL, subagent_spawn_locked=0, hibernate_until_utc=NULL, orchestrator_generation=orchestrator_generation+1 WHERE session_id=? AND orchestrator_generation=? AND supervisor_state='ACTIVE' AND active_profile_id=?")
          .run(session.session_id, session.orchestrator_generation, session.active_profile_id);
      });
      throw error;
    }
  }

  /**
   * Yêu cầu broker bỏ quyền giữ của phiên. Nếu lần nhả báo lỗi, broker có thể tìm thấy mục còn giữ khi đối soát.
   * @param claim Claim đã nhận từ acquire.
   * @returns Không có giá trị.
   */
  function release(claim) {
    try { broker.releaseLease(claim); }
    catch {
      // Nếu nhả quyền giữ không thành công, lần đối soát về sau vẫn có thể thấy mục còn giữ trong broker.
    }
  }

  /**
   * Dọn các claim IDLE cũ của một phiên, nhưng giữ lease tại thư mục đang tiếp tục dùng.
   * @param sessionId Mã phiên có claim cần đối soát.
   * @param projectId Chỉ xét lease thuộc dự án này để không đụng phiên của dự án khác.
   * @param keepKey physical_dir_key cần giữ lại. Truyền null khi thu hồi mọi claim IDLE của phiên.
   * @returns Không có giá trị.
   * @throws Lỗi khi broker không đọc được danh sách lease. Lỗi release từng claim được bỏ qua để đối soát sau.
   */
  function reconcileClaims(sessionId, projectId, keepKey) {
    // Duyệt lease của broker để bỏ claim IDLE của phiên ở hồ sơ cũ trong cùng dự án.
    for (const lease of broker.listLeases()) {
      if (lease.ownerProjectId !== projectId || lease.physicalDirKey === keepKey ||
        !lease.claims.some((claim) => claim.claimId === sessionId && claim.phase === 'IDLE')) continue;
      release({ projectId, claimId: sessionId, physicalDirKey: lease.physicalDirKey,
        ownerPid: lease.ownerPid, ownerProcessStartMs: lease.ownerProcessStartMs, leaseVersion: lease.leaseVersion });
    }
  }

  /**
   * Đọc lại trạng thái từ SQLite rồi phát sự kiện cho Runtime hoặc giao diện.
   * @param session Hàng phiên dùng để xác định session_id cần đọc lại.
   * @returns Trạng thái mới nhất vừa gửi qua callback publish.
   * @throws ERR_STALE_ORCHESTRATOR_GENERATION nếu phiên đã bị xóa. Chuyển tiếp lỗi từ publish.
   */
  function report(session) {
    const data = status({ sessionId: session.session_id });
    publish({ projectId: data.projectId, type: 'orchestrator-state', data });
    return data;
  }

  /**
   * Chặn request cũ bằng generation đang được lưu trên phiên.
   * Harness tăng số phiên bản này khi ghi một lần chuyển do HTTP 429, khi thức lại có hồ sơ dùng được hoặc khi bỏ phiên ACTIVE vì mất quyền dùng.
   * Yêu cầu đến muộn mang số cũ sẽ bị từ chối trước khi ghi vào SQLite.
   * @param sessionId Mã phiên OWNER.
   * @param generation Số nguyên an toàn không âm mà caller đã đọc trước khi gửi request.
   * @returns Hàng phiên hiện tại nếu generation vẫn khớp.
   * @throws ERR_INVALID_ORCHESTRATOR_GENERATION nếu generation sai dạng. ERR_STALE_ORCHESTRATOR_GENERATION nếu đã cũ.
   */
  function assertAtGeneration(sessionId, generation) {
    if (!Number.isSafeInteger(generation) || generation < 0) throw createFileSystemError('ERR_INVALID_ORCHESTRATOR_GENERATION');
    const session = read.get(sessionId);
    if (!session || session.orchestrator_generation !== generation) throw createFileSystemError('ERR_STALE_ORCHESTRATOR_GENERATION');
    return session;
  }

  /**
   * Hủy timer thức lại của một phiên và xóa phiên đó khỏi bảng timers.
   * @param sessionId Mã phiên cần hủy lịch.
   * @returns Không có giá trị.
   * @throws Lỗi nếu hàm hủy lịch do bên gọi cung cấp ném lỗi.
   */
  function cancelWake(sessionId) {
    timers.get(sessionId)?.cancel();
    timers.delete(sessionId);
  }

  /** Kiểm tra hồ sơ trả phí theo chính sách hiện hành, kể cả gói và các lệnh thu hồi của hồ sơ nguồn. */
  function permitsPaidRotation(session, source, candidate, snapshot, rotationEnabled) {
    if (candidate?.status !== 'ACTIVE' || candidate.provider !== source.provider) return false;
    try { assertProfileAllowed(candidate, session.orchestrator_project_id); } catch { return false; }
    return evaluateDataBoundaryPolicy({ dataClassification: readProjectDataClassification(session.orchestrator_project_id),
      targetWorkspace: candidate.workspace_type }).allowed &&
      evaluateQuotaPolicy({ provider: candidate.provider, sourceProvider: source.provider,
        transport: resolveTransport(candidate), registry: quotaComplianceRegistry, revocations: readQuotaRevocations(),
        ownerOptInSameProviderPaidRotation: rotationEnabled && isOwnerEnabledSameProviderPaidRotation?.() === true,
        nowMilliseconds: now(), planType: readQuotaRotationPlan(candidate, readQuotaPlanSnapshot(candidate, snapshot)),
      }).allowed;
  }

  /** Sau 429 dùng gói từ lần LIVE cùng workspace nếu hồ sơ chưa lưu gói. Số đo cũ chỉ xác định gói và lịch reset. */
  function readQuotaPlanSnapshot(account, snapshot) {
    if (snapshot?.probeStatus === 'LIVE' || account.plan_type != null) return snapshot;
    const previousLive = JSON.parse(latestLive.get(account.profile_id)?.payload_json ?? 'null');
    return isWorkspaceCompatibleForQuota(previousLive, account) ? previousLive : snapshot;
  }

  /** Chỉ thêm hồ sơ trả phí có thể chạy model đã lưu. Khi tắt công tắc, chỉ hẹn lại hồ sơ gốc. */
  function listWakeProfiles(session, original) {
    if (!original) return [];
    const originalUsage = JSON.parse(latest.get(original.profile_id)?.payload_json ?? 'null');
    if (!isSameProviderAutomaticRotationEnabled?.() ||
      !permitsPaidRotation(session, original, original, originalUsage, true)) return [original];
    return sameProviderProfiles.all(session.orchestrator_project_id, original.provider).filter((candidate) =>
      candidate.profile_id === original.profile_id || candidate.physical_dir_key !== original.physical_dir_key &&
      supportsCheckpointModel(session, candidate, original) && permitsPaidRotation(session, original, candidate,
        JSON.parse(latest.get(candidate.profile_id)?.payload_json ?? 'null'), true));
  }

  /** Tìm mốc reset tương lai của các cửa sổ thấp nhất trong số đo đang có. */
  function findWaitingProfileReset(snapshot, thresholdPercentage) {
    const resets = ['5h', '7d'].filter((windowName) =>
      snapshot?.windows?.[windowName]?.remainingPct <= thresholdPercentage)
      .map((windowName) => Date.parse(snapshot.windows[windowName].resetAtUtc))
      .filter((deadline) => deadline > now());
    return resets.length ? Math.min(...resets) : null;
  }

  /**
   * Đặt timer gọi lại việc chọn hồ sơ khi phiên đang chờ quota reset.
   * @param session Hàng phiên có trạng thái HIBERNATED_WAITING_RESET.
   * @param [waitUntil=Date.parse(session.hibernate_until_utc)] Thời điểm thức tính bằng mili giây.
   * @returns Không có giá trị. Sau khi hủy lịch cũ, hàm chỉ đặt lịch mới khi supervisor còn mở, phiên đang ngủ và waitUntil hợp lệ.
   * @throws Lỗi từ hàm hủy lịch cũ hoặc hàm schedule khi tạo lịch mới.
   *
   * Timer không tự đổi trạng thái SQLite. Khi đến hạn, resume vẫn kiểm generation trước khi cập nhật phiên.
   */
  function armWake(session, waitUntil = Date.parse(session.hibernate_until_utc)) {
    cancelWake(session.session_id);
    if (closed || session.supervisor_state !== 'HIBERNATED_WAITING_RESET' || !Number.isFinite(waitUntil)) return;
    if (watchProfileAt) {
      const saved = checkpoint.get(session.session_id);
      if (saved?.orchestrator_generation !== session.orchestrator_generation) return;
      const original = profile.get(saved.from_profile_id, session.orchestrator_project_id);
      const rotationReadyAt = Date.parse(JSON.parse(saved.payload_json).rotationReadyAtUtc);
      // Hẹn từng hồ sơ theo số đo của chính nó, giữ thời gian nghỉ đã lưu trong checkpoint.
      for (const account of listWakeProfiles(session, original)) {
        const snapshot = JSON.parse(latest.get(account.profile_id)?.payload_json ?? 'null');
        const isOriginal = account.profile_id === original.profile_id;
        const resetAt = findWaitingProfileReset(snapshot?.staleSnapshot ?? readQuotaPlanSnapshot(account, snapshot), 10);
        const cooldownUntil = Date.parse(account.cooldown_until_utc);
        const earliestAllowed = isOriginal ? cooldownUntil : rotationReadyAt;
        watchProfileAt(account.profile_id, Math.max(resetAt ?? waitUntil,
          Number.isFinite(earliestAllowed) ? earliestAllowed : waitUntil));
      }
      return;
    }
    // Timer có thể chạy trước hạn hoặc bị giới hạn độ trễ. Callback kiểm tra lại giờ rồi mới thức phiên.
    const timer = schedule(() => {
      timers.delete(session.session_id);
      if (now() < waitUntil) {
        armWake(session, waitUntil);
        return;
      }
      void resume({ sessionId: session.session_id, orchestratorGeneration: session.orchestrator_generation }).catch(() => {
        // Request hẹn giờ có thể đã cũ sau khi Owner đổi phiên. SQLite vẫn là nguồn để lần mở tiếp theo khôi phục.
      });
    }, Math.max(1, Math.min(waitUntil - now(), MAX_WAKE_TIMER_DELAY_MS)));

    // Timer không giữ tiến trình Node.js sống chỉ để đợi quota reset.
    timer?.unref?.();

    // Scheduler thử nghiệm có thể trả thẳng hàm hủy. Node.js trả timer để clearTimeout hủy.
    timers.set(session.session_id, { cancel: typeof timer === 'function' ? timer : () => clearTimeout(timer) });
  }

  /**
   * Mở một phiên Orchestrator trên hồ sơ đã chọn hoặc xác nhận lại lease của phiên ACTIVE.
   * start mở hồ sơ cho phiên IDLE. Nếu phiên đã ACTIVE, chỉ yêu cầu mở lại đúng hồ sơ hiện hành được chấp nhận.
   * Số đo quota LIVE hợp lệ ở mức ngưỡng hoặc thấp hơn sẽ khóa việc tạo subagent.
   * @param options.sessionId Mã phiên OWNER.
   * @param options.orchestratorGeneration Số phiên bản của phiên mà bên gọi đã đọc.
   * @param options.projectId Mã dự án phải khớp dự án đang gắn với phiên nếu đã có.
   * @param options.profileId Mã hồ sơ ACTIVE thuộc dự án.
   * @returns Promise trạng thái phiên sau khi mở hoặc sau khi xác nhận lại lease.
   * @throws ERR_INVALID_ORCHESTRATOR_GENERATION hoặc ERR_STALE_ORCHESTRATOR_GENERATION nếu request không còn mới.
   * @throws ERR_PROJECT_MISMATCH, ERR_ORCHESTRATOR_ALREADY_ACTIVE, ERR_ORCHESTRATOR_HIBERNATED,
   *   ERR_PROFILE_NOT_FOUND, lỗi định danh hoặc lỗi broker nếu không thể mở hồ sơ.
   * Tác dụng phụ: lấy lease trước khi ghi SQLite. Nếu giao dịch mở hồ sơ lỗi thì nhả lease vừa lấy.
   * Lần mở mới phát sự kiện trạng thái. Xác nhận cùng hồ sơ ACTIVE chỉ trả trạng thái hiện tại.
   */
  async function start({ sessionId, orchestratorGeneration, projectId, profileId }) {
    const session = assertAtGeneration(sessionId, orchestratorGeneration);
    if (![projectId, profileId].every(isSafeId) ||
      session.orchestrator_project_id && session.orchestrator_project_id !== projectId) throw createFileSystemError('ERR_PROJECT_MISMATCH');
    const selected = profile.get(profileId, projectId);
    assertProfileAllowed(selected, projectId);
    if (session.supervisor_state === 'ACTIVE') {
      if (session.active_profile_id !== profileId) throw createFileSystemError('ERR_ORCHESTRATOR_ALREADY_ACTIVE');
      restoreActiveLease(session, selected);
      return status({ sessionId });
    }
    if (session.supervisor_state !== 'IDLE') throw createFileSystemError('ERR_ORCHESTRATOR_HIBERNATED');
    if (!selected || selected.status !== 'ACTIVE') throw createFileSystemError('ERR_PROFILE_NOT_FOUND');
    const dest = acquire(sessionId, selected);
    try {
      // Callback giao dịch SQLite phải đồng bộ. Đoạn này đọc số đo quota đã lưu trong SQLite.
      withImmediateTransaction(db, () => {
        fenceOrchestrator(db, sessionId, orchestratorGeneration);
        const snapshot = JSON.parse(latest.get(profileId)?.payload_json ?? 'null');
        // quotaFloor chỉ trả số đo LIVE, chưa hết hạn và đúng provider/workspace. Null không bật khóa quota.
        const quota = quotaFloor(snapshot, now(), selected);
        db.prepare("UPDATE sessions SET orchestrator_project_id=?, supervisor_state='ACTIVE', active_profile_id=?, hibernate_until_utc=NULL, subagent_spawn_locked=? WHERE session_id=?")
          .run(projectId, profileId, Number(quota !== null && quota <= quotaFloorPct), sessionId);
      });
    } catch (error) {
      // Lease đã lấy trước giao dịch nên phải nhả nếu lần ghi trạng thái không thành công.
      release(dest);
      throw error;
    }
    return report(session);
  }

  /**
   * Áp dụng số đo quota vào phiên hiện tại. Nếu phiên đang ngủ và nhận số đo LIVE, yêu cầu resume thử đánh thức phiên.
   * @param options.sessionId Mã phiên OWNER.
   * @param options.orchestratorGeneration Generation cần khớp với SQLite.
   * @param options.profileId Hồ sơ sở hữu snapshot đang áp dụng.
   * @param options.snapshot Kết quả đo quota, gồm trạng thái lần đo và hạn mức trong hai khoảng 5 giờ (5h) và 7 ngày (7d).
   * @returns Promise trạng thái phiên sau cập nhật hoặc sau khi resume.
   * @throws ERR_INVALID_ORCHESTRATOR_GENERATION, ERR_STALE_ORCHESTRATOR_GENERATION hoặc ERR_PROFILE_NOT_FOUND.
   *   lỗi broker, SQLite hay publish được chuyển cho caller.
   * Bước cập nhật trực tiếp chỉ đổi subagent_spawn_locked khi hồ sơ dùng chung thư mục đăng nhập và nhà cung cấp,
   * đồng thời số đo quota đạt điều kiện sử dụng. Nếu phiên đang ngủ, lượt resume có thể cập nhật cờ sau khi thử chọn lại hồ sơ.
   */
  async function applyUsage({ sessionId, orchestratorGeneration, profileId, snapshot }) {
    // Chỉ ghi quota sau khi generation khớp. Callback giao dịch không được await.
    const result = withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const target = profile.get(profileId, session.orchestrator_project_id);
      if (!target) throw createFileSystemError('ERR_PROFILE_NOT_FOUND');
      const active = profile.get(session.active_profile_id, session.orchestrator_project_id);
      const sameAuth = active?.physical_dir_key === target.physical_dir_key && active.provider === target.provider;
      const floor = sameAuth ? quotaFloor(snapshot, now(), active) : null;
      if (floor !== null) {
        // Dùng quota thấp hơn giữa 5h và 7d. Chạm ngưỡng thì khóa yêu cầu tạo subagent mới.
        db.prepare('UPDATE sessions SET subagent_spawn_locked=? WHERE session_id=?')
          .run(Number(floor <= quotaFloorPct), sessionId);
      }
      return session;
    });
    const waitingSource = result.supervisor_state === 'HIBERNATED_WAITING_RESET'
      ? profile.get(checkpoint.get(sessionId)?.from_profile_id ?? '', result.orchestrator_project_id) : null;
    if (waitingSource && snapshot?.probeStatus === 'LIVE' && snapshot.ordinaryUsageAllowed === true &&
      listWakeProfiles(result, waitingSource).some((candidate) => candidate.profile_id === profileId)) {
      // Snapshot mới chỉ yêu cầu thử lại. Resume tự chọn hồ sơ và kiểm tra generation thêm lần nữa.
      return resume({ sessionId, orchestratorGeneration, watchdogSnapshot: snapshot, watchdogProfileIdentifier: profileId });
    }
    return report(result);
  }

  /**
   * Xét hồ sơ ACTIVE cùng dự án, nhà cung cấp và loại workspace.
   * Ưu tiên hồ sơ có priority cao hơn, rồi quota cao hơn, rồi mã hồ sơ xếp trước. Dừng khi giữ được lease đầu tiên.
   * @param session Phiên cần đổi hồ sơ hoặc thức lại.
   * @param original Hồ sơ vừa hết quota. Dùng để giới hạn pool và nhận diện thư mục cần tránh khi failover.
   * @param options.cooldown Thời điểm mili giây mà original được phép thử lại. Các hồ sơ khác dùng cooldown đã lưu.
   * @param options.wake Khi true, có thể chọn lại cùng thư mục auth sau khi phiên ngủ chờ reset.
   * @returns Hồ sơ dest và claim hold đã lấy, hoặc cả hai không có khi không còn ứng viên.
   *   wakeAtUtc là reset sớm nhất còn ở tương lai hoặc null.
   * @throws Lỗi đọc SQLite hoặc lỗi broker không thuộc nhóm releasable.
   * Tác dụng phụ: có thể gọi probes cho từng hồ sơ và giữ lease của ứng viên thắng.
   */
  async function evaluatePool(session, original, { cooldown, wake, watchdogSnapshot, watchdogProfileIdentifier,
    rotationReadyAt = null }) {
    const rotationEnabledAtStart = isSameProviderAutomaticRotationEnabled?.() === true;
    const candidatePool = !wake && !rotationEnabledAtStart && allowsVerifiedQuotaFailover()
      ? sameProviderProfiles.all(session.orchestrator_project_id, original.provider) : listWakeProfiles(session, original);

    // Đọc snapshot của từng hồ sơ song song. Lúc thức dậy hoặc chưa có snapshot thì xin phép đo mới.
    const samples = await Promise.all(candidatePool.map(async (item) => {
      const stored = JSON.parse(latest.get(item.profile_id)?.payload_json ?? 'null');
      let snapshot = item.profile_id === watchdogProfileIdentifier ? watchdogSnapshot : stored;
      if (wake && !watchdogSnapshot && typeof probes === 'function') {
        try {
          snapshot = await probes(item);
        } catch {
          // Giữ số đo cũ để xét thời hạn khi công cụ dòng lệnh chưa trả được số đo mới.
          snapshot = stored;
        }
      }
      return { item, snapshot };
    }));
    const nowMs = now();
    const resets = [];
    const candidates = [];
    // Xét từng hồ sơ cùng snapshot. Reset tương lai dùng để hẹn lại, còn quota LIVE quyết định có được chọn.
    const dataClassification = readProjectDataClassification(session.orchestrator_project_id);
    const rotationEnabled = isSameProviderAutomaticRotationEnabled?.() === true;
    const originalUsage = JSON.parse(latest.get(original.profile_id)?.payload_json ?? 'null');
    // Registry xác minh của caller cũ cho phép chuyển ngay sau 429, theo ngưỡng quota cũ của Supervisor.
    const originalCanRotate = (rotationEnabled || !wake && allowsVerifiedQuotaFailover()) &&
      permitsPaidRotation(session, original, original, originalUsage, rotationEnabled);
    const minimumRemainingPercentage = rotationEnabled ? 10 : quotaFloorPct;
    for (const { item: sampledAccount, snapshot } of samples) {
      const item = profile.get(sampledAccount.profile_id, session.orchestrator_project_id);
      if (item?.status !== 'ACTIVE' || item.physical_dir_key !== sampledAccount.physical_dir_key) continue;
      const isOriginal = item.profile_id === original.profile_id;
      if (!isOriginal && (!originalCanRotate || !supportsCheckpointModel(session, item, original) ||
        !permitsPaidRotation(session, original, item, snapshot, rotationEnabled))) continue;
      const trusted = snapshot?.probeStatus === 'LIVE' ? snapshot : snapshot?.staleSnapshot ??
        readQuotaPlanSnapshot(item, snapshot);
      const quota = quotaFloor(snapshot, nowMs, item);
      if ((isOriginal || rotationEnabled) && isWorkspaceCompatibleForQuota(trusted, item)) {
        // Số đo cũ chỉ gợi ý lịch kiểm tra. Chỉ quota LIVE còn hạn mới có thể cấp lease.
        if (isOriginal && !rotationEnabled) {
          for (const key of ['5h', '7d']) {
            const reset = Date.parse(trusted.windows?.[key]?.resetAtUtc);
            if (reset > nowMs) resets.push(reset);
          }
        } else {
          const reset = findWaitingProfileReset(trusted, minimumRemainingPercentage);
          if (reset !== null) resets.push(Math.max(reset, !isOriginal ? rotationReadyAt ?? 0 : 0));
          else if (!isOriginal && rotationReadyAt > nowMs && quota > minimumRemainingPercentage) resets.push(rotationReadyAt);
        }
      }
      const wait = isOriginal && cooldown ? cooldown : Date.parse(item.cooldown_until_utc);
      // Loại hồ sơ nếu số đo cùng thư mục auth báo workspace không khớp hoặc chưa xác minh được.
      const latestPhysicalSnapshot = latestPhysicalUsage(db, item);
      if (latestPhysicalSnapshot?.reason === 'WORKSPACE_MISMATCH' ||
        latestPhysicalSnapshot?.reason === 'WORKSPACE_UNVERIFIED') continue;
      if (quota === null || !(quota > minimumRemainingPercentage) || wait > nowMs ||
        !isOriginal && rotationReadyAt !== null && (!wake || rotationReadyAt > nowMs)) continue;
      if (snapshot.ordinaryUsageAllowed !== true ||
        !evaluateDataBoundaryPolicy({ dataClassification, targetWorkspace: item.workspace_type }).allowed) continue;
      if (!wake && item.physical_dir_key === original.physical_dir_key) continue;
      try { assertProfileAllowed(item, session.orchestrator_project_id); } catch { continue; }
      candidates.push({ item, quota, snapshot });
    }

    // Ưu tiên số lớn trước. Nếu hòa, chọn quota cao hơn rồi ID hồ sơ theo thứ tự ổn định.
    candidates.sort((a, b) => b.item.priority - a.item.priority || b.quota - a.quota ||
      Buffer.compare(Buffer.from(a.item.profile_id), Buffer.from(b.item.profile_id)));
    let dest;
    let hold;
    // Thử theo thứ tự đã xếp. Lỗi lease bận hoặc định danh chưa rõ cho phép sang hồ sơ kế tiếp.
    const candidatesForRotation = candidates.map(({ item, snapshot }) => ({
      profile: item, snapshot: { ...snapshot, planType: readQuotaRotationPlan(item, snapshot) },
      transport: resolveTransport(item), modelSupported: true,
    }));
    const quotaOptions = { sourceProvider: original.provider, dataClassification, nowMilliseconds: nowMs,
      registry: quotaComplianceRegistry, revocations: readQuotaRevocations(),
      ownerOptInSameProviderPaidRotation: rotationEnabled && isOwnerEnabledSameProviderPaidRotation?.() === true,
      minimumRemainingPercentage: Math.max(10, minimumRemainingPercentage) };
    while (wake ? candidates.length > 0 : originalCanRotate && candidatesForRotation.length > 0) {
      const item = wake ? candidates.shift().item : selectNextPaidProfileByPriority(candidatesForRotation, quotaOptions);
      if (!item) break;
      if (!wake) candidatesForRotation.splice(candidatesForRotation.findIndex((candidate) => candidate.profile === item), 1);
      try {
        hold = acquire(session.session_id, item);
        dest = item;
        break;
      } catch (err) {
        if (!releasable.includes(err.code)) throw err;
      }
    }
    return {
      dest,
      hold,
      wakeAtUtc: iso(resets.length ? Math.min(...resets) : nowMs + DEFAULT_COOLDOWN_MS),
      policyBlockedReason: !wake && !originalCanRotate
        ? 'POLICY_SAME_PROVIDER_AUTOMATIC_ROTATION_BLOCKED'
        : null,
    };
  }

  /**
   * Xử lý tín hiệu HTTP 429: đổi sang hồ sơ cùng pool hoặc lưu phiên chờ quota reset.
   * Checkpoint giữ generation mới, hồ sơ nguồn/đích, ID Worker còn hoạt động, steering chưa dùng và cursor của caller.
   * @param options.sessionId Mã phiên OWNER nhận tín hiệu hết quota.
   * @param options.orchestratorGeneration Generation tại thời điểm caller nhận HTTP 429.
   * @param options.profileId Hồ sơ đang chạy khi nhận tín hiệu.
   * @param [options.contextCursor=null] Mã mốc bên gọi gửi để nhận diện tín hiệu lặp. Nếu khác null, mã có 1–200 ký tự trong A–Z, a–z, 0–9 hoặc . _ : # -.
   * @returns Promise trạng thái sau khi đổi hồ sơ, chuyển sang ngủ hoặc nhận ra checkpoint này đã được ghi trước đó.
   * @throws ERR_INVALID_QUOTA_SIGNAL nếu profileId/cursor không hợp lệ hoặc phiên không còn chạy trên profileId.
   * @throws ERR_INVALID_ORCHESTRATOR_GENERATION, ERR_STALE_ORCHESTRATOR_GENERATION hoặc ERR_PROFILE_NOT_FOUND.
   *   lỗi SQLite và broker khác được chuyển cho caller.
   * Tác dụng phụ: có thể giữ lease hồ sơ đích, lưu cooldown/checkpoint/trạng thái trong một giao dịch,
   *   nhả claim cũ, đặt timer và phát sự kiện trạng thái.
   */
  async function transition429({ sessionId, orchestratorGeneration, profileId, contextCursor = null }) {
    // Cursor được lưu bền trong checkpoint nên giới hạn ký tự và độ dài ngay khi nhận tín hiệu.
    if (!isSafeId(profileId) || (contextCursor !== null &&
      (typeof contextCursor !== 'string' || !/^[A-Za-z0-9_.:#-]{1,200}$/.test(contextCursor)))) {
      throw createFileSystemError('ERR_INVALID_QUOTA_SIGNAL');
    }
    const session = read.get(sessionId);
    const previous = checkpoint.get(sessionId);
    // Cho phép retry chỉ khi generation kế tiếp đã ghi đúng profile nguồn và cursor của tín hiệu trước.
    if (Number.isSafeInteger(orchestratorGeneration) && session?.orchestrator_generation === orchestratorGeneration + 1 &&
      previous?.orchestrator_generation === session.orchestrator_generation && previous.from_profile_id === profileId &&
      JSON.parse(previous.payload_json).contextCursor === contextCursor) {
      const keep = profile.get(session.active_profile_id, session.orchestrator_project_id)?.physical_dir_key;
      reconcileClaims(sessionId, session.orchestrator_project_id, keep);
      return status({ sessionId });
    }
    // Ngoài trường hợp retry đã ghi xong, chỉ nhận đúng generation caller đã đọc.
    assertAtGeneration(sessionId, orchestratorGeneration);
    if (session.supervisor_state !== 'ACTIVE' || session.active_profile_id !== profileId) throw createFileSystemError('ERR_INVALID_QUOTA_SIGNAL');
    const original = profile.get(profileId, session.orchestrator_project_id);
    if (!original) throw createFileSystemError('ERR_PROFILE_NOT_FOUND');
    const prior = JSON.parse(latest.get(profileId)?.payload_json ?? 'null');
    // Hai cửa sổ 5h/7d có thể reset khác giờ. Dùng mốc tương lai sớm nhất làm cooldown.
    const resetSnapshot = prior?.staleSnapshot ?? readQuotaPlanSnapshot(original, prior);
    const reset = ['5h', '7d'].map((key) => Date.parse(resetSnapshot?.windows?.[key]?.resetAtUtc))
      .filter((ms) => ms > now());
    const cooldown = reset.length ? Math.min(...reset) : now() + DEFAULT_COOLDOWN_MS;
    // Chọn hồ sơ và lấy lease trước giao dịch. Generation sẽ được kiểm tra lại sau bước chờ này.
    const rotationReadyAt = isSameProviderAutomaticRotationEnabled?.() === true
      ? now() + readRotationJitterMilliseconds() : null;
    const target = await evaluatePool(session, original, { cooldown, wake: false, rotationReadyAt });
    try {
      if (closed) throw createFileSystemError('ERR_ORCHESTRATOR_CLOSING');
      // Callback giao dịch phải đồng bộ. Fence ngăn quyết định chọn hồ sơ cũ ghi đè phiên vừa đổi.
      withImmediateTransaction(db, () => {
        // Lúc đợi đo quota, phiên có thể đã đổi đời điều phối. Kiểm lại trước khi ghi mốc và đổi tài khoản.
        const fenced = fenceOrchestrator(db, sessionId, orchestratorGeneration);
        if (fenced.active_profile_id !== profileId || fenced.supervisor_state !== 'ACTIVE') throw createFileSystemError('ERR_INVALID_QUOTA_SIGNAL');
        // Ghi ID Worker còn chạy hoặc chưa rõ đã khởi chạy. Checkpoint không dừng các Worker này.
        const activeWorkerIds = workers.listWorkers({ projectId: session.orchestrator_project_id })
          .filter((item) => liveWorker.has(item.state)).map((item) => item.runId);

        // Giữ ID steering chưa tiêu thụ thuộc dự án có Worker hoặc gắn trực tiếp với phiên Owner này.
        const pendingSteeringIds = db.prepare(`
          SELECT s.steering_id FROM steering_events s JOIN tasks t ON t.task_id=s.task_id
          WHERE s.state<>'CONSUMED' AND json_extract(t.project_context_json,'$.projectPath') IN (
            SELECT json_extract(t2.project_context_json,'$.projectPath') FROM tasks t2
            JOIN worker_runs w ON w.task_id=t2.task_id WHERE w.project_id=?
          ) OR s.state<>'CONSUMED' AND s.session_id=? ORDER BY s.rowid
        `).all(session.orchestrator_project_id, sessionId).map((row) => row.steering_id);
        const next = orchestratorGeneration + 1;
        if (!Number.isSafeInteger(next)) throw createFileSystemError('ERR_INVALID_ORCHESTRATOR_GENERATION');

        // Ghi cooldown, checkpoint và trạng thái phiên trong cùng transaction để lần mở sau thấy đủ một mốc.
        const wakeAtUtc = target.dest ? null : target.wakeAtUtc;
        const checkpointPayload = {
          activeWorkerIds,
          pendingSteeringIds,
          contextCursor,
          ...(rotationReadyAt !== null ? { rotationReadyAtUtc: iso(rotationReadyAt) } : {}),
          ...(target.policyBlockedReason ? { policyBlockedReason: target.policyBlockedReason } : {}),
        };
        db.prepare('UPDATE account_profiles SET cooldown_until_utc=? WHERE profile_id=?').run(iso(cooldown), profileId);
        db.prepare('INSERT INTO orchestrator_checkpoints VALUES (?,?,?,?,?,?,?,?,?,?)').run(randomUUID(), sessionId,
          session.orchestrator_project_id, next, 'ORCHESTRATOR_CHECKPOINT', profileId, target.dest?.profile_id ?? null,
          wakeAtUtc, JSON.stringify(checkpointPayload), iso());
        db.prepare('UPDATE sessions SET orchestrator_generation=?, supervisor_state=?, active_profile_id=?, hibernate_until_utc=?, subagent_spawn_locked=? WHERE session_id=?')
          .run(next, target.dest ? 'ACTIVE' : 'HIBERNATED_WAITING_RESET', target.dest?.profile_id ?? null, wakeAtUtc,
            Number(!target.dest), sessionId);
      });
    } catch (error) {
      // Hồ sơ đích đã được giữ trước transaction. Nếu ghi thất bại thì nhả claim để không chiếm thư mục auth.
      if (target.hold) release(target.hold);
      throw error;
    }
    // Sau commit, giữ lease của hồ sơ đích hoặc đặt lại timer từ giờ thức đã lưu trong phiên.
    reconcileClaims(sessionId, session.orchestrator_project_id, target.dest?.physical_dir_key);
    const next = read.get(sessionId);
    armWake(next);
    return report(next);
  }

  /**
   * Thử đánh thức phiên đang chờ reset và chọn lại trong pool cùng hãng/workspace.
   * @param options.sessionId Mã phiên OWNER.
   * @param options.orchestratorGeneration Generation phải còn khớp trước và trong giao dịch.
   * @returns Promise trạng thái hiện tại nếu phiên đang ở trạng thái khác HIBERNATED_WAITING_RESET, hoặc trạng thái sau lần thử chọn hồ sơ.
   * @throws ERR_INVALID_ORCHESTRATOR_GENERATION, ERR_STALE_ORCHESTRATOR_GENERATION,
   *   ERR_PROFILE_NOT_FOUND hoặc ERR_ORCHESTRATOR_ALREADY_ACTIVE nếu trạng thái đổi trong lúc chờ.
   *   Lỗi broker, SQLite hay publish khác được chuyển cho caller.
   * Nếu có probes, hàm gọi nó để lấy số đo mới. Nếu tìm được hồ sơ dùng được, hàm giữ lease và tăng generation.
   * Hàm đối soát claim và phát trạng thái. Nếu vẫn phải chờ, chỉ đặt lịch khi có mốc reset hợp lệ.
   */
  async function wakeOrchestrator({ sessionId, orchestratorGeneration, watchdogSnapshot, watchdogProfileIdentifier }) {
    const session = assertAtGeneration(sessionId, orchestratorGeneration);
    if (session.supervisor_state !== 'HIBERNATED_WAITING_RESET') return status({ sessionId });
    const previous = checkpoint.get(sessionId);
    const original = profile.get(previous?.from_profile_id ?? '', session.orchestrator_project_id);
    if (!original) throw createFileSystemError('ERR_PROFILE_NOT_FOUND');
    // Khi có hàm probes, evaluatePool xin số đo mới. Nếu lần đo ném lỗi, hàm dùng lại số đo đã lưu.
    const savedRotationDeadline = Date.parse(JSON.parse(previous.payload_json).rotationReadyAtUtc);
    const target = await evaluatePool(session, original, { wake: true, watchdogSnapshot, watchdogProfileIdentifier,
      rotationReadyAt: Number.isFinite(savedRotationDeadline) ? savedRotationDeadline : null });
    try {
      if (closed) throw createFileSystemError('ERR_ORCHESTRATOR_CLOSING');
      // Phiên có thể đã được request khác thức trong lúc probe. Kiểm lại trạng thái trước khi ghi.
      withImmediateTransaction(db, () => {
        const fenced = fenceOrchestrator(db, sessionId, orchestratorGeneration);
        if (fenced.supervisor_state !== 'HIBERNATED_WAITING_RESET') throw createFileSystemError('ERR_ORCHESTRATOR_ALREADY_ACTIVE');

        // Chỉ tăng generation khi có hồ sơ dùng được. Nếu chưa tìm thấy, giữ generation hiện tại cho lần thử tiếp theo.
        const next = orchestratorGeneration + Number(Boolean(target.dest));
        if (!Number.isSafeInteger(next)) throw createFileSystemError('ERR_INVALID_ORCHESTRATOR_GENERATION');
        db.prepare('UPDATE sessions SET orchestrator_generation=?, supervisor_state=?, active_profile_id=?, hibernate_until_utc=?, subagent_spawn_locked=? WHERE session_id=?')
          .run(next, target.dest ? 'ACTIVE' : session.supervisor_state, target.dest?.profile_id ?? null,
            target.dest ? null : target.wakeAtUtc, Number(!target.dest), sessionId);
      });
    } catch (error) {
      // Nếu phiên đổi trạng thái trong lúc probe, trả lease ứng viên về broker.
      if (target.hold) release(target.hold);
      throw error;
    }

    // Giữ lease đích sau khi SQLite ghi thành công. Nếu chưa có hồ sơ, armWake chỉ hẹn lại khi có mốc reset dùng được.
    reconcileClaims(sessionId, session.orchestrator_project_id, target.dest?.physical_dir_key);
    const next = read.get(sessionId);
    armWake(next);
    return report(next);
  }

  /**
   * Từ chối lượt xử lý 429 hoặc thức lại mới khi supervisor đã đóng. Khi còn mở, theo dõi Promise đến lúc hoàn tất.
   * @param operation Hàm async thực hiện một lần đổi trạng thái.
   * @param args Tham số operation nhận, thường có sessionId và orchestratorGeneration.
   * @returns Promise gốc để caller nhận kết quả hoặc lỗi của operation.
   * @throws ERR_ORCHESTRATOR_CLOSING nếu close đã chặn thao tác mới.
   * Tác dụng phụ: thêm Promise vào pending rồi xóa khỏi đó dù Promise thành công hay thất bại.
   */
  function scheduleOperation(operation, args) {
    if (closed) return Promise.reject(createFileSystemError('ERR_ORCHESTRATOR_CLOSING'));
    const promise = operation(args);
    pending.add(promise);
    // Dọn khỏi danh sách chờ ở cả hai nhánh để lỗi một thao tác không giữ shutdown lại.
    promise.then(() => pending.delete(promise), () => pending.delete(promise));
    return promise;
  }

  // Mỗi sessionId có một hàng đợi riêng. Hai phiên khác nhau vẫn có thể xử lý song song.
  const transitions = new Map();

  /**
   * Chạy lần lượt các thay đổi của cùng một phiên để 429 và wake không ghi đè nhau.
   * @param operation Hàm chuyển trạng thái cần chạy.
   * @param args Tham số của operation. Trường sessionId chọn hàng đợi cần chạy.
   * @returns Promise của lần chạy này, sau khi thao tác trước đó trong cùng phiên kết thúc.
   * @throws ERR_ORCHESTRATOR_CLOSING nếu supervisor đã đóng, hoặc lỗi do operation của lượt này trả về.
   * Tác dụng phụ: đăng ký và gỡ Promise của phiên trong transitions.
   */
  function transition(operation, args) {
    const key = args.sessionId;
    const running = transitions.get(key);

    // Sau khi lượt trước kết thúc dù lỗi hay thành công, mới chạy yêu cầu kế tiếp của phiên này.
    if (running) return running.then(() => transition(operation, args), () => transition(operation, args));
    const promise = scheduleOperation(operation, args);
    transitions.set(key, promise);
    // Xóa khóa hàng đợi khi lượt này kết thúc để lần gọi sau có thể bắt đầu.
    promise.then(() => transitions.delete(key), () => transitions.delete(key));
    return promise;
  }

  /**
   * Đưa tín hiệu HTTP 429 vào hàng đợi riêng của phiên.
   * @param args Các trường sessionId, orchestratorGeneration, profileId và contextCursor tùy chọn.
   * @returns Promise trạng thái khi đổi hồ sơ hoặc chuyển sang chờ reset. Tín hiệu đã ghi checkpoint trả về trạng thái hiện tại.
   * @throws ERR_ORCHESTRATOR_CLOSING khi supervisor đã đóng, hoặc lỗi kiểm tín hiệu, generation hay lưu trạng thái từ transition429.
   * Tác dụng phụ: có thể giữ lease, lưu checkpoint, đổi trạng thái và đặt timer.
   */
  const handleQuota429 = (args) => transition(transition429, args);

  /**
   * Đưa yêu cầu thức lại vào cùng hàng đợi với các lần đổi trạng thái của phiên.
   * @param args Mã phiên và orchestratorGeneration cần kiểm tra.
   * @returns Promise trạng thái sau khi thử chọn hồ sơ.
   * @throws ERR_ORCHESTRATOR_CLOSING khi supervisor đã đóng, hoặc lỗi generation, broker hay SQLite từ wakeOrchestrator.
   * Tác dụng phụ: có thể gọi probe, giữ lease và cập nhật giờ thức hoặc trạng thái phiên.
   */
  const resume = (args) => transition(wakeOrchestrator, args);

  /** Khôi phục đúng phiên đang chờ hồ sơ vừa đo, dùng lại snapshot single-flight. */
  async function acceptWatchdogSnapshot(profileIdentifier, snapshot) {
    if (closed || snapshot?.probeStatus !== 'LIVE' || snapshot.ordinaryUsageAllowed !== true) return;
    const sessions = db.prepare("SELECT * FROM sessions WHERE supervisor_state = 'HIBERNATED_WAITING_RESET'").all();
    await Promise.allSettled(sessions.filter((session) => {
      const original = profile.get(checkpoint.get(session.session_id)?.from_profile_id ?? '', session.orchestrator_project_id);
      return listWakeProfiles(session, original).some((candidate) => candidate.profile_id === profileIdentifier);
    }).map((session) => resume({
      sessionId: session.session_id, orchestratorGeneration: session.orchestrator_generation,
      watchdogSnapshot: snapshot, watchdogProfileIdentifier: profileIdentifier,
    })));
  }

  // Khi khởi tạo, nạp timer cho phiên ngủ và xác minh lease cho phiên ACTIVE trước khi nhận request mới.
  for (const session of db.prepare("SELECT * FROM sessions WHERE supervisor_state<>'IDLE'").all()) {
    if (session.supervisor_state === 'HIBERNATED_WAITING_RESET') armWake(session);
    else {
      try { restoreActiveLease(session, profile.get(session.active_profile_id, session.orchestrator_project_id)); }
      catch (error) {
        // restoreActiveLease đã đưa phiên về IDLE thì tiếp tục khởi động. Nếu vẫn ACTIVE, lỗi phải dừng khởi tạo.
        if (read.get(session.session_id)?.supervisor_state === 'ACTIVE') throw error;
      }
    }
  }

  return {
    start, applyUsage, handleQuota429, resume, status, acceptWatchdogSnapshot,
    /**
     * Chờ mọi thao tác đã có trong pending tại thời điểm gọi, kể cả thao tác kết thúc bằng lỗi.
     * @returns Promise danh sách kết quả fulfilled/rejected. Thao tác mới thêm sau lần gọi không nằm trong snapshot này.
     */
    waitForIdle: () => Promise.allSettled([...pending]),
    /**
     * Thu hồi lịch thức và các claim IDLE của phiên vừa bị đăng xuất hoặc thu hồi quyền.
     * @param options.sessionId Mã phiên cần dọn.
     * @param [options.projectId] Dự án giới hạn việc tìm claim. Nếu thiếu thì chỉ hủy timer.
     * @returns Không có giá trị.
     * Hủy lịch thức. Nếu có projectId, nhả claim IDLE của phiên trong dự án đó.
     * @throws Lỗi từ hàm hủy lịch hoặc khi broker không đọc được danh sách lease.
     */
    revokeSession({ sessionId, projectId }) {
      cancelWake(sessionId);
      if (projectId) reconcileClaims(sessionId, projectId, null);
    },
    /**
     * Chặn lượt xử lý 429 hoặc thức lại mới và hủy mọi lịch thức khi Runtime đóng.
     * @returns Không có giá trị. Các thao tác đang chạy tiếp tục cho đến khi Promise của chúng kết thúc.
     * Runtime đợi waitForIdle trước khi đóng broker và SQLite để các thao tác này còn dùng được hai tài nguyên đó.
     * @throws Lỗi nếu hàm hủy timer được scheduler cung cấp ném lỗi.
     */
    close() {
      closed = true;
      // Hủy lịch từng phiên. Runtime sẽ chờ pending riêng trước khi đóng broker và SQLite.
      for (const sessionId of timers.keys()) cancelWake(sessionId);
    },
  };
}
