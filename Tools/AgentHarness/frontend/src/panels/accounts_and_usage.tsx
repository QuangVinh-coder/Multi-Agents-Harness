/** Quản lý bể tài khoản dùng chung, thứ tự ưu tiên theo từng hãng, công tắc tự xoay và hạn mức. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  authenticationStateField,
  DEFAULT_OWNER_ROTATION_POLICY,
  hasAnyValidQuotaWindow,
  isAccountProfile,
  isModelHiddenFromDropdown,
  mergeQuotaWindows,
  parseOwnerRotationPolicy,
  readCapabilitySnapshotSummary,
  readProfileModelChoices,
  readQuotaWindow,
  type AccountProfile,
  type DiscoveredAccount,
  type OwnerRotationPolicy,
} from '../contracts/account_usage.ts';
import { isList, isNonemptyText, isRecord } from '../contracts/workspace_state.ts';
import { describeRequestError, endpoint, HarnessRequestError, type HarnessClient } from '../services/harness_client.ts';
import { AntigravityWindowsSubsystemEnvironments } from './antigravity_wsl_environments.tsx';
import { ApprovalsPanel, type PendingApproval } from './approvals_panel.tsx';

interface AccountsAndUsageProperties {
  client: HarnessClient;
  approvals?: PendingApproval[];
  onApprovalsChanged: () => Promise<void>;
  profiles: AccountProfile[];
  rotationPolicy?: OwnerRotationPolicy;
  onRotationPolicyChange?: (policy: OwnerRotationPolicy) => void;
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

/** Đọc tài khoản CLI theo nguồn phát hiện, tách khỏi các slot và hồ sơ đã đăng ký. */
function readLocalAccounts(value: unknown): DiscoveredAccount[] {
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
      providerPriorityRank: typeof account.providerPriorityRank === 'number' && Number.isSafeInteger(account.providerPriorityRank)
        ? account.providerPriorityRank
        : null,
      windows: isRecord(account.windows) ? account.windows : {},
      staleWindows: isRecord(account.staleWindows) ? account.staleWindows : null,
      staleObservedAtUtc: isNonemptyText(account.staleObservedAtUtc) ? account.staleObservedAtUtc : null,
      quotaStale: account.quotaStale === true,
    }];
  });
}

/** Định dạng thời điểm ISO UTC theo lịch địa phương khi chuỗi hợp lệ. */
function formatTimestamp(timestamp: string | null): string | null {
  if (!timestamp) return null;
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString('vi-VN') : null;
}

