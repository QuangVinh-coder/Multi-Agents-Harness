package packs

import (
	"fmt"
	"sort"
	"strings"
)

// MergePackOverride merges a project override onto a base pack using fail-closed security unions:
// ProtectedBranches and ProtectedVerificationGlobs can ONLY be strengthened (never stripped),
// allowProtectedVerificationWrite is rejected in YAML overrides, and RequireTrustedProducerLayer2
// on existing evidence kinds can NEVER be weakened. The merged commands are checked
// together because a new shell also changes how inherited commands run.
func MergePackOverride(base, override DomainPack) (DomainPack, error) {
	if strings.TrimSpace(override.APIVersion) != "" && strings.TrimSpace(override.APIVersion) != APIVersionV2 {
		return DomainPack{}, fmt.Errorf("%w: override apiVersion %q", ErrPackInvalid, override.APIVersion)
	}
	if strings.TrimSpace(override.ID) != "" && !strings.EqualFold(strings.TrimSpace(override.ID), base.ID) {
		return DomainPack{}, fmt.Errorf("%w: override id %q does not match base %q", ErrPackInvalid, override.ID, base.ID)
	}

	merged := normalizePack(base)
	if v := strings.TrimSpace(override.DisplayName); v != "" {
		merged.DisplayName = v
	}
	if v := strings.TrimSpace(override.Description); v != "" {
		merged.Description = v
	}
	if v := strings.ToLower(strings.TrimSpace(override.LegacyVerificationProfile)); v != "" {
		merged.LegacyVerificationProfile = v
	}

	if override.Detect.Weight > 0 {
		merged.Detect.Weight = override.Detect.Weight
	}
	if len(override.Detect.AllFiles) > 0 {
		merged.Detect.AllFiles = cleanStringSlice(override.Detect.AllFiles)
	}
	if len(override.Detect.AnyFiles) > 0 {
		merged.Detect.AnyFiles = cleanStringSlice(override.Detect.AnyFiles)
	}
	if len(override.Detect.AnyPackageJsonDeps) > 0 {
		merged.Detect.AnyPackageJsonDeps = cleanStringSlice(override.Detect.AnyPackageJsonDeps)
	}

	if v := strings.ToUpper(strings.TrimSpace(override.Workspace.DefaultMode)); v != "" {
		merged.Workspace.DefaultMode = v
	}
	merged.Workspace.ProtectedBranches = unionStringsCaseInsensitive(
		SystemProtectedBranches(),
		merged.Workspace.ProtectedBranches,
		override.Workspace.ProtectedBranches,
	)
	if len(override.Workspace.IgnoreGlobs) > 0 {
		merged.Workspace.IgnoreGlobs = cleanStringSlice(override.Workspace.IgnoreGlobs)
	}
	if len(override.Workspace.AutoPairSidecarExts) > 0 {
		merged.Workspace.AutoPairSidecarExts = cleanStringSlice(override.Workspace.AutoPairSidecarExts)
	}
	if len(override.Workspace.ActiveProcessNames) > 0 {
		merged.Workspace.ActiveProcessNames = cleanStringSlice(override.Workspace.ActiveProcessNames)
	}

	merged.Verification.ProtectedVerificationGlobs = unionStringsExact(
		SystemProtectedVerificationGlobs(),
		merged.Verification.ProtectedVerificationGlobs,
		override.Verification.ProtectedVerificationGlobs,
	)
	mergeDefaultCommands(&merged.Verification.DefaultCommands, override.Verification.DefaultCommands)
	merged.Verification.EvidenceKinds = mergeEvidenceKinds(merged.Verification.EvidenceKinds, override.Verification.EvidenceKinds)
	merged.Verification.AntiPriorLinters = mergeAntiPriorLinters(merged.Verification.AntiPriorLinters, override.Verification.AntiPriorLinters)
	if override.Verification.SliceLimits.MaxFilesPerNode > 0 {
		merged.Verification.SliceLimits.MaxFilesPerNode = override.Verification.SliceLimits.MaxFilesPerNode
	}
	if override.Verification.SliceLimits.MaxDiffLines > 0 {
		merged.Verification.SliceLimits.MaxDiffLines = override.Verification.SliceLimits.MaxDiffLines
	}
	if v := strings.ToLower(strings.TrimSpace(override.Verification.SliceLimits.Enforcement)); v != "" {
		merged.Verification.SliceLimits.Enforcement = v
	}

	if v := strings.ToLower(strings.TrimSpace(override.RedTeamPolicy.Mode)); v != "" {
		merged.RedTeamPolicy.Mode = v
	}
	if len(override.RedTeamPolicy.AllowedMCPServers) > 0 {
		merged.RedTeamPolicy.AllowedMCPServers = cleanStringSlice(override.RedTeamPolicy.AllowedMCPServers)
	}
	if override.RedTeamPolicy.AllowCodexLoopbackHttpProbe {
		merged.RedTeamPolicy.AllowCodexLoopbackHttpProbe = true
	}
	if len(override.RedTeamPolicy.PromptRules) > 0 {
		merged.RedTeamPolicy.PromptRules = cleanStringSlice(override.RedTeamPolicy.PromptRules)
	}

	merged.Guilds = mergeGuildSpecs(merged.Guilds, override.Guilds)
	merged = normalizePack(merged)
	if err := ValidatePack(merged); err != nil {
		return DomainPack{}, err
	}
	return merged, nil
}

