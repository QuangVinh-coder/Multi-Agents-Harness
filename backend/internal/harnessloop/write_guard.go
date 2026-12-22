package harnessloop

import (
	"bytes"
	"context"
	"fmt"
	"path"
	"regexp"
	"sort"
	"strings"
)

const (
	HardBlockCodeBaselineTestModified    = "HARD_BLOCK_BASELINE_TEST_MODIFIED"
	HardBlockCodeMergedMigrationModified = "HARD_BLOCK_MERGED_MIGRATION_MODIFIED"
	HardBlockCodeDestructiveSQL          = "HARD_BLOCK_DESTRUCTIVE_SQL"
	HardBlockCodeAntiPriorLinter         = "HARD_BLOCK_ANTI_PRIOR_LINTER"
)

var (
	reDestructiveDropTable = regexp.MustCompile(`(?i)\bDROP\s+TABLE\b`)

	migrationFileGlobs = []string{
		"**/migrations/*.sql",
		"**/migrations/*.cs",
		"**/migrations/*.py",
	}
)

type worktreeDiffClassification struct {
	baselineFiles     map[string]string   // normalized path -> status ("D", "R", "M", "T") for files pre-existing in base
	newFiles          map[string]struct{} // normalized path for brand-new files authored in current node ("A" or untracked)
	touchedNonDeleted []string            // sorted paths retained for inspection with A, M, T, untracked, or R/C destination
}

// Keep explicit pack targets through collection. Each rule still applies its own scope.
func (in AntimockInput) ignoreDiffPath(file string) bool {
	if !MatchesAnyIgnoreGlob(file, in.IgnoreGlobs) {
		return false
	}
	for _, linter := range in.AntiPriorLinters {
		if matchesAnyGlobCI(file, linter.ForbiddenPathGlobs) || matchesAnyGlobCI(file, linter.PathGlobs) {
			return false
		}
	}
	return true
}

func collectWorktreeDiffClassification(
	ctx context.Context,
	wt, base, targetTree string,
	ignorePath func(string) bool,
) (worktreeDiffClassification, error) {
	cls := worktreeDiffClassification{
		baselineFiles: make(map[string]string),
		newFiles:      make(map[string]struct{}),
	}
	touchedSet := make(map[string]struct{})

	recordStatus := func(raw []byte, primary bool) {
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
				if strings.HasPrefix(status, "R") {
					if oldPath != "" && !ignorePath(oldPath) {
						if primary {
							cls.baselineFiles[oldPath] = "R"
						} else if _, exists := cls.baselineFiles[oldPath]; !exists {
							if _, isTouched := touchedSet[oldPath]; !isTouched {
								cls.baselineFiles[oldPath] = "R"
							}
						}
					}
					if newPath != "" && !ignorePath(newPath) {
						touchedSet[newPath] = struct{}{}
					}
				} else {
					// Copy leaves source intact and creates a brand-new destination file.
					if newPath != "" && !ignorePath(newPath) {
						if _, isBase := cls.baselineFiles[newPath]; !isBase {
							cls.newFiles[newPath] = struct{}{}
						}
						touchedSet[newPath] = struct{}{}
					}
				}
				continue
			}

			var filePath string
			if i+1 < len(tokens) {
				filePath = normalizeRepoPath(string(tokens[i+1]))
			}
			i++
			if filePath == "" || ignorePath(filePath) {
				continue
			}
			code := status[:1]
			switch code {
			case "D":
				if primary {
					cls.baselineFiles[filePath] = "D"
				} else if _, exists := cls.baselineFiles[filePath]; !exists {
					if _, isTouched := touchedSet[filePath]; !isTouched {
						cls.baselineFiles[filePath] = "D"
					}
				}
			case "M", "T":
				if primary {
					if prev := cls.baselineFiles[filePath]; prev != "D" && prev != "R" {
						cls.baselineFiles[filePath] = code
					}
					touchedSet[filePath] = struct{}{}
				} else if _, exists := cls.baselineFiles[filePath]; !exists {
					cls.baselineFiles[filePath] = code
					touchedSet[filePath] = struct{}{}
				}
			case "A":
				if _, isBase := cls.baselineFiles[filePath]; !isBase {
					cls.newFiles[filePath] = struct{}{}
				}
				touchedSet[filePath] = struct{}{}
			}
		}
	}

	diffNameArgs := []string{"diff", "--name-status", "-z", "-M", base}
	if targetTree != "" {
		diffNameArgs = append(diffNameArgs, targetTree)
	}
	nameStatusOut, err := runGitCommand(ctx, wt, diffNameArgs...)
	if err != nil {
		return cls, fmt.Errorf("write guard git diff --name-status %s: %w", base, err)
	}
	recordStatus(nameStatusOut, true)

	if targetTree == "" {
		if cachedOut, cErr := runGitCommand(ctx, wt, "diff", "--cached", "--name-status", "-z", "-M", base); cErr == nil {
			recordStatus(cachedOut, false)
		}
		if untrackedOut, uErr := runGitCommand(ctx, wt, "ls-files", "--others", "--exclude-standard", "-z"); uErr == nil {
			for _, raw := range bytes.Split(untrackedOut, []byte{0}) {
				if len(raw) == 0 {
					continue
				}
				rel := normalizeRepoPath(string(raw))
				if rel == "" || ignorePath(rel) {
					continue
				}
				if _, isBase := cls.baselineFiles[rel]; !isBase {
					cls.newFiles[rel] = struct{}{}
				}
				touchedSet[rel] = struct{}{}
			}
		}
	}

	// Defensive invariant: a file that pre-existed in base is never classified as brand-new.
	for f := range cls.baselineFiles {
		delete(cls.newFiles, f)
	}

	cls.touchedNonDeleted = make([]string, 0, len(touchedSet))
	for f := range touchedSet {
		cls.touchedNonDeleted = append(cls.touchedNonDeleted, f)
	}
	sort.Strings(cls.touchedNonDeleted)
	return cls, nil
}

