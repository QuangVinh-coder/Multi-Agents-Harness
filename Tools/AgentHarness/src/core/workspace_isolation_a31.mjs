
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { checkSystemDriveSafetyFloor } from './data_dir_resolver.mjs';
import {
  describeFile, ensureTreeDirectory, fsError, isCaseTemp, isPathWithin, isSafeId, isWriteTemp, lstatOrMissing,
  pathKey, readRegularFile, relativeParts, reparsePoints, requirePhysicalDirectory, resolveRealPathNearest,
  retryOnTransientFsError, sha256, syncDirectory, windows,
} from './fs_safe.mjs';
import { detectProjectStack, isStackExcludedPath, prepareLaneStackEnvironment } from './stack_adapter.mjs';

const secretName = /^(?:\.env.*|.*\.(?:pem|key|p12|pfx|jks)|\.npmrc|\.pypirc|id_rsa.*|id_ed25519.*|.*(?:secret|credentials).*|photonappsettings\.asset)$/;
const compare = (a, b) => a < b ? -1 : Number(a > b);

export const hashProjectRoot = (physical) => sha256(pathKey(physical));

export function validateAllowlist(allowlist) {
  if (!Array.isArray(allowlist)) throw fsError('ERR_INVALID_ARG_VALUE');
  for (const rel of allowlist) relativeParts(rel);
  return new Set(allowlist);
}

export function isProjectFileAllowed(relativePath, allowlist, stack = null) {
  const parts = relativeParts(relativePath).map((name) => name.toLowerCase());
  return !isStackExcludedPath(relativePath, stack, 'file') &&
    (!parts.some((name) => secretName.test(name)) || allowlist.has(relativePath));
}

function verifyDirectoryChain(chain) {
  for (const { directory, identity } of chain) {
    try {
      const stat = fs.lstatSync(directory, { bigint: true });
      if (stat.isDirectory() && !stat.isSymbolicLink() && stat.dev === identity.dev && stat.ino === identity.ino &&
        pathKey(fs.realpathSync.native(directory)) === pathKey(directory)) continue;
    } catch (cause) {
      throw fsError('ERR_WORKSPACE_SOURCE_CHANGED', { path: directory }, cause);
    }
    throw fsError('ERR_WORKSPACE_SOURCE_CHANGED', { path: directory });
  }
}

export function walkProjectTree(root, allowlist, visit, { snapshot = false, beforeVisitEntry, stack = null } = {}) {
  const allowedFiles = validateAllowlist(allowlist);
  const allowedParents = new Set();
  for (const rel of allowedFiles) {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) allowedParents.add(parts.slice(0, i).join('/'));
  }
  function visitDirectory(dir, relativeDir, inheritedSecret, chain) {
    const verifyParents = () => verifyDirectoryChain(chain);
    verifyParents();
    const items = fs.readdirSync(dir, { withFileTypes: true });
    verifyParents();
    const candidates = items.map((entry) => {
      const { name } = entry;
      const relativePath = relativeDir ? relativeDir + '/' + name : name;
      const absolute = path.join(dir, name);
      const entryType = entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : undefined;
      return { name, relativePath, absolute, entryType };
    }).filter(({ name, relativePath, entryType }) => !isStackExcludedPath(relativePath, stack, entryType) &&
      (snapshot || (!isWriteTemp(name) && !isCaseTemp(name))));
    const stats = candidates.map(({ absolute }) => fs.lstatSync(absolute, { bigint: true }));
    const reparse = reparsePoints(candidates.filter((_, i) => !stats[i].isSymbolicLink()).map((entry) => entry.absolute));
    verifyParents();
    const nameCounts = new Map();
    for (const { name } of candidates) {
      const key = pathKey(name);
      nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
    }
    for (const [i, item] of candidates.entries()) {
      const { name, relativePath, absolute } = item;
      beforeVisitEntry?.(relativePath);
      verifyParents();
      relativeParts(relativePath);
      const stat = stats[i];
      if (nameCounts.get(pathKey(name)) > 1) {
        if (snapshot) throw fsError('ERR_WORKSPACE_PATH_COLLISION', { path: relativePath });
        visit(relativePath, 'collision');
        continue;
      }
      if (stat.isSymbolicLink() || reparse.has(absolute)) {
        visit(relativePath, 'link');
        continue;
      }
      const denied = inheritedSecret || secretName.test(name.toLowerCase());
      if (denied && (stat.isDirectory() ? !allowedParents.has(relativePath)
        : !stat.isFile() || !allowedFiles.has(relativePath))) {
        visit(relativePath, 'secret');
        continue;
      }
      if (stat.isDirectory()) {
        const childChain = [...chain, { directory: absolute, identity: stat }];
        verifyDirectoryChain(childChain);
        visit(relativePath, 'directory');
        visitDirectory(absolute, relativePath, denied, childChain);
      } else if (stat.isFile()) {
        visit(relativePath, 'file', absolute, stat, verifyParents);
        verifyParents();
      } else {
        if (snapshot) throw fsError('ERR_WORKSPACE_UNSUPPORTED_ENTRY', { path: relativePath });
        visit(relativePath, 'special');
      }
    }
  }
  visitDirectory(root, '', false, [{ directory: root, identity: fs.lstatSync(root, { bigint: true }) }]);
}

