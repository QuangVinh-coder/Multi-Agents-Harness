
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';

export const windows = process.platform === 'win32';
export const pathKey = (value) => windows && typeof value === 'string' ? value.toLowerCase() : value;
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const isSha256 = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const isSafeId = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value);
export const fsError = (code, details = {}, cause) =>
  Object.assign(new Error(code, cause === undefined ? undefined : { cause }), { code, ...details });
export const absent = Object.freeze({ kind: 'absent', path: null, rawSha256: null });
export const unsafe = (relativePath) => ({ kind: 'unsafe', path: relativePath, rawSha256: null });

const uuidPattern = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const writeTempPattern = new RegExp('^\\.ah_tmp__' + uuidPattern + '$');
const caseTempPattern = new RegExp('\\.__ah_case_tmp__' + uuidPattern + '$');
export const isWriteTemp = (name) => writeTempPattern.test(name);
export const isCaseTemp = (name) => caseTempPattern.test(name);
export const makeWriteTemp = () => '.ah_tmp__' + randomUUID();
export const makeCaseTemp = (name) => name + '.__ah_case_tmp__' + randomUUID();

export function isSafeRelativePath(value) {
  return typeof value === 'string' && value.split('/').every((segment) =>
    segment !== '' && !/[\\<>:"|?*\x00-\x1f]|[. ]$/.test(segment) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i.test(segment));
}

export function relativeParts(value) {
  if (!isSafeRelativePath(value)) throw fsError('ERR_INVALID_ARG_VALUE', { path: value });
  return value.split('/');
}

export function lstatOrMissing(target, options) {
  try {
    return fs.lstatSync(target, options);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function resolveRealPathNearest(targetPath) {
  let current = path.resolve(targetPath);
  const missing = [];
  for (;;) {
    const stat = lstatOrMissing(current);
    if (stat) {
      const real = fs.realpathSync.native(current);
      if (missing.length && !fs.statSync(real).isDirectory()) throw fsError('ENOTDIR', { path: real });
      return path.join(real, ...missing.reverse());
    }
    const parent = path.dirname(current);
    if (parent === current) return fs.realpathSync.native(current);
    missing.push(path.basename(current));
    current = parent;
  }
}

export function isPathWithin(parent, candidate) {
  const relative = path.relative(pathKey(parent), pathKey(candidate));
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

const transient = new Set(['EBUSY', 'EPERM', 'EACCES']);
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

export function retryOnTransientFsError(fn, { maxAttempts = 5, baseDelayMs = 50, maxDelayMs = 400 } = {}) {
  if (typeof fn !== 'function' || !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 ||
    ![baseDelayMs, maxDelayMs].every((value) => Number.isFinite(value) && value >= 0)) {
    throw fsError('ERR_INVALID_ARG_VALUE');
  }
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (error) {
      if (!transient.has(error?.code) || attempt === maxAttempts) throw error;
      const wait = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs);
      if (wait > 0) Atomics.wait(sleepCell, 0, 0, wait);
    }
  }
}

export function guardedFsMutation(guard, mutate) {
  const stop = Symbol('guard failed');
  let guardError;
  try {
    return retryOnTransientFsError(() => {
      try {
        guard?.();
      } catch (error) {
        guardError = error;
        throw stop;
      }
      return mutate();
    });
  } catch (error) {
    if (error === stop) throw guardError;
    throw error;
  }
}

export function syncDirectory(directory) {
  if (windows) return;
  const fd = fs.openSync(directory, 'r');
  try {
    fs.fsyncSync(fd);
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
  } finally {
    fs.closeSync(fd);
  }
}

function sameIdentity(a, b) {
  return a && b && a.dev === b.dev && a.ino === b.ino;
}

function tempInDirectory(dir, temp, acceptsName) {
  const result = path.resolve(temp);
  if (pathKey(path.dirname(result)) !== pathKey(dir) || !acceptsName(path.basename(result))) {
    throw fsError('ERR_INVALID_ARG_VALUE', { path: temp });
  }
  return result;
}

export function writeAll(fd, bytes) {
  for (let offset = 0; offset < bytes.length;) {
    const written = fs.writeSync(fd, bytes, offset, bytes.length - offset);
    if (written < 1) throw fsError('EIO');
    offset += written;
  }
}

export function atomicWriteFileSameVolume(targetPath, content, { tempPath, mode, beforeCommit, onTempCreated } = {}) {
  if (!Buffer.isBuffer(content) && typeof content !== 'string') throw fsError('ERR_INVALID_ARG_VALUE');
  const target = path.resolve(targetPath);
  const dir = path.dirname(target);
  const temp = tempInDirectory(dir, tempPath ?? path.join(dir, makeWriteTemp()), isWriteTemp);
  if (pathKey(temp) === pathKey(target)) throw fsError('ERR_INVALID_ARG_VALUE', { path: temp });
  let identity;
  try {
    const fd = fs.openSync(temp, 'wx', 0o666);
    try {
      identity = fs.fstatSync(fd, { bigint: true });
      onTempCreated?.({ tempPath: temp, stat: identity });
      writeAll(fd, Buffer.from(content));
      if (!windows && mode != null) fs.fchmodSync(fd, mode);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    guardedFsMutation(() => {
      if (!sameIdentity(identity, lstatOrMissing(temp, { bigint: true }))) throw fsError('ERR_FS_UNSAFE_PATH', { path: temp });
      beforeCommit?.();
    }, () => fs.renameSync(temp, target));
  } catch (error) {
    if (identity) {
      try {
        if (sameIdentity(identity, lstatOrMissing(temp, { bigint: true }))) fs.unlinkSync(temp);
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT' && error && typeof error === 'object') error.tempPath = temp;
      }
    }
    throw error;
  }
}

function requireFile(file) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink()) throw fsError('ERR_FS_UNSAFE_PATH', { path: file });
  return stat;
}

function matchesName(file) {
  const name = path.basename(file);
  if (!windows) return lstatOrMissing(file) ? [name] : [];
  return fs.readdirSync(path.dirname(file)).filter((item) => pathKey(item) === pathKey(name));
}

const caseReservations = new Map();

export function registerCaseReservation(tempPath, bytes, beforeStage1) {
  const key = pathKey(path.resolve(tempPath));
  if (caseReservations.has(key)) throw fsError('ERR_FS_TARGET_EXISTS', { path: tempPath });
  caseReservations.set(key, { bytes, beforeStage1 });
  return () => caseReservations.delete(key);
}

export function renameCaseAware(fromPath, toPath, { tempPath, beforeRename, afterRename, reservationBytes = null } = {}) {
  if (reservationBytes !== null && !(reservationBytes instanceof Uint8Array)) throw fsError('ERR_INVALID_ARG_VALUE');
  const from = path.resolve(fromPath);
  const to = path.resolve(toPath);
  const dir = path.dirname(from);
  const identity = requireFile(from);
  if (from === to) return;
  const caseOnly = windows && pathKey(from) === pathKey(to) && pathKey(dir) === pathKey(path.dirname(to));
  const checkSource = (source, expected) => {
    if (!matchesName(source).includes(path.basename(source)) || !sameIdentity(requireFile(source), expected)) {
      throw fsError('ERR_FS_UNSAFE_PATH', { path: source });
    }
  };
  let callbackFailed = false;
  const rename = (source, target, check) => {
    guardedFsMutation(() => {
      check();
      try { beforeRename?.(source, target); } catch (error) { callbackFailed = true; throw error; }
    }, () => fs.renameSync(source, target));
    afterRename?.(source, target);
  };
  const mustBeEmpty = (file, ignored) => {
    if (matchesName(file).some((name) => name !== ignored)) throw fsError('ERR_FS_TARGET_EXISTS', { path: file });
  };
  if (!caseOnly) {
    rename(from, to, () => { checkSource(from, identity); mustBeEmpty(to); });
    return;
  }
  if (dir !== path.dirname(to)) throw fsError('ERR_INVALID_ARG_VALUE');
  mustBeEmpty(to, path.basename(from));
  const temp = tempInDirectory(dir, tempPath ?? path.join(dir, makeCaseTemp(path.basename(from))),
    (name) => isCaseTemp(name) && name.startsWith(path.basename(from) + '.__ah_case_tmp__'));
  const registered = caseReservations.get(pathKey(temp));
  const bytes = registered?.bytes ?? reservationBytes;
  const fd = fs.openSync(temp, 'wx');
  let reservation;
  try {
    reservation = fs.fstatSync(fd, { bigint: true });
    if (bytes?.length) {
      for (let offset = 0; offset < bytes.length;) {
        const written = fs.writeSync(fd, bytes, offset, bytes.length - offset, offset);
        if (written < 1) throw fsError('EIO');
        offset += written;
      }
      fs.fsyncSync(fd);
    }
  } finally {
    fs.closeSync(fd);
  }
  if (bytes?.length) syncDirectory(dir);
  try {
    rename(from, temp, () => {
      checkSource(from, identity);
      checkSource(temp, reservation);
      mustBeEmpty(to, path.basename(from));
      if (bytes?.length && !readRegularFile(temp, reservation).equals(bytes)) {
        throw fsError('ERR_FS_UNSAFE_PATH', { path: temp });
      }
      registered?.beforeStage1();
    });
  } catch (error) {
    // Leave tokenized reservations for WAL recovery to classify.
    if (!bytes?.length && sameIdentity(reservation, lstatOrMissing(temp, { bigint: true }))) fs.unlinkSync(temp);
    throw error;
  }
  try {
    rename(temp, to, () => { checkSource(temp, identity); mustBeEmpty(to); });
  } catch (error) {
    if (callbackFailed) throw error;
    try {
      guardedFsMutation(() => { checkSource(temp, identity); mustBeEmpty(from); },
        () => fs.renameSync(temp, from));
    } catch {
      throw fsError('ERR_FS_CASE_RENAME_INCOMPLETE', { tempPath: temp }, error);
    }
    throw error;
  }
}

export const isBinaryBuffer = (buffer) => buffer.includes(0x00);
export const isBinaryContent = (buffer) => isBinaryBuffer(buffer) || !isUtf8(buffer);

export function detectTextFormat(buf) {
  if (!Buffer.isBuffer(buf)) throw fsError('ERR_INVALID_ARG_VALUE');
  if (isBinaryContent(buf)) throw fsError('ERR_FS_INVALID_TEXT');
  const hasBom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  const newline = buf.indexOf(10);
  return { hasBom, eol: newline > 0 && buf[newline - 1] === 13 ? 'CRLF' : 'LF' };
}

export function normalizeLfNoBom(text) {
  return text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
}

export function applyTextFormat(lfText, { hasBom, eol }) {
  if (typeof hasBom !== 'boolean' || !['LF', 'CRLF'].includes(eol)) throw fsError('ERR_INVALID_ARG_VALUE');
  return (hasBom ? '\uFEFF' : '') + (eol === 'CRLF' ? lfText.replaceAll('\n', '\r\n') : lfText);
}

export function describeFile(relativePath, bytes) {
  const rawSha256 = sha256(bytes);
  const isBinary = isBinaryContent(bytes);
  const format = isBinary ? { hasBom: false, eol: null } : detectTextFormat(bytes);
  return { kind: 'file', path: relativePath, rawSha256, isBinary, ...format, size: bytes.length,
    normalizedSha256: isBinary ? null : sha256(normalizeLfNoBom(bytes.toString('utf8'))) };
}

const reparseScript = String.raw`
$ErrorActionPreference = 'Stop'
try {
  [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
  $paths = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
  foreach ($p in @($paths)) {
    if ([IO.File]::GetAttributes([string]$p) -band [IO.FileAttributes]::ReparsePoint) {
      [Console]::WriteLine('1')
    } else { [Console]::WriteLine('0') }
  }
} catch { exit 1 }
`;

export function reparsePoints(paths) {
  if (!windows || paths.length === 0) return new Set();
  const drive = path.parse(process.execPath).root;
  const windowsDir = process.env.SystemRoot || path.join(drive, 'Windows');
  const executable = path.join(windowsDir, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-Command', reparseScript], {
    input: JSON.stringify(paths), encoding: 'utf8', shell: false, windowsHide: true,
    timeout: 10_000, maxBuffer: Math.max(64 * 1024, paths.length * 4),
  });
  const bits = result.stdout?.trim().split(/\r?\n/) ?? [];
  if (result.error || result.status !== 0 || bits.length !== paths.length || bits.some((bit) => !/^[01]$/.test(bit))) {
    throw fsError('ERR_WORKSPACE_REPARSE_CHECK_FAILED', {}, result.error);
  }
  return new Set(paths.filter((_, index) => bits[index] === '1'));
}

export function requirePhysicalDirectory(root) {
  const absolute = path.resolve(root);
  const physical = fs.realpathSync.native(absolute);
  const stat = fs.lstatSync(physical);
  if (pathKey(absolute) !== pathKey(physical) || !stat.isDirectory() || stat.isSymbolicLink()) {
    throw fsError('ERR_FS_UNSAFE_PATH', { path: root });
  }
  return physical;
}

export function inspectTreePath(root, relativePath) {
  const parts = relativeParts(relativePath);
  const rootStat = lstatOrMissing(root);
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink() ||
    pathKey(fs.realpathSync.native(root)) !== pathKey(root)) return { kind: 'unsafe', path: relativePath };
  const checked = [];
  const names = [];
  let target = root;
  let stat;
  let kind;
  for (const [index, part] of parts.entries()) {
    let name = part;
    if (windows) {
      const matches = fs.readdirSync(target).filter((entry) => pathKey(entry) === pathKey(part));
      if (matches.length > 1) return { kind: 'unsafe', path: relativePath, collision: true };
      if (!matches.length) { kind = 'absent'; break; }
      [name] = matches;
    }
    names.push(name);
    target = path.join(target, name);
    stat = lstatOrMissing(target, { bigint: true });
    if (!stat) { kind = 'absent'; break; }
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) ||
      (index < parts.length - 1 && !stat.isDirectory())) return { kind: 'unsafe', path: relativePath };
    checked.push(target);
    kind = stat.isDirectory() ? 'directory' : 'file';
  }
  if (reparsePoints(checked).size) return { kind: 'unsafe', path: relativePath };
  if (kind === 'absent') return { kind, path: null };
  return { kind, path: names.join('/'), target, stat };
}

