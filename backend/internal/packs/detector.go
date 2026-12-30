package packs

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// DetectPackForProject selects the highest-scoring DomainPack matching projectRoot on disk,
// falling back to the generic pack when no specific pack matches.
func DetectPackForProject(projectRoot string, packs []DomainPack) DomainPack {
	if len(packs) == 0 {
		return DomainPack{}
	}
	fallback := findFallbackPack(packs)
	root := strings.TrimSpace(projectRoot)
	if root == "" {
		return fallback
	}
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return fallback
	}

	pkgDeps := loadProjectPackageDeps(root)

	bestScore := -1
	bestSignals := -1
	var best DomainPack
	matchedAny := false

	for _, p := range packs {
		ok, signals := matchPackDetectSpec(root, pkgDeps, p.Detect)
		if !ok {
			continue
		}
		score := p.Detect.Weight
		if score <= 0 {
			score = 50
		}
		if !matchedAny || score > bestScore || (score == bestScore && signals > bestSignals) ||
			(score == bestScore && signals == bestSignals && p.ID < best.ID) {
			best = p
			bestScore = score
			bestSignals = signals
			matchedAny = true
		}
	}
	if !matchedAny {
		return fallback
	}
	return best
}

// ResolveGuildInPack resolves a guild by exact ID, alias, short code (without "guild."), or department number.
func ResolveGuildInPack(pack DomainPack, guildIDOrCode string) (GuildSpec, bool) {
	query := strings.ToLower(strings.TrimSpace(guildIDOrCode))
	if query == "" {
		return GuildSpec{}, false
	}
	// Pass 1: exact ID match
	for _, g := range pack.Guilds {
		if strings.EqualFold(strings.TrimSpace(g.ID), query) {
			return g, true
		}
	}
	// Pass 2: alias or short code match
	shortQuery := strings.TrimPrefix(query, "guild.")
	for _, g := range pack.Guilds {
		gShort := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(g.ID)), "guild.")
		if gShort == shortQuery {
			return g, true
		}
		for _, alias := range g.Aliases {
			a := strings.ToLower(strings.TrimSpace(alias))
			if a == query || strings.TrimPrefix(a, "guild.") == shortQuery {
				return g, true
			}
		}
	}
	// Pass 3: numeric department number ("1", "01", "10")
	if deptNo, err := strconv.Atoi(query); err == nil && deptNo >= 1 {
		for _, g := range pack.Guilds {
			if g.DepartmentNo == deptNo {
				return g, true
			}
		}
	}
	return GuildSpec{}, false
}

// PackGuildPromptSpec lists the responsibilities and verification rules an
// architect needs to assign work to a guild declared by the active pack.
type PackGuildPromptSpec struct {
	ID                    string   `json:"id"`
	DepartmentNo          int      `json:"departmentNo"`
	DisplayName           string   `json:"displayName"`
	DefaultRoleTier       string   `json:"defaultRoleTier"`
	AllowedWriteGlobs     []string `json:"allowedWriteGlobs"`
	RequiredEvidenceKinds []string `json:"requiredEvidenceKinds"`
	AntiMockRules         []string `json:"antiMockRules"`
}

// BuildPackPromptContext describes the requested guild or, without a guild,
// the choices available to the batch architect in this pack.
func BuildPackPromptContext(pack DomainPack, guildID string) PromptContext {
	promptContext := PromptContext{
		PackID:                    pack.ID,
		PackDisplayName:           pack.DisplayName,
		LegacyVerificationProfile: pack.LegacyVerificationProfile,
		ProtectedVerificationGlobs: unionStringsExact(
			SystemProtectedVerificationGlobs(),
			pack.Verification.ProtectedVerificationGlobs,
		),
		RedTeamPolicy: RedTeamPolicySpec{
			Mode:                        pack.RedTeamPolicy.Mode,
			AllowedMCPServers:           append([]string(nil), pack.RedTeamPolicy.AllowedMCPServers...),
			AllowCodexLoopbackHttpProbe: pack.RedTeamPolicy.AllowCodexLoopbackHttpProbe,
			PromptRules:                 append([]string(nil), pack.RedTeamPolicy.PromptRules...),
		},
	}

	// Only the batch architect needs the catalog. A single-guild prompt stays local.
	if strings.TrimSpace(guildID) == "" {
		for _, guild := range pack.Guilds {
			promptContext.Guilds = append(promptContext.Guilds, PackGuildPromptSpec{
				ID: guild.ID, DepartmentNo: guild.DepartmentNo, DisplayName: guild.DisplayName,
				DefaultRoleTier:       guild.DefaultRoleTier,
				AllowedWriteGlobs:     append([]string(nil), guild.AllowedWriteGlobs...),
				RequiredEvidenceKinds: append([]string(nil), guild.RequiredEvidenceKinds...),
				AntiMockRules:         append([]string(nil), guild.AntiMockRules...),
			})
		}
	}

	evByID := make(map[string]EvidenceKindSpec, len(pack.Verification.EvidenceKinds))
	for _, ev := range pack.Verification.EvidenceKinds {
		evByID[strings.ToLower(strings.TrimSpace(ev.ID))] = ev
	}

	if g, ok := ResolveGuildInPack(pack, guildID); ok {
		promptContext.GuildID = g.ID
		promptContext.GuildDisplayName = g.DisplayName
		promptContext.RequiredEvidenceKinds = append([]string(nil), g.RequiredEvidenceKinds...)
		promptContext.AllowedMCPServers = append([]string(nil), g.AllowedMCPServers...)
		promptContext.AntiMockRules = append([]string(nil), g.AntiMockRules...)
		for _, reqKind := range g.RequiredEvidenceKinds {
			ev, found := evByID[strings.ToLower(strings.TrimSpace(reqKind))]
			if !found {
				continue
			}
			if ev.Visual {
				promptContext.VisualEvidenceKinds = append(promptContext.VisualEvidenceKinds, ev.ID)
			}
			if ev.RequireTrustedProducerLayer2 {
				promptContext.TrustedLayer2EvidenceKinds = append(promptContext.TrustedLayer2EvidenceKinds, ev.ID)
			}
		}
		return promptContext
	}

	promptContext.AllowedMCPServers = append([]string(nil), pack.RedTeamPolicy.AllowedMCPServers...)
	for _, ev := range pack.Verification.EvidenceKinds {
		if ev.Visual {
			promptContext.VisualEvidenceKinds = append(promptContext.VisualEvidenceKinds, ev.ID)
		}
		if ev.RequireTrustedProducerLayer2 {
			promptContext.TrustedLayer2EvidenceKinds = append(promptContext.TrustedLayer2EvidenceKinds, ev.ID)
		}
	}
	return promptContext
}

