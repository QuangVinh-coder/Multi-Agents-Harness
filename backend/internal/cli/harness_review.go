package cli

import (
	"context"
	"fmt"
	"net/url"
	"strings"

	"github.com/spf13/cobra"
)

func newHarnessReviewCommand(ctx *commandContext) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "harness-review",
		Short: "Run or inspect structured Harness QA reviews for a session",
	}
	cmd.AddCommand(newHarnessReviewRunCommand(ctx))
	cmd.AddCommand(newHarnessReviewStatusCommand(ctx))
	return cmd
}

func newHarnessReviewRunCommand(ctx *commandContext) *cobra.Command {
	var jsonOut bool
	var scope string
	var ownerOL string
	var readOnly bool
	cmd := &cobra.Command{
		Use:   "run <sessionId>",
		Short: "Trigger lint/test and read-only QA review for a session",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			return ctx.runHarnessReview(cmd.Context(), args[0], scope, ownerOL, readOnly, jsonOut)
		},
	}
	cmd.Flags().BoolVar(&jsonOut, "json", false, "Output as JSON")
	cmd.Flags().StringVar(&scope, "scope", "", "AllowedFiles scope (or READ_ONLY for read-only audits)")
	cmd.Flags().StringVar(&ownerOL, "owner-ol", "", "Optional Owner OL ID (e.g. OL-2026-12-10-01)")
	cmd.Flags().BoolVar(&readOnly, "read-only", false, "Mark task as a READ_ONLY audit (no file edits)")
	return cmd
}

func newHarnessReviewStatusCommand(ctx *commandContext) *cobra.Command {
	var jsonOut bool
	cmd := &cobra.Command{
		Use:   "status <sessionId>",
		Short: "Read structured Harness QA status for a session",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			return ctx.getHarnessReviewStatus(cmd.Context(), args[0], jsonOut)
		},
	}
	cmd.Flags().BoolVar(&jsonOut, "json", false, "Output as JSON")
	return cmd
}

type harnessReviewSnapshotCLI struct {
	State struct {
		SessionID       string `json:"sessionId"`
		ReviewStatus    string `json:"reviewStatus"`
		ActiveStage     string `json:"activeStage"`
		CurrentRevision string `json:"currentRevision"`
		QAFailCount     int    `json:"qaFailCount"`
		NeedsYouReason  string `json:"needsYouReason"`
	} `json:"state"`
	Rounds []struct {
		Stage    string `json:"stage"`
		Status   string `json:"status"`
		Revision string `json:"revision"`
		Summary  string `json:"summary"`
	} `json:"rounds"`
}

func (c *commandContext) runHarnessReview(ctx context.Context, sessionID, scope, ownerOL string, readOnly, jsonOut bool) error {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return usageError{fmt.Errorf("usage: sessionId is required")}
	}
	body := map[string]any{}
	if strings.TrimSpace(scope) != "" {
		body["scope"] = strings.TrimSpace(scope)
	}
	if strings.TrimSpace(ownerOL) != "" {
		body["ownerOlId"] = strings.TrimSpace(ownerOL)
	}
	if readOnly {
		body["readOnly"] = true
	}
	var out harnessReviewSnapshotCLI
	if err := c.postJSON(ctx, "sessions/"+url.PathEscape(sid)+"/harness-review/run", body, &out); err != nil {
		return err
	}
	if jsonOut {
		return writeJSON(c.deps.Out, out)
	}
	_, err := fmt.Fprintf(c.deps.Out, "%s: %s (revision=%s)\n", sid, out.State.ReviewStatus, out.State.CurrentRevision)
	return err
}

func (c *commandContext) getHarnessReviewStatus(ctx context.Context, sessionID string, jsonOut bool) error {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return usageError{fmt.Errorf("usage: sessionId is required")}
	}
	var out harnessReviewSnapshotCLI
	if err := c.getJSON(ctx, "sessions/"+url.PathEscape(sid)+"/harness-review", &out); err != nil {
		return err
	}
	if jsonOut {
		return writeJSON(c.deps.Out, out)
	}
	_, err := fmt.Fprintf(c.deps.Out, "%s: %s (stage=%s, revision=%s, qaFailCount=%d)\n",
		sid, out.State.ReviewStatus, out.State.ActiveStage, out.State.CurrentRevision, out.State.QAFailCount)
	return err
}
