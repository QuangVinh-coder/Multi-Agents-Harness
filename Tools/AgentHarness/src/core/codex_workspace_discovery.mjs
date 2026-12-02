/**
 * Khám phá đa workspace cho Codex CLI 0.170 (ACC-02, ACC-03, RSK-07).
 * Ưu tiên Phương án A (`accountSession/list` qua `experimentalApi: true`, cô lập tiến trình
 * `app-server` và `CODEX_HOME` riêng theo từng workspace để `accountSession/switch` không cắt luồng
 * đang chạy của workspace khác). Nếu CLI không hỗ trợ đồng thời từ 1 lần đăng nhập, tự kích hoạt
 * Phương án B minh bạch (đăng nhập riêng từng `CODEX_HOME`, không sao chép raw OAuth token).
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { createFileSystemError, sha256 } from './safe_file_system_operation.mjs';
import { isolatedCliEnv, nativeExecutable } from './model_policy.mjs';
import { runBoundedCli } from './usage_probes.mjs';

const DEFAULT_DISCOVERY_TIMEOUT_MILLISECONDS = 10_000;
const MAXIMUM_DISCOVERY_OUTPUT_BYTES = 524_288;

/** Tạo khóa định danh chuẩn hóa cho một hồ sơ theo (providerId, canonicalUserId, workspaceId) (ACC-03). */
export function buildCanonicalAccountIdentityKey({ provider, canonicalUserId, workspaceId }) {
  const normalizedProvider = String(provider ?? '').trim().toLowerCase();
  const normalizedUser = String(canonicalUserId ?? '').trim().toLowerCase();
  const normalizedWorkspace = String(workspaceId ?? '').trim().toLowerCase();
  if (!normalizedProvider || !normalizedUser || !normalizedWorkspace) return null;
  return `${normalizedProvider}::${normalizedUser}::${normalizedWorkspace}`;
}

/** Chuẩn hóa danh sách phiên và workspace từ phản hồi `accountSession/list` của Codex CLI 0.170. */
export function parseCodexAccountSessionsResponse(sessionsResponse) {
  const rawSessions = Array.isArray(sessionsResponse?.sessions) ? sessionsResponse.sessions : [];
  const discoveredWorkspaces = [];
  const seenIdentityKeys = new Set();

  for (const sessionEntry of rawSessions) {
    if (!sessionEntry || typeof sessionEntry !== 'object') continue;
    const normalizedEmail = typeof sessionEntry.email === 'string' && sessionEntry.email.trim()
      ? sessionEntry.email.trim().toLowerCase()
      : null;
    const canonicalUserId = typeof sessionEntry.userId === 'string' && sessionEntry.userId.trim()
      ? sessionEntry.userId.trim()
      : normalizedEmail
        ? 'emailhash:' + sha256(normalizedEmail).slice(0, 24)
        : sessionEntry.sessionId;
    const emailHash = normalizedEmail ? sha256(normalizedEmail) : null;
    const rawWorkspaces = Array.isArray(sessionEntry.workspaces) ? sessionEntry.workspaces : [];

    for (const workspaceEntry of rawWorkspaces) {
      const workspaceId = String(workspaceEntry?.accountId ?? '').trim();
      if (!workspaceId) continue;
      const canonicalKey = buildCanonicalAccountIdentityKey({
        provider: 'codex',
        canonicalUserId,
        workspaceId,
      });
      if (canonicalKey && seenIdentityKeys.has(canonicalKey)) continue;
      if (canonicalKey) seenIdentityKeys.add(canonicalKey);

      const workspaceKind = String(workspaceEntry?.kind ?? '').trim().toLowerCase();
      const workspaceType = workspaceKind === 'personal'
        ? 'PERSONAL'
        : workspaceKind === 'workspace'
          ? 'BUSINESS'
          : 'UNKNOWN';

      discoveredWorkspaces.push({
        provider: 'codex',
        sessionId: sessionEntry.sessionId,
        canonicalUserId,
        workspaceId,
        canonicalIdentityKey: canonicalKey,
        workspaceType,
        workspaceName: typeof workspaceEntry?.name === 'string' && workspaceEntry.name.trim()
          ? workspaceEntry.name.trim()
          : workspaceType === 'PERSONAL'
            ? 'Personal'
            : workspaceId,
        emailHash,
        isSelectedWorkspace: sessionEntry.selectedWorkspaceAccountId === workspaceId,
        isActiveSession: Boolean(sessionEntry.isActive),
      });
    }
  }

  // Cảnh báo trung thực khi cùng 1 canonicalUserId có nhiều workspace (không suy diễn có 2 hạn mức độc lập — ACC-03).
  const countByUser = new Map();
  for (const workspaceItem of discoveredWorkspaces) {
    countByUser.set(workspaceItem.canonicalUserId, (countByUser.get(workspaceItem.canonicalUserId) ?? 0) + 1);
  }
  return discoveredWorkspaces.map((workspaceItem) => ({
    ...workspaceItem,
    sharedAllowanceWarning: (countByUser.get(workspaceItem.canonicalUserId) ?? 0) > 1
      ? 'Nhiều workspace thuộc cùng một tài khoản OpenAI; không tự suy diễn có hạn mức độc lập nếu hãng dùng chung allowance.'
      : null,
  }));
}

