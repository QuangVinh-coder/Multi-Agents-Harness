/** Đóng gói cây Harness cho Windows và ghi danh sách mã băm để kiểm tra bản phát hành. */
import fileSystem from 'node:fs';
import os from 'node:os';
import filePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { loadFrontendDistribution, verifyFrontendDistributionTree } from '../src/controllers/frontend_distribution.mjs';
import { resolveRealPathFromNearestExistingPath } from '../src/core/safe_file_system_operation.mjs';

const defaultSourceRoot = fileURLToPath(new URL('../', import.meta.url));
const MANIFEST = 'RELEASE_MANIFEST.json';
const WINDOWS_M4_GUARD_SOURCE = 'windows_m4_guard.c';
const WINDOWS_M4_GUARD_EXECUTABLE = 'windows_m4_guard.exe';
// Launcher tìm server theo vị trí của chính nó để bản Portable chạy được từ thư mục bất kỳ.
const START_LAUNCHER = [
  '@echo off',
  'setlocal',
  'set "HARNESS_OPEN_BROWSER=1"',
  'node "%~dp0src\\server.mjs"',
  'if errorlevel 1 pause',
  '',
].join('\r\n');
const GUI_LAUNCHER = [
  'Option Explicit',
  'Dim shell, files, launcher',
  'Set shell = CreateObject("WScript.Shell")',
  'Set files = CreateObject("Scripting.FileSystemObject")',
  'launcher = files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "Start-AgentHarness.cmd")',
  'shell.Run Chr(34) & launcher & Chr(34), 7, False',
  '',
].join('\r\n');

/** Tính SHA-256 cho từng tệp gói và trả danh sách đã sắp xếp.
 * @param {string} directory Thư mục gói cần kiểm.
 * @returns {{path: string, sha256: string}[]} Danh sách tệp ghi vào manifest.
 * @throws Khi có mục không phải tệp/thư mục hoặc không đọc được tệp.
 */
function packageFiles(directory) {
  const relativePaths = [];
  /** Đi qua cây thư mục và thêm đường dẫn tương đối của từng tệp hợp lệ. */
  function walk(current, prefix) {
    for (const entry of fileSystem.readdirSync(current, { withFileTypes: true })) {
      if (!prefix && (entry.name === MANIFEST || entry.name === 'data')) continue;
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolutePath = filePath.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(absolutePath, relativePath);
      } else if (entry.isFile()) {
        relativePaths.push(relativePath);
      } else {
        throw new Error(`Unsupported package entry ${relativePath}`);
      }
    }
  }
  walk(directory, '');
  return relativePaths.sort().map((relativePath) => ({
    path: relativePath,
    sha256: createHash('sha256').update(fileSystem.readFileSync(filePath.join(directory, relativePath))).digest('hex'),
  }));
}

/** Cho biết đường dẫn cần kiểm tra có nằm trong thư mục cha hoặc trùng với nó. */
function isWithin(parent, candidate) {
  const relativePath = filePath.relative(parent, candidate);
  if (relativePath === '') return true;
  if (relativePath === '..' || relativePath.startsWith(`..${filePath.sep}`)) return false;
  return !filePath.isAbsolute(relativePath);
}

/** Chặn đích trùng hoặc chứa gốc nguồn. Cũng chặn đích trùng hoặc nằm dưới src, scripts hay data. */
function assertPackageDirectoryIsSeparate(source, output) {
  const copiedDirectories = ['src', 'scripts', 'data', 'frontend'];
  const overlapsSource = isWithin(output, source)
    || copiedDirectories.some((name) => isWithin(filePath.join(source, name), output));
  if (overlapsSource) {
    throw new Error('The package directory overlaps an input directory');
  }
}

