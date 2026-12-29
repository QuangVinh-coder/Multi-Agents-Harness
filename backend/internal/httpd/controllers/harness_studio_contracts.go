package controllers

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func (c *HarnessStudioController) listProjectContracts(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-contracts")
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	contractID := strings.TrimSpace(r.URL.Query().Get("contractId"))
	batchID := strings.TrimSpace(r.URL.Query().Get("batchId"))
	sid := domain.SessionID(strings.TrimSpace(r.URL.Query().Get("sessionId")))

	if contractID != "" {
		qc, err := c.Store.GetHarnessQualityContract(r.Context(), contractID)
		if err != nil {
			writeHarnessStudioError(w, r, err)
			return
		}
		envelope.WriteJSON(w, http.StatusOK, ListHarnessQualityContractsResponse{
			ProjectID: pid,
			Contract:  &qc,
			Contracts: []store.HarnessQualityContract{qc},
		})
		return
	}

	contracts, err := c.Store.ListHarnessQualityContracts(r.Context(), pid)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	filtered := make([]store.HarnessQualityContract, 0, len(contracts))
	var sessionBoundContractID string
	if sid != "" {
		sessionBoundContractID = c.resolveSessionContractID(r.Context(), sid)
	}
	for _, qc := range contracts {
		if batchID != "" && qc.BatchID != batchID {
			continue
		}
		if sid != "" {
			if sessionBoundContractID != "" {
				if qc.ID != sessionBoundContractID {
					continue
				}
			} else if qc.RootSessionID != "" && qc.RootSessionID != sid {
				continue
			}
		}
		filtered = append(filtered, qc)
	}
	var latest *store.HarnessQualityContract
	if len(filtered) > 0 {
		first := filtered[0]
		latest = &first
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessQualityContractsResponse{
		ProjectID: pid,
		Contract:  latest,
		Contracts: filtered,
	})
}

func (c *HarnessStudioController) resolveSessionContractID(ctx context.Context, sid domain.SessionID) string {
	if c == nil || c.Store == nil || sid == "" {
		return ""
	}
	if grant, err := c.Store.GetHarnessGrant(ctx, sid); err == nil && strings.TrimSpace(grant.QualityContractID) != "" {
		return strings.TrimSpace(grant.QualityContractID)
	}
	if snap, err := c.Store.GetHarnessReviewSnapshot(ctx, sid); err == nil && strings.TrimSpace(snap.State.QualityContractID) != "" {
		return strings.TrimSpace(snap.State.QualityContractID)
	}
	return ""
}

// validatedContractCriteria checks ownership against the run's pack and the
// project's saved tasks. A session submission without a node uses the latest
// batch, while a project template stays independent of the current plan.
func (controller *HarnessStudioController) validatedContractCriteria(
	requestContext context.Context, projectID domain.ProjectID, sessionID domain.SessionID,
	batchID string, criteria []store.HarnessAcceptanceCriterion,
) (string, []store.HarnessAcceptanceCriterion, error) {
	policy, policyError := controller.Store.GetHarnessProjectPolicy(requestContext, projectID)
	if policyError != nil {
		return "", nil, policyError
	}
	batchID = strings.TrimSpace(batchID)
	if batchID == "" && sessionID != "" {
		node, nodeError := controller.Store.GetHarnessProductionDAGNodeBySession(requestContext, sessionID)
		if nodeError != nil && !errors.Is(nodeError, store.ErrHarnessDAGNodeNotFound) {
			return "", nil, nodeError
		}
		batchID = strings.TrimSpace(node.BatchID)
	}
	var nodes []store.HarnessProductionDAGNode
	if batchID != "" || sessionID != "" {
		snapshot, snapshotError := controller.Store.GetHarnessProductionDAGSnapshot(requestContext, projectID, batchID)
		if snapshotError != nil {
			return "", nil, snapshotError
		}
		nodes = snapshot.Nodes
		if batchID == "" {
			batchID = snapshot.BatchID
		}
	}
	var requestedPackID string
	runs, available := controller.Store.(interface {
		GetHarnessUnifiedRun(context.Context, string) (store.HarnessUnifiedRun, error)
	})
	if available && batchID != "" {
		run, readError := runs.GetHarnessUnifiedRun(requestContext, batchID)
		if readError != nil && !errors.Is(readError, store.ErrHarnessUnifiedRunNotFound) {
			return "", nil, readError
		}
		if run.ProjectID == projectID {
			requestedPackID = run.PackID
		}
	}
	projectRoot := controller.resolveEvidenceProjectPath(requestContext, projectID)
	scope := harnessloop.ResolveContractScope(projectRoot, policy, requestedPackID, nodes, batchID != "")
	normalized, validationError := scope.ValidateAcceptanceCriteria(criteria)
	return batchID, normalized, validationError
}

