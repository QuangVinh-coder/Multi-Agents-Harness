package harnessloop

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
)

const maxLintTestOutputBytes = 64 * 1024

// LintTestResult captures the outcome of running lint and test commands in a worktree.
type LintTestResult struct {
	Passed   bool   `json:"passed"`
	Output   string `json:"output"`
	Digest   string `json:"digest"`
	TimedOut bool   `json:"timed_out"`
	Killed   bool   `json:"killed"`
}

type worktreeSnapshot struct {
	HeadSHA     string
	HeadTreeSHA string
	TreeSHA     string
	Revision    string
	Dirty       bool
}

func computeCanonicalSnapRevision(headSHA, treeSHA string) string {
	h := sha256.New()
	h.Write([]byte(strings.TrimSpace(headSHA)))
	h.Write([]byte{0})
	h.Write([]byte(strings.TrimSpace(treeSHA)))
	sum := hex.EncodeToString(h.Sum(nil))
	return "snap:" + sum[:16]
}

// captureWorktreeSnapshot computes the canonical snapshot of worktreePath using an isolated
// temporary GIT_INDEX_FILE (read-tree HEAD + add -A + write-tree) without mutating .git/index.
func captureWorktreeSnapshot(ctx context.Context, worktreePath string) (worktreeSnapshot, error) {
	return captureWorktreeSnapshotWithOptions(ctx, worktreePath, nil)
}

// captureWorktreeSnapshotWithOptions computes the canonical snapshot of worktreePath while excluding
// any dirty/untracked paths matched by ignoreGlobs from mutating the computed tree SHA.
func captureWorktreeSnapshotWithOptions(ctx context.Context, worktreePath string, ignoreGlobs []string) (worktreeSnapshot, error) {
	worktreePath = strings.TrimSpace(worktreePath)
	if worktreePath == "" {
		return worktreeSnapshot{}, errors.New("worktree path is required")
	}

	headOut, err := runGitCommand(ctx, worktreePath, "rev-parse", "HEAD")
	if err != nil {
		return worktreeSnapshot{}, fmt.Errorf("git rev-parse HEAD: %w", err)
	}
	headSHA := strings.TrimSpace(string(headOut))

	headTreeOut, err := runGitCommand(ctx, worktreePath, "rev-parse", headSHA+"^{tree}")
	if err != nil {
		return worktreeSnapshot{}, fmt.Errorf("git rev-parse %s^{tree}: %w", headSHA, err)
	}
	headTreeSHA := strings.TrimSpace(string(headTreeOut))

	tmpDir, err := os.MkdirTemp("", "harness-git-index-*")
	if err != nil {
		return worktreeSnapshot{}, fmt.Errorf("create temp git index dir: %w", err)
	}
	defer os.RemoveAll(tmpDir)

	tempIndexPath := filepath.Join(tmpDir, "index")
	env := []string{"GIT_INDEX_FILE=" + tempIndexPath}

	if _, err := runGitCommandWithEnv(ctx, worktreePath, env, "read-tree", headSHA); err != nil {
		return worktreeSnapshot{}, fmt.Errorf("git read-tree %s: %w", headSHA, err)
	}
	if _, err := runGitCommandWithEnv(ctx, worktreePath, env, "add", "-A"); err != nil {
		return worktreeSnapshot{}, fmt.Errorf("git add -A: %w", err)
	}
	treeSHA, treeError := finishFolderTree(ctx, worktreePath, env, headSHA, ignoreGlobs)
	if treeError != nil {
		return worktreeSnapshot{}, treeError
	}
	return newWorktreeSnapshot(headSHA, headTreeSHA, treeSHA), nil
}

