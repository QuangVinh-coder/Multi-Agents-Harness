import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fileSystem from 'node:fs';
import filePath from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { scanJsRules } from '../../AIControlPlane/scan_javascript_rules.mjs';

const checkout = fileURLToPath(new URL('../../../', import.meta.url));
const sourcePath = 'Tools/AgentHarness/src';
const scanner = fileURLToPath(new URL('../../AIControlPlane/scan_javascript_rules.mjs', import.meta.url));
const frontendSourcePath = '../frontend/src/';

/**
 * Ghi các tệp mã vào đúng nhánh thư mục mà scanner sẽ quét.
 * @param {string} rootDir Gốc fixture tạm.
 * @param {Record<string, string>} files Đường dẫn tương đối và nội dung từng tệp.
 * @returns {void} Hoàn tất sau khi đã tạo các tệp fixture.
 */
function writeFiles(rootDir, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = filePath.join(rootDir, sourcePath, name);
    fileSystem.mkdirSync(filePath.dirname(file), { recursive: true });
    fileSystem.writeFileSync(file, content, 'utf8');
  }
}

/**
 * Tạo fixture tạm, chạy bước kiểm tra rồi xóa fixture kể cả khi bước đó lỗi.
 * @param {Record<string, string>} files Tệp mã scanner cần đọc.
 * @param {Function} verify Hàm kiểm tra nhận gốc fixture.
 * @returns {void} Hoàn tất sau khi fixture đã được dọn.
 */
function withFixture(files, verify) {
  const fixture = fileSystem.mkdtempSync(filePath.join(checkout, '.r0-js-rules-'));
  try {
    writeFiles(fixture, files);
    verify(fixture);
  } finally {
    fileSystem.rmSync(fixture, { recursive: true, force: true });
  }
}

/**
 * Quét fixture không chạy kiểm cú pháp rồi so khớp vị trí và loại blocker.
 * @param {Record<string, string>} files Tệp mã giả lập đầu vào.
 * @param {Array<[string, number, string]>} expected Các bộ file, dòng và rule mong đợi.
 * @returns {void} Hoàn tất khi danh sách blocker khớp hoàn toàn.
 * @throws {AssertionError} Nếu scanner trả kết quả khác fixture mong đợi.
 */
function scanFixture(files, expected) {
  // Các mẫu có cả mã cố ý sai. Fixture này chỉ quét token. Ca JSCC-SYNTAX kiểm cú pháp riêng.
  withFixture(files, rootDir => {
    const result = scanJsRules({ rootDir, checkSyntax: false });
    assert.equal(result.ok, expected.length === 0, JSON.stringify(result.blockers));
    const foundLocations = result.blockers.map(({ file, line, rule }) => [file, line, rule]);
    const expectedLocations = expected.map(([file, line, rule]) => [sourcePath + '/' + file, line, rule]);
    assert.deepEqual(foundLocations, expectedLocations);
  });
}

test('Quét mã Harness hiện tại, kể cả khi nhánh chỉ chứa tệp trong Grant', () => {
  const result = scanJsRules({ rootDir: checkout });
  assert.equal(result.ok, true, JSON.stringify(result.blockers));
  assert.deepEqual(result.blockers, []);
  assert.ok(result.scannedFiles.includes(sourcePath + '/server.mjs'));
  assert.ok(result.scannedFiles.includes(sourcePath + '/views/harness_application.js'));
  // Xác nhận các đường dẫn cũ không còn trong cây mã nguồn.
  const retiredSourceFiles = [
    'controllers/http.mjs', 'core/data_dir_resolver.mjs', 'core/event_stream.mjs', 'core/fs_safe.mjs',
    'core/harness_engine.mjs', 'core/harness_ux_helpers.mjs', 'core/three_way_sync.mjs', 'core/vcs_adapter.mjs',
    'core/workspace_isolation_a31.mjs', 'db/harness_db.mjs', 'models/harness_db.mjs',
    'models/orchestration/runtime.mjs', 'public/app.js', 'public/index.html', 'public/styles.css', 'views/app.js',
  ];
  for (const retiredFile of retiredSourceFiles) {
    assert.equal(fileSystem.existsSync(filePath.join(checkout, sourcePath, retiredFile)), false, retiredFile);
  }
});

