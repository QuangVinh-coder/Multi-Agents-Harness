package harnessloop

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const undoShopScope = "src/**, docs/**, assets/**, ArtSource/**"

func putFile(t *testing.T, dir, rel, body string) {
	t.Helper()
	full := filepath.Join(dir, filepath.FromSlash(rel))
	require.NoError(t, os.MkdirAll(filepath.Dir(full), 0o755))
	require.NoError(t, os.WriteFile(full, []byte(body), 0o644))
}

func dropPath(t *testing.T, dir, rel string) {
	t.Helper()
	require.NoError(t, os.RemoveAll(filepath.Join(dir, filepath.FromSlash(rel))))
}

func newUndoShop(t *testing.T, autocrlf string) string {
	t.Helper()
	dir := t.TempDir()
	runGit(t, dir, "init", "-b", "dev")
	runGit(t, dir, "config", "core.autocrlf", autocrlf)
	runGit(t, dir, "config", "user.email", "shop@example.invalid")
	runGit(t, dir, "config", "user.name", "Shop Test")
	for rel, body := range map[string]string{
		".gitignore": "*.settings.json\nArtSource/\ndata/\n", "README.md": "readme\n",
		"src/cart.js": "cart v1\n", "src/price.js": "price v1\n", "src/crlf.txt": "a\r\nb\r\n", "src/lf.txt": "a\nb\n", "src/empty.txt": "",
	} {
		putFile(t, dir, rel, body)
	}
	runGit(t, dir, "add", "-A")
	runGit(t, dir, "commit", "-m", "base")
	for rel, body := range map[string]string{
		"src/price.js": "price v2, not committed\n", "src/coupon.js": "coupon, not committed\n",
		"docs/ghi chú kho hàng.md": "ghi chú\n", "src/[id]/page.js": "page\n", "assets/logo.bin": "\x00\x01\xff\xfe logo",
		"ArtSource/kho.blend": "BLENDER original", "src/local.settings.json": `{"local":true}`, "data/dev.db": "SQLite",
		".env": "FAKE=1", "node_modules/x/i.js": "cache",
	} {
		putFile(t, dir, rel, body)
	}
	return dir
}

type undoCase struct {
	name string
	do   func(t *testing.T, dir string)
	// onlyByName are files the Harness knows by name only; ignored are files of a build cache.
	onlyByName, buildCache []string
}