// finishFolderTree turns a staging area that "git add -A" has just filled into the Git tree that stands for the folder: the
// app's own hidden files come in, changes that the ignore list names go back to how the last commit has them, and the rest is
// written as a tree. environment names that staging area, never the one of the user.
//
// WARNING: the folder watcher and every check of a task have to share these steps. With a second version of them the watcher
// would give the same files another revision, and accepted tasks would lose their approval without any change.
func finishFolderTree(requestContext context.Context, folder string, environment []string, headCommit string, ignoreGlobs []string) (string, error) {
	addError := addHiddenAppFiles(requestContext, folder, environment)
	if addError != nil {
		return "", addError
	}
	if len(ignoreGlobs) > 0 {
		resetError := resetIgnoredChanges(requestContext, folder, environment, headCommit, ignoreGlobs)
		if resetError != nil {
			return "", resetError
		}
	}
	treeOutput, writeError := runGitCommandWithEnv(requestContext, folder, environment, "write-tree")
	if writeError != nil {
		return "", fmt.Errorf("git write-tree: %w", writeError)
	}
	return strings.TrimSpace(string(treeOutput)), nil
}

// resetIgnoredChanges puts every changed file that the ignore list names back to how the last commit has it, so that build
// output and pictures of a check never count as a change of the folder.
func resetIgnoredChanges(requestContext context.Context, folder string, environment []string, headCommit string, ignoreGlobs []string) error {
	changedOutput, compareError := runGitCommandWithEnv(requestContext, folder, environment, "diff-index", "--cached", "--name-only", "-z", headCommit)
	if compareError != nil {
		return fmt.Errorf("git diff-index %s: %w", headCommit, compareError)
	}
	var ignoredNames bytes.Buffer
	for _, nameBytes := range bytes.Split(changedOutput, []byte{0}) {
		name := string(nameBytes)
		if name != "" && MatchesAnyIgnoreGlob(name, ignoreGlobs) {
			ignoredNames.WriteString(":(literal)" + name)
			ignoredNames.WriteByte(0)
		}
	}
	if ignoredNames.Len() == 0 {
		return nil
	}
	_, resetError := runGitCommandWithInput(requestContext, folder, environment, ignoredNames.Bytes(),
		"reset", "-q", headCommit, "--pathspec-from-file=-", "--pathspec-file-nul")
	if resetError != nil {
		return fmt.Errorf("git reset ignored globs in temp index: %w", resetError)
	}
	return nil
}

// newWorktreeSnapshot names the state of a folder: the commit itself when the folder holds nothing else, and otherwise a
// short hash of commit and content.
func newWorktreeSnapshot(headCommit, headTree, folderTree string) worktreeSnapshot {
	snapshot := worktreeSnapshot{HeadSHA: headCommit, HeadTreeSHA: headTree, TreeSHA: folderTree, Revision: headCommit}
	if folderTree != headTree {
		snapshot.Revision, snapshot.Dirty = computeCanonicalSnapRevision(headCommit, folderTree), true
	}
	return snapshot
}

// ComputeWorktreeRevision returns the git HEAD SHA when the worktree is clean,
// or a deterministic "snap:<hex16>" content hash when dirty.
func ComputeWorktreeRevision(ctx context.Context, worktreePath string) (rev string, dirty bool, err error) {
	return ComputeWorktreeRevisionWithOptions(ctx, worktreePath, nil)
}

// ComputeWorktreeRevisionWithOptions returns the git HEAD SHA or deterministic "snap:<hex16>" content hash
// while ignoring dirty/untracked paths matched by ignoreGlobs.
func ComputeWorktreeRevisionWithOptions(ctx context.Context, worktreePath string, ignoreGlobs []string) (rev string, dirty bool, err error) {
	snap, err := captureWorktreeSnapshotWithOptions(ctx, worktreePath, ignoreGlobs)
	if err != nil {
		return "", false, err
	}
	return snap.Revision, snap.Dirty, nil
}

// RunLintTest executes lintCmd (if non-empty) then testCmd (if non-empty) inside worktreePath.
// On timeout or context cancellation it kills the entire process tree.
func RunLintTest(
	ctx context.Context,
	worktreePath, lintCmd, testCmd string,
	timeout time.Duration,
	onStart func(pid int),
) (LintTestResult, error) {
	return RunLintTestWithEnv(ctx, worktreePath, lintCmd, testCmd, nil, timeout, onStart)
}