// normalizePack applies pack defaults and folds equivalent spellings before validation.
func normalizePack(in DomainPack) DomainPack {
	p := in
	p.APIVersion = strings.TrimSpace(p.APIVersion)
	p.ID = strings.ToLower(strings.TrimSpace(p.ID))
	p.DisplayName = strings.TrimSpace(p.DisplayName)
	p.Description = strings.TrimSpace(p.Description)
	p.LegacyVerificationProfile = strings.ToLower(strings.TrimSpace(p.LegacyVerificationProfile))
	if p.LegacyVerificationProfile == "" {
		p.LegacyVerificationProfile = "generic"
	}
	p.Detect.AllFiles = cleanStringSlice(p.Detect.AllFiles)
	p.Detect.AnyFiles = cleanStringSlice(p.Detect.AnyFiles)
	p.Detect.AnyPackageJsonDeps = cleanStringSlice(p.Detect.AnyPackageJsonDeps)

	p.Workspace.DefaultMode = strings.ToUpper(strings.TrimSpace(p.Workspace.DefaultMode))
	if p.Workspace.DefaultMode == "" {
		p.Workspace.DefaultMode = WorkspaceModeWorktree
	}
	p.Workspace.ProtectedBranches = unionStringsCaseInsensitive(SystemProtectedBranches(), p.Workspace.ProtectedBranches)
	p.Workspace.IgnoreGlobs = cleanStringSlice(p.Workspace.IgnoreGlobs)
	p.Workspace.AutoPairSidecarExts = cleanStringSlice(p.Workspace.AutoPairSidecarExts)
	p.Workspace.ActiveProcessNames = cleanStringSlice(p.Workspace.ActiveProcessNames)

	p.Verification.ProtectedVerificationGlobs = unionStringsExact(
		SystemProtectedVerificationGlobs(),
		p.Verification.ProtectedVerificationGlobs,
	)
	p.Verification.DefaultCommands.Shell = NormalizeCommandShell(p.Verification.DefaultCommands.Shell)
	p.Verification.DefaultCommands.LintCmd = strings.TrimSpace(p.Verification.DefaultCommands.LintCmd)
	p.Verification.DefaultCommands.TestCmd = strings.TrimSpace(p.Verification.DefaultCommands.TestCmd)
	p.Verification.DefaultCommands.RealAppCmd = strings.TrimSpace(p.Verification.DefaultCommands.RealAppCmd)
	p.Verification.DefaultCommands.FallbackRealAppCmd = strings.TrimSpace(p.Verification.DefaultCommands.FallbackRealAppCmd)
	p.Verification.DefaultCommands.LintScripts = cleanStringSlice(p.Verification.DefaultCommands.LintScripts)
	p.Verification.DefaultCommands.TestScripts = cleanStringSlice(p.Verification.DefaultCommands.TestScripts)
	p.Verification.DefaultCommands.RealAppScripts = cleanStringSlice(p.Verification.DefaultCommands.RealAppScripts)

	evs := make([]EvidenceKindSpec, 0, len(p.Verification.EvidenceKinds))
	for _, ev := range p.Verification.EvidenceKinds {
		ev.ID = strings.ToLower(strings.TrimSpace(ev.ID))
		ev.CarryForwardInvalidatedByExts = cleanStringSlice(ev.CarryForwardInvalidatedByExts)
		evs = append(evs, ev)
	}
	p.Verification.EvidenceKinds = evs

	linters := make([]AntiPriorLinterSpec, 0, len(p.Verification.AntiPriorLinters))
	for _, l := range p.Verification.AntiPriorLinters {
		l.ID = strings.ToLower(strings.TrimSpace(l.ID))
		l.Description = strings.TrimSpace(l.Description)
		l.Suggestion = strings.TrimSpace(l.Suggestion)
		l.PathGlobs = cleanStringSlice(l.PathGlobs)
		l.ForbiddenPathGlobs = cleanStringSlice(l.ForbiddenPathGlobs)
		l.ForbiddenRegex = strings.TrimSpace(l.ForbiddenRegex)
		linters = append(linters, l)
	}
	p.Verification.AntiPriorLinters = linters

	if strings.TrimSpace(p.Verification.SliceLimits.Enforcement) == "" {
		p.Verification.SliceLimits.Enforcement = SliceEnforcementWarn
	} else {
		p.Verification.SliceLimits.Enforcement = strings.ToLower(strings.TrimSpace(p.Verification.SliceLimits.Enforcement))
	}

	p.RedTeamPolicy.Mode = strings.ToLower(strings.TrimSpace(p.RedTeamPolicy.Mode))
	p.RedTeamPolicy.AllowedMCPServers = cleanStringSlice(p.RedTeamPolicy.AllowedMCPServers)
	p.RedTeamPolicy.PromptRules = cleanStringSlice(p.RedTeamPolicy.PromptRules)

	guilds := make([]GuildSpec, 0, len(p.Guilds))
	for _, g := range p.Guilds {
		g.ID = strings.ToLower(strings.TrimSpace(g.ID))
		g.Aliases = cleanStringSlice(g.Aliases)
		g.DisplayName = strings.TrimSpace(g.DisplayName)
		g.DefaultRoleTier = strings.ToUpper(strings.TrimSpace(g.DefaultRoleTier))
		g.AllowedWriteGlobs = cleanStringSlice(g.AllowedWriteGlobs)
		g.AllowedMCPServers = cleanStringSlice(g.AllowedMCPServers)
		g.RequiredEvidenceKinds = lowerStringSlice(g.RequiredEvidenceKinds)
		g.DefaultMutexKeys = cleanStringSlice(g.DefaultMutexKeys)
		g.AntiMockRules = cleanStringSlice(g.AntiMockRules)
		guilds = append(guilds, g)
	}
	p.Guilds = guilds
	return p
}

