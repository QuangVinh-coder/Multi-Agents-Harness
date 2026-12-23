package daemon

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	envHarnessEvidenceDir      = "AO_HARNESS_EVIDENCE_DIR"
	envHarnessRevision         = "AO_HARNESS_REVISION"
	realAppRunnerReportName    = "realapp_runner_report.json"
	realAppRunnerReportKind    = "realapp_runner_report"
	realAppRunnerMaxOutputTail = 4000
)

type harnessRunnerEvidenceReport struct {
	Command    string `json:"command"`
	ExitCode   int    `json:"exitCode"`
	Passed     bool   `json:"passed"`
	TimedOut   bool   `json:"timedOut,omitempty"`
	Killed     bool   `json:"killed,omitempty"`
	DurationMs int64  `json:"durationMs"`
	Revision   string `json:"revision"`
	OutputTail string `json:"outputTail"`
}

func prepareHarnessRunnerEvidenceDir(configuredDataDir string, projectID domain.ProjectID, runID string) (string, error) {
	baseDir := strings.TrimSpace(configuredDataDir)
	if baseDir == "" {
		baseDir = strings.TrimSpace(os.Getenv("AO_DATA_DIR"))
	}
	if baseDir == "" {
		baseDir = filepath.Join(os.TempDir(), "ao-harness-runner-data")
	}
	dir := filepath.Join(
		baseDir,
		"harness-runner-evidence",
		sanitizeStudioPathSegment(string(projectID)),
		sanitizeStudioPathSegment(runID),
	)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return "", err
	}
	return dir, nil
}

// captureHarnessRunnerEvidenceArtifacts writes realapp_runner_report.json, masks secrets in it
// and every text file produced inside AO_HARNESS_EVIDENCE_DIR, hashes each non-empty file on
// disk, and registers it in SQLite with Producer = harness_runner. Nothing is registered when
// the report cannot be written or a file cannot be masked; the other files are masked even then.
func captureHarnessRunnerEvidenceArtifacts(
	ctx context.Context,
	store *sqlite.Store,
	projectID domain.ProjectID,
	sessionID domain.SessionID,
	runID, roundID, guildID, revision, profile, evidenceDir, command string,
	res harnessloop.LintTestResult,
	elapsed time.Duration,
) ([]sqlitestore.HarnessEvidenceArtifact, error) {
	if store == nil || strings.TrimSpace(evidenceDir) == "" {
		return nil, nil
	}
	exitCode := 0
	if !res.Passed {
		exitCode = 1
		if res.TimedOut {
			exitCode = 124
		} else if res.Killed {
			exitCode = 137
		}
	}
	outTail := strings.TrimSpace(secretredact.String(res.Output))
	if len(outTail) > realAppRunnerMaxOutputTail {
		outTail = outTail[len(outTail)-realAppRunnerMaxOutputTail:]
	}
	report := harnessRunnerEvidenceReport{
		Command:    strings.TrimSpace(secretredact.String(command)),
		ExitCode:   exitCode,
		Passed:     res.Passed,
		TimedOut:   res.TimedOut,
		Killed:     res.Killed,
		DurationMs: elapsed.Milliseconds(),
		Revision:   strings.TrimSpace(revision),
		OutputTail: outTail,
	}
	reportBytes, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("marshal %s: %w", realAppRunnerReportName, err)
	}
	reportPath := filepath.Join(evidenceDir, realAppRunnerReportName)
	writeErr := os.WriteFile(reportPath, append(reportBytes, '\n'), 0o600)
	// The command's own files stay on disk whether or not there is a report.
	redactErr := secretredact.EvidenceDir(evidenceDir)
	if writeErr != nil {
		return nil, errors.Join(fmt.Errorf("write %s: %w", reportPath, writeErr), redactErr)
	}
	if redactErr != nil {
		return nil, redactErr
	}

	var registered []sqlitestore.HarnessEvidenceArtifact
	cleanRoot := filepath.Clean(evidenceDir)
	walkErr := filepath.WalkDir(cleanRoot, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		info, statErr := d.Info()
		if statErr != nil || info.Size() == 0 {
			return nil
		}
		rel, relErr := filepath.Rel(cleanRoot, path)
		if relErr != nil {
			return nil
		}
		relSlash := filepath.ToSlash(rel)
		sum, hashErr := computeHarnessRunnerFileSHA256(path)
		if hashErr != nil {
			return fmt.Errorf("hash evidence file %s: %w", path, hashErr)
		}
		kind := inferHarnessRunnerEvidenceKind(relSlash, profile)
		mimeType := inferHarnessRunnerEvidenceMIME(path)
		metrics := map[string]any{
			"sizeBytes":    info.Size(),
			"relativePath": relSlash,
			"source":       envHarnessEvidenceDir,
		}
		if strings.EqualFold(relSlash, realAppRunnerReportName) {
			metrics["command"] = report.Command
			metrics["exitCode"] = report.ExitCode
			metrics["passed"] = report.Passed
			metrics["durationMs"] = report.DurationMs
		}
		art, regErr := store.RegisterHarnessEvidenceArtifact(ctx, sqlitestore.RegisterHarnessEvidenceArtifactInput{
			ProjectID:        projectID,
			SessionID:        sessionID,
			RunID:            runID,
			RoundID:          roundID,
			GuildID:          guildID,
			Kind:             kind,
			Producer:         sqlitestore.HarnessEvidenceProducerHarnessRunner,
			FilePath:         filepath.Clean(path),
			SHA256:           sum,
			MimeType:         mimeType,
			Metrics:          metrics,
			VerifiedRevision: revision,
		})
		if regErr != nil {
			return fmt.Errorf("register harness runner evidence %s: %w", relSlash, regErr)
		}
		registered = append(registered, art)
		return nil
	})
	if walkErr != nil {
		return registered, walkErr
	}
	return registered, nil
}

func computeHarnessRunnerFileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func inferHarnessRunnerEvidenceKind(relPath, profile string) string {
	norm := strings.ToLower(strings.TrimSpace(filepath.ToSlash(relPath)))
	base := filepath.Base(norm)
	ext := filepath.Ext(base)
	if base == realAppRunnerReportName {
		return realAppRunnerReportKind
	}
	isImage := ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".webp" || ext == ".bmp" || ext == ".gif"
	switch {
	case strings.Contains(base, "contact_sheet") || strings.Contains(base, "6view"):
		return sqlitestore.HarnessEvidenceContactSheet6View
	case strings.Contains(base, "wireframe"):
		return sqlitestore.HarnessEvidenceWireframe
	case strings.Contains(base, "uv_checker") || strings.Contains(base, "uvchecker"):
		return sqlitestore.HarnessEvidenceUVChecker
	case strings.Contains(base, "blender_viewport") || strings.Contains(base, "8view"):
		return sqlitestore.HarnessEvidenceBlenderViewport8View
	case strings.Contains(base, "filmstrip") || strings.Contains(base, "8frame"):
		return sqlitestore.HarnessEvidenceURPFilmstrip8Frame
	case strings.Contains(base, "audio_sync"):
		return sqlitestore.HarnessEvidenceAudioSyncReport
	case strings.Contains(base, "acid_race"):
		return sqlitestore.HarnessEvidenceACIDRaceReport
	case strings.Contains(base, "vram") || strings.Contains(base, "fps_profile"):
		return sqlitestore.HarnessEvidenceVRAMFPSProfile
	case strings.Contains(base, "redteam") || strings.Contains(base, "poc"):
		return sqlitestore.HarnessEvidenceRedteamPoC
	case strings.Contains(base, "http_transcript") || strings.Contains(base, "transcript"):
		return "http_transcript"
	case isImage && strings.Contains(base, "playmode"):
		return sqlitestore.HarnessEvidencePlaymodeScreenshot
	case isImage && strings.Contains(base, "browser"):
		return "browser_screenshot"
	case isImage:
		p := strings.ToLower(strings.TrimSpace(profile))
		if p == sqlitestore.HarnessVerificationProfileUnity3DStudio || strings.Contains(p, "unity") {
			return sqlitestore.HarnessEvidencePlaymodeScreenshot
		}
		return "browser_screenshot"
	case ext == ".json" || ext == ".xml" || ext == ".log" || ext == ".txt" || ext == ".tap" || ext == ".junit":
		return "test_report"
	default:
		return "runner_artifact"
	}
}

func inferHarnessRunnerEvidenceMIME(path string) string {
	ext := strings.ToLower(filepath.Ext(strings.TrimSpace(path)))
	switch ext {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".bmp":
		return "image/bmp"
	case ".json":
		return "application/json"
	case ".xml":
		return "application/xml"
	case ".log", ".txt", ".tap", ".md":
		return "text/plain"
	default:
		if detected := mime.TypeByExtension(ext); detected != "" {
			return detected
		}
		return "application/octet-stream"
	}
}
