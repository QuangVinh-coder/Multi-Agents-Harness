package harnessloop

import (
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// Verification reports and screenshots belong to the evidence record, not the code revision.
const evidenceFolderGlob = "QA_Artifacts/**"

// EffectiveIgnoreGlobs supplies the same exclusions to checks outside a running batch,
// including first turns, evidence registration and the watcher of accepted tasks.
func EffectiveIgnoreGlobs(projectFolder string, policy store.HarnessProjectPolicy, requestedPackID string) []string {
	activePack, found := ResolveActiveDomainPack(projectFolder, policy, requestedPackID)
	if !found {
		return effectivePackIgnoreGlobs(policy, nil)
	}
	return effectivePackIgnoreGlobs(policy, &activePack)
}

// effectivePackIgnoreGlobs uses the owner's exclusions when set, otherwise the pack's.
// WARNING: Preserve protected files in the snapshot itself. A later permission check
// cannot detect a modification if a broader ignored directory already hid the file.
func effectivePackIgnoreGlobs(policy store.HarnessProjectPolicy, activePack *packs.DomainPack) []string {
	configured := policy.IgnoreGlobs
	protected := policy.ProtectedVerificationGlobs
	if activePack != nil {
		if len(configured) == 0 {
			configured = activePack.Workspace.IgnoreGlobs
		}
		protected = mergeGlobSlices(protected, activePack.Verification.ProtectedVerificationGlobs)
	}
	if len(configured) == 0 && strings.EqualFold(policy.VerificationProfile, store.HarnessVerificationProfileUnity3DStudio) {
		configured = DefaultUnity3DStudioIgnoreGlobs()
	}
	exclusions := mergeGlobSlices(configured, []string{evidenceFolderGlob})
	if activePack != nil {
		for _, outputGlob := range activePack.EvidenceOutputGlobs() {
			if packs.ValidateEvidenceOutputGlob(activePack.ID, "", outputGlob, protected) == nil {
				exclusions = mergeGlobSlices(exclusions, []string{outputGlob})
			}
		}
	}
	exclusions = ensureInPlaceLeaseIgnoreGlobs(policy.WorkspaceMode, exclusions)
	system := packs.SystemProtectedVerificationGlobs()
	exclusions = filterIgnoreGlobsExcludingProtected(exclusions, system, protected)
	protected = mergeGlobSlices(system, protected)
	allowed := make([]string, 0, len(exclusions))
	for _, exclusion := range exclusions {
		hidesProtectedPath := false
		for _, protectedPath := range protected {
			if MatchesAnyIgnoreGlob(protectedPath, []string{exclusion}) {
				hidesProtectedPath = true
				break
			}
		}
		if !hidesProtectedPath {
			allowed = append(allowed, exclusion)
		}
	}
	return allowed
}
