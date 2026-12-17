import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "../stores/ui-store";
import { appShortcutBus } from "../test/app-shortcut-bus";
import type { ProjectSettingsSaveState } from "./ProjectSettingsForm";
import { SettingsDialog } from "./SettingsPageTestHarness";
import { globalSettingsItemsFor, visibleGlobalSettings } from "./settings/settingsCatalog";

vi.mock("./NotificationCenter", () => ({ NotificationCenter: () => <button type="button" aria-label="Notifications" /> }));

const { getMock, putMock, postMock } = vi.hoisted(() => ({
	getMock: vi.fn(),
	putMock: vi.fn(),
	postMock: vi.fn(),
}));

vi.mock("../lib/api-client", () => ({
	apiClient: { GET: getMock, PUT: putMock, POST: postMock },
	apiErrorCode: (error: { code?: string }) => error?.code,
	apiErrorMessage: () => "request failed",
	hasTrustedApiBaseUrl: () => true,
}));

vi.mock("./ProjectSettingsForm", () => ({
	ProjectSettingsForm: ({
		onSaveState,
	}: {
		onSaveState?: (state: ProjectSettingsSaveState) => void;
	}) => (
		<>
			<button
				type="button"
				onClick={() =>
					onSaveState?.({
						phase: "pending",
					})
				}
			>
				Start pending save
			</button>
			<button
				type="button"
				onClick={() =>
					onSaveState?.({
						phase: "failed",
						error: "Display name must be 100 characters or fewer",
					})
				}
			>
				Trigger failed save
			</button>
			<button type="button" onClick={() => onSaveState?.({ phase: "saved" })}>
				Complete save
			</button>
			<button type="button" onClick={() => onSaveState?.({ phase: "pending", dirty: true, unsaveable: true, requestPending: true })}>
				Start request with invalid draft
			</button>
			<button type="button" onClick={() => onSaveState?.({ phase: "saving", dirty: true, unsaveable: true })}>
				Start saving invalid draft
			</button>
		</>
	),
}));

vi.mock("./GlobalSettingsForm", () => ({
	GlobalSettingsForm: ({ focusAgentId, hostId, section }: { focusAgentId?: string; hostId?: string; section: string }) => (
		<>
			<div data-focus-agent={focusAgentId} data-host={hostId} data-testid="global-settings-section">{section}</div>
			{section === "general" ? <div className="settings-row-bar" data-testid="copy-on-select-row"><span>Copy on select</span><button type="button">Toggle copy on select</button></div> : null}
		</>
	),
}));

vi.mock("./ProjectScriptsSettings", () => ({
	ProjectScriptsSettings: ({ projectId }: { projectId: string }) => <div data-testid="project-scripts-settings">{projectId}</div>,
}));

vi.mock("./ProjectInstructionsSettings", () => ({
	ProjectInstructionsSettings: ({ projectId, onSaveState }: { projectId: string; onSaveState?: (state: { phase: string; dirty?: boolean }) => void }) => (
		<div data-testid="project-instructions-settings">
			{projectId}
			<button type="button" onClick={() => onSaveState?.({ phase: "idle", dirty: true })}>Mark instructions dirty</button>
			<button type="button" onClick={() => onSaveState?.({ phase: "saved", dirty: false })}>Mark instructions clean</button>
		</div>
	),
}));

