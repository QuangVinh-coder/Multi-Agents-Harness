import fs from 'node:fs';
import path from 'node:path';
import {
  absent, applyTextFormat, atomicWriteFileSameVolume, describeFile, ensureTreeDirectory, fsError,
  guardedFsMutation, inspectTreePath, isCaseTemp, isPathWithin, isSafeId, isSafeRelativePath, isSha256,
  isWriteTemp, lstatOrMissing, makeCaseTemp, makeWriteTemp, normalizeLfNoBom, pathKey, readRegularFile,
  readTreeFile, renameCaseAware, requirePhysicalDirectory, resolveRealPathNearest, sha256, syncDirectory, unsafe, windows,
} from './fs_safe.mjs';
import { assertNoPendingIntegration, openIntegrationJournal, requireMainState, sameState, stateOf } from './rollback_journal.mjs';
import { auditUnityMetaPlan } from './stack_adapter.mjs';
import { hashProjectRoot, isProjectFileAllowed, validateAllowlist, walkProjectTree } from './workspace_isolation_a31.mjs';

const dirname = path.posix.dirname;
const basename = path.posix.basename;
const beside = (rel, name) => path.posix.join(dirname(rel), name);
const structureReasons = new Set(['UNSAFE_PATH', 'PATH_COLLISION', 'PARENT_CASE_RENAME']);
const compare = (a, b) => a < b ? -1 : Number(a > b);
const invalid = (details, cause) => fsError('ERR_INTEGRATION_PLAN_INVALID', details, cause);
const changed = (rel) => fsError('ERR_MAIN_CHANGED_SINCE_PLAN', { path: rel });

function roots(laneDir, mainDir, projectHash) {
  if (![laneDir, mainDir].every((dir) => typeof dir === 'string' && path.isAbsolute(dir)) ||
    !isSha256(projectHash)) throw invalid();
  let lane, main, baseline;
  try {
    lane = requirePhysicalDirectory(laneDir);
    main = requirePhysicalDirectory(mainDir);
    baseline = requirePhysicalDirectory(path.join(path.dirname(lane), 'baseline'));
  } catch (cause) {
    throw invalid({}, cause);
  }
  if (path.basename(lane) !== 'tree' || hashProjectRoot(main) !== projectHash ||
    [lane, baseline].some((dir) => isPathWithin(main, dir) || isPathWithin(dir, main))) throw invalid();
  return { laneDir: lane, mainDir: main, baselineDir: baseline };
}

function validVersion(ref) {
  if (!ref || typeof ref !== 'object') return false;
  if (ref.kind === 'absent') return ref.path === null && ref.rawSha256 === null;
  if (!isSafeRelativePath(ref.path)) return false;
  if (ref.kind === 'unsafe') return ref.rawSha256 === null;
  return ref.kind === 'file' && isSha256(ref.rawSha256) && Number.isSafeInteger(ref.size) && ref.size >= 0 &&
    (ref.isBinary === true ? ref.normalizedSha256 === null && ref.hasBom === false && ref.eol === null
      : ref.isBinary === false && isSha256(ref.normalizedSha256) && typeof ref.hasBom === 'boolean' &&
        ['LF', 'CRLF'].includes(ref.eol));
}

function baselineTree(manifest) {
  if (manifest?.version !== 1 || !isSafeId(manifest.laneId) || !isSha256(manifest.projectHash) ||
    !Array.isArray(manifest.entries)) throw invalid();
  const tree = new Map();
  for (const ref of manifest.entries) {
    const directory = ref?.kind === 'directory' && isSafeRelativePath(ref.path) &&
      ref.rawSha256 === null && ref.normalizedSha256 === null && ref.isBinary === false &&
      ref.hasBom === false && ref.eol === null && ref.size === 0;
    if (!directory && (ref?.kind !== 'file' || !validVersion(ref))) throw invalid();
    const key = pathKey(ref.path);
    tree.set(key, tree.has(key) ? { kind: 'collision', path: ref.path } : ref);
  }
  for (const key of ['skippedSecrets', 'skippedLinks']) {
    if (!Array.isArray(manifest[key]) || !manifest[key].every(isSafeRelativePath)) throw invalid();
  }
  return tree;
}

