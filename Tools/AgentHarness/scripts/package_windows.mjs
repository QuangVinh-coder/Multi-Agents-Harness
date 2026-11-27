import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const defaultSourceRoot = fileURLToPath(new URL('../', import.meta.url));
const MANIFEST = 'RELEASE_MANIFEST.json';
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

function packageFiles(directory) {
  const relativePaths = [];
  function walk(current, prefix) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (!prefix && (entry.name === MANIFEST || entry.name === 'data')) continue;
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolutePath = path.join(current, entry.name);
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
    sha256: createHash('sha256').update(fs.readFileSync(path.join(directory, relativePath))).digest('hex'),
  }));
}

function isWithin(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export function packageWindowsPortable({
  sourceRoot = defaultSourceRoot,
  outDir,
  releaseStage = 'CANDIDATE_PRE_CTO',
  ticketId = 'TASK-2026-1126-HARNESS-M2',
  candidateRevision = 'HEAD',
  ctoApprovals = [],
} = {}) {
  if (typeof outDir !== 'string' || outDir.trim() === '') throw new TypeError('An output directory is required');
  const source = fs.realpathSync(sourceRoot);
  const resolvedOutDir = path.resolve(outDir);
  if (isWithin(resolvedOutDir, source)
    || ['src', 'scripts', 'data'].some((name) => isWithin(path.join(source, name), resolvedOutDir))) {
    throw new Error('The package directory overlaps an input directory');
  }
  fs.mkdirSync(resolvedOutDir, { recursive: true });
  const output = fs.realpathSync(resolvedOutDir);
  if (isWithin(output, source)
    || ['src', 'scripts', 'data'].some((name) => isWithin(path.join(source, name), output))) {
    throw new Error('The package directory overlaps an input directory');
  }
  for (const file of ['package.json', 'README.md']) {
    fs.copyFileSync(path.join(source, file), path.join(output, file));
  }
  for (const directory of ['src', 'scripts']) {
    fs.cpSync(path.join(source, directory), path.join(output, directory), { recursive: true });
  }
  fs.writeFileSync(path.join(output, 'Start-AgentHarness.cmd'), START_LAUNCHER, 'utf8');
  fs.writeFileSync(path.join(output, 'Launch-AgentHarness-GUI.vbs'), GUI_LAUNCHER, 'utf8');
  const files = packageFiles(output);
  const packageHash = createHash('sha256');
  for (const file of files) packageHash.update(`${file.path}\n${file.sha256}\n`);
  const manifest = {
    appName: 'AgentHarness-Windows-Portable', version: '2.0.0', releaseStage, ticketId,
    candidateRevision, ctoApprovals, fileCount: files.length, files,
    packageSha256: packageHash.digest('hex'), packagedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(output, MANIFEST), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: {
    'out-dir': { type: 'string' }, stage: { type: 'string' }, revision: { type: 'string' },
  } });
  const outDir = values['out-dir'] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'AgentHarness-Release-'));
  try {
    const manifest = packageWindowsPortable({
      outDir, releaseStage: values.stage, candidateRevision: values.revision,
    });
    console.log(JSON.stringify({ outDir: path.resolve(outDir), ...manifest }, null, 2));
  } catch (error) {
    if (values['out-dir'] === undefined) fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 3 });
    console.error(error);
    process.exitCode = 1;
  }
}
