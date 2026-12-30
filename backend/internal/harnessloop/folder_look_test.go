package harnessloop

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// lookedAtShop is a small project whose folder the app looks at again and again.
type lookedAtShop struct {
	folder  string
	looks   *folderLooks
	watched *watchedFolder
	// clock is moved by hand, so that no test waits for minutes.
	clock time.Time
}

func newLookedAtShop(test *testing.T, ignoreGlobs ...string) *lookedAtShop {
	test.Helper()
	repository := newLookRepository(test, filepath.Join(test.TempDir(), "Shop"))
	return lookAtShop(test, repository, ignoreGlobs...)
}

// newLookRepository makes a project with an ignored folder that holds one file of the commit all the same.
func newLookRepository(test *testing.T, folder string) string {
	test.Helper()
	for name, content := range map[string]string{
		".gitignore": "build/\n*.log\n", "index.js": "first\n", "src/cart.js": "cart one\n", "src/price.js": "price 1\n",
		"build/kept.txt": "kept\n", "windows.txt": "one\r\ntwo\r\n", "docs/a/deep/note.md": "note\n",
	} {
		writeInFolder(test, folder, name, content)
	}
	for _, arguments := range [][]string{
		{"init", "-b", "work"}, {"config", "user.email", "shop@example.test"}, {"config", "user.name", "Shop"},
		{"config", "core.autocrlf", "false"}, {"add", "-A"}, {"add", "-f", "build/kept.txt"}, {"commit", "-m", "start"},
	} {
		runGit(test, folder, arguments...)
	}
	return folder
}

func lookAtShop(test *testing.T, folder string, ignoreGlobs ...string) *lookedAtShop {
	test.Helper()
	canonical, folderError := canonicalFolder(folder)
	if folderError != nil {
		test.Fatal(folderError)
	}
	shop := &lookedAtShop{folder: folder, clock: time.Now()}
	shop.looks = newFolderLooks(filepath.Join(test.TempDir(), folderLooksDirName), func() time.Time { return shop.clock })
	shop.watched = shop.looks.folderFor(canonical, ignoreGlobs)
	return shop
}

func (shop *lookedAtShop) look(test *testing.T) FolderRevision {
	test.Helper()
	seen, lookError := shop.watched.lookFreely(context.Background())
	if lookError != nil {
		test.Fatal(lookError)
	}
	return seen
}

// requireRight compares the look with a complete reading of the folder, the way every check of a task reads it.
func (shop *lookedAtShop) requireRight(test *testing.T, when string) FolderRevision {
	test.Helper()
	seen := shop.look(test)
	wanted, captureError := captureWorktreeSnapshotWithOptions(context.Background(), shop.watched.folder, shop.watched.ignoreGlobs)
	if captureError != nil {
		test.Fatal(captureError)
	}
	if seen.Revision != wanted.Revision || seen.Tree != wanted.TreeSHA {
		test.Errorf("%s the look finds %s (tree %s), a complete reading %s (tree %s):\n%s", when, seen.Revision, seen.Tree,
			wanted.Revision, wanted.TreeSHA, runGit(test, shop.folder, "diff", "--stat", seen.Tree, wanted.TreeSHA))
	}
	return seen
}

// requireNothingRead makes sure that the next look only compares names, sizes, and times.
func (shop *lookedAtShop) requireNothingRead(test *testing.T, when string) {
	test.Helper()
	before := shop.watched.known
	shop.look(test)
	if shop.watched.known != before {
		test.Errorf("%s the folder was read again", when)
	}
}

func (shop *lookedAtShop) write(test *testing.T, name, content string) {
	test.Helper()
	writeInFolder(test, shop.folder, name, content)
}

func (shop *lookedAtShop) path(name string) string {
	return filepath.Join(shop.folder, filepath.FromSlash(name))
}

// writeUnnoticed replaces a file by as many other bytes and puts its write time back, as some tools do.
func (shop *lookedAtShop) writeUnnoticed(test *testing.T, name, content string) {
	test.Helper()
	before, statError := os.Stat(shop.path(name))
	if statError != nil {
		test.Fatal(statError)
	}
	if before.Size() != int64(len(content)) {
		test.Fatalf("this sample proves nothing: %s has %d bytes, the new content %d", name, before.Size(), len(content))
	}
	shop.write(test, name, content)
	if timeError := os.Chtimes(shop.path(name), before.ModTime(), before.ModTime()); timeError != nil {
		test.Fatal(timeError)
	}
}

