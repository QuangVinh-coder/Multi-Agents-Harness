package daemon

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
)

type harnessMergeResolution struct {
	request            harnessloop.InitialExecRequest
	runExecutor        func(context.Context, harnessloop.InitialExecRequest) error
	unityYAMLMergePath string
}

var binaryMergeAssetExts = map[string]bool{
	".blend":  true,
	".blend1": true,
	".fbx":    true,
	".glb":    true,
	".png":    true,
	".jpg":    true,
	".jpeg":   true,
	".tga":    true,
	".exr":    true,
	".hdr":    true,
	".psd":    true,
	".kra":    true,
	".wav":    true,
	".ogg":    true,
	".mp3":    true,
	".flac":   true,
	".mp4":    true,
	".mov":    true,
	".ttf":    true,
	".otf":    true,
	".dll":    true,
	".exe":    true,
	".so":     true,
	".dylib":  true,
	".a":      true,
	".lib":    true,
}

func isBinaryMergeAssetPath(file string) bool {
	return binaryMergeAssetExts[strings.ToLower(filepath.Ext(strings.TrimSpace(file)))]
}

func hasGitConflictMarkers(data []byte) bool {
	for line := range bytes.SplitSeq(data, []byte{'\n'}) {
		if len(line) >= 7 && bytes.Count(line[:7], line[:1]) == 7 && bytes.ContainsRune([]byte("<|=>"), rune(line[0])) {
			return true
		}
	}
	return false
}

func checkMergeConflictAllowedFiles(files, allowed []string) []string {
	var violations []string
	for _, f := range files {
		if len(harnessloop.CheckAllowedFiles([]string{f}, allowed)) == 0 {
			continue
		}
		if strings.HasSuffix(strings.ToLower(f), ".meta") {
			base := f[:len(f)-len(".meta")]
			if base != "" && len(harnessloop.CheckAllowedFiles([]string{base}, allowed)) == 0 {
				continue
			}
		}
		violations = append(violations, f)
	}
	return violations
}

func resolveUnityYAMLMergeBinary(override string) string {
	for _, cand := range []string{strings.TrimSpace(override), strings.TrimSpace(os.Getenv("UNITY_YAML_MERGE"))} {
		if cand == "" {
			continue
		}
		if info, err := os.Stat(cand); err == nil && !info.IsDir() {
			return cand
		}
	}
	names := []string{"UnityYAMLMerge"}
	if runtime.GOOS == "windows" {
		names = []string{"UnityYAMLMerge.exe", "UnityYAMLMerge"}
	}
	for _, name := range names {
		if found, err := exec.LookPath(name); err == nil && found != "" {
			return found
		}
	}
	if runtime.GOOS == "windows" {
		patterns := []string{
			`C:\Program Files\Unity\Hub\Editor\*\Editor\Data\Tools\UnityYAMLMerge.exe`,
			`D:\Program Files\Unity\Hub\Editor\*\Editor\Data\Tools\UnityYAMLMerge.exe`,
			`D:\Unity\Hub\Editor\*\Editor\Data\Tools\UnityYAMLMerge.exe`,
			`C:\Program Files\Unity*\Editor\Data\Tools\UnityYAMLMerge.exe`,
		}
		var matches []string
		for _, pat := range patterns {
			if found, err := filepath.Glob(pat); err == nil {
				matches = append(matches, found...)
			}
		}
		sort.Sort(sort.Reverse(sort.StringSlice(matches)))
		for _, m := range matches {
			if info, err := os.Stat(m); err == nil && !info.IsDir() {
				return m
			}
		}
	}
	return ""
}

func isUnityYAMLAssetPath(file string) bool {
	switch strings.ToLower(filepath.Ext(strings.TrimSpace(file))) {
	case ".unity", ".prefab":
		return true
	default:
		return false
	}
}