func undoCases() []undoCase {
	commitAll := func(t *testing.T, dir string) {
		runGit(t, dir, "add", "-A")
		runGit(t, dir, "commit", "-m", "ai")
	}
	return []undoCase{
		{name: "ordinary work", do: func(t *testing.T, d string) {
			putFile(t, d, "src/price.js", "broken")
			putFile(t, d, "src/coupon.js", "broken")
			putFile(t, d, "src/new.js", "new")
			putFile(t, d, "src/deep/x/y.js", "new")
			dropPath(t, d, "src/cart.js")
			dropPath(t, d, "docs/ghi chú kho hàng.md")
			dropPath(t, d, "src/[id]")
			putFile(t, d, "assets/logo.bin", "x")
		}},
		{name: "overwrites an ignored file", do: func(t *testing.T, d string) {
			putFile(t, d, "ArtSource/kho.blend", "broken")
			putFile(t, d, "ArtSource/kho.blend1", "BLENDER original")
		}},
		{name: "deletes an ignored file", do: func(t *testing.T, d string) { dropPath(t, d, "ArtSource/kho.blend") }},
		{name: "shortens gitignore", do: func(t *testing.T, d string) {
			putFile(t, d, ".gitignore", "ArtSource/\n")
			putFile(t, d, "src/new.js", "new")
		}},
		{name: "deletes gitignore", do: func(t *testing.T, d string) {
			dropPath(t, d, ".gitignore")
			putFile(t, d, "src/new.js", "new")
		}},
		{name: "hides new files with gitignore", do: func(t *testing.T, d string) {
			putFile(t, d, ".gitignore", "*.settings.json\nArtSource/\ndata/\nsrc/hidden/\n")
			putFile(t, d, "src/hidden/a.js", "new")
		}},
		{name: "hides new files with info exclude", do: func(t *testing.T, d string) {
			putFile(t, d, ".git/info/exclude", "src/hidden/\n")
			putFile(t, d, "src/hidden/a.js", "new")
		}},
		{name: "stages everything", do: func(t *testing.T, d string) {
			putFile(t, d, "src/new.js", "new")
			putFile(t, d, "src/coupon.js", "broken")
			runGit(t, d, "add", "-A")
		}},
		{name: "takes files out of the index", do: func(t *testing.T, d string) {
			runGit(t, d, "rm", "-r", "-q", "--cached", "src")
			putFile(t, d, "src/new.js", "new")
		}},
		{name: "renames and changes capital letters", do: func(t *testing.T, d string) {
			require.NoError(t, os.Rename(filepath.Join(d, "src", "empty.txt"), filepath.Join(d, "src", "renamed.txt")))
			require.NoError(t, os.Rename(filepath.Join(d, "src", "price.js"), filepath.Join(d, "src", "Price.js")))
		}},
		{name: "folder where a file was", do: func(t *testing.T, d string) {
			dropPath(t, d, "src/coupon.js")
			putFile(t, d, "src/coupon.js/index.js", "new")
		}},
		{name: "file where a folder was", do: func(t *testing.T, d string) {
			dropPath(t, d, "src/[id]")
			putFile(t, d, "src/[id]", "new")
		}},
		{name: "commits its work", do: func(t *testing.T, d string) {
			putFile(t, d, "src/new.js", "new")
			putFile(t, d, "src/price.js", "broken")
			commitAll(t, d)
		}},
		{name: "write-protects its files", do: func(t *testing.T, d string) {
			putFile(t, d, "src/price.js", "broken")
			putFile(t, d, "src/new.js", "n")
			require.NoError(t, os.Chmod(filepath.Join(d, "src", "price.js"), 0o444))
			require.NoError(t, os.Chmod(filepath.Join(d, "src", "new.js"), 0o444))
		}},
		{name: "changes files known by name only", onlyByName: []string{".env", "data/dev.db"}, do: func(t *testing.T, d string) {
			putFile(t, d, ".env", "FAKE=22")
			putFile(t, d, "data/dev.db", "SQLite broken")
		}},
		{name: "fills a build cache", buildCache: []string{"node_modules/y/i.js"}, do: func(t *testing.T, d string) {
			putFile(t, d, "node_modules/y/i.js", "cache")
		}},
	}
}

// folderFacts is everything the contract compares: the bytes of every file, the staging area, HEAD and all branches.
type folderFacts struct {
	files             map[string]string
	index, head, refs string
}

func readFolderFacts(t *testing.T, dir string) folderFacts {
	t.Helper()
	facts := folderFacts{files: map[string]string{}}
	require.NoError(t, filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, path)
		if rel == ".git" {
			return filepath.SkipDir
		}
		if !d.IsDir() {
			body, rErr := os.ReadFile(path)
			if rErr != nil {
				return rErr
			}
			facts.files[filepath.ToSlash(rel)] = string(body)
		}
		return nil
	}))
	require.NotEmpty(t, facts.files)
	git := func(args ...string) string {
		out, err := runGitCommand(context.Background(), dir, args...)
		require.NoError(t, err)
		return string(out)
	}
	facts.index = git("ls-files", "-s", "-v", "-z")
	facts.head = git("symbolic-ref", "HEAD") + git("rev-parse", "HEAD")
	facts.refs = git("for-each-ref", "refs/heads")
	return facts
}

func diffFiles(before, after map[string]string) (gone, wrong, left []string) {
	for name, body := range before {
		if now, ok := after[name]; !ok {
			gone = append(gone, name)
		} else if now != body {
			wrong = append(wrong, name)
		}
	}
	for name := range after {
		if _, ok := before[name]; !ok {
			left = append(left, name)
		}
	}
	sort.Strings(gone)
	sort.Strings(wrong)
	sort.Strings(left)
	return gone, wrong, left
}

// registerUndoShopReport gives a passing Standard task the test report its guild must show.
func registerUndoShopReport(t *testing.T, st *store.Store, pid domain.ProjectID, sid domain.SessionID, dir string) {
	t.Helper()
	ctx := context.Background()
	review, err := st.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	if review.State.ActiveRunID == "" {
		return
	}
	pack, err := packs.ResolvePack("", packs.PackIDGeneric)
	require.NoError(t, err)
	art := writeTestReportArtifact(t, dir, string(sid))
	rev, _, err := ComputeWorktreeRevisionWithOptions(ctx, dir, ensureInPlaceLeaseIgnoreGlobs(store.HarnessWorkspaceModeInPlaceBranchLease, pack.Workspace.IgnoreGlobs))
	require.NoError(t, err)
	_, err = st.RegisterHarnessEvidenceArtifact(ctx, store.RegisterHarnessEvidenceArtifactInput{
		ProjectID: pid, SessionID: sid, RunID: review.State.ActiveRunID, GuildID: "07", Kind: art.Kind, Producer: art.Producer,
		FilePath: art.FilePath, SHA256: art.SHA256, VerifiedRevision: rev,
	})
	require.NoError(t, err)
}

