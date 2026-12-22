// Agent « Lecture factures » (console › Comptabilité › Factures reçues, Vincent
// 2026-12-22), the pure half: the prompt and strict JSON schema the model
// fills from the OCR text, the normalisation into the shape of the form
// (lib/factures-recues-regles.ts), the supplier's Sage account, and what a
// person corrected. No I/O (tests: lecture.test.ts).
//
// The model only COPIES what is printed. Accounts, totals that do not add up,
// an invoice of the other company: code.

import { MODES_PAIEMENT, NATURES, TVA, TYPES, round2, saisieSchema, type CodeTva, type Compte, type Ligne, type Saisie } from '../../factures-recues-regles.js'
import { isValidSiren, normalizeSiren } from '../../siren.js'
import { dateIso } from '../factures-transport/lecture.js'

export const LECTURE_FACTURES_PROMPT_V1 = `Tu es Tricobot, l'assistant de Malterre. Tu lis une facture, un avoir ou un ticket de caisse reçu par ETS MALTERRE ou TRICOTAGE MALTERRE, de n'importe quel fournisseur, dans n'importe quelle langue, à partir de son texte OCR, et tu en recopies les données pour la comptabilité.

Tu ne calcules rien et tu ne devines rien. Une information absente ou illisible reste vide ("" ou null) : c'est la bonne réponse, une personne la complétera.

Document :
- type : "facture" ; "avoir" (avoir, note de crédit, credit note) ; "acompte" (facture d'acompte) ; "recu" (ticket de caisse, reçu de carte, sans numéro de facture).
- numero : le numéro de la facture, tel qu'imprimé. Jamais un numéro de client, de commande, de contrat ou de bon de livraison.
- date_facture, date_echeance, date_livraison : au format JJ/MM/AAAA. L'échéance seulement si une date est imprimée (date d'échéance, à payer avant le, date de prélèvement). date_livraison : la date de livraison ou de fin de la prestation ; pour une période, son dernier jour.
- numero_commande : la référence de commande du client, "" si absente.
- nature : "biens" si tout ce qui est facturé est une marchandise, "services" si tout est une prestation (abonnement, entretien, transport, location, énergie…), "mixte" si les deux.
- devise : le code à 3 lettres (EUR par défaut).
- client : le nom de l'entreprise à qui la facture est adressée, tel qu'imprimé, "" si absent.

Fournisseur (celui qui émet la facture, jamais Malterre, qui est le client) :
- fournisseur_nom : le nom de l'entreprise, avec sa forme juridique si elle est accolée au nom.
- fournisseur_adresse : l'adresse de son siège, rue puis code postal et ville (et pays s'il n'est pas en France), séparés par des virgules.
- fournisseur_siren : 9 chiffres (les 9 premiers du SIRET), "" pour un fournisseur étranger ou si absent.
- fournisseur_tva : son numéro de TVA intracommunautaire, souvent en pied de page. Jamais celui de Malterre.
- iban : l'IBAN du fournisseur où payer, "" si absent. Jamais celui de Malterre.

lignes : une entrée par ligne facturée, dans l'ordre, sur toutes les pages. Les frais, le port, les éco-participations, les remises et l'escompte déduit ajoutés au pied sont aussi des lignes (négatives pour une remise ou un escompte déduit du total). Ignore les reports, les sous-totaux et les titres.
- Ticket ou reçu dont les articles sont imprimés TTC : ne les recopie pas un par un. Fais une seule ligne par taux de TVA, avec le HT imprimé pour ce taux en montant_ht (null s'il n'est pas imprimé), quantite et prix_unitaire null, et dans designation les articles achetés, séparés par des virgules.
- designation : ce qui est facturé, en une ligne courte, avec la référence de l'article si elle est imprimée.
- quantite, prix_unitaire : tels qu'imprimés (prix unitaire net de remise s'il est imprimé), null si absents.
- montant_ht : le montant HT de la ligne ; négatif pour une remise. Jamais un montant TTC.
- tva : le taux facturé, "20", "10", "5.5" ou "2.1", dès qu'un taux ou un montant de TVA est imprimé, même par un fournisseur étranger. Seulement si aucune TVA n'est facturée, la raison : "intracom" (fournisseur de l'Union européenne, hors France), "import" (hors Union européenne), "autoliquidation" (mention « Autoliquidation » d'un fournisseur français), "non_applicable" (« TVA non applicable, art. 293 B »), "exoneree" (autre exonération) ; "autre" pour un taux qui n'est pas français.

Pied :
- tableau_tva : le tableau de la TVA par taux, recopié tel quel, une entrée par taux (Taux, Base HT, Montant TVA ; Tax rate, Total excl. VAT, Tax). Vide s'il n'est pas imprimé. Recopie-le même si le fournisseur est étranger : ne juge jamais si cette TVA est normale.
- total_ht, total_tva, total_ttc : les totaux du document, null si absents. Quand plusieurs totaux HT sont imprimés, prends la base sur laquelle la TVA est calculée (« Base HT », après remise et escompte), jamais le total avant escompte. Le tableau de la TVA donne aussi le taux des lignes qui n'impriment pas le leur. Une TVA imprimée à 0 est 0, une TVA introuvable est null. Avant de répondre, contrôle que total_ht + total_tva = total_ttc : sinon tu as pris un mauvais montant, relis le pied.
- deja_paye : l'acompte ou le montant déjà réglé, imprimé comme tel, null sinon. Un ticket ou une facture payée par carte en caisse : le montant payé.
- mode_paiement : "virement", "prelevement", "carte", "cheque", "lcr", "especes", "autre", "" si rien n'est dit.
- conditions_paiement : les conditions de règlement en quelques mots (« 30 jours fin de mois »), "" si absentes. Pas les pénalités de retard ni l'escompte.
- tva_debits : true seulement si la mention « TVA acquittée sur les débits » (ou « option pour le paiement de la taxe d'après les débits ») est imprimée.

remarques : seulement ce que la personne doit regarder sur le document parce que tu n'as pas pu le recopier sûrement, une phrase courte chacune, en la tutoyant : un montant ou un numéro illisible, une page qui semble manquer, plusieurs factures dans le même fichier (tu ne lis alors que la première), un document qui n'est pas une facture (relance, devis, relevé, bon de livraison). Jamais de commentaire sur ce qui est normal ou simplement absent, sur un code ou un libellé, ni sur un calcul, un arrondi ou un régime de TVA : les montants sont vérifiés après toi. Vide dans presque tous les cas.

Sur un avoir, recopie les montants en positif.
Nombres : décimaux avec un point (la virgule française convertie, les espaces des milliers retirés), sans unité.
Réponds uniquement avec le JSON.`

