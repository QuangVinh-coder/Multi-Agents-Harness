package codexappserver

import (
	"context"

	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

const (
	// launchHookSource is Codex's name for hooks that came with the command that started it. Only AO writes that command.
	launchHookSource = "sessionFlags"
	// hookTrustSetting is where Codex keeps the hooks that may run, with the exact text of each as a hash.
	hookTrustSetting = "hooks.state"
	// hookListTimeout bounds how long the start of a worker waits for the answer about the hooks. It is as long as the wait for
	// the thread that opens next. The first question after a pause makes Codex load the plugins of the user, which has taken
	// 6 seconds on a real computer; opening the thread would have to wait for the same loading.
	hookListTimeout = handshakeTimeout
)

// openingConfig returns the settings with which a thread starts, resumes, or forks. For a confined worker they also say that
// the hooks of AO may run. The terminal of Codex has a switch for that; `codex app-server` ignores it and leaves out every hook
// that nobody has confirmed.
//
// The confirmation holds for this thread alone. The hooks of the user and what the user confirmed stay as they are, and nothing
// is written into the user's config.toml.
func (thread *conversation) openingConfig(requestContext context.Context, folder, effort string, servers []ports.ChatMCPServerConfig) map[string]any {
	config := threadConfigForMode(effort, servers, thread.readOnly)
	if !thread.isConfined || thread.readOnly {
		return config
	}
	confirmed, listError := thread.confirmLaunchHooks(requestContext, folder)
	if listError != nil {
		// Without the hooks the sandbox still refuses the write, only in Codex's own words.
		thread.log.Warn("codex: the hooks that name the folder of a refused write stay off", "error", listError)
		return config
	}
	if len(confirmed) > 0 {
		config[hookTrustSetting] = confirmed
	}
	return config
}

// confirmLaunchHooks asks Codex which hooks it knows and returns the confirmation for those that came with the launch.
//
// WARNING: never confirm a hook from another source. A project can bring its own hooks, and those run programs outside the
// sandbox; only the user may allow them.
func (thread *conversation) confirmLaunchHooks(requestContext context.Context, folder string) (map[string]any, error) {
	listContext, cancel := context.WithTimeout(requestContext, hookListTimeout)
	defer cancel()
	var listed struct {
		Data []struct {
			Hooks []struct {
				Key         string `json:"key"`
				Source      string `json:"source"`
				CurrentHash string `json:"currentHash"`
			} `json:"hooks"`
		} `json:"data"`
	}
	if listError := thread.conn.request(listContext, "hooks/list", map[string]any{"cwds": []string{folder}}, &listed); listError != nil {
		return nil, listError
	}
	confirmed := map[string]any{}
	for _, place := range listed.Data {
		for _, hook := range place.Hooks {
			if hook.Source == launchHookSource {
				confirmed[hook.Key] = map[string]any{"trusted_hash": hook.CurrentHash}
			}
		}
	}
	return confirmed, nil
}
