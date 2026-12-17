package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	sessionsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/session"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type fakeHarnessRestartLauncher struct {
	mu           sync.Mutex
	aliveHandles map[string]bool // keyed by handleID + "|" + launchID
	blockDestroy map[string]bool // keyed by handleID
	aliveCalls   []string        // recorded handleID + "|" + launchID
	spawned      chan reviewcore.LaunchSpec
	spawnHandle  string
	spawnLaunch  string
}

func newFakeHarnessRestartLauncher() *fakeHarnessRestartLauncher {
	return &fakeHarnessRestartLauncher{
		aliveHandles: make(map[string]bool),
		blockDestroy: make(map[string]bool),
		spawned:      make(chan reviewcore.LaunchSpec, 4),
	}
}

func (f *fakeHarnessRestartLauncher) InterfaceMode(domain.ReviewerHarness) domain.ReviewerInterfaceMode {
	return domain.ReviewerInterfaceChat
}

func (f *fakeHarnessRestartLauncher) Preflight(context.Context, domain.ReviewerHarness, string, ...domain.ReviewerInterfaceMode) error {
	return nil
}

func (f *fakeHarnessRestartLauncher) Spawn(_ context.Context, spec reviewcore.LaunchSpec) (reviewcore.LaunchResult, error) {
	f.mu.Lock()
	handle := f.spawnHandle
	if handle == "" {
		handle = "review-chat:" + spec.ReviewSessionID
	}
	launch := f.spawnLaunch
	if launch == "" {
		launch = spec.LaunchID
	}
	f.aliveHandles[handle+"|"+launch] = true
	f.mu.Unlock()
	select {
	case f.spawned <- spec:
	default:
	}
	return reviewcore.LaunchResult{
		HandleID: handle,
		LaunchID: launch,
	}, nil
}

func (f *fakeHarnessRestartLauncher) RestoreTerminal(context.Context, reviewcore.LaunchSpec) (reviewcore.LaunchResult, error) {
	return reviewcore.LaunchResult{}, nil
}

func (f *fakeHarnessRestartLauncher) Notify(context.Context, string, reviewcore.LaunchSpec) error {
	return nil
}

func (f *fakeHarnessRestartLauncher) Alive(_ context.Context, handleID, launchID string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := handleID + "|" + launchID
	f.aliveCalls = append(f.aliveCalls, key)
	return f.aliveHandles[key], nil
}

func (f *fakeHarnessRestartLauncher) Reusable(domain.ReviewerHarness) bool { return false }

func (f *fakeHarnessRestartLauncher) Cancel(context.Context, string, domain.ReviewerHarness) error {
	return nil
}

func (f *fakeHarnessRestartLauncher) Destroy(_ context.Context, handleID string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.blockDestroy[handleID] {
		return nil
	}
	prefix := handleID + "|"
	for k := range f.aliveHandles {
		if strings.HasPrefix(k, prefix) {
			delete(f.aliveHandles, k)
		}
	}
	return nil
}

func initTestGitWorktree(t *testing.T) (string, string) {
	t.Helper()
	dir := t.TempDir()
	runGit := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, string(out))
		}
		return strings.TrimSpace(string(out))
	}
	runGit("init")
	runGit("config", "user.email", "test@example.com")
	runGit("config", "user.name", "Test")
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("init\n"), 0o644); err != nil {
		t.Fatalf("write README: %v", err)
	}
	runGit("add", ".")
	runGit("commit", "-m", "init")
	headSHA := runGit("rev-parse", "HEAD")
	return dir, headSHA
}

func seedDaemonHarnessSession(t *testing.T, store *sqlitestore.Store, worktree, baseRev string) domain.SessionID {
	t.Helper()
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	if err := store.UpsertProject(ctx, domain.ProjectRecord{
		ID:           "proj-restart",
		Path:         worktree,
		RegisteredAt: now,
	}); err != nil {
		t.Fatalf("upsert project: %v", err)
	}
	if err := store.SetProjectHarnessCommands(ctx, "proj-restart", "echo lint", "echo test"); err != nil {
		t.Fatalf("set project harness commands: %v", err)
	}
	if _, err := store.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeApp,
		Role:      "EXECUTOR",
		Provider:  "codex",
		Model:     "gpt-6.2-sol",
	}); err != nil {
		t.Fatalf("upsert executor role: %v", err)
	}
	if _, err := store.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeApp,
		Role:      "TESTER",
		Provider:  "codex",
		Model:     "gpt-6-luna",
	}); err != nil {
		t.Fatalf("upsert tester role: %v", err)
	}
	sess, err := store.CreateSession(ctx, domain.SessionRecord{
		ProjectID:        "proj-restart",
		Kind:             domain.KindWorker,
		Harness:          domain.HarnessCodex,
		Activity:         domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:         domain.SessionMetadata{Branch: "feat/restart", WorkspacePath: worktree},
		AutoInjectReview: true,
		AutoInjectCI:     true,
		CreatedAt:        now,
		UpdatedAt:        now,
	})
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sess.ID,
		Scope:     "backend/internal/daemon",
		Role:      "EXECUTOR",
		Model:     "gpt-6.2-sol",
		OwnerOLID: "OL-TEST-RESTART",
		Phase:     sqlitestore.HarnessPhase2,
	}); err != nil {
		t.Fatalf("upsert grant: %v", err)
	}
	if _, err := store.ApproveHarnessGrantWithBaseRevision(ctx, sess.ID, "approved", baseRev); err != nil {
		t.Fatalf("approve grant: %v", err)
	}
	return sess.ID
}

func TestHarnessRestartRecovery_ChecksPersistedReviewerHandleAndBlocksUntilStopped(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	sessionID := seedDaemonHarnessSession(t, store, worktree, baseRev)

	const (
		oldRunID          = "run-old-restart-1"
		exactReviewSessID = "harness-qa-" + "custom-round-tag"
		exactHandle       = "review-chat:" + exactReviewSessID
		exactLaunchID     = "launch-exact-98765"
	)

	// Simulate an interrupted QA run with exact persisted reviewer handles.
	if _, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     oldRunID,
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
	}); err != nil {
		t.Fatalf("acquire run lock: %v", err)
	}
	if _, err := store.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:        sessionID,
		RunID:            oldRunID,
		NextStage:        sqlitestore.HarnessStageQA,
		ExpectedRevision: "rev-1",
	}); err != nil {
		t.Fatalf("transition to QA: %v", err)
	}
	if err := store.UpdateActiveHarnessRuntime(ctx, sessionID, oldRunID, exactHandle, exactLaunchID, exactReviewSessID); err != nil {
		t.Fatalf("update active harness runtime: %v", err)
	}

	launcher := newFakeHarnessRestartLauncher()
	launcher.mu.Lock()
	launcher.aliveHandles[exactHandle+"|"+exactLaunchID] = true
	launcher.blockDestroy[exactHandle] = true
	launcher.mu.Unlock()

	coord := &harnessloop.Coordinator{
		Store:               store,
		ConfirmRunStoppedFn: buildHarnessConfirmRunStoppedFn("", launcher, nil, nil, nil),
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(pid int)) (harnessloop.LintTestResult, error) {
			return harnessloop.LintTestResult{Passed: true, Digest: "ok"}, nil
		},
		DefaultAutoQAFn: func(context.Context, harnessloop.QARequest) (harnessloop.QAResult, error) {
			return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}

	// 1. On daemon restart while old QA handle is still alive:
	//    ReconcileOnStartup must check exact handle+launchID, keep lock held, and record reason.
	reconciled, err := coord.ReconcileOnStartup(ctx)
	if err != nil {
		t.Fatalf("ReconcileOnStartup (alive): %v", err)
	}
	if len(reconciled) != 0 {
		t.Fatalf("expected 0 reconciled sessions while QA handle is alive, got %v", reconciled)
	}

	launcher.mu.Lock()
	calls := append([]string(nil), launcher.aliveCalls...)
	launcher.mu.Unlock()
	wantKey := exactHandle + "|" + exactLaunchID
	foundExactCall := false
	for _, c := range calls {
		if c == wantKey {
			foundExactCall = true
			break
		}
	}
	if !foundExactCall {
		t.Fatalf("expected Alive to be called with exact %q, got %v", wantKey, calls)
	}

	snap, err := store.GetHarnessReviewSnapshot(ctx, sessionID)
	if err != nil {
		t.Fatalf("get snapshot (alive): %v", err)
	}
	if snap.State.ActiveRunID != oldRunID {
		t.Fatalf("expected lock to stay held (%q), got %q", oldRunID, snap.State.ActiveRunID)
	}
	if !strings.Contains(snap.State.NeedsYouReason, exactHandle) {
		t.Fatalf("expected NeedsYouReason to mention %q, got %q", exactHandle, snap.State.NeedsYouReason)
	}

	// 2. New run must be blocked while old QA handle is still alive.
	_, err = coord.TriggerReview(ctx, harnessloop.TriggerReviewInput{
		SessionID:        sessionID,
		WorktreePath:     worktree,
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "codex",
		ReviewerModel:    "gpt-6-luna",
	})
	if !errors.Is(err, sqlitestore.ErrHarnessRunBusy) {
		t.Fatalf("expected ErrHarnessRunBusy while old QA handle is alive, got %v", err)
	}

	// 3. Once the old QA handle stops, ReconcileOnStartup releases the lock and allows re-running.
	launcher.mu.Lock()
	launcher.blockDestroy[exactHandle] = false
	delete(launcher.aliveHandles, wantKey)
	launcher.mu.Unlock()

	reconciled, err = coord.ReconcileOnStartup(ctx)
	if err != nil {
		t.Fatalf("ReconcileOnStartup (stopped): %v", err)
	}
	if len(reconciled) != 1 || reconciled[0] != sessionID {
		t.Fatalf("expected [%s] reconciled after QA handle stopped, got %v", sessionID, reconciled)
	}

	snap, err = store.GetHarnessReviewSnapshot(ctx, sessionID)
	if err != nil {
		t.Fatalf("get snapshot (stopped): %v", err)
	}
	if snap.State.ActiveRunID != "" || snap.State.ActiveReviewerHandle != "" || snap.State.ActiveLaunchID != "" || snap.State.ActiveReviewSessionID != "" {
		t.Fatalf("expected runtime handle and lock cleared after reconcile, got %+v", snap.State)
	}

	res, err := coord.TriggerReview(ctx, harnessloop.TriggerReviewInput{
		SessionID:        sessionID,
		WorktreePath:     worktree,
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "codex",
		ReviewerModel:    "gpt-6-luna",
	})
	if err != nil {
		t.Fatalf("TriggerReview after QA handle stopped: %v", err)
	}
	if res.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass {
		t.Fatalf("expected QA_PASS after re-run, got %+v", res.State)
	}
}

