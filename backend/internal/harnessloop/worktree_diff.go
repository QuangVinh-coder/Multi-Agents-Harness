package harnessloop

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path"
	"sort"
	"strings"
)

// ErrScopeViolation is returned when worktree changes touch files outside the Grant AllowedFiles scope.
var ErrScopeViolation = errors.New("worktree changes violate grant allowed files")

// DiffScopeResult captures the files changed relative to baseRevision and any paths outside AllowedFiles.
type DiffScopeResult struct {
	BaseRevision   string   `json:"baseRevision"`
	ChangedFiles   []string `json:"changedFiles"`
	ViolatingFiles []string `json:"violatingFiles"`
}

// ParseAllowedFiles splits a Grant scope string into normalized path/glob patterns.
func ParseAllowedFiles(scope string) []string {
	fields := strings.FieldsFunc(scope, func(r rune) bool {
		return r == ',' || r == ';' || r == '\n' || r == '\r'
	})
	seen := make(map[string]struct{}, len(fields))
	var out []string
	for _, raw := range fields {
		norm := normalizeRepoPath(raw)
		if norm == "" {
			continue
		}
		if _, ok := seen[norm]; ok {
			continue
		}
		seen[norm] = struct{}{}
		out = append(out, norm)
	}
	return out
}

// ListWorktreeChangedFiles returns all files changed in worktreePath relative to baseRevision,
// including staged, unstaged, untracked/new, deleted, and both old and new paths for renames.
func ListWorktreeChangedFiles(ctx context.Context, worktreePath, baseRevision string) ([]string, error) {
	worktreePath = strings.TrimSpace(worktreePath)
	if worktreePath == "" {
		return nil, errors.New("worktree path is required")
	}
	base := strings.TrimSpace(baseRevision)
	if base == "" {
		base = "HEAD"
	}

	seen := make(map[string]struct{})
	add := func(p string) {
		norm := normalizeRepoPath(p)
		if norm != "" {
			seen[norm] = struct{}{}
		}
	}

	// Working tree (staged + unstaged) vs baseRevision.
	wtOut, err := runGitCommand(ctx, worktreePath, "diff", "--name-status", "-z", "-M", base)
	if err != nil {
		return nil, fmt.Errorf("git diff %s: %w", base, err)
	}
	for _, p := range parseNameStatusZ(wtOut) {
		add(p)
	}

	// Staged index vs baseRevision (ensures staged renames/changes are also captured).
	cachedOut, err := runGitCommand(ctx, worktreePath, "diff", "--cached", "--name-status", "-z", "-M", base)
	if err == nil {
		for _, p := range parseNameStatusZ(cachedOut) {
			add(p)
		}
	}

	// Untracked / new files.
	untrackedOut, err := runGitCommand(ctx, worktreePath, "ls-files", "--others", "--exclude-standard", "-z")
	if err != nil {
		return nil, fmt.Errorf("git ls-files untracked: %w", err)
	}
	for _, raw := range bytes.Split(untrackedOut, []byte{0}) {
		if len(raw) > 0 {
			add(string(raw))
		}
	}

	out := make([]string, 0, len(seen))
	for p := range seen {
		out = append(out, p)
	}
	sort.Strings(out)
	return out, nil
}

// CheckAllowedFiles returns the subset of changedFiles not permitted by allowedPatterns.
func CheckAllowedFiles(changedFiles, allowedPatterns []string) []string {
	if len(allowedPatterns) == 0 || len(changedFiles) == 0 {
		return nil
	}
	var violating []string
	for _, file := range changedFiles {
		norm := normalizeRepoPath(file)
		if norm == "" {
			continue
		}
		if !matchesAnyAllowedPattern(norm, allowedPatterns) {
			violating = append(violating, norm)
		}
	}
	return violating
}

// EnforceWorktreeDiffScope compares the worktree against baseRevision and enforces AllowedFiles.
// IsReadOnlyAuditScope reports whether the Grant scope forbids all file edits.
func IsReadOnlyAuditScope(scope string) bool {
	s := strings.ToUpper(strings.TrimSpace(scope))
	return s == "READ_ONLY" || s == "READ-ONLY" || s == "AUDIT_ONLY" || s == "AUDIT-ONLY"
}

