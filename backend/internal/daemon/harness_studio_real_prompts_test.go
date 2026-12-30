package daemon

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestSpecQA_PromptToParserRoundTrip(t *testing.T) {
	spec := reviewcore.LaunchSpec{
		RunID:           "specqa-rt-1",
		BatchID:         "batch-specqa-1",
		ReviewSessionID: "harness-specqa-sess-1",
		WorkerID:        "sess-1",
		ProjectID:       "proj-specqa",
		Harness:         domain.ReviewerAgy,
		TargetSHA:       "abc123",
		ReviewerRole:    reviewcore.ReviewerRoleSpecQA,
		HarnessSpecQA: &reviewcore.HarnessSpecQASpec{
			SessionID:           "sess-1",
			ProjectID:           "proj-specqa",
			BatchID:             "batch-specqa-1",
			RunID:               "specqa-rt-1",
			VerificationProfile: sqlitestore.HarnessVerificationProfileUnity3DStudio,
			TaskTitle:           "Goblin Boss Arena",
			TaskPrompt:          "Build goblin arena with real PlayMode screenshot and zero console errors.",
			ExperienceMemories:  []string{"[guild.3d_techart] Preserve custom normals on FBX export"},
		},
	}

	prompt, sysPrompt := reviewcore.BuildHarnessSpecQAPrompt(spec)
	for _, want := range []string{
		"acceptanceCriteria", `"rubric": {`, "interfaceContracts",
		"Pre-Execution Impact & Hazard Audit", "Harness V2 Precedence",
		`"impactAudit"`, `"blastRadiusCallers"`, `"hazards"`, `"forbiddenTouches"`, `"regressionTests"`,
		"Goblin Boss Arena", "Preserve custom normals",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("BuildHarnessSpecQAPrompt missing %q", want)
		}
	}
	if !strings.Contains(sysPrompt, "Strictly Read-Only") {
		t.Fatalf("BuildHarnessSpecQAPrompt system prompt missing read-only mandate: %q", sysPrompt)
	}

	// Case A: Canonical JSON output matching BuildHarnessSpecQAPrompt (top-level impactAudit + interfaceContracts object).
	canonicalLLM := "Contract locked.\n```json\n" + `{
		"id": "qc-canonical-1",
		"status": "CONTRACT_LOCKED",
		"normalizedBrief": "Goblin arena with PlayMode screenshot",
		"acceptanceCriteria": [
			{
				"id": "AC-1",
				"guildId": "guild.gameplay_ui",
				"title": "PlayMode screenshot verified",
				"description": "Capture real PlayMode frame without console errors",
				"verificationMethod": "Run realAppTestCmd and inspect PNG",
				"antiMockRule": "No fake screenshots",
				"requiredEvidenceKind": "playmode_screenshot",
				"mandatory": true
			}
		],
		"rubric": {
			"Visual Fidelity": {"description": "Clean framing", "weight": 0.6, "passThreshold": "100%"},
			"Runtime Stability": {"description": "Zero exceptions", "weight": 0.4, "passThreshold": "0 errors"}
		},
		"interfaceContracts": {
			"healthEndpoint": "GET /health -> 200"
		},
		"impactAudit": {
			"blastRadiusCallers": ["Assets/Scripts/Arena/BossSpawner.cs:Spawn"],
			"hazards": ["Do not regenerate .meta GUIDs for GoblinArena.unity"],
			"forbiddenTouches": ["ProjectSettings/**"],
			"regressionTests": ["go test ./internal/daemon -run TestSpecQA"],
			"harnessPrecedenceNote": "Harness V2 lease gates override manual approval stops."
		}
	}` + "\n```"

	gotA, err := parseHarnessSpecQAContract(canonicalLLM, "agy", "gemini-4-carbon-high")
	if err != nil {
		t.Fatalf("parseHarnessSpecQAContract(canonical): %v", err)
	}
	if gotA.ContractID != "qc-canonical-1" || len(gotA.AcceptanceCriteria) != 1 || gotA.AcceptanceCriteria[0].ID != "AC-1" {
		t.Fatalf("unexpected canonical contract: %+v", gotA)
	}
	if _, ok := gotA.Rubric["Visual Fidelity"]; !ok {
		t.Fatalf("canonical rubric lost Visual Fidelity key: %+v", gotA.Rubric)
	}
	if gotA.InterfaceContracts["healthEndpoint"] != "GET /health -> 200" {
		t.Fatalf("canonical interfaceContracts mismatch: %+v", gotA.InterfaceContracts)
	}
	auditA := harnessloop.NormalizeContractImpactAudit(gotA.InterfaceContracts["impactAudit"])
	if auditA == nil || len(auditA.BlastRadiusCallers) != 1 || len(auditA.Hazards) != 1 || len(auditA.ForbiddenTouches) != 1 || len(auditA.RegressionTests) != 1 || auditA.HarnessPrecedenceNote == "" {
		t.Fatalf("top-level impactAudit not merged into interfaceContracts: %+v", gotA.InterfaceContracts)
	}

	// Case B: Realistic LLM alternative output using "criteria" + array "rubric" + array "interfaceContracts".
	altLLM := "```json\n" + `{
		"normalizedBrief": "Goblin arena alt schema",
		"criteria": [
			{
				"id": "AC-2",
				"guildId": "guild.netcode_backend",
				"title": "Server health check",
				"mandatory": true
			}
		],
		"rubric": [
			{"dimension": "Correctness", "weight": 0.5, "passThreshold": "pass"},
			{"name": "Safety", "weight": 0.5, "passThreshold": "zero exploits"}
		],
		"interfaceContracts": [
			{"route": "/health", "status": 200}
		]
	}` + "\n```"

	gotB, err := parseHarnessSpecQAContract(altLLM, "codex", "gpt-6-luna")
	if err != nil {
		t.Fatalf("parseHarnessSpecQAContract(array rubric + criteria): %v", err)
	}
	if len(gotB.AcceptanceCriteria) != 1 || gotB.AcceptanceCriteria[0].ID != "AC-2" {
		t.Fatalf("alt criteria not parsed: %+v", gotB)
	}
	if _, ok := gotB.Rubric["Correctness"]; !ok {
		t.Fatalf("array rubric dimension 'Correctness' not normalized: %+v", gotB.Rubric)
	}
	if _, ok := gotB.Rubric["Safety"]; !ok {
		t.Fatalf("array rubric name 'Safety' not normalized: %+v", gotB.Rubric)
	}
	if _, ok := gotB.InterfaceContracts["contracts"]; !ok {
		t.Fatalf("array interfaceContracts not wrapped under 'contracts': %+v", gotB.InterfaceContracts)
	}
	if _, hasImpact := gotB.InterfaceContracts["impactAudit"]; hasImpact {
		t.Fatalf("legacy contract without impactAudit must not synthesize impactAudit: %+v", gotB.InterfaceContracts)
	}

	// Case C: Nested interfaceContracts.impactAudit (with object items) + preserved sibling interfaceContracts keys.
	nestedLLM := "```json\n" + `{
		"normalizedBrief": "Nested impactAudit schema",
		"acceptanceCriteria": [{"id": "AC-3", "title": "Nested check", "mandatory": true}],
		"rubric": {"Correctness": {"weight": 1.0}},
		"interfaceContracts": {
			"apiVersion": "v2",
			"impactAudit": {
				"blastRadiusCallers": [{"path": "backend/internal/daemon/bridge.go", "summary": "SpecQA caller"}],
				"hazards": [{"title": "Avoid mutating primary worktree"}],
				"forbiddenTouches": ["backend/internal/httpd/**"],
				"regressionTests": [{"command": "go test ./internal/daemon -run TestSpecQA"}]
			}
		}
	}` + "\n```"

	gotC, err := parseHarnessSpecQAContract(nestedLLM, "agy", "gemini-4-neon-high")
	if err != nil {
		t.Fatalf("parseHarnessSpecQAContract(nested impactAudit): %v", err)
	}
	if gotC.InterfaceContracts["apiVersion"] != "v2" {
		t.Fatalf("nested interfaceContracts lost sibling key apiVersion: %+v", gotC.InterfaceContracts)
	}
	auditC := harnessloop.NormalizeContractImpactAudit(gotC.InterfaceContracts["impactAudit"])
	if auditC == nil || len(auditC.BlastRadiusCallers) != 1 || !strings.Contains(auditC.BlastRadiusCallers[0], "bridge.go") ||
		len(auditC.Hazards) != 1 || len(auditC.ForbiddenTouches) != 1 || len(auditC.RegressionTests) != 1 {
		t.Fatalf("nested impactAudit not normalized: %+v", gotC.InterfaceContracts)
	}

	// Verify summarizeSpecQAAllowedFiles aggregates Phase 3 scopes cleanly while omitting READ_ONLY phases.
	gotScope := summarizeSpecQAAllowedFiles([]sqlitestore.HarnessProductionDAGNode{
		{ID: "p2", PhaseNo: sqlitestore.HarnessDAGPhaseNoQualityContract, Title: "SpecQA", AllowedFilesScope: "READ_ONLY"},
		{ID: "p3-a", PhaseNo: sqlitestore.HarnessDAGPhaseNoSpecialistExec, Title: "Backend Audit", AllowedFilesScope: "backend/internal/harnessloop/**"},
		{ID: "p3-b", PhaseNo: sqlitestore.HarnessDAGPhaseNoSpecialistExec, Title: "Review Prompts", AllowedFilesScope: "backend/internal/review/**"},
	})
	for _, want := range []string{"backend/internal/harnessloop/** (Backend Audit)", "backend/internal/review/** (Review Prompts)"} {
		if !strings.Contains(gotScope, want) {
			t.Fatalf("summarizeSpecQAAllowedFiles missing %q: %q", want, gotScope)
		}
	}
	if strings.Contains(gotScope, "READ_ONLY") {
		t.Fatalf("summarizeSpecQAAllowedFiles must exclude READ_ONLY scopes: %q", gotScope)
	}
}

