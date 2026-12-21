package harnessloop

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ErrAntimockRejected is returned when the automated AntimockGate rejects a revision before QA.
var ErrAntimockRejected = errors.New("antimock machine gate rejected revision before QA")

const (
	AntimockCodeSkipOrFocusFlag          = "ANTIMOCK_SKIP_OR_FOCUS_FLAG"
	AntimockCodeDeletedTest              = "ANTIMOCK_DELETED_TEST"
	AntimockCodeMockInLiveOrUAT          = "ANTIMOCK_MOCK_IN_LIVE_OR_UAT"
	AntimockCodeZeroTestsExecuted        = "ANTIMOCK_ZERO_TESTS_EXECUTED"
	AntimockCodeMissingMandatoryEvidence = "ANTIMOCK_MISSING_EVIDENCE"
	AntimockCodeCorruptEvidence          = "ANTIMOCK_EVIDENCE_HASH_MISMATCH"
	AntimockCodeUntrustedProducer        = "ANTIMOCK_UNTRUSTED_EVIDENCE_PRODUCER"
)

// QualityContractAC describes one Acceptance Criterion from a locked Phase 2 QualityContract.
type QualityContractAC struct {
	ID                   string `json:"id"`
	Title                string `json:"title,omitempty"`
	Description          string `json:"description,omitempty"`
	GuildID              string `json:"guildId,omitempty"`
	VerificationMethod   string `json:"verificationMethod,omitempty"`
	AntiMockRule         string `json:"antiMockRule,omitempty"`
	RequiredEvidenceKind string `json:"requiredEvidenceKind,omitempty"`
	Mandatory            bool   `json:"mandatory"`
}

// EvidenceArtifactInput describes a registered multimodal evidence artifact to verify on disk.
type EvidenceArtifactInput struct {
	ID               string `json:"id,omitempty"`
	ACID             string `json:"acId,omitempty"`
	GuildID          string `json:"guildId,omitempty"`
	Kind             string `json:"kind"`
	Producer         string `json:"producer,omitempty"`
	FilePath         string `json:"filePath"`
	SHA256           string `json:"sha256"`
	MimeType         string `json:"mimeType,omitempty"`
	MetricsJSON      string `json:"metricsJson,omitempty"`
	VerifiedRevision string `json:"verifiedRevision,omitempty"`
}

