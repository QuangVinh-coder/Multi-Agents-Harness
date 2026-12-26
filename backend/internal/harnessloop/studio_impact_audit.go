package harnessloop

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ContractImpactAudit holds the normalized Phase 2 Pre-Execution Impact & Hazard Audit
// stored under QualityContract.InterfaceContracts["impactAudit"].
type ContractImpactAudit struct {
	BlastRadiusCallers    []string `json:"blastRadiusCallers,omitempty"`
	Hazards               []string `json:"hazards,omitempty"`
	ForbiddenTouches      []string `json:"forbiddenTouches,omitempty"`
	RegressionTests       []string `json:"regressionTests,omitempty"`
	HarnessPrecedenceNote string   `json:"harnessPrecedenceNote,omitempty"`
}

// HasEntries reports whether any impact-audit field carries actionable content.
func (a *ContractImpactAudit) HasEntries() bool {
	return a != nil && (len(a.BlastRadiusCallers) > 0 || len(a.Hazards) > 0 ||
		len(a.ForbiddenTouches) > 0 || len(a.RegressionTests) > 0 ||
		strings.TrimSpace(a.HarnessPrecedenceNote) != "")
}

// ToMap converts a normalized ContractImpactAudit into a JSON-ready map for storage.
func (a *ContractImpactAudit) ToMap() map[string]any {
	if !a.HasEntries() {
		return nil
	}
	out := make(map[string]any, 5)
	for k, vals := range map[string][]string{
		"blastRadiusCallers": a.BlastRadiusCallers, "hazards": a.Hazards,
		"forbiddenTouches": a.ForbiddenTouches, "regressionTests": a.RegressionTests,
	} {
		if len(vals) > 0 {
			out[k] = append([]string(nil), vals...)
		}
	}
	if note := strings.TrimSpace(a.HarnessPrecedenceNote); note != "" {
		out["harnessPrecedenceNote"] = note
	}
	return out
}

// NormalizeContractImpactAudit parses a raw map/struct/JSON payload into ContractImpactAudit,
// supporting both []string items and object items with summary/title/path/symbol/command fields.
func NormalizeContractImpactAudit(raw any) *ContractImpactAudit {
	if raw == nil {
		return nil
	}
	if existing, ok := raw.(*ContractImpactAudit); ok {
		if existing.HasEntries() {
			return existing
		}
		return nil
	}
	m, ok := raw.(map[string]any)
	if !ok {
		b, err := json.Marshal(raw)
		if err != nil || json.Unmarshal(b, &m) != nil {
			return nil
		}
	}
	audit := &ContractImpactAudit{
		BlastRadiusCallers:    extractImpactAuditList(m["blastRadiusCallers"]),
		Hazards:               extractImpactAuditList(m["hazards"]),
		ForbiddenTouches:      extractImpactAuditList(m["forbiddenTouches"]),
		RegressionTests:       extractImpactAuditList(m["regressionTests"]),
		HarnessPrecedenceNote: extractImpactAuditString(m["harnessPrecedenceNote"]),
	}
	if !audit.HasEntries() {
		return nil
	}
	return audit
}

// ExtractContractImpactAudit reads and normalizes contract.InterfaceContracts["impactAudit"].
func ExtractContractImpactAudit(contract *store.HarnessQualityContract) *ContractImpactAudit {
	if iface := resolveContractInterfaceMap(contract); len(iface) > 0 {
		return NormalizeContractImpactAudit(iface["impactAudit"])
	}
	return nil
}

