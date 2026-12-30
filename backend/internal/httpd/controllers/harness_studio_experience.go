package controllers

import (
	"context"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func (c *HarnessStudioController) listProjectExperienceQuery(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-experience")
		return
	}
	c.serveProjectExperience(w, r, studioProjectID(r), strings.TrimSpace(r.URL.Query().Get("guildId")))
}

func (c *HarnessStudioController) listProjectExperienceByGuild(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-experience/{guildId}")
		return
	}
	c.serveProjectExperience(w, r, studioProjectID(r), strings.TrimSpace(chi.URLParam(r, "guildId")))
}

func (c *HarnessStudioController) serveProjectExperience(w http.ResponseWriter, r *http.Request, pid domain.ProjectID, rawGuildID string) {
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	limit, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("limit")))
	guildFilter := strings.TrimSpace(rawGuildID)
	if strings.EqualFold(guildFilter, "all") {
		guildFilter = ""
	} else if guildFilter != "" {
		if canonical, _, ok := harnessloop.ResolveCanonicalStudioGuildID(guildFilter); ok {
			guildFilter = canonical
		}
	}

	var (
		memories []store.HarnessExperienceMemory
		err      error
	)
	if guildFilter != "" && limit > 0 {
		memories, err = c.Store.ListTopHarnessExperienceMemories(r.Context(), pid, guildFilter, limit)
	} else {
		memories, err = c.Store.ListHarnessExperienceMemories(r.Context(), pid, guildFilter)
		if err == nil && limit > 0 && len(memories) > limit {
			memories = memories[:limit]
		}
	}
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	if memories == nil {
		memories = []store.HarnessExperienceMemory{}
	}
	respGuild := rawGuildID
	if respGuild == "" {
		respGuild = "all"
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessExperienceResponse{
		ProjectID: pid,
		GuildID:   respGuild,
		Memories:  memories,
	})
}

func (c *HarnessStudioController) upsertProjectExperience(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/projects/{projectId}/harness-experience")
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	if !c.authorizeStudioMutation(w, r, pid) {
		return
	}
	var in UpsertHarnessExperienceRequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	guildID := strings.TrimSpace(in.GuildID)
	if canonical, _, ok := harnessloop.ResolveCanonicalStudioGuildID(guildID); ok {
		guildID = canonical
	}
	mem, err := c.Store.UpsertHarnessExperienceMemory(r.Context(), store.UpsertHarnessExperienceMemoryInput{
		ID:                strings.TrimSpace(in.ID),
		ProjectID:         pid,
		GuildID:           guildID,
		SourceSessionID:   in.SourceSessionID,
		SourceRoundID:     strings.TrimSpace(in.SourceRoundID),
		DefectFingerprint: strings.TrimSpace(in.DefectFingerprint),
		Severity:          strings.TrimSpace(in.Severity),
		Symptom:           strings.TrimSpace(in.Symptom),
		RootCause:         strings.TrimSpace(in.RootCause),
		GuardrailRule:     strings.TrimSpace(in.GuardrailRule),
		ReproCheck:        strings.TrimSpace(in.ReproCheck),
		PromotedGateCmd:   strings.TrimSpace(in.PromotedGateCmd),
		Status:            strings.TrimSpace(in.Status),
	})
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	c.mirrorExperienceMarkdownBestEffort(r.Context(), pid, mem.GuildID)
	envelope.WriteJSON(w, http.StatusOK, UpsertHarnessExperienceResponse{Memory: mem})
}

