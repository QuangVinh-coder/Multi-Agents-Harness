import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import fileSystemPromises from 'node:fs/promises';
import os from 'node:os';
import filePath from 'node:path';
import { test } from 'node:test';
import { createHarnessEngine, scanProjectRulesAndSkillsSync } from '../src/models/harness_engine.mjs';
import { auditUnityMetaPlan } from '../src/core/stack_adapter.mjs';
import { runStartupDoctor } from '../src/core/startup_doctor.mjs';
import { openStorageJanitor } from '../src/core/storage_janitor.mjs';
import { computeThreeWayPlan, executeThreeWayIntegration } from '../src/core/three_way_synchronization.mjs';
import { createIsolatedLaneWorkspace, isProjectFileAllowed } from '../src/core/workspace_isolation.mjs';
import { openHarnessDatabase } from '../src/models/harness_database.mjs';

const guid = '0123456789abcdef0123456789abcdef';
const newGuid = 'abcdef0123456789abcdef0123456789';
const asset = 'Assets/Scripts/Hero.cs';
const meta = `${asset}.meta`;
// Tạo YAML tối thiểu để fixture kiểm GUID trong tệp Unity .meta.
const metaText = (value) => `fileFormatVersion: 2\nguid: ${value}\n`;
const unityMarker = 'ProjectSettings/ProjectVersion.txt';
const Windows = process.platform === 'win32';

/**
 * Tạo thư mục tạm cho ca thử và đăng ký dọn sau khi test kết thúc.
 * @param {import('node:test').TestContext} t Ngữ cảnh test quản lý cleanup.
 * @returns {string} Đường dẫn vật lý của thư mục tạm.
 * @throws {Error} Khi hệ điều hành không tạo được thư mục.
 */
function temp(t) {
  const root = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'ah-m33-'));
  t.after(() => fileSystem.rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  return fileSystem.realpathSync.native(root);
}

/**
 * Tạo tệp fixture, tự tạo thư mục cha và trả đường dẫn vừa ghi.
 * @param {string} root Gốc chứa tệp fixture.
 * @param {string} relative Đường dẫn tương đối của tệp.
 * @param {string|Buffer} [text=''] Nội dung cần ghi.
 * @returns {string} Đường dẫn tệp đã tạo.
 */
function put(root, relative, text = '') {
  const file = filePath.join(root, relative);
  fileSystem.mkdirSync(filePath.dirname(file), { recursive: true });
  fileSystem.writeFileSync(file, text);
  return file;
}

// Đọc tệp fixture thành Buffer để giữ nguyên byte gốc.
const read = (root, relative) => fileSystem.readFileSync(filePath.join(root, relative));

/**
 * Dựng project, Main và workspace rồi trả helper lập kế hoạch/tích hợp.
 * @param {import('node:test').TestContext} t Ngữ cảnh test cho thư mục tạm.
 * @param {Record<string, string|Buffer>} files Tệp ban đầu của project.
 * @param {object} [options={}] Tùy chọn truyền cho workspace isolation.
 * @returns {object} Workspace cùng các đường dẫn và helper của fixture.
 */
function projectFixture(t, files, options = {}) {
  const root = temp(t);
  const mainDir = filePath.join(root, 'main');
  const dataDir = filePath.join(root, 'data');
  for (const [relative, text] of Object.entries(files)) put(mainDir, relative, text);
  const workspace = createIsolatedLaneWorkspace({
    dataDir,
    projectRoot: mainDir,
    laneId: 'lane',
    ...options,
  });
  // Các ca sửa tệp trong nhánh sau khi tạo fixture, rồi mới lập kế hoạch với nội dung mới.
  function plan() {
    return computeThreeWayPlan({ ...workspace, mainDir });
  }
  /**
   * Chạy tích hợp với plan của fixture và trả kết quả của synchronization.
   * @param {object} syncPlan Kế hoạch đã tạo từ nội dung lane hiện tại.
   * @returns {object} Kết quả tích hợp Main.
   */
  function integrate(syncPlan) {
    return executeThreeWayIntegration({
      ...workspace,
      dataDir,
      mainDir,
      runId: 'integration',
      plan: syncPlan,
    });
  }
  return { ...workspace, mainDir, dataDir, plan, integrate };
}

/**
 * Xác nhận thư mục là đường dẫn vật lý, không phải symlink và không trùng đường dẫn project.
 * @param {string} directory Thư mục lane cần kiểm tra.
 * @param {string} projectDirectory Gốc project mà lane phải đứng ngoài.
 * @returns {void}
 * @throws {AssertionError} Khi đường dẫn không phải thư mục vật lý riêng.
 */
