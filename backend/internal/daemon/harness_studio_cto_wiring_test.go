package daemon

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type fakeFreshSessionChatDriver struct {
	mu           sync.Mutex
	interrupts   []domain.SessionID
	switchReport []domain.ProviderSwitchRequest
	switchSend   []struct {
		req domain.ProviderSwitchRequest
		msg ports.ChatUserMessage
	}
	editCalls []struct {
		turnID string
		msg    ports.ChatUserMessage
	}
	onSend func(ctx context.Context)
}

func (f *fakeFreshSessionChatDriver) Interrupt(_ context.Context, session domain.SessionID) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.interrupts = append(f.interrupts, session)
	return nil
}

func (f *fakeFreshSessionChatDriver) SwitchProviderReport(_ context.Context, _ domain.SessionID, request domain.ProviderSwitchRequest) (domain.ProviderSwitchResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.switchReport = append(f.switchReport, request)
	return domain.ProviderSwitchResult{}, nil
}

func (f *fakeFreshSessionChatDriver) SwitchProviderAndSend(ctx context.Context, _ domain.SessionID, request domain.ProviderSwitchRequest, msg ports.ChatUserMessage) (chatsvc.ProviderSwitchSendResult, error) {
	f.mu.Lock()
	f.switchSend = append(f.switchSend, struct {
		req domain.ProviderSwitchRequest
		msg ports.ChatUserMessage
	}{req: request, msg: msg})
	cb := f.onSend
	f.mu.Unlock()
	if cb != nil {
		cb(ctx)
	}
	return chatsvc.ProviderSwitchSendResult{}, nil
}

func (f *fakeFreshSessionChatDriver) EditMessage(ctx context.Context, _ domain.SessionID, turnID string, msg ports.ChatUserMessage) (chatsvc.EditMessageResult, error) {
	f.mu.Lock()
	f.editCalls = append(f.editCalls, struct {
		turnID string
		msg    ports.ChatUserMessage
	}{turnID: turnID, msg: msg})
	cb := f.onSend
	f.mu.Unlock()
	if cb != nil {
		cb(ctx)
	}
	return chatsvc.EditMessageResult{}, nil
}