func (c *HarnessStudioController) seedProjectExperience(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/projects/{projectId}/harness-experience/seed")
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	if !c.authorizeStudioMutation(w, r, pid) {
		return
	}
	var in SeedHarnessExperienceRequest
	if r.Body != nil {
		if err := decodeJSON(r, &in); err != nil && !stderrors.Is(err, io.EOF) {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
			return
		}
	}
	seeds := in.Memories
	if len(seeds) == 0 {
		loaded, loadErr := LoadOperationalPitfallsSeed(c.DefaultSeedPath, c.resolveProjectPath(r.Context(), pid))
		if loadErr != nil {
			envelope.WriteAPIError(w, r, http.StatusInternalServerError, "internal", "HARNESS_EXPERIENCE_SEED_MISSING", loadErr.Error(), nil)
			return
		}
		seeds = loaded
	}
	memories, inserted, err := c.Store.BulkSeedHarnessExperienceMemories(r.Context(), pid, seeds)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	if memories == nil {
		memories = []store.HarnessExperienceMemory{}
	}
	seenGuilds := map[string]bool{}
	for _, m := range memories {
		if !seenGuilds[m.GuildID] {
			seenGuilds[m.GuildID] = true
			c.mirrorExperienceMarkdownBestEffort(r.Context(), pid, m.GuildID)
		}
	}
	seededCount := inserted
	if seededCount == 0 && len(memories) > 0 {
		seededCount = len(memories)
	}
	envelope.WriteJSON(w, http.StatusOK, SeedHarnessExperienceResponse{
		ProjectID:   pid,
		SeededCount: seededCount,
		Memories:    memories,
	})
}

func (c *HarnessStudioController) resolveProjectPath(ctx context.Context, pid domain.ProjectID) string {
	if c == nil || c.Projects == nil || pid == "" {
		return ""
	}
	res, err := c.Projects.Get(ctx, pid)
	if err != nil || res.Project == nil || res.Project.FolderMissing {
		return ""
	}
	return strings.TrimSpace(res.Project.Path)
}

func (c *HarnessStudioController) mirrorExperienceMarkdownBestEffort(ctx context.Context, pid domain.ProjectID, guildID string) {
	if c == nil || c.Store == nil || strings.TrimSpace(guildID) == "" {
		return
	}
	projPath := c.resolveProjectPath(ctx, pid)
	if projPath == "" {
		return
	}
	eng := &harnessloop.ExperienceEngine{Store: c.Store}
	_, _ = eng.MirrorGuildMarkdownCard(ctx, pid, projPath, guildID)
}

// LoadOperationalPitfallsSeed reads `.harness/seed/operational_pitfalls_9.json` from an explicit override,
// project workspace root, daemon working directory, executable parent tree, or compile-time repository root.
func LoadOperationalPitfallsSeed(explicitPath, projectRoot string) ([]store.SeedHarnessExperienceMemoryInput, error) {
	const relSeedPath = ".harness/seed/operational_pitfalls_9.json"
	var candidates []string
	addCand := func(p string) {
		trimmed := strings.TrimSpace(p)
		if trimmed != "" {
			candidates = append(candidates, filepath.Clean(trimmed))
		}
	}
	if strings.TrimSpace(explicitPath) != "" {
		addCand(explicitPath)
	}
	if strings.TrimSpace(projectRoot) != "" {
		addCand(filepath.Join(projectRoot, filepath.FromSlash(relSeedPath)))
	}
	if wd, err := os.Getwd(); err == nil && wd != "" {
		dir := wd
		for range 5 {
			addCand(filepath.Join(dir, filepath.FromSlash(relSeedPath)))
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
			dir = parent
		}
	}
	if exe, err := os.Executable(); err == nil && exe != "" {
		dir := filepath.Dir(exe)
		for range 4 {
			addCand(filepath.Join(dir, filepath.FromSlash(relSeedPath)))
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
			dir = parent
		}
	}
	if _, srcFile, _, ok := runtime.Caller(0); ok && srcFile != "" {
		// backend/internal/httpd/controllers/harness_studio.go -> repo root is 4 parents up.
		repoRoot := filepath.Clean(filepath.Join(filepath.Dir(srcFile), "..", "..", "..", ".."))
		addCand(filepath.Join(repoRoot, filepath.FromSlash(relSeedPath)))
	}

	var lastErr error
	for _, cand := range candidates {
		raw, err := os.ReadFile(cand)
		if err != nil {
			lastErr = err
			continue
		}
		var seeds []store.SeedHarnessExperienceMemoryInput
		if uErr := json.Unmarshal(raw, &seeds); uErr != nil {
			return nil, fmt.Errorf("parse operational pitfalls seed %s: %w", cand, uErr)
		}
		if len(seeds) == 0 {
			return nil, fmt.Errorf("operational pitfalls seed %s is empty", cand)
		}
		return seeds, nil
	}
	if lastErr != nil {
		return nil, fmt.Errorf("locate %s: %w", relSeedPath, lastErr)
	}
	return nil, fmt.Errorf("locate %s: file not found", relSeedPath)
}