function assertPhysicalDirectory(directory, projectDirectory) {
  const stat = fileSystem.lstatSync(directory);
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
  assert.equal(fileSystem.realpathSync.native(directory), directory);
  assert.notEqual(fileSystem.realpathSync.native(directory), fileSystem.realpathSync.native(projectDirectory));
}

const unityFiles = {
  [unityMarker]: 'm_EditorVersion: 6000.0.74f1\n',
  [asset]: 'class Hero {}\r\n',
  [meta]: metaText(guid),
  'Assets/Scripts.meta': metaText(newGuid),
};

test('detects all stack markers, keeps the priority order, and rejects unreadable roots', async (t) => {
  const { detectProjectStack, extractUnityMetaGuid, getStackExclusions, isStackExcludedPath } =
    await import('../src/core/stack_adapter.mjs');
  const root = temp(t);
  const markersByStack = {
    Unity: [unityMarker], Node: ['package.json'], Python: ['pyproject.toml', 'requirements.txt', 'setup.py'],
    Native: ['CMakeLists.txt', 'Cargo.toml', 'Makefile', 'Game.VCXPROJ'],
  };
  assert.deepEqual(detectProjectStack(root), { stack: 'UNKNOWN', detectedStacks: [], markers: [] });
  fileSystem.mkdirSync(filePath.join(root, 'package.json'));
  put(root, 'ProjectSettings');
  put(root, 'nested/ignored.vcxproj');
  assert.equal(detectProjectStack(root).stack, 'UNKNOWN');
  assert.throws(() => detectProjectStack(filePath.join(root, 'missing')), { code: 'ERR_DOCTOR_PROJECT_UNAVAILABLE' });
  assert.throws(() => detectProjectStack(filePath.join(root, 'nested/ignored.vcxproj')), { code: 'ERR_DOCTOR_PROJECT_UNAVAILABLE' });
  for (const [stack, markers] of Object.entries(markersByStack)) {
    for (const [index, marker] of markers.entries()) {
      const directory = filePath.join(root, `${stack}-${index}`);
      put(directory, marker);
      assert.deepEqual(detectProjectStack(directory), { stack, detectedStacks: [stack], markers: [marker] });
    }
  }
  const hybrid = filePath.join(root, 'hybrid');
  const detectedStacks = [];
  const markers = [];
  for (const [stack, stackMarkers] of Object.entries(markersByStack).reverse()) {
    put(hybrid, stackMarkers[0]);
    detectedStacks.unshift(stack);
    markers.unshift(stackMarkers[0]);
    assert.deepEqual(detectProjectStack(hybrid), { stack, detectedStacks, markers });
  }
  assert.equal(extractUnityMetaGuid(Buffer.from(`\uFEFFguid: ${guid.toUpperCase()}\r\n`)), guid);
  assert.equal(extractUnityMetaGuid('guid: 01234\nguid: ' + guid + 'ff'), null);
  const { excludedDirs, excludedFileRegexes } = getStackExclusions('Unity');
  assert.ok(excludedDirs instanceof Set && excludedDirs.has('library') && excludedDirs.has('usersettings'));
  assert.ok(excludedFileRegexes.some((regex) => regex.test('Assembly.CSPROJ.LSCACHE')));
  assert.equal(isStackExcludedPath('Assets/Scripts/Example.csproj.meta', 'Unity'), false);
  for (const dir of ['Library', 'Temp', 'Logs', 'Obj', 'Build', 'Builds', 'UserSettings', '.vs', 'MemoryCaptures', 'Recordings']) {
    assert.equal(isStackExcludedPath(`${dir}/output`, 'Unity', 'file'), true, dir);
    assert.equal(isStackExcludedPath(`Assets/${dir}/Check.cs`, 'Unity', 'file'), false, dir);
  }
  for (const file of ['Example.csproj', 'Example.sln', 'Example.csproj.lscache']) {
    assert.equal(isStackExcludedPath(file, 'Unity', 'file'), true, file);
    assert.equal(isStackExcludedPath(`Assets/${file}`, 'Unity', 'file'), false, file);
  }
  assert.equal(isProjectFileAllowed('Assets/Library/Check.cs', new Set(), 'Unity'), true);
  assert.equal(isProjectFileAllowed('Assets/Library/Check.cs', new Set()), false);
  assert.equal(isStackExcludedPath('src/project.EGG-INFO/PKG-INFO', 'Python'), true);
  assert.equal(isStackExcludedPath('src/CMake-Build-Debug/output', 'Native'), true);
});

