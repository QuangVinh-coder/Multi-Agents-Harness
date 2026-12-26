# Code Examples (Names, Numbers, Comments, Duplicates)

The code is from this repository (Go and TypeScript). The examples guide lines you are already changing; they are not a cleanup list.

| Topic | Write | Avoid |
| --- | --- | --- |
| Full explicit names everywhere (zero abbreviations) | `func (runner *StudioDAGBatchRunner) Load(requestContext context.Context, projectID string)`, `taskStore`, `record`, `snapshots`, `readError`, `found`, `itemIndex`, `builder` | ANY abbreviation or single-letter name regardless of scope length: `r`, `c`, `o`, `t`, `st`, `rec`, `b`, `ctx`, `err`, `ok`, `tx`, `i`, `j`, `pid`, `sid`, `wt` |
| Plain, straightforward control flow (no clever syntax) | Plain `if` / `else`, plain `for` loops, separate lines (`node, readError := loadNode(...)` then `if readError == nil && ...`), named variable `buttonLabel` instead of nested ternaries | Tagless `switch { case !match: ... }` with empty cases, packed Go `if node, err := ...; err == nil && ...`, nested ternaries (`a ? b : c ? d : e`), unnecessary `_` discards instead of explicit `if == nil` checks, or wrapper abstractions with only one caller |
| Number with a meaning | `QAFailCount+1 < store.HarnessEscalationCap` | `QAFailCount+1 < 2`: nobody can tell what the 2 protects |
| Equal numbers, different meaning | `HarnessEscalationCap = 2` (failed QA rounds) and `maxTransientHarnessRetries = 2` (retries after a transient error) stay two constants | one shared `maxAttempts = 2` |
| Same block twice | when the task changes the block, first move it into one hook (example: the model query in `HarnessRoutingEntryRow.tsx`) | fixing one copy only, or merging copies the task does not touch |
| Stored and wire names | rename the variable, keep `json:"projectId"`, the column, and the event name | renaming a JSON key, a database column, or an SSE event in passing |

Go keeps the one-line doc comment on every exported name (`revive: exported`) and uses the compiler-required discard operator `_` strictly when a multi-return call forces ignoring an unused return value. Go does **NOT** exempt abbreviated names (`r`, `c`, `st`, `rec`, `ctx`, `err`, `ok`, `i`, `tx`): write full explicit names in all new or edited code, avoiding shadowed package or built-in names (for example `coordinator`, `requestContext`, `readError`, `found`, `index`, `transaction`). In contracts and reviews the topics in this table stay `ADVISORY`, unless the Owner asks for them or the code behaves wrongly. Comments have their own standard below.

## Comment standard

**Readers:** the Owner, future teammates, and their AI tools. They have the code and nothing else: no rules, skills, plans, or chat history of ours. After reading the comments and the code they must be able to say what the code is for, why it works this way, and what they must not break.

| Part | When | Content |
| --- | --- | --- |
| Meaning | every function, type, or constant with business or operational behavior | what happens for the user or the system, in domain words: what starts it, what it changes, what the caller gets when it refuses. Put it in the doc comment (Go: a sentence that starts with the name; TypeScript: `/** */`), so that editors and AI tools show it |
| WHY | the reason is not obvious, or a number has an origin | the reason itself, as a plain sentence; the label `WHY:` is optional |
| `WARNING:` | a careless edit could break a required order, a limit or overflow check, concurrency, security, money, saved data, or a workaround | the mistake to avoid and what would go wrong, directly above the line it protects; always write the label |

```ts
/**
 * Refetches only the data that one Harness event from the daemon touched (grants, reviews, runs, settings),
 * so that open screens stay current without a manual reload.
 */
function handleHarnessEvent(event: Event, isNamedEvent: boolean) {
	// ...
	// WARNING: substring match. "harness_unified_run_updated" contains "run"; without !isUnifiedRun every
	// run update would also refetch all reviews.
	const isReview = !isFullAuto && !isUnifiedRun && !isTrace &&
		["review", "qa", "redteam", "lint", "run", "cto"].some((token) => effectiveType.includes(token));
```

```go
// CaptureStartupRuns snapshots active review runs before the HTTP API opens so startup reconcile only touches pre-boot runs.
func (coordinator *Coordinator) CaptureStartupRuns(requestContext context.Context) ([]store.HarnessReviewState, error) {
```

- **Never invent a reason.** Take it from the task, the contract, the code, or the Owner. If it is unknown, leave it out of the code and name it in the report.
- **Explain first, cite second.** A requirement number, plan code, or private file may follow the explanation, never replace it.
- **Keep it true.** Change the comment in the same edit as the code.
- **Skip** helpers whose name already says everything, generated files, tests with a descriptive name, and line-by-line narration.

| Avoid | Why it fails the reader |
| --- | --- |
| `// Adds quantity to Count.` | repeats the code |
| `// Limit from R5 of the contract.` | the reader cannot open that document; write the reason first |
| `// WHY: the server allows 64 items.` when nothing in the task says so | invented, and the next reader trusts it |
| the code now allows 100, the comment still says 64 | false; the next AI may "repair" the correct side |

### Plain, simple English

- Write for a teammate whose first language is not English: common words, short sentences, one idea in each.
- Say directly what the code does for the user or the system, and what goes wrong without it.
- Avoid academic sentences. Not `Reconciles only pre-API runs captured by CaptureStartupRuns.`, but `Cleans up only the review runs left over from the last app start, so a run that has just begun is never stopped.`
- Avoid empty phrases that fit any function, such as `ensure consistency` or `maintain the invariant`. Name the exact value and the exact damage.
- Explain a rare technical word in passing, for example `revision fencing (a verdict about older code is refused)`.

### Review

Read every comment of the changed code against the code and the requirement, and ask: would someone with only this code understand it correctly? Report all comment findings in one pass, each with `file:line`, the quoted comment (or the function without one), and what the reader would get wrong. A re-check covers only those findings.

- **Fix before PASS:** false, outdated, or invented; contradicts the code (first find out which side is wrong); a changed business function without its Meaning; a missing `WARNING:` on a spot from the table; understandable only with private files.
- **`ADVISORY`:** wording, length, empty phrases, and a missing WHY. Propose the simpler sentence.
