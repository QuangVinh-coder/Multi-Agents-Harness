import { useEffect, useId, useState } from "react";
import { ChevronRight } from "@/components/app-icons";
import { useHarnessUnifiedRunMutations, type HarnessUnifiedRun } from "../lib/harness-grant-api";
import { HarnessHttpError } from "../lib/harness-http";
import {
	HarnessTaskRefusal,
	useHarnessTaskUndos,
	useRestoreHarnessTask,
	type HarnessTaskUndo,
} from "../lib/harness-task-undo-api";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Pressable } from "./ui/pressable";

/** The daemon's answer to a start while another run of the project is active. */
const HTTP_CONFLICT = 409;

/** One list of a task: `label` is the heading over the names, `short` follows the number in the closed row. */
type NameList = { label: string; short: string; names: string[] };

/** The lists of a task in the order the Owner needs them: first what is not as it was before the task. */
function nameLists(task: HarnessTaskUndo): NameList[] {
	const restored = task.state === "RESTORED" || task.state === "RESTORE_UNFINISHED";
	const lists: NameList[] = [
		{ label: "Đang bị chương trình khác khóa", short: "đang bị khóa", names: task.filesUnfinished },
		{
			label: restored
				? "Lần hoàn tác trước không trả lại được, vì không có bản sao (tệp bí mật hoặc tệp Git bỏ qua)"
				: "Không trả lại được, vì không có bản sao (tệp bí mật hoặc tệp Git bỏ qua)",
			short: "không trả lại được",
			names: task.filesNotPutBack,
		},
		{ label: "Tệp mới được để nguyên, vì tên giống tệp bí mật", short: "để nguyên", names: task.filesLeft },
		{
			label: restored ? "Đã xóa lại, như bản bị từ chối" : "Đã xóa (tệp mới do việc này tạo)",
			short: restored ? "xóa lại" : "đã xóa",
			names: task.filesRemoved,
		},
		{
			label: restored ? "Đã đưa trở lại theo bản bị từ chối" : "Đã trả lại như trước việc này",
			short: restored ? "đưa trở lại" : "đã trả lại",
			names: task.filesPutBack,
		},
		{ label: "Commit của việc này vẫn còn trong Git", short: "commit còn lại", names: task.commitsLeftBehind },
	];
	return lists.filter((list) => list.names.length > 0);
}

/** What the Owner reads for each state that the daemon reports. */
const STATE_TEXT: Record<HarnessTaskUndo["state"], string> = {
	UNDONE: "Đã hoàn tác",
	UNDO_UNFINISHED: "Hoàn tác chưa xong",
	RESTORED: "Đã khôi phục, chưa được kiểm tra lại",
	RESTORE_UNFINISHED: "Khôi phục chưa xong",
};

/** What happens next, in words the Owner can act on. Empty when the buttons already say it. */
function nextStep(task: HarnessTaskUndo): string {
	switch (task.state) {
		case "UNDO_UNFINISHED":
			return "Lượt chạy tiếp theo sẽ hoàn tác nốt trước khi làm việc. Nếu có tệp bị khóa, hãy đóng chương trình đang mở tệp đó trước.";
		case "RESTORE_UNFINISHED":
			return "Đóng chương trình đang mở tệp, rồi bấm Khôi phục để làm nốt.";
		case "UNDONE":
			if (task.copiesExpired) return "Đã quá thời hạn giữ bản sao, nên không khôi phục được nữa.";
			return task.canRestore ? "" : "Không có tệp nào để khôi phục.";
		case "RESTORED":
			return "";
	}
}

