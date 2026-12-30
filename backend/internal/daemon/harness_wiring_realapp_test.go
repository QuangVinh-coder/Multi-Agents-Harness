package daemon

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func envValueFromList(env []string, key string) string {
	prefix := key + "="
	for _, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			return strings.TrimPrefix(entry, prefix)
		}
	}
	return ""
}

func TestHarnessVerifyQARealApp_AutoCapturesGroundTruthHarnessRunnerEvidence(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	store, err := openStore(config.Config{DataDir: dataDir}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	sid := seedDaemonHarnessSession(t, store, worktree, baseRev)
	const pid = domain.ProjectID("proj-restart")

	if _, err := store.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		VerificationProfile: sqlitestore.HarnessVerificationProfileGoDaemon,
	}); err != nil {
		t.Fatalf("upsert policy: %v", err)
	}
	if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    sid,
		Scope:        "backend/**",
		Role:         "EXECUTOR",
		Model:        "gpt-6.2-sol",
		OwnerOLID:    "OL-2026-12-21-REALAPP",
		Phase:        sqlitestore.HarnessPhase2,
		BaseRevision: baseRev,
	}); err != nil {
		t.Fatalf("upsert grant: %v", err)
	}
	if err := store.SetProjectRealAppTestCommand(ctx, pid, "go test ./internal/httpd -run TestSmoke"); err != nil {
		t.Fatalf("set realAppTestCmd: %v", err)
	}

	svcFile := filepath.Join(worktree, "backend", "internal", "service", "health.go")
	if err := os.MkdirAll(filepath.Dir(svcFile), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(svcFile, []byte("package service\nfunc Healthy() bool { return true }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"add", "backend/internal/service/health.go"}, {"commit", "-m", "add health check"}} {
		cmd := exec.Command("git", append([]string{"-C", worktree}, args...)...)
		if out, gErr := cmd.CombinedOutput(); gErr != nil {
			t.Fatalf("git %v: %v\n%s", args, gErr, string(out))
		}
	}
	revOut, err := exec.Command("git", "-C", worktree, "rev-parse", "HEAD").CombinedOutput()
	if err != nil {
		t.Fatalf("git rev-parse HEAD: %v\n%s", err, string(revOut))
	}
	newRev := strings.TrimSpace(string(revOut))

	const runID = "run-v2-evidence-1"
	round, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:        sid,
		RunID:            runID,
		Stage:            sqlitestore.HarnessStageQA,
		Revision:         newRev,
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "agy",
		ReviewerModel:    "gemini-4-carbon-high",
	})
	if err != nil {
		t.Fatalf("acquire run: %v", err)
	}

	shotBytes := []byte("\x89PNG\r\n\x1a\nfake-browser-capture-bytes")
	shotSum := sha256.Sum256(shotBytes)
	wantShotSHA := hex.EncodeToString(shotSum[:])

	acidBytes := []byte(`{"threads":16,"conflicts":0,"passed":true}`)
	acidSum := sha256.Sum256(acidBytes)
	wantAcidSHA := hex.EncodeToString(acidSum[:])

	var observedEvDir, observedRev, observedDataDir string
	verifyFn := buildHarnessVerifyQARealAppFnWithRunner(store, func(
		_ context.Context, _ string, _, testCmd string, env []string, _ time.Duration, _ func(int),
	) (harnessloop.LintTestResult, error) {
		observedEvDir = envValueFromList(env, envHarnessEvidenceDir)
		observedRev = envValueFromList(env, envHarnessRevision)
		observedDataDir = envValueFromList(env, "AO_DATA_DIR")

		if observedEvDir == "" {
			t.Fatalf("expected %s to be passed in env", envHarnessEvidenceDir)
		}
		if err := os.WriteFile(filepath.Join(observedEvDir, "board_view.png"), shotBytes, 0o644); err != nil {
			return harnessloop.LintTestResult{}, err
		}
		nestedDir := filepath.Join(observedEvDir, "reports")
		if err := os.MkdirAll(nestedDir, 0o755); err != nil {
			return harnessloop.LintTestResult{}, err
		}
		if err := os.WriteFile(filepath.Join(nestedDir, "acid_race_summary.json"), acidBytes, 0o644); err != nil {
			return harnessloop.LintTestResult{}, err
		}
		// Zero-byte file must be ignored by auto-capture.
		if err := os.WriteFile(filepath.Join(observedEvDir, "empty.log"), nil, 0o644); err != nil {
			return harnessloop.LintTestResult{}, err
		}
		return harnessloop.LintTestResult{
			Passed: true,
			Output: "[PASS] " + testCmd + " ok",
		}, nil
	}, dataDir)

	err = verifyFn(ctx, harnessloop.QARequest{
		SessionID:           sid,
		RunID:               runID,
		QARoundID:           round.ID,
		GuildID:             "guild.netcode_backend",
		VerificationProfile: sqlitestore.HarnessVerificationProfileGoDaemon,
		Revision:            newRev,
		WorktreePath:        worktree,
	}, harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass})
	if err != nil {
		t.Fatalf("verifyFn returned error: %v", err)
	}

	wantEvDir := filepath.Join(dataDir, "harness-runner-evidence", string(pid), runID)
	if filepath.Clean(observedEvDir) != filepath.Clean(wantEvDir) {
		t.Fatalf("AO_HARNESS_EVIDENCE_DIR = %q, want %q", observedEvDir, wantEvDir)
	}
	if observedRev != newRev {
		t.Fatalf("AO_HARNESS_REVISION = %q, want %q", observedRev, newRev)
	}
	if observedDataDir == "" || filepath.Clean(observedDataDir) == filepath.Clean(dataDir) {
		t.Fatalf("expected isolated temp AO_DATA_DIR != %q, got %q", dataDir, observedDataDir)
	}

	// Query SQLite evidence artifacts and verify every captured artifact has real sha256 + harness_runner producer.
	arts, err := store.ListHarnessEvidenceArtifactsForSession(ctx, sid, newRev)
	if err != nil {
		t.Fatalf("ListHarnessEvidenceArtifactsForSession: %v", err)
	}
	if len(arts) != 3 {
		t.Fatalf("expected 3 registered harness_runner artifacts (report + png + acid json, excluding empty.log), got %d: %+v", len(arts), arts)
	}

	byKind := make(map[string]sqlitestore.HarnessEvidenceArtifact, len(arts))
	for _, a := range arts {
		if a.Producer != sqlitestore.HarnessEvidenceProducerHarnessRunner {
			t.Fatalf("artifact %s (%s) producer = %q, want %q", a.Kind, a.FilePath, a.Producer, sqlitestore.HarnessEvidenceProducerHarnessRunner)
		}
		if a.VerifiedRevision != newRev || a.RunID != runID || a.RoundID != round.ID {
			t.Fatalf("artifact fencing mismatch: %+v", a)
		}
		// Verify file still exists on disk and sha256 matches real on-disk bytes.
		diskBytes, rErr := os.ReadFile(a.FilePath)
		if rErr != nil {
			t.Fatalf("artifact %s missing on disk at %q: %v", a.Kind, a.FilePath, rErr)
		}
		sum := sha256.Sum256(diskBytes)
		if gotDiskSHA := hex.EncodeToString(sum[:]); gotDiskSHA != a.SHA256 {
			t.Fatalf("artifact %s sha256 mismatch: db=%s disk=%s", a.Kind, a.SHA256, gotDiskSHA)
		}
		byKind[a.Kind] = a
	}

	reportArt, ok := byKind[realAppRunnerReportKind]
	if !ok {
		t.Fatalf("missing %s artifact in %+v", realAppRunnerReportKind, byKind)
	}
	var report harnessRunnerEvidenceReport
	rawReport, err := os.ReadFile(reportArt.FilePath)
	if err != nil {
		t.Fatalf("read report file: %v", err)
	}
	if err := json.Unmarshal(rawReport, &report); err != nil {
		t.Fatalf("unmarshal report json: %v", err)
	}
	if report.ExitCode != 0 || !report.Passed || report.Revision != newRev || !strings.Contains(report.OutputTail, "[PASS]") {
		t.Fatalf("unexpected realapp_runner_report.json payload: %+v", report)
	}

	shotArt, ok := byKind["browser_screenshot"]
	if !ok || shotArt.SHA256 != wantShotSHA || shotArt.MimeType != "image/png" {
		t.Fatalf("expected browser_screenshot with sha %s, got %+v", wantShotSHA, shotArt)
	}
	acidArt, ok := byKind[sqlitestore.HarnessEvidenceACIDRaceReport]
	if !ok || acidArt.SHA256 != wantAcidSHA {
		t.Fatalf("expected acid_race_report with sha %s, got %+v", wantAcidSHA, acidArt)
	}

	// Verify failing run still captures realapp_runner_report.json with exitCode=1 and Producer=harness_runner.
	if _, err := store.ReleaseHarnessRunLock(ctx, sid, runID); err != nil {
		t.Fatalf("release first run lock: %v", err)
	}
	failRunID := "run-v2-evidence-fail"
	failRound, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sid, RunID: failRunID, Stage: sqlitestore.HarnessStageQA, Revision: newRev,
		ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol",
		ReviewerProvider: "agy", ReviewerModel: "gemini-4-carbon-high",
	})
	if err != nil {
		t.Fatalf("acquire fail run: %v", err)
	}
	failVerify := buildHarnessVerifyQARealAppFnWithRunner(store, func(
		_ context.Context, _ string, _, _ string, _ []string, _ time.Duration, _ func(int),
	) (harnessloop.LintTestResult, error) {
		return harnessloop.LintTestResult{Passed: false, Output: "FAIL: smoke assertion failed"}, nil
	}, dataDir)
	if failErr := failVerify(ctx, harnessloop.QARequest{
		SessionID: sid, RunID: failRunID, QARoundID: failRound.ID,
		VerificationProfile: sqlitestore.HarnessVerificationProfileGoDaemon,
		Revision:            newRev, WorktreePath: worktree,
	}, harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass}); failErr == nil {
		t.Fatal("expected failing realAppTestCmd to return error")
	}
	failArts, err := store.ListHarnessEvidenceArtifactsForRun(ctx, sid, failRunID)
	if err != nil || len(failArts) != 1 {
		t.Fatalf("expected 1 failure report artifact for %s, got len=%d err=%v", failRunID, len(failArts), err)
	}
	if failArts[0].Producer != sqlitestore.HarnessEvidenceProducerHarnessRunner || failArts[0].Kind != realAppRunnerReportKind {
		t.Fatalf("unexpected failure artifact metadata: %+v", failArts[0])
	}
	rawFailReport, err := os.ReadFile(failArts[0].FilePath)
	if err != nil {
		t.Fatalf("read failure report: %v", err)
	}
	var failRep harnessRunnerEvidenceReport
	if err := json.Unmarshal(rawFailReport, &failRep); err != nil {
		t.Fatalf("unmarshal failure report: %v", err)
	}
	if failRep.ExitCode != 1 || failRep.Passed || !strings.Contains(failRep.OutputTail, "smoke assertion failed") {
		t.Fatalf("unexpected failure report payload: %+v", failRep)
	}
}

