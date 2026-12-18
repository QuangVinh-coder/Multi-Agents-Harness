// Package modelcatalog normalizes the heterogeneous model-list surfaces
// exposed by supported agent CLIs.
package modelcatalog

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/agentbase"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
	"github.com/aoagents/agent-orchestrator/backend/pkg/agentcreds"
)

const (
	// Model-list commands may initialize provider registries or refresh remote
	// metadata before printing their catalog. Keep one consistent, bounded
	// allowance for every command-backed adapter.
	commandTimeout = 20 * time.Second

	// Give short-lived descendants time to release stdout/stderr after the
	// parent exits, while bounding the extra wait for a stuck output pipe.
	commandOutputWait = 5 * time.Second

	modelConfigReadLimit = 2 << 20
)

type commandSpec struct {
	args   []string
	parser func([]byte) ([]ports.AgentModelInfo, error)
	// env adds to the environment of the model command.
	env map[string]string
	// killTree stops the command's children too when it times out, for CLIs
	// whose launcher waits on the real binary.
	killTree bool
}

func (s commandSpec) command(ctx context.Context, binary, workingDir string, env map[string]string) *exec.Cmd {
	merged := make(map[string]string, len(env)+len(s.env))
	maps.Copy(merged, env)
	agentbase.ApplyEnvOverrides(merged, s.env, runtime.GOOS == "windows")
	cmd := modelCommand(ctx, binary, s.args, workingDir, merged)
	if s.killTree {
		aoprocess.ConfigureTreeCancellation(cmd)
	}
	return cmd
}

var ansiPattern = regexp.MustCompile(`\x1b\[[0-9;]*[[:alpha:]]`)

var commandSpecs = map[string]commandSpec{
	"agy": {args: []string{"models"}, parser: parseAgyModels},
}

// Accepts reports whether model may launch agentID. It rejects a model only
// when AO owns a complete static catalog that does not list it; dynamic
// catalogs and direct-entry agents defer validation to the agent at launch.
func Accepts(agentID, model string) bool {
	if strings.TrimSpace(model) == "" {
		return true
	}
	catalog := Base(agentID)
	if catalog.AllowCustom || len(catalog.Models) == 0 {
		return true
	}
	for _, item := range catalog.Models {
		if strings.EqualFold(item.ID, model) {
			return true
		}
	}
	return false
}

// Base returns the picker behavior AO can provide without executing a CLI.
func Base(agentID string) ports.AgentModelCatalog {
	now := time.Now().UTC()
	entryMode := customModelEntryMode(agentID)
	if hasDiscoverySource(agentID) {
		return ports.AgentModelCatalog{
			AgentID:          agentID,
			SelectionMode:    ports.ModelSelectionCatalog,
			Models:           []ports.AgentModelInfo{},
			CustomModelEntry: entryMode,
			AllowCustom:      entryMode == ports.CustomModelEntryDirect,
			Source:           "cli",
			FetchedAt:        now,
		}
	}
	return Manual(agentID)
}

// Manual returns the capability-aware fallback used when an adapter has no
// reliable catalog or discovery fails before AO has a successful cache.
func Manual(agentID string) ports.AgentModelCatalog {
	entryMode := customModelEntryMode(agentID)
	selectionMode := ports.ModelSelectionCatalog
	if entryMode == ports.CustomModelEntryDirect {
		selectionMode = ports.ModelSelectionText
	}
	return ports.AgentModelCatalog{
		AgentID:          agentID,
		SelectionMode:    selectionMode,
		Models:           []ports.AgentModelInfo{},
		CustomModelEntry: entryMode,
		AllowCustom:      entryMode == ports.CustomModelEntryDirect,
		Source:           "manual",
		FetchedAt:        time.Now().UTC(),
	}
}

// customModelEntryMode is stable adapter capability policy. Model names and
// availability remain agent-owned and are never listed here.
func customModelEntryMode(agentID string) ports.CustomModelEntryMode {
	switch agentID {
	case "claude-code", "codex":
		return ports.CustomModelEntryDirect
	default:
		return ports.CustomModelEntryNone
	}
}