// mergeDefaultCommands inherits omitted settings. An explicit auto restores host defaults.
// WARNING: Check presence before normalization or auto would inherit the old shell.
func mergeDefaultCommands(destination *DefaultCommandsSpec, override DefaultCommandsSpec) {
	if strings.TrimSpace(override.Shell) != "" {
		destination.Shell = NormalizeCommandShell(override.Shell)
	}
	if strings.TrimSpace(override.LintCmd) != "" {
		destination.LintCmd = strings.TrimSpace(override.LintCmd)
	}
	if strings.TrimSpace(override.TestCmd) != "" {
		destination.TestCmd = strings.TrimSpace(override.TestCmd)
	}
	if strings.TrimSpace(override.RealAppCmd) != "" {
		destination.RealAppCmd = strings.TrimSpace(override.RealAppCmd)
	}
	if strings.TrimSpace(override.FallbackRealAppCmd) != "" {
		destination.FallbackRealAppCmd = strings.TrimSpace(override.FallbackRealAppCmd)
	}
	if len(override.LintScripts) > 0 {
		destination.LintScripts = cleanStringSlice(override.LintScripts)
	}
	if len(override.TestScripts) > 0 {
		destination.TestScripts = cleanStringSlice(override.TestScripts)
	}
	if len(override.RealAppScripts) > 0 {
		destination.RealAppScripts = cleanStringSlice(override.RealAppScripts)
	}
}

