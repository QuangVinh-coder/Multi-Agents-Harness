import { recordArtifactOpened } from "../lib/opened-artifacts";
import { Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ChevronLeft, Code2, Eye, FolderOpen, Maximize2, MessageSquarePlus, Minimize2, SquareTerminal, ZoomIn, ZoomOut } from "@/components/app-icons";
import { isInlineArtifactUrl } from "../../shared/agent-page-url";
import type { OpenArtifactsTargetId } from "../../shared/editor-handoff";
import { useOpenSessionArtifacts } from "../hooks/useEditorHandoff";
import { useHostServesMediaVersions, useRestoreArtifactVersion } from "../hooks/useArtifactVersions";
import { useArtifactFileChanges } from "../hooks/useArtifactFileChanges";
import { useFileAnnotation } from "../hooks/useFileAnnotation";
import { sessionArtifactFileQueryOptions } from "../hooks/useSessionWorkspaceFiles";
import type { ArtifactMenuAction, ArtifactMenuActions } from "../lib/artifact-menu";
import { ArtifactScrollMemory, ArtifactScrollMemoryContext, useArtifactScrollRestore } from "../lib/artifact-scroll-memory";
import { ArtifactZoomContext, ArtifactZoomController, MAX_ARTIFACT_ZOOM, MIN_ARTIFACT_ZOOM, ZOOM_CONTROLS_REVEAL_PX, applyZoomShortcut, useArtifactZoomState, useArtifactZoomTarget, wheelZoomFactor, zoomShortcut } from "../lib/artifact-zoom";
import { useArtifactFrameEscape } from "../lib/artifact-escape";
import { aoBridge } from "../lib/bridge";
import { fileMediaKind } from "../lib/file-media";
import { isMacPlatform, isWindowsPlatform } from "../lib/platform";
import { artifactKey, type ArtifactRow } from "../lib/artifacts";
import { isArchivedSession } from "../lib/standalone-archive";
import { LOCAL_HOST, sessionUiKey } from "../lib/hosts";
import { cn } from "../lib/utils";
import { useUiStore, type RememberedArtifactsView, type ScrollPosition } from "../stores/ui-store";
import type { SessionArtifact, WorkspaceSession } from "../types/workspace";
import { AppBrowserLinkContext } from "./AppLink";
import { ArtifactActionsMenu } from "./ArtifactActionsMenu";
import { artifactAtPath, deliverableArtifacts } from "../../../../packages/shared/artifacts/deliverables";
import { ARTIFACT_VIEW_IN_CHAT_EVENT, LocalArtifactCommentsBar, LocalArtifactCommentsButton } from "./artifact-comments/LocalArtifactComments";
import { useArtifactCommentQueue, useQueuedArtifactAnnotation } from "../hooks/useArtifactCommentQueue";
import { artifactCommentsKey, useArtifactCommentsStore } from "../stores/artifact-comments-store";
import { LocalArtifactPageComments } from "./artifact-comments/LocalArtifactPageComments";
import { ArtifactGalleryCard } from "./ArtifactGalleryCard";
import { ArtifactFindScope } from "./ArtifactFindScope";
import { ArtifactFileView } from "./ArtifactFileView";
import { ArtifactHistoryMenu, ArtifactVersionPreview } from "./ArtifactHistory";
import { ArtifactPageFrame } from "./ArtifactPageFrame";
import { HostArtifactFrame } from "./ArtifactThumbnail";
import { Button } from "./ui/button";
import { DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator } from "./ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { BrowserIcon } from "./icons";
import { FileAnnotationComposer, PanelMessage } from "./WorkspaceDiffView";
import { GridSpacer, useVirtualGridRows } from "../hooks/useVirtualGridRows";

export type ArtifactOpenRequest = { feedback?: boolean; key: number; path: string };

// How long a failed open or copy stays in the header.
const ERROR_CLEAR_MS = 5_000;

// Audio, PDF and Mermaid files take no inline element/region comments.
const NO_COMMENTS_FILE = /\.(aac|flac|m4a|mp3|oga|ogg|opus|wav|pdf|mmd|mermaid)$/i;

function supportsLocalArtifactComments(path: string): boolean {
	return !NO_COMMENTS_FILE.test(path);
}

/** The session's artifacts, newest first. */
function sortedArtifacts(artifacts: SessionArtifact[]): SessionArtifact[] {
	return [...artifacts].sort(
		(a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) || a.path.localeCompare(b.path),
	);
}

/** What the view shows when it mounts. */
type InitialArtifactsView = {
	path: string | null;
	awaited: boolean;
	htmlSource: boolean;
	previewVersion: number | null;
	zoom?: number;
	scroll?: ScrollPosition;
	requestKey?: number;
	/** The file was kept unlisted because the list was still loading: it shows once listed, or goes when the list settles without it. */
	untilListed?: boolean;
};

/**
 * The view as the session last left it, so the tab and the session come back
 * as they were: the same file, page or source, version, zoom and scroll. An
 * open request made while the view was away (a Summary or chat link) wins. A
 * file renamed meanwhile is found by the path it had; one deleted meanwhile
 * leaves the list showing, unless the list is still loading.
 */
export function initialArtifactsView(
	memory: RememberedArtifactsView | undefined,
	request: ArtifactOpenRequest | null | undefined,
	files: readonly SessionArtifact[] | undefined,
	listPending = false,
): InitialArtifactsView {
	if (request && request.key !== memory?.requestKey) {
		return { path: request.path, awaited: true, htmlSource: false, previewVersion: null, requestKey: request.key };
	}
	const list: InitialArtifactsView = { path: null, awaited: false, htmlSource: false, previewVersion: null, requestKey: memory?.requestKey };
	if (!memory) return list;
	if (memory.path === null) return { ...list, scroll: memory.scroll };
	const listed = artifactAtPath(files, memory.path);
	if (!listed && !memory.awaited && !listPending) return list;
	const renamed = listed !== undefined && listed.path !== memory.path;
	return {
		path: listed?.path ?? memory.path,
		awaited: Boolean(memory.awaited) && !listed,
		htmlSource: Boolean(memory.htmlSource),
		// A saved version belongs to the path it was saved under.
		previewVersion: renamed ? null : memory.previewVersion ?? null,
		zoom: memory.zoom,
		scroll: memory.scroll,
		requestKey: memory.requestKey,
		untilListed: !listed && !memory.awaited,
	};
}