// Discoverer implements the model-discovery port for production daemon wiring.
type Discoverer struct {
	CodexModels       CodexModelListFunc
	ACPOptions        map[string]ACPOptionListFunc
	ClaudeModels      ClaudeModelListFunc
	ClaudeFingerprint ClaudeFingerprintFunc
}

// CodexModelListFunc obtains Codex's account-scoped app-server catalog without
// opening a provider thread.
type CodexModelListFunc func(context.Context, ports.AgentModelDiscoveryRequest) ([]ports.ChatModel, error)

// ACPOptionListFunc obtains a harness's provider-owned model choices from the
// ACP configuration catalog advertised by session/new. It is keyed by harness
// id because each agent reaches that catalog through its own command line, and
// the value a session accepts is exactly the value the catalog advertised.
type ACPOptionListFunc func(context.Context, ports.AgentModelDiscoveryRequest) ([]ports.ChatConfigOption, error)

// ClaudeModelListFunc obtains the Claude model IDs the configured provider
// actually serves, in that provider's own ID format. It returns an error
// whenever the provider could not be asked; the service then retains its
// matching cached catalog instead of replacing it with guessed models.
type ClaudeModelListFunc func(context.Context, ports.AgentModelDiscoveryRequest) ([]ports.AgentModelInfo, error)

// ClaudeFingerprintFunc supplies account/provider identity that is not present
// in settings files, such as subscription credentials and apiProvider.
type ClaudeFingerprintFunc func(context.Context, ports.AgentModelDiscoveryRequest) string

// Discover uses the agent-owned model surface configured for this adapter.
func (d Discoverer) Discover(ctx context.Context, request ports.AgentModelDiscoveryRequest) (ports.AgentModelCatalog, error) {
	if request.AgentID == "claude-code" {
		return discoverClaudeCatalog(ctx, request, d.ClaudeModels)
	}
	if request.AgentID == "codex" {
		if _, _, _, ok := codexEndpoint(request.Env); ok {
			return discoverCodexEndpointCatalog(ctx, request)
		}
		return discoverCodexCatalog(ctx, request, d.CodexModels)
	}
	if list := d.ACPOptions[request.AgentID]; list != nil {
		return discoverACPOptionCatalog(ctx, request, list)
	}
	return discoverCommandCatalog(ctx, request.AgentID, request.Binary, request.WorkingDir, request.Env)
}

// discoverClaudeCatalog reports only provider-discovered models. Errors leave
// the shared service to retain the matching cached catalog or allow manual
// entry when no successful catalog has been saved yet.
func discoverClaudeCatalog(
	ctx context.Context,
	request ports.AgentModelDiscoveryRequest,
	list ClaudeModelListFunc,
) (ports.AgentModelCatalog, error) {
	base := Manual(request.AgentID)
	if list == nil {
		return base, errors.New("claude-code model discovery is unavailable")
	}
	models, err := list(ctx, request)
	if err != nil {
		return base, fmt.Errorf("claude-code model discovery: %w", err)
	}
	normalized := normalize(models)
	if len(normalized) == 0 {
		return base, errors.New("claude-code model discovery returned no models")
	}
	settings := agentcreds.ResolveClaudeSettings(ctx, request.WorkingDir, request.Env, agentcreds.ResolveOptions{})
	// An explicitly configured alias may accompany the provider's concrete
	// models; use the discovered catalog to resolve its display version.
	base.Models = LabelClaudeAliasVersions(applyClaudeConfiguredDefault(normalized, settings.Model), normalized)
	base.SelectionMode = ports.ModelSelectionCatalog
	base.Source = "provider"
	return base, nil
}

