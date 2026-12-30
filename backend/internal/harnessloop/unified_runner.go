package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// UnifiedRunStore is an optional SQLite store extension satisfied by *store.Store
// persisting V2 Unified DAG Engine runs and append-only batch traces.
type UnifiedRunStore interface {
	BatchTraceStore
	UpsertHarnessUnifiedRun(ctx context.Context, in store.UpsertHarnessUnifiedRunInput) (store.HarnessUnifiedRun, error)
	GetHarnessUnifiedRun(ctx context.Context, batchID string) (store.HarnessUnifiedRun, error)
	ListHarnessUnifiedRuns(ctx context.Context, projectID domain.ProjectID, limit int) ([]store.HarnessUnifiedRun, error)
	ListActiveHarnessUnifiedRuns(ctx context.Context, projectID domain.ProjectID) ([]store.HarnessUnifiedRun, error)
	UpdateHarnessUnifiedRunState(ctx context.Context, in store.UpdateHarnessUnifiedRunStateInput) (store.HarnessUnifiedRun, error)
}

var (
	ErrUnifiedRunNotPaused         = errors.New("harness unified run is not awaiting step approval")
	ErrUnifiedReplayTargetNotFound = errors.New("replay target node or phase not found in batch")
)

// UnifiedRunRequest configures a V2 Unified DAG Engine execution across
// preset (quick | standard | full-studio) x runMode (step | unattended).
type UnifiedRunRequest struct {
	ProjectID                    domain.ProjectID
	BatchID                      string
	PackID                       string
	Preset                       string
	RunMode                      string
	Brief                        string
	RootSessionID                domain.SessionID
	WorkspaceRoot                string
	SessionIDs                   []domain.SessionID
	IntegrationSessionID         domain.SessionID
	DurationHours                float64
	MaxParallel                  int
	MaxRepairIterations          int
	MaxTokenBudget               int
	QuarantineOnStuck            bool
	DisableQuarantine            bool
	RequestedMCPServers          []string
	LeaseWaitTimeout             time.Duration
	LeaseTTL                     time.Duration
	LintCmd                      string
	TestCmd                      string
	LintTimeout                  time.Duration
	EnforceTrustedProducerLayer2 bool
	TrustedProducerEvidenceKinds map[string]bool

	InitialNodes              []store.UpsertHarnessProductionDAGNodeInput
	IntakePlannerFn           func(ctx context.Context, projectID domain.ProjectID, batchID, brief string) ([]store.UpsertHarnessProductionDAGNodeInput, error)
	QualityContract           *store.HarnessQualityContract
	SpecQAFn                  func(ctx context.Context, inv SpecQAInvocation) (SpecQAOutput, error)
	ResolveNodeWorkspaceFn    func(ctx context.Context, node store.HarnessProductionDAGNode) (string, error)
	EnsureNodeSessionFn       func(ctx context.Context, node store.HarnessProductionDAGNode, guild store.HarnessStudioGuild) (domain.SessionID, error)
	SpecialistExecFn          func(ctx context.Context, inv SpecialistTurnInvocation) (SpecialistTurnOutput, error)
	InitialExecFn             func(ctx context.Context, req InitialExecRequest) error
	AutoFixFn                 func(ctx context.Context, req FixRequest) error
	AutoFixFreshSessionFn     func(ctx context.Context, req FreshSessionFixRequest) error
	AutoQAFn                  func(ctx context.Context, req QARequest) (QAResult, error)
	AutoCTOFn                 func(ctx context.Context, req CTORequest) (CTOResult, error)
	RunLintFn                 func(ctx context.Context, worktreePath, lintCmd, testCmd string, env []string, timeout time.Duration) (LintTestResult, error)
	RunAntimockFn             func(ctx context.Context, in AntimockInput) (AntimockResult, error)
	GuildQAFn                 func(ctx context.Context, inv GuildQAInvocation) (QAResult, error)
	IntegratedUATFn           func(ctx context.Context, inv IntegratedUATInvocation) (IntegratedUATOutput, error)
	FourPolarRoles            *store.HarnessFourPolarRoles
	SurfaceManifest           SurfaceManifest
	BuildManifestFn           func(ctx context.Context, targetRevision string) (SurfaceManifest, error)
	RunRedTeamHackerFn        func(ctx context.Context, inv RedTeamTurnInvocation) (RedTeamTurnOutput, error)
	RedTeamRepairFn           func(ctx context.Context, order GuildRedTeamRepairOrder) (newRevision string, err error)
	PersistRedTeamPoCDir      string
	ReleaseMergeFn            func(ctx context.Context, projectID domain.ProjectID, batchID, finalRevision string, nodes []store.HarnessProductionDAGNode) (mergedRevision string, err error)
	RollbackNodeChangesFn     func(ctx context.Context, req NodeRollbackRequest) error
	FallbackCandidates        []store.HarnessRoleEndpoint
	ExcludedProvidersOrModels []store.HarnessRoleEndpoint
	AdditionalDefects         []ResolvedDefectInput
	ExperienceTopK            int
	CheckInteractiveFn        func(ctx context.Context) (needsInput bool, detail string)
	TokenUsageFn              func(ctx context.Context, batchID string) int
}

