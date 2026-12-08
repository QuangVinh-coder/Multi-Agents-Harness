/**
 * HTTP Controller phía máy chủ của Agent Harness.
 * Kiểm tra địa chỉ và quyền của yêu cầu trước khi gọi engine hoặc chuyển sự kiện tới trình duyệt qua SSE.
 */
import fileSystem from 'node:fs';
import http from 'node:http';
import { createServer as createEncryptedServer } from 'node:https';
import { createSecureContext } from 'node:tls';
import filePath from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createFileSystemError } from '../core/safe_file_system_operation.mjs';
import { hashProjectRoot } from '../core/workspace_isolation.mjs';
import { createHarnessEngine, probeCodexAppServerLive, probeAgyModelsLive } from '../models/harness_engine.mjs';
import { createRemoteAccessController, isAllowedRemoteHostHeader, isLoopbackHostHeader } from './remote_access.mjs';
import { loadFrontendDistribution } from './frontend_distribution.mjs';

const srcDir = fileURLToPath(new URL('../', import.meta.url));
const DEFAULT_FOLDER_PICKER_TITLE = 'Chọn thư mục dự án — Agent Harness';
const MAXIMUM_FOLDER_PICKER_TITLE_LENGTH = 120;
const STATIC_PICK_FOLDER_PS = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

