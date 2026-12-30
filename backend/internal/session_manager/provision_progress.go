package sessionmanager

import (
	"context"
	"slices"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// provisionProgress publishes a start's checklist. Finishing one stage and
// starting the next is a single write, so the checklist never shows a gap
// between them. Updates are best effort; a missed completion can replay a stage
// on retry.
type provisionProgress struct {
	m     *Manager
	id    domain.SessionID
	steps []domain.SessionProvisionStep
}

// startProvisionProgress plans the stages this start will run and marks the
// first one running. A failed start leaves its stage running; readers treat a
// running stage on a failed session as the stage that failed.
func (m *Manager) startProvisionProgress(ctx context.Context, id domain.SessionID, plan []domain.SessionProvisionStepID) *provisionProgress {
	p := &provisionProgress{m: m, id: id, steps: make([]domain.SessionProvisionStep, len(plan))}
	for i, step := range plan {
		p.steps[i] = domain.SessionProvisionStep{ID: step, Status: domain.SessionProvisionStepPending}
	}
	p.startNext()
	p.publish(ctx)
	return p
}

// complete finishes stage id, if it is the one running, and starts the next
// pending stage. It is a no-op for a stage that is not running.
func (p *provisionProgress) complete(ctx context.Context, id domain.SessionProvisionStepID) {
	i := slices.IndexFunc(p.steps, func(step domain.SessionProvisionStep) bool {
		return step.ID == id && step.Status == domain.SessionProvisionStepRunning
	})
	if i < 0 {
		return
	}
	now := p.m.clock()
	p.steps[i].Status, p.steps[i].EndedAt = domain.SessionProvisionStepDone, &now
	p.startNext()
	p.publish(ctx)
}

func (p *provisionProgress) startNext() {
	i := slices.IndexFunc(p.steps, func(step domain.SessionProvisionStep) bool {
		return step.Status == domain.SessionProvisionStepPending
	})
	if i < 0 {
		return
	}
	now := p.m.clock()
	p.steps[i].Status, p.steps[i].StartedAt = domain.SessionProvisionStepRunning, &now
}

func (p *provisionProgress) publish(ctx context.Context) {
	if err := p.m.store.SetSessionProvisionSteps(ctx, p.id, p.steps, p.m.clock()); err != nil {
		p.m.logger.Warn("spawn: publish start-up progress", "sessionID", p.id, "error", err)
	}
}

// provisionPlan lists the stages completeAsyncChatSpawn will run, in order.
func provisionPlan(in asyncChatSpawn, reusePublishedWorkspace bool) []domain.SessionProvisionStepID {
	var plan []domain.SessionProvisionStepID
	if !reusePublishedWorkspace && (!in.retry || len(in.record.ProvisionSteps) == 0) {
		if in.preparation == nil && !in.cfg.InPlaceWorkspace {
			plan = append(plan, domain.SessionProvisionStepFetch)
		}
		// The project folder is there already: no copy is made, no branch is named, and no setup command runs in it.
		if !in.cfg.InPlaceWorkspace {
			plan = append(plan, domain.SessionProvisionStepWorktree)
		}
		if !in.cfg.InPlaceWorkspace && slices.ContainsFunc(in.project.Config.PostCreate, func(command string) bool {
			return strings.TrimSpace(command) != ""
		}) {
			plan = append(plan, domain.SessionProvisionStepSetup)
		}
	}
	if in.retry && len(in.record.ProvisionSteps) > 0 {
		for _, step := range in.record.ProvisionSteps {
			if step.ID != domain.SessionProvisionStepAgent && step.ID != domain.SessionProvisionStepFolder && step.Status != domain.SessionProvisionStepDone {
				plan = append(plan, step.ID)
			}
		}
	}
	return append(plan, domain.SessionProvisionStepAgent)
}
