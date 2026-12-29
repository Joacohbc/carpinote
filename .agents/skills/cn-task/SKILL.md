---
name: cn-task
description: Work a carpinote task end to end in four phases - plan (read-only context, acceptance criteria, tests first, format rules, Dn decisions), approve (branch, implement, green tests via test-runner), review (code-reviewer + format/security/perf subagents in clean context, fix blockers/majors, re-verify), and finish (doc-editor, roadmap pruning, systemic retrospective, atomic commits and PR). Also judge (independent verdict on a Task Card or branch), improve (analyze a card, branch or area against .docs/ with one subagent per aspect) and iterate (full cycle unattended with maximum testing, up to an open PR).
argument-hint: "plan|approve|review|finish|judge|improve|iterate [task or roadmap point] [iterate: max rounds]"
---

# Task workflow

Run the phase named in `$ARGUMENTS`. Never skip a phase silently. Only run `iterate` when the user asks for it by name.

## plan (read-only — no branch, no edits)
1. Find the item in `.docs/roadmap.md`, or take the task from the user if it is not there; stop and ask if an open decision under "Decisiones abiertas" blocks it.
2. Run `cn-load-context` for every area, then read the code that will change and its callers. Confirm unfamiliar or version-sensitive APIs with `cn-research`.
3. For a bug, find how to reproduce it (failing test first).
4. Design against the rules: the five compatibility rules (`.docs/format.md` §4), core purity, `NoteHost` boundary, keystroke path in JS, offline. Follow `cn-change-format`, `cn-add-host-capability` or `cn-add-chip-kind` when they apply. Note any new `Dn`.
5. Present the **Task Card**: `Task`, `Source`, `Areas`, `Acceptance`, `Steps`, `Tests`, `Docs`, `Decisions`, `Explicit Exceptions`, `Risks`, `Out of scope`. Wait for `/cn-task approve`. Never commit plan files (an ephemeral copy may go to `.docs/wayfinder/<slug>.md`).
   - Any accepted workaround MUST be written into the Task Card now: reviewers only see the card and `.docs/`.

## approve (branch + implement + verify)
1. `git status`; never stash, reset or delete branches without asking.
2. `git fetch origin && git switch -c <type>/<slug> origin/main` (or the base of the stacked point).
3. Implement the card, tests first.
4. `test-runner` until green.

## review (isolated audit + remediate)
1. Launch `code-reviewer` plus, when they apply, `format-auditor`, `security-auditor` and `perf-gate`, each in a clean context with **only** the Task Card, `AGENTS.md`, the governing `.docs/` and `git diff main...HEAD`. Never pass conversation history.
2. Fix every `blocker` and `major`. A deliberate exception the user keeps goes into the card or `.docs/` before re-review.
3. Re-run `test-runner`.

## finish (docs + retrospective + commit & PR)
1. `doc-editor` updates `.docs/`, `context.md` and `Dn`; delete the finished item from `.docs/roadmap.md` in the same commit. A choice between options that the user or the agent settled along the way goes to `.docs/decisiones.md`.
2. Retrospective: classify each mistake as one-off (nothing) or systemic. For systemic: 1) clarify the doc sentence; 2) add a test; 3) add a line in the owning doc; `AGENTS.md` last.
3. Atomic Conventional Commits in English with the *why*; summary (`Summary`, `Source`, `Tests`, `Review`, `Docs`, `Retrospective`); ask before pushing or opening a PR.

## judge (independent verdict — read-only)
`review` looks for defects; `judge` decides whether the work does what was asked. Launch `task-judge` in a clean context with the Task Card, `AGENTS.md`, the governing `.docs/` and, for a branch, the diff. Never pass the conversation or your own opinion.
- **A Task Card** (before `approve`): is every criterion verifiable, covered by the plan and consistent with the `Dn` decisions, without work nobody asked for?
- **A branch** (after `approve`): is there evidence for every criterion?

Report the verdict (`PASS` or `FAIL`) with its table unchanged. Fix nothing in this mode.

## improve (analysis against `.docs/`, one subagent per aspect)
`review` checks that a change is correct; `improve` looks for how the work could be better.

1. **Target** from the arguments: a Task Card, the current branch (default when it has changes) or an existing area.
2. **Aspects:** run `cn-load-context` for the target and take every row that applies. Say which ones you skip and why.

   | Aspect | Measured against | Subagent |
   | --- | --- | --- |
   | Product | `.docs/product.md` | general |
   | Architecture and boundaries | `.docs/architecture.md` §3, §4 and `Dn` | general |
   | Format and compatibility | `.docs/format.md` | `format-auditor` |
   | Design, copy and accessibility | `.docs/design.md`, `.docs/i18n.md` | general |
   | Security and offline | `.docs/security.md` | `security-auditor` |
   | Latency, load time and size | `.docs/architecture.md` §4, `.docs/releases.md` §4 | `perf-gate` |
   | Code quality | `.docs/code-conventions.md` | general |
   | Tests | `.docs/testing.md` | general |
   | Stack usage | official docs, through `cn-research` | general |

   `general` is a general-purpose subagent limited to reading.
3. **Analyze in parallel:** one read-only subagent per aspect, in a clean context, with only the target, `AGENTS.md` and that aspect's documents. Ask for improvements, not only defects:
   `<path:line or card section> — <current state> → <improvement> — <benefit> — <basis: .docs/ section, Dn or official URL> — <effort: S|M|L>`
