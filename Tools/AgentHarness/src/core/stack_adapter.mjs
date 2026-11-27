import fs from 'node:fs';
import path from 'node:path';
import {
  fsError, inspectTreePath, isPathWithin, lstatOrMissing, pathKey, readTreeFile,
  reparsePoints, requirePhysicalDirectory, windows,
} from './fs_safe.mjs';

const stackMarkers = [
  ['Unity', ['ProjectSettings/ProjectVersion.txt']],
  ['Node', ['package.json']],
  ['Python', ['pyproject.toml', 'requirements.txt', 'setup.py']],
  ['Native', ['CMakeLists.txt', 'Cargo.toml', 'Makefile']],
];
const globalExcludedDirs = new Set(['.git', '.plastic', 'node_modules', '.venv']);
const legacyGeneratedDirs = ['library', 'temp', 'logs', 'obj'];
const baseDirs = [...globalExcludedDirs, ...legacyGeneratedDirs];
const rootUnityExcludedDirs = new Set([
  ...legacyGeneratedDirs, 'build', 'builds', 'usersettings', '.vs', 'memorycaptures', 'recordings',
]);
const unityRootFileRegex = /\.(?:csproj|sln|csproj\.lscache)$/i;
const stackExclusions = new Map([
  ['Unity', { dirs: rootUnityExcludedDirs, files: [unityRootFileRegex] }],
  ['Python', { dirs: ['venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.eggs'],
    dirPattern: /\.egg-info$/ }],
  ['Native', { dirs: ['target', '.ah-native-build'], dirPattern: /^cmake-build-/ }],
].map(([stack, { dirs, files = [], dirPattern }]) => [stack, {
  excludedDirs: new Set([...baseDirs, ...dirs]), excludedFileRegexes: files, dirPattern,
}]));
const baseExclusions = { excludedDirs: new Set(baseDirs), excludedFileRegexes: [] };
const metaSuffix = /\.meta$/i;
const assetsPrefix = pathKey('Assets/');

export function detectProjectStack(projectRoot) {
  try {
    const rootEntries = fs.readdirSync(projectRoot, { withFileTypes: true });
    const isFile = (name) => {
      try {
        return fs.statSync(path.join(projectRoot, name), { throwIfNoEntry: false })?.isFile();
      } catch (error) {
        if (error.code !== 'ENOTDIR') throw error;
        return false;
      }
    };
    const nativeProjects = rootEntries.map(({ name }) => name)
      .filter((name) => /\.vcxproj$/i.test(name) && isFile(name)).sort();
    const markers = [];
    const detectedStacks = [];
    for (const [stack, candidates] of stackMarkers) {
      const matches = candidates.filter(isFile);
      if (stack === 'Native') matches.push(...nativeProjects);
      if (matches.length) {
        detectedStacks.push(stack);
        markers.push(...matches);
      }
    }
    return { stack: detectedStacks[0] ?? 'UNKNOWN', detectedStacks, markers };
  } catch (cause) {
    throw fsError('ERR_DOCTOR_PROJECT_UNAVAILABLE', {}, cause);
  }
}

export function getStackExclusions(stack) {
  const { excludedDirs, excludedFileRegexes } = stackExclusions.get(stack) ?? baseExclusions;
  return { excludedDirs: new Set(excludedDirs), excludedFileRegexes: [...excludedFileRegexes] };
}

export function isStackExcludedPath(relativePath, stack, entryType) {
  const parts = relativePath.toLowerCase().split('/');
  const leaf = parts.at(-1);
  if (stack === 'Unity') {
    return parts.some((name) => globalExcludedDirs.has(name)) ||
      ((parts.length > 1 || entryType !== 'file') && rootUnityExcludedDirs.has(parts[0])) ||
      (parts.length === 1 && entryType !== 'directory' && unityRootFileRegex.test(parts[0]));
  }
  const { excludedDirs, excludedFileRegexes, dirPattern } = stackExclusions.get(stack) ?? baseExclusions;
  if (baseExclusions.excludedDirs.has(leaf)) return true;
  const directories = entryType === 'file' ? parts.slice(0, -1) : parts;
  return directories.some((name) => excludedDirs.has(name) || dirPattern?.test(name)) ||
    (entryType !== 'directory' && excludedFileRegexes.some((pattern) => pattern.test(leaf)));
}

function physicalDirectory(directory) {
  const resolved = requirePhysicalDirectory(directory);
  if (reparsePoints([resolved]).size) throw fsError('ERR_FS_UNSAFE_PATH', { path: directory });
  return resolved;
}

function createLaneDirectory(laneDir, name) {
  const directory = path.join(laneDir, name);
  if (!lstatOrMissing(directory)) fs.mkdirSync(directory, { recursive: true });
  return physicalDirectory(directory);
}

export function prepareLaneStackEnvironment({ laneDir, projectRoot, stack }) {
  const lane = requirePhysicalDirectory(laneDir);
  const project = fs.realpathSync.native(projectRoot);
  if (isPathWithin(project, lane) || isPathWithin(lane, project)) {
    throw fsError('ERR_WORKSPACE_INSIDE_PROJECT', { path: laneDir });
  }
  if (reparsePoints([lane]).size) throw fsError('ERR_FS_UNSAFE_PATH', { path: laneDir });
  if (stack === 'Unity') {
    const libraryDir = createLaneDirectory(lane, 'Library');
    return { stack, isolatedPaths: { libraryDir }, metaAudit: auditUnityMetaPairs(lane) };
  }
  if (stack === 'Python') {
    const venvDir = createLaneDirectory(lane, '.venv');
    const expectedPythonPath = path.join(venvDir, windows ? 'Scripts/python.exe' : 'bin/python');
    return { stack, isolatedPaths: { venvDir, expectedPythonPath } };
  }
  if (stack === 'Native') {
    const buildDir = createLaneDirectory(lane, '.ah-native-build');
    return { stack, isolatedPaths: { buildDir } };
  }
  return { stack, isolatedPaths: {} };
}

