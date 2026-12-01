/**
 * Tạo các hunks Diff có giới hạn từ manifest ứng viên đã niêm phong và baseline của lane.
 * Mô-đun chỉ nhận byte qua hàm đọc do runtime tin cậy cung cấp; nó không nhận đường dẫn đĩa.
 */
import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { computeMerkleRevision } from '../../core/integration_receipt_bridge.mjs';
import { createFileSystemError, isSafeId, isSafeRelativePath, isSha256, pathKey } from '../../core/safe_file_system_operation.mjs';

// Mỗi phía của một tệp được giới hạn riêng để việc giải mã và căn dòng không giữ dữ liệu lớn trong bộ nhớ.
export const DIFF_SOURCE_MAX_BYTES = 256 * 1024;
// Mỗi phản hồi giữ khoảng trống cho khung JSON và cursor trước khi chạm ngưỡng 1 MiB.
const RESPONSE_MAX_BYTES = 1024 * 1024;
const HUNK_PAGE_MAX_BYTES = 768 * 1024;
// Giới hạn kích thước hunk JSON; một dòng đơn dài được giữ nguyên nhưng luôn nằm trong giới hạn nguồn.
const HUNK_CHUNK_MAX_BYTES = 48 * 1024;
// Giới hạn số bước Myers để đầu vào đối nghịch chuyển sang hunk thay thế thô có giới hạn.
const DIFF_WORK_BUDGET = 180_000;
const MAX_DIFF_PATHS = 5_000;
const UNIFIED_CONTEXT_LINES = 3;

/** Băm byte để xác nhận nội dung đọc được còn khớp manifest đã niêm phong. */
function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Ném lỗi xung đột khi byte hiện tại không còn khớp với bằng chứng của lane. */
function staleError(side) {
  const code = side === 'baseline' ? 'ERR_STALE_DIFF_BASELINE'
    : side === 'applied' ? 'ERR_STALE_DIFF_APPLIED' : 'ERR_STALE_DIFF_CANDIDATE';
  return createFileSystemError(code);
}

/** Trả byte đã đọc hoặc trạng thái quá cỡ mà runtime phát hiện trước khi mở tệp. */
function normalizeSource(source, expectedHash, side) {
  if (source === null) return null;
  if (Buffer.isBuffer(source)) {
    if (source.length > DIFF_SOURCE_MAX_BYTES) return { oversize: true, size: source.length };
    if (sha256Bytes(source) !== expectedHash) throw staleError(side);
    return { bytes: source, size: source.length, oversize: false };
  }
  if (!source || source.oversize !== true || !Number.isSafeInteger(source.size) || source.size <= DIFF_SOURCE_MAX_BYTES) {
    throw staleError(side);
  }
  if (source.sha256 !== undefined && source.sha256 !== expectedHash) throw staleError(side);
  return { bytes: null, size: source.size, oversize: true };
}

/** Chuyển text UTF-8 thành các dòng LF và giữ riêng trạng thái newline cuối tệp. */
function splitTextLines(bytes) {
  const text = bytes.toString('utf8').replace(/\r\n?/g, '\n');
  const hasFinalNewline = text.endsWith('\n');
  if (text.length === 0) return { lines: [], hasFinalNewline: false };
  const lines = text.split('\n');
  if (hasFinalNewline) lines.pop();
  return { lines, hasFinalNewline };
}

/** Trả true khi byte không chứa NUL và là UTF-8 hợp lệ để có thể tạo unified hunk. */
function isTextBuffer(bytes) {
  return !bytes.includes(0) && isUtf8(bytes);
}

