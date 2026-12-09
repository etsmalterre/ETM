# Sous-traitants Commandes — status model, soumission lot, historique

Reference doc for the sous-traitant commande detail screen
(`apps/web/src/pages/SousTraitantsCommandes.tsx` + `apps/api/src/routes/commandes-sous-traitant.ts`).

## Status model — computed "phase" + line sstatut state machine

Legacy MPS had three layers of status. ETM now writes to two of them:

| Layer | Field | Today |
|---|---|---|
| Header | `commande_sous_traitant.est_soldee` BOOLEAN | Gates writes via `refuseIfTerminee`. Drives the Clôturer / Rouvrir toggle. |
| Line | `ligne_commande_sous_traitant.sstatut` VARCHAR (12 legacy values) | ETM drives three of them as a state machine (see below). Other legacy values preserved on read, never written from the new app. |
| Roll | `stock_fini.IDetat_stock_fini` SMALLINT FK → `etat_stock_fini` | Per-roll workflow state, real DB enum: **1**=En Contrôle, **2**=En Reprise, **3**=Validé, **4**=Expédié, **5**=Attente de décision. |

### Line `sstatut` state machine (writes from ETM)

Three of the 12 legacy values are wired into a state machine that's
driven entirely from server-side handlers. The four state transitions:

| Transition | Fires from | Server effect |
|---|---|---|
| (create) → `Non_Envoye` | `POST /:id/lignes` | Default sstatut on new line, **unless** `envoi_email` already has an `IDtype_doc=13` row for the commande (then defaults to `Attente_Delai` so the commande phase doesn't regress when a line is added after the bon de commande was already sent). |
| `Non_Envoye` → `Attente_Delai` | `POST /:id/email` (bon de commande) | After `sendMail`, the handler runs `logEnvoiEmails(13, …)` (closes a legacy-only logging gap; the historique tab already expected type=13 rows) AND `UPDATE … SET sstatut = 'Attente_Delai' WHERE sstatut = 'Non_Envoye'`. |
| `Attente_Delai` → `En_Cours` | `PUT /lignes/:lineId` with `date_livraison` in the patch | When the row's current sstatut is exactly `Attente_Delai`, the same UPDATE that changes `date_livraison` also sets `sstatut = 'En_Cours'`. Lines still in `Non_Envoye` keep their status (the bon de commande hasn't been sent yet — the date is hypothetical). An explicit `sstatut` in the PUT body always wins over this auto-flip. **Same transition from the TRM side** since LIVA #1123 (2026-09-07): `PUT /commandes-trm/lignes/:id/delai` — the sister company announcing its knitting date — applies the identical rule (and the capture-once `date_delai`) to the sst line behind a mirrored TRM line. Both routes call `sstDelaiSets()` in `lib/sst-shared.ts`; change the rule there, once. |
| (any open) → `Terminé` | StatusFooter "Clôturer" button | Header est_soldee=1 path. Per-line sstatut is left as-is. |

Constants: `STATUT_DONE`, `STATUT_OPEN`, `STATUT_NON_ENVOYE`,
`STATUT_ATTENTE_DELAI` at the top of `commandes-sous-traitant.ts`.

### Computed phase pill — derived on-read

The header pill priority (first match wins):

