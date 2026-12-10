// Malterre's coloris control of a dyed lot (LIVA #1332, decision Vincent 2026-11-02;
// reference = the bib since 2026-12-10).
//
// At the controls, Laetitia cuts a round of the tirelle and compares it with the
// BIB of the reference + coloris: the small square the dyer's lab dyed for the
// étude coloris, sent to the client and validated by them (Perrine / Vincent,
// 2026-12-10: the bib is the production reference — no lot ever is). ETM keeps
// the verdict: « conforme » or « écart » (suivilot.coloris_tirelle, migration
// 0052) — the why goes in the lot's observations, like every other
// out-of-tolerance measure: the lot then passes with a word to the dyer, or
// goes back in reprise.
//
//   • Asked on EVERY lot of a DYED fini (ref_fini.avec_teinture 1 / 2, whites
//     included — they are dyed white), the first one too; never on a wash-only
//     fini.
//   • ETM names the bib when it knows it: the étude coloris of that coloris
//     whose soumission the client accepted (etude_col + soum_col.accepte = 1).
//     An older coloris, or one copied from another reference (#1359), has none
//     in ETM: the bib is the binder's.
//   • Part of the Contrôle Malterre (lib/controles-lot.ts): while asked and not
//     given, « Valider le lot » waits — a reference switched « sans contrôle
//     Malterre » never asks it.

import { mpsPg } from './mps-pg.js'

export type VerdictColoris = 'conforme' | 'ecart'

export function lireVerdictColoris(v: unknown): VerdictColoris | null {
  return v === 'conforme' || v === 'ecart' ? v : null
}

/** The coloris is compared on a dyed fini only. */
export function colorisDemande(avecTeinture: number): boolean {
  return Number(avecTeinture) > 0
}

/** The client-validated bib of a coloris, as ETM knows it. */
export interface Bib {
  /** The étude coloris it came from (Finis › Études coloris). */
  idetude_col: number
  /** The day the client accepted it (YYYY-MM-DD). */
  acceptee_le: string | null
}

/** The bib of each ref_fini_colori: its étude's accepted soumission, the
 *  latest when several (a coloris re-studied). A cancelled étude never counts. */
export async function bibs(coloris: number[]): Promise<Map<number, Bib>> {
  const out = new Map<number, Bib>()
  const ids = [...new Set(coloris.filter((c) => c > 0))]
  if (ids.length === 0) return out
  // soum_col.date_reponse is legacy text (YYYYMMDD); date_soum a date.
  const rows = await mpsPg()<{ coloris: string; idetude_col: string; reponse: string | null; soum: string | null }[]>`
    SELECT DISTINCT ON (e.idref_fini_colori)
           e.idref_fini_colori AS coloris, e.idetude_col,
           s.date_reponse::text AS reponse, to_char(s.date_soum, 'YYYY-MM-DD') AS soum
    FROM etude_col e
    JOIN soum_col s ON s.idetude_col = e.idetude_col AND s.accepte = 1
    WHERE e.idref_fini_colori = ANY(${ids}) AND e.statut_col <> 4
    ORDER BY e.idref_fini_colori, s.idsoum_col DESC`
  for (const r of rows) {
    const rep = /^(\d{4})(\d{2})(\d{2})$/.exec((r.reponse ?? '').trim())
    out.set(Number(r.coloris), { idetude_col: Number(r.idetude_col), acceptee_le: rep ? `${rep[1]}-${rep[2]}-${rep[3]}` : r.soum })
  }
  return out
}

/** Whether a lot owes the coloris control: every lot of a dyed fini. */
export function colorisAControler(avecTeinture: number): boolean {
  return colorisDemande(avecTeinture)
}

export interface LotColoris {
  idsuivilot: number
  lot: string
  date: string | null
  verdict: VerdictColoris | null
}

/** The last lots of a reference + coloris, newest first, with their verdict —
 *  the binder, as ETM sees it. */
export async function historiqueColoris(ref: number, coloris: number, limite = 8): Promise<LotColoris[]> {
  if (!(ref > 0 && coloris > 0)) return []
  const rows = await mpsPg()<{ idsuivilot: string; lot: string | null; date: string | null; verdict: string | null }[]>`
    SELECT idsuivilot, trim(lot::text) AS lot, to_char(date, 'YYYY-MM-DD') AS date, coloris_tirelle AS verdict
    FROM suivilot WHERE idref_fini = ${ref} AND idref_fini_colori = ${coloris}
    ORDER BY date DESC NULLS LAST, idsuivilot DESC
    LIMIT ${limite}`
  return rows.map((r) => ({ idsuivilot: Number(r.idsuivilot), lot: r.lot ?? '', date: r.date, verdict: lireVerdictColoris(r.verdict) }))
}
