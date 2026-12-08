/** Phân tích Markdown thành cây AST an toàn và dựng phần tử React thuần, không dùng HTML thô. */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

/** Giới hạn độ sâu lồng của danh sách, trích dẫn và định dạng nội tuyến để tránh tràn ngăn xếp. */
export const MAX_MARKDOWN_DEPTH = 6;
/** Giới hạn tổng số nút AST trong một tài liệu để bảng hoặc văn bản cỡ lớn không làm treo giao diện. */
export const MAX_MARKDOWN_NODES = 4000;
/** Giới hạn tổng số bước tra trước khi tìm dấu đóng Markdown để chặn thuật toán bậc hai. */
export const MAX_MARKDOWN_SCAN_STEPS = 200_000;

export interface MarkdownFileLink {
  label: string; rawTarget: string; filePath: string; startLine: number | null; endLine: number | null; extensionBadge: string;
}
export type ClassifiedMarkdownLink =
  | { kind: 'file'; fileLink: MarkdownFileLink }
  | { kind: 'external'; href: string; label: string }
  | { kind: 'disabled'; label: string };
export type MarkdownStatusTone = 'pass' | 'fail' | 'warn';
export type MarkdownInlineNode =
  | { type: 'text'; value: string } | { type: 'strong'; children: MarkdownInlineNode[] }
  | { type: 'emphasis'; children: MarkdownInlineNode[] } | { type: 'strike'; children: MarkdownInlineNode[] }
  | { type: 'code'; value: string; statusTone?: MarkdownStatusTone } | { type: 'status'; value: string; tone: MarkdownStatusTone }
  | { type: 'file-link'; fileLink: MarkdownFileLink } | { type: 'external-link'; href: string; label: string }
  | { type: 'disabled-link'; label: string };
export interface MarkdownListItem { children: MarkdownInlineNode[]; nestedBlocks: MarkdownBlock[]; }
export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; children: MarkdownInlineNode[] }
  | { type: 'paragraph'; children: MarkdownInlineNode[] }
  | { type: 'code-block'; language: string; code: string; closed: boolean }
  | { type: 'blockquote'; blocks: MarkdownBlock[] } | { type: 'list'; ordered: boolean; items: MarkdownListItem[] }
  | { type: 'table'; headers: MarkdownInlineNode[][]; rows: MarkdownInlineNode[][][] }
  | { type: 'horizontal-rule' } | { type: 'plain-overflow'; text: string };
export interface ParsedMarkdownDocument { blocks: MarkdownBlock[]; truncatedBySafetyLimit: boolean; nodeCount: number; }

interface SourceLine { content: string; lineEnding: string; }
interface ParseBudget { nodeCount: number; truncatedBySafetyLimit: boolean; remainingScanSteps: number; }
interface LineRange { startLine: number | null; endLine: number | null; }
interface BalancedCloserScanResult { closerIndex: number; lineEndIndex: number; sawAnyCloser: boolean; }

const KNOWN_FILE_EXTENSIONS = new Set([
  '.md', '.markdown', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.cs', '.json', '.css',
  '.html', '.htm', '.txt', '.log', '.py', '.yml', '.yaml', '.xml', '.sql', '.sh',
  '.ps1', '.bat', '.cmd', '.toml', '.ini', '.svg', '.unity', '.prefab', '.asmdef',
  '.csproj', '.sln', '.uxml', '.uss',
]);
const EXTENSION_BADGES = new Map<string, string>([
  ['.md', 'M↓'], ['.markdown', 'M↓'], ['.ts', 'TS'], ['.tsx', 'TS'],
  ['.js', 'JS'], ['.mjs', 'JS'], ['.cjs', 'JS'], ['.cs', 'CS'],
  ['.json', 'JSON'], ['.py', 'PY'], ['.css', 'CSS'],
  ['.html', 'HTML'], ['.htm', 'HTML'], ['.log', 'LOG'], ['.yml', 'YAML'], ['.yaml', 'YAML'],
]);
const KNOWN_FILE_PREFIXES = ['docs/', 'tools/', 'assets/', '.agents/', './', '../', '/mnt/'];
const STATUS_BADGE_TONES = new Map<string, MarkdownStatusTone>([
  ['PASS', 'pass'], ['QA_PASS', 'pass'], ['CTO_APPROVE', 'pass'], ['GREEN', 'pass'], ['VERIFIED', 'pass'], ['OK', 'pass'],
  ['FAIL', 'fail'], ['FAILED', 'fail'], ['RED', 'fail'], ['BLOCKER', 'fail'], ['REJECTED', 'fail'], ['DENIED', 'fail'],
  ['HOLD_WRITE', 'warn'], ['WARNING', 'warn'], ['PENDING', 'warn'], ['ADVISORY', 'warn'],
  ['PAUSED_QUOTA', 'warn'], ['WAIT_DEPENDENCY', 'warn'], ['UAT_PENDING', 'warn'],
]);
const PROSE_STATUS_TOKENS = new Set([
  'PASS', 'QA_PASS', 'CTO_APPROVE', 'GREEN', 'VERIFIED', 'OK', 'FAIL', 'RED', 'BLOCKER', 'HOLD_WRITE', 'WARNING', 'PENDING',
]);
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/gu;
const DANGEROUS_SCHEME_PREFIX = /^(?:javascript|data|vbscript|blob|about|chrome|edge):/iu;
const WEB_SCHEME_PREFIX = /^https?:\/\//iu;
const FILE_SCHEME_PREFIX = /^file:\/\//iu;
const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:[\\/]/u;
const UNKNOWN_URI_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]{1,}:/u;
const ESCAPABLE_MARKDOWN_CHARACTERS = new Set(['\\', '`', '*', '_', '~', '[', ']', '(', ')']);
const LINK_RELATIONSHIP_ATTRIBUTE = 'rel';