func (shop *lookedAtShop) remove(test *testing.T, name string) {
	test.Helper()
	if removeError := os.RemoveAll(shop.path(name)); removeError != nil {
		test.Fatal(removeError)
	}
}

func (shop *lookedAtShop) rename(test *testing.T, from, to string) {
	test.Helper()
	if renameError := os.Rename(shop.path(from), shop.path(to)); renameError != nil {
		test.Fatal(renameError)
	}
}

// folderEdit is one thing that a user, a worker, or Git does in a folder.
type folderEdit struct {
	name string
	do   func(test *testing.T, shop *lookedAtShop)
	// isSame: the edit does not change what the folder stands for.
	isSame bool
	// readsAll: only a complete look can tell what Git makes of the files now.
	readsAll bool
	// noLook: nothing has to be read for it.
	noLook bool
}

// The look with the kept staging area has to give the same revision as a complete reading, after every edit, one after
// another on the same staging area. And when nothing more happens, it has to read nothing.
func TestFolderLook_FindsTheSameAsACompleteReading(test *testing.T) {
	if !lookSeesChangeTimes(test) {
		test.Log("this disk has no change times, so edits whose write time was put back are left to the complete look")
	}
	edits := []folderEdit{
		{name: "a changed file", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, "index.js", "second version\n") }},
		{name: "a new file", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, "src/new file.js", "AAAA\n") }},
		{name: "a new file with special letters", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, "src/Giá [1].js", "x\n") }},
		{name: "the same size and the old time in a file of the commit", do: func(test *testing.T, shop *lookedAtShop) {
			shop.writeUnnoticed(test, "src/cart.js", "cart two\n")
		}},
		{name: "the same size and the old time in a new file", do: func(test *testing.T, shop *lookedAtShop) {
			shop.writeUnnoticed(test, "src/new file.js", "BBBB\n")
		}},
		{name: "only a new time", isSame: true, do: func(test *testing.T, shop *lookedAtShop) {
			if timeError := os.Chtimes(shop.path("src/cart.js"), time.Now(), time.Now().Add(-time.Hour)); timeError != nil {
				test.Fatal(timeError)
			}
		}},
		{name: "a file back as it was in the commit", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, "index.js", "first\n") }},
		{name: "a deleted file", do: func(test *testing.T, shop *lookedAtShop) { shop.remove(test, "src/price.js") }},
		{name: "the deleted file again", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, "src/price.js", "price 1\n") }},
		{name: "a renamed file", do: func(test *testing.T, shop *lookedAtShop) { shop.rename(test, "src/price.js", "src/prices.js") }},
		{name: "a renamed folder", do: func(test *testing.T, shop *lookedAtShop) { shop.rename(test, "docs/a", "docs/b") }},
		{name: "a new folder in a new folder", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, "lib/one/two.js", "x\n") }},
		{name: "a file in the new folder", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, "lib/one/three.js", "x\n") }},
		{name: "a file becomes a folder", do: func(test *testing.T, shop *lookedAtShop) {
			shop.remove(test, "index.js")
			shop.write(test, "index.js/part.js", "x\n")
		}},
		{name: "the folder becomes a file again", do: func(test *testing.T, shop *lookedAtShop) {
			shop.remove(test, "index.js")
			shop.write(test, "index.js", "third\n")
		}},
		{name: "a file of the commit in an ignored folder", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, "build/kept.txt", "changed\n") }},
		{name: "that file deleted", do: func(test *testing.T, shop *lookedAtShop) { shop.remove(test, "build/kept.txt") }},
		{name: "that file again", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, "build/kept.txt", "back\n") }},
		{name: "a new file in an ignored folder", isSame: true, noLook: true, do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, "build/output.bin", "x\n")
		}},
		{name: "a new ignored file", isSame: true, do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, "src/debug.log", "one\n") }},
		{name: "the ignored file grows", isSame: true, noLook: true, do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, "src/debug.log", "one\ntwo\n")
		}},
		{name: "the ignored file is deleted", isSame: true, noLook: true, do: func(test *testing.T, shop *lookedAtShop) {
			shop.remove(test, "src/debug.log")
		}},
		{name: "a file that is ignored from now on", do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, ".gitignore", "build/\n*.log\nlib/\n")
		}},
		{name: "a file in the folder that is ignored now", isSame: true, noLook: true, do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, "lib/one/four.js", "x\n")
		}},
		{name: "a file that is not ignored any more", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, ".gitignore", "*.log\n") }},
		{name: "a new file in a folder that was ignored", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, "build/deep/output.bin", "x\n") }},
		{name: "an ignore rule on this computer only", do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, ".git/info/exclude", "docs/\n")
		}},
		{name: "ignore rules in a folder that ignore themselves", do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, "lib/.gitignore", "*\n")
		}},
		{name: "those rules changed", do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, "lib/.gitignore", "*\n!one\n!one/two.js\n")
		}},
		{name: "a settings file that the app hides", do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, ".git/info/exclude", "docs/\n/.agents/hooks.json\n")
			shop.write(test, ".agents/hooks.json", "{}\n")
		}},
		{name: "a worker changes that hidden file", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, ".agents/hooks.json", "[]\n") }},
		{name: "the user stages a file", isSame: true, noLook: true, do: func(test *testing.T, shop *lookedAtShop) {
			runGit(test, shop.folder, "add", "src/prices.js")
		}},
		{name: "a commit of one file", do: func(test *testing.T, shop *lookedAtShop) { runGit(test, shop.folder, "commit", "-m", "prices") }},
		{name: "a commit of everything", do: func(test *testing.T, shop *lookedAtShop) {
			runGit(test, shop.folder, "add", "-A")
			runGit(test, shop.folder, "commit", "-m", "everything")
		}},
		{name: "the names of the branches packed", isSame: true, do: func(test *testing.T, shop *lookedAtShop) {
			runGit(test, shop.folder, "pack-refs", "--all")
		}},
		{name: "an edit after the commit", do: func(test *testing.T, shop *lookedAtShop) { shop.write(test, "src/cart.js", "cart 3\n") }},
		{name: "another message for the last commit", do: func(test *testing.T, shop *lookedAtShop) {
			runGit(test, shop.folder, "commit", "--amend", "-m", "all")
		}},
		{name: "a file of the commit that is ignored now stays", do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, ".gitignore", "*.log\nsrc/\n")
			shop.write(test, "src/cart.js", "cart 4\n")
		}},
		{name: "another branch", readsAll: true, do: func(test *testing.T, shop *lookedAtShop) {
			runGit(test, shop.folder, "commit", "-am", "on work")
			runGit(test, shop.folder, "checkout", "-q", "-b", "other", "HEAD~1")
		}},
		{name: "a commit on that branch", do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, "index.js", "of the other branch\n")
			runGit(test, shop.folder, "commit", "-am", "on other")
		}},
		{name: "no branch at all", readsAll: true, isSame: true, do: func(test *testing.T, shop *lookedAtShop) {
			runGit(test, shop.folder, "checkout", "-q", "--detach")
		}},
		{name: "a repository of its own in the folder", do: func(test *testing.T, shop *lookedAtShop) {
			newLookRepository(test, shop.path("tool"))
		}},
		{name: "an edit inside that repository", isSame: true, noLook: true, do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, "tool/index.js", "inside\n")
		}},
		{name: "that repository becomes a plain folder", do: func(test *testing.T, shop *lookedAtShop) { shop.remove(test, "tool/.git") }},
		{name: "automatic line endings", readsAll: true, do: func(test *testing.T, shop *lookedAtShop) {
			runGit(test, shop.folder, "config", "core.autocrlf", "true")
		}},
		{name: "Unix line endings in a file whose commit has the others", do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, "windows.txt", "one\ntwo\nthree\n")
		}},
		{name: "the line endings of the commit again", do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, "windows.txt", "one\r\ntwo\r\nthree\r\nfour\r\n")
		}},
		{name: "a rule that stores the same file differently", readsAll: true, do: func(test *testing.T, shop *lookedAtShop) {
			shop.write(test, ".gitattributes", "windows.txt text\n")
		}},
	}
	shop := newLookedAtShop(test)
	seen := shop.requireRight(test, "at first")
	shop.requireNothingRead(test, "after the first look")
	for _, edit := range edits {
		if strings.HasPrefix(edit.name, "the same size and the old time") && !lookSeesChangeTimes(test) {
			continue
		}
		knownBefore, completeBefore := shop.watched.known, shop.watched.known.completeLookAt
		shop.clock = shop.clock.Add(time.Second)
		edit.do(test, shop)
		after := shop.requireRight(test, "after "+edit.name)
		if (after == seen) != edit.isSame {
			test.Errorf("after %s the revision goes from %s to %s, stays the same: want %v", edit.name, seen.Revision, after.Revision, edit.isSame)
		}
		if wasComplete := shop.watched.known.completeLookAt != completeBefore; wasComplete != edit.readsAll {
			test.Errorf("after %s the whole folder was read: %v, want %v", edit.name, wasComplete, edit.readsAll)
		}
		if edit.noLook && shop.watched.known != knownBefore {
			test.Errorf("%s made Git read the folder", edit.name)
		}
		shop.requireNothingRead(test, "when nothing happened after "+edit.name+",")
		seen = after
	}
}

