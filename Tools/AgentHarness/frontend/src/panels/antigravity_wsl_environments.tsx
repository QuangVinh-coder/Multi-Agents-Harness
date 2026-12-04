/** Quản lý distro Antigravity WSL 2 và phiên đăng nhập Google trong hộp thoại thêm tài khoản. */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  isAntigravityWindowsSubsystemEnvironment,
  isAntigravityWindowsSubsystemSignIn,
  type AntigravityWindowsSubsystemEnvironment,
  type AntigravityWindowsSubsystemSignIn,
} from '../contracts/account_usage.ts';
import { isList, isNonemptyText, isRecord } from '../contracts/workspace_state.ts';
import { describeRequestError, endpoint, HarnessRequestError, type HarnessClient } from '../services/harness_client.ts';

interface AntigravityWindowsSubsystemEnvironmentsProperties {
  client: HarnessClient;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  setErrorMessage: (message: string) => void;
  setSignInMessage: (message: string) => void;
  onRefresh: () => Promise<void>;
  onDiscover: (refresh?: boolean) => Promise<void>;
}

const linkRelationshipAttribute = 'rel';
// Đọc trạng thái mỗi 1,5 giây trong lúc chờ agy lưu phiên đăng nhập trong distro.
const signInPollIntervalMilliseconds = 1500;
const windowsSubsystemEnvironmentsPath = '/api/account-profiles/antigravity/wsl-environments';
const windowsSubsystemSignInPath = windowsSubsystemEnvironmentsPath + '/sign-in';
const windowsSubsystemErrorMessages: Record<string, string> = {
  ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_COMMAND_FAILED: 'WSL2 không hoàn tất thao tác. Hãy kiểm tra distro rồi thử lại.',
  ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_DISTRIBUTION_EXISTS: 'Tên môi trường WSL này đã được dùng.',
  ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_FAILED: 'Antigravity không mở được Google OAuth. Hãy kiểm tra agy trong distro đã chọn.',
  ERROR_INVALID_ANTIGRAVITY_AUTHORIZATION_CODE: 'Mã xác thực không hợp lệ. Hãy sao chép lại mã từ Google.',
  ERROR_INVALID_ANTIGRAVITY_LINUX_USER: 'Chưa xác định được User Linux. Hãy nhập user dùng để chạy agy.',
  ERROR_PROFILE_IN_USE_BY_ACTIVE_TASK: 'Tài khoản đang được dùng. Hãy chờ tác vụ kết thúc trước khi thay đổi.',
};

/** Tạo nhãn mặc định dễ nhận diện gồm Gmail và gói Pro/Free cho môi trường WSL2. */
function buildInspectedEnvironmentLabel(environment: AntigravityWindowsSubsystemEnvironment): string {
  if (!environment.accountEmail) return '';
  if (environment.planBadge && environment.planBadge !== 'UNKNOWN') {
    return `${environment.accountEmail} (${environment.planBadge})`;
  }
  return environment.accountEmail;
}

/** Hiển thị cách xử lý lỗi WSL trong hộp thoại tài khoản. */
function describeWindowsSubsystemError(error: unknown) {
  if (error instanceof HarnessRequestError) {
    const message = Object.hasOwn(windowsSubsystemErrorMessages, error.code) ? windowsSubsystemErrorMessages[error.code] : undefined;
    if (message) return message;
  }
  return describeRequestError(error);
}