/** Ghi nhận thêm một nút AST và giữ lại số chỗ tối thiểu cho phần dư văn bản khi chạm trần. */
function reserveNode(budget: ParseBudget, reservedTrailingNodes = 0): boolean {
  if (budget.truncatedBySafetyLimit) return false;
  if (budget.nodeCount + 1 + reservedTrailingNodes > MAX_MARKDOWN_NODES) { budget.truncatedBySafetyLimit = true; return false; }
  budget.nodeCount += 1;
  return true;
}
/** Tách dải số dòng từ hậu tố #L10, #L10-L25 hoặc :10-25. */
function parseLineRange(rawRange: string): LineRange {
  const match = /^[lL]?(\d{1,7})(?:-[lL]?(\d{1,7}))?$/u.exec(rawRange.trim());
  const firstNumber = match ? Number(match[1]) : Number.NaN;
  if (!match || !Number.isSafeInteger(firstNumber) || firstNumber < 1) return { startLine: null, endLine: null };
  if (!match[2]) return { startLine: firstNumber, endLine: null };
  const secondNumber = Number(match[2]);
  if (!Number.isSafeInteger(secondNumber) || secondNumber < 1) return { startLine: firstNumber, endLine: null };
  return { startLine: Math.min(firstNumber, secondNumber), endLine: Math.max(firstNumber, secondNumber) };
}
/** Rút gọn ký hiệu loại tệp hiển thị trên thẻ liên kết theo phần mở rộng. */
function resolveExtensionBadge(targetPath: string): string {
  const baseName = targetPath.replaceAll('\\', '/').toLowerCase().split('/').at(-1) ?? '';
  const dotIndex = baseName.lastIndexOf('.');
  return dotIndex > 0 ? (EXTENSION_BADGES.get(baseName.slice(dotIndex)) ?? 'FILE') : 'FILE';
}
/** Tách đường dẫn tệp và dải dòng từ chuỗi có thể mang #L... hoặc :số-dòng. */
function extractPathAndLineRange(rawFileReference: string): { cleanedPath: string; startLine: number | null; endLine: number | null } {
  const hashIndex = rawFileReference.indexOf('#');
  let baseReference = hashIndex >= 0 ? rawFileReference.slice(0, hashIndex) : rawFileReference;
  let range: LineRange = hashIndex >= 0 ? parseLineRange(rawFileReference.slice(hashIndex + 1)) : { startLine: null, endLine: null };
  if (range.startLine === null) {
    // Chỉ tách :số-dòng sau ký tự thứ hai để không cắt nhầm tiền tố ổ đĩa Windows như D:/...
    const colonMatch = /:(\d{1,7}(?:-\d{1,7})?)(?::\d{1,7})?$/u.exec(baseReference);
    if (colonMatch && colonMatch.index > 1) {
      range = parseLineRange(colonMatch[1] ?? '');
      baseReference = baseReference.slice(0, colonMatch.index);
    }
  }
  return { cleanedPath: baseReference, startLine: range.startLine, endLine: range.endLine };
}
/** Kiểm tra đường dẫn có giống tệp mã nguồn hoặc tài liệu dự án hay không. */
function looksLikeProjectFilePath(candidatePath: string): boolean {
  if (!candidatePath) return false;
  const lowerCasePath = candidatePath.replaceAll('\\', '/').toLowerCase();
  if (WINDOWS_DRIVE_PREFIX.test(candidatePath)) return true;
  if (KNOWN_FILE_PREFIXES.some((prefix) => lowerCasePath.startsWith(prefix))) return true;
  const baseName = lowerCasePath.slice(lowerCasePath.lastIndexOf('/') + 1);
  const dotIndex = baseName.lastIndexOf('.');
  return dotIndex > 0 && KNOWN_FILE_EXTENSIONS.has(baseName.slice(dotIndex));
}

/** Dựng kết quả phân loại cho đích tệp dự án sau khi chuẩn hóa đường dẫn và dải dòng. */
function buildFileLinkResult(
  displayLabel: string, rawTarget: string, filePath: string, startLine: number | null, endLine: number | null,
): ClassifiedMarkdownLink {
  return { kind: 'file', fileLink: { label: displayLabel, rawTarget, filePath, startLine, endLine, extensionBadge: resolveExtensionBadge(filePath) } };
}

/** Chuẩn hóa và phân loại đích liên kết Markdown thành tệp nội bộ, web an toàn hoặc bị vô hiệu hóa. */
export function classifyMarkdownLink(rawTarget: string, label: string): ClassifiedMarkdownLink {
  const displayLabel = label.length > 0 ? label : rawTarget;
  let cleanedTarget = rawTarget.replace(CONTROL_CHARACTERS, '').trim();
  if (cleanedTarget.startsWith('<') && cleanedTarget.endsWith('>') && cleanedTarget.length > 2) cleanedTarget = cleanedTarget.slice(1, -1).trim();
  if (!cleanedTarget || DANGEROUS_SCHEME_PREFIX.test(cleanedTarget.replace(/\s+/gu, ''))) return { kind: 'disabled', label: displayLabel };
  if (WEB_SCHEME_PREFIX.test(cleanedTarget)) {
    try {
      const parsedAddress = new URL(cleanedTarget);
      if ((parsedAddress.protocol === 'http:' || parsedAddress.protocol === 'https:') && parsedAddress.hostname) {
        return { kind: 'external', href: parsedAddress.href, label: displayLabel };
      }
    } catch { return { kind: 'disabled', label: displayLabel }; }
    return { kind: 'disabled', label: displayLabel };
  }
  if (FILE_SCHEME_PREFIX.test(cleanedTarget)) {
    const withoutScheme = cleanedTarget.slice('file://'.length);
    // Chặn file://host/share mạng ngoài máy cục bộ; chỉ chấp nhận file:///... hoặc file://localhost/...
    let localReference = '';
    if (withoutScheme.startsWith('/')) localReference = withoutScheme;
    else if (withoutScheme.toLowerCase().startsWith('localhost/')) localReference = withoutScheme.slice('localhost'.length);
    else return { kind: 'disabled', label: displayLabel };
    const { cleanedPath, startLine, endLine } = extractPathAndLineRange(localReference);
    let decodedPath = cleanedPath;
    try { decodedPath = decodeURIComponent(cleanedPath); } catch { decodedPath = cleanedPath; }
    if (/^\/[a-zA-Z]:[\\/]/u.test(decodedPath)) decodedPath = decodedPath.slice(1);
    return decodedPath ? buildFileLinkResult(displayLabel, rawTarget, decodedPath, startLine, endLine) : { kind: 'disabled', label: displayLabel };
  }
  if (cleanedTarget.startsWith('//') || cleanedTarget.startsWith('#')) return { kind: 'disabled', label: displayLabel };
  const { cleanedPath, startLine, endLine } = extractPathAndLineRange(cleanedTarget);
  if (!WINDOWS_DRIVE_PREFIX.test(cleanedPath) && UNKNOWN_URI_SCHEME.test(cleanedPath)) return { kind: 'disabled', label: displayLabel };
  if (looksLikeProjectFilePath(cleanedPath)) return buildFileLinkResult(displayLabel, rawTarget, cleanedPath, startLine, endLine);
  return { kind: 'disabled', label: displayLabel };
}

/** Tách văn bản thành từng dòng nhưng giữ nguyên \r\n hoặc \n gốc để bảo toàn văn bản thuần. */
function splitSourceLines(text: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let lineStart = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\r' && text[index + 1] === '\n') { lines.push({ content: text.slice(lineStart, index), lineEnding: '\r\n' }); index += 1; lineStart = index + 1; }
    else if (text[index] === '\n') { lines.push({ content: text.slice(lineStart, index), lineEnding: '\n' }); lineStart = index + 1; }
  }
  if (lineStart < text.length) lines.push({ content: text.slice(lineStart), lineEnding: '' });
  return lines;
}

