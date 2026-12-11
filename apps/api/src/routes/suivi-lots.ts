// Qualité › Suivi Lots — quality-control lot tracking.
//
// One `suivilot` row per (IDligne_commande_sous_traitant, lot) pair, created
// on reception by `upsertSuivilot()` in commandes-sous-traitant.ts. This route
// powers the read-only récap + pièces and the editable Contrôles (SST + tirelle
// measurements, observations, emplacement, archivage) plus lot état / archive.
//
// HFSQL footguns honoured (see CLAUDE.md):
//  - No parameterized queries: string-interpolate with esc()/sqlText()/n().
//  - No RETURNING: follow-up SELECT after writes.
//  - Accented columns (`freinte_demandée`, `stabH_demandée`, `stabL_demandée`,
//    `approuvé_qualité`) are NEVER named on Linux: reads go through SELECT * +
//    pickKey regex; the only accented write (`approuvé_qualité`) is gated on
//    IS_WINDOWS, with IDetatLot carrying validation state on the bridge.
//  - All editable Contrôles columns are ASCII → direct UPDATE is bridge-safe.
//  - Empty FK columns store 0, not NULL: guard with (col IS NULL OR col = 0).
//  - Driver returns état ids as BigInt → coerce with Number().

import { auteur } from './agents-ia.js'
import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { query, queryRaw, fixEncoding } from '../lib/hfsql-auto.js'
import { stripRtf } from '../lib/rtf-utils.js'
import { actionsDuLot, actionsSansVerdict, prealableActions } from '../lib/actions-lot.js'
import { ecrireVerdictLot, verdictsDesLots, type VerdictLot } from '../lib/conformite-lot.js'
import { userHasPermission } from '../lib/permissions.js'
import { lireBoite } from '../lib/tirelle-boites.js'
import { lireBoites } from '../lib/tirelle-rangement.js'
import { isEffectiveAdmin } from '../lib/auth.js'
import { loadAllMentions } from '../lib/actions-qualite.js'
import { bornesRendement, rendementConforme, rendementPiece } from '../lib/rendement-lot.js'

import { IS_WINDOWS, canNameAccented } from '../lib/sst-shared.js'
import { ouvrirReprise, passesDuLot, reprisesDuLot, RepriseRefusee } from '../lib/reprises.js'
import { nomUtilisateur } from '../lib/stock-fini-mesures.js'
import { z } from 'zod'
import { mpsPg } from '../lib/mps-pg.js'
import type { Sql } from 'postgres'
import { sendMail } from '../lib/gmail.js'
import { getUserEmail } from '../lib/user-emails.js'
import {
  cleLot, depuisEtape, etapeLot, etatCommande, joursOuvresDepuis, lireCommandesEnnoblissement, prealableAttendu, prealablesDetail, relanceChoisie, relanceClientDue, relanceControleDue, motifRelanceControle, relanceDialogue, RELANCE_J, urgenceLot, type Prealable, type EtapeLot, type LotFait, type SoumissionFait,
} from '../lib/cycle-ennoblissement.js'
import { aujourdhuiParis } from '../lib/echantillons.js'
import { enregistrerOkRamer, enregistrerRelanceClient, mailRelanceClient, type LotARelancer, type NatureSoumission } from '../lib/soumission-lot.js'
import { enregistrerRelanceControle, mailRelanceEnnoblisseur, type LotControleARelancer } from '../lib/relance-controle.js'
import { findEligibleLots } from './commandes-sous-traitant.js'
import { clientsDesLots, cleLotLigne, journaliserEnvoiRc, rapportControleLot, type ClientDuLot, type RapportControleLot } from '../lib/rapport-controle-lot.js'
import { nomFichierRc, renderRapportControle } from '../lib/rc-soumission.js'
import { CONTROLES_PAR_DEFAUT } from '../lib/controles-lot.js'
import {
  CHAMPS_VRILLAGE, ecrireVrillages, lireSaisieVrillage, VrillageInvalide, vrillagesDuLot,
  VRILLAGE_MAX, type ChampVrillage, type VrillagesLot,
} from '../lib/vrillage.js'
import { etatLaboDuLot } from '../lib/tirelle-labo.js'
import { lireJournalLot, lireMesuresCotes, noterLot, noterMesures } from '../lib/journal-lot.js'
import { lireSaisieStab, StabInvalide, valeurStab } from '../lib/stabilites.js'
import { AllongementInvalide, lireSaisieAllongement, valeurAllongement, type ChampAllongement } from '../lib/allongement.js'
import { bibs, colorisDemande, historiqueColoris, lireVerdictColoris } from '../lib/coloris-lot.js'

export const suiviLotsRouter: RouterType = Router()

// ── Helpers ──────────────────────────────────────────────

/** Gate a mutating endpoint behind the `responsable_qualite` permission
 *  (effective admins bypass). Writes the 401/403 response and returns false
 *  when the caller isn't allowed, so handlers can `if (!(await ...)) return`.
 *  Reads stay open — the Qualité screen is view-for-all, interact-for-responsable. */
async function ensureResponsable(req: Request, res: Response): Promise<boolean> {
  if (req.userId === undefined) {
    res.status(401).json({ error: 'not authenticated' })
    return false
  }
  const allowed = await userHasPermission(req.userId, isEffectiveAdmin(req), 'responsable_qualite')
  if (!allowed) {
    res.status(403).json({ error: 'permission denied: responsable_qualite' })
    return false
  }
  return true
}

function esc(value: string): string {
  return value.replace(/'/g, "''")
}

/** SQL literal for user text: ASCII → quoted, accented → Latin-1 hex literal
 *  (the Linux bridge corrupts raw multi-byte UTF-8 in the SQL line). */
function sqlText(value: string | null | undefined): string {
  const v = (value ?? '').toString()
  if (v === '') return "''"
  if (/^[\x09\x0A\x0D\x20-\x7E]*$/.test(v)) return `'${esc(v)}'`
  const ascii = v
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/ /g, ' ')
  const bytes = Buffer.from(
    Array.from(ascii, (ch) => {
      const c = ch.codePointAt(0) ?? 0x3f
      return c <= 0xff ? c : 0x3f
    }),
  )
  return `x'${bytes.toString('hex')}'`
}

function n(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0
  const parsed = Number(value)
  return isNaN(parsed) ? 0 : parsed
}

/** Resolve an accent-mangled SELECT * key by prefix regex (the Linux bridge
 *  truncates accented identifiers; Windows keeps them intact). */
function pickKey(row: Record<string, unknown>, re: RegExp): unknown {
  const k = Object.keys(row).find((key) => re.test(key))
  return k !== undefined ? row[k] : null
}

/** Normalise a free-text DB field: HFSQL stores "empty" as a NUL byte / single
 *  space, both truthy in JS. Strip NULs and trim; return '' when effectively empty. */
function cleanText(value: unknown): string {
  return (value ?? '').toString().replace(/\u0000/g, '').trim()
}

// ── The lot's cycle (LIVA #1304) ─────────────────────────
//
// The step and what still blocks « Valider le lot » are computed by
// lib/cycle-ennoblissement.ts from the same facts as Sous-traitants ›
// Ennoblissement, so both screens always agree.

interface EtapeDuLot { etape: EtapeLot; prealables: string[]; detail: Prealable[]; fait: LotFait }

/** The cycle facts of the given lots, read per dye order. */
async function etapesDesLots(lots: Array<{ id: number; cmd: number }>): Promise<Map<number, EtapeDuLot>> {
  const out = new Map<number, EtapeDuLot>()
  const cmdIds = [...new Set(lots.map((l) => l.cmd).filter((x) => x > 0))]
  if (cmdIds.length === 0) return out
  const voulus = new Set(lots.map((l) => l.id))
  const faits = await lireCommandesEnnoblissement(cmdIds)
  for (const c of faits.values()) {
    for (const f of c.lots) {
      if (!voulus.has(f.idsuivilot)) continue
      const detail = prealablesDetail(f)
      out.set(f.idsuivilot, { etape: etapeLot(f), prealables: detail.map((p) => p.texte), detail, fait: f })
    }
  }
  // An open action qualité on the lot's line waits for a person's verdict
  // (lib/actions-lot.ts, decision Vincent 2026-11-03): one more blocker of
  // « Valider le lot » once the lot is received.
  const recus = [...out.values()].filter((e) => e.fait.reception && Number(e.fait.idligne) > 0)
  if (recus.length > 0) {
    const sansVerdict = await actionsSansVerdict(recus.map((e) => ({ idsuivilot: e.fait.idsuivilot, ligne: Number(e.fait.idligne) })))
    for (const e of recus) {
      const phrase = prealableActions(sansVerdict.get(e.fait.idsuivilot) ?? [])
      if (phrase) {
        e.prealables.push(phrase)
        e.detail.push({ texte: phrase, etape: null, main: 'nous' })
      }
    }
  }
  return out
}

async function etapeDuLot(id: number): Promise<EtapeDuLot | null> {
  const rows = await mpsPg()<{ cmd: number }[]>`SELECT COALESCE(idcommande_sous_traitant, 0) AS cmd FROM suivilot WHERE idsuivilot = ${id}`
  if (rows.length === 0) return null
  return (await etapesDesLots([{ id, cmd: Number(rows[0].cmd) }])).get(id) ?? null
}

/** The lot's dye order when it is left « À clôturer » (every lot validated, nothing at the dyer —
 *  etatCommande, the step Sous-traitants › Ennoblissement shows): « Valider le lot » then ASKS whether to
 *  close it (LIVA #1427, Isabelle). Never closes by itself; best-effort, the verdict is already recorded. */
async function commandeACloturer(idsuivilot: number): Promise<number | null> {
  try {
    const [s] = await mpsPg()<{ cmd: number }[]>`
      SELECT COALESCE(idcommande_sous_traitant, 0) AS cmd FROM suivilot WHERE idsuivilot = ${idsuivilot}`
    const cmd = Number(s?.cmd) || 0
    if (!(cmd > 0)) return null
    const fait = (await lireCommandesEnnoblissement([cmd])).get(cmd)
    return fait && etatCommande(fait).etape === 'a_cloturer' ? cmd : null
  } catch (err) {
    console.error(`Order step after validating suivilot=${idsuivilot} failed:`, err)
    return null
  }
}

/** Validated lots that still owe a client its rapport de contrôle: a client
 *  switched « rapport de contrôle » holds unshipped pieces of the lot. The
 *  exact rule (sent since the last reprise?) is applied by clientsDesLots(). */
async function lotsValidesRcDu(): Promise<number[]> {
  const rows = await mpsPg()<{ id: number; ligne: number; lot: string }[]>`
    SELECT DISTINCT s.idsuivilot AS id, s.idligne_commande_sous_traitant AS ligne, trim(s.lot::text) AS lot
    FROM suivilot s
    JOIN stock_fini sf ON sf.idref_commande_source = s.idligne_commande_sous_traitant AND trim(sf.lot::text) = trim(s.lot::text)
    JOIN ligne_commande_client lcc ON lcc.idligne_commande_client = sf.idligne_commande_client
    JOIN commande_client cc ON cc.idcommande_client = lcc.idcommande_client
    JOIN client c ON c.idclient = cc.idclient AND COALESCE(c.inclurerapportqualite, 0) = 1
    WHERE s.idetatlot IN (3, 4) AND sf.idligne_commande_client > 0
      AND COALESCE(sf.idligne_expedition, 0) = 0 AND COALESCE(sf.idcommande_donation, 0) = 0`
  if (rows.length === 0) return []
  const clients = await clientsDesLots(rows.map((r) => ({ ligne: Number(r.ligne), lot: r.lot })))
  return rows.filter((r) => (clients.get(cleLotLigne(Number(r.ligne), r.lot)) ?? []).some((c) => c.du)).map((r) => Number(r.id))
}

/** Cache-free per-request état label map (small table). */
async function loadEtatLabels(): Promise<Map<number, string>> {
  const map = new Map<number, string>()
  try {
    const rows = await query<{ IDetat_stock_fini: number; libelle: string | null }>(
      `SELECT IDetat_stock_fini, libelle FROM etat_stock_fini`,
    )
    const fixed = await fixEncoding(rows, 'etat_stock_fini', 'IDetat_stock_fini', ['libelle'])
    for (const r of fixed) map.set(Number(r.IDetat_stock_fini), (r.libelle ?? '').toString())
  } catch {
    /* labels are best-effort */
  }
  return map
}

// ── Types ────────────────────────────────────────────────

interface SuiviLotListRow {
  IDsuivilot: number
  lot: string | null
  IDsous_traitant: number
  IDetatLot: number | null
  DATE: string | null
}

// ── List ─────────────────────────────────────────────────
//
// GET /suivi-lots?status=en_cours|termine|tous&q=
/** The lots of a status with their step and what there is to do (`urgence`): ONE reader for the list and
 *  for the red tasks of the notification centre (lotsRouges). */
