/** Tìm vi phạm JSCC trong cây mã Harness, kể cả khi nhánh ảo chỉ chứa phần ứng viên. */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import filePath from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HARNESS_SRC = 'Tools/AgentHarness/src';
const JAVASCRIPT_FILE = /\.(?:mjs|js)$/u;
const BROWSER_ASSET = /\.(?:js|html|css)$/u;
const REVIEW_LINE_COUNT = 800;
const RAW_HTML_MEMBERS = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML']);
const CONTROL_HEADS = new Set(['if', 'while', 'for', 'with', 'switch', 'catch']);
const BEFORE_EXPRESSION = new Set([
  'await', 'case', 'delete', 'do', 'else', 'extends', 'in', 'instanceof', 'new',
  'return', 'throw', 'typeof', 'void', 'yield',
]);
const CLOSING_DELIMITER = { '(': ')', '[': ']', '{': '}' };

/** Trả true nếu đường dẫn trỏ đến tệp hiện có, còn thư mục cha thiếu thì trả false. */
function isFile(file) {
  try {
    return statSync(file, { throwIfNoEntry: false })?.isFile() === true;
  } catch (error) {
    if (error.code === 'ENOTDIR') return false;
    throw error;
  }
}

/** Tìm gốc kho thật phía sau nhánh ảo, giữ nguyên rootDir nếu không tìm thấy. */
function baselineRoot(rootDir) {
  if (!isFile(filePath.join(rootDir, 'BRANCH_MANIFEST.json'))) return rootDir;
  for (let dir = filePath.dirname(rootDir); dir !== filePath.dirname(dir); dir = filePath.dirname(dir)) {
    if (filePath.basename(dir) === 'branches' && filePath.basename(filePath.dirname(dir)) === 'agents') {
      const repo = filePath.dirname(filePath.dirname(dir));
      if (isFile(filePath.join(repo, HARNESS_SRC, 'server.mjs'))) return repo;
      break;
    }
  }
  return rootDir;
}

/** Ghép danh sách mã nền với tệp trong nhánh ảo theo cùng đường dẫn.
 * @param {string} rootDir Gốc kho hoặc gốc nhánh cần quét.
 * @returns {{baseline: string, files: Map<string, string>}} Gốc mã nền và các tệp hiện hành.
 */
function sourceFiles(rootDir) {
  const files = new Map();
  /** Thêm mọi tệp trong thư mục vào Map bằng đường dẫn tương đối. */
  function visit(dir, prefix = '') {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + entry.name;
      const absolute = filePath.join(dir, entry.name);
      if (entry.isDirectory()) visit(absolute, name + '/');
      if (entry.isFile()) files.set(name, absolute);
    }
  }

  // Nhánh ảo chỉ chứa các tệp được cấp quyền. Tệp ứng viên phủ lên mã nền theo đúng đường dẫn tích hợp.
  const baseline = baselineRoot(rootDir);
  if (baseline !== rootDir) visit(filePath.join(baseline, HARNESS_SRC));
  visit(filePath.join(rootDir, HARNESS_SRC));
  return { baseline, files };
}

