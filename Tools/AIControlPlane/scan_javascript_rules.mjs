/** Tìm vi phạm JSCC và BR-026 (cấm viết tắt) trên toàn cây JavaScript Harness, kể cả nhánh ảo. */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import filePath from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const typeScriptScanner = await import('./scan_typescript_declarations.mjs')
  .catch((error) => ({ loadError: error }));

const HARNESS_SRC = 'Tools/AgentHarness/src';
const FRONTEND_ROOT = 'Tools/AgentHarness/frontend';
const FRONTEND_SOURCE_FILE = /\.(?:tsx?|mjs|js)$/u;
const EXTRA_JAVASCRIPT_ROOTS = [
  'Tools/AgentHarness/scripts',
  'Tools/AgentHarness/test',
  'Tools/AIControlPlane',
  '.agents/skills',
];
const LEGACY_ABBREVIATION_BASELINE_RELATIVE_PATH = 'Tools/AIControlPlane/br026_legacy_baseline.json';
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
const FORBIDDEN_ABBREVIATION_SEGMENTS = new Set([
  'fs', 'os', 'http', 'https', 'cp', 'db', 'cfg', 'ctx', 'req', 'res', 'resp',
  'msg', 'err', 'fn', 'cb', 'tmp', 'temp', 'dir', 'dirs', 'src', 'dst', 'dest',
  'rel', 'abs', 'str', 'num', 'arr', 'obj', 'val', 'idx', 'len', 'cnt', 'buf',
  'fd', 'env', 'arg', 'args', 'opt', 'opts', 'param', 'params', 'prop', 'props',
  'elem', 'btn', 'prev', 'curr', 'cur', 'pct', 'sec', 'secs', 'ts', 'cred',
  'creds', 'tok', 'jwt', 'auth', 'repo', 'rev', 'pkg', 'cmd', 'exe', 'ws',
  'info', 'spec', 'init',
]);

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
  return /^(?:views|controllers\/browser|public|\.\.\/frontend\/src)\//u.test(file);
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
  inspectImportSpecifiers(importSpecifiers(tokens), file, rootDir, baseline, report);
}

