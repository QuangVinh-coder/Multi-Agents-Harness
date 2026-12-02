/**
 * Bộ sinh đồ thị kiến trúc nhẹ của Multi-Agents-Harness (`GRAPH-01..04` — Phase 2).
 * Xuất 3 tệp JSON tất định tại `docs/architecture/`:
 * - `code-graph.json`: nút module JavaScript và cạnh `import` thực tế trong `Tools/AgentHarness/src` & `Tools/AIControlPlane`.
 * - `domain-graph.json`: ánh xạ các miền nghiệp vụ lõi (Account Pool, Usage/Watchdog, Compliance, Multi-Session, Runtime, Control Plane).
 * - `source-catalog.json`: danh mục nguồn sự thật hiện hành (luật, skill, cấu hình, điểm vào và hash SHA-256).
 */
import { createHash } from 'node:crypto';
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const STATIC_IMPORT_PATTERN = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gmu;

/** Tính SHA-256 hex cho nội dung văn bản của một tệp. */
function hashFileContent(fileAbsolutePath) {
  return createHash('sha256').update(fileSystem.readFileSync(fileAbsolutePath)).digest('hex');
}

/** Đệ quy thu thập tệp có hậu tố khớp biểu thức chính quy theo thứ tự từ điển ổn định. */
function collectMatchingFiles(rootDirectory, relativeDirectory, extensionPattern) {
  const startDirectory = filePath.join(rootDirectory, relativeDirectory);
  if (!fileSystem.existsSync(startDirectory)) return [];
  const collected = [];
  const stack = [startDirectory];
  while (stack.length > 0) {
    const currentDirectory = stack.pop();
    const entries = fileSystem.readdirSync(currentDirectory, { withFileTypes: true });
    for (const entry of entries) {
      const entryAbsolutePath = filePath.join(currentDirectory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
        stack.push(entryAbsolutePath);
      } else if (entry.isFile() && extensionPattern.test(entry.name)) {
        collected.push(filePath.relative(rootDirectory, entryAbsolutePath).replace(/\\/gu, '/'));
      }
    }
  }
  return collected.sort((left, right) => left.localeCompare(right));
}