func applyClaudeConfiguredDefault(models []ports.AgentModelInfo, configured string) []ports.AgentModelInfo {
	if configured == "" {
		return models
	}
	matched := false
	for i := range models {
		models[i].IsDefault = strings.EqualFold(models[i].ID, configured)
		matched = matched || models[i].IsDefault
	}
	if !matched {
		// Preserve the user's explicit default, including custom aliases and
		// pinned snapshots. Its display version comes from the provider list.
		models = append(models, ports.AgentModelInfo{ID: configured, Label: configured, IsDefault: true})
	}
	return models
}

// applyConfiguredDefault marks the configured model as the catalog default. A
// catalog that already reports a default is left alone: the CLI's own answer
// is more authoritative than AO's reading of its config files. A configured
// model missing from the list is appended, because it is what the CLI will
// actually run.
func applyConfiguredDefault(models []ports.AgentModelInfo, configured string) []ports.AgentModelInfo {
	configured = strings.TrimSpace(configured)
	if configured == "" || !isConcreteModel(configured) {
		return models
	}
	for _, item := range models {
		if item.IsDefault && isConcreteModel(item.ID) {
			return models
		}
	}
	for i := range models {
		if strings.EqualFold(models[i].ID, configured) {
			models[i].IsDefault = true
			return models
		}
	}
	return append(models, ports.AgentModelInfo{ID: configured, Label: configured, IsDefault: true})
}

// isConcreteModel mirrors the renderer's rule: "default" is a placeholder, not
// a model the picker can resolve to a name.
func isConcreteModel(id string) bool {
	id = strings.TrimSpace(id)
	return id != "" && !strings.EqualFold(id, "default")
}

// CatalogFingerprint returns a stable fingerprint of the discovery inputs: the
// installed agent binary plus the configuration this adapter reads to build the
// catalog. Folding configuration in is what lets a settings edit invalidate a
// cached catalog, since the binary alone does not change when settings do.
func (d Discoverer) CatalogFingerprint(ctx context.Context, request ports.AgentModelDiscoveryRequest) string {
	fingerprint := CatalogFingerprint(ctx, request.AgentID, request.Binary, request.WorkingDir, request.Env)
	if request.AgentID != "claude-code" || d.ClaudeFingerprint == nil {
		return fingerprint
	}
	extra := d.ClaudeFingerprint(ctx, request)
	// Snapshots from before context aliases kept their window label ("opus[1m]"
	// read "Opus 5.5", a twin of the plain model) are replaced on the next read.
	hash := sha256.Sum256([]byte(fingerprint + "\x00" + extra + "\x00alias-context-v1"))
	return fmt.Sprintf("%x", hash[:8])
}

// Manual returns the manual-entry fallback catalog for an agent.
func (Discoverer) Manual(agentID string) ports.AgentModelCatalog { return Manual(agentID) }

// discoverCommandCatalog runs the agent's model-list command and normalizes its output.
func discoverCommandCatalog(ctx context.Context, agentID, binary, workingDir string, env map[string]string) (ports.AgentModelCatalog, error) {
	base := Base(agentID)
	spec, ok := commandSpecs[agentID]
	if !ok {
		return base, nil
	}
	if strings.TrimSpace(binary) == "" {
		return base, errors.New("agent binary is not installed")
	}
	runCtx, cancel := context.WithTimeout(ctx, commandTimeout)
	defer cancel()
	output, err := spec.command(runCtx, binary, workingDir, env).CombinedOutput()
	if err != nil {
		return base, modelDiscoveryError(runCtx, agentID, err, output)
	}
	models, err := spec.parser(output)
	if err != nil {
		return base, fmt.Errorf("%s model discovery: %w", agentID, err)
	}
	models = normalize(models)
	if len(models) == 0 {
		return base, fmt.Errorf("%s model discovery returned no models", agentID)
	}
	base.Models = models
	base.Source = "cli"
	base.FetchedAt = time.Now().UTC()
	return base, nil
}

