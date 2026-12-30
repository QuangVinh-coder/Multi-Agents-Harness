import { useQuery } from "@tanstack/react-query";
import type { components } from "../../api/schema";
import type { WorkspaceSession } from "../types/workspace";
import { harnessFetch, HarnessHttpError } from "./harness-http";
import { useHarnessEventsSubscription } from "./harness-sse-sync";
import type { HarnessProjectPolicy } from "./harness-studio-types";
import { HARNESS_V2_ROUTES, harnessWorkplaceQueryKey } from "./harness-unified-types";

/** Where the tasks of a project work and who writes there, as the daemon read it from Git for this one answer. */
export type HarnessWorkplace = components["schemas"]["ControllersHarnessWorkplaceResponse"];

/** One folder with the branch that is checked out in it: the project folder, or the copy of one task. */
export type HarnessPlace = Pick<HarnessWorkplace, "folder" | "branch" | "branchState" | "commit"> &
	Partial<Pick<HarnessWorkplace, "uncommittedFiles" | "filesCounted">>;

/**
 * How often the screen asks again. A branch that the user checks out in a terminal shows up after this time at the latest,
 * and at once when the user comes back to the window. Asking makes Git read the whole folder, so it is not done every second.
 */
const WORKPLACE_REFRESH_MS = 10_000;

export function fetchHarnessWorkplace(projectId: string): Promise<HarnessWorkplace> {
	return harnessFetch<HarnessWorkplace>(HARNESS_V2_ROUTES.workplace(projectId));
}

/** The workplace of a project, kept current while the window is visible. */
export function useHarnessWorkplace(projectId?: string, enabled = true) {
	const isActive = enabled && Boolean(projectId);
	useHarnessEventsSubscription(isActive);
	return useQuery({
		queryKey: harnessWorkplaceQueryKey(projectId ?? ""),
		queryFn: () => fetchHarnessWorkplace(projectId ?? ""),
		enabled: isActive,
		refetchInterval: WORKPLACE_REFRESH_MS,
		refetchOnWindowFocus: true,
	});
}

/** The same facts from the project's settings, for the moment in which the workplace itself could not be read. */
export function placeOfPolicy(policy: HarnessProjectPolicy): HarnessPlace {
	const branch = policy.currentBranch?.trim() ?? "";
	const folder = policy.workspacePath?.trim() ?? "";
	if (policy.detachedHead) return { folder, branchState: "detached" };
	if (branch) return { folder, branch, branchState: "named" };
	return { folder, branchState: "unreadable" };
}

/**
 * Where the task of a board card works. It is undefined while that is not known: the workplace is not read yet, the task is
 * closed, or its start has not come so far.
 */
export function placeOfSession(session: WorkspaceSession, workplace?: HarnessWorkplace): HarnessPlace | undefined {
	if (!workplace || session.isTerminated || session.kind === "orchestrator") return undefined;
	const copy = workplace.copies.find((candidate) => candidate.sessionId === session.id);
	if (copy) return copy;
	const isStarting = session.provisionState === "provisioning" || session.provisionState === "failed";
	const waitsForProjectFolder = Boolean(session.provisionSteps?.some((step) => step.id === "folder"));
	if (!workplace.tasksShareFolder || (isStarting && !waitsForProjectFolder)) return undefined;
	return workplace;
}

/** The last part of a path, which is the name a person knows the folder by. */
export function folderNameOf(folder: string): string {
	const parts = folder.split(/[\\/]+/).filter(Boolean);
	return parts[parts.length - 1] ?? "";
}

/** The checked-out branch in words. An unknown branch is called unknown, never replaced by the default branch. */
export function branchTextOf(place?: HarnessPlace): string {
	if (place?.branchState === "named" && place.branch) return place.branch;
	if (place?.branchState === "detached") return place.commit ? `HEAD rời (${place.commit})` : "HEAD rời";
	return "chưa rõ nhánh";
}

/** The number of uncommitted files in words, or nothing when nobody counted them. */
export function fileCountTextOf(place?: HarnessPlace): string {
	if (!place?.filesCounted) return "";
	return `${place.uncommittedFiles ?? 0} file chưa commit`;
}