func TestHarnessAutoQA_PersistsReviewerRuntimeHandles(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	sessionID := seedDaemonHarnessSession(t, store, worktree, baseRev)

	const runID = "run-autoqa-persist-1"
	if _, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     runID,
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
	}); err != nil {
		t.Fatalf("acquire run lock: %v", err)
	}
	if _, err := store.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:        sessionID,
		RunID:            runID,
		NextStage:        sqlitestore.HarnessStageQA,
		ExpectedRevision: "rev-1",
	}); err != nil {
		t.Fatalf("transition to QA: %v", err)
	}

	launcher := newFakeHarnessRestartLauncher()
	autoQA := buildHarnessAutoQAFn(store, launcher, nil, nil)

	type qaOutcome struct {
		res harnessloop.QAResult
		err error
	}
	done := make(chan qaOutcome, 1)
	go func() {
		res, qErr := autoQA(ctx, harnessloop.QARequest{
			SessionID:        sessionID,
			RunID:            runID,
			Revision:         "rev-1",
			WorktreePath:     worktree,
			ReviewerProvider: "codex",
			ReviewerModel:    "gpt-6-luna",
		})
		done <- qaOutcome{res: res, err: qErr}
	}()

	var spawnedSpec reviewcore.LaunchSpec
	select {
	case spawnedSpec = <-launcher.spawned:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for launcher.Spawn")
	}

	// Poll briefly for UpdateActiveHarnessRuntime right after Spawn.
	deadline := time.Now().Add(3 * time.Second)
	var snap sqlitestore.HarnessReviewSnapshot
	for time.Now().Before(deadline) {
		snap, err = store.GetHarnessReviewSnapshot(ctx, sessionID)
		if err == nil && snap.State.ActiveReviewerHandle != "" {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	wantHandle := "review-chat:" + spawnedSpec.ReviewSessionID
	if snap.State.ActiveReviewerHandle != wantHandle ||
		snap.State.ActiveLaunchID != spawnedSpec.LaunchID ||
		snap.State.ActiveReviewSessionID != spawnedSpec.ReviewSessionID {
		t.Fatalf("persisted runtime handles mismatch: got=(handle=%q, launch=%q, reviewSess=%q), want=(%q, %q, %q)",
			snap.State.ActiveReviewerHandle, snap.State.ActiveLaunchID, snap.State.ActiveReviewSessionID,
			wantHandle, spawnedSpec.LaunchID, spawnedSpec.ReviewSessionID)
	}

	if _, err := store.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            runID,
		ExpectedRevision: "rev-1",
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "passed",
	}); err != nil {
		t.Fatalf("complete harness run: %v", err)
	}

	select {
	case out := <-done:
		if out.err != nil {
			t.Fatalf("autoQA returned error: %v", out.err)
		}
		if out.res.Status != sqlitestore.HarnessRoundStatusPass {
			t.Fatalf("expected PASS, got %+v", out.res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for autoQA to return")
	}
}

func TestHarnessRealQACLIHelper(t *testing.T) {
	if os.Getenv("AO_HARNESS_QA_CLI_HELPER") != "1" {
		return
	}
	time.Sleep(30 * time.Second)
}

func TestHarnessRestartRecovery_RealQACLIProcessBlocksUntilStopped(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	store, err := openStore(config.Config{DataDir: dataDir}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	sessionID := seedDaemonHarnessSession(t, store, worktree, baseRev)

	const (
		oldRunID          = "run-real-qa-restart-1"
		exactReviewSessID = "harness-qa-real-cli-round-1"
		exactHandle       = "review-chat:" + exactReviewSessID
		exactLaunchID     = "launch-real-qa-12345"
	)

	// Start a real child process simulating a live QA CLI persistent host.
	cmd := exec.Command(os.Args[0], "-test.run=^TestHarnessRealQACLIHelper$")
	cmd.Env = append(os.Environ(), "AO_HARNESS_QA_CLI_HELPER=1")
	if err := cmd.Start(); err != nil {
		t.Fatalf("start real QA CLI helper: %v", err)
	}
	qaExited := false
	t.Cleanup(func() {
		if !qaExited && cmd.Process != nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})

	now := time.Now().UTC()
	if err := store.UpsertReview(ctx, domain.Review{
		ID:                     exactReviewSessID,
		SessionID:              sessionID,
		ProjectID:              "proj-restart",
		Harness:                "codex-qa-real",
		InterfaceMode:          domain.ReviewerInterfaceChat,
		ProviderConversationID: "conv-real-qa-1",
		CreatedAt:              now,
		UpdatedAt:              now,
	}); err != nil {
		t.Fatalf("upsert review: %v", err)
	}

	hostDir := filepath.Join(dataDir, "chat-hosts", "review-"+exactReviewSessID)
	if err := os.MkdirAll(hostDir, 0o700); err != nil {
		t.Fatalf("mkdir hostDir: %v", err)
	}
	descBytes, err := json.Marshal(persistenthost.Descriptor{
		Version:   persistenthost.ProtocolVersion,
		SessionID: "review-" + exactReviewSessID,
		Address:   "127.0.0.1:0",
		Token:     "test-token",
		PID:       cmd.Process.Pid,
		StartedAt: now,
	})
	if err != nil {
		t.Fatalf("marshal descriptor: %v", err)
	}
	if err := os.WriteFile(filepath.Join(hostDir, "host.json"), descBytes, 0o600); err != nil {
		t.Fatalf("write host.json: %v", err)
	}

	if _, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     oldRunID,
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  "rev-1",
	}); err != nil {
		t.Fatalf("acquire run lock: %v", err)
	}
	if _, err := store.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:        sessionID,
		RunID:            oldRunID,
		NextStage:        sqlitestore.HarnessStageQA,
		ExpectedRevision: "rev-1",
	}); err != nil {
		t.Fatalf("transition to QA: %v", err)
	}
	if err := store.UpdateActiveHarnessRuntime(ctx, sessionID, oldRunID, exactHandle, exactLaunchID, exactReviewSessID); err != nil {
		t.Fatalf("update active harness runtime: %v", err)
	}

	// Simulate daemon restart: persistent host reconcile runs first, then ReconcileOnStartup.
	// Even with a launcher whose in-memory controller is missing (Alive == false),
	// ConfirmRunStoppedFn must check the real persistent host PID on dataDir and keep the lock held.
	if err := reconcilePersistentChatHosts(ctx, dataDir, store); err != nil {
		t.Fatalf("reconcilePersistentChatHosts: %v", err)
	}

	launcher := newFakeHarnessRestartLauncher()
	coord := &harnessloop.Coordinator{
		Store:               store,
		ConfirmRunStoppedFn: buildHarnessConfirmRunStoppedFn(dataDir, launcher, nil, nil, nil),
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(pid int)) (harnessloop.LintTestResult, error) {
			return harnessloop.LintTestResult{Passed: true, Digest: "ok"}, nil
		},
		DefaultAutoQAFn: func(context.Context, harnessloop.QARequest) (harnessloop.QAResult, error) {
			return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}

	reconciled, err := coord.ReconcileOnStartup(ctx)
	if err != nil {
		t.Fatalf("ReconcileOnStartup (real QA CLI alive): %v", err)
	}
	if len(reconciled) != 0 {
		t.Fatalf("expected 0 reconciled sessions while real QA CLI is alive, got %v", reconciled)
	}

	_, err = coord.TriggerReview(ctx, harnessloop.TriggerReviewInput{
		SessionID:        sessionID,
		WorktreePath:     worktree,
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "codex",
		ReviewerModel:    "gpt-6-luna",
	})
	if !errors.Is(err, sqlitestore.ErrHarnessRunBusy) {
		t.Fatalf("expected ErrHarnessRunBusy while real QA CLI is alive, got %v", err)
	}

	// Stop the real QA CLI process and re-run ReconcileOnStartup.
	if err := cmd.Process.Kill(); err != nil {
		t.Fatalf("kill real QA CLI helper: %v", err)
	}
	_ = cmd.Wait()
	qaExited = true

	reconciled, err = coord.ReconcileOnStartup(ctx)
	if err != nil {
		t.Fatalf("ReconcileOnStartup (real QA CLI stopped): %v", err)
	}
	if len(reconciled) != 1 || reconciled[0] != sessionID {
		t.Fatalf("expected [%s] reconciled after real QA CLI stopped, got %v", sessionID, reconciled)
	}

	res, err := coord.TriggerReview(ctx, harnessloop.TriggerReviewInput{
		SessionID:        sessionID,
		WorktreePath:     worktree,
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "codex",
		ReviewerModel:    "gpt-6-luna",
	})
	if err != nil {
		t.Fatalf("TriggerReview after real QA CLI stopped: %v", err)
	}
	if res.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass {
		t.Fatalf("expected QA_PASS after re-run, got %+v", res.State)
	}
}

func TestHarnessFullAuto_RestartRecovery_ResumesAfterOldRunStopped(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	sDone := seedDaemonHarnessSession(t, store, worktree, baseRev)
	sPending := seedDaemonHarnessSession(t, store, worktree, baseRev)

	// Mark sDone completed and sPending interrupted after InitialExecDone=true.
	if err := store.MarkHarnessInitialExecDone(ctx, sPending, baseRev); err != nil {
		t.Fatalf("mark initial exec done: %v", err)
	}
	if _, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:        sPending,
		RunID:            "run-pre-boot-fa",
		Stage:            sqlitestore.HarnessStageQA,
		Revision:         baseRev,
		LintCmd:          "echo ok",
		TestCmd:          "echo ok",
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "codex",
		ReviewerModel:    "gpt-6-luna",
	}); err != nil {
		t.Fatalf("acquire pre-boot run: %v", err)
	}

	batchSnap, err := store.CreateHarnessFullAutoRun(ctx, sqlitestore.CreateHarnessFullAutoRunInput{
		ID:        "batch-restart-1",
		ProjectID: "proj-restart",
		Mode:      sqlitestore.FullAutoModeUntilDone,
		Items: []sqlitestore.CreateHarnessFullAutoItemInput{
			{SessionID: sDone, WorktreePath: worktree, SeqOrder: 1},
			{SessionID: sPending, WorktreePath: worktree, SeqOrder: 2},
		},
	})
	if err != nil {
		t.Fatalf("create batch: %v", err)
	}
	if _, err := store.CompleteFullAutoItem(ctx, batchSnap.Run.ID, sDone, sqlitestore.FullAutoItemDone, ""); err != nil {
		t.Fatalf("mark sDone DONE: %v", err)
	}

	var initCalls int
	coord := &harnessloop.Coordinator{
		Store: store,
		ConfirmRunStoppedFn: func(_ context.Context, _ sqlitestore.HarnessReviewState) (bool, string) {
			return true, ""
		},
		DefaultInitialExecFn: func(_ context.Context, _ harnessloop.InitialExecRequest) error {
			initCalls++
			return nil
		},
		RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (harnessloop.LintTestResult, error) {
			return harnessloop.LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(_ context.Context, _ harnessloop.QARequest) (harnessloop.QAResult, error) {
			return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}

	preBoot, err := coord.CaptureStartupRuns(ctx)
	if err != nil {
		t.Fatalf("CaptureStartupRuns: %v", err)
	}
	if _, err := coord.ReconcileCapturedRuns(ctx, preBoot); err != nil {
		t.Fatalf("ReconcileCapturedRuns: %v", err)
	}

	mgr := &harnessloop.FullAutoManager{Store: store, Coordinator: coord}
	if err := mgr.RecoverOnStartup(ctx); err != nil {
		t.Fatalf("RecoverOnStartup: %v", err)
	}
	mgr.Wait()

	finalSnap, err := mgr.GetLatest(ctx, "proj-restart")
	if err != nil {
		t.Fatalf("GetLatest: %v", err)
	}
	if finalSnap.Run == nil || finalSnap.Run.Status != sqlitestore.FullAutoStatusCompleted || finalSnap.Run.DoneCount != 2 {
		t.Fatalf("expected COMPLETED with DoneCount=2 after recovery, got %+v", finalSnap.Run)
	}
	if initCalls != 0 {
		t.Fatalf("expected 0 InitialExec calls when InitialExecDone=true, got %d", initCalls)
	}
}

func TestHarnessStaleWatcher_SharedWorktreeABC_SkipsSiblingActivityAndCatchesOutsideEdit(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	sA := seedDaemonHarnessSession(t, store, worktree, baseRev)
	sB := seedDaemonHarnessSession(t, store, worktree, baseRev)
	sC := seedDaemonHarnessSession(t, store, worktree, baseRev)

	// Task A finishes QA_PASS at baseRev.
	acqA, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sA, RunID: "run-a", Stage: sqlitestore.HarnessStageQA, Revision: baseRev,
		LintCmd: "echo ok", TestCmd: "echo ok", ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol",
		ReviewerProvider: "codex", ReviewerModel: "gpt-6-luna",
	})
	if err != nil {
		t.Fatalf("acquire A: %v", err)
	}
	if _, err := store.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID: sA, RunID: "run-a", QARoundID: acqA.ID, ExpectedRevision: baseRev,
		Status: sqlitestore.HarnessRoundStatusPass, Summary: "A passed",
	}); err != nil {
		t.Fatalf("complete A: %v", err)
	}

	// Task B starts running on the same worktree and modifies a file mid-turn.
	if _, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sB, RunID: "run-b", Stage: sqlitestore.HarnessStageInit, Revision: baseRev,
		LintCmd: "echo ok", TestCmd: "echo ok", ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol",
		ReviewerProvider: "codex", ReviewerModel: "gpt-6-luna",
	}); err != nil {
		t.Fatalf("acquire B: %v", err)
	}
	if err := os.WriteFile(filepath.Join(worktree, "b.txt"), []byte("wip-b\n"), 0o644); err != nil {
		t.Fatalf("write b.txt: %v", err)
	}

	pendingRevs := make(map[domain.SessionID]string)
	for range 3 {
		runHarnessStaleWatcherTick(ctx, store, slog.New(slog.DiscardHandler), pendingRevs)
	}
	snapA, err := store.GetHarnessReviewSnapshot(ctx, sA)
	if err != nil {
		t.Fatalf("get A snapshot: %v", err)
	}
	if snapA.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass {
		t.Fatalf("expected A to remain QA_PASS while B works on shared worktree, got %s", snapA.State.ReviewStatus)
	}

	// Task B commits handoff and finishes QA_PASS at revB.
	runGit := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = worktree
		out, gErr := cmd.CombinedOutput()
		if gErr != nil {
			t.Fatalf("git %v: %v\n%s", args, gErr, string(out))
		}
		return strings.TrimSpace(string(out))
	}
	runGit("add", "b.txt")
	runGit("commit", "-m", "handoff B")
	revB := runGit("rev-parse", "HEAD")

	if _, err := store.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID: sB, RunID: "run-b", ExpectedRevision: baseRev,
		Status: sqlitestore.HarnessRoundStatusPass, Summary: "B passed",
	}); err != nil {
		t.Fatalf("complete B: %v", err)
	}
	if err := store.MarkHarnessCheckpointRevision(ctx, sB, revB); err != nil {
		t.Fatalf("checkpoint B: %v", err)
	}

	// Even with no active run between B and C, A must NOT be marked STALE because B owns revB via QA_PASS.
	for range 3 {
		runHarnessStaleWatcherTick(ctx, store, slog.New(slog.DiscardHandler), pendingRevs)
	}
	snapA, _ = store.GetHarnessReviewSnapshot(ctx, sA)
	if snapA.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass {
		t.Fatalf("expected A to remain QA_PASS after B handoff, got %s", snapA.State.ReviewStatus)
	}
	if bErr := store.CheckHarnessWorktreeAvailable(ctx, worktree, sC); bErr != nil {
		t.Fatalf("expected C not to be blocked after B handoff, got %v", bErr)
	}

	// Outside modification when no sibling is active MUST still be caught and marked STALE.
	if err := os.WriteFile(filepath.Join(worktree, "outside.txt"), []byte("external\n"), 0o644); err != nil {
		t.Fatalf("write outside.txt: %v", err)
	}
	for range 2 {
		runHarnessStaleWatcherTick(ctx, store, slog.New(slog.DiscardHandler), pendingRevs)
	}
	snapB, err := store.GetHarnessReviewSnapshot(ctx, sB)
	if err != nil {
		t.Fatalf("get B snapshot: %v", err)
	}
	if snapB.State.ReviewStatus != sqlitestore.HarnessReviewStatusStale {
		t.Fatalf("expected B to be marked STALE after outside edit, got %s", snapB.State.ReviewStatus)
	}
}