/** Giải mã escape trong chuỗi mã để bộ quét so sánh đúng giá trị import. */
function decodeString(raw) {
  const escapes = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', 0: '\0' };
  return raw.replace(/\\(?:u\{[\da-f]+\}|u[\da-f]{4}|x[\da-f]{2}|\r\n|[\s\S])/giu, escape => {
    const value = escape.slice(1);
    if (/^[\r\n\u2028\u2029]/u.test(value)) return '';
    if (value.length === 1) return escapes[value] ?? value;
    const code = Number.parseInt(value.slice(value[1] === '{' ? 2 : 1), 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : value;
  });
}

/** Tìm dấu gạch chéo đóng của regex, bỏ qua dấu nằm trong escape hoặc lớp ký tự. */
function regexEnd(source, start) {
  let inClass = false;
  for (let offset = start + 1; offset < source.length; offset++) {
    const char = source[offset];
    if (/[\r\n\u2028\u2029]/u.test(char)) break;
    if (char === '\\') {
      offset++;
      continue;
    }
    if (char === '[') inClass = true;
    if (char === ']') inClass = false;
    if (char === '/' && !inClass) {
      while (/[\p{ID_Continue}$]/u.test(source[offset + 1] ?? '')) offset++;
      return offset + 1;
    }
  }
  return start;
}

/** Tách mã thành các luồng token để kiểm cú pháp tĩnh mà không chạy mã nguồn.
 * @param {string} source Nội dung JavaScript cần quét.
 * @returns {Array<Array<object>>} Các luồng token, gồm luồng riêng cho phần nội suy template.
 */
function findTokens(source) {
  const word = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/uy;
  const number = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:[\d_]+(?:\.[\d_]*)?|\.[\d_]+)(?:[eE][+-]?[\d_]+)?)n?/y;
  const trivia = /(?:[\s]+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$))+/y;
  const tokenStreams = [];
  let offset = 0;
  let line = 1;

  /** Cập nhật vị trí đọc và số dòng sau khi tiêu thụ một đoạn mã. */
  function advance(end) {
    line += source.slice(offset, end).match(/\r\n|[\r\n\u2028\u2029]/gu)?.length ?? 0;
    offset = end;
  }

  /** Thử biểu thức chính quy tại vị trí đọc hiện tại. */
  function matchAt(pattern) {
    pattern.lastIndex = offset;
    return pattern.exec(source)?.[0];
  }

  /** Bỏ phần chữ của template và tách riêng các biểu thức nội suy để quét. */
  function skipTemplate() {
    advance(offset + 1);
    while (offset < source.length) {
      if (source[offset] === '`') {
        advance(offset + 1);
        return;
      }
      if (source[offset] === '\\') {
        advance(Math.min(source.length, offset + (source.startsWith('\r\n', offset + 1) ? 3 : 2)));
        continue;
      }
      // Nội suy có mã thực thi. Giữ luồng token riêng để dấu ngoặc và import của mỗi biểu thức được xét đúng ngữ cảnh.
      if (source.startsWith('$' + '{', offset)) {
        advance(offset + 2);
        readTokens(true);
        continue;
      }
      advance(offset + (source.startsWith('\r\n', offset) ? 2 : 1));
    }
  }

  /** Đọc một token tại offset hiện tại, phân biệt chuỗi, regex, từ và dấu câu. */
  function readToken(canStartRegex) {
    const start = offset;
    const tokenLine = line;
    const char = source[offset];
    if (char === '`') {
      skipTemplate();
      return { kind: 'literal', line: tokenLine };
    }
    if (char === "'" || char === '"') {
      let end = offset + 1;
      while (end < source.length && source[end] !== char) {
        end += source[end] === '\\' ? 2 : 1;
      }
      advance(Math.min(end + 1, source.length));
      return { kind: 'string', value: decodeString(source.slice(start + 1, end)), line: tokenLine };
    }
    if (char === '/' && canStartRegex) {
      const end = regexEnd(source, offset);
      if (end > offset) {
        advance(end);
        return { kind: 'literal', line: tokenLine };
      }
    }
    const identifier = matchAt(word);
    if (identifier) {
      advance(offset + identifier.length);
      return { kind: 'word', value: identifier, line: tokenLine };
    }
    const digits = matchAt(number);
    if (digits) {
      advance(offset + digits.length);
      return { kind: 'literal', line: tokenLine };
    }
    // Dấu nhiều ký tự được lưu thành một token để bước sau phân biệt `?.`, `=>` và dấu đơn.
    const pair = source.slice(offset, offset + 2);
    let punctuation = char;
    if (source.startsWith('...', offset)) {
      punctuation = '...';
    } else if (['?.', '=>', '++', '--', '??'].includes(pair)) {
      punctuation = pair;
    }
    advance(offset + punctuation.length);
    return { kind: 'punct', value: punctuation, line: tokenLine };
  }

  /** Đọc một luồng token và ghi nhận nhóm ngoặc, khối lệnh cùng ngữ cảnh template. */
  function readTokens(inTemplate = false) {
    const tokens = [];
    tokenStreams.push(tokens);
    const groups = [];
    const pendingClasses = [];
    let canStartRegex = true;
    let statementStart = !inTemplate;

    while (offset < source.length) {
      const ignored = matchAt(trivia);
      if (ignored) {
        advance(offset + ignored.length);
        continue;
      }
      if (inTemplate && !groups.length && source[offset] === '}') {
        advance(offset + 1);
        break;
      }

      const before = tokens.at(-1);
      const prior = tokens.at(-2);
      const afterJump = before?.line < line && before.kind === 'word' && !before.member &&
        (['break', 'continue', 'debugger', 'return'].includes(before.value) ||
          (prior?.kind === 'word' && !prior.member && prior.line === before.line &&
            ['break', 'continue'].includes(prior.value)));
      const token = readToken(canStartRegex || afterJump);
      const value = token.value;
      const parent = groups.at(-1);
      if (token.kind === 'punct' && Object.hasOwn(CLOSING_DELIMITER, value)) {
        const control = value === '(' && before?.kind === 'word' && !before.member &&
          (CONTROL_HEADS.has(before.value) || (before.value === 'await' && tokens.at(-2)?.value === 'for'));
        const forHead = control && (before.value === 'for' || before.value === 'await');
        const classHead = value === '{' && pendingClasses.at(-1)?.depth === groups.length
          ? pendingClasses.pop() : undefined;
        const blockAfterNewline = value === '{' && (!parent || parent.block) &&
          (afterJump || (!canStartRegex && before?.line < token.line));
        const staticBlock = parent?.classBody && isToken(before, 'word', 'static');
        const block = value === '{' && Boolean(classHead || statementStart || blockAfterNewline || staticBlock ||
          before?.value === ')' || before?.value === '=>' ||
          (before?.kind === 'word' && ['try', 'finally', 'else', 'do', 'catch'].includes(before.value)));
        const startsStatementAfterClose = block && before?.value !== '=>' &&
          (classHead?.declaration ?? before?.routine?.declaration ??
            (blockAfterNewline || before?.value !== ')' || before.control));
        groups.push({ token, control, forHead, block, startsStatementAfterClose,
          object: value === '{' && !block,
          classBody: Boolean(classHead),
          switchHead: control && before.value === 'switch',
          switchBody: block && before?.switchHead,
          routine: value === '(' ? before?.routine : undefined });
        canStartRegex = true;
        statementStart = block;
      } else if (token.kind === 'punct' && parent && value === CLOSING_DELIMITER[parent.token.value]) {
        groups.pop();
        parent.token.close = tokens.length;
        token.control = parent.control;
        token.switchHead = parent.switchHead;
        token.routine = parent.routine;
        statementStart = Boolean(parent.control || parent.startsStatementAfterClose);
        canStartRegex = statementStart;
      } else if (token.kind === 'word') {
        token.member = before?.kind === 'punct' && ['.', '?.'].includes(before.value);
        if (value === 'shell') {
          token.objectProperty = parent?.object && before?.kind === 'punct' && ['{', ','].includes(before.value);
        }
        if (parent?.switchBody && !token.member && (value === 'case' || value === 'default')) {
          parent.caseConditionals = 0;
        }
        token.declarationStart = statementStart || ['export', 'default'].includes(before?.value) ||
          (before?.line < token.line && !canStartRegex);
        if (!token.member && value === 'class' && !/^\s*[:(]/u.test(source.slice(offset))) {
          pendingClasses.push({ depth: groups.length, declaration: token.declarationStart });
        } else if (!token.member && value === 'function') {
          token.routine = { declaration: token.declarationStart || (before?.value === 'async' && before.declarationStart) };
        } else if (before?.routine && (before.value === 'function' || before.value === '*')) {
          token.routine = before.routine;
        }
        canStartRegex = !token.member && (BEFORE_EXPRESSION.has(value) || (value === 'of' && parent?.forHead));
        statementStart = !token.member && ['else', 'do'].includes(value);
      } else {
        if (value === '*' && before?.value === 'function') token.routine = before.routine;
        // Dấu hai chấm kết thúc nhãn case mở đầu một statement. Dấu hai chấm của biểu thức ba ngôi thì không.
        let startsCaseBody = false;
        if (token.kind === 'punct' && parent?.caseConditionals !== undefined) {
          if (value === '?') parent.caseConditionals++;
          if (value === ':') {
            startsCaseBody = parent.caseConditionals === 0;
            parent.caseConditionals = startsCaseBody ? undefined : parent.caseConditionals - 1;
          }
        }
        statementStart = token.kind === 'punct' && (!parent || parent.block) &&
          (value === ';' || startsCaseBody || (value === ':' && before?.kind === 'word' && before.declarationStart));
        canStartRegex = token.kind === 'punct' && ![')', ']', '}', '.', '?.', '++', '--'].includes(value);
      }
      tokens.push(token);
    }
  }

  if (source.startsWith('#!')) {
    const end = source.search(/[\r\n\u2028\u2029]/u);
    advance(end === -1 ? source.length : end);
  }
  readTokens();
  return tokenStreams;
}