func TestCommandShellRealAppUsesRunPackBeforePolicy(test *testing.T) {
	requestContext := test.Context()
	fixture := newRealAppFixture(test, nil)
	shell := "sh"
	command := "echo first; sh -c 'exit 7'; echo never"
	if runtime.GOOS == "windows" {
		shell = "powershell"
		command = "Write-Output first; cmd /c exit 7; Write-Output never"
	}
	directory := filepath.Join(fixture.worktree, ".agents", "packs")
	require.NoError(test, os.MkdirAll(directory, 0o755))
	definition := "id: generic\nverification:\n  defaultCommands:\n    shell: " + shell + "\n"
	require.NoError(test, os.WriteFile(filepath.Join(directory, "generic.yaml"), []byte(definition), 0o600))
	_, policyError := fixture.store.UpsertHarnessProjectPolicy(requestContext, sqlitestore.UpsertHarnessProjectPolicyInput{ProjectID: realAppProject, PackID: "go-daemon"})
	require.NoError(test, policyError)
	require.NoError(test, fixture.store.SetProjectRealAppTestCommand(requestContext, realAppProject, command))
	revision, _, revisionError := harnessloop.ComputeWorktreeRevision(requestContext, fixture.worktree)
	require.NoError(test, revisionError)
	fixture.req.PackID = "generic"
	fixture.req.Revision = revision
	verify := buildHarnessVerifyQARealAppFn(fixture.store, fixture.dataDir)
	checkError := verify(requestContext, fixture.req, harnessloop.QAResult{})
	require.ErrorContains(test, checkError, "first")
	require.NotContains(test, checkError.Error(), "never")

	integrate := buildHarnessIntegratedUATFnWithReviewer(fixture.store, nil, nil, nil, nil, fixture.dataDir)
	invocation := harnessloop.IntegratedUATInvocation{ProjectID: realAppProject, PackID: "generic", WorkspaceRoot: fixture.worktree, BatchID: "shell-batch", Revision: revision}
	output, integrationError := integrate(requestContext, invocation)
	require.NoError(test, integrationError)
	require.False(test, output.Passed)
	require.Contains(test, output.Summary, "first")
	require.NotContains(test, output.Summary, "never")
	require.NoError(test, fixture.store.SetProjectRealAppTestCommand(requestContext, realAppProject, "echo first; echo last"))
	output, integrationError = integrate(requestContext, invocation)
	require.NoError(test, integrationError)
	require.True(test, output.Passed, output.Summary)
}