// ReplayUnifiedRunRequest resets a failed/quarantined node (or phase) and optional downstream dependents
// back to PENDING while preserving upstream DONE nodes and the locked QualityContract, then re-launches.
type ReplayUnifiedRunRequest struct {
	ProjectID       domain.ProjectID
	BatchID         string
	FromNodeID      string
	FromPhase       int
	ResetDownstream bool
	RunMode         string
	Note            string
	BaseRequest     *UnifiedRunRequest
}

// UnifiedRunState exposes durable V2 Unified Run metadata plus live node counts and final result.
type UnifiedRunState struct {
	store.HarnessUnifiedRun
	TotalNodes       int                 `json:"totalNodes"`
	DoneNodes        []string            `json:"doneNodes"`
	QuarantinedNodes []string            `json:"quarantinedNodes"`
	BlockedNodes     []string            `json:"blockedNodes"`
	RunningNodes     []string            `json:"runningNodes,omitempty"`
	PendingNodes     []string            `json:"pendingNodes,omitempty"`
	Result           *StudioDAGRunResult `json:"result,omitempty"`
	WaitingFor       string              `json:"waitingFor,omitempty"` // who writes in the project folder while the run waits for it
}

type activeUnifiedBatchRun struct {
	mu      sync.Mutex
	state   UnifiedRunState
	lastReq UnifiedRunRequest
	stopCh  chan struct{}
	doneCh  chan struct{}
	stopped bool
}

func (r UnifiedRunRequest) toStudioDAGRequest(shouldStop func() bool) StudioDAGRunRequest {
	return StudioDAGRunRequest{
		ProjectID: r.ProjectID, BatchID: r.BatchID, PackID: r.PackID, RunMode: r.RunMode,
		RootSessionID: r.RootSessionID, WorkspaceRoot: r.WorkspaceRoot, Brief: r.Brief,
		RequestedMCPServers: r.RequestedMCPServers, MaxParallelNodes: r.MaxParallel,
		LeaseWaitTimeout: r.LeaseWaitTimeout, LeaseTTL: r.LeaseTTL,
		LintCmd: r.LintCmd, TestCmd: r.TestCmd, LintTimeout: r.LintTimeout,
		EnforceTrustedProducerLayer2: r.EnforceTrustedProducerLayer2,
		TrustedProducerEvidenceKinds: r.TrustedProducerEvidenceKinds,
		ShouldStopFn:                 shouldStop,
		QuarantineOnStuck:            r.QuarantineOnStuck, DisableQuarantine: r.DisableQuarantine,
		RollbackNodeChangesFn: r.RollbackNodeChangesFn, FallbackCandidates: r.FallbackCandidates,
		ExcludedProvidersOrModels: r.ExcludedProvidersOrModels,
		InitialNodes:              r.InitialNodes, IntakePlannerFn: r.IntakePlannerFn,
		QualityContract: r.QualityContract, SpecQAFn: r.SpecQAFn,
		ResolveNodeWorkspaceFn: r.ResolveNodeWorkspaceFn, EnsureNodeSessionFn: r.EnsureNodeSessionFn,
		SpecialistExecFn: r.SpecialistExecFn, InitialExecFn: r.InitialExecFn,
		AutoFixFn: r.AutoFixFn, AutoFixFreshSessionFn: r.AutoFixFreshSessionFn,
		AutoQAFn: r.AutoQAFn, AutoCTOFn: r.AutoCTOFn,
		RunLintFn: r.RunLintFn, RunAntimockFn: r.RunAntimockFn, GuildQAFn: r.GuildQAFn,
		IntegratedUATFn: r.IntegratedUATFn, FourPolarRoles: r.FourPolarRoles,
		SurfaceManifest: r.SurfaceManifest, BuildManifestFn: r.BuildManifestFn,
		RunRedTeamHackerFn: r.RunRedTeamHackerFn, RedTeamRepairFn: r.RedTeamRepairFn,
		PersistRedTeamPoCDir: r.PersistRedTeamPoCDir, ReleaseMergeFn: r.ReleaseMergeFn,
		AdditionalDefects: r.AdditionalDefects, ExperienceTopK: r.ExperienceTopK,
		CheckInteractiveFn: r.CheckInteractiveFn,
		quick:              strings.EqualFold(strings.TrimSpace(r.Preset), store.HarnessUnifiedPresetQuick),
	}
}

