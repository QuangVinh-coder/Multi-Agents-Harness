package harnessloop

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestRedTeamSandbox_EnforcesStrictSurfaceManifestOnlyIsolation(t *testing.T) {
	repoRoot := t.TempDir()
	require.NoError(t, os.MkdirAll(filepath.Join(repoRoot, "docs"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(repoRoot, "Contracts"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(repoRoot, ".agents"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(repoRoot, "docs", "DESIGN.md"), []byte("secret spec"), 0o644))

	// 1. Leaking docs/, Contracts/, or .agents/ inside SurfaceManifest is blocked in code.
	_, err := PrepareIsolatedRedTeamSandbox(repoRoot, SurfaceManifest{
		ProjectID:         "proj-3d",
		BuildOrServerPath: filepath.Join(repoRoot, "Contracts", "asset_contract.json"),
	})
	require.ErrorIs(t, err, ErrRedTeamIsolationViolation)

	// 2. Valid SurfaceManifest creates isolated temp dir containing ONLY SurfaceManifest.json.
	buildExe := filepath.Join(t.TempDir(), "StandaloneBuild", "GameProject3D.exe")
	sandbox, err := PrepareIsolatedRedTeamSandbox(repoRoot, SurfaceManifest{
		ProjectID:         "proj-3d",
		TargetRevision:    "rev-1",
		BuildOrServerPath: buildExe,
		Ports:             []int{18890},
		PlaytestRPCAddr:   "127.0.0.1:18890",
		InputControls: []SurfaceInputControl{
			{Name: "Attack", Binding: "MouseLeft"},
			{Name: "MerchantBuyQty", Binding: "UI:InputField#qty"},
		},
	})
	require.NoError(t, err)
	defer func() { _ = sandbox.Cleanup() }()

	entries, err := os.ReadDir(sandbox.SandboxDir)
	require.NoError(t, err)
	require.Len(t, entries, 1)
	require.Equal(t, SurfaceManifestFileName, entries[0].Name())

	// 3. Injecting QualityContract, Executor/QA chat history, or extra file into sandbox fails closed.
	require.ErrorIs(t, ValidateRedTeamLaunchIsolation(RedTeamIsolationCheckInput{
		WorkingDir:           sandbox.SandboxDir,
		ProjectWorkspaceRoot: repoRoot,
		HasQualityContract:   true,
	}), ErrRedTeamIsolationViolation)

	require.ErrorIs(t, ValidateRedTeamLaunchIsolation(RedTeamIsolationCheckInput{
		WorkingDir:           sandbox.SandboxDir,
		ProjectWorkspaceRoot: repoRoot,
		HasQAHistory:         true,
	}), ErrRedTeamIsolationViolation)

	require.ErrorIs(t, ValidateRedTeamLaunchIsolation(RedTeamIsolationCheckInput{
		WorkingDir:           sandbox.SandboxDir,
		ProjectWorkspaceRoot: repoRoot,
		Prompt:               "See docs/OPERATIONAL_PITFALLS.md for hints",
	}), ErrRedTeamIsolationViolation)

	// Dropping any extra file into sandboxDir breaks isolation check immediately.
	require.NoError(t, os.WriteFile(filepath.Join(sandbox.SandboxDir, "leaked.txt"), []byte("leak"), 0o644))
	require.ErrorIs(t, VerifyRedTeamSandboxIsolation(sandbox.SandboxDir, repoRoot), ErrRedTeamIsolationViolation)
}

func TestRunBlackBoxRedTeam_FiltersNonReproducibleAndRoutesOwningGuild3LayerRepair(t *testing.T) {
	ctx := context.Background()
	repoRoot := t.TempDir()
	persistPoCDir := t.TempDir()

	roles := store.HarnessFourPolarRoles{
		Executor:       store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.2-sol"},
		QAVerifier:     store.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-4-carbon-high"},
		BlackBoxHacker: store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-opus-4-6"},
		CTO:            store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6-luna"},
	}

	var repairedOrders []GuildRedTeamRepairOrder
	var reVerifiedRevs []string

	res, err := RunBlackBoxRedTeam(ctx, BlackBoxRedTeamRequest{
		ProjectID:            domain.ProjectID("proj-3d"),
		BatchID:              "batch-1",
		SessionID:            domain.SessionID("sess-uat"),
		RunID:                "run-rt-1",
		ProjectWorkspaceRoot: repoRoot,
		TargetRevision:       "rev-v1",
		VerificationProfile:  VerificationProfileUnity3DStudio,
		MaxRounds:            2,
		FourPolarRoles:       roles,
		PersistPoCDir:        persistPoCDir,
		Manifest: SurfaceManifest{
			ProjectID:       "proj-3d",
			PlaytestRPCAddr: "127.0.0.1:19001",
			Ports:           []int{19001},
		},
		RunHackerFn: func(turnCtx context.Context, inv RedTeamTurnInvocation) (RedTeamTurnOutput, error) {
			// Confirm Hacker sees ONLY SurfaceManifest.json in its working dir!
			entries, readErr := os.ReadDir(inv.SandboxDir)
			require.NoError(t, readErr)
			require.Len(t, entries, 1)
			require.Equal(t, SurfaceManifestFileName, entries[0].Name())

			if inv.RoundNo == 1 {
				pocFile := filepath.Join(inv.PoCOutputDir, "merchant_negative_qty_poc.png")
				pocBytes := []byte("PNG-REAL-EXPLOIT-PROOF")
				require.NoError(t, os.WriteFile(pocFile, pocBytes, 0o644))
				pocSHA := sha256Hex(string(pocBytes))
				notRepro := false

				return RedTeamTurnOutput{
					Status:  RedTeamStatusFail,
					Summary: "Exploited negative quantity gold minting & SQL race",
					Findings: []RedTeamRawFinding{
						{
							ID:           "RT-NOISE-1",
							Title:        "Theoretical UI flicker without PoC",
							Description:  "Might flicker sometimes",
							Reproducible: &notRepro,
						},
						{
							ID:              "RT-1",
							Title:           "Negative purchase quantity mints infinite gold",
							Description:     "Typing -9999 into Merchant UI input credits player wallet",
							Surface:         "Merchant UI",
							AttackVector:    "UI InputField negative integer overflow (-9999)",
							PoCSteps:        []string{"Open Merchant UI", "Type -9999 in quantity", "Click Buy"},
							PoCArtifactPath: pocFile,
							PoCSHA256:       pocSHA,
						},
						{
							ID:           "RT-2",
							Title:        "16-thread concurrent loot pickup duplicates item",
							Description:  "Simultaneous FishNet pickup RPCs bypass read-committed check",
							Surface:      "FishNet RPC + Postgres inventory",
							AttackVector: "16 parallel PickupItem RPCs within 2ms window",
							PoCSteps:     []string{"Spawn loot #42", "Fire 16 concurrent PickupItem(42) RPCs"},
						},
					},
				}, nil
			}

			return RedTeamTurnOutput{
				Status:  RedTeamStatusPass,
				Summary: "Both exploits blocked cleanly on rev-v2",
			}, nil
		},
		RepairGuildFn: func(ctx context.Context, order GuildRedTeamRepairOrder) (string, error) {
			repairedOrders = append(repairedOrders, order)
			return "rev-v2", nil
		},
		ReVerifyAfterFixFn: func(ctx context.Context, newRevision string) error {
			reVerifiedRevs = append(reVerifiedRevs, newRevision)
			return nil
		},
	})
	require.NoError(t, err)
	require.True(t, res.Passed)
	require.Equal(t, RedTeamStatusPass, res.Status)
	require.Equal(t, 2, res.RoundsExecuted)
	require.Equal(t, "rev-v2", res.FinalRevision)
	require.Len(t, res.DiscardedFindings, 1, "non-reproducible theoretical finding must be discarded")
	require.Len(t, res.ResolvedFindings, 2)
	require.Len(t, repairedOrders, 2)
	require.Equal(t, []string{store.HarnessGuildGameplayUI, store.HarnessGuildNetcodeBackend}, []string{repairedOrders[0].GuildID, repairedOrders[1].GuildID})
	require.Equal(t, []string{"rev-v2"}, reVerifiedRevs)
}
