/** Hiển thị lane, phê duyệt và quota trong cột phải, giữ lựa chọn diff theo dự án. */
import { useEffect, useRef, useState } from 'react';
import { isList, isRecord, type WorkspaceLane } from '../contracts/workspace_state.ts';
import { hasAnyValidQuotaWindow, readQuotaWindow, type AccountProfile } from '../contracts/account_usage.ts';
import { describeRequestError, endpoint, type HarnessClient } from '../services/harness_client.ts';
import { ApprovalsPanel, type PendingApproval } from '../panels/approvals_panel.tsx';

/** Định dạng mốc giờ địa phương HH:mm cho huy hiệu số liệu cũ ở sidebar và cột phải. */
function formatLocalHourMinute(timestampUtc: string | null | undefined): string | null {
  if (!timestampUtc) return null;
  const parsedMilliseconds = Date.parse(timestampUtc);
  if (!Number.isFinite(parsedMilliseconds)) return null;
  const date = new Date(parsedMilliseconds);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export type ControlCenterTab = 'lanes' | 'approvals' | 'quota';

interface ControlCenterProperties {
  client: HarnessClient;
  projectId: string | null;
  compact: boolean;
  lanes: WorkspaceLane[];
  profiles: AccountProfile[];
  workers: { laneId: string; state: string }[];
  tab: ControlCenterTab;
  onTabChange: (tab: ControlCenterTab) => void;
  approvals: PendingApproval[];
  onApprovalsChanged: () => Promise<void>;
}

interface DiffFile {
  path: string;
  status: string;
  hunks: string[];
}

/** Hiển thị hạn mức tại sidebar và hủy yêu cầu làm mới khi Owner đổi dự án. */
export function AccountQuotaPanel({ client, projectId, profiles, onRefresh, onAddCodex, editing, defaultOpen }: {
  client: HarnessClient; projectId: string | null; profiles: AccountProfile[];
  onRefresh: (signal?: AbortSignal) => Promise<void>; onAddCodex: () => void; editing: boolean; defaultOpen: boolean;
}) {
  const lifetime = useRef<AbortController | null>(null);
  const [samples, setSamples] = useState(
    () => new Map<string, { windows: Record<string, unknown>; capturedAtMilliseconds: number }>(),
  );
  const [pending, setPending] = useState(false);
  const [refreshProgress, setRefreshProgress] = useState<{ current: number; total: number } | null>(null);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => { controller.abort(); lifetime.current = null; };
  }, [client, projectId]);

  /** Cập nhật hạn mức và capability lần lượt cho từng hồ sơ để tránh tranh chấp WSL2, bỏ phản hồi khi sidebar rời dự án. */
  async function update(fastMode?: { profileId: string; value: string }) {
    const signal = lifetime.current?.signal;
    if (!signal || pending) return;
    setPending(true); setErrorMessage('');
    try {
      if (fastMode) {
        await client.request('/api/account-profiles/update', { body: { profileId: fastMode.profileId, fastMode: fastMode.value }, signal });
      } else {
        const nextSamples = new Map<string, { windows: Record<string, unknown>; capturedAtMilliseconds: number }>();
        const issues: string[] = [];
        const activeProfiles = profiles.filter((profile) => profile.status === 'ACTIVE');
        for (let index = 0; index < activeProfiles.length; index += 1) {
          const profile = activeProfiles[index];
          if (!profile || signal.aborted) break;
          setRefreshProgress({ current: index + 1, total: activeProfiles.length });
          const profileLabel = profile.displayLabel ?? profile.profileId;
          try {
            const result = projectId
              ? await client.request(endpoint('/api/account-profiles/usage', {
                projectId,
                profileId: profile.profileId,
                force: '1',
                refreshCapabilities: '1',
              }), { signal })
              : await client.request('/api/account-profiles/refresh', {
                body: { profileId: profile.profileId, force: true, refreshCapabilities: true },
                signal,
              });
            if (signal.aborted) break;
            if (
              isRecord(result) &&
              result.probeStatus !== 'UNKNOWN' &&
              isRecord(result.windows) &&
              hasAnyValidQuotaWindow(result.windows)
            ) {
              nextSamples.set(profile.profileId, {
                windows: result.windows,
                capturedAtMilliseconds: Date.now(),
              });
            }
            if (isRecord(result) && result.probeStatus === 'UNKNOWN') {
              const reasonText = typeof result.reason === 'string' && result.reason ? result.reason : 'UNKNOWN';
              issues.push(`Không đọc được hạn mức ${profileLabel} (${reasonText}).`);
            } else if (isRecord(result) && isRecord(result.capabilityRefresh) && result.capabilityRefresh.status === 'FAILED') {
              const reasonText = typeof result.capabilityRefresh.reasonCode === 'string' && result.capabilityRefresh.reasonCode
                ? result.capabilityRefresh.reasonCode
                : 'CAPABILITY_PROBE_FAILED';
              issues.push(`Không xác minh được danh sách model ${profileLabel} (${reasonText}).`);
            }
          } catch (error) {
            if (signal.aborted) throw error;
            issues.push(`${profileLabel}: ${describeRequestError(error)}`);
          }
        }
        signal.throwIfAborted();
        setSamples(nextSamples);
        if (issues.length > 0) setErrorMessage(issues.join(' '));
      }
      await onRefresh(signal);
    } catch (error) {
      if (!signal.aborted) setErrorMessage(describeRequestError(error));
    } finally {
      if (!signal.aborted) {
        setRefreshProgress(null);
        setPending(false);
      }
    }
  }

  return <details open={defaultOpen} className="sidebar-quota-card" data-testid="account-quota-panel">
    <summary>{defaultOpen ? 'Tài khoản và hạn mức' : 'Xem nhanh hạn mức'}</summary>
    <div className="action-row">
      <button type="button" disabled={pending} onClick={() => { void update(); }}>
        {refreshProgress ? `Đang làm mới (${refreshProgress.current}/${refreshProgress.total})…` : 'Làm mới'}
      </button>
      <button type="button" data-testid="btn-add-account" data-provider="codex" onClick={onAddCodex}>Thêm tài khoản Codex</button>
    </div>
    {profiles.map((profile) => {
      const sampleEntry = samples.get(profile.profileId);
      const profileIndicatesStale = profile.quotaStale === true ||
        (!hasAnyValidQuotaWindow(profile.windows) && hasAnyValidQuotaWindow(profile.staleWindows));
      const profileUpdatedMilliseconds = profile.updatedAtUtc ? Date.parse(profile.updatedAtUtc) : Number.NaN;
      const sampleStillFresh = Boolean(
        sampleEntry &&
        !profileIndicatesStale &&
        (!Number.isFinite(profileUpdatedMilliseconds) || sampleEntry.capturedAtMilliseconds >= profileUpdatedMilliseconds),
      );
      const effectiveLiveWindows = !profileIndicatesStale && hasAnyValidQuotaWindow(profile.windows)
        ? profile.windows
        : (sampleStillFresh && sampleEntry && hasAnyValidQuotaWindow(sampleEntry.windows) ? sampleEntry.windows : null);
      const usingStaleWindows = effectiveLiveWindows === null && hasAnyValidQuotaWindow(profile.staleWindows);
      const displayedWindows = effectiveLiveWindows ?? (usingStaleWindows ? profile.staleWindows : null);
      const staleTimeLabel = usingStaleWindows ? formatLocalHourMinute(profile.staleObservedAtUtc) : null;
      return <article key={profile.profileId}>
        <strong title={profile.displayLabel ?? profile.profileId}>{profile.displayLabel ?? profile.profileId}</strong>
        {usingStaleWindows && <span className="sidebar-stale-badge" data-testid={`sidebar-stale-quota-badge-${profile.profileId}`}>
          {staleTimeLabel ? `Số liệu cũ lúc ${staleTimeLabel}` : 'Số liệu cũ'}
        </span>}
        {['5h', '7d'].map((label) => {
          const windowEntry = readQuotaWindow(displayedWindows?.[label]);
          return <div className="quota-row" key={label}><span>{label}</span>{windowEntry ? <>
            <progress className="progress" value={100 - windowEntry.remainingPercentage} max={100} aria-label={`${profile.profileId}, hạn mức ${label} đã dùng`} />
            <strong>{windowEntry.remainingPercentage}% còn lại</strong>
          </> :
            <span>Chưa có số liệu</span>}</div>;
        })}
        {editing && profile.provider === 'codex' && profile.fastMode && profile.policyStatus !== 'UNKNOWN' &&
          <label>Fast 1.5x <select data-testid="profile-fast-mode" value={profile.fastMode} disabled={pending} onChange={(event) => {
            void update({ profileId: profile.profileId, value: event.currentTarget.value });
          }}><option value="auto_promo">Tự động theo gói</option><option value="always_on">Luôn bật</option>
            <option value="off">Tắt</option></select></label>}
      </article>;
    })}
    {errorMessage && <p role="alert">{errorMessage}</p>}
  </details>;
}

