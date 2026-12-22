package packs

import (
	"errors"
	"path"
	"sort"
	"strings"
)

const (
	ScopeConflictKindShadowed = "shadowed"
	ScopeConflictKindCarveOut = "carve_out"
)

// ErrPackScopeConflict is returned when a Domain Pack guild's allowedWriteGlob is
// 100% shadowed by one of the pack's (or system's) protectedVerificationGlobs.
var ErrPackScopeConflict = errors.New("domain pack guild allowedWriteGlobs completely shadowed by protectedVerificationGlobs")

// ScopeConflict records an overlap between a guild's allowedWriteGlob and a protectedVerificationGlob.
// Kind is "shadowed" (hard error: allowedGlob is 100% contained in protectedGlob) or
// "carve_out" (allowed to load with DENY > ALLOW enforced at runtime).
type ScopeConflict struct {
	GuildID       string `json:"guildId"`
	AllowedGlob   string `json:"allowedGlob"`
	ProtectedGlob string `json:"protectedGlob"`
	Kind          string `json:"kind"`
}

// DetectPackScopeConflicts performs deterministic glob containment and overlap analysis
// between every guild's allowedWriteGlobs (excluding READ_ONLY scopes) and the effective
// protectedVerificationGlobs (SystemProtectedVerificationGlobs U pack.Verification.ProtectedVerificationGlobs).
func DetectPackScopeConflicts(pack DomainPack) (shadowed []ScopeConflict, carveOuts []ScopeConflict) {
	protectedGlobs := unionStringsExact(SystemProtectedVerificationGlobs(), pack.Verification.ProtectedVerificationGlobs)
	if len(protectedGlobs) == 0 || len(pack.Guilds) == 0 {
		return nil, nil
	}

	for _, g := range pack.Guilds {
		gid := strings.ToLower(strings.TrimSpace(g.ID))
		for _, rawAllowed := range g.AllowedWriteGlobs {
			allowed := strings.TrimSpace(rawAllowed)
			if allowed == "" || isReadOnlyScopeGlob(allowed) || isWildcardRootGlob(allowed) {
				continue
			}
			for _, rawProtected := range protectedGlobs {
				prot := strings.TrimSpace(rawProtected)
				if prot == "" {
					continue
				}
				switch classifyGlobRelationship(allowed, prot) {
				case ScopeConflictKindShadowed:
					shadowed = append(shadowed, ScopeConflict{GuildID: gid, AllowedGlob: allowed, ProtectedGlob: prot, Kind: ScopeConflictKindShadowed})
				case ScopeConflictKindCarveOut:
					carveOuts = append(carveOuts, ScopeConflict{GuildID: gid, AllowedGlob: allowed, ProtectedGlob: prot, Kind: ScopeConflictKindCarveOut})
				}
			}
		}
	}

	sortScopeConflicts(shadowed)
	sortScopeConflicts(carveOuts)
	return shadowed, carveOuts
}

func sortScopeConflicts(list []ScopeConflict) {
	sort.Slice(list, func(i, j int) bool {
		if list[i].GuildID != list[j].GuildID {
			return list[i].GuildID < list[j].GuildID
		}
		if list[i].AllowedGlob != list[j].AllowedGlob {
			return list[i].AllowedGlob < list[j].AllowedGlob
		}
		return list[i].ProtectedGlob < list[j].ProtectedGlob
	})
}

func isReadOnlyScopeGlob(raw string) bool {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "READ_ONLY", "READ-ONLY", "AUDIT_ONLY", "AUDIT-ONLY":
		return true
	}
	return false
}

