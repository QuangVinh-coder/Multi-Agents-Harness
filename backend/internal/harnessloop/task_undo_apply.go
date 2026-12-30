package harnessloop

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
)

var (
	errChangedMeanwhile = errors.New("it was changed at this moment")
	errParentNotFolder  = errors.New("a folder on its path is a link or a file")
)

// applyChanges makes the changes true on disk: take away, rename, make folders, put back. A file that resists is
// reported and does not stop the others. Everything it takes away must be in the store already.
func (t *TaskSnapshots) applyChanges(root string, changes []change) []fileProblem {
	var problems []fileProblem
	try := func(c change, err error) {
		if err != nil {
			problems = append(problems, fileProblem{c.path(), err})
		}
	}
	isKind := func(e *folderEntry, kind string) bool { return e != nil && e.Kind == kind }
	byDepth := append([]change(nil), changes...)
	depth := func(c change) int { return strings.Count(c.path(), "/") }
	sort.SliceStable(byDepth, func(i, j int) bool { return depth(byDepth[i]) < depth(byDepth[j]) })

	for _, c := range byDepth {
		leaves := c.now != nil && c.now.Kind != entryDir && (c.want == nil || c.want.Kind != c.now.Kind || c.now.Kind == entryLink)
		if leaves {
			try(c, removeAsRead(root, c.now))
		}
	}
	for i := len(byDepth) - 1; i >= 0; i-- {
		if c := byDepth[i]; isKind(c.now, entryDir) && !isKind(c.want, entryDir) {
			err := os.Remove(diskPath(onDisk(root, c.now.Path)))
			if c.want != nil && !errors.Is(err, fs.ErrNotExist) {
				try(c, err)
			}
		}
	}
	for _, c := range byDepth {
		if c.now != nil && c.want != nil && c.now.Kind == c.want.Kind && c.now.Kind != entryLink && path.Base(c.now.Path) != path.Base(c.want.Path) {
			try(c, renameBack(root, c))
		}
	}
	for _, c := range byDepth {
		if isKind(c.want, entryDir) && !isKind(c.now, entryDir) {
			try(c, makeRealFolders(root, c.want.Path))
		}
	}
	for _, c := range byDepth {
		switch {
		case isKind(c.want, entryLink):
			try(c, t.putLink(root, c.want))
		case !isKind(c.want, entryFile):
		case !isKind(c.now, entryFile) || c.now.Hash != c.want.Hash:
			try(c, t.putFile(root, c))
		case c.now.Attr != c.want.Attr:
			try(c, setFileAttr(onDisk(root, c.want.Path), c.want.Attr))
		}
	}
	return problems
}

// parentsAreRealFolders guards every path: nothing is read, written or removed through a link.
func parentsAreRealFolders(root, rel string) bool {
	for dir := path.Dir(rel); dir != "."; dir = path.Dir(dir) {
		info, err := os.Lstat(diskPath(onDisk(root, dir)))
		if err != nil || !info.IsDir() || isLinkMode(onDisk(root, dir), info.Mode()) {
			return false
		}
	}
	return true
}

func makeRealFolders(root, rel string) error {
	if rel == "." {
		return nil
	}
	if err := makeRealFolders(root, path.Dir(rel)); err != nil {
		return err
	}
	full := onDisk(root, rel)
	info, err := os.Lstat(diskPath(full))
	if errors.Is(err, fs.ErrNotExist) {
		return os.Mkdir(diskPath(full), 0o755)
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || isLinkMode(full, info.Mode()) {
		return errParentNotFolder
	}
	return nil
}

// stillAsRead makes sure that the bytes about to go are the bytes that were stored.
func stillAsRead(root string, e *folderEntry) error {
	if !parentsAreRealFolders(root, e.Path) {
		return errParentNotFolder
	}
	if e.Kind != entryFile {
		return nil
	}
	st, err := statFile(onDisk(root, e.Path))
	if err != nil {
		return err
	}
	if st != e.stamp {
		return errChangedMeanwhile
	}
	return nil
}

func removeAsRead(root string, e *folderEntry) error {
	err := stillAsRead(root, e)
	if err == nil {
		full := onDisk(root, e.Path)
		if e.Kind == entryFile {
			makeWritable(full)
		}
		err = os.Remove(diskPath(full))
	}
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

// renameBack undoes a rename that only changed capital letters. The folders above already have their old names.
func renameBack(root string, c change) error {
	from := path.Join(path.Dir(c.want.Path), path.Base(c.now.Path))
	if !parentsAreRealFolders(root, from) {
		return errParentNotFolder
	}
	if err := os.Rename(diskPath(onDisk(root, from)), diskPath(onDisk(root, c.want.Path))); err != nil {
		return err
	}
	if c.now.Kind != entryFile {
		return nil
	}
	st, err := statFile(onDisk(root, c.want.Path))
	if err == nil && st.Size == c.now.stamp.Size && st.MTime == c.now.stamp.MTime {
		c.now.stamp = st // the rename itself moved the change time
	}
	return err
}

func (t *TaskSnapshots) putLink(root string, want *folderEntry) error {
	if err := makeRealFolders(root, path.Dir(want.Path)); err != nil {
		return err
	}
	data, err := os.ReadFile(t.objectPath(want.Hash))
	if err != nil {
		return err
	}
	return writeLinkData(onDisk(root, want.Path), data, want.IsDir)
}

// putFile writes the stored bytes next to the target and moves them over it in one step, so that a kill leaves
// either the old or the new file. The write time is now, which makes build tools look at the file again.
func (t *TaskSnapshots) putFile(root string, c change) error {
	want := c.want
	if err := makeRealFolders(root, path.Dir(want.Path)); err != nil {
		return err
	}
	src, err := os.Open(t.objectPath(want.Hash))
	if err != nil {
		return err
	}
	defer src.Close() //nolint:errcheck // read-only
	full := onDisk(root, want.Path)
	tmp := filepath.Join(filepath.Dir(full), undoTempPrefix+sha256Hex(want.Path)[:16])
	makeWritable(tmp)
	dst, err := os.OpenFile(diskPath(tmp), os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	n, err := io.Copy(dst, src)
	if err == nil && n != want.Size {
		err = fmt.Errorf("stored copy has %d bytes, not %d", n, want.Size)
	}
	if err == nil {
		err = dst.Sync()
	}
	if closeErr := dst.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = setFileAttr(tmp, want.Attr)
	}
	if err == nil && c.now != nil && c.now.Kind == entryFile {
		now := *c.now
		now.Path = want.Path
		if err = stillAsRead(root, &now); err == nil {
			makeWritable(full)
		}
	} else if err == nil {
		if _, statErr := os.Lstat(diskPath(full)); statErr == nil {
			err = errChangedMeanwhile // something took the free place
		}
	}
	if err == nil {
		err = replaceFile(tmp, full)
	}
	if err != nil {
		makeWritable(tmp)
		_ = os.Remove(diskPath(tmp))
	}
	return err
}
