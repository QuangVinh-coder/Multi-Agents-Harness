// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ChatFileReference } from "../../shared/chat-file-reference";
import { fileAnnotationRange } from "./file-annotation-open";

const reference: ChatFileReference = {
	id: "ref-1", order: 1, sessionId: "session-1", path: "src/a.ts", source: { kind: "workspace" }, scope: "combined",
	side: "new", line: 2, endLine: 3, truncated: false,
	lines: [{ kind: "add", oldNo: null, newNo: 2, text: "two" }, { kind: "add", oldNo: null, newNo: 3, text: "three" }],
};

describe("fileAnnotationRange", () => {
	it("moves the captured rows by the resolution's offsets", () => {
		const range = fileAnnotationRange(reference, { state: "moved", line: 4, endLine: 5, newLineOffset: 2 });
		expect(range).toMatchObject({ line: 4, endLine: 5 });
		expect(range?.lines.map((row) => row.newNo)).toEqual([4, 5]);
	});

	it("keeps the captured span from the resolved start when the resolution names no end", () => {
		// An end taken from the capture (3) would sit before the moved start (4).
		const range = fileAnnotationRange(reference, { state: "moved", line: 4, newLineOffset: 2 });
		expect(range).toMatchObject({ line: 4, endLine: 5 });
		expect(fileAnnotationRange(reference, { state: "unchanged" })).toMatchObject({ line: 2, endLine: 3 });
	});

	it("opens a changed reference without lines", () => {
		expect(fileAnnotationRange(reference, { state: "changed", path: "src/a.ts" })).toBeUndefined();
	});
});
