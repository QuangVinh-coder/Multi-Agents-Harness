package harnessloop

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestImpactAudit_ExtractSupportsStringsObjectsAndJSONFallback(t *testing.T) {
	require.Nil(t, ExtractContractImpactAudit(nil))
	require.Nil(t, ExtractContractImpactAudit(&store.HarnessQualityContract{
		ID:                 "qc-empty",
		InterfaceContracts: map[string]any{"api": "v1"},
	}))

	contractStrings := &store.HarnessQualityContract{
		ID: "qc-strings",
		InterfaceContracts: map[string]any{
			"impactAudit": map[string]any{
				"blastRadiusCallers":    []string{"backend/internal/daemon/bridge.go:buildHarnessSpecQAFn"},
				"hazards":               []string{"Never mutate primary worktree during Full Auto"},
				"forbiddenTouches":      []string{"backend/internal/review/prompt_studio_adversarial.go"},
				"regressionTests":       []string{"go test -count=1 ./internal/harnessloop -run TestImpactAudit"},
				"harnessPrecedenceNote": "Harness V2 lease gates supersede manual approval stops.",
			},
		},
	}
	audit := ExtractContractImpactAudit(contractStrings)
	require.NotNil(t, audit)
	require.Equal(t, []string{"backend/internal/daemon/bridge.go:buildHarnessSpecQAFn"}, audit.BlastRadiusCallers)
	require.Equal(t, []string{"Never mutate primary worktree during Full Auto"}, audit.Hazards)
	require.Equal(t, []string{"backend/internal/review/prompt_studio_adversarial.go"}, audit.ForbiddenTouches)
	require.Equal(t, []string{"go test -count=1 ./internal/harnessloop -run TestImpactAudit"}, audit.RegressionTests)
	require.Equal(t, "Harness V2 lease gates supersede manual approval stops.", audit.HarnessPrecedenceNote)

	contractObjects := &store.HarnessQualityContract{
		ID: "qc-objects",
		InterfaceContractsJSON: `{
			"impactAudit": {
				"blastRadiusCallers": [
					{"path": "studio_dag_graph.go", "summary": "BuildSpecialistExecutionContextWithPack"},
					{"symbol": "formatQualityContractSection"}
				],
				"hazards": [{"title": "Keep non-Unity prompts free of Unity keywords"}],
				"forbiddenTouches": [{"path": "frontend/**", "reason": "Owned by frontend worker"}],
				"regressionTests": [{"command": "go test ./internal/review/..."}]
			}
		}`,
	}
	auditObj := ExtractContractImpactAudit(contractObjects)
	require.NotNil(t, auditObj)
	require.Equal(t, []string{
		"studio_dag_graph.go — BuildSpecialistExecutionContextWithPack",
		"formatQualityContractSection",
	}, auditObj.BlastRadiusCallers)
	require.Equal(t, []string{"Keep non-Unity prompts free of Unity keywords"}, auditObj.Hazards)
	require.Equal(t, []string{"frontend/** — Owned by frontend worker"}, auditObj.ForbiddenTouches)
	require.Equal(t, []string{"go test ./internal/review/..."}, auditObj.RegressionTests)
}

func TestBuildSpecialistExecutionContextWithPack_InjectsImpactAuditAndPrecedence(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	require.NoError(t, st.SeedDefaultHarnessStudioGuilds(ctx))

	pid := domain.ProjectID("proj-impact-exec")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         t.TempDir(),
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))

	node := store.HarnessProductionDAGNode{
		ID:                "node-p3-1",
		ProjectID:         pid,
		BatchID:           "batch-impact-1",
		PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
		PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
		GuildID:           store.HarnessGuildNetcodeBackend,
		Title:             "Harden Contract Injection",
		TaskPrompt:        "Wire pre-execution impact audit guardrails into Phase 3 prompt.",
		AllowedFilesScope: "backend/internal/harnessloop/**",
	}

	t.Run("injects mandatory guardrails, precedence, and sibling interface contracts", func(t *testing.T) {
		contract := &store.HarnessQualityContract{
			ID: "qc-impact-full",
			AcceptanceCriteria: []store.HarnessAcceptanceCriterion{
				{ID: "AC-1", GuildID: store.HarnessGuildNetcodeBackend, Title: "Inject impact audit", Mandatory: true},
			},
			InterfaceContracts: map[string]any{
				"schemaVersion": "v2",
				"impactAudit": map[string]any{
					"blastRadiusCallers":    []string{"harness_studio_commands.go:appendExecutorLayer1AndLeaseContext"},
					"hazards":               []string{"Do not hold SQLite writeMu across external commands"},
					"forbiddenTouches":      []string{"backend/internal/httpd/**"},
					"regressionTests":       []string{"go test -count=1 ./internal/harnessloop -run TestBuildSpecialist"},
					"harnessPrecedenceNote": "Auto-lease overrides manual stop checklists.",
				},
			},
		}

		sctx, err := BuildSpecialistExecutionContextWithPack(ctx, st, nil, nil, node, contract, nil, 6)
		require.NoError(t, err)
		for _, want := range []string{
			"### Shift-Left QualityContract Acceptance Criteria",
			"### Harness V2 Precedence (MANDATORY)",
			"ZERO_TOUCH_DEV_LEASE",
			"IN_PLACE_BRANCH_LEASE",
			"ProtectedVerificationGlobs",
			"BLOCKED_WITH_EVIDENCE",
			"### Pre-Execution Impact & Hazard Audit (MANDATORY GUARDRAILS)",
			"Blast Radius (1-hop Callers/Callees)",
			"harness_studio_commands.go:appendExecutorLayer1AndLeaseContext",
			"Hazards (MUST PREVENT)",
			"Do not hold SQLite writeMu across external commands",
			"Forbidden Touches (DO NOT MODIFY)",
			"backend/internal/httpd/**",
			"Required Regression Tests",
			"go test -count=1 ./internal/harnessloop -run TestBuildSpecialist",
			"Precedence Note",
			"Auto-lease overrides manual stop checklists.",
			"### Locked Interface Contracts",
			"`schemaVersion`: \"v2\"",
		} {
			require.Contains(t, sctx.InjectedPrompt, want)
		}
		// Ensure impactAudit is not duplicated inside Locked Interface Contracts.
		ifaceIdx := strings.Index(sctx.InjectedPrompt, "### Locked Interface Contracts")
		require.Greater(t, ifaceIdx, 0)
		require.NotContains(t, sctx.InjectedPrompt[ifaceIdx:], "impactAudit")
	})

	t.Run("always injects Harness V2 Precedence even when contract lacks impactAudit", func(t *testing.T) {
		legacyContract := &store.HarnessQualityContract{
			ID: "qc-legacy",
			AcceptanceCriteria: []store.HarnessAcceptanceCriterion{
				{ID: "AC-1", GuildID: store.HarnessGuildNetcodeBackend, Title: "Legacy AC", Mandatory: true},
			},
		}

		sctx, err := BuildSpecialistExecutionContextWithPack(ctx, st, nil, nil, node, legacyContract, nil, 6)
		require.NoError(t, err)
		require.Contains(t, sctx.InjectedPrompt, "### Harness V2 Precedence (MANDATORY)")
		require.NotContains(t, sctx.InjectedPrompt, "### Pre-Execution Impact & Hazard Audit (MANDATORY GUARDRAILS)")
		require.NotContains(t, sctx.InjectedPrompt, "### Locked Interface Contracts")
	})
}
