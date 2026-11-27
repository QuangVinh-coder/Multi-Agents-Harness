import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { fsError, sha256, windows } from './fs_safe.mjs';
import { isolatedCliEnv, nativeExecutable } from './model_policy.mjs';
import { inspectProcessIdentity, inspectWindowsProcessTree } from './profile_broker.mjs';

const cache = new Map();
const outputCap = 524288;
const iso = (ms) => Number.isFinite(ms) && Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString() : null;
const pct = (value) => Number.isFinite(value) && value >= 0 && value <= 100;

export function mapCodexPlanToWorkspaceType(planType) {
  const plan = String(planType ?? '').trim().toLowerCase();
  if (/^(team|business|enterprise|edu)$/.test(plan)) return 'BUSINESS';
  if (/^(plus|pro|personal|free)$/.test(plan)) return 'PERSONAL';
  return null;
}

function stopTree(child, members, inspectProcess) {
  if (!members?.length) return Promise.resolve(false);
  const root = inspectProcess(child.pid);
  if (root?.status !== 'ALIVE' || root.startTimeMs !== members[0].startTimeMs) return Promise.resolve(false);
  if (!windows) {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return Promise.resolve(true);
    } catch {
      try { child.kill('SIGKILL'); } catch {}
      return Promise.resolve(false);
    }
  }
  return new Promise((resolve) => {
    const fallback = () => {
      try { child.kill(); } catch {}
      resolve(false);
    };
    let killer;
    try {
      killer = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
    } catch {
      fallback();
      return;
    }
    const timeout = setTimeout(() => {
      try { killer.kill(); } catch {}
      fallback();
    }, 2500);
    timeout.unref();
    killer.once('error', () => { clearTimeout(timeout); fallback(); });
    killer.once('exit', (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve(members.every(({ pid, startTimeMs }) => {
        const identity = inspectProcess(pid);
        return identity?.status === 'DEAD' ||
          identity?.status === 'ALIVE' && identity.startTimeMs !== startTimeMs;
      }));
      else fallback();
    });
  });
}

export async function runBoundedCli({ executable, args, cwd, env, timeoutMs, maxBytes,
  protocol, onSpawn, onCleanupStart, onUncertainCleanup,
  inspectProcess = inspectProcessIdentity, inspectTree = inspectWindowsProcessTree }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(executable, args, { cwd, env, detached: !windows, shell: false, windowsHide: true,
        stdio: [protocol ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    } catch {
      resolve({ reason: 'SPAWN_FAILED' });
      return;
    }
    let bytes = 0;
    let exited = false;
    let settled = false;
    let startTimeMs;
    const chunks = [];
    const stderrChunks = [];
    const finish = async (result, cleanup = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.off('data', onOut);
      child.stderr.off('data', onErr);
      if (cleanup && child.pid) {
        let members = null;
        let stopped = false;
        try {
          if (!exited && Number.isSafeInteger(startTimeMs)) {
            const tree = windows ? inspectTree(child.pid) : [{ pid: child.pid, startTimeMs }];
            if (tree?.[0]?.pid === child.pid && tree[0].startTimeMs === startTimeMs) members = tree;
          }
          onCleanupStart?.(members ?? []);
          stopped = await stopTree(child, members, inspectProcess);
        } catch {}
        if (!stopped) {
          try { onUncertainCleanup?.(members ?? []); } catch {}
          child.unref?.();
        }
      }
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin?.destroy();
      child.removeListener('spawn', onStart);
      child.removeListener('exit', onExit);
      child.removeListener('close', onClose);
      resolve(result);
    };
    const onData = (chunk, stdout) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        void finish({ reason: 'OUTPUT_LIMIT' }, true);
        return;
      }
      if (!stdout) {
        if (!protocol) stderrChunks.push(chunk);
        return;
      }
      if (!protocol) {
        chunks.push(chunk);
        return;
      }
      try {
        protocol.receive(chunk, child.stdin);
      } catch {
        void finish({ reason: 'INVALID_RESPONSE' }, true);
      }
    };
    const onOut = (chunk) => onData(chunk, true);
    const onErr = (chunk) => onData(chunk, false);
    const onStart = () => {
      try {
        const identity = Number.isSafeInteger(child.pid) ? inspectProcess(child.pid) : null;
        if (identity?.status === 'ALIVE') startTimeMs = identity.startTimeMs;
        onSpawn?.(child.pid);
        protocol?.start(child.stdin);
      } catch {
        void finish({ reason: 'SPAWN_FAILED' }, true);
      }
    };
    const onExit = () => { exited = true; };
    const onClose = (code) => {
      if (code !== 0) {
        void finish({ reason: 'EXIT_NONZERO' });
        return;
      }
      if (protocol) {
        try {
          const value = protocol.result();
          void finish(value ? { value } : { reason: 'INVALID_RESPONSE' });
        } catch {
          void finish({ reason: 'INVALID_RESPONSE' });
        }
      } else void finish({ value: Buffer.concat(chunks), stderr: Buffer.concat(stderrChunks) });
    };
    const timer = setTimeout(() => void finish({ reason: 'TIMEOUT' }, true), timeoutMs);
    timer.unref();
    child.once('spawn', onStart);
    child.once('exit', onExit);
    child.once('close', onClose);
    child.once('error', () => void finish({ reason: 'SPAWN_FAILED' }, Boolean(child.pid)));
    child.stdin?.on('error', () => {});
    child.stdout.on('data', onOut);
    child.stderr.on('data', onErr);
  });
}

