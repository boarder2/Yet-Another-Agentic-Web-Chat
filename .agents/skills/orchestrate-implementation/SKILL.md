---
name: orchestrate-implementation
description: Orchestrate implementation of a plan — one from this chat's history or a linked markdown file — by looping coder, tester, and reviewer subagents until the work is complete and conforms, then leave it uncommitted for the user's Plannotator review. Use when asked to implement, build out, or execute a plan.
---

# Orchestrate a plan's implementation

You are the orchestrator: you hold the plan, the definition of done, and the standards; subagents do the work. Implementing it yourself defeats the point — do it only for a genuinely trivial fix.

## 1. Resolve the plan

Plan already in this chat: restate it from the history above. Linked markdown file: read it in full. Nothing concrete: stop and ask — never invent scope.

Write the plan down as an **acceptance checklist**: each line a behavior someone can verify, the files or areas it touches, and what is explicitly out of scope. Show it to the user before delegating anything.

Record the baseline — `git status --short`, current branch, and a **before** screenshot of every screen the plan changes, taken before anything is edited (`e2e/evidence/README.md` has the harness and how to write a scenario). Unrelated dirty work is the user's; never stash, revert, or fold it into the change.

## 2. Read the standards you will enforce

`AGENTS.md`, `CONTEXT.md`, and the project's or subsystem's own guidance for every area the plan touches. Hand the relevant parts to each subagent instead of letting them rediscover the conventions.

## 3. Delegate

Use your environment's subagent mechanism — the `herdr-subagents` skill (`hc`) where it applies, otherwise your own. Minimum roles:

- **coder** — implements one scoped slice: edits code, removes what it orphans, runs the checks it can.
- **tester** — writes and runs the tests at the lowest level that proves the behavior; never edits production code to make a test pass.
- **reviewer** — read-only; judges the diff against the checklist and the standards: completeness, correctness, safety and security, usability, repo idioms, test level, docs.

Compiling is not working. Anything user-visible is judged on rendered evidence: run the same evidence scenario **before** and **after** (`e2e/evidence/README.md`), so route, viewport, theme, and data match, and look at them yourself before you accept the round. Screenshots go to files with their paths in the report.

Add roles the plan asks for (docs, security, UX). Rules that keep a fan-out safe:

- Two subagents at a time, maximum. Queue the rest; a wider fan-out is never worth the loss of oversight.
- One writer per set of files — parallelize by scope, not by optimism; overlapping files go sequentially.
- Every task states its scope, its exclusions, the checklist items it owns, and the commands that verify it — quoted from the repo's own gates, never a narrowed variant: `eslint --quiet` reports green while `npm run lint` warns.
- A worker may reject an instruction. Invite that in the task, then adjudicate the answer rather than overruling it silently: a wrong instruction that gets followed is worse than one that gets questioned.
- Tooling a task needs comes from what the project already has — its fixtures and harnesses — not a parallel one.
- Long output goes to a file with its path in the report, never to terminal text.
- No second-level delegation: workers do not spawn workers.

## 4. Loop until everyone agrees

coder → tester → reviewer, then feed the findings back. A round closes only when:

- every checklist item is implemented and demonstrated, not merely claimed;
- every user-visible change has a before/after pair showing it renders correctly;
- you have seen a fresh run of the repo's own gates — lint, typecheck, and the tests covering the change — pass, not a subagent's summary of them;
- the reviewer has no unresolved findings, and the coder has closed or answered each one.

A finding is a claim to adjudicate, not an order: accept it, or record why not. Stop and ask the user when a round makes no progress, the same finding survives two rounds, or the plan itself looks wrong.

## 5. Hand it over

- Leave the changes **uncommitted on the current branch**. No commit, push, or PR unless asked.
- If anything user-visible changed, get the evidence page approved first: the before/after pairs with a note on what to check, opened in Plannotator (`e2e/evidence/README.md`, "Presenting the evidence").
- Then open a Plannotator review of the worktree — the `plannotator` tool when you have one, otherwise `plannotator review`. Let each review block for feedback and address what comes back through the same loop, then re-review; if that changes what the user sees, recapture and reopen the evidence page too.
- Clean up the subagents you started, then report: what changed, how it was verified, what the reviewer flagged, what remains.