// classifyGlobRelationship determines whether L(allowed) is completely shadowed by L(protected)
// ("shadowed"), partially overlaps L(protected) ("carve_out"), or is disjoint ("").
func classifyGlobRelationship(rawAllowed, rawProtected string) string {
	normA, normP := canonicalizeGlobForAnalysis(rawAllowed), canonicalizeGlobForAnalysis(rawProtected)
	if normA == "" || normP == "" {
		return ""
	}
	if normA == normP || normP == "**" {
		return ScopeConflictKindShadowed
	}
	nfaA, charsA, okA := compileGlobNFA(normA)
	nfaP, charsP, okP := compileGlobNFA(normP)
	if !okA || !okP {
		return classifyGlobRelationshipFallback(normA, normP)
	}

	const otherChar rune = 1
	alphaSet := map[rune]struct{}{'/': {}, otherChar: {}}
	for r := range charsA {
		alphaSet[r] = struct{}{}
	}
	for r := range charsP {
		alphaSet[r] = struct{}{}
	}
	alpha := make([]rune, 0, len(alphaSet))
	for r := range alphaSet {
		alpha = append(alpha, r)
	}
	sort.Slice(alpha, func(i, j int) bool { return alpha[i] < alpha[j] })

	type prodState struct {
		a, p  bitset256
		valid uint8 // 0 = expecting segment char, 1 = inside segment (valid repo path end)
	}
	init := prodState{a: nfaA.epsClosure(bit256(0)), p: nfaP.epsClosure(bit256(0)), valid: 0}
	const maxVisited = 16384
	visited := map[prodState]struct{}{init: {}}
	queue := []prodState{init}

	hasBoth, hasOnlyA := false, false
	for head := 0; head < len(queue); head++ {
		cur := queue[head]
		if cur.valid == 1 {
			inA, inP := cur.a.overlaps(nfaA.accept), cur.p.overlaps(nfaP.accept)
			if inA && inP {
				hasBoth = true
			} else if inA && !inP {
				hasOnlyA = true
			}
			if hasBoth && hasOnlyA {
				return ScopeConflictKindCarveOut
			}
		}
		for _, ch := range alpha {
			nextValid := uint8(1)
			if ch == '/' {
				if cur.valid != 1 {
					continue
				}
				nextValid = 0
			}
			nextA := nfaA.step(cur.a, ch)
			if nextA.isZero() {
				continue
			}
			nxt := prodState{a: nextA, p: nfaP.step(cur.p, ch), valid: nextValid}
			if _, seen := visited[nxt]; seen {
				continue
			}
			if len(visited) >= maxVisited {
				if hasBoth {
					return ScopeConflictKindCarveOut
				}
				return classifyGlobRelationshipFallback(normA, normP)
			}
			visited[nxt] = struct{}{}
			queue = append(queue, nxt)
		}
	}
	if !hasBoth {
		return ""
	}
	if !hasOnlyA {
		return ScopeConflictKindShadowed
	}
	return ScopeConflictKindCarveOut
}

// canonicalizeGlobForAnalysis normalizes a repo path glob to match worktree_diff.go
// matchesAllowedPattern semantics (case-insensitive, forward slashes, directory & basename shorthand).
func canonicalizeGlobForAnalysis(raw string) string {
	s := strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	if s == "" {
		return ""
	}
	hadTrailingSlash := strings.HasSuffix(s, "/") && s != "/"
	for strings.HasPrefix(s, "./") {
		s = strings.TrimPrefix(s, "./")
	}
	for strings.Contains(s, "//") {
		s = strings.ReplaceAll(s, "//", "/")
	}
	s = strings.ToLower(strings.Trim(s, "/"))
	if s == "" || s == "." || s == "*" || s == "**" {
		return "**"
	}
	if hadTrailingSlash {
		return collapseDoubleStars(s + "/*/**")
	}
	if !strings.ContainsAny(s, "*?[") {
		return collapseDoubleStars(s + "/**")
	}
	if !strings.Contains(s, "/") {
		return collapseDoubleStars("**/" + s)
	}
	return collapseDoubleStars(s)
}

func collapseDoubleStars(glob string) string {
	parts := strings.Split(glob, "/")
	out := make([]string, 0, len(parts))
	for _, seg := range parts {
		if seg == "" || seg == "." || (seg == "**" && len(out) > 0 && out[len(out)-1] == "**") {
			continue
		}
		out = append(out, seg)
	}
	return strings.Join(out, "/")
}

// bitset256 is a comparable fixed-size bitset supporting up to 256 NFA states with zero heap allocations.
type bitset256 [4]uint64