/** Kiểm từng tệp diff và dòng thay đổi trước khi hiển thị như văn bản. */
function isDiffFile(value: unknown): value is DiffFile {
  return isRecord(value) && typeof value.path === 'string' && typeof value.status === 'string' &&
    isList(value.hunks, (hunk): hunk is string => typeof hunk === 'string');
}

/** Lưu đúng lane trong tab hiện tại để F5 mở lại cùng diff. */
function readActiveLane(projectId: string | null) {
  if (!projectId) return '';
  try { return sessionStorage.getItem(`harness.desktop.diff.${projectId}`) ?? ''; } catch { return ''; }
}

/** Tải từng trang diff, cho phép rollback khi máy chủ đã xác nhận revision đã áp dụng. */
function LaneDiffDialog({ client, projectId, laneId, onClose }: {
  client: HarnessClient; projectId: string; laneId: string; onClose: () => void;
}) {
  const [view, setView] = useState('candidate');
  const [cursor, setCursor] = useState('');
  const [nextCursor, setNextCursor] = useState('');
  const [files, setFiles] = useState<DiffFile[]>([]);
  const [feedback, setFeedback] = useState('');
  const [rollback, setRollback] = useState<{ candidateRevision: string; runId: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const lanePath = '/api/lanes/' + encodeURIComponent(laneId);

  useEffect(() => {
    const lifetime = new AbortController();
    setFeedback('Đang đọc thay đổi…');
    void client.request(endpoint(lanePath + '/diff', { projectId, view, cursor: cursor || undefined }), { signal: lifetime.signal })
      .then((result) => {
        if (lifetime.signal.aborted || !isRecord(result)) return;
        if (result.availability !== 'AVAILABLE') {
          setFeedback('Chưa có thay đổi đã được xác minh cho làn này.');
          return;
        }
        if (!isList(result.files, isDiffFile)) throw new Error('Dữ liệu diff không hợp lệ.');
        const page = result.files;
        setFiles((previousValue) => cursor ? [...previousValue, ...page] : page);
        setNextCursor(typeof result.nextCursor === 'string' ? result.nextCursor : '');
        setRollback(result.rollbackEnabled === true && typeof result.integrationRunId === 'string' &&
          typeof result.appliedRevision === 'string' ? {
            candidateRevision: result.appliedRevision, runId: result.integrationRunId,
          } : null);
        setFeedback('');
      }).catch((error: unknown) => { if (!lifetime.signal.aborted) setFeedback(describeRequestError(error)); });
    return () => lifetime.abort();
  }, [client, cursor, lanePath, projectId, view]);

  /** Đổi nguồn diff và bắt đầu ở trang đầu. */
  function selectView(value: string) {
    if (value === view) return;
    setFiles([]); setCursor(''); setNextCursor(''); setRollback(null); setConfirming(false); setView(value);
  }

  return <dialog open className="desktop-dialog" data-testid="lane-diff-dialog" aria-label="Thay đổi của làn">
    <h2>Thay đổi của làn {laneId}</h2>
    <div className="action-row">
      <button type="button" onClick={() => selectView('candidate')}>Ứng viên</button>
      <button type="button" onClick={() => selectView('applied')}>Đã áp dụng</button>
      <button type="button" onClick={onClose}>Đóng</button>
    </div>
    {files.map((file, index) => <section key={`${file.path}-${index}`}>
      <h3>{file.path} · {file.status}</h3>
      <pre className="workspace-diff-lines">{file.hunks.flatMap((hunk) => hunk.split('\n')).map((line, lineIndex) =>
        <span key={lineIndex} className={line.startsWith('+') ? 'diff-addition' :
          line.startsWith('-') ? 'diff-deletion' : 'diff-context'}>{line}</span>)}</pre>
    </section>)}
    {nextCursor && <button type="button" data-testid="next-diff-page" onClick={() => setCursor(nextCursor)}>Xem tiếp</button>}
    {rollback && !confirming && <button type="button" data-testid="lane-rollback" onClick={() => setConfirming(true)}>Hoàn tác</button>}
    {rollback && confirming && <button type="button" data-testid="confirm-lane-rollback" disabled={saving} onClick={() => {
      setSaving(true);
      void client.request(lanePath + '/rollback', { body: { projectId, ...rollback } }).then((result) => {
        const files = isRecord(result) && isRecord(result.rollback) && isList(result.rollback.files, isRecord) ? result.rollback.files : [];
        const kept = files.filter((file) => file.status === 'SKIPPED_OWNER_MODIFIED' && typeof file.path === 'string')
          .map((file) => String(file.path));
        setFeedback(kept.length ? 'Đã hoàn tác. Giữ các tệp bạn đã sửa: ' + kept.join(', ') : 'Đã hoàn tác các tệp trong lượt tích hợp.');
        setRollback(null); setConfirming(false);
      }).catch((error: unknown) => setFeedback(describeRequestError(error))).finally(() => setSaving(false));
    }}>Xác nhận hoàn tác</button>}
    <p role="status">{feedback}</p>
  </dialog>;
}

/** Các tab chỉ đổi nội dung cột phải; chat và luồng SSE giữ nguyên. */
export function ControlCenter({ client, projectId, compact, lanes, profiles, workers, tab, onTabChange,
  approvals, onApprovalsChanged }: ControlCenterProperties) {
  const [selectedLane, setSelectedLane] = useState(() => readActiveLane(projectId));

  /** Lưu lựa chọn hàm xem diff sau F5 và xóa khi Owner đóng hộp thoại. */
  function selectLane(laneId: string) {
    setSelectedLane(laneId);
    if (!projectId) return;
    try {
      if (laneId) sessionStorage.setItem(`harness.desktop.diff.${projectId}`, laneId);
      else sessionStorage.removeItem(`harness.desktop.diff.${projectId}`);
    } catch {
      // Trình duyệt có thể chặn lưu trữ riêng của tab.
    }
  }

  return <aside className="control-center workspace-panel" aria-label="Trung tâm điều khiển">
    <header className="rail-header"><div><h2>{compact ? 'Điều khiển' : 'Control Center'}</h2>
      {!compact && <small className="muted">Theo dõi và phê duyệt</small>}</div></header>
    <nav className="control-tabs" aria-label="Công cụ điều khiển">
      <button type="button" aria-pressed={tab === 'lanes'} onClick={() => onTabChange('lanes')}>{compact ? 'Làn làm việc' : 'Agents/Lanes + Diff'}</button>
      <button type="button" aria-pressed={tab === 'approvals'} onClick={() => onTabChange('approvals')}>Phê duyệt</button>
      <button type="button" aria-pressed={tab === 'quota'} onClick={() => onTabChange('quota')}>{compact ? 'Hạn mức' : 'Quota live'}</button>
    </nav>
    <div className="rail-body control-content">
      {tab === 'lanes' && <section aria-label="Làn làm việc">
        {!lanes.length && !workers.length ? <p className="muted small">Chưa có làn làm việc.</p> : <div className="stack" data-testid="lanes-realtime-strip">
          <p data-testid="lanes-realtime-summary">{workers.length ? workers.map((worker) => worker.state).join(' · ') : `${lanes.length} làn có thể xem thay đổi`}</p>
          {[...new Set([...lanes.map((lane) => lane.laneId), ...workers.map((worker) => worker.laneId)])].map((laneIdentifier) => {
            const lane = lanes.find((entry) => entry.laneId === laneIdentifier);
            const workerState = workers.find((worker) => worker.laneId === laneIdentifier)?.state;
            return <article className="desktop-card card lane-card" key={laneIdentifier}>
              <strong>{workerState ? `${laneIdentifier} · ${workerState}` : laneIdentifier}</strong>
              <p>{[lane?.role, lane?.model, lane?.status].filter(Boolean).join(' · ')}</p>
              <button type="button" data-testid="open-lane-diff" data-lane-id={laneIdentifier}
                disabled={!projectId} onClick={() => selectLane(laneIdentifier)}>Xem Diff</button>
            </article>;
          })}
        </div>}
      </section>}
      {tab === 'approvals' && <ApprovalsPanel client={client} approvals={approvals} onChanged={onApprovalsChanged} />}
      {tab === 'quota' && <section className="stack" aria-label="Hạn mức còn lại">
        {profiles.length === 0 && <p className="muted small">Chưa có tài khoản.</p>}
        {profiles.map((profile) => {
          const hasLiveWindows = profile.quotaStale !== true && hasAnyValidQuotaWindow(profile.windows);
          const usingStaleWindows = !hasLiveWindows && hasAnyValidQuotaWindow(profile.staleWindows);
          const displayedWindows = hasLiveWindows ? profile.windows : (usingStaleWindows ? profile.staleWindows : profile.windows);
          const staleTimeLabel = usingStaleWindows ? formatLocalHourMinute(profile.staleObservedAtUtc) : null;
          return <article className="desktop-card card" key={profile.profileId}>
            <div className="panel-heading">
              <strong>{profile.displayLabel ?? profile.profileId}</strong>
              {usingStaleWindows && <span className="stale-quota-badge">
                {staleTimeLabel ? `Số liệu cũ lúc ${staleTimeLabel}` : 'Số liệu cũ'}
              </span>}
            </div>
            <dl>{['5h', '7d'].map((label) => {
              const windowEntry = readQuotaWindow(displayedWindows?.[label]);
              return <div className={usingStaleWindows ? 'quota-window stale' : 'quota-window'} key={label}>
                <div className="quota-row"><dt>{label}</dt><dd>{windowEntry ? `${windowEntry.remainingPercentage}%` : 'Chưa có số liệu'}</dd></div>
                {windowEntry && <progress className="progress" value={windowEntry.remainingPercentage} max={100}
                  aria-label={`${profile.profileId}, hạn mức ${label} còn lại`} />}
              </div>;
            })}</dl>
          </article>;
        })}
      </section>}
    </div>
    {projectId && selectedLane && <LaneDiffDialog key={selectedLane} client={client} projectId={projectId}
      laneId={selectedLane} onClose={() => selectLane('')} />}
  </aside>;
}
