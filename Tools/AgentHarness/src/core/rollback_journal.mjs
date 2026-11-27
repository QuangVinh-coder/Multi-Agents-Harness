
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  atomicWriteFileSameVolume, ensureTreeDirectory, fsError, guardedFsMutation, inspectTreePath, isCaseTemp,
  isPathWithin, isSafeId, isSafeRelativePath, isSha256, isWriteTemp, lstatOrMissing, makeCaseTemp, makeWriteTemp,
  pathKey, readRegularFile, readTreeFile, registerCaseReservation, renameCaseAware, requirePhysicalDirectory, resolveRealPathNearest, sha256, syncDirectory,
  windows, writeAll,
} from './fs_safe.mjs';
import { hashProjectRoot } from './workspace_isolation_a31.mjs';

const actions = new Set(['APPLY_WRITE', 'APPLY_DELETE', 'APPLY_CASE_RENAME']);
const terminal = new Set(['ROLLED_BACK', 'NOT_APPLIED', 'SKIPPED_OWNER_MODIFIED']);
const emptyState = Object.freeze({ path: null, rawSha256: null });
const relDir = (rel) => path.posix.dirname(rel);
const beside = (rel, name) => path.posix.join(relDir(rel), name);
const basename = (rel) => path.posix.basename(rel);
const isStep = (value) => Number.isSafeInteger(value) && value > 0;
const invalid = () => fsError('ERR_ROLLBACK_JOURNAL_INVALID');
const preimageName = (step) => 'preimages/' + step + '.bin';
const caseReservationBytes = (token) => Buffer.from('__AH_CASE_RESERVE_V1__:' + token + '\r\n', 'utf8');
const caseStage1 = ({ stepIndex, caseTempPath }, phase) => ({ type: 'CASE_STAGE1', stepIndex, phase, caseTempPath });
const isPrefix = (bytes, full) => bytes.length <= full.length && full.subarray(0, bytes.length).equals(bytes);

export function stateOf(ref) {
  return { path: ref.path, rawSha256: ref.rawSha256 };
}

export function sameState(a, b) {
  return a.path === b.path && a.rawSha256 === b.rawSha256;
}

function readCaseFile(root, rel) {
  const ref = inspectTreePath(root, rel);
  if (ref.kind !== 'file') return { ref };
  const bytes = readRegularFile(ref.target, ref.stat);
  return { ref: { ...ref, rawSha256: sha256(bytes) }, bytes };
}

function readCaseSourceIdentity(root, expected) {
  const { ref } = readCaseFile(root, expected.path);
  if (ref.kind !== 'file' || !sameState(ref, expected)) {
    throw fsError('ERR_MAIN_CHANGED_SINCE_PLAN', { path: expected.path });
  }
  return { dev: String(ref.stat.dev), ino: String(ref.stat.ino) };
}

function matchesCaseSource(ref, identity) {
  return ref.kind === 'file' && String(ref.stat.dev) === identity.dev && String(ref.stat.ino) === identity.ino;
}

function verifyCaseSourceIdentity(root, rel, identity) {
  const ref = inspectTreePath(root, rel);
  if (ref.path !== rel || !matchesCaseSource(ref, identity)) {
    throw fsError('ERR_FS_UNSAFE_PATH', { path: rel });
  }
}

function validState(value) {
  return value && (value.path === null ? value.rawSha256 === null :
    isSafeRelativePath(value.path) && isSha256(value.rawSha256));
}

function validTemp(temp, rel, acceptsName) {
  return isSafeRelativePath(temp) && pathKey(temp) !== pathKey(rel) &&
    relDir(temp) === relDir(rel) && acceptsName(basename(temp));
}

export function requireMainState(root, rel, expected, caseTemp = null) {
  const actual = readTreeFile(root, expected.path ?? rel);
  const found = actual.ref.kind !== 'unsafe' && sameState(actual.ref, expected);
  const others = new Set([rel, caseTemp].filter((item) => item && pathKey(item) !== pathKey(expected.path)));
  if (!found || [...others].some((item) => inspectTreePath(root, item).kind !== 'absent')) {
    throw fsError('ERR_MAIN_CHANGED_SINCE_PLAN', { path: rel });
  }
}

