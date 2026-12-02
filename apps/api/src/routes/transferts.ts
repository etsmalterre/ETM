// Transferts — bons de transfert between Ets Malterre and sous-traitant sites.
// Ports the legacy WinDev screens FEN_Bons_de_transfert /
// FEN_Gestion_d_un_bon_de_transfert / FEN_detail_transfert_fil and the report
// ETAT_Bon_de_transfert ("Bordereau de livraison N° X") as a two-kind route:
//
//   kind 'rouleaux' → bon_transfert.type_matiere = 1 (pieces: écru "tombé de
//                     métier" rolls + fini rolls, mixable on one bon)
//   kind 'fils'     → bon_transfert.type_matiere = 2 (stock_fil lots)
//
// Data model (verified by live introspection):
//   bon_transfert:   IDbon_transfert PK (the displayed Numéro), IDmagasin_source,
//                    IDmagasin_destination, IDadresse_destination, DATE (reserved
//                    word — alias on read, uppercase on write), commentaire
//                    (PLAIN text, not RTF), est_valide (dead since 02/2025 —
//                    write 0, never surface), IDtransporteur, type_matiere.
//   piece_transfert: IDpiece_transfert PK, IDbon_transfert FK, exactly one
//                    non-zero among IDpiece_ecru → stock_ecru / IDpiece_fini →
//                    stock_fini / IDstock_fil → stock_fil.
//
// "Magasins" here are NOT the (broken, unused) magasin table — they are
// sous_traitant rows, with the special id 0 = Ets Malterre. Stock location
// lives on stock_ecru.IDmagasin / stock_fini.IDmagasin / stock_fil.IDMagasin
// (note the capital M on stock_fil).
//
// Stock-move semantics (user-confirmed, mirrors legacy): adding a piece to a
// bon moves it to the destination magasin IMMEDIATELY; removing it moves it
// back to the source. Deleting a bon returns every piece to the source.
// Because stock moves on add, source/destination are LOCKED once a bon has
// lines (changing them would strand the already-moved stock).
//
// Hard HFSQL rules applied throughout (CLAUDE.md): no parameterized queries /
// RETURNING; esc()/parseInt/sqlText; DATE aliased; empty FK = 0 not NULL;
// never name accented columns (ref_ecru.archivé, stock_fil.terminé, …) — the
// stock_fil reads follow stock.ts's IS_WINDOWS split + prefix pickVal.

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import React from 'react'
import { renderToBuffer } from '@react-pdf/renderer'
import { query, fixEncoding } from '../lib/hfsql-auto.js'
import { repairAliased } from './stock-fini.js'
import { notesTricoteurParFini } from '../lib/notes-tricoteur.js'
import { fetchDefectsByEcru, defautSummary } from './stock-ecru.js'
import { consumedEcruIds, mergedComponentEcruIds } from '../lib/fini-sources.js'
import { filEtmSql } from '../lib/fil-gere-etm.js'
import { reservationsClient } from '../lib/reservations-client.js'
import { esc, n, dateDigits as dateStr, IS_WINDOWS } from '../lib/sst-shared.js'
import { BonTransfertPdf, type BonTransfertPdfData, type BtArticle, type BtPiece, type BtFilRow } from '../lib/pdf/BonTransfertPdf.js'
import { sendMail } from '../lib/gmail.js'
import { getUserEmail } from '../lib/user-emails.js'
import { userHasPermission } from '../lib/permissions.js'
import { isEffectiveAdmin } from '../lib/auth.js'
import type { PermissionKey } from '../lib/permission-keys.js'
import { BON_VERROUILLE, bonsEnCours, oublierBon, suiviDesBons, transportDuBon, type SuiviBon } from '../lib/expe-transport.js'

export const transfertsRouter: RouterType = Router()

// ── Kind model ───────────────────────────────────────────

type Kind = 'rouleaux' | 'fils'

const TYPE_MATIERE: Record<Kind, number> = { rouleaux: 1, fils: 2 }

function parseKind(raw: string | undefined): Kind | null {
  return raw === 'rouleaux' ? 'rouleaux' : raw === 'fils' ? 'fils' : null
}

// ── Permission gate ──────────────────────────────────────
// One key per kind (see lib/permission-keys.ts), covering every write on the
// screen: create / update header / add-remove pieces / delete.

const PERM_KEY: Record<Kind, PermissionKey> = {
  rouleaux: 'gestion_transfert_rouleaux',
  fils: 'gestion_transfert_fils',
}

/** Returns true when the caller may write to `kind`. Writes the 401/403
 *  response itself, so callers just `return` on false. */
async function ensurePermission(req: Request, res: Response, kind: Kind): Promise<boolean> {
  if (req.userId === undefined) {
    res.status(401).json({ error: 'not authenticated' })
    return false
  }
  const key = PERM_KEY[kind]
  if (!(await userHasPermission(req.userId, isEffectiveAdmin(req), key))) {
    res.status(403).json({ error: `permission denied: ${key}` })
    return false
  }
  return true
}

/** A bon whose pickup was asked to the carrier (Expe, lib/expe-transport.ts)
 *  no longer changes: the request e-mailed names its rolls and its weight.
 *  Writes the 409 itself; callers `return` on true. Rolls only: a transfer of
 *  yarn is never in a transport. */
async function refuseSiVerrouille(res: Response, kind: Kind, id: number): Promise<boolean> {
  if (kind !== 'rouleaux') return false
  const transport = await transportDuBon(id)
  if (!transport?.verrouille) return false
  res.status(409).json({ error: 'transport_demande', message: BON_VERROUILLE })
  return true
}

/** Display label for magasin id 0 — the company itself has no sous_traitant row. */
const ETS_MALTERRE = 'Ets Malterre'
/** Legacy convention: the Ets Malterre destination address row. */
const ADRESSE_ETS_MALTERRE = 1

// ── Small SQL/format helpers (same as expeditions.ts) ────

/** SQL literal for user text. ASCII → quoted literal; accents → Latin-1 hex
 *  literal (the Linux iODBC bridge corrupts raw multi-byte UTF-8 in a SQL line). */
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
  const bytes = Buffer.from(Array.from(ascii, (ch) => {
    const c = ch.codePointAt(0) ?? 0x3f
    return c <= 0xff ? c : 0x3f
  }))
  return `x'${bytes.toString('hex')}'`
}

function decode(v: unknown): string | null {
  if (v instanceof ArrayBuffer) return Buffer.from(v).toString('utf8')
  if (typeof v === 'string') return v
  return null
}

