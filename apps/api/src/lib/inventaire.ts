// Console Administration › Inventaire: the yearly stock inventory of ETS
// Malterre (2026-12-05). Pure rules; the valuation itself is
// lib/valorisation-stock.ts, the frozen arrêtés lib/inventaire-arrete.ts, the
// routes routes/inventaire.ts, the documents lib/pdf/InventairePdf.tsx.
//
// WHAT AN ARRÊTÉ IS
//
// A valued statement of the ERP's stock at a date, in four états (fil, tombé
// de métier disponible, tombé de métier en ennoblissement, fini), as WinDev
// printed it every December. No physical counting. The valuation reads
// current-state columns, so a past date cannot be replayed: an arrêté FREEZES
// its lines the moment it is made, and its PDFs continue the archive WinDev
// kept in `ged`.
//
// FOUR ÉTATS, THREE DOCUMENTS (Vincent, 2026-12-05). The figures stay by four
// (engine, frozen lines, `inventaire_compta`: the series stays comparable
// with 2022 to 2025 and nothing moves in the Analyse financière). The
// DOCUMENTS are three: the two tombé de métier stocks are valued the same way
// and differ only by `IDref_commande_affectation`, which reads as management,
// not as inventory. So an arrêté files ONE « Stock tombé de métier » PDF: no
// column, mark nor subtotal tells disponible from en ennoblissement. The
// WinDev closings keep their two PDFs, served one after the other.
//
// The JSON shapes below are the contract with the console screen
// (admin-malterre): a renamed field breaks it.

import type { ControleLigne, LigneValorisation, TypeStock } from './valorisation-stock.js'

export type { TypeStock }

// ESCRIME (Vincent, 2026-12-22: « fais-moi 4e onglet »): a fifth état and a
// fourth document, the fencing stock of MFProd (its own database), read over
// its API and depreciated here (lib/inventaire-escrime.ts). Its quantities are
// pieces, not kilos (`unite`), and it is NOT written to `inventaire_compta`:
// that series and variation-stock.ts compare the four ERP états with each
// other from year to year, and the escrime was never in them.

/** The four états of the ERP and the escrime. */
export type TypeInventaire = TypeStock | 'escrime'

export type UniteEscrime = 'piste' | 'rouleau' | 'pièce'
/** What a line of MFProd is: with the id, its identity over the years
 *  (`achat` = the accessories of one purchase line, `article` = those of a
 *  version without one). */
export type ObjetEscrime = 'piste' | 'rouleau' | 'achat' | 'article'

/** `ControleLigne`, plus what the checks read of an escrime line. */
export interface ControleInventaire extends ControleLigne {
  escrime?: { objet: ObjetEscrime; alerte: string | null }
}

/** A line about to be frozen: a valuation line, or an escrime one (`poids` is
 *  then the quantity, `prixKg` the price of one). */
export interface LigneStock extends Omit<LigneValorisation, 'type' | 'controle'> {
  type: TypeInventaire
  /** Escrime only; absent = kg. */
  unite?: UniteEscrime | null
  controle: ControleInventaire
}

/** The four états of the ERP: what the engine values, `inventaire_compta`
 *  keeps and WinDev archived. */
export const TYPES_ERP: readonly TypeStock[] = ['fil', 'tm_dispo', 'tm_en_cours', 'fini']
/** Every état, in the order of every list and of the documents. */
export const TYPES_INVENTAIRE: readonly TypeInventaire[] = [...TYPES_ERP, 'escrime']

export function estTypeInventaire(v: unknown): v is TypeInventaire {
  return typeof v === 'string' && (TYPES_INVENTAIRE as readonly string[]).includes(v)
}

// ── JSON contract ────────────────────────────────────────────────────────

/** kg (pieces for the escrime), valeur d'achat (brut), valeur actuelle (net). */
export interface Montants {
  lignes: number
  poids: number
  brut: number
  net: number
}

export interface EtatInventaire extends Montants {
  type: TypeInventaire
  /** Lines whose cost is incomplete (their value is underestimated). */
  incompletes: number
  /** Print order; [] for a WinDev arrêté (its lines were never stored). */
  magasins: Array<Montants & { magasin: string }>
}

/** The documents of an inventory: fil, tombé de métier (both états), fini, escrime. */
export type DocInventaire = 'fil' | 'tm' | 'fini' | 'escrime'

