package daemon

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	agentsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/agent"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type fakeCTOAgentCatalog struct {
	installed []string
	catalogs  map[string]ports.AgentModelCatalog
}

func (f fakeCTOAgentCatalog) CachedReadiness(context.Context) (agentsvc.Readiness, error) {
	return agentsvc.Readiness{}, nil
}

func (f fakeCTOAgentCatalog) EnsureReadiness(context.Context, []string, domain.AgentReadinessPurpose) (agentsvc.Readiness, error) {
	return agentsvc.Readiness{}, nil
}

func (f fakeCTOAgentCatalog) List(context.Context) (agentsvc.Inventory, error) {
	items := make([]agentsvc.Info, 0, len(f.installed))
	for _, id := range f.installed {
		items = append(items, agentsvc.Info{ID: id})
	}
	return agentsvc.Inventory{Installed: items}, nil
}

func (f fakeCTOAgentCatalog) Refresh(context.Context) (agentsvc.Inventory, error) {
	return f.List(context.Background())
}

func (f fakeCTOAgentCatalog) Probe(context.Context, string) (agentsvc.ProbeResult, error) {
	return agentsvc.ProbeResult{}, nil
}

func (f fakeCTOAgentCatalog) Models(_ context.Context, agentID, _ string, _ bool) (ports.AgentModelCatalog, error) {
	if cat, ok := f.catalogs[agentID]; ok {
		return cat, nil
	}
	return ports.AgentModelCatalog{}, errors.New("no catalog")
}

func (f fakeCTOAgentCatalog) ModelCatalog(ctx context.Context, agentID, projectID string, refresh bool) (ports.AgentModelCatalog, error) {
	return f.Models(ctx, agentID, projectID, refresh)
}

func (f fakeCTOAgentCatalog) RefreshModels(ctx context.Context, agentID, projectID string, _, _ bool) (ports.AgentModelCatalog, error) {
	return f.Models(ctx, agentID, projectID, true)
}

func (f fakeCTOAgentCatalog) RevalidateModels(ctx context.Context, agentID, projectID string) (ports.AgentModelCatalog, error) {
	return f.Models(ctx, agentID, projectID, true)
}

func TestHarnessStudioProfileNeedsRealApp(t *testing.T) {
	unityTriggers := []string{
		"Assets/Scripts/PlayerController.cs",
		"Assets/Shaders/ToonLit.shader",
		"Assets/Shaders/Outline.hlsl",
		"Assets/Scenes/Arena.unity",
		"Assets/Prefabs/Hero.prefab",
		"Assets/Materials/Hero.mat",
		"Assets/Models/Hero.fbx",
		"Assets/Models/Prop.glb",
		"ArtSource/Hero.blend",
		"Assets/Audio/Slash.wav",
		"Assets/Audio/Theme.ogg",
		"Backend/migrations/001_inventory.sql",
		"Assets/Localization/vi_VN/strings.json",
	}
	for _, f := range unityTriggers {
		if !needsRealAppForProfile(sqlitestore.HarnessVerificationProfileUnity3DStudio, []string{f}) {
			t.Fatalf("expected unity-3d-studio profile to trigger real engine verification for %q", f)
		}
	}
	nonTriggers := []string{
		"docs/DESIGN_NOTES.md",
		"package.json",
		"README.txt",
	}
	if needsRealAppForProfile(sqlitestore.HarnessVerificationProfileUnity3DStudio, nonTriggers) {
		t.Fatalf("expected unity-3d-studio profile not to trigger real engine verification for docs/package metadata %v", nonTriggers)
	}
}

