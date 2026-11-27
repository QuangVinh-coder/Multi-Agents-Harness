
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { atomicWriteFileSameVolume, fsError, isSafeId, lstatOrMissing, requirePhysicalDirectory } from './fs_safe.mjs';

export const defaultInstancePorts = Object.freeze(Array.from({ length: 10 }, (_, i) => 4790 + i));
const startupTimeout = 5_000;
const pollInterval = 50;
const portValid = (port) => Number.isInteger(port) && port >= 0 && port <= 65535;
const pidValid = (pid) => Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff;
const loopbackUrl = (port) => 'http://127.0.0.1:' + port;
const claimNamePattern = /^([1-9]\d*)-([a-f0-9-]{36})\.json$/;

function defaultIsPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

function defaultProbeHealth(url) {
  return new Promise((resolve) => {
    const request = http.get(url + '/api/health', { agent: false, signal: AbortSignal.timeout(500) }, (response) => {
      if (response.statusCode !== 200) {
        response.destroy();
        resolve(null);
        return;
      }
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > 4096) response.destroy();
      });
      response.once('close', () => resolve(null));
      response.once('error', () => resolve(null));
      response.once('end', () => {
        try { resolve(JSON.parse(body)); } catch { resolve(null); }
      });
    });
    request.once('error', () => resolve(null));
  });
}

function readJson(file) {
  const stat = lstatOrMissing(file);
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink()) throw fsError('ERR_FS_UNSAFE_PATH', { path: file });
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ENOENT') return null;
    throw error;
  }
}

