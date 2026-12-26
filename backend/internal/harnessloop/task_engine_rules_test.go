package harnessloop

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// startAgain is a second start by the Owner: a new Quick batch, or a replay of the same Standard batch.
func (r *undoShopRun) startAgain(t *testing.T, preset, dir string) UnifiedRunState {
	t.Helper()
	if preset == store.HarnessUnifiedPresetQuick {
		r.batchID += "-again"
		return r.start(t, preset, dir)
	}
	req := r.request(preset, dir)
	_, err := r.orch.ReplayBatchRun(context.Background(), ReplayUnifiedRunRequest{
		ProjectID: r.projectID, BatchID: r.batchID, FromNodeID: r.nodeID, ResetDownstream: true, BaseRequest: &req,
	})
	require.NoError(t, err)
	return r.wait(t)
}

func (r *undoShopRun) undoTraces(t *testing.T) []store.HarnessBatchTrace {
	t.Helper()
	traces, err := r.st.ListHarnessBatchTraces(context.Background(), store.ListHarnessBatchTracesFilter{ProjectID: r.projectID, BatchID: r.batchID, StepKind: TraceStepNodeQuarantined})
	require.NoError(t, err)
	return traces
}

func payloadNames(t *testing.T, payload map[string]any, key string) []string {
	t.Helper()
	raw, ok := payload[key].([]any)
	require.True(t, ok, "payload %q is missing: %v", key, payload)
	out := make([]string, 0, len(raw))
	for _, v := range raw {
		out = append(out, v.(string))
	}
	return out
}

var bothPresets = []string{store.HarnessUnifiedPresetQuick, store.HarnessUnifiedPresetStandard}

// U6: the trace says which files were removed and which were put back.
func TestTaskUndo_TraceNamesTheFiles(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			run := runUndoShopTask(t, preset, dir, func() bool { return false }, func(InitialExecRequest) error {
				putFile(t, dir, "src/new.js", "new")
				putFile(t, dir, "src/price.js", "broken")
				dropPath(t, dir, "src/coupon.js")
				return nil
			})
			traces := run.undoTraces(t)
			require.Len(t, traces, 1)
			require.Equal(t, []string{"src/new.js"}, payloadNames(t, traces[0].Payload, "filesRemoved"))
			require.Equal(t, []string{"src/coupon.js", "src/price.js"}, payloadNames(t, traces[0].Payload, "filesPutBack"))
			require.Equal(t, []string{"src/coupon.js", "src/new.js", "src/price.js"}, payloadNames(t, traces[0].Payload, "rolledBackFiles"))
		})
	}
}

// C1: checks that failed in an earlier start do not count, the commands of today run.
func TestOwnerStart_RunsTheChecksAgainAfterTwoFailures(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			var commandIsRight atomic.Bool
			var checks atomic.Int32
			run := runUndoShopTaskWith(t, preset, dir, false, func() bool { checks.Add(1); return commandIsRight.Load() }, func(InitialExecRequest) error {
				putFile(t, dir, "src/new.js", "new")
				return nil
			})
			require.Equal(t, store.HarnessDAGNodeBlocked, run.node(t).Status)
			require.Positive(t, checks.Load())
			require.LessOrEqual(t, checks.Load(), int32(store.HarnessMaxLintAttempts), "the limit inside one run stays")

			commandIsRight.Store(true)
			checks.Store(0)
			run.startAgain(t, preset, dir)
			require.Positive(t, checks.Load(), "the checks must run with the commands set now")
			require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
		})
	}
}

// C2: after an undo the next start gives the task to the worker again.
func TestStartAfterUndo_GivesTheTaskToTheWorkerAgain(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			var accept atomic.Bool
			var turns atomic.Int32
			run := runUndoShopTask(t, preset, dir, accept.Load, func(InitialExecRequest) error {
				turns.Add(1)
				putFile(t, dir, "src/new.js", "new")
				return nil
			})
			require.EqualValues(t, 1, turns.Load())
			require.NoFileExists(t, filepath.Join(dir, "src", "new.js"))
			accept.Store(true)
			run.startAgain(t, preset, dir)
			require.EqualValues(t, 2, turns.Load())
			require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
			require.FileExists(t, filepath.Join(dir, "src", "new.js"))
		})
	}
}

