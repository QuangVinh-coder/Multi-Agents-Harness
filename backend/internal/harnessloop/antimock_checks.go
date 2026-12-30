package harnessloop

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func detectSkipOrFocusFlag(trimmed string, isTestFile bool) string {
	if reNUnitIgnoreAttr.MatchString(trimmed) {
		return "[Ignore]"
	}
	if reNUnitAssertIgn.MatchString(trimmed) {
		return "Assert.Ignore"
	}
	if reGoTestSkip.MatchString(trimmed) {
		return "t.Skip"
	}
	if m := reJSTestSkipOnly.FindString(trimmed); m != "" {
		if strings.HasSuffix(m, "only") {
			return ".only"
		}
		return ".skip"
	}
	if isTestFile {
		if m := reTestFileDotSkip.FindString(trimmed); m != "" {
			if strings.Contains(m, "only") {
				return ".only"
			}
			return ".skip"
		}
	}
	if rePytestSkip.MatchString(trimmed) {
		return "pytest.skip"
	}
	return ""
}

func detectMockInLiveTestLine(trimmed string, custom []*regexp.Regexp) string {
	for _, re := range reLiveMockPatterns {
		if m := re.FindString(trimmed); m != "" {
			return strings.TrimSpace(m)
		}
	}
	for _, re := range custom {
		if m := re.FindString(trimmed); m != "" {
			return strings.TrimSpace(m)
		}
	}
	return ""
}

func parseUnifiedDiffZeroContext(raw []byte, ignorePath func(string) bool) []fileDiffEdit {
	text := strings.ReplaceAll(string(raw), "\r\n", "\n")
	lines := strings.Split(text, "\n")
	var edits []fileDiffEdit
	var cur *fileDiffEdit
	curNewLine := 0
	inHunk := false

	flush := func() {
		if cur != nil && cur.file != "" && !ignorePath(cur.file) {
			edits = append(edits, *cur)
		}
		cur = nil
		inHunk = false
	}

	for _, line := range lines {
		switch {
		case strings.HasPrefix(line, "diff --git "):
			flush()
			cur = &fileDiffEdit{}
		case strings.HasPrefix(line, "+++ "):
			target := strings.TrimSpace(strings.TrimPrefix(line, "+++ "))
			if target == "/dev/null" {
				continue
			}
			target = strings.TrimPrefix(target, "b/")
			target = strings.Trim(target, `"`)
			if cur == nil {
				cur = &fileDiffEdit{}
			}
			cur.file = normalizeRepoPath(target)
		case strings.HasPrefix(line, "--- "):
			src := strings.TrimSpace(strings.TrimPrefix(line, "--- "))
			if src == "/dev/null" {
				continue
			}
			src = strings.TrimPrefix(src, "a/")
			src = strings.Trim(src, `"`)
			if cur != nil && cur.file == "" {
				cur.file = normalizeRepoPath(src)
			}
		case strings.HasPrefix(line, "@@ "):
			inHunk = true
			if m := reDiffHunkHeader.FindStringSubmatch(line); len(m) == 2 {
				if n, err := strconv.Atoi(m[1]); err == nil {
					curNewLine = n
				}
			}
		case inHunk && strings.HasPrefix(line, "+"):
			if cur != nil {
				cur.addedLines = append(cur.addedLines, numberedLine{
					lineNo: curNewLine,
					text:   line[1:],
				})
			}
			curNewLine++
		case inHunk && strings.HasPrefix(line, "-"):
			if cur != nil {
				cur.removedLines = append(cur.removedLines, line[1:])
			}
		case inHunk && strings.HasPrefix(line, " "):
			curNewLine++
		}
	}
	flush()
	return edits
}

func readTextFileLinesForAntimock(absPath string) ([]numberedLine, bool) {
	info, err := os.Stat(absPath)
	if err != nil || info.IsDir() || info.Size() > 2*1024*1024 {
		return nil, false
	}
	data, err := os.ReadFile(absPath)
	if err != nil {
		return nil, false
	}
	// Skip binary files containing NUL bytes.
	if bytes.IndexByte(data, 0) >= 0 {
		return nil, false
	}
	rawLines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	out := make([]numberedLine, 0, len(rawLines))
	for i, l := range rawLines {
		out = append(out, numberedLine{lineNo: i + 1, text: l})
	}
	return out, true
}