func TestHarnessVerifyQARealApp_CommittedUIDiff_RunsIsolatedTestCmdAndAllowsSubmitQA(t *testing.T) {
	ctx := context.Background()
	daemonDataDir := t.TempDir()
	t.Setenv("AO_DATA_DIR", daemonDataDir)

	store, err := openStore(config.Config{DataDir: daemonDataDir}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	sid := seedDaemonHarnessSession(t, store, worktree, baseRev)

	if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    sid,
		Scope:        "frontend/**",
		Role:         "EXECUTOR",
		Model:        "gpt-6.2-sol",
		OwnerOLID:    "OL-2026-12-09-TEST",
		Phase:        sqlitestore.HarnessPhase2,
		BaseRevision: baseRev,
	}); err != nil {
		t.Fatalf("upsert grant: %v", err)
	}
	if _, err := store.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", baseRev); err != nil {
		t.Fatalf("approve grant: %v", err)
	}

	// Commit a UI file so git diff HEAD is empty, while git diff <grant.BaseRevision> detects frontend/src/App.tsx.
	uiPath := filepath.Join(worktree, "frontend", "src", "App.tsx")
	if err := os.MkdirAll(filepath.Dir(uiPath), 0o755); err != nil {
		t.Fatalf("mkdir frontend/src: %v", err)
	}
	if err := os.WriteFile(uiPath, []byte("export const App = () => null;\n"), 0o644); err != nil {
		t.Fatalf("write App.tsx: %v", err)
	}
	runGit := func(args ...string) string {
		cmd := exec.Command("git", append([]string{"-C", worktree}, args...)...)
		out, gErr := cmd.CombinedOutput()
		if gErr != nil {
			t.Fatalf("git %v: %v\n%s", args, gErr, string(out))
		}
		return strings.TrimSpace(string(out))
	}
	runGit("add", "frontend/src/App.tsx")
	runGit("commit", "-m", "committed ui change")
	newRev := runGit("rev-parse", "HEAD")

	markerFile := filepath.Join(t.TempDir(), "ao_data_dir.txt")
	realAppCmd := fmt.Sprintf(`sh -c 'printf "%%s" "$AO_DATA_DIR" > %q'`, markerFile)
	if os.PathSeparator == '\\' {
		realAppCmd = fmt.Sprintf(`cmd /c "echo %%AO_DATA_DIR%%>%s"`, markerFile)
	}
	if err := store.SetProjectHarnessCommands(ctx, "proj-restart", "echo lint", "echo unit-test-ok"); err != nil {
		t.Fatalf("set project harness commands: %v", err)
	}
	if err := store.SetProjectRealAppTestCommand(ctx, "proj-restart", realAppCmd); err != nil {
		t.Fatalf("set project realAppTestCmd: %v", err)
	}

	round, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-ui-committed-1",
		Stage:            sqlitestore.HarnessStageQA,
		Revision:         newRev,
		LintCmd:          "echo lint",
		TestCmd:          "echo unit-test-ok",
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "codex",
		ReviewerModel:    "gpt-6-luna",
	})
	if err != nil {
		t.Fatalf("acquire run: %v", err)
	}

	coord := &harnessloop.Coordinator{
		Store:                    store,
		DefaultVerifyQARealAppFn: buildHarnessVerifyQARealAppFn(store),
	}
	snap, err := coord.SubmitQA(ctx, harnessloop.SubmitQAInput{
		SessionID:        sid,
		RunID:            "run-ui-committed-1",
		QARoundID:        round.ID,
		ExpectedRevision: newRev,
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "verified",
	})
	if err != nil {
		t.Fatalf("SubmitQA failed: %v", err)
	}
	if snap.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass {
		t.Fatalf("expected QA_PASS, got %s", snap.State.ReviewStatus)
	}

	recordedDirBytes, err := os.ReadFile(markerFile)
	if err != nil {
		t.Fatalf("expected real-app testCmd to execute and write marker %s: %v", markerFile, err)
	}
	recordedDir := strings.TrimSpace(string(recordedDirBytes))
	if recordedDir == "" || recordedDir == daemonDataDir {
		t.Fatalf("expected isolated temp AO_DATA_DIR != %q, got %q", daemonDataDir, recordedDir)
	}
	verifiedBound := false
	for _, rnd := range snap.Rounds {
		if rnd.ID == round.ID && rnd.RealAppVerifiedRevision == newRev {
			verifiedBound = true
			break
		}
	}
	if !verifiedBound {
		t.Fatalf("expected round %s to persist RealAppVerifiedRevision=%s, got %+v", round.ID, newRev, snap.Rounds)
	}
}

func TestHarnessVerifyQARealApp_CommittedBusinessDiff_BlocksQAPassOnFailure(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	sid := seedDaemonHarnessSession(t, store, worktree, baseRev)

	if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    sid,
		Scope:        "backend/**",
		Role:         "EXECUTOR",
		Model:        "gpt-6.2-sol",
		OwnerOLID:    "OL-2026-12-09-TEST",
		Phase:        sqlitestore.HarnessPhase2,
		BaseRevision: baseRev,
	}); err != nil {
		t.Fatalf("upsert grant: %v", err)
	}
	if _, err := store.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", baseRev); err != nil {
		t.Fatalf("approve grant: %v", err)
	}

	svcPath := filepath.Join(worktree, "backend", "internal", "service", "billing.go")
	if err := os.MkdirAll(filepath.Dir(svcPath), 0o755); err != nil {
		t.Fatalf("mkdir service: %v", err)
	}
	if err := os.WriteFile(svcPath, []byte("package service\n"), 0o644); err != nil {
		t.Fatalf("write billing.go: %v", err)
	}
	runGit := func(args ...string) string {
		cmd := exec.Command("git", append([]string{"-C", worktree}, args...)...)
		out, gErr := cmd.CombinedOutput()
		if gErr != nil {
			t.Fatalf("git %v: %v\n%s", args, gErr, string(out))
		}
		return strings.TrimSpace(string(out))
	}
	runGit("add", "backend/internal/service/billing.go")
	runGit("commit", "-m", "committed business logic change")
	newRev := runGit("rev-parse", "HEAD")

	if err := store.SetProjectHarnessCommands(ctx, "proj-restart", "echo lint", "echo unit-test-ok"); err != nil {
		t.Fatalf("set passing unit commands: %v", err)
	}
	if err := store.SetProjectRealAppTestCommand(ctx, "proj-restart", "git invalid-subcommand-for-qa-test"); err != nil {
		t.Fatalf("set failing realAppTestCmd: %v", err)
	}

	round, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-biz-committed-fail",
		Stage:            sqlitestore.HarnessStageQA,
		Revision:         newRev,
		LintCmd:          "echo lint",
		TestCmd:          "echo unit-test-ok",
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "codex",
		ReviewerModel:    "gpt-6-luna",
	})
	if err != nil {
		t.Fatalf("acquire run: %v", err)
	}

	coord := &harnessloop.Coordinator{
		Store:                    store,
		DefaultVerifyQARealAppFn: buildHarnessVerifyQARealAppFn(store),
	}
	_, subErr := coord.SubmitQA(ctx, harnessloop.SubmitQAInput{
		SessionID:        sid,
		RunID:            "run-biz-committed-fail",
		QARoundID:        round.ID,
		ExpectedRevision: newRev,
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "model claims pass",
	})
	if subErr == nil {
		t.Fatalf("expected SubmitQA to fail when daemon real-app testCmd fails")
	}

	snap, err := store.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		t.Fatalf("get snapshot: %v", err)
	}
	if snap.State.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou {
		t.Fatalf("expected NEEDS_YOU when daemon real-app check fails, got %s", snap.State.ReviewStatus)
	}
	if !strings.Contains(snap.State.NeedsYouReason, "real-app verification") {
		t.Fatalf("expected NeedsYouReason to mention real-app verification, got %q", snap.State.NeedsYouReason)
	}
	for _, rnd := range snap.Rounds {
		if rnd.ID == round.ID && rnd.RealAppVerifiedRevision != "" {
			t.Fatalf("expected empty RealAppVerifiedRevision on failure, got %q", rnd.RealAppVerifiedRevision)
		}
	}
}

func TestHarnessVerifyQARealApp_CommittedUIDiff_BlocksQAPassWhenRealAppCmdMissing(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	sid := seedDaemonHarnessSession(t, store, worktree, baseRev)

	if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    sid,
		Scope:        "frontend/**",
		Role:         "EXECUTOR",
		Model:        "gpt-6.2-sol",
		OwnerOLID:    "OL-2026-12-09-TEST",
		Phase:        sqlitestore.HarnessPhase2,
		BaseRevision: baseRev,
	}); err != nil {
		t.Fatalf("upsert grant: %v", err)
	}
	if _, err := store.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", baseRev); err != nil {
		t.Fatalf("approve grant: %v", err)
	}

	uiPath := filepath.Join(worktree, "frontend", "src", "App.tsx")
	if err := os.MkdirAll(filepath.Dir(uiPath), 0o755); err != nil {
		t.Fatalf("mkdir frontend/src: %v", err)
	}
	if err := os.WriteFile(uiPath, []byte("export const App = () => null;\n"), 0o644); err != nil {
		t.Fatalf("write App.tsx: %v", err)
	}
	runGit := func(args ...string) string {
		cmd := exec.Command("git", append([]string{"-C", worktree}, args...)...)
		out, gErr := cmd.CombinedOutput()
		if gErr != nil {
			t.Fatalf("git %v: %v\n%s", args, gErr, string(out))
		}
		return strings.TrimSpace(string(out))
	}
	runGit("add", "frontend/src/App.tsx")
	runGit("commit", "-m", "committed ui change")
	newRev := runGit("rev-parse", "HEAD")

	// Lint and unit test_cmd pass, but Owner has NOT configured real_app_test_cmd.
	if err := store.SetProjectHarnessCommands(ctx, "proj-restart", "echo lint", "echo unit-test-ok"); err != nil {
		t.Fatalf("set passing unit commands: %v", err)
	}

	round, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-ui-missing-realapp",
		Stage:            sqlitestore.HarnessStageQA,
		Revision:         newRev,
		LintCmd:          "echo lint",
		TestCmd:          "echo unit-test-ok",
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "codex",
		ReviewerModel:    "gpt-6-luna",
	})
	if err != nil {
		t.Fatalf("acquire run: %v", err)
	}

	coord := &harnessloop.Coordinator{
		Store:                    store,
		DefaultVerifyQARealAppFn: buildHarnessVerifyQARealAppFn(store),
	}
	_, subErr := coord.SubmitQA(ctx, harnessloop.SubmitQAInput{
		SessionID:        sid,
		RunID:            "run-ui-missing-realapp",
		QARoundID:        round.ID,
		ExpectedRevision: newRev,
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "model claims pass",
	})
	if subErr == nil {
		t.Fatalf("expected SubmitQA to fail when real_app_test_cmd is missing")
	}

	snap, err := store.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		t.Fatalf("get snapshot: %v", err)
	}
	if snap.State.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou {
		t.Fatalf("expected NEEDS_YOU when real_app_test_cmd is missing, got %s", snap.State.ReviewStatus)
	}
	if !strings.Contains(snap.State.NeedsYouReason, "real_app_test_cmd") {
		t.Fatalf("expected NeedsYouReason to mention real_app_test_cmd, got %q", snap.State.NeedsYouReason)
	}
	for _, rnd := range snap.Rounds {
		if rnd.ID == round.ID && rnd.RealAppVerifiedRevision != "" {
			t.Fatalf("expected empty RealAppVerifiedRevision when missing, got %q", rnd.RealAppVerifiedRevision)
		}
	}
}