func mergeEvidenceKinds(base, override []EvidenceKindSpec) []EvidenceKindSpec {
	out := make([]EvidenceKindSpec, len(base))
	copy(out, base)
	indexByID := make(map[string]int, len(out))
	for i, ev := range out {
		indexByID[strings.ToLower(strings.TrimSpace(ev.ID))] = i
	}
	for _, ov := range override {
		id := strings.ToLower(strings.TrimSpace(ov.ID))
		if id == "" {
			continue
		}
		if idx, exists := indexByID[id]; exists {
			cur := out[idx]
			cur.Visual = cur.Visual || ov.Visual
			cur.RequireTrustedProducerLayer2 = cur.RequireTrustedProducerLayer2 || ov.RequireTrustedProducerLayer2
			if len(ov.CarryForwardInvalidatedByExts) > 0 {
				cur.CarryForwardInvalidatedByExts = cleanStringSlice(ov.CarryForwardInvalidatedByExts)
			}
			out[idx] = cur
		} else {
			ov.ID = id
			ov.CarryForwardInvalidatedByExts = cleanStringSlice(ov.CarryForwardInvalidatedByExts)
			indexByID[id] = len(out)
			out = append(out, ov)
		}
	}
	return out
}

// mergeAntiPriorLinters merges project override linters fail-closed:
// project overrides may ADD new linters or append extra globs to an existing linter,
// but can NEVER delete, disable, narrow, or weaken any builtin linter.
func mergeAntiPriorLinters(base, override []AntiPriorLinterSpec) []AntiPriorLinterSpec {
	out := make([]AntiPriorLinterSpec, len(base))
	copy(out, base)
	indexByID := make(map[string]int, len(out))
	for i, l := range out {
		indexByID[strings.ToLower(strings.TrimSpace(l.ID))] = i
	}
	for _, ov := range override {
		id := strings.ToLower(strings.TrimSpace(ov.ID))
		if id == "" {
			continue
		}
		if idx, exists := indexByID[id]; exists {
			cur := out[idx]
			if cur.Description == "" && strings.TrimSpace(ov.Description) != "" {
				cur.Description = strings.TrimSpace(ov.Description)
			}
			if cur.Suggestion == "" && strings.TrimSpace(ov.Suggestion) != "" {
				cur.Suggestion = strings.TrimSpace(ov.Suggestion)
			}
			// If base matches all files (empty PathGlobs), keep it empty so overrides cannot narrow scope.
			if len(cur.PathGlobs) > 0 && len(ov.PathGlobs) > 0 {
				cur.PathGlobs = unionStringsExact(cur.PathGlobs, ov.PathGlobs)
			}
			if len(ov.ForbiddenPathGlobs) > 0 {
				cur.ForbiddenPathGlobs = unionStringsExact(cur.ForbiddenPathGlobs, ov.ForbiddenPathGlobs)
			}
			// Never weaken or replace an existing builtin ForbiddenRegex; only fill if base had none.
			if strings.TrimSpace(cur.ForbiddenRegex) == "" && strings.TrimSpace(ov.ForbiddenRegex) != "" {
				cur.ForbiddenRegex = strings.TrimSpace(ov.ForbiddenRegex)
			}
			out[idx] = cur
		} else {
			ov.ID = id
			ov.Description = strings.TrimSpace(ov.Description)
			ov.Suggestion = strings.TrimSpace(ov.Suggestion)
			ov.PathGlobs = cleanStringSlice(ov.PathGlobs)
			ov.ForbiddenPathGlobs = cleanStringSlice(ov.ForbiddenPathGlobs)
			ov.ForbiddenRegex = strings.TrimSpace(ov.ForbiddenRegex)
			indexByID[id] = len(out)
			out = append(out, ov)
		}
	}
	return out
}