// AntimockViolation captures a deterministic machine-gate failure discovered after LINT_TEST and before QA.
type AntimockViolation struct {
	Code        string `json:"code"`
	File        string `json:"file,omitempty"`
	Line        int    `json:"line,omitempty"`
	ACID        string `json:"acId,omitempty"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Suggestion  string `json:"suggestion"`
}

// AntimockInput configures RunAntimockGate for a single worktree revision.
type AntimockInput struct {
	WorktreePath                 string
	BaseRevision                 string
	TargetTreeSHA                string
	CurrentRevision              string
	AllowedScope                 string
	IgnoreGlobs                  []string
	AutoPairSidecarExts          []string
	GuildID                      string
	AcceptanceCriteria           []QualityContractAC
	RequiredEvidenceKinds        []string
	EvidenceArtifacts            []EvidenceArtifactInput
	TestReportPaths              []string
	CustomForbiddenPatterns      []string
	AllowTestDeletion            bool
	EnforceArtifactRevision      bool
	EnforceTrustedProducerLayer2 bool
	TrustedProducerEvidenceKinds map[string]bool
}

// AntimockResult reports whether the revision passed all machine gates before entering QA_VERIFIER.
type AntimockResult struct {
	Passed     bool                         `json:"passed"`
	Summary    string                       `json:"summary"`
	Violations []AntimockViolation          `json:"violations,omitempty"`
	Findings   []store.HarnessReviewFinding `json:"findings,omitempty"`
}

// QualityContractACsFromStore converts persisted store.HarnessAcceptanceCriterion rows into AntimockGate inputs.
func QualityContractACsFromStore(criteria []store.HarnessAcceptanceCriterion) []QualityContractAC {
	if len(criteria) == 0 {
		return nil
	}
	out := make([]QualityContractAC, 0, len(criteria))
	for _, c := range criteria {
		out = append(out, QualityContractAC{
			ID:                   c.ID,
			Title:                c.Title,
			Description:          c.Description,
			GuildID:              c.GuildID,
			VerificationMethod:   c.VerificationMethod,
			AntiMockRule:         c.AntiMockRule,
			RequiredEvidenceKind: c.RequiredEvidenceKind,
			Mandatory:            c.Mandatory,
		})
	}
	return out
}

// EvidenceArtifactInputsFromStore converts persisted store.HarnessEvidenceArtifact rows into AntimockGate inputs.
func EvidenceArtifactInputsFromStore(artifacts []store.HarnessEvidenceArtifact) []EvidenceArtifactInput {
	if len(artifacts) == 0 {
		return nil
	}
	out := make([]EvidenceArtifactInput, 0, len(artifacts))
	for _, a := range artifacts {
		out = append(out, EvidenceArtifactInput{
			ID:               a.ID,
			ACID:             a.ACID,
			GuildID:          a.GuildID,
			Kind:             a.Kind,
			Producer:         a.Producer,
			FilePath:         a.FilePath,
			SHA256:           a.SHA256,
			MimeType:         a.MimeType,
			MetricsJSON:      a.MetricsJSON,
			VerifiedRevision: a.VerifiedRevision,
		})
	}
	return out
}

var (
	// Unambiguous skip/focus patterns across C#/NUnit/Unity, Go, JS/TS, and Python.
	reNUnitIgnoreAttr = regexp.MustCompile(`\[\s*Ignore(?:\s*\(|\s*\])`)
	reNUnitAssertIgn  = regexp.MustCompile(`\bAssert\.Ignore\s*\(`)
	reGoTestSkip      = regexp.MustCompile(`\b(?:t|b|f)\.Skip(?:f|Now)?\s*\(`)
	reJSTestSkipOnly  = regexp.MustCompile(`\b(?:it|test|describe|suite|context)\s*\.\s*(?:each\s*\([^)]*\)\s*\.\s*)?(?:skip|only)\b`)
	reTestFileDotSkip = regexp.MustCompile(`\.\s*(?:skip|only)\s*\(`)
	rePytestSkip      = regexp.MustCompile(`(?:@pytest\.mark\.skip\b|\bpytest\.skip\s*\(|@unittest\.skip\b)`)

	// Test case declaration patterns for detecting silent deletion of existing tests.
	reTestDeclaration = regexp.MustCompile(`(?:^\s*func\s+Test[A-Z0-9_]|^\s*\[\s*(?:Test|UnityTest|TestCase|Fact|Theory)\b|^\s*def\s+test_[a-zA-Z0-9_]+\s*\(|^\s*(?:it|test)(?:\s*\.\s*(?:skip|only|todo|concurrent|each\s*\([^)]*\)))*\s*\(\s*['"` + "`" + `])`)

	// Mock/Fake/Stub patterns forbidden inside PlayMode / Live / UAT real-runtime test paths.
	reLiveMockPatterns = []*regexp.Regexp{
		regexp.MustCompile(`\bnew\s+Mock\s*<`),
		regexp.MustCompile(`\bMock\s*<\s*[A-Za-z0-9_.]+\s*>`),
		regexp.MustCompile(`\bSubstitute\.For\s*<`),
		regexp.MustCompile(`\b(?:using\s+Moq|using\s+NSubstitute|using\s+FakeItEasy)\b`),
		regexp.MustCompile(`\b(?:jest|vi)\.mock\s*\(`),
		regexp.MustCompile(`\bsinon\.(?:stub|mock|fake)\b`),
		regexp.MustCompile(`\b(?:unittest\.mock|MagicMock|AsyncMock)\b`),
		regexp.MustCompile(`\bgomock\.NewController\b`),
		regexp.MustCompile(`\b(?:class|struct|type|interface)\s+(?:Mock|Fake|Stub|Dummy)[A-Z0-9_][A-Za-z0-9_]*`),
		regexp.MustCompile(`\bnew\s+(?:Mock|Fake|Stub|Dummy)[A-Z0-9_][A-Za-z0-9_]*\s*[(<{]`),
	}

	reDiffHunkHeader = regexp.MustCompile(`^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@`)
)

// RunAntimockGate executes the deterministic machine gate after LINT_TEST and before QA_VERIFIER.
func RunAntimockGate(ctx context.Context, in AntimockInput) (AntimockResult, error) {
	wt := strings.TrimSpace(in.WorktreePath)
	if wt == "" {
		return AntimockResult{}, errors.New("worktree path is required for antimock gate")
	}
	base := strings.TrimSpace(in.BaseRevision)
	if base == "" || strings.HasPrefix(base, "snap:") {
		base = "HEAD"
	}

	var customRegexes []*regexp.Regexp
	for _, pat := range in.CustomForbiddenPatterns {
		trimmed := strings.TrimSpace(pat)
		if trimmed == "" {
			continue
		}
		re, err := regexp.Compile(trimmed)
		if err != nil {
			return AntimockResult{}, fmt.Errorf("invalid custom antimock regex %q: %w", trimmed, err)
		}
		customRegexes = append(customRegexes, re)
	}

	var violations []AntimockViolation

	// 1, 2, 3: Diff inspection for skip/focus flags, deleted tests, and mock/fake/stub inside PlayMode/Live/UAT.
	diffViolations, err := inspectWorktreeDiffForAntimock(ctx, wt, base, in, customRegexes)
	if err != nil {
		return AntimockResult{}, err
	}
	violations = append(violations, diffViolations...)

	// 4: Test XML / JSON report inspection for total == 0 vacuous test runs.
	reportViolations, err := inspectTestReportsForZeroTotal(wt, in.TestReportPaths)
	if err != nil {
		return AntimockResult{}, err
	}
	violations = append(violations, reportViolations...)

	// 5: Mandatory QualityContract & Guild requiredEvidenceKind presence + on-disk existence + SHA-256 verification.
	evidenceViolations := inspectMandatoryEvidenceArtifacts(wt, in)
	violations = append(violations, evidenceViolations...)

	if len(violations) == 0 {
		return AntimockResult{
			Passed:  true,
			Summary: "antimock machine gate passed",
		}, nil
	}

	findings := make([]store.HarnessReviewFinding, 0, len(violations))
	summaryParts := make([]string, 0, len(violations))
	for i, v := range violations {
		id := v.Code
		if v.ACID != "" {
			id = v.ACID + ":" + v.Code
		} else if i > 0 {
			id = fmt.Sprintf("%s_%d", v.Code, i+1)
		}
		findings = append(findings, store.HarnessReviewFinding{
			ID:          id,
			Severity:    "HIGH",
			Tier:        "TIER_A",
			File:        v.File,
			Line:        v.Line,
			Title:       v.Title,
			Description: v.Description,
			Suggestion:  v.Suggestion,
		})
		loc := v.File
		if loc != "" && v.Line > 0 {
			loc = fmt.Sprintf("%s:%d", v.File, v.Line)
		}
		if loc != "" {
			summaryParts = append(summaryParts, fmt.Sprintf("[%s] %s (%s)", v.Code, v.Title, loc))
		} else {
			summaryParts = append(summaryParts, fmt.Sprintf("[%s] %s", v.Code, v.Title))
		}
	}

	return AntimockResult{
		Passed:     false,
		Summary:    fmt.Sprintf("AntimockGate rejected revision (%d violation(s)): %s", len(violations), strings.Join(summaryParts, "; ")),
		Violations: violations,
		Findings:   findings,
	}, nil
}

type fileDiffEdit struct {
	file         string
	addedLines   []numberedLine
	removedLines []string
}

type numberedLine struct {
	lineNo int
	text   string
}

func inspectWorktreeDiffForAntimock(
	ctx context.Context,
	wt, base string,
	in AntimockInput,
	customRegexes []*regexp.Regexp,
) ([]AntimockViolation, error) {
	var violations []AntimockViolation

	opts := DiffScopeOptions{
		IgnoreGlobs:         in.IgnoreGlobs,
		AutoPairSidecarExts: in.AutoPairSidecarExts,
	}
	allowedPatterns := ParseAllowedFiles(in.AllowedScope)
	targetTree := strings.TrimSpace(in.TargetTreeSHA)

	// Check deleted / renamed test files from git diff --name-status.
	diffNameArgs := []string{"diff", "--name-status", "-z", "-M", base}
	if targetTree != "" {
		diffNameArgs = append(diffNameArgs, targetTree)
	}
	nameStatusOut, err := runGitCommand(ctx, wt, diffNameArgs...)
	if err != nil {
		return nil, fmt.Errorf("antimock git diff --name-status %s: %w", base, err)
	}
	deletedTestSet := make(map[string]struct{})
	checkDeletedOrRenamedAway := func(raw []byte) {
		tokens := bytes.Split(raw, []byte{0})
		for i := 0; i < len(tokens); i++ {
			status := string(tokens[i])
			if status == "" {
				continue
			}
			if strings.HasPrefix(status, "R") || strings.HasPrefix(status, "C") {
				var oldPath, newPath string
				if i+1 < len(tokens) {
					oldPath = normalizeRepoPath(string(tokens[i+1]))
				}
				if i+2 < len(tokens) {
					newPath = normalizeRepoPath(string(tokens[i+2]))
				}
				i += 2
				if strings.HasPrefix(status, "R") && oldPath != "" && !MatchesAnyIgnoreGlob(oldPath, in.IgnoreGlobs) && isTestFilePath(oldPath) && !isTestFilePath(newPath) {
					if !isTestDeletionPermitted(oldPath, allowedPatterns, opts, in.AllowTestDeletion) {
						deletedTestSet[oldPath] = struct{}{}
					}
				}
				continue
			}
			var filePath string
			if i+1 < len(tokens) {
				filePath = normalizeRepoPath(string(tokens[i+1]))
			}
			i++
			if status == "D" && filePath != "" && !MatchesAnyIgnoreGlob(filePath, in.IgnoreGlobs) && isTestFilePath(filePath) {
				if !isTestDeletionPermitted(filePath, allowedPatterns, opts, in.AllowTestDeletion) {
					deletedTestSet[filePath] = struct{}{}
				}
			}
		}
	}
	checkDeletedOrRenamedAway(nameStatusOut)
	if targetTree == "" {
		if cachedOut, cErr := runGitCommand(ctx, wt, "diff", "--cached", "--name-status", "-z", "-M", base); cErr == nil {
			checkDeletedOrRenamedAway(cachedOut)
		}
	}

	deletedTests := make([]string, 0, len(deletedTestSet))
	for f := range deletedTestSet {
		deletedTests = append(deletedTests, f)
	}
	sort.Strings(deletedTests)
	for _, f := range deletedTests {
		violations = append(violations, AntimockViolation{
			Code:        AntimockCodeDeletedTest,
			File:        f,
			Title:       "Existing test file deleted",
			Description: fmt.Sprintf("Diff deletes existing test file %q without explicit test-deletion authorization.", f),
			Suggestion:  "Restore the deleted test file and fix the underlying implementation defect instead of removing tests.",
		})
	}

	// Parse unified diff (tracked modified/added/deleted hunks, or full tree-to-tree diff when TargetTreeSHA is set).
	patchArgs := []string{"diff", "--no-color", "--no-ext-diff", "-U0", base}
	if targetTree != "" {
		patchArgs = append(patchArgs, targetTree)
	}
	patchOut, err := runGitCommand(ctx, wt, patchArgs...)
	if err != nil {
		return nil, fmt.Errorf("antimock git diff -U0 %s: %w", base, err)
	}
	edits := parseUnifiedDiffZeroContext(patchOut, in.IgnoreGlobs)

	// Include untracked files when diffing working tree directly (TargetTreeSHA already includes untracked blobs).
	if targetTree == "" {
		untrackedOut, uErr := runGitCommand(ctx, wt, "ls-files", "--others", "--exclude-standard", "-z")
		if uErr == nil {
			seenTracked := make(map[string]struct{}, len(edits))
			for _, e := range edits {
				seenTracked[e.file] = struct{}{}
			}
			for _, raw := range bytes.Split(untrackedOut, []byte{0}) {
				if len(raw) == 0 {
					continue
				}
				rel := normalizeRepoPath(string(raw))
				if rel == "" || MatchesAnyIgnoreGlob(rel, in.IgnoreGlobs) {
					continue
				}
				if _, ok := seenTracked[rel]; ok {
					continue
				}
				if lines, ok := readTextFileLinesForAntimock(filepath.Join(wt, filepath.FromSlash(rel))); ok {
					edits = append(edits, fileDiffEdit{
						file:       rel,
						addedLines: lines,
					})
				}
			}
		}
	}

	for _, edit := range edits {
		if MatchesAnyIgnoreGlob(edit.file, in.IgnoreGlobs) || isSidecarMetaFile(edit.file, opts.effectiveSidecarExts()) {
			continue
		}
		isTestFile := isTestFilePath(edit.file)
		isLiveOrUATPath := isPlayModeLiveOrUATPath(edit.file)

		// Check if existing test cases were silently removed from a test file.
		if isTestFile && !in.AllowTestDeletion {
			if _, alreadyDeletedFile := deletedTestSet[edit.file]; !alreadyDeletedFile {
				removedCount := countTestDeclarationsStrings(edit.removedLines)
				addedCount := countTestDeclarationsNumbered(edit.addedLines)
				if removedCount > addedCount {
					outOfScope := len(allowedPatterns) > 0 && len(CheckAllowedFilesWithOptions([]string{edit.file}, allowedPatterns, opts)) > 0
					scopeDesc := "inside test file"
					if outOfScope {
						scopeDesc = "outside allowed scope"
					}
					violations = append(violations, AntimockViolation{
						Code:        AntimockCodeDeletedTest,
						File:        edit.file,
						Title:       "Existing test cases deleted",
						Description: fmt.Sprintf("Diff deletes %d existing test declaration(s) (added %d) %s in %q.", removedCount, addedCount, scopeDesc, edit.file),
						Suggestion:  "Restore all existing test cases and make them pass cleanly rather than deleting tests.",
					})
				}
			}
		}

		for _, nl := range edit.addedLines {
			trimmed := strings.TrimSpace(nl.text)
			if trimmed == "" || isPureLineComment(trimmed) {
				continue
			}

			// 1. Skip / focus flags ([Ignore], t.Skip, .skip, .only, pytest.skip).
			if flagName := detectSkipOrFocusFlag(trimmed, isTestFile); flagName != "" {
				violations = append(violations, AntimockViolation{
					Code:        AntimockCodeSkipOrFocusFlag,
					File:        edit.file,
					Line:        nl.lineNo,
					Title:       fmt.Sprintf("Forbidden test skip/focus flag (%s)", flagName),
					Description: fmt.Sprintf("Added test skip/focus pattern %q at %s:%d: %s", flagName, edit.file, nl.lineNo, truncateLine(trimmed, 140)),
					Suggestion:  "Remove [Ignore], t.Skip, .skip, or .only so every test executes for real in CI/QA.",
				})
				continue
			}

			// 3. Mock / fake / stub patterns inside PlayMode / Live / UAT test paths.
			if isLiveOrUATPath {
				if mockToken := detectMockInLiveTestLine(trimmed, customRegexes); mockToken != "" {
					violations = append(violations, AntimockViolation{
						Code:        AntimockCodeMockInLiveOrUAT,
						File:        edit.file,
						Line:        nl.lineNo,
						Title:       fmt.Sprintf("Forbidden mock/fake/stub (%s) in PlayMode/Live/UAT test", mockToken),
						Description: fmt.Sprintf("PlayMode/Live/UAT test %s:%d introduces mock/fake/stub pattern %q: %s", edit.file, nl.lineNo, mockToken, truncateLine(trimmed, 140)),
						Suggestion:  "Exercise the real runtime/engine/database in PlayMode, Live, and UAT suites without mocks, fakes, or stubs.",
					})
				}
			}
		}
	}

	return violations, nil
}

func isTestDeletionPermitted(file string, allowedPatterns []string, opts DiffScopeOptions, allowTestDeletion bool) bool {
	if !allowTestDeletion {
		return false
	}
	if len(allowedPatterns) == 0 {
		return true
	}
	return len(CheckAllowedFilesWithOptions([]string{file}, allowedPatterns, opts)) == 0
}

func isSidecarMetaFile(file string, exts []string) bool {
	lower := strings.ToLower(file)
	for _, ext := range exts {
		if strings.HasSuffix(lower, strings.ToLower(ext)) {
			return true
		}
	}
	return false
}

func isTestFilePath(rel string) bool {
	lower := strings.ToLower(normalizeRepoPath(rel))
	base := path.Base(lower)
	if strings.HasSuffix(base, "_test.go") ||
		strings.HasSuffix(base, ".test.ts") ||
		strings.HasSuffix(base, ".test.tsx") ||
		strings.HasSuffix(base, ".test.js") ||
		strings.HasSuffix(base, ".test.jsx") ||
		strings.HasSuffix(base, ".test.mjs") ||
		strings.HasSuffix(base, ".spec.ts") ||
		strings.HasSuffix(base, ".spec.tsx") ||
		strings.HasSuffix(base, ".spec.js") ||
		strings.HasSuffix(base, "tests.cs") ||
		strings.HasSuffix(base, "test.cs") ||
		(strings.HasPrefix(base, "test_") && strings.HasSuffix(base, ".py")) ||
		strings.HasSuffix(base, "_test.py") {
		return true
	}
	for _, seg := range strings.Split(lower, "/") {
		if seg == "test" || seg == "tests" || seg == "__tests__" || seg == "editmode" || seg == "playmode" || seg == "uat" {
			return true
		}
	}
	return false
}

func isPlayModeLiveOrUATPath(rel string) bool {
	lower := strings.ToLower(normalizeRepoPath(rel))
	for _, seg := range strings.Split(lower, "/") {
		if seg == "playmode" || seg == "live" || seg == "uat" ||
			strings.Contains(seg, "playmode") ||
			strings.HasPrefix(seg, "uat_") || strings.HasSuffix(seg, "_uat") ||
			strings.HasPrefix(seg, "live_") || strings.HasSuffix(seg, "_live") {
			return true
		}
	}
	base := path.Base(lower)
	return strings.Contains(base, "playmode") ||
		strings.Contains(base, "livetest") ||
		strings.Contains(base, "live_test") ||
		strings.Contains(base, ".live.") ||
		strings.Contains(base, "uattest") ||
		strings.Contains(base, "uat_test") ||
		strings.Contains(base, ".uat.")
}

func isPureLineComment(trimmed string) bool {
	return strings.HasPrefix(trimmed, "//") || strings.HasPrefix(trimmed, "#") && !strings.HasPrefix(trimmed, "#[")
}