function fileManagerName(): string {
	return isMacPlatform() ? "Finder" : isWindowsPlatform() ? "File Explorer" : "File Manager";
}

function terminalName(): string {
	return isWindowsPlatform() ? "Command Prompt" : "Terminal";
}

/** Opens the session's artifact directory in the file manager or a terminal. */
function OpenArtifactsFolderButtons({ sessionId }: { sessionId: string }) {
	const { t } = useTranslation();
	const open = useOpenSessionArtifacts();
	const resetOpen = open.reset;
	useEffect(() => {
		if (!open.error) return;
		const timer = setTimeout(resetOpen, ERROR_CLEAR_MS);
		return () => clearTimeout(timer);
	}, [open.error, resetOpen]);
	const targets: { id: OpenArtifactsTargetId; label: string; icon: typeof FolderOpen }[] = [
		{ id: "file-manager", label: t("editor.openInTarget", { name: fileManagerName() }), icon: FolderOpen },
		{ id: "terminal", label: t("editor.openInTarget", { name: terminalName() }), icon: SquareTerminal },
	];
	return (
		<>
			{open.error ? (
				<span className="min-w-0 truncate text-caption text-destructive" role="alert" title={open.error.message}>
					{open.error.message}
				</span>
			) : null}
			{targets.map(({ id, label, icon: Icon }) => (
				<Tooltip key={id}>
					<TooltipTrigger asChild>
						<Button
							aria-label={label}
							disabled={open.isPending}
							onClick={() => open.mutate({ sessionId, targetId: id })}
							size="icon-sm"
							type="button"
							variant="ghost"
						>
							<Icon aria-hidden="true" className="size-icon-sm" />
						</Button>
					</TooltipTrigger>
					<TooltipContent side="bottom">{label}</TooltipContent>
				</Tooltip>
			))}
		</>
	);
}

// The zoom toolbar fades out this long after the last zoom or pointer visit.
const ZOOM_CONTROLS_IDLE_MS = 1_500;

/**
 * The open artifact's zoom, floating over the bottom of the preview: out, the
 * level (which resets to fit), and in. Shown while the artifact can zoom, and
 * only while in use: it appears when a file opens, on any zoom (pinch, its
 * buttons or the shortcuts), when the pointer nears the bottom edge (over a
 * local framed page, the page reports that through the controller), and when
 * the pointer reaches its own spot, then fades out once idle. Hover or
 * keyboard focus keeps it up.
 */
function ArtifactZoomControls({ controller }: { controller: ArtifactZoomController }) {
	const { t } = useTranslation();
	const { available, zoom } = useArtifactZoomState(controller);
	const toolbarRef = useRef<HTMLDivElement>(null);
	const hideTimer = useRef<number | undefined>(undefined);
	const [shown, setShown] = useState(true);
	const [held, setHeld] = useState(false);
	const reveal = useCallback(() => {
		setShown(true);
		window.clearTimeout(hideTimer.current);
		hideTimer.current = window.setTimeout(() => setShown(false), ZOOM_CONTROLS_IDLE_MS);
	}, []);
	useEffect(() => () => window.clearTimeout(hideTimer.current), []);
	useEffect(() => {
		if (available) reveal();
	}, [available, reveal, zoom]);
	useEffect(() => {
		const area = toolbarRef.current?.parentElement;
		if (!available || !area) return;
		const onPointerMove = (event: PointerEvent) => {
			if (area.getBoundingClientRect().bottom - event.clientY <= ZOOM_CONTROLS_REVEAL_PX) reveal();
		};
		area.addEventListener("pointermove", onPointerMove);
		const unsubscribe = controller.onReveal(reveal);
		return () => {
			area.removeEventListener("pointermove", onPointerMove);
			unsubscribe();
		};
	}, [available, controller, reveal]);
	if (!available) return null;
	const visible = shown || held;
	const release = () => {
		setHeld(false);
		reveal();
	};
	const controls = [
		{ label: t("artifacts.zoomOut"), icon: ZoomOut, disabled: zoom <= MIN_ARTIFACT_ZOOM, onClick: () => controller.step(-1) },
		{ label: t("artifacts.zoomIn"), icon: ZoomIn, disabled: zoom >= MAX_ARTIFACT_ZOOM, onClick: () => controller.step(1) },
	];
	const button = ({ label, icon: Icon, disabled, onClick }: (typeof controls)[number]) => (
		<Tooltip key={label}>
			<TooltipTrigger asChild>
				<Button aria-label={label} disabled={disabled} onClick={onClick} size="icon-sm" type="button" variant="quiet">
					<Icon aria-hidden="true" className="size-icon-sm" />
				</Button>
			</TooltipTrigger>
			<TooltipContent side="top">{label}</TooltipContent>
		</Tooltip>
	);
	return (
		<div
			aria-label={t("artifacts.zoom")}
			className={cn(
				"absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-px rounded-lg border border-(--color-border-overlay) bg-overlay p-0.5 text-popover-foreground shadow-(--shadow-popover)",
				"transition-opacity duration-(--duration-normal) ease-out motion-reduce:transition-none",
				// Hidden, it still takes the pointer: hovering where it sits brings it
				// back, even over a framed page whose own pointer moves never reach here.
				!visible && "opacity-0",
			)}
			data-state={visible ? "visible" : "hidden"}
			onBlur={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) release();
			}}
			onFocus={() => setHeld(true)}
			onPointerEnter={() => setHeld(true)}
			onPointerLeave={release}
			ref={toolbarRef}
			role="group"
		>
			{button(controls[0])}
			<Tooltip>
				<TooltipTrigger asChild>
					<Button aria-label={t("artifacts.resetZoom")} className="min-w-10 px-1 tabular-nums" onClick={() => controller.reset()} size="sm" type="button" variant="quiet">
						{Math.round(zoom * 100)}%
					</Button>
				</TooltipTrigger>
				<TooltipContent side="top">{t("artifacts.resetZoom")}</TooltipContent>
			</Tooltip>
			{button(controls[1])}
		</div>
	);
}

