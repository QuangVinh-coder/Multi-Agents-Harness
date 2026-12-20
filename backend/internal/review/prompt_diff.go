package review

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// ClassifyAssetDiffKind classifies a file path into a structured asset category
// and reports whether raw unified text diffs should be replaced by a structured
// binary / 3D / Unity YAML / media asset metadata table row.
func ClassifyAssetDiffKind(filePath string) (category string, isBinaryOrAsset bool) {
	lower := strings.ToLower(strings.TrimSpace(filePath))
	ext := filepath.Ext(lower)
	switch ext {
	case ".fbx", ".glb", ".gltf", ".obj", ".dae", ".usd", ".usda", ".usdc", ".usdz":
		return "3d-mesh-asset", true
	case ".blend", ".blend1":
		return "blender-dcc-asset", true
	case ".unity":
		return "unity-scene-yaml", true
	case ".prefab":
		return "unity-prefab-yaml", true
	case ".mat":
		return "unity-material-yaml", true
	case ".asset", ".controller", ".overridecontroller", ".anim", ".playable",
		".lighting", ".rendertexture", ".shadergraph", ".shadersubgraph", ".vfx",
		".physicmaterial", ".physicsmaterial2d", ".mask", ".flare", ".guiskin":
		return "unity-yaml-asset", true
	case ".wav", ".ogg", ".mp3", ".aiff", ".flac", ".bank":
		return "audio-asset", true
	case ".png", ".jpg", ".jpeg", ".tga", ".psd", ".exr", ".hdr", ".dds", ".ktx2", ".webp", ".bmp", ".gif":
		return "texture-image-asset", true
	case ".dll", ".so", ".dylib", ".exe", ".pdb", ".a", ".lib", ".bin", ".dat":
		return "compiled-binary", true
	case ".meta":
		return "unity-meta-sidecar", false
	case ".shader", ".hlsl", ".cginc", ".compute":
		return "shader-source", false
	case ".cs":
		return "csharp-source", false
	default:
		return "source-or-config", false
	}
}

// IsVisualEvidenceArtifact reports whether an evidence artifact is a visual
// image (contact sheet, wireframe, UV checker, Blender 8-view render, URP
// 8-frame filmstrip, PlayMode screenshot, or image MIME/extension) requiring
// multimodal visual inspection.
func IsVisualEvidenceArtifact(a EvidenceArtifactSpec) bool {
	mime := strings.ToLower(strings.TrimSpace(a.MIMEType))
	if strings.HasPrefix(mime, "image/") {
		return true
	}
	switch strings.ToLower(strings.TrimSpace(a.Kind)) {
	case "contact_sheet_6view", "wireframe", "uv_checker", "blender_viewport_8view",
		"urp_filmstrip_8frame", "playmode_screenshot":
		return true
	}
	switch strings.ToLower(filepath.Ext(strings.TrimSpace(a.FilePath))) {
	case ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif":
		return true
	default:
		return false
	}
}

func assetVerificationHint(category string) string {
	switch category {
	case "3d-mesh-asset", "blender-dcc-asset":
		return "Inspect via 3d-qa-inspector (inspect_mesh_metrics / inspect_manifest_and_trajectory / render_contact_sheet_and_diagnostics) & multimodal contact sheets"
	case "unity-scene-yaml", "unity-prefab-yaml", "unity-material-yaml", "unity-yaml-asset":
		return "Inspect via unity-antigravity-v2 (unity_get_hierarchy / unity_inspect_object_deep / unity_capture_playmode) & targeted YAML header read"
	case "audio-asset":
		return "Verify via audio_sync_report metricsJson & SHA-256 provenance"
	case "texture-image-asset":
		return "Inspect visually via multimodal read_file and 3d-qa-inspector (inspect_texture_contract)"
	default:
		return "Inspect metadata, SHA-256, and runtime verification tools"
	}
}

