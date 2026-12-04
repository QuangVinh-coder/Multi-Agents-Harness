/**
 * Core thu thập loại dự án và phiên bản CLI cho bảng chẩn đoán khi Owner mở Harness.
 */
import filePath from 'node:path';
import { createFileSystemError, windows } from './safe_file_system_operation.mjs';
import { isolatedCliEnv, resolveNativeTool } from './model_policy.mjs';
import { detectProjectStack } from './stack_adapter.mjs';
import { runBoundedCli } from './usage_probes.mjs';

const DEFAULT_TIMEOUT_MS = 3_000;
const MAX_OUTPUT_BYTES = 65_536;
const REQUIRED_NODE_MAJOR = 24;

/** Đọc phiên bản CLI theo mẫu chung và kiểm riêng đầu ra có `git version`. */
export function readToolVersion(output, toolName = '') {
  const hasGitVersionPrefix = /\bgit\s+version\b/i.test(output);
  if (toolName === 'git' || hasGitVersionPrefix) {
    const gitVersion = /\bgit\s+version\s+(\d{1,4}\.\d{1,8}(?:\.\d{1,8}){0,2}(?:\.windows\.\d{1,4})?)(?=\s|$)/i.exec(output)?.[1];
    if (gitVersion || hasGitVersionPrefix) return gitVersion ?? null;
  }
  return /(?:^|\s)v?(\d{1,4}\.\d{1,8}(?:\.\d{1,8}){0,3}(?:-(?:alpha|beta|rc|dev|next|canary|preview)(?:\.\d{1,6})?)?)(?=\s|$)/i.exec(output)?.[1] ?? null;
}

/** Kiểm các CLI theo thời hạn riêng và trả phiên bản, trạng thái cùng hướng dẫn cho dự án đang mở. */
export async function runStartupDoctor({ projectRoot, dataDir, executables = {}, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const { stack, detectedStacks } = detectProjectStack(projectRoot);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw createFileSystemError('ERR_INVALID_DOCTOR_OPTIONS');
  const tools = await Promise.all(['node', 'agy', 'codex', 'claude', 'git', 'cm'].map(async (name) => {
    const executable = resolveNativeTool(name, name === 'node' ? process.execPath : executables[name]);
    if (!executable) return { name, status: 'MISSING', version: null };
    const result = await runBoundedCli({
      executable, args: [name === 'cm' ? 'version' : '--version'], cwd: projectRoot, env: isolatedCliEnv(),
      timeoutMs, maxBytes: MAX_OUTPUT_BYTES,
    });
    if (result.reason) return { name, status: result.reason === 'TIMEOUT' ? 'TIMEOUT' : 'ERROR', version: null };
    const output = result.value.toString('utf8') + '\n' + result.stderr.toString('utf8');
    const version = readToolVersion(output, name);
    if (!version) return { name, status: 'ERROR', version };
    const isUnsupportedNode = name === 'node' && Number(version.split('.')[0]) !== REQUIRED_NODE_MAJOR;
    const status = isUnsupportedNode ? 'UNSUPPORTED' : 'OK';
    return { name, status, version };
  }));
  const guidance = windows ? [{ type: 'OWNER-ONLY',
    message: 'Chỉ Owner mới có thể thêm thư mục dữ liệu này vào danh sách loại trừ của Microsoft Defender.',
    dataDir: filePath.resolve(dataDir) }] : [];
  return { stack, tools, guidance, detectedStacks };
}