export interface Inventaire {
  /** null = the aperçu (the stock as it is now). */
  id: number | null
  /** 'YYYY-MM-DD', date of the arrêté. */
  date: string
  source: 'apercu' | 'windev' | 'console'
  /** ISO timestamp, console arrêtés. */
  arreteLe: string | null
  arretePar: { id: number; nom: string } | null
  /** false for WinDev arrêtés. */
  aDesLignes: boolean
  /** Always the five, in the order of TYPES_INVENTAIRE. */
  etats: EtatInventaire[]
  total: Montants
  /** Archived in the GED or not (all false for the aperçu). */
  documents: Record<DocInventaire, boolean>
  /** Its year is over (or WinDev made it): nothing of it changes any more. */
  verrouille: boolean
  /** Problems not verified; 0 when `verrouille`. */
  aVerifier: number
}

export interface LigneInventaire {
  magasin: string
  /** « REF - coloris », as printed. */
  reference: string
  /** Lot number (fil) or piece number (« 988/10 »). */
  numero: string
  /** Fil only. */
  fournisseur: string | null
  /** 'YYYY-MM-DD': date d'entrée (fil) or date de saisie (pieces). */
  date: string | null
  /** Kilos, or the quantity in `unite`. */
  poids: number
  /** Escrime only; null = kg. */
  unite: UniteEscrime | null
  /** Price of one kg, or of one `unite`. */
  prixKg: number
  brut: number
  /** 0..1 */
  taux: number
  net: number
  incomplete: boolean
  /** The rule applied, as a label (two fil rules give 90 %). */
  tranche: string
}

// ── The GED archive ──────────────────────────────────────────────────────

/** The `inventaire_compta.idtype_stock` of each état's figures (1 to 4). */
export const TYPE_STOCK: Record<TypeStock, number> = { fil: 1, tm_dispo: 2, tm_en_cours: 3, fini: 4 }

/** The documents, in their order. */
export const DOCS_INVENTAIRE: readonly DocInventaire[] = ['fil', 'tm', 'fini', 'escrime']

export function estDocInventaire(v: unknown): v is DocInventaire {
  return typeof v === 'string' && (DOCS_INVENTAIRE as readonly string[]).includes(v)
}

/** Where each document lives and what it lists: `ged.idtype_doc`, the prefix
 *  of its name, the subject it prints, the états whose lines it carries.
 *  Fil and fini continue WinDev's types (9, 12) and names. The single tombé
 *  de métier document has a type of its own, 34 « inventaire tm » (migration
 *  0103): types 10 and 11 keep meaning what WinDev filed under them. */
export const DOCUMENTS: Record<DocInventaire, {
  typeDoc: number; prefixe: string; sujet: string; types: readonly TypeInventaire[]
}> = {
  fil: { typeDoc: 9, prefixe: 'Inventaire_Fil', sujet: 'Stock de fil', types: ['fil'] },
  tm: { typeDoc: 34, prefixe: 'Inventaire_tm', sujet: 'Stock tombé de métier', types: ['tm_dispo', 'tm_en_cours'] },
  fini: { typeDoc: 12, prefixe: 'Inventaire_fini', sujet: 'Stock fini', types: ['fini'] },
  escrime: { typeDoc: 35, prefixe: 'Inventaire_escrime', sujet: 'Stock escrime', types: ['escrime'] },
}

/** What WinDev filed for each of its closings: one PDF per ÉTAT, the document
 *  it belongs to today and its place in it (disponible before en
 *  ennoblissement). The migration's backfill and the guard read the same. */