/** So khớp token theo loại và giá trị để các bước kiểm tra đọc gọn hơn. */
function isToken(token, kind, value) {
  return token?.kind === kind && token.value === value;
}

/** Lấy các chuỗi đường dẫn từ import và export, gồm cả import động.
 * @param {Array<object>} tokens Các token của một luồng mã.
 * @returns {Array<object>} Token chuỗi chứa đường dẫn được import hoặc export.
 */
function importSpecifiers(tokens) {
  const specifiers = [];
  for (const [index, token] of tokens.entries()) {
    if (token.member || token.kind !== 'word' || !['import', 'export'].includes(token.value)) continue;
    const next = tokens[index + 1];
    const isImport = token.value === 'import';
    if (isImport && isToken(next, 'punct', '(')) {
      const argument = tokens[index + 2];
      const separator = tokens[index + 3];
      if (argument?.kind === 'string' && separator?.kind === 'punct' && [')', ','].includes(separator.value)) {
        specifiers.push(argument);
      }
      continue;
    }
    if (isImport && next?.kind === 'string') {
      specifiers.push(next);
      continue;
    }

    let cursor = index + 1;
    if (isImport && tokens[cursor]?.kind === 'word') {
      cursor++;
      if (isToken(tokens[cursor], 'punct', ',')) cursor++;
    }
    if (isToken(tokens[cursor], 'punct', '{') && tokens[cursor].close !== undefined) {
      cursor = tokens[cursor].close + 1;
    } else if (isToken(tokens[cursor], 'punct', '*')) {
      cursor++;
      if (isToken(tokens[cursor], 'word', 'as')) cursor += 2;
    } else if (!isImport) {
      continue;
    }
    if (isToken(tokens[cursor], 'word', 'from') && tokens[cursor + 1]?.kind === 'string') {
      specifiers.push(tokens[cursor + 1]);
    }
  }
  return specifiers;
}

