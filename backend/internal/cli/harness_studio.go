package cli

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"github.com/spf13/cobra"
)

func newHarnessStudioCommand(ctx *commandContext) *cobra.Command {
	cmd := &cobra.Command{
		Use:     "harness-studio",
		Aliases: []string{"harness"},
		Short:   "Inspect and drive 12-Guild Studio policies, 6-Phase DAGs, Quality Contracts, evidence, and Red-Team verdicts",
	}
	cmd.AddCommand(
		newHarnessStudioPolicyCommand(ctx),
		newHarnessStudioGuildsCommand(ctx),
		newHarnessStudioDAGCommand(ctx),
		newHarnessStudioContractCommand(ctx),
		newHarnessStudioContractSubmitCommand(ctx),
		newHarnessStudioRedTeamSubmitCommand(ctx),
		newHarnessStudioEvidenceCommand(ctx),
		newHarnessStudioLeasesCommand(ctx),
		newHarnessStudioExperienceCommand(ctx),
	)
	return cmd
}

type studioProjectPolicyCLI struct {
	ProjectID           string   `json:"projectId"`
	AutonomyMode        string   `json:"autonomyMode"`
	WorkspaceMode       string   `json:"workspaceMode"`
	ProtectedBranches   []string `json:"protectedBranches"`
	VerificationProfile string   `json:"verificationProfile"`
	IgnoreGlobs         []string `json:"ignoreGlobs"`
	AutoPairSidecarExts []string `json:"autoPairSidecarExts"`
	ActiveProcessNames  []string `json:"activeProcessNames"`
	MaxRedteamRounds    int      `json:"maxRedteamRounds"`
	MaxRepairIterations int      `json:"maxRepairIterations"`
	UpdatedAt           string   `json:"updatedAt,omitempty"`
}

type studioGuildCLI struct {
	ScopeType             string   `json:"scopeType"`
	ScopeID               string   `json:"scopeId"`
	GuildID               string   `json:"guildId"`
	DepartmentNo          int      `json:"departmentNo"`
	DisplayName           string   `json:"displayName"`
	AllowedWriteGlobs     []string `json:"allowedWriteGlobs"`
	AllowedMCPServers     []string `json:"allowedMcpServers"`
	RequiredEvidenceKinds []string `json:"requiredEvidenceKinds"`
	DefaultMutexKeys      []string `json:"defaultMutexKeys"`
	AntiMockRules         []string `json:"antiMockRules"`
	Provider              string   `json:"provider"`
	Model                 string   `json:"model"`
	Effort                string   `json:"effort"`
}

type studioDAGSnapshotCLI struct {
	ProjectID        string   `json:"projectId"`
	BatchID          string   `json:"batchId"`
	CurrentPhase     int      `json:"currentPhase"`
	BatchRunStatus   string   `json:"batchRunStatus,omitempty"`
	QuarantinedNodes []string `json:"quarantinedNodes,omitempty"`
	BlockedNodes     []string `json:"blockedNodes,omitempty"`
	Nodes            []struct {
		ID                string   `json:"id"`
		PhaseNo           int      `json:"phaseNo"`
		PhaseKind         string   `json:"phaseKind"`
		GuildID           string   `json:"guildId"`
		Title             string   `json:"title"`
		Status            string   `json:"status"`
		AllowedFilesScope string   `json:"allowedFilesScope"`
		DependsOnNodeIDs  []string `json:"dependsOnNodeIds"`
	} `json:"nodes"`
	Leases []studioLeaseCLI `json:"leases"`
}

type studioDAGBatchRunCLI struct {
	BatchID            string   `json:"batchId"`
	ProjectID          string   `json:"projectId"`
	Status             string   `json:"status"`
	CurrentPhase       int      `json:"currentPhase"`
	CompletedPhase     int      `json:"completedPhase,omitempty"`
	TotalNodes         int      `json:"totalNodes"`
	DoneNodes          int      `json:"doneNodes"`
	QuarantinedNodes   int      `json:"quarantinedNodes"`
	BlockedNodes       int      `json:"blockedNodes"`
	DoneNodeIDs        []string `json:"doneNodeIds,omitempty"`
	QuarantinedNodeIDs []string `json:"quarantinedNodeIds,omitempty"`
	BlockedNodeIDs     []string `json:"blockedNodeIds,omitempty"`
	FinalRevision      string   `json:"finalRevision,omitempty"`
	Error              string   `json:"error,omitempty"`
}

type studioLeaseCLI struct {
	ResourceKey     string `json:"resourceKey"`
	ProjectID       string `json:"projectId"`
	HolderSessionID string `json:"holderSessionId"`
	HolderRunID     string `json:"holderRunId"`
	BranchName      string `json:"branchName"`
	ExpiresAt       string `json:"expiresAt"`
}

