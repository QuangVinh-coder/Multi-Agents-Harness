package harnessloop

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"path"
	"path/filepath"
	"sort"
	"strings"
)

// gitState is what Git knows about a folder apart from its files. Nothing here is ever changed by an undo but the
// staging area, which goes back to the bytes of the index file.
type gitState struct {
	Head       string `json:"head"`
	Branch     string `json:"branch,omitempty"`
	IndexState string `json:"indexState"`
	IndexPath  string `json:"indexPath"`
	Stash      string `json:"stash,omitempty"`
	// HeadMoves counts the entries of HEAD's log, which tells the commits of a task from older ones.
	HeadMoves int `json:"headMoves"`
}

func snapshotGit(ctx context.Context, root string, stdin []byte, args ...string) ([]byte, error) {
	return runGitCommandWithInput(ctx, root, []string{"GIT_OPTIONAL_LOCKS=0"}, stdin, append([]string{"-c", "core.longpaths=true", "-c", "core.quotepath=false"}, args...)...)
}

// readGitState returns the tracked files (folded name -> name) together with the rest of Git's state.
func readGitState(ctx context.Context, root string) (map[string]string, gitState, error) {
	var st gitState
	head, err := snapshotGit(ctx, root, nil, "rev-parse", "HEAD")
	if err != nil {
		return nil, st, fmt.Errorf("read HEAD of %s: %w", root, err)
	}
	st.Head = strings.TrimSpace(string(head))
	if ref, err := snapshotGit(ctx, root, nil, "symbolic-ref", "--short", "-q", "HEAD"); err == nil {
		st.Branch = strings.TrimSpace(string(ref))
	}
	index, err := snapshotGit(ctx, root, nil, "ls-files", "-s", "-v", "-z")
	if err != nil {
		return nil, st, fmt.Errorf("read the staging area of %s: %w", root, err)
	}
	st.IndexState = sha256Hex(string(index))
	indexPath, err := snapshotGit(ctx, root, nil, "rev-parse", "--git-path", "index")
	if err != nil {
		return nil, st, fmt.Errorf("find the staging area of %s: %w", root, err)
	}
	if st.IndexPath = filepath.FromSlash(strings.TrimSpace(string(indexPath))); !filepath.IsAbs(st.IndexPath) {
		st.IndexPath = filepath.Join(root, st.IndexPath)
	}
	if stash, err := snapshotGit(ctx, root, nil, "rev-parse", "--verify", "-q", "refs/stash"); err == nil {
		st.Stash = strings.TrimSpace(string(stash))
	}
	st.HeadMoves = len(headLog(ctx, root))
	tracked := map[string]string{}
	for _, line := range bytes.Split(index, []byte{0}) {
		if _, name, ok := strings.Cut(string(line), "\t"); ok {
			tracked[foldName(name)] = name
		}
	}
	return tracked, st, nil
}

func headLog(ctx context.Context, root string) []string {
	out, err := snapshotGit(ctx, root, nil, "log", "-g", "--format=%H", "HEAD", "--")
	if err != nil {
		return nil
	}
	return strings.Fields(string(out))
}

// commitsSince lists commits that came into being in this folder after start and stay where they are.
func commitsSince(ctx context.Context, root string, start gitState) []string {
	_, now, err := readGitState(ctx, root)
	if err != nil {
		return nil
	}
	tips := []string{now.Head}
	if moves := headLog(ctx, root); len(moves) > start.HeadMoves {
		tips = append(tips, moves[:len(moves)-start.HeadMoves]...)
	}
	if now.Stash != "" && now.Stash != start.Stash {
		tips = append(tips, now.Stash)
	}
	args := append([]string{"rev-list", "--max-count=200"}, tips...)
	args = append(args, "^"+start.Head)
	if start.Stash != "" {
		args = append(args, "^"+start.Stash)
	}
	out, err := snapshotGit(ctx, root, nil, append(args, "--")...)
	if err != nil {
		return nil
	}
	return strings.Fields(string(out))
}

// findIgnored asks Git which untracked files it ignores. A question Git does not answer counts as "not ignored":
// the file is copied then. Folders that are repositories of their own are asked in their own name.
func findIgnored(ctx context.Context, root string, entries []folderEntry, tracked map[string]string) map[string]bool {
	repos := []string{""}
	for _, e := range entries {
		if strings.EqualFold(path.Base(e.Path), ".git") && e.Path != ".git" {
			repos = append(repos, path.Dir(e.Path))
		}
	}
	sort.Strings(repos)
	repoOf := func(rel string) string {
		for i := len(repos) - 1; i > 0; i-- {
			if strings.HasPrefix(rel, repos[i]+"/") {
				return repos[i]
			}
		}
		return ""
	}
	type repoFiles struct{ dirs, files []string }
	groups := map[string]*repoFiles{}
	for _, repo := range repos {
		groups[repo] = &repoFiles{}
	}
	for _, e := range entries {
		group := groups[repoOf(e.Path)]
		if e.Kind == entryDir {
			group.dirs = append(group.dirs, e.Path)
		} else {
			group.files = append(group.files, e.Path)
		}
	}
	ignored := map[string]bool{}
	underIgnored := func(rel string) bool {
		for dir := path.Dir(rel); dir != "."; dir = path.Dir(dir) {
			if ignored[foldName(dir)] {
				return true
			}
		}
		return false
	}
	for _, repo := range repos {
		known := tracked
		if repo != "" {
			if ignored[foldName(repo)] || underIgnored(repo) {
				for _, rel := range append(groups[repo].dirs, groups[repo].files...) {
					ignored[foldName(rel)] = true
				}
				continue
			}
			known = trackedInNestedRepo(ctx, root, repo)
		}
		for _, names := range [][]string{groups[repo].dirs, groups[repo].files} {
			var ask []string
			for _, rel := range names {
				if _, isTracked := known[foldName(rel)]; isTracked || strings.EqualFold(path.Base(rel), ".git") {
					continue
				}
				if underIgnored(rel) {
					ignored[foldName(rel)] = true
					continue
				}
				ask = append(ask, rel)
			}
			for _, rel := range askIgnored(ctx, root, repo, ask) {
				ignored[foldName(rel)] = true
			}
		}
	}
	return ignored
}

func trackedInNestedRepo(ctx context.Context, root, repo string) map[string]string {
	out := map[string]string{}
	list, err := snapshotGit(ctx, onDisk(root, repo), nil, "ls-files", "-z")
	if err != nil {
		return out
	}
	for _, name := range strings.Split(string(list), "\x00") {
		if name != "" {
			out[foldName(repo+"/"+name)] = repo + "/" + name
		}
	}
	return out
}

func askIgnored(ctx context.Context, root, repo string, names []string) []string {
	if len(names) == 0 {
		return nil
	}
	prefix := ""
	if repo != "" {
		prefix = repo + "/"
	}
	var question bytes.Buffer
	for _, rel := range names {
		question.WriteString(strings.TrimPrefix(rel, prefix))
		question.WriteByte(0)
	}
	out, err := snapshotGit(ctx, onDisk(root, repo), question.Bytes(), "check-ignore", "-z", "--stdin")
	var exit *exec.ExitError
	if err != nil && errors.As(err, &exit) && exit.ExitCode() == 1 {
		return nil // Git's way to say "none of them"
	}
	if err != nil {
		return nil
	}
	var ignored []string
	for _, name := range strings.Split(string(out), "\x00") {
		if name != "" {
			ignored = append(ignored, prefix+name)
		}
	}
	return ignored
}