/** Đổi dấu phân cách đường dẫn sang dấu gạch chéo để so sánh trên mọi hệ điều hành. */
function slashPath(file) {
  return file.split(filePath.sep).join('/');
}

/** Cho biết tệp thuộc thư mục chạy trong trình duyệt. */
function isBrowser(file) {
  return /^(?:views|controllers\/browser|public)\//u.test(file);
}

/** Cho biết đường dẫn thuộc mã chỉ được chạy phía máy chủ. */
function isServerOnly(file) {
  return /^(?:(?:models|core|db)(?:\/|$)|server\.mjs$|controllers\/(?:http|hypertext_transfer_protocol_controller|remote_access)\.mjs$)/u.test(file);
}

/** Báo import hỏng hoặc import làm sai ranh giới giữa trình duyệt và máy chủ.
 * @param {Array} tokens Token của tệp đang quét.
 * @param {string} file Đường dẫn tệp tính từ thư mục mã Harness.
 * @param {string} rootDir Gốc mã ứng viên.
 * @param {string} baseline Gốc mã nền dùng cho nhánh ảo.
 * @param {Function} report Hàm ghi vị trí và nội dung lỗi.
 */
function checkImports(tokens, file, rootDir, baseline, report) {
  const sourceRoot = filePath.join(rootDir, HARNESS_SRC);
  for (const { value, line } of importSpecifiers(tokens)) {
    let target = value;
    if (/^\.\.?\//u.test(value)) {
      let relative;
      try {
        const absolute = fileURLToPath(new URL(value, pathToFileURL(filePath.join(sourceRoot, file))));
        relative = filePath.relative(sourceRoot, absolute);
      } catch {
        report(line, 'JSCC-IMPORT-BROKEN', 'Đường dẫn import tương đối không hợp lệ: ' + value);
        continue;
      }
      target = slashPath(relative);
      if (!isFile(filePath.resolve(sourceRoot, relative)) &&
          (baseline === rootDir || !isFile(filePath.resolve(baseline, HARNESS_SRC, relative)))) {
        report(line, 'JSCC-IMPORT-BROKEN', 'Không tìm thấy tệp import tương đối: ' + value);
      }
    } else if (target.startsWith('/')) {
      target = filePath.posix.normalize(target.split(/[?#]/u, 1)[0]).slice(1);
    }
    if (process.platform === 'win32') target = target.toLowerCase();
    if (isBrowser(file) && (value.startsWith('node:') || isServerOnly(target))) {
      report(line, 'JSCC-LAYER-BROWSER', 'Mã trình duyệt import mã phía server: ' + value);
    }
    if (file.startsWith('models/') && /^(?:views|controllers|public)\//u.test(target)) {
      report(line, 'JSCC-LAYER-MODEL', 'Model import view hoặc controller: ' + value);
    }
  }
}

/** Báo dùng HTML thô trong giao diện hoặc bật shell khi tạo tiến trình. */
function checkCode(tokens, file, report) {
  for (const [index, token] of tokens.entries()) {
    if (token.kind !== 'word') continue;
    if (isBrowser(file) && token.member && RAW_HTML_MEMBERS.has(token.value)) {
      report(token.line, 'JSCC-NO-RAW-HTML', 'Dùng API chèn HTML thô: ' + token.value);
    }
    if (token.objectProperty && isToken(tokens[index + 1], 'punct', ':') &&
        isToken(tokens[index + 2], 'word', 'true')) {
      report(token.line, 'JSCC-NO-SHELL-TRUE', 'Dùng shell: true khi tạo tiến trình.');
    }
  }
}

/** Kiểm bảng staticFiles và trả các tài nguyên được phép phục vụ.
 * @param {Array} tokens Token của tệp khai báo controller.
 * @param {Function} report Hàm ghi lỗi tại dòng phát hiện.
 * @returns {Set|null} Đường dẫn tài nguyên hợp lệ, hoặc null nếu không có khai báo.
 */
function inspectStaticFiles(tokens, report) {
  const declaration = tokens.findIndex((token, index) => isToken(token, 'word', 'staticFiles') &&
    tokens[index - 1]?.kind === 'word' && ['const', 'let', 'var'].includes(tokens[index - 1].value) &&
    isToken(tokens[index + 1], 'punct', '='));
  const start = declaration + 5;
  const table = tokens[start];
  if (declaration < 0) return null;
  /** Báo bảng staticFiles sai định dạng tại dòng khai báo liên quan. */
  const invalidTable = line => report(line, 'JSCC-STATIC-ALLOWLIST',
    'Khai báo staticFiles bằng Map với các cặp URL và đích tệp literal.');
  const mapCall = tokens[start - 1];
  if (!isToken(tokens[start - 3], 'word', 'new') || !isToken(tokens[start - 2], 'word', 'Map') ||
      !isToken(mapCall, 'punct', '(') || !isToken(table, 'punct', '[') ||
      !(mapCall.close === table.close + 1 ||
        (mapCall.close === table.close + 2 && isToken(tokens[table.close + 1], 'punct', ',')))) {
    invalidTable(tokens[declaration].line);
    return new Set();
  }

  const listed = new Set();
  for (let cursor = start + 1; cursor < table.close;) {
    const entry = tokens[cursor];
    const url = tokens[cursor + 1];
    const pair = tokens[cursor + 3];
    const target = isToken(pair, 'punct', '[') ? tokens[cursor + 4] : pair;
    const targetEnd = isToken(pair, 'punct', '[') ? pair.close : cursor + 3;
    if (!isToken(entry, 'punct', '[') || entry.close === undefined || url?.kind !== 'string' ||
        !isToken(tokens[cursor + 2], 'punct', ',') || target?.kind !== 'string' ||
        ![',', ']'].some(value => isToken(tokens[cursor + (target === pair ? 4 : 5)], 'punct', value)) ||
        !(targetEnd === entry.close - 1 ||
          (targetEnd === entry.close - 2 && isToken(tokens[targetEnd + 1], 'punct', ',')))) {
      invalidTable(entry.line);
      break;
    }

    const targetPath = target.value.replaceAll('\\', '/');
    const asset = targetPath.replace(/^(?:\.\/)*\/?(?:src\/)?/u, '');
    const route = url.value.replaceAll('\\', '/');
    const hasParent = [route, asset].some(item => item.split('/').some(part => /^(?:\.|%2e){2}$/iu.test(part)));
    const normalized = filePath.posix.normalize(asset);
    if (hasParent || /^(?:[a-z]:|\/\/)/iu.test(targetPath) ||
        isServerOnly(process.platform === 'win32' ? normalized.toLowerCase() : normalized)) {
      report(target.line, 'JSCC-STATIC-ALLOWLIST', 'Đích static bị cấm: ' + url.value + ' → ' + target.value);
    } else {
      listed.add(normalized);
    }

    cursor = entry.close + 1;
    if (isToken(tokens[cursor], 'punct', ',')) cursor++;
  }
  return listed;
}

/** Đối chiếu tệp giao diện với danh sách staticFiles và báo tệp còn thiếu.
 * @param {Map<string, string>} files Các tệp Harness theo đường dẫn tương đối.
 * @param {string} controller Tệp máy chủ đang khai báo staticFiles.
 * @param {Array<object>} tokens Token của controller.
 * @param {Function} addBlocker Hàm ghi lỗi chặn theo tệp và dòng.
 */
function checkStaticFiles(files, controller, tokens, addBlocker) {
  const assets = [...files.keys()].filter(file => /^(?:views|controllers\/browser)\//u.test(file)).sort();
  const requiresAllowlist = assets.some(file => BROWSER_ASSET.test(file));
  if (!requiresAllowlist && !tokens.some(token => isToken(token, 'word', 'staticFiles'))) return;
  const listed = inspectStaticFiles(tokens, (line, rule, message) => addBlocker(controller, line, rule, message));
  if (!requiresAllowlist) return;
  if (!listed) {
    addBlocker(controller, 1, 'JSCC-STATIC-ALLOWLIST', 'Thiếu bảng staticFiles.');
    return;
  }
  for (const asset of assets) {
    if (!listed.has(asset)) addBlocker(asset, 1, 'JSCC-STATIC-ALLOWLIST', 'Tệp chưa được khai báo trong staticFiles.');
  }
}

/**
 * Quét mã Harness và tổng hợp tệp, blocker cùng góp ý.
 * @param {object} options Gốc `rootDir` và cờ `checkSyntax` (mặc định bật).
 * @returns {object} Báo cáo tệp quét, lỗi chặn, góp ý và cờ `ok` (true khi không có lỗi chặn).
 */
export function scanJsRules({ rootDir = process.cwd(), checkSyntax = true } = {}) {
  rootDir = filePath.resolve(rootDir);
  const { files, baseline } = sourceFiles(rootDir);
  const blockers = [];
  const advisories = [];
  const scannedFiles = [];
  // Một cây cũ được truyền qua --root có thể đặt danh sách tài nguyên tại controller HTTP hoặc ngay trong server.
  const controllerCandidates = ['controllers/hypertext_transfer_protocol_controller.mjs', 'controllers/http.mjs', 'server.mjs'];
  const controller = controllerCandidates.find((file) => files.has(file)) ?? 'server.mjs';
  let controllerTokens = [];
  /** Lưu lỗi kèm đường dẫn đầy đủ tính từ thư mục mã Harness. */
  const addBlocker = (file, line, rule, message) =>
    blockers.push({ file: HARNESS_SRC + '/' + file, line, rule, message });

  for (const file of [...files.keys()].filter(file => JAVASCRIPT_FILE.test(file)).sort()) {
    const absolute = files.get(file);
    scannedFiles.push(HARNESS_SRC + '/' + file);
    if (checkSyntax) {
      const result = spawnSync(process.execPath, ['--check', absolute], { shell: false, encoding: 'utf8' });
      if (result.status !== 0) {
        const lines = (result.stderr ?? '').split(/\r?\n/u);
        const line = Number(lines[0]?.match(/:(\d+)$/u)?.[1] ?? 1);
        const message = lines.find(text => text.startsWith('SyntaxError:')) ?? result.error?.message ??
          'node --check không thành công (' + (result.signal ?? result.status) + ').';
        addBlocker(file, line, 'JSCC-SYNTAX', message);
        continue;
      }
    }
    const source = readFileSync(absolute, 'utf8');
    const tokenStreams = findTokens(source);
    const lineCount = source.split(/\r\n|[\r\n\u2028\u2029]/u).length - Number(/[\r\n\u2028\u2029]$/u.test(source));
    if (lineCount > REVIEW_LINE_COUNT) {
      advisories.push({ file: HARNESS_SRC + '/' + file, line: 1, rule: 'JSCC-FILE-LENGTH',
        message: 'Tệp có ' + lineCount + ' dòng, xem lại trách nhiệm của module.' });
    }
    /** Gắn tên tệp hiện tại vào lỗi do các bước kiểm tra báo ra. */
    const report = (line, rule, message) => addBlocker(file, line, rule, message);
    for (const tokens of tokenStreams) {
      checkImports(tokens, file, rootDir, baseline, report);
      checkCode(tokens, file, report);
    }
    if (file === controller) controllerTokens = tokenStreams[0];
  }
  checkStaticFiles(files, controller, controllerTokens, addBlocker);
  return { ok: blockers.length === 0, rootDir, scannedFiles, blockers, advisories };
}

/** Đọc tùy chọn CLI, in lỗi và góp ý rồi trả mã thoát theo kết quả quét.
 * @param {string[]} args Đối số sau tên script.
 * @returns {number} 0 khi quét xong và không có lỗi chặn. Trả 1 khi sai đối số hoặc có lỗi chặn.
 */
function runCli(args) {
  if (args.length && (args.length !== 2 || args[0] !== '--root' || !args[1])) {
    console.error('Cách dùng: node Tools/AIControlPlane/scan_javascript_rules.mjs [--root <dir>]');
    return 1;
  }
  const { ok, scannedFiles, blockers, advisories } = scanJsRules({ rootDir: args[1] });
  for (const { file, line, rule, message } of blockers) console.error(file + ':' + line + ' | ' + rule + ' | ' + message);
  for (const { file, line, rule, message } of advisories) console.log(file + ':' + line + ' | ' + rule + ' | ' + message);
  console.log('Đã quét ' + scannedFiles.length + ' tệp · ' + blockers.length + ' blocker · ' + advisories.length + ' advisory.');
  return ok ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(filePath.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = runCli(process.argv.slice(2));
}