/** Tìm đường đi Myers tối thiểu; dừng sớm khi số phép so sánh vượt ngân sách. */
function myersOperations(oldLines, newLines) {
  if (oldLines.length + newLines.length > DIFF_WORK_BUDGET) return null;
  const frontier = new Map([[1, 0]]);
  const trace = [];
  let work = 0;

  // Mỗi vòng mở rộng thêm một đường edit; frontier chỉ giữ các đường trong ngân sách.
  for (let distance = 0; distance <= oldLines.length + newLines.length; distance++) {
    trace.push(new Map(frontier));
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      work += 1;
      if (work > DIFF_WORK_BUDGET) return null;
      const fromDelete = frontier.get(diagonal - 1) ?? Number.NEGATIVE_INFINITY;
      const fromInsert = frontier.get(diagonal + 1) ?? Number.NEGATIVE_INFINITY;
      let oldIndex = diagonal === -distance ||
        (diagonal !== distance && fromDelete < fromInsert) ? fromInsert : fromDelete + 1;
      if (!Number.isFinite(oldIndex)) oldIndex = 0;
      let newIndex = oldIndex - diagonal;

      // Tiến dọc đường chéo trong khi hai dòng còn giống nhau; mỗi so sánh đều tính vào ngân sách.
      while (oldIndex < oldLines.length && newIndex < newLines.length) {
        work += 1;
        if (work > DIFF_WORK_BUDGET) return null;
        if (oldLines[oldIndex] !== newLines[newIndex]) break;
        oldIndex += 1;
        newIndex += 1;
      }
      frontier.set(diagonal, oldIndex);
      if (oldIndex >= oldLines.length && newIndex >= newLines.length) {
        return backtrackMyers(trace, distance, oldIndex, newIndex, oldLines, newLines);
      }
    }
  }
  return null;
}

/** Lần ngược frontier Myers thành chuỗi thao tác thêm, xóa và giữ nguyên dòng. */
function backtrackMyers(trace, distance, oldIndex, newIndex, oldLines, newLines) {
  const reversed = [];
  let currentOldIndex = oldIndex;
  let currentNewIndex = newIndex;

  // Lùi từng lớp đường đi để khôi phục đúng các dòng đã giữ, thêm hoặc xóa.
  for (let layer = distance; layer > 0; layer -= 1) {
    const priorFrontier = trace[layer];
    const diagonal = currentOldIndex - currentNewIndex;
    const deleteFrontier = priorFrontier.get(diagonal - 1) ?? Number.NEGATIVE_INFINITY;
    const insertFrontier = priorFrontier.get(diagonal + 1) ?? Number.NEGATIVE_INFINITY;
    const priorDiagonal = diagonal === -layer ||
      (diagonal !== layer && deleteFrontier < insertFrontier) ? diagonal + 1 : diagonal - 1;
    const priorOldIndex = priorFrontier.get(priorDiagonal) ?? 0;
    const priorNewIndex = priorOldIndex - priorDiagonal;

    while (currentOldIndex > priorOldIndex && currentNewIndex > priorNewIndex) {
      reversed.push({ type: 'equal', line: oldLines[currentOldIndex - 1] });
      currentOldIndex -= 1;
      currentNewIndex -= 1;
    }
    if (currentOldIndex === priorOldIndex) {
      reversed.push({ type: 'insert', line: newLines[currentNewIndex - 1] });
      currentNewIndex -= 1;
    } else {
      reversed.push({ type: 'delete', line: oldLines[currentOldIndex - 1] });
      currentOldIndex -= 1;
    }
  }

  while (currentOldIndex > 0 && currentNewIndex > 0) {
    reversed.push({ type: 'equal', line: oldLines[currentOldIndex - 1] });
    currentOldIndex -= 1;
    currentNewIndex -= 1;
  }
  while (currentOldIndex > 0) {
    reversed.push({ type: 'delete', line: oldLines[currentOldIndex - 1] });
    currentOldIndex -= 1;
  }
  while (currentNewIndex > 0) {
    reversed.push({ type: 'insert', line: newLines[currentNewIndex - 1] });
    currentNewIndex -= 1;
  }
  return reversed.reverse();
}