// U8: a task that was blocked half-way and is started again goes back to its first starting point, not to the half-way one.
func TestRepeatedTask_KeepsItsFirstSnapshot(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		for _, ownerEdits := range []bool{false, true} {
			name := preset + "/folder untouched in between"
			if ownerEdits {
				name = preset + "/owner edits in between"
			}
			t.Run(name, func(t *testing.T) {
				t.Parallel()
				dir := newUndoShop(t, "false")
				before := readFolderFacts(t, dir)
				var stop atomic.Bool
				run := undoShopRun{}
				failInit := true
				run = runUndoShopTaskWith(t, preset, dir, false, func() bool { return false }, func(InitialExecRequest) error {
					putFile(t, dir, "src/price.js", "half-way")
					putFile(t, dir, "src/half.js", "half-way")
					if failInit {
						stop.Store(true)
						return os.ErrPermission
					}
					return nil
				})
				require.True(t, stop.Load())
				require.Equal(t, store.HarnessDAGNodeBlocked, run.node(t).Status)
				require.FileExists(t, filepath.Join(dir, "src", "half.js"), "a blocked task is not undone")

				if ownerEdits {
					putFile(t, dir, "src/price.js", "edited by the Owner")
				}
				failInit, run.quarantine = false, true
				run.startAgain(t, preset, dir)
				require.Equal(t, StudioDAGNodeStatusQuarantined, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
				after := readFolderFacts(t, dir)
				if ownerEdits {
					require.Equal(t, "edited by the Owner", after.files["src/price.js"], "the Owner's edit is an older file now")
					require.Equal(t, "half-way", after.files["src/half.js"])
					return
				}
				require.Equal(t, before.files, after.files)
			})
		}
	}
}

// E3 and E4: two tasks in one folder run after each other, the second one sees the first one's files, nothing is committed.
func TestTwoTasksInOneFolder_OneAfterTheOtherAndNothingCommitted(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			dir := newUndoShop(t, "false")
			before := readFolderFacts(t, dir)
			st := sqlitetest.MustOpen(t)
			pid := domain.ProjectID("proj-two")
			require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: dir, RegisteredAt: time.Now().UTC().Truncate(time.Second)}))
			require.NoError(t, st.SetProjectHarnessCommands(ctx, pid, "echo lint", "echo test"))
			_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{ProjectID: pid, PackID: packs.PackIDGeneric, WorkspaceMode: store.HarnessWorkspaceModeWorktree})
			require.NoError(t, err)
			base := strings.TrimSpace(strings.SplitN(before.head, "\n", 2)[1])
			a := createV2SessionWithGrant(t, st, pid, "Task A", "dev", dir, "src/a.js", base, false)
			b := createV2SessionWithGrant(t, st, pid, "Task B", "dev", dir, "src/b.js", base, false)

			var running, most atomic.Int32
			var second atomic.Bool
			coord := &Coordinator{
				Store: st, RetryBackoff: time.Millisecond,
				DefaultInitialExecFn: func(_ context.Context, req InitialExecRequest) error {
					now := running.Add(1)
					defer running.Add(-1)
					if now > most.Load() {
						most.Store(now)
					}
					mine, other := "src/a.js", "src/b.js"
					if req.SessionID == b.ID {
						mine, other = other, mine
					}
					if _, sErr := os.Stat(filepath.Join(dir, filepath.FromSlash(other))); sErr == nil {
						second.Store(true)
					}
					time.Sleep(1500 * time.Millisecond)
					return os.WriteFile(filepath.Join(dir, filepath.FromSlash(mine)), []byte("done by "+string(req.SessionID)), 0o644)
				},
				RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) {
					registerUndoShopReport(t, st, pid, a.ID, dir)
					registerUndoShopReport(t, st, pid, b.ID, dir)
					return LintTestResult{Passed: true}, nil
				},
				RunAntimockFn: func(context.Context, AntimockInput) (AntimockResult, error) { return AntimockResult{Passed: true}, nil },
				DefaultAutoQAFn: func(context.Context, QARequest) (QAResult, error) {
					return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
				},
			}
			orch, err := coord.NewStudioDAGOrchestrator()
			require.NoError(t, err)
			roles := testFourPolarRolesV2()
			req := UnifiedRunRequest{
				ProjectID: pid, BatchID: "batch-two", PackID: packs.PackIDGeneric, Preset: preset, RunMode: store.HarnessUnifiedRunModeUnattended,
				WorkspaceRoot: dir, MaxParallel: 2, Brief: "two tasks", FourPolarRoles: &roles, SessionIDs: []domain.SessionID{a.ID, b.ID},
				InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{
					{ID: "two-a", SessionID: a.ID, PhaseNo: 3, GuildID: "guild.app_code", Title: "A", TaskPrompt: "a", AllowedFilesScope: "src/a.js"},
					{ID: "two-b", SessionID: b.ID, PhaseNo: 3, GuildID: "guild.app_code", Title: "B", TaskPrompt: "b", AllowedFilesScope: "src/b.js"},
				},
				SpecQAFn: func(_ context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
					return SpecQAOutput{ContractID: "qc-two", NormalizedBrief: inv.Brief, AcceptanceCriteria: []store.HarnessAcceptanceCriterion{{ID: "AC-1", Title: "Works"}}}, nil
				},
				IntegratedUATFn: func(context.Context, IntegratedUATInvocation) (IntegratedUATOutput, error) {
					return IntegratedUATOutput{Passed: true, Summary: "ok"}, nil
				},
			}
			_, err = orch.StartUnifiedRun(ctx, req)
			require.NoError(t, err)
			waitCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
			defer cancel()
			state, err := orch.WaitUnifiedRun(waitCtx, "batch-two")
			require.NoError(t, err)
			require.Equal(t, store.HarnessUnifiedStatusCompleted, state.Status, "err=%s", state.ErrorMessage)
			require.EqualValues(t, 1, most.Load(), "two tasks were in the same folder at the same time")
			require.True(t, second.Load(), "the second task must start from what the first one left")

			after := readFolderFacts(t, dir)
			gone, wrong, left := diffFiles(before.files, after.files)
			require.Empty(t, gone)
			require.Empty(t, wrong)
			left = FilterIgnoredFiles(left, []string{"QA_Artifacts/**"})
			require.Equal(t, []string{"src/a.js", "src/b.js"}, left)
			require.Equal(t, before.head, after.head, "HEAD moved")
			require.Equal(t, before.refs, after.refs, "a branch moved")
			require.Equal(t, before.index, after.index, "the staging area changed")
		})
	}
}

