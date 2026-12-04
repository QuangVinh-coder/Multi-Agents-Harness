/** Chạy một lượt Antigravity qua workspace WSL2 riêng và chỉ nhập lại tệp được duyệt. */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkAssignmentGrantSlot, consumeAssignmentGrantSlot } from './assignment_grant.mjs';
import { captureWorkspaceFingerprint } from '../../agent-research/scripts/workspace_fingerprint.mjs';
import { loadModelPolicy, evaluateModelAvailability, isModelId as isModelIdentifier } from '../../../../Tools/AgentHarness/src/core/model_policy.mjs';
import { parseAntigravityModelsOutput } from '../../../../Tools/AgentHarness/src/core/provider_capability_discovery.mjs';

const bootstrapTickets = Object.freeze([
  'reform-w0-bootstrap', 'reform-w1-lane1a', 'reform-w1-lane1b', 'reform-w1-lane1c', 'reform-w1-lane1d',
]);
/** Chặn bên gọi sửa danh sách vé bootstrap qua API Set. */
function rejectBootstrapTicketMutation() {
  throw new TypeError('Danh sách vé bootstrap chỉ đọc');
}
export const PRE_H1_BOOTSTRAP_SUBTICKETS = Object.freeze(Object.defineProperties(new Set(bootstrapTickets), {
  add: { value: rejectBootstrapTicketMutation },
  delete: { value: rejectBootstrapTicketMutation },
  clear: { value: rejectBootstrapTicketMutation },
}));

const postWaveOnePattern = /(?:^|[^a-z0-9_-])(?:reform-h1-maintainer(?![a-z0-9_-])|reform-w[23]-)/i;
const branchPattern = /^agents\/branches\/(?:feature|fix|refactor|test|docs)\/lane[1-9]\d*-[a-z0-9][a-z0-9-]*\/(?:gemini|antigravity)-[a-z0-9][a-z0-9.-]*-(?:low|medium|high|xhigh)(?:-w[1-9]\d*)?$/i;
const manifestName = 'BRANCH_MANIFEST.json';
const handoffName = 'BRANCH_HANDOFF.md';
const projectRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const maximumTransferBytes = 48 * 1024 * 1024;
const kernelProbeMarker = 'HARNESS_KERNEL_BOUNDARIES_VERIFIED';

/** Gắn mã lỗi ổn định để CLI và bộ điều phối chọn đúng đường xử lý. */
function failure(code, reasonMessage = code, details = {}) {
  return Object.assign(new Error(reasonMessage), { code, ...details });
}

