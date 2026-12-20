package cli

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"strings"

	"github.com/spf13/cobra"
)

func newHarnessStudioContractCommand(ctx *commandContext) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "contract",
		Short: "Inspect Quality Contracts",
	}
	var (
		batchID    string
		sessionID  string
		contractID string
		jsonOut    bool
	)
	getCmd := &cobra.Command{
		Use:   "get <projectId>",
		Short: "Get locked Quality Contracts for a project",
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			pid := strings.TrimSpace(args[0])
			if pid == "" {
				return usageError{fmt.Errorf("usage: projectId is required")}
			}
			q := url.Values{}
			if strings.TrimSpace(batchID) != "" {
				q.Set("batchId", strings.TrimSpace(batchID))
			}
			if strings.TrimSpace(sessionID) != "" {
				q.Set("sessionId", strings.TrimSpace(sessionID))
			}
			if strings.TrimSpace(contractID) != "" {
				q.Set("contractId", strings.TrimSpace(contractID))
			}
			path := "projects/" + url.PathEscape(pid) + "/harness-contracts"
			if enc := q.Encode(); enc != "" {
				path += "?" + enc
			}
			var out map[string]any
			if err := ctx.getJSON(cmd.Context(), path, &out); err != nil {
				return err
			}
			if jsonOut {
				return writeJSON(ctx.deps.Out, out)
			}
			contracts, _ := out["contracts"].([]any)
			_, err := fmt.Fprintf(ctx.deps.Out, "%s: %d quality contract(s)\n", pid, len(contracts))
			return err
		},
	}
	getCmd.Flags().StringVar(&batchID, "batch-id", "", "Filter by batchId")
	getCmd.Flags().StringVar(&sessionID, "session-id", "", "Filter by sessionId")
	getCmd.Flags().StringVar(&contractID, "contract-id", "", "Filter by contractId")
	getCmd.Flags().BoolVar(&jsonOut, "json", false, "Output as JSON")
	cmd.AddCommand(getCmd)
	return cmd
}

func newHarnessStudioContractSubmitCommand(ctx *commandContext) *cobra.Command {
	var (
		runID            string
		qaRoundID        string
		expectedRevision string
		batchID          string
		file             string
		bodyStr          string
		jsonOut          bool
	)
	cmd := &cobra.Command{
		Use:   "contract-submit <sessionId>",
		Short: "Submit a Phase 2 Shift-Left Quality Contract as SPEC_QA",
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			sid := strings.TrimSpace(args[0])
			if sid == "" {
				return usageError{fmt.Errorf("usage: sessionId is required")}
			}
			payload, err := parseInlineOrFileStudioJSON(ctx.deps.In, bodyStr, file)
			if err != nil {
				return err
			}
			if strings.TrimSpace(runID) != "" {
				payload["runId"] = strings.TrimSpace(runID)
			}
			if strings.TrimSpace(qaRoundID) != "" {
				payload["qaRoundId"] = strings.TrimSpace(qaRoundID)
			}
			if strings.TrimSpace(expectedRevision) != "" {
				payload["expectedRevision"] = strings.TrimSpace(expectedRevision)
			}
			if strings.TrimSpace(batchID) != "" {
				payload["batchId"] = strings.TrimSpace(batchID)
			}
			var out map[string]any
			if err := ctx.postJSON(cmd.Context(), "sessions/"+url.PathEscape(sid)+"/harness-review/contract-submit", payload, &out); err != nil {
				return err
			}
			if jsonOut {
				return writeJSON(ctx.deps.Out, out)
			}
			_, err = fmt.Fprintf(ctx.deps.Out, "%s: quality contract locked\n", sid)
			return err
		},
	}
	cmd.Flags().StringVar(&runID, "run-id", "", "Active Harness runId")
	cmd.Flags().StringVar(&qaRoundID, "qa-round-id", "", "Active roundId")
	cmd.Flags().StringVar(&expectedRevision, "expected-revision", "", "Expected workspace revision")
	cmd.Flags().StringVar(&batchID, "batch-id", "", "Production batchId")
	cmd.Flags().StringVar(&file, "file", "", "Contract JSON file path, or - for stdin")
	cmd.Flags().StringVar(&bodyStr, "body", "", "Inline Contract JSON object (or - for stdin)")
	cmd.Flags().BoolVar(&jsonOut, "json", false, "Output as JSON")
	return cmd
}