// ExtractDiffFilesFromRawPatch parses a multi-file `git diff` string into
// per-file DiffFileSpec entries without blind 12 KB raw truncation, separating
// binary/3D/Unity YAML assets into structured metadata rows while preserving
// code diffs.
func ExtractDiffFilesFromRawPatch(rawDiff string) (codeDiff string, allFiles []DiffFileSpec) {
	trimmed := strings.TrimSpace(rawDiff)
	if trimmed == "" || !strings.Contains(trimmed, "diff --git ") {
		return trimmed, nil
	}
	const perCodeFileMaxChars = 16 * 1024
	var codeBuilder strings.Builder
	lines := strings.Split(trimmed, "\n")

	var current *DiffFileSpec
	var currentPatch strings.Builder
	flushCurrent := func() {
		if current == nil {
			return
		}
		patch := strings.TrimSpace(currentPatch.String())
		if current.IsBinaryOrAsset {
			if current.AssetSummary == "" {
				current.AssetSummary = summarizeAssetPatch(current.Category, patch, current.AddedLines, current.DeletedLines)
			}
		} else if patch != "" {
			if len(patch) > perCodeFileMaxChars {
				patch = patch[:perCodeFileMaxChars] + fmt.Sprintf("\n... (%s patch excerpt capped at %d bytes; read full file directly)", current.Path, perCodeFileMaxChars)
			}
			current.PatchExcerpt = patch
			if codeBuilder.Len() > 0 {
				codeBuilder.WriteString("\n\n")
			}
			codeBuilder.WriteString(patch)
		}
		allFiles = append(allFiles, *current)
		current = nil
		currentPatch.Reset()
	}

	for _, line := range lines {
		if strings.HasPrefix(line, "diff --git ") {
			flushCurrent()
			path := parseGitDiffHeaderPath(line)
			cat, isAsset := ClassifyAssetDiffKind(path)
			current = &DiffFileSpec{
				Path:            path,
				ChangeType:      "M",
				Category:        cat,
				IsBinaryOrAsset: isAsset,
			}
			currentPatch.WriteString(line)
			currentPatch.WriteByte('\n')
			continue
		}
		if current == nil {
			continue
		}
		switch {
		case strings.HasPrefix(line, "new file mode "):
			current.ChangeType = "A"
		case strings.HasPrefix(line, "deleted file mode "):
			current.ChangeType = "D"
		case strings.HasPrefix(line, "rename from "), strings.HasPrefix(line, "rename to "):
			current.ChangeType = "R"
		case strings.HasPrefix(line, "Binary files ") && strings.HasSuffix(strings.TrimSpace(line), " differ"):
			current.IsBinaryOrAsset = true
			if current.Category == "source-or-config" {
				current.Category = "compiled-binary"
			}
			current.AssetSummary = "binary payload changed"
		case strings.HasPrefix(line, "+") && !strings.HasPrefix(line, "+++"):
			current.AddedLines++
		case strings.HasPrefix(line, "-") && !strings.HasPrefix(line, "---"):
			current.DeletedLines++
		}
		currentPatch.WriteString(line)
		currentPatch.WriteByte('\n')
	}
	flushCurrent()

	metaSet := make(map[string]bool, len(allFiles))
	for _, f := range allFiles {
		if strings.HasSuffix(strings.ToLower(f.Path), ".meta") {
			metaSet[strings.TrimSuffix(f.Path, filepath.Ext(f.Path))] = true
		}
	}
	for i := range allFiles {
		if metaSet[allFiles[i].Path] {
			allFiles[i].HasMetaSidecar = true
		}
	}
	return strings.TrimSpace(codeBuilder.String()), allFiles
}

func parseGitDiffHeaderPath(header string) string {
	// Format: diff --git a/<path> b/<path>
	rest := strings.TrimSpace(strings.TrimPrefix(header, "diff --git "))
	if idx := strings.LastIndex(rest, " b/"); idx >= 0 {
		return strings.TrimSpace(rest[idx+3:])
	}
	fields := strings.Fields(rest)
	if len(fields) > 0 {
		last := fields[len(fields)-1]
		return strings.TrimPrefix(strings.TrimPrefix(last, "b/"), "a/")
	}
	return rest
}

