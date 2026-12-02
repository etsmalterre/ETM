// What the knitter said about the écru a fini roll was dyed from (LIVA #1424).
//
// A fini roll is born at the dyer's reception with its own, empty notes: the
// knitter's observation (`stock_ecru.observations`, « Leger trous a 10m ») and the
// visitage defects (`defaut_qualite`, Type_Reference 2) stay on the écru piece.
// Nothing is lost — `stock_fini.IDstock_ecru` (+ `stock_fini_source` for a merged
// roll) still points at it — but no screen showed them once the roll was received.
//
// They are READ through that link, never copied into the fini: `stock_fini.observations`
// is Malterre's note and goes to the client (BL « Points à signaler »), while the
// knitter's note is internal. The roll tooltips show them under « Tricoteur ».

import { query, fixEncoding } from './hfsql-auto.js'
import { loadFiniSources } from './fini-sources.js'
import { fetchDefectsByEcru } from '../routes/stock-ecru.js'

export interface NotesTricoteur {
  /** The knitter's observation(s) on the source écru piece(s), null when none. */
  observations_tricoteur: string | null
  /** The visitage defects of the source écru piece(s), one per line, null when none. */
  defauts_tricoteur: string | null
}

/** One visitage defect as the tooltips read it: the precise description, else the
 *  type with its count (« Trou ×2 ») or its length (« Maille 25 cm »). Pure. */
export function texteDefautEcru(d: { description: string | null; type_defaut: string | null; taille_cm: number | null; nombre?: number | null }): string {
  const desc = (d.description ?? '').trim()
  if (desc) return desc
  const type = (d.type_defaut ?? '').trim()
  const nombre = Number(d.nombre) || 0
  const taille = Number(d.taille_cm) || 0
  return [type, nombre > 1 ? `×${nombre}` : taille > 0 ? `${taille} cm` : ''].filter(Boolean).join(' ')
}

/** A roll's notes from its source piece(s). A merged roll (several pieces) names the
 *  piece before each text, so « 3510/11 : 1 volard » says which part of the roll. Pure. */
export function assemblerNotesTricoteur(
  pieces: ReadonlyArray<{ numero: string | null; observations: string | null; defauts: readonly string[] }>,
): NotesTricoteur {
  const plusieurs = pieces.length > 1
  const prefixe = (numero: string | null) => (plusieurs && (numero ?? '').trim() ? `${(numero ?? '').trim()} : ` : '')
  const obs: string[] = []
  const defauts: string[] = []
  for (const p of pieces) {
    const o = (p.observations ?? '').trim()
    if (o) obs.push(prefixe(p.numero) + o)
    const d = p.defauts.map((x) => x.trim()).filter(Boolean)
    if (d.length > 0) defauts.push(plusieurs ? prefixe(p.numero) + d.join(', ') : d.join('\n'))
  }
  return {
    observations_tricoteur: obs.length > 0 ? obs.join('\n') : null,
    defauts_tricoteur: defauts.length > 0 ? defauts.join('\n') : null,
  }
}

const CHUNK = 200

function uniqueIds(ids: readonly unknown[]): number[] {
  return Array.from(new Set(ids.map((x) => Number(x) || 0).filter((x) => Number.isInteger(x) && x > 0)))
}

function chunks<T>(arr: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

/** The knitter's notes of each fini roll, read from its source écru piece(s). A roll
 *  whose pieces say nothing has no entry. */
export async function notesTricoteurParFini(finiIds: readonly number[]): Promise<Map<number, NotesTricoteur>> {
  const out = new Map<number, NotesTricoteur>()
  const list = uniqueIds(finiIds)
  if (list.length === 0) return out

  const ecruByFini = new Map<number, number[]>()
  for (const part of chunks(list, CHUNK)) {
    const rows = await query<{ IDstock_fini: number; IDstock_ecru: number }>(
      `SELECT IDstock_fini, IDstock_ecru FROM stock_fini WHERE IDstock_fini IN (${part.join(',')})`,
    )
    for (const r of rows) ecruByFini.set(Number(r.IDstock_fini), uniqueIds([r.IDstock_ecru]))
  }
  // A merged roll: every component, the first one included (lib/fini-sources.ts).
  for (const [fini, comps] of await loadFiniSources(list)) {
    ecruByFini.set(fini, uniqueIds([...(ecruByFini.get(fini) ?? []), ...comps]))
  }
  const ecruIds = uniqueIds(Array.from(ecruByFini.values()).flat())
  if (ecruIds.length === 0) return out

  const ecru = new Map<number, { numero: string | null; observations: string | null }>()
  for (const part of chunks(ecruIds, CHUNK)) {
    const rows = await query<{ IDstock_ecru: number; numero: string | null; observations: string | null }>(
      `SELECT IDstock_ecru, numero, observations FROM stock_ecru WHERE IDstock_ecru IN (${part.join(',')})`,
    )
    // Only the rows with a note pay for the accent repair.
    const avecNote = rows.filter((r) => (r.observations ?? '').toString().trim().length > 0)
    const fixed = avecNote.length > 0 ? await fixEncoding(avecNote, 'stock_ecru', 'IDstock_ecru', ['numero', 'observations']) : []
    for (const r of rows) ecru.set(Number(r.IDstock_ecru), { numero: r.numero == null ? null : String(r.numero), observations: null })
    for (const r of fixed as Array<{ IDstock_ecru: number; numero: string | null; observations: string | null }>) {
      ecru.set(Number(r.IDstock_ecru), { numero: r.numero == null ? null : String(r.numero), observations: r.observations ?? null })
    }
  }
  const defauts = await fetchDefectsByEcru(ecruIds)

  for (const [fini, ecrus] of ecruByFini) {
    const notes = assemblerNotesTricoteur(ecrus.map((id) => ({
      numero: ecru.get(id)?.numero ?? null,
      observations: ecru.get(id)?.observations ?? null,
      defauts: (defauts.get(id) ?? []).map(texteDefautEcru),
    })))
    if (notes.observations_tricoteur || notes.defauts_tricoteur) out.set(fini, notes)
  }
  return out
}