func TestRedTeam_PromptToParserAndPersistPoC(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(config.Config{DataDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer func() { _ = store.Close() }()

	projRoot := t.TempDir()
	persistDir := filepath.Join(t.TempDir(), "studio-redteam-pocs", "proj-rt", "batch-rt-1")
	now := time.Now().UTC().Truncate(time.Second)
	const pid = domain.ProjectID("proj-rt")
	if err := store.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: projRoot, RegisteredAt: now}); err != nil {
		t.Fatal(err)
	}
	sess, err := store.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "dev-rt", WorkspacePath: projRoot},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		t.Fatal(err)
	}

	pocPayload := []byte(`{"attack":"POST /purchase qty=-5","goldDelta":500}`)
	pocSum := sha256.Sum256(pocPayload)
	wantSHA := hex.EncodeToString(pocSum[:])

	var observedSandboxDir, observedPoCDir string
	res, err := harnessloop.RunBlackBoxRedTeam(ctx, harnessloop.BlackBoxRedTeamRequest{
		ProjectID:            pid,
		BatchID:              "batch-rt-1",
		SessionID:            sess.ID,
		RunID:                "run-rt-1",
		ProjectWorkspaceRoot: projRoot,
		TargetRevision:       "rev-rt-1",
		VerificationProfile:  sqlitestore.HarnessVerificationProfileGeneric,
		MaxRounds:            1,
		FourPolarRoles: sqlitestore.HarnessFourPolarRoles{
			Executor:       sqlitestore.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.2-sol"},
			QAVerifier:     sqlitestore.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-4-carbon-high"},
			BlackBoxHacker: sqlitestore.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-sonnet-4-6"},
			CTO:            sqlitestore.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6-luna"},
		},
		Manifest: harnessloop.SurfaceManifest{
			ProjectID:       string(pid),
			TargetRevision:  "rev-rt-1",
			ServerEndpoints: []string{"http://127.0.0.1:19090/purchase"},
			Ports:           []int{19090},
		},
		EvidenceStore: store,
		PersistPoCDir: persistDir,
		RunHackerFn: func(_ context.Context, inv harnessloop.RedTeamTurnInvocation) (harnessloop.RedTeamTurnOutput, error) {
			observedSandboxDir = inv.SandboxDir
			observedPoCDir = inv.PoCOutputDir

			// Exercise REAL BuildHarnessRedTeamPrompt against the isolated SurfaceManifest.
			rawMan, _ := json.Marshal(inv.Manifest)
			prompt, sysPrompt := reviewcore.BuildHarnessRedTeamPrompt(reviewcore.LaunchSpec{
				RunID:        inv.RunID,
				WorkerID:     inv.SessionID,
				TargetSHA:    inv.TargetRevision,
				Harness:      domain.ReviewerClaudeCode,
				ReviewerRole: reviewcore.ReviewerRoleRedTeam,
				HarnessRedTeam: &reviewcore.HarnessRedTeamSpec{
					SessionID:        inv.SessionID,
					RunID:            inv.RunID,
					RoundNo:          inv.RoundNo,
					ExpectedRevision: inv.TargetRevision,
					SurfaceManifest: &reviewcore.SurfaceManifestSpec{
						ManifestPath: inv.ManifestPath,
						Endpoints:    inv.Manifest.ServerEndpoints,
						Ports:        inv.Manifest.Ports,
						PoCOutputDir: inv.PoCOutputDir,
						RawJSON:      string(rawMan),
					},
				},
			})
			for _, want := range []string{"SurfaceManifest.json", `"title":`, `"description":`, `"pocArtifactPath":`, `"pocSha256":`} {
				if !strings.Contains(prompt, want) {
					return harnessloop.RedTeamTurnOutput{}, fmt.Errorf("redteam prompt missing %q", want)
				}
			}
			if !strings.Contains(sysPrompt, "INFORMATION ISOLATION") {
				return harnessloop.RedTeamTurnOutput{}, fmt.Errorf("redteam system prompt missing isolation banner")
			}

			// Write PoC file inside temp inv.PoCOutputDir (which sandbox.Cleanup() will delete!).
			tempPoC := filepath.Join(inv.PoCOutputDir, "exploit_poc.json")
			if wErr := os.WriteFile(tempPoC, pocPayload, 0o644); wErr != nil {
				return harnessloop.RedTeamTurnOutput{}, wErr
			}

			// Feed realistic LLM response into REAL parseHarnessRedTeamVerdict!
			llmReply := fmt.Sprintf("Found exploit.\n```json\n%s\n```", fmt.Sprintf(`{
				"status": "REDTEAM_FAIL",
				"summary": "Negative quantity exploit reproduced",
				"findings": [{
					"id": "RT-1",
					"guildId": "guild.netcode_backend",
					"severity": "CRITICAL",
					"surface": "POST /purchase",
					"title": "Negative quantity mints gold",
					"description": "Sending qty=-5 increased balance by +500",
					"attackVector": "POST /purchase {\"qty\":-5}",
					"pocSteps": ["Send POST /purchase with qty=-5", "Observe +500 balance"],
					"pocArtifactPath": "exploit_poc.json",
					"pocSha256": %q,
					"reproducible": true
				}]
			}`, wantSHA))
			return parseHarnessRedTeamVerdict(llmReply)
		},
	})
	if err != nil {
		t.Fatalf("RunBlackBoxRedTeam: %v", err)
	}
	if res.Status != harnessloop.RedTeamStatusFail || len(res.ReproducibleFindings) != 1 {
		t.Fatalf("expected REDTEAM_FAIL with 1 reproducible finding, got %+v", res)
	}
	if res.ReproducibleFindings[0].Title != "Negative quantity mints gold" {
		t.Fatalf("parsed title lost: %+v", res.ReproducibleFindings[0])
	}

	// Verify sandbox.Cleanup() removed BOTH temp dirs.
	if _, statErr := os.Stat(observedSandboxDir); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("expected temp sandboxDir cleaned up, statErr=%v", statErr)
	}
	if _, statErr := os.Stat(observedPoCDir); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("expected temp pocOutputDir cleaned up, statErr=%v", statErr)
	}

	// C9 proof: Persisted PoC file STILL EXISTS on disk under PersistPoCDir with exact matching SHA-256!
	if len(res.ReproducibleFindings[0].EvidenceArtifacts) != 1 || len(res.RegisteredArtifacts) != 1 {
		t.Fatalf("expected 1 persisted & registered PoC artifact, finding=%+v registered=%+v", res.ReproducibleFindings[0], res.RegisteredArtifacts)
	}
	persistedPath := filepath.FromSlash(res.ReproducibleFindings[0].EvidenceArtifacts[0])
	if !strings.HasPrefix(filepath.Clean(persistedPath), filepath.Clean(persistDir)) {
		t.Fatalf("persisted PoC %q is not under PersistPoCDir %q", persistedPath, persistDir)
	}
	persistedBytes, rErr := os.ReadFile(persistedPath)
	if rErr != nil {
		t.Fatalf("C9 regression: persisted PoC missing after sandbox.Cleanup(): %v", rErr)
	}
	gotSum := sha256.Sum256(persistedBytes)
	gotSHA := hex.EncodeToString(gotSum[:])
	if gotSHA != wantSHA || res.RegisteredArtifacts[0].SHA256 != wantSHA {
		t.Fatalf("persisted PoC sha256 mismatch: disk=%s db=%s want=%s", gotSHA, res.RegisteredArtifacts[0].SHA256, wantSHA)
	}
}

func TestRedTeam_ParseVerdictHandlesBlockedStatusWithSummary(t *testing.T) {
	for _, status := range []string{"REDTEAM_BLOCKED", "BLOCKED"} {
		reply := fmt.Sprintf("Unable to probe.\n```json\n{\"status\": %q, \"summary\": \"Loopback target port 19877 refused connection\", \"findings\": []}\n```", status)
		_, err := parseHarnessRedTeamVerdict(reply)
		if err == nil {
			t.Fatalf("%s: expected descriptive error, got nil", status)
		}
		if !strings.Contains(err.Error(), "RED_TEAM blocked:") {
			t.Fatalf("%s: expected RED_TEAM blocked prefix, got %q", status, err.Error())
		}
		if !strings.Contains(err.Error(), "Loopback target port 19877 refused connection") {
			t.Fatalf("%s: expected raw summary preserved in error, got %q", status, err.Error())
		}
		if strings.Contains(err.Error(), "did not contain a valid JSON verdict") {
			t.Fatalf("%s: must not discard blocked verdict as invalid JSON, got %q", status, err.Error())
		}
	}
}
