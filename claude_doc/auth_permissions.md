# Authentication & Permissions

## Authentication (password login, since 2026-09-30)

Plan and decisions: `~/.claude/plans/user-management.md`. One account per PERSON (`utilisateur`, the per-PC rows of the WinDev era were folded by `scripts/comptes-import.ts` — old ids in `utilisateur_fusion`, resolved by `lib/utilisateur-fusion.ts`). Two ways in, nothing else:

- **A person** logs in with `identifiant` (or their email) + password. Passwords are scrypt (`lib/passwords.ts`), set by an ADMIN — no « mot de passe oublié » by decision. Vincent generates them (`scripts/mots-de-passe.ts --tous --fichier <usb> --write`, or « Réinitialiser » in Paramètres › Utilisateurs › Compte, shown once) and carries them to each person's Dashlane; « Provisoire » forces a change at the next login (`doit_changer_mdp`).
- **A station** (`type_compte = 'poste'`: Visitage #10, **Atelier** #14 — was « Regleur », renamed 2026-09-30, same id: the shared phones and the pointeuse are bound to it) has no password: an admin generates a one-time 6-digit code (`lib/postes.ts`, 10 min, in memory), the PC types it on the login screen (« Poste d'atelier ») and gets a `poste` session with no expiry. Who does the work is picked in the app. Atelier phones and the pointeuse keep their own enrolment (`mps_appareil` / `mps_pointeuse`, `lib/appareils-atelier.ts`).
- **A third kind, `type_compte = 'appareils'`** (migration `0005_comptes_appareils`, rules `lib/types-compte.ts`): devices that run their OWN app — atelier phones, pointeuses. No password, no login, member of NO app (`utilisateur_app` empty — the only kind allowed none), no `permission` row, never admin, never in « Voir comme » (`/auth/users` skips it, `/voir-comme` 404s), never a notification subscriber (membership filters them). **Why**: `attachUser` sets `req.userId` = the device's account when no user session is present, so an enrolled phone acts as its account on EVERY route; under a TRM poste (#14 until 2026-09-30) a shared phone carried that poste's TRM rights into the ERP. The atelier / pointage routes check no right (enrolment IS the right), so the account needs none. **#14 « Atelier »** is this kind since `scripts/comptes-appareils-fix.ts`. Listed, section « Appareils d'atelier », Appareils tab only, **under the company its devices work for** (2026-11-05, `appsAppareils` on `GET /api/comptes`, `appDeLAppareil()` in `lib/types-compte.ts`: phone / pointeuse → TRM, Tirelle lab tablet → ETM), and in BOTH screens while it has no device, so it stays where it was just created. « + Nouveau » offers the kind in both. Why not « both, always »: ETM listed #14 too until 2026-10-01 — noise there, and a phone could be revoked from the wrong app. ETM's devices (the lab tablet) go under their OWN appareils account, never #14. Enrolment (server-enforced in `POST /atelier/appareils/codes`, 409 `compte_inadapte`): PC → poste only; phone / pointeuse → appareils account, or a person member of TRM (the régleurs' own phones, until they move — see merge log 2026-09-30 feat/comptes-appareils). Never a phone under a poste.
- **`session.app`** (migration 0005): the app whose login screen enrolled a PC (`POST /auth/poste { code, app }`, `UserPickerGate` wraps the login screen in `AppCodeProvider`). The Appareils tab shows it (« ERP TRM »); NULL = enrolled before 2026-09-30, shown « Application non enregistrée » — never guessed from the account's membership.
- **Paramètres › Utilisateurs lists three sections, Personnes / Postes / Appareils d'atelier**, and every enrolled device of an account — PCs (`poste` sessions), phones, pointeuses — sits in ONE centre tab « Appareils » (`components/comptes/AppareilsTab.tsx`, read `GET /api/comptes/:id/appareils`, one « Enrôler » that asks PC / téléphone / pointeuse; rename `PATCH /comptes/:id/postes/:ref` or `/atelier/appareils/:id`; revoke by session ref or device id). A PC is offered only under a station account, a phone / pointeuse under an appareils account or a TRM member person (`enrolementsPossibles()`). A station account shows Écrans, Permissions, Appareils only (no Profil, no Notifications, no password). The Sessions panel lists BROWSER sessions only, and « Fermer toutes les sessions » never touches an enrolled PC. TRM's old `extraTabs` Appareils is ignored (a built-in key wins) — delete it in TRM.
- ⚠️ **A poste re-sends its cookie with the 10-year lifetime whenever its session is touched** (`renouvele` in `lib/sessions.ts`, `attach` in `lib/auth.ts`, at most every 5 min): a browser session turned into a poste IN PLACE (same token) otherwise keeps the 31-day cookie it was given. That is how the Visitage PC's picker-converted session became a poste without re-enrolment (`scripts/postes-appareils-fix.ts`, see below).

Mechanics:
- **Sessions** (`lib/sessions.ts`, table `session`): the cookie (`<AUTH_COOKIE_NAME>_session`, prod `mps_uid_session`) carries a random token, the table only its sha256. Browser sessions slide (30 days of inactivity = out), revocable per row (Paramètres › Utilisateurs › Sessions). Resolved on every request with a 15 s cache. Prod sets `AUTH_COOKIE_DOMAIN=.intra.etsmalterre.com`: ONE login for ETM and TRM.
- **`attachUser()`** sets `req.userId` (the account seen), `req.adminId` (the session owner when `est_admin`), `req.session`. `isEffectiveAdmin` = admin acting as themselves. The admin flag is the `est_admin` column — no name check any more (`isAdminUtilisateur` survives only in the import script and the pointage report).
- **« Voir comme »** (admins): `POST /auth/voir-comme` sets `session.voir_comme` — the app shows that account's menus and rights, a pill bottom-left brings the admin back; the page reloads on each switch so no query cached under the other identity survives.
- **Login journal + slow-down** (`lib/login-throttle.ts`, table `connexion`): after 5 failures per identifiant since its last success (or 20 per IP) within 15 min, logins answer 429 until the window passes. **Never a lock** — nobody can lock a colleague out.
- **Transition flags** (prod `.env`): `AUTH_LEGACY_COOKIES=1` turns a browser's old picker cookie (`mps_uid` + `mps_uid_admin`) into a session on its next request (one per page load — concurrent requests share the conversion), so nobody is logged out on deploy day. **Off since 2026-10-27** (every active person had a password, last conversion 2026-10-13): removed from the host `.env` and `.env.production`. `AUTH_PICKER=1` re-enables the name picker (`POST /auth/login {IDutilisateur}`) — emergency only, it is the hole passwords close.
- **Each company has its own users** (since 2026-09-30, table `utilisateur_app`, `lib/utilisateur-apps.ts`, migration `0004_utilisateur_app`): an account belongs to ETM, TRM or both (Nicolas both; Mickaël, `Visitage`, `Regleur` TRM only — the seed). It is a LOCK, three places: the web gate (`UserPickerGate app="etm"|"trm"` in each `main.tsx`, `apps` of `GET /auth/me` — a non-member gets « Accès non autorisé »), the permission stores (`lib/permission-store.ts` reads members' rows only: a non-member holds no right of that app, admin bypass aside), the notification stores (`subscribersOf` skips non-members). Leaving an app keeps the `permission` rows — re-joining restores them. Managed from Paramètres › Utilisateurs — **one screen for both apps** (ETM's `pages/SettingsUtilisateurs.tsx`, mounted by TRM through `@etm` with props `permissionsPath` / `NotificationsTab` / `extraTabs`): the list shows this app's members, the account panel's « Applications » switches join / leave, « + Nouveau » › Compte existant brings in an account of the other app. Rules (`refusApps`, 409 `apps_refusees`): at least one app per account (deactivate to shut out), an admin never removes themself. `useAppCode()` (set by the gate) tells shared auth components which app they sit in (« Voir comme » lists members only).
- **RH** has no lock of its own since 2026-10-27 (the code RH, then the password re-asked, are gone): console membership + the Écrans grant `screen_rh`.
- **Routes**: `routes/auth.ts` (config, login, poste, me, logout, mot-de-passe, users, voir-comme, sessions) and `routes/comptes.ts` (admin: list, create, patch — identifiant/email/actif/estAdmin —, password set/generate/remove, sessions, code-poste, connexions). **An account is never deleted**: deactivate it (`actif = false` refuses login and ends its sessions).
- **Web** (ETM, shared with TRM through `@etm` — TRM's `contexts/UserContext.tsx` and `components/auth/UserPickerGate.tsx` re-export ETM's): `contexts/UserContext.tsx`, `components/auth/` (`UserPickerGate` = the gate, `LoginScreen`, `ChangePasswordForm` + forced change, `VoirComme`, `UserMenuActions` → `useAccountMenu()` for both headers, `UserPicker` = transition fallback), `components/comptes/` (the Compte / Sessions panel and « + Nouveau » of Paramètres › Utilisateurs).
- **`PermissionsContext.isLoading` is bound to the user the permissions were loaded for** — right after a login the user is set one render before the refetch, and the Paramètres guard bounced the admin to `/`.

### Deploying the first time (runbook, 2026-09-30)

1. `apps/api/sql/mps-owner-setup.sql` as postgres on 10.10.20.6 (creates `mps_owner`, hands it every table, default privileges to `mps_api_prod` / `mps_api`) — rehearsed on `mps_rehearsal`.
2. API host `.env.production`: `MPS_PG_OWNER_URL` (mps_owner), `AUTH_COOKIE_DOMAIN=.intra.etsmalterre.com`, `AUTH_LEGACY_COOKIES=1`.
3. Stop `mps-api`; `mps-migrate.ts --write`; `comptes-import.ts` (dry run, then `--write`) — the import moves the JSON stores it replaces aside (`*.imported-<stamp>`).
4. Deploy the MPS API + ETM web, then TRM web (TRM's branch builds only once ETM's landed); start; smoke ETM, TRM, atelier phones, pointeuse, visitage.
5. `mots-de-passe.ts --identifiant vincent --mot-de-passe …` for the admin; the batch for the others; enrol the visitage PC; later `AUTH_LEGACY_COOKIES` off.

### After the deploy — guide Vincent through the password handout (Claude on master: follow this)

Decisions (2026-09-30): Vincent sets every password himself, carries them on a USB stick into each person's Dashlane, no forced change; Mickaël has no Dashlane (memorable passphrase) and **no email** (never Nicolas's); Pierrot's identifiant stays `pierre-emmanuel`. Enrolled devices must never need re-enrolling: atelier phones / pointeuse keep their device cookies, and the Visitage / réglage PCs became sessions of their station accounts through the legacy-cookie conversion on their first request after the deploy (they stay in while used at least once every 30 days).

