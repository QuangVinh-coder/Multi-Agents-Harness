/**
 * Chuyển dữ liệu máy chủ thành nhãn, thời điểm và nội dung chat để view sử dụng khi dựng giao diện.
 */

export function vcsLabel(project) {
  return { plastic: 'Plastic', git: 'Git', none: 'Plain', plain: 'Plain' }[project?.vcsType] ?? 'Chưa xác định VCS';
}

/** Trả tên stack đã nhận diện hoặc nhãn chưa xác định. */
export function stackLabel(project) {
  return project?.stack && project.stack !== 'UNKNOWN' ? project.stack : 'Chưa xác định stack';
}

/** Trả null nếu chưa có số liệu. API cũ có thể cung cấp phần trăm còn lại thay cho phần đã dùng. */
export function usedPercent(quota) {
  if (quota?.usedPct === null) return null;
  if (Number.isFinite(quota?.usedPct)) return quota.usedPct;
  if (Number.isFinite(quota?.remainingPct)) return 100 - quota.remainingPct;
  return null;
}

/** Định dạng thời điểm theo tiếng Việt và múi giờ trên máy người xem. */
export function formatDisplayTime(value) {
  return new Date(value).toLocaleString('vi-VN');
}

/**
 * Tách dòng cấu hình do ô soạn tin thêm trước lời nhắn để view hiển thị ở một dòng riêng.
 * @param prompt Nội dung lưu trong ticket hoặc hộp thư, có thể mở đầu bằng dòng [orchestrator ...].
 * @returns Người gửi và nội dung chat. Có thêm configuration khi nhận ra dòng cấu hình.
 */
export function outgoingChatMessage(prompt) {
  const speaker = 'Bạn';
  const directive = /^\[orchestrator mode=([^\s]+) model=([^\s]*) effort=([^\s]+) fast=(on|off)\]\n/.exec(prompt);
  if (!directive) return { speaker, text: prompt };
  const [, mode, model, effort, fast] = directive;
  const text = prompt.slice(directive[0].length);
  const configuration = [mode, model, effort, 'fast=' + fast].join(' · ');
  return { speaker, text, configuration };
}
