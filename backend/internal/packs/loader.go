package packs

import (
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

//go:embed builtin/*.yaml
var builtinPacksFS embed.FS

var (
	ErrPackNotFound                 = errors.New("domain pack not found")
	ErrPackInvalid                  = errors.New("domain pack invalid")
	ErrPackPathEscape               = errors.New("domain pack path escapes project .agents/packs directory")
	ErrPackWildcardWriteGlob        = errors.New("domain pack guild cannot allow wildcard root write glob")
	ErrPackProtectedWriteNotAllowed = errors.New("domain pack YAML cannot enable allowProtectedVerificationWrite")

	packSlugPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,63}$`)
)

// LoadBuiltinPacks loads, normalizes, and validates all embedded builtin Domain Packs.
func LoadBuiltinPacks() ([]DomainPack, error) {
	entries, err := fs.ReadDir(builtinPacksFS, "builtin")
	if err != nil {
		return nil, fmt.Errorf("read embedded builtin packs: %w", err)
	}
	packs := make([]DomainPack, 0, len(entries))
	seen := make(map[string]struct{}, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !isYAMLFile(entry.Name()) {
			continue
		}
		raw, readErr := builtinPacksFS.ReadFile("builtin/" + entry.Name())
		if readErr != nil {
			return nil, fmt.Errorf("read builtin pack %s: %w", entry.Name(), readErr)
		}
		pack, parseErr := parsePackYAML(raw, entry.Name())
		if parseErr != nil {
			return nil, parseErr
		}
		pack = normalizePack(pack)
		pack.Source = PackSourceBuiltin
		if err := ValidatePack(pack); err != nil {
			return nil, fmt.Errorf("validate builtin pack %s: %w", entry.Name(), err)
		}
		if _, dup := seen[pack.ID]; dup {
			return nil, fmt.Errorf("%w: duplicate builtin pack id %q", ErrPackInvalid, pack.ID)
		}
		seen[pack.ID] = struct{}{}
		packs = append(packs, pack)
	}
	sort.Slice(packs, func(i, j int) bool { return packs[i].ID < packs[j].ID })
	return packs, nil
}

// LoadEffectivePacks loads builtin packs and merges any project-local YAML definitions/overrides
// under <projectRoot>/.agents/packs/*.yaml with strict path confinement and fail-closed security unions.
func LoadEffectivePacks(projectRoot string) ([]DomainPack, error) {
	builtins, err := LoadBuiltinPacks()
	if err != nil {
		return nil, err
	}
	byID := make(map[string]DomainPack, len(builtins))
	for _, p := range builtins {
		byID[p.ID] = p
	}

	root := strings.TrimSpace(projectRoot)
	if root == "" {
		return sortedPacksFromMap(byID), nil
	}
	packsDir, ok, err := resolveConfinedPacksDir(root)
	if err != nil || !ok {
		return sortedPacksFromMap(byID), err
	}

	entries, err := os.ReadDir(packsDir)
	if err != nil {
		return nil, fmt.Errorf("read project packs dir %s: %w", packsDir, err)
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if isYAMLFile(e.Name()) {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)

	for _, name := range names {
		candidatePath := filepath.Join(packsDir, name)
		realPath, confineErr := ensureFileStrictlyWithinDir(candidatePath, packsDir)
		if confineErr != nil {
			return nil, confineErr
		}
		info, statErr := os.Stat(realPath)
		if statErr != nil {
			return nil, fmt.Errorf("stat project pack %s: %w", name, statErr)
		}
		if info.IsDir() {
			continue
		}
		raw, readErr := os.ReadFile(realPath)
		if readErr != nil {
			return nil, fmt.Errorf("read project pack %s: %w", name, readErr)
		}
		overridePack, parseErr := parsePackYAML(raw, name)
		if parseErr != nil {
			return nil, parseErr
		}
		id := strings.ToLower(strings.TrimSpace(overridePack.ID))
		if id == "" {
			return nil, fmt.Errorf("%w: project pack %s missing id", ErrPackInvalid, name)
		}
		overridePack.ID = id
		if base, exists := byID[id]; exists {
			merged, mergeErr := MergePackOverride(base, overridePack)
			if mergeErr != nil {
				return nil, fmt.Errorf("merge project pack %s: %w", name, mergeErr)
			}
			merged.Source = PackSourceProjectOverride
			byID[id] = merged
		} else {
			custom := normalizePack(overridePack)
			custom.Source = PackSourceProject
			if err := ValidatePack(custom); err != nil {
				return nil, fmt.Errorf("validate project pack %s: %w", name, err)
			}
			byID[id] = custom
		}
	}

	return sortedPacksFromMap(byID), nil
}

// ResolvePack resolves requestedPackID (when non-empty) or auto-detects the best effective pack for projectRoot.
func ResolvePack(projectRoot, requestedPackID string) (DomainPack, error) {
	effective, err := LoadEffectivePacks(projectRoot)
	if err != nil {
		return DomainPack{}, err
	}
	reqID := strings.ToLower(strings.TrimSpace(requestedPackID))
	if reqID != "" {
		for _, p := range effective {
			if strings.EqualFold(p.ID, reqID) {
				return p, nil
			}
		}
		return DomainPack{}, fmt.Errorf("%w: %q", ErrPackNotFound, requestedPackID)
	}
	return DetectPackForProject(projectRoot, effective), nil
}

// ValidatePack rejects invalid pack settings, unsafe guild scopes and commands
// that cannot run in the declared shell before the pack becomes selectable.
func ValidatePack(pack DomainPack) error {
	if strings.TrimSpace(pack.APIVersion) != APIVersionV2 {
		return fmt.Errorf("%w: apiVersion must be %q (got %q)", ErrPackInvalid, APIVersionV2, pack.APIVersion)
	}
	id := strings.ToLower(strings.TrimSpace(pack.ID))
	if !packSlugPattern.MatchString(id) {
		return fmt.Errorf("%w: invalid pack id %q", ErrPackInvalid, pack.ID)
	}
	if strings.TrimSpace(pack.DisplayName) == "" {
		return fmt.Errorf("%w: pack %s requires displayName", ErrPackInvalid, id)
	}
	switch strings.ToLower(strings.TrimSpace(pack.LegacyVerificationProfile)) {
	case "", "generic", "web", "go-daemon", "unity-3d-studio":
	default:
		return fmt.Errorf("%w: pack %s invalid legacyVerificationProfile %q", ErrPackInvalid, id, pack.LegacyVerificationProfile)
	}
	switch strings.ToUpper(strings.TrimSpace(pack.Workspace.DefaultMode)) {
	case "", WorkspaceModeWorktree, WorkspaceModeInPlaceBranchLease:
	default:
		return fmt.Errorf("%w: pack %s invalid workspace.defaultMode %q", ErrPackInvalid, id, pack.Workspace.DefaultMode)
	}
	if pack.Verification.SliceLimits.MaxFilesPerNode < 0 || pack.Verification.SliceLimits.MaxDiffLines < 0 {
		return fmt.Errorf("%w: pack %s slice limits must be >= 0", ErrPackInvalid, id)
	}
	switch strings.ToLower(strings.TrimSpace(pack.Verification.SliceLimits.Enforcement)) {
	case "", SliceEnforcementWarn, SliceEnforcementEnforce:
	default:
		return fmt.Errorf("%w: pack %s invalid sliceLimits.enforcement %q", ErrPackInvalid, id, pack.Verification.SliceLimits.Enforcement)
	}
	commandError := validateDefaultCommands(id, pack.Verification.DefaultCommands)
	if commandError != nil {
		return commandError
	}
	seenEvidence := make(map[string]struct{}, len(pack.Verification.EvidenceKinds))
	for _, ev := range pack.Verification.EvidenceKinds {
		evID := strings.ToLower(strings.TrimSpace(ev.ID))
		if !packSlugPattern.MatchString(evID) {
			return fmt.Errorf("%w: pack %s invalid evidence kind id %q", ErrPackInvalid, id, ev.ID)
		}
		if _, dup := seenEvidence[evID]; dup {
			return fmt.Errorf("%w: pack %s duplicate evidence kind %q", ErrPackInvalid, id, evID)
		}
		seenEvidence[evID] = struct{}{}
		evidenceError := validateEvidenceCommand(pack, ev)
		if evidenceError != nil {
			return evidenceError
		}
	}
	if err := validateAntiPriorLinters(id, pack.Verification.AntiPriorLinters); err != nil {
		return err
	}
	switch strings.ToLower(strings.TrimSpace(pack.RedTeamPolicy.Mode)) {
	case "", RedTeamModeUnityMCPOnly, RedTeamModeLoopbackHTTP, RedTeamModeLoopbackHTTPAndBrowser, RedTeamModeMobileProbe:
	default:
		return fmt.Errorf("%w: pack %s invalid redTeamPolicy.mode %q", ErrPackInvalid, id, pack.RedTeamPolicy.Mode)
	}
	if len(pack.Guilds) == 0 {
		return fmt.Errorf("%w: pack %s must define at least one guild", ErrPackInvalid, id)
	}
	guildError := validatePackGuilds(id, pack.Guilds, seenEvidence)
	if guildError != nil {
		return guildError
	}
	if shadowed, _ := DetectPackScopeConflicts(pack); len(shadowed) > 0 {
		parts := make([]string, 0, len(shadowed))
		for _, c := range shadowed {
			parts = append(parts, fmt.Sprintf("guild %s allowedWriteGlob %q shadowed by protectedVerificationGlob %q", c.GuildID, c.AllowedGlob, c.ProtectedGlob))
		}
		return fmt.Errorf("%w: pack %s has %d shadowed write scope(s): %s", ErrPackScopeConflict, id, len(shadowed), strings.Join(parts, "; "))
	}
	return nil
}

func validateAntiPriorLinters(packID string, linters []AntiPriorLinterSpec) error {
	seen := make(map[string]struct{}, len(linters))
	for _, l := range linters {
		lid := strings.ToLower(strings.TrimSpace(l.ID))
		if lid == "" || !packSlugPattern.MatchString(lid) {
			return fmt.Errorf("%w: pack %s invalid antiPriorLinter id %q", ErrPackInvalid, packID, l.ID)
		}
		if _, dup := seen[lid]; dup {
			return fmt.Errorf("%w: pack %s duplicate antiPriorLinter id %q", ErrPackInvalid, packID, lid)
		}
		seen[lid] = struct{}{}
		hasPathGlobs := len(cleanStringSlice(l.ForbiddenPathGlobs)) > 0
		regexStr := strings.TrimSpace(l.ForbiddenRegex)
		if !hasPathGlobs && regexStr == "" {
			return fmt.Errorf("%w: pack %s antiPriorLinter %q must define forbiddenPathGlobs or forbiddenRegex", ErrPackInvalid, packID, lid)
		}
		if regexStr != "" {
			if _, err := regexp.Compile(regexStr); err != nil {
				return fmt.Errorf("%w: pack %s antiPriorLinter %q invalid forbiddenRegex %q: %v", ErrPackInvalid, packID, lid, regexStr, err)
			}
		}
	}
	return nil
}

// validatePackGuilds refuses unsafe scopes and requirements that cannot be met before review.
func validatePackGuilds(packID string, guilds []GuildSpec, declaredEvidence map[string]struct{}) error {
	seenGuilds := make(map[string]struct{}, len(guilds))
	for _, g := range guilds {
		gid := strings.ToLower(strings.TrimSpace(g.ID))
		if gid == "" {
			return fmt.Errorf("%w: pack %s guild missing id", ErrPackInvalid, packID)
		}
		if _, dup := seenGuilds[gid]; dup {
			return fmt.Errorf("%w: pack %s duplicate guild id %q", ErrPackInvalid, packID, gid)
		}
		seenGuilds[gid] = struct{}{}
		if g.DepartmentNo < 1 {
			return fmt.Errorf("%w: pack %s guild %s departmentNo must be >= 1 (got %d)", ErrPackInvalid, packID, gid, g.DepartmentNo)
		}
		if strings.TrimSpace(g.DisplayName) == "" {
			return fmt.Errorf("%w: pack %s guild %s missing displayName", ErrPackInvalid, packID, gid)
		}
		if len(g.AllowedWriteGlobs) == 0 {
			return fmt.Errorf("%w: pack %s guild %s must define allowedWriteGlobs", ErrPackInvalid, packID, gid)
		}
		for _, glob := range g.AllowedWriteGlobs {
			if isWildcardRootGlob(glob) {
				return fmt.Errorf("%w: pack %s guild %s glob %q", ErrPackWildcardWriteGlob, packID, gid, glob)
			}
		}
		for _, kind := range g.RequiredEvidenceKinds {
			kindID := strings.ToLower(strings.TrimSpace(kind))
			if kindID == RedTeamPoCEvidenceKindID {
				return fmt.Errorf("%w: pack %s guild %s: redteam_poc is produced only during Phase 5 exploit detection and cannot be required by a guild", ErrPackInvalid, packID, gid)
			}
			_, declared := declaredEvidence[kindID]
			if len(declaredEvidence) > 0 && !declared {
				return fmt.Errorf("%w: pack %s guild %s requires undeclared evidence kind %q", ErrPackInvalid, packID, gid, kind)
			}
			if !packSlugPattern.MatchString(kindID) {
				return fmt.Errorf("%w: pack %s guild %s invalid requiredEvidenceKind %q", ErrPackInvalid, packID, gid, kind)
			}
		}
	}
	return nil
}

func parsePackYAML(raw []byte, label string) (DomainPack, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return DomainPack{}, fmt.Errorf("%w: parse YAML %s: %v", ErrPackInvalid, label, err)
	}
	if err := rejectForbiddenYAMLKeys(&doc, label); err != nil {
		return DomainPack{}, err
	}
	var pack DomainPack
	if err := doc.Decode(&pack); err != nil {
		return DomainPack{}, fmt.Errorf("%w: decode YAML %s: %v", ErrPackInvalid, label, err)
	}
	return pack, nil
}

func rejectForbiddenYAMLKeys(node *yaml.Node, label string) error {
	if node == nil {
		return nil
	}
	if node.Kind == yaml.MappingNode {
		for i := 0; i+1 < len(node.Content); i += 2 {
			key := strings.TrimSpace(node.Content[i].Value)
			if strings.EqualFold(key, "allowProtectedVerificationWrite") || strings.EqualFold(key, "allow_protected_verification_write") {
				return fmt.Errorf("%w: %s contains forbidden guild-level key %q (per-session manual Owner grant only)", ErrPackProtectedWriteNotAllowed, label, key)
			}
			if err := rejectForbiddenYAMLKeys(node.Content[i+1], label); err != nil {
				return err
			}
		}
		return nil
	}
	for _, child := range node.Content {
		if err := rejectForbiddenYAMLKeys(child, label); err != nil {
			return err
		}
	}
	return nil
}

func resolveConfinedPacksDir(projectRoot string) (string, bool, error) {
	absRoot, err := filepath.Abs(projectRoot)
	if err != nil {
		return "", false, fmt.Errorf("resolve projectRoot %q: %w", projectRoot, err)
	}
	realRoot, err := filepath.EvalSymlinks(absRoot)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", false, nil
		}
		return "", false, fmt.Errorf("eval symlinks on projectRoot: %w", err)
	}
	packsDir := filepath.Join(absRoot, ".agents", "packs")
	info, err := os.Lstat(packsDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", false, nil
		}
		return "", false, fmt.Errorf("lstat %s: %w", packsDir, err)
	}
	realPacksDir, err := filepath.EvalSymlinks(packsDir)
	if err != nil {
		return "", false, fmt.Errorf("%w: %v", ErrPackPathEscape, err)
	}
	if !isWithinDirectory(realPacksDir, realRoot) {
		return "", false, fmt.Errorf("%w: %s resolves outside %s", ErrPackPathEscape, packsDir, realRoot)
	}
	if !info.IsDir() {
		realInfo, statErr := os.Stat(realPacksDir)
		if statErr != nil || !realInfo.IsDir() {
			return "", false, nil
		}
	}
	return realPacksDir, true, nil
}

func ensureFileStrictlyWithinDir(candidatePath, realDir string) (string, error) {
	realFile, err := filepath.EvalSymlinks(candidatePath)
	if err != nil {
		return "", fmt.Errorf("%w: %s: %v", ErrPackPathEscape, candidatePath, err)
	}
	if !isWithinDirectory(realFile, realDir) || strings.EqualFold(filepath.Clean(realFile), filepath.Clean(realDir)) {
		return "", fmt.Errorf("%w: %s resolves to %s outside %s", ErrPackPathEscape, candidatePath, realFile, realDir)
	}
	return realFile, nil
}

func isWithinDirectory(path, baseDir string) bool {
	rel, err := filepath.Rel(filepath.Clean(baseDir), filepath.Clean(path))
	if err != nil {
		return false
	}
	rel = filepath.ToSlash(rel)
	return rel != ".." && !strings.HasPrefix(rel, "../") && !filepath.IsAbs(rel)
}

func isWildcardRootGlob(raw string) bool {
	p := strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	for strings.HasPrefix(p, "./") {
		p = strings.TrimPrefix(p, "./")
	}
	p = strings.TrimSuffix(p, "/")
	switch p {
	case "", ".", "*", "**", "/":
		return true
	}
	return false
}

func isYAMLFile(name string) bool {
	ext := strings.ToLower(filepath.Ext(strings.TrimSpace(name)))
	return ext == ".yaml" || ext == ".yml"
}