test('TypeScript và TSX phân biệt khai báo của dự án với khóa đọc từ dữ liệu ngoài', () => {
  withFixture({
    [frontendSourcePath + 'chat_panel.tsx']: [
      "import type { ExternalProps as ExternalProperties } from 'outside';",
      'interface ChatPanelProperties { values: ExternalProperties }',
      'const useMessageState = (initialValue: number) => [initialValue];',
      'export function ChatPanel({ values }: ChatPanelProperties) {',
      '  let { used_pct: usedPercentage } = values;',
      '  ({ used_pct: usedPercentage } = values);',
      '  const [currentValue] = useMessageState(usedPercentage);',
      '  return <button onClick={(event) => { event.target; values.used_pct; }}>{currentValue}</button>;',
      '}',
    ].join('\n'),
    [frontendSourcePath + 'support.js']: 'export const currentValue = 1;',
    [frontendSourcePath + 'support.mjs']: 'export const currentValue = 2;',
    [frontendSourcePath + 'node_modules/package/bad.tsx']: 'const invalid = <',
    [frontendSourcePath + 'dist/bad.ts']: 'type Invalid = any;',
    '../frontend/dist/bundle.js': 'const invalid =',
    '../frontend/node_modules/package/bad.ts': 'type Invalid = any;',
    '../frontend/vite.config.ts': 'export default {};',
  }, (rootDirectory) => {
    const result = scanJsRules({ rootDir: rootDirectory, checkSyntax: false });
    assert.deepEqual(result.blockers, []);
    assert.equal(result.scannedFiles.length, 4);
    assert.ok(result.scannedFiles.includes('Tools/AgentHarness/frontend/vite.config.ts'));
  });
});

test('Báo BR-026 theo dòng của khai báo TypeScript, JSX và binding lồng nhau', () => {
  withFixture({
    [frontendSourcePath + 'chat-msg.tsx']: [
      "import type { External as Msg } from 'outside';",
      'type PayloadInfo = string;',
      'interface ChatProps { used_pct: number; readMsg(): string }',
      'class MsgReader { read(msg: string) { return msg; } }',
      'function useMsgState() { return 1; }',
      'const btn = (callback: (value: string) => void) => callback;',
      'const { outer: [{ used_pct, entry: msgValue }] } = source;',
      'try { performAction(); } catch (err) { throw err; }',
      'const content = <ChatPanel chatMsg="value" />;',
      'const payload = { nestedMsg: 1 };',
      'type LabeledTuple = [cfg: string];',
    ].join('\n'),
  }, (rootDirectory) => {
    const { blockers } = scanJsRules({ rootDir: rootDirectory, checkSyntax: false });
    assert.deepEqual(blockers.map(({ file, line, rule, message }) =>
      [file, line, rule, message.match(/"([^"]+)"/u)?.[1]]), [
      [1, 'chat-msg'], [1, 'Msg'], [2, 'PayloadInfo'], [3, 'ChatProps'],
      [3, 'used_pct'], [3, 'readMsg'], [4, 'MsgReader'], [4, 'msg'], [5, 'useMsgState'],
      [6, 'btn'], [7, 'used_pct'], [7, 'msgValue'], [8, 'err'], [9, 'chatMsg'], [10, 'nestedMsg'], [11, 'cfg'],
    ].map(([line, name]) => ['Tools/AgentHarness/frontend/src/chat-msg.tsx', line, 'JSCC-NO-ABBREVIATION', name]));
  });
});