function workingTree(root, allowlist, stack) {
  const tree = new Map();
  walkProjectTree(root, allowlist, (rel, kind, target, stat, verifyParents) => {
    const item = kind === 'file' ? describeFile(rel, readRegularFile(target, stat, verifyParents)) : { kind, path: rel };
    const key = pathKey(rel);
    if (!tree.has(key)) tree.set(key, item);
  }, { stack });
  return tree;
}

function versionAt(tree, rel) {
  const entry = tree.get(pathKey(rel));
  if (entry?.kind === 'file') return { ref: entry };
  if (entry) return { ref: unsafe(entry.path), collision: entry.kind === 'collision' };
  for (let parent = dirname(rel); parent !== '.'; parent = dirname(parent)) {
    const component = tree.get(pathKey(parent));
    if (component?.kind === 'directory') break;
    if (component) return { ref: unsafe(rel), collision: component.kind === 'collision' };
  }
  return { ref: absent };
}

function parentCaseChanged(trees, rel) {
  if (!windows) return false;
  for (let parent = dirname(rel); parent !== '.'; parent = dirname(parent)) {
    const spellings = new Set(trees.map((tree) => tree.get(pathKey(parent))?.path).filter(Boolean));
    if (spellings.size > 1) return true;
  }
  return false;
}

function decide(baseline, lane, main) {
  if ([baseline, lane, main].some((ref) => ref.kind === 'unsafe')) return ['CONFLICT', 'UNSAFE_PATH'];
  if (windows && new Set([baseline, lane, main].filter((ref) => ref.path).map((ref) => dirname(ref.path))).size > 1) {
    return ['CONFLICT', 'PARENT_CASE_RENAME'];
  }
  const hashKey = [baseline, lane, main].some((ref) => ref.isBinary) ? 'rawSha256' : 'normalizedSha256';
  const same = (a, b) => a.kind === b.kind && a.path === b.path && a[hashKey] === b[hashKey];
  if (same(lane, baseline) || same(lane, main)) return ['NOOP', null];
  if (!same(main, baseline)) return ['CONFLICT', 'DIVERGED'];
  if (lane.kind === 'absent') return ['APPLY_DELETE', null];
  if (main.kind === 'file' && lane.path !== main.path) return ['APPLY_CASE_RENAME', null];
  return ['APPLY_WRITE', null];
}

export function computeThreeWayPlan({ baselineManifest, laneDir, mainDir, allowlist = [] } = {}) {
  validateAllowlist(allowlist);
  const baselineIndex = baselineTree(baselineManifest);
  const { projectHash, laneId, stack = null } = baselineManifest;
  const binding = roots(laneDir, mainDir, projectHash);
  if (path.basename(path.dirname(binding.laneDir)) !== laneId) throw invalid();
  const trees = [baselineIndex, workingTree(binding.laneDir, allowlist, stack), workingTree(binding.mainDir, allowlist, stack)];
  const files = new Map();
  for (const tree of trees) {
    for (const [key, entry] of tree) {
      if (['file', 'collision'].includes(entry.kind)) files.set(key, entry.path);
    }
  }
  const entries = [];
  for (const rel of files.values()) {
    const versions = trees.map((tree) => versionAt(tree, rel));
    const [baseline, lane, main] = versions.map(({ ref }) => ref);
    const entryPath = lane.path ?? main.path ?? baseline.path;
    const [action, reason] = versions.some(({ collision }) => collision) ? ['CONFLICT', 'PATH_COLLISION']
      : versions.some(({ ref }) => ref.kind === 'unsafe') ? ['CONFLICT', 'UNSAFE_PATH']
        : parentCaseChanged(trees, entryPath) ? ['CONFLICT', 'PARENT_CASE_RENAME'] : decide(baseline, lane, main);
    entries.push({ path: entryPath, action, reason, baseline, lane, main });
  }
  entries.sort((a, b) => compare(a.path, b.path));
  const plan = { version: 1, projectHash, laneId, ...binding, entries };
  if (stack === 'Unity') {
    plan.stack = stack;
    plan.unityMetaAudit = auditUnityMetaPlan(plan, binding);
  }
  return plan;
}

