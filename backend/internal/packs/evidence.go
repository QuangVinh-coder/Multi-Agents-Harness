package packs

import (
	"fmt"
	"path"
	"slices"
	"strings"
)

// RedTeamPoCEvidenceKindID is reserved for exploit findings produced during the optional Phase 5 review.
// Guilds and Phase 2 contracts cannot require it because Phase 5 runs only after Phases 3 and 4 finish.
const RedTeamPoCEvidenceKindID = "redteam_poc"

// NormalizeEvidenceOutputGlob uses the same slash spelling on every host.
// WARNING: Do not clean away traversal before validation. Even a path ending inside
// the workspace may have crossed a link on its way through a parent directory.
func NormalizeEvidenceOutputGlob(rawGlob string) string {
	normalized := strings.TrimSpace(strings.ReplaceAll(rawGlob, "\\", "/"))
	for strings.HasPrefix(normalized, "./") {
		normalized = strings.TrimPrefix(normalized, "./")
	}
	if normalized == "" || slices.Contains(strings.Split(normalized, "/"), "..") {
		return normalized
	}
	return path.Clean(normalized)
}

// ValidateEvidenceOutputGlob rejects invalid, absolute, escaping, or overly broad output globs
// with ErrPackInvalid so an evidence pattern can never hide source-control data or verification rules
// from the workspace revision. Both direct matches and intersecting wildcards are rejected.
func ValidateEvidenceOutputGlob(packID, evidenceKindID, rawGlob string, protectedGlobs []string) error {
	outputGlob := NormalizeEvidenceOutputGlob(rawGlob)
	_, patternError := path.Match(outputGlob, "")
	if patternError != nil || isWildcardRootGlob(outputGlob) || path.IsAbs(outputGlob) ||
		strings.ContainsAny(outputGlob, ":\x00") || slices.Contains(strings.Split(outputGlob, "/"), "..") {
		return fmt.Errorf("%w: pack %s evidence %s requires a relative workspace outputGlob, got %q", ErrPackInvalid, packID, evidenceKindID, rawGlob)
	}
	for _, protectedGlob := range unionStringsExact(SystemProtectedVerificationGlobs(), []string{".git/**"}, protectedGlobs) {
		if evidenceOutputGlobOverlapsProtected(outputGlob, protectedGlob) {
			return fmt.Errorf("%w: pack %s evidence %s outputGlob %q overlaps protected %q", ErrPackInvalid, packID, evidenceKindID, rawGlob, protectedGlob)
		}
	}
	return nil
}

// isExactFileOutputGlob reports whether normalizedGlob names a single file with a
// non-leading extension rather than a directory prefix or wildcard pattern.
func isExactFileOutputGlob(normalizedGlob string) bool {
	if strings.HasSuffix(normalizedGlob, "/") || strings.ContainsAny(normalizedGlob, "*?[") {
		return false
	}
	baseName := path.Base(normalizedGlob)
	dotIndex := strings.LastIndexByte(baseName, '.')
	return dotIndex > 0 && dotIndex < len(baseName)-1
}

// evidenceOutputGlobOverlapsProtected reports whether outputGlob can match or hide
// any file covered by protectedGlob.
// WARNING: Check exact file paths (such as reports/test.json) as single files rather
// than directory prefixes so suffix-based rules like **/*_acceptance_test.go reject
// matching files without blocking unrelated report extensions.
func evidenceOutputGlobOverlapsProtected(outputGlob, protectedGlob string) bool {
	if !isExactFileOutputGlob(outputGlob) {
		return classifyGlobRelationship(outputGlob, protectedGlob) != ""
	}
	normalizedFile := strings.ToLower(outputGlob)
	normalizedProtected := canonicalizeGlobForAnalysis(protectedGlob)
	if normalizedProtected == "" {
		return false
	}
	if normalizedFile == normalizedProtected || strings.HasPrefix(normalizedProtected, normalizedFile+"/") {
		return true
	}
	return matchesCanonicalGlob(normalizedFile, normalizedProtected)
}

// matchesCanonicalGlob evaluates whether literalPath is accepted by a canonicalized pack glob.
func matchesCanonicalGlob(literalPath, canonicalProtectedGlob string) bool {
	automaton, _, compiled := compileGlobNFA(canonicalProtectedGlob)
	if !compiled {
		return classifyGlobRelationshipFallback(literalPath, canonicalProtectedGlob) != ""
	}
	states := automaton.epsClosure(bit256(0))
	for _, character := range literalPath {
		states = automaton.step(states, character)
		if states.isZero() {
			return false
		}
	}
	return states.overlaps(automaton.accept)
}

// validateEvidenceCommand checks the effective shell after a project has overridden pack defaults.
func validateEvidenceCommand(pack DomainPack, evidenceKind EvidenceKindSpec) error {
	if strings.TrimSpace(evidenceKind.Command) != "" {
		label := fmt.Sprintf("verification.evidenceKinds[%s].command", evidenceKind.ID)
		syntaxError := ValidateCommandSyntaxForShell(pack.Verification.DefaultCommands.Shell, "", label, evidenceKind.Command)
		if syntaxError != nil {
			return fmt.Errorf("%w: pack %s: %w", ErrPackInvalid, pack.ID, syntaxError)
		}
	}
	for _, outputGlob := range evidenceKind.OutputGlobs {
		validationError := ValidateEvidenceOutputGlob(pack.ID, evidenceKind.ID, outputGlob, pack.Verification.ProtectedVerificationGlobs)
		if validationError != nil {
			return validationError
		}
	}
	return nil
}

// EvidenceOutputGlobs lists the deduplicated normalized workspace report paths excluded from the code revision.
func (pack DomainPack) EvidenceOutputGlobs() []string {
	var outputGlobs []string
	for _, evidenceKind := range pack.Verification.EvidenceKinds {
		for _, rawGlob := range evidenceKind.OutputGlobs {
			outputGlob := NormalizeEvidenceOutputGlob(rawGlob)
			if outputGlob != "" && !slices.Contains(outputGlobs, outputGlob) {
				outputGlobs = append(outputGlobs, outputGlob)
			}
		}
	}
	return outputGlobs
}

// EvidenceKindByID resolves a guild or contract reference against this pack only.
func (pack DomainPack) EvidenceKindByID(kindID string) (EvidenceKindSpec, bool) {
	for _, evidenceKind := range pack.Verification.EvidenceKinds {
		if strings.EqualFold(strings.TrimSpace(evidenceKind.ID), strings.TrimSpace(kindID)) {
			return evidenceKind, true
		}
	}
	return EvidenceKindSpec{}, false
}