test('Báo explicit any, HTML thô, code động, ép kép và lỗi cú pháp TSX bằng AST', () => {
  withFixture({
    [frontendSourcePath + 'broken.tsx']: 'const element = <div />;\nconst invalid = ;\n',
    [frontendSourcePath + 'unsafe.tsx']: [
      'type Example = Array<any> | any[] | (() => any);',
      'const firstValue = incoming as any;',
      'const secondValue = (incoming as (unknown)) as Example;',
      'const markup = <div dangerouslySetInnerHTML={incoming} />;',
      'element.innerHTML = "fixture";',
      'element["outerHTML"] = "fixture";',
      'element.insertAdjacentHTML("afterbegin", "fixture");',
      'eval("0");',
      'new Function("return 0");',
      'const safeString = "as any, innerHTML, eval()"; // any',
      'const properties = { dangerouslySetInnerHTML: incoming };',
      'const shorthand = { dangerouslySetInnerHTML };',
    ].join('\n'),
  }, (rootDirectory) => {
    const { blockers } = scanJsRules({ rootDir: rootDirectory, checkSyntax: false });
    assert.deepEqual(blockers.map(({ file, line, rule }) => [file.split('/').at(-1), line, rule]), [
      ['broken.tsx', 2, 'JSCC-SYNTAX'],
      ...[1, 1, 1, 2].map((line) => ['unsafe.tsx', line, 'JSCC-NO-EXPLICIT-ANY']),
      ['unsafe.tsx', 3, 'JSCC-UNSAFE-DOUBLE-ASSERTION'],
      ['unsafe.tsx', 4, 'JSCC-UNSAFE-JSX-HTML'],
      ...[5, 6, 7].map((line) => ['unsafe.tsx', line, 'JSCC-NO-RAW-HTML']),
      ...[8, 9].map((line) => ['unsafe.tsx', line, 'JSCC-NO-DYNAMIC-CODE']),
      ['unsafe.tsx', 11, 'JSCC-UNSAFE-JSX-HTML'],
      ['unsafe.tsx', 12, 'JSCC-UNSAFE-JSX-HTML'],
    ]);
  });
});

test('Overlay frontend che tệp nền cả hai chiều và quét cả tệp mới của ứng viên', () => {
  withFixture({
    'server.mjs': '',
    [frontendSourcePath + 'first.ts']: 'const message = 1;',
    [frontendSourcePath + 'second.tsx']: 'const oldMsg = <div />;',
  }, (rootDirectory) => {
    const branchDirectory = filePath.join(rootDirectory, 'agents', 'branches', 'fixture', 'candidate');
    writeFiles(branchDirectory, {
      '../../../BRANCH_MANIFEST.json': '{}',
      [frontendSourcePath + 'first.ts']: 'const newMsg = 1;',
      [frontendSourcePath + 'second.tsx']: 'const message = <div />;',
      [frontendSourcePath + 'third.ts']: 'const latestMsg = 1;',
    });
    const baseline = scanJsRules({ rootDir: rootDirectory, checkSyntax: false });
    const candidate = scanJsRules({ rootDir: branchDirectory, checkSyntax: false });
    assert.deepEqual(baseline.blockers.map(({ file }) => file.split('/').at(-1)), ['second.tsx']);
    assert.deepEqual(candidate.blockers.map(({ file, line, rule }) => [file.split('/').at(-1), line, rule]), [
      ['first.ts', 1, 'JSCC-NO-ABBREVIATION'], ['third.ts', 1, 'JSCC-NO-ABBREVIATION'],
    ]);
    assert.equal(candidate.scannedFiles.length, 4);
  });
});

test('JSCC-SYNTAX trả số dòng từ node --check', () => {
  const files = { 'invalid.mjs': '// Dòng đầu\nexport const = ;\n' };
  withFixture(files, rootDir => {
    const result = scanJsRules({ rootDir });
    assert.equal(result.ok, false);
    assert.deepEqual(result.blockers.map(({ file, line, rule }) => [file, line, rule]),
      [[sourcePath + '/invalid.mjs', 2, 'JSCC-SYNTAX']]);
    assert.equal(scanJsRules({ rootDir, checkSyntax: false }).ok, true);
  });
});