function remove(file) {
  try {
    fs.unlinkSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function validLock(lock) {
  return lock?.version === 1 && pidValid(lock.pid) && portValid(lock.port) && lock.port !== 0 &&
    lock.url === loopbackUrl(lock.port) && isSafeId(lock.instanceId);
}

async function probeWithin(probe, url, remaining) {
  const controller = new AbortController();
  try {
    return await Promise.race([
      Promise.resolve().then(() => probe(url)).catch(() => null),
      delay(Math.max(0, Math.min(500, remaining)), null, { signal: controller.signal }),
    ]);
  } finally {
    controller.abort();
  }
}

export async function acquireSingleInstanceLock({
  dataDir, preferredPorts = defaultInstancePorts, isPidAlive = defaultIsPidAlive, probeHealth = defaultProbeHealth,
} = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir) || !Array.isArray(preferredPorts) ||
    !preferredPorts.every(portValid) || typeof isPidAlive !== 'function' || typeof probeHealth !== 'function') {
    throw fsError('ERR_INVALID_ARG_VALUE');
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const physical = requirePhysicalDirectory(dataDir);
  const claimsDir = path.join(physical, '.harness_instance_claims');
  try {
    fs.mkdirSync(claimsDir);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  requirePhysicalDirectory(claimsDir);
  const lockPath = path.join(physical, 'harness_instance.lock.json');
  const instanceId = randomUUID();
  const pid = process.pid;
  const claimName = pid + '-' + instanceId + '.json';
  const claimPath = path.join(claimsDir, claimName);
  const deadline = performance.now() + startupTimeout;
  const remaining = () => deadline - performance.now();
  let ownClaim = false;
  let held = false;

  async function readPublic() {
    const lock = readJson(lockPath);
    if (!validLock(lock) || !(await isPidAlive(lock.pid))) return { live: false };
    const health = await probeWithin(probeHealth, lock.url, remaining());
    if (health?.ok === true && health.service === 'agent-harness' && health.pid === lock.pid && health.instanceId === lock.instanceId) {
      return { live: true, existing: { mode: 'EXISTING_INSTANCE', url: lock.url, pid: lock.pid, port: lock.port } };
    }
    return { live: true };
  }

  async function liveClaims() {
    const claims = [];
    for (const name of fs.readdirSync(claimsDir)) {
      const match = claimNamePattern.exec(name);
      if (!match || name === claimName || !pidValid(Number(match[1]))) continue;
      const otherPath = path.join(claimsDir, name);
      if (!(await isPidAlive(Number(match[1])))) {
        remove(otherPath);
        continue;
      }
      const other = readJson(otherPath);
      if (other === null && !lstatOrMissing(otherPath)) continue;
      claims.push({
        instanceId: match[2],
        choosing: other?.choosing !== false || !Number.isSafeInteger(other.ticket) || other.ticket < 1,
        ticket: Number.isSafeInteger(other?.ticket) && other.ticket > 0 ? other.ticket : null,
      });
    }
    return claims;
  }

  try {
    const published = await readPublic();
    if (published.existing) return published.existing;
    atomicWriteFileSameVolume(claimPath, JSON.stringify({ choosing: true, ticket: null }));
    ownClaim = true;
    const ticket = (await liveClaims()).reduce((max, claim) => Math.max(max, claim.ticket ?? 0), 0) + 1;
    if (!Number.isSafeInteger(ticket)) throw fsError('ERR_INSTANCE_START_TIMEOUT');
    atomicWriteFileSameVolume(claimPath, JSON.stringify({ choosing: false, ticket }));
    let publicState = published;
    while (remaining() > 0) {
      publicState = await readPublic();
      if (publicState.existing) return publicState.existing;
      if (!publicState.live) {
        const claims = await liveClaims();
        const wait = claims.some((claim) => claim.choosing || claim.ticket < ticket ||
          (claim.ticket === ticket && claim.instanceId < instanceId));
        if (!wait) {
          const current = await readPublic();
          if (current.existing) return current.existing;
          publicState = current;
          if (!current.live) {
            remove(lockPath);
            held = true;
            break;
          }
        }
      }
      const waitMs = Math.min(pollInterval, remaining());
      if (waitMs > 0) await delay(waitMs);
    }
    if (!held) throw fsError(publicState.live ? 'ERR_INSTANCE_UNVERIFIED' : 'ERR_INSTANCE_START_TIMEOUT');
  } finally {
    if (ownClaim && !held) remove(claimPath);
  }
  let publishAttempted = false;
  let released = false;
  const ports = [...preferredPorts];
  const release = async () => {
    if (released) return;
    try {
      const current = readJson(lockPath);
      if (current?.pid === pid && current.instanceId === instanceId) remove(lockPath);
    } finally {
      remove(claimPath);
      released = true;
    }
  };
  const publish = async ({ host, port, url } = {}) => {
    if (publishAttempted || released || host !== '127.0.0.1' || !portValid(port) || port === 0 ||
      url !== loopbackUrl(port)) throw fsError('ERR_INVALID_ARG_VALUE');
    publishAttempted = true;
    if (!lstatOrMissing(claimPath)?.isFile()) throw fsError('ERR_INSTANCE_START_TIMEOUT');
    atomicWriteFileSameVolume(lockPath, JSON.stringify({ version: 1, pid, port, url, instanceId }) + '\n');
  };
  return { mode: 'NEW_INSTANCE', dataDir: physical, lockPath, instanceId, pid, ports, publish, release };
}

export async function releaseSingleInstanceLock(handle) {
  if (handle?.mode !== 'NEW_INSTANCE' || typeof handle.release !== 'function') throw fsError('ERR_INVALID_ARG_VALUE');
  await handle.release();
}

export async function listenOnDynamicPort(server, { host = '127.0.0.1', ports = defaultInstancePorts } = {}) {
  if (typeof host !== 'string' || !Array.isArray(ports) || !ports.every(portValid)) throw fsError('ERR_INVALID_ARG_VALUE');
  for (const port of ports) {
    try {
      await new Promise((resolve, reject) => {
        const cleanup = () => {
          server.off('error', onError);
          server.off('listening', onListening);
        };
        const onError = (error) => { cleanup(); reject(error); };
        const onListening = () => { cleanup(); resolve(); };
        server.once('error', onError);
        server.once('listening', onListening);
        try {
          server.listen(port, host);
        } catch (error) {
          onError(error);
        }
      });
      const bound = server.address();
      const originHost = host.includes(':') ? '[' + host + ']' : host;
      return { host, port: bound.port, url: 'http://' + originHost + ':' + bound.port };
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  throw fsError('ERR_INSTANCE_NO_FREE_PORT', { ports: [...ports] });
}