func tryPremergeUnityYAMLConflicts(ctx context.Context, worktreePath, mergeToolPath string, files []string) error {
	var unityFiles []string
	for _, f := range files {
		if isUnityYAMLAssetPath(f) {
			unityFiles = append(unityFiles, f)
		}
	}
	if len(unityFiles) == 0 {
		return nil
	}
	bin := resolveUnityYAMLMergeBinary(mergeToolPath)
	if bin == "" {
		return nil
	}
	gitBlob := func(stage int, file string) ([]byte, bool, error) {
		spec := fmt.Sprintf(":%d:%s", stage, file)
		cmd := exec.CommandContext(ctx, "git", "-C", worktreePath, "cat-file", "-p", spec)
		out, err := cmd.Output()
		if err != nil {
			if stage == 1 {
				// AA (add/add) conflicts have no common ancestor blob at stage 1.
				return nil, false, nil
			}
			return nil, false, fmt.Errorf("git cat-file %s: %w", spec, err)
		}
		return out, true, nil
	}
	for _, file := range unityFiles {
		baseBytes, _, err := gitBlob(1, file)
		if err != nil {
			return err
		}
		oursBytes, _, err := gitBlob(2, file)
		if err != nil {
			return err
		}
		theirsBytes, _, err := gitBlob(3, file)
		if err != nil {
			return err
		}
		tmpDir, err := os.MkdirTemp("", "ao-unityyamlmerge-*")
		if err != nil {
			return err
		}
		ext := filepath.Ext(file)
		basePath := filepath.Join(tmpDir, "base"+ext)
		theirsPath := filepath.Join(tmpDir, "theirs"+ext)
		oursPath := filepath.Join(tmpDir, "ours"+ext)
		mergedPath := filepath.Join(tmpDir, "merged"+ext)
		writeErr := errors.Join(
			os.WriteFile(basePath, baseBytes, 0o600),
			os.WriteFile(theirsPath, theirsBytes, 0o600),
			os.WriteFile(oursPath, oursBytes, 0o600),
			os.WriteFile(mergedPath, oursBytes, 0o600),
		)
		if writeErr != nil {
			_ = os.RemoveAll(tmpDir)
			return writeErr
		}
		cmd := exec.CommandContext(ctx, bin, "merge", "-p", basePath, theirsPath, oursPath, mergedPath)
		cmdErr := cmd.Run()
		mergedData, readErr := os.ReadFile(mergedPath)
		_ = os.RemoveAll(tmpDir)
		if readErr != nil || len(mergedData) == 0 || !utf8.Valid(mergedData) || bytes.Contains(mergedData, []byte{0}) {
			continue
		}
		targetPath := filepath.Join(worktreePath, filepath.FromSlash(file))
		if cmdErr == nil && !hasGitConflictMarkers(mergedData) {
			if err := os.WriteFile(targetPath, mergedData, 0o644); err != nil {
				return err
			}
			continue
		}
		if hasGitConflictMarkers(mergedData) {
			if err := os.WriteFile(targetPath, mergedData, 0o644); err != nil {
				return err
			}
		}
	}
	return nil
}