func newHarnessStudioRedTeamSubmitCommand(ctx *commandContext) *cobra.Command {
	var (
		runID            string
		qaRoundID        string
		expectedRevision string
		status           string
		summary          string
		file             string
		bodyStr          string
		jsonOut          bool
	)
	cmd := &cobra.Command{
		Use:   "redteam-submit <sessionId>",
		Short: "Submit a Phase 5 Black-Box Hacker verdict (PoC findings) as RED_TEAM",
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			sid := strings.TrimSpace(args[0])
			if sid == "" {
				return usageError{fmt.Errorf("usage: sessionId is required")}
			}
			payload := map[string]any{}
			if strings.TrimSpace(bodyStr) != "" || strings.TrimSpace(file) != "" {
				var err error
				payload, err = parseInlineOrFileStudioJSON(ctx.deps.In, bodyStr, file)
				if err != nil {
					return err
				}
			}
			if strings.TrimSpace(runID) != "" {
				payload["runId"] = strings.TrimSpace(runID)
			}
			if strings.TrimSpace(qaRoundID) != "" {
				payload["qaRoundId"] = strings.TrimSpace(qaRoundID)
			}
			if strings.TrimSpace(expectedRevision) != "" {
				payload["expectedRevision"] = strings.TrimSpace(expectedRevision)
			}
			if strings.TrimSpace(status) != "" {
				payload["status"] = strings.TrimSpace(status)
			}
			if strings.TrimSpace(summary) != "" {
				payload["summary"] = strings.TrimSpace(summary)
			}
			if len(payload) == 0 {
				return usageError{fmt.Errorf("usage: provide --body/--file or --status and --summary")}
			}
			var out map[string]any
			if err := ctx.postJSON(cmd.Context(), "sessions/"+url.PathEscape(sid)+"/harness-review/redteam-submit", payload, &out); err != nil {
				return err
			}
			if jsonOut {
				return writeJSON(ctx.deps.Out, out)
			}
			_, err := fmt.Fprintf(ctx.deps.Out, "%s: red-team verdict submitted\n", sid)
			return err
		},
	}
	cmd.Flags().StringVar(&runID, "run-id", "", "Active Harness runId")
	cmd.Flags().StringVar(&qaRoundID, "qa-round-id", "", "Active roundId")
	cmd.Flags().StringVar(&expectedRevision, "expected-revision", "", "Expected workspace revision")
	cmd.Flags().StringVar(&status, "status", "", "REDTEAM_PASS or REDTEAM_FAIL")
	cmd.Flags().StringVar(&summary, "summary", "", "Verdict summary")
	cmd.Flags().StringVar(&file, "file", "", "Verdict JSON file path, or - for stdin")
	cmd.Flags().StringVar(&bodyStr, "body", "", "Inline Verdict JSON object (or - for stdin)")
	cmd.Flags().BoolVar(&jsonOut, "json", false, "Output as JSON")
	return cmd
}

