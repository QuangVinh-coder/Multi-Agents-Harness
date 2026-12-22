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
			InterfaceContractsJSON: `{"rpcSchema":"v2","impactAudit":{"blastRadiusCallers":["CombatLoop.Tick"],"hazards":["Preserve .meta GUIDs on Hero.fbx"],"forbiddenTouches":["Assets/Scenes/Main.unity"],"regressionTests":["go test ./internal/review/..."],"harnessPrecedenceNote":"Harness V2 gates supersede legacy rules."}}`,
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
		"Pre-Execution Impact & Hazard Audit",
		"CombatLoop.Tick",
		"Preserve .meta GUIDs on Hero.fbx",
		"Assets/Scenes/Main.unity",
		"go test ./internal/review/...",
		`"rpcSchema":"v2"`,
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
		"Pre-Execution Impact & Hazard Audit",
		"Harness V2 Precedence",
		`"impactAudit"`,
		`"blastRadiusCallers"`,
		`"hazards"`,
		`"forbiddenTouches"`,
		`"regressionTests"`,
		`"harnessPrecedenceNote"`,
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
			ID:                     "SECRET_INTERNAL_CONTRACT_ID",
			NormalizedBrief:        "SECRET_INTERNAL_DESIGN_BRIEF",
			InterfaceContractsJSON: `{"impactAudit":{"hazards":["SECRET_IMPACT_AUDIT_HAZARD"]}}`,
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
		`"title"`,
		`"description"`,
		`"pocArtifactPath"`,
		`"pocSha256"`,
		`"surface"`,
		`"reproducible"`,
		`"attackVector"`,
		`"pocSteps"`,
		"using read-only inspection commands",
	} {
		if !strings.Contains(prompt, want) {
			t.Errorf("RedTeam prompt missing %q:\n%s", want, prompt)
		}
	}
	for _, leaked := range []string{"SECRET_INTERNAL_CONTRACT_ID", "SECRET_INTERNAL_DESIGN_BRIEF", "SECRET_IMPACT_AUDIT_HAZARD"} {
		if strings.Contains(prompt, leaked) || strings.Contains(system, leaked) {
			t.Fatalf("RedTeam prompt leaked white-box contract secret %q!", leaked)
		}
	}
	if !strings.Contains(system, "INFORMATION ISOLATION") {
		t.Errorf("RedTeam system prompt missing INFORMATION ISOLATION:\n%s", system)
	}
}

