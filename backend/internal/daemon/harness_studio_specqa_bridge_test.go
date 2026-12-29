package daemon

import (
	"context"
	"errors"
	"log/slog"
	"os/exec"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// seedSpecialistTask gives a batch one real task so it can reach review after intake.
func seedSpecialistTask(test *testing.T, database *sqlite.Store, projectID domain.ProjectID, batchID string) {
	test.Helper()
	_, writeError := database.UpsertHarnessProductionDAGNodes(test.Context(), projectID, batchID, []store.UpsertHarnessProductionDAGNodeInput{{
		ID: batchID + "-task", ProjectID: projectID, BatchID: batchID, PhaseNo: store.HarnessDAGPhaseNoSpecialistExec,
		Title: "Inventory", TaskPrompt: "Implement inventory", GuildID: "guild.pipeline_tooling", AllowedFilesScope: "src/**", SeqOrder: 1,
	}})
	if writeError != nil {
		test.Fatal(writeError)
	}
}

// checkEmptyStudioRuns verifies that empty starts leave no record and existing empty batches stay paused.
// WARNING: Wait for any dispatched callbacks before checking the zero-turn guarantee.
func checkEmptyStudioRuns(test *testing.T, service *harnessStudioDAGService, projectID domain.ProjectID, reviewCount *int) {
	test.Helper()
	requestContext := context.Background()
	for _, preset := range []string{store.HarnessUnifiedPresetStandard, store.HarnessUnifiedPresetFullStudio} {
		for _, description := range []string{"", "Build inventory"} {
			_, startError := service.StartUnifiedRun(requestContext, controllers.StartUnifiedRunInput{
				ProjectID: projectID, Preset: preset, RunMode: store.HarnessUnifiedRunModeStep, Brief: description,
			})
			if !errors.Is(startError, controllers.ErrHarnessDAGTasksRequired) {
				test.Fatalf("empty %s with %q: %v", preset, description, startError)
			}
		}
	}
	service.WaitAll()
	const firstRunOnly = 1
	runs, listError := service.store.ListHarnessUnifiedRuns(requestContext, projectID, firstRunOnly)
	if listError != nil || len(runs) != 0 || *reviewCount != 0 {
		test.Fatalf("empty plan created %d runs and %d reviews: %v", len(runs), *reviewCount, listError)
	}
	for _, preset := range []string{store.HarnessUnifiedPresetStandard, store.HarnessUnifiedPresetFullStudio} {
		batchID := "empty-" + preset
		_, saveError := service.store.UpsertHarnessUnifiedRun(requestContext, store.UpsertHarnessUnifiedRunInput{
			ProjectID: projectID, BatchID: batchID, PackID: "generic", Preset: preset, RunMode: store.HarnessUnifiedRunModeStep,
			Status: store.HarnessUnifiedStatusAwaitingStepApproval, CurrentPhase: store.HarnessDAGPhaseNoQualityContract,
			CompletedPhase: store.HarnessDAGPhaseNoIntakeDAG, PausedAtPhase: store.HarnessDAGPhaseNoIntakeDAG,
		})
		if saveError != nil {
			test.Fatal(saveError)
		}
		_, continueError := service.ContinueUnifiedRun(requestContext, projectID, batchID)
		_, replayError := service.ReplayUnifiedRun(requestContext, controllers.ReplayUnifiedRunInput{
			ProjectID: projectID, BatchID: batchID, FromPhase: store.HarnessDAGPhaseNoQualityContract,
		})
		service.WaitAll()
		current, readError := service.store.GetHarnessUnifiedRun(requestContext, batchID)
		if !errors.Is(continueError, controllers.ErrHarnessDAGTasksRequired) || !errors.Is(replayError, controllers.ErrHarnessDAGTasksRequired) ||
			readError != nil || current.Status != store.HarnessUnifiedStatusAwaitingStepApproval || *reviewCount != 0 {
			test.Fatalf("%s continue=%v replay=%v read=%v status=%s reviews=%d", preset, continueError, replayError, readError, current.Status, *reviewCount)
		}
	}
}

func TestMainTurnWaitersAndProbesIgnoreAdoptedHelperTurns(test *testing.T) {
	requestContext := context.Background()
	database, openError := openStore(config.Config{DataDir: test.TempDir()}, slog.New(slog.DiscardHandler))
	if openError != nil {
		test.Fatalf("openStore: %v", openError)
	}
	defer func() { _ = database.Close() }()

	baseTime := time.Now().UTC().Truncate(time.Second)
	const projectID = domain.ProjectID("proj-main-turn")
	if projectError := database.UpsertProject(requestContext, domain.ProjectRecord{
		ID:           string(projectID),
		Path:         test.TempDir(),
		RegisteredAt: baseTime,
	}); projectError != nil {
		test.Fatal(projectError)
	}
	session, sessionError := database.CreateSession(requestContext, domain.SessionRecord{
		ProjectID: projectID,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: baseTime},
		CreatedAt: baseTime,
		UpdatedAt: baseTime,
	})
	if sessionError != nil {
		test.Fatal(sessionError)
	}
	conversation, conversationError := database.CreateConversation(requestContext, "conv-main-turn", domain.ConversationScopeSession, projectID, session.ID, baseTime)
	if conversationError != nil {
		test.Fatal(conversationError)
	}

	created, appendError := database.AppendUserMessage(requestContext, conversation.ID, session.ID, "gen-1", domain.ConversationMessage{
		ID:              "msg-main-user",
		Origin:          domain.MessageOriginHuman,
		Text:            "Main Harness prompt",
		ClientMessageID: "client-main-1",
	}, "turn-main", baseTime.Add(time.Second))
	if appendError != nil || !created {
		test.Fatalf("AppendUserMessage: created=%v err=%v", created, appendError)
	}
	if bindError := database.BindTurnToProvider(requestContext, "turn-main", "provider-main", baseTime.Add(2*time.Second)); bindError != nil {
		test.Fatal(bindError)
	}

	progressBeforeHelper := mainTurnProgress(requestContext, database, conversation.ID)

	// Adopt a helper subagent turn that finishes early with an assistant reply.
	if adoptError := database.AdoptProviderTurn(requestContext, conversation.ID, session.ID, "gen-1", "turn-helper", "provider-helper", baseTime.Add(3*time.Second)); adoptError != nil {
		test.Fatal(adoptError)
	}
	if importError := database.AppendImportedUserMessage(requestContext, conversation.ID, "provider-helper", domain.ConversationMessage{
		ID:             "msg-helper-user",
		TurnID:         "turn-helper",
		Role:           domain.MessageRoleUser,
		Origin:         domain.MessageOriginProvider,
		Text:           "Helper subagent prompt",
		ProviderItemID: "provider-item-helper-user",
	}, baseTime.Add(3*time.Second)); importError != nil {
		test.Fatal(importError)
	}
	if activityError := database.UpsertActivity(requestContext, conversation.ID, "provider-helper", domain.ConversationActivity{
		ID:             "act-helper-1",
		Kind:           domain.ActivityKindCommand,
		Status:         domain.ActivityStatusCompleted,
		Summary:        "helper command",
		ProviderItemID: "provider-item-helper-act",
	}, baseTime.Add(4*time.Second)); activityError != nil {
		test.Fatal(activityError)
	}
	if replyError := database.SettleAssistantMessage(
		requestContext,
		conversation.ID,
		"provider-item-helper-assistant",
		"provider-helper",
		`{"status":"QA_PASS","summary":"helper fake verdict"}`,
		"msg-helper-assistant",
		baseTime.Add(4*time.Second),
	); replyError != nil {
		test.Fatal(replyError)
	}
	if settleError := database.SettleTurnByID(requestContext, "turn-helper", domain.TurnStateCompleted, "", baseTime.Add(5*time.Second)); settleError != nil {
		test.Fatal(settleError)
	}

	// Waiter MUST NOT settle while turn-main is still running, and progress token MUST NOT advance from helper traffic.
	waitError := waitForConversationTurnTerminal(requestContext, database, conversation.ID, "", 350*time.Millisecond)
	if !errors.Is(waitError, context.DeadlineExceeded) {
		test.Fatalf("waitForConversationTurnTerminal settled on helper turn: %v", waitError)
	}
	progressAfterHelper := mainTurnProgress(requestContext, database, conversation.ID)
	if progressAfterHelper != progressBeforeHelper {
		test.Fatalf("helper activity advanced mainTurnProgress from %q to %q", progressBeforeHelper, progressAfterHelper)
	}

	// Settling turn-main with its own assistant reply unblocks the waiter and isolates mainTurnAssistantReply.
	if mainReplyError := database.SettleAssistantMessage(
		requestContext,
		conversation.ID,
		"provider-item-main-assistant",
		"provider-main",
		`{"status":"QA_FAIL","summary":"real main verdict"}`,
		"msg-main-assistant",
		baseTime.Add(6*time.Second),
	); mainReplyError != nil {
		test.Fatal(mainReplyError)
	}
	if settleMainError := database.SettleTurnByID(requestContext, "turn-main", domain.TurnStateCompleted, "", baseTime.Add(7*time.Second)); settleMainError != nil {
		test.Fatal(settleMainError)
	}
	if completedError := waitForConversationTurnTerminal(requestContext, database, conversation.ID, "", time.Second); completedError != nil {
		test.Fatalf("waitForConversationTurnTerminal after main turn completed: %v", completedError)
	}
	snapshot, loadError := database.LoadConversationSnapshot(requestContext, conversation.ID)
	if loadError != nil {
		test.Fatal(loadError)
	}
	reply := mainTurnAssistantReply(snapshot.Messages, "turn-main")
	if reply != `{"status":"QA_FAIL","summary":"real main verdict"}` {
		test.Fatalf("mainTurnAssistantReply(turn-main) = %q, want real main verdict", reply)
	}
}

