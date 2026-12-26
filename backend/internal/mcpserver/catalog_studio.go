package mcpserver

import "net/http"

var studioReadTools = []catalogTool{
	routed("harness_guilds_list", "List Studio guilds",
		"Lists the 12 Studio Guild definitions (01..12) for a project, including allowed write globs, MCP servers, required evidence kinds, hardware mutex keys, anti-mock rules, and model routing.", false,
		map[string]any{
			"projectId": stringProp("Project id. Defaults to this session's project."),
		}, nil,
		routeTool{method: http.MethodGet, path: "projects/{projectId}/harness-guilds",
			pick: func(m map[string]any) any {
				out := keep(m, "projectId")
				out["guilds"] = each(m["guilds"], func(g map[string]any) map[string]any {
					return keep(g, "scopeType", "scopeId", "guildId", "departmentNo", "displayName", "allowedWriteGlobs", "allowedMcpServers", "requiredEvidenceKinds", "defaultMutexKeys", "antiMockRules", "provider", "model", "effort", "fallbacks", "updatedAt")
				})
				return out
			}}),
	routed("harness_dag_get", "Get 6-Phase Studio DAG",
		"Reads the 6-Phase Production DAG nodes and active hardware/branch resource leases for a project batch.", false,
		map[string]any{
			"projectId": stringProp("Project id. Defaults to this session's project."),
			"batchId":   stringProp("Batch id to inspect. Defaults to \"latest\"."),
		}, nil,
		routeTool{method: http.MethodGet, path: "projects/{projectId}/harness-dag/{batchId}",
			defaults: map[string]any{"batchId": "latest"},
			pick:     pickHarnessDAGSnapshot}),
	routed("harness_contract_get", "Get Quality Contract",
		"Reads the Shift-Left Quality Contract (AC-1..N, verification methods, anti-mock rules, required evidence kinds, rubric, and interface contracts) for a project, batch, or session.", false,
		map[string]any{
			"projectId":  stringProp("Project id. Defaults to this session's project."),
			"batchId":    stringProp("Optional batch id filter."),
			"sessionId":  stringProp("Optional session id filter."),
			"contractId": stringProp("Optional quality contract id."),
		}, nil,
		routeTool{method: http.MethodGet, path: "projects/{projectId}/harness-contracts",
			query: []string{"batchId", "sessionId", "contractId"},
			pick: func(m map[string]any) any {
				out := keep(m, "projectId", "contract")
				out["contracts"] = each(m["contracts"], func(c map[string]any) map[string]any {
					return keep(c, "id", "projectId", "batchId", "rootSessionId", "normalizedBrief", "acceptanceCriteria", "rubric", "interfaceContracts", "architectProvider", "architectModel", "lockedAt", "updatedAt")
				})
				return out
			}}),
	routed("harness_experience_list", "List Guild Experience Memories",
		"Lists distilled Defect-to-Experience guardrail rules and promoted machine gates for a project and Studio Guild (01..12).", false,
		map[string]any{
			"projectId": stringProp("Project id. Defaults to this session's project."),
			"guildId":   stringProp("Studio Guild id (e.g. guild.3d_techart), or \"all\" for every guild."),
			"limit":     intProp("Maximum memories to return. Defaults to 20.", 1, 100),
		}, nil,
		routeTool{method: http.MethodGet, path: "projects/{projectId}/harness-experience/{guildId}",
			defaults: map[string]any{"guildId": "all"},
			query:    []string{"limit"},
			pick: func(m map[string]any) any {
				out := keep(m, "projectId", "guildId")
				out["memories"] = each(m["memories"], func(mem map[string]any) map[string]any {
					return keep(mem, "id", "projectId", "guildId", "sourceSessionId", "sourceRoundId", "defectFingerprint", "severity", "symptom", "rootCause", "guardrailRule", "reproCheck", "promotedGateCmd", "hitCount", "status", "createdAt", "updatedAt")
				})
				return out
			}}),
}

