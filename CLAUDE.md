# ETM

## Project Overview

ETM is the next-generation ERP system for **ETS Malterre**, a French textile/knitting manufacturing company (bonnetterie/tricotage). This project migrates the legacy WinDev/HFSQL application to a modern web-based solution.

> **Note**: this project was called `MPS_NG` during the early migration period. It was renamed to **ETM** (the company's short code — `IDsociete` 1 = ETM, sister of **TRM** = 2) on 2026-07-30: repo, folder, and docs. One thing deliberately kept the old name because it is deployed infrastructure, not the project identity: the workspace package scope `@mps/*`. The production hostname was renamed on 2026-09-10 to `etm.intra.etsmalterre.com` (TRM `trm.intra.etsmalterre.com`, atelier PWA `atelier.intra.etsmalterre.com`, TRS tablet `trs.intra.etsmalterre.com`; HTTPS terminated by Caddy in front of nginx).

- **Company**: ETS Malterre — https://etsmalterre.fr
- **Industry**: Textile manufacturing (bonnetterie/tricotage — knitting)
- **Owner**: Vincent Malterre
- **Legacy system**: `C:\Mes Projets\MPS\` — WinDev (PCSoft) + HFSQL, French UI, 204 tables, 318 windows

## MPS — the platform, and why the API is not "ETM's"

**MPS = Malterre Productive System**: the shared platform every Malterre app runs on — the HFSQL `MPS` database and the **MPS API** (`mps-api.service`, `/home/debian/mps_api` on `10.10.20.3` — NOT the HFSQL box `10.10.20.2`, package `@mps/api`, `/api/health` answers `"app": "MPS API"`). Write "the MPS API", never "the ETM API" — that one word did real damage (see the ⚠️ in `etm_deploy` §Deploy ownership and TRM's `trm_deploy` §Scope).

- **ETM and TRM are two *clients* of the platform, not owner and guest.** ETM is `IDsociete` 1, TRM is 2, and the MPS API serves both from the same tables.
- **Other clients**: the atelier phones (`TRM/apps/atelier`, `/api/atelier`, Tâches d'atelier included), the TRS collector (`/api/recorder`, the only writer of `evenement_machine`), the TRS wall tablet (`TRM/apps/trs`), the Tirelle lab tablet (`apps/tirelle` HERE, `/api/tirelle`; ⚠️ opening a reprise starts a new PASS: both controls are emptied, the earlier pass is kept in `reprise.lot_avant` and shown read-only, `lib/reprises.ts`), Expe, the Console Administration, the public website and its two portals (espace client, espace partenaire). What each one may read and write: **`claude_doc/mps_platform.md`** — load it before touching a route one of them calls.
- ⚠️ **The website is a PUBLIC client** (`/api/site`, `routes/webservice-site.ts`, published by Caddy as `alpha.etsmalterre.com`): never mount an ERP router under that prefix. `claude_doc/webservice_legacy.md` §7–7b.
- ⚠️ **Sage 50 is read, never written** (`apps/sage-lecteur`, a tray program on the PC where Sage runs → `/api/sage`, key `SAGE_TOKEN` → `sage_dossier` / `sage_ecriture`): Ets Malterre and Tricotage Malterre only, replaced whole at each change. It collects in front of the person (a panel), once a day the changed entries, once a week the whole re-read and the PDFs: ⚠️ a lettering does not change its movement's date, so it reaches ETM at the whole re-read only (2026-12-29). Never put a Sage folder in read-only mode, never name a writing slot of its COM table. Its PDFs (`sage_document` / `sage_fichier`) come by pressing the buttons of Sage's screen, allow-list only: never « Supprimer mes fichiers ». `apps/sage-lecteur/README.md`.
- ⚠️ **Espace client / espace partenaire access is decided in ETM, never by the portal** (PostgreSQL `espace_client`, never inside `mps`); `espace/*` answers only through `api-sites.intra…`, and a new `espace/*` path also needs the factory Caddy allowlist (403 otherwise). Each `lib/espace-*.ts` opens with its « never add » list (what the customer / partner must never see): keep it. A partner's writes go through Tricobot's « the dyer said so » path, never a path of their own.
- ⚠️ **`apps/api` lives in this repo for historical reasons — a file location, not ownership.** A change needed by a TRM screen is a **normal change to this repo**, landed through an NG worktree. Deploying the MPS API from `/etm_deploy` deploys it **for every client at once** — smoke-check more than the app you are standing in. Whoever ships an app is responsible for the platform half it needs; "that's the other repo's job" is never the answer.
- ⚠️ **The API runs scheduled jobs in-process — one engine, `lib/agents/scheduler.ts`**, active only when `NODE_ENV=production` (a dev or worktree API never mails real people). Every scheduled job is an agent, an automate or a tâche planifiée on it (`lib/automates/catalog.ts`, `nature`), never its own timer.
- **Expe** (repo `expe`): shipping and transfer tracking, a third app with its own members and rights (`utilisateur_app` / `permission` take `expe`), routes `routes/expe*.ts` behind `exigerExpe()`. ⚠️ The carrier reads `adresse.consigne_livraison`, never `adresse.commentaire`. ⚠️ Web Push needs `WEB_PUSH_PUBLIC_KEY` / `WEB_PUSH_PRIVATE_KEY` in the host env. ⚠️ A carrier's invoice mailed to contact@ reaches Expe's agent « Transport » (slug `factures-transport`) through the Triage only (`factures-transport/recevoir.ts`, same `deposer` as « Ajouter une facture »): never a mailbox read of its own. ⚠️ A shipment's tracking link and the number a customer reads are ONE rule, `lib/expe-lien-suivi.ts`, read by Expe and the espace client (2026-12-14).
- **Console Administration** (repo `admin-malterre`): Utilisateurs, Agents IA, Automates, RH, Comptabilité (Factures reçues), Outils, Inventaire, Charge opérationnelle, Usine (the factory's closures, ONE calendar read through `lib/fermetures-usine.ts`, never a second list; `screen_notes.md` § 14). Its screens that stay HERE in apps/web are imported through `@etm`: a change to them ships with BOTH `--app etm` and `--app admin`. ⚠️ Gate = membership `admin` in `utilisateur_app`, checked by the web AND the API (`exigerConsole`, 404). ⚠️ Inside, the console's OWN rights (`lib/console-droits.ts`, `permission.app = 'admin'`, 2026-12-09): a menu of its sidebar granted, the entities hidden in it; a security boundary, so a new console router passes its `[entity, ...sections]` to `exigerConsole`. Its PERMISSIONS (2026-12-10) are the tabs of an RH › Employés fiche, per company (`view_rh_<etm|trm>_<onglet>`, `ouvreOnglet`): a tab is a permission, never a screen of the Écrans tree; its routes answer 404 without it (`lib/rh-acces.ts`).
- ⚠️ **`mail_flux` (Charge opérationnelle) keeps a mail's subject and correspondent for ONE year, NEVER its body, a snippet nor an attachment**: never add a column without Vincent's word. An automatic sender passes `expediteur: 'application' | 'tricobot'` to `sendMail()`.
- **If the platform outgrows this**, extract `apps/api` into its own `MPS` repo with its own deploy. Not done — revisit when a third client ships.

## Branding

| Color | Hex | Usage |
|-------|-----|-------|
| **Primary Blue** | #143D6B | Sidebar, navigation, headers |
| **Vivid Gold** | #F2B80A | CTAs, highlights, active states |
| **Accent Blue** | #3B7DC9 | Links, alternative accent |

Full design system in `.claude/skills/mps_designer/SKILL.md`.

## Project Phases

- **Phase 1 — UI Shell**: complete.
- **Phase 2 — Database**: web app connects directly to HFSQL via ODBC; WinDev stays on HFSQL during the adaptation period — both share live data. **HFSQL → PostgreSQL migration restarted 2026-09-22** (switch in the MPS API, PG names lowercase/unaccented, HFSQL source of truth until cutover): plan, tools, review and cutover live in the sibling repo **`../windev_migration`** (`docs/plan.md`); only the API-side pieces stay here (`src/scripts/legacy-activity-report.ts`, future `pg-fix-*.ts` repairs and the `DB_BACKEND` switch).
- **Phase 3 — Features**: match legacy WinDev functionality screen by screen.

## Tech Stack

| Layer | Technology |
|-------|------------|
| Frontend | React 18 + TypeScript 5.7, Vite 6, Tailwind CSS 3.4 |
| UI | Radix primitives (shadcn-style), Lucide icons |
| State | TanStack React Query 5 |
| Monorepo | pnpm + Turborepo, Vitest |
| API | Express |
| Database | HFSQL Client/Server via `odbc` npm package |
| Auth | **Password login over server-side sessions** (since 2026-09-30): one `utilisateur` row per person (`identifiant` or email + scrypt password, set by an admin — no « oublié »), station PCs enrolled by a one-time code (`type_compte = 'poste'`; every PC / phone / pointeuse of an account in its « Appareils » tab), atelier phones / pointeuses under an `appareils` account — no login, no app, no right, since a device acts as its account on every route (`lib/types-compte.ts`), table `session` (cookie = token, DB = sha256), « Voir comme » for admins, login slow-down never a lock. One login for ETM + TRM (`AUTH_COOKIE_DOMAIN`). Atelier phones / pointeuse keep their own revocable device cookies (`lib/appareils-atelier.ts`, `req.appareil`). Details + deploy runbook: `claude_doc/auth_permissions.md` |
| PDF | `@react-pdf/renderer` (server-side, Lato fonts bundled) |
| Excel | `xlsx` (SheetJS) — **client-side**, lazy `await import('xlsx')` so it's a separate chunk; API returns JSON, browser builds the `.xlsx` |
| Email | Gmail API via `googleapis` + domain-wide delegation |
| Tickets | LIVA issue tracker via server-side proxy `apps/api/src/routes/tickets.ts` (one router factory mounted twice: `/api/tickets/*` = `etm-erp`, `/api/tickets-trm/*` = `trm-erp`), widget `apps/web/src/components/tickets/`, **feature version 1.4.0** (spec + upgrade path: `issue_tracker_integration` skill). Every read is pinned to `product_slug` (the key is company-scoped), `resolu` counts as **open**, an account without a mapped email still reports under a synthetic identity, and the reporter answers the team in the ticket's conversation (`POST /:id/messages`; the tracker resumes a waiting ticket by itself). Full rules: `claude_doc/screen_notes.md` § Tickets |

## Project Structure

Full file/directory tree with per-file annotations: **`claude_doc/project_structure.md`** (load when navigating the codebase layout).

## Navigation Structure

Mirrors the legacy WinDev main menu (top → bottom). **Per-screen rules, ticket post-mortems and data facts live in `claude_doc/screen_notes.md`** (one section per menu, same numbering) and, for the dashboard, in **`claude_doc/dashboard_widgets.md`**. Load the matching section before touching a screen; add new per-screen notes there, not here.

1. **Tableau de bord** (`/`) — per-user, permission-gated widgets (`dashboard_*` keys), several dashboards per user, scoped per app; a widget = one entry in `components/dashboard/registry.tsx`. ⚠️ Finance widgets stay in the exploitation perimeter and `valorisation-stock.ts` is NOT dead code (it feeds the EBE). ⚠️ The header bell counts TASKS = red items only, each family read through its list's own `…Rouges()` rule, and **every successful write recounts them** (`apiFetch` → `surEcriture()`: never bypass `apiFetch` for a save). → `dashboard_widgets.md`, `screen_notes.md` § Centre de notifications.
2. **Prospects** — Demandes (`/prospects/demandes`, implemented) + devis prospect (LIVA #1112: shared Clients › Devis editor, `IDprospect > 0`, two default-closed permission keys).
3. **Clients** — Commandes, Devis, Facturation, Gestion. → `screen_notes.md` § 3, dates in `doctrine_delais.md`.
   - Two ledgers on `client` (`clients.ts` ETM / `clients-trm.ts` TRM, shared `lib/clients-common.ts`): a router must never NAME a column the other fiche owns.
   - ⚠️ An ETM order is born « En préparation » and validated once, one way (`lib/preparation-commande.ts`); **ONE date per line, « Prête le » = `date_livraison`**, frozen as the engagement at the validation; moving it is a report (motif + imputable, `lib/report-ligne-client.ts`).
   - ⚠️ A line's status is computed (`lib/statut-ligne-client.ts`), never the free `commentaire`; `SEUIL_EXPEDIE` (90 %) is shared with the espace client.
   - ⚠️ **A client line reserves MATTER, never a transformation order** (yarn on order, a yarn lot, écru, fini); one drawer tab per form of matter; an order from the line takes ONLY matter reserved to it (`lib/reservation-fil.ts`, `lib/parts-tricotage.ts`, `lib/besoin-stades.ts`).
   - ⚠️ A knitting order goes out with ALL its yarn or not at all (`lib/lancement-tricotage.ts`); a dyer is never asked under 7 working days (`URGENCE_ENNOBLISSEUR_MIN_J`).
   - ⚠️ An order is closed only through `PUT /commandes-client/:id/etat`, refused while pieces in stock are still reserved to it (`lib/cloture-commande-client.ts`).
   - CGV, TVA legal mentions and facturation douanière: ETM only, never on TRM renders.
4. **Sous-traitants** — Ennoblissement + Tricotage (one screen `SousTraitantsCommandes`, `famille` prop), Factures, Gestion. → `screen_notes.md` § 4, `sous_traitants_status_model.md`, `doctrine_delais.md`.
   - ⚠️ Statuses are computed (`lib/sst-tricotage.ts`, `lib/cycle-ennoblissement.ts`), never the legacy `sstatut`.
   - ⚠️ **The day of a délai is the partner's, whole**: red / « délai dépassé » from the working day AFTER it (`delaiEchu()`, `lib/relance-retard-sst.ts`, dyer, knitter, yarn; 9177, 2026-12-11).
   - ⚠️ **A given délai is the sous-traitant's engagement**: frozen in `date_delai`, a later one is a report (motif + imputable), an earlier one an announcement only (`refusAvanceDelai()` on every writer). Tricotage Malterre gives its délai itself; a knitting order names no date.
   - ⚠️ **A relance is a mail sent from the order's ONE header « @ » button** (`MailMenuButton`): sending IS the relance. « Passer en urgence » is the one way to ask a date (`lib/urgence-sst.ts`, yarn twin `lib/urgence-fil.ts`); the siren `components/sst/UrgenceIcon.tsx` is the urgency's only icon. The daily Point is gone; the grouped relance replaced it (`lib/relance-groupee-sst.ts`).
   - ⚠️ A roll is received by ONE function, `recevoirPieceFini`: never a second INSERT into `stock_fini` for a réception.
5. **Transferts** — Rouleaux + Fils (`TransfertsScreen.tsx`, `routes/transferts.ts`). → `screen_notes.md` § 5. ⚠️ The movement is immediate (`est_valide` gates nothing); only `IDsociete = 1` rolls; Rouleaux reads each bon's state in Expe and never acts on it.
6. **Fils** (`/fils/*`) — Références, Stock, Commandes, Gestion, Matières premières, Prévisions. → `screen_notes.md` § 6. ⚠️ ETM lists only its own yarn + the lots « géré par ETM », always through `filEtmSql()`. ⚠️ A yarn's base price = retained offer + 5 % frais de gestion (`lib/fil-frais-gestion.ts`), never on a client document. A yarn order line's date is the supplier's engagement (`lib/report-delai-fil.ts`); the order's cycle is computed (`lib/cycle-commande-fil.ts`).
7. **Tombé Métier** — Références (shared with TRM through `@etm`: per-app props, never a fork), Échantillons, Stock (magasin 0 = the factory, shown « Malterre »). → `screen_notes.md` § 7.
   - ⚠️ **Freinte de tricotage replaces the retired `ref_ecru.rendement`** (`lib/freinte-tricotage.ts`): yarn need = écru ÷ (1 − freinte), + 5 % on what a client line reserves (`besoinFil()`); a tombé de métier is sold in kg (exception: « Vente au mètre », #1355).
   - ⚠️ « hors réf » has ONE rule, `lib/hors-ref-trm.ts`, internal only. A sample at its industrial trial is a provisional `ref_ecru` (#1370): never type an « ech NN » reference by hand.
8. **Finis** — Références, Stock, Stock potentiel, Études coloris, Tarifs. → `screen_notes.md` § 8. ⚠️ Every Références write is gated by its keys (`lib/ref-fini-droits.ts`); names are unique accent-insensitively, compared in JS, never a tombé de métier's name (`lib/ref-fini-reference.ts`). Tarifs = ONE engine, `assembleTarifFini`. An étude coloris is chased from its own screen only.
9. **Divers** — Références, Stock (`stock_divers` is SPARSE, `POST` is an upsert). → `screen_notes.md` § 9. ⚠️ Nothing leaves without stock: every writer of `ref_divers_expedie` asks `refusStockDivers()` before its first write.
10. **Qualité** — Suivi lots, Dossiers, Actions, Analyse. → `screen_notes.md` § 10. ⚠️ A NULL measure = not measured, 0 is a measure (vrillage, stabilités: never `COALESCE(…, 0)`). ⚠️ Suivi lots owns the lot's cycle: step + blockers are ONE rule (`etapeLot` / `prealablesValidation` in `lib/cycle-ennoblissement.ts`); controls are asked per ref_fini and per measure (`lib/controles-lot.ts`; the lot's « laize » is the hors tout, the laize utile #1448 is its own measure, off by default); the coloris is compared to the BIB (the client-validated square of the étude coloris, `bibs()` in `lib/coloris-lot.ts`), on every lot of a dyed fini, the first too: never a « rond 0 » lot (2026-12-10); every e-mail of a lot leaves from ONE header « @ » button; the Journal reads facts where they live (`noterLot` / `noterCommandeSst`), never `journal_activite`. ⚠️ A client's relance day is chosen ONCE, at the send of the soumission / « Relancer le client » (`relance_prevue`, +5 proposed, ≤ 10 working days), never editable afterwards; the client's whole wait is given back to the dyer (`sous_traitants_status_model.md`).
11. **Rapports** — Commandes clients / sst / fils, Factures (one handler mounted on `/rapports` and `/rapports-trm`), Finance (`view_rapport_finance`; a compte opens as a full page, never a side panel; ⚠️ its Sage entries are only READ, `lib/finance-ecritures.ts`, and have no lasting id). ⚠️ Commandes clients shows each line's status through `etatsAffichesLignes()` (`routes/commandes-client.ts`), the Clients › Commandes rule, never a copy (#1446) → `screen_notes.md` § 11.
12. **Réseau** — Entreprises.
13. **Agents IA / Automates** (Console Administration: `/agents/etm|trm`, `/automates/etm|trm`; engine `lib/agents/`, `lib/automates/`). → `screen_notes.md` § 13, doctrine `agents_autonomie.md`.
   - ⚠️ **Agents IA watches agents, it never scores them**: an agent is scored where the work is done (Triage, corrected in Exécutions, is the one exception). Users only ever see « Tricobot »; every score is binary. The model reads, the code checks.
   - ⚠️ Polls and the scheduler run in production only; `data/agents/` JSON files are written by a script only with the API stopped; an archived mail is a handled one.
   - ⚠️ **A BL's mail archives itself, and Tricobot's words on a mail are the API's** (2026-12-15, `flux-ennoblisseur/archivage-mail.ts`, `presence-mail.ts`): archived when its last point is settled in ETM, only a mail the Triage calls a BL and nothing else; never a « Compris » in Gmail. → `agents_autonomie.md` § 7.
   - Agents: Flux Ennoblisseur (BL), Superviseur, Factures, Triage, Achats (skill Divers), Planning atelier (TRM, started from its screen only); automates and tâches planifiées on the same engine; each app has its own menu (`app: 'trm'`). Gmail extension: `apps/gmail-extension` (a chip only where an agent handled the mail; ⚠️ a mail carries a « Tricobot/… » label only when an agent REALLY handled it, set by that agent; the Triage sets none, 2026-12-21, `libelles-tricobot.ts`).
   - ⚠️ **Tricobot's conversation** (header, right `tricobot_conversation`, 2026-12-22, `lib/tricobot-conversation/`): reads ETM ONLY through the GET whitelist `catalogue.ts` (loopback with the person's own cookie, each entry's screen/permission checked), and only the mailboxes ticked for the person in Utilisateurs (`tricobot_boite`; « Voir comme » = both accounts' ticks); never a write in ETM. Its one write is a mail DRAFT in a ticked mailbox (`brouillons.ts`, signed by who asks; ⚠️ never a send, and outside production never in Gmail). Documents, attachments and dictation are never stored; its journal never keeps an answer built from a mail or a document, but the person's own history does (`historique.ts`, Vincent 2026-12-22: theirs only, nothing in « Voir comme », erased after a year). ⚠️ A mail's Excel / Word attachment is read in the isolated worker of `convertir.ts` only.
   - ⚠️ **Achats › Divers** (slug `suivi-achats`, `lib/agents/achats/`, Isabelle's mailbox, 2026-12-14): it reads ONLY the mails its mailbox's Triage hands it as they are sorted « Achat » (2026-12-14: no poll, no fallback; the Triage must be in service on a prompt that describes the category, else `achats/relais.ts` says `bloque`, red in the console); in supervisé nothing enters ETM before the person's « Oui » on the mail in Gmail; what it read is the mailbox's readers' only; its runs are never « à vérifier ». → `agents_autonomie.md` § 10.
   - ⚠️ **One Triage per mailbox, in the folder « Triage »** (2026-12-11, `triage/constantes.ts` `TRIAGES`; a folder is no agent, `DOSSIERS`): contact@ keeps slug `triage`; isabelle@ (`triage-isabelle`); each mailbox hands mails to its own agents only (`cibles`: contact@ → BL, Factures, Transport; isabelle@ → Achats), isabelle@'s content and correction are Isabelle's and Vincent's (`triage/acces.ts`). → `screen_notes.md` § 13.
   - ⚠️ **A Triage's mails before `startedAt` = a pilot's reprise** (`triage/reprise.ts`, `POST …/reprise`, 2026-12-11): runs inside the API (never a script: one writer for `data/agents/`), sorting only, never a hand-off, source `reprise` out of the score (`horsScore()`).
14. **Paramètres** (Console Administration: `/utilisateurs/etm|trm`, `/outils/etm|trm`). → `screen_notes.md` § 14, `auth_permissions.md`. ⚠️ Each company has its own users (`utilisateur_app`). ⚠️ TRM has its own permission catalog: gate TRM routes with `trmUserHasPermission`, a shared helper takes an explicit `PermissionScope` with no default (guard `check-permission-keys-trm.ts`). ⚠️ **Écrans = what a user SEES, permissions = what they can DO**: a new screen goes in the Écrans manifests with NO action key; a write route still checks the screen grant (`userCanOpenScreen` / `trmUserCanOpenScreen`).
15. **RH** (Console Administration, Employés + Entretiens, PG `rh`). → `screen_notes.md` § 15. ⚠️ The lock is the console's rights, per company and screen (`lib/rh-acces.ts`: a fiche and its subtree need Employés of its company, a campaign and a fiche's Entretiens tab Entretiens; `screen_rh` is gone, 2026-12-09). ⚠️ Employés › Suivi is append-only evidence (trigger + hash chain): never an edit/delete route. ⚠️ A signed interview is an event of the Suivi: without the Entretiens tab the Suivi gives its card only (`reserverEvenement`), and the Entretiens tab reads the scan by its own route (2026-12-14). Someone who left is archived (`date_depart`), never deleted; never a medical reason on an arrêt; personal contact details only with one fiche read. ⚠️ An ERP account's photo is its linked RH fiche's (`employe.idutilisateur`, Identité › « Compte », 2026-12-10), read through `lib/compte-photo.ts` only; the stored profile photo is read-only. ⚠️ A TRM fiche's Poste drives the workshop (2026-12-10, `lib/rh-atelier.ts`): Bonnetier novice / Bonnetier / Régleur makes or takes over its bonnetier and its salarié of the pointeuse, « Autre » archives the bonnetier, a departure archives it and deletes the salarié (tâche « Départs de l'atelier » for a date to come); an empty poste moves nothing. A row of tabs on a Fiche's centre is `components/shared/MasterTabs.tsx`.

## Reference Documentation

Load these on demand when working on the matching topic:

| File | When to load |
|------|--------------|
| `claude_doc/project_structure.md` | Full file/directory tree with per-file annotations |
| `claude_doc/mps_platform.md` | **Every client of the MPS API** (atelier phones, TRS, Tirelle, website + espace client / partenaire, Expe, Console Administration, Charge opérationnelle, Inventaire): what each may read and write, its « never add » lists |
| `claude_doc/screen_notes.md` | **Per-screen rules and ticket post-mortems** for every menu (Prospects → Paramètres) + the Tickets widget — load the section for the screen you touch |
| `claude_doc/dashboard_widgets.md` | **Every dashboard widget's doctrine**: CA, finance (exploitation perimeter, EBE, variation de stock estimée), charges, valorisation du stock, BFR, notifications, commandes du jour, utilisation fil, suivi pièce |
| `claude_doc/hfsql_odbc.md` | HFSQL connection details, driver install, bridge, platform-specific SQL, accented columns — **and the full case history behind every rule in §HFSQL below** |
| `claude_doc/frontend_rules.md` | Full text behind §React rules below (stock-cache invalidation, dev-server failure modes) |
| `claude_doc/dev_setup.md` | Fresh-machine setup: HFSQL server/driver, `.env.development`, dev ports |
| `claude_doc/implemented_screens.md` | Canonical reference screens (Entreprises, Fournisseurs, Commandes, Stock) — grep first before inventing patterns |
| `claude_doc/auth_permissions.md` | Cookie auth picker, effective vs session admin, permission catalog, screen access (menu/screen visibility), admin guard |
| `claude_doc/pdf_email.md` | `@react-pdf/renderer` gotchas, Gmail DWD setup, per-document email endpoint pattern — **and how to verify a PDF you changed** (rasterize, or assert on the element tree; read this BEFORE inventing a way to check your output). ⚠️ **No `marginBottom` on a wrapping lines table** — the paginator counts it as presence and moves the table WHOLE to the next page when only the margin overflows (blank page 1, #1148); the gap goes on the next block's `marginTop` |
| `claude_doc/legacy_tables.md` | All 204 HFSQL tables with fields |
| `claude_doc/legacy_windows.md` | All 319 windows + 49 reports |
| `claude_doc/navigation_mapping.md` | Legacy windows → ETM routes |
| `claude_doc/business_glossary.md` | Domain vocabulary, production flow |
| `claude_doc/agents_autonomie.md` | **Doctrine des agents IA** (2026-11-05): « le droit de ne pas savoir » and « le modèle lit, le code vérifie » (§0), compétences, modes observation / supervisé / autonome X %, the three measures (fiabilité, autonomie, discernement), up/down criteria, what each human gesture counts. Load before touching an agent's prompt, scoring or modes |
| `claude_doc/doctrine_delais.md` | **Doctrine des délais** (decided 2026-10-27, revised 2026-10-29; launch date, one date per line and « En préparation » coded): working days per partner, standards (dyer 3 weeks, knitter 1/2/3 by kg), spinner = consultation date never margin, Malterre reserve fixed 1.5 working weeks, margin goes to the knitter first (up to 4 weeks), the rest = the dyeing's launch date (écru waits in stock) — **never any margin to the dyer**; one launch date per line as the only hold mechanism. Load before touching launch dialogs, sst/yarn order dates or line urgency |
| `claude_doc/sous_traitants_status_model.md` | Sst commandes computed-phase model, card urgency frames + pills, Soumission Lot Client flow, Historique tab, Reprise flow, type_doc codes |
| `claude_doc/webservice_legacy.md` | The website API: legacy WinDev MPS_WS map + its `/api/site` replacement (parity, bugs fixed, go-live checklist) |
| `claude_doc/worktrees.md` | Parallel dev with git worktrees, **multi-project** (ETM `300N`/`808N` + TRM `517N`, disjoint slots): slot model (incl. reserved **slot 0** = serve `master` via `/serve-main`), the `/new-feature-worktree [ng\|trm]` · `/feature-checkpoint` · `/feature-complete` · `/worktree-status` skills (project auto-detected from the invoking repo; run TRM worktrees from the TRM checkout), concurrency-safe shared registry, merge discipline, **§Shared-API changes**: TRM features needing endpoints use a *paired NG worktree* (API lands via NG's pipeline; deploy ownership: `/etm_deploy` = shared API + NG web → `etm.intra.etsmalterre.com`, `/trm_deploy` = TRM web only → `trm.intra.etsmalterre.com`) |

## HFSQL rules (footguns — always apply)

> ⚠️ **Since the cutover (2026-09-29) HFSQL and WinDev are retired — the API runs on PostgreSQL `mps` only.** Schema changes are allowed as append-only migrations in `lib/mps-schema.ts`, applied by `scripts/mps-migrate.ts` with the owner role (`MPS_PG_OWNER_URL`; `deploy-api.mjs` runs it before the restart). New code talks to PostgreSQL natively through `lib/mps-pg.ts` (parameterised). The rules below describe how the ~2 700 legacy queries still behave through `lib/pg-backend.ts`. Dev runs on `mps_dev`, **without a password**: never reset its role password.

One line per rule. **The full text of each rule, its incident, measurements, canonical file and guard are in `claude_doc/hfsql_odbc.md`** (§ « CLAUDE.md HFSQL rules, full text » and § Footguns): read the entry before touching the area. HFSQL-only rules (no `CREATE TABLE` through ODBC, `.fic`/`.ndx` copies, the Linux bridge, Windows-driver memo columns, positional INSERTs in `.xdd` order, Latin-1 hex writes, the HFSQL journal, recovering a WinDev window) are kept there for the legacy code that still follows them.

**SQL dialect (legacy queries)**
- No `?` parameters through `query`: interpolate with `esc()` / `parseInt`; no `RETURNING *` (follow-up `SELECT`).
- Booleans are `0`/`1`: in React always `!!value &&`.
- Reserved-word columns come back uppercased (`type` → `TYPE`): always alias, never to a short French/SQL word.
- Empty FK columns store `0`, not `NULL`: `(col IS NULL OR col = 0)`.
- ⚠️ Second database `pointage` = `pointageDb` from `lib/hfsql-pointage.ts`, never the default client. Admin Pointage (`routes/pointage-admin.ts`, TRM) writes every shift through `lib/pointage-ecritures.ts`.

**Accents and encoding**
- ⚠️ A query that NAMES an accented column is gated on `canNameAccented()`, never `IS_WINDOWS`; read it with `readCol()` (`lib/accented-keys.ts`), never `row['recyclé']` nor a private copy; mangled `SELECT *` keys by `/^prefix/i` (`pickVal` / `stripKeys`), never a fallback list.
- ⚠️ PostgreSQL: a column an INSERT leaves out gets its DEFAULT — a NEW numeric column is created with `DEFAULT 0`; a new mixed-case column on a legacy table read by `SELECT *` needs its `lib/pg-keymap.json` entry.
- ⚠️ A « numero » integer column comes back a NUMBER: `String()` it before any string method.
- An order the user sees comes from `ORDER BY` or a JS sort, never the table's natural order.
- ⚠️ A user-typed search term is a write too: `likePattern()` (`routes/transferts.ts`), then re-test accent-folded client-side.
- ⚠️ `ligne_commande_sous_traitant.sstatut`: never compare to `'Terminé'` — `NOT LIKE 'Termin%'` / `isLineDone()`; filter by "not done", never an allowlist.

**Outages and files**
- ⚠️ A query naming a non-existent column (or `= NaN`) took prod down in the HFSQL era: confirm a column against a dev `SELECT` before naming it (lists grepped from `MPS.xdd` run into the next table). Verify prod via `https://etm.intra.etsmalterre.com`.
- ⚠️ List-query cost: labels by flat `IN` lookups (string `IN` in chunks of ~50), never a second pass over the same `WHERE`.
- ⚠️ A document's bytes are WRITTEN by `ecrireFichier` / `ecrireFichierOuAnnuler` (`lib/fichier-binaire.ts`), never an `x'…'` literal; READ with `queryRaw`, never `query`; verify magic bytes.
- `commande_sous_traitant`: `commentaire` is RTF (`stripRtf()` / `wrapRtf()`), `journal` plain text.

**Sociétés, partitions and route families**
- `IDsociete` partitioning (1 ETM / 2 TRM / 3 Confection) on `client`, `commande_client`, `facture`, `devis`…: every ETM INSERT sets it. `stock_fil` is NOT partitioned.
- Same object in two companies = **one router factory mounted twice** with a scope record, never a fork nor `?societe=`; every `:id` handler checks the row's partition (404).
- ⚠️ ETM's `/api/clients` shows and opens `IDsociete = 1` only; a client delete checks every `idclient` column (`countClientActivity`). `client`'s `IDtva` / `IDcode_comptable` are re-homed per société (`clientBillingDefaults()`).
- Two route families per company, don't unify (`stock-ecru` / `stock-ecru-trm`, `commandes-client` / `commandes-trm`, `expeditions` / `expeditions-trm`); shared helpers are exported from the ETM file.
- ⚠️ **ETM↔TRM bridge**: a sst to Tricotage Malterre mirrors a TRM `commande_client`, READ-ONLY on the TRM side (`refuseIfMirror`) except état and délai; an OF on a mirror line knits only fils affected on the ETM line (`lib/affectation-fil-trm.ts`).
- ⚠️ Shipping to ETS Malterre changes a TRM piece's owner at « Expédier » (`handoverSets()`, never `IDmagasin`): count TRM production with `IDordre_fabrication > 0`, never `IDsociete = 2`.
- `ordre_fabrication`, `machine`, `operation_maintenance` are TRM-only with NO `IDsociete`; **there is no global auth middleware**: every write route carries its own guard.

**Money, pricing and quantities**
- ⚠️ Round the unit price to the centime BEFORE multiplying (`lineMontant()` / `round2()`).
- Ennoblisseur lines: `quantite` = Ml, `prix` = €/Kg, € = Σ écru poids × prix (`pricing-sst.ts`); tricoteur lines: kg × €/Kg (`pricing-trm.ts`). ⚠️ A dyer band is read on the weight TRUNCATED to the kilo (`lib/tranche-poids.ts`).
- ⚠️ `pricing-trm.ts` has ONE retained-price rule, `max(cost/0.7, base)`; `prixDeRevientTRM` is a cost, never a price.
- A client line's price depends on the CLIENT (`lib/tarif-client.ts`, 409 `contrat_expire`); a contract price is in the reference's selling unit and sits on one of nine tranche quantities. Prime TRM rates are dated (`lib/bareme-prime-trm.ts`): never edit a past line.

**Data semantics** (one line each; full text in `hfsql_odbc.md`)
- A TRM avis ships rolls OR a count (`ligne_expedition.quantite`, `lib/livraison-rectiligne.ts`).
- ⚠️ PG identities reuse ids of parents the legacy deleted without their children: a new header clears lines already on its id (`purgeInheritedLines()`).
- An invoiced avis is read-only except its delivery address (dedicated route); `adresse` 795 « À définir » never ships (409 `adresse_a_definir`).
- ⚠️ "A roll is shipped" is TWO facts (`IDligne_expedition > 0` AND `IDetat_stock_fini = 4`): a return clears both; only a « Validé » roll goes on an avis (`isFiniExpediable`), from ONE place (`refusLieuExpedition()`).
- ⚠️ A roll's `metrage` is its physical length — never lowered to bill less (`stock_fini.ml_non_factures`, `lib/ml-non-factures.ts`).
- ⚠️ A roll's défauts + bonification (`nb_defauts` / `bonification_ml`, charte France Tissu Maille, #1449) are read at reception (Tricobot, else `lireDefauts`), never Ml non facturés; billed only for a client « Facturer le net de bonification » (`screen_notes.md` § 3).
- ⚠️ A roll in déstockage carries its discount, reason and client message (`lib/destockage.ts`, 2026-12-21), all meant for the espace client: never a « visible » switch (`lib/espace-destockage.ts` shows them there). An automatic client line price is read through `prixDeLigne()`, never `prix` alone.
- ⚠️ A donation is the stock exit, never an avis; a donated piece never keeps `IDligne_commande_client` (`lib/donation-pieces.ts`).
- Per-table polymorphism (`ged`, sst `IDreference` × 4 catalogs, fini `IDColoris` by `avec_teinture`, `defaut_qualite`, `envoi_email`): `hfsql_odbc.md`. ⚠️ A fini coloris LOOKUP branches on `avec_teinture`; every sst line carries a coloris (`refuseIfNoColoris()`). ⚠️ A document (`ged`) is written only under a type its tab lists: any other type (« Aucun » = 0) is stored and never shown (#1456).
- ⚠️ `commande_sous_traitant.IDcommande_client` is NOT the client order served: go through the pieces. An écru on a dyer line is reserved only to a fini line of that line's ref + coloris (`lib/reservation-teinture.ts`).
- ⚠️ An écru's yarns are read from the COLORIS composition first; every sst order INSERT resolves its addresses through `resolveSstAdresses()`.
- `defaut_qualite.reference` is read only filtered by écru ids you hold; `taille_cm` is not centimetres. A DATETIME is parsed with `parseDtMs()`.
- ⚠️ A PDF address block prints `adresse1`, `adresse2` AND `adresse3`; `adresse.pays` goes through `normalizePays()`.
- ⚠️ A fini roll can be made of SEVERAL écru pieces: "consumed" = `consumedEcruIds()` / `mergedComponentEcruIds()` (`lib/fini-sources.ts`), never a bare `SELECT IDstock_ecru FROM stock_fini`.
- ⚠️ A reprise is DATA (`lib/reprises.ts`), never an « R » on the lot, and always the WHOLE lot from Suivi lots.
- ⚠️ A piece numero is received ONCE per sst line (409 `piece_deja_recue`); a cut keeps the numero on the remainder, pieces get `<base>-N` (`lib/roll-cut.ts`).

## React / frontend rules

Full text and incident history: `claude_doc/frontend_rules.md`.

- ⚠️ **`lib/disable-autofill.ts` stamps « ignore me » for every password manager on EVERY field** (ETM and TRM copies): a credential form must sit in a `data-autofill="allow"` container (login + change-password), or Dashlane never sees it.
- **Hooks before early returns** — violating this crashes production builds (React #310).
- ⚠️ **Never `preventDefault()` on a controlled checkbox click** — the browser reverts the tick after React sets it (#1207); Shift+click lists use a button-as-checkbox.
- **`useElementSize` returns a CALLBACK ref, deliberately** — a `useRef` + effect never attaches on a conditionally rendered target. Don't simplify it back. Its effect re-attaches the observer after StrictMode's cleanup (dev: a chart kept its first width; `useElementSize.test.tsx`).
- ⚠️ **A responsive table/card pair mounts ONE branch** (`useMediaQuery(MD_UP)` gating both row maps, `hooks/useMediaQuery.ts`): `hidden md:flex` hides pixels, not work — 762 rows rendered twice = 34k DOM nodes (#1156 audit, `mps_designer §40.2`).
- **A guard must never decide while its permission fetch is in flight**: render nothing until `usePermissions().isLoading` is false (bit `AppShell` and the admin guard).
- **Shared `apiFetch`** (`apps/web/src/lib/api.ts`, `credentials: 'include'`) — never a per-page fetch.
- **A list of rolls = `components/stock/RollTable.tsx`** (type icon fini full / écru hollow, notes as hover icons, état LAST at the far right, nothing truncated: scrolls sideways): a screen adds columns, never a fork (2026-11-04).
- ⚠️ **A fini roll's notes are sorted by author, and the knitter's are READ from its écru, never copied** (#1424): `lib/notes-tricoteur.ts` (`notesTricoteurParFini`, via `IDstock_ecru` + `stock_fini_source`) feeds `observationsFini()` / `defautsFini()` of `RollNoteIcons.tsx` (« Tricoteur » / « Ennoblisseur » / « Malterre »); `stock_fini.observations` goes to the client, the knitter's note is internal (never a PDF nor a portal). `screen_notes.md` § 5.
- ⚠️ **`SendEmailDialog` sends the message as HTML behind `<!--mps:html-->`** (TipTap editor, short toolbar): `sendMail()` sanitizes and renders it (`lib/email-riche.ts`), so email routes pass `body` through untouched — a route that STORES the body as text calls `corpsEnTexte()`. A new colour goes in both `RICH_COLORS` (web) and `COULEURS_EMAIL` (API). `claude_doc/pdf_email.md`.
- ⚠️ **A screen that MOVES stock must call `invalidateStockCaches(queryClient)`** (`lib/cache-sync.ts`) unconditionally for every family, and **the four stock screens spread `STOCK_QUERY_FRESHNESS`** (`staleTime: 0` + `refetchOnMount: 'always'`) into list and detail queries — the legacy app and other sessions write these tables live (#1089). Guard `cache-sync.test.ts`. Don't "optimise" it back. **Same rule for a screen that CREATES a sst order elsewhere** (`invalidateSstCommandeCaches`, the client line's ennoblissement / tricotage dialogs — the sst list took up to 5 min to show it, #1178; the sst list spreads `STOCK_QUERY_FRESHNESS` too). **And for Finis › Études coloris**: answering a soumission, changing the statut or deleting an étude moves the order line waiting for it, so they call `invalidateCommandeClientCaches` (2026-10-22).
- **SW denylist for `/api/`** (`navigateFallbackDenylist`) — never remove.
- ⚠️ **No static-file extension on an `/api` route** (`.svg`, `.png`, `.js`, `.css`…): the prod nginx sites' regex `location` for static assets outranks `location /api/`, so the URL 404s at nginx while the Vite dev proxy passes it (#1222 QR, `screen_notes.md` § 8).
- **Modifier button = `variant="gold"`**, always. **« Supprimer » (header bin) only in edit mode**, first before Annuler, never in view mode (`mps_designer` §6.1).
- **Stale `.js` build artifacts**: web `build` is `tsc --noEmit && vite build`, **never `tsc -b`**. Symptom white screen / edits not showing → delete stray `.js`/`.d.ts` AND restart Vite.
- **"The page loads forever" in dev = a wedged HFSQL connection, not your code** (`/api/health` 200, data routes 500 after exactly 15 s, right after a burst of API edits). Run `node scripts/worktree/status.mjs` first; fix with `node scripts/worktree/up.mjs <feature> --restart`. A `503` on `/api/*` = the worktree's API is down. A `ReferenceError: <Import> is not defined` with clean source and `tsc` = stale dev-server module graph → restart.

## Design system rule

**Before building or modifying any user-facing screen, component, button, tab, card, dialog, or interaction pattern, you MUST invoke the `mps_designer` skill (`Skill(skill: "mps_designer")`).** Not optional. It encodes every UI/UX convention — colors, layouts, detail-header button trios, placeholder dialogs, drawers, deadline indicators, status footers, etc.

**Invoke the skill when**: building a new screen; adding a button/tab/card/dialog to an existing screen; touching anything the user describes in visual terms ("add a print button", "make it red", "slide a drawer in"); deciding a color/icon/size/spacing/shape.

**Before inventing a pattern, grep the gold-standard reference screens**: `Entreprises.tsx`, `FilsGestion.tsx`, `FilsStock.tsx`, `FilsCommandes.tsx`, `EtudesColoris.tsx`. Existing screens almost always have the pattern — use the exact same icon, strings, and dialog structure. See `claude_doc/implemented_screens.md` for what each reference covers.

**Core visual language**: panel backgrounds `bg-zinc-100/80` (list/sidebar) / `bg-zinc-200/50` (header/footer) / `bg-white` (cards), `scrollbar-transparent` on scrollable panels. **Never hardcode hex values** — use Tailwind CSS variable classes (`text-accent`, `bg-primary`, `border-gold/30`). Colors in §Branding above.

**Typography**: OS system stack via `system-ui` (`font-sans` = `font-heading`). **No web fonts** — no `@import`/`<link>`/`@font-face`. Heading: `<h1 className="text-3xl font-heading font-bold tracking-tight">`. Header gradient: `bg-gradient-to-r from-gold/40 via-gold/15 to-transparent`. **Do not re-add Google Fonts `@import`** (earlier Anton/Lato attempts silently broke). See `mps_designer §2`.

**Edit mode pattern** (follow `Entreprises.tsx`): `isEditing` toggle, gold "Mode edition" badge, `border-l-4 border-l-accent/70 bg-accent/[0.03]` on editable cards, hover-reveal actions (`opacity-0 group-hover:opacity-100`), `LabeledInput` + `InlineForm` components.

**Layout**: 3-panel `MasterDetailLayout` for master-detail screens (left `w-72`, right `w-96`, responsive full/compact/stacked). Table-centric screens do NOT use `MasterDetailLayout` — see `FilsStock.tsx`.

⚠️ **Red / amber = a Malterre action, never a state** (Vincent, 2026-10-22, every Malterre app): red = something to do NOW at Malterre, time is lost until it is done; amber = something Malterre could do now, not urgent, that puts us ahead of our promises (ship before the délai); neutral = nothing for us to do, including someone else working in normal time. A coloured item prints the action. `mps_designer §41`. ⚠️ **Red only, screen by screen** (Vincent 2026-12-01: amber adds no value): Fils › Commandes, Sous-traitants › Commandes and Qualité › Suivi lots (2026-12-02: no « relance demain », step pills that are ours in navy, a red dot on the « @ » / rapport buttons only when the lot's overdue step asks for that mail) have NO amber any more (one red counter pill; what was amber is neutral, except a yarn split to check, now red); Clients › Commandes keeps its amber (getting ahead of the client's promise) until its use is checked; other screens to follow — never add a new amber.

**Status management**: user-controlled primary state goes to the **sidebar footer pill** (not a header badge), regardless of how many values it can take. Binary → split toggle button (`FilsCommandes`); 3+ values → menu button + popover (`EtudesColoris`). See `mps_designer §29`.

**"+ Nouveau" button**: bottom of every master-detail left list, **view mode only** (`{!isEditing && ...}`). Either inline-creates a placeholder row or opens a small initial-data modal (pick per whether the row needs data up front). After save: `setSelectedId(newId)` + auto-enter edit. `FilsStock` exempt (table layout). Full rules: `mps_designer §5`.

**Sidebar logo**: one shared component `components/layout/AppLogo.tsx` (`<AppLogo app="etm"|"trm">`, TRM imports it via `@etm`) — Malterre logo + company tagline « ETS MALTERRE » / « TRICOTAGE MALTERRE » (ETM / TRM when collapsed), the only in-app cue of which app you're in (#1231). Same colours in both apps by decision (one company planned); ⚠️ never a link to the other app — users run them as installed PWAs.

## Versioning

- **Single source of truth**: `version` in the **root** `package.json` (currently the app-wide version, e.g. `0.1.0`). The web build injects it as `__APP_VERSION__` (see `apps/web/vite.config.ts` + `vitest.config.ts` `define`) and displays it in the header profile menu, which also holds the "Actualiser l'application" button (SW update + reload).
- To release a new version: bump the root `package.json` version, then deploy. The per-package versions in `apps/*/package.json` are not displayed anywhere - no need to keep them in sync.

## Conventions

- ⚠️ **A screen's detail goes in `claude_doc/screen_notes.md` (§ of its menu); `CLAUDE.md` keeps only the one-line rule and the pointer** (Vincent, 2026-12-09).
- ⚠️ **Landing a worktree**: `/feature-complete` runs when Vincent types it, or when he asks for a deploy that needs a worktree a Claude session created for that work: the deploying session lands it first (skill § « When it runs », 2026-12-08). Never otherwise: « fix it on prod » with no deploy asked is not it, nor a worktree carrying other work.
- **Code**: English. **UI**: French. **Comments**: English.
- **An article reads « REF - coloris »** (hyphen with spaces) on every screen, never « REF / coloris » nor « REF · coloris » (Vincent, 2026-10-30); « · » is for secondary info.
- **"check last screenshot"** → read the latest file in `%USERPROFILE%\Pictures\Screenshots` (i.e. `C:\Users\<current-user>\Pictures\Screenshots` — `vince` on the factory PC, `malte` on the laptop)
- **Related project**: ETM follows the architecture of **MFProd_NG** (`C:\dev\etsmalterre\mfprod\mfprod_erp`) — same tech stack, same layout patterns, different branding (gold vs orange) and domain (textile vs fencing).
- **Where documentation goes**: `CLAUDE.md` holds rules that apply to every session, one or two lines each. The story behind a rule, a screen's post-mortem, a widget's doctrine go to the matching `claude_doc/*.md` (see §Reference Documentation). Keep this file under ~40 KB.

## Quick Start

```bash
pnpm install
pnpm dev          # start dev servers
pnpm build        # build all packages
pnpm test         # run tests
```

Fresh-machine setup (HFSQL server, ODBC driver, `.env.development`, dev ports): see `claude_doc/dev_setup.md`.

## Business Domain (Quick Reference)

Full glossary in `claude_doc/business_glossary.md`.

| French | English |
|--------|---------|
| Bonnetterie | Hosiery/Knitwear |
| Tricotage | Knitting |
| Teinture | Dyeing |
| Confection | Assembly/Manufacturing |
| Matières premières | Raw materials |
| Produits finis | Finished goods |
| Sous-traitant | Subcontractor |