func discoverCodexCatalog(ctx context.Context, request ports.AgentModelDiscoveryRequest, list CodexModelListFunc) (ports.AgentModelCatalog, error) {
	base := Base(request.AgentID)
	if list == nil {
		return base, errors.New("codex app-server model discovery is unavailable")
	}
	models, err := list(ctx, request)
	if err != nil {
		return base, fmt.Errorf("codex model discovery: %w", err)
	}
	normalized := make([]ports.AgentModelInfo, 0, len(models))
	for _, item := range models {
		id := strings.TrimSpace(item.ID)
		if id == "" {
			continue
		}
		label := strings.TrimSpace(item.DisplayName)
		if label == "" {
			label = id
		}
		provider := ""
		if prefix, _, ok := strings.Cut(id, "/"); ok {
			provider = prefix
		}
		normalized = append(normalized, ports.AgentModelInfo{
			ID: id, Label: label, Provider: provider, IsDefault: item.Default,
			Efforts: append([]string(nil), item.Efforts...), DefaultEffort: item.DefaultEffort,
			SupportsFast: item.FastTier != "",
			Inputs:       modelInputs(item.Inputs),
		})
	}
	if len(normalized) == 0 {
		return base, errors.New("codex model discovery returned no models")
	}
	base.Models = sortNewestFirst(normalize(normalized))
	base.Source = "cli"
	base.FetchedAt = time.Now().UTC()
	return base, nil
}

var modelVersionPattern = regexp.MustCompile(`\d+(?:\.\d+)*`)

// sortNewestFirst orders models by the first version number in their label
// (then ID), highest first, so the latest release leads the picker. Models
// sharing a version keep base-before-variant order ("Sol 6" before
// "Sol 6 Astra"); unversioned models sort last, alphabetically.
func sortNewestFirst(models []ports.AgentModelInfo) []ports.AgentModelInfo {
	versions := make(map[string][]int, len(models))
	for _, item := range models {
		versions[item.ID] = modelVersion(item)
	}
	sort.SliceStable(models, func(i, j int) bool {
		if cmp := compareVersions(versions[models[i].ID], versions[models[j].ID]); cmp != 0 {
			return cmp > 0
		}
		return strings.ToLower(models[i].Label) < strings.ToLower(models[j].Label)
	})
	return models
}

func modelVersion(item ports.AgentModelInfo) []int {
	for _, source := range []string{item.Label, item.ID} {
		match := modelVersionPattern.FindString(source)
		if match == "" {
			continue
		}
		parts := strings.Split(match, ".")
		version := make([]int, 0, len(parts))
		for _, part := range parts {
			n, err := strconv.Atoi(part)
			if err != nil {
				break
			}
			version = append(version, n)
		}
		return version
	}
	return nil
}

// compareVersions returns >0 when a is newer than b. Missing components count
// as zero, and any version outranks none.
func compareVersions(a, b []int) int {
	if len(a) == 0 || len(b) == 0 {
		return len(a) - len(b)
	}
	for index := 0; index < max(len(a), len(b)); index++ {
		var left, right int
		if index < len(a) {
			left = a[index]
		}
		if index < len(b) {
			right = b[index]
		}
		if left != right {
			return left - right
		}
	}
	return 0
}

func discoverACPOptionCatalog(
	ctx context.Context,
	request ports.AgentModelDiscoveryRequest,
	list ACPOptionListFunc,
) (ports.AgentModelCatalog, error) {
	base := Base(request.AgentID)
	options, err := list(ctx, request)
	if err != nil {
		return base, fmt.Errorf("%s ACP model discovery: %w", request.AgentID, err)
	}
	var models []ports.AgentModelInfo
	for _, option := range options {
		if option.Type != ports.ChatConfigOptionSelect ||
			(option.Category != "model" && option.ID != "model") {
			continue
		}
		for _, choice := range option.Choices {
			id := strings.TrimSpace(choice.Value)
			if id == "" {
				continue
			}
			label := strings.TrimSpace(choice.Name)
			if label == "" {
				label = id
			}
			provider := strings.TrimSpace(choice.Group)
			if provider == "" {
				if prefix, _, ok := strings.Cut(id, "/"); ok {
					provider = prefix
				}
			}
			models = append(models, ports.AgentModelInfo{
				ID: id, Label: label, Provider: provider,
				IsDefault: id == strings.TrimSpace(option.Current.Select),
			})
		}
	}
	models = normalizeModels(models, true)
	if len(models) == 0 {
		return base, fmt.Errorf("%s ACP model discovery returned no models", request.AgentID)
	}
	base.Models = models
	base.Source = "acp"
	base.FetchedAt = time.Now().UTC()
	return base, nil
}

