/** Quản lý các không gian Antigravity và đăng nhập Google trong hộp thoại tài khoản. */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  isAntigravityWindowsSubsystemEnvironment, isAntigravityWindowsSubsystemSignIn,
  type AntigravityWindowsSubsystemEnvironment, type AntigravityWindowsSubsystemSignIn,
} from '../contracts/account_usage.ts';
import { isList, isNonemptyText, isRecord } from '../contracts/workspace_state.ts';
import { describeRequestError, endpoint, HarnessRequestError, type HarnessClient } from '../services/harness_client.ts';

interface AntigravityEnvironmentProperties {
  client: HarnessClient;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  setErrorMessage: (message: string) => void;
  setSignInMessage: (message: string) => void;
  onRefresh: () => Promise<void>;
  onDiscover: (refresh?: boolean) => Promise<void>;
}

const environmentsPath = '/api/account-profiles/antigravity/wsl-environments';
const bindingsPath = '/api/account-profiles/antigravity/wsl-bindings';
const signInPath = environmentsPath + '/sign-in';
const signInPollMilliseconds = 1500;
const linkRelationshipAttribute = 'rel';
const errorMessages: Record<string, string> = {
  ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_COMMAND_FAILED: 'Không gian chưa hoàn tất thao tác. Hãy quét lại để kiểm tra trạng thái rồi thử lại.',
  ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_DISTRIBUTION_EXISTS: 'Tên nội bộ này đã được dùng. Hãy chọn tên khác.',
  ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_NO_TEMPLATE_AVAILABLE: 'Chưa tìm thấy không gian đã cài Antigravity để tạo ô mới. Hãy cài Antigravity trong một không gian riêng rồi quét lại.',
  ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PERSONAL_LINUX_PROTECTED: 'Harness bảo vệ môi trường Linux cá nhân này.',
  ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_REPLACE_REQUIRED: 'Không gian này chưa được xác nhận là ô trống. Hãy quét lại hoặc chọn Đổi tài khoản Google.',
  ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_FAILED: 'Chưa mở được đăng nhập Google. Hãy quét lại không gian rồi thử lại.',
  ERROR_INVALID_ANTIGRAVITY_DISTRIBUTION_UNVERIFIED: 'Hãy quét lại không gian để xác nhận có Antigravity trước khi xóa.',
  ERROR_INVALID_ANTIGRAVITY_AUTHORIZATION_CODE: 'Mã xác thực không hợp lệ. Hãy sao chép lại mã từ Google.',
  ERROR_INVALID_ANTIGRAVITY_LINUX_USER: 'Chưa xác định được người dùng của không gian. Hãy điền thông tin trong Chi tiết kỹ thuật.',
  ERROR_INVALID_ANTIGRAVITY_NICKNAME: 'Hãy dùng tên gợi nhớ ngắn hơn hoặc bỏ ký tự ẩn.',
  ERROR_ANTIGRAVITY_LABEL_CONTAINS_EMAIL: 'Hãy dùng tên gợi nhớ riêng, ví dụ “Tài khoản công việc”.',
  ERROR_ANTIGRAVITY_INSPECT_STALE: 'Không gian vừa thay đổi. Hãy quét lại để lấy kết quả hiện tại.',
  ERROR_ANTIGRAVITY_UI_CACHE_UNSAFE: 'Harness chưa xác minh được quyền riêng tư của nơi lưu thông tin tài khoản.',
  ERROR_ANTIGRAVITY_UI_CACHE_FULL: 'Danh sách đã đủ 512 không gian được lưu. Hãy dùng lại một ô trống hoặc xóa một không gian không còn cần.',
  ERROR_PROFILE_IN_USE_BY_ACTIVE_TASK: 'Tài khoản đang được dùng. Hãy chờ tác vụ kết thúc trước khi thay đổi.',
};

const inspectionNotes: Record<string, string> = {
  LINUX_USER_NOT_FOUND: 'Hãy mở Chi tiết kỹ thuật, điền người dùng và kiểm tra lại.',
  INSPECT_TIMEOUT: 'Chưa nhận diện được tài khoản trong thời gian chờ. Bạn có thể quét lại.',
  INSPECT_PARSE_FAILED: 'Chưa đọc được thông tin tài khoản. Bạn có thể quét lại.',
};

