package review

import (
	"context"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// WorkplaceSentence answers, live, where the reviewed work stands: folder, checked-out branch, and uncommitted files. The text
// is written for a reader who must not change anything there.
type WorkplaceSentence func(requestContext context.Context, projectID domain.ProjectID, folder string) string

// WithWorkplaceSentence puts the workplace at the top of every task that a contract writer, QA, tester, or CTO gets.
func WithWorkplaceSentence(workplaceSentence WorkplaceSentence) LauncherOption {
	return func(launcher *agentLauncher) { launcher.workplaceSentence = workplaceSentence }
}

// withWorkplace puts the workplace in front of the task text of one review round. It is asked anew for every round, because
// the branch and the files change between two of them.
//
// WARNING: a RED_TEAM attacks without knowing the project. A folder or a branch in its text would tell it where the source
// is and break that isolation. Reviewers of pull requests (no role) read commits and not the folder, so they get nothing too.
func (launcher *agentLauncher) withWorkplace(requestContext context.Context, launch LaunchSpec, prompt string) string {
	role := launch.EffectiveReviewerRole()
	readsTheFolder := role == ReviewerRoleSpecQA || role == ReviewerRoleQAVerifier ||
		role == ReviewerRoleIntegratedUAT || role == ReviewerRoleCTO
	if launcher.workplaceSentence == nil || !readsTheFolder || launch.HarnessRedTeam != nil {
		return prompt
	}
	sentence := strings.TrimSpace(launcher.workplaceSentence(requestContext, launch.ProjectID, launch.WorkspacePath))
	if sentence == "" {
		return prompt
	}
	return sentence + "\n\n" + prompt
}

// workplaceIsNeverForbidden stops a contract writer from locking the very folder that the worker has to change. A contract that
// did so in the past made its task impossible: each write of the worker broke the contract it was checked against.
//
// WARNING: it becomes part of a format string, so it must not contain a percent sign.
const workplaceIsNeverForbidden = "NEVER list the folder in which the Executor works, the project folder as a whole, its checked-out branch, " +
	"or anything inside the `Planned AllowedFiles Scope` here, in `impactAudit.hazards[]`, or in a criterion as something it must not touch: " +
	"the Executor works exactly there."
