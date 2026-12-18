import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aoBridge } from "../../lib/bridge";
import { newChatDraftScope, readChatSessionDraft } from "../../lib/chat-drafts";
import { REPORT_PROBLEM_PROMPT } from "../../lib/report-problem";
import { captureRendererEvent } from "../../lib/telemetry";
import { useUiStore } from "../../stores/ui-store";
import { ReportProblemContent } from "./ReportProblemContent";

const h = vi.hoisted(() => ({ daemonState: "ready", navigate: vi.fn() }));
vi.mock("../../lib/telemetry", async (importOriginal) => ({
	...await importOriginal<typeof import("../../lib/telemetry")>(),
	captureRendererEvent: vi.fn(),
}));
vi.mock("../../lib/shell-context", () => ({ useShell: () => ({ daemonStatus: { state: h.daemonState } }) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => h.navigate }));
function renderReport(active = true) {
	render(<QueryClientProvider client={new QueryClient()}><ReportProblemContent active={active} /></QueryClientProvider>);
}
beforeEach(() => {
	h.daemonState = "ready";
	window.localStorage.clear();
	vi.mocked(captureRendererEvent).mockClear();
	useUiStore.setState({ newTaskRequest: null, settingsModal: { scope: "global", section: "help" } });
});
afterEach(() => vi.restoreAllMocks());
describe("Report a problem", () => {
	it("reports each activation once and does not report while inactive", () => {
		const { rerender } = render(<ReportProblemContent active={false} />);
		expect(captureRendererEvent).not.toHaveBeenCalled();
		rerender(<ReportProblemContent active />);
		expect(captureRendererEvent).toHaveBeenCalledExactlyOnceWith("ao.support.opened");
		rerender(<ReportProblemContent active />);
		expect(captureRendererEvent).toHaveBeenCalledTimes(1);
		rerender(<ReportProblemContent active={false} />);
		rerender(<ReportProblemContent active />);
		expect(captureRendererEvent).toHaveBeenCalledTimes(2);
		expect(captureRendererEvent).toHaveBeenLastCalledWith("ao.support.opened");
	});
	it("opens a standalone agent with the prompt filled in", async () => {
		const launch = vi.spyOn(aoBridge.triage, "launch");
		renderReport(); fireEvent.click(screen.getByRole("button", { name: "Report a problem" }));
		await waitFor(() => expect(useUiStore.getState().newTaskRequest).not.toBeNull());
		expect(launch).not.toHaveBeenCalled();
		expect(useUiStore.getState().newTaskRequest).toMatchObject({ projectId: "__standalone__" });
		expect(readChatSessionDraft(newChatDraftScope()).composer.text).toBe(REPORT_PROBLEM_PROMPT);
		expect(useUiStore.getState().settingsModal).toBeNull();
		expect(captureRendererEvent).toHaveBeenCalledWith("ao.renderer.support_submitted", { destination: "agent", outcome: "succeeded" });
	});
	it("uses Auto terminal fallback when the daemon is down", async () => {
		h.daemonState = "stopped";
		const launch = vi.spyOn(aoBridge.triage, "launch").mockResolvedValue({ ok: false, error: "report.terminalFailed" });
		renderReport(); fireEvent.click(screen.getByRole("button", { name: "Report a problem" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Could not open a terminal. Try again.");
		expect(launch).toHaveBeenCalledWith();
		expect(useUiStore.getState().newTaskRequest).toBeNull();
		expect(captureRendererEvent).toHaveBeenCalledWith("ao.renderer.support_submitted", { destination: "terminal", outcome: "failed" });
	});
	it("reports a successful terminal fallback when the daemon is down", async () => {
		h.daemonState = "stopped";
		vi.spyOn(aoBridge.triage, "launch").mockResolvedValue({ ok: true });
		renderReport(); fireEvent.click(screen.getByRole("button", { name: "Report a problem" }));
		await waitFor(() => expect(captureRendererEvent).toHaveBeenCalledWith("ao.renderer.support_submitted", { destination: "terminal", outcome: "succeeded" }));
	});
	it("keeps settings open when the draft cannot be saved", async () => {
		vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
		renderReport(); fireEvent.click(screen.getByRole("button", { name: "Report a problem" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Could not start the report. Try again.");
		expect(useUiStore.getState().newTaskRequest).toBeNull();
		expect(useUiStore.getState().settingsModal).not.toBeNull();
		expect(captureRendererEvent).toHaveBeenCalledWith("ao.renderer.support_submitted", { destination: "agent", outcome: "failed" });
	});
	it("disables duplicate submission and handles IPC rejection when the daemon is down", async () => {
		h.daemonState = "stopped";
		let reject!: (error: Error) => void;
		vi.spyOn(aoBridge.triage, "launch").mockReturnValue(new Promise((_, fail) => { reject = fail; }));
		renderReport(); fireEvent.click(screen.getByRole("button", { name: "Report a problem" }));
		expect(screen.getByRole("button", { name: "Opening..." })).toBeDisabled();
		reject(new Error("IPC unavailable"));
		expect(await screen.findByRole("alert")).toHaveTextContent("Could not start the report. Try again.");
		expect(screen.getByRole("button", { name: "Report a problem" })).toBeEnabled();
		expect(captureRendererEvent).toHaveBeenCalledWith("ao.renderer.support_submitted", { destination: "terminal", outcome: "failed" });
	});
	it("shows local report and copy diagnostics actions without upstream external links", () => {
		renderReport();
		expect(screen.getByRole("button", { name: "Report a problem" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Copy diagnostics" })).toBeInTheDocument();
		expect(screen.queryByRole("link")).not.toBeInTheDocument();
		expect(screen.getByText("Starts an agent that gathers logs, asks what went wrong and can file the issue for you.")).toBeInTheDocument();
	});
	it("copies redacted local diagnostics to the clipboard", async () => {
		vi.spyOn(aoBridge.app, "getVersion").mockResolvedValue("1.2.3");
		vi.spyOn(aoBridge.daemon, "getStatus").mockResolvedValue({ state: "ready", message: "Failed /Users/alice/repo token=private" });
		const writeText = vi.spyOn(aoBridge.clipboard, "writeText").mockResolvedValue(undefined);
		renderReport();
		fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));
		await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
		const copied = writeText.mock.calls[0][0];
		expect(copied).toContain("App version: 1.2.3");
		expect(copied).toContain("[redacted-local-path]");
		expect(copied).not.toContain("private");
		expect(copied).not.toContain("OrchestratorInc");
		expect(copied).not.toContain("untrivial.ai");
		expect(await screen.findByRole("button", { name: "Diagnostics copied" })).toBeInTheDocument();
		expect(captureRendererEvent).toHaveBeenCalledWith("ao.renderer.support_submitted", { destination: "clipboard", outcome: "succeeded" });
	});
	it("shows an error alert when copying diagnostics fails", async () => {
		vi.spyOn(aoBridge.clipboard, "writeText").mockRejectedValue(new Error("clipboard denied"));
		renderReport();
		fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Could not copy diagnostics. Try again.");
		expect(captureRendererEvent).toHaveBeenCalledWith("ao.renderer.support_submitted", { destination: "clipboard", outcome: "failed" });
	});
});