function validatePlan({ dataDir, projectHash, runId, plan, laneDir, mainDir }) {
  if (!isSafeId(runId) || typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) throw fsError('ERR_INVALID_ARG_VALUE');
  if (plan?.version !== 1 || plan.projectHash !== projectHash || !isSafeId(plan.laneId) ||
    !Array.isArray(plan.entries) || plan.entries.length > 999999) throw invalid();
  const binding = roots(laneDir, mainDir, projectHash);
  const data = resolveRealPathNearest(dataDir);
  const expectedLane = path.join(data, 'projects', projectHash, 'workspaces', plan.laneId, 'tree');
  if (isPathWithin(binding.mainDir, data) || pathKey(expectedLane) !== pathKey(binding.laneDir) ||
    Object.entries(binding).some(([key, dir]) => plan[key] !== dir)) throw invalid();
  let previous = '';
  const seen = new Set();
  for (const entry of plan.entries) {
    const rel = entry?.path;
    if (!isSafeRelativePath(rel) || rel <= previous || seen.has(pathKey(rel)) ||
      rel.split('/').some((name) => isWriteTemp(name) || isCaseTemp(name))) throw invalid({ path: rel });
    const { baseline, lane, main, action, reason } = entry;
    if (![baseline, lane, main].every((ref) => validVersion(ref) &&
      (ref.path === null || pathKey(ref.path) === pathKey(rel))) ||
      rel !== (lane.path ?? main.path ?? baseline.path)) throw invalid({ path: rel });
    const [expectedAction, expectedReason] = decide(baseline, lane, main);
    if (!(action === 'CONFLICT' && structureReasons.has(reason)) &&
      (action !== expectedAction || reason !== expectedReason)) throw invalid({ path: rel });
    seen.add(pathKey(rel));
    previous = rel;
  }
  return { ...binding, dataDir: data };
}

function verifiedVersion(root, rel, expected, mismatch) {
  if (expected.kind === 'unsafe') return { ref: expected };
  const observed = readTreeFile(root, expected.path ?? rel);
  if (observed.ref.kind !== expected.kind || !sameState(observed.ref, expected) ||
    ['isBinary', 'normalizedSha256', 'hasBom', 'eol', 'size'].some((key) => observed.ref[key] !== expected[key])) {
    throw fsError(mismatch, { path: rel });
  }
  return observed;
}

function plannedBytes(lane, baseline) {
  if (lane.ref.isBinary) return lane.bytes;
  const format = baseline.kind === 'file' && !baseline.isBinary ? baseline : lane.ref;
  return Buffer.from(applyTextFormat(normalizeLfNoBom(lane.bytes.toString('utf8')), format));
}

function checkParent(root, rel) {
  for (let parent = dirname(rel); parent !== '.'; parent = dirname(parent)) {
    const current = inspectTreePath(root, parent);
    if (current.kind === 'directory' && current.path === parent) return;
    if (current.kind !== 'absent') throw changed(rel);
  }
}