// IsTrustedProducerRequiredForKind reports whether kind requires a trusted Layer-2 producer
// (harness_runner or independent_qa) under pack.
func IsTrustedProducerRequiredForKind(pack DomainPack, kind string) bool {
	norm := strings.ToLower(strings.TrimSpace(kind))
	if norm == "" {
		return false
	}
	for _, ev := range pack.Verification.EvidenceKinds {
		if strings.EqualFold(strings.TrimSpace(ev.ID), norm) {
			return ev.RequireTrustedProducerLayer2
		}
	}
	return false
}

// IsVisualEvidenceKind reports whether kind is declared as a multimodal visual artifact under pack.
func IsVisualEvidenceKind(pack DomainPack, kind string) bool {
	norm := strings.ToLower(strings.TrimSpace(kind))
	if norm == "" {
		return false
	}
	for _, ev := range pack.Verification.EvidenceKinds {
		if strings.EqualFold(strings.TrimSpace(ev.ID), norm) {
			return ev.Visual
		}
	}
	return false
}

// EffectiveProtectedVerificationGlobs computes the fail-closed union:
// SystemProtectedVerificationGlobs ∪ Pack.Verification.ProtectedVerificationGlobs ∪ policyGlobs.
func EffectiveProtectedVerificationGlobs(pack DomainPack, policyGlobs []string) []string {
	return unionStringsExact(
		SystemProtectedVerificationGlobs(),
		pack.Verification.ProtectedVerificationGlobs,
		policyGlobs,
	)
}

func findFallbackPack(packs []DomainPack) DomainPack {
	for _, p := range packs {
		if strings.EqualFold(p.ID, PackIDGeneric) {
			return p
		}
	}
	return packs[0]
}

func matchPackDetectSpec(root string, pkgDeps map[string]struct{}, spec DetectSpec) (bool, int) {
	hasSignals := len(spec.AllFiles) > 0 || len(spec.AnyFiles) > 0 || len(spec.AnyPackageJsonDeps) > 0
	if !hasSignals {
		return false, 0
	}
	matchedSignals := 0
	for _, rel := range spec.AllFiles {
		if !pathExistsUnderRoot(root, rel) {
			return false, 0
		}
		matchedSignals++
	}
	if len(spec.AnyFiles) > 0 {
		anyMatched := false
		for _, rel := range spec.AnyFiles {
			if pathExistsUnderRoot(root, rel) {
				anyMatched = true
				matchedSignals++
			}
		}
		if !anyMatched {
			return false, 0
		}
	}
	if len(spec.AnyPackageJsonDeps) > 0 {
		depMatched := false
		for _, dep := range spec.AnyPackageJsonDeps {
			if _, ok := pkgDeps[strings.ToLower(strings.TrimSpace(dep))]; ok {
				depMatched = true
				matchedSignals++
			}
		}
		if !depMatched {
			return false, 0
		}
	}
	return true, matchedSignals
}

func pathExistsUnderRoot(root, rel string) bool {
	clean := strings.TrimSpace(rel)
	if clean == "" {
		return false
	}
	target := filepath.Join(root, filepath.FromSlash(clean))
	if !isWithinDirectory(target, root) {
		return false
	}
	_, err := os.Stat(target)
	return err == nil
}

func loadProjectPackageDeps(root string) map[string]struct{} {
	deps := make(map[string]struct{})
	for _, rel := range []string{"package.json", "frontend/package.json"} {
		p := filepath.Join(root, filepath.FromSlash(rel))
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var doc struct {
			Dependencies    map[string]string `json:"dependencies"`
			DevDependencies map[string]string `json:"devDependencies"`
		}
		if json.Unmarshal(raw, &doc) != nil {
			continue
		}
		for k := range doc.Dependencies {
			deps[strings.ToLower(strings.TrimSpace(k))] = struct{}{}
		}
		for k := range doc.DevDependencies {
			deps[strings.ToLower(strings.TrimSpace(k))] = struct{}{}
		}
	}
	return deps
}
