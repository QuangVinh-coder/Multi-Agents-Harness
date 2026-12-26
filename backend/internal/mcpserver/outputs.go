package mcpserver

import "maps"

func object(props map[string]any) map[string]any {
	return map[string]any{"type": "object", "properties": props}
}

func listOf(item map[string]any) map[string]any {
	return map[string]any{"type": "array", "items": item}
}

var (
	textOut = map[string]any{"type": "string"}
	intOut  = map[string]any{"type": "integer"}
	boolOut = map[string]any{"type": "boolean"}
	listOut = map[string]any{"type": "array"}
	anyOut  = map[string]any{}

	sessionFields = map[string]any{
		"id": textOut, "displayName": textOut, "status": textOut, "statusReadiness": textOut, "activity": textOut,
		"kind": textOut, "harness": textOut, "mode": textOut, "model": textOut, "projectId": textOut, "branch": textOut,
		"isTerminated": boolOut, "provisionState": textOut, "provisionError": textOut, "lastTurnError": textOut, "lastEventAt": textOut,
	}
	sessionOut = object(sessionFields)
)

func withField(fields map[string]any, name string, schema map[string]any) map[string]any {
	out := maps.Clone(fields)
	out[name] = schema
	return out
}

// toolOutputs says, by tool name, which fields an AI finds in the tool's answer.
var toolOutputs = map[string]map[string]any{
	"capabilities": object(map[string]any{
		"agents":   listOf(object(map[string]any{"id": textOut, "label": textOut, "authStatus": textOut})),
		"accounts": listOf(object(map[string]any{"id": textOut, "provider": textOut, "plan": textOut, "default": boolOut, "signedIn": boolOut})),
	}),
	"agent_models": object(map[string]any{"agentId": textOut, "models": listOut, "allowCustom": boolOut}),
	"project_list": object(map[string]any{
		"projects": listOf(object(map[string]any{"id": textOut, "name": textOut, "path": textOut, "kind": textOut, "orchestratorAgent": textOut})),
	}),
	"project_instructions_get":    object(map[string]any{"projectId": textOut, "workerInstructions": textOut, "orchestratorInstructions": textOut}),
	"project_instructions_update": object(map[string]any{"projectId": textOut, "workerInstructions": textOut, "orchestratorInstructions": textOut}),
	"session_list":                object(map[string]any{"sessions": listOf(sessionOut), "total": intOut, "nextCursor": textOut}),
	"session_get":                 sessionOut,
	"session_read":                object(map[string]any{"offset": intOut, "total": intOut, "turns": anyOut}),
	"session_search":              object(map[string]any{"query": textOut, "total": intOut, "limit": intOut, "offset": intOut, "sort": textOut, "group": textOut, "results": anyOut, "coverage": anyOut}),
	"session_wait": object(map[string]any{
		"timedOut": boolOut,
		"sessions": listOf(object(withField(sessionFields, "error", textOut))),
	}),
	"pending_list": object(map[string]any{
		"pending": listOf(object(map[string]any{"requestId": textOut, "activityKind": textOut, "summary": textOut, "detail": anyOut, "createdAt": textOut})),
	}),
	"pr_status": object(map[string]any{
		"prs": listOf(object(map[string]any{
			"number": intOut, "title": textOut, "state": textOut, "htmlUrl": textOut, "sourceBranch": textOut, "targetBranch": textOut,
			"headSha": textOut, "mergeability": anyOut, "ci": anyOut, "review": anyOut,
		})),
	}),
	"review_list":       object(map[string]any{"reviews": listOut, "runs": listOut, "reviewerHarness": textOut}),
	"automation_list":   object(map[string]any{"automations": anyOut, "nextCursor": textOut}),
	"automation_runs":   object(map[string]any{"runs": anyOut, "nextCursor": textOut}),
	"session_spawn":     sessionOut,
	"session_send":      object(map[string]any{"ok": boolOut, "sessionId": textOut, "message": textOut}),
	"session_interrupt": object(map[string]any{"ok": boolOut}),
	"session_stop": object(map[string]any{
		"ok": boolOut, "sessionId": textOut, "freed": boolOut, "cleanupPending": boolOut, "artifactsDeleted": boolOut,
	}),
	"session_restore":   object(map[string]any{"ok": boolOut, "sessionId": textOut, "restoreMode": textOut, "session": sessionOut}),
	"session_rename":    object(map[string]any{"ok": boolOut, "sessionId": textOut, "displayName": textOut}),
	"session_fork":      object(map[string]any{"sessionId": textOut, "displayName": textOut}),
	"session_switch":    object(map[string]any{"status": textOut, "warnings": listOut, "settingsUpdated": boolOut, "stoppedTurn": boolOut}),
	"pending_respond":   object(map[string]any{"ok": boolOut}),
	"pr_claim":          object(map[string]any{"ok": boolOut, "sessionId": textOut, "branchChanged": boolOut, "takenOverFrom": listOut}),
	"review_trigger":    object(map[string]any{"created": boolOut, "reviews": listOut, "runs": listOut}),
	"review_cancel":     object(map[string]any{"reviews": listOut}),
	"automation_create": object(map[string]any{"automation": anyOut}),
	"automation_update": object(map[string]any{"automation": anyOut}),
	"report":            object(map[string]any{"id": textOut}),
	"connector_list": object(map[string]any{
		"connectors": listOf(object(map[string]any{
			"key": textOut, "name": textOut, "transport": textOut, "status": textOut, "enabled": boolOut, "projectId": textOut, "inThisSession": boolOut,
		})),
	}),
	"connector_propose": object(map[string]any{"state": textOut, "key": textOut, "connectorKey": textOut, "next": textOut}),
	"actions":           object(map[string]any{"actions": anyOut, "action": anyOut}),
	"harness_role_configs_list": object(map[string]any{
		"configs": listOf(object(map[string]any{
			"scopeType": textOut, "scopeId": textOut, "role": textOut,
			"provider": textOut, "model": textOut, "effort": textOut,
			"fallbacks": listOut, "updatedAt": textOut,
		})),
	}),
	"harness_grant_get": object(map[string]any{
		"sessionId": textOut, "scope": textOut, "role": textOut, "model": textOut,
		"ownerOlId": textOut, "phase": textOut, "approvalStatus": textOut,
		"decisionNote": textOut, "baseRevision": textOut, "guildId": textOut,
		"dagNodeId": textOut, "qualityContractId": textOut, "workspaceMode": textOut,
		"autonomyLeaseId": textOut, "lockedRoleConfigs": anyOut,
		"qaDispatchStatus": textOut, "decidedAt": textOut, "updatedAt": textOut,
	}),
	"harness_review_get": object(map[string]any{
		"state":  anyOut,
		"rounds": listOut,
	}),
	"harness_guilds_list": object(map[string]any{
		"projectId": textOut,
		"guilds": listOf(object(map[string]any{
			"scopeType": textOut, "scopeId": textOut, "guildId": textOut,
			"departmentNo": intOut, "displayName": textOut,
			"allowedWriteGlobs": listOut, "allowedMcpServers": listOut,
			"requiredEvidenceKinds": listOut, "defaultMutexKeys": listOut,
			"antiMockRules": listOut, "provider": textOut, "model": textOut,
			"effort": textOut, "fallbacks": listOut, "updatedAt": textOut,
		})),
	}),
	"harness_undo_list": object(map[string]any{
		"projectId": textOut, "tasksNotShown": intOut,
		"tasks": listOf(object(map[string]any{
			"batchId": textOut, "nodeId": textOut, "sessionId": textOut, "title": textOut, "state": textOut, "reason": textOut,
			"changedAt": textOut, "canRestore": boolOut, "copiesExpired": boolOut,
			"filesRemoved": listOf(textOut), "filesPutBack": listOf(textOut), "filesNotPutBack": listOf(textOut), "filesLeft": listOf(textOut),
			"filesUnfinished": listOf(textOut), "commitsLeftBehind": listOf(textOut), "notShown": anyOut,
		})),
	}),
	"harness_dag_upsert": object(map[string]any{
		"projectId":        textOut,
		"batchId":          textOut,
		"currentPhase":     intOut,
		"batchRunStatus":   textOut,
		"quarantinedNodes": listOut,
		"blockedNodes":     listOut,
		"batchRun":         anyOut,
		"nodes":            listOut,
		"leases":           listOut,
	}),
	"harness_dag_get": object(map[string]any{
		"projectId":        textOut,
		"batchId":          textOut,
		"currentPhase":     intOut,
		"batchRunStatus":   textOut,
		"quarantinedNodes": listOut,
		"blockedNodes":     listOut,
		"batchRun":         anyOut,
		"nodes":            listOut,
		"leases":           listOut,
	}),
	"harness_dag_run": object(map[string]any{
		"batchId":            textOut,
		"projectId":          textOut,
		"status":             textOut,
		"currentPhase":       intOut,
		"completedPhase":     intOut,
		"totalNodes":         intOut,
		"doneNodes":          intOut,
		"quarantinedNodes":   intOut,
		"blockedNodes":       intOut,
		"doneNodeIds":        listOut,
		"quarantinedNodeIds": listOut,
		"blockedNodeIds":     listOut,
		"runningNodeIds":     listOut,
		"pendingNodeIds":     listOut,
		"finalRevision":      textOut,
		"error":              textOut,
		"startedAt":          textOut,
		"finishedAt":         textOut,
		"updatedAt":          textOut,
	}),
	"harness_contract_get": object(map[string]any{
		"projectId": textOut,
		"contract":  anyOut,
		"contracts": listOut,
	}),
	"harness_evidence_register": object(map[string]any{
		"artifact": object(map[string]any{
			"id": textOut, "projectId": textOut, "sessionId": textOut,
			"runId": textOut, "roundId": textOut, "acId": textOut, "guildId": textOut,
			"kind": textOut, "filePath": textOut, "sha256": textOut, "mimeType": textOut,
			"metrics": anyOut, "verifiedRevision": textOut, "createdAt": textOut,
		}),
	}),
	"harness_experience_list": object(map[string]any{
		"projectId": textOut,
		"guildId":   textOut,
		"memories": listOf(object(map[string]any{
			"id": textOut, "projectId": textOut, "guildId": textOut,
			"sourceSessionId": textOut, "sourceRoundId": textOut,
			"defectFingerprint": textOut, "severity": textOut,
			"symptom": textOut, "rootCause": textOut, "guardrailRule": textOut,
			"reproCheck": textOut, "promotedGateCmd": textOut,
			"hitCount": intOut, "status": textOut,
			"createdAt": textOut, "updatedAt": textOut,
		})),
	}),
	"harness_review_run": object(map[string]any{
		"state":  anyOut,
		"rounds": listOut,
	}),
}
