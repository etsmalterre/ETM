# New Feature Worktree Skill

## When to use

Invoke with `/new-feature-worktree <feature-name> [ng|trm|admin|expe]` to start work on a new
screen/feature in an isolated git worktree with its own local dev stack on a dedicated
port slot. Run this from the **ETM main checkout** (`C:\dev\etsmalterre\ETM`, which
stays on `master`). The **project** defaults to `ng`; pass `trm` to spin up an TRM
worktree instead. Up to 6 worktrees per project can run at once.

`<feature-name>` is kebab-case (e.g. `clients-commandes`). It produces:

**`ng` (ETM — API + web):**
- branch `feat/<feature-name>`, worktree dir `../ETM-<feature-name>`
- lowest free slot N (1–6) → API on `808N`, web on `300N`

**`expe` (Expe, web only, since 2026-11-23):** worktree `../expe-<name>`, web on `320N`. From
Expe's repo, its own `/new-feature-worktree` covers it (pairing with an ETM worktree of the
same name included).

**`admin` (Console Administration, web only):** worktree `../admin-malterre-<name>`, web on
`310N`. From the console's repo, its own `/new-feature-worktree` covers it (pairing with an
ETM worktree of the same name included).

**`trm` (TRM — web only):**
- branch `feat/<feature-name>`, worktree dir `../TRM-<feature-name>`
- lowest free slot N (1–6) → web on `517N` (no API of its own)
- The TRM web server talks to an **MPS API over HTTP**. By default it targets the
  slot-0 master API on `:8080` (start it with `/serve-main`). To point it at a different
  MPS API (e.g. a running NG worktree's `808N`), pass `--api <port>`.

The two projects have **disjoint port ranges**, so an NG slot and a TRM slot with the
same number never collide (NG `300N`/`808N`, TRM `517N`).

## Background

Slot model and merge flow are documented in `claude_doc/worktrees.md`. The heavy
lifting (project resolution, slot allocation, worktree creation, `pnpm install`,
env/secrets copy, starting the detached dev servers, health checks, registry
bookkeeping) is done by `scripts/worktree/up.mjs`. The registry lives at
`~/.claude/mps-worktrees.json` (shared across both projects; TRM entries are keyed
`trm:N`, NG entries stay bare `N`).

## The brief: the tab's Claude owns the work (`--brief <file>`)

Vincent 2026-12-10: a worktree's work belongs to the Claude of its Herdr tab, never to
the session that made it (two worktrees sat « en attente » while the calling session
coded in them, and he could not see the work move). So when there is a mission, write it
to a file in the scratchpad and add `--brief <file>` to `up.mjs` (it implies
`--terminal`): the script copies it to `<worktree>/.dev-logs/brief.md` (gitignored) and
starts the tab's Claude with a first prompt pointing at it. Never `SendMessage` (held for
his approval in bypass mode).