export const ARCHIVES_WINDEV: Record<TypeStock, { typeDoc: number; prefixe: string; doc: DocInventaire; ordre: number }> = {
  fil: { typeDoc: 9, prefixe: 'Inventaire_Fil', doc: 'fil', ordre: 0 },
  tm_dispo: { typeDoc: 10, prefixe: 'Inventaire_tm_dispo', doc: 'tm', ordre: 0 },
  tm_en_cours: { typeDoc: 11, prefixe: 'Inventaire_tm_en_cours', doc: 'tm', ordre: 1 },
  fini: { typeDoc: 12, prefixe: 'Inventaire_fini', doc: 'fini', ordre: 0 },
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/

/** 'YYYY-MM-DD' → 'DDMMYYYY', WinDev's suffix and `ged.commentaire`. */
export function jjmmaaaa(date: string): string {
  const m = ISO.exec(date)
  if (!m) throw new Error(`inventaire: date invalide « ${date} »`)
  return `${m[3]}${m[2]}${m[1]}`
}

/** `Inventaire_Fil_31122026`, `Inventaire_tm_31122026`, `Inventaire_fini_31122026`. */
export function nomDocument(doc: DocInventaire, date: string): string {
  return `${DOCUMENTS[doc].prefixe}_${jjmmaaaa(date)}`
}

/** The name WinDev gave the PDF of an état: `Inventaire_tm_dispo_31122025`. */
export function nomArchiveWindev(type: TypeStock, date: string): string {
  return `${ARCHIVES_WINDEV[type].prefixe}_${jjmmaaaa(date)}`
}

/** 'YYYY-MM-DD' → '31/12/2026'. */
export function dateFr(date: string): string {
  const m = ISO.exec(date)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : date
}

// ── The date of an arrêté ────────────────────────────────────────────────

/** The closing is dated 31/12 even when clicked in the first days of January:
 *  how far back the date may be. Not further: the population is the stock at
 *  the moment of the click, only the ages are counted from the date. */
export const RECUL_MAX_JOURS = 31

/** `date` moved by `jours` days, both 'YYYY-MM-DD' (UTC arithmetic on a
 *  calendar date: no time zone can shift it). */
export function ajouterJours(date: string, jours: number): string {
  const m = ISO.exec(date)
  if (!m) throw new Error(`inventaire: date invalide « ${date} »`)
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + jours))
  return d.toISOString().slice(0, 10)
}

/** A real calendar date written 'YYYY-MM-DD' (2026-02-30 is not one). */
export function estDateIso(v: unknown): v is string {
  if (typeof v !== 'string' || !ISO.test(v)) return false
  return ajouterJours(v, 0) === v
}

/** Why `date` cannot be the date of an arrêté made on `aujourdhui`, as the
 *  French sentence the screen shows, or null. */
export function refusDateArrete(date: unknown, aujourdhui: string): string | null {
  if (!estDateIso(date)) return 'La date de l’arrêté est invalide.'
  if (date > aujourdhui) return 'La date de l’arrêté ne peut pas être dans le futur.'
  if (date < ajouterJours(aujourdhui, -RECUL_MAX_JOURS)) {
    return `La date de l’arrêté ne peut pas remonter à plus de ${RECUL_MAX_JOURS} jours : le stock valorisé est celui d’aujourd’hui.`
  }
  return null
}

// ── Print order ──────────────────────────────────────────────────────────

/** French alphabetical order, « 988/2 » before « 988/10 ». */
const fr = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' })

/** The order of the documents and of every list of lines: magasin by name,
 *  then fil by date d'entrée (newest first, as WinDev printed it) and pieces
 *  by reference then piece number. Returns a new array. */
export function ordreImpression<T extends Pick<LigneStock, 'type' | 'magasin' | 'reference' | 'numero' | 'date' | 'id'>>(
  lignes: readonly T[],
): T[] {
  return [...lignes].sort((a, b) => {
    const m = fr.compare(a.magasin, b.magasin)
    if (m !== 0) return m
    if (a.type === 'fil' && b.type === 'fil') {
      // No date = oldest, like the barème reads it.
      const d = (b.date ?? '').localeCompare(a.date ?? '')
      if (d !== 0) return d
      return fr.compare(a.numero, b.numero) || a.id - b.id
    }
    return fr.compare(a.reference, b.reference) || fr.compare(a.numero, b.numero) || a.id - b.id
  })
}

// ── Totals ───────────────────────────────────────────────────────────────

type Valeurs = Pick<LigneInventaire, 'poids' | 'brut' | 'net'>

export function sommer(lignes: readonly Valeurs[]): Montants {
  const t: Montants = { lignes: 0, poids: 0, brut: 0, net: 0 }
  for (const l of lignes) {
    t.lignes++
    t.poids += l.poids
    t.brut += l.brut
    t.net += l.net
  }
  return t
}

/** Lines grouped by magasin, in the order they come (so: print order when the
 *  lines are in print order), each group with its subtotal and its lines
 *  (`contenu`; `lignes` is their count, as everywhere in the contract). */
export function parMagasin<T extends Valeurs & { magasin: string }>(
  lignes: readonly T[],
): Array<Montants & { magasin: string; contenu: T[] }> {
  const groupes = new Map<string, T[]>()
  for (const l of lignes) {
    const g = groupes.get(l.magasin)
    if (g) g.push(l); else groupes.set(l.magasin, [l])
  }
  return [...groupes].map(([magasin, contenu]) => ({ magasin, ...sommer(contenu), contenu }))
}

