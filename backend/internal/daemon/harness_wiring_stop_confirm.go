package daemon

import (
	"context"
	"fmt"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/runtime/runtimeselect"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func buildHarnessConfirmRunStoppedFn(dataDir string, launcher reviewcore.Launcher, runtimeAdapter runtimeselect.Runtime, chatSvc *chatsvc.Service, sessionSvc controllers.SessionService) func(ctx context.Context, state sqlitestore.HarnessReviewState) (bool, string) {
	return func(ctx context.Context, state sqlitestore.HarnessReviewState) (bool, string) {
		if state.ActivePID > 0 && harnessloop.IsProcessAlive(state.ActivePID) {
			if state.ActivePIDStartedAt == nil || state.ActivePIDStartedAt.IsZero() || processalive.MatchesIdentity(state.ActivePID, *state.ActivePIDStartedAt) {
				_ = harnessloop.KillProcessTree(state.ActivePID)
				if harnessloop.IsProcessAlive(state.ActivePID) {
					return false, fmt.Sprintf("process pid %d is still alive", state.ActivePID)
				}
			}
		}
		confirmLauncherHandleStopped := func(handleID, launchID, label string) (bool, string) {
			handleID = strings.TrimSpace(handleID)
			launchID = strings.TrimSpace(launchID)
			if handleID == "" {
				return true, ""
			}
			if launcher == nil {
				return false, fmt.Sprintf("QA reviewer launcher unavailable to confirm %s %s stopped", label, handleID)
			}
			alive, err := launcher.Alive(ctx, handleID, launchID)
			if err != nil {
				return false, fmt.Sprintf("unable to verify %s %s (launch %s): %v", label, handleID, launchID, err)
			}
			if alive {
				_ = launcher.Destroy(ctx, handleID)
				stillAlive, reErr := launcher.Alive(ctx, handleID, launchID)
				if reErr != nil {
					return false, fmt.Sprintf("unable to re-verify %s %s (launch %s): %v", label, handleID, launchID, reErr)
				}
				if stillAlive {
					return false, fmt.Sprintf("%s %s (launch %s) is still active", label, handleID, launchID)
				}
			}
			if reviewID, isChat := strings.CutPrefix(handleID, "review-chat:"); isChat && strings.TrimSpace(reviewID) != "" {
				if dataDir != "" {
					if pid, hostAlive := persistenthost.HostPID(dataDir, "review-"+strings.TrimSpace(reviewID)); hostAlive {
						return false, fmt.Sprintf("%s %s (persistent host pid %d) is still alive", label, handleID, pid)
					}
				} else if chatSvc == nil {
					if _, isRealLauncher := launcher.(reviewcore.ReadOnlyChecker); isRealLauncher {
						return false, fmt.Sprintf("chat controller and dataDir unavailable to confirm %s %s stopped", label, handleID)
					}
				}
			}
			return true, ""
		}
		if strings.TrimSpace(state.ActiveReviewerHandle) != "" {
			if ok, reason := confirmLauncherHandleStopped(state.ActiveReviewerHandle, state.ActiveLaunchID, "QA reviewer handle"); !ok {
				return false, reason
			}
		}
		if strings.TrimSpace(state.ActiveReviewSessionID) != "" {
			chatHandle := "review-chat:" + strings.TrimSpace(state.ActiveReviewSessionID)
			if chatHandle != strings.TrimSpace(state.ActiveReviewerHandle) {
				if ok, reason := confirmLauncherHandleStopped(chatHandle, state.ActiveLaunchID, "QA review chat handle"); !ok {
					return false, reason
				}
			}
		}
		switch strings.ToUpper(strings.TrimSpace(state.ActiveStage)) {
		case sqlitestore.HarnessStageLint, "LINT_TEST", "ANTIMOCK", "INTEGRATED_UAT", harnessloop.StudioDAGNodeStatusQuarantined:
			return true, ""
		case sqlitestore.HarnessStageQA, "QA_REVIEW", sqlitestore.HarnessStageReview,
			sqlitestore.HarnessStageSpecQA,
			sqlitestore.HarnessStageRedTeam, "BLACKBOX_REDTEAM",
			sqlitestore.HarnessStageCTO, "CTO_RUNNING":
			if launcher == nil {
				return false, "QA reviewer launcher unavailable to confirm QA handle stopped"
			}
			if strings.TrimSpace(state.ActiveReviewerHandle) == "" && strings.TrimSpace(state.ActiveReviewSessionID) == "" {
				legacyChatHandle := "review-chat:harness-qa-" + string(state.SessionID)
				if ok, reason := confirmLauncherHandleStopped(legacyChatHandle, state.ActiveLaunchID, "QA review chat handle"); !ok {
					return false, reason
				}
			}
			if runtimeAdapter != nil {
				paneHandle := ports.RuntimeHandle{ID: "review-" + string(state.SessionID)}
				paneAlive, paneErr := runtimeAdapter.IsChildAlive(ctx, paneHandle)
				if paneErr != nil {
					return false, fmt.Sprintf("unable to verify QA terminal handle %s: %v", paneHandle.ID, paneErr)
				}
				if paneAlive {
					_ = runtimeAdapter.Destroy(ctx, paneHandle)
					if stillAlive, reErr := runtimeAdapter.IsChildAlive(ctx, paneHandle); reErr != nil || stillAlive {
						return false, fmt.Sprintf("QA terminal handle %s still active", paneHandle.ID)
					}
				}
			}
			return true, ""
		case sqlitestore.HarnessStageInit, "INITIAL_EXEC", sqlitestore.HarnessStageFix, "EXECUTOR_FIX":
			if chatSvc != nil {
				owner := domain.SessionConversationOwner(state.SessionID)
				if chatSvc.HasLiveControllerForOwner(owner) {
					_ = chatSvc.StopForOwner(ctx, owner)
					if chatSvc.HasLiveControllerForOwner(owner) {
						return false, "Executor chat controller still active"
					}
				}
			}
			if dataDir != "" {
				if pid, hostAlive := persistenthost.HostPID(dataDir, string(state.SessionID)); hostAlive {
					return false, fmt.Sprintf("Executor persistent chat host %s (pid %d) is still alive", state.SessionID, pid)
				}
			} else if chatSvc == nil && runtimeAdapter == nil && sessionSvc == nil {
				return false, "Executor chat service and dataDir unavailable to confirm stopped"
			}
			if runtimeAdapter != nil {
				execHandle := ports.RuntimeHandle{ID: string(state.SessionID)}
				alive, err := runtimeAdapter.IsChildAlive(ctx, execHandle)
				if err != nil {
					return false, fmt.Sprintf("unable to verify Executor runtime handle %s: %v", execHandle.ID, err)
				}
				if alive {
					_ = runtimeAdapter.Destroy(ctx, execHandle)
					if stillAlive, reErr := runtimeAdapter.IsChildAlive(ctx, execHandle); reErr != nil || stillAlive {
						return false, fmt.Sprintf("Executor runtime handle %s still active", execHandle.ID)
					}
				}
			}
			if sessionSvc != nil {
				if sess, err := sessionSvc.Get(ctx, state.SessionID); err == nil && sess.Activity.State == domain.ActivityActive {
					return false, "Executor session activity is still active"
				}
			}
			return true, ""
		default:
			return false, fmt.Sprintf("unknown active stage %q cannot be confirmed stopped", state.ActiveStage)
		}
	}
}
