package secretredact

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"errors"
	"hash/crc32"
	"image"
	"image/color/palette"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"unicode/utf16"
)

func writeFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func readFile(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func utf16LE(text string) []byte {
	out := []byte{0xff, 0xfe}
	for _, unit := range utf16.Encode([]rune(text)) {
		out = binary.LittleEndian.AppendUint16(out, unit)
	}
	return out
}

func TestEvidenceDirMasksTextFilesOnly(t *testing.T) {
	const secret = "evidence-Secret-42"
	register(t, secret)
	dir := t.TempDir()
	leaky := map[string][]byte{
		"a.log": []byte("x " + secret + "\r\n"), "nested/b.xml": []byte(`<e m="` + secret + `"/>`),
		"c.txt": []byte(secret), "d.tap": []byte("ok 1 " + secret), "e.junit": []byte(secret), "f.md": []byte("# " + secret),
		"g.json": []byte("{\n  \"n\": 9007199254740993,\n  \"m\": \"" + secret + "\"\n}\n"), "no-extension": []byte(secret),
	}
	for name, data := range leaky {
		writeFile(t, filepath.Join(dir, name), data)
	}
	writeFile(t, filepath.Join(dir, "powershell.log"), utf16LE("out "+secret+"\r\n"))
	untouched := map[string][]byte{
		"shot.png": []byte("\x89PNG\r\n\x1a\n" + secret), "data.bin": []byte("\x00\x01" + secret), "clean.json": []byte(`{ "b":1, "a":"<ok>" }`),
		"empty.log": nil,
	}
	before := map[string]os.FileInfo{}
	for name, data := range untouched {
		writeFile(t, filepath.Join(dir, name), data)
		before[name], _ = os.Stat(filepath.Join(dir, name))
	}

	if err := EvidenceDir(dir); err != nil {
		t.Fatalf("EvidenceDir: %v", err)
	}
	for name, data := range leaky {
		got := readFile(t, filepath.Join(dir, name))
		if want := strings.ReplaceAll(string(data), secret, Placeholder); name != "g.json" && string(got) != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
	masked := readFile(t, filepath.Join(dir, "g.json"))
	if !json.Valid(masked) || !bytes.Contains(masked, []byte("9007199254740993")) || bytes.Contains(masked, []byte(secret)) {
		t.Errorf("g.json = %s", masked)
	}
	if got := readFile(t, filepath.Join(dir, "powershell.log")); !bytes.Equal(got, utf16LE("out "+Placeholder+"\r\n")) {
		t.Errorf("UTF-16 log = %q", got)
	}
	for name, data := range untouched {
		if got := readFile(t, filepath.Join(dir, name)); !bytes.Equal(got, data) {
			t.Errorf("%s changed to %q", name, got)
		}
		if after, _ := os.Stat(filepath.Join(dir, name)); !os.SameFile(before[name], after) || !after.ModTime().Equal(before[name].ModTime()) {
			t.Errorf("%s was rewritten although nothing changed", name)
		}
	}
	if leftovers, _ := filepath.Glob(filepath.Join(dir, ".redact-*")); len(leftovers) != 0 {
		t.Errorf("temporary files left behind: %v", leftovers)
	}
}

func TestEvidenceDirDoesNotReachOutside(t *testing.T) {
	const secret = "outside-Secret-42"
	register(t, secret)
	dir, outside := t.TempDir(), filepath.Join(t.TempDir(), "outside.log")
	writeFile(t, outside, []byte(secret))
	if err := os.Link(outside, filepath.Join(dir, "hard.log")); err != nil {
		t.Fatalf("hard link: %v", err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "soft.log")); err != nil {
		t.Logf("symbolic links need a privilege here, checking the hard link only: %v", err)
	}
	if err := EvidenceDir(dir); err != nil {
		t.Fatalf("EvidenceDir: %v", err)
	}
	if got := string(readFile(t, outside)); got != secret {
		t.Fatalf("file outside the evidence directory became %q", got)
	}
	if got := string(readFile(t, filepath.Join(dir, "hard.log"))); got != Placeholder {
		t.Fatalf("hard.log = %q, want it masked", got)
	}
}

func TestEvidenceDirFailsClosed(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "huge.log")
	writeFile(t, path, []byte("start"))
	if err := os.Truncate(path, maxEvidenceTextBytes+1); err != nil {
		t.Fatal(err)
	}
	if err := EvidenceDir(dir); !errors.Is(err, ErrEvidenceNotRedacted) {
		t.Fatalf("oversized text file: err = %v, want ErrEvidenceNotRedacted", err)
	}
	if err := EvidenceDir(filepath.Join(dir, "missing")); !errors.Is(err, ErrEvidenceNotRedacted) {
		t.Fatalf("missing directory: err = %v, want ErrEvidenceNotRedacted", err)
	}
}

func TestEvidenceDirMasksTheRestAfterAFailure(t *testing.T) {
	const secret = "rest-Secret-0123456789"
	register(t, secret)
	dir := t.TempDir()
	for _, name := range []string{"a-huge.log", "m/huge.txt"} {
		writeFile(t, filepath.Join(dir, name), []byte("start"))
		if err := os.Truncate(filepath.Join(dir, name), maxEvidenceTextBytes+1); err != nil {
			t.Fatal(err)
		}
	}
	leaky := []string{"0-first.log", "b-later.log", "m/z.json", "z/deep/last.txt"}
	for _, name := range leaky {
		writeFile(t, filepath.Join(dir, name), []byte(`{"m":"`+secret+`"}`))
	}
	err := EvidenceDir(dir)
	if !errors.Is(err, ErrEvidenceNotRedacted) {
		t.Fatalf("err = %v, want ErrEvidenceNotRedacted", err)
	}
	for _, name := range []string{"a-huge.log", "huge.txt"} {
		if !strings.Contains(err.Error(), name) {
			t.Errorf("the error does not name %s: %v", name, err)
		}
	}
	for _, name := range leaky {
		if got := string(readFile(t, filepath.Join(dir, name))); got != `{"m":"`+Placeholder+`"}` {
			t.Errorf("%s = %q, want it masked", name, got)
		}
	}
}

// TestEvidenceDirMasksCodePageFiles covers Set-Content of Windows PowerShell,
// which writes accented letters in the Windows code page and not in UTF-8.
func TestEvidenceDirMasksCodePageFiles(t *testing.T) {
	const secret = "codepage-Secret-7kQ2vX9m"
	register(t, secret)
	dir := t.TempDir()
	rows := "caf\xe9;d\xe9j\xe0 vu;" + secret + "\r\n\x80 17,50;cl\xe9" + secret + "\xe8;\xfcber\r\n"
	files := map[string]string{
		"orders.csv": rows, "summary": rows, "nested/cmd.out": rows,
		"late.csv": strings.Repeat("an order without accents\r\n", evidenceSniffBytes/20) + rows,
	}
	for name, data := range files {
		writeFile(t, filepath.Join(dir, name), []byte(data))
	}
	if err := EvidenceDir(dir); err != nil {
		t.Fatalf("EvidenceDir: %v", err)
	}
	for name, data := range files {
		if got, want := string(readFile(t, filepath.Join(dir, name))), strings.ReplaceAll(data, secret, Placeholder); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
}

// binaryFiles returns real files of common binary formats. Each one holds
// secret in plain text, where its format has room for it.
func binaryFiles(t *testing.T, secret string) map[string][]byte {
	t.Helper()
	picture := image.NewPaletted(image.Rect(0, 0, 40, 30), palette.Plan9)
	for i := range picture.Pix {
		picture.Pix[i] = byte(i * i / 7)
	}
	var pngFile, jpegFile, gifFile, zipFile, gzipFile bytes.Buffer
	archive := zip.NewWriter(&zipFile)
	entry, err := archive.CreateHeader(&zip.FileHeader{Name: "run.log", Method: zip.Store})
	if err != nil {
		t.Fatal(err)
	}
	_, err = io.WriteString(entry, "key "+secret+"\r\n")
	stream, levelErr := gzip.NewWriterLevel(&gzipFile, gzip.NoCompression)
	stream.Name = secret
	_, streamErr := io.WriteString(stream, "key "+secret+"\r\n")
	program, programErr := os.Executable()
	if err := errors.Join(err, archive.Close(), levelErr, streamErr, stream.Close(), programErr,
		png.Encode(&pngFile, picture), jpeg.Encode(&jpegFile, picture, nil), gif.Encode(&gifFile, picture, nil)); err != nil {
		t.Fatal(err)
	}
	// Comments, as image programs write them.
	const pngHeader = 8 + 25
	chunk := "tEXtComment\x00" + secret
	comment := binary.BigEndian.AppendUint32(nil, uint32(len(chunk)-4))
	comment = binary.BigEndian.AppendUint32(append(comment, chunk...), crc32.ChecksumIEEE([]byte(chunk)))
	pngData := slices.Insert(pngFile.Bytes(), pngHeader, comment...)
	jpegData := slices.Insert(jpegFile.Bytes(), 2, append([]byte{0xff, 0xfe, 0, byte(len(secret) + 2)}, secret...)...)
	gifData := slices.Insert(gifFile.Bytes(), gifFile.Len()-1, append(append([]byte{0x21, 0xfe, byte(len(secret))}, secret...), 0)...)
	for format, data := range map[string][]byte{"png": pngData, "jpeg": jpegData, "gif": gifData} {
		if _, got, err := image.Decode(bytes.NewReader(data)); err != nil || got != format {
			t.Fatalf("the %s file is damaged: %q, %v", format, got, err)
		}
	}
	return map[string][]byte{
		"shot-png": pngData, "shot.jpeg-1": jpegData, "shot-gif.bak": gifData, "logs-zip": zipFile.Bytes(), "run.gz": gzipFile.Bytes(),
		"tool.exe": append(readFile(t, program)[:64<<10:64<<10], secret...),
	}
}

func TestEvidenceDirKeepsRealBinaryFiles(t *testing.T) {
	const secret = "binary-Secret-4pLm8Zt2"
	register(t, secret)
	dir := t.TempDir()
	files := binaryFiles(t, secret)
	for name, data := range files {
		if !bytes.Contains(data, []byte(secret)) {
			t.Fatalf("%s does not hold the secret, so it proves nothing", name)
		}
	}
	files["late-nul.dat"] = []byte(strings.Repeat("caf\xe9 ", evidenceSniffBytes) + secret + "\x00")
	// No secret and no NUL byte: read as text, but nothing to mask.
	files["clean.csv"] = []byte("caf\xe9;d\xe9j\xe0 vu\r\n")
	files["short.zlib"] = []byte("\x78\xda\xcb\x2f\x4a\x49\x2d\x52\x30\x34\x57\x28\x4a\x4d\x2b\x2d\x4e\x4d\xb1\x56\xc8\x87\x88\x58\x28\x24\x26\x27\xa7\x16\x94" +
		"\x20\x09\x59\xa2\x2b\x32\x32\x50\x28\x4f\x2c\x56\x28\x4e\xcd\x2b\x51\x48\x4a\x4c\xce\x06\x00\xf7\xa1\x1a\x0a")
	before := map[string]os.FileInfo{}
	for name, data := range files {
		writeFile(t, filepath.Join(dir, name), data)
		before[name], _ = os.Stat(filepath.Join(dir, name))
	}
	if err := EvidenceDir(dir); err != nil {
		t.Fatalf("EvidenceDir: %v", err)
	}
	for name, data := range files {
		if got := readFile(t, filepath.Join(dir, name)); !bytes.Equal(got, data) {
			t.Errorf("%s changed: %d bytes, want %d", name, len(got), len(data))
		}
		if after, _ := os.Stat(filepath.Join(dir, name)); !os.SameFile(before[name], after) || !after.ModTime().Equal(before[name].ModTime()) {
			t.Errorf("%s was rewritten although it must stay as it is", name)
		}
	}
}