/** Băm nội dung gốc, gồm cả định dạng xuống dòng của tệp trên đĩa. */
function hashBytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Đọc trạng thái từ chính đường dẫn, kể cả liên kết đứt để có thể chặn. */
function fileStatus(absolutePath) {
  try {
    return fileSystem.lstatSync(absolutePath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** Kiểm từng cấp đường dẫn để tệp nguồn và tệp đích đều nằm đúng thư mục được duyệt. */
function checkedPath(rootDirectory, relativePath, allowMissing = false) {
  const segments = relativePath.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' ||
    /[\\:<>"|?*\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment))) {
    throw failure('ERR_UNAUTHORIZED_WRITE_ATTEMPT', 'Đường dẫn tệp không hợp lệ');
  }
  let absolutePath = rootDirectory;
  // Kiểm cả thư mục cha trước khi mở tệp, kể cả khi tệp cuối chưa được tạo.
  for (const [index, segment] of segments.entries()) {
    absolutePath = filePath.join(absolutePath, segment);
    const status = fileStatus(absolutePath);
    if (!status && allowMissing) continue;
    if (!status || status.isSymbolicLink() || status.isFile() && status.nlink !== 1 ||
      index < segments.length - 1 && !status.isDirectory()) {
      throw failure('ERR_UNAUTHORIZED_WRITE_ATTEMPT', 'Đường dẫn thiếu hoặc có liên kết ngoài phạm vi');
    }
  }
  return absolutePath;
}

/** Dò receipt dạng JSON ở mọi thư mục con để giữ seal khi tệp đánh dấu bị xóa. */
function containsPostWaveOneRecord(absolutePath) {
  const status = fileStatus(absolutePath);
  if (!status) return false;
  if (status.isSymbolicLink()) throw failure('ERR_BOOTSTRAP_SEAL_CORRUPTED');
  if (postWaveOnePattern.test(filePath.basename(absolutePath))) return true;
  if (status.isDirectory()) return fileSystem.readdirSync(absolutePath).some((name) =>
    containsPostWaveOneRecord(filePath.join(absolutePath, name)));
  if (!status.isFile()) throw failure('ERR_BOOTSTRAP_SEAL_CORRUPTED');
  if (!absolutePath.endsWith('.json')) return false;
  const document = JSON.parse(fileSystem.readFileSync(absolutePath, 'utf8'));
  return postWaveOnePattern.test(JSON.stringify(document));
}

/**
 * Chặn yêu cầu bootstrap sau H1 và đối chiếu revision đồ thị cho lượt chạy thường.
 * @param projectRootDirectory Gốc cây chính chứa các neo quản trị.
 * @param options Task, cờ bootstrap và SHA-256 đã duyệt.
 * @returns Trạng thái neo, chế độ được phép và mã băm dùng trong manifest.
 */
export function verifyBootstrapGovernanceSeal(projectRootDirectory, {
  taskIdentifier, bootstrapRequested = false, expectedBusinessGraphSha256 = null,
} = {}) {
  const graphPath = filePath.join(projectRootDirectory, 'docs/architecture/business-graph.json');
  const sealPath = filePath.join(projectRootDirectory, 'agents/branches/.control/h1_governance_sealed.json');
  let sealFileExists;
  let postWaveOneActivityDetected;
  try {
    const sealStatus = fileStatus(sealPath);
    sealFileExists = sealStatus !== null;
    if (sealFileExists && (!sealStatus.isFile() || sealStatus.nlink !== 1 ||
      !Number.isFinite(Date.parse(JSON.parse(fileSystem.readFileSync(sealPath, 'utf8'))?.sealedAtUtc)))) {
      throw failure('ERR_BOOTSTRAP_SEAL_CORRUPTED');
    }
    postWaveOneActivityDetected = ['agents/branches/.control/merge', 'agents/branches/.company',
      'agents/branches/ORCHESTRATOR_STATE.json'].some((anchor) => containsPostWaveOneRecord(filePath.join(projectRootDirectory, anchor)));
  } catch {
    throw failure('ERR_BOOTSTRAP_SEAL_CORRUPTED', 'Không đọc được dấu niêm phong hoặc hồ sơ quản trị');
  }
  const graphStatus = fileStatus(graphPath);
  const businessGraphExists = graphStatus !== null;
  const bootstrapMode = bootstrapRequested === true || expectedBusinessGraphSha256 === 'BOOTSTRAP_PRE_H1';
  if (bootstrapMode && (!bootstrapTickets.includes(taskIdentifier) ||
    businessGraphExists || sealFileExists || postWaveOneActivityDetected)) throw failure('ERR_BOOTSTRAP_PERMANENTLY_SEALED');
  let businessGraphSha256 = 'BOOTSTRAP_PRE_H1';
  if (!bootstrapMode) {
    try {
      if (!graphStatus?.isFile() || graphStatus.nlink !== 1 || !/^[a-f0-9]{64}$/i.test(expectedBusinessGraphSha256 ?? '')) {
        throw failure('ERR_BUSINESS_GRAPH_DRIFT');
      }
      businessGraphSha256 = hashBytes(fileSystem.readFileSync(graphPath));
      if (businessGraphSha256 !== expectedBusinessGraphSha256.toLowerCase()) throw failure('ERR_BUSINESS_GRAPH_DRIFT');
    } catch {
      throw failure('ERR_BUSINESS_GRAPH_DRIFT', 'Đồ thị nghiệp vụ thiếu hoặc đã đổi so với revision được duyệt');
    }
  }
  return { bootstrapMode, businessGraphSha256, businessGraphExists, sealFileExists, postWaveOneActivityDetected };
}

/** Kiểm một giá trị phần trăm trước khi tính sàn sau lượt chạy. */
function validPercentage(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

/**
 * Tạm dừng khi thiếu quota trên bất kỳ cửa sổ nào hiện diện.
 * @param options Các cửa sổ hạn mức, sàn và phần trăm dự trữ cho một lượt.
 * @returns Quyết định giao lượt và cửa sổ đang chặn.
 */
export function evaluateQuotaFloorReadiness({ windows, floorPercentage = 20,
  estimatedTurnReservePercentage = 4, weeklyFloorPercentage = 10 } = {}) {
  if (![floorPercentage, estimatedTurnReservePercentage, weeklyFloorPercentage].every(validPercentage)) {
    throw failure('ERR_INVALID_GEMINI_TURN_ARGUMENTS', 'Tỷ lệ phần trăm phải nằm trong khoảng 0 đến 100');
  }
  const windowEntries = Array.isArray(windows)
    ? windows.map((window) => [window?.windowKey ?? window?.kind, window])
    : Object.entries(windows ?? {});
  const measured = windowEntries.filter(([windowName, reading]) => reading != null && ['5h', '7d', 'weekly'].includes(windowName));
  // Kiểm từng cửa sổ độc lập để quota dồi dào ở cửa sổ này không che cửa sổ khác sắp cạn.
  for (const [windowName, reading] of measured) {
    const remaining = typeof reading === 'number' ? reading : reading.remainingPercentage ?? reading.remainingPct;
    const weekly = windowName !== '5h';
    const applicableFloor = weekly ? weeklyFloorPercentage : floorPercentage;
    if (!validPercentage(remaining) || weekly && remaining <= weeklyFloorPercentage ||
      remaining - estimatedTurnReservePercentage < applicableFloor) {
      return { allowed: false, status: 'WAIT_RESOURCE', reasonCode: 'ERR_QUOTA_FLOOR_PROTECTED', blockingWindow: windowName };
    }
  }
  return measured.length ? { allowed: true, status: 'QUOTA_OK', reasonCode: null, blockingWindow: null } :
    { allowed: false, status: 'WAIT_RESOURCE', reasonCode: 'ERR_QUOTA_FLOOR_PROTECTED', blockingWindow: null };
}

/** Bao một giá trị argv thành chuỗi shell, giữ nguyên khoảng trắng và dấu nháy. */
function shellLiteral(value) {
  if (typeof value !== 'string' || value.includes('\0')) throw failure('ERR_INVALID_GEMINI_TURN_ARGUMENTS');
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

/**
 * Tạo namespace trước, bỏ quyền mount trước khi thử ranh giới và mở agy.
 * @param options Thư mục Linux, model, effort, đường dẫn executable và lệnh probe do bên gọi tin cậy cung cấp.
 * @returns Kịch bản shell nhận Linux user qua đối số thứ nhất.
 */
export function buildLinuxIsolatedSandboxScript({
  isolatedRunDirectory, modelName, reasoningEffort = null, agyExecutablePath, sandboxProbeCommand = null,
}) {
  if (![isolatedRunDirectory, agyExecutablePath].every((value) =>
    typeof value === 'string' && value.startsWith('/') && !/^\/mnt(?:\/|$)/.test(value) &&
    !value.split('/').some((segment) => segment === '..' || segment === '.'))) throw failure('ERR_INVALID_GEMINI_TURN_ARGUMENTS');
  const effortFlagSegment = typeof reasoningEffort === 'string' && reasoningEffort.length > 0 ? ' --effort "$EFFORT_LEVEL"' : '';
  const runCommand = sandboxProbeCommand === null
    ? 'exec "$AGY_BIN" --input-format stream-json --output-format stream-json --print-timeout 1800s --disable-slash-commands --mode accept-edits --dangerously-skip-permissions ' +
      '--model "$MODEL_NAME"' + effortFlagSegment + ' --add-dir "$WORKSPACE_DIR" --add-dir "$READONLY_STAGE_DIR" < "$READONLY_STAGE_DIR/PROMPT.ndjson"'
    : 'exec /bin/sh -e -c ' + shellLiteral(sandboxProbeCommand);
  const probeScript = [
    'READONLY_STAGE_DIR="$1"; WORKSPACE_DIR="$2"; AGY_BIN="$3"; MODEL_NAME="$4"; EFFORT_LEVEL="$5"',
    '[ ! -e /mnt/c ] && [ ! -e /mnt/d ] || exit 79',
    '[ ! -r /run/WSL ] || [ -z "$(ls -A /run/WSL 2>/dev/null || true)" ] || exit 79',
    'if touch "$READONLY_STAGE_DIR/.ro_probe" 2>/dev/null; then exit 79; fi',
    'if cmd.exe /c echo escaped >/dev/null 2>&1; then exit 79; fi',
    'printf "%s\\n" ' + shellLiteral(kernelProbeMarker) + ' >&2',
    'cd "$WORKSPACE_DIR" || exit 79',
    runCommand,
  ].join('\n');
  const namespaceScript = [
    'READONLY_STAGE_DIR="$1"; WORKSPACE_DIR="$2"; ISOLATED_RUN_DIR="$6"',
    'RESOLV_SNAPSHOT="$ISOLATED_RUN_DIR/.ah-resolv.conf"',
    'cp -L /etc/resolv.conf "$RESOLV_SNAPSHOT" 2>/dev/null || true',
    'mount -t tmpfs -o size=64k tmpfs /mnt || exit 79',
    'if [ -s "$RESOLV_SNAPSHOT" ]; then mkdir -p /mnt/wsl && cp "$RESOLV_SNAPSHOT" /mnt/wsl/resolv.conf || exit 79; fi',
    'rm -f "$RESOLV_SNAPSHOT"',
    'mkdir -p /mnt/.ah-ws /mnt/.ah-ro || exit 79',
    'mount --bind "$WORKSPACE_DIR" /mnt/.ah-ws || exit 79',
    'mount --bind "$READONLY_STAGE_DIR" /mnt/.ah-ro || exit 79',
    'mount -t tmpfs -o size=128m,mode=1777 tmpfs /tmp || exit 79',
    'mkdir -p "$WORKSPACE_DIR" "$READONLY_STAGE_DIR" /tmp/.ah-home-upper /tmp/.ah-home-work || exit 79',
    'chmod 700 /tmp/.ah-home-upper /tmp/.ah-home-work || exit 79',
    'mount --bind /mnt/.ah-ws "$WORKSPACE_DIR" || exit 79',
    'mount --bind /mnt/.ah-ro "$READONLY_STAGE_DIR" && mount -o remount,ro,bind "$READONLY_STAGE_DIR" || exit 79',
    'umount /mnt/.ah-ws /mnt/.ah-ro && rmdir /mnt/.ah-ws /mnt/.ah-ro || exit 79',
    'mount -o remount,ro /mnt || exit 79',
    'for temporaryDirectory in /var/tmp /dev/shm; do if [ -d "$temporaryDirectory" ]; then mount -t tmpfs -o size=16m,mode=1777 tmpfs "$temporaryDirectory" || exit 79; fi; done',
    'if [ -d /run/WSL ]; then mount -t tmpfs -o size=64k,mode=000 tmpfs /run/WSL || exit 79; fi',
    'mount -t overlay overlay -o lowerdir="$HOME",upperdir=/tmp/.ah-home-upper,workdir=/tmp/.ah-home-work "$HOME" || exit 79',
    'exec /usr/bin/setpriv --bounding-set=-all --inh-caps=-all --ambient-caps=-all --no-new-privs /bin/sh -e -c ' +
      shellLiteral(probeScript) + ' harness-probe "$1" "$2" "$3" "$4" "$5"',
  ].join('\n');
  return [
    'LINUX_USER="$1"; HOME_DIR="/home/$LINUX_USER"; HOST_UID="$(/usr/bin/id -u)"; HOST_GID="$(/usr/bin/id -g)"',
    'cd / || exit 79',
    'exec /usr/bin/env -i HOME="$HOME_DIR" USER="$LINUX_USER" LOGNAME="$LINUX_USER" PATH="/home/$LINUX_USER/.local/bin:/usr/local/bin:/usr/bin:/bin" LANG="C.UTF-8" ' +
      '/usr/bin/unshare -U --map-user="$HOST_UID" --map-group="$HOST_GID" --keep-caps -m --pid --fork --mount-proc --kill-child /bin/sh -e -c ' + shellLiteral(namespaceScript) +
      ' harness-namespace ' + [isolatedRunDirectory + '/.staging-readonly', isolatedRunDirectory + '/workspace',
        agyExecutablePath, modelName, reasoningEffort ?? '', isolatedRunDirectory].map(shellLiteral).join(' '),
  ].join('\n');
}

/** Truyền byte qua stdin để WSL không cần đọc repo từ ổ Windows. Thu kết quả với trần dung lượng và thời gian. */
function runLinux(distribution, linuxUser, command, input = '', timeout = 30_000) {
  const executable = filePath.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe');
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['-d', distribution, '-u', linuxUser, '--', ...command], { windowsHide: true });
    const output = [];
    const diagnostic = [];
    let length = 0;
    const deadline = setTimeout(() => {
      child.kill();
      reject(failure('ERR_WSL_COMMAND_TIMEOUT'));
    }, timeout);
    /** Gom các khối byte, dừng tiến trình nếu vượt dung lượng được phép. */
    function collect(target, chunk) {
      length += chunk.length;
      if (length <= maximumTransferBytes) target.push(chunk);
      else {
        child.kill();
        reject(failure('ERR_WSL_OUTPUT_TOO_LARGE'));
      }
    }
    child.stdout.on('data', (chunk) => collect(output, chunk));
    child.stderr.on('data', (chunk) => collect(diagnostic, chunk));
    child.on('error', () => {
      clearTimeout(deadline);
      reject(failure('ERR_OS_SANDBOX_UNAVAILABLE'));
    });
    child.on('close', (exitCode) => {
      clearTimeout(deadline);
      resolve({ exitCode, output: Buffer.concat(output).toString('utf8'), diagnostic: Buffer.concat(diagnostic).toString('utf8') });
    });
    child.stdin.on('error', (error) => {
      if (error.code !== 'EPIPE') reject(error);
    });
    child.stdin.end(input);
  });
}

/** Đọc JSON toàn khối hoặc luồng sự kiện theo dòng. Từ chối luồng có bản ghi hỏng. */
function readProviderRecords(output) {
  try {
    const document = JSON.parse(output);
    return Array.isArray(document) ? document : [document];
  } catch {
    try {
      return output.split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line));
    } catch {
      throw failure('ERR_GEMINI_TURN_FAILED', 'Antigravity trả về dữ liệu kết quả không hợp lệ');
    }
  }
}

