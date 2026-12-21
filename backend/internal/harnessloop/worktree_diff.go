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

// DiffScopeOptions configures ignored artifact/cache globs and automatic companion sidecar extensions
// (e.g., Unity ".meta" files) when evaluating worktree revisions and AllowedFiles scopes.
type DiffScopeOptions struct {
	IgnoreGlobs         []string
	AutoPairSidecarExts []string
}

// DefaultAutoPairSidecarExts returns the default companion sidecar extensions auto-paired with AllowedFiles.
func DefaultAutoPairSidecarExts() []string {
	return []string{".meta"}
}

// DefaultUnity3DStudioIgnoreGlobs returns the canonical Unity 6 / Blender 5.2 transient and artifact globs
// excluded from revision drift / STALE checks and AllowedFiles scope violations.
func DefaultUnity3DStudioIgnoreGlobs() []string {
	return []string{
		"Library/**",
		"Temp/**",
		"Logs/**",
		"Obj/**",
		"UserSettings/**",
		"*.csproj",
		"*.sln",
		"*.blend1",
		"QA_Artifacts/**",
	}
}

func (o DiffScopeOptions) effectiveSidecarExts() []string {
	if o.AutoPairSidecarExts == nil {
		return DefaultAutoPairSidecarExts()
	}
	return normalizeSidecarExts(o.AutoPairSidecarExts)
}

func normalizeSidecarExts(exts []string) []string {
	if len(exts) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(exts))
	out := make([]string, 0, len(exts))
	for _, raw := range exts {
		ext := strings.TrimSpace(raw)
		if ext == "" || ext == "." {
			continue
		}
		if !strings.HasPrefix(ext, ".") {
			ext = "." + ext
		}
		lower := strings.ToLower(ext)
		if _, ok := seen[lower]; ok {
			continue
		}
		seen[lower] = struct{}{}
		out = append(out, ext)
	}
	return out
}

// MatchesAnyIgnoreGlob reports whether file matches any configured ignore_globs pattern (case-insensitive).
func MatchesAnyIgnoreGlob(file string, ignoreGlobs []string) bool {
	if len(ignoreGlobs) == 0 {
		return false
	}
	normFile := strings.ToLower(normalizeRepoPath(file))
	if normFile == "" || normFile == "." {
		return false
	}
	for _, rawGlob := range ignoreGlobs {
		normGlob := strings.ToLower(normalizeRepoPath(rawGlob))
		if normGlob == "" {
			continue
		}
		if matchesAllowedPattern(normFile, normGlob) {
			return true
		}
	}
	return false
}

// FilterIgnoredFiles returns a copy of files excluding any paths matched by ignoreGlobs.
func FilterIgnoredFiles(files, ignoreGlobs []string) []string {
	if len(files) == 0 {
		return nil
	}
	if len(ignoreGlobs) == 0 {
		out := make([]string, 0, len(files))
		for _, f := range files {
			if norm := normalizeRepoPath(f); norm != "" {
				out = append(out, norm)
			}
		}
		return out
	}
	out := make([]string, 0, len(files))
	for _, f := range files {
		norm := normalizeRepoPath(f)
		if norm == "" || MatchesAnyIgnoreGlob(norm, ignoreGlobs) {
			continue
		}
		out = append(out, norm)
	}
	return out
}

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
	return ListWorktreeChangedFilesWithOptions(ctx, worktreePath, baseRevision, nil)
}

