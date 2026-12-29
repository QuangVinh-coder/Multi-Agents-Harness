package packs

import (
	"slices"
	"testing"
)

func TestBuildPackPromptContextProjectsGuildCatalogForBatchArchitect(test *testing.T) {
	for _, packID := range []string{PackIDUnity3DStudio, PackIDGoDaemon} {
		test.Run(packID, func(test *testing.T) {
			activePack, loadError := ResolvePack("", packID)
			if loadError != nil {
				test.Fatalf("ResolvePack(%q): %v", packID, loadError)
			}

			batchContext := BuildPackPromptContext(activePack, "")
			if len(batchContext.Guilds) != len(activePack.Guilds) {
				test.Fatalf("batch catalog guild count = %d, want %d", len(batchContext.Guilds), len(activePack.Guilds))
			}
			for index, expectedGuild := range activePack.Guilds {
				projected := batchContext.Guilds[index]
				if projected.ID != expectedGuild.ID ||
					projected.DepartmentNo != expectedGuild.DepartmentNo ||
					projected.DisplayName != expectedGuild.DisplayName ||
					projected.DefaultRoleTier != expectedGuild.DefaultRoleTier {
					test.Fatalf("guild[%d] metadata mismatch: got %+v, want %+v", index, projected, expectedGuild)
				}
				if !slices.Equal(projected.AllowedWriteGlobs, expectedGuild.AllowedWriteGlobs) {
					test.Fatalf("guild[%d] allowedWriteGlobs = %v, want %v", index, projected.AllowedWriteGlobs, expectedGuild.AllowedWriteGlobs)
				}
				if !slices.Equal(projected.RequiredEvidenceKinds, expectedGuild.RequiredEvidenceKinds) {
					test.Fatalf("guild[%d] requiredEvidenceKinds = %v, want %v", index, projected.RequiredEvidenceKinds, expectedGuild.RequiredEvidenceKinds)
				}
				if !slices.Equal(projected.AntiMockRules, expectedGuild.AntiMockRules) {
					test.Fatalf("guild[%d] antiMockRules = %v, want %v", index, projected.AntiMockRules, expectedGuild.AntiMockRules)
				}
			}

			// Mutating the projected slices must not alter the source DomainPack.
			if len(batchContext.Guilds) > 0 && len(batchContext.Guilds[0].AllowedWriteGlobs) > 0 {
				originalGlob := activePack.Guilds[0].AllowedWriteGlobs[0]
				batchContext.Guilds[0].AllowedWriteGlobs[0] = "mutated/**"
				if activePack.Guilds[0].AllowedWriteGlobs[0] != originalGlob {
					test.Fatalf("mutating projected AllowedWriteGlobs altered source pack")
				}
			}

			// Single-guild prompt contexts must omit the full catalog so reviewer prompts stay compact.
			singleGuildContext := BuildPackPromptContext(activePack, activePack.Guilds[0].ID)
			if len(singleGuildContext.Guilds) != 0 {
				test.Fatalf("single-guild context leaked %d catalog entries", len(singleGuildContext.Guilds))
			}
			if singleGuildContext.GuildID != activePack.Guilds[0].ID {
				test.Fatalf("single-guild context GuildID = %q, want %q", singleGuildContext.GuildID, activePack.Guilds[0].ID)
			}
		})
	}
}
