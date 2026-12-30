export const usesPreviewWorkspaceData =
	import.meta.env.VITE_NO_ELECTRON === "1" && !import.meta.env.VITE_AO_API_BASE_URL?.trim();
