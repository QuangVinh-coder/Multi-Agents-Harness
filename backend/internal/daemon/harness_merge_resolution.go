package daemon

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
)

type harnessMergeResolution struct {
	request     harnessloop.InitialExecRequest
	runExecutor func(context.Context, harnessloop.InitialExecRequest) error
}

// resolveHarnessMergeConflict hands ordinary text conflicts to the locked Executor.
// The boolean reports whether rollback can proceed without discarding unrelated edits.
func resolveHarnessMergeConflict(ctx context.Context, resolution harnessMergeResolution, sourceSHA string, attemptsRemaining *int) (bool, error) {
	req := resolution.request
	git := func(args ...string) (string, error) {
		cmd := exec.CommandContext(ctx, "git", append([]string{"-C", req.WorktreePath, "--literal-pathspecs"}, args...)...)
		out, err := cmd.Output()
		if err != nil {
			return "", fmt.Errorf("git %s: %w", args[0], err)
		}
		return string(out), nil
	}
	allowed := harnessloop.ParseAllowedFiles(req.Scope)
	if harnessloop.IsReadOnlyAuditScope(req.Scope) || len(allowed) == 0 {
		return true, errors.New("automatic conflict resolution requires a writable integration Grant")
	}
	status, err := git("status", "--porcelain=v1", "-z", "--no-renames")
	if err != nil {
		return false, err
	}
	allowedFiles := map[string]bool{}
	for _, entry := range strings.Split(strings.TrimSuffix(status, "\x00"), "\x00") {
		if len(entry) < 4 {
			return false, errors.New("cannot read conflict status")
		}
		switch entry[:2] {
		case "UU":
			file := entry[3:]
			allowedFiles[file] = true
			req.MergeConflictFiles = append(req.MergeConflictFiles, file)
		case "DD", "AU", "UD", "UA", "DU", "AA":
			return true, fmt.Errorf("automatic resolution requires a both-modified text conflict: %s", entry[3:])
		default:
			if entry[1] != ' ' {
				return false, fmt.Errorf("unexpected unstaged integration change: %s", entry[3:])
			}
		}
	}
	if len(allowedFiles) == 0 {
		return false, errors.New("no both-modified files to resolve")
	}
	if violations := harnessloop.CheckAllowedFiles(req.MergeConflictFiles, allowed); len(violations) != 0 {
		return true, fmt.Errorf("conflicts outside integration Grant: %s", strings.Join(violations, ", "))
	}
	index, err := git("ls-files", "--stage", "-z")
	if err != nil {
		return false, err
	}
	for _, entry := range strings.Split(strings.TrimSuffix(index, "\x00"), "\x00") {
		meta, file, _ := strings.Cut(entry, "\t")
		if allowedFiles[file] && !strings.HasPrefix(meta, "100644 ") && !strings.HasPrefix(meta, "100755 ") {
			return true, fmt.Errorf("non-regular conflict file: %s", file)
		}
	}
	readMarkers := func(file string) (bool, error) {
		path := filepath.Join(req.WorktreePath, filepath.FromSlash(file))
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() {
			return false, fmt.Errorf("conflict file must remain a regular file: %s", file)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return false, err
		}
		if !utf8.Valid(data) || bytes.Contains(data, []byte{0}) {
			return false, fmt.Errorf("conflict file is not UTF-8 text: %s", file)
		}
		for line := range bytes.SplitSeq(data, []byte{'\n'}) {
			if len(line) >= 7 && bytes.Count(line[:7], line[:1]) == 7 && bytes.ContainsRune([]byte("<|=>"), rune(line[0])) {
				return true, nil
			}
		}
		return false, nil
	}
	for _, file := range req.MergeConflictFiles {
		if markers, err := readMarkers(file); err != nil || !markers {
			return true, fmt.Errorf("no supported text conflict markers in %s", file)
		}
	}
	parents, err := git("rev-parse", "HEAD", "MERGE_HEAD")
	parentSHAs := strings.Fields(parents)
	if err != nil || len(parentSHAs) != 2 || parentSHAs[1] != sourceSHA {
		return false, errors.New("merge parents do not match the approved source revision")
	}
	branch, err := git("symbolic-ref", "HEAD")
	if err != nil {
		return false, errors.New("integration worktree must be on a branch")
	}
	for *attemptsRemaining > 0 {
		if req.ShouldStop != nil && req.ShouldStop() {
			return true, harnessloop.ErrCutoffReached
		}
		*attemptsRemaining = *attemptsRemaining - 1
		if err := resolution.runExecutor(ctx, req); err != nil {
			return false, err
		}
		for _, check := range []struct {
			args []string
			want string
		}{
			{[]string{"rev-parse", "HEAD", "MERGE_HEAD"}, parents},
			{[]string{"symbolic-ref", "HEAD"}, branch},
			{[]string{"ls-files", "--stage", "-z"}, index},
			{[]string{"ls-files", "--others", "--exclude-standard", "-z"}, ""},
		} {
			if out, err := git(check.args...); err != nil || out != check.want {
				return false, fmt.Errorf("unexpected change during conflict resolution (%s)", strings.Join(check.args, " "))
			}
		}
		changed, err := git("diff", "--name-only", "--no-renames", "-z")
		if err != nil {
			return false, err
		}
		for _, file := range strings.Split(strings.TrimSuffix(changed, "\x00"), "\x00") {
			if file != "" && !allowedFiles[file] {
				return false, fmt.Errorf("unexpected edit outside conflict files: %s", file)
			}
		}
		unresolved := false
		for _, file := range req.MergeConflictFiles {
			markers, err := readMarkers(file)
			if err != nil {
				return false, err
			}
			unresolved = unresolved || markers
		}
		if unresolved {
			if req.ShouldStop != nil && req.ShouldStop() {
				return true, harnessloop.ErrCutoffReached
			}
			continue
		}
		if _, err := git(append([]string{"add", "--"}, req.MergeConflictFiles...)...); err != nil {
			return false, err
		}
		if _, err := git(append([]string{"diff", "--cached", "--check", "--"}, req.MergeConflictFiles...)...); err != nil {
			return true, err
		}
		tree, err := git("write-tree")
		if err != nil {
			return false, err
		}
		if _, err := git("commit", "--no-edit"); err != nil {
			return false, err
		}
		want := strings.Join(strings.Fields(tree+parents), " ")
		if result, err := git("show", "-s", "--format=%T %P", "HEAD"); err != nil || strings.TrimSpace(result) != want {
			return false, errors.New("merge commit does not match the verified tree and parents")
		}
		if status, err := git("status", "--porcelain"); err != nil || status != "" {
			return false, errors.New("integration worktree changed while committing conflict resolution")
		}
		return true, nil
	}
	return true, errors.New("conflicts remain after the automatic resolution limit (2 attempts per batch)")
}
