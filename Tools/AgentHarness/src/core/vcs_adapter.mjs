
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fsError, lstatOrMissing } from './fs_safe.mjs';

export function detectProjectVcs(projectRoot) {
  let current = fs.realpathSync.native(projectRoot);
  if (!fs.statSync(current).isDirectory()) throw fsError('ERR_INVALID_ARG_VALUE', { path: projectRoot });
  for (;;) {
    const plastic = lstatOrMissing(path.join(current, '.plastic'));
    if (plastic?.isDirectory()) return { vcsType: 'plastic', root: current };
    const git = lstatOrMissing(path.join(current, '.git'));
    if (git?.isDirectory() || git?.isFile()) return { vcsType: 'git', root: current };
    const parent = path.dirname(current);
    if (parent === current) return { vcsType: 'none', root: null };
    current = parent;
  }
}

export async function runVcsCommand(vcsType, args, { cwd, timeoutMs = 10_000, spawnImpl = spawn } = {}) {
  const failure = (errorCode) => ({
    ok: false, cliAvailable: false, errorCode, exitCode: null, signal: null, stdout: '', stderr: '',
  });
  if (!['plastic', 'git', 'none'].includes(vcsType) || !Array.isArray(args) ||
    args.some((arg) => typeof arg !== 'string') || !Number.isInteger(timeoutMs) || timeoutMs < 1 ||
    timeoutMs > 2 ** 31 - 1 || typeof spawnImpl !== 'function') return failure('ERR_INVALID_ARG_VALUE');
  if (vcsType === 'none') return failure('ERR_VCS_NOT_DETECTED');
  try {
    if (!fs.statSync(cwd).isDirectory()) return failure('ERR_VCS_INVALID_CWD');
  } catch {
    return failure('ERR_VCS_INVALID_CWD');
  }
  const git = vcsType === 'git';
  const spawnErrorCode = (error) => error.code === 'ENOENT' ? 'ERR_VCS_CLI_NOT_FOUND' : 'ERR_VCS_SPAWN_FAILED';
  let child;
  try {
    child = spawnImpl(git ? 'git' : 'cm', git ? ['-c', 'core.quotepath=false', ...args] : args,
      { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    return failure(spawnErrorCode(error));
  }
  return new Promise((resolve) => {
    const stdout = [];
    const stderr = [];
    let settled = false;
    let timedOut = false;
    const onStdout = (chunk) => stdout.push(Buffer.from(chunk));
    const onStderr = (chunk) => stderr.push(Buffer.from(chunk));
    const finish = (errorCode, cliAvailable, exitCode = null, signal = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('close', onClose);
      child.off('error', onError);
      child.stdout?.off('data', onStdout);
      child.stderr?.off('data', onStderr);
      resolve({ ok: errorCode === null, cliAvailable, errorCode, exitCode, signal,
        stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
    };
    const onClose = (code, signal) => finish(timedOut ? 'ERR_VCS_TIMEOUT'
      : code === 0 && signal == null ? null : 'ERR_VCS_COMMAND_FAILED', true, code, signal);
    const onError = (error) => {
      if (!timedOut) finish(spawnErrorCode(error), false);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {}
      child.stdout?.destroy?.();
      child.stderr?.destroy?.();
      child.unref?.();
      finish('ERR_VCS_TIMEOUT', true);
    }, timeoutMs);
    child.stdout?.on('data', onStdout);
    child.stderr?.on('data', onStderr);
    child.once('close', onClose);
    child.on('error', onError);
  });
}