/** Trích tất cả cửa sổ Gemini, từ chối cả cửa sổ lặp và cửa sổ có mốc reset cũ. */
function readGeminiWindows(usage) {
  const aliases = new Map([['gemini-5h', '5h'], ['gemini-weekly', '7d'], ['5h', '5h'], ['weekly', '7d'], ['7d', '7d']]);
  const windows = {};
  /** Duyệt dữ liệu usage theo mã bucket hoặc tên thuộc tính provider báo. */
  function visit(value, parentKey, depth) {
    if (!value || typeof value !== 'object') return;
    if (depth > 64) throw failure('ERR_QUOTA_FLOOR_PROTECTED');
    const key = aliases.get(parentKey) ?? aliases.get(value.id ?? value.bucket_id ?? value.quota_id ?? value.bucket);
    if (key && (!Array.isArray(value))) {
      const fraction = value.remaining_fraction;
      const resetTime = Date.parse(value.reset_time);
      const fresh = resetTime === 0 && fraction === 1 || resetTime > Date.now();
      if (Object.hasOwn(windows, key)) throw failure('ERR_QUOTA_FLOOR_PROTECTED');
      windows[key] = { remainingPercentage: fresh ? fraction * 100 : NaN };
    }
    // Ghé cả bucket đặt trực tiếp theo tên và bucket lồng trong groups.
    for (const [property, child] of Object.entries(value)) visit(child, property, depth + 1);
  }
  visit(usage, '', 0);
  return windows;
}