func unifiedPresetPhases(preset string) ([]int, error) {
	switch strings.ToLower(strings.TrimSpace(preset)) {
	case store.HarnessUnifiedPresetQuick:
		return []int{store.HarnessDAGPhaseNoSpecialistExec}, nil
	case store.HarnessUnifiedPresetStandard:
		return []int{
			store.HarnessDAGPhaseNoIntakeDAG,
			store.HarnessDAGPhaseNoQualityContract,
			store.HarnessDAGPhaseNoSpecialistExec,
			store.HarnessDAGPhaseNoIntegratedUAT,
		}, nil
	case "", store.HarnessUnifiedPresetFullStudio:
		return []int{
			store.HarnessDAGPhaseNoIntakeDAG,
			store.HarnessDAGPhaseNoQualityContract,
			store.HarnessDAGPhaseNoSpecialistExec,
			store.HarnessDAGPhaseNoIntegratedUAT,
			store.HarnessDAGPhaseNoBlackboxRedTeam,
			store.HarnessDAGPhaseNoReleaseDistill,
		}, nil
	default:
		return nil, fmt.Errorf("invalid unified preset %q (want quick, standard, or full-studio)", preset)
	}
}

// Convenience wrappers on StudioDAGOrchestrator delegating to its StudioDAGBatchRunner.
func (o *StudioDAGOrchestrator) StartUnifiedRun(ctx context.Context, req UnifiedRunRequest) (UnifiedRunState, error) {
	return o.runner().StartUnifiedRun(ctx, req)
}
func (o *StudioDAGOrchestrator) GetUnifiedRunState(ctx context.Context, projectID domain.ProjectID, batchID string) (UnifiedRunState, bool, error) {
	return o.runner().GetUnifiedRunState(ctx, projectID, batchID)
}
func (o *StudioDAGOrchestrator) WaitUnifiedRun(ctx context.Context, batchID string) (UnifiedRunState, error) {
	return o.runner().WaitUnifiedRun(ctx, batchID)
}
func (o *StudioDAGOrchestrator) ContinueBatchRun(ctx context.Context, projectID domain.ProjectID, batchID string) (UnifiedRunState, error) {
	return o.runner().ContinueBatchRun(ctx, projectID, batchID)
}
func (o *StudioDAGOrchestrator) StopBatchRun(ctx context.Context, projectID domain.ProjectID, batchID string) (UnifiedRunState, error) {
	return o.runner().StopBatchRun(ctx, projectID, batchID)
}
func (o *StudioDAGOrchestrator) ReplayBatchRun(ctx context.Context, req ReplayUnifiedRunRequest) (UnifiedRunState, error) {
	return o.runner().ReplayBatchRun(ctx, req)
}