describe("SettingsDialog", () => {
	beforeEach(() => {
		getMock.mockReset().mockResolvedValue({ data: { status: "ok", project: { id: "proj-1", name: "Example", config: { env: { EXISTING: "old" } } } } });
		putMock.mockReset().mockResolvedValue({ data: { status: "ok" } });
		postMock.mockReset().mockResolvedValue({ data: { operationId: "login-1", status: "cancelled" } });
		useUiStore.setState({ developerMode: false, settingsModal: null, navigationGestures: true });
	});

	afterEach(() => vi.restoreAllMocks());

	function settingsTree(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
		return <QueryClientProvider client={queryClient}><SettingsDialog /></QueryClientProvider>;
	}

	function renderSettingsDialog() {
		return render(settingsTree());
	}

	async function swipeSettings(direction: "back" | "forward", target = screen.getByTestId("settings-page")) {
		fireEvent.wheel(target, { deltaX: direction === "back" ? -150 : 150, deltaMode: 0 });
		await act(() => new Promise((resolve) => setTimeout(resolve, 160)));
	}

	it("swipes through visited global sections, then returns to the app", async () => {
		useUiStore.getState().openGlobalSettings();
		renderSettingsDialog();
		await screen.findByTestId("settings-page");
		const sections = within(screen.getByRole("navigation", { name: "Settings sections" })).getAllByRole("button");
		await userEvent.click(sections[1]);
		await userEvent.click(sections[2]);
		await swipeSettings("back");
		expect(sections[1]).toHaveAttribute("aria-current", "page");
		await swipeSettings("forward");
		expect(sections[2]).toHaveAttribute("aria-current", "page");
		await swipeSettings("back");
		await swipeSettings("back");
		expect(sections[0]).toHaveAttribute("aria-current", "page");
		await swipeSettings("back");
		expect(useUiStore.getState().settingsModal).toBeNull();
	});

	it("discards forward section history after a new selection and resets on reopen", async () => {
		useUiStore.getState().openGlobalSettings();
		renderSettingsDialog();
		await screen.findByTestId("settings-page");
		const sections = within(screen.getByRole("navigation", { name: "Settings sections" })).getAllByRole("button");
		await userEvent.click(sections[1]);
		await userEvent.click(sections[2]);
		await swipeSettings("back");
		await userEvent.click(sections[3]);
		await swipeSettings("forward");
		expect(sections[3]).toHaveAttribute("aria-current", "page");
		act(() => { useUiStore.getState().closeSettings(); useUiStore.getState().openGlobalSettings(); });
		await swipeSettings("forward");
		expect(sections[0]).toHaveAttribute("aria-current", "page");
		await swipeSettings("back");
		expect(useUiStore.getState().settingsModal).toBeNull();
	});

	it("swipes through project sections and waits for an in-flight save before leaving", async () => {
		useUiStore.getState().openProjectSettings("proj-1");
		renderSettingsDialog();
		const dialog = await screen.findByRole("dialog");
		await userEvent.click(screen.getByRole("button", { name: "Agents" }));
		await swipeSettings("back", dialog);
		expect(screen.getByRole("button", { name: "General" })).toHaveAttribute("aria-current", "page");
		await swipeSettings("forward", dialog);
		expect(screen.getByRole("button", { name: "Agents" })).toHaveAttribute("aria-current", "page");
		await userEvent.click(screen.getByRole("button", { name: "Start pending save" }));
		await swipeSettings("back", dialog);
		expect(screen.getByRole("button", { name: "Agents" })).toHaveAttribute("aria-current", "page");
		await userEvent.click(screen.getByRole("button", { name: "Complete save" }));
		await swipeSettings("back", dialog);
		await swipeSettings("back", dialog);
		expect(useUiStore.getState().settingsModal).toBeNull();
	});

	it("discards invalid environment drafts when swiping back or forward between sections", async () => {
		useUiStore.getState().openProjectSettings("proj-1");
		renderSettingsDialog();
		const dialog = await screen.findByRole("dialog");
		await userEvent.click(screen.getByRole("button", { name: "Environment" }));
		fireEvent.change(await screen.findByLabelText("Name 1"), { target: { value: "BAD-NAME" } });
		await swipeSettings("back", dialog);
		expect(screen.getByRole("button", { name: "General" })).toHaveAttribute("aria-current", "page");
		await swipeSettings("forward", dialog);
		expect(await screen.findByLabelText("Name 1")).toHaveValue("EXISTING");

		await userEvent.click(screen.getByRole("button", { name: "Agents" }));
		await swipeSettings("back", dialog);
		fireEvent.change(await screen.findByLabelText("Name 1"), { target: { value: "BAD-NAME" } });
		await swipeSettings("forward", dialog);
		expect(screen.getByRole("button", { name: "Agents" })).toHaveAttribute("aria-current", "page");
		await swipeSettings("back", dialog);
		expect(await screen.findByLabelText("Name 1")).toHaveValue("EXISTING");
		expect(putMock).not.toHaveBeenCalled();
	});

	it("closes on a back swipe from the initial section with an invalid environment draft", async () => {
		useUiStore.getState().openProjectSettings("proj-1", { section: "environment" });
		renderSettingsDialog();
		const dialog = await screen.findByRole("dialog");
		fireEvent.change(await screen.findByLabelText("Name 1"), { target: { value: "BAD-NAME" } });
		await swipeSettings("back", dialog);
		expect(useUiStore.getState().settingsModal).toBeNull();
		expect(putMock).not.toHaveBeenCalled();
	});

	it("shows General for a page this project does not offer", async () => {
		useUiStore.getState().openProjectSettings("proj-1", { section: "repositories" });
		renderSettingsDialog();
		await screen.findByRole("dialog");
		expect(await screen.findByRole("button", { name: "General" })).toHaveAttribute("aria-current", "page");
	});

	it.each(["Start request with invalid draft", "Start saving invalid draft"])("blocks swipes for %s", async (saveAction) => {
		useUiStore.getState().openProjectSettings("proj-1");
		renderSettingsDialog();
		const dialog = await screen.findByRole("dialog");
		await userEvent.click(screen.getByRole("button", { name: "Agents" }));
		await swipeSettings("back", dialog);
		await userEvent.click(screen.getByRole("button", { name: saveAction }));
		await swipeSettings("forward", dialog);
		expect(screen.getByRole("button", { name: "General" })).toHaveAttribute("aria-current", "page");
		await swipeSettings("back", dialog);
		expect(useUiStore.getState().settingsModal).not.toBeNull();
	});

	it("offers setup and cleanup through one local Scripts page", async () => {
		useUiStore.getState().openProjectSettings("proj-1");
		renderSettingsDialog();
		await userEvent.click(await screen.findByRole("button", { name: "Scripts" }));
		expect(screen.getByTestId("project-scripts-settings")).toHaveTextContent("proj-1");
		expect(screen.queryByRole("button", { name: "Workspace setup" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Workspace cleanup" })).not.toBeInTheDocument();
	});

	it("gates the local Instructions page behind Developer mode and the Project instructions flag", async () => {
		useUiStore.setState({ developerMode: false, projectInstructions: false });
		useUiStore.getState().openProjectSettings("proj-1", { section: "instructions" });
		renderSettingsDialog();
		expect(await screen.findByRole("button", { name: "Scripts" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Instructions" })).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "General" })).toHaveAttribute("aria-current", "page");

		act(() => useUiStore.setState({ developerMode: true, projectInstructions: true }));
		expect(await screen.findByRole("button", { name: "Instructions" })).toHaveAttribute("aria-current", "page");
		expect(screen.getByTestId("project-instructions-settings")).toHaveTextContent("proj-1");

		// Unsaved drafts stay mounted if the flag is disabled from global settings until saved/cleared.
		await userEvent.click(screen.getByRole("button", { name: "Mark instructions dirty" }));
		act(() => useUiStore.setState({ projectInstructions: false }));
		expect(screen.getByTestId("project-instructions-settings")).toHaveTextContent("proj-1");
		await userEvent.click(screen.getByRole("button", { name: "Mark instructions clean" }));
		expect(screen.queryByTestId("project-instructions-settings")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "General" })).toHaveAttribute("aria-current", "page");
		act(() => useUiStore.setState({ developerMode: false, projectInstructions: false }));
	});

	it("does not dismiss project settings while a save is pending", async () => {
		useUiStore.getState().openProjectSettings("proj-1");
		renderSettingsDialog();

		await userEvent.click(await screen.findByRole("button", { name: "Start pending save" }));
		const closeButton = screen.getByRole("button", { name: "Close settings" });
		await userEvent.click(closeButton);
		expect(useUiStore.getState().settingsModal).toEqual({ scope: "project", projectId: "proj-1" });

		await userEvent.keyboard("{Escape}");
		expect(useUiStore.getState().settingsModal).toEqual({ scope: "project", projectId: "proj-1" });
		await userEvent.click(screen.getByRole("button", { name: "Complete save" }));
		expect(useUiStore.getState().settingsModal).toBeNull();
	});

	it("renders visible error message when project settings save fails", async () => {
		useUiStore.getState().openProjectSettings("proj-1");
		renderSettingsDialog();

		await userEvent.click(await screen.findByRole("button", { name: "Trigger failed save" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Display name must be 100 characters or fewer");
	});

	it("does not offer local environment or workspace scripts for a remote project", async () => {
		useUiStore.setState({ developerMode: true, projectInstructions: true });
		useUiStore.getState().openProjectSettings("proj-1", "box-a");
		renderSettingsDialog();

		expect(await screen.findByRole("button", { name: "Agents" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Instructions" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Scripts" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Environment" })).not.toBeInTheDocument();
		useUiStore.setState({ developerMode: false, projectInstructions: false });
	});

	it("opens the requested global settings page", async () => {
		useUiStore.getState().openGlobalSettings("mobile");
		renderSettingsDialog();

		expect(await screen.findByTestId("global-settings-section")).toHaveTextContent("mobile");
		expect(screen.getByRole("button", { name: "Mobile" })).toHaveAttribute("data-active", "true");
	});

	it("scrolls to and briefly highlights the setting a deep link names", async () => {
		const original = Element.prototype.scrollIntoView;
		const scrollIntoView = vi.fn();
		Element.prototype.scrollIntoView = scrollIntoView;
		try {
			useUiStore.getState().openGlobalSettings("general", { focusSetting: "Copy on select" });
			renderSettingsDialog();

			const row = await screen.findByTestId("copy-on-select-row");
			await vi.waitFor(() => expect(row).toHaveClass("settings-focus-target"));
			expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
			await vi.waitFor(() => expect(row).not.toHaveClass("settings-focus-target"), { timeout: 3_000 });
		} finally {
			Element.prototype.scrollIntoView = original;
		}
	});

	it("searches settings from the rail, opens a hit's page on its row, and clears on the first Escape", async () => {
		useUiStore.getState().openGlobalSettings("mobile");
		renderSettingsDialog();
		await screen.findByTestId("global-settings-section");

		const field = screen.getByRole("combobox", { name: "Search settings" });
		await userEvent.type(field, "copy on sel");
		expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
		const hit = within(screen.getByRole("listbox", { name: "Matching settings" })).getAllByRole("option")[0];
		expect(hit).toHaveTextContent("Copy on selectGeneral");
		expect(field).toHaveAttribute("aria-activedescendant", hit.id);

		await userEvent.keyboard("{Enter}");
		expect(await screen.findByTestId("global-settings-section")).toHaveTextContent("general");
		await vi.waitFor(() => expect(screen.getByTestId("copy-on-select-row")).toHaveClass("settings-focus-target"));

		await userEvent.keyboard("{Escape}");
		expect(field).toHaveValue("");
		expect(screen.getByRole("navigation", { name: "Settings sections" })).toBeInTheDocument();
		expect(useUiStore.getState().settingsModal).not.toBeNull();
		// The hit was a visit, so Back returns to the page the search started on.
		await swipeSettings("back");
		expect(screen.getByTestId("global-settings-section")).toHaveTextContent("mobile");

		await userEvent.type(field, "zzzz");
		expect(screen.getByRole("status")).toHaveTextContent("No matching settings");
	});

	it("clears a rail search query on Escape from a page control before closing Settings", async () => {
		useUiStore.getState().openGlobalSettings("general");
		renderSettingsDialog();
		await screen.findByTestId("global-settings-section");

		const field = screen.getByRole("combobox", { name: "Search settings" });
		await userEvent.type(field, "copy on sel{Enter}");
		screen.getByRole("button", { name: "Toggle copy on select" }).focus();

		await userEvent.keyboard("{Escape}");
		expect(field).toHaveValue("");
		expect(useUiStore.getState().settingsModal).not.toBeNull();

		await userEvent.keyboard("{Escape}");
		expect(useUiStore.getState().settingsModal).toBeNull();
	});

	it("shows Remote hosts without Developer mode even while the connection switch is off", async () => {
		useUiStore.setState({ developerMode: false, remoteHosts: false });
		useUiStore.getState().openGlobalSettings("remoteHosts");
		renderSettingsDialog();

		expect(await screen.findByTestId("global-settings-section")).toHaveTextContent("remoteHosts");
		expect(screen.getByRole("button", { name: "Remote hosts" })).toHaveAttribute("data-active", "true");
	});

	it("opens Agents, where accounts live, and forwards its agent focus target", async () => {
		useUiStore.getState().openGlobalSettings("harness", { focusAgentId: "claude-code" });
		renderSettingsDialog();

		const form = await screen.findByTestId("global-settings-section");
		expect(form).toHaveTextContent("harness");
		expect(form).toHaveAttribute("data-focus-agent", "claude-code");
		expect(screen.getByRole("button", { name: "Agents" })).toHaveAttribute("data-active", "true");
		// Accounts are on each harness's Account tab; there is no page of their own.
		expect(screen.queryByRole("button", { name: "Accounts" })).toBeNull();
	});

	it("forwards the remote host from a Manage agents action to Agents", async () => {
		useUiStore.getState().openGlobalSettings("harness", { focusAgentId: "codex", hostId: "box-a" });
		renderSettingsDialog();
		const form = await screen.findByTestId("global-settings-section");
		expect(form).toHaveAttribute("data-focus-agent", "codex");
		expect(form).toHaveAttribute("data-host", "box-a");
	});

	it("does not replay the Agents focus target after navigating away during the same modal opening", async () => {
		useUiStore.getState().openGlobalSettings("harness", { focusAgentId: "claude-code" });
		renderSettingsDialog();
		expect(await screen.findByTestId("global-settings-section")).toHaveAttribute("data-focus-agent", "claude-code");

		await userEvent.click(screen.getByRole("button", { name: "General" }));
		await userEvent.click(screen.getByRole("button", { name: "Agents" }));

		expect(screen.getByTestId("global-settings-section")).not.toHaveAttribute("data-focus-agent");
	});

	it("mounts dialog chrome before the selected settings form", async () => {
		useUiStore.getState().openGlobalSettings("general");
		renderSettingsDialog();

		expect(screen.getByTestId("settings-dialog-body-pending")).toBeInTheDocument();
		expect(screen.queryByTestId("global-settings-section")).not.toBeInTheDocument();
		expect(await screen.findByTestId("global-settings-section")).toHaveTextContent("general");
	});

	it("does not expose Downloads as a standalone settings page", async () => {
		useUiStore.getState().openGlobalSettings("browserProfiles");
		renderSettingsDialog();

		expect(await screen.findByTestId("global-settings-section")).toHaveTextContent("browserProfiles");
		expect(screen.queryByRole("button", { name: "Downloads" })).not.toBeInTheDocument();
	});

	it("opens Diagnostics as its own page, and leaves it out of the whole-settings view", async () => {
		useUiStore.setState({ developerMode: true, diagnostics: true });
		useUiStore.getState().openGlobalSettings("diagnostics");
		renderSettingsDialog();

		expect(await screen.findByTestId("global-settings-section")).toHaveTextContent("diagnostics");
		expect(screen.getByRole("button", { name: "Diagnostics" })).toBeInTheDocument();
		// The live monitor is a page of its own: the aggregate view never mounts it.
		expect(globalSettingsItemsFor("all", { diagnostics: true }).map((item) => item.id)).not.toContain("diagnostics");
		expect(visibleGlobalSettings({ diagnostics: true }).map((item) => item.id)).toContain("diagnostics");
	});

	it("hides Diagnostics until its toggle is on in Developer mode, falling back to General if asked for", async () => {
		useUiStore.setState({ developerMode: true, diagnostics: false });
		useUiStore.getState().openGlobalSettings("diagnostics");
		renderSettingsDialog();

		expect(await screen.findByTestId("global-settings-section")).toHaveTextContent("general");
		expect(screen.queryByRole("button", { name: "Diagnostics" })).not.toBeInTheDocument();
		expect(visibleGlobalSettings({ diagnostics: false }).map((item) => item.id)).not.toContain("diagnostics");
	});

	it("lists Connectors only in Developer mode", () => {
		const ids = (developerMode: boolean) => visibleGlobalSettings({ developerMode, diagnostics: false }).map((item) => item.id);
		expect(ids(false)).not.toContain("connectors");
		expect(ids(true)).toContain("connectors");
	});

	it("hides Diagnostics outside Developer mode even with its toggle left on", async () => {
		useUiStore.setState({ developerMode: false, diagnostics: true });
		useUiStore.getState().openGlobalSettings("diagnostics");
		renderSettingsDialog();

		expect(await screen.findByTestId("global-settings-section")).toHaveTextContent("general");
		expect(screen.queryByRole("button", { name: "Diagnostics" })).not.toBeInTheDocument();
	});

	it("renders inside the page and closes from Escape or Back", async () => {
		useUiStore.getState().openGlobalSettings("general");
		renderSettingsDialog();

		expect(await screen.findByTestId("settings-page")).toBeInTheDocument();
		await userEvent.keyboard("{Escape}");
		await vi.waitFor(() => expect(useUiStore.getState().settingsModal).toBeNull());

		useUiStore.getState().openGlobalSettings("general");
		await screen.findByRole("button", { name: "Back" });
		const sections = within(screen.getByRole("navigation", { name: "Settings sections" })).getAllByRole("button");
		await userEvent.click(sections[1]);
		await userEvent.click(sections[2]);
		// Closing returns to the page immediately, even with section history.
		await userEvent.click(screen.getByRole("button", { name: "Back" }));
		await vi.waitFor(() => expect(useUiStore.getState().settingsModal).toBeNull());
	});

	it("does not close when Escape is handled by a portaled nested menu", async () => {
		useUiStore.getState().openGlobalSettings("general");
		renderSettingsDialog();

		await screen.findByTestId("settings-page");
		const nestedMenu = document.createElement("div");
		nestedMenu.setAttribute("role", "menu");
		const nestedItem = document.createElement("button");
		nestedItem.setAttribute("role", "menuitem");
		nestedMenu.append(nestedItem);
		document.body.append(nestedMenu);
		nestedItem.focus();
		fireEvent.keyDown(nestedItem, { key: "Escape" });
		expect(useUiStore.getState().settingsModal).not.toBeNull();
		nestedMenu.remove();

		fireEvent.keyDown(screen.getByTestId("settings-page"), { key: "Escape" });
		await vi.waitFor(() => expect(useUiStore.getState().settingsModal).toBeNull());
	});

	it("stays open when Escape cancels an inline edit inside it", async () => {
		useUiStore.getState().openGlobalSettings("browserProfiles");
		renderSettingsDialog();

		const dialog = await screen.findByTestId("settings-page");
		const inlineEdit = document.createElement("input");
		inlineEdit.setAttribute("data-settings-inline-edit", "");
		dialog.append(inlineEdit);
		inlineEdit.focus();
		fireEvent.keyDown(inlineEdit, { key: "Escape" });
		expect(useUiStore.getState().settingsModal).not.toBeNull();
		inlineEdit.remove();

		fireEvent.keyDown(screen.getByTestId("settings-page"), { key: "Escape" });
		await vi.waitFor(() => expect(useUiStore.getState().settingsModal).toBeNull());
	});

	it("closes from Escape when a Harness focus target has not moved focus inside", async () => {
		useUiStore.getState().openGlobalSettings("harness", { focusAgentId: "stale-agent" });
		renderSettingsDialog();

		await screen.findByTestId("settings-page");
		document.body.focus();
		fireEvent.keyDown(document.body, { key: "Escape" });
		await vi.waitFor(() => expect(useUiStore.getState().settingsModal).toBeNull());
	});

	describe("section navigation chords", () => {
		type Listener = () => void;
		const listeners: Record<string, Set<Listener>> = {};
		const channels = ["onPreviousSessionShortcut", "onNextSessionShortcut", "onPreviousTabShortcut", "onNextTabShortcut"] as const;
		const fire = (channel: (typeof channels)[number]) => act(() => [...(listeners[channel] ?? [])].forEach((listener) => listener()));
		const navButtons = () => within(screen.getByRole("navigation", { name: "Settings sections" })).getAllByRole("button");
		const activeIndex = () => navButtons().findIndex((button) => button.getAttribute("aria-current") === "page");
		const jump = (index?: number) => act(() => appShortcutBus.emit({ id: "jump-to-session", index }));

		beforeEach(() => {
			for (const channel of channels) {
				listeners[channel] = new Set();
				(window.ao!.app as unknown as Record<string, unknown>)[channel] = (listener: Listener) => {
					listeners[channel].add(listener);
					return () => listeners[channel].delete(listener);
				};
			}
		});

		it.each([
			["onNextSessionShortcut", 1],
			["onNextTabShortcut", 1],
			["onPreviousSessionShortcut", -1],
			["onPreviousTabShortcut", -1],
		] as const)("%s steps the global section list and wraps", async (channel, direction) => {
			useUiStore.getState().openGlobalSettings();
			renderSettingsDialog();
			await screen.findByRole("navigation", { name: "Settings sections" });
			const count = navButtons().length;
			expect(count).toBeGreaterThan(2);
			const start = activeIndex();
			expect(start).toBe(0);
			fire(channel);
			expect(activeIndex()).toBe((start + direction + count) % count);
			// A full lap lands back on the starting section.
			for (let i = 1; i < count; i += 1) fire(channel);
			expect(activeIndex()).toBe(start);
		});

		it("jumps to the Nth section and ignores an out-of-range or missing index", async () => {
			useUiStore.getState().openGlobalSettings();
			renderSettingsDialog();
			await screen.findByRole("navigation", { name: "Settings sections" });
			jump(2);
			expect(activeIndex()).toBe(2);
			jump(999);
			expect(activeIndex()).toBe(2);
			jump();
			expect(activeIndex()).toBe(2);
			jump(0);
			expect(activeIndex()).toBe(0);
		});

		it("stands down for project settings, which are a dialog without these chords", async () => {
			useUiStore.getState().openProjectSettings("proj-1");
			renderSettingsDialog();
			await screen.findByRole("navigation", { name: "Settings sections" });
			for (const channel of channels) expect(listeners[channel].size).toBe(0);
		});

		it("does not listen while settings are closed, and unsubscribes when they close", async () => {
			renderSettingsDialog();
			for (const channel of channels) expect(listeners[channel].size).toBe(0);
			act(() => useUiStore.getState().openGlobalSettings());
			for (const channel of channels) expect(listeners[channel].size).toBe(1);
			act(() => useUiStore.getState().closeSettings());
			for (const channel of channels) expect(listeners[channel].size).toBe(0);
		});
	});
});
