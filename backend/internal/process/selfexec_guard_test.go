package process_test

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
)

func ownProgram(test *testing.T) string {
	test.Helper()
	program, programError := os.Executable()
	if programError != nil {
		test.Fatal(programError)
	}
	return program
}

// requireRefusal fails unless the start is refused with an error that names the role and the function that allows it.
func requireRefusal(test *testing.T, program, role string) {
	test.Helper()
	refusal := aoprocess.RefuseTestSelfExec(program, role)
	if refusal == nil {
		test.Fatalf("this test program may start itself as %q through the name %s", role, program)
	}
	if !strings.Contains(refusal.Error(), `process.AllowTestSelfExec("`+role+`")`) {
		test.Fatalf("the refusal does not say how the role %q is allowed: %v", role, refusal)
	}
}

func TestTestProgramMayStartItselfOnlyForAnAllowedRole(test *testing.T) {
	const allowedRole, otherRole = "role-that-this-test-allows", "role-that-nobody-allows"
	requireRefusal(test, ownProgram(test), allowedRole)
	aoprocess.AllowTestSelfExec(allowedRole)
	if refusal := aoprocess.RefuseTestSelfExec(ownProgram(test), allowedRole); refusal != nil {
		test.Errorf("the allowed role is refused: %v", refusal)
	}
	requireRefusal(test, ownProgram(test), otherRole)
}

func TestTestProgramMayStartEveryOtherProgram(test *testing.T) {
	name := "ao"
	if runtime.GOOS == "windows" {
		name = "ao.exe"
	}
	anotherProgram := filepath.Join(test.TempDir(), name)
	if writeError := os.WriteFile(anotherProgram, []byte("not this test"), 0o700); writeError != nil {
		test.Fatal(writeError)
	}
	missingProgram := filepath.Join(test.TempDir(), name)
	for _, program := range []string{anotherProgram, missingProgram} {
		if refusal := aoprocess.RefuseTestSelfExec(program, "chat-host"); refusal != nil {
			test.Errorf("%s is refused, but it is not this test program: %v", program, refusal)
		}
	}
}

// A second name for the same file is still the same program.
func TestTestProgramIsRecognizedThroughALink(test *testing.T) {
	link := filepath.Join(test.TempDir(), filepath.Base(ownProgram(test)))
	linkError := os.Link(ownProgram(test), link)
	if linkError != nil {
		// The folder for temporary files may lie on another disk than this program, and only a symbolic link reaches across.
		linkError = os.Symlink(ownProgram(test), link)
	}
	if linkError != nil {
		test.Fatal(linkError)
	}
	requireRefusal(test, link, "chat-host")
}
