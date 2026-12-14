# Project Structure

File/directory layout with per-file annotations. Load when navigating the codebase.

```
ETM/
├── apps/
│   ├── gmail-extension/  # « Tricobot » Chrome extension (MV3 side panel in Gmail + Tricobot over a mail `src/overlay.ts`, esbuild; store publication `publish.mjs`; README)
│   ├── api/           # Express API
│   │   ├── data/      # Runtime JSON (gitignored): permissions.json, user-emails.json
│   │   ├── secrets/   # Gitignored: Google service account key
│   │   └── src/
│   │       ├── assets/           # fonts/, logo-malterre-wide.png (PDF)
│   │       ├── lib/
│   │       │   ├── hfsql.ts              # ODBC singleton, query(), queryRaw(), fixEncoding()
│   │       │   ├── auth.ts               # Cookie HMAC, attachUser, requireAdmin, isEffectiveAdmin
│   │       │   ├── permissions.ts        # JSON-backed per-user permissions (TODO: DB)
│   │       │   ├── permission-keys.ts    # PERMISSION_KEYS catalog
│   │       │   ├── user-emails.ts        # JSON-backed per-user emails (TODO: DB)
│   │       │   ├── gmail.ts              # Gmail API send helper (JWT + DWD)
│   │       │   ├── gmail-reader.ts       # Gmail READ side (list, attachments, labels) — scope gmail.modify
│   │       │   ├── mistral.ts            # Mistral OCR + strict-JSON chat, price table (Agents IA)
│   │       │   ├── ged-sst.ts            # insertGedSst — one ged row on an sst order (upload route + BL agent)
│   │       │   ├── agents/               # Agents IA: catalog, store (data/agents/), json-store (shared with automates), scheduler (tâches: agents + automates), bl-ennoblisseur(+-db), bl-extraction (+test), bl-profils (per-dyer rules, +test)
│   │       │   ├── automates/            # Agents IA › Automates: catalog, store (data/automates/), execution (runs kept, tâches), videosurveillance/ (regles + test, Reolink NVR push)
│   │       │   ├── charge-ops/           # Console › Charge opérationnelle: boites (the four mailboxes), regles + series (pure, tested), mails (Gmail read-only → mail_flux), envois (who sent, marked by lib/gmail.ts at the send), correspondants (who writes: the grouping key and the count behind a chart part), activite (journal → activite_jour, purge), lecture (the API's reads)
│   │       │   ├── pricing-sst.ts        # Ennoblisseur auto-pricing (see HFSQL rules)
│   │       │   ├── pricing-trm.ts        # Tricoteur auto-pricing — PrixDeRevientTRM port
│   │       │   ├── webservice-site*.ts   # Website API (/api/site, PUBLIC): -data = bulk loader, (pure) = legacy-shaped documents, -store = snapshot + content dates
│   │       │   ├── composition-matieres.ts # Matière composition (fiche technique + website)
│   │       │   ├── valorisation-stock.ts # Stock valuation, four types, line by line (finance EBE + the yearly inventory; load-bearing)
│   │       │   ├── inventaire*.ts        # Console › Inventaire (/api/inventaire): (pure) = rules + JSON contract, -arrete = frozen arrêtés (PG), -pdf = render; pdf/InventairePdf.tsx + pdf/inventaire-pages.ts (computed pagination)
│   │       │   └── pdf/                  # theme.ts, MalterreDocument.tsx, CommandeFournisseurPdf, CommandeSoustraitantPdf, SoumissionLotPdf, DemandeEtudeColorisPdf, SoumissionPdf, FeuilleColorisPdf
│   │       ├── routes/                   # entreprises, fournisseurs, references-fil, references-ecru, references-fini, references-divers, stock, stock-fini, commandes-fil, commandes-sous-traitant, sous-traitants, etudes-coloris, prospects, auth, permissions, user-emails, webservice-site (website, public)
│   │       └── index.ts
│   └── web/           # React frontend
│       └── src/
│           ├── components/
│           │   ├── auth/         # UserPickerGate, UserPicker
│           │   ├── email/        # SendEmailDialog (shared two-pane send dialog)
│           │   ├── icons/        # BobineIcon, KnitIcon, FabricRollIcon, FiniRollIcon, TmRollIcon
│           │   ├── layout/       # AppShell, Sidebar, Header, MobileNav, MasterDetailLayout
│           │   └── ui/           # Radix-based (Button has 'gold' variant)
│           ├── config/navigation.ts      # SubMenuItem.adminOnly flag
│           ├── contexts/
│           │   ├── UserContext.tsx       # useUser, canSwitchUser
│           │   └── PermissionsContext.tsx # usePermissions, useHasPermission
│           ├── hooks/useResponsiveLayout.ts
│           ├── lib/
│           │   ├── api.ts        # SHARED apiFetch (credentials: 'include') — do NOT duplicate
│           │   ├── email.ts      # Types + postEmail helper for SendEmailDialog
│           │   ├── dates.ts      # HFSQL date helpers
│           │   └── format.ts     # fmtNum (French formatting)
│           ├── pages/            # Dashboard, Entreprises, FilsGestion, FilsReferences, FilsStock, FilsCommandes, SousTraitantsCommandes, SousTraitantsGestion, EtudesColoris, FinisReferences, FinisStock, TombeMetierReferences, TombeMetierStock, DiversReferences, ProspectsDemandes, SettingsUtilisateurs
│           ├── main.tsx          # QueryClient → UserProvider → PermissionsProvider → UserPickerGate → RouterProvider
│           └── router.tsx
├── claude_doc/                   # Detailed reference docs (load on demand): screen_notes.md (per-screen rules), dashboard_widgets.md, frontend_rules.md, hfsql_odbc.md (+ footgun case histories), …
├── data_migration/               # Legacy PostgreSQL migration scripts (reference)
├── packages/                     # shared/, db/ (legacy PostgreSQL, unused)
├── .claude/skills/               # mps_designer/, etm_deploy/, worktree skills (ssh-context is user-level, ~/.claude/skills/)
└── CLAUDE.md
```
