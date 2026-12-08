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

func runGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, "git %v failed: %s", args, string(out))
	return string(out)
}
