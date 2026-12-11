// Commandes sous-traitant — orders sent to subcontractors (knitters,
// dyers, makers). Phase 1 focuses on the **Ennoblisseur** (dyeing) flow:
// the order line references a `ref_ecru` greige reference + coloris, and
// the user can attach existing tombé-de-métier rolls (`stock_ecru`) to be
// sent to the dyer, then record the dyed rolls coming back (`stock_fini`).
//
// Mirrors the shape of `commandes-fil.ts` — every public concept here
// (header CRUD, line CRUD, status toggle, polymorphic ged docs, PDF,
// email) follows the same pattern. Differences are domain-specific:
//
// - Header status field is `est_soldee` BOOLEAN (0/1), not `etat` SMALLINT.
// - Per-line status is `sstatut` VARCHAR — Phase 1 maps the binary toggle
//   to the literal values `'En_Cours'` / `'Terminé'`. Other legacy values
//   (`Notification`, `Soumis_Au_Client`, …) are preserved on read but the
//   binary toggle never produces them.
// - `ligne_commande_sous_traitant.date_delai` preserves the **original**
//   delivery date the first time `date_livraison` is rescheduled. After
//   that, `date_delai` is frozen.
// - Yarn allocation (commande_fil's `stock_fil.IDref_fil_commande` pattern)
//   is replaced here by `stock_ecru.IDref_commande_affectation` and
//   `stock_fini.IDref_commande_source` — both pointing at
//   `IDligne_commande_sous_traitant`. Verified empirically against legacy
//   data by `inspect-pieces-flow.ts`.

import { bonificationReception } from '../lib/bonification.js'
import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import multer from 'multer'
import { renderToBuffer } from '@react-pdf/renderer'
import React from 'react'
import { query, queryRaw, fixEncoding } from '../lib/hfsql-auto.js'
import {
  RESERVATION_MISFIT_ERROR, ecruIdsOnDyeLine, findReservationMisfits, loadClientLineKeys, misfitMessage, reservationFitsDyeLine,
} from '../lib/reservation-teinture.js'
import {
  CommandeSoustraitantPdf,
  type CommandeSoustraitantPdfData,
} from '../lib/pdf/CommandeSoustraitantPdf.js'
import {
  SoumissionLotPdf,
  type SoumissionLotPdfData,
} from '../lib/pdf/SoumissionLotPdf.js'
import { sendMail } from '../lib/gmail.js'
import { getUserEmail } from '../lib/user-emails.js'
import { stripRtf, wrapRtf } from '../lib/rtf-utils.js'
import { formatCompositionLabel, type CompositionEcruRow } from '../lib/composition-label.js'
import { resolveSstAdresses } from '../lib/sst-adresses.js'
import { lieuxReception, receptionTricoteur } from '../lib/reception-tricoteur.js'
import { insertGedSst } from '../lib/ged-sst.js'
import { pickVal, readCol } from '../lib/accented-keys.js'
import { trmLinePrix } from '../lib/pricing-trm.js'
import { recalcLignePrix, hasTariffData, calcTarifSSTBreakdown, type PrixBreakdown } from '../lib/pricing-sst.js'
import { resolveSearch, type SearchHits } from '../lib/sst-search-cache.js'
import { consumedEcruIds, deleteFiniSources, insertFiniSources, loadFiniSources, probeFiniSourceTable, FiniSourceUnavailableError } from '../lib/fini-sources.js'
import { reserverPiecesTricotees } from '../lib/repartition-tricotage.js'
import { lectureTricotage } from '../lib/engagement-tricotage.js'
import { convertirPartsEnFil } from '../lib/parts-tricotage.js'
import { reservationsClient } from '../lib/reservations-client.js'
import { notesTricoteurParFini } from '../lib/notes-tricoteur.js'
import { horsRefParEcru, horsRefParFini, type FilHorsRef } from '../lib/hors-ref-trm.js'
import {
  loadActions,
  loadLineKeysForCommande,
  mentionTextsForCommande,
  mentionsByLine,
} from '../lib/actions-qualite.js'
import {
  IS_WINDOWS,
  esc,
  n,
  dateDigits as dateStr,
  addWorkingDays,
  STATUT_OPEN,
  STATUT_NON_ENVOYE,
  STATUT_ATTENTE_DELAI,
  isLineDone,
  lineStatutRank,
  sstDelaiSets,
  canNameAccented,
} from '../lib/sst-shared.js'
import { sstDeleteBlocker } from '../lib/sst-delete.js'
import { isRectiligneType, LINE_TYPE_RECTILIGNE } from '../lib/sst-line-kind.js'
import { etapeTricotage, etatsTricotage, familleOfTypeSst, parseFamille, tricoteurIds, type EtatTricotage, type SstFamille, type TricotagePhase } from '../lib/sst-tricotage.js'
import { aujourdhuiParis } from '../lib/echantillons.js'
import { calendrierTraitement, cleLot, delaiDepasse, etatCommande, joursOuvresDepuis, lireCommandesEnnoblissement, relanceChoisie, relanceDialogue, RELANCE_J, urgenceCommande, urgenceDemandeeDe, type EtapeCommande, type EtapeLot, type EtatCommande } from '../lib/cycle-ennoblissement.js'
import { raisonCommandeSst, tricobotAttend, type CompteurTricobotSst, type FaitsRaisonSst } from '../lib/raison-commande-sst.js'
import {
  loadRectiligneRefLabels,
  loadRectiligneColorisLabels,
  loadCompositionLabels,
  readRefRectiligneRow,
  normalizeRefRectiligne,
} from '../lib/rectiligne.js'
import { uniteLabel } from './expeditions.js'
import { userHasPermission } from '../lib/permissions.js'
import { isEffectiveAdmin } from '../lib/auth.js'
import { nomUtilisateur } from '../lib/stock-fini-mesures.js'
import { noterLot } from '../lib/journal-lot.js'
import { lireJournalCommandeSst, noterCommandeSst } from '../lib/journal-commande-sst.js'
import { journaliserEnvoiRc } from '../lib/rapport-controle-lot.js'
import { adressesDuClient, clientEnCopie, nomFichierRc, PHRASE_RC_SOUMISSION, PIECE_RC, rcPourSoumission, renderRapportControle } from '../lib/rc-soumission.js'
import { compteursParCommande, rouleauCorrige } from '../lib/agents/flux-ennoblisseur/saisies.js'
import { correctionsRouleau } from '../lib/agents/flux-ennoblisseur/reception-bl.js'
import { attendUnDelai, contexteMailRelanceDelai, DELAI_PREMIERE_DEMANDE_J, DelaiRefuse, mailRelanceDelai, noterDelaiRecu, noterRelance, ouvresEntre, plusOuvres, repousserEcheance } from '../lib/delai-sst.js'
import { contexteMailUrgence, demanderUrgence, GESTES_MAIL, joursReponseUrgence, leverUrgence, noterMailUrgence, noterReponseUrgence, refuserUrgence, refusUrgenceNouvelleLigne, texteMailUrgence, urgenceEnAttente, UrgenceRefusee, urgencesLignes, type UrgenceLigne } from '../lib/urgence-sst.js'
import { fermetures } from '../lib/delais-standards.js'
import { enregistrerRelanceRetard, retardDetail, mailRelanceRetard } from '../lib/relance-retard-sst.js'
import { retardDeLaCommande } from '../lib/relance-groupee-sst.js'
import { dateDeReference, enregistrerReportDelai, estUnReportDelai, lireReport, noterAvanceDelai, refusAvanceDelai, reportsDelaiParLigne, retardClientReports, retardDelai } from '../lib/report-delai-sst.js'
import { ecrireMlNonFactures, validerSaisie } from '../lib/ml-non-factures.js'
import { childNumero, cutBase, nextCutIndex } from '../lib/roll-cut.js'
import { normaliserLot, refusLotSuffixe, reprisesParRouleau, retourRouleau } from '../lib/reprises.js'
import { filEtmSql } from '../lib/fil-gere-etm.js'
import { lotsNonSoumissibles, type CommandeClientRef, type LotBloque } from '../lib/soumission-lots-bloques.js'
import { affectationsCommandeSst } from '../lib/affectations-sst.js'
import { enregistrerSoumission, naturesDemandees, NATURE_LIBELLE, type NatureSoumission } from '../lib/soumission-lot.js'
import { mpsPg } from '../lib/mps-pg.js'
import { valeurStab } from '../lib/stabilites.js'
import { jourDe, ligneLivreeLe } from '../lib/ligne-sst-livree.js'
import { freinteTricotage, filPourEcru, ecruPourFil } from '../lib/freinte-tricotage.js'
import { ecrireFichier } from '../lib/fichier-binaire.js'
import {
  couvertureLigne, ecrireAffectation, filsALancer, lotsLibres, messageFilNonCouvert, nomsFils, planLancement, rendreFilDesLignes, type PlanLancement,
} from '../lib/lancement-tricotage.js'

const upload = multer({ storage: multer.memoryStorage() })

/** Soumis-detection predicate that's safe on both Windows ODBC (accepts
 *  the accented `invalidé` column) and the Linux iODBC bridge (rejects it
 *  outright — the bridge can't tokenize accented identifiers, so the SQL
 *  must omit the column reference). On Linux the caller's WHERE clause
 *  drops the `invalidé` filter and falls back to a JS-level prune via
 *  `filterActiveSoumisRows`. */
const SOUMIS_INVALIDE_SQL_PREDICATE = IS_WINDOWS
  ? `AND (invalidé = 0 OR invalidé IS NULL)`
  : ''

/** JS-level filter that removes invalidated soumis rows from a result set
 *  that omitted the SQL predicate (Linux path). Reads `invalidé` through
 *  readCol(): the Linux bridge truncates the key, PostgreSQL unaccents it
 *  (`invalide` — an exact-key read missed it and invalidated soumissions
 *  still counted as soumis). Pass a SELECT * row set. */
function filterActiveSoumisRows<T extends Record<string, unknown>>(rows: T[]): T[] {
  return rows.filter((r) => {
    const flag = Number(readCol(r, 'invalidé') ?? 0)
    return flag === 0
  })
}

export const commandesSousTraitantRouter: RouterType = Router()

// ── Status string conventions ───────────────────────────
//
// Legacy `sstatut` values (count from production HFSQL):
//   "Terminé" 4616, "Notification" 1101, "En_Cours" 859, "Soumis_Au_Client"
//   259, "Non_Affecté" 186, "Attente_Delai" 128, "Delai_Expiré" 46,
//   "Non_Envoye" 18, "En_Contrôle" 15, "En_Création" 11, "A_Soumettre" 6,
//   "En_Reprise" 2.
// ETM wires three of them into a state machine:
//   - Non_Envoye      → line just created, bon de commande not sent yet
//   - Attente_Delai   → bon de commande sent (envoi_email IDtype_doc=13),
//                       waiting on the sst to confirm a delivery date
//   - En_Cours        → user edited date_livraison after the bon de
//                       commande was sent (sst has confirmed)
// Other legacy values (Notification, Non_Affecté, …) are preserved on read
// but never written from ETM; phase computation treats them as the
// generic "open / progressed" bucket alongside En_Cours.

// The `sstatut` state-machine constants (STATUT_*), `isLineDone`,
// `lineStatutRank`, and the pure SQL/date helpers (esc, n, dateStr,
// addWorkingDays, IS_WINDOWS) now live in `../lib/sst-shared.js` and are
// imported above so the Rapports endpoints can reuse them.

// ── Types ────────────────────────────────────────────────

interface CommandeSousTraitantHeader {
  IDcommande_sous_traitant: number
  IDsous_traitant: number
  IDadresse_sous_traitant: number | null
  IDadresse_livraison: number | null
  date_commande: string | null
  commentaire: string | null
  est_soldee: number | null
  IDdossier: number | null
  IDcommande_client: number | null
  date_notif: string | null
  IDligne_commande_client: number | null
  journal: string | null
}

// ── Helpers ──────────────────────────────────────────────

/** SQL literal for a user-supplied text value written to an HFSQL column.
 *
 *  Pure-ASCII values use a normal quoted literal (readable in logs).
 *  Values containing accented / non-ASCII characters are emitted as a hex
 *  literal `x'<bytes>'` instead: the Linux iODBC bridge corrupts raw
 *  multi-byte UTF-8 embedded in the SQL line — it desyncs the query
 *  pipeline and HFSQL then reports "string without end" parse errors
 *  (a reception with "tâche d'encre" in the observations 500'd this way).
 *  HFSQL text columns are ANSI/Latin-1 natively, so we encode the value
 *  to Latin-1 (Windows-1252) bytes; the hex literal is pure ASCII in
 *  transit and stores the exact bytes. Reads keep going through
 *  fixEncoding()/CONVERT as before. Smart punctuation that isn't in
 *  Latin-1 is degraded to ASCII; anything still out of range becomes '?'. */
function sqlText(value: string | null | undefined): string {
  const v = (value ?? '').toString()
  if (v === '') return "''"
  // Fast path: tab/CR/LF + printable ASCII → normal escaped literal.
  if (/^[\x09\x0A\x0D\x20-\x7E]*$/.test(v)) return `'${esc(v)}'`
  const ascii = v
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/ /g, ' ')
  const bytes = Buffer.from(
    Array.from(ascii, (ch) => {
      const c = ch.codePointAt(0) ?? 0x3F
      return c <= 0xFF ? c : 0x3F
    }),
  )
  return `x'${bytes.toString('hex')}'`
}

// ── Commande lifecycle helpers ───────────────────────────

async function loadCommandeSoldee(commandeId: number): Promise<number | null> {
  const rows = await query<{ est_soldee: number | null }>(
    `SELECT est_soldee FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${commandeId}`,
  )
  if (rows.length === 0) return null
  return rows[0].est_soldee ?? 0
}

async function loadCommandeIdForLine(lineId: number): Promise<number | null> {
  const rows = await query<{ IDcommande_sous_traitant: number }>(
    `SELECT IDcommande_sous_traitant FROM ligne_commande_sous_traitant WHERE IDligne_commande_sous_traitant = ${lineId}`,
  )
  if (rows.length === 0) return null
  return Number(rows[0].IDcommande_sous_traitant) || null
}

function refuseIfTerminee(res: Response, est_soldee: number | null): boolean {
  if (est_soldee === 1) {
    res.status(409).json({
      error: 'commande_terminee',
      message: 'Commande terminée — réouvrir la commande pour modifier les lignes.',
    })
    return true
  }
  return false
}

/** Phase keyword → SstPhase override for the search bar smart filter.
 *  Matches are accent-stripped and lowercased. The simplified toggle bar
 *  only exposes open / terminee / all, so this is how the operator drills
 *  into a specific sub-phase ("rep", "soum", "dela", "term", …).
 *
 *  Order matters: when an input is ambiguous (e.g. "en c" matches both
 *  "en cours" and "en controle"), the FIRST entry wins. Listed roughly
 *  by frequency so the common case is one keystroke away. */
const PHASE_KEYWORD_ALIASES: Array<[string, SstPhase]> = [
  ['en cours', 'en_cours'],
  ['en controle', 'en_controle'],
  ['controle', 'en_controle'],
  ['en reprise', 'en_reprise'],
  ['reprise', 'en_reprise'],
  ['attente delai', 'attente_delai'],
  ['attente', 'attente_delai'],
  ['delai', 'attente_delai'],
  ['non envoye', 'non_envoye'],
  ['envoye', 'non_envoye'],
  ['soumis', 'soumis'],
  ['terminee', 'terminee'],
  ['termine', 'terminee'],
  ['soldee par trm', 'trm_soldee'],
  ['soldee', 'trm_soldee'],
]

/** Same smart filter on Sous-traitants › Tricotage, over its own statuses
 *  (lib/sst-tricotage.ts). « Non envoyé » reads « À envoyer » there. */
const PHASE_KEYWORD_ALIASES_TRICOTAGE: Array<[string, SstPhase]> = [
  ['en tricotage', 'en_tricotage'],
  ['tricotage', 'en_tricotage'],
  ['fil a affecter', 'fil_a_affecter'],
  ['affecter', 'fil_a_affecter'],
  ['a lancer', 'a_lancer'],
  ['lancer', 'a_lancer'],
  ['soldee par trm', 'trm_soldee'],
  ['soldee', 'trm_soldee'],
  ['terminee', 'terminee'],
  ['termine', 'terminee'],
  ['a envoyer', 'non_envoye'],
  ['envoyer', 'non_envoye'],
  ['attente delai', 'attente_delai'],
  ['attente', 'attente_delai'],
  ['delai', 'attente_delai'],
]

function normalizePhaseQuery(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

/** Returns the matching phase if the user's query (a) is at least 3
 *  characters (avoids false positives on 1-2 char typeahead), AND (b)
 *  either prefixes one of the alias strings ("rep" → "reprise") or
 *  appears as a substring inside one ("dela" → "attente delai", "trole"
 *  → "en controle"). Prefix is tried first since it produces more
 *  intuitive results when both could apply. */
function matchPhaseKeyword(q: string, famille: SstFamille | null = null): SstPhase | null {
  if (!q) return null
  const norm = normalizePhaseQuery(q)
  if (norm.length < 3) return null
  const aliases = famille === 'tricotage' ? PHASE_KEYWORD_ALIASES_TRICOTAGE : PHASE_KEYWORD_ALIASES
  for (const [kw, phase] of aliases) {
    if (kw.startsWith(norm)) return phase
  }
  for (const [kw, phase] of aliases) {
    if (kw.includes(norm)) return phase
  }
  return null
}

/** Whether a bon de commande email (envoi_email IDtype_doc=13) has been
 *  logged for this commande. Drives the initial sstatut on line creation:
 *  fresh commande → Non_Envoye; lines added after the bon de commande was
 *  already sent → Attente_Delai. */
async function hasBonDeCommandeBeenSent(commandeId: number): Promise<boolean> {
  const rows = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM envoi_email
     WHERE IDtype_doc = 13 AND IDreference = ${commandeId}`,
  )
  return Number(rows[0]?.n) > 0
}

/** Flip est_soldee to 1 when every line is in the done state. */
async function maybeAutoCloseCommande(commandeId: number): Promise<void> {
  const lines = await query<{ sstatut: string | null }>(
    `SELECT sstatut FROM ligne_commande_sous_traitant WHERE IDcommande_sous_traitant = ${commandeId}`,
  )
  if (lines.length === 0) return
  if (!lines.every((l) => isLineDone(l.sstatut))) return
  await query(
    `UPDATE commande_sous_traitant SET est_soldee = 1 WHERE IDcommande_sous_traitant = ${commandeId} AND est_soldee = 0`,
  )
}

/** Look up the type label for a sous-traitant — used to gate ennoblisseur features. */
async function loadSousTraitantType(IDsous_traitant: number): Promise<{ IDtype_sst: number; type: string | null } | null> {
  const rows = await query<{ IDtype_sst: number; type: unknown }>(
    `SELECT st.IDtype_sst, CONVERT(ts.type USING 'UTF-8') AS type
     FROM sous_traitant st
     LEFT JOIN type_sst ts ON st.IDtype_sst = ts.IDtype_sst
     WHERE st.IDsous_traitant = ${IDsous_traitant}`,
  )
  if (rows.length === 0) return null
  const r = rows[0]
  let typeStr: string | null = null
  if (r.type instanceof ArrayBuffer) typeStr = Buffer.from(r.type).toString('utf8')
  else if (typeof r.type === 'string') typeStr = r.type
  return { IDtype_sst: Number(r.IDtype_sst) || 0, type: typeStr }
}

// ── ETM ↔ TRM bridge helpers ─────────────────────────────
//
// Two-company shared DB: ETM (this app, IDsociete=1, sst ledger) and TRM
// (Tricotage Malterre, IDsociete=2, client ledger; ETM is its IDclient=1,
// the sister knitter on IDsous_traitant=1). The auto-mirror logic
// (commande_client + line back-pointers via IDcommande_ETM / IDligne_commande_ETM)
// is SPECIFIC to the sister-company relationship. Other tricoteur
// sous-traitants (JERSEY DE LA BUCHE, MAILL'TUB, AET — IDtype_sst=1 but
// IDsous_traitant != 1) are external suppliers; they get the standard
// sous-traitant workflow without any cross-ledger mirror. Reception of
// their rolls happens via the regular legacy paths, not via the
// IDref_commande_source stamp TRM's app applies.
//
// Full spec in memory [[project-etm-trm-bridge]].

/** Identity of the sister-company knitter. Hardcoded as IDsous_traitant=1
 *  in the legacy DB. If TRM is ever rekeyed, this is the single point of
 *  update; do not scatter "= 1" comparisons through the file. */
export const TRICOTAGE_MALTERRE_ID = 1

/** True if the commande_sst's sous-traitant has IDtype_sst=1 (Tricoteur).
 *  Used to default line.type / unite / prix for ANY tricoteur — including
 *  external ones — because those defaults aren't TRM-specific. */
async function isTricoteurSst(sstId: number): Promise<boolean> {
  const r = await query<{ IDtype_sst: number | null }>(
    `SELECT st.IDtype_sst FROM commande_sous_traitant cst
     JOIN sous_traitant st ON st.IDsous_traitant = cst.IDsous_traitant
     WHERE cst.IDcommande_sous_traitant = ${sstId}`,
  )
  return Number(r[0]?.IDtype_sst) === 1
}

/** True iff the commande_sst targets Tricotage Malterre (the sister
 *  company). This is the gate that activates the TRM mirror — NOT
 *  `isTricoteurSst`, which would catch external tricoteurs too. */
async function isTricotageMalterreSst(sstId: number): Promise<boolean> {
  const r = await query<{ IDsous_traitant: number | null }>(
    `SELECT IDsous_traitant FROM commande_sous_traitant
     WHERE IDcommande_sous_traitant = ${sstId}`,
  )
  return Number(r[0]?.IDsous_traitant) === TRICOTAGE_MALTERRE_ID
}

/** Return the TRM-side IDcommande_client mirroring this ETM sst, or null. */
async function getTrmMirror(sstId: number): Promise<number | null> {
  const r = await query<{ IDcommande_client: number }>(
    `SELECT IDcommande_client FROM commande_client WHERE IDcommande_ETM = ${sstId}`,
  )
  return r.length === 0 ? null : Number(r[0].IDcommande_client) || null
}

/** Return the TRM-side IDligne_commande_client mirroring this ETM sst line. */
async function getTrmMirrorLine(sstLineId: number): Promise<number | null> {
  const r = await query<{ IDligne_commande_client: number }>(
    `SELECT IDligne_commande_client FROM ligne_commande_client WHERE IDligne_commande_ETM = ${sstLineId}`,
  )
  return r.length === 0 ? null : Number(r[0].IDligne_commande_client) || null
}

/** Next numero sequence for the TRM ledger (IDsociete=2). Legacy data has
 *  gaps (one observed between 2792 and 2794), so MAX+1 matches the legacy
 *  allocator. Concurrent POSTs in the same tick can collide — the caller
 *  retries up to 3 times. */
async function nextTrmNumero(): Promise<number> {
  const r = await query<{ m: number | null }>(
    `SELECT MAX(numero) AS m FROM commande_client WHERE IDsociete = 2`,
  )
  return (Number(r[0]?.m) || 0) + 1
}

/** ref_ecru.prix for a given IDref_ecru — used to default tricoteur line
 *  prix on the ETM side AND mirror it on the TRM cc side. Returns 0 if
 *  the ref is unknown or has no price set. */
async function loadRefEcruPrix(IDref_ecru: number): Promise<number> {
  if (!(IDref_ecru > 0)) return 0
  const r = await query<{ prix: number | null }>(
    `SELECT prix FROM ref_ecru WHERE IDref_ecru = ${IDref_ecru}`,
  )
  return Number(r[0]?.prix) || 0
}

/** ref_ecru.reference for a given IDref_ecru, for the ref_client display
 *  string on the TRM cc. Returns '' on miss. */
async function loadRefEcruReference(IDref_ecru: number): Promise<string> {
  if (!(IDref_ecru > 0)) return ''
  const r = await query<{ reference: string | null }>(
    `SELECT reference FROM ref_ecru WHERE IDref_ecru = ${IDref_ecru}`,
  )
  return (r[0]?.reference ?? '').toString().trim()
}

/** Rebuild `commande_client.ref_client = "commande <sstId>, <ref1>, <ref2>, …"`
 *  by reading all cc lines' IDreference values and resolving to ref_ecru.reference.
 *  Matches legacy convention from sample cc 6885 ("commande 8582, 029"). */
async function refreshTrmRefClient(sstId: number, mirrorId: number): Promise<void> {
  const lines = await query<{ IDreference: number | null; type_kind: number | null }>(
    `SELECT IDreference, TYPE AS type_kind FROM ligne_commande_client WHERE IDcommande_client = ${mirrorId}`,
  )
  // Each line's reference in its own catalog: a rectiligne line (type 4)
  // names its ref_rectiligne, never the ref_ecru that shares its id.
  const rectiIds = lines.filter((l) => isRectiligneType(l.type_kind)).map((l) => Number(l.IDreference) || 0)
  const ids = Array.from(new Set(
    lines.filter((l) => !isRectiligneType(l.type_kind)).map((l) => Number(l.IDreference) || 0).filter((x) => x > 0),
  ))
  let refsStr = ''
  if (ids.length > 0 || rectiIds.some((x) => x > 0)) {
    const r = ids.length > 0
      ? await query<{ IDref_ecru: number; reference: string | null }>(
        `SELECT IDref_ecru, reference FROM ref_ecru WHERE IDref_ecru IN (${ids.join(',')})`,
      )
      : []
    const fixed = await fixEncoding(r, 'ref_ecru', 'IDref_ecru', ['reference'])
    const rectiRefs = await loadRectiligneRefLabels(rectiIds)
    // Preserve the line insertion order from the previous query.
    const refByLine = new Map<number, string>()
    for (const row of fixed as any[]) refByLine.set(Number(row.IDref_ecru), (row.reference ?? '').toString().trim())
    const labels: string[] = []
    for (const l of lines) {
      const id = Number(l.IDreference) || 0
      const lbl = isRectiligneType(l.type_kind) ? rectiRefs.get(id)?.reference : refByLine.get(id)
      if (lbl) labels.push(lbl)
    }
    refsStr = labels.length > 0 ? `, ${labels.join(', ')}` : ''
  }
  const refClient = `commande ${sstId}${refsStr}`
  await query(
    `UPDATE commande_client SET ref_client = '${esc(refClient)}' WHERE IDcommande_client = ${mirrorId}`,
  )
}

/**
 * A rectiligne line (type 4 — cols / bandes, LIVA #1185) is only ever ordered
 * from Tricotage Malterre, the one knitter with the flat-bed machine, and must
 * name an existing reference and one of ITS coloris. Returns the reference's
 * unit and price (the legacy defaulted the line price from
 * ref_rectiligne.prix), or the 400 body to send.
 */
async function checkRectiligneLine(
  sstId: number,
  refId: number,
  colorisId: number,
): Promise<{ ok: true; unite: number; prix: number } | { ok: false; error: string; message: string }> {
  if (!(await isTricotageMalterreSst(sstId))) {
    return { ok: false, error: 'rectiligne_trm_uniquement', message: 'Les cols et bandes (rectiligne) se commandent uniquement à Tricotage Malterre.' }
  }
  const row = refId > 0 ? await readRefRectiligneRow(refId) : null
  if (!row) return { ok: false, error: 'reference_rectiligne_inconnue', message: 'Choisissez une référence rectiligne.' }
  const ref = normalizeRefRectiligne(row)
  if (colorisId > 0) {
    const c = await query<{ IDref_rectiligne: number }>(
      `SELECT IDref_rectiligne FROM coloris_rectiligne WHERE IDcoloris_rectiligne = ${colorisId}`,
    )
    if (Number(c[0]?.IDref_rectiligne) !== refId) {
      return { ok: false, error: 'coloris_rectiligne_invalide', message: "Ce coloris n'appartient pas à la référence choisie." }
    }
  }
  return { ok: true, unite: ref.unite || 4, prix: ref.prix }
}

/** Every sst line names its coloris (LIVA #1215): without one, the Stock fil
 *  drawer had no composition to pick from and took the union of every
 *  coloris of the écru, asking for grey yarn on an écru/écru order.
 *  Returns true (and sets a 400) when `colorisId` is empty. */
export function refuseIfNoColoris(res: Response, colorisId: number): boolean {
  if (colorisId > 0) return false
  res.status(400).json({ error: 'coloris_requis', message: 'Choisissez un coloris pour cette ligne.' })
  return true
}

/** Returns true (and sets a 409 JSON response) if any ordre_fabrication
 *  is linked to this cc line — meaning TRM has started production and the
 *  line cannot be safely removed from ETM. */
async function refuseIfTrmHasOFs(res: Response, ccLineId: number): Promise<boolean> {
  const r = await query<{ n: number | null }>(
    `SELECT COUNT(*) AS n FROM ordre_fabrication WHERE IDligne_commande_client = ${ccLineId}`,
  )
  const n = Number(r[0]?.n) || 0
  if (n > 0) {
    res.status(409).json({
      error: 'trm_production_started',
      message: 'Cette ligne ne peut pas être supprimée : Tricotage Malterre a déjà démarré la production.',
    })
    return true
  }
  // A line already on a TRM avis — cols / bandes delivered by count leave no
  // OF behind (#1381) — must keep existing: the avis and its invoice name it.
  const le = await query<{ n: number | null }>(
    `SELECT COUNT(*) AS n FROM ligne_expedition WHERE IDligne_commande_client = ${ccLineId}`,
  )
  if ((Number(le[0]?.n) || 0) > 0) {
    res.status(409).json({
      error: 'trm_production_started',
      message: 'Cette ligne ne peut pas être supprimée : Tricotage Malterre a déjà livré des pièces dessus.',
    })
    return true
  }
  return false
}

// ── Knit-order creation (used by the client-line Tricotage tab) ──
// Mirrors the legacy "Commande de Tricotage Malterre" modal generalized to any
// tricoteur: one commande at the knitter with a single tricoteur line.
// Template validated against legacy-created cst 8582: sst default addresses,
// empty RTF commentaire, line type=1 / unite=1 / empty dates. Statut and the
// cross-ledger mirror depend on the knitter:
//  - Tricotage Malterre (sister company): sstatut Attente_Delai (no
//    bon-de-commande step) + TRM commande_client mirror.
//  - External tricoteurs: sstatut Non_Envoye (standard workflow — the bon de
//    commande is sent from the Sous-traitants screen) and NO mirror.
// Prix follows the ETM tricoteur convention (trmLinePrix — applies to ALL
// type=1 knitters) instead of legacy's sst-side 0.

export interface KnitOrderResult {
  IDcommande_sous_traitant: number
  IDligne_commande_sous_traitant: number
  prix: number
  mirror_status: 'created' | 'failed' | 'skipped'
}

export async function createKnitOrder(opts: {
  sstId: number
  ecruRefId: number
  coloriEcruId: number
  quantiteKg: number
  /** YYYYMMDD; defaults to today. */
  dateCommande?: string
  /** The order goes out « en urgence » (lib/urgence-sst.ts): the date wished, never the knitter's
   *  délai — the line stays in Attente_Delai until it answers. Absent = no date asked at all. */
  urgence?: { dateSouhaitee: string; note?: string; par: { id: number; nom: string | null } }
}): Promise<KnitOrderResult> {
  const sstId = opts.sstId
  const isTrm = sstId === TRICOTAGE_MALTERRE_ID
  const dateCmd = dateStr(opts.dateCommande) || dateStr(new Date().toISOString().slice(0, 10))

  // The knitter's default addresses (legacy modal uses them for both header
  // fields — adresse 777 on the TRM reference commande). Shared resolver,
  // lib/sst-adresses.ts.
  const { principal: adrId, livraison: adrLivId } = await resolveSstAdresses(sstId)

  await query(
    `INSERT INTO commande_sous_traitant
     (IDsous_traitant, date_commande, est_soldee, commentaire, journal,
      IDadresse_sous_traitant, IDadresse_livraison, IDdossier, IDcommande_client, IDligne_commande_client)
     VALUES (${sstId}, '${dateCmd}', 0, '${esc(wrapRtf(''))}', '',
             ${adrId}, ${adrLivId}, 0, 0, 0)`,
  )
  const hdr = await query<{ IDcommande_sous_traitant: number }>(
    `SELECT IDcommande_sous_traitant FROM commande_sous_traitant
      WHERE IDsous_traitant = ${sstId} ORDER BY IDcommande_sous_traitant DESC`,
  )
  const cmdId = Number(hdr[0]?.IDcommande_sous_traitant) || 0
  if (cmdId <= 0) throw new Error('Header insert lookup failed')

  // Mirror header on the TRM ledger — sister company only (numero allocator
  // with collision retry, same pattern as the standard POST '/').
  let mirrorStatus: 'created' | 'failed' | 'skipped' = isTrm ? 'failed' : 'skipped'
  if (isTrm) {
    try {
      let inserted = false
      let lastErr: unknown = null
      for (let attempt = 0; attempt < 3 && !inserted; attempt++) {
        const numero = await nextTrmNumero()
        try {
          await query(
            `INSERT INTO commande_client
             (IDclient, IDsociete, IDcommande_ETM, numero, date_commande,
              IDadresse_livraison, IDadresse_facturation, IDmode_paiement, IDecheance,
              ref_client, commentaire, est_soldee, remise, donation,
              attente_paiement, frais_port, IDdossier)
             VALUES (1, 2, ${cmdId}, ${numero}, '${dateCmd}',
                     1, 1, 3, 2,
                     'commande ${cmdId}', '', 0, 0, 0,
                     0, 0, 0)`,
          )
          inserted = true
        } catch (e) { lastErr = e }
      }
      if (!inserted) throw lastErr ?? new Error('mirror insert failed after 3 attempts')
      mirrorStatus = 'created'
    } catch (e) {
      console.error('[trm-bridge] mirror CREATE failed for knit order', cmdId, e)
    }
  }

  // Tricoteur line — prix via the ETM cost model (see pricing-trm.ts).
  const prix = await trmLinePrix(opts.ecruRefId, opts.quantiteKg)
  const statut = isTrm ? STATUT_ATTENTE_DELAI : STATUT_NON_ENVOYE
  await query(
    `INSERT INTO ligne_commande_sous_traitant
     (IDcommande_sous_traitant, type, IDreference, IDColoris, quantite, unite, prix,
      date_livraison, date_delai, sstatut, commentaire)
     VALUES (${cmdId}, 1, ${opts.ecruRefId}, ${opts.coloriEcruId}, ${n(opts.quantiteKg)}, 1, ${n(prix)},
             '', '', '${statut}', '')`,
  )
  const lineRows = await query<{ IDligne_commande_sous_traitant: number }>(
    `SELECT IDligne_commande_sous_traitant FROM ligne_commande_sous_traitant
      WHERE IDcommande_sous_traitant = ${cmdId} ORDER BY IDligne_commande_sous_traitant DESC`,
  )
  const lineId = Number(lineRows[0]?.IDligne_commande_sous_traitant) || 0
  if (lineId <= 0) throw new Error('Line insert lookup failed')
  if (opts.urgence) {
    await demanderUrgence({
      idcommande: cmdId, idligne: lineId, dateSouhaitee: opts.urgence.dateSouhaitee, note: opts.urgence.note,
      par: opts.urgence.par, aujourdhui: todayIso(),
    })
  }

  // Mirror line on the TRM cc (lowercase IDcolori quirk preserved).
  if (mirrorStatus === 'created') {
    try {
      const mirrorId = await getTrmMirror(cmdId)
      if (mirrorId == null) throw new Error('mirror cc not found')
      await query(
        `INSERT INTO ligne_commande_client
         (IDcommande_client, IDligne_commande_ETM, TYPE, IDreference, IDcolori,
          quantite, unite, prix, poids, date_livraison, commentaire)
         VALUES (${mirrorId}, ${lineId}, 1, ${opts.ecruRefId}, ${opts.coloriEcruId},
                 ${n(opts.quantiteKg)}, 1, ${n(prix)}, 0, '', '')`,
      )
      await refreshTrmRefClient(cmdId, mirrorId)
    } catch (e) {
      console.error('[trm-bridge] LINE CREATE mirror failed for knit order', cmdId, 'line', lineId, e)
      mirrorStatus = 'failed'
    }
  }

  return { IDcommande_sous_traitant: cmdId, IDligne_commande_sous_traitant: lineId, prix, mirror_status: mirrorStatus }
}

// ── Validation schemas ───────────────────────────────────

const commandeBody = z.object({
  IDsous_traitant: z.number().int().positive(),
  date_commande: z.string().optional(),
  IDadresse_sous_traitant: z.number().int().nonnegative().optional(),
  IDadresse_livraison: z.number().int().nonnegative().optional(),
  commentaire: z.string().optional(),
  journal: z.string().optional(),
  date_notif: z.string().optional(),
  est_soldee: z.number().int().min(0).max(1).optional(),
})

const ligneBody = z.object({
  type: z.number().int().optional(),
  IDreference: z.number().int().nonnegative().optional(),
  IDColoris: z.number().int().nonnegative().optional(),
  quantite: z.number().optional(),
  unite: z.number().int().optional(),
  prix: z.number().optional(),
  date_livraison: z.string().optional(),
  sstatut: z.string().optional(),
  commentaire: z.string().optional(),
  /** A new knitting line passed « en urgence » (lib/urgence-sst.ts): the date wished. */
  urgence: z.object({
    date_souhaitee: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    note: z.string().max(1000).optional(),
  }).optional(),
})

/** Tricotage Malterre gives its délai itself, on its own screen (TRM Clients ›
 *  Commandes, `PUT /commandes-trm/lignes/:id/delai` writes both ledgers): ETM
 *  types no date on it (Vincent 2026-11-16 — half the « engagements » of TRM had
 *  been typed by ETM). The one date ETM may ask is an urgency's. */
const MESSAGE_DELAI_PAR_TRM = 'Le délai d’une commande chez Tricotage Malterre est donné par TRM, depuis son écran Commandes. Pour la presser, passez la ligne en urgence.'

// ── Lookups ──────────────────────────────────────────────

commandesSousTraitantRouter.get('/lookups/sous-traitants', async (req: Request, res: Response) => {
  try {
    const typeFilter = String(req.query.type ?? '').trim().toLowerCase()
    // Joining sous_traitant with type_sst + CONVERT() in one query collapses
    // the result set to a single row in HFSQL ODBC (likely a quirk with the
    // reserved-word column `type`). Split into two queries and merge in JS.
    // Note: do NOT CONVERT(tel) here — it silently truncates the result
    // set in HFSQL ODBC (suspect: empty/non-text values choke the CONVERT
    // function in this driver). `tel` is plain digits + spaces, no accents,
    // so it doesn't need decoding anyway.
    const rows = await query<{ IDsous_traitant: number; nom: unknown; tel: unknown; IDtype_sst: number | null }>(
      `SELECT IDsous_traitant,
              CONVERT(nom USING 'UTF-8') AS nom,
              tel,
              IDtype_sst
       FROM sous_traitant
       WHERE est_visible = 1
       ORDER BY nom`,
    )
    const decode = (v: unknown): string | null => {
      if (v instanceof ArrayBuffer) return Buffer.from(v).toString('utf8')
      if (typeof v === 'string') return v
      return null
    }
    const typeMap = new Map<number, string>()
    const tsRows = await query<{ IDtype_sst: number; v: unknown }>(
      `SELECT IDtype_sst, CONVERT(type USING 'UTF-8') AS v FROM type_sst`,
    )
    for (const t of tsRows) {
      const lbl = decode((t as any).v)
      if (lbl !== null) typeMap.set(Number(t.IDtype_sst), lbl)
    }
    const decoded = rows.map((r) => ({
      IDsous_traitant: Number(r.IDsous_traitant),
      nom: decode(r.nom),
      tel: decode(r.tel),
      IDtype_sst: r.IDtype_sst,
      type: r.IDtype_sst ? typeMap.get(Number(r.IDtype_sst)) ?? null : null,
    }))
    const filtered = typeFilter
      ? decoded.filter((r) => (r.type ?? '').toLowerCase().includes(typeFilter))
      : decoded
    res.json(filtered)
  } catch (err) {
    console.error('Error fetching sous-traitants lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesSousTraitantRouter.get('/lookups/adresses', async (req: Request, res: Response) => {
  try {
    const sid = parseInt(String(req.query.sous_traitant ?? ''), 10)
    if (isNaN(sid)) { res.status(400).json({ error: 'sous_traitant query parameter required' }); return }

    const rows = await query(
      `SELECT * FROM adresse WHERE IDsous_traitant = ${sid} AND (est_visible IS NULL OR est_visible = 1) ORDER BY est_defaut DESC, IDadresse`,
    )
    const fixed = await fixEncoding(rows, 'adresse', 'IDadresse', [
      'nom',
      'adresse1',
      'adresse2',
      'adresse3',
      'ville',
      'pays',
      'commentaire',
    ])
    res.json(fixed)
  } catch (err) {
    console.error('Error fetching adresses lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Phase 1: ref_ecru + colori_ecru pairs for the line picker (ennoblisseur flow).
// Two flat queries are merged in JS — JOINs in HFSQL ODBC sometimes truncate
// the result set (the same quirk we hit on sous_traitant + type_sst).
commandesSousTraitantRouter.get('/lookups/refs-ecru', async (_req: Request, res: Response) => {
  try {
    const refRows = await query<{ IDref_ecru: number; reference: string | null }>(
      `SELECT IDref_ecru, reference FROM ref_ecru ORDER BY reference`,
    )
    const fixedRefs = await fixEncoding(refRows, 'ref_ecru', 'IDref_ecru', ['reference'])

    const coloriRows = await query<{ IDcolori_ecru: number; IDref_ecru: number; reference: string | null }>(
      `SELECT IDcolori_ecru, IDref_ecru, reference FROM colori_ecru ORDER BY reference`,
    )
    const fixedColoris = await fixEncoding(coloriRows, 'colori_ecru', 'IDcolori_ecru', ['reference'])

    const refLabel = new Map<number, string>()
    for (const r of fixedRefs) refLabel.set(r.IDref_ecru, r.reference ?? '')

    res.json(
      fixedColoris.map((c) => ({
        IDref_ecru: Number(c.IDref_ecru),
        IDcolori_ecru: Number(c.IDcolori_ecru),
        ref_ecru: refLabel.get(Number(c.IDref_ecru)) ?? '',
        colori_reference: c.reference ?? '',
      })),
    )
  } catch (err) {
    console.error('Error fetching refs-ecru lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** `?garder=12,34` — the references already on the order's lines: a line
 *  picker never OFFERS an archived reference (an abandoned industrial trial is
 *  one, LIVA #1370), but keeps the ones a line already carries so they still
 *  show in the form. */
function idsGardes(req: Request): Set<number> {
  return new Set(String(req.query.garder ?? '').split(',').map((x) => parseInt(x, 10)).filter((x) => x > 0))
}
const estArchivee = (r: Record<string, unknown>) => Number(pickVal(r, /^archiv/i)) === 1

// Flat ref_ecru list for the tricoteur line picker. Distinct from
// `/lookups/refs-ecru` (which produces (ref_ecru, colori_ecru) pairs for
// the ennoblisseur affectation drawer). Tricoteur lines pick a ref_ecru,
// then a colori_ecru via /lookups/colori-ecru. Archived references are left
// out (SELECT *: the archive column is accented on the legacy drivers).
commandesSousTraitantRouter.get('/lookups/refs-ecru-list', async (req: Request, res: Response) => {
  try {
    const garder = idsGardes(req)
    const tous = await query<Record<string, unknown>>(`SELECT * FROM ref_ecru ORDER BY reference`)
    const rows = tous
      .filter((r) => !estArchivee(r) || garder.has(Number(r.IDref_ecru)))
      .map((r) => ({
        IDref_ecru: Number(r.IDref_ecru),
        reference: (r.reference ?? null) as string | null,
        designation: (r.designation ?? null) as string | null,
        prix: (r.prix ?? null) as number | null,
      }))
    const fixed = await fixEncoding(rows, 'ref_ecru', 'IDref_ecru', ['reference', 'designation'])
    res.json(
      fixed.map((r) => ({
        IDref_ecru: Number(r.IDref_ecru),
        ref_ecru: r.reference ?? '',
        designation: r.designation ?? '',
        prix: Number(r.prix) || 0,
      })),
    )
  } catch (err) {
    console.error('Error fetching refs-ecru-list lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// colori_ecru variants for a given ref_ecru — used by the tricoteur line
// editor's coloris picker. The legacy schema keys colori_ecru on
// IDref_ecru directly (each variant belongs to one ref_ecru).
commandesSousTraitantRouter.get('/lookups/colori-ecru', async (req: Request, res: Response) => {
  try {
    const refEcruId = parseInt(String(req.query.ref_ecru ?? ''), 10)
    if (isNaN(refEcruId) || refEcruId <= 0) {
      res.status(400).json({ error: 'ref_ecru query parameter required' })
      return
    }
    const rows = await query<{ IDcolori_ecru: number; reference: string | null }>(
      `SELECT IDcolori_ecru, reference FROM colori_ecru
       WHERE IDref_ecru = ${refEcruId}
       ORDER BY reference`,
    )
    const fixed = await fixEncoding(rows, 'colori_ecru', 'IDcolori_ecru', ['reference'])
    res.json(
      fixed.map((r) => ({
        IDcolori_ecru: Number(r.IDcolori_ecru),
        reference: r.reference ?? '',
      })),
    )
  } catch (err) {
    console.error('Error fetching colori-ecru lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ref_fini list for the line picker / reception form. Archived references are
// left out, except those the order's lines already carry (`?garder=`).
commandesSousTraitantRouter.get('/lookups/refs-fini', async (req: Request, res: Response) => {
  try {
    const garder = idsGardes(req)
    const tous = await query<Record<string, unknown>>(`SELECT * FROM ref_fini ORDER BY reference`)
    const rows = tous
      .filter((r) => !estArchivee(r) || garder.has(Number(r.IDref_fini)))
      .map((r) => ({
        IDref_fini: Number(r.IDref_fini),
        reference: (r.reference ?? null) as string | null,
        designation: (r.designation ?? null) as string | null,
      }))
    const fixed = await fixEncoding(rows, 'ref_fini', 'IDref_fini', ['reference', 'designation'])
    res.json(
      fixed.map((r) => ({
        IDref_fini: Number(r.IDref_fini),
        ref_fini: r.reference ?? '',
        designation: r.designation ?? '',
      })),
    )
  } catch (err) {
    console.error('Error fetching refs-fini lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Coloris options for a given ref_fini — the catalog an ennoblisseur line's
// `IDColoris` points into, polymorphic on `ref_fini.avec_teinture` exactly
// like the detail's resolveColoris and Clients › Commandes' lookup:
//   - dyed (1/2)   → `ref_fini_colori` rows of the fini (NOT `colori_fini`,
//                    a different M:N junction);
//   - wash-only (0) → `colori_ecru` rows of the fini's écru.
// LIVA #1158: this read only `ref_fini_colori`, so a wash-only fini (253 of
// the 610 in prod — 329D among them, « ecru/ecru » and three greys) offered
// « — Aucun — » and the order went out without a coloris; the legacy app
// stores the colori_ecru id on 1 401 such lines. `id` is what goes into
// `IDColoris`; `catalog` says which table it belongs to.
commandesSousTraitantRouter.get('/lookups/colori-fini', async (req: Request, res: Response) => {
  try {
    const refFiniId = parseInt(String(req.query.ref_fini ?? ''), 10)
    if (isNaN(refFiniId) || refFiniId <= 0) {
      res.status(400).json({ error: 'ref_fini query parameter required' })
      return
    }
    const refRows = await query<{ avec_teinture: number | null; IDref_ecru: number | null }>(
      `SELECT avec_teinture, IDref_ecru FROM ref_fini WHERE IDref_fini = ${refFiniId}`,
    )
    if (refRows.length === 0) { res.status(404).json({ error: 'ref_fini not found' }); return }
    const washOnly = (Number(refRows[0].avec_teinture) || 0) === 0
    let options: Array<{ id: number; reference: string; catalog: 'ref_fini_colori' | 'colori_ecru' }>
    if (washOnly) {
      const idEcru = Number(refRows[0].IDref_ecru) || 0
      const rows = idEcru > 0
        ? await query<{ IDcolori_ecru: number; reference: string | null }>(
            `SELECT IDcolori_ecru, reference FROM colori_ecru WHERE IDref_ecru = ${idEcru} ORDER BY reference`,
          )
        : []
      const fixed = await fixEncoding(rows, 'colori_ecru', 'IDcolori_ecru', ['reference'])
      options = fixed.map((r) => ({ id: Number(r.IDcolori_ecru), reference: r.reference ?? '', catalog: 'colori_ecru' }))
    } else {
      const rows = await query<{ IDref_fini_colori: number; reference: string | null }>(
        `SELECT IDref_fini_colori, reference FROM ref_fini_colori WHERE IDref_fini = ${refFiniId} ORDER BY reference`,
      )
      const fixed = await fixEncoding(rows, 'ref_fini_colori', 'IDref_fini_colori', ['reference'])
      options = fixed.map((r) => ({ id: Number(r.IDref_fini_colori), reference: r.reference ?? '', catalog: 'ref_fini_colori' }))
    }
    res.json(options)
  } catch (err) {
    console.error('Error fetching colori-fini lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Reuse the same magasin lookup that other screens will need.
commandesSousTraitantRouter.get('/lookups/magasins', async (_req: Request, res: Response) => {
  try {
    const rows = await query<{ IDmagasin: number; nom: string | null }>(
      `SELECT IDmagasin, nom FROM magasin ORDER BY nom`,
    )
    const fixed = await fixEncoding(rows, 'magasin', 'IDmagasin', ['nom'])
    res.json(fixed)
  } catch (err) {
    console.error('Error fetching magasins lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** Ennoblissement: each order's step, whose move, chase date and lot steps
 *  (lib/cycle-ennoblissement.ts). */
async function etatsEnnoblissement(ids: number[]): Promise<Map<number, EtatCommande>> {
  const faits = await lireCommandesEnnoblissement(ids)
  return new Map([...faits].map(([id, f]) => [id, etatCommande(f)]))
}

/** What the list card and the detail show of an order's cycle. */
function cycleFields(e: EtatCommande) {
  return {
    urgence: urgenceCommande(e, todayIso()),
    // « Passer en urgence » asked of the dyer (lib/urgence-sst.ts): awaited / to chase, and the siren.
    urgence_demandee: urgenceDemandeeDe(e, todayIso()),
    urgente: (e.urgences?.lignes.length ?? 0) > 0,
    // The dyer holds the order past its délai: « Relancer le délai dépassé » is offered (lib/relance-retard-sst.ts).
    delaiDepasse: delaiDepasse(e, todayIso()),
    main: e.main,
    relance: e.relance,
    solde: e.solde,
    // jours / delai: working days at the step against the days it gets (the
    // Suivi lots card's segments, « en contrôle » = 5 from the reception).
    lots: e.lots.map((l) => ({
      lot: l.lot, idsuivilot: l.idsuivilot, etape: l.etape, main: l.main, relance: l.relance,
      jours: l.fenetre ? joursOuvresDepuis(l.fenetre.depuis, todayIso()) : null,
      delai: l.fenetre?.delai ?? null,
    })),
    // joursDepuisDemande: working days since the délai was asked (0 = today).
    // joursAccordes: working days from the demand to the échéance (the card's gauge).
    ...(e.delai ? { delai: {
      ...e.delai,
      joursDepuisDemande: e.delai.demandeLe ? ouvresEntre(e.delai.demandeLe, todayIso()) : null,
      joursAccordes: e.delai.demandeLe && e.delai.echeance ? ouvresEntre(e.delai.demandeLe, e.delai.echeance) : null,
    } } : {}),
    // En traitement: each working day from the bon to the sortie, by who held
    // the hand (dyer / client answering a coloris), and the days left.
    ...(e.traitement ? { traitement: (() => {
      const cal = calendrierTraitement(e.traitement, todayIso())
      return {
        depuis: e.traitement.depuis,
        delai: e.traitement.delai,
        autres: e.traitement.autres,
        ...cal,
        joursClient: cal.jours.filter((j) => j === 'client').length,
        joursSst: cal.jours.filter((j) => j === 'sst').length,
        joursRestants: ouvresEntre(todayIso(), cal.sortie),
      }
    })() } : {}),
  }
}

const todayIso = () => {
  const t = new Date()
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}

/** Ennoblissement smart filter: an order step, or a step one of its lots is at
 *  (« tirelle » lists the orders with a lot waiting for its tirelle). */
const ETAPE_KEYWORDS_ENNOBLISSEMENT: Array<[string, { commande?: EtapeCommande; lot?: EtapeLot }]> = [
  ['a envoyer', { commande: 'non_envoye' }],
  ['attente delai', { commande: 'attente_delai' }],
  ['delai', { commande: 'attente_delai' }],
  // « En traitement » since 2026-10-22 (a dyer also washes only); old words kept.
  ['en traitement', { commande: 'en_teinture' }],
  ['traitement', { commande: 'en_teinture' }],
  ['en teinture', { commande: 'en_teinture' }],
  ['teinture', { commande: 'en_teinture' }],
  // A lot still open (« En réception » merged into it, 2026-11-02).
  ['en controle', { commande: 'en_controle' }],
  ['controle', { commande: 'en_controle' }],
  ['a cloturer', { commande: 'a_cloturer' }],
  ['cloturer', { commande: 'a_cloturer' }],
  ['terminee', { commande: 'terminee' }],
  ['attente controle ennoblisseur', { lot: 'attente_mesures' }],
  ['controle ennoblisseur', { lot: 'attente_mesures' }],
  ['attente mesures', { lot: 'attente_mesures' }],
  ['mesures', { lot: 'attente_mesures' }],
  ['attente controle malterre', { lot: 'attente_tirelle' }],
  ['controle malterre', { lot: 'attente_tirelle' }],
  ['attente tirelle', { lot: 'attente_tirelle' }],
  ['tirelle', { lot: 'attente_tirelle' }],
  // Before the stenter (LIVA #1313).
  ['coloris a soumettre', { lot: 'coloris_a_soumettre' }],
  ['coloris soumis', { lot: 'coloris_soumis' }],
  ['reteinture', { lot: 'reteinture' }],
  ['coloris valide', { lot: 'ok_ramer_a_envoyer' }],
  ['ok a ramer', { lot: 'ok_ramer_a_envoyer' }],
  ['en rame', { lot: 'en_rame' }],
  ['stabilites a soumettre', { lot: 'a_soumettre' }],
  ['stabilites soumises', { lot: 'soumis' }],
  ['a soumettre', { lot: 'a_soumettre' }],
  ['soumis', { lot: 'soumis' }],
  ['refuse', { lot: 'refuse_client' }],
  ['rapport', { lot: 'rc_a_envoyer' }],
  ['a valider', { lot: 'a_valider' }],
  ['valider', { lot: 'a_valider' }],
  ['en reprise', { lot: 'en_reprise' }],
  ['reprise', { lot: 'en_reprise' }],
]

function matchEtapeEnnoblissement(q: string): { commande?: EtapeCommande; lot?: EtapeLot } | null {
  const norm = normalizePhaseQuery(q)
  if (norm.length < 3) return null
  for (const [kw, m] of ETAPE_KEYWORDS_ENNOBLISSEMENT) if (kw.startsWith(norm)) return m
  for (const [kw, m] of ETAPE_KEYWORDS_ENNOBLISSEMENT) if (kw.includes(norm)) return m
  return null
}

/** Narrows a commande_sous_traitant query to one menu's orders:
 *  Tricotage = tricoteur sous-traitants, Ennoblissement = every other one
 *  (lib/sst-tricotage.ts `familleOfTypeSst`). `alias` is the table name or
 *  alias carrying IDsous_traitant. Null = no narrowing. */
async function famillePredicate(famille: SstFamille | null, alias: string): Promise<string | null> {
  if (!famille) return null
  const ids = await tricoteurIds()
  if (ids.length === 0) return famille === 'tricotage' ? '1 = 0' : null
  return `${alias}.IDsous_traitant ${famille === 'tricotage' ? 'IN' : 'NOT IN'} (${ids.join(',')})`
}

// ── Urgency bucket helper ────────────────────────────────
//
// Mirrors the frontend frame-colour logic so the header pills count
// exactly the cards that render as red / amber:
//   - attente_delai → the commande's `date_notif` relance date
//     (<= today → late, last working day before it → soon, otherwise no
//     frame). Legacy commandes with no date_notif fall back to the bon de
//     commande send date + 3 working days. Weekends are skipped; French
//     bank holidays are not considered.
//   - any other open phase → earliest open-line `date_livraison` deadline
//     (<= today → late, within 3 days → soon). Open commandes with no
//     valid earliest delivery are treated as late, matching the frontend
//     `deliveryUrgency` fallback.
//   - terminée → never urgent.
//
// Returns the set of IDs for each bucket so callers can either count them
// (pill endpoint) or use them as an IN-list filter (list endpoint).
/** One open order's colour and the facts its card reason reads (lib/raison-commande-sst.ts). */
interface UrgenceFamille {
  /** The card's colour: 'late' red, 'soon' amber. Tricobot's wait on a dyer's order is red. */
  urgence: 'late' | 'soon' | null
  faits: Omit<FaitsRaisonSst, 'earliestDelivery'>
  tricobot: CompteurTricobotSst | null
}

/** The colour of these open orders of a menu: Tricotage has its own rule (lib/sst-tricotage.ts),
 *  Ennoblissement its cycle (lib/cycle-ennoblissement.ts) plus Tricobot waiting for a person: a
 *  Malterre action now, red (claude_doc/agents_autonomie.md §6). ONE reader for the counter pills,
 *  their filter and the red tasks of the notification centre (commandesSstRouges). */
async function urgencesFamille(famille: SstFamille, ids: number[]): Promise<Map<number, UrgenceFamille>> {
  const out = new Map<number, UrgenceFamille>()
  if (famille === 'tricotage') {
    for (const [id, e] of await etatsTricotage(ids)) {
      out.set(id, { urgence: e.urgence, faits: { phase: e.phase, urgenceDemandee: e.urgenceDemandee, tricoteur: true }, tricobot: null })
    }
    return out
  }
  const today = todayIso()
  // Never fails the colours: without the counts, the cycle's own rule still stands.
  const compteurs = await compteursParCommande().catch((err) => {
    console.error('[sst] Tricobot counts not added to the urgencies:', err)
    return {} as Awaited<ReturnType<typeof compteursParCommande>>
  })
  for (const [id, e] of await etatsEnnoblissement(ids)) {
    const tricobot = compteurs[id] ?? null
    out.set(id, {
      urgence: tricobotAttend(tricobot) ? 'late' : urgenceCommande(e, today),
      faits: { phase: e.etape, main: e.main, relance: e.relance, urgenceDemandee: urgenceDemandeeDe(e, today), tricoteur: false },
      tricobot,
    })
  }
  return out
}

export interface CommandeSstRouge { id: number; sousTraitant: string; raison: string }

/** Every open order of a menu whose list card is RED now, with the action the card prints (the relevé of
 *  the families « Ennoblissement à traiter » / « Tricotage à traiter », lib/taches/sources.ts). Same
 *  colour as the counter pill (urgencesFamille), same text as the card (raisonCommandeSst). */
export async function commandesSstRouges(famille: SstFamille): Promise<CommandeSstRouge[]> {
  const familleSql = await famillePredicate(famille, 'commande_sous_traitant')
  const open = await query<{ IDcommande_sous_traitant: number; IDsous_traitant: number }>(
    `SELECT IDcommande_sous_traitant, IDsous_traitant FROM commande_sous_traitant
     WHERE est_soldee = 0${familleSql ? ` AND ${familleSql}` : ''}`,
  )
  const urgences = await urgencesFamille(famille, open.map((r) => Number(r.IDcommande_sous_traitant)))
  const rouges = open.filter((r) => urgences.get(Number(r.IDcommande_sous_traitant))?.urgence === 'late')
  if (rouges.length === 0) return []
  const ids = rouges.map((r) => Number(r.IDcommande_sous_traitant))
  // Earliest délai of the lines still to deliver, as the list computes it.
  const lignes = await query<{ IDcommande_sous_traitant: number; date_livraison: string | null; sstatut: string | null }>(
    `SELECT IDcommande_sous_traitant, date_livraison, sstatut FROM ligne_commande_sous_traitant
     WHERE IDcommande_sous_traitant IN (${ids.join(',')})`,
  )
  const earliest = new Map<number, string>()
  for (const l of lignes) {
    if (isLineDone(typeof l.sstatut === 'string' ? l.sstatut : null)) continue
    const dl = typeof l.date_livraison === 'string' ? l.date_livraison : ''
    const id = Number(l.IDcommande_sous_traitant)
    if (/^\d{8}$/.test(dl) && (!earliest.has(id) || dl < earliest.get(id)!)) earliest.set(id, dl)
  }
  const stIds = [...new Set(rouges.map((r) => Number(r.IDsous_traitant)).filter((x) => x > 0))]
  const noms = new Map<number, string>()
  if (stIds.length > 0) {
    const st = await mpsPg()<{ id: number; nom: string | null }[]>`
      SELECT idsous_traitant AS id, nom::text AS nom FROM sous_traitant WHERE idsous_traitant = ANY(${stIds})`
    for (const r of st) noms.set(Number(r.id), (r.nom ?? '').trim())
  }
  return rouges.map((r) => {
    const id = Number(r.IDcommande_sous_traitant)
    const u = urgences.get(id)!
    return {
      id,
      sousTraitant: noms.get(Number(r.IDsous_traitant)) ?? '',
      raison: raisonCommandeSst({ ...u.faits, earliestDelivery: earliest.get(id) ?? null }, 'late', u.tricobot) ?? 'À traiter',
    }
  })
}

async function computeUrgencyBuckets(famille: SstFamille | null = null): Promise<{
  late: Set<number>
  soon: Set<number>
}> {
  const empty = { late: new Set<number>(), soon: new Set<number>() }
  const familleSql = await famillePredicate(famille, 'commande_sous_traitant')
  const openRowsAll = await query<{ IDcommande_sous_traitant: number; date_notif: string | null }>(
    `SELECT IDcommande_sous_traitant, date_notif FROM commande_sous_traitant
     WHERE est_soldee = 0${familleSql ? ` AND ${familleSql}` : ''}`,
  )
  // Each menu has its own rule, computed with its status (urgencesFamille).
  if (famille) {
    const out = { late: new Set<number>(), soon: new Set<number>() }
    for (const [id, u] of await urgencesFamille(famille, openRowsAll.map((r) => Number(r.IDcommande_sous_traitant)))) {
      if (u.urgence === 'late') out.late.add(id)
      else if (u.urgence === 'soon') out.soon.add(id)
    }
    return out
  }
  const openRows = openRowsAll
  const openIds = openRows.map((r) => Number(r.IDcommande_sous_traitant)).filter((n) => n > 0)
  if (openIds.length === 0) return empty

  // Relance date per commande (`date_notif`, HFSQL YYYYMMDD). Drives the
  // attente_delai urgency frame.
  const dateNotifByCmd = new Map<number, string>()
  for (const r of openRows) {
    const dn = (r.date_notif ?? '').toString()
    if (/^\d{8}$/.test(dn)) dateNotifByCmd.set(Number(r.IDcommande_sous_traitant), dn)
  }
  const idList = openIds.join(',')

  // Phase per open commande — reuses the same batched logic as the list
  // endpoint so the bucket boundaries stay in sync.
  const phaseMap = await computePhasesBatch(openIds.map((id) => ({ id, est_soldee: 0 })))

  // Earliest open-line delivery deadline per commande (min over lines
  // whose sstatut != Terminé). Open lines with no valid date_livraison
  // contribute nothing; the commande's earliest stays null in that case.
  const lineRows = await query<{
    IDcommande_sous_traitant: number
    sstatut: string | null
    date_livraison: string | null
  }>(
    `SELECT IDcommande_sous_traitant, sstatut, date_livraison
     FROM ligne_commande_sous_traitant
     WHERE IDcommande_sous_traitant IN (${idList})`,
  )
  const earliestByCmd = new Map<number, string | null>()
  for (const l of lineRows) {
    const cid = Number(l.IDcommande_sous_traitant)
    if (!earliestByCmd.has(cid)) earliestByCmd.set(cid, null)
    if (isLineDone(l.sstatut)) continue
    const dl = typeof l.date_livraison === 'string' ? l.date_livraison : ''
    if (!/^\d{8}$/.test(dl)) continue
    const prev = earliestByCmd.get(cid) ?? null
    if (prev === null || dl < prev) earliestByCmd.set(cid, dl)
  }

  // Latest bon de commande send date per attente_delai commande.
  const attenteDelaiIds = openIds.filter((id) => phaseMap.get(id) === 'attente_delai')
  const lastSent = new Map<number, string>()
  if (attenteDelaiIds.length > 0) {
    const sendRows = await query<{ IDreference: number; DATE: string | null }>(
      `SELECT IDreference, DATE FROM envoi_email
       WHERE IDtype_doc = 13 AND IDreference IN (${attenteDelaiIds.join(',')})`,
    )
    for (const r of sendRows) {
      const cid = Number(r.IDreference)
      const raw = (r.DATE ?? '').toString()
      if (!cid || !raw) continue
      const day = raw.slice(0, 10)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
      const prev = lastSent.get(cid)
      if (!prev || day > prev) lastSent.set(cid, day)
    }
  }

  const today = new Date(); today.setHours(0, 0, 0, 0)
  const late = new Set<number>()
  const soon = new Set<number>()
  for (const id of openIds) {
    const phase = phaseMap.get(id) ?? 'en_cours'
    if (phase === 'attente_delai') {
      // Effective relance date: the stored `date_notif` when set, else the
      // bon de commande send date + 3 working days — the fallback keeps
      // legacy commandes (no date_notif) consistent with the seed rule.
      let notif: Date | null = null
      const dn = dateNotifByCmd.get(id)
      if (dn) {
        notif = new Date(Number(dn.slice(0, 4)), Number(dn.slice(4, 6)) - 1, Number(dn.slice(6, 8)))
        notif.setHours(0, 0, 0, 0)
      } else {
        const iso = lastSent.get(id)
        if (iso) {
          const sent = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))
          notif = addWorkingDays(sent, 3)
        }
      }
      if (!notif) continue
      // Red on the relance day and after; amber on the last working day
      // before it (so a Monday relance turns the card amber on Friday,
      // not over the weekend the employee can't act on).
      if (notif.getTime() <= today.getTime()) late.add(id)
      else if (notif.getTime() <= addWorkingDays(today, 1).getTime()) soon.add(id)
      continue
    }
    // All other open phases — deadline-based, matching `deliveryUrgency`.
    const earliest = earliestByCmd.get(id) ?? null
    if (!earliest) { late.add(id); continue }
    const y = Number(earliest.slice(0, 4))
    const m = Number(earliest.slice(4, 6)) - 1
    const d = Number(earliest.slice(6, 8))
    const target = new Date(y, m, d); target.setHours(0, 0, 0, 0)
    const diff = Math.round((target.getTime() - today.getTime()) / 86_400_000)
    if (diff <= 0) late.add(id)
    else if (diff <= 3) soon.add(id)
  }
  return avecTricobot({ late, soon }, openIds)
}

/** Tricobot waits for a person on an order (a réception to validate, an aide): a
 *  Malterre action now — red, in the counter and its filter like any other
 *  (claude_doc/agents_autonomie.md §6). Never fails the buckets. */
async function avecTricobot(b: { late: Set<number>; soon: Set<number> }, openIds: number[]): Promise<{ late: Set<number>; soon: Set<number> }> {
  try {
    const ouvertes = new Set(openIds)
    for (const [id, c] of Object.entries(await compteursParCommande())) {
      const n = Number(id)
      if (c.aValider + c.aide > 0 && ouvertes.has(n)) { b.late.add(n); b.soon.delete(n) }
    }
  } catch (err) {
    console.error('[sst] Tricobot counts not added to the urgency buckets:', err)
  }
  return b
}

// ── Urgency pill counts ──────────────────────────────────
//
// Surfaces the two scalars driving the header pills:
//   - `late`: every open commande currently rendering as a red frame
//   - `soon`: every open commande currently rendering as an amber frame
// See `computeUrgencyBuckets` for the per-phase rules. Registered before
// `/:id` so the literal path wins the Express match.
commandesSousTraitantRouter.get('/urgency-counts', async (req: Request, res: Response) => {
  try {
    const { late, soon } = await computeUrgencyBuckets(parseFamille(req.query.famille))
    res.json({ late: late.size, soon: soon.size })
  } catch (err) {
    console.error('Error fetching urgency counts:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── List all commandes ───────────────────────────────────

commandesSousTraitantRouter.get('/', async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q ?? '').trim()
    const stFilter = parseInt(String(req.query.sous_traitant ?? ''), 10)
    const statusFilterRaw = String(req.query.status ?? 'all')

    // Keyset pagination: the frontend can pass `limit` (default 100, max 500)
    // and `before_id` (the last IDcommande_sous_traitant it has). We sort by
    // ID descending so "before_id" means "give me older commandes". Sorting
    // by ID rather than date_commande is required for keyset to be stable —
    // and IDs are sequential so the visible order barely changes.
    //
    // Search (`q` non-empty) is pushed down to SQL via `resolveSearch()`,
    // which matches the query tokens against in-process caches of the
    // sous_traitant + ref/coloris catalog tables and returns the matching
    // IDs. Those IDs become IN-list predicates on the main commande query
    // (sst match) and on a `ligne_commande_sous_traitant` sub-SELECT (ref +
    // coloris match per polymorphic `type`). We keep `TOP limit` even on
    // search — a typeahead doesn't need 4000 hits. `commentaire` is no
    // longer fetched/stripped because the list card doesn't render it.
    //
    // Smart phase-keyword override: the simplified toggle bar only offers
    // open / terminee / all, so sub-phase narrowing has moved to the search
    // bar. When `q` (accent-stripped, lowercased) exactly matches one of
    // the known phase keywords, we override statusFilter to that phase and
    // skip the catalog search. Compound queries like "MATEL reprise" are
    // intentionally NOT supported in v1 — a future iteration can tokenise.
    // Sous-traitants › Ennoblissement / › Tricotage (2026-10-11): each menu
    // lists its own orders with its own statuses. Absent = every order.
    const famille = parseFamille(req.query.famille)
    const etapeFromKeyword = famille === 'ennoblissement' ? matchEtapeEnnoblissement(q) : null
    const phaseFromKeyword = famille === 'ennoblissement' ? null : matchPhaseKeyword(q, famille)
    const statusFilter = phaseFromKeyword ?? statusFilterRaw
    const isSearching = q.length > 0 && phaseFromKeyword === null && etapeFromKeyword === null
    const limitRaw = parseInt(String(req.query.limit ?? ''), 10)
    const limit = isNaN(limitRaw) ? 100 : Math.min(Math.max(limitRaw, 1), 500)
    const beforeIdRaw = parseInt(String(req.query.before_id ?? ''), 10)
    const beforeId = isNaN(beforeIdRaw) || beforeIdRaw <= 0 ? null : beforeIdRaw

    let hits: SearchHits | null = null
    if (isSearching) {
      try {
        hits = await resolveSearch(q)
      } catch (err) {
        console.error('Search cache resolve failed:', err)
        hits = null
      }
    }

    const whereParts: string[] = []
    if (!isNaN(stFilter)) whereParts.push(`cst.IDsous_traitant = ${stFilter}`)
    const familleSql = await famillePredicate(famille, 'cst')
    if (familleSql) whereParts.push(familleSql)

    // Status filter — accepts:
    //   - 'all'        → no predicate (everything)
    //   - 'open'       → est_soldee = 0 (macro filter for the simplified
    //                    toggle bar — covers non_envoye / attente_delai /
    //                    en_cours / en_controle / soumis / en_reprise)
    //   - 'terminee'   → est_soldee = 1
    //   - any SstPhase → sub-phase classification within est_soldee = 0
    //                    (pre-resolved via signal sets so the SQL can
    //                    narrow to IN (...) and pagination stays stable)
    const SUB_PHASES: SstPhase[] = ['non_envoye', 'attente_delai', 'en_cours', 'en_controle', 'soumis', 'en_reprise', 'trm_soldee']
    const TRICOTAGE_SUB_PHASES: SstPhase[] = ['non_envoye', 'attente_delai', 'fil_a_affecter', 'a_lancer', 'en_tricotage', 'trm_soldee']
    if (famille === 'ennoblissement' && etapeFromKeyword) {
      // Step keyword: status every open dye order (~55), keep the match.
      const open = await query<{ IDcommande_sous_traitant: number }>(
        `SELECT cst.IDcommande_sous_traitant FROM commande_sous_traitant cst
         WHERE cst.est_soldee = 0 AND ${familleSql}`,
      )
      const etats = await etatsEnnoblissement(open.map((r) => Number(r.IDcommande_sous_traitant)))
      const match = [...etats]
        .filter(([, e]) => (etapeFromKeyword.commande ? e.etape === etapeFromKeyword.commande : e.lots.some((l) => l.etape === etapeFromKeyword.lot)))
        .map(([id]) => id)
      if (match.length === 0) { res.json([]); return }
      whereParts.push(`cst.IDcommande_sous_traitant IN (${match.join(',')})`)
    } else if (famille === 'tricotage' && TRICOTAGE_SUB_PHASES.includes(statusFilter as SstPhase)) {
      // A handful of open knitting orders (~10): status them all, keep the match.
      const open = await query<{ IDcommande_sous_traitant: number }>(
        `SELECT cst.IDcommande_sous_traitant FROM commande_sous_traitant cst
         WHERE cst.est_soldee = 0 AND ${familleSql}`,
      )
      const etats = await etatsTricotage(open.map((r) => Number(r.IDcommande_sous_traitant)))
      const match = [...etats].filter(([, e]) => e.phase === statusFilter).map(([id]) => id)
      if (match.length === 0) { res.json([]); return }
      whereParts.push(`cst.IDcommande_sous_traitant IN (${match.join(',')})`)
    } else if (statusFilter === 'terminee') {
      whereParts.push(`cst.est_soldee = 1`)
    } else if (statusFilter === 'open') {
      whereParts.push(`cst.est_soldee = 0`)
    } else if (SUB_PHASES.includes(statusFilter as SstPhase)) {
      whereParts.push(`cst.est_soldee = 0`)
      // Resolve the three signal ID sets — scoped to open commandes for
      // efficiency. We compute the phase priority (reprise > soumis >
      // en_controle > en_cours) by set subtraction.
      const [repriseRows, soumisRows, receptionRows, trmSoldeeRows] = await Promise.all([
        query<{ IDcommande_sous_traitant: number }>(
          `SELECT DISTINCT lcs.IDcommande_sous_traitant
           FROM stock_fini sf
           JOIN ligne_commande_sous_traitant lcs
             ON lcs.IDligne_commande_sous_traitant = sf.IDref_commande_source
           JOIN commande_sous_traitant cst
             ON cst.IDcommande_sous_traitant = lcs.IDcommande_sous_traitant
           WHERE sf.IDetat_stock_fini = 2 AND cst.est_soldee = 0`,
        ),
        // Soumis IDs — non-invalidé emails on open commandes. SQL omits
        // the `invalidé` predicate on Linux (iODBC tokenizer chokes on
        // accented identifiers); we fall back to a JS filter using
        // `filterActiveSoumisRows`. On Windows the SQL predicate prunes
        // server-side, JS filter is a no-op.
        IS_WINDOWS
          ? query<{ IDreference: number }>(
              `SELECT DISTINCT ee.IDreference
               FROM envoi_email ee
               JOIN commande_sous_traitant cst
                 ON cst.IDcommande_sous_traitant = ee.IDreference
               WHERE ee.IDtype_doc = ${TYPE_DOC_SOUMISSION_LOT_CLIENT}
                 ${SOUMIS_INVALIDE_SQL_PREDICATE}
                 AND cst.est_soldee = 0`,
            )
          : (async () => {
              // Linux path: pull every soumis email row (small N — bounded
              // by IDtype_doc=15) and prune locally. Don't JOIN — the
              // Linux bridge handles bare SELECT cleaner than alias-dot
              // SELECT for accented-row payloads.
              const rows = await query<Record<string, unknown>>(
                `SELECT * FROM envoi_email WHERE IDtype_doc = ${TYPE_DOC_SOUMISSION_LOT_CLIENT}`,
              )
              const open = await query<{ IDcommande_sous_traitant: number }>(
                `SELECT IDcommande_sous_traitant FROM commande_sous_traitant WHERE est_soldee = 0`,
              )
              const openSet = new Set(open.map((r) => Number(r.IDcommande_sous_traitant)))
              const active = filterActiveSoumisRows(rows)
              const seen = new Set<number>()
              const out: { IDreference: number }[] = []
              for (const r of active) {
                const id = Number((r as any).IDreference) || 0
                if (id > 0 && openSet.has(id) && !seen.has(id)) {
                  seen.add(id); out.push({ IDreference: id })
                }
              }
              return out
            })(),
        query<{ IDcommande_sous_traitant: number }>(
          `SELECT DISTINCT lcs.IDcommande_sous_traitant
           FROM stock_fini sf
           JOIN ligne_commande_sous_traitant lcs
             ON lcs.IDligne_commande_sous_traitant = sf.IDref_commande_source
           JOIN commande_sous_traitant cst
             ON cst.IDcommande_sous_traitant = lcs.IDcommande_sous_traitant
           WHERE cst.est_soldee = 0`,
        ),
        // Soldée par TRM — the sister company closed its mirror of this
        // still-open sst (see computePhase). Bounded by open TRM-targeted
        // orders, so a handful of rows.
        query<{ IDcommande_ETM: number }>(
          `SELECT cc.IDcommande_ETM
           FROM commande_client cc
           JOIN commande_sous_traitant cst
             ON cst.IDcommande_sous_traitant = cc.IDcommande_ETM
           WHERE cc.IDcommande_ETM > 0 AND cc.est_soldee = 1 AND cst.est_soldee = 0`,
        ),
      ])
      const trmSoldeeSet = new Set(trmSoldeeRows.map((r) => Number(r.IDcommande_ETM)))
      const repriseSet = new Set(
        repriseRows.map((r) => Number(r.IDcommande_sous_traitant)).filter((id) => !trmSoldeeSet.has(id)),
      )
      const soumisSetRaw = new Set(soumisRows.map((r) => Number(r.IDreference)))
      const receptionSetRaw = new Set(receptionRows.map((r) => Number(r.IDcommande_sous_traitant)))
      // Priority-gated sets (each phase excludes higher-priority ones).
      const soumisSet = new Set(
        Array.from(soumisSetRaw).filter((id) => !trmSoldeeSet.has(id) && !repriseSet.has(id)),
      )
      const controleSet = new Set(
        Array.from(receptionSetRaw).filter((id) => !trmSoldeeSet.has(id) && !repriseSet.has(id) && !soumisSet.has(id)),
      )
      const excludeFromEnCours = new Set<number>([
        ...trmSoldeeSet, ...repriseSet, ...soumisSet, ...controleSet,
      ])

      const pickSet = (s: Set<number>): string | null => {
        if (s.size === 0) return null
        return Array.from(s).join(',')
      }
      if (statusFilter === 'trm_soldee') {
        const list = pickSet(trmSoldeeSet)
        if (!list) { res.json([]); return }
        whereParts.push(`cst.IDcommande_sous_traitant IN (${list})`)
      } else if (statusFilter === 'en_reprise') {
        const list = pickSet(repriseSet)
        if (!list) { res.json([]); return }
        whereParts.push(`cst.IDcommande_sous_traitant IN (${list})`)
      } else if (statusFilter === 'soumis') {
        const list = pickSet(soumisSet)
        if (!list) { res.json([]); return }
        whereParts.push(`cst.IDcommande_sous_traitant IN (${list})`)
      } else if (statusFilter === 'en_controle') {
        const list = pickSet(controleSet)
        if (!list) { res.json([]); return }
        whereParts.push(`cst.IDcommande_sous_traitant IN (${list})`)
      } else if (
        statusFilter === 'en_cours'
        || statusFilter === 'attente_delai'
        || statusFilter === 'non_envoye'
      ) {
        // Sub-classify the open-bucket commandes (those not already in a
        // higher-priority signal set) by MAX(line sstatut rank):
        //   rank 0 → Non_Envoye, 1 → Attente_Delai, 2 → En_Cours (or any
        //   other legacy "progressed" value). The commande's rank is the
        //   max across its lines — one confirmed line lifts the whole
        //   commande to en_cours.
        const lineRows = await query<{ IDcommande_sous_traitant: number; sstatut: string | null }>(
          `SELECT lcs.IDcommande_sous_traitant, lcs.sstatut
           FROM ligne_commande_sous_traitant lcs
           JOIN commande_sous_traitant cst
             ON cst.IDcommande_sous_traitant = lcs.IDcommande_sous_traitant
           WHERE cst.est_soldee = 0`,
        )
        const maxRankByCmd = new Map<number, 0 | 1 | 2>()
        for (const r of lineRows) {
          const cmdId = Number(r.IDcommande_sous_traitant)
          if (excludeFromEnCours.has(cmdId)) continue
          const rank = lineStatutRank(r.sstatut)
          const prev = maxRankByCmd.get(cmdId) ?? 0
          if (rank > prev) maxRankByCmd.set(cmdId, rank)
        }
        const nonEnvoyeSet = new Set<number>()
        const attenteDelaiSet = new Set<number>()
        const enCoursSet = new Set<number>()
        for (const [cmdId, rank] of maxRankByCmd) {
          if (rank === 2) enCoursSet.add(cmdId)
          else if (rank === 1) attenteDelaiSet.add(cmdId)
          else nonEnvoyeSet.add(cmdId)
        }
        // Commandes with no lines at all aren't in maxRankByCmd; classify
        // them as non_envoye (fresh commande, no work yet).
        if (statusFilter === 'non_envoye') {
          // Open AND not in any higher-priority set AND (no lines OR all lines Non_Envoye).
          const exclude = new Set<number>([
            ...excludeFromEnCours,
            ...attenteDelaiSet,
            ...enCoursSet,
          ])
          if (exclude.size > 0) {
            whereParts.push(`cst.IDcommande_sous_traitant NOT IN (${Array.from(exclude).join(',')})`)
          }
        } else if (statusFilter === 'attente_delai') {
          const list = pickSet(attenteDelaiSet)
          if (!list) { res.json([]); return }
          whereParts.push(`cst.IDcommande_sous_traitant IN (${list})`)
        } else {
          // en_cours
          const list = pickSet(enCoursSet)
          if (!list) { res.json([]); return }
          whereParts.push(`cst.IDcommande_sous_traitant IN (${list})`)
        }
      }
    }
    // Urgency filter — `urgency_in=late`, `=soon`, or `=late,soon`. Narrows
    // to the cards the frontend would paint red / amber. Composes with the
    // existing statusFilter and search predicates; pagination keeps working
    // because we resolve the matching IDs up-front and add an IN-list
    // predicate. Skipped when no urgency tokens are passed.
    const urgencyTokens = String(req.query.urgency_in ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s === 'late' || s === 'soon')
    if (urgencyTokens.length > 0) {
      const buckets = await computeUrgencyBuckets(famille)
      const merged = new Set<number>()
      if (urgencyTokens.includes('late')) for (const id of buckets.late) merged.add(id)
      if (urgencyTokens.includes('soon')) for (const id of buckets.soon) merged.add(id)
      if (merged.size === 0) { res.json([]); return }
      whereParts.push(`cst.IDcommande_sous_traitant IN (${Array.from(merged).join(',')})`)
    }
    if (!isSearching && beforeId !== null) whereParts.push(`cst.IDcommande_sous_traitant < ${beforeId}`)

    if (isSearching && hits) {
      const orParts: string[] = []
      // Digit-only query → exact commande-id match. Users type the full
      // numero de commande, and HFSQL `CAST(... AS VARCHAR) LIKE` is flaky
      // on some driver versions — exact equality is the safer primitive.
      const qDigits = /^\d+$/.test(q) ? parseInt(q, 10) : NaN
      if (!isNaN(qDigits) && qDigits > 0) orParts.push(`cst.IDcommande_sous_traitant = ${qDigits}`)
      if (hits.sstIds.length > 0) orParts.push(`cst.IDsous_traitant IN (${hits.sstIds.join(',')})`)

      // Ref + coloris match on the lines. Type discriminates the catalog,
      // per the polymorphic rule (CLAUDE.md HFSQL section):
      //   type=2 → IDreference is IDref_fini, IDColoris is IDref_fini_colori
      //   type=1 → IDreference is IDref_ecru, IDColoris is IDcolori_ecru
      //   type=0 → IDreference is IDref_ecru, IDColoris is IDcolori_ecru
      // So both type=0 AND type=1 share the ref_ecru + colori_ecru
      // catalogs. `refFilIds` is never stored on sst lines today; the
      // resolved hits are intentionally ignored.
      const lineConds: string[] = []
      if (hits.refEcruIds.length) lineConds.push(`(lcs.type IN (0,1) AND lcs.IDreference IN (${hits.refEcruIds.join(',')}))`)
      if (hits.refFiniIds.length) lineConds.push(`(lcs.type = 2 AND lcs.IDreference IN (${hits.refFiniIds.join(',')}))`)
      if (hits.coloriEcruIds.length) lineConds.push(`(lcs.type IN (0,1) AND lcs.IDColoris IN (${hits.coloriEcruIds.join(',')}))`)
      if (hits.refFiniColoriIds.length) lineConds.push(`(lcs.type = 2 AND lcs.IDColoris IN (${hits.refFiniColoriIds.join(',')}))`)
      // type=4 → ref_rectiligne + coloris_rectiligne (cols / bandes, #1185)
      if (hits.refRectiligneIds.length) lineConds.push(`(lcs.type = ${LINE_TYPE_RECTILIGNE} AND lcs.IDreference IN (${hits.refRectiligneIds.join(',')}))`)
      if (hits.colorisRectiligneIds.length) lineConds.push(`(lcs.type = ${LINE_TYPE_RECTILIGNE} AND lcs.IDColoris IN (${hits.colorisRectiligneIds.join(',')}))`)
      if (lineConds.length > 0) {
        orParts.push(
          `cst.IDcommande_sous_traitant IN (SELECT lcs.IDcommande_sous_traitant FROM ligne_commande_sous_traitant lcs WHERE ${lineConds.join(' OR ')})`,
        )
      }

      if (orParts.length === 0) {
        // q didn't match any catalog and isn't a numeric ID. Short-circuit
        // so we don't return the unfiltered list.
        res.json([])
        return
      }
      whereParts.push(`(${orParts.join(' OR ')})`)
    }

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : ''

    const commandes = await query<any>(
      `SELECT TOP ${limit} cst.IDcommande_sous_traitant, cst.IDsous_traitant, cst.date_commande, cst.est_soldee, cst.date_notif
       FROM commande_sous_traitant cst
       ${whereSql}
       ORDER BY cst.IDcommande_sous_traitant DESC`,
    )

    // Bulk-resolve sous-traitant nom + type label. The JOIN with type_sst
    // truncates results in HFSQL ODBC, so we run two flat queries and merge.
    const stIds = Array.from(
      new Set(commandes.map((c: any) => Number(c.IDsous_traitant)).filter((x) => !isNaN(x) && x > 0)),
    )
    const stInfo = new Map<number, { nom: string; type: string | null }>()
    if (stIds.length > 0) {
      const decode = (v: unknown): string | null => {
        if (v instanceof ArrayBuffer) return Buffer.from(v).toString('utf8')
        if (typeof v === 'string') return v
        return null
      }
      const stRows = await query<{ IDsous_traitant: number; nom: unknown; IDtype_sst: number | null }>(
        `SELECT IDsous_traitant, CONVERT(nom USING 'UTF-8') AS nom, IDtype_sst
         FROM sous_traitant
         WHERE IDsous_traitant IN (${stIds.join(',')})`,
      )
      const typeIdsNeeded = Array.from(new Set(stRows.map((s) => Number(s.IDtype_sst) || 0).filter((x) => x > 0)))
      const typeMap = new Map<number, string>()
      if (typeIdsNeeded.length > 0) {
        const tsRows = await query<{ IDtype_sst: number; v: unknown }>(
          `SELECT IDtype_sst, CONVERT(type USING 'UTF-8') AS v FROM type_sst WHERE IDtype_sst IN (${typeIdsNeeded.join(',')})`,
        )
        for (const t of tsRows) {
          const lbl = decode((t as any).v)
          if (lbl !== null) typeMap.set(Number(t.IDtype_sst), lbl)
        }
      }
      for (const s of stRows) {
        stInfo.set(Number(s.IDsous_traitant), {
          nom: decode(s.nom) ?? '',
          type: s.IDtype_sst ? typeMap.get(Number(s.IDtype_sst)) ?? null : null,
        })
      }
    }

    // Bulk fetch line aggregates only for the rows we're returning.
    // `total_eur` is the **actual** total (sum of attached écru kg × prix),
    // not the nominal qty × prix — for ennoblisseur lines, the user enters
    // qty (Ml) and prix (€/Kg) as *projections*, and the bill comes from
    // the weights of the écru rolls they attach via the pieces drawer.
    const ids = commandes.map((c: any) => c.IDcommande_sous_traitant).filter(Boolean)
    const totalsMap = new Map<number, {
      total_eur: number
      total_qte: number
      nb_lignes: number
      earliest_delivery: string | null
    }>()
    if (ids.length > 0) {
      const [lignes, ecruWeights] = await Promise.all([
        query<any>(
          `SELECT IDligne_commande_sous_traitant, IDcommande_sous_traitant, type AS type_kind, quantite, prix, date_livraison, sstatut
           FROM ligne_commande_sous_traitant
           WHERE IDcommande_sous_traitant IN (${ids.join(',')})`,
        ),
        query<{ IDref_commande_affectation: number; poids: number | null }>(
          // Sum of écru weight per affected line — joining via the IN list
          // so the planner can use the index on stock_ecru.IDref_commande_affectation.
          `SELECT IDref_commande_affectation, poids
           FROM stock_ecru
           WHERE IDref_commande_affectation IN (
             SELECT IDligne_commande_sous_traitant FROM ligne_commande_sous_traitant
             WHERE IDcommande_sous_traitant IN (${ids.join(',')})
           )`,
        ),
      ])
      const kgByLine = new Map<number, number>()
      for (const e of ecruWeights) {
        const lid = Number(e.IDref_commande_affectation) || 0
        if (lid === 0) continue
        kgByLine.set(lid, (kgByLine.get(lid) ?? 0) + (Number(e.poids) || 0))
      }
      for (const l of lignes) {
        const id = Number(l.IDcommande_sous_traitant)
        const lid = Number(l.IDligne_commande_sous_traitant)
        const acc = totalsMap.get(id) ?? { total_eur: 0, total_qte: 0, nb_lignes: 0, earliest_delivery: null }
        const qty = Number(l.quantite) || 0
        const price = Number(l.prix) || 0
        const affectedKg = kgByLine.get(lid) ?? 0
        acc.total_qte += qty
        // A rectiligne line is priced per piece and known up front (no écru
        // behind it): quantity × price, like the bon de commande.
        acc.total_eur += isRectiligneType(l.type_kind) ? qty * price : affectedKg * price
        acc.nb_lignes += 1
        if (!isLineDone(typeof l.sstatut === 'string' ? l.sstatut : null)) {
          const dl = typeof l.date_livraison === 'string' ? l.date_livraison : ''
          if (/^\d{8}$/.test(dl) && (acc.earliest_delivery === null || dl < acc.earliest_delivery)) {
            acc.earliest_delivery = dl
          }
        }
        totalsMap.set(id, acc)
      }
    }

    // Compute the derived phase per returned row in one batched pass so
    // the frontend can render the new colored pill without an extra
    // round-trip. Phase order: terminée > en_reprise > soumis >
    // en_controle > en_cours (see computePhasesBatch).
    // Tricotage: its own status, plus the kg gauge and the late frame the
    // card paints (computed here, the only copy of the rule).
    const etatsTric: Map<number, EtatTricotage> = famille === 'tricotage'
      ? await etatsTricotage(ids.map(Number))
      : new Map()
    // Ennoblissement: the order's step, whose move, chase date and lot steps.
    const etatsEnn: Map<number, EtatCommande> = famille === 'ennoblissement'
      ? await etatsEnnoblissement(ids.map(Number))
      : new Map()
    const phaseMap = famille === 'tricotage'
      ? new Map<number, SstPhase>([...etatsTric].map(([id, e]) => [id, e.phase]))
      : famille === 'ennoblissement'
        ? new Map<number, SstPhase>([...etatsEnn].map(([id, e]) => [id, e.etape]))
        : await computePhasesBatch(
        commandes.map((c: any) => ({
          id: Number(c.IDcommande_sous_traitant),
          est_soldee: Number(c.est_soldee) || 0,
        })),
      )

    // Most recent bon de commande send date per commande (envoi_email
    // IDtype_doc=13). Frontend uses this to drive the "Attente Délai"
    // urgency frame — once the bon is out, the sst has 1 day grace before
    // the card starts warning.
    const bonEnvoyeMap = new Map<number, string>()
    if (ids.length > 0) {
      const sendRows = await query<{ IDreference: number; DATE: string | null }>(
        `SELECT IDreference, DATE FROM envoi_email
         WHERE IDtype_doc = 13 AND IDreference IN (${ids.join(',')})`,
      )
      for (const r of sendRows) {
        const cid = Number(r.IDreference)
        const raw = (r.DATE ?? '').toString()
        if (!cid || !raw) continue
        // envoi_email.DATE is "YYYY-MM-DD HH:MM:SS.SSS"; take the date prefix.
        const day = raw.slice(0, 10)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
        const prev = bonEnvoyeMap.get(cid)
        if (!prev || day > prev) bonEnvoyeMap.set(cid, day)
      }
    }

    // What Tricobot wrote or asked per order: the card's reason names his wait first.
    const compteursTricobot = famille
      ? await compteursParCommande().catch((err) => { console.error('[sst] Tricobot counts for the list reasons:', err); return {} as Awaited<ReturnType<typeof compteursParCommande>> })
      : {} as Awaited<ReturnType<typeof compteursParCommande>>

    const result = commandes.map((c: any) => {
      const totals = totalsMap.get(Number(c.IDcommande_sous_traitant)) ?? {
        total_eur: 0,
        total_qte: 0,
        nb_lignes: 0,
        earliest_delivery: null,
      }
      const sst = stInfo.get(Number(c.IDsous_traitant))
      const cid = Number(c.IDcommande_sous_traitant)
      const phase = phaseMap.get(cid) ?? 'en_cours'
      // No kg gauge on the card since 2026-11-16 (same card as an ennoblissement order).
      const tric = etatsTric.get(cid)
      const enn = etatsEnn.get(cid)
      const champsTric = tric ? { urgence: tric.urgence, urgence_demandee: tric.urgenceDemandee, urgente: tric.urgente } : null
      const champsEnn = enn ? cycleFields(enn) : null
      const couleur = champsTric ?? champsEnn
      const tricobot = compteursTricobot[cid] ?? null
      return {
        ...c,
        sous_traitant_nom: sst?.nom ?? '',
        sous_traitant_type: sst?.type ?? null,
        phase,
        bon_envoye_at: bonEnvoyeMap.get(cid) ?? null,
        ...totals,
        ...(champsTric ?? {}),
        ...(champsEnn ?? {}),
        // What to do on a red / amber card, the ONE copy of the rule (lib/raison-commande-sst.ts).
        ...(couleur ? {
          raison: raisonCommandeSst(
            { phase, main: champsEnn?.main, relance: champsEnn?.relance, earliestDelivery: totals.earliest_delivery, urgenceDemandee: couleur.urgence_demandee, tricoteur: famille === 'tricotage' },
            tricobotAttend(tricobot) ? 'late' : couleur.urgence, tricobot),
        } : {}),
      }
    })

    res.json(result)
  } catch (err) {
    console.error('Error fetching commandes-sous-traitant:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Which menu an order lives in ─────────────────────────
// The old address /sous-traitants/commandes?commande=N (mails, notifications,
// agents) redirects to Ennoblissement or Tricotage by this answer.
commandesSousTraitantRouter.get('/:id/famille', async (req: Request, res: Response) => {
  try {
    const id = parseInt(String(req.params.id), 10)
    if (isNaN(id) || id <= 0) { res.status(400).json({ error: 'Invalid ID' }); return }
    const rows = await query<{ IDsous_traitant: number }>(
      `SELECT IDsous_traitant FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${id}`,
    )
    if (rows.length === 0) { res.status(404).json({ error: 'Not found' }); return }
    const st = await loadSousTraitantType(Number(rows[0].IDsous_traitant) || 0)
    res.json({ famille: familleOfTypeSst(st?.IDtype_sst) })
  } catch (err) {
    console.error('Error fetching commande-sous-traitant famille:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Get one commande with full detail ────────────────────

commandesSousTraitantRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }

    const rows = await query<CommandeSousTraitantHeader>(
      `SELECT * FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${id}`,
    )
    if (rows.length === 0) { res.status(404).json({ error: 'Commande not found' }); return }

    const fixedHeader = await fixEncoding(
      rows,
      'commande_sous_traitant',
      'IDcommande_sous_traitant',
      ['commentaire', 'journal'],
    )
    const header = fixedHeader[0] as any
    // commentaire + journal are stored as RTF by the legacy app — strip
    // formatting for the new UI. Round-trip back to RTF on save (PUT).
    if (header) {
      header.commentaire = stripRtf(header.commentaire) || null
      header.journal = stripRtf(header.journal) || null
    }

    const [stRows, adresseStRows, adresseLivRows, lignes] = await Promise.all([
      // Two flat queries are merged below; the JOIN with type_sst truncates
      // result sets in HFSQL ODBC. CONVERT(tel) also truncates so we read
      // it raw — no accents in phone numbers anyway.
      query<{ IDsous_traitant: number; nom: unknown; tel: unknown; IDtype_sst: number }>(
        `SELECT IDsous_traitant,
                CONVERT(nom USING 'UTF-8') AS nom,
                tel,
                IDtype_sst
         FROM sous_traitant
         WHERE IDsous_traitant = ${n(header.IDsous_traitant)}`,
      ),
      header.IDadresse_sous_traitant
        ? query(`SELECT * FROM adresse WHERE IDadresse = ${n(header.IDadresse_sous_traitant)}`)
        : Promise.resolve([]),
      header.IDadresse_livraison
        ? query(`SELECT * FROM adresse WHERE IDadresse = ${n(header.IDadresse_livraison)}`)
        : Promise.resolve([]),
      // `type` is uppercased by HFSQL ODBC (reserved word) — alias to a
      // safe key.
      query(
        `SELECT lcs.IDligne_commande_sous_traitant, lcs.IDcommande_sous_traitant,
                lcs.type AS type_kind, lcs.IDreference, lcs.IDColoris,
                lcs.quantite, lcs.unite, lcs.prix, lcs.date_livraison, lcs.date_delai,
                lcs.date_reception, lcs.commentaire, lcs.sstatut, lcs.num_facture
         FROM ligne_commande_sous_traitant lcs
         WHERE lcs.IDcommande_sous_traitant = ${id}
         ORDER BY lcs.IDligne_commande_sous_traitant`,
      ),
    ])

    const decode = (v: unknown): string | null => {
      if (v instanceof ArrayBuffer) return Buffer.from(v).toString('utf8')
      if (typeof v === 'string') return v
      return null
    }
    const sst = (stRows[0] ?? null) as any
    const sousTraitantNom = decode(sst?.nom) ?? ''
    const sousTraitantTel = decode(sst?.tel) ?? null
    const sousTraitantIDtypeSst = sst ? Number(sst.IDtype_sst) || 0 : 0
    let sousTraitantType: string | null = null
    if (sousTraitantIDtypeSst > 0) {
      const tsRows = await query<{ v: unknown }>(
        `SELECT CONVERT(type USING 'UTF-8') AS v FROM type_sst WHERE IDtype_sst = ${sousTraitantIDtypeSst}`,
      )
      if (tsRows.length > 0) sousTraitantType = decode((tsRows[0] as any).v)
    }

    const fixedAdresseSt = await fixEncoding(adresseStRows, 'adresse', 'IDadresse', [
      'nom',
      'adresse1',
      'adresse2',
      'adresse3',
      'ville',
      'pays',
    ])
    const fixedAdresseLiv = await fixEncoding(adresseLivRows, 'adresse', 'IDadresse', [
      'nom',
      'adresse1',
      'adresse2',
      'adresse3',
      'ville',
      'pays',
    ])
    const fixedLignes = (await fixEncoding(
      lignes,
      'ligne_commande_sous_traitant',
      'IDligne_commande_sous_traitant',
      ['commentaire', 'sstatut', 'num_facture'],
    )) as any[]

    // Resolve ref labels per line — type-aware. The line's `type` SMALLINT
    // (aliased as `type_kind` here) discriminates which catalog IDreference
    // belongs to:
    //   type=2 → ref_fini   (ennoblisseur — Phase 1 default)
    //   type=1 → ref_fil    (yarn — tricoteur)
    //   type=0 → ref_ecru   (greige — confectionneur or legacy)
    // We can't trust a triple-fallback by table because the same numeric ID
    // can exist in two of the three catalogs (e.g. IDref_ecru=294 collides
    // with IDref_fini=294, "Escrime imprimée" vs whatever ref_ecru#294 is) —
    // so the user picks fini and the card surfaces ecru's reference. Always
    // route by type, fall back to the other catalogs only if the chosen
    // table doesn't have the ID (defensive against bad legacy data).
    const refIds = Array.from(new Set(fixedLignes.map((l) => Number(l.IDreference) || 0).filter((x) => x > 0)))
    const colorisIds = Array.from(new Set(fixedLignes.map((l) => Number(l.IDColoris) || 0).filter((x) => x > 0)))
    const ecruMap = new Map<number, string>()
    const finiMap = new Map<number, string>()
    const filMap = new Map<number, string>()
    // ref_fini.rendement (Ml/kg) — used by the frontend LineCard to compute
    // "Ml potentiel" = totalKgEcru × rendement. Only populated for fini refs.
    const finiRendementMap = new Map<number, number>()
    // ref_fini.avec_teinture — 0 = wash only (IDColoris is a colori_ecru),
    // 1/2 = dyed (IDColoris is a ref_fini_colori). Drives resolveColoris below.
    const finiAvecTeintureMap = new Map<number, number>()
    if (refIds.length > 0) {
      // Build all three maps in parallel; we'll pick the right one per line below.
      const [ecruRows, finiRows, filRows] = await Promise.all([
        query<{ IDref_ecru: number; reference: string | null }>(
          `SELECT IDref_ecru, reference FROM ref_ecru WHERE IDref_ecru IN (${refIds.join(',')})`,
        ),
        query<{ IDref_fini: number; reference: string | null; rendement: number | null; avec_teinture: number | null }>(
          `SELECT IDref_fini, reference, rendement, avec_teinture FROM ref_fini WHERE IDref_fini IN (${refIds.join(',')})`,
        ),
        query<{ IDref_fil: number; reference: string | null }>(
          `SELECT IDref_fil, reference FROM ref_fil WHERE IDref_fil IN (${refIds.join(',')})`,
        ),
      ])
      for (const r of await fixEncoding(ecruRows, 'ref_ecru', 'IDref_ecru', ['reference']))
        ecruMap.set(r.IDref_ecru, r.reference ?? '')
      for (const r of await fixEncoding(finiRows, 'ref_fini', 'IDref_fini', ['reference'])) {
        finiMap.set(r.IDref_fini, r.reference ?? '')
        finiRendementMap.set(r.IDref_fini, Number(r.rendement) || 0)
        finiAvecTeintureMap.set(r.IDref_fini, Number((r as any).avec_teinture) || 0)
      }
      for (const r of await fixEncoding(filRows, 'ref_fil', 'IDref_fil', ['reference']))
        filMap.set(r.IDref_fil, r.reference ?? '')
    }
    // Rectiligne lines (type 4, cols / bandes at Tricotage Malterre — LIVA
    // #1185) resolve against their own tables ONLY: their ids collide with
    // ref_ecru (R006-38 is also écru « LTP02 »), so they never enter the
    // fallback chain below (lib/sst-line-kind.ts).
    const rectiLines = fixedLignes.filter((l) => isRectiligneType((l as any).type_kind))
    const [rectiRefs, rectiColoris] = await Promise.all([
      loadRectiligneRefLabels(rectiLines.map((l) => Number(l.IDreference) || 0)),
      loadRectiligneColorisLabels(rectiLines.map((l) => Number(l.IDColoris) || 0)),
    ])
    // Per-line resolver: pick the catalog matching `type`, fall back to the
    // others only if the primary catalog doesn't have the ID.
    function resolveRef(IDref: number, typeKind: number): { label: string; kind: 'ecru' | 'fini' | 'fil' | 'rectiligne' | null } {
      if (IDref <= 0) return { label: '', kind: null }
      if (isRectiligneType(typeKind)) return { label: rectiRefs.get(IDref)?.reference ?? '', kind: 'rectiligne' }
      const tryFini = () => finiMap.has(IDref) ? { label: finiMap.get(IDref)!, kind: 'fini' as const } : null
      const tryEcru = () => ecruMap.has(IDref) ? { label: ecruMap.get(IDref)!, kind: 'ecru' as const } : null
      const tryFil = () => filMap.has(IDref) ? { label: filMap.get(IDref)!, kind: 'fil' as const } : null
      let order: Array<() => { label: string; kind: 'ecru' | 'fini' | 'fil' } | null>
      // type=2 (ennoblisseur) — line spec is the OUTPUT fini being dyed.
      // type=1 (tricoteur)    — line spec is the OUTPUT écru being knit
      //                         (NOT the input yarn — that's derived via
      //                         composition_ecru). Legacy commande 8582
      //                         confirmed: IDreference=146 exists in both
      //                         ref_ecru (ref "029") and ref_fil (ref
      //                         "1/50 VISCOSE/LAINE 75/25"); the WinDev
      //                         app displays the ecru ref, so do we.
      // type=0 (legacy)       — direct ref_ecru pointer (same shape as 1
      //                         but without the implicit tricoteur flow).
      if (typeKind === 2) order = [tryFini, tryEcru, tryFil]
      else if (typeKind === 1) order = [tryEcru, tryFini, tryFil]
      else order = [tryEcru, tryFini, tryFil]
      for (const fn of order) {
        const hit = fn()
        if (hit) return hit
      }
      return { label: '', kind: null }
    }
    // Per-type coloris resolution. type=2 (fini/ennoblisseur) → ref_fini_colori;
    // type=0 (ecru) → colori_ecru; we also pre-fetch both maps here so a
    // legacy line with a mismatched type still resolves (defensive).
    const colorisFiniMap = new Map<number, string>()
    const colorisEcruMap = new Map<number, string>()
    if (colorisIds.length > 0) {
      const [finiC, ecruC] = await Promise.all([
        query<{ IDref_fini_colori: number; reference: string | null }>(
          `SELECT IDref_fini_colori, reference FROM ref_fini_colori WHERE IDref_fini_colori IN (${colorisIds.join(',')})`,
        ),
        query<{ IDcolori_ecru: number; reference: string | null }>(
          `SELECT IDcolori_ecru, reference FROM colori_ecru WHERE IDcolori_ecru IN (${colorisIds.join(',')})`,
        ),
      ])
      for (const c of await fixEncoding(finiC, 'ref_fini_colori', 'IDref_fini_colori', ['reference']))
        colorisFiniMap.set(c.IDref_fini_colori, c.reference ?? '')
      for (const c of await fixEncoding(ecruC, 'colori_ecru', 'IDcolori_ecru', ['reference']))
        colorisEcruMap.set(c.IDcolori_ecru, c.reference ?? '')
    }
    // type=2 (ennoblisseur): the IDColoris catalog depends on the ref's
    // avec_teinture — 0 = wash only → colori_ecru; 1/2 = dyed → ref_fini_colori.
    // The two id spaces collide numerically, so order matters (a wash-only
    // IDColoris usually also exists as an unrelated ref_fini_colori).
    function resolveColoris(IDcoloris: number, typeKind: number, IDref: number): string {
      if (IDcoloris <= 0) return ''
      if (isRectiligneType(typeKind)) return rectiColoris.get(IDcoloris) ?? ''
      if (typeKind === 2) {
        const dyed = (finiAvecTeintureMap.get(IDref) ?? 1) !== 0
        return dyed
          ? (colorisFiniMap.get(IDcoloris) ?? colorisEcruMap.get(IDcoloris) ?? '')
          : (colorisEcruMap.get(IDcoloris) ?? colorisFiniMap.get(IDcoloris) ?? '')
      }
      return colorisEcruMap.get(IDcoloris) ?? colorisFiniMap.get(IDcoloris) ?? ''
    }

    // Pieces aggregates per line. The line price math works off these:
    // - `total_kg_ecru_lie` is the sum of poids over écru rolls affected to
    //   the line — multiplied by `prix` it yields the actual € total
    //   (qty × prix is treated as a *nominal* projection, not the bill).
    //   Which pointer "affects" a roll to a line depends on the line type:
    //     · ennoblisseur / écru lines (type 2 / 0): `IDref_commande_affectation`
    //       — écru we hand to the dyer.
    //     · tricoteur lines (type 1): `IDref_commande_source` — écru the
    //       knitter produced FOR this line (TRM stamps it at visitage, the
    //       « Créer rouleau » reception does the same for an external
    //       knitter). Same projection as the drawer's Réception tab, so the
    //       card's « Affecté » kg grows as rolls come in (LIVA #1138).
    // - `total_metrage_fini_recu` is the running metrage of dyed rolls
    //   received back, surfaced so the user can see how much of the order
    //   has actually returned.
    const lineIds = fixedLignes.map((l) => Number(l.IDligne_commande_sous_traitant)).filter((x) => x > 0)
    const tricoteurLineIds = fixedLignes
      .filter((l) => Number((l as any).type_kind) === 1)
      .map((l) => Number(l.IDligne_commande_sous_traitant))
      .filter((x) => x > 0)
    // A rectiligne line has no roll at all (cols are counted in pieces, never
    // stocked) — it takes part in neither pointer.
    const rectiLineIds = new Set(rectiLines.map((l) => Number(l.IDligne_commande_sous_traitant)))
    const affectationLineIds = lineIds.filter((id) => !tricoteurLineIds.includes(id) && !rectiLineIds.has(id))
    interface LineAgg {
      nb_ecru_lies: number
      total_kg_ecru_lie: number
      nb_fini_recu: number
      total_metrage_fini_recu: number
      // Per-lot breakdown of the received fini rolls — feeds the "Ml reçus"
      // tooltip in the frontend totals footer. Rolls with an empty lot
      // string group under ''.
      fini_lots: Array<{ lot: string; nb: number; metrage: number }>
      /** 'YYYYMMDD' once every écru handed to the dyer came back dyed (lib/ligne-sst-livree.ts):
       *  the line is delivered, its délai no longer alerts. Dyer lines only. */
      livree_le: string | null
    }
    const newAgg = (): LineAgg => ({ nb_ecru_lies: 0, total_kg_ecru_lie: 0, nb_fini_recu: 0, total_metrage_fini_recu: 0, fini_lots: [], livree_le: null })
    const piecesByLine = new Map<number, LineAgg>()
    if (lineIds.length > 0) {
      // Both écru queries return the line id under one alias so the merge
      // below is a single loop. Flat SELECTs, no JOIN (see CLAUDE.md).
      const [ecruAffectesRows, ecruProduitsRows, finiRows] = await Promise.all([
        affectationLineIds.length > 0
          ? query<{ line_id: number; poids: number | null; IDstock_ecru: number }>(
            `SELECT IDref_commande_affectation AS line_id, poids, IDstock_ecru
             FROM stock_ecru
             WHERE IDref_commande_affectation IN (${affectationLineIds.join(',')})`,
          )
          : Promise.resolve([] as Array<{ line_id: number; poids: number | null; IDstock_ecru: number }>),
        tricoteurLineIds.length > 0
          ? query<{ line_id: number; poids: number | null }>(
            `SELECT IDref_commande_source AS line_id, poids
             FROM stock_ecru
             WHERE IDref_commande_source IN (${tricoteurLineIds.join(',')})`,
          )
          : Promise.resolve([] as Array<{ line_id: number; poids: number | null }>),
        query<{ IDstock_fini: number; IDref_commande_source: number; metrage: number | null; lot: string | null; date_saisie: string | null }>(
          `SELECT IDstock_fini, IDref_commande_source, metrage, lot, date_saisie
           FROM stock_fini
           WHERE IDref_commande_source IN (${lineIds.join(',')})`,
        ),
      ])
      for (const r of [...ecruAffectesRows, ...ecruProduitsRows]) {
        const lid = Number(r.line_id) || 0
        if (lid === 0) continue
        const acc = piecesByLine.get(lid) ?? newAgg()
        acc.nb_ecru_lies += 1
        acc.total_kg_ecru_lie += Number(r.poids) || 0
        piecesByLine.set(lid, acc)
      }
      const fixedFini = await fixEncoding(finiRows, 'stock_fini', 'IDstock_fini', ['lot'])
      for (const r of fixedFini) {
        const lid = Number(r.IDref_commande_source) || 0
        if (lid === 0) continue
        const acc = piecesByLine.get(lid) ?? newAgg()
        acc.nb_fini_recu += 1
        acc.total_metrage_fini_recu += Number(r.metrage) || 0
        const lotKey = String(r.lot ?? '').trim()
        let lotAgg = acc.fini_lots.find((x) => x.lot === lotKey)
        if (!lotAgg) {
          lotAgg = { lot: lotKey, nb: 0, metrage: 0 }
          acc.fini_lots.push(lotAgg)
        }
        lotAgg.nb += 1
        lotAgg.metrage += Number(r.metrage) || 0
        piecesByLine.set(lid, acc)
      }
      // Delivered = every écru handed to the dyer came back dyed (Vincent 2026-11-03).
      const revenus = await consumedEcruIds(ecruAffectesRows.map((r) => Number(r.IDstock_ecru)).filter((x) => x > 0))
      const ecruParLigne = new Map<number, { affectes: number; revenus: number }>()
      for (const r of ecruAffectesRows) {
        const lid = Number(r.line_id) || 0
        const e = ecruParLigne.get(lid) ?? { affectes: 0, revenus: 0 }
        e.affectes += 1
        if (revenus.has(Number(r.IDstock_ecru))) e.revenus += 1
        ecruParLigne.set(lid, e)
      }
      const receptionsParLigne = new Map<number, string[]>()
      for (const r of finiRows) {
        const lid = Number(r.IDref_commande_source) || 0
        receptionsParLigne.set(lid, [...(receptionsParLigne.get(lid) ?? []), jourDe(r.date_saisie)])
      }
      for (const [lid, e] of ecruParLigne) {
        const acc = piecesByLine.get(lid)
        if (acc) acc.livree_le = ligneLivreeLe(e.affectes, e.revenus, receptionsParLigne.get(lid) ?? [])
      }
      // Lots by number on both databases (HFSQL's own order here is its
      // index's internal one, which PostgreSQL cannot reproduce).
      for (const acc of piecesByLine.values()) {
        acc.fini_lots.sort((a, b) => a.lot.localeCompare(b.lot, 'fr', { numeric: true }))
      }
    }

    // The délai engagement and its reports (LIVA #1364, lib/report-delai-sst.ts).
    const [fermeturesSst, reportsDelai] = await Promise.all([
      fermetures([Number(header.IDsous_traitant) || 0], true),
      reportsDelaiParLigne(fixedLignes.map((l) => Number(l.IDligne_commande_sous_traitant) || 0)),
    ])
    const fermSst = (fermeturesSst.get(Number(header.IDsous_traitant) || 0) ?? []).map(({ du, au }) => ({ du, au }))

    // Each menu has its own statuses: a knitting order is read by
    // lib/sst-tricotage.ts, everything else by computePhase.
    const famille = familleOfTypeSst(sousTraitantIDtypeSst)
    const etatTric = famille === 'tricotage' ? (await etatsTricotage([id])).get(id) ?? null : null
    const etatEnn = famille === 'ennoblissement' ? (await etatsEnnoblissement([id])).get(id) ?? null : null
    const phase: SstPhase = etatTric?.phase ?? etatEnn?.etape ?? await computePhase(id, Number(header.est_soldee) || 0)
    // A passed délai the partner still holds: our latest relance of it and the day it is due again
    // (lib/relance-retard-sst.ts), for « Prochaines étapes » and the line's délai corner.
    const echeanceRetard = etatTric?.delaiDepasse
      ?? (etatEnn && delaiDepasse(etatEnn, todayIso()) ? etatEnn.relance : null)
    const relanceRetard = echeanceRetard ? await retardDetail(id, echeanceRetard, todayIso()) : null
    // Urgencies asked of the knitter or the dyer on its lines, answered or not (lib/urgence-sst.ts).
    const urgencesParLigne: Map<number, UrgenceLigne> = await urgencesLignes(fixedLignes.map((l) => ({
      id: Number(l.IDligne_commande_sous_traitant) || 0,
      delai: typeof l.date_livraison === 'string' ? l.date_livraison : null,
    })), todayIso())

    const lignesEnriched = fixedLignes.map((l) => {
      const refId = Number(l.IDreference) || 0
      const colId = Number(l.IDColoris) || 0
      const typeKind = Number((l as any).type_kind) || 0
      const resolved = resolveRef(refId, typeKind)
      const agg = piecesByLine.get(Number(l.IDligne_commande_sous_traitant)) ?? newAgg()
      const refRendement = resolved.kind === 'fini' ? (finiRendementMap.get(refId) ?? 0) : 0
      const recti = resolved.kind === 'rectiligne' ? rectiRefs.get(refId) : undefined
      return {
        ...l,
        // Canonical `type` field for the frontend (mirrors type_kind, which
        // is the SQL-safe alias for the HFSQL reserved-word column).
        // 2=fini/ennoblisseur, 1=écru/tricoteur, 0=écru, 4=rectiligne.
        type: typeKind,
        ref_label: resolved.label || null,
        ref_kind: resolved.kind,
        // ref_rectiligne.designation (« col 38x9 cm BIO ») — rectiligne only.
        ref_designation: recti?.designation || null,
        unite_label: uniteLabel(l.unite),
        ref_rendement: refRendement,
        colori_reference: resolveColoris(colId, typeKind, refId) || null,
        ...agg,
        /** the urgency asked of the sous-traitant on the line, awaited or answered (lib/urgence-sst.ts), null without one */
        urgence: urgencesParLigne.get(Number(l.IDligne_commande_sous_traitant)) ?? null,
        // A lot of the line is back at the dyer for a reprise (LIVA #1377): the line
        // is no longer delivered, its délai alerts again until the lot returns.
        ...(() => {
          const rep = (etatEnn?.enReprise ?? []).filter((r) => r.idligne === Number(l.IDligne_commande_sous_traitant))
          if (rep.length === 0) return {}
          return {
            livree_le: null,
            reprise: {
              lots: rep.map((r) => r.lot),
              motif: rep.map((r) => r.motif).find((m) => !!m) ?? null,
            },
          }
        })(),
        ...(() => {
          const reports = reportsDelai.get(Number(l.IDligne_commande_sous_traitant)) ?? []
          const total = retardDelai(l.date_delai, l.date_livraison, fermSst)
          const client = Math.min(total ?? 0, retardClientReports(reports, fermSst))
          return {
            /** working days the current délai is behind the engagement (date_delai), the client's days aside */
            retard_jours: total === null ? null : total - client,
            /** …the days of the reports due to the client (late coloris answers) */
            retard_client_jours: client,
            reports_delai: reports,
          }
        })(),
      }
    })

    // Whether this commande's sous-traitant has any tariff catalog rows.
    // Drives the frontend's "lock prix input" affordance: only suppliers
    // present in `tranche_tarif_ennoblissement` get the auto-pricing
    // read-only treatment. Suppliers like FRANCE TEINTURE (no catalog)
    // keep manual prix entry. The flag is per-commande, not per-line,
    // because IDsous_traitant is set once at commande creation.
    const autoPricingEnabled = await hasTariffData(Number(header.IDsous_traitant) || 0)

    // Most recent bon de commande send date (envoi_email IDtype_doc=13) for
    // this commande. The frontend uses it to show "Attente depuis X jours"
    // on Attente_Delai lines — same anchor as the list-level urgency frame.
    const bonRows = await query<{ DATE: string | null }>(
      `SELECT DATE FROM envoi_email WHERE IDtype_doc = 13 AND IDreference = ${id}`,
    )
    let bonEnvoyeAt: string | null = null
    for (const r of bonRows) {
      const day = (r.DATE ?? '').toString().slice(0, 10)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
      if (!bonEnvoyeAt || day > bonEnvoyeAt) bonEnvoyeAt = day
    }

    // TRM mirror — when the sst targets Tricotage Malterre (the sister
    // company), the legacy bridge auto-creates a `commande_client` on the
    // TRM ledger with `IDcommande_ETM` pointing back here. Surface the
    // mirror's status so the user can see whether the knit is done without
    // leaving the sst screen. Lines on the TRM side mirror the sst lines
    // 1:1 (ligne_commande_client.IDligne_commande_ETM = sst line id) so the
    // delivered-rolls count comes from stock_ecru.IDref_commande_source
    // pointing at the sst line.
    let trmMirror: {
      IDcommande_client: number
      numero: number | null
      date_commande: string | null
      ref_client: string | null
      est_soldee: number
      rolls_produced: number
      poids_produced_kg: number
    } | null = null
    if (Number(header.IDsous_traitant) === TRICOTAGE_MALTERRE_ID) {
      const ccRows = await query<{
        IDcommande_client: number
        numero: number | null
        date_commande: string | null
        ref_client: string | null
        est_soldee: number | null
      }>(
        `SELECT IDcommande_client, numero, date_commande, ref_client, est_soldee
         FROM commande_client WHERE IDcommande_ETM = ${id}`,
      )
      if (ccRows.length > 0) {
        const ccFixed = await fixEncoding(ccRows as any[], 'commande_client', 'IDcommande_client', ['ref_client'])
        const cc = ccFixed[0] as any
        // Tally produced écru rolls via the back-pointer TRM stamps on
        // every roll it knits (IDref_commande_source = sst line id).
        let rolls = 0
        let poids = 0
        const lineIds = (fixedLignes as any[])
          .map((l) => Number(l.IDligne_commande_sous_traitant))
          .filter((x) => x > 0)
        if (lineIds.length > 0) {
          const ecruRows = await query<{ poids: number | null }>(
            `SELECT poids FROM stock_ecru WHERE IDref_commande_source IN (${lineIds.join(',')})`,
          )
          rolls = ecruRows.length
          for (const r of ecruRows) poids += Number(r.poids) || 0
        }
        trmMirror = {
          IDcommande_client: Number(cc.IDcommande_client),
          numero: cc.numero != null ? Number(cc.numero) : null,
          date_commande: cc.date_commande ?? null,
          ref_client: (cc.ref_client ?? null) as string | null,
          est_soldee: Number(cc.est_soldee) || 0,
          rolls_produced: rolls,
          poids_produced_kg: poids,
        }
      }
    }

    res.json({
      ...header,
      sous_traitant_nom: sousTraitantNom,
      sous_traitant_tel: sousTraitantTel,
      sous_traitant_type: sousTraitantType,
      sous_traitant_IDtype_sst: sousTraitantIDtypeSst,
      adresse_sous_traitant: fixedAdresseSt[0] ?? null,
      adresse_livraison: fixedAdresseLiv[0] ?? null,
      lignes: lignesEnriched,
      auto_pricing_enabled: autoPricingEnabled,
      famille,
      phase,
      // Tricotage: the late frame, the urgency asked of the knitter and where the order
      // stands inside its status, in the knitter's working days (« Prochaines étapes »).
      ...(etatTric ? {
        urgence: etatTric.urgence,
        urgence_demandee: etatTric.urgenceDemandee,
        delai_depasse: !!etatTric.delaiDepasse,
        urgente: etatTric.urgente,
        tricotage: etapeTricotage(etatTric.commande, etatTric.phase, etatTric.faits, fermSst),
      } : {}),
      ...(etatEnn ? { cycle: cycleFields(etatEnn) } : {}),
      relance_retard: relanceRetard,
      /** working days this sous-traitant gets to answer an urgency (lib/urgence-sst.ts) */
      urgence_reponse_jours: joursReponseUrgence(Number(header.IDsous_traitant) || 0),
      bon_envoye_at: bonEnvoyeAt,
      trm_mirror: trmMirror,
      affectations: await affectationsCommandeSst(id, Number(header.IDcommande_client) || 0),
    })
  } catch (err) {
    console.error('Error fetching commande-sous-traitant detail:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── PDF + email helpers ─────────────────────────────────

function formatHfsqlDateFr(raw: string | null | undefined): string {
  if (!raw) return ''
  const s = String(raw)
  if (/^\d{8}$/.test(s)) return `${s.slice(6, 8)}/${s.slice(4, 6)}/${s.slice(0, 4)}`
  return ''
}

const FRENCH_MONTHS = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
] as const

function formatHfsqlDateLongFr(raw: string | null | undefined): string {
  if (!raw) return ''
  const s = String(raw)
  if (!/^\d{8}$/.test(s)) return ''
  const day = parseInt(s.slice(6, 8), 10)
  const month = parseInt(s.slice(4, 6), 10)
  const year = s.slice(0, 4)
  if (month < 1 || month > 12) return ''
  return `${day} ${FRENCH_MONTHS[month - 1]} ${year}`
}

function cleanAddrField(s: string | null | undefined): string | null {
  if (!s) return null
  const t = String(s).trim()
  if (!t) return null
  if (/^[.\-_·•\s]+$/.test(t)) return null
  return t
}

function cleanAddress(a: any | null) {
  if (!a) return null
  return {
    nom: cleanAddrField(a.nom),
    adresse1: cleanAddrField(a.adresse1),
    adresse2: cleanAddrField(a.adresse2),
    adresse3: cleanAddrField(a.adresse3),
    cp: cleanAddrField(a.cp),
    ville: cleanAddrField(a.ville),
    pays: cleanAddrField(a.pays),
  }
}

export async function buildCommandePdfData(id: number): Promise<CommandeSoustraitantPdfData | null> {
  const rows = await query<CommandeSousTraitantHeader>(
    `SELECT * FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${id}`,
  )
  if (rows.length === 0) return null
  const fixedHeader = await fixEncoding(
    rows,
    'commande_sous_traitant',
    'IDcommande_sous_traitant',
    ['commentaire', 'journal'],
  )
  const header = fixedHeader[0] as any
  if (header) header.commentaire = stripRtf(header.commentaire) || null

  const [stRows, adresseStRows, adresseLivRows, lignes] = await Promise.all([
    query<{ IDsous_traitant: number; nom: unknown }>(
      `SELECT IDsous_traitant, CONVERT(nom USING 'UTF-8') AS nom FROM sous_traitant WHERE IDsous_traitant = ${n(header.IDsous_traitant)}`,
    ),
    header.IDadresse_sous_traitant
      ? query(`SELECT * FROM adresse WHERE IDadresse = ${n(header.IDadresse_sous_traitant)}`)
      : Promise.resolve([]),
    header.IDadresse_livraison
      ? query(`SELECT * FROM adresse WHERE IDadresse = ${n(header.IDadresse_livraison)}`)
      : Promise.resolve([]),
    query(
      // type aliased — see detail endpoint comment on the HFSQL reserved-word
      // quirk that uppercases `type` otherwise.
      `SELECT lcs.IDligne_commande_sous_traitant, lcs.type AS type_kind, lcs.IDreference,
              lcs.IDColoris, lcs.quantite, lcs.unite, lcs.prix, lcs.date_livraison, lcs.date_delai
       FROM ligne_commande_sous_traitant lcs
       WHERE lcs.IDcommande_sous_traitant = ${id}
       ORDER BY lcs.IDligne_commande_sous_traitant`,
    ),
  ])
  const decode = (v: unknown): string | null => {
    if (v instanceof ArrayBuffer) return Buffer.from(v).toString('utf8')
    if (typeof v === 'string') return v
    return null
  }
  const sousTraitantNom = decode((stRows[0] as any)?.nom) ?? ''

  const fixedAdresseSt = await fixEncoding(adresseStRows, 'adresse', 'IDadresse', [
    'nom', 'adresse1', 'adresse2', 'adresse3', 'ville', 'pays',
  ])
  const fixedAdresseLiv = await fixEncoding(adresseLivRows, 'adresse', 'IDadresse', [
    'nom', 'adresse1', 'adresse2', 'adresse3', 'ville', 'pays',
  ])
  const fixedLignes = lignes as any[]

  // Per-line attached écru weight — needed to compute the actual € total
  // on the bon de commande (Ml × €/Kg is unitless garbage, see the line
  // card refactor on the screen).
  const lineIdsForKg = fixedLignes.map((l) => Number(l.IDligne_commande_sous_traitant)).filter((x) => x > 0)
  const kgByLine = new Map<number, number>()
  if (lineIdsForKg.length > 0) {
    const ecruWeights = await query<{ IDref_commande_affectation: number; poids: number | null }>(
      `SELECT IDref_commande_affectation, poids FROM stock_ecru
       WHERE IDref_commande_affectation IN (${lineIdsForKg.join(',')})`,
    )
    for (const e of ecruWeights) {
      const lid = Number(e.IDref_commande_affectation) || 0
      if (lid === 0) continue
      kgByLine.set(lid, (kgByLine.get(lid) ?? 0) + (Number(e.poids) || 0))
    }
  }

  // Type-aware ref label resolution — see the detail endpoint for the
  // reasoning. Same pattern: build all 3 maps, pick by `type_kind`.
  const refIds = Array.from(new Set(fixedLignes.map((l) => Number(l.IDreference) || 0).filter((x) => x > 0)))
  const colorisIds = Array.from(new Set(fixedLignes.map((l) => Number(l.IDColoris) || 0).filter((x) => x > 0)))
  const ecruMap = new Map<number, string>()
  const finiMap = new Map<number, string>()
  const filMap = new Map<number, string>()
  const colorisFiniMap = new Map<number, string>()
  const colorisEcruMap = new Map<number, string>()
  // ref_fini.avec_teinture: 0 = wash (IDColoris→colori_ecru), 1/2 = dyed
  // (IDColoris→ref_fini_colori). Drives resolveColoris below.
  const finiAvecTeintureMap = new Map<number, number>()
  // Per-fini extras for the PDF: cosmetic + technical specs + IDref_ecru
  // pointer so we can pull the "article initial" block (designation +
  // composition) once we know which ref_ecru each line maps to.
  interface FiniExtra {
    designation: string | null
    conditionnement: string | null
    poids_Moy: number | null
    laizeHT_Moy: number | null
    rendement: number | null
    IDref_ecru: number
  }
  const finiExtrasMap = new Map<number, FiniExtra>()
  if (refIds.length > 0) {
    const [ecru, fini, fil] = await Promise.all([
      query<{ IDref_ecru: number; reference: string | null }>(
        `SELECT IDref_ecru, reference FROM ref_ecru WHERE IDref_ecru IN (${refIds.join(',')})`,
      ),
      query<{
        IDref_fini: number
        reference: string | null
        designation: string | null
        conditionnement: string | null
        poids_Moy: number | null
        laizeHT_Moy: number | null
        rendement: number | null
        IDref_ecru: number | null
        avec_teinture: number | null
      }>(
        `SELECT IDref_fini, reference, designation, conditionnement,
                poids_Moy, laizeHT_Moy, rendement, IDref_ecru, avec_teinture
         FROM ref_fini WHERE IDref_fini IN (${refIds.join(',')})`,
      ),
      query<{ IDref_fil: number; reference: string | null }>(
        `SELECT IDref_fil, reference FROM ref_fil WHERE IDref_fil IN (${refIds.join(',')})`,
      ),
    ])
    for (const r of await fixEncoding(ecru, 'ref_ecru', 'IDref_ecru', ['reference']))
      ecruMap.set(r.IDref_ecru, r.reference ?? '')
    for (const r of await fixEncoding(fini, 'ref_fini', 'IDref_fini', ['reference', 'designation', 'conditionnement'])) {
      finiMap.set(r.IDref_fini, r.reference ?? '')
      finiAvecTeintureMap.set(r.IDref_fini, Number((r as any).avec_teinture) || 0)
      finiExtrasMap.set(r.IDref_fini, {
        designation: (r.designation ?? null) || null,
        conditionnement: (r.conditionnement ?? null) || null,
        poids_Moy: r.poids_Moy == null ? null : Number(r.poids_Moy),
        laizeHT_Moy: r.laizeHT_Moy == null ? null : Number(r.laizeHT_Moy),
        rendement: r.rendement == null ? null : Number(r.rendement),
        IDref_ecru: Number(r.IDref_ecru) || 0,
      })
    }
    for (const r of await fixEncoding(fil, 'ref_fil', 'IDref_fil', ['reference']))
      filMap.set(r.IDref_fil, r.reference ?? '')
  }

  // Per-fini treatment list. Single batch query; we group by IDref_fini and
  // preserve traitement.ordre. Drives the "Préfixation - Adoucissage - Rame"
  // subscript line in the PDF.
  const treatmentsByFini = new Map<number, string[]>()
  if (refIds.length > 0) {
    const trtRows = await query<{ IDref_fini: number; IDtraitement: number; designation: string | null; ordre: number | null }>(
      `SELECT trf.IDref_fini, t.IDtraitement, t.designation, t.ordre
       FROM traitement_ref_fini trf
       JOIN traitement t ON t.IDtraitement = trf.IDtraitement
       WHERE trf.IDref_fini IN (${refIds.join(',')})
         AND (t.is_deleted = 0 OR t.is_deleted IS NULL)`,
    )
    const trtFixed = await fixEncoding(trtRows, 'traitement', 'IDtraitement', ['designation'])
    interface TrtEntry { ordre: number; designation: string }
    const buckets = new Map<number, TrtEntry[]>()
    for (const r of trtFixed as any[]) {
      const fid = Number(r.IDref_fini) || 0
      const designation = (r.designation ?? '').trim()
      if (fid === 0 || !designation) continue
      const arr = buckets.get(fid) ?? []
      arr.push({ ordre: Number(r.ordre) || 0, designation })
      buckets.set(fid, arr)
    }
    for (const [fid, arr] of buckets) {
      arr.sort((a, b) => a.ordre - b.ordre)
      treatmentsByFini.set(fid, arr.map((e) => e.designation))
    }
  }

  // ref_ecru extras (designation + composition) keyed by IDref_ecru. We
  // gather IDs from both directly-referenced écru lines (type=0) and the
  // IDref_ecru pointer on each fini we just fetched.
  interface EcruExtra {
    reference: string | null
    designation: string | null
    composition: string | null
  }
  const ecruExtrasMap = new Map<number, EcruExtra>()
  const ecruExtraIds = new Set<number>()
  for (const extra of finiExtrasMap.values()) {
    if (extra.IDref_ecru > 0) ecruExtraIds.add(extra.IDref_ecru)
  }
  for (const l of fixedLignes) {
    const tk = Number((l as any).type_kind) || 0
    const rid = Number(l.IDreference) || 0
    if (tk === 0 && rid > 0) ecruExtraIds.add(rid)
  }
  if (ecruExtraIds.size > 0) {
    const ecruExtraRows = await query<{ IDref_ecru: number; reference: string | null; designation: string | null; composition: string | null }>(
      `SELECT IDref_ecru, reference, designation, composition FROM ref_ecru
       WHERE IDref_ecru IN (${Array.from(ecruExtraIds).join(',')})`,
    )
    const fixedEcru = await fixEncoding(ecruExtraRows, 'ref_ecru', 'IDref_ecru', ['reference', 'designation', 'composition'])
    for (const r of fixedEcru as any[]) {
      ecruExtrasMap.set(Number(r.IDref_ecru), {
        reference: (r.reference ?? null) || null,
        designation: (r.designation ?? null) || null,
        composition: (r.composition ?? null) || null,
      })
    }
  }

  // Structured composition (LIVA #1157): `ref_ecru.composition` is free text
  // and empty on 184 of the 398 écrus, so the bon de commande said nothing
  // about the yarn. Fetch the `composition_ecru` rows of every écru on the
  // order once; the label is derived per line (the rows may be scoped to the
  // line's colori_ecru) in lib/composition-label.ts, text taking precedence.
  const compositionByEcru = new Map<number, CompositionEcruRow[]>()
  const refFilNames = new Map<number, string>()
  if (ecruExtraIds.size > 0) {
    const compRows = await query<{ IDref_ecru: number; IDcolori_ecru: number | null; IDref_fil: number; pourcentage: number | null }>(
      `SELECT IDref_ecru, IDcolori_ecru, IDref_fil, pourcentage FROM composition_ecru
       WHERE IDref_ecru IN (${Array.from(ecruExtraIds).join(',')}) AND IDref_fil > 0`,
    )
    for (const c of compRows) {
      const eid = Number(c.IDref_ecru) || 0
      const arr = compositionByEcru.get(eid) ?? []
      arr.push({
        IDref_ecru: eid,
        IDcolori_ecru: Number(c.IDcolori_ecru) || 0,
        IDref_fil: Number(c.IDref_fil) || 0,
        pourcentage: Number(c.pourcentage) || 0,
      })
      compositionByEcru.set(eid, arr)
    }
    const filIds = Array.from(new Set(compRows.map((c) => Number(c.IDref_fil) || 0).filter((x) => x > 0)))
    if (filIds.length > 0) {
      const filRows = await query<{ IDref_fil: number; reference: string | null }>(
        `SELECT IDref_fil, reference FROM ref_fil WHERE IDref_fil IN (${filIds.join(',')})`,
      )
      for (const f of await fixEncoding(filRows, 'ref_fil', 'IDref_fil', ['reference']))
        refFilNames.set(Number(f.IDref_fil), (f.reference ?? '').toString())
    }
  }

  // Attached écru rolls per line — Stock à mettre en oeuvre. Single batch
  // SELECT scoped to the lines on this commande; group by line id.
  const piecesByLine = new Map<number, Array<{ numero: string | null; poids_kg: number | null; metrage_m: number | null; observations: string | null }>>()
  if (lineIdsForKg.length > 0) {
    const pieceRows = await query<{
      IDref_commande_affectation: number
      numero: string | null
      lot: string | null
      poids: number | null
      metrage: number | null
      observations: string | null
    }>(
      `SELECT IDstock_ecru, IDref_commande_affectation, numero, lot, poids, metrage, observations
       FROM stock_ecru
       WHERE IDref_commande_affectation IN (${lineIdsForKg.join(',')})
       ORDER BY numero, lot`,
    )
    const piecesFixed = await fixEncoding(pieceRows, 'stock_ecru', 'IDstock_ecru', ['numero', 'lot', 'observations'])
    for (const p of piecesFixed as any[]) {
      const lid = Number(p.IDref_commande_affectation) || 0
      if (lid === 0) continue
      const arr = piecesByLine.get(lid) ?? []
      const numero = (p.numero ?? '').toString().trim() || null
      const obs = (p.observations ?? null) ? String(p.observations).trim() || null : null
      arr.push({
        numero,
        poids_kg: p.poids == null ? null : Number(p.poids),
        metrage_m: p.metrage == null ? null : Number(p.metrage),
        observations: obs,
      })
      piecesByLine.set(lid, arr)
    }
  }
  // Rectiligne lines (type 4): own catalog only, plus the yarn line of the
  // ordered coloris (guides + colori_fil) printed where a fini line prints its
  // « article initial » — what the knitter needs to thread the machine.
  const rectiLines = fixedLignes.filter((l) => isRectiligneType(l.type_kind))
  const [rectiRefs, rectiColoris, rectiFils] = await Promise.all([
    loadRectiligneRefLabels(rectiLines.map((l) => Number(l.IDreference) || 0)),
    loadRectiligneColorisLabels(rectiLines.map((l) => Number(l.IDColoris) || 0)),
    loadCompositionLabels(rectiLines.map((l) => ({ refId: Number(l.IDreference) || 0, colorisId: Number(l.IDColoris) || 0 }))),
  ])
  function resolveRef(IDref: number, typeKind: number): string {
    if (IDref <= 0) return ''
    if (isRectiligneType(typeKind)) return rectiRefs.get(IDref)?.reference ?? ''
    const tryFini = () => finiMap.get(IDref)
    const tryEcru = () => ecruMap.get(IDref)
    const tryFil = () => filMap.get(IDref)
    let order: Array<() => string | undefined>
    // Same ordering as the detail endpoint: type=1 (tricoteur) line ref
    // is the OUTPUT écru, not the input yarn. See the comment block in
    // the detail endpoint's resolveRef for the legacy 8582 evidence.
    if (typeKind === 2) order = [tryFini, tryEcru, tryFil]
    else if (typeKind === 1) order = [tryEcru, tryFini, tryFil]
    else order = [tryEcru, tryFini, tryFil]
    for (const fn of order) {
      const hit = fn()
      if (hit !== undefined) return hit
    }
    return ''
  }
  if (colorisIds.length > 0) {
    const [finiC, ecruC] = await Promise.all([
      query<{ IDref_fini_colori: number; reference: string | null }>(
        `SELECT IDref_fini_colori, reference FROM ref_fini_colori WHERE IDref_fini_colori IN (${colorisIds.join(',')})`,
      ),
      query<{ IDcolori_ecru: number; reference: string | null }>(
        `SELECT IDcolori_ecru, reference FROM colori_ecru WHERE IDcolori_ecru IN (${colorisIds.join(',')})`,
      ),
    ])
    for (const c of await fixEncoding(finiC, 'ref_fini_colori', 'IDref_fini_colori', ['reference']))
      colorisFiniMap.set(c.IDref_fini_colori, c.reference ?? '')
    for (const c of await fixEncoding(ecruC, 'colori_ecru', 'IDcolori_ecru', ['reference']))
      colorisEcruMap.set(c.IDcolori_ecru, c.reference ?? '')
  }
  // type=2 coloris catalog depends on ref_fini.avec_teinture (0 = wash →
  // colori_ecru; 1/2 = dyed → ref_fini_colori). See the detail endpoint.
  function resolveColoris(IDcoloris: number, typeKind: number, IDref: number): string {
    if (IDcoloris <= 0) return ''
    if (isRectiligneType(typeKind)) return rectiColoris.get(IDcoloris) ?? ''
    if (typeKind === 2) {
      const dyed = (finiAvecTeintureMap.get(IDref) ?? 1) !== 0
      return dyed
        ? (colorisFiniMap.get(IDcoloris) ?? colorisEcruMap.get(IDcoloris) ?? '')
        : (colorisEcruMap.get(IDcoloris) ?? colorisFiniMap.get(IDcoloris) ?? '')
    }
    return colorisEcruMap.get(IDcoloris) ?? colorisFiniMap.get(IDcoloris) ?? ''
  }

  const earliestDelivery = (fixedLignes
    .map((l) => (typeof l.date_livraison === 'string' ? l.date_livraison : ''))
    .filter((s: string) => /^\d{8}$/.test(s)) as string[])
    .sort()[0] ?? null
  // An urgency asked of the knitter and not answered yet (lib/urgence-sst.ts): the date wished is
  // printed, « URGENT ». An order without one names no date: the knitter gives its délai.
  const urgencesPdf = await urgencesLignes(fixedLignes.map((l) => ({
    id: Number(l.IDligne_commande_sous_traitant) || 0,
    delai: typeof l.date_livraison === 'string' ? l.date_livraison : null,
  })), todayIso())
  const earliestSouhaitee = [...urgencesPdf.values()]
    .filter((u) => u.etat !== 'repondue' && u.dateSouhaitee)
    .map((u) => u.dateSouhaitee!.replace(/-/g, ''))
    .sort()[0] ?? null

  // Quantity unit for the PDF table header + totals row. Tricoteur lines
  // (type=1) order kg of écru output; ennoblisseur (type=2) orders Ml of
  // fini. Use 'Kg' iff every line is tricoteur — fall back to 'Ml' (the
  // historical default) for ennoblisseur and mixed commandes.
  // A rectiligne order (type 4, cols / bandes) counts pieces: 'U'. The legacy
  // never mixed it with another type on one order (0 of 179 lines).
  const allTricoteur = fixedLignes.length > 0
    && fixedLignes.every((l) => Number((l as any).type_kind) === 1)
  const allRectiligne = fixedLignes.length > 0 && rectiLines.length === fixedLignes.length
  const qtyUnit: 'Ml' | 'Kg' | 'U' = allRectiligne ? 'U' : allTricoteur ? 'Kg' : 'Ml'

  return {
    numero: String(header.IDcommande_sous_traitant),
    dateCommande: formatHfsqlDateLongFr(header.date_commande),
    qty_unit: qtyUnit,
    sousTraitantNom: sousTraitantNom || '—',
    sousTraitantAdresse: cleanAddress(fixedAdresseSt[0] as any),
    adresseLivraison: cleanAddress(fixedAdresseLiv[0] as any),
    delaiLivraison: earliestDelivery ? formatHfsqlDateLongFr(earliestDelivery) : null,
    dateSouhaitee: earliestSouhaitee ? formatHfsqlDateLongFr(earliestSouhaitee) : null,
    commentaire: (header.commentaire ?? null) as string | null,
    // Automatic quality comments (Qualité › Actions). Resolved live rather than
    // copied into commande_sous_traitant.commentaire — legacy never persisted
    // them either (no order comment in the DB contains a mention's text), and
    // keeping them dynamic means editing an action updates every future bon de
    // commande instead of only the ones printed after the edit.
    mentionsQualite: await mentionTextsForCommande(id),
    lignes: fixedLignes.map((l) => {
      const refId = Number(l.IDreference) || 0
      const colId = Number(l.IDColoris) || 0
      const typeKind = Number(l.type_kind) || 0
      const lid = Number(l.IDligne_commande_sous_traitant) || 0
      const dl = formatHfsqlDateFr(l.date_livraison) || null
      const ddRaw = typeof l.date_delai === 'string' ? l.date_delai : ''
      const dd = formatHfsqlDateFr(ddRaw) || null

      // Pull the fini extras (only meaningful for type=2 ennoblisseur
      // lines, but we attempt for all and the maps just miss for non-fini).
      const finiExtra = typeKind === 2 ? finiExtrasMap.get(refId) : null

      // Resolve the écru pointed to by the fini (article initial). For
      // ecru lines (type=0), the line's own IDreference IS the écru.
      const ecruId = finiExtra?.IDref_ecru || (typeKind === 0 ? refId : 0)
      const ecruExtra = ecruId > 0 ? ecruExtrasMap.get(ecruId) : null
      // The line's coloris is a colori_ecru on écru lines and on wash-only
      // finis — that is what scopes the composition rows. A dyed fini's
      // IDColoris is a ref_fini_colori, meaningless here → unscoped rows.
      const washOnly = typeKind === 2 && (finiAvecTeintureMap.get(refId) ?? 1) === 0
      const coloriEcruId = typeKind === 0 || washOnly ? colId : 0
      const derivedComposition = ecruId > 0
        ? formatCompositionLabel(compositionByEcru.get(ecruId) ?? [], coloriEcruId, (fid) => refFilNames.get(fid))
        : null

      const recti = isRectiligneType(typeKind)
      return {
        id: lid,
        ref_label: resolveRef(refId, typeKind) || null,
        colori_reference: resolveColoris(colId, typeKind, refId) || null,
        ref_designation: recti ? (rectiRefs.get(refId)?.designation || null) : (finiExtra?.designation ?? null),
        fils_label: recti ? (rectiFils.get(`${refId}:${colId}`) || null) : null,
        ref_presentation: derivePresentation(finiExtra?.conditionnement ?? null),
        traitements: treatmentsByFini.get(refId) ?? [],
        poids_gm2: finiExtra?.poids_Moy ?? null,
        laize_cm: finiExtra?.laizeHT_Moy ?? null,
        rendement_ml_kg: finiExtra?.rendement ?? null,
        ecru_label: buildEcruLabel(ecruExtra, derivedComposition),
        quantite: l.quantite == null ? null : Number(l.quantite),
        prix: l.prix == null ? null : Number(l.prix),
        total_kg_ecru_lie: kgByLine.get(lid) ?? 0,
        date_livraison: dl,
        date_delai: dd && dl && dd !== dl ? dd : null,
        pieces: piecesByLine.get(lid) ?? [],
      }
    }),
  }
}

// "OUVERT AU LARGE" / "TUBULAIRE" / "PLIÉ" distilled from the long
// ref_fini.conditionnement free-text (multi-line description). Returns
// null when no recognized keyword is present so the PDF skips the row
// entirely.
function derivePresentation(conditionnement: string | null): string | null {
  if (!conditionnement) return null
  const s = conditionnement.toLowerCase()
  if (s.includes('au large')) return 'OUVERT AU LARGE'
  if (s.includes('tubulaire')) return 'TUBULAIRE'
  if (s.includes('plié') || s.includes('plie ')) return 'PLIÉ'
  return null
}

/** « <ref> — écru : <désignation> — <composition> ». The composition is the
 *  fiche's free text when someone typed one, otherwise the label derived from
 *  `composition_ecru` (LIVA #1157). Exported for the PDF guard. */
export function buildEcruLabel(
  e: { reference: string | null; designation: string | null; composition: string | null } | null | undefined,
  derivedComposition: string | null = null,
): string | null {
  if (!e) return null
  const parts: string[] = []
  if (e.reference) parts.push(e.reference)
  // The legacy report renders "ARTICLE INITIAL : DF85/55 - ecru : <desc>" —
  // we keep the "ecru" hint inline so the bilingual row reads cleanly.
  if (e.designation) parts.push(`écru : ${e.designation}`)
  else parts.push('écru')
  const composition = (e.composition ?? '').trim() || derivedComposition
  if (composition) parts.push(composition)
  return parts.join(' — ')
}

export async function renderCommandePdfBuffer(data: CommandeSoustraitantPdfData, opts: { sansPrix?: boolean } = {}): Promise<Buffer> {
  return renderToBuffer(
    React.createElement(CommandeSoustraitantPdf, { data, sansPrix: opts.sansPrix === true }) as unknown as React.ReactElement<
      import('@react-pdf/renderer').DocumentProps
    >,
  )
}

commandesSousTraitantRouter.get('/:id/pdf', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }

    const data = await buildCommandePdfData(id)
    if (!data) { res.status(404).json({ error: 'Commande not found' }); return }

    const buffer = await renderCommandePdfBuffer(data)

    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader(
      'Content-Disposition',
      `inline; filename="commande-sous-traitant-${data.numero}.pdf"`,
    )
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.send(buffer)
  } catch (err) {
    console.error('Error rendering commande-sous-traitant PDF:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Email defaults + send ────────────────────────────────

interface EmailRecipientPayload {
  email: string
  name?: string
  source: 'contact'
  contactId: number
}

interface EmailDefaultsPayload {
  recipients: { selected: EmailRecipientPayload[]; suggestions: EmailRecipientPayload[] }
  subject: string
  body: string
  sousTraitantNom: string
  numero: string
  /** Pre-filled Cc addresses (the dialog hydrates its Cc field from this). */
  cc?: string[]
  /** The dialog's tickable attachments (the RC on a stabilités soumission, LIVA #1349). */
  optional_attachments?: Array<{ id: string; default_checked: boolean }>
}

async function buildEmailDefaults(id: number): Promise<EmailDefaultsPayload | null> {
  const rows = await query<{ IDsous_traitant: number }>(
    `SELECT IDsous_traitant FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${id}`,
  )
  if (rows.length === 0) return null
  const idSt = n((rows[0] as any).IDsous_traitant)

  const [stRows, contactRows] = await Promise.all([
    query<{ IDsous_traitant: number; nom: unknown }>(
      `SELECT IDsous_traitant, CONVERT(nom USING 'UTF-8') AS nom FROM sous_traitant WHERE IDsous_traitant = ${idSt}`,
    ),
    query<{
      IDcontact: number
      nom: string | null
      prenom: string | null
      mail: string | null
      envoi_commande: number | null
      est_visible: number | null
    }>(
      `SELECT IDcontact, nom, prenom, mail, envoi_commande, est_visible
       FROM contact
       WHERE IDsous_traitant = ${idSt}`,
    ),
  ])
  const decode = (v: unknown): string | null => {
    if (v instanceof ArrayBuffer) return Buffer.from(v).toString('utf8')
    if (typeof v === 'string') return v
    return null
  }
  const sousTraitantNom = decode((stRows[0] as any)?.nom) ?? ''
  const fixedContacts = await fixEncoding(contactRows, 'contact', 'IDcontact', ['nom', 'prenom', 'mail'])

  const selected: EmailRecipientPayload[] = []
  const suggestions: EmailRecipientPayload[] = []
  const seen = new Set<string>()
  for (const c of fixedContacts as any[]) {
    if (c.est_visible === 0) continue
    const raw = (c.mail ?? '').toString().trim()
    if (!raw) continue
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) continue
    const key = raw.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const displayName = [c.prenom, c.nom]
      .map((s: string | null) => (s ?? '').toString().trim())
      .filter((s: string) => s.length > 0)
      .join(' ')
    const recipient: EmailRecipientPayload = {
      email: raw,
      source: 'contact',
      contactId: n(c.IDcontact),
    }
    if (displayName) recipient.name = displayName
    if (c.envoi_commande === 1) selected.push(recipient)
    else suggestions.push(recipient)
  }

  const numero = String(id)
  // An urgency asked on a line and still awaited (lib/urgence-sst.ts): the bon prints « URGENT ·
  // souhaité le … », its mail says it too — an order born urgent needs no second mail.
  const lignesCmd = await query<{ IDligne_commande_sous_traitant: number; date_livraison: string | null }>(
    `SELECT IDligne_commande_sous_traitant, date_livraison FROM ligne_commande_sous_traitant WHERE IDcommande_sous_traitant = ${id}`,
  )
  const souhaitee = [...(await urgencesLignes(lignesCmd.map((l) => ({ id: n(l.IDligne_commande_sous_traitant), delai: typeof l.date_livraison === 'string' ? l.date_livraison : null })), todayIso())).values()]
    .filter((u) => u.etat !== 'repondue' && u.dateSouhaitee).map((u) => u.dateSouhaitee!).sort()[0] ?? null
  const souhaiteeFr = souhaitee ? `${souhaitee.slice(8, 10)}/${souhaitee.slice(5, 7)}/${souhaitee.slice(0, 4)}` : null
  const subject = `${souhaiteeFr ? 'URGENT — ' : ''}Bon de commande sous-traitant N°${numero} — ETS Malterre`
  const body =
    `Bonjour,\n\n` +
    `Veuillez trouver ci-joint notre bon de commande N°${numero}${sousTraitantNom ? ` à destination de ${sousTraitantNom}` : ''}.\n\n` +
    (souhaiteeFr ? `Cette commande est urgente : nous souhaitons la recevoir le ${souhaiteeFr}. Pouvez-vous nous confirmer cette date, ou nous indiquer au plus vite ce qui est possible ?\n\n` : '') +
    `Merci de bien vouloir nous confirmer la bonne réception de cette commande.\n\n` +
    `Cordialement,`

  return { recipients: { selected, suggestions }, subject, body, sousTraitantNom, numero }
}

commandesSousTraitantRouter.get('/:id/email-defaults', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const defaults = await buildEmailDefaults(id)
    if (!defaults) { res.status(404).json({ error: 'Commande not found' }); return }
    res.json(defaults)
  } catch (err) {
    console.error('Error building email defaults:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const extraAttachmentSchema = z.object({
  filename: z.string().min(1).max(255),
  content_base64: z.string().min(1),
  content_type: z.string().min(1).max(100),
})

const emailBody = z.object({
  to: z.array(z.string().email()).min(1, 'At least one recipient is required'),
  cc: z.array(z.string().email()).optional(),
  bcc: z.array(z.string().email()).optional(),
  subject: z.string().min(1).max(500),
  body: z.string().min(1).max(20000),
  attach_pdf: z.boolean().optional(),
  extra_attachments: z.array(extraAttachmentSchema).optional(),
  // Dev-only "Faux envoi" support — when true on a non-production server,
  // we skip the Gmail send but still run every side effect (envoi_email
  // row, sstatut Non_Envoye → Attente_Delai). Lets the operator exercise
  // status transitions in dev without spamming real ennoblisseurs.
  dev_skip_send: z.boolean().optional(),
})

/** True when the server is allowed to honour the `dev_skip_send` flag.
 *  Tied to NODE_ENV so a production build silently ignores it even if a
 *  client (e.g. a curl test) tries to set it. */
const ALLOW_DEV_SKIP_SEND = process.env.NODE_ENV !== 'production'

/** The sender of a mail written by a user: its mapped address and « Prénom Nom — ETS Malterre ».
 *  Null when the account has no address (the caller answers 400 `no_sender_email`). */
async function expediteurDe(userId: number): Promise<{ from: string; fromName: string } | null> {
  const senderEmail = await getUserEmail(userId)
  if (!senderEmail) return null
  const userRows = await query<{ prenom: string | null; nom: string | null }>(
    `SELECT IDutilisateur, prenom, nom FROM utilisateur WHERE IDutilisateur = ${userId}`,
  )
  const fixedUser = await fixEncoding(userRows, 'utilisateur', 'IDutilisateur', ['prenom', 'nom'])
  const u = (fixedUser[0] as any) ?? null
  const displayName = u
    ? [u.prenom, u.nom].filter((x: string | null) => x && x.trim()).map((x: string) => x.trim()).join(' ')
    : ''
  return { from: senderEmail, fromName: displayName ? `${displayName} — ETS Malterre` : 'ETS Malterre' }
}

const MESSAGE_SANS_ADRESSE = "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans Paramètres › Utilisateurs."

commandesSousTraitantRouter.post('/:id/email', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }

    const parsed = emailBody.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return
    }

    // Dev-only fake send — skip everything that talks to Gmail (sender
    // email lookup, PDF rendering, sendMail) but still log envoi_email +
    // flip sstatut below. Bypassing the sender-email check is intentional
    // so a developer without an email mapping can still exercise the
    // status transitions.
    const devSkip = parsed.data.dev_skip_send === true && ALLOW_DEV_SKIP_SEND

    let messageId: string
    if (devSkip) {
      messageId = `dev-skip-${Date.now()}`
      console.log(`[dev-skip-send] commande_sst #${id} — fake send to ${parsed.data.to.join(', ')}`)
    } else {
      const senderEmail = await getUserEmail(req.userId)
      if (!senderEmail) {
        res.status(400).json({
          error: 'no_sender_email',
          message:
            "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans Paramètres › Utilisateurs.",
        })
        return
      }

      const userRows = await query<{ prenom: string | null; nom: string | null }>(
        `SELECT IDutilisateur, prenom, nom FROM utilisateur WHERE IDutilisateur = ${req.userId}`,
      )
      const fixedUser = await fixEncoding(userRows, 'utilisateur', 'IDutilisateur', ['prenom', 'nom'])
      const u = (fixedUser[0] as any) ?? null
      const displayName = u
        ? [u.prenom, u.nom].filter((s: string | null) => s && s.trim()).map((s: string) => s.trim()).join(' ')
        : ''
      const fromName = displayName ? `${displayName} — ETS Malterre` : 'ETS Malterre'

      const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = []
      if (parsed.data.attach_pdf !== false) {
        const data = await buildCommandePdfData(id)
        if (!data) { res.status(404).json({ error: 'Commande not found' }); return }
        const buffer = await renderCommandePdfBuffer(data)
        attachments.push({
          filename: `commande-sous-traitant-${data.numero}.pdf`,
          content: buffer,
          contentType: 'application/pdf',
        })
      }
      for (const a of parsed.data.extra_attachments ?? []) {
        attachments.push({
          filename: a.filename,
          content: Buffer.from(a.content_base64, 'base64'),
          contentType: a.content_type,
        })
      }

      messageId = await sendMail({
        from: senderEmail,
        fromName,
        to: parsed.data.to,
        cc: parsed.data.cc,
        bcc: parsed.data.bcc,
        subject: parsed.data.subject,
        body: parsed.data.body,
        attachments: attachments.length > 0 ? attachments : undefined,
      })
    }

    // Audit: log one envoi_email row per recipient with IDtype_doc=13
    // ("commande sst"). The historique tab and the Non_Envoye →
    // Attente_Delai phase transition both key off this row's presence,
    // and the legacy WinDev app surfaces it in its own UI.
    const allRecipients = [...parsed.data.to, ...(parsed.data.cc ?? [])]
    let societe = ''
    try {
      const stRows = await query<{ IDsous_traitant: number; nom: unknown }>(
        `SELECT cst.IDsous_traitant, CONVERT(st.nom USING 'UTF-8') AS nom
         FROM commande_sous_traitant cst
         JOIN sous_traitant st ON st.IDsous_traitant = cst.IDsous_traitant
         WHERE cst.IDcommande_sous_traitant = ${id}`,
      )
      const raw = stRows[0]?.nom
      if (raw instanceof ArrayBuffer) societe = Buffer.from(raw).toString('utf8')
      else if (typeof raw === 'string') societe = raw
    } catch {
      // Audit field is informational; fall back to empty.
    }
    await logEnvoiEmails(13, id, allRecipients, societe)
    await noterCommandeSst({ idcommande: id, evenement: 'bon_commande', par: { id: req.userId, nom: await nomUtilisateur(req.userId) } })

    // State machine: bon de commande has now been sent → flip every
    // still-Non_Envoye line to Attente_Delai. We intentionally do NOT
    // touch lines already in En_Cours / Terminé / other legacy values —
    // the flip is one-way and idempotent.
    try {
      await query(
        `UPDATE ligne_commande_sous_traitant
         SET sstatut = '${STATUT_ATTENTE_DELAI}'
         WHERE IDcommande_sous_traitant = ${id}
           AND sstatut = '${STATUT_NON_ENVOYE}'`,
      )
    } catch (e) {
      console.error('sstatut Non_Envoye → Attente_Delai failed for commande', id, e)
    }

    // Relance reminder: seed `date_notif` 3 working days ahead so the
    // "Attente Délai" urgency frame has an anchor. Only when none is set
    // yet — a date the employee already adjusted is left untouched, and so
    // is one from an earlier send (re-sending does not restart the clock).
    try {
      const cur = await query<{ date_notif: string | null }>(
        `SELECT date_notif FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${id}`,
      )
      const dn = (cur[0]?.date_notif ?? '').toString()
      if (!/^\d{8}$/.test(dn)) {
        await query(
          `UPDATE commande_sous_traitant SET date_notif = '${plusOuvres(todayIso(), DELAI_PREMIERE_DEMANDE_J).replace(/-/g, '')}'
           WHERE IDcommande_sous_traitant = ${id}`,
        )
      }
    } catch (e) {
      console.error('date_notif seed failed for commande', id, e)
    }

    res.json({ ok: true, messageId })
  } catch (err) {
    console.error('Error sending commande-sous-traitant email:', err)
    const message = err instanceof Error ? err.message : 'Internal server error'
    res.status(500).json({ error: 'send_failed', message })
  }
})

// ── Computed phase — replaces the binary "en cours / terminée" pill ───
//
// The legacy header status (`est_soldee` 0/1) only tells us whether the
// commande is open or closed. The actual workflow phase is much richer —
// the operator wants to see "Soumis au client" / "En reprise" / "En
// contrôle" / "En cours" at a glance. We derive that phase on read from:
//
//   - `est_soldee`                   → "terminée" (overrides everything)
//   - `commande_client.est_soldee` on the TRM mirror (IDcommande_ETM = this
//     sst) → "soldée par TRM": Tricotage Malterre has finished the knitting
//     (all its OFs terminés, all rolls shipped — TRM's API enforces that)
//     and is waiting for ETM to check reception and close its own order.
//     Decision of 2026-09-02 (LIVA #1100): the two companies each close
//     their own ledger; nothing writes the other side's flag.
//   - `stock_fini.IDetat_stock_fini` → "en reprise" / "en contrôle"
//   - `envoi_email.IDtype_doc=28`    → "soumis au client"
//
// Priority (top-down, first match wins): terminée > trm_soldee > en_reprise
// > soumis > en_controle > en_cours. The phase is informational only —
// `est_soldee` remains the sole write gate (`refuseIfTerminee` is unchanged).

export type SstPhase =
  | 'non_envoye'
  | 'attente_delai'
  | 'en_cours'
  | 'en_controle'
  | 'soumis'
  | 'en_reprise'
  | 'trm_soldee'
  | 'terminee'
  // Tricotage only (lib/sst-tricotage.ts).
  | Exclude<TricotagePhase, 'non_envoye' | 'attente_delai' | 'trm_soldee' | 'terminee'>
  // Ennoblissement only (lib/cycle-ennoblissement.ts).
  | Exclude<EtapeCommande, 'non_envoye' | 'attente_delai' | 'terminee'>

/** Sub-classify the open commande (est_soldee=0, no reprise/soumis/en_controle
 *  signal) into non_envoye / attente_delai / en_cours by reading its lines. */
async function classifyEnCoursBucket(commandeId: number): Promise<'non_envoye' | 'attente_delai' | 'en_cours'> {
  const rows = await query<{ sstatut: string | null }>(
    `SELECT sstatut FROM ligne_commande_sous_traitant WHERE IDcommande_sous_traitant = ${commandeId}`,
  )
  if (rows.length === 0) return 'non_envoye'
  let max: 0 | 1 | 2 = 0
  for (const r of rows) {
    const rank = lineStatutRank(r.sstatut)
    if (rank > max) max = rank
  }
  if (max === 2) return 'en_cours'
  if (max === 1) return 'attente_delai'
  return 'non_envoye'
}

/** Compute the phase for a single commande. Used by the detail endpoint. */
async function computePhase(commandeId: number, est_soldee: number): Promise<SstPhase> {
  if (est_soldee === 1) return 'terminee'

  // Soldée par TRM — the sister company closed its mirror of this order.
  const trmSoldee = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM commande_client
     WHERE IDcommande_ETM = ${commandeId} AND est_soldee = 1`,
  )
  if (Number(trmSoldee[0]?.n) > 0) return 'trm_soldee'

  // Reprise — any received roll currently flagged for redo.
  const reprise = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM stock_fini sf
     JOIN ligne_commande_sous_traitant lcs
       ON lcs.IDligne_commande_sous_traitant = sf.IDref_commande_source
     WHERE lcs.IDcommande_sous_traitant = ${commandeId}
       AND sf.IDetat_stock_fini = 2`,
  )
  if (Number(reprise[0]?.n) > 0) return 'en_reprise'

  // Soumis au client — at least one envoi_email row was logged for this
  // commande (TYPE_DOC_SOUMISSION_LOT_CLIENT = 15). Linux iODBC bridge
  // can't tokenize `invalidé` so we omit it from the SQL and prune in JS
  // via filterActiveSoumisRows. Windows keeps the SQL predicate.
  let isSoumis = false
  if (IS_WINDOWS) {
    const soumis = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM envoi_email
       WHERE IDtype_doc = ${TYPE_DOC_SOUMISSION_LOT_CLIENT}
         AND IDreference = ${commandeId}
         ${SOUMIS_INVALIDE_SQL_PREDICATE}`,
    )
    isSoumis = Number(soumis[0]?.n) > 0
  } else {
    const rows = await query<Record<string, unknown>>(
      `SELECT * FROM envoi_email
       WHERE IDtype_doc = ${TYPE_DOC_SOUMISSION_LOT_CLIENT}
         AND IDreference = ${commandeId}`,
    )
    isSoumis = filterActiveSoumisRows(rows).length > 0
  }
  if (isSoumis) return 'soumis'

  // En contrôle — at least one roll has been received.
  const reception = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM stock_fini sf
     JOIN ligne_commande_sous_traitant lcs
       ON lcs.IDligne_commande_sous_traitant = sf.IDref_commande_source
     WHERE lcs.IDcommande_sous_traitant = ${commandeId}`,
  )
  if (Number(reception[0]?.n) > 0) return 'en_controle'

  // Open bucket — sub-classify via line sstatut ranks.
  return classifyEnCoursBucket(commandeId)
}

/** Batched variant for the list endpoint — runs three flat IN-queries
 *  and merges signals in JS. Returns a Map<commandeId, phase>. */
async function computePhasesBatch(
  rows: Array<{ id: number; est_soldee: number }>,
): Promise<Map<number, SstPhase>> {
  const out = new Map<number, SstPhase>()
  if (rows.length === 0) return out

  const openIds: number[] = []
  for (const r of rows) {
    if (r.est_soldee === 1) {
      out.set(r.id, 'terminee')
    } else {
      openIds.push(r.id)
    }
  }
  if (openIds.length === 0) return out

  const idList = openIds.join(',')

  // 0) Soldée par TRM — mirrors of these open orders that TRM has closed.
  const trmSoldeeRows = await query<{ IDcommande_ETM: number }>(
    `SELECT IDcommande_ETM FROM commande_client
     WHERE IDcommande_ETM IN (${idList}) AND est_soldee = 1`,
  )
  const trmSoldeeSet = new Set(trmSoldeeRows.map((r) => Number(r.IDcommande_ETM)))

  // 1) Reprise — group reprise rolls by commande.
  const repriseRows = await query<{ IDcommande_sous_traitant: number }>(
    `SELECT DISTINCT lcs.IDcommande_sous_traitant
     FROM stock_fini sf
     JOIN ligne_commande_sous_traitant lcs
       ON lcs.IDligne_commande_sous_traitant = sf.IDref_commande_source
     WHERE lcs.IDcommande_sous_traitant IN (${idList})
       AND sf.IDetat_stock_fini = 2`,
  )
  const repriseSet = new Set(repriseRows.map((r) => Number(r.IDcommande_sous_traitant)))

  // 2) Soumis au client — Linux iODBC bridge can't tokenize `invalidé`,
  // so on Linux we read SELECT * for the type_doc + idList scope and prune
  // in JS via filterActiveSoumisRows.
  let soumisRows: { IDreference: number }[]
  if (IS_WINDOWS) {
    soumisRows = await query<{ IDreference: number }>(
      `SELECT DISTINCT IDreference FROM envoi_email
       WHERE IDtype_doc = ${TYPE_DOC_SOUMISSION_LOT_CLIENT}
         AND IDreference IN (${idList})
         ${SOUMIS_INVALIDE_SQL_PREDICATE}`,
    )
  } else {
    const rows = await query<Record<string, unknown>>(
      `SELECT * FROM envoi_email
       WHERE IDtype_doc = ${TYPE_DOC_SOUMISSION_LOT_CLIENT}
         AND IDreference IN (${idList})`,
    )
    const active = filterActiveSoumisRows(rows)
    const seen = new Set<number>()
    soumisRows = []
    for (const r of active) {
      const id = Number((r as any).IDreference) || 0
      if (id > 0 && !seen.has(id)) { seen.add(id); soumisRows.push({ IDreference: id }) }
    }
  }
  const soumisSet = new Set(soumisRows.map((r) => Number(r.IDreference)))

  // 3) Any reception at all.
  const receptionRows = await query<{ IDcommande_sous_traitant: number }>(
    `SELECT DISTINCT lcs.IDcommande_sous_traitant
     FROM stock_fini sf
     JOIN ligne_commande_sous_traitant lcs
       ON lcs.IDligne_commande_sous_traitant = sf.IDref_commande_source
     WHERE lcs.IDcommande_sous_traitant IN (${idList})`,
  )
  const receptionSet = new Set(receptionRows.map((r) => Number(r.IDcommande_sous_traitant)))

  // Bucket the remaining "open" ids (no reprise / soumis / en_controle
  // signal) by line sstatut: read all their lines in one IN-query and
  // compute MAX(rank) per commande.
  const enCoursBucketIds = openIds.filter(
    (id) => !repriseSet.has(id) && !soumisSet.has(id) && !receptionSet.has(id),
  )
  const maxRankByCmd = new Map<number, 0 | 1 | 2>()
  if (enCoursBucketIds.length > 0) {
    const lineRows = await query<{ IDcommande_sous_traitant: number; sstatut: string | null }>(
      `SELECT IDcommande_sous_traitant, sstatut
       FROM ligne_commande_sous_traitant
       WHERE IDcommande_sous_traitant IN (${enCoursBucketIds.join(',')})`,
    )
    for (const r of lineRows) {
      const cmdId = Number(r.IDcommande_sous_traitant)
      const rank = lineStatutRank(r.sstatut)
      const prev = maxRankByCmd.get(cmdId) ?? 0
      if (rank > prev) maxRankByCmd.set(cmdId, rank)
    }
  }

  for (const id of openIds) {
    if (trmSoldeeSet.has(id)) out.set(id, 'trm_soldee')
    else if (repriseSet.has(id)) out.set(id, 'en_reprise')
    else if (soumisSet.has(id)) out.set(id, 'soumis')
    else if (receptionSet.has(id)) out.set(id, 'en_controle')
    else {
      const rank = maxRankByCmd.get(id) ?? 0
      if (rank === 2) out.set(id, 'en_cours')
      else if (rank === 1) out.set(id, 'attente_delai')
      else out.set(id, 'non_envoye')
    }
  }
  return out
}

// ── envoi_email logging — shared with the étude-coloris path ─────
//
// `envoi_email` is the legacy WinDev audit log of every recipient an email
// has been sent to. We use it server-side as the canonical "this commande
// has been soumis to the client" signal — the new computed phase reads
// from this table.
//
// The `IDtype_doc` values are a small global enum keyed off the legacy
// `type_doc` lookup. The sst Soumission-Lot-Client flow uses `15`
// (`type_doc.nom = 'soumission'`) to stay legacy-compatible — the
// WinDev app has been logging sst soumissions with this code since
// 2021 (3 279 rows of type=15 all reference a real commande_sous_-
// traitant, with `notes` carrying the lot identifier like "MA105741").
// We mirror the same convention on send so the legacy app can read our
// outgoing soumissions out of envoi_email alongside its own.
const TYPE_DOC_SOUMISSION_LOT_CLIENT = 15

function nowHfsqlDatetime(): string {
  const d = new Date()
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.`
    + `${pad(d.getMilliseconds(), 3)}`
}

/** Insert one envoi_email row per recipient. Mirrors the helper in
 *  `etudes-coloris.ts` plus an optional `notes` field — the legacy
 *  sst-soumission convention stores the lot identifier there
 *  ("MA105741", "MA107896 (reprise)", …) so the WinDev app surfaces
 *  it in its UI. Failures are swallowed (logged) so the send response
 *  path isn't affected. */
async function logEnvoiEmails(
  idTypeDoc: number,
  idReference: number,
  recipients: string[],
  societe: string,
  notes: string = '',
): Promise<void> {
  if (recipients.length === 0) return
  const ts = nowHfsqlDatetime()
  for (const raw of recipients) {
    const addr = String(raw).trim()
    if (!addr) continue
    try {
      if (canNameAccented()) {
        await query(
          `INSERT INTO envoi_email
             (DATE, adresse, société, IDreference, invalidé, notes, IDtype_doc)
           VALUES
             ('${ts}', ${sqlText(addr)}, ${sqlText(societe || '')}, ${idReference}, 0, ${sqlText(notes || '')}, ${idTypeDoc})`,
        )
      } else {
        // Linux iODBC bridge can't tokenize the accented identifiers
        // `société`/`invalidé` — naming them throws [HY090] ("Unexpected word")
        // and the row is never written, while the email still goes out. That's
        // how soumissions silently failed to flip the phase to "soumis" and
        // never appeared in the historique (bon-de-commande logging too).
        // Omit both columns: HFSQL zero-fills `invalidé` (= 0 = active, what the
        // soumis-check wants) and leaves `société` empty (display-only).
        // Validated against the prod bridge. Values go through sqlText() so
        // accented input still survives the bridge.
        await query(
          `INSERT INTO envoi_email
             (DATE, adresse, IDreference, notes, IDtype_doc)
           VALUES
             ('${ts}', ${sqlText(addr)}, ${idReference}, ${sqlText(notes || '')}, ${idTypeDoc})`,
        )
      }
    } catch (e) {
      console.error(`envoi_email log failed (${idTypeDoc}/${idReference}/${addr}):`, (e as Error).message)
    }
  }
}

// ── Soumission Lot — feature ─────────────────────────────
//
// A sst commande is "soumissable au client" when at least one of its lines
// is linked (via affected écru OR received fini) to a client commande whose
// (IDclient, IDref_fini) tuple has a designation_client row with
// soumettre = 1 AND archivé = 0.
//
// Two flavours of eligible candidate:
//
//   `kind: 'received'`
//     A fini roll exists (stock_fini back-linked via IDref_commande_source,
//     reserved to a client via IDligne_commande_client). The lot string is
//     the actual fini lot (e.g. "MA108391") and we know nb_rolls + Σmetrage.
//     Grouped by (IDref_fini, IDColoris, lot, IDcommande_client) so a
//     physical batch split across multiple client orders becomes multiple
//     candidates (one PDF per client).
//
//   `kind: 'manual'`
//     The fini hasn't been received yet but the line has affected écrus
//     reserved to a client (stock_ecru.IDref_commande_affectation = line,
//     stock_ecru.IDligne_commande_client → commande_client → client). The
//     legacy WinDev app allowed soumission in this state with a user-typed
//     lot. We surface one candidate per (line ref_fini, line coloris,
//     IDcommande_client) tuple, with an empty `lot` — the picker prompts
//     the user. Suppressed when a received candidate already covers the
//     same (IDref_fini, IDColoris, IDcommande_client) so we don't duplicate.

interface EligibleLot {
  kind: 'received' | 'manual'
  // Composite key parts (drive the PDF/email URL)
  IDref_fini: number
  IDColoris: number
  lot: string                  // '' for manual — user types it
  IDcommande_client: number
  // Resolved display fields
  IDclient: number
  client_nom: string
  ref_malterre: string         // ref_fini.reference
  client_designation: string   // designation_client.designation (= ref client)
  coloris_reference: string
  numero: number               // commande_client.numero — disambiguates same-client/ref/coloris cards
  date_commande: string        // commande_client.date_commande (YYYYMMDD)
  nb_rolls: number             // 0 for manual
  total_metrage: number        // 0 for manual (planned qty comes from the line at render time)
  /** The soumissions the client asks for this reference (designation_client.soumettre
   *  bits, LIVA #1313). A manual candidate is offered only for a coloris one. */
  natures: NatureSoumission[]
  /** The dye line the lot belongs to (manual: the line the écru is affected to). */
  ligneId: number
  // React-friendly key
  key: string
}

export async function findEligibleLots(commandeId: number): Promise<EligibleLot[]> {
  // 1) Lines belonging to this commande_sous_traitant. Carry the line's
  //    own (IDreference=IDref_fini for type=2 ennoblisseur, IDColoris) so
  //    the manual path can emit a candidate even when no fini rolls exist.
  const lineRows = await query<{
    IDligne_commande_sous_traitant: number
    IDreference: number
    IDColoris: number
    type_kind: number
  }>(
    `SELECT IDligne_commande_sous_traitant, IDreference, IDColoris, type AS type_kind
     FROM ligne_commande_sous_traitant
     WHERE IDcommande_sous_traitant = ${commandeId}`,
  )
  const lineIds = lineRows.map((r) => Number(r.IDligne_commande_sous_traitant)).filter((x) => x > 0)
  if (lineIds.length === 0) return []
  // type=2 (ennoblisseur) lines: line.IDreference IS ref_fini, line.IDColoris
  // IS the fini coloris (ref_fini_colori). Only these can be soumis to a
  // client — tricoteur (type=1) and the rare type=0 emit no fini.
  const enLines = lineRows.filter((l) => Number(l.type_kind) === 2)
  // Lookup: lineId → (ref_fini, coloris) for manual fallback
  const lineRefMap = new Map<number, { IDref_fini: number; IDColoris: number }>()
  for (const l of enLines) {
    lineRefMap.set(Number(l.IDligne_commande_sous_traitant), {
      IDref_fini: Number(l.IDreference),
      IDColoris: Number(l.IDColoris),
    })
  }

  // ── 2a) Received: fini rolls with a client-order reservation.
  interface GroupAcc {
    kind: 'received' | 'manual'
    ligneId: number
    IDref_fini: number
    IDColoris: number
    lot: string
    IDcommande_client: number
    IDclient: number
    nb_rolls: number
    total_metrage: number
  }
  const groups = new Map<string, GroupAcc>()
  const finiRows = await query<{
    IDref_fini: number
    IDColoris: number
    lot: string | null
    IDligne_commande_client: number
    metrage: number | null
    IDref_commande_source: number
  }>(
    `SELECT IDstock_fini, IDref_fini, IDColoris, lot, IDligne_commande_client, metrage, IDref_commande_source
     FROM stock_fini
     WHERE IDref_commande_source IN (${lineIds.join(',')})
       AND IDligne_commande_client > 0`,
  )
  const fixedFini = await fixEncoding(finiRows as any[], 'stock_fini', 'IDstock_fini', ['lot'])

  // Resolve IDligne_commande_client → IDcommande_client (shared by fini + écru).
  const finiLccIds = new Set<number>(fixedFini.map((r: any) => n(r.IDligne_commande_client)).filter((x) => x > 0))

  // ── 2b) Manual: écru rolls affected to this commande's lines with a
  //       client-order reservation. The fini lot doesn't exist yet — the
  //       user types it at picker time.
  const ecruRowsAll = await query<{
    IDstock_ecru: number
    IDref_commande_affectation: number
    IDligne_commande_client: number
  }>(
    `SELECT IDstock_ecru, IDref_commande_affectation, IDligne_commande_client
     FROM stock_ecru
     WHERE IDref_commande_affectation IN (${lineIds.join(',')})
       AND IDligne_commande_client > 0`,
  )
  // A dyed écru keeps its reservation pointer, but the fini roll owns the
  // reservation from then on (#1188): a consumed piece never makes a
  // « lot à saisir » candidate — its lot is already received (LIVA #1302).
  const consumedEcru = await consumedEcruIds(ecruRowsAll.map((r) => n(r.IDstock_ecru)))
  const ecruRows = ecruRowsAll.filter((r) => !consumedEcru.has(n(r.IDstock_ecru)))

  // Combine all client-order ids we need to resolve.
  const ecruLccIds = new Set<number>(ecruRows.map((r) => Number(r.IDligne_commande_client)).filter((x) => x > 0))
  const allLccIds = Array.from(new Set<number>([...finiLccIds, ...ecruLccIds]))

  // ── 3) Resolve IDligne_commande_client → IDcommande_client.
  const lccToCc = new Map<number, number>()
  if (allLccIds.length > 0) {
    const lccRows = await query<{ IDligne_commande_client: number; IDcommande_client: number }>(
      `SELECT IDligne_commande_client, IDcommande_client FROM ligne_commande_client
       WHERE IDligne_commande_client IN (${allLccIds.join(',')})`,
    )
    for (const r of lccRows) lccToCc.set(n(r.IDligne_commande_client), n(r.IDcommande_client))
  }

  // ── 4) Resolve IDcommande_client → IDclient.
  const ccIds = Array.from(new Set(Array.from(lccToCc.values()))).filter((x) => x > 0)
  const ccToClient = new Map<number, number>()
  if (ccIds.length > 0) {
    const ccRows = await query<{ IDcommande_client: number; IDclient: number }>(
      `SELECT IDcommande_client, IDclient FROM commande_client
       WHERE IDcommande_client IN (${ccIds.join(',')})`,
    )
    for (const r of ccRows) ccToClient.set(n(r.IDcommande_client), n(r.IDclient))
  }

  // ── 5a) Build received groups keyed (IDref_fini, IDColoris, lot, ccId).
  //        Skip rolls whose lot string is empty (defensive — empty lots
  //        would group together meaninglessly).
  for (const r of fixedFini as any[]) {
    const lot = (r.lot ?? '').toString().trim()
    if (!lot) continue
    const lccId = n(r.IDligne_commande_client)
    const ccId = lccToCc.get(lccId) ?? 0
    const clientId = ccToClient.get(ccId) ?? 0
    if (ccId === 0 || clientId === 0) continue
    const idRefFini = n(r.IDref_fini)
    const idColoris = n(r.IDColoris)
    const k = `r|${idRefFini}|${idColoris}|${lot}|${ccId}`
    const acc = groups.get(k) ?? {
      kind: 'received' as const,
      ligneId: n(r.IDref_commande_source),
      IDref_fini: idRefFini,
      IDColoris: idColoris,
      lot,
      IDcommande_client: ccId,
      IDclient: clientId,
      nb_rolls: 0,
      total_metrage: 0,
    }
    acc.nb_rolls += 1
    acc.total_metrage += Number(r.metrage) || 0
    groups.set(k, acc)
  }

  // ── 5b) Build manual groups keyed (IDref_fini, IDColoris, ccId) per
  //        (line, client) tuple from écru affectations. Kept even when a
  //        received lot covers the same (ref_fini, coloris, cc): a manual
  //        candidate is a coloris soumission now (LIVA #1313), and the line's
  //        next lot, still at the dyer, is submitted before its reception.
  for (const r of ecruRows) {
    const lineId = Number(r.IDref_commande_affectation)
    const refInfo = lineRefMap.get(lineId)
    if (!refInfo) continue // tricoteur / unknown — not a fini line
    const lccId = Number(r.IDligne_commande_client)
    const ccId = lccToCc.get(lccId) ?? 0
    const clientId = ccToClient.get(ccId) ?? 0
    if (ccId === 0 || clientId === 0) continue
    const sig = `${refInfo.IDref_fini}|${refInfo.IDColoris}|${ccId}`
    const k = `m|${sig}`
    if (groups.has(k)) continue
    groups.set(k, {
      kind: 'manual',
      ligneId: lineId,
      IDref_fini: refInfo.IDref_fini,
      IDColoris: refInfo.IDColoris,
      lot: '',
      IDcommande_client: ccId,
      IDclient: clientId,
      nb_rolls: 0,
      total_metrage: 0,
    })
  }

  if (groups.size === 0) return []

  // ── 6) Filter by designation_client soumettre = 1 AND get the client's
  //       preferred reference label. `archivé` is an accented identifier —
  //       Linux iODBC bridge can't tokenize it in WHERE, and the truncated
  //       `archiv` form is bridge-output-only (also unknown to the data
  //       file). Mirror the SOUMIS_INVALIDE pattern: SELECT * (so the row
  //       carries the archive flag back under whichever key the platform
  //       surfaces), filter in JS by both keys.
  const uniqueClients = Array.from(new Set(Array.from(groups.values()).map((g) => g.IDclient)))
  const uniqueRefFini = Array.from(new Set(Array.from(groups.values()).map((g) => g.IDref_fini)))
  const dcMap = new Map<string, string>() // `${IDclient}|${IDref_fini}` → designation (fallback)
  const dcColorisMap = new Map<string, string>() // `${IDclient}|${IDref_fini}|${IDColoris}` → designation
  const dcNatures = new Map<string, NatureSoumission[]>() // `${IDclient}|${IDref_fini}` → soumissions asked
  if (uniqueClients.length > 0 && uniqueRefFini.length > 0) {
    const dcRows = await query<any>(
      `SELECT * FROM designation_client
       WHERE IDclient IN (${uniqueClients.join(',')})
         AND IDref_fini IN (${uniqueRefFini.join(',')})
         AND soumettre > 0`,
    )
    const dcActive = (dcRows as any[]).filter(
      // `archivé` is accent-mangled on the Linux bridge (`archiv?`): read by
      // prefix, never by an exact fallback list (#1090 / #1177).
      (r) => Number(pickVal(r, /^archiv/i) ?? 0) === 0,
    )
    const dcFixed = await fixEncoding(dcActive as any[], 'designation_client', 'IDdesignation_client', ['designation'])
    for (const r of dcFixed as any[]) {
      const k = `${n(r.IDclient)}|${n(r.IDref_fini)}`
      dcMap.set(k, (r.designation ?? '').toString())
      // Several designations of a (client, ref): what any of them asks.
      dcNatures.set(k, [...new Set([...(dcNatures.get(k) ?? []), ...naturesDemandees(r.soumettre)])])
    }
    // A client may carry SEVERAL designations for the same ref_fini, one per
    // coloris (linked through ref_client_colori). Keying on (client, ref)
    // alone lets an arbitrary sibling overwrite the right one (bug: commande
    // 8500 printed 65511019000 instead of 65511008000 for coloris 3520).
    // Build a per-coloris map to resolve exactly; dcMap stays as fallback.
    const dcIds = (dcFixed as any[]).map((r) => n(r.IDdesignation_client)).filter((x) => x > 0)
    if (dcIds.length > 0) {
      const dcById = new Map<number, any>((dcFixed as any[]).map((r) => [n(r.IDdesignation_client), r]))
      const rccRows = await query<any>(
        `SELECT * FROM ref_client_colori WHERE IDdesignation_client IN (${dcIds.join(',')})`,
      )
      for (const r of rccRows as any[]) {
        if (Number(pickVal(r, /^archiv/i) ?? 0) !== 0) continue
        const dc = dcById.get(n(r.IDdesignation_client))
        if (!dc) continue
        // dye refs link via IDref_fini_colori, wash refs via IDcolori_ecru —
        // group IDColoris carries whichever catalog the ref dictates.
        const colorisId = n(r.IDref_fini_colori) > 0 ? n(r.IDref_fini_colori) : n(r.IDcolori_ecru)
        if (colorisId <= 0) continue
        const key = `${n(dc.IDclient)}|${n(dc.IDref_fini)}|${colorisId}`
        if (!dcColorisMap.has(key)) dcColorisMap.set(key, (dc.designation ?? '').toString())
      }
    }
  }

  // ── 7) Display lookups: ref_fini.reference, ref_fini_colori.reference,
  //       client.nom — all flat queries to avoid CONVERT-in-JOIN collapse.
  const refFiniMap = new Map<number, string>()
  // avec_teinture per ref: 0 = wash (IDColoris→colori_ecru), 1/2 = dyed
  // (IDColoris→ref_fini_colori). The eligible lots are all type=2 fini lines.
  const avecTeintureMap = new Map<number, number>()
  if (uniqueRefFini.length > 0) {
    const rf = await query<{ IDref_fini: number; reference: string | null; avec_teinture: number | null }>(
      `SELECT IDref_fini, reference, avec_teinture FROM ref_fini WHERE IDref_fini IN (${uniqueRefFini.join(',')})`,
    )
    for (const r of await fixEncoding(rf as any[], 'ref_fini', 'IDref_fini', ['reference'])) {
      refFiniMap.set(n((r as any).IDref_fini), ((r as any).reference ?? '').toString())
      avecTeintureMap.set(n((r as any).IDref_fini), Number((r as any).avec_teinture) || 0)
    }
  }
  const uniqueColoris = Array.from(new Set(Array.from(groups.values()).map((g) => g.IDColoris).filter((x) => x > 0)))
  const colorisMap = new Map<number, string>()      // ref_fini_colori (dyed)
  const colorisEcruMap = new Map<number, string>()  // colori_ecru (wash)
  if (uniqueColoris.length > 0) {
    const [rc, ec] = await Promise.all([
      query<{ IDref_fini_colori: number; reference: string | null }>(
        `SELECT IDref_fini_colori, reference FROM ref_fini_colori
         WHERE IDref_fini_colori IN (${uniqueColoris.join(',')})`,
      ),
      query<{ IDcolori_ecru: number; reference: string | null }>(
        `SELECT IDcolori_ecru, reference FROM colori_ecru
         WHERE IDcolori_ecru IN (${uniqueColoris.join(',')})`,
      ),
    ])
    for (const r of await fixEncoding(rc as any[], 'ref_fini_colori', 'IDref_fini_colori', ['reference'])) {
      colorisMap.set(n((r as any).IDref_fini_colori), ((r as any).reference ?? '').toString())
    }
    for (const r of await fixEncoding(ec as any[], 'colori_ecru', 'IDcolori_ecru', ['reference'])) {
      colorisEcruMap.set(n((r as any).IDcolori_ecru), ((r as any).reference ?? '').toString())
    }
  }
  // Resolve a group's coloris label against the catalog its ref dictates.
  const resolveGroupColoris = (g: { IDref_fini: number; IDColoris: number }): string => {
    if (g.IDColoris <= 0) return ''
    const dyed = (avecTeintureMap.get(g.IDref_fini) ?? 1) !== 0
    return dyed
      ? (colorisMap.get(g.IDColoris) ?? colorisEcruMap.get(g.IDColoris) ?? '')
      : (colorisEcruMap.get(g.IDColoris) ?? colorisMap.get(g.IDColoris) ?? '')
  }
  const clientMap = new Map<number, string>()
  if (uniqueClients.length > 0) {
    const cl = await query<{ IDclient: number; nom: string | null }>(
      `SELECT IDclient, nom FROM client WHERE IDclient IN (${uniqueClients.join(',')})`,
    )
    for (const r of await fixEncoding(cl as any[], 'client', 'IDclient', ['nom'])) {
      clientMap.set(n((r as any).IDclient), ((r as any).nom ?? '').toString().trim())
    }
  }
  // commande_client numero + date — disambiguates cards that share the same
  // client / ref / coloris but target different client orders.
  const uniqueCc = Array.from(new Set(Array.from(groups.values()).map((g) => g.IDcommande_client).filter((x) => x > 0)))
  const ccInfoMap = new Map<number, { numero: number; date_commande: string }>()
  if (uniqueCc.length > 0) {
    const ccRows = await query<{ IDcommande_client: number; numero: number | null; date_commande: string | null }>(
      `SELECT IDcommande_client, numero, date_commande FROM commande_client WHERE IDcommande_client IN (${uniqueCc.join(',')})`,
    )
    for (const r of ccRows) {
      ccInfoMap.set(n(r.IDcommande_client), {
        numero: n(r.numero),
        date_commande: (r.date_commande ?? '').toString(),
      })
    }
  }

  // ── 8) Assemble surviving groups (those with a designation_client.soumettre=1 row).
  const out: EligibleLot[] = []
  for (const g of groups.values()) {
    const dcKey = `${g.IDclient}|${g.IDref_fini}`
    // Exact per-coloris designation first; (client, ref) fallback keeps
    // eligibility for coloris without a ref_client_colori row.
    const clientDesignation = dcColorisMap.get(`${dcKey}|${g.IDColoris}`) ?? dcMap.get(dcKey)
    if (clientDesignation === undefined) continue
    const natures = dcNatures.get(dcKey) ?? []
    // Before the reception only the coloris is submitted (LIVA #1313).
    if (g.kind === 'manual' && !natures.includes('coloris')) continue
    // Key encodes kind so the same (ref, coloris, cc) tuple can carry both a
    // received and a manual candidate if we ever want to surface them
    // side-by-side; today we suppress manual when received covers it.
    const key = g.kind === 'received'
      ? `received|${g.IDref_fini}|${g.IDColoris}|${g.lot}|${g.IDcommande_client}`
      : `manual|${g.IDref_fini}|${g.IDColoris}|${g.IDcommande_client}`
    out.push({
      kind: g.kind,
      IDref_fini: g.IDref_fini,
      IDColoris: g.IDColoris,
      lot: g.lot,
      IDcommande_client: g.IDcommande_client,
      IDclient: g.IDclient,
      client_nom: clientMap.get(g.IDclient) || '',
      ref_malterre: refFiniMap.get(g.IDref_fini) || '',
      client_designation: clientDesignation,
      coloris_reference: resolveGroupColoris(g) || '',
      numero: ccInfoMap.get(g.IDcommande_client)?.numero ?? 0,
      date_commande: ccInfoMap.get(g.IDcommande_client)?.date_commande ?? '',
      nb_rolls: g.nb_rolls,
      total_metrage: g.total_metrage,
      natures,
      ligneId: g.ligneId,
      key,
    })
  }
  // Stable order: received before manual, then by client_nom, then by lot.
  out.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'received' ? -1 : 1
    return a.client_nom.localeCompare(b.client_nom) || a.numero - b.numero || a.lot.localeCompare(b.lot)
  })
  return out
}

// Received lots of this order the picker cannot offer, with the reason
// (LIVA #1302) — rule in lib/soumission-lots-bloques.ts. Flat queries only.
export async function findLotsBloques(commandeId: number, eligible: EligibleLot[]): Promise<LotBloque[]> {
  const lineRows = await query<{ IDligne_commande_sous_traitant: number; type_kind: number }>(
    `SELECT IDligne_commande_sous_traitant, type AS type_kind
     FROM ligne_commande_sous_traitant
     WHERE IDcommande_sous_traitant = ${commandeId}`,
  )
  // Only dyer lines (type 2) produce a fini lot a client can be sent.
  const lineIds = lineRows.filter((l) => Number(l.type_kind) === 2)
    .map((l) => n(l.IDligne_commande_sous_traitant)).filter((x) => x > 0)
  if (lineIds.length === 0) return []

  const finiRows = await query<{
    IDstock_fini: number; lot: string | null; IDligne_commande_client: number | null
    IDcommande_donation: number | null; metrage: number | null; IDstock_ecru: number | null
  }>(
    `SELECT IDstock_fini, lot, IDligne_commande_client, IDcommande_donation, metrage, IDstock_ecru
     FROM stock_fini
     WHERE IDref_commande_source IN (${lineIds.join(',')})`,
  )
  if (finiRows.length === 0) return []
  const fixedFini = await fixEncoding(finiRows as any[], 'stock_fini', 'IDstock_fini', ['lot'])

  const ecruIds = Array.from(new Set(fixedFini.map((r: any) => n(r.IDstock_ecru)).filter((x) => x > 0)))
  const ecruLcc = new Map<number, number>()
  if (ecruIds.length > 0) {
    const ecruRows = await query<{ IDstock_ecru: number; IDligne_commande_client: number | null }>(
      `SELECT IDstock_ecru, IDligne_commande_client FROM stock_ecru WHERE IDstock_ecru IN (${ecruIds.join(',')})`,
    )
    for (const r of ecruRows) ecruLcc.set(n(r.IDstock_ecru), n(r.IDligne_commande_client))
  }

  const rouleaux = fixedFini.map((r: any) => ({
    lot: (r.lot ?? '').toString(),
    lcc: n(r.IDligne_commande_client),
    donation: n(r.IDcommande_donation),
    metrage: Number(r.metrage) || 0,
    lccEcru: ecruLcc.get(n(r.IDstock_ecru)) ?? 0,
  }))

  // Client line → order (numero + client name) for the messages.
  const lccIds = Array.from(new Set(rouleaux.flatMap((r) => [r.lcc, r.lccEcru]).filter((x) => x > 0)))
  const commandes = new Map<number, CommandeClientRef>()
  if (lccIds.length > 0) {
    const lccRows = await query<{ IDligne_commande_client: number; IDcommande_client: number }>(
      `SELECT IDligne_commande_client, IDcommande_client FROM ligne_commande_client
       WHERE IDligne_commande_client IN (${lccIds.join(',')})`,
    )
    const ccIds = Array.from(new Set(lccRows.map((r) => n(r.IDcommande_client)).filter((x) => x > 0)))
    const ccMap = new Map<number, { numero: number; IDclient: number }>()
    if (ccIds.length > 0) {
      const ccRows = await query<{ IDcommande_client: number; numero: number | null; IDclient: number | null }>(
        `SELECT IDcommande_client, numero, IDclient FROM commande_client WHERE IDcommande_client IN (${ccIds.join(',')})`,
      )
      for (const r of ccRows) ccMap.set(n(r.IDcommande_client), { numero: n(r.numero), IDclient: n(r.IDclient) })
    }
    const clientIds = Array.from(new Set(Array.from(ccMap.values()).map((c) => c.IDclient).filter((x) => x > 0)))
    const clientNom = new Map<number, string>()
    if (clientIds.length > 0) {
      const cl = await query<{ IDclient: number; nom: string | null }>(
        `SELECT IDclient, nom FROM client WHERE IDclient IN (${clientIds.join(',')})`,
      )
      for (const r of await fixEncoding(cl as any[], 'client', 'IDclient', ['nom'])) {
        clientNom.set(n((r as any).IDclient), ((r as any).nom ?? '').toString().trim())
      }
    }
    for (const r of lccRows) {
      const cc = ccMap.get(n(r.IDcommande_client))
      if (cc) commandes.set(n(r.IDligne_commande_client), { numero: cc.numero, client_nom: clientNom.get(cc.IDclient) ?? '' })
    }
  }

  const offerts = new Set(eligible.filter((l) => l.kind === 'received').map((l) => l.lot.trim()))
  return lotsNonSoumissibles(rouleaux, offerts, (lcc) => commandes.get(lcc) ?? null)
}

// Long-form FR date formatter — reuses the existing FRENCH_MONTHS const
// declared above for the bon-de-commande PDF helpers.
function todayLongFr(): string {
  const d = new Date()
  return `${d.getDate()} ${FRENCH_MONTHS[d.getMonth()]} ${d.getFullYear()}`
}

interface SoumissionLotParams {
  IDref_fini: number
  IDColoris: number
  lot: string
  IDcommande_client: number
  /** Which soumission (LIVA #1313); absent = stabilités, the historical one. */
  nature: NatureSoumission
}

function parseSoumissionLotParams(q: any): SoumissionLotParams | null {
  const idRefFini = parseInt(String(q.ref_fini ?? ''), 10)
  const idColoris = parseInt(String(q.coloris ?? ''), 10)
  const idCommandeClient = parseInt(String(q.commande_client ?? ''), 10)
  // The dyer's number, never a reprise suffix (lib/reprises.ts).
  const lot = normaliserLot(String(q.lot ?? ''))
  const nature: NatureSoumission = q.nature === 'coloris' ? 'coloris' : 'stabilites'
  if (!Number.isFinite(idRefFini) || idRefFini <= 0) return null
  if (!Number.isFinite(idColoris) || idColoris < 0) return null
  if (!Number.isFinite(idCommandeClient) || idCommandeClient <= 0) return null
  if (!lot) return null
  return { IDref_fini: idRefFini, IDColoris: idColoris, lot, IDcommande_client: idCommandeClient, nature }
}

/** A lot typed as the dyer writes it in her mail (« 109365 ») gets the
 *  prefix its BL will print (« MA109365 »), read from the dyer's latest lots:
 *  Suivi lots, the soumission sheet and the point then show one number, and the
 *  reception completes the lot created by its coloris soumission (LIVA #1313). */
async function lotDuTeinturier(commandeId: number, lot: string): Promise<string> {
  if (!/^\d{5,}$/.test(lot)) return lot
  const rows = await mpsPg()<{ lot: string }[]>`
    SELECT trim(s.lot::text) AS lot FROM suivilot s
    JOIN commande_sous_traitant c ON c.idsous_traitant = s.idsous_traitant
    WHERE c.idcommande_sous_traitant = ${commandeId} AND s.lot::text ~ '^[A-Za-z]{2,3}[0-9]{5,}'
    ORDER BY s.idsuivilot DESC LIMIT 20`
  const prefixes = new Map<string, number>()
  for (const r of rows) {
    const p = /^([A-Za-z]{2,3})\d/.exec(r.lot)?.[1].toUpperCase()
    if (p) prefixes.set(p, (prefixes.get(p) ?? 0) + 1)
  }
  const [prefixe] = [...prefixes].sort((a, b) => b[1] - a[1])[0] ?? []
  return prefixe ? `${prefixe}${lot}` : lot
}

/** Find the eligible candidate matching the params. Received candidates
 *  require exact lot match; manual candidates ignore the lot (user-typed)
 *  and match only on (ref_fini, coloris, commande_client). The client must
 *  ask the soumission of that nature for the reference (LIVA #1313); a lot
 *  not received yet is submitted for its coloris only. */
function matchEligibleLot(eligible: EligibleLot[], params: SoumissionLotParams): EligibleLot | null {
  return eligible.find((l) =>
    l.IDref_fini === params.IDref_fini &&
    l.IDColoris === params.IDColoris &&
    l.IDcommande_client === params.IDcommande_client &&
    (l.kind === 'manual' || l.lot === params.lot) &&
    l.natures.includes(params.nature) &&
    (l.kind === 'received' || params.nature === 'coloris'),
  ) ?? null
}

export async function buildSoumissionLotPdfData(
  commandeId: number,
  params: SoumissionLotParams,
  userId: number,
): Promise<SoumissionLotPdfData | null> {
  // 1) Verify the lot is eligible for THIS commande (defensive — also
  //    drops requests for lots not belonging to this commande).
  //    For 'manual' candidates the lot string is user-input — any non-empty
  //    string is accepted as long as the (ref, coloris, cc) tuple matches.
  const eligible = await findEligibleLots(commandeId)
  const lot = matchEligibleLot(eligible, params)
  if (!lot) return null
  // Resolve the lot string to use downstream: actual fini lot for received,
  // user-typed for manual.
  const lotString = lot.kind === 'manual' ? params.lot : lot.lot

  // 2) commande_client row → date_commande, numero, ref_client, IDadresse_livraison.
  const ccRows = await query<{
    IDcommande_client: number
    numero: number | null
    date_commande: string | null
    ref_client: string | null
    IDadresse_livraison: number | null
  }>(
    `SELECT IDcommande_client, numero, date_commande, ref_client, IDadresse_livraison
     FROM commande_client WHERE IDcommande_client = ${lot.IDcommande_client}`,
  )
  const ccFixed = await fixEncoding(ccRows as any[], 'commande_client', 'IDcommande_client', ['ref_client'])
  const cc = (ccFixed[0] as any) ?? null

  // 3) date_livraison of the SPECIFIC client-order line this lot fulfils.
  //    A commande_client can hold many lines (different refs/coloris/dates);
  //    taking the earliest across all of them returns an unrelated line's date
  //    (bug: lot MA108499 → line 12617 due 20/07, but the order's earliest line
  //    is 30/04 for another coloris). Resolve the real line(s):
  //      • received lot → the lot's fini rolls carry IDligne_commande_client
  //      • manual lot (no fini yet) → narrow to lines matching ref + coloris
  const earliestValid = (rows: { date_livraison: string | null }[]): string | null =>
    (rows
      .map((r) => (typeof r.date_livraison === 'string' ? r.date_livraison : ''))
      .filter((s: string) => /^\d{8}$/.test(s)) as string[]).sort()[0] ?? null

  let targetLccIds: number[] = []
  if (lot.kind !== 'manual') {
    const sfRows = await query<{ IDligne_commande_client: number | null }>(
      `SELECT IDligne_commande_client FROM stock_fini
       WHERE lot = ${sqlText(lotString)}
         AND IDref_fini = ${lot.IDref_fini}
         AND IDColoris = ${lot.IDColoris}`,
    )
    targetLccIds = [...new Set(sfRows.map((r) => n(r.IDligne_commande_client)).filter((x) => x > 0))]
  }

  let dlValid: string | null = null
  if (targetLccIds.length > 0) {
    const dRows = await query<{ date_livraison: string | null }>(
      `SELECT date_livraison FROM ligne_commande_client
       WHERE IDligne_commande_client IN (${targetLccIds.join(',')})`,
    )
    dlValid = earliestValid(dRows)
  }
  if (dlValid === null) {
    // Manual lots, or received with no resolvable reservation: narrow to the
    // order's lines matching this lot's ref + coloris (still far better than
    // every line of the order).
    const narrowRows = await query<{ date_livraison: string | null }>(
      `SELECT date_livraison FROM ligne_commande_client
       WHERE IDcommande_client = ${lot.IDcommande_client}
         AND IDreference = ${lot.IDref_fini}
         AND IDcolori = ${lot.IDColoris}`,
    )
    dlValid = earliestValid(narrowRows)
  }

  // 4) Adresse de livraison.
  const idAdresse = n(cc?.IDadresse_livraison)
  let adresseLivraison: SoumissionLotPdfData['adresseLivraison'] = null
  if (idAdresse > 0) {
    const aRows = await query(
      `SELECT * FROM adresse WHERE IDadresse = ${idAdresse}`,
    )
    const aFixed = await fixEncoding(aRows as any[], 'adresse', 'IDadresse', [
      'nom', 'adresse1', 'adresse2', 'adresse3', 'ville', 'pays',
    ])
    adresseLivraison = cleanAddress(aFixed[0] as any)
  }

  // 5) Expéditeur — current user's prénom.
  const uRows = await query<{ prenom: string | null; nom: string | null }>(
    `SELECT IDutilisateur, prenom, nom FROM utilisateur WHERE IDutilisateur = ${userId}`,
  )
  const uFixed = await fixEncoding(uRows as any[], 'utilisateur', 'IDutilisateur', ['prenom', 'nom'])
  const expediteur = ((uFixed[0] as any)?.prenom ?? '').toString().trim() || 'ETS Malterre'

  // 6) Destinataire — client's contact with envoi_soumission = 1.
  const contactRows = await query<{
    IDcontact: number; nom: string | null; prenom: string | null; mail: string | null
  }>(
    `SELECT IDcontact, nom, prenom, mail FROM contact
     WHERE IDclient = ${lot.IDclient}
       AND envoi_soumission = 1
       AND est_visible = 1`,
  )
  const cFixed = await fixEncoding(contactRows as any[], 'contact', 'IDcontact', ['nom', 'prenom', 'mail'])
  const firstContact = (cFixed[0] as any) ?? null
  const destinataire = firstContact
    ? [firstContact.prenom, firstContact.nom]
        .map((s: string | null) => (s ?? '').toString().trim())
        .filter((s: string) => s.length > 0)
        .join(' ')
    : ''

  // 7) Quantité Ml — for received lots, Σ stock_fini.metrage; for manual
  //    (no fini yet) fall back to the matching line's planned quantite.
  let quantiteMl = lot.total_metrage
  if (lot.kind === 'manual') {
    const lineRows = await query<{ quantite: number | null }>(
      `SELECT quantite FROM ligne_commande_sous_traitant
       WHERE IDcommande_sous_traitant = ${commandeId}
         AND IDreference = ${lot.IDref_fini}
         AND IDColoris = ${lot.IDColoris}
         AND type = 2`,
    )
    quantiteMl = lineRows.reduce((sum, r) => sum + (Number(r.quantite) || 0), 0)
  }

  return {
    numeroCommande: cc?.numero != null ? String(cc.numero) : '',
    dateSoumission: todayLongFr(),
    dateCommande: cc?.date_commande ? formatHfsqlDateFr(cc.date_commande) : '',
    dateLivraison: dlValid ? formatHfsqlDateFr(dlValid) : '',
    refCommandeClient: (cc?.ref_client ?? '').toString().trim(),
    quantiteMl,
    clientNom: lot.client_nom,
    refClient: lot.client_designation,
    refMalterre: lot.ref_malterre,
    coloris: lot.coloris_reference,
    adresseLivraison,
    expediteur,
    destinataire,
    lot: lotString,
    nature: params.nature,
  }
}

async function renderSoumissionLotPdfBuffer(data: SoumissionLotPdfData): Promise<Buffer> {
  return renderToBuffer(
    React.createElement(SoumissionLotPdf, { data }) as unknown as React.ReactElement<
      import('@react-pdf/renderer').DocumentProps
    >,
  )
}

// ── Soumission: eligibility list ─────────────────────────

commandesSousTraitantRouter.get('/:id/soumission/lots-eligibles', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const lots = await findEligibleLots(id)
    const bloques = await findLotsBloques(id, lots)
    res.json({ lots, bloques })
  } catch (err) {
    console.error('Error fetching eligible soumission lots:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Soumission: PDF preview / download ───────────────────

commandesSousTraitantRouter.get('/:id/soumission/pdf', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }

    const params = parseSoumissionLotParams(req.query)
    if (params) params.lot = await lotDuTeinturier(id, params.lot)
    if (!params) { res.status(400).json({ error: 'Missing or invalid lot params' }); return }

    const data = await buildSoumissionLotPdfData(id, params, req.userId)
    if (!data) { res.status(404).json({ error: 'Lot not eligible for this commande' }); return }

    const buffer = await renderSoumissionLotPdfBuffer(data)

    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader(
      'Content-Disposition',
      `inline; filename="soumission-lot-${data.lot.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf"`,
    )
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.send(buffer)
  } catch (err) {
    console.error('Error rendering soumission lot PDF:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Soumission: email defaults ───────────────────────────

async function buildSoumissionEmailDefaults(
  commandeId: number,
  params: SoumissionLotParams,
): Promise<EmailDefaultsPayload | null> {
  const eligible = await findEligibleLots(commandeId)
  const lot = matchEligibleLot(eligible, params)
  if (!lot) return null
  const lotString = lot.kind === 'manual' ? params.lot : lot.lot

  // Recipients are INVERTED relative to a normal client-facing document: the
  // lot soumission is addressed TO the sous-traitant (ennoblisseur) contacts,
  // with the client's soumission contacts in Cc.
  const selected: EmailRecipientPayload[] = []
  const suggestions: EmailRecipientPayload[] = []
  const seen = new Set<string>()

  // To: sous-traitant contacts. envoi_soumission=1 → pre-selected; other
  // visible contacts → suggestions (click to add).
  const stRows = await query<{ IDsous_traitant: number | null }>(
    `SELECT IDsous_traitant FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${commandeId}`,
  )
  const idSt = n((stRows[0] as any)?.IDsous_traitant)
  if (idSt > 0) {
    const stContacts = await query<{
      IDcontact: number; nom: string | null; prenom: string | null; mail: string | null;
      envoi_soumission: number | null; est_visible: number | null
    }>(
      `SELECT IDcontact, nom, prenom, mail, envoi_soumission, est_visible
       FROM contact WHERE IDsous_traitant = ${idSt}`,
    )
    const fixedSt = await fixEncoding(stContacts as any[], 'contact', 'IDcontact', ['nom', 'prenom', 'mail'])
    for (const c of fixedSt as any[]) {
      if (c.est_visible === 0) continue
      const raw = (c.mail ?? '').toString().trim()
      if (!raw || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) continue
      const key = raw.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const displayName = [c.prenom, c.nom]
        .map((s: string | null) => (s ?? '').toString().trim())
        .filter((s: string) => s.length > 0)
        .join(' ')
      const recipient: EmailRecipientPayload = {
        email: raw,
        source: 'contact',
        contactId: n(c.IDcontact),
      }
      if (displayName) recipient.name = displayName
      if (c.envoi_soumission === 1) selected.push(recipient)
      else suggestions.push(recipient)
    }
  }

  // Cc: the client's soumission contacts (envoi_soumission = 1).
  const cc: string[] = []
  const clientContacts = await query<{
    IDcontact: number; mail: string | null; envoi_soumission: number | null; est_visible: number | null
  }>(
    `SELECT IDcontact, mail, envoi_soumission, est_visible
     FROM contact WHERE IDclient = ${lot.IDclient} AND envoi_soumission = 1`,
  )
  const fixedClient = await fixEncoding(clientContacts as any[], 'contact', 'IDcontact', ['mail'])
  for (const c of fixedClient as any[]) {
    if (c.est_visible === 0) continue
    const raw = (c.mail ?? '').toString().trim()
    if (!raw || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) continue
    const key = raw.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    cc.push(raw)
  }

  // Ref commande client (commande_client.ref_client) — same field the PDF
  // shows as "Ref commande client"; surfaced in the body so the recipient
  // can tie the soumission back to the client's own order.
  const ccRows = await query<{ IDcommande_client: number; ref_client: string | null }>(
    `SELECT IDcommande_client, ref_client FROM commande_client
     WHERE IDcommande_client = ${lot.IDcommande_client}`,
  )
  const ccFixed = await fixEncoding(ccRows as any[], 'commande_client', 'IDcommande_client', ['ref_client'])
  const refCommandeClient = ((ccFixed[0] as any)?.ref_client ?? '').toString().trim()

  // The client's RC rides with a stabilités soumission (LIVA #1349, lib/rc-soumission.ts).
  const rc = lot.kind === 'received'
    ? await rcPourSoumission({ commandeId, ligneId: lot.ligneId, lot: lotString, idclient: lot.IDclient, nature: params.nature })
    : null

  const coloris = params.nature === 'coloris'
  const subject = `Soumission ${coloris ? 'coloris' : 'Lot'} ${lotString} - ${lot.ref_malterre}${lot.coloris_reference ? ` · ${lot.coloris_reference}` : ''}${refCommandeClient ? ` · ${refCommandeClient}` : ''}`
  const body = coloris
    // MATEL prints the sheet, staples a sample cut after the dye and ships it
    // to the client, before the stenter (LIVA #1313).
    ? `Bonjour,\n\n` +
      `Veuillez trouver ci-joint la fiche de soumission coloris du lot ${lotString} pour la référence ${lot.client_designation || lot.ref_malterre}${lot.coloris_reference ? ` (coloris ${lot.coloris_reference})` : ''}.\n\n` +
      `Merci d’y joindre un échantillon du lot avant rame et de l’envoyer au client.\n\n` +
      (refCommandeClient ? `Réf commande client : ${refCommandeClient}\n\n` : '') +
      `Cordialement,`
    : `Bonjour,\n\n` +
      `Veuillez trouver ci-joint la soumission du lot ${lotString} pour la référence ${lot.client_designation || lot.ref_malterre}${lot.coloris_reference ? ` (coloris ${lot.coloris_reference})` : ''}.\n\n` +
      (refCommandeClient ? `Réf commande client : ${refCommandeClient}\n\n` : '') +
      `Un échantillon est joint au document imprimé.\n\n` +
      (rc ? `${PHRASE_RC_SOUMISSION}\n\n` : '') +
      `Cordialement,`

  return {
    recipients: { selected, suggestions },
    subject,
    body,
    sousTraitantNom: lot.client_nom, // reuse the field — the email dialog displays it as contextLabel
    numero: lotString,
    cc: cc.length > 0 ? cc : undefined,
    // Always sent: an absent list would show the dialog's RC chip on every soumission.
    optional_attachments: rc ? [{ id: PIECE_RC, default_checked: true }] : [],
  }
}

commandesSousTraitantRouter.get('/:id/soumission/email-defaults', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const params = parseSoumissionLotParams(req.query)
    if (params) params.lot = await lotDuTeinturier(id, params.lot)
    if (!params) { res.status(400).json({ error: 'Missing or invalid lot params' }); return }
    const defaults = await buildSoumissionEmailDefaults(id, params)
    if (!defaults) { res.status(404).json({ error: 'Lot not eligible for this commande' }); return }
    // The relance day the dialog proposes, changeable now only (migration 0114).
    res.json({ ...defaults, relance: relanceDialogue(aujourdhuiParis(), RELANCE_J.soumis) })
  } catch (err) {
    console.error('Error building soumission email defaults:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Soumission: send email + attach PDF ──────────────────

const soumissionEmailBody = z.object({
  to: z.array(z.string().email()).min(1, 'At least one recipient is required'),
  cc: z.array(z.string().email()).optional(),
  bcc: z.array(z.string().email()).optional(),
  subject: z.string().min(1).max(500),
  body: z.string().min(1).max(20000),
  attach_pdf: z.boolean().optional(),
  extra_attachments: z.array(extraAttachmentSchema).optional(),
  // Lot params travel in the body so the server can rebuild the right PDF.
  ref_fini: z.number().int().positive(),
  coloris: z.number().int().nonnegative(),
  lot: z.string().min(1).max(200),
  commande_client: z.number().int().positive(),
  nature: z.enum(['coloris', 'stabilites']).optional(),
  /** The client's RC ticked in the dialog (LIVA #1349); attached only when it applies. */
  attach_rc: z.boolean().optional(),
  /** The day we will chase the client, chosen in the dialog (0114); absent = the one proposed. Never changed after. */
  relance_le: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  // Dev-only — see emailBody for semantics.
  dev_skip_send: z.boolean().optional(),
})

commandesSousTraitantRouter.post('/:id/soumission/email', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }

    // Sent from Qualité › Suivi lots by the responsable qualité (LIVA #1304).
    if (!(await userHasPermission(req.userId, isEffectiveAdmin(req), 'responsable_qualite'))) {
      res.status(403).json({ error: 'permission denied: responsable_qualite' }); return
    }

    const parsed = soumissionEmailBody.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return
    }
    const refus = refusLotSuffixe(parsed.data.lot)
    if (refus) { res.status(400).json({ error: 'lot_suffixe', message: refus }); return }
    // Checked before anything leaves: the day is written with the soumission, once.
    const relance = relanceChoisie(aujourdhuiParis(), RELANCE_J.soumis, parsed.data.relance_le)
    if (relance.refus) { res.status(400).json({ error: 'relance_invalide', message: relance.refus }); return }
    const lotParams: SoumissionLotParams = {
      IDref_fini: parsed.data.ref_fini,
      IDColoris: parsed.data.coloris,
      lot: await lotDuTeinturier(id, normaliserLot(parsed.data.lot)),
      IDcommande_client: parsed.data.commande_client,
      nature: parsed.data.nature ?? 'stabilites',
    }
    const candidat = matchEligibleLot(await findEligibleLots(id), lotParams)
    if (!candidat) {
      res.status(404).json({
        error: 'lot_non_soumissible',
        message: `Ce lot ne peut pas recevoir de soumission ${NATURE_LIBELLE[lotParams.nature]} : le client ne la demande pas pour cette référence, ou le lot n’est pas encore reçu.`,
      })
      return
    }

    // Dev-only fake send — see the bon-de-commande endpoint above.
    const devSkip = parsed.data.dev_skip_send === true && ALLOW_DEV_SKIP_SEND
    // The client's RC, when ticked and still owed (LIVA #1349, lib/rc-soumission.ts).
    const rc = parsed.data.attach_rc === true && candidat.kind === 'received'
      ? await rcPourSoumission({ commandeId: id, ligneId: candidat.ligneId, lot: lotParams.lot, idclient: candidat.IDclient, nature: lotParams.nature })
      : null

    let messageId: string
    if (devSkip) {
      messageId = `dev-skip-${Date.now()}`
      console.log(`[dev-skip-send] soumission #${id} lot=${parsed.data.lot}${rc ? ' + rapport de contrôle' : ''} — fake send to ${parsed.data.to.join(', ')}`)
    } else {
      const senderEmail = await getUserEmail(req.userId)
      if (!senderEmail) {
        res.status(400).json({
          error: 'no_sender_email',
          message:
            "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans Paramètres › Utilisateurs.",
        })
        return
      }

      const userRows = await query<{ prenom: string | null; nom: string | null }>(
        `SELECT IDutilisateur, prenom, nom FROM utilisateur WHERE IDutilisateur = ${req.userId}`,
      )
      const fixedUser = await fixEncoding(userRows, 'utilisateur', 'IDutilisateur', ['prenom', 'nom'])
      const u = (fixedUser[0] as any) ?? null
      const displayName = u
        ? [u.prenom, u.nom].filter((s: string | null) => s && s.trim()).map((s: string) => s.trim()).join(' ')
        : ''
      const fromName = displayName ? `${displayName} — ETS Malterre` : 'ETS Malterre'

      const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = []
      if (parsed.data.attach_pdf !== false) {
        const data = await buildSoumissionLotPdfData(id, lotParams, req.userId)
        if (!data) { res.status(404).json({ error: 'Lot not eligible for this commande' }); return }
        const buffer = await renderSoumissionLotPdfBuffer(data)
        attachments.push({
          filename: `soumission-lot-${data.lot.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`,
          content: buffer,
          contentType: 'application/pdf',
        })
      }
      if (rc) attachments.push({ filename: nomFichierRc(rc), content: await renderRapportControle(rc), contentType: 'application/pdf' })
      for (const a of parsed.data.extra_attachments ?? []) {
        attachments.push({
          filename: a.filename,
          content: Buffer.from(a.content_base64, 'base64'),
          contentType: a.content_type,
        })
      }

      messageId = await sendMail({
        from: senderEmail,
        fromName,
        to: parsed.data.to,
        cc: parsed.data.cc,
        bcc: parsed.data.bcc,
        subject: parsed.data.subject,
        body: parsed.data.body,
        attachments: attachments.length > 0 ? attachments : undefined,
      })
    }

    // The RC left with the soumission: it counts as sent to the client only when
    // the client is in copy (lib/rc-soumission.ts). A fake send counts, to test the cycle.
    if (rc) {
      try {
        const dest = [...parsed.data.to, ...(parsed.data.cc ?? [])]
        if (devSkip || clientEnCopie(dest, await adressesDuClient(rc.idclient))) {
          await journaliserEnvoiRc(rc, { id: req.userId, nom: await nomUtilisateur(req.userId) }, dest)
        }
      } catch (err) {
        console.error(`RC journal failed for commande=${id} lot=${lotParams.lot}:`, err)
      }
    }

    // Audit: log one envoi_email row per recipient (to+cc). The legacy
    // WinDev app reads from this same table — by using IDtype_doc=15
    // and storing the lot identifier in `notes` we stay compatible
    // with what the legacy UI surfaces. The computed phase also reads
    // type=15 rows for this commande to derive "Soumis au client".
    const allRecipients = [...parsed.data.to, ...(parsed.data.cc ?? [])]
    let societe = ''
    try {
      const eligible = await findEligibleLots(id)
      const lot = matchEligibleLot(eligible, lotParams)
      societe = lot?.client_nom ?? ''
    } catch {
      // Audit field is informational; fall back to empty.
    }
    await logEnvoiEmails(
      TYPE_DOC_SOUMISSION_LOT_CLIENT,
      id,
      allRecipients,
      societe,
      lotParams.lot, // notes — lot identifier (legacy convention)
    )

    // What the send was (LIVA #1313) — envoi_email cannot tell the coloris from
    // the stabilités. A coloris soumission before the BL creates the lot: it
    // shows on Suivi lots from now on, the reception completes it.
    try {
      const idsuivilot = await upsertSuivilot({
        commandeId: id, ligneId: candidat.ligneId, lot: lotParams.lot, avantReception: candidat.kind === 'manual',
      }) ?? 0
      await enregistrerSoumission({
        nature: lotParams.nature,
        idcommande: id,
        ligneId: candidat.ligneId,
        idsuivilot,
        lot: lotParams.lot,
        idcommandeClient: lotParams.IDcommande_client,
        par: { id: req.userId, nom: await nomUtilisateur(req.userId) },
        destinataires: allRecipients,
        relancePrevue: relance.date,
      })
    } catch (err) {
      console.error(`Soumission journal failed for commande=${id} lot=${lotParams.lot}:`, err)
    }

    // Auto-advance the lot's quality status to "Attente Client" (état 5): the
    // soumission has been sent, so the lot now awaits the customer's decision.
    // The Qualité screen reads suivilot.IDetatLot. Best-effort — a status sync
    // failure must never block the email response (mirrors upsertSuivilot).
    try {
      const ligneRows = await query<{ IDligne_commande_sous_traitant: number }>(
        `SELECT IDligne_commande_sous_traitant FROM ligne_commande_sous_traitant
         WHERE IDcommande_sous_traitant = ${id}`,
      )
      const ligneIds = ligneRows
        .map((r) => Number(r.IDligne_commande_sous_traitant))
        .filter((v) => v > 0)
      if (ligneIds.length > 0) {
        await query(
          `UPDATE suivilot SET IDetatLot = 5
           WHERE lot = ${sqlText(lotParams.lot)}
             AND IDref_fini = ${Number(lotParams.IDref_fini) || 0}
             AND IDligne_commande_sous_traitant IN (${ligneIds.join(',')})`,
        )
      }
    } catch (err) {
      console.error(`Soumission status-sync (Attente Client) failed for commande=${id} lot=${lotParams.lot}:`, err)
    }

    res.json({ ok: true, messageId })
  } catch (err) {
    console.error('Error sending soumission lot email:', err)
    const message = err instanceof Error ? err.message : 'Internal server error'
    res.status(500).json({ error: 'send_failed', message })
  }
})

// ── Historique — activity timeline for the right sidebar ─────
//
// Surfaces every envoi_email row whose IDreference points to this
// commande_sous_traitant and whose IDtype_doc is in the set we care
// about. IMPORTANT: envoi_email.IDreference is polymorphic — its
// target table depends on IDtype_doc:
//   13 = commande sst             → commande_sous_traitant.IDcommande_sous_traitant ✓
//   14 = avis expedition          → expedition.IDexpedition (NOT this commande!)
//   15 = soumission (sst → client)→ commande_sous_traitant.IDcommande_sous_traitant ✓
//                                    `notes` carries the lot identifier
//                                    ("MA105741", "MA107896 (reprise)", …)
//
// Type 14 is intentionally excluded: it lives in the expedition
// polymorphic context. A sst commande #8586 and expedition #8586 are
// unrelated rows with colliding IDs; if we naively join on IDreference
// we surface 2024-era avis-expedition emails on the 2026 sst commande
// (real bug observed on commande 8586). To show expeditions on a sst
// commande's timeline we'd need to walk sst lines → stock_fini →
// ligne_expedition → expedition — out of scope here.
//
// In addition to email events, we also surface client-response
// events from `reponse_soumission` (per-lot approve/reject log).
//
// Rows from a single send burst share the same DATE down to the
// millisecond (4 recipients → 4 rows). We group by IDtype_doc +
// timestamp-truncated-to-second so the UI renders one event per send
// with a recipient list, not one event per recipient.

type HistoriqueEvent =
  | {
      kind: 'email'
      /** Stable group key. */
      id: string
      /** HFSQL DATETIME string (e.g. "2026-03-09 14:17:36"). */
      date: string
      type_doc_id: number
      type_doc_label: string
      recipients: Array<{ email: string; societe: string | null }>
      /** First non-empty `notes` cell in the group — for sst soumissions
       *  this carries the lot identifier (e.g. "MA105741"). */
      notes: string | null
    }
  | {
      kind: 'reponse'
      id: string
      /** HFSQL date "YYYY-MM-DD" (reponse_soumission has no time). */
      date: string
      /** 1 = approuvé, 0 = refusé. */
      reponse: number
      lot: string
      IDclient: number
    }

// Only the type_doc codes whose IDreference points to a commande_sous_traitant.
const HISTORIQUE_TYPE_DOC_IDS = [13, 15] as const

commandesSousTraitantRouter.get('/:id/historique', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }

    // Read envoi_email rows for this commande. The Linux iODBC bridge
    // can't tokenize the `société` identifier in a SELECT column list, so
    // we fall back to `SELECT *` there and let fixEncoding decode the row
    // dict. Windows keeps the explicit column list. Same pattern as the
    // computePhase soumis-check.
    const rows = IS_WINDOWS
      ? await query<Record<string, unknown>>(
          `SELECT IDenvoi_email, DATE, adresse, société, IDreference, IDtype_doc, notes
           FROM envoi_email
           WHERE IDreference = ${id}
             AND IDtype_doc IN (${HISTORIQUE_TYPE_DOC_IDS.join(',')})
           ORDER BY DATE DESC`,
        )
      : await query<Record<string, unknown>>(
          `SELECT * FROM envoi_email
           WHERE IDreference = ${id}
             AND IDtype_doc IN (${HISTORIQUE_TYPE_DOC_IDS.join(',')})
           ORDER BY DATE DESC`,
        )
    const fixed = await fixEncoding(rows as any[], 'envoi_email', 'IDenvoi_email', ['adresse', 'société', 'notes'])

    // Resolve type_doc labels (small lookup — 29 rows). Fetch once,
    // share across all events.
    const tdRows = await query<{ IDtype_doc: number; nom: string | null }>(
      `SELECT IDtype_doc, nom FROM type_doc
       WHERE IDtype_doc IN (${HISTORIQUE_TYPE_DOC_IDS.join(',')})`,
    )
    const tdFixed = await fixEncoding(tdRows as any[], 'type_doc', 'IDtype_doc', ['nom'])
    const labelMap = new Map<number, string>()
    for (const r of tdFixed as any[]) labelMap.set(Number(r.IDtype_doc), (r.nom ?? '').toString())

    // Group email rows by (IDtype_doc, DATE-to-minute). Truncating to
    // the second isn't enough — a single send burst with many
    // recipients can straddle the second boundary (e.g. 4 emails
    // spanning 17:00:31.855 → 17:00:32.026 would otherwise become two
    // separate "events"). Minute precision keeps real sends together
    // while still distinguishing distinct user actions (no two sends
    // for the same commande + type ever happen within the same minute).
    type EmailEvent = Extract<HistoriqueEvent, { kind: 'email' }>
    const groups = new Map<string, EmailEvent>()
    for (const r of fixed as any[]) {
      const rawDate = (r.DATE ?? '').toString()
      // "2026-03-09 14:17:36.744" → "2026-03-09 14:17" (drop seconds + subseconds).
      const dateMin = rawDate.split('.')[0].replace(/:\d{2}$/, '')
      const dateSec = rawDate.split('.')[0]
      const tdid = Number(r.IDtype_doc) || 0
      const key = `email|${tdid}|${dateMin}`
      const event: EmailEvent = groups.get(key) ?? {
        kind: 'email',
        id: key,
        date: dateSec,
        type_doc_id: tdid,
        type_doc_label: labelMap.get(tdid) ?? `type_doc ${tdid}`,
        recipients: [],
        notes: null,
      }
      const email = (r.adresse ?? '').toString().trim()
      const societe = (readCol(r, 'société') ?? '').toString().trim() || null
      if (email) event.recipients.push({ email, societe })
      if (!event.notes) {
        const n = (r.notes ?? '').toString().trim()
        if (n) event.notes = n
      }
      groups.set(key, event)
    }

    // Fetch client-response events from reponse_soumission. Keyed
    // directly on IDcommande_sous_traitant, no polymorphism concerns.
    const reponseRows = await query<{
      IDreponse_soumission: number
      DATE: string | null
      reponse: number | null
      lot: string | null
      IDclient: number | null
    }>(
      `SELECT IDreponse_soumission, DATE, reponse, lot, IDclient
       FROM reponse_soumission
       WHERE IDcommande_sous_traitant = ${id}`,
    )
    const reponseFixed = await fixEncoding(reponseRows as any[], 'reponse_soumission', 'IDreponse_soumission', ['lot'])
    const reponseEvents: HistoriqueEvent[] = (reponseFixed as any[]).map((r) => {
      // reponse_soumission.DATE is HFSQL "YYYYMMDD" — convert to "YYYY-MM-DD"
      // so the timeline can sort it alongside the timestamped email events.
      const raw = (r.DATE ?? '').toString()
      const iso = /^\d{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}` : raw
      return {
        kind: 'reponse' as const,
        id: `reponse|${Number(r.IDreponse_soumission)}`,
        date: iso,
        reponse: Number(r.reponse) || 0,
        lot: (r.lot ?? '').toString().trim(),
        IDclient: Number(r.IDclient) || 0,
      }
    })

    // Merge + sort by date DESC. For events with the same date, emails
    // (with timestamps) outrank responses (date-only); within emails,
    // SQL already returned them DESC; within responses, order by id
    // DESC as a tie-breaker.
    const merged: HistoriqueEvent[] = [
      ...Array.from(groups.values()),
      ...reponseEvents,
    ].sort((a, b) => {
      // String compare on date works for both "2026-03-09 14:17:36" and "2026-03-09" formats.
      if (a.date !== b.date) return a.date < b.date ? 1 : -1
      // Emails first (richer info), then responses.
      if (a.kind !== b.kind) return a.kind === 'email' ? -1 : 1
      return a.id < b.id ? 1 : -1
    })

    res.json({ events: merged })
  } catch (err) {
    console.error('Error fetching historique:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// « Journal » tab (Vincent 2026-11-10): the order's gestures + every lot's
// journal, by whom and when (lib/journal-commande-sst.ts).
commandesSousTraitantRouter.get('/:id/journal', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    res.json({ entrees: await lireJournalCommandeSst(id) })
  } catch (err) {
    console.error('Error fetching journal commande sst:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Create commande ──────────────────────────────────────

commandesSousTraitantRouter.post('/', async (req: Request, res: Response) => {
  try {
    const parsed = commandeBody.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
      return
    }
    const d = parsed.data
    const dateCmd = dateStr(d.date_commande)

    // commentaire is still wrapped in minimal RTF (legacy WinDev windows
    // outside the migrated sst commande screen may still read it as RTF).
    // journal is plain text — the legacy screen that bound it is retired.
    const commentaireRtf = wrapRtf(d.commentaire ?? '')
    // An address the dialog left at 0 is filled from the sous-traitant's
    // defaults here — 20 MATEL orders reached the base with 0/0 between
    // 30/07 and 02/09/2026 and printed without any address (lib/sst-adresses.ts).
    const adr = await resolveSstAdresses(d.IDsous_traitant, {
      principal: d.IDadresse_sous_traitant,
      livraison: d.IDadresse_livraison,
    })
    await query(
      `INSERT INTO commande_sous_traitant
       (IDsous_traitant, date_commande, est_soldee, commentaire, journal,
        IDadresse_sous_traitant, IDadresse_livraison, IDdossier, IDcommande_client, IDligne_commande_client)
       VALUES (${d.IDsous_traitant}, '${dateCmd}', 0, '${esc(commentaireRtf)}', ${sqlText(d.journal ?? '')},
               ${adr.principal}, ${adr.livraison}, 0, 0, 0)`,
    )

    const rows = await query<{ IDcommande_sous_traitant: number }>(
      `SELECT IDcommande_sous_traitant FROM commande_sous_traitant
       WHERE IDsous_traitant = ${d.IDsous_traitant}
       ORDER BY IDcommande_sous_traitant DESC`,
    )
    const newId = rows[0]?.IDcommande_sous_traitant ?? null
    if (newId == null) { res.status(500).json({ error: 'Insert lookup failed' }); return }

    // ── TRM mirror (Tricotage Malterre only — sister company) ──
    // The auto-mirror to TRM's commande_client ledger is SPECIFIC to the
    // sister-company knitter (IDsous_traitant=1). External tricoteurs
    // (JERSEY DE LA BUCHE, MAILL'TUB, AET, …) get the standard sous-
    // traitant workflow with no cross-ledger writes. Best-effort: on
    // failure we log + report mirror_status, but the ETM-side row stays.
    let mirrorStatus: 'created' | 'skipped' | 'failed' | undefined
    let mirrorError: string | undefined
    if (await isTricotageMalterreSst(Number(newId))) {
      try {
        // numero allocator with a small retry loop to absorb concurrent
        // POST collisions on MAX(numero)+1.
        let inserted = false
        let lastErr: unknown = null
        for (let attempt = 0; attempt < 3 && !inserted; attempt++) {
          const numero = await nextTrmNumero()
          try {
            // Accented column names (`archivé`, `expedié`, `envoyé_client`)
            // are omitted: the Linux iODBC bridge can't tokenize accented
            // identifiers, and HFSQL defaults all three to 0 — which is what
            // we'd be setting anyway. See memory project-hfsql-bridge-accent-fix.
            // `commentaire` mirrors the sst header comment onto the TRM
            // bon-de-commande comment (plain text — the legacy TRM order
            // window reads commande_client.commentaire as plain; sqlText keeps
            // accents bridge-safe). The sst side is the source of truth.
            await query(
              `INSERT INTO commande_client
               (IDclient, IDsociete, IDcommande_ETM, numero, date_commande,
                IDadresse_livraison, IDadresse_facturation, IDmode_paiement, IDecheance,
                ref_client, commentaire, est_soldee, remise, donation,
                attente_paiement, frais_port, IDdossier)
               VALUES (1, 2, ${Number(newId)}, ${numero}, '${dateCmd}',
                       1, 1, 3, 2,
                       'commande ${Number(newId)}', ${sqlText(d.commentaire ?? '')}, 0, 0, 0,
                       0, 0, 0)`,
            )
            inserted = true
          } catch (e) {
            lastErr = e
            // Retry on collision; rethrow on any other error after final try.
          }
        }
        if (!inserted) throw lastErr ?? new Error('mirror insert failed after 3 attempts')
        mirrorStatus = 'created'
      } catch (e: any) {
        console.error('[trm-bridge] mirror CREATE failed for sst', newId, e)
        mirrorStatus = 'failed'
        mirrorError = e?.message ? String(e.message) : 'unknown'
      }
    } else {
      mirrorStatus = 'skipped'
    }

    await noterCommandeSst({
      idcommande: Number(newId), evenement: 'creation',
      par: req.userId !== undefined ? { id: req.userId, nom: await nomUtilisateur(req.userId) } : null,
    })
    const body: Record<string, unknown> = { IDcommande_sous_traitant: Number(newId) }
    if (mirrorStatus && mirrorStatus !== 'skipped') body.mirror_status = mirrorStatus
    if (mirrorError) body.mirror_error = mirrorError
    res.status(201).json(body)
  } catch (err) {
    console.error('Error creating commande-sous-traitant:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Update commande header ───────────────────────────────

commandesSousTraitantRouter.put('/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }

    const parsed = commandeBody.partial().safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
      return
    }
    const d = parsed.data

    const sets: string[] = []
    if (d.date_commande !== undefined) sets.push(`date_commande = '${dateStr(d.date_commande)}'`)
    if (d.est_soldee !== undefined) sets.push(`est_soldee = ${d.est_soldee}`)
    if (d.commentaire !== undefined) sets.push(`commentaire = '${esc(wrapRtf(d.commentaire))}'`)
    if (d.journal !== undefined) sets.push(`journal = ${sqlText(d.journal)}`)
    if (d.date_notif !== undefined) sets.push(`date_notif = '${dateStr(d.date_notif)}'`)
    if (d.IDadresse_sous_traitant !== undefined) sets.push(`IDadresse_sous_traitant = ${d.IDadresse_sous_traitant}`)
    if (d.IDadresse_livraison !== undefined) sets.push(`IDadresse_livraison = ${d.IDadresse_livraison}`)

    if (sets.length === 0) { res.status(400).json({ error: 'No fields to update' }); return }

    await query(
      `UPDATE commande_sous_traitant SET ${sets.join(', ')} WHERE IDcommande_sous_traitant = ${id}`,
    )

    // TRM mirror sync (Tricotage Malterre commandes): keep the TRM
    // commande_client in step with the sst header for the fields the user
    // expects to be linked — `date_commande` and the bon-de-commande comment
    // (`commande_client.commentaire`). The sst side is the source of truth, so
    // sst edits overwrite the mirror. commentaire is written plain (the legacy
    // TRM order window reads it as plain text) via sqlText for accent-safe
    // bridge transport. est_soldee/addresses still stay manual.
    let mirrorStatus: 'updated' | 'skipped' | 'failed' | undefined
    let mirrorError: string | undefined
    const wantsMirrorSync = d.date_commande !== undefined || d.commentaire !== undefined
    if (wantsMirrorSync && (await isTricotageMalterreSst(id))) {
      try {
        const mirrorId = await getTrmMirror(id)
        if (mirrorId == null) {
          mirrorStatus = 'skipped'
        } else {
          const mSets: string[] = []
          if (d.date_commande !== undefined) mSets.push(`date_commande = '${dateStr(d.date_commande)}'`)
          if (d.commentaire !== undefined) mSets.push(`commentaire = ${sqlText(d.commentaire)}`)
          if (mSets.length > 0) {
            await query(
              `UPDATE commande_client SET ${mSets.join(', ')} WHERE IDcommande_client = ${mirrorId}`,
            )
          }
          mirrorStatus = 'updated'
        }
      } catch (e: any) {
        console.error('[trm-bridge] HEADER UPDATE mirror failed for sst', id, e)
        mirrorStatus = 'failed'
        mirrorError = e?.message ? String(e.message) : 'unknown'
      }
    }

    const body: Record<string, unknown> = { ok: true }
    if (mirrorStatus) body.mirror_status = mirrorStatus
    if (mirrorError) body.mirror_error = mirrorError
    res.json(body)
  } catch (err) {
    console.error('Error updating commande-sous-traitant:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Status toggle (binary est_soldee) ────────────────────

commandesSousTraitantRouter.put('/:id/etat', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const parsed = z.object({ est_soldee: z.number().int().min(0).max(1) }).safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
      return
    }
    await query(
      `UPDATE commande_sous_traitant SET est_soldee = ${parsed.data.est_soldee} WHERE IDcommande_sous_traitant = ${id}`,
    )
    await noterCommandeSst({
      idcommande: id, evenement: 'etat', detail: parsed.data.est_soldee ? 'Commande clôturée' : 'Commande rouverte',
      par: req.userId !== undefined ? { id: req.userId, nom: await nomUtilisateur(req.userId) } : null,
    })
    res.json({ ok: true })
  } catch (err) {
    console.error('Error toggling commande-sous-traitant etat:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Delete commande (cascade lines + clear ecru affectations) ──

commandesSousTraitantRouter.delete('/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }

    // TRM mirror (Tricotage Malterre only). The mirror header is written
    // when the sst order is created, before any line — so every order to
    // TRM has one and a blanket refusal made them all undeletable (LIVA
    // #1184, empty order 9050). The mirror goes with the order unless TRM
    // has started work on it: an OF or a knitted/reserved roll on a mirror
    // line, or the mirror already soldée — `sstDeleteBlocker`.
    const mirrorId = await getTrmMirror(id)
    let mirrorLineIds: number[] = []
    if (mirrorId !== null) {
      const hdr = await query<{ est_soldee: number | null }>(
        `SELECT est_soldee FROM commande_client WHERE IDcommande_client = ${mirrorId}`,
      )
      const mirrorLines = await query<{ IDligne_commande_client: number }>(
        `SELECT IDligne_commande_client FROM ligne_commande_client WHERE IDcommande_client = ${mirrorId}`,
      )
      mirrorLineIds = mirrorLines.map((l) => Number(l.IDligne_commande_client)).filter((x) => x > 0)
      let ofCount = 0
      let rollCount = 0
      let livraisonCount = 0
      if (mirrorLineIds.length > 0) {
        const idList = mirrorLineIds.join(',')
        const [ofRows, rollRows, leRows] = await Promise.all([
          query<{ n: number | null }>(
            `SELECT COUNT(*) AS n FROM ordre_fabrication WHERE IDligne_commande_client IN (${idList})`,
          ),
          query<{ n: number | null }>(
            `SELECT COUNT(*) AS n FROM stock_ecru WHERE IDLigne_Commande_TRM IN (${idList})`,
          ),
          // Cols / bandes delivered by count: an avis line, no roll (#1381).
          query<{ n: number | null }>(
            `SELECT COUNT(*) AS n FROM ligne_expedition WHERE IDligne_commande_client IN (${idList})`,
          ),
        ])
        ofCount = Number(ofRows[0]?.n) || 0
        rollCount = Number(rollRows[0]?.n) || 0
        livraisonCount = Number(leRows[0]?.n) || 0
      }
      const blocker = sstDeleteBlocker({ est_soldee: Number(hdr[0]?.est_soldee) || 0, ofCount, rollCount, livraisonCount })
      if (blocker) { res.status(409).json(blocker); return }
    }

    // Collect line ids to clear stock_ecru affectations and yarn affectations.
    const lines = await query<{ IDligne_commande_sous_traitant: number }>(
      `SELECT IDligne_commande_sous_traitant FROM ligne_commande_sous_traitant WHERE IDcommande_sous_traitant = ${id}`,
    )
    const lineIds = lines.map((l) => Number(l.IDligne_commande_sous_traitant)).filter((x) => x > 0)
    if (lineIds.length > 0) {
      await query(
        `UPDATE stock_ecru SET IDref_commande_affectation = 0
         WHERE IDref_commande_affectation IN (${lineIds.join(',')})`,
      )
      // The yarn goes back: the lots' links are removed and what the order held for client lines is
      // reserved to them in stock again (lib/lancement-tricotage.ts rendreFilDesLignes).
      await rendreFilDesLignes(lineIds)
    }

    // Mirror first: its lines carry back-pointers to the sst lines.
    if (mirrorId !== null) {
      if (mirrorLineIds.length > 0) {
        await query(`DELETE FROM ligne_commande_client WHERE IDcommande_client = ${mirrorId}`)
      }
      await query(`DELETE FROM commande_client WHERE IDcommande_client = ${mirrorId}`)
    }

    await query(`DELETE FROM ligne_commande_sous_traitant WHERE IDcommande_sous_traitant = ${id}`)
    await query(`DELETE FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${id}`)
    res.json({ ok: true })
  } catch (err) {
    console.error('Error deleting commande-sous-traitant:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Create line ──────────────────────────────────────────

// The yarn a new Tricotage Malterre line can go out with: per yarn of the écru's coloris
// composition, TRM's lots and what is free on each (lib/lancement-tricotage.ts). The line form
// picks among them; POST /:id/lignes refuses a line whose yarn is not covered.
commandesSousTraitantRouter.get('/:id/lots-fil', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    const refEcru = parseInt(String(req.query.ref_ecru ?? ''), 10) || 0
    const coloris = parseInt(String(req.query.coloris ?? ''), 10) || 0
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (!(await isTricotageMalterreSst(id))) { res.json({ applicable: false, yarns: [] }); return }
    const paires = (await loadCompositionPairs(refEcru, coloris))
      .map((p) => ({ refFil: p.IDref_fil, coloriFil: p.IDcolori_fil, pourcentage: p.pourcentage }))
    const freinte = (await freinteTricotage(refEcru)).taux
    res.json({ applicable: true, yarns: await filsALancer({ magasin: TRICOTAGE_MALTERRE_ID, paires, ligneClient: 0, freinte }) })
  } catch (err) {
    console.error('Error fetching lots-fil for a TRM line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesSousTraitantRouter.post('/:id/lignes', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }

    const parsed = ligneBody.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
      return
    }
    const d = parsed.data

    if (refuseIfTerminee(res, await loadCommandeSoldee(id))) return
    if (refuseIfNoColoris(res, d.IDColoris ?? 0)) return

    // Defaults for ANY tricoteur sst (TRM or external):
    // - line.type defaults to 1 for tricoteur sst (instead of the legacy 2).
    // - prix defaults to the TRM cost model with 30% margin, floored by
    //   ref_ecru.prix (see [[project-pricing-prixderevient-trm]] / pricing-trm.ts).
    //   When ref_ecru_machine has no rows for the ref or tarif_TRM isn't
    //   set up, the algo bails to 0 and the floor wins by default.
    const isTricoteur = await isTricoteurSst(id)
    // TRM-specific mirror gate — only the sister company gets the
    // cross-ledger commande_client write.
    const isTrm = await isTricotageMalterreSst(id)
    // At Tricotage Malterre the line is born waiting for TRM's délai: ETM types no date on it.
    const dateLiv = isTrm ? '' : dateStr(d.date_livraison)
    const lineType = d.type ?? (isTricoteur ? 1 : 2)
    // Born « en urgence »: the date wished is checked BEFORE anything is written (a dyer is never asked
    // under its floor, lib/urgence-sst.ts) — afterwards the line would exist without its urgency.
    if (d.urgence) {
      const [cmd] = await mpsPg()<{ sst: number | null; le: string | null }[]>`
        SELECT idsous_traitant AS sst, to_char(date_commande, 'YYYY-MM-DD') AS le FROM commande_sous_traitant WHERE idcommande_sous_traitant = ${id}`
      const refus = await refusUrgenceNouvelleLigne({
        typeLigne: lineType, idsousTraitant: Number(cmd?.sst) || 0, commandeLe: cmd?.le ?? null, dateSouhaitee: d.urgence.date_souhaitee,
      })
      if (refus) { res.status(400).json({ error: 'date_souhaitee_invalide', message: refus }); return }
    }
    // A knit line at Tricotage Malterre goes out with its yarn (lib/lancement-tricotage.ts): the
    // lots are planned before anything is written, and the line is refused while a yarn of the
    // composition is not covered. Cols / bandes knit no écru composition.
    let planFil: PlanLancement | null = null
    if (isTrm && !isRectiligneType(lineType)) {
      const lots = z.array(z.number().int().positive()).safeParse(req.body?.lots ?? [])
      const paires = (await loadCompositionPairs(d.IDreference ?? 0, d.IDColoris ?? 0))
        .map((p) => ({ refFil: p.IDref_fil, coloriFil: p.IDcolori_fil, pourcentage: p.pourcentage }))
      planFil = planLancement({
        totalKg: Number(d.quantite) || 0, paires, choisis: lots.success ? lots.data : [],
        freinte: (await freinteTricotage(d.IDreference ?? 0)).taux,
        lots: await lotsLibres({ magasin: TRICOTAGE_MALTERRE_ID, paires, ligneClient: 0 }),
      })
      if (!planFil.ok) {
        const noms = await nomsFils(paires)
        res.status(409).json({
          error: 'fil_non_couvert',
          message: paires.length === 0
            ? "La composition de l'écru n'a pas de fil pour ce coloris : complétez-la avant de commander."
            : messageFilNonCouvert(planFil, (rf, cf) => noms.get(`${rf}:${cf}`) ?? `fil ${rf}`),
          manques: planFil.manques,
        })
        return
      }
    }
    let linePrix = d.prix
    let lineUnite = d.unite ?? 0
    if (isRectiligneType(lineType)) {
      // Cols / bandes: price per piece from the reference, never the écru
      // knitting cost model below.
      const chk = await checkRectiligneLine(id, d.IDreference ?? 0, d.IDColoris ?? 0)
      if (!chk.ok) { res.status(400).json({ error: chk.error, message: chk.message }); return }
      lineUnite = chk.unite
      if (linePrix == null) linePrix = chk.prix
    } else if (isTricoteur && (linePrix == null || linePrix === 0)) {
      linePrix = await trmLinePrix(d.IDreference ?? 0, Number(d.quantite) || 0)
    }

    // On creation, date_delai mirrors date_livraison so the "first reschedule"
    // rule has a baseline to compare against later. `type` defaults to 2,
    // the dominant legacy value for ennoblisseur lines (matches stock_ecru
    // references; 4668/7247 legacy lines have type=2).
    //
    // Initial sstatut: starts at Non_Envoye for a fresh commande; if the
    // bon de commande has already been sent (e.g. user adds a line after
    // the fact) the new line skips straight to Attente_Delai so the
    // commande phase doesn't regress.
    const defaultStatut = isTrm || (await hasBonDeCommandeBeenSent(id))
      ? STATUT_ATTENTE_DELAI
      : STATUT_NON_ENVOYE
    await query(
      `INSERT INTO ligne_commande_sous_traitant
       (IDcommande_sous_traitant, type, IDreference, IDColoris, quantite, unite, prix,
        date_livraison, date_delai, sstatut, commentaire)
       VALUES (${id}, ${lineType}, ${d.IDreference ?? 0}, ${d.IDColoris ?? 0},
               ${n(d.quantite)}, ${lineUnite}, ${n(linePrix)},
               '${dateLiv}', '${dateLiv}', '${esc(d.sstatut ?? defaultStatut)}', '${esc(d.commentaire ?? '')}')`,
    )

    // Mirror to TRM only for Tricotage Malterre (sister-company knitter).
    let mirrorStatus: 'created' | 'skipped' | 'failed' | undefined
    let mirrorError: string | undefined
    let newSstLineId = 0
    if (isTrm) {
      try {
        // Look up the brand-new sst line id (no RETURNING in HFSQL — we
        // identify the row by (commande, no existing IDligne_commande_ETM
        // back-pointer from cc, ORDER BY id DESC LIMIT 1)).
        const rs = await query<{ IDligne_commande_sous_traitant: number }>(
          `SELECT IDligne_commande_sous_traitant FROM ligne_commande_sous_traitant
           WHERE IDcommande_sous_traitant = ${id}
           ORDER BY IDligne_commande_sous_traitant DESC`,
        )
        newSstLineId = Number(rs[0]?.IDligne_commande_sous_traitant) || 0
        if (newSstLineId === 0) throw new Error('cannot resolve new sst line id')

        const mirrorId = await getTrmMirror(id)
        if (mirrorId == null) {
          // Orphan tricoteur sst (created before the bridge existed). Skip
          // the line mirror; ensureMirror (deferred) will backfill later.
          console.warn('[trm-bridge] LINE CREATE: no mirror cc for sst', id, '— skipping line mirror')
          mirrorStatus = 'skipped'
        } else {
          // ligne_commande_client uses IDcolori (lowercase) — not IDColoris
          // like the sst side. Quirk preserved from legacy schema. TYPE and
          // unite follow the sst line: a rectiligne line stays type 4 in
          // pieces on the TRM side (legacy CreerCommandeTRM did the same);
          // a knit line is type 1 in Kg.
          const mirrorType = isRectiligneType(lineType) ? LINE_TYPE_RECTILIGNE : 1
          const mirrorUnite = isRectiligneType(lineType) ? lineUnite : 1
          await query(
            `INSERT INTO ligne_commande_client
             (IDcommande_client, IDligne_commande_ETM, TYPE, IDreference, IDcolori,
              quantite, unite, prix, poids, date_livraison, commentaire)
             VALUES (${mirrorId}, ${newSstLineId}, ${mirrorType}, ${d.IDreference ?? 0}, ${d.IDColoris ?? 0},
                     ${n(d.quantite)}, ${mirrorUnite}, ${n(linePrix)}, 0,
                     '${dateLiv}', '${esc(d.commentaire ?? '')}')`,
          )
          await refreshTrmRefClient(id, mirrorId)
          mirrorStatus = 'created'
        }
      } catch (e: any) {
        console.error('[trm-bridge] LINE CREATE mirror failed for sst', id, 'line', newSstLineId, e)
        mirrorStatus = 'failed'
        mirrorError = e?.message ? String(e.message) : 'unknown'
      }
    }

    if (planFil && newSstLineId > 0) {
      await ecrireAffectation({ sstLine: newSstLineId, ligneClient: 0, entrees: planFil.entrees })
    }

    // The line is born « en urgence » (lib/urgence-sst.ts): the date wished, asked with the order.
    // The line exists whatever happens here: a refusal is reported, never a failed creation.
    let urgenceErreur: string | undefined
    if (d.urgence && req.userId !== undefined) {
      try {
        if (newSstLineId === 0) {
          const rs = await query<{ IDligne_commande_sous_traitant: number }>(
            `SELECT IDligne_commande_sous_traitant FROM ligne_commande_sous_traitant
             WHERE IDcommande_sous_traitant = ${id}
             ORDER BY IDligne_commande_sous_traitant DESC`,
          )
          newSstLineId = Number(rs[0]?.IDligne_commande_sous_traitant) || 0
        }
        await demanderUrgence({
          idcommande: id, idligne: newSstLineId, dateSouhaitee: d.urgence.date_souhaitee, note: d.urgence.note,
          par: { id: req.userId, nom: await nomUtilisateur(req.userId) }, aujourdhui: todayIso(),
        })
      } catch (e) {
        urgenceErreur = e instanceof UrgenceRefusee ? e.message : 'L’urgence n’a pas pu être notée.'
        if (!(e instanceof UrgenceRefusee)) console.error('Error recording urgency on a new line:', e)
      }
    }

    const body: Record<string, unknown> = { ok: true }
    if (urgenceErreur) body.urgence_erreur = urgenceErreur
    if (mirrorStatus) body.mirror_status = mirrorStatus
    if (mirrorError) body.mirror_error = mirrorError
    res.status(201).json(body)
  } catch (err) {
    console.error('Error creating ligne_commande_sous_traitant:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Update line ──────────────────────────────────────────
// Implements the first-change capture rule for date_delai: if the request
// changes date_livraison AND the row's current date_delai equals the row's
// current date_livraison (never been rescheduled before), promote the
// previous date_livraison into date_delai before applying the new value.

commandesSousTraitantRouter.put('/lignes/:lineId', async (req: Request, res: Response) => {
  try {
    const lineId = parseInt(req.params.lineId, 10)
    if (isNaN(lineId)) { res.status(400).json({ error: 'Invalid ID' }); return }

    const parsed = ligneBody.partial().safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
      return
    }
    const d = parsed.data

    const commandeId = await loadCommandeIdForLine(lineId)
    if (commandeId == null) { res.status(404).json({ error: 'Line not found' }); return }
    if (refuseIfTerminee(res, await loadCommandeSoldee(commandeId))) return

    // Read current dates + type + IDreference + quantite + sstatut — needed
    // for the delai-initial preservation rule, the tricoteur prix recompute,
    // AND the Attente_Delai → En_Cours auto-flip when the user edits
    // date_livraison.
    const currentRows = await query<{
      date_livraison: string | null
      date_delai: string | null
      type_kind: number | null
      IDreference: number | null
      IDColoris: number | null
      quantite: number | null
      sstatut: string | null
    }>(
      `SELECT date_livraison, date_delai, type AS type_kind, IDreference, IDColoris, quantite, sstatut
       FROM ligne_commande_sous_traitant WHERE IDligne_commande_sous_traitant = ${lineId}`,
    )
    const cur = currentRows[0] ?? { date_livraison: '', date_delai: '', type_kind: 0, IDreference: 0, IDColoris: 0, quantite: 0, sstatut: '' }

    // A patch that touches the reference or the coloris must leave one
    // (LIVA #1215). Date / statut-only patches pass, so an old line without
    // a coloris still takes its délai — it gets one when next edited.
    const nextColoris = d.IDColoris !== undefined ? d.IDColoris : (Number(cur.IDColoris) || 0)
    if ((d.IDreference !== undefined || d.IDColoris !== undefined) && refuseIfNoColoris(res, nextColoris)) return

    // Re-colouring (or re-referencing) a dyer line drags its pieces along:
    // their client reservations must still fit the new product (LIVA #1261).
    const nextRef = d.IDreference !== undefined ? d.IDreference : (Number(cur.IDreference) || 0)
    if (nextRef !== (Number(cur.IDreference) || 0) || nextColoris !== (Number(cur.IDColoris) || 0)) {
      const misfits = await findReservationMisfits(await ecruIdsOnDyeLine(lineId), { ref: nextRef, coloris: nextColoris })
      if (misfits.length > 0) {
        res.status(409).json({ error: RESERVATION_MISFIT_ERROR, message: misfitMessage(misfits, 'Modification refusée') })
        return
      }
    }

    // A Tricotage Malterre knit line holds its yarn (lib/lancement-tricotage.ts): another
    // reference or coloris would knit other yarns, more kg would need more of them. Désaffecter
    // first (Stock fil tab), then Affecter again. Lines still without yarn (before 2026-10-23) pass.
    const typeApres = d.type !== undefined ? d.type : (Number(cur.type_kind) || 0)
    if (!isRectiligneType(typeApres) && await isTricotageMalterreSst(commandeId)) {
      const refBouge = nextRef !== (Number(cur.IDreference) || 0) || nextColoris !== (Number(cur.IDColoris) || 0)
      const qtyApres = d.quantite !== undefined ? Number(d.quantite) || 0 : Number(cur.quantite) || 0
      if (refBouge || qtyApres > (Number(cur.quantite) || 0) + 0.005) {
        const paires = (await loadCompositionPairs(Number(cur.IDreference) || 0, Number(cur.IDColoris) || 0))
          .map((p) => ({ refFil: p.IDref_fil, coloriFil: p.IDcolori_fil, pourcentage: p.pourcentage }))
        const couvert = await couvertureLigne(lineId, paires, (await freinteTricotage(Number(cur.IDreference) || 0)).taux)
        if (couvert !== null && refBouge) {
          res.status(409).json({ error: 'fil_affecte', message: 'Du fil est affecté à cette ligne : désaffectez-le (onglet Stock fil) avant de changer la référence ou le coloris.' })
          return
        }
        if (couvert !== null && qtyApres > couvert + 0.05) {
          res.status(409).json({
            error: 'fil_non_couvert',
            message: `Le fil affecté couvre ${couvert.toLocaleString('fr-FR')} kg : désaffectez puis réaffectez des lots (onglet Stock fil) avant de passer à ${qtyApres.toLocaleString('fr-FR')} kg.`,
          })
          return
        }
      }
    }

    // Rectiligne line (type 4): re-check the reference/coloris pair whenever
    // either moves, and a new reference brings its own price and unit unless
    // the caller set a price (legacy « référence » combo behaviour).
    const nextType = d.type !== undefined ? d.type : (Number(cur.type_kind) || 0)
    if (isRectiligneType(nextType) && (d.type !== undefined || d.IDreference !== undefined || d.IDColoris !== undefined)) {
      const refId = d.IDreference !== undefined ? d.IDreference : (Number(cur.IDreference) || 0)
      const chk = await checkRectiligneLine(commandeId, refId, nextColoris)
      if (!chk.ok) { res.status(400).json({ error: chk.error, message: chk.message }); return }
      if (d.IDreference !== undefined && d.IDreference !== (Number(cur.IDreference) || 0)) {
        d.unite = chk.unite
        if (d.prix === undefined) d.prix = chk.prix
      }
    }

    const sets: string[] = []
    if (d.type !== undefined) sets.push(`type = ${d.type}`)
    if (d.IDreference !== undefined) sets.push(`IDreference = ${d.IDreference}`)
    if (d.IDColoris !== undefined) sets.push(`IDColoris = ${d.IDColoris}`)
    if (d.quantite !== undefined) sets.push(`quantite = ${n(d.quantite)}`)
    if (d.unite !== undefined) sets.push(`unite = ${d.unite}`)
    if (d.prix !== undefined) sets.push(`prix = ${n(d.prix)}`)
    if (d.commentaire !== undefined) sets.push(`commentaire = '${esc(d.commentaire)}'`)
    let statutApres = (cur.sstatut ?? '').trim()
    let delaiApres: string | null = null
    // Tricotage Malterre, no délai on the line yet: the first one is TRM's to give.
    if (!dateStr(cur.date_livraison) && await isTricotageMalterreSst(commandeId)) {
      if (dateStr(d.date_livraison)) { res.status(409).json({ error: 'delai_par_trm', message: MESSAGE_DELAI_PAR_TRM }); return }
      delete d.date_livraison
    }
    // A date pushed later than the one given is a report (LIVA #1364): motif +
    // who it is due to, or refused. The first date is free; an earlier one is
    // accepted only when announced ahead (a date still to come, Vincent
    // 2026-11-27) — lib/report-delai-sst.ts.
    if (d.date_livraison !== undefined) {
      const avance = await refusAvanceDelai(lineId, cur, d.date_livraison)
      if (avance) { res.status(409).json({ error: 'delai_avance', message: avance }); return }
    }
    const reportAvant = dateDeReference(cur.date_livraison, cur.date_delai)
    const report = d.date_livraison !== undefined && estUnReportDelai(cur.date_livraison, cur.date_delai, d.date_livraison)
      ? lireReport((req.body as Record<string, unknown>)?.report)
      : null
    if (d.date_livraison !== undefined && estUnReportDelai(cur.date_livraison, cur.date_delai, d.date_livraison) && !report) {
      res.status(400).json({
        error: 'report_requis',
        message: `Le délai du ${reportAvant.slice(6, 8)}/${reportAvant.slice(4, 6)}/${reportAvant.slice(0, 4)} est un engagement du sous-traitant : indiquez pourquoi il est repoussé et à qui c’est dû.`,
      })
      return
    }
    if (d.date_livraison !== undefined) {
      // Capture-once rule for date_delai + the Attente_Delai → En_Cours flip.
      // Shared with TRM's `PUT /commandes-trm/lignes/:id/delai` (the sister
      // company announcing its knitting date) — the rules live in
      // lib/sst-shared.ts, the sstatut clause comes with them when the patch
      // carries one.
      const r = sstDelaiSets(cur, d.date_livraison, d.sstatut)
      sets.push(...r.sets)
      statutApres = r.sstatut
      delaiApres = r.date_livraison || null
    } else if (d.sstatut !== undefined) {
      sets.push(`sstatut = '${esc(d.sstatut)}'`)
      statutApres = d.sstatut
    }

    // Tricoteur prix recompute: when IDreference or quantite changes on a
    // tricoteur line (type=1) AND the caller didn't pass an explicit prix,
    // re-run PrixDeRevientTRM with the post-merge values. Applies to ANY
    // tricoteur (legacy WLanguage gate is `ligne.type = 1`, not TRM-only).
    const effectiveType = d.type !== undefined ? d.type : (Number(cur.type_kind) || 0)
    const refChanged = d.IDreference !== undefined && d.IDreference !== (Number(cur.IDreference) || 0)
    const qtyChanged = d.quantite !== undefined && d.quantite !== (Number(cur.quantite) || 0)
    let recomputedTrmPrix: number | null = null
    if (effectiveType === 1 && d.prix === undefined && (refChanged || qtyChanged)) {
      const nextRef = d.IDreference !== undefined ? d.IDreference : (Number(cur.IDreference) || 0)
      const nextQty = d.quantite !== undefined ? Number(d.quantite) : (Number(cur.quantite) || 0)
      recomputedTrmPrix = await trmLinePrix(nextRef, nextQty)
      sets.push(`prix = ${n(recomputedTrmPrix)}`)
    }

    if (sets.length === 0) { res.status(400).json({ error: 'No fields to update' }); return }

    await query(
      `UPDATE ligne_commande_sous_traitant SET ${sets.join(', ')} WHERE IDligne_commande_sous_traitant = ${lineId}`,
    )
    if (d.date_livraison !== undefined) {
      const par = req.userId !== undefined ? { id: req.userId, nom: await nomUtilisateur(req.userId) } : null
      // The sous-traitant announced an earlier délai: a fact for the Journal.
      await noterAvanceDelai({ idligne: lineId, avant: cur, nouveau: delaiApres, par })
      // The délai the knitter had given moved while an urgency awaited: that is its answer.
      await noterReponseUrgence(lineId, cur.date_livraison, delaiApres, par)
    }
    // The dyer answered the délai question (LIVA #1314: Qualité de service).
    if ((cur.sstatut ?? '').trim() === STATUT_ATTENTE_DELAI && statutApres !== STATUT_ATTENTE_DELAI && statutApres !== STATUT_NON_ENVOYE) {
      await noterDelaiRecu(lineId, delaiApres, req.userId !== undefined ? { id: req.userId, nom: await nomUtilisateur(req.userId) } : null)
    }
    if (report && delaiApres) {
      await enregistrerReportDelai({
        idligne: lineId, ancien: reportAvant, nouveau: delaiApres, motif: report.motif, imputable: report.imputable,
        par: req.userId !== undefined ? { id: req.userId, nom: await nomUtilisateur(req.userId) } : null,
      })
    }
    // Auto-close on "all lines done" was removed when we moved to the
    // computed-phase model — the operator now uses the Clôturer button in
    // the sidebar footer to flip est_soldee manually. `maybeAutoCloseCommande`
    // and `isLineDone` remain in the module (cheap to revert) but are no
    // longer called from the line-update path.

    // TRM mirror sync (Tricotage Malterre only).
    let mirrorStatus: 'updated' | 'skipped' | 'failed' | undefined
    let mirrorError: string | undefined
    if (await isTricotageMalterreSst(commandeId)) {
      try {
        const ccLineId = await getTrmMirrorLine(lineId)
        if (ccLineId == null) {
          console.warn('[trm-bridge] LINE UPDATE: no mirror cc line for sst line', lineId, '— skipping')
          mirrorStatus = 'skipped'
        } else {
          // sst-side prix was already recomputed in the outer block via
          // trmLinePrix when IDreference or quantite changed. Mirror that
          // same value onto the cc line below for ledger parity.

          // Build SET clauses for the cc line (IDColoris → IDcolori).
          const ccSets: string[] = []
          if (d.type !== undefined) ccSets.push(`TYPE = ${d.type}`)
          if (d.IDreference !== undefined) ccSets.push(`IDreference = ${d.IDreference}`)
          if (d.IDColoris !== undefined) ccSets.push(`IDcolori = ${d.IDColoris}`)
          if (d.quantite !== undefined) ccSets.push(`quantite = ${n(d.quantite)}`)
          if (d.unite !== undefined) ccSets.push(`unite = ${d.unite}`)
          if (d.prix !== undefined) ccSets.push(`prix = ${n(d.prix)}`)
          else if (recomputedTrmPrix !== null) ccSets.push(`prix = ${n(recomputedTrmPrix)}`)
          if (d.commentaire !== undefined) ccSets.push(`commentaire = '${esc(d.commentaire)}'`)
          if (d.date_livraison !== undefined) ccSets.push(`date_livraison = '${dateStr(d.date_livraison)}'`)

          if (ccSets.length > 0) {
            await query(
              `UPDATE ligne_commande_client SET ${ccSets.join(', ')} WHERE IDligne_commande_client = ${ccLineId}`,
            )
          }

          // If the ref changed, the cc.ref_client display string needs to
          // pick up the new ref_ecru.reference.
          if (d.IDreference !== undefined) {
            const mirrorId = await getTrmMirror(commandeId)
            if (mirrorId != null) await refreshTrmRefClient(commandeId, mirrorId)
          }
          mirrorStatus = 'updated'
        }
      } catch (e: any) {
        console.error('[trm-bridge] LINE UPDATE mirror failed for sst line', lineId, e)
        mirrorStatus = 'failed'
        mirrorError = e?.message ? String(e.message) : 'unknown'
      }
    }

    const body: Record<string, unknown> = { ok: true }
    if (mirrorStatus) body.mirror_status = mirrorStatus
    if (mirrorError) body.mirror_error = mirrorError
    res.json(body)
  } catch (err) {
    console.error('Error updating ligne_commande_sous_traitant:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Delete line ──────────────────────────────────────────

commandesSousTraitantRouter.delete('/lignes/:lineId', async (req: Request, res: Response) => {
  try {
    const lineId = parseInt(req.params.lineId, 10)
    if (isNaN(lineId)) { res.status(400).json({ error: 'Invalid ID' }); return }

    const commandeId = await loadCommandeIdForLine(lineId)
    if (commandeId == null) { res.status(404).json({ error: 'Line not found' }); return }
    if (refuseIfTerminee(res, await loadCommandeSoldee(commandeId))) return

    // TRM mirror cleanup (Tricotage Malterre only) — must run BEFORE the
    // sst DELETE so we can refuse cleanly if TRM has already started
    // production (ordre_fabrication rows). On refuse, the sst row stays.
    const isTrm = await isTricotageMalterreSst(commandeId)
    let ccLineId: number | null = null
    if (isTrm) {
      ccLineId = await getTrmMirrorLine(lineId)
      if (ccLineId != null) {
        if (await refuseIfTrmHasOFs(res, ccLineId)) return
        await query(`DELETE FROM ligne_commande_client WHERE IDligne_commande_client = ${ccLineId}`)
      }
    }

    // Clear ecru affectations pointing at this line (rolls go back to stock).
    await query(`UPDATE stock_ecru SET IDref_commande_affectation = 0 WHERE IDref_commande_affectation = ${lineId}`)
    // A knitting line gives its yarn back to the client lines it knitted for (LIVA #1398: this delete
    // left 17 kg « pris par le tricotage » on an order that no longer existed).
    await rendreFilDesLignes([lineId])
    await query(`DELETE FROM ligne_commande_sous_traitant WHERE IDligne_commande_sous_traitant = ${lineId}`)

    // Refresh cc.ref_client now that one line is gone.
    if (isTrm && ccLineId != null) {
      const mirrorId = await getTrmMirror(commandeId)
      if (mirrorId != null) {
        try { await refreshTrmRefClient(commandeId, mirrorId) }
        catch (e) { console.error('[trm-bridge] refreshTrmRefClient after LINE DELETE failed', e) }
      }
    }

    res.json({ ok: true })
  } catch (err) {
    console.error('Error deleting ligne_commande_sous_traitant:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Pieces drawer (ennoblisseur flow) ────────────────────
//
// Each line of an ennoblisseur commande drives two flows:
//   1. Affectation: take an existing stock_ecru roll (greige fabric we
//      knitted in-house) and mark it as sent to this dyer for finishing.
//      Wire: stock_ecru.IDref_commande_affectation = IDligne_commande_sous_traitant
//   2. Reception: when the dyer returns the dyed roll, we record a new
//      stock_fini row that references both the source écru roll and the
//      sous-traitant commande line.
//      Wire: stock_fini.IDref_commande_source = IDligne_commande_sous_traitant,
//            stock_fini.IDstock_ecru = IDstock_ecru of the original.

interface LineContext {
  commandeId: number
  /** The line's IDreference column — it's an IDref_fini. */
  IDref_fini: number
  /** The line's IDColoris — for a type=2 ennoblisseur line this IS the
   *  intended ref_fini_colori of the produced fini. Authoritative coloris
   *  for rolls received against this line (stock_fini.IDColoris). */
  IDColoris: number
  /** The IDref_ecru that ref_fini maps to (via ref_fini.IDref_ecru). Used
   *  to filter compatible écru rolls for the drawer. */
  IDref_ecru: number
  /** The commande's sous-traitant. Doubles as a magasin id (stock_*.IDmagasin
   *  is the same id space as sous_traitant.IDsous_traitant) — used to narrow
   *  the "Affecter des rouleaux écru" picker to rolls physically present at
   *  the ennoblisseur's warehouse. */
  IDsous_traitant: number
}

async function loadEnnoblisseurLineContext(
  commandeId: number,
  ligneId: number,
): Promise<LineContext | null> {
  const lineRows = await query<{
    IDcommande_sous_traitant: number
    IDreference: number | null
    IDColoris: number | null
  }>(
    `SELECT IDcommande_sous_traitant, IDreference, IDColoris
     FROM ligne_commande_sous_traitant
     WHERE IDligne_commande_sous_traitant = ${ligneId}`,
  )
  if (lineRows.length === 0) return null
  const line = lineRows[0] as any
  if (Number(line.IDcommande_sous_traitant) !== commandeId) return null
  const IDref_fini = Number(line.IDreference) || 0
  const IDColoris = Number(line.IDColoris) || 0

  // Resolve the écru ref via ref_fini.IDref_ecru — that's the ref the
  // ennoblisseur receives (greige rolls of that ecru ref are dyed/finished
  // into rolls of this fini ref).
  let IDref_ecru = 0
  if (IDref_fini > 0) {
    const r = await query<{ IDref_ecru: number | null }>(
      `SELECT IDref_ecru FROM ref_fini WHERE IDref_fini = ${IDref_fini}`,
    )
    IDref_ecru = Number((r[0] as any)?.IDref_ecru) || 0
  }

  // Resolve the sous-traitant id for the magasin-based available-rolls filter.
  const sst = await query<{ IDsous_traitant: number | null }>(
    `SELECT IDsous_traitant FROM commande_sous_traitant
     WHERE IDcommande_sous_traitant = ${commandeId}`,
  )
  const IDsous_traitant = Number((sst[0] as any)?.IDsous_traitant) || 0

  return { commandeId, IDref_fini, IDColoris, IDref_ecru, IDsous_traitant }
}

/** Create a `suivilot` row for a (ligne, lot) pair.
 *
 *  Legacy behaviour: ONE `suivilot` row per (IDligne_commande_sous_traitant,
 *  lot). The row identifies the lot + carries the demande fields copied
 *  from `ref_fini` at creation. `quantite_receptionnee` and
 *  `metrage_receptionne` start at 0 and are filled by a downstream
 *  workflow (verified against the user's MA108050-Actual sample). We
 *  match that exactly — no auto-aggregation on reception.
 *
 *  - Empty/whitespace lot → no-op (matches legacy: stock_fini rows with
 *    empty lot have no suivilot).
 *  - If a suivilot already exists for the same (ligne, lot) → no-op
 *    (the lot is already tracked).
 *  - First call → INSERT with totals=0, IDetatLot=1 (initial state, set
 *    by the legacy app on creation; later workflow steps advance it).
 *  - `IDColoris` / `IDref_fini_colori` come from the LINE, not the
 *    écru's `IDcolori_ecru` — fini lines reference `ref_fini_colori`.
 *  - Accented columns (`stabL_demandée`, `stabH_demandée`,
 *    `freinte_demandée`, `approuvé_qualité`) are omitted only on the
 *    Linux HFSQL bridge, which rejects them in INSERT clauses (HFSQL
 *    zero-filled them). PostgreSQL names them (canNameAccented()).
 *  - Failures are logged but never bubble up: the stock_fini reception
 *    is the user's primary action, and a missing suivilot row is a
 *    secondary annoyance, not data loss.
 */
async function upsertSuivilot(opts: {
  commandeId: number
  ligneId: number
  lot: string
  /** LIVA #1313: the lot is created by its coloris soumission, before the BL —
   *  no reception date yet. The reception then completes this row. */
  avantReception?: boolean
}): Promise<number | null> {
  const lot = (opts.lot ?? '').trim()
  if (lot.length === 0) return null
  try {
    const existing = await query<{ IDsuivilot: number }>(
      `SELECT IDsuivilot FROM suivilot
       WHERE IDligne_commande_sous_traitant = ${opts.ligneId} AND lot = '${esc(lot)}'`,
    )
    if (existing.length > 0) {
      // Lot already tracked. Created by its coloris soumission under this
      // very name (LIVA #1347: MA109547 submitted and received as
      // « MA109547 »), it has no reception date yet: the BL gives it one,
      // or the lot stays « En rame » forever.
      const id = Number(existing[0].IDsuivilot)
      if (!opts.avantReception) await mpsPg()`UPDATE suivilot SET date = CURRENT_DATE WHERE idsuivilot = ${id} AND date IS NULL`
      return id
    }

    // A lot submitted for its coloris before the BL (LIVA #1313) exists
    // without a reception date, typed from Perrine's mail (« 109547 ») while
    // the BL prints « MA109547 »: same digits, the BL completes that row. Only
    // a row not received yet — a received « MA109547B » stays its own lot.
    const avant = (await mpsPg()<{ id: number; lot: string }[]>`
      SELECT idsuivilot AS id, trim(lot::text) AS lot FROM suivilot
      WHERE idligne_commande_sous_traitant = ${opts.ligneId} AND date IS NULL`).find((r) => cleLot(r.lot) === cleLot(lot))
    if (avant) {
      if (!opts.avantReception) await mpsPg()`UPDATE suivilot SET date = CURRENT_DATE, lot = ${lot} WHERE idsuivilot = ${avant.id}`
      return Number(avant.id)
    }

    // Resolve everything else from the line + parent commande + ref_fini.
    const lineRows = await query<{ IDreference: number | null; IDColoris: number | null }>(
      `SELECT IDreference, IDColoris FROM ligne_commande_sous_traitant
       WHERE IDligne_commande_sous_traitant = ${opts.ligneId}`,
    )
    const IDref_fini = Number(lineRows[0]?.IDreference) || 0
    const IDColoris = Number(lineRows[0]?.IDColoris) || 0
    const cmdRows = await query<{ IDsous_traitant: number | null }>(
      `SELECT IDsous_traitant FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${opts.commandeId}`,
    )
    const IDsous_traitant = Number(cmdRows[0]?.IDsous_traitant) || 0
    const refRows = IDref_fini > 0
      ? await query<{
          laizeHT_Moy: number | null
          poids_Moy: number | null
          rendement: number | null
          freinte: number | null
          stab_hauteur: number | null
          stab_largeur: number | null
        }>(
          `SELECT laizeHT_Moy, poids_Moy, rendement, freinte, stab_hauteur, stab_largeur
           FROM ref_fini WHERE IDref_fini = ${IDref_fini}`,
        )
      : []
    const ref = refRows[0] ?? {
      laizeHT_Moy: null, poids_Moy: null, rendement: null,
      freinte: null, stab_hauteur: null, stab_largeur: null,
    }

    const today = new Date()
    const dateStr = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`

    // For fini lines, ligne.IDColoris IS the ref_fini_colori id —
    // legacy verified: every sample row has IDColoris == IDref_fini_colori.
    const baseCols = [
      'IDref_fini_colori', 'IDcommande_sous_traitant', 'IDsous_traitant', 'DATE', 'lot',
      'laize_demandee', 'poids_demande', 'rendement_demande',
      'quantite_receptionnee', 'metrage_receptionne',
      'IDref_fini', 'IDColoris', 'IDligne_commande_sous_traitant', 'IDetatLot',
    ]
    const baseVals = [
      String(IDColoris),
      String(opts.commandeId),
      String(IDsous_traitant),
      opts.avantReception ? 'NULL' : `'${dateStr}'`,
      `'${esc(lot)}'`,
      String(n(ref.laizeHT_Moy)),
      String(n(ref.poids_Moy)),
      String(n(ref.rendement)),
      '0',
      '0',
      String(IDref_fini),
      String(IDColoris),
      String(opts.ligneId),
      '1',
    ]
    // Accented columns — skipped only on the Linux HFSQL bridge (HFSQL then
    // zero-filled them). L = largeur, H = hauteur, as the legacy writes them
    // (213 rows checked 2026-09-30; the old Windows branch had them crossed).
    if (canNameAccented()) {
      baseCols.push('stabL_demandée', 'stabH_demandée', 'freinte_demandée', 'approuvé_qualité')
      baseVals.push(
        String(n(ref.stab_largeur)),
        String(n(ref.stab_hauteur)),
        String(n(ref.freinte)),
        '0',
      )
    }
    await query(
      `INSERT INTO suivilot (${baseCols.join(', ')}) VALUES (${baseVals.join(', ')})`,
    )
    const created = await query<{ IDsuivilot: number }>(
      `SELECT IDsuivilot FROM suivilot
       WHERE IDligne_commande_sous_traitant = ${opts.ligneId} AND lot = '${esc(lot)}'`,
    )
    return Number(created[0]?.IDsuivilot) || null
  } catch (err) {
    console.error(`upsertSuivilot failed for ligne=${opts.ligneId} lot=${lot}:`, err)
    return null
  }
}

/** True when a suivilot row carries operator-entered contrôles data worth
 *  preserving (measurements, observations, archivage). Only ASCII columns are
 *  checked — the accented `*_demandée` spec columns are system-filled copies
 *  of ref_fini and carry no operator input. */
function suivilotHasControles(row: Record<string, unknown>): boolean {
  const numCols = ['laize_sst', 'poids_sst', 'rendement_sst', 'laize_tirelle', 'poids_tirelle', 'rendement_tirelle', 'laizeutile_sst', 'laizeutile_tirelle']
  if (numCols.some((c) => Number(row[c]) > 0)) return true
  // A stabilité is NULL when not measured, 0 is a measure (#1358).
  if (['stabH_sst', 'stabL_sst', 'stabH_tirelle', 'stabL_tirelle'].some((c) => valeurStab(row[c]) !== null)) return true
  const textCols = ['observations', 'emplacement_tirelle', 'fin_archivage']
  return textCols.some((c) => (row[c] ?? '').toString().replace(/\0/g, '').trim() !== '')
}

/** Re-key the suivilot tracking of (ligneId, oldLot) onto newLot after a
 *  reprise edit renamed a roll's lot (see the PATCH handler). Invoked once
 *  per patched roll, AFTER the stock_fini UPDATE:
 *   - rolls still left under oldLot → just ensure newLot is tracked (the
 *     old suivilot still legitimately describes the remaining rolls);
 *   - oldLot empty → migrate: rename the old suivilot to newLot when the
 *     new lot is untracked; when both rows exist keep whichever carries
 *     contrôles data (the loser is deleted only if it carries none, so
 *     operator input is never destroyed — worst case both rows survive
 *     and the état sync below still fixes the visible status). */
async function migrateSuivilotLot(opts: {
  commandeId: number
  ligneId: number
  oldLot: string
  newLot: string
}): Promise<void> {
  const { commandeId, ligneId, oldLot, newLot } = opts
  const [oldRows, newRows, remaining] = await Promise.all([
    oldLot
      ? query<Record<string, unknown>>(
          `SELECT * FROM suivilot
           WHERE IDligne_commande_sous_traitant = ${ligneId} AND lot = ${sqlText(oldLot)}`,
        )
      : Promise.resolve([] as Record<string, unknown>[]),
    query<Record<string, unknown>>(
      `SELECT * FROM suivilot
       WHERE IDligne_commande_sous_traitant = ${ligneId} AND lot = ${sqlText(newLot)}`,
    ),
    oldLot
      ? query<{ n: number }>(
          `SELECT COUNT(*) AS n FROM stock_fini
           WHERE IDref_commande_source = ${ligneId} AND lot = ${sqlText(oldLot)}`,
        )
      : Promise.resolve([{ n: 0 }]),
  ])
  const oldId = Number(oldRows[0]?.IDsuivilot) || 0
  const newId = Number(newRows[0]?.IDsuivilot) || 0
  const oldLotEmpty = Number(remaining[0]?.n) === 0

  if (!oldLotEmpty || oldId === 0) {
    // Old lot still live (or was never tracked): only ensure the new lot
    // is tracked so it surfaces in Qualité.
    if (newId === 0) await upsertSuivilot({ commandeId, ligneId, lot: newLot })
    return
  }

  // Old lot has no rolls left — its suivilot must not linger.
  if (newId === 0) {
    await query(`UPDATE suivilot SET lot = ${sqlText(newLot)} WHERE IDsuivilot = ${oldId}`)
    return
  }
  const oldHasData = suivilotHasControles(oldRows[0])
  const newHasData = suivilotHasControles(newRows[0])
  if (oldHasData && !newHasData) {
    // Typical batch tail: the new-lot row is a placeholder created by an
    // earlier roll of this same batch — keep the old row's contrôles.
    await query(`DELETE FROM suivilot WHERE IDsuivilot = ${newId}`)
    await query(`UPDATE suivilot SET lot = ${sqlText(newLot)} WHERE IDsuivilot = ${oldId}`)
  } else if (!oldHasData) {
    await query(`DELETE FROM suivilot WHERE IDsuivilot = ${oldId}`)
  } else {
    console.warn(
      `Suivilot migration ligne=${ligneId}: both '${oldLot}' (#${oldId}) and '${newLot}' (#${newId}) carry contrôles — keeping both.`,
    )
  }
}

/** Quality defect recorded against an écru roll. Stored in the legacy
 *  `defaut_qualite` table with a polymorphic link: when
 *  `Type_Reference = 2`, `reference` is a stringified `IDstock_ecru`.
 *  Multiple defects per piece are possible (each is its own row), so
 *  the per-roll payload carries an array. */
interface DefautQualite {
  IDdefaut_qualite: number
  description: string | null
  type_defaut: string | null
  taille_cm: number | null
}

interface StockEcruLite {
  IDstock_ecru: number
  numero: string | null
  lot: string | null
  poids: number | null
  metrage: number | null
  IDref_ecru: number
  IDcolori_ecru: number
  IDmagasin: number
  IDordre_fabrication: number
  date_saisie: string | null
  // Quality + free-text notes. `second_choix` is the legacy
  // 0-or-positive flag the textile industry uses to mark downgraded
  // rolls ("second choix"). Surfaced as a destructive badge in the
  // drawer; `observations` renders as the italic comment line.
  second_choix: number | null
  observations: string | null
  /** Structured defects from `defaut_qualite` (visiteur-logged). Empty
   *  array when the piece has none. Distinct from the free-text
   *  `observations` field — both can coexist on the same roll. */
  defects?: DefautQualite[]
  // Customer reservation: when the sous-traitant order was created from
  // a commande_client screen in the legacy ERP, the stock_ecru roll keeps
  // a back-pointer to the originating client line. We chase the chain
  // stock_ecru.IDligne_commande_client → ligne_commande_client.IDcommande_client
  // → commande_client.IDclient → client.nom so the UI can tag the roll
  // with the customer it's been earmarked for. Only set on linked rolls;
  // the `ecruAvailable` list omits these fields (they're not needed in the
  // picker UI, and including them would require resolving the chain for
  // every unaffected roll of the ref).
  IDligne_commande_client?: number
  client_nom?: string | null
  /** commande_client.numero of that client line — a client often has several
   *  orders open, the name alone sent people to the wrong one (LIVA #1258). */
  commande_numero?: number | null
  /** The client line is for another article/coloris than this dyer line (LIVA #1261). */
  reservation_hors_teinture?: boolean
  /** Yarns its TRM OF knitted off the reference's sheet (lib/hors-ref-trm.ts). */
  hors_ref?: FilHorsRef[]
}

interface StockFiniLite {
  IDstock_fini: number
  numero: string | null
  lot: string | null
  poids: number | null
  metrage: number | null
  IDref_fini: number
  IDColoris: number
  IDstock_ecru: number
  IDmagasin: number
  date_saisie: string | null
  /** Grouped roll (LIVA #1149): every écru piece merged into this roll, in
   *  order, with the matching numeros. Empty on a plain roll. */
  source_ecru_ids?: number[]
  source_numeros?: string[]
  /** Yarns off the écru reference's sheet, from its écru piece(s) (lib/hors-ref-trm.ts). */
  hors_ref?: FilHorsRef[]
  // Two distinct free-text fields on stock_fini: the visitor's note
  // (`observations`, captured when the roll is checked in) and the
  // ennoblisseur's note (`observation_sst`). They're surfaced as two
  // separate italic lines in the card so the source of each comment
  // stays clear. `second_choix` mirrors the écru behaviour.
  second_choix: number | null
  observations: string | null
  observation_sst: string | null
  /** The knitter's notes on the source écru piece(s) (lib/notes-tricoteur.ts, #1424). */
  observations_tricoteur?: string | null
  defauts_tricoteur?: string | null
  /** Workflow state from `etat_stock_fini`:
   *    1=En Contrôle, 2=En Reprise, 3=Validé, 4=Expédié, 5=Attente de décision.
   *  New receptions enter at 1; the legacy app advances it as the roll
   *  moves through inspection / shipping. */
  IDetat_stock_fini: number | null
  /** Resolved client name when this fini is reserved for a client order —
   *  derived from `stock_fini.IDligne_commande_client` walked through
   *  ligne_commande_client → commande_client → client. Inherited from
   *  the source écru's reservation at reception time. */
  client_nom?: string | null
  /** The roll's lot on Qualité › Suivi lots (0 = no sheet). */
  idsuivilot?: number
  /** commande_client.numero of that reservation (LIVA #1258). */
  commande_numero?: number | null
}

async function fetchPiecesPayload(ctx: LineContext, ligneId: number): Promise<{
  ecruLinked: StockEcruLite[]
  ecruAvailable: StockEcruLite[]
  finiReceived: StockFiniLite[]
  /** Current `ligne_commande_sous_traitant.prix` for this line. Surfaced
   *  so the link/unlink endpoints can return the freshly-recalculated
   *  price without forcing the frontend to refetch the whole commande
   *  detail. Read from the row after any in-flight recalc has persisted. */
  prix: number
  /** Whether grouped receptions (LIVA #1149) can be recorded on this server. */
  fusion_disponible: boolean
}> {
  // Linked écru rolls — those already affected to this line.
  const linkedRows = await query<StockEcruLite>(
    `SELECT IDstock_ecru, numero, lot, poids, metrage, IDref_ecru, IDcolori_ecru,
            IDmagasin, IDordre_fabrication, date_saisie, IDligne_commande_client,
            second_choix, observations
     FROM stock_ecru
     WHERE IDref_commande_affectation = ${ligneId}
     ORDER BY date_saisie DESC, IDstock_ecru DESC`,
  )
  const linkedFixed = await fixEncoding(linkedRows, 'stock_ecru', 'IDstock_ecru', ['numero', 'lot', 'observations'])

  // Pull fini rows up front so their IDligne_commande_client values
  // join the same client-name lookup pass used for écru (one chain walk
  // instead of two). Fini rolls inherit the écru's client reservation
  // on creation — that lcc id propagates into stock_fini and we surface
  // it as `client_nom` on the response so the Réception card can render
  // the same client badge.
  const finiRowsRaw = await query<StockFiniLite & { IDligne_commande_client?: number | null }>(
    `SELECT IDstock_fini, numero, lot, poids, metrage, IDref_fini, IDColoris,
            IDstock_ecru, IDmagasin, date_saisie, observations, observation_sst, second_choix,
            IDetat_stock_fini, IDligne_commande_client, ml_non_factures, ml_non_factures_motif,
            nb_defauts, bonification_ml
     FROM stock_fini
     WHERE IDref_commande_source = ${ligneId}
     ORDER BY date_saisie DESC, IDstock_fini DESC`,
  )
  const finiFixed = await fixEncoding(finiRowsRaw, 'stock_fini', 'IDstock_fini', ['numero', 'lot', 'observations', 'observation_sst'])

  // Available écru rolls — every roll of the ref_ecru that maps to this
  // fini line, currently unaffected AND physically present at the sous-
  // traitant's magasin (stock_ecru.IDmagasin = ctx.IDsous_traitant). The
  // legacy MPS workflow only links rolls the ennoblisseur actually holds;
  // showing Malterre-magasin rolls here would let an operator link rolls
  // that still need to be transferred. Coloris is intentionally not
  // filtered: the ennoblisseur dyes regardless of source coloris. Their
  // client reservation comes along: the « Affecter » picker greys a piece
  // reserved for another article (the route refuses it, #1261) instead of
  // letting the click fail.
  let available: StockEcruLite[] = []
  if (ctx.IDref_ecru > 0 && ctx.IDsous_traitant > 0) {
    const availRows = await query<StockEcruLite>(
      `SELECT IDstock_ecru, numero, lot, poids, metrage, IDref_ecru, IDcolori_ecru,
              IDmagasin, IDordre_fabrication, date_saisie, IDligne_commande_client,
              second_choix, observations
       FROM stock_ecru
       WHERE IDref_ecru = ${ctx.IDref_ecru}
         AND IDmagasin = ${ctx.IDsous_traitant}
         AND IDsociete = 1
         AND (IDligne_expedition_ETM = 0 OR IDligne_expedition_ETM IS NULL)
         AND (IDref_commande_affectation IS NULL OR IDref_commande_affectation = 0)
         AND (IDcommande_donation IS NULL OR IDcommande_donation = 0)
       ORDER BY date_saisie DESC, IDstock_ecru DESC`,
    )
    // In stock = Tombé Métier › Stock's rule (ETM_ECRU_IN_STOCK_WHERE in
    // stock-ecru.ts): ETM's piece, not shipped, not dyed (own fini or merged
    // component), not donated. Until 2026-11-04 a piece shipped to the client
    // straight from the dyer (IDmagasin stays the dyer's) was offered here:
    // 13 Kidur écrus at MATEL, shipped on orders 2603 / 3509 / 3533.
    const consommes = await consumedEcruIds(availRows.map((r) => Number(r.IDstock_ecru) || 0))
    available = await fixEncoding(availRows.filter((r) => !consommes.has(Number(r.IDstock_ecru) || 0)), 'stock_ecru', 'IDstock_ecru', ['numero', 'lot', 'observations'])
  }

  // Each roll's client reservation (client name + order numero), one lookup.
  const { clientByLcc, commandeNumByLcc } = await reservationsClient([
    ...linkedFixed.map((r) => Number(r.IDligne_commande_client) || 0),
    ...finiFixed.map((r) => Number((r as any).IDligne_commande_client) || 0),
    ...available.map((r) => Number((r as any).IDligne_commande_client) || 0),
  ])

  // Batch-fetch structured defects from `defaut_qualite` for every écru
  // roll we're about to return (linked + available). The link is
  // polymorphic — Type_Reference=2 with reference (string) =
  // IDstock_ecru. We group by IDstock_ecru and attach as `defects` so
  // the UI can render them in the red banner alongside `observations`.
  const allEcruIds = Array.from(new Set<number>([
    ...linkedFixed.map((r) => Number(r.IDstock_ecru) || 0),
    ...available.map((r) => Number(r.IDstock_ecru) || 0),
  ].filter((x) => x > 0)))
  const defectsByEcruId = new Map<number, DefautQualite[]>()
  if (allEcruIds.length > 0) {
    const inList = allEcruIds.map((id) => `'${id}'`).join(',')
    const defaultRows = await query<{
      IDdefaut_qualite: number
      reference: string | null
      description: string | null
      type_defaut: string | null
      taille_cm: number | null
    }>(
      `SELECT IDdefaut_qualite, reference, description, type_defaut, taille_cm
       FROM defaut_qualite
       WHERE Type_Reference = 2 AND reference IN (${inList})`,
    )
    const defaultsFixed = await fixEncoding(defaultRows, 'defaut_qualite', 'IDdefaut_qualite', ['description', 'type_defaut'])
    for (const d of defaultsFixed as any[]) {
      const refId = parseInt(String(d.reference ?? ''), 10)
      if (!(refId > 0)) continue
      const arr = defectsByEcruId.get(refId) ?? []
      arr.push({
        IDdefaut_qualite: Number(d.IDdefaut_qualite),
        description: d.description ?? null,
        type_defaut: d.type_defaut ?? null,
        taille_cm: Number(d.taille_cm) || 0,
      })
      defectsByEcruId.set(refId, arr)
    }
  }

  // A reservation for another article/coloris than this dyer line makes
  // (LIVA #1261) — the badge turns red so it gets released from here.
  const lccKeys = await loadClientLineKeys([...linkedFixed, ...available].map((r) => Number((r as any).IDligne_commande_client) || 0))
  const dye = { ref: ctx.IDref_fini, coloris: ctx.IDColoris }
  // TRM-knitted pieces whose OF fed a yarn off the écru reference's sheet
  // (lib/hors-ref-trm.ts) — the reception card shows it on écru and fini.
  const [horsRefEcru, horsRefFini, reprisesFini, suiviParLot, notesTricoteur] = await Promise.all([
    horsRefParEcru(allEcruIds),
    horsRefParFini(finiFixed.map((r) => Number(r.IDstock_fini) || 0)),
    // How many reprises each roll went through (lib/reprises.ts): « Repris ×N ».
    reprisesParRouleau(finiFixed.map((r) => Number(r.IDstock_fini) || 0)),
    // Each lot's sheet on Qualité › Suivi lots: the Réception tab links to it,
    // since the lot's gestures (reprise, validation) live there (LIVA #1384).
    suiviLotsDeLigne(ligneId),
    // What the knitter said about the écru each roll was dyed from (LIVA #1424).
    notesTricoteurParFini(finiFixed.map((r) => Number(r.IDstock_fini) || 0)),
  ])
  const linked = linkedFixed.map((r) => ({
    ...r,
    hors_ref: horsRefEcru.get(Number(r.IDstock_ecru) || 0) ?? [],
    client_nom: clientByLcc.get(Number(r.IDligne_commande_client) || 0) ?? null,
    commande_numero: commandeNumByLcc.get(Number(r.IDligne_commande_client) || 0) ?? null,
    reservation_hors_teinture: (() => {
      const key = lccKeys.get(Number(r.IDligne_commande_client) || 0)
      return !!key && !reservationFitsDyeLine(key, dye)
    })(),
    defects: defectsByEcruId.get(Number(r.IDstock_ecru) || 0) ?? [],
  }))
  available = available.map((r) => ({
    ...r,
    hors_ref: horsRefEcru.get(Number(r.IDstock_ecru) || 0) ?? [],
    client_nom: clientByLcc.get(Number((r as any).IDligne_commande_client) || 0) ?? null,
    commande_numero: commandeNumByLcc.get(Number((r as any).IDligne_commande_client) || 0) ?? null,
    reservation_hors_teinture: (() => {
      const key = lccKeys.get(Number((r as any).IDligne_commande_client) || 0)
      return !!key && !reservationFitsDyeLine(key, dye)
    })(),
    defects: defectsByEcruId.get(Number(r.IDstock_ecru) || 0) ?? [],
  }))

  // Grouped rolls (LIVA #1149): the components of a merged roll, with their
  // numeros, so the Réception card can list them and the Affectés tab can lock
  // every piece that went into a roll — not only the one IDstock_ecru names.
  const sourcesByFini = await loadFiniSources(finiFixed.map((r) => Number(r.IDstock_fini)))
  const componentNumero = new Map<number, string>()
  for (const r of linkedFixed) componentNumero.set(Number(r.IDstock_ecru), ((r.numero ?? '') as string).toString().trim())
  const missingComponentIds = Array.from(new Set(Array.from(sourcesByFini.values()).flat()))
    .filter((id) => !componentNumero.has(id))
  if (missingComponentIds.length > 0) {
    const rows = await query<{ IDstock_ecru: number; numero: string | null }>(
      `SELECT IDstock_ecru, numero FROM stock_ecru WHERE IDstock_ecru IN (${missingComponentIds.join(',')})`,
    )
    for (const r of await fixEncoding(rows, 'stock_ecru', 'IDstock_ecru', ['numero'])) {
      componentNumero.set(Number(r.IDstock_ecru), ((r.numero ?? '') as string).toString().trim())
    }
  }

  // Attach client_nom to each fini using the shared clientByLcc map
  // built above. The raw IDligne_commande_client comes from the stock_fini
  // SELECT (already fetched into finiFixed); it isn't part of the public
  // StockFiniLite shape so we read it as any.
  const fini = finiFixed.map((r) => {
    const lcc = Number((r as any).IDligne_commande_client) || 0
    const sources = sourcesByFini.get(Number(r.IDstock_fini)) ?? []
    return {
      ...r,
      client_nom: lcc > 0 ? (clientByLcc.get(lcc) ?? null) : null,
      commande_numero: lcc > 0 ? (commandeNumByLcc.get(lcc) ?? null) : null,
      source_ecru_ids: sources,
      source_numeros: sources.map((id) => componentNumero.get(id) ?? `#${id}`),
      hors_ref: horsRefFini.get(Number(r.IDstock_fini)) ?? [],
      ...(notesTricoteur.get(Number(r.IDstock_fini)) ?? { observations_tricoteur: null, defauts_tricoteur: null }),
      reprises: reprisesFini.get(Number(r.IDstock_fini))?.nombre ?? 0,
      idsuivilot: suiviParLot.get(((r.lot ?? '') as string).toString().trim()) ?? 0,
      nb_defauts: Number((r as any).nb_defauts) || 0,
      bonification_ml: Number((r as any).bonification_ml) || 0,
    }
  })

  // Read the line's current prix so the caller can patch the frontend
  // detail cache without a full refetch. We re-read here (rather than
  // passing it in) so the value reflects any recalc that ran between
  // the link/unlink mutation and this fetch.
  const prixRows = await query<{ prix: number | null }>(
    `SELECT prix FROM ligne_commande_sous_traitant WHERE IDligne_commande_sous_traitant = ${ligneId}`,
  )
  const prix = Number(prixRows[0]?.prix) || 0

  return {
    ecruLinked: linked as StockEcruLite[],
    ecruAvailable: available as StockEcruLite[],
    finiReceived: fini as StockFiniLite[],
    prix,
    // « Fusionner » needs the stock_fini_source table on this server; the
    // dialog hides the affordance when it is not there yet.
    fusion_disponible: await probeFiniSourceTable(),
  }
}

/** A line's lots on Qualité › Suivi lots: trimmed lot → its sheet's id (the
 *  oldest when a lot has two). Native read, one query. */
async function suiviLotsDeLigne(ligneId: number): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const rows = await mpsPg()<{ id: number; lot: string | null }[]>`
    SELECT idsuivilot AS id, trim(lot::text) AS lot FROM suivilot
    WHERE idligne_commande_sous_traitant = ${ligneId} ORDER BY idsuivilot`
  for (const r of rows) {
    const lot = (r.lot ?? '').trim()
    if (lot && !out.has(lot)) out.set(lot, Number(r.id))
  }
  return out
}

commandesSousTraitantRouter.get('/:commandeId/lignes/:ligneId/pieces', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.commandeId, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadEnnoblisseurLineContext(commandeId, ligneId)
    if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    res.json(await fetchPiecesPayload(ctx, ligneId))
  } catch (err) {
    console.error('Error fetching line pieces:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Tricoteur (type=1) drawer ──────────────────────────────────────────
//
// Read-only sibling to loadEnnoblisseurLineContext / fetchPiecesPayload.
// A tricoteur line's IDreference is the OUTPUT IDref_ecru — what the
// knitter is asked to produce (NOT the input yarn; the yarn composition
// lives in `composition_ecru`, keyed by IDref_ecru + IDcolori_ecru).
// Confirmed against legacy commande 8582 / ligne 8558: IDreference=146
// resolves to ref_ecru "029" in the WinDev app, while IDref_fil=146 (yarn
// "1/50 VISCOSE/LAINE 75/25") is a numeric-ID collision per CLAUDE.md.
//
// The drawer surfaces:
//   • Réception — stock_ecru rolls produced by the knitter, linked to the
//     line via IDref_commande_affectation (same projection as ennoblisseur's
//     "linked écru", so the existing roll card can be reused).
//   • Stock fil — every stock_fil roll of every IDref_fil that appears in
//     composition_ecru WHERE IDref_ecru = line.IDreference. This shows
//     the operator the on-hand yarn that could feed this écru's knitting
//     run, regardless of coloris variant / fournisseur / magasin.
//
// No batch reception, no link/unlink, no auto-pricing — those are deferred.

interface TricoteurLineContext {
  commandeId: number
  /** The line's IDreference column — it's an IDref_ecru (output écru). */
  IDref_ecru: number
  /** The line's IDColoris column — it's an IDcolori_ecru. Used to scope
   *  composition_ecru to the exact yarn variant the knitter must use to
   *  produce this écru in this specific colour (e.g. "ecru" vs a dyed
   *  variant of the same ref_ecru). */
  IDcolori_ecru: number
}

async function loadTricoteurLineContext(
  commandeId: number,
  ligneId: number,
): Promise<TricoteurLineContext | null> {
  const lineRows = await query<{
    IDcommande_sous_traitant: number
    IDreference: number | null
    IDColoris: number | null
    type_kind: number | null
  }>(
    `SELECT IDcommande_sous_traitant, IDreference, IDColoris, type AS type_kind
     FROM ligne_commande_sous_traitant
     WHERE IDligne_commande_sous_traitant = ${ligneId}`,
  )
  if (lineRows.length === 0) return null
  const line = lineRows[0] as any
  if (Number(line.IDcommande_sous_traitant) !== commandeId) return null
  if (Number(line.type_kind) !== 1) return null
  return {
    commandeId,
    IDref_ecru: Number(line.IDreference) || 0,
    IDcolori_ecru: Number(line.IDColoris) || 0,
  }
}

interface StockFilLite {
  IDstock_fil: number
  IDref_fil: number
  IDcolori_fil: number | null
  IDfournisseur: number | null
  IDMagasin: number | null
  IDref_fil_commande: number | null
  stock: number | null
  lot: string | null
  lot_frs: string | null
  emplacement: string | null
  date_entree: string | null
  /** Resolved display names (flat batch lookups, no JOIN+CONVERT — see
   *  CLAUDE.md HFSQL rules: JOIN + CONVERT() collapses result sets). */
  ref_fil_reference?: string | null
  colori_reference?: string | null
  fournisseur_nom?: string | null
  magasin_nom?: string | null
  /** Yarn kg of this lot the line still needs: what it has left to knit × the yarn's share
   *  ÷ (1 − freinte) (lib/engagement-tricotage.ts). 0 on a lot that does not feed the line. */
  besoin_kg?: number
  /** Sum of asso_fil_lignecmdsst.quantite for (this lot, this line) — kg
   *  of yarn currently affected from this lot to the line. 0 means not
   *  affected. Used by the Stock fil tab to render the "affecté X kg"
   *  chip and to gate the Affecter/Désaffecter button switch. */
  affecte_kg?: number
}

// ── Yarn affectation helpers (asso_fil_lignecmdsst) ──────────
//
// Per-lot yarn → sst-line junction. Schema (730 rows in prod):
//   IDasso_fil_ligneCmdSST (PK, camelCase per legacy)
//   IDstock_fil            (the yarn lot consumed)
//   IDligne_commande_sous_traitant
//   quantite               (kg of this lot affected to this line)
//
// stock_fil.stock is NOT decremented by affectation (verified: legacy
// affectations can sum >> physical stock; physical decrement happens
// elsewhere, probably at reception time in the WinDev app). Treat asso
// rows as PLAN/RESERVATION, not physical movement.

interface CompositionPair {
  IDref_fil: number
  IDcolori_fil: number
  pourcentage: number  // 0..100 (legacy stores as 94 for 94%)
}

/** Yarn composition pairs for a given (IDref_ecru, IDcolori_ecru). Used
 *  both by the Stock fil tab filter AND by the affectation planner. */
async function loadCompositionPairs(
  IDref_ecru: number,
  IDcolori_ecru: number,
): Promise<CompositionPair[]> {
  // No coloris → no composition. Reading every row of the ref instead gave
  // the union of all its coloris (écru AND grey yarns on an écru/écru
  // order, plus the colourless recipe no lot matches) — LIVA #1215.
  if (!(IDref_ecru > 0) || !(IDcolori_ecru > 0)) return []
  const rows = await query<{ IDref_fil: number; IDcolori_fil: number; pourcentage: number | null }>(
    `SELECT DISTINCT IDref_fil, IDcolori_fil, pourcentage FROM composition_ecru
     WHERE IDref_ecru = ${IDref_ecru} AND IDcolori_ecru = ${IDcolori_ecru} AND IDref_fil > 0`,
  )
  return rows
    .map((r) => ({
      IDref_fil: Number(r.IDref_fil) || 0,
      IDcolori_fil: Number(r.IDcolori_fil) || 0,
      pourcentage: Number(r.pourcentage) || 0,
    }))
    .filter((p) => p.IDref_fil > 0 && p.pourcentage > 0)
}

interface AffectationRow {
  IDasso_fil_ligneCmdSST: number
  IDstock_fil: number
  IDligne_commande_sous_traitant: number
  quantite: number
}

async function loadAffectationsForLine(ligneId: number): Promise<AffectationRow[]> {
  const rows = await query<AffectationRow>(
    `SELECT IDasso_fil_ligneCmdSST, IDstock_fil, IDligne_commande_sous_traitant, quantite
     FROM asso_fil_lignecmdsst WHERE IDligne_commande_sous_traitant = ${ligneId}`,
  )
  return rows.map((r) => ({
    IDasso_fil_ligneCmdSST: Number(r.IDasso_fil_ligneCmdSST) || 0,
    IDstock_fil: Number(r.IDstock_fil) || 0,
    IDligne_commande_sous_traitant: Number(r.IDligne_commande_sous_traitant) || 0,
    quantite: Number(r.quantite) || 0,
  }))
}

interface StockLotMini {
  IDstock_fil: number
  IDref_fil: number
  IDcolori_fil: number
  stock: number
  lot: string
  date_entree: string
}

async function loadStockLotsByIds(ids: number[]): Promise<StockLotMini[]> {
  if (ids.length === 0) return []
  const rows = await query<{
    IDstock_fil: number
    IDref_fil: number
    IDcolori_fil: number
    stock: number | null
    lot: string | null
    date_entree: string | null
  }>(
    `SELECT IDstock_fil, IDref_fil, IDcolori_fil, stock, lot, date_entree
     FROM stock_fil WHERE IDstock_fil IN (${ids.join(',')})`,
  )
  const fixed = await fixEncoding(rows, 'stock_fil', 'IDstock_fil', ['lot'])
  return (fixed as any[]).map((r) => ({
    IDstock_fil: Number(r.IDstock_fil) || 0,
    IDref_fil: Number(r.IDref_fil) || 0,
    IDcolori_fil: Number(r.IDcolori_fil) || 0,
    stock: Number(r.stock) || 0,
    lot: (r.lot ?? '').toString(),
    date_entree: (r.date_entree ?? '').toString(),
  }))
}

interface AffectationPlanEntry {
  IDstock_fil: number
  quantite: number
}

interface AffectationPlanResult {
  ok: boolean
  errors: string[]
  /** target line qty in kg — input as-is for `standard`, computed for `finir`. */
  targetQtyKg: number
  plan: AffectationPlanEntry[]
  /** Only set for `finir` mode — the lot whose stock is consumed entirely. */
  limitingLot?: { IDstock_fil: number; lot: string }
}

/** Distribute the target line quantity (in kg of écru) across the selected
 *  yarn lots, respecting composition_ecru percentages. Pure function over
 *  pre-fetched lot data; no DB access. FIFO by date_entree within a bucket. */
function computeAffectationPlan(args: {
  targetQtyKg: number
  selectedLots: StockLotMini[]
  pairs: CompositionPair[]
  /** the écru's freinte de tricotage (0..1): the yarn covers écru ÷ (1 − freinte) */
  freinte?: number
}): AffectationPlanResult {
  const errors: string[] = []
  const { targetQtyKg, selectedLots, pairs } = args

  if (!(targetQtyKg > 0)) errors.push("La quantité de la ligne doit être supérieure à 0.")
  if (pairs.length === 0) errors.push("Aucune composition n'est définie pour cet écru. Vérifiez `composition_ecru`.")
  if (selectedLots.length === 0) errors.push("Sélectionnez au moins un lot.")

  // Group lots by (IDref_fil, IDcolori_fil) bucket.
  const bucketKey = (rf: number, cf: number) => `${rf}:${cf}`
  const lotsByBucket = new Map<string, StockLotMini[]>()
  for (const lot of selectedLots) {
    const k = bucketKey(lot.IDref_fil, lot.IDcolori_fil)
    const arr = lotsByBucket.get(k) ?? []
    arr.push(lot)
    lotsByBucket.set(k, arr)
  }
  // Sort each bucket FIFO (oldest first).
  for (const arr of lotsByBucket.values()) {
    arr.sort((a, b) => (a.date_entree || '').localeCompare(b.date_entree || ''))
  }

  // Every required composition pair must have at least one selected lot.
  const plan: AffectationPlanEntry[] = []
  for (const pair of pairs) {
    const k = bucketKey(pair.IDref_fil, pair.IDcolori_fil)
    const bucket = lotsByBucket.get(k) ?? []
    if (bucket.length === 0) {
      errors.push(`Lot manquant pour la composition (ref_fil=${pair.IDref_fil}, coloris=${pair.IDcolori_fil}, ${pair.pourcentage}%).`)
      continue
    }
    let needed = filPourEcru(targetQtyKg * (pair.pourcentage / 100), args.freinte ?? 0)
    for (const lot of bucket) {
      if (needed <= 0) break
      const take = Math.min(needed, lot.stock)
      if (take > 0) {
        plan.push({ IDstock_fil: lot.IDstock_fil, quantite: take })
        needed -= take
      }
    }
    if (needed > 0.01) {
      errors.push(`Stock insuffisant pour la composition (ref_fil=${pair.IDref_fil}, coloris=${pair.IDcolori_fil}) — manque ${needed.toFixed(2)} kg.`)
    }
  }

  // Reject lots in user selection that don't match any pair (defensive
  // — the UI should never let the user select these, but enforce here).
  const validKeys = new Set(pairs.map((p) => bucketKey(p.IDref_fil, p.IDcolori_fil)))
  for (const lot of selectedLots) {
    if (!validKeys.has(bucketKey(lot.IDref_fil, lot.IDcolori_fil))) {
      errors.push(`Le lot ${lot.lot || lot.IDstock_fil} ne correspond pas à la composition de l'écru.`)
    }
  }

  return { ok: errors.length === 0, errors, targetQtyKg, plan }
}

/** "Finir le lot X" — compute the max producible écru qty using the most
 *  limiting selected bucket entirely. */
function computeFinirLotPlan(args: {
  selectedLots: StockLotMini[]
  pairs: CompositionPair[]
  freinte?: number
}): AffectationPlanResult {
  const errors: string[] = []
  const { selectedLots, pairs } = args

  if (pairs.length === 0) errors.push("Aucune composition n'est définie pour cet écru.")
  if (selectedLots.length === 0) errors.push("Sélectionnez au moins un lot.")

  const bucketKey = (rf: number, cf: number) => `${rf}:${cf}`
  const lotsByBucket = new Map<string, StockLotMini[]>()
  for (const lot of selectedLots) {
    const k = bucketKey(lot.IDref_fil, lot.IDcolori_fil)
    const arr = lotsByBucket.get(k) ?? []
    arr.push(lot)
    lotsByBucket.set(k, arr)
  }
  for (const arr of lotsByBucket.values()) {
    arr.sort((a, b) => (a.date_entree || '').localeCompare(b.date_entree || ''))
  }

  // For each composition pair, the producible écru = bucket total / pourcentage.
  let limitingBucketKey = ''
  let limitingProducible = Infinity
  for (const pair of pairs) {
    const k = bucketKey(pair.IDref_fil, pair.IDcolori_fil)
    const bucket = lotsByBucket.get(k) ?? []
    if (bucket.length === 0) {
      errors.push(`Lot manquant pour la composition (ref_fil=${pair.IDref_fil}, coloris=${pair.IDcolori_fil}, ${pair.pourcentage}%).`)
      continue
    }
    const bucketStock = bucket.reduce((s, l) => s + l.stock, 0)
    const producible = ecruPourFil(bucketStock / (pair.pourcentage / 100), args.freinte ?? 0)
    if (producible < limitingProducible) {
      limitingProducible = producible
      limitingBucketKey = k
    }
  }

  if (!isFinite(limitingProducible) || limitingProducible <= 0) {
    if (errors.length === 0) errors.push("Stock insuffisant dans les lots sélectionnés.")
    return { ok: false, errors, targetQtyKg: 0, plan: [] }
  }

  if (errors.length > 0) {
    return { ok: false, errors, targetQtyKg: 0, plan: [] }
  }

  const targetQtyKg = limitingProducible
  // Pick the limiting lot label = first (oldest) lot in the limiting bucket.
  const limitingBucket = lotsByBucket.get(limitingBucketKey) ?? []
  const limitingLotPick = limitingBucket[0]
  const limitingLot = limitingLotPick
    ? { IDstock_fil: limitingLotPick.IDstock_fil, lot: limitingLotPick.lot }
    : undefined

  // Re-run the standard plan with the computed targetQtyKg.
  const std = computeAffectationPlan({ targetQtyKg, selectedLots, pairs, freinte: args.freinte })
  return { ...std, limitingLot }
}

interface CompositionPairLite {
  IDref_fil: number
  IDcolori_fil: number
  pourcentage: number
  /** Display labels — joined client-side as "<ref> · <coloris>" for the
   *  coverage hint banner ("Sélectionnez un lot de <pair>"). */
  ref_fil_reference: string | null
  colori_reference: string | null
}

/** A knitting line read whole for the drawer's « Réservations » tab: the client lines holding a
 *  share of it, what each already received, what goes to stock (lib/engagement-tricotage.ts). */
interface LectureTricotagePayload {
  quantite: number
  tricote: number
  reste: number
  chez_tricoteur: number
  a_venir: number
  sur_promesse: number
  parts: { lcc: number; client_nom: string | null; commande_numero: number | null; article: string | null; delai: string | null; reserve: number; recu: number; reste: number; toute: boolean; fil: { nom: string; kg: number }[] }[]
  autres: { lcc: number; client_nom: string | null; commande_numero: number | null; article: string | null; don: boolean; recu: number }[]
  stock: { recu: number; a_venir: number }
}

async function lecturePourTiroir(ligneId: number): Promise<{ lecture: LectureTricotagePayload | null; besoinParLot: Map<number, number> }> {
  const l = await lectureTricotage(ligneId)
  if (!l) return { lecture: null, besoinParLot: new Map() }
  const lccs = [...l.parts.map((p) => p.lcc), ...l.autres.map((a) => a.lcc)].filter((x) => x > 0)
  // commandes-client.ts imports this file: its label helper is loaded when the route runs, not when
  // the module is evaluated.
  const { articlesDesLignesClient } = await import('./commandes-client.js')
  const [{ clientByLcc, commandeNumByLcc }, articles, filTenu] = await Promise.all([
    reservationsClient(lccs),
    articlesDesLignesClient(lccs),
    // The yarn each client line holds in the order: what its share is made of (LIVA #1398: how much
    // yarn leaves for which client is read on the order, not worked out).
    mpsPg()<{ lcc: number; ref: number; col: number; kg: number }[]>`
      SELECT idligne_commande_client AS lcc, idref_fil AS ref, idcolori_fil AS col, SUM(quantite)::float8 AS kg
        FROM reservation_fil
       WHERE idligne_commande_sous_traitant = ${ligneId} AND liberee_le IS NULL
       GROUP BY idligne_commande_client, idref_fil, idcolori_fil
       ORDER BY idref_fil, idcolori_fil`,
  ])
  const nomsFil = await nomsFils(filTenu.map((f) => ({ refFil: Number(f.ref), coloriFil: Number(f.col), pourcentage: 0 })))
  const filDe = (lcc: number) => filTenu.filter((f) => Number(f.lcc) === lcc).map((f) => ({
    nom: nomsFil.get(`${Number(f.ref)}:${Number(f.col)}`) ?? `fil ${f.ref}`, kg: Math.round((Number(f.kg) || 0) * 100) / 100,
  }))
  const qui = (lcc: number) => ({
    client_nom: clientByLcc.get(lcc) ?? null,
    commande_numero: commandeNumByLcc.get(lcc) ?? null,
    article: articles.get(lcc) ?? null,
  })
  return {
    besoinParLot: l.engagement,
    lecture: {
      quantite: l.ligne.quantite,
      tricote: l.ligne.tricote,
      reste: l.ligne.reste,
      chez_tricoteur: l.chezTricoteur,
      a_venir: l.aVenir,
      sur_promesse: l.surPromesse,
      parts: l.parts.map((p) => ({ lcc: p.lcc, ...qui(p.lcc), delai: /^\d{8}$/.test(p.delai) ? p.delai : null, reserve: p.reserve, recu: p.recu, reste: p.reste, toute: p.toute, fil: filDe(p.lcc) })),
      autres: l.autres.map((a) => ({ lcc: a.lcc, ...qui(a.lcc), don: a.don, recu: a.recu })),
      stock: { recu: l.stock.recu, a_venir: l.stock.aVenir },
    },
  }
}

/** The knitting line drawer's payload + its reception facts: whether the knitter brings its yarn,
 *  and where a roll lands (LIVA #1411). Every route answering the drawer returns this. */
async function payloadTiroirTricoteur(ctx: TricoteurLineContext, ligneId: number) {
  return { ...(await fetchPiecesFilPayload(ctx, ligneId)), reception: await receptionTricoteur(ctx.commandeId, ligneId) }
}

async function fetchPiecesFilPayload(ctx: TricoteurLineContext, ligneId: number): Promise<{
  ecruProduced: StockEcruLite[]
  stockFil: StockFilLite[]
  /** Current line qty (kg) — surfaced so the Stock fil tab buttons can show
   *  "Affecter (1234 kg)" without a separate detail fetch. */
  targetQtyKg: number
  /** Current asso_fil_lignecmdsst rows for this line. Frontend uses this
   *  to compute per-row `affecte_kg` chips and to decide whether to show
   *  Affecter/Finir vs Désaffecter. */
  affectations: AffectationRow[]
  /** Required composition pairs (IDref_fil + IDcolori_fil + pourcentage)
   *  for this line's IDref_ecru + IDcolori_ecru. The frontend uses these
   *  to enforce coverage on the Stock fil tab: Affecter / Finir le lot
   *  only enable when the user has selected at least one lot per pair. */
  compositionPairs: CompositionPairLite[]
  /** Who the line knits for and what it still has to knit (lib/engagement-tricotage.ts). */
  lecture: LectureTricotagePayload | null
  /** The line has no coloris, so no composition to cover (LIVA #1215) —
   *  the drawer asks for one instead of offering yarn. */
  coloris_manquant: boolean
}> {
  // Écru rolls produced by the knitter for this tricoteur line. Tricoteur
  // production uses `IDref_commande_source` (the line that *caused* the
  // production), NOT `IDref_commande_affectation` (which is the
  // ennoblisseur-side affectation pointer set when an écru is later
  // assigned to a dyer). Verified against legacy commande 8544 (24 rolls,
  // all with IDref_commande_source = 8520, IDref_commande_affectation = 0).
  // The TRM-side back-pointer `IDLigne_Commande_TRM` is also set on the
  // same rows; we don't query through it because the source pointer is
  // already keyed on the ETM sst line.
  const ecruRows = await query<StockEcruLite>(
    `SELECT IDstock_ecru, numero, lot, poids, metrage, IDref_ecru, IDcolori_ecru,
            IDmagasin, IDordre_fabrication, date_saisie, IDligne_commande_client,
            second_choix, observations
     FROM stock_ecru
     WHERE IDref_commande_source = ${ligneId}
     ORDER BY date_saisie DESC, IDstock_ecru DESC`,
  )
  const ecruFixed = await fixEncoding(ecruRows, 'stock_ecru', 'IDstock_ecru', ['numero', 'lot', 'observations'])

  // Defects (polymorphic): Type_Reference=2, reference (varchar) = IDstock_ecru.
  const ecruIds = Array.from(new Set(ecruFixed.map((r) => Number(r.IDstock_ecru) || 0).filter((x) => x > 0)))
  const defectsByEcruId = new Map<number, DefautQualite[]>()
  if (ecruIds.length > 0) {
    const inList = ecruIds.map((id) => `'${id}'`).join(',')
    const defectRows = await query<{
      IDdefaut_qualite: number
      reference: string | null
      description: string | null
      type_defaut: string | null
      taille_cm: number | null
    }>(
      `SELECT IDdefaut_qualite, reference, description, type_defaut, taille_cm
       FROM defaut_qualite
       WHERE Type_Reference = 2 AND reference IN (${inList})`,
    )
    const defectsFixed = await fixEncoding(defectRows, 'defaut_qualite', 'IDdefaut_qualite', ['description', 'type_defaut'])
    for (const d of defectsFixed as any[]) {
      const refId = parseInt(String(d.reference ?? ''), 10)
      if (!(refId > 0)) continue
      const arr = defectsByEcruId.get(refId) ?? []
      arr.push({
        IDdefaut_qualite: Number(d.IDdefaut_qualite),
        description: d.description ?? null,
        type_defaut: d.type_defaut ?? null,
        taille_cm: Number(d.taille_cm) || 0,
      })
      defectsByEcruId.set(refId, arr)
    }
  }

  // Who each knitted roll is reserved to: the drawer's Client column, as on the dyer side.
  const { clientByLcc, commandeNumByLcc } = await reservationsClient(
    (ecruFixed as StockEcruLite[]).map((r) => Number(r.IDligne_commande_client) || 0))
  const ecruProduced: StockEcruLite[] = (ecruFixed as StockEcruLite[]).map((r) => ({
    ...r,
    client_nom: clientByLcc.get(Number(r.IDligne_commande_client) || 0) ?? null,
    commande_numero: commandeNumByLcc.get(Number(r.IDligne_commande_client) || 0) ?? null,
    defects: defectsByEcruId.get(Number(r.IDstock_ecru) || 0) ?? [],
  }))

  // Stock fil — yarn rolls actually usable to produce this écru in its
  // line-specific coloris. Legacy WinDev app filter (verified against
  // commande 8582 line 8558):
  //
  //   1. composition_ecru WHERE IDref_ecru = line AND IDcolori_ecru =
  //      line.IDColoris  →  set of (IDref_fil, IDcolori_fil) pairs.
  //   2. stock_fil matching ANY of those pairs AND stock > 0 (depleted
  //      lots are hidden — "active stock" view).
  //
  // Coloris pair filter matters: ref_ecru 146 (ref "029") has yarn variants
  // for "ecru" (IDcolori_ecru=1094 → IDref_fil=5/IDcolori_fil=317) AND
  // dyed variants (different IDcolori_fil values). Without the pair
  // filter, dyeing a "marron" écru would surface "ecru" yarn rolls and
  // vice-versa.
  //
  // Plain SELECT (no JOIN+CONVERT — bridge collapses results, see
  // CLAUDE.md). Accented columns (terminé / controlé) omitted: read-only
  // view, Linux bridge rejects them.
  let stockFil: StockFilLite[] = []
  // Composition pairs (with percentages) — used for the stock_fil filter
  // AND surfaced in the response payload so the frontend can enforce
  // coverage on the Stock fil tab. Hoisted out of the `if` block so the
  // labeling step at the end of the function can see it.
  let pairs: CompositionPair[] = []
  if (ctx.IDref_ecru > 0) {
    pairs = await loadCompositionPairs(ctx.IDref_ecru, ctx.IDcolori_ecru)
    if (pairs.length === 0) {
      const lineQtyRow = await query<{ quantite: number | null }>(
        `SELECT quantite FROM ligne_commande_sous_traitant WHERE IDligne_commande_sous_traitant = ${ligneId}`,
      )
      return {
        ecruProduced,
        stockFil: [],
        targetQtyKg: Number(lineQtyRow[0]?.quantite) || 0,
        affectations: await loadAffectationsForLine(ligneId),
        compositionPairs: [],
        lecture: (await lecturePourTiroir(ligneId)).lecture,
        coloris_manquant: !(ctx.IDcolori_ecru > 0),
      }
    }

    // Build a SQL OR clause for the pair list. Each (IDref_fil,
    // IDcolori_fil) is a separate "ref AND colori" predicate joined by
    // OR; we also AND stock > 0 to hide depleted lots (legacy default).
    const pairClause = pairs
      .map((p) => `(sf.IDref_fil = ${p.IDref_fil} AND sf.IDcolori_fil = ${p.IDcolori_fil})`)
      .join(' OR ')

    const stockRows = await query<StockFilLite>(
      `SELECT sf.IDstock_fil, sf.IDref_fil, sf.IDcolori_fil, sf.IDfournisseur, sf.IDMagasin,
              sf.IDref_fil_commande, sf.stock, sf.lot, sf.lot_frs, sf.emplacement, sf.date_entree
       FROM stock_fil sf
       WHERE (${pairClause}) AND sf.stock > 0 AND ${filEtmSql('sf')}
       ORDER BY sf.date_entree DESC, sf.IDstock_fil DESC`,
    )
    const stockFixed = await fixEncoding(stockRows, 'stock_fil', 'IDstock_fil', ['lot', 'lot_frs', 'emplacement'])

    // Flat batched lookups for the display name columns.
    const refFilIds = Array.from(new Set(stockFixed.map((r) => Number((r as any).IDref_fil) || 0).filter((x) => x > 0)))
    const coloriIds = Array.from(new Set(stockFixed.map((r) => Number((r as any).IDcolori_fil) || 0).filter((x) => x > 0)))
    const fournisseurIds = Array.from(new Set(stockFixed.map((r) => Number((r as any).IDfournisseur) || 0).filter((x) => x > 0)))
    const magasinIds = Array.from(new Set(stockFixed.map((r) => Number((r as any).IDMagasin) || 0).filter((x) => x > 0)))

    const refFilNameById = new Map<number, string>()
    if (refFilIds.length > 0) {
      const r = await query<{ IDref_fil: number; reference: string | null }>(
        `SELECT IDref_fil, reference FROM ref_fil WHERE IDref_fil IN (${refFilIds.join(',')})`,
      )
      for (const row of r) refFilNameById.set(Number(row.IDref_fil), (row.reference ?? '').toString().trim())
    }

    const coloriNameById = new Map<number, string>()
    if (coloriIds.length > 0) {
      const r = await query<{ IDcolori_fil: number; reference: string | null }>(
        `SELECT IDcolori_fil, reference FROM colori_fil WHERE IDcolori_fil IN (${coloriIds.join(',')})`,
      )
      const fixedC = await fixEncoding(r, 'colori_fil', 'IDcolori_fil', ['reference'])
      for (const row of fixedC as any[]) coloriNameById.set(Number(row.IDcolori_fil), (row.reference ?? '').toString().trim())
    }

    const fournisseurNameById = new Map<number, string>()
    if (fournisseurIds.length > 0) {
      const r = await query<{ IDfournisseur: number; nom: string | null }>(
        `SELECT IDfournisseur, nom FROM fournisseur WHERE IDfournisseur IN (${fournisseurIds.join(',')})`,
      )
      const fixedF = await fixEncoding(r, 'fournisseur', 'IDfournisseur', ['nom'])
      for (const row of fixedF as any[]) fournisseurNameById.set(Number(row.IDfournisseur), (row.nom ?? '').toString().trim())
    }

    const magasinNameById = new Map<number, string>()
    if (magasinIds.length > 0) {
      // stock_fil.IDMagasin → sous_traitant.IDsous_traitant (legacy convention).
      const r = await query<{ IDsous_traitant: number; nom: string | null }>(
        `SELECT IDsous_traitant, nom FROM sous_traitant WHERE IDsous_traitant IN (${magasinIds.join(',')})`,
      )
      const fixedM = await fixEncoding(r, 'sous_traitant', 'IDsous_traitant', ['nom'])
      for (const row of fixedM as any[]) magasinNameById.set(Number(row.IDsous_traitant), (row.nom ?? '').toString().trim())
    }

    stockFil = (stockFixed as StockFilLite[]).map((r) => ({
      ...r,
      ref_fil_reference: refFilNameById.get(Number(r.IDref_fil) || 0) ?? null,
      colori_reference: coloriNameById.get(Number(r.IDcolori_fil) || 0) ?? null,
      fournisseur_nom: fournisseurNameById.get(Number(r.IDfournisseur) || 0) ?? null,
      magasin_nom: magasinNameById.get(Number(r.IDMagasin) || 0) ?? null,
    }))
  }

  // Affectations + target qty — surfaced so the Stock fil tab buttons can
  // render labels and the lot rows can show their "affecté X kg" chip in
  // a single round-trip.
  const affectations = await loadAffectationsForLine(ligneId)
  const lineRow = await query<{ quantite: number | null }>(
    `SELECT quantite FROM ligne_commande_sous_traitant WHERE IDligne_commande_sous_traitant = ${ligneId}`,
  )
  const targetQtyKg = Number(lineRow[0]?.quantite) || 0

  // Annotate each stockFil row with affecte_kg = sum of asso quantite for
  // this (line, lot) pair. Tiny map lookup per row.
  const affecteByLot = new Map<number, number>()
  for (const a of affectations) {
    affecteByLot.set(a.IDstock_fil, (affecteByLot.get(a.IDstock_fil) ?? 0) + a.quantite)
  }
  const { lecture, besoinParLot } = await lecturePourTiroir(ligneId)
  const stockFilWithAffecte = stockFil.map((r) => ({
    ...r,
    affecte_kg: affecteByLot.get(r.IDstock_fil) ?? 0,
    besoin_kg: besoinParLot.get(Number(r.IDstock_fil)) ?? 0,
  }))

  // Resolve composition-pair labels. Independent lookup (the pair's yarn
  // might have no stock_fil rows, so we can't reuse the stock_fil-side
  // name maps). Pairs are 1–3 entries → cheap.
  let compositionPairs: CompositionPairLite[] = []
  if (pairs.length > 0) {
    const pairRefFilIds = Array.from(new Set(pairs.map((p) => p.IDref_fil).filter((x) => x > 0)))
    const pairColoriIds = Array.from(new Set(pairs.map((p) => p.IDcolori_fil).filter((x) => x > 0)))
    const refFilLabels = new Map<number, string>()
    if (pairRefFilIds.length > 0) {
      const r = await query<{ IDref_fil: number; reference: string | null }>(
        `SELECT IDref_fil, reference FROM ref_fil WHERE IDref_fil IN (${pairRefFilIds.join(',')})`,
      )
      for (const row of r) refFilLabels.set(Number(row.IDref_fil), (row.reference ?? '').toString().trim())
    }
    const coloriLabels = new Map<number, string>()
    if (pairColoriIds.length > 0) {
      const r = await query<{ IDcolori_fil: number; reference: string | null }>(
        `SELECT IDcolori_fil, reference FROM colori_fil WHERE IDcolori_fil IN (${pairColoriIds.join(',')})`,
      )
      const fixed = await fixEncoding(r, 'colori_fil', 'IDcolori_fil', ['reference'])
      for (const row of fixed as any[]) coloriLabels.set(Number(row.IDcolori_fil), (row.reference ?? '').toString().trim())
    }
    compositionPairs = pairs.map((p) => ({
      IDref_fil: p.IDref_fil,
      IDcolori_fil: p.IDcolori_fil,
      pourcentage: p.pourcentage,
      ref_fil_reference: refFilLabels.get(p.IDref_fil) ?? null,
      colori_reference: coloriLabels.get(p.IDcolori_fil) ?? null,
    }))
  }

  return {
    ecruProduced,
    stockFil: stockFilWithAffecte,
    targetQtyKg,
    affectations,
    compositionPairs,
    lecture,
    coloris_manquant: false,
  }
}

// Who a knitting line knits for, alone: the « Réservations » window of Clients › Commandes (the
// drawer's own tab reads it inside pieces-fil).
commandesSousTraitantRouter.get(
  '/:commandeId/lignes/:ligneId/reservations',
  async (req: Request, res: Response) => {
    try {
      const commandeId = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
      const ctx = await loadTricoteurLineContext(commandeId, ligneId)
      if (!ctx) { res.status(404).json({ error: 'Line not found, not a tricoteur line, or does not belong to commande' }); return }
      res.json({ lecture: (await lecturePourTiroir(ligneId)).lecture })
    } catch (err) {
      console.error('Error reading knitting line reservations:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

commandesSousTraitantRouter.get(
  '/:commandeId/lignes/:ligneId/pieces-fil',
  async (req: Request, res: Response) => {
    try {
      const commandeId = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
      const ctx = await loadTricoteurLineContext(commandeId, ligneId)
      if (!ctx) { res.status(404).json({ error: 'Line not found, not a tricoteur line, or does not belong to commande' }); return }
      // reception: whether the knitter brings its yarn, and where a roll lands (LIVA #1411)
      res.json(await payloadTiroirTricoteur(ctx, ligneId))
    } catch (err) {
      console.error('Error fetching tricoteur line pieces:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

// ── Yarn affectation endpoints ───────────────────────────
//
// All-tricoteur (any IDtype_sst=1) — NOT TRM-only. The cross-company
// mirror logic is the only TRM-specific bit; yarn-to-line affectation is
// a generic tricoteur feature.

const affecterBody = z.object({
  stockFilIds: z.array(z.number().int().positive()).min(1),
  mode: z.enum(['standard', 'finir']),
})

commandesSousTraitantRouter.post(
  '/:commandeId/lignes/:ligneId/affecter',
  async (req: Request, res: Response) => {
    try {
      const commandeId = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }

      const ctx = await loadTricoteurLineContext(commandeId, ligneId)
      if (!ctx) { res.status(404).json({ error: 'Line not found or not a tricoteur line' }); return }
      if (refuseIfTerminee(res, await loadCommandeSoldee(commandeId))) return

      const parsed = affecterBody.safeParse(req.body)
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
        return
      }
      const { stockFilIds, mode } = parsed.data
      if (refuseIfNoColoris(res, ctx.IDcolori_ecru)) return

      // Refuse if affectations already exist — caller must DELETE
      // /affectations first to avoid silent overlap with old data.
      const existing = await loadAffectationsForLine(ligneId)
      // Rolls already received with the knitter's own yarn (LIVA #1411): our yarn has no place here.
      if (existing.length === 0) {
        const recus = await query<{ n: number }>(
          `SELECT COUNT(*) AS n FROM stock_ecru WHERE IDref_commande_source = ${ligneId}`,
        )
        if ((Number(recus[0]?.n) || 0) > 0 && !(await isTricotageMalterreSst(commandeId))) {
          res.status(409).json({
            error: 'fil_du_tricoteur',
            message: 'Des rouleaux ont déjà été reçus avec le fil du tricoteur : notre fil ne peut plus être affecté à cette ligne.',
          })
          return
        }
      }
      if (existing.length > 0) {
        res.status(409).json({
          error: 'affectations_exist',
          message: 'Des affectations existent déjà pour cette ligne. Cliquez sur Désaffecter avant de relancer le calcul.',
        })
        return
      }

      // Load composition + selected lots + current line qty.
      const pairs = await loadCompositionPairs(ctx.IDref_ecru, ctx.IDcolori_ecru)
      const freinte = (await freinteTricotage(ctx.IDref_ecru)).taux
      const selectedLots = await loadStockLotsByIds(stockFilIds)
      const lineQtyRow = await query<{ quantite: number | null }>(
        `SELECT quantite FROM ligne_commande_sous_traitant WHERE IDligne_commande_sous_traitant = ${ligneId}`,
      )
      const currentQty = Number(lineQtyRow[0]?.quantite) || 0

      const planResult = mode === 'finir'
        ? computeFinirLotPlan({ selectedLots, pairs, freinte })
        : computeAffectationPlan({ targetQtyKg: currentQty, selectedLots, pairs, freinte })

      if (!planResult.ok) {
        res.status(400).json({ error: 'plan_invalid', messages: planResult.errors })
        return
      }

      // For 'finir' mode, also update the line's quantite to the
      // computed target. We go through the existing PUT path conceptually
      // (a direct UPDATE here, then bridge sync to TRM cc if applicable).
      if (mode === 'finir' && Math.abs(planResult.targetQtyKg - currentQty) > 0.001) {
        // Re-run PrixDeRevientTRM with the new quantity — one-off costs
        // amortize over more or fewer kg → different €/kg. Keep both
        // ledgers (sst + TRM mirror) aligned.
        const newPrix = await trmLinePrix(ctx.IDref_ecru, planResult.targetQtyKg)
        await query(
          `UPDATE ligne_commande_sous_traitant
           SET quantite = ${n(planResult.targetQtyKg)}, prix = ${n(newPrix)}
           WHERE IDligne_commande_sous_traitant = ${ligneId}`,
        )
        // TRM mirror line sync — only if this is a Tricotage Malterre sst.
        if (await isTricotageMalterreSst(commandeId)) {
          const ccLineId = await getTrmMirrorLine(ligneId)
          if (ccLineId != null) {
            await query(
              `UPDATE ligne_commande_client
               SET quantite = ${n(planResult.targetQtyKg)}, prix = ${n(newPrix)}
               WHERE IDligne_commande_client = ${ccLineId}`,
            )
          }
        }
      }

      // INSERT one asso row per plan entry.
      for (const entry of planResult.plan) {
        await query(
          `INSERT INTO asso_fil_lignecmdsst (IDstock_fil, IDligne_commande_sous_traitant, quantite)
           VALUES (${entry.IDstock_fil}, ${ligneId}, ${n(entry.quantite)})`,
        )
      }
      // The line now knits OUR yarn: a share that was typed on it (it had no lot yet) becomes yarn
      // it holds for the client line (lib/parts-tricotage.ts).
      await convertirPartsEnFil([ligneId], true)

      res.json({
        ok: true,
        mode,
        targetQtyKg: planResult.targetQtyKg,
        limitingLot: planResult.limitingLot,
        payload: await payloadTiroirTricoteur(ctx, ligneId),
      })
    } catch (err) {
      console.error('Error affecting yarn lots:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

commandesSousTraitantRouter.delete(
  '/:commandeId/lignes/:ligneId/affectations',
  async (req: Request, res: Response) => {
    try {
      const commandeId = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }

      const ctx = await loadTricoteurLineContext(commandeId, ligneId)
      if (!ctx) { res.status(404).json({ error: 'Line not found or not a tricoteur line' }); return }
      if (refuseIfTerminee(res, await loadCommandeSoldee(commandeId))) return

      // Refuse if production has started — `stock_ecru` rolls already
      // reference this line. Désaffecter would leave orphan production.
      const rolls = await query<{ n: number | null }>(
        `SELECT COUNT(*) AS n FROM stock_ecru WHERE IDref_commande_source = ${ligneId}`,
      )
      if ((Number(rolls[0]?.n) || 0) > 0) {
        res.status(409).json({
          error: 'production_started',
          message: 'Impossible de désaffecter : des rouleaux ont déjà été produits pour cette ligne.',
        })
        return
      }

      // The yarn the order held for client lines goes back to its lots, still reserved to them.
      await rendreFilDesLignes([ligneId])

      res.json({ ok: true, payload: await payloadTiroirTricoteur(ctx, ligneId) })
    } catch (err) {
      console.error('Error clearing affectations:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

// ── Reception: create a stock_ecru roll ──────────────────

const rollBody = z.object({
  numero: z.string().min(1).max(40),
  lot: z.string().max(40).optional(),
  poids: z.number().positive(),
  observations: z.string().optional(),
  second_choix: z.number().int().min(0).max(1).optional(),
  /** where the knitter delivered the roll: 0 = Malterre, else a dyer (LIVA #1411) */
  IDmagasin: z.number().int().min(0).optional(),
})

commandesSousTraitantRouter.post(
  '/:commandeId/lignes/:ligneId/pieces-fil/rolls',
  async (req: Request, res: Response) => {
    try {
      const commandeId = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }

      const ctx = await loadTricoteurLineContext(commandeId, ligneId)
      if (!ctx) { res.status(404).json({ error: 'Line not found or not a tricoteur line' }); return }
      if (refuseIfTerminee(res, await loadCommandeSoldee(commandeId))) return

      const parsed = rollBody.safeParse(req.body)
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
        return
      }
      const d = parsed.data

      // For Tricotage Malterre commandes only, also stamp IDLigne_Commande_TRM
      // with the mirror cc line so the TRM side sees this roll in its ledger.
      let IDLigne_Commande_TRM = 0
      const trm = await isTricotageMalterreSst(commandeId)
      if (trm) {
        IDLigne_Commande_TRM = (await getTrmMirrorLine(ligneId)) ?? 0
      }
      // The roll is where the knitter delivered it (LIVA #1411): Malterre or a dyer, never another
      // place. TRM's rolls keep the factory.
      let IDmagasin = 0
      if (!trm && (d.IDmagasin ?? 0) > 0) {
        const lieux = await lieuxReception()
        if (!lieux.some((l) => l.id === d.IDmagasin)) {
          res.status(400).json({ error: 'lieu_invalide', message: 'Lieu de réception inconnu.' })
          return
        }
        IDmagasin = d.IDmagasin as number
      }

      // A piece number is received once per knitting line (LIVA #1421, Chamatex 9144: 6844143
      // created twice in one reception, the twin stayed free stock). Same rule as the dyer's
      // rolls (`piece_deja_recue` in the fini reception).
      const numero = d.numero.trim()
      const deja = await query<{ IDstock_ecru: number }>(
        `SELECT IDstock_ecru FROM stock_ecru
         WHERE IDref_commande_source = ${ligneId} AND numero = '${esc(numero)}'`,
      )
      if (deja.length > 0) {
        res.status(409).json({
          error: 'piece_deja_recue',
          message: `La pièce ${numero} est déjà réceptionnée sur cette ligne. Vérifiez le numéro sur le bordereau.`,
          IDstock_ecru: Number(deja[0].IDstock_ecru),
        })
        return
      }

      const today = new Date()
      const todayStr = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`

      // Insert. IDsociete=1 because ownership transfers to ETM as the
      // yarn-to-écru transformation completes (legacy convention,
      // confirmed on sst 8544's 24 rolls). IDordre_fabrication=0 because
      // ETM doesn't model OFs yet — the legacy TRM workflow fills it
      // when production starts; leaving 0 is harmless here.
      await query(
        `INSERT INTO stock_ecru
         (numero, lot, poids, metrage, IDref_ecru, IDcolori_ecru,
          IDmagasin, IDordre_fabrication, IDref_commande_source,
          IDLigne_Commande_TRM, IDsociete, second_choix, observations, date_saisie)
         VALUES (${sqlText(numero)}, ${sqlText(d.lot)}, ${n(d.poids)}, 0,
                 ${ctx.IDref_ecru}, ${ctx.IDcolori_ecru},
                 ${IDmagasin}, 0, ${ligneId},
                 ${IDLigne_Commande_TRM}, 1, ${d.second_choix ?? 0},
                 ${sqlText(d.observations)}, '${todayStr}')`,
      )
      // The roll is ETM's as soon as it is received: it goes to the client line(s) that reserved
      // on this knitting order (LIVA #1350, lib/repartition-tricotage.ts).
      await reserverPiecesTricotees([ligneId])

      res.status(201).json({ ok: true, payload: await payloadTiroirTricoteur(ctx, ligneId) })
    } catch (err) {
      console.error('Error creating tricoteur roll:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

// Breakdown of the current prix calculation for a line. Returns the
// algorithm's full trace (base + treatments + multipliers) with
// human-readable names resolved server-side, so the LineCard tooltip can
// render an explanatory popover. Called on-demand when the user hovers
// the Info icon next to "Prix unit.".
commandesSousTraitantRouter.get(
  '/:commandeId/lignes/:ligneId/prix-breakdown',
  async (req: Request, res: Response) => {
    try {
      const commandeId = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }

      // Resolve line + commande context.
      const lineRows = await query<any>(
        `SELECT IDcommande_sous_traitant, IDreference, IDColoris, type AS type_kind
         FROM ligne_commande_sous_traitant
         WHERE IDligne_commande_sous_traitant = ${ligneId}`,
      )
      if (lineRows.length === 0) { res.status(404).json({ error: 'Line not found' }); return }
      const line = lineRows[0]
      if (Number(line.IDcommande_sous_traitant) !== commandeId) { res.status(404).json({ error: 'Line does not belong to commande' }); return }
      if (Number(line.type_kind) !== 2) { res.json({ enabled: false, reason: 'not-ennoblisseur' }); return }

      const cmdRows = await query<{ IDsous_traitant: number }>(
        `SELECT IDsous_traitant FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${commandeId}`,
      )
      const IDsous_traitant = Number(cmdRows[0]?.IDsous_traitant) || 0
      if (!(await hasTariffData(IDsous_traitant))) {
        res.json({ enabled: false, reason: 'no-tariff-data' })
        return
      }

      const poidsRows = await query<{ total: number | null }>(
        `SELECT SUM(poids) AS total FROM stock_ecru WHERE IDref_commande_affectation = ${ligneId}`,
      )
      const xPoids = Number(poidsRows[0]?.total) || 0

      const bd: PrixBreakdown | null = await calcTarifSSTBreakdown({
        xPoids,
        IDsous_traitant,
        IDref_fini: Number(line.IDreference) || 0,
        IDref_fini_colori: Number(line.IDColoris) || 0,
      })
      if (!bd) { res.json({ enabled: false, reason: 'no-weight' }); return }

      // Resolve human-readable names for the IDs in the breakdown.
      // Must select IDsous_traitant: fixEncoding uses it as idField; omitting it
      // makes the CONVERT run `WHERE IDsous_traitant = NaN` → bridge respawn storm.
      const stRows = await query<{ IDsous_traitant: number; nom: string | null }>(
        `SELECT IDsous_traitant, nom FROM sous_traitant WHERE IDsous_traitant = ${IDsous_traitant}`,
      )
      const sstFixed = await fixEncoding(stRows, 'sous_traitant', 'IDsous_traitant', ['nom'])
      const sst_nom = ((sstFixed[0] as any)?.nom ?? '').trim()

      let teinture_nom: string | null = null
      if (bd.IDteinture > 0) {
        const teintRows = await query<{ designation_interne: string | null; designation_externe: string | null }>(
          `SELECT IDteinture, designation_interne, designation_externe FROM teinture WHERE IDteinture = ${bd.IDteinture}`,
        )
        const fixedT = await fixEncoding(teintRows, 'teinture', 'IDteinture', ['designation_interne', 'designation_externe'])
        const t = fixedT[0] as any
        teinture_nom = (t?.designation_externe || t?.designation_interne || '').trim() || null
      }

      // Collect all treatment ids we need names for (combination-covered
      // + remaining-priced + unpriced).
      const trtIds = new Set<number>()
      if (bd.base?.kind === 'combination') for (const t of bd.base.covered) trtIds.add(t)
      for (const t of bd.treatments) trtIds.add(t.IDtraitement)
      for (const t of bd.unpriced_treatments) trtIds.add(t)
      const trtNames = new Map<number, string>()
      if (trtIds.size > 0) {
        const trtRows = await query<{ IDtraitement: number; designation: string | null }>(
          `SELECT IDtraitement, designation FROM traitement WHERE IDtraitement IN (${Array.from(trtIds).join(',')})`,
        )
        const fixedTrt = await fixEncoding(trtRows, 'traitement', 'IDtraitement', ['designation'])
        for (const r of fixedTrt as any[]) trtNames.set(Number(r.IDtraitement), (r.designation ?? '').trim())
      }

      res.json({
        enabled: true,
        sst_nom,
        teinture_nom,
        traitement_names: Object.fromEntries(trtNames),
        breakdown: bd,
      })
    } catch (err) {
      console.error('Error computing prix breakdown:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

commandesSousTraitantRouter.put(
  '/:commandeId/lignes/:ligneId/pieces/ecru/:stockEcruId',
  async (req: Request, res: Response) => {
    try {
      const commandeId = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      const stockEcruId = parseInt(req.params.stockEcruId, 10)
      if (isNaN(commandeId) || isNaN(ligneId) || isNaN(stockEcruId)) {
        res.status(400).json({ error: 'Invalid ID' }); return
      }
      const ctx = await loadEnnoblisseurLineContext(commandeId, ligneId)
      if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
      if (refuseIfTerminee(res, await loadCommandeSoldee(commandeId))) return

      // Verify the écru row's IDref_ecru matches the ref_fini.IDref_ecru
      // resolved for this line, and that the roll is unassigned.
      const ecruRows = await query<{
        IDstock_ecru: number
        IDref_ecru: number
        IDref_commande_affectation: number | null
      }>(
        `SELECT IDstock_ecru, IDref_ecru, IDref_commande_affectation
         FROM stock_ecru
         WHERE IDstock_ecru = ${stockEcruId}`,
      )
      if (ecruRows.length === 0) { res.status(404).json({ error: 'Stock ecru not found' }); return }
      const s = ecruRows[0] as any
      if (Number(s.IDref_ecru) !== ctx.IDref_ecru) {
        res.status(400).json({ error: 'Stock ecru ref does not match the line\'s fini ref mapping' })
        return
      }
      const current = Number(s.IDref_commande_affectation) || 0
      if (current !== 0 && current !== ligneId) {
        res.status(409).json({ error: 'Stock ecru is already linked to another line' })
        return
      }
      // A piece promised to a client line of another article/coloris would
      // be dyed into something that client did not order (LIVA #1261).
      const misfits = await findReservationMisfits([stockEcruId], { ref: ctx.IDref_fini, coloris: ctx.IDColoris })
      if (misfits.length > 0) {
        res.status(409).json({ error: RESERVATION_MISFIT_ERROR, message: misfitMessage(misfits, 'Affectation refusée') })
        return
      }

      await query(
        `UPDATE stock_ecru SET IDref_commande_affectation = ${ligneId} WHERE IDstock_ecru = ${stockEcruId}`,
      )
      // Auto-recompute the line's prix from the new total écru weight.
      // Must run AFTER the link UPDATE so the SUM sees the new roll, and
      // BEFORE fetchPiecesPayload so the payload's `prix` reflects the
      // freshly-computed value. See pricing-sst.ts for the algorithm.
      await recalcLignePrix(ligneId)
      res.json(await fetchPiecesPayload(ctx, ligneId))
    } catch (err) {
      console.error('Error linking ecru to line:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

commandesSousTraitantRouter.delete(
  '/:commandeId/lignes/:ligneId/pieces/ecru/:stockEcruId',
  async (req: Request, res: Response) => {
    try {
      const commandeId = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      const stockEcruId = parseInt(req.params.stockEcruId, 10)
      if (isNaN(commandeId) || isNaN(ligneId) || isNaN(stockEcruId)) {
        res.status(400).json({ error: 'Invalid ID' }); return
      }
      const ctx = await loadEnnoblisseurLineContext(commandeId, ligneId)
      if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
      if (refuseIfTerminee(res, await loadCommandeSoldee(commandeId))) return

      await query(
        `UPDATE stock_ecru SET IDref_commande_affectation = 0
         WHERE IDstock_ecru = ${stockEcruId} AND IDref_commande_affectation = ${ligneId}`,
      )
      // Recompute prix now that the écru weight total has dropped.
      await recalcLignePrix(ligneId)
      res.json(await fetchPiecesPayload(ctx, ligneId))
    } catch (err) {
      console.error('Error unlinking ecru from line:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

// No « release the client reservation » route here any more (2026-11-04,
// decision Vincent): a reservation is managed on the client order. The route
// existed for #1261's misfits (a reservation the client order could not see);
// none is left in prod and every writer refuses new ones (lib/reservation-teinture.ts).

const finiBody = z.object({
  numero: z.string().min(1).max(20),
  lot: z.string().optional(),
  poids: z.number().optional(),
  metrage: z.number().optional(),
  IDstock_ecru: z.number().int().nonnegative().optional(),
  /** Grouped roll (LIVA #1149): every écru piece the dyer joined into this
   *  one roll, `IDstock_ecru` (the first) included. Two or more ids. */
  IDstock_ecru_sources: z.array(z.number().int().positive()).min(2).max(10).optional(),
  IDref_fini: z.number().int().positive(),
  IDColoris: z.number().int().nonnegative().optional(),
  IDmagasin: z.number().int().nonnegative().optional(),
  observations: z.string().optional(),
  observation_sst: z.string().optional(),
  /** « Ml non facturés » typed at reception (lib/ml-non-factures.ts): the
   *  métrage stays the dyer's figure, this part is not billed. Needs
   *  edit_ml_non_factures when > 0. */
  ml_non_factures: z.number().nonnegative().optional(),
  ml_non_factures_motif: z.string().max(500).optional(),
  /** Défauts + bonification (LIVA #1449, lib/bonification.ts): typed by a
   *  person, both or neither. Neither = read from `observation_sst`. */
  nb_defauts: z.number().int().nonnegative().optional(),
  bonification_ml: z.number().nonnegative().optional(),
  /** Reprise « Couper » (2026-10-06): this new roll is a piece cut off the
   *  stock_fini row given here — its numero is the next free `<base>-N`, the
   *  stock rule of lib/roll-cut.ts (#1135), computed HERE so two pieces never
   *  share a number; the body's `numero` is only the dialog's preview. */
  numero_coupe_de: z.number().int().positive().optional(),
})

/** A réception refused: the status and the body the route answers with. */
export class RefusReception extends Error {
  constructor(public status: number, public corps: Record<string, unknown>) {
    super(String(corps.message ?? corps.error ?? 'réception refusée'))
  }
}

export type PieceFini = z.infer<typeof finiBody>

/** Receive ONE dyed roll on an ennoblisseur line: the checks (lot, piece
 *  received once, écru affected to the line, grouped roll) and the writes
 *  (stock_fini « En contrôle », its sources, Ml non facturés, the lot in
 *  suivilot and its Journal). The route below and Tricobot's BL
 *  (lib/agents/flux-ennoblisseur/reception-bl.ts) both go through it, so a
 *  roll is received by one rule whoever validates it. Throws RefusReception. */
async function recevoirPieceFini(
  commandeId: number,
  ligneId: number,
  ctx: LineContext,
  d: PieceFini,
  par: { id: number; nom: string } | null,
  peutMlNf: () => Promise<boolean>,
): Promise<void> {
  if (d.lot !== undefined) d.lot = normaliserLot(d.lot)
  const refusLot = refusLotSuffixe(d.lot)
  if (refusLot) { throw new RefusReception(400, { error: 'lot_suffixe_reprise', message: refusLot }) }

  // Reprise « Couper »: the piece takes the next free suffix of the cut
  // roll's base (`3571/1-2` cut → `3571/1-3`), never the preview's guess.
  if (d.numero_coupe_de) {
    const src = await query<{ numero: string | null; IDref_commande_source: number | null }>(
      `SELECT numero, IDref_commande_source FROM stock_fini WHERE IDstock_fini = ${d.numero_coupe_de}`,
    )
    if (src.length === 0 || (Number(src[0].IDref_commande_source) || 0) !== ligneId) {
      throw new RefusReception(400, { error: 'numero_coupe_de must be a roll of this line' })
    }
    const base = cutBase((src[0].numero ?? '').trim() || `#${d.numero_coupe_de}`)
    const siblings = await query<{ numero: string | null }>(
      `SELECT numero FROM stock_fini WHERE numero LIKE ${sqlText(`${base}-%`)}`,
    )
    d.numero = childNumero(base, nextCutIndex(base, siblings.map((r) => r.numero ?? '')))
  }

  // Défauts + bonification (LIVA #1449): the typed figures, or the dyer's
  // observation read by the charter. Checked before the roll is created.
  const bonif = bonificationReception(d, d.observation_sst, d.metrage ?? 0)
  if (!bonif.ok) { throw new RefusReception(400, { error: 'bonification_saisie', message: `${d.numero} : ${bonif.message}` }) }

  // « Ml non facturés »: checked BEFORE the roll is created, so a refusal
  // leaves nothing half-written.
  const mlNf = d.ml_non_factures ?? 0
  if (mlNf > 0) {
    if (!par) throw new RefusReception(401, { error: 'not authenticated' })
    if (!(await peutMlNf())) throw new RefusReception(403, { error: 'permission denied: edit_ml_non_factures' })
    const v = validerSaisie(mlNf, d.ml_non_factures_motif, d.metrage ?? 0)
    if (!v.ok) { throw new RefusReception(400, { error: 'ml_non_factures_saisie', message: `${d.numero} : ${v.message}` }) }
  }

  // stock_fini.IDColoris is the produced fini's coloris (a ref_fini_colori).
  // The authoritative source is the LINE's IDColoris (the ennoblisseur was
  // ordered to dye into that coloris) — NOT the source écru's IDcolori_ecru,
  // which lives in a different id space (colori_ecru). The old code inherited
  // IDcolori_ecru here, producing rows whose IDColoris resolved to a bogus
  // cross-referenced ref_fini_colori (wrong coloris in Stock Finis + the
  // Soumission Lot picker). A body-supplied IDColoris (>0) still wins as an
  // explicit override; otherwise default to the line's coloris.
  const inheritedIDColoris = (d.IDColoris && d.IDColoris > 0) ? d.IDColoris : ctx.IDColoris
  // Inherit the source écru's client reservation. When the écru was
  // affected with `IDligne_commande_client > 0` (e.g. reserved for
  // "BONNE NOUVELLE"), the dyed roll keeps the same reservation so
  // the client tag flows downstream into the Réception tab.
  let inheritedLcc = 0
  if (d.IDstock_ecru && d.IDstock_ecru > 0) {
    const verify = await query<{
      IDref_commande_affectation: number | null
      IDligne_commande_client: number | null
    }>(
      `SELECT IDref_commande_affectation, IDligne_commande_client
       FROM stock_ecru WHERE IDstock_ecru = ${d.IDstock_ecru}`,
    )
    if (verify.length === 0) {
      throw new RefusReception(400, { error: 'Source ecru not found' })
    }
    const aff = Number((verify[0] as any).IDref_commande_affectation) || 0
    if (aff !== ligneId) {
      throw new RefusReception(400, { error: 'Source ecru is not affected to this line' })
    }
    inheritedLcc = Number((verify[0] as any).IDligne_commande_client) || 0
  }

  // Grouped roll: every component must be affected to this line and not
  // already consumed into a fini (its own or as a component of another
  // grouped roll). The first component is the roll's IDstock_ecru.
  const sources = d.IDstock_ecru_sources ?? []
  if (sources.length > 0) {
    if (!(await probeFiniSourceTable())) {
      throw new RefusReception(503, { error: 'fusion_indisponible', message: new FiniSourceUnavailableError().message })
    }
    if (!(d.IDstock_ecru && d.IDstock_ecru > 0) || sources[0] !== d.IDstock_ecru) {
      throw new RefusReception(400, { error: 'IDstock_ecru_sources must start with IDstock_ecru' })
    }
    if (new Set(sources).size !== sources.length) {
      throw new RefusReception(400, { error: 'IDstock_ecru_sources holds a duplicate' })
    }
    const compRows = await query<{ IDstock_ecru: number; IDref_commande_affectation: number | null }>(
      `SELECT IDstock_ecru, IDref_commande_affectation FROM stock_ecru WHERE IDstock_ecru IN (${sources.join(',')})`,
    )
    const affById = new Map(compRows.map((r) => [Number(r.IDstock_ecru), Number(r.IDref_commande_affectation) || 0]))
    const notAffected = sources.filter((id) => affById.get(id) !== ligneId)
    if (notAffected.length > 0) {
      throw new RefusReception(400, { error: 'Every component must be affected to this line', ids: notAffected })
    }
    const consumed = await consumedEcruIds(sources)
    if (consumed.size > 0) {
      throw new RefusReception(409, {
        error: 'ecru_deja_recu',
        message: 'Une des pièces à fusionner a déjà été réceptionnée.',
        ids: Array.from(consumed),
      })
    }
  }

  // A piece number is received once per line (2026-10-06, lot MA109269:
  // « 3550/2 », back on 21/09 and en reprise, was received a second time on
  // 01/10 in place of 3550/16 — stock and invoice check counted it twice).
  // A piece back from reprise is re-received by updating its roll (PATCH
  // below), never by a new one; a split at the dyer gets « -1 » / « -2 ».
  const deja = await query<{ IDstock_fini: number; IDetat_stock_fini: number | null; date_saisie: string | null }>(
    `SELECT IDstock_fini, IDetat_stock_fini, DATE_SAISIE AS date_saisie FROM stock_fini
     WHERE IDref_commande_source = ${ligneId} AND numero = '${esc(d.numero.trim())}'`,
  )
  if (deja.length > 0) {
    const enReprise = Number(deja[0].IDetat_stock_fini) === 2
    throw new RefusReception(409, {
      error: 'piece_deja_recue',
      message: `La pièce ${d.numero.trim()} est déjà réceptionnée sur cette ligne${enReprise ? ' (en reprise) : sélectionnez ce rouleau dans l’onglet Réception et « Réceptionner la reprise »' : ''}. Vérifiez le numéro sur le bordereau.`,
      IDstock_fini: Number(deja[0].IDstock_fini),
    })
  }

  const today = new Date()
  const yyyy = String(today.getFullYear())
  const mm = String(today.getMonth() + 1).padStart(2, '0')
  const dd = String(today.getDate()).padStart(2, '0')
  const dateSaisie = `${yyyy}${mm}${dd}`

  // Resolve the parent commande's sous-traitant. New receptions are
  // stored in the magasin keyed on that sst id (matches legacy: 86%
  // of legacy stock_fini rows have IDmagasin = IDsous_traitant; the
  // mismatched ones are mostly the IDmagasin=0 rows previously
  // inserted by ETM before this fix). Body-supplied IDmagasin
  // (non-zero) still wins so a user can override later.
  const cmdInfo = await query<{ IDsous_traitant: number | null }>(
    `SELECT IDsous_traitant FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${commandeId}`,
  )
  const sstId = Number(cmdInfo[0]?.IDsous_traitant) || 0
  const idMagasin = (d.IDmagasin && d.IDmagasin > 0) ? d.IDmagasin : sstId

  // IDetat_stock_fini = 1 → "En Contrôle" (per etat_stock_fini
  // label table). New receptions need inspection before being
  // validated/shipped, so they enter at state 1.
  const beforeRows = sources.length > 0 || mlNf > 0
    ? await query<{ m: number | null }>(`SELECT MAX(IDstock_fini) AS m FROM stock_fini`)
    : []
  await query(
    `INSERT INTO stock_fini
     (numero, lot, poids, metrage, IDref_fini, IDColoris, IDstock_ecru,
      IDmagasin, IDref_commande_source, observations, observation_sst, date_saisie,
      second_choix, destockage, don, IDProprietaire, IDcommande_donation, IDligne_commande_client, IDligne_expedition,
      IDetat_stock_fini, nb_defauts, bonification_ml)
     VALUES (${sqlText(d.numero)}, ${sqlText(d.lot)}, ${n(d.poids)}, ${n(d.metrage)},
             ${d.IDref_fini}, ${inheritedIDColoris}, ${d.IDstock_ecru ?? 0},
             ${idMagasin}, ${ligneId}, ${sqlText(d.observations)}, ${sqlText(d.observation_sst)}, '${dateSaisie}',
             0, 0, 0, 0, 0, ${inheritedLcc}, 0, 1, ${bonif.nbDefauts}, ${bonif.bonificationMl})`,
  )
  if (sources.length > 0 || mlNf > 0) {
    // Find the row just inserted (no RETURNING on HFSQL): the newest row of
    // this line above the pre-insert MAX.
    const before = Number(beforeRows[0]?.m) || 0
    const newRows = await query<{ IDstock_fini: number }>(
      `SELECT TOP 1 IDstock_fini FROM stock_fini
       WHERE IDstock_fini > ${before} AND IDref_commande_source = ${ligneId} AND IDstock_ecru = ${d.IDstock_ecru ?? 0}
       ORDER BY IDstock_fini DESC`,
    )
    const newId = Number(newRows[0]?.IDstock_fini) || 0
    if (newId > 0) {
      if (sources.length > 0) await insertFiniSources(newId, sources)
      // Written through the journaled path, like any later change.
      if (mlNf > 0) {
        await ecrireMlNonFactures(
          newId,
          { ml: mlNf, motif: d.ml_non_factures_motif },
          { idutilisateur: par!.id, nom: par!.nom },
          'reception',
        )
      }
    } else console.error(`[fini-reception] new stock_fini row not found after insert (ligne ${ligneId}, numero ${d.numero})`)
  }

  // Track the lot in suivilot if it isn't already. Idempotent per
  // (ligne, lot) — only the first reception of a given lot creates
  // the row. Totals stay at 0 (a downstream workflow populates
  // quantite_receptionnee / metrage_receptionne), matching legacy.
  const idsuivilot = await upsertSuivilot({ commandeId, ligneId, lot: d.lot ?? '' })
  // The lot's Journal: one line per roll, shown as one « BL enregistré » per click.
  if (idsuivilot) {
    await noterLot({
      idsuivilot, evenement: 'reception', detail: d.numero ? String(d.numero) : null,
      par,
    })
  }

}

/** Receive several dyed rolls on a line, in order (a BL validated from
 *  Tricobot's proposal). Stops at the first refusal: what was received before
 *  it stays. Returns the number of rolls received. */
export async function recevoirPiecesFini(
  commandeId: number,
  ligneId: number,
  pieces: readonly PieceFini[],
  par: { id: number; nom: string } | null,
): Promise<number> {
  const ctx = await loadEnnoblisseurLineContext(commandeId, ligneId)
  if (!ctx) throw new RefusReception(404, { error: 'Line not found or does not belong to commande', message: 'Ligne de commande introuvable.' })
  if ((await loadCommandeSoldee(commandeId)) === 1) {
    throw new RefusReception(409, { error: 'commande_terminee', message: 'Commande terminée — réouvrir la commande pour modifier les lignes.' })
  }
  let recues = 0
  for (const p of pieces) {
    const parsed = finiBody.safeParse(p)
    if (!parsed.success) throw new RefusReception(400, { error: 'Validation failed', message: `Pièce ${p.numero} : valeurs invalides.` })
    // Ml non facturés are a person's gesture: never part of a BL.
    await recevoirPieceFini(commandeId, ligneId, ctx, parsed.data, par, async () => false)
    recues++
  }
  return recues
}

commandesSousTraitantRouter.post(
  '/:commandeId/lignes/:ligneId/pieces/fini',
  async (req: Request, res: Response) => {
    try {
      const commandeId = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }

      const ctx = await loadEnnoblisseurLineContext(commandeId, ligneId)
      if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
      if (refuseIfTerminee(res, await loadCommandeSoldee(commandeId))) return

      const parsed = finiBody.safeParse(req.body)
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
        return
      }
      const par = req.userId !== undefined ? { id: req.userId, nom: await nomUtilisateur(req.userId) } : null
      try {
        await recevoirPieceFini(commandeId, ligneId, ctx, parsed.data, par,
          () => userHasPermission(req.userId!, isEffectiveAdmin(req), 'edit_ml_non_factures'))
      } catch (e) {
        if (e instanceof RefusReception) { res.status(e.status).json(e.corps); return }
        throw e
      }

      res.status(201).json(await fetchPiecesPayload(ctx, ligneId))
    } catch (err) {
      console.error('Error creating stock_fini reception:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

commandesSousTraitantRouter.delete(
  '/:commandeId/lignes/:ligneId/pieces/fini/:stockFiniId',
  async (req: Request, res: Response) => {
    try {
      const commandeId = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      const stockFiniId = parseInt(req.params.stockFiniId, 10)
      if (isNaN(commandeId) || isNaN(ligneId) || isNaN(stockFiniId)) {
        res.status(400).json({ error: 'Invalid ID' }); return
      }
      const ctx = await loadEnnoblisseurLineContext(commandeId, ligneId)
      if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
      if (refuseIfTerminee(res, await loadCommandeSoldee(commandeId))) return

      // Refuse if the row already has downstream usage we'd be erasing silently.
      const verify = await query<{
        IDref_commande_source: number | null
        IDligne_expedition: number | null
        IDligne_commande_client: number | null
        destockage: number | null
        numero: string | null
        lot: string | null
      }>(
        `SELECT IDref_commande_source, IDligne_expedition, IDligne_commande_client, destockage, numero, lot
         FROM stock_fini
         WHERE IDstock_fini = ${stockFiniId}`,
      )
      if (verify.length === 0) { res.status(404).json({ error: 'Stock fini not found' }); return }
      const v = verify[0] as any
      if (Number(v.IDref_commande_source) !== ligneId) {
        res.status(400).json({ error: 'Stock fini is not linked to this line' }); return
      }
      if ((Number(v.IDligne_expedition) || 0) > 0
        || (Number(v.IDligne_commande_client) || 0) > 0
        || Number(v.destockage) === 1) {
        res.status(409).json({
          error: 'fini_already_used',
          message:
            "Ce rouleau a déjà été utilisé en aval (expédition / commande client / destockage). Annulez d'abord ces opérations dans le stock finis.",
        })
        return
      }

      await query(`DELETE FROM stock_fini WHERE IDstock_fini = ${stockFiniId}`)
      // A grouped roll frees every component piece with it.
      await deleteFiniSources([stockFiniId])
      // A roll Tricobot received alone and a person removes: his BL point is corrected by it.
      await rouleauCorrige(
        ligneId, String(v.lot ?? ''), `${String(v.numero ?? '').trim()} retiré du stock`,
        req.userId !== undefined ? { id: req.userId, nom: await nomUtilisateur(req.userId) } : null,
      )
      res.json(await fetchPiecesPayload(ctx, ligneId))
    } catch (err) {
      console.error('Error deleting stock_fini reception:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

// ── Edit a stock_fini reception's notes ──────────────────
//
// PATCH only edits the two free-text columns:
//   - `observations`     : the visiteur's note shared with the customer
//                          (blue banner in the UI)
//   - `observation_sst`  : the ennoblisseur's defect report
//                          (red banner in the UI)
//
// Two more gestures use it (lib/reprises.ts, 2026-10-12):
//   - the reprise réception (multi-select of rolls « En reprise » → batch
//     dialog): lot / poids / metrage / numero of a roll in état 2, sent with
//     `IDetat_stock_fini: 1` — records the roll's return and closes the
//     reprise once nothing of it is left at the dyer;
//   - « Corriger la réception »: lot / poids / métrage of a roll still in
//     control, a typo at reception — never a reprise.
// État 2 is never set here: a reprise is opened on Qualité › Suivi lots
// (« Reprendre », whole lot, motif — LIVA #1384).
// A lot is never given a reprise suffix (refusLotSuffixe). Shipped rolls
// keep their BL's lot / poids / métrage. Other stock_fini fields (magasin, …)
// remain non-editable from this surface — they'd require revisiting the
// link/destockage invariants.

const finiNotesPatchBody = z.object({
  observations: z.string().optional(),
  observation_sst: z.string().optional(),
  // Reprise-only fields. All optional — only set when the caller wants to
  // overwrite the corresponding stock_fini column.
  numero: z.string().max(40).optional(),
  lot: z.string().max(40).optional(),
  poids: z.number().nonnegative().optional(),
  metrage: z.number().nonnegative().optional(),
  IDetat_stock_fini: z.number().int().min(1).max(5).optional(),
  /** Défauts + bonification typed (LIVA #1449): both or neither. Neither and
   *  a changed `observation_sst` = read again from the new text. */
  nb_defauts: z.number().int().nonnegative().optional(),
  bonification_ml: z.number().nonnegative().optional(),
})

commandesSousTraitantRouter.patch(
  '/:commandeId/lignes/:ligneId/pieces/fini/:stockFiniId',
  async (req: Request, res: Response) => {
    try {
      const commandeId = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      const stockFiniId = parseInt(req.params.stockFiniId, 10)
      if (isNaN(commandeId) || isNaN(ligneId) || isNaN(stockFiniId)) {
        res.status(400).json({ error: 'Invalid ID' }); return
      }
      const ctx = await loadEnnoblisseurLineContext(commandeId, ligneId)
      if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
      if (refuseIfTerminee(res, await loadCommandeSoldee(commandeId))) return

      const parsed = finiNotesPatchBody.safeParse(req.body)
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
        return
      }
      const d = parsed.data

      // Verify the row belongs to this line — symmetric with the DELETE
      // handler. We don't need the downstream-usage guard here because
      // editing notes never breaks an expedition / commande client / etc.
      const verify = await query<{
        IDref_commande_source: number | null; lot: string | null
        IDetat_stock_fini: number | null; IDligne_expedition: number | null
        numero: string | null; poids: number | null; metrage: number | null
        observation_sst: string | null; nb_defauts: number | null; bonification_ml: number | null
      }>(
        `SELECT IDref_commande_source, lot, IDetat_stock_fini, IDligne_expedition, numero, poids, metrage, observation_sst, nb_defauts, bonification_ml FROM stock_fini WHERE IDstock_fini = ${stockFiniId}`,
      )
      if (verify.length === 0) { res.status(404).json({ error: 'Stock fini not found' }); return }
      if (Number(verify[0].IDref_commande_source) !== ligneId) {
        res.status(400).json({ error: 'Stock fini is not linked to this line' }); return
      }
      const etatAvant = Number(verify[0].IDetat_stock_fini) || 0
      if (d.IDetat_stock_fini === 2 && etatAvant !== 2) {
        res.status(400).json({ error: 'reprise_par_geste', message: 'Une reprise s’ouvre sur le lot entier, dans Qualité › Suivi lots (« Reprendre »).' }); return
      }
      // A lot left as it is stays as it is (an old « MA 109401 » is not rewritten by an unrelated edit).
      if (d.lot !== undefined && d.lot.trim() !== String(verify[0].lot ?? '').trim()) d.lot = normaliserLot(d.lot)
      const refusLot = refusLotSuffixe(d.lot, verify[0].lot)
      if (refusLot) { res.status(400).json({ error: 'lot_suffixe_reprise', message: refusLot }); return }
      const expedie = etatAvant === 4 || (Number(verify[0].IDligne_expedition) || 0) > 0
      if (expedie && (d.lot !== undefined || d.poids !== undefined || d.metrage !== undefined || d.numero !== undefined)) {
        res.status(409).json({ error: 'rouleau_expedie', message: 'Rouleau expédié : son lot, son poids et son métrage sont ceux du bon de livraison.' }); return
      }

      // Défauts + bonification (LIVA #1449): typed, or read again when the
      // dyer's observation changed. A shipped roll keeps its BL's figures.
      const saisieBonif = d.nb_defauts !== undefined || d.bonification_ml !== undefined
      const obsChangee = d.observation_sst !== undefined
        && d.observation_sst.trim() !== String(verify[0].observation_sst ?? '').trim()
      let bonif: { nbDefauts: number; bonificationMl: number } | null = null
      if (saisieBonif || obsChangee) {
        const v = bonificationReception(d, d.observation_sst ?? verify[0].observation_sst, d.metrage ?? (Number(verify[0].metrage) || 0))
        if (!v.ok) { res.status(400).json({ error: 'bonification_saisie', message: v.message }); return }
        const avant = { nb: Number(verify[0].nb_defauts) || 0, ml: Number(verify[0].bonification_ml) || 0 }
        if (v.nbDefauts !== avant.nb || v.bonificationMl !== avant.ml) {
          if (expedie) {
            res.status(409).json({ error: 'rouleau_expedie', message: 'Rouleau expédié : ses défauts et sa bonification sont ceux du bon de livraison.' }); return
          }
          bonif = v
        }
      }

      const setParts: string[] = []
      if (bonif) setParts.push(`nb_defauts = ${bonif.nbDefauts}`, `bonification_ml = ${bonif.bonificationMl}`)
      if (d.observations !== undefined) setParts.push(`observations = ${sqlText(d.observations)}`)
      if (d.observation_sst !== undefined) setParts.push(`observation_sst = ${sqlText(d.observation_sst)}`)
      if (d.numero !== undefined) setParts.push(`numero = ${sqlText(d.numero)}`)
      if (d.lot !== undefined) setParts.push(`lot = ${sqlText(d.lot)}`)
      if (d.poids !== undefined) setParts.push(`poids = ${d.poids}`)
      if (d.metrage !== undefined) setParts.push(`metrage = ${d.metrage}`)
      if (d.IDetat_stock_fini !== undefined) setParts.push(`IDetat_stock_fini = ${d.IDetat_stock_fini}`)
      if (setParts.length > 0) {
        await query(`UPDATE stock_fini SET ${setParts.join(', ')} WHERE IDstock_fini = ${stockFiniId}`)
      }

      // « Corriger la réception » on a roll Tricobot received alone (BL in
      // autonomie): his point on that lot is corrected by it. A roll back from
      // reprise (état 2) is another gesture: its new figures are no error of his.
      if (etatAvant !== 2) {
        const corrections = correctionsRouleau(
          { numero: verify[0].numero, lot: verify[0].lot, poids: verify[0].poids, metrage: verify[0].metrage, nb_defauts: verify[0].nb_defauts, bonification_ml: verify[0].bonification_ml },
          { ...d, ...(bonif ? { nb_defauts: bonif.nbDefauts, bonification_ml: bonif.bonificationMl } : { nb_defauts: undefined, bonification_ml: undefined }) },
        )
        if (corrections.length) {
          const par = req.userId !== undefined ? { id: req.userId, nom: await nomUtilisateur(req.userId) } : null
          await rouleauCorrige(ligneId, String(verify[0].lot ?? ''), corrections.join(' ; '), par)
        }
      }

      // Lot migration: suivilot rows are keyed on (ligne, lot), so when the
      // reprise dialog corrects a roll's lot number the old lot's suivilot
      // would otherwise stay orphaned (stuck "En reprise", zero pieces) and
      // the corrected lot would never appear in Qualité at all.
      //
      // The reprise dialog PATCHes the batch one roll at a time, so this runs
      // once per roll: while rolls remain under the old lot we only make sure
      // the new lot is tracked; when the last roll leaves the old lot we
      // migrate the old suivilot onto the new lot — preferring the row that
      // carries contrôles data (rename the old row and drop a data-less
      // placeholder created earlier in the same batch, never the reverse).
      // Best-effort: a failure here must not fail the roll update itself.
      const oldLot = ((verify[0].lot ?? '') as string).toString().trim()
      const newLot = d.lot !== undefined ? d.lot.trim() : oldLot
      if (d.lot !== undefined && newLot && newLot !== oldLot) {
        try {
          await migrateSuivilotLot({ commandeId, ligneId, oldLot, newLot })
        } catch (err) {
          console.error(
            `Suivilot lot migration failed for ligne=${ligneId} '${oldLot}' -> '${newLot}':`,
            err,
          )
        }
      }

      // Reprise sync: when a roll's état is reset (En reprise 2 → En contrôle 1),
      // mirror it onto the lot-level status (suivilot.IDetatLot). The legacy
      // Qualité screen reads suivilot.IDetatLot — without this the lot stays
      // stuck "en reprise" after the user reprend the rolls (the reported bug).
      // The reprise dialog sends lot + IDetat_stock_fini together; fall back to
      // the roll's existing lot when only the état changed.
      if (d.IDetat_stock_fini === 1 || d.IDetat_stock_fini === 2) {
        const suiviLot = ((d.lot !== undefined ? d.lot : verify[0].lot) ?? '').toString().trim()
        if (suiviLot) {
          // A partial return leaves the lot « en reprise » while a roll of it
          // is still at the dyer.
          const reste = d.IDetat_stock_fini === 1
            ? await query<{ n: number }>(
                `SELECT COUNT(*) AS n FROM stock_fini WHERE IDref_commande_source = ${ligneId}
                 AND lot = ${sqlText(suiviLot)} AND IDetat_stock_fini = 2`,
              )
            : []
          if (!(Number(reste[0]?.n) > 0)) {
            await query(
              `UPDATE suivilot SET IDetatLot = ${d.IDetat_stock_fini}
               WHERE IDligne_commande_sous_traitant = ${ligneId} AND lot = ${sqlText(suiviLot)}`,
            )
          }
        }
      }

      // The reprise réception: the roll is back, its reprise closes once
      // nothing of it is left at the dyer (lib/reprises.ts).
      if (etatAvant === 2 && d.IDetat_stock_fini === 1) {
        try {
          const par = req.userId !== undefined ? { id: req.userId, nom: await nomUtilisateur(req.userId) } : { id: 0, nom: '' }
          await retourRouleau({ idstockFini: stockFiniId, ligneId, par })
        } catch (err) {
          console.error(`Reprise return failed for stock_fini=${stockFiniId}:`, err)
        }
      }

      res.json(await fetchPiecesPayload(ctx, ligneId))
    } catch (err) {
      console.error('Error updating stock_fini notes:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

// ── The délai question (LIVA #1314, lib/delai-sst.ts) ────
//
// The relance IS a mail (Vincent 2026-11-27, as on Suivi lots): sent from the
// order's mail button to the contacts who receive the orders, the bon attached,
// and recorded as a relance of canal 'email' — the order is calm again for
// RELANCE_SUIVANTE_J working days. A Point sent counts by itself, never through
// here. Never an envoi_email row of type 13 (the bon, which starts the wait).
//   GET  /:id/delai/relance/email-defaults?articles=…
//   POST /:id/delai/relance/email
// POST /:id/delai/reports { echeance, motif, imputable } — the délai is not
//   expected before `echeance`, for a reason; moves date_notif too.
const reportDelaiBody = z.object({
  echeance: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  motif: z.string().trim().min(1).max(1000),
  imputable: z.enum(['sous_traitant', 'malterre']),
})

async function repondreCycle(res: Response, id: number): Promise<void> {
  const etat = (await etatsEnnoblissement([id])).get(id)
  res.json({ ok: true, ...(etat ? { cycle: cycleFields(etat) } : {}) })
}

const MESSAGE_PAS_EN_ATTENTE = 'Cette commande n’attend plus de délai.'

commandesSousTraitantRouter.get('/:id/delai/relance/email-defaults', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const [defaults, ctx] = await Promise.all([buildEmailDefaults(id), contexteMailRelanceDelai(id)])
    if (!defaults || !ctx) { res.status(404).json({ error: 'Commande not found' }); return }
    if (!(await attendUnDelai(id))) { res.status(409).json({ error: 'pas_en_attente', message: MESSAGE_PAS_EN_ATTENTE }); return }
    const articles = typeof req.query.articles === 'string' ? req.query.articles.trim().slice(0, 400) || null : null
    const texte = mailRelanceDelai({ numero: id, articles, ...ctx })
    res.json({ recipients: defaults.recipients, sousTraitantNom: defaults.sousTraitantNom, numero: defaults.numero, ...texte })
  } catch (err) {
    console.error('Error building délai relance email defaults:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesSousTraitantRouter.post('/:id/delai/relance/email', async (req: Request, res: Response) => {
  try {
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (refuseIfTerminee(res, await loadCommandeSoldee(id))) return
    const parsed = emailBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    // Checked BEFORE the mail leaves: a délai given meanwhile needs no relance.
    if (!(await attendUnDelai(id))) { res.status(409).json({ error: 'pas_en_attente', message: MESSAGE_PAS_EN_ATTENTE }); return }
    if (!(await envoyerMailRelance(req.userId, res, id, parsed.data, 'relance délai'))) return
    // The mail left: the relance is this fact (the Journal names who it went to).
    await noterRelance(id, 'email', `À ${[...parsed.data.to, ...(parsed.data.cc ?? [])].join(', ')}`.slice(0, 1000), { id: req.userId, nom: await nomUtilisateur(req.userId) })
    res.json({ ok: true })
  } catch (err) {
    if (err instanceof DelaiRefuse) { res.status(409).json({ error: err.code, message: err.message }); return }
    console.error('Error sending délai relance:', err)
    res.status(500).json({ error: 'send_failed', message: err instanceof Error ? err.message : 'Erreur d’envoi' })
  }
})

/** Sends a relance mail of an order — the bon attached unless unticked, the dev fake send honoured.
 *  False = it answered already (no sender address, unknown order): nothing left. */
async function envoyerMailRelance(userId: number, res: Response, id: number, d: z.infer<typeof emailBody>, quoi: string): Promise<boolean> {
  // Dev-only fake send, as for the bon de commande: everything but Gmail.
  if (d.dev_skip_send === true && ALLOW_DEV_SKIP_SEND) {
    console.log(`[dev-skip-send] ${quoi} commande_sst #${id} — fake send to ${d.to.join(', ')}`)
    return true
  }
  const exp = await expediteurDe(userId)
  if (!exp) { res.status(400).json({ error: 'no_sender_email', message: MESSAGE_SANS_ADRESSE }); return false }
  const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = []
  if (d.attach_pdf !== false) {
    const data = await buildCommandePdfData(id)
    if (!data) { res.status(404).json({ error: 'Commande not found' }); return false }
    attachments.push({ filename: `commande-sous-traitant-${data.numero}.pdf`, content: await renderCommandePdfBuffer(data), contentType: 'application/pdf' })
  }
  for (const a of d.extra_attachments ?? []) {
    attachments.push({ filename: a.filename, content: Buffer.from(a.content_base64, 'base64'), contentType: a.content_type })
  }
  await sendMail({
    ...exp, to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, body: d.body,
    attachments: attachments.length > 0 ? attachments : undefined,
  })
  return true
}

// « Relancer le délai dépassé » (Vincent 2026-11-27, lib/relance-retard-sst.ts): the partner holds
// the order past its délai, we want a new one. The mail IS the relance; it may leave every working
// day until a new délai is given (the order is calm the day it is sent, red again the next).
//   GET  /:id/delai/retard/email-defaults?articles=…
//   POST /:id/delai/retard/email
const MESSAGE_PAS_EN_RETARD = 'Cette commande n’a pas de délai dépassé.'

commandesSousTraitantRouter.get('/:id/delai/retard/email-defaults', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const defaults = await buildEmailDefaults(id)
    if (!defaults) { res.status(404).json({ error: 'Commande not found' }); return }
    const retard = await retardDeLaCommande(id, todayIso())
    if (!retard) { res.status(409).json({ error: 'pas_en_retard', message: MESSAGE_PAS_EN_RETARD }); return }
    const articles = typeof req.query.articles === 'string' ? req.query.articles.trim().slice(0, 400) || null : null
    const texte = mailRelanceRetard({ numero: id, articles, ...retard })
    res.json({ recipients: defaults.recipients, sousTraitantNom: defaults.sousTraitantNom, numero: defaults.numero, ...texte })
  } catch (err) {
    console.error('Error building retard relance email defaults:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesSousTraitantRouter.post('/:id/delai/retard/email', async (req: Request, res: Response) => {
  try {
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const parsed = emailBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    // Checked BEFORE the mail leaves: a new délai given meanwhile needs no relance.
    if (!(await retardDeLaCommande(id, todayIso()))) { res.status(409).json({ error: 'pas_en_retard', message: MESSAGE_PAS_EN_RETARD }); return }
    if (!(await envoyerMailRelance(req.userId, res, id, parsed.data, 'relance délai dépassé'))) return
    await enregistrerRelanceRetard({
      idcommande: id, par: { id: req.userId, nom: await nomUtilisateur(req.userId) },
      destinataires: [...parsed.data.to, ...(parsed.data.cc ?? [])],
    })
    res.json({ ok: true })
  } catch (err) {
    console.error('Error sending retard relance:', err)
    res.status(500).json({ error: 'send_failed', message: err instanceof Error ? err.message : 'Erreur d’envoi' })
  }
})

commandesSousTraitantRouter.post('/:id/delai/reports', async (req: Request, res: Response) => {
  try {
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (refuseIfTerminee(res, await loadCommandeSoldee(id))) return
    const p = reportDelaiBody.safeParse(req.body)
    if (!p.success) { res.status(400).json({ error: 'motif_requis', message: 'Indiquez la nouvelle échéance, le motif et à qui l’attente est imputable.' }); return }
    await repousserEcheance(id, p.data.echeance, p.data.motif, p.data.imputable, { id: req.userId, nom: await nomUtilisateur(req.userId) }, todayIso())
    await repondreCycle(res, id)
  } catch (err) {
    if (err instanceof DelaiRefuse) { res.status(409).json({ error: err.code, message: err.message }); return }
    console.error('Error recording délai report:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Urgency asked of the knitter (lib/urgence-sst.ts, Vincent 2026-11-16) ──
//
// POST /:commandeId/lignes/:ligneId/urgence { date_souhaitee?, note? }
//   the line is passed « en urgence »: we wish it on that date. The knitter's answer is due after
//   its own answer time (never typed); a second call while it is awaited is a relance, which may
//   leave the date out (it keeps the one asked).
// POST /:commandeId/lignes/:ligneId/urgence/refus { note? } — the knitter cannot: its délai stands.
// POST /:commandeId/lignes/:ligneId/urgence/levee { note? } — given up on our side.
const urgenceBody = z.object({
  date_souhaitee: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  note: z.string().max(1000).optional().default(''),
})
const finUrgenceBody = z.object({ note: z.string().max(1000).optional().default('') })

commandesSousTraitantRouter.post('/:commandeId/lignes/:ligneId/urgence', async (req: Request, res: Response) => {
  try {
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
    const id = parseInt(req.params.commandeId, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(id) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (refuseIfTerminee(res, await loadCommandeSoldee(id))) return
    const p = urgenceBody.safeParse(req.body)
    if (!p.success) { res.status(400).json({ error: 'date_souhaitee_requise', message: 'Indiquez la date souhaitée.' }); return }
    await demanderUrgence({
      idcommande: id, idligne: ligneId, dateSouhaitee: p.data.date_souhaitee ?? null,
      note: p.data.note, par: { id: req.userId, nom: await nomUtilisateur(req.userId) }, aujourdhui: todayIso(),
    })
    res.json({ ok: true })
  } catch (err) {
    if (err instanceof UrgenceRefusee) { res.status(err.status).json({ error: err.code, message: err.message }); return }
    console.error('Error recording urgency:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

for (const fin of ['refus', 'levee'] as const) {
  commandesSousTraitantRouter.post(`/:commandeId/lignes/:ligneId/urgence/${fin}`, async (req: Request, res: Response) => {
    try {
      if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
      const id = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      if (isNaN(id) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
      const p = finUrgenceBody.safeParse(req.body ?? {})
      if (!p.success) { res.status(400).json({ error: 'Validation failed' }); return }
      const d = { idcommande: id, idligne: ligneId, note: p.data.note, par: { id: req.userId, nom: await nomUtilisateur(req.userId) }, aujourdhui: todayIso() }
      await (fin === 'refus' ? refuserUrgence(d) : leverUrgence(d))
      res.json({ ok: true })
    } catch (err) {
      if (err instanceof UrgenceRefusee) { res.status(err.status).json({ error: err.code, message: err.message }); return }
      console.error('Error closing urgency:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  })
}

// The mail that tells the sous-traitant of an urgency gesture (Vincent 2026-11-16): the web opens it
// pre-filled right after « Passer en urgence » or « Retirer l'urgence »; closing it without sending
// is fine (asked by phone). To the contacts who receive the orders, the bon de commande attached
// (it prints « URGENT » while the urgency awaits). Sent, it is a fact 'mail' of urgence_sst — never
// an envoi_email row of type 13, which is the bon and starts the délai wait.
// ⚠️ geste=relance (Vincent 2026-11-27, as on Suivi lots): opened from the order's mail button,
// the mail IS the relance — sending it writes the 'relance' fact too; closed unsent, nothing is noted.
// GET  /:commandeId/lignes/:ligneId/urgence/email-defaults?geste=demande|relance|levee&article=…
// POST /:commandeId/lignes/:ligneId/urgence/email?geste=…
const gesteMail = z.enum(GESTES_MAIL)

commandesSousTraitantRouter.get('/:commandeId/lignes/:ligneId/urgence/email-defaults', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.commandeId, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    const geste = gesteMail.safeParse(req.query.geste)
    if (isNaN(id) || isNaN(ligneId) || !geste.success) { res.status(400).json({ error: 'Invalid request' }); return }
    const [defaults, ctx] = await Promise.all([buildEmailDefaults(id), contexteMailUrgence(id, ligneId)])
    if (!defaults || !ctx) { res.status(404).json({ error: 'Ligne not found' }); return }
    const article = typeof req.query.article === 'string' ? req.query.article.trim().slice(0, 200) || null : null
    const texte = texteMailUrgence({ geste: geste.data, numero: id, article, ...ctx })
    res.json({ recipients: defaults.recipients, sousTraitantNom: defaults.sousTraitantNom, numero: defaults.numero, ...texte })
  } catch (err) {
    console.error('Error building urgency email defaults:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesSousTraitantRouter.post('/:commandeId/lignes/:ligneId/urgence/email', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.commandeId, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    const geste = gesteMail.safeParse(req.query.geste)
    if (isNaN(id) || isNaN(ligneId) || !geste.success) { res.status(400).json({ error: 'Invalid request' }); return }
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
    const parsed = emailBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const ctx = await contexteMailUrgence(id, ligneId)
    if (!ctx) { res.status(404).json({ error: 'Ligne not found' }); return }
    // A relance IS its mail (Vincent 2026-11-27): checked BEFORE it leaves — an answer come
    // meanwhile needs no relance.
    if (geste.data === 'relance') {
      if (refuseIfTerminee(res, await loadCommandeSoldee(id))) return
      if (!(await urgenceEnAttente(ligneId, ctx.delai))) {
        res.status(409).json({ error: 'pas_d_urgence', message: 'Aucune urgence n’attend de réponse sur cette ligne.' }); return
      }
    }

    // Dev-only fake send, as for the bon de commande: everything but Gmail.
    if (parsed.data.dev_skip_send === true && ALLOW_DEV_SKIP_SEND) {
      console.log(`[dev-skip-send] urgence commande_sst #${id} ligne ${ligneId} (${geste.data}) — fake send to ${parsed.data.to.join(', ')}`)
    } else {
      const exp = await expediteurDe(req.userId)
      if (!exp) { res.status(400).json({ error: 'no_sender_email', message: MESSAGE_SANS_ADRESSE }); return }
      const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = []
      if (parsed.data.attach_pdf !== false) {
        const data = await buildCommandePdfData(id)
        if (!data) { res.status(404).json({ error: 'Commande not found' }); return }
        attachments.push({ filename: `commande-sous-traitant-${data.numero}.pdf`, content: await renderCommandePdfBuffer(data), contentType: 'application/pdf' })
      }
      for (const a of parsed.data.extra_attachments ?? []) {
        attachments.push({ filename: a.filename, content: Buffer.from(a.content_base64, 'base64'), contentType: a.content_type })
      }
      await sendMail({
        ...exp, to: parsed.data.to, cc: parsed.data.cc, bcc: parsed.data.bcc,
        subject: parsed.data.subject, body: parsed.data.body,
        attachments: attachments.length > 0 ? attachments : undefined,
      })
    }
    const par = { id: req.userId, nom: await nomUtilisateur(req.userId) }
    // The relance mail left: asked again, the partner's answer time runs anew (same date wished).
    if (geste.data === 'relance') await demanderUrgence({ idcommande: id, idligne: ligneId, dateSouhaitee: null, par, aujourdhui: todayIso() })
    await noterMailUrgence({
      idcommande: id, idligne: ligneId, geste: geste.data,
      destinataires: [...parsed.data.to, ...(parsed.data.cc ?? [])],
      par,
    })
    res.json({ ok: true })
  } catch (err) {
    if (err instanceof UrgenceRefusee) { res.status(err.status).json({ error: err.code, message: err.message }); return }
    console.error('Error sending urgency email:', err)
    res.status(500).json({ error: 'send_failed', message: err instanceof Error ? err.message : 'Erreur d’envoi' })
  }
})

// POST /:commandeId/lignes/:ligneId/reprises — closed (LIVA #1384, decision
// Vincent 2026-11-20). « Envoyer en reprise » took chosen rolls of a line while
// a reprise is a LOT's: its state, its controls and its tirelle fell for every
// roll (cde 8990: one roll picked for a test, the 23 rolls of MA109271 « En
// reprise », measures erased). A reprise opens on Qualité › Suivi lots only
// (« Reprendre », the whole lot). The route stays to tell a screen not yet
// refreshed where the gesture went; the return of a reprise is still received
// here (PATCH of each roll, above).
commandesSousTraitantRouter.post('/:commandeId/lignes/:ligneId/reprises', (_req: Request, res: Response) => {
  res.status(409).json({
    error: 'reprise_par_lot',
    message: 'Une reprise porte sur le lot entier : ouvrez le lot dans Qualité › Suivi lots, puis « Reprendre ».',
  })
})

// ── Tricobot — autofill from BL PDFs ─────────────────────
//
// Tricobot is an AI agent that monitors the company inbox, parses BLs
// received from sous-traitants, and writes per-piece rows into
// `data_bl_tricotbot`. This endpoint returns those rows for a given
// ligne so the frontend batch-reception dialog can pre-populate Lot /
// Poids / Métrage / Défaut by matching `num_piece` to each roll's
// numero (écru numero on create, fini numero on reprise). Ordered by
// PK ascending: after a reprise the same num_piece exists twice (old +
// corrected BL) and the frontend keeps the last row per num_piece, so
// ascending order makes the newest BL win.
commandesSousTraitantRouter.get(
  '/:commandeId/lignes/:ligneId/tricobot',
  async (req: Request, res: Response) => {
    try {
      const commandeId = parseInt(req.params.commandeId, 10)
      const ligneId = parseInt(req.params.ligneId, 10)
      if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
      const ctx = await loadEnnoblisseurLineContext(commandeId, ligneId)
      if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }

      const rows = await query<{
        IDdata_bl_tricotbot: number
        IDligne_commande_sous_traitant: number
        lot: string | null
        poids: number | null
        metrage: number | null
        observation: string | null
        num_piece: string | null
        DATE: string | null
        nb_defauts: number | null
        bonification_ml: number | null
      }>(
        `SELECT IDdata_bl_tricotbot, IDligne_commande_sous_traitant, lot, poids, metrage,
                observation, num_piece, DATE, nb_defauts, bonification_ml
         FROM data_bl_tricotbot
         WHERE IDligne_commande_sous_traitant = ${ligneId}
         ORDER BY IDdata_bl_tricotbot`,
      )
      const fixed = await fixEncoding(rows, 'data_bl_tricotbot', 'IDdata_bl_tricotbot', ['observation', 'num_piece', 'lot'])
      res.json(fixed)
    } catch (err) {
      console.error('Error fetching tricobot data:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

// ── Documents (polymorphic GED) ──────────────────────────
//
// Discriminator: rows where IDcommande_sous_traitant = id AND IDtype_doc
// is in the sst-relevant whitelist below. The whitelist was empirically
// derived from production data — see inspect-pieces-flow.ts output:
//   1=facture fil, 2=autre, 3=bl retour ennoblisseur (most common),
//   4=bl retour tricoteur, 5=cert GOTS, 6=bl fournisseur, 15=soumission
//
// CRITICAL: we do NOT filter `IDcommande_client = 0`. A single ged row
// can legitimately point at BOTH a sous-traitant commande and the parent
// client commande in the chain (e.g. ged#9292 for sst-cmd 7925 also has
// IDcommande_client = 6351). Adding the zero filter silently hides
// those shared docs — see the CLAUDE.md polymorphic-ged rule.

// ── Mentions qualité (read-only, derived) ────────────────
//
// GET /commandes-sous-traitant/:id/mentions-qualite
//
// The automatic comments Qualité › Actions attaches to this order's lines. Pure
// projection — nothing is stored on the commande, so this endpoint is the single
// place the screen and the bon de commande PDF agree on what the sst is told.
// Grouped per line because a mixed order (tricotage + ennoblissement) can carry
// different instructions per line; `texts` is the deduped order-level list the
// PDF prints.
commandesSousTraitantRouter.get('/:id/mentions-qualite', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }

    const lines = await loadLineKeysForCommande(id)
    const byLine = await mentionsByLine(lines)
    const actions = await loadActions()
    const actionById = new Map(actions.map((a) => [a.IDaction_qualite, a]))

    const seen = new Set<string>()
    const texts: string[] = []
    const lignes = lines.map((l) => {
      const mentions = (byLine.get(l.IDligne_commande_sous_traitant) ?? []).map((m) => {
        const text = m.mention.trim()
        if (text && !seen.has(text)) { seen.add(text); texts.push(text) }
        return {
          IDmention_qualite: m.IDmention_qualite,
          IDaction_qualite: m.IDaction_qualite,
          action_titre: actionById.get(m.IDaction_qualite)?.titre ?? '',
          mention: m.mention,
        }
      })
      return { IDligne_commande_sous_traitant: l.IDligne_commande_sous_traitant, mentions }
    })

    res.json({ texts, lignes: lignes.filter((l) => l.mentions.length > 0) })
  } catch (err) {
    console.error('Error loading mentions qualité for commande sst:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const COMMANDE_SST_DOC_TYPES = '1, 2, 3, 4, 5, 6, 15'
const COMMANDE_SST_DOC_TYPE_IDS = COMMANDE_SST_DOC_TYPES.split(',').map((t) => Number(t))
// What the order's Documents tab shows: the types it offers, plus the untyped
// documents (IDtype_doc = 0). 152 legacy ones (mostly 2021 BLs, at most 4 per
// order, none duplicating a typed one, checked in prod 2026-12-11) were
// invisible here, and the dialog let a new one be saved the same way, so it
// "did not save" (#1456). A type is now required on every write.
const COMMANDE_SST_DOC_SCOPE = `(IDtype_doc IN (${COMMANDE_SST_DOC_TYPES}) OR IDtype_doc = 0)`

/** The type a write asks for, or null when it is not one this tab offers. */
function typeDocSst(raw: unknown): number | null {
  const t = parseInt(String(raw ?? ''), 10)
  return COMMANDE_SST_DOC_TYPE_IDS.includes(t) ? t : null
}

commandesSousTraitantRouter.get('/:id/documents', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }

    const rows = await query<{
      IDged: number
      nom: string | null
      commentaire: string | null
      IDtype_doc: number
    }>(
      `SELECT g.IDged, g.nom, g.commentaire, g.IDtype_doc
       FROM ged g
       WHERE g.IDcommande_sous_traitant = ${id}
         AND (g.IDtype_doc IN (${COMMANDE_SST_DOC_TYPES}) OR g.IDtype_doc = 0)
       ORDER BY g.IDged DESC`,
    )
    const fixed = await fixEncoding(rows, 'ged', 'IDged', ['nom', 'commentaire'])

    const typeIds = Array.from(new Set(fixed.map((r) => r.IDtype_doc).filter((t) => t > 0)))
    const typeMap = new Map<number, string>()
    if (typeIds.length > 0) {
      const typeRows = await query<{ IDtype_doc: number; nom: string }>(
        `SELECT IDtype_doc, nom FROM type_doc WHERE IDtype_doc IN (${typeIds.join(',')})`,
      )
      const fixedTypes = await fixEncoding(typeRows, 'type_doc', 'IDtype_doc', ['nom'])
      for (const t of fixedTypes) typeMap.set(t.IDtype_doc, t.nom)
    }

    const out = fixed.map((r) => ({
      IDged: r.IDged,
      nom: r.nom,
      commentaire: r.commentaire,
      IDtype_doc: r.IDtype_doc,
      type_nom: typeMap.get(r.IDtype_doc) ?? null,
    }))
    res.json(out)
  } catch (err) {
    console.error('Error listing commande-sst documents:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesSousTraitantRouter.get('/:id/documents/:idged/fichier', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    const idged = parseInt(req.params.idged, 10)
    if (isNaN(id) || isNaN(idged)) { res.status(400).json({ error: 'Invalid ID' }); return }

    const rows = await queryRaw(
      `SELECT fichier FROM ged
       WHERE IDged = ${idged}
         AND IDcommande_sous_traitant = ${id}
         AND ${COMMANDE_SST_DOC_SCOPE}`,
    )
    if (rows.length === 0) { res.status(404).json({ error: 'Document not found' }); return }
    const fichier = (rows[0] as any).fichier
    if (fichier == null) { res.status(404).json({ error: 'No file attached' }); return }
    let buf: Buffer
    if (fichier instanceof ArrayBuffer) buf = Buffer.from(fichier)
    else if (Buffer.isBuffer(fichier)) buf = fichier
    else { res.status(404).json({ error: 'No file attached' }); return }
    if (buf.length === 0 || (buf.length === 1 && buf[0] === 0)) {
      res.status(404).json({ error: 'No file attached' }); return
    }

    let contentType = 'application/octet-stream'
    if (buf.length >= 4) {
      const h = buf.subarray(0, 4)
      if (h[0] === 0x25 && h[1] === 0x50 && h[2] === 0x44 && h[3] === 0x46) contentType = 'application/pdf'
      else if (h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4E && h[3] === 0x47) contentType = 'image/png'
      else if (h[0] === 0xFF && h[1] === 0xD8) contentType = 'image/jpeg'
    }
    res.setHeader('Content-Type', contentType)
    res.setHeader('Content-Disposition', 'inline')
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.end(buf)
  } catch (err) {
    console.error('Error serving commande-sst document:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesSousTraitantRouter.post(
  '/:id/documents',
  upload.single('fichier'),
  async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id, 10)
      if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
      const cf = await query(
        `SELECT IDcommande_sous_traitant FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${id}`,
      )
      if (cf.length === 0) { res.status(404).json({ error: 'Commande not found' }); return }

      const nom = (req.body.nom ?? '').toString()
      const commentaire = (req.body.commentaire ?? '').toString()
      const idTypeDoc = typeDocSst(req.body.IDtype_doc)
      if (idTypeDoc === null) {
        res.status(400).json({ error: 'type_doc_requis', message: 'Choisissez le type du document.' }); return
      }

      // IDreference = the commande id too (legacy convention, see lib/ged-sst.ts).
      const newId = await insertGedSst({ commandeId: id, nom, commentaire, idTypeDoc, fichier: req.file?.buffer ?? null })
      res.status(201).json({ IDged: newId })
    } catch (err) {
      console.error('Error creating commande-sst document:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

commandesSousTraitantRouter.put(
  '/:id/documents/:idged',
  upload.single('fichier'),
  async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id, 10)
      const idged = parseInt(req.params.idged, 10)
      if (isNaN(id) || isNaN(idged)) { res.status(400).json({ error: 'Invalid ID' }); return }

      const scope = await query(
        `SELECT IDged FROM ged
         WHERE IDged = ${idged}
           AND IDcommande_sous_traitant = ${id}
           AND ${COMMANDE_SST_DOC_SCOPE}`,
      )
      if (scope.length === 0) { res.status(404).json({ error: 'Document not found' }); return }

      const sets: string[] = []
      if (req.body.nom !== undefined) sets.push(`nom = '${esc(String(req.body.nom))}'`)
      if (req.body.commentaire !== undefined) sets.push(`commentaire = '${esc(String(req.body.commentaire))}'`)
      if (req.body.IDtype_doc !== undefined) {
        const idTypeDoc = typeDocSst(req.body.IDtype_doc)
        if (idTypeDoc === null) {
          res.status(400).json({ error: 'type_doc_requis', message: 'Choisissez le type du document.' }); return
        }
        sets.push(`IDtype_doc = ${idTypeDoc}`)
      }
      if (sets.length > 0) {
        await query(`UPDATE ged SET ${sets.join(', ')} WHERE IDged = ${idged}`)
      }
      if (req.file && req.file.buffer.length > 0) {
        await ecrireFichier('ged', idged, req.file.buffer)
      } else if (req.body.remove_fichier === '1') {
        await query(`UPDATE ged SET fichier = NULL WHERE IDged = ${idged}`)
      }
      res.json({ ok: true })
    } catch (err) {
      console.error('Error updating commande-sst document:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

commandesSousTraitantRouter.delete('/:id/documents/:idged', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    const idged = parseInt(req.params.idged, 10)
    if (isNaN(id) || isNaN(idged)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const scope = await query(
      `SELECT IDged FROM ged
       WHERE IDged = ${idged}
         AND IDcommande_sous_traitant = ${id}
         AND ${COMMANDE_SST_DOC_SCOPE}`,
    )
    if (scope.length === 0) { res.status(404).json({ error: 'Document not found' }); return }
    await query(`DELETE FROM ged WHERE IDged = ${idged}`)
    res.json({ ok: true })
  } catch (err) {
    console.error('Error deleting commande-sst document:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Reuse the type-doc lookup that fournisseurs already exposes (if the FE
// relies on it). The list endpoint above already includes per-doc type_nom
// resolution, so the FE often won't need this — but having the router
// expose it locally avoids a cross-route dependency for the FE.
commandesSousTraitantRouter.get('/lookups/type-doc', async (_req: Request, res: Response) => {
  try {
    const rows = await query<{ IDtype_doc: number; nom: string | null }>(
      `SELECT IDtype_doc, nom FROM type_doc WHERE IDtype_doc IN (${COMMANDE_SST_DOC_TYPES}) ORDER BY nom`,
    )
    const fixed = await fixEncoding(rows, 'type_doc', 'IDtype_doc', ['nom'])
    res.json(fixed)
  } catch (err) {
    console.error('Error listing sst type-doc:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Suppress unused-import noise for the type loader helper used only in
// validation paths. (kept here intentionally for future ennoblisseur-only
// gating logic on POST line, etc.)
void loadSousTraitantType