func summarizeAssetPatch(category, patch string, added, deleted int) string {
	if strings.Contains(patch, "Binary files ") {
		return "binary asset modified"
	}
	if strings.HasPrefix(category, "unity-") {
		var tags []string
		seen := map[string]bool{}
		for _, line := range strings.Split(patch, "\n") {
			trimmed := strings.TrimSpace(strings.TrimLeft(line, "+-"))
			for _, marker := range []string{"GameObject:", "MonoBehaviour:", "Material:", "Transform:", "RectTransform:", "SceneRoots:", "m_Shader:"} {
				if strings.HasPrefix(trimmed, marker) && !seen[marker] {
					seen[marker] = true
					tags = append(tags, strings.TrimSuffix(marker, ":"))
				}
			}
			if len(tags) >= 5 {
				break
			}
		}
		if len(tags) > 0 {
			return fmt.Sprintf("Unity YAML (+%d/-%d lines; touched: %s)", added, deleted, strings.Join(tags, ", "))
		}
	}
	return fmt.Sprintf("structured asset diff (+%d/-%d lines)", added, deleted)
}

// BuildWorktreeStructuredDiff inspects changedFiles inside worktreePath against
// baseRevision, producing a structured per-file summary + binary/3D/Unity YAML
// asset metadata table without blind 12 KB whole-diff truncation.
func BuildWorktreeStructuredDiff(ctx context.Context, worktreePath, baseRevision string, changedFiles []string) (string, []DiffFileSpec) {
	if len(changedFiles) == 0 {
		return "CLEAN (0 changed files vs base revision)", nil
	}
	base := strings.TrimSpace(baseRevision)
	if base == "" {
		base = "HEAD"
	}
	metaPresent := make(map[string]bool, len(changedFiles))
	for _, rel := range changedFiles {
		clean := filepath.ToSlash(strings.TrimSpace(rel))
		if strings.HasSuffix(strings.ToLower(clean), ".meta") {
			metaPresent[clean[:len(clean)-5]] = true
		}
	}

	numstats := readGitNumstat(ctx, worktreePath, base)
	files := make([]DiffFileSpec, 0, len(changedFiles))
	for _, rel := range changedFiles {
		clean := filepath.ToSlash(strings.TrimSpace(rel))
		if clean == "" {
			continue
		}
		cat, isAsset := ClassifyAssetDiffKind(clean)
		spec := DiffFileSpec{
			Path:            clean,
			ChangeType:      "M",
			Category:        cat,
			IsBinaryOrAsset: isAsset,
			HasMetaSidecar:  metaPresent[clean],
		}
		if st, ok := numstats[clean]; ok {
			spec.AddedLines = st.added
			spec.DeletedLines = st.deleted
			if st.binary {
				spec.IsBinaryOrAsset = true
			}
		}
		absPath := filepath.Join(worktreePath, filepath.FromSlash(clean))
		if !spec.HasMetaSidecar {
			if _, err := os.Stat(absPath + ".meta"); err == nil {
				spec.HasMetaSidecar = true
			}
		}
		if info, err := os.Stat(absPath); err != nil {
			if os.IsNotExist(err) {
				spec.ChangeType = "D"
			}
		} else if !info.IsDir() {
			spec.SizeBytes = info.Size()
			if spec.IsBinaryOrAsset {
				spec.SHA256 = hashFileBounded(absPath, 256<<20)
				spec.AssetSummary = inspectDiskAssetSummary(absPath, cat)
			} else {
				spec.PatchExcerpt = readSingleFileGitDiff(ctx, worktreePath, base, clean, 16*1024)
			}
		}
		files = append(files, spec)
	}
	return FormatStructuredDiffSection(base, "", files), files
}

type gitNumstatEntry struct {
	added   int
	deleted int
	binary  bool
}

