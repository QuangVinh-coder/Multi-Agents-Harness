package harnessloop

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// HarnessCommandsAutoFilled tracks which effective harness commands were auto-filled
// from repository inspection instead of explicitly saved by the Owner.
type HarnessCommandsAutoFilled struct {
	LintCmd        bool `json:"lintCmd"`
	TestCmd        bool `json:"testCmd"`
	RealAppTestCmd bool `json:"realAppTestCmd"`
}

// ResolvedProjectHarnessCommands carries both effective and saved/suggested project
// verification commands along with repository auto-detection metadata.
type ResolvedProjectHarnessCommands struct {
	Shell                   string                    `json:"shell,omitempty"`
	LintCmd                 string                    `json:"lintCmd"`
	TestCmd                 string                    `json:"testCmd"`
	RealAppTestCmd          string                    `json:"realAppTestCmd"`
	SavedLintCmd            string                    `json:"savedLintCmd"`
	SavedTestCmd            string                    `json:"savedTestCmd"`
	SavedRealAppTestCmd     string                    `json:"savedRealAppTestCmd"`
	SuggestedLintCmd        string                    `json:"suggestedLintCmd"`
	SuggestedTestCmd        string                    `json:"suggestedTestCmd"`
	SuggestedRealAppTestCmd string                    `json:"suggestedRealAppTestCmd"`
	DetectedProfile         string                    `json:"detectedProfile"`
	DetectedSource          string                    `json:"detectedSource"`
	AutoFilled              HarnessCommandsAutoFilled `json:"autoFilled"`
}

// ResolveProjectHarnessCommands inspects projectPath on disk (when it exists) together with
// verificationProfile to suggest real, runnable lintCmd, testCmd, and realAppTestCmd defaults.
// It never invents commands pointing to nonexistent paths or missing package.json scripts.
func ResolveProjectHarnessCommands(
	projectPath, verificationProfile, savedLint, savedTest, savedRealApp string,
) ResolvedProjectHarnessCommands {
	root := strings.TrimSpace(projectPath)
	reqProfile := strings.ToLower(strings.TrimSpace(verificationProfile))
	res := ResolvedProjectHarnessCommands{
		SavedLintCmd:        strings.TrimSpace(savedLint),
		SavedTestCmd:        strings.TrimSpace(savedTest),
		SavedRealAppTestCmd: strings.TrimSpace(savedRealApp),
		DetectedProfile:     firstNonEmptyStr(reqProfile, store.HarnessVerificationProfileGeneric),
	}

	if root != "" && dirExists(root) {
		detectProjectCommandsOnDisk(root, reqProfile, &res)
	}

	applyEffective := func(saved, suggested string) (string, bool) {
		if saved != "" {
			return saved, false
		}
		if suggested != "" {
			return suggested, true
		}
		return "", false
	}
	res.LintCmd, res.AutoFilled.LintCmd = applyEffective(res.SavedLintCmd, res.SuggestedLintCmd)
	res.TestCmd, res.AutoFilled.TestCmd = applyEffective(res.SavedTestCmd, res.SuggestedTestCmd)
	res.RealAppTestCmd, res.AutoFilled.RealAppTestCmd = applyEffective(res.SavedRealAppTestCmd, res.SuggestedRealAppTestCmd)
	return res
}