func TestHarnessVerifyQARealApp_SerializesSameProjectAllowsDifferentProjects(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	now := time.Now().UTC().Truncate(time.Second)
	seedSessionWithCommit := func(projectID domain.ProjectID, branch, relFile, runID string) (domain.SessionID, string, string, string) {
		t.Helper()
		worktree, baseRev := initTestGitWorktree(t)
		if err := store.UpsertProject(ctx, domain.ProjectRecord{
			ID:           string(projectID),
			Path:         worktree,
			RegisteredAt: now,
		}); err != nil {
			t.Fatalf("upsert project %s: %v", projectID, err)
		}
		if err := store.SetProjectRealAppTestCommand(ctx, projectID, "echo real-app-"+string(projectID)); err != nil {
			t.Fatalf("set realAppTestCmd %s: %v", projectID, err)
		}
		sess, err := store.CreateSession(ctx, domain.SessionRecord{
			ProjectID:        projectID,
			Kind:             domain.KindWorker,
			Harness:          domain.HarnessCodex,
			Activity:         domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
			Metadata:         domain.SessionMetadata{Branch: branch, WorkspacePath: worktree},
			AutoInjectReview: true,
			AutoInjectCI:     true,
			CreatedAt:        now,
			UpdatedAt:        now,
		})
		if err != nil {
			t.Fatalf("create session: %v", err)
		}
		if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
			SessionID:    sess.ID,
			Scope:        "**",
			Role:         "EXECUTOR",
			Model:        "gpt-6.2-sol",
			OwnerOLID:    "OL-2026-12-17-SERIAL",
			Phase:        sqlitestore.HarnessPhase2,
			BaseRevision: baseRev,
		}); err != nil {
			t.Fatalf("upsert grant: %v", err)
		}
		fullPath := filepath.Join(worktree, filepath.FromSlash(relFile))
		if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", fullPath, err)
		}
		if err := os.WriteFile(fullPath, []byte("export const x = 1;\n"), 0o644); err != nil {
			t.Fatalf("write %s: %v", fullPath, err)
		}
		for _, args := range [][]string{{"add", relFile}, {"commit", "-m", "change " + relFile}} {
			cmd := exec.Command("git", append([]string{"-C", worktree}, args...)...)
			if out, gErr := cmd.CombinedOutput(); gErr != nil {
				t.Fatalf("git %v: %v\n%s", args, gErr, string(out))
			}
		}
		revOut, gErr := exec.Command("git", "-C", worktree, "rev-parse", "HEAD").CombinedOutput()
		if gErr != nil {
			t.Fatalf("git rev-parse HEAD: %v\n%s", gErr, string(revOut))
		}
		newRev := strings.TrimSpace(string(revOut))
		round, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
			SessionID:        sess.ID,
			RunID:            runID,
			Stage:            sqlitestore.HarnessStageQA,
			Revision:         newRev,
			ExecutorProvider: "codex",
			ExecutorModel:    "gpt-6.2-sol",
			ReviewerProvider: "codex",
			ReviewerModel:    "gpt-6-luna",
		})
		if err != nil {
			t.Fatalf("acquire run %s: %v", runID, err)
		}
		return sess.ID, worktree, newRev, round.ID
	}

	sidA1, wtA1, revA1, roundA1 := seedSessionWithCommit("proj-a", "feat/a1", "frontend/a1.ts", "run-a1")
	sidA2, wtA2, revA2, roundA2 := seedSessionWithCommit("proj-a", "feat/a2", "frontend/a2.ts", "run-a2")
	sidB1, wtB1, revB1, roundB1 := seedSessionWithCommit("proj-b", "feat/b1", "frontend/b1.ts", "run-b1")

	var (
		activeProjA      atomic.Int32
		maxActiveProjA   atomic.Int32
		activeTotal      atomic.Int32
		maxActiveTotal   atomic.Int32
		enteredA1        = make(chan struct{})
		releaseA1        = make(chan struct{})
		enteredA2        = make(chan struct{})
		enteredB1        = make(chan struct{})
		releaseB1        = make(chan struct{})
	)
	recordMax := func(dst *atomic.Int32, v int32) {
		for {
			cur := dst.Load()
			if v <= cur || dst.CompareAndSwap(cur, v) {
				return
			}
		}
	}

	verifyFn := buildHarnessVerifyQARealAppFnWithRunner(store, func(_ context.Context, worktreePath, _, _ string, _ []string, _ time.Duration, _ func(int)) (harnessloop.LintTestResult, error) {
		total := activeTotal.Add(1)
		recordMax(&maxActiveTotal, total)
		defer activeTotal.Add(-1)

		switch worktreePath {
		case wtA1:
			n := activeProjA.Add(1)
			recordMax(&maxActiveProjA, n)
			defer activeProjA.Add(-1)
			close(enteredA1)
			<-releaseA1
		case wtA2:
			n := activeProjA.Add(1)
			recordMax(&maxActiveProjA, n)
			defer activeProjA.Add(-1)
			close(enteredA2)
		case wtB1:
			close(enteredB1)
			<-releaseB1
		default:
			t.Errorf("unexpected worktreePath %q", worktreePath)
		}
		return harnessloop.LintTestResult{Passed: true, Output: "[PASS] ok"}, nil
	})

	errA1 := make(chan error, 1)
	go func() {
		errA1 <- verifyFn(ctx, harnessloop.QARequest{
			SessionID:    sidA1,
			QARoundID:    roundA1,
			Revision:     revA1,
			WorktreePath: wtA1,
		}, harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass})
	}()
	select {
	case <-enteredA1:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for proj-a session 1 to enter real-app runner")
	}

	// Start second session in the SAME project (must wait for session 1).
	errA2 := make(chan error, 1)
	go func() {
		errA2 <- verifyFn(ctx, harnessloop.QARequest{
			SessionID:    sidA2,
			QARoundID:    roundA2,
			Revision:     revA2,
			WorktreePath: wtA2,
		}, harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass})
	}()

	// Start a session in a DIFFERENT project (must run concurrently with proj-a session 1).
	errB1 := make(chan error, 1)
	go func() {
		errB1 <- verifyFn(ctx, harnessloop.QARequest{
			SessionID:    sidB1,
			QARoundID:    roundB1,
			Revision:     revB1,
			WorktreePath: wtB1,
		}, harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass})
	}()

	select {
	case <-enteredB1:
	case <-time.After(5 * time.Second):
		t.Fatal("different project proj-b was blocked behind proj-a real-app lock")
	}
	select {
	case <-enteredA2:
		t.Fatal("same-project session A2 overlapped with session A1 in real-app runner")
	case <-time.After(100 * time.Millisecond):
	}

	close(releaseB1)
	close(releaseA1)

	select {
	case <-enteredA2:
	case <-time.After(5 * time.Second):
		t.Fatal("session A2 did not proceed after session A1 released project lock")
	}

	for name, ch := range map[string]chan error{"A1": errA1, "A2": errA2, "B1": errB1} {
		select {
		case err := <-ch:
			if err != nil {
				t.Fatalf("%s verify failed: %v", name, err)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("timed out waiting for %s result", name)
		}
	}
	if got := maxActiveProjA.Load(); got != 1 {
		t.Fatalf("max concurrent proj-a real-app runs = %d, want 1", got)
	}
	if got := maxActiveTotal.Load(); got < 2 {
		t.Fatalf("max concurrent across different projects = %d, want >= 2", got)
	}
}

func TestHarnessVerifyQARealApp_NonWebDiffAndFailureDetails(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	sid := seedDaemonHarnessSession(t, store, worktree, baseRev)
	if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    sid,
		Scope:        "Assets/**",
		Role:         "EXECUTOR",
		Model:        "gpt-6.2-sol",
		OwnerOLID:    "OL-2026-12-17-UNITY",
		Phase:        sqlitestore.HarnessPhase2,
		BaseRevision: baseRev,
	}); err != nil {
		t.Fatalf("upsert grant: %v", err)
	}

	csPath := filepath.Join(worktree, "Assets", "Scripts", "Player.cs")
	if err := os.MkdirAll(filepath.Dir(csPath), 0o755); err != nil {
		t.Fatalf("mkdir Assets/Scripts: %v", err)
	}
	if err := os.WriteFile(csPath, []byte("public class Player {}\n"), 0o644); err != nil {
		t.Fatalf("write Player.cs: %v", err)
	}
	for _, args := range [][]string{{"add", "Assets/Scripts/Player.cs"}, {"commit", "-m", "unity cs change"}} {
		cmd := exec.Command("git", append([]string{"-C", worktree}, args...)...)
		if out, gErr := cmd.CombinedOutput(); gErr != nil {
			t.Fatalf("git %v: %v\n%s", args, gErr, string(out))
		}
	}
	revOut, gErr := exec.Command("git", "-C", worktree, "rev-parse", "HEAD").CombinedOutput()
	if gErr != nil {
		t.Fatalf("git rev-parse HEAD: %v\n%s", gErr, string(revOut))
	}
	newRev := strings.TrimSpace(string(revOut))

	round, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-unity-1",
		Stage:            sqlitestore.HarnessStageQA,
		Revision:         newRev,
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "codex",
		ReviewerModel:    "gpt-6-luna",
	})
	if err != nil {
		t.Fatalf("acquire run: %v", err)
	}
	req := harnessloop.QARequest{
		SessionID:    sid,
		QARoundID:    round.ID,
		Revision:     newRev,
		WorktreePath: worktree,
	}

	// Without explicit real_app_test_cmd, non-web diff skips cleanly without error.
	ran := 0
	verifyNoCmd := buildHarnessVerifyQARealAppFnWithRunner(store, func(context.Context, string, string, string, []string, time.Duration, func(int)) (harnessloop.LintTestResult, error) {
		ran++
		return harnessloop.LintTestResult{Passed: true}, nil
	})
	if err := verifyNoCmd(ctx, req, harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass}); err != nil {
		t.Fatalf("expected non-web diff without real_app_test_cmd to skip cleanly, got %v", err)
	}
	if ran != 0 {
		t.Fatalf("runner invoked %d times when real_app_test_cmd was empty, want 0", ran)
	}

	// With explicit real_app_test_cmd configured, non-web diff MUST run real_app_test_cmd.
	if err := store.SetProjectRealAppTestCommand(ctx, "proj-restart", "dotnet test"); err != nil {
		t.Fatalf("set real_app_test_cmd: %v", err)
	}
	verifyPass := buildHarnessVerifyQARealAppFnWithRunner(store, func(_ context.Context, _, _, testCmd string, _ []string, _ time.Duration, _ func(int)) (harnessloop.LintTestResult, error) {
		ran++
		if testCmd != "dotnet test" {
			t.Errorf("testCmd = %q, want %q", testCmd, "dotnet test")
		}
		return harnessloop.LintTestResult{Passed: true, Output: "[PASS] unity"}, nil
	})
	if err := verifyPass(ctx, req, harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass}); err != nil {
		t.Fatalf("expected non-web diff with explicit real_app_test_cmd to pass, got %v", err)
	}
	if ran != 1 {
		t.Fatalf("runner invoked %d times for explicit non-web real_app_test_cmd, want 1", ran)
	}

	// Timeout failure must surface explicit timeout detail alongside earlier [PASS] stdout lines.
	verifyTimeout := buildHarnessVerifyQARealAppFnWithRunner(store, func(context.Context, string, string, string, []string, time.Duration, func(int)) (harnessloop.LintTestResult, error) {
		return harnessloop.LintTestResult{Passed: false, TimedOut: true, Killed: true, Output: "[PASS] step 1"}, nil
	})
	if err := verifyTimeout(ctx, req, harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass}); err == nil ||
		!strings.Contains(err.Error(), "timed out") || !strings.Contains(err.Error(), "[PASS] step 1") {
		t.Fatalf("timeout error = %v, want explicit timeout detail + outTail", err)
	}

	// Non-zero exit failure must surface explicit exit status detail alongside earlier [PASS] stdout lines.
	verifyExitFail := buildHarnessVerifyQARealAppFnWithRunner(store, func(context.Context, string, string, string, []string, time.Duration, func(int)) (harnessloop.LintTestResult, error) {
		return harnessloop.LintTestResult{Passed: false, Output: "[PASS] step 1"}, nil
	})
	if err := verifyExitFail(ctx, req, harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass}); err == nil ||
		!strings.Contains(err.Error(), "non-zero exit status") || !strings.Contains(err.Error(), "[PASS] step 1") {
		t.Fatalf("exit failure error = %v, want explicit non-zero exit status detail + outTail", err)
	}
}

