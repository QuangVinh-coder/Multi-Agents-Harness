package review

import (
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

func TestReviewTextsIncludesMultiPRQueue(t *testing.T) {
	spec := launchSpec()
	spec.RunID = "run-2"
	spec.PRURL = "https://github.com/o/r/pull/2"
	spec.TargetSHA = "sha2"
	spec.ReviewIndex = 1
	spec.ReviewQueue = []ports.ReviewTask{
		{RunID: "run-1", PRURL: "https://github.com/o/r/pull/1", TargetSHA: "sha1"},
		{RunID: "run-2", PRURL: "https://github.com/o/r/pull/2", TargetSHA: "sha2"},
	}

	prompt, _ := reviewTexts(spec)
	for _, want := range []string{
		"AO created 2 review tasks",
		"Review every queued PR and record a result for each one",
		"Complete every review task in the queue autonomously",
		"Do not ask the user whether to continue to the next PR",
		"* 1. https://github.com/o/r/pull/1 (head commit sha1, run run-1)",
		"* 2. https://github.com/o/r/pull/2 (head commit sha2, run run-2)",
		"Do these steps in order for each PR",
		"skip it without retrying and continue with the next queued PR",
		"gh api --method POST repos/{owner}/{repo}/pulls/{number}/reviews --input - --jq '.id' <<'AO_REVIEW_EOF'\n{",
		"ao review submit --session mer-1 --run <run-id> --verdict <approved|changes_requested> --review-id <id-from-step-1> --body - <<'AO_REVIEW_EOF'\n<your full review markdown>\nAO_REVIEW_EOF\n",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("prompt missing %q:\n%s", want, prompt)
		}
	}
}

// The worker hears about a review only through the reviewer's inline GitHub
// comments, each forwarded as a required change. Required findings must be
// inline, and optional suggestions must not be.
func TestReviewPromptRequiresInlineCommentsForRequiredChanges(t *testing.T) {
	prompt, system := reviewTexts(LaunchSpec{WorkerID: "mer-1", PRURL: "https://github.com/o/r/pull/1", TargetSHA: "sha1", RunID: "run-1"})
	if !strings.Contains(prompt, "implementation pull request(s) owned by worker session mer-1") || !strings.Contains(system, "implementation PRs owned by a worker") {
		t.Fatalf("native review prompts must identify their owned implementation scope:\n%s\n%s", prompt, system)
	}
	for _, want := range []string{
		"The worker receives only your inline comments, never the summary",
		"Put every finding that requires a change in \"comments\" as its own inline comment",
		"including design-level findings",
		"Leave optional or nice-to-have suggestions out of \"comments\"",
		"Omit \"comments\" only when nothing needs to change.",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("review prompt missing %q:\n%s", want, prompt)
		}
	}
	if !strings.Contains(system, "Every finding that requires a change must be its own inline comment") {
		t.Fatalf("reviewer system prompt must require inline findings:\n%s", system)
	}
	if strings.Contains(prompt, "omit the field for a review with no inline comments") {
		t.Fatalf("review prompt still makes inline comments optional:\n%s", prompt)
	}
}

// Review text reaches the submit commands through a quoted heredoc, so the
// reviewer never shell-escapes it. Read-only sandboxes that cannot create a
// here-document temp file fall back to the printf pipe, and a failing submit
// is retried at most twice instead of looping.
func TestReviewPromptSubmitsThroughHeredocWithBoundedFallback(t *testing.T) {
	prompt, _ := reviewTexts(launchSpec())
	for _, want := range []string{
		"Do not shell-escape anything inside it",
		"Put the closing AO_REVIEW_EOF alone on its own line with no indentation",
		"never write a line that is exactly AO_REVIEW_EOF inside the review text",
		"cannot create a temp file for the here document",
		"`printf '%s' '<the same text>' | <the same command without the heredoc>`",
		"replace every single quote in the text with '\\''",
		"If step 1 produced no review id, leave out `--review-id <id-from-step-1>` entirely",
		"Do not retry a failing submit command more than twice",
		"If step 2 still fails, stop and report the command's error output",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("review prompt missing %q:\n%s", want, prompt)
		}
	}
	for _, stale := range []string{"do not use a heredoc", "Keep the JSON on one line", "--reviews -"} {
		if strings.Contains(prompt, stale) {
			t.Fatalf("review prompt still contains %q:\n%s", stale, prompt)
		}
	}
}

