package harnessloop

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestEnforceWorktreeDiffScope_StagedUnstagedUntrackedDeletedAndRename(t *testing.T) {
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
	baseSHA := string(filepath.Clean(runGit(t, dir, "rev-parse", "HEAD")))
	_ = baseSHA
	headBytes, err := runGitCommand(ctx, dir, "rev-parse", "HEAD")
	require.NoError(t, err)
	baseRev := string(headBytes[:40])

	// 1. Unstaged modify + deleted + untracked inside allowed/ -> PASS
	require.NoError(t, os.WriteFile(filepath.Join(dir, "allowed", "a.txt"), []byte("a-mod\n"), 0o644))
	require.NoError(t, os.Remove(filepath.Join(dir, "allowed", "del.txt")))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "allowed", "new.txt"), []byte("new\n"), 0o644))

	res, err := EnforceWorktreeDiffScope(ctx, dir, baseRev, "allowed")
	require.NoError(t, err)
	require.Empty(t, res.ViolatingFiles)
	require.ElementsMatch(t, []string{"allowed/a.txt", "allowed/del.txt", "allowed/new.txt"}, res.ChangedFiles)

	// 2. Rename from forbidden/old.txt -> allowed/moved.txt MUST fail because old path is outside AllowedFiles!
	runGit(t, dir, "mv", "forbidden/old.txt", "allowed/moved.txt")
	res, err = EnforceWorktreeDiffScope(ctx, dir, baseRev, "allowed")
	require.ErrorIs(t, err, ErrScopeViolation)
	require.Equal(t, []string{"forbidden/old.txt"}, res.ViolatingFiles)

	// 3. Rename from allowed/moved.txt -> forbidden/moved_back.txt (staged) MUST fail because new path is outside AllowedFiles!
	runGit(t, dir, "reset", "--hard", baseRev)
	runGit(t, dir, "mv", "allowed/a.txt", "forbidden/moved_out.txt")
	res, err = EnforceWorktreeDiffScope(ctx, dir, baseRev, "allowed")
	require.ErrorIs(t, err, ErrScopeViolation)
	require.Equal(t, []string{"forbidden/moved_out.txt"}, res.ViolatingFiles)
}

func TestVerifyWorktreeRevision_MissingWorktree(t *testing.T) {
	ctx := context.Background()

	_, _, err := VerifyWorktreeRevision(ctx, "   ", "abc")
	require.ErrorIs(t, err, ErrWorktreeMissing)

	missingDir := filepath.Join(t.TempDir(), "does-not-exist")
	_, _, err = VerifyWorktreeRevision(ctx, missingDir, "abc")
	require.ErrorIs(t, err, ErrWorktreeMissing)

	notADir := filepath.Join(t.TempDir(), "file.txt")
	require.NoError(t, os.WriteFile(notADir, []byte("x"), 0o644))
	_, _, err = VerifyWorktreeRevision(ctx, notADir, "abc")
	require.ErrorIs(t, err, ErrWorktreeMissing)
}

func TestVerifyWorktreeRevision_GitError(t *testing.T) {
	ctx := context.Background()
	nonGitDir := t.TempDir()

	_, _, err := VerifyWorktreeRevision(ctx, nonGitDir, "abc")
	require.Error(t, err)
	require.NotErrorIs(t, err, ErrWorktreeMissing)
}

func TestVerifyWorktreeRevision_DriftedAndMatch(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	runGit(t, dir, "init")
	runGit(t, dir, "config", "user.email", "rev@example.com")
	runGit(t, dir, "config", "user.name", "Rev Test")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("v1\n"), 0o644))
	runGit(t, dir, "add", "README.md")
	runGit(t, dir, "commit", "-m", "init")

	expected, _, err := ComputeWorktreeRevision(ctx, dir)
	require.NoError(t, err)
	require.NotEmpty(t, expected)

	actual, drifted, err := VerifyWorktreeRevision(ctx, dir, expected)
	require.NoError(t, err)
	require.False(t, drifted)
	require.Equal(t, expected, actual)

	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("v2\n"), 0o644))
	actual, drifted, err = VerifyWorktreeRevision(ctx, dir, expected)
	require.NoError(t, err)
	require.True(t, drifted)
	require.NotEmpty(t, actual)
	require.NotEqual(t, expected, actual)
}