/**
 * The open file's view actions, in its name menu ahead of the file actions:
 * an HTML artifact's page or source, the file view's display modes and
 * actions (Edit, Add feedback), Open in AO Browser, and History. The menu
 * mounts this each time it opens, so it reads the file view's current actions.
 * The file actions always follow, so every group ends with a separator.
 */
function ArtifactViewMenuItems({ fileActions, history, onOpenInAOBrowser, page }: {
	fileActions: ArtifactMenuActions;
	history: ReactNode;
	onOpenInAOBrowser?: () => void;
	page?: { showingSource: boolean; onShowSource: (source: boolean) => void };
}) {
	const { t } = useTranslation();
	const actions = fileActions.current;
	const modes = actions.filter((action) => action.mode);
	const others = actions.filter((action) => !action.mode);
	const groups: { key: string; node: ReactNode }[] = [];
	if (page) {
		groups.push({ key: "page", node: (
			<DropdownMenuRadioGroup onValueChange={(value) => page.onShowSource(value === "source")} value={page.showingSource ? "source" : "page"}>
				<DropdownMenuRadioItem value="page"><Eye aria-hidden="true" />{t("files.rendered")}</DropdownMenuRadioItem>
				<DropdownMenuRadioItem value="source"><Code2 aria-hidden="true" />{t("chat.render.viewSource")}</DropdownMenuRadioItem>
			</DropdownMenuRadioGroup>
		) });
	}
	if (modes.length > 1) {
		groups.push({ key: "modes", node: (
			<DropdownMenuRadioGroup
				onValueChange={(value) => modes.find((mode) => mode.id === value)?.onSelect()}
				value={modes.find((mode) => mode.mode?.checked)?.id ?? ""}
			>
				{modes.map((mode) => (
					<DropdownMenuRadioItem disabled={mode.disabled} key={mode.id} value={mode.id}>{mode.icon}{mode.label}</DropdownMenuRadioItem>
				))}
			</DropdownMenuRadioGroup>
		) });
	}
	if (others.length > 0 || onOpenInAOBrowser) {
		groups.push({ key: "actions", node: (
			<>
				{others.map((action: ArtifactMenuAction) => (
					<DropdownMenuItem disabled={action.disabled} key={action.id} onSelect={action.onSelect}>{action.icon}{action.label}</DropdownMenuItem>
				))}
				{onOpenInAOBrowser ? (
					<DropdownMenuItem onSelect={onOpenInAOBrowser}><BrowserIcon aria-hidden="true" />{t("inspector.openInAOBrowser")}</DropdownMenuItem>
				) : null}
			</>
		) });
	}
	if (history) groups.push({ key: "history", node: history });
	// Each group ends with a separator from the file actions after it, so a menu
	// with none of these starts straight at the file actions.
	return groups.map(({ key, node }) => (
		<Fragment key={key}>
			{node}
			<DropdownMenuSeparator />
		</Fragment>
	));
}

// Full screen covers the whole app window; Markdown keeps its shared reading layout.
const FULLSCREEN_FRAME_CLASS =
	"fixed inset-0 z-overlay flex flex-col bg-background outline-none";
// The window's macOS traffic lights sit over the overlay's header unless the
// window itself is full screen.
const FULLSCREEN_MAC_HEADER_CLASS = "min-h-traffic-light-clearance pl-(--size-titlebar-cluster-left) [html[data-native-fullscreen]_&]:min-h-9 [html[data-native-fullscreen]_&]:pl-1";
const INLINE_FRAME_CLASS = "flex h-full min-h-0 flex-col outline-none";

/**
 * The open artifact's viewer, in the inspector or full screen. It renders
 * into one node that moves between its inspector slot and a window overlay,
 * so an edit in progress survives the switch. Escape leaves full screen, also
 * from inside a framed page, whose keys main reports.
 */