test('Unity snapshot preserves paired assets and integrates without generated files or secrets', (t) => {
  const generated = ['Library/Temp.bin', 'Temp/cache.tmp', 'Logs/Editor.log', 'UserSettings/EditorUserSettings.asset',
    '.vs/config.xml', 'Build/player', 'BuIlDs/player', 'MemoryCaptures/capture', 'Recordings/clip',
    'Obj/cache', 'Assembly-CSharp.csproj', 'Sample.sln', 'Assembly.CSPROJ.LSCACHE'];
  const f = projectFixture(t, { ...unityFiles, '.env': 'fixture only',
    ...Object.fromEntries(generated.map((file) => [file, 'main generated'])) });
  assert.equal(f.stack, 'Unity');
  assert.equal(f.baselineManifest.stack, 'Unity');
  assert.equal(f.baselineManifest.version, 1);
  assert.deepEqual(f.baselineManifest.skippedSecrets, ['.env']);
  assert.deepEqual(f.stackEnvironment.metaAudit, { missingMeta: [], orphanedMeta: [], metaCount: 2 });
  assert.equal(f.stackEnvironment.isolatedPaths.libraryDir, filePath.join(f.laneDir, 'Library'));
  assertPhysicalDirectory(f.stackEnvironment.isolatedPaths.libraryDir, filePath.join(f.mainDir, 'Library'));
  for (const file of Object.keys(unityFiles)) {
    assert.deepEqual(read(f.laneDir, file), read(f.mainDir, file));
    assert.deepEqual(read(f.baselineDir, file), read(f.mainDir, file));
  }
  for (const file of [...generated, '.env']) {
    assert.equal(fileSystem.existsSync(filePath.join(f.laneDir, file)), false, file);
    assert.equal(fileSystem.existsSync(filePath.join(f.baselineDir, file)), false, file);
    if (file !== '.env') put(f.laneDir, file, 'lane generated');
  }
  put(f.laneDir, 'Library/lane-only.bin');
  assert.equal(fileSystem.existsSync(filePath.join(f.baselineDir, 'Library')), false);
  assert.equal(f.baselineManifest.entries.some(({ path }) => path === 'Library'), false);
  put(f.laneDir, asset, 'class Hero { int health; }\n');
  const plan = f.plan();
  assert.deepEqual(plan.unityMetaAudit, { ok: true, issues: [] });
  assert.deepEqual(plan.entries.filter(({ action }) => action !== 'NOOP').map(({ path }) => path), [asset]);
  assert.equal(f.integrate(plan).status, 'COMPLETED');
  assert.equal(read(f.mainDir, asset).toString(), 'class Hero { int health; }\r\n');
  assert.deepEqual(read(f.mainDir, meta), Buffer.from(metaText(guid)));
  assert.equal(fileSystem.existsSync(filePath.join(f.mainDir, 'Library/lane-only.bin')), false);
  assert.ok(generated.every((file) => read(f.mainDir, file).toString() === 'main generated'));
});

test('Unity excludes root outputs and preserves nested source directories and project files', (t) => {
  const source = 'Assets/Build/Editor/Check.cs';
  const output = 'Build/output.exe';
  const nestedFiles = {
    [source]: 'class Check {}\r\n',
    [`${source}.meta`]: metaText(guid),
    'Assets/Build.meta': metaText(newGuid),
    'Assets/Build/Editor.meta': metaText(guid),
    'Assets/Build/Editor/Example.CSPROJ.LSCACHE': 'nested file',
    'Assets/Build/Editor/Example.CSPROJ.LSCACHE.meta': metaText(newGuid),
  };
  const globalExclusions = ['.git', '.plastic', 'node_modules', '.venv'].map((name) => `Assets/Build/${name}/excluded`);
  const f = projectFixture(t, { ...unityFiles, ...nestedFiles, [output]: 'main output',
    ...Object.fromEntries(globalExclusions.map((file) => [file, 'excluded'])) });
  for (const root of [f.laneDir, f.baselineDir]) {
    for (const file of [output, ...globalExclusions]) assert.equal(fileSystem.existsSync(filePath.join(root, file)), false, file);
    for (const file of Object.keys(nestedFiles)) assert.deepEqual(read(root, file), read(f.mainDir, file), file);
  }
  assert.deepEqual(f.stackEnvironment.metaAudit, { missingMeta: [], orphanedMeta: [], metaCount: 6 });
  put(f.laneDir, output, 'lane output');
  put(f.laneDir, source, 'class Check { int value; }\n');
  const plan = f.plan();
  assert.deepEqual(plan.unityMetaAudit, { ok: true, issues: [] });
  assert.equal(plan.entries.some(({ path }) => path === output || globalExclusions.includes(path)), false);
  assert.deepEqual(plan.entries.filter(({ action }) => action !== 'NOOP').map(({ path }) => path), [source]);
  const result = f.integrate(plan);
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.conflictDir, null);
  assert.deepEqual(read(f.mainDir, output), Buffer.from('main output'));
  for (const [file, contents] of Object.entries({ ...nestedFiles, [source]: 'class Check { int value; }\r\n' })) {
    assert.deepEqual(read(f.mainDir, file), Buffer.from(contents), file);
  }
});