/** The état of `type` from its lines in print order. */
export function etatDepuisLignes(type: TypeInventaire, lignes: readonly LigneInventaire[]): EtatInventaire {
  return {
    type,
    ...sommer(lignes),
    incompletes: lignes.filter((l) => l.incomplete).length,
    magasins: parMagasin(lignes).map(({ contenu: _contenu, ...m }) => m),
  }
}

/** The lines a document prints, in print order: those of its états, sorted
 *  TOGETHER. In the tombé de métier document a magasin present in both états
 *  is one group, and nothing tells disponible from en ennoblissement. */
export function lignesDuDocument<T extends Pick<LigneStock, 'type' | 'magasin' | 'reference' | 'numero' | 'date' | 'id'>>(
  doc: DocInventaire, lignes: readonly T[],
): T[] {
  const types = DOCUMENTS[doc].types
  return ordreImpression(lignes.filter((l) => types.includes(l.type)))
}

/** The total of the états. `poids` is kilos: the escrime's pieces stay out. */
export function totalDesEtats(etats: ReadonlyArray<Montants & { type?: TypeInventaire }>): Montants {
  const t: Montants = { lignes: 0, poids: 0, brut: 0, net: 0 }
  for (const e of etats) {
    t.lignes += e.lignes
    if (e.type !== 'escrime') t.poids += e.poids
    t.brut += e.brut
    t.net += e.net
  }
  return t
}

/** A valuation line as the screen and the documents read it. */
export function versLigneInventaire(l: LigneStock): LigneInventaire {
  return {
    magasin: l.magasin,
    reference: l.reference,
    numero: l.numero,
    fournisseur: l.fournisseur,
    date: l.date,
    poids: l.poids,
    unite: l.unite ?? null,
    prixKg: l.prixKg,
    brut: l.brut,
    taux: l.taux,
    net: l.net,
    incomplete: l.incomplete,
    tranche: l.trancheLabel,
  }
}

// ── One inventory per year, locked when its year is over ─────────────────
//
// Vincent, 2026-12-05: « il en faut qu'un seul ». The year's inventory is
// generated in December, its doubtful lines are corrected in the ERP (or
// marked as checked), it is regenerated, and on 1 January it is frozen for
// good. He chose 1 January knowing that a closing dated 31/12 and generated on
// 4 January is locked at once.

/** The year of an inventory = the year of its date. */
export function anneeDe(date: string): number {
  return Number(date.slice(0, 4))
}

/** Locked: made by WinDev, or its year is before the current one (`aujourdhui`
 *  in France). No delete, no regeneration, no verification change. */
export function estVerrouille(date: string, source: Inventaire['source'], aujourdhui: string): boolean {
  if (source === 'windev') return true
  return source === 'console' && anneeDe(date) < anneeDe(aujourdhui)
}

// ── The problems of an inventory ─────────────────────────────────────────
//
// Read on the inventory's own lines (frozen), so the list says the same as
// its documents. One problem per (stock item, nature); a line can have
// several. « Vérifié » belongs to the STOCK ITEM + nature, not to the line: it
// survives a regeneration, a deleted inventory and the years (the fact about
// the item does not change). A lot is `stock_fil`, a tombé de métier piece
// `stock_ecru` (the same item whether disponible or en ennoblissement), a
// roll `stock_fini`.

export type NatureProbleme = 'cout_incomplet' | 'poids_nul' | 'date_manquante' | 'coloris_introuvable'

/** In the order the list shows them. */
export const NATURES_PROBLEME: readonly NatureProbleme[] = [
  'cout_incomplet', 'poids_nul', 'date_manquante', 'coloris_introuvable',
]

export type ObjetStock = 'fil' | 'ecru' | 'fini' | `mf_${ObjetEscrime}`

const OBJET_STOCK: Record<TypeStock, ObjetStock> = {
  fil: 'fil', tm_dispo: 'ecru', tm_en_cours: 'ecru', fini: 'fini',
}

/** `ecru-27930-date_manquante`: stable for the item + nature, URL-safe. */
export function cleProbleme(l: Pick<LigneControlee, 'type' | 'id' | 'controle'>, nature: NatureProbleme): string {
  const objet = l.type === 'escrime' ? `mf_${l.controle.escrime?.objet ?? 'piste'}` : OBJET_STOCK[l.type]
  return `${objet}-${l.id}-${nature}`
}