function runLocation({ dataDir, projectHash, runId, mainDir }, rootError) {
  if (!isSafeId(runId) || !isSha256(projectHash) || typeof dataDir !== 'string' || !path.isAbsolute(dataDir) ||
    typeof mainDir !== 'string' || !path.isAbsolute(mainDir)) throw fsError('ERR_INVALID_ARG_VALUE');
  let main;
  try {
    main = requirePhysicalDirectory(mainDir);
  } catch (cause) {
    throw fsError(rootError, { mainDir }, cause);
  }
  if (hashProjectRoot(main) !== projectHash) throw fsError(rootError, { mainDir });
  const data = resolveRealPathNearest(dataDir);
  const relative = 'projects/' + projectHash + '/rollback/' + runId;
  const directory = path.join(data, relative);
  const physical = resolveRealPathNearest(directory);
  if (isPathWithin(main, directory) || isPathWithin(main, physical) || isPathWithin(physical, main)) {
    throw fsError(rootError, { mainDir });
  }
  return { main, data, relative, directory, journalPath: path.join(directory, 'journal.jsonl') };
}

function durableCreate(file, bytes) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    writeAll(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  syncDirectory(path.dirname(file));
}

function appendRecord(fd, record) {
  writeAll(fd, Buffer.from(JSON.stringify(record) + '\n'));
  fs.fsyncSync(fd);
}

export function openIntegrationJournal(options) {
  const { projectHash, runId } = options;
  const { main, data, relative, directory, journalPath } = runLocation(options, 'ERR_INTEGRATION_PLAN_INVALID');
  if (lstatOrMissing(directory)) throw fsError('ERR_INTEGRATION_RUN_EXISTS', { runId, journalPath });
  requirePhysicalDirectory(data);
  ensureTreeDirectory(data, relDir(relative));
  try {
    fs.mkdirSync(directory);
  } catch (cause) {
    if (cause.code === 'EEXIST') throw fsError('ERR_INTEGRATION_RUN_EXISTS', { runId, journalPath }, cause);
    throw cause;
  }
  syncDirectory(path.dirname(directory));
  const preimages = path.join(directory, 'preimages');
  fs.mkdirSync(preimages);
  syncDirectory(directory);
  let fd = fs.openSync(journalPath, 'ax', 0o600);
  let unregisterCaseReservation;
  const close = () => {
    if (fd === null) return;
    unregisterCaseReservation?.();
    const descriptor = fd;
    fd = null;
    fs.closeSync(descriptor);
  };
  const append = (record) => {
    if (record.type === 'PREPARING') {
      unregisterCaseReservation?.();
      unregisterCaseReservation = undefined;
      if (record.caseTempPath != null) {
        const caseReserveToken = randomUUID();
        const caseSourceIdentity = readCaseSourceIdentity(main, record.before);
        appendRecord(fd, { ...record, caseReserveToken, caseSourceIdentity });
        let stage1 = false;
        // The apply caller supplies the same reserved path to renameCaseAware.
        unregisterCaseReservation = registerCaseReservation(path.join(main, record.caseTempPath),
          caseReservationBytes(caseReserveToken), () => {
            verifyCaseSourceIdentity(main, record.before.path, caseSourceIdentity);
            if (!stage1) {
              appendRecord(fd, caseStage1(record, 'apply'));
              stage1 = true;
              verifyCaseSourceIdentity(main, record.before.path, caseSourceIdentity);
            }
          });
        return;
      }
    }
    appendRecord(fd, record);
  };
  try {
    append({ type: 'BEGIN', version: 1, projectHash, runId, mainDir: main });
    syncDirectory(directory);
  } catch (error) {
    close();
    throw error;
  }
  return {
    journalPath, append, close,
    storePreimage(stepIndex, bytes) {
      if (!isStep(stepIndex) || !Buffer.isBuffer(bytes) || fd === null) throw fsError('ERR_INVALID_ARG_VALUE');
      const rel = preimageName(stepIndex);
      requirePhysicalDirectory(preimages);
      durableCreate(path.join(directory, rel), bytes);
      return rel;
    },
  };
}

function caseStates(from, to, caseTemp) {
  if (caseTemp === null) return [];
  const states = [{ path: caseTemp, rawSha256: from.rawSha256 }];
  if (from.rawSha256 !== to.rawSha256) states.push({ path: to.path, rawSha256: from.rawSha256 });
  return states;
}

function equalStates(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length &&
    actual.every((state, i) => validState(state) && sameState(state, expected[i]));
}

