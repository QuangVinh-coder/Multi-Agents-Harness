package agentlaunch

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const (
	windowsProgramEnding = ".exe"
	// preparedProgramFolder is the folder below <data folder>/runtime that holds the program named "ao" and nothing else.
	preparedProgramFolder = "ao-current"
	// retiredProgramPrefix starts the name of an older program that had to make room while it was still running. The name has no
	// program ending on Windows, so nobody can start the old program from there by accident.
	retiredProgramPrefix = ".ao-retired-"
)

// UseProgramNamedAO gives the sessions of this daemon a program with the name "ao" when the daemon's own file has another name,
// for example "ao-spike.exe", which scripts/dev-harness.ps1 starts. From then on Executable returns that program. A daemon that
// is called "ao" keeps its own path, and nothing is created.
//
// The agents call the app by the bare name "ao": the settings of Claude Code and Antigravity run "ao hooks ..." before each file
// tool, and the answer decides whether a worker may write there. When they find no "ao", they go on without an answer, and Claude
// Code with full access can then change every file of the user.
//
// The program always lies at the same place, <data folder>/runtime/ao-current. So sessions that outlive a restart of the daemon
// still find it there, and it is then the program of the daemon that runs now.
//
// WARNING: a daemon must not go on when this fails. It could only start workers that nobody checks.
func UseProgramNamedAO(dataDir string) error {
	program, programError := Executable()
	if programError != nil {
		return fmt.Errorf("find the program file of this daemon: %w", programError)
	}
	if isNamedAO(program) {
		return nil
	}
	named, prepareError := prepareProgramNamedAO(program, dataDir)
	if prepareError != nil {
		return fmt.Errorf("the agents call this app by the name %q, but its program %s has another name and cannot be prepared under that name: %w",
			aoBinaryName, program, prepareError)
	}
	stableExecutable.Store(&named)
	return nil
}

func isNamedAO(program string) bool {
	return pinnedDirForExecutable(program) != ""
}

// HasProgramNamedAO reports whether the sessions of this daemon can find its program under the name "ao". It is true in every
// daemon that has started, and false for example in a test, whose program has the name of the test.
func HasProgramNamedAO() bool {
	program, programError := Executable()
	return programError == nil && isNamedAO(program)
}

// prepareProgramNamedAO puts the program under the name "ao" into a folder of its own and returns its path there.
func prepareProgramNamedAO(program, dataDir string) (string, error) {
	folder, pathError := filepath.Abs(filepath.Join(dataDir, "runtime", preparedProgramFolder))
	if pathError != nil {
		return "", pathError
	}
	if createError := os.MkdirAll(folder, 0o700); createError != nil {
		return "", createError
	}
	named := filepath.Join(folder, aoBinaryName)
	if runtime.GOOS != "windows" {
		return named, swapSymlink(named, program)
	}
	// A copy, not a second name for the same file (a hard link): that works only inside one drive, and as long as a session runs
	// it, Windows lets nobody write into the daemon's own file either.
	named += windowsProgramEnding
	return named, renewProgramCopy(program, named)
}

// IsPreparedCopy reports whether candidate is the copy of the program that UseProgramNamedAO keeps for the sessions. On Windows
// that is another file than the program, although it is the same program.
func IsPreparedCopy(program, candidate string) bool {
	if filepath.Base(filepath.Dir(candidate)) != preparedProgramFolder {
		return false
	}
	programInformation, programError := os.Stat(program)
	candidateInformation, candidateError := os.Stat(candidate)
	return programError == nil && candidateError == nil && haveSameSizeAndTime(programInformation, candidateInformation)
}

// haveSameSizeAndTime recognizes a copy without reading both files. A copy keeps the time of its program, and a program that is
// built again gets a new one.
func haveSameSizeAndTime(program, candidate os.FileInfo) bool {
	return candidate.Mode().IsRegular() && candidate.Size() == program.Size() && candidate.ModTime().Equal(program.ModTime())
}