func TestBuildHarnessRedTeamPromptProfileAwareToolRules(t *testing.T) {
	baseManifest := &SurfaceManifestSpec{
		ManifestPath: "SurfaceManifest.json",
		Endpoints:    []string{"http://127.0.0.1:19877/health", "http://127.0.0.1:19877/status"},
		Ports:        []int{19877},
		PoCOutputDir: "PoC_Artifacts/round-1",
	}

	t.Run("unity-3d-studio enforces strict Unity MCP-only rules even on Codex", func(t *testing.T) {
		prompt, _ := reviewTexts(LaunchSpec{
			Harness:      domain.ReviewerCodex,
			WorkerID:     "sess-rt-unity",
			RunID:        "run-rt-unity",
			TargetSHA:    "rev-unity",
			ReviewerRole: ReviewerRoleRedTeam,
			HarnessRedTeam: &HarnessRedTeamSpec{
				SessionID:           "sess-rt-unity",
				RunID:               "run-rt-unity",
				RoundNo:             1,
				VerificationProfile: "unity-3d-studio",
				ExpectedRevision:    "rev-unity",
				SurfaceManifest:     baseManifest,
			},
		})
		for _, want := range []string{
			"verificationProfile=unity-3d-studio",
			"unity-antigravity-v2",
			"unity_capture_playmode",
			"1920x1080",
		} {
			if !strings.Contains(prompt, want) {
				t.Errorf("unity-3d-studio RedTeam prompt missing %q:\n%s", want, prompt)
			}
		}
		for _, forbidden := range []string{"Invoke-WebRequest", "curl"} {
			if strings.Contains(prompt, forbidden) {
				t.Errorf("unity-3d-studio RedTeam prompt must not allow shell HTTP tool %q:\n%s", forbidden, prompt)
			}
		}
	})

	for _, profile := range []string{"go-daemon", "web-app", "web", "generic"} {
		t.Run("Codex "+profile+" allows loopback HTTP black-box probes with strict read-only boundaries", func(t *testing.T) {
			prompt, _ := reviewTexts(LaunchSpec{
				Harness:      domain.ReviewerCodex,
				WorkerID:     domain.SessionID("sess-rt-" + profile),
				RunID:        "run-rt-" + profile,
				TargetSHA:    "rev-1",
				ReviewerRole: ReviewerRoleRedTeam,
				HarnessRedTeam: &HarnessRedTeamSpec{
					SessionID:           domain.SessionID("sess-rt-" + profile),
					RunID:               "run-rt-" + profile,
					RoundNo:             1,
					VerificationProfile: profile,
					ExpectedRevision:    "rev-1",
					SurfaceManifest:     baseManifest,
				},
			})
			for _, want := range []string{
				"verificationProfile=" + profile,
				"read-only loopback black-box HTTP probes",
				"curl",
				"Invoke-WebRequest",
				"127.0.0.1",
				"NEVER read repository source code",
				"NEVER send network requests to any non-loopback host",
				"leave `pocArtifactPath` empty",
			} {
				if !strings.Contains(prompt, want) {
					t.Errorf("%s Codex RedTeam prompt missing %q:\n%s", profile, want, prompt)
				}
			}
			if strings.Contains(prompt, "unity_capture_playmode") {
				t.Errorf("%s Codex RedTeam prompt must not require Unity MCP tools:\n%s", profile, prompt)
			}
		})
	}

	for _, harness := range []domain.ReviewerHarness{domain.ReviewerAgy, domain.ReviewerClaudeCode} {
		t.Run(string(harness)+" non-Unity keeps strict no-shell rule", func(t *testing.T) {
			prompt, _ := reviewTexts(LaunchSpec{
				Harness:      harness,
				WorkerID:     "sess-rt-ro",
				RunID:        "run-rt-ro",
				TargetSHA:    "rev-1",
				ReviewerRole: ReviewerRoleRedTeam,
				HarnessRedTeam: &HarnessRedTeamSpec{
					SessionID:           "sess-rt-ro",
					RunID:               "run-rt-ro",
					RoundNo:             1,
					VerificationProfile: "go-daemon",
					ExpectedRevision:    "rev-1",
					SurfaceManifest:     baseManifest,
				},
			})
			if !strings.Contains(prompt, "CRITICAL: Do NOT invoke shell commands") {
				t.Errorf("%s RedTeam prompt must keep strict no-shell rule:\n%s", harness, prompt)
			}
			for _, forbidden := range []string{"Invoke-WebRequest", "curl"} {
				if strings.Contains(prompt, forbidden) {
					t.Errorf("%s RedTeam prompt must not suggest shell tool %q:\n%s", harness, forbidden, prompt)
				}
			}
		})
	}
}

