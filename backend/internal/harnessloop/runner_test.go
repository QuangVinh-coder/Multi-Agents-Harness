package harnessloop

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestComputeWorktreeRevision_CleanAndDirtyStability(t *testing.T) {
	ctx := context.Background()
	repoDir := t.TempDir()

	runGit(t, repoDir, "init")
	runGit(t, repoDir, "config", "user.email", "test@example.com")
	runGit(t, repoDir, "config", "user.name", "Test User")

	mainFile := filepath.Join(repoDir, "main.txt")
	require.NoError(t, os.WriteFile(mainFile, []byte("hello\n"), 0o644))
	runGit(t, repoDir, "add", "main.txt")
	runGit(t, repoDir, "commit", "-m", "init")

	headSHA := strings.TrimSpace(runGit(t, repoDir, "rev-parse", "HEAD"))

	revClean, dirty, err := ComputeWorktreeRevision(ctx, repoDir)
	require.NoError(t, err)
	require.False(t, dirty)
	require.Equal(t, headSHA, revClean)

	// Dirty tracked file: deterministic snap:<16hex>
	require.NoError(t, os.WriteFile(mainFile, []byte("hello modified\n"), 0o644))
	revDirty1, dirty, err := ComputeWorktreeRevision(ctx, repoDir)
	require.NoError(t, err)
	require.True(t, dirty)
	require.True(t, strings.HasPrefix(revDirty1, "snap:"))
	require.Len(t, revDirty1, len("snap:")+16)

	revDirty2, dirty, err := ComputeWorktreeRevision(ctx, repoDir)
	require.NoError(t, err)
	require.True(t, dirty)
	require.Equal(t, revDirty1, revDirty2)

	// Adding an untracked file changes the snapshot hash deterministically.
	untrackedFile := filepath.Join(repoDir, "untracked.txt")
	require.NoError(t, os.WriteFile(untrackedFile, []byte("v1\n"), 0o644))
	revUntracked1, dirty, err := ComputeWorktreeRevision(ctx, repoDir)
	require.NoError(t, err)
	require.True(t, dirty)
	require.NotEqual(t, revDirty1, revUntracked1)

	revUntracked2, dirty, err := ComputeWorktreeRevision(ctx, repoDir)
	require.NoError(t, err)
	require.True(t, dirty)
	require.Equal(t, revUntracked1, revUntracked2)

	// Changing untracked file content changes the snapshot hash.
	require.NoError(t, os.WriteFile(untrackedFile, []byte("v2\n"), 0o644))
	revUntracked3, dirty, err := ComputeWorktreeRevision(ctx, repoDir)
	require.NoError(t, err)
	require.True(t, dirty)
	require.NotEqual(t, revUntracked1, revUntracked3)

	// Restoring clean state returns HEAD SHA again.
	require.NoError(t, os.Remove(untrackedFile))
	runGit(t, repoDir, "checkout", "--", "main.txt")
	revRestored, dirty, err := ComputeWorktreeRevision(ctx, repoDir)
	require.NoError(t, err)
	require.False(t, dirty)
	require.Equal(t, headSHA, revRestored)
}