// ResolveProjectHarnessCommandsWithPack resolves project verification commands using an active
// V2 DomainPack's defaultCommands while strictly preserving real-file-on-disk validation.
func ResolveProjectHarnessCommandsWithPack(
	projectPath string,
	pack *packs.DomainPack,
	savedLint, savedTest, savedRealApp string,
) ResolvedProjectHarnessCommands {
	if pack == nil {
		return ResolveProjectHarnessCommands(projectPath, "", savedLint, savedTest, savedRealApp)
	}
	res := ResolveProjectHarnessCommands(projectPath, pack.LegacyVerificationProfile, savedLint, savedTest, savedRealApp)
	res.Shell = packs.EffectiveCommandShell(pack)
	root := strings.TrimSpace(projectPath)
	if root == "" || !dirExists(root) {
		return res
	}
	dc := pack.Verification.DefaultCommands
	appliedPack := false
	pkgDoc, pkgPrefix, hasPkg := loadPackageJSONDoc(root)
	pickPkgScript := func(scripts []string) string {
		if !hasPkg || len(scripts) == 0 {
			return ""
		}
		for _, name := range scripts {
			val := strings.TrimSpace(pkgDoc.Scripts[name])
			if val == "" || strings.Contains(strings.ToLower(val), "no test specified") {
				continue
			}
			if pkgPrefix != "" {
				return fmt.Sprintf("npm --prefix %s run %s", pkgPrefix, name)
			}
			return "npm run " + name
		}
		return ""
	}
	packMatchesDisk := packDetectSignalsExistOnDisk(root, pack.Detect)
	if res.SuggestedLintCmd == "" {
		if cmd := pickPkgScript(dc.LintScripts); cmd != "" {
			res.SuggestedLintCmd, appliedPack = cmd, true
		} else if dc.LintCmd != "" && packMatchesDisk && isPackCmdRunnableOnDisk(root, dc.LintCmd) {
			res.SuggestedLintCmd, appliedPack = dc.LintCmd, true
		}
	}
	if res.SuggestedTestCmd == "" {
		if cmd := pickPkgScript(dc.TestScripts); cmd != "" {
			res.SuggestedTestCmd, appliedPack = cmd, true
		} else if dc.TestCmd != "" && packMatchesDisk && isPackCmdRunnableOnDisk(root, dc.TestCmd) {
			res.SuggestedTestCmd, appliedPack = dc.TestCmd, true
		}
	}
	if res.SuggestedRealAppTestCmd == "" {
		if cmd := pickPkgScript(dc.RealAppScripts); cmd != "" {
			res.SuggestedRealAppTestCmd, appliedPack = cmd, true
		} else if dc.RealAppCmd != "" && packMatchesDisk && isPackCmdRunnableOnDisk(root, dc.RealAppCmd) {
			res.SuggestedRealAppTestCmd, appliedPack = dc.RealAppCmd, true
		} else if dc.FallbackRealAppCmd != "" && packMatchesDisk && isPackCmdRunnableOnDisk(root, dc.FallbackRealAppCmd) {
			res.SuggestedRealAppTestCmd, appliedPack = dc.FallbackRealAppCmd, true
		}
	}
	if appliedPack {
		if res.DetectedSource == "" {
			res.DetectedSource = "pack:" + pack.ID
		} else if !strings.Contains(res.DetectedSource, "pack:"+pack.ID) {
			res.DetectedSource += ", pack:" + pack.ID
		}
	}
	applyEffective := func(saved, suggested string) (string, bool) {
		if saved != "" {
			return saved, false
		}
		if suggested != "" {
			return suggested, true
		}
		return "", false
	}
	res.LintCmd, res.AutoFilled.LintCmd = applyEffective(res.SavedLintCmd, res.SuggestedLintCmd)
	res.TestCmd, res.AutoFilled.TestCmd = applyEffective(res.SavedTestCmd, res.SuggestedTestCmd)
	res.RealAppTestCmd, res.AutoFilled.RealAppTestCmd = applyEffective(res.SavedRealAppTestCmd, res.SuggestedRealAppTestCmd)
	return res
}

func loadPackageJSONDoc(root string) (packageJSONDoc, string, bool) {
	pkgPath, prefix := filepath.Join(root, "package.json"), ""
	if !fileExists(pkgPath) {
		alt := filepath.Join(root, "frontend", "package.json")
		if !fileExists(alt) {
			return packageJSONDoc{}, "", false
		}
		pkgPath, prefix = alt, "frontend"
	}
	raw, err := os.ReadFile(pkgPath)
	if err != nil {
		return packageJSONDoc{}, "", false
	}
	var doc packageJSONDoc
	if json.Unmarshal(raw, &doc) != nil {
		return packageJSONDoc{}, "", false
	}
	return doc, prefix, true
}

