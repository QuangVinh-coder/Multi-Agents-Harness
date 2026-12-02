/**
 * Kiểm thử Phase 2 — Bộ sinh đồ thị kiến trúc nhẹ (`GRAPH-01..04`).
 * Xác nhận `code-graph.json`, `domain-graph.json` và `source-catalog.json` khớp mã nguồn thật.
 */
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import filePath from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildArchitectureGraphData } from '../../AIControlPlane/build_architecture_graph.mjs';

const repositoryRoot = filePath.resolve(fileURLToPath(new URL('../../../', import.meta.url)));

test('GRAPH-01..04 · Đồ thị kiến trúc nhẹ phản ánh đúng mã nguồn Phase 2, miền nghiệp vụ và nguồn sự thật', () => {
  const generated = buildArchitectureGraphData(repositoryRoot);
  assert.ok(generated.codeGraph.nodeCount >= 45);
  assert.ok(generated.codeGraph.edgeCount >= 100);
  const nodeIdentifiers = new Set(generated.codeGraph.nodes.map((node) => node.id));

  for (const expectedPhase2Module of [
    'Tools/AgentHarness/src/core/adaptive_usage_watchdog.mjs',
    'Tools/AgentHarness/src/core/provider_capability_discovery.mjs',
    'Tools/AgentHarness/src/core/provider_compliance_gate.mjs',
    'Tools/AgentHarness/src/core/codex_workspace_discovery.mjs',
    'Tools/AgentHarness/src/core/session_authority_manager.mjs',
    'Tools/AgentHarness/src/models/orchestration/global_account_pool_service.mjs',
  ]) {
    assert.equal(nodeIdentifiers.has(expectedPhase2Module), true, `Missing Phase 2 module in code-graph: ${expectedPhase2Module}`);
  }
  assert.equal(
    nodeIdentifiers.has('Tools/AgentHarness/src/models/orchestration/codex_session_resume.mjs'),
    false,
    'Deleted dead code codex_session_resume.mjs must not appear in code-graph',
  );

  // Xác nhận 3 tệp đồ thị trên đĩa tồn tại và khớp JSON hợp lệ.
  for (const artifactName of ['code-graph.json', 'domain-graph.json', 'source-catalog.json']) {
    const artifactPath = filePath.join(repositoryRoot, 'docs', 'architecture', artifactName);
    assert.equal(fileSystem.existsSync(artifactPath), true, `Expected artifact ${artifactName} to exist`);
    const parsed = JSON.parse(fileSystem.readFileSync(artifactPath, 'utf8'));
    assert.equal(parsed.schemaVersion, 1);
  }
  assert.ok(generated.sourceCatalog.rules.length >= 17);
  assert.ok(generated.sourceCatalog.wslHelpers.length >= 2);
});