/** Gán vị trí dòng trước mỗi thao tác để tiêu đề hunk luôn có số dòng thống nhất. */
function addLinePositions(operations) {
  let oldBefore = 0;
  let newBefore = 0;
  return operations.map((operation) => {
    const positioned = { ...operation, oldBefore, newBefore };
    if (operation.type !== 'insert') oldBefore += 1;
    if (operation.type !== 'delete') newBefore += 1;
    return positioned;
  });
}

/** Tạo thao tác thay thế toàn bộ hai phía khi Myers chạm ngân sách tính toán. */
function coarseReplaceOperations(oldLines, newLines) {
  return addLinePositions([
    ...oldLines.map((line) => ({ type: 'delete', line })),
    ...newLines.map((line) => ({ type: 'insert', line })),
  ]);
}

/** Thêm dấu unified diff cho dòng cuối nếu một phía không có newline kết thúc. */
function formatOperation(operation, oldLines, newLines, oldFinalNewline, newFinalNewline) {
  const prefix = operation.type === 'equal' ? ' ' : operation.type === 'delete' ? '-' : '+';
  let formatted = prefix + operation.line;
  const oldIsFinalWithoutNewline = operation.type !== 'insert' &&
    operation.oldBefore === oldLines.length - 1 && !oldFinalNewline;
  const newIsFinalWithoutNewline = operation.type !== 'delete' &&
    operation.newBefore === newLines.length - 1 && !newFinalNewline;
  if (oldIsFinalWithoutNewline || newIsFinalWithoutNewline) formatted += '\n\\ No newline at end of file';
  return formatted;
}

/** Định dạng một đoạn thao tác thành hunk unified với vị trí và số dòng thật. */
function formatUnifiedHunk(operations, oldLines, newLines, oldFinalNewline, newFinalNewline) {
  const oldCount = operations.reduce((count, operation) => count + (operation.type === 'insert' ? 0 : 1), 0);
  const newCount = operations.reduce((count, operation) => count + (operation.type === 'delete' ? 0 : 1), 0);
  const firstOld = operations.find((operation) => operation.type !== 'insert');
  const firstNew = operations.find((operation) => operation.type !== 'delete');
  const oldStart = oldCount === 0 ? operations[0].oldBefore : firstOld.oldBefore + 1;
  const newStart = newCount === 0 ? operations[0].newBefore : firstNew.newBefore + 1;
  const body = operations.map((operation) => formatOperation(
    operation, oldLines, newLines, oldFinalNewline, newFinalNewline,
  ));
  return `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n${body.join('\n')}`;
}

/** Chia hunk lớn theo ranh giới dòng mà vẫn giữ số dòng gốc của từng phần. */
function splitHunkOperations(operations, oldLines, newLines, oldFinalNewline, newFinalNewline) {
  const chunks = [];
  let current = [];
  let currentBytes = 0;
  let currentHasChange = false;

  // Khi một đoạn vượt giới hạn, tách ở ranh giới dòng và giữ lại tối đa phần context hữu ích.
  for (const operation of operations) {
    const renderedLine = formatOperation(operation, oldLines, newLines, oldFinalNewline, newFinalNewline);
    const lineBytes = Buffer.byteLength(JSON.stringify(renderedLine), 'utf8');
    while (current.length > 0 && currentBytes + lineBytes > HUNK_CHUNK_MAX_BYTES && !currentHasChange) {
      const removed = current.shift();
      const removedLine = formatOperation(removed, oldLines, newLines, oldFinalNewline, newFinalNewline);
      currentBytes -= Buffer.byteLength(JSON.stringify(removedLine), 'utf8');
    }
    if (currentHasChange && currentBytes + lineBytes > HUNK_CHUNK_MAX_BYTES) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
      currentHasChange = false;
    }
    current.push(operation);
    currentBytes += lineBytes;
    if (operation.type !== 'equal') currentHasChange = true;
  }
  if (currentHasChange) chunks.push(current);
  return chunks.map((chunk) => formatUnifiedHunk(
    chunk, oldLines, newLines, oldFinalNewline, newFinalNewline,
  ));
}

