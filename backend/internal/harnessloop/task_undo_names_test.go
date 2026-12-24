package harnessloop

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func folderNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := walkFolder(dir, folderSpec{}, nil)
	require.NoError(t, err)
	var names []string
	for _, e := range entries {
		names = append(names, e.Kind+" "+e.Path)
	}
	return names
}

// Names and shapes the undo must get right: each is one turn, then undo, then restore.
func TestUndoAndRestore_HardNames(t *testing.T) {
	t.Parallel()
	long := "src/" + strings.Repeat("a very long folder name/", 12) + "tệp cuối cùng.txt"
	writeLong := func(t *testing.T, dir, body string) {
		full := diskPath(onDisk(dir, long))
		require.NoError(t, os.MkdirAll(diskPath(onDisk(dir, long[:strings.LastIndex(long, "/")])), 0o755))
		require.NoError(t, os.WriteFile(full, []byte(body), 0o644))
	}
	for _, tc := range []struct {
		name       string
		before, do func(t *testing.T, dir string)
	}{
		{"path longer than 260 characters, changed", func(t *testing.T, d string) { writeLong(t, d, "older") }, func(t *testing.T, d string) { writeLong(t, d, "by the AI") }},
		{"path longer than 260 characters, new", nil, func(t *testing.T, d string) { writeLong(t, d, "by the AI") }},
		{"path longer than 260 characters, deleted", func(t *testing.T, d string) { writeLong(t, d, "older") }, func(t *testing.T, d string) {
			require.NoError(t, os.RemoveAll(diskPath(onDisk(d, "src/a very long folder name"))))
		}},
		{"empty folders", func(t *testing.T, d string) {
			require.NoError(t, os.MkdirAll(filepath.Join(d, "src", "older empty", "inner"), 0o755))
		}, func(t *testing.T, d string) {
			dropPath(t, d, "src/older empty")
			require.NoError(t, os.MkdirAll(filepath.Join(d, "src", "new empty"), 0o755))
		}},
		{"folder with other capital letters", nil, func(t *testing.T, d string) {
			require.NoError(t, os.Rename(filepath.Join(d, "docs"), filepath.Join(d, "docs-tmp")))
			require.NoError(t, os.Rename(filepath.Join(d, "docs-tmp"), filepath.Join(d, "Docs")))
			putFile(t, d, "Docs/new.md", "new")
		}},
		{"write-protected older file", func(t *testing.T, d string) {
			require.NoError(t, os.Chmod(filepath.Join(d, "src", "price.js"), 0o444))
		}, func(t *testing.T, d string) {
			require.NoError(t, os.Chmod(filepath.Join(d, "src", "price.js"), 0o644))
			putFile(t, d, "src/price.js", "by the AI")
		}},
		{"repository inside the project", func(t *testing.T, d string) {
			putFile(t, d, "src/lib/own.js", "older")
			putFile(t, d, "src/lib/.gitignore", "made/\n")
			inner := filepath.Join(d, "src", "lib")
			runGit(t, inner, "init", "-b", "dev")
			runGit(t, inner, "-c", "user.name=Inner", "-c", "user.email=inner@example.invalid", "commit", "--allow-empty", "-m", "inner")
			putFile(t, d, "src/lib/made/cache.bin", "older, ignored by the inner repository, inside the scope")
		}, func(t *testing.T, d string) {
			putFile(t, d, "src/lib/own.js", "by the AI")
			putFile(t, d, "src/lib/more.js", "new")
			putFile(t, d, "src/lib/made/cache.bin", "by the AI")
		}},
		{"names with special characters", func(t *testing.T, d string) {
			putFile(t, d, "src/# chú ý; $HOME & %PATH%.txt", "older")
		}, func(t *testing.T, d string) {
			dropPath(t, d, "src/# chú ý; $HOME & %PATH%.txt")
			putFile(t, d, "src/!not[a]pattern{1,2}.txt", "new")
			putFile(t, d, "src/-rf", "new")
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			f := newUndoFolder(t)
			if tc.before != nil {
				tc.before(t, f.dir)
			}
			start, names := readLongFacts(t, f.dir), folderNames(t, f.dir)
			f.work("a", func() { tc.do(t, f.dir) })
			byAI, namesByAI := readLongFacts(t, f.dir), folderNames(t, f.dir)
			require.NotEqual(t, names, append(namesByAI, byAI["src/price.js"], byAI[long], byAI["src/lib/own.js"]), "the turn did something")

			_, err := f.undo("a")
			require.NoError(t, err)
			require.Equal(t, start, readLongFacts(t, f.dir))
			require.Equal(t, names, folderNames(t, f.dir))
			require.NoError(t, f.restore("a"))
			require.Equal(t, byAI, readLongFacts(t, f.dir))
			require.Equal(t, namesByAI, folderNames(t, f.dir))
		})
	}
}

// readLongFacts reads all files, also those whose path is too long for ordinary programs.
func readLongFacts(t *testing.T, dir string) map[string]string {
	t.Helper()
	entries, err := walkFolder(dir, folderSpec{}, nil)
	require.NoError(t, err)
	out := map[string]string{}
	for _, e := range entries {
		if e.Kind != entryFile {
			continue
		}
		info, err := os.Lstat(diskPath(onDisk(dir, e.Path)))
		require.NoError(t, err)
		body, err := os.ReadFile(diskPath(onDisk(dir, e.Path)))
		require.NoError(t, err)
		out[e.Path] = info.Mode().String() + string(body)
	}
	require.NotEmpty(t, out)
	return out
}

// Links are put back or removed as links. What they lead to is never read, changed or deleted.
func TestUndo_NeverFollowsALinkOutOfTheProject(t *testing.T) {
	t.Parallel()
	f := newUndoFolder(t)
	outside := t.TempDir()
	putFile(t, outside, "price.js", "outside, not ours")
	putFile(t, outside, "keep/me.txt", "outside, not ours")
	makeFolderLink(t, outside, filepath.Join(f.dir, "src", "older link"))
	require.NoError(t, os.Rename(filepath.Join(f.dir, "docs"), filepath.Join(f.dir, "src", "guide")))

	entries := folderNames(t, f.dir)
	require.Contains(t, entries, "link src/older link")
	f.work("a", func() {
		require.NoError(t, os.Remove(filepath.Join(f.dir, "src", "older link")))
		makeFolderLink(t, outside, filepath.Join(f.dir, "src", "new link"))
		dropPath(t, f.dir, "src/guide")
		makeFolderLink(t, outside, filepath.Join(f.dir, "src", "guide")) // a link where a folder with files was
	})
	namesByAI := folderNames(t, f.dir)
	_, err := f.undo("a")
	require.NoError(t, err)
	require.Equal(t, entries, folderNames(t, f.dir))
	require.FileExists(t, filepath.Join(f.dir, "src", "older link", "price.js"), "it still leads there")
	body, err := os.ReadFile(filepath.Join(f.dir, "src", "guide", "ghi chú kho hàng.md"))
	require.NoError(t, err)
	require.Equal(t, "ghi chú\n", string(body))

	require.NoError(t, f.restore("a"))
	require.Equal(t, namesByAI, folderNames(t, f.dir))
	require.Equal(t, map[string]string{"price.js": "outside, not ours", "keep/me.txt": "outside, not ours"}, plainFiles(t, outside))
}

func plainFiles(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	for name, body := range readLongFacts(t, dir) {
		out[name] = body[len(os.FileMode(0).String()):]
	}
	return out
}
