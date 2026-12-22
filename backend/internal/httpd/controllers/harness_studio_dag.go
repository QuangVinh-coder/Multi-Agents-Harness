package controllers

import (
	"context"
	stderrors "errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ErrHarnessBriefRequired is returned when starting a fresh standard or full-studio
// run that has neither existing DAG nodes nor a brief/Orchestrator prompt.
var ErrHarnessBriefRequired = stderrors.New("brief or existing DAG is required to start standard/full-studio run")

func (c *HarnessStudioController) getProjectDAGQuery(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-dag")
		return
	}
	c.serveProjectDAGSnapshot(w, r, studioProjectID(r), strings.TrimSpace(r.URL.Query().Get("batchId")))
}

func (c *HarnessStudioController) getProjectDAG(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-dag/{batchId}")
		return
	}
	c.serveProjectDAGSnapshot(w, r, studioProjectID(r), strings.TrimSpace(chi.URLParam(r, "batchId")))
}

func (c *HarnessStudioController) serveProjectDAGSnapshot(w http.ResponseWriter, r *http.Request, pid domain.ProjectID, batchID string) {
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	lookupBatch := strings.TrimSpace(batchID)
	if strings.EqualFold(lookupBatch, "latest") {
		lookupBatch = ""
	}
	snap, err := c.Store.GetHarnessProductionDAGSnapshot(r.Context(), pid, lookupBatch)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, c.buildDAGSnapshotDTO(r.Context(), pid, snap))
}

func (c *HarnessStudioController) upsertProjectDAG(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/projects/{projectId}/harness-dag")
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
	var in UpsertHarnessDAGRequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	batchID := strings.TrimSpace(in.BatchID)
	if batchID == "" || strings.EqualFold(batchID, "latest") {
		if existing, eErr := c.Store.GetHarnessProductionDAGSnapshot(r.Context(), pid, ""); eErr == nil && strings.TrimSpace(existing.BatchID) != "" {
			batchID = existing.BatchID
		} else {
			batchID = "studio-batch-" + uuid.NewString()[:8]
		}
	}
	var activePack *packs.DomainPack
	if pol, pErr := c.Store.GetHarnessProjectPolicy(r.Context(), pid); pErr == nil {
		projRoot := c.resolveEvidenceProjectPath(r.Context(), pid)
		if p, ok := harnessloop.ResolveActiveDomainPack(projRoot, pol, pol.PackID); ok {
			pCopy := p
			activePack = &pCopy
		}
	}
	inputs := make([]store.UpsertHarnessProductionDAGNodeInput, 0, len(in.Nodes))
	for idx, n := range in.Nodes {
		canonicalGuild, _, ok := harnessloop.ResolveGuildIDForPack(activePack, n.GuildID)
		if !ok {
			canonicalGuild, _, ok = harnessloop.ResolveCanonicalStudioGuildID(n.GuildID)
		}
		if !ok {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_UNKNOWN_STUDIO_GUILD",
				fmt.Sprintf("%s: %q", harnessloop.ErrUnknownStudioGuild.Error(), n.GuildID), nil)
			return
		}
		seqOrder := n.SeqOrder
		if seqOrder == 0 {
			seqOrder = idx + 1
		}
		inputs = append(inputs, store.UpsertHarnessProductionDAGNodeInput{
			ID:                 strings.TrimSpace(n.ID),
			BatchID:            batchID,
			ProjectID:          pid,
			SessionID:          n.SessionID,
			PhaseNo:            n.PhaseNo,
			PhaseKind:          strings.TrimSpace(n.PhaseKind),
			GuildID:            canonicalGuild,
			Title:              strings.TrimSpace(n.Title),
			TaskPrompt:         n.TaskPrompt,
			DependsOnNodeIDs:   n.DependsOnNodeIDs,
			AllowedFilesScope:  strings.TrimSpace(n.AllowedFilesScope),
			RequiredMutexKeys:  n.RequiredMutexKeys,
			Status:             strings.TrimSpace(n.Status),
			CheckpointRevision: strings.TrimSpace(n.CheckpointRevision),
			HandoffRevision:    strings.TrimSpace(n.HandoffRevision),
			HandoffPayload:     n.HandoffPayload,
			BlockReason:        strings.TrimSpace(n.BlockReason),
			SeqOrder:           seqOrder,
		})
	}
	snap, err := c.Store.UpsertHarnessProductionDAGNodes(r.Context(), pid, batchID, inputs)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, c.buildDAGSnapshotDTO(r.Context(), pid, snap))
}