func TestComputeWorktreeRevision_TempIndexPreservesRealIndexAndIgnoresGitignored(t *testing.T) {
	ctx := context.Background()
	repoDir := t.TempDir()

	runGit(t, repoDir, "init")
	runGit(t, repoDir, "config", "user.email", "test@example.com")
	runGit(t, repoDir, "config", "user.name", "Test User")

	require.NoError(t, os.WriteFile(filepath.Join(repoDir, ".gitignore"), []byte("*.ignored\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(repoDir, "main.txt"), []byte("base\n"), 0o644))
	runGit(t, repoDir, "add", ".gitignore", "main.txt")
	runGit(t, repoDir, "commit", "-m", "init")
	headSHA := strings.TrimSpace(runGit(t, repoDir, "rev-parse", "HEAD"))

	// Ignored file alone must keep the worktree clean.
	require.NoError(t, os.WriteFile(filepath.Join(repoDir, "noise.ignored"), []byte("ignore me\n"), 0o644))
	revIgnoredOnly, dirty, err := ComputeWorktreeRevision(ctx, repoDir)
	require.NoError(t, err)
	require.False(t, dirty)
	require.Equal(t, headSHA, revIgnoredOnly)

	// Stage a file in the real index, then leave another unstaged file modified.
	require.NoError(t, os.WriteFile(filepath.Join(repoDir, "staged.txt"), []byte("staged-v1\n"), 0o644))
	runGit(t, repoDir, "add", "staged.txt")
	require.NoError(t, os.WriteFile(filepath.Join(repoDir, "main.txt"), []byte("unstaged-v1\n"), 0o644))

	cachedBefore := strings.TrimSpace(runGit(t, repoDir, "diff", "--cached", "--name-only"))
	require.Equal(t, "staged.txt", cachedBefore)

	wtSnap, err := captureWorktreeSnapshot(ctx, repoDir)
	require.NoError(t, err)
	require.True(t, wtSnap.Dirty)
	require.Equal(t, computeCanonicalSnapRevision(wtSnap.HeadSHA, wtSnap.TreeSHA), wtSnap.Revision)

	rev, dirty, err := ComputeWorktreeRevision(ctx, repoDir)
	require.NoError(t, err)
	require.True(t, dirty)
	require.Equal(t, wtSnap.Revision, rev)

	// Real .git/index must remain untouched (main.txt must NOT become staged).
	cachedAfter := strings.TrimSpace(runGit(t, repoDir, "diff", "--cached", "--name-only"))
	require.Equal(t, "staged.txt", cachedAfter)

	// Changing ignored file content must not change the canonical snapshot.
	require.NoError(t, os.WriteFile(filepath.Join(repoDir, "noise.ignored"), []byte("different ignored\n"), 0o644))
	rev2, dirty, err := ComputeWorktreeRevision(ctx, repoDir)
	require.NoError(t, err)
	require.True(t, dirty)
	require.Equal(t, rev, rev2)
}

func TestCheckAllowed_EnforceTreeDiffScope(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	runGit(t, dir, "init")
	runGit(t, dir, "config", "user.email", "diff@example.com")
	runGit(t, dir, "config", "user.name", "Diff Test")

	require.NoError(t, os.MkdirAll(filepath.Join(dir, "allowed"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "forbidden"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "allowed", "a.txt"), []byte("a\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "allowed", "del.txt"), []byte("del\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "forbidden", "old.txt"), []byte("old\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "base")
	baseSHA := strings.TrimSpace(runGit(t, dir, "rev-parse", "HEAD"))

	// 1. Modify + delete + untracked inside allowed/ -> PASS
	require.NoError(t, os.WriteFile(filepath.Join(dir, "allowed", "a.txt"), []byte("a-mod\n"), 0o644))
	require.NoError(t, os.Remove(filepath.Join(dir, "allowed", "del.txt")))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "allowed", "new.txt"), []byte("new\n"), 0o644))

	snap1, err := captureWorktreeSnapshot(ctx, dir)
	require.NoError(t, err)
	res, err := EnforceTreeDiffScope(ctx, dir, baseSHA, snap1.TreeSHA, "allowed")
	require.NoError(t, err)
	require.Empty(t, res.ViolatingFiles)
	require.ElementsMatch(t, []string{"allowed/a.txt", "allowed/del.txt", "allowed/new.txt"}, res.ChangedFiles)

	// 2. Rename from forbidden/old.txt -> allowed/moved.txt must violate scope on old path.
	require.NoError(t, os.WriteFile(filepath.Join(dir, "allowed", "moved.txt"), []byte("old\n"), 0o644))
	require.NoError(t, os.Remove(filepath.Join(dir, "forbidden", "old.txt")))

	snap2, err := captureWorktreeSnapshot(ctx, dir)
	require.NoError(t, err)
	res, err = EnforceTreeDiffScope(ctx, dir, baseSHA, snap2.TreeSHA, "allowed")
	require.ErrorIs(t, err, ErrScopeViolation)
	require.Equal(t, []string{"forbidden/old.txt"}, res.ViolatingFiles)

	// 3. READ_ONLY scope forbids any tree diff.
	res, err = EnforceTreeDiffScope(ctx, dir, baseSHA, snap1.TreeSHA, "READ_ONLY")
	require.ErrorIs(t, err, ErrScopeViolation)
	require.ElementsMatch(t, []string{"allowed/a.txt", "allowed/del.txt", "allowed/new.txt"}, res.ViolatingFiles)
}

func TestRunLintTest_PassAndFail(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	var startedPIDs []int
	res, err := RunLintTest(ctx, dir, "echo lint-ok", "echo test-ok", 10*time.Second, func(pid int) {
		startedPIDs = append(startedPIDs, pid)
	})
	require.NoError(t, err)
	require.True(t, res.Passed)
	require.False(t, res.TimedOut)
	require.False(t, res.Killed)
	require.Contains(t, res.Output, "lint-ok")
	require.Contains(t, res.Output, "test-ok")
	require.Len(t, startedPIDs, 2)
	for _, pid := range startedPIDs {
		require.Greater(t, pid, 0)
	}

	// Failing lint should stop before running testCmd.
	marker := filepath.Join(dir, "test_ran.txt")
	var failLintCmd, touchTestCmd string
	if runtime.GOOS == "windows" {
		failLintCmd = "echo lint-failed && exit /B 1"
		touchTestCmd = "echo ran > \"" + marker + "\""
	} else {
		failLintCmd = "echo lint-failed && exit 1"
		touchTestCmd = "touch \"" + marker + "\""
	}

	failRes, err := RunLintTest(ctx, dir, failLintCmd, touchTestCmd, 10*time.Second, nil)
	require.NoError(t, err)
	require.False(t, failRes.Passed)
	require.False(t, failRes.TimedOut)
	require.False(t, failRes.Killed)
	require.Contains(t, failRes.Output, "lint-failed")
	require.Len(t, failRes.Digest, 64)
	_, statErr := os.Stat(marker)
	require.ErrorIs(t, statErr, os.ErrNotExist)
}

func TestHelperHangProcess(t *testing.T) {
	mode := os.Getenv("HARNESSLOOP_HELPER_MODE")
	if mode == "" {
		return
	}
	switch mode {
	case "parent":
		exe, err := os.Executable()
		if err != nil {
			os.Exit(2)
		}
		_ = os.Setenv("HARNESSLOOP_HELPER_MODE", "child")
		cmd := exec.Command(exe, "-test.run=TestHelperHangProcess")
		if err := cmd.Start(); err != nil {
			os.Exit(3)
		}
		time.Sleep(30 * time.Second)
	case "child":
		pidFile := os.Getenv("HARNESSLOOP_CHILD_PID_FILE")
		if pidFile != "" {
			_ = os.WriteFile(pidFile, []byte(strconv.Itoa(os.Getpid())), 0o644)
		}
		time.Sleep(30 * time.Second)
	}
}

func TestRunLintTest_TimeoutKillsProcessTree(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	childPIDFile := filepath.Join(dir, "child.pid")

	exe, err := os.Executable()
	require.NoError(t, err)

	t.Setenv("HARNESSLOOP_HELPER_MODE", "parent")
	t.Setenv("HARNESSLOOP_CHILD_PID_FILE", childPIDFile)

	hangCmd := exe + " -test.run=TestHelperHangProcess"
	timeout := 500 * time.Millisecond

	var parentPID int
	start := time.Now()
	res, err := RunLintTest(ctx, dir, "", hangCmd, timeout, func(pid int) {
		parentPID = pid
	})
	elapsed := time.Since(start)

	require.NoError(t, err)
	require.False(t, res.Passed, "output=%s", res.Output)
	require.True(t, res.TimedOut, "output=%s", res.Output)
	require.True(t, res.Killed)
	require.Greater(t, parentPID, 0)
	require.Less(t, elapsed, timeout+2*time.Second, "RunLintTest must finish within timeout + 2s")
	require.False(t, IsProcessAlive(parentPID), "parent process must be dead after timeout")

	data, readErr := os.ReadFile(childPIDFile)
	require.NoError(t, readErr, "grandchild process must have started and written its PID")
	childPID, convErr := strconv.Atoi(strings.TrimSpace(string(data)))
	require.NoError(t, convErr)
	require.Greater(t, childPID, 0)
	require.False(t, IsProcessAlive(childPID), "grandchild process must be dead after timeout")
}

func TestIsProcessAliveAndKillProcessTree(t *testing.T) {
	require.False(t, IsProcessAlive(0))
	require.False(t, IsProcessAlive(-1))
	require.NoError(t, KillProcessTree(0))

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		cmd = exec.Command("powershell", "-NoProfile", "-Command", "Start-Sleep -Seconds 30")
	} else {
		cmd = exec.Command("sleep", "30")
	}
	require.NoError(t, cmd.Start())
	pid := cmd.Process.Pid
	t.Cleanup(func() {
		_ = KillProcessTree(pid)
		_ = cmd.Wait()
	})

	require.True(t, IsProcessAlive(pid))
	require.NoError(t, KillProcessTree(pid))
	_ = cmd.Wait()
	require.False(t, IsProcessAlive(pid))
}

func TestSplitCommandArgs_PreservesQuotedArguments(t *testing.T) {
	args, ok := splitCommandArgs(`node -e "console.log('lint ok')"`)
	require.True(t, ok)
	require.Equal(t, []string{"node", "-e", "console.log('lint ok')"}, args)

	args, ok = splitCommandArgs(`python -c 'print("hello world")'`)
	require.True(t, ok)
	require.Equal(t, []string{"python", "-c", `print("hello world")`}, args)

	_, ok = splitCommandArgs(`node -e "unterminated`)
	require.False(t, ok)
}

func TestComputeWorktreeRevisionAndWatcher_IgnoreGlobsPreventsFalseStale(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	runGit(t, dir, "init")
	runGit(t, dir, "config", "user.email", "studio@example.com")
	runGit(t, dir, "config", "user.name", "Studio Test")

	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Assets", "Scripts"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assets", "Scripts", "Hero.cs"), []byte("v1\n"), 0o644))
	// Commit a tracked .csproj to prove even tracked ignored files don't trigger false dirty/STALE!
	require.NoError(t, os.WriteFile(filepath.Join(dir, "GameProject3D.csproj"), []byte("<Project>v1</Project>\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "init")
	headSHA := strings.TrimSpace(runGit(t, dir, "rev-parse", "HEAD"))

	ignoreGlobs := DefaultUnity3DStudioIgnoreGlobs()

	// Modify tracked .csproj + create untracked Library/**, Temp/**, Logs/**, QA_Artifacts/**, *.blend1.
	require.NoError(t, os.WriteFile(filepath.Join(dir, "GameProject3D.csproj"), []byte("<Project>v2-unity-regen</Project>\n"), 0o644))
	for _, rel := range []string{
		"Library/AntigravityBridgeV2/harness_lease.json",
		"Temp/UnityLockfile",
		"Logs/Editor.log",
		"Obj/Debug/build.cache",
		"UserSettings/Layouts/default.dwlt",
		"GameProject3D.sln",
		"ArtSource/Staging/hero [v1].blend1",
		"QA_Artifacts/contact_sheet_6view.png",
	} {
		full := filepath.Join(dir, filepath.FromSlash(rel))
		require.NoError(t, os.MkdirAll(filepath.Dir(full), 0o755))
		require.NoError(t, os.WriteFile(full, []byte("transient-noise"), 0o644))
	}

	// With ignoreGlobs, revision stays cleanly at HEAD!
	rev, dirty, err := ComputeWorktreeRevisionWithOptions(ctx, dir, ignoreGlobs)
	require.NoError(t, err)
	require.False(t, dirty)
	require.Equal(t, headSHA, rev)

	// Modifying a real source file changes revision to snap:<hex>, and further QA_Artifacts writes keep snap:<hex> stable.
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assets", "Scripts", "Hero.cs"), []byte("v2\n"), 0o644))
	revDirty1, dirty, err := ComputeWorktreeRevisionWithOptions(ctx, dir, ignoreGlobs)
	require.NoError(t, err)
	require.True(t, dirty)
	require.True(t, strings.HasPrefix(revDirty1, "snap:"))

	watchCtx, cancelWatch := context.WithCancel(ctx)
	defer cancelWatch()
	staleCh := make(chan string, 1)
	go WatchSessionWorktreeWithOptions(watchCtx, dir, revDirty1, 25*time.Millisecond, ignoreGlobs, func(newRev string) {
		staleCh <- newRev
	})

	// Writing new QA screenshots during QA must NOT trigger onStale!
	require.NoError(t, os.WriteFile(filepath.Join(dir, "QA_Artifacts", "playmode_01.png"), []byte("shot-1"), 0o644))
	time.Sleep(90 * time.Millisecond)
	select {
	case unexpected := <-staleCh:
		t.Fatalf("ignored QA_Artifacts write triggered false STALE: %s", unexpected)
	default:
	}

	// Writing a real non-ignored file MUST trigger onStale!
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assets", "Scripts", "Hero.cs"), []byte("v3-real-drift\n"), 0o644))
	select {
	case driftedRev := <-staleCh:
		require.NotEqual(t, revDirty1, driftedRev)
	case <-time.After(2 * time.Second):
		t.Fatal("expected WatchSessionWorktreeWithOptions to detect real source drift")
	}
}

func runGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, "git %v failed: %s", args, string(out))
	return string(out)
}