func hasDiscoverySource(agentID string) bool {
	switch agentID {
	// Harnesses whose catalog comes from a daemon-injected surface rather than a
	// command spec: Codex's app-server and Claude's provider probe.
	case "claude-code", "codex":
		return true
	}
	_, hasCommand := commandSpecs[agentID]
	return hasCommand
}

func modelCommand(ctx context.Context, binary string, args []string, workingDir string, env map[string]string) *exec.Cmd {
	cmd := aoprocess.CommandContext(ctx, binary, args...) //nolint:gosec // binary is adapter-resolved, args are static
	cmd.WaitDelay = commandOutputWait
	if strings.TrimSpace(workingDir) != "" {
		cmd.Dir = workingDir
	}
	cmd.Env = mergedEnvironment(os.Environ(), env)
	return cmd
}

func mergedEnvironment(base []string, overrides map[string]string) []string {
	if len(overrides) == 0 {
		return base
	}
	keys := make([]string, 0, len(overrides))
	for key := range overrides {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	out := make([]string, 0, len(base)+len(keys))
	for _, item := range base {
		key, _, _ := strings.Cut(item, "=")
		if _, replaced := overrides[key]; !replaced {
			out = append(out, item)
		}
	}
	for _, key := range keys {
		out = append(out, key+"="+overrides[key])
	}
	return out
}

// modelDiscoveryPipeError keeps command diagnostics available through Unwrap
// while Error supplies the warning shown by model-picker API clients.
type modelDiscoveryPipeError struct {
	agentID string
	cause   error
}

func (e modelDiscoveryPipeError) Error() string {
	return fmt.Sprintf("Could not load %s models: a background process kept the agent's output open after the command exited. Retry model refresh; if it keeps failing, restart or update the agent CLI.", e.agentID)
}

func (e modelDiscoveryPipeError) Unwrap() error { return e.cause }

func modelDiscoveryError(runCtx context.Context, agentID string, commandErr error, output []byte) error {
	if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
		return fmt.Errorf("%s model discovery timed out after %s", agentID, commandTimeout)
	}
	if errors.Is(runCtx.Err(), context.Canceled) {
		return fmt.Errorf("%s model discovery canceled: %w", agentID, context.Canceled)
	}
	diagnostic := fmt.Errorf("%s model discovery: %w", agentID, commandErr)
	if detail := discoveryErrorDetail(output); detail != "" {
		diagnostic = fmt.Errorf("%w: %s", diagnostic, detail)
	}
	if errors.Is(commandErr, exec.ErrWaitDelay) {
		return modelDiscoveryPipeError{agentID: agentID, cause: diagnostic}
	}
	return diagnostic
}

// discoveryErrorDetailMax bounds how much command output a discovery error
// carries — enough to show the CLI's explanation without letting a chatty tool
// flood the error string or the logs.
const discoveryErrorDetailMax = 500

// discoveryErrorDetail returns a bounded, single-line, ANSI-stripped tail of a
// failed model command's combined output.
func discoveryErrorDetail(output []byte) string {
	plain := ansiPattern.ReplaceAllString(string(output), "")
	if line := thrownErrorLine(plain); line != "" {
		plain = line
	}
	cleaned := strings.Join(strings.Fields(plain), " ")
	if cleaned == "" {
		return ""
	}
	if runes := []rune(cleaned); len(runes) > discoveryErrorDetailMax {
		cleaned = "…" + string(runes[len(runes)-discoveryErrorDetailMax:])
	}
	return cleaned
}

