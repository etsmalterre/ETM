// Expe › Sous-traitants (repo expe; Vincent 2026-12-09): what Expe knows of a
// sous-traitant for its transports.
//
// The sous-traitant is ETM's `sous_traitant` row, never changed here (its
// name, phone and visibility are managed in ETM). Expe's settings live in its
// own table `expe_sous_traitant` (migration 0111), one row once a setting is
// given. The first one:
//
//   commande_enlevements  the place orders its own pickups. MATEL books
//                         Cognard itself (its daily mail « RAMASSE DU jj/mm »,
//                         Laetitia in copy) and ships its DPD parcels itself,
//                         from the avis Isabelle mails it out of ETM. Read by
//                         lib/expe-transport.ts: no « Demander l'enlèvement »
//                         turns red, the pickup is recorded as announced.
//
// The list puts first the places goods actually leave from: the avis of the
// last 12 months whose rolls sat there (measured 2026-11-23: MATEL 670,
// factory 133, Bontemps 23, Feat Coop 14, TAD 7).

import type { Sql } from 'postgres'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'
import type { Auteur } from './expe-envoi.js'

export interface FicheSousTraitant {
  id: number
  nom: string
  tel: string
  /** Offered in ETM's choice lists. */
  visible: boolean
  /** Avis of the last 12 months whose rolls left from there. */
  departs_12_mois: number
  /** It orders its own pickups (MATEL). */
  commande_enlevements: boolean
  /** 'YYYY-MM-DD HH:MM:SS' (Europe/Paris) and who, of the last setting; null when none. */
  modifie_le: string | null
  modifie_par: string
}

const txt = (v: unknown): string => (v == null ? '' : String(v).trim())

/** The ids of the sous-traitants that order their own pickups. */
export async function lieuxQuiCommandent(sql: Sql = mpsPg()): Promise<Set<number>> {
  const rows = await sql<{ id: number }[]>`SELECT idsous_traitant AS id FROM expe_sous_traitant WHERE commande_enlevements`
  return new Set(rows.map((r) => Number(r.id)))
}

/** Every visible sous-traitant (and a hidden one that holds a setting), the
 *  places goods leave from first, then by name. */
export async function listerSousTraitants(sql: Sql = mpsPg()): Promise<FicheSousTraitant[]> {
  const [lignes, departs] = await Promise.all([
    sql<{ id: number; nom: string | null; tel: string | null; est_visible: number | null; commande_enlevements: boolean | null; modifie_le: string | null; modifie_par: string | null }[]>`
      SELECT s.idsous_traitant AS id, s.nom::text AS nom, s.tel::text AS tel, s.est_visible,
             x.commande_enlevements,
             to_char(x.modifie_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS modifie_le, x.modifie_par
        FROM sous_traitant s
        LEFT JOIN expe_sous_traitant x ON x.idsous_traitant = s.idsous_traitant
       WHERE s.idsous_traitant > 0 AND (coalesce(s.est_visible, 1) <> 0 OR x.idsous_traitant IS NOT NULL)`,
    sql<{ idmagasin: number; n: number }[]>`
      SELECT r.idmagasin, count(DISTINCT le.idexpedition)::int AS n
        FROM expedition e
        JOIN ligne_expedition le ON le.idexpedition = e.idexpedition
        JOIN (
          SELECT idligne_expedition AS idligne, coalesce(idmagasin, 0) AS idmagasin FROM stock_fini WHERE idligne_expedition > 0
          UNION ALL
          SELECT idligne_expedition_etm, coalesce(idmagasin, 0) FROM stock_ecru WHERE idligne_expedition_etm > 0
        ) r ON r.idligne = le.idligne_expedition
       WHERE e.idsociete = 1 AND e.date >= now() - interval '12 months' AND r.idmagasin > 0
       GROUP BY r.idmagasin`,
  ])
  const n = new Map(departs.map((d) => [Number(d.idmagasin), Number(d.n)]))
  return lignes
    .map((s) => ({
      id: Number(s.id),
      nom: txt(s.nom),
      tel: txt(s.tel),
      visible: s.est_visible == null || Number(s.est_visible) !== 0,
      departs_12_mois: n.get(Number(s.id)) ?? 0,
      commande_enlevements: s.commande_enlevements === true,
      modifie_le: s.modifie_le,
      modifie_par: txt(s.modifie_par),
    }))
    .sort((a, b) => b.departs_12_mois - a.departs_12_mois || a.nom.localeCompare(b.nom, 'fr'))
}

const corpsModif = z.object({ commande_enlevements: z.boolean() })

export interface ModifSousTraitant { commande_enlevements: boolean }

/** The body of PUT /api/expe/sous-traitants/fiches/:id, or null. */
export function lireModifSousTraitant(body: unknown): ModifSousTraitant | null {
  const p = corpsModif.safeParse(body)
  return p.success ? p.data : null
}

export class RefusSousTraitant extends Error {
  constructor(public code: 'introuvable', message: string) { super(message) }
}

/** Write the settings of a sous-traitant (its row is made on the first one). */
export async function modifierSousTraitant(id: number, m: ModifSousTraitant, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  const [existe] = await sql`SELECT 1 FROM sous_traitant WHERE idsous_traitant = ${id}`
  if (!existe) throw new RefusSousTraitant('introuvable', 'Ce sous-traitant n’existe plus. Actualisez la liste.')
  await sql`
    INSERT INTO expe_sous_traitant (idsous_traitant, commande_enlevements, modifie_le, modifie_par_id, modifie_par)
    VALUES (${id}, ${m.commande_enlevements}, now(), ${par.id}, ${par.nom})
    ON CONFLICT (idsous_traitant) DO UPDATE
       SET commande_enlevements = EXCLUDED.commande_enlevements, modifie_le = now(),
           modifie_par_id = EXCLUDED.modifie_par_id, modifie_par = EXCLUDED.modifie_par`
}
