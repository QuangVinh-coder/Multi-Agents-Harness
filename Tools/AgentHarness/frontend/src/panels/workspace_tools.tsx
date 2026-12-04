/** Đọc luật, skill, nhật ký và Startup Doctor từ chính dự án đang xem. */
import { useEffect, useState } from 'react';
import { isList, isNonemptyText, isRecord } from '../contracts/workspace_state.ts';
import { describeRequestError, endpoint, type HarnessClient } from '../services/harness_client.ts';

type ToolView = 'rules' | 'audit' | 'doctor' | 'steering';

/** Trích mục rules/skills từ một nguồn, bỏ mục sai cấu trúc trước khi hiện đường dẫn. */
function readRuleEntries(value: unknown, category: 'rules' | 'skills') {
  if (!isRecord(value) || !isList(value[category], isRecord)) return [];
  return value[category].flatMap((entry) =>
    isNonemptyText(entry.key) && isNonemptyText(entry.name) ?
      [{ key: entry.key, name: entry.name, overlap: entry.overlap === true, local: entry.source === 'PROJECT_LOCAL' }] : []);
}

/** Hiển thị danh sách từ API, không diễn giải nội dung tệp thành HTML hoặc thành chỉ dẫn. */
function RulesGroup({ title, value, showProjectPaths = false }: { title: string; value: unknown; showProjectPaths?: boolean }) {
  return <section className="desktop-card card stack">
    <h3>{title}</h3>
    {(['rules', 'skills'] as const).map((category) => {
      const entries = readRuleEntries(value, category);
      return <div key={category}>
        <strong>{category === 'rules' ? 'Luật' : 'Skill'} · {entries.length}</strong>
        {entries.length ? <ul>{entries.map((entry) => <li key={entry.key}>
          <code>{entry.local && showProjectPaths
            ? category === 'rules' ? `.agents/rules/${entry.name}` : `.agents/skills/${entry.name}/SKILL.md`
            : entry.key}</code> {entry.overlap && <span className="merge-overlap">Trùng tên · Đã gộp cả 2</span>}
        </li>)}</ul> : <p>Chưa có tệp.</p>}
      </div>;
    })}
  </section>;
}

/** Hiển thị chẩn đoán của máy chủ theo từng công cụ và giữ hướng dẫn đi kèm. */
function StartupDoctor({ data }: { data: Record<string, unknown> }) {
  const tools = isList(data.tools, isRecord) ? data.tools : [];
  const guidance = isList(data.guidance, isRecord) ? data.guidance : [];
  return <section className="desktop-card card stack" data-testid="startup-doctor">
    <h3>Startup Doctor</h3>
    {isNonemptyText(data.stack) && <p>Stack · {data.stack}</p>}
    <div className="table-scroll"><table>
      <thead><tr><th scope="col">Công cụ</th><th scope="col">Trạng thái</th><th scope="col">Phiên bản</th></tr></thead>
      <tbody>{tools.map(({ name, status, version }) => isNonemptyText(name) && isNonemptyText(status) &&
        <tr key={name}><th scope="row">{name}</th><td>{status}</td><td>{isNonemptyText(version) ? version : '—'}</td></tr>)}</tbody>
    </table></div>
    {guidance.map(({ message }) => isNonemptyText(message) && <p key={message}>{message}</p>)}
  </section>;
}

