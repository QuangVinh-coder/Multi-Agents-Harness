// Package launchcheck holds the one step that every chat driver takes immediately before it starts the program of its vendor: it
// asks the app whether this process may start, and with which environment.
//
// The step belongs to the drivers and not to the services that use them. A chat has many reasons to start a process: a new task,
// a changed vendor, an edited message, a side chat, a restart of the app. All of them end in a driver, so none of them can
// forget the check, and only the driver knows for certain which vendor really starts.
package launchcheck

import (
	"context"
	"maps"
	"sync/atomic"

	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/writefolders"
)

// Gate is embedded in a driver. The check arrives after the driver was made, because the part of the app that knows the sessions
// is built later. Until then the gate of a driver that the app ships refuses every start (see package registry).
type Gate struct {
	check atomic.Pointer[ports.ChatLaunchCheck]
}

var _ ports.ChatLaunchChecker = (*Gate)(nil)

// SetLaunchCheck names the check that every later start of a process has to pass.
func (gate *Gate) SetLaunchCheck(check ports.ChatLaunchCheck) {
	gate.check.Store(&check)
}

// EnvironmentFor returns the environment for the process that starts now. prepare builds a fresh one with new credentials; when
// it is nil, the environment in launch is used.
//
// WARNING: call it only when a process really starts, and start none when it returns an error. A chat that joins a running
// process must neither wait for the check nor fail because of it.
func (gate *Gate) EnvironmentFor(
	requestContext context.Context, launch ports.ChatLaunch, prepare func(context.Context) (map[string]string, error),
) (map[string]string, error) {
	if prepare != nil {
		prepared, prepareError := prepare(requestContext)
		if prepareError != nil {
			return nil, prepareError
		}
		launch.Environment = prepared
	}
	check := gate.check.Load()
	if check == nil {
		// Only a driver that somebody made by hand, for a test or to ask a vendor for its models, has no check.
		return launch.Environment, nil
	}
	return (*check)(requestContext, launch)
}

// WithWriteFolders returns a copy of an environment that names the same write folders as the one a process was started with. The
// app itself refuses some writes of a worker, too, and has to judge them by the folders that the process really got.
//
// Only this one value is copied: the environment of the process also holds its credentials, and nobody else needs them.
func WithWriteFolders(environment, started map[string]string) map[string]string {
	combined := maps.Clone(environment)
	if combined == nil {
		combined = map[string]string{}
	}
	folders, isConfined := started[writefolders.EnvironmentVariable]
	if isConfined {
		combined[writefolders.EnvironmentVariable] = folders
	} else {
		delete(combined, writefolders.EnvironmentVariable)
	}
	return combined
}