test('Unity audits missing and orphaned meta files, new folders, and GUID changes', (t) => {
  const otherAsset = 'Assets/Scripts/Other.cs';
  const addedAsset = 'Assets/NewFolder/New.cs';
  const f = projectFixture(t, { ...unityFiles, [otherAsset]: 'class Other {}\n',
    [`${otherAsset}.meta`]: metaText(guid), 'Assets/Orphan.meta': metaText(guid), 'Assets/.hidden': '', 'Assets/Loose.txt': '' });
  assert.deepEqual(f.stackEnvironment.metaAudit,
    { missingMeta: ['Assets/Loose.txt'], orphanedMeta: ['Assets/Orphan.meta'], metaCount: 4 });
  fileSystem.unlinkSync(filePath.join(f.laneDir, meta));
  put(f.laneDir, addedAsset, 'class New {}\n');
  put(f.laneDir, `${otherAsset}.meta`, metaText(newGuid));
  const audit = f.plan().unityMetaAudit;
  assert.equal(audit.ok, false);
  const issues = audit.issues.map(({ type, path }) => `${type}:${path}`).sort();
  assert.deepEqual(issues, [
    `deletedMetaWithLiveAsset:${meta}`, `guidChanged:${otherAsset}.meta`,
    'newAssetWithoutMeta:Assets/NewFolder', `newAssetWithoutMeta:${addedAsset}`,
  ]);
  put(f.laneDir, 'Assets/NewFolder.meta', metaText(newGuid));
  put(f.laneDir, `${addedAsset}.meta`, metaText(guid));
  put(f.laneDir, meta, metaText(guid));
  put(f.laneDir, `${otherAsset}.meta`, metaText(guid));
  assert.deepEqual(f.plan().unityMetaAudit, { ok: true, issues: [] });
});

test('Unity integration recalculates GUID integrity before any Main or WAL write', (t) => {
  const f = projectFixture(t, unityFiles);
  put(f.laneDir, meta, metaText(newGuid));
  put(f.laneDir, asset, 'class Hero { int health; }\n');
  const plan = f.plan();
  const issues = [{ type: 'guidChanged', path: meta, baselineGuid: guid, laneGuid: newGuid }];
  assert.equal(plan.stack, 'Unity');
  assert.deepEqual(plan.unityMetaAudit, { ok: false, issues });
  for (const marker of [{ stack: undefined, unityMetaAudit: { ok: true, issues: [] } }, { unityMetaAudit: undefined }]) {
    assert.throws(() => f.integrate({ ...plan, ...marker }), { code: 'ERR_UNITY_META_INTEGRITY_FAILED', issues });
    assert.equal(fileSystem.existsSync(filePath.join(f.dataDir, 'projects', f.projectHash, 'rollback')), false);
    for (const [file, original] of Object.entries(unityFiles)) {
      assert.deepEqual(read(f.mainDir, file), Buffer.from(original), file);
    }
  }
});

test('Unity plan audit uses projected Main files for conflicts and noops', (t) => {
  const root = temp(t);
  // Tạo descriptor tệp cho các trường hợp audit metadata Unity.
  const file = (path) => ({ kind: 'file', path });
  const absent = { kind: 'absent' };
  const hero = file('Assets/Hero.cs');
  const heroMeta = file(`${hero.path}.meta`);
  // Chạy audit trên entries fixture với baseline và lane cùng thư mục gốc.
  const audit = (entries) => auditUnityMetaPlan({ entries }, { baselineDir: root, laneDir: root });
  assert.deepEqual(audit([
    { path: hero.path, action: 'CONFLICT', baseline: hero, lane: absent, main: hero },
    { path: heroMeta.path, action: 'APPLY_DELETE', baseline: heroMeta, lane: absent, main: heroMeta },
  ]), { ok: false, issues: [{ type: 'deletedMetaWithLiveAsset', path: heroMeta.path }] });
  assert.deepEqual(audit([
    { path: hero.path, action: 'APPLY_WRITE', baseline: absent, lane: hero, main: absent },
    { path: heroMeta.path, action: 'NOOP', baseline: absent, lane: absent, main: heroMeta },
  ]), { ok: true, issues: [] });
});

