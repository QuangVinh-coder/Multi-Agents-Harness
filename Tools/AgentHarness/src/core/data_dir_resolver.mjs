
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { detectProjectVcs } from './vcs_adapter.mjs';
import { fsError, lstatOrMissing, resolveRealPathNearest } from './fs_safe.mjs';

const defaultMinFreeBytes = 12 * 1024 ** 3;
const cloudSegment = /^(?:onedrive(?: - .+|commercial|consumer)?|dropbox(?: \(.+\))?|google ?drive|icloud(?: ?drive)?)$/i;

function readEnv(env, platform) {
  if (platform !== 'win32') return (key) => env[key];
  const vars = new Map(Object.entries(env).map(([key, value]) => [key.toLowerCase(), value]));
  return (key) => vars.get(key.toLowerCase());
}

function systemDriveRoot(getEnv) {
  const drive = getEnv('SystemDrive');
  return typeof drive === 'string' && /^[a-z]:[\\/]?$/i.test(drive) ? drive.slice(0, 2).toUpperCase() + '\\' : null;
}

const isAbsolute = (value) => typeof value === 'string' && path.isAbsolute(value);

function normaliseMode(mode) {
  if (mode !== 'test' && mode !== 'production') throw fsError('ERR_INVALID_ARG_VALUE');
}

function existingDirectory(target) {
  for (let current = target; ; current = path.dirname(current)) {
    const stat = lstatOrMissing(current);
    if (stat) {
      if (!stat.isDirectory()) throw fsError('ENOTDIR', { path: current });
      return current;
    }
    if (current === path.dirname(current)) throw fsError('ENOENT', { path: current });
  }
}

export function checkSystemDriveSafetyFloor(targetDir, {
  minFreeBytes = defaultMinFreeBytes, env = process.env, platform = process.platform, statfsSyncImpl = fs.statfsSync,
} = {}) {
  if (!isAbsolute(targetDir) || !Number.isSafeInteger(minFreeBytes) || minFreeBytes < 0 ||
    typeof statfsSyncImpl !== 'function') throw fsError('ERR_INVALID_ARG_VALUE');
  const pass = (applies, freeBytes = null) => ({ ok: true, applies, freeBytes, minFreeBytes });
  if (platform !== 'win32') return pass(false);
  const details = { targetDir, minFreeBytes };
  const system = systemDriveRoot(readEnv(env, platform));
  if (system === null) throw fsError('ERR_SYSTEM_DRIVE_UNKNOWN', details);
  let freeBytes;
  try {
    const physical = resolveRealPathNearest(targetDir);
    const existing = existingDirectory(physical);
    const root = path.win32.parse(existing).root;
    if (!root) throw fsError('ERR_INVALID_ARG_VALUE');
    if (root.toUpperCase() !== system) return pass(false);
    const stat = statfsSyncImpl(existing);
    const validCount = (value) => typeof value === 'bigint' || (typeof value === 'number' && Number.isSafeInteger(value));
    if (!validCount(stat.bavail) || !validCount(stat.bsize) || stat.bavail < 0 || stat.bsize <= 0) {
      throw fsError('ERR_INVALID_ARG_VALUE');
    }
    freeBytes = Number(stat.bavail) * Number(stat.bsize);
    if (!Number.isFinite(freeBytes)) throw fsError('ERR_INVALID_ARG_VALUE');
  } catch (cause) {
    throw fsError('ERR_SYSTEM_DRIVE_STATFS_FAILED', details, cause);
  }
  if (freeBytes < minFreeBytes) throw fsError('ERR_SYSTEM_DRIVE_LOW_SPACE', { ...details, freeBytes });
  return pass(true, freeBytes);
}