// ListWorktreeChangedFilesWithOptions returns all non-ignored files changed in worktreePath relative to baseRevision.
func ListWorktreeChangedFilesWithOptions(ctx context.Context, worktreePath, baseRevision string, ignoreGlobs []string) ([]string, error) {
	worktreePath = strings.TrimSpace(worktreePath)
	if worktreePath == "" {
		return nil, errors.New("worktree path is required")
	}
	base := strings.TrimSpace(baseRevision)
	if base == "" || strings.HasPrefix(base, "snap:") {
		base = "HEAD"
	}

	seen := make(map[string]struct{})
	add := func(p string) {
		norm := normalizeRepoPath(p)
		if norm == "" || MatchesAnyIgnoreGlob(norm, ignoreGlobs) {
			return
		}
		seen[norm] = struct{}{}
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

// CheckAllowedFiles returns the subset of changedFiles not permitted by allowedPatterns
// (auto-accepting default [".meta"] companion sidecars for allowed patterns).
func CheckAllowedFiles(changedFiles, allowedPatterns []string) []string {
	return CheckAllowedFilesWithSidecars(changedFiles, allowedPatterns, DefaultAutoPairSidecarExts())
}

// CheckAllowedFilesWithOptions returns the subset of non-ignored changedFiles not permitted by allowedPatterns
// or configured auto_pair_sidecar_exts (default [".meta"] when opts.AutoPairSidecarExts is nil).
func CheckAllowedFilesWithOptions(changedFiles, allowedPatterns []string, opts DiffScopeOptions) []string {
	filtered := FilterIgnoredFiles(changedFiles, opts.IgnoreGlobs)
	return CheckAllowedFilesWithSidecars(filtered, allowedPatterns, opts.effectiveSidecarExts())
}

// CheckAllowedFilesWithSidecars returns the subset of changedFiles not permitted by allowedPatterns
// or <allowed_pattern><ext> companion sidecars.
func CheckAllowedFilesWithSidecars(changedFiles, allowedPatterns, sidecarExts []string) []string {
	if len(allowedPatterns) == 0 || len(changedFiles) == 0 {
		return nil
	}
	exts := normalizeSidecarExts(sidecarExts)
	var violating []string
	for _, file := range changedFiles {
		norm := normalizeRepoPath(file)
		if norm == "" {
			continue
		}
		if matchesAnyAllowedPatternWithSidecars(norm, allowedPatterns, exts) {
			continue
		}
		violating = append(violating, norm)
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
	return EnforceWorktreeDiffScopeWithOptions(ctx, worktreePath, baseRevision, scope, DiffScopeOptions{})
}

// EnforceWorktreeDiffScopeWithOptions compares the worktree against baseRevision excluding opts.IgnoreGlobs
// and enforces AllowedFiles with opts.AutoPairSidecarExts (default [".meta"]).
func EnforceWorktreeDiffScopeWithOptions(ctx context.Context, worktreePath, baseRevision, scope string, opts DiffScopeOptions) (DiffScopeResult, error) {
	base := strings.TrimSpace(baseRevision)
	if base == "" || strings.HasPrefix(base, "snap:") {
		base = "HEAD"
	}
	changed, err := ListWorktreeChangedFilesWithOptions(ctx, worktreePath, base, opts.IgnoreGlobs)
	if err != nil {
		return DiffScopeResult{BaseRevision: base}, err
	}
	return evaluateDiffScopeWithOptions(base, changed, scope, opts)
}

// CaptureWorktreeTreeSHAWithOptions captures the canonical worktree revision and git tree SHA
// while excluding ignoreGlobs, allowing accurate tree-to-tree diff scoping on dirty in-place dev branches.
func CaptureWorktreeTreeSHAWithOptions(ctx context.Context, worktreePath string, ignoreGlobs []string) (rev string, treeSHA string, err error) {
	snap, err := captureWorktreeSnapshotWithOptions(ctx, worktreePath, ignoreGlobs)
	if err != nil {
		return "", "", err
	}
	return snap.Revision, snap.TreeSHA, nil
}

// ListWorktreeChangedFilesAgainstTreeWithOptions returns all non-ignored files changed between
// baseTreeSHA (a 40-char git tree or commit SHA) and the current worktree snapshot.
func ListWorktreeChangedFilesAgainstTreeWithOptions(ctx context.Context, worktreePath, baseTreeSHA string, ignoreGlobs []string) ([]string, error) {
	base := strings.TrimSpace(baseTreeSHA)
	if base == "" || strings.HasPrefix(base, "snap:") {
		return ListWorktreeChangedFilesWithOptions(ctx, worktreePath, base, ignoreGlobs)
	}
	curSnap, err := captureWorktreeSnapshotWithOptions(ctx, worktreePath, ignoreGlobs)
	if err != nil {
		return nil, err
	}
	diffOut, err := runGitCommand(ctx, worktreePath, "diff-tree", "-r", "-M", "--name-status", "-z", base, curSnap.TreeSHA)
	if err != nil {
		return nil, fmt.Errorf("git diff-tree %s %s: %w", base, curSnap.TreeSHA, err)
	}
	seen := make(map[string]struct{})
	for _, p := range parseNameStatusZ(diffOut) {
		norm := normalizeRepoPath(p)
		if norm != "" && !MatchesAnyIgnoreGlob(norm, ignoreGlobs) {
			seen[norm] = struct{}{}
		}
	}
	out := make([]string, 0, len(seen))
	for p := range seen {
		out = append(out, p)
	}
	sort.Strings(out)
	return out, nil
}

// EnforceWorktreeScopeAgainstTreeWithOptions compares the current worktree snapshot against baseTreeSHA
// (avoiding fallback to HEAD when a dirty in-place branch already has prior guilds' uncommitted edits).
func EnforceWorktreeScopeAgainstTreeWithOptions(ctx context.Context, worktreePath, baseTreeSHA, scope string, opts DiffScopeOptions) (DiffScopeResult, error) {
	base := strings.TrimSpace(baseTreeSHA)
	if base == "" || strings.HasPrefix(base, "snap:") {
		return EnforceWorktreeDiffScopeWithOptions(ctx, worktreePath, base, scope, opts)
	}
	curSnap, err := captureWorktreeSnapshotWithOptions(ctx, worktreePath, opts.IgnoreGlobs)
	if err != nil {
		return DiffScopeResult{BaseRevision: base}, err
	}
	return EnforceTreeDiffScopeWithOptions(ctx, worktreePath, base, curSnap.TreeSHA, scope, opts)
}

// EnforceTreeDiffScope compares treeSHA against baseRevision using git diff-tree
// and enforces AllowedFiles before commit creation.
func EnforceTreeDiffScope(ctx context.Context, worktreePath, baseRevision, treeSHA, scope string) (DiffScopeResult, error) {
	return EnforceTreeDiffScopeWithOptions(ctx, worktreePath, baseRevision, treeSHA, scope, DiffScopeOptions{})
}

// EnforceTreeDiffScopeWithOptions compares treeSHA against baseRevision excluding opts.IgnoreGlobs
// and enforces AllowedFiles with opts.AutoPairSidecarExts.
func EnforceTreeDiffScopeWithOptions(ctx context.Context, worktreePath, baseRevision, treeSHA, scope string, opts DiffScopeOptions) (DiffScopeResult, error) {
	worktreePath = strings.TrimSpace(worktreePath)
	if worktreePath == "" {
		return DiffScopeResult{}, errors.New("worktree path is required")
	}
	base := strings.TrimSpace(baseRevision)
	if base == "" || strings.HasPrefix(base, "snap:") {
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
		if norm != "" && !MatchesAnyIgnoreGlob(norm, opts.IgnoreGlobs) {
			seen[norm] = struct{}{}
		}
	}
	changed := make([]string, 0, len(seen))
	for p := range seen {
		changed = append(changed, p)
	}
	sort.Strings(changed)

	return evaluateDiffScopeWithOptions(base, changed, scope, opts)
}

func evaluateDiffScope(base string, changed []string, scope string) (DiffScopeResult, error) {
	return evaluateDiffScopeWithOptions(base, changed, scope, DiffScopeOptions{})
}

func evaluateDiffScopeWithOptions(base string, changed []string, scope string, opts DiffScopeOptions) (DiffScopeResult, error) {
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
	violating := CheckAllowedFilesWithSidecars(changed, allowed, opts.effectiveSidecarExts())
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
	return VerifyWorktreeRevisionWithOptions(ctx, worktreePath, expectedRevision, nil)
}

// VerifyWorktreeRevisionWithOptions checks worktree revision while excluding ignoreGlobs from snapshot drift.
func VerifyWorktreeRevisionWithOptions(ctx context.Context, worktreePath, expectedRevision string, ignoreGlobs []string) (actualRevision string, drifted bool, err error) {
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

	rev, _, revErr := ComputeWorktreeRevisionWithOptions(ctx, trimmedPath, ignoreGlobs)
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

func matchesAnyAllowedPatternWithSidecars(file string, patterns, sidecarExts []string) bool {
	if matchesAnyAllowedPattern(file, patterns) {
		return true
	}
	if len(sidecarExts) == 0 {
		return false
	}
	lowerFile := strings.ToLower(file)
	for _, ext := range sidecarExts {
		lowerExt := strings.ToLower(ext)
		if len(file) <= len(ext) || !strings.HasSuffix(lowerFile, lowerExt) {
			continue
		}
		actualExt := file[len(file)-len(ext):]
		basePath := file[:len(file)-len(ext)]
		for _, rawPat := range patterns {
			pat := normalizeRepoPath(rawPat)
			if pat == "" {
				continue
			}
			// Direct <allowed_pattern><ext> pairing (e.g. "Assets/Scripts/*.cs" -> "Assets/Scripts/*.cs.meta").
			if matchesAllowedPattern(file, pat+actualExt) {
				return true
			}
			// Base asset/folder pairing (e.g. "Assets/Scripts/**" or "Assets/Scripts/" allows "Assets/Scripts.meta").
			if matchesAllowedPattern(basePath, pat) {
				return true
			}
			dirPrefix := patternTargetDirectory(pat)
			if dirPrefix != "" && basePath == dirPrefix {
				return true
			}
			if dirPrefix != "" && strings.Contains(pat, "**") && strings.HasPrefix(basePath, dirPrefix+"/") && path.Ext(basePath) == "" {
				return true
			}
		}
	}
	return false
}

func patternTargetDirectory(pat string) string {
	trimmed := strings.TrimSuffix(strings.TrimSuffix(strings.TrimSuffix(pat, "/**"), "/*"), "/")
	if trimmed == "" || trimmed == "." || trimmed == "*" || trimmed == "**" {
		return ""
	}
	if !strings.ContainsAny(trimmed, "*?[") {
		return trimmed
	}
	segs := strings.Split(trimmed, "/")
	var staticSegs []string
	for _, seg := range segs {
		if strings.ContainsAny(seg, "*?[") {
			break
		}
		staticSegs = append(staticSegs, seg)
	}
	if len(staticSegs) == 0 {
		return ""
	}
	return strings.Join(staticSegs, "/")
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
