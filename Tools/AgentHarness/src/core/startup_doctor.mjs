import path from 'node:path';
import { fsError, windows } from './fs_safe.mjs';
import { isolatedCliEnv, resolveNativeTool } from './model_policy.mjs';
import { detectProjectStack } from './stack_adapter.mjs';
import { runBoundedCli } from './usage_probes.mjs';

export async function runStartupDoctor({ projectRoot, dataDir, executables = {}, timeoutMs = 3000 } = {}) {
  const { stack, detectedStacks } = detectProjectStack(projectRoot);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw fsError('ERR_INVALID_DOCTOR_OPTIONS');
  const tools = await Promise.all(['node', 'agy', 'codex', 'claude', 'git', 'cm'].map(async (name) => {
    const executable = resolveNativeTool(name, name === 'node' ? process.execPath : executables[name]);
    if (!executable) return { name, status: 'MISSING', version: null };
    const result = await runBoundedCli({
      executable, args: [name === 'cm' ? 'version' : '--version'], cwd: projectRoot, env: isolatedCliEnv(),
      timeoutMs, maxBytes: 65536,
    });
    if (result.reason) return { name, status: result.reason === 'TIMEOUT' ? 'TIMEOUT' : 'ERROR', version: null };
    const output = result.value.toString('utf8') + '\n' + result.stderr.toString('utf8');
    const version = /(?:^|\s)v?(\d{1,4}\.\d{1,8}(?:\.\d{1,8}){0,3}(?:-[a-z0-9][a-z0-9.-]{0,30})?)(?=\s|$)/i.exec(output)?.[1] ?? null;
    const status = !version ? 'ERROR' : name === 'node' && Number(version.split('.')[0]) !== 24 ? 'UNSUPPORTED' : 'OK';
    return { name, status, version };
  }));
  const guidance = windows ? [{ type: 'OWNER-ONLY',
    message: 'Chỉ Owner mới có thể thêm thư mục dữ liệu này vào danh sách loại trừ của Microsoft Defender.',
    dataDir: path.resolve(dataDir) }] : [];
  return { stack, tools, guidance, detectedStacks };
}
