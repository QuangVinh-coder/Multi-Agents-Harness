package review

import (
	"fmt"
	"strings"
)

// FormatAcceptanceCriteria gives workers, repair sessions and independent
// reviewers the same requirements and verification steps, in contract order.
// WARNING: Keep the full text intact. A title alone can omit a blocking check.
func FormatAcceptanceCriteria(criteria []AcceptanceCriterionSpec) string {
	var builder strings.Builder
	for index, criterion := range criteria {
		criterionID := strings.TrimSpace(criterion.ID)
		if criterionID == "" {
			criterionID = strings.TrimSpace(criterion.ACID)
		}
		if criterionID == "" {
			criterionID = fmt.Sprintf("AC-%d", index+1)
		}
		badge := "MANDATORY"
		if !criterion.Mandatory {
			badge = "ADVISORY"
		}
		guildTag := ""
		if strings.TrimSpace(criterion.GuildID) != "" {
			guildTag = fmt.Sprintf(" [guild=%s]", strings.TrimSpace(criterion.GuildID))
		}
		headline := strings.TrimSpace(criterion.Title)
		description := strings.TrimSpace(criterion.Description)
		if headline == "" {
			headline = description
			description = ""
		}
		fmt.Fprintf(&builder, "- **%s** (`%s`%s): %s\n", criterionID, badge, guildTag, headline)
		if description != "" {
			fmt.Fprintf(&builder, "  - Requirement: %s\n", description)
		}
		verificationMethod := strings.TrimSpace(criterion.VerificationMethod)
		if verificationMethod != "" {
			fmt.Fprintf(&builder, "  - `verificationMethod`: %s\n", verificationMethod)
		}
		antiMockRule := strings.TrimSpace(criterion.AntiMockRule)
		if antiMockRule != "" {
			fmt.Fprintf(&builder, "  - `antiMockRule`: %s\n", antiMockRule)
		}
		requiredEvidenceKind := strings.TrimSpace(criterion.RequiredEvidenceKind)
		if requiredEvidenceKind != "" {
			fmt.Fprintf(&builder, "  - `requiredEvidenceKind`: `%s`\n", requiredEvidenceKind)
		}
	}
	return builder.String()
}