/** Trả lỗi tiếng Việt cho thao tác trên một không gian tài khoản. */
function describeEnvironmentError(error: unknown): string {
  return error instanceof HarnessRequestError && Object.hasOwn(errorMessages, error.code)
    ? errorMessages[error.code] ?? describeRequestError(error) : describeRequestError(error);
}

/** Chỉ tái dùng ô chưa liên kết đã được xác nhận có Antigravity và chưa đăng nhập. */
function isReusableEnvironment(environment: AntigravityWindowsSubsystemEnvironment): boolean {
  return environment.isWsl2 && !environment.bindingId && environment.hasAntigravityCli === true &&
    Boolean(environment.inspectedAtUtc) && !environment.accountEmail && environment.inspectReason === 'NOT_SIGNED_IN';
}

/** Hiện email, gói và thao tác tài khoản trong vòng đời của một hộp thoại. */
export function AntigravityWindowsSubsystemEnvironments({
  client, saving, setSaving, setErrorMessage, setSignInMessage, onRefresh, onDiscover,
}: AntigravityEnvironmentProperties) {
  const [environments, setEnvironments] = useState<AntigravityWindowsSubsystemEnvironment[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [inspectingName, setInspectingName] = useState('');
  const [signIn, setSignIn] = useState<AntigravityWindowsSubsystemSignIn | null>(null);
  const [authorizationCode, setAuthorizationCode] = useState('');
  const [nicknameEditor, setNicknameEditor] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const environmentList = useRef<AntigravityWindowsSubsystemEnvironment[]>([]);
  const dialogLifetime = useRef<AbortController | null>(null);
  const scanInProgress = useRef<Promise<void> | null>(null);
  const activeLoginIdentifier = useRef('');
  const completedLogins = useRef(new Set<string>());
  const actionRunning = useRef(false);
  const refreshCallbacks = useRef({ onRefresh, onDiscover });
  refreshCallbacks.current = { onRefresh, onDiscover };

  /** Nhận danh sách đã qua type guard và bỏ phản hồi của hộp thoại đã đóng. */
  const applyEnvironments = useCallback((value: unknown, signal: AbortSignal) => {
    if (!isRecord(value) || !isList(value.environments, isAntigravityWindowsSubsystemEnvironment)) {
      throw new Error('Máy chủ trả danh sách không gian không hợp lệ.');
    }
    if (!signal.aborted) {
      environmentList.current = value.environments;
      setEnvironments(value.environments);
    }
    return value.environments;
  }, []);

  /** Làm mới thẻ tài khoản và các vị trí chọn mô hình sau thay đổi liên kết. */
  const refreshProfiles = useCallback(async () => {
    const callbacks = refreshCallbacks.current;
    await Promise.allSettled([callbacks.onRefresh(), callbacks.onDiscover(true)]);
  }, []);

  /** Quét đúng một ô, dùng user đã xác nhận hoặc user do Owner nhập trong mục kỹ thuật. */
  const inspectEnvironment = useCallback(async (
    distributionName: string, signal: AbortSignal, linuxUser?: string,
  ) => {
    if (signal.aborted) return null;
    setInspectingName(distributionName);
    try {
      const result = await client.request(environmentsPath + '/inspect', {
        body: { distributionName, ...(linuxUser ? { linuxUser } : {}) }, signal,
      });
      applyEnvironments(result, signal);
      const environment = isRecord(result) && isAntigravityWindowsSubsystemEnvironment(result.environment)
        ? result.environment : null;
      if (!signal.aborted && environment?.bindingId) await refreshProfiles();
      return signal.aborted ? null : environment;
    } finally {
      if (!signal.aborted) setInspectingName('');
    }
  }, [applyEnvironments, client, refreshProfiles]);

  /** Dùng một lượt quét tuần tự chung cho lúc mở, quét tất cả và lúc thêm tài khoản. */
  const scanEnvironments = useCallback((targets: AntigravityWindowsSubsystemEnvironment[], signal: AbortSignal) => {
    if (scanInProgress.current) return scanInProgress.current;
    if (!targets.length || signal.aborted) return Promise.resolve();
    setScanning(true);
    const scan = (async () => {
      // Chờ từng ô trả kết quả rồi mới gửi yêu cầu cho ô tiếp theo.
      for (const environment of targets) {
        if (signal.aborted) break;
        try {
          await inspectEnvironment(environment.distributionName, signal, environment.detectedLinuxUser ?? undefined);
        } catch (error) {
          if (!signal.aborted) setErrorMessage(describeEnvironmentError(error));
        }
      }
    })();
    scanInProgress.current = scan;
    void scan.finally(() => {
      if (scanInProgress.current === scan) scanInProgress.current = null;
      if (!signal.aborted) setScanning(false);
    });
    return scan;
  }, [inspectEnvironment, setErrorMessage]);

  useEffect(() => {
    const lifetime = new AbortController();
    dialogLifetime.current = lifetime;
    setLoading(true);
    void client.request(environmentsPath, { signal: lifetime.signal }).then((result) => {
      if (lifetime.signal.aborted) return;
      const initialEnvironments = applyEnvironments(result, lifetime.signal);
      setLoading(false);
      void scanEnvironments(initialEnvironments.filter((environment) =>
        environment.isWsl2 && environment.inspectedAtUtc == null), lifetime.signal);
    }).catch((error: unknown) => {
      if (lifetime.signal.aborted) return;
      setErrorMessage(describeEnvironmentError(error));
      setLoading(false);
    });
    return () => {
      lifetime.abort();
      scanInProgress.current = null;
      const loginId = activeLoginIdentifier.current;
      activeLoginIdentifier.current = '';
      if (actionRunning.current || completedLogins.current.has(loginId)) {
        actionRunning.current = false;
        setSaving(false);
      }
      if (loginId) void client.request(signInPath + '/cancel', { body: { loginId } }).catch(() => undefined);
    };
  }, [applyEnvironments, client, scanEnvironments, setErrorMessage, setSaving]);

  /** Liên kết một ô bằng danh tính backend vừa nhận diện, rồi làm mới các thẻ dùng chung. */
  const bindEnvironment = useCallback(async (environment: AntigravityWindowsSubsystemEnvironment, signal: AbortSignal) => {
    if (!environment.detectedLinuxUser) throw new Error('Hãy điền người dùng trong Chi tiết kỹ thuật và kiểm tra lại.');
    await client.request(bindingsPath, {
      body: { distributionName: environment.distributionName, linuxUser: environment.detectedLinuxUser }, signal,
    });
    if (signal.aborted) return;
    await Promise.all([client.request(environmentsPath, { signal }).then((result) => applyEnvironments(result, signal)),
      refreshProfiles()]);
  }, [applyEnvironments, client, refreshProfiles]);

  const signInIdentifier = signIn?.loginId;
  useEffect(() => {
    const lifetime = dialogLifetime.current;
    if (!signInIdentifier || !lifetime) return;
    const signal = lifetime.signal;
    let polling = true;
    let timer: number | undefined;

    /** Theo cùng loginId đến kết quả cuối và chỉ bắt đầu tự liên kết một lần. */
    async function pollSignIn(loginId: string) {
      try {
        const result = await client.request(endpoint(signInPath, { loginId }), { signal });
        if (!polling || signal.aborted || activeLoginIdentifier.current !== loginId) return;
        if (!isAntigravityWindowsSubsystemSignIn(result) || result.loginId !== loginId) {
          throw new Error('Máy chủ trả trạng thái đăng nhập không hợp lệ.');
        }
        setSignIn(result);
        if (result.state === 'COMPLETED' && !completedLogins.current.has(loginId)) {
          completedLogins.current.add(loginId);
          setSaving(true);
          setAuthorizationCode('');
          setSignInMessage('Bước 3/3: Đang nhận diện và liên kết tài khoản…');
          try {
            const environment = await inspectEnvironment(result.distributionName, signal, result.linuxUser);
            if (!environment?.accountEmail) throw new Error('Chưa nhận diện được Gmail. Hãy mở Tùy chọn khác để quét lại.');
            await bindEnvironment(environment, signal);
            if (!signal.aborted && activeLoginIdentifier.current === loginId) {
              setSignInMessage('Bước 3/3: Đã nhận diện ' + environment.accountEmail + ' và liên kết vào Harness!');
            }
          } catch (error) {
            if (!signal.aborted) {
              setSignInMessage('Đã đăng nhập Google. Không gian vẫn được giữ để hoàn tất liên kết.');
              setErrorMessage(describeEnvironmentError(error) + ' Khi đã nhận diện tài khoản, hãy bấm Dùng tài khoản này.');
            }
          } finally {
            if (!signal.aborted) {
              activeLoginIdentifier.current = '';
              setSignIn(null);
              setSaving(false);
            }
          }
          return;
        }
        if (result.state === 'FAILED' || result.state === 'CANCELLED') {
          activeLoginIdentifier.current = '';
          setSignIn(null);
          setAuthorizationCode('');
          setSignInMessage(result.state === 'FAILED' ? 'Google chưa xác nhận đăng nhập. Hãy thử lại.' : 'Đã hủy đăng nhập.');
          return;
        }
      } catch (error) {
        if (polling && !signal.aborted) setErrorMessage(describeEnvironmentError(error));
      }
      if (polling && !signal.aborted) timer = window.setTimeout(() => void pollSignIn(loginId), signInPollMilliseconds);
    }

    timer = window.setTimeout(() => void pollSignIn(signInIdentifier), signInPollMilliseconds);
    return () => { polling = false; window.clearTimeout(timer); };
  }, [bindEnvironment, client, inspectEnvironment, setErrorMessage, setSaving, setSignInMessage, signInIdentifier]);

  /** Giữ một thao tác thay đổi tại một thời điểm và phục hồi danh sách nếu backend báo lỗi. */
  async function runAccountAction(operation: (signal: AbortSignal) => Promise<void>, refreshOnFailure = false) {
    const lifetime = dialogLifetime.current;
    if (!lifetime || lifetime.signal.aborted || actionRunning.current || saving) return;
    actionRunning.current = true;
    setSaving(true);
    setErrorMessage('');
    try {
      await operation(lifetime.signal);
    } catch (error) {
      if (!lifetime.signal.aborted) {
        await Promise.allSettled([client.request(environmentsPath, { signal: lifetime.signal })
          .then((result) => applyEnvironments(result, lifetime.signal)),
          ...(refreshOnFailure ? [refreshProfiles()] : [])]);
        if (!lifetime.signal.aborted) setErrorMessage(describeEnvironmentError(error));
      }
    } finally {
      // Cleanup của hộp thoại giải phóng trạng thái khi hủy. Phản hồi cũ không được mở khóa lượt mới.
      if (!lifetime.signal.aborted) {
        actionRunning.current = false;
        setSaving(false);
      }
    }
  }

  /** Mở OAuth, giữ liên kết dự phòng và yêu cầu hủy nếu kết quả đến sau khi hộp thoại đóng. */
  async function openGoogleSignIn(environment: AntigravityWindowsSubsystemEnvironment, replaceExisting: boolean, signal: AbortSignal) {
    if (signal.aborted) return;
    const { distributionName, detectedLinuxUser } = environment;
    setSignInMessage('Bước 2/3: Đang mở cổng đăng nhập Google (vài giây)…');
    const result = await client.request(signInPath, {
      body: { distributionName, replaceExisting, ...(detectedLinuxUser ? { linuxUser: detectedLinuxUser } : {}) },
      signal,
    });
    if (!isAntigravityWindowsSubsystemSignIn(result) || result.distributionName !== distributionName) {
      throw new Error('Máy chủ chưa mở được trang đăng nhập Google.');
    }
    if (signal.aborted) {
      await client.request(signInPath + '/cancel', { body: { loginId: result.loginId } });
      return;
    }
    activeLoginIdentifier.current = result.loginId;
    setAuthorizationCode('');
    setSignIn(result);
    setSignInMessage('Bước 2/3: Mở trang đăng nhập Google và dán mã xác thực');
    if (result.authorizationUrl) window.open(result.authorizationUrl, '_blank', 'noopener,noreferrer');
    if (replaceExisting) {
      await Promise.all([client.request(environmentsPath, { signal }).then((updated) => applyEnvironments(updated, signal)),
        refreshProfiles()]);
    }
  }

  /** Đợi phân loại ô cũ, ưu tiên ô trống rồi mới tạo và mở Google. */
  async function addAntigravityAccount(signal: AbortSignal) {
    const pendingScan = scanInProgress.current;
    if (pendingScan) {
      setSignInMessage('Đang nhận diện Gmail & gói để tìm ô trống…');
      await pendingScan;
    }
    if (signal.aborted) return;
    let environment = environmentList.current.find(isReusableEnvironment);
    if (!environment) {
      setSignInMessage('Bước 1/3: Đang tạo không gian riêng cho tài khoản mới (khoảng 1 phút, không ảnh hưởng các nick đang có)…');
      const result = await client.request(environmentsPath + '/create', { body: { auto: true }, signal });
      if (signal.aborted) return;
      const updated = applyEnvironments(result, signal);
      const distributionName = isRecord(result) ? result.distributionName : null;
      environment = updated.find((entry) => entry.distributionName === distributionName);
      if (!environment) throw new Error('Chưa tìm thấy không gian mới. Hãy mở lại danh sách tài khoản.');
    }
    await openGoogleSignIn(environment, false, signal);
  }

  const actionsDisabled = saving || scanning || Boolean(inspectingName) || Boolean(signIn);
  const antigravityEnvironments = environments.filter((environment) => environment.isWsl2 && environment.hasAntigravityCli !== false);
  const personalEnvironments = environments.filter((environment) => environment.hasAntigravityCli === false);

  return <section aria-label="Không gian tài khoản Antigravity" className="antigravity-environments stack">
    <button type="button" className="primary" data-testid="btn-add-antigravity-account"
      disabled={saving || loading || Boolean(signIn)} onClick={() => void runAccountAction(addAntigravityAccount)}>
      + Thêm tài khoản Antigravity mới
    </button>
    <p>Harness dùng lại ô trống nếu có. Nếu cần, Harness tạo không gian riêng trong khoảng một phút, mở Google để bạn đăng nhập, rồi nhận diện Gmail, gói và liên kết tài khoản.</p>
    <details data-testid="wsl-advanced-create" className="account-disclosure">
      <summary>Tùy chọn kỹ thuật</summary>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        void runAccountAction(async (signal) => {
          const result = await client.request(environmentsPath + '/create', { body: {
            sourceDistributionName: fields.get('sourceDistributionName'),
            newDistributionName: fields.get('newDistributionName'),
          }, signal });
          applyEnvironments(result, signal);
          if (!signal.aborted) setSignInMessage('Đã tạo không gian tài khoản.');
        });
      }}>
        <label>Distro mẫu <select name="sourceDistributionName" required defaultValue="">
          <option value="" disabled>Chọn bản mẫu</option>
          {antigravityEnvironments.map((environment) =>
            <option key={environment.distributionName}>{environment.distributionName}</option>)}
        </select></label>
        <label>Tên distro mới <input name="newDistributionName" required minLength={2} maxLength={48} /></label>
        <button type="submit" disabled={actionsDisabled}>Tạo không gian</button>
      </form>
    </details>
    {signIn && <section className="desktop-card stack" aria-label="Đăng nhập Google">
      {signIn.authorizationUrl && <a href={signIn.authorizationUrl} target="_blank"
        {...{ [linkRelationshipAttribute]: 'noopener noreferrer' }}>Mở trang đăng nhập Google</a>}
      {signIn.state === 'WAITING_FOR_CODE' && <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        void runAccountAction(async (signal) => {
          const result = await client.request(signInPath + '/submit-code', {
            body: { loginId: signIn.loginId, authorizationCode: authorizationCode.trim() }, signal,
          });
          if (signal.aborted || activeLoginIdentifier.current !== signIn.loginId) return;
          if (!isAntigravityWindowsSubsystemSignIn(result) || result.loginId !== signIn.loginId) {
            throw new Error('Máy chủ chưa xác nhận đã nhận mã.');
          }
          setAuthorizationCode('');
          setSignIn(result);
        });
      }}>
        <label>Mã xác thực <input value={authorizationCode} required autoComplete="off"
          onChange={(event) => setAuthorizationCode(event.currentTarget.value)} /></label>
        <button type="submit" disabled={saving}>Xác nhận mã</button>
      </form>}
      {signIn.state === 'VERIFYING' && <p role="status">Đang xác nhận đăng nhập…</p>}
      <button type="button" disabled={saving || signIn.state === 'COMPLETED'} onClick={() => void runAccountAction(async (signal) => {
        await client.request(signInPath + '/cancel', { body: { loginId: signIn.loginId }, signal });
        if (signal.aborted) return;
        activeLoginIdentifier.current = '';
        setSignIn(null);
        setAuthorizationCode('');
        setSignInMessage('Đã hủy đăng nhập.');
      })}>Hủy đăng nhập</button>
    </section>}
    <div className="panel-heading"><h3>Không gian tài khoản</h3>
      <button type="button" data-testid="btn-scan-all-wsl-accounts" disabled={loading || actionsDisabled ||
        !environments.some((environment) => environment.isWsl2)} onClick={() => {
        const signal = dialogLifetime.current?.signal;
        if (signal) void scanEnvironments(environments.filter((environment) => environment.isWsl2), signal);
      }}>Quét lại tất cả</button>
    </div>
    {loading && <p role="status">Đang đọc danh sách tài khoản…</p>}
    {scanning && <p role="status">Đang nhận diện Gmail &amp; gói…</p>}
    {!loading && antigravityEnvironments.length === 0 && <p>Chưa có không gian tài khoản Antigravity.</p>}
    {antigravityEnvironments.map((environment) => {
      const { distributionName, accountEmail, planBadge, nickname, inspectReason, bindingId, slotNumber } = environment;
      const inspecting = inspectingName === distributionName;
      const empty = !accountEmail && inspectReason === 'NOT_SIGNED_IN';
      const slotLabel = slotNumber ?? '?';
      const title = accountEmail || (inspecting ? 'Đang nhận diện tài khoản…' :
        empty ? 'Ô trống #' + slotLabel + ' — Chưa đăng nhập' : 'Không gian tài khoản #' + slotLabel);
      const missingUser = inspectReason === 'LINUX_USER_NOT_FOUND';
      const reusable = isReusableEnvironment(environment);
      const primaryLabel = bindingId ? 'Gỡ khỏi Harness' : accountEmail ? 'Dùng tài khoản này'
        : reusable ? 'Đăng nhập Google' : inspecting ? 'Đang nhận diện…' : 'Chưa đủ căn cứ — Hãy quét lại';
      const primaryDisabled = actionsDisabled || (!bindingId &&
        (accountEmail ? missingUser || !environment.detectedLinuxUser : !reusable));
      const editing = nicknameEditor === distributionName;
      const confirmingDelete = deleteTarget === distributionName;
      const validConfirmation = ['XOA', distributionName, accountEmail].includes(deleteConfirmation.trim());
      const status = bindingId && environment.verificationState === 'VERIFIED' ? 'Đang dùng trong Harness'
        : accountEmail ? 'Sẵn sàng liên kết' : empty ? 'Chưa đăng nhập' : inspecting ? 'Đang nhận diện…' : 'Chưa xác minh';
      return <article className="desktop-card stack antigravity-environment" key={distributionName}
        data-testid={'wsl-environment-' + distributionName}>
        <div className="antigravity-account-title">
          <strong>{title}</strong>
          {accountEmail && planBadge && planBadge !== 'UNKNOWN' && <span className="antigravity-plan-badge"
            data-plan={planBadge}>{planBadge}</span>}
        </div>
        {nickname && <p className="muted">{nickname}</p>}
        <span className="account-indicator">{status}</span>
        {!inspecting && inspectReason && Object.hasOwn(inspectionNotes, inspectReason) && <p>{inspectionNotes[inspectReason]}</p>}
        <button type="button" className="primary" disabled={primaryDisabled} onClick={() => void runAccountAction(async (signal) => {
          if (bindingId) {
            const response = await fetch(bindingsPath + '/' + bindingId, {
              method: 'DELETE', signal, redirect: 'error', cache: 'no-store',
              headers: client.authorizationToken ? { Authorization: 'Bearer ' + client.authorizationToken } : {},
            });
            if (!response.ok) {
              const result: unknown = await response.json();
              throw new HarnessRequestError(response.status,
                isRecord(result) && isNonemptyText(result.error) ? result.error : 'ERROR_BINDING_REMOVAL_FAILED');
            }
            await Promise.all([client.request(environmentsPath, { signal }).then((result) => applyEnvironments(result, signal)),
              refreshProfiles()]);
            if (!signal.aborted) setSignInMessage('Đã gỡ tài khoản khỏi Harness.');
          } else if (accountEmail) {
            await bindEnvironment(environment, signal);
            if (!signal.aborted) setSignInMessage('Đã liên kết ' + accountEmail + ' vào Harness.');
          } else if (reusable) {
            await openGoogleSignIn(environment, false, signal);
          }
        })}>{primaryLabel}</button>
        <details className="account-disclosure" open={missingUser || editing || confirmingDelete || undefined}>
          <summary>Tùy chọn khác</summary>
          <div className="stack">
            <button type="button" disabled={actionsDisabled} onClick={() => void runAccountAction(async (signal) => {
              await inspectEnvironment(distributionName, signal, environment.detectedLinuxUser ?? undefined);
            })}>Quét lại gói</button>
            {!editing && <button type="button" disabled={actionsDisabled}
              onClick={() => setNicknameEditor(distributionName)}>Đổi tên gợi nhớ</button>}
            {editing && <form className="stack" onSubmit={(event) => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              void runAccountAction(async (signal) => {
                applyEnvironments(await client.request(environmentsPath + '/nickname', {
                  body: { distributionName, nickname: fields.get('nickname') }, signal,
                }), signal);
                if (signal.aborted) return;
                setNicknameEditor(null);
                if (bindingId) await refreshProfiles();
              });
            }}>
              <label>Tên gợi nhớ <input name="nickname" defaultValue={nickname ?? ''} /></label>
              <div className="action-row">
                <button type="submit" disabled={actionsDisabled}>Lưu tên</button>
                <button type="button" onClick={() => setNicknameEditor(null)}>Hủy đổi tên</button>
              </div>
            </form>}
            <button type="button" disabled={actionsDisabled} onClick={() =>
              void runAccountAction((signal) => openGoogleSignIn(environment, true, signal), true)}>Đổi tài khoản Google</button>
            <button type="button" disabled={actionsDisabled} onClick={() => void runAccountAction(async (signal) => {
              const result = await client.request(environmentsPath + '/sign-out', { body: { distributionName }, signal });
              applyEnvironments(result, signal);
              if (!signal.aborted) {
                await refreshProfiles();
                setSignInMessage('Đã đăng xuất tài khoản.');
              }
            }, true)}>Đăng xuất</button>
            <button type="button" disabled={actionsDisabled || environment.hasAntigravityCli !== true} onClick={() => {
              setDeleteTarget(distributionName); setDeleteConfirmation('');
            }}>Xóa không gian</button>
            {confirmingDelete && <section className="desktop-card stack" aria-label="Xác nhận xóa không gian">
              <strong>{accountEmail ?? 'Ô trống #' + slotLabel}</strong>
              <p>Thao tác này sẽ xóa toàn bộ dữ liệu trong không gian này.</p>
              <label>Nhập XOA để xác nhận <input value={deleteConfirmation}
                onChange={(event) => setDeleteConfirmation(event.currentTarget.value)} /></label>
              <div className="action-row">
                <button type="button" disabled={actionsDisabled || !validConfirmation} onClick={() =>
                  void runAccountAction(async (signal) => {
                    const result = await client.request(environmentsPath + '/delete-distribution', {
                      body: { distributionName, confirmDistributionName: distributionName }, signal,
                    });
                    applyEnvironments(result, signal);
                    if (signal.aborted) return;
                    setDeleteTarget(null);
                    setDeleteConfirmation('');
                    await refreshProfiles();
                  }, true)}>Xác nhận xóa</button>
                <button type="button" onClick={() => setDeleteTarget(null)}>Hủy xóa</button>
              </div>
            </section>}
            <details className="account-disclosure" open={missingUser || undefined}>
              <summary>Chi tiết kỹ thuật</summary>
              <p>Mã không gian nội bộ: {distributionName}</p>
              <p>Trạng thái WSL: WSL {environment.wslVersion} · {environment.runtimeState}</p>
              <form className="stack" onSubmit={(event) => {
                event.preventDefault();
                const fields = new FormData(event.currentTarget);
                const linuxUser = String(fields.get('linuxUser') ?? '').trim();
                void runAccountAction(async (signal) => { await inspectEnvironment(distributionName, signal, linuxUser); });
              }}>
                <label>User Linux <input name="linuxUser" key={environment.detectedLinuxUser}
                  defaultValue={environment.detectedLinuxUser ?? ''} required pattern="[a-z][a-z0-9_-]{0,31}" /></label>
                <button type="submit" disabled={actionsDisabled}>Lưu và kiểm tra lại</button>
              </form>
            </details>
          </div>
        </details>
      </article>;
    })}
    {personalEnvironments.length > 0 && <details data-testid="wsl-personal-linux-section" className="account-disclosure">
      <summary>Môi trường Linux khác trên máy (không cài Antigravity)</summary>
      <p>Harness giữ nguyên các môi trường Linux cá nhân này.</p>
      <ul>{personalEnvironments.map((environment) => <li key={environment.distributionName}>{environment.distributionName}</li>)}</ul>
    </details>}
  </section>;
}
