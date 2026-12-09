import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import React from 'react'
import { renderToBuffer } from '@react-pdf/renderer'
import { query, fixEncoding, queryB64Text } from '../lib/hfsql-auto.js'
import { PlanningAtelierPdf, type PlanningAtelierPdfData } from '../lib/pdf/PlanningAtelierPdf.js'
import { addDays, dernierJourDesiderata, dtLiteral, normalizeDesiderata, periodesDesiderata, selectDesiderata, selectEntries, insertEntry } from '../lib/planning-bonnetier.js'
import { mpsPg } from '../lib/mps-pg.js'
import { isEffectiveAdmin } from '../lib/auth.js'
import { trmUserHasMenu } from '../lib/permissions-trm.js'
import { lireEtat, type AgentRun } from '../lib/agents/store.js'
import { SondageEnCoursError } from '../lib/agents/verrous.js'
import { equipesDeLaSemaine, estDimanche } from '../lib/agents/planning-atelier/regles.js'
import {
  derniereInstruction,
  accepterProposition,
  arretsDeLaSemaine,
  arretsVus,
  conflitsDeLaSemaine,
  propositionEnAttente,
  repondreProposition,
  ecartsDuRun,
  lignesDeLaGrille,
  PLANNING_ATELIER_SLUG,
  PLANNING_ATELIER_VERSION_INITIALE,
  PlanningRefus,
  preparerSemaine,
  resultatPlanning,
  runDeLaSemaine,
  validerSemaine,
} from '../lib/agents/planning-atelier/agent.js'
import { auteur } from './agents-ia.js'

// Atelier planning (TRM knitting mill) — weekly bonnetier schedule + desiderata.
// Legacy: FI_Planning_Atelier.wdw / FEN_Desiderata.wdw in TRM mode.
//
// Tables:
//   planning_bonnetier  IDplanning_bonnetier, date_debut (DATETIME), date_fin (DATETIME), IDbonnetier
//                       — one row per bonnetier per worked day; the shift (Matin /
//                       Après-Midi / Nuit) is derived from the start hour, no équipe column.
//   bonnetier           accented columns `prénom` / `archivé` — same read/write rules as
//                       `prospect` (SELECT * + key folding; queryB64Text on the Linux bridge).
//                       Grid shows archivé = 0 AND regleur = 0 (regleurs are excluded, verified
//                       against the legacy screen).
//   desiderata          IDdesiderata, DATE (reserved word — comes back uppercased; 8-char
//                       YYYYMMDD), description, IDbonnetier, justifie, declare. Writes use a
//                       positional INSERT (self-assigned max+1 PK) so the reserved `date`
//                       column is never named.
//
// These tables are TRM-only (no IDsociete partitioning).

export const planningAtelierRouter: RouterType = Router()

import { IS_WINDOWS } from '../lib/sst-shared.js'

// ── Helpers ──────────────────────────────────────────────

function esc(value: string): string {
  return value.replace(/'/g, "''")
}

/** SQL literal for a user-supplied text value. Pure-ASCII → quoted literal;
 *  accented values → hex literal of their Latin-1 bytes (the Linux bridge
 *  corrupts raw multi-byte UTF-8 embedded in a SQL string). */
function sqlText(value: string | null | undefined): string {
  const v = (value ?? '').toString()
  if (v === '') return "''"
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(v)) return `'${esc(v)}'`
  return `x'${Buffer.from(v, 'latin1').toString('hex')}'`
}

function n(v: unknown): number {
  const x = Number(v)
  return Number.isFinite(x) ? x : 0
}