/** Đối chiếu tên model đầy đủ trong usage với danh mục của cùng distro và user trước lượt chat thật. */
async function checkLiveModel(run, executable, usage, model, effort, role, policy, transportAccount) {
  const catalogResult = await run([executable, 'models']);
  if (catalogResult.exitCode !== 0) throw failure('ENTITLEMENT_UNVERIFIED', 'Không đọc được danh mục Antigravity');
  const catalogModels = parseAntigravityModelsOutput(catalogResult.output).map((entry) => ({
    ...entry, supportedEfforts: entry.supportedEfforts.filter((level) => entry.rawVariants.includes(entry.id + '-' + level)),
  }));
  const groups = usage.command?.data?.groups;
  /** Chuẩn hóa nhãn quota trước khi đối chiếu nguyên tên của từng model. */
  function normalizedLabel(label) {
    return label.trim().replace(/^models?(?:\s+within\s+this\s+group)?\s*:\s*/i, '')
      .replace(/\s*\((?:low|medium|high|xhigh|max|ultra)\)\s*$/i, '').replace(/\s+/g, ' ').trim().toLowerCase();
  }
  const labels = new Set(Array.isArray(groups) ? groups.flatMap((group) =>
    typeof group?.description === 'string' ? group.description.split(',').map(normalizedLabel) : []) : []);
  const observedAt = Date.now();
  const modelChoice = evaluateModelAvailability({
    policy, provider: 'antigravity', modelId: model, role, effort,
    capabilitySnapshot: {
      schemaVersion: 2, profileId: transportAccount, provider: 'antigravity', transportKind: 'windows_subsystem_linux',
      observedAtUtc: new Date(observedAt).toISOString(), validUntilUtc: new Date(observedAt + 60_000).toISOString(),
      catalog: { source: 'AGY_MODELS', scope: 'BINARY', completeness: 'COMPLETE', models: catalogModels },
      entitlement: { status: Array.isArray(groups) ? 'VERIFIED' : 'UNVERIFIED', verifiedModelIdentifiers:
        catalogModels.filter((entry) => labels.has(normalizedLabel(entry.displayName))).map((entry) => entry.id) },
    },
  });
  if (modelChoice.status !== 'AVAILABLE') throw failure(modelChoice.status, modelChoice.reasonMessage, { reasonCode: modelChoice.reasonCode });
  const matchedCatalogModel = catalogModels.find((entry) => entry.id === model);
  const suffixedVariantIdentifier = effort ? model + '-' + effort : model;
  const usesSuffixedVariant = Boolean(matchedCatalogModel?.rawVariants?.includes(suffixedVariantIdentifier));
  return {
    cliModelIdentifier: usesSuffixedVariant ? suffixedVariantIdentifier : model,
    cliEffortArgument: usesSuffixedVariant ? null : (effort ?? null),
  };
}

