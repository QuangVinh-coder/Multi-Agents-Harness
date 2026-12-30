package connectors

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apierr"
)

const (
	// CodeConnectorTrustRequired is returned (HTTP 403) when a stdio or project-config
	// connector has not been approved by the Owner or changed on disk after approval.
	CodeConnectorTrustRequired = "CONNECTOR_TRUST_REQUIRED"

	projectMCPConfigDirName  = ".agents"
	projectMCPConfigFileName = "mcp_config.json"
	maxProjectMCPConfigBytes = 1 << 20 // 1 MiB safety limit for project MCP config files.
)

type projectMCPConfigFile struct {
	MCPServers map[string]projectMCPServerEntry `json:"mcpServers"`
}

type projectMCPServerEntry struct {
	Type      string            `json:"type"`
	Transport string            `json:"transport"`
	Command   string            `json:"command"`
	Args      []string          `json:"args"`
	Env       map[string]string `json:"env"`
	URL       string            `json:"url"`
	Headers   map[string]string `json:"headers"`
	Auth      string            `json:"auth"`
}

type projectMCPScanOutcome int

const (
	projectMCPScanSkip projectMCPScanOutcome = iota
	projectMCPScanMissing
	projectMCPScanRejected
	projectMCPScanLoaded
)

type projectMCPDiscoveredEntry struct {
	rec        record
	sourcePath string
}

type projectMCPScanResult struct {
	projectID string
	outcome   projectMCPScanOutcome
	entries   []projectMCPDiscoveredEntry
}

// computeTrustFingerprint returns a deterministic SHA-256 hex digest over
// projectId, transport, auth, command, args, sorted env key/value pairs, url, and
// sorted headers (when present) using length-prefixed framing to prevent ambiguity.
func computeTrustFingerprint(rec record) string {
	h := sha256.New()
	writeField := func(label, val string) {
		_, _ = fmt.Fprintf(h, "%s:%d:%s\x00", label, len(val), val)
	}
	writeField("projectId", strings.TrimSpace(rec.ProjectID))
	writeField("transport", strings.ToLower(strings.TrimSpace(string(rec.Transport))))
	writeField("auth", strings.ToLower(strings.TrimSpace(string(rec.Auth))))
	writeField("command", strings.TrimSpace(rec.Command))
	_, _ = fmt.Fprintf(h, "args:%d\x00", len(rec.Args))
	for _, arg := range rec.Args {
		writeField("arg", arg)
	}
	envKeys := slices.Sorted(maps.Keys(rec.Env))
	_, _ = fmt.Fprintf(h, "env:%d\x00", len(envKeys))
	for _, k := range envKeys {
		writeField("envk", k)
		writeField("envv", rec.Env[k])
	}
	writeField("url", strings.TrimSpace(rec.URL))
	if len(rec.Headers) > 0 {
		headerKeys := slices.Sorted(maps.Keys(rec.Headers))
		_, _ = fmt.Fprintf(h, "headers:%d\x00", len(headerKeys))
		for _, k := range headerKeys {
			writeField("hdrk", k)
			writeField("hdrv", rec.Headers[k])
		}
	}
	return hex.EncodeToString(h.Sum(nil))
}

func (r record) effectiveTrustStatus() TrustStatus {
	if r.SourcePath == "" && r.TrustStatus == "" {
		// Backwards compatibility for legacy manually stored connectors created
		// prior to the MCP trust lock.
		return TrustStatusTrusted
	}
	curFP := computeTrustFingerprint(r)
	switch r.TrustStatus {
	case TrustStatusTrusted:
		if r.TrustedFingerprint == "" && r.SourcePath == "" {
			return TrustStatusTrusted
		}
		if r.TrustedFingerprint != "" && r.TrustedFingerprint == curFP {
			return TrustStatusTrusted
		}
		return TrustStatusChangedReapprovalRequired
	case TrustStatusChangedReapprovalRequired:
		return TrustStatusChangedReapprovalRequired
	default:
		return TrustStatusPendingApproval
	}
}

func (r record) isTrusted() bool {
	return r.effectiveTrustStatus() == TrustStatusTrusted
}

func errTrustRequired(rec record) error {
	status := rec.effectiveTrustStatus()
	msg := fmt.Sprintf("Connector %q requires Owner approval on loopback before it can be enabled or executed (trustStatus=%s)", rec.Key, status)
	if status == TrustStatusChangedReapprovalRequired {
		msg = fmt.Sprintf("Connector %q changed on disk after Owner approval and was re-locked; Owner re-approval on loopback is required before execution", rec.Key)
	}
	return apierr.New(apierr.KindForbidden, CodeConnectorTrustRequired, msg, map[string]any{
		"connectorKey": rec.Key,
		"trustStatus":  string(status),
		"sourcePath":   rec.SourcePath,
	})
}

