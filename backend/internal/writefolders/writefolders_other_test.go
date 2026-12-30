//go:build !windows

package writefolders

import (
	"os"
	"testing"
)

func linkFolder(test *testing.T, target, link string) {
	test.Helper()
	if linkError := os.Symlink(target, link); linkError != nil {
		test.Fatal(linkError)
	}
}
