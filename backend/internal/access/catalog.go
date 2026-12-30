package access

import (
	"net/http"
	"slices"
)

// ProjectSource says where an action's target project comes from.
type ProjectSource int

// Where a call names the project it reaches.
const (
	// ProjectNone marks an action that reaches no project data.
	ProjectNone ProjectSource = iota
	// ProjectAll marks an action that reaches every project at once.
	ProjectAll
	// ProjectParam reads the project ID from a URL parameter.
	ProjectParam
	// ProjectSession reads a session ID from a URL parameter.
	ProjectSession
	// ProjectQuery reads the project ID from a query parameter.
	ProjectQuery
	// ProjectBody reads the project ID from a JSON body field.
	ProjectBody
	// ProjectBodySession reads a session ID from a JSON body field.
	ProjectBodySession
)

// Action is one thing a grant can reach, bound to a route the daemon already serves.
type Action struct {
	ID      string
	Level   string
	Method  string
	Path    string
	Project ProjectSource
	Key     string
}

const (
	sessionPath = "/api/v1/sessions/{sessionId}"
	projectPath = "/api/v1/projects/{id}"
)

func onSession(id, level, method, suffix string) Action {
	return Action{ID: id, Level: level, Method: method, Path: sessionPath + suffix, Project: ProjectSession, Key: "sessionId"}
}

func onProject(id, level, method, suffix string) Action {
	return Action{ID: id, Level: level, Method: method, Path: projectPath + suffix, Project: ProjectParam, Key: "id"}
}

func machine(id, level, method, path string) Action {
	return Action{ID: id, Level: level, Method: method, Path: path}
}

func everyProject(id, level, method, path string) Action {
	return Action{ID: id, Level: level, Method: method, Path: path, Project: ProjectAll}
}

