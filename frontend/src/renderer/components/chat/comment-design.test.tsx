import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_FLASH_MS, clearChatFlash, flashChatMessage } from "../../lib/chat-flash";
import { CHAT_BUBBLE_SHAPE } from "./chatBubble";
import { humanBubbleClass } from "./ChatTimelineItems";

// DESIGN.md rules for chat surfaces: tokens, not one-off hex, radius or leading;
// rows through Pressable; one shared tint flash.

const source = (path: string) => readFileSync(resolve(__dirname, path), "utf8");
const stylesCss = source("../../styles.css");

describe("chat surfaces follow DESIGN.md", () => {
	const files = ["ComposerSuggestMenu.tsx"];

	it.each(files)("%s uses no one-off hex, radius, leading or type size, and no raw <button>", (file) => {
		const text = source(file);
		expect(text).not.toMatch(/#facc15/i);
		expect(text).not.toMatch(/rounded-\[\d/);
		expect(text).not.toMatch(/leading-\[\d/);
		expect(text).not.toMatch(/text-\[\d+(\.\d+)?px\]/);
		expect(text).not.toMatch(/<button\b/);
	});

	it("flashes a target with a background tint, never a ring or glow, and keeps an outline under reduced motion", () => {
		const rule = stylesCss.match(/\[data-chat-flash\]\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(rule).toContain("animation: chat-target-flash");
		const keyframes = stylesCss.match(/@keyframes chat-target-flash\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
		expect(keyframes).toContain("background-color");
		expect(keyframes).not.toContain("box-shadow");
		expect(stylesCss).not.toMatch(/data-mention-focus|data-comment-flash/);
		const reduced = stylesCss.match(/@media \(prefers-reduced-motion: reduce\) \{\s*\[data-chat-flash\] \{([^}]*)\}/)?.[1] ?? "";
		expect(reduced).toContain("animation: none");
		expect(reduced).toContain("outline: 1px solid");
	});

	it("draws a human message in the shared bubble shape", () => {
		for (const shape of CHAT_BUBBLE_SHAPE.split(" ")) {
			expect(humanBubbleClass().split(" ")).toContain(shape);
		}
	});
});

describe("the shared message flash", () => {
	afterEach(() => {
		clearChatFlash();
		vi.useRealTimers();
		document.body.innerHTML = "";
	});

	it("tints a message's bubble when it has one, and the message itself otherwise", () => {
		document.body.innerHTML = '<div id="human"><div class="cursor-chat-human-message">hi</div></div><div id="agent"><p>answer</p></div>';
		const human = document.getElementById("human")!;
		flashChatMessage(human);
		expect(human.querySelector(".cursor-chat-human-message")).toHaveAttribute("data-chat-flash");
		expect(human).not.toHaveAttribute("data-chat-flash");
		const agent = document.getElementById("agent")!;
		flashChatMessage(agent);
		expect(agent).toHaveAttribute("data-chat-flash");
		// One message at a time: the newer flash ended the first.
		expect(human.querySelector("[data-chat-flash]")).toBeNull();
	});

	it("ends after its time", () => {
		vi.useFakeTimers();
		document.body.innerHTML = '<div id="agent"><p>answer</p></div>';
		const agent = document.getElementById("agent")!;
		flashChatMessage(agent);
		vi.advanceTimersByTime(CHAT_FLASH_MS - 1);
		expect(agent).toHaveAttribute("data-chat-flash");
		vi.advanceTimersByTime(1);
		expect(agent).not.toHaveAttribute("data-chat-flash");
	});
});
