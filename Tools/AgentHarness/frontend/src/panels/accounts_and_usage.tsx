/** Quản lý bể tài khoản dùng chung, hiển thị hạn mức và mở hộp thoại thêm tài khoản. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  authenticationStateField,
  isAccountProfile,
  isModelHiddenFromDropdown,
  readCapabilitySnapshotSummary,
  readProfileModelChoices,
  readQuotaWindow,
  type AccountProfile,
} from '../contracts/account_usage.ts';
import { isList, isNonemptyText, isRecord } from '../contracts/workspace_state.ts';
import { describeRequestError, endpoint, type HarnessClient } from '../services/harness_client.ts';
import { AntigravityWindowsSubsystemEnvironments } from './antigravity_wsl_environments.tsx';
import { ApprovalsPanel, type PendingApproval } from './approvals_panel.tsx';

interface AccountsAndUsageProperties {
  client: HarnessClient;
  approvals?: PendingApproval[];
  onApprovalsChanged: () => Promise<void>;
  profiles: AccountProfile[];
  onRefresh: () => Promise<void>;
  onClose: () => void;
  quickAddVersion: number;
}

const providerNames = { codex: 'Codex', antigravity: 'Antigravity', claude: 'Claude Code', custom_cli: 'Custom CLI' };
type ProviderName = keyof typeof providerNames;
const suspendedProviders = ['claude', 'custom_cli'] as const;
const linkRelationshipAttribute = 'rel';
const nativeAntigravityProfileIdentifier = 'antigravity-windows-local';

const quotaStatusLabels: Record<string, string> = {
  QUOTA_OK: 'Hạn mức khả dụng',
  WAIT_RESOURCE: 'Đang chờ hồi hạn mức',
  QUOTA_THRESHOLD_BLOCKED: 'Đã chạm ngưỡng bảo vệ hạn mức',
};

const entitlementStatusLabels: Record<string, string> = {
  VERIFIED: 'Đã xác minh quyền',
  UNVERIFIED: 'Chưa xác minh quyền',
  FAILED: 'Xác minh quyền thất bại',
};

interface LocalAccount {
  accountKey: string;
  provider: 'codex' | 'antigravity';
  workspaceName: string;
  accountEmail: string | null;
  emailMasked: string | null;
  workspaceType: string;
  status: string;
  windows: Record<string, unknown>;
}

/** Đọc tài khoản CLI theo nguồn phát hiện, tách khỏi các slot và hồ sơ đã đăng ký. */
function readLocalAccounts(value: unknown): LocalAccount[] {
  const candidates: unknown[] = Array.isArray(value) ? value : [];
  return candidates.filter(isRecord).flatMap((account) => {
    if (account.source !== 'LOCAL_CLI_DEFAULT' || !isNonemptyText(account.accountKey) ||
      (account.provider !== 'codex' && account.provider !== 'antigravity')) return [];
    return [{
      accountKey: account.accountKey,
      provider: account.provider,
      workspaceName: isNonemptyText(account.workspaceName) ? account.workspaceName : providerNames[account.provider],
      accountEmail: isNonemptyText(account.accountEmail) ? account.accountEmail : null,
      emailMasked: isNonemptyText(account.emailMasked) ? account.emailMasked : null,
      workspaceType: account.workspaceType === 'BUSINESS' || account.workspaceType === 'PERSONAL' ? account.workspaceType : 'UNKNOWN',
      status: account.status === 'LIVE' || account.status === 'STANDBY' ? account.status : 'UNKNOWN',
      windows: isRecord(account.windows) ? account.windows : {},
    }];
  });
}

/** Định dạng thời điểm ISO UTC theo lịch địa phương khi chuỗi hợp lệ. */
function formatTimestamp(timestamp: string | null): string | null {
  if (!timestamp) return null;
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString('vi-VN') : null;
}

