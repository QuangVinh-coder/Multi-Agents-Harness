//go:build windows

package harnessloop

import (
	"encoding/binary"
	"errors"
	"io/fs"
	"os"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

// foldFileNames is true where two names that differ only in capital letters are the same file.
const foldFileNames = true

const keptFileAttrs = windows.FILE_ATTRIBUTE_READONLY | windows.FILE_ATTRIBUTE_HIDDEN | windows.FILE_ATTRIBUTE_SYSTEM

// diskPath turns off every rewrite Windows does to a path: the 260 character limit, reserved names such as
// "nul", and dots or blanks at the end of a name.
func diskPath(abs string) string {
	switch {
	case strings.HasPrefix(abs, `\\?\`):
		return abs
	case strings.HasPrefix(abs, `\\`):
		return `\\?\UNC\` + abs[2:]
	default:
		return `\\?\` + abs
	}
}

type fileBasicInfo struct {
	CreationTime, LastAccessTime, LastWriteTime, ChangeTime int64
	FileAttributes                                          uint32
	_                                                       uint32
}

// statFile reads size and times of the file itself, never of a link's target. NTFS moves the change time on
// every write and nothing in normal use sets it back, so size, write time and change time together say
// whether a file was touched.
func statFile(path string) (fileStamp, error) {
	stamp, _, err := statFileWithNumber(path)
	return stamp, err
}

// statFileWithNumber is statFile together with the number under which the disk knows the file. The number tells two files apart
// that were written in the same moment with the same size, when one takes the place of the other.
func statFileWithNumber(path string) (fileStamp, uint64, error) {
	name, err := windows.UTF16PtrFromString(diskPath(path))
	if err != nil {
		return fileStamp{}, 0, err
	}
	h, err := windows.CreateFile(name, windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return fileStamp{}, 0, &os.PathError{Op: "stat", Path: path, Err: err}
	}
	defer windows.CloseHandle(h) //nolint:errcheck // read-only handle
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		return fileStamp{}, 0, &os.PathError{Op: "stat", Path: path, Err: err}
	}
	st := fileStamp{
		Size: int64(info.FileSizeHigh)<<32 | int64(info.FileSizeLow), MTime: info.LastWriteTime.Nanoseconds(),
		Attr: info.FileAttributes & keptFileAttrs, IsDir: info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0,
	}
	var basic fileBasicInfo
	if err := windows.GetFileInformationByHandleEx(h, windows.FileBasicInfo, (*byte)(unsafe.Pointer(&basic)), uint32(unsafe.Sizeof(basic))); err == nil && basic.ChangeTime > 0 {
		ft := windows.Filetime{LowDateTime: uint32(basic.ChangeTime), HighDateTime: uint32(basic.ChangeTime >> 32)}
		st.CTime = ft.Nanoseconds()
	}
	return st, uint64(info.FileIndexHigh)<<32 | uint64(info.FileIndexLow), nil
}

func setFileAttr(path string, attr uint32) error {
	name, err := windows.UTF16PtrFromString(diskPath(path))
	if err != nil {
		return err
	}
	cur, err := windows.GetFileAttributes(name)
	if err != nil {
		return &os.PathError{Op: "attributes", Path: path, Err: err}
	}
	want := cur&^uint32(keptFileAttrs) | attr&keptFileAttrs
	if want == 0 {
		want = windows.FILE_ATTRIBUTE_NORMAL
	}
	if want == cur {
		return nil
	}
	if err := windows.SetFileAttributes(name, want); err != nil {
		return &os.PathError{Op: "attributes", Path: path, Err: err}
	}
	return nil
}

// makeWritable takes the write protection off, so that the file can be replaced or removed.
func makeWritable(path string) {
	if st, err := statFile(path); err == nil && st.Attr != 0 {
		_ = setFileAttr(path, 0)
	}
}

const (
	maxReparseData = 16 << 10
	// nameSurrogateTag marks link records that stand for another name. Others, such as those of cloud folders and
	// compressed files, belong to ordinary files.
	nameSurrogateTag = 0x20000000
)

// isLinkMode reports symbolic links and junctions, which are kept as links and never followed.
func isLinkMode(path string, mode fs.FileMode) bool {
	if mode&fs.ModeSymlink != 0 {
		return true
	}
	if mode&fs.ModeIrregular == 0 {
		return false
	}
	data, err := readLinkData(path)
	return err == nil && len(data) >= 4 && binary.LittleEndian.Uint32(data)&nameSurrogateTag != 0
}

// readLinkData returns the raw link record (symbolic link or junction), so that it can be written back exactly.
func readLinkData(path string) ([]byte, error) {
	h, err := openLink(path, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(h) //nolint:errcheck // read-only handle
	buf := make([]byte, maxReparseData)
	var n uint32
	if err := windows.DeviceIoControl(h, windows.FSCTL_GET_REPARSE_POINT, nil, 0, &buf[0], uint32(len(buf)), &n, nil); err != nil {
		return nil, &os.PathError{Op: "readlink", Path: path, Err: err}
	}
	return buf[:n], nil
}

func writeLinkData(path string, data []byte, isDir bool) error {
	if len(data) == 0 {
		return errors.New("empty link record")
	}
	full := diskPath(path)
	if isDir {
		if err := os.Mkdir(full, 0o755); err != nil {
			return err
		}
	} else if f, err := os.OpenFile(full, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644); err != nil {
		return err
	} else if err := f.Close(); err != nil {
		return err
	}
	h, err := openLink(path, windows.GENERIC_WRITE)
	if err != nil {
		return err
	}
	var n uint32
	err = windows.DeviceIoControl(h, windows.FSCTL_SET_REPARSE_POINT, &data[0], uint32(len(data)), nil, 0, &n, nil)
	_ = windows.CloseHandle(h)
	if err != nil {
		_ = os.Remove(full)
		return &os.PathError{Op: "link", Path: path, Err: err}
	}
	return nil
}

func openLink(path string, access uint32) (windows.Handle, error) {
	name, err := windows.UTF16PtrFromString(diskPath(path))
	if err != nil {
		return 0, err
	}
	h, err := windows.CreateFile(name, access, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil,
		windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return 0, &os.PathError{Op: "readlink", Path: path, Err: err}
	}
	return h, nil
}

// replaceFile moves a finished temp file over its target in one step.
func replaceFile(from, to string) error {
	src, err := windows.UTF16PtrFromString(diskPath(from))
	if err != nil {
		return err
	}
	dst, err := windows.UTF16PtrFromString(diskPath(to))
	if err != nil {
		return err
	}
	if err := windows.MoveFileEx(src, dst, windows.MOVEFILE_REPLACE_EXISTING|windows.MOVEFILE_WRITE_THROUGH); err != nil {
		return &os.LinkError{Op: "rename", Old: from, New: to, Err: err}
	}
	return nil
}

// nameOnDisk returns the last part of path with the capital letters it has on disk.
func nameOnDisk(path string) (string, error) {
	name, err := windows.UTF16PtrFromString(diskPath(path))
	if err != nil {
		return "", err
	}
	var data windows.Win32finddata
	h, err := windows.FindFirstFile(name, &data)
	if err != nil {
		return "", &os.PathError{Op: "find", Path: path, Err: err}
	}
	_ = windows.FindClose(h)
	return windows.UTF16ToString(data.FileName[:]), nil
}
