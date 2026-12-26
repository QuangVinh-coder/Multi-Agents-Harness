package harnessloop

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

// CleanUp removes tasks that nothing has touched for the keeping time, then the files no remaining task names.
func (t *TaskSnapshots) CleanUp() error {
	t.inUse.Lock()
	defer t.inUse.Unlock()
	recs, err := t.allRecords()
	if err != nil {
		return err
	}
	named := map[string]struct{}{}
	for _, rec := range recs {
		if t.Now().Sub(rec.UpdatedAt) > t.Keep {
			// The record goes first: without it the rest is half a snapshot that nobody uses.
			if err := t.removeRecord(rec); err != nil {
				return err
			}
			if err := removeStoredTask(rec.dir); err != nil {
				return err
			}
			continue
		}
		start, err := rec.start()
		if err != nil {
			return err
		}
		named[start.IndexHash] = struct{}{}
		for _, e := range start.Entries {
			named[e.Hash] = struct{}{}
		}
		rejected, err := rec.rejected()
		if err != nil {
			return err
		}
		for _, item := range rejected.Items {
			if item.Is != nil {
				named[item.Is.Hash] = struct{}{}
			}
		}
	}
	if err := t.dropHalfSnapshots(); err != nil {
		return err
	}
	dropError := t.dropOldTurns()
	if dropError != nil {
		return dropError
	}
	return filepath.WalkDir(filepath.Join(t.Dir, "objects"), func(path string, d fs.DirEntry, err error) error {
		if errors.Is(err, fs.ErrNotExist) || (err == nil && d.IsDir()) {
			return nil
		}
		if err != nil {
			return err
		}
		if _, ok := named[d.Name()]; ok {
			return nil
		}
		return os.Remove(path)
	})
}

// dropHalfSnapshots removes what starts that never finished their snapshot have left.
func (t *TaskSnapshots) dropHalfSnapshots() error {
	dirs, err := t.allTaskFolders()
	if err != nil {
		return err
	}
	for _, tasksDir := range dirs {
		tasks, err := os.ReadDir(tasksDir)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		for _, task := range tasks {
			dir := filepath.Join(tasksDir, task.Name())
			if _, err := os.Stat(filepath.Join(dir, "record.json")); errors.Is(err, fs.ErrNotExist) {
				if err := removeStoredTask(dir); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// removeStoredTask empties one numbered folder of the store. It only knows the files this package writes there.
func removeStoredTask(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if err := os.Remove(filepath.Join(dir, e.Name())); err != nil {
			return err
		}
	}
	return os.Remove(dir)
}

func (t *TaskSnapshots) cleanUpWhenDue() {
	t.mu.Lock()
	due := t.Now().Sub(t.lastCleanup) >= snapshotCleanupEvery
	if due {
		t.lastCleanup = t.Now()
	}
	t.mu.Unlock()
	if due {
		_ = t.CleanUp()
	}
}

// CleanUpWhenDue removes expired snapshots at most once a day; the daemon calls it at its start.
func (t *TaskSnapshots) CleanUpWhenDue() {
	if _, err := os.Stat(t.Dir); err == nil {
		t.cleanUpWhenDue()
	}
}