// Python trả tệp được cấp và handoff ở gốc nếu có, sau khi kiểm đường dẫn và dạng tệp.
const transferProgram = [
  'import base64, json, os, pathlib, stat, sys',
  'operation, directory = sys.argv[1:]',
  'root = pathlib.Path(directory)',
  'payload = json.load(sys.stdin)',
  "workspace = root / 'workspace'",
  "stage = root / '.staging-readonly'",
  "if operation == 'stage':",
  '    os.umask(0o077)',
  '    root.mkdir(mode=0o700)',
  '    workspace.mkdir()',
  '    stage.mkdir()',
  "    for destination, files in ((workspace, payload['files']), (stage, payload['references'])):",
  '        for name, encoded in files.items():',
  '            target = destination / name',
  '            target.parent.mkdir(parents=True, exist_ok=True)',
  "            with target.open('xb') as stream: stream.write(base64.b64decode(encoded, validate=True))",
  'else:',
  '    allowed = set(payload)',
  '    parents = {str(parent) for name in allowed for parent in pathlib.PurePosixPath(name).parents}',
  '    output = dict.fromkeys(allowed)',
  '    def collect(directory):',
  '        for entry in os.scandir(directory):',
  '            relative = pathlib.Path(entry.path).relative_to(workspace).as_posix()',
  '            metadata = entry.stat(follow_symlinks=False)',
  '            if stat.S_ISDIR(metadata.st_mode) and relative in parents: collect(entry.path)',
  '            elif stat.S_ISREG(metadata.st_mode) and metadata.st_nlink == 1 and (relative in allowed or relative == "BRANCH_HANDOFF.md"):',
  '                with os.fdopen(os.open(entry.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:',
  '                    current = os.fstat(stream.fileno())',
  '                    if not stat.S_ISREG(current.st_mode) or current.st_nlink != 1 or current.st_ino != metadata.st_ino: sys.exit(78)',
  '                    data = stream.read(33554433)',
  '                    if len(data) > 33554432: sys.exit(78)',
  '                    output[relative] = base64.b64encode(data).decode("ascii")',
  '            else: sys.exit(78)',
  '    metadata = workspace.lstat()',
  '    if not stat.S_ISDIR(metadata.st_mode): sys.exit(78)',
  '    collect(workspace)',
  '    print(json.dumps(output))',
].join('\n');

/** Đọc bản sao byte của tệp thường, trả null đối với tệp mới chưa tồn tại. */
function readTransferFile(rootDirectory, relativePath) {
  const absolutePath = checkedPath(rootDirectory, relativePath, true);
  const status = fileStatus(absolutePath);
  if (!status) return null;
  if (!status.isFile() || status.nlink !== 1 || status.size > 32 * 1024 * 1024) throw failure('ERR_UNAUTHORIZED_WRITE_ATTEMPT');
  return fileSystem.readFileSync(absolutePath);
}

/** Thay một tệp bằng rename cùng thư mục và dọn bản tạm dù rename thất bại. */
function replaceFile(destination, bytes) {
  if (bytes === null) {
    fileSystem.unlinkSync(destination);
    return;
  }
  const temporaryFile = destination + '.harness-' + randomUUID();
  fileSystem.mkdirSync(filePath.dirname(destination), { recursive: true });
  try {
    fileSystem.writeFileSync(temporaryFile, bytes, { flag: 'wx' });
    fileSystem.renameSync(temporaryFile, destination);
  } finally {
    if (fileStatus(temporaryFile)) fileSystem.unlinkSync(temporaryFile);
  }
}

/** Kiểm lại toàn bộ đầu vào trên Windows trước khi ghi từng tệp và hoàn nguyên khi ghi lỗi. */
function publishTurn(branchDirectory, beforeFiles, afterFiles) {
  const changes = [];
  // Chỉ lập danh sách ghi sau khi kiểm từng đường dẫn và so byte với bản đã gửi đi.
  for (const [relativePath, previousBytes] of beforeFiles) {
    const currentBytes = readTransferFile(branchDirectory, relativePath);
    if ((currentBytes === null) !== (previousBytes === null) || currentBytes && !currentBytes.equals(previousBytes)) {
      throw failure('ERR_VIRTUAL_BRANCH_DRIFT', 'Tệp nhánh đã đổi trong lúc Gemini chạy');
    }
    const nextBytes = afterFiles.get(relativePath);
    if (nextBytes === null ? currentBytes !== null : !currentBytes?.equals(nextBytes)) {
      changes.push([checkedPath(branchDirectory, relativePath, true), nextBytes, previousBytes]);
    }
  }
  const applied = [];
  try {
    // Manifest nằm cuối danh sách để chỉ ghi truy vết khi mọi tệp nội dung đã được chép về.
    for (const [destination, nextBytes, previousBytes] of changes) {
      replaceFile(destination, nextBytes);
      applied.push([destination, previousBytes]);
    }
  } catch (error) {
    // Hoàn nguyên theo thứ tự ngược để bỏ các tệp vừa nhận nếu lượt ghi chưa hoàn tất.
    for (const [destination, previousBytes] of applied.reverse()) replaceFile(destination, previousBytes);
    throw error;
  }
}

