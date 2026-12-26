//go:build windows

package writefolders

import (
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

// linkFolder makes a junction, the folder link that every Windows user may create.
func linkFolder(test *testing.T, target, link string) {
	test.Helper()
	output, linkError := exec.Command("cmd", "/c", "mklink", "/J", link, target).CombinedOutput()
	if linkError != nil {
		test.Fatalf("make the junction: %v\n%s", linkError, output)
	}
}

func TestEverySpellingOfAWindowsPathIsTheSamePlace(test *testing.T) {
	shop := newSample(test)
	inside := filepath.Join(shop.project, "src", "cart.js")
	outside := filepath.Join(shop.parent, "Shop2", "cart.js")
	spellings := map[string]func(path string) string{
		"small letters":    strings.ToLower,
		"capital letters":  strings.ToUpper,
		"forward slashes":  filepath.ToSlash,
		"long path prefix": func(path string) string { return `\\?\` + path },
		"short names":      shortName,
	}
	for name, spell := range spellings {
		if refusal := shop.folders.Refuse(spell(inside), ""); refusal != nil {
			test.Errorf("%s: %q was refused: %v", name, spell(inside), refusal)
		}
		if refusal := shop.folders.Refuse(spell(outside), ""); refusal == nil {
			test.Errorf("%s: %q was not refused", name, spell(outside))
		}
	}
	for name, target := range map[string]string{
		"another drive":              `Q:\secret.txt`,
		"network path":               `\\localhost\share\secret.txt`,
		"root of the drive":          `\secret.txt`,
		"Unix shell path":            "/q/secret.txt",
		"device path":                `\\.\C:\secret.txt`,
		"parent through long prefix": `\\?\` + shop.project + `\..\secret.txt`,
	} {
		if refusal := shop.folders.Refuse(target, ""); refusal == nil {
			test.Errorf("%s: %q was not refused", name, target)
		}
	}
}

// shortName returns the old 8.3 spelling of the folder of a file, or the same path on a drive that keeps no short names.
func shortName(path string) string {
	folder, name := filepath.Split(path)
	encoded, encodeError := windows.UTF16PtrFromString(filepath.Clean(folder))
	if encodeError != nil {
		return path
	}
	buffer := make([]uint16, windows.MAX_LONG_PATH)
	length, shortError := windows.GetShortPathName(encoded, &buffer[0], uint32(len(buffer)))
	if shortError != nil || length == 0 {
		return path
	}
	return filepath.Join(windows.UTF16ToString(buffer[:length]), name)
}
