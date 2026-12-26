import { describe, expect, it } from "vitest";
import type { WorkspaceSession } from "../types/workspace";
import { HarnessHttpError } from "./harness-http";
import {
	branchTextOf,
	fileCountTextOf,
	folderNameOf,
	folderQueueText,
	folderWaitOf,
	noWorkBranchText,
	placeOfSession,
	placeSummary,
	withWorkplaceRefusal,
	type HarnessWorkplace,
} from "./harness-workplace";

const shop: HarnessWorkplace = {
	projectId: "shop",
	folder: "D:\\Work\\Shop",
	tasksShareFolder: true,
	branch: "work",
	branchState: "named",
	uncommittedFiles: 7,
	filesCounted: true,
	waiting: [],
	copies: [{ sessionId: "shop-9", folder: "C:\\Users\\me\\.ao\\worktrees\\shop-9", branch: "ao/shop-9/root", branchState: "named" }],
};

function task(change: Partial<WorkspaceSession>): WorkspaceSession {
	return { id: "shop-1", kind: "worker", workspaceId: "shop", ...change } as WorkspaceSession;
}

describe("the words for a workplace", () => {
	it("names folder, branch, and file count, and calls unknown what is unknown", () => {
		expect(placeSummary(shop)).toBe("D:\\Work\\Shop · work · 7 file chưa commit");
		expect(folderNameOf("D:\\Work\\Shop\\")).toBe("Shop");
		expect(folderNameOf("/home/me/shop")).toBe("shop");
		expect(branchTextOf({ folder: "", branchState: "unreadable" })).toBe("chưa rõ nhánh");
		expect(branchTextOf({ folder: "", branchState: "detached", commit: "1a2b3c4" })).toBe("HEAD rời (1a2b3c4)");
		expect(fileCountTextOf({ ...shop, uncommittedFiles: 0 })).toBe("0 file chưa commit");
		expect(fileCountTextOf({ ...shop, filesCounted: false })).toBe("");
	});

	it("says why no task may write: protected branch, detached HEAD, unreadable branch", () => {
		expect(noWorkBranchText({ ...shop, branch: "main" })).toContain('nhánh được bảo vệ "main"');
		expect(noWorkBranchText({ ...shop, branch: undefined, branchState: "detached" })).toContain("Detached HEAD");
		expect(noWorkBranchText({ ...shop, branch: undefined, branchState: "unreadable" })).toContain("Không đọc được nhánh Git");
	});
});

describe("where the task of a card works", () => {
	it("is the project folder, or the task's own copy", () => {
		expect(placeOfSession(task({}), shop)?.folder).toBe("D:\\Work\\Shop");
		expect(placeOfSession(task({ id: "shop-9" }), shop)?.branch).toBe("ao/shop-9/root");
	});

	it("stays open while nobody knows it", () => {
		expect(placeOfSession(task({}), undefined)).toBeUndefined();
		expect(placeOfSession(task({ isTerminated: true }), shop)).toBeUndefined();
		expect(placeOfSession(task({ provisionState: "provisioning" }), shop)).toBeUndefined();
		expect(placeOfSession(task({}), { ...shop, tasksShareFolder: false })).toBeUndefined();
	});

	it("is known already while the task waits for the project folder", () => {
		const waiting = task({
			provisionState: "provisioning",
			provisionSteps: [{ id: "folder", status: "running", detail: "Shop prices" }],
		});
		expect(placeOfSession(waiting, shop)?.branch).toBe("work");
		expect(folderWaitOf(waiting)).toBe("Shop prices");
		expect(folderWaitOf(task({ provisionState: "ready", provisionSteps: waiting.provisionSteps }))).toBeUndefined();
	});
});

describe("the queue in front of the project folder", () => {
	it("names everybody who waits and the one they wait for", () => {
		const text = folderQueueText({
			...shop,
			working: { name: "Shop prices", sessionId: "shop-1" },
			waiting: [{ name: "Shop cart", sessionId: "shop-2" }, { name: "run quick", batchId: "unified-quick-1" }],
		});
		expect(text).toBe('"Shop cart", "run quick" đang chờ "Shop prices" xong trong thư mục dự án, rồi sẽ tự chạy.');
		expect(folderQueueText({ ...shop, working: { name: "Shop prices" } })).toBe("");
	});
});

describe("the daemon's refusals in the user's language", () => {
	const refusedWith = (code: string, details: Record<string, unknown>) =>
		withWorkplaceRefusal(Promise.reject(new HarnessHttpError("english text", 409, code, details)));

	it("names the branch, the tasks in copies, and the integration task", async () => {
		await expect(
			refusedWith("HARNESS_PROTECTED_BRANCH_LEASE", { folder: "D:\\Work\\Shop", branch: "main", branchState: "named" }),
		).rejects.toThrow('Thư mục D:\\Work\\Shop đang đứng trên nhánh được bảo vệ "main"');
		await expect(
			refusedWith("HARNESS_TASK_IN_COPY", { tasks: [{ sessionId: "shop-9", name: "Old cart", folder: "C:\\copy" }] }),
		).rejects.toThrow('"Old cart" (C:\\copy)');
		await expect(refusedWith("HARNESS_INTEGRATION_SESSION_GONE", {})).rejects.toThrow("task tích hợp");
	});

	it("leaves every other error as it is", async () => {
		await expect(refusedWith("HARNESS_RUN_BUSY", {})).rejects.toThrow("english text");
		await expect(withWorkplaceRefusal(Promise.reject(new Error("offline")))).rejects.toThrow("offline");
		await expect(withWorkplaceRefusal(Promise.resolve("started"))).resolves.toBe("started");
	});
});