// catalog lists the daemon's routes that an access token can be allowed to use, with the level each one asks for. Apart from
// the open routes and the submit routes of a reviewer's token (access_gate.go), a token is refused everywhere else.
var catalog = []Action{
	{ID: "session.list", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/sessions", Project: ProjectQuery, Key: "project"},
	onSession("session.get", LevelRead, http.MethodGet, ""),
	onSession("session.history", LevelRead, http.MethodGet, "/history"),
	onSession("session.conversation", LevelRead, http.MethodGet, "/conversation"),
	onSession("session.artifact-file", LevelRead, http.MethodGet, "/artifact-files/*"),
	onSession("session.prs", LevelRead, http.MethodGet, "/pr"),
	onSession("session.reviews", LevelRead, http.MethodGet, "/reviews"),
	onSession("session.interface-transition", LevelRead, http.MethodGet, "/interface-transition"),
	everyProject("session.search", LevelRead, http.MethodGet, "/api/v1/search/sessions"),
	everyProject("orchestrator.list", LevelRead, http.MethodGet, "/api/v1/orchestrators"),
	everyProject("notification.list", LevelRead, http.MethodGet, "/api/v1/notifications"),
	everyProject("notification.mark-read", LevelOperate, http.MethodPatch, "/api/v1/notifications/{id}"),
	{ID: "report.list", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/reports", Project: ProjectQuery, Key: "projectId"},

	{ID: "session.spawn", Level: LevelOperate, Method: http.MethodPost, Path: "/api/v1/sessions", Project: ProjectBody, Key: "projectId"},
	{ID: "orchestrator.spawn", Level: LevelOperate, Method: http.MethodPost, Path: "/api/v1/orchestrators", Project: ProjectBody, Key: "projectId"},
	{ID: "orchestrator.delegate", Level: LevelOperate, Method: http.MethodPost, Path: "/api/v1/orchestrators/delegate", Project: ProjectBody, Key: "projectId"},
	onSession("session.send", LevelOperate, http.MethodPost, "/send"),
	onSession("session.steer", LevelOperate, http.MethodPost, "/conversation/steer-or-send"),
	onSession("session.interrupt", LevelOperate, http.MethodPost, "/stop-turn"),
	onSession("session.restore", LevelOperate, http.MethodPost, "/restore"),
	onSession("session.rename", LevelOperate, http.MethodPatch, ""),
	onSession("session.kill", LevelOperate, http.MethodPost, "/kill"),
	onSession("session.exit-agent", LevelOperate, http.MethodPost, "/exit-agent"),
	onSession("session.resume-agent", LevelOperate, http.MethodPost, "/resume-agent"),
	onSession("session.claim-pr", LevelOperate, http.MethodPost, "/pr/claim"),
	onSession("session.rollback", LevelOperate, http.MethodPost, "/rollback"),
	onSession("session.fork", LevelOperate, http.MethodPost, "/fork"),
	onSession("session.switch-agent", LevelOperate, http.MethodPost, "/provider-switch"),
	{ID: "report.create", Level: LevelOperate, Method: http.MethodPost, Path: "/api/v1/reports", Project: ProjectBodySession, Key: "sessionId"},
	machine("agent.refresh", LevelOperate, http.MethodPost, "/api/v1/agents/refresh"),
	machine("agent.ensure-ready", LevelOperate, http.MethodPost, "/api/v1/agents/readiness/ensure"),
	machine("agent.probe", LevelOperate, http.MethodPost, "/api/v1/agents/{agent}/probe"),

	onSession("session.delete", LevelManage, http.MethodDelete, ""),
	{ID: "session.cleanup", Level: LevelManage, Method: http.MethodPost, Path: "/api/v1/sessions/cleanup", Project: ProjectQuery, Key: "project"},

	onSession("chat.approval.resolve", LevelOperate, http.MethodPost, "/conversation/approvals/{requestId}/resolve"),
	onSession("chat.input.resolve", LevelOperate, http.MethodPost, "/conversation/inputs/{requestId}/resolve"),
	onSession("chat.message.send", LevelOperate, http.MethodPost, "/conversation/messages"),

	everyProject("project.list", LevelRead, http.MethodGet, "/api/v1/projects"),
	onProject("project.get", LevelRead, http.MethodGet, ""),

	everyProject("project.add", LevelOperate, http.MethodPost, "/api/v1/projects"),
	onProject("project.update", LevelManage, http.MethodPut, ""),
	onProject("project.configure", LevelManage, http.MethodPut, "/config"),
	onProject("project.instructions", LevelManage, http.MethodPatch, "/instructions"),
	onProject("project.harness-commands.get", LevelRead, http.MethodGet, "/harness-commands"),
	onProject("project.harness-commands.set", LevelManage, http.MethodPut, "/harness-commands"),
	onProject("project.remove", LevelManage, http.MethodDelete, ""),

	everyProject("pr.merge", LevelOperate, http.MethodPost, "/api/v1/prs/{id}/merge"),
	everyProject("pr.resolve-comments", LevelOperate, http.MethodPost, "/api/v1/prs/{id}/resolve-comments"),

	onSession("review.trigger", LevelOperate, http.MethodPost, "/reviews/trigger"),
	onSession("review.cancel", LevelOperate, http.MethodPost, "/reviews/cancel"),
	onSession("review.submit", LevelOperate, http.MethodPost, "/reviews/submit"),

	everyProject("automation.list", LevelRead, http.MethodGet, "/api/v1/automations"),
	everyProject("automation.get", LevelRead, http.MethodGet, "/api/v1/automations/{automationId}"),
	everyProject("automation.runs", LevelRead, http.MethodGet, "/api/v1/automations/{automationId}/runs"),
	everyProject("automation.run", LevelOperate, http.MethodPost, "/api/v1/automations/{automationId}/run"),
	everyProject("automation.create", LevelOperate, http.MethodPost, "/api/v1/automations"),
	everyProject("automation.update", LevelOperate, http.MethodPatch, "/api/v1/automations/{automationId}"),
	everyProject("automation.delete", LevelManage, http.MethodDelete, "/api/v1/automations/{automationId}"),

	machine("agent.list", LevelRead, http.MethodGet, "/api/v1/agents"),
	machine("agent.models", LevelRead, http.MethodGet, "/api/v1/agents/{agent}/models"),
	machine("agent.readiness", LevelRead, http.MethodGet, "/api/v1/agents/readiness"),
	machine("agent.auth-plans", LevelRead, http.MethodGet, "/api/v1/agents/auth-plans"),
	machine("system.github-auth", LevelRead, http.MethodGet, "/api/v1/system/github-auth"),
	machine("account.list", LevelRead, http.MethodGet, "/api/v1/agents/accounts"),
	machine("account.usage", LevelRead, http.MethodGet, "/api/v1/agents/accounts/usage"),
	{ID: "account.session", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/agents/accounts/sessions/{sessionId}", Project: ProjectSession, Key: "sessionId"},
	everyProject("account.set-default", LevelManage, http.MethodPost, "/api/v1/agents/accounts/{accountId}/default"),
	{ID: "account.move-session", Level: LevelManage, Method: http.MethodPut, Path: "/api/v1/agents/accounts/sessions/{sessionId}", Project: ProjectSession, Key: "sessionId"},

	machine("settings.get", LevelRead, http.MethodGet, "/api/v1/settings"),
	everyProject("settings.harness-default", LevelManage, http.MethodPatch, "/api/v1/settings/harness-defaults/{agent}"),
	everyProject("settings.session-interface", LevelManage, http.MethodPatch, "/api/v1/settings/session-interface"),
	everyProject("settings.default-permission-mode", LevelManage, http.MethodPatch, "/api/v1/settings/default-permission-mode"),
	everyProject("settings.chat-hibernation", LevelManage, http.MethodPatch, "/api/v1/settings/chat-hibernation"),
	everyProject("settings.session-retention", LevelManage, http.MethodPatch, "/api/v1/settings/session-retention"),
	everyProject("settings.account-handoff", LevelManage, http.MethodPatch, "/api/v1/settings/account-handoff"),
	everyProject("settings.version-refresh", LevelManage, http.MethodPatch, "/api/v1/settings/version-refresh"),

	machine("webhook.get", LevelRead, http.MethodGet, "/api/v1/webhook"),
	machine("webhook.test", LevelOperate, http.MethodPost, "/api/v1/webhook/test"),
	everyProject("webhook.set", LevelManage, http.MethodPut, "/api/v1/webhook"),
	everyProject("webhook.delete", LevelManage, http.MethodDelete, "/api/v1/webhook"),

	everyProject("harness.grant.list", LevelRead, http.MethodGet, "/api/v1/harness/grants"),
	onSession("harness.grant.get", LevelRead, http.MethodGet, "/harness-grant"),
	onSession("harness.grant.upsert", LevelManage, http.MethodPut, "/harness-grant"),
	onSession("harness.grant.approve", LevelManage, http.MethodPost, "/harness-grant/approve"),
	onSession("harness.grant.reject", LevelManage, http.MethodPost, "/harness-grant/reject"),
	onSession("harness.grant.mark-running", LevelOperate, http.MethodPost, "/harness-grant/mark-running"),

	everyProject("harness.role-config.list", LevelRead, http.MethodGet, "/api/v1/harness/role-configs"),
	everyProject("harness.role-config.upsert", LevelManage, http.MethodPut, "/api/v1/harness/role-configs"),
	everyProject("harness.review.list", LevelRead, http.MethodGet, "/api/v1/harness/reviews"),
	onSession("harness.review.get", LevelRead, http.MethodGet, "/harness-review"),
	onSession("harness.review.run", LevelOperate, http.MethodPost, "/harness-review/run"),

	{ID: "harness.full-auto.get", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-full-auto", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.full-auto.start", Level: LevelManage, Method: http.MethodPost, Path: "/api/v1/projects/{projectId}/harness-full-auto/start", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.full-auto.start-selected", Level: LevelManage, Method: http.MethodPost, Path: "/api/v1/projects/{projectId}/harness-full-auto/start-selected", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.full-auto.stop", Level: LevelManage, Method: http.MethodPost, Path: "/api/v1/projects/{projectId}/harness-full-auto/stop", Project: ProjectParam, Key: "projectId"},

	{ID: "harness.policy.get", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-policy", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.policy.set", Level: LevelManage, Method: http.MethodPut, Path: "/api/v1/projects/{projectId}/harness-policy", Project: ProjectParam, Key: "projectId"},
	everyProject("harness.guild.list", LevelRead, http.MethodGet, "/api/v1/harness/guilds"),
	everyProject("harness.guild.upsert", LevelManage, http.MethodPut, "/api/v1/harness/guilds"),
	{ID: "harness.project-guild.list", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-guilds", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.project-guild.upsert", Level: LevelManage, Method: http.MethodPut, Path: "/api/v1/projects/{projectId}/harness-guilds", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.contract.list", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-contracts", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.contract.upsert", Level: LevelOperate, Method: http.MethodPost, Path: "/api/v1/projects/{projectId}/harness-contracts", Project: ProjectParam, Key: "projectId"},
	onSession("harness.session-contract.get", LevelRead, http.MethodGet, "/harness-contract"),
	{ID: "harness.dag.list", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-dag", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.dag.upsert", Level: LevelOperate, Method: http.MethodPost, Path: "/api/v1/projects/{projectId}/harness-dag", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.dag.get", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-dag/{batchId}", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.dag.run", Level: LevelOperate, Method: http.MethodPost, Path: "/api/v1/projects/{projectId}/harness-dag/{batchId}/run", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.dag.run.get", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-dag/{batchId}/run", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.task-undo.list", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-task-undos", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.workplace.get", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-workplace", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.project-evidence.list", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-evidence", Project: ProjectParam, Key: "projectId"},
	onSession("harness.evidence.list", LevelRead, http.MethodGet, "/harness-evidence"),
	onSession("harness.evidence.register", LevelOperate, http.MethodPost, "/harness-evidence"),
	{ID: "harness.lease.list", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-leases", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.experience.list", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-experience", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.experience.by-guild", Level: LevelRead, Method: http.MethodGet, Path: "/api/v1/projects/{projectId}/harness-experience/{guildId}", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.experience.upsert", Level: LevelOperate, Method: http.MethodPost, Path: "/api/v1/projects/{projectId}/harness-experience", Project: ProjectParam, Key: "projectId"},
	{ID: "harness.experience.seed", Level: LevelOperate, Method: http.MethodPost, Path: "/api/v1/projects/{projectId}/harness-experience/seed", Project: ProjectParam, Key: "projectId"},
}

// Catalog returns every action a grant can reach, in catalog order.
func Catalog() []Action { return slices.Clone(catalog) }

// ActionByID finds a catalog action by its ID.
func ActionByID(id string) (Action, bool) {
	for _, action := range catalog {
		if action.ID == id {
			return action, true
		}
	}
	return Action{}, false
}

// ActionForRoute finds the catalog action served by a method and route pattern.
func ActionForRoute(method, pattern string) (Action, bool) {
	for _, action := range catalog {
		if action.Method == method && action.Path == pattern {
			return action, true
		}
	}
	return Action{}, false
}

// HarnessReviewerActionForRoute resolves the single submit action permitted for
// a role-scoped Harness reviewer token (SPEC_QA, QA_VERIFIER, RED_TEAM). These
// routes stay outside the general agent token catalog so ordinary operate/manage
// tokens cannot forge reviewer verdicts.
func HarnessReviewerActionForRoute(method, pattern string, scope *HarnessScope) (Action, bool) {
	if scope == nil || method != http.MethodPost {
		return Action{}, false
	}
	actionID, allowedPattern, ok := scope.AllowedSubmitTarget()
	if !ok || pattern != allowedPattern {
		return Action{}, false
	}
	return Action{
		ID:      actionID,
		Level:   LevelOperate,
		Method:  http.MethodPost,
		Path:    allowedPattern,
		Project: ProjectSession,
		Key:     "sessionId",
	}, true
}