/** Tìm toolchain Windows đã được xác minh cho helper Job mà không cần gói npm ngoài. */
function resolveWindowsGuardToolchain() {
  if (process.platform !== 'win32') throw new Error('ERR_WINDOWS_M4_GUARD_REQUIRES_WINDOWS');
  const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
  const sdkVersion = '10.0.26100.0';
  const visualStudioRoots = [
    filePath.join(programFilesX86, 'Microsoft Visual Studio', '2022', 'BuildTools', 'VC', 'Tools', 'MSVC'),
    filePath.join(programFiles, 'Microsoft Visual Studio', '2022', 'Community', 'VC', 'Tools', 'MSVC'),
  ];
  const visualStudioToolRoots = visualStudioRoots.flatMap((root) => {
    if (!fileSystem.existsSync(root)) return [];
    return fileSystem.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('14.44.'))
      .map((entry) => filePath.join(root, entry.name));
  });
  visualStudioToolRoots.sort((left, right) => right.localeCompare(left, 'en', { numeric: true }));
  const sdkRoot = filePath.join(programFilesX86, 'Windows Kits', '10');
  const sdkIncludeRoot = filePath.join(sdkRoot, 'Include', sdkVersion);
  const sdkLibraryRoot = filePath.join(sdkRoot, 'Lib', sdkVersion);

  for (const toolRoot of visualStudioToolRoots) {
    const compilerPath = filePath.join(toolRoot, 'bin', 'Hostx64', 'x64', 'cl.exe');
    const linkerDirectory = filePath.dirname(compilerPath);
    const sdkToolDirectory = filePath.join(sdkRoot, 'bin', sdkVersion, 'x64');
    const includeDirectories = [
      filePath.join(toolRoot, 'include'),
      filePath.join(sdkIncludeRoot, 'ucrt'),
      filePath.join(sdkIncludeRoot, 'shared'),
      filePath.join(sdkIncludeRoot, 'um'),
      filePath.join(sdkIncludeRoot, 'winrt'),
    ];
    const libraryDirectories = [
      filePath.join(toolRoot, 'lib', 'x64'),
      filePath.join(sdkLibraryRoot, 'ucrt', 'x64'),
      filePath.join(sdkLibraryRoot, 'um', 'x64'),
    ];
    if (!fileSystem.existsSync(compilerPath) || !includeDirectories.every((directory) => fileSystem.existsSync(directory)) ||
      !libraryDirectories.every((directory) => fileSystem.existsSync(directory))) continue;
    return {
      compilerPath,
      environment: {
        ...process.env,
        PATH: [linkerDirectory, sdkToolDirectory, process.env.PATH].filter(Boolean).join(filePath.delimiter),
        INCLUDE: includeDirectories.join(filePath.delimiter),
        LIB: libraryDirectories.join(filePath.delimiter),
      },
    };
  }
  throw new Error('ERR_WINDOWS_M4_GUARD_MSVC_14_44_SDK_10_0_26100_UNAVAILABLE');
}

/** Chép cây Portable từng mục để hỗ trợ thư mục nguồn có tên Unicode trên Windows. */
function copyPackageTree(sourceDirectory, destinationDirectory) {
  fileSystem.mkdirSync(destinationDirectory, { recursive: true });
  // Duyệt bằng đường dẫn Node để tránh lỗi bỏ qua cây nguồn Unicode của fs.cpSync trên Node 24.
  for (const entry of fileSystem.readdirSync(sourceDirectory, { withFileTypes: true })) {
    const installedDependencyDirectory = ['node', 'modules'].join('_');
    if (entry.name.toLowerCase() === installedDependencyDirectory || /\.(?:ts|tsx|mts|cts)$/iu.test(entry.name)) continue;
    const sourcePath = filePath.join(sourceDirectory, entry.name);
    const destinationPath = filePath.join(destinationDirectory, entry.name);
    if (entry.isDirectory()) {
      copyPackageTree(sourcePath, destinationPath);
    } else if (entry.isFile()) {
      fileSystem.copyFileSync(sourcePath, destinationPath);
    } else {
      throw new Error('ERR_PACKAGE_SOURCE_ENTRY_UNSAFE');
    }
  }
}