test('JSCC-IMPORT-BROKEN chỉ nhận specifier thật và yêu cầu đích là tệp', () => {
  scanFixture({
    'core/imports.mjs': [
      "import value, { other as alias } from './missing.mjs';",
      "export * as external from '../missing.mjs';",
      "export { value as other } from './present.mjs';",
      "void import('./missing\\x32.mjs');",
      "void import('./present.mjs?revision=1#test');",
      "import './missing-side-effect.mjs';",
      "void import('./' + alias);",
      "import './folder';",
      "import './present.mjs/missing';",
    ].join('\n'),
    'core/folder/index.mjs': '',
    'core/present.mjs': 'export const value = 1;',
  }, [
    ['core/imports.mjs', 1, 'JSCC-IMPORT-BROKEN'],
    ['core/imports.mjs', 2, 'JSCC-IMPORT-BROKEN'],
    ['core/imports.mjs', 4, 'JSCC-IMPORT-BROKEN'],
    ['core/imports.mjs', 6, 'JSCC-IMPORT-BROKEN'],
    ['core/imports.mjs', 8, 'JSCC-IMPORT-BROKEN'],
    ['core/imports.mjs', 9, 'JSCC-IMPORT-BROKEN'],
  ]);
});

test('JSCC-LAYER-BROWSER chặn import từ trình duyệt sang module phía server', () => {
  scanFixture({
    'public/app.js': [
      "import fileSystem from 'node:fs';",
      "import { value } from '../models/x.mjs';",
      "export * from '../core/x.mjs';",
      "void import('../db/x.mjs');",
      "import '../server.mjs';",
      "import '../controllers/hypertext_transfer_protocol_controller.mjs';",
      "import '../controllers/remote_access.mjs';",
    ].join('\n'),
    'models/x.mjs': 'export const value = 0;',
    'core/x.mjs': '',
    'db/x.mjs': '',
    'server.mjs': '',
    'controllers/hypertext_transfer_protocol_controller.mjs': '',
    'controllers/remote_access.mjs': '',
  }, Array.from({ length: 7 }, (_, index) => ['public/app.js', index + 1, 'JSCC-LAYER-BROWSER']));
});

test('JSCC-LAYER-MODEL chặn import view, controller và public từ model', () => {
  scanFixture({
    'models/x.mjs': [
      "export * from '../views/x.js';",
      "void import('../controllers/hypertext_transfer_protocol_controller.mjs');",
      "import '../public/app.js';",
    ].join('\n'),
    'views/x.js': '',
    'public/app.js': '',
    'controllers/hypertext_transfer_protocol_controller.mjs': "const staticFiles = new Map([['/views/x.js', ['views/x.js', 'text/javascript']]]);",
  }, [
    ['models/x.mjs', 1, 'JSCC-LAYER-MODEL'],
    ['models/x.mjs', 2, 'JSCC-LAYER-MODEL'],
    ['models/x.mjs', 3, 'JSCC-LAYER-MODEL'],
  ]);
});

test('Chặn API HTML thô và shell: true có trong code thực', () => {
  scanFixture({
    'public/app.js': [
      'el.innerHTML = markup;',
      'el?.outerHTML;',
      'el /* người dùng nhập nội dung */ . insertAdjacentHTML("beforeend", markup);',
      'const ratio = amount / el.innerHTML / unit;',
      'const secondRatio = of / el.innerHTML / unit;',
    ].join('\n'),
    'server.mjs': "spawn('a', [], { shell /* tùy chọn */ : true });",
  }, [
    ['public/app.js', 1, 'JSCC-NO-RAW-HTML'],
    ['public/app.js', 2, 'JSCC-NO-RAW-HTML'],
    ['public/app.js', 3, 'JSCC-NO-RAW-HTML'],
    ['public/app.js', 4, 'JSCC-NO-RAW-HTML'],
    ['public/app.js', 5, 'JSCC-NO-RAW-HTML'],
    ['server.mjs', 1, 'JSCC-NO-SHELL-TRUE'],
  ]);
});