function validatePreparing(record) {
  const { stepIndex, path: rel, action, before, intended, existed, preimagePath, preimageSha256, preimageMode,
    writeTempPath, caseTempPath, intermediate } = record;
  if (!actions.has(action) || !validState(before) || !validState(intended) || existed !== (before.path !== null)) throw invalid();
  if (existed) {
    const validMode = windows ? preimageMode === null : Number.isInteger(preimageMode) && preimageMode >= 0 && preimageMode <= 0o7777;
    if (preimagePath !== preimageName(stepIndex) || preimageSha256 !== before.rawSha256 || !validMode) throw invalid();
  } else if ([preimageMode, preimagePath, preimageSha256].some((value) => value !== null)) throw invalid();
  const caseRename = action === 'APPLY_CASE_RENAME';
  const remove = action === 'APPLY_DELETE';
  if (remove ? intended.path !== null || before.path !== rel : intended.path !== rel) throw invalid();
  if (caseRename) {
    if (!windows || !existed || before.path === rel || pathKey(before.path) !== pathKey(rel) ||
      relDir(before.path) !== relDir(rel) || !validTemp(caseTempPath, before.path,
        (name) => isCaseTemp(name) && name.startsWith(basename(before.path) + '.__ah_case_tmp__'))) throw invalid();
  } else if (caseTempPath !== null || (existed && before.path !== rel)) throw invalid();
  const needsWrite = !remove && (!caseRename || before.rawSha256 !== intended.rawSha256);
  if (needsWrite ? !validTemp(writeTempPath, rel, isWriteTemp) : writeTempPath !== null) throw invalid();
  if (!equalStates(intermediate, caseStates(before, intended, caseTempPath))) throw invalid();
}

function parseLines(bytes) {
  const end = bytes.lastIndexOf(10) + 1;
  if (end === 0) throw invalid();
  const lines = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, end - 1));
  return { end, records: lines.split('\n').map(JSON.parse) };
}

function validateRollbackPreparing(record, step) {
  const integration = step.preparing;
  const { from, writeTempPath, caseTempPath, intermediate } = record;
  const before = integration.before;
  const candidates = step.late ? (step.late.caseState ? [step.late.caseState] : [])
    : step.applied ? [integration.intended] : [integration.intended, ...integration.intermediate];
  if (!step.applied && !step.late && integration.action === 'APPLY_CASE_RENAME') candidates.push(before);
  if (!validState(from) || !candidates.some((candidate) => sameState(candidate, from))) throw invalid();
  const caseRename = from.path !== null && before.path !== null && from.path !== before.path &&
    pathKey(from.path) === pathKey(before.path);
  if (caseRename ? !validTemp(caseTempPath, before.path,
    (name) => isCaseTemp(name) && name.startsWith(basename(from.path) + '.__ah_case_tmp__')) : caseTempPath !== null) throw invalid();
  const needsWrite = before.path !== null && from.rawSha256 !== before.rawSha256;
  if (needsWrite ? !validTemp(writeTempPath, before.path, isWriteTemp) : writeTempPath !== null) throw invalid();
  if (!equalStates(intermediate, caseStates(from, before, caseTempPath))) throw invalid();
}