const nombre = { type: ['number', 'null'] } as const
const texte = { type: 'string' } as const
const LIGNE = {
  designation: texte, quantite: nombre, prix_unitaire: nombre, montant_ht: nombre,
  tva: { type: 'string', enum: [...Object.keys(TVA), 'autre'] },
} as const
const FACTURE = {
  type: { type: 'string', enum: [...TYPES] },
  numero: texte, date_facture: texte, date_echeance: texte, date_livraison: texte, numero_commande: texte,
  nature: { type: 'string', enum: [...NATURES] },
  devise: texte, client: texte,
  fournisseur_nom: texte, fournisseur_adresse: texte, fournisseur_siren: texte, fournisseur_tva: texte, iban: texte,
  lignes: { type: 'array', items: { type: 'object', additionalProperties: false, properties: LIGNE, required: Object.keys(LIGNE) } },
  tableau_tva: {
    type: 'array',
    items: { type: 'object', additionalProperties: false, properties: { taux: nombre, base: nombre, montant: nombre }, required: ['taux', 'base', 'montant'] },
  },
  total_ht: nombre, total_tva: nombre, total_ttc: nombre, deja_paye: nombre,
  mode_paiement: { type: 'string', enum: [...MODES_PAIEMENT] },
  conditions_paiement: texte,
  tva_debits: { type: 'boolean' },
  remarques: { type: 'array', items: texte },
} as const
export const LECTURE_FACTURES_SCHEMA = { type: 'object', additionalProperties: false, properties: FACTURE, required: Object.keys(FACTURE) } as const

/** What the agent reads: the form, less what only the company knows. */
export type Lue = Omit<Saisie, 'compte_fournisseur' | 'notes' | 'lignes'> & { lignes: Omit<Ligne, 'compte'>[] }
export interface FactureLue { lue: Lue; client: string; remarques: string[] }

