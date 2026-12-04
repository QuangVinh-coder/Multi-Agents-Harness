/** Điều khiển listener từ xa, hiển thị URL đã kiểm và QR không chèn markup. */
import { useEffect, useRef, useState } from 'react';
import { isList, isNonemptyText, isRecord } from '../contracts/workspace_state.ts';
import { describeRequestError, type HarnessClient } from '../services/harness_client.ts';
import { ApprovalsPanel, VoiceDraftForm, type PendingApproval } from './approvals_panel.tsx';

/** Chỉ dùng địa chỉ HTTP(S) từ listener, không biến dữ liệu thành các URL thực thi mã. */
function isWebAddress(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const address = new URL(value);
    return (address.protocol === 'http:' || address.protocol === 'https:') && !address.username && !address.password;
  } catch { return false; }
}

/** Dựng đường SVG từ các ô tối trong ma trận đã kiểm. */
function RemoteQrCode({ value }: { value: unknown }) {
  if (!isRecord(value) || typeof value.size !== 'number' || ![21, 25, 29, 33].includes(value.size) ||
      !isList(value.modules, (row): row is boolean[] => isList(row, (cell): cell is boolean => typeof cell === 'boolean'))) return null;
  const { size, modules } = value;
  if (modules.length !== size || modules.some((row) => row.length !== size)) return null;
  const pathData = modules.flatMap((row, rowIndex) => row.flatMap((dark, columnIndex) =>
    dark ? [`M ${columnIndex} ${rowIndex} h1v1h-1z`] : [])).join(' ');
  return <svg className="remote-qr" data-testid="remote-qr" role="img" aria-label="Mã QR truy cập từ xa"
    viewBox={`-4 -4 ${size + 8} ${size + 8}`}>
    <rect x={-4} y={-4} width={size + 8} height={size + 8} fill="white" />
    <path d={pathData} fill="black" />
  </svg>;
}