export function readTreeFile(root, relativePath, { allowFile } = {}) {
  const current = inspectTreePath(root, relativePath);
  if (current.kind === 'absent') return { ref: absent };
  if (current.kind !== 'file' || (allowFile && !allowFile(current.path))) {
    return { ref: unsafe(current.path), collision: current.collision };
  }
  const bytes = readRegularFile(current.target, current.stat);
  return { ref: describeFile(current.path, bytes), bytes, mode: windows ? null : Number(current.stat.mode & 0o7777n) };
}

export function readRegularFile(file, expected, verifyParents) {
  verifyParents?.();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  let bytes;
  try {
    const actual = fs.fstatSync(fd, { bigint: true });
    if (!actual.isFile() || (expected && !sameIdentity(actual, expected))) {
      throw fsError('ERR_FS_UNSAFE_PATH', { path: file });
    }
    verifyParents?.();
    bytes = fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  verifyParents?.();
  return bytes;
}

export function ensureTreeDirectory(root, relativePath, onCreated) {
  const parts = relativeParts(relativePath);
  let rel = '';
  for (const part of parts) {
    rel = rel ? rel + '/' + part : part;
    const before = inspectTreePath(root, rel);
    if (before.kind === 'directory' && before.path === rel) continue;
    if (before.kind !== 'absent') throw fsError('ERR_FS_UNSAFE_PATH', { path: rel });
    const dir = path.join(root, rel);
    try {
      fs.mkdirSync(dir);
    } catch (error) {
      if (error.code === 'EEXIST') throw fsError('ERR_FS_UNSAFE_PATH', { path: rel }, error);
      throw error;
    }
    const stat = fs.lstatSync(dir, { bigint: true });
    onCreated?.(rel, stat);
    syncDirectory(path.dirname(dir));
  }
  return path.join(root, relativePath);
}