function defaultWriteProbe(dir) {
  const created = [];
  let current = dir;
  while (!lstatOrMissing(current)) {
    created.push(current);
    current = path.dirname(current);
  }
  const owned = [];
  const file = path.join(dir, '.ah-write-probe-' + randomUUID());
  try {
    for (const directory of created.reverse()) {
      try {
        fs.mkdirSync(directory);
        owned.push(directory);
      } catch (error) {
        if (error.code !== 'EEXIST' || !fs.lstatSync(directory).isDirectory()) throw error;
      }
    }
    const fd = fs.openSync(file, 'wx');
    try {
      fs.writeFileSync(fd, Buffer.from([0]));
    } finally {
      try { fs.closeSync(fd); } finally { fs.unlinkSync(file); }
    }
    return true;
  } finally {
    for (const directory of owned.reverse()) {
      try {
        fs.rmdirSync(directory);
      } catch (error) {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
      }
    }
  }
}

function warningsFor(dataDir) {
  const codes = [];
  if (dataDir.length > 60) codes.push('WARN_DATA_DIR_PATH_TOO_LONG');
  if (/\s/.test(dataDir)) codes.push('WARN_DATA_DIR_PATH_WHITESPACE');
  if (/[^\x00-\x7f]/.test(dataDir)) codes.push('WARN_DATA_DIR_PATH_NON_ASCII');
  return codes.map((code) => ({ code, path: dataDir }));
}

function guardedCandidate(target, { mode, env, getEnv, platform, projectPath }) {
  if (!isAbsolute(target)) {
    const code = mode === 'production' ? 'ERR_DATA_DIR_FORBIDDEN' : 'ERR_INVALID_ARG_VALUE';
    throw fsError(code, { path: target, ...(mode === 'production' ? { reason: 'RELATIVE_PATH' } : {}) });
  }
  const absolute = path.resolve(target);
  const physicalPath = (value) => {
    try {
      return resolveRealPathNearest(value);
    } catch (cause) {
      throw fsError('ERR_DATA_DIR_PATH_UNRESOLVED', { path: value }, cause);
    }
  };
  if (mode === 'test') return physicalPath(absolute);

  const win = platform === 'win32';
  const key = (value) => win ? value.toLowerCase() : value;
  const inside = (parent, candidate) => {
    const relative = path.relative(key(parent), key(candidate));
    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
  };
  const envPaths = (...keys) => keys.map(getEnv).filter(isAbsolute);
  const drive = systemDriveRoot(getEnv);
  const program = envPaths('ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432');
  if (win && drive && isAbsolute(drive)) for (const folder of ['Program Files', 'Program Files (x86)']) {
    program.push(path.join(drive, folder));
  }
  const configuredTmp = envPaths('TEMP', 'TMP', 'TMPDIR');
  const tmp = os.tmpdir();
  configuredTmp.push(tmp);
  const groups = [
    ['TEMP', configuredTmp],
    ['PROGRAM_FILES', program],
    ['CLOUD_SYNC', envPaths('OneDrive', 'OneDriveCommercial', 'OneDriveConsumer', 'Dropbox', 'GoogleDrive', 'iCloudDrive')],
    ['INSIDE_REPO', projectPath === null ? [] : [projectPath]],
  ];
  const physical = physicalPath(absolute);
  const candidates = [absolute, physical];
  for (const [reason, roots] of groups) {
    const forbid = () => { throw fsError('ERR_DATA_DIR_FORBIDDEN', { path: absolute, reason }); };
    if (roots.some((root) => candidates.some((candidate) => inside(path.resolve(root), candidate)))) forbid();
    if (roots.some((root) => {
      const resolved = physicalPath(root);
      return candidates.some((candidate) => inside(resolved, candidate));
    })) forbid();
    if (reason === 'CLOUD_SYNC' && candidates.some((candidate) => candidate.split(path.sep).some((segment) => cloudSegment.test(segment)))) forbid();
    if (reason === 'INSIDE_REPO') {
      try {
        if (detectProjectVcs(existingDirectory(physical)).vcsType !== 'none') forbid();
      } catch (cause) {
        if (cause.code === 'ERR_DATA_DIR_FORBIDDEN') throw cause;
        throw fsError('ERR_DATA_DIR_PATH_UNRESOLVED', { path: absolute }, cause);
      }
    }
  }
  return physical;
}