| Phase | When | Color |
|---|---|---|
| **terminée** | `est_soldee = 1` | Green (`bg-success`) |
| **trm_soldee** | the TRM mirror (`commande_client.IDcommande_ETM = commandeId`) has `est_soldee = 1` — Tricotage Malterre finished the knitting (all OFs terminés, all rolls shipped; its API enforces that) and waits for ETM to check reception and clôturer its own order (LIVA #1100, 2026-09-02) | Teal (`bg-teal-600`) |
| **en_reprise** | any `stock_fini` row has `IDetat_stock_fini = 2` | Orange |
| **soumis** | any `envoi_email` with `IDtype_doc = 15 AND IDreference = commandeId` | Violet |
| **en_controle** | any `stock_fini` row exists (rolls received) | Amber |
| **en_cours** | MAX line rank = 2 (any non-Non_Envoye / non-Attente_Delai sstatut, including legacy values) | Primary blue |
| **attente_delai** | MAX line rank = 1 (any Attente_Delai line, none higher) | Yellow |
| **non_envoye** | MAX line rank = 0 OR no lines at all (default for a fresh commande) | Slate |

Sub-phase classification uses `lineStatutRank()`:
`Non_Envoye=0`, `Attente_Delai=1`, everything else (including all 10 other
legacy values) `=2`. Helpers: `classifyEnCoursBucket(id)` (detail path) +
inline batched line-rank query in `computePhasesBatch` (list path).

`SstPhase` type lives in both `commandes-sous-traitant.ts` and
`SousTraitantsCommandes.tsx`. `SST_PHASE_META` carries label + lucide icon
(non_envoye=Mail, attente_delai=Hourglass, …) + pill class + solid class
(for the StatusFooter band). `lineEtatColors()` mirrors the palette on the
per-line cards (slate / yellow / blue / green).

**Manual close only**: the auto-close trigger (`maybeAutoCloseCommande`)
is no longer called from the line-update path. Users clôture via the
StatusFooter button. The function definition remains for future revert.

### List filter + smart phase-keyword search

The toggle bar at the top of the left list exposes only three macro
buckets: **En cours** (`status=open` → `est_soldee=0`), **Terminées**
(`status=terminee`), **Toutes** (`status=all`). Sub-phase drilldown
moves to the search bar via `matchPhaseKeyword(q)`:

- Accent-stripped, lowercased query, minimum 3 chars
- Prefix match first (`"rep"` → `en_reprise`, `"soum"` → `soumis`,
  `"term"` → `terminée`)
- Substring fallback (`"dela"` → `attente_delai`, `"trole"` → `en_controle`)
- On match, `statusFilter` is overridden to the matched phase and the
  catalog `resolveSearch` is skipped. Alias order in `PHASE_KEYWORD_ALIASES`
  controls tie-breaking (e.g. `"en c"` → `en_cours`).

The list endpoint also still accepts every individual sub-phase value
(`non_envoye`, `attente_delai`, `en_cours`, `en_controle`, `soumis`,
`en_reprise`, `trm_soldee` — keyword « soldee ») via `SUB_PHASES` so smart-search overrides keep working;
the `en_cours` bucket is sub-classified server-side by line-rank MAX.

After a commande is created via the "+ Nouveau" dialog, the page auto-
switches the toggle to **En cours** so the freshly-created `non_envoye`
row stays visible.

### Card urgency frames + header pills

Each left-list card gets a red or amber frame (border + 4 px inset shadow
on the leading edge) when the underlying commande is running late. Two
rules drive the colour, depending on phase:

| Phase | Signal | `late` (red) | `soon` (amber) |
|---|---|---|---|
| `attente_delai` | `commande_sous_traitant.date_notif` relance date (HFSQL `YYYYMMDD`; legacy rows without one fall back to bon de commande send + 3 working days) | `date_notif ≤ today` | `date_notif ≤` next working day after today (last working day before the relance) |
| any other open phase | earliest open-line `date_livraison` (`earliest_delivery`, min over `sstatut != Terminé` lines) | deadline ≤ today, OR no valid `earliest_delivery` | deadline within 3 days |
| `terminée` | — | never | never |

Frontend helpers: `attenteDelaiUrgency(dateNotifHfsql, isoSentDay)` and
`deliveryUrgency(yyyymmdd, est_soldee)` in `SousTraitantsCommandes.tsx`.
The list endpoint returns `date_notif` (`YYYYMMDD`, primary anchor),
`bon_envoye_at` (`YYYY-MM-DD`, fallback anchor) and `earliest_delivery`
(`YYYYMMDD`) per row. Working-day math (`addWorkingDays` — Sat/Sun skipped,
French bank holidays not considered) is duplicated in both files; the
single change point for holiday support is that helper in each.

Backend `computeUrgencyBuckets()` (shared helper in
`commandes-sous-traitant.ts`) mirrors the same rules over every open
commande and returns `{ late: Set<number>, soon: Set<number> }`. Both
endpoints below consume it so the pill counts and the filter narrow to
the exact same set the cards paint.

- `GET /commandes-sous-traitant/urgency-counts` → `{ late, soon }`
  scalars feeding the two header pills. Polled by React Query, 30 s
  stale window, refetch on window focus.
- `GET /commandes-sous-traitant?…&urgency_in=late` (or `=soon`, or
  `=late,soon`) → restricts the result set to commandes whose urgency is
  in the comma-separated list. Composes with `status`, search, and
  keyset pagination via an `IN (...)` predicate.

UI pills sit on the same row as the search input
(`SousTraitantsCommandes.tsx`, `CommandeList`). Number-only, ~28 px high,
red-tinted / amber-tinted when off, solid red / amber when on. Each pill
is an independent toggle (`urgencyLateOn`, `urgencySoonOn`); a pill with
a zero count is hidden. Cross-filter rules:

- Clicking a pill while the toggle bar shows **Terminées** flips the bar
  back to **En cours** before applying the pill — urgency only exists on
  open commandes.
- Clicking **Terminées** while either pill is on clears both pills.

When either pill is on the client-side memo resorts the loaded rows so
red sits above amber, with ID DESC inside each band.

### Relance date (`date_notif`)

`commande_sous_traitant.date_notif` is the per-commande relance reminder
and the primary anchor for the `attente_delai` urgency frame. Surfaced as
an editable date field ("Relance", `BellRing` icon) in its own card at the
top of the Info tab, saved via `PUT /:id`. `POST /:id/email` (bon de
commande) seeds it to today + 3 working days — **only when unset**, so a
manual edit, or a value from an earlier send, is never overwritten
(re-sending does not restart the relance clock).

## Tricotage: its own menu and its own statuses (2026-10-11)

« Sous-traitants › Commandes » was split into **Ennoblissement** and
**Tricotage** (decision Vincent). One screen, `SousTraitantsCommandes` with a
`famille` prop, mounted on `/sous-traitants/ennoblissement` and
`/sous-traitants/tricotage` (`key` per route so the two keep their own
selection). The menu is the sous-traitant's type: tricoteur (`IDtype_sst = 1`)
→ Tricotage, anything else → Ennoblissement (« Autre » and « Confectionneur »
never had an order; the one untyped order, 1409 of 2021, is a dye job). No
order mixes knitting and dyeing lines (measured). API: `?famille=` on the list
and `/urgency-counts`, `GET /:id/famille` for the redirect of the old
`/sous-traitants/commandes?commande=N` (mails, notifications, agents),
`famille` on the detail. Écrans: `hide_sous_traitants_ennoblissement` /
`_tricotage`, copied from the old hide key by migration 0015.

**Why a separate model.** Measured on 597 knitting orders over two years:
98 % to Tricotage Malterre, **no bon de commande ever emailed to TRM** (the
line `sstatut` reads « Non envoyé » on orders already knitting), first OF the
same day, first shipment at 7 days, last at 9 (90 % within 39). Non envoyé /
Attente délai / contrôle / reprise / soumission mean nothing there.

**Statuses** (`lib/sst-tricotage.ts`, first match wins, tests beside it):

| Status | When |
|---|---|
| Terminée | `est_soldee = 1` |
| Soldée par TRM | the mirror is soldée (unchanged) |
| Fil à affecter | TRM: no OF yet and a circulaire line without `asso_fil_lignecmdsst` (TRM cannot create its OF, #1159). « Affecté » is enough, the yarn may still be at ETM (Vincent). Ours first |
| Attente délai | TRM: a line not yet delivered has no délai, **even once an OF exists** (2026-11-16, below). External knitter: bon de commande sent, no délai yet |
| En tricotage | TRM: an OF on a mirror line, or rectiligne-only (never an OF, #1185). External knitter: délai announced or rolls received |
| À lancer | TRM: yarn on every circulaire line, no OF yet |
| À envoyer | external knitters only (4 orders in 2 years), the bon de commande chain |

**Attente délai at Tricotage Malterre (Vincent 2026-11-16).** The knitter gives
its délai like a dyer does; **a knitting order names no date at all** (the
« date demandée » of 2026-10-29 was dropped the same day: on the 3 lines that
carried one it was the plain standard, and TRM answered earlier both times it
answered) — the one date we may ask is an urgency's, below. Measured before the change on the 14 TRM orders since
2026-10-22: TRM answered in 0 or 1 working day when it answered (5 orders), but
5 others carried a « délai » typed on the ETM side and frozen as TRM's
engagement, one was knitted and closed without any date (9149) and one sat
three weeks without a date nor an alert (9127, cols / bandes). So:

- **Status**: « Attente délai » while a line still to deliver has no date
  (cols / bandes included), so « À lancer » and « En tricotage » always carry a
  délai and the card always has its « Sortie prévue ».
- **Clock**: no bon de commande goes to TRM, the ORDER asks. Due
  `DELAI_TRM_J` = 1 working day later (ordered the 16th, due the 17th), ours to
  chase the working day after (red on the 18th), never amber: the dyers' facts
  and rule (`lib/delai-sst.ts`, `faitsDelaiTricotage()`), with the same
  gestures: « Repousser » on the « Prochaines étapes » card, « Relancer la demande de
  délai » from the header mail button (2026-11-27, below) (a TRM line counts
  as waiting while it has no date, whatever its `sstatut`).
- **Only TRM gives the délai**, on its own screen (`PUT
  /commandes-trm/lignes/:id/delai`, recorded as « Délai reçu » on the first
  date whatever the line's `sstatut`). On the ETM side a TRM line without a
  délai has **no date field**: a new line is born « Attente_Delai » with no
  date; `PUT /lignes/:id` answers 409 `delai_par_trm` to a first
  `date_livraison`. Once TRM has answered, the ETM side keeps the report rules
  (#1364). External knitters and dyers are unchanged. The column
  `ligne_commande_sous_traitant.date_demandee` (0048) is no longer read nor
  written.
- **« Passer en urgence »** (`lib/urgence-sst.ts`, doctrine des délais §5
  quinquies): on a knitting line, when the order is prepared (« Commande
  urgente » switch of the launch dialog and of a new line) or at any time (the
  « Passer en urgence » switch of « Modifier la ligne », beside the date — never
  a link on every card: it is exceptional), with or without its délai. One field, the date wished; the answer is due after the
  knitter's own answer time (TRM 1 working day, another knitter 2), never typed.
  **The same on a dyer's order since the same day** (2 working days to answer):
  the switch in « Modifier la ligne » and in « Ennoblir », the row in the dyer's
  « Prochaines étapes » card under « En traitement » and the open lots, the
  colour through `urgenceCommande()` of `lib/cycle-ennoblissement.ts`.
  The answer is the knitter's délai — given, or brought EARLIER than the one in
  place (`refusAvanceDelai` lets it through whatever the date while the urgency awaits; without one, only a date still to come is brought earlier, 2026-11-27; the engagement stays the
  first promise) — or « Refusée ». One rule for the card, `urgenceAvecDemande()`:
  an urgency whose answer did not come is red (« Urgence demandée : relancer le
  tricoteur »); while the answer is awaited on EVERY line still without its
  délai, « Attente délai » is not red even past its own chase day — waiting is
  never red; a line nobody asked about keeps the order on the délai chase. The
  « Prochaines étapes » card gives the urgency awaited **a row of its own**
  (`UrgenceEnCours`, like an open lot on a dyer's order): the siren, « souhaité
  le … », « N j sur M » over one segment per working day the knitter gets to
  answer, red « Relancer … » the day after — a reading, no button. The knitting
  keeps its own bar above it; in « Attente délai » with every undated line
  pressed, the urgency's bar is the only one (same question).
  Asking and giving up open a pre-filled mail to the contacts « envoi commande »
  (`UrgenceMail`); sent, it is a fact `mail` of `urgence_sst`, never an
  `envoi_email` row of type 13.
  **Relances leave from the order's ONE header « @ » button** (Vincent 2026-11-27,
  as on Suivi lots; `components/email/MailMenuButton.tsx` fed by `mailsCommande()`):
  « Envoyer le bon de commande », « Relancer la demande de délai » while the
  partner owes its délai (not when every undated line is pressed: one question,
  the urgency's — `GET / POST /:id/delai/relance/email`, text `mailRelanceDelai()`),
  « Relancer la demande d'urgence » per line awaited (`…/urgence/email?geste=relance`).
  Red dot + « À faire » once the chase day has come. Sending IS the relance
  (a `relance` of canal `email` in `delai_sst_evenement`, a `relance` fact in
  `urgence_sst`: the clock restarts); the window closed unsent notes nothing,
  and a call is no longer noted. « Urgence refusée » is a link beside « Retirer
  l'urgence » in the line's edit dialog.
  **« Relancer le délai dépassé »** (same day, `lib/relance-retard-sst.ts`, PG
  `relance_retard_sst`, migration 0089): offered while the partner holds the
  order past its délai (`delaiDepasse()` for a dyer, `delaiDepasseTricotage()`
  for a knitter « en tricotage »). What we want is a NEW délai, and ⚠️ **it may be
  chased every working day until it comes** (Vincent): the relance calms the
  order (`retardCalme()`, read by `urgenceCommande` / `urgenceTricotage`) and its
  lots « en rame » (`urgenceLot`) for the day it is sent, red again the next
  working day; a relance older than the délai now in place counts for nothing.
- **The grouped relance of a sous-traitant** (Vincent 2026-11-27,
  `lib/relance-groupee-sst.ts`): since Isabelle took the follow-up over we order,
  the partner gives its délai and delivers, and all we do is chase it by e-mail
  once a time it was given has run out. The daily Point said far more (planned
  exits, reminders; unsent since 2026-11-25): fewer exchanges, the partner in
  charge of its own work. Sous-traitants › Gestion: a red card « N dossiers à
  relancer » and a counter pill (`GET /sous-traitants/relances`), the fiche's
  « @ » button opens ONE mail (`GET / POST /sous-traitants/:id/relance/email…`,
  text `mailRelanceGroupee()`): a new délai (délai passed), the answer to an
  urgency, a délai, the controls of a received lot — only what is overdue TODAY.
  ⚠️ No rule of its own, no automate: each dossier is read with the rule that
  turns its card red, and the send writes, dossier by dossier, the relance its
  own mail button writes (`noterRelanceGroupee()`), read again before the mail
  leaves. Not in it: what waits on the client or on us, an étude coloris
  (chased from its client line), anything not due. Done on 2026-11-27:
  the Point tab, its API and its automate are removed (the Journal and the
  délai relances keep reading `point_sst` for the history), and so are the
  Délais / Contrôles skills of Flux Ennoblisseur, which read replies to
  « Point du JJ/MM » (replaced by the espace partenaire, where the partner
  types them itself).
  Once answered the line stays « urgente » until delivered: the siren
  (`components/sst/UrgenceIcon.tsx`) on the line (a plain mention) and in the
  bottom-right corner of the list card.
  The bon de commande prints « URGENT · souhaité le … » while it is awaited.
- Fixed on the way: `sstDelaiSets` flipped an « Attente_Delai » line to
  « En_Cours » on ANY patch, even one without a date (a quantity edited while
  the délai was awaited recorded a false « Délai reçu »); only a date flips now.

« Livrée en partie » was considered and dropped: each line card shows its kg.
Knitted = pieces of the OFs on the mirror lines, shipped = those with
`IDligne_expedition_trm > 0`; an external knitter's rolls (created at ETM)
count as both (read by the status and by « line delivered »).

**The order's kg gauge is gone since 2026-11-16** (Vincent: a knitting order
reads like an ennoblissement one): none on the list card, none in the Journal,
`jaugeTricotage` and the `jauge` field were removed. Where the order stands
INSIDE its status is the **« Prochaines étapes » card** (`TricotageCard`, drawn like the ennoblissement `CycleCard`), read from
`etapeTricotage()` in `lib/sst-tricotage.ts` (detail only, in the knitter's
working days, closures included):

| Status | The card says |
|---|---|
| Fil à affecter | lines without yarn, working days since the order, « Sortie prévue le … » |
| Attente délai | the dyers' block: working days since the demand over the days granted, « Relance le … » (red: « Relancer Tricotage Malterre : N j de retard »), the urgency awaited if one was asked, Relancer / Repousser |
| À lancer | « OF à créer par Tricotage Malterre », working days since the order, « Sortie prévue le … » |
| En tricotage | « Sortie prévue le … » + J-N (« +N j de retard ») and the dyer's « En traitement » segments: one per working day from the ORDER's date to the earliest open délai, the days behind us coloured (sky, amber / red with the order), legend « Tricoteur N j »; later délais of the other lines named |
| Soldée par TRM | « vérifier la réception, puis clôturer » |
| À envoyer / Attente délai | the bon de commande to send / days since it was sent and the relance date |

A status is the order's MOST ADVANCED line (one OF is enough for « En
tricotage »), so with 2+ circulaire lines the card counts them by where each
stands (livrées · en tricotage · à lancer · sans fil); a line without yarn under
« En tricotage » is printed in bold. Colour = the order's `urgence`, never
recomputed in the card. Nothing on a terminée order.

**Late frame**, computed by the API (the card reads `urgence`):
red when a line not yet delivered (< `SEUIL_EXPEDIE` of its kg shipped) is due
today or earlier, amber within 3 days; Soldée par TRM is never late; Attente
délai = the dyers' chase rule (red from the working day after the échéance,
pushed 2 working days by each relance, never amber).

## Ennoblissement: the cycle of an order and of its lots (2026-10-11)

On Sous-traitants › Ennoblissement the old phases (Non envoyé / En cours / En
contrôle / Soumis / En reprise, `computePhase`) are replaced by a cycle computed
in `lib/cycle-ennoblissement.ts` (tests beside it, prod replay
`scripts/essai-cycle-ennoblissement.ts --env production`). `computePhase` only
serves a list called without `famille`.

**Why.** Pierre-Emmanuel ran the real cycle by hand: the « Relance »
(`date_notif`) was auto-set at the bon de commande (+3 working days), empty once
the délai was given, then moved daily to the next point while lots were in
control (60 edits in 3 days), and the lot states lived as codes in the order's
Journal: ACP (dyer's measures awaited, ACB at Bontemps), ACL (our control on the
tirelle awaited), « lot/s » (soumission sent), « coloris validé » (client accepted,
lot validated), reprise / lot suffixed R. On the 16 open lots of 2026-10-11 every
code matched data ETM holds, so the cycle is COMPUTED and he stops typing codes
and relance dates (decision Vincent: built from his Journal, he conforms).

**Since 2026-10-22 (LIVA #1304) the lot cycle is run from Qualité › Suivi lots** (`screen_notes.md` § 10): steps below were extended (refusé par le client, rapport à envoyer; expédié dropped), the order step « En teinture » is labelled **« En traitement »**, and the « Soumettre au client » button left this screen (picker in `components/qualite/SoumissionLotPicker.tsx`, endpoints unchanged, POST now gated by `responsable_qualite`).

**Lot steps** (`suivilot`, first match wins): Expédié (état 4) · Validé (3) ·
En reprise (2) · Soumis au client (a soumission email names the lot,
`envoi_email` 15 `notes`, digits + R kept by `cleLot()`; a soumission sent
before any BL makes a lot of its own) · Contrôle ennoblisseur (ACP/ACB, key `attente_mesures`: no `laize_sst` /
`poids_sst`, no `laize_tirelle`) · Contrôle Malterre (ACL, key `attente_tirelle`: dyer measures in, no
`laize_tirelle`; our move, flagged at the end of the control window below: Vincent
2026-10-11, was the dyer's until the label named Malterre; no « tirelle reçue »
input) · À soumettre (tirelle measured,
`designation_client.soumettre` for the line's client and ref) · À valider.
**Since LIVA #1313 two soumissions** — coloris before the stenter (the lot exists
before its reception: Coloris soumis → Coloris validé, à transmettre → En rame, or En
reteinture on a refusal) and stabilités on the received rolls (« Stabilités à
soumettre / soumises »); `soumettre` is a bit set (1 stabilités, 2 coloris).
Full rules: `screen_notes.md` § 10 « Two soumissions ».
Each step has whose move (teinturier / nous / client) and a computed chase date
(`RELANCE_J`). **Since 2026-11-03 (Vincent, order 9113) a received lot has ONE control
window, `RELANCE_J.controle` = 5 working days from its reception** (public holidays
counted, `lib/jours-ouvres.ts`), for every control step: dyer measures, tirelle,
soumission to send, rapport de contrôle, « Valider le lot ». Red only after it: chase
the dyer or do the Malterre controls (the Point still asks the measures daily, only
the colour waits; it was +1 day and turned an order red the Monday after a Friday BL).
Client answer to a soumission +5 from the send; refusé par le client / coloris validé
to pass on stay +1 (decisions, not controls).
**A dyer line is delivered once every écru handed over came back dyed**
(`lib/ligne-sst-livree.ts`, the Point's v5 rule, shared): the API returns
`livree_le` (day of the last roll received), the line card prints « Livrée le … »
and its « Livraison » délai no longer turns red. The legacy `sstatut` « Terminé »
is written by nobody any more and cannot be the signal.

**A lot « En rame » is due with its line's délai (Vincent 2026-11-26)**, not three working days after the
« coloris validé » mail (an estimate of 2026-10-22): a bon de livraison on the last day of the délai is on time.
Its window and its chase day are the line's — from the bon de commande to the line's délai, pushed by what the
client took beyond its 5 days on that line's coloris answers (`tempsDesLignes` → `LotFait.tempsLigne`, the same
`sortie` the order's card expects the dyer on). So the lot and its order turn red the same day, on Suivi lots as
in the espace partenaire (`fenetreLot`). `RELANCE_J.en_rame` (3) is left for a lot whose line carries no délai.

**Order steps**: À envoyer · Attente délai (relance = `date_notif`, the only date
a person still moves) · En teinture (date shown = the earliest délai) ·
En contrôle (at least one RECEIVED lot open: it starts with the first reception,
Vincent 2026-11-03; a lot open before any reception (coloris soumis / validé, en rame,
reteinture) leaves the order « En traitement » on its délai; **no date and no colour on the order since
2026-11-03** (Vincent): each lot's control window turns IT red on Qualité › Suivi lots
(`urgenceLot`), the one place the work is done, and the daily Point asks the dyer's
measures; only écru still at the dyer (a solde) keeps the order on the dyer's délai.
The lot's own step — contrôle ennoblisseur / Malterre, soumissions, reprise — is
detailed on Suivi lots only) · back to En traitement once every lot is validated while écru is still at the
dyer (the « solde ») · À clôturer (every lot validated, nothing at the dyer) · Terminée.
**A lot in reprise sends the order back « En traitement »** (Vincent 2026-11-16, LIVA #1377, order 9061: lot
refused by the client, sent back, the order stayed « En contrôle » with nothing to do). The lot is at the dyer again,
so it no longer counts as « received and open »; **no « En reprise » order step** (same hand, same date as En
traitement; a coloris refused before the stenter already works this way). The order is chased on the délai of the
reworked lot's LINE (never an older delivered line's), and the API nulls that line's `livree_le`. **A reprise is a
delay, so the order turns red at once** on the délai of before, with the STANDARD wording (« Délai du 21/10
dépassé » on the card, « Dépassé de N jours : relancer » on the line): no reprise-specific text, the lot's « En
reprise » pill says why (Vincent 2026-11-16; a « repousser le délai » wording was built and dropped the same day).
The user pushes the line's délai: the usual report (motif pre-filled from the reprise's, imputable to choose); the
order then follows the new date. A line with a lot in reprise whose délai is not past prints a neutral « Reprise du
lot … » in its corner. **The list card no longer ends on « : relancer »** (Vincent 2026-11-16: a past délai says it
by itself) — « Délai du JJ/MM dépassé », Tricotage included. A lot in reprise beside a lot in control: « En contrôle », with the dyer's délai for the reprise.
The Point is unchanged (§5 « reprise : quand revient-il ? » reads the LOT's step).
**« Prochaines étapes » sits on top of the Info tab since 2026-11-16** (Vincent, both
menus: « this card gives the situation of the order at a glance », and Info is the tab
that opens by default; from 2026-11-10 it was on top of the Journal tab, which now
holds only « Ce qui a été fait »). One component, `ProchainesEtapes`, renders the
dyer's `CycleCard` or the knitter's `TricotageCard`. The bare « Relance » date field
that Info kept for orders without a cycle (Tricotage) is gone with it, and the header
save no longer sends `date_notif`: a date typed there moved the échéance with no
motif — « Repousser » on the card is the one way. Qualité › Suivi lots keeps its
card in its Journal tab (not decided).

**« Prochaines étapes » while « En traitement »** (Vincent 2026-11-11): a card « En traitement » with the dyer's
time from the bon de commande to the earliest open line's délai (J-N, gauge in working days, later lines named
« + 1 autre ligne au 26/11 »), also on a solde still at the dyer; `EtatCommande.traitement`. Its colour is the order's
own `urgenceCommande` (the list card's), never recomputed; no Ml (the line cards carry them).
Each open lot under it shows the Suivi lots card's segments (`EtatLot.fenetre` = `depuisEtape`: days at the step out of
the days it gets, 5 for the controls; same red / amber thresholds). **The line card's délai sits in its top-right corner**
(label + date on one line, ONE status line under it: « Livrée le », « Dépassé de N jours : relancer », « retard N j »),
never in the stat row, where its extra lines pushed the figures down.
**A coloris soumission at the client is the client's time, inside the dyer's délai** (Vincent 2026-11-11; measured on the
5 coloris soumissions since 2026-10-30: MATEL submits 2 to 8 working days before its délai and ships 1 to 2 days after the
OK). The gauge is a calendar of working days coloured by who held the hand (`calendrierTraitement`: sky = dyer, violet =
client answering, pale violet = what is left of its 5 days, `RELANCE_J.soumis`), read from the soumissions and answers
recorded, nothing typed. While the answer is waited the order's chase is the CLIENT's (`chasseTraitement`: main `client`,
relance = sent + 5 working days, « Réponse coloris : relancer le client »), never the dyer's délai. **Since 2026-11-27 the
chase restarts at each relance** (« Relancer le client » on Qualité › Suivi lots, an e-mail recorded in
`relance_soumission`: `relanceClientDue` = the latest of the send and the relances + 5 working days, the order neutral in
between; `AttenteClient.relanceLe`) — our relances move OUR chase only, the client's delay below still counts from the
send (`screen_notes.md` § 10). Working days beyond 5
are the client's own delay (`retardClient`): printed, and the date the dyer is expected slides by as much (`sortie`),
unless a report already moved the délai. Such a report is due to the **client** (third imputable of a LINE's report,
migration 0074, pre-filled in the line form), and its days are taken off the delay the dyer carries (`retardClientReports`).
**Revised 2026-12-09 (Vincent, MATEL order 9186)** — supersedes « beyond 5 » and « 5 working days » above:
(1) **the relance day is chosen once, at the send** (soumission, then each « Relancer le client »), proposed at
+ `RELANCE_J.soumis` (5, in code: a setting was built and dropped the same day, « ça complique »), at most
`RELANCE_CLIENT_MAX_J` = 10 working days, stored in `relance_prevue` of `soumission_lot` / `relance_soumission`
(migration 0114, NULL on older rows = the computed day) and never editable afterwards (« sinon ce serait une
manière d'enlever le rouge »); `relanceClientDue` reads it. (2) **ALL the client's wait is given back to the dyer**
(`AttenteClient` = du → au: the « coloris validé » mail, the reception if none, the answer on a refusal;
`retardClient` = every closed wait + the open one to today; `sortie` projects the open one to its relance day),
minus what reports already put on the délai (`reporteClient`, never twice). (3) **Answered but not yet passed on**
= ours (`chasseTraitement` main `nous`, relance = answer + `RELANCE_J.nous`). (4) The espace partenaire shows no
clock while the answer is waited (`fenetreCommande` null) and the order carries `attenteReponse`
(earliest lot's `soumisLe`, `reponseAttendueLe` = the chosen day). (5) Qualité de service judges the first promise
pushed by the client's wait days (`joursClient`). Known limit: a coloris refused then submitted again reads only
the latest send.
To do: Clients › Commandes still reads the whole slip as « Retard ennoblisseur ».
« En réception » existed 2026-10-30 → 11-02 and was merged into En contrôle (Vincent:
the most important move is a lot's control). The list's search tags are the order steps
only; the detail panel's « Lots en cours » (step pill, no date) link to Suivi lots.
The side panel shows no date but the délai question's « Relance » (while it is
asked): the délai is each LINE's, printed on its card, and a second copy in the
panel read as a different date (no « La main est à », no solde sentence either);
never typed on an ennoblissement order (the typed
`date_notif` field survives on Tricotage orders only).
The card's red / amber frame and the header counters follow the chase date
(`urgenceCommande`). Typed search keywords still match a lot step
(« tirelle », « soumis », « reprise »…); the tags offer order steps only. A client line's Ennoblissement tab shows the same step
(`LIBELLE_ETAPE_COMMANDE`), never the legacy line `sstatut`.

## Soumission Lot Client feature

End-to-end flow for sending a soumission to a client whose
`designation_client.soumettre = 1` for that ref_fini.

### Eligibility

A "lot" is eligible when:
1. A `stock_fini` row points back to this commande's lines
   (`IDref_commande_source IN (lines)`)
2. The roll is reserved to a client via the chain
   `stock_fini.IDligne_commande_client → ligne_commande_client → commande_client.IDclient`
3. `designation_client.soumettre = 1 AND archivé = 0` for that
   `(IDclient, IDref_fini)` pair

Lot key tuple: `(IDref_fini, IDColoris, lot, IDcommande_client)`.
Helper: `findEligibleLots(commandeId)` (exported from
`commandes-sous-traitant.ts` for the dump-soumission-pdf dev script).

### Endpoints (all under `/commandes-sous-traitant/:id/soumission/…`)

- `GET /lots-eligibles` — returns `{ lots: EligibleLot[] }` (frontend
  uses `length === 0` to hide the button, `length === 1` to skip the picker)
- `GET /pdf?ref_fini=&coloris=&lot=&commande_client=` — inline PDF preview
- `GET /email-defaults?…` — recipients (client contacts with
  `envoi_soumission = 1` pre-selected) + subject + body
- `POST /email` — sends + logs to `envoi_email` with `IDtype_doc = 15`,
  `notes = <lot string>`, `IDreference = commandeId` (matches the legacy
  WinDev convention so the legacy app reads our outgoing soumissions
  alongside its own)

### PDF

`apps/api/src/lib/pdf/SoumissionLotPdf.tsx` — one-page document built on
`MalterreDocument`. Layout mirrors the legacy WinDev report: reference
strip (Référence Client / Malterre / Coloris) → "Détails de la commande"
table → "Adresse de livraison" panel → "Soumission" table (Date /
Expéditeur / Destinataire / Lot ou Bain) → large empty
"Attacher l'échantillon ici" frame for the physical swatch.

Custom inline SVG icons in the file: `FabricRollIcon`, `PaletteIcon`.

Destinataire is auto-filled from the client's contact whose
`contact.envoi_soumission = 1` (same boolean already used by
`etudes-coloris.ts:701` for sst soumissions).

### Frontend

`SousTraitantsCommandes.tsx`:
- "Soumettre au client" button in `DetailHeader` (between Email + Modifier),
  gated on `eligibleLots.length > 0`. Send icon (lucide).
- `SoumissionLotPicker` dialog — modelled on the existing
  `AdressePickerDialog` (~line 3494). Shown only when 2+ lots are eligible;
  single-lot flow jumps straight to the email modal.
- Reuses `SendEmailDialog` with the soumission-specific endpoints. The
  `extraBody` field on `postEmail()` carries the lot params through
  to the server (lot params survive across recipient changes).

## Historique tab

Right-sidebar tab (4th tab, Clock icon) showing the commande's event
timeline. Backed by `GET /:id/historique`.

### Sources

- `envoi_email` rows where `IDtype_doc IN (13, 15)` AND
  `IDreference = commandeId`. (Type 14 = avis expedition is **excluded**
  — its `IDreference` is polymorphic and points to `expedition.IDexpedition`
  not commande_sous_traitant. See HFSQL rules.)
- `reponse_soumission` rows where `IDcommande_sous_traitant = id`. Each
  row is one client decision: `reponse = 1` (approved, green check) or
  `0` (rejected, red X), with `DATE` + `lot`.

### Linux iODBC quirk on this endpoint

`envoi_email` carries a `société` column with an accented identifier.
On Linux the iODBC bridge **cannot tokenize accented identifiers in a
SELECT column list**, so the handler branches on `IS_WINDOWS`: Windows
keeps the explicit column list, Linux falls back to `SELECT *` and lets
`fixEncoding` decode the row dict. Same pattern as `computePhase`'s
soumis-check. Symptom of forgetting: prod returns 500, dev (Windows)
works. See `apps/api/src/routes/commandes-sous-traitant.ts` historique
handler.

### Event grouping (envoi_email)

Multi-recipient sends produce one row per recipient (e.g. 4 MATEL
recipients of a single bon-de-commande email). The endpoint groups by
`(IDtype_doc, DATE truncated to the minute)` so the timeline shows one
event per real action. **Minute precision is intentional** — a send burst
can straddle the second boundary (e.g. timestamps `17:00:31.855 → :32.026`).

### Frontend types

`HistoriqueEvent` is a discriminated union:
- `{ kind: 'email', recipients[], notes (lot id), … }` — rendered by `EmailEventCard`
- `{ kind: 'reponse', reponse (0|1), lot, … }` — rendered by `ReponseEventCard`

`HISTORIQUE_EMAIL_META` maps `IDtype_doc → { label, icon, accent }`:
- 13 = "Bon de commande envoyé" (AtSign, blue)
- 14 = "Avis d'expédition envoyé" (Truck, cyan) — meta retained for a
  future expedition-chain wiring (sst lines → stock_fini → expedition)
- 15 = "Soumission au client" (Send, violet)

## Qualité verdict → roll cascade

The responsable qualité's verdict in **Qualité › Suivi Lots**
(`POST /suivi-lots/:id/etat`) cascades onto the lot's received rolls, keyed on
`stock_fini.IDref_commande_source = suivilot.IDligne_commande_sous_traitant AND
stock_fini.lot = suivilot.lot` (same key as the détail/pièces query):

- **Valider** (`IDetatLot = 3`) → rolls set to `IDetat_stock_fini = 3` (Validé).
- **Reprendre** (`IDetatLot = 2`) → opens a reprise (`lib/reprises.ts`, motif required): rolls set to `IDetat_stock_fini = 2` (En reprise) by `ouvrirReprise()`.
- Guard `IDetat_stock_fini <> 4` so an already-Expédié roll is never pulled
  backward. Best-effort: a cascade failure must not fail the recorded verdict.

Both directions cascade (added 2026-06-30; the Valider half was missing, leaving
rolls stuck "En Contrôle" after lot validation — fixed + back-filled 79 prod rolls).

## Reprise flow

**Since 2026-10-12 a reprise is data** (`lib/reprises.ts`, `screen_notes.md` § 4): the lot keeps the
dyer's number, « Reprendre » (Qualité › Suivi lots, the whole lot — the only way since LIVA #1384, 2026-11-20) opens a `reprise` row, the réception below closes it.

Multi-select fini rolls whose `IDetat_stock_fini = 2` ("En reprise") in
the Réception tab (only they can be ticked) → "Réceptionner la reprise (X)" button in the tab strip header →
opens `BatchReceptionDialog` in `mode='reprise'` (discriminated union):

- Pre-fills lot/poids/metrage/observations from the existing fini rows
- Submits PATCH per fini (not POST) with the edited values
- Resets `IDetat_stock_fini` back to `1` (En contrôle) server-side
- « Couper » works here too, under the STOCK numbering rule (#1135,
  `lib/roll-cut.ts`, decision 2026-10-06): the existing row keeps its numero
  (PATCH) and every other piece POSTs as a new `stock_fini` row with
  `numero_coupe_de` — the server gives it the next free `<base>-N`
  (`3571/1-2` cut → `3571/1-3`), the dialog only previews it — passing the
  original's `IDstock_ecru` / `IDColoris` / `IDmagasin`. Create mode
  (reception of an écru) keeps `<numero>-1`, `-2`, … as the legacy did.
- **Couper = pieces appended to the list (2026-10-06, Vincent; replaced the
  side-by-side « Couper en deux » toggle of 2026-07-02).** « Couper » on a
  roll inserts `<numero>-2` right after it (the roll becomes `-1`);
  « Ajouter une pièce » adds `-3`, … ; « Retirer la pièce » removes an added
  one (the last removal restores the roll's numero). Each piece is an
  ordinary wizard step with its OWN lot, poids, métrage, commentaire, défaut
  and Ml non facturés (the toggle shared notes and gave piece 2 no défaut).
  Piece 1 keeps the roll's id (its values and Tricobot's fill carry over),
  the others carry negative synthetic ids (`cuts` state, `buildSteps()`).
  **Weight: an orange warning, never a block**, when the pieces weigh more
  than the écru (reprise: than the roll) — editor line, preview weights and
  footer. Measured on the dev copy: 26 of 109 cut écru received since 2025
  had finis heavier than the écru, so a block would have refused one cut in
  four. **Tricobot cuts by himself** when the BL lists `<numero>-1`,
  `<numero>-2` (and no whole `<numero>`): one piece per BL line, in N
  order; a roll the person cut AFTER Tricobot read it whole is not scored
  as a misread poids / métrage.
- Tricobot works here too (added 2026-07-02): matches BL `num_piece`
  against the **fini** numeros (create mode matches écru numeros), and
  only non-empty BL values overwrite the pre-filled fields. The tricobot
  endpoint orders by PK ascending so when the same num_piece exists twice
  (original + corrected reprise BL) the newest row wins in the frontend's
  last-write map.

PATCH endpoint at `PATCH /:commandeId/lignes/:ligneId/pieces/fini/:stockFiniId`
accepts: `observations`, `observation_sst`, `numero`, `lot`, `poids`,
`metrage`, `IDetat_stock_fini`.

## PDF: Bon de commande sous-traitant

`apps/api/src/lib/pdf/CommandeSoustraitantPdf.tsx` — significantly
redesigned this session:

- Header: two-line yellow band ("BON DE COMMANDE" / "SOUS-TRAITANT N°X")
- Top right card combines délai de livraison + adresse de livraison
  (single bordered cell with internal divider)
- DÉSIGNATION column hierarchy: large primary-blue ref label →
  prominent coloris → designation subtitle → treatment chip pills →
  "OUVERT AU LARGE" comment (gray, MessageSquare icon, no frame) →
  POIDS/LAIZE/RENDEMENT chips on one line → ARTICLE INITIAL block
- Quantité prévue + Poids affecté + grand total bigger (11pt → 13pt
  grand). Top margin tightened (32pt → 16pt).
- "Stock à mettre en œuvre" moved to a **second logical Page**
  (`MalterreDocument.secondPage` prop, `paddingTop: 36`). Pieces
  chunked at `V2_CHUNK_SIZE = 17` so each chunk renders as a complete
  rounded-corner table that fits on its own physical page (with the
  section title on page 1 of secondPage).
- Lato Black quirk: ALL CAPS accented chars (À, É, Œ) render with
  detached diacritics under @react-pdf — strip accents from any
  uppercase title (e.g. "STOCK A METTRE EN OEUVRE").

`MalterreDocument` gained a `secondPage?: { paddingTop?, children }` prop
and a `PageFooter` helper extracted from the original single-page render.

## type_doc codes used by this screen

Legacy lookup `type_doc` (29 rows). Codes touched by ETM:
- `13` "commande sst" — bon de commande email to the ennoblisseur
- `15` "soumission" — sst → client soumission. `IDreference =
  commande_sous_traitant.IDcommande_sous_traitant`, `notes = <lot>`
- `27` "labo coloris" — étude-coloris demande (`etudes-coloris.ts`)

History: we briefly used `30` in one session before catching the legacy
`15` convention. The reverse migration is
`apps/api/src/scripts/migrate-revert-type-doc-30.ts` (idempotent — safe
to re-run in any environment that may have stale rows).

## LinkEcruDialog — picker scoped to sst magasin

The "+ Affecter" picker on the ennoblisseur drawer's Affectés tab only
shows `stock_ecru` rolls whose `IDmagasin = commande.IDsous_traitant`
(the magasin id space and the sous_traitant id space share the same
integer column; `stock_*.IDmagasin → sous_traitant.IDsous_traitant`).
Without this scope an operator could "affecter" rolls still physically
at Malterre, which the legacy workflow never permits — they have to
be transferred first. `LineContext.IDsous_traitant` carries the value
from `loadEnnoblisseurLineContext`; the dialog subtitle reads
`"N rouleaux disponibles chez <sst>"` so the scope is obvious.

## Fusionner — grouped rolls (LIVA #1149)

The dyer sometimes joins two (or more) écru pieces into ONE dyed roll; the BL
prints `3510/11+3510/2` with one weight and one length. In `BatchReceptionDialog`
(create mode only, and only when `PiecesPayload.fusion_disponible` is true):

- `groups: Record<leaderEcruId, memberIds[]>` — leader first, then the order
  the user (or the BL) named them. Members leave the wizard list; the leader's
  step edits the whole roll. `rolls` is derived from `baseRolls` + `groups`,
  `safeIndex` clamps the pointer when the list shrinks.
- Preview-list gestures: plain click = jump; **Ctrl/⌘+click** or the
  hover-revealed checkbox = merge that roll into the CURRENT step; **Maj+click**
  = merge the range between the current step and the clicked row (§44, the
  current step is the anchor). The merge is immediate — rows collapse, the
  header / footer counts follow — and « Séparer » (card button or the row's ✕)
  undoes it. A piece of a cut roll is never mergeable; merging drops any cut.
- Leader's card: `Merge` icon, numero = `mergedNumero(members)` (BL form when
  ≤ 20 chars, `3510/11+2` otherwise — `apps/web/src/lib/roll-merge.ts`, twin of
  the API's), subtitle `N pièces fusionnées : A + B · poids écru Σ`, weight
  pre-filled with the écru sum (MATEL's BL weights ARE the sums — exact on BL
  108968), one lot, one métrage.
- Tricobot: a `num_piece` with `+` whose every component is an écru of the
  batch forms the group itself (first printed piece leads) and fills the leader.
- Submit: one `POST /pieces/fini` with `numero`, `IDstock_ecru` = leader,
  `IDstock_ecru_sources` = all members. Server: every member affected to the
  line (400), none consumed (409 `ecru_deja_recu`), table present (503
  `fusion_indisponible`); inserts the fini, finds its id (`MAX` before / after),
  writes the `stock_fini_source` rows. `fetchPiecesPayload` returns
  `source_ecru_ids` / `source_numeros` per fini — the Réception card lists them,
  the Affectés tab locks every component.
- Elsewhere: `lib/fini-sources.ts` is the single owner of "consumed écru"
  (`consumedEcruIds`, `mergedComponentEcruIds`, `allConsumedEcruIds`), the cut
  copies the components onto the children, surteinture traces each component
  and deletes the link rows, the sst DELETE deletes them too, Suivi pièce and
  the Finis › Stock Provenance card (`composants`) walk the table.

⚠️ `stock_fini_source` is installed by copying `apps/api/hfsql/stock_fini_source.{fic,ndx}`
into the server's database folder and restarting the API — `CREATE TABLE`
through ODBC only writes a local file, and a connection lists the database's
files when it opens (see `hfsql_odbc.md` § Footguns). Columns:
`IDstock_fini_source` (PK, integer 8), `IDstock_fini` (integer 8),
`IDstock_ecru` (integer 8). Done on the dev server 2026-09-14. Until a server
has it, the API logs « grouped rolls disabled » at start and the dialog hides
the affordance.

## BatchReceptionDialog — completion gate + Suivant focus

The "Réceptionner N rouleaux" submit is disabled until every roll has a
non-empty `lot` AND `metrage > 0`. Footer shows `Total : X Ml` (live sum)
+ `K / N rouleaux complets` (amber when incomplete, muted when full).
`Précédent` / `Suivant` punt focus into the métrage input via a
`queueMicrotask(() => metrageInputRef.current?.focus().select())` —
runs after React commits the next row's value so `.select()` selects
the freshly-rendered string. `LabeledInput` accepts an optional
`inputRef?: React.Ref<HTMLInputElement>` for this kind of programmatic
focus.

## Tricoteur lines — « Affecté » is the knitter's running reception (LIVA #1138)

On a tricoteur line (`type = 1`) the detail endpoint's `nb_ecru_lies` /
`total_kg_ecru_lie` are aggregated over `stock_ecru.IDref_commande_source =
line id` — the écru the knitter has produced FOR the line (stamped when TRM
**ships** it, `handoverSets()` in `lib/trm-handover.ts` — the visitage writes 0;
until 2026-09-18 only the legacy « Expédier » stamped it, LIVA #1172 — or by
« Créer rouleau » for an external knitter) — instead of
`IDref_commande_affectation`, which is the ennoblisseur-side pointer and
stays the rule for type 2 / 0 lines. It is the same projection as the
drawer's Réception tab, so the card and the drawer never disagree.

The line card reuses the existing « Affecté » row (user decision 2026-09-10:
no separate « Reçu » row): `X kg · N rouleaux (P %)` with P = share of the
ordered kg — muted below 95 %, green inside ±5 %, red once over-delivered.
The totals footer's « kg affectés » follows automatically. The reception
dialog's success handler invalidates `['commande-sst', id]` so the row moves
with the drawer. The bon de commande PDF keeps its own `kgByLine` query and
is untouched.

## Dev-only "Faux envoi" send

`SendEmailDialog` shows a dashed amber "Faux envoi (dev)" button next to
Annuler / Envoyer when `import.meta.env.DEV` is true. It hardcodes
recipient to `vincent@etsmalterre.com` and sends `devSkipSend: true`,
which the server forwards as `dev_skip_send: true`. Backend gate:
`ALLOW_DEV_SKIP_SEND = process.env.NODE_ENV !== 'production'`. When
honoured, `getUserEmail` / PDF rendering / `sendMail` are all skipped
but `logEnvoiEmails` + the sstatut flip (or whatever side effects the
endpoint has) still run, so status transitions can be exercised in dev
without spamming real recipients. Prod builds ignore the flag.

## Tests (manual)

- Phase distribution probe: `apps/api/src/scripts/inspect-phase-distribution.ts`
- Soumission PDF dump: `apps/api/src/scripts/dump-soumission-pdf.ts`
  (uses exported `findEligibleLots` + `buildSoumissionLotPdfData`)
- Bon de commande PDF dump: `apps/api/src/scripts/dump-sst-pdf.ts`