// upsertProjectContract stores a reusable project contract or one assigned to a batch.
func (c *HarnessStudioController) upsertProjectContract(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/projects/{projectId}/harness-contracts")
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	if !c.authorizeStudioMutation(w, r, pid) {
		return
	}
	var in UpsertHarnessQualityContractRequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	// WARNING: An upsert locks the contract immediately, so reject invalid criteria first.
	batchID, criteria, validationError := c.validatedContractCriteria(r.Context(), pid, "", in.BatchID, in.AcceptanceCriteria)
	if validationError != nil {
		writeHarnessStudioError(w, r, validationError)
		return
	}
	qc, err := c.Store.UpsertHarnessQualityContract(r.Context(), store.UpsertHarnessQualityContractInput{
		ID:                 strings.TrimSpace(in.ID),
		ProjectID:          pid,
		BatchID:            batchID,
		RootSessionID:      in.RootSessionID,
		NormalizedBrief:    strings.TrimSpace(in.NormalizedBrief),
		AcceptanceCriteria: criteria,
		Rubric:             in.Rubric,
		InterfaceContracts: in.InterfaceContracts,
		ArchitectProvider:  strings.TrimSpace(in.ArchitectProvider),
		ArchitectModel:     strings.TrimSpace(in.ArchitectModel),
	})
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, HarnessQualityContractResponse{
		ProjectID: pid,
		Contract:  &qc,
	})
}

func (c *HarnessStudioController) getSessionContract(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/sessions/{sessionId}/harness-contract")
		return
	}
	sid := sessionID(r)
	sess, found, err := c.Store.GetSession(r.Context(), sid)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	if !found {
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "SESSION_NOT_FOUND", "session not found", nil)
		return
	}
	if cid := c.resolveSessionContractID(r.Context(), sid); cid != "" {
		qc, qErr := c.Store.GetHarnessQualityContract(r.Context(), cid)
		if qErr == nil {
			envelope.WriteJSON(w, http.StatusOK, HarnessQualityContractResponse{ProjectID: sess.ProjectID, Contract: &qc})
			return
		}
	}
	if node, nErr := c.Store.GetHarnessProductionDAGNodeBySession(r.Context(), sid); nErr == nil && strings.TrimSpace(node.BatchID) != "" {
		if qc, qErr := c.Store.GetLatestHarnessQualityContractForBatch(r.Context(), sess.ProjectID, node.BatchID); qErr == nil {
			envelope.WriteJSON(w, http.StatusOK, HarnessQualityContractResponse{ProjectID: sess.ProjectID, Contract: &qc})
			return
		}
	}
	qc, qErr := c.Store.GetLatestHarnessQualityContractForProject(r.Context(), sess.ProjectID)
	if qErr != nil {
		writeHarnessStudioError(w, r, qErr)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, HarnessQualityContractResponse{ProjectID: sess.ProjectID, Contract: &qc})
}