// A review the Owner starts on the board after a run compares with the start of the session's last task: older files that
// were never added to Git are neither the task's work nor deleted.
func TestBoardStartAfterARun_LeavesOlderFilesOut(t *testing.T) {
	t.Parallel()
	for name, keepBase := range map[string]bool{"grant with a base": true, "grant without a base": false} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			boardStartAfterARun(t, keepBase)
		})
	}
}

func boardStartAfterARun(t *testing.T, keepBase bool) {
	ctx := context.Background()
	dir := newUndoShop(t, "false")
	putFile(t, dir, "notes/older.txt", "not committed, outside the scope\n")
	putFile(t, dir, "tests/older.test.js", "test('older', () => {})\n")
	run := newUndoShopRun(t, dir, func() bool { return true }, func(InitialExecRequest) error {
		putFile(t, dir, "src/new.js", "new")
		return nil
	})
	_, err := run.st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID: run.projectID, PackID: packs.PackIDGeneric, WorkspaceMode: store.HarnessWorkspaceModeWorktree,
	})
	require.NoError(t, err)
	if !keepBase {
		require.NoError(t, run.st.UpdateHarnessGrantBaseRevision(ctx, run.sessionID, ""))
	}
	run.start(t, store.HarnessUnifiedPresetQuick, dir)
	require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
	grant, err := run.st.GetHarnessGrant(ctx, run.sessionID)
	require.NoError(t, err)
	require.True(t, isTree(ctx, dir, grant.BaseRevision), "base=%s", grant.BaseRevision)

	putFile(t, dir, "src/new.js", "new, changed after the run")
	coord := run.orch.Coordinator
	var seen AntimockInput
	coord.RunAntimockFn = func(ctx context.Context, in AntimockInput) (AntimockResult, error) {
		seen = in
		return RunAntimockGate(ctx, in)
	}
	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{SessionID: run.sessionID})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus, "files=%v", snap.State.ViolatingFiles)
	require.Equal(t, grant.BaseRevision, seen.BaseRevision)

	putFile(t, dir, "notes/older.txt", "changed after the run\n")
	snap, err = coord.TriggerReview(ctx, TriggerReviewInput{SessionID: run.sessionID})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus, "a change outside the scope is still found")
}