/** Sinh toàn bộ dữ liệu cho code-graph, domain-graph và source-catalog từ cây mã thật. */
export function buildArchitectureGraphData(repositoryRoot) {
  const sourceRoots = ['Tools/AgentHarness/src', 'Tools/AIControlPlane'];
  const javascriptFiles = sourceRoots.flatMap((relativeDirectory) =>
    collectMatchingFiles(repositoryRoot, relativeDirectory, /\.(?:mjs|js)$/u),
  );

  const codeNodes = [];
  const codeEdges = [];
  for (const relativeFilePath of javascriptFiles) {
    const absoluteFilePath = filePath.join(repositoryRoot, relativeFilePath);
    const content = fileSystem.readFileSync(absoluteFilePath, 'utf8');
    const lineCount = content.split(/\r?\n/u).length;
    codeNodes.push({
      id: relativeFilePath,
      layer: relativeFilePath.includes('/core/')
        ? 'core'
        : relativeFilePath.includes('/models/')
          ? 'model'
          : relativeFilePath.includes('/controllers/')
            ? 'controller'
            : relativeFilePath.includes('/views/')
              ? 'view'
              : relativeFilePath.startsWith('Tools/AIControlPlane/')
                ? 'control_plane'
                : 'entrypoint',
      lineCount,
      sha256: hashFileContent(absoluteFilePath),
    });

    STATIC_IMPORT_PATTERN.lastIndex = 0;
    let match;
    while ((match = STATIC_IMPORT_PATTERN.exec(content)) !== null) {
      const rawSpecifier = match[1];
      if (!rawSpecifier.startsWith('.')) continue;
      const resolvedAbsolute = filePath.resolve(filePath.dirname(absoluteFilePath), rawSpecifier);
      const resolvedRelative = filePath.relative(repositoryRoot, resolvedAbsolute).replace(/\\/gu, '/');
      codeEdges.push({ from: relativeFilePath, to: resolvedRelative, kind: 'esm_import' });
    }
  }

  const domainGraph = {
    schemaVersion: 1,
    domains: [
      {
        id: 'global_account_pool',
        title: 'Global Account Pool & Dynamic Capability Discovery (ACC-01..10)',
        modules: [
          'Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs',
          'Tools/AgentHarness/src/core/provider_capability_discovery.mjs',
          'Tools/AgentHarness/src/core/codex_workspace_discovery.mjs',
        ],
      },
      {
        id: 'usage_and_watchdog',
        title: 'Dynamic Usage Parser (1/2/N buckets, 20 PlanTypes) & Adaptive Watchdog (Q5)',
        modules: [
          'Tools/AgentHarness/src/core/usage_probes.mjs',
          'Tools/AgentHarness/src/core/adaptive_usage_watchdog.mjs',
        ],
      },
      {
        id: 'provider_compliance_and_wsl',
        title: 'Provider Compliance Gate (POL-01..10) & Antigravity WSL Isolation',
        modules: [
          'Tools/AgentHarness/src/core/provider_compliance_gate.mjs',
          'Tools/AgentHarness/src/core/antigravity_windows_subsystem_transport.mjs',
          'Tools/AgentHarness/src/core/worker_supervisor.mjs',
        ],
      },
      {
        id: 'multi_session_continuity',
        title: 'Multi-Session Authority, Task Ownership & Anti-Loop Ledger',
        modules: [
          'Tools/AgentHarness/src/core/session_authority_manager.mjs',
          'Tools/AgentHarness/src/core/remediation_attempt_ledger.mjs',
          'Tools/AgentHarness/src/core/acceptance_evidence_gate.mjs',
          'Tools/AgentHarness/src/models/harness_database.mjs',
          'Tools/AgentHarness/src/models/harness_engine.mjs',
        ],
      },
      {
        id: 'browser_interface_and_http',
        title: 'HTTP Controller & Browser MVC Workspace',
        modules: [
          'Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs',
          'Tools/AgentHarness/src/controllers/browser/workspace_controller.js',
          'Tools/AgentHarness/src/controllers/browser/chat_controller.js',
          'Tools/AgentHarness/src/views/workspace_view.js',
          'Tools/AgentHarness/src/views/panels.js',
          'Tools/AgentHarness/src/views/harness_application.js',
        ],
      },
    ],
  };

  const ruleFiles = collectMatchingFiles(repositoryRoot, '.agents/rules', /\.md$/u);
  const skillFiles = collectMatchingFiles(repositoryRoot, '.agents/skills', /SKILL\.md$/u);
  const configFiles = collectMatchingFiles(repositoryRoot, '.agents/config', /\.json$/u);
  const wslScripts = collectMatchingFiles(repositoryRoot, 'Tools/AgentHarness/scripts/wsl', /\.(?:sh|py)$/u);

  const sourceCatalog = {
    schemaVersion: 1,
    rules: ruleFiles.map((relativePath) => ({
      path: relativePath,
      sha256: hashFileContent(filePath.join(repositoryRoot, relativePath)),
    })),
    skills: skillFiles.map((relativePath) => ({
      path: relativePath,
      sha256: hashFileContent(filePath.join(repositoryRoot, relativePath)),
    })),
    configurations: configFiles.map((relativePath) => ({
      path: relativePath,
      sha256: hashFileContent(filePath.join(repositoryRoot, relativePath)),
    })),
    wslHelpers: wslScripts.map((relativePath) => ({
      path: relativePath,
      sha256: hashFileContent(filePath.join(repositoryRoot, relativePath)),
    })),
  };

  return {
    codeGraph: {
      schemaVersion: 1,
      nodeCount: codeNodes.length,
      edgeCount: codeEdges.length,
      nodes: codeNodes,
      edges: codeEdges,
    },
    domainGraph,
    sourceCatalog,
  };
}

/** Ghi 3 tệp đồ thị JSON vào thư mục `docs/architecture/` của kho. */
export function writeArchitectureGraphArtifacts(repositoryRoot) {
  const outputDirectory = filePath.join(repositoryRoot, 'docs', 'architecture');
  fileSystem.mkdirSync(outputDirectory, { recursive: true });
  const graphData = buildArchitectureGraphData(repositoryRoot);
  const writtenPaths = {
    codeGraphPath: filePath.join(outputDirectory, 'code-graph.json'),
    domainGraphPath: filePath.join(outputDirectory, 'domain-graph.json'),
    sourceCatalogPath: filePath.join(outputDirectory, 'source-catalog.json'),
  };
  fileSystem.writeFileSync(writtenPaths.codeGraphPath, JSON.stringify(graphData.codeGraph, null, 2) + '\n', 'utf8');
  fileSystem.writeFileSync(writtenPaths.domainGraphPath, JSON.stringify(graphData.domainGraph, null, 2) + '\n', 'utf8');
  fileSystem.writeFileSync(writtenPaths.sourceCatalogPath, JSON.stringify(graphData.sourceCatalog, null, 2) + '\n', 'utf8');
  return { ...writtenPaths, summary: { nodes: graphData.codeGraph.nodeCount, edges: graphData.codeGraph.edgeCount } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repositoryRoot = filePath.resolve(fileURLToPath(new URL('../../', import.meta.url)));
  const written = writeArchitectureGraphArtifacts(repositoryRoot);
  console.log(JSON.stringify({ ok: true, ...written.summary }));
}
