import fs from 'node:fs';
import { isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';

function coreEntries(entries) {
  return Object.freeze(entries.map(([name, summary]) => Object.freeze({ name, summary, source: 'HARNESS_CORE' })));
}

export const GLOBAL_CORE_RULES = coreEntries([
  ['company-workflow.md', 'Defines roles, authorization and independent review.'],
  ['team-workflow.md', 'Coordinates assignments, reviews and handoffs.'],
  ['evidence-and-claims.md', 'Matches claims to reproducible evidence.'],
  ['secure-coding.md', 'Sets secure coding and verification practices.'],
  ['review-scorecard.md', 'Defines shared review criteria.'],
  ['codex-execution-contract.md', 'Defines executor responsibilities and acceptance checks.'],
  ['error-ledger.md', 'Records confirmed regressions and prevention measures.'],
  ['owner-dialogue-log.md', 'Records owner decisions and approvals.'],
]);

export const GLOBAL_CORE_SKILLS = coreEntries([
  ['agent-orchestrate', 'Coordinates agent roles and approvals.'],
  ['agent-plan', 'Plans scoped and verifiable changes.'],
  ['agent-plan-executor', 'Implements approved plans and captures evidence.'],
  ['agent-qa-tester', 'Verifies behavior against acceptance criteria.'],
  ['agent-review-scorecard', 'Reviews changes against the shared scorecard.'],
  ['agent-scorecard-repair', 'Addresses findings within approved scope.'],
  ['agent-handoff', 'Documents ownership, evidence and remaining work.'],
  ['agent-research', 'Collects and evaluates sources.'],
  ['secure-coding-self-check', 'Checks implementation security boundaries.'],
  ['systematic-debugging', 'Identifies the cause of observed failures.'],
  ['karpathy-guidelines', 'Keeps implementation focused and verifiable.'],
]);

function readUserSkills(directory) {
  if (!directory) return [];
  try {
    return fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !/unity|fusion|plastic[-_]?scm|do[-_ ]?an[-_ ]?3/i.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .flatMap((name) => {
        try {
          return fs.statSync(path.join(directory, name, 'SKILL.md')).isFile()
            ? [{ name, source: 'USER_GLOBAL' }] : [];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

function mergeEntries(core, project, inheritGlobalCore) {
  const localEntries = project.map((entry) => ({
    ...(typeof entry === 'string' ? { name: entry } : { name: entry.name, summary: entry.summary }),
    source: 'PROJECT_LOCAL',
  }));
  const globalNames = new Set(core.map(({ name }) => name.toLowerCase()));
  const overlaps = [...new Set(localEntries.map(({ name }) => name.toLowerCase())
    .filter((name) => inheritGlobalCore && globalNames.has(name)))].sort();
  const overlapNames = new Set(overlaps);
  const decorate = (entry, namespace) => ({
    ...entry, key: namespace + '/' + entry.name, overlap: overlapNames.has(entry.name.toLowerCase()),
  });
  const global = core.map((entry) => decorate(entry, entry.source === 'USER_GLOBAL' ? 'user' : 'core'));
  const local = localEntries.map((entry) => decorate(entry, 'project'));
  return { global, local, merged: inheritGlobalCore ? [...global, ...local] : local, overlaps };
}

export function mergeRulesAndSkills({
  projectRules = [], projectSkills = [], inheritGlobalCore = true, userGlobalSkillsDir = null,
} = {}) {
  const skills = mergeEntries([...GLOBAL_CORE_SKILLS, ...readUserSkills(userGlobalSkillsDir)], projectSkills, inheritGlobalCore);
  const rules = mergeEntries(GLOBAL_CORE_RULES, projectRules, inheritGlobalCore);
  return {
    inheritGlobalCore,
    globalCore: { rules: rules.global, skills: skills.global },
    projectLocal: { rules: rules.local, skills: skills.local },
    merged: { rules: rules.merged, skills: skills.merged },
    overlapRules: rules.overlaps,
    overlapSkills: skills.overlaps,
    conflictPolicy: 'KEEP_BOTH_PROJECT_PRECEDENCE_FOR_DOMAIN',
  };
}

const QR_L_VERSIONS = [
  { dataCodewords: 19, eccCodewords: 7 },
  { dataCodewords: 34, eccCodewords: 10 },
  { dataCodewords: 55, eccCodewords: 15 },
  { dataCodewords: 80, eccCodewords: 20 },
];

function qrData(bytes, capacity) {
  const bits = [];
  const append = (value, width) => {
    for (let i = width - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  append(0b0100, 4);
  append(bytes.length, 8);
  for (const byte of bytes) append(byte, 8);
  append(0, Math.min(4, capacity * 8 - bits.length));
  append(0, (8 - bits.length % 8) % 8);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    data.push(bits.slice(i, i + 8).reduce((byte, bit) => byte * 2 + bit, 0));
  }
  for (let pad = 0; data.length < capacity; pad++) data.push(pad % 2 === 0 ? 0xec : 0x11);
  return data;
}

function qrFieldMultiply(left, right) {
  let result = 0;
  while (right !== 0) {
    if (right & 1) result ^= left;
    right >>>= 1;
    left = (left << 1) ^ (left & 0x80 ? 0x11d : 0);
  }
  return result;
}

function qrCorrection(data, degree) {
  let generator = [1];
  for (let i = 0, root = 1; i < degree; i++, root = qrFieldMultiply(root, 2)) {
    const next = new Array(generator.length + 1).fill(0);
    for (let j = 0; j < generator.length; j++) {
      next[j] ^= generator[j];
      next[j + 1] ^= qrFieldMultiply(generator[j], root);
    }
    generator = next;
  }
  const remainder = [...data, ...new Array(degree).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const factor = remainder[i];
    for (let j = 0; j < generator.length; j++) remainder[i + j] ^= qrFieldMultiply(generator[j], factor);
  }
  return remainder.slice(data.length);
}

export function buildQrSvgModel(text) {
  if (typeof text !== 'string') throw new TypeError('QR payload must be a string');
  const bytes = Buffer.from(text, 'utf8');
  const versionIndex = QR_L_VERSIONS.findIndex(({ dataCodewords }) => bytes.length <= dataCodewords - 2);
  if (versionIndex < 0) throw new RangeError('QR payload exceeds 78 bytes');
  const { dataCodewords, eccCodewords } = QR_L_VERSIONS[versionIndex];
  const data = qrData(bytes, dataCodewords);
  const codewords = [...data, ...qrCorrection(data, eccCodewords)];
  const size = 21 + versionIndex * 4;
  const modules = Array.from({ length: size }, () => new Array(size).fill(null));
  const set = (x, y, dark) => { modules[y][x] = dark; };

  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        const radius = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && y >= 0 && x < size && y < size) set(x, y, radius !== 2 && radius !== 4);
      }
    }
  }
  if (versionIndex > 0) {
    const center = size - 7;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        set(center + dx, center + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }

  const formatLevelLMaskZero = 0x77c4;
  const formatBit = (i) => Boolean((formatLevelLMaskZero >>> i) & 1);
  for (let i = 0; i <= 5; i++) set(8, i, formatBit(i));
  set(8, 7, formatBit(6));
  set(8, 8, formatBit(7));
  set(7, 8, formatBit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, formatBit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, formatBit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, formatBit(i));
  set(8, size - 8, true);

  let bitIndex = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const y = upward ? size - 1 - i : i;
      for (const x of [right, right - 1]) {
        if (modules[y][x] !== null) continue;
        const dark = Boolean(((codewords[bitIndex >>> 3] ?? 0) >>> (7 - bitIndex % 8)) & 1);
        set(x, y, dark !== ((x + y) % 2 === 0));
        bitIndex++;
      }
    }
    upward = !upward;
  }

  const segments = [];
  modules.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) segments.push('M ' + x + ' ' + y + ' h1v1h-1z');
  }));
  return { size, modules, pathData: segments.join(' ') };
}

