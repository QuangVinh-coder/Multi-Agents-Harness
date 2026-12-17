import { useQuery } from "@tanstack/react-query";
import { artifactFileIcon } from "./artifact-file-icon";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { isInlineArtifactUrl } from "../../shared/agent-page-url";
import { sessionArtifactFileQueryOptions } from "../hooks/useSessionWorkspaceFiles";
import { artifactContentUrl } from "../lib/artifact-content-url";
import { fileMediaKind, mediaCrossOrigin } from "../lib/file-media";
import type { ArtifactRow } from "../lib/artifacts";
import { isMermaidPath, isRasterImagePath, isSvgPath } from "../lib/image-files";
import { isDelimitedTextPath } from "../lib/delimited-text";
import { isMarkdownPreviewPath, stripMarkdownFrontmatter } from "../lib/markdown-frontmatter";
import { MermaidBlock } from "./chat/MermaidBlock";
import { cn } from "../lib/utils";
import { MarkdownFileView } from "./markdown/MarkdownFileView";
import { PdfPreview } from "./PdfPreview";
import { TableFileView } from "./TableFileView";
import { PanelMessage, RetryButton } from "./WorkspaceDiffView";
import { useDownscaledImage } from "../lib/downscaled-image";
import { LOCAL_HOST } from "../lib/hosts";

const PAGE_WIDTH = 1000;
const PAGE_HEIGHT = 625;
const MARKDOWN_PAGE_WIDTH = 700;

const PLAIN_TEXT = /\.(?:txt|json|jsonl|yaml|yml|toml|ini|conf|log|xml|css|js|jsx|ts|tsx|sql|sh|py|go|rs|diff|patch)$/i;

/**
 * A remote host's HTML artifact, framed from that host's loopback proxy
 * artifact origin, checked with a GET whose body is dropped. The proxy drops
 * the host's own sandbox policy for its preview origins, so this frame's
 * sandbox keeps the page in an opaque origin.
 */
export function HostArtifactFrame({ title, url, onThumbnailState, thumbnail, zoom = 1 }: {
	title: string;
	url: string;
	/** A thumbnail's state: loading until the file's status is known and its page has loaded, failed while it shows the fallback, ready once the page is drawn. */
	onThumbnailState?: (state: "loading" | "failed" | "ready") => void;
	/** Scale only the page; gallery fallbacks keep the card's normal size. */
	thumbnail?: { width: number; height?: number; fallback: ReactNode };
	/** The artifact viewer's zoom, 1 at fit. */
	zoom?: number;
}) {
	const { t } = useTranslation();
	// The URL whose page has finished loading, so a new URL starts over.
	const [loadedUrl, setLoadedUrl] = useState<string>();
	const status = useQuery({
		queryKey: ["host-artifact-status", url],
		queryFn: async ({ signal }) => {
			// A host's file route answers GET only (a HEAD gets 405): the body is dropped once the status is in.
			const response = await fetch(url, { cache: "no-store", signal });
			await response.body?.cancel().catch(() => undefined);
			return response.status;
		},
		retry: false,
	});
	const thumbnailState = !thumbnail ? undefined : status.isPending ? "loading" : status.isError || (status.data !== undefined && status.data >= 400) ? "failed" : loadedUrl === url ? "ready" : "loading";
	useEffect(() => {
		if (thumbnailState) onThumbnailState?.(thumbnailState);
	}, [thumbnailState, onThumbnailState]);
	if (thumbnail && (status.isPending || status.isError || (status.data !== undefined && status.data >= 400))) return thumbnail.fallback;
	if (status.isPending) return <PanelMessage>{t("files.loading")}</PanelMessage>;
	if (status.data === 404) return <PanelMessage>{t("artifacts.unavailable")}</PanelMessage>;
	if (status.isError || (status.data !== undefined && status.data >= 400)) {
		return <PanelMessage action={<RetryButton onClick={() => void status.refetch()} />}>{t("artifacts.accessError")}</PanelMessage>;
	}
	return (
		<iframe
			className={thumbnail ? "absolute left-0 top-0 origin-top-left border-0 bg-white" : "block h-full w-full border-0 bg-white"}
			style={thumbnail
				? { width: 1000, height: thumbnail.height ?? 625, transform: `scale(${thumbnail.width / 1000})` }
				: zoom !== 1 ? { width: `${100 / zoom}%`, height: `${100 / zoom}%`, transform: `scale(${zoom})`, transformOrigin: "0 0" } : undefined}
			referrerPolicy="no-referrer"
			sandbox="allow-scripts allow-forms"
			src={url}
			title={title}
			onLoad={() => setLoadedUrl(url)}
		/>
	);
}