test('Unity integration blocks meta deletion when a conflict keeps the asset live on Main', (t) => {
  const f = projectFixture(t, unityFiles);
  fileSystem.unlinkSync(filePath.join(f.laneDir, asset));
  fileSystem.unlinkSync(filePath.join(f.laneDir, meta));
  const ownerBytes = Buffer.from('class Hero { int ownerEdit; }\r\n');
  put(f.mainDir, asset, ownerBytes);
  const plan = f.plan();
  assert.equal(plan.entries.find(({ path }) => path === asset).action, 'CONFLICT');
  assert.equal(plan.entries.find(({ path }) => path === meta).action, 'APPLY_DELETE');
  const issues = [{ type: 'deletedMetaWithLiveAsset', path: meta }];
  assert.deepEqual(plan.unityMetaAudit, { ok: false, issues });
  assert.throws(() => f.integrate(plan), { code: 'ERR_UNITY_META_INTEGRITY_FAILED', issues });
  assert.equal(fileSystem.existsSync(filePath.join(f.dataDir, 'projects', f.projectHash, 'rollback')), false);
  assert.deepEqual(read(f.mainDir, asset), ownerBytes);
  assert.deepEqual(read(f.mainDir, meta), Buffer.from(unityFiles[meta]));
});

test('stack setup rejects project-contained lanes and existing links to generated directories', async (t) => {
  const { prepareLaneStackEnvironment } = await import('../src/core/stack_adapter.mjs');
  const root = temp(t);
  const projectRoot = filePath.join(root, 'main');
  const laneDir = filePath.join(root, 'lane');
  const inside = filePath.join(projectRoot, 'child');
  fileSystem.mkdirSync(inside, { recursive: true });
  fileSystem.mkdirSync(laneDir);
  assert.throws(() => prepareLaneStackEnvironment({ laneDir: inside, projectRoot, stack: 'Unity' }),
    { code: 'ERR_WORKSPACE_INSIDE_PROJECT' });
  const linkType = Windows ? 'junction' : 'dir';
  const linkedLane = filePath.join(root, 'linked-lane');
  fileSystem.symlinkSync(laneDir, linkedLane, linkType);
  assert.throws(() => prepareLaneStackEnvironment({ laneDir: linkedLane, projectRoot, stack: 'Unity' }),
    { code: 'ERR_FS_UNSAFE_PATH' });
  fileSystem.symlinkSync(inside, filePath.join(laneDir, 'Library'), linkType);
  assert.throws(() => prepareLaneStackEnvironment({ laneDir, projectRoot, stack: 'Unity' }),
    { code: 'ERR_FS_UNSAFE_PATH' });
  assert.deepEqual(fileSystem.readdirSync(inside), []);
});

test('Python keeps a physical venv skeleton and syncs only the source change', (t) => {
  const generated = ['.venv/Lib/site.py', 'venv/Lib/site.py', '__PyCaChE__/app.cpython-312.pyc', '.pytest_cache/v',
    '.mypy_cache/v', '.ruff_cache/v', '.tox/v', '.eggs/v', 'example.EGG-INFO/PKG-INFO'];
  const f = projectFixture(t, { 'pyproject.toml': '[project]\nname="fixture"\n', 'app.py': 'print(1)\n', '.env': 'fixture only',
    ...Object.fromEntries(generated.map((file) => [file, 'main generated'])) });
  assert.equal(f.stack, 'Python');
  const { venvDir, expectedPythonPath } = f.stackEnvironment.isolatedPaths;
  assert.equal(venvDir, filePath.join(f.laneDir, '.venv'));
  assertPhysicalDirectory(venvDir, filePath.join(f.mainDir, '.venv'));
  assert.equal(expectedPythonPath, filePath.join(venvDir, Windows ? 'Scripts/python.exe' : 'bin/python'));
  assert.equal(f.baselineManifest.entries.some(({ path }) => path === '.venv'), false);
  for (const file of [...generated, '.env']) {
    assert.equal(fileSystem.existsSync(filePath.join(f.laneDir, file)), false, file);
    assert.equal(fileSystem.existsSync(filePath.join(f.baselineDir, file)), false, file);
    if (file !== '.env') put(f.laneDir, file, 'lane generated');
  }
  put(f.laneDir, 'app.py', 'print(2)\n');
  const plan = f.plan();
  assert.deepEqual(plan.entries.map(({ path }) => path), ['app.py', 'pyproject.toml']);
  assert.equal(f.integrate(plan).status, 'COMPLETED');
  assert.equal(read(f.mainDir, 'app.py').toString(), 'print(2)\n');
  assert.ok(generated.every((file) => read(f.mainDir, file).toString() === 'main generated'));
});

