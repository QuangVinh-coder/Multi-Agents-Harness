import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetMediaPlayback, mediaPlaybackKey, rememberMediaSource, rememberMediaTime } from "../../lib/media-playback";
import { ArtifactCommentsMedia, ArtifactVideoPlayer } from "./ArtifactCommentsMedia";

/** A 200×100 picture in a 400×400 element: drawn 400×200, 100 px down. */
function stubSizes() {
	vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(200);
	vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(100);
	vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(200);
	vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(100);
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
		const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;
		if (this.dataset.testid === "artifact-comments-media-overlay") return rect(0, 100, 400, 200);
		return rect(0, 0, 0, 0);
	});
}

function stubVideo(duration = 250) {
	const state = { time: 0, paused: true };
	// Its metadata is in: it can seek.
	vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(1);
	vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(duration);
	vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockImplementation(() => state.time);
	vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation((value: number) => { state.time = value; });
	vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => state.paused);
	vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) { state.paused = true; this.dispatchEvent(new Event("pause")); });
	vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) { state.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); });
	return state;
}

beforeEach(() => {
	vi.restoreAllMocks();
	forgetMediaPlayback();
});
afterEach(() => vi.restoreAllMocks());

describe("ArtifactVideoPlayer", () => {
	const key = mediaPlaybackKey("sess-1", "demo.mp4");
	const daemonSrc = "http://127.0.0.1:3500/api/v1/sessions/sess-1/preview/files/demo.mp4?source=artifact&raw=true&v=7";

	it("a click on the frame plays and pauses and never starts a comment; mute and full screen", async () => {
		stubSizes();
		const video = stubVideo(250);
		rememberMediaSource(key, daemonSrc);
		rememberMediaTime(key, 30);
		const requestFullscreen = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { configurable: true, value: requestFullscreen });
		try {
			render(<ArtifactVideoPlayer positionKey={key} src={daemonSrc} title="demo.mp4" />);
			const element = document.querySelector("video")!;
			expect(element.controls).toBe(false);
			act(() => { element.dispatchEvent(new Event("loadedmetadata")); });
			// Back where comment mode (or this viewer) left it.
			expect(video.time).toBe(30);
			const overlay = screen.getByTestId("artifact-comments-media-overlay");
			fireEvent.pointerDown(overlay, { button: 0, clientX: 100, clientY: 150 });
			fireEvent.pointerUp(overlay, { button: 0, clientX: 100, clientY: 150 });
			expect(video.paused).toBe(false);
			// A drag is no box here: it plays or pauses too, and nothing is drawn.
			fireEvent.pointerDown(overlay, { button: 0, clientX: 200, clientY: 200 });
			fireEvent.pointerMove(overlay, { button: 0, clientX: 360, clientY: 260 });
			expect(screen.queryByTestId("artifact-comments-media-draft")).not.toBeInTheDocument();
			fireEvent.pointerUp(overlay, { button: 0, clientX: 360, clientY: 260 });
			expect(video.paused).toBe(true);
			expect(screen.queryByTestId("artifact-comments-timeline-point")).not.toBeInTheDocument();

			await userEvent.click(screen.getByRole("button", { name: "Mute" }));
			expect(element.muted).toBe(true);
			act(() => { element.dispatchEvent(new Event("volumechange")); });
			expect(screen.getByRole("button", { name: "Unmute" })).toBeInTheDocument();
			await userEvent.click(screen.getByRole("button", { name: "Full screen" }));
			expect(requestFullscreen).toHaveBeenCalledTimes(1);
		} finally {
			delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen;
		}
	});
});

describe("artifact video playback, like the app's VideoPlayer", () => {
	it("the viewer's player autoplays at half volume, and stops autoplaying once the person pauses it", () => {
		const view = render(<ArtifactVideoPlayer src="http://127.0.0.1:3500/a.mp4" title="a.mp4" />);
		const video = screen.getByLabelText<HTMLVideoElement>("a.mp4");
		expect(video).toHaveAttribute("autoplay");
		expect(video.volume).toBe(0.5);
		act(() => { video.dispatchEvent(new Event("pause")); });
		view.rerender(<ArtifactVideoPlayer src="http://127.0.0.1:3500/a.mp4" title="a.mp4" />);
		expect(screen.getByLabelText("a.mp4")).not.toHaveAttribute("autoplay");
	});

	it("doesn't start, and pauses if playing, while its view is hidden", () => {
		const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
		try {
			const view = render(<ArtifactVideoPlayer active src="http://127.0.0.1:3500/a.mp4" title="a.mp4" />);
			const video = screen.getByLabelText<HTMLVideoElement>("a.mp4");
			Object.defineProperty(video, "paused", { configurable: true, value: false });
			view.rerender(<ArtifactVideoPlayer active={false} src="http://127.0.0.1:3500/a.mp4" title="a.mp4" />);
			expect(screen.getByLabelText("a.mp4")).toBe(video);
			expect(pause).toHaveBeenCalledTimes(1);
			expect(video).not.toHaveAttribute("autoplay");
		} finally {
			pause.mockRestore();
		}
	});

	it("the comment workspace's video doesn't autoplay, but still pauses when hidden", () => {
		const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
		const props = { kind: "video" as const, onSelect: () => undefined, onSelection: () => undefined, picked: null, selected: null, src: "http://127.0.0.1:3500/a.mp4", threads: [], title: "a.mp4" };
		try {
			const view = render(<ArtifactCommentsMedia {...props} />);
			const video = screen.getByLabelText<HTMLVideoElement>("a.mp4");
			expect(video).not.toHaveAttribute("autoplay");
			Object.defineProperty(video, "paused", { configurable: true, value: false });
			view.rerender(<ArtifactCommentsMedia {...props} active={false} />);
			expect(pause).toHaveBeenCalledTimes(1);
		} finally {
			pause.mockRestore();
		}
	});
});