function applyEntry({ root, entry, versions, prepareIndex, wal, mutation }) {
  const { path: rel, action } = entry;
  const before = stateOf(entry.main);
  const current = readTreeFile(root, rel);
  if (current.ref.kind === 'unsafe' || !sameState(current.ref, before)) throw changed(rel);
  checkParent(root, rel);

  const deleting = action === 'APPLY_DELETE';
  const renaming = action === 'APPLY_CASE_RENAME';
  const bytes = deleting ? null : plannedBytes(versions.lane, entry.baseline);
  const intended = deleting ? stateOf(absent) : { path: rel, rawSha256: sha256(bytes) };
  const writeTempPath = !deleting && (!renaming || before.rawSha256 !== intended.rawSha256)
    ? beside(rel, makeWriteTemp()) : null;
  const caseTempPath = renaming ? beside(before.path, makeCaseTemp(basename(before.path))) : null;
  const intermediate = renaming ? [{ path: caseTempPath, rawSha256: before.rawSha256 }] : [];
  if (renaming && writeTempPath) intermediate.push({ path: rel, rawSha256: before.rawSha256 });
  const existed = before.path !== null;
  const preimagePath = existed ? wal.storePreimage(prepareIndex, current.bytes) : null;
  wal.append({ type: 'PREPARING', stepIndex: prepareIndex, path: rel, action, before, intended, existed,
    preimagePath, preimageSha256: before.rawSha256, preimageMode: current.mode ?? null,
    writeTempPath, caseTempPath, intermediate });

  let expected = before;
  const verify = (temp = caseTempPath) => {
    checkParent(root, rel);
    requireMainState(root, rel, expected, temp);
  };
  const target = path.join(root, rel);
  if (deleting) {
    guardedFsMutation(verify, () => fs.unlinkSync(target));
  } else {
    if (!existed && dirname(rel) !== '.') {
      verify();
      try {
        ensureTreeDirectory(root, dirname(rel), (dir, stat) => wal.append({
          type: 'DIR_CREATED', stepIndex: prepareIndex, path: dir, dev: String(stat.dev), ino: String(stat.ino),
        }));
      } catch (error) {
        if (error.code === 'ERR_FS_UNSAFE_PATH') throw changed(rel);
        throw error;
      }
    }
    if (renaming) {
      verify();
      const temp = path.join(root, caseTempPath);
      try {
        renameCaseAware(path.join(root, before.path), target, {
          tempPath: temp,
          beforeRename(_source, destination) {
            verify(destination === temp ? null : caseTempPath);
          },
          afterRename(_source, destination) {
            expected = { path: destination === temp ? caseTempPath : rel, rawSha256: before.rawSha256 };
            mutation.caseState = intermediate.find((state) => sameState(state, expected));
          },
        });
      } catch (error) {
        const code = error.code === 'ERR_FS_CASE_RENAME_INCOMPLETE' ? error.cause?.code : error.code;
        if (['ERR_FS_TARGET_EXISTS', 'ERR_FS_UNSAFE_PATH', 'EEXIST', 'ENOENT'].includes(code)) verify();
        throw error;
      }
    }
    if (writeTempPath) {
      atomicWriteFileSameVolume(target, bytes, {
        tempPath: path.join(root, writeTempPath),
        mode: current.mode ?? versions.lane.mode,
        beforeCommit: () => verify(),
      });
    }
  }
  syncDirectory(path.dirname(target));
  return intended.rawSha256;
}