func TestParseHarnessSpecQAContractErrorsAndMutationGuard(test *testing.T) {
	if _, emptyError := parseHarnessSpecQAContract("   ", "agy", "gemini-helium-medium"); !errors.Is(emptyError, harnessloop.ErrSpecQAContractMissing) {
		test.Fatalf("empty reply error = %v, want ErrSpecQAContractMissing", emptyError)
	}
	if _, malformedError := parseHarnessSpecQAContract("no json contract here", "agy", "gemini-helium-medium"); !errors.Is(malformedError, harnessloop.ErrSpecQAContractMissing) {
		test.Fatalf("malformed reply error = %v, want ErrSpecQAContractMissing", malformedError)
	}
	mutatedText := `submission refused: HARNESS_PRE_CONTRACT_WORKSPACE_MUTATED {"normalizedBrief":"x","acceptanceCriteria":[{"id":"AC-1","title":"t"}]}`
	if _, mutatedError := parseHarnessSpecQAContract(mutatedText, "agy", "gemini-helium-medium"); !errors.Is(mutatedError, harnessloop.ErrPreContractWorkspaceMutated) {
		test.Fatalf("mutated reply error = %v, want ErrPreContractWorkspaceMutated", mutatedError)
	}
}

func TestIntegratedUATReviewer_ResolvesQAVerifierAliasAndPreparedLeaseTimeout(test *testing.T) {
	requestContext := context.Background()
	database, openError := openStore(config.Config{DataDir: test.TempDir()}, slog.New(slog.DiscardHandler))
	if openError != nil {
		test.Fatalf("openStore: %v", openError)
	}
	defer func() { _ = database.Close() }()

	workspaceRoot, _ := initTestGitWorktree(test)
	checkoutCommand := exec.Command("git", "-C", workspaceRoot, "checkout", "-b", "feat/uat-role-alias")
	if checkoutOutput, checkoutError := checkoutCommand.CombinedOutput(); checkoutError != nil {
		test.Fatalf("git checkout -b: %v\n%s", checkoutError, string(checkoutOutput))
	}

	now := time.Now().UTC().Truncate(time.Second)
	const projectID = domain.ProjectID("proj-uat-role-alias")
	if projectError := database.UpsertProject(requestContext, domain.ProjectRecord{
		ID:           string(projectID),
		Path:         workspaceRoot,
		RegisteredAt: now,
	}); projectError != nil {
		test.Fatal(projectError)
	}
	if commandError := database.SetProjectRealAppTestCommand(requestContext, projectID, "go version"); commandError != nil {
		test.Fatal(commandError)
	}
	_, sessionError := database.CreateSession(requestContext, domain.SessionRecord{
		ProjectID: projectID,
		Kind:      domain.KindOrchestrator,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "feat/uat-role-alias", WorkspacePath: workspaceRoot},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if sessionError != nil {
		test.Fatal(sessionError)
	}

	// Configure ONLY QA_VERIFIER (without TESTER or REVIEWER) alongside the other three poles.
	for _, roleInput := range []store.UpsertRoleConfigInput{
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(projectID), Role: "EXECUTOR", Provider: "codex", Model: "gpt-6.2-sol"},
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(projectID), Role: "QA_VERIFIER", Provider: "agy", Model: "gemini-4-carbon-high", Effort: "high"},
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(projectID), Role: "RED_TEAM", Provider: "claude-code", Model: "claude-sonnet-4-6"},
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(projectID), Role: "CTO", Provider: "codex", Model: "gpt-6-luna"},
	} {
		if _, upsertError := database.UpsertRoleConfig(requestContext, roleInput); upsertError != nil {
			test.Fatalf("upsert role %s: %v", roleInput.Role, upsertError)
		}
	}

	launcher := &realSQLiteReviewLauncher{
		store: database,
		onSpawn: func(_ context.Context, _ reviewcore.LaunchSpec) (string, error) {
			return `{"status":"QA_PASS","summary":"QA_VERIFIER alias verified","findings":[]}`, nil
		},
	}

	uatCallback := buildHarnessIntegratedUATFnWithReviewer(database, launcher, fakeReadOnlyChecker{}, nil, nil)
	uatOutput, uatError := uatCallback(requestContext, harnessloop.IntegratedUATInvocation{
		ProjectID:           projectID,
		BatchID:             "batch-qa-verifier-alias",
		RunID:               "run-qa-verifier-alias",
		WorkspaceRoot:       workspaceRoot,
		VerificationProfile: store.HarnessVerificationProfileGoDaemon,
	})
	if uatError != nil {
		test.Fatalf("Integrated UAT returned unexpected error: %v", uatError)
	}
	if !uatOutput.Passed {
		test.Fatalf("expected Integrated UAT to pass using QA_VERIFIER role alias, got: %+v", uatOutput)
	}
	if len(launcher.spawned) != 1 {
		test.Fatalf("expected 1 spawned reviewer, got %d", len(launcher.spawned))
	}
	spawnedReviewer := launcher.spawned[0]
	if spawnedReviewer.Harness != domain.ReviewerHarness("agy") || spawnedReviewer.AgentConfig.Model != "gemini-4-carbon-high" || spawnedReviewer.AgentConfig.Effort != "high" {
		test.Fatalf("unexpected spawned reviewer endpoint: harness=%q model=%q effort=%q", spawnedReviewer.Harness, spawnedReviewer.AgentConfig.Model, spawnedReviewer.AgentConfig.Effort)
	}

	// Verify prepareUnifiedRunRequest sets a bounded non-zero LeaseWaitTimeout for Phase 3 -> Phase 4 handoffs.
	seedSpecialistTask(test, database, projectID, "batch-lease-timeout")
	coordinator := &harnessloop.Coordinator{Store: database, ReadOnlyChecker: fakeReadOnlyChecker{}}
	defaults, defaultsError := buildHarnessStudioDAGDefaults(database, coordinator, nil, fakeReadOnlyChecker{}, nil, nil)
	if defaultsError != nil {
		test.Fatal(defaultsError)
	}
	service := buildHarnessStudioDAGRunner(requestContext, database, coordinator, defaults, nil, nil, slog.New(slog.DiscardHandler))
	preparedRequest, prepareError := service.buildUnifiedRunRequest(requestContext, controllers.StartUnifiedRunInput{
		ProjectID: projectID,
		BatchID:   "batch-lease-timeout",
		Preset:    store.HarnessUnifiedPresetFullStudio,
		RunMode:   store.HarnessUnifiedRunModeUnattended,
	})
	if prepareError != nil {
		test.Fatalf("buildUnifiedRunRequest: %v", prepareError)
	}
	const expectedLeaseWaitTimeout = 30 * time.Second
	if preparedRequest.LeaseWaitTimeout != expectedLeaseWaitTimeout {
		test.Fatalf("prepared LeaseWaitTimeout = %v, want %v", preparedRequest.LeaseWaitTimeout, expectedLeaseWaitTimeout)
	}
}