type undoShopRun struct {
	st        *store.Store
	orch      *StudioDAGOrchestrator
	projectID domain.ProjectID
	batchID   string
	nodeID    string
	sessionID domain.SessionID
	state     UnifiedRunState
	// quarantine is the Owner's choice to undo a rejected task and go on.
	quarantine bool
}

// runUndoShopTask starts one task through the real StartUnifiedRun with a scripted AI. passes says whether the checks accept it.
func runUndoShopTask(t *testing.T, preset, dir string, passes func() bool, work func(req InitialExecRequest) error) undoShopRun {
	t.Helper()
	return runUndoShopTaskWith(t, preset, dir, true, passes, work)
}

func runUndoShopTaskWith(t *testing.T, preset, dir string, quarantine bool, passes func() bool, work func(req InitialExecRequest) error) undoShopRun {
	t.Helper()
	run := newUndoShopRun(t, dir, passes, work)
	run.quarantine = quarantine
	run.state = run.start(t, preset, dir)
	return *run
}

// newUndoShopRun readies store, session and scripted AI, but starts nothing.
func newUndoShopRun(t *testing.T, dir string, passes func() bool, work func(req InitialExecRequest) error) *undoShopRun {
	t.Helper()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	now := time.Now().UTC().Truncate(time.Second)
	run := &undoShopRun{st: st, projectID: "proj-undo", batchID: "batch-undo-1", quarantine: true}
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(run.projectID), Path: dir, RegisteredAt: now}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, run.projectID, "echo lint", "echo test"))
	_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID: run.projectID, PackID: packs.PackIDGeneric, WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
	})
	require.NoError(t, err)
	base, err := runGitCommand(ctx, dir, "rev-parse", "HEAD")
	require.NoError(t, err)
	sess := createV2SessionWithGrant(t, st, run.projectID, "Undo task", "dev", dir, undoShopScope, strings.TrimSpace(string(base)), false)
	run.sessionID = sess.ID

	coord := &Coordinator{
		Store: st, RetryBackoff: time.Millisecond,
		DefaultInitialExecFn: func(_ context.Context, req InitialExecRequest) error { return work(req) },
		DefaultAutoFixFn:     func(context.Context, FixRequest) error { return nil },
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) {
			if passes() {
				registerUndoShopReport(t, st, run.projectID, run.sessionID, dir)
				return LintTestResult{Passed: true}, nil
			}
			return LintTestResult{Passed: false, Output: "scripted check failure", Digest: "scripted"}, nil
		},
		RunAntimockFn: func(context.Context, AntimockInput) (AntimockResult, error) { return AntimockResult{Passed: true}, nil },
		DefaultAutoQAFn: func(context.Context, QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}
	run.orch, err = coord.NewStudioDAGOrchestrator()
	require.NoError(t, err)
	return run
}

func (r *undoShopRun) start(t *testing.T, preset, dir string) UnifiedRunState {
	t.Helper()
	_, err := r.orch.StartUnifiedRun(context.Background(), r.request(preset, dir))
	require.NoError(t, err)
	return r.wait(t)
}

func (r *undoShopRun) request(preset, dir string) UnifiedRunRequest {
	req := UnifiedRunRequest{
		ProjectID: r.projectID, BatchID: r.batchID, PackID: packs.PackIDGeneric, Preset: preset,
		RunMode: store.HarnessUnifiedRunModeUnattended, WorkspaceRoot: dir, QuarantineOnStuck: r.quarantine, Brief: "undo cases",
	}
	if preset == store.HarnessUnifiedPresetQuick {
		req.SessionIDs = []domain.SessionID{r.sessionID}
	} else {
		roles := testFourPolarRolesV2()
		req.FourPolarRoles = &roles
		req.InitialNodes = []store.UpsertHarnessProductionDAGNodeInput{{
			ID: r.batchID + "-n1", SessionID: r.sessionID, PhaseNo: 3, GuildID: "07",
			Title: "Scripted task", TaskPrompt: "work", AllowedFilesScope: undoShopScope,
		}}
		req.SpecQAFn = func(_ context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
			return SpecQAOutput{ContractID: "qc-" + r.batchID, NormalizedBrief: inv.Brief, AcceptanceCriteria: []store.HarnessAcceptanceCriterion{{ID: "AC-1", Title: "Works"}}}, nil
		}
		req.IntegratedUATFn = func(context.Context, IntegratedUATInvocation) (IntegratedUATOutput, error) {
			return IntegratedUATOutput{Passed: true, Summary: "ok"}, nil
		}
	}
	return req
}