/** Says in plain words why a Restore did not happen. The names of the files stand below it. */
function restoreRefusalText(error: Error): string {
	switch (error instanceof HarnessTaskRefusal ? error.code : "") {
		case "HARNESS_TASK_RESTORE_CONFLICT":
			return "Chưa khôi phục và chưa thay đổi tệp nào: các tệp này đã bị sửa sau khi hoàn tác.";
		case "HARNESS_TASK_FOLDER_BUSY":
			return "Chưa khôi phục: đang có lượt chạy hoặc lượt kiểm tra trong thư mục này. Đợi xong hoặc bấm Dừng, rồi thử lại.";
		case "HARNESS_TASK_FILES_LOCKED":
			return "Khôi phục chưa xong: các tệp này đang bị chương trình khác khóa. Đóng chương trình đó, rồi bấm Khôi phục để làm nốt.";
		case "HARNESS_PROTECTED_BRANCH_LEASE":
			return "Chưa khôi phục: thư mục đang đứng trên nhánh được bảo vệ. Chuyển sang nhánh làm việc, rồi thử lại.";
		case "HARNESS_TASK_NEWER_STANDS":
			return "Chưa khôi phục: một việc làm sau trong cùng thư mục vẫn còn giữ thay đổi của nó.";
		case "HARNESS_TASK_NOT_UNDONE":
		case "HARNESS_TASK_NOT_FOUND":
			return "Không có gì để khôi phục: bản sao của việc này không còn.";
		default:
			return `Chưa khôi phục được: ${error.message}`;
	}
}

/** Says in plain words why "Làm lại" or "Kiểm lại" did not start. */
function replayRefusalText(error: Error): string {
	return error instanceof HarnessHttpError && error.status === HTTP_CONFLICT
		? "Chưa chạy lại được: đang có lượt chạy khác. Đợi xong hoặc bấm Dừng, rồi thử lại."
		: `Chưa chạy lại được: ${error.message}`;
}

/** One file name per line. Long names break, so that the card never gets wider than the screen. */
function FileNames({ names }: { names: string[] }) {
	return (
		<ul className="font-mono text-caption leading-snug text-foreground">
			{names.map((name) => (
				<li key={name} className="wrap-anywhere">
					{name}
				</li>
			))}
		</ul>
	);
}

/**
 * One undone or restored task. Closed, the row says what happened and to how many files; open, it says why and names them.
 *
 * "Khôi phục" is there as long as the daemon can still restore the task, and it starts nothing. "Làm lại" (after an undo)
 * gives the task to its worker again, "Kiểm lại" (after a Restore) has the restored files checked; both replay the task in
 * its run, so they wait until that run has ended. Both are missing while a Restore is unfinished.
 */