// lookSeesChangeTimes reports whether the disk of the tests tells when a file was changed last, beside its write time.
func lookSeesChangeTimes(test *testing.T) bool {
	test.Helper()
	file := filepath.Join(test.TempDir(), "file")
	if writeError := os.WriteFile(file, []byte("x"), 0o600); writeError != nil {
		test.Fatal(writeError)
	}
	stamp, statError := statFile(file)
	if statError != nil {
		test.Fatal(statError)
	}
	return stamp.CTime != 0
}

// Files on the ignore list of the project never count, whether Git knows them or not, and nothing is read for them.
func TestFolderLook_IgnoreListOfTheProject(test *testing.T) {
	shop := newLookedAtShop(test, "docs/**", "*.csproj", "Library/**")
	shop.write(test, "Shop.csproj", "one\n")
	before := shop.requireRight(test, "at first")
	for _, name := range []string{"docs/a/deep/note.md", "docs/new.md", "Shop.csproj", "src/Other.csproj", "Library/cache/a.bin"} {
		shop.write(test, name, "ignored by the project\n")
		shop.requireNothingRead(test, "after a write to "+name)
	}
	if after := shop.requireRight(test, "after five ignored files"); after != before {
		test.Errorf("ignored files change the revision from %s to %s", before.Revision, after.Revision)
	}
	shop.write(test, "src/cart.js", "real work\n")
	if after := shop.requireRight(test, "after real work"); after == before {
		test.Error("real work does not change the revision")
	}
}