test('F-01 · Regex sau khối lệnh và nhãn shell có 0 blocker', () => {
  scanFixture({
    'public/app.js': [
      'switch (value) {',
      '  case 1: { break; } /innerHTML|shell: true/.test(text);',
      '  case active ?? ready ? 2 : 3: {} /node.innerHTML|shell: true/.test(text); break;',
      '  default: {} /node.innerHTML|shell: true/.test(text);',
      '}',
      'if (active) { render(); } /node.innerHTML|shell: true/.test(text);',
      'shell: true;',
      'if (active) { shell: true; }',
      'const opts = { value: active ? shell : true };',
      'function run() { return\n{ shell: true; } }',
      'render()\n{ shell: true; } /node.innerHTML|shell: true/.test(text);',
      'class Runner { static { shell: true; } }',
    ].join('\n'),
  }, []);
});

test('F-01 · Chặn property shell và truy cập innerHTML thật', () => {
  scanFixture({
    'public/app.js': [
      'node.innerHTML = markup;',
      "spawn('a', [], { shell: true });",
      'const opts = { cwd, shell: true };',
      'const ratio = { count: 1 } / node.innerHTML / divisor;',
    ].join('\n'),
  }, [
    ['public/app.js', 1, 'JSCC-NO-RAW-HTML'],
    ['public/app.js', 2, 'JSCC-NO-SHELL-TRUE'],
    ['public/app.js', 3, 'JSCC-NO-SHELL-TRUE'],
    ['public/app.js', 4, 'JSCC-NO-RAW-HTML'],
  ]);
});

test('JSCC-STATIC-ALLOWLIST dùng controller HTTP khi có và chặn đích phía server', () => {
  scanFixture({
    'views/app.js': '',
    'controllers/browser/chat.js': '',
    'server.mjs': "const staticFiles = new Map([['/app.js', ['views/app.js', 'text/javascript']]]);",
    'controllers/hypertext_transfer_protocol_controller.mjs': [
      'const staticFiles = new Map([',
      "  ['/chat.js', ['controllers/browser/chat.js', 'text/javascript']],",
      "  ['/leak', ['controllers/hypertext_transfer_protocol_controller.mjs', 'text/plain']],",
      "  ['/walk', ['views/../server.mjs', 'text/plain']],",
      ']);',
      "const unrelated = ['/app.js', ['views/app.js', 'text/javascript']];",
    ].join('\n'),
  }, [
    ['controllers/hypertext_transfer_protocol_controller.mjs', 3, 'JSCC-STATIC-ALLOWLIST'],
    ['controllers/hypertext_transfer_protocol_controller.mjs', 4, 'JSCC-STATIC-ALLOWLIST'],
    ['views/app.js', 1, 'JSCC-STATIC-ALLOWLIST'],
  ]);
});

test('Static allowlist đọc controller của cây cũ khi quét bằng --root', () => {
  scanFixture({
    'views/index.html': '',
    'server.mjs': '',
    'controllers/http.mjs': "const staticFiles = new Map([['/index.html', ['views/index.html', 'text/html']]]);",
  }, []);
});

test('Static allowlist dùng server làm fallback và kiểm cả đích của tài nguyên phụ', () => {
  scanFixture({
    'views/index.html': '',
    'views/logo.svg': '',
    'server.mjs': [
      'const staticFiles = new Map([',
      "  ['/index.html', ['views/index.html', 'text/html']],",
      ']);',
    ].join('\n'),
  }, [['views/logo.svg', 1, 'JSCC-STATIC-ALLOWLIST']]);
});

