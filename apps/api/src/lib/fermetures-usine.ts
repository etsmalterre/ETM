// The factory's own closures (Vincent 2026-12-29): the days the building is
// shut, holidays included (« on est en vacances »). ONE calendar for the
// factory, never one per company: ETS Malterre, Tricotage Malterre and
// Expéditions close together (no shift, no shipment, no order on those weeks
// of 2025 and 2026). Entered in the Console Administration › Usine
// (routes/usine.ts), table `fermeture_usine` (migration 0141).
//
// Who reads them:
//   • the tâche « Vidéosurveillance »: a declared day is closed all day, a
//     planned shift keeps its hours (automates/videosurveillance/regles.ts);
//   • the earliest date of a client line: Malterre's own working days (quality
//     control, reserve, margin: `fermeturesMalterre` of lib/delai-au-plus-tot.ts);
//   • Tricotage Malterre as a knitter: it works inside the factory, so its
//     working days leave them out too (lib/delais-standards.ts `fermetures`).
// Weekends and French public holidays are never entered: lib/jours-ouvres.ts
// already leaves them out.
//
// Dates are YYYYMMDD strings, as everywhere in the délais (lib/jours-ouvres.ts).

import { mpsPg } from './mps-pg.js'
import type { Periode } from './jours-ouvres.js'

/** The sous-traitant that works inside the factory: Tricotage Malterre. */
export const SST_DANS_L_USINE = 1

export interface FermetureUsine { id: number; du: string; au: string; motif: string | null; saisiPar: string | null }

const ymd = (d: Date | string) => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10)).replace(/-/g, '')
const pg = (v: string) => `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`

/** Whether a YYYYMMDD string names a real day. */
export function estJour(v: string): boolean {
  if (!/^\d{8}$/.test(v)) return false
  const d = new Date(Date.UTC(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8)))
  return d.toISOString().slice(0, 10).replace(/-/g, '') === v
}

/** A closure never runs over a year: a longer one is a typing mistake. */
export const DUREE_MAX_JOURS = 366

/** Why a closure is refused, as a French sentence, or null. `autres`: the
 *  closures already entered (without the one being changed). Pure. */
export function refusFermeture(f: { du: string; au: string }, autres: readonly Periode[]): string | null {
  if (!estJour(f.du) || !estJour(f.au)) return 'Date invalide.'
  if (f.au < f.du) return 'La fin de la fermeture précède son début.'
  const jours = (Date.UTC(+f.au.slice(0, 4), +f.au.slice(4, 6) - 1, +f.au.slice(6, 8)) - Date.UTC(+f.du.slice(0, 4), +f.du.slice(4, 6) - 1, +f.du.slice(6, 8))) / 86_400_000 + 1
  if (jours > DUREE_MAX_JOURS) return 'Une fermeture ne dépasse pas un an.'
  const fr = (v: string) => `${v.slice(6, 8)}/${v.slice(4, 6)}/${v.slice(0, 4)}`
  const c = autres.find((a) => f.du <= a.au && f.au >= a.du)
  return c ? `Ces dates chevauchent la fermeture du ${fr(c.du)} au ${fr(c.au)}.` : null
}

/** Whether a day (YYYYMMDD) falls in one of the closures. Pure. */
export const estFerme = (jour: string, fermetures: readonly Periode[]): boolean =>
  fermetures.some((f) => jour >= f.du && jour <= f.au)

/** Every closure, oldest first. */
export async function fermeturesUsine(): Promise<FermetureUsine[]> {
  const rows = await mpsPg()<{ id: number; du: Date; au: Date; motif: string | null; saisi_par: string | null }[]>`
    SELECT id, du, au, motif, saisi_par FROM fermeture_usine ORDER BY du, id`
  return rows.map((r) => ({ id: Number(r.id), du: ymd(r.du), au: ymd(r.au), motif: r.motif, saisiPar: r.saisi_par }))
}

/** The closures as periods, for the working-day functions (lib/jours-ouvres.ts).
 *  All of them: a computation may count over past days. */
export async function periodesUsine(): Promise<Periode[]> {
  return (await fermeturesUsine()).map(({ du, au }) => ({ du, au }))
}

export async function ajouterFermetureUsine(f: { du: string; au: string; motif: string | null }, par: string | null): Promise<number> {
  const [r] = await mpsPg()<{ id: number }[]>`
    INSERT INTO fermeture_usine (du, au, motif, saisi_par) VALUES (${pg(f.du)}::date, ${pg(f.au)}::date, ${f.motif}, ${par}) RETURNING id`
  return Number(r.id)
}

export async function modifierFermetureUsine(id: number, f: { du: string; au: string; motif: string | null }, par: string | null): Promise<boolean> {
  const r = await mpsPg()`
    UPDATE fermeture_usine SET du = ${pg(f.du)}::date, au = ${pg(f.au)}::date, motif = ${f.motif}, saisi_par = ${par}, saisi_le = now() WHERE id = ${id}`
  return r.count > 0
}

export async function supprimerFermetureUsine(id: number): Promise<boolean> {
  const r = await mpsPg()`DELETE FROM fermeture_usine WHERE id = ${id}`
  return r.count > 0
}