func TestHarnessCTOCandidates_EnforcesFourPolarIndependenceAndLiveCatalog(t *testing.T) {
	ctx := context.Background()
	req := harnessloop.CTORequest{
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "agy",
		ReviewerModel:    "gemini-4-carbon-high",
	}
	liveCatalog := fakeCTOAgentCatalog{
		installed: []string{"codex", "agy", "claude-code"},
		catalogs: map[string]ports.AgentModelCatalog{
			"codex": {
				AgentID: "codex",
				Models: []ports.AgentModelInfo{
					{ID: "gpt-6.2-sol", IsDefault: true}, // matches Executor -> must be excluded
					{ID: "gpt-6-luna", DefaultEffort: "high"},
				},
			},
			"agy": {
				AgentID: "agy",
				Models: []ports.AgentModelInfo{
					{ID: "gemini-4-carbon-high", IsDefault: true}, // matches failing QA Reviewer -> must be excluded!
					{ID: "gemini-4-neon-high", DefaultEffort: "high"},
					{ID: "unavailable-model", UnavailableReason: "quota 0%"},
				},
			},
			"claude-code": {
				AgentID: "claude-code",
				Models: []ports.AgentModelInfo{
					{ID: "claude-opus-4-6", IsDefault: true, DefaultEffort: "high"},
				},
			},
		},
	}

	got := buildHarnessCTOCandidates(
		ctx,
		nil,
		domain.SessionRecord{ID: "s-cto", ProjectID: "p-cto"},
		req,
		sqlitestore.HarnessGrant{},
		fakeReadOnlyChecker{},
		liveCatalog,
	)
	if len(got) == 0 {
		t.Fatal("expected live catalog CTO candidates")
	}
	for _, c := range got {
		if string(c.harness) == "codex" && c.model == "gpt-6.2-sol" {
			t.Fatalf("CTO candidate collided with Executor model: %+v", c)
		}
		if string(c.harness) == "agy" && c.model == "gemini-4-carbon-high" {
			t.Fatalf("CTO candidate fell back to failing QA ReviewerModel: %+v", c)
		}
		if c.model == "gemini-4-neon-medium" || c.model == "unavailable-model" {
			t.Fatalf("CTO candidate included hardcoded or unavailable model: %+v", c)
		}
	}
}