function validateSteps(records, location, { projectHash, runId }) {
  const steps = new Map();
  const paths = new Set();
  const dirs = new Set();
  const caseTokens = new Set();
  const validateCaseReservation = ({ caseTempPath, caseReserveToken, caseSourceIdentity }) => {
    if (caseTempPath === null) {
      if (caseReserveToken != null || caseSourceIdentity != null) throw invalid();
      return;
    }
    if (typeof caseSourceIdentity?.dev !== 'string' || !caseSourceIdentity.dev.length ||
      typeof caseSourceIdentity?.ino !== 'string' || !caseSourceIdentity.ino.length) throw invalid();
    if (typeof caseReserveToken !== 'string' || caseReserveToken.length !== 36 ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(caseReserveToken) ||
      caseTokens.has(caseReserveToken)) throw invalid();
    caseTokens.add(caseReserveToken);
  };
  let lastStep = 0;
  let plannedSteps = null;
  let completed = false;
  let rolledBack = false;
  let rollingBack = false;
  let lastRollback = Infinity;
  let pendingRollback = null;
  for (const [index, record] of records.entries()) {
    const { type, stepIndex, path: rel } = record ?? {};
    if (rolledBack) throw invalid();
    if (type === 'RUN_STARTED') {
      if (index !== 0 || !Number.isSafeInteger(record.plannedSteps) || record.plannedSteps < 0) throw invalid();
      plannedSteps = record.plannedSteps;
      continue;
    }
    if (type === 'RUN_COMPLETED') {
      const last = steps.get(lastStep);
      if (plannedSteps === null || completed || rollingBack || lastStep !== plannedSteps ||
        (last && !last.applied && !last.late)) throw invalid();
      completed = true;
      continue;
    }
    if (type === 'RUN_ROLLED_BACK') {
      if ([...steps.values()].some((step) => step.preparing && !step.status)) throw invalid();
      rolledBack = true;
      continue;
    }
    if (!isStep(stepIndex)) throw invalid();
    let step = steps.get(stepIndex);
    if (type === 'CASE_STAGE1') {
      if (!step?.preparing || step.status || Object.keys(record).length !== 4) throw invalid();
      if (record.phase === 'apply') {
        if (completed || rollingBack || stepIndex !== lastStep || step.applied || step.late || step.applyStage1 ||
          step.preparing.caseTempPath === null || record.caseTempPath !== step.preparing.caseTempPath) throw invalid();
        step.applyStage1 = true;
      } else if (record.phase === 'rollback') {
        if (pendingRollback !== stepIndex || !step.rollback || step.rollbackStage1 ||
          step.rollback.caseTempPath === null || record.caseTempPath !== step.rollback.caseTempPath) throw invalid();
        step.rollbackStage1 = true;
      } else throw invalid();
      continue;
    }
    if (!isSafeRelativePath(rel)) throw invalid();
    if (type === 'PREPARING' || (type === 'CONFLICT_LATE_DRIFT' && !step)) {
      const last = steps.get(lastStep);
      if (completed || rollingBack || step || stepIndex <= lastStep || paths.has(pathKey(rel)) ||
        (last && !last.applied && !last.late) ||
        (plannedSteps !== null && (stepIndex !== lastStep + 1 || stepIndex > plannedSteps))) throw invalid();
      step = { directories: [], path: rel };
      steps.set(stepIndex, step);
      paths.add(pathKey(rel));
      lastStep = stepIndex;
    }
    if (!step || step.path !== rel) {
      if (type !== 'DIR_CREATED' || !step) throw invalid();
    }
    if (type === 'ROLLBACK_TEMP_CREATED') {
      if (pendingRollback !== stepIndex || !step.rollback || step.status || step.rollbackTemp ||
        Object.keys(record).length !== 6 || step.rollback.writeTempPath === null ||
        record.writeTempPath !== step.rollback.writeTempPath ||
        !['dev', 'ino'].every((key) => typeof record[key] === 'string' && /^(?:0|[1-9][0-9]*)$/.test(record[key]))) {
        throw invalid();
      }
      step.rollbackTemp = record;
      continue;
    }
    if (type === 'ROLLBACK_PREPARING' || type === 'ROLLBACK_RESULT') {
      rollingBack = true;
      if (!step.preparing || step.status || (pendingRollback !== null && pendingRollback !== stepIndex) ||
        (pendingRollback === null && stepIndex >= lastRollback)) throw invalid();
      if (type === 'ROLLBACK_PREPARING') {
        validateRollbackPreparing(record, step);
        if (step.rollbackTemp && pathKey(record.writeTempPath) !== pathKey(step.rollback.writeTempPath) &&
          isDeepStrictEqual(record, { ...step.rollback, writeTempPath: record.writeTempPath })) {
          step.rollback = record;
          step.rollbackTemp = null;
          continue;
        }
        validateCaseReservation(record);
        if (step.rollback && (!step.rollbackStage1 || !sameState(record.from, step.rollback.from) ||
          record.caseTempPath === step.rollback.caseTempPath)) throw invalid();
        step.rollback = record;
        step.rollbackTemp = null;
        step.rollbackStage1 = false;
        pendingRollback = stepIndex;
      } else {
        if (!terminal.has(record.status) || (record.status === 'ROLLED_BACK' && !step.rollback) ||
          (record.status === 'NOT_APPLIED' && (step.applied || step.rollback))) throw invalid();
        step.status = record.status;
        pendingRollback = null;
        lastRollback = stepIndex;
      }
      continue;
    }
    if (completed || rollingBack || stepIndex !== lastStep || step.applied || step.late) throw invalid();
    switch (type) {
      case 'PREPARING':
        validatePreparing(record);
        validateCaseReservation(record);
        step.preparing = record;
        break;
      case 'APPLIED':
        if (!step.preparing || step.preparing.intended.rawSha256 !== record.postimageSha256 ||
          (step.preparing.caseTempPath !== null && !step.applyStage1)) throw invalid();
        step.applied = record;
        break;
      case 'CONFLICT_LATE_DRIFT': {
        const parent = path.join(location.data, 'projects', projectHash, 'conflicts', runId);
        if (typeof record.artifactDir !== 'string' || path.dirname(record.artifactDir) !== parent ||
          !/^\d{6}$/.test(basename(record.artifactDir.replaceAll('\\', '/'))) ||
          (record.caseState !== undefined && (!step.applyStage1 || !validState(record.caseState) ||
            !step.preparing?.intermediate.some((state) => sameState(state, record.caseState))))) throw invalid();
        step.late = record;
        break;
      }
      case 'DIR_CREATED':
        if (step.preparing?.action !== 'APPLY_WRITE' || step.preparing.existed ||
          !step.path.startsWith(rel + '/') || dirs.has(pathKey(rel)) ||
          typeof record.dev !== 'string' || !/^\d+$/.test(record.dev) ||
          typeof record.ino !== 'string' || !/^\d+$/.test(record.ino)) throw invalid();
        dirs.add(pathKey(rel));
        step.directories.push(record);
        break;
      default:
        throw invalid();
    }
  }
  const hasUnresolvedCaseRename = [...steps.values()].some((step) => !step.status && step.late?.caseState);
  return { steps, rolledBack, pending: !rolledBack && (!completed || rollingBack || hasUnresolvedCaseRename) };
}

