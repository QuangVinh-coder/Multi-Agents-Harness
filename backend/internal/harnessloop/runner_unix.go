//go:build !windows

package harnessloop

import (
	"errors"
	"os"
	"syscall"
	"time"
)

func killProcessTreePlatform(pid int) error {
	var firstErr error
	// Kill the process group when pid is a group leader other than our own group.
	if pid != os.Getpid() && pid != syscall.Getpgrp() {
		if err := syscall.Kill(-pid, syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
			firstErr = err
		}
	}
	// Also signal the individual pid in case it did not create its own process group.
	if IsProcessAlive(pid) {
		if err := syscall.Kill(pid, syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
			firstErr = err
		}
	}
	if firstErr == nil || !IsProcessAlive(pid) {
		waitUntilDead(pid, time.Second)
		return nil
	}
	return firstErr
}