/** Định dạng mốc giờ địa phương HH:mm cho huy hiệu số liệu cũ. */
function formatLocalHourMinute(timestampUtc: string | null | undefined): string | null {
  if (!timestampUtc) return null;
  const parsedMilliseconds = Date.parse(timestampUtc);
  if (!Number.isFinite(parsedMilliseconds)) return null;
  const date = new Date(parsedMilliseconds);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/** Hiển thị phần trăm và thanh tiến độ nếu có phép đo. Giá trị 0 vẫn vẽ đủ hai phần. */
function UsageWindow({ label, value, accountLabel, stale = false }: {
  label: string; value: unknown; accountLabel: string; stale?: boolean;
}) {
  const windowEntry = readQuotaWindow(value);
  return <div className={stale ? 'quota-window stale' : 'quota-window'}>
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

/** Tải hồ sơ khám phá, cho phép đổi ưu tiên độc lập từng hãng, gạt công tắc tự xoay và đăng nhập tài khoản mới. */
export function AccountsAndUsage({ client, profiles, rotationPolicy: initialRotationPolicy, onRotationPolicyChange,
  onRefresh, onClose, quickAddVersion, approvals, onApprovalsChanged }: AccountsAndUsageProperties) {
  const [discoveredProfiles, setDiscoveredProfiles] = useState<AccountProfile[]>([]);
  const [localAccounts, setLocalAccounts] = useState<DiscoveredAccount[]>([]);
  const [rotationPolicy, setRotationPolicy] = useState<OwnerRotationPolicy>(
    initialRotationPolicy ?? DEFAULT_OWNER_ROTATION_POLICY,
  );
  const [savingRotationPolicy, setSavingRotationPolicy] = useState(false);
  const [rotationNotice, setRotationNotice] = useState('');
  const [rotationError, setRotationError] = useState('');
  const [orderedIdentifiersByProvider, setOrderedIdentifiersByProvider] = useState<Partial<Record<'codex' | 'antigravity', string[]>>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [signInProvider, setSignInProvider] = useState<ProviderName | null>(quickAddVersion ? 'codex' : null);
  const [signInIdentifier, setSignInIdentifier] = useState('');
  const [signInMessage, setSignInMessage] = useState('');
  const [authorizationUrl, setAuthorizationUrl] = useState('');
  const [antigravityNativeAvailable, setAntigravityNativeAvailable] = useState<boolean | null>(null);
  const [nativeDisplayLabel, setNativeDisplayLabel] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [refreshProgress, setRefreshProgress] = useState<{ current: number; total: number; mode: 'quota' | 'catalog' } | null>(null);
  const [draggedProfile, setDraggedProfile] = useState<{ profileId: string; provider: ProviderName } | null>(null);
  const signInLifetime = useRef<AbortController | null>(null);
  const activeSignInIdentifier = useRef('');
  const discoveryGeneration = useRef(0);
  const rotationPolicyGeneration = useRef(0);
  const rotationPolicyReadController = useRef<AbortController | null>(null);

  useEffect(() => {
    if (initialRotationPolicy && !savingRotationPolicy) {
      setRotationPolicy(initialRotationPolicy);
    }
  }, [initialRotationPolicy, savingRotationPolicy]);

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
    const policyController = new AbortController();
    rotationPolicyReadController.current?.abort();
    rotationPolicyReadController.current = policyController;
    const readGeneration = ++rotationPolicyGeneration.current;
    void discover(false, lifetime.signal);
    void client.request('/api/account-profiles/rotation-policy', { signal: policyController.signal }).then((result) => {
      if (policyController.signal.aborted || readGeneration !== rotationPolicyGeneration.current) return;
      const parsedPolicy = parseOwnerRotationPolicy(isRecord(result) ? result.policy : null);
      if (parsedPolicy) {
        setRotationPolicy(parsedPolicy);
        onRotationPolicyChange?.(parsedPolicy);
      }
    }).catch((error: unknown) => {
      if (policyController.signal.aborted || readGeneration !== rotationPolicyGeneration.current) return;
      if (error instanceof HarnessRequestError && (error.status === 404 || error.status === 503)) return;
      setErrorMessage(describeRequestError(error));
    });
    return () => {
      lifetime.abort();
      policyController.abort();
      if (rotationPolicyReadController.current === policyController) {
        rotationPolicyReadController.current = null;
      }
    };
  }, [client, discover, onRotationPolicyChange]);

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
    // Khi hồ sơ đã xác nhận chuyển sang số liệu cũ, tuyệt đối không để cache discovery cũ đè ngược thành số liệu live.
    const profileIndicatesStale = profile.quotaStale === true ||
      (!hasAnyValidQuotaWindow(profile.windows) && hasAnyValidQuotaWindow(profile.staleWindows));
    const discoveryIndicatesStale = discovery?.quotaStale === true ||
      (discovery !== undefined && !hasAnyValidQuotaWindow(discovery.windows) && hasAnyValidQuotaWindow(discovery.staleWindows));
    const profileHasLiveWindows = !profileIndicatesStale && hasAnyValidQuotaWindow(profile.windows);
    const discoveryHasLiveWindows = !discoveryIndicatesStale && hasAnyValidQuotaWindow(discovery?.windows);
    const discoveryUpdatedMilliseconds = discovery?.updatedAtUtc ? Date.parse(discovery.updatedAtUtc) : Number.NaN;
    const profileUpdatedMilliseconds = profile.updatedAtUtc ? Date.parse(profile.updatedAtUtc) : Number.NaN;
    const discoveryIsStrictlyNewer = Number.isFinite(discoveryUpdatedMilliseconds) &&
      (!Number.isFinite(profileUpdatedMilliseconds) || discoveryUpdatedMilliseconds > profileUpdatedMilliseconds);
    const canUseDiscoveryLiveWindows = discoveryHasLiveWindows &&
      (!profileIndicatesStale || discoveryIsStrictlyNewer);
    const mergedWindows = profileHasLiveWindows
      ? profile.windows
      : (canUseDiscoveryLiveWindows ? discovery?.windows : profile.windows);
    const mergedStaleWindows = mergeQuotaWindows(profile.staleWindows, discovery?.staleWindows) ?? null;
    const mergedStaleObservedAtUtc = profile.staleObservedAtUtc ?? discovery?.staleObservedAtUtc ?? null;
    const mergedQuotaStale = !profileHasLiveWindows && !canUseDiscoveryLiveWindows &&
      (profileIndicatesStale || discoveryIndicatesStale);
    return [profile.profileId, {
      ...profile,
      windows: mergedWindows,
      staleWindows: mergedStaleWindows,
      staleObservedAtUtc: mergedStaleObservedAtUtc,
      quotaStale: mergedQuotaStale,
      providerPriorityRank: profile.providerPriorityRank ?? discovery?.providerPriorityRank ?? null,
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

  /** Lấy danh sách hồ sơ của riêng một hãng theo thứ tự tạm khi đang lưu hoặc thứ tự backend xác nhận. */
  function listOrderedProfilesForProvider(provider: ProviderName): AccountProfile[] {
    const providerProfiles = profiles
      .filter((profile) => profile.provider === provider)
      .flatMap((profile) => {
        const mergedProfile = profileMap.get(profile.profileId);
        return mergedProfile ? [mergedProfile] : [];
      });
    const pendingOrder = provider === 'codex' || provider === 'antigravity'
      ? orderedIdentifiersByProvider[provider]
      : undefined;
    if (!pendingOrder) return providerProfiles;
    const pendingOrderMap = new Map(pendingOrder.map((identifier, position) => [identifier, position]));
    return [...providerProfiles].sort((left, right) =>
      (pendingOrderMap.get(left.profileId) ?? Number.MAX_SAFE_INTEGER) -
      (pendingOrderMap.get(right.profileId) ?? Number.MAX_SAFE_INTEGER));
  }

  const orderedProfiles = (['codex', 'antigravity', ...suspendedProviders] as const)
    .flatMap((provider) => listOrderedProfilesForProvider(provider));
  const profileChoicesMap = readProfileModelChoices({ profiles: orderedProfiles }, orderedProfiles);
  const nativeProfileRegistered = profiles.some((profile) => profile.profileId === nativeAntigravityProfileIdentifier);

  /** Xóa thông báo và capability cũ trước khi mở lại hộp thoại. */
  function openSignIn(provider: ProviderName) {
    setErrorMessage('');
    setAntigravityNativeAvailable(null);
    setSignInProvider(provider);
  }

  /** Cập nhật đúng một công tắc Opt-in tự xoay tài khoản trả phí cùng hãng và kiểm chặt policy trả về. */
  async function toggleSameProviderRotation(enabled: boolean) {
    if (savingRotationPolicy) return;
    rotationPolicyReadController.current?.abort();
    const mutationGeneration = ++rotationPolicyGeneration.current;
    setSavingRotationPolicy(true);
    setRotationError('');
    setRotationNotice('');
    try {
      const responsePayload = await client.request('/api/account-profiles/rotation-policy', {
        body: { sameProviderPaidAutoRotationEnabled: enabled },
      });
      const updatedPolicy = parseOwnerRotationPolicy(isRecord(responsePayload) ? responsePayload.policy : null);
      if (!updatedPolicy) {
        throw new Error('Máy chủ trả về chính sách tự xoay không đúng định dạng.');
      }
      if (mutationGeneration !== rotationPolicyGeneration.current) return;
      setRotationPolicy(updatedPolicy);
      onRotationPolicyChange?.(updatedPolicy);
      setRotationNotice(
        updatedPolicy.sameProviderPaidAutoRotationEnabled
          ? 'Đã bật tự xoay tài khoản trả phí cùng hãng.'
          : 'Đã tắt tự xoay tài khoản trả phí cùng hãng.',
      );
      void onRefresh().catch(() => undefined);
    } catch (error) {
      if (mutationGeneration === rotationPolicyGeneration.current) {
        setRotationError(describeRequestError(error));
      }
    } finally {
      if (mutationGeneration === rotationPolicyGeneration.current) {
        setSavingRotationPolicy(false);
      }
    }
  }

  /** Đổi thứ tự ưu tiên chỉ trong cùng một hãng; nếu máy chủ từ chối thì hoàn về thứ tự đã xác nhận. */
  async function moveProfileWithinProvider(provider: 'codex' | 'antigravity', identifier: string, targetIndex: number) {
    const providerProfiles = listOrderedProfilesForProvider(provider);
    const providerOrder = providerProfiles.map((profile) => profile.profileId);
    const sourceIndex = providerOrder.indexOf(identifier);
    if (saving || sourceIndex < 0 || targetIndex < 0 || targetIndex >= providerOrder.length || sourceIndex === targetIndex) return;
    const orderedProfileIds = providerOrder.filter((profileId) => profileId !== identifier);
    orderedProfileIds.splice(targetIndex, 0, identifier);
    setSaving(true);
    setOrderedIdentifiersByProvider((previousValue) => ({ ...previousValue, [provider]: orderedProfileIds }));
    setErrorMessage('');
    try {
      await client.request('/api/account-profiles/reorder', { body: { orderedProfileIds, provider } });
      await onRefresh();
    } catch (error) {
      setErrorMessage(describeRequestError(error));
    } finally {
      setOrderedIdentifiersByProvider((previousValue) => {
        const updated = { ...previousValue };
        delete updated[provider];
        return updated;
      });
      setSaving(false);
    }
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

  /** Làm mới lần lượt từng hồ sơ đang hoạt động với tiến độ rõ ràng; tùy chọn quét lại danh mục model đầy đủ. */
  async function refreshAllAccounts(forceCatalogRescan = false) {
    if (saving) return;
    setSaving(true);
    setErrorMessage('');
    try {
      const activeProfiles = orderedProfiles.filter((profile) =>
        profile.status === 'ACTIVE' && (profile.provider === 'codex' || profile.provider === 'antigravity'));
      const issues: string[] = [];
      for (let index = 0; index < activeProfiles.length; index += 1) {
        const profile = activeProfiles[index];
        if (!profile) continue;
        setRefreshProgress({
          current: index + 1,
          total: activeProfiles.length,
          mode: forceCatalogRescan ? 'catalog' : 'quota',
        });
        const profileLabel = profile.accountEmail ?? profile.displayLabel ?? profile.profileId;
        try {
          const responsePayload = await client.request('/api/account-profiles/refresh', {
            body: {
              profileId: profile.profileId,
              force: true,
              refreshCapabilities: true,
              ...(forceCatalogRescan ? { forceCatalogRescan: true } : {}),
            },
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
    finally {
      setRefreshProgress(null);
      setSaving(false);
    }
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
    <section className="desktop-card card rotation-policy-card" aria-label="Tự xoay tài khoản trả phí cùng hãng">
      <label className={savingRotationPolicy ? 'rotation-policy-toggle disabled' : 'rotation-policy-toggle'}>
        <input
          type="checkbox"
          data-testid="toggle-same-provider-rotation"
          checked={rotationPolicy.sameProviderPaidAutoRotationEnabled}
          disabled={savingRotationPolicy}
          onChange={(event) => { void toggleSameProviderRotation(event.currentTarget.checked); }}
        />
        <span className="rotation-policy-copy">
          <span className="rotation-policy-heading">
            <strong>Tự xoay tài khoản trả phí cùng hãng theo thứ tự ưu tiên</strong>
            <span className={`tag${rotationPolicy.sameProviderPaidAutoRotationEnabled ? ' accent' : ''}`}>
              {rotationPolicy.sameProviderPaidAutoRotationEnabled ? 'Đang bật' : 'Đang tắt'}
            </span>
            {savingRotationPolicy && <span className="tag" role="status">Đang lưu…</span>}
          </span>
          <span className="small muted rotation-policy-description">
            {`Chỉ tự chuyển giữa các tài khoản trả phí cùng hãng theo thứ tự Ưu tiên #1, #2… khi hạn mức còn <= ${rotationPolicy.thresholdPercent}% sau khoảng nghỉ jitter ${rotationPolicy.jitterMinSeconds}–${rotationPolicy.jitterMaxSeconds}s. Luôn chặn tài khoản Free và không chuyển dự án WORK_CONFIDENTIAL sang tài khoản PERSONAL.`}
          </span>
        </span>
      </label>
      {rotationNotice && <p className="small muted" role="status">{rotationNotice}</p>}
      {rotationError && <p className="small" role="alert" data-testid="rotation-policy-error">{rotationError}</p>}
    </section>
    <div className="action-row">
      <button type="button" disabled={saving} data-testid="refresh-discovered-accounts" onClick={() => { void refreshAllAccounts(false); }}>
        {refreshProgress?.mode === 'quota'
          ? `Đang làm mới (${refreshProgress.current}/${refreshProgress.total})…`
          : 'Làm mới hạn mức'}
      </button>
      <button type="button" className="ghost compact-button" disabled={saving} data-testid="rescan-model-catalog"
        onClick={() => { void refreshAllAccounts(true); }}>
        {refreshProgress?.mode === 'catalog'
          ? `Đang quét danh mục (${refreshProgress.current}/${refreshProgress.total})…`
          : 'Quét lại danh mục model'}
      </button>
    </div>
    <div className="stack" data-testid="discovered-accounts">
      {(['codex', 'antigravity', ...suspendedProviders] as const).map((provider) => {
        const providerProfiles = listOrderedProfilesForProvider(provider);
        const canReorderProvider = provider === 'codex' || provider === 'antigravity';
        return <ProviderSection key={provider}
          provider={provider} addButton={<button type="button" data-testid="btn-usage-add-account" data-provider={provider}
            disabled={provider === 'claude' || provider === 'custom_cli'} onClick={() => openSignIn(provider)}>
            Thêm tài khoản
          </button>}>
          {providerProfiles.map((profile, providerIndex) => {
            const { profileId } = profile;
            const identifier = `usage-${profileId}`;
            const hasPendingProviderOrder = canReorderProvider && Boolean(orderedIdentifiersByProvider[provider]);
            const providerRank = hasPendingProviderOrder
              ? providerIndex + 1
              : (profile.providerPriorityRank ?? (providerIndex + 1));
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
            const hasLiveWindows = profile.quotaStale !== true && hasAnyValidQuotaWindow(profile.windows);
            const usingStaleWindows = !hasLiveWindows && hasAnyValidQuotaWindow(profile.staleWindows);
            const displayedWindows = hasLiveWindows
              ? profile.windows
              : (usingStaleWindows ? profile.staleWindows : profile.windows);
            const staleTimeLabel = usingStaleWindows ? formatLocalHourMinute(profile.staleObservedAtUtc) : null;
            return <article className="desktop-card card account-card" key={profileId} data-profile-id={profileId}
              data-provider={provider}
              draggable={!saving && canReorderProvider}
              onDragStart={(event) => {
                if (!canReorderProvider) return;
                setDraggedProfile({ profileId, provider });
                event.dataTransfer.setData('text/plain', profileId);
              }}
              onDragEnd={() => setDraggedProfile(null)}
              onDragOver={(event) => {
                if (canReorderProvider && draggedProfile && draggedProfile.provider === provider && draggedProfile.profileId !== profileId) {
                  event.preventDefault();
                }
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (canReorderProvider && draggedProfile && draggedProfile.provider === provider) {
                  void moveProfileWithinProvider(provider, draggedProfile.profileId, providerIndex);
                }
                setDraggedProfile(null);
              }}>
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
                <span data-testid={`profile-priority-rank-${profileId}`}>Ưu tiên #{providerRank}</span>
                {canReorderProvider && <>
                  <button type="button" aria-label={`Tăng ưu tiên ${label}`} data-testid={`profile-move-up-${profileId}`}
                    disabled={saving || providerIndex <= 0}
                    onClick={() => { void moveProfileWithinProvider(provider, profileId, providerIndex - 1); }}>↑</button>
                  <button type="button" aria-label={`Giảm ưu tiên ${label}`} data-testid={`profile-move-down-${profileId}`}
                    disabled={saving || providerIndex >= providerProfiles.length - 1}
                    onClick={() => { void moveProfileWithinProvider(provider, profileId, providerIndex + 1); }}>↓</button>
                </>}
                <button type="button" data-testid={`acc09-${profileId}`} aria-expanded={showing} aria-controls={identifier}
                  onClick={() => setExpanded((previousValue) => {
                    const updated = new Set(previousValue);
                    if (updated.has(profileId)) updated.delete(profileId); else updated.add(profileId);
                    return updated;
                  })}>{showing ? 'Ẩn chi tiết' : 'Xem chi tiết'}</button>
              </div>
              <section aria-label={`Hạn mức quota ${label}`}>
                {(quotaStatusLabel || usingStaleWindows) && <div className="row wrap small muted">
                  {quotaStatusLabel && <span>Hạn mức: <span className="tag">{quotaStatusLabel}</span></span>}
                  {usingStaleWindows && <span className="stale-quota-badge" data-testid={`profile-stale-quota-badge-${profileId}`}>
                    {staleTimeLabel ? `Số liệu cũ lúc ${staleTimeLabel}` : 'Số liệu cũ'}
                  </span>}
                </div>}
                {['5h', '7d'].map((windowLabel) => <UsageWindow key={windowLabel} label={windowLabel}
                  accountLabel={label} value={displayedWindows?.[windowLabel]} stale={usingStaleWindows} />)}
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
        </ProviderSection>;
      })}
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
        setNativeDisplayLabel(''); setSaving(false);
      }}>Hủy</button>
    </dialog>}
    {!signInProvider && errorMessage && <p role="alert">{errorMessage}</p>}
  </section>;
}