test('Native lanes recognize CMake and Cargo and isolate build outputs', (t) => {
  for (const marker of ['CMakeLists.txt', 'Cargo.toml']) {
    const f = projectFixture(t, { [marker]: '', 'main.cpp': 'int main() {}\n',
      'CMake-Build-debug/cache': '', 'target/debug/main': '', '.ah-native-build/artifact': '' });
    assert.equal(f.stack, 'Native');
    const { buildDir } = f.stackEnvironment.isolatedPaths;
    assert.equal(buildDir, filePath.join(f.laneDir, '.ah-native-build'));
    assertPhysicalDirectory(buildDir, filePath.join(f.mainDir, '.ah-native-build'));
    for (const file of ['CMake-Build-debug/cache', 'target/debug/main', '.ah-native-build/artifact']) {
      assert.equal(fileSystem.existsSync(filePath.join(f.laneDir, file)), false);
      assert.equal(fileSystem.existsSync(filePath.join(f.baselineDir, file)), false);
      put(f.laneDir, file);
    }
    assert.deepEqual(f.plan().entries.map(({ path }) => path), [marker, 'main.cpp']);
  }
});

test('Doctor reports Native and preserves the tool and guidance fields', async (t) => {
  const root = temp(t);
  const dataDir = filePath.join(root, 'data');
  const optionalTools = ['agy', 'codex', 'claude', 'git', 'cm'];
  const executables = Object.fromEntries(optionalTools.map((name) => [name, filePath.join(root, 'missing-tool.exe')]));
  put(root, 'Cargo.toml');
  const result = await runStartupDoctor({ projectRoot: root, dataDir, executables });
  assert.equal(result.stack, 'Native');
  assert.deepEqual(result.detectedStacks, ['Native']);
  assert.deepEqual(result.tools.map(({ name }) => name), ['node', ...optionalTools]);
  assert.deepEqual(result.guidance.map(({ type }) => type), Windows ? ['OWNER-ONLY'] : []);
});

test('workspace stack overrides and legacy v1 manifests retain the requested sync behavior', (t) => {
  const files = { [unityMarker]: '', 'UserSettings/config': '' };
  const legacy = projectFixture(t, files, { stackAware: false });
  assert.equal(legacy.baselineManifest.stack, undefined);
  assert.equal(fileSystem.existsSync(filePath.join(legacy.laneDir, 'Library')), false);
  assert.ok(legacy.plan().entries.some(({ path }) => path === 'UserSettings/config'));
  const explicit = projectFixture(t, files, { stack: 'Python' });
  assert.equal(explicit.baselineManifest.stack, 'Python');
  assert.equal(explicit.stackEnvironment.isolatedPaths.venvDir, filePath.join(explicit.laneDir, '.venv'));
  assert.equal(fileSystem.existsSync(filePath.join(explicit.laneDir, 'Library')), false);
});

