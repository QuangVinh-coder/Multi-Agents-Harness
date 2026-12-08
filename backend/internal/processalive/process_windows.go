//go:build windows

// Package processalive probes whether an operating-system process id still
// maps to a live process.
package processalive

import (
	"errors"
	"time"

	"golang.org/x/sys/windows"
)

// Alive reports whether pid exists. Access denied counts as alive: the process
// exists even if the current user cannot wait on it.
func Alive(pid int) bool {
	if pid <= 0 {
		return false
	}
	handle, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return errors.Is(err, windows.ERROR_ACCESS_DENIED)
	}
	defer windows.CloseHandle(handle)

	status, err := windows.WaitForSingleObject(handle, 0)
	if err != nil {
		return false
	}
	return status == uint32(windows.WAIT_TIMEOUT)
}

// Exited reports that pid is proven gone, as for Node's process.kill(pid, 0):
// no such process, or one that has already finished. Access denied means it
// still exists.
func Exited(pid int) bool {
	if pid <= 0 {
		return false
	}
	handle, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return errors.Is(err, windows.ERROR_INVALID_PARAMETER)
	}
	defer windows.CloseHandle(handle)
	status, err := windows.WaitForSingleObject(handle, 0)
	return err == nil && status == uint32(windows.WAIT_OBJECT_0)
}

// StartTime returns the OS process creation timestamp in UTC when readable.
func StartTime(pid int) (time.Time, bool) {
	if pid <= 0 {
		return time.Time{}, false
	}
	handle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return time.Time{}, false
	}
	defer windows.CloseHandle(handle)

	var creation, exit, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(handle, &creation, &exit, &kernel, &user); err != nil {
		return time.Time{}, false
	}
	return time.Unix(0, creation.Nanoseconds()).UTC(), true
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
