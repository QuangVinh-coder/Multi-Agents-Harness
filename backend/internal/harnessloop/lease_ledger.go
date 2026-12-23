package harnessloop

import (
	"crypto/subtle"
	"encoding/json"
	"maps"
	"os"
	"sync"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// LeaseForTurnState says how a turn of a session relates to the workspace
// leases this daemon gave that session.
type LeaseForTurnState int

const (
	// LeaseForTurnNone: the turn began under no lease.
	LeaseForTurnNone LeaseForTurnState = iota
	// LeaseForTurnEnded: the lease the turn began under was released, expired,
	// or belongs to a run the Owner stopped.
	LeaseForTurnEnded
	// LeaseForTurnLive: the turn began under a lease that still holds.
	LeaseForTurnLive
)

// TurnLease is what LeaseForTurn found. Token is set only for a live
// ZERO_TOUCH_DEV_LEASE lease whose signed file is on disk. It must reach
// nothing but the relay of the session that holds the lease.
type TurnLease struct {
	State LeaseForTurnState
	Token string
}

type leaseHolder struct {
	project domain.ProjectID
	session domain.SessionID
}

// leaseRecord keeps when a lease began and ended. The lease itself, and with it
// the token, is dropped as soon as it ends.
type leaseRecord struct {
	began, ended time.Time
	lease        *ActiveWorkspaceLease
	batch        string // the unified run that holds it; "" outside of one
}

// leaseLedger knows every workspace lease of this daemon, whichever manager
// acquired it. It is not stored: a lease dies with its daemon.
type leaseLedger struct {
	mu       sync.Mutex
	byHolder map[leaseHolder][]*leaseRecord
	stopped  map[string]<-chan struct{} // stopped batches, each until its last step is over
}

var workspaceLeases = leaseLedger{byHolder: map[leaseHolder][]*leaseRecord{}, stopped: map[string]<-chan struct{}{}}

func (b *leaseLedger) add(lease *ActiveWorkspaceLease, batch string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	holder := leaseHolder{lease.ProjectID, lease.SessionID}
	record := &leaseRecord{began: time.Now(), lease: lease}
	b.byHolder[holder] = append(b.byHolder[holder], record)
	b.assign(record, batch)
}

// tie names the batch of a lease that was acquired without it. It must run
// before the first turn under the lease.
func (b *leaseLedger) tie(holder leaseHolder, runID, batch string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, record := range b.byHolder[holder] {
		if record.lease != nil && record.lease.RunID == runID {
			b.assign(record, batch)
		}
	}
}

// assign gives the record to batch. A run stopped while it waited for the
// workspace still gets its lease, but no tool may use it. Callers hold mu.
func (b *leaseLedger) assign(record *leaseRecord, batch string) {
	record.batch = batch
	if over, stopped := b.stopped[batch]; stopped && !isClosed(over) {
		record.end()
	}
}

func isClosed(done <-chan struct{}) bool {
	select {
	case <-done:
		return true
	default:
		return false
	}
}

// release closes the record of one lease.
func (b *leaseLedger) release(lease *ActiveWorkspaceLease) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, record := range b.byHolder[leaseHolder{lease.ProjectID, lease.SessionID}] {
		if record.lease == lease {
			record.end()
		}
	}
}

// stopBatch ends the leases batch holds, and no other run's, for its tools. The
// workspace stays locked until the turn that still runs is over and the lease is
// released. over closes when the batch does nothing more; nil if it already does
// nothing.
func (b *leaseLedger) stopBatch(project domain.ProjectID, batch string, over <-chan struct{}) {
	b.mu.Lock()
	defer b.mu.Unlock()
	maps.DeleteFunc(b.stopped, func(_ string, over <-chan struct{}) bool { return isClosed(over) })
	if over != nil {
		b.stopped[batch] = over
	}
	for holder, records := range b.byHolder {
		for _, record := range records {
			if holder.project == project && record.batch == batch {
				record.end()
			}
		}
	}
}

// end closes the record now, or at the time the lease expired.
func (r *leaseRecord) end() {
	if r.lease == nil {
		return
	}
	r.ended = time.Now()
	if expiry, expires := r.lease.expiry(); expires && expiry.Before(r.ended) {
		r.ended = expiry
	}
	r.lease = nil
}

// expiry is when the lease stops to hold unless it is renewed. A lease that
// holds no resource (a worktree without mutexes) is never renewed: it holds
// until its release.
func (l *ActiveWorkspaceLease) expiry() (at time.Time, expires bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.ExpiresAt, len(l.ResourceKeys) > 0
}

// LeaseForTurn finds the lease of project and session that a turn begun at the
// given time began under. A live lease counts before an ended one.
func LeaseForTurn(project domain.ProjectID, session domain.SessionID, began time.Time) TurnLease {
	workspaceLeases.mu.Lock()
	defer workspaceLeases.mu.Unlock()
	now := time.Now()
	out := TurnLease{}
	for _, record := range workspaceLeases.byHolder[leaseHolder{project, session}] {
		if began.Before(record.began) {
			continue
		}
		ended, over := record.ended, record.lease == nil
		if !over {
			if expiry, expires := record.lease.expiry(); expires {
				ended, over = expiry, !now.Before(expiry)
			}
		}
		if over && began.Before(ended) {
			out.State = LeaseForTurnEnded
		} else if !over {
			return TurnLease{State: LeaseForTurnLive, Token: record.lease.toolToken()}
		}
	}
	return out
}

// toolToken is the raw token while the tool servers would accept it: the
// Owner's policy skips the manual grants, and the signed file is this lease's.
func (l *ActiveWorkspaceLease) toolToken() string {
	l.mu.Lock() // the renewal replaces the file under the same lock
	defer l.mu.Unlock()
	if l.released || l.AutonomyMode != store.HarnessAutonomyZeroTouchDevLease || l.LeaseFilePath == "" {
		return ""
	}
	data, err := os.ReadFile(l.LeaseFilePath)
	if err != nil {
		return ""
	}
	var signed HarnessLeasePayload
	if json.Unmarshal(data, &signed) != nil || subtle.ConstantTimeCompare([]byte(signed.TokenSHA256), []byte(l.TokenSHA256)) != 1 {
		return ""
	}
	return l.RawToken
}
