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
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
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

// ComputeWorktreeRevision returns the git HEAD SHA when the worktree is clean,
// or a deterministic "snap:<hex16>" content hash when dirty.
func ComputeWorktreeRevision(ctx context.Context, worktreePath string) (rev string, dirty bool, err error) {
	worktreePath = strings.TrimSpace(worktreePath)
	if worktreePath == "" {
		return "", false, errors.New("worktree path is required")
	}

	headOut, err := runGitCommand(ctx, worktreePath, "rev-parse", "HEAD")
	if err != nil {
		return "", false, fmt.Errorf("git rev-parse HEAD: %w", err)
	}
	headSHA := strings.TrimSpace(string(headOut))

	statusOut, err := runGitCommand(ctx, worktreePath, "status", "--porcelain")
	if err != nil {
		return "", false, fmt.Errorf("git status --porcelain: %w", err)
	}
	if len(bytes.TrimSpace(statusOut)) == 0 {
		return headSHA, false, nil
	}

	diffOut, err := runGitCommand(ctx, worktreePath, "diff", "HEAD")
	if err != nil {
		return "", false, fmt.Errorf("git diff HEAD: %w", err)
	}

	untrackedOut, err := runGitCommand(ctx, worktreePath, "ls-files", "--others", "--exclude-standard", "-z")
	if err != nil {
		return "", false, fmt.Errorf("git ls-files untracked: %w", err)
	}

	var untracked []string
	for _, raw := range bytes.Split(untrackedOut, []byte{0}) {
		if len(raw) > 0 {
			untracked = append(untracked, string(raw))
		}
	}
	sort.Strings(untracked)

	h := sha256.New()
	h.Write([]byte(headSHA))
	h.Write([]byte{0})
	h.Write(diffOut)
	h.Write([]byte{0})

	for _, relPath := range untracked {
		h.Write([]byte(relPath))
		h.Write([]byte{0})
		fullPath := filepath.Join(worktreePath, filepath.FromSlash(relPath))
		data, readErr := os.ReadFile(fullPath)
		if readErr != nil {
			h.Write([]byte("err:" + readErr.Error()))
			h.Write([]byte{0})
			continue
		}
		h.Write([]byte(strconv.Itoa(len(data))))
		h.Write([]byte{0})
		h.Write(data)
		h.Write([]byte{0})
	}

	sum := hex.EncodeToString(h.Sum(nil))
	return "snap:" + sum[:16], true, nil
}

// RunLintTest executes lintCmd (if non-empty) then testCmd (if non-empty) inside worktreePath.
// On timeout or context cancellation it kills the entire process tree.
func RunLintTest(
	ctx context.Context,
	worktreePath, lintCmd, testCmd string,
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
			return LintTestResult{}, fmt.Errorf("start %s command: %w", s.name, err)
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

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if runtime.GOOS == "windows" {
		cmd := aoprocess.CommandContext(ctx, "taskkill", "/T", "/F", "/PID", strconv.Itoa(pid))
		err := cmd.Run()
		if err != nil && !IsProcessAlive(pid) {
			return nil
		}
		return err
	}

	// On Unix, kill the process group first, falling back to the single pid.
	err := aoprocess.CommandContext(ctx, "kill", "-9", "-"+strconv.Itoa(pid)).Run()
	if err != nil && IsProcessAlive(pid) {
		err = aoprocess.CommandContext(ctx, "kill", "-9", strconv.Itoa(pid)).Run()
	}
	if err != nil && !IsProcessAlive(pid) {
		return nil
	}
	return err
}

func runGitCommand(ctx context.Context, worktreePath string, args ...string) ([]byte, error) {
	fullArgs := append([]string{"-C", worktreePath}, args...)
	cmd := aoprocess.CommandContext(ctx, "git", fullArgs...)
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
	if runtime.GOOS == "windows" {
		return aoprocess.CommandContext(ctx, "cmd", "/C", command)
	}
	return aoprocess.CommandContext(ctx, "sh", "-c", command)
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

type limitedBuffer struct {
	mu        sync.Mutex
	buf       bytes.Buffer
	maxBytes  int
	truncated bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	if b.maxBytes <= 0 {
		return len(p), nil
	}
	if b.buf.Len() < b.maxBytes {
		remaining := b.maxBytes - b.buf.Len()
		if len(p) <= remaining {
			b.buf.Write(p)
		} else {
			b.buf.Write(p[:remaining])
			b.truncated = true
		}
	} else {
		b.truncated = true
	}
	return len(p), nil
}

func (b *limitedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()

	if b.truncated {
		return b.buf.String() + "\n... [truncated]"
	}
	return b.buf.String()
}