func TestHarnessFullAuto_RestartRecovery_InitialExecInFlight_KeepsLockUntilExecutorStopped(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	store, err := openStore(config.Config{DataDir: dataDir}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	sid := seedDaemonHarnessSession(t, store, worktree, baseRev)

	// Start a real child process simulating a live Executor persistent chat host mid-InitialExec.
	cmd := exec.Command(os.Args[0], "-test.run=^TestHarnessRealQACLIHelper$")
	cmd.Env = append(os.Environ(), "AO_HARNESS_QA_CLI_HELPER=1")
	if err := cmd.Start(); err != nil {
		t.Fatalf("start executor helper process: %v", err)
	}
	execExited := false
	t.Cleanup(func() {
		if !execExited && cmd.Process != nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})

	hostDir := filepath.Join(dataDir, "chat-hosts", string(sid))
	if err := os.MkdirAll(hostDir, 0o700); err != nil {
		t.Fatalf("mkdir hostDir: %v", err)
	}
	descBytes, err := json.Marshal(persistenthost.Descriptor{
		Version:   persistenthost.ProtocolVersion,
		SessionID: string(sid),
		Address:   "127.0.0.1:0",
		Token:     "test-exec-token",
		PID:       cmd.Process.Pid,
		StartedAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("marshal descriptor: %v", err)
	}
	if err := os.WriteFile(filepath.Join(hostDir, "host.json"), descBytes, 0o600); err != nil {
		t.Fatalf("write host.json: %v", err)
	}

	// Simulate daemon crash during InitialExec: ActiveStage=INIT, InitialExecDone=false, ActivePID=0 (recovered via persistenthost).
	if _, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID:        sid,
		RunID:            "run-init-in-flight",
		Stage:            sqlitestore.HarnessStageInit,
		Revision:         baseRev,
		LintCmd:          "echo ok",
		TestCmd:          "echo ok",
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "codex",
		ReviewerModel:    "gpt-6-luna",
	}); err != nil {
		t.Fatalf("acquire init run: %v", err)
	}

	if _, err := store.CreateHarnessFullAutoRun(ctx, sqlitestore.CreateHarnessFullAutoRunInput{
		ID:        "batch-init-recovery",
		ProjectID: "proj-restart",
		Mode:      sqlitestore.FullAutoModeUntilDone,
		Items: []sqlitestore.CreateHarnessFullAutoItemInput{
			{SessionID: sid, WorktreePath: worktree, SeqOrder: 1},
		},
	}); err != nil {
		t.Fatalf("create batch: %v", err)
	}

	var initCalls int
	coord := &harnessloop.Coordinator{
		Store:               store,
		ConfirmRunStoppedFn: buildHarnessConfirmRunStoppedFn(dataDir, nil, nil, nil, nil),
		DefaultInitialExecFn: func(_ context.Context, _ harnessloop.InitialExecRequest) error {
			initCalls++
			return nil
		},
		RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (harnessloop.LintTestResult, error) {
			return harnessloop.LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(_ context.Context, _ harnessloop.QARequest) (harnessloop.QAResult, error) {
			return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}

	// While old InitialExec process is alive, ReconcileCapturedRuns MUST keep the lock held.
	preBoot, err := coord.CaptureStartupRuns(ctx)
	if err != nil {
		t.Fatalf("CaptureStartupRuns: %v", err)
	}
	reconciled, err := coord.ReconcileCapturedRuns(ctx, preBoot)
	if err != nil {
		t.Fatalf("ReconcileCapturedRuns while alive: %v", err)
	}
	if len(reconciled) != 0 {
		t.Fatalf("expected 0 reconciled runs while InitialExec process is alive, got %v", reconciled)
	}
	lockedSnap, err := store.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		t.Fatalf("get snapshot while alive: %v", err)
	}
	if lockedSnap.State.ActiveRunID != "run-init-in-flight" || lockedSnap.State.ActiveStage != sqlitestore.HarnessStageInit {
		t.Fatalf("expected lock held at INIT while Executor alive, got run=%q stage=%q", lockedSnap.State.ActiveRunID, lockedSnap.State.ActiveStage)
	}
	if _, busyErr := coord.TriggerReview(ctx, harnessloop.TriggerReviewInput{SessionID: sid, RequireInitialExec: true}); !errors.Is(busyErr, sqlitestore.ErrHarnessRunBusy) {
		t.Fatalf("expected ErrHarnessRunBusy while old InitialExec is alive, got %v", busyErr)
	}
	if initCalls != 0 {
		t.Fatalf("expected 0 InitialExec calls while old Executor is alive, got %d", initCalls)
	}

	// Stop the old Executor process and remove stale host.json, then reconcile and resume once.
	if err := cmd.Process.Kill(); err != nil {
		t.Fatalf("kill executor helper: %v", err)
	}
	_ = cmd.Wait()
	execExited = true
	_ = os.Remove(filepath.Join(hostDir, "host.json"))

	reconciledAfterStop, err := coord.ReconcileCapturedRuns(ctx, preBoot)
	if err != nil {
		t.Fatalf("ReconcileCapturedRuns after stop: %v", err)
	}
	if len(reconciledAfterStop) != 1 || reconciledAfterStop[0] != sid {
		t.Fatalf("expected [%s] reconciled after stop, got %v", sid, reconciledAfterStop)
	}

	mgr := &harnessloop.FullAutoManager{Store: store, Coordinator: coord}
	if err := mgr.RecoverOnStartup(ctx); err != nil {
		t.Fatalf("RecoverOnStartup: %v", err)
	}
	mgr.Wait()

	finalSnap, err := mgr.GetLatest(ctx, "proj-restart")
	if err != nil {
		t.Fatalf("GetLatest: %v", err)
	}
	if finalSnap.Run == nil || finalSnap.Run.Status != sqlitestore.FullAutoStatusCompleted || finalSnap.Run.DoneCount != 1 {
		t.Fatalf("expected COMPLETED with DoneCount=1 after recovery, got %+v", finalSnap.Run)
	}
	if initCalls != 1 {
		t.Fatalf("expected InitialExec to run ONCE after recovery (InitialExecDone=false), got %d", initCalls)
	}
}

func TestBuildHarnessMergeBranchesFn_MergesExactHandoffSHA(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	targetWT, _ := initTestGitWorktree(t)
	wtA := filepath.Join(t.TempDir(), "wt-a")

	runGit := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		out, gErr := cmd.CombinedOutput()
		if gErr != nil {
			t.Fatalf("git -C %s %v: %v\n%s", dir, args, gErr, string(out))
		}
		return strings.TrimSpace(string(out))
	}

	runGit(targetWT, "worktree", "add", "-b", "feat-a", wtA)
	t.Cleanup(func() {
		_ = exec.Command("git", "-C", targetWT, "worktree", "remove", "--force", wtA).Run()
	})

	if err := os.WriteFile(filepath.Join(wtA, "a1.txt"), []byte("qa-verified\n"), 0o644); err != nil {
		t.Fatalf("write a1.txt: %v", err)
	}
	runGit(wtA, "add", "a1.txt")
	runGit(wtA, "commit", "-m", "commit sha1 (QA pass)")
	sha1 := runGit(wtA, "rev-parse", "HEAD")

	// Advance wtA HEAD past QA-verified sha1 to sha2.
	if err := os.WriteFile(filepath.Join(wtA, "a2.txt"), []byte("post-qa-unverified\n"), 0o644); err != nil {
		t.Fatalf("write a2.txt: %v", err)
	}
	runGit(wtA, "add", "a2.txt")
	runGit(wtA, "commit", "-m", "commit sha2 (post-QA)")
	sha2 := runGit(wtA, "rev-parse", "HEAD")

	const pid = domain.ProjectID("proj-merge-sha")
	now := time.Now().UTC().Truncate(time.Second)
	if err := store.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         targetWT,
		RegisteredAt: now,
	}); err != nil {
		t.Fatalf("upsert project: %v", err)
	}
	for _, s := range []struct {
		id string
		wt string
	}{
		{id: "sess-a", wt: wtA},
		{id: "sess-int", wt: targetWT},
	} {
		if _, err := store.CreateSession(ctx, domain.SessionRecord{
			ID:        domain.SessionID(s.id),
			ProjectID: pid,
			Kind:      domain.KindWorker,
			Harness:   domain.HarnessCodex,
			CreatedAt: now,
			UpdatedAt: now,
			Metadata:  domain.SessionMetadata{WorkspacePath: s.wt},
		}); err != nil {
			t.Fatalf("create session %s: %v", s.id, err)
		}
	}

	batch, err := store.CreateHarnessFullAutoRun(ctx, sqlitestore.CreateHarnessFullAutoRunInput{
		ID:                   "batch-merge-sha",
		ProjectID:            pid,
		Mode:                 sqlitestore.FullAutoModeUntilDone,
		IntegrationSessionID: "sess-int",
		Items: []sqlitestore.CreateHarnessFullAutoItemInput{
			{SessionID: "sess-a", WorktreePath: wtA, SeqOrder: 1},
			{SessionID: "sess-int", WorktreePath: targetWT, SeqOrder: 2, IsIntegration: true},
		},
	})
	if err != nil {
		t.Fatalf("CreateHarnessFullAutoRun: %v", err)
	}
	if err := store.SetFullAutoItemHandoffRevision(ctx, batch.Run.ID, "sess-a", sha1); err != nil {
		t.Fatalf("SetFullAutoItemHandoffRevision: %v", err)
	}
	if _, err := store.CompleteFullAutoItem(ctx, batch.Run.ID, "sess-a", sqlitestore.FullAutoItemDone, ""); err != nil {
		t.Fatalf("CompleteFullAutoItem: %v", err)
	}

	mergeFn := buildHarnessMergeBranchesFn(store, slog.New(slog.DiscardHandler))
	if err := mergeFn(ctx, pid, []string{wtA}); err != nil {
		t.Fatalf("mergeFn failed: %v", err)
	}

	if _, err := os.Stat(filepath.Join(targetWT, "a1.txt")); err != nil {
		t.Fatalf("expected a1.txt (sha1) in targetWT after merge: %v", err)
	}
	if _, err := os.Stat(filepath.Join(targetWT, "a2.txt")); !os.IsNotExist(err) {
		t.Fatalf("expected a2.txt (sha2) NOT to enter targetWT, stat err=%v", err)
	}
	if err := exec.Command("git", "-C", targetWT, "merge-base", "--is-ancestor", sha1, "HEAD").Run(); err != nil {
		t.Fatalf("expected sha1 (%s) to be ancestor of targetWT HEAD: %v", sha1, err)
	}
	if err := exec.Command("git", "-C", targetWT, "merge-base", "--is-ancestor", sha2, "HEAD").Run(); err == nil {
		t.Fatalf("expected sha2 (%s) NOT to be ancestor of targetWT HEAD", sha2)
	}
}

func TestBuildHarnessMergeBranchesFn_BlocksMissingOrInvalidHandoffRevision(t *testing.T) {
	cases := []struct {
		name            string
		handoffRevision string
		wantErrSubstr   string
	}{
		{
			name:            "empty_handoff_revision",
			handoffRevision: "",
			wantErrSubstr:   "handoff revision is empty",
		},
		{
			name:            "invalid_handoff_revision",
			handoffRevision: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
			wantErrSubstr:   "invalid handoff revision",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
			if err != nil {
				t.Fatalf("openStore: %v", err)
			}
			defer func() { _ = store.Close() }()

			targetWT, _ := initTestGitWorktree(t)
			wtA, _ := initTestGitWorktree(t)
			pid := domain.ProjectID("proj-merge-err-" + tc.name)
			now := time.Now().UTC().Truncate(time.Second)
			if err := store.UpsertProject(ctx, domain.ProjectRecord{
				ID:           string(pid),
				Path:         targetWT,
				RegisteredAt: now,
			}); err != nil {
				t.Fatalf("upsert project: %v", err)
			}
			for _, s := range []struct {
				id string
				wt string
			}{
				{id: "sess-a", wt: wtA},
				{id: "sess-int", wt: targetWT},
			} {
				if _, err := store.CreateSession(ctx, domain.SessionRecord{
					ID:        domain.SessionID(s.id),
					ProjectID: pid,
					Kind:      domain.KindWorker,
					Harness:   domain.HarnessCodex,
					CreatedAt: now,
					UpdatedAt: now,
					Metadata:  domain.SessionMetadata{WorkspacePath: s.wt},
				}); err != nil {
					t.Fatalf("create session %s: %v", s.id, err)
				}
			}

			batch, err := store.CreateHarnessFullAutoRun(ctx, sqlitestore.CreateHarnessFullAutoRunInput{
				ID:                   "batch-" + tc.name,
				ProjectID:            pid,
				Mode:                 sqlitestore.FullAutoModeUntilDone,
				IntegrationSessionID: "sess-int",
				Items: []sqlitestore.CreateHarnessFullAutoItemInput{
					{SessionID: "sess-a", WorktreePath: wtA, SeqOrder: 1},
					{SessionID: "sess-int", WorktreePath: targetWT, SeqOrder: 2, IsIntegration: true},
				},
			})
			if err != nil {
				t.Fatalf("CreateHarnessFullAutoRun: %v", err)
			}
			if tc.handoffRevision != "" {
				if err := store.SetFullAutoItemHandoffRevision(ctx, batch.Run.ID, "sess-a", tc.handoffRevision); err != nil {
					t.Fatalf("SetFullAutoItemHandoffRevision: %v", err)
				}
			}
			if _, err := store.CompleteFullAutoItem(ctx, batch.Run.ID, "sess-a", sqlitestore.FullAutoItemDone, ""); err != nil {
				t.Fatalf("CompleteFullAutoItem: %v", err)
			}

			mergeFn := buildHarnessMergeBranchesFn(store, slog.New(slog.DiscardHandler))
			mErr := mergeFn(ctx, pid, []string{wtA})
			if mErr == nil || !strings.Contains(mErr.Error(), tc.wantErrSubstr) {
				t.Fatalf("expected error containing %q, got %v", tc.wantErrSubstr, mErr)
			}
		})
	}
}