// renewProgramCopy makes target a copy of the program, unless it is one already.
func renewProgramCopy(program, target string) error {
	programInformation, programError := os.Stat(program)
	if programError != nil {
		return programError
	}
	targetInformation, targetError := os.Stat(target)
	if targetError == nil && haveSameSizeAndTime(programInformation, targetInformation) {
		removeRetiredPrograms(filepath.Dir(target))
		return nil
	}
	newCopy, nameError := unusedName(filepath.Dir(target), ".ao-new-")
	if nameError != nil {
		return nameError
	}
	copyError := copyExecutable(program, newCopy, programInformation.ModTime())
	if copyError == nil {
		copyError = replaceProgram(newCopy, target)
	}
	if copyError != nil {
		_ = os.Remove(newCopy)
		return copyError
	}
	return nil
}

// replaceProgram moves a new program to target, also while the program that lies there is still running, for example a tool of a
// session that has survived the restart of the daemon.
//
// WARNING: Windows neither deletes nor overwrites a running program, it only lets it be renamed. So the old program gets another
// name first, the new one follows at once, and the old one goes back to its place when that fails. While the place is empty, an
// agent finds no "ao" and writes without being checked, so nothing slow may happen between these steps.
func replaceProgram(newProgram, target string) error {
	removeRetiredPrograms(filepath.Dir(target))
	replaceError := os.Rename(newProgram, target)
	if replaceError == nil {
		return nil
	}
	targetInformation, targetError := os.Lstat(target)
	if targetError != nil || !targetInformation.Mode().IsRegular() {
		return replaceError
	}
	retired, nameError := unusedName(filepath.Dir(target), retiredProgramPrefix)
	if nameError != nil {
		return nameError
	}
	if retireError := os.Rename(target, retired); retireError != nil {
		return errors.Join(replaceError, retireError)
	}
	if moveError := os.Rename(newProgram, target); moveError != nil {
		return errors.Join(moveError, os.Rename(retired, target))
	}
	return nil
}

// removeRetiredPrograms deletes the older programs that nobody runs any more. One that still runs stays until a later start.
func removeRetiredPrograms(folder string) {
	entries, readError := os.ReadDir(folder)
	if readError != nil {
		return
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), retiredProgramPrefix) {
			_ = os.Remove(filepath.Join(folder, entry.Name()))
		}
	}
}

func unusedName(folder, prefix string) (string, error) {
	const randomBytes = 8
	suffix := make([]byte, randomBytes)
	if _, randomError := rand.Read(suffix); randomError != nil {
		return "", randomError
	}
	return filepath.Join(folder, prefix+hex.EncodeToString(suffix)), nil
}

// CheckProgramOnPATH reports an error when a process that gets this PATH would not start this daemon's own program with the bare
// command "ao": the program is missing, or something else would be found first.
func CheckProgramOnPATH(pathValue string, executable func() (string, error), dataDir string) error {
	program, programError := executable()
	if programError != nil {
		return fmt.Errorf("find the program file of this daemon: %w", programError)
	}
	folder, folderError := pinDirectory(program, dataDir)
	if folderError != nil {
		return folderError
	}
	if folder == "" {
		return fmt.Errorf("the program %s of this daemon is not named %q", program, aoBinaryName)
	}
	firstFolder, _, _ := strings.Cut(pathValue, string(os.PathListSeparator))
	if firstFolder != folder {
		return fmt.Errorf("the search path begins with %q and not with %s, where the program %q of this daemon lies", firstFolder, folder, aoBinaryName)
	}
	named := filepath.Join(folder, aoBinaryName)
	if runtime.GOOS == "windows" {
		named += windowsProgramEnding
	}
	information, statError := os.Stat(named)
	if statError != nil {
		return statError
	}
	if !information.Mode().IsRegular() {
		return fmt.Errorf("%s is not a program", named)
	}
	return nil
}