/** Tải trạng thái listener và gửi lựa chọn bật/tắt qua đúng route Owner. */
export function RemoteAccess({ client, onClose, projectPath, onWorkspaceRefresh, approvals, onApprovalsChanged }: {
  client: HarnessClient; onClose: () => void; projectPath: string | null; onWorkspaceRefresh: () => Promise<unknown>;
  approvals?: PendingApproval[]; onApprovalsChanged: () => Promise<void>;
}) {
  const [status, setStatus] = useState<Record<string, unknown> | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [bridge, setBridge] = useState<string | null>(null);
  const [keepAwake, setKeepAwake] = useState('');
  const [controlBusy, setControlBusy] = useState(false);
  const instanceNameInput = useRef<HTMLInputElement | null>(null);
  const preferredUrlInput = useRef<HTMLInputElement | null>(null);
  const referenceAttribute = 'ref';
  useEffect(() => {
    const lifetime = new AbortController();
    void client.request('/api/remote/web-access', { signal: lifetime.signal }).then((result) => {
      if (!lifetime.signal.aborted && isRecord(result) && typeof result.enabled === 'boolean') setStatus(result);
    }).catch((error: unknown) => { if (!lifetime.signal.aborted) setErrorMessage(describeRequestError(error)); });
    void client.request('/api/remote/status', { signal: lifetime.signal }).then((result) => {
      if (!lifetime.signal.aborted) setBridge(bridgeLabel(result));
    }).catch((error: unknown) => { if (!lifetime.signal.aborted) setBridge(describeRequestError(error)); });
    return () => lifetime.abort();
  }, [client]);
  const preferredUrl = status?.enabled === true && isWebAddress(status.preferredUrl) ? status.preferredUrl : null;
  const tailscale = isList(status?.tailscaleUrls, isWebAddress) ? status.tailscaleUrls : [];
  const localNetwork = isList(status?.lanUrls, isWebAddress) ? status.lanUrls : [];

  /** Dùng trạng thái đã xác minh của CLI, giữ thông báo thiếu số liệu khi adapter không sẵn sàng. */
  function bridgeLabel(value: unknown) {
    if (!isRecord(value) || value.cliVerified !== true) return 'Chưa xác minh được trạng thái bridge.';
    return [value.daemonStatus, value.instanceName].filter(isNonemptyText).join(' · ');
  }

  /** Chuyển yêu cầu bật/tắt tới adapter và ghi phản hồi gửi về. */
  async function changeControl(control: 'keep-awake' | 'control', action: 'start' | 'stop') {
    const instanceName = instanceNameInput.current?.value.trim();
    setControlBusy(true); setErrorMessage('');
    try {
      const result = await client.request('/api/remote/' + control, { body: {
        action, ...(control === 'control' && action === 'start' && instanceName ? { instanceName } : {}),
      } });
      if (control === 'control' && isRecord(result)) setBridge(bridgeLabel(result.status));
      else if (control === 'keep-awake') setKeepAwake(action === 'start' ? 'Đã yêu cầu bật.' : 'Đã yêu cầu tắt.');
    } catch (error) { setErrorMessage(describeRequestError(error)); }
    finally { setControlBusy(false); }
  }

  /** Thử Clipboard API, rồi sao chép bằng textarea tạm nếu trình duyệt chặn quyền clipboard. */
  async function copyUrl(address: string) {
    const copiedNotice = 'Đã sao chép URL.';
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(address);
        setNotice(copiedNotice);
        return;
      }
    } catch { /* HTTP LAN và quyền trình duyệt đều có thể từ chối Clipboard API. */ }
    const temporaryField = document.createElement('textarea');
    temporaryField.value = address;
    temporaryField.readOnly = true;
    temporaryField.tabIndex = -1;
    temporaryField.className = 'remote-copy-selection';
    const previousFocus = document.activeElement;
    let copied = false;
    try {
      document.body.append(temporaryField);
      temporaryField.focus({ preventScroll: true });
      temporaryField.select();
      copied = document.execCommand('copy');
    } catch { /* Khi lệnh copy bị chặn, giữ địa chỉ hiển thị để Owner sao chép tay. */ }
    finally { temporaryField.remove(); }
    if (copied) {
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
      setNotice(copiedNotice);
    } else {
      preferredUrlInput.current?.focus({ preventScroll: true });
      preferredUrlInput.current?.select();
      setNotice('Đã chọn địa chỉ. Hãy sao chép văn bản đang được chọn.');
    }
  }

  return <section className="management-view page-body" aria-label="Automation & Remote">
    <header className="panel-heading"><h2>Truy cập từ xa</h2><button type="button" onClick={onClose}>Đóng</button></header>
    <section className="card stack">
      <label><input type="checkbox" role="switch" data-testid="remote-web-access" disabled={saving || !status}
        checked={status?.enabled === true} onChange={(event) => {
          const enabled = event.currentTarget.checked;
          setSaving(true); setErrorMessage(''); setNotice('');
          void client.request('/api/remote/web-access', { body: { enabled } }).then((result) => {
            if (!isRecord(result) || typeof result.enabled !== 'boolean') throw new Error('Trạng thái Remote không hợp lệ.');
            setStatus(result);
            if (!enabled) setNotice('Đã tắt truy cập từ xa và thu hồi phiên Remote.');
          }).catch((error: unknown) => setErrorMessage(describeRequestError(error))).finally(() => setSaving(false));
        }} /> Bật truy cập từ xa</label>
      {preferredUrl && <section data-testid="remote-web-info">
        {status?.tlsEnabled !== true && <p className="notice warning" data-testid="remote-unencrypted-warning">
          Truy cập từ xa đang dùng HTTP. Thông tin đăng nhập và thao tác qua LAN không được mã hóa. Chỉ dùng trên mạng tin cậy.
        </p>}
        <div className="action-row"><label>URL truy cập <input readOnly value={preferredUrl}
          data-testid="remote-preferred-url" {...{ [referenceAttribute]: preferredUrlInput }} /></label>
          <button type="button" onClick={() => { void copyUrl(preferredUrl); }}>Copy URL</button>
        </div>
        {notice && <p role="status">{notice}</p>}
        <p>Tắt truy cập từ xa để thu hồi các phiên Remote hiện có.</p>
        <RemoteQrCode value={status?.qrSvg} />
        <dl>
          <dt>Tailscale</dt><dd>{tailscale.map((address) => <div key={address}><a href={address}>{address}</a></div>)}</dd>
          <dt>LAN</dt><dd>{localNetwork.map((address) => <div key={address}><a href={address}>{address}</a></div>)}</dd>
        </dl>
        <h3>Thêm vào màn hình chính</h3>
        <ol>
          <li>Kết nối điện thoại với Tailscale hoặc mạng LAN tin cậy.</li>
          <li>Mở URL hoặc quét mã QR, rồi đăng nhập bằng khóa Owner trong tệp <code>owner_local_secret.key</code>.</li>
          <li>Mở menu trình duyệt và chọn “Thêm vào màn hình chính”.</li>
        </ol>
      </section>}
    </section>
    <section className="desktop-card card stack">
      <h3>SmartKeepAwake</h3><p role="status">{keepAwake}</p>
      <div className="action-row">
        <button type="button" disabled={controlBusy} data-testid="keep-awake-start"
          onClick={() => { void changeControl('keep-awake', 'start'); }}>Bật SmartKeepAwake</button>
        <button type="button" disabled={controlBusy} data-testid="keep-awake-stop"
          onClick={() => { void changeControl('keep-awake', 'stop'); }}>Tắt SmartKeepAwake</button>
      </div>
    </section>
    <section className="desktop-card card stack">
      <h3>Remote Bridge</h3><p role="status">{bridge ?? 'Đang đọc trạng thái bridge…'}</p>
      {bridge?.includes('NOT_REGISTERED') && <p className="muted small">Chưa đăng ký Antigravity Remote Bridge trên máy này. Bạn vẫn có thể bật mục Truy cập từ xa (Tailscale/LAN) ở trên để mở trên điện thoại.</p>}
      <label>Tên phiên <input placeholder="AgentHarness" maxLength={64} data-testid="remote-instance-name"
        {...{ [referenceAttribute]: instanceNameInput }} /></label>
      <div className="action-row">
        <button type="button" disabled={controlBusy || bridge === null} data-testid="remote-bridge-start"
          onClick={() => { void changeControl('control', 'start'); }}>Bật Remote Bridge</button>
        <button type="button" disabled={controlBusy || bridge === null} data-testid="remote-bridge-stop"
          onClick={() => { void changeControl('control', 'stop'); }}>Tắt Remote Bridge</button>
      </div>
    </section>
    <section className="desktop-card card stack">
      <h3>Bản nháp từ giọng nói</h3>
      <VoiceDraftForm client={client} projectPath={projectPath} onSaved={() => {
        void onWorkspaceRefresh().catch((error: unknown) => setErrorMessage(describeRequestError(error)));
      }} />
      {approvals && <ApprovalsPanel client={client} approvals={approvals} onChanged={onApprovalsChanged} />}
    </section>
    {!preferredUrl && notice && <p role="status">{notice}</p>}
    {errorMessage && <p role="alert">{errorMessage}</p>}
  </section>;
}
