// The yarns a fencing piste is knitted from, for MFProd's dashboard (Vincent 2026-12-22):
// what is in stock, and what one roll of tombé de métier takes of each.
//
// The fabric is ETM's tombé de métier 119 « Escrime », coloris écru (every piste is knitted écru,
// then printed): 71 % of 730 PES/CU + two feeds of 14,5 % of 280/48/1 PES HT. The recipe, the
// roll's weight and the freinte are read from ETM, never copied: a change on the fiche follows.
// How many pistes a roll gives is MFProd's to know, not ours.
//
// ⚠️ 120 « Escrime » (idref_ecru 541) exists for a next copper yarn (700 PES/Cu/Ni), never knitted
// so far. The day it replaces 119, change the two ids below.

import { filEtmSql } from './fil-gere-etm.js'
import { filPourEcru, freinteTricotage } from './freinte-tricotage.js'
import { mpsPg } from './mps-pg.js'

export const REF_ECRU_PISTE = 189
export const COLORIS_ECRU_PISTE = 1006

export interface LigneRecette { idRefFil: number; idColoriFil: number; reference: string; pourcentage: number }
export interface LotFil { idRefFil: number; idColoriFil: number; stock: number }
export interface CommandeFilOuverte { idRefFil: number; idColoriFil: number; kg: number; recuKg: number; commandeLe: string | null; livraison: string | null }

export interface FilPiste {
  idRefFil: number
  reference: string
  stockKg: number
  /** yarn one roll takes, freinte included */
  besoinRouleauKg: number
  /** what is still to receive on each open order line */
  commandes: { kg: number; commandeLe: string | null; livraison: string | null }[]
}

const round2 = (x: number) => Math.round(x * 100) / 100

/** One entry per yarn of the recipe (a yarn on two feeds counts once, shares added), biggest first. */
export function assemblerFilsPiste(p: {
  recette: readonly LigneRecette[]
  lots: readonly LotFil[]
  commandes: readonly CommandeFilOuverte[]
  poidsRouleauKg: number
  freinte: number
}): FilPiste[] {
  const cle = (x: { idRefFil: number; idColoriFil: number }) => `${x.idRefFil}:${x.idColoriFil}`
  const parFil = new Map<string, LigneRecette>()
  for (const l of p.recette) {
    const deja = parFil.get(cle(l))
    parFil.set(cle(l), deja ? { ...deja, pourcentage: deja.pourcentage + l.pourcentage } : { ...l })
  }
  return [...parFil.entries()]
    .sort(([, a], [, b]) => b.pourcentage - a.pourcentage)
    .map(([k, l]) => ({
      idRefFil: l.idRefFil,
      reference: l.reference,
      stockKg: round2(p.lots.filter((x) => cle(x) === k).reduce((s, x) => s + x.stock, 0)),
      besoinRouleauKg: round2(filPourEcru((p.poidsRouleauKg * l.pourcentage) / 100, p.freinte)),
      // A line received in part stays open: its lots are already in the stock, only the rest is on order.
      commandes: p.commandes
        .filter((x) => cle(x) === k && x.kg > x.recuKg)
        .map(({ kg, recuKg, commandeLe, livraison }) => ({ kg: round2(kg - recuKg), commandeLe, livraison })),
    }))
}

export async function filsPiste(): Promise<{ poidsRouleauKg: number; freinte: number; fils: FilPiste[] }> {
  const sql = mpsPg()
  const [ecru, recette, freinte] = await Promise.all([
    sql<{ poids: number }[]>`SELECT poids::float8 AS poids FROM ref_ecru WHERE idref_ecru = ${REF_ECRU_PISTE}`,
    sql<LigneRecette[]>`
      SELECT c.idref_fil AS "idRefFil", c.idcolori_fil AS "idColoriFil", f.reference, c.pourcentage::float8 AS pourcentage
        FROM composition_ecru c JOIN ref_fil f ON f.idref_fil = c.idref_fil
       WHERE c.idref_ecru = ${REF_ECRU_PISTE} AND c.idcolori_ecru = ${COLORIS_ECRU_PISTE} AND c.pourcentage > 0`,
    freinteTricotage(REF_ECRU_PISTE),
  ])
  const poidsRouleauKg = Number(ecru[0]?.poids) || 0
  // Never an empty answer: MFProd would read it as « no yarn to follow ».
  if (!(poidsRouleauKg > 0) || recette.length === 0) {
    throw new Error(`fils-piste: tombé de métier ${REF_ECRU_PISTE} has no roll weight or no recipe`)
  }
  const refs = [...new Set(recette.map((r) => r.idRefFil))]
  const [lots, commandes] = await Promise.all([
    sql<LotFil[]>`
      SELECT idref_fil AS "idRefFil", idcolori_fil AS "idColoriFil", stock::float8 AS stock
        FROM stock_fil
       WHERE idref_fil = ANY(${refs}) AND stock > 0 AND COALESCE(termine::int, 0) = 0 AND ${sql.unsafe(filEtmSql())}`,
    sql<CommandeFilOuverte[]>`
      SELECT l.idref_fil AS "idRefFil", l.idcolori_fil AS "idColoriFil", l.quantite::float8 AS kg,
             COALESCE((SELECT sum(s.stock_initial) FROM stock_fil s
                        WHERE s.idref_fil_commande = l.idref_fil_commande), 0)::float8 AS "recuKg",
             to_char(c.date_commande, 'YYYY-MM-DD') AS "commandeLe",
             to_char(l.date_livraison, 'YYYY-MM-DD') AS livraison
        FROM ref_fil_commande l JOIN commande_fil c ON c.idcommande_fil = l.idcommande_fil
       WHERE l.idref_fil = ANY(${refs}) AND COALESCE(l.etat, 0) = 0 AND COALESCE(c.etat, 0) = 0
       ORDER BY l.date_livraison`,
  ])
  return {
    poidsRouleauKg,
    freinte: freinte.taux,
    fils: assemblerFilsPiste({ recette, lots, commandes, poidsRouleauKg, freinte: freinte.taux }),
  }
}
