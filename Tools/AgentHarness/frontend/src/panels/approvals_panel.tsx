/** Hiển thị yêu cầu phê duyệt do server trả và cập nhật chúng sau quyết định của Owner. */
import { useEffect, useRef, useState } from 'react';
import { isList, isNonemptyText, isRecord } from '../contracts/workspace_state.ts';
import { createRequestIdentifier, describeRequestError, type HarnessClient } from '../services/harness_client.ts';

interface VoiceRecognitionResult {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
  resultIndex?: number;
}

interface VoiceRecognizer {
  start: () => void;
  abort?: () => void;
  lang: string;
  onresult: ((event: VoiceRecognitionResult) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

/** Nhận giọng qua Web Speech nếu browser cung cấp và luôn giữ đường nhập bản chép lời. */
export function VoiceDraftForm({ client, projectPath, onSaved, microphoneTestIdentifier = 'voice-recognition' }: {
  client: HarnessClient; projectPath: string | null; onSaved: () => void; microphoneTestIdentifier?: string;
}) {
  const [transcript, setTranscript] = useState('');
  const [feedback, setFeedback] = useState('');
  const [listening, setListening] = useState(false);
  const [saving, setSaving] = useState(false);
  const recognition = useRef<VoiceRecognizer | null>(null);
  const lifecycle = useRef<AbortController | null>(null);
  useEffect(() => {
    const lifetime = new AbortController();
    lifecycle.current = lifetime;
    return () => {
      lifetime.abort();
      const current = recognition.current;
      if (!current) return;
      current.onresult = null;
      current.onend = null;
      current.onerror = null;
      current.abort?.();
      recognition.current = null;
    };
  }, []);

  /** Bắt đầu từ thao tác bấm của Owner. Chọn tiếng Việt cho bộ nhận dạng. */
  function startMicrophone() {
    const browser: unknown = window;
    const constructor = isRecord(browser) ? browser.SpeechRecognition ?? browser.webkitSpeechRecognition : undefined;
    if (typeof constructor !== 'function') {
      setFeedback('Trình duyệt chưa hỗ trợ nhận giọng nói. Bạn vẫn có thể nhập hoặc dán bản chép lời.');
      return;
    }
    try {
      const recorder = new (constructor as new () => VoiceRecognizer)();
      recognition.current = recorder;
      recorder.lang = 'vi-VN';
      recorder.onresult = ({ results, resultIndex }) => {
        const text = results[resultIndex ?? 0]?.[0]?.transcript;
        if (typeof text === 'string') setTranscript((previousValue) => [previousValue.trim(), text.trim()].filter(Boolean).join(' '));
      };
      recorder.onend = () => { setListening(false); setFeedback(''); };
      recorder.onerror = () => { setListening(false); setFeedback('Không nhận được giọng nói. Bạn có thể nhập bản chép lời.'); };
      setListening(true);
      setFeedback('Đang nghe…');
      recorder.start();
    } catch { setListening(false); setFeedback('Không mở được mic. Bạn có thể nhập bản chép lời.'); }
  }

  return <form onSubmit={(event) => {
    event.preventDefault();
    const text = new FormData(event.currentTarget).get('transcriptText');
    if (saving || typeof text !== 'string' || text.trim().length < 3) return;
    const signal = lifecycle.current?.signal;
    setSaving(true);
    setFeedback('');
    void client.request('/api/tickets/voice-draft', { body: {
      clientRequestId: createRequestIdentifier(), transcriptText: text, projectPath, locale: 'vi-VN',
    }, signal }).then(() => {
      if (signal?.aborted) return;
      setTranscript(''); setFeedback('Đã lưu bản nháp.'); onSaved();
    }).catch((error: unknown) => {
      if (!signal?.aborted) setFeedback(describeRequestError(error));
    }).finally(() => { if (!signal?.aborted) setSaving(false); });
  }}>
    <label>Bản chép lời <textarea name="transcriptText" data-testid="voice-transcript" value={transcript}
      required minLength={3} onChange={(event) => setTranscript(event.currentTarget.value)} /></label>
    <div className="action-row">
      <button type="button" disabled={listening} data-testid={microphoneTestIdentifier} onClick={startMicrophone}>🎙 Nói tiếng Việt</button>
      <button type="submit" disabled={saving}>Lưu bản nháp</button>
    </div>
    <p role="status">{feedback}</p>
  </form>;
}

export interface PendingApproval {
  identifier: string;
  kind: 'VOICE_DRAFT' | 'GRANT' | 'SHADOW_DIFF';
  title: string;
  description: string;
}

/** Chuẩn hóa các mục Owner có thể quyết định, từ danh sách pending thật của máy chủ. */
export function readPendingApprovals(value: unknown): PendingApproval[] {
  if (!isRecord(value)) throw new Error('Danh sách phê duyệt không hợp lệ.');
  const drafts = value.draftVoiceTickets;
  const grants = value.ungrantedTasks;
  const shadowDifferences = value.pendingShadowDiffs;
  if (!isList(drafts, isRecord) || !isList(grants, isRecord) || !isList(shadowDifferences, isRecord)) {
    throw new Error('Danh sách phê duyệt không hợp lệ.');
  }
  return [
    ...drafts.flatMap((draft): PendingApproval[] => isNonemptyText(draft.taskId) ? [{
      identifier: draft.taskId, kind: 'VOICE_DRAFT',
      title: typeof draft.title === 'string' ? draft.title : 'Bản nháp giọng nói',
      description: typeof draft.prompt === 'string' ? draft.prompt : '',
    }] : []),
    // Phiên Chat tự sinh và bản nháp đã xác nhận vẫn là task CREATED, nhưng không có yêu cầu cấp quyền mới.
    ...grants.flatMap((grant): PendingApproval[] => isNonemptyText(grant.taskId) && !grant.draftMetadata &&
      !(typeof grant.clientRequestId === 'string' && /^chat-[a-f0-9]{64}$/u.test(grant.clientRequestId)) ? [{
        identifier: grant.taskId, kind: 'GRANT',
        title: typeof grant.title === 'string' ? grant.title : 'Yêu cầu cấp quyền thực thi',
        description: 'Xác nhận cấp quyền thực thi cho tác vụ.',
      }] : []),
    ...shadowDifferences.flatMap((difference): PendingApproval[] => isNonemptyText(difference.shadowId) ? [{
      identifier: difference.shadowId, kind: 'SHADOW_DIFF', title: 'Yêu cầu phân xử thay đổi',
      description: typeof difference.stage === 'string' ? difference.stage : '',
    }] : []),
  ];
}

/** Gửi quyết định cho danh sách dùng chung với banner. */
export function ApprovalsPanel({ client, approvals, onChanged }: {
  client: HarnessClient; approvals: PendingApproval[]; onChanged: () => Promise<void>;
}) {
  const [errorMessage, setErrorMessage] = useState('');
  const [saving, setSaving] = useState(false);

  /** Gửi quyết định và tải lại danh sách đã lưu trước khi cập nhật bảng. */
  async function decide(pathname: string, body: object) {
    setSaving(true);
    setErrorMessage('');
    try { await client.request(pathname, { body }); await onChanged(); }
    catch (error) { setErrorMessage(describeRequestError(error)); }
    finally { setSaving(false); }
  }

  return <section aria-label="Phê duyệt đang chờ">
    <h3>Phê duyệt đang chờ</h3>
    {!approvals.length && <p>Chưa có yêu cầu chờ phê duyệt.</p>}
    {approvals.map(({ identifier, title, description, kind }) => <article className="desktop-card" key={kind + identifier}>
      <strong>{title}</strong><p>{description}</p>
      {kind === 'VOICE_DRAFT' ? <div className="action-row">
        <button type="button" disabled={saving}
          onClick={() => { void decide('/api/tickets/confirm-draft', { taskId: identifier }); }}>Xác nhận bản nháp</button>
        <button type="button" disabled={saving}
          onClick={() => { void decide('/api/tickets/discard-draft', { taskId: identifier }); }}>Bỏ bản nháp</button>
      </div> : <form onSubmit={(event) => {
        event.preventDefault();
        const decisionButton = (event.nativeEvent as SubmitEvent).submitter;
        if (saving || !(decisionButton instanceof HTMLButtonElement)) return;
        void decide('/api/remote/approve', {
          idempotencyKey: createRequestIdentifier(), targetType: kind, targetId: identifier,
          ownerApprovalOlId: new FormData(event.currentTarget).get('ownerApprovalIdentifier'),
          decision: decisionButton.value,
        });
      }}>
        <label className="form-label">Mã phê duyệt Owner
          <input name="ownerApprovalIdentifier" placeholder="OL-…" pattern="OL-\S+" required />
        </label>
        <div className="action-row">
          <button type="submit" value="APPROVE" disabled={saving}>Duyệt</button>
          <button type="submit" value="REJECT" disabled={saving}>Từ chối</button>
        </div>
      </form>}
    </article>)}
    {errorMessage && <p role="alert">{errorMessage}</p>}
  </section>;
}