type fakeGrantConfigSessionService struct {
	controllers.SessionService
	mu            sync.Mutex
	sess          domain.Session
	restoreErr    error
	sendNotRun    bool
	restoreCalls  []sessionsvc.RestoreSettings
	resumeCalls   int
	sentMessages  []string
	sentWithState []struct {
		harness domain.AgentHarness
		model   string
		effort  string
	}
}

func (f *fakeGrantConfigSessionService) Get(_ context.Context, _ domain.SessionID) (domain.Session, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.sess, nil
}

func (f *fakeGrantConfigSessionService) RestoreWithSettings(_ context.Context, _ domain.SessionID, picks sessionsvc.RestoreSettings) (sessionsvc.RestoreOutcome, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.restoreCalls = append(f.restoreCalls, picks)
	if f.restoreErr != nil {
		return sessionsvc.RestoreOutcome{}, f.restoreErr
	}
	if picks.Model != "" {
		f.sess.Metadata.Model = picks.Model
	}
	if picks.Effort != "" {
		f.sess.Metadata.Effort = picks.Effort
	}
	f.sess.IsTerminated = false
	f.sess.Activity.State = domain.ActivityIdle
	return sessionsvc.RestoreOutcome{Session: f.sess}, nil
}

func (f *fakeGrantConfigSessionService) ResumeAgent(_ context.Context, _ domain.SessionID) (sessionsvc.ResumeAgentOutcome, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.resumeCalls++
	f.sendNotRun = false
	f.sess.Activity.State = domain.ActivityIdle
	return sessionsvc.ResumeAgentOutcome{Session: f.sess}, nil
}

func (f *fakeGrantConfigSessionService) Send(_ context.Context, _ domain.SessionID, msg string, _ *ports.SpawnAttachment) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.sendNotRun {
		return errors.New("session agent is not running")
	}
	f.sentMessages = append(f.sentMessages, msg)
	f.sentWithState = append(f.sentWithState, struct {
		harness domain.AgentHarness
		model   string
		effort  string
	}{
		harness: f.sess.Harness,
		model:   f.sess.Metadata.Model,
		effort:  f.sess.Metadata.Effort,
	})
	return nil
}

func TestHarnessExecutorConfig_ReconcilesAndFailsClosedAcrossInitialFixAndResume(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	sid := domain.SessionID("sess-grant-cfg-1")
	now := time.Now().UTC()
	wt := t.TempDir()

	if err := store.UpsertProject(ctx, domain.ProjectRecord{
		ID:           "proj-grant-cfg",
		Path:         wt,
		RegisteredAt: now,
	}); err != nil {
		t.Fatalf("UpsertProject: %v", err)
	}
	if _, err := store.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeApp,
		Role:      "EXECUTOR",
		Provider:  "codex",
		Model:     "gpt-5.4",
		Effort:    "high",
	}); err != nil {
		t.Fatalf("UpsertRoleConfig: %v", err)
	}
	sess, err := store.CreateSession(ctx, domain.SessionRecord{
		ProjectID: "proj-grant-cfg",
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		CreatedAt: now,
		UpdatedAt: now,
		Metadata:  domain.SessionMetadata{WorkspacePath: wt, Model: "gpt-5.1", Effort: "low"},
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	sid = sess.ID
	if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sid,
		Scope:     "a.go",
		Role:      "EXECUTOR",
		Model:     "gpt-5.4",
		OwnerOLID: "OL-GRANT-CFG",
		Phase:     sqlitestore.HarnessPhase2,
	}); err != nil {
		t.Fatalf("UpsertHarnessGrant: %v", err)
	}
	if _, err := store.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", "abc123"); err != nil {
		t.Fatalf("ApproveHarnessGrantWithBaseRevision: %v", err)
	}

	t.Run("reconciles model and effort across initial, fix, and resume", func(t *testing.T) {
		svc := &fakeGrantConfigSessionService{
			sess: domain.Session{
				SessionRecord: domain.SessionRecord{
					ID:           sid,
					Harness:      domain.HarnessCodex,
					IsTerminated: true,
					Activity:     domain.Activity{State: domain.ActivityIdle},
					Metadata:     domain.SessionMetadata{Model: "gpt-5.1", Effort: "low"},
				},
			},
		}
		initFn := buildHarnessInitialExecFn("", store, svc, nil, slog.New(slog.DiscardHandler))
		if err := initFn(ctx, harnessloop.InitialExecRequest{
			SessionID:        sid,
			ExecutorProvider: "codex",
			ExecutorModel:    "gpt-5.4",
			ExecutorEffort:   "high",
		}); err != nil {
			t.Fatalf("initial exec failed: %v", err)
		}

		// Drift before fix turn.
		svc.mu.Lock()
		svc.sess.Metadata.Model = "gpt-5.1"
		svc.sess.Metadata.Effort = "low"
		svc.mu.Unlock()

		fixFn := buildHarnessAutoFixFn(store, svc, slog.New(slog.DiscardHandler))
		if err := fixFn(ctx, harnessloop.FixRequest{
			SessionID:        sid,
			Stage:            sqlitestore.HarnessStageLint,
			Revision:         "abc123",
			ExecutorProvider: "codex",
			ExecutorModel:    "gpt-5.4",
			ExecutorEffort:   "high",
		}); err != nil {
			t.Fatalf("fix turn failed: %v", err)
		}

		// Drift + stopped agent before resume in sendSessionPromptWithResume.
		svc.mu.Lock()
		svc.sess.Metadata.Model = "gpt-5.2"
		svc.sess.Metadata.Effort = "medium"
		svc.sendNotRun = true
		svc.mu.Unlock()

		if err := sendSessionPromptWithResume(ctx, svc, sid, "resume prompt", executorRoleTarget{
			provider: "codex",
			model:    "gpt-5.4",
			effort:   "high",
		}, slog.New(slog.DiscardHandler)); err != nil {
			t.Fatalf("sendSessionPromptWithResume failed: %v", err)
		}

		svc.mu.Lock()
		defer svc.mu.Unlock()
		if len(svc.restoreCalls) != 3 {
			t.Fatalf("expected 3 RestoreWithSettings calls (initial, fix, resume), got %d", len(svc.restoreCalls))
		}
		if svc.resumeCalls != 1 {
			t.Fatalf("expected 1 ResumeAgent call, got %d", svc.resumeCalls)
		}
		if len(svc.sentWithState) != 3 {
			t.Fatalf("expected 3 Send calls, got %d", len(svc.sentWithState))
		}
		for i, st := range svc.sentWithState {
			if st.harness != domain.HarnessCodex || st.model != "gpt-5.4" || st.effort != "high" {
				t.Fatalf("send[%d] state = %+v, want codex/gpt-5.4/high", i, st)
			}
		}
	})

	t.Run("fails closed on provider mismatch", func(t *testing.T) {
		svc := &fakeGrantConfigSessionService{
			sess: domain.Session{
				SessionRecord: domain.SessionRecord{
					ID:       sid,
					Harness:  domain.HarnessClaudeCode,
					Activity: domain.Activity{State: domain.ActivityIdle},
					Metadata: domain.SessionMetadata{Model: "claude-sonnet-4-5", Effort: "medium"},
				},
			},
		}
		fixFn := buildHarnessAutoFixFn(store, svc, slog.New(slog.DiscardHandler))
		err := fixFn(ctx, harnessloop.FixRequest{
			SessionID:        sid,
			Stage:            sqlitestore.HarnessStageQA,
			Revision:         "abc123",
			ExecutorProvider: "codex",
			ExecutorModel:    "gpt-5.4",
			ExecutorEffort:   "high",
		})
		if err == nil || !strings.Contains(err.Error(), "does not match locked Grant config") {
			t.Fatalf("expected provider mismatch error, got %v", err)
		}
		if len(svc.restoreCalls) != 0 || len(svc.sentWithState) != 0 {
			t.Fatalf("expected no restore or send on provider mismatch, got restore=%d send=%d", len(svc.restoreCalls), len(svc.sentWithState))
		}
	})

	t.Run("fails closed when RestoreWithSettings cannot reconcile", func(t *testing.T) {
		svc := &fakeGrantConfigSessionService{
			sess: domain.Session{
				SessionRecord: domain.SessionRecord{
					ID:       sid,
					Harness:  domain.HarnessCodex,
					Activity: domain.Activity{State: domain.ActivityIdle},
					Metadata: domain.SessionMetadata{Model: "gpt-5.1", Effort: "low"},
				},
			},
			restoreErr: errors.New("not restorable: session is live"),
		}
		initFn := buildHarnessInitialExecFn("", store, svc, nil, slog.New(slog.DiscardHandler))
		err := initFn(ctx, harnessloop.InitialExecRequest{
			SessionID:        sid,
			ExecutorProvider: "codex",
			ExecutorModel:    "gpt-5.4",
			ExecutorEffort:   "high",
		})
		if err == nil || !strings.Contains(err.Error(), "executor session config mismatch") {
			t.Fatalf("expected config mismatch error, got %v", err)
		}
		if len(svc.sentWithState) != 0 || svc.resumeCalls != 0 {
			t.Fatalf("expected no send or resume when restore fails, got send=%d resume=%d", len(svc.sentWithState), svc.resumeCalls)
		}
	})
}

func TestHarnessBlockerFromReport_PersistsSurvivesCheckpointAndDeduplicates(t *testing.T) {
	ctx := context.Background()
	st, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = st.Close() }()

	wt, baseRev := initTestGitWorktree(t)
	sid := seedDaemonHarnessSession(t, st, wt, baseRev)

	seqBefore, err := st.LatestSeq(ctx)
	if err != nil {
		t.Fatalf("LatestSeq: %v", err)
	}

	// First needs_input report marks NEEDS_YOU with reason and emits CDC event.
	syncHarnessBlockerFromReport(st, domain.ReportRecord{
		SessionID: sid,
		State:     domain.ReportNeedsInput,
		Note:      "missing connector github-pat",
	}, nil)

	snap, err := st.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		t.Fatalf("GetHarnessReviewSnapshot: %v", err)
	}
	if snap.State.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou || snap.State.NeedsYouReason != "missing connector github-pat" {
		t.Fatalf("unexpected blocker state: %+v", snap.State)
	}

	// Non-blocker checkpoint report (simulating preflight end) must NOT clear NEEDS_YOU.
	syncHarnessBlockerFromReport(st, domain.ReportRecord{
		SessionID: sid,
		State:     domain.ReportCheckpoint,
		Note:      "read-only preflight finished",
	}, nil)

	// Duplicate identical needs_input report must be deduplicated (no extra CDC event).
	syncHarnessBlockerFromReport(st, domain.ReportRecord{
		SessionID: sid,
		State:     domain.ReportNeedsInput,
		Note:      "missing connector github-pat",
	}, nil)

	snapAfter, err := st.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		t.Fatalf("GetHarnessReviewSnapshot after: %v", err)
	}
	if snapAfter.State.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou || snapAfter.State.NeedsYouReason != "missing connector github-pat" {
		t.Fatalf("blocker must persist after preflight checkpoint and duplicate report: %+v", snapAfter.State)
	}

	events, err := st.EventsAfter(ctx, seqBefore, 20)
	if err != nil {
		t.Fatalf("EventsAfter: %v", err)
	}
	var reviewEvents int
	for _, ev := range events {
		if ev.Type == sqlitestore.ChangeLogEventHarnessReviewUpdated && ev.SessionID == string(sid) {
			reviewEvents++
		}
	}
	if reviewEvents != 1 {
		t.Fatalf("expected 1 deduplicated harness_review_updated event, got %d", reviewEvents)
	}
}