/** Gallery previews load near the viewport; local pages keep the isolated inline origin, remote pages an opaque sandbox. */
export function ArtifactThumbnail({ row, previewLive = true, pageHeight = PAGE_HEIGHT }: { row: ArtifactRow; previewLive?: boolean; /** Layout height of an HTML page, for tiles taller than 16:10. */ pageHeight?: number }) {
	const { t } = useTranslation();
	const container = useRef<HTMLSpanElement>(null);
	const [visible, setVisible] = useState(false);
	const [width, setWidth] = useState(0);
	const [failed, setFailed] = useState(false);
	// A remote page's frame, by the URL it reported for: a frame for another URL is still loading.
	const [frame, setFrame] = useState<{ url?: string; state: "loading" | "failed" | "ready" }>({ state: "loading" });
	// Another host's page has no inline origin here: it is framed, sandboxed, from its proxy's artifact origin.
	const remote = Boolean(row.hostId && row.hostId !== LOCAL_HOST);
	const imagePath = isRasterImagePath(row.path) || isSvgPath(row.path);
	const plainText = PLAIN_TEXT.test(row.path);
	const table = isDelimitedTextPath(row.path);
	const mermaid = isMermaidPath(row.path);
	const isMarkdown = row.kind === "markdown" || isMarkdownPreviewPath(row.path);
	const textPreview = isMarkdown || plainText || table || mermaid;
	const pdfPath = /\.pdf$/i.test(row.path);
	const contentUrl = artifactContentUrl(row.sessionId, row.path, row.rawUrl);
	const page = previewLive && row.kind === "html"
		? remote ? contentUrl : row.inlineUrl && isInlineArtifactUrl(row.inlineUrl) ? row.inlineUrl : undefined
		: undefined;
	const image = imagePath ? contentUrl : undefined;
	// A local photo or screenshot shows a small copy: the original is decoded once, off the main
	// thread, rather than in full by every card each time it scrolls into view. An SVG stays vector.
	const smallImage = useDownscaledImage(visible && image && isRasterImagePath(row.path) ? image : undefined, row.updatedAt);
	const downscaling = visible && Boolean(image) && isRasterImagePath(row.path) && smallImage === undefined;
	const imageSrc = smallImage && smallImage !== "failed" ? smallImage : image;
	// A cross-origin iframe fires load even for a 404 JSON response, so the readable artifact
	// route is checked before the page is framed, without keeping the HTML. The answer is kept
	// for this version of the file: a card scrolling back into view does not ask again. Only a
	// file that is not there is kept as unavailable; any other failure may pass, so it is an
	// error, which the next card to mount asks about again.
	const pageCheck = useQuery({
		queryKey: ["artifact-page-available", contentUrl ?? "", row.updatedAt],
		queryFn: async ({ signal }) => {
			const response = await fetch(contentUrl ?? "", { signal, cache: "no-store" });
			await response.body?.cancel();
			if (response.ok) return true;
			if (response.status === 404 || response.status === 410) return false;
			throw new Error(`artifact page check failed: ${response.status}`);
		},
		enabled: !remote && visible && Boolean(page) && Boolean(contentUrl),
		staleTime: Infinity,
		gcTime: 10 * 60_000,
		retry: false,
	});
	const pageAvailable = !remote && page && contentUrl ? (pageCheck.isError ? false : pageCheck.data) : undefined;
	const onFrameState = useCallback((state: "loading" | "failed" | "ready") => setFrame({ url: page, state }), [page]);
	const frameState = remote && page ? (frame.url === page ? frame.state : "loading") : undefined;
	// A local video shows the frame Chromium paints after a metadata preload,
	// which reads only the ranges it needs rather than the whole file.
	const video = fileMediaKind(row.path) === "video" ? contentUrl : undefined;
	const pdf = previewLive && pdfPath ? contentUrl : undefined;
	const readText = visible && Boolean(contentUrl) && textPreview;
	const fileOptions = sessionArtifactFileQueryOptions(row.sessionId, row.path, row.rawUrl);
	const file = useQuery({
		...fileOptions,
		queryKey: [...fileOptions.queryKey, row.updatedAt],
		enabled: readText,
		staleTime: Infinity,
		gcTime: 10 * 60_000,
		retry: false,
	});
	useEffect(() => setFailed(false), [contentUrl, pdf]);
	useLayoutEffect(() => {
		const element = container.current;
		if (!element) return;
		// The observer reports a card already in view before it is painted. Measuring here instead
		// would force a layout of the whole page for every card mounted, as each one scrolls in.
		const observer = new IntersectionObserver(([entry]) => {
			if (!entry?.isIntersecting) return;
			setVisible(true);
			observer.disconnect();
		}, { rootMargin: "200px" });
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	useLayoutEffect(() => {
		const element = container.current;
		if (!element || (!page && !isMarkdown)) return;
		// The first observation brings the width, before the card is painted, without forcing a layout.
		const observer = new ResizeObserver(([entry]) => {
			if (entry && entry.contentRect.width > 0) setWidth(entry.contentRect.width);
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [page, isMarkdown]);
	const content = file.data && !file.data.binary ? file.data.content : "";
	const preview = isMarkdown ? stripMarkdownFrontmatter(content) : content;
	const text = plainText && content.trim() ? content.slice(0, 4000) : "";
	const Icon = artifactFileIcon(row);
	const unavailable = failed || (readText && file.isError)
		|| pageAvailable === false || (page && !contentUrl) || (textPreview && !contentUrl)
		|| (!page && !image && !video && !pdf && !textPreview)
		|| (file.isSuccess && textPreview && !preview.trim());
	// A preview that failed to load for a reason that may pass (the network, a read error).
	const loadFailed = failed || (!remote && Boolean(page) && pageCheck.isError) || (readText && file.isError) || frameState === "failed";
	// What a snapshot of this card may wait for: the preview drawn, nothing worth drawing for good, or a failure to try again later.
	const previewState = downscaling || !visible || (readText && file.isPending) || (page && !remote && pageAvailable === undefined) || frameState === "loading"
		? "loading"
		: loadFailed ? "error" : unavailable ? "unavailable" : "content";
	const placeholder = (
		<span className="absolute inset-0 grid place-items-center text-passive" title={t("artifactLink.noPreview")}>
			<Icon className="size-7" />
		</span>
	);
	return (
		<span inert ref={container} data-preview-state={previewState} className={cn("pointer-events-none absolute inset-0 block overflow-hidden", isMarkdown || plainText ? "ao-document-surface" : "bg-[var(--solid-muted,var(--muted))]")} aria-hidden="true">
			{unavailable ? placeholder : !visible || downscaling ? null : image ? (
				<img src={imageSrc} alt="" decoding="async" loading="lazy" onError={() => setFailed(true)} className="h-full w-full object-cover object-top" />
			) : video ? (
				<video crossOrigin={mediaCrossOrigin(video)} muted onError={() => setFailed(true)} playsInline preload="metadata" src={video} tabIndex={-1} className="h-full w-full object-cover object-top" />
			) : page ? (
				remote ? (
					<HostArtifactFrame
						onThumbnailState={onFrameState}
						thumbnail={{ width, height: pageHeight, fallback: placeholder }}
						title={row.name}
						url={page}
					/>
				) : pageAvailable ? (
					<iframe
						src={page}
						title={row.name}
						sandbox="allow-scripts allow-same-origin"
						loading="eager"
						tabIndex={-1}
						className="absolute left-0 top-0 origin-top-left border-0 bg-[var(--solid-muted,var(--muted))]"
						style={{ width: PAGE_WIDTH, height: pageHeight, transform: `scale(${width / PAGE_WIDTH})` }}
					/>
				) : null
			) : pdf ? (
				<div className="flex h-full min-h-0 flex-col overflow-hidden">
					<PdfPreview firstPageOnly onError={() => setFailed(true)} path={row.path} src={`${pdf}${pdf.includes("?") ? "&" : "?"}v=${encodeURIComponent(row.updatedAt)}`} />
				</div>
			) : table ? (
				<TableFileView content={content.slice(0, 4000)} path={row.path} />
			) : mermaid ? (
				<div className="h-full overflow-hidden p-3"><MermaidBlock code={content} interactive={false} /></div>
			) : plainText ? (
				<pre className="m-0 h-full overflow-hidden whitespace-pre-wrap break-words p-4 font-mono text-caption leading-relaxed text-foreground [mask-image:linear-gradient(to_bottom,black_75%,transparent)]">{text}</pre>
			) : (
				<span
					className="absolute left-0 top-0 block origin-top-left"
					style={{ width: MARKDOWN_PAGE_WIDTH, height: PAGE_HEIGHT, transform: `scale(${width / MARKDOWN_PAGE_WIDTH})` }}
				>
					<MarkdownFileView
						artifactOrigin={contentUrl ? new URL(row.rawUrl ?? contentUrl).origin : undefined}
						content={content}
						filePath={row.path}
						presentation="thumbnail"
						sessionId={row.sessionId}
						truncated={file.data?.contentTruncated ?? false}
						version={file.dataUpdatedAt}
					/>
				</span>
			)}
		</span>
	);
}