export function createIsolatedLaneWorkspace({ dataDir, projectRoot, laneId, allowlist = [], safetyFloorOptions,
  beforeVisitEntry, stack, stackAware = true } = {}) {
  if (!isSafeId(laneId) || typeof dataDir !== 'string' || !path.isAbsolute(dataDir) ||
    typeof projectRoot !== 'string' || !path.isAbsolute(projectRoot)) throw fsError('ERR_INVALID_ARG_VALUE');
  validateAllowlist(allowlist);
  const physicalProject = requirePhysicalDirectory(fs.realpathSync.native(projectRoot));
  const projectStack = stack ?? (stackAware === false ? null : detectProjectStack(physicalProject).stack);
  const projectHash = hashProjectRoot(physicalProject);
  const physicalData = resolveRealPathNearest(dataDir);
  const workspaceDir = 'projects/' + projectHash + '/workspaces';
  const destination = path.join(physicalData, workspaceDir, laneId);
  const physicalDestination = resolveRealPathNearest(destination);
  if (isPathWithin(physicalProject, physicalDestination) || isPathWithin(physicalProject, destination)) {
    throw fsError('ERR_WORKSPACE_INSIDE_PROJECT', { path: destination });
  }
  if (lstatOrMissing(destination)) throw fsError('ERR_WORKSPACE_ALREADY_EXISTS', { path: destination });
  checkSystemDriveSafetyFloor(physicalData, safetyFloorOptions);
  fs.mkdirSync(physicalData, { recursive: true });
  requirePhysicalDirectory(physicalData);
  const parent = ensureTreeDirectory(physicalData, workspaceDir);
  const stage = fs.mkdtempSync(path.join(parent, '.ah-stage-' + randomUUID() + '-'));
  const laneDir = path.join(destination, 'tree');
  let published = false;
  let completed = false;
  let stageIdentity;
  let stackEnvironment = null;
  const baselineManifest = { version: 1, projectHash, laneId, entries: [], skippedSecrets: [], skippedLinks: [] };
  if (projectStack !== null) baselineManifest.stack = projectStack;
  try {
    stageIdentity = fs.lstatSync(stage, { bigint: true });
    const tree = path.join(stage, 'tree');
    const baseline = path.join(stage, 'baseline');
    for (const root of [tree, baseline]) fs.mkdirSync(root);
    walkProjectTree(physicalProject, allowlist, (relativePath, kind, absolute, stat, verifyParents) => {
      if (kind === 'secret') {
        baselineManifest.skippedSecrets.push(relativePath);
      } else if (kind === 'link') {
        baselineManifest.skippedLinks.push(relativePath);
      } else if (kind === 'directory') {
        for (const root of [tree, baseline]) fs.mkdirSync(path.join(root, relativePath));
        baselineManifest.entries.push({ path: relativePath, kind, isBinary: false, rawSha256: null,
          normalizedSha256: null, hasBom: false, eol: null, size: 0 });
      } else {
        const bytes = readRegularFile(absolute, stat, verifyParents);
        for (const root of [tree, baseline]) {
          const target = path.join(root, relativePath);
          fs.writeFileSync(target, bytes, { flag: 'wx' });
          if (!windows) fs.chmodSync(target, Number(stat.mode & 0o7777n));
        }
        baselineManifest.entries.push(describeFile(relativePath, bytes));
      }
    }, { snapshot: true, beforeVisitEntry, stack: projectStack });
    baselineManifest.entries.sort((a, b) => compare(a.path, b.path));
    baselineManifest.skippedSecrets.sort(compare);
    baselineManifest.skippedLinks.sort(compare);
    fs.writeFileSync(path.join(stage, 'baseline-manifest.json'), JSON.stringify(baselineManifest, null, 2) + '\n', { flag: 'wx' });
    retryOnTransientFsError(() => {
      if (lstatOrMissing(destination)) throw fsError('ERR_WORKSPACE_ALREADY_EXISTS', { path: destination });
      try {
        fs.renameSync(stage, destination);
      } catch (error) {
        if (lstatOrMissing(destination)) throw fsError('ERR_WORKSPACE_ALREADY_EXISTS', { path: destination }, error);
        throw error;
      }
    });
    published = true;
    if (projectStack !== null) {
      stackEnvironment = prepareLaneStackEnvironment({ laneDir, projectRoot: physicalProject, stack: projectStack });
    }
    syncDirectory(parent);
    completed = true;
  } finally {
    if (!completed) {
      const cleanup = published ? destination : stage;
      if (published) verifyDirectoryChain([{ directory: destination, identity: stageIdentity }]);
      fs.rmSync(cleanup, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
    }
  }
  return {
    projectRoot: physicalProject, projectHash, laneId, laneDir, stack: projectStack, stackEnvironment,
    baselineDir: path.join(destination, 'baseline'), manifestPath: path.join(destination, 'baseline-manifest.json'), baselineManifest,
  };
}
