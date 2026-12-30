//go:build !windows

package harnessloop

import (
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
)

// foldFileNames is true where two names that differ only in capital letters are the same file.
const foldFileNames = runtime.GOOS == "darwin"

func diskPath(abs string) string { return abs }

// statFile reads size and times of the file itself, never of a link's target. The change time is left out here,
// so every file is read again instead of trusted.
func statFile(path string) (fileStamp, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return fileStamp{}, err
	}
	return fileStamp{Size: info.Size(), MTime: info.ModTime().UnixNano(), Attr: uint32(info.Mode().Perm()), IsDir: info.IsDir()}, nil
}

// statFileWithNumber is statFile with 0 for the number of the file, which only Windows gives here.
func statFileWithNumber(path string) (fileStamp, uint64, error) {
	stamp, statError := statFile(path)
	return stamp, 0, statError
}

func setFileAttr(path string, attr uint32) error { return os.Chmod(path, os.FileMode(attr).Perm()) }

// makeWritable has nothing to do: replacing or removing a file needs rights on its folder only.
func makeWritable(string) {}

// isLinkMode reports symbolic links, which are kept as links and never followed.
func isLinkMode(_ string, mode fs.FileMode) bool { return mode&fs.ModeSymlink != 0 }

func readLinkData(path string) ([]byte, error) {
	target, err := os.Readlink(path)
	return []byte(target), err
}

func writeLinkData(path string, data []byte, _ bool) error { return os.Symlink(string(data), path) }

// replaceFile moves a finished temp file over its target in one step.
func replaceFile(from, to string) error { return os.Rename(from, to) }

// nameOnDisk returns the last part of path as it is written on disk.
func nameOnDisk(path string) (string, error) { return filepath.Base(path), nil }