func newHarnessStudioEvidenceCommand(ctx *commandContext) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "evidence",
		Short: "Register or list SHA-256-verified multimodal evidence artifacts",
	}
	var (
		kind             string
		filePath         string
		digest           string
		acID             string
		guildID          string
		runID            string
		roundID          string
		mimeType         string
		metricsRaw       string
		verifiedRevision string
		jsonReg          bool
	)
	regCmd := &cobra.Command{
		Use:   "register <sessionId>",
		Short: "Register an evidence artifact for a session",
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			sid := strings.TrimSpace(args[0])
			if sid == "" || strings.TrimSpace(kind) == "" || strings.TrimSpace(filePath) == "" {
				return usageError{fmt.Errorf("usage: sessionId, --kind, and --file-path are required")}
			}
			shaHex := strings.TrimSpace(digest)
			if shaHex == "" {
				if data, err := os.ReadFile(filePath); err == nil {
					sum := sha256.Sum256(data)
					shaHex = hex.EncodeToString(sum[:])
				}
			}
			body := map[string]any{
				"kind":     strings.TrimSpace(kind),
				"filePath": strings.TrimSpace(filePath),
			}
			if shaHex != "" {
				body["sha256"] = shaHex
			}
			if strings.TrimSpace(acID) != "" {
				body["acId"] = strings.TrimSpace(acID)
			}
			if strings.TrimSpace(guildID) != "" {
				body["guildId"] = strings.TrimSpace(guildID)
			}
			if strings.TrimSpace(runID) != "" {
				body["runId"] = strings.TrimSpace(runID)
			}
			if strings.TrimSpace(roundID) != "" {
				body["roundId"] = strings.TrimSpace(roundID)
			}
			if strings.TrimSpace(mimeType) != "" {
				body["mimeType"] = strings.TrimSpace(mimeType)
			}
			if strings.TrimSpace(verifiedRevision) != "" {
				body["verifiedRevision"] = strings.TrimSpace(verifiedRevision)
			}
			if strings.TrimSpace(metricsRaw) != "" {
				var metrics map[string]any
				if err := json.Unmarshal([]byte(metricsRaw), &metrics); err != nil {
					return usageError{fmt.Errorf("--metrics must be a JSON object: %w", err)}
				}
				body["metrics"] = metrics
			}
			var out struct {
				Artifact studioEvidenceArtifactCLI `json:"artifact"`
			}
			if err := ctx.postJSON(cmd.Context(), "sessions/"+url.PathEscape(sid)+"/harness-evidence", body, &out); err != nil {
				return err
			}
			if jsonReg {
				return writeJSON(ctx.deps.Out, out)
			}
			_, err := fmt.Fprintf(ctx.deps.Out, "%s: %s (%s sha256=%s)\n",
				out.Artifact.ID, out.Artifact.Kind, out.Artifact.FilePath, out.Artifact.SHA256)
			return err
		},
	}
	regCmd.Flags().StringVar(&kind, "kind", "", "Evidence kind (e.g. contact_sheet_6view, playmode_screenshot)")
	regCmd.Flags().StringVar(&filePath, "file-path", "", "Path to artifact file")
	regCmd.Flags().StringVar(&digest, "sha256", "", "Hex SHA-256 digest (computed from local file if omitted)")
	regCmd.Flags().StringVar(&acID, "ac-id", "", "Acceptance criterion id (e.g. AC-1)")
	regCmd.Flags().StringVar(&guildID, "guild-id", "", "Studio Guild id")
	regCmd.Flags().StringVar(&runID, "run-id", "", "Active Harness runId")
	regCmd.Flags().StringVar(&roundID, "round-id", "", "Review roundId")
	regCmd.Flags().StringVar(&mimeType, "mime-type", "", "Artifact MIME type")
	regCmd.Flags().StringVar(&metricsRaw, "metrics", "", "JSON object of verification metrics")
	regCmd.Flags().StringVar(&verifiedRevision, "verified-revision", "", "Verified Git/worktree revision")
	regCmd.Flags().BoolVar(&jsonReg, "json", false, "Output as JSON")

	var jsonLs bool
	lsCmd := &cobra.Command{
		Use:   "ls <sessionId>",
		Short: "List registered evidence artifacts for a session",
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			sid := strings.TrimSpace(args[0])
			if sid == "" {
				return usageError{fmt.Errorf("usage: sessionId is required")}
			}
			var out struct {
				Artifacts []studioEvidenceArtifactCLI `json:"artifacts"`
			}
			if err := ctx.getJSON(cmd.Context(), "sessions/"+url.PathEscape(sid)+"/harness-evidence", &out); err != nil {
				return err
			}
			if jsonLs {
				return writeJSON(ctx.deps.Out, out)
			}
			for _, a := range out.Artifacts {
				if _, err := fmt.Fprintf(ctx.deps.Out, "%s %s %s sha256=%s rev=%s\n",
					a.ID, a.Kind, a.FilePath, a.SHA256, a.VerifiedRevision); err != nil {
					return err
				}
			}
			return nil
		},
	}
	lsCmd.Flags().BoolVar(&jsonLs, "json", false, "Output as JSON")

	cmd.AddCommand(regCmd, lsCmd)
	return cmd
}

func newHarnessStudioLeasesCommand(ctx *commandContext) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "leases",
		Short: "Inspect active hardware and branch resource leases",
	}
	var jsonOut bool
	lsCmd := &cobra.Command{
		Use:   "ls <projectId>",
		Short: "List active resource leases for a project",
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			pid := strings.TrimSpace(args[0])
			if pid == "" {
				return usageError{fmt.Errorf("usage: projectId is required")}
			}
			var out struct {
				ProjectID string           `json:"projectId"`
				Leases    []studioLeaseCLI `json:"leases"`
			}
			if err := ctx.getJSON(cmd.Context(), "projects/"+url.PathEscape(pid)+"/harness-leases", &out); err != nil {
				return err
			}
			if jsonOut {
				return writeJSON(ctx.deps.Out, out)
			}
			for _, l := range out.Leases {
				if _, err := fmt.Fprintf(ctx.deps.Out, "%s holder=%s branch=%s expires=%s\n",
					l.ResourceKey, l.HolderSessionID, l.BranchName, l.ExpiresAt); err != nil {
					return err
				}
			}
			return nil
		},
	}
	lsCmd.Flags().BoolVar(&jsonOut, "json", false, "Output as JSON")
	cmd.AddCommand(lsCmd)
	return cmd
}