func bit256(idx int) bitset256           { var b bitset256; b[idx>>6] = 1 << uint(idx&63); return b }
func (b *bitset256) set(idx int)         { b[idx>>6] |= 1 << uint(idx&63) }
func (b bitset256) has(idx int) bool     { return (b[idx>>6] & (1 << uint(idx&63))) != 0 }
func (b bitset256) isZero() bool         { return (b[0] | b[1] | b[2] | b[3]) == 0 }
func (b bitset256) overlaps(o bitset256) bool {
	return ((b[0] & o[0]) | (b[1] & o[1]) | (b[2] & o[2]) | (b[3] & o[3])) != 0
}

type nfaTransitionKind uint8

const (
	trExact nfaTransitionKind = iota
	trAnyNonSlash
	trAnyChar
	trCharClass
)

type nfaTransition struct {
	kind    nfaTransitionKind
	ch      rune
	negated bool
	chars   map[rune]struct{}
	to      int
}

type globNFA struct {
	numStates int
	eps       [][]int
	trans     [][]nfaTransition
	accept    bitset256
}

func (n *globNFA) newState() (int, bool) {
	if n.numStates >= 256 {
		return -1, false
	}
	id := n.numStates
	n.numStates++
	n.eps = append(n.eps, nil)
	n.trans = append(n.trans, nil)
	return id, true
}

func (n *globNFA) addEps(from, to int)              { n.eps[from] = append(n.eps[from], to) }
func (n *globNFA) addTrans(from int, t nfaTransition) { n.trans[from] = append(n.trans[from], t) }

func (n *globNFA) epsClosure(states bitset256) bitset256 {
	res := states
	stack := make([]int, 0, 16)
	for i := 0; i < n.numStates; i++ {
		if res.has(i) {
			stack = append(stack, i)
		}
	}
	for len(stack) > 0 {
		s := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		for _, nxt := range n.eps[s] {
			if !res.has(nxt) {
				res.set(nxt)
				stack = append(stack, nxt)
			}
		}
	}
	return res
}

func (n *globNFA) step(states bitset256, ch rune) bitset256 {
	var next bitset256
	for s := 0; s < n.numStates; s++ {
		if !states.has(s) {
			continue
		}
		for _, tr := range n.trans[s] {
			if tr.matches(ch) {
				next.set(tr.to)
			}
		}
	}
	if next.isZero() {
		return next
	}
	return n.epsClosure(next)
}

func (tr nfaTransition) matches(ch rune) bool {
	switch tr.kind {
	case trExact:
		return ch == tr.ch
	case trAnyNonSlash:
		return ch != '/'
	case trAnyChar:
		return true
	case trCharClass:
		if ch == '/' {
			return false
		}
		_, inSet := tr.chars[ch]
		return inSet != tr.negated
	default:
		return false
	}
}

func compileGlobNFA(canonGlob string) (*globNFA, map[rune]struct{}, bool) {
	nfa := &globNFA{}
	chars := make(map[rune]struct{})
	start, ok := nfa.newState()
	if !ok {
		return nil, nil, false
	}
	segs := strings.Split(canonGlob, "/")
	if len(segs) == 1 && segs[0] == "**" {
		nfa.addTrans(start, nfaTransition{kind: trAnyChar, to: start})
		nfa.accept.set(start)
		return nfa, chars, true
	}

	addDirLoop := func(entry int) (int, bool) {
		loop, ok1 := nfa.newState()
		next, ok2 := nfa.newState()
		if !ok1 || !ok2 {
			return -1, false
		}
		nfa.addTrans(entry, nfaTransition{kind: trAnyNonSlash, to: loop})
		nfa.addTrans(loop, nfaTransition{kind: trAnyNonSlash, to: loop})
		nfa.addTrans(loop, nfaTransition{kind: trExact, ch: '/', to: entry})
		nfa.addEps(entry, next)
		return next, true
	}

	cur := start
	for i := 0; i < len(segs); i++ {
		if segs[i] == "**" {
			if i == 0 {
				var okLoop bool
				if cur, okLoop = addDirLoop(cur); !okLoop {
					return nil, nil, false
				}
			}
			continue
		}
		segEnd, okSeg := compileSegmentNFA(nfa, cur, segs[i], chars)
		if !okSeg {
			return nil, nil, false
		}
		if i == len(segs)-1 {
			nfa.accept.set(segEnd)
			return nfa, chars, true
		}
		if segs[i+1] == "**" {
			if i+1 == len(segs)-1 {
				nfa.accept.set(segEnd)
				tail, okTail := nfa.newState()
				if !okTail {
					return nil, nil, false
				}
				nfa.addTrans(segEnd, nfaTransition{kind: trExact, ch: '/', to: tail})
				nfa.addTrans(tail, nfaTransition{kind: trAnyChar, to: tail})
				nfa.accept.set(tail)
				return nfa, chars, true
			}
			midStart, okMid := nfa.newState()
			if !okMid {
				return nil, nil, false
			}
			nfa.addTrans(segEnd, nfaTransition{kind: trExact, ch: '/', to: midStart})
			var okLoop bool
			if cur, okLoop = addDirLoop(midStart); !okLoop {
				return nil, nil, false
			}
			i++
			continue
		}
		nextStart, okNext := nfa.newState()
		if !okNext {
			return nil, nil, false
		}
		nfa.addTrans(segEnd, nfaTransition{kind: trExact, ch: '/', to: nextStart})
		cur = nextStart
	}
	nfa.accept.set(cur)
	return nfa, chars, true
}

