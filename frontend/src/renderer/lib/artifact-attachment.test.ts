import { describe, expect, it, vi } from "vitest";
import { artifactMimeType, readArtifactAsFile, type ArtifactReadDeps } from "./artifact-attachment";
import type { ArtifactRow } from "./artifacts";

function deps(overrides: Partial<ArtifactReadDeps> = {}): ArtifactReadDeps {
	return {
		fetch: vi.fn(async () => new Response("local", { headers: { "content-type": "text/csv; charset=utf-8" } })),
		...overrides,
	};
}

const base: ArtifactRow = { path: "out/churn q3.csv", name: "churn q3.csv", kind: "file", updatedAt: "", sessionId: "s1", sessionTitle: "S", rawUrl: "http://127.0.0.1:3000/raw/churn.csv" };

describe("readArtifactAsFile", () => {
	it("reads a local session's file from its daemon", async () => {
		const reader = deps();
		const file = await readArtifactAsFile(base, reader);
		expect(reader.fetch).toHaveBeenCalledWith("http://127.0.0.1:3000/raw/churn.csv", expect.objectContaining({ cache: "no-store" }));
		expect(file.name).toBe("churn q3.csv");
		expect(file.type).toBe("text/csv");
		expect(await file.text()).toBe("local");
	});

	it("reports a daemon refusal", async () => {
		await expect(readArtifactAsFile(base, deps({ fetch: async () => new Response("", { status: 404 }) }))).rejects.toThrow("404");
	});
});

describe("artifactMimeType", () => {
	it("prefers a declared type, else the extension", () => {
		expect(artifactMimeType("a.bin", "image/png")).toBe("image/png");
		expect(artifactMimeType("a.PNG", "application/octet-stream")).toBe("image/png");
		expect(artifactMimeType("notes")).toBe("");
	});
});
