package review

import (
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessguidance"
)

func formatReviewerHarnessGuidance(spec LaunchSpec, role harnessguidance.Role) string {
	// Defense-in-depth: RED_TEAM is strictly black-box isolated from .agents/**.
	if role == harnessguidance.RoleRedTeam || spec.EffectiveReviewerRole() == ReviewerRoleRedTeam {
		return ""
	}
	mode := harnessguidance.ReadModeBuiltinReadOnly
	if spec.Harness == domain.ReviewerCodex {
		mode = harnessguidance.ReadModeCodexReadOnly
	}
	sec := harnessguidance.FormatPromptSection(spec.WorkspacePath, role, mode)
	if sec == "" {
		return ""
	}
	return "\n" + sec + "\n"
}

func qaGuidanceRole(spec LaunchSpec) harnessguidance.Role {
	if spec.EffectiveReviewerRole() == ReviewerRoleIntegratedUAT {
		return harnessguidance.RoleIntegratedUAT
	}
	return harnessguidance.RoleQAVerifier
}
