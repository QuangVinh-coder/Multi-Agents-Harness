package harnessloop

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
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

func TestWorktreeDiff_UnityMetaSidecarAutoPairingAndIgnoreGlobs(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	runGit(t, dir, "init")
	runGit(t, dir, "config", "user.email", "unity@example.com")
	runGit(t, dir, "config", "user.name", "Unity Studio")

	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Assets", "Scripts", "Combat"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Assets", "Forbidden"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assets", "Scripts", "Combat", "Slash.cs"), []byte("class Slash {}\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assembly-CSharp.csproj"), []byte("<Project>v1</Project>\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "base")
	baseSHA := string(runGit(t, dir, "rev-parse", "HEAD"))[:40]

	// Modify allowed .cs file + add companion .cs.meta & folder .meta + touch ignored Unity/Blender/QA files.
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assets", "Scripts", "Combat", "Slash.cs"), []byte("class Slash { int dmg = 10; }\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assets", "Scripts", "Combat", "Slash.cs.meta"), []byte("guid: 111\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assets", "Scripts", "Combat.meta"), []byte("folderAsset: yes\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assembly-CSharp.csproj"), []byte("<Project>v2</Project>\n"), 0o644))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Library", "ArtifactDB"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Library", "ArtifactDB", "cache.bin"), []byte("cache"), 0o644))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "QA_Artifacts"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "QA_Artifacts", "shot.png"), []byte("png"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "hero.blend1"), []byte("backup"), 0o644))

	opts := DiffScopeOptions{
		IgnoreGlobs:         DefaultUnity3DStudioIgnoreGlobs(),
		AutoPairSidecarExts: []string{".meta"},
	}

	res, err := EnforceWorktreeDiffScopeWithOptions(ctx, dir, baseSHA, "Assets/Scripts/Combat/*.cs", opts)
	require.NoError(t, err)
	require.Empty(t, res.ViolatingFiles)
	require.ElementsMatch(t, []string{
		"Assets/Scripts/Combat/Slash.cs",
		"Assets/Scripts/Combat/Slash.cs.meta",
		"Assets/Scripts/Combat.meta",
	}, res.ChangedFiles)

	// A .meta sidecar for an out-of-scope asset MUST still fail with ErrScopeViolation!
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Assets", "Forbidden", "Secret.cs.meta"), []byte("guid: 999\n"), 0o644))
	res, err = EnforceWorktreeDiffScopeWithOptions(ctx, dir, baseSHA, "Assets/Scripts/Combat/*.cs", opts)
	require.ErrorIs(t, err, ErrScopeViolation)
	require.Equal(t, []string{"Assets/Forbidden/Secret.cs.meta"}, res.ViolatingFiles)
}

func TestEffectiveIgnoreGlobsIncludesQAArtifactsAndPreservesProtectedGlobs(test *testing.T) {
	requestContext := context.Background()
	folder := test.TempDir()
	runGit(test, folder, "init")
	runGit(test, folder, "config", "user.email", "ignore@example.com")
	runGit(test, folder, "config", "user.name", "Ignore Test")
	require.NoError(test, os.MkdirAll(filepath.Join(folder, "src"), 0o755))
	require.NoError(test, os.WriteFile(filepath.Join(folder, "src", "app.go"), []byte("package src\n"), 0o644))

	packDirectory := filepath.Join(folder, ".agents", "packs")
	require.NoError(test, os.MkdirAll(packDirectory, 0o755))
	packYAML := `apiVersion: harness.v2/pack
id: qa-ignore-pack
displayName: QA Ignore Pack
legacyVerificationProfile: generic
workspace:
  defaultMode: WORKTREE
  protectedBranches: ["main", "master"]
  ignoreGlobs: ["dist/**"]
verification:
  protectedVerificationGlobs: ["tests/holdout/**"]
guilds:
  - id: core
    departmentNo: 1
    displayName: Core
    allowedWriteGlobs: ["src/**"]
`
	require.NoError(test, os.WriteFile(filepath.Join(packDirectory, "qa-ignore-pack.yaml"), []byte(packYAML), 0o644))
	runGit(test, folder, "add", ".")
	runGit(test, folder, "commit", "-m", "base")
	baseRevision := runGit(test, folder, "rev-parse", "HEAD")[:40]

	policy := store.HarnessProjectPolicy{
		ProjectID:     "proj-ignore",
		PackID:        "qa-ignore-pack",
		WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
	}
	exclusions := EffectiveIgnoreGlobs(folder, policy, "qa-ignore-pack")
	require.True(test, MatchesAnyIgnoreGlob("QA_Artifacts/report.json", exclusions))
	require.True(test, MatchesAnyIgnoreGlob("dist/bundle.js", exclusions))
	require.True(test, MatchesAnyIgnoreGlob(HarnessLeaseRelPath, exclusions))

	beforeRevision, _, beforeError := ComputeWorktreeRevisionWithOptions(requestContext, folder, exclusions)
	require.NoError(test, beforeError)
	require.NoError(test, os.MkdirAll(filepath.Join(folder, "QA_Artifacts"), 0o755))
	require.NoError(test, os.WriteFile(filepath.Join(folder, "QA_Artifacts", "report.json"), []byte(`{"ok":true}`), 0o644))
	require.NoError(test, os.MkdirAll(filepath.Join(folder, "dist"), 0o755))
	require.NoError(test, os.WriteFile(filepath.Join(folder, "dist", "bundle.js"), []byte("console.log(1)\n"), 0o644))

	afterRevision, drifted, verifyError := VerifyWorktreeRevisionWithOptions(requestContext, folder, beforeRevision, exclusions)
	require.NoError(test, verifyError)
	require.False(test, drifted)
	require.Equal(test, beforeRevision, afterRevision)

	scopeResult, scopeError := EnforceWorktreeDiffScopeWithOptions(requestContext, folder, baseRevision, "src/**", DiffScopeOptions{IgnoreGlobs: exclusions})
	require.NoError(test, scopeError)
	require.Empty(test, scopeResult.ChangedFiles)
	require.Empty(test, scopeResult.ViolatingFiles)

	// Hinge 1 DENY > ALLOW: a protected verification glob inside QA_Artifacts/** must prevent QA_Artifacts/** from hiding it.
	protectedPolicy := policy
	protectedPolicy.ProtectedVerificationGlobs = []string{"QA_Artifacts/holdout.json"}
	protectedExclusions := EffectiveIgnoreGlobs(folder, protectedPolicy, "qa-ignore-pack")
	require.False(test, MatchesAnyIgnoreGlob("QA_Artifacts/holdout.json", protectedExclusions))
}
