package harnessloop

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	entryFile = "file"
	entryDir  = "dir"
	entryLink = "link"

	// Why an entry is known by name only.
	nameOnlySecret  = "secret"
	nameOnlyIgnored = "ignored"
	nameOnlyGitData = "git"
	nameOnlySpecial = "special"

	undoTempPrefix = ".ao-undo-tmp-"
)

// ErrTaskSnapshotImpossible stops a task before its first write: a file cannot be kept, so it could not be put back.
var ErrTaskSnapshotImpossible = errors.New("the folder cannot be kept safe for this task")

// unreadableError names the file or folder that could not be read.
type unreadableError struct {
	path string
	err  error
}

func (e *unreadableError) Error() string {
	return fmt.Sprintf("%v: cannot read %s: %v", ErrTaskSnapshotImpossible, e.path, e.err)
}

func (e *unreadableError) Unwrap() error { return ErrTaskSnapshotImpossible }

type fileStamp struct {
	Size, MTime, CTime int64
	Attr               uint32
	IsDir              bool
}

// folderEntry is one name in a folder. Hash names the stored bytes; an entry without a hash is known by name only.
type folderEntry struct {
	Path  string `json:"p"`
	Kind  string `json:"k"`
	Hash  string `json:"h,omitempty"`
	Why   string `json:"w,omitempty"`
	Size  int64  `json:"s,omitempty"`
	MTime int64  `json:"m,omitempty"`
	Attr  uint32 `json:"a,omitempty"`
	// IsDir says that a link points like a folder, which Windows has to know to write it back.
	IsDir bool `json:"d,omitempty"`

	stamp  fileStamp
	readAt int64
}

// folderManifest is the list of everything in a folder at one moment.
type folderManifest struct {
	Folder    string        `json:"folder"`
	Spec      folderSpec    `json:"spec"`
	Git       gitState      `json:"git"`
	IndexHash string        `json:"indexHash,omitempty"`
	Entries   []folderEntry `json:"entries"`
}

func (m *folderManifest) byName() map[string]*folderEntry {
	out := make(map[string]*folderEntry, len(m.Entries))
	for i := range m.Entries {
		out[foldName(m.Entries[i].Path)] = &m.Entries[i]
	}
	return out
}

// state is one value for everything that counts as "the folder": HEAD, the staging area, every name and every stored byte.
func (m *folderManifest) state() string {
	h := sha256.New()
	fmt.Fprintf(h, "%s\x00%s\x00", m.Git.Head, m.Git.IndexState)
	for _, e := range m.Entries {
		if e.Kind != entryDir {
			fmt.Fprintf(h, "%s\x00%s\x00%s\x00", e.Path, e.Kind, e.Hash)
		}
	}
	return hex.EncodeToString(h.Sum(nil))
}

// isSecretFileName reports the names that are listed but never copied.
func isSecretFileName(name string) bool {
	low := strings.ToLower(path.Base(name))
	return strings.HasPrefix(low, ".env") || strings.HasPrefix(low, ".dev.vars") || low == "mcp_config.json" ||
		strings.HasSuffix(low, ".pem") || strings.HasSuffix(low, ".key") || strings.HasSuffix(low, ".pfx")
}

// wholeFolderGlobs keeps the patterns that name a whole folder ("Library/**"); "*.blend1" names files and is dropped.
func wholeFolderGlobs(globs []string) []string {
	var out []string
	for _, raw := range globs {
		if g := normalizeRepoPath(raw); strings.HasSuffix(g, "/**") || strings.HasSuffix(g, "/") {
			out = append(out, strings.TrimSuffix(strings.TrimSuffix(g, "**"), "/")+"/**")
		}
	}
	return out
}

func inBuildFolder(rel string, buildGlobs []string) bool {
	for dir := path.Dir(rel); dir != "."; dir = path.Dir(dir) {
		if MatchesAnyIgnoreGlob(dir, buildGlobs) {
			return true
		}
	}
	return false
}

func onDisk(root, rel string) string { return filepath.Join(root, filepath.FromSlash(rel)) }

func nothingThere(root, rel string) bool {
	_, err := os.Lstat(diskPath(onDisk(root, rel)))
	return errors.Is(err, fs.ErrNotExist)
}

// folderSpec says what is watched in a folder: everything but whole build folders, and which ignored files are copied.
type folderSpec struct {
	BuildGlobs  []string `json:"buildGlobs,omitempty"`
	Scope       []string `json:"scope,omitempty"`
	SidecarExts []string `json:"sidecarExts,omitempty"`
	// SkipDir is the Harness data folder, should it lie inside the project.
	SkipDir string `json:"skipDir,omitempty"`
}

