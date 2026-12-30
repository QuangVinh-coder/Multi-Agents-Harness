package harnessloop

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ErrMandatoryCriterionWithoutTask prevents a release requirement from being
// locked when no specialist in the batch can be held responsible for it.
var ErrMandatoryCriterionWithoutTask = errors.New("mandatory acceptance criterion has no planned specialist task")

// ContractScope holds the pack and plan used to check the complete contract.
// A project template can name an owner before any tasks have been scheduled.
type ContractScope struct {
	ActivePack       *packs.DomainPack
	StrictPackGuilds bool
	HasBatchScope    bool
	PlannedDAGNodes  []store.HarnessProductionDAGNode
	// ContractAcceptanceCriteria retains every owner even after the worker's prompt has been filtered.
	ContractAcceptanceCriteria []store.HarnessAcceptanceCriterion
}

// ResolveContractScope applies the run's pack selection before the project policy.
// Only the original unconfigured generic project also accepts legacy Studio guilds.
func ResolveContractScope(workspaceRoot string, policy store.HarnessProjectPolicy, requestedPackID string, nodes []store.HarnessProductionDAGNode, hasBatchScope bool) ContractScope {
	activePack, found := ResolveActiveDomainPack(workspaceRoot, policy, requestedPackID)
	explicitPackID := firstNonEmptyStr(requestedPackID, policy.PackID)
	scope := ContractScope{PlannedDAGNodes: nodes, HasBatchScope: hasBatchScope}
	scope.StrictPackGuilds = explicitPackID != "" || activePack.ID != packs.PackIDGeneric || activePack.Source == packs.PackSourceProject || activePack.Source == packs.PackSourceProjectOverride
	// WARNING: A missing explicitly selected pack must not silently authorize
	// an owner from the fallback pack.
	if found && (explicitPackID == "" || strings.EqualFold(activePack.ID, explicitPackID)) {
		scope.ActivePack = &activePack
	}
	return scope
}

// canonicalGuild resolves aliases and department codes in pack order. Older
// generic tasks can use Studio numbers such as 07 for the gameplay alias.
func (scope ContractScope) canonicalGuild(value string) string {
	if scope.ActivePack != nil {
		guild, found := packs.ResolveGuildInPack(*scope.ActivePack, value)
		if found {
			return guild.ID
		}
		if scope.ActivePack.ID != packs.PackIDGeneric {
			return ""
		}
	}
	legacyID, _, recognized := ResolveCanonicalStudioGuildID(value)
	if !recognized {
		return ""
	}
	if scope.ActivePack != nil {
		guild, found := packs.ResolveGuildInPack(*scope.ActivePack, legacyID)
		if found {
			return guild.ID
		}
	}
	if scope.StrictPackGuilds {
		return ""
	}
	return legacyID
}

// PlannedTasks returns the work the architect can assign mandatory criteria to.
// WARNING: Never count skipped tasks or later verification phases as owners.
func (scope ContractScope) PlannedTasks() []review.PlannedTaskSpec {
	tasks := make([]review.PlannedTaskSpec, 0, len(scope.PlannedDAGNodes))
	for _, node := range scope.PlannedDAGNodes {
		if node.PhaseNo != store.HarnessDAGPhaseNoSpecialistExec || strings.EqualFold(strings.TrimSpace(node.Status), store.HarnessDAGNodeSkipped) {
			continue
		}
		tasks = append(tasks, review.PlannedTaskSpec{
			NodeID: node.ID, GuildID: scope.canonicalGuild(node.GuildID), Title: node.Title,
			AllowedFilesScope: node.AllowedFilesScope, TaskPrompt: node.TaskPrompt,
		})
	}
	return tasks
}

// ValidateAcceptanceCriteria checks every owner and returns a normalized copy
// so a retry or another task never observes partially rewritten criteria.
// WARNING: Run before saving a contract or filtering it for a single guild.
// Filtering first would hide mandatory work with no scheduled owner.
func (scope ContractScope) ValidateAcceptanceCriteria(criteria []store.HarnessAcceptanceCriterion) ([]store.HarnessAcceptanceCriterion, error) {
	var plannedGuilds []string
	for _, task := range scope.PlannedTasks() {
		if task.GuildID != "" && !slices.Contains(plannedGuilds, task.GuildID) {
			plannedGuilds = append(plannedGuilds, task.GuildID)
		}
	}
	normalized := slices.Clone(criteria)
	for index, criterion := range criteria {
		// WARNING: Phase 5 runs only after QA. Waiting for a Phase 5 artifact here would stall the batch.
		if strings.EqualFold(strings.TrimSpace(criterion.RequiredEvidenceKind), packs.RedTeamPoCEvidenceKindID) {
			return nil, fmt.Errorf("criterion %q cannot require redteam_poc before Phase 5", criterion.ID)
		}
		guildID := strings.TrimSpace(criterion.GuildID)
		if guildID != "" {
			guildID = scope.canonicalGuild(guildID)
			if guildID == "" {
				var validGuilds []string
				if scope.ActivePack != nil {
					for _, guild := range scope.ActivePack.Guilds {
						validGuilds = append(validGuilds, guild.ID)
					}
				}
				return nil, fmt.Errorf("%w: criterion %q has guildId %q. Valid pack guilds: %v", ErrUnknownStudioGuild, criterion.ID, criterion.GuildID, validGuilds)
			}
		}
		missingOwner := guildID == ""
		unscheduledOwner := scope.HasBatchScope && !slices.Contains(plannedGuilds, guildID)
		if criterion.Mandatory && (missingOwner || unscheduledOwner) {
			return nil, fmt.Errorf("%w: criterion %q has guildId %q. Planned task guilds: %v", ErrMandatoryCriterionWithoutTask, criterion.ID, guildID, plannedGuilds)
		}
		normalized[index].GuildID = guildID
	}
	return normalized, nil
}