/** Accent-insensitive contains-matching (search). */
function norm(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

function todayDigits(): string {
  const t = new Date()
  return `${t.getFullYear()}${String(t.getMonth() + 1).padStart(2, '0')}${String(t.getDate()).padStart(2, '0')}`
}

const FRENCH_MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
function formatHfsqlDateLongFr(raw: string | null | undefined): string {
  if (!raw) return ''
  const s = String(raw)
  if (!/^\d{8}$/.test(s)) return ''
  const day = parseInt(s.slice(6, 8), 10)
  const month = parseInt(s.slice(4, 6), 10)
  if (month < 1 || month > 12) return ''
  return `${day} ${FRENCH_MONTHS[month - 1]} ${s.slice(0, 4)}`
}

/** Resolve accented columns by case-insensitive prefix — the Linux bridge
 *  truncates the identifier at the accent with a non-deterministic trailing
 *  byte (terminé → termin/termint/…). See stock.ts for the full story. */
function pickVal(row: Record<string, unknown>, re: RegExp): unknown {
  const k = Object.keys(row).find((key) => re.test(key))
  return k === undefined ? undefined : row[k]
}

// ── Name/address resolvers ───────────────────────────────

/** sous_traitant names for magasin ids (0 is handled by magasinNom below). */
async function resolveSstNames(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const u = Array.from(new Set(ids.filter((x) => x > 0)))
  if (u.length === 0) return out
  const rows = await query<{ IDsous_traitant: number; nom: unknown }>(
    `SELECT IDsous_traitant, CONVERT(nom USING 'UTF-8') AS nom FROM sous_traitant WHERE IDsous_traitant IN (${u.join(',')})`,
  )
  for (const r of rows) out.set(Number(r.IDsous_traitant), decode(r.nom) ?? '')
  return out
}

function magasinNom(id: number, sstNames: Map<number, string>): string {
  return id === 0 ? ETS_MALTERRE : (sstNames.get(id) ?? `Magasin #${id}`)
}

async function resolveTransporteurNames(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const u = Array.from(new Set(ids.filter((x) => x > 0)))
  if (u.length === 0) return out
  const rows = await query<{ IDtransporteur: number; nom: string | null }>(
    `SELECT IDtransporteur, nom FROM transporteur WHERE IDtransporteur IN (${u.join(',')})`,
  )
  const fixed = await fixEncoding(rows, 'transporteur', 'IDtransporteur', ['nom'])
  for (const r of fixed) out.set(Number(r.IDtransporteur), (r.nom ?? '').toString())
  return out
}

async function loadAdresse(id: number): Promise<Record<string, unknown> | null> {
  if (!(id > 0)) return null
  const rows = await query(
    `SELECT IDadresse, nom, adresse1, adresse2, adresse3, cp, ville, pays FROM adresse WHERE IDadresse = ${id}`,
  )
  const fixed = await fixEncoding(rows, 'adresse', 'IDadresse', ['nom', 'adresse1', 'adresse2', 'adresse3', 'ville', 'pays'])
  return (fixed[0] as Record<string, unknown>) ?? null
}

// ── Coloris resolution (mixed refs — per-roll avec_teinture) ──

async function loadEcruColorisMap(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const u = Array.from(new Set(ids.filter((x) => x > 0)))
  if (u.length === 0) return out
  const rows = await query<{ IDcolori_ecru: number; reference: string | null }>(
    `SELECT IDcolori_ecru, reference FROM colori_ecru WHERE IDcolori_ecru IN (${u.join(',')})`,
  )
  for (const r of await fixEncoding(rows, 'colori_ecru', 'IDcolori_ecru', ['reference'])) out.set(Number(r.IDcolori_ecru), (r.reference ?? '').toString())
  return out
}
async function loadFiniColorisMap(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const u = Array.from(new Set(ids.filter((x) => x > 0)))
  if (u.length === 0) return out
  const rows = await query<{ IDref_fini_colori: number; reference: string | null }>(
    `SELECT IDref_fini_colori, reference FROM ref_fini_colori WHERE IDref_fini_colori IN (${u.join(',')})`,
  )
  for (const r of await fixEncoding(rows, 'ref_fini_colori', 'IDref_fini_colori', ['reference'])) out.set(Number(r.IDref_fini_colori), (r.reference ?? '').toString())
  return out
}

// ── Header loading ───────────────────────────────────────

interface BonHead {
  id: number
  IDmagasin_source: number
  IDmagasin_destination: number
  IDadresse_destination: number
  IDtransporteur: number
  date: string | null
  commentaire: string | null
  type_matiere: number
}

async function loadBonHead(kind: Kind, id: number): Promise<BonHead | null> {
  const rows = await query<any>(
    `SELECT IDbon_transfert, IDmagasin_source, IDmagasin_destination, IDadresse_destination, ` +
      `IDtransporteur, DATE AS dtransfert, commentaire ` +
      `FROM bon_transfert WHERE IDbon_transfert = ${id} AND type_matiere = ${TYPE_MATIERE[kind]}`,
  )
  if (rows.length === 0) return null
  const fixed = await fixEncoding(rows, 'bon_transfert', 'IDbon_transfert', ['commentaire'])
  const h = fixed[0] as any
  return {
    id,
    IDmagasin_source: Number(h.IDmagasin_source) || 0,
    IDmagasin_destination: Number(h.IDmagasin_destination) || 0,
    IDadresse_destination: Number(h.IDadresse_destination) || 0,
    IDtransporteur: Number(h.IDtransporteur) || 0,
    date: h.dtransfert ?? null,
    commentaire: (h.commentaire ?? '').toString().trim() || null,
    type_matiere: TYPE_MATIERE[kind],
  }
}

// ── Lines loading (shared by detail + PDF) ───────────────

export interface RouleauxLine {
  IDpiece_transfert: number
  type: 'tm' | 'fini'
  stock_id: number
  reference: string
  designation: string
  composition: string
  coloris_reference: string
  numero: string
  lot: string
  poids: number
  metrage: number
  second_choix: number
  /** The roll's free-text observations (#1297). */
  observations: string | null
  /** Défauts (#1297) — écru: the visitage defects, fini: the dyer's report. */
  defauts: string | null
  /** Fini only (#1424): the knitter's notes on the source écru (lib/notes-tricoteur.ts).
   *  SCREEN ONLY, like client_nom: internal, never printed on the bon. */
  observations_tricoteur?: string | null
  defauts_tricoteur?: string | null
  /** Écru only (#1390): the dyer order the piece is affected to (null when free). */
  affectation: RollAffectation | null
  /** #1390: the client order the piece is reserved to. SCREEN ONLY: the bon
   *  goes to the sous-traitant, its PDF never names our client. */
  client_nom: string | null
  commande_numero: number | null
}

/** The dyer order an écru is affected to (`sst` 0 + `commande` 0 = a dangling
 *  affectation, its order line was deleted). */
interface RollAffectation { commande: number; sst: number; sst_nom: string }

/** Dyer order + sous-traitant of some sst order lines (an écru's
 *  IDref_commande_affectation). PK → PK join, one row per line. */
async function loadAffectations(lineIds: number[]): Promise<Map<number, RollAffectation>> {
  const out = new Map<number, RollAffectation>()
  const ids = Array.from(new Set(lineIds.filter((x) => x > 0)))
  if (ids.length === 0) return out
  const rows: any[] = []
  for (let i = 0; i < ids.length; i += 400) {
    rows.push(...await query<any>(
      `SELECT lcs.IDligne_commande_sous_traitant AS aff_line, cst.IDcommande_sous_traitant AS aff_cmd, cst.IDsous_traitant AS aff_sst ` +
        `FROM ligne_commande_sous_traitant lcs ` +
        `LEFT JOIN commande_sous_traitant cst ON cst.IDcommande_sous_traitant = lcs.IDcommande_sous_traitant ` +
        `WHERE lcs.IDligne_commande_sous_traitant IN (${ids.slice(i, i + 400).join(',')})`,
    ))
  }
  const sstNames = await resolveSstNames(rows.map((r) => Number(r.aff_sst) || 0))
  for (const r of rows) {
    const sst = Number(r.aff_sst) || 0
    out.set(Number(r.aff_line), { commande: Number(r.aff_cmd) || 0, sst, sst_nom: sst > 0 ? (sstNames.get(sst) ?? '') : '' })
  }
  return out
}

/** An écru's affectation from its line pointer (a pointer to a deleted line = dangling). */
function affectationOf(affLine: number, byLine: Map<number, RollAffectation>): RollAffectation | null {
  if (affLine <= 0) return null
  return byLine.get(affLine) ?? { commande: 0, sst: 0, sst_nom: '' }
}

interface FilLine {
  IDpiece_transfert: number
  type: 'fil'
  stock_id: number
  lot: string
  reference: string
  coloris_reference: string
  poids: number
  fournisseur_nom: string
  commentaire: string | null
}

/** Trimmed text, null when empty (HFSQL stored « » for no note). */
const textOrNull = (v: unknown): string | null => (v ?? '').toString().trim() || null

const pieceCollator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' })

export async function loadRouleauxLines(bonId: number): Promise<RouleauxLine[]> {
  const pieces = await query<any>(
    `SELECT IDpiece_transfert, IDpiece_ecru, IDpiece_fini FROM piece_transfert WHERE IDbon_transfert = ${bonId} ORDER BY IDpiece_transfert`,
  )
  const ecruIds = pieces.map((p: any) => Number(p.IDpiece_ecru) || 0).filter((x: number) => x > 0)
  const finiIds = pieces.map((p: any) => Number(p.IDpiece_fini) || 0).filter((x: number) => x > 0)

  // Flat per-table queries + JS merge (JOIN + CONVERT collapses result sets).
  const [ecruRaw, finiRaw] = await Promise.all([
    ecruIds.length
      ? query<any>(`SELECT IDstock_ecru, IDref_ecru, IDcolori_ecru, numero, lot, poids, metrage, second_choix, observations, IDref_commande_affectation, IDligne_commande_client FROM stock_ecru WHERE IDstock_ecru IN (${ecruIds.join(',')})`)
      : Promise.resolve([]),
    finiIds.length
      ? query<any>(`SELECT IDstock_fini, IDref_fini, IDColoris, numero, lot, poids, metrage, second_choix, observations, observation_sst, IDligne_commande_client FROM stock_fini WHERE IDstock_fini IN (${finiIds.join(',')})`)
      : Promise.resolve([]),
  ])
  const ecruFixed = await fixEncoding(ecruRaw, 'stock_ecru', 'IDstock_ecru', ['numero', 'lot', 'observations'])
  const finiFixed = await fixEncoding(finiRaw, 'stock_fini', 'IDstock_fini', ['numero', 'lot', 'observations', 'observation_sst'])
  const [defectsByEcru, notesTricoteur] = await Promise.all([fetchDefectsByEcru(ecruIds), notesTricoteurParFini(finiIds)])
  // #1390: who each piece is for — the dyer order of an écru, the client order of both.
  const [affByLine, { clientByLcc, commandeNumByLcc }] = await Promise.all([
    loadAffectations((ecruFixed as any[]).map((r) => Number(r.IDref_commande_affectation) || 0)),
    reservationsClient([...(ecruFixed as any[]), ...(finiFixed as any[])].map((r) => Number(r.IDligne_commande_client) || 0)),
  ])
  const ecruById = new Map((ecruFixed as any[]).map((r) => [Number(r.IDstock_ecru), r]))
  const finiById = new Map((finiFixed as any[]).map((r) => [Number(r.IDstock_fini), r]))

  // Reference labels + designation/composition for the PDF article bands.
  // ref_ecru/ref_fini both carry accented columns (archivé, …) — name only
  // the ASCII ones. Fini composition comes from the parent écru reference.
  const refEcruIds = Array.from(new Set((ecruFixed as any[]).map((r) => Number(r.IDref_ecru) || 0).filter((x) => x > 0)))
  const refFiniIds = Array.from(new Set((finiFixed as any[]).map((r) => Number(r.IDref_fini) || 0).filter((x) => x > 0)))
  const [refEcruRows, refFiniRows] = await Promise.all([
    refEcruIds.length
      ? query<any>(`SELECT IDref_ecru, reference, designation, composition FROM ref_ecru WHERE IDref_ecru IN (${refEcruIds.join(',')})`)
      : Promise.resolve([]),
    refFiniIds.length
      ? query<any>(`SELECT IDref_fini, IDref_ecru, reference, designation, avec_teinture FROM ref_fini WHERE IDref_fini IN (${refFiniIds.join(',')})`)
      : Promise.resolve([]),
  ])
  const refEcruFixed = await fixEncoding(refEcruRows, 'ref_ecru', 'IDref_ecru', ['reference', 'designation', 'composition'])
  const refFiniFixed = await fixEncoding(refFiniRows, 'ref_fini', 'IDref_fini', ['reference', 'designation'])
  const refEcru = new Map((refEcruFixed as any[]).map((r) => [Number(r.IDref_ecru), r]))
  const refFini = new Map((refFiniFixed as any[]).map((r) => [Number(r.IDref_fini), r]))

  // Fini refs inherit their composition from the parent écru reference.
  const parentEcruIds = Array.from(new Set(
    (refFiniFixed as any[]).map((r) => Number(r.IDref_ecru) || 0).filter((x) => x > 0 && !refEcru.has(x)),
  ))
  if (parentEcruIds.length > 0) {
    const rows = await query<any>(`SELECT IDref_ecru, reference, designation, composition FROM ref_ecru WHERE IDref_ecru IN (${parentEcruIds.join(',')})`)
    for (const r of await fixEncoding(rows, 'ref_ecru', 'IDref_ecru', ['reference', 'designation', 'composition'])) {
      refEcru.set(Number((r as any).IDref_ecru), r)
    }
  }

  // Coloris — écru rolls via colori_ecru; fini rolls polymorphic on avec_teinture.
  const ecruColIds = (ecruFixed as any[]).map((r) => Number(r.IDcolori_ecru) || 0)
  const finiWashColIds: number[] = []
  const finiDyeColIds: number[] = []
  for (const r of finiFixed as any[]) {
    const avec = Number(refFini.get(Number(r.IDref_fini))?.avec_teinture) || 0
    if (avec === 0) finiWashColIds.push(Number(r.IDColoris) || 0)
    else finiDyeColIds.push(Number(r.IDColoris) || 0)
  }
  const [ecruCol, dyeCol] = await Promise.all([
    loadEcruColorisMap([...ecruColIds, ...finiWashColIds]),
    loadFiniColorisMap(finiDyeColIds),
  ])

  const out: RouleauxLine[] = []
  for (const p of pieces as any[]) {
    const pid = Number(p.IDpiece_transfert)
    const ecruId = Number(p.IDpiece_ecru) || 0
    const finiId = Number(p.IDpiece_fini) || 0
    if (ecruId > 0) {
      const r = ecruById.get(ecruId)
      if (!r) continue
      const ref = refEcru.get(Number(r.IDref_ecru)) ?? {}
      out.push({
        IDpiece_transfert: pid, type: 'tm', stock_id: ecruId,
        reference: ((ref as any).reference ?? '').toString(),
        designation: ((ref as any).designation ?? '').toString().trim(),
        composition: ((ref as any).composition ?? '').toString().trim(),
        coloris_reference: ecruCol.get(Number(r.IDcolori_ecru)) ?? '',
        numero: (r.numero ?? '').toString(), lot: (r.lot ?? '').toString(),
        poids: Number(r.poids) || 0, metrage: Number(r.metrage) || 0,
        second_choix: Number(r.second_choix) || 0,
        observations: textOrNull(r.observations),
        defauts: textOrNull(defautSummary(defectsByEcru.get(ecruId) ?? [])),
        affectation: affectationOf(Number(r.IDref_commande_affectation) || 0, affByLine),
        client_nom: clientByLcc.get(Number(r.IDligne_commande_client) || 0) ?? null,
        commande_numero: commandeNumByLcc.get(Number(r.IDligne_commande_client) || 0) ?? null,
      })
    } else if (finiId > 0) {
      const r = finiById.get(finiId)
      if (!r) continue
      const rf = refFini.get(Number(r.IDref_fini)) ?? {}
      const parent = refEcru.get(Number((rf as any).IDref_ecru) || 0) ?? {}
      const avec = Number((rf as any).avec_teinture) || 0
      const colId = Number(r.IDColoris) || 0
      out.push({
        IDpiece_transfert: pid, type: 'fini', stock_id: finiId,
        reference: ((rf as any).reference ?? '').toString(),
        designation: ((rf as any).designation ?? '').toString().trim(),
        composition: ((parent as any).composition ?? '').toString().trim(),
        coloris_reference: (avec === 0 ? ecruCol.get(colId) : dyeCol.get(colId)) ?? '',
        numero: (r.numero ?? '').toString(), lot: (r.lot ?? '').toString(),
        poids: Number(r.poids) || 0, metrage: Number(r.metrage) || 0,
        second_choix: Number(r.second_choix) || 0,
        observations: textOrNull(r.observations),
        defauts: textOrNull(r.observation_sst),
        observations_tricoteur: notesTricoteur.get(finiId)?.observations_tricoteur ?? null,
        defauts_tricoteur: notesTricoteur.get(finiId)?.defauts_tricoteur ?? null,
        affectation: null,
        client_nom: clientByLcc.get(Number(r.IDligne_commande_client) || 0) ?? null,
        commande_numero: commandeNumByLcc.get(Number(r.IDligne_commande_client) || 0) ?? null,
      })
    }
  }
  return out
}

async function loadFilLines(bonId: number): Promise<FilLine[]> {
  const pieces = await query<any>(
    `SELECT IDpiece_transfert, IDstock_fil FROM piece_transfert WHERE IDbon_transfert = ${bonId} ORDER BY IDpiece_transfert`,
  )
  const filIds = pieces.map((p: any) => Number(p.IDstock_fil) || 0).filter((x: number) => x > 0)
  if (filIds.length === 0) return []

  // Named ASCII columns only — stock_fil's accented certif block poisons
  // SELECT * on Windows (silently returns 0 rows).
  const raw = await query<any>(
    `SELECT sf.IDstock_fil, sf.IDfournisseur, sf.IDref_fil, sf.IDcolori_fil, sf.lot, sf.stock, sf.commentaire, ` +
      `rf.reference AS ref_fil, cf.reference AS colori_reference, f.nom AS fournisseur_nom ` +
      `FROM stock_fil sf ` +
      `LEFT JOIN ref_fil rf ON sf.IDref_fil = rf.IDref_fil ` +
      `LEFT JOIN colori_fil cf ON sf.IDcolori_fil = cf.IDcolori_fil ` +
      `LEFT JOIN fournisseur f ON sf.IDfournisseur = f.IDfournisseur ` +
      `WHERE sf.IDstock_fil IN (${filIds.join(',')})`,
  )
  let fixed = await fixEncoding(raw, 'stock_fil', 'IDstock_fil', ['lot', 'commentaire'])
  fixed = await repairAliased(fixed, 'ref_fil', 'IDref_fil', { ref_fil: 'reference' })
  fixed = await repairAliased(fixed, 'colori_fil', 'IDcolori_fil', { colori_reference: 'reference' })
  fixed = await repairAliased(fixed, 'fournisseur', 'IDfournisseur', { fournisseur_nom: 'nom' })
  const byId = new Map((fixed as any[]).map((r) => [Number(r.IDstock_fil), r]))

  const out: FilLine[] = []
  for (const p of pieces as any[]) {
    const sid = Number(p.IDstock_fil) || 0
    const r = byId.get(sid)
    if (!r) continue
    out.push({
      IDpiece_transfert: Number(p.IDpiece_transfert), type: 'fil', stock_id: sid,
      lot: (r.lot ?? '').toString(),
      reference: (r.ref_fil ?? '').toString(),
      coloris_reference: (r.colori_reference ?? '').toString(),
      poids: Number(r.stock) || 0,
      fournisseur_nom: (r.fournisseur_nom ?? '').toString(),
      commentaire: (r.commentaire ?? '').toString().trim() || null,
    })
  }
  return out
}

async function loadLines(kind: Kind, bonId: number): Promise<Array<RouleauxLine | FilLine>> {
  return kind === 'rouleaux' ? loadRouleauxLines(bonId) : loadFilLines(bonId)
}

async function countLines(bonId: number): Promise<number> {
  const rows = await query<{ c: number }>(`SELECT COUNT(*) AS c FROM piece_transfert WHERE IDbon_transfert = ${bonId}`)
  return Number(rows[0]?.c) || 0
}

async function maxId(head: string, pk: string): Promise<number> {
  const rows = await query<{ m: number | null }>(`SELECT MAX(${pk}) AS m FROM ${head}`)
  return Number(rows[0]?.m) || 0
}
async function newIdAfterInsert(head: string, pk: string, before: number): Promise<number> {
  const rows = await query<{ id: number }>(`SELECT TOP 1 ${pk} AS id FROM ${head} WHERE ${pk} > ${before} ORDER BY ${pk} DESC`)
  return Number(rows[0]?.id) || 0
}

// ════════════════════════════════════════════════════════
//  LOOKUPS  (literal paths — must register before /:kind/*)
// ════════════════════════════════════════════════════════

// Magasins = visible sous-traitants. The frontend prepends {id: 0, nom: 'Ets
// Malterre'} — the company itself has no sous_traitant row.
transfertsRouter.get('/lookups/magasins', async (_req: Request, res: Response) => {
  try {
    const rows = await query<{ IDsous_traitant: number; nom: string | null }>(
      `SELECT IDsous_traitant, nom FROM sous_traitant WHERE est_visible = 1 ORDER BY nom`,
    )
    const fixed = await fixEncoding(rows, 'sous_traitant', 'IDsous_traitant', ['nom'])
    res.json(fixed.map((r) => ({ id: Number(r.IDsous_traitant), nom: (r.nom ?? '').toString() })))
  } catch (err) {
    console.error('Error fetching magasins lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

transfertsRouter.get('/lookups/transporteurs', async (_req: Request, res: Response) => {
  try {
    const rows = await query<{ IDtransporteur: number; nom: string | null }>(
      `SELECT IDtransporteur, nom FROM transporteur WHERE est_visible = 1 ORDER BY nom`,
    )
    const fixed = await fixEncoding(rows, 'transporteur', 'IDtransporteur', ['nom'])
    res.json(fixed.map((r) => ({ IDtransporteur: Number(r.IDtransporteur), nom: (r.nom ?? '').toString() })))
  } catch (err) {
    console.error('Error fetching transporteurs lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Destination addresses for a magasin: sous-traitant addresses, or the fixed
// Ets Malterre address row for magasin 0.
transfertsRouter.get('/lookups/adresses', async (req: Request, res: Response) => {
  try {
    const mid = parseInt(String(req.query.magasin ?? ''), 10)
    if (isNaN(mid) || mid < 0) { res.status(400).json({ error: 'magasin query parameter required' }); return }
    const where = mid === 0
      ? `IDadresse = ${ADRESSE_ETS_MALTERRE}`
      : `IDsous_traitant = ${mid} AND (est_visible IS NULL OR est_visible = 1)`
    const rows = await query(
      `SELECT IDadresse, nom, adresse1, adresse2, adresse3, cp, ville, pays, est_defaut ` +
        `FROM adresse WHERE ${where} ORDER BY est_defaut DESC, IDadresse`,
    )
    const fixed = await fixEncoding(rows, 'adresse', 'IDadresse', ['nom', 'adresse1', 'adresse2', 'adresse3', 'ville', 'pays'])
    res.json(fixed)
  } catch (err) {
    console.error('Error fetching adresses lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  LIST
// ════════════════════════════════════════════════════════

transfertsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const kind = parseKind(String(req.query.kind ?? 'rouleaux')) ?? 'rouleaux'
    const q = String(req.query.q ?? '').trim()
    const limitRaw = parseInt(String(req.query.limit ?? ''), 10)
    const limit = isNaN(limitRaw) ? 100 : Math.min(Math.max(limitRaw, 1), 500)
    const fetchCap = q ? 800 : limit

    // Cursor pagination (load more): only ids strictly below `before`. Ignored while searching.
    const beforeRaw = parseInt(String(req.query.before ?? ''), 10)
    const beforeSql = !q && !isNaN(beforeRaw) && beforeRaw > 0 ? ` AND IDbon_transfert < ${beforeRaw}` : ''

    // Rolls only: « En cours » (still to leave or on their way, as Expe
    // follows them) or « Terminés » (delivered, or from before Expe). Without
    // `liste`, every bon. A transfer of yarn is never in a transport.
    const liste = kind === 'rouleaux' && (req.query.liste === 'en_cours' || req.query.liste === 'termines') ? req.query.liste : null
    let listeSql = ''
    if (liste) {
      const enCours = await bonsEnCours()
      if (liste === 'en_cours') {
        if (enCours.length === 0) { res.json([]); return }
        listeSql = ` AND IDbon_transfert IN (${enCours.join(',')})`
      } else if (enCours.length > 0) {
        listeSql = ` AND IDbon_transfert NOT IN (${enCours.join(',')})`
      }
    }

    const heads = await query<any>(
      `SELECT TOP ${fetchCap} IDbon_transfert, IDmagasin_source, IDmagasin_destination, IDtransporteur, DATE AS dtransfert ` +
        `FROM bon_transfert WHERE type_matiere = ${TYPE_MATIERE[kind]}${beforeSql}${listeSql} ORDER BY IDbon_transfert DESC`,
    )
    const ids = heads.map((h: any) => Number(h.IDbon_transfert)).filter(Boolean)

    // Per-bon line counts, batched.
    const countMap = new Map<number, number>()
    if (ids.length > 0) {
      const rows = await query<{ IDbon_transfert: number; c: number }>(
        `SELECT IDbon_transfert, COUNT(*) AS c FROM piece_transfert WHERE IDbon_transfert IN (${ids.join(',')}) GROUP BY IDbon_transfert`,
      )
      for (const r of rows) countMap.set(Number(r.IDbon_transfert), Number(r.c) || 0)
    }

    const [sstNames, transNames] = await Promise.all([
      resolveSstNames(heads.flatMap((h: any) => [Number(h.IDmagasin_source), Number(h.IDmagasin_destination)])),
      resolveTransporteurNames(heads.map((h: any) => Number(h.IDtransporteur))),
    ])

    let result = heads.map((h: any) => {
      const id = Number(h.IDbon_transfert)
      const src = Number(h.IDmagasin_source) || 0
      const dst = Number(h.IDmagasin_destination) || 0
      return {
        id, kind,
        IDmagasin_source: src, source_nom: magasinNom(src, sstNames),
        IDmagasin_destination: dst, destination_nom: magasinNom(dst, sstNames),
        transporteur_nom: transNames.get(Number(h.IDtransporteur)) ?? '',
        date: h.dtransfert ?? null,
        nb_pieces: countMap.get(id) ?? 0,
        suivi: null as SuiviBon | null,
      }
    })
    if (q) {
      const nq = norm(q)
      result = result.filter((r: any) =>
        String(r.id).includes(q) || norm(r.source_nom).includes(nq) || norm(r.destination_nom).includes(nq) || norm(r.transporteur_nom).includes(nq),
      )
    }
    result = result.slice(0, limit)
    // Where each bon stands in Expe (null: yarn, or a bon from before Expe).
    if (kind === 'rouleaux') {
      const suivis = await suiviDesBons(result.map((r) => r.id))
      for (const r of result) r.suivi = suivis.get(r.id) ?? null
    }
    res.json(result)
  } catch (err) {
    console.error('Error fetching transferts:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  DETAIL
// ════════════════════════════════════════════════════════

transfertsRouter.get('/:kind/:id', async (req: Request, res: Response) => {
  try {
    const kind = parseKind(req.params.kind)
    if (!kind) { res.status(404).json({ error: 'Not found' }); return }
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const h = await loadBonHead(kind, id)
    if (!h) { res.status(404).json({ error: 'Bon de transfert introuvable' }); return }

    const [sstNames, transNames, adr, lines, suivis] = await Promise.all([
      resolveSstNames([h.IDmagasin_source, h.IDmagasin_destination]),
      resolveTransporteurNames([h.IDtransporteur]),
      loadAdresse(h.IDadresse_destination),
      loadLines(kind, id),
      // Where the bon stands in Expe, and whether its transport locks it.
      kind === 'rouleaux' ? suiviDesBons([id]) : Promise.resolve(new Map<number, SuiviBon>()),
    ])
    const suivi = suivis.get(id) ?? null

    res.json({
      suivi,
      // Read by the screens loaded before « suivi » existed (2026-12-02).
      transport: suivi?.idenvoi != null ? { idenvoi: suivi.idenvoi, statut: suivi.etat, verrouille: suivi.verrouille } : null,
      id, kind,
      IDmagasin_source: h.IDmagasin_source,
      source_nom: magasinNom(h.IDmagasin_source, sstNames),
      IDmagasin_destination: h.IDmagasin_destination,
      destination_nom: magasinNom(h.IDmagasin_destination, sstNames),
      IDadresse_destination: h.IDadresse_destination,
      adresse_destination: adr,
      IDtransporteur: h.IDtransporteur,
      transporteur_nom: transNames.get(h.IDtransporteur) ?? '',
      date: h.date,
      commentaire: h.commentaire,
      lines,
    })
  } catch (err) {
    console.error('Error fetching transfert detail:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  HEADER CRUD
// ════════════════════════════════════════════════════════

const createBody = z.object({
  IDmagasin_source: z.number().int().nonnegative(),
  IDmagasin_destination: z.number().int().nonnegative(),
  IDadresse_destination: z.number().int().nonnegative().optional(),
  IDtransporteur: z.number().int().nonnegative().optional(),
  date: z.string().optional(),
  commentaire: z.string().optional(),
})

transfertsRouter.post('/:kind', async (req: Request, res: Response) => {
  try {
    const kind = parseKind(req.params.kind)
    if (!kind) { res.status(404).json({ error: 'Not found' }); return }
    if (!(await ensurePermission(req, res, kind))) return
    const parsed = createBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const d = parsed.data
    if (d.IDmagasin_source === d.IDmagasin_destination) {
      res.status(400).json({ error: 'source_equals_destination', message: 'La source et la destination doivent être différentes.' })
      return
    }
    const date = d.date ? dateStr(d.date) || todayDigits() : todayDigits()
    // Default the destination address: the picked one, else the destination's
    // default address (Ets Malterre → the fixed row 1).
    let idAdresse = n(d.IDadresse_destination)
    if (idAdresse === 0) {
      if (d.IDmagasin_destination === 0) idAdresse = ADRESSE_ETS_MALTERRE
      else {
        const rows = await query<{ IDadresse: number }>(
          `SELECT TOP 1 IDadresse FROM adresse WHERE IDsous_traitant = ${n(d.IDmagasin_destination)} AND (est_visible IS NULL OR est_visible = 1) ORDER BY est_defaut DESC, IDadresse`,
        )
        idAdresse = Number(rows[0]?.IDadresse) || 0
      }
    }

    const before = await maxId('bon_transfert', 'IDbon_transfert')
    await query(
      `INSERT INTO bon_transfert (IDmagasin_source, IDmagasin_destination, IDadresse_destination, DATE, commentaire, est_valide, IDtransporteur, type_matiere) ` +
        `VALUES (${n(d.IDmagasin_source)}, ${n(d.IDmagasin_destination)}, ${idAdresse}, '${date}', ${sqlText(d.commentaire)}, 0, ${n(d.IDtransporteur)}, ${TYPE_MATIERE[kind]})`,
    )
    const newId = await newIdAfterInsert('bon_transfert', 'IDbon_transfert', before)
    res.status(201).json({ id: newId, kind })
  } catch (err) {
    console.error('Error creating transfert:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const updateBody = z.object({
  IDmagasin_source: z.number().int().nonnegative().optional(),
  IDmagasin_destination: z.number().int().nonnegative().optional(),
  IDadresse_destination: z.number().int().nonnegative().optional(),
  IDtransporteur: z.number().int().nonnegative().optional(),
  date: z.string().optional(),
  commentaire: z.string().optional(),
})

transfertsRouter.put('/:kind/:id', async (req: Request, res: Response) => {
  try {
    const kind = parseKind(req.params.kind)
    if (!kind) { res.status(404).json({ error: 'Not found' }); return }
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (!(await ensurePermission(req, res, kind))) return
    const h = await loadBonHead(kind, id)
    if (!h) { res.status(404).json({ error: 'Bon de transfert introuvable' }); return }
    if (await refuseSiVerrouille(res, kind, id)) return
    const parsed = updateBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const d = parsed.data

    // Stock already moved to the current destination on add — retro-changing
    // either endpoint would strand it. Locked once lines exist.
    const wantsSrc = d.IDmagasin_source !== undefined && d.IDmagasin_source !== h.IDmagasin_source
    const wantsDst = d.IDmagasin_destination !== undefined && d.IDmagasin_destination !== h.IDmagasin_destination
    if (wantsSrc || wantsDst) {
      const nb = await countLines(id)
      if (nb > 0) {
        res.status(400).json({
          error: 'magasins_locked',
          message: 'Le bon contient des pièces — retirez-les avant de changer la source ou la destination.',
        })
        return
      }
      const src = d.IDmagasin_source ?? h.IDmagasin_source
      const dst = d.IDmagasin_destination ?? h.IDmagasin_destination
      if (src === dst) {
        res.status(400).json({ error: 'source_equals_destination', message: 'La source et la destination doivent être différentes.' })
        return
      }
    }

    const sets: string[] = []
    if (d.IDmagasin_source !== undefined) sets.push(`IDmagasin_source = ${n(d.IDmagasin_source)}`)
    if (d.IDmagasin_destination !== undefined) sets.push(`IDmagasin_destination = ${n(d.IDmagasin_destination)}`)
    if (d.IDadresse_destination !== undefined) sets.push(`IDadresse_destination = ${n(d.IDadresse_destination)}`)
    if (d.IDtransporteur !== undefined) sets.push(`IDtransporteur = ${n(d.IDtransporteur)}`)
    if (d.date !== undefined) sets.push(`DATE = '${dateStr(d.date)}'`)
    if (d.commentaire !== undefined) sets.push(`commentaire = ${sqlText(d.commentaire)}`)
    if (sets.length === 0) { res.status(400).json({ error: 'No fields to update' }); return }
    await query(`UPDATE bon_transfert SET ${sets.join(', ')} WHERE IDbon_transfert = ${id}`)
    res.json({ ok: true })
  } catch (err) {
    console.error('Error updating transfert:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** Move every piece of a bon back to its source magasin (delete / cleanup). */
async function returnAllPiecesToSource(bonId: number, sourceId: number): Promise<void> {
  const pieces = await query<any>(
    `SELECT IDpiece_ecru, IDpiece_fini, IDstock_fil FROM piece_transfert WHERE IDbon_transfert = ${bonId}`,
  )
  const ecru = pieces.map((p: any) => Number(p.IDpiece_ecru) || 0).filter((x: number) => x > 0)
  const fini = pieces.map((p: any) => Number(p.IDpiece_fini) || 0).filter((x: number) => x > 0)
  const fil = pieces.map((p: any) => Number(p.IDstock_fil) || 0).filter((x: number) => x > 0)
  if (ecru.length > 0) await query(`UPDATE stock_ecru SET IDmagasin = ${sourceId} WHERE IDstock_ecru IN (${ecru.join(',')})`)
  if (fini.length > 0) await query(`UPDATE stock_fini SET IDmagasin = ${sourceId} WHERE IDstock_fini IN (${fini.join(',')})`)
  if (fil.length > 0) await query(`UPDATE stock_fil SET IDMagasin = ${sourceId} WHERE IDstock_fil IN (${fil.join(',')})`)
}

transfertsRouter.delete('/:kind/:id', async (req: Request, res: Response) => {
  try {
    const kind = parseKind(req.params.kind)
    if (!kind) { res.status(404).json({ error: 'Not found' }); return }
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (!(await ensurePermission(req, res, kind))) return
    const h = await loadBonHead(kind, id)
    if (!h) { res.status(404).json({ error: 'Bon de transfert introuvable' }); return }
    if (await refuseSiVerrouille(res, kind, id)) return

    await returnAllPiecesToSource(id, h.IDmagasin_source)
    await query(`DELETE FROM piece_transfert WHERE IDbon_transfert = ${id}`)
    await query(`DELETE FROM bon_transfert WHERE IDbon_transfert = ${id}`)
    // The bon leaves the transport Expe had put it in (none asked yet).
    if (kind === 'rouleaux') await oublierBon(id)
    res.json({ ok: true })
  } catch (err) {
    console.error('Error deleting transfert:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  AVAILABLE STOCK AT SOURCE
// ════════════════════════════════════════════════════════
//
// A magasin can hold tens of thousands of legacy rolls (30k+ écru at MATEL),
// so this endpoint caps each group at AVAILABLE_CAP most-recent rows and
// supports a server-side ?q= (numero / lot / reference LIKE). The add/remove
// mutations therefore return { lines } only — the UI invalidates the
// available query instead of hydrating a full payload.

const AVAILABLE_CAP = 200

// ── Search criteria ────────────────────────────────────
//
// The picker search is multi-criteria: the free text splits on whitespace and
// EVERY term must match ("029 gris" = reference 029 AND coloris gris), and a
// term can additionally be pinned to one column as a chip ("Coloris : gris").
// Chips arrive as repeated `c=<field>:<value>` params, free terms as `q`.
//
// This has to run in SQL, not in JS: each group is capped at AVAILABLE_CAP
// most-recent rows, so filtering after the fetch would only ever search inside
// an arbitrary 200-row window of a magasin holding 30k+ rolls.

type SearchField = 'ref' | 'coloris' | 'numero' | 'lot' | 'fournisseur' | 'client' | 'commande'

const SEARCH_FIELDS: readonly SearchField[] = ['ref', 'coloris', 'numero', 'lot', 'fournisseur', 'client', 'commande']

/** Fields backed by an INTEGER column (#1390: the client order numero). A chip
 *  on one is an exact match, and a FREE term never searches it: piece numbers
 *  are « 3542/63 » and client orders run in the same thousands, so « 3911 »
 *  typed loose would mix the pieces of OF 3911 with those reserved to order
 *  3911. The order number is asked by its chip, on purpose. */
const NUMERIC_SEARCH_FIELDS: ReadonlySet<SearchField> = new Set<SearchField>(['commande'])

export interface SearchCriteria {
  /** Free terms — each must match at least one searchable column. */
  terms: string[]
  /** Field-pinned terms — each must match that column alone. */
  chips: Array<{ field: SearchField; value: string }>
}

/** Which SQL column(s) back each searchable field, per stock type. A field with
 *  no entry does not exist for that type (écru has no fournisseur, fil has no
 *  numero) and a chip naming it therefore matches nothing. */
type SearchColumns = Partial<Record<SearchField, string[]>>

function parseCriteria(req: Request): SearchCriteria {
  const terms = String(req.query.q ?? '').trim().split(/\s+/).filter(Boolean)
  const raw = req.query.c
  const list = Array.isArray(raw) ? raw : raw == null ? [] : [raw]
  const chips: SearchCriteria['chips'] = []
  for (const entry of list) {
    const text = String(entry)
    const sep = text.indexOf(':')
    if (sep <= 0) continue
    const field = text.slice(0, sep) as SearchField
    const value = text.slice(sep + 1).trim()
    if (!value || !SEARCH_FIELDS.includes(field)) continue
    chips.push({ field, value })
  }
  return { terms, chips }
}

/** LIKE pattern for one term.
 *  ⚠️ Every non-ASCII character becomes the single-char wildcard `_` instead of
 *  travelling to the server. Two reasons, both load-bearing: raw multi-byte
 *  UTF-8 inside a SQL string corrupts the Linux bridge (CLAUDE.md § HFSQL
 *  encoding), and the wildcard makes the match accent-insensitive in the
 *  direction users need — "ecru" and "écru" both match `%_cru%`, and coloris
 *  values carry accents inconsistently. The widening never reaches the user:
 *  the client re-applies the exact, accent-folded test on the rows that
 *  come back. */
export function likePattern(term: string): string {
  let ascii = ''
  for (const ch of term) ascii += ch.charCodeAt(0) < 128 ? ch : '_'
  return `%${esc(ascii)}%`
}

/** SQL predicate for the criteria over one stock type's columns ('' when the
 *  search is empty). Always returns a leading ' AND '. */
function searchSql(crit: SearchCriteria, cols: SearchColumns): string {
  const anyCols = (Object.keys(cols) as SearchField[]).filter((f) => !NUMERIC_SEARCH_FIELDS.has(f)).flatMap((f) => cols[f] ?? [])
  const parts: string[] = []
  for (const t of crit.terms) {
    if (anyCols.length === 0) continue
    const p = likePattern(t)
    parts.push(`(${anyCols.map((c) => `${c} LIKE '${p}'`).join(' OR ')})`)
  }
  for (const chip of crit.chips) {
    const chipCols = cols[chip.field]
    // Defensive: unreachable from the UI, whose field list is per tab. Matching
    // nothing is the honest answer — dropping the chip would silently WIDEN the
    // result set for a criterion the user believes they applied.
    if (!chipCols || chipCols.length === 0) return ' AND 1 = 0'
    if (NUMERIC_SEARCH_FIELDS.has(chip.field)) {
      if (!/^\d{1,9}$/.test(chip.value)) return ' AND 1 = 0'
      parts.push(`(${chipCols.map((c) => `${c} = ${parseInt(chip.value, 10)}`).join(' OR ')})`)
      continue
    }
    const p = likePattern(chip.value)
    parts.push(`(${chipCols.map((c) => `${c} LIKE '${p}'`).join(' OR ')})`)
  }
  return parts.length > 0 ? ` AND ${parts.join(' AND ')}` : ''
}

// colori_ecru / ref_fini_colori are joined purely so coloris becomes
// searchable — the DISPLAYED coloris is still resolved after the fact
// (polymorphic on ref_fini.avec_teinture for the fini side). Both joins are on
// the target's PK, so they can never multiply rows.
// Same for the client order a piece is reserved to (#1390): ligne_commande_client
// → commande_client → client, each on its PK.
const ECRU_SEARCH_COLS: SearchColumns = {
  ref: ['re.reference'], coloris: ['ce.reference'], numero: ['se.numero'], lot: ['se.lot'],
  client: ['cl.nom'], commande: ['cc.numero'],
}
const FINI_SEARCH_COLS: SearchColumns = {
  ref: ['rf.reference'], coloris: ['rfc.reference', 'ce.reference'], numero: ['sf.numero'], lot: ['sf.lot'],
  client: ['cl.nom'], commande: ['cc.numero'],
}
const FIL_SEARCH_COLS: SearchColumns = {
  ref: ['rf.reference'], coloris: ['cf.reference'], lot: ['sf.lot'], fournisseur: ['f.nom'],
}

interface AvailableRoll {
  stock_id: number
  reference: string
  coloris_reference: string
  numero: string
  lot: string
  poids: number
  metrage: number
  second_choix: number
  /** Free-text observations and défauts, shown as hover icons in the picker (#1297). */
  observations: string | null
  defauts: string | null
  /** Fini only (#1424): the knitter's notes on the source écru (lib/notes-tricoteur.ts). */
  observations_tricoteur?: string | null
  defauts_tricoteur?: string | null
  /** Écru only: the dyer order the piece is affected to (null when free). */
  affectation?: { commande: number; sst: number; sst_nom: string } | null
  /** Écru only: affected to an order whose ennoblisseur is NOT the bon's destination. */
  affectee_ailleurs?: boolean
  /** #1390: the client order the piece is reserved to (null when free). */
  client_nom: string | null
  commande_numero: number | null
}

// ── Second choix (LIVA #1119) ──────────────────────────
//
// The picker hides 2nd-choix rolls by default and offers a switch to show
// them. Measured on the dev copy: 2e choix is 1 % of MATEL's écru pool but
// 14 % of the factory's, and 67 of the 4 907 pieces transferred in 2026 were
// 2e choix — rare, never zero, so a hard exclusion (what the ticket asked for)
// would have blocked real movements. The predicate MUST be SQL-side: the list
// is capped at AVAILABLE_CAP rows, so a JS filter would only ever hide rows
// inside the window. The count of hidden rows travels back with the payload
// so the UI can say why a searched roll is not there.

// ── Affectation & consumed écru (LIVA #1121) ───────────
//
// Three facts measured on the dev copy drive the écru pool:
//   · 30 846 of the 31 983 écru the picker offered at MATEL already had a
//     stock_fini child — dyed, consumed, the finished roll is what travels.
//     Same exclusion as Tombé Métier › Stock (stock-ecru.ts), NOT EXISTS.
//   · being affected to a dyer order is the NORMAL state of a transferred
//     piece (11 710 of 12 946 since 2025 went TO the dyer of their order), so
//     affectation alone must never hide a piece.
//   · what Pierrot reported is the return: a piece at MATEL, affected to a
//     MATEL order, offered on a MATEL → usine bon. Rule: a piece affected to
//     an order whose ennoblisseur is NOT the bon's destination is hidden by
//     default, counted, and shown by a switch (?aff=1) — same shape as 2e choix.
// The affectation is also returned per row so the user always sees why a
// piece is there (« Cde MATEL n° 8989 »).

/** The client order a piece is reserved to (#1390), joined so it is searchable;
 *  the DISPLAYED client is resolved after the fact (reservationsClient). */
function clientJoins(piece: 'se' | 'sf'): string {
  return `LEFT JOIN ligne_commande_client lcc ON lcc.IDligne_commande_client = ${piece}.IDligne_commande_client ` +
    `LEFT JOIN commande_client cc ON cc.IDcommande_client = lcc.IDcommande_client ` +
    `LEFT JOIN client cl ON cl.IDclient = cc.IDclient `
}
const ECRU_FROM =
  `FROM stock_ecru se LEFT JOIN ref_ecru re ON se.IDref_ecru = re.IDref_ecru ` +
  `LEFT JOIN colori_ecru ce ON se.IDcolori_ecru = ce.IDcolori_ecru ` +
  `LEFT JOIN ligne_commande_sous_traitant lcs ON lcs.IDligne_commande_sous_traitant = se.IDref_commande_affectation ` +
  `LEFT JOIN commande_sous_traitant cst ON cst.IDcommande_sous_traitant = lcs.IDcommande_sous_traitant ` +
  clientJoins('se')
const FINI_FROM =
  `FROM stock_fini sf LEFT JOIN ref_fini rf ON sf.IDref_fini = rf.IDref_fini ` +
  `LEFT JOIN ref_fini_colori rfc ON sf.IDColoris = rfc.IDref_fini_colori ` +
  `LEFT JOIN colori_ecru ce ON sf.IDColoris = ce.IDcolori_ecru ` +
  clientJoins('sf')
// ── Only ETM's own rolls (LIVA #1169) ──────────────────
//
// `stock_ecru` is partitioned by IDsociete and TRM's freshly visited rolls
// sit at IDmagasin 0 too — the same building, the same "usine" — until TRM
// ships them, which is the moment they flip to IDsociete 1 (the handover in
// expeditions-trm.ts). Without a company filter the usine picker listed them
// the minute they came off the machine, and on 2026-09-17 three rolls of OF
// 3568 (plus 3573/23, never shipped) went to MATEL on bon 4441 before TRM had
// shipped them — the roll then read « MATEL » on TRM's own avis. Same rule as
// the ETM stock screen (stock-ecru.ts, `se.IDsociete = 1`): a roll ETM does
// not own yet is never offered, at any magasin, and never accepted on a bon.
const ECRU_OWNED = 'se.IDsociete = 1'
// ── Écru that has LEFT stock without a fini child (LIVA #1187) ─────────
//
// Two exits the NOT EXISTS on stock_fini does not see, both already excluded
// by Tombé Métier › Stock — the picker must agree with it, or a piece the user
// can no longer find anywhere keeps being offered on every new bon:
//   · a donation: for écru the FK `IDcommande_donation` IS the exit fact (no
//     état column, #1154). On 2026-09-23 Pierrot got 14 pieces of 027 offered
//     again on bon 4447 → MATEL: MATEL had sewn them into joined rolls, he had
//     returned them to the usine on bon 4421 and written them off on the
//     donation order 3962 « Missing ». 291 donated écru sat in the usine pool.
//   · a component of a merged roll (#1149): consumed, but only
//     `stock_fini_source` says so, and the driver refuses a subquery on that
//     table — the (tiny) id set is read flat and inlined as a literal list.
const ECRU_NOT_DONATED = '(se.IDcommande_donation IS NULL OR se.IDcommande_donation = 0)'
const ecruNotMerged = (merged: ReadonlySet<number>) =>
  merged.size > 0 ? ` AND se.IDstock_ecru NOT IN (${[...merged].join(',')})` : ''
const ecruWhere = (sourceId: number, crit: SearchCriteria, merged: ReadonlySet<number>) =>
  `WHERE se.IDmagasin = ${sourceId} AND ${ECRU_OWNED} AND ${ECRU_NOT_DONATED} AND (se.IDligne_expedition_ETM IS NULL OR se.IDligne_expedition_ETM = 0) ` +
  `AND NOT EXISTS (SELECT 1 FROM stock_fini sfc WHERE sfc.IDstock_ecru = se.IDstock_ecru)${ecruNotMerged(merged)}${searchSql(crit, ECRU_SEARCH_COLS)}`
// Fini: legacy FEN_Gestion_d_un_bon_de_transfert lists only état 3 (Validé)
// and no donation roll — ported here (#1121, point 4).
const finiWhere = (sourceId: number, crit: SearchCriteria) =>
  `WHERE sf.IDmagasin = ${sourceId} AND (sf.IDligne_expedition IS NULL OR sf.IDligne_expedition = 0) AND sf.destockage = 0 ` +
  `AND sf.IDetat_stock_fini = 3 AND (sf.IDcommande_donation IS NULL OR sf.IDcommande_donation = 0)${searchSql(crit, FINI_SEARCH_COLS)}`

/** Écru view options. `destId` is the bon's destination magasin; without it
 *  (older callers, the guard) no affectation rule applies. */
export interface EcruViewOpts { showSecondChoix?: boolean; destId?: number; showAffectees?: boolean }
const ecruSc = (o: EcruViewOpts) => (o.showSecondChoix ?? true) ? '' : ' AND se.second_choix = 0'
/** « affected elsewhere » = affected to an order whose sous-traitant is not the destination
 *  (a dangling affectation, line deleted, counts as elsewhere). */
const AFF_ELSEWHERE = (destId: number) =>
  `(se.IDref_commande_affectation > 0 AND (cst.IDsous_traitant IS NULL OR cst.IDsous_traitant <> ${destId}))`
const ecruAff = (o: EcruViewOpts) => (o.destId === undefined || o.showAffectees) ? '' : ` AND NOT ${AFF_ELSEWHERE(o.destId)}`

/** How many 2nd-choix rolls the current criteria would list if the switch
 *  were on — what the default view hides. Same FROM/WHERE as the loaders so
 *  the count and the list can never disagree. */
export async function countSecondChoixHidden(sourceId: number, crit: SearchCriteria, opts: EcruViewOpts = {}): Promise<{ ecru: number; fini: number }> {
  const merged = await mergedComponentEcruIds()
  const [e, f] = await Promise.all([
    query<{ n: number }>(`SELECT COUNT(*) AS n ${ECRU_FROM}${ecruWhere(sourceId, crit, merged)}${ecruAff(opts)} AND se.second_choix = 1`),
    query<{ n: number }>(`SELECT COUNT(*) AS n ${FINI_FROM}${finiWhere(sourceId, crit)} AND sf.second_choix = 1`),
  ])
  return { ecru: Number(e[0]?.n) || 0, fini: Number(f[0]?.n) || 0 }
}

/** How many écru the affectation rule hides for this destination (within the
 *  2e-choix view in force, so the two counters never overlap). */
export async function countAffecteesHidden(sourceId: number, crit: SearchCriteria, opts: EcruViewOpts): Promise<number> {
  if (opts.destId === undefined) return 0
  const merged = await mergedComponentEcruIds()
  const rows = await query<{ n: number }>(
    `SELECT COUNT(*) AS n ${ECRU_FROM}${ecruWhere(sourceId, crit, merged)}${ecruSc(opts)} AND ${AFF_ELSEWHERE(opts.destId)}`,
  )
  return Number(rows[0]?.n) || 0
}

export async function loadAvailableEcru(sourceId: number, crit: SearchCriteria, showSecondChoix = true, view: Omit<EcruViewOpts, 'showSecondChoix'> = {}): Promise<AvailableRoll[]> {
  const opts: EcruViewOpts = { ...view, showSecondChoix }
  const merged = await mergedComponentEcruIds()
  const raw = await query<any>(
    `SELECT TOP ${AVAILABLE_CAP} se.IDstock_ecru, se.numero, se.lot, se.poids, se.metrage, se.second_choix, se.observations, se.IDcolori_ecru, ` +
      `se.IDref_commande_affectation AS aff_line, cst.IDcommande_sous_traitant AS aff_cmd, cst.IDsous_traitant AS aff_sst, ` +
      `se.IDligne_commande_client AS lcc_client, ` +
      `re.reference AS ref_label ` +
      ECRU_FROM + ecruWhere(sourceId, crit, merged) + ecruSc(opts) + ecruAff(opts) + ' ' +
      `ORDER BY se.IDstock_ecru DESC`,
  )
  let fixed = await fixEncoding(raw, 'stock_ecru', 'IDstock_ecru', ['numero', 'lot', 'observations'])
  fixed = await repairAliased(fixed, 'ref_ecru', 'IDref_ecru', { ref_label: 'reference' })
  const [col, sstNames, defectsByEcru, { clientByLcc, commandeNumByLcc }] = await Promise.all([
    loadEcruColorisMap((fixed as any[]).map((r) => Number(r.IDcolori_ecru) || 0)),
    resolveSstNames((fixed as any[]).map((r) => Number(r.aff_sst) || 0)),
    fetchDefectsByEcru((fixed as any[]).map((r) => Number(r.IDstock_ecru) || 0)),
    reservationsClient((fixed as any[]).map((r) => Number(r.lcc_client) || 0)),
  ])
  return (fixed as any[]).map((r) => {
    const affLine = Number(r.aff_line) || 0
    const affSst = Number(r.aff_sst) || 0
    return {
      stock_id: Number(r.IDstock_ecru),
      reference: (r.ref_label ?? '').toString(),
      coloris_reference: col.get(Number(r.IDcolori_ecru)) ?? '',
      numero: (r.numero ?? '').toString(), lot: (r.lot ?? '').toString(),
      poids: Number(r.poids) || 0, metrage: Number(r.metrage) || 0,
      second_choix: Number(r.second_choix) || 0,
      observations: textOrNull(r.observations),
      defauts: textOrNull(defautSummary(defectsByEcru.get(Number(r.IDstock_ecru)) ?? [])),
      affectation: affLine > 0
        ? { commande: Number(r.aff_cmd) || 0, sst: affSst, sst_nom: affSst > 0 ? (sstNames.get(affSst) ?? '') : '' }
        : null,
      affectee_ailleurs: affLine > 0 && view.destId !== undefined && affSst !== view.destId,
      client_nom: clientByLcc.get(Number(r.lcc_client) || 0) ?? null,
      commande_numero: commandeNumByLcc.get(Number(r.lcc_client) || 0) ?? null,
    }
  })
}

export async function loadAvailableFini(sourceId: number, crit: SearchCriteria, showSecondChoix = true): Promise<AvailableRoll[]> {
  const sc = showSecondChoix ? '' : ' AND sf.second_choix = 0'
  const raw = await query<any>(
    `SELECT TOP ${AVAILABLE_CAP} sf.IDstock_fini, sf.numero, sf.lot, sf.poids, sf.metrage, sf.second_choix, sf.observations, sf.observation_sst, sf.IDColoris, ` +
      `rf.reference AS ref_label, rf.avec_teinture, sf.IDligne_commande_client AS lcc_client ` +
      FINI_FROM + finiWhere(sourceId, crit) + sc + ' ' +
      `ORDER BY sf.IDstock_fini DESC`,
  )
  let fixed = await fixEncoding(raw, 'stock_fini', 'IDstock_fini', ['numero', 'lot', 'observations', 'observation_sst'])
  fixed = await repairAliased(fixed, 'ref_fini', 'IDref_fini', { ref_label: 'reference' })
  const washIds: number[] = []
  const dyeIds: number[] = []
  for (const r of fixed as any[]) {
    if ((Number(r.avec_teinture) || 0) === 0) washIds.push(Number(r.IDColoris) || 0)
    else dyeIds.push(Number(r.IDColoris) || 0)
  }
  const [washCol, dyeCol, { clientByLcc, commandeNumByLcc }, notesTricoteur] = await Promise.all([
    loadEcruColorisMap(washIds), loadFiniColorisMap(dyeIds),
    reservationsClient((fixed as any[]).map((r) => Number(r.lcc_client) || 0)),
    notesTricoteurParFini((fixed as any[]).map((r) => Number(r.IDstock_fini) || 0)),
  ])
  return (fixed as any[]).map((r) => {
    const colId = Number(r.IDColoris) || 0
    const avec = Number(r.avec_teinture) || 0
    return {
      stock_id: Number(r.IDstock_fini),
      reference: (r.ref_label ?? '').toString(),
      coloris_reference: (avec === 0 ? washCol.get(colId) : dyeCol.get(colId)) ?? '',
      numero: (r.numero ?? '').toString(), lot: (r.lot ?? '').toString(),
      poids: Number(r.poids) || 0, metrage: Number(r.metrage) || 0,
      second_choix: Number(r.second_choix) || 0,
      observations: textOrNull(r.observations),
      defauts: textOrNull(r.observation_sst),
      observations_tricoteur: notesTricoteur.get(Number(r.IDstock_fini))?.observations_tricoteur ?? null,
      defauts_tricoteur: notesTricoteur.get(Number(r.IDstock_fini))?.defauts_tricoteur ?? null,
      client_nom: clientByLcc.get(Number(r.lcc_client) || 0) ?? null,
      commande_numero: commandeNumByLcc.get(Number(r.lcc_client) || 0) ?? null,
    }
  })
}

interface AvailableFilLot {
  stock_id: number
  lot: string
  reference: string
  coloris_reference: string
  poids: number
  fournisseur_nom: string
  commentaire: string | null
}

export async function loadAvailableFil(sourceId: number, crit: SearchCriteria): Promise<AvailableFilLot[]> {
  const like = searchSql(crit, FIL_SEARCH_COLS)
  // terminé is accented — cannot be named in SQL on the Linux bridge. Windows
  // names it aliased; the bridge pulls it via sf.* and we resolve by prefix.
  const select = IS_WINDOWS
    ? `sf.IDstock_fil, sf.IDfournisseur, sf.IDref_fil, sf.IDcolori_fil, sf.lot, sf.stock, sf.commentaire, sf.terminé AS termine, rf.reference AS ref_fil, cf.reference AS colori_reference, f.nom AS fournisseur_nom`
    : `sf.*, rf.reference AS ref_fil, cf.reference AS colori_reference, f.nom AS fournisseur_nom`
  const raw = await query<any>(
    `SELECT TOP ${AVAILABLE_CAP * 2} ${select} ` +
      `FROM stock_fil sf ` +
      `LEFT JOIN ref_fil rf ON sf.IDref_fil = rf.IDref_fil ` +
      `LEFT JOIN colori_fil cf ON sf.IDcolori_fil = cf.IDcolori_fil ` +
      `LEFT JOIN fournisseur f ON sf.IDfournisseur = f.IDfournisseur ` +
      `WHERE sf.IDMagasin = ${sourceId} AND ${filEtmSql('sf')}${like} ORDER BY sf.IDstock_fil DESC`,
  )
  let fixed = await fixEncoding(raw, 'stock_fil', 'IDstock_fil', ['lot', 'commentaire'])
  fixed = await repairAliased(fixed, 'ref_fil', 'IDref_fil', { ref_fil: 'reference' })
  fixed = await repairAliased(fixed, 'colori_fil', 'IDcolori_fil', { colori_reference: 'reference' })
  fixed = await repairAliased(fixed, 'fournisseur', 'IDfournisseur', { fournisseur_nom: 'nom' })
  return (fixed as any[])
    .filter((r) => (Number(pickVal(r, /^termin/i)) || 0) === 0)
    .slice(0, AVAILABLE_CAP)
    .map((r) => ({
      stock_id: Number(r.IDstock_fil),
      lot: (r.lot ?? '').toString(),
      reference: (r.ref_fil ?? '').toString(),
      coloris_reference: (r.colori_reference ?? '').toString(),
      poids: Number(r.stock) || 0,
      fournisseur_nom: (r.fournisseur_nom ?? '').toString(),
      commentaire: (r.commentaire ?? '').toString().trim() || null,
    }))
}

transfertsRouter.get('/:kind/:id/available', async (req: Request, res: Response) => {
  try {
    const kind = parseKind(req.params.kind)
    if (!kind) { res.status(404).json({ error: 'Not found' }); return }
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const h = await loadBonHead(kind, id)
    if (!h) { res.status(404).json({ error: 'Bon de transfert introuvable' }); return }
    const crit = parseCriteria(req)

    if (kind === 'rouleaux') {
      // ?sc=1 shows 2nd-choix rolls, ?aff=1 shows écru affected to another
      // ennoblisseur than the destination; both default hidden + counted.
      const showSc = String(req.query.sc ?? '') === '1'
      const showAff = String(req.query.aff ?? '') === '1'
      const view: EcruViewOpts = { showSecondChoix: showSc, destId: h.IDmagasin_destination, showAffectees: showAff }
      const [ecru, fini, hidden, hiddenAff] = await Promise.all([
        loadAvailableEcru(h.IDmagasin_source, crit, showSc, { destId: h.IDmagasin_destination, showAffectees: showAff }),
        loadAvailableFini(h.IDmagasin_source, crit, showSc),
        showSc ? Promise.resolve({ ecru: 0, fini: 0 }) : countSecondChoixHidden(h.IDmagasin_source, crit, view),
        showAff ? Promise.resolve(0) : countAffecteesHidden(h.IDmagasin_source, crit, view),
      ])
      res.json({
        ecru, fini, cap: AVAILABLE_CAP,
        second_choix_shown: showSc, hidden_second_choix: hidden,
        affectees_shown: showAff, hidden_affectees: { ecru: hiddenAff },
      })
      return
    }
    const fil = await loadAvailableFil(h.IDmagasin_source, crit)
    res.json({ fil, cap: AVAILABLE_CAP })
  } catch (err) {
    console.error('Error fetching available stock for transfert:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  PIECES — add (bulk) / remove, moving stock immediately
// ════════════════════════════════════════════════════════

const addPiecesBody = z.object({
  type: z.enum(['ecru', 'fini', 'fil']),
  stockIds: z.array(z.number().int().positive()).min(1).max(500),
})

transfertsRouter.put('/:kind/:id/pieces', async (req: Request, res: Response) => {
  try {
    const kind = parseKind(req.params.kind)
    if (!kind) { res.status(404).json({ error: 'Not found' }); return }
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (!(await ensurePermission(req, res, kind))) return
    if (await refuseSiVerrouille(res, kind, id)) return
    const parsed = addPiecesBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const { type, stockIds } = parsed.data
    if ((kind === 'rouleaux') !== (type !== 'fil')) {
      res.status(400).json({ error: 'type_kind_mismatch' })
      return
    }
    const h = await loadBonHead(kind, id)
    if (!h) { res.status(404).json({ error: 'Bon de transfert introuvable' }); return }

    // Re-validate each roll/lot is still at the source and shippable — the UI
    // list may be stale (legacy app shares the data live). Invalid ids are
    // skipped, valid ones applied; the count is reported back.
    const inIds = Array.from(new Set(stockIds)).join(',')
    let validIds: number[] = []
    if (type === 'ecru') {
      const rows = await query<any>(
        // IDsociete = 1: a TRM roll not yet shipped is not ETM's to move (#1169).
        // Donated écru has left stock (#1187), same predicate as ecruWhere.
        `SELECT IDstock_ecru FROM stock_ecru WHERE IDstock_ecru IN (${inIds}) AND IDmagasin = ${h.IDmagasin_source} AND IDsociete = 1 ` +
          `AND (IDcommande_donation IS NULL OR IDcommande_donation = 0) AND (IDligne_expedition_ETM IS NULL OR IDligne_expedition_ETM = 0)`,
      )
      // Consumed = own fini child OR component of a merged roll — the list
      // hides both, a stale or hand-built request must not slip one through.
      const consumed = await consumedEcruIds(rows.map((r: any) => Number(r.IDstock_ecru)))
      validIds = rows.map((r: any) => Number(r.IDstock_ecru)).filter((sid: number) => !consumed.has(sid))
    } else if (type === 'fini') {
      const rows = await query<any>(
        `SELECT IDstock_fini FROM stock_fini WHERE IDstock_fini IN (${inIds}) AND IDmagasin = ${h.IDmagasin_source} AND (IDligne_expedition IS NULL OR IDligne_expedition = 0) AND destockage = 0`,
      )
      validIds = rows.map((r: any) => Number(r.IDstock_fini))
    } else {
      const rows = await query<any>(
        `SELECT IDstock_fil FROM stock_fil WHERE IDstock_fil IN (${inIds}) AND IDMagasin = ${h.IDmagasin_source}`,
      )
      validIds = rows.map((r: any) => Number(r.IDstock_fil))
    }
    if (validIds.length === 0) {
      res.status(409).json({ error: 'no_valid_pieces', message: 'Aucune pièce sélectionnée n’est encore disponible au magasin source.' })
      return
    }

    // Insert the lines, then move the stock to the destination. The pieces are
    // inserted one by one (HFSQL has no multi-row VALUES on this path) — the
    // PK is auto-assigned like ligne_expedition's.
    for (const sid of validIds) {
      const cols = type === 'ecru' ? `${sid}, 0, 0` : type === 'fini' ? `0, ${sid}, 0` : `0, 0, ${sid}`
      await query(`INSERT INTO piece_transfert (IDbon_transfert, IDpiece_ecru, IDpiece_fini, IDstock_fil) VALUES (${id}, ${cols})`)
    }
    const inValid = validIds.join(',')
    if (type === 'ecru') await query(`UPDATE stock_ecru SET IDmagasin = ${h.IDmagasin_destination} WHERE IDstock_ecru IN (${inValid})`)
    else if (type === 'fini') await query(`UPDATE stock_fini SET IDmagasin = ${h.IDmagasin_destination} WHERE IDstock_fini IN (${inValid})`)
    else await query(`UPDATE stock_fil SET IDMagasin = ${h.IDmagasin_destination} WHERE IDstock_fil IN (${inValid})`)

    res.json({ lines: await loadLines(kind, id), added: validIds.length, skipped: stockIds.length - validIds.length })
  } catch (err) {
    console.error('Error adding pieces to transfert:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

transfertsRouter.delete('/:kind/:id/pieces/:pieceId', async (req: Request, res: Response) => {
  try {
    const kind = parseKind(req.params.kind)
    if (!kind) { res.status(404).json({ error: 'Not found' }); return }
    const id = parseInt(req.params.id, 10)
    const pieceId = parseInt(req.params.pieceId, 10)
    if (isNaN(id) || isNaN(pieceId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (!(await ensurePermission(req, res, kind))) return
    if (await refuseSiVerrouille(res, kind, id)) return
    const h = await loadBonHead(kind, id)
    if (!h) { res.status(404).json({ error: 'Bon de transfert introuvable' }); return }

    const rows = await query<any>(
      `SELECT IDpiece_transfert, IDpiece_ecru, IDpiece_fini, IDstock_fil FROM piece_transfert WHERE IDpiece_transfert = ${pieceId} AND IDbon_transfert = ${id}`,
    )
    if (rows.length === 0) { res.status(404).json({ error: 'Pièce introuvable sur ce bon' }); return }
    const p = rows[0]
    const ecruId = Number(p.IDpiece_ecru) || 0
    const finiId = Number(p.IDpiece_fini) || 0
    const filId = Number(p.IDstock_fil) || 0
    if (ecruId > 0) await query(`UPDATE stock_ecru SET IDmagasin = ${h.IDmagasin_source} WHERE IDstock_ecru = ${ecruId}`)
    else if (finiId > 0) await query(`UPDATE stock_fini SET IDmagasin = ${h.IDmagasin_source} WHERE IDstock_fini = ${finiId}`)
    else if (filId > 0) await query(`UPDATE stock_fil SET IDMagasin = ${h.IDmagasin_source} WHERE IDstock_fil = ${filId}`)
    await query(`DELETE FROM piece_transfert WHERE IDpiece_transfert = ${pieceId}`)

    res.json({ lines: await loadLines(kind, id) })
  } catch (err) {
    console.error('Error removing piece from transfert:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  PDF — Bordereau de livraison
// ════════════════════════════════════════════════════════

export async function buildBonTransfertPdfData(kind: Kind, id: number): Promise<BonTransfertPdfData | null> {
  const h = await loadBonHead(kind, id)
  if (!h) return null
  const [sstNames, transNames, adr, lines] = await Promise.all([
    resolveSstNames([h.IDmagasin_source, h.IDmagasin_destination]),
    resolveTransporteurNames([h.IDtransporteur]),
    loadAdresse(h.IDadresse_destination),
    loadLines(kind, id),
  ])

  const a = adr as any
  const adresseDestination = a
    ? {
        nom: (a.nom ?? null) as string | null,
        adresse1: (a.adresse1 ?? null) as string | null,
        adresse2: (a.adresse2 ?? null) as string | null,
        adresse3: (a.adresse3 ?? null) as string | null,
        cp: (a.cp ?? null) as string | null,
        ville: (a.ville ?? null) as string | null,
        pays: (a.pays ?? null) as string | null,
      }
    : null

  let articles: BtArticle[] = []
  let filRows: BtFilRow[] = []
  if (kind === 'rouleaux') {
    // Group pieces by reference — one gold band per article like the legacy
    // ETAT_Bon_de_transfert ("128/101 : interlock - 100% polyester").
    const byRef = new Map<string, BtArticle>()
    for (const l of lines as RouleauxLine[]) {
      const key = l.reference || '—'
      let art = byRef.get(key)
      if (!art) {
        const sousTitre = [l.designation, l.composition].filter(Boolean).join(' - ')
        art = { titre: key, sousTitre: sousTitre || null, pieces: [] }
        byRef.set(key, art)
      }
      const piece: BtPiece = {
        reference: l.reference, coloris: l.coloris_reference, numero: l.numero,
        lot: l.lot, poids: l.poids, metrage: l.metrage,
      }
      art.pieces.push(piece)
    }
    articles = Array.from(byRef.values())
    for (const art of articles) art.pieces.sort((x, y) => pieceCollator.compare(x.numero, y.numero))
  } else {
    filRows = (lines as FilLine[]).map((l) => ({
      lot: l.lot, reference: l.reference, coloris: l.coloris_reference,
      poids: l.poids, fournisseur: l.fournisseur_nom,
    }))
  }

  return {
    numero: id,
    typeMatiere: kind === 'rouleaux' ? 1 : 2,
    dateLong: formatHfsqlDateLongFr(h.date),
    sourceNom: magasinNom(h.IDmagasin_source, sstNames),
    destinationNom: magasinNom(h.IDmagasin_destination, sstNames),
    transporteurNom: transNames.get(h.IDtransporteur) || null,
    adresseDestination,
    commentaire: h.commentaire,
    articles,
    filRows,
  }
}

export async function renderBonTransfertPdfBuffer(data: BonTransfertPdfData): Promise<Buffer> {
  return renderToBuffer(
    React.createElement(BonTransfertPdf, { data }) as unknown as React.ReactElement<
      import('@react-pdf/renderer').DocumentProps
    >,
  )
}

transfertsRouter.get('/:kind/:id/pdf', async (req: Request, res: Response) => {
  try {
    const kind = parseKind(req.params.kind)
    if (!kind) { res.status(404).json({ error: 'Not found' }); return }
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const data = await buildBonTransfertPdfData(kind, id)
    if (!data) { res.status(404).json({ error: 'Bon de transfert introuvable' }); return }
    const buffer = await renderBonTransfertPdfBuffer(data)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="bordereau-transfert-${id}.pdf"`)
    // Allow cross-origin iframe embedding (SendEmailDialog preview).
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.end(buffer)
  } catch (err) {
    console.error('Error rendering bon de transfert PDF:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  EMAIL
// ════════════════════════════════════════════════════════

interface EmailRecipientPayload { email: string; name?: string; source: 'contact'; contactId: number }

async function buildTransfertEmailDefaults(kind: Kind, id: number): Promise<{
  recipients: { selected: EmailRecipientPayload[]; suggestions: EmailRecipientPayload[] }
  subject: string
  body: string
  destinationNom: string
} | null> {
  const h = await loadBonHead(kind, id)
  if (!h) return null
  const sstNames = await resolveSstNames([h.IDmagasin_destination])
  const destNom = magasinNom(h.IDmagasin_destination, sstNames)

  // Recipients: contacts of the destination sous-traitant (envoi_bt → selected).
  // Destination 0 = Ets Malterre — no external contacts to preselect.
  //
  // ⚠ The flag is `envoi_bt`, NOT `envoi_bl` (ticket #1097). A bon de transfert
  // and a bon de livraison do not go to the same people at a sous-traitant, and
  // until the column existed this reused envoi_bl and mailed the wrong ones.
  // The column is new and starts at 0 everywhere, so a sous-traitant nobody has
  // ticked yet preselects NOBODY — its contacts still show as one-click
  // suggestions in the dialog, so nothing is unreachable, it just isn't assumed.
  const selected: EmailRecipientPayload[] = []
  const suggestions: EmailRecipientPayload[] = []
  if (h.IDmagasin_destination > 0) {
    const contactRows = await query<any>(
      `SELECT IDcontact, nom, prenom, mail, envoi_bt, est_visible FROM contact WHERE IDsous_traitant = ${h.IDmagasin_destination}`,
    )
    const fixed = await fixEncoding(contactRows, 'contact', 'IDcontact', ['nom', 'prenom', 'mail'])
    const seen = new Set<string>()
    for (const c of fixed as any[]) {
      if (c.est_visible === 0) continue
      const raw = (c.mail ?? '').toString().trim()
      if (!raw || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) continue
      const key = raw.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const displayName = [c.prenom, c.nom].map((s: string | null) => (s ?? '').toString().trim()).filter((s: string) => s.length > 0).join(' ')
      const recipient: EmailRecipientPayload = { email: raw, source: 'contact', contactId: Number(c.IDcontact) }
      if (displayName) recipient.name = displayName
      if (Number(c.envoi_bt) === 1) selected.push(recipient)
      else suggestions.push(recipient)
    }
  }

  const subject = `Bordereau de livraison N°${id} - ETS Malterre`
  const body =
    `Bonjour,\n\n` +
    `Veuillez trouver ci-joint notre bordereau de livraison N°${id}.\n\n` +
    `Nous restons à votre disposition pour toute information complémentaire.\n\n` +
    `Cordialement,`
  return { recipients: { selected, suggestions }, subject, body, destinationNom: destNom }
}

transfertsRouter.get('/:kind/:id/email-defaults', async (req: Request, res: Response) => {
  try {
    const kind = parseKind(req.params.kind)
    if (!kind) { res.status(404).json({ error: 'Not found' }); return }
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const defaults = await buildTransfertEmailDefaults(kind, id)
    if (!defaults) { res.status(404).json({ error: 'Bon de transfert introuvable' }); return }
    res.json(defaults)
  } catch (err) {
    console.error('Error building transfert email defaults:', err)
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
  dev_skip_send: z.boolean().optional(),
})
const ALLOW_DEV_SKIP_SEND = process.env.NODE_ENV !== 'production'

transfertsRouter.post('/:kind/:id/email', async (req: Request, res: Response) => {
  try {
    const kind = parseKind(req.params.kind)
    if (!kind) { res.status(404).json({ error: 'Not found' }); return }
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
    const parsed = emailBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const devSkip = parsed.data.dev_skip_send === true && ALLOW_DEV_SKIP_SEND

    let messageId: string
    if (devSkip) {
      messageId = `dev-skip-${Date.now()}`
      console.log(`[dev-skip-send] transfert ${kind} #${id} — fake send to ${parsed.data.to.join(', ')}`)
    } else {
      const senderEmail = await getUserEmail(req.userId)
      if (!senderEmail) {
        res.status(400).json({
          error: 'no_sender_email',
          message: "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans Paramètres › Utilisateurs.",
        })
        return
      }
      const userRows = await query<{ prenom: string | null; nom: string | null }>(
        `SELECT IDutilisateur, prenom, nom FROM utilisateur WHERE IDutilisateur = ${req.userId}`,
      )
      const fixedUser = await fixEncoding(userRows, 'utilisateur', 'IDutilisateur', ['prenom', 'nom'])
      const u = (fixedUser[0] as any) ?? null
      const displayName = u ? [u.prenom, u.nom].filter((s: string | null) => s && s.trim()).map((s: string) => s.trim()).join(' ') : ''
      const fromName = displayName ? `${displayName} - ETS Malterre` : 'ETS Malterre'

      const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = []
      if (parsed.data.attach_pdf !== false) {
        const data = await buildBonTransfertPdfData(kind, id)
        if (!data) { res.status(404).json({ error: 'Bon de transfert introuvable' }); return }
        attachments.push({ filename: `bordereau-transfert-${id}.pdf`, content: await renderBonTransfertPdfBuffer(data), contentType: 'application/pdf' })
      }
      for (const a of parsed.data.extra_attachments ?? []) {
        attachments.push({ filename: a.filename, content: Buffer.from(a.content_base64, 'base64'), contentType: a.content_type })
      }
      messageId = await sendMail({
        from: senderEmail, fromName, to: parsed.data.to, cc: parsed.data.cc, bcc: parsed.data.bcc,
        subject: parsed.data.subject, body: parsed.data.body,
        attachments: attachments.length > 0 ? attachments : undefined,
      })
    }

    // No envoi_email audit row: the legacy type_doc catalog has no "bon de
    // transfert" entry, and inventing one would collide with legacy views.
    res.json({ ok: true, messageId })
  } catch (err) {
    console.error('Error sending transfert email:', err)
    const message = err instanceof Error ? err.message : 'Internal server error'
    res.status(500).json({ error: 'send_failed', message })
  }
})