func TestHarnessAutoFixFreshSessionFn_FallbackSwitchFourPolarIndependenceAndCleanPrompt(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	now := time.Now().UTC().Truncate(time.Second)
	const pid = domain.ProjectID("proj-cto-fresh-switch")
	if err := store.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         worktree,
		RegisteredAt: now,
	}); err != nil {
		t.Fatalf("upsert project: %v", err)
	}
	if _, err := store.UpsertHarnessExperienceMemory(ctx, sqlitestore.UpsertHarnessExperienceMemoryInput{
		ProjectID:         pid,
		GuildID:           sqlitestore.HarnessGuild3DTechArt,
		DefectFingerprint: "split-normal-seam",
		Severity:          "MAJOR",
		Symptom:           "Split normal seam on collar FBX export",
		RootCause:         "RecalculateNormals stripped custom normals",
		GuardrailRule:     "Never recalculate normals over authored split-normal tangents on FBX import",
	}); err != nil {
		t.Fatalf("seed experience memory: %v", err)
	}

	// Configure 4-polar roles so QA, Red-Team, and CTO models must all be excluded from Executor fallbacks.
	for _, rc := range []sqlitestore.UpsertRoleConfigInput{
		{
			ScopeType: sqlitestore.HarnessRoleScopeProject,
			ScopeID:   string(pid),
			Role:      "EXECUTOR",
			Provider:  "codex",
			Model:     "gpt-6.2-sol",
			Effort:    "high",
			Fallbacks: []string{"agy/gemini-4-carbon-high", "claude-code/claude-sonnet-4-6", "claude-code/claude-opus-4-6:high"},
		},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "TESTER", Provider: "agy", Model: "gemini-4-carbon-high"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "RED_TEAM", Provider: "claude-code", Model: "claude-sonnet-4-6"},
		{ScopeType: sqlitestore.HarnessRoleScopeProject, ScopeID: string(pid), Role: "CTO", Provider: "agy", Model: "gemini-4-neon-high"},
	} {
		if _, err := store.UpsertRoleConfig(ctx, rc); err != nil {
			t.Fatalf("upsert role %s: %v", rc.Role, err)
		}
	}

	sessRec, err := store.CreateSession(ctx, domain.SessionRecord{
		ProjectID:   pid,
		DisplayName: "Hero Prop TechArt",
		Kind:        domain.KindWorker,
		Harness:     domain.HarnessCodex,
		Activity:    domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata: domain.SessionMetadata{
			Branch:        "feat/hero-prop",
			WorkspacePath: worktree,
			Model:         "gpt-6.2-sol",
			Effort:        "high",
		},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		t.Fatalf("create session: %v", err)
	}

	if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID: sessRec.ID,
		Scope:     "Assets/**",
		Role:      "EXECUTOR",
		Model:     "gpt-6.2-sol",
		OwnerOLID: "OL-FRESH-1",
		Phase:     sqlitestore.HarnessPhase2,
		GuildID:   sqlitestore.HarnessGuild3DTechArt,
	}); err != nil {
		t.Fatalf("upsert grant: %v", err)
	}
	grant, err := store.ApproveHarnessGrantWithBaseRevision(ctx, sessRec.ID, "approved", baseRev)
	if err != nil {
		t.Fatalf("approve grant: %v", err)
	}

	// Modify a tracked-scope file so structured diff appears in the clean-session prompt.
	if err := os.MkdirAll(filepath.Join(worktree, "Assets", "Models"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(worktree, "Assets", "Models", "Hero.cs"), []byte("public class Hero {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	sessionSvc := &fakeGrantConfigSessionService{
		sess: domain.Session{
			SessionRecord: sessRec,
		},
	}
	chatDriver := &fakeFreshSessionChatDriver{}
	liveCatalog := fakeCTOAgentCatalog{
		installed: []string{"codex", "agy", "claude-code"},
		catalogs: map[string]ports.AgentModelCatalog{
			"agy": {
				AgentID: "agy",
				Models: []ports.AgentModelInfo{
					{ID: "gemini-4-carbon-high", IsDefault: true}, // QA -> excluded
					{ID: "gemini-4-neon-high"},                    // CTO -> excluded
				},
			},
			"claude-code": {
				AgentID: "claude-code",
				Models: []ports.AgentModelInfo{
					{ID: "claude-sonnet-4-6", IsDefault: true}, // RED_TEAM -> excluded
					{ID: "claude-opus-4-6", DefaultEffort: "high"},
				},
			},
		},
	}

	freshFn := buildHarnessAutoFixFreshSessionFn(t.TempDir(), store, sessionSvc, chatDriver, liveCatalog, slog.New(slog.DiscardHandler))
	if freshFn == nil {
		t.Fatal("expected non-nil freshFn")
	}

	// 1. Cross-provider fallback switch must skip QA (gemini-4-carbon-high), RED_TEAM (claude-sonnet-4-6),
	// and CTO (gemini-4-neon-high), picking independent claude-code/claude-opus-4-6 via SwitchProviderAndSend.
	err = freshFn(ctx, harnessloop.FreshSessionFixRequest{
		SessionID:       sessRec.ID,
		ProjectID:       pid,
		WorktreePath:    worktree,
		RunID:           "run-cto-fresh-1",
		GuildID:         sqlitestore.HarnessGuild3DTechArt,
		AllowedScope:    "Assets/**",
		CurrentProvider: "codex",
		CurrentModel:    "gpt-6.2-sol",
		CurrentEffort:   "high",
		FallbackCandidates: []sqlitestore.HarnessRoleEndpoint{
			{Provider: "agy", Model: "gemini-4-carbon-high"},
			{Provider: "claude-code", Model: "claude-sonnet-4-6"},
			{Provider: "agy", Model: "gemini-4-neon-high"},
			{Provider: "claude-code", Model: "claude-opus-4-6"},
		},
		CTODirective:         "Switch mesh normal import mode to Import instead of Calculate.",
		RepeatedErrorSummary: "Collar seam normal mismatch repeated 2x",
		StagnationStats:      sqlitestore.CTOStagnationStats{ConsecutiveSameError: 2},
		Findings: []sqlitestore.HarnessReviewFinding{
			{
				ID:           "AC-1",
				Severity:     "MAJOR",
				Title:        "Collar split normal seam",
				File:         "Assets/Models/Hero.cs",
				Line:         1,
				Description:  "Custom split normals were overwritten",
				Suggestion:   "Preserve split normals",
				AttackVector: "camera-closeup",
				PoCSteps:     []string{"Render 6-view contact sheet", "Inspect collar seam"},
			},
		},
		Attempt: 1,
	})
	if err != nil {
		t.Fatalf("freshFn cross-provider fallback failed: %v", err)
	}
	if len(chatDriver.interrupts) != 1 || chatDriver.interrupts[0] != sessRec.ID {
		t.Fatalf("expected Interrupt on stuck session, got %v", chatDriver.interrupts)
	}
	if len(chatDriver.switchSend) != 1 {
		t.Fatalf("expected 1 SwitchProviderAndSend call, got %d", len(chatDriver.switchSend))
	}
	sw := chatDriver.switchSend[0]
	if sw.req.TargetHarness != domain.HarnessClaudeCode || sw.req.Model != "claude-opus-4-6" || !sw.req.Force {
		t.Fatalf("unexpected SwitchProviderAndSend request: %+v", sw.req)
	}
	for _, wantSubstr := range []string{
		"Switched Executor to claude-code/claude-opus-4-6",
		"Switch mesh normal import mode to Import instead of Calculate.",
		"Collar seam normal mismatch repeated 2x",
		"Assets/Models/Hero.cs",
		"Collar split normal seam",
		"Never recalculate normals over authored split-normal tangents on FBX import",
	} {
		if !strings.Contains(sw.msg.Text, wantSubstr) {
			t.Fatalf("clean-session prompt missing %q:\n%s", wantSubstr, sw.msg.Text)
		}
	}

	// C7: Verify Grant LockedRoleConfigs["EXECUTOR"] was synchronized in SQLite after cross-provider switch!
	reloadedGrant, reloadErr := store.GetHarnessGrant(ctx, sessRec.ID)
	if reloadErr != nil {
		t.Fatalf("reload grant after CTO switch: %v", reloadErr)
	}
	lockedAfterSwitch, okLocked := reloadedGrant.LockedRoleConfig("EXECUTOR")
	if !okLocked || lockedAfterSwitch.Provider != "claude-code" || lockedAfterSwitch.Model != "claude-opus-4-6" {
		t.Fatalf("C7 regression: locked EXECUTOR config not synced in SQLite after CTO cross-provider switch: %+v", lockedAfterSwitch)
	}

	// Verify resolveExecutorRoleTarget honors authorized fallback target without reverting to locked primary model.
	resolved := resolveExecutorRoleTarget(ctx, store, sessRec.ID, grant, true, "claude-code", "claude-opus-4-6", "high")
	if resolved.provider != "claude-code" || resolved.model != "claude-opus-4-6" {
		t.Fatalf("resolveExecutorRoleTarget rejected authorized fallback: %+v", resolved)
	}

	// 2. Same-provider clean-branch reset via EditMessage on Turn #1 when conversation history exists.
	convRec, err := store.CreateConversation(ctx, "conv-cto-clean-1", domain.ConversationScopeSession, pid, sessRec.ID, now)
	if err != nil {
		t.Fatalf("create conversation: %v", err)
	}
	if _, err := store.AppendUserMessage(ctx, convRec.ID, sessRec.ID, "gen-1", domain.ConversationMessage{
		ID:              "msg-stuck-1",
		Role:            domain.MessageRoleUser,
		Origin:          domain.MessageOriginHuman,
		Text:            "Initial stuck task prompt",
		ClientMessageID: "client-stuck-1",
		CreatedAt:       now,
	}, "turn-stuck-1", now); err != nil {
		t.Fatalf("append initial user message: %v", err)
	}
	if err := store.BindTurnToProvider(ctx, "turn-stuck-1", "pturn-stuck-1", now); err != nil {
		t.Fatalf("bind initial provider turn: %v", err)
	}
	if err := store.SettleTurn(ctx, convRec.ID, "pturn-stuck-1", domain.TurnStateCompleted, "", now.Add(time.Second)); err != nil {
		t.Fatalf("settle initial turn: %v", err)
	}
	chatDriver.onSend = func(cbCtx context.Context) {
		if _, uErr := store.AppendUserMessage(cbCtx, convRec.ID, sessRec.ID, "gen-1", domain.ConversationMessage{
			ID:              "msg-fresh-2",
			Role:            domain.MessageRoleUser,
			Origin:          domain.MessageOriginHuman,
			Text:            "clean retry",
			ClientMessageID: "client-fresh-2",
			CreatedAt:       now.Add(2 * time.Second),
		}, "turn-fresh-2", now.Add(2*time.Second)); uErr != nil {
			t.Errorf("onSend AppendUserMessage: %v", uErr)
		}
		if bErr := store.BindTurnToProvider(cbCtx, "turn-fresh-2", "pturn-fresh-2", now.Add(2*time.Second)); bErr != nil {
			t.Errorf("onSend BindTurnToProvider: %v", bErr)
		}
		if sErr := store.SettleTurn(cbCtx, convRec.ID, "pturn-fresh-2", domain.TurnStateCompleted, "", now.Add(3*time.Second)); sErr != nil {
			t.Errorf("onSend SettleTurn: %v", sErr)
		}
	}

	err = freshFn(ctx, harnessloop.FreshSessionFixRequest{
		SessionID:       sessRec.ID,
		ProjectID:       pid,
		WorktreePath:    worktree,
		RunID:           "run-cto-fresh-2",
		GuildID:         sqlitestore.HarnessGuild3DTechArt,
		AllowedScope:    "Assets/**",
		CurrentProvider: "codex",
		CurrentModel:    "gpt-6.2-sol",
		CurrentEffort:   "high",
		FallbackCandidates: []sqlitestore.HarnessRoleEndpoint{
			{Provider: "codex", Model: "gpt-6-luna"},
		},
		TriedExecutors: []sqlitestore.HarnessRoleEndpoint{
			{Provider: "claude-code", Model: "claude-opus-4-6"},
		},
		CTODirective: "Retry with clean context on gpt-6-luna.",
		Attempt:      2,
	})
	if err != nil {
		t.Fatalf("freshFn same-provider clean-branch reset failed: %v", err)
	}
	if len(chatDriver.editCalls) != 1 || chatDriver.editCalls[0].turnID != "turn-stuck-1" {
		t.Fatalf("expected EditMessage fork on first human turn turn-stuck-1, got %+v", chatDriver.editCalls)
	}
	if len(chatDriver.switchReport) == 0 || chatDriver.switchReport[len(chatDriver.switchReport)-1].Model != "gpt-6-luna" {
		t.Fatalf("expected SwitchProviderReport to set gpt-6-luna before EditMessage, got %+v", chatDriver.switchReport)
	}

	// 3. Exhaustion: when all independent candidates were already tried (and remaining candidates collide with QA/RED_TEAM/CTO), fail closed with ErrCTOFallbackExhausted.
	exhaustErr := freshFn(ctx, harnessloop.FreshSessionFixRequest{
		SessionID:       sessRec.ID,
		ProjectID:       pid,
		WorktreePath:    worktree,
		RunID:           "run-cto-fresh-3",
		GuildID:         sqlitestore.HarnessGuild3DTechArt,
		AllowedScope:    "Assets/**",
		CurrentProvider: "codex",
		CurrentModel:    "gpt-6.2-sol",
		FallbackCandidates: []sqlitestore.HarnessRoleEndpoint{
			{Provider: "agy", Model: "gemini-4-carbon-high"},
			{Provider: "claude-code", Model: "claude-sonnet-4-6"},
			{Provider: "claude-code", Model: "claude-opus-4-6"},
		},
		TriedExecutors: []sqlitestore.HarnessRoleEndpoint{
			{Provider: "claude-code", Model: "claude-opus-4-6"},
		},
		CTODirective: "Final retry",
		Attempt:      3,
	})
	if !errors.Is(exhaustErr, harnessloop.ErrCTOFallbackExhausted) {
		t.Fatalf("expected ErrCTOFallbackExhausted when all independent fallbacks tried, got %v", exhaustErr)
	}
}