// On violation, it leaves the worktree diff intact and returns ErrScopeViolation along with ViolatingFiles.
func EnforceWorktreeDiffScope(ctx context.Context, worktreePath, baseRevision, scope string) (DiffScopeResult, error) {
	base := strings.TrimSpace(baseRevision)
	if base == "" {
		base = "HEAD"
	}
	changed, err := ListWorktreeChangedFiles(ctx, worktreePath, base)
	if err != nil {
		return DiffScopeResult{BaseRevision: base}, err
	}
	return evaluateDiffScope(base, changed, scope)
}

// EnforceTreeDiffScope compares treeSHA against baseRevision using git diff-tree
// and enforces AllowedFiles before commit creation.
func EnforceTreeDiffScope(ctx context.Context, worktreePath, baseRevision, treeSHA, scope string) (DiffScopeResult, error) {
	worktreePath = strings.TrimSpace(worktreePath)
	if worktreePath == "" {
		return DiffScopeResult{}, errors.New("worktree path is required")
	}
	base := strings.TrimSpace(baseRevision)
	if base == "" {
		base = "HEAD"
	}
	tree := strings.TrimSpace(treeSHA)
	if tree == "" {
		return DiffScopeResult{BaseRevision: base}, errors.New("tree SHA is required")
	}

	diffOut, err := runGitCommand(ctx, worktreePath, "diff-tree", "-r", "-M", "--name-status", "-z", base, tree)
	if err != nil {
		return DiffScopeResult{BaseRevision: base}, fmt.Errorf("git diff-tree %s %s: %w", base, tree, err)
	}

	seen := make(map[string]struct{})
	for _, p := range parseNameStatusZ(diffOut) {
		norm := normalizeRepoPath(p)
		if norm != "" {
			seen[norm] = struct{}{}
		}
	}
	changed := make([]string, 0, len(seen))
	for p := range seen {
		changed = append(changed, p)
	}
	sort.Strings(changed)

	return evaluateDiffScope(base, changed, scope)
}

func evaluateDiffScope(base string, changed []string, scope string) (DiffScopeResult, error) {
	if IsReadOnlyAuditScope(scope) {
		res := DiffScopeResult{
			BaseRevision:   base,
			ChangedFiles:   changed,
			ViolatingFiles: append([]string(nil), changed...),
		}
		if len(res.ViolatingFiles) > 0 {
			return res, fmt.Errorf("%w (READ_ONLY audit): %s", ErrScopeViolation, strings.Join(res.ViolatingFiles, ", "))
		}
		return res, nil
	}
	allowed := ParseAllowedFiles(scope)
	violating := CheckAllowedFiles(changed, allowed)
	res := DiffScopeResult{
		BaseRevision:   base,
		ChangedFiles:   changed,
		ViolatingFiles: violating,
	}
	if len(violating) > 0 {
		return res, fmt.Errorf("%w: %s", ErrScopeViolation, strings.Join(violating, ", "))
	}
	return res, nil
}

// VerifyWorktreeRevision checks that worktreePath exists and resolves its current Git revision,
// failing explicitly if worktreePath is empty/missing, Git fails, or the revision is empty.
// It returns drifted=true when expectedRevision is non-empty and differs from actualRevision.
func VerifyWorktreeRevision(ctx context.Context, worktreePath, expectedRevision string) (actualRevision string, drifted bool, err error) {
	trimmedPath := strings.TrimSpace(worktreePath)
	if trimmedPath == "" {
		return "", false, fmt.Errorf("%w: worktree path is required", ErrWorktreeMissing)
	}
	info, statErr := os.Stat(trimmedPath)
	if statErr != nil {
		return "", false, fmt.Errorf("%w: %v", ErrWorktreeMissing, statErr)
	}
	if !info.IsDir() {
		return "", false, fmt.Errorf("%w: %q is not a directory", ErrWorktreeMissing, trimmedPath)
	}

	rev, _, revErr := ComputeWorktreeRevision(ctx, trimmedPath)
	if revErr != nil {
		return "", false, fmt.Errorf("read worktree revision: %w", revErr)
	}
	actualRevision = strings.TrimSpace(rev)
	if actualRevision == "" {
		return "", false, errors.New("worktree revision is empty")
	}
	expected := strings.TrimSpace(expectedRevision)
	if expected != "" && actualRevision != expected {
		return actualRevision, true, nil
	}
	return actualRevision, false, nil
}

