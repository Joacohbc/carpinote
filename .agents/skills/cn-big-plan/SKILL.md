---
name: cn-big-plan
description: Plan and orchestrate a multi-step carpinote initiative as a DAG of vertical slices - dependent slices as stacked PRs, independent ones on branches in the main checkout when they touch disjoint files. Use for work that needs several PRs. With iterate, delivers every slice unattended and opens its PR.
argument-hint: "plan|iterate|status|restack|cleanup [initiative slug or description]"
---

# Big plan (DAG + stacked PRs + parallel slices)

## plan
1. `cn-load-context` across all areas; check blocking decisions in `.docs/roadmap.md`.
2. Slice vertically: each slice compiles, is tested and is reviewable alone. Reuse roadmap point ids when the initiative is already there.
3. Dependencies: dependent edge → stacked PR (max 3–4 deep before merging the base); independent → branch in the main checkout only when slices touch disjoint files, otherwise sequential (the devcontainer mounts only the main checkout, so no worktrees).
4. Reserve shared resources: pre-assign `Dn` numbers per slice; never edit `.docs/roadmap.md` from parallel slices (prune it in the last slice or `cleanup`).
5. Write the ephemeral tracker `.docs/wayfinder/<slug>.md` (gitignored) with a table `Step | Title | Depends On | Mode | Branch | Base | Status | PR` and reserved `Dn`.
6. Show the DAG (Mermaid `flowchart LR`) and the tracker; wait for approval.

## execute
- Each slice runs through the `/cn-task` phases.
- Stacked: `git switch -c feat/<slug>-s2 feat/<slug>-s1`, then `gh pr create --base feat/<slug>-s1` after asking.
- Parallel (only when slices touch disjoint files): create the branch in the main checkout first (`git fetch origin && git switch -c feat/<slug>-s3 origin/main`), never a worktree; otherwise run slices sequentially.
- Update `Status` and `PR` in the tracker as each slice finishes.

## iterate (unattended)
Runs `plan` and `execute` without pauses after one confirmation, using the `iterate` mode of `/cn-task` for each slice. Its planning, authorization limits, testing and stop conditions apply here too. Only when the user asks for it by name.

1. **Plan:** build the DAG and ask every open question for **all** the slices in one message. Write each Task Card in the tracker, plus the acceptance criteria of the initiative. `task-judge` must return `PASS` on them. Show **one contract**: objectives, the slice that solves each one, round limits per slice and how many slices may end `blocked` before everything stops (default 1). Wait for confirmation; then it is frozen.
2. **Execute in topological order, one slice at a time:** `/cn-task iterate` with its approved card (its planning and contract are already confirmed). The tracker's `Base` replaces `main` for the branch, the review diff and the PR.
3. **Test the combination:** a stacked branch already contains the slices below it; run the full suite there before opening its PR. When independent slices are done, merge them into a temporary local branch, run the full suite and delete that branch.
4. **Judge the initiative** with `task-judge` on the combined result. Send each failure back to the slice that owns it.
5. **If a slice stops,** mark it `blocked`, pause what depends on it and continue with the independent ones.
6. **Report** the tracker, the PRs in merge order, the evidence and the decisions made without the user. The user merges; `restack` and `cleanup` come after.

## restack
```bash
git fetch origin
git rebase --onto origin/main feat/<slug>-s1 feat/<slug>-s2
git push --force-with-lease origin feat/<slug>-s2
gh pr edit feat/<slug>-s2 --base main
```
Ask before force-pushing. Repeat upward in topological order.

## cleanup
1. `doc-editor` final pass; prune finished points from `.docs/roadmap.md`.
2. Delete `.docs/wayfinder/<slug>.md` and the initiative's folders in `.scratch/`.
