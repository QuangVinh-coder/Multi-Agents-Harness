package agentlaunch

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// The program of a test has the name of its package, so a test stands exactly where a daemon named "ao-spike.exe" stands.
func forgetPreparedProgram(test *testing.T) {
	test.Helper()
	stableExecutable.Store(nil)
	test.Cleanup(func() { stableExecutable.Store(nil) })
}

func programName() string {
	if runtime.GOOS == "windows" {
		return "ao.exe"
	}
	return "ao"
}

func writeProgram(test *testing.T, path, content string, builtAt time.Time) {
	test.Helper()
	if createError := os.MkdirAll(filepath.Dir(path), 0o700); createError != nil {
		test.Fatal(createError)
	}
	if writeError := os.WriteFile(path, []byte(content), 0o700); writeError != nil {
		test.Fatal(writeError)
	}
	if timeError := os.Chtimes(path, builtAt, builtAt); timeError != nil {
		test.Fatal(timeError)
	}
}

func wantProgram(test *testing.T, path, content string) {
	test.Helper()
	found, readError := os.ReadFile(path)
	if readError != nil || string(found) != content {
		test.Errorf("%s holds %q (%v), want %q", path, found, readError, content)
	}
}

func namesIn(test *testing.T, folder string) []string {
	test.Helper()
	entries, readError := os.ReadDir(folder)
	if readError != nil {
		test.Fatal(readError)
	}
	names := []string{}
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

func TestADaemonWithAnotherNameGetsAProgramNamedAO(test *testing.T) {
	forgetPreparedProgram(test)
	dataDir := test.TempDir()
	own, ownError := os.Executable()
	if ownError != nil {
		test.Fatal(ownError)
	}
	if HasProgramNamedAO() {
		test.Fatalf("this test runs from %s, so it proves nothing", own)
	}
	if _, pathError := PinnedPATH(Executable, os.Getenv, nil, dataDir); pathError == nil {
		test.Fatal("the search path of a session was built although nothing is named ao")
	}

	for _, start := range []string{"first start", "second start"} {
		if prepareError := UseProgramNamedAO(dataDir); prepareError != nil {
			test.Fatalf("%s: %v", start, prepareError)
		}
		// A real second start begins without knowing what the first one prepared.
		named, programError := Executable()
		if wanted := filepath.Join(dataDir, "runtime", "ao-current", programName()); programError != nil || named != wanted {
			test.Fatalf("%s: the sessions run %q (%v), want %q", start, named, programError, wanted)
		}
		if names := namesIn(test, filepath.Dir(named)); len(names) != 1 {
			test.Errorf("%s: the folder holds %v, want only the program", start, names)
		}
		if !HasProgramNamedAO() {
			test.Errorf("%s: the daemon does not know its prepared program", start)
		}
		sessionPath, pathError := PinnedPATH(Executable, func(string) string { return test.TempDir() }, nil, dataDir)
		if pathError != nil {
			test.Fatalf("%s: %v", start, pathError)
		}
		if checkError := CheckProgramOnPATH(sessionPath, Executable, dataDir); checkError != nil {
			test.Errorf("%s: %v", start, checkError)
		}
		ownInformation, _ := os.Stat(own)
		namedInformation, namedError := os.Stat(named)
		if namedError != nil || !haveSameSizeAndTime(ownInformation, namedInformation) {
			test.Errorf("%s: the prepared program is not this program: %v", start, namedError)
		}
		stableExecutable.Store(nil)
	}
}

func TestADaemonNamedAOKeepsItsOwnPath(test *testing.T) {
	forgetPreparedProgram(test)
	dataDir := test.TempDir()
	own := filepath.Join(test.TempDir(), programName())
	stableExecutable.Store(&own)
	if prepareError := UseProgramNamedAO(dataDir); prepareError != nil {
		test.Fatal(prepareError)
	}
	if program, programError := Executable(); programError != nil || program != own {
		test.Errorf("the sessions run %q (%v), want %q", program, programError, own)
	}
	if names := namesIn(test, dataDir); len(names) != 0 {
		test.Errorf("the data folder now holds %v", names)
	}
}

// The daemon ends when UseProgramNamedAO fails, so a failure must never look like a success.
func TestAProgramThatCannotBePreparedIsAnError(test *testing.T) {
	for name, block := range map[string]func(dataDir string) string{
		"a file stands where the folder belongs": func(dataDir string) string { return filepath.Join(dataDir, "runtime") },
		"a folder stands where the program belongs": func(dataDir string) string {
			return filepath.Join(dataDir, "runtime", "ao-current", programName(), "something")
		},
	} {
		test.Run(name, func(test *testing.T) {
			forgetPreparedProgram(test)
			dataDir := test.TempDir()
			writeProgram(test, block(dataDir), "in the way", time.Now())
			prepareError := UseProgramNamedAO(dataDir)
			if prepareError == nil {
				test.Fatal("the daemon would start without a program named ao")
			}
			own, _ := os.Executable()
			if !strings.Contains(prepareError.Error(), own) || !strings.Contains(prepareError.Error(), `"ao"`) {
				test.Errorf("the reason %q names neither the program nor the name it needs", prepareError)
			}
			if HasProgramNamedAO() {
				test.Error("the daemon believes that it has a program named ao")
			}
		})
	}
}

func TestARebuiltDaemonGivesItsSessionsTheNewProgram(test *testing.T) {
	dataDir := test.TempDir()
	program := filepath.Join(test.TempDir(), "ao-spike.exe")
	firstBuild := time.Now().Add(-time.Hour)
	// The second build has the same size, so only its time tells them apart.
	for number, content := range []string{"build 1", "build 2"} {
		writeProgram(test, program, content, firstBuild.Add(time.Duration(number)*time.Minute))
		named, prepareError := prepareProgramNamedAO(program, dataDir)
		if prepareError != nil {
			test.Fatal(prepareError)
		}
		wantProgram(test, named, content)
		if names := namesIn(test, filepath.Dir(named)); len(names) != 1 {
			test.Errorf("the folder holds %v, want only the program", names)
		}
		if !IsPreparedCopy(program, named) {
			test.Errorf("%s is not recognized as the program of the daemon", named)
		}
	}
	elsewhere := filepath.Join(test.TempDir(), programName())
	writeProgram(test, elsewhere, "build 2", firstBuild.Add(time.Minute))
	if IsPreparedCopy(program, elsewhere) {
		test.Error("a file outside the prepared folder counts as the program of the daemon")
	}
}

func TestASessionMustFindThisProgramFirst(test *testing.T) {
	dataDir := test.TempDir()
	folder, otherFolder := test.TempDir(), test.TempDir()
	program := filepath.Join(folder, programName())
	writeProgram(test, program, "this daemon", time.Now())
	writeProgram(test, filepath.Join(otherFolder, programName()), "another install", time.Now())
	missing := filepath.Join(test.TempDir(), programName())
	unnamed := filepath.Join(folder, "ao-spike")
	split := filepath.Join(test.TempDir(), "one"+string(os.PathListSeparator)+"two", programName())
	writeProgram(test, split, "this daemon", time.Now())
	notAProgram := filepath.Join(test.TempDir(), programName())
	if createError := os.Mkdir(notAProgram, 0o700); createError != nil {
		test.Fatal(createError)
	}
	separator := string(os.PathListSeparator)
	for name, example := range map[string]struct {
		searchPath, program, wantReason string
	}{
		"this program is first":                 {folder + separator + otherFolder, program, ""},
		"this program is the only one":          {folder, program, ""},
		"another install is first":              {otherFolder + separator + folder, program, "begins with"},
		"no search path":                        {"", program, "begins with"},
		"the program is gone":                   {filepath.Dir(missing), missing, programName()},
		"a folder has the name of the program":  {filepath.Dir(notAProgram), notAProgram, "is not a program"},
		"the program has another name":          {folder, unnamed, "is not named"},
		"the folder cannot stand in the search": {filepath.Dir(split) + separator + otherFolder, split, "begins with"},
	} {
		test.Run(name, func(test *testing.T) {
			checkError := CheckProgramOnPATH(example.searchPath, func() (string, error) { return example.program, nil }, dataDir)
			if example.wantReason == "" {
				if checkError != nil {
					test.Errorf("a working session is refused: %v", checkError)
				}
				return
			}
			if checkError == nil || !strings.Contains(checkError.Error(), example.wantReason) {
				test.Errorf("the reason is %v, want one with %q", checkError, example.wantReason)
			}
		})
	}
}
