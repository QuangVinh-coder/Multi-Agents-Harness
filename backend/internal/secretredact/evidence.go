package secretredact

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf16"
)

// ErrEvidenceNotRedacted is returned when a text evidence file could not be
// checked and masked. Callers must not register any file of that directory.
var ErrEvidenceNotRedacted = errors.New("evidence file could not be redacted")

const (
	maxEvidenceTextBytes = 64 << 20
	evidenceSniffBytes   = 8 << 10
)

// Files with these extensions are always treated as text or as binary. Any
// other file is text, in whatever encoding, unless it holds a NUL byte, as
// pictures, archives, and programs do. A byte order mark tells UTF-16 text.
var (
	textExtensions = map[string]bool{
		".json": true, ".xml": true, ".log": true, ".txt": true, ".tap": true, ".junit": true, ".md": true,
	}
	binaryExtensions = map[string]bool{
		".png": true, ".jpg": true, ".jpeg": true, ".webp": true, ".gif": true, ".bmp": true,
	}
)

// EvidenceDir masks secrets in every text file under dir, in place, and
// rewrites only files that contain one. Links are never followed. A file that
// fails does not keep the others from being masked, but it may still hold
// secrets itself, so the error covers the whole directory.
func EvidenceDir(dir string) error {
	root, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrEvidenceNotRedacted, Error(err))
	}
	var failed []error
	_ = filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			failed = append(failed, walkErr)
		} else if entry.Type().IsRegular() {
			if err := redactFile(path); err != nil {
				failed = append(failed, err)
			}
		}
		return nil
	})
	if err := errors.Join(failed...); err != nil {
		return fmt.Errorf("%w: %w", ErrEvidenceNotRedacted, Error(err))
	}
	return nil
}

func redactFile(path string) error {
	ext := strings.ToLower(filepath.Ext(path))
	if binaryExtensions[ext] {
		return nil
	}
	data, info, err := readText(path, textExtensions[ext])
	if err != nil || data == nil {
		return err
	}
	masked := redactDocument(data, ext == ".json")
	if bytes.Equal(masked, data) {
		return nil
	}
	// A new file replaces the name, so a hard link elsewhere is not modified.
	tmp, err := os.CreateTemp(filepath.Dir(path), ".redact-*.tmp")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	_, err = tmp.Write(masked)
	if err = errors.Join(err, tmp.Close()); err != nil {
		return err
	}
	_ = os.Chmod(tmp.Name(), info.Mode().Perm())
	return os.Rename(tmp.Name(), path)
}

// readText returns the file's content, or nil when it is empty or binary.
func readText(path string, isText bool) ([]byte, fs.FileInfo, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return nil, nil, err
	}
	head := make([]byte, evidenceSniffBytes)
	n, err := io.ReadFull(f, head)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return nil, nil, err
	}
	head = head[:n]
	isText = isText || utf16Order(head) != nil
	if n == 0 || !isText && bytes.IndexByte(head, 0) >= 0 {
		return nil, info, nil
	}
	if info.Size() > maxEvidenceTextBytes {
		return nil, nil, fmt.Errorf("%s is larger than %d bytes", filepath.Base(path), maxEvidenceTextBytes)
	}
	rest, err := io.ReadAll(io.LimitReader(f, maxEvidenceTextBytes))
	if err != nil {
		return nil, nil, err
	}
	data := append(head, rest...)
	if !isText && bytes.IndexByte(data, 0) >= 0 {
		return nil, info, nil
	}
	return data, info, nil
}

// redactDocument masks data in its own encoding. Windows PowerShell redirects
// output to UTF-16 files, so those are decoded first.
func redactDocument(data []byte, isJSON bool) []byte {
	mask := func(text string) string {
		if !isJSON {
			return String(text)
		}
		masked := JSON(text)
		if masked == text || !strings.Contains(strings.TrimSpace(text), "\n") {
			return masked
		}
		var indented bytes.Buffer
		if json.Indent(&indented, []byte(masked), "", "  ") != nil {
			return masked
		}
		return indented.String() + "\n"
	}
	if order := utf16Order(data); order != nil {
		units := make([]uint16, (len(data)-2)/2)
		for i := range units {
			units[i] = order.Uint16(data[2+2*i:])
		}
		text := string(utf16.Decode(units))
		masked := mask(text)
		if masked == text {
			return data
		}
		out := append([]byte(nil), data[:2]...)
		for _, unit := range utf16.Encode([]rune(masked)) {
			out = order.AppendUint16(out, unit)
		}
		return out
	}
	bom := []byte("\ufeff")
	body, hasBOM := bytes.CutPrefix(data, bom)
	text := string(body)
	masked := mask(text)
	if masked == text {
		return data
	}
	if hasBOM {
		return append(bom, masked...)
	}
	return []byte(masked)
}

type byteOrder interface {
	binary.ByteOrder
	binary.AppendByteOrder
}

func utf16Order(data []byte) byteOrder {
	switch {
	case bytes.HasPrefix(data, []byte{0xff, 0xfe}):
		return binary.LittleEndian
	case bytes.HasPrefix(data, []byte{0xfe, 0xff}):
		return binary.BigEndian
	}
	return nil
}