/** Ghép lại các dòng nguồn chưa phân tích thành văn bản gốc khi chạm giới hạn an toàn. */
function joinSourceLines(lines: SourceLine[], startIndex: number): string {
  return lines.slice(startIndex).map((line) => line.content + line.lineEnding).join('');
}
/** Kiểm tra còn bất kỳ ký tự nguồn nào phía sau vị trí dòng hiện tại để giữ chỗ khối tràn nếu cần. */
function hasRemainingSourceText(lines: SourceLine[], fromIndex: number): boolean {
  return lines.slice(fromIndex).some((line) => line.content.length > 0 || line.lineEnding.length > 0);
}
/** Gộp toàn bộ phần văn bản dư khi chạm trần an toàn vào nút text cuối mà không làm mất chữ. */
function flushInlineRemainder(nodes: MarkdownInlineNode[], remainder: string, budget: ParseBudget): void {
  if (!remainder) return;
  const lastNode = nodes[nodes.length - 1];
  if (lastNode && lastNode.type === 'text') { lastNode.value += remainder; return; }
  budget.nodeCount += 1;
  nodes.push({ type: 'text', value: remainder });
}
/** Nối thêm văn bản vào mảng nút nội tuyến, gộp các nút liền kề để tiết kiệm ngân sách nút. */
function appendTextNode(nodes: MarkdownInlineNode[], value: string, budget: ParseBudget, reservedTrailingNodes: number): boolean {
  if (!value) return true;
  const lastNode = nodes[nodes.length - 1];
  if (lastNode && lastNode.type === 'text') { lastNode.value += value; return true; }
  if (!reserveNode(budget, reservedTrailingNodes)) return false;
  nodes.push({ type: 'text', value });
  return true;
}
/** Tìm dấu đóng trong phạm vi ngân sách bước quét còn lại để tránh lặp bậc hai khi thiếu dấu đóng. */
function findDelimiterWithinBudget(text: string, delimiter: string, fromIndex: number, budget: ParseBudget): number {
  if (budget.remainingScanSteps <= 0) { budget.truncatedBySafetyLimit = true; return -1; }
  const maximumSearchEnd = Math.min(text.length, fromIndex + budget.remainingScanSteps);
  let foundIndex = -1;
  if (maximumSearchEnd < text.length) {
    const localIndex = text.slice(fromIndex, maximumSearchEnd).indexOf(delimiter);
    if (localIndex >= 0) foundIndex = fromIndex + localIndex;
  } else foundIndex = text.indexOf(delimiter, fromIndex);
  if (foundIndex >= 0) { budget.remainingScanSteps -= (foundIndex - fromIndex) + delimiter.length; return foundIndex; }
  budget.remainingScanSteps -= (maximumSearchEnd - fromIndex);
  if (budget.remainingScanSteps <= 0) budget.truncatedBySafetyLimit = true;
  return -1;
}
/** Tìm vị trí dấu đóng khớp với dấu mở trên cùng một dòng trong ngân sách bước quét tuyến tính. */
function findBalancedCloser(
  text: string, openIndex: number, openCharacter: string, closeCharacter: string, budget: ParseBudget,
): BalancedCloserScanResult {
  let nestedLevel = 0;
  let sawAnyCloser = false;
  for (let cursor = openIndex + 1; cursor < text.length; cursor += 1) {
    if (budget.remainingScanSteps <= 0) { budget.truncatedBySafetyLimit = true; return { closerIndex: -1, lineEndIndex: cursor, sawAnyCloser: true }; }
    budget.remainingScanSteps -= 1;
    const character = text[cursor];
    if (character === '\\' && cursor + 1 < text.length) { cursor += 1; continue; }
    if (character === '\r' || character === '\n') return { closerIndex: -1, lineEndIndex: cursor, sawAnyCloser };
    if (character === openCharacter) nestedLevel += 1;
    else if (character === closeCharacter) {
      sawAnyCloser = true;
      if (nestedLevel === 0) return { closerIndex: cursor, lineEndIndex: cursor, sawAnyCloser: true };
      nestedLevel -= 1;
    }
  }
  return { closerIndex: -1, lineEndIndex: text.length, sawAnyCloser };
}
/** Kiểm tra ký tự thuộc định danh hoặc đường dẫn để không tô nhầm huy hiệu nằm giữa từ. */
function isWordOrPathCharacter(character: string | undefined): boolean {
  return Boolean(character && /[\p{L}\p{N}_/-]/u.test(character));
}

