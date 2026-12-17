import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prepareChatComposerDelivery, readChatSessionDraft, writeChatComposerText } from "../lib/chat-drafts";
import { takeComposerHandoff } from "../lib/chat-context-bus";
import { REPORT_PROBLEM_PROMPT } from "../lib/report-problem";
import type { ApprovalMode, ChatModel } from "../types/conversation";
import { rememberChatSettingsTemplate } from "../lib/chat-settings-template";
import type { AgentSwitchProps, PickerSource } from "./chat/AgentSwitchPicker";
import type { ChatWorkspaceProps } from "./chat/ChatWorkspace";
import { NewChatPage } from "./NewChatPage";
import { useUiStore } from "../stores/ui-store";
import { STANDALONE_WORKSPACE_ID } from "../types/workspace";

const h = vi.hoisted(() => ({
	navigate: vi.fn(),
	launch: vi.fn(),
	launchFallback: vi.fn(),
	chooseTurnSettings: vi.fn(),
	switchAgent: vi.fn(),
	fallbackAction: undefined as string | undefined,
	error: undefined as string | undefined,
	status: undefined as string | undefined,
	errorAction: undefined as { label: string; onClick: () => void; input?: { label: string; value: string; onChange: (value: string) => void } } | undefined,
	remoteLoadError: undefined as string | undefined,
	remoteLoadErrorAction: undefined as { label: string; onClick: () => void } | undefined,
	canSubmit: true,
	replay: { agent: "codex", model: "gpt-6", effort: "high", approvalMode: undefined as string | undefined, mode: undefined as string | undefined },
	workspace: undefined as ChatWorkspaceProps | undefined,
	harness: "codex",
	chatModels: [{ id: "gpt-6", displayName: "GPT-6", default: true }] as ChatModel[],
	model: "gpt-6",
	approvalMode: "auto" as ApprovalMode,
	approvalModes: undefined as ApprovalMode[] | undefined,
	modelWarning: undefined as string | undefined,
	modelWarningRetries: true,
	workspaces: [] as Array<Record<string, unknown>>,
	preparedSessionId: "",
	autoCompact: undefined as { value?: "200k" | "1m" | "off"; beforeStart?: boolean; onChange: (value?: "200k" | "1m" | "off") => void } | undefined,
}));

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => h.navigate,
	useRouter: () => ({ preloadRoute: async () => undefined, history: { canGoBack: () => false, back: vi.fn() } }),
}));
// In-app link navigation is tested on its own (app-links, chat-app-links e2e).
vi.mock("../lib/use-session-link-navigation", () => ({ useSessionLinkNavigation: () => () => true }));
// What the settings bar's agent and model picker is given; the picker is tested on its own.
const modelPicker = vi.hoisted(() => ({ current: undefined as PickerSource | undefined, agentSwitch: undefined as AgentSwitchProps | undefined, autoCompact: undefined as { kind?: string; value?: string; title?: string; onChange: (value?: "200k" | "1m" | "off") => void } | undefined }));
vi.mock("./chat/AgentSwitchPicker", async (original) => ({
	...await original<typeof import("./chat/AgentSwitchPicker")>(),
	AgentModelPicker: ({ current, agentSwitch, autoCompact }: { current: PickerSource; agentSwitch?: AgentSwitchProps; autoCompact?: typeof modelPicker.autoCompact }) => {
		modelPicker.current = current;
		modelPicker.agentSwitch = agentSwitch;
		modelPicker.autoCompact = autoCompact;
		return null;
	},
}));
vi.mock("./settings/MobileDevicesSection", () => ({ mobileDevicesQueryKey: ["mobile-devices"], fetchDevices: async () => [] }));
vi.mock("./chat/ChatWorkspace", () => ({
	ChatWorkspace: (props: ChatWorkspaceProps) => {
		h.workspace = props;
		return <>{props.draftNotice}</>;
	},
}));
vi.mock("./TaskComposer", () => ({
	useTaskLaunch: () => ({
		launch: h.launch,
		launchFallback: h.launchFallback,
		fallbackAction: h.fallbackAction,
		fallbackLabel: "Create as Terminal UI",
		error: h.error,
		status: h.status,
		errorAction: h.errorAction,
		remoteLoadError: h.remoteLoadError,
		remoteLoadErrorAction: h.remoteLoadErrorAction,
		submitMode: undefined,
		canSubmit: h.canSubmit,
		catalogProjectId: "proj-1",
		launchSnapshot: () => ({ ...h.replay }),
		effectiveInterface: "chat",
		refreshModels: async () => undefined,
		notePreparationUsed: () => undefined,
		preparedSessionId: h.preparedSessionId,
		modelWarning: h.modelWarning,
		modelWarningRetries: h.modelWarningRetries,
		chatModels: h.chatModels,
		turnSettings: { model: h.model, reasoningEffort: "high", approvalMode: h.approvalMode },
		approvalModes: h.approvalModes,
		chooseTurnSettings: h.chooseTurnSettings,
		switchAgent: h.switchAgent,
		autoCompact: h.autoCompact,
		agent: { value: h.harness },
		model: {},
		effort: {},
		showEffort: false,
		renderAgentControl: () => null,
		renderModelControl: () => null,
		renderEffortControl: () => null,
	}),
}));
vi.mock("../hooks/useWorkspaceQuery", () => ({
	useWorkspaceQuery: () => ({ data: h.workspaces }),
	useRemoteWorkspaces: () => ({ data: [] }),
	workspaceQueryKeyForHost: () => ["workspaces"],
}));