/** Chỉ chuyển cấu trúc JSON đã xác thực thành văn bản React để không chạy markup trong rules. */
export function WorkspaceTools({ client, projectId, projectPath, onClose, initialView = 'rules' }: {
  client: HarnessClient; projectId: string | null; projectPath: string | null; onClose: () => void; initialView?: ToolView;
}) {
  const [view, setView] = useState<ToolView>(initialView);
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [comparison, setComparison] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copyNotice, setCopyNotice] = useState('');
  const pathname = {
    rules: endpoint('/api/project/rules-and-skills/merged', { projectPath }),
    audit: '/api/audit', doctor: '/api/startup/doctor',
    steering: endpoint('/api/orchestration/status', { projectId }),
  }[view];
  useEffect(() => {
    const lifetime = new AbortController();
    setData(null); setErrorMessage('');
    if ((view === 'rules' && !projectPath) || (view === 'steering' && !projectId)) return;
    void client.request(pathname, { signal: lifetime.signal }).then((result) => {
      if (!lifetime.signal.aborted && isRecord(result)) setData(result);
    }).catch((error: unknown) => { if (!lifetime.signal.aborted) setErrorMessage(describeRequestError(error)); });
    return () => lifetime.abort();
  }, [client, pathname, projectId, projectPath, view]);

  const comparisonPaths = (['rules', 'skills'] as const).flatMap((category) =>
    readRuleEntries(data?.merged, category).filter((entry) => entry.overlap).map((entry) =>
      entry.local ? (category === 'rules' ? `.agents/rules/${entry.name}` : `.agents/skills/${entry.name}/SKILL.md`) : entry.key));
  const comparisonText = [
    'Đối chiếu các luật và skill trùng tên trong dự án hiện tại.',
    'Tóm tắt phần trùng ý, nội dung xung đột, nguồn áp dụng và tác động. Chỉ đọc và báo cáo.',
    ...comparisonPaths.map((path) => '- ' + JSON.stringify(path)),
  ].join('\n');

  /** Lưu lựa chọn kế thừa riêng của dự án. Danh sách nguồn vẫn chỉ đọc. */
  async function changeInheritance(inheritGlobalCore: boolean) {
    if (!projectPath || saving) return;
    setSaving(true); setErrorMessage('');
    try {
      const result = await client.request('/api/project/rules-and-skills/inheritance', { body: { projectPath, inheritGlobalCore } });
      if (!isRecord(result) || typeof result.inheritGlobalCore !== 'boolean') throw new Error('Không đọc được lựa chọn kế thừa đã lưu.');
      setData(result);
    } catch (error) { setErrorMessage(describeRequestError(error)); }
    finally { setSaving(false); }
  }

  return <section className="management-view page-body">
    <header className="panel-heading"><h2>Luật, skill và nhật ký</h2><button type="button" onClick={onClose}>Đóng</button></header>
    <nav className="action-row card" aria-label="Công cụ dự án">
      <button type="button" aria-pressed={view === 'rules'} onClick={() => setView('rules')}>Luật và skill</button>
      <button type="button" aria-pressed={view === 'audit'} onClick={() => setView('audit')}>Nhật ký kiểm tra</button>
      <button type="button" aria-pressed={view === 'doctor'} onClick={() => setView('doctor')}>Startup Doctor</button>
      <button type="button" aria-pressed={view === 'steering'} onClick={() => setView('steering')}>Steering</button>
    </nav>
    {!data && !errorMessage && <p>{view === 'rules' && !projectPath ? 'Mở dự án để xem luật và skill.' : 'Chưa có dữ liệu.'}</p>}
    {data && view === 'rules' && <section className="stack" aria-label="Rules & Skills">
      <p>{data.hasAgentsMd === true ? 'AGENTS.md · Đã phát hiện' : 'AGENTS.md · Chưa tìm thấy'}</p>
      <label><input type="checkbox" role="switch" data-testid="rules-inheritance" checked={data.inheritGlobalCore === true}
        disabled={saving} onChange={(event) => { void changeInheritance(event.currentTarget.checked); }} /> Kế thừa Harness Global Core</label>
      <div className="stack" data-testid="rules-merge">
        {comparisonPaths.length > 0 && <button type="button" data-testid="rules-open-comparison" onClick={() => {
          setComparison(true); setCopyNotice('');
        }}>Xem mục trùng tên và sao chép câu lệnh</button>}
        <RulesGroup title="Harness Global Core" value={data.globalCore} />
        <RulesGroup title="Project-Local" value={data.projectLocal} showProjectPaths />
        <RulesGroup title="Danh sách đã gộp" value={data.merged} />
      </div>
      {comparison && <dialog open className="desktop-dialog rules-comparison" aria-label="Luật và skill trùng tên">
        <h3>Luật và skill trùng tên</h3>
        <textarea readOnly value={comparisonText} aria-label="Câu lệnh đối chiếu" />
        <div className="action-row">
          <button type="button" data-testid="rules-copy-comparison" onClick={() => {
            if (!navigator.clipboard) {
              setCopyNotice('Hãy chọn và sao chép văn bản trong ô câu lệnh.');
              return;
            }
            void navigator.clipboard.writeText(comparisonText).then(() => setCopyNotice('Đã sao chép câu lệnh.'),
              () => setCopyNotice('Hãy chọn và sao chép văn bản trong ô câu lệnh.'));
          }}>Sao chép câu lệnh</button>
          <button type="button" onClick={() => setComparison(false)}>Đóng</button>
          <button type="button" data-testid="rules-go-to-chat" onClick={() => {
            onClose(); requestAnimationFrame(() => document.getElementById('composer-prompt')?.focus());
          }}>Về Chat</button>
        </div>
        {copyNotice && <p role="status">{copyNotice}</p>}
      </dialog>}
    </section>}
    {data && view === 'doctor' && <StartupDoctor data={data} />}
    {data && (view === 'audit' || view === 'steering') && <pre className="card" data-testid={`workspace-${view}`}>
      {JSON.stringify(view === 'audit' ? data.auditEvents : view === 'steering' ? data.steering ?? data : data, null, 2)}
    </pre>}
    {errorMessage && <p role="alert">{errorMessage}</p>}
  </section>;
}