test('project open and active scan expose stable Plastic, Git and no-VCS metadata across restart', (t) => {
  const root = temp(t);
  const plastic = filePath.join(root, 'plastic');
  const git = filePath.join(root, 'git');
  const plain = filePath.join(root, 'plain');
  fileSystem.mkdirSync(filePath.join(plastic, '.plastic'), { recursive: true });
  put(plastic, unityMarker);
  put(plastic, 'package.json', '{}');
  put(git, '.git', 'gitdir: ../fixture-worktree');
  put(git, 'requirements.txt');
  put(filePath.join(git, 'child'), 'Makefile');
  put(plain, 'README.md');
  const cases = [
    [plastic, { vcsType: 'plastic', vcsRoot: plastic, stack: 'Unity', detectedStacks: ['Unity', 'Node'] }],
    [filePath.join(git, 'child'), { vcsType: 'git', vcsRoot: git, stack: 'Native', detectedStacks: ['Native'] }],
    [plain, { vcsType: 'none', vcsRoot: null, stack: 'UNKNOWN', detectedStacks: [] }],
  ];
  const credentials = { username: 'owner', password: 'fixture' };
  const options = { repoRoot: plain, dataDir: filePath.join(root, 'data'), expectedPassword: credentials.password };
  // So từng trường metadata với kết quả mong đợi của ca thử.
  const assertMetadata = (project, expected) => {
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(project[key], value, key);
  };
  let before;
  const first = createHarnessEngine(options);
  try {
    const { token } = first.login(credentials);
    for (const [projectPath, expected] of cases) {
      assertMetadata(scanProjectRulesAndSkillsSync(projectPath), expected);
      const opened = first.openProject(token, { projectPath });
      assert.equal(opened.ok, true);
      assertMetadata(opened.project, expected);
      assertMetadata(first.getActiveProjectScan(), expected);
    }
    assert.equal(first.openProject(token, { projectPath: plastic }).ok, true);
    before = first.getActiveProjectScan();
    assertMetadata(before, cases[0][1]);
  } finally { first.close(); }
  const second = createHarnessEngine(options);
  try {
    assert.deepEqual(second.getActiveProjectScan(), before);
    fileSystem.renameSync(plastic, filePath.join(root, 'moved-plastic'));
    assertMetadata(second.getActiveProjectScan(), cases[2][1]);
  } finally { second.close(); }
});

/**
 * Tạo timeline cũ, archive bằng janitor rồi chuyển fixture cho callback kiểm tra.
 * @param {import('node:test').TestContext} t Ngữ cảnh test quản lý DB và thư mục tạm.
 * @param {Function} check Callback assertion nhận dữ liệu archive cùng clock fixture.
 * @returns {Promise<void>} Hoàn tất bước chuẩn bị và callback kiểm tra.
 * @throws {AssertionError} Khi janitor không archive đúng trạng thái mong đợi.
 */
async function withArchiveFixture(t, check) {
  const root = temp(t);
  const dataDir = filePath.join(root, 'data');
  const archiveDir = filePath.join(root, 'archives');
  const { db, close } = openHarnessDatabase({ dataDir });
  const taskId = 'task-archive';
  let now = Date.parse('2026-11-27T12:00:00Z');
  let janitor;
  try {
    const old = new Date(now - 15 * 86400000).toISOString();
    db.prepare(`INSERT INTO tasks (task_id,client_request_id,payload_sha256,title,prompt,task_type,status,
      recommended_slots_json,required_cto_domains_json,created_at)
      VALUES (?,'request-archive',?,'Archive fixture','','UI_ONLY','INTEGRATED','[]','[]',?)`).run(taskId, 'a'.repeat(64), old);
    db.prepare(`INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,
      candidate_revision,diff_summary,status,integrated_receipt_json,updated_at)
      VALUES ('lane-archive',?,'EXECUTOR','gpt-6.2-sol','high',1,'[]','rev','','INTEGRATED',?,?)`)
      .run(taskId, JSON.stringify({ integratedAt: old }), old);
    const insert = db.prepare(`INSERT INTO timeline_events (step_id, task_id, lane_id, step_index, role, actor_id, model, effort, duration_ms, tokens_used,
      tools_called_json, event_marker, candidate_revision, source_ref, created_at) VALUES
      (?,?,'lane-archive',?,'EXECUTOR','agent','gpt-6.2-sol','high',?,0,'[]','NORMAL','rev','api',?)`);
    for (let index = 1; index <= 3; index++) insert.run(`step-${index}`, taskId, index, index * 10, old);
    // Đọc timeline theo rowid và trả bản sao dễ so sánh trong assertion.
    const hotRows = () => db.prepare('SELECT rowid,* FROM timeline_events ORDER BY rowid').all().map((row) => ({ ...row }));
    const initial = hotRows();
    const insertRow = db.prepare(`INSERT INTO timeline_events (rowid,${Object.keys(initial[0]).slice(1).join(',')})
      VALUES (${Object.keys(initial[0]).map(() => '?').join(',')})`);
    // Chèn lại các hàng gốc, có thể dịch rowid để mô phỏng lần ingest mới.
    const reingest = (offset = 0) => {
      for (const row of initial) insertRow.run(...Object.values({ ...row, rowid: row.rowid + offset }));
    };
    janitor = openStorageJanitor({ dbPath: filePath.join(dataDir, 'harness_state.db'), archiveDir, /* Dùng đồng hồ fixture để janitor xác định tuổi của timeline. */ now: () => now });
    const first = await janitor.runOnce();
    assert.equal(first.prunedRows, initial.length);
    assert.deepEqual(hotRows(), []);
    const [catalog] = janitor.archiveCatalog(taskId);
    assert.equal(catalog.state, 'PRUNED');
    assert.equal(first.archiveId, catalog.archive_id);
    // Tiến đồng hồ janitor thêm một giây và trả thời điểm mới.
    const advance = () => { now += 1000; return now; };
    await check({ db, janitor, catalog, initial, hotRows, reingest, taskId, archiveDir, advance, now: advance() });
  } finally {
    await janitor?.close();
    close();
  }
}