// resolveHarnessMergeConflict hands text/YAML conflicts (`UU` and `AA`) to UnityYAMLMerge (when available
// for `.unity`/`.prefab`) and the locked Executor, allows companion `.meta` sidecar updates, and fails
// closed preserving data on binary `.blend`/`.fbx` assets.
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
		file := entry[3:]
		switch entry[:2] {
		case "UU", "AA":
			if isBinaryMergeAssetPath(file) {
				return true, fmt.Errorf("binary asset conflict cannot be auto-merged; failing closed to preserve data: %s", file)
			}
			allowedFiles[file] = true
			req.MergeConflictFiles = append(req.MergeConflictFiles, file)
		case "DD", "AU", "UD", "UA", "DU":
			if isBinaryMergeAssetPath(file) {
				return true, fmt.Errorf("binary asset conflict cannot be auto-merged; failing closed to preserve data: %s", file)
			}
			return true, fmt.Errorf("automatic resolution requires a both-modified or both-added text conflict: %s", file)
		default:
			if entry[1] != ' ' {
				return false, fmt.Errorf("unexpected unstaged integration change: %s", file)
			}
		}
	}
	if len(req.MergeConflictFiles) == 0 {
		return false, errors.New("no conflicted files to resolve")
	}
	if violations := checkMergeConflictAllowedFiles(req.MergeConflictFiles, allowed); len(violations) != 0 {
		return true, fmt.Errorf("conflicts outside integration Grant: %s", strings.Join(violations, ", "))
	}
	companionMetaFiles := map[string]bool{}
	for _, f := range req.MergeConflictFiles {
		if !strings.HasSuffix(strings.ToLower(f), ".meta") {
			meta := f + ".meta"
			if !allowedFiles[meta] {
				companionMetaFiles[meta] = true
				allowedFiles[meta] = true
			}
		}
	}
	index, err := git("ls-files", "--stage", "-z")
	if err != nil {
		return false, err
	}
	for _, entry := range strings.Split(strings.TrimSuffix(index, "\x00"), "\x00") {
		meta, file, _ := strings.Cut(entry, "\t")
		if allowedFiles[file] && !companionMetaFiles[file] && !strings.HasPrefix(meta, "100644 ") && !strings.HasPrefix(meta, "100755 ") {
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
			return false, fmt.Errorf("binary or non-UTF-8 conflict file cannot be auto-merged; failing closed to preserve data: %s", file)
		}
		return hasGitConflictMarkers(data), nil
	}
	for _, file := range req.MergeConflictFiles {
		markers, err := readMarkers(file)
		if err != nil {
			return true, err
		}
		if !markers {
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
	commitVerifiedMerge := func(filesToStage []string) (bool, error) {
		if _, err := git(append([]string{"add", "--"}, filesToStage...)...); err != nil {
			return false, err
		}
		if _, err := git(append([]string{"diff", "--cached", "--check", "--"}, filesToStage...)...); err != nil {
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
		if cleanStatus, err := git("status", "--porcelain"); err != nil || cleanStatus != "" {
			return false, errors.New("integration worktree changed while committing conflict resolution")
		}
		return true, nil
	}

	// Attempt UnityYAMLMerge smart pre-merge on `.unity` / `.prefab` conflicts before spending an Executor turn.
	if err := tryPremergeUnityYAMLConflicts(ctx, req.WorktreePath, resolution.unityYAMLMergePath, req.MergeConflictFiles); err != nil {
		return true, err
	}
	stillConflicted := false
	for _, file := range req.MergeConflictFiles {
		markers, err := readMarkers(file)
		if err != nil {
			return false, err
		}
		stillConflicted = stillConflicted || markers
	}
	if !stillConflicted {
		return commitVerifiedMerge(req.MergeConflictFiles)
	}
	if resolution.runExecutor == nil {
		return true, errors.New("conflicts remain and no Executor resolver is configured")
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
		} {
			if out, err := git(check.args...); err != nil || out != check.want {
				return false, fmt.Errorf("unexpected change during conflict resolution (%s)", strings.Join(check.args, " "))
			}
		}
		othersOut, err := git("ls-files", "--others", "--exclude-standard", "-z")
		if err != nil {
			return false, fmt.Errorf("unexpected change during conflict resolution (ls-files --others --exclude-standard -z)")
		}
		touchedMeta := map[string]bool{}
		for _, file := range strings.Split(strings.TrimSuffix(othersOut, "\x00"), "\x00") {
			if file == "" {
				continue
			}
			if !companionMetaFiles[file] {
				return false, fmt.Errorf("unexpected change during conflict resolution (ls-files --others --exclude-standard -z): %s", file)
			}
			touchedMeta[file] = true
		}
		changed, err := git("diff", "--name-only", "--no-renames", "-z")
		if err != nil {
			return false, err
		}
		for _, file := range strings.Split(strings.TrimSuffix(changed, "\x00"), "\x00") {
			if file == "" {
				continue
			}
			if !allowedFiles[file] {
				return false, fmt.Errorf("unexpected edit outside conflict files: %s", file)
			}
			if companionMetaFiles[file] {
				touchedMeta[file] = true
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
		filesToStage := slices.Clone(req.MergeConflictFiles)
		for meta := range companionMetaFiles {
			if !touchedMeta[meta] {
				continue
			}
			markers, err := readMarkers(meta)
			if err != nil {
				return false, err
			}
			unresolved = unresolved || markers
			filesToStage = append(filesToStage, meta)
		}
		sort.Strings(filesToStage)
		if unresolved {
			if req.ShouldStop != nil && req.ShouldStop() {
				return true, harnessloop.ErrCutoffReached
			}
			continue
		}
		return commitVerifiedMerge(filesToStage)
	}
	return true, errors.New("conflicts remain after the automatic resolution limit (2 attempts per batch)")
}
