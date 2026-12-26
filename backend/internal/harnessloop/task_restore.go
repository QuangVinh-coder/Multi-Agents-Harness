package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"sort"
	"strings"
	"time"
)

var (
	// ErrTaskNotUndone refuses to restore a task that has no undone version.
	ErrTaskNotUndone = errors.New("this task has no undone version to restore")
	// ErrTaskFolderBusy refuses to change a folder while a run is active in it.
	ErrTaskFolderBusy = errors.New("a run is active in this folder")
	// ErrTaskRestoreUnfinished means that files could not be written yet. The same restore can be asked for again.
	ErrTaskRestoreUnfinished = errors.New("the restore is not finished")
)

// RestoreConflictError names the files that changed after the undo. Nothing was written.
type RestoreConflictError struct{ Files []string }

func (e *RestoreConflictError) Error() string {
	return "these files changed after the undo, nothing was restored: " + strings.Join(e.Files, ", ")
}

// restoreRecord puts the rejected version of an undone task back. The folder as it is now becomes the starting
// snapshot of a new, latest record, so that the restored task can be undone again and later work stays.
func (t *TaskSnapshots) restoreRecord(ctx context.Context, rec, half *taskRecord) (*taskRecord, []rejectedItem, error) {
	version, err := rec.rejected()
	if err != nil {
		return nil, nil, err
	}
	if len(version.Items) == 0 {
		return nil, nil, fmt.Errorf("%w: it had changed no file", ErrTaskNotUndone)
	}
	t.inUse.RLock()
	defer t.inUse.RUnlock()
	plan, conflicts, err := t.planRestore(rec.Folder, version, half != nil)
	if err != nil {
		return nil, nil, err
	}
	if len(conflicts) > 0 {
		return nil, nil, &RestoreConflictError{Files: conflicts}
	}
	if half == nil {
		for _, c := range plan {
			if c.want != nil && c.want.Hash != "" {
				if err := t.checkObject(c.want.Hash); err != nil {
					return nil, nil, fmt.Errorf("the rejected version of %s cannot be read, nothing was restored: %w", c.want.Path, err)
				}
			}
		}
		old, err := rec.start()
		if err != nil {
			return nil, nil, err
		}
		if half, err = t.newRecord(ctx, rec.Folder, old.Spec, rec.IgnoreGlobs, func(r *taskRecord) {
			r.Status, r.RestoredFrom = taskRestoring, rec.Seq
			r.ProjectID, r.SessionID, r.GrantKey, r.Nodes = rec.ProjectID, rec.SessionID, rec.GrantKey, rec.Nodes
		}); err != nil {
			return nil, nil, err
		}
	}
	firstTry := time.Now()
	for {
		problems := t.applyChanges(rec.Folder, plan)
		if plan, conflicts, err = t.planRestore(rec.Folder, version, true); err != nil {
			return nil, nil, err
		}
		for _, name := range conflicts {
			problems = append(problems, fileProblem{name, errChangedMeanwhile})
		}
		if len(problems) == 0 && onlyFolderRemovals(plan) {
			break
		}
		if time.Since(firstTry) >= t.LockedFileWait {
			half.Restore = restoreReport(version.Items, problems)
			if err := t.saveRecord(half); err != nil {
				return nil, nil, err
			}
			return nil, nil, filesLocked(ErrTaskRestoreUnfinished, problems)
		}
		time.Sleep(200 * time.Millisecond)
	}
	if half.EndState, err = t.stateNow(ctx, half); err != nil {
		return nil, nil, err
	}
	half.Status, half.Restore = taskRestored, restoreReport(version.Items, nil)
	return half, version.Items, t.saveRecord(half)
}

// restoreReport lists the files that a Restore of these items brings back and takes away again. Files with a problem count
// as unfinished only.
func restoreReport(items []rejectedItem, problems []fileProblem) *TaskRestoreReport {
	report := &TaskRestoreReport{PutBack: []string{}, Removed: []string{}, Unfinished: problemNames(problems)}
	open := map[string]bool{}
	for _, name := range report.Unfinished {
		open[foldName(name)] = true
	}
	for _, item := range items {
		switch {
		case open[foldName(item.path())]:
		case item.Is != nil && item.Is.Kind != entryDir:
			report.PutBack = append(report.PutBack, item.Is.Path)
		case item.Is == nil && item.Was.Kind != entryDir:
			report.Removed = append(report.Removed, item.Was.Path)
		}
	}
	sort.Strings(report.PutBack)
	sort.Strings(report.Removed)
	return report
}

func onlyFolderRemovals(plan []change) bool {
	for _, c := range plan {
		if c.want != nil || c.now.Kind != entryDir {
			return false
		}
	}
	return true
}

// planRestore compares each touched name with the state right after the undo. What differs is a conflict; with
// resume set, names an earlier try already restored are fine.
func (t *TaskSnapshots) planRestore(root string, version *rejectedVersion, resume bool) ([]change, []string, error) {
	var plan []change
	var conflicts []string
	for i := range version.Items {
		item := version.Items[i]
		now, err := t.readNow(root, item)
		if err != nil {
			return nil, nil, err
		}
		if resume && sameEntry(now, item.Is) {
			continue
		}
		asUndone := sameEntry(now, item.Was)
		if !asUndone && now != nil && now.Kind == entryDir && item.Was == nil && item.Is.Kind == entryDir {
			continue // somebody made the same folder
		}
		if !asUndone && now == nil && item.Is == nil && item.Was.Kind == entryDir {
			continue // the empty folder is gone already
		}
		if !asUndone {
			conflicts = append(conflicts, item.path())
			continue
		}
		plan = append(plan, change{now: now, want: item.Is})
	}
	sort.Strings(conflicts)
	return plan, conflicts, nil
}

// readNow reads one name of the folder by content; nil means that nothing is there.
func (t *TaskSnapshots) readNow(root string, item rejectedItem) (*folderEntry, error) {
	rel := item.path()
	if !parentsAreRealFolders(root, rel) {
		return nil, nil
	}
	full := onDisk(root, rel)
	info, err := os.Lstat(diskPath(full))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	e := &folderEntry{Path: rel, Kind: entryFile}
	if name, err := nameOnDisk(full); err == nil {
		e.Path = strings.TrimSuffix(rel, baseOf(rel)) + name
	}
	switch {
	case isLinkMode(full, info.Mode()):
		data, err := readLinkData(full)
		if err != nil {
			return nil, err
		}
		e.Kind, e.Hash = entryLink, sha256Hex(string(data))
	case info.IsDir():
		e.Kind = entryDir
	default:
		if e.stamp, err = statFile(full); err != nil {
			return nil, err
		}
		e.Size, e.Attr = e.stamp.Size, e.stamp.Attr
		if err := retryLocked(2*time.Second, func() (err error) { e.Hash, _, err = hashFile(full); return err }); err != nil {
			return nil, err
		}
	}
	return e, nil
}

func baseOf(rel string) string { return rel[strings.LastIndex(rel, "/")+1:] }

func sameEntry(a, b *folderEntry) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return a.Kind == b.Kind && a.Hash == b.Hash && a.Attr == b.Attr && baseOf(a.Path) == baseOf(b.Path)
}
