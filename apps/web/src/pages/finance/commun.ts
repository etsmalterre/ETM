// Rapports › Finance — what the list (`../RapportFinance.tsx`) and the page of
// one compte (`./CompteDetail.tsx`) share. SHARED WITH TRM like both of them:
// a `@/` import here must exist in both apps.

import { fmtNum } from '@/lib/format'

export interface FinanceLine {
  IDcompte_compta: number
  numero: number
  libelle: string
  description: string
  /** 1 = charge variable, 0 = charge fixe. */
  variable: number
  montant: number
  montant_precedent: number
  ecart: number
  pourcentage: number
  /** Le montant n'est pas comptabilisé : c'est l'estimation de la variation de
   *  stock, posée tant que l'écriture annuelle n'est pas passée. */
  estime?: boolean
}

export interface FinanceTotaux {
  produits: number
  charges: number
  frais_fixe: number
  frais_variable: number
  provisions: number
  produits_precedent: number
  charges_precedent: number
  frais_fixe_precedent: number
  frais_variable_precedent: number
  provisions_precedent: number
}

export interface FinancePayload {
  annees: number[]
  annee: number | null
  annee_precedente: number | null
  date_arrete: string | null
  date_arrete_precedente: string | null
  totaux: FinanceTotaux | null
  lignes: FinanceLine[]
}

export interface HistoriquePoint {
  annee: number
  montant: number
}

export type Bucket = 'fixe' | 'variable'

export const BUCKETS: { key: Bucket; label: string }[] = [
  { key: 'fixe', label: 'Charges fixes' },
  { key: 'variable', label: 'Charges variables' },
]

/** Money, always with cents, French grouping. */
export function eur(v: number): string {
  return `${fmtNum(v, 2)} €`
}

/** An account with no libellé still has to be identifiable in the list. */
export function libelleOf(l: FinanceLine): string {
  return l.libelle || '(sans libellé)'
}
