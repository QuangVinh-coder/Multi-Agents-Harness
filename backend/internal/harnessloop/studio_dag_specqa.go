package harnessloop

import (
	"context"
	"errors"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ErrSpecQAContractMissing identifies an empty or unreadable answer, including a
// reviewer that exits without either submitting a contract or returning usable JSON.
var ErrSpecQAContractMissing = errors.New("reviewer did not supply a quality contract")

// Allow one retry on the primary reviewer and a single attempt on another vendor.
// WARNING: This is the whole phase budget. Do not wrap the bridge in another retry loop.
const primaryContractAttempts = 2
const maximumContractAttempts = primaryContractAttempts + 1

// requestQualityContract obtains one independent review before any specialist may write.
// WARNING: A late submission wins over a retry. Never start another turn after Stop,
// cancellation or a change to the workspace being reviewed.
func (orchestrator *StudioDAGOrchestrator) requestQualityContract(
	requestContext context.Context, request StudioDAGRunRequest, policy store.HarnessProjectPolicy,
	roles store.HarnessFourPolarRoles, invocation SpecQAInvocation,
) (SpecQAOutput, error) {
	watchdog := ProfileWatchdogConfig(policy.VerificationProfile, WatchdogRoleSpecQA)
	watchdog.ActiveProcessNames = NormalizeActiveProcessNames(policy.ActiveProcessNames)
	watchdog.CheckInteractive = request.CheckInteractiveFn
	if requestContext.Err() != nil {
		return SpecQAOutput{}, requestContext.Err()
	}
	if request.ShouldStopFn != nil && request.ShouldStopFn() {
		return SpecQAOutput{}, ErrCutoffReached
	}
	// An existing review can run without a Git baseline. A retry cannot prove
	// that such a folder is unchanged, so keep the first failure in that case.
	ignoreGlobs := EffectiveIgnoreGlobs(request.WorkspaceRoot, policy, request.PackID)
	baseline := ""
	var baselineError error
	if request.WorkspaceRoot != "" {
		baseline, _, baselineError = ComputeWorktreeRevisionWithOptions(requestContext, request.WorkspaceRoot, ignoreGlobs)
	}
	contractScope := ResolveContractScope(request.WorkspaceRoot, policy, request.PackID, invocation.DAGNodes, true)
	var attemptError error
	for attempt := 1; attempt <= maximumContractAttempts; attempt++ {
		if requestContext.Err() != nil {
			return SpecQAOutput{}, requestContext.Err()
		}
		if request.ShouldStopFn != nil && request.ShouldStopFn() {
			return SpecQAOutput{}, ErrCutoffReached
		}
		if attempt > primaryContractAttempts {
			candidate, available := orchestrator.alternateContractReviewer(requestContext, request, roles)
			if !available {
				return SpecQAOutput{}, attemptError
			}
			invocation.ArchitectProvider = candidate.Provider
			invocation.ArchitectModel = candidate.Model
		}
		if attempt > 1 && baseline != "" {
			_, changed, checkError := VerifyWorktreeRevisionWithOptions(requestContext, request.WorkspaceRoot, baseline, ignoreGlobs)
			if checkError != nil {
				return SpecQAOutput{}, checkError
			}
			if changed {
				return SpecQAOutput{}, ErrPreContractWorkspaceMutated
			}
		}
		if attempt > 1 && request.BatchID != "" {
			locked, readError := orchestrator.Store.GetLatestHarnessQualityContractForBatch(requestContext, request.ProjectID, request.BatchID)
			if readError != nil && !errors.Is(readError, store.ErrHarnessQualityContractNotFound) {
				return SpecQAOutput{}, readError
			}
			if locked.ID != "" && !locked.LockedAt.IsZero() {
				criteria, validationError := contractScope.ValidateAcceptanceCriteria(locked.AcceptanceCriteria)
				if validationError != nil {
					return SpecQAOutput{}, validationError
				}
				return SpecQAOutput{
					ContractID: locked.ID, NormalizedBrief: locked.NormalizedBrief, AcceptanceCriteria: criteria,
					Rubric: locked.Rubric, InterfaceContracts: locked.InterfaceContracts,
					ArchitectProvider: locked.ArchitectProvider, ArchitectModel: locked.ArchitectModel,
				}, nil
			}
		}
		if request.ShouldStopFn != nil && request.ShouldStopFn() {
			return SpecQAOutput{}, ErrCutoffReached
		}
		if requestContext.Err() != nil {
			return SpecQAOutput{}, requestContext.Err()
		}
		answer, turnError := RunWithRoleWatchdog(requestContext, watchdog, func(turnContext context.Context) (SpecQAOutput, error) {
			return request.SpecQAFn(turnContext, invocation)
		}, nil, nil)
		if turnError == nil {
			// A reviewer can correct an invalid inline answer within the same retry budget.
			if answer.ContractID == "" && len(answer.AcceptanceCriteria) == 0 {
				turnError = ErrSpecQAContractMissing
			} else {
				answer.AcceptanceCriteria, turnError = contractScope.ValidateAcceptanceCriteria(answer.AcceptanceCriteria)
			}
			if turnError == nil {
				answer.ArchitectProvider = firstNonEmptyStr(answer.ArchitectProvider, invocation.ArchitectProvider)
				answer.ArchitectModel = firstNonEmptyStr(answer.ArchitectModel, invocation.ArchitectModel)
				return answer, nil
			}
		}
		if errors.Is(turnError, ErrPreContractWorkspaceMutated) || errors.Is(turnError, context.Canceled) ||
			errors.Is(turnError, ErrCutoffReached) || strings.Contains(turnError.Error(), "HARNESS_PRE_CONTRACT_WORKSPACE_MUTATED") {
			return SpecQAOutput{}, turnError
		}
		invalidOwner := errors.Is(turnError, ErrUnknownStudioGuild) || errors.Is(turnError, ErrMandatoryCriterionWithoutTask)
		if baselineError != nil || (!invalidOwner && !errors.Is(turnError, ErrSpecQAContractMissing) && !IsTransientHarnessError(turnError)) {
			return SpecQAOutput{}, turnError
		}
		attemptError = turnError
	}
	return SpecQAOutput{}, attemptError
}

// alternateContractReviewer respects TESTER fallback order before consulting installed models.
// WARNING: A different vendor must still be independent of the executor and enforce read-only access.
func (orchestrator *StudioDAGOrchestrator) alternateContractReviewer(
	requestContext context.Context, request StudioDAGRunRequest, roles store.HarnessFourPolarRoles,
) (store.HarnessRoleEndpoint, bool) {
	coordinator := orchestrator.Coordinator
	if coordinator == nil || coordinator.ReadOnlyChecker == nil {
		return store.HarnessRoleEndpoint{}, false
	}
	eligible := func(candidate store.HarnessRoleEndpoint) bool {
		if candidate.Provider == "" || candidate.Model == "" || strings.EqualFold(candidate.Provider, roles.QAVerifier.Provider) {
			return false
		}
		if store.CheckRoleIndependence(roles.Executor.Provider, roles.Executor.Model, candidate.Provider, candidate.Model) != nil {
			return false
		}
		return coordinator.ReadOnlyChecker.CheckReadOnly(domain.ReviewerHarness(candidate.Provider)) == nil
	}
	if coordinator.Store != nil {
		configuration, readError := coordinator.Store.ResolveRoleConfig(requestContext, string(request.ProjectID), string(request.RootSessionID), "TESTER")
		if readError != nil && !errors.Is(readError, store.ErrHarnessRoleConfigNotFound) {
			return store.HarnessRoleEndpoint{}, false
		}
		for _, fallback := range configuration.Fallbacks {
			endpoint, _, valid := ParseFallbackRoleEndpoint(fallback, configuration.Provider)
			if valid && eligible(endpoint) {
				return endpoint, true
			}
		}
	}
	if orchestrator.BatchRunner != nil && orchestrator.BatchRunner.ListSpecQAAlternatives != nil {
		for _, candidate := range orchestrator.BatchRunner.ListSpecQAAlternatives(requestContext, request.ProjectID) {
			if eligible(candidate) {
				return candidate, true
			}
		}
	}
	return store.HarnessRoleEndpoint{}, false
}