// A mode-only change has no patch hunks. Require explicit zero counts for this
// exact path because Git also omits hunks for binary content changes.
func isModeOnlyChange(ctx context.Context, wt, base, targetTree, file string) bool {
	args := []string{"diff", "--numstat", "-z", "--no-ext-diff", "--no-textconv", base}
	if targetTree != "" {
		args = append(args, targetTree)
	}
	args = append(args, "--", ":(literal)"+file)
	out, err := runGitCommand(ctx, wt, args...)
	if err == nil && len(out) == 0 && targetTree == "" {
		// The classification also includes paths changed only in the index.
		out, err = runGitCommand(ctx, wt, append([]string{"diff", "--cached"}, args[1:]...)...)
	}
	return err == nil && string(out) == "0\t0\t"+file+"\x00"
}

func inspectWriteGuardRules(
	ctx context.Context,
	wt, base string,
	in AntimockInput,
	cls worktreeDiffClassification,
	edits []fileDiffEdit,
) ([]AntimockViolation, error) {
	var violations []AntimockViolation
	sidecarExts := DiffScopeOptions{AutoPairSidecarExts: in.AutoPairSidecarExts}.effectiveSidecarExts()

	editsByFile := make(map[string]fileDiffEdit, len(edits))
	for _, e := range edits {
		editsByFile[e.file] = e
	}

	baselineKeys := make([]string, 0, len(cls.baselineFiles))
	for f := range cls.baselineFiles {
		baselineKeys = append(baselineKeys, f)
	}
	sort.Strings(baselineKeys)

	// 1. HARD_BLOCK_BASELINE_TEST_MODIFIED (Option 4.1-A):
	//    Pre-existing baseline test files allow STRICT 0 modified/deleted lines (pure append only).
	//    Brand-new test files authored in the current node are freely editable/refactorable.
	if !in.AllowTestDeletion {
		for _, file := range baselineKeys {
			if MatchesAnyIgnoreGlob(file, in.IgnoreGlobs) || isSidecarMetaFile(file, sidecarExts) || !isTestFilePath(file) {
				continue
			}
			st := cls.baselineFiles[file]
			if st == "D" || st == "R" {
				action := "deleted"
				if st == "R" {
					action = "renamed"
				}
				violations = append(violations, AntimockViolation{
					Code:        HardBlockCodeBaselineTestModified,
					File:        file,
					Title:       fmt.Sprintf("Pre-existing baseline test file %s", action),
					Description: fmt.Sprintf("Pre-existing baseline test file %q was %s without explicit test-deletion authorization.", file, action),
					Suggestion:  "Restore the baseline test file and fix the underlying implementation instead of removing or renaming existing tests.",
				})
				continue
			}
			edit, found := editsByFile[file]
			if st == "M" && !found {
				if !isModeOnlyChange(ctx, wt, base, strings.TrimSpace(in.TargetTreeSHA), file) {
					violations = append(violations, AntimockViolation{
						Code:        HardBlockCodeBaselineTestModified,
						File:        file,
						Title:       "Cannot verify baseline test changes",
						Description: "Git reported a modified baseline test without an inspectable patch or proof of a mode-only change.",
						Suggestion:  "Restore the original test content and append new tests as readable text.",
					})
				}
				continue
			}
			if st == "T" || len(edit.removedLines) > 0 {
				violations = append(violations, AntimockViolation{
					Code:        HardBlockCodeBaselineTestModified,
					File:        file,
					Title:       "Pre-existing baseline test file modified",
					Description: fmt.Sprintf("Pre-existing baseline test file %q had %d existing line(s) modified or deleted (status=%s). Only pure append of new lines or authoring brand-new test files is permitted.", file, len(edit.removedLines), st),
					Suggestion:  "Restore all pre-existing lines in the baseline test file; add new test cases by purely appending or creating a new test file.",
				})
			}
		}
	}

	// 2. HARD_BLOCK_MERGED_MIGRATION_MODIFIED:
	//    Any M/D/R/T on a pre-existing migration file is forbidden; adding a brand-new migration is allowed.
	for _, file := range baselineKeys {
		if MatchesAnyIgnoreGlob(file, in.IgnoreGlobs) || !isMigrationFilePath(file) {
			continue
		}
		st := cls.baselineFiles[file]
		violations = append(violations, AntimockViolation{
			Code:        HardBlockCodeMergedMigrationModified,
			File:        file,
			Title:       "Pre-existing migration file modified or deleted",
			Description: fmt.Sprintf("Pre-existing migration file %q cannot be modified, deleted, or renamed (status=%s).", file, st),
			Suggestion:  "Revert edits to the already-merged migration file and create a brand-new forward migration instead.",
		})
	}

	// 3. HARD_BLOCK_DESTRUCTIVE_SQL:
	//    Adding DROP TABLE (outside pure comments) in any added/modified .sql or migration file is forbidden.
	for _, edit := range edits {
		if MatchesAnyIgnoreGlob(edit.file, in.IgnoreGlobs) || isSidecarMetaFile(edit.file, sidecarExts) {
			continue
		}
		if !isSQLOrMigrationFilePath(edit.file) {
			continue
		}
		for _, nl := range edit.addedLines {
			code := stripSQLAndLineComments(nl.text, edit.file)
			if code == "" {
				continue
			}
			if reDestructiveDropTable.MatchString(code) {
				violations = append(violations, AntimockViolation{
					Code:        HardBlockCodeDestructiveSQL,
					File:        edit.file,
					Line:        nl.lineNo,
					Title:       "Destructive SQL statement (DROP TABLE) blocked",
					Description: fmt.Sprintf("Added destructive DROP TABLE statement at %s:%d: %s", edit.file, nl.lineNo, truncateLine(strings.TrimSpace(nl.text), 140)),
					Suggestion:  "Remove DROP TABLE from SQL and migration files; use non-destructive additive schema migrations.",
				})
			}
		}
	}

	// 4. HARD_BLOCK_ANTI_PRIOR_LINTER:
	//    Pack-scoped anti-prior rules checking forbiddenPathGlobs and forbiddenRegex.
	for _, linter := range in.AntiPriorLinters {
		lid := strings.TrimSpace(linter.ID)
		desc := firstNonEmptyStr(strings.TrimSpace(linter.Description), "active Domain Pack anti-prior linter violation")
		sugg := firstNonEmptyStr(strings.TrimSpace(linter.Suggestion), "Follow the active Domain Pack's canonical paths and conventions.")

		if len(linter.ForbiddenPathGlobs) > 0 {
			for _, file := range cls.touchedNonDeleted {
				if matchesAnyGlobCI(file, linter.ForbiddenPathGlobs) {
					violations = append(violations, AntimockViolation{
						Code:        HardBlockCodeAntiPriorLinter,
						File:        file,
						Title:       fmt.Sprintf("Anti-prior linter (%s) blocked forbidden path", lid),
						Description: fmt.Sprintf("File %q matches forbiddenPathGlobs for pack linter %q: %s", file, lid, desc),
						Suggestion:  sugg,
					})
				}
			}
		}

		if regexStr := strings.TrimSpace(linter.ForbiddenRegex); regexStr != "" {
			re, err := regexp.Compile(regexStr)
			if err != nil {
				return nil, fmt.Errorf("invalid anti-prior linter %q regex %q: %w", lid, regexStr, err)
			}
			for _, edit := range edits {
				if len(linter.PathGlobs) > 0 {
					if !matchesAnyGlobCI(edit.file, linter.PathGlobs) {
						continue
					}
				} else if MatchesAnyIgnoreGlob(edit.file, in.IgnoreGlobs) || isSidecarMetaFile(edit.file, sidecarExts) {
					continue
				}
				for _, nl := range edit.addedLines {
					code := stripLinterLineComments(nl.text, edit.file)
					if code == "" {
						continue
					}
					if re.MatchString(code) {
						violations = append(violations, AntimockViolation{
							Code:        HardBlockCodeAntiPriorLinter,
							File:        edit.file,
							Line:        nl.lineNo,
							Title:       fmt.Sprintf("Anti-prior linter (%s) matched forbidden pattern", lid),
							Description: fmt.Sprintf("Added line at %s:%d matched pack linter %q (%s): %s", edit.file, nl.lineNo, lid, desc, truncateLine(strings.TrimSpace(nl.text), 140)),
							Suggestion:  sugg,
						})
					}
				}
			}
		}
	}

	return violations, nil
}