Run everything on the API host (`10.10.20.3`, `~/mps_api/apps/api`, `NODE_ENV=production`) — the scripts read `.env.production`. Dry run first each time, `--write` only once Vincent has read it.

1. **Vincent's own password** — he chooses it: `npx tsx src/scripts/mots-de-passe.ts --identifiant vincent --mot-de-passe "<his choice>" --write`. He logs in at https://etm.intra.etsmalterre.com with it (his browser was converted, so he is already in — check « Changer mon mot de passe » appears in the profile menu), and TRM on the same session.
2. **The batch for the USB stick** — every active person without a password: `npx tsx src/scripts/mots-de-passe.ts --tous` (dry run lists who), then `--tous --fichier /tmp/etm-mdp.txt --write` and `scp` it to his PC (or he prefers Paramètres › Utilisateurs › Compte › « Réinitialiser » person by person — generated, shown once, copy button). **Exclude Mickaël** from the batch if Vincent wants a passphrase for him: set Mickaël first with `--identifiant mickael --mot-de-passe "<four words>"`, then run `--tous`. Delete `/tmp/etm-mdp.txt` on the server right after the copy, and remind him to wipe the USB file once the Dashlanes are filled.
3. **Setting a password ends that account's sessions** — each person has to log in once with the new password. Tell Vincent to do it at their PC with them (Dashlane fills it). Do the batch when it suits the factory, not all at 8:00.
4. **Station PCs**: Paramètres › Utilisateurs › Visitage / Atelier › **Appareils** lists every enrolled PC, phone and pointeuse. If a station PC was not used since the deploy: « Enrôler » › PC → name it → code → on that PC, login screen › « Poste d'atelier » → type the code (someone on site).