func TestSingleLineSubmitExamples(t *testing.T) {
	for _, harness := range []domain.ReviewerHarness{domain.ReviewerAgy, domain.ReviewerCodex} {
		post, record, _ := reviewSubmitExamples(LaunchSpec{Harness: harness, WorkerID: "worker-1"})
		wantPost := "gh api"
		if harness == domain.ReviewerCodex {
			wantPost = "ao review post-github --session worker-1"
		}
		if strings.HasPrefix(wantPost, "ao ") && !strings.HasSuffix(post, " | "+wantPost) ||
			wantPost == "gh api" && !strings.Contains(post, " | gh api ") {
			t.Errorf("%s unexpected GitHub posting command: %q", harness, post)
		}
		for _, cmd := range []string{post, record} {
			if strings.Contains(cmd, "<<") || strings.Contains(cmd, "\n") || !strings.HasPrefix(cmd, "printf '%s'") {
				t.Errorf("%s expected single-line pipeline, got %q", harness, cmd)
			}
		}
	}
}

func TestCodexReviewChecksRunBeforePosting(t *testing.T) {
	prompt, _ := reviewTexts(LaunchSpec{Harness: domain.ReviewerCodex, WorkerID: "worker-1", RunID: "run-1"})
	for _, want := range []string{
		`"runId":"<run-id>"`,
		" | ao review post-github --session worker-1",
		"Use only ao review post-github for step 1, never gh api directly",
		"the run is not active, skip that task without posting or recording",
		"check review run before posting",
	} {
		if !strings.Contains(prompt, want) {
			t.Errorf("Codex review prompt missing %q", want)
		}
	}
	if strings.Contains(prompt, " | gh api --method POST") {
		t.Fatal("Codex review prompt bypasses the run check")
	}
}

func TestHarnessQAPromptToolGuidanceByAdapter(t *testing.T) {
	qaSpec := &HarnessQASpec{
		SessionID:        "worker-1",
		RunID:            "run-1",
		ExpectedRevision: "abc123",
		BaseRevision:     "base000",
	}

	codexPrompt, _ := reviewTexts(LaunchSpec{
		Harness:   domain.ReviewerCodex,
		WorkerID:  "worker-1",
		HarnessQA: qaSpec,
	})
	for _, want := range []string{
		"using read-only inspection commands",
		"your sandbox is strictly read-only",
		"Do NOT modify files or run compilers/test runners",
	} {
		if !strings.Contains(codexPrompt, want) {
			t.Errorf("Codex QA prompt missing %q:\n%s", want, codexPrompt)
		}
	}
	for _, forbidden := range []string{
		"using ONLY built-in file read/search tools",
		"Do NOT invoke shell commands",
	} {
		if strings.Contains(codexPrompt, forbidden) {
			t.Errorf("Codex QA prompt must not contain %q:\n%s", forbidden, codexPrompt)
		}
	}

	for _, harness := range []domain.ReviewerHarness{domain.ReviewerAgy, domain.ReviewerClaudeCode} {
		prompt, _ := reviewTexts(LaunchSpec{
			Harness:   harness,
			WorkerID:  "worker-1",
			HarnessQA: qaSpec,
		})
		for _, want := range []string{
			"using ONLY built-in file read/search tools",
			"CRITICAL: Do NOT invoke shell commands",
		} {
			if !strings.Contains(prompt, want) {
				t.Errorf("%s QA prompt missing %q:\n%s", harness, want, prompt)
			}
		}
	}
}

func TestHarnessCTOPromptToolGuidanceByAdapter(t *testing.T) {
	ctoSpec := &HarnessCTOSpec{
		SessionID: "worker-1",
		Revision:  "abc123",
	}

	codexPrompt, _ := reviewTexts(LaunchSpec{
		Harness:    domain.ReviewerCodex,
		WorkerID:   "worker-1",
		HarnessCTO: ctoSpec,
	})
	if !strings.Contains(codexPrompt, "using read-only inspection commands") {
		t.Errorf("Codex CTO prompt missing read-only command guidance:\n%s", codexPrompt)
	}
	if strings.Contains(codexPrompt, "do not invoke shell commands") {
		t.Errorf("Codex CTO prompt must not forbid read-only shell commands:\n%s", codexPrompt)
	}

	agyPrompt, _ := reviewTexts(LaunchSpec{
		Harness:    domain.ReviewerAgy,
		WorkerID:   "worker-1",
		HarnessCTO: ctoSpec,
	})
	if !strings.Contains(agyPrompt, "using ONLY built-in file read/search tools") {
		t.Errorf("Agy CTO prompt missing built-in read tool guidance:\n%s", agyPrompt)
	}
}