4. **Consolidate:** check each proposal against the code, merge duplicates and state the trade-off when aspects conflict. Drop matters of taste. Label an idea no document supports as `no documented basis`. Finding nothing is a valid result.
5. **Present** the proposals by impact, separating those that fit the current card from those that need a new task. List apart the documentation gaps.
6. **Apply what the user chooses:** in a card, update it and show it again; in a branch and within its card, one at a time with `test-runner` after each; anything else goes to `.docs/roadmap.md` or `/cn-task plan`, never into the current branch. Changing a `Dn` or a documented rule needs the user's explicit agreement.

## iterate (full cycle, unattended)
Runs `plan → approve → review → publish` without pauses after one confirmation. Only when the user asks for it by name. Confirming the contract authorizes the branch, the commits, the push and the PR of this task; **never** a merge, a tag, a change in capy's repository or a destructive operation.

### 1. Strict plan
Run `plan`, and also:
- **Objectives** `O1..On`: the current behavior (reproduced or located at `path:line`), the expected result and the criteria that prove it.
- **No assumptions:** read every file to change and its callers; confirm external APIs with `cn-research`. What cannot be confirmed becomes a question.
- **Traceability:** each objective maps to criteria, steps and tests; a step that serves none is removed.
- **Baseline:** run the full suite first and record the failures that already exist.

Then `judge` the card and correct it until it returns `PASS` (at most 3 attempts; after that, ask). If it needs several independent PRs, continue with `/cn-big-plan iterate`.

### 2. Contract (the only planned pause)
Show it with every open question in one message and wait for confirmation. Take the limits from the arguments when given.

```markdown
# Iterate: <title>
Objectives:
- O1 — <problem> → <expected result> — proven by <criteria and tests>
Out of scope: <what will not be touched>
Limits:
- Maximum review rounds: 5
- Consecutive clean rounds to finish: 2 (1 if the change touches neither the format, security nor file writes)
- Attempts at the same finding: 2
- Files or areas that may change: <list>
Decisions I will make alone: <list>
I will stop if: <conditions specific to this task>
```

After confirmation it is **frozen**: only the user raises a limit or changes an objective. Keep the contract and the round log in `.docs/wayfinder/<slug>.md` so another session can resume without resetting the count.

### 3. Implement with maximum testing
Run `approve`, and also:
- Every criterion has at least one automated test, seen failing before the implementation.
- Cover the edges that apply: empty and threshold values, malformed zips and bundles, future versions, unknown fields and files, read-only notes, failed or cancelled saves, repeated calls.
- Run the **full** suite, all inside the devcontainer. Build first, then run the Rust chain and the frontend chain in parallel (cargo commands wait for each other's lock, so chain them):
  1. `pnpm -r build`
  2. Rust: `cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo check -p carpinote-core --target wasm32-unknown-unknown && cargo test --workspace`. Frontend: `pnpm lint && pnpm typecheck && pnpm test`
  3. `pnpm --filter carpinote-web test:offline`, and `pnpm bench` alone, because load changes its timings
- Check that the tests detect errors: break the new logic on purpose, see a test fail, and restore it.
- Use the real app for the changed flow (`pnpm --filter carpinote-web preview`, or Tauri under Xvfb).

A skipped test is not a passed one: `test:offline` skips without Chrome and the history interop tests skip without `git`. Report it as missing verification.

### 4. Strict review rounds
Each round, in this order:
1. **Review** the full diff, not only the last fix, with **new** subagents in clean contexts. Do not tell them what earlier rounds found.
2. **Judge** the branch with a new `task-judge`, objective by objective.
3. **Verify** each finding against the code. Discard a false one only with written evidence in the log.
4. **Log:** `Round <n>/<max> — <blockers>/<majors>/<minors> — <verdict> — <clean streak>`.

A round is **clean** when it has no confirmed finding of any severity, the judge returns `PASS` and the full suite is green. A `minor` is fixed, or listed in the PR with the reason, and only then stops counting.
- **Not clean:** fix the cause, add a test that would have caught it, run the full suite and start the next round. The streak returns to 0.
- **First clean round:** run the analysis of `improve` once. Apply only the proposals that fit the card, have a documented basis and cost `S`; list the rest in the PR. Any change returns the streak to 0.
- **Streak reached:** publish. Any later change to the code needs another clean round.

### 5. Publish
Run `finish` without its confirmation questions: docs, commits, push and PR, with the objectives and their evidence, the round log, the decisions made without the user and what was left out. Then watch CI, which is the only check of macOS and Windows, and fix the failures this branch caused; each fix uses a round. Leave the merge to the user.

### Limits and stops
**Never obtain a clean round by** weakening, skipping or deleting a test, regenerating a golden fixture to match new output, raising a threshold, downgrading a finding or editing the contract.

**Stop and ask when:**
- the maximum number of rounds is reached, or a finding survives its allowed attempts;
- two rounds in a row do not reduce the findings: the approach is probably wrong;
- the solution requires changing an objective, a criterion, a `Dn`, a format version or files outside the contract;
- the environment prevents running the required tests. Never publish with verification missing.

When stopping, keep the work on the local branch and push nothing more. Report the state of each objective, the round log, the remaining findings and the decision needed.