func inspectTestReportsForZeroTotal(wt string, explicitPaths []string) ([]AntimockViolation, error) {
	seen := make(map[string]struct{})
	var candidates []string
	addCandidate := func(p string) {
		abs := p
		if !filepath.IsAbs(abs) {
			abs = filepath.Join(wt, filepath.FromSlash(p))
		}
		abs = filepath.Clean(abs)
		key := strings.ToLower(abs)
		if _, ok := seen[key]; ok {
			return
		}
		info, err := os.Stat(abs)
		if err != nil || info.IsDir() {
			return
		}
		seen[key] = struct{}{}
		candidates = append(candidates, abs)
	}

	for _, p := range explicitPaths {
		if strings.TrimSpace(p) != "" {
			addCandidate(p)
		}
	}

	// Auto-discover standard NUnit / JUnit / Unity / JSON test result reports inside worktree.
	_ = filepath.WalkDir(wt, func(curPath string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return nil
		}
		if d.IsDir() {
			name := strings.ToLower(d.Name())
			if name == ".git" || name == "node_modules" || name == "library" || name == "obj" {
				return filepath.SkipDir
			}
			return nil
		}
		lowerName := strings.ToLower(d.Name())
		if strings.HasSuffix(lowerName, ".xml") && (strings.Contains(lowerName, "testresult") ||
			strings.Contains(lowerName, "test-result") ||
			strings.Contains(lowerName, "test_result") ||
			strings.Contains(lowerName, "junit") ||
			strings.Contains(lowerName, "nunit")) {
			addCandidate(curPath)
		} else if strings.HasSuffix(lowerName, ".json") && (strings.Contains(lowerName, "testresult") ||
			strings.Contains(lowerName, "test-result") ||
			strings.Contains(lowerName, "test_result") ||
			strings.Contains(lowerName, "test-report") ||
			strings.Contains(lowerName, "test_report")) {
			addCandidate(curPath)
		}
		return nil
	})

	sort.Strings(candidates)
	var violations []AntimockViolation
	for _, reportAbs := range candidates {
		rel := reportAbs
		if r, relErr := filepath.Rel(wt, reportAbs); relErr == nil && !strings.HasPrefix(r, "..") {
			rel = normalizeRepoPath(r)
		}
		total, matchedFormat, err := parseTestReportTotalCount(reportAbs)
		if err != nil {
			return nil, fmt.Errorf("parse test report %s: %w", rel, err)
		}
		if matchedFormat && total == 0 {
			violations = append(violations, AntimockViolation{
				Code:        AntimockCodeZeroTestsExecuted,
				File:        rel,
				Title:       "Test report executed 0 tests (total == 0)",
				Description: fmt.Sprintf("Test report %q recorded total=0 executed tests (vacuous pass).", rel),
				Suggestion:  "Fix test discovery/filter flags so real test cases execute and produce total > 0.",
			})
		}
	}
	return violations, nil
}

func parseTestReportTotalCount(absPath string) (total int, matched bool, err error) {
	data, err := os.ReadFile(absPath)
	if err != nil {
		return 0, false, err
	}
	lowerExt := strings.ToLower(filepath.Ext(absPath))
	switch lowerExt {
	case ".xml":
		dec := xml.NewDecoder(bytes.NewReader(data))
		suiteTotals := 0
		sawSuiteAttr := false
		for {
			tok, tokErr := dec.Token()
			if errors.Is(tokErr, io.EOF) {
				break
			}
			if tokErr != nil {
				// Ignore malformed non-test XML rather than crashing unrelated XML assets.
				return 0, false, nil
			}
			se, ok := tok.(xml.StartElement)
			if !ok {
				continue
			}
			elemName := strings.ToLower(se.Name.Local)
			switch elemName {
			case "test-run", "test-results":
				for _, attr := range se.Attr {
					attrName := strings.ToLower(attr.Name.Local)
					if attrName == "total" || attrName == "testcasecount" {
						if n, convErr := strconv.Atoi(strings.TrimSpace(attr.Value)); convErr == nil {
							return n, true, nil
						}
					}
				}
			case "testsuites":
				for _, attr := range se.Attr {
					if strings.ToLower(attr.Name.Local) == "tests" {
						if n, convErr := strconv.Atoi(strings.TrimSpace(attr.Value)); convErr == nil {
							return n, true, nil
						}
					}
				}
			case "testsuite":
				for _, attr := range se.Attr {
					if strings.ToLower(attr.Name.Local) == "tests" {
						if n, convErr := strconv.Atoi(strings.TrimSpace(attr.Value)); convErr == nil {
							suiteTotals += n
							sawSuiteAttr = true
						}
					}
				}
			}
		}
		if sawSuiteAttr {
			return suiteTotals, true, nil
		}
		return 0, false, nil

	case ".json":
		var obj map[string]any
		if jsonErr := json.Unmarshal(data, &obj); jsonErr != nil {
			return 0, false, nil
		}
		for _, key := range []string{"total", "totalTests", "numTotalTests", "testcasecount", "tests"} {
			if rawVal, exists := obj[key]; exists {
				if n, ok := jsonNumberToInt(rawVal); ok {
					return n, true, nil
				}
			}
		}
		if summaryRaw, ok := obj["summary"].(map[string]any); ok {
			for _, key := range []string{"total", "totalTests", "numTotalTests", "tests"} {
				if rawVal, exists := summaryRaw[key]; exists {
					if n, ok := jsonNumberToInt(rawVal); ok {
						return n, true, nil
					}
				}
			}
		}
		return 0, false, nil
	}
	return 0, false, nil
}

