// The launch date of a client line's next step (doctrine des délais §5, decision Vincent 2026-10-28).
//
// Why: a line « à lancer » is red (lib/urgence-commande-client.ts), there is always something to do
// now. The one exception is a decision to wait: the yarn is bought later, the knitting starts after
// another order, the dyer gets the écru on a given week. That decision is a FACT on the line, never
// an absence of reservation: ligne_commande_client.date_lancement. Before it the line is neutral,
// from it red. It only acts on a line « à lancer »: once something is launched, the status moves on
// and the date no longer means anything.
//
// The step that waits (etape_lancement) is where « Planifier » was clicked — the Fil, Tricotage or
// Ennoblissement tab of the line drawer — so no free-text why is asked (Vincent, same day): the red
// reason names the action, « 1 ligne à ennoblir · prévu 16/11 ». Still ONE date per line: planning
// from another tab replaces the date and its step.
//
// The wait ends when the step goes: an order of that step created from the line removes the date
// (leverAuLancement, Vincent same day), journaled as « lancée » so the history tells a launch from a
// date removed by hand — and a deleted order never brings an old date back.
// So does a LATER step (order 3959, 2026-12-14): a line knitted has no yarn left to order, and « Commander
// le fil le 30/11 » came back as its red reason once the pieces were in. And the « fil » step itself goes
// when the line's yarn is all reserved (routes/commandes-client.ts leverFilSiCouvert): yarn is ordered in
// Fils › Commandes, never from the line, so no order « of that step » ever ended it.
//
// The date is typed by hand for now; the doctrine's own computation (jalonnement, plafonds per
// partner) will write the same columns later. Every change is kept in lancement_ligne_client
// (append-only, migrations 0039/0040), the columns hold the latest one for the list's colour.
//
// « Prévoir une urgence » (Vincent 2026-11-23, migration 0085): a date planned too late for the client's
// date is red at once (lib/urgence-commande-client.ts), and its most used gesture — asking the partner
// for an urgency — could not be noted before the partner's order exists. The plan now carries it:
// `urgence_prevue` beside the date = « launch on that day, en urgence ». It is a PLAN, nobody was asked:
// the date to ask is computed from the client's date (lib/delai-au-plus-tot.ts dateSouhaiteeUrgence),
// the line is neutral until the launch date only while that plan holds the client's date, and the
// launch dialog opens with « Commande urgente » on. Only for a launch close enough
// (URGENCE_PREVUE_MAX_J): a delay known weeks ahead is solved by launching earlier, not by pressing
// the partner. The flag goes with the date (removed, launched).
//
// …and WITHOUT a launch date (LIVA #1396, Vincent 2026-11-24): a line « en tricotage » whose dyeing,
// at the dyer's standard, ends after the client's date. There is no launch to hold — the dyeing starts
// when the knitting ends — so the plan is the flag alone: `urgence_prevue = 1`, `etape_lancement =
// 'ennoblissement'`, `date_lancement` NULL. Same rules (date to ask computed, neutral with the siren
// while it holds the client's date, « Commande urgente » on when the dyer's order is created, which
// ends it), the « close enough » being the END OF THE KNITTING at most URGENCE_PREVUE_MAX_J away.

import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'

export const ETAPES_LANCEMENT = ['fil', 'tricotage', 'ennoblissement'] as const
export type EtapeLancement = (typeof ETAPES_LANCEMENT)[number]

/** « Prévoir une urgence » is offered only when the launch is at most this many working days away. */
export const URGENCE_PREVUE_MAX_J = 5

export interface Lancement {
  /** YYYYMMDD */
  date: string
  etape: EtapeLancement | null
  /** the launch is planned « en urgence »: the partner will be asked a date with the order */
  urgencePrevue: boolean
}