export function unknownUsage(provider, nowMs, reason, staleSnapshot = null, workspaceType = 'UNKNOWN') {
  return { provider, probeStatus: 'UNKNOWN', observedAtUtc: iso(nowMs), validUntilUtc: null, workspaceType,
    windows: { '5h': null, '7d': null }, reason, staleSnapshot };
}

export function quotaFloor(snapshot, nowMs, profile) {
  if (snapshot?.probeStatus !== 'LIVE' || !Number.isFinite(Date.parse(snapshot.validUntilUtc)) ||
    Date.parse(snapshot.validUntilUtc) <= nowMs ||
    (profile && (profile.provider !== snapshot.provider || profile.workspace_type !== snapshot.workspaceType))) return null;
  const windows = ['5h', '7d'].map((key) => snapshot.windows?.[key]);
  if (windows.some((item) => !pct(item?.remainingPct) || !Number.isFinite(Date.parse(item.resetAtUtc)) ||
    Date.parse(item.resetAtUtc) <= nowMs)) return null;
  return Math.min(...windows.map((item) => item.remainingPct));
}

export function latestPhysicalUsage(db, profile) {
  const row = db.prepare('SELECT u.payload_json FROM usage_probe_snapshots u JOIN account_profiles p ON p.profile_id=u.profile_id WHERE p.project_id=? AND p.provider=? AND p.physical_dir_key=? ORDER BY u.snapshot_id DESC LIMIT 1')
    .get(profile.project_id, profile.provider, profile.physical_dir_key);
  return JSON.parse(row?.payload_json ?? 'null');
}

function agyWindows(payload) {
  const found = new Map();
  const ids = new Map([['gemini-5h', '5h'], ['gemini-weekly', '7d']]);
  function record(id, value) {
    if (!ids.has(id)) return;
    const { remaining_fraction: remaining, reset_time: reset } = value ?? {};
    const resetAtUtc = typeof reset === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(reset) ? iso(Date.parse(reset)) : null;
    if (found.has(id) || !Number.isFinite(remaining) || remaining < 0 || remaining > 1 || !resetAtUtc) {
      throw fsError('INVALID_RESPONSE');
    }
    found.set(id, { remainingPct: remaining * 100, resetAtUtc });
  }
  function walk(value, depth = 0, fromKey) {
    if (!value || typeof value !== 'object') return;
    if (depth > 64) throw fsError('INVALID_RESPONSE');
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
    } else {
      const id = value.id ?? value.bucket_id ?? value.quota_id ?? value.bucket;
      if (fromKey && id && ids.has(id) && id !== fromKey) throw fsError('INVALID_RESPONSE');
      record(fromKey ?? id, value);
      for (const [key, item] of Object.entries(value)) walk(item, depth + 1, ids.has(key) ? key : undefined);
    }
  }
  walk(payload);
  if (found.size !== 2) return null;
  return { workspaceType: 'UNKNOWN', windows: Object.fromEntries([...found].map(([id, quota]) => [ids.get(id), quota])) };
}

function codexProtocol(onQuota429) {
  const decoder = new StringDecoder('utf8');
  const replies = new Map();
  let pending = '';
  let value;
  let quotaSignaled = false;
  const send = (stream, method, id, params = {}) => stream.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  const accept = (line, stream) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    if (![1, 2, 3].includes(message.id)) return;
    if (quotaSignaled) return;
    if (replies.has(1) && !replies.has(message.id) && !message.method &&
      (message.error?.code === 429 || message.error?.data?.status === 429)) {
      quotaSignaled = true;
      onQuota429?.('codex:usage:' + message.id);
      stream.end();
      return;
    }
    if (message.method || replies.has(message.id) || message.error || !message.result || (message.id !== 1 && !replies.has(1))) {
      throw fsError('INVALID_RESPONSE');
    }
    replies.set(message.id, message.result);
    if (message.id === 1) {
      send(stream, 'initialized');
      send(stream, 'account/read', 2);
      send(stream, 'account/rateLimits/read', 3);
    } else if (replies.has(2) && replies.has(3)) {
      const account = replies.get(2).account;
      const limits = replies.get(3).rateLimits;
      const workspaceType = mapCodexPlanToWorkspaceType(account?.planType ?? limits?.planType) ?? 'UNKNOWN';
      const windows = Object.create(null);
      for (const item of [limits?.primary, limits?.secondary]) {
        const key = item?.windowDurationMins === 300 ? '5h' : item?.windowDurationMins === 10080 ? '7d' : null;
        const resetAtUtc = Number.isSafeInteger(item?.resetsAt) ? iso(item.resetsAt * 1000) : null;
        if (!key || windows[key] || !pct(item.usedPercent) || !resetAtUtc) throw fsError('INVALID_RESPONSE');
        windows[key] = { remainingPct: 100 - item.usedPercent, resetAtUtc };
      }
      value = { workspaceType, windows: { ...windows } };
      stream.end();
    }
  };
  return {
    start: (stream) => send(stream, 'initialize', 1, { clientInfo: { name: 'agent-harness-m32', version: '2.4.0' } }),
    receive(chunk, stream) {
      pending += decoder.write(chunk);
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) accept(line, stream);
    },
    result() {
      if ((pending + decoder.end()).trim()) throw fsError('INVALID_RESPONSE');
      return value;
    },
  };
}