func TestHarnessQAPromptMultimodalZeroTrustContractEvidenceAndAssetDiffTable(t *testing.T) {
	fullPrompt := strings.Repeat("Full detailed combat combo & shader rim-light specification without truncation. ", 220)
	qaSpec := &HarnessQASpec{
		SessionID:           "worker-3d-1",
		RunID:               "run-qa-7",
		GuildID:             "guild.3d_techart",
		VerificationProfile: "unity-3d-studio",
		ExpectedRevision:    "rev-777",
		BaseRevision:        "rev-000",
		AllowedFiles:        "Assets/Art/Characters/Hero/**,Assets/Scripts/Combat/**",
		TaskTitle:           "Hero Greatsword 3-Hit Combo & URP Rim Shader",
		TaskPrompt:          fullPrompt,
		ReportSummary:       "Executor claims all 12 tests passed and mesh has 4200 tris.",
		QualityContract: &QualityContractSpec{
			ID:              "qc-hero-1",
			NormalizedBrief: "Deliver Hero greatsword combo mesh/rig/URP shader with revision-fenced 6-view & 8-frame evidence.",
			Criteria: []AcceptanceCriterionSpec{
				{
					ID:                   "AC-1",
					GuildID:              "guild.3d_techart",
					Title:                "Silhouette & Normal Integrity",
					Description:          "Zero inverted normals and clean 6-view contact sheet.",
					VerificationMethod:   "Run 3d-qa-inspector inspect_mesh_metrics and visually inspect contact_sheet_6view PNG.",
					AntiMockRule:         "No placeholder cube or mocked metrics JSON.",
					RequiredEvidenceKind: "contact_sheet_6view",
					Mandatory:            true,
				},
				{
					ID:                   "AC-2",
					GuildID:              "guild.vfx_rendering",
					Title:                "URP Rim Shader Filmstrip",
					Description:          "SRP Batcher compatible with 8-frame filmstrip.",
					VerificationMethod:   "Inspect urp_filmstrip_8frame and live Unity console logs.",
					AntiMockRule:         "No skipped shader variants or [Ignore] attributes.",
					RequiredEvidenceKind: "urp_filmstrip_8frame",
					Mandatory:            true,
				},
			},
			Rubric: []RubricCriterionSpec{
				{
					Dimension:     "Visual & Technical Fidelity",
					Description:   "Clean topology, valid UV0, zero URP shader errors.",
					Weight:        1.0,
					PassThreshold: "All mandatory ACs pass with matching sha256 and verifiedRevision.",
				},
			},
		},
		EvidenceArtifacts: []EvidenceArtifactSpec{
			{
				ACID:             "AC-1",
				Kind:             "contact_sheet_6view",
				FilePath:         "QA_Artifacts/Hero/contact_sheet_6view.png",
				SHA256:           "aaaa1111bbbb2222",
				MIMEType:         "image/png",
				MetricsJSON:      `{"triangles":4200,"uvOverlap":0}`,
				VerifiedRevision: "rev-777",
			},
			{
				ACID:             "AC-2",
				Kind:             "urp_filmstrip_8frame",
				FilePath:         "QA_Artifacts/Hero/urp_filmstrip_8frame.png",
				SHA256:           "cccc3333dddd4444",
				MIMEType:         "image/png",
				MetricsJSON:      `{"frames":8,"consoleErrors":0}`,
				VerifiedRevision: "rev-stale-001",
			},
		},
		DiffFiles: []DiffFileSpec{
			{
				Path:            "Assets/Art/Characters/Hero/Hero.fbx",
				ChangeType:      "A",
				SizeBytes:       1048576,
				SHA256:          "fbxsha256",
				HasMetaSidecar:  true,
				IsBinaryOrAsset: true,
			},
			{
				Path:            "Assets/Art/Characters/Hero/HeroArena.unity",
				ChangeType:      "M",
				SizeBytes:       524288,
				SHA256:          "unitysha256",
				HasMetaSidecar:  true,
				IsBinaryOrAsset: true,
				AssetSummary:    "Unity YAML header sample: GameObject=14, MonoBehaviour=9",
			},
			{
				Path:         "Assets/Scripts/Combat/HeroComboController.cs",
				ChangeType:   "M",
				AddedLines:   42,
				DeletedLines: 5,
				PatchExcerpt: "diff --git a/Assets/Scripts/Combat/HeroComboController.cs b/Assets/Scripts/Combat/HeroComboController.cs\n+public sealed class HeroComboController {}",
			},
		},
	}

	prompt, system := BuildHarnessQAPrompt(LaunchSpec{
		Harness:   domain.ReviewerAgy,
		WorkerID:  "worker-3d-1",
		HarnessQA: qaSpec,
	})

	if !strings.Contains(prompt, strings.TrimSpace(fullPrompt)) {
		t.Fatal("QA prompt truncated the full original task prompt")
	}
	for _, want := range []string{
		"Hero Greatsword 3-Hit Combo & URP Rim Shader",
		"ZERO TRUST ON EXECUTOR SELF-REPORTS",
		"Untrusted Executor Self-Report (DO NOT TRUST WITHOUT INDEPENDENT VERIFICATION)",
		"multimodal `read_file`",
		"AC-1",
		"AC-2",
		"verificationMethod",
		"antiMockRule",
		"requiredEvidenceKind",
		"Visual & Technical Fidelity",
		"QA_Artifacts/Hero/contact_sheet_6view.png",
		"aaaa1111bbbb2222",
		"MULTIMODAL_VISUAL_INSPECTION_REQUIRED",
		"STALE_MISMATCH (expected rev-777)",
		"Binary / 3D / Unity YAML / Media Asset Metadata Table",
		"Assets/Art/Characters/Hero/Hero.fbx",
		"3d-mesh-asset",
		"Assets/Art/Characters/Hero/HeroArena.unity",
		"unity-scene-yaml",
		"public sealed class HeroComboController",
	} {
		if !strings.Contains(prompt, want) {
			t.Errorf("QA prompt missing %q", want)
		}
	}
	if !strings.Contains(system, "NEVER trust Executor self-reports") {
		t.Errorf("QA system prompt missing zero-trust rule:\n%s", system)
	}
}