type studioEvidenceArtifactCLI struct {
	ID               string         `json:"id"`
	ProjectID        string         `json:"projectId"`
	SessionID        string         `json:"sessionId"`
	RunID            string         `json:"runId"`
	RoundID          string         `json:"roundId,omitempty"`
	ACID             string         `json:"acId,omitempty"`
	GuildID          string         `json:"guildId,omitempty"`
	Kind             string         `json:"kind"`
	FilePath         string         `json:"filePath"`
	SHA256           string         `json:"sha256"`
	MimeType         string         `json:"mimeType,omitempty"`
	Metrics          map[string]any `json:"metrics,omitempty"`
	VerifiedRevision string         `json:"verifiedRevision"`
	CreatedAt        string         `json:"createdAt,omitempty"`
}

type studioExperienceMemoryCLI struct {
	ID                string `json:"id"`
	ProjectID         string `json:"projectId,omitempty"`
	GuildID           string `json:"guildId"`
	DefectFingerprint string `json:"defectFingerprint"`
	Severity          string `json:"severity"`
	Symptom           string `json:"symptom"`
	RootCause         string `json:"rootCause"`
	GuardrailRule     string `json:"guardrailRule"`
	ReproCheck        string `json:"reproCheck,omitempty"`
	PromotedGateCmd   string `json:"promotedGateCmd,omitempty"`
	HitCount          int    `json:"hitCount,omitempty"`
	Status            string `json:"status"`
}

func newHarnessStudioPolicyCommand(ctx *commandContext) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "policy",
		Short: "Read or update a project's Studio autonomy & verification policy",
	}
	var jsonGet bool
	getCmd := &cobra.Command{
		Use:   "get <projectId>",
		Short: "Get Studio policy for a project",
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			pid := strings.TrimSpace(args[0])
			if pid == "" {
				return usageError{fmt.Errorf("usage: projectId is required")}
			}
			var out studioProjectPolicyCLI
			if err := ctx.getJSON(cmd.Context(), "projects/"+url.PathEscape(pid)+"/harness-policy", &out); err != nil {
				return err
			}
			if jsonGet {
				return writeJSON(ctx.deps.Out, out)
			}
			_, err := fmt.Fprintf(ctx.deps.Out, "%s: autonomy=%s workspace=%s profile=%s\n",
				out.ProjectID, out.AutonomyMode, out.WorkspaceMode, out.VerificationProfile)
			return err
		},
	}
	getCmd.Flags().BoolVar(&jsonGet, "json", false, "Output as JSON")

	var (
		autonomyMode        string
		workspaceMode       string
		verificationProfile string
		jsonSet             bool
	)
	setCmd := &cobra.Command{
		Use:   "set <projectId>",
		Short: "Update Studio policy for a project (Owner only)",
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			pid := strings.TrimSpace(args[0])
			if pid == "" {
				return usageError{fmt.Errorf("usage: projectId is required")}
			}
			body := map[string]any{}
			if strings.TrimSpace(autonomyMode) != "" {
				body["autonomyMode"] = strings.TrimSpace(autonomyMode)
			}
			if strings.TrimSpace(workspaceMode) != "" {
				body["workspaceMode"] = strings.TrimSpace(workspaceMode)
			}
			if strings.TrimSpace(verificationProfile) != "" {
				body["verificationProfile"] = strings.TrimSpace(verificationProfile)
			}
			if len(body) == 0 {
				return usageError{fmt.Errorf("usage: specify at least one of --autonomy-mode, --workspace-mode, or --verification-profile")}
			}
			var out studioProjectPolicyCLI
			if err := ctx.putJSON(cmd.Context(), "projects/"+url.PathEscape(pid)+"/harness-policy", body, &out); err != nil {
				return err
			}
			if jsonSet {
				return writeJSON(ctx.deps.Out, out)
			}
			_, err := fmt.Fprintf(ctx.deps.Out, "%s: autonomy=%s workspace=%s profile=%s\n",
				out.ProjectID, out.AutonomyMode, out.WorkspaceMode, out.VerificationProfile)
			return err
		},
	}
	setCmd.Flags().StringVar(&autonomyMode, "autonomy-mode", "", "MANUAL_GRANTS or ZERO_TOUCH_DEV_LEASE")
	setCmd.Flags().StringVar(&workspaceMode, "workspace-mode", "", "Stored value of older versions (WORKTREE or IN_PLACE_BRANCH_LEASE). It no longer decides where a task works: tasks work in the project folder")
	setCmd.Flags().StringVar(&verificationProfile, "verification-profile", "", "generic, web, go-daemon, or unity-3d-studio")
	setCmd.Flags().BoolVar(&jsonSet, "json", false, "Output as JSON")

	cmd.AddCommand(getCmd, setCmd)
	return cmd
}