function parseJournal(location, options, bytes) {
  const parsed = parseLines(bytes);
  const [header, ...records] = parsed.records;
  const { projectHash, runId } = options;
  if (header?.type !== 'BEGIN' || header.version !== 1 || header.projectHash !== projectHash ||
    header.runId !== runId || typeof header.mainDir !== 'string' || !path.isAbsolute(header.mainDir)) throw invalid();
  if (header.mainDir !== location.main) throw fsError('ERR_ROLLBACK_TARGET_MISMATCH');
  return { ...parsed, ...validateSteps(records, location, options) };
}

export function assertNoPendingIntegration(options) {
  const location = runLocation(options, 'ERR_INTEGRATION_PLAN_INVALID');
  const parent = path.dirname(location.directory);
  if (!lstatOrMissing(parent)) return;
  requirePhysicalDirectory(parent);
  for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
    if (!isSafeId(entry.name)) continue;
    if (entry.name === options.runId) throw fsError('ERR_INTEGRATION_RUN_EXISTS', { runId: options.runId, journalPath: location.journalPath });
    const file = readTreeFile(parent, entry.name + '/journal.jsonl');
    if (file.ref.kind === 'absent') continue;
    if (file.ref.kind !== 'file') throw invalid();
    const run = { ...options, runId: entry.name };
    const parsed = parseJournal(location, run, file.bytes);
    // A completed apply can still have a reservation left by late drift.
    const hasCaseTemp = !parsed.pending && !parsed.rolledBack && [...parsed.steps.values()].some(({ status, preparing }) =>
      !status && preparing?.caseTempPath && inspectTreePath(location.main, preparing.caseTempPath).kind !== 'absent');
    if (parsed.pending || hasCaseTemp) {
      throw fsError('ERR_INTEGRATION_INTERRUPTED', { runId: entry.name, journalPath: path.join(parent, entry.name, 'journal.jsonl') });
    }
  }
}

function findCurrent(root, preparing, expectedStates, caseRecords) {
  const caseTemps = new Map(caseRecords.map((record) => [record.caseTempPath, record]));
  const positions = [preparing.path, ...caseTemps.keys()];
  const files = [];
  for (const rel of positions) {
    const record = caseTemps.get(rel);
    const { ref } = record ? readCaseFile(root, rel) : readTreeFile(root, rel);
    if (ref.kind === 'absent') continue;
    if (record && (ref.path !== rel || !matchesCaseSource(ref, record.caseSourceIdentity))) {
      throw fsError('ERR_FS_UNSAFE_PATH', { path: rel });
    }
    if (ref.kind !== 'file') return null;
    files.push(stateOf(ref));
  }
  if (files.length > 1) return null;
  const state = files[0] ?? emptyState;
  return expectedStates.find((expected) => sameState(state, expected)) ?? null;
}