### Postes & appareils data fix (deploy of 2026-09-30 or later — run ONCE on the API server)
`cd /home/debian/mps_api && node --env-file=.env --import tsx src/scripts/postes-appareils-fix.ts` (dry run), then `--write`. Safe with the API running, changes no credential: #14 « Regleur » → « Atelier » (identifiant `atelier`), the Visitage PC's session « Reprise du choix de nom » → poste « PC visitage » with no expiry IN PLACE (same token; several candidates → `--ref <12 hex>` from the dry run), revokes the test enrolment « pointeuse vincent » (device 7 under #1). Idempotent. Rehearsed on `mps_dev` 2026-09-30.

### Comptes « Appareils » (deploy after feat/comptes-appareils — in THIS order)
1. Migration BEFORE the API restart (the API reads `session.app`): `node --env-file=.env --import tsx src/scripts/mps-migrate.ts --write` with the owner role (`MPS_PG_OWNER_URL`) → `0005_comptes_appareils`.
2. Restart the API, then `node --env-file=.env --import tsx src/scripts/comptes-appareils-fix.ts` (dry run: lists #14's devices, permission rows, apps), then `--write`: #14 → `appareils`, its `permission` rows (ETM + TRM) and `utilisateur_app` rows deleted. Same id → devices keep their cookies; no credential change; idempotent. Skips unless #14 is « Atelier » (run `postes-appareils-fix.ts` first).
3. Rebuild TRM's web too (it renders this screen through `@etm`; preflight does not flag it — the TRM repo did not change). Smoke: TRM › Utilisateurs › Atelier shows the Appareils tab alone; a shared phone still records on atelier.intra; the pointeuse still clocks.
5. **Closing the transition** once every person has logged in with a password (Paramètres › Utilisateurs: each account « Défini le … » + a recent « Dernière connexion »): remove `AUTH_LEGACY_COOKIES=1` from the API host `.env.production` and restart `mps-api`. Leave `AUTH_PICKER` unset (emergency fallback only).
6. Update `~/.claude/plans/user-management.md` (step 3 → done) and the memory `user-management-plan`.

## Permissions (per-user, PostgreSQL `permission` table)

Per-user action permissions managed from the admin-only **Settings → Utilisateurs** screen. **Default closed** — non-admins with no permission record cannot perform gated actions. **Effective admins (Vincent acting as himself, NOT impersonating)** bypass all checks automatically.

- **Storage**: PostgreSQL table `permission (idutilisateur, app 'etm'|'trm', cle)` through `lib/permission-store.ts` (whole table cached in memory, dropped on write and after 30 s). Was `data/permissions.json` / `permissions-trm.json` until 2026-09-30 (imported by `scripts/comptes-import.ts`).
- **Catalog**: `apps/api/src/lib/permission-keys.ts` exports `PERMISSION_KEYS = [{ key, label, description, category }]`. **Adding a new gated action requires 3 edits**: (1) append to `PERMISSION_KEYS`, (2) gate the API route via `userHasPermission(req.userId, isEffectiveAdmin(req), 'key')`, (3) hide the UI element via `useHasPermission('key')`.
- **Sub-permissions**: a catalog entry may carry `parent: '<key>'`. The admin UI renders it indented under the parent toggle, visible only while the parent is granted; toggling the parent ON grants every child, OFF removes them. Storage stays flat (children are ordinary keys) — API routes must check parent AND child. Reference: `edit_stock_fini` + `edit_stock_fini_{stockage,etat,affectation,notes}` gating the four drawer sections of Finis > Stock (`PATCH /stock/fini/:id` and `/stock/fini/batch` enforce per-field-group; the drawer/batch dialog only render inputs for granted sections).
- **Currently gated**: `create_stock_fil` only. The **`POST /api/stock/fil`** endpoint and the **"Nouveau" button** in `FournisseursStock.tsx` are both gated.
- **Lib helpers**: `apps/api/src/lib/permissions.ts` — `loadPermissions`, `getUserPermissions`, `setUserPermissions`, `userHasPermission(userId, isEffectiveAdmin, key)` (admin bypass inside), `getAllPermissions`.
- **Routes**: `apps/api/src/routes/permissions.ts` — `GET /me` (returns `{ isAdmin, isEffectiveAdmin, granted }`), `GET /keys` (catalog), `GET /users` (admin-only), `PUT /users/:id` (admin-only).
- **Frontend context**: `apps/web/src/contexts/PermissionsContext.tsx` — `usePermissions()` exposes `granted`, `isAdmin`, `isEffectiveAdmin`, `has(key)`, `refresh()`. `useHasPermission('key')` is the convenience hook for gated UI. **`has()` uses `isEffectiveAdmin` for bypass — admins who impersonate lose their bypass**, matching the "see as user X" UX.
- **Admin guard**: `requireAdmin` middleware checks `isEffectiveAdmin(req)` (NOT just `req.adminId !== undefined`). Sidebar `visibleSettings` filter and the `SettingsUtilisateurs` page guard both use `isEffectiveAdmin` from `usePermissions()` — when Vincent impersonates someone, the Settings menu vanishes and direct URL hits redirect to `/`.
- **adminOnly submenu flag**: `SubMenuItem.adminOnly?: boolean` in `apps/web/src/config/navigation.ts`. Sidebar filters them out when `!isEffectiveAdmin`. Settings menu hides entirely when no submenus remain.

## Screen access (which menus/screens exist for a user)

A **second axis**, stored in the same per-user array as the action keys but with different defaults. Catalog + key derivation: `apps/api/src/lib/screen-keys.ts` (API side, for validation + seeding) and `apps/web/src/config/navigation.ts` (web side, derived from `mainNavigation` itself so the UI can never drift). Admin surface: the **Écrans** tab of Paramètres › Utilisateurs.

- **Two directions on purpose** — "you grant menus; inside a menu you can remove screens":
  - **menu = grant, default closed**: `screen_<menu>` (`screen_sous_traitants`). No key, no menu.
  - **screen = hide, inside a granted menu**: `hide_<menu>_<screen>` (`hide_clients_facturation`). Absent = visible.
  - Rationale: a pure allow-list would make every newly shipped screen invisible to the whole company until an admin ticked it per user — a weekly chore in this project. Granting the menu covers its future screens; a genuinely confidential new screen gets its own action key instead (`view_rapport_finance` is the precedent).
  - Keys derive from the href (`slug` = `/`→`_`, `-`→`_`), so neither manifest needs hand-maintained key strings.
- **A menu with no visible screen left disappears entirely**, same rule the Paramètres menu already followed when its only entry was admin-only. So hiding all of a menu's screens ≡ revoking the menu.
- **Granting a menu clears its screens' hide keys.** Re-granting therefore never resurrects an exclusion set months earlier, and the stored file stays free of inert keys.
- ⚠️ **Hide keys MUST be read through `hasRaw()`, never `has()`.** `has()` returns true for *every* key when the viewer is an effective admin — reading a negative key through it hides the whole app from the admin. `PermissionsContext` exposes `hasRaw` (raw set membership, no bypass) for exactly this, `GET /permissions/me` never reports hide keys for an effective admin, and `navigation.test.ts` pins the behaviour.
- **Enforcement is UI-only, deliberately**: `visibleMainNavigation` / `visibleSubmenus` for every nav surface (sidebar, header tabs, mobile) plus a single route guard in **`AppShell`** (`useScreenGuard`) — the shell is the parent of every page, so one place beats 40 route wrappers. The guard also owns the **menu index redirect** (`/clients` → the first screen the user can actually open; the router's static `<Navigate>` can't know), renders a spinner while `/permissions/me` is in flight (redirecting then would bounce everyone to `/` on a cold load), and never gates `/`, the other dashboards, or `/settings`.
- **It is a curtain, not a lock**: endpoints are shared across screens (client lookups, `/stock/ecru/suivi` feeding a dashboard widget…), so gating them per screen would break unrelated features. Confidential data stays gated by its own action key, server-side (`view_rapport_finance`, `dashboard_ca`, `dashboard_finance`, `dashboard_commandes_jour`). To make a screen genuinely unreadable, add such a key — `/api/rapports/*` and `/api/transferts/*` are the cheap candidates, being single-screen route families.
- **Grandfathering** (`apps/api/src/scripts/seed-screen-access.ts`, `--write` to persist): hands every existing user the menu keys they lack, so the day this ships nobody loses anything. Writes the `permission` table of the database `PG_CONNECTION_STRING` names — **run it on the API host for production**. Idempotent, and the intended way to hand a *newly added menu* to everyone at once. One row per person since the account merge.
- **Manifest guard**: `apps/api/src/scripts/check-screen-access.ts` diffs `screen-keys.ts` against `navigation.ts` (parsed textually — importing it would pull TSX icons into a node script). A menu/screen added to the nav but not here would be silently dropped by `PUT /permissions/users/:id`.
- **"Copier les droits de…"** (tab strip of the user detail) copies another user's whole key set — screens + actions — onto the selected user. This is the deliberate stand-in for roles/groups on a small team: nothing links the two accounts afterwards, so no shared object can drift. It also carries the onboarding load that default-closed creates, since users arrive from the WinDev `utilisateur` table with no menus.
- Unit tests: `apps/web/src/config/navigation.test.ts` (11 cases — default closed, grant/hide interaction, empty-menu collapse, admin bypass, the `view_rapport_finance` gate, index redirect).
- ⚠️ **Écrans decide what a user SEES, permissions what they can DO in what they see** (Vincent, 2026-09-25). A new screen is added to the Écrans manifests (nav + `screen-keys*.ts`) and gets **no action key** by default; a key only earns its place when several users see the same screen with different rights (or for data confidential across screens — `view_rapport_finance`). Counter-example that prompted the rule: Paramètres › Outils shipped behind an `import_compta_sage` key just so Isabelle could see it; removed the same day.
- **Paramètres is a menu of the axis** (`screen_settings`, screen `hide_settings_outils`) although the sidebar renders it apart (`settingsItem`; the web iterates `screenAccessMenus()` = `mainNavigation` + `settingsItem`). Utilisateurs stays `adminOnly` and is left out of the Écrans tree. `seed: false` on the manifest entry: the grandfathering scripts never hand Paramètres out, and the Écrans tab's « Tout » does not tick it — granted person by person. **Outils is where the curtain is also the lock**: `routes/import-sage.ts` checks `userCanOpenScreen` / `trmUserCanOpenScreen` (menu grant + no hide, admin bypass) — the same exception shape as TRM Pointage's `trmUserHasMenu`.
- **TRM has the same axis over its own tree and its own store.** Manifest `lib/screen-keys-trm.ts` (`TRM_SCREEN_MENUS`, `trmMenuAccessKey`/`trmScreenHideKey`/`isTrmScreenAccessKey`) mirrors the sibling repo's `TRM/apps/web/src/config/navigation.ts`; keys land in `data/permissions-trm.json` via `/api/permissions-trm` (catalog also exposed at `GET /permissions-trm/screens`). Guard `check-screen-access-trm.ts` (`--nav <abs path>` to diff against a TRM worktree instead of the `../TRM` sibling), grandfathering `seed-screen-access-trm.ts --write` (**run on the server**, same reasons). Some key strings coincide with ETM's (`screen_clients`, `hide_clients_facturation`) — harmless, the two stores never meet, and each `PUT` filters against its own catalog. The TRM web mirrors the whole enforcement path (`navigation.ts` helpers, `useSubmenuFilter.ts`, `AppShell` guard, its own `navigation.test.ts`).

## Expe — a third app, with its own rights (2026-11-23)

`utilisateur_app.app` and `permission.app` take `expe` since migration `0084_app_expe`:
the shipping and transfer tracking app (`expe.intra.etsmalterre.com`, repo `expe`, a client
of this API like TRM). Decision Vincent 2026-11-23: **an app of its own, not a membership
like the console**, with its members, its Écrans and its Permissions, managed in the
Console Administration › Utilisateurs › EXPE. Seeded for the admins and Laetitia.

- **Types**: API `PermissionApp` = `etm | trm | expe`, `Societe` = `etm | trm`
  (`lib/utilisateur-apps.ts`: Expe is an app but no company). Web `AppCode` = the same three,
  `Societe` and `estSociete()` for what only a company has (`contexts/UserContext.tsx`).
- **No poste, no device**: a session's app stays a company (`session_app_check` untouched),
  `refusAppsDuType` refuses a poste in Expe, its login screen offers no enrolment
  (`UserPickerGate`: `postes` for a company only), « + Nouveau » in the EXPE tab creates
  people only. An Expe-only person is allowed (Expe counts as an app, the console does not).
- **Who enters**: the web gate (`UserPickerGate app="expe"`, in repo `expe`) and the API
  (`lib/expe-acces.ts` `exigerExpe`: 401 without a session, 404 for a non-member). Mounted on
  `/api/tickets-expe` and on the whole `/api/expe` mount (`routes/expe.ts`, `index.ts`): a
  route added to that router is gated without anything more.
- **Rights**: catalog `lib/permission-keys-expe.ts` (today the two Agents IA keys), screens
  `lib/screen-keys-expe.ts` (a menu per task, with tabs when it has some; « Transporteurs »
  is a menu of its own since 2026-12-08, `screen_transporteurs`, after « Transports »: the
  « Paramètres » menu of 2026-11-30 and its keys are gone, nobody held them; « Sous-traitants »
  since 2026-12-09, `screen_sous_traitants` + key `edit_sous_traitants`; the home
  is not listed, every member opens it: add a row per screen, mirrored by hand from
  `expe/apps/web/src/ecrans.ts`, the console reads the manifest),
  store `lib/permissions-expe.ts`, routes `/api/permissions-expe` (mirror of `-trm`). Expe's
  bundle reads `/permissions-expe/me` (`PermissionsProvider path`).
- **Agents IA and Automates**: a third scope `AGENTS_IA_EXPE` (`lib/agents/app-scope.ts`),
  mounts `/api/agents-ia-expe` and `/api/automates-expe` behind the console's gate.
  `app: 'expe'` on a catalog entry puts it in the console's EXPE tab. First one (2026-12-09):
  the automate « Notifications À faire partir » (below).
- **Windows notifications (Web Push, Vincent 2026-12-09)**: a brick of the API for every app,
  Expe its first client. `lib/web-push.ts` (npm `web-push`, VAPID): table `push_abonnement`
  (migration `0109_web_push`, one browser a person opted in, per app, with the kinds switched
  on there, `types`; whoever switches a kind on in a browser last receives it; a browser with
  no kind left is deleted; an endpoint answered 404 / 410 is deleted at the send) and
  `push_notifie` (the dated fact « this subject was notified », one row per subject, never two
  notifications). Routes: one factory `routes/push.ts` mounted by each app behind its gate
  with its catalog of kinds (`types(req)`, the person's rights decide; Expe: `/api/expe/push`,
  one kind `a_faire_partir`: state, the kinds on, test), plus Expe's `POST /api/expe/push/veiller`
  (runs the automate now: admin, or anyone outside production, since a dev API has no tick).
  **The dialog is shared** (web `components/push/DialogueNotifications.tsx`, client
  `lib/push.ts`, Vincent 2026-12-09: « très très simple », to reuse in every app): one card per
  kind with its switch (mps_designer §35), the limits in the title's tooltip, « Tester ».
  An app gives it its mount (`base`) and, for dev, its push worker; the app's own service
  worker shows the payload `{ titre, corps, tag?, url?, icone? }` (Expe: `public/push-sw.js`).
  **The automate `notif-a-faire-partir`** (`lib/automates/notif-a-faire-partir`, every
  minute on the agents' tick, so production only; `actif` from its first state): what is new
  in `listerAFairePartir` becomes a notification; the first run records the stock silently
  (`amorce:a-faire-partir`); the documents of one destinataire notified the same day and
  still waiting make one notification whose tag the next replaces (« 3 nouveaux avis pour
  Gant Maille »), one tag per tab; recipients = the opted-in browsers of the members of Expe
  who may open the tab (`screen_a_faire_partir`, its tab not hidden; an admin always), no key
  of its own. A document arriving with nobody to receive it is recorded as not sent. No red
  nor amber anywhere: an arrival is no action due.
  **Keys, a deploy requirement**: `WEB_PUSH_PUBLIC_KEY` and `WEB_PUSH_PRIVATE_KEY`
  (`npx web-push generate-vapid-keys`, once), optional `WEB_PUSH_SUBJECT` (a `mailto:` or
  `https:` URL, default `https://www.etsmalterre.com`), in the host `.env` AND
  `.env.production` (deploy-api refuses when they differ), never committed. Without them the
  routes say « non configuré » and the automate records arrivals without sending. Changing
  the keys strands every subscription (each person opts in again). Each dev or worktree API
  generates its own keys in its `.env.development`.
- **Tickets**: `/api/tickets-expe`, product `expe` of the LIVA tracker
  (`ISSUE_TRACKER_PRODUCT_SLUG_EXPE=expe`, in the host `.env` and `.env.production`).

## Console Administration — the third membership (2026-10-27)

`utilisateur_app.app` takes `etm`, `trm` and, since migration `0038_console_admin`,
`admin`: the gate of `admin.intra.etsmalterre.com` (repo `admin-malterre`). Seeded for Vincent and
Isabelle (plus any `est_admin`). It carries **no permission store** (`PermissionApp` is
`etm | trm | expe`; `AppCode` in `lib/utilisateur-apps.ts` is the membership): inside the console
each section keeps its app's rights.

- **Who enters**: the web gate (`UserPickerGate app="admin"`, no poste enrolment there) and
  the API (`lib/console-acces.ts` `exigerConsole`): `/agents-ia[-trm]` (except
  `/:slug/points/*`, which the ERP dashboard's Notifications widget calls),
  `/automates[-trm]`, `/rh`, `/outils[-trm]/import-sage`. Non-member = 404, no session = 401.
  Membership unknown (0004 missing) = the admin only.
- **Rules** (`lib/types-compte.ts refusAppsDuType`): `admin` alone is not enough (a person
  belongs to a company), a `poste` never enters, an `appareils` account holds nothing.
- **Inside** (Vincent 2026-12-09, `lib/console-droits.ts`, migration `0110_console_droits`):
  the console has **its own store** (`permission.app = 'admin'`), on the ERPs' two-axis
  model over the console's own menus: a **menu** of its sidebar is a grant
  (`screen_console_agents`, with its sidebar icon in the Écrans tree), each **entity** it
  exists for a hide inside it (`hide_console_agents_expe`); RH's four screens are each
  company's Employés and Entretiens (`hide_console_rh_trm_entretiens`). Unlike an ERP's screen keys they are a **security
  boundary**: `exigerConsole(sauf, [entity, ...sections])` on every console router, and RH
  per company (`lib/rh-acces.ts`: the router needs one RH screen, a fiche and its subtree
  Employés of its company, its Entretiens tab and every campaign Entretiens of theirs).
  Drawn in the console's Utilisateurs › Écrans, sub-tab « Console Administration »
  (`/permissions-admin`, no action key, so absent from Permissions). The effective admin
  passes; Utilisateurs is theirs alone, with no key. Writes stay each company's action
  keys, the TRM sections reading TRM's store (`PermissionsProvider path="/permissions-trm"`).
  History: until then membership opened every section and RH was ETM's `screen_rh`
  (a `console: true` menu of `screen-keys.ts`) for both companies, Entretiens without a
  key; the migration kept every member's access as it was.
- **The console's permissions: the tabs of a fiche** (Vincent 2026-12-10, Laetitia
  without the Suivi nor the Entretiens of a fiche: « c'est plutôt des permissions de RH »,
  not screens, so NOT in the Écrans tree): GRANTS `view_rh_<etm|trm>_<onglet>` (Suivi,
  Arrêts de travail, Entretiens, Contrat, Documents; Identité is the fiche), catalog
  `CONSOLE_PERMISSION_KEYS` served by `GET /permissions-admin/keys`, one category per
  company's Employés, shown in Utilisateurs › Permissions › « Console Administration »
  (the console no longer passes `ecransSeulement`). Migration `0121_console_onglets_rh`
  gave them to every holder of `screen_console_rh`; someone given RH later gets the tabs
  ticked one by one. A tab opens with Employés of its company AND its key; the Entretiens
  tab also needs RH › Entretiens (`ouvreOnglet`). A security boundary too
  (`lib/rh-acces.ts`): `/employes/:id/evenements*` = Suivi, `/arrets*` = Arrêts,
  `/entretiens*` = Entretiens answer 404 without it (`ongletDuChemin`); the documents are
  decided per document (`documentVisible`: a contract by Contrat, anything else by
  Documents, an arrêt's avis by Documents OR Arrêts), the list filtered, a write refused
  by the tab it is loaded from (`ongletDepot`). `/rh/acces` returns
  `ecrans.<société>.onglets`; `RhEmployes` filters both tab rows and falls back on the
  first tab open.
- **Utilisateurs, one screen for every app** (Vincent 2026-12-09, `/utilisateurs`, no
  entity): `SettingsUtilisateurs` with `droitsParApp`, the list holding every account once,
  Écrans and Permissions showing one of the person's apps (sub-tabs), the console's own
  among them. Each Écrans tree comes from `GET /permissions[-trm|-expe|-admin]/screens`
  (the console cannot import TRM's navigation): the API manifests must therefore list
  every ERP screen (`check-screen-access[-trm].ts`).
- The ERPs' profile menu shows « Administration » to members (`useAccountMenu`).

## Dev login — « dev · Se connecter comme Vincent » (2026-09-30)

On a developer's machine the login screen offers a one-click session as `vincent` (so a Claude
session can drive the browser without ever typing a password). `POST /api/auth/dev-login`,
gate in `apps/api/src/lib/dev-login.ts` (tested): NODE_ENV not `production` **and** the database
is not `mps` **and** the request's socket is loopback (never a forwarded header). `/auth/config`
returns `devLogin`, and the button is also behind `import.meta.env.DEV`, so it is absent from
production bundles. Journaled in `connexion` with `motif = 'dev'`. A TRM worktree sees it through
`@etm` — repoint `ETM_WEB_SRC` to a paired NG worktree until it lands on ETM master.