/** Dùng cùng quy tắc phân tầng cho import tìm thấy bằng token JavaScript hoặc AST TypeScript. */
function inspectImportSpecifiers(specifiers, file, repositoryRootDirectory, baseline, report, resolveFrontend = false) {
  const sourceRoot = filePath.join(repositoryRootDirectory, HARNESS_SRC);
  for (const { value, line } of specifiers) {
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
      const candidates = [relative];
      if (resolveFrontend) {
        // Vite chấp nhận import bỏ phần mở rộng hoặc chỉ đến thư mục chứa index.
        for (const extension of ['.ts', '.tsx', '.js', '.mjs', '.json', '.css']) {
          candidates.push(relative + extension, filePath.join(relative, 'index' + extension));
        }
        if (/\.m?js$/u.test(relative)) {
          candidates.push(relative.replace(/\.m?js$/u, '.ts'), relative.replace(/\.m?js$/u, '.tsx'));
        }
      }
      if (!candidates.some((candidate) => isFile(filePath.resolve(sourceRoot, candidate)) ||
          (baseline !== repositoryRootDirectory && isFile(filePath.resolve(baseline, HARNESS_SRC, candidate))))) {
        report(line, 'JSCC-IMPORT-BROKEN', 'Không tìm thấy tệp import tương đối: ' + value);
      }
    } else if (target.startsWith('/')) {
      target = filePath.posix.normalize(target.split(/[?#]/u, 1)[0]).slice(1);
    }
    if (process.platform === 'win32') target = target.toLowerCase();
    if (isBrowser(file) && (value.startsWith('node:') || isServerOnly(target) ||
        (resolveFrontend && isBuiltin(value)))) {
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

/** Thu thập mọi tệp JavaScript bổ sung trên toàn kho (scripts, test, AIControlPlane, .agents/skills). */
function extraJavaScriptFiles(repositoryRootDirectory, baseline) {
  const extraFiles = new Map();
  /** Duyệt đệ quy từng gốc thư mục mã nguồn và bỏ qua node_modules. */
  function visitDirectory(directoryPath, relativePrefix) {
    if (!existsSync(directoryPath)) return;
    for (const entry of readdirSync(directoryPath, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const relativeFile = relativePrefix + '/' + entry.name;
      const absolutePath = filePath.join(directoryPath, entry.name);
      if (entry.isDirectory()) {
        visitDirectory(absolutePath, relativeFile);
      } else if (entry.isFile() && JAVASCRIPT_FILE.test(entry.name)) {
        extraFiles.set(relativeFile, absolutePath);
      }
    }
  }

  for (const relativeRoot of EXTRA_JAVASCRIPT_ROOTS) {
    if (baseline !== repositoryRootDirectory) visitDirectory(filePath.join(baseline, relativeRoot), relativeRoot);
    visitDirectory(filePath.join(repositoryRootDirectory, relativeRoot), relativeRoot);
  }
  return extraFiles;
}

/** Thu tệp nguồn frontend và cấu hình Vite, ưu tiên ứng viên ở mỗi đường dẫn. */
function frontendSourceFiles(repositoryRootDirectory, baseline) {
  const files = new Map();
  /** Duyệt tệp nguồn, bỏ qua hai thư mục build và dependency trước khi đi sâu. */
  function visit(directoryPath, relativePrefix) {
    if (!existsSync(directoryPath)) return;
    for (const entry of readdirSync(directoryPath, { withFileTypes: true })) {
      if (entry.name === 'dist' || entry.name === 'node_modules') continue;
      const relativeFile = relativePrefix + '/' + entry.name;
      const absolutePath = filePath.join(directoryPath, entry.name);
      if (entry.isDirectory()) visit(absolutePath, relativeFile);
      if (entry.isFile() && FRONTEND_SOURCE_FILE.test(entry.name)) files.set(relativeFile, absolutePath);
    }
  }

  for (const root of new Set([baseline, repositoryRootDirectory])) {
    visit(filePath.join(root, FRONTEND_ROOT, 'src'), FRONTEND_ROOT + '/src');
    for (const extension of ['ts', 'js', 'mjs']) {
      const relativeFile = FRONTEND_ROOT + '/vite.config.' + extension;
      const absolutePath = filePath.join(root, relativeFile);
      if (isFile(absolutePath)) files.set(relativeFile, absolutePath);
    }
  }
  return files;
}

/** Tách tên định danh theo camelCase, PascalCase và các dấu phân cách dùng trong tên tệp. */
export function findForbiddenAbbreviationSegment(identifier) {
  if (typeof identifier !== 'string' || identifier.length < 2) return null;
  const segments = identifier
    .replace(/^[#_]+/u, '')
    .replace(/([a-z0-9])([A-Z])/gu, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1_$2')
    .toLowerCase()
    .split(/[-_.]/u)
    .filter(Boolean);
  for (const segment of segments) {
    if (FORBIDDEN_ABBREVIATION_SEGMENTS.has(segment)) return segment;
  }
  return null;
}

/** Thu thập các tên định danh tự khai báo trong một luồng token để kiểm tra BR-026 mà không báo nhầm thuộc tính ngoại lai. */
function collectDeclaredIdentifiers(tokens) {
  const declarations = [];
  const pushDeclaration = (token) => {
    if (token?.kind === 'word' && !token.member) {
      declarations.push({ name: token.value, line: token.line });
    }
  };

  /** Thu thập tên biến cục bộ bên trong mẫu destructuring hoặc danh sách tham số hàm. */
  function collectPatternIdentifiers(startIndex, endIndex) {
    let cursor = startIndex;
    while (cursor < endIndex) {
      const token = tokens[cursor];
      if (!token) break;
      if (isToken(token, 'punct', '...') || isToken(token, 'punct', ',')) {
        cursor++;
        continue;
      }
      if (isToken(token, 'punct', '=')) {
        // Bỏ qua biểu thức giá trị mặc định cho đến dấu phẩy cùng cấp ngoặc.
        cursor++;
        while (cursor < endIndex && !isToken(tokens[cursor], 'punct', ',')) {
          if (tokens[cursor]?.kind === 'punct' && tokens[cursor].close !== undefined) {
            cursor = tokens[cursor].close + 1;
          } else {
            cursor++;
          }
        }
        continue;
      }
      if (isToken(token, 'punct', '{') && token.close !== undefined) {
        let inner = cursor + 1;
        while (inner < token.close) {
          const item = tokens[inner];
          if (isToken(item, 'punct', '...') && tokens[inner + 1]?.kind === 'word') {
            pushDeclaration(tokens[inner + 1]);
            inner += 2;
            continue;
          }
          if (item?.kind === 'word' && isToken(tokens[inner + 1], 'punct', ':')) {
            // Cú pháp { externalProp: localAlias } chỉ kiểm tra localAlias, giữ nguyên tên hợp đồng ngoài.
            const aliasToken = tokens[inner + 2];
            if (aliasToken?.kind === 'word') {
              pushDeclaration(aliasToken);
              inner += 3;
            } else if (aliasToken?.kind === 'punct' && aliasToken.close !== undefined) {
              collectPatternIdentifiers(inner + 2, aliasToken.close + 1);
              inner = aliasToken.close + 1;
            } else {
              inner += 2;
            }
          } else if (item?.kind === 'word' &&
            (isToken(tokens[inner + 1], 'punct', ',') || isToken(tokens[inner + 1], 'punct', '=') || inner + 1 === token.close)) {
            // Bỏ qua destructuring trùng tên khóa ngoài ({ db, authDir }) để không báo giả với hợp đồng ngoài.
            inner++;
          } else if (item?.kind === 'punct' && item.close !== undefined) {
            inner = item.close + 1;
          } else {
            inner++;
          }
        }
        cursor = token.close + 1;
        continue;
      }
      if (isToken(token, 'punct', '[') && token.close !== undefined) {
        collectPatternIdentifiers(cursor + 1, token.close);
        cursor = token.close + 1;
        continue;
      }
      if (token.kind === 'word' && !token.member) {
        pushDeclaration(token);
      }
      cursor++;
    }
  }

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (isToken(token, 'punct', '(') && token.close !== undefined && isToken(tokens[token.close + 1], 'punct', '=>')) {
      collectPatternIdentifiers(index + 1, token.close);
      continue;
    }
    if (isToken(token, 'punct', '=>') && index > 0 && tokens[index - 1]?.kind === 'word' && !tokens[index - 1].member) {
      pushDeclaration(tokens[index - 1]);
      continue;
    }
    if (token.member || token.kind !== 'word') continue;

    if (token.value === 'import') {
      const next = tokens[index + 1];
      if (next?.kind === 'word' && !next.member && next.value !== 'from') {
        pushDeclaration(next);
      }
      let cursor = index + 1;
      while (cursor < tokens.length && !isToken(tokens[cursor], 'word', 'from') && !isToken(tokens[cursor], 'punct', ';')) {
        if (isToken(tokens[cursor], 'word', 'as') && tokens[cursor + 1]?.kind === 'word') {
          pushDeclaration(tokens[cursor + 1]);
          cursor += 2;
          continue;
        }
        cursor++;
      }
      continue;
    }

    if (token.value === 'function') {
      let cursor = index + 1;
      if (isToken(tokens[cursor], 'punct', '*')) cursor++;
      if (tokens[cursor]?.kind === 'word' && !tokens[cursor].member) {
        pushDeclaration(tokens[cursor]);
        cursor++;
      }
      if (isToken(tokens[cursor], 'punct', '(') && tokens[cursor].close !== undefined) {
        collectPatternIdentifiers(cursor + 1, tokens[cursor].close);
      }
      continue;
    }

    if (token.value === 'class') {
      if (tokens[index + 1]?.kind === 'word' && !tokens[index + 1].member) {
        pushDeclaration(tokens[index + 1]);
      }
      continue;
    }

    if (token.value === 'catch' && isToken(tokens[index + 1], 'punct', '(') && tokens[index + 1].close !== undefined) {
      collectPatternIdentifiers(index + 2, tokens[index + 1].close);
      continue;
    }

    if (['const', 'let', 'var'].includes(token.value)) {
      const next = tokens[index + 1];
      if (next?.kind === 'word' && !next.member) {
        pushDeclaration(next);
      } else if (next?.kind === 'punct' && (next.value === '{' || next.value === '[') && next.close !== undefined) {
        collectPatternIdentifiers(index + 1, next.close + 1);
      }
    }
  }

  return declarations;
}

/** Đọc tệp Legacy Baseline BR-026 nếu tồn tại để tách nợ cũ với vi phạm viết tắt mới. */
function loadLegacyAbbreviationBaseline(repositoryRootDirectory, baseline) {
  const candidates = [
    filePath.join(repositoryRootDirectory, LEGACY_ABBREVIATION_BASELINE_RELATIVE_PATH),
    ...(baseline !== repositoryRootDirectory ? [filePath.join(baseline, LEGACY_ABBREVIATION_BASELINE_RELATIVE_PATH)] : []),
  ];
  for (const candidatePath of candidates) {
    if (!existsSync(candidatePath)) continue;
    const parsed = JSON.parse(readFileSync(candidatePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object') {
      return { path: candidatePath, entries: parsed.entries };
    }
  }
  return null;
}

/** Giữ Node là bộ kiểm cú pháp JavaScript để kết quả khớp với runtime của Harness. */
function inspectJavaScriptSyntax(absolutePath, report) {
  const result = spawnSync(process.execPath, ['--check', absolutePath], { shell: false, encoding: 'utf8' });
  if (result.status === 0) return true;
  const lines = (result.stderr ?? '').split(/\r?\n/u);
  const line = Number(lines[0]?.match(/:(\d+)$/u)?.[1] ?? 1);
  const message = lines.find(text => text.startsWith('SyntaxError:')) ?? result.error?.message ??
    'node --check không thành công (' + (result.signal ?? result.status) + ').';
  report(line, 'JSCC-SYNTAX', message);
  return false;
}

/**
 * Quét mã Harness và tổng hợp tệp, blocker, nợ cũ BR-026 cùng góp ý.
 * @param {object} options Gốc `rootDir`, cờ `checkSyntax`, `checkAbbreviations`, `includeAllRoots`.
 * @returns {object} Báo cáo tệp quét, lỗi chặn, nợ BR-026, góp ý và cờ `ok`.
 */
export function scanJsRules({
  rootDir = process.cwd(),
  checkSyntax = true,
  checkAbbreviations = 'auto',
  includeAllRoots = 'auto',
} = {}) {
  rootDir = filePath.resolve(rootDir);
  const { files, baseline } = sourceFiles(rootDir);
  const extraFiles = includeAllRoots === false ? new Map() : extraJavaScriptFiles(rootDir, baseline);
  const loadedBaseline = loadLegacyAbbreviationBaseline(rootDir, baseline);
  const enforceAbbreviations = checkAbbreviations === true || (checkAbbreviations === 'auto' && loadedBaseline !== null);
  const blockers = [];
  const advisories = [];
  const legacyAbbreviationDebt = [];
  const observedAbbreviationsByFile = {};
  const scannedFiles = [];
  // Một cây cũ được truyền qua --root có thể đặt danh sách tài nguyên tại controller HTTP hoặc ngay trong server.
  const controllerCandidates = ['controllers/hypertext_transfer_protocol_controller.mjs', 'controllers/http.mjs', 'server.mjs'];
  const controller = controllerCandidates.find((file) => files.has(file)) ?? 'server.mjs';
  let controllerTokens = [];
  /** Lưu lỗi kèm đường dẫn đầy đủ tính từ gốc repo. */
  const addBlocker = (file, line, rule, message) =>
    blockers.push({ file: HARNESS_SRC + '/' + file, line, rule, message });

  /** Kiểm tra vi phạm viết tắt BR-026 trên một tệp, đối chiếu với Legacy Baseline nếu có. */
  function inspectAbbreviationsForFile(repositoryRelativeFile, tokenStreams) {
    const fileBaseline = loadedBaseline?.entries?.[repositoryRelativeFile] ?? {};
    const seenCountByIdentifier = new Map();
    for (const tokens of tokenStreams) {
      for (const declaration of collectDeclaredIdentifiers(tokens)) {
        const forbiddenSegment = findForbiddenAbbreviationSegment(declaration.name);
        if (!forbiddenSegment) continue;
        const nextCount = (seenCountByIdentifier.get(declaration.name) ?? 0) + 1;
        seenCountByIdentifier.set(declaration.name, nextCount);
        observedAbbreviationsByFile[repositoryRelativeFile] ??= {};
        observedAbbreviationsByFile[repositoryRelativeFile][declaration.name] = nextCount;
        if (!enforceAbbreviations) continue;
        const allowedLegacyCount = Number(fileBaseline[declaration.name] ?? 0);
        if (nextCount <= allowedLegacyCount) {
          legacyAbbreviationDebt.push({
            file: repositoryRelativeFile,
            line: declaration.line,
            identifier: declaration.name,
            segment: forbiddenSegment,
          });
        } else {
          blockers.push({
            file: repositoryRelativeFile,
            line: declaration.line,
            rule: 'JSCC-NO-ABBREVIATION',
            message: `Tên tự định nghĩa "${declaration.name}" chứa viết tắt bị cấm "${forbiddenSegment}" (BR-026).`,
          });
        }
      }
    }
  }

  for (const file of [...files.keys()].filter(file => JAVASCRIPT_FILE.test(file)).sort()) {
    const absolute = files.get(file);
    const fullRelativePath = HARNESS_SRC + '/' + file;
    scannedFiles.push(fullRelativePath);
    /** Gắn tên tệp hiện tại vào lỗi do các bước kiểm tra báo ra. */
    const report = (line, rule, message) => addBlocker(file, line, rule, message);
    if (checkSyntax && !inspectJavaScriptSyntax(absolute, report)) continue;
    const source = readFileSync(absolute, 'utf8');
    const tokenStreams = findTokens(source);
    const lineCount = source.split(/\r\n|[\r\n\u2028\u2029]/u).length - Number(/[\r\n\u2028\u2029]$/u.test(source));
    if (lineCount > REVIEW_LINE_COUNT) {
      advisories.push({ file: fullRelativePath, line: 1, rule: 'JSCC-FILE-LENGTH',
        message: 'Tệp có ' + lineCount + ' dòng, xem lại trách nhiệm của module.' });
    }
    for (const tokens of tokenStreams) {
      checkImports(tokens, file, rootDir, baseline, report);
      checkCode(tokens, file, report);
    }
    inspectAbbreviationsForFile(fullRelativePath, tokenStreams);
    if (file === controller) controllerTokens = tokenStreams[0];
  }
  checkStaticFiles(files, controller, controllerTokens, addBlocker);

  // Quét cú pháp, shell: true và BR-026 trên toàn bộ thư mục JavaScript còn lại (test, scripts, AIControlPlane, skills).
  for (const repositoryRelativeFile of [...extraFiles.keys()].sort()) {
    const absolute = extraFiles.get(repositoryRelativeFile);
    scannedFiles.push(repositoryRelativeFile);
    const reportExtra = (line, rule, message) => blockers.push({ file: repositoryRelativeFile, line, rule, message });
    if (checkSyntax && !inspectJavaScriptSyntax(absolute, reportExtra)) continue;
    const source = readFileSync(absolute, 'utf8');
    const tokenStreams = findTokens(source);
    if (!repositoryRelativeFile.startsWith('Tools/AgentHarness/test/')) {
      for (const tokens of tokenStreams) {
        checkCode(tokens, repositoryRelativeFile, reportExtra);
      }
    }
    inspectAbbreviationsForFile(repositoryRelativeFile, tokenStreams);
  }

  for (const [relativePath, absolutePath] of [...frontendSourceFiles(rootDir, baseline)].sort()) {
    scannedFiles.push(relativePath);
    const report = (line, rule, message) => blockers.push({ file: relativePath, line, rule, message });
    if (!typeScriptScanner.scanTypeScriptDeclarations) {
      report(1, 'JSCC-SYNTAX', 'Không mở được bộ phân tích TypeScript: ' + typeScriptScanner.loadError.message);
      continue;
    }
    if (checkSyntax && JAVASCRIPT_FILE.test(relativePath) && !inspectJavaScriptSyntax(absolutePath, report)) continue;
    const sourceText = readFileSync(absolutePath, 'utf8');
    const lineCount = sourceText.split(/\r\n|[\r\n\u2028\u2029]/u).length - Number(/[\r\n\u2028\u2029]$/u.test(sourceText));
    if (lineCount >= REVIEW_LINE_COUNT) {
      blockers.push({ file: relativePath, line: 1, rule: 'JSCC-FILE-LENGTH',
        message: 'Module frontend phải dưới 800 dòng.' });
    }
    const frontendPath = filePath.posix.relative(HARNESS_SRC, relativePath);
    typeScriptScanner.scanTypeScriptDeclarations({
      relativePath, sourceText, findForbiddenAbbreviationSegment, report,
      checkAbbreviations: checkAbbreviations !== false,
      inspectImport: (value, line) =>
        inspectImportSpecifiers([{ value, line }], frontendPath, rootDir, baseline, report, true),
    });
  }

  return {
    ok: blockers.length === 0,
    rootDir,
    scannedFiles,
    blockers,
    advisories,
    legacyAbbreviationDebt,
    observedAbbreviationsByFile,
  };
}

/** Ghi tệp Legacy Baseline BR-026 để khóa nợ cũ (không tạo ngoại lệ vĩnh viễn; mục tiêu 0 trước cuối Phase 3). */
export function writeLegacyAbbreviationBaseline(repositoryRootDirectory, observedAbbreviationsByFile) {
  const baselineAbsolutePath = filePath.join(filePath.resolve(repositoryRootDirectory), LEGACY_ABBREVIATION_BASELINE_RELATIVE_PATH);
  const sortedEntries = Object.fromEntries(
    Object.entries(observedAbbreviationsByFile)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([file, counts]) => [
        file,
        Object.fromEntries(Object.entries(counts).sort(([left], [right]) => left.localeCompare(right))),
      ]),
  );
  const totalLegacyOccurrences = Object.values(sortedEntries)
    .flatMap((counts) => Object.values(counts))
    .reduce((sum, count) => sum + count, 0);
  const payload = {
    schemaVersion: 1,
    policyReference: 'BR-026 / Q4 (OL-2026-12-01-A01)',
    permanentExemptionsAllowed: false,
    targetZeroPhase: 'Phase 3',
    generatedAt: new Date().toISOString(),
    totalLegacyFiles: Object.keys(sortedEntries).length,
    totalLegacyOccurrences,
    entries: sortedEntries,
  };
  writeFileSync(baselineAbsolutePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return payload;
}

/** Đọc tùy chọn CLI, in lỗi và góp ý rồi trả mã thoát theo kết quả quét.
 * @param {string[]} args Đối số sau tên script.
 * @returns {number} 0 khi quét xong và không có lỗi chặn. Trả 1 khi sai đối số hoặc có lỗi chặn.
 */
function runCli(args) {
  let targetRoot;
  let shouldWriteBaseline = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--root' && args[index + 1]) {
      targetRoot = args[++index];
    } else if (args[index] === '--write-baseline') {
      shouldWriteBaseline = true;
    } else {
      console.error('Cách dùng: node Tools/AIControlPlane/scan_javascript_rules.mjs [--root <dir>] [--write-baseline]');
      return 1;
    }
  }
  const { ok, scannedFiles, blockers, advisories, legacyAbbreviationDebt, observedAbbreviationsByFile } = scanJsRules({
    rootDir: targetRoot,
    checkAbbreviations: shouldWriteBaseline ? false : 'auto',
  });
  if (shouldWriteBaseline) {
    const baselineSummary = writeLegacyAbbreviationBaseline(targetRoot ?? process.cwd(), observedAbbreviationsByFile);
    console.log(
      `Đã ghi Legacy Baseline BR-026: ${baselineSummary.totalLegacyFiles} tệp · ${baselineSummary.totalLegacyOccurrences} mục nợ cũ (mục tiêu về 0 ở Phase 3).`,
    );
    return 0;
  }
  for (const { file, line, rule, message } of blockers) console.error(file + ':' + line + ' | ' + rule + ' | ' + message);
  for (const { file, line, rule, message } of advisories) console.log(file + ':' + line + ' | ' + rule + ' | ' + message);
  console.log(
    'Đã quét ' + scannedFiles.length + ' tệp · ' + blockers.length + ' blocker · ' +
    advisories.length + ' advisory · ' + legacyAbbreviationDebt.length + ' nợ cũ BR-026.',
  );
  return ok ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(filePath.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = runCli(process.argv.slice(2));
}