test('RK-031 prunes exact re-ingestion using the original PRUNED catalog and archive', async (t) => {
  await withArchiveFixture(t, async ({ janitor, catalog, initial, hotRows, reingest, taskId, archiveDir, now }) => {
    const archive = read(archiveDir, catalog.archive_path);
    reingest();
    assert.deepEqual(hotRows(), initial);
    assert.deepEqual(await janitor.runOnce(), {
      archivedRows: 0, prunedRows: initial.length, deferred: false, archiveId: catalog.archive_id,
    });
    assert.deepEqual(hotRows(), []);
    assert.deepEqual(await janitor.readArchives({ taskId }), initial);
    assert.deepEqual(janitor.archiveCatalog(taskId).map((row) => ({ ...row })),
      [{ ...catalog, pruned_at_utc: new Date(now).toISOString() }]);
    assert.deepEqual(fileSystem.readdirSync(archiveDir), [catalog.archive_path]);
    assert.deepEqual(read(archiveDir, catalog.archive_path), archive);
  });
});

test('RK-031 with new rowids keeps one logical archived step and selects the latest catalog version', async (t) => {
  await withArchiveFixture(t, async ({ db, janitor, catalog, initial, hotRows, reingest, taskId, advance }) => {
    reingest(20);
    const exact = hotRows();
    const next = await janitor.runOnce();
    assert.equal(next.prunedRows, initial.length);
    assert.notEqual(next.archiveId, catalog.archive_id);
    assert.deepEqual(await janitor.readArchives({ taskId }), exact);
    reingest(10);
    db.prepare('UPDATE timeline_events SET duration_ms=999 WHERE step_id=?').run(initial[0].step_id);
    const updated = hotRows();
    assert.equal((await janitor.runOnce()).prunedRows, initial.length);
    assert.deepEqual(hotRows(), []);
    assert.deepEqual(await janitor.readArchives({ taskId }), updated);
    advance();
    reingest();
    assert.equal((await janitor.runOnce()).archiveId, catalog.archive_id);
    assert.deepEqual(hotRows(), []);
    assert.deepEqual(await janitor.readArchives({ taskId }), initial);
  });
});

for (const drift of ['hot payload', 'task eligibility']) {
  test(`RK-031 preserves hot and archived data when ${drift} changes after archive verification starts`, async (t) => {
    await withArchiveFixture(t, async ({ db, janitor, catalog, initial, hotRows, reingest, taskId, archiveDir }) => {
      reingest();
      const file = filePath.join(archiveDir, catalog.archive_path);
      const open = fileSystemPromises.open;
      let archiveOpens = 0;
      let hotAfterDrift;
      const mock = t.mock.method(fileSystemPromises, 'open', async (target, ...options) => {
        if (target === file && ++archiveOpens === 2) {
          if (drift === 'hot payload') db.prepare('UPDATE timeline_events SET duration_ms=999 WHERE step_id=?').run(initial[0].step_id);
          else db.prepare("UPDATE tasks SET status='CREATED' WHERE task_id=?").run(taskId);
          hotAfterDrift = hotRows();
        }
        return open(target, ...options);
      });
      try {
        assert.deepEqual(await janitor.runOnce(), {
          archivedRows: 0, prunedRows: 0, deferred: true, archiveId: catalog.archive_id,
        });
      } finally { mock.mock.restore(); }
      assert.equal(archiveOpens, 2);
      assert.deepEqual(hotRows(), hotAfterDrift);
      assert.deepEqual(janitor.archiveCatalog(taskId), [catalog]);
      assert.deepEqual(await janitor.readArchives({ taskId }), initial);
    });
  });
}
