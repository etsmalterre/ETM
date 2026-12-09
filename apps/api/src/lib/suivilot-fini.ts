// The Qualité › Suivi lots sheet of each fini roll: the roll's sst line
// (`idref_commande_source`) + its lot, like « Pièces du lot ». Gives the sheet
// id (a link to it, 0 = none) and its laize utile (#1448: Malterre's measure,
// else the dyer's, 0 = not measured).

import { mpsPg } from './mps-pg.js'

export interface SuivilotFini { idsuivilot: number; laizeUtile: number }

export async function suivilotsDesFinis(finiIds: readonly number[]): Promise<Map<number, SuivilotFini>> {
  const out = new Map<number, SuivilotFini>()
  const ids = [...new Set(finiIds.filter((id) => Number.isInteger(id) && id > 0))]
  if (ids.length === 0) return out
  const rows = await mpsPg()<{ id: number; lot: number; laize: number }[]>`
    SELECT DISTINCT ON (f.idstock_fini) f.idstock_fini::int AS id, s.idsuivilot::int AS lot,
           COALESCE(NULLIF(s.laizeutile_tirelle, 0), NULLIF(s.laizeutile_sst, 0), 0)::float8 AS laize
      FROM stock_fini f
      JOIN suivilot s ON s.idligne_commande_sous_traitant = f.idref_commande_source AND trim(s.lot::text) = trim(f.lot::text)
     WHERE f.idstock_fini = ANY(${ids})
     ORDER BY f.idstock_fini, s.idsuivilot DESC`
  for (const r of rows) out.set(Number(r.id), { idsuivilot: Number(r.lot) || 0, laizeUtile: Number(r.laize) || 0 })
  return out
}