/** Biên dịch duy nhất nguồn C của helper vào gói bằng MSVC 14.44 và SDK 10.0.26100.0. */
function compileWindowsGuard(scriptsDirectory) {
  const sourcePath = filePath.join(scriptsDirectory, WINDOWS_M4_GUARD_SOURCE);
  const executablePath = filePath.join(scriptsDirectory, WINDOWS_M4_GUARD_EXECUTABLE);
  if (!fileSystem.existsSync(sourcePath)) throw new Error('ERR_WINDOWS_M4_GUARD_SOURCE_MISSING');
  fileSystem.rmSync(executablePath, { force: true });
  const toolchain = resolveWindowsGuardToolchain();
  const buildDirectory = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'harness-m4-guard-build-'));
  const stagedExecutablePath = filePath.join(buildDirectory, WINDOWS_M4_GUARD_EXECUTABLE);
  try {
    fileSystem.copyFileSync(sourcePath, filePath.join(buildDirectory, WINDOWS_M4_GUARD_SOURCE));
    const result = spawnSync(toolchain.compilerPath, [
      '/nologo', '/W4', '/WX', '/O2', '/MT', '/TC',
      '/Fowindows_m4_guard.obj', WINDOWS_M4_GUARD_SOURCE,
      '/link', '/SUBSYSTEM:CONSOLE', '/MANIFEST:NO', '/OUT:' + WINDOWS_M4_GUARD_EXECUTABLE,
    ], { cwd: buildDirectory, env: toolchain.environment, encoding: 'utf8', shell: false, windowsHide: true });
    if (result.error || result.status !== 0 || !fileSystem.existsSync(stagedExecutablePath)) {
      const compilerOutput = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
      const failureDetail = result.error?.message ?? (compilerOutput || 'compiler returned a failure status');
      throw new Error(`ERR_WINDOWS_M4_GUARD_COMPILE_FAILED: ${failureDetail}`);
    }
    fileSystem.copyFileSync(stagedExecutablePath, executablePath);
  } finally {
    fileSystem.rmSync(buildDirectory, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Biên dịch helper Win32 nếu thiếu hoặc nguồn C mới hơn; không chạy lại khi bản đã khớp. */
export function ensureWindowsGuardExecutable(scriptsDirectory = filePath.join(defaultSourceRoot, 'scripts')) {
  const sourcePath = filePath.join(scriptsDirectory, WINDOWS_M4_GUARD_SOURCE);
  const executablePath = filePath.join(scriptsDirectory, WINDOWS_M4_GUARD_EXECUTABLE);
  if (!fileSystem.existsSync(sourcePath)) throw new Error('ERR_WINDOWS_M4_GUARD_SOURCE_MISSING');
  if (fileSystem.existsSync(executablePath)) {
    const sourceStats = fileSystem.statSync(sourcePath);
    const executableStats = fileSystem.statSync(executablePath);
    if (executableStats.isFile() && executableStats.size > 0 && executableStats.mtimeMs >= sourceStats.mtimeMs) {
      return { compiled: false, executablePath };
    }
  }
  compileWindowsGuard(scriptsDirectory);
  return { compiled: true, executablePath };
}

/**
 * Chép mã và launcher vào `outDir`, ghi manifest rồi trả manifest đó cho bên đóng gói.
 * @param {object} options Nguồn, đích và thông tin revision sẽ ghi vào manifest.
 * @param {string} options.outDir Thư mục dành cho bản Portable, nằm ngoài các cây nguồn được chép.
 * @throws Khi thiếu đích, đích chồng lấn nguồn hoặc thao tác đọc/ghi tệp thất bại.
 */
export function packageWindowsPortable({
  sourceRoot = defaultSourceRoot,
  outDir,
  releaseStage = 'CANDIDATE_PRE_CTO',
  ticketId = 'TASK-2026-1126-HARNESS-M2',
  candidateRevision = 'HEAD',
  ctoApprovals = [],
} = {}) {
  if (typeof outDir !== 'string' || outDir.trim() === '') throw new TypeError('An output directory is required');
  const source = fileSystem.realpathSync(sourceRoot);
  const frontendDirectory = filePath.join(source, 'frontend', 'dist');
  verifyFrontendDistributionTree(loadFrontendDistribution(frontendDirectory));
  const resolvedOutDir = filePath.resolve(outDir);
  assertPackageDirectoryIsSeparate(source, resolvedOutDir);
  assertPackageDirectoryIsSeparate(source, resolveRealPathFromNearestExistingPath(resolvedOutDir));
  fileSystem.mkdirSync(resolvedOutDir, { recursive: true });
  // Kiểm tra lại vị trí thật sau khi mở thư mục để phát hiện đích đi qua liên kết.
  const output = fileSystem.realpathSync(resolvedOutDir);
  assertPackageDirectoryIsSeparate(source, output);
  if (fileSystem.readdirSync(output).length) throw new Error('Thư mục đóng gói Windows Portable phải trống.');
  for (const file of ['package.json', 'README.md']) {
    fileSystem.copyFileSync(filePath.join(source, file), filePath.join(output, file));
  }
  for (const directory of ['src', 'scripts']) {
    copyPackageTree(filePath.join(source, directory), filePath.join(output, directory));
  }
  copyPackageTree(frontendDirectory, filePath.join(output, 'dist'));
  compileWindowsGuard(filePath.join(output, 'scripts'));
  fileSystem.writeFileSync(filePath.join(output, '.portable'), JSON.stringify({ portable: true, version: '2.0.0' }) + '\n', 'utf8');
  fileSystem.writeFileSync(filePath.join(output, 'Start-AgentHarness.cmd'), START_LAUNCHER, 'utf8');
  fileSystem.writeFileSync(filePath.join(output, 'Launch-AgentHarness-GUI.vbs'), GUI_LAUNCHER, 'utf8');
  const files = packageFiles(output);
  const packageHash = createHash('sha256');
  for (const file of files) packageHash.update(`${file.path}\n${file.sha256}\n`);
  const manifest = {
    appName: 'AgentHarness-Windows-Portable', version: '2.0.0', releaseStage, ticketId,
    candidateRevision, ctoApprovals, fileCount: files.length, files,
    packageSha256: packageHash.digest('hex'), packagedAt: new Date().toISOString(),
  };
  fileSystem.writeFileSync(filePath.join(output, MANIFEST), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: {
    'build-guard': { type: 'boolean', default: false },
    'out-dir': { type: 'string' }, stage: { type: 'string' }, revision: { type: 'string' },
  } });
  if (values['build-guard']) {
    try {
      const result = ensureWindowsGuardExecutable();
      console.log(JSON.stringify({ ok: true, ...result }, null, 2));
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  } else {
    const outDir = values['out-dir'] ?? fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'AgentHarness-Release-'));
    try {
      const manifest = packageWindowsPortable({
        outDir, releaseStage: values.stage, candidateRevision: values.revision,
      });
      console.log(JSON.stringify({ outDir: filePath.resolve(outDir), ...manifest }, null, 2));
    } catch (error) {
      if (values['out-dir'] === undefined) fileSystem.rmSync(outDir, { recursive: true, force: true, maxRetries: 3 });
      console.error(error);
      process.exitCode = 1;
    }
  }
}