const loopbackHost = /^(127\.0\.0\.1|localhost)(:\d+)?$/i;
export const isLoopbackHostHeader = (hostHeader) => typeof hostHeader === 'string' && loopbackHost.test(hostHeader);

function ipv4Scope(address) {
  if (typeof address !== 'string' || !isIPv4(address)) return null;
  const [a, b] = address.split('.').map(Number);
  if (a === 100 && b >= 64 && b <= 127) return 'tailscale';
  if (a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168) return 'lan';
  return null;
}

function parseHostHeader(value) {
  if (typeof value !== 'string' || /[\s\x00-\x1f\x7f]/u.test(value)) return null;
  const match = /^([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::(\d+))?$/i.exec(value);
  if (!match || match[2] !== undefined && (Number(match[2]) < 1 || Number(match[2]) > 65535)) return null;
  return match[1].toLowerCase();
}

export function isAllowedRemoteHostHeader(hostHeader, { remoteEnabled = false } = {}) {
  if (remoteEnabled !== true) return isLoopbackHostHeader(hostHeader);
  const hostname = parseHostHeader(hostHeader);
  return hostname !== null && (isLoopbackHostHeader(hostHeader) || ipv4Scope(hostname) !== null);
}

export function discoverRemoteUrls({ port, networkInterfaces = os.networkInterfaces() }) {
  const tailscale = new Set();
  const lan = new Set();
  for (const records of Object.values(networkInterfaces)) {
    for (const entry of records ?? []) {
      if (entry.internal || entry.family !== 'IPv4') continue;
      const scope = ipv4Scope(entry.address);
      if (scope) (scope === 'tailscale' ? tailscale : lan).add('http://' + entry.address + ':' + port);
    }
  }
  const tailscaleUrls = [...tailscale];
  const lanUrls = [...lan];
  const localUrl = 'http://127.0.0.1:' + port;
  return { preferredUrl: tailscaleUrls[0] ?? lanUrls[0] ?? localUrl, tailscaleUrls, lanUrls, localUrl };
}