/** Tạo giao thức JSON-RPC bật experimentalApi để gọi `accountSession/list` mà không thực hiện `switch` trên phiên đang chạy. */
function createCodexWorkspaceDiscoveryProtocol() {
  const decoder = new StringDecoder('utf8');
  const replies = new Map();
  let pendingLine = '';
  let parsedOutcome = null;
  const writeMessage = (stream, method, identifier, parameters = {}) => {
    stream.write(JSON.stringify({ jsonrpc: '2.0', id: identifier, method, params: parameters }) + '\n');
  };
  const handleLine = (line, stream) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    if (![1, 2].includes(message.id)) return;
    if (message.id === 2 && message.error) {
      parsedOutcome = {
        methodSupported: false,
        errorCode: message.error.code ?? 'METHOD_UNSUPPORTED',
        errorMessage: message.error.message ?? 'accountSession/list unsupported',
        workspaces: [],
      };
      stream.end();
      return;
    }
    if (message.method || replies.has(message.id) || message.error || !message.result || (message.id !== 1 && !replies.has(1))) {
      throw createFileSystemError('INVALID_RESPONSE');
    }
    replies.set(message.id, message.result);
    if (message.id === 1) {
      writeMessage(stream, 'initialized');
      writeMessage(stream, 'accountSession/list', 2, { refreshWorkspaceMetadata: true });
    } else if (message.id === 2) {
      parsedOutcome = {
        methodSupported: true,
        activeSessionId: message.result?.activeSessionId ?? null,
        workspaces: parseCodexAccountSessionsResponse(message.result),
      };
      stream.end();
    }
  };
  return {
    start: (stream) => writeMessage(stream, 'initialize', 1, {
      clientInfo: { name: 'agent-harness-workspace-discovery', version: '2.5.0' },
      capabilities: { experimentalApi: true },
    }),
    receive(chunk, stream) {
      pendingLine += decoder.write(chunk);
      const lines = pendingLine.split(/\r?\n/u);
      pendingLine = lines.pop();
      for (const line of lines) handleLine(line, stream);
    },
    result() {
      if ((pendingLine + decoder.end()).trim()) throw createFileSystemError('INVALID_RESPONSE');
      return parsedOutcome;
    },
  };
}

/**
 * Khám phá workspace Codex an toàn trong một tiến trình `app-server` độc lập theo đúng `authDir` (RSK-07).
 * Luôn trả rõ chế độ thực tế:
 * - `OPTION_A_DISCOVERY_WITH_ISOLATED_PROFILES`: phát hiện được workspace qua `accountSession/list`, nhưng để chạy song song không bị `accountSession/switch` cắt thread của workspace khác và không sao chép token thô (POL-02), mỗi workspace vẫn chạy trên thư mục `CODEX_HOME` và tiến trình `app-server` cô lập riêng.
 * - `OPTION_B_SEPARATE_MANAGED_SIGN_IN`: khi CLI không hỗ trợ `accountSession/list` hoặc chưa có phiên đăng nhập.
 */
export async function discoverCodexWorkspacesSafe({
  authDir,
  executable,
  executableArgs = [],
  timeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MILLISECONDS,
} = {}) {
  const resolvedExecutable = nativeExecutable(executable);
  if (typeof authDir !== 'string' || !filePath.isAbsolute(authDir) || !resolvedExecutable) {
    return {
      mode: 'OPTION_B_SEPARATE_MANAGED_SIGN_IN',
      optionASupportedForConcurrentSingleLogin: false,
      isolatedAppServerRequired: true,
      methodSupported: false,
      workspaces: [],
      reason: 'DISCOVERY_OPTIONS_INVALID',
      guidance: 'Mở luồng đăng nhập riêng cho từng workspace trong thư mục CODEX_HOME cô lập (Phương án B).',
    };
  }

  const canonicalDirectory = fileSystem.realpathSync.native(authDir);
  const execution = await runBoundedCli({
    executable: resolvedExecutable,
    args: [...executableArgs, 'app-server'],
    cwd: canonicalDirectory,
    env: isolatedCliEnv('CODEX_HOME', canonicalDirectory),
    timeoutMs,
    maxBytes: MAXIMUM_DISCOVERY_OUTPUT_BYTES,
    protocol: createCodexWorkspaceDiscoveryProtocol(),
  });

  if (execution.reason || !execution.value || !execution.value.methodSupported) {
    return {
      mode: 'OPTION_B_SEPARATE_MANAGED_SIGN_IN',
      optionASupportedForConcurrentSingleLogin: false,
      isolatedAppServerRequired: true,
      methodSupported: false,
      workspaces: [],
      reason: execution.reason ?? execution.value?.errorMessage ?? 'ACCOUNT_SESSION_LIST_UNAVAILABLE',
      guidance: 'CLI hiện tại không hỗ trợ khám phá đa workspace qua accountSession/list; dùng Phương án B (đăng nhập riêng từng hồ sơ CODEX_HOME).',
    };
  }

  const workspaces = execution.value.workspaces ?? [];
  const multipleWorkspacesFound = workspaces.length > 1;
  return {
    mode: multipleWorkspacesFound ? 'OPTION_A_DISCOVERY_WITH_OPTION_B_CONCURRENT_ISOLATION' : 'OPTION_A_DISCOVERY_ONLY',
    optionASupportedForConcurrentSingleLogin: false,
    isolatedAppServerRequired: true,
    methodSupported: true,
    activeSessionId: execution.value.activeSessionId,
    workspaces,
    reason: null,
    guidance: multipleWorkspacesFound
      ? 'Đã khám phá các workspace qua accountSession/list (Phương án A). Để chạy đồng thời không bị accountSession/switch cắt thread đang chạy (RSK-07) và không sao chép raw OAuth token (POL-02), mỗi workspace được tạo hồ sơ CODEX_HOME và tiến trình app-server cô lập riêng.'
      : 'Đã kiểm tra workspace qua accountSession/list với tiến trình app-server cô lập.',
  };
}