async function lotsAvecUrgence(status: string, q: string) {
    let where = 'WHERE 1=1'
    // "Terminé" ⟺ lot validated (IDetatLot = 3 = "Validé"), matching legacy.
    // Everything else (En Contrôle / En Reprise / Attente de décision …) is en cours,
    // plus a validated lot that still owes a client its rapport de contrôle (#1304).
    // NB: this is the lot état, NOT fin_archivage — archiving is a separate flag.
    const rcDus = await lotsValidesRcDu()
    if (status === 'en_cours') {
      where += ` AND (s.IDetatLot IS NULL OR s.IDetatLot <> 3${rcDus.length ? ` OR s.IDsuivilot IN (${rcDus.join(',')})` : ''})`
    } else if (status === 'termine') where += ` AND s.IDetatLot = 3`
    if (q) {
      const e = esc(q)
      where += ` AND (s.lot LIKE '%${e}%' OR st.nom LIKE '%${e}%')`
    }

    // NB: select the real column `nom` (not an alias) — fixEncoding re-runs
    // `CONVERT(<field>) FROM sous_traitant`, so the field name must be the actual
    // column. Aliasing to sous_traitant_nom makes that CONVERT fail and silently
    // leaves the U+FFFD mangling in place. Rename to sous_traitant_nom in JS below.
    const rows = await query<SuiviLotListRow & { nom: string | null; IDcommande_sous_traitant: number | null }>(
      `SELECT s.IDsuivilot, s.lot, s.IDsous_traitant, s.IDetatLot, s.DATE, s.IDcommande_sous_traitant,
              st.nom
       FROM suivilot s
       LEFT JOIN sous_traitant st ON s.IDsous_traitant = st.IDsous_traitant
       ${where}
       ORDER BY s.DATE DESC, s.IDsuivilot DESC`,
    )
    const fixed = await fixEncoding(rows, 'sous_traitant', 'IDsous_traitant', ['nom'])
    const etatLabels = await loadEtatLabels()
    // The computed step, for the open lots and those owing an RC only — a
    // validated lot reads « Validé » (5 500 of them under « Tous »).
    const rcDu = new Set(rcDus)
    const etapes = await etapesDesLots(
      fixed
        .filter((r) => Number(r.IDetatLot) !== 3 || rcDu.has(Number(r.IDsuivilot)))
        .map((r) => ({ id: Number(r.IDsuivilot), cmd: Number(r.IDcommande_sous_traitant) || 0 })),
    )

    const t = new Date()
    const today = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
    return (
      fixed.map((r) => {
        const etat = r.IDetatLot != null ? Number(r.IDetatLot) : null
        const e = etapes.get(Number(r.IDsuivilot))
        return {
          IDsuivilot: Number(r.IDsuivilot),
          lot: r.lot ?? '',
          sous_traitant_nom: r.nom ?? '',
          IDetatLot: etat,
          etat_libelle: etat != null ? etatLabels.get(etat) ?? null : null,
          // null = not computed (lot not tied to a dye order): the screen reads the état.
          etape: e?.etape ?? (etat === 3 || etat === 4 ? 'valide' : null),
          rc_a_envoyer: (e?.fait.rcAEnvoyer ?? []).length > 0,
          // Red card (§41, never amber): the lot's own relance, the rule of Sous-traitants › Ennoblissement.
          urgence: e ? urgenceLot(e.fait, today) : null,
          date: r.DATE ?? null,
        }
      })
    )
}

export interface LotRouge { id: number; lot: string; sousTraitant: string; raison: string }

/** Every open lot whose card is RED now, with the action the card prints (the relevé of the family
 *  « Suivi lots à traiter », lib/taches/sources.ts). Same rows, same rule as the « En cours » list. */
export async function lotsRouges(): Promise<LotRouge[]> {
  return (await lotsAvecUrgence('en_cours', ''))
    .filter((l) => l.urgence?.niveau === 'rouge')
    .map((l) => ({ id: l.IDsuivilot, lot: l.lot.toString().trim(), sousTraitant: l.sous_traitant_nom.toString().trim(), raison: l.urgence!.raison }))
}

suiviLotsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const status = (req.query.status as string) || 'en_cours'
    const q = ((req.query.q as string) || '').trim()
    res.json(await lotsAvecUrgence(status, q))
  } catch (err) {
    console.error('Error listing suivi-lots:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── The lab's shelf of tirelles (LIVA #1380, lib/tirelle-boites.ts) ─────
//
// GET /suivi-lots/boites-tirelle
//
// The 48 boxes (A1 to F8) with how many tirelles each holds, for the box picker
// of the lot's « Emplacement »: the same grid as the lab tablet's.
suiviLotsRouter.get('/boites-tirelle', async (_req: Request, res: Response) => {
  try {
    res.json({ boites: await lireBoites() })
  } catch (err) {
    console.error('Error in /suivi-lots/boites-tirelle:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Soumission coloris: the lots not received yet (LIVA #1313) ─────
//
// GET /suivi-lots/soumission-coloris/candidats
//
// Where a lot MATEL announces (« on peut soumettre le lot MA… cde N », in
// Perrine's answer to the point §3) is submitted for its coloris before the
// stenter: the open dye lines whose client asks the coloris for the reference
// (Clients › Gestion), with écru at the dyer reserved to the client order. The
// lot number is typed at send time; the soumission creates the lot here.
suiviLotsRouter.get('/soumission-coloris/candidats', async (_req: Request, res: Response) => {
  try {
    const sql = mpsPg()
    const commandes = await sql<{ cmd: number; sst: string | null }[]>`
      SELECT DISTINCT l.idcommande_sous_traitant AS cmd, st.nom::text AS sst
      FROM ligne_commande_sous_traitant l
      JOIN commande_sous_traitant c ON c.idcommande_sous_traitant = l.idcommande_sous_traitant
      LEFT JOIN sous_traitant st ON st.idsous_traitant = c.idsous_traitant
      JOIN stock_ecru se ON se.idref_commande_affectation = l.idligne_commande_sous_traitant AND se.idligne_commande_client > 0
      JOIN ligne_commande_client lcc ON lcc.idligne_commande_client = se.idligne_commande_client
      JOIN commande_client cc ON cc.idcommande_client = lcc.idcommande_client
      JOIN designation_client d ON d.idclient = cc.idclient AND d.idref_fini = l.idreference
        AND (COALESCE(d.soumettre, 0) & 2) = 2 AND COALESCE(d.archive, 0) = 0
      WHERE l.type = 2 AND COALESCE(c.est_soldee, 0) = 0 AND COALESCE(l.sstatut::text, '') NOT LIKE 'Termin%'
      ORDER BY 1 DESC`
    const out = []
    for (const c of commandes) {
      const lots = (await findEligibleLots(Number(c.cmd))).filter((l) => l.kind === 'manual' && l.natures.includes('coloris'))
      for (const l of lots) out.push({ ...l, idcommande_sous_traitant: Number(c.cmd), sous_traitant_nom: (c.sst ?? '').trim() })
    }
    res.json(out)
  } catch (err) {
    console.error('Error listing coloris soumission candidates:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Detail ───────────────────────────────────────────────
//
// GET /suivi-lots/:id
suiviLotsRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }

    // Base row — single-table SELECT * so accented spec columns survive
    // (resolved via pickKey below). Windows returns intact keys; Linux
    // truncates them, both matched by the prefix regex.
    const baseRows = await query<Record<string, unknown>>(
      `SELECT * FROM suivilot WHERE IDsuivilot = ${id}`,
    )
    if (baseRows.length === 0) { res.status(404).json({ error: 'Lot not found' }); return }
    const raw = baseRows[0]

    const ligneId = Number(raw.IDligne_commande_sous_traitant) || 0
    const cmdId = Number(raw.IDcommande_sous_traitant) || 0
    const sstId = Number(raw.IDsous_traitant) || 0
    const IDref_fini = Number(raw.IDref_fini) || 0
    const IDref_fini_colori = Number(raw.IDref_fini_colori) || 0
    const IDColoris = Number(raw.IDColoris) || 0
    const lot = (raw.lot ?? '').toString()

    // Repair encoding on the free-text fields stored on suivilot itself.
    const [fixedSelf] = await fixEncoding(
      [raw],
      'suivilot',
      'IDsuivilot',
      ['observations', 'emplacement_tirelle'],
    )

    // Récap context: commande header + références + coloris (avec_teinture rule).
    const [cmdRows, refRows] = await Promise.all([
      cmdId > 0
        ? query<{ IDcommande_sous_traitant: number; date_commande: string | null; commentaire: string | null; IDcommande_client: number | null }>(
            // NB: select IDcommande_sous_traitant — fixEncoding keys its CONVERT
            // repair on it; omitting it makes the repair a silent no-op (NaN guard).
            `SELECT IDcommande_sous_traitant, date_commande, commentaire, IDcommande_client
             FROM commande_sous_traitant WHERE IDcommande_sous_traitant = ${cmdId}`,
          )
        : Promise.resolve([]),
      IDref_fini > 0
        ? query<{
            IDref_fini: number
            reference: string | null
            avec_teinture: number | null
            poids_Min: number | null
            poids_Max: number | null
            laizeHT_Min: number | null
            laizeHT_Max: number | null
            stab_hauteur: number | null
            stab_largeur: number | null
            freinte: number | null
            rendement: number | null
          }>(
            // NB: select IDref_fini — fixEncoding keys its CONVERT repair on it.
            `SELECT IDref_fini, reference, avec_teinture, poids_Min, poids_Max, laizeHT_Min, laizeHT_Max,
                    stab_hauteur, stab_largeur, freinte, rendement
             FROM ref_fini WHERE IDref_fini = ${IDref_fini}`,
          )
        : Promise.resolve([]),
    ])
    const [fixedCmd] = cmdRows.length
      ? await fixEncoding(cmdRows, 'commande_sous_traitant', 'IDcommande_sous_traitant', ['commentaire'])
      : [undefined as any]
    const [fixedRef] = refRows.length
      ? await fixEncoding(refRows, 'ref_fini', 'IDref_fini', ['reference'])
      : [undefined as any]

    const avecTeinture = Number(fixedRef?.avec_teinture) || 0
    let coloris = ''
    if (avecTeinture > 0 && IDref_fini_colori > 0) {
      const cr = await query<{ IDref_fini_colori: number; reference: string | null }>(
        // NB: select IDref_fini_colori — fixEncoding keys its CONVERT repair on it.
        `SELECT IDref_fini_colori, reference FROM ref_fini_colori WHERE IDref_fini_colori = ${IDref_fini_colori}`,
      )
      const [fc] = cr.length ? await fixEncoding(cr, 'ref_fini_colori', 'IDref_fini_colori', ['reference']) : []
      coloris = (fc?.reference ?? '').toString()
    } else if (IDColoris > 0) {
      const cr = await query<{ IDcolori_ecru: number; reference: string | null }>(
        // NB: select IDcolori_ecru — fixEncoding keys its CONVERT repair on it.
        `SELECT IDcolori_ecru, reference FROM colori_ecru WHERE IDcolori_ecru = ${IDColoris}`,
      )
      const [fc] = cr.length ? await fixEncoding(cr, 'colori_ecru', 'IDcolori_ecru', ['reference']) : []
      coloris = (fc?.reference ?? '').toString()
    }

    // Pièces du lot — received finished rolls for this (ligne, lot).
    type PieceRow = {
      IDstock_fini: number; numero: string | null; poids: number | null; metrage: number | null
      IDmagasin: number | null; IDstock_ecru: number | null
      observations: string | null; observation_sst: string | null
      IDligne_commande_client: number | null; IDetat_stock_fini: number | null; second_choix: number | null
    }
    const pieceRowsRaw = ligneId > 0
      ? await query<PieceRow>(
          `SELECT IDstock_fini, numero, poids, metrage, IDmagasin, IDstock_ecru, observations, observation_sst,
                  IDligne_commande_client, IDetat_stock_fini, second_choix
           FROM stock_fini
           WHERE IDref_commande_source = ${ligneId} AND lot = '${esc(lot)}'
           ORDER BY numero, IDstock_fini`,
        )
      : []
    // Repair encoding on the fini-level free-text quality fields.
    const pieceRows = pieceRowsRaw.length
      ? await fixEncoding(pieceRowsRaw, 'stock_fini', 'IDstock_fini', ['observations', 'observation_sst'])
      : []

    // ── Roll quality history ────────────────────────────────
    // Each roll surfaces comments/defects from up to three stages:
    //   • Tricotage — the source écru roll's visiteur comment + structured
    //     knitting defects (defaut_qualite, écru via Type_Reference=2 and the
    //     écru's piece_production via Type_Reference=1).
    //   • Ennoblisseur — the dyer's free-text note on the fini roll (observation_sst).
    //   • Contrôle fini — the visiteur note captured at fini reception (observations).
    type QualityEntry = { source: string; author: string; text: string }
    const qualityByFini = new Map<number, QualityEntry[]>()
    const pushQuality = (finiId: number, e: QualityEntry) => {
      if (!e.text) return
      const arr = qualityByFini.get(finiId) ?? []
      arr.push(e)
      qualityByFini.set(finiId, arr)
    }

    // Fini-level notes (already encoding-repaired above).
    for (const p of pieceRows) {
      const finiId = Number(p.IDstock_fini)
      pushQuality(finiId, { source: 'Ennoblisseur', author: '', text: cleanText(p.observation_sst) })
      pushQuality(finiId, { source: 'Contrôle fini', author: '', text: cleanText(p.observations) })
    }

    // Map fini → source écru, and load écru-stage notes + knitting defects.
    const ecruIds = Array.from(new Set(pieceRows.map((p) => Number(p.IDstock_ecru)).filter((e) => e > 0)))
    if (ecruIds.length > 0) {
      const finiByEcru = new Map<number, number[]>()
      for (const p of pieceRows) {
        const e = Number(p.IDstock_ecru)
        if (e > 0) { const arr = finiByEcru.get(e) ?? []; arr.push(Number(p.IDstock_fini)); finiByEcru.set(e, arr) }
      }
      const ecruRows = await query<{ IDstock_ecru: number; observations: string | null; visiteur: string | null; IDpiece_production: number | null }>(
        `SELECT IDstock_ecru, observations, visiteur, IDpiece_production
         FROM stock_ecru WHERE IDstock_ecru IN (${ecruIds.join(',')})`,
      )
      const ecruFixed = await fixEncoding(ecruRows, 'stock_ecru', 'IDstock_ecru', ['observations', 'visiteur'])
      const ppByEcru = new Map<number, number>()
      for (const e of ecruFixed) {
        const eid = Number(e.IDstock_ecru)
        const targets = finiByEcru.get(eid) ?? []
        const note = cleanText(e.observations)
        for (const fid of targets) pushQuality(fid, { source: 'Tricotage', author: cleanText(e.visiteur), text: note })
        const pp = Number(e.IDpiece_production) || 0
        if (pp > 0) ppByEcru.set(eid, pp)
      }

      // Structured knitting defects: defaut_qualite is polymorphic — Type_Reference=2
      // keys on the écru id, Type_Reference=1 on the écru's piece_production id.
      const ppIds = Array.from(new Set([...ppByEcru.values()]))
      const ecruByPp = new Map<number, number>()
      for (const [eid, pp] of ppByEcru) ecruByPp.set(pp, eid)

      const collectDefauts = async (typeRef: number, refIds: number[], keyToEcru: (ref: number) => number) => {
        if (refIds.length === 0) return
        const inList = refIds.map((x) => `'${x}'`).join(',')
        const defRows = await queryRaw(
          `SELECT * FROM defaut_qualite WHERE Type_Reference = ${typeRef} AND reference IN (${inList})`,
        )
        const defFixed = await fixEncoding(
          defRows as Record<string, unknown>[], 'defaut_qualite', 'IDdefaut_qualite', ['description', 'type_defaut'],
        )
        for (const d of defFixed) {
          const ecru = keyToEcru(Number((d as any).reference) || 0)
          const targets = finiByEcru.get(ecru) ?? []
          for (const fid of targets) pushQuality(fid, { source: 'Défaut tricotage', author: '', text: texteDefaut(d as Record<string, unknown>) })
        }
      }
      await collectDefauts(2, ecruIds, (ref) => ref)
      await collectDefauts(1, ppIds, (ref) => ecruByPp.get(ref) ?? 0)
    }
    // Rendement validity bounds (the legacy's gxRendementMini / Maxi, lib/rendement-lot.ts): a piece is conforming
    // when its rdt (metrage / poids) falls in [mini, maxi].
    const bornesRdt = bornesRendement(n(raw.rendement_demande), {
      poidsMin: n(fixedRef?.poids_Min), poidsMax: n(fixedRef?.poids_Max),
      laizeMin: n(fixedRef?.laizeHT_Min), laizeMax: n(fixedRef?.laizeHT_Max),
      freinte: n(fixedRef?.freinte), rendement: n(fixedRef?.rendement),
    })
    const hasBounds = bornesRdt !== null
    const rendementMini = bornesRdt?.mini ?? 0
    const rendementMaxi = bornesRdt?.maxi ?? 0

    let rdtSum = 0
    let rdtCount = 0
    const pieces = pieceRows.map((p) => {
      const poids = n(p.poids)
      const metrage = n(p.metrage)
      const rdt = rendementPiece(metrage, poids)
      if (rdt != null) { rdtSum += rdt; rdtCount += 1 }
      const valid = rendementConforme(rdt, bornesRdt)
      return {
        IDstock_fini: Number(p.IDstock_fini),
        numero: (p.numero ?? '').toString() || `#${Number(p.IDstock_fini)}`,
        poids,
        metrage,
        rdt,
        valid,
        quality: qualityByFini.get(Number(p.IDstock_fini)) ?? [],
        // « Valider sans contrôle » (#1419) edits these on the rolls still in stock.
        observations: cleanText(p.observations),
        second_choix: Number(p.second_choix) === 1,
        expedie: Number(p.IDetat_stock_fini) === 4,
      }
    })
    const moyenne_rdt = rdtCount > 0 ? rdtSum / rdtCount : null

    // Freinte Sous-Traitant — legacy computed value (not a stored column).
    //   freinte = 1 - (poids_sst * laize_sst / 100000) * rendementMoyen
    // where rendementMoyen is the pieces' average rdt (COL_Rendement[ligneMoyenne]).
    // Returns a ratio (e.g. 0.8744 → 87.44 %); 0 when any input is missing.
    const poidsSstVal = n(raw.poids_sst)
    const laizeSstVal = n(raw.laize_sst)
    const moyRdtVal = moyenne_rdt ?? 0
    const freinte_sst =
      poidsSstVal !== 0 && laizeSstVal !== 0 && moyRdtVal !== 0
        ? 1 - ((poidsSstVal * laizeSstVal) / 100000) * moyRdtVal
        : 0

    // Client orders this lot serves (#1249). The header's IDcommande_client is
    // only set when the sst order was launched FROM a client line; an order
    // placed ahead (for stock, or before the client order existed) reaches the
    // client through its pieces — the lot's fini rolls, or before any reception
    // the écru pieces affected to the sst line. The header is the last resort.
    const lccIds = new Set<number>()
    for (const p of pieceRows) {
      const l = Number(p.IDligne_commande_client) || 0
      if (l > 0) lccIds.add(l)
    }
    if (lccIds.size === 0 && ligneId > 0) {
      const ecruRows = await query<{ IDligne_commande_client: number | null }>(
        `SELECT IDligne_commande_client FROM stock_ecru
         WHERE IDref_commande_affectation = ${ligneId} AND IDligne_commande_client > 0`,
      )
      for (const r of ecruRows) {
        const l = Number(r.IDligne_commande_client) || 0
        if (l > 0) lccIds.add(l)
      }
    }
    const ccIds = new Set<number>()
    if (lccIds.size > 0) {
      const lccRows = await query<{ IDligne_commande_client: number; IDcommande_client: number | null }>(
        `SELECT IDligne_commande_client, IDcommande_client FROM ligne_commande_client
         WHERE IDligne_commande_client IN (${Array.from(lccIds).join(',')})`,
      )
      for (const r of lccRows) {
        const cc = Number(r.IDcommande_client) || 0
        if (cc > 0) ccIds.add(cc)
      }
    }
    const headerCc = Number(fixedCmd?.IDcommande_client) || 0
    if (ccIds.size === 0 && headerCc > 0) ccIds.add(headerCc)

    const clients: Array<{
      IDcommande_client: number; IDclient: number; nom: string; numero: string | null; ref_client: string | null
    }> = []
    if (ccIds.size > 0) {
      const ccRaw = await query<{ IDcommande_client: number; IDclient: number | null; numero: string | number | null; ref_client: string | null }>(
        // NB: select IDcommande_client — fixEncoding keys its CONVERT repair on it.
        `SELECT IDcommande_client, IDclient, numero, ref_client FROM commande_client
         WHERE IDcommande_client IN (${Array.from(ccIds).join(',')})`,
      )
      const ccRows = ccRaw.length
        ? await fixEncoding(ccRaw, 'commande_client', 'IDcommande_client', ['numero', 'ref_client'])
        : []
      const clientIds = Array.from(new Set(ccRows.map((c) => Number(c.IDclient) || 0).filter((x) => x > 0)))
      const nomById = new Map<number, string>()
      if (clientIds.length > 0) {
        const clRaw = await query<{ IDclient: number; nom: string | null }>(
          `SELECT IDclient, nom FROM client WHERE IDclient IN (${clientIds.join(',')})`,
        )
        const clRows = clRaw.length ? await fixEncoding(clRaw, 'client', 'IDclient', ['nom']) : []
        for (const c of clRows) nomById.set(Number(c.IDclient), (c.nom ?? '').toString())
      }
      for (const cc of ccRows) {
        const IDclient = Number(cc.IDclient) || 0
        if (IDclient <= 0) continue
        clients.push({
          IDcommande_client: Number(cc.IDcommande_client),
          IDclient,
          nom: nomById.get(IDclient) ?? '',
          // commande_client.numero is an integer column on PostgreSQL: coerce, or the
          // localeCompare sort below throws on a lot with 2+ client orders (#1264).
          numero: cc.numero != null ? String(cc.numero) : null,
          ref_client: cc.ref_client ?? null,
        })
      }
      clients.sort((a, b) => (a.numero ?? '').localeCompare(b.numero ?? '', 'fr', { numeric: true }))
    }

    const etat = raw.IDetatLot != null ? Number(raw.IDetatLot) : null
    const etatLabels = await loadEtatLabels()

    res.json({
      IDsuivilot: id,
      lot,
      DATE: raw.DATE ?? null,
      IDcommande_sous_traitant: cmdId,
      IDligne_commande_sous_traitant: ligneId,
      IDsous_traitant: sstId,

      // Récap context
      date_commande: fixedCmd?.date_commande ?? null,
      reference: (fixedRef?.reference ?? '').toString(),
      coloris,
      commentaire: stripRtf(fixedCmd?.commentaire ?? ''),

      // Spec banner (demande) — accented cols via pickKey
      laize_demandee: n(raw.laize_demandee),
      poids_demande: n(raw.poids_demande),
      rendement_demande: n(raw.rendement_demande),
      freinte_demandee: n(pickKey(raw, /^freinte/i)),
      stabH_demandee: n(pickKey(raw, /^stabh_dem/i)),
      stabL_demandee: n(pickKey(raw, /^stabl_dem/i)),

      // Contrôles — Sous-Traitant
      laize_sst: n(raw.laize_sst),
      poids_sst: n(raw.poids_sst),
      rendement_sst: n(raw.rendement_sst),
      freinte_sst, // computed (ratio); UI shows as percentage
      // NULL = not measured, 0 is a measure (#1358).
      stabH_sst: valeurStab(raw.stabH_sst),
      stabL_sst: valeurStab(raw.stabL_sst),

      // Contrôles — Tirelle
      laize_tirelle: n(raw.laize_tirelle),
      poids_tirelle: n(raw.poids_tirelle),
      rendement_tirelle: n(raw.rendement_tirelle),
      stabH_tirelle: valeurStab(raw.stabH_tirelle),
      stabL_tirelle: valeurStab(raw.stabL_tirelle),

      // Vrillage (LIVA #1332, lib/vrillage.ts): null = not measured, 0 is a measure.
      ...(await vrillagesDuLot(id).then((v) => ({
        vrillage_sst: v.sst,
        vrillage_tirelle: v.tirelle,
      }))),
      vrillage_max: VRILLAGE_MAX,

      // Allongement H / L (lib/allongement.ts): Malterre only, null = not measured;
      // the tolerance is the fiche's « Allongement H / L » min · max.
      ...(await (async () => {
        const [m] = await mpsPg()<{ h: number | null; l: number | null }[]>`
          SELECT allongementh_tirelle AS h, allongementl_tirelle AS l FROM suivilot WHERE idsuivilot = ${id}`
        const [f] = IDref_fini > 0 ? await mpsPg()<{ hmin: number; hmax: number; lmin: number; lmax: number }[]>`
          SELECT COALESCE(allongementh_min, 0)::float8 AS hmin, COALESCE(allongementh_max, 0)::float8 AS hmax,
                 COALESCE(allongementl_min, 0)::float8 AS lmin, COALESCE(allongementl_max, 0)::float8 AS lmax
          FROM ref_fini WHERE idref_fini = ${IDref_fini}` : []
        return {
          allongementH_tirelle: valeurAllongement(m?.h),
          allongementL_tirelle: valeurAllongement(m?.l),
          allongement_tolerance: {
            h: { min: Number(f?.hmin ?? 0), max: Number(f?.hmax ?? 0) },
            l: { min: Number(f?.lmin ?? 0), max: Number(f?.lmax ?? 0) },
          },
        }
      })()),

      // Laize utile (LIVA #1448, lib/controles-lot.ts): both sides, 0 = not
      // measured like the laize (hors tout); the tolerance is the fiche's
      // laize utile min · max.
      ...(await (async () => {
        const [m] = await mpsPg()<{ sst: number; tir: number }[]>`
          SELECT COALESCE(laizeutile_sst, 0)::float8 AS sst, COALESCE(laizeutile_tirelle, 0)::float8 AS tir
          FROM suivilot WHERE idsuivilot = ${id}`
        const [f] = IDref_fini > 0 ? await mpsPg()<{ min: number; max: number }[]>`
          SELECT COALESCE(laizeutile_min, 0)::float8 AS min, COALESCE(laizeutile_max, 0)::float8 AS max
          FROM ref_fini WHERE idref_fini = ${IDref_fini}` : []
        return {
          laizeUtile_sst: Number(m?.sst ?? 0),
          laizeUtile_tirelle: Number(m?.tir ?? 0),
          laize_utile_tolerance: { min: Number(f?.min ?? 0), max: Number(f?.max ?? 0) },
        }
      })()),

      // Coloris against the bib (LIVA #1332, lib/coloris-lot.ts).
      coloris_tirelle: lireVerdictColoris((await mpsPg()<{ v: string | null }[]>`
        SELECT coloris_tirelle AS v FROM suivilot WHERE idsuivilot = ${id}`)[0]?.v),
      coloris_controle: await (async () => {
        if (!colorisDemande(avecTeinture)) return { demande: false, bib: null, historique: [] }
        return {
          demande: true,
          bib: (await bibs([IDref_fini_colori])).get(IDref_fini_colori) ?? null,
          historique: await historiqueColoris(IDref_fini, IDref_fini_colori),
        }
      })(),

      // Where the lab tablet stands on this lot (apps/tirelle, lib/tirelle-labo.ts).
      labo: await etatLaboDuLot(id),

      observations: (fixedSelf?.observations ?? '').toString(),
      emplacement_tirelle: (fixedSelf?.emplacement_tirelle ?? '').toString(),

      IDetatLot: etat,
      etat_libelle: etat != null ? etatLabels.get(etat) ?? null : null,
      // The lot's reprises at the dyer, oldest first (lib/reprises.ts).
      reprises: ligneId > 0 && lot ? await reprisesDuLot(ligneId, String(lot)) : [],
      // Its EARLIER passes (Vincent 2026-12-10): both controls as they stood
      // before each reprise, read-only; the current pass is the fields above.
      passes: ligneId > 0 && lot ? await passesDuLot(ligneId, String(lot)) : [],

      pieces,
      moyenne_rdt,
      rendement_mini: hasBounds ? rendementMini : null,
      rendement_maxi: hasBounds ? rendementMaxi : null,

      // ref_fini tolerance bounds → the client flags each contrôle (laize / poids
      // / stab, both Sous-Traitant and Tirelle) as conforme or not. Legacy rules:
      //   laize : laizeHT_Min ≤ val ≤ laizeHT_Max
      //   poids : poids_Min   ≤ val ≤ poids_Max
      //   stab  : val ≥ ref_fini.stab_hauteur / stab_largeur (max shrinkage)
      ...(await cycleDuDetail(id, cmdId, ligneId, lot)),

      // laize = the laize hors tout (laizeHT); the laize utile's bounds are in laize_utile_tolerance.
      ref_bounds: {
        laize_min: n(fixedRef?.laizeHT_Min),
        laize_max: n(fixedRef?.laizeHT_Max),
        poids_min: n(fixedRef?.poids_Min),
        poids_max: n(fixedRef?.poids_Max),
        stab_hauteur: n(fixedRef?.stab_hauteur),
        stab_largeur: n(fixedRef?.stab_largeur),
      },
      clients,
    })
  } catch (err) {
    console.error('Error loading suivi-lot detail:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** One soumission as the detail shows it. */
function soumissionDuDetail(s: SoumissionFait | undefined) {
  return {
    requise: !!s?.requise,
    envoyee_le: s?.envoyeeLe ?? null,
    // The answer to the CURRENT soumission (null while it waits).
    reponse: s?.reponse
      ? { accepte: s.reponse.accepte, commentaire: s.reponse.commentaire, par: s.reponse.par ?? '', le: s.reponse.le.slice(0, 16) }
      : null,
  }
}

/** « Relancer le client » as the detail shows it: non-null while the client's answer
 *  to a soumission is waited. `due` = the day it is ours to chase (again), the rule of
 *  the card's colour (lib/cycle-ennoblissement.ts `relanceClientDue`). */
function relanceClientDuDetail(etape: EtapeLot | null, f: LotFait | undefined) {
  const nature: NatureSoumission | null = etape === 'coloris_soumis' ? 'coloris' : etape === 'soumis' ? 'stabilites' : null
  const s = nature && f ? f[nature] : null
  if (!nature || !s?.envoyeeLe) return null
  const relances = s.relances ?? []
  return { nature, soumis_le: s.envoyeeLe, derniere: relances.at(-1) ?? null, nombre: relances.length, due: relanceClientDue(s)! }
}

/** « Relancer l'ennoblisseur » as the detail shows it: non-null while a received lot
 *  waits for the dyer's controls. `due` = the day it is ours to chase (again), the rule
 *  of the card's colour (lib/cycle-ennoblissement.ts `relanceControleDue`). */
function relanceEnnoblisseurDuDetail(etape: EtapeLot | null, f: LotFait | undefined) {
  const motif = etape ? motifRelanceControle(etape) : null
  if (!motif || !f?.reception) return null
  const relances = (motif === 'tirelle' ? f.relancesTirelle : f.relancesControle) ?? []
  return { motif, recu_le: f.reception, derniere: relances.at(-1) ?? null, nombre: relances.length, due: relanceControleDue(f, motif)! }
}

/** The detail's cycle block: step, the controls the reference asks, what blocks the validation, both
 *  soumissions and the client's answers (LIVA #1313), the « coloris validé », the
 *  clients a RC can go to. */
async function cycleDuDetail(id: number, cmdId: number, ligneId: number, lot: string) {
  const [e, clients] = await Promise.all([
    etapesDesLots([{ id, cmd: cmdId }]).then((m) => m.get(id) ?? null),
    ligneId > 0 && lot.trim() ? clientsDesLots([{ ligne: ligneId, lot }]) : Promise.resolve(new Map<string, ClientDuLot[]>()),
  ])
  const f = e?.fait
  const t = new Date()
  const today = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
  // The card says one thing: the step the flow waits for and since when, against
  // the days it gets (Vincent 2026-11-05: 2 days in « contrôle ennoblisseur » is
  // fine, 5 is a problem). The full list stays behind « Valider le lot ».
  // Nothing left: the lot waits for « Valider le lot », ours, still in its control window.
  const attendu = e && e.etape !== 'valide'
    ? prealableAttendu(e.etape, e.detail) ?? { texte: 'Valider le lot', etape: e.etape, main: 'nous' as const }
    : null
  const fenetre = f && e && attendu?.etape === e.etape ? depuisEtape(f, e.etape) : null
  return {
    etape: e?.etape ?? null,
    prealables: e?.prealables ?? [],
    /** Same list with whose move each is: the Journal tab's « Prochaines étapes ». */
    prealables_detail: (e?.detail ?? []).map((p) => ({ texte: p.texte, main: p.main, etape: p.etape })),
    attendu: attendu
      ? {
        texte: attendu.texte,
        main: attendu.main,
        depuis: fenetre?.depuis ?? null,
        jours: fenetre ? joursOuvresDepuis(fenetre.depuis, today) : null,
        delai: fenetre?.delai ?? null,
      }
      : null,
    recu: !!f?.reception,
    soumissions: { coloris: soumissionDuDetail(f?.coloris), stabilites: soumissionDuDetail(f?.stabilites) },
    relance_client: relanceClientDuDetail(e?.etape ?? null, f),
    relance_ennoblisseur: relanceEnnoblisseurDuDetail(e?.etape ?? null, f),
    ok_ramer_le: f?.okRamerLe ?? null,
    // What the lot's reference asks (Finis › Références, lib/controles-lot.ts).
    controles: f?.controles ?? CONTROLES_PAR_DEFAUT,
    clients_rc: clients.get(cleLotLigne(ligneId, lot)) ?? [],
  }
}

/** A knitting defect as the roll's quality tooltip prints it (the lot's « Défauts »
 *  tab was removed 2026-11-03, the tooltip carries what it showed): « Trou ×6 ·
 *  12/10/2026 », the description on its own line when it says more than the type.
 *  `taille_cm` is NOT centimetres (CLAUDE.md § Data semantics): never printed. */
function texteDefaut(d: Record<string, unknown>): string {
  const typ = cleanText(d.type_defaut)
  const desc = cleanText(d.description)
  const nombre = Number(d.nombre) || 0
  const brut = String(d.DATE ?? d.date ?? '').trim()
  const m = brut.match(/^(\d{4})-?(\d{2})-?(\d{2})/)
  const date = m ? `${m[3]}/${m[2]}/${m[1]}` : ''
  const tete = [[typ || 'Défaut', nombre > 1 ? `×${nombre}` : ''].filter(Boolean).join(' '), date].filter(Boolean).join(' · ')
  return desc && desc.toLowerCase() !== typ.toLowerCase() ? `${tete}\n${desc}` : tete
}

// ── Évolution (trend série) ──────────────────────────────
//
// GET /suivi-lots/:id/serie
//
// Historical série of control measurements for the "Graphique" modal: every
// suivilot sharing the current lot's référence (IDref_fini) AND sous-traitant
// (IDsous_traitant), so the values stay directly comparable (same target spec,
// same supplier). One point per lot. Newest 200 (the UI windows to 50/100/200);
// returned oldest→newest so the chart reads left-to-right in time.
//
// SELECT * (single table) so accented spec columns survive the bridge — every
// metric is read by prefix-regex (pickNum), never named in SQL.
// GET /suivi-lots/:id/journal — who did what on the lot and when, newest first
// (the right panel's « Journal » tab, lib/journal-lot.ts).
suiviLotsRouter.get('/:id/journal', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (!(id > 0)) { res.status(400).json({ error: 'Invalid ID' }); return }
    res.json({ entrees: await lireJournalLot(id) })
  } catch (err) {
    console.error('Error reading suivi-lot journal:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

suiviLotsRouter.get('/:id/serie', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }

    const baseRows = await query<Record<string, unknown>>(
      `SELECT * FROM suivilot WHERE IDsuivilot = ${id}`,
    )
    if (baseRows.length === 0) { res.status(404).json({ error: 'Lot not found' }); return }
    const IDref_fini = Number(baseRows[0].IDref_fini) || 0
    const currentSstId = Number(baseRows[0].IDsous_traitant) || 0

    // The référence label.
    const refRows = IDref_fini > 0
      ? await query<{ reference: string | null }>(`SELECT IDref_fini, reference FROM ref_fini WHERE IDref_fini = ${IDref_fini}`)
      : []
    const [fixedRef] = refRows.length
      ? await fixEncoding(refRows, 'ref_fini', 'IDref_fini', ['reference'])
      : [undefined as any]

    // Every sous-traitant that has worked on this référence (so the UI can let
    // the user switch between them), with names.
    const stNames = new Map<number, string>()
    let sstIds: number[] = []
    if (IDref_fini > 0) {
      const sstRefRows = await query<{ IDsous_traitant: number }>(
        `SELECT IDsous_traitant FROM suivilot WHERE IDref_fini = ${IDref_fini}`,
      )
      sstIds = Array.from(new Set(sstRefRows.map((r) => Number(r.IDsous_traitant) || 0).filter((x) => x > 0)))
      if (sstIds.length > 0) {
        const nameRows = await query<{ IDsous_traitant: number; nom: string | null }>(
          `SELECT IDsous_traitant, nom FROM sous_traitant WHERE IDsous_traitant IN (${sstIds.join(',')})`,
        )
        for (const r of await fixEncoding(nameRows, 'sous_traitant', 'IDsous_traitant', ['nom']))
          stNames.set(Number(r.IDsous_traitant), (r.nom ?? '').toString())
      }
    }
    const sousTraitants = sstIds
      .map((sid) => ({ id: sid, nom: stNames.get(sid) ?? `#${sid}` }))
      .sort((a, b) => a.nom.localeCompare(b.nom))

    // Which sous-traitant to plot: the ?sst query param when valid, else the
    // current lot's own. The modal opens on the lot's sst, then lets the user
    // pick any other that has worked on the same référence.
    const reqSst = parseInt((req.query.sst as string) ?? '', 10)
    const targetSst = !isNaN(reqSst) && reqSst > 0 ? reqSst : currentSstId

    // Scope: same référence + the chosen sous-traitant. If either is missing we
    // can't scope meaningfully — fall back to just this lot.
    const serieRows =
      IDref_fini > 0 && targetSst > 0
        ? await query<Record<string, unknown>>(
            `SELECT TOP 200 * FROM suivilot
             WHERE IDref_fini = ${IDref_fini} AND IDsous_traitant = ${targetSst}
             ORDER BY DATE DESC, IDsuivilot DESC`,
          )
        : baseRows

    // Numeric field by prefix regex (survives accent truncation + case).
    const pickNum = (row: Record<string, unknown>, re: RegExp): number => {
      const k = Object.keys(row).find((key) => re.test(key))
      return k !== undefined ? n(row[k]) : 0
    }
    // A measured stabilité: NULL = not measured, 0 is a measure (#1358).
    const pickStab = (row: Record<string, unknown>, re: RegExp): number | null => {
      const k = Object.keys(row).find((key) => re.test(key))
      return k !== undefined ? valeurStab(row[k]) : null
    }

    // Per-lot points (laize / poids / stab — measured once per lot). Newest-first
    // from SQL → reverse to oldest→newest for the X axis.
    const points = serieRows
      .map((row) => ({
        IDsuivilot: Number(row.IDsuivilot) || 0,
        lot: (row.lot ?? '').toString(),
        date: ((pickKey(row, /^date$/i) as string | null) ?? null),

        laize_sst: pickNum(row, /^laize_sst$/i),
        poids_sst: pickNum(row, /^poids_sst$/i),
        stabH_sst: pickStab(row, /^stabh_sst$/i),
        stabL_sst: pickStab(row, /^stabl_sst$/i),

        laize_tirelle: pickNum(row, /^laize_tir/i),
        poids_tirelle: pickNum(row, /^poids_tir/i),
        stabH_tirelle: pickStab(row, /^stabh_tir/i),
        stabL_tirelle: pickStab(row, /^stabl_tir/i),

        laize_demandee: pickNum(row, /^laize_dem/i),
        poids_demande: pickNum(row, /^poids_dem/i),
        stabH_demandee: pickNum(row, /^stabh_dem/i),
        stabL_demandee: pickNum(row, /^stabl_dem/i),
      }))
      .reverse()

    // Per-roll rendement série: rendement is read per received roll (its actual
    // rdt = metrage/poids), not per lot. Gather every roll (stock_fini) of the
    // in-scope (ligne, lot) pairs, in lot-chronological order, with the lot's
    // target rendement for a reference line.
    const lotsMetaAsc = serieRows
      .map((row) => ({
        suiviId: Number(row.IDsuivilot) || 0,
        ligneId: Number(row.IDligne_commande_sous_traitant) || 0,
        lot: (row.lot ?? '').toString().trim(),
        date: ((pickKey(row, /^date$/i) as string | null) ?? null),
        rendement_demande: pickNum(row, /^rendement_dem/i),
      }))
      .reverse()

    const ligneIds = Array.from(new Set(lotsMetaAsc.map((l) => l.ligneId).filter((x) => x > 0)))
    const rollsByPair = new Map<string, Array<{ IDstock_fini: number; numero: string; poids: number; metrage: number }>>()
    if (ligneIds.length > 0) {
      const sfRows = await query<{
        IDstock_fini: number; IDref_commande_source: number; lot: string | null
        poids: number | null; metrage: number | null; numero: string | null
      }>(
        `SELECT IDstock_fini, IDref_commande_source, lot, poids, metrage, numero
         FROM stock_fini WHERE IDref_commande_source IN (${ligneIds.join(',')})`,
      )
      for (const r of sfRows) {
        const key = `${Number(r.IDref_commande_source) || 0}|${(r.lot ?? '').toString().trim()}`
        const arr = rollsByPair.get(key) ?? []
        arr.push({
          IDstock_fini: Number(r.IDstock_fini) || 0,
          numero: (r.numero ?? '').toString(),
          poids: n(r.poids),
          metrage: n(r.metrage),
        })
        rollsByPair.set(key, arr)
      }
    }

    const rolls: Array<{
      IDstock_fini: number; IDsuivilot: number; numero: string; lot: string
      date: string | null; rdt: number; rendement_demande: number
    }> = []
    for (const lm of lotsMetaAsc) {
      const arr = (rollsByPair.get(`${lm.ligneId}|${lm.lot}`) ?? [])
        .slice()
        .sort((a, b) => a.numero.localeCompare(b.numero) || a.IDstock_fini - b.IDstock_fini)
      for (const roll of arr) {
        rolls.push({
          IDstock_fini: roll.IDstock_fini,
          IDsuivilot: lm.suiviId,
          numero: roll.numero,
          lot: lm.lot,
          date: lm.date,
          rdt: roll.poids > 0 ? roll.metrage / roll.poids : 0,
          rendement_demande: lm.rendement_demande,
        })
      }
    }

    res.json({
      current_id: id,
      reference: (fixedRef?.reference ?? '').toString(),
      sous_traitant_id: targetSst,
      sous_traitant_nom: stNames.get(targetSst) ?? '',
      sous_traitants: sousTraitants,
      points,
      rolls: rolls.slice(-200),
    })
  } catch (err) {
    console.error('Error loading suivi-lot série:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Save Contrôles ───────────────────────────────────────
//
// PUT /suivi-lots/:id — every named column is ASCII → bridge-safe.
suiviLotsRouter.put('/:id', async (req: Request, res: Response) => {
  try {
    if (!(await ensureResponsable(req, res))) return
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const b = req.body ?? {}

    const exists = await query<{ IDsuivilot: number }>(
      `SELECT IDsuivilot FROM suivilot WHERE IDsuivilot = ${id}`,
    )
    if (exists.length === 0) { res.status(404).json({ error: 'Lot not found' }); return }

    // Vrillage first: a refused value (negative…) must leave the lot untouched.
    let vrillages: VrillagesLot
    try {
      // A field the body leaves out keeps its value (a web build older than #1332 sends none).
      const v = await vrillagesDuLot(id)
      for (const [champ, cle] of Object.entries(CHAMPS_VRILLAGE)) {
        if (champ in b) v[cle] = lireSaisieVrillage(champ as ChampVrillage, b[champ])
      }
      vrillages = v
    } catch (e) {
      if (e instanceof VrillageInvalide) { res.status(400).json({ error: 'vrillage_invalide', champ: e.champ, message: e.message }); return }
      throw e
    }
    // Stabilités: empty = not measured (NULL), 0 is a measure (#1358). A field the
    // body leaves out keeps its value.
    const stabs: string[] = []
    try {
      for (const [champ, libelle] of [['stabH_sst', 'Stab H ennoblisseur'], ['stabL_sst', 'Stab L ennoblisseur'], ['stabH_tirelle', 'Stab H Malterre'], ['stabL_tirelle', 'Stab L Malterre']] as const) {
        if (!(champ in b)) continue
        const v = lireSaisieStab(champ, b[champ], libelle)
        stabs.push(`${champ} = ${v === null ? 'NULL' : v}`)
      }
    } catch (e) {
      if (e instanceof StabInvalide) { res.status(400).json({ error: 'stab_invalide', champ: e.champ, message: e.message }); return }
      throw e
    }

    // Allongement H / L (Malterre only): same rule as the stabilités, a field
    // the body leaves out keeps its value.
    const allongements: Array<[ChampAllongement, number | null]> = []
    try {
      for (const [champ, col, libelle] of [['allongementH_tirelle', 'allongementh_tirelle', 'Allongement H'], ['allongementL_tirelle', 'allongementl_tirelle', 'Allongement L']] as const) {
        if (!(champ in b)) continue
        allongements.push([col, lireSaisieAllongement(champ, b[champ], `L’${libelle.toLowerCase()}`)])
      }
    } catch (e) {
      if (e instanceof AllongementInvalide) { res.status(400).json({ error: 'allongement_invalide', champ: e.champ, message: e.message }); return }
      throw e
    }

    // Laize utile (#1448), both sides: 0 / empty = not measured, like the laize.
    // A field the body leaves out keeps its value.
    const laizesUtiles: Array<['laizeutile_sst' | 'laizeutile_tirelle', number]> = []
    for (const [champ, col, libelle] of [['laizeUtile_sst', 'laizeutile_sst', 'ennoblisseur'], ['laizeUtile_tirelle', 'laizeutile_tirelle', 'Malterre']] as const) {
      if (!(champ in b)) continue
      const brut = b[champ]
      const s = brut === null || brut === undefined ? '' : String(brut).trim().replace(',', '.')
      const v = s === '' ? 0 : Number(s)
      if (!Number.isFinite(v) || v < 0 || v > 400) {
        res.status(400).json({ error: 'laize_utile_invalide', champ, message: `Laize utile ${libelle} : un nombre de 0 à 400 cm.` })
        return
      }
      laizesUtiles.push([col, Math.round(v * 10) / 10])
    }

    // The tirelle's location is a box of the lab's shelf (A1 to F8, #1380), picked,
    // never typed: « vider la boîte » finds its lots by that exact name. The form
    // sends every field on « Enregistrer », so what was stored before the boxes
    // (« Carton ») passes while it is left as it is; a NEW value is a box or empty.
    // A field the body leaves out keeps its value.
    let emplacement: string | null = null
    if ('emplacement_tirelle' in b) {
      const saisi = typeof b.emplacement_tirelle === 'string' ? b.emplacement_tirelle.trim() : ''
      const [avant] = await mpsPg()<{ v: string | null }[]>`SELECT trim(emplacement_tirelle::text) AS v FROM suivilot WHERE idsuivilot = ${id}`
      if (saisi === (avant?.v ?? '')) emplacement = saisi
      else if (saisi === '') emplacement = ''
      else {
        const boite = lireBoite(saisi)
        if (!boite) {
          res.status(400).json({ error: 'boite_inconnue', message: 'L’emplacement de la tirelle est une boîte, de A1 à F8.' })
          return
        }
        emplacement = boite
      }
    }

    // Both sides before, for the lot's Journal (lib/journal-lot.ts).
    const cotesAvant = await lireMesuresCotes(id)
    await query(
      `UPDATE suivilot SET
         laize_sst = ${n(b.laize_sst)}, poids_sst = ${n(b.poids_sst)}, rendement_sst = ${n(b.rendement_sst)},
         laize_tirelle = ${n(b.laize_tirelle)}, poids_tirelle = ${n(b.poids_tirelle)}, rendement_tirelle = ${n(b.rendement_tirelle)},
         ${stabs.map((x) => `${x}, `).join('')}
         observations = ${sqlText(b.observations)}${emplacement === null ? '' : `, emplacement_tirelle = ${sqlText(emplacement)}`}
       WHERE IDsuivilot = ${id}`,
    )
    await ecrireVrillages(id, vrillages)
    for (const [col, v] of allongements) {
      if (col === 'allongementh_tirelle') await mpsPg()`UPDATE suivilot SET allongementh_tirelle = ${v} WHERE idsuivilot = ${id}`
      else await mpsPg()`UPDATE suivilot SET allongementl_tirelle = ${v} WHERE idsuivilot = ${id}`
    }
    for (const [col, v] of laizesUtiles) {
      if (col === 'laizeutile_sst') await mpsPg()`UPDATE suivilot SET laizeutile_sst = ${v} WHERE idsuivilot = ${id}`
      else await mpsPg()`UPDATE suivilot SET laizeutile_tirelle = ${v} WHERE idsuivilot = ${id}`
    }
    const parLot = req.userId !== undefined ? await auteur(req.userId) : null
    // The coloris verdict (#1332): 'conforme' | 'ecart' | null; left as is when absent.
    if ('coloris_tirelle' in b) {
      if (b.coloris_tirelle !== null && b.coloris_tirelle !== '' && !lireVerdictColoris(b.coloris_tirelle)) {
        res.status(400).json({ error: 'coloris_invalide' }); return
      }
      await mpsPg()`UPDATE suivilot SET coloris_tirelle = ${lireVerdictColoris(b.coloris_tirelle)} WHERE idsuivilot = ${id}`
    }
    // The Journal keeps what this save changed, per side — never the whole form.
    await noterMesures(id, cotesAvant, await lireMesuresCotes(id), parLot)
    res.json({ ok: true })
  } catch (err) {
    console.error('Error saving suivi-lot:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Change lot état (immediate, no edit-mode) ────────────
//
// POST /suivi-lots/:id/etat { etat }
//
// The responsable qualité's only two manual verdicts: Valider (3) or Reprendre
// (2). Other états are system-driven (1 on reception, 5 on soumission, 1 again
// on rework re-reception) and rejected here. Gated by responsable_qualite.
suiviLotsRouter.post('/:id/etat', async (req: Request, res: Response) => {
  try {
    if (!(await ensureResponsable(req, res))) return
    const id = parseInt(req.params.id, 10)
    const etat = parseInt(req.body?.etat, 10)
    if (isNaN(id) || isNaN(etat)) { res.status(400).json({ error: 'Invalid input' }); return }
    // Only Valider (3) / Reprendre (2) are user-driven transitions.
    if (etat !== 2 && etat !== 3) {
      res.status(400).json({ error: 'Transition non autorisée : seules « Valider » (3) et « Reprendre » (2) sont permises.' })
      return
    }

    // Reprendre OPENS a reprise (lib/reprises.ts): its motif is required, the
    // lot's rolls still in stock go « En reprise » with it, the lot keeps the
    // dyer's number (never an « R »).
    if (etat === 2) {
      const motif = typeof req.body?.motif === 'string' ? req.body.motif.trim() : ''
      if (!motif) { res.status(400).json({ error: 'motif_requis', message: 'Indiquez le motif de la reprise.' }); return }
      const base = await query<{ IDligne_commande_sous_traitant: number | null; lot: string | null }>(
        `SELECT IDligne_commande_sous_traitant, lot FROM suivilot WHERE IDsuivilot = ${id}`,
      )
      const ligneId = Number(base[0]?.IDligne_commande_sous_traitant) || 0
      const lot = (base[0]?.lot ?? '').toString().trim()
      if (!(ligneId > 0) || !lot) { res.status(404).json({ error: 'Lot introuvable' }); return }
      try {
        // 'teinture' re-dyes the lot: its coloris is submitted again (LIVA #1313).
        const nature = req.body?.nature === 'teinture' ? 'teinture' : 'rame'
        await ouvrirReprise({ ligneId, lot, motif, nature, par: { id: req.userId ?? 0, nom: req.userId ? await nomUtilisateur(req.userId) : '' } })
      } catch (err) {
        if (err instanceof RepriseRefusee) { res.status(409).json({ error: err.code, message: err.message }); return }
        throw err
      }
      if (canNameAccented()) await query(`UPDATE suivilot SET approuvé_qualité = 0 WHERE IDsuivilot = ${id}`)
      res.json({ ok: true })
      return
    }

    // « Valider le lot » only once nothing is left to do (LIVA #1304): both
    // controls, the soumission and the client's yes, every rapport de contrôle owed.
    const cycle = await etapeDuLot(id)
    if (cycle && cycle.prealables.length > 0) {
      res.status(409).json({
        error: 'prealables',
        message: `Le lot ne peut pas encore être validé : ${cycle.prealables.join(' · ')}.`,
        prealables: cycle.prealables,
      })
      return
    }

    await query(`UPDATE suivilot SET IDetatLot = ${etat} WHERE IDsuivilot = ${id}`)
    await noterLot({ idsuivilot: id, evenement: 'etat', detail: 'Lot validé', par: req.userId ? { id: req.userId, nom: await nomUtilisateur(req.userId) } : null })
    // Validation flag lives in the accented `approuvé_qualité` column — skipped
    // only on the Linux HFSQL bridge, where IDetatLot was the source of truth.
    if (canNameAccented()) {
      await query(`UPDATE suivilot SET approuvé_qualité = ${etat === 3 ? 1 : 0} WHERE IDsuivilot = ${id}`)
    }

    // Cascade the verdict onto the lot's received rolls (stock_fini), keyed on
    // (IDref_commande_source = ligne, lot) like the détail/pièces query.
    // (Reprendre (2) returned above: ouvrirReprise() puts the rolls in état 2.)
    //   • Valider (3) → IDetat_stock_fini = 3 "Validé": the rolls leave "En
    //     contrôle" and become available finished stock. Without this the rolls
    //     stayed stuck at 1 after the lot was validated (reported bug).
    // Guard out only Expédié (4) rolls so a verdict never pulls an already-shipped
    // roll backwards; every other state (1/2/3/5) follows the lot verdict.
    // Best-effort: a failure here must not fail the verdict the user just recorded.
    if (etat === 3) {
      try {
        const base = await query<{ IDligne_commande_sous_traitant: number | null; lot: string | null }>(
          `SELECT IDligne_commande_sous_traitant, lot FROM suivilot WHERE IDsuivilot = ${id}`,
        )
        const ligneId = Number(base[0]?.IDligne_commande_sous_traitant) || 0
        const lot = (base[0]?.lot ?? '').toString().trim()
        if (ligneId > 0 && lot) {
          await query(
            `UPDATE stock_fini SET IDetat_stock_fini = ${etat}
             WHERE IDref_commande_source = ${ligneId} AND lot = '${esc(lot)}'
               AND (IDetat_stock_fini IS NULL OR IDetat_stock_fini <> 4)`,
          )
        }
      } catch (err) {
        console.error(`Roll état cascade failed for suivilot=${id} (etat=${etat}):`, err)
      }
    }

    res.json({ ok: true, commande_a_cloturer: await commandeACloturer(id) })
  } catch (err) {
    console.error('Error changing suivi-lot état:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── « Valider sans contrôle » (LIVA #1419) ───────────────
//
// POST /suivi-lots/:id/valider-sans-controle
//   { motif, rouleaux: [{ id, second_choix, observations }] }
//
// A lot the controls will never come for (unusable, settled with the dyer, no
// tirelle coming): validated anyway under its own right, motif required and
// journaled. The same window marks its rolls 2e choix and writes a note on
// each, in one transaction with the verdict. Refused on a lot not received,
// in reprise or already validated. Shipped rolls are never touched.
const sansControleBody = z.object({
  motif: z.string().trim().min(1).max(2000),
  rouleaux: z.array(z.object({
    id: z.number().int().positive(),
    second_choix: z.boolean(),
    observations: z.string().max(2000),
  })).max(500),
})

suiviLotsRouter.post('/:id/valider-sans-controle', async (req: Request, res: Response) => {
  try {
    if (!(await ensureResponsable(req, res))) return
    if (!(await userHasPermission(req.userId!, isEffectiveAdmin(req), 'valider_lot_sans_controle'))) {
      res.status(403).json({ error: 'permission denied: valider_lot_sans_controle' }); return
    }
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid input' }); return }
    const parsed = sansControleBody.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'motif_requis', message: 'Indiquez pourquoi le lot est validé sans contrôle.' }); return
    }
    const { motif, rouleaux } = parsed.data

    const cycle = await etapeDuLot(id)
    if (!cycle) { res.status(404).json({ error: 'Lot introuvable' }); return }
    if (cycle.etape === 'valide') { res.status(409).json({ error: 'deja_valide', message: 'Le lot est déjà validé.' }); return }
    if (cycle.etape === 'en_reprise') { res.status(409).json({ error: 'en_reprise', message: 'Le lot est en reprise chez l’ennoblisseur.' }); return }
    if (!cycle.fait.reception) { res.status(409).json({ error: 'non_recu', message: 'Le lot n’est pas encore reçu.' }); return }

    const sql = mpsPg()
    const base = await sql<{ ligne: number; lot: string | null }[]>`
      SELECT idligne_commande_sous_traitant AS ligne, lot FROM suivilot WHERE idsuivilot = ${id}`
    const ligneId = Number(base[0]?.ligne) || 0
    const lot = (base[0]?.lot ?? '').toString().trim()
    if (!(ligneId > 0) || !lot) { res.status(404).json({ error: 'Lot introuvable' }); return }

    // Only the lot's own rolls, never a shipped one.
    const duLot = await sql<{ id: number }[]>`
      SELECT idstock_fini AS id FROM stock_fini
      WHERE idref_commande_source = ${ligneId} AND lot = ${lot}
        AND (idetat_stock_fini IS NULL OR idetat_stock_fini <> 4)`
    const permis = new Set(duLot.map((r) => Number(r.id)))
    const etranger = rouleaux.find((r) => !permis.has(r.id))
    if (etranger) {
      res.status(409).json({ error: 'rouleau_hors_lot', message: 'Un rouleau n’est pas (ou plus) dans ce lot en stock.' }); return
    }

    const par = { id: req.userId ?? 0, nom: req.userId ? await nomUtilisateur(req.userId) : '' }
    await sql.begin(async (tr) => {
      const t = tr as unknown as Sql // postgres.js typing: TransactionSql loses its call signatures
      for (const r of rouleaux) {
        await t`UPDATE stock_fini SET second_choix = ${r.second_choix ? 1 : 0}, observations = ${r.observations.trim()}
                WHERE idstock_fini = ${r.id}`
      }
      await t`UPDATE suivilot SET idetatlot = 3, approuve_qualite = 1 WHERE idsuivilot = ${id}`
      await t`UPDATE stock_fini SET idetat_stock_fini = 3
              WHERE idref_commande_source = ${ligneId} AND lot = ${lot}
                AND (idetat_stock_fini IS NULL OR idetat_stock_fini <> 4)`
      const nbSecond = rouleaux.filter((r) => r.second_choix).length
      const detail = nbSecond > 0 ? `${motif} · ${nbSecond} rouleau${nbSecond > 1 ? 'x' : ''} en 2e choix` : motif
      await noterLot({ idsuivilot: id, evenement: 'valide_sans_controle', detail, par, sql: t })
    })
    res.json({ ok: true, commande_a_cloturer: await commandeACloturer(id) })
  } catch (err) {
    console.error('Error validating suivi-lot without controls:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Réponse du client à la soumission (LIVA #1304) ───────
//
// POST /suivi-lots/:id/reponse-client { accepte, commentaire }
//
// Recorded on the legacy reponse_soumission (+ who / when / why, 0029). An
// acceptance unblocks the validation; a refusal (why required) leaves
// « Reprendre » as the way on. The latest answer given after the latest
// soumission is the one that counts (lib/cycle-ennoblissement.ts).
const reponseBody = z.object({
  accepte: z.boolean(),
  commentaire: z.string().max(2000).optional(),
  /** Which soumission it answers (LIVA #1313); default: the one awaiting an answer. */
  nature: z.enum(['coloris', 'stabilites']).optional(),
})

suiviLotsRouter.post('/:id/reponse-client', async (req: Request, res: Response) => {
  try {
    if (!(await ensureResponsable(req, res))) return
    const id = parseInt(req.params.id, 10)
    const parsed = reponseBody.safeParse(req.body)
    if (isNaN(id) || !parsed.success) { res.status(400).json({ error: 'Invalid input' }); return }
    const commentaire = (parsed.data.commentaire ?? '').trim()
    if (!parsed.data.accepte && !commentaire) {
      res.status(400).json({ error: 'commentaire_requis', message: 'Indiquez pourquoi le client refuse le lot.' })
      return
    }
    const sql = mpsPg()
    const [s] = await sql<{ cmd: number; ligne: number; lot: string }[]>`
      SELECT COALESCE(idcommande_sous_traitant, 0) AS cmd, COALESCE(idligne_commande_sous_traitant, 0) AS ligne, trim(lot::text) AS lot
      FROM suivilot WHERE idsuivilot = ${id}`
    if (!s) { res.status(404).json({ error: 'Lot introuvable' }); return }
    const cycle = await etapeDuLot(id)
    const enAttente = (n: NatureSoumission) => !!cycle?.fait[n].envoyeeLe && !cycle.fait[n].reponse
    const nature: NatureSoumission = parsed.data.nature ?? (enAttente('coloris') ? 'coloris' : 'stabilites')
    if (!cycle?.fait[nature].envoyeeLe) {
      res.status(409).json({
        error: 'pas_de_soumission',
        message: `Aucune soumission ${nature === 'coloris' ? 'coloris' : 'des stabilités'} n’a été envoyée pour ce lot.`,
      })
      return
    }
    if (cycle.etape === 'valide') {
      res.status(409).json({ error: 'lot_valide', message: 'Le lot est déjà validé.' })
      return
    }
    const clients = await clientsDesLots([{ ligne: Number(s.ligne), lot: s.lot }])
    // A lot not received yet has no roll to name its client (a coloris answer
    // before the stenter, LIVA #1313): the soumission's client order does.
    const idclient = (clients.get(cleLotLigne(Number(s.ligne), s.lot)) ?? [])[0]?.idclient ?? (await (async () => {
      const [r] = await sql<{ idclient: number }[]>`
        SELECT cc.idclient FROM soumission_lot sl
        JOIN commande_client cc ON cc.idcommande_client = sl.idcommande_client
        WHERE sl.idsuivilot = ${id} AND sl.nature = ${nature}
        ORDER BY sl.envoyee_le DESC LIMIT 1`
      return Number(r?.idclient) || 0
    })())
    const par = req.userId ? await nomUtilisateur(req.userId) : ''
    await sql`
      INSERT INTO reponse_soumission (date, reponse, idcommande_sous_traitant, idclient, lot, commentaire, saisi_le, saisi_par_id, saisi_par, idsuivilot, nature)
      VALUES (CURRENT_DATE, ${parsed.data.accepte ? 1 : 0}, ${Number(s.cmd)}, ${idclient}, ${s.lot}, ${commentaire || null},
              now(), ${req.userId ?? 0}, ${par}, ${id}, ${nature})`
    res.json({ ok: true })
  } catch (err) {
    console.error('Error recording soumission answer:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── « Coloris validé » mail to the dyer (LIVA #1313) ──────────────────────────
//
// The client accepted the coloris of a lot still at the dyer: we tell the
// dyer to put it on the stenter. Until 2026-10-22 Pierre-Emmanuel forwarded
// the client's answer with « Lot à ramer stp » (contact@, 2025 → 2026); the
// mail is journaled in ok_a_ramer_envoi — the cycle reads it (« En rame »).
//   GET  /suivi-lots/:id/ok-ramer/email-defaults
//   POST /suivi-lots/:id/ok-ramer/email

interface LotOkRamer {
  id: number
  cmd: number
  lot: string
  idsousTraitant: number
  sousTraitant: string
  reference: string
  coloris: string
  commentaireClient: string
}

/** The lot, when its « coloris validé » may leave (coloris accepted, not received). */
async function lotOkRamer(req: Request, res: Response): Promise<LotOkRamer | null> {
  const id = parseInt(req.params.id, 10)
  if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return null }
  const [s] = await mpsPg()<{ cmd: number; lot: string; sst: number; sst_nom: string | null; reference: string | null; coloris: string | null }[]>`
    SELECT COALESCE(s.idcommande_sous_traitant, 0) AS cmd, trim(s.lot::text) AS lot, COALESCE(s.idsous_traitant, 0) AS sst,
           st.nom::text AS sst_nom, rf.reference::text AS reference,
           CASE WHEN COALESCE(rf.avec_teinture, 1) = 0 THEN ce.reference::text ELSE COALESCE(rfc.reference::text, ce.reference::text) END AS coloris
    FROM suivilot s
    LEFT JOIN sous_traitant st ON st.idsous_traitant = s.idsous_traitant
    LEFT JOIN ref_fini rf ON rf.idref_fini = s.idref_fini
    LEFT JOIN ref_fini_colori rfc ON rfc.idref_fini_colori = s.idcoloris
    LEFT JOIN colori_ecru ce ON ce.idcolori_ecru = s.idcoloris
    WHERE s.idsuivilot = ${id}`
  if (!s) { res.status(404).json({ error: 'Lot introuvable' }); return null }
  const cycle = await etapeDuLot(id)
  if (!cycle || (cycle.etape !== 'ok_ramer_a_envoyer' && cycle.etape !== 'en_rame')) {
    res.status(409).json({
      error: 'pas_ok_ramer',
      message: 'La validation du coloris part quand le client a accepté le coloris d’un lot pas encore réceptionné.',
    })
    return null
  }
  return {
    id, cmd: Number(s.cmd), lot: s.lot, idsousTraitant: Number(s.sst), sousTraitant: (s.sst_nom ?? '').trim(),
    reference: (s.reference ?? '').trim(), coloris: (s.coloris ?? '').trim(),
    commentaireClient: cycle.fait.coloris.reponse?.commentaire ?? '',
  }
}

type DestinataireContact = { email: string; name?: string; source: 'contact'; contactId: number }

/** The dyer's contacts for a mail about a lot: those who receive the soumissions
 *  pre-selected, its other visible contacts offered. `repliCommande`: a dyer
 *  without any soumission contact (TAD) gets those of its bons de commande
 *  pre-selected instead of an empty « À ». */
async function destinatairesEnnoblisseur(idsousTraitant: number, repliCommande = false): Promise<{ selected: DestinataireContact[]; suggestions: DestinataireContact[] }> {
  const lus = idsousTraitant > 0
    ? await mpsPg()<{ id: number; nom: string | null; prenom: string | null; mail: string | null; soumission: number; commande: number; visible: number }[]>`
        SELECT idcontact AS id, nom::text AS nom, prenom::text AS prenom, mail::text AS mail,
               COALESCE(envoi_soumission, 0)::int AS soumission, COALESCE(envoi_commande, 0)::int AS commande,
               COALESCE(est_visible, 1)::int AS visible
        FROM contact WHERE idsous_traitant = ${idsousTraitant} ORDER BY idcontact`
    : []
  const sansSoumission = repliCommande && !lus.some((c) => Number(c.soumission) === 1 && Number(c.visible) !== 0)
  const contacts = sansSoumission ? lus.map((c) => ({ ...c, soumission: c.commande })) : lus
  const selected: DestinataireContact[] = []
  const suggestions: DestinataireContact[] = []
  const vus = new Set<string>()
  for (const c of contacts) {
    const mail = (c.mail ?? '').trim()
    if (Number(c.visible) === 0 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) || vus.has(mail.toLowerCase())) continue
    vus.add(mail.toLowerCase())
    const name = [c.prenom, c.nom].map((x) => (x ?? '').trim()).filter(Boolean).join(' ')
    const r: DestinataireContact = { email: mail, source: 'contact', contactId: Number(c.id), ...(name ? { name } : {}) }
    if (Number(c.soumission) === 1) selected.push(r)
    else suggestions.push(r)
  }
  return { selected, suggestions }
}

suiviLotsRouter.get('/:id/ok-ramer/email-defaults', async (req: Request, res: Response) => {
  try {
    const l = await lotOkRamer(req, res)
    if (!l) return
    const { selected, suggestions } = await destinatairesEnnoblisseur(l.idsousTraitant)
    const article = [l.reference, l.coloris].filter(Boolean).join(' · ')
    res.json({
      recipients: { selected, suggestions },
      subject: `Coloris validé - Lot ${l.lot}${l.cmd ? ` - commande ${l.cmd}` : ''}`,
      body:
        `Bonjour,\n\n` +
        `Le client a accepté le coloris du lot ${l.lot}${article ? ` (${article}` : ''}${l.cmd ? `${article ? ', ' : ' ('}notre commande ${l.cmd})` : article ? ')' : ''} : vous pouvez le ramer.\n\n` +
        (l.commentaireClient ? `Remarque du client : « ${l.commentaireClient} »\n\n` : '') +
        `Cordialement,`,
      sousTraitantNom: l.sousTraitant,
      numero: l.lot,
    })
  } catch (err) {
    console.error('Error building ok à ramer email defaults:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const okRamerBody = z.object({
  to: z.array(z.string().email()).min(1, 'At least one recipient is required'),
  cc: z.array(z.string().email()).optional(),
  bcc: z.array(z.string().email()).optional(),
  subject: z.string().min(1).max(500),
  body: z.string().min(1).max(20000),
  extra_attachments: z.array(z.object({
    filename: z.string().min(1).max(255),
    content_base64: z.string().min(1),
    content_type: z.string().min(1).max(100),
  })).optional(),
  dev_skip_send: z.boolean().optional(),
})

suiviLotsRouter.post('/:id/ok-ramer/email', async (req: Request, res: Response) => {
  try {
    if (!(await ensureResponsable(req, res))) return
    const parsed = okRamerBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const l = await lotOkRamer(req, res)
    if (!l) return
    const nom = await nomUtilisateur(req.userId!)
    const devSkip = parsed.data.dev_skip_send === true && process.env.NODE_ENV !== 'production'
    let messageId: string
    if (devSkip) {
      messageId = `dev-skip-${Date.now()}`
      console.log(`[dev-skip-send] ok à ramer lot=${l.lot} — fake send to ${parsed.data.to.join(', ')}`)
    } else {
      const from = await getUserEmail(req.userId!)
      if (!from) {
        res.status(400).json({
          error: 'no_sender_email',
          message: "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans Paramètres › Utilisateurs.",
        })
        return
      }
      const attachments = (parsed.data.extra_attachments ?? []).map((a) => ({
        filename: a.filename, content: Buffer.from(a.content_base64, 'base64'), contentType: a.content_type,
      }))
      messageId = await sendMail({
        from,
        fromName: `${nom} — ETS Malterre`,
        to: parsed.data.to,
        cc: parsed.data.cc,
        bcc: parsed.data.bcc,
        subject: parsed.data.subject,
        body: parsed.data.body,
        attachments: attachments.length > 0 ? attachments : undefined,
      })
    }
    await enregistrerOkRamer({
      idsuivilot: l.id, idcommande: l.cmd, lot: l.lot,
      par: { id: req.userId ?? 0, nom }, destinataires: [...parsed.data.to, ...(parsed.data.cc ?? [])],
    })
    res.json({ ok: true, messageId })
  } catch (err) {
    console.error('Error sending ok à ramer:', err)
    const message = err instanceof Error ? err.message : 'Internal server error'
    res.status(500).json({ error: 'send_failed', message })
  }
})

// ── « Relancer le client » (Vincent 2026-11-27) ──────────────────────────────
//
// The client has 5 working days to answer a soumission (coloris or stabilités);
// beyond, the lot is red « relancer le client ». The relance IS this e-mail, sent
// from ETM to the client's soumission contacts and recorded in relance_soumission
// (lib/soumission-lot.ts): the lot is calm again for 5 working days, then red
// again, and so on (lib/cycle-ennoblissement.ts `relanceClientDue`). The client's
// own delay never restarts. Offered while the answer is waited, whatever the day.
//   GET  /suivi-lots/:id/relance-client/email-defaults
//   POST /suivi-lots/:id/relance-client/email

interface LotRelanceClient extends LotARelancer {
  id: number
  cmd: number
  idsousTraitant: number
  idclient: number
  client: string
}

const MAIL_VALIDE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** The lot, while the client's answer to one of its soumissions is waited. */
async function lotRelanceClient(req: Request, res: Response): Promise<LotRelanceClient | null> {
  const id = parseInt(req.params.id, 10)
  if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return null }
  const sql = mpsPg()
  const [s] = await sql<{ cmd: number; ligne: number; lot: string; sst: number; idref_fini: number; reference: string | null; coloris: string | null }[]>`
    SELECT COALESCE(s.idcommande_sous_traitant, 0) AS cmd, COALESCE(s.idligne_commande_sous_traitant, 0) AS ligne,
           trim(s.lot::text) AS lot, COALESCE(s.idsous_traitant, 0) AS sst, COALESCE(s.idref_fini, 0) AS idref_fini,
           rf.reference::text AS reference,
           CASE WHEN COALESCE(rf.avec_teinture, 1) = 0 THEN ce.reference::text ELSE COALESCE(rfc.reference::text, ce.reference::text) END AS coloris
    FROM suivilot s
    LEFT JOIN ref_fini rf ON rf.idref_fini = s.idref_fini
    LEFT JOIN ref_fini_colori rfc ON rfc.idref_fini_colori = s.idcoloris
    LEFT JOIN colori_ecru ce ON ce.idcolori_ecru = s.idcoloris
    WHERE s.idsuivilot = ${id}`
  if (!s) { res.status(404).json({ error: 'Lot introuvable' }); return null }
  const cycle = await etapeDuLot(id)
  const nature: NatureSoumission | null = cycle?.etape === 'coloris_soumis' ? 'coloris' : cycle?.etape === 'soumis' ? 'stabilites' : null
  const fait = nature ? cycle!.fait[nature] : null
  if (!nature || !fait?.envoyeeLe) {
    res.status(409).json({ error: 'pas_en_attente', message: 'Ce lot n’attend pas de réponse du client.' })
    return null
  }
  // The client: the order the soumission named; a soumission from before
  // soumission_lot (2026-10-22) has only the lot's pieces to name it.
  const [sl] = await sql<{ idclient: number; client: string | null; ref_client: string | null }[]>`
    SELECT cc.idclient, c.nom::text AS client, cc.ref_client::text AS ref_client
    FROM soumission_lot sl
    JOIN commande_client cc ON cc.idcommande_client = sl.idcommande_client
    LEFT JOIN client c ON c.idclient = cc.idclient
    WHERE sl.idsuivilot = ${id} AND sl.nature = ${nature}
    ORDER BY sl.envoyee_le DESC LIMIT 1`
  const parPieces = sl ? null : (await clientsDesLots([{ ligne: Number(s.ligne), lot: s.lot }])).get(cleLotLigne(Number(s.ligne), s.lot))?.[0] ?? null
  const idclient = Number(sl?.idclient ?? parPieces?.idclient) || 0
  const [d] = idclient > 0 && Number(s.idref_fini) > 0
    ? await sql<{ designation: string | null }[]>`
        SELECT designation::text AS designation FROM designation_client
        WHERE idclient = ${idclient} AND idref_fini = ${Number(s.idref_fini)} AND COALESCE(archive, 0) = 0
        ORDER BY iddesignation_client LIMIT 1`
    : []
  return {
    id, cmd: Number(s.cmd), lot: s.lot, nature, soumisLe: fait.envoyeeLe, relances: fait.relances ?? [], recu: !!cycle!.fait.reception,
    idsousTraitant: Number(s.sst), reference: (s.reference ?? '').trim(), coloris: (s.coloris ?? '').trim(),
    idclient, client: (sl?.client ?? parPieces?.nom ?? '').trim(),
    designation: (d?.designation ?? '').trim(), refCommandeClient: (sl?.ref_client ?? '').trim(),
  }
}

suiviLotsRouter.get('/:id/relance-client/email-defaults', async (req: Request, res: Response) => {
  try {
    const l = await lotRelanceClient(req, res)
    if (!l) return
    const sql = mpsPg()
    type Contact = { id: number; nom: string | null; prenom: string | null; mail: string | null; soumission: number; visible: number; du_client: boolean }
    // To: the client's soumission contacts (those the soumission went to in copy).
    // Offered: its other contacts, and the dyer's soumission contacts while it holds the lot.
    const sst = l.nature === 'coloris' && !l.recu ? l.idsousTraitant : 0
    const contacts = await sql<Contact[]>`
      SELECT idcontact AS id, nom::text AS nom, prenom::text AS prenom, mail::text AS mail,
             COALESCE(envoi_soumission, 0)::int AS soumission, COALESCE(est_visible, 1)::int AS visible,
             (${l.idclient} > 0 AND idclient = ${l.idclient}) AS du_client
      FROM contact
      WHERE (${l.idclient} > 0 AND idclient = ${l.idclient})
         OR (${sst} > 0 AND idsous_traitant = ${sst} AND COALESCE(envoi_soumission, 0) = 1)
      ORDER BY idcontact`
    type Destinataire = { email: string; name?: string; source: 'contact'; contactId: number }
    const selected: Destinataire[] = []
    const suggestions: Destinataire[] = []
    const vus = new Set<string>()
    for (const c of [...contacts.filter((x) => x.du_client), ...contacts.filter((x) => !x.du_client)]) {
      const mail = (c.mail ?? '').trim()
      if (Number(c.visible) === 0 || !MAIL_VALIDE.test(mail) || vus.has(mail.toLowerCase())) continue
      vus.add(mail.toLowerCase())
      const name = [c.prenom, c.nom].map((x) => (x ?? '').trim()).filter(Boolean).join(' ')
      const r: Destinataire = { email: mail, source: 'contact', contactId: Number(c.id), ...(name ? { name } : {}) }
      if (c.du_client && Number(c.soumission) === 1) selected.push(r)
      else suggestions.push(r)
    }
    res.json({
      recipients: { selected, suggestions }, ...mailRelanceClient(l), sousTraitantNom: l.client, numero: l.lot,
      // The next relance day the dialog proposes, changeable now only (migration 0114).
      relance: relanceDialogue(aujourdhuiParis(), RELANCE_J.soumis),
    })
  } catch (err) {
    console.error('Error building relance client email defaults:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** The relance mail, with the next relance day chosen in the dialog (0114; absent = the one proposed). */
const relanceClientBody = okRamerBody.extend({ relance_le: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() })

suiviLotsRouter.post('/:id/relance-client/email', async (req: Request, res: Response) => {
  try {
    if (!(await ensureResponsable(req, res))) return
    const parsed = relanceClientBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    // Checked before the mail leaves: the next day is written with the relance, once.
    const relance = relanceChoisie(aujourdhuiParis(), RELANCE_J.soumis, parsed.data.relance_le)
    if (relance.refus) { res.status(400).json({ error: 'relance_invalide', message: relance.refus }); return }
    const l = await lotRelanceClient(req, res)
    if (!l) return
    const nom = await nomUtilisateur(req.userId!)
    const devSkip = parsed.data.dev_skip_send === true && process.env.NODE_ENV !== 'production'
    let messageId: string
    if (devSkip) {
      messageId = `dev-skip-${Date.now()}`
      console.log(`[dev-skip-send] relance client lot=${l.lot} (${l.nature}) — fake send to ${parsed.data.to.join(', ')}`)
    } else {
      const from = await getUserEmail(req.userId!)
      if (!from) {
        res.status(400).json({
          error: 'no_sender_email',
          message: "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans Paramètres › Utilisateurs.",
        })
        return
      }
      const attachments = (parsed.data.extra_attachments ?? []).map((a) => ({
        filename: a.filename, content: Buffer.from(a.content_base64, 'base64'), contentType: a.content_type,
      }))
      messageId = await sendMail({
        from,
        fromName: `${nom} — ETS Malterre`,
        to: parsed.data.to,
        cc: parsed.data.cc,
        bcc: parsed.data.bcc,
        subject: parsed.data.subject,
        body: parsed.data.body,
        attachments: attachments.length > 0 ? attachments : undefined,
      })
    }
    // The mail left: the relance is this fact (never an envoi_email row of type 15,
    // which the cycle reads as a new soumission and would restart the client's clock).
    await enregistrerRelanceClient({
      nature: l.nature, idsuivilot: l.id, idcommande: l.cmd, lot: l.lot,
      par: { id: req.userId ?? 0, nom }, destinataires: [...parsed.data.to, ...(parsed.data.cc ?? [])],
      relancePrevue: relance.date,
    })
    res.json({ ok: true, messageId })
  } catch (err) {
    console.error('Error sending relance client:', err)
    const message = err instanceof Error ? err.message : 'Internal server error'
    res.status(500).json({ error: 'send_failed', message })
  }
})

// ── « Relancer l'ennoblisseur » (Vincent 2026-11-27) ─────────────────────────
//
// A received lot has 5 working days for the dyer's controls; beyond, the lot is
// red « relancer l'ennoblisseur ». The relance IS this e-mail, sent from ETM to
// the dyer's contacts and recorded in relance_controle (lib/relance-controle.ts):
// the lot is calm again for 2 working days, then red again, and so on
// (lib/cycle-ennoblissement.ts `relanceControleDue`). Offered while the lot waits
// for the dyer's controls, or for the tirelle of our own control (motif 'tirelle',
// 0125: the dyer did not send it), whatever the day.
//   GET  /suivi-lots/:id/relance-ennoblisseur/email-defaults
//   POST /suivi-lots/:id/relance-ennoblisseur/email

interface LotRelanceEnnoblisseur extends LotControleARelancer {
  id: number
  idsousTraitant: number
  sousTraitant: string
}

/** The lot, while it is received and waits for the dyer: its controls or the tirelle. */
async function lotRelanceEnnoblisseur(req: Request, res: Response): Promise<LotRelanceEnnoblisseur | null> {
  const id = parseInt(req.params.id, 10)
  if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return null }
  const [s] = await mpsPg()<{ cmd: number; lot: string; sst: number; sst_nom: string | null; reference: string | null; coloris: string | null }[]>`
    SELECT COALESCE(s.idcommande_sous_traitant, 0) AS cmd, trim(s.lot::text) AS lot, COALESCE(s.idsous_traitant, 0) AS sst,
           st.nom::text AS sst_nom, rf.reference::text AS reference,
           CASE WHEN COALESCE(rf.avec_teinture, 1) = 0 THEN ce.reference::text ELSE COALESCE(rfc.reference::text, ce.reference::text) END AS coloris
    FROM suivilot s
    LEFT JOIN sous_traitant st ON st.idsous_traitant = s.idsous_traitant
    LEFT JOIN ref_fini rf ON rf.idref_fini = s.idref_fini
    LEFT JOIN ref_fini_colori rfc ON rfc.idref_fini_colori = s.idcoloris
    LEFT JOIN colori_ecru ce ON ce.idcolori_ecru = s.idcoloris
    WHERE s.idsuivilot = ${id}`
  if (!s) { res.status(404).json({ error: 'Lot introuvable' }); return null }
  const cycle = await etapeDuLot(id)
  const motif = cycle ? motifRelanceControle(cycle.etape) : null
  if (!cycle || !motif || !cycle.fait.reception) {
    res.status(409).json({ error: 'pas_en_attente', message: 'Ce lot n’attend rien de l’ennoblisseur.' })
    return null
  }
  return {
    id, commande: Number(s.cmd), lot: s.lot, recuLe: cycle.fait.reception, motif,
    relances: (motif === 'tirelle' ? cycle.fait.relancesTirelle : cycle.fait.relancesControle) ?? [],
    manque: cycle.fait.manqueTeinturier ?? [], reference: (s.reference ?? '').trim(), coloris: (s.coloris ?? '').trim(),
    idsousTraitant: Number(s.sst), sousTraitant: (s.sst_nom ?? '').trim(),
  }
}

suiviLotsRouter.get('/:id/relance-ennoblisseur/email-defaults', async (req: Request, res: Response) => {
  try {
    const l = await lotRelanceEnnoblisseur(req, res)
    if (!l) return
    res.json({
      recipients: await destinatairesEnnoblisseur(l.idsousTraitant, true),
      ...mailRelanceEnnoblisseur(l), sousTraitantNom: l.sousTraitant, numero: l.lot,
    })
  } catch (err) {
    console.error('Error building relance ennoblisseur email defaults:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

suiviLotsRouter.post('/:id/relance-ennoblisseur/email', async (req: Request, res: Response) => {
  try {
    if (!(await ensureResponsable(req, res))) return
    const parsed = okRamerBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const l = await lotRelanceEnnoblisseur(req, res)
    if (!l) return
    const nom = await nomUtilisateur(req.userId!)
    const devSkip = parsed.data.dev_skip_send === true && process.env.NODE_ENV !== 'production'
    let messageId: string
    if (devSkip) {
      messageId = `dev-skip-${Date.now()}`
      console.log(`[dev-skip-send] relance ennoblisseur lot=${l.lot} — fake send to ${parsed.data.to.join(', ')}`)
    } else {
      const from = await getUserEmail(req.userId!)
      if (!from) {
        res.status(400).json({
          error: 'no_sender_email',
          message: "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans Paramètres › Utilisateurs.",
        })
        return
      }
      const attachments = (parsed.data.extra_attachments ?? []).map((a) => ({
        filename: a.filename, content: Buffer.from(a.content_base64, 'base64'), contentType: a.content_type,
      }))
      messageId = await sendMail({
        from,
        fromName: `${nom} — ETS Malterre`,
        to: parsed.data.to,
        cc: parsed.data.cc,
        bcc: parsed.data.bcc,
        subject: parsed.data.subject,
        body: parsed.data.body,
        attachments: attachments.length > 0 ? attachments : undefined,
      })
    }
    // The mail left: the relance is this fact.
    await enregistrerRelanceControle({
      idsuivilot: l.id, idcommande: l.commande, lot: l.lot, motif: l.motif ?? 'controles',
      par: { id: req.userId ?? 0, nom }, destinataires: [...parsed.data.to, ...(parsed.data.cc ?? [])],
    })
    res.json({ ok: true, messageId })
  } catch (err) {
    console.error('Error sending relance ennoblisseur:', err)
    const message = err instanceof Error ? err.message : 'Internal server error'
    res.status(500).json({ error: 'send_failed', message })
  }
})

// ── Rapport de contrôle (LIVA #1304) ─────────────────────
//
// Per lot and per client, only the client's pieces (lib/rapport-controle-lot.ts).
//   GET  /suivi-lots/:id/rapport-controle/pdf?client=
//   GET  /suivi-lots/:id/rapport-controle/email-defaults?client=
//   POST /suivi-lots/:id/rapport-controle/email { client, to, … }

const renderRcBuffer = renderRapportControle
const rcFilename = nomFichierRc

async function rcDepuisRequete(req: Request, res: Response, client: unknown): Promise<RapportControleLot | null> {
  const id = parseInt(req.params.id, 10)
  const idclient = parseInt(String(client ?? ''), 10)
  if (isNaN(id) || isNaN(idclient) || idclient <= 0) { res.status(400).json({ error: 'Invalid input' }); return null }
  const rc = await rapportControleLot(id, idclient)
  if (!rc) { res.status(404).json({ error: 'aucune_piece', message: 'Ce client n’a aucune pièce de ce lot.' }); return null }
  return rc
}

suiviLotsRouter.get('/:id/rapport-controle/pdf', async (req: Request, res: Response) => {
  try {
    const rc = await rcDepuisRequete(req, res, req.query.client)
    if (!rc) return
    const buffer = await renderRcBuffer(rc)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${rcFilename(rc)}"`)
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.send(buffer)
  } catch (err) {
    console.error('Error rendering rapport de contrôle:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

suiviLotsRouter.get('/:id/rapport-controle/email-defaults', async (req: Request, res: Response) => {
  try {
    const rc = await rcDepuisRequete(req, res, req.query.client)
    if (!rc) return
    // The people who received it on the BL until now: the client's BL contacts.
    const contacts = await mpsPg()<{ id: number; nom: string | null; prenom: string | null; mail: string | null; bl: number; visible: number }[]>`
      SELECT idcontact AS id, nom::text AS nom, prenom::text AS prenom, mail::text AS mail,
             COALESCE(envoi_bl, 0)::int AS bl, COALESCE(est_visible, 1)::int AS visible
      FROM contact WHERE idclient = ${rc.idclient}`
    type Destinataire = { email: string; name?: string; source: 'contact'; contactId: number }
    const selected: Destinataire[] = []
    const suggestions: Destinataire[] = []
    const vus = new Set<string>()
    for (const c of contacts) {
      const mail = (c.mail ?? '').trim()
      if (Number(c.visible) === 0 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) || vus.has(mail.toLowerCase())) continue
      vus.add(mail.toLowerCase())
      const name = [c.prenom, c.nom].map((x) => (x ?? '').trim()).filter(Boolean).join(' ')
      const r: Destinataire = { email: mail, source: 'contact', contactId: Number(c.id), ...(name ? { name } : {}) }
      if (Number(c.bl) === 1) selected.push(r)
      else suggestions.push(r)
    }
    const titre = rc.data.articles[0]?.titre ?? rc.reference
    const n = rc.pieces.length
    res.json({
      recipients: { selected, suggestions },
      subject: `Rapport de contrôle - Lot ${rc.lot} - ${titre}${rc.refClient ? ` · ${rc.refClient}` : ''}`,
      body:
        `Bonjour,\n\n` +
        `Veuillez trouver ci-joint le rapport de contrôle du lot ${rc.lot} (${titre}), ` +
        `pour ${n > 1 ? `vos ${n} pièces` : 'votre pièce'} de ce lot.\n\n` +
        (rc.refClient ? `Réf commande client : ${rc.refClient}\n\n` : '') +
        `Cordialement,`,
      sousTraitantNom: rc.clientNom,
      numero: rc.lot,
    })
  } catch (err) {
    console.error('Error building rapport de contrôle email defaults:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const rcEmailBody = z.object({
  client: z.number().int().positive(),
  to: z.array(z.string().email()).min(1, 'At least one recipient is required'),
  cc: z.array(z.string().email()).optional(),
  bcc: z.array(z.string().email()).optional(),
  subject: z.string().min(1).max(500),
  body: z.string().min(1).max(20000),
  attach_pdf: z.boolean().optional(),
  extra_attachments: z.array(z.object({
    filename: z.string().min(1).max(255),
    content_base64: z.string().min(1),
    content_type: z.string().min(1).max(100),
  })).optional(),
  dev_skip_send: z.boolean().optional(),
})

suiviLotsRouter.post('/:id/rapport-controle/email', async (req: Request, res: Response) => {
  try {
    if (!(await ensureResponsable(req, res))) return
    const parsed = rcEmailBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const rc = await rcDepuisRequete(req, res, parsed.data.client)
    if (!rc) return
    const nom = await nomUtilisateur(req.userId!)

    const devSkip = parsed.data.dev_skip_send === true && process.env.NODE_ENV !== 'production'
    let messageId: string
    if (devSkip) {
      messageId = `dev-skip-${Date.now()}`
      console.log(`[dev-skip-send] rapport de contrôle lot=${rc.lot} client=${rc.idclient} — fake send to ${parsed.data.to.join(', ')}`)
    } else {
      const from = await getUserEmail(req.userId!)
      if (!from) {
        res.status(400).json({
          error: 'no_sender_email',
          message: "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans Paramètres › Utilisateurs.",
        })
        return
      }
      const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = []
      if (parsed.data.attach_pdf !== false) {
        attachments.push({ filename: rcFilename(rc), content: await renderRcBuffer(rc), contentType: 'application/pdf' })
      }
      for (const a of parsed.data.extra_attachments ?? []) {
        attachments.push({ filename: a.filename, content: Buffer.from(a.content_base64, 'base64'), contentType: a.content_type })
      }
      messageId = await sendMail({
        from,
        fromName: `${nom} — ETS Malterre`,
        to: parsed.data.to,
        cc: parsed.data.cc,
        bcc: parsed.data.bcc,
        subject: parsed.data.subject,
        body: parsed.data.body,
        attachments: attachments.length > 0 ? attachments : undefined,
      })
    }
    // The send is what the cycle reads: journal it once the mail left.
    await journaliserEnvoiRc(rc, { id: req.userId ?? 0, nom }, [...parsed.data.to, ...(parsed.data.cc ?? [])])
    res.json({ ok: true, messageId })
  } catch (err) {
    console.error('Error sending rapport de contrôle:', err)
    const message = err instanceof Error ? err.message : 'Internal server error'
    res.status(500).json({ error: 'send_failed', message })
  }
})

// ── Actions qualité (conformité per mention, for this lot's sst line) ─────
//
// A suivilot hangs off exactly one ligne_commande_sous_traitant, and the Qualité
// › Actions screen attaches "mentions" (automatic comments) to sst lines by
// (type, référence, sous-traitant, coloris). This is where the responsable
// qualité records whether the lot actually honoured each of those instructions.
// The matching rule + every accented-column workaround live in
// lib/actions-qualite.ts.
//
// GET /suivi-lots/:id/actions
suiviLotsRouter.get('/:id/actions', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    // The matching and the verdicts: lib/actions-lot.ts `actionsDuLot`, shared with the espace partenaire.
    const actions = await actionsDuLot(id)
    if (!actions) { res.status(404).json({ error: 'Lot not found' }); return }
    res.json(actions)
  } catch (err) {
    console.error('Error loading suivi-lot actions:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// PUT /suivi-lots/:id/actions/:mentionId { conformite }
//
// Immediate write, no edit-mode round trip — the verdict is a standalone
// judgement, not part of the Contrôles form (same reasoning as the lot état).
suiviLotsRouter.put('/:id/actions/:mentionId', async (req: Request, res: Response) => {
  try {
    if (!(await ensureResponsable(req, res))) return
    const id = parseInt(req.params.id, 10)
    const mentionId = parseInt(req.params.mentionId, 10)
    if (isNaN(id) || isNaN(mentionId)) { res.status(400).json({ error: 'Invalid ID' }); return }

    // Two answers only, a person's; null takes a wrong click back (« à juger »).
    const raw = req.body?.conformite ?? null
    if (raw !== null && raw !== 'conforme' && raw !== 'non_conforme') {
      res.status(400).json({ error: "conformite must be 'conforme', 'non_conforme' or null" })
      return
    }

    const baseRows = await query<{ IDligne_commande_sous_traitant: number | null }>(
      `SELECT IDligne_commande_sous_traitant FROM suivilot WHERE IDsuivilot = ${id}`,
    )
    if (baseRows.length === 0) { res.status(404).json({ error: 'Lot not found' }); return }

    // Scope guard: refuse to invent a verdict against a mention that doesn't exist.
    const mention = (await loadAllMentions()).find((m) => m.IDmention_qualite === mentionId)
    if (!mention) { res.status(404).json({ error: 'Mention not found' }); return }

    const nom = req.userId ? await nomUtilisateur(req.userId) : ''
    await ecrireVerdictLot(id, mentionId, raw as VerdictLot | null, { id: req.userId ?? 0, nom })
    res.json({ ok: true })
  } catch (err) {
    console.error('Error saving suivi-lot conformité:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})
