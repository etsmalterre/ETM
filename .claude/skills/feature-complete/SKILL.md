---
name: feature-complete
description: Land the current feature worktree on master (commit, rebase, push, tear down). Run when Vincent types /feature-complete, or as the first step of a deploy he asked for, on a worktree a Claude session created for the work being deployed; never otherwise.
---

# Feature Complete Skill

## When it runs

Two triggers, and no other (Vincent, 2026-12-08):

1. **Vincent types `/feature-complete`.**
2. **Vincent asks for a deploy** (`/etm_deploy`, `/trm_deploy`, a portal's `/deploy_espace_*`, « déploie »,
   « mets en prod ») **and what ships needs a worktree that a Claude session created for that same work**:
   this repo's half of a feature built across repos, or the very feature being deployed. The deploying
   session lands it with this skill (`cd` into the worktree first), then deploys, and names it in its
   report. Vincent: « quand je te fais un deploy et que toi tu as créé des worktrees, que tu les feature
   complete toi-même ». (2026-12-08: the espace partenaire 1.2.1 shipped its « Bon de transfert » column
   empty, its ETM half `feat/espace-partenaire-stock-bt` left for Vincent to reopen in Herdr and land.)

Never otherwise: not after a fix with no deploy asked, not on « fix it on prod » alone, not to free a
slot, and **never a worktree carrying other work**: `git log origin/master..HEAD` and `git status` must
show only the commits and files of the work being deployed; anything else (another feature, another
session's uncommitted edits) → stop and ask. Work done and no deploy asked: say it is ready and stop.
(2026-09-30: the #1242 session landed and removed its worktree unasked.)

## When to use

Invoke with `/feature-complete` **from inside a feature worktree** (`../ETM-<name>` or
`../TRM-<name>`, on branch `feat/<name>`) when a screen is finished and ready to land.
It commits, rebases onto `master` (resolving conflicts with this screen's context),
fast-forwards **`origin/master`** to the branch by a plain push, then shuts down this slot's
dev servers, removes the worktree, and deletes the branch. **The remote is the landing
target**; the main checkout is only caught up afterwards, so its working tree — whatever
another session left there — can never block a landing.

Deploy is a **separate** step — after this completes, run `/etm_deploy` or `/trm_deploy` (whichever matches this worktree) if you want to ship.

The merge is always a clean fast-forward because we rebase first. Conflicts are resolved
HERE (you have the context), so `master` only ever sees a fast-forward.

## Run it end to end — no process questions

`/feature-complete` is a **finish** command. What the user is buying is: branch merged into
`master`, dev servers stopped, worktree and branch gone, nothing left to decide. Run the
whole sequence and report once, at the end. Stopping mid-run to ask which option they prefer
costs them the exact thing the command exists to buy — and the rules below already hold the
answer.

**Decide it yourself and keep going** for: untracked or unrelated files that can't affect
this feature, whether anything durable goes into `CLAUDE.md`, a `CLAUDE.md` over budget, a
typecheck error you can fix, a rebase conflict (you have this screen's context — resolve it),
a worktree dir Windows won't delete yet (defer it, it self-reaps).

**Stop only when continuing could lose work or ship something broken** — and then say exactly
what you need, in one message:
- not in a worktree / not on a `feat/*` branch — wrong place, there is nothing to land;
- `<MAIN>`'s local `master` has commits that are not on `origin/master` (diverged): someone
  committed in the integration tree without pushing — not yours to resolve;
- unlanded API **endpoint** code this feature needs that the recipe below can't land for you;
- a typecheck failure you can't fix without a decision about how the feature should behave.

Deploy is never part of this — `/feature-complete` lands, `/etm_deploy` and `/trm_deploy` ship.


## Project-aware

This worktree is either **ETM** or **TRM**. Detect which from the repo (web package
name — `@mps/web` for NG, `@mps-trm/web` for TRM) and substitute throughout:

| | ETM | TRM |
|---|---|---|
| Main checkout | `C:\dev\etsmalterre\ETM` | `C:\dev\etsmalterre\TRM` |
| Web package | `@mps/web` | `@mps-trm/web` |
| API package | `@mps/api` | *(none — skip API steps)* |
| Merge-log file | `claude_doc/worktree-merge-log.md` | *(none — skip if absent)* |

Below, **`<MAIN>`** = the main checkout for this project. Get it programmatically with
`git rev-parse --git-common-dir` (its parent dir is `<MAIN>`).

## Preconditions

- You are in a feature worktree on a `feat/*` branch (NOT the main checkout / `master`).
- `<MAIN>` is on `master`. **Its working tree does NOT have to be clean.** The landing
  target is `origin/master` (step 6 pushes the rebased branch there directly); `<MAIN>` is
  only fast-forwarded afterwards, best effort. Uncommitted edits in `<MAIN>` — a doc
  extraction, a skill tweak another session left behind — are that session's business and
  must never block, stash, or be touched by a landing. (2026-09-02: a TRM landing stopped one
  step short because this precondition used to demand a clean `<MAIN>`; the branch was
  rebased, pushed and green, and the user had to come back to finish it. That is exactly what
  this command exists to avoid.) The one genuine `<MAIN>` stop is a **diverged** local
  `master` — see "Run it end to end".
- **Other repos this feature touched — land them too, before teardown.** This skill lands
  ONLY the repo it runs in. A feature built across repos (ETM + `espace-client-etsmalterre` or `site-etsmalterre`, ETM + TRM,
  ETM + the Console Administration `admin-malterre`) leaves its other half in a sibling
  worktree that nothing lands — and teardown exits the only session that knows about it. List
  the dirty or unpushed sibling worktrees:
  ```bash
  for r in ../TRM ../espace-client-etsmalterre ../site-etsmalterre ../admin-malterre; do [ -d "$r" ] || continue
    git -C "$r" worktree list --porcelain | sed -n 's/^worktree //p' | while read w; do
      [ "$w" = "$(cd "$r" && pwd)" ] && continue
      d=$(git -C "$w" status --porcelain | wc -l); a=$(git -C "$w" rev-list --count origin/master..HEAD 2>/dev/null)
      [ "$d$a" != "00" ] && echo "UNLANDED: $w ($d dirty, $a unpushed)"; done; done
  ```
  One that holds this feature's work (commit messages / diff / the merge-log note name it) →
  run THAT repo's `/feature-complete` steps against it by path first (commit, gate, push to its
  `origin/master`, its `down.mjs`), then land this one. One that belongs to another live session
  → leave it, one line in the report. (2026-09-28, #1222: the ETM half landed, the
  `etsmalterre-site-echantillon-qr` page (now `espace-client-etsmalterre`) stayed uncommitted, the QR opened « Page introuvable ».)
  An `admin-malterre-<name>` half lands with **its own** `/feature-complete`
  (`admin-malterre/.claude/skills/feature-complete`), AFTER this one: the console builds
  against ETM master.
- **TRM only — shared-API guardrail.** A TRM feature's endpoints live in the **MPS API**
  (`C:\dev\etsmalterre\ETM\apps\api`), not in this repo. Before landing, check whether
  API work for this feature is still unlanded:
  ```bash
  git -C C:/dev/etsmalterre/ETM status --porcelain -- apps/api
  ```
  **Non-empty is not by itself a reason to stop — classify what it prints.** The only thing
  that can strand a half-shipped feature is code the running server serves:

  | Path | Verdict |
  |---|---|
  | `src/routes/`, `src/lib/`, `src/index.ts`, `src/middleware*`, `apps/api/package.json`, `apps/api/data/` | **Blocking** — the screen may call an endpoint that isn't landed |
  | `src/scripts/**` | **Not blocking** — dev-only probes/seeds/checks. Never imported by the server, never called by the web, so they cannot strand anything. Leave them alone; one line in the final report. |
  | build output, `*.tsbuildinfo`, `.env*`, `.dev-logs/` | **Not blocking** — ignore silently |

  *(2026-08-27: a run halted to ask what to do about an untracked
  `src/scripts/seed-visitage-pieces.ts` — a dev-only seed that could not have stranded
  anything. Classify and proceed; don't re-litigate this case.)*

  If the feature's API changes live in a **paired NG worktree**, land that one FIRST — drive
  its landing from here by path (steps 3–6 against `../ETM-<name>`), then land this TRM branch.

  **Blocking entries in the ETM main checkout — land them, don't ask.** Loose edits in the
  integration tree still have to reach `master` through ETM's own pipeline, so move them into
  a paired NG worktree and land that first:
  ```bash
  # 1. capture (the stash is recoverable, and stays the only copy until step 5)
  git -C C:/dev/etsmalterre/ETM stash push -u -m "api for <name>" -- apps/api
  # 2. paired NG worktree  → ../ETM-<name>-api on feat/<name>-api
  node C:/dev/etsmalterre/ETM/scripts/worktree/up.mjs <name>-api ng
  # 3. worktrees share refs/stash, so the stash applies straight into it
  git -C C:/dev/etsmalterre/ETM-<name>-api stash apply stash@{0}
  # 4. commit there, then run steps 3–6 below against that worktree (land on ETM master)
  # 5. ONLY once it is merged:
  git -C C:/dev/etsmalterre/ETM stash drop
  ```
  **Never drop the stash before the changes are committed on the NG branch** — it is the only
  copy. Then land this TRM branch as usual, and note in the report that the API must deploy
  **before or with** the TRM web (`/etm_deploy` first, then `/trm_deploy`).

## Shared-API changes (TRM features)

TRM is frontend-only; its endpoints are part of the MPS API. The rule:
**API changes always flow through ETM's own pipeline — worktree → `feat/*` branch →
NG `master` → `/etm_deploy` — regardless of which frontend consumes them.**

For a TRM feature that needs API work, the setup is a **pair of worktrees**:
- an NG worktree (`../ETM-<name>`) holding the API changes, and
- this TRM worktree (`../TRM-<name>`) holding the screen, spun up with
  `--api 808N` pointing at the NG worktree's API.

Landing order: **NG branch first** (its API lands on NG `master`), then the TRM branch.
Deploys are separate per repo: `/etm_deploy` (from the ETM checkout) ships the API (+ NG web);
`/trm_deploy` (from the TRM checkout) ships the TRM web. When a feature spans both, the API deploy runs **first**.

## Steps

1. **Confirm the branch.** `git branch --show-current` must be `feat/<name>`. If not, STOP.

2. **Promote the durable learnings, then write the note + final commit.**

   **2a — update `CLAUDE.md` (the rules sheet).** Review the full diff and ask: what must a
   *future* session know that it could not infer from reading the code? Add only that, editing
   the `CLAUDE.md` **in this worktree**, so the rule lands with the feature instead of arriving
   later as a stray commit on `master`. Typical entries:
   - a new HFSQL quirk or footgun → § HFSQL rules
   - a screen now implemented → § Navigation Structure (route, layout, tables it touches)
   - a new API route, convention, or architecture decision
   - a **systemic** bug fixed → record the *pattern*, so it is not repeated

   Rules: durable only — the blow-by-blow of this feature belongs in the merge log, not here;
   one or two lines per item; match the surrounding formatting; **never delete a rule the user
   added** (those encode real incidents). Nothing durable came out of this feature? Skip 2a and
   say so in the report — that is a normal outcome, not a failure.

   **2b — keep `CLAUDE.md` lean.** It is loaded into context on *every* session, so its size is
   a permanent tax. Measure after editing:
   ```bash
   wc -l CLAUDE.md && wc -c CLAUDE.md
   ```
   Under **20 KB** is healthy. Over it, still add your line — **never block the landing on
   file size** — but flag the overage in step 8 and offer the extraction. The fix is nearly
   always the same shape: a section longer than ~15 lines covering one subsystem moves to
   `claude_doc/<topic>.md` and leaves a one-line row in the "Reference Documentation" table
   ("load on demand when…"). Also worth hunting: the same rule stated in two places, phase
   notes for completed phases, references to deleted files. **Never relocate content mid-landing** — finish the
   merge, then offer the extraction in the step-8 report.

   *Known state (2026-09-07):* ETM's `CLAUDE.md` had reached 147 KB (~40 k tokens) and was
   split that day into a ~30 KB rules sheet + `claude_doc/screen_notes.md` (per-screen
   post-mortems, one section per menu), `claude_doc/dashboard_widgets.md` (widget doctrine),
   `claude_doc/frontend_rules.md` and a "Footguns — full case histories" section appended to
   `claude_doc/hfsql_odbc.md`. **That is where a feature's notes go now**: a one- or two-line
   rule in `CLAUDE.md` (with a ticket number), the story in the matching `claude_doc` file.
   TRM's hit the tool's hard **150 k-char limit** (157 k) on 2026-09-02 and was split the same
   way (`claude_doc/` dossiers + a 47 KB summary sheet). The 20 KB figure above is the target,
   150 k is the wall.

   **2c — the note + commit.** Craft a thorough summary of what this screen does — this is the
   **note**, used as the merge-commit message. If the project has a merge log
   (`claude_doc/worktree-merge-log.md` — NG only), prepend a dated entry (newest first). Commit
   any remaining work plus the log entry and any `CLAUDE.md` edits on the branch. End the commit
   body with:
   ```
   Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
   ```

3. **Push the branch** (ensure the account first):
   ```bash
   gh auth switch --user etsmalterre
   git push -u origin HEAD
   ```

4. **Rebase onto the latest master, resolving conflicts here:**
   ```bash
   git fetch origin
   git rebase origin/master
   ```
   On conflict: edit, `git add`, `git rebase --continue` (keep BOTH sides on additive
   registry files; for `claude_doc/worktree-merge-log.md` keep every entry). Then:
   ```bash
   git push --force-with-lease
   ```

5. **Typecheck gate — do not merge broken code.**
   ```bash
   pnpm --filter @mps/web exec tsc --noEmit        # (or @mps-trm/web on TRM) — MUST be clean
   pnpm --filter @mps/api exec tsc --noEmit        # NG only — only the 7 known baseline errors
   ```
   On NG the API has 7 pre-existing baseline errors in `src/lib/hfsql.ts` + `src/scripts/*`;
   the gate passes if web is clean AND no API error references a file you changed. On TRM there
   is no API package, but the web typecheck has **2 pre-existing baseline errors** (implicit-any
   in `Header.tsx` + `MobileNav.tsx`) — the gate passes if the only errors are those two AND
   none reference a file you changed. If anything else fails, fix it before continuing.

6. **Land on `origin/master` — the remote is the target, not the main checkout's tree.**
   Run from the worktree:
   ```bash
   git fetch origin
   git merge-base --is-ancestor origin/master HEAD || echo "NOT REBASED — redo step 4 first"
   git push origin HEAD:master          # plain push: the server refuses anything but a fast-forward
   git rev-parse origin/master HEAD     # the two SHAs must now be identical
   ```
   - If the push is rejected as `non-fast-forward`: another feature landed after your rebase —
     re-run step 4 (`git fetch && git rebase origin/master && git push --force-with-lease`)
     and retry. **Never add `--force` to this push**: the refusal is the guard against a
     tangled or lost master.
   - **This is the landing.** Once `origin/master` equals your HEAD, the work is on `master`
     for the next deploy and nothing that happens to the main checkout afterwards can undo
     it. The main checkout's working tree is not consulted at all, so uncommitted edits there
     cannot block a landing.

6b. **Bring the main checkout forward — best effort, never destructive:**
   ```bash
   git -C <MAIN> fetch origin
   git -C <MAIN> merge --ff-only origin/master
   ```
   - Succeeds silently in the normal case (clean `<MAIN>`, or dirty files your commits don't
     touch).
   - Fails with *"Your local changes to the following files would be overwritten"* when
     someone's uncommitted edits in `<MAIN>` overlap your commits. **Do not stash, reset,
     checkout or otherwise touch those files — they are not yours.** Leave `<MAIN>` behind,
     keep going with step 7, and say so in the report: the deploy preflight
     (`scripts/deploy/preflight.mjs`) blocks on a main checkout behind `origin/master` and
     prints this same one-liner, so whoever owns those edits resolves it at deploy time.
   - Fails with *"Not possible to fast-forward"*: `<MAIN>`'s `master` has diverged (local
     commits not on origin). Report it as such — a genuine stop for the owner, not for you;
     your landing is already done.

7. **Tear down** — run from the main checkout dir (`<MAIN>`):
   ```bash
   cd <MAIN> && node scripts/worktree/down.mjs <name> ng --remove
   ```
   (The worktree scripts live in the **ETM** checkout. For a TRM worktree, run the script
   from ETM — it resolves the TRM repo from the registry entry — i.e.
   `cd /c/dev/etsmalterre/ETM && node scripts/worktree/down.mjs <name> ng --remove`.)
   This stops the slot's API + web process trees, frees the slot, and removes the worktree +
   branch. **Expected on Windows:** because this very session (and your terminal) is still
   cwd'd inside the worktree, the OS won't let the directory be deleted — so the script
   **defers** the dir/branch removal to a pending queue and prints a NOTE. That's fine: the
   merge is already done and the slot is freed. The leftover dir is reaped **automatically**
   the next time any worktree skill runs from the main checkout (or `node
   scripts/worktree/reap.mjs` there after you close this session).
   **Inside Herdr (Windows and Linux):** the script also closes the Herdr tabs still living in
   the worktree — other tabs (panes and agents) at once. For THIS tab a detached helper
   (`claude_config/bin/herdr-worktree-close.mjs`) waits until the step-8 report is written
   (the agent goes idle), **submits `/exit` to this session** so it leaves the Herdr agents
   panel by itself, and **closes the tab ~5 s later** (a Herdr notification says so; the
   helper's steps are logged in `~/.claude/tasks/herdr-worktree-close.log`). So: write the
   report as the LAST thing this session does — no tool call after it, nothing new started —
   because the session ends the moment the report is on screen.

8. **Report.** Confirm: landed on `origin/master` (show `git log --oneline -3 origin/master`
   — that is the proof, not `<MAIN>`'s log), whether `<MAIN>` was fast-forwarded or left
   behind and why (6b), and slot freed. State what went into `CLAUDE.md` in step 2a (or that nothing durable came up),
   and flag it if the file is over its size budget.
   State whether the worktree dir was removed now or deferred (per the script's
   output). Tell the user to **close this Claude session / terminal** — the work is on `master`,
   and any deferred dir cleans itself up on the next worktree skill. Inside Herdr say instead
   that this session quits by itself right after this report and the tab closes a few
   seconds later. Shipping is a separate `/etm_deploy` (or `/trm_deploy`) from the main
   checkout.