// RunLintTestWithEnv executes lintCmd then testCmd inside worktreePath with optional env overrides.
// The commands inherit only allowlisted host variables (see hostEnvAllowlist), and secrets are
// masked in the returned output, digest, and errors.
func RunLintTestWithEnv(
	ctx context.Context,
	worktreePath, lintCmd, testCmd string,
	envOverrides []string,
	timeout time.Duration,
	onStart func(pid int),
) (LintTestResult, error) {
	worktreePath = strings.TrimSpace(worktreePath)
	if worktreePath == "" {
		return LintTestResult{}, errors.New("worktree path is required")
	}

	type step struct {
		name string
		cmd  string
	}
	var steps []step
	if strings.TrimSpace(lintCmd) != "" {
		steps = append(steps, step{name: "lint", cmd: lintCmd})
	}
	if strings.TrimSpace(testCmd) != "" {
		steps = append(steps, step{name: "test", cmd: testCmd})
	}
	if len(steps) == 0 {
		return LintTestResult{Passed: true}, nil
	}

	runCtx := ctx
	var cancel context.CancelFunc
	if timeout > 0 {
		runCtx, cancel = context.WithTimeout(ctx, timeout)
		defer cancel()
	}

	defer secretredact.Register(secretredact.EnvSecrets(envOverrides)...)()
	outBuf := &limitedBuffer{maxBytes: maxLintTestOutputBytes}

	for _, s := range steps {
		if runCtx.Err() != nil {
			out := outBuf.String()
			return LintTestResult{
				Passed:   false,
				Output:   out,
				Digest:   sha256Hex(out),
				TimedOut: errors.Is(runCtx.Err(), context.DeadlineExceeded),
				Killed:   true,
			}, nil
		}

		cmd := shellCommand(runCtx, s.cmd)
		cmd.Dir = worktreePath
		cmd.Env = verificationCommandEnv(envOverrides)
		cmd.Stdout = outBuf
		cmd.Stderr = outBuf
		aoprocess.ConfigureTreeCancellation(cmd)
		cmd.WaitDelay = 2 * time.Second

		if err := cmd.Start(); err != nil {
			if runCtx.Err() != nil {
				out := outBuf.String()
				return LintTestResult{
					Passed:   false,
					Output:   out,
					Digest:   sha256Hex(out),
					TimedOut: errors.Is(runCtx.Err(), context.DeadlineExceeded),
					Killed:   true,
				}, nil
			}
			return LintTestResult{}, fmt.Errorf("start %s command: %w", s.name, secretredact.Error(err))
		}

		if onStart != nil && cmd.Process != nil {
			onStart(cmd.Process.Pid)
		}

		waitErr := cmd.Wait()
		if runCtx.Err() != nil {
			out := outBuf.String()
			return LintTestResult{
				Passed:   false,
				Output:   out,
				Digest:   sha256Hex(out),
				TimedOut: errors.Is(runCtx.Err(), context.DeadlineExceeded),
				Killed:   true,
			}, nil
		}
		if waitErr != nil {
			out := outBuf.String()
			return LintTestResult{
				Passed: false,
				Output: out,
				Digest: sha256Hex(out),
			}, nil
		}
	}

	return LintTestResult{
		Passed: true,
		Output: outBuf.String(),
	}, nil
}

func mergeEnvOverrides(base, overrides []string) []string {
	out := make([]string, 0, len(base)+len(overrides))
	overrideKeys := make(map[string]struct{}, len(overrides))
	for _, ov := range overrides {
		if k, _, ok := strings.Cut(ov, "="); ok {
			if runtime.GOOS == "windows" {
				k = strings.ToUpper(k)
			}
			overrideKeys[k] = struct{}{}
		}
	}
	for _, entry := range base {
		k, _, ok := strings.Cut(entry, "=")
		if ok {
			if runtime.GOOS == "windows" {
				k = strings.ToUpper(k)
			}
			if _, replaced := overrideKeys[k]; replaced {
				continue
			}
		}
		out = append(out, entry)
	}
	return append(out, overrides...)
}

// IsProcessAlive reports whether pid currently corresponds to a running OS process.
func IsProcessAlive(pid int) bool {
	return processalive.Alive(pid)
}

// KillProcessTree terminates pid and all of its descendant processes.
func KillProcessTree(pid int) error {
	if pid <= 0 {
		return nil
	}
	if !IsProcessAlive(pid) {
		return nil
	}
	return killProcessTreePlatform(pid)
}