export function lireCleProbleme(cle: unknown): { objet: ObjetStock; id: number; nature: NatureProbleme } | null {
  if (typeof cle !== 'string') return null
  const m = /^(fil|ecru|fini|mf_piste|mf_rouleau|mf_achat|mf_article)-([1-9]\d{0,14})-([a-z_]+)$/.exec(cle)
  if (!m || !(NATURES_PROBLEME as readonly string[]).includes(m[3])) return null
  return { objet: m[1] as ObjetStock, id: Number(m[2]), nature: m[3] as NatureProbleme }
}

export interface Verification {
  par: { id: number; nom: string }
  /** ISO timestamp. */
  le: string
}

export interface ProblemeInventaire {
  cle: string
  nature: NatureProbleme
  type: TypeInventaire
  magasin: string
  reference: string
  numero: string
  poids: number
  /** Escrime only; null = kg. */
  unite: UniteEscrime | null
  brut: number
  /** What is wrong, in one short French sentence. */
  detail: string
  /** The MFProd route of the record (escrime only; its own app, not ETM's). */
  lienMfprod: string | null
  /** The ETM route of the RECORD concerned (opened by the console's LienErp);
   *  null when no screen opens it. */
  lienErp: string | null
  /** That screen has the gesture that corrects it today. False = the record
   *  can be looked at there, and « Vérifié » is the only way to settle it. */
  corrigeable: boolean
  verifie: Verification | null
}

/** What the checks read of a line (a valuation line, or a frozen one). */
export interface LigneControlee {
  type: TypeInventaire
  /** The stock item: `stock_fil`, `stock_ecru` or `stock_fini` id, or MFProd's. */
  id: number
  magasin: string
  reference: string
  numero: string
  date: string | null
  poids: number
  prixKg: number
  brut: number
  tranche?: string
  taux: number
  incomplete: boolean
  unite?: UniteEscrime | null
  controle: ControleInventaire
}

/** The natures a line is under, in the list's order. */
export function naturesDe(l: LigneControlee): NatureProbleme[] {
  const natures: NatureProbleme[] = []
  if (l.incomplete) natures.push('cout_incomplet')
  if (!(l.poids > 0)) natures.push('poids_nul')
  // A downgraded piste loses 90 % whatever its age: its date changes nothing.
  // A line worth 0 € neither.
  const ageSansEffet = l.type === 'escrime' && (l.tranche === 'second_choix' || !(l.brut > 0))
  if (!l.date && !ageSansEffet) natures.push('date_manquante')
  if (l.controle.colorisIntrouvable) natures.push('coloris_introuvable')
  return natures
}

const nb = (v: number, decimales: number) =>
  v.toLocaleString('fr-FR', { minimumFractionDigits: decimales, maximumFractionDigits: decimales })

/** The ETM screen that opens the stock item itself (each reads its `?…=`). */
function fiche(type: TypeStock, id: number): string {
  if (type === 'fil') return `/fils/stock?lot=${id}`
  return type === 'fini' ? `/finis/stock?piece=${id}` : `/tombe-metier/stock?piece=${id}`
}

/** What is wrong and where it is looked at, per nature and type. ⚠️ Only ONE
 *  case has its correcting gesture in ETM today (a yarn order line at 0 €):
 *  `corrigeable` says so, the others land on the record and are settled by
 *  « Vérifié » (or by a correction of the data outside the screens). */
function decrire(l: LigneControlee, nature: NatureProbleme): Pick<ProblemeInventaire, 'detail' | 'lienErp' | 'lienMfprod' | 'corrigeable'> {
  if (l.type === 'escrime') return decrireEscrime(l, nature)
  return { ...decrireErp(l, l.type, nature), lienMfprod: null }
}

/** MFProd says what is wrong with a price; the age is ours to judge. */
function decrireEscrime(l: LigneControlee, nature: NatureProbleme): Pick<ProblemeInventaire, 'detail' | 'lienErp' | 'lienMfprod' | 'corrigeable'> {
  const objet = l.controle.escrime?.objet
  return {
    detail: nature === 'date_manquante'
      ? `${objet === 'piste' ? 'Commande de contre-collage' : 'Commande fournisseur'} inconnue : âge inconnu, dépréciation appliquée de ${Math.round(l.taux * 100)} %.`
      : l.controle.escrime?.alerte ?? "Prix d'achat inconnu.",
    lienErp: null,
    lienMfprod: objet === 'piste' ? `/stock/pistes/${l.id}` : objet === 'rouleau' ? `/stock/composants/${l.id}` : null,
    corrigeable: false,
  }
}