// FilterAcceptanceCriteriaForGuild keeps shared advisories and this specialist's
// criteria in contract order. Integrated review has no target and grades everything.
func FilterAcceptanceCriteriaForGuild(activePack *packs.DomainPack, criteria []store.HarnessAcceptanceCriterion, targetGuildID string) []store.HarnessAcceptanceCriterion {
	if strings.TrimSpace(targetGuildID) == "" {
		return criteria
	}
	scope := ContractScope{ActivePack: activePack}
	if activePack == nil {
		scope = ResolveContractScope("", store.HarnessProjectPolicy{}, "", nil, false)
	}
	target := scope.canonicalGuild(targetGuildID)
	var selected []store.HarnessAcceptanceCriterion
	for _, criterion := range criteria {
		criterionGuild := strings.TrimSpace(criterion.GuildID)
		if criterionGuild == "" || (target != "" && scope.canonicalGuild(criterionGuild) == target) {
			selected = append(selected, criterion)
		}
	}
	return selected
}

// ReviewAcceptanceCriteria copies every field used for grading into the shared
// prompt format without changing the criterion's language or punctuation.
func ReviewAcceptanceCriteria(criteria []store.HarnessAcceptanceCriterion) []review.AcceptanceCriterionSpec {
	result := make([]review.AcceptanceCriterionSpec, 0, len(criteria))
	for _, criterion := range criteria {
		result = append(result, review.AcceptanceCriterionSpec{
			ID: criterion.ID, ACID: criterion.ID, GuildID: criterion.GuildID,
			Title: criterion.Title, Description: criterion.Description,
			VerificationMethod: criterion.VerificationMethod, AntiMockRule: criterion.AntiMockRule,
			RequiredEvidenceKind: criterion.RequiredEvidenceKind, Mandatory: criterion.Mandatory,
		})
	}
	return result
}

// criteriaFromGate restores the fields the coordinator received when it has
// no saved contract to load, for example in a standalone evidence check.
func criteriaFromGate(criteria []QualityContractAC) []store.HarnessAcceptanceCriterion {
	result := make([]store.HarnessAcceptanceCriterion, 0, len(criteria))
	for _, criterion := range criteria {
		result = append(result, store.HarnessAcceptanceCriterion{
			ID: criterion.ID, GuildID: criterion.GuildID,
			Title: criterion.Title, Description: criterion.Description,
			VerificationMethod: criterion.VerificationMethod, AntiMockRule: criterion.AntiMockRule,
			RequiredEvidenceKind: criterion.RequiredEvidenceKind, Mandatory: criterion.Mandatory,
		})
	}
	return result
}

// evidenceCriteria checks the complete plan before selecting one worker's evidence.
// WARNING: Check ownership even for criteria that require no artifact. A missing
// owner would otherwise make the criterion disappear from every guild's review.
func evidenceCriteria(workspaceRoot string, input AntimockInput) ([]store.HarnessAcceptanceCriterion, error) {
	scope := input.ContractScope
	criteria := scope.ContractAcceptanceCriteria
	if criteria == nil {
		criteria = criteriaFromGate(input.AcceptanceCriteria)
	}
	if len(criteria) == 0 {
		return nil, nil
	}
	if scope.ActivePack == nil && !scope.StrictPackGuilds {
		scope = ResolveContractScope(workspaceRoot, store.HarnessProjectPolicy{}, "", scope.PlannedDAGNodes, scope.HasBatchScope)
	}
	normalized, validationError := scope.ValidateAcceptanceCriteria(criteria)
	if validationError != nil {
		return nil, validationError
	}
	return FilterAcceptanceCriteriaForGuild(scope.ActivePack, normalized, input.GuildID), nil
}
