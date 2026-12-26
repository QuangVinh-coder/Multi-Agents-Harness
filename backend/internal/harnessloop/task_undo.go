package harnessloop

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

var (
	// ErrTaskSnapshotMissing refuses an undo without a starting snapshot. The state before is never guessed from HEAD.
	ErrTaskSnapshotMissing = errors.New("no starting snapshot of this task; nothing was undone")
	// ErrNewerTaskStands refuses to undo or restore a task underneath a later one.
	ErrNewerTaskStands = errors.New("a later task in the same folder still stands; undo that one first")
	// ErrTaskUndoUnfinished means that files could not be put back yet. The same undo can be asked for again.
	ErrTaskUndoUnfinished = errors.New("the undo is not finished")
)

// TaskFilesLockedError names the files that an undo or a Restore could not change yet, for example because a game engine
// holds them open. The same step can be asked for again; what is done already stays done.
type TaskFilesLockedError struct {
	Files []string
	// unfinished says which step it was: ErrTaskUndoUnfinished or ErrTaskRestoreUnfinished.
	unfinished error
	detail     string
}

// Error says which step is not finished and names the files, each with its cause where the cause is known.
func (e *TaskFilesLockedError) Error() string {
	return e.Unwrap().Error() + ": " + cmp.Or(e.detail, strings.Join(e.Files, ", "))
}

// Unwrap tells callers which step is unfinished: the Restore, or the undo when nothing else was said.
func (e *TaskFilesLockedError) Unwrap() error { return cmp.Or(e.unfinished, ErrTaskUndoUnfinished) }

// filesLocked is the answer when an undo or a Restore could not change some files.
func filesLocked(unfinished error, problems []fileProblem) *TaskFilesLockedError {
	return &TaskFilesLockedError{Files: problemNames(problems), unfinished: unfinished, detail: describeProblems(problems)}
}

// TaskUndoReport says what one undo did. NotPutBack are files known by name only that the task changed or deleted;
// Left are new files with a secret's name, which can be neither kept nor therefore removed.
type TaskUndoReport struct {
	Removed    []string `json:"filesRemoved"`
	PutBack    []string `json:"filesPutBack"`
	NotPutBack []string `json:"filesNotPutBack"`
	Left       []string `json:"filesLeft"`
	Commits    []string `json:"commitsLeftBehind"`
	Unfinished []string `json:"filesUnfinished"`
}

// rejectedVersion holds, for every name an undo touched, what was there before the task and what the task had made of it.
type rejectedVersion struct {
	Items []rejectedItem `json:"items"`
}

type rejectedItem struct {
	Was *folderEntry `json:"was,omitempty"` // nil: the task made it
	Is  *folderEntry `json:"is,omitempty"`  // nil: the task deleted it
}

func (i rejectedItem) path() string {
	if i.Was != nil {
		return i.Was.Path
	}
	return i.Is.Path
}