func jsonNumberToInt(v any) (int, bool) {
	switch val := v.(type) {
	case float64:
		return int(val), true
	case int:
		return val, true
	case string:
		n, err := strconv.Atoi(strings.TrimSpace(val))
		return n, err == nil
	default:
		return 0, false
	}
}

type requiredEvidenceSpec struct {
	acID string
	kind string
}

// inspectMandatoryEvidenceArtifacts rejects invalid contract owners before
// checking the required files, hashes and trusted producers for this reviewer.
func inspectMandatoryEvidenceArtifacts(wt string, in AntimockInput) []AntimockViolation {
	var required []requiredEvidenceSpec
	criteria, validationError := evidenceCriteria(wt, in)
	if validationError != nil {
		code := "HARNESS_UNKNOWN_STUDIO_GUILD"
		if errors.Is(validationError, ErrMandatoryCriterionWithoutTask) {
			code = "HARNESS_CONTRACT_CRITERION_UNOWNED"
		}
		return []AntimockViolation{{
			Code: code, Title: validationError.Error(), Description: validationError.Error(),
			Suggestion: "Assign the criterion to a declared guild with a planned specialist task.",
		}}
	}
	for _, criterion := range criteria {
		kind := strings.TrimSpace(criterion.RequiredEvidenceKind)
		if !criterion.Mandatory || kind == "" {
			continue
		}
		required = append(required, requiredEvidenceSpec{
			acID: strings.TrimSpace(criterion.ID),
			kind: kind,
		})
	}

	// Also enforce any guild-level RequiredEvidenceKinds not already covered by an AC entry.
	coveredKinds := make(map[string]struct{}, len(required))
	for _, r := range required {
		coveredKinds[strings.ToLower(r.kind)] = struct{}{}
	}
	for _, rawKind := range in.RequiredEvidenceKinds {
		kind := strings.TrimSpace(rawKind)
		if kind == "" {
			continue
		}
		lower := strings.ToLower(kind)
		if _, ok := coveredKinds[lower]; ok {
			continue
		}
		coveredKinds[lower] = struct{}{}
		required = append(required, requiredEvidenceSpec{kind: kind})
	}

	var violations []AntimockViolation

	// Verify integrity of all registered evidence artifacts AND confirm every mandatory evidence kind is satisfied.
	validByKind := make(map[string][]EvidenceArtifactInput)
	corruptByKind := make(map[string]bool)

	for _, art := range in.EvidenceArtifacts {
		kind := strings.TrimSpace(art.Kind)
		if kind == "" {
			continue
		}
		lowerKind := strings.ToLower(kind)
		resolvedPath := resolveEvidenceFilePath(wt, art.FilePath)
		displayPath := strings.TrimSpace(art.FilePath)
		if displayPath == "" {
			displayPath = resolvedPath
		}

		info, statErr := os.Stat(resolvedPath)
		if statErr != nil || info.IsDir() || info.Size() == 0 {
			corruptByKind[lowerKind] = true
			violations = append(violations, AntimockViolation{
				Code:        AntimockCodeMissingMandatoryEvidence,
				File:        displayPath,
				ACID:        strings.TrimSpace(art.ACID),
				Title:       fmt.Sprintf("Evidence artifact file missing or empty (%s)", kind),
				Description: fmt.Sprintf("Registered evidence artifact kind=%q at %q does not exist on disk or is 0 bytes.", kind, displayPath),
				Suggestion:  "Check the pack evidence command and its output paths, then rerun verification.",
			})
			continue
		}

		actualSHA, hashErr := computeFileSHA256Hex(resolvedPath)
		expectedSHA := strings.ToLower(strings.TrimSpace(art.SHA256))
		if hashErr != nil || expectedSHA == "" || actualSHA != expectedSHA {
			corruptByKind[lowerKind] = true
			violations = append(violations, AntimockViolation{
				Code:        AntimockCodeCorruptEvidence,
				File:        displayPath,
				ACID:        strings.TrimSpace(art.ACID),
				Title:       fmt.Sprintf("Evidence artifact SHA-256 mismatch (%s)", kind),
				Description: fmt.Sprintf("Evidence artifact kind=%q at %q has on-disk sha256=%q, expected=%q.", kind, displayPath, actualSHA, expectedSHA),
				Suggestion:  "Rerun the daemon evidence command on the current revision to refresh the file and hash.",
			})
			continue
		}

		curRev := strings.TrimSpace(in.CurrentRevision)
		artRev := strings.TrimSpace(art.VerifiedRevision)
		if in.EnforceArtifactRevision && curRev != "" && artRev != "" && artRev != curRev {
			corruptByKind[lowerKind] = true
			violations = append(violations, AntimockViolation{
				Code:        AntimockCodeCorruptEvidence,
				File:        displayPath,
				ACID:        strings.TrimSpace(art.ACID),
				Title:       fmt.Sprintf("Evidence artifact revision stale (%s)", kind),
				Description: fmt.Sprintf("Evidence artifact kind=%q at %q was verified against revision %q, but current revision is %q.", kind, displayPath, artRev, curRev),
				Suggestion:  "Re-capture the verification artifact on the current revision before entering QA.",
			})
			continue
		}

		validByKind[lowerKind] = append(validByKind[lowerKind], art)
	}

	for _, req := range required {
		lowerKind := strings.ToLower(req.kind)
		candidates := validByKind[lowerKind]
		commandRequired := in.CommandBackedEvidenceKinds[lowerKind]
		trustedRequired := in.EnforceTrustedProducerLayer2 && requiresTrustedProducerLayer2(lowerKind, in.TrustedProducerEvidenceKinds)
		var rejectedPath string
		satisfied := false
		for _, candidate := range candidates {
			criterionID := strings.TrimSpace(candidate.ACID)
			if req.acID != "" && !strings.EqualFold(criterionID, req.acID) && (criterionID != "" || commandRequired) {
				continue
			}
			// WARNING: A command-backed report must be generated by the runner for
			// this criterion and revision. A worker registration never substitutes.
			if commandRequired {
				if candidate.Producer != store.HarnessEvidenceProducerHarnessRunner || candidate.VerifiedRevision != in.CurrentRevision {
					rejectedPath = candidate.FilePath
					continue
				}
			} else if trustedRequired && !IsTrustedLayer2EvidenceProducer(candidate.Producer) {
				rejectedPath = candidate.FilePath
				continue
			}
			satisfied = true
			break
		}
		if satisfied {
			continue
		}
		if rejectedPath != "" {
			producer := "harness_runner or independent_qa"
			if commandRequired {
				producer = "harness_runner"
			}
			violations = append(violations, AntimockViolation{
				Code: AntimockCodeUntrustedProducer, File: rejectedPath, ACID: req.acID,
				Title:       fmt.Sprintf("Untrusted Layer-2 evidence producer for %s", req.kind),
				Description: fmt.Sprintf("Verification requires %q from %s on the reviewed revision.", req.kind, producer),
				Suggestion:  "Check verification.evidenceKinds[].command and rerun daemon verification.",
			})
			continue
		}
		// Avoid emitting a duplicate missing-kind violation if we already emitted a file-missing/sha256-mismatch violation for that kind.
		if corruptByKind[lowerKind] && len(candidates) == 0 {
			continue
		}
		acLabel := req.kind
		if req.acID != "" {
			acLabel = fmt.Sprintf("%s (%s)", req.kind, req.acID)
		}
		violations = append(violations, AntimockViolation{
			Code:        AntimockCodeMissingMandatoryEvidence,
			ACID:        req.acID,
			Title:       fmt.Sprintf("Missing mandatory evidence artifact: %s", acLabel),
			Description: fmt.Sprintf("QualityContract requires mandatory evidence kind %q (AC=%q), but no valid SHA-256-verified artifact was registered.", req.kind, req.acID),
			Suggestion:  fmt.Sprintf("Configure verification.evidenceKinds[].command for %q and rerun daemon verification.", req.kind),
		})
	}

	return violations
}

func requiresTrustedProducerLayer2(lowerKind string, trustedKinds map[string]bool) bool {
	if len(trustedKinds) == 0 {
		return true
	}
	return trustedKinds[lowerKind]
}

func resolveEvidenceFilePath(wt, filePath string) string {
	trimmed := strings.TrimSpace(filePath)
	if trimmed == "" {
		return ""
	}
	if filepath.IsAbs(trimmed) {
		return filepath.Clean(trimmed)
	}
	return filepath.Clean(filepath.Join(wt, filepath.FromSlash(trimmed)))
}

func computeFileSHA256Hex(absPath string) (string, error) {
	f, err := os.Open(absPath)
	if err != nil {
		return "", err
	}
	defer f.Close()

	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func truncateLine(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen] + "..."
}
