/**
 * Kiểm thử Phase 2 & Phase 3 — Bộ sinh và cổng chống lệch đồ thị kiến trúc (`GRAPH-01..04`, `OL-2026-12-03-A05`).
 * Khóa cứng `docs/architecture/{code-graph,domain-graph,source-catalog}.json` phải khớp 100% mã nguồn, frontend, luật và skill hiện hành.
 */
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildArchitectureGraphData,
  verifyArchitectureGraphArtifacts,
  writeArchitectureGraphArtifacts,
} from '../../AIControlPlane/build_architecture_graph.mjs';

const repositoryRoot = filePath.resolve(fileURLToPath(new URL('../../../', import.meta.url)));

test('GRAPH-01..04 · Đồ thị kiến trúc khớp 100% mã nguồn Phase 2 + Phase 3, frontend React/TS và không bị lệch trên đĩa', () => {
  const generated = buildArchitectureGraphData(repositoryRoot);
  assert.ok(generated.codeGraph.nodeCount >= 70, `Expected >= 70 nodes (backend + React/TS frontend), got ${generated.codeGraph.nodeCount}`);
  assert.ok(generated.codeGraph.edgeCount >= 180, `Expected >= 180 edges, got ${generated.codeGraph.edgeCount}`);
  const nodeIdentifiers = new Set(generated.codeGraph.nodes.map((node) => node.id));

  for (const expectedModule of [
    'Tools/AgentHarness/src/core/adaptive_usage_watchdog.mjs',
    'Tools/AgentHarness/src/core/provider_capability_discovery.mjs',
    'Tools/AgentHarness/src/core/provider_compliance_gate.mjs',
    'Tools/AgentHarness/src/core/codex_workspace_discovery.mjs',
    'Tools/AgentHarness/src/core/session_authority_manager.mjs',
    'Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs',
    'Tools/AgentHarness/src/controllers/frontend_distribution.mjs',
    'Tools/AgentHarness/src/controllers/remote_access.mjs',
    'Tools/AgentHarness/src/models/orchestration/chat_message_deltas.mjs',
    'Tools/AgentHarness/frontend/src/application/desktop_workspace.tsx',
    'Tools/AgentHarness/frontend/src/panels/accounts_and_usage.tsx',
  ]) {
    assert.equal(nodeIdentifiers.has(expectedModule), true, `Missing module in code-graph: ${expectedModule}`);
  }
  assert.equal(
    nodeIdentifiers.has('Tools/AgentHarness/src/models/orchestration/codex_session_resume.mjs'),
    false,
    'Deleted dead code codex_session_resume.mjs must not appear in code-graph',
  );

  // Cổng chống lệch bắt buộc (OL-2026-12-03-A05): 3 tệp docs/architecture/*.json phải khớp chính xác với cây nguồn hiện hành.
  const verification = verifyArchitectureGraphArtifacts(repositoryRoot);
  assert.equal(
    verification.ok,
    true,
    `docs/architecture đang bị lệch (${JSON.stringify(verification.driftedArtifacts)}). Chạy: node Tools/AIControlPlane/build_architecture_graph.mjs`,
  );
  assert.deepEqual(verification.driftedArtifacts, []);
  assert.ok(generated.sourceCatalog.rules.length >= 17);
  assert.ok(generated.sourceCatalog.wslHelpers.length >= 3);
  const domainIdentifiers = new Set(generated.domainGraph.domains.map((domain) => domain.id));
  assert.equal(domainIdentifiers.has('react_desktop_and_mobile_frontend'), true);
  assert.equal(domainIdentifiers.has('remote_access_and_http'), true);
});

test('GRAPH-05 · verifyArchitectureGraphArtifacts phát hiện tệp thiếu (MISSING) và lệch cũ (STALE) rồi xanh sau khi tái sinh', () => {
  const temporaryRoot = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-arch-graph-'));
  try {
    fileSystem.mkdirSync(filePath.join(temporaryRoot, 'Tools', 'AgentHarness', 'src', 'core'), { recursive: true });
    fileSystem.mkdirSync(filePath.join(temporaryRoot, 'Tools', 'AgentHarness', 'frontend', 'src'), { recursive: true });
    fileSystem.mkdirSync(filePath.join(temporaryRoot, '.agents', 'rules'), { recursive: true });
    fileSystem.writeFileSync(
      filePath.join(temporaryRoot, 'Tools', 'AgentHarness', 'src', 'core', 'sample_module.mjs'),
      'export const sampleValue = 1;\n',
      'utf8',
    );
    fileSystem.writeFileSync(
      filePath.join(temporaryRoot, 'Tools', 'AgentHarness', 'frontend', 'src', 'main.tsx'),
      'export const rootEntry = true;\n',
      'utf8',
    );
    fileSystem.writeFileSync(
      filePath.join(temporaryRoot, '.agents', 'rules', 'sample-rule.md'),
      '# Sample Rule\n',
      'utf8',
    );

    // 1. RED: Chưa có docs/architecture -> báo đủ 3 tệp MISSING.
    const missingCheck = verifyArchitectureGraphArtifacts(temporaryRoot);
    assert.equal(missingCheck.ok, false);
    assert.equal(missingCheck.driftedArtifacts.length, 3);
    assert.ok(missingCheck.driftedArtifacts.every((entry) => entry.status === 'MISSING'));

    // 2. GREEN: Tái sinh -> 0 lệch.
    writeArchitectureGraphArtifacts(temporaryRoot);
    const cleanCheck = verifyArchitectureGraphArtifacts(temporaryRoot);
    assert.equal(cleanCheck.ok, true);
    assert.deepEqual(cleanCheck.driftedArtifacts, []);

    // 3. RED: Sửa 1 tệp mã nguồn mà không chạy lại Maintainer -> báo STALE ngay.
    fileSystem.writeFileSync(
      filePath.join(temporaryRoot, 'Tools', 'AgentHarness', 'frontend', 'src', 'main.tsx'),
      'export const rootEntry = false;\n',
      'utf8',
    );
    const staleCheck = verifyArchitectureGraphArtifacts(temporaryRoot);
    assert.equal(staleCheck.ok, false);
    assert.ok(staleCheck.driftedArtifacts.some((entry) =>
      entry.artifact === 'docs/architecture/code-graph.json' && entry.status === 'STALE'));
  } finally {
    fileSystem.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});