func isMigrationFilePath(rel string) bool {
	norm := normalizeRepoPath(rel)
	if norm == "" {
		return false
	}
	return matchesAnyGlobCI(norm, migrationFileGlobs)
}

func isSQLOrMigrationFilePath(rel string) bool {
	lower := strings.ToLower(normalizeRepoPath(rel))
	if lower == "" {
		return false
	}
	if strings.HasSuffix(lower, ".sql") {
		return true
	}
	return isMigrationFilePath(lower)
}

func stripSQLAndLineComments(line, filePath string) string {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return ""
	}
	if strings.HasPrefix(trimmed, "--") || strings.HasPrefix(trimmed, "//") || strings.HasPrefix(trimmed, "#") {
		return ""
	}
	if strings.HasSuffix(strings.ToLower(filePath), ".sql") {
		return strings.TrimSpace(stripTrailingUnquotedMarker(trimmed, "--"))
	}
	return trimmed
}

func stripLinterLineComments(line, filePath string) string {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return ""
	}
	ext := strings.ToLower(path.Ext(filePath))
	switch ext {
	case ".md", ".markdown":
		// In Markdown, '#' denotes headings, not comments.
		return trimmed
	case ".ps1", ".psm1", ".psd1":
		if strings.HasPrefix(trimmed, "#") {
			return ""
		}
		return strings.TrimSpace(stripTrailingUnquotedMarker(trimmed, "#"))
	case ".py", ".sh", ".yaml", ".yml", ".toml":
		if strings.HasPrefix(trimmed, "#") {
			return ""
		}
		return trimmed
	case ".sql":
		if strings.HasPrefix(trimmed, "--") {
			return ""
		}
		return strings.TrimSpace(stripTrailingUnquotedMarker(trimmed, "--"))
	default:
		if isPureLineComment(trimmed) {
			return ""
		}
		return trimmed
	}
}

func stripTrailingUnquotedMarker(line, marker string) string {
	inSingle := false
	inDouble := false
	mLen := len(marker)
	for i := 0; i+mLen <= len(line); i++ {
		ch := line[i]
		if ch == '\\' && inDouble && i+1 < len(line) {
			i++
			continue
		}
		if ch == '\'' && !inDouble {
			inSingle = !inSingle
			continue
		}
		if ch == '"' && !inSingle {
			inDouble = !inDouble
			continue
		}
		if !inSingle && !inDouble && line[i:i+mLen] == marker {
			return line[:i]
		}
	}
	return line
}