function TaskUndoRow({ task, runIsWorking }: { task: HarnessTaskUndo; runIsWorking: boolean }) {
	const [open, setOpen] = useState(false);
	const detailsId = useId();
	const { restore, pending: restoring, isWorking } = useRestoreHarnessTask(task);
	const { replay } = useHarnessUnifiedRunMutations(task.projectId);
	const { reset: forgetRestoreAnswer } = restore;
	const { reset: forgetReplayAnswer } = replay;

	// "A run is active" is no longer true once that run has ended, so the answer must not stay on the screen.
	useEffect(() => {
		if (runIsWorking) return;
		forgetRestoreAnswer();
		forgetReplayAnswer();
	}, [runIsWorking, forgetRestoreAnswer, forgetReplayAnswer]);

	const lists = nameLists(task);
	const summary = [STATE_TEXT[task.state], ...lists.map((list) => `${list.names.length} ${list.short}`)].join(" · ");
	const hint = nextStep(task);
	const refusal = restore.error ?? replay.error;

	const pressRestore = () => {
		if (isWorking()) return;
		forgetReplayAnswer();
		restore.mutate();
	};
	const pressReplay = () => {
		if (replay.isPending) return;
		forgetRestoreAnswer();
		replay.mutate({ batchId: task.batchId, payload: { fromNodeId: task.nodeId, resetDownstream: true } });
	};

	return (
		<li className="py-1" data-testid={`task-undo-${task.nodeId}`} data-state={task.state}>
			<div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
				<Pressable
					aria-expanded={open}
					aria-controls={detailsId}
					className="flex min-h-7 min-w-0 flex-1 basis-48 items-start gap-1.5 rounded-(--radius-control) py-1 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
					onClick={() => setOpen(!open)}
				>
					<ChevronRight
						aria-hidden="true"
						className={cn("mt-0.5 size-3 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-90")}
					/>
					<span className="min-w-0 wrap-anywhere">
						<span className="font-medium text-foreground">{task.title}</span>{" "}
						<span className="text-muted-foreground">{summary}</span>
					</span>
				</Pressable>
				<div className="flex shrink-0 items-center gap-1">
					{task.canRestore ? (
						<Button type="button" size="xs" variant="secondary" disabled={restoring || replay.isPending} onClick={pressRestore}>
							{restoring ? "Đang khôi phục…" : "Khôi phục"}
						</Button>
					) : null}
					{task.state === "RESTORE_UNFINISHED" ? null : (
						<Button
							type="button"
							size="xs"
							variant="secondary"
							disabled={runIsWorking || restoring || replay.isPending}
							onClick={pressReplay}
						>
							{replay.isPending ? "Đang gửi…" : task.state === "RESTORED" ? "Kiểm lại" : "Làm lại"}
						</Button>
					)}
				</div>
			</div>

			{runIsWorking && task.state !== "RESTORE_UNFINISHED" ? (
				<p className="pl-4.5 text-caption text-muted-foreground">Đợi lượt chạy này xong mới chạy lại được.</p>
			) : null}

			{refusal ? (
				<div role="alert" className="space-y-0.5 pl-4.5 text-caption text-destructive">
					<p>{restore.error ? restoreRefusalText(restore.error) : replayRefusalText(refusal)}</p>
					{restore.error instanceof HarnessTaskRefusal && restore.error.files.length > 0 ? (
						<FileNames names={restore.error.files} />
					) : null}
				</div>
			) : null}

			<div id={detailsId} hidden={!open} className="space-y-1.5 pt-0.5 pb-1 pl-4.5">
				{hint ? <p className="text-caption text-foreground">{hint}</p> : null}
				{task.reason ? (
					<p className="wrap-anywhere text-caption text-muted-foreground">Lý do bị từ chối: {task.reason}</p>
				) : null}
				{lists.map((list) => (
					<div key={list.label}>
						<p className="text-caption text-muted-foreground">
							{list.label} ({list.names.length})
						</p>
						<FileNames names={list.names} />
					</div>
				))}
			</div>
		</li>
	);
}

/** The run whose tasks are shown. `run` tells whether it is still working; the buttons that start something wait for that. */
export interface HarnessTaskUndoCardProps {
	projectId: string;
	batchId: string;
	run?: HarnessUnifiedRun | null;
}

/**
 * What the Harness took back in one run, and what the Owner can do about it: bring the rejected version back, have the task
 * done again, or have a restored one checked. It only shows what the daemon has stored and says nothing about a run
 * without undone tasks.
 */
export function HarnessTaskUndoCard({ projectId, batchId, run }: HarnessTaskUndoCardProps) {
	const undos = useHarnessTaskUndos(projectId, batchId);
	const tasks = undos.data ?? [];
	const runIsWorking = run?.status === "RUNNING" || run?.status === "STOPPING";

	if (undos.error) {
		return (
			<p role="alert" className="text-caption text-destructive">
				Chưa đọc được danh sách việc đã hoàn tác: {undos.error.message}
			</p>
		);
	}
	if (tasks.length === 0) return null;
	return (
		<ul
			aria-label="Việc đã hoàn tác"
			className="max-h-64 divide-y divide-border overflow-y-auto border-t border-border text-xs"
			data-testid="harness-task-undo-card"
		>
			{tasks.map((task) => (
				<TaskUndoRow key={task.nodeId} task={task} runIsWorking={runIsWorking} />
			))}
		</ul>
	);
}