func (c *HarnessStudioController) buildDAGSnapshotDTO(ctx context.Context, pid domain.ProjectID, snap store.HarnessProductionDAGSnapshot) HarnessProductionDAGSnapshotDTO {
	_, _ = c.Store.ReapExpiredHarnessResourceLeases(ctx, time.Now().UTC())
	leases, _ := c.Store.ListHarnessResourceLeases(ctx, pid)
	if leases == nil {
		leases = []store.HarnessResourceLease{}
	}
	nodes := snap.Nodes
	if nodes == nil {
		nodes = []store.HarnessProductionDAGNode{}
	}
	hasLockedContract := false
	if strings.TrimSpace(snap.BatchID) != "" {
		if _, err := c.Store.GetLatestHarnessQualityContractForBatch(ctx, pid, snap.BatchID); err == nil {
			hasLockedContract = true
		}
	}
	if !hasLockedContract {
		if _, err := c.Store.GetLatestHarnessQualityContractForProject(ctx, pid); err == nil {
			hasLockedContract = true
		}
	}
	currentPhase := harnessloop.DeriveStudioDAGCurrentPhase(nodes, hasLockedContract)
	_, quarantinedIDs, blockedIDs, _, _, derivedStatus := summarizeStudioDAGNodesDTO(nodes)

	var (
		batchRunDTO    *HarnessStudioDAGBatchRunDTO
		batchRunStatus string
	)
	if c.DAGRunner != nil && strings.TrimSpace(snap.BatchID) != "" {
		if runState, ok, err := c.DAGRunner.GetBatchRunState(ctx, pid, snap.BatchID); err == nil && ok {
			dto := toStudioDAGBatchRunDTO(runState)
			batchRunDTO = &dto
			batchRunStatus = dto.Status
			if dto.Status == harnessloop.StudioDAGBatchStatusRunning && dto.CurrentPhase > currentPhase {
				currentPhase = dto.CurrentPhase
			}
			if len(quarantinedIDs) == 0 && len(runState.QuarantinedNodes) > 0 {
				quarantinedIDs = runState.QuarantinedNodes
			}
			if len(blockedIDs) == 0 && len(runState.BlockedNodes) > 0 {
				blockedIDs = runState.BlockedNodes
			}
		}
	}
	if batchRunStatus == "" && len(nodes) > 0 {
		batchRunStatus = derivedStatus
	}

	return HarnessProductionDAGSnapshotDTO{
		ProjectID:        pid,
		BatchID:          snap.BatchID,
		CurrentPhase:     currentPhase,
		BatchRunStatus:   batchRunStatus,
		QuarantinedNodes: quarantinedIDs,
		BlockedNodes:     blockedIDs,
		BatchRun:         batchRunDTO,
		Nodes:            nodes,
		Leases:           leases,
	}
}

func (c *HarnessStudioController) runProjectDAG(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.DAGRunner == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/projects/{projectId}/harness-dag/{batchId}/run")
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

	var in RunHarnessStudioDAGRequest
	if r.Body != nil {
		if err := decodeJSON(r, &in); err != nil && !stderrors.Is(err, io.EOF) {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
			return
		}
	}
	if in.MaxParallel < 0 {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_STUDIO_INVALID", "maxParallel must be non-negative", nil)
		return
	}

	batchParam := strings.TrimSpace(chi.URLParam(r, "batchId"))
	state, err := c.DAGRunner.StartBatchRun(context.WithoutCancel(r.Context()), RunHarnessStudioDAGInput{
		ProjectID:         pid,
		BatchID:           batchParam,
		Brief:             strings.TrimSpace(in.Brief),
		RootSessionID:     in.RootSessionID,
		PackID:            strings.TrimSpace(in.PackID),
		Preset:            strings.ToLower(strings.TrimSpace(in.Preset)),
		RunMode:           strings.ToLower(strings.TrimSpace(in.RunMode)),
		QuarantineOnStuck: in.QuarantineOnStuck,
		MaxParallel:       in.MaxParallel,
		LintCmd:           strings.TrimSpace(in.LintCmd),
		TestCmd:           strings.TrimSpace(in.TestCmd),
	})
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	if in.Wait {
		waited, waitErr := c.DAGRunner.WaitBatchRun(r.Context(), state.BatchID)
		if waitErr != nil {
			writeHarnessStudioError(w, r, waitErr)
			return
		}
		envelope.WriteJSON(w, http.StatusOK, toStudioDAGBatchRunDTO(waited))
		return
	}
	envelope.WriteJSON(w, http.StatusAccepted, toStudioDAGBatchRunDTO(state))
}

