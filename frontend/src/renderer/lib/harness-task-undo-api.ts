import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "../../api/schema";
import { harnessFetch, HarnessHttpError, resolveApiBaseUrl } from "./harness-http";
import { useHarnessEventsSubscription } from "./harness-sse-sync";
import { HARNESS_BATCH_TRACE_QUERY_ROOT, HARNESS_REVIEWS_QUERY_KEY } from "./harness-types";
import { HARNESS_TASK_UNDOS_QUERY_ROOT, HARNESS_V2_ROUTES, harnessTaskUndosQueryKey } from "./harness-unified-types";

/** One task whose files the Harness took back, brought back, or could not finish. Names of files only. */
export type HarnessTaskUndo = components["schemas"]["HarnessloopTaskUndoStatus"];

/** Which task a button is about. */
export type HarnessTaskRef = Pick<HarnessTaskUndo, "projectId" | "batchId" | "nodeId">;

/** The daemon said no to a Restore. `files` are the names it gave as the reason. */
export class HarnessTaskRefusal extends HarnessHttpError {
	readonly code: string;
	readonly files: string[];

	constructor(message: string, status: number, code: string, files: string[]) {
		super(message, status);
		this.name = "HarnessTaskRefusal";
		this.code = code;
		this.files = files;
	}
}

/** Reads from the daemon which tasks of a run are undone or restored. An answer without a list counts as none. */
export async function fetchHarnessTaskUndos(projectId: string, batchId: string): Promise<HarnessTaskUndo[]> {
	const data = await harnessFetch<{ tasks?: HarnessTaskUndo[] }>(HARNESS_V2_ROUTES.taskUndos(projectId, batchId));
	return Array.isArray(data.tasks) ? data.tasks : [];
}

/** The undone and restored tasks of one run, as the daemon has them stored. The daemon's events keep the list current. */
export function useHarnessTaskUndos(projectId: string, batchId: string) {
	const active = Boolean(projectId && batchId);
	useHarnessEventsSubscription(active);
	return useQuery({
		queryKey: harnessTaskUndosQueryKey(projectId, batchId),
		queryFn: () => fetchHarnessTaskUndos(projectId, batchId),
		enabled: active,
	});
}

/**
 * Brings the rejected version of an undone task back into its folder: files that the task had made or changed are there
 * again, files that it had deleted are gone again. Nothing starts by itself, and the files count as not checked until the
 * Owner has them checked.
 *
 * Throws `HarnessTaskRefusal` when the daemon says no: a file was changed after the undo, a run or a review is at work in
 * the folder, the folder is on a protected branch, a later task still stands on top, or the copies are gone. Then no file has
 * changed. Files that another program holds open are the exception: the others are restored already, and the same call goes
 * on with the rest.
 */
export async function restoreHarnessTask({ projectId, batchId, nodeId }: HarnessTaskRef): Promise<void> {
	const response = await fetch(`${resolveApiBaseUrl()}${HARNESS_V2_ROUTES.restoreTask(projectId, batchId, nodeId)}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
	});
	if (response.ok) return;
	const body = (await response.json().catch(() => null)) as {
		code?: unknown;
		message?: unknown;
		details?: { files?: unknown };
	} | null;
	const files = body?.details?.files;
	throw new HarnessTaskRefusal(
		typeof body?.message === "string" && body.message ? body.message : `HTTP ${response.status}`,
		response.status,
		typeof body?.code === "string" ? body.code : "",
		Array.isArray(files) ? files.filter((file): file is string => typeof file === "string") : [],
	);
}

/**
 * Restore of one task. It stays pending until the refreshed list is on the screen, so the button cannot be pressed again
 * while it still shows the old state.
 *
 * WARNING: ask `isWorking` right before starting. `pending` reaches the button only with the next drawing, and a double
 * click is faster than that. The strip and the Trace sheet share both, because they show the same task.
 */
export function useRestoreHarnessTask(task: HarnessTaskRef) {
	const queryClient = useQueryClient();
	const mutationKey = ["harness", "restore-task", task.projectId, task.batchId, task.nodeId] as const;
	const restore = useMutation({
		mutationKey,
		mutationFn: () => restoreHarnessTask(task),
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: HARNESS_TASK_UNDOS_QUERY_ROOT }),
				queryClient.invalidateQueries({ queryKey: HARNESS_BATCH_TRACE_QUERY_ROOT }),
				queryClient.invalidateQueries({ queryKey: HARNESS_REVIEWS_QUERY_KEY }),
			]),
	});
	return {
		restore,
		pending: useIsMutating({ mutationKey }) > 0,
		isWorking: () => queryClient.isMutating({ mutationKey }) > 0,
	};
}