func (s folderSpec) covers(rel string) bool {
	low := strings.ToLower(rel)
	for _, pat := range s.Scope {
		if low == strings.ToLower(pat) || matchesAnyAllowedPatternWithSidecars(low, []string{strings.ToLower(pat)}, s.SidecarExts) {
			return true
		}
	}
	return false
}

// walkFolder lists a folder without ever following a link. Build folders and .git are left out; a .git below the
// top belongs to another repository and is listed by name, unless openGit says that it came with the task.
func walkFolder(root string, spec folderSpec, openGit func(rel string) bool) ([]folderEntry, error) {
	var out []folderEntry
	seen := map[string]string{}
	var walk func(rel string) error
	walk = func(rel string) error {
		items, err := os.ReadDir(diskPath(onDisk(root, rel)))
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return &unreadableError{rel, err}
		}
		for _, item := range items {
			child := item.Name()
			if rel != "" {
				child = rel + "/" + item.Name()
			}
			isGit := strings.EqualFold(item.Name(), ".git")
			if isGit && rel == "" {
				continue
			}
			info, err := item.Info()
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			if err != nil {
				return &unreadableError{child, err}
			}
			full := onDisk(root, child)
			e := folderEntry{Path: child, Kind: entryFile, Size: info.Size(), MTime: info.ModTime().UnixNano()}
			descend := false
			switch mode := info.Mode(); {
			case isLinkMode(full, mode):
				st, _ := statFile(full)
				e = folderEntry{Path: child, Kind: entryLink, IsDir: st.IsDir}
			case mode.IsDir():
				if MatchesAnyIgnoreGlob(child, spec.BuildGlobs) || (spec.SkipDir != "" && foldName(full) == foldName(spec.SkipDir)) {
					continue
				}
				e = folderEntry{Path: child, Kind: entryDir}
				if isGit && (openGit == nil || !openGit(child)) {
					e.Why = nameOnlyGitData
				} else {
					descend = true
				}
			case mode&(fs.ModeNamedPipe|fs.ModeSocket|fs.ModeDevice|fs.ModeCharDevice) != 0:
				e.Why = nameOnlySpecial
			}
			if other, dup := seen[foldName(child)]; dup {
				return fmt.Errorf("%w: %q and %q differ only in capital letters", ErrTaskSnapshotImpossible, other, child)
			}
			seen[foldName(child)] = child
			out = append(out, e)
			if descend {
				if err := walk(child); err != nil {
					return err
				}
			}
		}
		return nil
	}
	err := walk("")
	return out, err
}

// takeState reads the whole folder. With keep set the bytes are stored as well, so that they can be put back.
func (t *TaskSnapshots) takeState(ctx context.Context, root string, spec folderSpec, keep bool) (*folderManifest, error) {
	m := &folderManifest{Folder: root, Spec: spec}
	entries, err := walkFolder(root, spec, nil)
	if err != nil {
		return nil, err
	}
	tracked, state, err := readGitState(ctx, root)
	if err != nil {
		return nil, err
	}
	m.Git = state
	entries = addTrackedBuildFiles(root, spec, entries, tracked)
	markNameOnly(ctx, root, spec, entries, tracked)
	if err := t.checkLimits(entries); err != nil {
		return nil, err
	}
	if m.Entries, err = t.readEntries(ctx, root, entries, keep); err != nil {
		return nil, err
	}
	sort.Slice(m.Entries, func(i, j int) bool { return m.Entries[i].Path < m.Entries[j].Path })
	if keep && state.IndexPath != "" {
		if m.IndexHash, _, err = t.storeFile(state.IndexPath); errors.Is(err, fs.ErrNotExist) && nothingThere(filepath.Dir(state.IndexPath), "index") {
			m.IndexHash, err = "", nil
		}
	}
	return m, err
}

func addTrackedBuildFiles(root string, spec folderSpec, entries []folderEntry, tracked map[string]string) []folderEntry {
	for _, rel := range tracked {
		if !inBuildFolder(rel, spec.BuildGlobs) || !parentsAreRealFolders(root, rel) {
			continue
		}
		if st, err := statFile(onDisk(root, rel)); !errors.Is(err, fs.ErrNotExist) && !st.IsDir {
			entries = append(entries, folderEntry{Path: rel, Kind: entryFile, Size: st.Size, MTime: st.MTime})
		}
	}
	return entries
}