func newHarnessStudioGuildsCommand(ctx *commandContext) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "guilds",
		Short: "Inspect the 12 Studio Guild configurations",
	}
	var jsonOut bool
	lsCmd := &cobra.Command{
		Use:   "ls <projectId>",
		Short: "List the 12 Studio Guild profiles for a project",
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			pid := strings.TrimSpace(args[0])
			if pid == "" {
				return usageError{fmt.Errorf("usage: projectId is required")}
			}
			var out struct {
				ProjectID string           `json:"projectId"`
				Guilds    []studioGuildCLI `json:"guilds"`
			}
			if err := ctx.getJSON(cmd.Context(), "projects/"+url.PathEscape(pid)+"/harness-guilds", &out); err != nil {
				return err
			}
			if jsonOut {
				return writeJSON(ctx.deps.Out, out)
			}
			for _, g := range out.Guilds {
				if _, err := fmt.Fprintf(ctx.deps.Out, "%02d %s (%s) provider=%s model=%s\n",
					g.DepartmentNo, g.GuildID, g.DisplayName, g.Provider, g.Model); err != nil {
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

func newHarnessStudioDAGCommand(ctx *commandContext) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "dag",
		Short: "Inspect or upsert 6-Phase Production DAGs",
	}
	var jsonGet bool
	getCmd := &cobra.Command{
		Use:   "get <projectId> [batchId]",
		Short: "Read the 6-Phase Production DAG for a project batch",
		Args:  usageArgs(cobra.RangeArgs(1, 2)),
		RunE: func(cmd *cobra.Command, args []string) error {
			pid := strings.TrimSpace(args[0])
			if pid == "" {
				return usageError{fmt.Errorf("usage: projectId is required")}
			}
			batchID := "latest"
			if len(args) == 2 && strings.TrimSpace(args[1]) != "" {
				batchID = strings.TrimSpace(args[1])
			}
			var out studioDAGSnapshotCLI
			if err := ctx.getJSON(cmd.Context(), "projects/"+url.PathEscape(pid)+"/harness-dag/"+url.PathEscape(batchID), &out); err != nil {
				return err
			}
			if jsonGet {
				return writeJSON(ctx.deps.Out, out)
			}
			_, err := fmt.Fprintf(ctx.deps.Out, "%s batch=%s phase=%d nodes=%d leases=%d\n",
				out.ProjectID, out.BatchID, out.CurrentPhase, len(out.Nodes), len(out.Leases))
			return err
		},
	}
	getCmd.Flags().BoolVar(&jsonGet, "json", false, "Output as JSON")

	var (
		file    string
		batchID string
		jsonUp  bool
	)
	upsertCmd := &cobra.Command{
		Use:   "upsert <projectId>",
		Short: "Upsert 6-Phase Production DAG nodes from a JSON file or stdin (-)",
		Args:  usageArgs(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			pid := strings.TrimSpace(args[0])
			if pid == "" || strings.TrimSpace(file) == "" {
				return usageError{fmt.Errorf("usage: projectId and --file are required")}
			}
			raw, err := readStudioJSONInput(ctx.deps.In, file)
			if err != nil {
				return err
			}
			var payload map[string]any
			if err := json.Unmarshal(raw, &payload); err != nil {
				return usageError{fmt.Errorf("invalid DAG JSON: %w", err)}
			}
			if strings.TrimSpace(batchID) != "" {
				payload["batchId"] = strings.TrimSpace(batchID)
			}
			var out studioDAGSnapshotCLI
			if err := ctx.postJSON(cmd.Context(), "projects/"+url.PathEscape(pid)+"/harness-dag", payload, &out); err != nil {
				return err
			}
			if jsonUp {
				return writeJSON(ctx.deps.Out, out)
			}
			_, err = fmt.Fprintf(ctx.deps.Out, "%s batch=%s nodes=%d\n", out.ProjectID, out.BatchID, len(out.Nodes))
			return err
		},
	}
	upsertCmd.Flags().StringVar(&file, "file", "", "JSON payload file path, or - for stdin")
	upsertCmd.Flags().StringVar(&batchID, "batch-id", "", "Optional batchId override")
	upsertCmd.Flags().BoolVar(&jsonUp, "json", false, "Output as JSON")

	var (
		runBrief         string
		runRootSessionID string
		runQuarantine    bool
		runNoQuarantine  bool
		runMaxParallel   int
		runLintCmd       string
		runTestCmd       string
		runWait          bool
		jsonRun          bool
	)
	runCmd := &cobra.Command{
		Use:   "run <projectId> [batchId]",
		Short: "Trigger a 6-Phase Studio Production DAG batch run",
		Args:  usageArgs(cobra.RangeArgs(1, 2)),
		RunE: func(cmd *cobra.Command, args []string) error {
			pid := strings.TrimSpace(args[0])
			if pid == "" {
				return usageError{fmt.Errorf("usage: projectId is required")}
			}
			if runQuarantine && runNoQuarantine {
				return usageError{fmt.Errorf("usage: cannot combine --quarantine-on-stuck and --no-quarantine-on-stuck")}
			}
			targetBatch := "latest"
			if len(args) == 2 && strings.TrimSpace(args[1]) != "" {
				targetBatch = strings.TrimSpace(args[1])
			}
			payload := map[string]any{}
			if strings.TrimSpace(runBrief) != "" {
				payload["brief"] = strings.TrimSpace(runBrief)
			}
			if strings.TrimSpace(runRootSessionID) != "" {
				payload["rootSessionId"] = strings.TrimSpace(runRootSessionID)
			}
			if runQuarantine {
				payload["quarantineOnStuck"] = true
			} else if runNoQuarantine {
				payload["quarantineOnStuck"] = false
			}
			if runMaxParallel > 0 {
				payload["maxParallel"] = runMaxParallel
			}
			if strings.TrimSpace(runLintCmd) != "" {
				payload["lintCmd"] = strings.TrimSpace(runLintCmd)
			}
			if strings.TrimSpace(runTestCmd) != "" {
				payload["testCmd"] = strings.TrimSpace(runTestCmd)
			}
			if runWait {
				payload["wait"] = true
			}
			var out studioDAGBatchRunCLI
			if err := ctx.postJSON(cmd.Context(), "projects/"+url.PathEscape(pid)+"/harness-dag/"+url.PathEscape(targetBatch)+"/run", payload, &out); err != nil {
				return err
			}
			if jsonRun {
				return writeJSON(ctx.deps.Out, out)
			}
			_, err := fmt.Fprintf(ctx.deps.Out, "%s batch=%s status=%s phase=%d done=%d quarantined=%d blocked=%d total=%d\n",
				out.ProjectID, out.BatchID, out.Status, out.CurrentPhase, out.DoneNodes, out.QuarantinedNodes, out.BlockedNodes, out.TotalNodes)
			return err
		},
	}
	runCmd.Flags().StringVar(&runBrief, "brief", "", "Optional production brief for Phase 2 Quality Contract")
	runCmd.Flags().StringVar(&runRootSessionID, "root-session-id", "", "Optional root orchestrator/session id")
	runCmd.Flags().BoolVar(&runQuarantine, "quarantine-on-stuck", false, "Quarantine and roll back stuck nodes instead of halting sibling nodes")
	runCmd.Flags().BoolVar(&runNoQuarantine, "no-quarantine-on-stuck", false, "Disable automatic stuck-node quarantine even under ZERO_TOUCH_DEV_LEASE")
	runCmd.Flags().IntVar(&runMaxParallel, "max-parallel", 0, "Optional maximum parallel Phase 3 Specialist nodes")
	runCmd.Flags().StringVar(&runLintCmd, "lint-cmd", "", "Optional lint command override")
	runCmd.Flags().StringVar(&runTestCmd, "test-cmd", "", "Optional test command override")
	runCmd.Flags().BoolVar(&runWait, "wait", false, "Wait for batch completion before returning")
	runCmd.Flags().BoolVar(&jsonRun, "json", false, "Output as JSON")

	var jsonStatus bool
	statusCmd := &cobra.Command{
		Use:   "status <projectId> [batchId]",
		Short: "Read the live or completed 6-Phase Studio Production DAG batch run status",
		Args:  usageArgs(cobra.RangeArgs(1, 2)),
		RunE: func(cmd *cobra.Command, args []string) error {
			pid := strings.TrimSpace(args[0])
			if pid == "" {
				return usageError{fmt.Errorf("usage: projectId is required")}
			}
			targetBatch := "latest"
			if len(args) == 2 && strings.TrimSpace(args[1]) != "" {
				targetBatch = strings.TrimSpace(args[1])
			}
			var out studioDAGBatchRunCLI
			if err := ctx.getJSON(cmd.Context(), "projects/"+url.PathEscape(pid)+"/harness-dag/"+url.PathEscape(targetBatch)+"/run", &out); err != nil {
				return err
			}
			if jsonStatus {
				return writeJSON(ctx.deps.Out, out)
			}
			_, err := fmt.Fprintf(ctx.deps.Out, "%s batch=%s status=%s phase=%d done=%d quarantined=%d blocked=%d total=%d\n",
				out.ProjectID, out.BatchID, out.Status, out.CurrentPhase, out.DoneNodes, out.QuarantinedNodes, out.BlockedNodes, out.TotalNodes)
			return err
		},
	}
	statusCmd.Flags().BoolVar(&jsonStatus, "json", false, "Output as JSON")

	cmd.AddCommand(getCmd, upsertCmd, runCmd, statusCmd)
	return cmd
}