/** Hiển thị phần trăm và thanh tiến độ nếu có phép đo. Giá trị 0 vẫn vẽ đủ hai phần. */
function UsageWindow({ label, value, accountLabel }: { label: string; value: unknown; accountLabel: string }) {
  const windowEntry = readQuotaWindow(value);
  return <div className="quota-window">
    <div className="quota-row row"><span>{label}</span>
      <strong>{windowEntry ? `${windowEntry.remainingPercentage}%` : 'Chưa có số liệu live'}</strong>
    </div>
    {windowEntry && <>
      <progress className="progress" value={windowEntry.remainingPercentage} max={100} aria-label={`${accountLabel}, hạn mức ${label} còn lại`} />
      {windowEntry.resetAtUtc && <time dateTime={windowEntry.resetAtUtc}>{new Date(windowEntry.resetAtUtc).toLocaleString('vi-VN')}</time>}
    </>}
  </div>;
}

/** Giữ các thông báo và nút đang tạm gác trong mục có thể mở chủ động. */
function ProviderSection({ provider, addButton, children }: { provider: ProviderName; addButton: ReactNode; children?: ReactNode }) {
  const suspended = provider === 'claude' || provider === 'custom_cli';
  const title = <h3>{providerNames[provider]}</h3>;
  const reason = provider === 'claude' ? 'Tạm gác đăng nhập Claude Code.' : 'Mở rộng tương lai — Custom CLI chưa hỗ trợ chạy trực tiếp.';
  return <section className="provider-section card" data-provider={provider}>
    {suspended ? <details><summary>{title} <span>{reason}</span></summary>{addButton}{children}</details> :
      <><div className="panel-heading">{title}{addButton}</div>{children}</>}
  </section>;
}

