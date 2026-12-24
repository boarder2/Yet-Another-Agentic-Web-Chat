# Visual evidence

Before/after screenshots, light and dark, for a change someone will _see_. Each
scenario is a Playwright spec written for one change; scenarios are gitignored
and output goes to `/tmp/yaawc-visual-evidence/<run>/`. Behavior worth protecting
gets a unit or e2e test as well: nothing here runs in CI.

1. **Pick the states** the change affects: a finished answer, an open dialog, a
   paused approval, an empty or error state.
2. **Copy `example.spec.ts`** to `<change>.spec.ts`. Seed with `../utils/seed`,
   go to the page, assert the state rendered, then `capture(page, name)`.
3. **Capture before editing any code**, then run the same scenario afterwards:

   ```bash
   EVIDENCE_RUN=before npm run evidence -- <change>
   EVIDENCE_RUN=after npm run evidence -- <change>
   ```

4. **Look at every pair.** A pass proves the state rendered, not that it looks
   right. Compare by eye: spinners and timestamps make file hashes differ.

5. **Present the pairs** on an evidence page, below.

## Presenting the evidence

Write `/tmp/yaawc-visual-evidence/review.md` with one section per state: a sentence
on what changed and what to check, then the pair side by side. Image paths are
relative to the page; the alt text becomes the caption when one is enlarged.

```markdown
## Answer with an image

The image became clickable; its size and spacing should not move.

|       | Before                                           | After                                          |
| ----- | ------------------------------------------------ | ---------------------------------------------- |
| Light | ![Answer before, light](before/answer-light.png) | ![Answer after, light](after/answer-light.png) |
| Dark  | ![Answer before, dark](before/answer-dark.png)   | ![Answer after, dark](after/answer-dark.png)   |
```

Mark after-only states in the heading and name the screen to compare them with. Say
which commits or working tree each run came from. Then open it for sign-off with the
`plannotator` tool (`annotate`, `gate: true`) when you have one, otherwise:

```bash
plannotator annotate /tmp/yaawc-visual-evidence/review.md --gate --json
```

Do this before the code review, since visual feedback often changes the diff. Address
what comes back, rerun `after`, and reopen the page until it is approved.

## Writing scenarios

- The server is `next dev` in test mode on :5070 with a fresh database per run,
  so no real model is called. Test model variants, for tool calls, approvals and
  streaming, are listed in `../CLAUDE.md`.
- Import `test` and `expect` from `./capture`, not `../fixtures`.
- Pass explicit names to seed helpers wherever the name is visible; their
  defaults are random and would differ between runs.
- Scenarios share the database. Finish or cancel paused runs
  (`cancelAwaitingRun`), or their badge appears in later screenshots.
- Mock external data with `page.route`: a broken image in frame fails the capture.
- Prefer selectors that exist on both sides of the change.
- Next allows one dev server per checkout. If one is already running and you did not
  start it, ask before stopping it, or run from a worktree.

## When there is no "before"

- **New UI:** put it in its own test titled `… @after-only`, and add
  `--grep-invert @after-only` to the before run. Capture the nearest existing
  screen as its "before", and say so in the report.
- **Already edited:** run the before from a temporary worktree at the base commit,
  with your scenario copied in and its own `node_modules`. Both runs write to the
  same `/tmp` root and port, so run them one after the other.
