import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArtifactRow } from "../lib/artifacts";
import { ArtifactThumbnail } from "./ArtifactThumbnail";

vi.mock("./PdfPreview", () => ({
	PdfPreview: ({ onError, src }: { onError: () => void; src: string }) => <button data-src={src} data-testid="pdf-thumbnail" onClick={onError} type="button" />,
}));

const VERSION = "2026-10-28T10:00:00Z";

function renderThumbnails(rows: ArtifactRow[]) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const wrap = (current: ArtifactRow[]) => (
		<QueryClientProvider client={client}>
			{current.map((row) => <ArtifactThumbnail key={row.path} row={row} />)}
		</QueryClientProvider>
	);
	const view = render(wrap(rows));
	return { ...view, client, rerender: (current: ArtifactRow[]) => view.rerender(wrap(current)) };
}

describe("local video artifact thumbnails", () => {
	const RAW = "http://127.0.0.1:3001/api/v1/sessions/session-1/preview/files/renders/clip.mp4?source=artifact&raw=true";
	const local = (path: string, rawUrl: string): ArtifactRow => ({ path, name: path, kind: "file", updatedAt: VERSION, sessionId: "session-1", sessionTitle: "Local output", rawUrl });

	beforeEach(() => {
		vi.stubGlobal("IntersectionObserver", class {
			constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
			observe() { this.callback([{ isIntersecting: true }]); }
			disconnect() {}
		});
		vi.stubGlobal("ResizeObserver", class {
			observe() {}
			unobserve() {}
			disconnect() {}
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	it.each(["renders/clip.mp4", "take.webm", "screen.mov"])("streams a poster frame for %s with a metadata-only preload", async (path) => {
		const { container } = renderThumbnails([local(path, RAW)]);

		const video = await waitFor(() => {
			const element = container.querySelector("video");
			expect(element).not.toBeNull();
			return element as HTMLVideoElement;
		});
		expect(video).toHaveAttribute("src", RAW);
		expect(video).toHaveAttribute("preload", "metadata");
		expect(video).toHaveAttribute("crossorigin", "anonymous");
		expect(video.muted).toBe(true);
		expect(video).not.toHaveAttribute("controls");
		expect(video).not.toHaveAttribute("autoplay");
		expect(screen.queryByTitle("No preview available")).not.toBeInTheDocument();
	});

	it("falls back to the placeholder when the video cannot be decoded", async () => {
		const { container } = renderThumbnails([local("renders/clip.mp4", RAW)]);

		const video = await waitFor(() => {
			const element = container.querySelector("video");
			expect(element).not.toBeNull();
			return element as HTMLVideoElement;
		});
		fireEvent.error(video);
		expect(await screen.findByTitle("No preview available")).toBeInTheDocument();
		expect(container.querySelector("video")).toBeNull();
	});
});

describe("remote host artifact thumbnails", () => {
	const PROXY = "http://ao-preview-abc123.localhost:4100/report.html?raw=true";
	const remote = (overrides: Partial<ArtifactRow> = {}): ArtifactRow => ({
		path: "report.html",
		name: "report.html",
		kind: "html",
		updatedAt: VERSION,
		sessionId: "session-1",
		sessionTitle: "Remote output",
		hostId: "host-2",
		rawUrl: PROXY,
		...overrides,
	});
	const hostFetch = vi.fn();

	beforeEach(() => {
		// The host's file route is GET-only, as on a real host: a HEAD is refused.
		hostFetch.mockReset().mockImplementation(async (_url: string, init?: RequestInit) => new Response(null, { status: init?.method === "HEAD" ? 405 : 200 }));
		vi.stubGlobal("fetch", hostFetch);
		vi.stubGlobal("IntersectionObserver", class {
			constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
			observe() { this.callback([{ isIntersecting: true }]); }
			disconnect() {}
		});
		vi.stubGlobal("ResizeObserver", class {
			observe() {}
			unobserve() {}
			disconnect() {}
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	it("frames another host's page from its proxy URL in an opaque sandbox, checked with a plain GET", async () => {
		const { container } = renderThumbnails([remote()]);

		const frame = await screen.findByTitle("report.html");
		expect(frame).toHaveAttribute("src", PROXY);
		expect(frame).toHaveAttribute("sandbox", "allow-scripts allow-forms");
		expect(hostFetch).toHaveBeenCalledWith(PROXY, expect.objectContaining({ cache: "no-store" }));
		expect(hostFetch.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "HEAD")).toBe(false);
		fireEvent.load(frame);
		await waitFor(() => expect(container.querySelector("[data-preview-state]")).toHaveAttribute("data-preview-state", "content"));
	});

	it("shows the placeholder, and reports an error, for a page the host does not have", async () => {
		hostFetch.mockImplementation(async () => new Response(null, { status: 404 }));
		const { container } = renderThumbnails([remote()]);

		expect(await screen.findByTitle("No preview available")).toBeInTheDocument();
		expect(container.querySelector("iframe")).toBeNull();
		await waitFor(() => expect(container.querySelector("[data-preview-state]")).toHaveAttribute("data-preview-state", "error"));
	});
});
