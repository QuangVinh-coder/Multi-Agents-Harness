import type { ChatFileReference, FileAnnotationRange, FileAnnotationResolution } from "../../shared/chat-file-reference";

/**
 * The lines a resolved reference reveals: its captured rows moved by the
 * resolution's offsets. A changed reference opens its file without them.
 */
export function fileAnnotationRange(reference: ChatFileReference, resolution: FileAnnotationResolution): FileAnnotationRange | undefined {
	if (resolution.state === "changed") return undefined;
	// Without an end, the range keeps its captured span from its resolved start.
	const line = resolution.line ?? reference.line;
	return {
		...reference,
		line,
		endLine: resolution.endLine ?? line + (reference.endLine - reference.line),
		lines: reference.lines.map((row) => ({
			...row,
			oldNo: row.oldNo == null ? null : row.oldNo + (resolution.oldLineOffset ?? 0),
			newNo: row.newNo == null ? null : row.newNo + (resolution.newLineOffset ?? 0),
		})),
		requestKey: 0,
	};
}