export interface ChangementLancement {
  id: number
  /** YYYYMMDD, null = date removed — or, with `urgence_prevue`, an urgency planned without a date */
  date: string | null
  etape: EtapeLancement | null
  saisi_le: Date
  saisi_par: string | null
  /** the date ended because the step was launched from the line (not removed by hand) */
  lancee: boolean
  /** planned « en urgence » */
  urgence_prevue: boolean
}

/** lancement_ligne_client.motif of a row written by leverAuLancement (the 0039 column, else unused). */
const MOTIF_LANCEE = 'lancee'

const YMD = /^\d{8}$/
const etapeDe = (v: unknown): EtapeLancement | null => (ETAPES_LANCEMENT as readonly string[]).includes(String(v)) ? (v as EtapeLancement) : null

/** YYYYMMDD → YYYY-MM-DD for PostgreSQL, null when not a real calendar date. */
export function versDatePg(ymd: string | null | undefined): string | null {
  if (!ymd || !YMD.test(ymd)) return null
  const y = +ymd.slice(0, 4), m = +ymd.slice(4, 6), d = +ymd.slice(6, 8)
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null
  return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`
}

/** The current launch date (and its step) of each line; lines without one are absent. */
export async function datesLancement(ligneIds: readonly number[]): Promise<Map<number, Lancement>> {
  const ids = [...new Set(ligneIds.filter((x) => x > 0))]
  const out = new Map<number, Lancement>()
  if (ids.length === 0) return out
  const rows = await mpsPg().unsafe<{ id: number; d: string; etape: string | null; urgence: number | null }[]>(
    `SELECT idligne_commande_client AS id, to_char(date_lancement, 'YYYYMMDD') AS d, etape_lancement AS etape,
            urgence_prevue AS urgence
       FROM ligne_commande_client
      WHERE idligne_commande_client = ANY($1::bigint[]) AND date_lancement IS NOT NULL`, [ids as any])
  for (const r of rows) out.set(Number(r.id), { date: r.d, etape: etapeDe(r.etape), urgencePrevue: Number(r.urgence) === 1 })
  return out
}

/** The lines whose dyeing is planned « en urgence » without a launch date: it follows a knitting in
 *  progress (LIVA #1396). */
export async function urgencesSansDate(ligneIds: readonly number[]): Promise<Set<number>> {
  const ids = [...new Set(ligneIds.filter((x) => x > 0))]
  if (ids.length === 0) return new Set()
  const rows = await mpsPg().unsafe<{ id: number }[]>(
    `SELECT idligne_commande_client AS id FROM ligne_commande_client
      WHERE idligne_commande_client = ANY($1::bigint[]) AND urgence_prevue = 1 AND date_lancement IS NULL`, [ids as any])
  return new Set(rows.map((r) => Number(r.id)))
}

/** Every change of a line's launch date, newest first. */
export async function historiqueLancement(ligneId: number): Promise<ChangementLancement[]> {
  const rows = await mpsPg()<{ id: number; d: string | null; etape: string | null; saisi_le: Date; saisi_par: string | null; motif: string | null; urgence: number | null }[]>`
    SELECT id, to_char(date_lancement, 'YYYYMMDD') AS d, etape, saisi_le, saisi_par, motif, urgence_prevue AS urgence
      FROM lancement_ligne_client WHERE idligne_commande_client = ${ligneId}
     ORDER BY saisi_le DESC, id DESC`
  return rows.map((r) => ({
    id: Number(r.id), date: r.d, etape: etapeDe(r.etape), saisi_le: r.saisi_le, saisi_par: r.saisi_par,
    lancee: r.motif === MOTIF_LANCEE, urgence_prevue: Number(r.urgence) === 1,
  }))
}

/** Sets (or removes, date null) the launch date, its step and whether it is planned « en urgence »:
 *  the columns and their journal row, together. */
export async function fixerDateLancement(p: { ligneId: number; date: string | null; etape: EtapeLancement | null; urgencePrevue?: boolean; parId: number; par: string | null }): Promise<void> {
  const datePg = p.date === null ? null : versDatePg(p.date)
  if (p.date !== null && !datePg) throw new Error('date de lancement invalide')
  const etape = datePg ? p.etape : null
  const urgence = datePg && p.urgencePrevue ? 1 : 0
  await mpsPg().begin(async (t) => {
    const tx = t as unknown as Sql
    await tx`UPDATE ligne_commande_client SET date_lancement = ${datePg}::date, etape_lancement = ${etape}, urgence_prevue = ${urgence}
              WHERE idligne_commande_client = ${p.ligneId}`
    await tx`
      INSERT INTO lancement_ligne_client (idligne_commande_client, date_lancement, etape, urgence_prevue, saisi_par_id, saisi_par)
      VALUES (${p.ligneId}, ${datePg}::date, ${etape}, ${urgence}, ${p.parId}, ${p.par})`
  })
}

/** Plans (or gives up) the urgency of a dyeing that follows a knitting in progress: the flag without a
 *  launch date, and its journal row. Planning it replaces a launch date the line still carried (one
 *  plan per line); giving it up touches nothing else. */
export async function fixerUrgenceSansDate(p: { ligneId: number; active: boolean; parId: number; par: string | null }): Promise<void> {
  await mpsPg().begin(async (t) => {
    const tx = t as unknown as Sql
    if (p.active) {
      await tx`UPDATE ligne_commande_client SET date_lancement = NULL, etape_lancement = 'ennoblissement', urgence_prevue = 1
                WHERE idligne_commande_client = ${p.ligneId}`
    } else {
      const maj = await tx`UPDATE ligne_commande_client SET etape_lancement = NULL, urgence_prevue = 0
                WHERE idligne_commande_client = ${p.ligneId} AND urgence_prevue = 1 AND date_lancement IS NULL`
      if (maj.count === 0) return
    }
    await tx`
      INSERT INTO lancement_ligne_client (idligne_commande_client, date_lancement, etape, urgence_prevue, saisi_par_id, saisi_par)
      VALUES (${p.ligneId}, NULL, 'ennoblissement', ${p.active ? 1 : 0}, ${p.parId}, ${p.par})`
  })
}

/** Does launching `lancee` end a plan held by `tenue`? Its own step, and every step before it (a line
 *  knitted has no yarn left to order); a later step keeps its date. A date without a step (before 0040) goes. */
export function leveeParLancement(tenue: EtapeLancement | null, lancee: EtapeLancement): boolean {
  return tenue === null || ETAPES_LANCEMENT.indexOf(tenue) <= ETAPES_LANCEMENT.indexOf(lancee)
}

/** An order of `etape` was just created from the line (or, for « fil », its yarn is all reserved): the
 *  wait for that step is over, its date goes (journaled « lancée »), and so does an urgency planned
 *  without a date. A date held by an earlier step goes too, one held by a later step stays
 *  (leveeParLancement). */
export async function leverAuLancement(p: { ligneId: number; etape: EtapeLancement; parId: number; par: string | null }): Promise<void> {
  await mpsPg().begin(async (t) => {
    const tx = t as unknown as Sql
    const [row] = await tx<{ etape: string | null }[]>`
      SELECT etape_lancement AS etape FROM ligne_commande_client
       WHERE idligne_commande_client = ${p.ligneId} AND (date_lancement IS NOT NULL OR urgence_prevue = 1) FOR UPDATE`
    if (!row || !leveeParLancement(etapeDe(row.etape), p.etape)) return
    await tx`UPDATE ligne_commande_client SET date_lancement = NULL, etape_lancement = NULL, urgence_prevue = 0
              WHERE idligne_commande_client = ${p.ligneId}`
    await tx`
      INSERT INTO lancement_ligne_client (idligne_commande_client, date_lancement, etape, motif, saisi_par_id, saisi_par)
      VALUES (${p.ligneId}, NULL, ${p.etape}, ${MOTIF_LANCEE}, ${p.parId}, ${p.par})`
  })
}
