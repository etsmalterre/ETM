// The fencing stock in the yearly inventory (Vincent, 2026-12-22): MFProd
// (its own database, its own API) gives its stock line by line with what each
// one cost (`GET /mps/inventaire`, MFPROD repo services/inventaire); here the
// depreciation of the ERP's pieces is applied and the lines join the others.
//
// What is ETM's stays ETM's: the yarn and the tombé de métier 119 « Escrime »
// are in the ERP's états. MFProd counts a roll from its reception on.
//
// Same secret as MFProd's own reads here (routes/mfprod.ts, MFPROD_TOKEN), and
// MFPROD_API_URL. ⚠️ No answer = no inventory (MfprodInjoignable), never an
// escrime silently at 0 €.

import { depreciationPiece, libelleTranche } from './valorisation-stock.js'
import type { LigneStock, ObjetEscrime, UniteEscrime } from './inventaire.js'

const TIMEOUT_MS = 15_000

/** A line as MFProd gives it. */
export interface LigneMfprod {
  objet: ObjetEscrime
  id: number
  magasin: string
  reference: string
  numero: string
  /** 'YYYY-MM-DD' */
  date: string | null
  quantite: number
  unite: UniteEscrime
  prixUnitaire: number
  /** 2nd choice or worse, or second-hand. */
  declasse: boolean
  /** What is wrong with the price, in one French sentence. */
  alerte: string | null
}

export class MfprodInjoignable extends Error {
  constructor(cause: string) { super(`MFProd: ${cause}`) }
}

/** MFProd's line, depreciated at `date` ('YYYY-MM-DD'). */
export function versLigneStock(l: LigneMfprod, date: string): LigneStock {
  const { tranche, taux } = depreciationPiece(l.declasse, (l.date ?? '').replace(/-/g, ''), date.replace(/-/g, ''))
  const brut = l.quantite * l.prixUnitaire
  return {
    type: 'escrime',
    id: l.id,
    idmagasin: 0,
    magasin: l.magasin,
    reference: l.reference,
    numero: l.numero,
    fournisseur: null,
    date: l.date,
    poids: l.quantite,
    unite: l.unite,
    prixKg: l.prixUnitaire,
    brut,
    tranche,
    trancheLabel: libelleTranche('escrime', tranche),
    taux,
    net: brut * (1 - taux),
    incomplete: l.alerte !== null,
    controle: { escrime: { objet: l.objet, alerte: l.alerte } },
  }
}

/** The fencing stock as it is now, ages counted from `date`. */
export async function lignesEscrime(date: string): Promise<LigneStock[]> {
  const url = process.env.MFPROD_API_URL
  const token = process.env.MFPROD_TOKEN
  if (!url || !token) throw new MfprodInjoignable('MFPROD_API_URL / MFPROD_TOKEN are not set')
  let corps: { lignes?: LigneMfprod[] }
  try {
    const res = await fetch(`${url}/mps/inventaire`, {
      headers: { 'x-mfprod-token': token },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`answered ${res.status}`)
    corps = (await res.json()) as typeof corps
  } catch (err) {
    throw new MfprodInjoignable((err as Error).message)
  }
  if (!Array.isArray(corps.lignes)) throw new MfprodInjoignable('unexpected answer')
  return corps.lignes.map((l) => versLigneStock(l, date))
}
