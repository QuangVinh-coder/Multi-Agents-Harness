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

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ErrAntimockRejected is returned when the automated AntimockGate rejects a revision before QA.
var ErrAntimockRejected = errors.New("antimock machine gate rejected revision before QA")

const (
	AntimockCodeSkipOrFocusFlag          = "ANTIMOCK_SKIP_OR_FOCUS_FLAG"
	AntimockCodeUnscannableTest          = "ANTIMOCK_UNSCANNABLE_TEST"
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
	// CommandBackedEvidenceKinds require a daemon stamp even before independent review.
	CommandBackedEvidenceKinds   map[string]bool
	ContractScope                ContractScope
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
	AntiPriorLinters             []packs.AntiPriorLinterSpec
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
	targetTree := strings.TrimSpace(in.TargetTreeSHA)

	// Classify baseline vs brand-new files from git diff --name-status (and untracked files when targetTree == "").
	diffCls, err := collectWorktreeDiffClassification(ctx, wt, base, targetTree, in.ignoreDiffPath)
	if err != nil {
		return nil, err
	}

	// Parse unified diff (tracked modified/added/deleted hunks, or full tree-to-tree diff when TargetTreeSHA is set).
	patchArgs := []string{"-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "-U0", base}
	if targetTree != "" {
		patchArgs = append(patchArgs, targetTree)
	}
	patchOut, err := runGitCommand(ctx, wt, patchArgs...)
	if err != nil {
		return nil, fmt.Errorf("antimock git diff -U0 %s: %w", base, err)
	}
	edits := parseUnifiedDiffZeroContext(patchOut, in.ignoreDiffPath)

	// Include untracked files when diffing working tree directly (TargetTreeSHA already includes untracked blobs).
	if targetTree == "" {
		untrackedOut, uErr := listNewFiles(ctx, wt)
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
				if rel == "" || in.ignoreDiffPath(rel) {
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
				} else if isTestFilePath(rel) {
					violations = append(violations, AntimockViolation{
						Code:        AntimockCodeUnscannableTest,
						File:        rel,
						Title:       "Cannot inspect untracked test file",
						Description: "The test file is unreadable, contains binary data, or exceeds the 2 MiB scan limit.",
						Suggestion:  "Provide a readable text test file and split oversized tests into smaller files.",
					})
				}
			}
		}
	}
	sort.Slice(edits, func(i, j int) bool { return edits[i].file < edits[j].file })

	// Enforce hard write-guard blocks (baseline test edits/deletions, merged migrations, destructive SQL, pack anti-prior linters).
	guardViolations, err := inspectWriteGuardRules(ctx, wt, base, in, diffCls, edits)
	if err != nil {
		return nil, err
	}
	violations = append(violations, guardViolations...)

	for _, edit := range edits {
		if MatchesAnyIgnoreGlob(edit.file, in.IgnoreGlobs) || isSidecarMetaFile(edit.file, opts.effectiveSidecarExts()) {
			continue
		}
		isTestFile := isTestFilePath(edit.file)
		isLiveOrUATPath := isPlayModeLiveOrUATPath(edit.file)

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