// submitContract locks the Phase 2 QualityContract submitted by an authorized SPEC_QA
// reviewer after confirming the project folder has not changed since review began.
// WARNING: Compare the same project folder and exclusions the architect reviewed before saving a contract.
func (c *HarnessStudioController) submitContract(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/sessions/{sessionId}/harness-review/contract-submit")
		return
	}
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "SPEC_QA contract-submit is loopback-only", nil)
		return
	}
	var in SubmitHarnessContractRequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	sid := sessionID(r)
	who := access.CallerFrom(r.Context())
	if who.Kind == access.CallerSession {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_SPEC_QA_FORBIDDEN", "Worker/Orchestrator sessions cannot forge SPEC_QA Quality Contracts", nil)
		return
	}
	if who.Kind == access.CallerToken {
		if who.Grant == nil || who.Grant.Harness == nil || who.Grant.Harness.EffectiveRole() != access.HarnessRoleSpecQA {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_SPEC_QA_SCOPE_MISMATCH", "Contract submission requires a SPEC_QA scoped token bound to session, run, and revision", nil)
			return
		}
		if who.Grant.Harness.SessionID == "" || who.Grant.Harness.SessionID != string(sid) ||
			who.Grant.Harness.RunID == "" || strings.TrimSpace(in.RunID) == "" || who.Grant.Harness.RunID != strings.TrimSpace(in.RunID) ||
			who.Grant.Harness.Revision == "" || strings.TrimSpace(in.ExpectedRevision) == "" || who.Grant.Harness.Revision != strings.TrimSpace(in.ExpectedRevision) {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_SPEC_QA_SCOPE_MISMATCH", "SPEC_QA token scope does not match session, runId, or expectedRevision", nil)
			return
		}
	}

	sess, found, sErr := c.Store.GetSession(r.Context(), sid)
	if sErr != nil {
		writeHarnessStudioError(w, r, sErr)
		return
	}
	if !found {
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "SESSION_NOT_FOUND", "session not found", nil)
		return
	}

	if expRev := strings.TrimSpace(in.ExpectedRevision); expRev != "" && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
		pol, _ := c.Store.GetHarnessProjectPolicy(r.Context(), sess.ProjectID)
		reviewFolder := sess.Metadata.WorkspacePath
		projectFolder := c.resolveEvidenceProjectPath(r.Context(), sess.ProjectID)
		if projectFolder != "" {
			reviewFolder = projectFolder
		}
		exclusions := effectiveEvidenceIgnoreGlobs(reviewFolder, pol, projectFolder != "")
		_, drifted, revisionError := harnessloop.VerifyWorktreeRevisionWithOptions(r.Context(), reviewFolder, expRev, exclusions)
		if revisionError != nil {
			writeHarnessStudioError(w, r, revisionError)
			return
		}
		if drifted {
			envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_PRE_CONTRACT_WORKSPACE_MUTATED", harnessloop.ErrPreContractWorkspaceMutated.Error(), nil)
			return
		}
	}

	// WARNING: Keep the review open on refusal so its author can correct the same submission.
	batchID, criteria, validationError := c.validatedContractCriteria(r.Context(), sess.ProjectID, sid, in.BatchID, in.AcceptanceCriteria)
	if validationError != nil {
		writeHarnessStudioError(w, r, validationError)
		return
	}
	qc, err := c.Store.UpsertHarnessQualityContract(r.Context(), store.UpsertHarnessQualityContractInput{
		ID:                 strings.TrimSpace(in.ID),
		ProjectID:          sess.ProjectID,
		BatchID:            batchID,
		RootSessionID:      sid,
		NormalizedBrief:    strings.TrimSpace(in.NormalizedBrief),
		AcceptanceCriteria: criteria,
		Rubric:             in.Rubric,
		InterfaceContracts: in.InterfaceContracts,
		ArchitectProvider:  strings.TrimSpace(in.ArchitectProvider),
		ArchitectModel:     strings.TrimSpace(in.ArchitectModel),
	})
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	phase := store.HarnessDAGPhaseNoQualityContract
	qcID := qc.ID
	_, _ = c.Store.UpdateHarnessReviewStudioMetadata(r.Context(), sid, &phase, nil, &qcID)

	var reviewDTO *HarnessReviewSnapshotDTO
	if curSnap, snapErr := c.Store.GetHarnessReviewSnapshot(r.Context(), sid); snapErr == nil {
		runID := firstNonEmptyTrimmed(in.RunID, curSnap.State.ActiveRunID)
		if runID != "" && curSnap.State.ActiveRunID == runID && strings.EqualFold(curSnap.State.ActiveStage, store.HarnessStageSpecQA) {
			summary := firstNonEmptyTrimmed(in.Summary, fmt.Sprintf("Phase 2 Quality Contract %s locked (%d ACs)", qc.ID, len(qc.AcceptanceCriteria)))
			expRev := firstNonEmptyTrimmed(in.ExpectedRevision, curSnap.State.CurrentRevision)
			_, compErr := c.Store.CompleteHarnessRun(r.Context(), store.CompleteHarnessRunInput{
				SessionID:        sid,
				RunID:            runID,
				QARoundID:        strings.TrimSpace(in.QARoundID),
				ExpectedRevision: expRev,
				Status:           store.HarnessRoundStatusPass,
				Summary:          summary,
			})
			if compErr != nil {
				writeHarnessStudioError(w, r, compErr)
				return
			}
			if c.CleanupReviewerFn != nil {
				_ = c.CleanupReviewerFn(context.WithoutCancel(r.Context()), harnessloop.QARequest{
					SessionID:         sid,
					RunID:             runID,
					QARoundID:         strings.TrimSpace(in.QARoundID),
					Revision:          expRev,
					WorktreePath:      sess.Metadata.WorkspacePath,
					QualityContractID: qc.ID,
				})
			}
		}
		if updatedSnap, uErr := c.Store.GetHarnessReviewSnapshot(r.Context(), sid); uErr == nil {
			dto := toReviewSnapshotDTO(updatedSnap)
			reviewDTO = &dto
		}
	}

	envelope.WriteJSON(w, http.StatusOK, SubmitHarnessContractResponse{
		Contract: qc,
		Review:   reviewDTO,
	})
}