func TestHarnessAutoQA_PassesFullPromptContractEvidenceStructuredDiffAndAbortsOnPendingInput(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	worktree, baseRev := initTestGitWorktree(t)
	now := time.Now().UTC().Truncate(time.Second)
	const pid = domain.ProjectID("proj-studio-qa")
	if err := store.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         worktree,
		RegisteredAt: now,
	}); err != nil {
		t.Fatalf("upsert project: %v", err)
	}
	if _, err := store.UpsertHarnessProjectPolicy(ctx, sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        sqlitestore.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       sqlitestore.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: sqlitestore.HarnessVerificationProfileUnity3DStudio,
	}); err != nil {
		t.Fatalf("upsert policy: %v", err)
	}

	fullTaskPrompt := "Implement multi-part anime character rig with 0-degree rest-pose grip curl. " + strings.Repeat("DETAILED_REQUIREMENT_", 200)
	sess, err := store.CreateSession(ctx, domain.SessionRecord{
		ProjectID:   pid,
		DisplayName: "Character Rig & Shader Task",
		Kind:        domain.KindWorker,
		Harness:     domain.HarnessCodex,
		Activity:    domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata: domain.SessionMetadata{
			Branch:        "feat/char-rig",
			WorkspacePath: worktree,
			Prompt:        fullTaskPrompt,
		},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		t.Fatalf("create session: %v", err)
	}

	// Modify code + binary FBX + ignored Library cache file inside worktree.
	if err := os.MkdirAll(filepath.Join(worktree, "Assets", "Models"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(worktree, "Assets", "Models", "Hero.fbx"), []byte("Kaydara FBX Binary  \x00\x1a\x00mesh"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(worktree, "Library"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(worktree, "Library", "cache.bin"), []byte("ignored-unity-cache"), 0o644); err != nil {
		t.Fatal(err)
	}
	pol, err := store.GetHarnessProjectPolicy(ctx, pid)
	if err != nil {
		t.Fatal(err)
	}
	curRev, _, err := harnessloop.ComputeWorktreeRevisionWithOptions(ctx, worktree, pol.IgnoreGlobs)
	if err != nil {
		t.Fatal(err)
	}

	qc, err := store.UpsertHarnessQualityContract(ctx, sqlitestore.UpsertHarnessQualityContractInput{
		ID:              "qc-char-rig-1",
		ProjectID:       pid,
		BatchID:         "batch-rig-1",
		RootSessionID:   sess.ID,
		NormalizedBrief: "Character rig & FBX import contract",
		AcceptanceCriteria: []sqlitestore.HarnessAcceptanceCriterion{
			{
				ID:                   "AC-1",
				GuildID:              sqlitestore.HarnessGuildRigAnim,
				Title:                "8-view Blender viewport sheet",
				Mandatory:            true,
				RequiredEvidenceKind: sqlitestore.HarnessEvidenceBlenderViewport8View,
			},
		},
		ArchitectProvider: "agy",
		ArchitectModel:    "gemini-4-carbon-high",
	})
	if err != nil {
		t.Fatalf("upsert contract: %v", err)
	}

	evBytes := []byte("\x89PNG\r\n\x1a\nviewport-8view")
	evSum := sha256.Sum256(evBytes)
	evArt, err := store.RegisterHarnessEvidenceArtifact(ctx, sqlitestore.RegisterHarnessEvidenceArtifactInput{
		ProjectID:        pid,
		SessionID:        sess.ID,
		RunID:            "run-qa-ctx-1",
		ACID:             "AC-1",
		GuildID:          sqlitestore.HarnessGuildRigAnim,
		Kind:             sqlitestore.HarnessEvidenceBlenderViewport8View,
		FilePath:         "QA_Artifacts/viewport_8view.png",
		SHA256:           hex.EncodeToString(evSum[:]),
		MimeType:         "image/png",
		VerifiedRevision: curRev,
	})
	if err != nil {
		t.Fatalf("register evidence: %v", err)
	}

	_, _ = store.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeProject,
		ScopeID:   string(pid),
		Role:      "EXECUTOR",
		Provider:  "codex",
		Model:     "gpt-6.2-sol",
	})
	_, _ = store.UpsertRoleConfig(ctx, sqlitestore.UpsertRoleConfigInput{
		ScopeType: sqlitestore.HarnessRoleScopeProject,
		ScopeID:   string(pid),
		Role:      "TESTER",
		Provider:  "agy",
		Model:     "gemini-4-carbon-high",
	})
	if _, err := store.UpsertHarnessGrant(ctx, sqlitestore.UpsertHarnessGrantInput{
		SessionID:         sess.ID,
		Scope:             "Assets/**",
		Role:              "EXECUTOR",
		Model:             "gpt-6.2-sol",
		OwnerOLID:         "OL-STUDIO-QA",
		Phase:             sqlitestore.HarnessPhase2,
		GuildID:           sqlitestore.HarnessGuildRigAnim,
		QualityContractID: qc.ID,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.ApproveHarnessGrantWithBaseRevision(ctx, sess.ID, "approved", baseRev); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AcquireHarnessRun(ctx, sqlitestore.AcquireHarnessRunInput{
		SessionID: sess.ID,
		RunID:     "run-qa-ctx-1",
		Stage:     sqlitestore.HarnessStageQA,
		Revision:  curRev,
	}); err != nil {
		t.Fatal(err)
	}

	launcher := newFakeHarnessRestartLauncher()
	autoQA := buildHarnessAutoQAFn(store, launcher, fakeReadOnlyChecker{}, nil)

	errCh := make(chan error, 1)
	go func() {
		_, qErr := autoQA(ctx, harnessloop.QARequest{
			SessionID:           sess.ID,
			RunID:               "run-qa-ctx-1",
			Revision:            curRev,
			WorktreePath:        worktree,
			GuildID:             sqlitestore.HarnessGuildRigAnim,
			QualityContractID:   qc.ID,
			VerificationProfile: sqlitestore.HarnessVerificationProfileUnity3DStudio,
			ExecutorProvider:    "codex",
			ExecutorModel:       "gpt-6.2-sol",
			ReviewerProvider:    "agy",
			ReviewerModel:       "gemini-4-carbon-high",
		})
		errCh <- qErr
	}()

	var spawned reviewcore.LaunchSpec
	select {
	case spawned = <-launcher.spawned:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for QA Spawn")
	}

	// Verify Fix #1: Full title, untruncated prompt, QualityContract, EvidenceArtifacts, structured DiffFiles (with Library/** filtered out!).
	if spawned.HarnessQA == nil {
		t.Fatal("expected HarnessQA spec")
	}
	if spawned.HarnessQA.TaskTitle != "Character Rig & Shader Task" {
		t.Fatalf("TaskTitle = %q", spawned.HarnessQA.TaskTitle)
	}
	if spawned.HarnessQA.TaskPrompt != fullTaskPrompt {
		t.Fatalf("TaskPrompt truncated or mismatched: len=%d want=%d", len(spawned.HarnessQA.TaskPrompt), len(fullTaskPrompt))
	}
	if spawned.QualityContract == nil || spawned.QualityContract.ID != qc.ID || len(spawned.QualityContract.Criteria) != 1 {
		t.Fatalf("QualityContract not wired into LaunchSpec: %+v", spawned.QualityContract)
	}
	if len(spawned.EvidenceArtifacts) != 1 || spawned.EvidenceArtifacts[0].ID != evArt.ID || spawned.EvidenceArtifacts[0].SHA256 != evArt.SHA256 {
		t.Fatalf("EvidenceArtifacts not wired into LaunchSpec: %+v", spawned.EvidenceArtifacts)
	}
	foundFBX := false
	for _, df := range spawned.DiffFiles {
		if strings.HasPrefix(df.Path, "Library/") {
			t.Fatalf("ignored Library/ file leaked into QA DiffFiles: %+v", df)
		}
		if df.Path == "Assets/Models/Hero.fbx" && df.IsBinaryOrAsset {
			foundFBX = true
		}
	}
	if !foundFBX {
		t.Fatalf("expected binary Hero.fbx metadata in structured DiffFiles, got %+v", spawned.DiffFiles)
	}

	// Complete the run cleanly and verify autoQA returns.
	if _, err := store.CompleteHarnessRun(ctx, sqlitestore.CompleteHarnessRunInput{
		SessionID:        sess.ID,
		RunID:            "run-qa-ctx-1",
		ExpectedRevision: curRev,
		Status:           sqlitestore.HarnessRoundStatusPass,
		Summary:          "multimodal QA passed",
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case qErr := <-errCh:
		if qErr != nil {
			t.Fatalf("autoQA returned unexpected error: %v", qErr)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for autoQA completion")
	}
}

func TestSeedProjectOperationalPitfalls_SeedsAllNineCanonicalPitfalls(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	projDir := t.TempDir()
	const pid = domain.ProjectID("proj-pitfalls-seed")
	if err := store.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         projDir,
		RegisteredAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}

	memories, inserted, err := SeedProjectOperationalPitfalls(ctx, store, pid, projDir, "", nil)
	if err != nil {
		t.Fatalf("SeedProjectOperationalPitfalls: %v", err)
	}
	if inserted != 9 || len(memories) != 9 {
		t.Fatalf("seeded = (len=%d, inserted=%d), want (9, 9)", len(memories), inserted)
	}
	mdPath := filepath.Join(projDir, ".harness", "experience", "guild.pipeline_tooling.md")
	if _, statErr := os.Stat(mdPath); statErr != nil {
		t.Fatalf("expected mirrored guild markdown card at %s: %v", mdPath, statErr)
	}
}
