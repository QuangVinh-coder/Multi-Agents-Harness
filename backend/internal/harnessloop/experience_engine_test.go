package harnessloop

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestExperienceEngine_DistillsMarkdownCardAndPromotesToPipelineToolingAtHitCount2(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	ws := t.TempDir()
	pid := domain.ProjectID("proj-exp-3d")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         ws,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))

	engine := &ExperienceEngine{Store: st}

	defect := ResolvedDefectInput{
		GuildID:         store.HarnessGuildVFXRendering,
		SourceSessionID: "sess-vfx-1",
		SourceRoundID:   "round-qa-1",
		Finding: store.HarnessReviewFinding{
			ID:          "AC-2",
			GuildID:     store.HarnessGuildVFXRendering,
			Severity:    "CRITICAL",
			Title:       "Async URP shader compile caused false green before Camera.Render()",
			Description: "ShaderUtil.allowAsyncCompilation allowed uncompiled pink variant to pass headless check",
			Suggestion:  "Disable allowAsyncCompilation and prime an offscreen URP Camera.Render() during verification",
		},
	}

	// 1. First hit: records ACTIVE memory (hit_count == 1), mirrors .harness/experience/guild.vfx_rendering.md, zero promotion DAG tasks yet.
	res1, err := engine.DistillBatchDefects(ctx, DistillBatchDefectsRequest{
		ProjectID:     pid,
		BatchID:       "batch-studio-1",
		WorkspaceRoot: ws,
		Defects:       []ResolvedDefectInput{defect},
	})
	require.NoError(t, err)
	require.Len(t, res1.Memories, 1)
	require.Equal(t, 1, res1.Memories[0].HitCount)
	require.Equal(t, store.HarnessExperienceStatusActive, res1.Memories[0].Status)
	require.Empty(t, res1.PromotedDAGNodes)

	cardPath := filepath.Join(ws, ".harness", "experience", store.HarnessGuildVFXRendering+".md")
	cardBytes, err := os.ReadFile(cardPath)
	require.NoError(t, err)
	require.Contains(t, string(cardBytes), "Async URP shader compile caused false green")
	require.Contains(t, string(cardBytes), "hits=1")

	// Top-6 prompt block includes the distilled lesson.
	block, topMems, err := engine.FormatTopGuildExperiencePromptBlock(ctx, pid, store.HarnessGuildVFXRendering, 6)
	require.NoError(t, err)
	require.Len(t, topMems, 1)
	require.Contains(t, block, "Guild Experience Guardrails")
	require.Contains(t, block, "Disable allowAsyncCompilation")

	// 2. Second hit on a later session/round (hit_count == 2): auto-enqueues guild.pipeline_tooling (09) gate-promotion DAG node and marks PROMOTED!
	defectHit2 := defect
	defectHit2.SourceSessionID = "sess-vfx-2"
	defectHit2.SourceRoundID = "round-qa-2"

	res2, err := engine.DistillBatchDefects(ctx, DistillBatchDefectsRequest{
		ProjectID:     pid,
		BatchID:       "batch-studio-1",
		WorkspaceRoot: ws,
		Defects:       []ResolvedDefectInput{defectHit2},
	})
	require.NoError(t, err)
	require.Len(t, res2.Memories, 1)
	require.Equal(t, 2, res2.Memories[0].HitCount)
	require.Equal(t, store.HarnessExperienceStatusPromoted, res2.Memories[0].Status)
	require.Len(t, res2.PromotedDAGNodes, 1)
	require.Equal(t, store.HarnessGuildPipelineTooling, res2.PromotedDAGNodes[0].GuildID)
	require.Equal(t, store.HarnessDAGPhaseNoSpecialistExec, res2.PromotedDAGNodes[0].PhaseNo)
	expectedBacklogBatchID := "experience-promotion-" + string(pid)
	require.Equal(t, expectedBacklogBatchID, res2.PromotedDAGNodes[0].BatchID, "M1: promoted node must go into separate backlog batch so completed batch never regresses to Phase 3")
	require.Equal(t, "batch-studio-1", res2.PromotedDAGNodes[0].HandoffPayload["sourceBatchId"])
	origBatchNodes, err := st.ListHarnessProductionDAGNodes(ctx, pid, "batch-studio-1")
	require.NoError(t, err)
	require.Empty(t, origBatchNodes, "original completed batch must remain untouched")

	// Updated markdown card reflects PROMOTED status and hits=2.
	cardBytes2, err := os.ReadFile(cardPath)
	require.NoError(t, err)
	require.Contains(t, string(cardBytes2), "PROMOTED")
	require.Contains(t, string(cardBytes2), "hits=2")

	// 3. Third hit increments hit_count to 3 without creating duplicate promotion DAG nodes in the same batch.
	defectHit3 := defect
	defectHit3.SourceSessionID = "sess-vfx-3"
	defectHit3.SourceRoundID = "round-qa-3"
	res3, err := engine.DistillBatchDefects(ctx, DistillBatchDefectsRequest{
		ProjectID:     pid,
		BatchID:       "batch-studio-1",
		WorkspaceRoot: ws,
		Defects:       []ResolvedDefectInput{defectHit3},
	})
	require.NoError(t, err)
	require.Equal(t, 3, res3.Memories[0].HitCount)
	require.Empty(t, res3.PromotedDAGNodes, "should not duplicate existing promotion DAG node in same batch")
}