/** Folder, branch, and file count in one line. */
export function placeSummary(place: HarnessPlace): string {
	return [place.folder, branchTextOf(place), fileCountTextOf(place)].filter(Boolean).join(" · ");
}

/** Why no task that writes can start in this folder now, and what the user can do about it. */
export function noWorkBranchText(place: HarnessPlace): string {
	const whatToDo = "Hãy checkout sang một nhánh làm việc (ví dụ: git switch -c work) rồi chạy lại.";
	if (place.branchState === "named") {
		return `Thư mục ${place.folder} đang đứng trên nhánh được bảo vệ "${place.branch}" nên không task nào được ghi vào đó. ${whatToDo}`;
	}
	if (place.branchState === "detached") {
		return `Thư mục ${place.folder} đang ở trạng thái Detached HEAD (không đứng trên nhánh nào) nên không task nào được ghi vào đó. ${whatToDo}`;
	}
	return `Không đọc được nhánh Git của thư mục ${place.folder} nên không task nào được ghi vào đó. ${whatToDo}`;
}

/** The name of the task or run that a task waits for, or undefined when it does not wait for the project folder. */
export function folderWaitOf(session?: Pick<WorkspaceSession, "provisionState" | "provisionSteps">): string | undefined {
	if (session?.provisionState !== "provisioning") return undefined;
	const wait = session.provisionSteps?.find((step) => step.id === "folder" && step.status === "running");
	if (!wait) return undefined;
	return wait.detail || "task khác";
}

/** What the card of a waiting task says. */
export function folderWaitText(writerName: string): string {
	return `Chờ "${writerName}" xong trong thư mục dự án`;
}

/** Who waits for the project folder and for whom, or nothing when nobody waits. */
export function folderQueueText(workplace?: HarnessWorkplace): string {
	if (!workplace || workplace.waiting.length === 0) return "";
	const waitingNames = workplace.waiting.map((writer) => `"${writer.name}"`).join(", ");
	const workingName = workplace.working ? `"${workplace.working.name}"` : "task đang chạy";
	return `${waitingNames} đang chờ ${workingName} xong trong thư mục dự án, rồi sẽ tự chạy.`;
}

function tasksInCopiesText(details: Record<string, unknown>): string {
	const tasks = Array.isArray(details.tasks) ? (details.tasks as { name?: string; folder?: string }[]) : [];
	const taskNames = tasks.map((task) => `"${task.name ?? ""}" (${task.folder ?? ""})`).join(", ");
	return `Lượt chạy này bị từ chối vì làm việc trong thư mục dự án, còn task sau nằm trong một bản sao riêng: ${taskNames}. Hãy tạo lại task đó mà không đặt nhánh riêng, hoặc bỏ nó khỏi lượt chạy.`;
}

/**
 * The daemon's refusal in the user's language, when a run may not start because of the place where it would work. Every other
 * error gives undefined.
 */
export function workplaceRefusalText(error: unknown): string | undefined {
	if (!(error instanceof HarnessHttpError)) return undefined;
	const details = error.details;
	if (error.code === "HARNESS_PROTECTED_BRANCH_LEASE" && typeof details.folder === "string") {
		return noWorkBranchText(details as unknown as HarnessPlace);
	}
	if (error.code === "HARNESS_TASK_IN_COPY") return tasksInCopiesText(details);
	if (error.code === "HARNESS_INTEGRATION_SESSION_GONE") {
		return "Lượt chạy này có chọn một task tích hợp. Giờ mọi task làm việc lần lượt trong thư mục dự án nên không còn gì để gộp. Hãy bắt đầu một lượt chạy mới không có task tích hợp.";
	}
	return undefined;
}

/** Runs a request of the user's buttons and puts a refusal because of the workplace into the user's language. */
export async function withWorkplaceRefusal<Answer>(request: Promise<Answer>): Promise<Answer> {
	try {
		return await request;
	} catch (error) {
		const refusal = workplaceRefusalText(error);
		if (refusal && error instanceof HarnessHttpError) {
			throw new HarnessHttpError(refusal, error.status, error.code, error.details);
		}
		throw error;
	}
}