func TestExtractDiffFilesFromRawPatchSeparatesUnityAnd3DAssetsWithoutTruncatingCode(t *testing.T) {
	hugeUnityYAML := "diff --git a/Assets/Scenes/Arena.unity b/Assets/Scenes/Arena.unity\n" +
		"--- a/Assets/Scenes/Arena.unity\n+++ b/Assets/Scenes/Arena.unity\n@@ -1,3 +1,500 @@\n" +
		strings.Repeat("+GameObject:\n+  m_Name: Pillar\n", 900)
	binaryFBX := "diff --git a/Assets/Art/Boss.fbx b/Assets/Art/Boss.fbx\nnew file mode 100644\nBinary files /dev/null and b/Assets/Art/Boss.fbx differ\n"
	metaSidecar := "diff --git a/Assets/Art/Boss.fbx.meta b/Assets/Art/Boss.fbx.meta\nnew file mode 100644\n--- /dev/null\n+++ b/Assets/Art/Boss.fbx.meta\n@@ -0,0 +1,2 @@\n+guid: 1234567890abcdef\n"
	trailingCS := "diff --git a/Assets/Scripts/BossAI.cs b/Assets/Scripts/BossAI.cs\n--- a/Assets/Scripts/BossAI.cs\n+++ b/Assets/Scripts/BossAI.cs\n@@ -1,2 +1,4 @@\n+public class BossAI { public int Phase = 2; }\n"

	raw := strings.Join([]string{hugeUnityYAML, binaryFBX, metaSidecar, trailingCS}, "\n")
	if len(raw) <= 12*1024 {
		t.Fatalf("expected raw diff > 12KB to test anti-truncation, got %d bytes", len(raw))
	}

	section := FormatStructuredDiffSection("base-sha", raw, nil)
	if !strings.Contains(section, "public class BossAI { public int Phase = 2; }") {
		t.Fatalf("trailing C# diff was lost behind huge Unity YAML:\n%s", section)
	}
	if strings.Contains(section, "m_Name: Pillar") {
		t.Fatalf("raw Unity YAML body leaked into code diff instead of metadata table:\n%s", section)
	}
	for _, want := range []string{
		"`Assets/Scenes/Arena.unity` | `unity-scene-yaml`",
		"`Assets/Art/Boss.fbx` | `3d-mesh-asset`",
		"paired (.meta present)",
	} {
		if !strings.Contains(section, want) {
			t.Errorf("structured diff section missing %q:\n%s", want, section)
		}
	}
}