function ArtifactViewerFrame({
	children,
	fullscreen,
	label,
	onEngagedChange,
	onExitFullscreen,
	onKeyDown,
}: {
	children: ReactNode;
	fullscreen: boolean;
	label: string;
	/** Told whether the viewer is under the pointer or holds focus, also inside a framed page. */
	onEngagedChange?: (engaged: boolean) => void;
	onExitFullscreen: () => void;
	/** Keys pressed with focus in the viewer, which stays the same node in and out of full screen. */
	onKeyDown?: (event: KeyboardEvent) => void;
}) {
	const [frame] = useState(() => {
		const element = document.createElement("div");
		element.tabIndex = -1;
		return element;
	});
	const slotRef = useRef<HTMLDivElement>(null);
	const switchedRef = useRef(false);
	useLayoutEffect(() => () => frame.remove(), [frame]);
	useEffect(() => {
		if (!onKeyDown) return;
		frame.addEventListener("keydown", onKeyDown);
		return () => frame.removeEventListener("keydown", onKeyDown);
	}, [frame, onKeyDown]);
	useEffect(() => {
		if (!onEngagedChange) return;
		let hovered = false;
		try {
			hovered = frame.matches(":hover");
		} catch {
			// A DOM without :hover support starts unhovered.
		}
		let reported: boolean | undefined;
		// A framed page that takes focus leaves the iframe as this document's activeElement.
		const update = () => {
			const engaged = hovered || frame.contains(document.activeElement);
			if (engaged === reported) return;
			reported = engaged;
			onEngagedChange(engaged);
		};
		const enter = () => { hovered = true; update(); };
		const leave = () => { hovered = false; update(); };
		// Focus settles after focusout and window blur, so read it a tick later.
		const later = () => window.setTimeout(update, 0);
		frame.addEventListener("pointerenter", enter);
		frame.addEventListener("pointerleave", leave);
		frame.addEventListener("focusin", update);
		frame.addEventListener("focusout", later);
		window.addEventListener("blur", later);
		update();
		return () => {
			frame.removeEventListener("pointerenter", enter);
			frame.removeEventListener("pointerleave", leave);
			frame.removeEventListener("focusin", update);
			frame.removeEventListener("focusout", later);
			window.removeEventListener("blur", later);
			onEngagedChange(false);
		};
	}, [frame, onEngagedChange]);
	useLayoutEffect(() => {
		frame.className = fullscreen ? FULLSCREEN_FRAME_CLASS : INLINE_FRAME_CLASS;
		if (fullscreen) {
			// A dialog role also hides the native Browser view and gives the
			// overlay solid surfaces in a translucent window.
			frame.setAttribute("role", "dialog");
			frame.setAttribute("aria-modal", "true");
			frame.setAttribute("aria-label", label);
			frame.dataset.state = "open";
			document.body.append(frame);
		} else {
			for (const name of ["role", "aria-modal", "aria-label", "data-state"]) frame.removeAttribute(name);
			slotRef.current?.append(frame);
		}
		// Moving the node drops focus; after a switch it lands on the frame.
		if (switchedRef.current || fullscreen) frame.focus({ preventScroll: true });
		switchedRef.current = true;
	}, [frame, fullscreen, label]);
	useEffect(() => {
		if (!fullscreen) return;
		// Escape from a menu or dialog opened over the artifact is theirs.
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented || !frame.contains(event.target as Node)) return;
			event.preventDefault();
			onExitFullscreen();
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [frame, fullscreen, onExitFullscreen]);
	useArtifactFrameEscape(fullscreen, () => frame, onExitFullscreen);
	return (
		<div className="h-full min-h-0" ref={slotRef} role="tabpanel">
			{createPortal(children, frame)}
		</div>
	);
}

/**
 * The open artifact's content: the live file, or a saved version in its place
 * while a saved version is being previewed. The live file stays mounted underneath, so
 * an edit in progress survives a look at an earlier version.
 */
function ArtifactViewerBody({
	active,
	artifact,
	commentButton = false,
	feedbackRequestKey,
	initialEditing,
	htmlSource,
	hostId,
	onFeedbackRequestConsumed,
	onPreviewVersion,
	previewVersion,
	readOnly,
	noFeedback = false,
	sessionId,
	toolbarHost,
	onEditingChange,
	menuActions,
	zoomController,
}: {
	/** False while the view is hidden: a video pauses then. */
	active: boolean;
	artifact: SessionArtifact;
	/** The header shows the local Comments button, so selecting the file's text comments only in comment mode. */
	commentButton?: boolean;
	feedbackRequestKey?: number;
	initialEditing?: boolean;
	htmlSource: boolean;
	hostId?: string;
	onFeedbackRequestConsumed?: (key: number) => void;
	onPreviewVersion: (version: number | null) => void;
	previewVersion: number | null;
	readOnly: boolean;
	/** Offers no feedback to the worker, as for an archived session's files. */
	noFeedback?: boolean;
	sessionId: string;
	toolbarHost: HTMLElement | null;
	onEditingChange?: (editing: boolean) => void;
	/** The view's zoom, applied by whichever of the file or its page is showing. */
	zoomController: ArtifactZoomController;
	/** The header's file menu, which the shown file view fills with its actions. */
	menuActions: ArtifactMenuActions;
}) {
	const restore = useRestoreArtifactVersion({ hostId, path: artifact.path, rawUrl: artifact.rawUrl, sessionId });
	const previewing = previewVersion !== null;
	const media = fileMediaKind(artifact.path);
	// Another host's page has no inline origin here; it is framed from its proxy's artifact origin, sandboxed.
	const remotePage = artifact.kind === "html" && hostId && hostId !== LOCAL_HOST ? artifact.rawUrl : undefined;
	const page = remotePage ?? (artifact.kind === "html" && artifact.inlineUrl && isInlineArtifactUrl(artifact.inlineUrl) ? artifact.inlineUrl : undefined);
	const showingPage = Boolean(page) && !htmlSource && !previewing;
	// An error from one version's restore does not belong to the next one looked at.
	const resetRestore = restore.reset;
	useEffect(() => resetRestore(), [previewVersion, resetRestore]);
	const artifactOrigin = useMemo(() => {
		try {
			return artifact.rawUrl ? new URL(artifact.rawUrl).origin : undefined;
		} catch {
			return undefined;
		}
	}, [artifact.rawUrl]);
	return (
		<div className="flex h-full min-h-0">
			<div className="relative min-h-0 min-w-0 flex-1">
				{/* A hidden video or audio file would go on playing under the version shown. */}
				{previewing && media ? null : <div className={cn("h-full", (previewing || showingPage) && "hidden")}>
					<ArtifactZoomContext.Provider value={previewing || showingPage ? null : zoomController}>
					<ArtifactFileView
						active={active}
						artifactName={artifact.name}
						initialEditing={initialEditing}
						feedbackRequestKey={showingPage ? undefined : feedbackRequestKey}
						hostId={hostId}
						onFeedbackRequestConsumed={onFeedbackRequestConsumed}
						path={artifact.path}
						rawUrl={artifact.rawUrl}
						readOnly={readOnly}
						noFeedback={noFeedback}
						commentsElsewhere={showingPage}
						commentButton={commentButton && !previewing && !htmlSource}
						sessionId={sessionId}
						toolbarHost={previewing || showingPage ? null : toolbarHost}
						menuActions={previewing || showingPage ? undefined : menuActions}
						onEditingChange={onEditingChange}
					/>
					</ArtifactZoomContext.Provider>
				</div>}
				{showingPage && page && noFeedback ? (
					<ArtifactZoomContext.Provider value={zoomController}>
						{remotePage ? (
							<HostArtifactPageFrame key={`${page}:${artifact.updatedAt}`} title={artifact.name} url={page} />
						) : (
							<ArtifactPageFrame key={`${page}:${artifact.updatedAt}`} src={page} title={artifact.name} />
						)}
					</ArtifactZoomContext.Provider>
				) : showingPage && page ? (
					<ArtifactZoomContext.Provider value={zoomController}>
						<ArtifactPageFeedback
							active={active}
							feedbackRequestKey={feedbackRequestKey}
							hostId={hostId}
							menuActions={menuActions}
							name={artifact.name}
							onFeedbackRequestConsumed={onFeedbackRequestConsumed}
							path={artifact.path}
							sessionId={sessionId}
						>
							{remotePage ? (
								<HostArtifactPageFrame key={`${page}:${artifact.updatedAt}`} title={artifact.name} url={page} />
							) : (
								<ArtifactPageFrame key={`${page}:${artifact.updatedAt}`} src={page} title={artifact.name} />
							)}
						</ArtifactPageFeedback>
					</ArtifactZoomContext.Provider>
				) : null}
				{previewing ? (
					<ArtifactVersionPreview
						active={active}
						artifactOrigin={artifactOrigin}
						hostId={hostId}
						onBack={() => onPreviewVersion(null)}
						onRestore={readOnly ? undefined : () => {
							if (previewVersion !== null) restore.mutate({ version: previewVersion }, { onSuccess: () => onPreviewVersion(null) });
						}}
						path={artifact.path}
						rawUrl={artifact.rawUrl}
						restoreError={restore.isError ? restore.error.message : undefined}
						restoring={restore.isPending}
						sessionId={sessionId}
						version={previewVersion}
					/>
				) : null}
			</div>
		</div>
	);
}