function removeOwnedTemp(root, rel, expectedHash) {
  if (rel === null) return;
  guardedFsMutation(null, () => {
    const { ref } = readTreeFile(root, rel);
    if (ref.kind === 'file' && ref.path === rel && ref.rawSha256 === expectedHash) {
      fs.unlinkSync(path.join(root, rel));
    }
  });
}

function removeInterruptedTemp(root, rel, identity, preimage) {
  if (rel === null) return;
  const target = path.join(root, rel);
  const unsafe = () => fsError('ERR_FS_UNSAFE_PATH', { path: rel });
  const verify = () => {
    const ref = inspectTreePath(root, rel);
    if (ref.kind === 'absent') return null;
    const stat = lstatOrMissing(target, { bigint: true });
    if (ref.kind !== 'file' || ref.path !== rel || !stat?.isFile() || !identity ||
      String(stat.dev) !== identity.dev || String(stat.ino) !== identity.ino ||
      stat.dev !== ref.stat.dev || stat.ino !== ref.stat.ino) throw unsafe();
    return stat;
  };
  const removed = guardedFsMutation(null, () => {
    const stat = verify();
    if (!stat) return false;
    if (!isPrefix(readRegularFile(target, stat, verify), preimage)) throw unsafe();
    if (!verify()) return false;
    fs.unlinkSync(target);
    return true;
  });
  if (removed) syncDirectory(path.dirname(target));
}

function reconcileCaseTemp(root, record, stage1, mainPath, intermediate, beforeRemove) {
  const rel = record.caseTempPath;
  if (rel === null) return false;
  const target = path.join(root, rel);
  const reservation = caseReservationBytes(record.caseReserveToken);
  let disposition;
  guardedFsMutation(() => {
    const { ref, bytes } = readCaseFile(root, rel);
    disposition = ref.kind;
    if (ref.kind === 'absent') return;
    if (ref.kind !== 'file' || ref.path !== rel) throw fsError('ERR_FS_UNSAFE_PATH', { path: rel });
    if (!bytes.equals(reservation)) {
      if (!stage1 || inspectTreePath(root, mainPath).kind !== 'absent' ||
        ref.rawSha256 !== intermediate?.rawSha256 || !matchesCaseSource(ref, record.caseSourceIdentity)) {
        throw fsError('ERR_FS_UNSAFE_PATH', { path: rel });
      }
      disposition = 'intermediate';
      return;
    }
    beforeRemove?.();
    disposition = 'remove';
  }, () => {
    if (disposition === 'remove') fs.unlinkSync(target);
  });
  if (disposition === 'remove') syncDirectory(path.dirname(target));
  return disposition === 'intermediate';
}

function startRollback(root, preparing, from) {
  const { before } = preparing;
  const needsCase = from.path && before.path && from.path !== before.path && pathKey(from.path) === pathKey(before.path);
  const caseTempPath = needsCase ? beside(from.path, makeCaseTemp(basename(from.path))) : null;
  const writeTempPath = before.path && from.rawSha256 !== before.rawSha256 ? beside(before.path, makeWriteTemp()) : null;
  return { type: 'ROLLBACK_PREPARING', stepIndex: preparing.stepIndex, path: preparing.path, from,
    writeTempPath, caseTempPath, intermediate: caseStates(from, before, caseTempPath),
    ...(caseTempPath === null ? {} : {
      caseReserveToken: randomUUID(), caseSourceIdentity: readCaseSourceIdentity(root, from),
    }) };
}