// markNameOnly decides which files are known by name only: secrets, and what Git ignores outside of the task's scope.
func markNameOnly(ctx context.Context, root string, spec folderSpec, entries []folderEntry, tracked map[string]string) {
	ignored := findIgnored(ctx, root, entries, tracked)
	seeHiddenAppFiles(ctx, root, ignored)
	for i := range entries {
		e := &entries[i]
		if e.Kind != entryFile || e.Why != "" {
			continue
		}
		if isSecretFileName(e.Path) {
			e.Why = nameOnlySecret
		} else if ignored[foldName(e.Path)] && !spec.covers(e.Path) {
			e.Why = nameOnlyIgnored
		}
	}
}

func (t *TaskSnapshots) checkLimits(entries []folderEntry) error {
	var total int64
	var largest *folderEntry
	for i := range entries {
		e := &entries[i]
		if e.Kind != entryFile || e.Why != "" {
			continue
		}
		if e.Size > t.MaxFileBytes {
			return fmt.Errorf("%w: %s is %s, more than the limit of %s for one file", ErrTaskSnapshotImpossible, e.Path, byteSize(e.Size), byteSize(t.MaxFileBytes))
		}
		total += e.Size
		if largest == nil || e.Size > largest.Size {
			largest = e
		}
	}
	if total > t.MaxTotalBytes {
		return fmt.Errorf("%w: its files are %s together, more than the limit of %s; the largest is %s (%s)",
			ErrTaskSnapshotImpossible, byteSize(total), byteSize(t.MaxTotalBytes), largest.Path, byteSize(largest.Size))
	}
	return nil
}

func byteSize(n int64) string {
	if n >= 1<<20 {
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	}
	return fmt.Sprintf("%d bytes", n)
}

// readEntries fills in the hash of every copied entry, several files at a time. Names that vanished meanwhile are dropped.
func (t *TaskSnapshots) readEntries(ctx context.Context, root string, entries []folderEntry, keep bool) ([]folderEntry, error) {
	cache := t.loadHashCache(root)
	errs := severalAtOnce(len(entries), func(i int) error {
		if entries[i].Why != "" || entries[i].Kind == entryDir || ctx.Err() != nil {
			return nil
		}
		return t.readEntry(root, &entries[i], cache, keep)
	})
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	kept := entries[:0]
	for i := range entries {
		if errors.Is(errs[i], fs.ErrNotExist) && nothingThere(root, entries[i].Path) {
			continue
		}
		if errs[i] != nil {
			return nil, &unreadableError{entries[i].Path, errs[i]}
		}
		kept = append(kept, entries[i])
	}
	t.saveHashCache(root, cache, kept)
	return kept, nil
}

func severalAtOnce(n int, do func(i int) error) []error {
	errs := make([]error, n)
	work := make(chan int)
	var wg sync.WaitGroup
	for range min(8, n) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range work {
				errs[i] = do(i)
			}
		}()
	}
	for i := range n {
		work <- i
	}
	close(work)
	wg.Wait()
	return errs
}

func (t *TaskSnapshots) readEntry(root string, e *folderEntry, cache *hashCache, keep bool) error {
	full := onDisk(root, e.Path)
	if e.Kind == entryLink {
		data, err := readLinkData(full)
		if err != nil {
			return err
		}
		if !keep {
			e.Hash = sha256Hex(string(data))
			return nil
		}
		e.Hash, _, err = t.storeStream(strings.NewReader(string(data)))
		return err
	}
	return retryLocked(2*time.Second, func() error {
		for range 3 {
			before, err := statFile(full)
			if err != nil {
				return err
			}
			e.stamp, e.Size, e.MTime, e.Attr, e.readAt = before, before.Size, before.MTime, before.Attr, time.Now().UnixNano()
			if hash, ok := cache.lookup(e.Path, before); ok && (!keep || t.hasObject(hash, before.Size)) {
				e.Hash = hash
				return nil
			}
			if keep {
				e.Hash, e.Size, err = t.storeFile(full)
			} else {
				e.Hash, e.Size, err = hashFile(full)
			}
			if err != nil {
				return err
			}
			// Written to while it was read: read it again, so that the bytes belong together.
			if after, err := statFile(full); err != nil || after == before {
				return err
			}
			e.stamp = fileStamp{}
		}
		return nil
	})
}

// retryLocked repeats fn while another program holds the file. A missing file is final at once.
func retryLocked(wait time.Duration, fn func() error) error {
	deadline := time.Now().Add(wait)
	for {
		err := fn()
		if err == nil || errors.Is(err, fs.ErrNotExist) || time.Now().After(deadline) {
			return err
		}
		time.Sleep(100 * time.Millisecond)
	}
}