func TestDispatchPendingGrantQA_ResumesExitedParentAndRunsOrphanDirectly(t *testing.T) {
	ctx := context.Background()
	st, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	wt, baseRev := initTestGitWorktree(t)
	now := time.Now().UTC()
	if err := st.UpsertProject(ctx, domain.ProjectRecord{ID: "proj-qa-resume", Path: wt, RegisteredAt: now}); err != nil {
		t.Fatalf("UpsertProject: %v", err)
	}
	parentRec, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: "proj-qa-resume",
		Kind:      domain.KindOrchestrator,
		Harness:   domain.HarnessAgy,
		Activity:  domain.Activity{State: domain.ActivityExited},
		CreatedAt: now,
		UpdatedAt: now,
		Metadata:  domain.SessionMetadata{WorkspacePath: wt, Model: "gemini-4-hydrogen", Effort: "high"},
	})
	if err != nil {
		t.Fatalf("create parent session: %v", err)
	}
	workerRec, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID:       "proj-qa-resume",
		ParentSessionID: parentRec.ID,
		Kind:            domain.KindWorker,
		Harness:         domain.HarnessCodex,
		CreatedAt:       now,
		UpdatedAt:       now,
		Metadata:        domain.SessionMetadata{WorkspacePath: wt, Model: "gpt-6.2-sol", Effort: "low"},
	})
	if err != nil {
		t.Fatalf("create worker session: %v", err)
	}

	if _, err := st.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    workerRec.ID,
		Scope:        "READ_ONLY",
		Role:         "EXECUTOR",
		Model:        "gpt-6.2-sol",
		OwnerOLID:    "OL-2026-12-10-R1",
		Phase:        "PHASE_2",
		BaseRevision: baseRev,
	}); err != nil {
		t.Fatalf("UpsertHarnessGrant: %v", err)
	}
	if _, err := st.ApproveHarnessGrantWithBaseRevision(ctx, workerRec.ID, "ok", baseRev); err != nil {
		t.Fatalf("ApproveHarnessGrantWithBaseRevision: %v", err)
	}

	svc := &fakeGrantConfigSessionService{
		sess: domain.Session{
			SessionRecord: domain.SessionRecord{
				ID:       parentRec.ID,
				Harness:  domain.HarnessAgy,
				Activity: domain.Activity{State: domain.ActivityExited},
				Metadata: domain.SessionMetadata{Model: "gemini-4-hydrogen", Effort: "high"},
			},
		},
		sendNotRun: true,
	}

	// First dispatch on boot-1 automatically resumes exited ParentSessionID and wakes it once.
	dispatchPendingGrantQA(ctx, st, svc, workerRec.ID, "boot-1", nil, slog.New(slog.DiscardHandler))
	// Duplicate call in the same boot must be ignored cleanly.
	dispatchPendingGrantQA(ctx, st, svc, workerRec.ID, "boot-1", nil, slog.New(slog.DiscardHandler))

	svc.mu.Lock()
	resumesAfterBoot1 := svc.resumeCalls
	sendsAfterBoot1 := len(svc.sentWithState)
	svc.mu.Unlock()
	if resumesAfterBoot1 != 1 || sendsAfterBoot1 != 1 {
		t.Fatalf("expected 1 resume + 1 send in boot-1, got resume=%d send=%d", resumesAfterBoot1, sendsAfterBoot1)
	}

	// Simulate daemon restart BEFORE QA started: recoverPendingGrantQAs picks up the persisted pending Grant on boot-2.
	svc.mu.Lock()
	svc.sess.Activity.State = domain.ActivityExited
	svc.sendNotRun = true
	svc.mu.Unlock()

	recoverPendingGrantQAs(ctx, st, svc, "boot-2", nil, slog.New(slog.DiscardHandler))
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		svc.mu.Lock()
		gotSends := len(svc.sentWithState)
		svc.mu.Unlock()
		if gotSends >= 2 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	svc.mu.Lock()
	resumesAfterBoot2 := svc.resumeCalls
	sendsAfterBoot2 := len(svc.sentWithState)
	svc.mu.Unlock()
	if resumesAfterBoot2 != 2 || sendsAfterBoot2 != 2 {
		t.Fatalf("expected boot-2 startup recovery to resume+send once, got resume=%d send=%d", resumesAfterBoot2, sendsAfterBoot2)
	}

	// Once AcquireHarnessRun records a round, boot-3 recovery must NOT wake again.
	if _, err := st.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: workerRec.ID,
		RunID:     "run-qa-1",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  baseRev,
	}); err != nil {
		t.Fatalf("AcquireHarnessRun: %v", err)
	}
	recoverPendingGrantQAs(ctx, st, svc, "boot-3", nil, slog.New(slog.DiscardHandler))
	time.Sleep(50 * time.Millisecond)
	svc.mu.Lock()
	finalSends := len(svc.sentWithState)
	svc.mu.Unlock()
	if finalSends != 2 {
		t.Fatalf("expected no duplicate wake once round exists, got send=%d", finalSends)
	}

	// Without a parent, the daemon can dispatch the approved task directly.
	orphanRec, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: "proj-qa-resume",
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		CreatedAt: now,
		UpdatedAt: now,
		Metadata:  domain.SessionMetadata{WorkspacePath: wt, Model: "gpt-6.2-sol", Effort: "low"},
	})
	if err != nil {
		t.Fatalf("create orphan worker: %v", err)
	}
	if _, err := st.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    orphanRec.ID,
		Scope:        "READ_ONLY",
		Role:         "EXECUTOR",
		Model:        "gpt-6.2-sol",
		OwnerOLID:    "OL-2026-12-10-R2",
		Phase:        "PHASE_2",
		BaseRevision: baseRev,
	}); err != nil {
		t.Fatalf("UpsertHarnessGrant orphan: %v", err)
	}
	if _, err := st.ApproveHarnessGrantWithBaseRevision(ctx, orphanRec.ID, "ok", baseRev); err != nil {
		t.Fatalf("ApproveHarnessGrant orphan: %v", err)
	}
	runs := 0
	runQA := func(_ context.Context, sid domain.SessionID) error {
		runs++
		if sid != orphanRec.ID {
			t.Fatalf("wrong worker: got %s, want %s", sid, orphanRec.ID)
		}
		return nil
	}
	dispatchPendingGrantQA(ctx, st, svc, orphanRec.ID, "boot-3", runQA, slog.New(slog.DiscardHandler))
	dispatchPendingGrantQA(ctx, st, svc, orphanRec.ID, "boot-3", runQA, slog.New(slog.DiscardHandler))
	orphanSnap, err := st.GetHarnessReviewSnapshot(ctx, orphanRec.ID)
	if err != nil {
		t.Fatalf("GetHarnessReviewSnapshot orphan: %v", err)
	}
	if runs != 1 || orphanSnap.State.ReviewStatus == sqlitestore.HarnessReviewStatusNeedsYou {
		t.Fatalf("expected one direct dispatch with no missing-link blocker: runs=%d state=%+v", runs, orphanSnap.State)
	}
}

