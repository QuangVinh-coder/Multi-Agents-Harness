package process

import (
	"fmt"
	"os"
	"os/exec"
	"sync"
	"testing"
)

// The app keeps a chat, a terminal, and its daemon alive by starting its own program file again in the background. The first word
// of the command line is the role of the new process: "chat-host", "pty-host", or "daemon".
//
// In a test the own program file is the test program. It does not know these words, so the new process would run all tests again,
// and each of them would start the next one. These processes do not end with the test: such a chain once reached 2,567 processes
// and 121.8 GB of memory and stopped the computer.

var (
	allowedSelfExecRolesLock sync.Mutex
	// allowedSelfExecRoles holds the roles for which this test program may start itself. The real app never reads it.
	allowedSelfExecRoles = map[string]bool{}
)

// AllowTestSelfExec lets this test program start itself in the background for one role, for example "chat-host". The app asks
// RefuseTestSelfExec before each such start, and that refuses every role that was not allowed here.
//
// WARNING: call it only in a TestMain that does the work of this role itself and ends the process before it reaches the tests.
// Anywhere else the new process runs all tests again, and each of them starts the next one until the memory is full.
func AllowTestSelfExec(role string) {
	allowedSelfExecRolesLock.Lock()
	defer allowedSelfExecRolesLock.Unlock()
	allowedSelfExecRoles[role] = true
}

// RefuseTestSelfExec returns an error when a test program is about to start its own file again for a role that nobody allowed with
// AllowTestSelfExec. Whoever starts a background process of the app has to ask it first and must not start anything on an error.
// In the real app, and for every other program file, it returns nil.
//
// WARNING: never ask a variable of the environment whether this is a test or whether a role is allowed. A chat hands its
// environment on to its agent, and a daemon that is started in such a chat would find the variable there and refuse every chat.
func RefuseTestSelfExec(program, role string) error {
	if !testing.Testing() {
		return nil
	}
	allowedSelfExecRolesLock.Lock()
	isAllowed := allowedSelfExecRoles[role]
	allowedSelfExecRolesLock.Unlock()
	if isAllowed {
		return nil
	}
	isOwnFile, compareError := isOwnProgramFile(program)
	if compareError != nil {
		// Nobody knows which file this is, so it may be the test program. A refused start makes one test fail, but a start by
		// mistake fills the memory of the computer, so the answer is no.
		return fmt.Errorf("a test program must not start %s as %q without process.AllowTestSelfExec(%q), because it may be the test program itself: %w",
			program, role, role, compareError)
	}
	if isOwnFile {
		return fmt.Errorf("this test program must not start itself as %q: it would run all its tests again, and each of them would start the next one; "+
			"a TestMain that does the work of this role allows it with process.AllowTestSelfExec(%q)", role, role)
	}
	return nil
}

// isOwnProgramFile returns true when a start of program would run the file of this process once more. It compares the files and not
// their names, because Windows accepts the same file as "D:\ao.exe", "d:\AO.EXE", and under a short name such as "INTEGR~1.EXE".
func isOwnProgramFile(program string) (bool, error) {
	startedPath, lookError := exec.LookPath(program)
	if lookError != nil {
		// There is no program under this name. The start fails by itself, and its own message names the reason.
		return false, nil //nolint:nilerr // the failed search is the answer: nothing can be started
	}
	startedFile, startedError := os.Stat(startedPath)
	if startedError != nil {
		return false, startedError
	}
	ownPath, ownPathError := os.Executable()
	if ownPathError != nil {
		return false, ownPathError
	}
	ownFile, ownError := os.Stat(ownPath)
	if ownError != nil {
		return false, ownError
	}
	return os.SameFile(startedFile, ownFile), nil
}