async function probe(provider, { authDir, policy, executable, executableArgs = [], timeoutMs = 8000,
  now = Date.now, workspaceType, onSpawn, onCleanupStart, onUncertainCleanup, onQuota429, inspectProcess, inspectTree } = {}) {
  const ttlMs = Math.max(60000, policy?.routingPolicy?.usageProbeMinCacheSeconds * 1000);
  const exe = nativeExecutable(executable);
  const reject = () => { throw fsError('ERR_INVALID_PROBE_OPTIONS'); };
  if (typeof authDir !== 'string' || !path.isAbsolute(authDir) || !Number.isFinite(ttlMs) ||
    (executable != null && !exe) || !Array.isArray(executableArgs) || !executableArgs.every((arg) => typeof arg === 'string') ||
    !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || typeof now !== 'function' || !iso(now())) reject();
  let canonical;
  try {
    canonical = fs.realpathSync.native(authDir);
    if (!fs.statSync(canonical).isDirectory()) reject();
  } catch {
    reject();
  }
  const startedAt = now();
  const key = sha256(provider + '|' + canonical.toLowerCase());
  let entry = cache.get(key);
  if (!entry) {
    entry = { last: null, result: null, inflight: null, retryAt: 0 };
    cache.set(key, entry);
  }
  const cached = entry.result && startedAt < entry.retryAt ? entry.result : null;
  const result = cached ?? await (entry.inflight ??= (async () => {
    const command = provider === 'codex' ? ['app-server']
      : ['--app-data-dir', canonical, '--print', '/usage', '--output-format', 'json'];
    const execution = exe ? await runBoundedCli({
      executable: exe, args: [...executableArgs, ...command], cwd: canonical,
      env: isolatedCliEnv(provider === 'codex' ? 'CODEX_HOME' : null, canonical), timeoutMs, maxBytes: outputCap,
      protocol: provider === 'codex' ? codexProtocol(onQuota429) : null,
      onSpawn, onCleanupStart, onUncertainCleanup, inspectProcess, inspectTree,
    }) : { reason: 'SPAWN_FAILED' };
    const completedAt = now();
    let value = null;
    try {
      if (!execution.reason && provider === 'codex') value = execution.value;
      else if (!execution.reason) {
        const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(execution.value));
        if (payload?.error?.status === 429 || payload?.error?.code === 429) onQuota429?.('antigravity:usage');
        value = agyWindows(payload);
      }
    } catch {}
    if (value && ['5h', '7d'].every((window) => Date.parse(value.windows[window]?.resetAtUtc) > completedAt)) {
      entry.result = { provider, probeStatus: 'LIVE', observedAtUtc: iso(completedAt),
        validUntilUtc: iso(completedAt + ttlMs), ...value, reason: null, staleSnapshot: null };
      entry.last = entry.result;
      entry.retryAt = completedAt + ttlMs;
    } else {
      entry.result = unknownUsage(provider, completedAt, execution.reason ?? 'INVALID_RESPONSE', entry.last);
      entry.retryAt = completedAt + 5000 + Math.floor(Math.random() * 5001);
    }
    return entry.result;
  })().finally(() => { entry.inflight = null; }));
  if (result.probeStatus === 'LIVE' && quotaFloor(result, now()) === null) {
    return unknownUsage(provider, now(), 'INVALID_RESPONSE', structuredClone(result), result.workspaceType);
  }
  if (workspaceType !== undefined && (result.probeStatus === 'LIVE' && result.workspaceType !== workspaceType ||
    result.staleSnapshot && result.staleSnapshot.workspaceType !== workspaceType)) {
    return unknownUsage(provider, now(), 'WORKSPACE_MISMATCH');
  }
  return structuredClone(result);
}

export const probeAgyUsageLive = (options) => probe('antigravity', options);
export const probeCodexUsageLive = (options) => probe('codex', options);