/** Phân tích định dạng nội tuyến tuyến tính có trần độ sâu, ngân sách nút AST và ngân sách bước quét. */
function parseInlineNodes(
  text: string, depth: number, budget: ParseBudget, outerOverflowReserve: number,
): MarkdownInlineNode[] {
  const nodes: MarkdownInlineNode[] = [];
  const unclosedBacktickCounts = new Set<number>();
  let noCloseBracketUntil = -1;
  let noCloseParenthesisUntil = -1;
  let noClosingDoubleStar = false;
  let noClosingDoubleTilde = false;
  let noClosingSingleStar = false;
  let cursor = 0;
  const flushRemainder = () => flushInlineRemainder(nodes, text.slice(cursor), budget);

  while (cursor < text.length) {
    if (budget.truncatedBySafetyLimit) { flushRemainder(); break; }
    const character = text[cursor];
    const nextCharacter = text[cursor + 1];

    if (character === '\\' && nextCharacter && ESCAPABLE_MARKDOWN_CHARACTERS.has(nextCharacter)) {
      if (!appendTextNode(nodes, nextCharacter, budget, outerOverflowReserve)) { flushRemainder(); break; }
      cursor += 2;
      continue;
    }
    if (character === '`') {
      let tickCount = 1;
      while (text[cursor + tickCount] === '`') tickCount += 1;
      const closingFence = '`'.repeat(tickCount);
      let closingIndex = -1;
      if (!unclosedBacktickCounts.has(tickCount)) {
        closingIndex = findDelimiterWithinBudget(text, closingFence, cursor + tickCount, budget);
        if (budget.truncatedBySafetyLimit) { flushRemainder(); break; }
        if (closingIndex < 0) unclosedBacktickCounts.add(tickCount);
      }
      if (closingIndex > cursor + tickCount) {
        const nextCursor = closingIndex + tickCount;
        if (!reserveNode(budget, outerOverflowReserve + (nextCursor < text.length ? 1 : 0))) { flushRemainder(); break; }
        const rawCode = text.slice(cursor + tickCount, closingIndex);
        const statusTone = STATUS_BADGE_TONES.get(rawCode.trim());
        nodes.push(statusTone ? { type: 'code', value: rawCode, statusTone } : { type: 'code', value: rawCode });
        cursor = nextCursor;
        continue;
      }
      if (!appendTextNode(nodes, closingFence, budget, outerOverflowReserve)) { flushRemainder(); break; }
      cursor += tickCount;
      continue;
    }
    // Chặn cú pháp ảnh ![alt](url) để không bao giờ dựng <img> tải tài nguyên ngoài; xử lý liên kết [nhãn](đích).
    if ((character === '!' && nextCharacter === '[') || character === '[') {
      const isImageSyntax = character === '!';
      const openBracketIndex = isImageSyntax ? cursor + 1 : cursor;
      let parsedLink: { label: string; target: string; nextIndex: number } | null = null;
      if (openBracketIndex >= noCloseBracketUntil) {
        const bracketScan = findBalancedCloser(text, openBracketIndex, '[', ']', budget);
        if (budget.truncatedBySafetyLimit) { flushRemainder(); break; }
        if (bracketScan.closerIndex < 0) { if (!bracketScan.sawAnyCloser) noCloseBracketUntil = bracketScan.lineEndIndex; }
        else if (text[bracketScan.closerIndex + 1] === '(' && bracketScan.closerIndex + 1 >= noCloseParenthesisUntil) {
          const parenthesisScan = findBalancedCloser(text, bracketScan.closerIndex + 1, '(', ')', budget);
          if (budget.truncatedBySafetyLimit) { flushRemainder(); break; }
          if (parenthesisScan.closerIndex < 0) { if (!parenthesisScan.sawAnyCloser) noCloseParenthesisUntil = parenthesisScan.lineEndIndex; }
          else parsedLink = { label: text.slice(openBracketIndex + 1, bracketScan.closerIndex), target: text.slice(bracketScan.closerIndex + 2, parenthesisScan.closerIndex), nextIndex: parenthesisScan.closerIndex + 1 };
        }
      }
      if (parsedLink) {
        if (!reserveNode(budget, outerOverflowReserve + (parsedLink.nextIndex < text.length ? 1 : 0))) { flushRemainder(); break; }
        const classified = classifyMarkdownLink(parsedLink.target, parsedLink.label || (isImageSyntax ? parsedLink.target : ''));
        if (classified.kind === 'file') nodes.push({ type: 'file-link', fileLink: classified.fileLink });
        else if (!isImageSyntax && classified.kind === 'external') nodes.push({ type: 'external-link', href: classified.href, label: classified.label });
        else nodes.push({ type: 'disabled-link', label: classified.label });
        cursor = parsedLink.nextIndex;
        continue;
      }
    }
    if (depth < MAX_MARKDOWN_DEPTH && ((character === '*' && nextCharacter === '*') || (character === '~' && nextCharacter === '~'))) {
      const isStrong = character === '*';
      if (!(isStrong ? noClosingDoubleStar : noClosingDoubleTilde)) {
        const closingIndex = findDelimiterWithinBudget(text, isStrong ? '**' : '~~', cursor + 2, budget);
        if (budget.truncatedBySafetyLimit) { flushRemainder(); break; }
        if (closingIndex < 0) { if (isStrong) noClosingDoubleStar = true; else noClosingDoubleTilde = true; }
        else if (closingIndex > cursor + 2) {
          const nextCursor = closingIndex + 2;
          const trailingReserve = nextCursor < text.length ? 1 : 0;
          if (!reserveNode(budget, outerOverflowReserve + trailingReserve + 1)) { flushRemainder(); break; }
          const children = parseInlineNodes(text.slice(cursor + 2, closingIndex), depth + 1, budget, outerOverflowReserve + trailingReserve);
          nodes.push(isStrong ? { type: 'strong', children } : { type: 'strike', children });
          cursor = nextCursor;
          continue;
        }
      }
    }
    if (depth < MAX_MARKDOWN_DEPTH && !noClosingSingleStar && character === '*' && nextCharacter && nextCharacter !== '*' && !/\s/u.test(nextCharacter)) {
      let closingIndex = -1;
      for (let scanIndex = cursor + 1; scanIndex < text.length; scanIndex += 1) {
        if (budget.remainingScanSteps <= 0) { budget.truncatedBySafetyLimit = true; break; }
        budget.remainingScanSteps -= 1;
        if (text[scanIndex] === '\\') { scanIndex += 1; continue; }
        if (text[scanIndex] === '*' && text[scanIndex - 1] !== '*' && text[scanIndex + 1] !== '*' && !/\s/u.test(text[scanIndex - 1] ?? '')) {
          closingIndex = scanIndex;
          break;
        }
      }
      if (budget.truncatedBySafetyLimit) { flushRemainder(); break; }
      if (closingIndex < 0) noClosingSingleStar = true;
      else if (closingIndex > cursor + 1) {
        const nextCursor = closingIndex + 1;
        const trailingReserve = nextCursor < text.length ? 1 : 0;
        if (!reserveNode(budget, outerOverflowReserve + trailingReserve + 1)) { flushRemainder(); break; }
        const children = parseInlineNodes(text.slice(cursor + 1, closingIndex), depth + 1, budget, outerOverflowReserve + trailingReserve);
        nodes.push({ type: 'emphasis', children });
        cursor = nextCursor;
        continue;
      }
    }
    if (character && /[A-Z]/u.test(character) && !isWordOrPathCharacter(text[cursor - 1])) {
      let wordEnd = cursor + 1;
      while (wordEnd < text.length && /[A-Z_]/u.test(text[wordEnd] ?? '')) wordEnd += 1;
      const candidateToken = text.slice(cursor, wordEnd);
      const tone = PROSE_STATUS_TOKENS.has(candidateToken) && !isWordOrPathCharacter(text[wordEnd]) ? STATUS_BADGE_TONES.get(candidateToken) : undefined;
      if (tone) {
        if (!reserveNode(budget, outerOverflowReserve + (wordEnd < text.length ? 1 : 0))) { flushRemainder(); break; }
        nodes.push({ type: 'status', value: candidateToken, tone });
        cursor = wordEnd;
        continue;
      }
    }
    if (!appendTextNode(nodes, character ?? '', budget, outerOverflowReserve)) { flushRemainder(); break; }
    cursor += 1;
  }
  return nodes;
}

