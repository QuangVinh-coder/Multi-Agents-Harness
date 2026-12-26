package daemon

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// realSQLiteReviewLauncher exercises the REAL SQLite CreateReviewConversation foreign-key
// contract (review.session_id -> sessions.id) and persists real assistant messages so daemon
// review bridges (buildHarnessSpecQAFn, buildHarnessGuildQAFn, buildHarnessIntegratedUATFnWithReviewer)
// run end-to-end through their real polling & JSON parsers.
type realSQLiteReviewLauncher struct {
	store   *sqlite.Store
	mu      sync.Mutex
	spawned []reviewcore.LaunchSpec
	onSpawn func(ctx context.Context, spec reviewcore.LaunchSpec) (string, error)
}

func (l *realSQLiteReviewLauncher) InterfaceMode(domain.ReviewerHarness) domain.ReviewerInterfaceMode {
	return domain.ReviewerInterfaceChat
}

func (l *realSQLiteReviewLauncher) Preflight(context.Context, domain.ReviewerHarness, string, ...domain.ReviewerInterfaceMode) error {
	return nil
}

func (l *realSQLiteReviewLauncher) Spawn(ctx context.Context, spec reviewcore.LaunchSpec) (reviewcore.LaunchResult, error) {
	l.mu.Lock()
	l.spawned = append(l.spawned, spec)
	handler := l.onSpawn
	l.mu.Unlock()

	now := time.Now().UTC()
	convID := "conv-" + uuid.NewString()[:8]
	// REAL SQLite CreateReviewConversation — fails immediately with "sql: no rows in result set"
	// or FK violation if ensureStudioReviewRecord failed to persist a valid review anchor!
	conv, err := l.store.CreateReviewConversation(ctx, convID, spec.ReviewSessionID, spec.ProjectID, spec.WorkerID, now)
	if err != nil {
		return reviewcore.LaunchResult{}, fmt.Errorf("open conversation: %w", err)
	}
	genID := "gen-" + convID
	if claimed, cErr := l.store.ClaimReviewChatController(ctx, spec.ReviewSessionID, "prov-"+convID, genID, now); cErr != nil || !claimed {
		return reviewcore.LaunchResult{}, fmt.Errorf("claim review chat controller (claimed=%v): %w", claimed, cErr)
	}

	var promptText string
	switch {
	case spec.HarnessSpecQA != nil:
		promptText, _ = reviewcore.BuildHarnessSpecQAPrompt(spec)
	case spec.HarnessRedTeam != nil:
		promptText, _ = reviewcore.BuildHarnessRedTeamPrompt(spec)
	case spec.HarnessQA != nil:
		promptText, _ = reviewcore.BuildHarnessQAPrompt(spec)
	default:
		promptText = "review"
	}

	turnID := "turn-" + convID
	pTurnID := "pturn-" + convID
	if _, uErr := l.store.AppendReviewUserMessage(ctx, conv.ID, spec.WorkerID, spec.ReviewSessionID, genID, domain.ConversationMessage{
		ID:     "u-" + convID,
		Text:   promptText,
		Origin: domain.MessageOriginDaemon,
	}, turnID, now); uErr != nil {
		return reviewcore.LaunchResult{}, fmt.Errorf("append review user message: %w", uErr)
	}
	if bErr := l.store.BindTurnToProvider(ctx, turnID, pTurnID, now); bErr != nil {
		return reviewcore.LaunchResult{}, fmt.Errorf("bind review turn: %w", bErr)
	}

	reply := `{"status":"QA_PASS","summary":"verified","findings":[]}`
	if handler != nil {
		var hErr error
		reply, hErr = handler(ctx, spec)
		if hErr != nil {
			_ = l.store.SettleTurn(ctx, conv.ID, pTurnID, domain.TurnStateFailed, hErr.Error(), now.Add(time.Millisecond))
			return reviewcore.LaunchResult{}, hErr
		}
	}
	if aErr := l.store.SettleAssistantMessage(ctx, conv.ID, "item-"+convID, pTurnID, reply, "a-"+convID, now.Add(time.Millisecond)); aErr != nil {
		return reviewcore.LaunchResult{}, fmt.Errorf("settle assistant message: %w", aErr)
	}
	if sErr := l.store.SettleTurn(ctx, conv.ID, pTurnID, domain.TurnStateCompleted, "", now.Add(2*time.Millisecond)); sErr != nil {
		return reviewcore.LaunchResult{}, fmt.Errorf("settle review turn: %w", sErr)
	}
	return reviewcore.LaunchResult{HandleID: "review-chat:" + spec.ReviewSessionID}, nil
}