// StartUnifiedRun persists and launches an asynchronous Unified DAG Engine run.
// WARNING: Check for specialist tasks before changing the run or its saved phase status.
func (r *StudioDAGBatchRunner) StartUnifiedRun(ctx context.Context, req UnifiedRunRequest) (UnifiedRunState, error) {
	if r == nil || r.Orchestrator == nil || r.Orchestrator.Store == nil {
		return UnifiedRunState{}, errors.New("unified batch runner orchestrator and store are required")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	pid := domain.ProjectID(strings.TrimSpace(string(req.ProjectID)))
	if pid == "" {
		return UnifiedRunState{}, errors.New("projectId is required")
	}
	preset := strings.ToLower(strings.TrimSpace(req.Preset))
	if preset == "" {
		preset = store.HarnessUnifiedPresetFullStudio
	}
	phases, err := unifiedPresetPhases(preset)
	if err != nil {
		return UnifiedRunState{}, err
	}
	runMode := strings.ToLower(strings.TrimSpace(req.RunMode))
	if runMode == "" {
		runMode = store.HarnessUnifiedRunModeStep
	}
	if !store.IsValidHarnessUnifiedRunMode(runMode) {
		return UnifiedRunState{}, fmt.Errorf("invalid unified runMode %q", req.RunMode)
	}
	batchID := strings.TrimSpace(req.BatchID)
	if batchID == "" {
		batchID = "unified-batch-" + uuid.NewString()
	}
	req.ProjectID, req.BatchID, req.Preset, req.RunMode = pid, batchID, preset, runMode
	refusal := r.refuseUnsuitableRun(ctx, pid, req)
	if refusal == nil {
		refusal = r.requirePlannedTasks(ctx, req, true)
	}
	if refusal != nil {
		return UnifiedRunState{}, refusal
	}

	now := r.now().Truncate(time.Millisecond)
	var deadlineAt *time.Time
	if req.DurationHours > 0 {
		d := now.Add(time.Duration(req.DurationHours * float64(time.Hour)))
		deadlineAt = &d
	}
	maxRepair := req.MaxRepairIterations
	if maxRepair <= 0 {
		maxRepair = store.HarnessDefaultMaxRepairIterations
	}
	packID := strings.ToLower(strings.TrimSpace(req.PackID))
	// WARNING: Direct batch callers also have to pass shell admission before
	// any run row or start trace is written.
	_, packError := packs.LoadEffectivePacks(req.WorkspaceRoot)
	if packError != nil {
		return UnifiedRunState{}, packError
	}
	policy, _ := r.Orchestrator.Store.GetHarnessProjectPolicy(ctx, pid)
	activePack, packFound := ResolveActiveDomainPack(req.WorkspaceRoot, policy, packID)
	if packFound {
		packID = activePack.ID
	}
	savedRealApp := ""
	commandReader, supportsRealApp := r.Orchestrator.Store.(interface {
		GetProjectRealAppTestCommand(context.Context, domain.ProjectID) (string, error)
	})
	if supportsRealApp {
		savedRealApp, _ = commandReader.GetProjectRealAppTestCommand(ctx, pid)
	}
	// A supplied pair replaces project lint and test together. A direct start
	// with neither command uses the same saved settings as the daemon.
	useDefaults := strings.TrimSpace(req.LintCmd) == "" && strings.TrimSpace(req.TestCmd) == ""
	settings, supportsSettings := r.Orchestrator.Store.(interface {
		GetProjectHarnessCommands(context.Context, domain.ProjectID) (string, string, error)
	})
	if useDefaults && supportsSettings {
		req.LintCmd, req.TestCmd, _ = settings.GetProjectHarnessCommands(ctx, pid)
	}
	commands := ResolveProjectHarnessCommandsWithPack(req.WorkspaceRoot, &activePack, req.LintCmd, req.TestCmd, savedRealApp)
	if useDefaults {
		req.LintCmd, req.TestCmd = commands.LintCmd, commands.TestCmd
	}
	shellError := ValidatePackCommandsForShell(&activePack, commands.Shell, runtime.GOOS, map[string]string{
		"lintCmd": req.LintCmd, "testCmd": req.TestCmd, "realAppTestCmd": commands.RealAppTestCmd,
		"holdoutVerificationCmd": policy.HoldoutVerificationCmd,
	})
	if shellError != nil {
		return UnifiedRunState{}, shellError
	}
	req.PackID = packID

	runRec := store.HarnessUnifiedRun{
		BatchID: batchID, ProjectID: pid, PackID: packID, Preset: preset, RunMode: runMode,
		Status: store.HarnessUnifiedStatusRunning, CurrentPhase: phases[0], CompletedPhase: 0, PausedAtPhase: 0,
		SelectedSessionIDs:   append([]domain.SessionID(nil), req.SessionIDs...),
		IntegrationSessionID: req.IntegrationSessionID, DeadlineAt: deadlineAt,
		MaxRepairIterations: maxRepair, MaxTokenBudget: max(req.MaxTokenBudget, 0),
		QuarantineOnStuck: req.QuarantineOnStuck, StartedAt: now, UpdatedAt: now,
	}
	if uStore, ok := r.Orchestrator.Store.(UnifiedRunStore); ok {
		saved, uErr := uStore.UpsertHarnessUnifiedRun(ctx, store.UpsertHarnessUnifiedRunInput{
			BatchID: runRec.BatchID, ProjectID: runRec.ProjectID, PackID: runRec.PackID,
			Preset: runRec.Preset, RunMode: runRec.RunMode, Status: runRec.Status,
			CurrentPhase: runRec.CurrentPhase, CompletedPhase: 0, PausedAtPhase: 0,
			SelectedSessionIDs: runRec.SelectedSessionIDs, IntegrationSessionID: runRec.IntegrationSessionID,
			DeadlineAt: runRec.DeadlineAt, MaxRepairIterations: runRec.MaxRepairIterations,
			MaxTokenBudget: runRec.MaxTokenBudget, QuarantineOnStuck: runRec.QuarantineOnStuck, StartedAt: &now,
		})
		if uErr != nil {
			return UnifiedRunState{}, uErr
		}
		runRec = saved
	}
	recordBatchTrace(ctx, r.Orchestrator.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: pid, BatchID: batchID, PhaseNo: phases[0], SessionID: req.RootSessionID,
		StepKind: TraceStepBatchStart, Status: TraceStatusStarted, ActorRole: "ORCHESTRATOR",
		Payload: map[string]any{"preset": preset, "runMode": runMode, "packId": packID, "brief": req.Brief},
	})

	return r.launchUnifiedFromPhase(ctx, req, runRec, phases[0])
}