/** Tải hồ sơ khám phá, cho phép đổi ưu tiên, bật/tắt và đăng nhập tài khoản mới. */
export function AccountsAndUsage({ client, profiles, onRefresh, onClose, quickAddVersion,
  approvals, onApprovalsChanged }: AccountsAndUsageProperties) {
  const [discoveredProfiles, setDiscoveredProfiles] = useState<AccountProfile[]>([]);
  const [localAccounts, setLocalAccounts] = useState<LocalAccount[]>([]);
  const [orderedIdentifiers, setOrderedIdentifiers] = useState<string[] | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [signInProvider, setSignInProvider] = useState<ProviderName | null>(quickAddVersion ? 'codex' : null);
  const [signInIdentifier, setSignInIdentifier] = useState('');
  const [signInMessage, setSignInMessage] = useState('');
  const [authorizationUrl, setAuthorizationUrl] = useState('');
  const [antigravityNativeAvailable, setAntigravityNativeAvailable] = useState<boolean | null>(null);
  const [nativeDisplayLabel, setNativeDisplayLabel] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [draggedIdentifier, setDraggedIdentifier] = useState('');
  const signInLifetime = useRef<AbortController | null>(null);
  const activeSignInIdentifier = useRef('');
  const discoveryGeneration = useRef(0);

  /** Khám phá mức dùng đã biết qua endpoint hiện hành, giữ đồng bộ với hồ sơ đã sắp xếp. */
  const discover = useCallback(async (refresh = false, signal?: AbortSignal) => {
    const generation = ++discoveryGeneration.current;
    try {
      const result = await client.request('/api/accounts/discovered' + (refresh ? '?refresh=1' : ''), { signal });
      if (!signal?.aborted && generation === discoveryGeneration.current && isRecord(result)) {
        if (isList(result.registeredProfiles, isAccountProfile)) setDiscoveredProfiles(result.registeredProfiles);
        setLocalAccounts(readLocalAccounts(result.discoveredAccounts));
      }
    } catch (error) {
      if (!signal?.aborted && generation === discoveryGeneration.current) setErrorMessage(describeRequestError(error));
    }
  }, [client]);

  useEffect(() => {
    const lifetime = new AbortController();
    void discover(false, lifetime.signal);
    return () => lifetime.abort();
  }, [discover]);

  /** Hủy phiên đăng nhập Codex trên máy chủ khi bảng tài khoản hoặc hộp thoại đóng giữa chừng. */
  const closeSignIn = useCallback(() => {
    signInLifetime.current?.abort();
    const loginId = activeSignInIdentifier.current;
    activeSignInIdentifier.current = '';
    if (loginId) void client.request('/api/account-profiles/sign-in/cancel', {
      body: { loginId },
    }).catch(() => undefined);
  }, [client]);

  useEffect(() => closeSignIn, [closeSignIn]);

  useEffect(() => {
    if (signInProvider !== 'antigravity') return;
    const lifetime = new AbortController();
    void client.request('/api/account-profiles', { signal: lifetime.signal }).then((result) => {
      if (!lifetime.signal.aborted && isRecord(result)) {
        setAntigravityNativeAvailable(result.antigravityNativeAvailable === true);
      }
    }).catch((error: unknown) => { if (!lifetime.signal.aborted) setErrorMessage(describeRequestError(error)); });
    return () => lifetime.abort();
  }, [client, signInProvider]);

  useEffect(() => {
    if (!signInIdentifier) return;
    const lifetime = new AbortController();
    let timer: number | undefined;
    /** Chỉ đọc tiếp nếu OAuth chưa kết thúc và cửa sổ quản lý vẫn mở. */
    async function checkSignIn() {
      try {
        const result = await client.request(endpoint('/api/account-profiles/sign-in', { loginId: signInIdentifier }),
          { signal: lifetime.signal });
        if (lifetime.signal.aborted || !isRecord(result)) return;
        if (result.state === 'COMPLETED') {
          activeSignInIdentifier.current = '';
          setSignInIdentifier(''); setSignInProvider(null); setAuthorizationUrl('');
          await Promise.all([onRefresh(), discover(true)]);
          return;
        }
        if (result.state === 'FAILED' || result.state === 'CANCELLED') {
          activeSignInIdentifier.current = '';
          setSignInIdentifier(''); setAuthorizationUrl('');
          setSignInMessage(result.state === 'FAILED' ? 'Đăng nhập Codex chưa thành công.' : 'Đã hủy đăng nhập.');
          return;
        }
        if (typeof result.authorizationUrl === 'string' && result.authorizationUrl.startsWith('https://auth.openai.com/')) {
          setAuthorizationUrl(result.authorizationUrl);
        }
        timer = window.setTimeout(() => { void checkSignIn(); }, 850);
      } catch (error) {
        if (!lifetime.signal.aborted) setErrorMessage(describeRequestError(error));
      }
    }
    void checkSignIn();
    return () => { lifetime.abort(); if (timer !== undefined) window.clearTimeout(timer); };
  }, [client, discover, onRefresh, signInIdentifier]);

  const profileMap = new Map(profiles.map((profile) => {
    const discovery = discoveredProfiles.find((candidate) => candidate.profileId === profile.profileId);
    return [profile.profileId, {
      ...profile,
      windows: discovery?.windows ?? profile.windows,
      accountEmail: Object.hasOwn(profile, 'accountEmail') ? profile.accountEmail : discovery?.accountEmail ?? null,
      planTier: Object.hasOwn(profile, 'planTier') ? profile.planTier : discovery?.planTier ?? null,
      planBadge: Object.hasOwn(profile, 'planBadge') ? profile.planBadge : discovery?.planBadge ?? null,
      nickname: Object.hasOwn(profile, 'nickname') ? profile.nickname : discovery?.nickname ?? null,
      distributionName: Object.hasOwn(profile, 'distributionName') ? profile.distributionName : discovery?.distributionName ?? null,
      emailMasked: profile.emailMasked ?? discovery?.emailMasked ?? null,
      capabilities: profile.capabilities ?? discovery?.capabilities ?? null,
      capabilitySnapshot: profile.capabilitySnapshot ?? discovery?.capabilitySnapshot ?? null,
      modelChoices: profile.modelChoices ?? discovery?.modelChoices,
      quotaStatus: profile.quotaStatus ?? discovery?.quotaStatus,
      capabilityVerificationState: profile.capabilityVerificationState ?? discovery?.capabilityVerificationState ?? null,
      capabilityReasonCode: profile.capabilityReasonCode ?? discovery?.capabilityReasonCode ?? null,
      lastErrorCode: profile.lastErrorCode ?? discovery?.lastErrorCode ?? null,
      updatedAtUtc: profile.updatedAtUtc ?? discovery?.updatedAtUtc ?? null,
    }];
  }));
  const profileOrder = orderedIdentifiers ?? profiles.map((profile) => profile.profileId);
  const orderedProfiles = profileOrder.flatMap((identifier) => {
    const profile = profileMap.get(identifier);
    return profile ? [profile] : [];
  });
  const profileChoicesMap = readProfileModelChoices({ profiles: orderedProfiles }, orderedProfiles);
  const nativeProfileRegistered = profiles.some((profile) => profile.profileId === nativeAntigravityProfileIdentifier);

  /** Xóa thông báo và capability cũ trước khi mở lại hộp thoại. */
  function openSignIn(provider: ProviderName) {
    setErrorMessage('');
    setAntigravityNativeAvailable(null);
    setSignInProvider(provider);
  }

  /** Chuyển một hồ sơ trong thứ tự toàn bể. Khi server từ chối, bỏ bản tạm để về thứ tự đã xác nhận. */
  async function moveProfile(identifier: string, targetIndex: number) {
    const sourceIndex = profileOrder.indexOf(identifier);
    if (saving || sourceIndex < 0 || targetIndex < 0 || targetIndex >= profileOrder.length || sourceIndex === targetIndex) return;
    const orderedProfileIds = profileOrder.filter((profileId) => profileId !== identifier);
    orderedProfileIds.splice(targetIndex, 0, identifier);
    setSaving(true);
    setOrderedIdentifiers(orderedProfileIds);
    setErrorMessage('');
    try {
      await client.request('/api/account-profiles/reorder', { body: { orderedProfileIds } });
      await onRefresh();
    } catch (error) { setErrorMessage(describeRequestError(error)); }
    finally { setOrderedIdentifiers(null); setSaving(false); }
  }

  /** Trích thông báo lỗi rõ ràng khi API làm mới hồ sơ trả trạng thái UNKNOWN hoặc FAILED. */
  function describeProfileRefreshIssue(profileLabel: string, result: unknown): string | null {
    if (!isRecord(result)) return null;
    if (result.probeStatus === 'UNKNOWN') {
      const reasonText = typeof result.reason === 'string' && result.reason ? result.reason : 'UNKNOWN';
      return `Không đọc được hạn mức live của ${profileLabel} (${reasonText}).`;
    }
    if (isRecord(result.capabilityRefresh) && result.capabilityRefresh.status === 'FAILED') {
      const reasonText = typeof result.capabilityRefresh.reasonCode === 'string' && result.capabilityRefresh.reasonCode
        ? result.capabilityRefresh.reasonCode
        : 'CAPABILITY_PROBE_FAILED';
      return `Không xác minh được danh sách model của ${profileLabel} (${reasonText}).`;
    }
    return null;
  }

  /** Cập nhật tài khoản rồi đọc lại capability và quota thay vì sửa dữ liệu xác nhận trên client. */
  async function updateProfile(pathname: string, body: object, forceDiscovery = false, profileLabel = '') {
    setSaving(true);
    setErrorMessage('');
    try {
      const responsePayload = await client.request(pathname, { body });
      await Promise.all([onRefresh(), discover(forceDiscovery)]);
      if (pathname === '/api/account-profiles/refresh') {
        const issueMessage = describeProfileRefreshIssue(profileLabel || 'hồ sơ', responsePayload);
        if (issueMessage) setErrorMessage(issueMessage);
      }
    } catch (error) { setErrorMessage(describeRequestError(error)); }
    finally { setSaving(false); }
  }

  /** Làm mới lần lượt cả capability lẫn quota cho toàn bộ hồ sơ đang hoạt động để tránh nghẽn đồng thời trên WSL2. */
  async function refreshAllAccounts() {
    if (saving) return;
    setSaving(true);
    setErrorMessage('');
    try {
      const activeProfiles = orderedProfiles.filter((profile) =>
        profile.status === 'ACTIVE' && (profile.provider === 'codex' || profile.provider === 'antigravity'));
      const issues: string[] = [];
      for (const profile of activeProfiles) {
        const profileLabel = profile.accountEmail ?? profile.displayLabel ?? profile.profileId;
        try {
          const responsePayload = await client.request('/api/account-profiles/refresh', {
            body: { profileId: profile.profileId, force: true, refreshCapabilities: true },
          });
          const issueMessage = describeProfileRefreshIssue(profileLabel, responsePayload);
          if (issueMessage) issues.push(issueMessage);
        } catch (error) {
          issues.push(`${profileLabel}: ${describeRequestError(error)}`);
        }
      }
      await Promise.all([onRefresh(), discover(true)]);
      if (issues.length > 0) setErrorMessage(issues.join(' '));
    } catch (error) { setErrorMessage(describeRequestError(error)); }
    finally { setSaving(false); }
  }

  /** Mở luồng đăng nhập của provider duy nhất đã chọn. Backend quản lý tiến trình CLI. */
  async function signIn(provider: ProviderName) {
    setSaving(true);
    setErrorMessage('');
    const lifetime = new AbortController();
    signInLifetime.current = lifetime;
    try {
      const result = await client.request('/api/account-profiles/sign-in', { body: { provider } });
      if (!isRecord(result) || !isNonemptyText(result.loginId)) throw new Error('Máy chủ chưa mở luồng đăng nhập.');
      if (lifetime.signal.aborted) {
        await client.request('/api/account-profiles/sign-in/cancel', { body: { loginId: result.loginId } });
        return;
      }
      activeSignInIdentifier.current = result.loginId;
      setSignInIdentifier(result.loginId);
      setSignInMessage(`Đăng nhập trên trang ${providerNames[provider]} rồi quay lại đây.`);
    } catch (error) {
      if (!lifetime.signal.aborted) setErrorMessage(describeRequestError(error));
    } finally { setSaving(false); }
  }

  return <section className="management-view page-body">
    <header className="panel-heading"><h2>Tài khoản và hạn mức</h2>
      <button type="button" onClick={onClose}>Đóng</button>
    </header>
    <div className="action-row">
      <button type="button" disabled={saving} data-testid="refresh-discovered-accounts" onClick={() => { void refreshAllAccounts(); }}>
        Làm mới hạn mức
      </button>
    </div>
    <div className="stack" data-testid="discovered-accounts">
      {(['codex', 'antigravity', ...suspendedProviders] as const).map((provider) => <ProviderSection key={provider}
        provider={provider} addButton={<button type="button" data-testid="btn-usage-add-account" data-provider={provider}
          disabled={provider === 'claude' || provider === 'custom_cli'} onClick={() => openSignIn(provider)}>
          Thêm tài khoản
        </button>}>
        {orderedProfiles.filter((profile) => profile.provider === provider).map((profile) => {
          const { profileId } = profile;
          const identifier = `usage-${profileId}`;
          const rank = profileOrder.indexOf(profileId);
          const showing = expanded.has(profileId);
          const label = profile.displayLabel ?? profile.workspaceName ?? profileId;
          const antigravityEmail = provider === 'antigravity' ? profile.accountEmail : null;
          const accountTitle = antigravityEmail ?? profile.nickname ?? label;
          const rememberedName = profile.nickname ?? (profile.displayLabel &&
            ![profileId, profile.distributionName, antigravityEmail].includes(profile.displayLabel) &&
            !/^Harness-(?:AGY|Antigravity)-/iu.test(profile.displayLabel) ? profile.displayLabel : null);
          const planBadge = provider === 'antigravity' && profile.planBadge !== 'UNKNOWN' ? profile.planBadge : null;
          const inactive = profile.status !== 'ACTIVE';
          const snapshotSummary = readCapabilitySnapshotSummary(profile);
          const observedLabel = formatTimestamp(snapshotSummary.observedAtUtc);
          const visibleChoices = (profileChoicesMap[profileId] ?? []).filter((choice) => !isModelHiddenFromDropdown(choice));
          const availableChoices = visibleChoices.filter((choice) => choice.status === 'AVAILABLE');
          const unverifiedChoices = visibleChoices.filter((choice) => choice.status === 'ENTITLEMENT_UNVERIFIED');
          const unsupportedChoices = visibleChoices.filter((choice) => choice.status === 'UNSUPPORTED_BY_ACCOUNT');
          const effectiveEntitlementStatus = profile.capabilityVerificationState === 'ENTITLEMENT_UNVERIFIED'
            ? 'UNVERIFIED'
            : snapshotSummary.entitlementStatus;
          const entitlementLabel = effectiveEntitlementStatus
            ? (entitlementStatusLabels[effectiveEntitlementStatus] ?? effectiveEntitlementStatus)
            : (availableChoices.length > 0 ? 'Đã có danh sách live' : 'Chưa xác minh quyền');
          const verificationReasonCode = snapshotSummary.reasonCode ?? profile.capabilityReasonCode ?? null;
          const quotaStatusLabel = profile.quotaStatus
            ? (quotaStatusLabels[profile.quotaStatus] ?? profile.quotaStatus)
            : null;
          return <article className="desktop-card card account-card" key={profileId} data-profile-id={profileId}
            draggable={!saving} onDragStart={(event) => { setDraggedIdentifier(profileId); event.dataTransfer.setData('text/plain', profileId); }}
            onDragEnd={() => setDraggedIdentifier('')} onDragOver={(event) => { if (draggedIdentifier) event.preventDefault(); }}
            onDrop={(event) => { event.preventDefault(); void moveProfile(draggedIdentifier, rank); setDraggedIdentifier(''); }}>
            <div className="panel-heading"><div>
              <div className="antigravity-account-title"><strong
                data-testid={antigravityEmail ? `profile-account-email-${profileId}` : undefined}>{accountTitle}</strong>
                {planBadge && <span data-testid={`profile-plan-badge-${profileId}`}
                  className="antigravity-plan-badge" data-plan={planBadge}>{planBadge}</span>}
              </div>
              {provider === 'antigravity' && rememberedName && rememberedName !== accountTitle &&
                <p className="muted">{rememberedName}</p>}
              {!antigravityEmail && (profile.accountEmail ?? profile.emailMasked) &&
                (profile.accountEmail ?? profile.emailMasked) !== accountTitle &&
                <p className="muted" data-testid={`profile-account-email-${profileId}`}>{profile.accountEmail ?? profile.emailMasked}</p>}
            </div>
              <span className={`account-indicator ${inactive ? 'inactive' : ''}`}>{inactive ? 'Đang tắt' : 'Đang hoạt động'}</span>
            </div>
            <div className="action-row">
              <span data-testid={`profile-priority-rank-${profileId}`}>Ưu tiên #{rank + 1}</span>
              <button type="button" aria-label={`Tăng ưu tiên ${label}`} data-testid={`profile-move-up-${profileId}`}
                disabled={saving || rank <= 0} onClick={() => { void moveProfile(profileId, rank - 1); }}>↑</button>
              <button type="button" aria-label={`Giảm ưu tiên ${label}`} data-testid={`profile-move-down-${profileId}`}
                disabled={saving || rank === profileOrder.length - 1} onClick={() => { void moveProfile(profileId, rank + 1); }}>↓</button>
              <button type="button" data-testid={`acc09-${profileId}`} aria-expanded={showing} aria-controls={identifier}
                onClick={() => setExpanded((previousValue) => {
                  const updated = new Set(previousValue);
                  if (updated.has(profileId)) updated.delete(profileId); else updated.add(profileId);
                  return updated;
                })}>{showing ? 'Ẩn chi tiết' : 'Xem chi tiết'}</button>
            </div>
            <section aria-label={`Hạn mức quota ${label}`}>
              {quotaStatusLabel && <p className="small muted">Hạn mức: <span className="tag">{quotaStatusLabel}</span></p>}
              {['5h', '7d'].map((windowLabel) => <UsageWindow key={windowLabel} label={windowLabel}
                accountLabel={label} value={profile.windows?.[windowLabel]} />)}
            </section>
            {(provider === 'codex' || provider === 'antigravity') && <section
              className="account-entitlement" data-testid={`profile-live-models-${profileId}`}
              aria-label={`Quyền model live ${label}`}>
              <div className="row wrap">
                <strong className="small">Model live</strong>
                <span className={`tag${availableChoices.length > 0 && snapshotSummary.entitlementStatus !== 'FAILED' ? ' accent' : ''}`}>
                  {entitlementLabel}
                </span>
                {snapshotSummary.source && <span className="tag">{snapshotSummary.source}</span>}
              </div>
              <p className="small">
                {availableChoices.length > 0
                  ? availableChoices.map((choice) => choice.modelId).join(', ')
                  : 'Chưa có danh sách model live — bấm Làm mới để xác minh quyền'}
              </p>
              <p className="small muted">
                {observedLabel && snapshotSummary.observedAtUtc
                  ? <>Đo lúc <time dateTime={snapshotSummary.observedAtUtc}>{observedLabel}</time></>
                  : 'Chưa ghi nhận mốc đo capability'}
                {verificationReasonCode ? ` · Mã xác minh: ${verificationReasonCode}` : ''}
                {unverifiedChoices.length > 0 ? ` · ${unverifiedChoices.length} model chưa xác minh quyền` : ''}
                {unsupportedChoices.length > 0 ? ` · ${unsupportedChoices.length} model chưa mở trên tài khoản` : ''}
              </p>
            </section>}
            <div id={identifier} hidden={!showing} className="account-details">
              <dl>
                <dt>Xác thực</dt><dd data-status-kind="auth">{profile[authenticationStateField] ?? 'UNKNOWN'}</dd>
                <dt>Khả năng chạy</dt><dd data-status-kind="capable">{profile.capable === undefined ? 'UNKNOWN' : profile.capable ? 'CAPABLE' : 'NOT_CAPABLE'}</dd>
                <dt>Quota</dt><dd data-status-kind="quota">QUOTA:{profile.quotaStatus ?? profile.quotaState ?? 'UNKNOWN'}</dd>
                <dt>Chính sách</dt><dd data-status-kind="policy">POLICY:{profile.policyStatus ?? 'UNKNOWN'}</dd>
                <dt>Quyền model</dt><dd data-status-kind="entitlement">{snapshotSummary.entitlementStatus ?? 'UNKNOWN'}</dd>
                {snapshotSummary.reasonCode && <><dt>Chi tiết xác minh</dt><dd>{snapshotSummary.reasonCode}</dd></>}
              </dl>
              {provider === 'codex' && profile.policyStatus !== 'UNKNOWN' && profile.fastMode && <label>Fast 1.5x <select
                data-testid="profile-fast-mode" value={profile.fastMode} disabled={saving} onChange={(event) => {
                  void updateProfile('/api/account-profiles/update', { profileId, fastMode: event.currentTarget.value });
                }}><option value="auto_promo">Tự động theo gói</option><option value="always_on">Luôn bật</option>
                <option value="off">Tắt</option></select></label>}
            </div>
            <div className="action-row">
              <button type="button" disabled={saving} data-testid={`profile-toggle-${profileId}`} onClick={() => {
                void updateProfile('/api/account-profiles/update', { profileId, status: inactive ? 'ACTIVE' : 'DISABLED' });
              }}>{inactive ? 'Bật' : 'Tạm tắt'}</button>
              <button type="button" disabled={saving} data-testid={`profile-refresh-${profileId}`} onClick={() => {
                void updateProfile('/api/account-profiles/refresh', { profileId, force: true, refreshCapabilities: true }, true, accountTitle);
              }}>Làm mới</button>
              <button type="button" disabled={saving} data-testid={`profile-delete-${profileId}`} onClick={() => {
                void updateProfile('/api/account-profiles/delete', { profileId });
              }}>Xóa</button>
            </div>
          </article>;
        })}
      </ProviderSection>)}
    </div>
    {localAccounts.length > 0 && <section className="stack" data-testid="local-discovered-accounts">
      <h3>Tài khoản CLI cục bộ đã phát hiện trên máy</h3>
      {localAccounts.map((account) => {
        const displayedEmail = account.accountEmail ?? account.emailMasked;
        return <article key={account.accountKey} className="card local-account-card">
          <div className="panel-heading">
            <div><small className="muted">{providerNames[account.provider]}</small><h3>{account.workspaceName}</h3>
              {displayedEmail
                ? <p className="muted" data-testid={`local-account-email-${account.provider}`}>{displayedEmail}</p>
                : account.provider === 'antigravity' && !account.workspaceName.includes('@') &&
                  <p className="muted" data-testid="local-account-email-hint">CLI agy.exe chưa trả về email tự động — nhập Gmail khi liên kết để phân biệt nick.</p>}
            </div>
            <div className="action-row"><span className="tag">{account.workspaceType}</span>
              <span className={`tag${account.status === 'LIVE' ? ' accent' : ''}`}><span className="dot" />{account.status}</span></div>
          </div>
          {['5h', '7d'].filter((windowLabel) => readQuotaWindow(account.windows[windowLabel])).map((windowLabel) =>
            <UsageWindow key={windowLabel} label={windowLabel} accountLabel={account.workspaceName} value={account.windows[windowLabel]} />)}
          <button type="button" className="compact-button" onClick={() => openSignIn(account.provider)}>
            {account.provider === 'codex' ? 'Đăng nhập vào bể Harness' : 'Liên kết tài khoản'}
          </button>
        </article>;
      })}
    </section>}
    {approvals && <ApprovalsPanel client={client} approvals={approvals} onChanged={onApprovalsChanged} />}
    {signInProvider && <dialog className="desktop-dialog" open aria-label={`Thêm tài khoản ${providerNames[signInProvider]}`}>
      <h2>{providerNames[signInProvider]}</h2>
      {signInProvider === 'codex' && <button type="button" disabled={saving || Boolean(signInIdentifier)} data-testid="btn-sign-in-account" onClick={() => {
        void signIn(signInProvider);
      }}>Đăng nhập tài khoản</button>}
      {signInMessage && <p role="status">{signInMessage}</p>}
      {authorizationUrl && <a href={authorizationUrl} target="_blank"
        {...{ [linkRelationshipAttribute]: 'noopener noreferrer' }}>Mở trang đăng nhập Codex</a>}
      {signInProvider === 'antigravity' && <>
        <section aria-label="Antigravity mặc định trên Windows">
          <h3>Antigravity mặc định trên Windows</h3>
          <p>Dùng tài khoản Antigravity đang đăng nhập sẵn trên Windows (chỉ giữ được 1 tài khoản chính; thêm nhiều tài khoản độc lập ở danh sách bên dưới).</p>
          {nativeProfileRegistered ? <p role="status">Đã liên kết tài khoản Windows.</p>
            : antigravityNativeAvailable ? <div className="stack">
              <label>Tên hiển thị / Gmail nhận diện
                <input name="nativeDisplayLabel" data-testid="antigravity-native-label-input" maxLength={80}
                  placeholder="vd: ten.gmail@gmail.com" value={nativeDisplayLabel}
                  onChange={(event) => setNativeDisplayLabel(event.currentTarget.value)} />
              </label>
              <button type="button" className="primary" data-testid="btn-add-antigravity-native"
                disabled={saving} onClick={() => {
                  const chosenLabel = nativeDisplayLabel.trim() || 'Antigravity mặc định trên Windows';
                  void updateProfile('/api/account-profiles', { provider: 'antigravity', workspaceType: 'PERSONAL',
                    profileId: nativeAntigravityProfileIdentifier, displayLabel: chosenLabel }, true);
                }}>Liên kết tài khoản Windows</button>
            </div>
              : <p>{antigravityNativeAvailable === null ? 'Đang kiểm tra tài khoản Windows…' : 'Antigravity trên Windows chưa sẵn sàng.'}</p>}
        </section>
        <AntigravityWindowsSubsystemEnvironments client={client} saving={saving} setSaving={setSaving}
          setErrorMessage={setErrorMessage} setSignInMessage={setSignInMessage} onRefresh={onRefresh} onDiscover={discover} />
      </>}
      {errorMessage && <p role="alert">{errorMessage}</p>}
      <button type="button" onClick={() => {
        closeSignIn(); setSignInProvider(null); setSignInIdentifier(''); setSignInMessage(''); setAuthorizationUrl('');
        setNativeDisplayLabel('');
      }}>Hủy</button>
    </dialog>}
    {!signInProvider && errorMessage && <p role="alert">{errorMessage}</p>}
  </section>;
}