func parseNameStatusZ(raw []byte) []string {
	if len(raw) == 0 {
		return nil
	}
	tokens := bytes.Split(raw, []byte{0})
	var paths []string
	for i := 0; i < len(tokens); i++ {
		status := string(tokens[i])
		if status == "" {
			continue
		}
		if strings.HasPrefix(status, "R") || strings.HasPrefix(status, "C") {
			// Rename/Copy emits two paths: old path and new path. Both must be checked.
			if i+1 < len(tokens) {
				paths = append(paths, string(tokens[i+1]))
			}
			if i+2 < len(tokens) {
				paths = append(paths, string(tokens[i+2]))
			}
			i += 2
			continue
		}
		if i+1 < len(tokens) {
			paths = append(paths, string(tokens[i+1]))
		}
		i++
	}
	return paths
}

func normalizeRepoPath(raw string) string {
	p := strings.TrimSpace(raw)
	if p == "" {
		return ""
	}
	hadTrailingSlash := strings.HasSuffix(p, "/") || strings.HasSuffix(p, "\\")
	p = strings.ReplaceAll(p, "\\", "/")
	p = strings.TrimPrefix(p, "./")
	p = path.Clean(p)
	if p == "." {
		return "."
	}
	p = strings.TrimPrefix(p, "./")
	if hadTrailingSlash && !strings.HasSuffix(p, "/") {
		p += "/"
	}
	return p
}

func matchesAnyAllowedPattern(file string, patterns []string) bool {
	for _, pat := range patterns {
		if matchesAllowedPattern(file, pat) {
			return true
		}
	}
	return false
}

func matchesAllowedPattern(file, pat string) bool {
	pat = normalizeRepoPath(pat)
	if pat == "" {
		return false
	}
	if pat == "*" || pat == "**" || pat == "." || pat == "./" {
		return true
	}
	if strings.HasSuffix(pat, "/**") {
		prefix := strings.TrimSuffix(pat, "/**")
		return file == prefix || strings.HasPrefix(file, prefix+"/")
	}
	if strings.HasSuffix(pat, "/*") {
		dir := strings.TrimSuffix(pat, "/*")
		if !strings.HasPrefix(file, dir+"/") {
			return false
		}
		rest := strings.TrimPrefix(file, dir+"/")
		return !strings.Contains(rest, "/")
	}
	if strings.HasSuffix(pat, "/") {
		prefix := strings.TrimSuffix(pat, "/")
		return strings.HasPrefix(file, prefix+"/")
	}
	if !strings.ContainsAny(pat, "*?[") {
		return file == pat || strings.HasPrefix(file, pat+"/")
	}
	if strings.Contains(pat, "**") {
		return matchDoubleStar(strings.Split(pat, "/"), strings.Split(file, "/"))
	}
	if !strings.Contains(pat, "/") {
		if ok, _ := path.Match(pat, path.Base(file)); ok {
			return true
		}
	}
	ok, _ := path.Match(pat, file)
	return ok
}

func matchDoubleStar(patSegs, fileSegs []string) bool {
	if len(patSegs) == 0 {
		return len(fileSegs) == 0
	}
	if patSegs[0] == "**" {
		for i := 0; i <= len(fileSegs); i++ {
			if matchDoubleStar(patSegs[1:], fileSegs[i:]) {
				return true
			}
		}
		return false
	}
	if len(fileSegs) == 0 {
		return false
	}
	ok, _ := path.Match(patSegs[0], fileSegs[0])
	if !ok {
		return false
	}
	return matchDoubleStar(patSegs[1:], fileSegs[1:])
}