func (c *HarnessStudioController) getProjectDAGRun(w http.ResponseWriter, r *http.Request) {
	if c == nil || (c.Store == nil && c.DAGRunner == nil) {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-dag/{batchId}/run")
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	rawBatch := strings.TrimSpace(chi.URLParam(r, "batchId"))
	lookupBatch := rawBatch
	if strings.EqualFold(lookupBatch, "latest") {
		lookupBatch = ""
	}
	if c.DAGRunner != nil {
		// Query DAGRunner with the requested batchId ("latest" or explicit batchId) first so
		// Unified Runs with 0 DAG nodes (e.g. Quick runs or Phase 1/2 pauses/failures) are
		// returned cleanly instead of falling through to 404 or stale DAG snapshots.
		if state, ok, err := c.DAGRunner.GetBatchRunState(r.Context(), pid, rawBatch); err != nil {
			writeHarnessStudioError(w, r, err)
			return
		} else if ok {
			envelope.WriteJSON(w, http.StatusOK, toStudioDAGBatchRunDTO(state))
			return
		}
	}
	resolvedBatch := lookupBatch
	if c.Store != nil && resolvedBatch == "" {
		if snap, sErr := c.Store.GetHarnessProductionDAGSnapshot(r.Context(), pid, ""); sErr == nil && strings.TrimSpace(snap.BatchID) != "" {
			resolvedBatch = snap.BatchID
		}
	}
	if c.DAGRunner != nil && resolvedBatch != "" && !strings.EqualFold(resolvedBatch, rawBatch) {
		if state, ok, err := c.DAGRunner.GetBatchRunState(r.Context(), pid, resolvedBatch); err != nil {
			writeHarnessStudioError(w, r, err)
			return
		} else if ok {
			envelope.WriteJSON(w, http.StatusOK, toStudioDAGBatchRunDTO(state))
			return
		}
	}
	if c.Store == nil {
		writeHarnessStudioError(w, r, harnessloop.ErrStudioDAGBatchNotFound)
		return
	}
	if unifiedStore, ok := c.Store.(interface {
		GetHarnessUnifiedRun(ctx context.Context, batchID string) (store.HarnessUnifiedRun, error)
		ListHarnessUnifiedRuns(ctx context.Context, projectID domain.ProjectID, limit int) ([]store.HarnessUnifiedRun, error)
	}); ok {
		var uRun *store.HarnessUnifiedRun
		if lookupBatch == "" {
			if runs, rErr := unifiedStore.ListHarnessUnifiedRuns(r.Context(), pid, 1); rErr == nil && len(runs) > 0 {
				rCopy := runs[0]
				uRun = &rCopy
			}
		} else if foundRun, rErr := unifiedStore.GetHarnessUnifiedRun(r.Context(), lookupBatch); rErr == nil && (foundRun.ProjectID == "" || foundRun.ProjectID == pid) {
			rCopy := foundRun
			uRun = &rCopy
		}
		if uRun != nil {
			snap, _ := c.Store.GetHarnessProductionDAGSnapshot(r.Context(), pid, uRun.BatchID)
			doneIDs, quarantinedIDs, blockedIDs, runningIDs, pendingIDs, _ := summarizeStudioDAGNodesDTO(snap.Nodes)
			startedAt := uRun.StartedAt.UTC()
			var startedPtr *time.Time
			if !startedAt.IsZero() {
				startedPtr = &startedAt
			}
			updatedAt := uRun.UpdatedAt.UTC()
			if updatedAt.IsZero() {
				updatedAt = time.Now().UTC().Truncate(time.Millisecond)
			}
			envelope.WriteJSON(w, http.StatusOK, HarnessStudioDAGBatchRunDTO{
				BatchID:            uRun.BatchID,
				ProjectID:          uRun.ProjectID,
				Status:             uRun.Status,
				CurrentPhase:       uRun.CurrentPhase,
				CompletedPhase:     uRun.CompletedPhase,
				TotalNodes:         len(snap.Nodes),
				DoneNodes:          len(doneIDs),
				QuarantinedNodes:   len(quarantinedIDs),
				BlockedNodes:       len(blockedIDs),
				DoneNodeIDs:        doneIDs,
				QuarantinedNodeIDs: quarantinedIDs,
				BlockedNodeIDs:     blockedIDs,
				RunningNodeIDs:     runningIDs,
				PendingNodeIDs:     pendingIDs,
				FinalRevision:      uRun.FinalRevision,
				Error:              uRun.ErrorMessage,
				StartedAt:          startedPtr,
				FinishedAt:         uRun.FinishedAt,
				UpdatedAt:          updatedAt,
			})
			return
		}
	}
	snap, err := c.Store.GetHarnessProductionDAGSnapshot(r.Context(), pid, lookupBatch)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	if len(snap.Nodes) == 0 && strings.TrimSpace(snap.BatchID) == "" {
		writeHarnessStudioError(w, r, harnessloop.ErrStudioDAGBatchNotFound)
		return
	}
	hasLockedContract := false
	if strings.TrimSpace(snap.BatchID) != "" {
		if _, qcErr := c.Store.GetLatestHarnessQualityContractForBatch(r.Context(), pid, snap.BatchID); qcErr == nil {
			hasLockedContract = true
		}
	}
	if !hasLockedContract {
		if _, qcErr := c.Store.GetLatestHarnessQualityContractForProject(r.Context(), pid); qcErr == nil {
			hasLockedContract = true
		}
	}
	doneIDs, quarantinedIDs, blockedIDs, runningIDs, pendingIDs, derivedStatus := summarizeStudioDAGNodesDTO(snap.Nodes)
	now := time.Now().UTC().Truncate(time.Millisecond)
	envelope.WriteJSON(w, http.StatusOK, HarnessStudioDAGBatchRunDTO{
		BatchID:            firstNonEmptyTrimmed(snap.BatchID, rawBatch),
		ProjectID:          pid,
		Status:             derivedStatus,
		CurrentPhase:       harnessloop.DeriveStudioDAGCurrentPhase(snap.Nodes, hasLockedContract),
		TotalNodes:         len(snap.Nodes),
		DoneNodes:          len(doneIDs),
		QuarantinedNodes:   len(quarantinedIDs),
		BlockedNodes:       len(blockedIDs),
		DoneNodeIDs:        doneIDs,
		QuarantinedNodeIDs: quarantinedIDs,
		BlockedNodeIDs:     blockedIDs,
		RunningNodeIDs:     runningIDs,
		PendingNodeIDs:     pendingIDs,
		UpdatedAt:          now,
	})
}

func toStudioDAGBatchRunDTO(st harnessloop.StudioDAGBatchRunState) HarnessStudioDAGBatchRunDTO {
	var startedPtr *time.Time
	if !st.StartedAt.IsZero() {
		ts := st.StartedAt.UTC()
		startedPtr = &ts
	}
	updatedAt := st.UpdatedAt.UTC()
	if updatedAt.IsZero() {
		updatedAt = time.Now().UTC().Truncate(time.Millisecond)
	}
	status := strings.TrimSpace(st.Status)
	if status == "" {
		status = "IDLE"
	}
	return HarnessStudioDAGBatchRunDTO{
		BatchID:            st.BatchID,
		ProjectID:          st.ProjectID,
		Status:             status,
		CurrentPhase:       st.CurrentPhase,
		CompletedPhase:     st.CompletedPhase,
		TotalNodes:         st.TotalNodes,
		DoneNodes:          st.DoneCount,
		QuarantinedNodes:   st.QuarantinedCount,
		BlockedNodes:       st.BlockedCount,
		DoneNodeIDs:        st.DoneNodes,
		QuarantinedNodeIDs: st.QuarantinedNodes,
		BlockedNodeIDs:     st.BlockedNodes,
		RunningNodeIDs:     st.RunningNodes,
		PendingNodeIDs:     st.PendingNodes,
		FinalRevision:      st.FinalRevision,
		Error:              st.Error,
		StartedAt:          startedPtr,
		FinishedAt:         st.FinishedAt,
		UpdatedAt:          updatedAt,
	}
}

func summarizeStudioDAGNodesDTO(nodes []store.HarnessProductionDAGNode) (doneIDs, quarantinedIDs, blockedIDs, runningIDs, pendingIDs []string, status string) {
	hasHardBlock := false
	for _, n := range nodes {
		st := strings.ToUpper(strings.TrimSpace(n.Status))
		switch st {
		case store.HarnessDAGNodeDone, "COMPLETED", store.HarnessDAGNodeSkipped:
			doneIDs = append(doneIDs, n.ID)
		case harnessloop.StudioDAGNodeStatusQuarantined:
			quarantinedIDs = append(quarantinedIDs, n.ID)
		case store.HarnessDAGNodeBlocked, "FAILED":
			blockedIDs = append(blockedIDs, n.ID)
			lowerReason := strings.ToLower(strings.TrimSpace(n.BlockReason))
			if !(strings.HasPrefix(lowerReason, "upstream node ") && strings.HasSuffix(lowerReason, " quarantined")) {
				hasHardBlock = true
			}
		case store.HarnessDAGNodeRunning:
			runningIDs = append(runningIDs, n.ID)
		default:
			pendingIDs = append(pendingIDs, n.ID)
		}
	}
	switch {
	case len(runningIDs) > 0:
		status = harnessloop.StudioDAGBatchStatusRunning
	case len(nodes) > 0 && len(pendingIDs) == 0:
		switch {
		case hasHardBlock || (len(doneIDs) == 0 && (len(quarantinedIDs) > 0 || len(blockedIDs) > 0)):
			status = harnessloop.StudioDAGBatchStatusFailed
		case len(quarantinedIDs) > 0:
			status = harnessloop.StudioDAGBatchStatusCompletedWithQuarantine
		default:
			status = harnessloop.StudioDAGBatchStatusCompleted
		}
	default:
		status = "IDLE"
	}
	return doneIDs, quarantinedIDs, blockedIDs, runningIDs, pendingIDs, status
}