// thrownErrorPattern is the line a crashed Node or Python CLI names its error on.
var thrownErrorPattern = regexp.MustCompile(`(?m)^\s*(?:Uncaught )?(?:[A-Z][A-Za-z]*)?(?:Error|Exception): .+$`)

// stackFramePattern is a line of a stack trace.
var stackFramePattern = regexp.MustCompile(`(?m)^\s+at \S`)

// thrownErrorLine is the last such line of output that ends on a stack trace,
// or "" when output is not a crash.
func thrownErrorLine(output string) string {
	if !stackFramePattern.MatchString(output) {
		return ""
	}
	matches := thrownErrorPattern.FindAllString(output, -1)
	if len(matches) == 0 {
		return ""
	}
	return strings.TrimSpace(matches[len(matches)-1])
}

// BinaryVersion returns a short non-sensitive executable-metadata fingerprint
// for cache invalidation. It deliberately does not start the agent: statting
// the resolved executable keeps cache validation fast and side-effect free.
func BinaryVersion(ctx context.Context, binary string) string {
	if ctx.Err() != nil || strings.TrimSpace(binary) == "" {
		return ""
	}
	resolved, err := exec.LookPath(binary)
	if err != nil {
		return ""
	}
	if evaluated, evalErr := filepath.EvalSymlinks(resolved); evalErr == nil {
		resolved = evaluated
	}
	info, err := os.Stat(resolved)
	if err != nil || !info.Mode().IsRegular() {
		return ""
	}
	hash := sha256.New()
	_, _ = hash.Write([]byte(resolved))
	_, _ = hash.Write([]byte{0})
	_, _ = hash.Write([]byte(strconv.FormatInt(info.Size(), 10)))
	_, _ = hash.Write([]byte{0})
	_, _ = hash.Write([]byte(strconv.FormatInt(info.ModTime().UnixNano(), 10)))
	return fmt.Sprintf("%x", hash.Sum(nil)[:8])
}

// CatalogFingerprint hashes every stable discovery input for an agent: the
// resolved executable plus the configuration and credentials its discovery
// reads. Only the digest is returned or persisted.
func CatalogFingerprint(ctx context.Context, agentID, binary, workingDir string, env map[string]string) string {
	binaryVersion := BinaryVersion(ctx, binary)
	config := discoveryConfigInputs(ctx, agentID, workingDir, env)
	if config == "" {
		return binaryVersion
	}
	hash := sha256.New()
	_, _ = hash.Write([]byte(binaryVersion))
	_, _ = hash.Write([]byte{0})
	_, _ = hash.Write([]byte(config))
	return fmt.Sprintf("%x", hash.Sum(nil)[:8])
}

// discoveryConfigInputs returns the configuration an agent's discovery consults,
// or "" when the catalog depends on the binary alone.
func discoveryConfigInputs(ctx context.Context, agentID, workingDir string, env map[string]string) string {
	if agentID == "claude-code" {
		return "config=" + claudeCodeDiscoveryFingerprint(ctx, workingDir, env)
	}
	if agentID == "codex" {
		if endpoint := codexEndpointFingerprint(env); endpoint != "" {
			return endpoint
		}
	}
	return ""
}

func claudeCodeDiscoveryFingerprint(ctx context.Context, workingDir string, env map[string]string) string {
	settings := agentcreds.ResolveClaudeSettings(ctx, workingDir, env, agentcreds.ResolveOptions{})
	hash := sha256.New()
	_, _ = hash.Write([]byte("model\x00" + settings.Model + "\x00"))
	keys := make([]string, 0, len(settings.Env))
	for key := range settings.Env {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		_, _ = hash.Write([]byte(key + "\x00" + settings.Env[key] + "\x00"))
	}
	if raw, err := readModelConfig(settings.Env["GOOGLE_APPLICATION_CREDENTIALS"]); err == nil {
		_, _ = hash.Write(raw)
	}
	return fmt.Sprintf("%x", hash.Sum(nil)[:8])
}