func TestPackPromptContext_LazyNonUnityQAAndSpecQAOmitUnityBoilerplateAndRenderProducer(t *testing.T) {
	goDaemonBackendPack := &PackPromptContext{
		PackID: "go-daemon", PackDisplayName: "Go Daemon & Backend Services",
		GuildID: "guild.netcode_backend", GuildDisplayName: "01 - Go Daemon, Storage & Loopback API",
		RequiredEvidenceKinds: []string{"http_transcript", "test_report"},
		AntiMockRules:         []string{"no_in_memory_fake_db_in_live_uat", "no_skipped_or_ignored_tests"},
		AllowedMCPServers:     []string{"ao"},
		RedTeamMode:           "loopback_http",
	}
	unityForbidden := []string{
		"Unity", "Blender", "URP", "PlayMode",
		"contact_sheet_6view", "wireframe", "uv_checker",
		"blender_viewport_8view", "urp_filmstrip_8frame", "playmode_screenshot",
		"3d-qa-inspector", "unity-antigravity-v2",
	}

	t.Run("non-Unity QA omits Unity/Blender/URP boilerplate and renders Producer column", func(t *testing.T) {
		qaPrompt, qaSys := BuildHarnessQAPrompt(LaunchSpec{
			Harness: domain.ReviewerAgy, WorkerID: "sess-go-1", RunID: "run-go-1",
			PackContext: goDaemonBackendPack,
			HarnessQA: &HarnessQASpec{
				SessionID: "sess-go-1", RunID: "run-go-1", GuildID: "guild.netcode_backend",
				ExpectedRevision: "rev-go-42", BaseRevision: "rev-go-00",
				AllowedFiles: "backend/internal/daemon/**", TaskTitle: "Verify SQLite transaction fencing",
				TaskPrompt: "Add revision fence check for loopback endpoint.",
				EvidenceArtifacts: []EvidenceArtifactSpec{
					{ACID: "AC-1", Kind: "test_report", Producer: "executor", FilePath: "artifacts/self_report.json", SHA256: "1111aaaa", VerifiedRevision: "rev-go-42"},
					{ACID: "AC-1", Kind: "realapp_runner_report", Producer: "harness_runner", FilePath: "harness-runner-evidence/p/run/realapp_runner_report.json", SHA256: "2222bbbb", VerifiedRevision: "rev-go-42"},
					{ACID: "AC-2", Kind: "http_transcript", Producer: "independent_qa", FilePath: "qa-evidence/transcript.json", SHA256: "3333cccc", VerifiedRevision: "rev-go-42"},
				},
			},
		})
		for _, want := range []string{
			"Go Daemon & Backend Services (`go-daemon`)",
			"01 - Go Daemon, Storage & Loopback API (`guild.netcode_backend`)",
			"`http_transcript`, `test_report`",
			"`no_in_memory_fake_db_in_live_uat`, `no_skipped_or_ignored_tests`",
			"| # | AC | Kind | Producer | Real File Path |",
			"| `test_report` | `executor` |",
			"| `realapp_runner_report` | `harness_runner` |",
			"| `http_transcript` | `independent_qa` |",
			"distrust `executor`-only artifacts for Layer 2",
		} {
			if !strings.Contains(qaPrompt, want) {
				t.Errorf("non-Unity QA prompt missing %q:\n%s", want, qaPrompt)
			}
		}
		for _, bad := range unityForbidden {
			if strings.Contains(qaPrompt, bad) || strings.Contains(qaSys, bad) {
				t.Errorf("non-Unity QA prompt leaked Unity/3D string %q", bad)
			}
		}
	})

	t.Run("non-Unity SpecQA renders only active pack/guild evidence and omits Unity boilerplate", func(t *testing.T) {
		specPrompt, specSys := BuildHarnessSpecQAPrompt(LaunchSpec{
			Harness: domain.ReviewerClaudeCode, WorkerID: "sess-go-spec", BatchID: "batch-go-1",
			RunID: "run-spec-go", ReviewerRole: ReviewerRoleSpecQA, PackContext: goDaemonBackendPack,
			HarnessSpecQA: &HarnessSpecQASpec{
				SessionID: "sess-go-spec", BatchID: "batch-go-1", RunID: "run-spec-go",
				GuildID: "guild.netcode_backend", TaskTitle: "Loopback SSE replay cursor",
				TaskPrompt: "Ensure change_log replay resumes after seq without gaps.", AllowedFiles: "backend/internal/httpd/**",
			},
		})
		for _, want := range []string{
			"Go Daemon & Backend Services (`go-daemon`)",
			`"guildId": "guild.netcode_backend"`,
			`"requiredEvidenceKind": "http_transcript"`,
			"`no_in_memory_fake_db_in_live_uat`",
			"(`ao`)",
			"Pre-Execution Impact & Hazard Audit",
			"Harness V2 Precedence",
			`"impactAudit"`,
			`"blastRadiusCallers"`,
			`"hazards"`,
			`"forbiddenTouches"`,
			`"regressionTests"`,
			`"harnessPrecedenceNote"`,
		} {
			if !strings.Contains(specPrompt, want) {
				t.Errorf("non-Unity SpecQA prompt missing %q:\n%s", want, specPrompt)
			}
		}
		for _, bad := range unityForbidden {
			if strings.Contains(specPrompt, bad) || strings.Contains(specSys, bad) {
				t.Errorf("non-Unity SpecQA prompt leaked Unity/3D string %q", bad)
			}
		}
	})

	t.Run("custom pack with visual evidence marks visual mode and defaults empty producer to executor", func(t *testing.T) {
		webPack := &PackPromptContext{
			PackID: "custom-web", PackDisplayName: "Custom Web Pack",
			GuildID: "guild.frontend_ui", GuildDisplayName: "01 - Frontend UI",
			RequiredEvidenceKinds: []string{"browser_screenshot"},
			VisualEvidenceKinds:   []string{"browser_screenshot"},
			AntiMockRules:         []string{"no_mock_api_in_e2e"},
			AllowedMCPServers:     []string{"ao", "cua"},
		}
		qaPrompt, qaSys := BuildHarnessQAPrompt(LaunchSpec{
			Harness: domain.ReviewerAgy, WorkerID: "sess-web-1", RunID: "run-web-1",
			PackContext: webPack,
			HarnessQA: &HarnessQASpec{
				SessionID: "sess-web-1", RunID: "run-web-1", ExpectedRevision: "rev-web-1",
				EvidenceArtifacts: []EvidenceArtifactSpec{
					{ACID: "AC-1", Kind: "browser_screenshot", FilePath: "shots/home.bin", SHA256: "aaaa", VerifiedRevision: "rev-web-1"},
				},
			},
		})
		for _, want := range []string{
			"Visual Evidence Kinds: `browser_screenshot`",
			"| `browser_screenshot` | `executor` |",
			"**MULTIMODAL_VISUAL_INSPECTION_REQUIRED**",
			"(`ao`, `cua`)",
		} {
			if !strings.Contains(qaPrompt, want) {
				t.Errorf("custom visual pack QA prompt missing %q:\n%s", want, qaPrompt)
			}
		}
		for _, bad := range unityForbidden {
			if strings.Contains(qaPrompt, bad) || strings.Contains(qaSys, bad) {
				t.Errorf("custom visual pack QA prompt leaked Unity/3D string %q", bad)
			}
		}
	})
}