/** Tạo các nhóm hunk có ba dòng context, sau đó chia nhỏ các nhóm quá dài. */
function unifiedHunks(operations, oldLines, newLines, oldFinalNewline, newFinalNewline) {
  const changedIndexes = [];
  // Ghi vị trí từng thay đổi để ghép các vùng có context chồng lấn thành một hunk ổn định.
  for (let index = 0; index < operations.length; index += 1) {
    if (operations[index].type !== 'equal') changedIndexes.push(index);
  }
  if (changedIndexes.length === 0) return [];

  const groups = [];
  let firstChange = changedIndexes[0];
  let lastChange = firstChange;
  // Nhập các vùng đổi cách nhau không quá sáu dòng để không lặp context trong nhiều hunk.
  for (let index = 1; index < changedIndexes.length; index += 1) {
    const nextChange = changedIndexes[index];
    if (nextChange - lastChange - 1 <= UNIFIED_CONTEXT_LINES * 2) {
      lastChange = nextChange;
      continue;
    }
    groups.push({ firstChange, lastChange });
    firstChange = nextChange;
    lastChange = nextChange;
  }
  groups.push({ firstChange, lastChange });

  const hunks = [];
  // Mỗi nhóm giữ context quanh thay đổi rồi được chia nếu vượt giới hạn byte của một hunk.
  for (const group of groups) {
    const start = Math.max(0, group.firstChange - UNIFIED_CONTEXT_LINES);
    const end = Math.min(operations.length, group.lastChange + UNIFIED_CONTEXT_LINES + 1);
    hunks.push(...splitHunkOperations(
      operations.slice(start, end), oldLines, newLines, oldFinalNewline, newFinalNewline,
    ));
  }
  return hunks;
}

/** Tạo hunks văn bản tối thiểu; trả cờ fallback nếu ngân sách Myers không đủ. */
function createTextHunks(oldBytes, newBytes) {
  const oldText = splitTextLines(oldBytes);
  const newText = splitTextLines(newBytes);
  let operations = myersOperations(oldText.lines, newText.lines);
  const coarseFallback = operations === null;
  if (coarseFallback) operations = coarseReplaceOperations(oldText.lines, newText.lines);

  // Đổi dòng cuối thành delete/add để unified diff thể hiện khác biệt newline dù nội dung dòng bằng nhau.
  const last = operations.at(-1);
  if (!coarseFallback && last?.type === 'equal' &&
    oldText.lines.length > 0 && newText.lines.length > 0 &&
    last.oldBefore === oldText.lines.length - 1 && last.newBefore === newText.lines.length - 1 &&
    oldText.hasFinalNewline !== newText.hasFinalNewline) {
    operations = [...operations.slice(0, -1),
      { type: 'delete', line: last.line }, { type: 'insert', line: last.line }];
  }
  operations = addLinePositions(operations);
  const hunks = unifiedHunks(
    operations, oldText.lines, newText.lines, oldText.hasFinalNewline, newText.hasFinalNewline,
  );
  return { hunks, coarseFallback };
}

/** Kiểm tra manifest baseline và trả bảng tệp thường trong phạm vi đường dẫn lane đã cấp. */
function baselineFiles(manifest, laneId, projectId, allowedPaths) {
  if (!manifest || manifest.version !== 1 || manifest.laneId !== laneId || manifest.projectHash !== projectId ||
    !Array.isArray(manifest.entries)) throw staleError('baseline');
  const allowedKeys = new Set(allowedPaths.map((relativePath) => pathKey(relativePath)));
  const files = new Map();
  // Bỏ thư mục khỏi diff và từ chối trùng đường dẫn file trong manifest baseline đã lưu.
  for (const entry of manifest.entries) {
    if (entry?.kind !== 'file') continue;
    if (!isSafeRelativePath(entry.path) || entry.path.includes('\\') || !isSha256(entry.rawSha256)) {
      throw staleError('baseline');
    }
    const key = pathKey(entry.path);
    if (files.has(key)) throw staleError('baseline');
    if (allowedKeys.has(key)) files.set(key, entry);
  }
  return files;
}