// undoRecord brings the folder back to the task's start. It can be called again after it was killed at any point:
// every round reads the folder anew, stores what it is about to take away, and only then changes something. It
// ends with a round that finds nothing left to do.
func (t *TaskSnapshots) undoRecord(ctx context.Context, rec *taskRecord) error {
	start, err := rec.start()
	if err != nil {
		return fmt.Errorf("%w (%v)", ErrTaskSnapshotMissing, err)
	}
	t.inUse.RLock()
	defer t.inUse.RUnlock()
	var firstTry time.Time
	goodRounds := 0
	triedFolders := map[string]bool{}
	for {
		plan, problems := t.planUndo(ctx, rec, start)
		plan.dropTriedFolders(triedFolders)
		if len(plan.changes) > 0 {
			if err := t.saveRejected(rec, plan.changes); err != nil {
				return fmt.Errorf("the rejected version could not be stored, nothing was removed: %w", err)
			}
			problems = append(problems, t.applyChanges(rec.Folder, plan.changes)...)
		}
		if err := t.putIndexBack(ctx, rec.Folder, start); err != nil {
			problems = append(problems, fileProblem{".git/index", err})
		}
		if rec.Undo, err = t.undoReport(ctx, rec, start, plan, problems); err != nil {
			return err
		}
		if len(plan.changes) == 0 && len(problems) == 0 {
			rec.Status, rec.EndState = taskUndone, ""
			return t.saveRecord(rec)
		}
		if firstTry.IsZero() {
			firstTry = time.Now()
		}
		if len(problems) == 0 && goodRounds < 3 {
			goodRounds++ // all done; the next round makes sure of it
			continue
		}
		if time.Since(firstTry) >= t.LockedFileWait {
			for _, c := range plan.changes {
				if len(problems) == 0 || !hasProblem(problems, c.path()) {
					problems = append(problems, fileProblem{c.path(), errStillWritten})
				}
			}
			if rec.Undo, err = t.undoReport(ctx, rec, start, plan, problems); err != nil {
				return err
			}
			rec.Status = taskUndoing
			if err := t.saveRecord(rec); err != nil {
				return err
			}
			return filesLocked(ErrTaskUndoUnfinished, problems)
		}
		time.Sleep(200 * time.Millisecond)
	}
}

var errStillWritten = errors.New("another program goes on writing it")

func hasProblem(problems []fileProblem, path string) bool {
	for _, p := range problems {
		if p.path == path {
			return true
		}
	}
	return false
}

// dropTriedFolders ends the undo when only folders are left that could not be removed: they hold files the
// Harness does not watch, or a program stands in them. An extra folder loses nobody a file.
func (p *undoPlan) dropTriedFolders(tried map[string]bool) {
	onlyTried := true
	for _, c := range p.changes {
		if c.want != nil || c.now.Kind != entryDir || !tried[c.now.Path] {
			onlyTried = false
		}
	}
	if onlyTried {
		p.changes = nil
	}
	for _, c := range p.changes {
		if c.want == nil && c.now.Kind == entryDir {
			tried[c.now.Path] = true
		}
	}
}

type fileProblem struct {
	path string
	err  error
}

func asProblem(err error) fileProblem {
	var unreadable *unreadableError
	if errors.As(err, &unreadable) {
		return fileProblem{unreadable.path, unreadable.err}
	}
	return fileProblem{".", err}
}

func describeProblems(problems []fileProblem) string {
	parts := make([]string, 0, len(problems))
	for _, p := range problems {
		parts = append(parts, fmt.Sprintf("%s (%v)", p.path, lastCause(p.err)))
	}
	return strings.Join(parts, "; ")
}

// problemNames lists the files that could not be changed, by name only and in alphabetical order.
func problemNames(problems []fileProblem) []string {
	names := make([]string, 0, len(problems))
	for _, p := range problems {
		names = append(names, p.path)
	}
	sort.Strings(names)
	return names
}

func lastCause(err error) error {
	for errors.Unwrap(err) != nil {
		err = errors.Unwrap(err)
	}
	return err
}

// change takes one name in the folder from what is there now to what shall be there; nil means "nothing".
type change struct{ now, want *folderEntry }

func (c change) path() string {
	if c.want != nil {
		return c.want.Path
	}
	return c.now.Path
}

type undoPlan struct {
	changes          []change
	notPutBack, left []string
}

// cannotPutBack notes an older file without a usable copy: gone for good, or with err only for now.
func (p *undoPlan) cannotPutBack(name string, err error, problems *[]fileProblem) {
	if err != nil {
		*problems = append(*problems, fileProblem{name, err})
		return
	}
	p.notPutBack = append(p.notPutBack, name)
}