func mergeGuildSpecs(base, override []GuildSpec) []GuildSpec {
	out := make([]GuildSpec, len(base))
	copy(out, base)
	indexByID := make(map[string]int, len(out))
	for i, g := range out {
		indexByID[strings.ToLower(strings.TrimSpace(g.ID))] = i
	}
	for _, ov := range override {
		gid := strings.ToLower(strings.TrimSpace(ov.ID))
		if gid == "" {
			continue
		}
		if idx, exists := indexByID[gid]; exists {
			cur := out[idx]
			if ov.DepartmentNo > 0 {
				cur.DepartmentNo = ov.DepartmentNo
			}
			if v := strings.TrimSpace(ov.DisplayName); v != "" {
				cur.DisplayName = v
			}
			if v := strings.ToUpper(strings.TrimSpace(ov.DefaultRoleTier)); v != "" {
				cur.DefaultRoleTier = v
			}
			if len(ov.Aliases) > 0 {
				cur.Aliases = unionStringsCaseInsensitive(cur.Aliases, ov.Aliases)
			}
			if len(ov.AllowedWriteGlobs) > 0 {
				cur.AllowedWriteGlobs = cleanStringSlice(ov.AllowedWriteGlobs)
			}
			if len(ov.AllowedMCPServers) > 0 {
				cur.AllowedMCPServers = cleanStringSlice(ov.AllowedMCPServers)
			}
			if len(ov.RequiredEvidenceKinds) > 0 {
				cur.RequiredEvidenceKinds = lowerStringSlice(ov.RequiredEvidenceKinds)
			}
			if len(ov.DefaultMutexKeys) > 0 {
				cur.DefaultMutexKeys = cleanStringSlice(ov.DefaultMutexKeys)
			}
			if len(ov.AntiMockRules) > 0 {
				cur.AntiMockRules = cleanStringSlice(ov.AntiMockRules)
			}
			out[idx] = cur
		} else {
			ov.ID = gid
			indexByID[gid] = len(out)
			out = append(out, ov)
		}
	}
	return out
}

func sortedPacksFromMap(m map[string]DomainPack) []DomainPack {
	out := make([]DomainPack, 0, len(m))
	for _, p := range m {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func cleanStringSlice(in []string) []string {
	return unionStringsExact(in)
}

func lowerStringSlice(in []string) []string {
	out := make([]string, 0, len(in))
	seen := make(map[string]struct{}, len(in))
	for _, raw := range in {
		if v := strings.ToLower(strings.TrimSpace(raw)); v != "" {
			if _, dup := seen[v]; !dup {
				seen[v] = struct{}{}
				out = append(out, v)
			}
		}
	}
	return out
}

func unionStringsExact(lists ...[]string) []string {
	out := make([]string, 0)
	seen := make(map[string]struct{})
	for _, list := range lists {
		for _, raw := range list {
			if v := strings.TrimSpace(raw); v != "" {
				if _, dup := seen[v]; !dup {
					seen[v] = struct{}{}
					out = append(out, v)
				}
			}
		}
	}
	return out
}

func unionStringsCaseInsensitive(lists ...[]string) []string {
	out := make([]string, 0)
	seen := make(map[string]struct{})
	for _, list := range lists {
		for _, raw := range list {
			if v := strings.TrimSpace(raw); v != "" {
				key := strings.ToLower(v)
				if _, dup := seen[key]; !dup {
					seen[key] = struct{}{}
					out = append(out, v)
				}
			}
		}
	}
	return out
}