function decrireErp(l: LigneControlee, type: TypeStock, nature: NatureProbleme): Pick<ProblemeInventaire, 'detail' | 'lienErp' | 'corrigeable'> {
  const ici = fiche(type, l.id)
  if (nature === 'cout_incomplet') {
    const lots = l.controle.lots ?? []
    if (l.type === 'fil') {
      const valeur = l.prixKg > 0 ? `valorisé au prix catalogue (${nb(l.prixKg, 2)} €/kg)` : 'valorisé à 0 €'
      const commande = lots[0]?.idcommande ?? 0
      if (commande > 0) {
        return {
          detail: `Prix d'achat à 0 € sur la commande de fil n° ${commande} : ${valeur}.`,
          lienErp: `/fils/commandes?commande=${commande}`,
          corrigeable: true,
        }
      }
      return {
        detail: l.prixKg > 0 ? `Lot sans commande de fil : ${valeur}.` : `Lot sans commande de fil ni prix catalogue : ${valeur}.`,
        lienErp: ici,
        corrigeable: false,
      }
    }
    if (lots.length === 0) {
      return { detail: "Prix d'achat d'un fil manquant : la valeur de la pièce est sous-estimée.", lienErp: ici, corrigeable: false }
    }
    const numeros = lots.map((x) => x.lot || `n° ${x.id}`).join(', ')
    return {
      detail: lots.length === 1
        ? `Fil du lot ${numeros} sans prix d'achat : son coût n'est pas compté dans la pièce.`
        : `Fils des lots ${numeros} sans prix d'achat : leur coût n'est pas compté dans la pièce.`,
      // The lot is what misses its price: one lot often feeds many pieces.
      lienErp: fiche('fil', lots[0].id),
      corrigeable: false,
    }
  }
  if (nature === 'poids_nul') {
    const o = l.controle.origine
    if (l.type === 'fini' && o && o.poidsRouleau > 0) {
      return {
        detail: `Pièce écru d'origine${o.numero ? ` ${o.numero}` : ''} à 0 kg : rouleau valorisé à 0 € alors qu'il pèse ${nb(o.poidsRouleau, 1)} kg.`,
        lienErp: ici,
        corrigeable: false,
      }
    }
    return { detail: `Poids à 0 kg : ${l.type === 'fil' ? 'lot valorisé' : l.type === 'fini' ? 'rouleau valorisé' : 'pièce valorisée'} à 0 €.`, lienErp: ici, corrigeable: false }
  }
  if (nature === 'date_manquante') {
    return {
      detail: `${l.type === 'fil' ? "Date d'entrée" : 'Date de saisie'} manquante : âge inconnu, dépréciation appliquée de ${Math.round(l.taux * 100)} %.`,
      lienErp: ici,
      corrigeable: false,
    }
  }
  return {
    detail: `Coloris introuvable sur ${l.type === 'fil' ? 'ce lot' : l.type === 'fini' ? 'ce rouleau' : 'cette pièce'}.`,
    lienErp: ici,
    corrigeable: false,
  }
}

/** The problems of `lignes`: not verified first, then by nature, type,
 *  magasin, reference, numero. `verifications` by `cleProbleme`. */
export function problemesDesLignes(
  lignes: readonly LigneControlee[], verifications: ReadonlyMap<string, Verification>,
): ProblemeInventaire[] {
  const problemes: ProblemeInventaire[] = []
  for (const l of lignes) {
    for (const nature of naturesDe(l)) {
      const cle = cleProbleme(l, nature)
      problemes.push({
        cle, nature, type: l.type, magasin: l.magasin, reference: l.reference, numero: l.numero,
        poids: l.poids, unite: l.unite ?? null, brut: l.brut, ...decrire(l, nature), verifie: verifications.get(cle) ?? null,
      })
    }
  }
  const rang = (p: ProblemeInventaire) => (p.verifie ? 1 : 0)
  return problemes.sort((a, b) =>
    rang(a) - rang(b) ||
    NATURES_PROBLEME.indexOf(a.nature) - NATURES_PROBLEME.indexOf(b.nature) ||
    TYPES_INVENTAIRE.indexOf(a.type) - TYPES_INVENTAIRE.indexOf(b.type) ||
    fr.compare(a.magasin, b.magasin) || fr.compare(a.reference, b.reference) || fr.compare(a.numero, b.numero) ||
    a.cle.localeCompare(b.cle))
}

/** How many problems are still to check. */
export function resteAVerifier(problemes: readonly ProblemeInventaire[]): number {
  return problemes.filter((p) => !p.verifie).length
}
