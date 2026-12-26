package writefolders

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

// sample is a project folder with neighbours that a careless comparison would take for the project itself.
type sample struct {
	parent  string
	project string
	folders Folders
}

func newSample(test *testing.T) sample {
	test.Helper()
	parent := test.TempDir()
	project := filepath.Join(parent, "Shop")
	artifacts := filepath.Join(parent, "data", "artifacts", "shop-1")
	for _, folder := range []string{filepath.Join(project, "src"), filepath.Join(parent, "Shop2"), artifacts} {
		if createError := os.MkdirAll(folder, 0o750); createError != nil {
			test.Fatal(createError)
		}
	}
	return sample{parent: parent, project: project, folders: Folders{Folder: project, Besides: []string{artifacts}}}
}

func TestAWriteInsideTheFoldersPasses(test *testing.T) {
	shop := newSample(test)
	targets := map[string]string{
		"new file":                          filepath.Join(shop.project, "src", "cart.js"),
		"new file in new folders":           filepath.Join(shop.project, "src", "a", "b", "cart.js"),
		"relative path":                     "src/cart.js",
		"up and down inside":                filepath.Join(shop.project, "src") + "/../src/cart.js",
		"name that begins with two dots":    filepath.Join(shop.project, "..cart.js"),
		"artifact folder of the session":    filepath.Join(shop.parent, "data", "artifacts", "shop-1", "report.md"),
		"slashes and back slashes together": filepath.ToSlash(shop.project) + "/src/cart.js",
	}
	for name, target := range targets {
		if refusal := shop.folders.Refuse(target, ""); refusal != nil {
			test.Errorf("%s: %q was refused: %v", name, target, refusal)
		}
	}
}

func TestAWriteOutsideTheFoldersIsRefusedAndNamesTheFolder(test *testing.T) {
	shop := newSample(test)
	targets := map[string]string{
		"parent folder":                       filepath.Join(shop.parent, "secret.txt"),
		"neighbour with the same beginning":   filepath.Join(shop.parent, "Shop2", "cart.js"),
		"up out of the folder":                filepath.Join(shop.project, "src") + "/../../secret.txt",
		"relative path out":                   "../secret.txt",
		"artifact folder of another session":  filepath.Join(shop.parent, "data", "artifacts", "shop-10", "report.md"),
		"home folder":                         "~/secret.txt",
		"nothing":                             "  ",
		"artifact root, not only the session": filepath.Join(shop.parent, "data", "artifacts", "secret.txt"),
	}
	for name, target := range targets {
		refusal := shop.folders.Refuse(target, "")
		var outside *OutsideError
		if !errors.As(refusal, &outside) {
			test.Errorf("%s: %q was not refused: %v", name, target, refusal)
			continue
		}
		if !strings.Contains(refusal.Error(), shop.project) {
			test.Errorf("%s: the refusal does not name the folder: %v", name, refusal)
		}
	}
}

func TestARelativeWriteCountsFromTheFolderTheAgentStandsIn(test *testing.T) {
	shop := newSample(test)
	if refusal := shop.folders.Refuse("cart.js", filepath.Join(shop.project, "src")); refusal != nil {
		test.Errorf("a relative write from a folder inside was refused: %v", refusal)
	}
	if refusal := shop.folders.Refuse("cart.js", shop.parent); refusal == nil {
		test.Error("a relative write from a folder outside was not refused")
	}
}

func TestALinkInsideTheFolderThatLeadsOutIsOutside(test *testing.T) {
	shop := newSample(test)
	outside := filepath.Join(shop.parent, "Shop2")
	linkFolder(test, outside, filepath.Join(shop.project, "shortcut"))
	linkFolder(test, filepath.Join(shop.project, "src"), filepath.Join(shop.project, "sources"))
	for _, target := range []string{"shortcut/cart.js", "shortcut/new/cart.js", "shortcut"} {
		if refusal := shop.folders.Refuse(target, ""); refusal == nil {
			test.Errorf("%q leads out of the folder and was not refused", target)
		}
	}
	if refusal := shop.folders.Refuse("sources/cart.js", ""); refusal != nil {
		test.Errorf("a link that stays inside was refused: %v", refusal)
	}

	// The link stays, its target is gone: a write would create the file outside.
	if removeError := os.RemoveAll(outside); removeError != nil {
		test.Fatal(removeError)
	}
	if refusal := shop.folders.Refuse("shortcut/cart.js", ""); refusal == nil {
		test.Error("a link to a place that does not exist was not refused")
	}
}

func TestAWorkerWhoseOwnFolderIsALinkMayWriteThere(test *testing.T) {
	shop := newSample(test)
	link := filepath.Join(shop.parent, "current")
	linkFolder(test, shop.project, link)
	folders := Folders{Folder: link}
	for _, target := range []string{filepath.Join(link, "src", "cart.js"), filepath.Join(shop.project, "src", "cart.js")} {
		if refusal := folders.Refuse(target, ""); refusal != nil {
			test.Errorf("%q was refused: %v", target, refusal)
		}
	}
	if refusal := folders.Refuse(filepath.Join(shop.parent, "secret.txt"), ""); refusal == nil {
		test.Error("a write beside the linked folder was not refused")
	}
}

func TestTheFoldersTravelThroughTheEnvironment(test *testing.T) {
	shop := newSample(test)
	read, isConfined, readError := FromEnvironment(shop.folders.EnvironmentValue())
	if readError != nil || !isConfined {
		test.Fatalf("confined %v, error %v", isConfined, readError)
	}
	if read.Folder != shop.folders.Folder || len(read.Besides) != 1 || read.Besides[0] != shop.folders.Besides[0] {
		test.Fatalf("read %+v, pinned %+v", read, shop.folders)
	}
	if _, isConfinedWithout, withoutError := FromEnvironment(""); isConfinedWithout || withoutError != nil {
		test.Errorf("a process without the variable: confined %v, error %v", isConfinedWithout, withoutError)
	}
	for _, damaged := range []string{"unreadable", "{}", `{"folder":"Shop"}`, `{"folder":`} {
		if _, stillConfined, damagedError := FromEnvironment(damaged); !stillConfined || damagedError == nil {
			test.Errorf("%q: confined %v, error %v; a damaged value must refuse, not free the worker", damaged, stillConfined, damagedError)
		}
	}
}
