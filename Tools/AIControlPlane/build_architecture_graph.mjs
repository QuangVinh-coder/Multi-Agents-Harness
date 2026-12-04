/**
 * Bộ sinh, kiểm lệch, phân tích tác động đa hop và kiểm chứng Plan cho đồ thị kiến trúc & nghiệp vụ Multi-Agents-Harness.
 * Xuất và đối soát 3 tệp kỹ thuật (`code-graph.json`, `domain-graph.json`, `source-catalog.json`, tương thích `GRAPH-01..05`)
 * và `business-graph.json` dẫn xuất từ `docs/architecture/BUSINESS_SPECIFICATION.md` kèm `lessonIndex` từ `error-ledger.md`.
 */
import { createHash } from 'node:crypto';
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const STATIC_IMPORT_PATTERN = /^\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gmu;
const IGNORED_DIRECTORY_NAMES = new Set(['node_modules', '.git', 'dist', '__pycache__', '.plastic', 'Library', 'Temp', 'Obj', 'Logs', 'UserSettings']);
const TECHNICAL_ARTIFACT_FILES = [['code-graph.json', 'codeGraph'], ['domain-graph.json', 'domainGraph'], ['source-catalog.json', 'sourceCatalog']];
const BUSINESS_SPECIFICATION_RELATIVE_PATH = 'docs/architecture/BUSINESS_SPECIFICATION.md';
const BUSINESS_GRAPH_RELATIVE_PATH = 'docs/architecture/business-graph.json';
const HARNESS_SOURCE_PREFIX = 'Tools/AgentHarness/src/';
const VALID_AUTHORITY_DECISION_KINDS = new Set(['APPROVAL', 'DECISION', 'CORRECTION', 'DIRECTION']);
const VALID_DISPOSITION_VERBS = ['hoãn', 'chuyển', 'bỏ', 'hủy', 'thay thế', 'chốt', 'duyệt', 'phê duyệt', 'sửa', 'đổi', 'gác', 'tạm dừng', 'ngưng', 'loại', 'dời', 'defer', 'supersede', 'replace', 'approve', 'remove', 'drop', 'cancel', 'postpone', 'correct'];
const IMPLEMENT_DISPOSITIONS = new Set(['IMPLEMENT', 'MODIFY', 'ADD', 'EXTEND', 'UPDATE']);
const COVERED_DISPOSITIONS = new Set(['IMPLEMENT', 'MODIFY', 'ADD', 'EXTEND', 'UPDATE', 'PRESERVED_UNCHANGED', 'DEFERRED', 'SUPERSEDED']);
const REQUIREMENT_IDENTIFIER_PATTERN = /^REQ-[A-Z0-9-]+$/u;
const ACCEPTANCE_CRITERION_PATTERN = /^AC-[A-Z0-9._-]+$/iu;
const OPENING_DISPOSITION_VERBS = ['mở', 'bắt đầu', 'kích hoạt', 'cho phép', 'triển khai', 'duyệt', 'phê duyệt', 'chốt', 'open', 'start', 'unlock', 'authorize', 'enable', 'approve'];
const FUTURE_OPENING_ACTION_PATTERN = /(?<![\p{L}\p{N}_])(?:mở|bắt\s+đầu|kích\s+hoạt|cho\s+phép|triển\s+khai|open(?:ed|ing)?|start(?:ed|ing)?|unlock(?:ed|ing)?|authoriz(?:e|ed|ing)|enabl(?:e|ed|ing))(?![\p{L}\p{N}_])/iu;
const FUTURE_NEGATION_OR_DEFER_PATTERN = /(?<![\p{L}\p{N}_])(?:(?:không|chưa)\s+(?:được\s+)?(?:phép\s+|thể\s+|đồng\s+ý\s+|sẵn\s+sàng\s+|nên\s+|phê\s+duyệt\s+|duyệt\s+|chấp\s+thuận\s+)?(?:mở|bắt\s+đầu|kích\s+hoạt|cho\s+phép|triển\s+khai|kéo)|(?:không|chưa)\s+(?:phê\s+duyệt|duyệt|chấp\s+thuận|đồng\s+ý|cần)|từ\s+chối|đừng|tạm\s+hoãn|hoãn|tạm\s+dừng|ngừng|hủy|gác(?:\s+lại)?|chờ|cấm|về\s+sau|sau\s+này|để\s+sau|mốc\s+tương\s+lai|do\s+not\s+(?:open|start|unlock|authorize|enable|implement)|don't\s+(?:open|start|unlock|authorize|enable|implement)|(?:cannot|can't|won't|must\s+not|should\s+not|never)\s+(?:open|start|unlock|authorize|enable|implement)|not\s+(?:yet|open|authorized|enabled|started|approved)|defer(?:red|ring)?|postpon(?:e|ed|ing)|refus(?:e|ed|ing)|reject(?:ed|ing)?|den(?:y|ied|ying)|hold\s+off|forbid(?:den)?|prohibit(?:ed)?|future\s+phase|later\s+phase)(?![\p{L}\p{N}_])/iu;
const FUTURE_CLAUSE_SPLIT_PATTERN = /(?:(?:(?<!\d)\.(?!\d)|(?<=\d)\.(?=[\s)"'\]]|$)|[!?\n;])+|,\s*(?=(?:nhưng|tuy\s+nhiên|riêng|còn|chỉ|trừ|ngoại\s+trừ|không|chưa|tạm\s+hoãn|hoãn|gác|chờ|cấm|liên\s+quan|but|however|except|while|whereas|do\s+not|don't|not\s+yet|defer|postpone|regarding)(?![\p{L}\p{N}_]))|(?:,\s*|\s+)(?:and|và)\s+(?=(?:không|chưa|tạm\s+hoãn|hoãn|gác|chờ|cấm|defer(?:red|ring)?|postpon(?:e|ed|ing)|refus(?:e|ed|ing)|reject(?:ed|ing)?|den(?:y|ied|ying)|hold\s+off|not\s+yet|do\s+not|don't|never|cannot|can't|won't|must\s+not|should\s+not|not|mở|bắt\s+đầu|kích\s+hoạt|cho\s+phép|triển\s+khai|open(?:ed|ing)?|start(?:ed|ing)?|unlock(?:ed|ing)?|authoriz(?:e|ed|ing)|enabl(?:e|ed|ing))(?![\p{L}\p{N}_]))|\s+(?:nhưng|tuy\s+nhiên|ngoại\s+trừ|except|để\s+chuẩn\s+bị\s+cho|làm\s+nền\s+tảng\s+cho|liên\s+quan(?:\s+(?:đến|tới))?)\s+|\(\s*(?:liên\s+quan|không\s+gồm|chưa\s+gồm|regarding)[^)]*\))/iu;
const FUTURE_CONTEXT_PREFIX_PATTERN = /^(?:trong\s+bối\s+cảnh|đối\s+với|liên\s+quan|về\s+phần|regarding|for\s+context|in\s+the\s+context\s+of|with\s+respect\s+to)\b/iu;
const GENERIC_FUTURE_PHRASES = new Set(['master plan', 'phase 0', 'harness', 'multi-agents-harness', 'multi agents harness', 'wave 0', 'wave 1', 'wave 2', 'wave 3', 'wave-3-reform', 'slice 0a', 'slice 0b', 'slice 0c']);
const GATE_SEVEN_VERDICT_PATTERN = /\bGATE_7_VERDICT\s*:\s*GATE_7_PASS\b/u;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/iu;
const UNITY_ASSET_EXTENSION_PATTERN = /\.(?:cs|prefab|unity)$/iu;
const STATIC_DOMAIN_MODULES = [
  ['global_account_pool', 'Global Account Pool & Dynamic Capability Discovery (ACC-01..10)', ['models/orchestration/global_account_pool_service.mjs', 'core/provider_capability_discovery.mjs', 'core/codex_workspace_discovery.mjs', 'core/profile_broker.mjs']],
  ['usage_and_watchdog', 'Dynamic Usage Parser (1/2/N buckets, 20 PlanTypes) & Adaptive Watchdog (Q5)', ['core/usage_probes.mjs', 'core/adaptive_usage_watchdog.mjs']],
  ['provider_compliance_and_wsl', 'Provider Compliance Gate (POL-01..10) & Antigravity WSL2 Multi-Account Isolation', ['core/provider_compliance_gate.mjs', 'core/antigravity_windows_subsystem_transport.mjs', 'core/worker_supervisor.mjs']],
  ['multi_session_continuity', 'Multi-Session Authority, Delta SSE Persistence, Rollback & Anti-Loop Ledger', ['core/session_authority_manager.mjs', 'core/remediation_attempt_ledger.mjs', 'core/acceptance_evidence_gate.mjs', 'core/rollback_journal.mjs', 'core/three_way_synchronization.mjs', 'models/harness_database.mjs', 'models/harness_engine.mjs', 'models/orchestration/orchestration_runtime.mjs', 'models/orchestration/chat_message_deltas.mjs', 'models/orchestration/chat_stream_runner.mjs', 'models/workspace/diff_rollback_service.mjs']],
  ['remote_access_and_http', 'HTTP Controller, Static Frontend Distribution & Remote Web Access (TLS + Token Lifecycle)', ['controllers/hypertext_transfer_protocol_controller.mjs', 'controllers/frontend_distribution.mjs', 'controllers/remote_access.mjs', 'core/startup_doctor.mjs']],
];
const LEGACY_MVC_MODULES = ['controllers/browser/workspace_controller.js', 'controllers/browser/chat_controller.js', 'views/workspace_view.js', 'views/panels.js', 'views/harness_application.js', 'views/format_display.js'];

/** Tiện ích băm SHA-256, kiểm chuỗi chặt, chuẩn hóa đường dẫn, sắp xếp duy nhất và tạo lỗi miền chuẩn. */
const hashFileContent = (absoluteFilePath) => createHash('sha256').update(fileSystem.readFileSync(absoluteFilePath)).digest('hex');
const hashNormalizedText = (text) => createHash('sha256').update(String(text ?? '').replace(/\r\n/gu, '\n'), 'utf8').digest('hex');
const readStrictString = (value) => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : null);
const escapeRegularExpression = (text) => String(text ?? '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const normalizeRelativePath = (rawPath) => String(rawPath ?? '').trim().replace(/\\/gu, '/').replace(/^\.\//u, '');
const sortUnique = (iterable) => Array.from(new Set(iterable)).sort((left, right) => left.localeCompare(right));
const selectFirstArray = (...candidates) => candidates.find((candidate) => Array.isArray(candidate)) ?? [];
const resolveHopLimit = (options) => (Number.isInteger(options?.hops) && options.hops >= 0 ? options.hops : (Number.isInteger(options?.maximumHops) && options.maximumHops >= 0 ? options.maximumHops : 3));
const hasBusinessGraphContext = (repositoryRoot) => fileSystem.existsSync(filePath.join(repositoryRoot, BUSINESS_SPECIFICATION_RELATIVE_PATH)) || fileSystem.existsSync(filePath.join(repositoryRoot, 'docs', 'owner-log'));
const createDomainError = (errorCode, message, details = []) => Object.assign(new Error(message), { code: errorCode, errors: details });

/** Xác minh báo cáo Gate 7 độc lập: realpath, header run_research, dấu vết launch/<uuid>.json, verdict PASS và đủ AC/REQ/domain. */
function isValidGate7AuditEvidence(repositoryRoot, rawAuditPath, planSha256, semanticAuditTriggers) {
  const auditPathText = readStrictString(rawAuditPath);
  const expectedPlanHash = readStrictString(planSha256)?.toLowerCase();
  if (!auditPathText || !expectedPlanHash || !SHA256_HEX_PATTERN.test(expectedPlanHash) || !Array.isArray(semanticAuditTriggers) || semanticAuditTriggers.length === 0) return false;
  let realRepositoryRoot = '';
  let realAuditFilePath = '';
  let auditContent = '';
  try {
    realRepositoryRoot = fileSystem.realpathSync(filePath.resolve(repositoryRoot));
    realAuditFilePath = fileSystem.realpathSync(filePath.isAbsolute(auditPathText) ? auditPathText : filePath.resolve(realRepositoryRoot, normalizeRelativePath(auditPathText)));
    const normalizedRelativePath = fileSystem.statSync(realAuditFilePath).isFile() ? normalizeRelativePath(filePath.relative(realRepositoryRoot, realAuditFilePath)) : '';
    if (!normalizedRelativePath || normalizedRelativePath === '..' || normalizedRelativePath.startsWith('../') || filePath.isAbsolute(normalizedRelativePath) || (!normalizedRelativePath.startsWith('docs/reviews/') && !normalizedRelativePath.startsWith('docs/research/'))) return false;
    auditContent = fileSystem.readFileSync(realAuditFilePath, 'utf8').replace(/\r\n/gu, '\n');
  } catch { return false; }
  const headerMatch = /^<!--\s*([^>]+?)\s*-->/u.exec(auditContent);
  const headerText = headerMatch?.[1] ?? '';
  const conversationMatch = /\bconversation:\s*([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\b/iu.exec(headerText);
  const headerPlanHashMatch = /\bplan_sha256:\s*([a-f0-9]{64})(?![a-f0-9])/iu.exec(headerText);
  if (!headerMatch || !/\bmodel:[ \t]*[^\s|]+/iu.test(headerText) || !conversationMatch || !/\bread_only_verified:\s*true\b/iu.test(headerText) || !headerPlanHashMatch || headerPlanHashMatch[1].toLowerCase() !== expectedPlanHash) return false;
  const reportBody = auditContent.slice(headerMatch[0].length).trim();
  const hasExactIdentifier = (identifier) => new RegExp(`(?<![A-Za-z0-9_-])${escapeRegularExpression(identifier)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`, 'iu').test(reportBody);
  if (!GATE_SEVEN_VERDICT_PATTERN.test(reportBody) || !new RegExp(`(?<![a-f0-9])${escapeRegularExpression(expectedPlanHash)}(?![a-f0-9])`, 'iu').test(reportBody) || !semanticAuditTriggers.every((trigger) => hasExactIdentifier(trigger.acId) && (trigger.reqIds ?? []).every(hasExactIdentifier) && (trigger.domains ?? []).every(hasExactIdentifier))) return false;
  const conversationIdentifier = conversationMatch[1].toLowerCase();
  const validReportHashes = new Set([hashNormalizedText(reportBody), hashNormalizedText(`${reportBody}\n`), hashNormalizedText(auditContent), hashFileContent(realAuditFilePath)]);
  return collectMatchingFiles(realRepositoryRoot, 'agents/branches/.control/launch', /\.json$/u).filter((relativeTracePath) => filePath.basename(relativeTracePath).toLowerCase() === `${conversationIdentifier}.json`).some((relativeTracePath) => {
    try {
      const traceRecord = JSON.parse(fileSystem.readFileSync(filePath.join(realRepositoryRoot, relativeTracePath), 'utf8'));
      const traceIdentifier = (readStrictString(traceRecord?.threadId) ?? readStrictString(traceRecord?.conversationId) ?? '').toLowerCase();
      const isWritableSandbox = typeof traceRecord?.sandbox === 'string' && /(?:write|full-access)/iu.test(traceRecord.sandbox);
      if (!traceRecord || typeof traceRecord !== 'object' || Array.isArray(traceRecord) || traceRecord.status !== 'COMPLETED' || isWritableSandbox || traceRecord.readOnlyVerified === false || !(traceRecord.sandbox === 'read-only' || traceRecord.readOnlyVerified === true) || traceIdentifier !== conversationIdentifier) return false;
      const rawFinalHash = traceRecord.finalSha256;
      return typeof rawFinalHash === 'string' && rawFinalHash.length === 64 && SHA256_HEX_PATTERN.test(rawFinalHash) && validReportHashes.has(rawFinalHash.toLowerCase());
    } catch { return false; }
  });
}

/** Thêm cạnh vào bản đồ kề và duyệt BFS theo giới hạn hop. */
const addGraphEdge = (adjacencyMap, sourceNode, targetNode) => (adjacencyMap.has(sourceNode) ? adjacencyMap.get(sourceNode) : adjacencyMap.set(sourceNode, new Set()).get(sourceNode)).add(targetNode);
function runBreadthFirstSearch(seedItems, adjacencyMap, maximumHops, allowedSet = null) {
  const visited = new Set(seedItems);
  const queue = Array.from(visited, (item) => ({ item, depth: 0 }));
  while (queue.length > 0) {
    const currentItem = queue.shift();
    if (currentItem.depth >= maximumHops) continue;
    for (const neighbor of adjacencyMap.get(currentItem.item) ?? []) {
      if (!visited.has(neighbor) && (!allowedSet || allowedSet.has(neighbor))) { visited.add(neighbor); queue.push({ item: neighbor, depth: currentItem.depth + 1 }); }
    }
  }
  return visited;
}

/** Đệ quy thu thập tệp khớp mẫu theo thứ tự từ điển ổn định và phân tầng module. */
function collectMatchingFiles(rootDirectory, relativeDirectory, extensionPattern) {
  const startDirectory = filePath.join(rootDirectory, relativeDirectory);
  if (!fileSystem.existsSync(startDirectory)) return [];
  const collected = [];
  for (const stack = [startDirectory]; stack.length > 0;) {
    const currentDirectory = stack.pop();
    for (const entry of fileSystem.readdirSync(currentDirectory, { withFileTypes: true })) {
      const entryAbsolutePath = filePath.join(currentDirectory, entry.name);
      if (entry.isDirectory()) { if (!IGNORED_DIRECTORY_NAMES.has(entry.name)) stack.push(entryAbsolutePath); }
      else if (entry.isFile() && extensionPattern.test(entry.name)) collected.push(normalizeRelativePath(filePath.relative(rootDirectory, entryAbsolutePath)));
    }
  }
  return collected.sort((left, right) => left.localeCompare(right));
}
function classifyModuleLayer(relativeFilePath) {
  if (relativeFilePath.startsWith('Tools/AgentHarness/frontend/src/')) return 'frontend';
  for (const [marker, layerName] of [['/core/', 'core'], ['/models/', 'model'], ['/controllers/', 'controller'], ['/views/', 'view']]) if (relativeFilePath.includes(marker)) return layerName;
  return relativeFilePath.startsWith('Tools/AIControlPlane/') ? 'control_plane' : 'entrypoint';
}

/** Đọc toàn bộ mục `### OL-...` từ `docs/owner-log/*.md` để đối chiếu thẩm quyền. */
function loadOwnerLogEntries(repositoryRoot) {
  const entriesByIdentifier = new Map();
  for (const relativeLogPath of collectMatchingFiles(repositoryRoot, 'docs/owner-log', /\.md$/u)) {
    const content = fileSystem.readFileSync(filePath.join(repositoryRoot, relativeLogPath), 'utf8').replace(/\r\n/gu, '\n');
    for (const section of content.split(/(?=^### OL-[A-Za-z0-9-]+\b)/gmu)) {
      const headerMatch = /^### (OL-[A-Za-z0-9-]+)\b[^\n]*\n([\s\S]*)$/u.exec(section);
      if (!headerMatch) continue;
      const bodyText = headerMatch[2];
      const kindMatch = /^-\s*\*\*Loại:\*\*\s*`?([A-Z_]+)`?/mu.exec(bodyText);
      entriesByIdentifier.set(headerMatch[1], { ownerLogIdentifier: headerMatch[1], sourcePath: relativeLogPath, decisionKind: kindMatch ? kindMatch[1].trim().toUpperCase() : null, bodyText, strippedBody: bodyText.replace(/^\s*>\s?/gmu, '') });
    }
  }
  return entriesByIdentifier;
}

/** Trích chỉ mục bài học tổng quát từ bảng Part 2 của `.agents/rules/error-ledger.md`. */
function extractLessonIndex(repositoryRoot) {
  const errorLedgerPath = filePath.join(repositoryRoot, '.agents', 'rules', 'error-ledger.md');
  if (!fileSystem.existsSync(errorLedgerPath)) return [];
  const lessons = [];
  let inPartTwo = false;
  for (const line of fileSystem.readFileSync(errorLedgerPath, 'utf8').replace(/\r\n/gu, '\n').split('\n')) {
    if (line.startsWith('## Part 2')) { inPartTwo = true; continue; }
    if (inPartTwo && line.startsWith('## Part 3')) break;
    if (!inPartTwo || !line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 5 || cells[0].startsWith('Ngày') || /^[-:\s]+$/u.test(cells[0])) continue;
    const keywords = sortUnique((`${cells[1]} ${cells[2]} ${cells[3]}`.match(/[A-Za-z0-9_.-]{4,}/gu) ?? []).map((item) => item.toLowerCase())).slice(0, 20);
    lessons.push({ lessonId: `EL-${String(lessons.length + 1).padStart(3, '0')}`, recordedAt: cells[0], symptom: cells[1], rootCause: cells[2], prevention: cells[3], verification: cells[4], keywords });
  }
  return lessons;
}

/** Đọc và phân tích khối `json business-requirements` trong `BUSINESS_SPECIFICATION.md`. */
function parseBusinessSpecification(repositoryRoot) {
  const specificationPath = filePath.join(repositoryRoot, BUSINESS_SPECIFICATION_RELATIVE_PATH);
  if (!fileSystem.existsSync(specificationPath)) return null;
  const rawContent = fileSystem.readFileSync(specificationPath, 'utf8').replace(/\r\n/gu, '\n');
  const fencedMatch = /```json\s+business-requirements\s*\n([\s\S]*?)\n```/u.exec(rawContent);
  if (!fencedMatch) throw createDomainError('ERR_BUSINESS_GRAPH_DRIFT', 'Thiếu khối fenced `json business-requirements` trong BUSINESS_SPECIFICATION.md.');
  let parsedSpecification;
  try { parsedSpecification = JSON.parse(fencedMatch[1]); }
  catch (caughtError) { throw createDomainError('ERR_BUSINESS_GRAPH_DRIFT', `Lỗi cú pháp JSON trong business-requirements: ${caughtError.message}`); }
  const sortedNodes = [...selectFirstArray(parsedSpecification.requirements, parsedSpecification.nodes)].sort((left, right) => String(left.reqId).localeCompare(String(right.reqId)));
  const edges = [];
  for (const requirementNode of sortedNodes) {
    const relations = requirementNode.relations ?? {};
    for (const targetIdentifier of relations.dependsOn ?? []) edges.push({ from: requirementNode.reqId, to: targetIdentifier, kind: 'depends_on' });
    for (const targetIdentifier of relations.constrains ?? []) edges.push({ from: requirementNode.reqId, to: targetIdentifier, kind: 'constrains' });
    for (const contractName of relations.sharedContracts ?? []) edges.push({ from: requirementNode.reqId, to: `contract:${contractName}`, kind: 'shared_contract' });
    if (requirementNode.supersededBy) edges.push({ from: requirementNode.reqId, to: requirementNode.supersededBy, kind: 'superseded_by' });
  }
  edges.sort((left, right) => `${left.from}|${left.kind}|${left.to}`.localeCompare(`${right.from}|${right.kind}|${right.to}`));
  return { schemaVersion: 1, contractRevision: parsedSpecification.contractRevision ?? 'v1', specPath: BUSINESS_SPECIFICATION_RELATIVE_PATH, specSha256: hashNormalizedText(rawContent), vcsKind: parsedSpecification.vcsKind ?? 'git', projectProfile: parsedSpecification.projectProfile ?? 'multi-agents-harness', workflows: parsedSpecification.workflows ?? {}, sourceInventory: selectFirstArray(parsedSpecification.sourceInventory), lessonIndex: extractLessonIndex(repositoryRoot), nodeCount: sortedNodes.length, edgeCount: edges.length, nodes: sortedNodes, edges };
}

/** Trích lời thoại gốc Owner (loại tiêu đề/metadata) và kiểm lệnh mở đúng mốc tương lai không bị phủ định/hoãn. */
function extractOwnerQuoteText(ownerLogEntry) {
  const lines = String(ownerLogEntry?.bodyText ?? '').split('\n');
  const quotedLines = lines.filter((line) => /^\s*>/u.test(line)).map((line) => line.replace(/^\s*>\s?/u, '').trimEnd());
  if (quotedLines.some(Boolean)) return quotedLines.join('\n').trim();
  return String(ownerLogEntry?.strippedBody ?? '').split('\n').filter((line) => !/^\s*(?:-\s*\*\*[^*]+\*\*|#{1,6}\s+)/u.test(line)).map((line) => line.trim()).filter(Boolean).join('\n');
}
function extractFutureMilestoneTargets(requirementNode) {
  const targetPatterns = requirementNode?.reqId ? [new RegExp(`(?<![A-Z0-9-])${escapeRegularExpression(requirementNode.reqId)}(?![A-Z0-9-])`, 'iu')] : [];
  let cleanedTitle = String(requirementNode?.title ?? '');
  if (requirementNode?.scheduledAfter) cleanedTitle = cleanedTitle.replace(new RegExp(`(?<![A-Z0-9._-])${escapeRegularExpression(requirementNode.scheduledAfter)}(?![A-Z0-9._-])`, 'giu'), ' ');
  cleanedTitle = cleanedTitle.replace(/\b(?:master\s+plan|phase\s+0|multi[- ]agents[- ]harness|harness)\b/giu, ' ').replace(/(?<![\p{L}\p{N}_])sau\s+(?:(?:mốc|chặng|phase|stage|wave|khi)\s+)?[A-Za-z0-9._-]+/giu, ' ').replace(/(?<![\p{L}\p{N}_])sau\s+(?:mốc|chặng|phase|stage|wave)\b/giu, ' ');
  const candidatePhrases = new Set([...Array.from(cleanedTitle.matchAll(/(?<![\p{L}\p{N}_])(?:chặng|stage|phase|wave|milestone|mốc|slice|sprint|giai\s+đoạn|đồ\s+án)\s+(?=[a-z0-9._-]*\d)[a-z0-9]+(?:[._-][a-z0-9]+)*(?![\p{L}\p{N}_-]|\.\d)/giu), (match) => match[0]), ...Array.from(cleanedTitle.matchAll(/\b[A-Z]\d+[-–][A-Z]\d+\b/gu), (match) => match[0]), ...Array.from(cleanedTitle.matchAll(/\b[A-Z][a-zA-Z0-9]+(?:\s+[A-Z][a-zA-Z0-9]+)+\b/gu), (match) => match[0]), ...cleanedTitle.split(/[:;|]/u).flatMap((part) => part.split(/\s+(?:và|and)\s+/iu)).map((part) => part.replace(/\s+/gu, ' ').trim()).filter((part) => part.length >= 8 && part.split(' ').length >= 2)]);
  for (const rawPhrase of candidatePhrases) {
    const normalizedPhrase = rawPhrase.replace(/\s+/gu, ' ').trim();
    if (!normalizedPhrase || GENERIC_FUTURE_PHRASES.has(normalizedPhrase.toLowerCase())) continue;
    const stageAliasMatch = /^(?:chặng|stage|giai\s+đoạn)\s+(.+)$/iu.exec(normalizedPhrase);
    const bodyPattern = stageAliasMatch ? `(?:chặng|stage|giai\\s+đoạn)\\s+${escapeRegularExpression(stageAliasMatch[1]).replace(/ +/gu, '\\s+')}` : escapeRegularExpression(normalizedPhrase).replace(/[-–]/gu, '[-–]').replace(/ +/gu, '\\s+');
    targetPatterns.push(new RegExp(`(?<![\\p{L}\\p{N}_-])${bodyPattern}(?![\\p{L}\\p{N}_-]|\\.\\d)`, 'iu'));
  }
  return targetPatterns;
}
function hasValidFuturePhaseOpeningAuthority(text, requirementNode) {
  const normalizedText = String(text ?? '').replace(/\r\n/gu, '\n').trim();
  const targetPatterns = normalizedText ? extractFutureMilestoneTargets(requirementNode) : [];
  return targetPatterns.length > 0 && normalizedText.split(FUTURE_CLAUSE_SPLIT_PATTERN).some((rawClause) => {
    const clause = rawClause.trim();
    if (!clause || !FUTURE_OPENING_ACTION_PATTERN.test(clause) || FUTURE_NEGATION_OR_DEFER_PATTERN.test(clause) || !targetPatterns.some((pattern) => pattern.test(clause))) return false;
    return !clause.includes(',') || !FUTURE_CONTEXT_PREFIX_PATTERN.test(clause) || clause.split(',').some((segment) => FUTURE_OPENING_ACTION_PATTERN.test(segment) && targetPatterns.some((pattern) => pattern.test(segment)));
  });
}

/** Kiểm tra bằng chứng thẩm quyền `authorityEvidence` với sổ lời Owner và ngữ cảnh yêu cầu. */
function checkAuthorityEvidence(ownerLogEntries, requirementNode, evidence, explicitOwnerLogIdentifier, isFutureOpening = false) {
  const findings = [];
  const requirementIdentifier = requirementNode ? requirementNode.reqId : 'UNKNOWN_REQ';
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return [{ code: 'ERR_INVALID_OL_AUTHORITY', reqId: requirementIdentifier, message: `Mục (${requirementIdentifier}) thiếu authorityEvidence hợp lệ.` }];
  const ownerLogIdentifier = readStrictString(evidence.olId) ?? '';
  const ownerLogEntry = ownerLogEntries.get(ownerLogIdentifier);
  if (!ownerLogIdentifier || !ownerLogEntry) return [{ code: 'ERR_INVALID_OL_AUTHORITY', reqId: requirementIdentifier, message: `Mã Owner log không tồn tại: ${ownerLogIdentifier || '(trống)'}.` }];
  if (explicitOwnerLogIdentifier && explicitOwnerLogIdentifier !== ownerLogIdentifier) findings.push({ code: 'ERR_INVALID_OL_AUTHORITY', reqId: requirementIdentifier, message: 'supersedingOlId không khớp authorityEvidence.olId.' });
  const declaredKind = (readStrictString(evidence.decisionKind) ?? '').toUpperCase();
  if (!VALID_AUTHORITY_DECISION_KINDS.has(declaredKind) || !VALID_AUTHORITY_DECISION_KINDS.has(ownerLogEntry.decisionKind) || declaredKind !== ownerLogEntry.decisionKind) return [...findings, { code: 'ERR_INVALID_OL_AUTHORITY', reqId: requirementIdentifier, message: `Loại quyết định không hợp lệ cho ${ownerLogIdentifier}: ${declaredKind} != ${ownerLogEntry.decisionKind}.` }];
  const normalizedExcerpt = (readStrictString(evidence.verbatimExcerpt) ?? '').replace(/\r\n/gu, '\n');
  const declaredSha256 = (readStrictString(evidence.excerptSha256) ?? '').toLowerCase();
  const quoteText = extractOwnerQuoteText(ownerLogEntry);
  const excerptExistsInEntry = normalizedExcerpt.length > 0 && (isFutureOpening ? (quoteText.includes(normalizedExcerpt) || quoteText.replace(/\n+/gu, '\n').includes(normalizedExcerpt.replace(/\n+/gu, '\n'))) : (ownerLogEntry.bodyText.includes(normalizedExcerpt) || ownerLogEntry.strippedBody.includes(normalizedExcerpt)));
  if (!SHA256_HEX_PATTERN.test(declaredSha256) || declaredSha256 !== hashNormalizedText(normalizedExcerpt) || !excerptExistsInEntry) return [...findings, { code: 'ERR_INVALID_OL_AUTHORITY', reqId: requirementIdentifier, message: `Trích đoạn hoặc excerptSha256 không khớp mục ${ownerLogIdentifier}.` }];
  const loweredExcerpt = normalizedExcerpt.toLowerCase();
  const dispositionVerb = (readStrictString(evidence.dispositionVerb) ?? '').toLowerCase();
  const allowedVerbs = isFutureOpening ? OPENING_DISPOSITION_VERBS : VALID_DISPOSITION_VERBS;
  if (!dispositionVerb || !allowedVerbs.some((candidateVerb) => dispositionVerb.includes(candidateVerb)) || !loweredExcerpt.includes(dispositionVerb)) findings.push({ code: 'ERR_SEMANTIC_AUTHORITY_MISMATCH', reqId: requirementIdentifier, message: `Động từ xử lý '${evidence.dispositionVerb ?? ''}' không khớp trích đoạn ${ownerLogIdentifier}.` });
  const rawTargetKeywords = Array.isArray(evidence.targetKeywords) ? evidence.targetKeywords : [];
  const targetKeywords = rawTargetKeywords.map(readStrictString).filter((item) => item && item.length >= 2);
  if (rawTargetKeywords.length === 0 || targetKeywords.length !== rawTargetKeywords.length || targetKeywords.some((keyword) => !loweredExcerpt.includes(keyword.toLowerCase()))) findings.push({ code: 'ERR_SEMANTIC_AUTHORITY_MISMATCH', reqId: requirementIdentifier, message: `targetKeywords thiếu hoặc vắng trong trích đoạn ${ownerLogIdentifier}.` });
  if (requirementNode && targetKeywords.length > 0 && !isFutureOpening) {
    const requirementContext = [requirementNode.reqId, requirementNode.title, requirementNode.summary, requirementNode.domain, requirementNode.planRef, ...(requirementNode.designConstraintsToPreserve ?? [])].join(' ').toLowerCase();
    if (!targetKeywords.some((keyword) => requirementContext.includes(keyword.toLowerCase()))) findings.push({ code: 'ERR_SEMANTIC_AUTHORITY_MISMATCH', reqId: requirementIdentifier, message: `Trích đoạn ${ownerLogIdentifier} không khớp đối tượng nghiệp vụ của ${requirementIdentifier}.` });
  }
  if (isFutureOpening && (!hasValidFuturePhaseOpeningAuthority(normalizedExcerpt, requirementNode) || !hasValidFuturePhaseOpeningAuthority(quoteText, requirementNode))) findings.push({ code: 'ERR_FUTURE_SCOPE_CREEP', reqId: requirementIdentifier, message: `Trích đoạn ${ownerLogIdentifier} không cho phép mở đúng mốc tương lai của ${requirementIdentifier}.` });
  return findings;
}

/** Kiểm chu trình trên cạnh `relations.dependsOn` bằng DFS ba màu. */
function detectRequirementDependencyCycles(requirementNodes) {
  const adjacency = new Map(requirementNodes.map((node) => [node.reqId, node.relations?.dependsOn ?? []]));
  const visitState = new Map();
  const activeStack = [];
  const cycleFindings = [];
  const visitNode = (nodeIdentifier) => {
    visitState.set(nodeIdentifier, 1);
    activeStack.push(nodeIdentifier);
    for (const dependencyIdentifier of adjacency.get(nodeIdentifier) ?? []) {
      const targetState = visitState.get(dependencyIdentifier) ?? 0;
      if (targetState === 1) cycleFindings.push({ code: 'ERR_DEPENDENCY_CYCLE_DETECTED', reqId: nodeIdentifier, message: `Chu trình phụ thuộc: ${[...activeStack.slice(activeStack.indexOf(dependencyIdentifier)), dependencyIdentifier].join(' -> ')}` });
      else if (targetState === 0 && adjacency.has(dependencyIdentifier)) visitNode(dependencyIdentifier);
    }
    activeStack.pop();
    visitState.set(nodeIdentifier, 2);
  };
  for (const requirementNode of requirementNodes) if ((visitState.get(requirementNode.reqId) ?? 0) === 0) visitNode(requirementNode.reqId);
  return cycleFindings;
}

/** Kiểm chứng ngữ nghĩa toàn đặc tả nghiệp vụ: OL có thật, authorityEvidence, tệp tồn tại và 0 chu trình. */
export function validateBusinessSpecificationSemantics(repositoryRoot, specificationData = null) {
  const resolvedSpecification = specificationData ?? parseBusinessSpecification(repositoryRoot);
  if (!resolvedSpecification) throw createDomainError('ERR_BUSINESS_GRAPH_DRIFT', 'Không tìm thấy docs/architecture/BUSINESS_SPECIFICATION.md.');
  const requirementNodes = selectFirstArray(resolvedSpecification.nodes, resolvedSpecification.requirements);
  const ownerLogEntries = loadOwnerLogEntries(repositoryRoot);
  const findings = [];
  for (const requirementNode of requirementNodes) {
    for (const ownerLogIdentifier of [...(requirementNode.decisionRefs ?? []), ...(requirementNode.supersedingOlId ? [requirementNode.supersedingOlId] : [])]) {
      if (!ownerLogEntries.has(ownerLogIdentifier)) findings.push({ code: 'ERR_INVALID_OL_AUTHORITY', reqId: requirementNode.reqId, message: `Mã OL không tồn tại: ${ownerLogIdentifier}.` });
    }
    if (requirementNode.lifecycleStatus === 'DEFERRED' || requirementNode.lifecycleStatus === 'SUPERSEDED') findings.push(...checkAuthorityEvidence(ownerLogEntries, requirementNode, requirementNode.authorityEvidence, requirementNode.supersedingOlId));
    for (const relativeReferencePath of [...(requirementNode.codeRefs ?? []), ...(requirementNode.testRefs ?? [])]) {
      const normalizedReference = normalizeRelativePath(relativeReferencePath);
      if (!fileSystem.existsSync(filePath.join(repositoryRoot, normalizedReference))) findings.push({ code: 'ERR_INVALID_CODE_OR_TEST_REF', reqId: requirementNode.reqId, message: `Không tìm thấy tệp tham chiếu: ${normalizedReference}.` });
    }
  }
  findings.push(...detectRequirementDependencyCycles(requirementNodes));
  if (findings.length > 0) throw createDomainError(findings[0].code, findings[0].message, findings);
  return { ok: true, errors: [], verifiedRequirementCount: requirementNodes.length, verifiedOwnerLogCount: ownerLogEntries.size };
}

/** Kiểm bất biến đa dự án cho Unity Dedicated Server (`.meta` đi kèm) và Plastic SCM (cấm `.git`). */
export function verifyProjectProfileInvariants(projectRoot, profileConfiguration = {}) {
  const vcsKind = profileConfiguration.vcsKind ?? null;
  const projectProfile = profileConfiguration.projectProfile ?? null;
  const violations = [];
  if (vcsKind === 'plastic' && fileSystem.existsSync(filePath.join(projectRoot, '.git'))) violations.push({ code: 'ERR_PLASTIC_VCS_VIOLATION', path: '.git', message: 'Kho vcsKind="plastic" phát hiện .git trái phép.' });
  if (typeof projectProfile === 'string' && projectProfile.toLowerCase().startsWith('unity')) {
    for (const assetRelativePath of collectMatchingFiles(projectRoot, '.', UNITY_ASSET_EXTENSION_PATTERN)) {
      const expectedMetadataRelativePath = `${assetRelativePath}.meta`;
      if (!fileSystem.existsSync(filePath.join(projectRoot, expectedMetadataRelativePath))) violations.push({ code: 'ERR_UNITY_MISSING_META_FILE', path: assetRelativePath, expectedMetaPath: expectedMetadataRelativePath, message: `Thiếu tệp .meta cho tài sản Unity: ${assetRelativePath}.` });
    }
  }
  return { ok: violations.length === 0, errorCode: violations[0]?.code ?? null, vcsKind, projectProfile, violations };
}

/** Sinh toàn bộ dữ liệu cho code-graph, domain-graph, source-catalog và business-graph từ cây mã thật. */
export function buildArchitectureGraphData(repositoryRoot) {
  const moduleFiles = [['Tools/AgentHarness/src', /\.(?:mjs|js)$/u], ['Tools/AgentHarness/frontend/src', /\.(?:ts|tsx)$/u], ['Tools/AIControlPlane', /\.(?:mjs|js)$/u]].flatMap(([relativeDirectory, extensionPattern]) => collectMatchingFiles(repositoryRoot, relativeDirectory, extensionPattern)).sort((left, right) => left.localeCompare(right));
  const codeNodes = [];
  const codeEdges = [];
  for (const relativeFilePath of moduleFiles) {
    const absoluteFilePath = filePath.join(repositoryRoot, relativeFilePath);
    const content = fileSystem.readFileSync(absoluteFilePath, 'utf8');
    codeNodes.push({ id: relativeFilePath, layer: classifyModuleLayer(relativeFilePath), lineCount: content.split(/\r?\n/u).length, sha256: hashFileContent(absoluteFilePath) });
    STATIC_IMPORT_PATTERN.lastIndex = 0;
    for (let match = STATIC_IMPORT_PATTERN.exec(content); match !== null; match = STATIC_IMPORT_PATTERN.exec(content)) {
      if (match[1].startsWith('.')) codeEdges.push({ from: relativeFilePath, to: normalizeRelativePath(filePath.relative(repositoryRoot, filePath.resolve(filePath.dirname(absoluteFilePath), match[1]))), kind: 'esm_import' });
    }
  }
  const mapCatalogEntries = (files) => files.map((relativePath) => ({ path: relativePath, sha256: hashFileContent(filePath.join(repositoryRoot, relativePath)) }));
  const businessGraph = fileSystem.existsSync(filePath.join(repositoryRoot, BUSINESS_SPECIFICATION_RELATIVE_PATH)) ? parseBusinessSpecification(repositoryRoot) : null;
  return {
    codeGraph: { schemaVersion: 1, nodeCount: codeNodes.length, edgeCount: codeEdges.length, nodes: codeNodes, edges: codeEdges },
    domainGraph: { schemaVersion: 1, domains: [...STATIC_DOMAIN_MODULES.map(([identifier, title, modules]) => ({ id: identifier, title, modules: modules.map((item) => `${HARNESS_SOURCE_PREFIX}${item}`) })), { id: 'react_desktop_and_mobile_frontend', title: 'Phase 3 React + TypeScript Static Desktop & Mobile Companion Frontend', modules: collectMatchingFiles(repositoryRoot, 'Tools/AgentHarness/frontend/src', /\.(?:ts|tsx)$/u) }, { id: 'legacy_browser_mvc_views', title: 'Legacy Browser MVC Controllers & Views (Compatibility Layer)', modules: LEGACY_MVC_MODULES.map((item) => `${HARNESS_SOURCE_PREFIX}${item}`) }, { id: 'ai_control_plane_gates', title: 'AI Control Plane Scanners, Evidence Gate & Architecture Graph Maintainer', modules: collectMatchingFiles(repositoryRoot, 'Tools/AIControlPlane', /\.mjs$/u) }] },
    sourceCatalog: { schemaVersion: 1, rules: mapCatalogEntries(collectMatchingFiles(repositoryRoot, '.agents/rules', /\.md$/u)), skills: mapCatalogEntries(collectMatchingFiles(repositoryRoot, '.agents/skills', /SKILL\.md$/u)), configurations: mapCatalogEntries(collectMatchingFiles(repositoryRoot, '.agents/config', /\.json$/u)), wslHelpers: mapCatalogEntries(collectMatchingFiles(repositoryRoot, 'Tools/AgentHarness/scripts/wsl', /\.(?:sh|py)$/u)) }, businessGraph };
}

/** Ghi 3 tệp kỹ thuật (và `business-graph.json` khi có đặc tả nghiệp vụ) vào `docs/architecture/`. */
export function writeArchitectureGraphArtifacts(repositoryRoot) {
  const outputDirectory = filePath.join(repositoryRoot, 'docs', 'architecture');
  fileSystem.mkdirSync(outputDirectory, { recursive: true });
  const graphData = buildArchitectureGraphData(repositoryRoot);
  const artifactsToWrite = graphData.businessGraph ? [...TECHNICAL_ARTIFACT_FILES, ['business-graph.json', 'businessGraph']] : [...TECHNICAL_ARTIFACT_FILES];
  for (const [artifactName, dataKey] of artifactsToWrite) fileSystem.writeFileSync(filePath.join(outputDirectory, artifactName), `${JSON.stringify(graphData[dataKey], null, 2)}\n`, 'utf8');
  return { codeGraphPath: filePath.join(outputDirectory, 'code-graph.json'), domainGraphPath: filePath.join(outputDirectory, 'domain-graph.json'), sourceCatalogPath: filePath.join(outputDirectory, 'source-catalog.json'), ...(graphData.businessGraph ? { businessGraphPath: filePath.join(outputDirectory, 'business-graph.json'), businessGraphSha256: hashNormalizedText(`${JSON.stringify(graphData.businessGraph, null, 2)}\n`) } : {}), summary: { nodes: graphData.codeGraph.nodeCount, edges: graphData.codeGraph.edgeCount, ...(graphData.businessGraph ? { businessNodes: graphData.businessGraph.nodeCount } : {}) } };
}

/** Đối soát không ghi giữa `docs/architecture/*.json` trên đĩa với mã nguồn và đặc tả nghiệp vụ hiện hành. */
export function verifyArchitectureGraphArtifacts(repositoryRoot) {
  const outputDirectory = filePath.join(repositoryRoot, 'docs', 'architecture');
  const includeBusinessGraph = hasBusinessGraphContext(repositoryRoot);
  const graphData = buildArchitectureGraphData(repositoryRoot);
  const driftedArtifacts = [];
  for (const [artifactName, dataKey] of (includeBusinessGraph ? [...TECHNICAL_ARTIFACT_FILES, ['business-graph.json', 'businessGraph']] : [...TECHNICAL_ARTIFACT_FILES])) {
    const artifactPath = filePath.join(outputDirectory, artifactName);
    if (!graphData[dataKey] || !fileSystem.existsSync(artifactPath)) driftedArtifacts.push({ artifact: `docs/architecture/${artifactName}`, status: 'MISSING' });
    else if (fileSystem.readFileSync(artifactPath, 'utf8').replace(/\r\n/gu, '\n') !== `${JSON.stringify(graphData[dataKey], null, 2)}\n`) driftedArtifacts.push({ artifact: `docs/architecture/${artifactName}`, status: 'STALE' });
  }
  const semanticErrors = [];
  if (includeBusinessGraph && graphData.businessGraph) {
    try { validateBusinessSpecificationSemantics(repositoryRoot, graphData.businessGraph); }
    catch (caughtError) { semanticErrors.push(...(Array.isArray(caughtError.errors) && caughtError.errors.length > 0 ? caughtError.errors : [{ code: caughtError.code ?? 'ERR_BUSINESS_GRAPH_DRIFT', message: caughtError.message }])); }
  }
  const errorCode = semanticErrors[0]?.code ?? (driftedArtifacts.length > 0 ? 'ERR_BUSINESS_GRAPH_DRIFT' : null);
  return { ok: driftedArtifacts.length === 0 && semanticErrors.length === 0, errorCode, driftedArtifacts, semanticErrors, summary: { nodes: graphData.codeGraph.nodeCount, edges: graphData.codeGraph.edgeCount, ...(graphData.businessGraph ? { businessNodes: graphData.businessGraph.nodeCount } : {}) } };
}

/** Đọc 3 đồ thị phục vụ phân tích tác động (ưu tiên bản trên đĩa để đồng bộ SHA-256). */
function loadGraphsForAnalysis(repositoryRoot) {
  const architectureDirectory = filePath.join(repositoryRoot, 'docs', 'architecture');
  let fallbackGraphData = null;
  const readFallback = () => (fallbackGraphData ??= buildArchitectureGraphData(repositoryRoot));
  const readOrFallback = (fileName, dataKey) => (fileSystem.existsSync(filePath.join(architectureDirectory, fileName)) ? JSON.parse(fileSystem.readFileSync(filePath.join(architectureDirectory, fileName), 'utf8')) : readFallback()[dataKey]);
  const businessGraphPath = filePath.join(architectureDirectory, 'business-graph.json');
  const rawBusinessText = fileSystem.existsSync(businessGraphPath) ? fileSystem.readFileSync(businessGraphPath, 'utf8').replace(/\r\n/gu, '\n') : null;
  const businessGraph = rawBusinessText ? JSON.parse(rawBusinessText) : readFallback().businessGraph;
  const businessGraphSha256 = rawBusinessText ? hashNormalizedText(rawBusinessText) : (businessGraph ? hashNormalizedText(`${JSON.stringify(businessGraph, null, 2)}\n`) : null);
  return { codeGraph: readOrFallback('code-graph.json', 'codeGraph'), domainGraph: readOrFallback('domain-graph.json', 'domainGraph'), businessGraph, businessGraphSha256 };
}

/** Duyệt BFS đa hop trên code-graph, domain-graph và business-graph để xuất Context Manifest. */
export function analyzeArchitectureAndBusinessImpact(repositoryRoot, options = {}) {
  const { codeGraph, domainGraph, businessGraph, businessGraphSha256 } = loadGraphsForAnalysis(repositoryRoot);
  const maximumHops = resolveHopLimit(options);
  const seedFiles = [...selectFirstArray(options.files), ...selectFirstArray(options.plannedFiles)].map(normalizeRelativePath).filter(Boolean);
  const seedDomains = [...selectFirstArray(options.domains), ...selectFirstArray(options.touchedDomains)].map((item) => String(item).trim()).filter(Boolean);
  const seedRequirementIdentifiers = [...selectFirstArray(options.reqs), ...selectFirstArray(options.requirementIdentifiers)].map((item) => String(item).trim()).filter(Boolean);
  const codeNeighbors = new Map();
  const knownCodeIdentifiers = new Set((codeGraph.nodes ?? []).map((node) => node.id));
  const stemToCodePath = new Map(Array.from(knownCodeIdentifiers, (identifier) => [identifier.replace(/\.(?:mjs|js|ts|tsx)$/u, ''), identifier]));
  for (const edge of codeGraph.edges ?? []) {
    const resolvedTarget = knownCodeIdentifiers.has(edge.to) ? edge.to : (stemToCodePath.get(edge.to) ?? edge.to);
    addGraphEdge(codeNeighbors, edge.from, resolvedTarget);
    addGraphEdge(codeNeighbors, resolvedTarget, edge.from);
  }
  const impactedCodeFileSet = runBreadthFirstSearch(seedFiles, codeNeighbors, maximumHops);
  const impactedDomainSet = new Set(seedDomains);
  for (const domainEntry of domainGraph.domains ?? []) {
    const domainModules = new Set((domainEntry.modules ?? []).map(normalizeRelativePath));
    if ([...impactedCodeFileSet].some((file) => domainModules.has(file))) impactedDomainSet.add(domainEntry.id);
  }
  const businessNodes = businessGraph?.nodes ?? [];
  const requirementByIdentifier = new Map(businessNodes.map((node) => [node.reqId, node]));
  const requirementNeighbors = new Map();
  const contractMembers = new Map();
  for (const requirementNode of businessNodes) {
    const relations = requirementNode.relations ?? {};
    for (const targetIdentifier of [...(relations.dependsOn ?? []), ...(relations.constrains ?? [])]) { addGraphEdge(requirementNeighbors, requirementNode.reqId, targetIdentifier); addGraphEdge(requirementNeighbors, targetIdentifier, requirementNode.reqId); }
    for (const contractName of relations.sharedContracts ?? []) (contractMembers.has(contractName) ? contractMembers.get(contractName) : contractMembers.set(contractName, []).get(contractName)).push(requirementNode.reqId);
  }
  for (const memberIdentifiers of contractMembers.values()) for (const leftIdentifier of memberIdentifiers) for (const rightIdentifier of memberIdentifiers) if (leftIdentifier !== rightIdentifier) addGraphEdge(requirementNeighbors, leftIdentifier, rightIdentifier);
  const initialRequirements = new Set(seedRequirementIdentifiers.filter((identifier) => requirementByIdentifier.has(identifier)));
  for (const requirementNode of businessNodes) {
    const attachedFiles = [...(requirementNode.codeRefs ?? []), ...(requirementNode.testRefs ?? []), ...(requirementNode.siblingPaths ?? []), ...(requirementNode.plannedCodeRefs ?? [])].map(normalizeRelativePath);
    if (attachedFiles.some((file) => impactedCodeFileSet.has(file)) || impactedDomainSet.has(requirementNode.domain)) initialRequirements.add(requirementNode.reqId);
  }
  const sortedRequirementIdentifiers = sortUnique(runBreadthFirstSearch(initialRequirements, requirementNeighbors, maximumHops, new Set(requirementByIdentifier.keys())));
  const impactedReqsActive = [];
  const impactedReqsFutureConstraints = [];
  const impactedReqsSuperseded = [];
  const siblingPathSet = new Set();
  const authorityOwnerLogSet = new Set();
  for (const requirementIdentifier of sortedRequirementIdentifiers) {
    const requirementNode = requirementByIdentifier.get(requirementIdentifier);
    if (!requirementNode) continue;
    if (requirementNode.domain) impactedDomainSet.add(requirementNode.domain);
    for (const siblingPath of requirementNode.siblingPaths ?? []) siblingPathSet.add(normalizeRelativePath(siblingPath));
    for (const ownerLogIdentifier of [...(requirementNode.decisionRefs ?? []), ...(requirementNode.supersedingOlId ? [requirementNode.supersedingOlId] : []), ...(requirementNode.authorityEvidence?.olId ? [requirementNode.authorityEvidence.olId] : [])]) authorityOwnerLogSet.add(ownerLogIdentifier);
    if (requirementNode.lifecycleStatus === 'SUPERSEDED') impactedReqsSuperseded.push(requirementNode.reqId);
    else if (requirementNode.lifecycleStatus === 'ACTIVE' && requirementNode.schedulingStatus === 'FUTURE_PHASE') impactedReqsFutureConstraints.push({ reqId: requirementNode.reqId, title: requirementNode.title, scheduledAfter: requirementNode.scheduledAfter ?? null, designConstraintsToPreserve: requirementNode.designConstraintsToPreserve ?? [] });
    else if (requirementNode.lifecycleStatus === 'ACTIVE' && requirementNode.schedulingStatus === 'CURRENT_PHASE') impactedReqsActive.push(requirementNode.reqId);
  }
  const searchBag = [...impactedCodeFileSet, ...impactedDomainSet, ...sortedRequirementIdentifiers, ...authorityOwnerLogSet].join(' ').toLowerCase();
  const relevantLessonPatterns = (businessGraph?.lessonIndex ?? []).filter((lesson) => (lesson.keywords ?? []).some((keyword) => searchBag.includes(keyword))).map((lesson) => ({ lessonId: lesson.lessonId, recordedAt: lesson.recordedAt, symptom: lesson.symptom, prevention: lesson.prevention, verification: lesson.verification }));
  return { businessGraphSha256, impactedCodeFiles: sortUnique(impactedCodeFileSet), impactedDomains: sortUnique(impactedDomainSet), impactedReqsActive, impactedReqsFutureConstraints, impactedReqsSuperseded, siblingPaths: sortUnique(siblingPathSet), authorityOlIds: sortUnique(authorityOwnerLogSet), relevantLessonPatterns };
}

/** Phân tích khối `json plan-coverage` hoặc bảng Markdown Coverage Matrix trong tệp Plan. */
function parsePlanCoveragePayload(rawContent, absolutePlanPath) {
  const trimmedContent = rawContent.trim();
  if (absolutePlanPath.endsWith('.json') || trimmedContent.startsWith('{')) return JSON.parse(trimmedContent);
  const coverageEntries = []; const planCoverageBlocks = []; const planLines = rawContent.split('\n'); let activeFence = null;
  const isSeparatorRow = (candidateLine) => { const trimmedCandidate = String(candidateLine ?? '').trim(); if (!trimmedCandidate.includes('|')) return false; const separatorCells = trimmedCandidate.replace(/^\|/u, '').replace(/\|$/u, '').split('|').map((cell) => cell.trim()); return separatorCells.length >= 2 && separatorCells.every((cell) => /^:?-+:?$/u.test(cell)); };
  for (let lineIndex = 0; lineIndex < planLines.length; lineIndex += 1) {
    const rawLine = planLines[lineIndex];
    if (activeFence !== null) { const closingFenceMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(rawLine); if (closingFenceMatch && closingFenceMatch[1][0] === activeFence.character && closingFenceMatch[1].length >= activeFence.length) { if (activeFence.isPlanCoverage) planCoverageBlocks.push(activeFence.lines.join('\n')); activeFence = null; } else if (activeFence.isPlanCoverage) activeFence.lines.push(rawLine); continue; }
    const openingFenceMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/u.exec(rawLine);
    if (openingFenceMatch && (openingFenceMatch[1][0] !== '`' || !openingFenceMatch[2].includes('`'))) { activeFence = { character: openingFenceMatch[1][0], length: openingFenceMatch[1].length, isPlanCoverage: /^json\s+plan-coverage$/iu.test(openingFenceMatch[2].trim()), lines: [] }; continue; }
    const trimmedRow = rawLine.trim(); if (!trimmedRow.includes('|') || /^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/u.test(trimmedRow) || isSeparatorRow(planLines[lineIndex + 1])) continue;
    const cells = trimmedRow.replace(/^\|/u, '').replace(/\|$/u, '').split('|').map((cell) => cell.trim());
    const requirementIdentifier = (cells[0] ?? '').replace(/`/gu, '').trim();
    const disposition = (cells[1] ?? '').replace(/`/gu, '').trim().toUpperCase();
    if (requirementIdentifier.toUpperCase() === 'REQ-ID' || cells.length < 3 || (!REQUIREMENT_IDENTIFIER_PATTERN.test(requirementIdentifier) && !/^REQ-/iu.test(requirementIdentifier))) continue;
    const baselineMatch = /(?:baselineRef|preservationRef)\s*[:=]\s*([^;,\n]+)/iu.exec(cells[2]);
    const commandMatch = /regressionCommand\s*[:=]\s*([^;\n]+)/iu.exec(cells[2]);
    const explicitAcceptanceMatch = /acIds\s*[:=]\s*([^;\n]+)/iu.exec(cells[2]);
    const ownerMatch = /\b(OL-[A-Za-z0-9-]+)\b/u.exec(cells[3] ?? '');
    const rawAcceptanceCell = (IMPLEMENT_DISPOSITIONS.has(disposition) || explicitAcceptanceMatch) ? (explicitAcceptanceMatch ? explicitAcceptanceMatch[1] : cells[2]).replace(/^acIds\s*[:=]\s*/iu, '').trim() : null;
    const acceptanceCriteriaIdentifiers = rawAcceptanceCell === null ? undefined : (rawAcceptanceCell ? rawAcceptanceCell.replace(/;+$/u, '').split(/[,;]/u).map((token) => token.replace(/`/gu, '').trim()) : []);
    coverageEntries.push({ reqId: requirementIdentifier, disposition, ...(acceptanceCriteriaIdentifiers !== undefined ? { acIds: acceptanceCriteriaIdentifiers } : {}), baselineRef: baselineMatch ? baselineMatch[1].replace(/`/gu, '').trim() : null, regressionCommand: commandMatch ? commandMatch[1].replace(/`/gu, '').trim() : null, ownerOlId: ownerMatch ? ownerMatch[1] : null });
  }
  if (activeFence?.isPlanCoverage) throw new Error('Khối json plan-coverage chưa được đóng hợp lệ.');
  if (planCoverageBlocks.length > 1) throw new Error('Phát hiện nhiều hơn một khối json plan-coverage ở cấp ngoài cùng.');
  return planCoverageBlocks.length === 1 ? JSON.parse(planCoverageBlocks[0]) : { requirements: coverageEntries };
}

/** Kiểm chứng đồng bộ mức độ bao phủ nghiệp vụ của Plan trước khi cấp Grant (`--verify-plan`, hỗ trợ 2 hoặc 3 tham số). */
export function verifyPlanCompleteness(repositoryRoot, planPathOrOptions, extraOptions = {}) {
  const resolvedOptions = { ...(typeof planPathOrOptions === 'object' && planPathOrOptions ? planPathOrOptions : {}), ...(extraOptions && typeof extraOptions === 'object' ? extraOptions : {}) };
  const resolvedPlanInput = typeof planPathOrOptions === 'string' ? planPathOrOptions : (resolvedOptions.planPath ?? resolvedOptions.planFilePath ?? null);
  const errors = [];
  const pushError = (code, message, extra = {}) => errors.push({ code, message, ...extra });
  const businessGraphDiskPath = filePath.join(repositoryRoot, BUSINESS_GRAPH_RELATIVE_PATH);
  let liveBusinessGraph = null;
  let businessGraphSha256 = null;
  try { liveBusinessGraph = parseBusinessSpecification(repositoryRoot); }
  catch (caughtError) { pushError(caughtError.code ?? 'ERR_BUSINESS_GRAPH_DRIFT', caughtError.message); }
  if (!liveBusinessGraph || !fileSystem.existsSync(businessGraphDiskPath)) pushError('ERR_BUSINESS_GRAPH_DRIFT', 'Thiếu docs/architecture/business-graph.json hoặc BUSINESS_SPECIFICATION.md.');
  else {
    const diskText = fileSystem.readFileSync(businessGraphDiskPath, 'utf8').replace(/\r\n/gu, '\n');
    businessGraphSha256 = hashNormalizedText(diskText);
    if (diskText !== `${JSON.stringify(liveBusinessGraph, null, 2)}\n`) pushError('ERR_BUSINESS_GRAPH_DRIFT', 'docs/architecture/business-graph.json bị lệch với BUSINESS_SPECIFICATION.md.');
    try { validateBusinessSpecificationSemantics(repositoryRoot, liveBusinessGraph); }
    catch (caughtError) { errors.push(...(Array.isArray(caughtError.errors) && caughtError.errors.length > 0 ? caughtError.errors : [{ code: caughtError.code ?? 'ERR_INVALID_OL_AUTHORITY', message: caughtError.message }])); }
  }
  const absolutePlanPath = resolvedPlanInput ? (filePath.isAbsolute(resolvedPlanInput) ? resolvedPlanInput : filePath.resolve(repositoryRoot, resolvedPlanInput)) : null;
  if (!absolutePlanPath || !fileSystem.existsSync(absolutePlanPath) || !fileSystem.statSync(absolutePlanPath).isFile()) {
    pushError('ERR_AC_CONTRACT_INCOMPLETE', `Không tìm thấy tệp Plan cần kiểm chứng: ${resolvedPlanInput ?? '(trống)'}`);
    return { ok: false, verified: false, errorCode: errors[0]?.code ?? 'ERR_AC_CONTRACT_INCOMPLETE', errors, businessGraphSha256, planSha256: null, coveredReqIds: [], preservedReqIds: [], needsSemanticGate7Audit: false };
  }
  const rawPlanContent = fileSystem.readFileSync(absolutePlanPath, 'utf8').replace(/\r\n/gu, '\n');
  const planSha256 = hashNormalizedText(rawPlanContent);
  let planPayload = {};
  try {
    const parsedPayload = parsePlanCoveragePayload(rawPlanContent, absolutePlanPath);
    if (!parsedPayload || typeof parsedPayload !== 'object' || Array.isArray(parsedPayload)) pushError('ERR_AC_CONTRACT_INCOMPLETE', 'Cấu trúc plan-coverage phải là đối tượng JSON hợp lệ.');
    else planPayload = parsedPayload;
  } catch (caughtError) { pushError('ERR_AC_CONTRACT_INCOMPLETE', `Lỗi đọc plan-coverage: ${caughtError.message}`); }
  if (planPayload.businessGraphSha256 !== undefined && planPayload.businessGraphSha256 !== null && businessGraphSha256 && (readStrictString(planPayload.businessGraphSha256) ?? '').toLowerCase() !== businessGraphSha256.toLowerCase()) pushError('ERR_BUSINESS_GRAPH_DRIFT', 'businessGraphSha256 trong Plan bị lệch với đồ thị hiện hành.');
  const hasCoverageField = ['requirements', 'coverage', 'entries'].some((fieldName) => Object.prototype.hasOwnProperty.call(planPayload, fieldName));
  const rawCoverageCandidate = planPayload.requirements ?? planPayload.coverage ?? planPayload.entries;
  if (hasCoverageField && !Array.isArray(rawCoverageCandidate)) pushError('ERR_AC_CONTRACT_INCOMPLETE', 'Trường danh sách bao phủ Plan phải là mảng.');
  const coverageEntries = Array.isArray(rawCoverageCandidate) ? rawCoverageCandidate : [];
  const plannedFiles = sortUnique([...selectFirstArray(resolvedOptions.plannedFiles), ...selectFirstArray(planPayload.plannedFiles)].map(normalizeRelativePath).filter(Boolean));
  const touchedDomains = sortUnique([...selectFirstArray(resolvedOptions.touchedDomains), ...selectFirstArray(resolvedOptions.domains), ...selectFirstArray(planPayload.touchedDomains)].map((item) => String(item).trim()).filter(Boolean));
  const impactAnalysis = analyzeArchitectureAndBusinessImpact(repositoryRoot, { plannedFiles, touchedDomains, hops: resolveHopLimit(resolvedOptions) });
  const requirementByIdentifier = new Map((liveBusinessGraph?.nodes ?? []).map((node) => [node.reqId, node]));
  const ownerLogEntries = loadOwnerLogEntries(repositoryRoot);
  const seenDispositionByRequirement = new Map();
  const excludedRequirementSet = new Set();
  const verifiedEntries = [];
  for (const entry of coverageEntries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { pushError('ERR_AC_CONTRACT_INCOMPLETE', 'Dòng bao phủ Plan không phải đối tượng hợp lệ.'); continue; }
    const requirementIdentifier = readStrictString(entry.reqId);
    if (!requirementIdentifier || !REQUIREMENT_IDENTIFIER_PATTERN.test(requirementIdentifier) || !requirementByIdentifier.has(requirementIdentifier)) {
      pushError('ERR_AC_CONTRACT_INCOMPLETE', `Mã REQ không hợp lệ hoặc không tồn tại trong đồ thị nghiệp vụ: '${String(entry.reqId ?? '')}'.`, ...(requirementIdentifier ? [{ reqId: requirementIdentifier }] : []));
      continue;
    }
    const entryErrorCountBefore = errors.length;
    const requirementNode = requirementByIdentifier.get(requirementIdentifier);
    const disposition = (readStrictString(entry.disposition) ?? '').toUpperCase();
    if (seenDispositionByRequirement.has(requirementIdentifier) && seenDispositionByRequirement.get(requirementIdentifier) !== disposition) pushError('ERR_AC_CONTRACT_INCOMPLETE', `Dòng trùng ${requirementIdentifier} có disposition mâu thuẫn: '${seenDispositionByRequirement.get(requirementIdentifier)}' và '${disposition || '(trống)'}'.`, { reqId: requirementIdentifier });
    else if (!seenDispositionByRequirement.has(requirementIdentifier)) seenDispositionByRequirement.set(requirementIdentifier, disposition);
    if (!COVERED_DISPOSITIONS.has(disposition)) pushError('ERR_AC_CONTRACT_INCOMPLETE', `Mục ${requirementIdentifier} thiếu hoặc sai disposition: '${disposition || '(trống)'}'.`, { reqId: requirementIdentifier });
    let acceptanceCriterionIdentifiers = [];
    if (entry.acIds !== undefined || IMPLEMENT_DISPOSITIONS.has(disposition)) {
      const hasValidList = Array.isArray(entry.acIds) && Array.from(entry.acIds).every((item) => typeof item === 'string' && ACCEPTANCE_CRITERION_PATTERN.test(item.trim()));
      if (!hasValidList || (IMPLEMENT_DISPOSITIONS.has(disposition) && entry.acIds.length === 0)) pushError('ERR_AC_CONTRACT_INCOMPLETE', `Mục ${requirementIdentifier} (${disposition || '(trống)'}) có danh sách acIds không hợp lệ hoặc rỗng.`, { reqId: requirementIdentifier });
      else acceptanceCriterionIdentifiers = sortUnique(entry.acIds.map((item) => item.trim()));
    }
    if (requirementNode.schedulingStatus === 'FUTURE_PHASE' && IMPLEMENT_DISPOSITIONS.has(disposition)) {
      const explicitOwnerLogIdentifier = readStrictString(entry.ownerOlId);
      const openingOwnerLogIdentifier = explicitOwnerLogIdentifier ?? readStrictString(entry.authorityEvidence?.olId);
      const openingOwnerLogEntry = openingOwnerLogIdentifier ? ownerLogEntries.get(openingOwnerLogIdentifier) : null;
      if (!openingOwnerLogEntry || !VALID_AUTHORITY_DECISION_KINDS.has(openingOwnerLogEntry.decisionKind)) pushError('ERR_FUTURE_SCOPE_CREEP', `Triển khai sớm mục FUTURE_PHASE (${requirementIdentifier}) khi chưa có OL mở mốc hợp lệ.`, { reqId: requirementIdentifier });
      else if (entry.authorityEvidence !== undefined && entry.authorityEvidence !== null) {
        const evidenceFindings = checkAuthorityEvidence(ownerLogEntries, requirementNode, entry.authorityEvidence, explicitOwnerLogIdentifier, true);
        if (evidenceFindings.length > 0) { pushError('ERR_FUTURE_SCOPE_CREEP', `Bằng chứng OL mở mốc FUTURE_PHASE (${requirementIdentifier}) không khớp phạm vi mở mốc.`, { reqId: requirementIdentifier }); errors.push(...evidenceFindings.filter((finding) => finding.code !== 'ERR_FUTURE_SCOPE_CREEP')); }
      } else if (!hasValidFuturePhaseOpeningAuthority(extractOwnerQuoteText(openingOwnerLogEntry), requirementNode)) pushError('ERR_FUTURE_SCOPE_CREEP', `OL mở mốc ${openingOwnerLogEntry.ownerLogIdentifier} không có lệnh mở đúng đích ${requirementIdentifier}.`, { reqId: requirementIdentifier });
    }
    if (disposition === 'DEFERRED' || disposition === 'SUPERSEDED') {
      const explicitOwnerLogIdentifier = readStrictString(entry.ownerOlId);
      const matchesVerifiedSpecificationEvidence = requirementNode.lifecycleStatus === disposition && requirementNode.authorityEvidence && (!explicitOwnerLogIdentifier || explicitOwnerLogIdentifier === requirementNode.authorityEvidence.olId);
      if (entry.authorityEvidence !== undefined && entry.authorityEvidence !== null) errors.push(...checkAuthorityEvidence(ownerLogEntries, requirementNode, entry.authorityEvidence, explicitOwnerLogIdentifier));
      else if (!matchesVerifiedSpecificationEvidence) {
        const ownerLogEntry = explicitOwnerLogIdentifier ? ownerLogEntries.get(explicitOwnerLogIdentifier) : null;
        if (!ownerLogEntry || !VALID_AUTHORITY_DECISION_KINDS.has(ownerLogEntry.decisionKind)) pushError('ERR_INVALID_OL_AUTHORITY', `Mục ${disposition} (${requirementIdentifier}) có mã OL không hợp lệ.`, { reqId: requirementIdentifier });
        else pushError('ERR_SEMANTIC_AUTHORITY_MISMATCH', `Mục ${disposition} (${requirementIdentifier}) thiếu authorityEvidence nguyên văn khớp đối tượng.`, { reqId: requirementIdentifier });
      }
    }
    if (disposition === 'PRESERVED_UNCHANGED' && (!readStrictString(entry.baselineRef ?? entry.preservationRef) || !readStrictString(entry.regressionCommand))) pushError('ERR_PRESERVED_NO_REGRESSION_PLAN', `Mục PRESERVED_UNCHANGED (${requirementIdentifier}) thiếu baselineRef hoặc regressionCommand hợp lệ.`, { reqId: requirementIdentifier });
    if (errors.length === entryErrorCountBefore) verifiedEntries.push({ requirementIdentifier, disposition, requirementNode, acceptanceCriterionIdentifiers });
    else excludedRequirementSet.add(requirementIdentifier);
  }
  const coveredRequirementSet = new Set();
  const preservedRequirementSet = new Set();
  const acceptanceCriteriaToDomains = new Map();
  const acceptanceCriteriaToRequirements = new Map();
  for (const verifiedEntry of verifiedEntries) {
    if (excludedRequirementSet.has(verifiedEntry.requirementIdentifier)) continue;
    coveredRequirementSet.add(verifiedEntry.requirementIdentifier);
    if (verifiedEntry.disposition === 'PRESERVED_UNCHANGED') preservedRequirementSet.add(verifiedEntry.requirementIdentifier);
    const requirementDomain = verifiedEntry.requirementNode.domain ?? verifiedEntry.requirementIdentifier;
    for (const acceptanceCriterionIdentifier of verifiedEntry.acceptanceCriterionIdentifiers) {
      addGraphEdge(acceptanceCriteriaToDomains, acceptanceCriterionIdentifier, requirementDomain);
      addGraphEdge(acceptanceCriteriaToRequirements, acceptanceCriterionIdentifier, verifiedEntry.requirementIdentifier);
    }
  }
  for (const impactedRequirementIdentifier of impactAnalysis.impactedReqsActive) if (!coveredRequirementSet.has(impactedRequirementIdentifier)) pushError('ERR_MISSING_IMPACTED_REQ', `Plan thiếu yêu cầu ACTIVE + CURRENT_PHASE bị tác động: ${impactedRequirementIdentifier}.`, { reqId: impactedRequirementIdentifier });
  const semanticAuditTriggers = [];
  for (const [acceptanceCriterionIdentifier, domainSet] of acceptanceCriteriaToDomains.entries()) {
    const requirementSet = acceptanceCriteriaToRequirements.get(acceptanceCriterionIdentifier) ?? new Set();
    if (requirementSet.size >= 3 && domainSet.size >= 2) semanticAuditTriggers.push({ code: 'NEEDS_SEMANTIC_GATE7_AUDIT', acId: acceptanceCriterionIdentifier, reqIds: sortUnique(requirementSet), domains: sortUnique(domainSet) });
  }
  const needsSemanticGate7Audit = semanticAuditTriggers.length > 0;
  const rawGate7AuditPath = resolvedOptions.gate7AuditRef !== undefined ? readStrictString(resolvedOptions.gate7AuditRef) : readStrictString(planPayload.gate7AuditRef);
  if (needsSemanticGate7Audit && !isValidGate7AuditEvidence(repositoryRoot, rawGate7AuditPath, planSha256, semanticAuditTriggers)) pushError('NEEDS_SEMANTIC_GATE7_AUDIT', `AC dùng chung >= 3 REQ trên >= 2 miền cần báo cáo thẩm định Gate 7 hợp lệ: ${semanticAuditTriggers.map((item) => item.acId).join(', ')}.`, { triggers: semanticAuditTriggers });
  return { ok: errors.length === 0, verified: errors.length === 0, errorCode: errors[0]?.code ?? null, errors, businessGraphSha256, planSha256, coveredReqIds: sortUnique(coveredRequirementSet), preservedReqIds: sortUnique(preservedRequirementSet), needsSemanticGate7Audit, ...(semanticAuditTriggers.length > 0 ? { semanticAuditTriggers } : {}) };
}

/** Đọc danh sách chuỗi phân tách bằng dấu phẩy sau một cờ dòng lệnh và điều phối CLI. */
function readCommaFlagValues(commandArguments, flagName) {
  const flagPosition = commandArguments.indexOf(flagName);
  const rawValue = flagPosition >= 0 && flagPosition + 1 < commandArguments.length ? commandArguments[flagPosition + 1] : '';
  return !rawValue || rawValue.startsWith('--') ? [] : rawValue.split(',').map((item) => item.trim()).filter(Boolean);
}
function runCommandLineInterface(commandArguments) {
  const repositoryRoot = filePath.resolve(fileURLToPath(new URL('../../', import.meta.url)));
  if (commandArguments.includes('--impact')) {
    const hopValues = readCommaFlagValues(commandArguments, '--hops');
    const parsedHops = hopValues.length > 0 ? Number.parseInt(hopValues[0], 10) : 3;
    return console.log(JSON.stringify({ ok: true, mode: 'impact', ...analyzeArchitectureAndBusinessImpact(repositoryRoot, { files: readCommaFlagValues(commandArguments, '--impact'), domains: readCommaFlagValues(commandArguments, '--domains'), reqs: readCommaFlagValues(commandArguments, '--reqs'), hops: Number.isInteger(parsedHops) && parsedHops >= 0 ? parsedHops : 3 }) }));
  }
  if (commandArguments.includes('--verify-plan')) {
    const planFlagPosition = commandArguments.indexOf('--verify-plan');
    const gate7AuditPathValues = readCommaFlagValues(commandArguments, '--gate7-audit-ref');
    const verificationResult = verifyPlanCompleteness(repositoryRoot, planFlagPosition >= 0 ? commandArguments[planFlagPosition + 1] : null, { plannedFiles: readCommaFlagValues(commandArguments, '--planned-files'), touchedDomains: readCommaFlagValues(commandArguments, '--domains'), ...(gate7AuditPathValues[0] ? { gate7AuditRef: gate7AuditPathValues[0] } : {}) });
    console.log(JSON.stringify({ mode: 'verify-plan', ...verificationResult }));
    process.exitCode = verificationResult.ok ? 0 : 1; return;
  }
  if (commandArguments.includes('--check')) {
    const verification = verifyArchitectureGraphArtifacts(repositoryRoot);
    console.log(JSON.stringify({ ok: verification.ok, mode: 'check', errorCode: verification.errorCode, ...verification.summary, driftedArtifacts: verification.driftedArtifacts, semanticErrors: verification.semanticErrors, ...(verification.ok ? {} : { hint: 'Run: node Tools/AIControlPlane/build_architecture_graph.mjs' }) }));
    process.exitCode = verification.ok ? 0 : 1; return;
  }
  console.log(JSON.stringify({ ok: true, mode: 'write', ...writeArchitectureGraphArtifacts(repositoryRoot).summary }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runCommandLineInterface(process.argv.slice(2));
