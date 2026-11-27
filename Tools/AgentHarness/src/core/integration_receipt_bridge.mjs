import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fenceOrchestrator, withImmediateTransaction } from '../db/harness_db.mjs';
import { atomicWriteFileSameVolume, fsError, inspectTreePath, isSafeId, isSafeRelativePath, isSha256, lstatOrMissing,
  pathKey, readRegularFile, requirePhysicalDirectory, sha256, syncDirectory, windows } from './fs_safe.mjs';
import { hashProjectRoot } from './workspace_isolation_a31.mjs';

function normalizedManifest(entries) {
  const invalid = () => fsError('ERR_MERKLE_MANIFEST_INVALID');
  if (!Array.isArray(entries) || !entries.length) throw invalid();
  const seen = new Set();
  return entries.map(({ relativePath, mode, sha256: digest } = {}) => {
    if (typeof relativePath !== 'string' || relativePath.includes('\\') || !isSafeRelativePath(relativePath) ||
      !['100644', '100755'].includes(mode) || !isSha256(digest) || seen.has(pathKey(relativePath))) throw invalid();
    seen.add(pathKey(relativePath));
    return { relativePath, mode, sha256: digest };
  }).sort((a, b) => Buffer.compare(Buffer.from(a.relativePath), Buffer.from(b.relativePath)));
}

export function computeMerkleRevision(entries) {
  if (Array.isArray(entries) && entries.some((item) => !item || typeof item !== 'object')) {
    throw fsError('ERR_MERKLE_MANIFEST_INVALID');
  }
  const hash = (prefix, ...bytes) => {
    const digest = createHash('sha256').update(Buffer.from([prefix]));
    for (const item of bytes) digest.update(item);
    return digest.digest();
  };
  let nodes = normalizedManifest(entries).map(({ relativePath, mode, sha256: digest }) =>
    hash(0, Buffer.from(JSON.stringify([relativePath, mode, digest]))));
  while (nodes.length > 1) {
    const layer = [];
    for (let i = 0; i < nodes.length; i += 2) {
      layer.push(i + 1 < nodes.length ? hash(1, nodes[i], nodes[i + 1]) : nodes[i]);
    }
    nodes = layer;
  }
  return nodes[0].toString('hex');
}

export function readPhysicalManifest(root, relativePaths) {
  return normalizedManifest(relativePaths.map((relativePath) => {
    const found = inspectTreePath(root, relativePath);
    if (found.kind !== 'file' || found.path !== relativePath) throw fsError('ERR_MERKLE_MANIFEST_INVALID');
    const bytes = readRegularFile(found.target, found.stat);
    return { relativePath, mode: !windows && (found.stat.mode & 0o111n) !== 0n ? '100755' : '100644', sha256: sha256(bytes) };
  }));
}