func readModelConfig(path string) ([]byte, error) {
	file, err := os.Open(path) //nolint:gosec // paths are fixed agent configuration locations
	if err != nil {
		return nil, err
	}
	defer func() { _ = file.Close() }()
	raw, err := io.ReadAll(io.LimitReader(file, modelConfigReadLimit+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > modelConfigReadLimit {
		return nil, fmt.Errorf("configuration exceeds %d bytes", modelConfigReadLimit)
	}
	return raw, nil
}

func parseAgyModels(output []byte) ([]ports.AgentModelInfo, error) {
	text := ansiPattern.ReplaceAllString(string(output), "")
	var models []ports.AgentModelInfo
	for _, rawLine := range strings.Split(text, "\n") {
		line := strings.TrimSpace(rawLine)
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		id := strings.Trim(fields[0], "`\"'[](),:")
		if !looksLikeModelID(id) || !strings.ContainsAny(id, "-./:_") {
			continue
		}
		label := strings.TrimSpace(strings.TrimPrefix(line, fields[0]))
		if label == "" {
			label = id
		}
		models = append(models, ports.AgentModelInfo{ID: id, Label: label})
	}
	return normalize(models), nil
}

func looksLikeModelID(value string) bool {
	value = strings.Trim(value, "`\"'[](),:")
	if value == "" {
		return false
	}
	for _, r := range value {
		switch {
		case r >= 'a' && r <= 'z':
		case r >= 'A' && r <= 'Z':
		case r >= '0' && r <= '9':
		case strings.ContainsRune("./:_-@+", r):
		default:
			return false
		}
	}
	switch strings.ToLower(value) {
	case "model", "models", "provider":
		return false
	default:
		return true
	}
}

func normalize(models []ports.AgentModelInfo) []ports.AgentModelInfo {
	return normalizeModels(models, true)
}

func normalizeModels(models []ports.AgentModelInfo, inferDefaults bool) []ports.AgentModelInfo {
	byID := make(map[string]ports.AgentModelInfo, len(models))
	for _, item := range models {
		item.ID = strings.TrimSpace(item.ID)
		if item.ID == "" {
			continue
		}
		if strings.TrimSpace(item.Label) == "" {
			item.Label = item.ID
		}
		if inferDefaults && strings.HasSuffix(strings.ToLower(item.Label), " (default)") {
			item.Label = strings.TrimSpace(item.Label[:len(item.Label)-len(" (default)")])
			item.IsDefault = true
		} else if inferDefaults && (strings.EqualFold(item.Label, "default") || strings.EqualFold(item.Label, "default (recommended)")) {
			item.Label = item.ID
			item.IsDefault = true
		}
		if previous, ok := byID[item.ID]; ok {
			if previous.Label == previous.ID && item.Label != item.ID {
				previous.Label = item.Label
			}
			if previous.Provider == "" {
				previous.Provider = item.Provider
			}
			if previous.ContextWindow == 0 {
				previous.ContextWindow = item.ContextWindow
			}
			if len(previous.Inputs) == 0 {
				previous.Inputs = item.Inputs
			}
			if len(previous.Efforts) == 0 {
				previous.Efforts = item.Efforts
			}
			previous.IsDefault = previous.IsDefault || item.IsDefault
			byID[item.ID] = previous
			continue
		}
		byID[item.ID] = item
	}
	out := make([]ports.AgentModelInfo, 0, len(byID))
	for _, item := range byID {
		out = append(out, item)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].IsDefault != out[j].IsDefault {
			return out[i].IsDefault
		}
		left, right := strings.ToLower(out[i].Label), strings.ToLower(out[j].Label)
		if left != right {
			return left < right
		}
		return out[i].ID < out[j].ID
	})
	return out
}