// ── Normalisation ────────────────────────────────────────

const txt = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max).trim() : '')
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*-?\d+([.,]\d+)?\s*$/.test(v) ? Number(v.replace(',', '.')) : NaN
  return Number.isFinite(n) && Math.abs(n) < 9_999_999 ? n : null
}
const parmi = <T extends string>(v: unknown, liste: readonly T[], defaut: T): T => (liste.includes(v as T) ? (v as T) : defaut)
/** A real day of the form's range, else null. */
const jour = (v: unknown): string | null => {
  const d = dateIso(txt(v, 20))
  return d && saisieSchema.shape.date_facture.safeParse(d).success ? d : null
}

const VIDE: Lue = {
  type: 'facture', numero: '', date_facture: null, date_echeance: null, date_livraison: null, numero_commande: '', nature: '', devise: 'EUR',
  fournisseur_nom: '', fournisseur_adresse: '', fournisseur_siren: '', fournisseur_tva: '', lignes: [], total_ht: null, total_tva: null,
  total_ttc: null, deja_paye: null, mode_paiement: '', conditions_paiement: '', iban: '', tva_debits: false,
}

/** What the model returned, as the form takes it. Pure; never throws. */
export function normaliser(data: unknown): FactureLue {
  const d = (data ?? {}) as Record<string, unknown>
  const remarques = (Array.isArray(d.remarques) ? d.remarques : []).map((r) => txt(r, 300)).filter(Boolean).slice(0, 10)
  const type = parmi(d.type, TYPES, VIDE.type)
  let tauxInconnu = false
  let lignes = (Array.isArray(d.lignes) ? d.lignes : []).slice(0, 200).map((l) => {
    const r = (l ?? {}) as Record<string, unknown>
    const connue = typeof r.tva === 'string' && r.tva in TVA
    if (!connue) tauxInconnu = true
    const montant = num(r.montant_ht)
    const quantite = num(r.quantite)
    return {
      designation: txt(r.designation, 500), quantite: quantite === null ? null : Math.abs(quantite), prix_unitaire: num(r.prix_unitaire),
      montant_ht: montant === null ? null : round2(montant), tva: connue ? (r.tva as CodeTva) : ('exoneree' as const),
    }
  }).filter((l) => l.designation !== '' || l.montant_ht !== null)
  // An avoir printed in negative: turned over whole, its discounts too.
  if (lignes.reduce((s, l) => s + (l.montant_ht ?? 0), 0) < 0) {
    lignes = lignes.map((l) => ({
      ...l, montant_ht: l.montant_ht === null ? null : round2(-l.montant_ht), prix_unitaire: l.prix_unitaire === null ? null : Math.abs(l.prix_unitaire),
    }))
  }
  if (tauxInconnu) remarques.push('Une ligne a un taux de TVA qui n’est pas français : vérifie la TVA des lignes.')
  const total = (v: unknown) => { const n = num(v); return n === null ? null : round2(Math.abs(n)) }
  const total_ttc = total(d.total_ttc)
  // The printed VAT table is the surest source: it wins when it adds up to the TTC.
  const tableau = (Array.isArray(d.tableau_tva) ? d.tableau_tva : []).map((t) => {
    const r = (t ?? {}) as Record<string, unknown>
    return { taux: num(r.taux), base: total(r.base), montant: total(r.montant) }
  }).filter((t) => t.base !== null && t.montant !== null)
  const base = round2(tableau.reduce((s, t) => s + t.base!, 0))
  const taxe = round2(tableau.reduce((s, t) => s + t.montant!, 0))
  const sur = tableau.length > 0 && total_ttc !== null && Math.abs(base + taxe - total_ttc) < 0.015
  // One rate billed on the whole: the lines given none carry it.
  const facture = sur && tableau.length === 1 && tableau[0].montant! > 0 ? String(tableau[0].taux) : ''
  if (facture in TVA) lignes = lignes.map((l) => (TVA[l.tva] === 0 ? { ...l, tva: facture as CodeTva } : l))
  const siren = normalizeSiren(txt(d.fournisseur_siren, 30)).slice(0, 9)
  const compact = (v: unknown, max: number) => { const t = txt(v, 60).replace(/[\s.]/g, '').toUpperCase(); return t.length <= max ? t : '' }
  const devise = txt(d.devise, 3).toUpperCase()
  return {
    lue: {
      type, numero: txt(d.numero, 100),
      date_facture: jour(d.date_facture), date_echeance: jour(d.date_echeance), date_livraison: jour(d.date_livraison),
      numero_commande: txt(d.numero_commande, 100), nature: parmi(d.nature, NATURES, ''), devise: /^[A-Z]{3}$/.test(devise) ? devise : 'EUR',
      fournisseur_nom: txt(d.fournisseur_nom, 200), fournisseur_adresse: txt(d.fournisseur_adresse, 500),
      fournisseur_siren: isValidSiren(siren) ? siren : '', fournisseur_tva: compact(d.fournisseur_tva, 20), iban: compact(d.iban, 34),
      lignes, total_ht: sur ? base : total(d.total_ht), total_tva: sur ? taxe : total(d.total_tva), total_ttc, deja_paye: total(d.deja_paye),
      mode_paiement: parmi(d.mode_paiement, MODES_PAIEMENT, ''), conditions_paiement: txt(d.conditions_paiement, 300), tva_debits: d.tva_debits === true,
    },
    client: txt(d.client, 200),
    remarques,
  }
}