function probeCandidate(target, options) {
  const dataDir = guardedCandidate(target, options);
  try {
    if (options.writeProbeImpl(dataDir) !== true) throw fsError('ERR_DATA_DIR_NOT_WRITABLE', { path: dataDir });
  } catch (cause) {
    if (cause.code === 'ERR_DATA_DIR_NOT_WRITABLE') throw cause;
    throw fsError('ERR_DATA_DIR_NOT_WRITABLE', { path: dataDir }, cause);
  }
  return dataDir;
}

function diagnosticSafety(dataDir, options) {
  try {
    return checkSystemDriveSafetyFloor(dataDir, options);
  } catch (error) {
    if (!error.code?.startsWith('ERR_SYSTEM_DRIVE_')) throw error;
    return { ok: false, applies: error.code !== 'ERR_SYSTEM_DRIVE_UNKNOWN',
      freeBytes: error.freeBytes ?? null, minFreeBytes: error.minFreeBytes, errorCode: error.code };
  }
}

export function resolveHarnessDataDir({
  env = process.env, platform = process.platform, appDir, projectPath = null,
  mode = 'production', statfsSyncImpl = fs.statfsSync, writeProbeImpl = defaultWriteProbe,
} = {}) {
  normaliseMode(mode);
  if ((appDir != null && !isAbsolute(appDir)) || (projectPath !== null && !isAbsolute(projectPath)) ||
    typeof writeProbeImpl !== 'function') throw fsError('ERR_INVALID_ARG_VALUE');
  const getEnv = readEnv(env, platform);
  const options = { platform, env, getEnv, projectPath, mode, writeProbeImpl };
  const result = (dataDir, source) => ({
    dataDir, source, warnings: warningsFor(dataDir),
    systemDriveSafety: diagnosticSafety(dataDir, { env, platform, statfsSyncImpl }),
  });
  const explicit = getEnv('HARNESS_DATA_DIR');
  if (explicit != null && explicit !== '') return result(probeCandidate(explicit, options), 'ENV');

  let portable;
  if (appDir) {
    try {
      const marker = lstatOrMissing(path.join(appDir, '.portable'));
      if (marker?.isFile()) portable = probeCandidate(path.join(appDir, 'data'), options);
    } catch {}
  }
  if (portable) return result(portable, 'PORTABLE');

  const home = isAbsolute(getEnv('HOME')) ? getEnv('HOME') : os.homedir();
  const xdg = getEnv('XDG_DATA_HOME');
  let base;
  if (platform === 'win32') base = getEnv('LOCALAPPDATA');
  else if (platform === 'darwin') base = isAbsolute(home) ? path.join(home, 'Library', 'Application Support') : null;
  else base = isAbsolute(xdg) ? xdg : isAbsolute(home) ? path.join(home, '.local', 'share') : null;
  if (!isAbsolute(base)) throw fsError('ERR_DATA_DIR_OS_BASE_UNAVAILABLE');
  return result(probeCandidate(path.join(base, platform === 'win32' || platform === 'darwin' ? 'AH' : 'ah'), options), 'OS_STANDARD');
}

export function suggestSameVolumeWorkspaceRoot({
  projectPath, env = process.env, platform = process.platform, mode = 'production', writeProbeImpl = defaultWriteProbe,
} = {}) {
  normaliseMode(mode);
  if (platform !== 'win32' || !isAbsolute(projectPath)) return null;
  const getEnv = readEnv(env, platform);
  const system = systemDriveRoot(getEnv);
  if (!system) return null;
  try {
    const root = path.win32.parse(fs.realpathSync.native(projectPath)).root;
    if (!/^[A-Z]:\\$/i.test(root) || root.toUpperCase() === system) return null;
    const dataDir = probeCandidate(path.join(root, 'AH'), { platform, env, getEnv, projectPath, mode, writeProbeImpl });
    return { dataDir, source: 'SAME_VOLUME_SUGGESTION', warnings: warningsFor(dataDir) };
  } catch {
    return null;
  }
}