func (l *realSQLiteReviewLauncher) RestoreTerminal(context.Context, reviewcore.LaunchSpec) (reviewcore.LaunchResult, error) {
	return reviewcore.LaunchResult{}, nil
}
func (l *realSQLiteReviewLauncher) Notify(context.Context, string, reviewcore.LaunchSpec) error {
	return nil
}
func (l *realSQLiteReviewLauncher) Alive(context.Context, string, string) (bool, error) {
	return false, nil
}
func (l *realSQLiteReviewLauncher) Reusable(domain.ReviewerHarness) bool { return false }
func (l *realSQLiteReviewLauncher) Cancel(context.Context, string, domain.ReviewerHarness) error {
	return nil
}
func (l *realSQLiteReviewLauncher) Destroy(context.Context, string) error { return nil }

type recordingSQLiteSpawnSessionService struct {
	controllers.SessionService
	store        *sqlite.Store
	projectPath  string
	mu           sync.Mutex
	spawnConfigs []ports.SpawnConfig
	sendCalls    int
}

func (s *recordingSQLiteSpawnSessionService) Spawn(ctx context.Context, cfg ports.SpawnConfig) (domain.Session, int, int, error) {
	s.mu.Lock()
	s.spawnConfigs = append(s.spawnConfigs, cfg)
	s.mu.Unlock()

	wsPath := s.projectPath
	if !cfg.InPlaceWorkspace {
		wsPath = filepath.Join(s.projectPath, ".fake-wt", uuid.NewString()[:6])
	}
	now := time.Now().UTC().Truncate(time.Second)
	rec, err := s.store.CreateSession(ctx, domain.SessionRecord{
		ProjectID:   cfg.ProjectID,
		DisplayName: cfg.DisplayName,
		Kind:        cfg.Kind,
		Harness:     cfg.Harness,
		Activity:    domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata: domain.SessionMetadata{
			Branch:        "dev-in-place-real",
			WorkspacePath: wsPath,
			Model:         cfg.AgentConfig.Model,
			Effort:        cfg.AgentConfig.Effort,
			Prompt:        cfg.Prompt,
		},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		return domain.Session{}, 0, 0, err
	}
	return domain.Session{SessionRecord: rec}, len(cfg.Prompt), 0, nil
}

func (s *recordingSQLiteSpawnSessionService) Send(_ context.Context, _ domain.SessionID, _ string, _ *ports.SpawnAttachment) error {
	s.mu.Lock()
	s.sendCalls++
	s.mu.Unlock()
	return nil
}

func TestStudioDAG_InPlaceBranchLease_RealBridgesAndReviewAnchors(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	projPath, _ := initTestGitWorktree(t)
	if out, cErr := exec.Command("git", "-C", projPath, "checkout", "-b", "dev-in-place-real").CombinedOutput(); cErr != nil {
		t.Fatalf("git checkout -b dev-in-place-real: %v\n%s", cErr, string(out))
	}

	now := time.Now().UTC().Truncate(time.Second)
	const pid = domain.ProjectID("proj-real-bridges")
	if err := store.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: projPath, RegisteredAt: now}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        sqlitestore.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       sqlitestore.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: sqlitestore.HarnessVerificationProfileUnity3DStudio,
	}); err != nil {
		t.Fatal(err)
	}
	for _, rc := range []sqlitestore.UpsertRoleConfigInput{
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "EXECUTOR", Provider: "codex", Model: "gpt-6.2-sol"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "TESTER", Provider: "agy", Model: "gemini-4-carbon-high"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "RED_TEAM", Provider: "claude-code", Model: "claude-sonnet-4-6"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "CTO", Provider: "codex", Model: "gpt-6-luna"},
	} {
		if _, err := store.UpsertRoleConfig(ctx, rc); err != nil {
			t.Fatal(err)
		}
	}
	// Configure project-scoped Guild override to verify H4 + C4 routing on buildEnsureNodeSessionFn.
	_ = store.SeedDefaultHarnessStudioGuilds(ctx)
	if _, err := store.UpsertHarnessStudioGuild(ctx, sqlitestore.UpsertHarnessStudioGuildInput{
		ScopeType:             sqlitestore.HarnessRoleScopeProject,
		ScopeID:               string(pid),
		GuildID:               sqlitestore.HarnessGuildGameplayUI,
		Provider:              "codex",
		Model:                 "gpt-6.2-sol",
		Effort:                "high",
		AllowedWriteGlobs:     []string{"Assets/Scripts/**"},
		RequiredEvidenceKinds: []string{sqlitestore.HarnessEvidencePlaymodeScreenshot},
	}); err != nil {
		t.Fatal(err)
	}

	// Orchestrator anchored at a DIFFERENT worktree path so we prove C1: SPEC_QA picks proj.Path under IN_PLACE_BRANCH_LEASE!
	staleOrchWT := t.TempDir()
	orchSess, err := store.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindOrchestrator,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "main", WorkspacePath: staleOrchWT},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		t.Fatal(err)
	}

	launcher := &realSQLiteReviewLauncher{
		store: store,
		onSpawn: func(_ context.Context, spec reviewcore.LaunchSpec) (string, error) {
			if spec.HarnessSpecQA != nil {
				return "```json\n" + `{
					"id": "qc-real-bridge-1",
					"status": "CONTRACT_LOCKED",
					"normalizedBrief": "Real bridge in-place contract",
					"acceptanceCriteria": [{
						"id": "AC-1",
						"guildId": "guild.gameplay_ui",
						"title": "PlayMode screenshot verified",
						"requiredEvidenceKind": "playmode_screenshot",
						"mandatory": true
					}],
					"rubric": {"Runtime": {"weight": 1.0, "passThreshold": "PASS"}}
				}` + "\n```", nil
			}
			return "```json\n" + `{"status":"QA_PASS","summary":"Independent SQLite-anchored review passed","findings":[]}` + "\n```", nil
		},
	}

	// 1. REAL buildHarnessSpecQAFn with empty RootSessionID -> anchors to orchSess, uses proj.Path (C1), passes real CreateReviewConversation (C3)!
	specQAFn := buildHarnessSpecQAFn(store, launcher, fakeReadOnlyChecker{}, nil, nil)
	specOut, err := specQAFn(ctx, harnessloop.SpecQAInvocation{
		ProjectID:         pid,
		BatchID:           "batch-real-1",
		RootSessionID:     "", // intentionally empty to prove ensureStudioReviewRecord anchor!
		Brief:             "Build HUD counter",
		ArchitectProvider: "agy",
		ArchitectModel:    "gemini-4-carbon-high",
	})
	if err != nil {
		t.Fatalf("REAL buildHarnessSpecQAFn failed: %v", err)
	}
	if specOut.ContractID != "qc-real-bridge-1" || len(specOut.AcceptanceCriteria) != 1 {
		t.Fatalf("unexpected SPEC_QA output: %+v", specOut)
	}
	if len(launcher.spawned) != 1 || launcher.spawned[0].WorkspacePath != projPath {
		t.Fatalf("C1 regression: SPEC_QA workspace=%q, want proj.Path=%q", launcher.spawned[0].WorkspacePath, projPath)
	}

	// 2. REAL buildEnsureNodeSessionFn under IN_PLACE_BRANCH_LEASE -> spawns worker on proj.Path with Guild model & DeferInitialTurn=true (C4/C5/H4)!
	pol, err := store.GetHarnessProjectPolicy(ctx, pid)
	if err != nil {
		t.Fatal(err)
	}
	guild, err := store.ResolveHarnessStudioGuild(ctx, string(pid), "", sqlitestore.HarnessGuildGameplayUI)
	if err != nil {
		t.Fatal(err)
	}
	spawnSvc := &recordingSQLiteSpawnSessionService{store: store, projectPath: projPath}
	dagSvc := &harnessStudioDAGService{store: store, sessionSvc: spawnSvc}
	ensureFn := dagSvc.buildEnsureNodeSessionFn(pol, projPath, orchSess.ID)
	node := sqlitestore.HarnessProductionDAGNode{
		ID:                "node-hud-1",
		BatchID:           "batch-real-1",
		ProjectID:         pid,
		PhaseNo:           sqlitestore.HarnessDAGPhaseNoSpecialistExec,
		GuildID:           sqlitestore.HarnessGuildGameplayUI,
		Title:             "HUD Counter",
		TaskPrompt:        "Implement HUD counter",
		AllowedFilesScope: "Assets/Scripts/**",
	}
	workerSID, err := ensureFn(ctx, node, guild)
	if err != nil {
		t.Fatalf("REAL buildEnsureNodeSessionFn failed: %v", err)
	}
	if len(spawnSvc.spawnConfigs) != 1 {
		t.Fatalf("expected 1 Spawn call, got %d", len(spawnSvc.spawnConfigs))
	}
	sc := spawnSvc.spawnConfigs[0]
	if !sc.InPlaceWorkspace || !sc.DeferInitialTurn || sc.GuildID != sqlitestore.HarnessGuildGameplayUI || sc.AgentConfig.Model != "gpt-6.2-sol" || sc.AgentConfig.Effort != "high" {
		t.Fatalf("C4/C5/H4 regression in SpawnConfig: %+v", sc)
	}
	if spawnSvc.sendCalls != 0 {
		t.Fatalf("C5 regression: DeferInitialTurn violated with %d Send calls", spawnSvc.sendCalls)
	}
	workerSess, ok, err := store.GetSession(ctx, workerSID)
	if err != nil || !ok || workerSess.Metadata.WorkspacePath != projPath {
		t.Fatalf("in-place worker session workspace mismatch: ok=%v err=%v ws=%q", ok, err, workerSess.Metadata.WorkspacePath)
	}

	// Persist DAG node bound to workerSID so Phase 4 evidence collection can discover it.
	if _, err := store.UpsertHarnessProductionDAGNodes(ctx, pid, "batch-real-1", []sqlitestore.UpsertHarnessProductionDAGNodeInput{{
		ID:                node.ID,
		BatchID:           node.BatchID,
		ProjectID:         pid,
		SessionID:         workerSID,
		PhaseNo:           sqlitestore.HarnessDAGPhaseNoSpecialistExec,
		GuildID:           node.GuildID,
		Title:             node.Title,
		TaskPrompt:        node.TaskPrompt,
		AllowedFilesScope: node.AllowedFilesScope,
		SeqOrder:          1,
	}}); err != nil {
		t.Fatal(err)
	}

	// 3. REAL buildHarnessGuildQAFn -> passes REAL CreateReviewConversation with ZERO FK errors (C3)!
	node.SessionID = workerSID
	guildQAFn := buildHarnessGuildQAFn(store, launcher, fakeReadOnlyChecker{}, nil, nil)
	qaRes, err := guildQAFn(ctx, harnessloop.GuildQAInvocation{
		ProjectID:        pid,
		BatchID:          "batch-real-1",
		Node:             node,
		Guild:            guild,
		RunID:            "run-gqa-1",
		RoundNo:          1,
		WorkspaceRoot:    projPath,
		Revision:         "HEAD",
		Contract:         sqlitestore.HarnessQualityContract{ID: specOut.ContractID, AcceptanceCriteria: specOut.AcceptanceCriteria},
		ReviewerProvider: "agy",
		ReviewerModel:    "gemini-4-carbon-high",
	})
	if err != nil {
		t.Fatalf("REAL buildHarnessGuildQAFn failed: %v", err)
	}
	qaStatus := strings.ToUpper(strings.TrimSpace(qaRes.Status))
	if qaStatus != sqlitestore.HarnessRoundStatusPass && qaStatus != "QA_PASS" {
		t.Fatalf("expected GuildQA PASS/QA_PASS, got %+v", qaRes)
	}

	// 4. REAL buildHarnessIntegratedUATFnWithReviewer:
	//    (a) Fails closed when mandatory playmode_screenshot evidence & realAppTestCmd are missing (C8)!
	uatFn := buildHarnessIntegratedUATFnWithReviewer(store, launcher, fakeReadOnlyChecker{}, nil, nil)
	contract := sqlitestore.HarnessQualityContract{
		ID:                 specOut.ContractID,
		ProjectID:          pid,
		BatchID:            "batch-real-1",
		AcceptanceCriteria: specOut.AcceptanceCriteria,
	}
	uatFail, err := uatFn(ctx, harnessloop.IntegratedUATInvocation{
		ProjectID:           pid,
		BatchID:             "batch-real-1",
		RunID:               "run-uat-fail",
		WorkspaceRoot:       projPath,
		VerificationProfile: sqlitestore.HarnessVerificationProfileUnity3DStudio,
		Contract:            contract,
	})
	if err != nil {
		t.Fatalf("UAT fail-closed returned unexpected error: %v", err)
	}
	if uatFail.Passed {
		t.Fatalf("C8 regression: Phase 4 UAT passed without mandatory evidence or realAppTestCmd: %+v", uatFail)
	}

	//    (b) With real on-disk SHA-256 playmode_screenshot + realAppTestCmd + independent ReviewerRoleIntegratedUAT -> PASSES!
	shotRel := "QA_Artifacts/hud_playmode.png"
	shotAbs := filepath.Join(projPath, filepath.FromSlash(shotRel))
	if err := os.MkdirAll(filepath.Dir(shotAbs), 0o755); err != nil {
		t.Fatal(err)
	}
	shotBytes := []byte("\x89PNG\r\n\x1a\nreal-hud-playmode")
	if err := os.WriteFile(shotAbs, shotBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	shotSum := sha256.Sum256(shotBytes)
	if _, err := store.RegisterHarnessEvidenceArtifact(ctx, sqlitestore.RegisterHarnessEvidenceArtifactInput{
		ProjectID:        pid,
		SessionID:        workerSID,
		RunID:            "run-gqa-1",
		ACID:             "AC-1",
		GuildID:          sqlitestore.HarnessGuildGameplayUI,
		Kind:             sqlitestore.HarnessEvidencePlaymodeScreenshot,
		FilePath:         shotRel,
		SHA256:           hex.EncodeToString(shotSum[:]),
		MimeType:         "image/png",
		VerifiedRevision: "HEAD",
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.SetProjectRealAppTestCommand(ctx, pid, "go version"); err != nil {
		t.Fatal(err)
	}
	uatPass, err := uatFn(ctx, harnessloop.IntegratedUATInvocation{
		ProjectID:           pid,
		BatchID:             "batch-real-1",
		RunID:               "run-uat-pass",
		WorkspaceRoot:       projPath,
		VerificationProfile: sqlitestore.HarnessVerificationProfileUnity3DStudio,
		Contract:            contract,
	})
	if err != nil {
		t.Fatalf("REAL buildHarnessIntegratedUATFnWithReviewer pass run error: %v", err)
	}
	if !uatPass.Passed {
		t.Fatalf("expected Phase 4 UAT to pass once realAppTestCmd + on-disk SHA-256 evidence + reviewer pass, got %+v", uatPass)
	}
}