# Hiển thị hộp thoại Explorer thật ở chế độ chọn thư mục, có taskbar và tự đưa lên tiền cảnh.
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class HarnessFolderPicker
{
    private static readonly Guid FileOpenDialogClass = new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7");
    private static readonly IntPtr TopMostWindowHandle = new IntPtr(-1);
    private static readonly IntPtr NonTopMostWindowHandle = new IntPtr(-2);
    private const uint PickFolders = 0x20;
    private const uint ForceFileSystem = 0x40;
    private const uint PathMustExist = 0x800;
    private const uint FileSystemPath = 0x80058000;
    private const int Cancelled = unchecked((int)0x800704C7);
    private const int ShowNormalWindow = 1;
    private const uint KeepSizeAndPositionShow = 0x0001 | 0x0002 | 0x0040;

    private delegate bool EnumThreadWindowCallback(IntPtr windowHandle, IntPtr parameter);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    private static extern bool EnumThreadWindows(uint threadIdentifier, EnumThreadWindowCallback callback, IntPtr parameter);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr windowHandle, StringBuilder classNameBuffer, int maximumCount);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr windowHandle, int commandShow);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr windowHandle, IntPtr insertAfterHandle, int x, int y, int width, int height, uint flags);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr windowHandle, out uint processIdentifier);

    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint attachThreadIdentifier, uint attachToThreadIdentifier, bool attach);

    [DllImport("user32.dll")]
    private static extern bool BringWindowToTop(IntPtr windowHandle);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr windowHandle);

    [DllImport("user32.dll")]
    private static extern bool AllowSetForegroundWindow(int processIdentifier);

    // Các phương thức COM phải giữ đúng thứ tự IFileDialog, kể cả phần không gọi.
    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr specifications);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem folder);
        void SetFolder(IShellItem folder);
        void GetFolder(out IShellItem folder);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName(out IntPtr name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler(IntPtr bindingContext, ref Guid handler, ref Guid interfaceId, out IntPtr result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint format, out IntPtr name);
    }

    private static IntPtr FindDialogWindowForThread(uint userInterfaceThreadIdentifier)
    {
        IntPtr matchedWindowHandle = IntPtr.Zero;
        EnumThreadWindows(userInterfaceThreadIdentifier, (windowHandle, parameter) =>
        {
            var classNameBuilder = new StringBuilder(64);
            if (GetClassName(windowHandle, classNameBuilder, classNameBuilder.Capacity) > 0
                && classNameBuilder.ToString() == "#32770")
            {
                matchedWindowHandle = windowHandle;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return matchedWindowHandle;
    }

    private static void PromoteDialogWindowToForeground(IntPtr dialogHandle)
    {
        AllowSetForegroundWindow(-1);
        ShowWindow(dialogHandle, ShowNormalWindow);
        SetWindowPos(dialogHandle, TopMostWindowHandle, 0, 0, 0, 0, KeepSizeAndPositionShow);

        IntPtr foregroundWindow = GetForegroundWindow();
        uint unusedProcessIdentifier;
        uint foregroundThreadIdentifier = foregroundWindow != IntPtr.Zero
            ? GetWindowThreadProcessId(foregroundWindow, out unusedProcessIdentifier)
            : 0;
        uint currentThreadIdentifier = GetCurrentThreadId();
        bool attached = false;
        try
        {
            if (foregroundThreadIdentifier != 0 && foregroundThreadIdentifier != currentThreadIdentifier)
            {
                attached = AttachThreadInput(currentThreadIdentifier, foregroundThreadIdentifier, true);
            }
            BringWindowToTop(dialogHandle);
            SetForegroundWindow(dialogHandle);
        }
        finally
        {
            if (attached)
            {
                AttachThreadInput(currentThreadIdentifier, foregroundThreadIdentifier, false);
            }
            SetWindowPos(dialogHandle, NonTopMostWindowHandle, 0, 0, 0, 0, KeepSizeAndPositionShow);
        }
    }

    public static string SelectFolder(string title)
    {
        var dialog = (IFileDialog)Activator.CreateInstance(Type.GetTypeFromCLSID(FileOpenDialogClass, true));
        uint userInterfaceThreadIdentifier = GetCurrentThreadId();
        bool dialogCompleted = false;
        var promoterThread = new Thread(() =>
        {
            for (int attempt = 0; attempt < 60 && !Volatile.Read(ref dialogCompleted); attempt++)
            {
                IntPtr dialogHandle = FindDialogWindowForThread(userInterfaceThreadIdentifier);
                if (dialogHandle != IntPtr.Zero)
                {
                    PromoteDialogWindowToForeground(dialogHandle);
                    return;
                }
                Thread.Sleep(40);
            }
        });
        promoterThread.IsBackground = true;
        try
        {
            uint options;
            dialog.GetOptions(out options);
            dialog.SetOptions(options | PickFolders | ForceFileSystem | PathMustExist);
            dialog.SetTitle(title);
            promoterThread.Start();
            int result = dialog.Show(IntPtr.Zero);
            Volatile.Write(ref dialogCompleted, true);
            if (result == Cancelled) return null;
            Marshal.ThrowExceptionForHR(result);

            IShellItem item;
            dialog.GetResult(out item);
            try
            {
                IntPtr path;
                item.GetDisplayName(FileSystemPath, out path);
                try { return Marshal.PtrToStringUni(path); }
                finally { Marshal.FreeCoTaskMem(path); }
            }
            finally { Marshal.ReleaseComObject(item); }
        }
        finally
        {
            Volatile.Write(ref dialogCompleted, true);
            Marshal.ReleaseComObject(dialog);
        }
    }
}
"@

$pickerTitle = $env:HARNESS_FOLDER_PICKER_TITLE
if ([string]::IsNullOrWhiteSpace($pickerTitle)) {
  $pickerTitle = 'Chọn thư mục dự án — Agent Harness'
}
$selectedPath = [HarnessFolderPicker]::SelectFolder($pickerTitle)
if ($selectedPath) {
  [Console]::WriteLine($selectedPath)
}
`;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_CHAT_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const CHAT_ATTACHMENT_BODY_TIMEOUT_MS = 15_000;
const PICK_FOLDER_TIMEOUT_MS = 120_000;
const USAGE_PROBE_TIMEOUT_MS = 8_000;
const DEFAULT_LOGIN_RATE_LIMIT_MAXIMUM_ATTEMPTS = 5;
const DEFAULT_LOGIN_RATE_LIMIT_WINDOW_MILLISECONDS = 60_000;
const MAXIMUM_TRACKED_LOGIN_PEERS = 1_024;

/** Kiểm tra Content-Type của yêu cầu đăng nhập có phải application/json hay không. */
function isJavaScriptObjectNotationContentType(contentTypeHeader) {
  return typeof contentTypeHeader === 'string'
    && /^application\/json(?:\s*;.*)?$/i.test(contentTypeHeader.trim());
}

/** Kiểm tra Origin của yêu cầu đăng nhập (nếu trình duyệt gửi kèm) có khớp Host hợp lệ hay không. */
function isAllowedLoginOrigin(originHeader, hostHeader, protocol) {
  if (originHeader === undefined) return true;
  if (typeof originHeader !== 'string' || typeof hostHeader !== 'string') return false;
  try {
    const parsedOrigin = new URL(originHeader);
    if (parsedOrigin.protocol !== protocol
      || parsedOrigin.username !== '' || parsedOrigin.password !== '') {
      return false;
    }
    return parsedOrigin.host.toLowerCase() === hostHeader.trim().toLowerCase();
  } catch {
    return false;
  }
}

// URL cũ và URL dưới /views/ cùng trỏ tới tệp hiện hành. Chỉ các đích liệt kê ở đây được gửi cho trình duyệt.
const staticFiles = new Map([
  ['/', ['views/index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['views/index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['views/styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['views/harness_application.js', 'text/javascript; charset=utf-8']],
  ['/views/styles.css', ['views/styles.css', 'text/css; charset=utf-8']],
  ['/views/app.js', ['views/harness_application.js', 'text/javascript; charset=utf-8']],
  ['/views/workspace_view.js', ['views/workspace_view.js', 'text/javascript; charset=utf-8']],
  ['/views/panels.js', ['views/panels.js', 'text/javascript; charset=utf-8']],
  ['/views/format_display.js', ['views/format_display.js', 'text/javascript; charset=utf-8']],
  ['/controllers/browser/workspace_controller.js', ['controllers/browser/workspace_controller.js', 'text/javascript; charset=utf-8']],
  ['/controllers/browser/chat_controller.js', ['controllers/browser/chat_controller.js', 'text/javascript; charset=utf-8']],
]);
const viewerSecurityHeaders = Object.freeze({
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  'Referrer-Policy': 'no-referrer',
});
const orchestrationRoutes = new Map([
  ['GET /api/model-policy', ['modelPolicy', []]],
  ['GET /api/account-profiles', ['profiles', [], ['projectId']]],
  ['GET /api/account-profiles/rotation-policy', ['getRotationPolicy', []]],
  ['POST /api/account-profiles/rotation-policy', ['updateRotationPolicy', ['sameProviderPaidAutoRotationEnabled']]],
  ['POST /api/project/file-content', ['projectFileContent', ['projectId', 'path']]],
  ['GET /api/account-profiles/antigravity/wsl-environments', ['antigravityWindowsSubsystemEnvironments', [], ['projectId']]],
  ['POST /api/account-profiles/antigravity/wsl-environments/inspect', ['inspectAntigravityWindowsSubsystemEnvironment',
    ['distributionName'], ['projectId', 'linuxUser']]],
  ['POST /api/account-profiles/antigravity/wsl-environments/create', ['createAntigravityWindowsSubsystemEnvironment',
    [], ['auto', 'sourceDistributionName', 'newDistributionName', 'projectId']]],
  ['POST /api/account-profiles/antigravity/wsl-environments/nickname', ['setAntigravityWindowsSubsystemNickname',
    ['distributionName', 'nickname'], ['projectId']]],
  ['POST /api/account-profiles/antigravity/wsl-environments/sign-in', ['startAntigravityWindowsSubsystemSignIn',
    ['distributionName'], ['linuxUser', 'replaceExisting', 'projectId']]],
  ['GET /api/account-profiles/antigravity/wsl-environments/sign-in', ['readAntigravityWindowsSubsystemSignIn', ['loginId']]],
  ['POST /api/account-profiles/antigravity/wsl-environments/sign-in/submit-code', ['submitAntigravityWindowsSubsystemSignInCode',
    ['loginId', 'authorizationCode']]],
  ['POST /api/account-profiles/antigravity/wsl-environments/sign-in/cancel', ['cancelAntigravityWindowsSubsystemSignIn', ['loginId']]],
  ['POST /api/account-profiles/antigravity/wsl-environments/sign-out', ['signOutAntigravityWindowsSubsystemEnvironment',
    ['distributionName'], ['linuxUser', 'projectId']]],
  ['POST /api/account-profiles/antigravity/wsl-environments/delete-distribution', ['deleteAntigravityWindowsSubsystemEnvironment',
    ['distributionName', 'confirmDistributionName'], ['projectId']]],
  ['POST /api/account-profiles/antigravity/wsl-bindings', ['bindAntigravityWindowsSubsystem',
    ['distributionName', 'linuxUser'], ['projectId', 'label', 'antigravityExecutable']]],
  ['POST /api/account-profiles', ['registerProfile', ['profileId', 'provider', 'workspaceType'],
    ['projectId', 'authDir', 'autoCreateAuthDir', 'bindingId', 'fastMode', 'priority',
      'canonicalUserId', 'workspaceId', 'workspaceName', 'displayLabel', 'planType', 'complianceStatus']]],
  ['GET /api/account-profiles/usage', ['profileUsage', ['projectId', 'profileId'], ['force', 'refreshCapabilities']]],
  ['GET /api/account-profiles/capabilities', ['poolCapabilities', [], ['projectId']]],
  ['POST /api/account-profiles/update', ['updateProfile', ['profileId'],
    ['status', 'fastMode', 'priority', 'displayLabel', 'complianceStatus']]],
  ['POST /api/account-profiles/delete', ['deleteProfile', ['profileId']]],
  ['POST /api/account-profiles/reorder', ['reorderProfiles', ['orderedProfileIds'], ['provider']]],
  ['POST /api/account-profiles/refresh', ['refreshProfileUsage', [], ['profileId', 'force', 'refreshCapabilities', 'forceCatalogRescan']]],
  ['POST /api/account-profiles/capabilities/refresh', ['refreshProfileCapabilities', ['profileId'], ['forceCatalogRescan']]],
  ['POST /api/account-profiles/discover-workspaces', ['discoverWorkspaces', ['profileId']]],
  ['POST /api/account-profiles/sign-in', ['startAccountLogin', ['provider'], ['projectId']]],
  ['GET /api/account-profiles/sign-in', ['readAccountLogin', ['loginId'], ['projectId']]],
  ['POST /api/account-profiles/sign-in/cancel', ['cancelAccountLogin', ['loginId'], ['projectId']]],
  ['GET /api/compliance/revocations', ['listComplianceRevocations', []]],
  ['POST /api/compliance/revocations', ['revokeCompliancePolicy', ['policyKey', 'reason'], ['minHarnessVersion']]],
  ['POST /api/sessions/authority/acquire', ['acquireSessionAuthority', ['orchestratorId'],
    ['sessionId', 'projectId', 'ownerPid', 'ownerProcessStartMs']]],
  ['POST /api/sessions/authority/release', ['releaseSessionAuthority', ['orchestratorId'],
    ['sessionId', 'authorityGeneration']]],
  ['GET /api/sessions/authority', ['getSessionAuthority', [], ['sessionId']]],
  ['POST /api/tasks/ownership/acquire', ['acquireTaskOwnership', ['taskId'],
    ['sessionId', 'projectId', 'writerLaneId', 'writerPid', 'writerProcessStartMs']]],
  ['POST /api/tasks/ownership/transfer', ['transferTaskOwnership', ['taskId', 'fromSessionId', 'toSessionId'],
    ['projectId', 'expectedLeaseVersion', 'targetWriterLaneId']]],
  ['GET /api/tasks/ownership', ['getTaskOwnership', ['taskId']]],
  ['POST /api/orchestration/grants', ['grant', ['taskId', 'ownerApprovalOlId', 'slots'], ['presetId', 'autoFallbackSunset']]],
  ['GET /api/orchestration/status', ['orchestrationStatus', ['projectId']]],
  ['POST /api/orchestration/start', ['start', ['projectId', 'profileId', 'orchestratorGeneration']]],
  ['POST /api/orchestration/resume', ['resume', ['orchestratorGeneration']]],
  ['POST /api/workers/dispatch', ['dispatch', ['orchestratorGeneration', 'taskId', 'laneId', 'grantId', 'role', 'model', 'effort', 'profileId'],
    ['requestId', 'resumeIntentId', 'ownershipLeaseVersion']]],
  ['GET /api/lanes/dependencies', ['readLaneDependencies', ['laneId'], ['projectId']]],
  ['POST /api/lanes/dependencies', ['registerLaneDependencies', ['laneId', 'dependencyEdges'],
    ['projectId', 'checkpointRevision', 'grantId', 'checkpoint']]],
  ['POST /api/workers/commit', ['commit', ['orchestratorGeneration', 'runId']]],
  ['POST /api/steering', ['steer', ['orchestratorGeneration', 'requestId', 'taskId', 'body'], ['kind', 'laneIds']]],
  ['POST /api/steering/resolve', ['resolveSteering', ['orchestratorGeneration', 'steeringId', 'decision']]],
  ['POST /api/steering/consume', ['consumeSteering', ['orchestratorGeneration', 'steeringId']]],
  ['GET /api/events/stream', ['stream', ['projectId']]],
  ['POST /api/storage/janitor', ['janitor', []]],
  ['POST /api/integration/candidate', ['candidate', ['laneId', 'orchestratorGeneration']]],
  ['POST /api/integration/receipt', ['receipt', ['laneId', 'orchestratorGeneration', 'expectedRevision']]],
  ['GET /api/startup/doctor', ['doctor', []]],
]);

// Ánh xạ mã lỗi nội bộ (ERR_...) sang HTTP status phù hợp để trình duyệt và CLI xử lý thống nhất.
function errorResponse(error) {
  const code = error?.code ?? '';
  /** Tạo phản hồi lỗi theo mã HTTP và mã lỗi nội bộ đã chọn.
   * @param {number} status Mã HTTP gửi cho caller.
   * @param {string} name Mã lỗi trả về, mặc định lấy từ lỗi gốc.
   * @returns {{ok: boolean, status: number, error: string}} Nội dung lỗi chuẩn hóa.
   */
  const fail = (status, name = code) => ({ ok: false, status, error: name });
  if (code === 'UNAUTHORIZED') return fail(401);
  if (code === 'ERR_FILE_VIEW_FORBIDDEN') return fail(403);
  if (code === 'ERR_FILE_TOO_LARGE') return fail(413);
  if (error?.errcode === 5 || error?.errcode === 6 || code === 'ERR_HARNESS_DB_BUSY') return fail(503, 'ERR_HARNESS_DB_BUSY');
  if (['ERR_M32_NOT_CONFIGURED', 'ERR_BROKER_BUSY', 'ERR_WORKERS_CLOSING', 'ERR_ORCHESTRATOR_CLOSING',
    'ERR_JANITOR_CLOSING', 'ERR_PROVIDER_ADAPTER_UNAVAILABLE', 'ERR_PROCESS_IDENTITY_UNKNOWN',
    'ERR_DOCTOR_PROJECT_UNAVAILABLE', 'ERR_CHAT_NATIVE_EXECUTABLE_UNAVAILABLE', 'ERR_WINDOWS_GUARD_UNAVAILABLE',
    'ERR_CHAT_EXECUTOR_UNAVAILABLE', 'ERR_CHAT_RUNNER_CLOSING', 'ERR_CHAT_ORCHESTRATOR_STATE_UNAVAILABLE',
    'ERR_CHAT_STEERING_UNAVAILABLE'].includes(code)) return fail(503);
  if (code === 'ERR_SUBAGENT_SPAWN_LOCKED' || code === 'ERR_CHAT_USAGE_EXHAUSTED') return fail(429);
  if (code === 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_UNAVAILABLE') return fail(503);
  if (code === 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_VERSION_REQUIRED') return fail(400);
  if (['ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_NO_TEMPLATE_AVAILABLE',
    'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PERSONAL_LINUX_PROTECTED',
    'ERROR_ANTIGRAVITY_UI_CACHE_FULL',
    'ERROR_ANTIGRAVITY_LABEL_CONTAINS_EMAIL'].includes(code)) return fail(400);
  if (code === 'ERROR_ANTIGRAVITY_INSPECT_STALE') return fail(409);
  if (code === 'ERROR_ANTIGRAVITY_UI_CACHE_UNSAFE') return fail(503);
  if (['ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_REQUIRED', 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_DISTRIBUTION_EXISTS',
    'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_IN_PROGRESS', 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_REPLACE_REQUIRED',
    'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_NOT_WAITING'].includes(code)) return fail(409);
  if (['ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_COMMAND_FAILED',
    'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_FAILED'].includes(code)) return fail(502);
  if (['ERR_PROFILE_WORKSPACE_MISMATCH', 'ERR_CHAT_PRODUCTION_PROVIDER_UNSUPPORTED',
    'ERR_CHAT_PRODUCTION_MODE_UNSUPPORTED', 'ERR_CHAT_NATIVE_PLATFORM_UNSUPPORTED',
    'ERR_CHAT_PLAN_ONLY_READ_ONLY', 'ERR_CHAT_LANE_REQUIRED', 'ERR_CHAT_LANE_NOT_APPROVED',
    'ERR_CHAT_COMPANY_TASK_REQUIRED', 'ERR_CHAT_SESSION_BUSY', 'ERR_CHAT_IDEMPOTENCY_CONFLICT',
    'ERR_CHAT_RUN_ACTIVE', 'ERR_CHAT_REWIND_INTENT_ACTIVE', 'ERR_CHAT_PROFILE_CHANGED',
    'ERROR_ANTIGRAVITY_NATIVE_SINGLE_ACCOUNT_LIMIT'].includes(code)) return fail(409);
  if (['ERR_ANTIGRAVITY_BINDING_IDENTITY_NOT_VERIFIED', 'ERR_ANTIGRAVITY_BINDING_REQUIRED',
    'ERROR_COMPLIANCE_PROHIBITED', 'ERROR_COMPLIANCE_REVOKED', 'ERROR_COMPLIANCE_UNKNOWN_POLICY',
    'ERROR_COMPLIANCE_METADATA_EXPIRED', 'ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED',
    'ERROR_POLICY_CONSUMER_AUTOMATIC_ROTATION_BLOCKED', 'ERROR_POLICY_SAME_PROVIDER_AUTOMATIC_ROTATION_BLOCKED',
    'ERROR_ANTIGRAVITY_WSL_WINDOWS_FALLBACK_BLOCKED', 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED'].includes(code)) {
    return fail(403);
  }
  if (['POLICY_BLOCKED', 'UNSUPPORTED_BY_ACCOUNT', 'ENTITLEMENT_UNVERIFIED'].includes(code)) {
    return { ...fail(403), reasonCode: error.reasonCode ?? null };
  }
  if (['WAIT_DEPENDENCY', 'STOP_UNVERIFIED', 'WAIT_RESOURCE', 'QUOTA_THRESHOLD_BLOCKED',
    'ERR_DEPENDENCY_CYCLE_DETECTED', 'ERR_RECEIPT_REVISION_OR_WAL_INVALID', 'ERR_DISPATCH_BINDING_STALE'].includes(code) ||
    code.startsWith('ERR_RESUME_INTENT_')) return fail(409);
  if (/^ERR_(?:POLICY_|FANOUT_|PROJECT_MISMATCH$|AUTH_DIR_NOT_ALLOWED$|OWNER_REQUIRED$|GRANT_NOT_APPROVED$|GRANT_SLOT_MISMATCH$|PROVIDER_MODEL_MISMATCH$|CUSTOM_PROVIDER_NOT_ALLOWED$)/.test(code)) return fail(403);
  if (/^(?:ERR|ERROR)_[A-Z_]+_NOT_FOUND$/.test(code)) return fail(404);
  if (/^(?:ERR|ERROR)_INVALID_/.test(code) || /_INVALID(?:_INPUT|_PAYLOAD)?$/.test(code) || code === 'ERR_MERKLE_MANIFEST_INVALID') return fail(400);
  if (['ERROR_PROFILE_IN_USE_BY_ACTIVE_TASK', 'ERROR_DUPLICATE_ORCHESTRATOR_AUTHORITY_BLOCKED',
    'ERROR_TASK_WRITER_STILL_ACTIVE', 'ERROR_PHYSICAL_WRITER_STOP_REQUIRED_BEFORE_HANDOFF',
    'ERROR_CANONICAL_ACCOUNT_WORKSPACE_CONFLICT', 'ERROR_SESSION_AUTHORITY_STALE',
    'ERROR_TASK_OWNERSHIP_NOT_HELD_BY_SOURCE_SESSION', 'ERROR_TASK_OWNERSHIP_VERSION_STALE',
    'ERROR_TASK_HANDOFF_SAME_SESSION', 'ERROR_OWNER_APPROVAL_REQUIRED'].includes(code)) {
    return fail(409);
  }
  if (/^ERR_(?:ROLLBACK_|GUARDED_ROLLBACK_|COMPANY_WRITER_LOCK_)/.test(code)) return fail(409);
  if (/^ERR_(?:STALE_|IDEMPOTENCY_|PROFILE_LEASE_|PROFILE_ALREADY_|LANE_|ORCHESTRATOR_|SCOPE_CONFLICT_|STEERING_ALREADY_|COMPANY_RECEIPT_|PHYSICAL_RECEIPT_|REVISION_|VOICE_TICKET_|ARCHIVE_VERIFY_|WORKER_NOT_EXITED$|WORKSPACE_)/.test(code)) return fail(409);
  return fail(500, 'INTERNAL_SERVER_ERROR');
}

/** Kết thúc phản hồi bằng JSON; `status` dạng object được đổi thành HTTP 200 hoặc 503.
 * @param {import('node:http').ServerResponse} response Phản hồi cần gửi.
 * @param {object} result Nội dung JSON và mã HTTP nếu có.
 */
function sendJson(response, result) {
  let status = result.status ?? 200;
  if (status && typeof status === 'object') {
    // Một số phản hồi dùng trường status cho dữ liệu nghiệp vụ thay vì mã HTTP.
    status = result.ok ? 200 : 503;
  }
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(result));
}

// Vẫn đọc hết yêu cầu để trả lỗi 413, nhưng dừng giữ các phần dữ liệu sau ngưỡng 1 MiB.
async function readBody(request) {
  const chunks = [];
  let receivedBytes = 0;
  // Cộng số byte của từng khối và chỉ giữ nội dung khi tổng không quá 1 MiB; vẫn đọc hết để trả lỗi 413 nếu vượt ngưỡng.
  for await (const chunk of request) {
    receivedBytes += chunk.length;
    if (receivedBytes <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (receivedBytes > MAX_BODY_BYTES) return { error: 'PAYLOAD_TOO_LARGE', status: 413 };
  if (receivedBytes === 0) return { body: {} };
  const invalidBody = { error: 'INVALID_JSON_BODY', status: 400 };
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return body && typeof body === 'object' && !Array.isArray(body) ? { body } : invalidBody;
  } catch {
    return invalidBody;
  }
}

/** Đọc body ảnh theo giới hạn byte thực nhận và hạn chót cố định 15 giây. */
function readRawChatAttachmentBody(request) {
  return new Promise((resolve) => {
    const chunks = [];
    let receivedBytes = 0;
    let finished = false;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      request.off('data', onData);
      request.off('end', onEnd);
      request.off('error', onError);
      if (result.error) request.resume();
      resolve(result);
    };
    const onData = (chunk) => {
      if (finished) return;
      receivedBytes += chunk.length;
      if (receivedBytes > MAX_CHAT_ATTACHMENT_BYTES) {
        finish({ error: 'PAYLOAD_TOO_LARGE', status: 413 });
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => finish({ body: Buffer.concat(chunks, receivedBytes) });
    const onError = () => finish({ error: 'ERR_INVALID_CHAT_ATTACHMENT_BODY', status: 400 });
    const timeout = setTimeout(() => finish({ error: 'ERR_CHAT_ATTACHMENT_TIMEOUT', status: 408 }),
      CHAT_ATTACHMENT_BODY_TIMEOUT_MS);
    request.on('data', onData);
    request.once('end', onEnd);
    request.once('error', onError);
  });
}

/** Đọc Bearer token trong `Authorization`, trả `null` nếu header sai định dạng. */
function getBearerToken(request) {
  return /^Bearer +([^\s,]+)$/i.exec(request.headers.authorization ?? '')?.[1] ?? null;
}

/** Đọc cặp PEM và bắt lỗi cấu hình TLS trước khi tạo engine hoặc mở listener. */
export function readHarnessTransportSecurity({
  certificatePath = process.env.HARNESS_TLS_CERT_PATH,
  privateKeyPath = process.env.HARNESS_TLS_KEY_PATH,
} = {}) {
  if (certificatePath === undefined && privateKeyPath === undefined) return null;
  try {
    if (!certificatePath || !privateKeyPath) throw new Error('Cần cấu hình cả chứng thư và khóa riêng TLS.');
    const credentials = {
      cert: fileSystem.readFileSync(certificatePath),
      key: fileSystem.readFileSync(privateKeyPath),
    };
    createSecureContext(credentials);
    return credentials;
  } catch (cause) {
    throw createFileSystemError('ERROR_TLS_CONFIGURATION_INVALID', {}, cause);
  }
}

/** Bọc engine trong listener HTTP để bootstrap CLI hoặc caller kiểm thử tự chọn cổng. */
export function createHttpHarnessServer({ repoRoot, dataDir, system = {}, certificatePath, privateKeyPath, ...engineOptions }, health) {
  const transportSecurity = readHarnessTransportSecurity({ certificatePath, privateKeyPath });
  const tlsEnabled = transportSecurity !== null;
  const protocol = tlsEnabled ? 'https:' : 'http:';
  const frontendDistribution = loadFrontendDistribution(undefined, [...staticFiles.keys(), '/favicon.ico']);
  const { m32 } = engineOptions;
  const engine = createHarnessEngine({ ...engineOptions, repoRoot, dataDir });
  /** Dùng cùng cặp TLS đã kiểm cho listener chính và listener truy cập từ xa. */
  const createListener = (handler) => tlsEnabled ? createEncryptedServer(transportSecurity, handler) : http.createServer(handler);
  const server = createListener((request, response) => serve(request, response, false));
  const remoteAccess = createRemoteAccessController({ server, engine, serveRequest: serve, system, createListener, tlsEnabled });
  const loginRateLimitMaximumAttempts = Number.isSafeInteger(engineOptions.loginRateLimitMaximumAttempts)
    && engineOptions.loginRateLimitMaximumAttempts >= 1
    ? engineOptions.loginRateLimitMaximumAttempts
    : DEFAULT_LOGIN_RATE_LIMIT_MAXIMUM_ATTEMPTS;
  const loginRateLimitWindowMilliseconds = Number.isSafeInteger(engineOptions.loginRateLimitWindowMilliseconds)
    && engineOptions.loginRateLimitWindowMilliseconds >= 1_000
    ? engineOptions.loginRateLimitWindowMilliseconds
    : DEFAULT_LOGIN_RATE_LIMIT_WINDOW_MILLISECONDS;
  const failedLoginAttemptsByPeer = new Map();
  const activeFolderPickerProcesses = new Set();

  /** Làm sạch tiêu đề hộp thoại chọn thư mục trước khi truyền qua biến môi trường. */
  function sanitizeFolderPickerTitle(rawTitle) {
    if (typeof rawTitle !== 'string') return DEFAULT_FOLDER_PICKER_TITLE;
    const normalizedTitle = rawTitle.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    if (!normalizedTitle) return DEFAULT_FOLDER_PICKER_TITLE;
    return normalizedTitle.slice(0, MAXIMUM_FOLDER_PICKER_TITLE_LENGTH);
  }

  /** Dừng sạch tiến trình hộp thoại Windows khi hết giờ, client ngắt kết nối hoặc máy chủ đóng. */
  function terminateFolderPickerProcess(childProcess) {
    if (!childProcess || childProcess.exitCode !== null) return;
    try {
      if (process.platform === 'win32' && Number.isInteger(childProcess.pid) && childProcess.pid > 0) {
        const killer = spawn('taskkill.exe', ['/PID', String(childProcess.pid), '/T', '/F'], {
          shell: false, windowsHide: true, stdio: 'ignore',
        });
        killer.once('error', () => {
          try { childProcess.kill(); } catch { /* Tiến trình có thể đã kết thúc. */ }
        });
        killer.unref();
        return;
      }
      childProcess.kill();
    } catch {
      // Tiến trình có thể đã thoát trước khi lệnh dừng hoàn tất.
    }
  }

  /** Đọc danh sách mốc đăng nhập thất bại còn hiệu lực trong cửa sổ thời gian của địa chỉ khách. */
  function readActiveFailedLoginTimestamps(peerAddress, currentMilliseconds) {
    const cutoffMilliseconds = currentMilliseconds - loginRateLimitWindowMilliseconds;
    const storedTimestamps = failedLoginAttemptsByPeer.get(peerAddress);
    if (!storedTimestamps) return [];
    const activeTimestamps = storedTimestamps.filter((attemptTime) => attemptTime > cutoffMilliseconds);
    if (activeTimestamps.length === 0) failedLoginAttemptsByPeer.delete(peerAddress);
    else failedLoginAttemptsByPeer.set(peerAddress, activeTimestamps);
    return activeTimestamps;
  }

  /** Ghi nhận một lần đăng nhập sai trong bộ nhớ để chặn brute-force mà không gây bão ghi SQLite. */
  function recordFailedLoginAttempt(peerAddress, currentMilliseconds) {
    if (failedLoginAttemptsByPeer.size >= MAXIMUM_TRACKED_LOGIN_PEERS
      && !failedLoginAttemptsByPeer.has(peerAddress)) {
      const oldestKey = failedLoginAttemptsByPeer.keys().next().value;
      if (oldestKey !== undefined) failedLoginAttemptsByPeer.delete(oldestKey);
    }
    const activeTimestamps = readActiveFailedLoginTimestamps(peerAddress, currentMilliseconds);
    activeTimestamps.push(currentMilliseconds);
    failedLoginAttemptsByPeer.set(peerAddress, activeTimestamps);
  }

  /** Xóa bộ đếm thất bại của địa chỉ khách khi đăng nhập hợp lệ thành công. */
  function clearFailedLoginAttempts(peerAddress) {
    failedLoginAttemptsByPeer.delete(peerAddress);
  }

  /** Xác thực Owner rồi mở hộp thoại chọn thư mục trên máy chủ.
   * Dùng picker của hệ thống nếu có, nếu không chỉ chạy PowerShell trên Windows.
   * @param {string} token Token đăng nhập cần xác thực.
   * @param {object} options Tùy chọn của hộp thoại.
   * @param {string|undefined} options.title Tiêu đề chuyển cho bộ chọn thư mục được cấu hình riêng. Hộp thoại Windows mặc định dùng tiêu đề cố định.
   * @returns {Promise<object>} Đường dẫn được chọn, trạng thái hủy hoặc mã lỗi.
   * @throws {Error} Khi bộ chọn thư mục được cung cấp bởi hệ thống phát sinh lỗi.
   */
  async function pickFolder(token, { title }, response, request) {
    const auth = engine.requireOwner(token);
    if (!auth.ok) return auth;
    if (title !== undefined && typeof title !== 'string') {
      return { ok: false, status: 400, error: 'ERR_INVALID_PICK_FOLDER_TITLE' };
    }
    let selected;
    if (system?.pickFolder) {
      const picked = await system.pickFolder({ title });
      selected = typeof picked === 'string' ? picked : picked?.path;
    } else {
      if (process.platform !== 'win32') return { ok: false, status: 501, error: 'ERR_PICK_FOLDER_WINDOWS_REQUIRED' };
      const sanitizedTitle = sanitizeFolderPickerTitle(title);
      const result = await new Promise((resolve) => {
        let settled = false;
        const finish = (outcome) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          activeFolderPickerProcesses.delete(child);
          request?.off('aborted', onClientAbort);
          response?.off('close', onResponseClose);
          resolve(outcome);
        };
        // Lệnh mở hộp thoại là script cố định; tiêu đề chỉ đi qua biến môi trường đã làm sạch.
        const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', STATIC_PICK_FOLDER_PS], {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, HARNESS_FOLDER_PICKER_TITLE: sanitizedTitle },
        });
        activeFolderPickerProcesses.add(child);
        let stdout = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.stderr.resume();
        const onClientAbort = () => {
          terminateFolderPickerProcess(child);
          finish({ status: 499 });
        };
        const onResponseClose = () => {
          if (response && !response.writableEnded) {
            terminateFolderPickerProcess(child);
            finish({ status: 499 });
          }
        };
        request?.once('aborted', onClientAbort);
        response?.once('close', onResponseClose);
        const timer = setTimeout(() => {
          terminateFolderPickerProcess(child);
          finish({ status: 504 });
        }, PICK_FOLDER_TIMEOUT_MS);
        child.once('error', () => finish({ status: 503 }));
        child.once('close', (code) => finish(code === 0 ? { status: 200, stdout } : { status: 503 }));
      });
      if (result.status !== 200) {
        return { ok: false, status: result.status, error: 'ERR_PICK_FOLDER_FAILED' };
      }
      selected = result.stdout.replace(/[\r\n]+$/, '');
    }
    return { ok: true, status: 200, cancelled: !selected, path: selected || null };
  }
  /** Trả mã của dự án đang xem riêng với binding của supervisor có thể thuộc dự án khác. */
  function readDesktopWorkspaceState(token) {
    const result = engine.getFullHarnessState(token);
    if (!result.ok) return result;
    let activeProjectIdentifier = null;
    if (result.activeProject?.projectPath) {
      try {
        activeProjectIdentifier = hashProjectRoot(fileSystem.realpathSync.native(result.activeProject.projectPath));
      } catch {
        // Thư mục đã bị dời hoặc gỡ. Desktop vẫn có thể mở một dự án khác.
      }
    }
    return { ...result, activeProjectIdentifier };
  }
  const getRoutes = new Map([
    ['/api/state', readDesktopWorkspaceState],
    ['/api/usage', async (_token, url) => {
      const offline = url.searchParams.get('offline');
      const codexProbe = offline === 'codex' ? null : await probeCodexAppServerLive({ timeoutMs: USAGE_PROBE_TIMEOUT_MS });
      return {
        ok: true,
        status: 200,
        ...engine.getUsageSnapshot({ simulateOfflinePlatform: offline, codexProbe }),
      };
    }],
    ['/api/audit', (token) => engine.getAuditLog(token)],
    ['/api/project/rules-and-skills', () => ({ ok: true, status: 200, ...engine.getActiveProjectScan() })],
    ['/api/timeline', (token, url) => engine.getTaskTimeline(token, { taskId: url.searchParams.get('taskId') })],
    ['/api/reviews/shadow-diff', (token, url) => engine.getShadowDiffs(token, { taskId: url.searchParams.get('taskId') })],
    ['/api/remote/status', (token, url) => {
      if (url.searchParams.has('keepAwakePath')) {
        return { ok: false, status: 400, error: 'ERROR_KEEP_AWAKE_PATH_NOT_ALLOWED' };
      }
      return engine.getRemoteControlStatus(token);
    }],
    ['/api/remote/pending-approvals', (token) => engine.getPendingRemoteApprovals(token)],
    ['/api/live/codex', async () => {
      const live = await probeCodexAppServerLive();
      return { ok: live.liveVerified, status: live.liveVerified ? 200 : 503, ...live };
    }],
    ['/api/live/agy-models', () => {
      const live = probeAgyModelsLive();
      return { ok: live.liveVerified, status: live.liveVerified ? 200 : 503, ...live };
    }],
  ]);
  const postRoutes = new Map([
    ['/api/auth/logout', (token) => engine.logout(token)],
    ['/api/tasks', engine.createTask],
    ['/api/tickets/voice-draft', engine.createVoiceTicketDraft],
    ['/api/tickets/confirm-draft', engine.confirmVoiceTicketDraft],
    ['/api/tickets/discard-draft', engine.discardVoiceTicketDraft],
    ['/api/grants/approve', engine.approveGrant],
    ['/api/usage/circuit-breaker', engine.evaluateCircuitBreaker],
    ['/api/lanes/dispatch', engine.dispatchLane],
    ['/api/lanes/mutate-diff', engine.mutateLaneDiff],
    ['/api/mailbox/send', engine.sendMessage],
    ['/api/verdicts', engine.recordVerdict],
    ['/api/lanes/integrate', engine.integrateLane],
    ['/api/remediation/attempt', engine.recordRemediationAttempt],
    ['/api/timeline/ingest', engine.ingestTimeline],
    ['/api/reviews/shadow-diff', engine.createShadowDiff],
    ['/api/reviews/shadow-diff/adjudicate', engine.adjudicateShadowDiff],
    ['/api/remote/approve', engine.submitRemoteApproval],
    ['/api/workspace/switch', (token, body) => engine.switchWorkspace(token, body.targetWorkspace ?? body.workspaceType)],
    ['/api/workspace/reset-cooldown', engine.resetWorkspaceCooldown],
    ['/api/agent/simulate-429', engine.simulateQuota429Failover],
    ['/api/agent/reconcile', engine.runWindowsReconcile],
    ['/api/agent/test-grant', engine.runWindowsGrantCheck],
    ['/api/projects/open', (token, body) => engine.openProject(token, body)],
  ]);
  const ownerGetRoutes = new Map([
    ['/api/project/files', (token, url) => engine.listProjectFiles(token, Object.fromEntries(url.searchParams))],
    ['/api/chat/history', (token, url) => engine.getChatHistory(token, Object.fromEntries(url.searchParams))],
    ['/api/chat/events', (token, url, response, request) => engine.streamChatEvents(token,
      { ...Object.fromEntries(url.searchParams), lastEventId: request.headers['last-event-id'] }, response)],
    ['/api/accounts/discovered', async (token, url) => {
      const discovery = await engine.discoverLocalCliAccounts(token, { forceRefresh: url.searchParams.get('refresh') === '1' });
      if (!discovery.ok || m32 === undefined) return discovery;
      const rotation = await engine.orchestrationRequest('getRotationPolicy', token, {});
      return rotation.ok ? { ...discovery, rotationPolicy: rotation.policy } : rotation;
    }],
    ['/api/remediation/ledger', (token, url) => engine.getRemediationLedger(token, Object.fromEntries(url.searchParams))],
    ['/api/project/rules-and-skills/merged', (token, url) => engine.getMergedRulesAndSkills(token, { projectPath: url.searchParams.get('projectPath') })],
    ['/api/remote/web-access', remoteAccess.getStatus],
    ['/api/remote-access/tokens', engine.listRemoteTokens],
  ]);
  const ownerPostRoutes = new Map([
    ['/api/chat/stream', engine.sendChatMessage],
    ['/api/chat/resume', engine.resumeChatMessage],
    ['/api/chat/stop', engine.stopChatRun],
    ['/api/chat/rewind/preview', engine.previewChatRewind],
    ['/api/chat/rewind', engine.rewindChatConversation],
    ['/api/chat/rewind/confirm', engine.rewindChatConversation],
    ['/api/chat/compact', engine.compactChatConversation],
    ['/api/chat/attachments', engine.createChatAttachment],
    ['/api/system/pick-folder', pickFolder],
    ['/api/project/rules-and-skills/inheritance', (token, { projectPath, inheritGlobalCore }) => typeof inheritGlobalCore === 'boolean'
      ? engine.getMergedRulesAndSkills(token, { projectPath, inheritGlobalCore })
      : { ok: false, status: 400, error: 'ERR_INVALID_PROJECT_INHERITANCE' }],
    ['/api/remote/control', engine.controlRemoteDaemon],
    ['/api/remote/keep-awake', engine.controlKeepAwake],
    ['/api/remote/web-access', remoteAccess.setEnabled],
    ['/api/remote-access/tokens/revoke', engine.revokeRemoteToken],
    ['/api/tasks/delete', engine.deleteSessionTask],
  ]);
  const approvalMutationRoutes = new Set([
    '/api/tasks', '/api/tasks/delete', '/api/tickets/voice-draft', '/api/tickets/confirm-draft',
    '/api/tickets/discard-draft', '/api/grants/approve', '/api/reviews/shadow-diff',
    '/api/reviews/shadow-diff/adjudicate', '/api/remote/approve',
  ]);

  /** Xác thực Owner, kiểm tra payload rồi chuyển yêu cầu tới operation orchestration.
   * @param {import('node:http').IncomingMessage} request Yêu cầu HTTP đã nhận.
   * @param {import('node:http').ServerResponse} response Phản hồi dùng cho kết quả hoặc SSE.
   * @param {URL} url URL đã phân tích.
   * @param {Array} route Cấu hình gồm operation và các trường bắt buộc hoặc tùy chọn.
   * @param {string|null} token Token Bearer đã đọc từ header.
   * @param {object} auth Kết quả xác thực quyền Owner.
   * @returns {Promise<void>} Hoàn tất sau khi gửi phản hồi hoặc giao SSE cho engine.
   * @throws {Error} Khi query hoặc payload chứa trường không hợp lệ.
   */
  async function handleOrchestration(request, response, url, [operation, required, optional = []], token, auth,
    pathFields = {}) {
    if (auth.session.role !== 'OWNER') return sendJson(response, { ok: false, status: 403, error: 'ERR_OWNER_REQUIRED' });
    if (operation !== 'doctor' && m32 === undefined) {
      return sendJson(response, { ok: false, status: 503, error: 'ERR_M32_NOT_CONFIGURED' });
    }
    let input;
    if (request.method === 'POST') {
      const payload = await readBody(request);
      if (payload.error) return sendJson(response, { ok: false, status: payload.status,
        error: operation === 'updateRotationPolicy' && payload.status === 400 ? 'ERR_INVALID_PROFILE_PAYLOAD' : payload.error });
      if (url.search) throw createFileSystemError(operation === 'updateRotationPolicy'
        ? 'ERR_INVALID_PROFILE_PAYLOAD' : 'ERR_INVALID_ORCHESTRATION_PAYLOAD');
      input = payload.body;
    } else {
      input = Object.fromEntries(url.searchParams);
      if (url.searchParams.size !== Object.keys(input).length) throw createFileSystemError('ERR_INVALID_ORCHESTRATION_PAYLOAD');
    }
    if ((operation === 'dispatch' && !Object.hasOwn(input, 'requestId') && !Object.hasOwn(input, 'resumeIntentId')) ||
      required.some((key) => !Object.hasOwn(input, key)) ||
      Object.keys(input).some((key) => !required.includes(key) && !optional.includes(key))) {
      throw createFileSystemError(operation === 'updateRotationPolicy'
        ? 'ERR_INVALID_PROFILE_PAYLOAD' : 'ERR_INVALID_ORCHESTRATION_PAYLOAD');
    }
    if (operation === 'stream' && request.headers['last-event-id'] !== undefined) input.lastEventId = request.headers['last-event-id'];
    const result = await engine.orchestrationRequest(operation, token, { ...input, ...pathFields }, response);
    if (result !== null) sendJson(response, result);
  }

  /** Kiểm tra Host và quyền rồi chuyển request tới route phù hợp hoặc tệp trong allowlist.
   * @param {import('node:http').IncomingMessage} request Yêu cầu cần xử lý.
   * @param {import('node:http').ServerResponse} response Nơi gửi kết quả.
   * @param {boolean} companionRequest `true` khi request đến từ listener Remote phụ.
   * @returns {Promise<*>} Hoàn tất sau khi route đã gửi hoặc chuyển phản hồi.
   * @throws {Error} Khi đọc body, gọi engine hoặc phục vụ route thất bại.
   */
  async function handle(request, response, companionRequest = false) {
    // Chỉ coi là Local khi cả Host và peer là loopback và request đi qua listener chính.
    const host = request.headers.host;
    const peer = request.socket.remoteAddress;
    const localPeer = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
    const remoteRequest = companionRequest || !isLoopbackHostHeader(host) || !localPeer;
    if (remoteRequest && (!remoteAccess.isEnabled() || !isAllowedRemoteHostHeader(host, { remoteEnabled: true }))) {
      return sendJson(response, { ok: false, status: 403, error: 'LOCAL_HOST_REQUIRED' });
    }
    let url;
    try {
      url = new URL(request.url, 'http://127.0.0.1');
    } catch {
      return sendJson(response, { ok: false, status: 400, error: 'INVALID_REQUEST_URL' });
    }
    const token = getBearerToken(request);
    const rawPathname = request.url.split('?', 1)[0];
    const matchesRawPathname = rawPathname === url.pathname;
    const frontendAsset = frontendDistribution.get(url.pathname);
    const legacyAsset = staticFiles.get(url.pathname);
    const requestsFavicon = request.method === 'GET' && matchesRawPathname && url.pathname === '/favicon.ico';
    const isStatic = request.method === 'GET' && matchesRawPathname && Boolean(frontendAsset || legacyAsset);
    const isLogin = request.method === 'POST' && url.pathname === '/api/auth/login';
    // Remote chỉ cho phép login và static trước xác thực khi đường dẫn gốc khớp URL đã phân tích.
    const isPublicRemoteRoute = isStatic || requestsFavicon || (isLogin && matchesRawPathname);
    const remoteAuth = remoteRequest && !isPublicRemoteRoute ? engine.requireOwner(token, { remoteOnly: true }) : null;
    if (remoteAuth && !remoteAuth.ok) return sendJson(response, remoteAuth);
    if (request.method === 'GET' && !matchesRawPathname) {
      return sendJson(response, { ok: false, status: 404, error: 'NOT_FOUND' });
    }
    const removedCrossProviderRoute = matchesRawPathname && (
      (request.method === 'GET' && url.pathname === '/api/approvals/cross-provider') ||
      (request.method === 'POST' &&
        /^\/api\/approvals\/cross-provider(?:\/(?:[^/]+\/)?(?:decide|consume))?$/u.test(url.pathname))
    );
    if (removedCrossProviderRoute) {
      const ownership = remoteAuth ?? engine.requireOwner(token);
      return sendJson(response, ownership.ok
        ? { ok: false, status: 410, error: 'ERROR_CROSS_PROVIDER_HANDOFF_REMOVED' }
        : ownership);
    }
    const bindingRemoval = request.method === 'DELETE' && matchesRawPathname &&
      /^\/api\/account-profiles\/antigravity\/wsl-bindings\/([a-f0-9]{32})$/u.exec(url.pathname);
    if (bindingRemoval) {
      const ownership = remoteAuth ?? engine.requireOwner(token);
      if (!ownership.ok) return sendJson(response, ownership);
      return handleOrchestration(request, response, url,
        ['unbindAntigravityWindowsSubsystem', [], ['projectId']], token, ownership, { bindingId: bindingRemoval[1] });
    }
    const classificationRoute = ['GET', 'PUT'].includes(request.method) && matchesRawPathname &&
      /^\/api\/projects\/([a-f0-9]{64})\/data-classification$/u.exec(url.pathname);
    if (classificationRoute) {
      const ownership = remoteAuth ?? engine.requireOwner(token);
      if (!ownership.ok) return sendJson(response, ownership);
      if (url.search) return sendJson(response, { ok: false, status: 400, error: 'ERROR_INVALID_DATA_CLASSIFICATION' });
      if (request.method === 'GET') return sendJson(response, engine.getProjectDataClassification(token, classificationRoute[1]));
      const payload = await readBody(request);
      if (payload.error) return sendJson(response, { ok: false, status: payload.status, error: payload.error });
      return sendJson(response, engine.setProjectDataClassification(token, classificationRoute[1], payload.body));
    }
    if (request.method === 'GET' && url.pathname === '/api/projects') return sendJson(response, engine.listProjects(token));
    if (remoteRequest && request.method === 'POST' && url.pathname === '/api/system/pick-folder') {
      return sendJson(response, { ok: false, status: 403, error: 'ERROR_REMOTE_FOLDER_PICKER_FORBIDDEN' });
    }
    if (isLogin) {
      if (!isJavaScriptObjectNotationContentType(request.headers['content-type'])) {
        return sendJson(response, { ok: false, status: 415, error: 'ERROR_UNSUPPORTED_MEDIA_TYPE' });
      }
      if (!isAllowedLoginOrigin(request.headers.origin, host, protocol)) {
        return sendJson(response, { ok: false, status: 403, error: 'ERROR_INVALID_ORIGIN' });
      }
      const peerKey = typeof peer === 'string' && peer.length > 0 ? peer : 'unknown';
      const nowMilliseconds = Date.now();
      const recentFailures = readActiveFailedLoginTimestamps(peerKey, nowMilliseconds);
      if (recentFailures.length >= loginRateLimitMaximumAttempts) {
        return sendJson(response, { ok: false, status: 429, error: 'ERROR_AUTHENTICATION_RATE_LIMITED' });
      }
      const payload = await readBody(request);
      if (payload.error) return sendJson(response, { ok: false, status: payload.status, error: payload.error });
      // Remote có thể đã bị tắt trong lúc chờ client gửi hết body đăng nhập.
      if (remoteRequest && !remoteAccess.isEnabled()) {
        return sendJson(response, { ok: false, status: 403, error: 'LOCAL_HOST_REQUIRED' });
      }
      // Một yêu cầu song song có thể chạm ngưỡng trong khi yêu cầu này còn đang truyền body.
      if (readActiveFailedLoginTimestamps(peerKey, Date.now()).length >= loginRateLimitMaximumAttempts) {
        return sendJson(response, { ok: false, status: 429, error: 'ERROR_AUTHENTICATION_RATE_LIMITED' });
      }
      const loginResult = engine.login(payload.body, { remote: remoteRequest });
      if (loginResult.status === 401) recordFailedLoginAttempt(peerKey, Date.now());
      else if (loginResult.ok) clearFailedLoginAttempts(peerKey);
      return sendJson(response, loginResult);
    }
    if (health && request.method === 'GET' && url.pathname === '/api/health' &&
      request.socket.remoteAddress === '127.0.0.1') {
      return sendJson(response, health);
    }
    // Bản dựng đã nhúng biểu tượng; trình duyệt hỏi URL mặc định có thể dừng tại đây.
    if (requestsFavicon) {
      response.writeHead(204);
      return response.end();
    }
    if (isStatic) {
      const asset = frontendAsset ?? { filePath: filePath.join(srcDir, legacyAsset[0]), contentType: legacyAsset[1] };
      // Chỉ đọc đích cố định trong allowlist. URL của request không được dùng làm đường dẫn trên đĩa.
      const contents = await fileSystem.promises.readFile(asset.filePath);
      response.writeHead(200, {
        'Content-Type': asset.contentType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        ...(url.pathname === '/viewer' ? viewerSecurityHeaders : {}),
      });
      return response.end(contents);
    }
    let ownerRoute;
    let route;
    const isProjectFileSuggestionRoute = request.method === 'GET' && url.pathname === '/api/project/files';
    const isChatReadRoute = request.method === 'GET' &&
      (url.pathname === '/api/chat/history' || url.pathname === '/api/chat/events');
    // Route diff động dùng cùng chốt Owner và Host như các API đọc chat.
    const laneDiffMatch = request.method === 'GET'
      ? /^\/api\/lanes\/([^/]+)\/diff$/.exec(url.pathname)
      : null;
    const isLaneDiffRoute = laneDiffMatch !== null;
    const laneRollbackMatch = request.method === 'POST'
      ? /^\/api\/lanes\/([^/]+)\/rollback$/.exec(url.pathname)
      : null;
    const isLaneRollbackRoute = laneRollbackMatch !== null;
    const isChatAttachmentUploadRoute = request.method === 'POST' && url.pathname === '/api/chat/attachments';
    const chatAttachmentReadMatch = request.method === 'GET'
      ? /^\/api\/chat\/attachments\/([^/]+)$/.exec(url.pathname)
      : null;
    const isChatAttachmentReadRoute = chatAttachmentReadMatch !== null;
    const isChatAttachmentRoute = isChatAttachmentUploadRoute || isChatAttachmentReadRoute;
    if (request.method === 'GET') {
      ownerRoute = isChatAttachmentReadRoute ? engine.getChatAttachment
        : isLaneDiffRoute ? (authToken, queryUrl) => engine.getLaneDiff(authToken,
          { ...Object.fromEntries(queryUrl.searchParams), laneId: laneDiffMatch[1] })
          : ownerGetRoutes.get(url.pathname);
      route = ownerRoute ?? getRoutes.get(url.pathname);
    } else if (request.method === 'POST') {
      // Lane nằm trong URL; body chỉ được chọn đúng project, candidateRevision và runId.
      ownerRoute = isLaneRollbackRoute ? (authToken, body) => {
        const allowedFields = new Set(['projectId', 'candidateRevision', 'runId']);
        const fields = Object.keys(body ?? {});
        if (fields.length !== allowedFields.size || fields.some((field) => !allowedFields.has(field)) ||
          fields.some((field) => typeof body[field] !== 'string')) {
          return { ok: false, status: 400, error: 'ERR_INVALID_ROLLBACK_REQUEST' };
        }
        return engine.rollbackLane(authToken, { ...body, laneId: laneRollbackMatch[1] });
      } : ownerPostRoutes.get(url.pathname);
      route = ownerRoute ?? postRoutes.get(url.pathname);
    }
    const orchestrationRoute = orchestrationRoutes.get(request.method + ' ' + url.pathname);
    if (!route && !orchestrationRoute) return sendJson(response, { ok: false, status: 404, error: 'NOT_FOUND' });
    if (isProjectFileSuggestionRoute) {
      const fields = Object.fromEntries(url.searchParams);
      const allowedFields = new Set(['projectId', 'q', 'limit']);
      if (url.searchParams.size !== Object.keys(fields).length ||
        Object.keys(fields).some((field) => !allowedFields.has(field)) ||
        !Object.hasOwn(fields, 'projectId') || !Object.hasOwn(fields, 'q') ||
        !/^[0-9a-f]{64}$/i.test(fields.projectId) || typeof fields.q !== 'string' ||
        fields.q.trim().length === 0 || fields.q.length > 120 || /[\u0000-\u001f\u007f]/.test(fields.q) ||
        (fields.limit !== undefined && !/^(?:[1-9]|[1-3][0-9]|40)$/.test(fields.limit))) {
        return sendJson(response, { ok: false, status: 400, error: 'ERR_INVALID_PROJECT_FILE_QUERY' });
      }
    }
    if (isChatReadRoute || isChatAttachmentRoute) {
      const fields = Object.fromEntries(url.searchParams);
      const allowedFields = new Set(['projectId', 'taskId']);
      if (url.searchParams.size !== Object.keys(fields).length ||
        Object.keys(fields).some((field) => !allowedFields.has(field))) {
        return sendJson(response, { ok: false, status: 400, error: 'ERR_INVALID_CHAT_QUERY' });
      }
    }
    if (isLaneDiffRoute) {
      // Query chỉ chọn project, view và cursor; request không thể chỉ định đường dẫn tệp.
      const fields = Object.fromEntries(url.searchParams);
      const allowedFields = new Set(['projectId', 'view', 'cursor']);
      if (url.searchParams.size !== Object.keys(fields).length ||
        Object.keys(fields).some((field) => !allowedFields.has(field)) ||
        !Object.hasOwn(fields, 'projectId') || !/^[0-9a-f]{64}$/i.test(fields.projectId) ||
        (fields.view !== undefined && !['candidate', 'applied'].includes(fields.view)) ||
        (fields.cursor !== undefined && (!/^[A-Za-z0-9_-]+$/.test(fields.cursor) || fields.cursor.length > 512))) {
        return sendJson(response, { ok: false, status: 400, error: 'ERR_INVALID_DIFF_QUERY' });
      }
    }
    if (isLaneRollbackRoute && url.search) {
      return sendJson(response, { ok: false, status: 400, error: 'ERR_INVALID_ROLLBACK_REQUEST' });
    }
    // Sau login và static, xác thực Bearer theo quyền của route trước khi chuyển sang orchestration.
    const auth = remoteAuth ?? (ownerRoute || isChatReadRoute ? engine.requireOwner(token) : engine.requireAuth(token));
    if (!auth.ok) return sendJson(response, auth);
    if (auth.authorizationExpiresAtUtc && (url.pathname === '/api/events/stream' || url.pathname === '/api/chat/events')) {
      const remainingMilliseconds = Date.parse(auth.authorizationExpiresAtUtc) - Date.now();
      if (remainingMilliseconds <= 0) return sendJson(response, { ok: false, status: 401, error: 'UNAUTHORIZED' });
      const expiryTimer = setTimeout(() => response.destroy(), remainingMilliseconds);
      expiryTimer.unref();
      response.once('close', () => clearTimeout(expiryTimer));
    }
    if (isChatAttachmentUploadRoute) {
      const input = Object.fromEntries(url.searchParams);
      const ownership = engine.authorizeChatAttachmentUpload(token, input);
      if (!ownership.ok) return sendJson(response, ownership);
      const payload = await readRawChatAttachmentBody(request);
      if (payload.error) return sendJson(response, { ok: false, status: payload.status, error: payload.error });
      return sendJson(response, await engine.createChatAttachment(token, { ...input, bytes: payload.body }));
    }
    if (isChatAttachmentReadRoute) {
      const input = { ...Object.fromEntries(url.searchParams), attachmentId: chatAttachmentReadMatch[1] };
      const result = await engine.getChatAttachment(token, input);
      if (!result.ok) return sendJson(response, result);
      response.writeHead(result.status, {
        'Content-Type': result.contentType,
        'Content-Length': result.contentLength,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(result.body);
      return;
    }
    if (orchestrationRoute) return handleOrchestration(request, response, url, orchestrationRoute, token, auth);
    if (request.method === 'GET') {
      const result = await route(token, url, response, request);
      if (result !== null) sendJson(response, result);
      return;
    }
    const payload = await readBody(request);
    if (payload.error) return sendJson(response, { ok: false, status: payload.status, error: payload.error });
    const result = await route(token, payload.body, response, request);
    if (result.ok && approvalMutationRoutes.has(url.pathname)) engine.publishApprovalChange();
    return sendJson(response, result);
  }

  /** Chạy handler HTTP và chuyển lỗi thành JSON, hoặc đóng response nếu header đã gửi.
   * @param {import('node:http').IncomingMessage} request Yêu cầu cần xử lý.
   * @param {import('node:http').ServerResponse} response Nơi gửi kết quả hoặc lỗi.
   * @param {boolean} companionRequest Request có đến từ listener Remote phụ hay không.
   */
  function serve(request, response, companionRequest) {
    handle(request, response, companionRequest).catch((error) => {
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const mapped = errorResponse(error);
      if (mapped.status === 500) {
        const pathname = typeof request.url === 'string' ? request.url.split('?', 1)[0] : '';
        console.error(`[Harness HTTP 500] ${request.method ?? 'UNKNOWN'} ${pathname} code=${error?.code ?? error?.name ?? 'UNKNOWN'}`);
      }
      sendJson(response, mapped);
    });
  }

  let closing;
  /** Đóng engine, listener chính và listener Remote; các lần gọi cùng chờ một thao tác đóng.
   * @returns {Promise<void>} Hoàn tất sau khi các listener và engine đã dọn xong.
   * @throws {Error} Khi listener hoặc engine báo lỗi trong lúc đóng.
   */
  function close() {
    closing ??= (async () => {
      try {
        for (const folderPickerProcess of activeFolderPickerProcesses) {
          terminateFolderPickerProcess(folderPickerProcess);
        }
        activeFolderPickerProcesses.clear();
        // Báo engine dừng nhận việc và ngắt SSE trước khi chờ hai listener đóng song song.
        engine.beginClose();
        const closePrimary = server.listening
          ? new Promise((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
            server.closeIdleConnections();
          }) : Promise.resolve();
        await Promise.all([closePrimary, remoteAccess.close()]);
      } finally {
        // Luôn dọn engine và DB, kể cả khi listener báo lỗi trong quá trình đóng.
        await engine.close();
      }
    })();
    return closing;
  }

  return { server, engine, close, tlsEnabled };
}