export function executeThreeWayIntegration(options = {}) {
  const { plan, projectHash, runId, faultInjector } = options;
  if (faultInjector !== undefined && typeof faultInjector !== 'function') throw fsError('ERR_INVALID_ARG_VALUE');
  const { mainDir, baselineDir, laneDir, dataDir } = validatePlan(options);
  const run = { dataDir, projectHash, runId, mainDir };
  assertNoPendingIntegration(run);
  const verified = plan.entries.map((entry) => {
    const baseline = verifiedVersion(baselineDir, entry.path, entry.baseline, 'ERR_BASELINE_MISMATCH');
    const lane = verifiedVersion(laneDir, entry.path, entry.lane, 'ERR_LANE_DRIFT');
    return entry.action === 'NOOP' ? null : { baseline, lane };
  });
  const isUnity = plan.unityMetaAudit != null || plan.stack === 'Unity';
  if (isUnity) {
    const audit = auditUnityMetaPlan(plan, { baselineDir, laneDir, mainDir });
    if (!audit.ok) throw fsError('ERR_UNITY_META_INTEGRITY_FAILED', { issues: audit.issues });
  }
  const conflictRelative = 'projects/' + projectHash + '/conflicts/' + runId;
  const conflictRoot = path.join(dataDir, conflictRelative);
  const physicalConflict = resolveRealPathNearest(conflictRoot);
  if ([conflictRoot, physicalConflict].some((dir) => isPathWithin(mainDir, dir) || isPathWithin(dir, mainDir))) {
    throw invalid();
  }
  if (lstatOrMissing(conflictRoot)) throw fsError('ERR_INTEGRATION_RUN_EXISTS', { runId });
  const wal = openIntegrationJournal(run);
  const { journalPath } = wal;
  let conflictDir = null;
  let mutationCount = 0;
  let prepareIndex = 0;
  let context = { stepIndex: 0, path: null };

  function exportConflict(entry, index, reason, status) {
    const { baseline, lane } = verified[index];
    const allowed = new Set([entry.baseline, entry.lane, entry.main].filter((ref) => ref.kind === 'file').map((ref) => ref.path));
    const main = readTreeFile(mainDir, entry.path, {
      allowFile: (rel) => isProjectFileAllowed(rel, allowed, isUnity ? 'Unity' : null),
    });
    if (conflictDir === null) {
      const parent = ensureTreeDirectory(dataDir, dirname(conflictRelative));
      fs.mkdirSync(conflictRoot, { mode: 0o700 });
      syncDirectory(parent);
      conflictDir = conflictRoot;
    }
    const artifactDir = path.join(conflictDir, String(index + 1).padStart(6, '0'));
    fs.mkdirSync(artifactDir, { mode: 0o700 });
    for (const [name, version] of [['B', baseline], ['L', lane], ['M', main]]) {
      if (version.ref.kind === 'file') atomicWriteFileSameVolume(path.join(artifactDir, name), version.bytes, { mode: 0o600 });
    }
    const manifest = { path: entry.path, status, reason, baseline: baseline.ref, lane: lane.ref, main: main.ref };
    atomicWriteFileSameVolume(path.join(artifactDir, 'conflict.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
    syncDirectory(artifactDir);
    syncDirectory(conflictDir);
    return { path: entry.path, status, action: entry.action, postimageSha256: null, artifactDir };
  }

  try {
    const plannedSteps = plan.entries.filter(({ action }) => action !== 'NOOP' && action !== 'CONFLICT').length;
    wal.append({ type: 'RUN_STARTED', plannedSteps });
    const results = plan.entries.map((entry, index) => {
      if (entry.action !== 'CONFLICT') return null;
      context = { stepIndex: 0, path: entry.path };
      return exportConflict(entry, index, entry.reason, 'CONFLICT');
    });
    for (const [index, entry] of plan.entries.entries()) {
      const { path: rel, action } = entry;
      if (results[index]) continue;
      if (action === 'NOOP') {
        results[index] = { path: rel, status: 'NOOP', action, postimageSha256: null, artifactDir: null };
        continue;
      }
      prepareIndex++;
      context = { stepIndex: mutationCount + 1, path: rel };
      const mutation = {};
      let postimageSha256;
      try {
        postimageSha256 = applyEntry({ root: mainDir, entry, versions: verified[index], prepareIndex, wal, mutation });
      } catch (error) {
        if (error.code !== 'ERR_MAIN_CHANGED_SINCE_PLAN') throw error;
        const result = exportConflict(entry, index, 'MAIN_CHANGED_SINCE_PLAN', 'CONFLICT_LATE_DRIFT');
        wal.append({ type: 'CONFLICT_LATE_DRIFT', stepIndex: prepareIndex, path: rel,
          artifactDir: result.artifactDir, ...(mutation.caseState ? { caseState: mutation.caseState } : {}) });
        results[index] = result;
        continue;
      }
      faultInjector?.(++mutationCount, rel);
      wal.append({ type: 'APPLIED', stepIndex: prepareIndex, path: rel, postimageSha256 });
      results[index] = { path: rel, status: 'APPLIED', action, postimageSha256, artifactDir: null };
    }
    wal.append({ type: 'RUN_COMPLETED' });
    return { runId, status: conflictDir ? 'COMPLETED_WITH_CONFLICTS' : 'COMPLETED', journalPath, conflictDir, results };
  } catch (cause) {
    throw fsError('ERR_INTEGRATION_INTERRUPTED', { runId, journalPath, ...context }, cause);
  } finally {
    wal.close();
  }
}