const draftScope = { sessionId: "new-chat:local", incarnation: "new-chat:local" };

function renderPage() {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const page = (projectId: string) => <QueryClientProvider client={queryClient}><NewChatPage projectId={projectId} /></QueryClientProvider>;
	const { rerender } = render(page("proj-1"));
	return Object.assign(queryClient, { showProject: (projectId: string) => rerender(page(projectId)), refresh: () => rerender(page("proj-1")) });
}

beforeEach(() => {
	window.localStorage.removeItem("ao.newTask.pendingLaunch.v1");
	h.navigate.mockReset();
	h.launch.mockReset();
	h.launchFallback.mockReset();
	h.chooseTurnSettings.mockReset();
	h.switchAgent.mockReset();
	h.fallbackAction = undefined;
	h.error = undefined;
	h.status = undefined;
	h.errorAction = undefined;
	h.remoteLoadError = undefined;
	h.remoteLoadErrorAction = undefined;
	h.canSubmit = true;
	h.replay = { agent: "codex", model: "gpt-6", effort: "high", approvalMode: undefined, mode: undefined };
	h.workspace = undefined;
	h.harness = "codex";
	h.chatModels = [{ id: "gpt-6", displayName: "GPT-6", default: true }];
	h.model = "gpt-6";
	modelPicker.current = undefined;
	modelPicker.autoCompact = undefined;
	h.autoCompact = undefined;
	h.approvalMode = "auto";
	h.approvalModes = undefined;
	h.modelWarning = undefined;
	h.modelWarningRetries = true;
	h.workspaces = [{ id: "proj-1", name: "Project", kind: "single_repo", sessions: [] }];
	h.preparedSessionId = "";
	window.localStorage.clear();
});