/** Fold a column key: strip accents + lowercase (prénom → prenom). */
function foldKey(k: string): string {
  return k.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/** Case/accent-insensitive getter with a prefix fallback for the Linux
 *  bridge's accent-truncated keys (prénom → `pr`). Same shape as prospects.ts. */
function rawGet(raw: Record<string, unknown>, re: RegExp): unknown {
  for (const [k, v] of Object.entries(raw)) {
    if (re.test(k)) return v
  }
  return undefined
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^\d{2}:\d{2}$/

/** YYYYMMDD for desiderata / date columns. */
function ymd(date: string): string {
  return date.replace(/-/g, '')
}

// ── Bonnetiers ───────────────────────────────────────────

interface BonnetierRow {
  IDbonnetier: number
  prenom: string
  nom: string
  regleur: number
  archive: number
  IDrole_employe: number
}

// The `prénom` column key comes back in unpredictable shapes from the Linux
// bridge — `pr` (truncated), `pr�nom`, `pr?nom`, or worse — and the shape has
// been observed to CHANGE mid-process on the same connection (prod, 2026-07-06).
// Match any `pr…nom`-ish key (`preference` doesn't end in "nom" so it stays
// out), then fall back to the column physically before `nom` in the legacy
// table layout, which is always prénom whatever its key got mangled into.
let prenomKeyWarned = false
function bonnetierPrenom(raw: Record<string, unknown>): string {
  const direct = rawGet(raw, /^pr$|^pr.*nom$/i)
  if (direct !== undefined) return String(direct ?? '')
  const keys = Object.keys(raw)
  const i = keys.indexOf('nom')
  if (!prenomKeyWarned) {
    prenomKeyWarned = true
    console.warn(`[planning-atelier] prénom key unrecognizable, using positional fallback; keys=${keys.join(',')}`)
  }
  return i > 0 ? String(raw[keys[i - 1]] ?? '') : ''
}

function normalizeBonnetierRow(raw: Record<string, unknown>): BonnetierRow {
  return {
    IDbonnetier: n(raw.IDbonnetier),
    prenom: bonnetierPrenom(raw),
    nom: String(raw.nom ?? ''),
    regleur: n(raw.regleur),
    // `archivé` arrives as `archivé` (Windows) or truncated `archiv` (Linux).
    archive: n(rawGet(raw, /^archiv/i) ?? 0),
    IDrole_employe: n(raw.IDrole_employe),
  }
}

async function selectBonnetiers(): Promise<BonnetierRow[]> {
  // No WHERE on the accented `archivé` column — filter in JS on both platforms.
  const sql = 'SELECT * FROM bonnetier'
  if (IS_WINDOWS) {
    const rows = await query<Record<string, unknown>>(sql)
    const fixed = await fixEncoding(rows, 'bonnetier', 'IDbonnetier', ['prénom', 'nom'])
    return fixed.map(normalizeBonnetierRow)
  }
  const rows = await queryB64Text<Record<string, unknown>>(sql)
  return rows.map(normalizeBonnetierRow)
}

// GET /api/planning-atelier/bonnetiers — active grid rows (archivé=0, regleur=0).
// ?all=1 additionally returns active regleurs (for future screens).
planningAtelierRouter.get('/bonnetiers', async (req: Request, res: Response) => {
  try {
    const all = req.query.all === '1'
    const rows = (await selectBonnetiers())
      .filter((b) => b.archive === 0 && (all || b.regleur === 0))
      .sort((a, b) => a.prenom.localeCompare(b.prenom, 'fr'))
      .map(({ IDbonnetier, prenom, nom, regleur }) => ({ IDbonnetier, prenom, nom, regleur }))
    res.json(rows)
  } catch (err) {
    console.error('Error fetching bonnetiers:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Planning entries ─────────────────────────────────────

// GET /api/planning-atelier/entries?from=YYYY-MM-DD&to=YYYY-MM-DD
planningAtelierRouter.get('/entries', async (req: Request, res: Response) => {
  try {
    const from = String(req.query.from ?? '')
    const to = String(req.query.to ?? '')
    if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
      res.status(400).json({ error: 'from/to must be YYYY-MM-DD' })
      return
    }
    res.json(await selectEntries(from, to))
  } catch (err) {
    console.error('Error fetching planning entries:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const entriesBody = z.object({
  IDbonnetier: z.number().int().positive(),
  entries: z
    .array(
      z.object({
        date: z.string().regex(DATE_RE),
        debut: z.string().regex(TIME_RE),
        fin: z.string().regex(TIME_RE),
      }),
    )
    .min(1)
    .max(31),
})

// POST /api/planning-atelier/entries — create (or replace) one entry per given day.
planningAtelierRouter.post('/entries', async (req: Request, res: Response) => {
  try {
    const parsed = entriesBody.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
      return
    }
    const { IDbonnetier, entries } = parsed.data
    for (const e of entries) {
      await insertEntry(IDbonnetier, e.date, e.debut, e.fin)
    }
    const dates = entries.map((e) => e.date).sort()
    res.status(201).json(await selectEntries(dates[0], dates[dates.length - 1], IDbonnetier))
  } catch (err) {
    console.error('Error creating planning entries:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// DELETE /api/planning-atelier/entries/:id — remove one shift cell.
planningAtelierRouter.delete('/entries/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) {
      res.status(400).json({ error: 'Invalid ID' })
      return
    }
    await query(`DELETE FROM planning_bonnetier WHERE IDplanning_bonnetier = ${id}`)
    res.status(204).end()
  } catch (err) {
    console.error('Error deleting planning entry:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const clearBody = z.object({
  IDbonnetier: z.number().int().positive(),
  from: z.string().regex(DATE_RE),
  to: z.string().regex(DATE_RE),
})

// POST /api/planning-atelier/entries/clear — clear a bonnetier's week (legacy row X).
planningAtelierRouter.post('/entries/clear', async (req: Request, res: Response) => {
  try {
    const parsed = clearBody.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
      return
    }
    const { IDbonnetier, from, to } = parsed.data
    await query(
      `DELETE FROM planning_bonnetier
       WHERE IDbonnetier = ${IDbonnetier}
         AND date_debut >= ${dtLiteral(from, '00:00')}
         AND date_debut < ${dtLiteral(addDays(to, 1), '00:00')}`,
    )
    res.status(204).end()
  } catch (err) {
    console.error('Error clearing planning week:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const repeatBody = z.object({
  IDbonnetier: z.number().int().positive(),
  weekStart: z.string().regex(DATE_RE), // source week start (the visible week)
})

// POST /api/planning-atelier/entries/repeat — duplicate the visible week's
// schedule of one bonnetier onto the following week (legacy green repeat icon).
// Existing target-week entries of that bonnetier are replaced.
planningAtelierRouter.post('/entries/repeat', async (req: Request, res: Response) => {
  try {
    const parsed = repeatBody.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
      return
    }
    const { IDbonnetier, weekStart } = parsed.data
    const source = await selectEntries(weekStart, addDays(weekStart, 6), IDbonnetier)
    if (source.length === 0) {
      res.status(400).json({ error: 'empty_source_week' })
      return
    }
    for (const e of source) {
      await insertEntry(IDbonnetier, addDays(e.date, 7), e.debut, e.fin)
    }
    res.status(201).json({ copied: source.length })
  } catch (err) {
    console.error('Error repeating planning week:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Weekly planning PDF (landscape, MalterreDocument frame) ──

const DAY_NAMES_FR = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi']
const MONTH_NAMES_FR = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
]

/** ISO week number of the ISO week containing `dateIso`. */
function isoWeekNumber(dateIso: string): number {
  const d = new Date(`${dateIso}T00:00:00Z`)
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - day) // Thursday of this ISO week
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1))
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
}

function frLongDate(dateIso: string): string {
  const d = new Date(`${dateIso}T00:00:00Z`)
  return `${d.getUTCDate()} ${MONTH_NAMES_FR[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}

async function buildPlanningPdfData(
  from: string,
  comment: string,
  excludeIds: Set<number>,
): Promise<PlanningAtelierPdfData> {
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i))
  const to = days[6]
  const [allBonnetiers, entries] = await Promise.all([selectBonnetiers(), selectEntries(from, to)])
  const bonnetiers = allBonnetiers
    .filter((b) => b.archive === 0 && b.regleur === 0 && !excludeIds.has(b.IDbonnetier))
    .sort((a, b) => a.prenom.localeCompare(b.prenom, 'fr'))

  const byCell = new Map<string, { debut: string; fin: string }>()
  for (const e of entries) byCell.set(`${e.IDbonnetier}|${e.date}`, { debut: e.debut, fin: e.fin })
  // The arrêts de travail recorded in RH, as on the screen (dates only).
  const { arrets } = await arretsDeLaSemaine(
    from,
    bonnetiers.map((b) => ({ id: b.IDbonnetier, prenom: b.prenom, nom: b.nom })),
  )

  // The grid week starts on Sunday (legacy convention); its ISO week is the
  // one containing the following Monday.
  const semaine = isoWeekNumber(addDays(from, 1))
  const today = new Date()
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`

  return {
    semaineLabel: `Semaine ${semaine}`,
    periodeLabel: `Planning du ${frLongDate(from)} au ${frLongDate(to)}`,
    printedDate: frLongDate(todayIso),
    dayLabels: days.map((d) => `${DAY_NAMES_FR[new Date(`${d}T00:00:00Z`).getUTCDay()]} ${parseInt(d.slice(8, 10), 10)}`),
    rows: bonnetiers.map((b) => ({
      nom: `${b.prenom} ${b.nom}`.trim(),
      cells: days.map((d) => byCell.get(`${b.IDbonnetier}|${d}`) ?? null),
      arrets: days.map((d) => arrets.some((a) => a.IDbonnetier === b.IDbonnetier && a.du <= d && d <= a.au)),
    })),
    comment,
  }
}

// GET /api/planning-atelier/pdf?from=YYYY-MM-DD&comment=...&exclude=1,2,3
// `from` is the visible week's Sunday; `comment` is the print-time free text;
// `exclude` lists bonnetier ids hidden on screen, left off the document too.
planningAtelierRouter.get('/pdf', async (req: Request, res: Response) => {
  try {
    const from = String(req.query.from ?? '')
    if (!DATE_RE.test(from)) {
      res.status(400).json({ error: 'from must be YYYY-MM-DD' })
      return
    }
    const comment = String(req.query.comment ?? '').slice(0, 500)
    const excludeIds = new Set(
      String(req.query.exclude ?? '')
        .split(',')
        .map((s) => parseInt(s, 10))
        .filter((n) => Number.isInteger(n) && n > 0),
    )

    const data = await buildPlanningPdfData(from, comment, excludeIds)
    const buffer = await renderToBuffer(
      React.createElement(PlanningAtelierPdf, { data }) as unknown as React.ReactElement<
        import('@react-pdf/renderer').DocumentProps
      >,
    )

    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader(
      'Content-Disposition',
      `inline; filename="planning-atelier-${data.semaineLabel.toLowerCase().replace(' ', '-')}.pdf"`,
    )
    // Strip helmet's restrictive headers so the web app (different origin/port
    // in dev) can embed the PDF in an <iframe>. See mps_designer §21.
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.send(buffer)
  } catch (err) {
    console.error('Error rendering planning-atelier PDF:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Desiderata ───────────────────────────────────────────

// GET /api/planning-atelier/desiderata?statut=encours|termine
// "En cours" = today or future, "Terminé" = past (legacy radio filter).
planningAtelierRouter.get('/desiderata', async (req: Request, res: Response) => {
  try {
    const statut = req.query.statut === 'termine' ? 'termine' : 'encours'
    const today = new Date().toISOString().slice(0, 10)
    const out = (await selectDesiderata())
      // A desiderata is under way until its last day, not only its first.
      .filter((d) => (statut === 'encours' ? dernierJourDesiderata(d) >= today : dernierJourDesiderata(d) < today))
      .sort((a, b) => (statut === 'encours' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)))
    res.json(out)
  } catch (err) {
    console.error('Error fetching desiderata:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** 'YYYY-MM-DDTHH:MM', Paris time. */
const DATE_HEURE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/
// A desiderata states the absence from a date and hour to a date and hour
// (Vincent 2026-12-08): both required, the end after the start. `date` is
// written as the start's day for the readers that only know the day.
const desiderataBody = z.object({
  debut: z.string().regex(DATE_HEURE_RE),
  fin: z.string().regex(DATE_HEURE_RE),
  IDbonnetier: z.number().int().positive(),
  description: z.string().min(1).max(500),
}).refine((d) => d.fin > d.debut, { message: 'La fin doit venir après le début', path: ['fin'] })

// POST /api/planning-atelier/desiderata — positional INSERT (self-assigned PK)
// so the reserved-word `date` column is never named.
// Physical column order: IDdesiderata, date, description, IDbonnetier, justifie, declare.
planningAtelierRouter.post('/desiderata', async (req: Request, res: Response) => {
  try {
    const parsed = desiderataBody.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
      return
    }
    const d = parsed.data
    const maxRows = await query<{ m: unknown }>('SELECT MAX(IDdesiderata) AS m FROM desiderata')
    const newId = n(maxRows[0]?.m) + 1
    await query(
      `INSERT INTO desiderata VALUES (${newId}, '${ymd(d.debut.slice(0, 10))}', ${sqlText(d.description)}, ${d.IDbonnetier}, 0, 0)`,
    )
    await mpsPg()`UPDATE desiderata SET debut = ${d.debut.replace('T', ' ')}::text::timestamp, fin = ${d.fin.replace('T', ' ')}::text::timestamp WHERE iddesiderata = ${newId}`
    const created = await query<Record<string, unknown>>(`SELECT * FROM desiderata WHERE IDdesiderata = ${newId}`)
    const fixed = await fixEncoding(created, 'desiderata', 'IDdesiderata', ['description'])
    const periode = (await periodesDesiderata([newId])).get(newId)
    res.status(201).json(fixed.length > 0 ? { ...normalizeDesiderata(fixed[0]), ...periode } : null)
  } catch (err) {
    console.error('Error creating desiderata:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const desiderataFlags = z.object({
  justifie: z.union([z.literal(0), z.literal(1)]).optional(),
  declare: z.union([z.literal(0), z.literal(1)]).optional(),
})

// PUT /api/planning-atelier/desiderata/:id — toggle the déclaré / justifié flags.
planningAtelierRouter.put('/desiderata/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) {
      res.status(400).json({ error: 'Invalid ID' })
      return
    }
    const parsed = desiderataFlags.safeParse(req.body)
    if (!parsed.success || (parsed.data.justifie === undefined && parsed.data.declare === undefined)) {
      res.status(400).json({ error: 'Validation failed' })
      return
    }
    const sets: string[] = []
    if (parsed.data.justifie !== undefined) sets.push(`justifie = ${parsed.data.justifie}`)
    if (parsed.data.declare !== undefined) sets.push(`declare = ${parsed.data.declare}`)
    await query(`UPDATE desiderata SET ${sets.join(', ')} WHERE IDdesiderata = ${id}`)
    const rows = await query<Record<string, unknown>>(`SELECT * FROM desiderata WHERE IDdesiderata = ${id}`)
    if (rows.length === 0) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    const fixed = await fixEncoding(rows, 'desiderata', 'IDdesiderata', ['description'])
    res.json({ ...normalizeDesiderata(fixed[0]), ...(await periodesDesiderata([id])).get(id) })
  } catch (err) {
    console.error('Error updating desiderata:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// DELETE /api/planning-atelier/desiderata/:id
planningAtelierRouter.delete('/desiderata/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) {
      res.status(400).json({ error: 'Invalid ID' })
      return
    }
    await query(`DELETE FROM desiderata WHERE IDdesiderata = ${id}`)
    res.status(204).end()
  } catch (err) {
    console.error('Error deleting desiderata:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Tricobot « Faire le planning » (LIVA #1296) ──────────
//
// The agent « Planning atelier » (lib/agents/planning-atelier/agent.ts) is
// started from this screen only. Guarded by the Atelier menu: whoever opens the
// planning may ask Tricobot for a week and validate it.
//
//   GET  /tricobot?semaine=YYYY-MM-DD   the week's Tricobot run (if any), its gaps so far,
//                                       the agent's mode, the last instructions and the
//                                       week's arrêts de travail read from RH
//   POST /tricobot                      { semaine, instructions, ajuster? } — plan an empty
//                                       week, or adjust a planned one from tomorrow on (LIVA #1444)
//   POST /tricobot/:runId/valider       { commentaire } — close the run (Isa's retour)
//   POST /tricobot/:runId/accepter      { modifier? } — write an adjustment proposal (LIVA #1444)
//   POST /tricobot/:runId/refuser       { pourquoi } — drop it, nothing written
//   POST /tricobot/:runId/redemander    { pourquoi } — ask Tricobot for another proposal

async function accesAtelier(req: Request, res: Response): Promise<number | null> {
  if (req.userId === undefined) {
    res.status(401).json({ error: 'not authenticated' })
    return null
  }
  if (!(await trmUserHasMenu(req.userId, isEffectiveAdmin(req), '/atelier'))) {
    res.status(403).json({ error: 'permission denied: menu Atelier' })
    return null
  }
  return req.userId
}

function refus(res: Response, label: string, err: unknown): void {
  if (err instanceof PlanningRefus) {
    res.status(err.status).json({ error: err.code, message: err.message })
    return
  }
  if (err instanceof SondageEnCoursError) {
    res.status(409).json({ error: 'en_cours', message: 'Tricobot prépare déjà un planning : attendez qu’il ait fini.' })
    return
  }
  console.error(`Error in /planning-atelier/tricobot ${label}:`, err)
  res.status(500).json({ error: 'Internal server error' })
}

function vueRun(run: AgentRun, ecarts: string[]) {
  const r = resultatPlanning(run)
  return {
    id: run.id,
    createdAt: run.createdAt,
    lancePar: run.lancePar?.nom ?? null,
    instructions: r.instructions,
    explication: r.explication,
    attention: r.attention,
    nbCreneaux: r.creneaux.length,
    /** Tricobot's teams, computed from what he wrote (never his prose). */
    equipes: equipesDeLaSemaine(r.creneaux, r.bonnetiers).map((g) => ({ equipe: g.equipe, prenoms: g.membres.map((m) => m.prenom) })),
    evaluation: run.evaluation
      ? { note: run.evaluation.note, commentaire: run.evaluation.commentaire, par: run.evaluation.par.nom, le: run.evaluation.le }
      : null,
    ecarts,
    arrets: r.arrets ?? [],
    /** « Ajuster le planning »: what this run changed, from which day. */
    ajustement: r.ajustement ? { premier: r.ajustement.premier, changements: r.ajustement.changements } : null,
  }
}

/** A proposal waiting for Isa: the run's view plus, per changed cell from its
 *  first day on, the créneau before and after (the grid draws them). */
function vueProposition(run: AgentRun) {
  const r = resultatPlanning(run)
  const premier = r.ajustement?.premier ?? r.semaine
  const cle = (c: { IDbonnetier: number; date: string }) => `${c.IDbonnetier}|${c.date}`
  const avant = new Map((r.proposition?.avant ?? []).map((c) => [cle(c), c]))
  const apres = new Map(r.creneaux.filter((c) => c.date >= premier).map((c) => [cle(c), c]))
  const cellules = [...new Set([...avant.keys(), ...apres.keys()])]
    .map((k) => {
      const a = avant.get(k)
      const b = apres.get(k)
      if (a && b && a.debut === b.debut && a.fin === b.fin) return null
      const [id, date] = k.split('|')
      return {
        IDbonnetier: Number(id),
        date,
        avant: a ? { debut: a.debut, fin: a.fin } : null,
        apres: b ? { debut: b.debut, fin: b.fin } : null,
      }
    })
    .filter((c) => c !== null)
  return { ...vueRun(run, []), cellules }
}

planningAtelierRouter.get('/tricobot', async (req: Request, res: Response) => {
  if ((await accesAtelier(req, res)) === null) return
  try {
    const semaine = String(req.query.semaine ?? '')
    if (!estDimanche(semaine)) {
      res.status(400).json({ error: 'semaine must be a Sunday (YYYY-MM-DD)' })
      return
    }
    const [state, run, instructions, bonnetiers] = await Promise.all([
      lireEtat(PLANNING_ATELIER_SLUG, PLANNING_ATELIER_VERSION_INITIALE),
      runDeLaSemaine(semaine),
      derniereInstruction(),
      lignesDeLaGrille(),
    ])
    const rh = await arretsDeLaSemaine(semaine, bonnetiers)
    const [proposition, conflits] = await Promise.all([propositionEnAttente(semaine), conflitsDeLaSemaine(semaine, bonnetiers, rh.arrets)])
    res.json({
      mode: state.mode,
      derniereInstruction: instructions,
      arrets: arretsVus(rh.arrets, bonnetiers),
      /** An adjustment waiting for Isa's answer (nothing written yet). */
      proposition: proposition ? vueProposition(proposition) : null,
      /** What makes the planned week wrong now (code only): red, to adjust. */
      conflits,
      run: run ? vueRun(run, await ecartsDuRun(run)) : null,
    })
  } catch (err) {
    refus(res, 'GET', err)
  }
})

const tricobotBody = z.object({
  semaine: z.string().refine(estDimanche),
  instructions: z.string().max(2000),
  ajuster: z.boolean().optional(),
})

planningAtelierRouter.post('/tricobot', async (req: Request, res: Response) => {
  const uid = await accesAtelier(req, res)
  if (uid === null) return
  const parsed = tricobotBody.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
    return
  }
  try {
    const run = await preparerSemaine({ dimanche: parsed.data.semaine, instructions: parsed.data.instructions, ajuster: parsed.data.ajuster, par: await auteur(uid) })
    res.status(201).json(parsed.data.ajuster ? vueProposition(run) : vueRun(run, []))
  } catch (err) {
    refus(res, 'POST', err)
  }
})

const validerBody = z.object({ commentaire: z.string().max(2000).default('') })

planningAtelierRouter.post('/tricobot/:runId/valider', async (req: Request, res: Response) => {
  const uid = await accesAtelier(req, res)
  if (uid === null) return
  const parsed = validerBody.safeParse(req.body ?? {})
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
    return
  }
  try {
    const { run, ecarts } = await validerSemaine(String(req.params.runId), parsed.data.commentaire, await auteur(uid))
    res.json(vueRun(run, ecarts))
  } catch (err) {
    refus(res, 'valider', err)
  }
})

const accepterBody = z.object({ modifier: z.boolean().default(false) })

planningAtelierRouter.post('/tricobot/:runId/accepter', async (req: Request, res: Response) => {
  const uid = await accesAtelier(req, res)
  if (uid === null) return
  const parsed = accepterBody.safeParse(req.body ?? {})
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
    return
  }
  try {
    const run = await accepterProposition(String(req.params.runId), parsed.data.modifier, await auteur(uid))
    res.json(vueRun(run, await ecartsDuRun(run)))
  } catch (err) {
    refus(res, 'accepter', err)
  }
})

const pourquoiBody = z.object({ pourquoi: z.string().max(2000) })

for (const reponse of ['refuser', 'redemander'] as const) {
  planningAtelierRouter.post(`/tricobot/:runId/${reponse}`, async (req: Request, res: Response) => {
    const uid = await accesAtelier(req, res)
    if (uid === null) return
    const parsed = pourquoiBody.safeParse(req.body ?? {})
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.issues })
      return
    }
    try {
      const { suite } = await repondreProposition(String(req.params.runId), reponse, parsed.data.pourquoi, await auteur(uid))
      res.json({ suite: suite ? vueProposition(suite) : null })
    } catch (err) {
      refus(res, reponse, err)
    }
  })
}