func TestHarnessRestartRecovery_AfterLintRecordedBeforeQA_RecoversOnceAndBlocksDuplicates(t *testing.T) {
	runCase := func(t *testing.T, mode string) {
		t.Helper()
		ctx := context.Background()
		st, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
		if err != nil {
			t.Fatalf("openStore: %v", err)
		}
		t.Cleanup(func() { _ = st.Close() })

		worktree, baseRev := initTestGitWorktree(t)
		now := time.Now().UTC()
		if err := st.UpsertProject(ctx, domain.ProjectRecord{ID: "proj-lint-rec", Path: worktree, RegisteredAt: now}); err != nil {
			t.Fatalf("UpsertProject: %v", err)
		}
		if err := st.SetProjectHarnessCommands(ctx, "proj-lint-rec", "echo lint", "echo test"); err != nil {
			t.Fatalf("SetProjectHarnessCommands: %v", err)
		}
		if _, err := st.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
			ScopeType: sqlitestore.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "codex", Model: "gpt-6.2-sol",
		}); err != nil {
			t.Fatalf("UpsertRoleConfig EXECUTOR: %v", err)
		}
		if _, err := st.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
			ScopeType: sqlitestore.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-6-luna",
		}); err != nil {
			t.Fatalf("UpsertRoleConfig TESTER: %v", err)
		}

		parentRec, err := st.CreateSession(ctx, domain.SessionRecord{
			ProjectID: "proj-lint-rec",
			Kind:      domain.KindOrchestrator,
			Harness:   domain.HarnessAgy,
			Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
			CreatedAt: now,
			UpdatedAt: now,
			Metadata:  domain.SessionMetadata{WorkspacePath: worktree, Model: "gemini-4-hydrogen"},
		})
		if err != nil {
			t.Fatalf("create parent: %v", err)
		}
		workerRec, err := st.CreateSession(ctx, domain.SessionRecord{
			ProjectID:       "proj-lint-rec",
			ParentSessionID: parentRec.ID,
			Kind:            domain.KindWorker,
			Harness:         domain.HarnessCodex,
			CreatedAt:       now,
			UpdatedAt:       now,
			Metadata:        domain.SessionMetadata{WorkspacePath: worktree, Model: "gpt-6.2-sol"},
		})
		if err != nil {
			t.Fatalf("create worker: %v", err)
		}

		if _, err := st.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
			SessionID:    workerRec.ID,
			Scope:        "READ_ONLY",
			Role:         "EXECUTOR",
			Model:        "gpt-6.2-sol",
			OwnerOLID:    "OL-2026-12-11-QA1",
			Phase:        sqlitestore.HarnessPhase2,
			BaseRevision: baseRev,
		}); err != nil {
			t.Fatalf("UpsertHarnessGrant: %v", err)
		}
		approved, err := st.ApproveHarnessGrantWithBaseRevision(ctx, workerRec.ID, "approved", baseRev)
		if err != nil {
			t.Fatalf("ApproveHarnessGrantWithBaseRevision: %v", err)
		}

		// Boot 1: claim dispatch and record LINT round before QA opens.
		svc := &fakeGrantConfigSessionService{
			sess: domain.Session{
				SessionRecord: domain.SessionRecord{
					ID:       parentRec.ID,
					Harness:  domain.HarnessAgy,
					Activity: domain.Activity{State: domain.ActivityIdle},
					Metadata: domain.SessionMetadata{Model: "gemini-4-hydrogen"},
				},
			},
		}
		dispatchPendingGrantQA(ctx, st, svc, workerRec.ID, "boot-1", nil, slog.New(slog.DiscardHandler))

		const preBootRunID = "run-preboot-lint-1"
		if _, err := st.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
			SessionID:        workerRec.ID,
			RunID:            preBootRunID,
			Stage:            sqlitestore.HarnessStageLint,
			Revision:         baseRev,
			PID:              91919,
			LintCmd:          "echo lint",
			TestCmd:          "echo test",
			ExecutorProvider: "codex",
			ExecutorModel:    "gpt-6.2-sol",
			ReviewerProvider: "codex",
			ReviewerModel:    "gpt-6-luna",
		}); err != nil {
			t.Fatalf("AcquireHarnessRun(LINT): %v", err)
		}
		if mode == "lint_pass" {
			if _, err := st.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
				SessionID:        workerRec.ID,
				RunID:            preBootRunID,
				ExpectedRevision: baseRev,
				Status:           sqlitestore.HarnessRoundStatusPass,
				Summary:          "lint passed before restart",
			}); err != nil {
				t.Fatalf("CompleteHarnessRun(LINT PASS): %v", err)
			}
		}

		// Simulate daemon restart into Boot 2 with exited parent chat.
		svc.mu.Lock()
		svc.sess.Activity.State = domain.ActivityExited
		svc.sendNotRun = true
		svc.mu.Unlock()

		var (
			qaMu        sync.Mutex
			qaRequests  []harnessloop.QARequest
			qaStartedCh = make(chan harnessloop.QARequest, 2)
			releaseQA   = make(chan struct{})
		)
		coord := &harnessloop.Coordinator{
			Store: st,
			ConfirmRunStoppedFn: func(_ context.Context, _ sqlitestore.HarnessReviewState) (bool, string) {
				return true, ""
			},
			RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (harnessloop.LintTestResult, error) {
				return harnessloop.LintTestResult{Passed: true, Digest: "ok"}, nil
			},
			DefaultAutoQAFn: func(_ context.Context, req harnessloop.QARequest) (harnessloop.QAResult, error) {
				qaMu.Lock()
				qaRequests = append(qaRequests, req)
				qaMu.Unlock()
				qaStartedCh <- req
				<-releaseQA
				return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusPass, Summary: "qa passed once"}, nil
			},
		}

		preBoot, err := coord.CaptureStartupRuns(ctx)
		if err != nil {
			t.Fatalf("CaptureStartupRuns: %v", err)
		}
		if _, err := coord.ReconcileCapturedRuns(ctx, preBoot); err != nil {
			t.Fatalf("ReconcileCapturedRuns: %v", err)
		}

		// Grant must be preserved with no re-approval required.
		grantBoot2, err := st.GetHarnessGrant(ctx, workerRec.ID)
		if err != nil {
			t.Fatalf("GetHarnessGrant boot-2: %v", err)
		}
		if grantBoot2.ApprovalStatus != sqlitestore.HarnessGrantRunning ||
			grantBoot2.OwnerOLID != approved.OwnerOLID ||
			grantBoot2.BaseRevision != baseRev ||
			grantBoot2.QADispatchToken != approved.QADispatchToken {
			t.Fatalf("grant was not preserved across restart: got=%+v wantToken=%q", grantBoot2, approved.QADispatchToken)
		}

		recoverPendingGrantQAs(ctx, st, svc, "boot-2", nil, slog.New(slog.DiscardHandler))
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			svc.mu.Lock()
			got := len(svc.sentMessages)
			svc.mu.Unlock()
			if got >= 2 {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}

		// Duplicate recovery/dispatch in boot-2 must not send another wake.
		dispatchPendingGrantQA(ctx, st, svc, workerRec.ID, "boot-2", nil, slog.New(slog.DiscardHandler))
		recoverPendingGrantQAs(ctx, st, svc, "boot-2", nil, slog.New(slog.DiscardHandler))
		time.Sleep(40 * time.Millisecond)

		svc.mu.Lock()
		msgs := append([]string(nil), svc.sentMessages...)
		svc.mu.Unlock()
		if len(msgs) != 2 {
			t.Fatalf("expected exactly 1 boot-1 wake and 1 boot-2 recovery wake, got %d (%v)", len(msgs), msgs)
		}
		if !strings.Contains(msgs[1], string(workerRec.ID)) || !strings.Contains(msgs[1], baseRev) {
			t.Fatalf("expected recovery wake to include exact sessionId %s and revision %s, got %q", workerRec.ID, baseRev, msgs[1])
		}

		// Mount HarnessReviewController to test `ao harness-review run`, 409 HARNESS_RUN_BUSY, and late stale verdicts.
		r := chi.NewRouter()
		r.Use(caller.Middleware)
		ctrl := &controllers.HarnessReviewController{Store: st, Coordinator: coord}
		ctrl.Register(r)

		postRun := func(fromAgent bool) *httptest.ResponseRecorder {
			req := httptest.NewRequest(http.MethodPost, "/sessions/"+string(workerRec.ID)+"/harness-review/run", bytes.NewReader([]byte(`{}`)))
			req.Header.Set("Content-Type", "application/json")
			if fromAgent {
				req.Header.Set(caller.Header, string(parentRec.ID))
			}
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)
			return rec
		}

		type runResp struct {
			code int
			body string
		}
		runDone := make(chan runResp, 1)
		go func() {
			rec := postRun(true)
			runDone <- runResp{code: rec.Code, body: rec.Body.String()}
		}()

		var activeReq harnessloop.QARequest
		select {
		case activeReq = <-qaStartedCh:
		case <-time.After(5 * time.Second):
			t.Fatal("timed out waiting for QA to start after boot-2 recovery")
		}
		if activeReq.SessionID != workerRec.ID || activeReq.Revision != baseRev || activeReq.QARoundID == "" {
			close(releaseQA)
			t.Fatalf("unexpected QA request identity: %+v (want session=%s rev=%s)", activeReq, workerRec.ID, baseRev)
		}

		// Duplicate non-agent trigger while QA is active must return 409 HARNESS_RUN_BUSY.
		busyRec := postRun(false)
		if busyRec.Code != http.StatusConflict || !strings.Contains(busyRec.Body.String(), "HARNESS_RUN_BUSY") {
			close(releaseQA)
			t.Fatalf("expected 409 HARNESS_RUN_BUSY while QA active, got %d %s", busyRec.Code, busyRec.Body.String())
		}
		// Duplicate agent trigger (`ao harness-review run`) while QA is active must coalesce without starting another QA.
		coalesceRec := postRun(true)
		if coalesceRec.Code != http.StatusOK {
			close(releaseQA)
			t.Fatalf("expected 200 coalesce while QA active, got %d %s", coalesceRec.Code, coalesceRec.Body.String())
		}

		// Late stale verdicts (stale runId, stale qaRoundId, stale expectedRevision) must return 409 HARNESS_STALE_RUN.
		postQA := func(runID, qaRoundID, expectedRev, status string) *httptest.ResponseRecorder {
			payload, _ := json.Marshal(map[string]any{
				"runId":            runID,
				"qaRoundId":        qaRoundID,
				"expectedRevision": expectedRev,
				"status":           status,
				"summary":          "stale fail",
			})
			req := httptest.NewRequest(http.MethodPost, "/sessions/"+string(workerRec.ID)+"/harness-review/qa-submit", bytes.NewReader(payload))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)
			return rec
		}
		for _, staleCase := range []struct {
			name, runID, qaRoundID, rev string
		}{
			{"stale_run_id", preBootRunID, activeReq.QARoundID, baseRev},
			{"stale_qa_round_id", activeReq.RunID, string(workerRec.ID) + ":LINT:" + baseRev + ":1", baseRev},
			{"stale_expected_revision", activeReq.RunID, activeReq.QARoundID, "deadbeef0000"},
		} {
			sRec := postQA(staleCase.runID, staleCase.qaRoundID, staleCase.rev, "QA_FAIL")
			if sRec.Code != http.StatusConflict || !strings.Contains(sRec.Body.String(), "HARNESS_STALE_RUN") {
				close(releaseQA)
				t.Fatalf("%s: expected 409 HARNESS_STALE_RUN, got %d %s", staleCase.name, sRec.Code, sRec.Body.String())
			}
		}

		close(releaseQA)
		select {
		case res := <-runDone:
			if res.code != http.StatusOK {
				t.Fatalf("expected 200 from recovered run, got %d %s", res.code, res.body)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("timed out waiting for recovered TriggerReview completion")
		}

		// Duplicate `ao harness-review run` after QA_PASS must return existing snapshot without re-running QA.
		dupAfterPass := postRun(true)
		if dupAfterPass.Code != http.StatusOK {
			t.Fatalf("expected 200 idempotent snapshot after QA_PASS, got %d %s", dupAfterPass.Code, dupAfterPass.Body.String())
		}
		// Subsequent boot recovery must not wake again.
		recoverPendingGrantQAs(ctx, st, svc, "boot-3", nil, slog.New(slog.DiscardHandler))
		time.Sleep(40 * time.Millisecond)

		qaMu.Lock()
		gotQACalls := len(qaRequests)
		qaMu.Unlock()
		if gotQACalls != 1 {
			t.Fatalf("expected QA to run ONCE across restart recovery and duplicates, got %d", gotQACalls)
		}

		finalSnap, err := st.GetHarnessReviewSnapshot(ctx, workerRec.ID)
		if err != nil {
			t.Fatalf("GetHarnessReviewSnapshot: %v", err)
		}
		if finalSnap.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass ||
			finalSnap.State.QAFailCount != 0 ||
			finalSnap.State.LintAttempts != 0 {
			t.Fatalf("unexpected final review state/counters: %+v", finalSnap.State)
		}
		finalGrant, err := st.GetHarnessGrant(ctx, workerRec.ID)
		if err != nil {
			t.Fatalf("GetHarnessGrant final: %v", err)
		}
		if finalGrant.QADispatchStatus != sqlitestore.HarnessQADispatchReviewStarted ||
			finalGrant.ApprovalStatus != sqlitestore.HarnessGrantRunning ||
			finalGrant.OwnerOLID != approved.OwnerOLID {
			t.Fatalf("unexpected final grant state: %+v", finalGrant)
		}
		svc.mu.Lock()
		finalWakeCount := len(svc.sentMessages)
		svc.mu.Unlock()
		if finalWakeCount != 2 {
			t.Fatalf("expected no wake after QA_PASS, got %d wakes", finalWakeCount)
		}
	}

	t.Run("restart_after_LINT_PASS_before_QA_opened", func(t *testing.T) {
		runCase(t, "lint_pass")
	})
	t.Run("restart_after_LINT_interrupted_before_QA_opened", func(t *testing.T) {
		runCase(t, "lint_interrupted")
	})
}

func TestHarnessStaleWatcher_FencesActiveRunAndMarksCleanDriftStale(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	st, err := openStore(config.Config{DataDir: dataDir}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = st.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	sessionID := seedDaemonHarnessSession(t, st, worktree, baseRev)

	if _, err := st.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:    sessionID,
		Scope:        "app.txt",
		Role:         "EXECUTOR",
		Model:        "gpt-5.4",
		OwnerOLID:    "OL-2026-12-16-004",
		Phase:        sqlitestore.HarnessPhase2,
		BaseRevision: baseRev,
	}); err != nil {
		t.Fatalf("UpsertHarnessGrant: %v", err)
	}
	if _, err := st.ApproveHarnessGrantWithBaseRevision(ctx, sessionID, "approved", baseRev); err != nil {
		t.Fatalf("ApproveHarnessGrantWithBaseRevision: %v", err)
	}

	rev1, _, err := harnessloop.ComputeWorktreeRevision(ctx, worktree)
	if err != nil {
		t.Fatalf("ComputeWorktreeRevision: %v", err)
	}
	round1, err := st.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     "run-stale-watch-1",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  rev1,
		LintCmd:   "echo ok",
		TestCmd:   "echo ok",
	})
	if err != nil {
		t.Fatalf("AcquireHarnessRun: %v", err)
	}
	if _, err := st.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "run-stale-watch-1",
		QARoundID:        round1.ID,
		ExpectedRevision: rev1,
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "qa pass",
	}); err != nil {
		t.Fatalf("CompleteHarnessRun: %v", err)
	}

	// Drift the worktree after QA_PASS.
	if err := os.WriteFile(filepath.Join(worktree, "app.txt"), []byte("modified-after-qa\n"), 0o644); err != nil {
		t.Fatalf("write app.txt: %v", err)
	}
	rev2, _, err := harnessloop.ComputeWorktreeRevision(ctx, worktree)
	if err != nil {
		t.Fatalf("ComputeWorktreeRevision rev2: %v", err)
	}

	pendingRevs := make(map[domain.SessionID]string)

	// Tick 1 records pending rev2.
	runHarnessStaleWatcherTick(ctx, st, slog.New(slog.DiscardHandler), pendingRevs)
	if pendingRevs[sessionID] != rev2 {
		t.Fatalf("expected pendingRevs[%s] = %q after tick 1, got %q", sessionID, rev2, pendingRevs[sessionID])
	}

	// Start a new run before Tick 2: watcher must fence and NOT mark STALE.
	if _, err := st.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID,
		RunID:     "run-stale-watch-2",
		Stage:     sqlitestore.HarnessStageLint,
		Revision:  rev2,
	}); err != nil {
		t.Fatalf("AcquireHarnessRun run-2: %v", err)
	}
	runHarnessStaleWatcherTick(ctx, st, slog.New(slog.DiscardHandler), pendingRevs)
	if _, ok := pendingRevs[sessionID]; ok {
		t.Fatalf("expected pendingRevs cleared while run-2 is active")
	}
	snapActive, err := st.GetHarnessReviewSnapshot(ctx, sessionID)
	if err != nil {
		t.Fatalf("GetHarnessReviewSnapshot: %v", err)
	}
	if snapActive.State.ActiveRunID != "run-stale-watch-2" || snapActive.State.ReviewStatus == sqlitestore.HarnessReviewStatusStale {
		t.Fatalf("expected active run-2 not marked STALE, got %+v", snapActive.State)
	}

	// Complete run-2 as QA_PASS on rev2, then drift to rev3: two ticks must mark STALE via MarkStaleIfMatches.
	if _, err := st.TransitionHarnessStage(ctx, sqlitestore.TransitionHarnessStageInput{
		SessionID:        sessionID,
		RunID:            "run-stale-watch-2",
		NextStage:        sqlitestore.HarnessStageQA,
		ExpectedRevision: rev2,
	}); err != nil {
		t.Fatalf("TransitionHarnessStage: %v", err)
	}
	if _, err := st.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sessionID,
		RunID:            "run-stale-watch-2",
		ExpectedRevision: rev2,
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "qa pass 2",
	}); err != nil {
		t.Fatalf("CompleteHarnessRun run-2: %v", err)
	}
	if err := os.WriteFile(filepath.Join(worktree, "app.txt"), []byte("modified-after-qa-2\n"), 0o644); err != nil {
		t.Fatalf("write app.txt rev3: %v", err)
	}
	rev3, _, err := harnessloop.ComputeWorktreeRevision(ctx, worktree)
	if err != nil {
		t.Fatalf("ComputeWorktreeRevision rev3: %v", err)
	}
	runHarnessStaleWatcherTick(ctx, st, slog.New(slog.DiscardHandler), pendingRevs)
	runHarnessStaleWatcherTick(ctx, st, slog.New(slog.DiscardHandler), pendingRevs)
	snapStale, err := st.GetHarnessReviewSnapshot(ctx, sessionID)
	if err != nil {
		t.Fatalf("GetHarnessReviewSnapshot stale: %v", err)
	}
	if snapStale.State.ReviewStatus != sqlitestore.HarnessReviewStatusStale || snapStale.State.CurrentRevision != rev3 {
		t.Fatalf("expected STALE at rev3 %q, got %+v", rev3, snapStale.State)
	}
}