func TestPackPromptContext_RedTeamRespectsModeMCPAndCodexLoopbackPolicy(t *testing.T) {
	manifest := &SurfaceManifestSpec{
		ManifestPath: "SurfaceManifest.json",
		Endpoints:    []string{"http://127.0.0.1:19877/api/v1/health"},
		Ports:        []int{19877},
		PoCOutputDir: "PoC_Artifacts/round-1",
	}

	t.Run("Codex loopback_http allows loopback probes, renders pack rules, omits Unity and white-box secrets", func(t *testing.T) {
		prompt, sys := BuildHarnessRedTeamPrompt(LaunchSpec{
			Harness: domain.ReviewerCodex, WorkerID: "sess-rt-go", RunID: "run-rt-go",
			TargetSHA: "rev-go-1", ReviewerRole: ReviewerRoleRedTeam,
			QualityContract: &QualityContractSpec{ID: "SHOULD_NEVER_LEAK", NormalizedBrief: "TOP_SECRET_WHITEBOX_BRIEF"},
			PackContext: &PackPromptContext{
				PackID: "go-daemon", PackDisplayName: "Go Daemon & Backend Services",
				GuildID: "guild.qa_perf_redteam", AllowedMCPServers: []string{"cua", "playtest-probe"},
				RedTeamMode: "loopback_http", AllowCodexLoopbackHTTP: true,
				RedTeamPromptRules: []string{"Verify bearer token rejection on protected loopback routes.", "Test malformed JSON bodies and concurrent request bursts."},
			},
			HarnessRedTeam: &HarnessRedTeamSpec{
				SessionID: "sess-rt-go", RunID: "run-rt-go", RoundNo: 1,
				ExpectedRevision: "rev-go-1", SurfaceManifest: manifest,
			},
		})
		for _, want := range []string{
			"redTeamMode=loopback_http", "read-only loopback black-box HTTP probes", "curl", "Invoke-WebRequest",
			"Verify bearer token rejection on protected loopback routes.", "Test malformed JSON bodies and concurrent request bursts.",
		} {
			if !strings.Contains(prompt, want) {
				t.Errorf("Codex loopback_http RedTeam prompt missing %q:\n%s", want, prompt)
			}
		}
		for _, bad := range []string{"SHOULD_NEVER_LEAK", "TOP_SECRET_WHITEBOX_BRIEF", "unity-antigravity-v2", "unity_capture_playmode", "1920x1080", "VRAM"} {
			if strings.Contains(prompt, bad) || strings.Contains(sys, bad) {
				t.Errorf("Codex loopback_http RedTeam prompt leaked forbidden string %q", bad)
			}
		}
	})

	t.Run("Codex custom mobile_probe with AllowCodexLoopbackHTTP=false blocks curl/Invoke-WebRequest", func(t *testing.T) {
		prompt, _ := BuildHarnessRedTeamPrompt(LaunchSpec{
			Harness: domain.ReviewerCodex, WorkerID: "sess-rt-mob", RunID: "run-rt-mob",
			TargetSHA: "rev-mob-1", ReviewerRole: ReviewerRoleRedTeam,
			PackContext: &PackPromptContext{
				PackID: "custom-mobile", PackDisplayName: "Custom Mobile Pack",
				AllowedMCPServers: []string{"cua"}, RedTeamMode: "mobile_probe",
				AllowCodexLoopbackHTTP: false, RedTeamPromptRules: []string{"Exercise deep-link navigation bounds via cua only."},
			},
			HarnessRedTeam: &HarnessRedTeamSpec{
				SessionID: "sess-rt-mob", RunID: "run-rt-mob", RoundNo: 1,
				ExpectedRevision: "rev-mob-1", SurfaceManifest: manifest,
			},
		})
		for _, want := range []string{"redTeamMode=mobile_probe", "shell HTTP probing is disabled", "Exercise deep-link navigation bounds via cua only.", "(`cua`)"} {
			if !strings.Contains(prompt, want) {
				t.Errorf("mobile_probe RedTeam prompt missing %q:\n%s", want, prompt)
			}
		}
		for _, forbidden := range []string{"curl", "Invoke-WebRequest", "unity-antigravity-v2"} {
			if strings.Contains(prompt, forbidden) {
				t.Errorf("mobile_probe RedTeam prompt must not contain %q:\n%s", forbidden, prompt)
			}
		}
	})
}
