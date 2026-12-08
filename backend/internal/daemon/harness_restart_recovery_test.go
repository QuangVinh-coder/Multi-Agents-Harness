package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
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
		oldRunID           = "run-old-restart-1"
		exactReviewSessID  = "harness-qa-" + "custom-round-tag"
		exactHandle        = "review-chat:" + exactReviewSessID
		exactLaunchID      = "launch-exact-98765"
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