function isUnityAsset(relativePath) {
  return pathKey(relativePath).startsWith(assetsPrefix) && !metaSuffix.test(relativePath) &&
    !relativePath.split('/').slice(1).some((name) => name.startsWith('.'));
}

export function auditUnityMetaPairs(laneDir) {
  const assets = inspectTreePath(laneDir, 'Assets');
  const entries = new Map();
  function scan(directory, relativeDir) {
    const items = fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() || entry.isDirectory());
    const targets = items.map(({ name }) => path.join(directory, name));
    const reparse = reparsePoints(targets);
    for (const [index, entry] of items.entries()) {
      if (reparse.has(targets[index])) continue;
      const relativePath = `${relativeDir}/${entry.name}`;
      entries.set(pathKey(relativePath), { relativePath, file: entry.isFile() });
      if (entry.isDirectory()) scan(requirePhysicalDirectory(targets[index]), relativePath);
    }
  }
  if (assets.kind === 'directory') scan(assets.target, assets.path);
  const missingMeta = [];
  const orphanedMeta = [];
  let metaCount = 0;
  for (const [key, { relativePath, file }] of entries) {
    if (file && metaSuffix.test(relativePath)) {
      metaCount++;
      if (!entries.has(key.slice(0, -5))) orphanedMeta.push(relativePath);
    } else if (isUnityAsset(relativePath) && !entries.get(`${key}.meta`)?.file) {
      missingMeta.push(relativePath);
    }
  }
  return { missingMeta: missingMeta.sort(), orphanedMeta: orphanedMeta.sort(), metaCount };
}

export function extractUnityMetaGuid(bytesOrText) {
  const match = /^[\t ]*guid:[\t ]*([0-9a-f]{32})[\t ]*\r?$/im.exec(String(bytesOrText).replace(/^\uFEFF/u, ''));
  return match?.[1].toLowerCase() ?? null;
}

export function auditUnityMetaPlan(plan, { baselineDir, laneDir, mainDir = plan.mainDir ?? laneDir }) {
  const issues = [];
  const liveFiles = new Set();
  const liveParents = new Set();
  const appliesWrite = (action) => action === 'APPLY_WRITE' || action === 'APPLY_CASE_RENAME';
  for (const { action, lane, main } of plan.entries) {
    if (action === 'APPLY_DELETE') continue;
    const projected = appliesWrite(action) ? lane : main;
    if (projected.kind !== 'file' || !pathKey(projected.path).startsWith(assetsPrefix)) continue;
    liveFiles.add(pathKey(projected.path));
    for (let parent = path.posix.dirname(projected.path); isUnityAsset(parent); parent = path.posix.dirname(parent)) {
      const key = pathKey(parent);
      if (liveParents.has(key)) break;
      liveParents.add(key);
    }
  }
  const checkedAssets = new Set();
  function checkNewAsset(relativePath) {
    const key = pathKey(relativePath);
    if (checkedAssets.has(key)) return;
    checkedAssets.add(key);
    if (!liveFiles.has(`${key}.meta`)) {
      issues.push({ type: 'newAssetWithoutMeta', path: relativePath });
    }
  }
  for (const { path: relativePath, action, baseline, lane } of plan.entries) {
    if (!pathKey(relativePath).startsWith(assetsPrefix)) continue;
    if (metaSuffix.test(relativePath) && baseline.kind === 'file') {
      if (action === 'APPLY_DELETE') {
        const assetPath = relativePath.slice(0, -5);
        const key = pathKey(assetPath);
        if (liveFiles.has(key) || liveParents.has(key) || inspectTreePath(mainDir, assetPath).kind === 'directory') {
          issues.push({ type: 'deletedMetaWithLiveAsset', path: relativePath });
        }
      } else if (appliesWrite(action) && lane.kind === 'file' && baseline.rawSha256 !== lane.rawSha256) {
        const before = readTreeFile(baselineDir, baseline.path);
        const after = readTreeFile(laneDir, lane.path);
        if (before.ref.rawSha256 !== baseline.rawSha256) throw fsError('ERR_BASELINE_MISMATCH', { path: relativePath });
        if (after.ref.rawSha256 !== lane.rawSha256) throw fsError('ERR_LANE_DRIFT', { path: relativePath });
        const baselineGuid = before.bytes === undefined ? null : extractUnityMetaGuid(before.bytes);
        const laneGuid = after.bytes === undefined ? null : extractUnityMetaGuid(after.bytes);
        if (baselineGuid && baselineGuid !== laneGuid) {
          issues.push({ type: 'guidChanged', path: relativePath, baselineGuid, laneGuid });
        }
      }
    } else if (appliesWrite(action) && baseline.kind === 'absent' && lane.kind === 'file' && isUnityAsset(relativePath)) {
      checkNewAsset(relativePath);
      for (let parent = path.posix.dirname(relativePath); isUnityAsset(parent); parent = path.posix.dirname(parent)) {
        if (checkedAssets.has(pathKey(parent)) || inspectTreePath(baselineDir, parent).kind !== 'absent') break;
        checkNewAsset(parent);
      }
    }
  }
  return { ok: issues.length === 0, issues };
}
