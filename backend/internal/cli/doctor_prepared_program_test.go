package cli

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A daemon that runs from "ao-spike.exe" gives its sessions a copy under the name "ao". When somebody runs "ao doctor" in such a
// session, the copy must not be reported as a foreign install that has to be removed.
func TestDoctorKnowsTheProgramThatTheDaemonPreparedForItsSessions(test *testing.T) {
	folder := test.TempDir()
	daemonProgram := filepath.Join(folder, "ao-spike.exe")
	prepared := filepath.Join(folder, "data", "runtime", "ao-current", "ao.exe")
	builtAt := time.Now().Add(-time.Hour)
	write := func(path string, modifiedAt time.Time) {
		if createError := os.MkdirAll(filepath.Dir(path), 0o700); createError != nil {
			test.Fatal(createError)
		}
		if writeError := os.WriteFile(path, []byte("the app"), 0o700); writeError != nil {
			test.Fatal(writeError)
		}
		if timeError := os.Chtimes(path, modifiedAt, modifiedAt); timeError != nil {
			test.Fatal(timeError)
		}
	}
	write(daemonProgram, builtAt)
	for name, example := range map[string]struct {
		modifiedAt time.Time
		want       doctorLevel
	}{
		"the program of this daemon":  {builtAt, doctorPass},
		"the program of an older one": {builtAt.Add(-time.Hour), doctorWarn},
	} {
		test.Run(name, func(test *testing.T) {
			write(prepared, example.modifiedAt)
			dependencies := Deps{
				Executable:   func() (string, error) { return prepared, nil },
				LookPath:     func(string) (string, error) { return prepared, nil },
				ProcessAlive: func(int) bool { return false },
			}
			command := &commandContext{deps: dependencies.withDefaults()}
			if check := command.checkAOBinary(daemonProgram); check.Level != example.want {
				test.Errorf("doctor says %+v, want level %s", check, example.want)
			}
		})
	}
}