/** Nhận diện dòng tiêu đề Markdown (# đến ####, cấp cao hơn gom về cấp 4). */
function matchHeadingLine(lineContent: string): { level: 1 | 2 | 3 | 4; text: string } | null {
  const match = /^[ ]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/u.exec(lineContent);
  if (!match) return null;
  const rawLevel = (match[1] ?? '#').length;
  const text = (match[2] ?? '').trim();
  if (rawLevel === 1 || rawLevel === 2 || rawLevel === 3) return { level: rawLevel, text };
  return { level: 4, text };
}
/** Nhận diện dòng mở đầu khối mã rào chắn (```lang hoặc ~~~lang). */
function matchCodeFenceStart(lineContent: string): { fenceCharacter: string; fenceLength: number; language: string } | null {
  const match = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*([^\s`~]*)[ \t]*$/u.exec(lineContent);
  if (!match) return null;
  const fence = match[1] ?? '```';
  return { fenceCharacter: fence[0] ?? '`', fenceLength: fence.length, language: (match[2] ?? '').trim() };
}
/** Kiểm tra dòng đóng có khớp ký tự và độ dài tối thiểu của khối mã đang mở hay không. */
function isMatchingCodeFenceEnd(lineContent: string, fenceCharacter: string, fenceLength: number): boolean {
  const trimmedLine = lineContent.trim();
  return trimmedLine.length >= fenceLength && trimmedLine === fenceCharacter.repeat(trimmedLine.length);
}
/** Nhận diện dòng đường kẻ ngang (---, ***, ___). */
function isHorizontalRuleLine(lineContent: string): boolean {
  return /^[ ]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/u.test(lineContent);
}
/** Nhận diện dòng phân cách cột của bảng GFM. */
function isTableDelimiterLine(lineContent: string): boolean {
  const trimmed = lineContent.trim();
  if (!trimmed.includes('-')) return false;
  const segments = trimmed.replace(/^\|/u, '').replace(/\|$/u, '').split('|');
  return segments.length > 0 && (segments.length > 1 || trimmed.startsWith('|') || trimmed.endsWith('|')) &&
    segments.every((segment) => /^\s*:?-{3,}:?\s*$/u.test(segment));
}
/** Tách các ô trên một dòng bảng GFM, tôn trọng \| và đoạn mã nội tuyến. */
function splitTableCells(lineContent: string): string[] {
  const inner = lineContent.trim().replace(/^\|/u, '').replace(/\|$/u, '');
  const cells: string[] = [];
  let currentCell = '';
  let insideInlineCode = false;
  for (let index = 0; index < inner.length; index += 1) {
    const character = inner[index];
    if (character === '\\' && inner[index + 1] === '|') { currentCell += '|'; index += 1; continue; }
    if (character === '`') { insideInlineCode = !insideInlineCode; currentCell += character; continue; }
    if (character === '|' && !insideInlineCode) { cells.push(currentCell.trim()); currentCell = ''; continue; }
    currentCell += character ?? '';
  }
  cells.push(currentCell.trim());
  return cells;
}
/** Kiểm tra dòng hiện tại và dòng kế tiếp có tạo thành đầu bảng GFM hay không. */
function isTableStart(lines: SourceLine[], index: number): boolean {
  const headerLine = lines[index];
  const delimiterLine = lines[index + 1];
  return Boolean(headerLine && delimiterLine && headerLine.content.includes('|') && isTableDelimiterLine(delimiterLine.content));
}
/** Đo độ thụt đầu dòng (mỗi tab quy đổi 2 khoảng trắng, dừng tại ký tự đầu tiên không phải khoảng trắng). */
function measureIndentation(lineContent: string): number {
  let width = 0;
  for (let index = 0; index < lineContent.length; index += 1) {
    if (lineContent[index] === ' ') width += 1;
    else if (lineContent[index] === '\t') width += 2;
    else break;
  }
  return width;
}
/** Nhận diện dòng mở đầu mục danh sách gạch đầu dòng hoặc đánh số. */
function matchListItemLine(lineContent: string): { indent: number; ordered: boolean; text: string } | null {
  const unorderedMatch = /^([ \t]*)([-*+])[ \t]+(.*)$/u.exec(lineContent);
  if (unorderedMatch) return { indent: measureIndentation(unorderedMatch[1] ?? ''), ordered: false, text: unorderedMatch[3] ?? '' };
  const orderedMatch = /^([ \t]*)(\d{1,9})\.[ \t]+(.*)$/u.exec(lineContent);
  if (orderedMatch) return { indent: measureIndentation(orderedMatch[1] ?? ''), ordered: true, text: orderedMatch[3] ?? '' };
  return null;
}
/** Kiểm tra dòng hiện tại có mở đầu một khối Markdown riêng để ngắt đoạn văn trước đó. */
function startsSpecialBlock(lines: SourceLine[], index: number): boolean {
  const line = lines[index];
  if (!line) return false;
  const content = line.content;
  return content.trim().length === 0 || Boolean(matchCodeFenceStart(content) || matchHeadingLine(content) ||
    /^[ ]{0,3}>/u.test(content) || isTableStart(lines, index) || isHorizontalRuleLine(content) || matchListItemLine(content));
}

/** Hạ cấp phần vượt trần MAX_MARKDOWN_DEPTH thành đoạn văn bản thuần an toàn mà không làm mất chữ. */
function flattenOverflowLinesToParagraph(overflowLines: SourceLine[], budget: ParseBudget, outerOverflowReserve: number): MarkdownBlock[] {
  const combinedText = overflowLines.map((line) => line.content.trim()).filter(Boolean).join('\n');
  if (!combinedText) return [];
  if (!budget.truncatedBySafetyLimit && budget.nodeCount + 2 + outerOverflowReserve <= MAX_MARKDOWN_NODES) {
    budget.nodeCount += 2;
    return [{ type: 'paragraph', children: [{ type: 'text', value: combinedText }] }];
  }
  budget.truncatedBySafetyLimit = true;
  budget.nodeCount += 1;
  return [{ type: 'plain-overflow', text: combinedText }];
}

/** Phân tích danh sách các dòng nguồn thành mảng khối AST theo độ sâu và ngân sách nút chính xác. */
function parseBlockSequence(lines: SourceLine[], depth: number, budget: ParseBudget, outerOverflowReserve: number): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let lineIndex = 0;

  /** Ghi phần dòng chưa xử lý sang một khối plain-overflow duy nhất khi chạm giới hạn an toàn. */
  function appendOverflowFrom(startIndex: number): void {
    const remainingText = joinSourceLines(lines, startIndex);
    if (remainingText.length === 0) return;
    const lastBlock = blocks[blocks.length - 1];
    if (lastBlock && lastBlock.type === 'plain-overflow') { lastBlock.text += remainingText; return; }
    budget.nodeCount += 1;
    blocks.push({ type: 'plain-overflow', text: remainingText });
  }

  while (lineIndex < lines.length) {
    if (budget.truncatedBySafetyLimit) { appendOverflowFrom(lineIndex); break; }
    const currentLine = lines[lineIndex];
    if (!currentLine) break;
    if (currentLine.content.trim().length === 0) { lineIndex += 1; continue; }

    // 1. Khối mã rào chắn (kể cả khi chưa đóng trong lúc đang stream).
    const fenceStart = matchCodeFenceStart(currentLine.content);
    if (fenceStart) {
      const codeLines: string[] = [];
      let closed = false;
      let scanIndex = lineIndex + 1;
      while (scanIndex < lines.length) {
        const innerLine = lines[scanIndex];
        if (!innerLine) break;
        if (isMatchingCodeFenceEnd(innerLine.content, fenceStart.fenceCharacter, fenceStart.fenceLength)) { closed = true; scanIndex += 1; break; }
        codeLines.push(innerLine.content);
        scanIndex += 1;
      }
      const afterBlockReserve = outerOverflowReserve + (hasRemainingSourceText(lines, scanIndex) ? 1 : 0);
      if (!reserveNode(budget, afterBlockReserve)) { appendOverflowFrom(lineIndex); break; }
      lineIndex = scanIndex;
      blocks.push({ type: 'code-block', language: fenceStart.language, code: codeLines.join('\n'), closed });
      continue;
    }

    // 2. Tiêu đề Markdown.
    const headingMatch = matchHeadingLine(currentLine.content);
    if (headingMatch) {
      const afterBlockReserve = outerOverflowReserve + (hasRemainingSourceText(lines, lineIndex + 1) ? 1 : 0);
      if (!reserveNode(budget, afterBlockReserve + (headingMatch.text.length > 0 ? 1 : 0))) { appendOverflowFrom(lineIndex); break; }
      blocks.push({ type: 'heading', level: headingMatch.level, children: parseInlineNodes(headingMatch.text, depth, budget, afterBlockReserve) });
      lineIndex += 1;
      continue;
    }

    // 3. Bảng GFM (kiểm giới hạn nút theo từng hàng/ô và hoàn tác hàng dở để tổng nút AST chính xác).
    if (isTableStart(lines, lineIndex)) {
      const tableStartIndex = lineIndex;
      const tableSavedNodeCount = budget.nodeCount;
      const headerAfterReserve = outerOverflowReserve + (hasRemainingSourceText(lines, tableStartIndex + 2) ? 1 : 0);
      if (!reserveNode(budget, headerAfterReserve)) { appendOverflowFrom(tableStartIndex); break; }
      const headers: MarkdownInlineNode[][] = [];
      for (const headerText of splitTableCells(currentLine.content)) {
        if (!reserveNode(budget, headerAfterReserve + (headerText.length > 0 ? 1 : 0))) break;
        headers.push(parseInlineNodes(headerText, depth, budget, headerAfterReserve));
        if (budget.truncatedBySafetyLimit) break;
      }
      if (budget.truncatedBySafetyLimit) { budget.nodeCount = tableSavedNodeCount; appendOverflowFrom(tableStartIndex); break; }
      lineIndex += 2;
      const rows: MarkdownInlineNode[][][] = [];
      while (lineIndex < lines.length && !budget.truncatedBySafetyLimit) {
        const rowLine = lines[lineIndex];
        if (!rowLine || rowLine.content.trim().length === 0 || !rowLine.content.includes('|')) break;
        const rowSavedNodeCount = budget.nodeCount;
        const rowAfterReserve = outerOverflowReserve + (hasRemainingSourceText(lines, lineIndex + 1) ? 1 : 0);
        const rawCells = splitTableCells(rowLine.content);
        const parsedRow: MarkdownInlineNode[][] = [];
        for (let columnIndex = 0; columnIndex < headers.length; columnIndex += 1) {
          const cellText = rawCells[columnIndex] ?? '';
          if (!reserveNode(budget, rowAfterReserve + (cellText.length > 0 ? 1 : 0))) break;
          parsedRow.push(parseInlineNodes(cellText, depth, budget, rowAfterReserve));
          if (budget.truncatedBySafetyLimit) break;
        }
        if (budget.truncatedBySafetyLimit) { budget.nodeCount = rowSavedNodeCount; break; }
        rows.push(parsedRow);
        lineIndex += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      if (budget.truncatedBySafetyLimit && hasRemainingSourceText(lines, lineIndex)) { appendOverflowFrom(lineIndex); break; }
      continue;
    }

    // 4. Trích dẫn khối (> ...) giới hạn độ sâu tối đa MAX_MARKDOWN_DEPTH.
    if (/^[ ]{0,3}>/u.test(currentLine.content)) {
      const quoteStartIndex = lineIndex;
      const quoteLines: SourceLine[] = [];
      let scanIndex = lineIndex;
      while (scanIndex < lines.length && /^[ ]{0,3}>/u.test(lines[scanIndex]?.content ?? '')) {
        const candidateLine = lines[scanIndex];
        if (!candidateLine) break;
        quoteLines.push({ content: candidateLine.content.replace(/^[ ]{0,3}>[ ]?/u, ''), lineEnding: candidateLine.lineEnding });
        scanIndex += 1;
      }
      const afterBlockReserve = outerOverflowReserve + (hasRemainingSourceText(lines, scanIndex) ? 1 : 0);
      if (depth > MAX_MARKDOWN_DEPTH) {
        if (budget.nodeCount + 1 + afterBlockReserve > MAX_MARKDOWN_NODES) { budget.truncatedBySafetyLimit = true; appendOverflowFrom(quoteStartIndex); break; }
        lineIndex = scanIndex;
        blocks.push(...flattenOverflowLinesToParagraph(quoteLines, budget, afterBlockReserve));
      } else {
        if (!reserveNode(budget, afterBlockReserve + (hasRemainingSourceText(quoteLines, 0) ? 1 : 0))) { appendOverflowFrom(quoteStartIndex); break; }
        lineIndex = scanIndex;
        blocks.push({ type: 'blockquote', blocks: parseBlockSequence(quoteLines, depth + 1, budget, afterBlockReserve) });
      }
      continue;
    }

    // 5. Đường kẻ ngang.
    if (isHorizontalRuleLine(currentLine.content)) {
      if (!reserveNode(budget, outerOverflowReserve + (hasRemainingSourceText(lines, lineIndex + 1) ? 1 : 0))) { appendOverflowFrom(lineIndex); break; }
      blocks.push({ type: 'horizontal-rule' });
      lineIndex += 1;
      continue;
    }

    // 6. Danh sách lồng nhau có trần MAX_MARKDOWN_DEPTH.
    const firstListItem = matchListItemLine(currentLine.content);
    if (firstListItem) {
      const listStartIndex = lineIndex;
      if (depth > MAX_MARKDOWN_DEPTH) {
        const overflowLines: SourceLine[] = [];
        let scanIndex = lineIndex;
        while (scanIndex < lines.length) {
          const candidateLine = lines[scanIndex];
          if (!candidateLine || candidateLine.content.trim().length === 0) break;
          if (!matchListItemLine(candidateLine.content) && measureIndentation(candidateLine.content) <= firstListItem.indent) break;
          overflowLines.push(candidateLine);
          scanIndex += 1;
        }
        const afterBlockReserve = outerOverflowReserve + (hasRemainingSourceText(lines, scanIndex) ? 1 : 0);
        if (budget.nodeCount + 1 + afterBlockReserve > MAX_MARKDOWN_NODES) { budget.truncatedBySafetyLimit = true; appendOverflowFrom(listStartIndex); break; }
        lineIndex = scanIndex;
        blocks.push(...flattenOverflowLinesToParagraph(overflowLines, budget, afterBlockReserve));
        continue;
      }
      const listSavedNodeCount = budget.nodeCount;
      if (!reserveNode(budget, outerOverflowReserve + 1)) { appendOverflowFrom(listStartIndex); break; }
      const { indent: listIndent, ordered: listOrdered } = firstListItem;
      const items: MarkdownListItem[] = [];
      while (lineIndex < lines.length && !budget.truncatedBySafetyLimit) {
        const candidateLine = lines[lineIndex];
        const itemMatch = candidateLine ? matchListItemLine(candidateLine.content) : null;
        if (!itemMatch || itemMatch.indent !== listIndent || itemMatch.ordered !== listOrdered) break;
        let scanIndex = lineIndex + 1;
        const nestedLines: SourceLine[] = [];
        while (scanIndex < lines.length) {
          const nextLine = lines[scanIndex];
          if (!nextLine) break;
          const nextMatch = matchListItemLine(nextLine.content);
          if (nextLine.content.trim().length === 0) {
            const afterBlankMatch = lines[scanIndex + 1] ? matchListItemLine(lines[scanIndex + 1]?.content ?? '') : null;
            if (afterBlankMatch && afterBlankMatch.indent > listIndent) { nestedLines.push(nextLine); scanIndex += 1; continue; }
            break;
          }
          if (nextMatch) { if (nextMatch.indent > listIndent) { nestedLines.push(nextLine); scanIndex += 1; continue; } break; }
          if (measureIndentation(nextLine.content) > listIndent) { nestedLines.push({ content: nextLine.content.trimStart(), lineEnding: nextLine.lineEnding }); scanIndex += 1; continue; }
          break;
        }
        const hasNested = hasRemainingSourceText(nestedLines, 0);
        const nestedOuterReserve = outerOverflowReserve + (hasRemainingSourceText(lines, scanIndex) ? 1 : 0);
        const itemBaseReserve = nestedOuterReserve + (hasNested ? 1 : 0);
        if (!reserveNode(budget, itemBaseReserve + (itemMatch.text.length > 0 ? 1 : 0))) break;
        lineIndex = scanIndex;
        const itemChildren = parseInlineNodes(itemMatch.text, depth, budget, itemBaseReserve);
        let nestedBlocks: MarkdownBlock[] = [];
        if (hasNested) {
          nestedBlocks = depth + 1 > MAX_MARKDOWN_DEPTH
            ? flattenOverflowLinesToParagraph(nestedLines, budget, nestedOuterReserve)
            : parseBlockSequence(nestedLines, depth + 1, budget, nestedOuterReserve);
        }
        items.push({ children: itemChildren, nestedBlocks });
      }
      if (items.length === 0) { budget.nodeCount = listSavedNodeCount; appendOverflowFrom(listStartIndex); break; }
      blocks.push({ type: 'list', ordered: listOrdered, items });
      if (budget.truncatedBySafetyLimit && hasRemainingSourceText(lines, lineIndex)) { appendOverflowFrom(lineIndex); break; }
      continue;
    }

    // 7. Đoạn văn bản thông thường (giữ nguyên khoảng trắng đầu/cuối và dấu xuống dòng gốc khi stream).
    const paragraphLines: SourceLine[] = [currentLine];
    let scanIndex = lineIndex + 1;
    while (scanIndex < lines.length && !startsSpecialBlock(lines, scanIndex)) {
      const nextParagraphLine = lines[scanIndex];
      if (!nextParagraphLine) break;
      paragraphLines.push(nextParagraphLine);
      scanIndex += 1;
    }
    const isAtDocumentEnd = scanIndex >= lines.length;
    const paragraphText = paragraphLines.map((entry, entryIndex) =>
      entryIndex < paragraphLines.length - 1 || isAtDocumentEnd ? entry.content + entry.lineEnding : entry.content,
    ).join('');
    const afterBlockReserve = outerOverflowReserve + (hasRemainingSourceText(lines, scanIndex) ? 1 : 0);
    if (!reserveNode(budget, afterBlockReserve + (paragraphText.length > 0 ? 1 : 0))) { appendOverflowFrom(lineIndex); break; }
    lineIndex = scanIndex;
    blocks.push({ type: 'paragraph', children: parseInlineNodes(paragraphText, depth, budget, afterBlockReserve) });
  }
  return blocks;
}

/** Phân tích tài liệu Markdown thành danh sách khối AST kèm cờ giới hạn an toàn. */
export function parseMarkdownDocument(text: string): ParsedMarkdownDocument {
  if (!text) return { blocks: [], truncatedBySafetyLimit: false, nodeCount: 0 };
  const budget: ParseBudget = { nodeCount: 0, truncatedBySafetyLimit: false, remainingScanSteps: MAX_MARKDOWN_SCAN_STEPS };
  const blocks = parseBlockSequence(splitSourceLines(text), 1, budget, 0);
  return { blocks, truncatedBySafetyLimit: budget.truncatedBySafetyLimit, nodeCount: budget.nodeCount };
}

// --- Thành phần giao diện React ---

export interface MarkdownRendererProperties {
  text: string; onOpenFileLink?: (fileLink: MarkdownFileLink) => void; onCopyError?: (errorMessage: string) => void;
}

/** Tạo tiêu đề gợi ý hiển thị đường dẫn và dải dòng khi trỏ chuột lên thẻ tệp. */
function formatFileLinkTitle(fileLink: MarkdownFileLink): string {
  if (fileLink.startLine === null) return fileLink.filePath;
  if (fileLink.endLine !== null && fileLink.endLine !== fileLink.startLine) return `${fileLink.filePath} (L${fileLink.startLine}-L${fileLink.endLine})`;
  return `${fileLink.filePath} (L${fileLink.startLine})`;
}

/** Dựng các nút nội tuyến từ AST bằng thuần phần tử React. */
function renderInlineNodes(nodes: MarkdownInlineNode[], keyPrefix: string, onOpenFileLink?: (fileLink: MarkdownFileLink) => void): ReactNode {
  return nodes.map((node, nodeIndex) => {
    const nodeKey = `${keyPrefix}-inline-${nodeIndex}`;
    switch (node.type) {
      case 'text': return <Fragment key={nodeKey}>{node.value}</Fragment>;
      case 'strong': return <strong key={nodeKey}>{renderInlineNodes(node.children, nodeKey, onOpenFileLink)}</strong>;
      case 'emphasis': return <em key={nodeKey}>{renderInlineNodes(node.children, nodeKey, onOpenFileLink)}</em>;
      case 'strike': return <del key={nodeKey}>{renderInlineNodes(node.children, nodeKey, onOpenFileLink)}</del>;
      case 'code': {
        const className = node.statusTone ? `markdown-inline-code markdown-status-badge markdown-status-${node.statusTone}` : 'markdown-inline-code';
        return <code key={nodeKey} className={className}>{node.value}</code>;
      }
      case 'status': return <span key={nodeKey} className={`markdown-status-badge markdown-status-${node.tone}`}>{node.value}</span>;
      case 'file-link':
        return <button key={nodeKey} type="button" className="markdown-file-pill" data-testid="markdown-file-link"
          data-file-path={node.fileLink.filePath} data-start-line={node.fileLink.startLine ?? undefined}
          data-end-line={node.fileLink.endLine ?? undefined} title={formatFileLinkTitle(node.fileLink)}
          onClick={() => onOpenFileLink?.(node.fileLink)}>
          <span className="markdown-file-badge" aria-hidden="true">{node.fileLink.extensionBadge}</span>
          <span className="markdown-file-label">{node.fileLink.label}</span>
        </button>;
      case 'external-link':
        return <a key={nodeKey} href={node.href} target="_blank" {...{ [LINK_RELATIONSHIP_ATTRIBUTE]: 'noopener noreferrer' }} className="markdown-external-link">{node.label}</a>;
      case 'disabled-link': return <span key={nodeKey} className="markdown-disabled-link">{node.label}</span>;
    }
  });
}

/** Dựng tiêu đề đúng cấp độ h1..h4 tương ứng trong cây Markdown. */
function renderHeadingBlock(level: 1 | 2 | 3 | 4, blockKey: string, children: ReactNode): ReactNode {
  const className = `markdown-heading markdown-heading-${level}`;
  if (level === 1) return <h1 key={blockKey} className={className}>{children}</h1>;
  if (level === 2) return <h2 key={blockKey} className={className}>{children}</h2>;
  if (level === 3) return <h3 key={blockKey} className={className}>{children}</h3>;
  return <h4 key={blockKey} className={className}>{children}</h4>;
}

/** Hiển thị văn bản Markdown thành giao diện đọc rõ ràng, chống XSS và không dùng HTML thô. */
export function MarkdownRenderer({ text, onOpenFileLink, onCopyError }: MarkdownRendererProperties) {
  const parsedDocument = useMemo(() => parseMarkdownDocument(text), [text]);
  const [copiedCodeKey, setCopiedCodeKey] = useState('');
  const copyFeedbackTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (copyFeedbackTimer.current !== undefined) window.clearTimeout(copyFeedbackTimer.current); }, []);

  /** Sao chép nội dung bên trong khối mã vào clipboard và báo lỗi nếu trình duyệt từ chối. */
  function copyCodeSnippet(code: string, blockKey: string) {
    if (!navigator.clipboard) { onCopyError?.('Không sao chép được mã.'); return; }
    void navigator.clipboard.writeText(code).then(() => {
      onCopyError?.('');
      setCopiedCodeKey(blockKey);
      if (copyFeedbackTimer.current !== undefined) window.clearTimeout(copyFeedbackTimer.current);
      copyFeedbackTimer.current = window.setTimeout(() => setCopiedCodeKey(''), 1500);
    }, () => onCopyError?.('Không sao chép được mã.'));
  }

  /** Dựng đệ quy từng khối AST thành phần tử React. */
  function renderBlocks(blocks: MarkdownBlock[], keyPrefix: string): ReactNode {
    return blocks.map((block, blockIndex) => {
      const blockKey = `${keyPrefix}-block-${blockIndex}`;
      switch (block.type) {
        case 'heading': return renderHeadingBlock(block.level, blockKey, renderInlineNodes(block.children, blockKey, onOpenFileLink));
        case 'paragraph': return <p key={blockKey} className="markdown-paragraph">{renderInlineNodes(block.children, blockKey, onOpenFileLink)}</p>;
        case 'code-block':
          return <div key={blockKey} className="markdown-code-block chat-code">
            <div className="markdown-code-header">
              <span className="markdown-code-language">{block.language || 'text'}</span>
              <button type="button" data-testid="copy-chat-code" aria-label="Sao chép mã"
                data-copied={copiedCodeKey === blockKey ? 'true' : undefined}
                className="copy-code compact-button" onClick={() => copyCodeSnippet(block.code, blockKey)} />
            </div>
            <pre className="markdown-code-pre"><code>{block.code}</code></pre>
          </div>;
        case 'blockquote': return <blockquote key={blockKey} className="markdown-blockquote">{renderBlocks(block.blocks, blockKey)}</blockquote>;
        case 'list': {
          const listChildren = block.items.map((item, itemIndex) => {
            const itemKey = `${blockKey}-item-${itemIndex}`;
            return <li key={itemKey} className="markdown-list-item">
              <span>{renderInlineNodes(item.children, itemKey, onOpenFileLink)}</span>
              {item.nestedBlocks.length > 0 && renderBlocks(item.nestedBlocks, `${itemKey}-nested`)}
            </li>;
          });
          return block.ordered
            ? <ol key={blockKey} className="markdown-list markdown-list-ordered">{listChildren}</ol>
            : <ul key={blockKey} className="markdown-list markdown-list-unordered">{listChildren}</ul>;
        }
        case 'table':
          return <div key={blockKey} className="table-scroll markdown-table-wrap"><table className="markdown-table">
            <thead><tr>{block.headers.map((headerCells, columnIndex) => (
              <th key={`${blockKey}-header-${columnIndex}`}>{renderInlineNodes(headerCells, `${blockKey}-header-${columnIndex}`, onOpenFileLink)}</th>
            ))}</tr></thead>
            <tbody>{block.rows.map((row, rowIndex) => (
              <tr key={`${blockKey}-row-${rowIndex}`}>{row.map((cell, columnIndex) => (
                <td key={`${blockKey}-cell-${rowIndex}-${columnIndex}`}>{renderInlineNodes(cell, `${blockKey}-cell-${rowIndex}-${columnIndex}`, onOpenFileLink)}</td>
              ))}</tr>
            ))}</tbody>
          </table></div>;
        case 'horizontal-rule': return <hr key={blockKey} className="markdown-rule" />;
        case 'plain-overflow': return <pre key={blockKey} className="markdown-plain-overflow">{block.text}</pre>;
      }
    });
  }
  return <div className="markdown-body">{renderBlocks(parsedDocument.blocks, 'root')}</div>;
}