function restoreFile(root, step, current, intent, beforeStage1, append) {
  const { preparing, preimage } = step;
  const before = preparing.before;
  const caseRecords = [preparing, intent].filter((record) => record.caseTempPath !== null);
  let expected = current;
  const verify = (records = caseRecords) => {
    if (!findCurrent(root, preparing, [expected], records)) throw fsError('ERR_MAIN_CHANGED_SINCE_PLAN');
  };
  if (before.path === null) {
    guardedFsMutation(verify, () => fs.unlinkSync(path.join(root, current.path)));
    syncDirectory(path.dirname(path.join(root, current.path)));
    return;
  }
  if (current.path !== null && current.path !== before.path) {
    const from = path.join(root, current.path);
    const target = path.join(root, before.path);
    const options = {
      tempPath: intent.caseTempPath === null ? undefined : path.join(root, intent.caseTempPath),
      reservationBytes: intent.caseTempPath === null ? null : caseReservationBytes(intent.caseReserveToken),
      beforeRename(source, destination) {
        const sourceRel = path.relative(root, source).split(path.sep).join('/');
        expected = { path: sourceRel, rawSha256: current.rawSha256 };
        if (destination === options.tempPath) {
          verify(caseRecords.filter((record) => record !== intent));
          verifyCaseSourceIdentity(root, sourceRel, intent.caseSourceIdentity);
          beforeStage1();
          verifyCaseSourceIdentity(root, sourceRel, intent.caseSourceIdentity);
        } else {
          verify();
        }
      },
    };
    renameCaseAware(from, target, options);
    syncDirectory(path.dirname(target));
    expected = { path: before.path, rawSha256: current.rawSha256 };
  }
  if (current.rawSha256 !== before.rawSha256) {
    const tempPath = path.join(root, intent.writeTempPath);
    try {
      atomicWriteFileSameVolume(path.join(root, before.path), preimage, {
        tempPath, mode: preparing.preimageMode, beforeCommit: verify,
        onTempCreated({ stat }) {
          append({ type: 'ROLLBACK_TEMP_CREATED', stepIndex: intent.stepIndex, path: intent.path,
            writeTempPath: intent.writeTempPath, dev: String(stat.dev), ino: String(stat.ino) });
        },
      });
    } catch (cause) {
      if (cause.path === tempPath && ['EEXIST', 'ERR_FS_UNSAFE_PATH'].includes(cause.code)) {
        throw fsError('ERR_FS_UNSAFE_PATH', { path: tempPath, rollbackTempConflict: true }, cause);
      }
      throw cause;
    }
    syncDirectory(path.dirname(path.join(root, before.path)));
  }
}

function rollbackStep(root, step, append) {
  if (step.status) return step.status === 'ROLLED_BACK' ? 'ALREADY_ROLLED_BACK' : step.status;
  const { preparing, applied, late, preimage } = step;
  let intent = step.rollback;
  let rollbackStage1 = step.rollbackStage1;
  const begin = (from) => {
    intent = startRollback(root, preparing, from);
    append(intent);
    rollbackStage1 = false;
  };
  const applyIntermediate = preparing.intermediate.find((state) => state.path === preparing.caseTempPath);
  const canResumeApply = !applied && (!late || late.caseState?.path === preparing.caseTempPath);
  let rollbackAtTemp = false;
  if (intent) {
    removeInterruptedTemp(root, intent.writeTempPath, step.rollbackTemp, preimage);
    rollbackAtTemp = reconcileCaseTemp(root, intent, rollbackStage1, preparing.path, intent.intermediate[0]);
  }
  const applyAtTemp = reconcileCaseTemp(root, preparing, step.applyStage1, preparing.path,
    canResumeApply ? applyIntermediate : undefined, () => {
      if (!applied && !late && !intent && findCurrent(root, preparing, [preparing.before], [])) begin(preparing.before);
    });
  const expected = intent ? [preparing.before, intent.from, ...intent.intermediate]
    : late ? [preparing.before, ...(late.caseState ? [late.caseState] : [])]
      : applied ? [preparing.intended] : [preparing.before, preparing.intended, ...preparing.intermediate];
  const caseRecords = [preparing, intent].filter((record) => record?.caseTempPath != null);
  const current = findCurrent(root, preparing, expected, caseRecords);
  if (!current) {
    if (applyAtTemp || rollbackAtTemp) {
      throw fsError('ERR_FS_UNSAFE_PATH', { path: applyAtTemp ? preparing.caseTempPath : intent.caseTempPath });
    }
    return 'SKIPPED_OWNER_MODIFIED';
  }
  removeOwnedTemp(root, preparing.writeTempPath, preparing.intended.rawSha256);
  if (sameState(current, preparing.before) && (intent || !applied)) {
    return intent ? 'ROLLED_BACK' : 'NOT_APPLIED';
  }
  if (!intent) {
    begin(current);
  } else if (rollbackStage1 && sameState(current, intent.from)) {
    // A fresh reservation needs a fresh WAL intent before its first byte is written.
    begin(current);
  } else if (step.rollbackTemp && current.rawSha256 !== preparing.before.rawSha256) {
    intent = { ...intent, writeTempPath: beside(preparing.before.path, makeWriteTemp()) };
    append(intent);
  }
  try {
    restoreFile(root, step, current, intent, () => {
      if (rollbackStage1) return;
      append(caseStage1(intent, 'rollback'));
      rollbackStage1 = true;
    }, append);
  } catch (error) {
    if (error.rollbackTempConflict) throw error;
    if (['ERR_MAIN_CHANGED_SINCE_PLAN', 'ERR_FS_TARGET_EXISTS', 'ERR_FS_UNSAFE_PATH'].includes(error.code)) {
      const pendingApply = reconcileCaseTemp(root, preparing, step.applyStage1, preparing.path,
        canResumeApply ? applyIntermediate : undefined);
      const pendingRollback = reconcileCaseTemp(root, intent, rollbackStage1, preparing.path, intent.intermediate[0]);
      if (pendingApply || pendingRollback) {
        throw fsError('ERR_FS_UNSAFE_PATH', { path: pendingApply ? preparing.caseTempPath : intent.caseTempPath }, error);
      }
      return 'SKIPPED_OWNER_MODIFIED';
    }
    throw error;
  }
  return 'ROLLED_BACK';
}

