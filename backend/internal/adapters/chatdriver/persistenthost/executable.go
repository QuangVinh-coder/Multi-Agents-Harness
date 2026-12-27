package persistenthost

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"

	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
)

// Packaged hosts avoid initializing the daemon's CLI, database, and services.
func hostExecutable(exe string, args []string) (string, []string, error) {
	name := filepath.Base(exe)
	if name != "ao" && name != "ao.exe" {
		return ownProgramAsHost(exe, args)
	}
	helper := filepath.Join(filepath.Dir(exe), "ao-chat-host"+filepath.Ext(name))
	info, err := os.Stat(helper)
	if errors.Is(err, os.ErrNotExist) {
		return ownProgramAsHost(exe, args)
	}
	if err != nil {
		return "", nil, fmt.Errorf("read chat host executable: %w", err)
	}
	if !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm()&0o111 == 0) {
		return "", nil, fmt.Errorf("chat host is not executable: %s", helper)
	}
	return helper, args[1:], nil
}

// ownProgramAsHost returns the program of the daemon itself as the background process of a chat. The first word in args is the
// role "chat-host". In a test the daemon is the test program, which must not run all its tests again as such a process: there the
// chat does not start and the caller gets an error, unless the TestMain of this test does the work of the role.
func ownProgramAsHost(exe string, args []string) (string, []string, error) {
	if refusal := aoprocess.RefuseTestSelfExec(exe, args[0]); refusal != nil {
		return "", nil, fmt.Errorf("start chat host: %w", refusal)
	}
	return exe, args, nil
}