/**
 * A rendered page with whole-file feedback for its worker, for an HTML
 * artifact shown as its page. The framed page is in another origin, so
 * feedback is on the file, not a selection in it.
 */
function ArtifactPageFeedback({
	active = true,
	children,
	feedbackRequestKey,
	hostId,
	menuActions,
	name,
	onFeedbackRequestConsumed,
	path,
	noFeedback = false,
	sessionId,
}: {
	/** False while the view is hidden: it then holds no chat focus, so the chat sends none of its comments. */
	active?: boolean;
	children: ReactNode;
	feedbackRequestKey?: number;
	hostId?: string;
	/** The header's file menu, which takes the feedback action. */
	menuActions: ArtifactMenuActions;
	name: string;
	onFeedbackRequestConsumed?: (key: number) => void;
	path: string;
	/** Offers no feedback to the worker, as for an archived session's files. */
	noFeedback?: boolean;
	sessionId: string;
}) {
	const { t } = useTranslation();
	const boxes = useFileAnnotation(sessionId, { hostId, source: name });
	// The page's comments, on its elements or the whole file, wait with the file's others until sent.
	const local = !noFeedback;
	const queue = useArtifactCommentQueue({ focused: active && local, hostId, name, path, sessionId });
	const annotation = useQueuedArtifactAnnotation(boxes, queue, local);
	const pageRef = useRef<HTMLDivElement>(null);
	// Comment mode ends with the page.
	const queueKey = queue.key;
	useEffect(() => () => {
		if (useArtifactCommentsStore.getState().pickingFor === queueKey) useArtifactCommentsStore.getState().setPicking(null);
	}, [queueKey]);
	const begin = annotation.begin;
	useEffect(() => {
		if (feedbackRequestKey === undefined) return;
		if (!noFeedback) begin({ path, side: "file", surface: "focused" });
		onFeedbackRequestConsumed?.(feedbackRequestKey);
	}, [feedbackRequestKey, onFeedbackRequestConsumed, path]);
	const feedbackLabel = t("files.addFeedback");
	useLayoutEffect(() => {
		if (noFeedback) return;
		menuActions.current = [{ id: "feedback", label: feedbackLabel, icon: <MessageSquarePlus aria-hidden="true" />, onSelect: () => begin({ path, side: "file", surface: "focused" }) }];
		return () => { menuActions.current = []; };
	}, [begin, feedbackLabel, menuActions, noFeedback, path]);
	const target = annotation.targets.find((item) => item.surface !== "review" && item.path === path && item.side === "file" && item.line == null && item.quote == null && item.element == null);
	return (
		<div className="relative flex h-full min-h-0 flex-col">
			{target && !noFeedback ? <FileAnnotationComposer annotation={annotation} target={target} /> : null}
			<div className="relative min-h-0 flex-1 overflow-hidden" ref={pageRef}>{children}</div>
			{local ? <LocalArtifactPageComments annotation={annotation} path={path} queue={queue} wrapperRef={pageRef} /> : null}
			{local ? <LocalArtifactCommentsBar queue={queue} /> : null}
		</div>
	);
}

/**
 * A remote host's HTML artifact, framed from its loopback proxy's artifact origin in an opaque
 * sandbox. The frame zooms itself, from the viewer's buttons and shortcuts.
 */
function HostArtifactPageFrame({ title, url }: { title: string; url: string }) {
	const { zoom } = useArtifactZoomTarget();
	return <HostArtifactFrame title={title} url={url} zoom={zoom} />;
}

/**
 * The inspector's Artifacts view (its own inspector tab): every file in
 * the session's artifact directory. Files open in place of the gallery,
 * with isolated inline HTML previews and an optional full-screen view.
 */