function cleanupDirectory(root, record) {
  try {
    guardedFsMutation(null, () => {
      const current = inspectTreePath(root, record.path);
      if (current.kind === 'directory' && current.path === record.path &&
        String(current.stat.dev) === record.dev && String(current.stat.ino) === record.ino &&
        fs.readdirSync(current.target).length === 0) {
        fs.rmdirSync(current.target);
        syncDirectory(path.dirname(current.target));
      }
    });
  } catch (error) {
    if (!['ENOTEMPTY', 'ENOENT', 'EEXIST'].includes(error.code)) throw error;
  }
}

export function rollbackIntegrationRun(options) {
  const { runId } = options;
  const location = runLocation(options, 'ERR_ROLLBACK_TARGET_MISMATCH');
  const { data, relative, journalPath, main } = location;
  if (!lstatOrMissing(location.directory)) throw fsError('ERR_ROLLBACK_RUN_NOT_FOUND', { runId, journalPath });
  let parsed;
  let length;
  try {
    const file = readTreeFile(data, relative + '/journal.jsonl');
    if (file.ref.kind !== 'file') throw invalid();
    length = file.bytes.length;
    parsed = parseJournal(location, options, file.bytes);
    for (const step of parsed.steps.values()) {
      const expected = step.preparing;
      if (!expected?.existed || step.status) continue;
      const preimage = readTreeFile(data, relative + '/' + expected.preimagePath);
      if (preimage.ref.kind !== 'file' || preimage.ref.rawSha256 !== expected.preimageSha256) throw invalid();
      step.preimage = preimage.bytes;
    }
  } catch (cause) {
    if (['ERR_ROLLBACK_TARGET_MISMATCH', 'ERR_ROLLBACK_JOURNAL_INVALID'].includes(cause.code)) throw cause;
    throw fsError('ERR_ROLLBACK_JOURNAL_INVALID', { runId, journalPath }, cause);
  }

  const results = [];
  let context = {};
  let fd;
  try {
    if (length !== parsed.end) {
      const repairFd = fs.openSync(journalPath, 'r+');
      try {
        fs.ftruncateSync(repairFd, parsed.end);
        fs.fsyncSync(repairFd);
      } finally {
        fs.closeSync(repairFd);
      }
    }
    fd = fs.openSync(journalPath, 'a');
    const append = (record) => appendRecord(fd, record);
    for (const [stepIndex, step] of [...parsed.steps].reverse()) {
      if (!step.preparing) continue;
      context = { stepIndex, path: step.path };
      const status = rollbackStep(main, step, append);
      if (!step.status) {
        for (const directory of [...step.directories].reverse()) cleanupDirectory(main, directory);
        append({ type: 'ROLLBACK_RESULT', ...context, status });
      }
      results.push({ ...context, status });
    }
    if (!parsed.rolledBack) append({ type: 'RUN_ROLLED_BACK' });
  } catch (cause) {
    throw fsError('ERR_ROLLBACK_INTERRUPTED', { runId, journalPath, ...context }, cause);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return { runId, journalPath,
    status: results.some((result) => result.status === 'SKIPPED_OWNER_MODIFIED') ? 'COMPLETED_WITH_SKIPS' : 'COMPLETED', results };
}