// studioWriteTools are the Harness tools with which an AI plans or starts a run, registers evidence, or starts a review.
// WARNING: the main list in catalog.go takes them by their place in this list.
var studioWriteTools = []catalogTool{
	ownSession(routed("harness_dag_upsert", "Create or update a 6-Phase Studio DAG",
		"Creates or updates the 6-Phase Production DAG nodes for a project batch across the 12 Studio Guilds.", true,
		map[string]any{
			"projectId": stringProp("Project id. Defaults to this session's project."),
			"batchId":   stringProp("Production batch id. Omit to create or update the active batch."),
			"nodes":     map[string]any{"type": "array", "items": map[string]any{"type": "object"}, "description": "DAG nodes with id, phaseNo (1..6), phaseKind, guildId, title, taskPrompt, dependsOnNodeIds, allowedFilesScope, requiredMutexKeys, sessionId, status, seqOrder."},
		}, []string{"nodes"},
		routeTool{method: http.MethodPost, path: "projects/{projectId}/harness-dag",
			pick: pickHarnessDAGSnapshot})),
	ownSession(routed("harness_dag_run", "Run 6-Phase Studio DAG",
		"Triggers an asynchronous 6-Phase Studio Production DAG batch run (Intake -> Quality Contract -> Specialist Execution -> Integrated UAT -> Black-Box Red-Team -> Release & Experience Distillation) for a project batch.", true,
		map[string]any{
			"projectId":         stringProp("Project id. Defaults to this session's project."),
			"batchId":           stringProp("Batch id to execute. Defaults to \"latest\"."),
			"brief":             stringProp("Optional production brief when locking Phase 2 Quality Contract."),
			"quarantineOnStuck": map[string]any{"type": "boolean", "description": "Optional override to quarantine & roll back stuck nodes instead of halting sibling nodes (defaults to true under ZERO_TOUCH_DEV_LEASE)."},
			"maxParallel":       intProp("Optional maximum parallel Phase 3 Specialist nodes.", 1, 8),
			"wait":              map[string]any{"type": "boolean", "description": "When true, waits for the batch run to complete before returning."},
		}, nil,
		routeTool{method: http.MethodPost, path: "projects/{projectId}/harness-dag/{batchId}/run",
			defaults: map[string]any{"batchId": "latest"},
			pick:     pickHarnessDAGBatchRun})),
	ownSession(routed("harness_evidence_register", "Register multimodal evidence artifact",
		"Registers a SHA-256-verified multimodal evidence artifact (contact sheet, wireframe, UV checker, 8-view Blender viewport, URP 8-frame filmstrip, PlayMode screenshot, audio sync report, ACID race report, VRAM/FPS profile, or Red-Team PoC) for a session.", true,
		map[string]any{
			"sessionId":        sessionProp,
			"runId":            stringProp("Active Harness run id (optional)."),
			"roundId":          stringProp("Review round id (optional)."),
			"acId":             stringProp("Acceptance criterion id (e.g. AC-1)."),
			"guildId":          stringProp("Studio Guild id (e.g. guild.3d_techart)."),
			"kind":             enumProp("Evidence artifact kind.", "contact_sheet_6view", "wireframe", "uv_checker", "blender_viewport_8view", "urp_filmstrip_8frame", "playmode_screenshot", "audio_sync_report", "acid_race_report", "vram_fps_profile", "redteam_poc"),
			"filePath":         stringProp("Path to the generated evidence artifact file."),
			"sha256":           stringProp("Lowercase hex SHA-256 digest of the artifact file."),
			"mimeType":         stringProp("Optional MIME type (e.g. image/png, application/json)."),
			"metrics":          map[string]any{"type": "object", "description": "Structured verification metrics (e.g. fps, vramMb, audioOffsetMs, triangleCount)."},
			"verifiedRevision": stringProp("Git/worktree revision verified against."),
		}, []string{"kind", "filePath"},
		routeTool{method: http.MethodPost, path: "sessions/{sessionId}/harness-evidence",
			pick: func(m map[string]any) any {
				if art, ok := m["artifact"].(map[string]any); ok {
					return map[string]any{"artifact": keep(art, "id", "projectId", "sessionId", "runId", "roundId", "acId", "guildId", "kind", "filePath", "sha256", "mimeType", "metrics", "verifiedRevision", "createdAt")}
				}
				return m
			}})),
	ownSession(routed("harness_review_run", "Run Harness verification loop",
		"Triggers the Harness verification loop (AllowedFiles scope check, Anti-Mock gate, lint/test, independent read-only QA, and real-app verification) for a session. If the Harness undid the session's task, its worker does the work again before anything is checked.", true,
		map[string]any{
			"sessionId":        sessionProp,
			"scope":            stringProp("Optional AllowedFiles scope when seeding an initial grant."),
			"ownerOlId":        stringProp("Optional Owner OL identifier."),
			"readOnly":         map[string]any{"type": "boolean", "description": "Mark task as a READ_ONLY audit."},
			"executorProvider": stringProp("Optional executor provider override when not locked by Grant."),
			"executorModel":    stringProp("Optional executor model override when not locked by Grant."),
			"reviewerProvider": stringProp("Optional reviewer provider override when not locked by Grant."),
			"reviewerModel":    stringProp("Optional reviewer model override when not locked by Grant."),
		}, nil,
		routeTool{method: http.MethodPost, path: "sessions/{sessionId}/harness-review/run",
			pick: pickHarnessReviewSnapshot})),
}