func (r *undoShopRun) wait(t *testing.T) UnifiedRunState {
	t.Helper()
	ctx := context.Background()
	waitCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	state, err := r.orch.WaitUnifiedRun(waitCtx, r.batchID)
	require.NoError(t, err)
	r.nodeID = r.node(t).ID
	return state
}

func (r *undoShopRun) node(t *testing.T) store.HarnessProductionDAGNode {
	t.Helper()
	snap, err := r.st.GetHarnessProductionDAGSnapshot(context.Background(), r.projectID, r.batchID)
	require.NoError(t, err)
	for _, n := range snap.Nodes {
		if n.PhaseNo == store.HarnessDAGPhaseNoSpecialistExec && n.SessionID == r.sessionID {
			return n
		}
	}
	t.Fatalf("no Phase 3 node for session %s in batch %s", r.sessionID, r.batchID)
	return store.HarnessProductionDAGNode{}
}

// TestTaskUndo_EveryCaseInEveryPreset runs the 16 cases with autocrlf on and off through Quick and Standard: 64 results.
func TestTaskUndo_EveryCaseInEveryPreset(t *testing.T) {
	t.Parallel()
	count := 0
	for _, preset := range []string{store.HarnessUnifiedPresetQuick, store.HarnessUnifiedPresetStandard} {
		for _, autocrlf := range []string{"false", "true"} {
			for _, tc := range undoCases() {
				count++
				t.Run(preset+"/autocrlf="+autocrlf+"/"+tc.name, func(t *testing.T) {
					t.Parallel()
					dir := newUndoShop(t, autocrlf)
					before := readFolderFacts(t, dir)
					var byAI folderFacts
					turns := 0
					run := runUndoShopTask(t, preset, dir, func() bool { return false }, func(InitialExecRequest) error {
						turns++
						tc.do(t, dir)
						byAI = readFolderFacts(t, dir)
						return nil
					})
					require.Equal(t, 1, turns)
					node := run.node(t)
					require.Equal(t, StudioDAGNodeStatusQuarantined, node.Status, "reason=%s", node.BlockReason)

					after := readFolderFacts(t, dir)
					gone, wrong, left := diffFiles(before.files, after.files)
					require.Empty(t, gone, "older files lost")
					require.ElementsMatch(t, tc.onlyByName, wrong, "older files with other bytes")
					require.ElementsMatch(t, tc.buildCache, left, "files of the task left behind")
					require.Equal(t, before.index, after.index, "staging area")
					require.Equal(t, byAI.head, after.head, "the undo must not move HEAD")
					require.Equal(t, byAI.refs, after.refs, "the undo must not move a branch")
					if tc.name != "commits its work" {
						require.Equal(t, before.head, after.head)
						require.Equal(t, before.refs, after.refs)
					}

					// Restore: what the AI had left is back, and nothing but files changes.
					report, err := run.orch.runner().RestoreTask(context.Background(), run.projectID, run.batchID, run.nodeID)
					if tc.onlyByName != nil || tc.buildCache != nil {
						require.ErrorIs(t, err, ErrTaskNotUndone, "the undo had nothing to take away")
					} else {
						require.NoError(t, err)
						require.NotEmpty(t, append(report.PutBack, report.Removed...))
					}
					restored := readFolderFacts(t, dir)
					delete(byAI.files, HarnessLeaseRelPath) // there only while a task runs
					require.Equal(t, byAI.files, restored.files, "not what the AI had left")
					require.Equal(t, after.index, restored.index, "staging area")
					require.Equal(t, after.head+after.refs, restored.head+restored.refs)
				})
			}
		}
	}
	require.Equal(t, 64, count)
}