func newHarnessStudioExperienceCommand(ctx *commandContext) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "experience",
		Short: "Inspect or seed Guild Experience Memories",
	}
	var (
		limit  int
		jsonLs bool
	)
	lsCmd := &cobra.Command{
		Use:   "ls <projectId> [guildId]",
		Short: "List distilled Experience Memories for a project (and optional guildId)",
		Args:  usageArgs(cobra.RangeArgs(1, 2)),
		RunE: func(cmd *cobra.Command, args []string) error {
			pid := strings.TrimSpace(args[0])
			if pid == "" {
				return usageError{fmt.Errorf("usage: projectId is required")}
			}
			guildID := "all"
			if len(args) == 2 && strings.TrimSpace(args[1]) != "" {
				guildID = strings.TrimSpace(args[1])
			}
			path := "projects/" + url.PathEscape(pid) + "/harness-experience/" + url.PathEscape(guildID)
			if limit > 0 {
				path += fmt.Sprintf("?limit=%d", limit)
			}
			var out struct {
				ProjectID string                      `json:"projectId"`
				GuildID   string                      `json:"guildId"`
				Memories  []studioExperienceMemoryCLI `json:"memories"`
			}
			if err := ctx.getJSON(cmd.Context(), path, &out); err != nil {
				return err
			}
			if jsonLs {
				return writeJSON(ctx.deps.Out, out)
			}
			for _, m := range out.Memories {
				if _, err := fmt.Fprintf(ctx.deps.Out, "[%s/%s hits=%d] %s: %s\n",
					m.GuildID, m.Status, m.HitCount, m.DefectFingerprint, m.GuardrailRule); err != nil {
					return err
				}
			}
			return nil
		},
	}
	lsCmd.Flags().IntVar(&limit, "limit", 0, "Maximum memories to return")
	lsCmd.Flags().BoolVar(&jsonLs, "json", false, "Output as JSON")

	var (
		seedFile string
		jsonSeed bool
	)
	seedCmd := &cobra.Command{
		Use:   "seed <projectId>",
		Short: "Seed operational Experience Memories into a project (defaults to .harness/seed/operational_pitfalls_9.json)",
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			return ctx.seedStudioExperience(cmd.Context(), args[0], seedFile, jsonSeed)
		},
	}
	seedCmd.Flags().StringVar(&seedFile, "file", "", "Optional JSON seed file (defaults to .harness/seed/operational_pitfalls_9.json)")
	seedCmd.Flags().BoolVar(&jsonSeed, "json", false, "Output as JSON")

	cmd.AddCommand(lsCmd, seedCmd)
	return cmd
}

func (c *commandContext) seedStudioExperience(ctx context.Context, projectID, seedFile string, jsonOut bool) error {
	pid := strings.TrimSpace(projectID)
	if pid == "" {
		return usageError{fmt.Errorf("usage: projectId is required")}
	}
	body := map[string]any{}
	if strings.TrimSpace(seedFile) != "" {
		raw, err := readStudioJSONInput(c.deps.In, seedFile)
		if err != nil {
			return err
		}
		var list []studioExperienceMemoryCLI
		if err := json.Unmarshal(raw, &list); err == nil {
			body["memories"] = list
		} else {
			var wrapped struct {
				Memories []studioExperienceMemoryCLI `json:"memories"`
			}
			if wErr := json.Unmarshal(raw, &wrapped); wErr != nil {
				return usageError{fmt.Errorf("invalid seed JSON: %w", err)}
			}
			body["memories"] = wrapped.Memories
		}
	}
	var out struct {
		ProjectID   string                      `json:"projectId"`
		SeededCount int                         `json:"seededCount"`
		Memories    []studioExperienceMemoryCLI `json:"memories"`
	}
	if err := c.postJSON(ctx, "projects/"+url.PathEscape(pid)+"/harness-experience/seed", body, &out); err != nil {
		return err
	}
	if jsonOut {
		return writeJSON(c.deps.Out, out)
	}
	_, err := fmt.Fprintf(c.deps.Out, "%s: seeded %d experience memories\n", out.ProjectID, out.SeededCount)
	return err
}

func readStudioJSONInput(stdin io.Reader, path string) ([]byte, error) {
	p := strings.TrimSpace(path)
	if p == "-" {
		return io.ReadAll(stdin)
	}
	data, err := os.ReadFile(p)
	if err != nil {
		return nil, usageError{fmt.Errorf("read %s: %w", p, err)}
	}
	return data, nil
}

func parseInlineOrFileStudioJSON(stdin io.Reader, bodyStr, file string) (map[string]any, error) {
	var raw []byte
	var err error
	switch {
	case strings.TrimSpace(bodyStr) == "-":
		raw, err = io.ReadAll(stdin)
	case strings.TrimSpace(bodyStr) != "":
		raw = []byte(bodyStr)
	case strings.TrimSpace(file) != "":
		raw, err = readStudioJSONInput(stdin, file)
	default:
		return nil, usageError{fmt.Errorf("usage: specify --body or --file")}
	}
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, usageError{fmt.Errorf("invalid JSON object: %w", err)}
	}
	if out == nil {
		out = map[string]any{}
	}
	return out, nil
}