/** Giữ thao tác WSL 2 trong vòng đời hộp thoại và làm mới bể tài khoản sau khi thay đổi hồ sơ. */
export function AntigravityWindowsSubsystemEnvironments({
  client, saving, setSaving, setErrorMessage, setSignInMessage, onRefresh, onDiscover,
}: AntigravityWindowsSubsystemEnvironmentsProperties) {
  const [windowsSubsystemEnvironments, setWindowsSubsystemEnvironments] =
    useState<AntigravityWindowsSubsystemEnvironment[] | null>(null);
  const [loadingEnvironments, setLoadingEnvironments] = useState(false);
  const [inspectingDistributions, setInspectingDistributions] = useState<ReadonlySet<string>>(new Set());
  const [scanningAllDistributions, setScanningAllDistributions] = useState(false);
  const [windowsSubsystemUserDrafts, setWindowsSubsystemUserDrafts] = useState<Record<string, string>>({});
  const [windowsSubsystemLabelDrafts, setWindowsSubsystemLabelDrafts] = useState<Record<string, string>>({});
  const [windowsSubsystemSignIn, setWindowsSubsystemSignIn] = useState<AntigravityWindowsSubsystemSignIn | null>(null);
  const [windowsSubsystemAuthorizationCode, setWindowsSubsystemAuthorizationCode] = useState('');
  const [distributionToDelete, setDistributionToDelete] = useState('');
  const [distributionConfirmation, setDistributionConfirmation] = useState('');
  const signInLifetime = useRef<AbortController | null>(null);
  const activeWindowsSubsystemSignInIdentifier = useRef('');

  /** Điền sẵn User Linux và Tên hiển thị / Gmail khi máy chủ nhận diện xong môi trường WSL2. */
  const applyInspectedDrafts = useCallback((environment: AntigravityWindowsSubsystemEnvironment) => {
    if (environment.detectedLinuxUser) {
      const detectedUser = environment.detectedLinuxUser;
      setWindowsSubsystemUserDrafts((previous) =>
        previous[environment.distributionName] ? previous : { ...previous, [environment.distributionName]: detectedUser });
    }
    const suggestedLabel = buildInspectedEnvironmentLabel(environment);
    if (suggestedLabel) {
      setWindowsSubsystemLabelDrafts((previous) =>
        previous[environment.distributionName] ? previous : { ...previous, [environment.distributionName]: suggestedLabel });
    }
  }, []);

  /** Làm mới danh sách Windows gửi về. Thao tác này chỉ liệt kê distro. */
  const refreshWindowsSubsystemEnvironments = useCallback(async (signal?: AbortSignal) => {
    setLoadingEnvironments(true);
    try {
      const result = await client.request(windowsSubsystemEnvironmentsPath, { signal });
      if (signal?.aborted) return;
      if (!isRecord(result) || !isList(result.environments, isAntigravityWindowsSubsystemEnvironment)) {
        throw new Error('Máy chủ trả danh sách WSL không hợp lệ.');
      }
      setWindowsSubsystemEnvironments(result.environments);
      for (const environment of result.environments) applyInspectedDrafts(environment);
    } catch (error) {
      if (!signal?.aborted) setErrorMessage(describeRequestError(error));
    } finally {
      if (!signal?.aborted) setLoadingEnvironments(false);
    }
  }, [applyInspectedDrafts, client, setErrorMessage]);

  useEffect(() => {
    const lifetime = new AbortController();
    void refreshWindowsSubsystemEnvironments(lifetime.signal);
    return () => lifetime.abort();
  }, [refreshWindowsSubsystemEnvironments]);

  useEffect(() => {
    // Đóng hộp thoại có thể xảy ra trước khi API trả mã phiên. Nếu mã về muộn, hàm mở phiên sẽ hủy phiên đó.
    return () => {
      signInLifetime.current?.abort();
      const loginId = activeWindowsSubsystemSignInIdentifier.current;
      activeWindowsSubsystemSignInIdentifier.current = '';
      if (loginId) void client.request(windowsSubsystemSignInPath + '/cancel', {
        body: { loginId },
      }).catch(() => undefined);
    };
  }, [client]);

  /** Chủ động kiểm tra Gmail, gói Pro/Free và User Linux của một distro WSL2 khi Owner bấm nút. */
  const inspectWindowsSubsystemEnvironment = useCallback(async (
    environment: Pick<AntigravityWindowsSubsystemEnvironment, 'distributionName' | 'isWsl2'>, linuxUserOverride?: string,
  ) => {
    if (!environment.isWsl2) return;
    setErrorMessage('');
    setInspectingDistributions((previous) => {
      const updated = new Set(previous);
      updated.add(environment.distributionName);
      return updated;
    });
    try {
      const linuxUserDraft = linuxUserOverride ?? (windowsSubsystemUserDrafts[environment.distributionName] ?? '').trim();
      const result = await client.request(windowsSubsystemEnvironmentsPath + '/inspect', {
        body: {
          distributionName: environment.distributionName,
          ...(linuxUserDraft ? { linuxUser: linuxUserDraft } : {}),
        },
      });
      if (!isRecord(result) || !isList(result.environments, isAntigravityWindowsSubsystemEnvironment)) {
        throw new Error('Máy chủ trả kết quả kiểm tra WSL không hợp lệ.');
      }
      setWindowsSubsystemEnvironments(result.environments);
      if (isAntigravityWindowsSubsystemEnvironment(result.environment)) {
        applyInspectedDrafts(result.environment);
        if (result.environment.bindingId) {
          void Promise.allSettled([onRefresh(), onDiscover(true)]);
        }
      }
    } catch (error) {
      setErrorMessage(describeRequestError(error));
    } finally {
      setInspectingDistributions((previous) => {
        const updated = new Set(previous);
        updated.delete(environment.distributionName);
        return updated;
      });
    }
  }, [applyInspectedDrafts, client, onDiscover, onRefresh, setErrorMessage, windowsSubsystemUserDrafts]);

  /** Bỏ mã xác thực và định danh OAuth khỏi giao diện ngay khi phiên kết thúc. */
  const clearWindowsSubsystemSignIn = useCallback(() => {
    activeWindowsSubsystemSignInIdentifier.current = '';
    setWindowsSubsystemSignIn(null);
    setWindowsSubsystemAuthorizationCode('');
  }, []);

  const windowsSubsystemSignInIdentifier = windowsSubsystemSignIn?.loginId;
  useEffect(() => {
    if (!windowsSubsystemSignInIdentifier) return;
    const lifetime = new AbortController();
    let timer: number | undefined;

    /** Đọc trạng thái tới lúc CLI thoát rồi kiểm tra lại Gmail và gói bằng đúng User Linux vừa đăng nhập. */
    async function checkWindowsSubsystemSignIn(loginIdentifier: string) {
      try {
        const result = await client.request(endpoint(windowsSubsystemSignInPath, { loginId: loginIdentifier }),
          { signal: lifetime.signal });
        if (lifetime.signal.aborted || activeWindowsSubsystemSignInIdentifier.current !== loginIdentifier) return;
        if (!isAntigravityWindowsSubsystemSignIn(result) || result.loginId !== loginIdentifier) {
          throw new Error('Máy chủ trả trạng thái đăng nhập WSL2 không hợp lệ.');
        }
        if (result.state === 'COMPLETED') {
          clearWindowsSubsystemSignIn();
          setSignInMessage(`Đã đăng nhập Antigravity trong ${result.distributionName}.`);
          await Promise.all([
            inspectWindowsSubsystemEnvironment({ distributionName: result.distributionName, isWsl2: true }, result.linuxUser),
            onRefresh(), onDiscover(true),
          ]);
          return;
        }
        if (result.state === 'FAILED' || result.state === 'CANCELLED') {
          clearWindowsSubsystemSignIn();
          setSignInMessage(result.state === 'FAILED' ? 'Antigravity chưa xác nhận đăng nhập. Hãy mở lại Google OAuth để thử lại.'
            : 'Đã hủy đăng nhập WSL2.');
          return;
        }
      } catch (error) {
        if (!lifetime.signal.aborted) setErrorMessage(describeWindowsSubsystemError(error));
      }
      if (!lifetime.signal.aborted && activeWindowsSubsystemSignInIdentifier.current === loginIdentifier) {
        timer = window.setTimeout(() => { void checkWindowsSubsystemSignIn(loginIdentifier); }, signInPollIntervalMilliseconds);
      }
    }

    timer = window.setTimeout(() => { void checkWindowsSubsystemSignIn(windowsSubsystemSignInIdentifier); }, signInPollIntervalMilliseconds);
    return () => { lifetime.abort(); window.clearTimeout(timer); };
  }, [clearWindowsSubsystemSignIn, client, onDiscover, inspectWindowsSubsystemEnvironment, onRefresh, setErrorMessage,
    setSignInMessage, windowsSubsystemSignInIdentifier]);

  /** Cập nhật danh sách sau thao tác WSL và loại tên hiển thị cũ nếu tài khoản đã được gỡ. */
  function applyWindowsSubsystemChange(result: unknown, changedDistribution?: string) {
    if (!isRecord(result) || !isList(result.environments, isAntigravityWindowsSubsystemEnvironment)) {
      throw new Error('Máy chủ trả danh sách WSL2 không hợp lệ.');
    }
    if (changedDistribution) {
      setWindowsSubsystemLabelDrafts((previous) => ({ ...previous, [changedDistribution]: '' }));
    }
    setWindowsSubsystemEnvironments(result.environments);
  }

  /** Tạo, đăng xuất hoặc xóa môi trường WSL2 rồi làm mới hồ sơ dùng chung. */
  async function changeWindowsSubsystemEnvironment(action: 'create' | 'sign-out' | 'delete-distribution',
    body: { distributionName?: string; sourceDistributionName?: string; newDistributionName?: string;
      linuxUser?: string; confirmDistributionName?: string }, completedMessage: string) {
    setSaving(true);
    setErrorMessage('');
    setSignInMessage('');
    try {
      const result = await client.request(windowsSubsystemEnvironmentsPath + '/' + action, { body });
      applyWindowsSubsystemChange(result, body.distributionName);
      if (body.distributionName && windowsSubsystemSignIn?.distributionName === body.distributionName) {
        clearWindowsSubsystemSignIn();
      }
      setDistributionToDelete('');
      setDistributionConfirmation('');
      setSignInMessage(completedMessage);
      await Promise.all([onRefresh(), onDiscover()]);
      return true;
    } catch (error) {
      await Promise.allSettled([onRefresh(), onDiscover(), refreshWindowsSubsystemEnvironments()]);
      setErrorMessage(describeWindowsSubsystemError(error));
      return false;
    } finally {
      setSaving(false);
    }
  }

  /** Yêu cầu agy mở Google OAuth sau khi gỡ phiên cũ của User Linux đã chọn. */
  async function startWindowsSubsystemSignIn(distributionName: string, linuxUser: string) {
    setSaving(true);
    setErrorMessage('');
    setSignInMessage('');
    setWindowsSubsystemAuthorizationCode('');
    const lifetime = new AbortController();
    signInLifetime.current = lifetime;
    try {
      const result = await client.request(windowsSubsystemSignInPath, {
        body: { distributionName, replaceExisting: true, ...(linuxUser ? { linuxUser } : {}) },
      });
      if (!isAntigravityWindowsSubsystemSignIn(result) || result.distributionName !== distributionName) {
        throw new Error('Máy chủ chưa mở được Google OAuth trong distro đã chọn.');
      }
      if (lifetime.signal.aborted) {
        await client.request(windowsSubsystemSignInPath + '/cancel', { body: { loginId: result.loginId } });
        return;
      }
      activeWindowsSubsystemSignInIdentifier.current = result.loginId;
      setWindowsSubsystemSignIn(result);
      setWindowsSubsystemLabelDrafts((previous) => ({ ...previous, [distributionName]: '' }));
      await Promise.all([onRefresh(), onDiscover(), refreshWindowsSubsystemEnvironments(lifetime.signal)]);
    } catch (error) {
      if (!lifetime.signal.aborted) {
        await Promise.allSettled([onRefresh(), onDiscover(), refreshWindowsSubsystemEnvironments(lifetime.signal)]);
        if (!lifetime.signal.aborted) setErrorMessage(describeWindowsSubsystemError(error));
      }
    } finally {
      setSaving(false);
    }
  }

  /** Gửi mã một lần và để lượt đọc trạng thái xác nhận khi agy lưu phiên đăng nhập. */
  async function submitWindowsSubsystemSignInCode(loginIdentifier: string, authorizationCode: string) {
    setSaving(true);
    setErrorMessage('');
    try {
      const result = await client.request(windowsSubsystemSignInPath + '/submit-code', {
        body: { loginId: loginIdentifier, authorizationCode: authorizationCode.trim() },
      });
      if (activeWindowsSubsystemSignInIdentifier.current !== loginIdentifier) return;
      if (!isAntigravityWindowsSubsystemSignIn(result) || result.loginId !== loginIdentifier) {
        throw new Error('Máy chủ chưa xác nhận đã nhận mã đăng nhập WSL2.');
      }
      applyWindowsSubsystemChange(result);
      setWindowsSubsystemSignIn(result);
      setWindowsSubsystemAuthorizationCode('');
    } catch (error) {
      if (activeWindowsSubsystemSignInIdentifier.current === loginIdentifier) setErrorMessage(describeWindowsSubsystemError(error));
    } finally {
      setSaving(false);
    }
  }

  /** Yêu cầu server dừng lượt đang mở trong distro rồi đóng khung OAuth. */
  async function cancelWindowsSubsystemSignIn(loginIdentifier: string) {
    setErrorMessage('');
    try {
      await client.request(windowsSubsystemSignInPath + '/cancel', { body: { loginId: loginIdentifier } });
      if (activeWindowsSubsystemSignInIdentifier.current === loginIdentifier) {
        clearWindowsSubsystemSignIn();
        setSignInMessage('Đã hủy đăng nhập WSL2.');
      }
    } catch (error) {
      setErrorMessage(describeWindowsSubsystemError(error));
    }
  }

  /** Quét tuần tự toàn bộ distro WSL2 để hiển thị Gmail và gói Pro/Free cho Owner chọn đúng tài khoản. */
  async function inspectAllWindowsSubsystemEnvironments() {
    const targets = (windowsSubsystemEnvironments ?? []).filter((entry) => entry.isWsl2);
    if (targets.length === 0 || scanningAllDistributions) return;
    setScanningAllDistributions(true);
    setErrorMessage('');
    try {
      for (const environment of targets) {
        await inspectWindowsSubsystemEnvironment(environment);
      }
    } finally {
      setScanningAllDistributions(false);
    }
  }

  /** Gắn hoặc gỡ binding theo thao tác của Owner, sau đó cập nhật thẻ quota và model. */
  async function changeWindowsSubsystemBinding(environment: AntigravityWindowsSubsystemEnvironment, form?: HTMLFormElement) {
    if (saving) return;
    setSaving(true);
    setErrorMessage('');
    setSignInMessage('');
    try {
      const pathname = '/api/account-profiles/antigravity/wsl-bindings';
      if (environment.bindingId) {
        const response = await fetch(pathname + '/' + environment.bindingId, {
          method: 'DELETE', redirect: 'error', cache: 'no-store',
          headers: client.authorizationToken ? { Authorization: 'Bearer ' + client.authorizationToken } : {},
        });
        const result: unknown = await response.json();
        if (!response.ok) throw new HarnessRequestError(response.status,
          isRecord(result) && isNonemptyText(result.error) ? result.error : 'ERROR_BINDING_REMOVAL_FAILED');
        setSignInMessage('Đã gỡ liên kết ' + environment.distributionName + '.');
      } else if (form) {
        const fields = new FormData(form);
        const linuxUser = String(fields.get('linuxUser') ?? '').trim();
        const label = String(fields.get('label') ?? '').trim();
        try {
          await client.request(pathname, {
            body: { distributionName: environment.distributionName, linuxUser, ...(label ? { label } : {}) },
          });
        } catch (error) {
          if (error instanceof HarnessRequestError &&
            error.code === 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_REQUIRED') {
            throw new Error('Chưa xác minh được đăng nhập. Hãy đăng nhập Antigravity trong ' +
              environment.distributionName + ' bằng user Linux đã nhập rồi liên kết lại.');
          }
          throw error;
        }
        setSignInMessage('Đã liên kết ' + environment.distributionName + '.');
      }
      await Promise.all([onRefresh(), onDiscover(true), refreshWindowsSubsystemEnvironments()]);
    } catch (error) {
      if (error instanceof HarnessRequestError && error.code === 'ERR_PROFILE_ALREADY_EXISTS') {
        setErrorMessage('Môi trường WSL2 này hoặc tài khoản Antigravity đang đăng nhập bên trong đã được liên kết trong bể Harness rồi. Hãy bấm Làm mới danh sách hoặc dùng tài khoản Google khác.');
      } else {
        setErrorMessage(describeRequestError(error));
      }
    } finally {
      setSaving(false);
    }
  }

  return <section aria-label="Môi trường WSL2 phát hiện được">
    <section className="desktop-card" data-testid="wsl-create-distribution-section">
      <h3>Tạo môi trường WSL2 cho tài khoản mới</h3>
      <form onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        const sourceDistributionName = String(fields.get('sourceDistributionName') ?? '');
        const newDistributionName = String(fields.get('newDistributionName') ?? '').trim();
        void changeWindowsSubsystemEnvironment('create', { sourceDistributionName, newDistributionName },
          `Đã tạo môi trường ${newDistributionName}.`).then((created) => {
          if (created) form.reset();
        });
      }}>
        <label>Distro mẫu <select name="sourceDistributionName" required defaultValue="" disabled={saving}>
          <option value="" disabled>Chọn distro WSL2</option>
          {windowsSubsystemEnvironments?.filter((environment) => environment.isWsl2).map((environment) =>
            <option key={environment.distributionName} value={environment.distributionName}>{environment.distributionName} (mẫu WSL 2)</option>)}
        </select></label>
        <label>Tên distro mới <input name="newDistributionName" placeholder="vd: Antigravity-Pro-2" required
          minLength={2} maxLength={48} pattern="[A-Za-z0-9][A-Za-z0-9._\-]{1,47}" disabled={saving} /></label>
        <button type="submit" disabled={saving || !windowsSubsystemEnvironments?.some((environment) => environment.isWsl2)}>
          Tạo môi trường WSL2 mới
        </button>
      </form>
    </section>
    <div className="panel-heading"><h3>Môi trường WSL2 phát hiện được</h3>
      <div className="action-row">
        <button type="button" data-testid="btn-scan-all-wsl-accounts"
          disabled={saving || Boolean(windowsSubsystemSignIn) || loadingEnvironments || scanningAllDistributions || inspectingDistributions.size > 0 ||
            !windowsSubsystemEnvironments?.some((entry) => entry.isWsl2)}
          onClick={() => { void inspectAllWindowsSubsystemEnvironments(); }}>
          {scanningAllDistributions ? 'Đang quét Gmail & gói…' : 'Quét Gmail & gói (WSL2)'}
        </button>
        <button type="button" disabled={saving || loadingEnvironments || scanningAllDistributions} onClick={() => {
          setErrorMessage(''); void refreshWindowsSubsystemEnvironments();
        }}>Làm mới danh sách</button>
      </div>
    </div>
    {windowsSubsystemEnvironments?.some((entry) => entry.isWsl2) &&
      <p className="muted">Bấm “Quét Gmail &amp; gói (WSL2)” hoặc kiểm tra từng distro để nhận diện Gmail, gói Pro/Free và tự điền User Linux.</p>}
    {windowsSubsystemEnvironments?.some((environment) => environment.isWsl2) &&
      <p className="muted">Đổi nick hoặc đăng xuất sẽ gỡ liên kết tài khoản cũ khỏi Harness.</p>}
    {loadingEnvironments && <p role="status">Đang đọc danh sách môi trường WSL…</p>}
    {windowsSubsystemEnvironments?.length === 0 && <p>Chưa phát hiện môi trường WSL.</p>}
    {windowsSubsystemEnvironments?.map((environment) => {
      const isInspecting = inspectingDistributions.has(environment.distributionName);
      const planBadge = environment.planBadge;
      const userDraft = windowsSubsystemUserDrafts[environment.distributionName] ?? environment.detectedLinuxUser ?? '';
      const labelDraft = windowsSubsystemLabelDrafts[environment.distributionName] ?? '';
      const activeSignIn = windowsSubsystemSignIn?.distributionName === environment.distributionName ? windowsSubsystemSignIn : null;
      return <article className="desktop-card" key={environment.distributionName}>
        <div className="panel-heading">
          <strong>{environment.distributionName}</strong>
          {planBadge && <span className={`tag${planBadge === 'PRO' || planBadge === 'ULTRA' ? ' accent' : ''}`}
            data-testid={`wsl-env-plan-${environment.distributionName}`}>
            {planBadge === 'UNKNOWN' ? 'CHƯA RÕ GÓI' : planBadge}
          </span>}
        </div>
        <p>WSL {environment.wslVersion ?? 'chưa rõ phiên bản'} · {environment.runtimeState} · {
          environment.status === 'bound'
            ? (environment.verificationState === 'VERIFIED' ? 'Đã liên kết' : 'Đã cấu hình, chưa xác minh')
            : 'Chưa xác minh'}</p>
        {environment.accountEmail
          ? <p data-testid={`wsl-env-email-${environment.distributionName}`}>
            <strong>{environment.accountEmail}</strong>
            {environment.planTier && <span className="muted"> · {environment.planTier}</span>}
          </p>
          : environment.inspectReason && <p className="muted" data-testid={`wsl-env-inspect-note-${environment.distributionName}`}>
            {environment.inspectReason === 'NOT_SIGNED_IN' || environment.inspectReason === 'NO_ACCOUNT_OR_SIGN_IN_REQUIRED'
              ? 'Chưa phát hiện phiên đăng nhập Antigravity trong distro này.'
              : environment.inspectReason === 'LINUX_USER_NOT_FOUND'
                ? 'Không tự nhận diện được User Linux — hãy nhập User Linux rồi kiểm tra lại.'
                : 'Chưa đọc được Gmail và gói từ distro này.'}
          </p>}
        {environment.bindingId ? <div className="action-row">
          {environment.isWsl2 && <button type="button" data-testid={`btn-inspect-wsl-${environment.distributionName}`}
            disabled={saving || Boolean(activeSignIn) || isInspecting || scanningAllDistributions} onClick={() => {
              void inspectWindowsSubsystemEnvironment(environment);
            }}>{isInspecting ? 'Đang kiểm tra…' : 'Kiểm tra Gmail & gói'}</button>}
          <button type="button" disabled={saving} onClick={() => {
            void changeWindowsSubsystemBinding(environment);
          }}>Gỡ</button>
        </div> : environment.isWsl2 && <form onSubmit={(event) => {
          event.preventDefault(); void changeWindowsSubsystemBinding(environment, event.currentTarget);
        }}>
          <label>User Linux <input name="linuxUser" required maxLength={32} pattern="[a-z][a-z0-9_\-]*"
            value={userDraft} onChange={(event) => {
              const nextValue = event.currentTarget.value;
              setWindowsSubsystemUserDrafts((previous) => ({ ...previous, [environment.distributionName]: nextValue }));
            }} /></label>
          <label>Tên hiển thị / Gmail <input name="label" maxLength={80} placeholder="vd: ten.gmail@gmail.com"
            value={labelDraft} onChange={(event) => {
              const nextValue = event.currentTarget.value;
              setWindowsSubsystemLabelDrafts((previous) => ({ ...previous, [environment.distributionName]: nextValue }));
            }} /></label>
          <div className="action-row">
            <button type="button" data-testid={`btn-inspect-wsl-${environment.distributionName}`}
              disabled={saving || Boolean(activeSignIn) || isInspecting || scanningAllDistributions} onClick={() => {
                void inspectWindowsSubsystemEnvironment(environment);
              }}>{isInspecting ? 'Đang kiểm tra…' : 'Kiểm tra Gmail & gói'}</button>
            <button type="submit" disabled={saving || Boolean(activeSignIn) || isInspecting}>Liên kết WSL2</button>
          </div>
        </form>}
        {environment.isWsl2 && <div className="action-row">
          <button type="button" data-testid={`btn-wsl-sign-in-${environment.distributionName}`}
            disabled={saving || Boolean(windowsSubsystemSignIn) || isInspecting || scanningAllDistributions} onClick={() => {
              void startWindowsSubsystemSignIn(environment.distributionName, userDraft.trim());
            }}>Đăng nhập / Đổi nick</button>
          <button type="button" data-testid={`btn-wsl-sign-out-${environment.distributionName}`}
            disabled={saving || isInspecting || scanningAllDistributions} onClick={() => {
              const linuxUser = userDraft.trim();
              void changeWindowsSubsystemEnvironment('sign-out', { distributionName: environment.distributionName,
                ...(linuxUser ? { linuxUser } : {}) }, `Đã đăng xuất Antigravity trong ${environment.distributionName}.`);
            }}>Đăng xuất tài khoản</button>
          <button type="button" data-testid={`btn-wsl-delete-${environment.distributionName}`}
            aria-expanded={distributionToDelete === environment.distributionName} disabled={saving || isInspecting || scanningAllDistributions}
            onClick={() => { setDistributionToDelete(environment.distributionName); setDistributionConfirmation(''); }}>
            Xóa distro WSL2
          </button>
        </div>}
        {activeSignIn && <section aria-label={`Đăng nhập Antigravity trong ${environment.distributionName}`}>
          <p>User Linux dùng để đăng nhập <strong>{activeSignIn.linuxUser}</strong></p>
          {activeSignIn.authorizationUrl && <a href={activeSignIn.authorizationUrl} target="_blank"
            {...{ [linkRelationshipAttribute]: 'noopener noreferrer' }}>Mở trang đăng nhập Google (Antigravity)</a>}
          {activeSignIn.state === 'WAITING_FOR_CODE' && <form onSubmit={(event) => {
            event.preventDefault(); void submitWindowsSubsystemSignInCode(activeSignIn.loginId, windowsSubsystemAuthorizationCode);
          }}>
            <label>Mã xác thực Google <input data-testid={`wsl-sign-in-code-${environment.distributionName}`}
              value={windowsSubsystemAuthorizationCode} onChange={(event) => setWindowsSubsystemAuthorizationCode(event.currentTarget.value)}
              type="password" autoComplete="off" spellCheck={false} required maxLength={2048} /></label>
            <button type="submit" disabled={saving || !windowsSubsystemAuthorizationCode.trim()}>Xác nhận mã đăng nhập</button>
          </form>}
          {activeSignIn.state === 'VERIFYING' && <p role="status">Đang chờ Antigravity xác nhận mã…</p>}
          <button type="button" onClick={() => { void cancelWindowsSubsystemSignIn(activeSignIn.loginId); }}>Hủy đăng nhập</button>
        </section>}
        {distributionToDelete === environment.distributionName && <form onSubmit={(event) => {
          event.preventDefault();
          if (distributionConfirmation !== environment.distributionName) return;
          void changeWindowsSubsystemEnvironment('delete-distribution', { distributionName: environment.distributionName,
            confirmDistributionName: distributionConfirmation }, `Đã xóa distro ${environment.distributionName}.`);
        }}>
          <label>Thao tác này xóa toàn bộ dữ liệu trong distro. Nhập đúng tên <strong>{environment.distributionName}</strong> để xác nhận.
            <input data-testid={`wsl-delete-confirm-input-${environment.distributionName}`} value={distributionConfirmation}
              autoComplete="off" spellCheck={false} required onChange={(event) => setDistributionConfirmation(event.currentTarget.value)} />
          </label>
          <button type="submit" data-testid={`btn-wsl-delete-confirm-${environment.distributionName}`}
            disabled={saving || distributionConfirmation !== environment.distributionName}>Xác nhận xóa distro</button>
          <button type="button" onClick={() => { setDistributionToDelete(''); setDistributionConfirmation(''); }}>Giữ distro</button>
        </form>}
      </article>;
    })}
  </section>;
}
