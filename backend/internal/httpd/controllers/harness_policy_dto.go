package controllers

import "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"

// HarnessProjectPolicyResponse extends store.HarnessProjectPolicy with read-only
// workspace and live Git branch metadata resolved from the project's repository.
type HarnessProjectPolicyResponse struct {
	store.HarnessProjectPolicy
	WorkspacePath                 string `json:"workspacePath,omitempty"`
	DefaultBranch                 string `json:"defaultBranch,omitempty"`
	CurrentBranch                 string `json:"currentBranch,omitempty"`
	DetachedHead                  bool   `json:"detachedHead,omitempty"`
	CurrentBranchProtected        bool   `json:"currentBranchProtected,omitempty"`
	OrchestratorWorkspaceMode     string `json:"orchestratorWorkspaceMode,omitempty"`
	OrchestratorWorkspaceMismatch bool   `json:"orchestratorWorkspaceMismatch,omitempty"`
}
