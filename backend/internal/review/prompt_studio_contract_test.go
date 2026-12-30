package review

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
)

func TestSpecQAUsesActiveCatalogAndPlannedOwners(test *testing.T) {
	for _, packID := range []string{packs.PackIDUnity3DStudio, packs.PackIDGoDaemon} {
		test.Run(packID, func(test *testing.T) {
			activePack, loadError := packs.ResolvePack("", packID)
			require.NoError(test, loadError)
			catalog := packs.BuildPackPromptContext(activePack, "")
			require.Len(test, catalog.Guilds, len(activePack.Guilds))
			owner := activePack.Guilds[1].ID
			plan := &HarnessSpecQASpec{
				PackContext: &PackPromptContext{PackID: packID, Guilds: catalog.Guilds},
				PlannedTasks: []PlannedTaskSpec{{
					NodeID: "node-apple", GuildID: owner, Title: "Apple picker",
					AllowedFilesScope: "fruit/**", TaskPrompt: "Count every ripe apple.",
				}},
			}
			prompt, _ := BuildHarnessSpecQAPrompt(LaunchSpec{HarnessSpecQA: plan})
			for _, guild := range activePack.Guilds {
				require.Contains(test, prompt, guild.ID)
				require.Contains(test, prompt, guild.DisplayName)
			}
			for _, required := range []string{"Active Domain Pack Guilds", "Planned Phase 3 Tasks in This Batch",
				"departmentNo", "allowedWriteGlobs", "requiredEvidenceKinds", "antiMockRules",
				"node-apple", "Apple picker", "fruit/**", "Count every ripe apple.", `"guildId": "` + owner + `"`} {
				require.Contains(test, prompt, required)
			}
			require.NotContains(test, prompt, "guild.app_code")
			plan.PlannedTasks = nil
			prompt, _ = BuildHarnessSpecQAPrompt(LaunchSpec{HarnessSpecQA: plan})
			require.Contains(test, prompt, `"guildId": "`+activePack.Guilds[0].ID+`"`)
			require.NotContains(test, prompt, "guild.app_code")
		})
	}
}

func TestContractFormatterKeepsFullTextAndSharedAdvice(test *testing.T) {
	criteria := []AcceptanceCriterionSpec{{
		ID: "fruit", GuildID: "orchard", Title: "Apple", Description: "Ripe\nand intact",
		VerificationMethod: "Count each apple", AntiMockRule: "Use the real tree", RequiredEvidenceKind: "photo", Mandatory: true,
	}, {ID: "style", Title: "Clear names"}}
	expected := "- **fruit** (`MANDATORY` [guild=orchard]): Apple\n  - Requirement: Ripe\nand intact\n  - `verificationMethod`: Count each apple\n  - `antiMockRule`: Use the real tree\n  - `requiredEvidenceKind`: `photo`\n- **style** (`ADVISORY`): Clear names\n"
	require.Equal(test, expected, FormatAcceptanceCriteria(criteria))
	require.Contains(test, formatQualityContractSection(&QualityContractSpec{Criteria: criteria}), expected)
}