The brief is that session's only context. It holds: the goal and Vincent's decisions
(his words when they matter), what is already known or ruled out, the files and docs to
read, what THIS worktree does (in a pair, which half; the ETM half lands first), how to
check it (tests, replay, the screen), and when to hand back (report in its tab;
`/feature-complete` stays Vincent's call). In French or English, plain text.

Then the calling session stops: no edit in that worktree, it reports where the work went.
No mission yet (Vincent only asked for a worktree): no `--brief`, the tab waits for him.

## Steps

1. **Validate the arguments.** If no feature name was given, ask for one. It must match
   `^[a-z0-9][a-z0-9-]*$` (kebab-case). Reject names with spaces/uppercase/slashes. The
   optional project must be `ng` (default), `trm`, `admin` or `expe`.

2. **Run the spin-up script** from the ETM main checkout:
   ```bash
   node scripts/worktree/up.mjs <feature-name> [ng|trm] --terminal [--app atelier|trs|pointage|tirelle] [--api <port>]
   ```
   This fetches origin (in the target repo — TRM is resolved as the sibling checkout
   for `trm`), allocates a free slot, creates the worktree off `origin/master`, installs
   deps, and:
   - **ng**: writes a CORS-correct `apps/api/.env.development`, copies `secrets/`, starts
     the API (`dev:808N`) and web (`dev:300N`) detached. `--app tirelle` serves the lab
     tablet PWA (`apps/tirelle`) on `300N` instead of the ERP, against the slot's API; no
     enrolment in dev (the API plays the tablet on a dev database). Switch an existing slot
     with `up.mjs <feature> ng --restart --app tirelle` (`--app web` to go back).
   - **trm**: writes `.env.development.local` for the three apps (`VITE_API_URL` → the chosen
     ETM API, plus the tab label), starts ONE web server on `517N` detached — the ERP by
     default, or the PWA named by `--app atelier` / `--app trs`. The TRM skill infers the app
     from the session's cwd (`apps/atelier` → atelier); from here, pass it when the feature is
     for a PWA.

   Logs → `<worktree>/.dev-logs/`; slot + PIDs recorded in the registry.

3. **Read the script's summary** (project, slot, branch, worktree path, URLs, log paths).
   If it reports a server "NOT UP", tail the named log before declaring success:
   ```bash
   tail -n 40 ../ETM-<feature-name>/.dev-logs/web.log      # or TRM-<name>
   tail -n 40 ../ETM-<feature-name>/.dev-logs/api.log      # ng only
   ```
   For **trm**, if the summary says the MPS API isn't reachable, tell the user to run
   `/serve-main` (master on `:8080`) — the TRM web will 404 its API calls until then.

4. **Report to the user** the project, worktree path, the web URL (`http://localhost:300N`
   for ng, `http://localhost:517N` for trm), the slot number, and which terminal now carries
   the feature (the script's `terminal:` line). That session will use `/feature-checkpoint`
   to sync and `/feature-complete` to land it.
   **End the report with the dev link alone on its last line** (`http://localhost:300N` /
   `517N`), not inside a bullet or a sentence: the user opens it from there.

   **The session opens by itself.** The skill runs from a Herdr pane (`HERDR_ENV=1`), so
   `--terminal` opens the worktree as a **new tab of the repo's Herdr space**, named after
   the feature (one space per repo, one tab per worktree), and runs the context launcher in
   that tab's shell (`yolo-ets` under `C:\dev\etsmalterre`, `yolo-liva` under
   `C:\dev\liva`; their `.ps1` twins on Windows, since 2026-09-21) without stealing focus.
   The script prints `terminal: Herdr tab « <feature> » (wN:tM) in space wN …` and a new
   « <repo> · <feature> » agent row appears in the sidebar at once, with the current task and
   the web URL under it (Claude SessionStart / UserPromptSubmit hook
   `claude_config/config/hooks/task-line.mjs`). `prefix+u` in any pane of the worktree opens
   its web app. A `NOTE: could not open a Herdr tab` means the socket call failed: open a
   tab (`prefix+c`) in the worktree and run the launcher by hand.

   **Outside Herdr** the older paths remain as fallbacks only: on Windows the 2x3 Windows
   Terminal grid (`claude_config/bin/wt-slot.ps1` claims a window titled « free » — retired
   from daily use on 2026-09-21, so « no window titled free » now just means the skill ran
   outside Herdr); on Linux (Omarchy / Hyprland) a new terminal window on the current
   workspace (`xdg-terminal-exec`; `NOTE: --terminal ignored` when it is missing).

   **On Linux outside Herdr (Omarchy / Hyprland) there is no grid.** The same `--terminal` opens a new
   terminal window on the **current workspace**, titled after the feature, cwd'd in the
   worktree and running the same launcher (`yolo-ets` / `yolo-liva`, the bash functions from
   `claude_config/bin/launchers.sh` that `~/.bashrc` sources — hence `bash -ic`). When Claude
   exits the shell stays open. Mechanics: `setsid uwsm-app -- xdg-terminal-exec --title=…
   --dir=…` (what `omarchy-launch-terminal` does), in the Linux branch of `up.mjs`. The
   script prints `terminal: new « <feature> » window …`; a `NOTE: --terminal ignored` means
   `xdg-terminal-exec` is missing — open a terminal in the worktree and run the launcher.

## Notes / failure modes

- "All 6 … slots are in use" → run `/worktree-status`; finish (`/feature-complete`) or cancel (`/feature-cancel`) one of
  that project's worktrees before creating another.
- "Branch already exists" / "Worktree dir already exists" → the script aborts to avoid
  clobbering in-progress work. If you meant to **resume** that tree (its servers died,
  e.g. after a reboot), restart it in place — this keeps the slot, ports and env:
  ```bash
  node scripts/worktree/up.mjs <feature-name> [ng|trm] --restart
  ```
  Otherwise pick a different name, or clean up the old one with `/feature-complete`
  (if mergeable) or `node scripts/worktree/down.mjs <name> --remove`.
- **Reusing the name of a feature that already shipped** → allowed, but the script now
  says `NOTE: origin/feat/<name> already exists and is merged`. A worktree path is derived
  from the feature name, so a name reused across sessions rebuilds the *same* directory —
  which is how, on 2026-07-30, two freshly created worktrees were deleted by a later
  `/worktree-status`: a concurrent `/feature-complete` had queued that exact path for
  deferred removal, and the reaper matched the new tree. `reapPending()` now refuses to
  delete any path a live registry slot claims (and `up.mjs` voids the stale entry when it
  recreates the path), so this is fixed rather than merely documented — but if the NOTE
  appears and you did **not** mean to continue that feature, use a fresh name anyway: two
  unrelated features sharing a branch name makes the merge log unreadable.
- **API "UP" but every screen hangs on a loading spinner** → the API is listening but its
  HFSQL connection is wedged. The spin-up summary now catches this itself
  (`HFSQL : UNREACHABLE — …`); check by hand with
  `curl "http://localhost:808N/api/health?db=1"`, and recover with `--restart`.
- The dev servers are **detached** — they keep running after this Claude session ends,
  which is the point. They are stopped by `/feature-complete`, `/feature-cancel` or `node scripts/worktree/down.mjs <name>`.
- **TRM worktrees need an MPS API running** (master via `/serve-main`, or an NG worktree
  via `--api 808N`). They have no API of their own.
- **TRM feature needing shared-API changes** → spin up a **paired NG worktree** with the
  same feature name for the API work, and pass `--api 808N` to the TRM worktree so it talks
  to that API. Never edit the API in this main checkout. Landing order: NG branch first,
  then TRM. See `claude_doc/worktrees.md` §"Shared-API changes".
- Do NOT do feature work in the main checkout; it is the integration tree on `master`.