/**
 * Chạy một lượt theo grant đã duyệt, từ preflight chỉ đọc đến kiểm và nhập lại workspace.
 * @param options Các cờ của launcher, có thể kèm projectRootDirectory khi gọi từ bài kiểm.
 * @returns Truy vết của lượt đã nhập thành công.
 */
export async function runGeminiTurn(options = {}) {
  const { branch, grantTask, grantSlot, model, effort, promptFile, referenceFiles = [], wslDistro,
    wslUser = 'harness-pilot', floorPercentage = 20, weeklyFloorPercentage = 10, estimatedTurnReservePercentage = 4, expectedBusinessGraphSha256,
    bootstrapRequested = false, verifySandbox = false, probeWriteOutside = false, skipGrantConsume = false } = options;
  if (!branchPattern.test(branch ?? '') || !isModelIdentifier(model) || !['low', 'medium', 'high', 'xhigh'].includes(effort) ||
    !/^[a-z_][a-z0-9_-]{0,31}$/.test(wslUser) || typeof wslDistro !== 'string' || !wslDistro || /[\0\r\n]/.test(wslDistro) ||
    (!verifySandbox && (probeWriteOutside || skipGrantConsume)) || !grantTask || !grantSlot || !promptFile) {
    throw failure('ERR_INVALID_GEMINI_TURN_ARGUMENTS');
  }
  const rootDirectory = fileSystem.realpathSync.native(options.projectRootDirectory ?? projectRoot);
  const branchDirectory = checkedPath(rootDirectory, branch);
  const manifestBytes = readTransferFile(branchDirectory, manifestName);
  const manifest = JSON.parse(manifestBytes?.toString('utf8') ?? 'null');
  if (!manifest || (manifest.branch ?? manifest.rel) !== branch ||
    (manifest.assignedTask ?? manifest.taskId) !== grantTask || !Array.isArray(manifest.allowedFiles) ||
    manifest.allowedFiles.some((name) => typeof name !== 'string' ||
      /^(?:agents\/branches\/|\.git(?:\/|$)|(?:BRANCH_MANIFEST\.json|PROMPT\.md|CONTINUATION_BUNDLE\.json|BRANCH_HANDOFF\.md)$)/i.test(name)) ||
    new Set(manifest.allowedFiles.map((name) => name.toLowerCase())).size !== manifest.allowedFiles.length) {
    throw failure('ERR_INVALID_BRANCH_MANIFEST');
  }
  const governanceInput = { taskIdentifier: grantTask, bootstrapRequested, expectedBusinessGraphSha256 };
  const governance = verifyBootstrapGovernanceSeal(rootDirectory, governanceInput);
  const assignment = { provider: 'antigravity', model, effort };
  const checkedGrant = checkAssignmentGrantSlot(rootDirectory, grantTask, grantSlot, assignment);
  const slot = checkedGrant.slot;
  if (manifest.grantId && checkedGrant.grantId !== manifest.grantId || manifest.slotId && manifest.slotId !== grantSlot ||
    slot.ticketReadOnlyRequired && !verifySandbox) throw failure('ERR_GRANT_SLOT_MISMATCH');
  const run = (command, input, timeout) => runLinux(wslDistro, wslUser, command, input, timeout);
  const executable = '/home/' + wslUser + '/.local/bin/agy';
  const usageResult = await run([executable, 'usage', '--output-format', 'json']);
  let usage;
  try {
    usage = usageResult.exitCode === 0 ? JSON.parse(usageResult.output) : null;
  } catch {
    throw failure('ERR_QUOTA_FLOOR_PROTECTED', 'Không đọc được hạn mức trên tài khoản đang dùng');
  }
  const quota = evaluateQuotaFloorReadiness({ windows: readGeminiWindows(usage), floorPercentage, weeklyFloorPercentage, estimatedTurnReservePercentage });
  if (!quota.allowed || usage?.error) throw failure('ERR_QUOTA_FLOOR_PROTECTED', 'Hạn mức không đủ hoặc chưa xác minh', quota);
  const transportAccount = wslDistro + ':' + wslUser;
  const resolvedCliModelSelection = verifySandbox
    ? { cliModelIdentifier: model, cliEffortArgument: null }
    : await checkLiveModel(run, executable, usage, model, effort, slot.role,
      loadModelPolicy({ policyPath: filePath.join(rootDirectory, '.agents/config/model-policy.json') }), transportAccount);
  const fingerprint = await captureWorkspaceFingerprint(rootDirectory);
  const promptStatus = fileStatus(promptFile);
  if (!promptStatus?.isFile() || promptStatus.nlink !== 1) throw failure('ERR_INVALID_GEMINI_PROMPT');
  if (promptStatus.size >= 24 * 1024) throw failure('ERR_GEMINI_PROMPT_TOO_LARGE');
  const prompt = fileSystem.readFileSync(promptFile);
  if (prompt.length >= 24 * 1024) throw failure('ERR_GEMINI_PROMPT_TOO_LARGE');
  const references = Object.create(null);
  // Chép tài liệu theo đúng đường dẫn tương đối để phần tham chiếu trong prompt vẫn dùng được.
  for (const name of referenceFiles) {
    const bytes = readTransferFile(rootDirectory, name);
    if (name === 'PROMPT.md' || name === 'PROMPT.ndjson' || bytes === null || /^agents\/branches\//i.test(name)) throw failure('ERR_INVALID_GEMINI_REFERENCE');
    references[name] = bytes.toString('base64');
  }
  references['PROMPT.md'] = prompt.toString('base64');
  const streamJsonPromptLine = JSON.stringify({ event: 'user', message: { content: prompt.toString('utf8') } }) + '\n';
  references['PROMPT.ndjson'] = Buffer.from(streamJsonPromptLine, 'utf8').toString('base64');
  const beforeFiles = new Map(manifest.allowedFiles.map((name) => [name, readTransferFile(branchDirectory, name)]));
  const files = Object.fromEntries([...beforeFiles].filter(([, bytes]) => bytes !== null)
    .map(([name, bytes]) => [name, bytes.toString('base64')]));
  beforeFiles.set(handoffName, readTransferFile(branchDirectory, handoffName));
  beforeFiles.set(manifestName, manifestBytes);
  const attemptIdentifier = randomUUID();
  const isolatedRunDirectory = '/tmp/ah-isolated-' + attemptIdentifier;
  const transfer = (operation, data) => {
    const payload = JSON.stringify(data);
    if (Buffer.byteLength(payload) > maximumTransferBytes) throw failure('ERR_WSL_INPUT_TOO_LARGE');
    return run(['/usr/bin/python3', '-I', '-B', '-c', transferProgram, operation, isolatedRunDirectory], payload);
  };
  let turnResult;
  let collected;
  try {
    const staged = await transfer('stage', { files, references });
    if (staged.exitCode !== 0) throw failure('ERR_WSL_STAGING_FAILED');
    verifyBootstrapGovernanceSeal(rootDirectory, governanceInput);
    if (!skipGrantConsume) consumeAssignmentGrantSlot(rootDirectory, grantTask, grantSlot, {
      ...assignment, attemptId: attemptIdentifier, expectedGrantId: checkedGrant.grantId, sandbox: 'workspace-write',
    });
    const sandboxProbeCommand = verifySandbox ? (probeWriteOutside ? 'touch .harness-probe-unauthorized' : ':') : null;
    const script = buildLinuxIsolatedSandboxScript({
      isolatedRunDirectory,
      modelName: resolvedCliModelSelection.cliModelIdentifier,
      reasoningEffort: resolvedCliModelSelection.cliEffortArgument,
      agyExecutablePath: executable,
      sandboxProbeCommand,
    });
    // Gửi kịch bản qua stdin để shell ngoài của WSL giữ nguyên cú pháp và biến của kịch bản.
    turnResult = await run(['/usr/bin/timeout', '--kill-after=5s', '1800s', '/bin/sh', '-e', '-s', '--', wslUser], script, 1_815_000);
    if (turnResult.exitCode === 79 || !turnResult.diagnostic.split(/\r?\n/).includes(kernelProbeMarker)) {
      throw failure('ERR_OS_SANDBOX_UNAVAILABLE');
    }
    if (turnResult.exitCode !== 0) throw failure('ERR_GEMINI_TURN_FAILED');
    collected = await transfer('collect', manifest.allowedFiles);
    if (collected.exitCode !== 0) throw failure('ERR_UNAUTHORIZED_WRITE_ATTEMPT');
  } finally {
    const cleanup = await run(['/usr/bin/rm', '-rf', '--', isolatedRunDirectory]);
    if (cleanup.exitCode !== 0) throw failure('ERR_WSL_CLEANUP_FAILED');
  }
  if (fingerprint !== await captureWorkspaceFingerprint(rootDirectory)) throw failure('ERR_MAIN_WORKSPACE_CHANGED');
  verifyBootstrapGovernanceSeal(rootDirectory, governanceInput);
  const records = verifySandbox ? [] : readProviderRecords(turnResult.output);
  const resultRecords = records.filter((entry) => entry?.event === 'result' || Object.hasOwn(entry?.result ?? {}, 'status') ||
    (entry?.event == null && Object.hasOwn(entry ?? {}, 'status')));
  if (resultRecords.some((entry) => (entry.result?.status ?? entry.status) !== 'SUCCESS')) throw failure('ERR_GEMINI_TURN_FAILED');
  const finalRecord = resultRecords.at(-1) ?? records.findLast((entry) =>
    entry?.event == null && (entry?.result || typeof entry?.response === 'string'));
  const finalResponse = finalRecord?.result?.response ?? finalRecord?.response ?? '';
  const conversationIdentifiers = new Set(records.map((entry) => entry?.conversationId ?? entry?.conversation_id ??
    entry?.result?.conversationId ?? entry?.result?.conversation_id ?? entry?.step_update?.conversation_id).filter(Boolean));
  const conversationIdentifier = verifySandbox ? 'sandbox-verified-' + attemptIdentifier : [...conversationIdentifiers][0];
  if (!verifySandbox && (conversationIdentifiers.size !== 1 ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(conversationIdentifier))) throw failure('ERR_GEMINI_CONVERSATION_MISSING');
  const returnedFiles = JSON.parse(collected.output);
  const allowed = new Set(manifest.allowedFiles);
  if (manifest.allowedFiles.some((name) => !Object.hasOwn(returnedFiles, name)) ||
    Object.keys(returnedFiles).some((name) => name !== handoffName && !allowed.has(name))) {
    throw failure('ERR_UNAUTHORIZED_WRITE_ATTEMPT');
  }
  const afterFiles = new Map(Object.entries(returnedFiles).map(([name, bytes]) => [name, bytes === null ? null : Buffer.from(bytes, 'base64')]));
  // Handoff ở gốc đi cùng lượt chạy. Tệp còn lại phải khớp cả manifest và thư mục của vai.
  const reportDirectory = slot.role === 'RESEARCHER' ? 'docs/research/' :
    ['TESTER', 'CTO', 'REVIEWER'].includes(slot.role) ? 'docs/reviews/' : null;
  if (reportDirectory && [...afterFiles].some(([name, bytes]) =>
    name !== handoffName && !name.startsWith(reportDirectory) &&
    (bytes === null ? beforeFiles.get(name) !== null : !beforeFiles.get(name)?.equals(bytes)))) {
    throw failure('ERR_UNAUTHORIZED_WRITE_ATTEMPT', 'Vai này chỉ được ghi tệp được cấp trong thư mục báo cáo');
  }
  if (afterFiles.get(handoffName) == null) afterFiles.set(handoffName,
    typeof finalResponse === 'string' && finalResponse.trim() ? Buffer.from(finalResponse, 'utf8') : beforeFiles.get(handoffName));
  const verificationEvidence = { kernelBoundariesVerified: true, mainWorkspaceUnchanged: true, quota, grantConsumed: !skipGrantConsume };
  const updatedManifest = { ...manifest, assignmentId: checkedGrant.grantId + ':' + grantSlot, ...assignment,
    role: slot.role, account: manifest.activeAccount ?? transportAccount, fastMode: false,
    dependencies: manifest.dependencies ?? [], conversationId: conversationIdentifier, artifactPath: branch + '/' + manifestName,
    verificationEvidence, businessGraphSha256: governance.businessGraphSha256, grantId: checkedGrant.grantId,
    slotId: grantSlot, taskId: grantTask, attemptId: attemptIdentifier, updatedAt: new Date().toISOString() };
  afterFiles.set(manifestName, Buffer.from(JSON.stringify(updatedManifest, null, 2) + '\n'));
  const lockDirectory = checkedPath(rootDirectory, 'agents/branches/.control/launch', true);
  fileSystem.mkdirSync(lockDirectory, { recursive: true });
  const lockPath = filePath.join(lockDirectory, hashBytes(branch.toLowerCase()) + '.gemini-publish.lock');
  const lockHandle = fileSystem.openSync(lockPath, 'wx');
  try {
    publishTurn(branchDirectory, beforeFiles, afterFiles);
  } finally {
    fileSystem.closeSync(lockHandle);
    fileSystem.unlinkSync(lockPath);
  }
  return updatedManifest;
}

/** Đọc cờ từ CLI, kiểm đúng loại giá trị rồi mở một lượt. */
async function main(argumentList = process.argv.slice(2)) {
  const scalarFlags = { '--branch': 'branch', '--grant-task': 'grantTask', '--grant-slot': 'grantSlot',
    '--model': 'model', '--effort': 'effort', '--prompt-file': 'promptFile', '--wsl-distro': 'wslDistro', '--wsl-user': 'wslUser',
    '--floor-pct': 'floorPercentage', '--weekly-floor-pct': 'weeklyFloorPercentage', '--estimated-reserve-pct': 'estimatedTurnReservePercentage',
    '--business-graph-sha256': 'expectedBusinessGraphSha256' };
  const booleanFlags = { '--bootstrap-pre-h1': 'bootstrapRequested', '--verify-sandbox': 'verifySandbox',
    '--probe-write-outside': 'probeWriteOutside', '--skip-grant-consume': 'skipGrantConsume' };
  const options = { referenceFiles: [] };
  // Cờ tham chiếu được lặp, các cờ giá trị đơn chỉ nhận một lần để tránh ghi đè cấu hình.
  for (let index = 0; index < argumentList.length; index++) {
    const flag = argumentList[index];
    const property = booleanFlags[flag] ?? scalarFlags[flag];
    if (flag === '--reference-file' || Object.hasOwn(scalarFlags, flag)) {
      const value = argumentList[++index];
      if (!value || value.startsWith('--') || property && Object.hasOwn(options, property)) throw failure('ERR_INVALID_GEMINI_TURN_ARGUMENTS');
      if (flag === '--reference-file') options.referenceFiles.push(value);
      else options[property] = flag.endsWith('-pct') ? Number(value) : value;
    } else if (Object.hasOwn(booleanFlags, flag)) options[property] = true;
    else throw failure('ERR_INVALID_GEMINI_TURN_ARGUMENTS');
  }
  const result = await runGeminiTurn(options);
  console.log(JSON.stringify({ conversationId: result.conversationId, artifactPath: result.artifactPath, verificationEvidence: result.verificationEvidence }));
}

if (process.argv[1] && pathToFileURL(filePath.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error(JSON.stringify({ code: error.code ?? error.message.match(/^ERR_[A-Z_]+/)?.[0] ?? 'ERR_GEMINI_TURN_FAILED',
      reasonCode: error.reasonCode ?? null, blockingWindow: error.blockingWindow ?? null }));
    process.exitCode = 1;
  });
}