// GetUnifiedRunState returns the combined SQLite + live in-memory state of a Unified Run.
func (r *StudioDAGBatchRunner) GetUnifiedRunState(ctx context.Context, projectID domain.ProjectID, batchID string) (UnifiedRunState, bool, error) {
	if r == nil || r.Orchestrator == nil || r.Orchestrator.Store == nil {
		return UnifiedRunState{}, false, nil
	}
	bid := strings.TrimSpace(batchID)
	if bid == "" {
		return UnifiedRunState{}, false, nil
	}
	var state UnifiedRunState
	found := false
	r.mu.Lock()
	entry := r.unifiedRuns[bid]
	r.mu.Unlock()
	if entry != nil {
		entry.mu.Lock()
		state = entry.state
		entry.mu.Unlock()
		found = true
	}
	if uStore, ok := r.Orchestrator.Store.(UnifiedRunStore); ok {
		if persisted, err := uStore.GetHarnessUnifiedRun(ctx, bid); err == nil {
			state.HarnessUnifiedRun = persisted
			found = true
		} else if !errors.Is(err, store.ErrHarnessUnifiedRunNotFound) {
			return UnifiedRunState{}, false, err
		}
	}
	if !found {
		return UnifiedRunState{}, false, nil
	}
	pid := projectID
	if pid == "" {
		pid = state.ProjectID
	}
	if snap, err := r.Orchestrator.Store.GetHarnessProductionDAGSnapshot(ctx, pid, bid); err == nil {
		dIDs, qIDs, bIDs, runIDs, pIDs := summarizeDAGNodeIDs(snap.Nodes)
		state.TotalNodes, state.DoneNodes, state.QuarantinedNodes, state.BlockedNodes, state.RunningNodes, state.PendingNodes = len(snap.Nodes), dIDs, qIDs, bIDs, runIDs, pIDs
	}
	return state, true, nil
}