func waitUntilDead(pid int, maxWait time.Duration) {
	deadline := time.Now().Add(maxWait)
	for time.Now().Before(deadline) {
		if !IsProcessAlive(pid) {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func runGitCommand(ctx context.Context, worktreePath string, args ...string) ([]byte, error) {
	return runGitCommandWithEnv(ctx, worktreePath, nil, args...)
}

func runGitCommandWithEnv(ctx context.Context, worktreePath string, envOverrides []string, args ...string) ([]byte, error) {
	return runGitCommandWithInput(ctx, worktreePath, envOverrides, nil, args...)
}

func runGitCommandWithInput(ctx context.Context, worktreePath string, envOverrides []string, stdin []byte, args ...string) ([]byte, error) {
	fullArgs := append([]string{"-C", worktreePath}, args...)
	cmd := aoprocess.CommandContext(ctx, "git", fullArgs...)
	if len(envOverrides) > 0 {
		cmd.Env = mergeEnvOverrides(os.Environ(), envOverrides)
	}
	if len(stdin) > 0 {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return nil, fmt.Errorf("%w: %s", err, msg)
		}
		return nil, err
	}
	return stdout.Bytes(), nil
}

func shellCommand(ctx context.Context, command string) *exec.Cmd {
	if !hasShellOperators(command) {
		if args, ok := splitCommandArgs(command); ok && len(args) > 0 {
			if _, err := exec.LookPath(args[0]); err == nil {
				return aoprocess.CommandContext(ctx, args[0], args[1:]...)
			}
		}
	}
	if runtime.GOOS == "windows" {
		return aoprocess.CommandContext(ctx, "cmd", "/C", command)
	}
	return aoprocess.CommandContext(ctx, "sh", "-c", command)
}

func hasShellOperators(command string) bool {
	inSingle := false
	inDouble := false
	for i := 0; i < len(command); i++ {
		ch := command[i]
		switch {
		case ch == '\'' && !inDouble:
			inSingle = !inSingle
		case ch == '"' && !inSingle:
			inDouble = !inDouble
		case !inSingle && !inDouble:
			switch ch {
			case '|', '&', ';', '>', '<', '`', '$':
				return true
			}
		}
	}
	return false
}

// splitCommandArgs splits a command string into argv tokens respecting single and double quotes.
func splitCommandArgs(command string) ([]string, bool) {
	var args []string
	var cur strings.Builder
	inToken := false
	inSingle := false
	inDouble := false

	for i := 0; i < len(command); i++ {
		ch := command[i]
		switch {
		case inSingle:
			if ch == '\'' {
				inSingle = false
			} else {
				cur.WriteByte(ch)
			}
			inToken = true
		case inDouble:
			if ch == '"' {
				inDouble = false
			} else if ch == '\\' && i+1 < len(command) && (command[i+1] == '"' || command[i+1] == '\\') {
				i++
				cur.WriteByte(command[i])
			} else {
				cur.WriteByte(ch)
			}
			inToken = true
		case ch == '\'':
			inSingle = true
			inToken = true
		case ch == '"':
			inDouble = true
			inToken = true
		case ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r':
			if inToken {
				args = append(args, cur.String())
				cur.Reset()
				inToken = false
			}
		default:
			cur.WriteByte(ch)
			inToken = true
		}
	}
	if inSingle || inDouble {
		return nil, false
	}
	if inToken {
		args = append(args, cur.String())
	}
	return args, true
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// limitedBuffer keeps the start of a command's output. It holds a little more
// than maxBytes so that String can mask a secret cut by the limit, or split
// between writes, as a whole.
type limitedBuffer struct {
	mu       sync.Mutex
	buf      bytes.Buffer
	maxBytes int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	if b.maxBytes <= 0 {
		return len(p), nil
	}
	if remaining := b.maxBytes + secretredact.Lookahead - b.buf.Len(); remaining > 0 {
		b.buf.Write(p[:min(len(p), remaining)])
	}
	return len(p), nil
}

// String returns the output with secrets masked, cut to maxBytes.
func (b *limitedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()

	out, truncated := secretredact.Prefix(b.buf.String(), b.maxBytes)
	if truncated {
		return out + "\n... [truncated]"
	}
	return out
}