func readGitNumstat(ctx context.Context, worktreePath, base string) map[string]gitNumstatEntry {
	out := map[string]gitNumstatEntry{}
	if strings.TrimSpace(worktreePath) == "" {
		return out
	}
	cmd := exec.CommandContext(ctx, "git", "-C", worktreePath, "diff", "--numstat", base) //nolint:gosec // Local git read-only inspection on worktreePath.
	raw, err := cmd.Output()
	if err != nil {
		return out
	}
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		parts := strings.SplitN(line, "\t", 3)
		if len(parts) != 3 {
			continue
		}
		path := filepath.ToSlash(strings.TrimSpace(parts[2]))
		if parts[0] == "-" || parts[1] == "-" {
			out[path] = gitNumstatEntry{binary: true}
			continue
		}
		add, _ := strconv.Atoi(strings.TrimSpace(parts[0]))
		del, _ := strconv.Atoi(strings.TrimSpace(parts[1]))
		out[path] = gitNumstatEntry{added: add, deleted: del}
	}
	return out
}

func readSingleFileGitDiff(ctx context.Context, worktreePath, base, relPath string, maxBytes int) string {
	if strings.TrimSpace(worktreePath) == "" {
		return ""
	}
	cmd := exec.CommandContext(ctx, "git", "-C", worktreePath, "diff", "--no-color", base, "--", relPath) //nolint:gosec // Fixed git diff arguments for single relative path.
	raw, err := cmd.Output()
	if err != nil || len(raw) == 0 {
		return ""
	}
	text := strings.TrimSpace(string(raw))
	if maxBytes > 0 && len(text) > maxBytes {
		text = text[:maxBytes] + fmt.Sprintf("\n... (%s diff excerpt capped at %d bytes; read full file directly)", relPath, maxBytes)
	}
	return text
}

func hashFileBounded(path string, maxBytes int64) string {
	f, err := os.Open(path) //nolint:gosec // Hashing workspace file metadata for read-only QA table.
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	if _, err := io.CopyN(h, f, maxBytes); err != nil && err != io.EOF {
		return ""
	}
	return hex.EncodeToString(h.Sum(nil))
}

func inspectDiskAssetSummary(path, category string) string {
	if !strings.HasPrefix(category, "unity-") {
		return category
	}
	f, err := os.Open(path) //nolint:gosec // Bounded header scan of Unity YAML file.
	if err != nil {
		return category
	}
	defer func() { _ = f.Close() }()
	scanner := bufio.NewScanner(io.LimitReader(f, 64*1024))
	counts := map[string]int{}
	var order []string
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		for _, key := range []string{"GameObject:", "MonoBehaviour:", "Material:", "SceneRoots:", "m_Shader:"} {
			if line == key || strings.HasPrefix(line, key) {
				label := strings.TrimSuffix(key, ":")
				if counts[label] == 0 {
					order = append(order, label)
				}
				counts[label]++
			}
		}
	}
	if len(order) == 0 {
		return "Unity YAML asset"
	}
	parts := make([]string, 0, len(order))
	for _, k := range order {
		parts = append(parts, fmt.Sprintf("%s=%d", k, counts[k]))
	}
	return "Unity YAML header sample: " + strings.Join(parts, ", ")
}