// WaitUnifiedRun blocks until the current active execution slice of batchID settles
// (COMPLETED, AWAITING_STEP_APPROVAL, STOPPED, TIMED_OUT, BUDGET_EXCEEDED, or FAILED).
func (r *StudioDAGBatchRunner) WaitUnifiedRun(ctx context.Context, batchID string) (UnifiedRunState, error) {
	bid := strings.TrimSpace(batchID)
	r.mu.Lock()
	entry := r.unifiedRuns[bid]
	r.mu.Unlock()
	if entry == nil {
		st, found, err := r.GetUnifiedRunState(ctx, "", bid)
		if err != nil {
			return UnifiedRunState{}, err
		}
		if !found {
			return UnifiedRunState{}, store.ErrHarnessUnifiedRunNotFound
		}
		return st, nil
	}
	entry.mu.Lock()
	doneCh := entry.doneCh
	entry.mu.Unlock()
	select {
	case <-doneCh:
		st, _, err := r.GetUnifiedRunState(ctx, "", bid)
		return st, err
	case <-ctx.Done():
		st, _, _ := r.GetUnifiedRunState(context.WithoutCancel(ctx), "", bid)
		return st, ctx.Err()
	}
}

func (r *StudioDAGBatchRunner) resolveUnifiedRequest(runRec store.HarnessUnifiedRun, override *UnifiedRunRequest) UnifiedRunRequest {
	var req UnifiedRunRequest
	r.mu.Lock()
	entry := r.unifiedRuns[runRec.BatchID]
	r.mu.Unlock()
	if entry != nil {
		entry.mu.Lock()
		req = entry.lastReq
		entry.mu.Unlock()
	}
	if override != nil {
		brief, root := req.Brief, req.RootSessionID
		req = *override
		if strings.TrimSpace(req.Brief) == "" {
			req.Brief = brief
		}
		if req.RootSessionID == "" {
			req.RootSessionID = root
		}
	}
	req.ProjectID = runRec.ProjectID
	req.BatchID = runRec.BatchID
	req.PackID = firstNonEmptyStr(req.PackID, runRec.PackID)
	req.Preset = runRec.Preset
	req.RunMode = runRec.RunMode
	if len(req.SessionIDs) == 0 && len(runRec.SelectedSessionIDs) > 0 {
		req.SessionIDs = append([]domain.SessionID(nil), runRec.SelectedSessionIDs...)
	}
	if req.IntegrationSessionID == "" {
		req.IntegrationSessionID = runRec.IntegrationSessionID
	}
	if req.MaxTokenBudget == 0 {
		req.MaxTokenBudget = runRec.MaxTokenBudget
	}
	if req.MaxRepairIterations == 0 {
		req.MaxRepairIterations = runRec.MaxRepairIterations
	}
	if !req.QuarantineOnStuck && runRec.QuarantineOnStuck {
		req.QuarantineOnStuck = true
	}
	return req
}

func (r *StudioDAGBatchRunner) launchUnifiedFromPhase(ctx context.Context, req UnifiedRunRequest, runRec store.HarnessUnifiedRun, startPhase int) (UnifiedRunState, error) {
	bid := runRec.BatchID
	r.mu.Lock()
	if r.unifiedRuns == nil {
		r.unifiedRuns = make(map[string]*activeUnifiedBatchRun)
	}
	if cur := r.unifiedRuns[bid]; cur != nil {
		cur.mu.Lock()
		busy := cur.state.Status == store.HarnessUnifiedStatusRunning || cur.state.Status == store.HarnessUnifiedStatusStopping
		busyState := cur.state
		cur.mu.Unlock()
		if busy {
			r.mu.Unlock()
			return busyState, ErrStudioDAGBatchBusy
		}
	}
	initialState := UnifiedRunState{HarnessUnifiedRun: runRec}
	entry := &activeUnifiedBatchRun{
		state:   initialState,
		lastReq: req,
		stopCh:  make(chan struct{}),
		doneCh:  make(chan struct{}),
	}
	r.unifiedRuns[bid] = entry
	r.wg.Add(1)
	r.mu.Unlock()

	go func() {
		defer r.wg.Done()
		defer close(entry.doneCh)
		r.executeUnifiedPhases(context.WithoutCancel(ctx), entry, req, runRec, startPhase)
	}()

	return initialState, nil
}