func TestStudioContractArchitectAndRepairsUseTheSelectedPack(test *testing.T) {
	requestContext := test.Context()
	database, openError := openStore(config.Config{DataDir: test.TempDir()}, slog.New(slog.DiscardHandler))
	require.NoError(test, openError)
	test.Cleanup(func() { require.NoError(test, database.Close()) })
	folder, _ := initTestGitWorktree(test)
	const projectID = domain.ProjectID("contract-repairs")
	const batchID = "contract-batch"
	const executorModel = "gpt-5.6-luna"
	now := time.Now().UTC().Truncate(time.Second)
	require.NoError(test, database.UpsertProject(requestContext, domain.ProjectRecord{ID: string(projectID), Path: folder, RegisteredAt: now}))
	session, sessionError := database.CreateSession(requestContext, domain.SessionRecord{
		ProjectID: projectID, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{WorkspacePath: folder, Model: executorModel, Effort: "medium"},
		CreatedAt: now, UpdatedAt: now,
	})
	require.NoError(test, sessionError)
	launcher := &realSQLiteReviewLauncher{store: database, onSpawn: func(context.Context, reviewcore.LaunchSpec) (string, error) {
		return `{"status":"CONTRACT_LOCKED","normalizedBrief":"Answer","acceptanceCriteria":[{"id":"owned","title":"Byte count","description":"Exactly two digits","verificationMethod":"Read answer.go","antiMockRule":"No placeholder","guildId":"guild.netcode_backend","mandatory":true},{"id":"other","title":"Other guild only","guildId":"guild.gameplay_ui"},{"id":"shared","title":"Shared advice"}]}`, nil
	}}
	nodes := []store.HarnessProductionDAGNode{
		{ID: "api-node", GuildID: "backend", PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, Title: "Handler", AllowedFilesScope: "answer.go", TaskPrompt: "Serve the answer", ProjectID: projectID, SessionID: session.ID},
		{ID: "skipped", GuildID: "ui", PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, Title: "Skipped task", TaskPrompt: "Skip this task", AllowedFilesScope: "skip.go", Status: store.HarnessDAGNodeSkipped},
	}
	architect := buildHarnessSpecQAFn(database, launcher, fakeReadOnlyChecker{}, nil, nil)
	answer, turnError := architect(requestContext, harnessloop.SpecQAInvocation{
		ProjectID: projectID, BatchID: batchID, RootSessionID: session.ID, WorkspaceRoot: folder, PackID: "go-daemon",
		ArchitectProvider: "agy", ArchitectModel: "gemini-helium-medium", DAGNodes: nodes,
	})
	require.NoError(test, turnError)
	require.NotEmpty(test, launcher.spawned)
	architectPrompt, _ := reviewcore.BuildHarnessSpecQAPrompt(launcher.spawned[0])
	for _, fragment := range []string{"go-daemon", "guild.pipeline_tooling", "Serve the answer", "api-node", "answer.go", `"guildId": "guild.netcode_backend"`} {
		require.Contains(test, architectPrompt, fragment)
	}
	require.NotContains(test, architectPrompt, "guild.app_code")
	require.NotContains(test, architectPrompt, "Skipped task")
	policy, policyError := database.UpsertHarnessProjectPolicy(requestContext, store.UpsertHarnessProjectPolicyInput{ProjectID: projectID, PackID: "go-daemon"})
	require.NoError(test, policyError)
	locked, lockError := database.UpsertHarnessQualityContract(requestContext, store.UpsertHarnessQualityContractInput{
		ProjectID: projectID, BatchID: batchID, NormalizedBrief: answer.NormalizedBrief, AcceptanceCriteria: answer.AcceptanceCriteria,
		ArchitectProvider: "agy", ArchitectModel: "gemini-helium-medium",
	})
	require.NoError(test, lockError)
	_, roleError := database.UpsertRoleConfig(requestContext, store.UpsertRoleConfigInput{ScopeType: store.HarnessRoleScopeProject, ScopeID: string(projectID), Role: "EXECUTOR", Provider: "codex", Model: executorModel, Effort: "medium"})
	require.NoError(test, roleError)
	_, grantError := database.UpsertHarnessGrant(requestContext, store.UpsertHarnessGrantInput{
		SessionID: session.ID, Scope: "answer.go", Role: "EXECUTOR", Model: executorModel, OwnerOLID: "OL-CONTRACT-REPAIR", Phase: store.HarnessPhase2,
		GuildID: "guild.netcode_backend", QualityContractID: locked.ID,
	})
	require.NoError(test, grantError)
	grant, approvalError := database.ApproveHarnessGrantWithBaseRevision(requestContext, session.ID, "approved", "HEAD")
	require.NoError(test, approvalError)
	sessionService := &fakeGrantConfigSessionService{sess: domain.Session{SessionRecord: session}}
	repair := buildHarnessAutoFixFn(database, sessionService, nil)
	require.NoError(test, repair(requestContext, harnessloop.FixRequest{
		SessionID: session.ID, WorktreePath: folder, Stage: store.HarnessStageQA, Revision: "HEAD",
		ExecutorProvider: "codex", ExecutorModel: executorModel, ExecutorEffort: "medium",
	}))
	require.NotEmpty(test, sessionService.sentMessages)
	freshPrompt := buildHarnessFreshSessionFixPrompt(requestContext, database, policy, projectID, folder, grant, harnessloop.FreshSessionFixRequest{SessionID: session.ID}, store.HarnessRoleEndpoint{}, false)
	reviewContract := resolveHarnessQualityContractSpecForGuild(requestContext, database, projectID, session.ID, locked.ID, grant, folder, "backend")
	require.NotNil(test, reviewContract)
	reviewerPrompt, _ := reviewcore.BuildHarnessQAPrompt(reviewcore.LaunchSpec{HarnessQA: &reviewcore.HarnessQASpec{QualityContract: reviewContract}})
	scope := harnessloop.ResolveContractScope(folder, policy, "go-daemon", nodes, true)
	worker, workerError := harnessloop.BuildSpecialistExecutionContextWithPack(requestContext, database, nil, scope.ActivePack, nodes[0], &locked, nil, harnessloop.DefaultExperienceTopK)
	require.NoError(test, workerError)
	expected := reviewcore.FormatAcceptanceCriteria(reviewContract.Criteria)
	require.Contains(test, expected, "Read answer.go")
	require.Contains(test, expected, "Shared advice")
	for _, prompt := range []string{worker.InjectedPrompt, sessionService.sentMessages[0], freshPrompt, reviewerPrompt} {
		require.Contains(test, prompt, expected)
		require.NotContains(test, prompt, "Other guild only")
	}
	locked.AcceptanceCriteria = locked.AcceptanceCriteria[:2]
	empty := toReviewQualityContractSpecForGuild(locked, scope.ActivePack, "tooling")
	require.Empty(test, empty.Criteria)
	require.Empty(test, empty.AcceptanceCriteriaJSON)
	integrated := toReviewQualityContractSpec(locked)
	require.Len(test, integrated.Criteria, len(locked.AcceptanceCriteria))
	require.NotEmpty(test, integrated.AcceptanceCriteriaJSON)
}