export function SessionArtifactsView({
	active = true,
	hostId,
	onRequestConsumed,
	request,
	session,
}: {
	/** False while the inspector is closed or on another tab: a video pauses then. */
	active?: boolean;
	hostId?: string;
	onRequestConsumed?: (key: number) => void;
	request?: ArtifactOpenRequest | null;
	session: WorkspaceSession;
}) {
	const { t } = useTranslation();
	const openInBrowser = useContext(AppBrowserLinkContext);
	const remote = Boolean(hostId && hostId !== LOCAL_HOST);
	const artifacts = useMemo(
		() => sortedArtifacts(session.artifactFiles ?? []),
		[session.artifactFiles],
	);
	// The grid lists deliverables only. `artifacts` stays whole, so a link to any
	// other file of the session still opens below.
	const listedArtifacts = useMemo(() => deliverableArtifacts(artifacts), [artifacts]);
	const livePreviewPaths = useMemo(() => new Set(
		listedArtifacts.filter((artifact) =>
			(artifact.kind === "html" && Boolean(artifact.rawUrl && (artifact.inlineUrl || remote)))
			|| (/\.pdf$/i.test(artifact.path) && Boolean(artifact.rawUrl)),
		).slice(0, 4).map((artifact) => artifact.path),
	), [listedArtifacts, remote]);
	const uiKey = sessionUiKey(session.id, hostId);
	// The view is keyed per session and mounts again with each return to the
	// tab or the session, so it starts as it was left, from the first frame.
	const [initial] = useState(() => initialArtifactsView(
		useUiStore.getState().inspectorSessions[uiKey]?.artifactsView,
		request,
		session.artifactFiles,
		false,
	));
	const [selectedPath, setSelectedPath] = useState<string | null>(initial.path);
	// A file a request opened before the session listed it, until the list has
	// it. Only that file gets the not-listed-yet note: one that leaves the list
	// later (deleted here or by the agent) is gone, not on its way.
	const [awaitedPath, setAwaitedPath] = useState<string | null>(initial.awaited ? initial.path : null);
	const [editingPath, setEditingPath] = useState<string | null>(null);
	const [editingFile, setEditingFile] = useState(false);
	const [htmlSourcePath, setHtmlSourcePath] = useState<string | null>(initial.htmlSource ? initial.path : null);
	const [toolbarHost, setToolbarHost] = useState<HTMLElement | null>(null);
	const [fullscreen, setFullscreen] = useState(false);
	const [previewVersion, setPreviewVersion] = useState<number | null>(initial.previewVersion);
	const [zoomController] = useState(() => new ArtifactZoomController(initial.zoom));
	const [scrollMemory] = useState(() => new ArtifactScrollMemory(initial.scroll));
	// The open request this view last acted on; a return to the view does not act on it again.
	const handledRequestKey = useRef(initial.requestKey);
	// The shown file view's actions, which its name menu lists.
	const fileMenuActions = useRef<ArtifactMenuAction[]>([]);
	const [content, setContent] = useState<HTMLDivElement | null>(null);
	const [listPanel, setListPanel] = useState<HTMLDivElement | null>(null);
	// An archived session's files are view only: they can still be previewed or
	// deleted, but not edited, restored to an older version, or sent to a
	// worker that is no longer running.
	const archived = isArchivedSession(session);

	// History is per file: opening another one starts on its live content. The
	// view never changes session (it is keyed per session), so this resets only
	// when the reader moves on, never as it mounts with the view it was left at.
	const shownFile = useRef(selectedPath);
	useEffect(() => {
		if (shownFile.current === selectedPath) return;
		shownFile.current = selectedPath;
		setPreviewVersion(null);
	}, [selectedPath]);
	// Every file, and each look at its page, source or a version, opens at fit and at its top.
	const shownView = useRef(`${selectedPath}\n${htmlSourcePath}\n${previewVersion}`);
	useEffect(() => {
		const view = `${selectedPath}\n${htmlSourcePath}\n${previewVersion}`;
		if (shownView.current === view) return;
		shownView.current = view;
		zoomController.reset();
		scrollMemory.clear();
	}, [htmlSourcePath, previewVersion, scrollMemory, selectedPath, zoomController]);
	// Remembered as the view goes, for the next time it is shown. A layout
	// effect's cleanup runs before the file views' own effects let go of the
	// zoom, so it still reads the zoom they were showing.
	const leftAs = useRef({ selectedPath, awaitedPath, htmlSourcePath, previewVersion });
	useLayoutEffect(() => {
		leftAs.current = { selectedPath, awaitedPath, htmlSourcePath, previewVersion };
	});
	useLayoutEffect(() => () => {
		const { selectedPath: path, awaitedPath: awaited, htmlSourcePath: source, previewVersion: version } = leftAs.current;
		const zoom = zoomController.getZoom();
		const scroll = scrollMemory.current();
		useUiStore.getState().setArtifactsView(uiKey, {
			path,
			...(path !== null && awaited === path ? { awaited: true } : {}),
			...(path !== null && source === path ? { htmlSource: true } : {}),
			...(path !== null && version !== null ? { previewVersion: version } : {}),
			...(path !== null && zoom !== 1 ? { zoom } : {}),
			...(scroll ? { scroll } : {}),
			...(handledRequestKey.current !== undefined ? { requestKey: handledRequestKey.current } : {}),
		});
	}, [scrollMemory, uiKey, zoomController]);
	const onViewerKeyDown = useCallback((event: KeyboardEvent) => {
		const action = zoomShortcut(event, isMacPlatform());
		if (!action || event.defaultPrevented || !zoomController.hasTarget()) return;
		// Ahead of the app menu's own zoom, which would scale the whole window.
		// In the desktop app main claims the chord first while the viewer is
		// engaged (below); this covers the same keys anywhere else.
		event.preventDefault();
		applyZoomShortcut(zoomController, action);
	}, [zoomController]);
	// While a viewer that can zoom is under the pointer or holds focus (also
	// inside a framed page, whose keys never reach this view), main claims
	// Cmd+=/-/0 ahead of the app menu and sends them here.
	const viewerEngaged = useRef(false);
	const reportEngaged = useCallback(() => {
		aoBridge.artifactZoom.setEngaged(viewerEngaged.current && zoomController.hasTarget());
	}, [zoomController]);
	const onViewerEngagedChange = useCallback((engaged: boolean) => {
		viewerEngaged.current = engaged;
		reportEngaged();
	}, [reportEngaged]);
	useEffect(() => {
		const unsubscribe = zoomController.subscribe(reportEngaged);
		const stopShortcuts = aoBridge.artifactZoom.onShortcut((action) => {
			if (zoomController.hasTarget()) applyZoomShortcut(zoomController, action);
		});
		return () => {
			unsubscribe();
			stopShortcuts();
			aoBridge.artifactZoom.setEngaged(false);
		};
	}, [reportEngaged, zoomController]);
	const exitFullscreen = useMemo(() => () => setFullscreen(false), []);
	// View in chat, from the sent-comments notice, needs the chat beside the viewer.
	useEffect(() => {
		if (!fullscreen) return;
		window.addEventListener(ARTIFACT_VIEW_IN_CHAT_EVENT, exitFullscreen);
		return () => window.removeEventListener(ARTIFACT_VIEW_IN_CHAT_EVENT, exitFullscreen);
	}, [exitFullscreen, fullscreen]);
	useEffect(() => {
		if (!request || request.key === handledRequestKey.current) return;
		handledRequestKey.current = request.key;
		setEditingPath(null);
		setHtmlSourcePath(null);
		setSelectedPath(request.path);
		setAwaitedPath(request.path);
	}, [request]);

	// A file renamed while it is open, or opened by a link from before its
	// rename, is found by the path it had.
	const selected = selectedPath === null ? undefined : artifactAtPath(artifacts, selectedPath);
	// The awaited file is listed once the lookup finds it, under its own path
	// or, renamed since the link was written, under a new one.
	if (awaitedPath !== null && selected) setAwaitedPath(null);
	useEffect(() => {
		if (selected && selected.path !== selectedPath) setSelectedPath(selected.path);
	}, [selected, selectedPath]);
	const artifactRow = (artifact: SessionArtifact): ArtifactRow => ({
		...artifact,
		sessionId: session.id,
		sessionTitle: session.title ?? "",
		hostId,
	});
	const openArtifact = (artifact: Pick<SessionArtifact, "path">) => {
		setEditingPath(null);
		setHtmlSourcePath(null);
		setSelectedPath(artifact.path);
	};
	// Each file shown counts as an open, for the composer's and palette's Recently opened.
	useEffect(() => {
		if (selectedPath) recordArtifactOpened(artifactKey({ sessionId: session.id, path: selectedPath, hostId: hostId && hostId !== LOCAL_HOST ? hostId : undefined }));
	}, [selectedPath, session.id, hostId]);
	// Follow a requested file before it appears in the list too: the stream's
	// ready event rereads files written before the view opened, and later file
	// changes refresh the list so the pending path can resolve.
	useArtifactFileChanges(session, Boolean(selected || (awaitedPath !== null && selectedPath === awaitedPath)) && !hostId);
	// Versions are read back as text or, from a daemon that can, by the media
	// viewers, so any other binary file, such as an archive, gets no History.
	const selectedFile = useQuery({
		...sessionArtifactFileQueryOptions(session.id, selected?.path ?? "", selected?.rawUrl, t("files.error.loadArtifact")),
		enabled: Boolean(selected),
	});
	const hostServesMediaVersions = useHostServesMediaVersions({
		enabled: Boolean(hostId && selected && fileMediaKind(selected.path)),
		hostId,
		path: selected?.path ?? "",
		sessionId: session.id,
	});
	useEffect(() => {
		if (!selected) setFullscreen(false);
	}, [selected]);
	// A trackpad pinch arrives as a wheel event with ctrlKey: it zooms the
	// artifact, never the app. A page's own pinch comes through its frame.
	useEffect(() => {
		if (!content) return;
		const onWheel = (event: WheelEvent) => {
			if (!event.ctrlKey) return;
			event.preventDefault();
			if (zoomController.hasTarget()) zoomController.zoomBy(wheelZoomFactor(event), { clientX: event.clientX, clientY: event.clientY });
		};
		content.addEventListener("wheel", onWheel, { passive: false });
		return () => content.removeEventListener("wheel", onWheel);
	}, [content, zoomController]);
	const hasHtmlPreview = Boolean(selected && selected.kind === "html" && (remote ? Boolean(selected.rawUrl) : selected.inlineUrl && isInlineArtifactUrl(selected.inlineUrl)));
	const showingHtmlSource = selected !== undefined && htmlSourcePath === selected.path;
	// A page scrolls inside its frame, which reports and restores its own
	// scroll; the file view, a PDF and the list scroll here. A saved version is
	// a passing look and opens at its top.
	const showingPage = hasHtmlPreview && !showingHtmlSource && previewVersion === null;
	useArtifactScrollRestore(content, scrollMemory, Boolean(selected) && !showingPage && previewVersion === null);
	useArtifactScrollRestore(listPanel, scrollMemory, selectedPath === null);
	// Only the cards in view and near it are built; the list itself scrolls.
	const grid = useVirtualGridRows(listedArtifacts.length);
	if (selected) {
		const fullscreenLabel = t(fullscreen ? "common.returnToPanel" : "common.maximize");
		const FullscreenIcon = fullscreen ? Minimize2 : Maximize2;
		// The page also opens in the session's Browser, the same target as
		// `ao preview` on its path; full screen is left first since it covers it.
		const browserUrl = openInBrowser && previewVersion === null ? selected.previewUrl : undefined;
		// The button that turns local comment mode on, which selecting the file's text then needs.
		const localCommentButton = supportsLocalArtifactComments(selected.path) && !archived && !editingFile && previewVersion === null && !showingHtmlSource;
		return (
			<ArtifactViewerFrame fullscreen={fullscreen} label={selected.name} onEngagedChange={onViewerEngagedChange} onExitFullscreen={exitFullscreen} onKeyDown={onViewerKeyDown}>
				{/* One header row: back, the file's name menu (its view and file actions), an edit's Save, Comments, and full screen. */}
				<div className={cn("flex min-h-9 shrink-0 items-center gap-1 border-b border-border bg-background px-1", fullscreen && isMacPlatform() && FULLSCREEN_MAC_HEADER_CLASS)}>
					<Button
						aria-label={t("artifacts.back")}
						onClick={() => setSelectedPath(null)}
						size="icon-sm"
						type="button"
						variant="ghost"
					>
						<ChevronLeft aria-hidden="true" className="size-icon-sm" />
					</Button>
					<ArtifactActionsMenu artifact={selected} viewingHistoricalVersion={previewVersion !== null} className="w-fit min-w-0 max-w-full shrink justify-start" hostId={hostId} key={selected.path} session={session}>
						<ArtifactViewMenuItems
							fileActions={fileMenuActions}
							history={(fileMediaKind(selected.path) ? Boolean(hostId && !hostServesMediaVersions) : selectedFile.data?.binary) ? null : (
								<ArtifactHistoryMenu fallbackHarness={session.provider} hostId={hostId} onSelect={setPreviewVersion} path={selected.path} selectedVersion={previewVersion} sessionId={session.id} />
							)}
							onOpenInAOBrowser={browserUrl ? () => { setFullscreen(false); openInBrowser?.(browserUrl); } : undefined}
							page={hasHtmlPreview && previewVersion === null ? { showingSource: showingHtmlSource, onShowSource: (source) => setHtmlSourcePath(source ? selected.path : null) } : undefined}
						/>
					</ArtifactActionsMenu>
					{/* The name sizes to its text; the rest of the row stays empty. */}
					<div aria-hidden="true" className="min-w-0 flex-1" />
					<div className="flex shrink-0 items-center gap-0.5">
						<div className="flex shrink-0 items-center" ref={setToolbarHost} />
						{localCommentButton ? (
							<LocalArtifactCommentsButton queueKey={artifactCommentsKey(session.id, selected.path, hostId)} />
						) : null}
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									aria-label={fullscreenLabel}
									aria-pressed={fullscreen}
									onClick={() => setFullscreen((current) => !current)}
									size="icon-sm"
									type="button"
									variant="quiet"
								>
									<FullscreenIcon aria-hidden="true" className="size-icon-sm" />
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">{fullscreenLabel}</TooltipContent>
						</Tooltip>
					</div>
				</div>
				<div className="relative min-h-0 flex-1" ref={setContent}>
					{/* Only the body: the floating Find bar then sits below the header's actions. */}
					<ArtifactFindScope identity={`${session.id}:${selected.path}:${previewVersion ?? "live"}:${showingHtmlSource}`} enabled={!hostId} className="relative h-full min-h-0 min-w-0">
						<ArtifactScrollMemoryContext.Provider value={showingPage && !remote ? scrollMemory : null}>
						<ArtifactViewerBody
							active={active}
							artifact={selected}
							htmlSource={showingHtmlSource}
							initialEditing={editingPath === selected.path && Boolean(selectedFile.data?.editable && selectedFile.data?.fileFingerprint) && !selectedFile.data?.binary && !selectedFile.data?.contentTruncated}
							commentButton={localCommentButton}
							feedbackRequestKey={request?.feedback && request.path === selected.path ? request.key : undefined}
							hostId={hostId}
							onFeedbackRequestConsumed={onRequestConsumed}
							onPreviewVersion={setPreviewVersion}
							previewVersion={previewVersion}
							readOnly={archived}
							noFeedback={archived}
							sessionId={session.id}
							toolbarHost={toolbarHost}
							onEditingChange={setEditingFile}
							zoomController={zoomController}
							menuActions={fileMenuActions}
						/>
						</ArtifactScrollMemoryContext.Provider>
					<ArtifactZoomControls controller={zoomController} />
					</ArtifactFindScope>
				</div>
			</ArtifactViewerFrame>
		);
	}

	return (
		<div className="flex h-full min-h-0 min-w-0 flex-col" ref={setListPanel} role="tabpanel">
			<div className="flex h-8 shrink-0 items-center gap-0.5 pl-3 pr-1 text-sm text-muted-foreground">
				<span className="min-w-0 flex-1 truncate">{t("artifacts.title")}</span>
				{/* The artifact directory is on this machine only for a local session. */}
				{!hostId && artifacts.length > 0 ? <OpenArtifactsFolderButtons sessionId={session.id} /> : null}
			</div>
			{/* A file opened by its path (a chat link to one the agent just wrote)
			    shows once the session lists it; until then, say so rather than
			    leave the gallery as if nothing was asked. */}
			{selectedPath !== null && selectedPath === awaitedPath ? (
				<PanelMessage action={<Button onClick={() => setSelectedPath(null)} size="sm" type="button" variant="secondary">{t("artifacts.back")}</Button>}>
					{t("artifacts.notListedYet", { name: selectedPath })}
				</PanelMessage>
			) : artifacts.length === 0 ? (
				<PanelMessage>{t("artifacts.sessionEmpty")}</PanelMessage>
			) : (
				<ul ref={grid.listRef} data-artifact-scroll="" className="board-scrollbar grid min-h-0 flex-1 grid-cols-2 content-start gap-3 overflow-y-auto px-3 pb-3 pt-1">
					<GridSpacer height={grid.before} />
					{listedArtifacts.slice(grid.start, grid.end).map((artifact) => {
						const row = artifactRow(artifact);
						return (
							<ArtifactGalleryCard
								key={artifact.path}
								row={row}
								previewLive={livePreviewPaths.has(artifact.path)}
								// Every card here belongs to this session, so only its time shows.
								context=""
								onPreview={() => openArtifact(artifact)}
								// File actions would reach only the one file a bundle's row opens.
								actions={artifact.bundle ? null : <ArtifactActionsMenu
									artifact={artifact}
									hostId={hostId}
									session={session}
									iconOnly
									variant="sidebar"
									onEdit={() => { setEditingPath(artifact.path); setHtmlSourcePath(artifact.path); setSelectedPath(artifact.path); }}
									className="bg-[var(--solid-bg-secondary,var(--color-bg-secondary))] hover:bg-[var(--solid-accent,var(--accent))] dark:hover:bg-[var(--solid-accent,var(--accent))] transition-none duration-0 [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100"
								/>}
							/>
						);
					})}
					<GridSpacer height={grid.after} />
				</ul>
			)}
		</div>
	);
}