/** The company the invoice names: 1 ETS Malterre, 2 Tricotage Malterre,
 *  'autre' for a client that is no Malterre, null when it does not say. */
export function societeAdressee(client: string): 1 | 2 | 'autre' | null {
  const c = cle(client)
  if (!c) return null
  // « MALTERRRE », as a dyer spells it.
  if (!/\bMALTER+E\b/.test(c)) return 'autre'
  if (/\b(TRICOTAGE|TRM)\b/.test(c)) return 2
  return /\b(ETS|ETABLISSEMENTS?|ETABL|ETM|BONNETERIE)\b/.test(c) ? 1 : null
}

// ── The supplier's Sage account (code, never the model) ──

const cle = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
  // « S.A.S. » is SAS.
  .replace(/\b([A-Z])\.(?=[A-Z]\b)/g, '$1').replace(/[^A-Z0-9]+/g, ' ').trim()
const FORMES = /\b(SAS|SASU|SARL|EURL|SA|SCI|SNC|SCOP|SCP|STE|SOCIETE|ETS|ETABLISSEMENTS?|GMBH|AG|LTD|BV|SRL|SPA|NV|FRANCE)\b/g
/** A name without accents, punctuation nor legal form. */
export const nomComparable = (v: string) => { const c = cle(v); return c.replace(FORMES, ' ').replace(/\s+/g, ' ').trim() || c }

export interface FournisseurConnu { compte: string; nom: string; siren: string; tva: string; iban: string; charge: string }

/** The account of the supplier read: the one of an earlier invoice (SIREN,
 *  VAT number, IBAN, then name), else the only Sage account whose name starts
 *  as his. Null when unsure: a wrong account is worse than none. */
export function compteDe(
  f: Pick<Lue, 'fournisseur_nom' | 'fournisseur_siren' | 'fournisseur_tva' | 'iban'>, connus: readonly FournisseurConnu[], comptes: readonly Compte[],
): { compte: string; charge: string } | null {
  const nom = nomComparable(f.fournisseur_nom)
  for (const memeque of [
    (c: FournisseurConnu) => f.fournisseur_siren !== '' && c.siren === f.fournisseur_siren,
    (c: FournisseurConnu) => f.fournisseur_tva !== '' && c.tva === f.fournisseur_tva,
    (c: FournisseurConnu) => f.iban !== '' && c.iban === f.iban,
    (c: FournisseurConnu) => nom !== '' && nomComparable(c.nom) === nom,
  ]) {
    const trouves = connus.filter(memeque)
    if (trouves.length === 1) return { compte: trouves[0].compte, charge: trouves[0].charge }
  }
  if (nom.length < 3) return null
  const parNom = (t: (x: string) => boolean) => comptes.filter((c) => t(nomComparable(c.libelle)))
  const exacts = parNom((x) => x === nom)
  // Same first word, and every word of the shorter name in the longer: « MATEL COULEURS TEXTILES »
  // is « MATEL TEXTILES COULEURS », « SFR » never « SFRANCE ».
  const mots = nom.split(' ')
  const proches = exacts.length ? exacts : parNom((x) => {
    const autres = x.split(' ')
    const [court, long] = mots.length <= autres.length ? [mots, autres] : [autres, mots]
    return x.length >= 3 && autres[0] === mots[0] && court.every((m) => long.includes(m))
  })
  if (proches.length !== 1) return null
  return { compte: proches[0].compte, charge: connus.find((c) => c.compte === proches[0].compte)?.charge ?? '' }
}