func TestCommandShellRunAdmissionChecksSavedAndRequestedCommands(test *testing.T) {
	requestContext := test.Context()
	fixture := newRealAppFixture(test, nil)
	const batchID = "shell-admission"
	seedSpecialistTask(test, fixture.store, realAppProject, batchID)
	coordinator := &harnessloop.Coordinator{Store: fixture.store, ReadOnlyChecker: fakeReadOnlyChecker{}}
	defaults, defaultsError := buildHarnessStudioDAGDefaults(fixture.store, coordinator, nil, fakeReadOnlyChecker{}, nil, nil)
	require.NoError(test, defaultsError)
	service := buildHarnessStudioDAGRunner(requestContext, fixture.store, coordinator, defaults, nil, nil, slog.New(slog.DiscardHandler))
	request := controllers.StartUnifiedRunInput{ProjectID: realAppProject, BatchID: batchID, Preset: sqlitestore.HarnessUnifiedPresetStandard, PackID: "generic"}
	const incompatible = "echo $global:LASTEXITCODE"
	for _, label := range []string{"lintCmd", "testCmd", "realAppTestCmd", "holdoutVerificationCmd", "request"} {
		commands := map[string]string{"lintCmd": "echo valid"}
		commands[label] = incompatible
		request.TestCmd = commands["request"]
		require.NoError(test, fixture.store.SetProjectHarnessCommands(requestContext, realAppProject, commands["lintCmd"], commands["testCmd"]))
		require.NoError(test, fixture.store.SetProjectRealAppTestCommand(requestContext, realAppProject, commands["realAppTestCmd"]))
		_, policyError := fixture.store.UpsertHarnessProjectPolicy(requestContext, sqlitestore.UpsertHarnessProjectPolicyInput{
			ProjectID: realAppProject, HoldoutVerificationDir: test.TempDir(), HoldoutVerificationCmd: commands["holdoutVerificationCmd"],
		})
		require.NoError(test, policyError)
		_, startError := service.StartUnifiedRun(requestContext, request)
		require.ErrorIs(test, startError, harnessloop.ErrCommandShellMismatch, label)
	}
	runs, listError := fixture.store.ListHarnessUnifiedRuns(requestContext, realAppProject, 1)
	require.NoError(test, listError)
	require.Empty(test, runs)
}

func TestInferHarnessRunnerEvidenceKind_RespectsProfileAndSlugs(t *testing.T) {
	cases := []struct {
		relPath string
		profile string
		want    string
	}{
		{"realapp_runner_report.json", "go-daemon", "realapp_runner_report"},
		{"capture.png", "unity-3d-studio", sqlitestore.HarnessEvidencePlaymodeScreenshot},
		{"capture.png", "go-daemon", "browser_screenshot"},
		{"capture.webp", "web", "browser_screenshot"},
		{"nested/acid_race_16t.json", "go-daemon", sqlitestore.HarnessEvidenceACIDRaceReport},
		{"nested/junit_results.xml", "go-daemon", "test_report"},
		{"nested/runner.log", "generic", "test_report"},
	}
	for _, tc := range cases {
		got := inferHarnessRunnerEvidenceKind(tc.relPath, tc.profile)
		if got != tc.want {
			t.Errorf("inferHarnessRunnerEvidenceKind(%q, %q) = %q, want %q", tc.relPath, tc.profile, got, tc.want)
		}
		if !sqlitestore.IsValidHarnessEvidenceKind(got) {
			t.Errorf("inferred kind %q failed store.IsValidHarnessEvidenceKind", got)
		}
	}
}