func TestBuildHarnessSpecQAPromptLocksShiftLeftContract(t *testing.T) {
	spec := LaunchSpec{
		Harness:      domain.ReviewerClaudeCode,
		WorkerID:     "sess-spec-1",
		BatchID:      "batch-9",
		RunID:        "run-spec-1",
		ReviewerRole: ReviewerRoleSpecQA,
		HarnessSpecQA: &HarnessSpecQASpec{
			SessionID:           "sess-spec-1",
			BatchID:             "batch-9",
			RunID:               "run-spec-1",
			GuildID:             "guild.vfx_rendering",
			VerificationProfile: "unity-3d-studio",
			TaskTitle:           "Boss Fireball Dissolve VFX",
			TaskPrompt:          "Implement URP dissolve shader and 8-frame impact VFX.",
			AllowedFiles:        "Assets/Shaders/**,Assets/VFX/**",
			ExperienceMemories:  []string{"Disable ShaderUtil.allowAsyncCompilation and prime Camera.Render() before asserting shader pass."},
		},
	}

	prompt, system := reviewTexts(spec)
	for _, want := range []string{
		"Phase 2 Shift-Left Quality Contract",
		"BEFORE execution starts",
		"Boss Fireball Dissolve VFX",
		"Implement URP dissolve shader and 8-frame impact VFX.",
		"Disable ShaderUtil.allowAsyncCompilation",
		`"status": "CONTRACT_LOCKED"`,
		`"verificationMethod"`,
		`"antiMockRule"`,
		`"requiredEvidenceKind"`,
		`"rubric"`,
		"CRITICAL: Do NOT invoke shell commands",
	} {
		if !strings.Contains(prompt, want) {
			t.Errorf("SpecQA prompt missing %q:\n%s", want, prompt)
		}
	}
	if !strings.Contains(system, "Phase 2 Shift-Left SpecQA Architect") {
		t.Errorf("unexpected SpecQA system prompt:\n%s", system)
	}
}

func TestBuildHarnessRedTeamPromptEnforcesBlackBoxIsolation(t *testing.T) {
	spec := LaunchSpec{
		Harness:      domain.ReviewerCodex,
		WorkerID:     "sess-rt-1",
		RunID:        "run-rt-1",
		TargetSHA:    "rev-rt-9",
		ReviewerRole: ReviewerRoleRedTeam,
		// Populate contract & QA fields on LaunchSpec to verify BuildHarnessRedTeamPrompt NEVER leaks them!
		QualityContract: &QualityContractSpec{
			ID:              "SECRET_INTERNAL_CONTRACT_ID",
			NormalizedBrief: "SECRET_INTERNAL_DESIGN_BRIEF",
		},
		HarnessRedTeam: &HarnessRedTeamSpec{
			SessionID:        "sess-rt-1",
			RunID:            "run-rt-1",
			RoundNo:          2,
			ExpectedRevision: "rev-rt-9",
			SurfaceManifest: &SurfaceManifestSpec{
				ManifestPath:  "SurfaceManifest.json",
				BuildPath:     "Builds/GameProject3D.exe",
				Endpoints:     []string{"http://127.0.0.1:19877/rpc"},
				Ports:         []int{19877},
				InputControls: []string{"WASD", "LeftClick", "MerchantBuyInput"},
				UIElements:    []string{"MerchantQuantityField", "BuyButton"},
				PoCOutputDir:  "PoC_Artifacts/round-2",
			},
		},
	}

	prompt, system := reviewTexts(spec)
	for _, want := range []string{
		"Phase 5 Adversarial Black-Box Red-Team",
		"SurfaceManifest.json",
		"http://127.0.0.1:19877/rpc",
		"MerchantQuantityField",
		"PoC_Artifacts/round-2",
		`"status": "REDTEAM_FAIL"`,
		`"attackVector"`,
		`"pocSteps"`,
		"using read-only inspection commands",
	} {
		if !strings.Contains(prompt, want) {
			t.Errorf("RedTeam prompt missing %q:\n%s", want, prompt)
		}
	}
	for _, leaked := range []string{"SECRET_INTERNAL_CONTRACT_ID", "SECRET_INTERNAL_DESIGN_BRIEF"} {
		if strings.Contains(prompt, leaked) || strings.Contains(system, leaked) {
			t.Fatalf("RedTeam prompt leaked white-box contract secret %q!", leaked)
		}
	}
	if !strings.Contains(system, "INFORMATION ISOLATION") {
		t.Errorf("RedTeam system prompt missing INFORMATION ISOLATION:\n%s", system)
	}
}