export function createIntegrationReceiptBridge({ db, receiptDir, readCompanyReceipt, readCandidateManifest }) {
  const lane = db.prepare('SELECT * FROM lanes WHERE lane_id=?');
  const task = db.prepare('SELECT * FROM tasks WHERE task_id=?');
  const mismatch = () => fsError('ERR_COMPANY_RECEIPT_MISMATCH');
  const invalidRevision = () => fsError('ERR_REVISION_MISMATCH_OR_MISSING_CTO');
  const physicalMismatch = (cause) => fsError('ERR_PHYSICAL_RECEIPT_MISMATCH', {}, cause);

  function scope(laneId, session) {
    if (!isSafeId(laneId)) throw fsError('ERR_INVALID_LANE_ID');
    const row = lane.get(laneId);
    if (!row) throw fsError('ERR_LANE_NOT_FOUND');
    if (row.dispatched_generation === null) throw fsError('ERR_LANE_NOT_PHYSICAL');
    const taskRow = task.get(row.task_id);
    let projectRoot;
    try { projectRoot = fs.realpathSync.native(JSON.parse(taskRow.project_context_json).projectPath); }
    catch { throw fsError('ERR_PROJECT_MISMATCH'); }
    if (hashProjectRoot(projectRoot) !== session.orchestrator_project_id) throw fsError('ERR_PROJECT_MISMATCH');
    return { row, taskRow, projectRoot };
  }

  function stageCandidate({ sessionId, orchestratorGeneration, laneId }) {
    return withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const { row, taskRow, projectRoot } = scope(laneId, session);
      if (row.status === 'INTEGRATED') throw invalidRevision();
      if (db.prepare("SELECT 1 FROM worker_runs WHERE lane_id=? AND state IN ('RESERVED','RUNNING','START_UNKNOWN')").get(laneId)) {
        throw fsError('ERR_LANE_ALREADY_RUNNING');
      }
      const source = readCandidateManifest({ laneId, lane: row, task: taskRow, projectRoot, projectId: session.orchestrator_project_id });
      const manifest = normalizedManifest(Array.isArray(source) ? source : source?.entries);
      const revision = computeMerkleRevision(manifest);
      const prior = JSON.parse(row.continuation_bundle_json ?? '{}');
      const binding = source?.binding ?? null;
      db.prepare('UPDATE lanes SET candidate_revision=?, merkle_revision=?, continuation_bundle_json=?, updated_at=? WHERE lane_id=?')
        .run(revision, revision, JSON.stringify({ ...prior, physicalCandidate: { manifest, binding } }), new Date().toISOString(), laneId);
      db.prepare("UPDATE verdicts SET status='REVOKED_BY_DIFF' WHERE lane_id=? AND candidate_revision<>? AND status='VALID'")
        .run(laneId, revision);
      return { merkleRevision: revision };
    });
  }

  function requireRevision(row, expectedRevision) {
    if (row.candidate_revision !== expectedRevision || row.merkle_revision !== expectedRevision || !isSha256(expectedRevision)) {
      throw invalidRevision();
    }
  }

  function approvals(row, taskRow, receipt) {
    const lineage = new Set([...JSON.parse(row.author_lineage_json), ...(receipt.authorLineage ?? [])]
      .map((id) => String(id).toLowerCase()));
    const reviews = (Array.isArray(receipt.approvals) ? receipt.approvals : []).filter((review) =>
      review?.revision === receipt.revision && isSha256(review.evidenceSha256) &&
      isSafeId(review.actor) && !lineage.has(review.actor.toLowerCase()));
    const qa = reviews.find((review) => review.role === 'qa' && review.decision === 'PASS');
    const domains = JSON.parse(taskRow.required_cto_domains_json);
    const cto = domains.map((domain) => reviews.find((review) =>
      review.role === 'cto-' + domain && review.decision === 'APPROVE'));
    if (!qa || cto.some((review) => !review)) throw invalidRevision();
    return { qaActor: qa.actor, ctoApprovals: cto.map((review, index) => ({ domain: domains[index], actorId: review.actor })) };
  }

  function companyProof({ row, taskRow, projectRoot, expectedRevision }) {
    const candidate = JSON.parse(row.continuation_bundle_json ?? '{}').physicalCandidate;
    const binding = candidate?.binding;
    if (!binding || !isSafeId(binding.ticket) || !isSafeRelativePath(binding.branch) || !isSha256(binding.companyRevision) ||
      computeMerkleRevision(candidate.manifest) !== expectedRevision) throw mismatch();
    const receipt = readCompanyReceipt({ laneId: row.lane_id, binding, task: taskRow, projectRoot });
    const at = receipt?.at ?? receipt?.integratedAt;
    if (!receipt || receipt.ticket !== binding.ticket || receipt.branch !== binding.branch ||
      receipt.revision !== binding.companyRevision || !Array.isArray(receipt.files) ||
      !Number.isFinite(Date.parse(at))) throw mismatch();
    const approvedReviewers = approvals(row, taskRow, receipt);
    const manifest = candidate.manifest;
    const expectedFiles = new Map(manifest.map((item) => [item.relativePath, item.sha256]));
    if (receipt.files.length !== expectedFiles.size || receipt.files.some((item) =>
      !item || !isSha256(item.sha256) || expectedFiles.get(item.file) !== item.sha256 || !expectedFiles.delete(item.file))) throw mismatch();
    let applied;
    try { applied = readPhysicalManifest(projectRoot, manifest.map((item) => item.relativePath)); }
    catch { throw mismatch(); }
    if (!isDeepStrictEqual(applied, manifest)) throw mismatch();
    return { manifest, companyRevision: binding.companyRevision, ticket: binding.ticket, branch: binding.branch,
      integratedAt: new Date(Date.parse(at)).toISOString(), ...approvedReviewers };
  }

  function receiptPath(laneId, revision) {
    return laneId + '-' + revision + '.json';
  }

  function readReceiptFile(relative) {
    const root = requirePhysicalDirectory(receiptDir);
    const found = inspectTreePath(root, relative);
    if (found.kind !== 'file' || found.path !== relative) throw physicalMismatch();
    return readRegularFile(found.target, found.stat);
  }

  function verifyReceipt({ laneId }) {
    if (!isSafeId(laneId)) throw fsError('ERR_INVALID_LANE_ID');
    const row = lane.get(laneId);
    if (!row) throw fsError('ERR_LANE_NOT_FOUND');
    try {
      const relative = receiptPath(laneId, row.merkle_revision);
      if (row.dispatched_generation === null || row.status !== 'INTEGRATED' || !isSha256(row.merkle_revision) ||
        row.merkle_revision !== row.candidate_revision || row.physical_receipt_path !== relative ||
        !isSha256(row.physical_receipt_sha256)) throw physicalMismatch();
      const bytes = readReceiptFile(relative);
      const receipt = JSON.parse(bytes.toString('utf8'));
      const stored = JSON.parse(row.integrated_receipt_json);
      if (sha256(bytes) !== row.physical_receipt_sha256 || !isDeepStrictEqual(receipt, stored) ||
        receipt.laneId !== laneId || receipt.taskId !== row.task_id || receipt.merkleRevision !== row.merkle_revision ||
        receipt.physicalReceiptPath !== relative || !isSha256(receipt.companyRevision) ||
        computeMerkleRevision(receipt.manifest) !== row.merkle_revision) throw physicalMismatch();
      return { ...receipt, physicalReceiptSha256: row.physical_receipt_sha256 };
    } catch (cause) { throw physicalMismatch(cause); }
  }

  function recordIntegration({ sessionId, orchestratorGeneration, laneId, expectedRevision }) {
    const initial = withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const scoped = scope(laneId, session);
      requireRevision(scoped.row, expectedRevision);
      return scoped;
    });
    const proof = companyProof({ ...initial, expectedRevision });
    if (initial.row.status === 'INTEGRATED') return verifyReceipt({ laneId });
    const physicalReceiptPath = receiptPath(laneId, expectedRevision);
    const envelope = {
      receiptId: sha256(laneId + ':' + expectedRevision), taskId: initial.row.task_id, laneId,
      merkleRevision: expectedRevision, ...proof, physicalReceiptPath,
    };
    const bytes = Buffer.from(JSON.stringify(envelope) + '\n');
    const digest = sha256(bytes);
    fs.mkdirSync(receiptDir, { recursive: true });
    const root = requirePhysicalDirectory(receiptDir);
    const file = path.join(root, physicalReceiptPath);
    if (!lstatOrMissing(file)) {
      atomicWriteFileSameVolume(file, bytes, { beforeCommit() {
        if (lstatOrMissing(file)) throw physicalMismatch();
      } });
      syncDirectory(root);
    }
    if (!readReceiptFile(physicalReceiptPath).equals(bytes)) throw physicalMismatch();
    return withImmediateTransaction(db, () => {
      const session = fenceOrchestrator(db, sessionId, orchestratorGeneration);
      const checked = scope(laneId, session);
      requireRevision(checked.row, expectedRevision);
      if (!isDeepStrictEqual(companyProof({ ...checked, expectedRevision }), proof)) throw mismatch();
      if (checked.row.status === 'INTEGRATED') return verifyReceipt({ laneId });
      if (!readReceiptFile(physicalReceiptPath).equals(bytes)) throw physicalMismatch();
      db.prepare("UPDATE lanes SET integrated_receipt_json=?, physical_receipt_path=?, physical_receipt_sha256=?, status='INTEGRATED', updated_at=? WHERE lane_id=?")
        .run(JSON.stringify(envelope), physicalReceiptPath, digest, proof.integratedAt, laneId);
      if (!db.prepare("SELECT 1 FROM lanes WHERE task_id=? AND status<>'INTEGRATED'").get(checked.row.task_id)) {
        db.prepare("UPDATE tasks SET status='INTEGRATED' WHERE task_id=?").run(checked.row.task_id);
      }
      return { ...envelope, physicalReceiptSha256: digest };
    });
  }

  return { stageCandidate, recordIntegration, verifyReceipt };
}
