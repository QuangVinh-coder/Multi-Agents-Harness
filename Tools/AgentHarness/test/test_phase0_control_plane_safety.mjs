/** Kiểm thử độc lập Phase 0 — Slice 0A: an toàn Control Plane (AUD3-01, AUD3-08, AUD3-10). */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import test from 'node:test';

import * as codexTurnModule from '../../../.agents/skills/agent-orchestrate/scripts/codex_turn.mjs';

const REPOSITORY_ROOT = filePath.resolve(import.meta.dirname, '../../..');
const SECRET_SCANNER_SCRIPT = filePath.join(REPOSITORY_ROOT, 'Tools', 'AIControlPlane', 'scan_secrets.mjs');

/** Tạo bản sao tệp tạm cho ca kiểm thử và dọn sạch sau khi hoàn tất. */
function createTemporaryWorkspace(prefixName) {
  return fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), prefixName));
}

/** Chạy scanner bí mật trên tệp hoặc thư mục mục tiêu bằng tiến trình Node riêng. */
function runSecretScanner(targetArguments) {
  return spawnSync(process.execPath, [SECRET_SCANNER_SCRIPT, ...targetArguments], {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
  });
}

test('P0-AC-01 · AUD3-01 · codex_turn phân loại đúng out of credits và usage_limit_exceeded kèm chẩn đoán đã che bí mật', () => {
  assert.equal(typeof codexTurnModule.decodeCodexTurnOutput, 'function');
  assert.equal(typeof codexTurnModule.classifyCodexTurnOutcome, 'function');

  const rolloutStandardOutput = [
    JSON.stringify({ type: 'thread.started', thread_id: '01a22fd9-37c7-7b11-832b-21ae101b79fe' }),
    JSON.stringify({ type: 'turn.started' }),
    JSON.stringify({
      type: 'error',
      error: {
        message: 'Your workspace is out of credits. Ask your workspace owner to refill in order to continue.',
        codex_error_info: 'usage_limit_exceeded',
      },
    }),
  ].join('\n');

  const decodedCreditsTurn = codexTurnModule.decodeCodexTurnOutput(rolloutStandardOutput);
  assert.equal(decodedCreditsTurn.ok, false);
  assert.ok(decodedCreditsTurn.errorCodes.includes('usage_limit_exceeded'));

  const creditsOutcome = codexTurnModule.classifyCodexTurnOutcome(
    { status: 1, stderr: '', signal: null, error: null },
    decodedCreditsTurn,
  );
  assert.equal(creditsOutcome.status, 'PAUSED_QUOTA');
  assert.equal(creditsOutcome.code, 3);
  assert.equal(creditsOutcome.reasonCode, 'CREDITS_DEPLETED');
  assert.match(creditsOutcome.diagnosticSummary, /out of credits/i);

  const underscoredLimitOutput = JSON.stringify({
    type: 'turn.failed',
    error: { message: 'Request rejected', codex_error_info: 'usage_limit_exceeded' },
  });
  const decodedLimitTurn = codexTurnModule.decodeCodexTurnOutput(underscoredLimitOutput);
  const limitOutcome = codexTurnModule.classifyCodexTurnOutcome(
    { status: 1, stderr: '', signal: null, error: null },
    decodedLimitTurn,
  );
  assert.equal(limitOutcome.status, 'PAUSED_QUOTA');
  assert.equal(limitOutcome.code, 3);
  assert.equal(limitOutcome.reasonCode, 'QUOTA_EXHAUSTED');

  const fakeSecretToken = ['sk', 'proj', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGh'].join('-');
  const secretLeakOutput = JSON.stringify({
    type: 'error',
    error: { message: `Unexpected token ${fakeSecretToken} failure` },
  });
  const decodedSecretTurn = codexTurnModule.decodeCodexTurnOutput(secretLeakOutput);
  const secretOutcome = codexTurnModule.classifyCodexTurnOutcome(
    { status: 1, stderr: `Authorization: Bearer ${fakeSecretToken}`, signal: null, error: null },
    decodedSecretTurn,
  );
  assert.equal(secretOutcome.diagnosticSummary.includes(fakeSecretToken), false);
  assert.match(secretOutcome.diagnosticSummary, /\[REDACTED\]/);
});

test('P0-AC-02 · AUD3-08 · CODEX_ALLOW_USER_CONFIG=1 giữ đủ cờ bảo vệ sandbox, cô lập env và chặn ghi [out] ở chế độ read-only', async () => {
  assert.equal(typeof codexTurnModule.buildCodexExecutionArguments, 'function');
  assert.equal(typeof codexTurnModule.buildIsolatedCodexEnvironment, 'function');
  assert.equal(typeof codexTurnModule.resolveSafeOutputFilePath, 'function');

  const executionArguments = codexTurnModule.buildCodexExecutionArguments({
    allowUserConfiguration: true,
    workingDirectory: REPOSITORY_ROOT,
    sandboxMode: 'workspace-write',
    modelName: 'gpt-6.2-sol',
    reasoningEffort: 'high',
    fastModeEnabled: false,
    isResume: false,
    threadIdentity: 'lane-check',
  });

  assert.equal(executionArguments.includes('--ignore-user-config'), false);
  assert.equal(executionArguments.includes('--ignore-rules'), false);
  assert.equal(executionArguments[0], '-a');
  assert.equal(executionArguments[1], 'never');
  assert.ok(executionArguments.includes('sandbox_workspace_write.writable_roots=[]'));
  assert.ok(executionArguments.includes('sandbox_workspace_write.exclude_slash_tmp=true'));
  assert.ok(executionArguments.includes('sandbox_workspace_write.exclude_tmpdir_env_var=true'));
  assert.ok(executionArguments.includes('sandbox_workspace_write.network_access=false'));
  assert.ok(executionArguments.includes('features.multi_agent=false'));
  assert.ok(executionArguments.includes('features.apps=false'));
  assert.ok(executionArguments.includes('features.plugins=false'));

  const isolatedEnvironment = codexTurnModule.buildIsolatedCodexEnvironment(
    {
      PATH: 'C:\\Windows\\System32',
      SystemRoot: 'C:\\Windows',
      TEMP: 'C:\\Temp',
      USERPROFILE: 'C:\\Users\\Example',
      COMPANY_CREDENTIAL_FILE: 'C:\\Temp\\secret-cred.json',
      OPENAI_API_KEY: 'canary-openai-secret',
      CUSTOM_HOST_SECRET: 'canary-host-secret',
    },
    'C:\\IsolatedProfile',
  );
  assert.equal(isolatedEnvironment.CODEX_HOME, 'C:\\IsolatedProfile');
  assert.equal(isolatedEnvironment.PATH, 'C:\\Windows\\System32');
  assert.equal(isolatedEnvironment.COMPANY_CREDENTIAL_FILE, undefined);
  assert.equal(isolatedEnvironment.OPENAI_API_KEY, undefined);
  assert.equal(isolatedEnvironment.CUSTOM_HOST_SECRET, undefined);

  const temporaryDirectory = createTemporaryWorkspace('harness-p0-0a-');
  try {
    const promptFilePath = filePath.join(temporaryDirectory, 'prompt.txt');
    const forbiddenOutputPath = filePath.join(temporaryDirectory, 'outside-write.txt');
    fileSystem.writeFileSync(promptFilePath, 'Chỉ kiểm tra preflight read-only.', 'utf8');

    await assert.rejects(
      () => codexTurnModule.codexTurn(false, [
        '--read-only',
        'check-readonly',
        'gpt-6.2-sol',
        'high',
        promptFilePath,
        forbiddenOutputPath,
      ]),
      /ERROR_READ_ONLY_OUTPUT_FILE_FORBIDDEN/,
    );
    assert.equal(fileSystem.existsSync(forbiddenOutputPath), false);

    assert.throws(
      () => codexTurnModule.resolveSafeOutputFilePath(temporaryDirectory, filePath.join(temporaryDirectory, '..', 'escape.txt')),
      /ERROR_OUTPUT_PATH_OUTSIDE_ROOT/,
    );
    assert.throws(
      () => codexTurnModule.resolveSafeOutputFilePath(temporaryDirectory, filePath.join(temporaryDirectory, '.git', 'config')),
      /ERROR_OUTPUT_PATH_RESERVED/,
    );
  } finally {
    fileSystem.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test('P0-AC-03 · AUD3-10 · N15 · scan_secrets bắt sk-*, AKIA*, ghp_*, dòng >4000 ký tự và thoát lỗi khi có NGHI VẤN', () => {
  const temporaryDirectory = createTemporaryWorkspace('harness-p0-sec-');
  try {
    const sampleOpenArtificialIntelligenceKey = ['sk', 'proj', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGh'].join('-');
    const sampleAnthropicKey = ['sk', 'ant', 'api03', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCd'].join('-');
    const sampleAmazonWebServicesKey = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
    const sampleGithubToken = ['ghp', '1234567890abcdefghijklmnopqrstuvwxyzABCD'].join('_');
    const sampleJavaScriptObjectNotationWebToken = [
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      'eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IlRlc3RVc2VyIn0',
      'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    ].join('.');

    // 1. Khóa trần OpenAI / Anthropic / AWS / GitHub phải bị chặn ở mức CHẮC.
    const bareKeysFile = filePath.join(temporaryDirectory, 'bare_keys.txt');
    fileSystem.writeFileSync(
      bareKeysFile,
      [
        `const first = "${sampleOpenArtificialIntelligenceKey}";`,
        `const second = "${sampleAnthropicKey}";`,
        `const third = "${sampleAmazonWebServicesKey}";`,
        `const fourth = "${sampleGithubToken}";`,
      ].join('\n'),
      'utf8',
    );
    const bareKeysResult = runSecretScanner([bareKeysFile]);
    assert.equal(bareKeysResult.status, 1, bareKeysResult.stdout + bareKeysResult.stderr);
    assert.match(bareKeysResult.stdout, /TỔNG: CHẮC = 4/);

    // 2. Dòng dài 10.000 ký tự chứa khóa sau cột 5.000 vẫn phải bị bắt.
    const longLineFile = filePath.join(temporaryDirectory, 'minified_long_line.json');
    const longPadding = 'a'.repeat(5500);
    fileSystem.writeFileSync(
      longLineFile,
      `{"padding":"${longPadding}","secret":"${sampleOpenArtificialIntelligenceKey}","tail":"${longPadding}"}\n`,
      'utf8',
    );
    const longLineResult = runSecretScanner([longLineFile]);
    assert.equal(longLineResult.status, 1, longLineResult.stdout + longLineResult.stderr);
    assert.match(longLineResult.stdout, /CHẮC = 1/);

    // 3. Mục NGHI VẤN (JWT trần) cũng phải thoát mã 1 (không lọt mã 0).
    const suspiciousFile = filePath.join(temporaryDirectory, 'suspicious_jwt.txt');
    fileSystem.writeFileSync(suspiciousFile, `const headerValue = "${sampleJavaScriptObjectNotationWebToken}";\n`, 'utf8');
    const suspiciousResult = runSecretScanner([suspiciousFile]);
    assert.equal(suspiciousResult.status, 1, suspiciousResult.stdout + suspiciousResult.stderr);
    assert.match(suspiciousResult.stdout, /NGHI VẤN = 1/);

    // 4. Chú thích secret-scan: allow không có lý do phải bị từ chối; có lý do rõ mới được bỏ qua.
    const bareAllowFile = filePath.join(temporaryDirectory, 'bare_allow.txt');
    fileSystem.writeFileSync(bareAllowFile, `const token = "${sampleOpenArtificialIntelligenceKey}"; // secret-scan: allow\n`, 'utf8');
    const bareAllowResult = runSecretScanner([bareAllowFile]);
    assert.equal(bareAllowResult.status, 1, bareAllowResult.stdout + bareAllowResult.stderr);

    const justifiedAllowFile = filePath.join(temporaryDirectory, 'justified_allow.txt');
    fileSystem.writeFileSync(
      justifiedAllowFile,
      `const token = "${sampleOpenArtificialIntelligenceKey}"; // secret-scan: allow — dữ liệu giả kiểm thử scanner\n`,
      'utf8',
    );
    const justifiedAllowResult = runSecretScanner([justifiedAllowFile]);
    assert.equal(justifiedAllowResult.status, 0, justifiedAllowResult.stdout + justifiedAllowResult.stderr);

    // 5. Quét toàn bộ repository thật phải sạch 0/0.
    const repositoryScanResult = runSecretScanner([]);
    assert.equal(repositoryScanResult.status, 0, repositoryScanResult.stdout + repositoryScanResult.stderr);
    assert.match(repositoryScanResult.stdout, /TỔNG: CHẮC = 0 · NGHI VẤN = 0/);
  } finally {
    fileSystem.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});
