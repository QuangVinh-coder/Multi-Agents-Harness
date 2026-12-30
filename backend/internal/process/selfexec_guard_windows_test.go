//go:build windows

package process_test

import (
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

// shortNameOf returns the old short name that Windows keeps for a path, for example "INTEGR~1.EXE", or the path itself on a disk
// that keeps no short names.
func shortNameOf(test *testing.T, path string) string {
	test.Helper()
	longName, encodeError := windows.UTF16PtrFromString(path)
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	shortName := make([]uint16, windows.MAX_LONG_PATH)
	length, nameError := windows.GetShortPathName(longName, &shortName[0], uint32(len(shortName)))
	if nameError != nil {
		test.Fatal(nameError)
	}
	return windows.UTF16ToString(shortName[:length])
}

// Windows accepts many names for one file, and the app may have been started through any of them.
func TestTestProgramIsRecognizedUnderEveryWindowsSpelling(test *testing.T) {
	program := ownProgram(test)
	spellings := map[string]string{
		"small letters":     strings.ToLower(program),
		"capital letters":   strings.ToUpper(program),
		"short name":        shortNameOf(test, program),
		"forward slashes":   filepath.ToSlash(program),
		"without its .exe":  strings.TrimSuffix(program, filepath.Ext(program)),
		"way through a dot": filepath.Dir(program) + `\.\` + filepath.Base(program),
	}
	for description, spelling := range spellings {
		test.Run(description, func(test *testing.T) {
			test.Log(spelling)
			requireRefusal(test, spelling, "chat-host")
		})
	}
}
