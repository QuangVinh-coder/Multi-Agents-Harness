package daemon

import (
	"os/exec"
	"strings"
	"testing"
)

// runGitMergeTest runs one Git command in a sample project of a test and returns what it printed.
func runGitMergeTest(test *testing.T, folder string, arguments ...string) string {
	test.Helper()
	command := exec.Command("git", arguments...)
	command.Dir = folder
	output, gitError := command.CombinedOutput()
	if gitError != nil {
		test.Fatalf("git -C %s %v: %v\n%s", folder, arguments, gitError, string(output))
	}
	return strings.TrimSpace(string(output))
}