/** Kiểm tra manifest candidate đã niêm phong và trả bảng tệp theo đúng revision lane. */
function candidateFiles(manifest, candidateRevision, merkleRevision, allowedPaths, side = 'candidate') {
  if (!isSha256(candidateRevision) || candidateRevision !== merkleRevision || !Array.isArray(manifest)) {
    throw staleError(side);
  }
  let computedRevision;
  try { computedRevision = computeMerkleRevision(manifest); }
  catch { throw staleError(side); }
  if (computedRevision !== candidateRevision) throw staleError(side);
  const allowedKeys = new Set(allowedPaths.map((relativePath) => pathKey(relativePath)));
  const files = new Map();
  // Mọi tệp ứng viên phải nằm trong allowlist đã cấu hình và chỉ xuất hiện một lần.
  for (const entry of manifest) {
    if (!entry || !isSafeRelativePath(entry.relativePath) || entry.relativePath.includes('\\') ||
      !isSha256(entry.sha256) || !['100644', '100755'].includes(entry.mode)) throw staleError(side);
    const key = pathKey(entry.relativePath);
    if (!allowedKeys.has(key) || files.has(key)) throw staleError(side);
    files.set(key, entry);
  }
  return files;
}

/** Tạo cursor opaque được ràng buộc với đúng project, task, lane và revision candidate. */
function encodeCursor(context, fileIndex, hunkIndex) {
  const value = Buffer.from(JSON.stringify({ v: 1, ...context, fileIndex, hunkIndex }), 'utf8');
  return value.toString('base64url');
}