func compileSegmentNFA(nfa *globNFA, start int, seg string, chars map[rune]struct{}) (int, bool) {
	runes := []rune(seg)
	cur := start
	for i := 0; i < len(runes); i++ {
		r := runes[i]
		if r == '*' {
			nfa.addTrans(cur, nfaTransition{kind: trAnyNonSlash, to: cur})
			continue
		}
		nxt, ok := nfa.newState()
		if !ok {
			return -1, false
		}
		if r == '?' {
			nfa.addTrans(cur, nfaTransition{kind: trAnyNonSlash, to: nxt})
		} else if r == '[' {
			if tr, endIdx, parsed := parseCharClass(runes, i, chars); parsed {
				tr.to = nxt
				nfa.addTrans(cur, tr)
				i = endIdx
			} else {
				chars[r] = struct{}{}
				nfa.addTrans(cur, nfaTransition{kind: trExact, ch: r, to: nxt})
			}
		} else {
			chars[r] = struct{}{}
			nfa.addTrans(cur, nfaTransition{kind: trExact, ch: r, to: nxt})
		}
		cur = nxt
	}
	return cur, true
}

func parseCharClass(runes []rune, openIdx int, chars map[rune]struct{}) (nfaTransition, int, bool) {
	i := openIdx + 1
	if i >= len(runes) {
		return nfaTransition{}, openIdx, false
	}
	neg := runes[i] == '^'
	if neg {
		i++
	}
	set := make(map[rune]struct{})
	addChar := func(c rune) {
		if c != '/' {
			set[c] = struct{}{}
			chars[c] = struct{}{}
		}
	}
	for first := true; i < len(runes); first = false {
		if runes[i] == ']' && !first {
			if len(set) == 0 {
				return nfaTransition{}, openIdx, false
			}
			return nfaTransition{kind: trCharClass, negated: neg, chars: set}, i, true
		}
		lo := runes[i]
		if i+2 < len(runes) && runes[i+1] == '-' && runes[i+2] != ']' {
			hi := runes[i+2]
			if lo <= hi && hi-lo <= 128 {
				for c := lo; c <= hi; c++ {
					addChar(c)
				}
			} else {
				addChar(lo)
				addChar(hi)
			}
			i += 3
			continue
		}
		addChar(lo)
		i++
	}
	return nfaTransition{}, openIdx, false
}

// classifyGlobRelationshipFallback provides a safe prefix/segment fallback if a glob exceeds 256 NFA states.
func classifyGlobRelationshipFallback(normA, normP string) string {
	prefA, prefP := strings.TrimSuffix(normA, "/**"), strings.TrimSuffix(normP, "/**")
	if !strings.ContainsAny(prefA, "*?[") && !strings.ContainsAny(prefP, "*?[") {
		if prefA == prefP || strings.HasPrefix(prefA, prefP+"/") {
			return ScopeConflictKindShadowed
		}
		if strings.HasPrefix(prefP, prefA+"/") {
			return ScopeConflictKindCarveOut
		}
		return ""
	}
	if ok, _ := path.Match(normP, normA); ok {
		return ScopeConflictKindShadowed
	}
	return ""
}
