package agentlaunch

import (
	"bufio"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const helperVariable = "AO_TEST_LONG_RUNNING_TOOL"

// startTool runs a program as a session does with a tool that stays open, and returns when it runs. The program is a copy of this
// test; it ends when its input closes.
func startTool(test *testing.T, program string) (end func(), hasEnded func() bool) {
	test.Helper()
	command := exec.Command(program, "-test.run=^"+test.Name()+"$")
	command.Env = append(os.Environ(), helperVariable+"=1")
	input, inputError := command.StdinPipe()
	output, outputError := command.StdoutPipe()
	if inputError != nil || outputError != nil {
		test.Fatal(errors.Join(inputError, outputError))
	}
	if startError := command.Start(); startError != nil {
		test.Fatal(startError)
	}
	ended := make(chan struct{})
	firstLine := bufio.NewScanner(output)
	if !firstLine.Scan() || firstLine.Text() != "running" {
		test.Fatalf("the tool says %q", firstLine.Text())
	}
	go func() {
		_, _ = io.Copy(io.Discard, output)
		_ = command.Wait()
		close(ended)
	}()
	end = func() {
		_ = input.Close()
		<-ended
	}
	test.Cleanup(end)
	hasEnded = func() bool {
		select {
		case <-ended:
			return true
		default:
			return false
		}
	}
	return end, hasEnded
}

func beTheTool() bool {
	if os.Getenv(helperVariable) == "" {
		return false
	}
	_, _ = os.Stdout.WriteString("running\n")
	_, _ = io.Copy(io.Discard, os.Stdin)
	return true
}

// buildAgain writes this test as a program that differs from the last one, as a new build does.
func buildAgain(test *testing.T, program, difference string, builtAt time.Time) string {
	test.Helper()
	own, ownError := os.Executable()
	if ownError != nil {
		test.Fatal(ownError)
	}
	content, readError := os.ReadFile(own)
	if readError != nil {
		test.Fatal(readError)
	}
	built := string(content) + difference
	writeProgram(test, program, built, builtAt)
	return built
}

func wantSameProgram(test *testing.T, path, content string) {
	test.Helper()
	found, readError := os.ReadFile(path)
	if readError != nil || string(found) != content {
		test.Errorf("%s is not the new program: %d bytes, %v", path, len(found), readError)
	}
}

// Sessions outlive the daemon. When it is built again and started, a tool of an older session may still run from the prepared
// program, and Windows then refuses to delete or overwrite it.
func TestARebuiltDaemonStartsWhileAnOlderToolStillRuns(test *testing.T) {
	if beTheTool() {
		return
	}
	dataDir := test.TempDir()
	program := filepath.Join(test.TempDir(), "ao-spike.exe")
	buildAgain(test, program, "build 1", time.Now().Add(-time.Hour))
	named, prepareError := prepareProgramNamedAO(program, dataDir)
	if prepareError != nil {
		test.Fatal(prepareError)
	}
	endOldTool, oldToolHasEnded := startTool(test, named)
	if removeError := os.Remove(named); removeError == nil {
		test.Fatal("Windows deleted a running program, so this test proves nothing")
	}

	secondBuild := buildAgain(test, program, "build 2", time.Now())
	again, prepareError := prepareProgramNamedAO(program, dataDir)
	if prepareError != nil {
		test.Fatalf("the daemon does not start: %v", prepareError)
	}
	if again != named {
		test.Errorf("the program is now at %s; older sessions look for it at %s", again, named)
	}
	wantSameProgram(test, named, secondBuild)
	if oldToolHasEnded() {
		test.Error("the older tool was ended")
	}
	// New sessions can run it although the old one still runs beside it.
	endNewTool, _ := startTool(test, named)
	endNewTool()
	if names := namesIn(test, filepath.Dir(named)); len(names) != 2 || strings.HasSuffix(names[0], ".exe") {
		test.Errorf("the folder holds %v, want the old program without a program ending, and ao.exe", names)
	}

	// The next start clears the old program away, also when the daemon itself is still the same.
	endOldTool()
	if _, prepareError = prepareProgramNamedAO(program, dataDir); prepareError != nil {
		test.Fatal(prepareError)
	}
	if names := namesIn(test, filepath.Dir(named)); len(names) != 1 {
		test.Errorf("the folder holds %v; the old program was not cleared away", names)
	}
}

// An installed app has other programs beside "ao.exe", so its sessions run a stand-in from the data folder. After an update of the
// app it has to be replaced while a tool of an older session still runs from it, otherwise no worker could start.
func TestAnUpdatedAppReplacesItsStandInWhileAnOlderToolStillRuns(test *testing.T) {
	if beTheTool() {
		return
	}
	standInFolder := test.TempDir()
	program := filepath.Join(test.TempDir(), "ao.exe")
	noSecondName := func(string, string) error { return errors.New("the data folder is on another drive") }
	buildAgain(test, program, "version 1", time.Now().Add(-time.Hour))
	if installError := ensureWindowsAOExecutableWithLink(standInFolder, program, noSecondName); installError != nil {
		test.Fatal(installError)
	}
	standIn := filepath.Join(standInFolder, "ao.exe")
	endOldTool, oldToolHasEnded := startTool(test, standIn)
	secondVersion := buildAgain(test, program, "version 2", time.Now())
	if installError := ensureWindowsAOExecutableWithLink(standInFolder, program, noSecondName); installError != nil {
		test.Fatalf("the stand-in was not replaced: %v", installError)
	}
	wantSameProgram(test, standIn, secondVersion)
	if oldToolHasEnded() {
		test.Error("the older tool was ended")
	}
	endOldTool()
}

// When the new program cannot take the place, the old one has to be back there: an agent that finds no "ao" writes unchecked.
func TestTheOldProgramComesBackWhenTheNewOneCannotBePlaced(test *testing.T) {
	if beTheTool() {
		return
	}
	folder := test.TempDir()
	target := filepath.Join(folder, "ao.exe")
	oldProgram := buildAgain(test, target, "old", time.Now())
	endOldTool, _ := startTool(test, target)
	if replaceError := replaceProgram(filepath.Join(folder, "missing"), target); replaceError == nil {
		test.Error("a program that does not exist was put in place")
	}
	wantSameProgram(test, target, oldProgram)
	endOldTool()
}