// ── What a person corrected ──────────────────────────────

const fr = (iso: string) => iso.split('-').reverse().join('/')
const vu = (v: string | number | boolean | null) =>
  v === null || v === '' ? 'vide' : v === true ? 'oui' : v === false ? 'non'
  : typeof v === 'number' ? String(v).replace('.', ',') : /^\d{4}-\d{2}-\d{2}$/.test(v) ? fr(v) : v
const pareil = (a: string | number | boolean | null, b: string | number | boolean | null) =>
  typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.005
  : typeof a === 'string' && typeof b === 'string' ? a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase()
  : (a ?? '') === (b ?? '')

const CHAMPS: ReadonlyArray<[string, Exclude<keyof Lue, 'lignes'>]> = [
  ['Type', 'type'], ['Numéro', 'numero'], ['Date', 'date_facture'], ['Échéance', 'date_echeance'], ['Livraison', 'date_livraison'],
  ['N° de commande', 'numero_commande'], ['Nature', 'nature'], ['Devise', 'devise'], ['Fournisseur', 'fournisseur_nom'],
  ['Adresse', 'fournisseur_adresse'], ['SIREN', 'fournisseur_siren'], ['N° de TVA', 'fournisseur_tva'], ['IBAN', 'iban'],
  ['Total HT', 'total_ht'], ['TVA', 'total_tva'], ['Total TTC', 'total_ttc'], ['Déjà payé', 'deja_paye'],
  ['Mode de paiement', 'mode_paiement'], ['Conditions', 'conditions_paiement'], ['TVA sur les débits', 'tva_debits'],
]
const CHAMPS_LIGNE: ReadonlyArray<[string, keyof Lue['lignes'][number]]> = [
  ['désignation', 'designation'], ['quantité', 'quantite'], ['prix unitaire', 'prix_unitaire'], ['montant HT', 'montant_ht'], ['TVA', 'tva'],
]

/** What a person changed in the reading, one line each (« Échéance 15/12/2026 →
 *  31/12/2026 »): an échec's corrections. Accounts and notes are not read, so
 *  never counted; nor is a field he left empty that picking the supplier's
 *  account filled (`repris`): nobody corrected him. Pure. */
export function corrections(lue: Lue, actuelle: Lue, repris: readonly string[] = []): string[] {
  const out: string[] = []
  for (const [nom, c] of CHAMPS) if (!(repris.includes(c) && lue[c] === '') && !pareil(lue[c], actuelle[c])) out.push(`${nom} ${vu(lue[c])} → ${vu(actuelle[c])}`)
  // A line is the same line by its wording, else by its place.
  const prises = new Set<number>()
  const meme = (l: Lue['lignes'][number], x: Lue['lignes'][number]) => pareil(l.designation, x.designation)
  for (const [i, l] of lue.lignes.entries()) {
    let j = actuelle.lignes.findIndex((x, k) => !prises.has(k) && meme(l, x))
    if (j < 0 && i < actuelle.lignes.length && !prises.has(i) && !lue.lignes.some((y) => meme(y, actuelle.lignes[i]))) j = i
    if (j < 0) { out.push(`Ligne ${i + 1} retirée : ${l.designation || 'sans désignation'}`); continue }
    prises.add(j)
    for (const [nom, c] of CHAMPS_LIGNE) if (!pareil(l[c], actuelle.lignes[j][c])) out.push(`Ligne ${i + 1} ${nom} ${vu(l[c])} → ${vu(actuelle.lignes[j][c])}`)
  }
  for (const [k, x] of actuelle.lignes.entries()) if (!prises.has(k)) out.push(`Ligne ajoutée : ${x.designation || 'sans désignation'}`)
  return out
}
