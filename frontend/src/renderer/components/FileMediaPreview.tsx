import { useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHostConnection } from "../hooks/useHostConnection";
import { snapshotBlobUrl, type FilesSource } from "../hooks/useSessionWorkspaceFiles";
import { getApiBaseUrl } from "../lib/api-client";
import { artifactContentUrl } from "../lib/artifact-content-url";
import { useArtifactZoomTarget } from "../lib/artifact-zoom";
import { mediaCrossOrigin, type FileMediaKind } from "../lib/file-media";
import { mediaPlaybackKey, rememberMediaSource } from "../lib/media-playback";
import { ArtifactVideoPlayer } from "./artifact-comments/ArtifactCommentsMedia";
import { LocalArtifactMediaComments, LocalMediaCommentsContext } from "./artifact-comments/LocalArtifactMediaComments";
import { PdfPreview } from "./PdfPreview";
import { VideoPlayer } from "./VideoPlayer";
import { PanelMessage, RetryButton } from "./WorkspaceDiffView";
import { ZoomableImage } from "./ZoomableImage";

export function FileMediaPreview({ active = true, hostId, kind, path, sessionId, source, version, side = "after" }: {
	/** False while the pane is mounted but hidden, such as an inactive file tab: a video pauses then. */
	active?: boolean;
	side?: "before" | "after";
 hostId?: string;
	kind: FileMediaKind;
	path: string;
	sessionId: string;
	source: FilesSource;
	version: number | string;
}) {
	const { t } = useTranslation();
	// The artifact viewer's comment list: its current image or video takes comments.
	const commentQueue = useContext(LocalMediaCommentsContext);
	const { baseUrl: remoteBaseUrl } = useHostConnection(hostId);
	const [failedSrc, setFailedSrc] = useState<string | null>(null);
	const base = hostId ? remoteBaseUrl : getApiBaseUrl();
	// Use the streamed preview route: the image-diff blob route buffers whole
	// revisions and caps them at 16 MiB, which is too small for recordings.
	const rawUrl = source.kind === "snapshot" ? base === undefined ? undefined : snapshotBlobUrl(base,sessionId,path,source,side) : source.kind === "artifact" ? artifactContentUrl(sessionId, path, source.rawUrl, source.savedVersion) : base === undefined ? undefined
		: `${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/preview/files/${path.split("/").map(encodeURIComponent).join("/")}?raw=true&v=${encodeURIComponent(version)}`;
	const src = source.kind === "artifact" && rawUrl ? `${rawUrl}${rawUrl.includes("?") ? "&" : "?"}v=${encodeURIComponent(version)}` : rawUrl;
	const crossOrigin = src === undefined ? undefined : mediaCrossOrigin(src);
	// An artifact's current image or video: its comment workspace shows this same file, where it was.
	const positionKey = source.kind === "artifact" && source.savedVersion === undefined ? mediaPlaybackKey(sessionId, path, hostId) : undefined;
	// The comment view's image stays fitted, so its pins line up; it is no zoom target.
	const takesComments = Boolean(commentQueue && positionKey && (kind === "image" || kind === "video"));
	// An image in the artifact viewer zooms; a PDF hooks the same zoom into its own scale.
	const imageZoom = useArtifactZoomTarget(kind === "image" && !takesComments);
	const usable = src !== undefined && failedSrc !== src;
	useEffect(() => {
		if (positionKey && usable && (kind === "image" || kind === "video")) rememberMediaSource(positionKey, src, crossOrigin);
	}, [crossOrigin, kind, positionKey, src, usable]);
	if (!src || !usable) {
		const retry = () => setFailedSrc(null);
		return <PanelMessage action={src ? <RetryButton onClick={retry} /> : undefined}>{t("files.error.loadFile")}</PanelMessage>;
	}
	const onError = () => setFailedSrc(src);
	if (kind === "pdf") return <PdfPreview key={src} onError={onError} path={path} src={src} />;
	if (commentQueue && takesComments && (kind === "image" || kind === "video")) {
		return (
			<div className="grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)] overflow-hidden p-3">
				<LocalArtifactMediaComments active={active} crossOrigin={crossOrigin} key={src} kind={kind} onError={onError} positionKey={positionKey} queue={commentQueue} src={src} title={path} />
			</div>
		);
	}
	return (
		<div className="grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)] place-items-center overflow-hidden p-3">
			{kind === "image" && imageZoom.controller ? (
				<ZoomableImage controller={imageZoom.controller} crossOrigin={crossOrigin} alt={path} aria-label={path} key={src} onError={onError} src={src} />
			) : kind === "image" ? (
				<img crossOrigin={crossOrigin} alt={path} aria-label={path} className="size-full min-h-0 min-w-0 object-contain" key={src} onError={onError} src={src} />
			) : kind === "video" && source.kind === "artifact" ? (
				// The artifact viewer's player is the comment workspace's, so opening comments keeps it.
				<div className="size-full min-h-0 min-w-0">
					<ArtifactVideoPlayer active={active} crossOrigin={crossOrigin} key={src} onError={onError} positionKey={positionKey} src={src} title={path} />
				</div>
			) : kind === "video" ? (
				<VideoPlayer active={active} crossOrigin={crossOrigin} label={path} onError={onError} src={src} />
			) : (
				<audio crossOrigin={crossOrigin} aria-label={path} className="w-full max-w-lg" controls key={src} onError={onError} preload="metadata" src={src} />
			)}
		</div>
	);
}