func pickHarnessReviewSnapshot(m map[string]any) any {
	out := map[string]any{
		"rounds": each(m["rounds"], func(rnd map[string]any) map[string]any {
			return keep(rnd, "id", "runId", "stage", "roundNo", "revision", "status", "guildId", "reviewerRole", "antiMockPassed", "executorProvider", "executorModel", "reviewerProvider", "reviewerModel", "summary", "findings", "startedAt", "finishedAt")
		}),
	}
	if state, ok := m["state"].(map[string]any); ok {
		out["state"] = keep(state, "sessionId", "activeRunId", "activeQaRoundId", "activeStage", "reviewStatus", "currentPhase", "redteamFailCount", "activeMutexKey", "qualityContractId", "realAppVerifiedRevision", "lintAttempts", "qaFailCount", "currentRevision", "lintCmd", "testCmd", "escalationLocked", "staleReason", "staleAt", "needsYouReason", "violatingFiles", "updatedAt", "executorProvider", "executorModel", "reviewerProvider", "reviewerModel")
	}
	return out
}

func pickHarnessDAGSnapshot(m map[string]any) any {
	out := keep(m, "projectId", "batchId", "currentPhase", "batchRunStatus", "quarantinedNodes", "blockedNodes")
	if batchRun, ok := m["batchRun"].(map[string]any); ok {
		out["batchRun"] = pickHarnessDAGBatchRun(batchRun)
	}
	out["nodes"] = each(m["nodes"], func(n map[string]any) map[string]any {
		return keep(n, "id", "batchId", "projectId", "sessionId", "phaseNo", "phaseKind", "guildId", "title", "taskPrompt", "dependsOnNodeIds", "allowedFilesScope", "requiredMutexKeys", "status", "checkpointRevision", "handoffRevision", "handoffPayload", "blockReason", "seqOrder", "updatedAt")
	})
	if leases, ok := m["leases"]; ok {
		out["leases"] = each(leases, func(l map[string]any) map[string]any {
			return keep(l, "resourceKey", "projectId", "holderSessionId", "holderRunId", "branchName", "acquiredAt", "expiresAt", "updatedAt")
		})
	}
	return out
}

func pickHarnessDAGBatchRun(m map[string]any) any {
	return keep(m, "batchId", "projectId", "status", "currentPhase", "completedPhase", "totalNodes", "doneNodes", "quarantinedNodes", "blockedNodes", "doneNodeIds", "quarantinedNodeIds", "blockedNodeIds", "runningNodeIds", "pendingNodeIds", "finalRevision", "error", "startedAt", "finishedAt", "updatedAt")
}
