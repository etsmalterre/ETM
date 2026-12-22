// Comptabilité › Factures reçues: the pure rules (tests beside). What an
// invoice holds follows the mandatory mentions of a French B2B invoice
// (entreprendre.service-public.gouv.fr F31808, read 2026-12-22, the four
// mentions of the e-invoicing reform included). Storage: factures-recues.ts.

import { z } from 'zod'
import { isValidSiren, normalizeSiren } from './siren.js'

export const TYPES = ['facture', 'avoir', 'acompte', 'recu'] as const
export const NATURES = ['', 'biens', 'services', 'mixte'] as const
export const MODES_PAIEMENT = ['', 'virement', 'prelevement', 'carte', 'cheque', 'lcr', 'especes', 'autre'] as const

/** VAT of a line: a French rate, or why the supplier billed none. */
export const TVA = {
  '20': 20, '10': 10, '5.5': 5.5, '2.1': 2.1,
  exoneree: 0, autoliquidation: 0, intracom: 0, import: 0, non_applicable: 0,
} as const
export type CodeTva = keyof typeof TVA
const CODES_TVA = Object.keys(TVA) as [CodeTva, ...CodeTva[]]

/** To the centime, half away from zero, without the binary error of 1.005. */
export const round2 = (x: number) => {
  const a = Math.abs(x)
  return Math.sign(x) * (Math.round((a + Number.EPSILON * a) * 100) / 100) || 0
}

const texte = (max: number) => z.string().trim().max(max)
const montant = z.number().finite().min(0).max(999_999_999).transform(round2).nullable()
/** YYYY-MM-DD, a day that exists. */
const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => {
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && v >= '2000-01-01' && v < '2100-01-01'
}).nullable()

export const ligneSchema = z.object({
  designation: texte(500),
  quantite: z.number().finite().min(0).max(99_999_999).nullable(),
  prix_unitaire: z.number().finite().min(-9_999_999).max(9_999_999).nullable(),
  /** Negative for a discount line. */
  montant_ht: z.number().finite().min(-999_999_999).max(999_999_999).transform(round2).nullable(),
  tva: z.enum(CODES_TVA),
  compte: texte(20),
})
export type Ligne = z.infer<typeof ligneSchema>

export const saisieSchema = z.object({
  type: z.enum(TYPES),
  numero: texte(100),
  date_facture: jour,
  date_echeance: jour,
  date_livraison: jour,
  numero_commande: texte(100),
  nature: z.enum(NATURES),
  devise: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  fournisseur_nom: texte(200),
  fournisseur_adresse: texte(500),
  fournisseur_siren: z.string().transform(normalizeSiren).refine(isValidSiren),
  fournisseur_tva: z.string().transform((v) => v.replace(/[\s.]/g, '').toUpperCase()).pipe(z.string().max(20)),
  compte_fournisseur: texte(20),
  lignes: z.array(ligneSchema).max(200),
  total_ht: montant,
  total_tva: montant,
  total_ttc: montant,
  deja_paye: montant,
  mode_paiement: z.enum(MODES_PAIEMENT),
  conditions_paiement: texte(300),
  iban: z.string().transform((v) => v.replace(/\s/g, '').toUpperCase()).pipe(z.string().max(34)),
  tva_debits: z.boolean(),
  notes: texte(5000),
})
export type Saisie = z.infer<typeof saisieSchema>

const CHAMPS: Record<string, string> = {
  numero: 'le numéro', date_facture: 'la date', date_echeance: 'l’échéance', date_livraison: 'la date de livraison',
  devise: 'la devise (3 lettres)', fournisseur_siren: 'le SIREN (9 chiffres)', fournisseur_tva: 'le n° de TVA', iban: 'l’IBAN',
  total_ht: 'le total HT', total_tva: 'la TVA', total_ttc: 'le total TTC', deja_paye: 'le montant déjà payé', lignes: 'une ligne',
}
/** The French sentence of a refused save. */
export const refusSaisie = (err: z.ZodError): string => {
  const cles = [...new Set(err.issues.map((i) => CHAMPS[String(i.path[0])] ?? 'un champ'))]
  return `À corriger : ${cles.join(', ')}.`
}

/** What is still to type before the invoice can go to accounting, in the
 *  screen's words. A receipt has neither number nor due date; an avoir is not
 *  paid at a date. */
export function manque(f: Pick<Saisie, 'type' | 'numero' | 'date_facture' | 'date_echeance' | 'fournisseur_nom' | 'compte_fournisseur' | 'lignes' | 'total_ht' | 'total_tva' | 'total_ttc'>): string[] {
  const out: string[] = []
  if (!f.fournisseur_nom) out.push('fournisseur')
  if (!f.numero && f.type !== 'recu') out.push('numéro')
  if (!f.date_facture) out.push('date')
  if (!f.date_echeance && (f.type === 'facture' || f.type === 'acompte')) out.push('échéance')
  if (f.total_ht === null) out.push('total HT')
  if (f.total_tva === null) out.push('TVA')
  if (f.total_ttc === null) out.push('total TTC')
  // What the Sage file is made of (ximport-achats.ts).
  if (!f.compte_fournisseur) out.push('compte fournisseur')
  if (f.lignes.length === 0) out.push('une ligne')
  else if (f.lignes.some((l) => !l.compte)) out.push('compte de charge')
  return out
}

/** The file's real type, read on its first bytes: never the browser's word. */
export function typeDocument(b: Buffer): string | null {
  if (b.subarray(0, 1024).toString('latin1').includes('%PDF')) return 'application/pdf'
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

export interface Compte { compte: string; libelle: string }

/** The accounts of a Sage balance (`compte \t libellé` pairs, import-sage.ts
 *  `empreinte`): the suppliers (40…) and what an invoice is booked on, the
 *  charges (6…) and the fixed assets (2…, amortissements 28 / 29 aside). */
export function comptesDeBalance(paires: Iterable<string>): { fournisseurs: Compte[]; charges: Compte[] } {
  const fournisseurs: Compte[] = []
  const charges: Compte[] = []
  for (const p of paires) {
    const [compte, libelle = ''] = p.split('\t')
    if (/^40/.test(compte)) fournisseurs.push({ compte, libelle })
    else if (/^6\d{5}$/.test(compte) || /^2[0-7]\d{4}$/.test(compte)) charges.push({ compte, libelle })
  }
  fournisseurs.sort((a, b) => a.libelle.localeCompare(b.libelle, 'fr', { sensitivity: 'base' }))
  charges.sort((a, b) => (a.compte[0] === b.compte[0] ? a.compte.localeCompare(b.compte) : b.compte.localeCompare(a.compte)))
  return { fournisseurs, charges }
}