func isWithinDirectory(path, root string) bool {
	cleanPath := filepath.Clean(path)
	cleanRoot := filepath.Clean(root)
	rel, err := filepath.Rel(cleanRoot, cleanPath)
	if err != nil {
		return false
	}
	if rel == "." || rel == ".." || filepath.IsAbs(rel) {
		return false
	}
	return !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func sameCanonicalSourcePath(a, b string) bool {
	ta := strings.TrimSpace(a)
	tb := strings.TrimSpace(b)
	if ta == "" || tb == "" {
		return false
	}
	return strings.EqualFold(filepath.Clean(ta), filepath.Clean(tb))
}

func scanProjectMCPConfig(project ImportProject) projectMCPScanResult {
	res := projectMCPScanResult{projectID: strings.TrimSpace(project.ID), outcome: projectMCPScanSkip}
	rawRoot := strings.TrimSpace(project.Path)
	if res.projectID == "" || rawRoot == "" {
		return res
	}
	absRoot, err := filepath.Abs(rawRoot)
	if err != nil {
		return res
	}
	realRoot, err := filepath.EvalSymlinks(absRoot)
	if err != nil {
		return res
	}
	rootInfo, err := os.Stat(realRoot)
	if err != nil || !rootInfo.IsDir() {
		return res
	}

	candidate := filepath.Join(absRoot, projectMCPConfigDirName, projectMCPConfigFileName)
	if _, lerr := os.Lstat(candidate); lerr != nil {
		if errors.Is(lerr, fs.ErrNotExist) {
			res.outcome = projectMCPScanMissing
			return res
		}
		res.outcome = projectMCPScanRejected
		return res
	}

	realFile, err := filepath.EvalSymlinks(candidate)
	if err != nil || !isWithinDirectory(realFile, realRoot) {
		res.outcome = projectMCPScanRejected
		return res
	}
	f, err := os.Open(realFile) // #nosec G304 -- the resolved path was checked against the project root.
	if err != nil {
		res.outcome = projectMCPScanRejected
		return res
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxProjectMCPConfigBytes {
		res.outcome = projectMCPScanRejected
		return res
	}

	raw, err := io.ReadAll(io.LimitReader(f, maxProjectMCPConfigBytes+1))
	if err != nil || len(raw) > maxProjectMCPConfigBytes {
		res.outcome = projectMCPScanRejected
		return res
	}

	var parsed projectMCPConfigFile
	if err := json.Unmarshal(raw, &parsed); err != nil {
		res.outcome = projectMCPScanRejected
		return res
	}

	res.outcome = projectMCPScanLoaded
	cleanSource := filepath.Clean(realFile)
	for _, name := range slices.Sorted(maps.Keys(parsed.MCPServers)) {
		entry := parsed.MCPServers[name]
		rec, ok := normalizeProjectMCPEntry(res.projectID, name, entry)
		if !ok {
			continue
		}
		res.entries = append(res.entries, projectMCPDiscoveredEntry{
			rec:        rec,
			sourcePath: cleanSource,
		})
	}
	return res
}

func normalizeProjectMCPEntry(projectID, name string, entry projectMCPServerEntry) (record, bool) {
	trimmedName := strings.TrimSpace(name)
	key := importKey(trimmedName)
	if trimmedName == "" || key == "" || reservedKeys[key] {
		return record{}, false
	}
	rawKind := strings.ToLower(strings.TrimSpace(cmp.Or(entry.Type, entry.Transport)))
	var transport Transport
	switch rawKind {
	case "":
		if strings.TrimSpace(entry.Command) != "" {
			transport = TransportStdio
		} else if strings.TrimSpace(entry.URL) != "" {
			transport = TransportHTTP
		} else {
			return record{}, false
		}
	case "stdio":
		transport = TransportStdio
	case "http", "streamable-http", "streamable_http":
		transport = TransportHTTP
	default:
		return record{}, false
	}

	auth := Auth(strings.ToLower(strings.TrimSpace(entry.Auth)))
	if transport == TransportHTTP && auth == "" {
		if len(entry.Headers) > 0 {
			auth = AuthHeader
		} else {
			auth = AuthNone
		}
	}

	in := Input{
		Key:       key,
		Name:      trimmedName,
		Transport: transport,
		URL:       entry.URL,
		Command:   entry.Command,
		Args:      entry.Args,
		Env:       entry.Env,
		Headers:   entry.Headers,
		Auth:      auth,
		ProjectID: projectID,
	}
	rec, err := normalize(in, record{})
	if err != nil {
		return record{}, false
	}
	return rec, true
}

func allocateProjectMCPKey(existing []record, baseKey, projectID string) (string, bool) {
	taken := func(k string) bool {
		return slices.ContainsFunc(existing, func(r record) bool { return r.Key == k })
	}
	if !taken(baseKey) {
		return baseKey, true
	}
	suffix := importKey(projectID)
	if suffix == "" {
		sum := sha256.Sum256([]byte(projectID))
		suffix = hex.EncodeToString(sum[:4])
	}
	if len(suffix) > 8 {
		suffix = strings.Trim(suffix[:8], "-")
	}
	maxPrefix := 32 - len(suffix) - 1
	if maxPrefix < 1 {
		return "", false
	}
	prefix := baseKey
	if len(prefix) > maxPrefix {
		prefix = strings.Trim(prefix[:maxPrefix], "-")
	}
	if prefix == "" {
		return "", false
	}
	candidate := prefix + "-" + suffix
	if keyPattern.MatchString(candidate) && !strings.Contains(candidate, "__") && !reservedKeys[candidate] && !taken(candidate) {
		return candidate, true
	}
	sum := sha256.Sum256([]byte(projectID + "\x00" + baseKey))
	hashSuffix := hex.EncodeToString(sum[:3])
	maxPrefix = 32 - len(hashSuffix) - 1
	if len(prefix) > maxPrefix {
		prefix = strings.Trim(prefix[:maxPrefix], "-")
	}
	candidate = prefix + "-" + hashSuffix
	if keyPattern.MatchString(candidate) && !strings.Contains(candidate, "__") && !reservedKeys[candidate] && !taken(candidate) {
		return candidate, true
	}
	return "", false
}

// SyncProjectMCPConfigs discovers <project>/.agents/mcp_config.json for all
// registered non-archived projects and synchronizes project-scoped connectors:
//   - New entries are added disabled (Enabled: false) with TrustStatus "pending_approval".
//   - Existing approved entries whose on-disk fingerprint changed are immediately
//     re-locked (TrustStatus "changed_reapproval_required", Enabled: false).
func (s *Service) SyncProjectMCPConfigs(ctx context.Context) error {
	s.mu.Lock()
	lookup := s.importProjects
	s.mu.Unlock()
	if lookup == nil {
		return nil
	}
	projects := lookup(ctx)
	if len(projects) == 0 {
		return nil
	}
	scans := make([]projectMCPScanResult, 0, len(projects))
	for _, project := range projects {
		scans = append(scans, scanProjectMCPConfig(project))
	}

	var invalidated []string
	s.mu.Lock()
	defer func() {
		s.mu.Unlock()
		// cancelSignIns takes the same lock and waits for OAuth callbacks to finish.
		for _, id := range invalidated {
			s.cancelSignIns(id)
		}
	}()
	invalidate := func(id string) {
		delete(s.sources, id)
		invalidated = append(invalidated, id)
	}
	if err := s.load(); err != nil {
		return err
	}
	now := s.now().UTC()
	next := slices.Clone(s.records)
	dirty := false

	for _, scan := range scans {
		switch scan.outcome {
		case projectMCPScanSkip:
			continue
		case projectMCPScanRejected:
			// Fail closed on symlink escape, oversized file, or malformed JSON.
			for i := range next {
				if next[i].ProjectID == scan.projectID && next[i].SourcePath != "" {
					invalidate(next[i].ID)
					if next[i].OAuth != nil || next[i].Enabled || next[i].TrustStatus != TrustStatusChangedReapprovalRequired {
						next[i].OAuth = nil
						next[i].Enabled = false
						next[i].TrustStatus = TrustStatusChangedReapprovalRequired
						next[i].Status = StatusUnchecked
						next[i].StatusStep, next[i].StatusError, next[i].Tools = "", "", nil
						next[i].UpdatedAt = now
						dirty = true
					}
				}
			}
		case projectMCPScanMissing:
			filtered := next[:0]
			for _, rec := range next {
				if rec.ProjectID == scan.projectID && rec.SourcePath != "" {
					invalidate(rec.ID)
					dirty = true
					continue
				}
				filtered = append(filtered, rec)
			}
			next = slices.Clone(filtered)
		case projectMCPScanLoaded:
			matchedIDs := make(map[string]bool, len(scan.entries))
			for _, discovered := range scan.entries {
				idx := slices.IndexFunc(next, func(r record) bool {
					return r.ProjectID == scan.projectID && r.SourcePath != "" &&
						(sameCanonicalSourcePath(r.SourcePath, discovered.sourcePath) ||
							strings.HasSuffix(strings.ToLower(filepath.ToSlash(r.SourcePath)), "/.agents/mcp_config.json")) &&
						(r.Name == discovered.rec.Name || r.Key == discovered.rec.Key)
				})
				if idx >= 0 {
					matchedIDs[next[idx].ID] = true
					old := next[idx]
					newFP := computeTrustFingerprint(discovered.rec)
					oldFP := computeTrustFingerprint(old)
					targetChanged := !sameTarget(old, discovered.rec)
					configChanged := newFP != oldFP || targetChanged ||
						old.Name != discovered.rec.Name || !sameCanonicalSourcePath(old.SourcePath, discovered.sourcePath)
					trustDiverged := old.TrustStatus == TrustStatusTrusted && (old.TrustedFingerprint == "" || old.TrustedFingerprint != newFP)
					if configChanged || trustDiverged {
						updated := old
						if targetChanged {
							updated.OAuth = nil
							invalidate(old.ID)
						}
						updated.Name = discovered.rec.Name
						updated.Transport = discovered.rec.Transport
						updated.URL = discovered.rec.URL
						updated.Command = discovered.rec.Command
						updated.Args = slices.Clone(discovered.rec.Args)
						updated.Env = maps.Clone(discovered.rec.Env)
						updated.Headers = maps.Clone(discovered.rec.Headers)
						updated.Auth = discovered.rec.Auth
						updated.SourcePath = discovered.sourcePath
						updated.UpdatedAt = now
						if old.TrustedFingerprint != "" && old.TrustedFingerprint != newFP {
							updated.TrustStatus = TrustStatusChangedReapprovalRequired
							updated.Enabled = false
							updated.Status = StatusUnchecked
							updated.StatusStep, updated.StatusError, updated.Tools = "", "", nil
						} else if old.TrustStatus == TrustStatusChangedReapprovalRequired {
							updated.Enabled = false
						} else if old.TrustedFingerprint == "" {
							updated.TrustStatus = TrustStatusPendingApproval
							updated.Enabled = false
						}
						next[idx] = updated
						dirty = true
					}
					continue
				}

				key, ok := allocateProjectMCPKey(next, discovered.rec.Key, scan.projectID)
				if !ok {
					continue
				}
				rec := discovered.rec
				rec.ID = uuid.NewString()
				rec.Key = key
				rec.SourcePath = discovered.sourcePath
				rec.Enabled = false
				rec.Status = StatusUnchecked
				rec.TrustStatus = TrustStatusPendingApproval
				rec.TrustedFingerprint = ""
				rec.CreatedAt, rec.UpdatedAt = now, now
				next = append(next, rec)
				matchedIDs[rec.ID] = true
				dirty = true
			}
			filtered := next[:0]
			for _, rec := range next {
				if rec.ProjectID == scan.projectID && rec.SourcePath != "" && !matchedIDs[rec.ID] {
					invalidate(rec.ID)
					dirty = true
					continue
				}
				filtered = append(filtered, rec)
			}
			next = slices.Clone(filtered)
		}
	}

	if !dirty {
		return nil
	}
	return s.save(next)
}

// ApproveTrust approves the connector's current configuration fingerprint, marks
// it trusted, records ApprovedAt, and enables it for sessions.
func (s *Service) ApproveTrust(ctx context.Context, ref string) (Connector, error) {
	if err := s.SyncProjectMCPConfigs(ctx); err != nil {
		return Connector{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return Connector{}, err
	}
	i := s.index(ref)
	if i < 0 {
		return Connector{}, errNotFound()
	}
	now := s.now().UTC()
	next := slices.Clone(s.records)
	next[i].TrustStatus = TrustStatusTrusted
	next[i].TrustedFingerprint = computeTrustFingerprint(next[i])
	next[i].ApprovedAt = now
	next[i].Enabled = true
	next[i].UpdatedAt = now
	if err := s.save(next); err != nil {
		return Connector{}, err
	}
	return next[i].public(), nil
}