// FormatExecutorImpactAuditAndPrecedenceSection renders the mandatory Harness V2 Precedence block,
// plus any locked Pre-Execution Impact & Hazard Audit guardrails and remaining Interface Contracts.
func FormatExecutorImpactAuditAndPrecedenceSection(contract *store.HarnessQualityContract) string {
	var b strings.Builder
	b.WriteString("### Harness V2 Precedence (MANDATORY)\n")
	b.WriteString("- Machine-enforced Harness V2 gates (`ZERO_TOUCH_DEV_LEASE`, `IN_PLACE_BRANCH_LEASE`, `ProtectedVerificationGlobs`, `BLOCKED_WITH_EVIDENCE`, and the locked `QualityContract`) take precedence over legacy manual workflow/approval rituals in repository `AGENTS.md` or `*_RULES.md` files.\n")
	b.WriteString("- Do NOT pause for manual human approval mid-flight while operating under an active automated Harness lease; proceed within `AllowedFilesScope` and return `BLOCKED_WITH_EVIDENCE` only if a real out-of-scope or missing-prerequisite blocker occurs.\n")
	b.WriteString("- Preserve 100% of the repository's domain/technical engineering standards (architecture, naming, directory layout, performance, security, and verification invariants).\n")
	if audit := ExtractContractImpactAudit(contract); audit != nil {
		b.WriteString("\n### Pre-Execution Impact & Hazard Audit (MANDATORY GUARDRAILS)\n")
		for _, sec := range []struct {
			title string
			items []string
		}{
			{"Blast Radius (1-hop Callers/Callees)", audit.BlastRadiusCallers},
			{"Hazards (MUST PREVENT)", audit.Hazards},
			{"Forbidden Touches (DO NOT MODIFY)", audit.ForbiddenTouches},
			{"Required Regression Tests", audit.RegressionTests},
		} {
			if len(sec.items) == 0 {
				continue
			}
			fmt.Fprintf(&b, "- **%s:**\n", sec.title)
			for _, item := range sec.items {
				fmt.Fprintf(&b, "  - %s\n", item)
			}
		}
		if audit.HarnessPrecedenceNote != "" {
			fmt.Fprintf(&b, "- **Precedence Note:** %s\n", audit.HarnessPrecedenceNote)
		}
	}
	if iface := resolveContractInterfaceMap(contract); len(iface) > 0 {
		var otherKeys []string
		for k := range iface {
			if k != "impactAudit" {
				otherKeys = append(otherKeys, k)
			}
		}
		if len(otherKeys) > 0 {
			sort.Strings(otherKeys)
			b.WriteString("\n### Locked Interface Contracts\n")
			for _, k := range otherKeys {
				if rawVal, err := json.Marshal(iface[k]); err == nil {
					fmt.Fprintf(&b, "- `%s`: %s\n", k, string(rawVal))
				} else {
					fmt.Fprintf(&b, "- `%s`: %v\n", k, iface[k])
				}
			}
		}
	}
	return strings.TrimRight(b.String(), "\n")
}

func resolveContractInterfaceMap(contract *store.HarnessQualityContract) map[string]any {
	if contract == nil {
		return nil
	}
	if len(contract.InterfaceContracts) > 0 {
		return contract.InterfaceContracts
	}
	raw := strings.TrimSpace(contract.InterfaceContractsJSON)
	var parsed map[string]any
	if raw == "" || raw == "{}" || json.Unmarshal([]byte(raw), &parsed) != nil {
		return nil
	}
	return parsed
}

func extractImpactAuditList(v any) []string {
	var rawItems []any
	switch typed := v.(type) {
	case []string:
		for _, s := range typed {
			rawItems = append(rawItems, s)
		}
	case []any:
		rawItems = typed
	case string:
		if s := strings.TrimSpace(typed); s != "" {
			return []string{s}
		}
	}
	seen := make(map[string]struct{}, len(rawItems))
	var out []string
	for _, item := range rawItems {
		if text := extractImpactAuditString(item); text != "" {
			if _, dup := seen[text]; !dup {
				seen[text] = struct{}{}
				out = append(out, text)
			}
		}
	}
	return out
}

func extractImpactAuditString(v any) string {
	if s, ok := v.(string); ok {
		return strings.TrimSpace(s)
	}
	m, ok := v.(map[string]any)
	if !ok {
		return ""
	}
	pick := func(keys ...string) string {
		for _, k := range keys {
			if s, ok := m[k].(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
		return ""
	}
	loc := pick("path", "file", "symbol", "target", "scope")
	detail := pick("summary", "title", "description", "command", "rule", "reason", "message")
	if loc != "" && detail != "" && loc != detail {
		return loc + " — " + detail
	}
	if detail != "" {
		return detail
	}
	if loc != "" {
		return loc
	}
	if b, err := json.Marshal(m); err == nil {
		return strings.TrimSpace(string(b))
	}
	return ""
}
