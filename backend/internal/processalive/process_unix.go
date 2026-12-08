//go:build !windows

// Package processalive probes whether an operating-system process id still
// maps to a live process.
package processalive

import (
	"bytes"
	"errors"
	"strconv"
	"strings"
	"syscall"
	"time"

	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
)

// Alive reports whether pid maps to a running process. EPERM counts as alive:
// the process exists even if the current user cannot signal it. Zombies are
// treated as not alive because the executable has already exited; only its
// parent has not reaped the process table entry yet.
func Alive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	if err != nil && !errors.Is(err, syscall.EPERM) {
		return false
	}
	return !isZombie(pid)
}

func isZombie(pid int) bool {
	out, err := aoprocess.Command("ps", "-o", "stat=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return false
	}
	return bytes.HasPrefix(bytes.TrimSpace(out), []byte("Z"))
}

// Exited reports that pid is proven gone: signal 0 fails with ESRCH, as for
// Node's process.kill(pid, 0). Unlike Alive, a zombie or a process owned by
// another user still exists, so protocols that only take over a lock from an
// exited holder match tools that use that check.
func Exited(pid int) bool {
	if pid <= 0 {
		return false
	}
	return errors.Is(syscall.Kill(pid, 0), syscall.ESRCH)
}

// StartTime returns the OS process start timestamp in UTC when readable.
func StartTime(pid int) (time.Time, bool) {
	if pid <= 0 {
		return time.Time{}, false
	}
	out, err := aoprocess.Command("ps", "-o", "lstart=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return time.Time{}, false
	}
	raw := strings.TrimSpace(string(out))
	if raw == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.ANSIC, "Mon Jan _2 15:04:05 2006", time.RFC3339} {
		if parsed, parseErr := time.ParseInLocation(layout, raw, time.Local); parseErr == nil {
			return parsed.UTC(), true
		}
	}
	return time.Time{}, false
}

// MatchesIdentity reports whether pid is alive and matches expectedStart within tolerance.
func MatchesIdentity(pid int, expectedStart time.Time) bool {
	if !Alive(pid) {
		return false
	}
	if expectedStart.IsZero() {
		return true
	}
	actual, ok := StartTime(pid)
	if !ok {
		return false
	}
	diff := actual.Sub(expectedStart)
	if diff < 0 {
		diff = -diff
	}
	return diff <= 5*time.Second
}