// planUndo compares the folder with the task's start by content. Everything it wants to take away is stored by then.
func (t *TaskSnapshots) planUndo(ctx context.Context, rec *taskRecord, start *folderManifest) (undoPlan, []fileProblem) {
	var plan undoPlan
	before := start.byName()
	entries, err := walkFolder(rec.Folder, start.Spec, func(rel string) bool { return before[foldName(rel)] == nil })
	if err != nil {
		return plan, []fileProblem{asProblem(err)}
	}
	entries = addTrackedBuildFiles(rec.Folder, start.Spec, entries, start.filesInBuildFolders())
	now := make(map[string]*folderEntry, len(entries))
	for i := range entries {
		now[foldName(entries[i].Path)] = &entries[i]
	}
	keep := make([]bool, len(entries))
	errs := severalAtOnce(len(entries), func(i int) error {
		var err error
		keep[i], err = t.storeIfChanged(rec.Folder, &entries[i], before[foldName(entries[i].Path)])
		return err
	})
	var problems []fileProblem
	for i := range entries {
		e, was := &entries[i], before[foldName(entries[i].Path)]
		switch {
		case strings.HasPrefix(path.Base(e.Path), undoTempPrefix):
			_ = os.Remove(diskPath(onDisk(rec.Folder, e.Path))) // our own, left by a killed undo
		case errors.Is(errs[i], fs.ErrNotExist) && nothingThere(rec.Folder, e.Path):
			delete(now, foldName(e.Path))
		case errs[i] != nil:
			problems = append(problems, fileProblem{e.Path, errs[i]})
		case was == nil && (e.Why != "" || isSecretEntry(e)):
			plan.left = append(plan.left, e.Path)
		case was != nil && was.Why != "" && sameNameOnly(e, was):
		case was != nil && was.Why != "":
			plan.notPutBack = append(plan.notPutBack, was.Path)
		case was != nil && was.Kind != e.Kind && isSecretEntry(e):
			plan.left, plan.notPutBack = append(plan.left, e.Path), append(plan.notPutBack, was.Path)
		case keep[i]:
			if was != nil {
				if lost, err := t.lostObject(was.Hash); lost || err != nil {
					plan.cannotPutBack(was.Path, err, &problems)
					continue
				}
			}
			plan.changes = append(plan.changes, change{now: e, want: was})
		}
	}
	for i := range start.Entries {
		was := &start.Entries[i]
		if now[foldName(was.Path)] != nil {
			continue
		}
		if lost, err := t.lostObject(was.Hash); was.Why != "" || lost || err != nil {
			plan.cannotPutBack(was.Path, err, &problems)
			continue
		}
		plan.changes = append(plan.changes, change{want: was})
	}
	return plan, problems
}

func isSecretEntry(e *folderEntry) bool { return e.Kind == entryFile && isSecretFileName(e.Path) }

func sameNameOnly(e, was *folderEntry) bool {
	return e.Kind == was.Kind && (e.Kind == entryDir || (e.Size == was.Size && e.MTime == was.MTime))
}

func (m *folderManifest) filesInBuildFolders() map[string]string {
	out := map[string]string{}
	for _, e := range m.Entries {
		if e.Kind == entryFile && inBuildFolder(e.Path, m.Spec.BuildGlobs) {
			out[foldName(e.Path)] = e.Path
		}
	}
	return out
}