/** Đọc cursor và từ chối token sai hoặc token được tạo cho lane/revision khác. */
function decodeCursor(cursor, context, pathCount) {
  if (cursor === undefined || cursor === null || cursor === '') return { fileIndex: 0, hunkIndex: 0 };
  try {
    if (typeof cursor !== 'string' || cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error('invalid');
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (value.v !== 1 || value.projectId !== context.projectId || value.taskId !== context.taskId ||
      value.laneId !== context.laneId || value.view !== context.view || value.revision !== context.revision ||
      !Number.isSafeInteger(value.fileIndex) || value.fileIndex < 0 || value.fileIndex >= pathCount ||
      !Number.isSafeInteger(value.hunkIndex) || value.hunkIndex < 0) throw new Error('invalid');
    return { fileIndex: value.fileIndex, hunkIndex: value.hunkIndex };
  } catch {
    throw createFileSystemError('ERR_INVALID_DIFF_CURSOR');
  }
}

/** Tao trang diff co gioi han tu manifest da niem phong. */
function buildManifestDiffView({
  projectId, taskId, laneId, revision, view, resultStatus,
  baselineManifest, candidateManifest, allowedPaths, cursor,
  readBaselineFile, readCandidateFile, rollbackEnabled = false,
}) {
  if (!isSha256(projectId) || !isSafeId(taskId) || !isSafeId(laneId) || !isSha256(revision) ||
    !['candidate', 'applied'].includes(view) ||
    typeof readBaselineFile !== 'function' || typeof readCandidateFile !== 'function' ||
    typeof rollbackEnabled !== 'boolean' || (view === 'candidate' && rollbackEnabled)) {
    throw createFileSystemError('ERR_INVALID_DIFF_REQUEST');
  }
  const diffSide = view === 'applied' ? 'applied' : 'candidate';
  if (!Array.isArray(allowedPaths) || allowedPaths.length === 0 || allowedPaths.length > MAX_DIFF_PATHS) {
    throw staleError(diffSide);
  }
  const pathsByKey = new Map();
  // Chuẩn hóa allowlist từ cấu hình lane để API không thể mở rộng phạm vi bằng query string.
  for (const relativePath of allowedPaths) {
    if (!isSafeRelativePath(relativePath) || relativePath.includes('\\') || pathsByKey.has(pathKey(relativePath))) {
      throw staleError(diffSide);
    }
    pathsByKey.set(pathKey(relativePath), relativePath);
  }
  const sortedPaths = [...pathsByKey.values()].sort((first, second) =>
    Buffer.compare(Buffer.from(first), Buffer.from(second)));
  const baseFiles = baselineFiles(baselineManifest, laneId, projectId, sortedPaths);
  const stagedFiles = candidateFiles(candidateManifest, revision, revision, sortedPaths, diffSide);
  const cursorContext = { projectId, taskId, laneId, view, revision };
  const position = decodeCursor(cursor, cursorContext, sortedPaths.length);
  const responseBase = {
    ok: true,
    status: 200,
    view,
    availability: 'AVAILABLE',
    projectId,
    taskId,
    laneId,
    ...(view === 'candidate' ? { candidateRevision: revision } : { appliedRevision: revision }),
    resultStatus,
    rollbackEnabled,
  };

  // Mỗi phản hồi trả một tệp để cursor luôn giữ JSON dưới 1 MiB, kể cả diff của một tệp dài.
  for (let fileIndex = position.fileIndex; fileIndex < sortedPaths.length; fileIndex += 1) {
    const relativePath = sortedPaths[fileIndex];
    const key = pathKey(relativePath);
    const baselineEntry = baseFiles.get(key) ?? null;
    const candidateEntry = stagedFiles.get(key) ?? null;
    const baselineRaw = readBaselineFile(relativePath);
    const candidateRaw = readCandidateFile(relativePath);

    if (!baselineEntry && baselineRaw !== null) throw staleError('baseline');
    if (!candidateEntry && candidateRaw !== null) throw staleError('candidate');
    const baselineSource = baselineEntry
      ? normalizeSource(baselineRaw, baselineEntry.rawSha256, 'baseline')
      : null;
    const candidateSource = candidateEntry
      ? normalizeSource(candidateRaw, candidateEntry.sha256, diffSide)
      : null;
    if (baselineEntry && !baselineSource) throw staleError('baseline');
    if (candidateEntry && !candidateSource) throw staleError('candidate');
    if (!baselineEntry && !candidateEntry) continue;

    const fileStatus = !baselineEntry ? 'ADDED' : !candidateEntry ? 'DELETED' :
      baselineEntry.rawSha256 === candidateEntry.sha256 ? 'UNCHANGED' : 'MODIFIED';
    const isOversize = baselineSource?.oversize === true || candidateSource?.oversize === true;
    const oldBytes = baselineSource?.bytes ?? Buffer.alloc(0);
    const newBytes = candidateSource?.bytes ?? Buffer.alloc(0);
    const isText = !isOversize && isTextBuffer(oldBytes) && isTextBuffer(newBytes);
    const contentStatus = isOversize ? 'OVERSIZE' : isText ? 'TEXT' : 'BINARY';
    let diff = { hunks: [], coarseFallback: false };
    if (fileStatus !== 'UNCHANGED' && contentStatus === 'TEXT') diff = createTextHunks(oldBytes, newBytes);
    const fileResult = {
      path: relativePath,
      status: fileStatus,
      contentStatus,
      baselineSize: baselineSource?.size ?? 0,
      candidateSize: candidateSource?.size ?? 0,
      baselineSha256: baselineEntry?.rawSha256 ?? null,
      candidateSha256: candidateEntry?.sha256 ?? null,
      hunks: [],
      coarseFallback: diff.coarseFallback,
      textFormatOnly: fileStatus === 'MODIFIED' && contentStatus === 'TEXT' && diff.hunks.length === 0,
    };

    let firstHunk = position.fileIndex === fileIndex ? position.hunkIndex : 0;
    if (firstHunk > diff.hunks.length) throw createFileSystemError('ERR_INVALID_DIFF_CURSOR');
    const response = { ...responseBase, files: [fileResult], nextCursor: null };
    const cursorReserveBytes = Buffer.byteLength(JSON.stringify({ ...response, nextCursor: 'x'.repeat(512) }), 'utf8');
    let pageBytes = cursorReserveBytes;
    let nextHunk = firstHunk;

    // Thêm hunk cho tới giới hạn trang; token tiếp theo tiếp tục ngay sau hunk cuối đã trả.
    while (nextHunk < diff.hunks.length) {
      const hunk = diff.hunks[nextHunk];
      const hunkBytes = Buffer.byteLength(JSON.stringify(hunk), 'utf8') + 1;
      if (pageBytes + hunkBytes > Math.min(RESPONSE_MAX_BYTES, cursorReserveBytes + HUNK_PAGE_MAX_BYTES) &&
        fileResult.hunks.length > 0) break;
      if (pageBytes + hunkBytes > RESPONSE_MAX_BYTES) throw createFileSystemError('ERR_DIFF_HUNK_TOO_LARGE');
      fileResult.hunks.push(hunk);
      pageBytes += hunkBytes;
      nextHunk += 1;
    }

    const hasMoreHunks = nextHunk < diff.hunks.length;
    const nextFileIndex = hasMoreHunks ? fileIndex : fileIndex + 1;
    if (nextFileIndex < sortedPaths.length) {
      response.nextCursor = encodeCursor(cursorContext, nextFileIndex, hasMoreHunks ? nextHunk : 0);
    }
    if (Buffer.byteLength(JSON.stringify(response), 'utf8') > RESPONSE_MAX_BYTES) {
      throw createFileSystemError('ERR_DIFF_RESPONSE_TOO_LARGE');
    }
    return response;
  }

  return { ...responseBase, files: [], nextCursor: null };
}

/** Tao trang candidate tu manifest da khoa va baseline cua lane. */
export function buildCandidateDiffView({
  projectId, taskId, laneId, candidateRevision, merkleRevision, resultStatus,
  baselineManifest, candidateManifest, allowedPaths, cursor,
  readBaselineFile, readCandidateFile,
}) {
  if (!isSha256(candidateRevision) || candidateRevision !== merkleRevision) {
    throw staleError('candidate');
  }
  return buildManifestDiffView({ projectId, taskId, laneId, revision: candidateRevision, view: 'candidate',
    resultStatus, baselineManifest, candidateManifest, allowedPaths, cursor, readBaselineFile, readCandidateFile,
    rollbackEnabled: false });
}

/** Tao Applied Diff tu snapshot da xac minh; receipt cu giu trang thai unavailable. */
export function buildAppliedDiffView({ projectId, taskId, laneId, resultStatus, revision,
  baselineManifest, appliedManifest, allowedPaths, cursor, readBaselineFile, readAppliedFile,
  rollbackEnabled = false }) {
  if (!isSha256(projectId) || !isSafeId(taskId) || !isSafeId(laneId)) {
    throw createFileSystemError('ERR_INVALID_DIFF_REQUEST');
  }
  if (revision !== undefined || appliedManifest !== undefined) {
    if (!isSha256(revision) || !Array.isArray(appliedManifest) || !Array.isArray(baselineManifest?.entries) ||
      !Array.isArray(allowedPaths) || typeof readBaselineFile !== 'function' || typeof readAppliedFile !== 'function' ||
      typeof rollbackEnabled !== 'boolean') {
      throw createFileSystemError('ERR_INVALID_DIFF_REQUEST');
    }
    return buildManifestDiffView({ projectId, taskId, laneId, revision, view: 'applied', resultStatus,
      baselineManifest, candidateManifest: appliedManifest, allowedPaths, cursor, readBaselineFile,
      readCandidateFile: readAppliedFile, rollbackEnabled });
  }
  return {
    ok: true,
    status: 200,
    view: 'applied',
    availability: 'UNAVAILABLE',
    unavailableReason: resultStatus === 'INTEGRATED'
      ? 'VERIFIED_WAL_JOURNAL_REQUIRED'
      : 'NO_APPLIED_JOURNAL',
    projectId,
    taskId,
    laneId,
    resultStatus,
    rollbackEnabled: false,
    files: [],
    nextCursor: null,
  };
}
