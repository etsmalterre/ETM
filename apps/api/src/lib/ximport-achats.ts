// Comptabilité › Factures reçues › XImport (Vincent 2026-12-22): the purchase
// entry of one invoice, for the file accounting loads into Sage. Same record
// as the sales export (ximport.ts), the other way round:
//   1. supplier account (« 40MATEL »)     TTC, credit, with the due date
//   2. one line per charge account        HT, debit
//   3. one line per deductible VAT account VAT, debit
// An avoir reverses every sens and has no due date. Pure, tests beside.
//
// The VAT accounts are read on the Sage balances of both companies (upload_compta,
// 2026-12-15). NOT read anywhere: the journal's code, « AC » is the usual one of the
// software the format comes from (its sales one is « VT », as ours). To confirm on
// the first import.

import { TVA, round2, type CodeTva, type Saisie } from './factures-recues-regles.js'
import { buildMouvements, type Mouvement, type MouvementLigne } from './ximport.js'

export const JOURNAL_ACHATS = 'AC'

type SocieteFacture = 1 | 2
const DEDUCTIBLE: Partial<Record<CodeTva, string>> = { '20': '445667', '10': '445666', '5.5': '445662', '2.1': '445661' }
/** VAT on a fixed asset (an account of class 2): ETM alone has the account, at 20 %. */
const IMMOBILISATION: Record<SocieteFacture, string | null> = { 1: '445627', 2: null }
/** An intra-EU purchase bills no VAT: the company declares it, due and deductible at once. */
const INTRACOM: Record<SocieteFacture, { deductible: string; due: string }> = {
  1: { deductible: '445660', due: '445750' },
  2: { deductible: '445660', due: '445710' },
}
const TAUX_INTRACOM = 20

export type FactureAExporter = Pick<Saisie,
  'type' | 'numero' | 'date_facture' | 'date_echeance' | 'devise' | 'fournisseur_nom' | 'compte_fournisseur' | 'lignes' | 'total_ht' | 'total_tva' | 'total_ttc'> & { id: number }

const jour = (iso: string | null) => (iso ?? '').replaceAll('-', '')
const cents = (v: number) => Math.round(v * 100)

/** The entry, or why there is none yet, in the screen's words. What is still
 *  to type (`manque`) is checked by the caller. `libelle`: an account's name in Sage. */
export function ecritureAchat(f: FactureAExporter, societe: SocieteFacture, libelle: (compte: string) => string): { mouvement: Mouvement } | { motif: string } {
  if (f.devise !== 'EUR') return { motif: `facture en ${f.devise}, à saisir dans Sage` }
  if (f.lignes.some((l) => l.tva === 'autoliquidation')) return { motif: 'TVA autoliquidée, à saisir dans Sage' }
  const ht = f.total_ht ?? 0
  const tva = f.total_tva ?? 0
  const ttc = f.total_ttc ?? 0
  if (cents(ht) + cents(tva) !== cents(ttc)) return { motif: 'HT + TVA ne font pas le TTC' }

  const charges = new Map<string, number>()
  const bases = new Map<string, { taux: number; base: number }>()
  let intracom = 0
  for (const l of f.lignes) {
    const m = l.montant_ht ?? 0
    charges.set(l.compte, (charges.get(l.compte) ?? 0) + m)
    if (l.tva === 'intracom') intracom += m
    const taux = TVA[l.tva]
    if (!taux) continue
    const immo = l.compte.startsWith('2')
    const compte = immo ? (l.tva === '20' ? IMMOBILISATION[societe] : null) : DEDUCTIBLE[l.tva]
    if (!compte) return { motif: 'TVA sur immobilisation, à saisir dans Sage' }
    bases.set(compte, { taux, base: (bases.get(compte)?.base ?? 0) + m })
  }
  const lignesCharge = [...charges].map(([compte, m]) => ({ compte, montant: round2(m) }))
  if (lignesCharge.reduce((s, x) => s + cents(x.montant), 0) !== cents(ht)) return { motif: 'les lignes ne font pas le total HT' }

  // The printed VAT is the one booked: a few centimes of rounding go on the biggest.
  const lignesTva = [...bases].map(([compte, { taux, base }]) => ({ compte, montant: round2((base * taux) / 100) }))
  const reste = cents(tva) - lignesTva.reduce((s, x) => s + cents(x.montant), 0)
  if (Math.abs(reste) > 5 || (reste !== 0 && lignesTva.length === 0)) return { motif: 'la TVA des lignes ne fait pas le total TVA' }
  if (reste !== 0) {
    const plus = lignesTva.reduce((a, b) => (Math.abs(b.montant) > Math.abs(a.montant) ? b : a))
    plus.montant = round2(plus.montant + reste / 100)
  }

  const avoir = f.type === 'avoir'
  const lignes: MouvementLigne[] = []
  /** `sens` for a facture, a positive amount. A discount alone on its account is negative: the other side. */
  const ligne = (compte: string, montant: number, sens: 'D' | 'C', nom = libelle(compte)) => {
    if (montant === 0) return
    const inverse = avoir !== montant < 0
    lignes.push({ compte, libelle: nom || compte, montant: Math.abs(montant), sens: inverse ? (sens === 'D' ? 'C' : 'D') : sens })
  }
  ligne(f.compte_fournisseur, ttc, 'C', libelle(f.compte_fournisseur) || f.fournisseur_nom)
  for (const c of lignesCharge) ligne(c.compte, c.montant, 'D')
  for (const t of lignesTva) ligne(t.compte, t.montant, 'D')
  const due = round2((intracom * TAUX_INTRACOM) / 100)
  ligne(INTRACOM[societe].deductible, due, 'D')
  ligne(INTRACOM[societe].due, due, 'C')
  if (lignes.length < 2) return { motif: 'montant nul' }

  // The file keeps 12 characters of the piece, the end of a long number being what tells it
  // apart; the label has the whole of it and the supplier. A receipt has none: ours.
  const numero = f.numero || `R${f.id}`
  return {
    mouvement: {
      journal: JOURNAL_ACHATS, date: jour(f.date_facture), dateEcheance: avoir ? '' : jour(f.date_echeance),
      piece: numero.slice(-12), libelle: `${numero} ${f.fournisseur_nom}`, lignes,
    },
  }
}

export const fichierAchats = (mouvements: readonly Mouvement[]) => buildMouvements(mouvements)