// storeIfChanged reads the entry and reports whether it differs from was. If so its bytes are in the store and checked.
func (t *TaskSnapshots) storeIfChanged(root string, e, was *folderEntry) (bool, error) {
	if e.Kind == entryDir {
		return was == nil || was.Kind != entryDir || was.Path != e.Path, nil
	}
	if e.Why != "" || isSecretEntry(e) || (was != nil && was.Why != "") {
		return false, nil
	}
	full := onDisk(root, e.Path)
	if e.Kind == entryLink {
		data, err := readLinkData(full)
		if err != nil {
			return false, err
		}
		if was != nil && was.Kind == entryLink && was.Hash == sha256Hex(string(data)) && was.Path == e.Path {
			return false, nil
		}
		e.Hash, _, err = t.storeStream(strings.NewReader(string(data)))
		return true, err
	}
	st, err := statFile(full)
	if err != nil {
		return false, err
	}
	e.stamp, e.Size, e.MTime, e.Attr = st, st.Size, st.MTime, st.Attr
	if was != nil && was.Kind == entryFile && was.Size == st.Size {
		if e.Hash, _, err = hashFile(full); err != nil {
			return false, err
		}
		if e.Hash == was.Hash {
			return was.Attr != st.Attr || was.Path != e.Path, nil
		}
	}
	if e.Hash, e.Size, err = t.storeFile(full); err != nil {
		return false, err
	}
	return true, t.checkObject(e.Hash)
}

// saveRejected adds this round to the stored rejected version and marks the undo as begun. Names that an earlier
// round already brought back keep what the task had made of them.
func (t *TaskSnapshots) saveRejected(rec *taskRecord, changes []change) error {
	version, err := rec.rejected()
	if err != nil {
		return err
	}
	byName := map[string]int{}
	for i, item := range version.Items {
		byName[foldName(item.path())] = i
	}
	for _, c := range changes {
		item := rejectedItem{Was: c.want, Is: c.now}
		i, known := byName[foldName(item.path())]
		switch {
		case !known:
			byName[foldName(item.path())] = len(version.Items)
			version.Items = append(version.Items, item)
		case item.Is != nil:
			version.Items[i] = item
		}
	}
	if err := writeJSONFile(filepath.Join(rec.dir, "rejected.json"), version); err != nil {
		return err
	}
	rec.Status = taskUndoing
	return t.saveRecord(rec)
}

func (t *TaskSnapshots) undoReport(ctx context.Context, rec *taskRecord, start *folderManifest, plan undoPlan, problems []fileProblem) (*TaskUndoReport, error) {
	version, err := rec.rejected()
	if err != nil {
		return nil, err
	}
	rep := &TaskUndoReport{
		Removed: []string{}, PutBack: []string{}, NotPutBack: append([]string{}, plan.notPutBack...), Left: append([]string{}, plan.left...),
		Commits: append([]string{}, commitsSince(ctx, rec.Folder, start.Git)...), Unfinished: []string{},
	}
	open := map[string]bool{}
	for _, p := range problems {
		open[foldName(p.path)] = true
		rep.Unfinished = append(rep.Unfinished, p.path)
	}
	for _, item := range version.Items {
		if open[foldName(item.path())] {
			continue
		}
		if item.Is != nil && item.Is.Kind != entryDir && (item.Was == nil || item.Was.Kind == entryDir) {
			rep.Removed = append(rep.Removed, item.Is.Path)
		}
		if item.Was != nil && item.Was.Kind != entryDir {
			rep.PutBack = append(rep.PutBack, item.Was.Path)
		}
	}
	for _, names := range [][]string{rep.Removed, rep.PutBack, rep.NotPutBack, rep.Left, rep.Unfinished} {
		sort.Strings(names)
	}
	return rep, nil
}

// putIndexBack writes the bytes of the index file back when what is staged differs from the start.
func (t *TaskSnapshots) putIndexBack(ctx context.Context, root string, start *folderManifest) error {
	_, now, err := readGitState(ctx, root)
	if err != nil {
		return err
	}
	if now.IndexState == start.Git.IndexState {
		return nil
	}
	if _, err := os.Stat(now.IndexPath + ".lock"); err == nil {
		return errors.New("another Git command is writing the staging area")
	}
	if start.IndexHash == "" {
		if err := os.Remove(now.IndexPath); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	if err := t.checkObject(start.IndexHash); err != nil {
		return err
	}
	data, err := os.ReadFile(t.objectPath(start.IndexHash))
	if err != nil {
		return err
	}
	return writeFileSafely(now.IndexPath, data)
}