test('Bỏ qua comment, chuỗi, template lồng nhau, regex, CSS và dynamic import', () => {
  const app = [
    '// el.innerHTML; shell: true; import fileSystem from "node:fs";',
    '/* el.outerHTML; shell: true; import "./missing.js"; */',
    'const single = \'el.innerHTML; shell: true; import("./missing.js")\';',
    'const double = "el.insertAdjacentHTML; shell: true; export * from \'./missing.js\'";',
    'const template = `el.innerHTML; shell: true; ${1} ${`nested ${ /[}]/.test("}") }`}`;',
    "const staticText = `node.innerHTML ${'innerHTML'} ${'shell: true'}`;",
    'const pattern = /[\\/]\\.innerHTML|shell: true/;',
    'if (ready) /el.innerHTML|shell: true/.test(single);',
    'if (ready) {} /el.innerHTML|shell: true/.test(single);',
    'label: {} /el.innerHTML|shell: true/.test(single);',
    'class Example {} /el.innerHTML|shell: true/.test(single);',
    'function example() {} /el.innerHTML|shell: true/.test(single);',
    'for (const match of /el.innerHTML|shell: true/) {}',
    'const parts = [.../el.innerHTML|shell: true/.source];',
    'while (ready) { break\n/el.innerHTML|shell: true/.test(single); }',
    'void import(dynamicUrl);',
    'void import("./" + dynamicUrl);',
    'void import("./missing.js".trim());',
  ].join('\n');
  scanFixture({
    'views/app.js': app,
    'views/styles.css': '* { box-sizing: border-box; }',
    'server.mjs': [
      'const staticFiles = new Map([',
      "  ['/app.js', ['views/app.js', 'text/javascript']],",
      "  ['/styles.css', ['views/styles.css', 'text/css']],",
      ']);',
    ].join('\n'),
  }, []);
});

test('F-02 · Quét mã thực thi trong template và template lồng nhau', () => {
  scanFixture({
    'public/app.js': [
      'const markup = `${node.innerHTML}`;',
      "const module = `${await import('./missing.js')}`;",
      "const nested = `${`${import('./nested.js')}`}`;",
      'const options = `${{ cwd, shell: true }}`;',
    ].join('\n'),
  }, [
    ['public/app.js', 1, 'JSCC-NO-RAW-HTML'],
    ['public/app.js', 2, 'JSCC-IMPORT-BROKEN'],
    ['public/app.js', 3, 'JSCC-IMPORT-BROKEN'],
    ['public/app.js', 4, 'JSCC-NO-SHELL-TRUE'],
  ]);
});

test('Nhánh ảo quét mã nền và ưu tiên tệp ứng viên', () => {
  withFixture({
    'server.mjs': "export * from './core/foundation.mjs';",
    'core/foundation.mjs': 'export const value = 1;',
    'public/app.js': '',
  }, rootDir => {
    const branch = filePath.join(rootDir, 'agents/branches/refactor/fixture');
    writeFiles(branch, {
      'public/app.js': "import { value } from '../core/foundation.mjs';",
    });
    fileSystem.writeFileSync(filePath.join(branch, 'BRANCH_MANIFEST.json'), '{}');
    const result = scanJsRules({ rootDir: branch, checkSyntax: false });
    assert.deepEqual(result.scannedFiles, ['core/foundation.mjs', 'public/app.js', 'server.mjs']
      .map(name => sourcePath + '/' + name));
    assert.deepEqual(result.blockers.map(({ rule }) => rule), ['JSCC-LAYER-BROWSER']);
  });
});

test('CLI nhận --root, in vị trí vi phạm và chỉ chặn khi có blocker', () => {
  withFixture({ 'server.mjs': '// Dòng để reviewer tham khảo.\n'.repeat(801) }, rootDir => {
    const args = [scanner, '--root', rootDir];
    /** Chạy CLI trên cùng fixture để lấy mã thoát và nội dung stdout/stderr. */
    const run = () => spawnSync(process.execPath, args, { shell: false, encoding: 'utf8' });
    const clean = run();
    assert.equal(clean.status, 0, clean.stderr);
    assert.match(clean.stdout, /server\.mjs:1 \| JSCC-FILE-LENGTH \|/u);
    writeFiles(rootDir, { 'server.mjs': 'const options = { shell: true };' });
    const blocked = run();
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /server\.mjs:1 \| JSCC-NO-SHELL-TRUE \|/u);
  });
});