// A project may be a folder below the top of its repository, or a copy that shares its repository with another folder.
func TestFolderLook_OtherShapesOfAProject(test *testing.T) {
	repository := newLookRepository(test, filepath.Join(test.TempDir(), "Shop"))
	runGit(test, repository, "worktree", "add", "-q", "-b", "copy", filepath.Join(filepath.Dir(repository), "Copy"))
	for name, place := range map[string]struct{ folder, inside string }{
		"below the top": {filepath.Join(repository, "src"), "cart.js"},
		"a copy":        {filepath.Join(filepath.Dir(repository), "Copy"), "src/cart.js"},
	} {
		test.Run(name, func(test *testing.T) {
			shop := lookAtShop(test, place.folder, "*.csproj")
			before := shop.requireRight(test, "at first")
			shop.write(test, place.inside, "changed\n")
			if after := shop.requireRight(test, "after an edit"); after == before {
				test.Error("an edit does not change the revision")
			}
			shop.write(test, "Shop.csproj", "x\n")
			shop.requireRight(test, "after a file on the ignore list")
			writeInFolder(test, repository, "other.js", name+"\n")
			shop.requireRight(test, "after an edit in another folder of the repository")
			runGit(test, shop.folder, "commit", "-q", "-a", "-m", name)
			shop.requireRight(test, "after a commit")
			shop.requireNothingRead(test, "after the last look")
		})
	}
}

// Two files that were written in the same moment with the same size differ in nothing but their content. When they change
// places, both have to be read again.
func TestFolderLook_TwoFilesChangePlaces(test *testing.T) {
	shop := newLookedAtShop(test)
	shop.write(test, "left/a.js", "1111\n")
	shop.write(test, "right/a.js", "2222\n")
	moment := time.Now().Add(-time.Hour)
	for _, name := range []string{"left/a.js", "right/a.js"} {
		if timeError := os.Chtimes(shop.path(name), moment, moment); timeError != nil {
			test.Fatal(timeError)
		}
	}
	before := shop.requireRight(test, "at first")
	shop.rename(test, "left", "between")
	shop.rename(test, "right", "left")
	shop.rename(test, "between", "right")
	if after := shop.requireRight(test, "after the folders changed places"); after == before {
		test.Error("the revision stays the same")
	}
}