describe("NewChatPage", () => {
	it("offers Retry beside a model notice only when reading the list again can clear it", () => {
		h.modelWarning = "Couldn't load models for Codex.";
		renderPage();
		expect(screen.getByText("Couldn't load models for Codex.")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
		cleanup();
		h.modelWarning = "This project's model, gpt-x, isn't available for Codex.";
		h.modelWarningRetries = false;
		renderPage();
		expect(screen.getByText(/isn't available for Codex/)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
	});
	it("passes the prepared session id as assetSessionId instead of the synthetic draft id", () => {
		const page = renderPage();
		expect(h.workspace?.assetSessionId).toBe("");
		h.preparedSessionId = "proj-1-42";
		page.refresh();
		expect(h.workspace?.assetSessionId).toBe("proj-1-42");
	});

	it("shows a confirmed branch choice as status before the next send", () => {
		h.status = "Branch fix/login selected for your next task.";
		renderPage();
		expect(screen.getByRole("status").textContent).toContain("fix/login");
		expect(screen.queryByRole("alert")).toBeNull();
	});
	it("creates the session on first send and hands its brief to the session chat", async () => {
		let resolve!: (sessionId: string) => void;
		h.launch.mockReturnValue(new Promise<string>((done) => { resolve = done; }));
		const queryClient = renderPage();
		expect(h.workspace?.draftSettings).toBeTruthy();

		let sent!: Promise<unknown>;
		act(() => { sent = Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")); });
		// While the session is created the brief is already the user's turn; only the
		// project picker leaves, and the agent, model, and effort hold still.
		expect(h.workspace?.localEchos).toEqual([expect.objectContaining({ clientMessageId: "cid-1", text: "Fix the build" })]);
		expect(h.workspace?.draftSettings).toEqual(expect.objectContaining({ props: expect.objectContaining({
			harness: "codex",
			settings: { model: "gpt-6", reasoningEffort: "high", approvalMode: "auto" },
		}) }));
		expect(h.workspace?.openingStartedAt).toEqual(expect.any(String));
		await waitFor(() => expect(h.launch).toHaveBeenCalledWith("Fix the build", {
			clientRequestId: "cid-1",
			replay: { agent: "codex", model: "gpt-6", effort: "high", approvalMode: undefined, mode: undefined },
		}));

		await act(async () => {
			resolve("sess-1");
			await sent;
		});
		expect(queryClient.getQueryData(["session-launch-settings", "sess-1"])).toEqual(expect.objectContaining({
			harness: "codex",
			settings: { model: "gpt-6", reasoningEffort: "high", approvalMode: "auto" },
		}));
		expect(queryClient.getQueryData(["session-opening-started", "sess-1"])).toEqual(expect.any(String));
		expect(queryClient.getQueryData(["conversation-local-echos"])).toEqual({
			"sess-1": [expect.objectContaining({ clientMessageId: "cid-1", text: "Fix the build", opening: true })],
		});
		await waitFor(() => expect(h.navigate).toHaveBeenCalledWith({
			to: "/projects/$projectId/sessions/$sessionId",
			params: { projectId: "proj-1", sessionId: "sess-1" },
			replace: true,
		}));
	});

	it("hands a follow-up typed while the session is created to the session's composer", async () => {
		let resolve!: (sessionId: string) => void;
		h.launch.mockReturnValue(new Promise<string>((done) => { resolve = done; }));
		renderPage();
		// The box takes typing while the session is created, as its placeholder says.
		expect(h.workspace?.followUpWhileOpening).toBe(true);
		const takeDraft = vi.fn(() => ({ text: "Also add tests", send: true }));
		h.workspace!.composerRef!.current = { focus: vi.fn(), isEmpty: () => false, setDraft: vi.fn(), takeDraft };

		let sent!: Promise<unknown>;
		act(() => { sent = Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")); });
		await act(async () => {
			resolve("sess-1");
			await sent;
		});

		await waitFor(() => expect(h.navigate).toHaveBeenCalledWith(expect.objectContaining({ params: { projectId: "proj-1", sessionId: "sess-1" } })));
		expect(takeDraft).toHaveBeenCalledOnce();
		expect(takeComposerHandoff("sess-1")).toEqual({ text: "Also add tests", send: true });
	});

	it("keeps a follow-up typed while a refused brief started, below the brief it returns", async () => {
		h.launch.mockRejectedValue(Object.assign(new Error("Agent is not installed"), { name: "TaskCreateError", code: "AGENT_NOT_INSTALLED" }));
		renderPage();
		const setDraft = vi.fn();
		h.workspace!.composerRef!.current = { focus: vi.fn(), isEmpty: () => false, setDraft, takeDraft: () => ({ text: "Also add tests", send: true }) };

		await act(async () => {
			// The composer puts the refused brief back as the send rejects.
			await Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")).catch(() => {
				writeChatComposerText(draftScope, "Fix the build");
			});
		});

		await waitFor(() => expect(setDraft).toHaveBeenCalledWith("Fix the build\n\nAlso add tests"));
		expect(h.navigate).not.toHaveBeenCalled();
		expect(takeComposerHandoff("sess-1")).toBeUndefined();
	});

	it("lists projects most recently active first in the project picker", async () => {
		const user = userEvent.setup();
		h.workspaces = [
			{ id: "idle-1", name: "Idle repo", kind: "single_repo", sessions: [] },
			{ id: "proj-1", name: "Older repo", kind: "single_repo", sessions: [{ id: "s-1", updatedAt: "2026-11-30T00:00:00Z", lastInteractionAt: "2026-11-20T00:00:00Z" }] },
			{ id: "proj-2", name: "Active repo", kind: "single_repo", sessions: [{ id: "s-2", updatedAt: "2026-11-25T00:00:00Z", createdAt: "2026-11-25T00:00:00Z" }] },
		];
		render(<QueryClientProvider client={new QueryClient()}><NewChatPage projectId={STANDALONE_WORKSPACE_ID} /></QueryClientProvider>);
		const tray = h.workspace?.composerTray;
		cleanup();
		render(<QueryClientProvider client={new QueryClient()}>{tray}</QueryClientProvider>);
		await user.click(screen.getByRole("button", { name: "Project: Session" }));
		await screen.findByRole("menuitem", { name: "Older repo" });
		const items = screen.getAllByRole("menuitem");
		const order = [/^Session$/, /^Active repo$/, /^Older repo$/, /^Idle repo$/].map((name) => items.indexOf(screen.getByRole("menuitem", { name })));
		expect(order).toEqual([...order].sort((left, right) => left - right));
	});

	it("takes attachments before a workspace exists and uploads them with the task", async () => {
		h.launch.mockResolvedValue("sess-1");
		renderPage();
		expect(h.workspace?.holdAttachments).toBe(true);
		const files = [{ mimeType: "image/png", data: "iVBORw==", name: "shot.png" }];

		await act(async () => { await h.workspace?.onSend?.("What is this?", files, "cid-1"); });

		expect(h.launch).toHaveBeenCalledWith("What is this?", expect.objectContaining({ clientRequestId: "cid-1", attachments: files }));
	});

	it("takes the session's top bar from the send until the page returns the brief or closes", async () => {
		useUiStore.setState({ newChatSending: false });
		let refuse!: (error: unknown) => void;
		h.launch.mockReturnValueOnce(new Promise<string>((_, fail) => { refuse = fail; }));
		renderPage();
		expect(useUiStore.getState().newChatSending).toBe(false);

		let sent!: Promise<unknown>;
		act(() => { sent = Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")).catch(() => undefined); });
		// Set before the first message paints, so it lands where the session shows it.
		expect(useUiStore.getState().newChatSending).toBe(true);
		await waitFor(() => expect(h.launch).toHaveBeenCalled());
		await act(async () => {
			refuse(Object.assign(new Error("Agent is not installed"), { name: "TaskCreateError", code: "AGENT_NOT_INSTALLED" }));
			await sent;
		});
		expect(useUiStore.getState().newChatSending).toBe(false);

		// Leaving mid-send gives the bar back too.
		h.launch.mockReturnValueOnce(new Promise<string>(() => undefined));
		act(() => { void Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-2")).catch(() => undefined); });
		expect(useUiStore.getState().newChatSending).toBe(true);
		cleanup();
		expect(useUiStore.getState().newChatSending).toBe(false);
	});

	it("returns a refused brief to the composer and restores the selectors", async () => {
		h.launch.mockRejectedValue(Object.assign(new Error("Agent is not installed"), { name: "TaskCreateError", code: "AGENT_NOT_INSTALLED" }));
		renderPage();
		let outcome: unknown;
		await act(async () => {
			outcome = await Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")).catch((error: unknown) => error);
		});
		expect(outcome).toMatchObject({ message: "Agent is not installed", code: "TASK_CREATE_FAILED" });
		expect(h.workspace?.localEchos).toBeUndefined();
		expect(h.workspace?.draftSettings).toBeTruthy();
		expect(h.navigate).not.toHaveBeenCalled();
	});

	it("clears a typed model refusal so the next send uses the reviewed choice", async () => {
		h.launch.mockRejectedValueOnce(Object.assign(new Error("Review the agent default and start again"), { name: "TaskCreateError", code: "UNSUPPORTED_MODEL" }))
			.mockResolvedValueOnce("sess-2");
		renderPage();
		let refusal: unknown;
		await act(async () => {
			refusal = await Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")).catch((error: unknown) => error);
		});
		expect(refusal).toMatchObject({ code: "TASK_CREATE_FAILED" });
		expect(JSON.parse(window.localStorage.getItem("ao.newTask.pendingLaunch.v1") ?? "{}")).toEqual({});
		h.replay = { ...h.replay, model: "agent-default" };
		await act(async () => { await h.workspace?.onSend?.("Fix the build", undefined, "cid-2"); });
		expect(h.launch).toHaveBeenNthCalledWith(2, "Fix the build", expect.objectContaining({
			clientRequestId: "cid-2",
			replay: expect.objectContaining({ model: "agent-default" }),
		}));
	});

	it("shows the new branch input after a primary send conflict", async () => {
		h.launch.mockRejectedValue(new Error("Branch is in use"));
		const page = renderPage();
		await act(async () => {
			await Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")).catch(() => undefined);
		});
		const chooseBranch = vi.fn();
		h.error = "That branch is open in another worktree.";
		h.errorAction = {
			label: "Choose new branch",
			onClick: chooseBranch,
			input: {
				label: "New branch name",
				value: "",
				onChange: (value) => {
					if (h.errorAction?.input) h.errorAction.input.value = value;
					page.refresh();
				},
			},
		};
		act(() => page.refresh());
		expect(screen.getByRole("alert")).toHaveTextContent(h.error);
		const button = screen.getByRole("button", { name: "Choose new branch" });
		expect(button).toBeDisabled();
		fireEvent.change(screen.getByRole("textbox", { name: "New branch name" }), { target: { value: "fix/new-branch" } });
		expect(button).toBeEnabled();
		fireEvent.click(button);
		expect(chooseBranch).toHaveBeenCalledOnce();
	});

	it("keeps only the way out when the composer already shows the refused send's reason", async () => {
		const reason = "This agent is not installed. Open Agents settings to install it, then try again.";
		h.launch.mockRejectedValue(Object.assign(new Error(reason), { name: "TaskCreateError", code: "AGENT_BINARY_NOT_FOUND", status: 400 }));
		const page = renderPage();
		await act(async () => {
			await Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")).catch(() => undefined);
		});
		const openSettings = vi.fn();
		h.error = reason;
		h.errorAction = { label: "Open Agents settings", onClick: openSettings };
		act(() => page.refresh());
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.queryByText(reason)).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Open Agents settings" }));
		expect(openSettings).toHaveBeenCalledOnce();
	});

	it("shows the install action after a primary send reports a missing agent", async () => {
		h.launch.mockRejectedValue(new Error("Agent binary not found"));
		const page = renderPage();
		await act(async () => {
			await Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")).catch(() => undefined);
		});
		const openSettings = vi.fn();
		h.error = "This agent is not installed.";
		h.errorAction = { label: "Open Agent Harnesses", onClick: openSettings };
		act(() => page.refresh());
		expect(screen.getByRole("alert")).toHaveTextContent(h.error);
		fireEvent.click(screen.getByRole("button", { name: "Open Agent Harnesses" }));
		expect(openSettings).toHaveBeenCalledOnce();
	});

	it("offers Harness settings beside the no-agent message", () => {
		const openSettings = vi.fn();
		h.remoteLoadError = "No agent is ready. Set one up in Settings.";
		h.remoteLoadErrorAction = { label: "Open Agent Harnesses", onClick: openSettings };
		renderPage();
		expect(screen.getByRole("alert")).toHaveTextContent(h.remoteLoadError);
		fireEvent.click(screen.getByRole("button", { name: "Open Agent Harnesses" }));
		expect(openSettings).toHaveBeenCalledOnce();
	});

	it("keeps the Harness settings action after a send is refused for having no agent", async () => {
		const openSettings = vi.fn();
		h.canSubmit = false;
		h.remoteLoadError = "No agent is ready. Set one up in Settings.";
		h.remoteLoadErrorAction = { label: "Open Agent Harnesses", onClick: openSettings };
		renderPage();
		let refusal: unknown;
		await act(async () => {
			refusal = await Promise.resolve(h.workspace?.onSend?.("Set up my project", undefined, "cid-1")).catch((error: unknown) => error);
		});
		expect(refusal).toMatchObject({ message: h.remoteLoadError });
		// The composer shows the refused send's reason, so the notice keeps only the action.
		expect(screen.queryByText(h.remoteLoadError)).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Open Agent Harnesses" }));
		expect(openSettings).toHaveBeenCalledOnce();
	});

	it("leaves a lost response uncertain so the composer retries with the same request id", async () => {
		h.launch.mockRejectedValue(new TypeError("Failed to fetch"));
		renderPage();
		let outcome: unknown;
		await act(async () => {
			outcome = await Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")).catch((error: unknown) => error);
		});
		expect(outcome).toBeInstanceOf(TypeError);
		expect(outcome).not.toHaveProperty("code");
		expect(h.navigate).not.toHaveBeenCalled();
	});

	const createError = (message: string, status: number, code?: string) =>
		Object.assign(new Error(message), { name: "TaskCreateError", status, ...(code ? { code } : {}) });

	it.each([
		{ status: 500, code: "internal_error" },
		{ status: 502, code: undefined },
		{ status: 503, code: "unavailable" },
		{ status: 504, code: undefined },
		{ status: 429, code: "rate_limited" },
		{ status: 429, code: undefined },
	])("leaves a $status ($code) answer to a create uncertain, so the composer retries it with the same request id", async ({ status, code }) => {
		// The composer holds the send while it is in flight, as it does in the app.
		prepareChatComposerDelivery(draftScope, { kind: "send", clientMessageId: "cid-1", requestText: "Fix the build", composerText: "Fix the build", attachments: [] });
		h.launch.mockRejectedValue(createError("The daemon could not finish the request.", status, code));
		renderPage();
		let outcome: unknown;
		await act(async () => {
			outcome = await Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")).catch((error: unknown) => error);
		});
		// The error itself, not a final refusal: the composer keeps the send and offers "Retry message safely".
		expect(outcome).toMatchObject({ status });
		expect(outcome).not.toMatchObject({ code: "TASK_CREATE_FAILED" });
		expect(JSON.parse(window.localStorage.getItem("ao.newTask.pendingLaunch.v1") ?? "{}").local).toMatchObject({ clientMessageId: "cid-1" });
		expect(h.navigate).not.toHaveBeenCalled();
	});

	it.each([
		{ status: 400, code: "AGENT_BINARY_NOT_FOUND", message: "This agent is not installed." },
		{ status: 409, code: "BRANCH_ALREADY_EXISTS", message: "Branch already exists." },
		{ status: 422, code: "validation_error", message: "The brief is too long." },
	])("keeps a $status $code refusal final, with its own message", async ({ status, code, message }) => {
		h.launch.mockRejectedValue(createError(message, status, code));
		renderPage();
		let outcome: unknown;
		await act(async () => {
			outcome = await Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")).catch((error: unknown) => error);
		});
		expect(outcome).toMatchObject({ message, code: "TASK_CREATE_FAILED" });
	});

	it("becomes a fresh new chat when it moved to another project during the hand-off", async () => {
		let resolve!: (sessionId: string) => void;
		h.launch.mockReturnValue(new Promise<string>((done) => { resolve = done; }));
		const page = renderPage();
		let sent!: Promise<unknown>;
		act(() => { sent = Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")); });
		await waitFor(() => expect(h.launch).toHaveBeenCalled());
		// The session exists; before the page hands over, a new task opens for another project.
		await act(async () => {
			resolve("sess-1");
			page.showProject("proj-2");
			await sent;
		});
		await waitFor(() => expect(h.workspace?.localEchos).toBeUndefined());
		expect(h.navigate).not.toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ sessionId: "sess-1" }) }));
		expect(h.workspace?.busy).toBe(false);
	});

	it("starts the fallback once when its button is clicked twice", async () => {
		h.fallbackAction = "tui";
		h.launchFallback.mockReturnValue(new Promise<string>(() => undefined));
		writeChatComposerText(draftScope, "Fix the build");
		renderPage();
		const button = screen.getByRole("button", { name: "Create as Terminal UI" });
		act(() => {
			fireEvent.click(button);
			fireEvent.click(button);
		});
		expect(h.launchFallback).toHaveBeenCalledTimes(1);
	});

	it.each(["tui", "bypass-permissions"])("passes the current held files to the %s fallback and waits for preparation", async (fallback) => {
		h.fallbackAction = fallback;
		h.launchFallback.mockResolvedValue("fallback-session");
		writeChatComposerText(draftScope, "Read the attached file");
		renderPage();
		const files = [{ mimeType: "text/plain", data: btoa("hello"), name: "notes.txt" }];
		const removedFile = { mimeType: "image/png", data: "iVBORw==", name: "removed.png" };
		act(() => h.workspace?.onHeldAttachmentsChange?.([...files, removedFile], true));
		const button = screen.getByRole("button", { name: "Create as Terminal UI" });
		expect(button).toBeDisabled();

		act(() => h.workspace?.onHeldAttachmentsChange?.(files, false));
		await act(async () => fireEvent.click(button));
		expect(h.launchFallback).toHaveBeenCalledWith("Read the attached file", expect.any(String), files);
	});

	it("keeps a refused retry on its project and shows why", async () => {
		prepareChatComposerDelivery(draftScope, { kind: "send", clientMessageId: "cid-1", requestText: "Fix the build", composerText: "Fix the build", attachments: [] });
		h.launch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
		renderPage();
		await act(async () => {
			await Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")).catch(() => undefined);
		});
		h.launch.mockRejectedValueOnce(Object.assign(new Error("Claude Code needs you to sign in again."), { name: "TaskCreateError", code: "AGENT_AUTH_REQUIRED" }));
		let outcome: unknown;
		await act(async () => {
			outcome = await Promise.resolve(h.workspace?.onSend?.("Fix the build", undefined, "cid-1")).catch((error: unknown) => error);
		});
		// The composer still holds the first attempt, whose outcome is unknown.
		expect(outcome).toMatchObject({ code: "AGENT_AUTH_REQUIRED" });
		expect(JSON.parse(window.localStorage.getItem("ao.newTask.pendingLaunch.v1") ?? "{}").local).toMatchObject({ clientMessageId: "cid-1", projectId: "proj-1" });
		expect(screen.getByRole("alert")).toHaveTextContent("Claude Code needs you to sign in again.");
	});
});

describe("New chat opened from Report a problem", () => {
	const saveSend = (projectId: string) => window.localStorage.setItem("ao.newTask.pendingLaunch.v1", JSON.stringify({
		local: { clientMessageId: "cid-1", projectId, replay: {}, settings: {} },
	}));
	const renderReport = (projectId: string, report: boolean) => {
		const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const page = (id: string) => <QueryClientProvider client={queryClient}><NewChatPage projectId={id} report={report} /></QueryClientProvider>;
		const { rerender } = render(page(projectId));
		return { queryClient, refresh: () => rerender(page(projectId)) };
	};
	const picker = (queryClient: QueryClient) => {
		render(<QueryClientProvider client={queryClient}>{h.workspace?.composerTray}</QueryClientProvider>);
		return screen.getByRole("button", { name: /^Project: / });
	};
	beforeEach(() => prepareChatComposerDelivery(draftScope, { kind: "send", clientMessageId: "cid-1", requestText: "Fix the build", composerText: "Fix the build", attachments: [] }));

	it.each([
		{ report: true, heading: "What went wrong?" },
		{ report: false, heading: undefined },
	])("overrides the welcome heading only for report mode (report: $report)", ({ report, heading }) => {
		renderReport(STANDALONE_WORKSPACE_ID, report);
		expect(h.workspace?.welcomeHeading).toBe(heading);
	});

	it("stays on Scratchpad with the project picker locked", () => {
		const { queryClient } = renderReport(STANDALONE_WORKSPACE_ID, true);
		expect(picker(queryClient)).toBeDisabled();
		expect(h.navigate).not.toHaveBeenCalled();
	});

	it("leaves the project picker open on a normal new chat", () => {
		const { queryClient } = renderReport(STANDALONE_WORKSPACE_ID, false);
		expect(picker(queryClient)).toBeEnabled();
	});

	it("follows a saved send to its project, still as a report", () => {
		saveSend("proj-1");
		renderReport(STANDALONE_WORKSPACE_ID, true);
		expect(h.navigate).toHaveBeenCalledWith({ to: "/new", search: { project: "proj-1", host: undefined, report: true }, replace: true });
	});

	it("waits for a saved send on its project, then returns to Scratchpad", () => {
		saveSend("proj-1");
		const { refresh } = renderReport("proj-1", true);
		expect(h.navigate).not.toHaveBeenCalled();
		window.localStorage.removeItem("ao.newTask.pendingLaunch.v1");
		refresh();
		expect(h.navigate).toHaveBeenCalledWith({ to: "/new", search: { host: undefined, report: true }, replace: true });
	});

	it("leaves a normal new chat on its project", () => {
		renderReport("proj-1", false);
		expect(h.navigate).not.toHaveBeenCalled();
	});

	it.each([
		{ report: false, left: "keep this" },
		{ report: true, left: `${REPORT_PROBLEM_PROMPT}\n\nkeep this` },
	])("takes the report prompt out only for a normal new chat (report: $report)", ({ report, left }) => {
		window.localStorage.clear();
		writeChatComposerText(draftScope, `${REPORT_PROBLEM_PROMPT}\n\nkeep this`);
		renderReport(STANDALONE_WORKSPACE_ID, report);
		expect(readChatSessionDraft(draftScope).composer.text).toBe(left);
	});
});

describe("New Chat permission menu capabilities", () => {
	it.each([false, true])("offers only Kimi's default with saved template %s", async (saved) => {
		h.harness = "kimi";
		h.approvalMode = "default";
		h.approvalModes = ["default"];
		if (saved) rememberChatSettingsTemplate("kimi", undefined, { options: [
			{ id: "model", name: "Model", category: "model", type: "select", currentValue: "gpt-6", choices: [{ value: "gpt-6", name: "GPT-6" }] },
			{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "auto", choices: [
				{ value: "default", name: "Default", permissionMode: "default" },
				{ value: "auto", name: "Auto", permissionMode: "auto" },
				{ value: "bypass", name: "Bypass", permissionMode: "bypass-permissions" },
			] },
		] });
		const queryClient = renderPage();
		render(<QueryClientProvider client={queryClient}>{h.workspace?.draftSettings}</QueryClientProvider>);
		await userEvent.click(screen.getByRole("button", { name: saved ? "Mode" : "Approval policy for the next turn" }));
		expect(screen.getAllByRole("menuitemradio")).toHaveLength(1);
		expect(screen.getByRole("menuitemradio")).toHaveTextContent("Use agent permissions");
		expect(screen.queryByRole("menuitemradio", { name: /Auto-approve/ })).toBeNull();
		expect(screen.queryByRole("menuitemradio", { name: /Bypass/ })).toBeNull();
	});
	it("does not advertise generic permissions before capability discovery", () => {
		h.harness = "kimi";
		h.approvalModes = [];
		const queryClient = renderPage();
		render(<QueryClientProvider client={queryClient}>{h.workspace?.draftSettings}</QueryClientProvider>);
		expect(screen.queryByRole("button", { name: "Approval policy for the next turn" })).toBeNull();
		expect(screen.queryByText("Auto-approve")).toBeNull();
	});
});

describe("New Chat model menu", () => {
	// This computer's Claude Code defaults to Fable, so its saved bar describes its
	// Default row as Fable 5.2 beside a Fable 5.2 row of its own.
	const rememberLocalClaudeBar = () => rememberChatSettingsTemplate("claude-code", undefined, { options: [
		{ id: "model", name: "Model", category: "model", type: "select", currentValue: "default", choices: [
			{ value: "default", name: "Default (recommended)", description: "Fable 5.2" },
			{ value: "sonnet", name: "Sonnet 5.5" },
			{ value: "fable", name: "Fable 5.2" },
			{ value: "opus", name: "Opus 5.5" },
		] },
	] });
	const catalog: ChatModel[] = [
		{ id: "sonnet", displayName: "Sonnet 5.5", default: true },
		{ id: "fable", displayName: "Fable 5.2", default: false },
		{ id: "opus", displayName: "Opus 5.5", default: false },
	];

	it("asks for Ultracode in the opening message and keeps it on in the session's chat", async () => {
		h.harness = "claude-code";
		h.chatModels = catalog;
		h.model = "sonnet";
		h.launch.mockResolvedValue("sess-1");
		const queryClient = renderPage();
		render(<QueryClientProvider client={queryClient}>{h.workspace?.draftSettings}</QueryClientProvider>);
		expect(modelPicker.current?.ultracode).toBe(false);
		act(() => modelPicker.current?.onToggleUltracode?.(true));

		await act(async () => { await h.workspace?.onSend?.("Fix the build", undefined, "cid-1"); });
		expect(h.launch).toHaveBeenCalledWith("Ultracode:\nFix the build", expect.objectContaining({ clientRequestId: "cid-1" }));
		// The brief shows what was typed; the session's chat starts with Ultracode on.
		expect(h.workspace?.localEchos).toEqual([expect.objectContaining({ text: "Fix the build" })]);
		expect(queryClient.getQueryData(["session-launch-settings", "sess-1"])).toEqual(expect.objectContaining({ ultracode: true }));
	});

	it("offers Claude Code's compaction window before the task starts", () => {
		h.harness = "claude-code";
		h.chatModels = catalog;
		h.model = "sonnet";
		const onChange = vi.fn();
		h.autoCompact = { value: "1m", beforeStart: true, onChange };
		const queryClient = renderPage();
		render(<QueryClientProvider client={queryClient}>{h.workspace?.draftSettings}</QueryClientProvider>);
		expect(modelPicker.autoCompact).toEqual(expect.objectContaining({ kind: "window", value: "1m" }));
		// Nothing is running yet, so the hint does not warn of a restart.
		expect(modelPicker.autoCompact?.title).not.toContain("restarts the agent");
		modelPicker.autoCompact?.onChange("200k");
		expect(onChange).toHaveBeenCalledWith("200k");
	});

	it("keeps the model this computer's agent defaults to in a local task's menu", () => {
		h.harness = "claude-code";
		h.chatModels = catalog;
		h.model = "sonnet";
		rememberLocalClaudeBar();
		const queryClient = renderPage();
		render(<QueryClientProvider client={queryClient}>{h.workspace?.draftSettings}</QueryClientProvider>);
		// Drawn from the agent's saved controls, which a new task can start with.
		expect(h.workspace?.draftSettings).toEqual(expect.objectContaining({ props: { children: expect.objectContaining({
			props: expect.objectContaining({ configOptions: [expect.objectContaining({ id: "model", currentValue: "sonnet" })] }),
		}) } }));
		expect(modelPicker.current?.models.map((model) => [model.id, model.label])).toEqual([
			["sonnet", "Sonnet 5.5"], ["fable", "Fable 5.2"], ["opus", "Opus 5.5"],
		]);
	});

	it("keeps a project-pinned model the account's catalog lacks re-selectable after picking a listed one", () => {
		const note = "Set for this project · Codex doesn't list it for this account";
		h.chatModels = [
			{ id: "gpt-6", displayName: "GPT-6", default: true },
			{ id: "gpt-5.4-mini", displayName: "gpt-5.4-mini", default: false, hint: note },
		];
		h.model = "gpt-5.4-mini";
		const page = renderPage();
		const showBar = () => render(<QueryClientProvider client={page}>{h.workspace?.draftSettings}</QueryClientProvider>);
		showBar();
		expect(modelPicker.current?.modelId).toBe("gpt-5.4-mini");
		expect(modelPicker.current?.models.find((model) => model.id === "gpt-5.4-mini")).toEqual(expect.objectContaining({ hint: note }));
		act(() => modelPicker.current?.onPickModel?.("gpt-6"));
		expect(h.chooseTurnSettings).toHaveBeenLastCalledWith(expect.objectContaining({ model: "gpt-6" }));

		h.model = "gpt-6";
		page.refresh();
		showBar();
		expect(modelPicker.current?.modelId).toBe("gpt-6");
		expect(modelPicker.current?.models.map((model) => model.id)).toEqual(["gpt-6", "gpt-5.4-mini"]);
		act(() => modelPicker.current?.onPickModel?.("gpt-5.4-mini"));
		expect(h.chooseTurnSettings).toHaveBeenLastCalledWith(expect.objectContaining({ model: "gpt-5.4-mini" }));
	});

	it.each([
		{ harness: "agy", model: "gemini-4-neon-high", shownEffort: "high", expectedEffort: undefined },
		{ harness: "cursor", model: "claude-opus-4-7-high", shownEffort: "high", expectedEffort: undefined },
		{ harness: "codex", model: "gpt-6", shownEffort: "high", expectedEffort: "high" },
	])("switches to $harness with effort $expectedEffort when the picker reports shownEffort $shownEffort", ({ harness, model, shownEffort, expectedEffort }) => {
		const page = renderPage();
		render(<QueryClientProvider client={page}>{h.workspace?.draftSettings}</QueryClientProvider>);
		act(() => modelPicker.agentSwitch?.onPendingChange({ harness, model, shownEffort }));
		expect(h.switchAgent).toHaveBeenLastCalledWith(harness, { model, effort: expectedEffort });
	});
});