type rawSubmitRedTeamRequest struct {
	RunID             string                  `json:"runId"`
	QARoundID         string                  `json:"qaRoundId"`
	ExpectedRevision  string                  `json:"expectedRevision"`
	Status            string                  `json:"status"`
	Summary           string                  `json:"summary"`
	AttackSurfaceJSON string                  `json:"attackSurfaceJson"`
	Findings          []flexibleReviewFinding `json:"findings"`
}

func (c *HarnessStudioController) submitRedTeam(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/sessions/{sessionId}/harness-review/redteam-submit")
		return
	}
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Red-Team verdict submission is loopback-only", nil)
		return
	}
	var in rawSubmitRedTeamRequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	sid := sessionID(r)
	who := access.CallerFrom(r.Context())
	if who.Kind == access.CallerSession {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_REDTEAM_FORBIDDEN", "Worker/Orchestrator sessions cannot submit Red-Team verdicts", nil)
		return
	}
	if who.Kind == access.CallerToken {
		if who.Grant == nil || who.Grant.Harness == nil || who.Grant.Harness.EffectiveRole() != access.HarnessRoleRedTeam {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_REDTEAM_SCOPE_MISMATCH", "Red-Team submission requires a RED_TEAM scoped token bound to session, run, and revision", nil)
			return
		}
		if who.Grant.Harness.SessionID == "" || who.Grant.Harness.SessionID != string(sid) ||
			who.Grant.Harness.RunID == "" || strings.TrimSpace(in.RunID) == "" || who.Grant.Harness.RunID != strings.TrimSpace(in.RunID) ||
			who.Grant.Harness.Revision == "" || strings.TrimSpace(in.ExpectedRevision) == "" || who.Grant.Harness.Revision != strings.TrimSpace(in.ExpectedRevision) {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_REDTEAM_SCOPE_MISMATCH", "RED_TEAM token scope does not match session, runId, or expectedRevision", nil)
			return
		}
	}

	curSnap, snapErr := c.Store.GetHarnessReviewSnapshot(r.Context(), sid)
	if snapErr != nil {
		writeHarnessStudioError(w, r, snapErr)
		return
	}
	runID := firstNonEmptyTrimmed(in.RunID, curSnap.State.ActiveRunID)
	expectedRev := firstNonEmptyTrimmed(in.ExpectedRevision, curSnap.State.CurrentRevision)
	roundID := strings.TrimSpace(in.QARoundID)
	if runID == "" || expectedRev == "" {
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_STALE_RUN", store.ErrHarnessStaleRun.Error(), nil)
		return
	}

	rawFindings := make([]harnessloop.RedTeamRawFinding, 0, len(in.Findings))
	extraByIndex := make([]store.HarnessReviewFinding, 0, len(in.Findings))
	for _, rf := range in.Findings {
		sf := rf.toStoreFinding()
		extraByIndex = append(extraByIndex, sf)
		rawFindings = append(rawFindings, harnessloop.RedTeamRawFinding{
			ID:           sf.ID,
			GuildID:      sf.GuildID,
			Severity:     sf.Severity,
			Surface:      sf.File,
			Title:        sf.Title,
			Description:  sf.Description,
			Suggestion:   sf.Suggestion,
			AttackVector: sf.AttackVector,
			PoCSteps:     sf.PoCSteps,
		})
	}
	reproducible, _ := harnessloop.FilterReproducibleRedTeamPoCs(rawFindings, "")
	for i := range reproducible {
		for _, orig := range extraByIndex {
			if (orig.ID != "" && reproducible[i].ID == orig.ID) || (orig.AttackVector != "" && reproducible[i].AttackVector == orig.AttackVector) {
				if reproducible[i].Line == 0 {
					reproducible[i].Line = orig.Line
				}
				if reproducible[i].Tier == "" {
					reproducible[i].Tier = orig.Tier
				}
				if reproducible[i].ACID == "" {
					reproducible[i].ACID = orig.ACID
				}
				if len(reproducible[i].EvidenceArtifacts) == 0 && len(orig.EvidenceArtifacts) > 0 {
					reproducible[i].EvidenceArtifacts = orig.EvidenceArtifacts
				}
				break
			}
		}
	}

	rawStatus := strings.ToUpper(strings.TrimSpace(in.Status))
	roundStatus := store.HarnessRoundStatusPass
	switch rawStatus {
	case harnessloop.RedTeamStatusPass, store.HarnessRoundStatusPass, "QA_PASS":
		roundStatus = store.HarnessRoundStatusPass
	case harnessloop.RedTeamStatusFail, store.HarnessRoundStatusFail, "QA_FAIL":
		if len(reproducible) == 0 {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_REDTEAM_POC_REQUIRED",
				"REDTEAM_FAIL requires at least one reproducible PoC finding with non-empty attackVector and pocSteps", nil)
			return
		}
		roundStatus = store.HarnessRoundStatusRedTeamFail
	default:
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_REDTEAM_STATUS_INVALID",
			fmt.Sprintf("unsupported Red-Team status %q (use REDTEAM_PASS or REDTEAM_FAIL)", in.Status), nil)
		return
	}

	_, err := c.Store.CompleteHarnessRun(r.Context(), store.CompleteHarnessRunInput{
		SessionID:         sid,
		RunID:             runID,
		QARoundID:         roundID,
		ExpectedRevision:  expectedRev,
		Status:            roundStatus,
		Summary:           strings.TrimSpace(in.Summary),
		Findings:          reproducible,
		AttackSurfaceJSON: strings.TrimSpace(in.AttackSurfaceJSON),
	})
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}

	if c.CleanupReviewerFn != nil {
		var wt string
		if sess, found, _ := c.Store.GetSession(r.Context(), sid); found {
			wt = sess.Metadata.WorkspacePath
		}
		_ = c.CleanupReviewerFn(context.WithoutCancel(r.Context()), harnessloop.QARequest{
			SessionID:    sid,
			RunID:        runID,
			QARoundID:    roundID,
			Revision:     expectedRev,
			WorktreePath: wt,
		})
	}

	updatedSnap, err := c.Store.GetHarnessReviewSnapshot(r.Context(), sid)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	dto := toReviewSnapshotDTO(updatedSnap)
	if arts, aErr := c.Store.ListHarnessEvidenceArtifactsForSession(r.Context(), sid, ""); aErr == nil && len(arts) > 0 {
		dto.State.EvidenceArtifacts = arts
	}
	envelope.WriteJSON(w, http.StatusOK, dto)
}
