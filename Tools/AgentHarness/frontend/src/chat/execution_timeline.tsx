/** Hiển thị các lượt đang chạy và đã kết thúc theo sự kiện nhận từ máy chủ. */
import type { ChatRunEvent, ChatRunStatus } from '../contracts/chat_events.ts';

const statusLabels: Record<ChatRunStatus, string> = {
  PENDING: 'Đang chờ', WAITING_USAGE: 'Đang chờ hạn mức', RUNNING: 'Đang chạy',
  STOPPING: 'Đang dừng', STOP_UNVERIFIED: 'Chưa xác nhận đã dừng', COMPLETED: 'Đã hoàn tất',
  FAILED: 'Thất bại', STOPPED: 'Đã dừng', PAUSED_QUOTA: 'Tạm dừng do hạn mức', INTERRUPTED: 'Bị gián đoạn',
};

/** Mỗi details có lựa chọn đóng hoặc mở riêng, với khóa React giữ nguyên qua lần cập nhật trạng thái. */
export function ExecutionTimeline({ runs }: { runs: ReadonlyMap<string, ChatRunEvent> }) {
  if (!runs.size) return null;
  return <section className="execution-timeline timeline" aria-label="Tiến trình thực thi" data-testid="execution-timeline">
    {[...runs.values()].map((run) => <details key={run.runId} data-testid={`timeline-step-${run.runId}`}>
      <summary><strong>{statusLabels[run.status]}</strong></summary>
      <div className="timeline-step-body small muted">
        <div>Lượt {run.runId}</div>
        {run.error && <div role="alert">{run.error}</div>}
        {run.nextCheckAtUtc && <time dateTime={run.nextCheckAtUtc}>{new Date(run.nextCheckAtUtc).toLocaleString('vi-VN')}</time>}
      </div>
    </details>)}
  </section>;
}
