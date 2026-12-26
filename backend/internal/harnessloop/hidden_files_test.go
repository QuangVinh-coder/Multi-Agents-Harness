package harnessloop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/appfiles"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const unityProjectID = domain.ProjectID("unity-shop")

func writeInFolder(test *testing.T, folder, name, content string) {
	test.Helper()
	path := filepath.Join(folder, filepath.FromSlash(name))
	if createError := os.MkdirAll(filepath.Dir(path), 0o755); createError != nil {
		test.Fatal(createError)
	}
	if writeError := os.WriteFile(path, []byte(content), 0o644); writeError != nil {
		test.Fatal(writeError)
	}
}

// newUnityShop makes a Unity project on a work branch, whose .gitignore does not know the files of the app.
func newUnityShop(test *testing.T) (string, *store.Store) {
	test.Helper()
	requestContext, folder, data := context.Background(), test.TempDir(), sqlitetest.MustOpen(test)
	runGit(test, folder, "init", "-b", "work")
	runGit(test, folder, "config", "user.email", "shop@example.test")
	runGit(test, folder, "config", "user.name", "Shop")
	writeInFolder(test, folder, ".gitignore", "Temp/\n")
	writeInFolder(test, folder, "Assets/Cart.cs", "class Cart {}\n")
	runGit(test, folder, "add", "-A")
	runGit(test, folder, "commit", "-m", "start")
	if saveError := data.UpsertProject(requestContext, domain.ProjectRecord{ID: string(unityProjectID), Path: folder, RegisteredAt: time.Now().UTC()}); saveError != nil {
		test.Fatal(saveError)
	}
	_, policyError := data.UpsertHarnessProjectPolicy(requestContext, store.UpsertHarnessProjectPolicyInput{
		ProjectID: unityProjectID, AutonomyMode: store.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease, VerificationProfile: store.HarnessVerificationProfileUnity3DStudio,
	})
	if policyError != nil {
		test.Fatal(policyError)
	}
	return folder, data
}

// The user sees only work in "git status", never a file that the app needs for itself.
func TestHiddenFiles_LeaseFileAndExperienceCardDoNotShowInGitStatus(test *testing.T) {
	requestContext := context.Background()
	folder, data := newUnityShop(test)
	lease, leaseError := (&WorkspaceLeaseManager{Store: data}).Acquire(requestContext, AcquireWorkspaceLeaseRequest{
		ProjectID: unityProjectID, SessionID: "shop-1", RunID: "run-1", WorkspaceRoot: folder, TTL: time.Minute,
	})
	if leaseError != nil {
		test.Fatal(leaseError)
	}
	_, distillError := (&ExperienceEngine{Store: data}).DistillBatchDefects(requestContext, DistillBatchDefectsRequest{
		ProjectID: unityProjectID, BatchID: "batch-1", WorkspaceRoot: folder,
		Defects: []ResolvedDefectInput{{GuildID: store.HarnessGuildVFXRendering, SourceSessionID: "shop-1", Finding: store.HarnessReviewFinding{
			ID: "AC-1", GuildID: store.HarnessGuildVFXRendering, Severity: "CRITICAL", Title: "pink material", Description: "shader missing", Suggestion: "import the shader",
		}}},
	})
	if distillError != nil {
		test.Fatal(distillError)
	}
	for _, file := range []string{lease.LeaseFilePath, filepath.Join(folder, ".harness", "experience", store.HarnessGuildVFXRendering+".md")} {
		if _, statError := os.Stat(file); statError != nil {
			test.Fatalf("this sample proves nothing, the app did not write its file: %v", statError)
		}
	}
	if status := strings.TrimSpace(runGit(test, folder, "status", "--porcelain", "-uall")); status != "" {
		test.Errorf("git status shows files of the app:\n%s", status)
	}
	if releaseError := lease.Release(requestContext); releaseError != nil {
		test.Fatal(releaseError)
	}
	if status := strings.TrimSpace(runGit(test, folder, "status", "--porcelain", "-uall")); status != "" {
		test.Errorf("after the lease git status shows files of the app:\n%s", status)
	}
	ignoreList, readError := os.ReadFile(filepath.Join(folder, ".gitignore"))
	if readError != nil || string(ignoreList) != "Temp/\n" {
		test.Errorf("the .gitignore of the project is now %q, %v", ignoreList, readError)
	}
}

// Hiding a file from the user must not hide it from the checks of a task: the scope check, the revision that a review is bound
// to, and the snapshot that an undo needs.
func TestHiddenFiles_TheChecksOfATaskStillSeeThem(test *testing.T) {
	requestContext := context.Background()
	folder, _ := newUnityShop(test)
	base := strings.TrimSpace(runGit(test, folder, "rev-parse", "HEAD"))
	if hideError := appfiles.HideHookSettings(requestContext, folder); hideError != nil {
		test.Fatal(hideError)
	}
	revisionBefore, _, revisionError := ComputeWorktreeRevision(requestContext, folder)
	if revisionError != nil {
		test.Fatal(revisionError)
	}
	const settings = ".agents/hooks.json"
	writeInFolder(test, folder, settings, `{"hooks":{}}`) // a worker switches its own write check off
	if status := strings.TrimSpace(runGit(test, folder, "status", "--porcelain", "-uall")); status != "" {
		test.Fatalf("this sample proves nothing, git status shows %q", status)
	}

	scope, scopeError := EnforceWorktreeDiffScope(requestContext, folder, base, "Assets/**")
	if !errors.Is(scopeError, ErrScopeViolation) || !slices.Equal(scope.ViolatingFiles, []string{settings}) {
		test.Errorf("the scope check answers %v with the files %v", scopeError, scope.ViolatingFiles)
	}
	revisionAfter, _, revisionError := ComputeWorktreeRevision(requestContext, folder)
	if revisionError != nil {
		test.Fatal(revisionError)
	}
	if revisionAfter == revisionBefore {
		test.Error("the revision of the folder stays the same")
	}
	snapshot, captureError := captureWorktreeSnapshotWithOptions(requestContext, folder, nil)
	if captureError != nil {
		test.Fatal(captureError)
	}
	if files := runGit(test, folder, "ls-tree", "-r", "--name-only", snapshot.TreeSHA); !strings.Contains(files, settings) {
		test.Errorf("the snapshot holds only\n%s", files)
	}
	if staged := strings.TrimSpace(runGit(test, folder, "diff", "--cached", "--name-only")); staged != "" {
		test.Errorf("the checks changed the staging area of the user: %s", staged)
	}
}