func packDetectSignalsExistOnDisk(root string, spec packs.DetectSpec) bool {
	if len(spec.AllFiles) == 0 && len(spec.AnyFiles) == 0 {
		return false
	}
	for _, rel := range spec.AllFiles {
		if _, err := os.Stat(filepath.Join(root, filepath.FromSlash(rel))); err != nil {
			return false
		}
	}
	if len(spec.AnyFiles) > 0 {
		matched := false
		for _, rel := range spec.AnyFiles {
			if _, err := os.Stat(filepath.Join(root, filepath.FromSlash(rel))); err == nil {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	return true
}

func isPackCmdRunnableOnDisk(root, cmd string) bool {
	lower := strings.ToLower(strings.TrimSpace(cmd))
	if lower == "" {
		return false
	}
	if strings.Contains(lower, "playwright") {
		return hasAnyFile(root, "playwright.config.ts", "playwright.config.js", "playwright.config.mjs", "playwright.config.cjs") ||
			hasAnyFile(filepath.Join(root, "frontend"), "playwright.config.ts", "playwright.config.js", "playwright.config.mjs", "playwright.config.cjs")
	}
	if strings.HasPrefix(lower, "go ") {
		return fileExists(filepath.Join(root, "go.mod")) || fileExists(filepath.Join(root, "backend", "go.mod"))
	}
	return true
}

type detectedStack struct {
	profile    string
	source     string
	lintCmd    string
	testCmd    string
	realAppCmd string
}

func detectProjectCommandsOnDisk(root, reqProfile string, res *ResolvedProjectHarnessCommands) {
	isUnity := dirExists(filepath.Join(root, "Assets")) &&
		(fileExists(filepath.Join(root, "ProjectSettings", "ProjectVersion.txt")) ||
			fileExists(filepath.Join(root, "Packages", "manifest.json")))

	goStack := detectGoStack(root)
	nodeStack := detectNodeStack(root)
	repoScripts := discoverRepoScripts(root)

	var sources []string
	addSource := func(src string) {
		if src = strings.TrimSpace(src); src != "" && !slices.Contains(sources, src) {
			sources = append(sources, src)
		}
	}

	var chosen detectedStack
	switch {
	case isUnity:
		chosen.profile = store.HarnessVerificationProfileUnity3DStudio
		if fileExists(filepath.Join(root, "ProjectSettings", "ProjectVersion.txt")) {
			addSource("unity:ProjectSettings/ProjectVersion.txt")
		} else {
			addSource("unity:Packages/manifest.json")
		}
		chosen.lintCmd = firstNonEmptyStr(repoScripts.lintCmd, goStack.lintCmd, nodeStack.lintCmd)
		chosen.testCmd = firstNonEmptyStr(repoScripts.testCmd, goStack.testCmd, nodeStack.testCmd)
		chosen.realAppCmd = firstNonEmptyStr(repoScripts.realAppCmd, nodeStack.realAppCmd)
		if repoScripts.source != "" {
			addSource(repoScripts.source)
		}
		if goStack.source != "" && (chosen.lintCmd == goStack.lintCmd || chosen.testCmd == goStack.testCmd) {
			addSource(goStack.source)
		}
		if nodeStack.source != "" && (chosen.lintCmd == nodeStack.lintCmd || chosen.testCmd == nodeStack.testCmd || chosen.realAppCmd == nodeStack.realAppCmd) {
			addSource(nodeStack.source)
		}

	case reqProfile == store.HarnessVerificationProfileWeb && nodeStack.source != "":
		chosen = nodeStack
		chosen.profile = store.HarnessVerificationProfileWeb
		addSource(nodeStack.source)
		if chosen.realAppCmd == "" && repoScripts.realAppCmd != "" {
			chosen.realAppCmd = repoScripts.realAppCmd
			addSource(repoScripts.source)
		}

	case reqProfile == store.HarnessVerificationProfileGoDaemon && goStack.source != "":
		chosen = goStack
		chosen.profile = store.HarnessVerificationProfileGoDaemon
		addSource(goStack.source)
		if chosen.realAppCmd == "" {
			if nodeStack.realAppCmd != "" {
				chosen.realAppCmd = nodeStack.realAppCmd
				addSource(nodeStack.source)
			} else if repoScripts.realAppCmd != "" {
				chosen.realAppCmd = repoScripts.realAppCmd
				addSource(repoScripts.source)
			}
		}

	case goStack.source != "":
		chosen = goStack
		addSource(goStack.source)
		if chosen.lintCmd == "" && nodeStack.lintCmd != "" {
			chosen.lintCmd = nodeStack.lintCmd
			addSource(nodeStack.source)
		}
		if chosen.testCmd == "" && nodeStack.testCmd != "" {
			chosen.testCmd = nodeStack.testCmd
			addSource(nodeStack.source)
		}
		if chosen.realAppCmd == "" {
			if repoScripts.realAppCmd != "" {
				chosen.realAppCmd = repoScripts.realAppCmd
				addSource(repoScripts.source)
			} else if nodeStack.realAppCmd != "" {
				chosen.realAppCmd = nodeStack.realAppCmd
				addSource(nodeStack.source)
			}
		}

	case nodeStack.source != "":
		chosen = nodeStack
		addSource(nodeStack.source)
		if chosen.realAppCmd == "" && repoScripts.realAppCmd != "" {
			chosen.realAppCmd = repoScripts.realAppCmd
			addSource(repoScripts.source)
		}

	default:
		if repoScripts.source != "" {
			chosen.lintCmd = repoScripts.lintCmd
			chosen.testCmd = repoScripts.testCmd
			chosen.realAppCmd = repoScripts.realAppCmd
			addSource(repoScripts.source)
		}
		chosen.profile = firstNonEmptyStr(reqProfile, store.HarnessVerificationProfileGeneric)
	}

	if reqProfile != "" && reqProfile != store.HarnessVerificationProfileGeneric {
		res.DetectedProfile = reqProfile
	} else if chosen.profile != "" {
		res.DetectedProfile = chosen.profile
	}
	res.DetectedSource = strings.Join(sources, ", ")
	res.SuggestedLintCmd = strings.TrimSpace(chosen.lintCmd)
	res.SuggestedTestCmd = strings.TrimSpace(chosen.testCmd)
	res.SuggestedRealAppTestCmd = strings.TrimSpace(chosen.realAppCmd)
}

func detectGoStack(root string) detectedStack {
	if fileExists(filepath.Join(root, "go.mod")) {
		return detectedStack{
			profile: store.HarnessVerificationProfileGoDaemon,
			source:  "go:go.mod",
			lintCmd: "go vet ./...",
			testCmd: "go test -count=1 ./...",
		}
	}
	if fileExists(filepath.Join(root, "backend", "go.mod")) {
		return detectedStack{
			profile: store.HarnessVerificationProfileGoDaemon,
			source:  "go:backend/go.mod",
			lintCmd: "go -C backend vet ./...",
			testCmd: "go -C backend test -count=1 ./...",
		}
	}
	return detectedStack{}
}

type packageJSONDoc struct {
	Scripts         map[string]string `json:"scripts"`
	Dependencies    map[string]string `json:"dependencies"`
	DevDependencies map[string]string `json:"devDependencies"`
}

func detectNodeStack(root string) detectedStack {
	pkgPath := filepath.Join(root, "package.json")
	prefix, source := "", "node:package.json"
	if !fileExists(pkgPath) {
		alt := filepath.Join(root, "frontend", "package.json")
		if !fileExists(alt) {
			return detectedStack{}
		}
		pkgPath, prefix, source = alt, "frontend", "node:frontend/package.json"
	}

	raw, err := os.ReadFile(pkgPath)
	if err != nil {
		return detectedStack{}
	}
	var doc packageJSONDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		return detectedStack{}
	}

	pickScript := func(candidates ...string) string {
		for _, c := range candidates {
			val := strings.TrimSpace(doc.Scripts[c])
			if val == "" || strings.Contains(strings.ToLower(val), "no test specified") {
				continue
			}
			if prefix != "" {
				return fmt.Sprintf("npm --prefix %s run %s", prefix, c)
			}
			return "npm run " + c
		}
		return ""
	}

	lintCmd := pickScript("lint", "typecheck", "check", "frontend:typecheck", "build")
	testCmd := pickScript("test", "test:unit", "vitest", "jest")
	realAppCmd := pickScript("test:uat", "uat", "test:e2e", "e2e", "test:real", "test:real-app", "test:smoke", "smoke", "verify")

	baseDir := root
	if prefix != "" {
		baseDir = filepath.Join(root, prefix)
	}
	hasPlaywright := hasAnyFile(baseDir, "playwright.config.ts", "playwright.config.js", "playwright.config.mjs", "playwright.config.cjs")
	if realAppCmd == "" && hasPlaywright {
		if prefix != "" {
			realAppCmd = fmt.Sprintf("npm --prefix %s exec playwright test", prefix)
		} else {
			realAppCmd = "npx playwright test"
		}
		source += "+playwright"
	}

	isWeb := prefix != "" || hasPlaywright || hasWebDependencies(doc) ||
		hasAnyFile(baseDir, "vite.config.ts", "vite.config.js", "vite.renderer.config.ts", "next.config.js", "next.config.mjs")
	profile := store.HarnessVerificationProfileGeneric
	if isWeb {
		profile = store.HarnessVerificationProfileWeb
	}
	return detectedStack{profile: profile, source: source, lintCmd: lintCmd, testCmd: testCmd, realAppCmd: realAppCmd}
}

func hasWebDependencies(doc packageJSONDoc) bool {
	for _, m := range []map[string]string{doc.Dependencies, doc.DevDependencies} {
		for _, pkg := range []string{"vite", "react", "next", "vue", "svelte", "@playwright/test", "playwright", "electron"} {
			if _, ok := m[pkg]; ok {
				return true
			}
		}
	}
	return false
}

type scriptCandidate struct {
	relPath  string
	priority int
}

func discoverRepoScripts(root string) detectedStack {
	var uatCands, testCands, lintCands []scriptCandidate

	for _, dirName := range []string{"scripts", "Tools", "tools"} {
		entries, err := os.ReadDir(filepath.Join(root, dirName))
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if entry.IsDir() {
				continue
			}
			ext := strings.ToLower(filepath.Ext(entry.Name()))
			if !isRunnableScriptExt(ext) {
				continue
			}
			low := strings.ToLower(entry.Name())
			rel := filepath.ToSlash(filepath.Join(dirName, entry.Name()))
			extBonus := scriptPlatformPriority(ext)

			switch {
			case strings.Contains(low, "uat") || strings.Contains(low, "playmode"):
				uatCands = append(uatCands, scriptCandidate{rel, 10 + extBonus})
			case strings.Contains(low, "e2e"):
				uatCands = append(uatCands, scriptCandidate{rel, 20 + extBonus})
			case strings.Contains(low, "real"):
				uatCands = append(uatCands, scriptCandidate{rel, 30 + extBonus})
			case strings.Contains(low, "verify"):
				uatCands = append(uatCands, scriptCandidate{rel, 40 + extBonus})
			case strings.Contains(low, "smoke"):
				uatCands = append(uatCands, scriptCandidate{rel, 50 + extBonus})
			case strings.Contains(low, "editmode") || strings.Contains(low, "test"):
				testCands = append(testCands, scriptCandidate{rel, 20 + extBonus})
			case strings.Contains(low, "lint") || strings.Contains(low, "check"):
				lintCands = append(lintCands, scriptCandidate{rel, 20 + extBonus})
			}
		}
	}

	pickBest := func(cands []scriptCandidate) (string, string) {
		if len(cands) == 0 {
			return "", ""
		}
		sort.Slice(cands, func(i, j int) bool {
			if cands[i].priority != cands[j].priority {
				return cands[i].priority < cands[j].priority
			}
			return cands[i].relPath < cands[j].relPath
		})
		return formatScriptCommand(cands[0].relPath), cands[0].relPath
	}

	var out detectedStack
	var srcs []string
	if cmd, rel := pickBest(lintCands); cmd != "" {
		out.lintCmd = cmd
		srcs = append(srcs, "script:"+rel)
	}
	if cmd, rel := pickBest(testCands); cmd != "" {
		out.testCmd = cmd
		srcs = append(srcs, "script:"+rel)
	}
	if cmd, rel := pickBest(uatCands); cmd != "" {
		out.realAppCmd = cmd
		srcs = append(srcs, "script:"+rel)
	}
	out.source = strings.Join(srcs, ", ")
	return out
}

func isRunnableScriptExt(ext string) bool {
	switch ext {
	case ".ps1", ".sh", ".py", ".mjs", ".js", ".bat", ".cmd":
		return true
	default:
		return false
	}
}

func scriptPlatformPriority(ext string) int {
	if runtime.GOOS == "windows" {
		switch ext {
		case ".ps1":
			return 0
		case ".cmd", ".bat":
			return 1
		case ".mjs", ".js":
			return 2
		case ".py":
			return 3
		case ".sh":
			return 6
		}
	}
	switch ext {
	case ".sh":
		return 0
	case ".mjs", ".js":
		return 1
	case ".py":
		return 2
	case ".ps1":
		return 6
	default:
		return 7
	}
}

func formatScriptCommand(relSlashPath string) string {
	switch strings.ToLower(filepath.Ext(relSlashPath)) {
	case ".ps1":
		return fmt.Sprintf("powershell -NoProfile -ExecutionPolicy Bypass -File %s", relSlashPath)
	case ".sh":
		return fmt.Sprintf("sh %s", relSlashPath)
	case ".py":
		return fmt.Sprintf("python %s", relSlashPath)
	case ".mjs", ".js":
		return fmt.Sprintf("node %s", relSlashPath)
	case ".bat", ".cmd":
		return filepath.FromSlash(relSlashPath)
	default:
		return relSlashPath
	}
}

// FormatExecutorUATPromptSection renders Layer 1 Real UAT execution instructions,
// Guild MCP allowlist, required SHA-256 evidence kinds, and active Workspace Lease
// environment variables (never the raw token) to inject into Executor turns (InitialExec, AutoFix, Specialist, CTO fresh-session).
func FormatExecutorUATPromptSection(
	cmds ResolvedProjectHarnessCommands,
	profile string,
	requiredEvidenceKinds []string,
	allowedMCPServers []string,
	leaseEnvVars []string,
) string {
	var b strings.Builder

	if cmds.Shell != "" || cmds.LintCmd != "" || cmds.TestCmd != "" || cmds.RealAppTestCmd != "" || len(requiredEvidenceKinds) > 0 {
		b.WriteString("\n### Layer 1 Mandatory Real Verification & UAT (Before Stopping Turn)\n")
		if profile != "" {
			fmt.Fprintf(&b, "- Verification Profile: `%s`\n", profile)
		}
		if cmds.Shell != "" {
			fmt.Fprintf(&b, "- Command Shell: `%s`\n", cmds.Shell)
		}
		if cmds.LintCmd != "" {
			fmt.Fprintf(&b, "- Lint Command: `%s`\n", cmds.LintCmd)
		}
		if cmds.TestCmd != "" {
			fmt.Fprintf(&b, "- Test Command: `%s`\n", cmds.TestCmd)
		}
		if cmds.RealAppTestCmd != "" {
			fmt.Fprintf(&b, "- Real-App / Engine UAT Command: `%s`\n", cmds.RealAppTestCmd)
		}
		b.WriteString("- You MUST run the configured lint, unit/integration test, and Real-App/Engine UAT commands against the REAL app/engine before finishing your turn (never skip, mock, or fabricate results).\n")
		if len(requiredEvidenceKinds) > 0 {
			fmt.Fprintf(&b, "- Required On-Disk SHA-256 Evidence Kinds: `%s` — capture each real artifact on disk and register its exact path & `sha256` via `harness_evidence_register` before ending your turn.\n", strings.Join(requiredEvidenceKinds, ", "))
		} else {
			b.WriteString("- Register any produced verification artifacts (screenshots, logs, profiles, reports) with real on-disk `sha256` via `harness_evidence_register` before ending your turn.\n")
		}
	}
	if len(allowedMCPServers) > 0 {
		fmt.Fprintf(&b, "\n### Guild MCP Allowlist\n- Permitted MCP servers for this turn: `%s` (do not invoke tools outside this allowlist).\n", strings.Join(allowedMCPServers, ", "))
	}
	if promptVars := withoutLeaseToken(leaseEnvVars); len(promptVars) > 0 {
		b.WriteString("\n### Active Workspace Lease Environment\n")
		b.WriteString("- Export/pass these lease environment variables when invoking Unity/Blender/bridge CLI tools or UAT commands:\n")
		for _, kv := range promptVars {
			if strings.TrimSpace(kv) != "" {
				fmt.Fprintf(&b, "  - `%s`\n", kv)
			}
		}
		// Only a ZERO_TOUCH_DEV_LEASE lease carries the token. The relay adds it at each call.
		if slices.ContainsFunc(leaseEnvVars, isLeaseToken) {
			b.WriteString("- Call the project's tools normally: the Harness adds its authorization to them while this task is active.\n")
		}
	}
	return strings.TrimSpace(b.String())
}

func hasAnyFile(dir string, names ...string) bool {
	for _, n := range names {
		if fileExists(filepath.Join(dir, n)) {
			return true
		}
	}
	return false
}

func fileExists(p string) bool {
	info, err := os.Stat(p)
	return err == nil && !info.IsDir()
}

func dirExists(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}