// FormatStructuredDiffSection renders the per-file diff summary table, the
// dedicated binary/3D/Unity YAML asset metadata table, and non-binary code
// patch excerpts without blind 12 KB raw truncation.
func FormatStructuredDiffSection(baseRev, rawDiffSummary string, diffFiles []DiffFileSpec) string {
	base := strings.TrimSpace(baseRev)
	if base == "" {
		base = "HEAD"
	}
	files := diffFiles
	codeDiff := ""
	if len(files) == 0 && strings.TrimSpace(rawDiffSummary) != "" {
		extractedCode, extractedFiles := ExtractDiffFilesFromRawPatch(rawDiffSummary)
		if len(extractedFiles) > 0 {
			files = extractedFiles
			codeDiff = extractedCode
		}
	}

	if len(files) == 0 {
		if strings.TrimSpace(rawDiffSummary) == "" {
			return ""
		}
		return fmt.Sprintf("\nPrecomputed Worktree Diff Summary (against `%s`):\n%s\n", base, strings.TrimSpace(rawDiffSummary))
	}

	var b strings.Builder
	fmt.Fprintf(&b, "\nStructured Worktree Diff Summary (against `%s`, %d file(s) — zero blind 12 KB truncation):\n", base, len(files))
	b.WriteString("| # | File | Change | Category | Lines / Size | .meta Sidecar |\n")
	b.WriteString("|---|------|--------|----------|--------------|---------------|\n")

	var assetFiles []DiffFileSpec
	var codePatches []string
	for i, f := range files {
		cat := strings.TrimSpace(f.Category)
		isAsset := f.IsBinaryOrAsset
		if cat == "" {
			cat, isAsset = ClassifyAssetDiffKind(f.Path)
			f.Category = cat
			f.IsBinaryOrAsset = isAsset
		}
		change := strings.TrimSpace(f.ChangeType)
		if change == "" {
			change = "M"
		}
		metrics := fmt.Sprintf("+%d / -%d", f.AddedLines, f.DeletedLines)
		if f.IsBinaryOrAsset && f.SizeBytes > 0 {
			metrics = fmt.Sprintf("%d B", f.SizeBytes)
		} else if f.IsBinaryOrAsset && f.AddedLines == 0 && f.DeletedLines == 0 {
			metrics = "binary/asset"
		}
		sidecar := "n/a"
		if strings.HasPrefix(strings.ToLower(f.Path), "assets/") && !strings.HasSuffix(strings.ToLower(f.Path), ".meta") {
			if f.HasMetaSidecar {
				sidecar = "paired (.meta present)"
			} else {
				sidecar = "MISSING (.meta check required!)"
			}
		} else if f.HasMetaSidecar {
			sidecar = "present"
		}
		fmt.Fprintf(&b, "| %d | `%s` | %s | `%s` | %s | %s |\n", i+1, f.Path, change, cat, metrics, sidecar)
		if f.IsBinaryOrAsset {
			assetFiles = append(assetFiles, f)
		} else if strings.TrimSpace(f.PatchExcerpt) != "" {
			codePatches = append(codePatches, strings.TrimSpace(f.PatchExcerpt))
		}
	}

	if len(assetFiles) > 0 {
		b.WriteString("\nBinary / 3D / Unity YAML / Media Asset Metadata Table (inspect via verification MCP tools & multimodal evidence — raw binary/YAML dump omitted to prevent code diff truncation):\n")
		b.WriteString("| Asset Path | Asset Kind | Change | Size (Bytes) | SHA-256 | Sidecar (.meta) | Metadata & Required Verification |\n")
		b.WriteString("|------------|------------|--------|--------------|---------|-----------------|----------------------------------|\n")
		for _, a := range assetFiles {
			change := strings.TrimSpace(a.ChangeType)
			if change == "" {
				change = "M"
			}
			hashText := strings.TrimSpace(a.SHA256)
			if hashText == "" {
				hashText = "(verify on disk / manifest)"
			}
			sidecar := "no"
			if a.HasMetaSidecar {
				sidecar = "yes"
			}
			note := strings.TrimSpace(a.AssetSummary)
			hint := assetVerificationHint(a.Category)
			if note != "" {
				note = note + " — " + hint
			} else {
				note = hint
			}
			fmt.Fprintf(&b, "| `%s` | `%s` | %s | %d | `%s` | %s | %s |\n",
				a.Path, a.Category, change, a.SizeBytes, hashText, sidecar, note)
		}
	}

	if len(codePatches) > 0 {
		fmt.Fprintf(&b, "\nCode & Text File Diffs:\n```diff\n%s\n```\n", strings.Join(codePatches, "\n\n"))
	} else if codeDiff != "" {
		fmt.Fprintf(&b, "\nCode & Text File Diffs:\n```diff\n%s\n```\n", codeDiff)
	} else if strings.TrimSpace(rawDiffSummary) != "" && !strings.Contains(rawDiffSummary, "diff --git ") {
		fmt.Fprintf(&b, "\nAdditional Diff Notes:\n%s\n", strings.TrimSpace(rawDiffSummary))
	}
	return b.String()
}
