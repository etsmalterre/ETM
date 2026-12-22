// ── Valorisation du stock — les quatre types de l'inventaire légataire ────
//
// Port des quatre états d'inventaire WinDev (`ETAT_InventaireFil.wde`,
// `ETAT_InventaireTM.wde`, `ETAT_InventaireFini.wde`) qui alimentaient
// `inventaire_compta`. Ils produisent les deux chiffres que le bilan porte
// ensuite en *variation de stock* (compte 603700) et *provision pour
// dépréciation des stocks*. (Une version antérieure de ce commentaire disait
// « production stockée » : ETM n'en a pas — la case FM du 2052 est vide en
// 2023, 2024 et 2025. Corrigé le 2026-08-26.)
//
// ⚠️ CE MODULE EST LOAD-BEARING, MÊME SANS ÉCRAN. Le widget « Valorisation du
// stock » a été retiré du tableau de bord le 2026-08-26, mais
// `variation-stock.ts` appelle toujours `valoriserStockCache()` pour estimer la
// variation de stock injectée dans l'EBE — de l'Analyse financière ET du
// rapport Finance. Supprimer ce fichier comme « code mort » casserait les deux
// écrans en silence : l'estimation retomberait à zéro sans erreur, et l'EBE
// intermédiaire redeviendrait faux de plusieurs dizaines de milliers d'euros.
// Le guard `check-valorisation-stock.ts` reste la référence.
//
// POURQUOI C'EST ICI
//
// `inventaire_compta` (un arrêté mensuel par type, `prix_achat` brut +
// `valeur_deprecie` net) **s'est arrêté d'être écrit le 28/06/2025**. Avant ça
// il se rapprochait du bilan à l'euro près. Reconstitution vérifiée sur les
// quatre inventaires imprimés au 27/12/2024, qui reproduisent EXACTEMENT la
// ligne `inventaire_compta` du 28/12/2024 :
//
//     Fil          199 090 / 122 891        TM dispo      56 372 / 27 937
//     TM en cours   44 236 /  43 469        Fini         331 978 / 179 142
//
// Et la boucle se ferme jusqu'au bilan 2025 : les quatre types donnent
// brut 581 921 / net 312 793, le stock hors ERP (escrime, voir la note de
// périmètre plus bas) 57 600 / 13 935, total 639 521 / 326 728 — les chiffres
// exacts du bilan.
//
// ⚠️ PÉRIMÈTRE — L'ESCRIME N'EST PAS COUVERT
//
// Il n'existe pas d'inventaire escrime dans l'ERP : ces articles vivent hors des
// quatre types ci-dessous. Fin 2025 ils pesaient **57 600 € brut / 13 935 € net**
// (l'écart entre le total des quatre inventaires et le bilan). C'est donc le
// montant qui manque, et il est connu plutôt qu'inconnu. À intégrer plus tard —
// décision Vincent, 2026-08-25.
//
// ⚠️ NE PEUT DÉCRIRE QUE MAINTENANT
//
// Les populations se lisent sur des colonnes d'ÉTAT COURANT
// (`IDetat_stock_fini`, `IDligne_expedition`, `IDref_commande_affectation`,
// `stock_fil.stock`) et la dépréciation part de la date d'exécution. Un arrêté
// passé n'est donc pas rejouable — c'est aussi pourquoi les 14 mois manquants
// d'`inventaire_compta` ne sont pas récupérables : il faut repartir d'ici.
//
// HFSQL : requêtes plates + jointures en JS. `asso_fil_matiere` et
// `matiere_premiere` portent des identifiants ACCENTUÉS (`IDMatière`,
// `IDmatière_première`) que le pont Linux refuse — d'où `SELECT *` + résolution
// des clés par préfixe (`pickKey`), jamais de colonne accentuée nommée en SQL.
// À l'inverse `stock_fil` porte des memos binaires : `SELECT *` y renvoie
// 0 ligne sur Windows, donc ses colonnes sont nommées explicitement.
//
// LE DÉTAIL PAR LIGNE (2026-12-05, Console Administration › Inventaire)
//
// Le calcul produit d'abord ses LIGNES (un lot de fil, une pièce), et les
// totaux en sont la somme : `valoriserStock` agrège les lignes dans l'ordre et
// avec l'arithmétique d'avant, ses résultats sont identiques au bit près.
// `valoriserStockDetail` rend les mêmes lignes avec leurs libellés (magasin,
// « REF - coloris », lot ou numéro de pièce, fournisseur) pour l'état
// d'inventaire : l'arrêté annuel les fige (lib/inventaire-arrete.ts), puisque
// rien ici n'est rejouable.

import { query } from './hfsql-auto.js'
import { mpsPg } from './mps-pg.js'
import { n } from './sst-shared.js'

/** YYYYMMDD depuis ce que le driver renvoie pour une colonne date.
 *
 *  ⚠️ PAS `sst-shared.dateDigits` : `stock_fini.date_saisie` revient en
 *  TIMESTAMP (`"2020-10-04 00:00:00.000"`) et `dateDigits` exige `/^\d{8}$/`,
 *  donc renvoie `''` sur toutes les lignes. Une chaîne vide perd toute
 *  comparaison `>` et rangeait tout le stock dans « plus de 2 ans » à 90 % —
 *  un chiffre plausible, pas un plantage. */
function d8(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '').slice(0, 8)
}

/** Première valeur dont la clé matche `re`. Obligatoire sur les tables à
 *  identifiants accentués : le pont Linux mange l'accent, donc le nom exact de
 *  la clé n'est pas connu à l'avance. */
function pick(row: Record<string, unknown>, re: RegExp): unknown {
  for (const k of Object.keys(row)) if (re.test(k)) return row[k]
  return undefined
}

/** `stock_fini.IDetat_stock_fini` compté par l'inventaire fini. */
const ETAT_EN_STOCK = 3
/** Tranche de quantité que la requête légataire fige pour le forfait
 *  d'ennoblissement. Son propre commentaire dit « Approximation ». */
const TRANCHE_QUANTITE = 200
/** `stock_fil.IDclient` d'Ets Malterre. Le fil des autres clients est confié :
 *  il est dans nos murs mais pas à notre bilan. */
const CLIENT_ETM = 1
/** Seuil de la règle « petit lot » du barème fil. */
const PETIT_LOT_KG = 100

export type TypeStock = 'fil' | 'tm_dispo' | 'tm_en_cours' | 'fini'

export interface Bucket {
  key: string
  label: string
  /** Dépréciation appliquée, 0..1. */
  taux: number
  lignes: number
  poids: number
  brut: number
  net: number
}

export interface ValorisationType {
  type: TypeStock
  label: string
  lignes: number
  poids: number
  brut: number
  net: number
  provision: number
  /** provision / brut, 0..1. `null` si brut nul. */
  taux_provision: number | null
  buckets: Bucket[]
  /** Lignes dont le coût est incomplet (fil ETM sans prix d'achat connu) —
   *  leur valeur est sous-estimée. Le drapeau `filNull` de la requête légataire. */
  incompletes: number
}

export interface ValorisationStock {
  /** YYYYMMDD de calcul — les règles d'âge sont relatives à cette date. */
  date: string
  types: ValorisationType[]
  total: {
    poids: number
    brut: number
    net: number
    provision: number
    taux_provision: number | null
  }
}

/** Une ligne de l'inventaire : un lot de fil ou une pièce (écru, fini). */
export interface LigneValorisation {
  type: TypeStock
  /** `IDstock_fil`, `IDstock_ecru` (tombé de métier) ou `IDstock_fini`. */
  id: number
  /** `IDmagasin` : un `sous_traitant`, 0 = l'usine. */
  idmagasin: number
  magasin: string
  /** « REF - coloris ». */
  reference: string
  /** Numéro de lot (fil) ou de pièce (« 988/10 »). */
  numero: string
  /** Fil seulement. */
  fournisseur: string | null
  /** YYYY-MM-DD : date d'entrée (fil) ou de saisie (pièces). `null` si absente
   *  (la pièce tombe alors dans la tranche la plus ancienne, comme avant). */
  date: string | null
  poids: number
  prixKg: number
  brut: number
  /** Clé de la tranche du barème appliquée. */
  tranche: string
  trancheLabel: string
  /** Dépréciation appliquée, 0..1. */
  taux: number
  net: number
  /** Coût incomplet : la valeur de la ligne est sous-estimée. */
  incomplete: boolean
  /** Ce que les contrôles de l'inventaire lisent en plus de la ligne. */
  controle: ControleLigne
}

/** Les faits qu'un contrôle de l'inventaire lit et que la ligne imprimée ne
 *  porte pas (lib/inventaire.ts « problèmes »). Vide quand tout est en ordre :
 *  il est figé avec la ligne (`inventaire_arrete_ligne.controle`, jsonb). */
export interface ControleLigne {
  /** Le coloris de la ligne ne se résout à rien (identifiant 0, -1, orphelin). */
  colorisIntrouvable?: true
  /** Coût incomplet : les lots de fil (les nôtres) sans prix d'achat connu.
   *  Pour une ligne de fil, le lot lui-même. `idcommande` = la commande de fil
   *  dont la ligne porte un prix à 0 ; 0 = le lot n'a pas de ligne de commande. */
  lots?: Array<{ id: number; lot: string; idcommande: number }>
  /** Fini pesé à 0 kg : la pièce écru d'origine (c'est ELLE que le calcul
   *  pèse, comme l'état légataire) et ce que pèse le rouleau lui-même. */
  origine?: { idecru: number; numero: string; poidsRouleau: number }
}

export interface ValorisationDetail {
  valorisation: ValorisationStock
  /** Dans l'ordre du calcul (fil, tombé de métier, fini) : l'ordre d'impression
   *  est celui de `lib/inventaire.ts`. */
  lignes: LigneValorisation[]
}

/** Le calcul avant libellés : ce que les totaux lisent. */
interface LigneBrute {
  type: TypeStock
  id: number
  idmagasin: number
  idref: number
  idcoloris: number
  idfournisseur: number
  numero: string
  /** YYYYMMDD, ou '' */
  date: string
  poids: number
  prixKg: number
  brut: number
  tranche: string
  taux: number
  net: number
  incomplete: boolean
  /** `stock_fil` sans prix d'achat connu qui rendent le coût incomplet. */
  lotsSansPrix: number[]
  /** Fini : sa pièce écru d'origine (celle qui donne le poids). 0 sinon. */
  idecru: number
}

const LABELS: Record<TypeStock, string> = {
  fil: 'Fil',
  tm_dispo: 'Tombé de métier disponible',
  tm_en_cours: 'Tombé de métier en ennoblissement',
  fini: 'Rouleaux finis',
}

/** Aujourd'hui en YYYYMMDD, heure locale (les livres sont français). */
function todayDigits(): string {
  const d = new Date()
  const p = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
}

/** Bornes d'âge relatives à `asOf` : `seuil(1)` = il y a un an, etc.
 *  Reproduit le `DATEADD(YEAR, -n, SYSDATE)` de la requête légataire. */
function seuil(asOf: string, ans: number): string {
  return `${Number(asOf.slice(0, 4)) - ans}${asOf.slice(4)}`
}

// ── Barème « pièces » : fini, TM dispo, TM en cours ───────────────────────
// Règles imprimées sur les trois inventaires :
//   2ᵉ choix −90 % | moins d'un an 0 % | 1 à 2 ans −50 % | plus de 2 ans −90 %

const BAREME_PIECE = {
  second_choix: { label: '2ᵉ choix', taux: 0.9 },
  moins_1_an: { label: "Moins d'un an", taux: 0 },
  de_1_a_2_ans: { label: '1 à 2 ans', taux: 0.5 },
  plus_2_ans: { label: 'Plus de 2 ans', taux: 0.9 },
} as const
const ORDRE_PIECE = ['moins_1_an', 'de_1_a_2_ans', 'plus_2_ans', 'second_choix'] as const

function bucketPiece(secondChoix: boolean, dateSaisie: string, asOf: string): keyof typeof BAREME_PIECE {
  if (secondChoix) return 'second_choix'
  if (dateSaisie > seuil(asOf, 1)) return 'moins_1_an'
  if (dateSaisie > seuil(asOf, 2)) return 'de_1_a_2_ans'
  return 'plus_2_ans'
}

/** Le barème des pièces, pour un stock que ce module ne lit pas : l'escrime de
 *  MFProd (lib/inventaire-escrime.ts). `date` et `asOf` en YYYYMMDD, '' = âge
 *  inconnu (tranche la plus ancienne). */
export function depreciationPiece(declasse: boolean, date: string, asOf: string): { tranche: string; taux: number } {
  const tranche = bucketPiece(declasse, date, asOf)
  return { tranche, taux: BAREME_PIECE[tranche].taux }
}

// ── Barème « fil » — son propre jeu, plus riche ───────────────────────────
// Règles imprimées sur l'inventaire fil, DANS CET ORDRE (il est signifiant) :
//   1) 100 % Élasthanne          →   0 %   ← prime sur tout le reste
//   2) < 100 kg ET > 1 an        → −90 %   ← avant l'échelle d'âge
//   3) moins d'un an             →   0 %
//   4) 1 à 2 ans                 → −50 %
//   5) 2 à 3 ans                 → −75 %
//   6) plus de 3 ans             → −90 %

const BAREME_FIL = {
  elasthanne: { label: 'Élasthanne (exempté)', taux: 0 },
  petit_lot: { label: 'Petit lot (< 100 kg) > 1 an', taux: 0.9 },
  moins_1_an: { label: "Moins d'un an", taux: 0 },
  de_1_a_2_ans: { label: '1 à 2 ans', taux: 0.5 },
  de_2_a_3_ans: { label: '2 à 3 ans', taux: 0.75 },
  plus_3_ans: { label: 'Plus de 3 ans', taux: 0.9 },
} as const
const ORDRE_FIL = [
  'elasthanne', 'moins_1_an', 'de_1_a_2_ans', 'de_2_a_3_ans', 'plus_3_ans', 'petit_lot',
] as const

function bucketFil(
  estElasthanne: boolean, kgLot: number, dateEntree: string, asOf: string,
): keyof typeof BAREME_FIL {
  if (estElasthanne) return 'elasthanne'
  const moinsDUnAn = dateEntree > seuil(asOf, 1)
  if (kgLot < PETIT_LOT_KG && !moinsDUnAn) return 'petit_lot'
  if (moinsDUnAn) return 'moins_1_an'
  if (dateEntree > seuil(asOf, 2)) return 'de_1_a_2_ans'
  if (dateEntree > seuil(asOf, 3)) return 'de_2_a_3_ans'
  return 'plus_3_ans'
}

// ── Les règles, telles qu'on les imprime ──────────────────────────────────

/** « -90 % », « 0 % » : le taux d'une tranche comme l'état l'imprime. */
function tauxImprime(taux: number): string {
  return taux === 0 ? '0 %' : `-${Math.round(taux * 100)} %`
}

/** Les règles de dépréciation de `type`, dans l'ordre où elles s'appliquent,
 *  avec les taux du barème ci-dessus : l'état d'inventaire imprime ce que le
 *  code applique, jamais un texte recopié (le fini de plus de 2 ans est à 90 %
 *  depuis 2023, les états WinDev plus anciens disaient autre chose). */
export function reglesDepreciation(type: TypeStock | 'escrime'): string[] {
  if (type === 'fil') {
    const b = BAREME_FIL
    return [
      `Stocks 100 % élasthanne : ${tauxImprime(b.elasthanne.taux)}`,
      `Stocks de moins de ${PETIT_LOT_KG} kg et de plus d'un an : ${tauxImprime(b.petit_lot.taux)}`,
      `Stocks de moins d'un an : ${tauxImprime(b.moins_1_an.taux)}`,
      `Stocks entre 1 et 2 ans : ${tauxImprime(b.de_1_a_2_ans.taux)}`,
      `Stocks entre 2 et 3 ans : ${tauxImprime(b.de_2_a_3_ans.taux)}`,
      `Stocks de plus de 3 ans : ${tauxImprime(b.plus_3_ans.taux)}`,
    ]
  }
  const b = BAREME_PIECE
  return [
    `${type === 'escrime' ? 'Pistes déclassées ou d\'occasion' : 'Pièces second choix'} : ${tauxImprime(b.second_choix.taux)}`,
    `Pièces de moins d'un an : ${tauxImprime(b.moins_1_an.taux)}`,
    `Pièces entre 1 et 2 ans : ${tauxImprime(b.de_1_a_2_ans.taux)}`,
    `Pièces de plus de 2 ans : ${tauxImprime(b.plus_2_ans.taux)}`,
  ]
}

// ── Agrégation : les totaux sont la somme des lignes ──────────────────────

const BAREMES: Record<TypeStock, { ordre: readonly string[]; bareme: Record<string, { label: string; taux: number }> }> = {
  fil: { ordre: ORDRE_FIL, bareme: BAREME_FIL },
  tm_dispo: { ordre: ORDRE_PIECE, bareme: BAREME_PIECE },
  tm_en_cours: { ordre: ORDRE_PIECE, bareme: BAREME_PIECE },
  fini: { ordre: ORDRE_PIECE, bareme: BAREME_PIECE },
}
const TYPES: readonly TypeStock[] = ['fil', 'tm_dispo', 'tm_en_cours', 'fini']

/** Libellé de la tranche `key` du barème de `type`. */
export function libelleTranche(type: TypeStock | 'escrime', key: string): string {
  if (type === 'escrime') return key === 'second_choix' ? 'Déclassé ou occasion' : libelleTranche('fini', key)
  return BAREMES[type].bareme[key]?.label ?? key
}

/** ⚠️ Somme dans l'ordre des lignes, tranche par tranche : c'est l'arithmétique
 *  de l'ancien accumulateur, donc les mêmes flottants. Ne pas « simplifier »
 *  en sommant par type : les derniers bits changeraient. */
function agregerType(type: TypeStock, lignes: readonly LigneBrute[]): ValorisationType {
  const { ordre, bareme } = BAREMES[type]
  const b = new Map<string, Bucket>()
  for (const key of ordre) {
    b.set(key, { key, label: bareme[key].label, taux: bareme[key].taux, lignes: 0, poids: 0, brut: 0, net: 0 })
  }
  let incompletes = 0
  for (const l of lignes) {
    if (l.type !== type) continue
    if (l.incomplete) incompletes++
    const x = b.get(l.tranche)
    if (!x) continue
    x.lignes++
    x.poids += l.poids
    x.brut += l.brut
    x.net += l.net
  }
  const buckets = [...b.values()]
  const sum = (k: 'lignes' | 'poids' | 'brut' | 'net') => buckets.reduce((t, x) => t + x[k], 0)
  const brut = sum('brut')
  const net = sum('net')
  return {
    type,
    label: LABELS[type],
    lignes: sum('lignes'),
    poids: sum('poids'),
    brut,
    net,
    provision: brut - net,
    taux_provision: brut > 0 ? (brut - net) / brut : null,
    buckets,
    incompletes,
  }
}

function agreger(asOf: string, lignes: readonly LigneBrute[]): ValorisationStock {
  const types = TYPES.map((type) => agregerType(type, lignes))
  const t = (k: 'poids' | 'brut' | 'net') => types.reduce((s, x) => s + x[k], 0)
  const brut = t('brut')
  const net = t('net')
  return {
    date: asOf,
    types,
    total: {
      poids: t('poids'),
      brut,
      net,
      provision: brut - net,
      taux_provision: brut > 0 ? (brut - net) / brut : null,
    },
  }
}

// ── Le calcul ─────────────────────────────────────────────────────────────

export async function valoriserStock(asOf: string = todayDigits()): Promise<ValorisationStock> {
  return agreger(asOf, await calculerLignes(asOf))
}

/** Les lignes de l'inventaire, dans l'ordre du calcul : fil, puis l'écru encore
 *  en stock (disponible et en ennoblissement mêlés), puis les rouleaux finis. */
async function calculerLignes(asOf: string): Promise<LigneBrute[]> {
  const [
    fini, ecru, afo, afst, sfil, rfc, rfil, comp, lcs, recru, rfini, trf, tte, rfcol, afm, mp,
  ] = await Promise.all([
    query<Record<string, unknown>>(
      `SELECT IDstock_fini, IDstock_ecru, IDref_fini, IDColoris, second_choix, date_saisie,
              IDligne_expedition, IDetat_stock_fini, IDref_commande_source, IDmagasin, numero
       FROM stock_fini`),
    query<Record<string, unknown>>(
      `SELECT IDstock_ecru, poids, date_saisie, second_choix, IDordre_fabrication, IDref_ecru,
              IDcolori_ecru, IDref_commande_source, IDref_commande_affectation, IDligne_expedition_ETM,
              IDmagasin, numero
       FROM stock_ecru WHERE IDsociete = 1`),
    query<Record<string, unknown>>(`SELECT IDordre_fabrication, IDstock_fil, pourcentage FROM asso_fil_of`),
    query<Record<string, unknown>>(`SELECT IDstock_ecru, IDstock_fil FROM asso_fil_stock_tm`),
    // stock_fil : colonnes nommées (SELECT * renvoie 0 ligne sur Windows — memos binaires)
    query<Record<string, unknown>>(
      `SELECT IDstock_fil, IDref_fil, IDcolori_fil, IDref_fil_commande, IDclient, stock, date_entree,
              IDMagasin, IDfournisseur, lot
       FROM stock_fil`),
    query<Record<string, unknown>>(`SELECT IDref_fil_commande, prix_unitaire FROM ref_fil_commande`),
    query<Record<string, unknown>>(`SELECT IDref_fil, prix_kg FROM ref_fil`),
    query<Record<string, unknown>>(
      `SELECT IDref_ecru, IDcolori_ecru, IDcolori_fil, pourcentage FROM composition_ecru`),
    query<Record<string, unknown>>(`SELECT IDligne_commande_sous_traitant, prix FROM ligne_commande_sous_traitant`),
    query<Record<string, unknown>>(`SELECT IDref_ecru, prix FROM ref_ecru`),
    query<Record<string, unknown>>(`SELECT IDref_fini, IDref_ecru FROM ref_fini`),
    query<Record<string, unknown>>(`SELECT IDref_fini, IDtraitement FROM traitement_ref_fini`),
    query<Record<string, unknown>>(
      `SELECT IDtraitement, IDteinture, IDsous_traitant, quantite_mini, quantite_maxi, prix
       FROM tranche_tarif_ennoblissement`),
    query<Record<string, unknown>>(`SELECT IDref_fini_colori, IDteinture FROM ref_fini_colori`),
    // identifiants accentués → SELECT * + pickKey (le pont Linux refuse `IDMatière`)
    query<Record<string, unknown>>(`SELECT * FROM asso_fil_matiere`),
    query<Record<string, unknown>>(`SELECT * FROM matiere_premiere`),
  ])

  // ── index
  const ecruById = new Map<number, Record<string, unknown>>()
  for (const r of ecru) ecruById.set(n(r.IDstock_ecru), r)
  const prixLcs = new Map<number, number>()
  for (const r of lcs) prixLcs.set(n(r.IDligne_commande_sous_traitant), n(r.prix))
  const prixRefEcru = new Map<number, number>()
  for (const r of recru) prixRefEcru.set(n(r.IDref_ecru), n(r.prix))
  const refEcruOfFini = new Map<number, number>()
  for (const r of rfini) refEcruOfFini.set(n(r.IDref_fini), n(r.IDref_ecru))
  const filById = new Map<number, Record<string, unknown>>()
  for (const r of sfil) filById.set(n(r.IDstock_fil), r)
  const prixCommandeFil = new Map<number, number>()
  for (const r of rfc) prixCommandeFil.set(n(r.IDref_fil_commande), n(r.prix_unitaire))
  const prixCatalogueFil = new Map<number, number>()
  for (const r of rfil) prixCatalogueFil.set(n(r.IDref_fil), n(r.prix_kg))
  const teintureOfColoris = new Map<number, number>()
  for (const r of rfcol) teintureOfColoris.set(n(r.IDref_fini_colori), n(r.IDteinture))

  const afoByOf = new Map<number, Record<string, unknown>[]>()
  for (const r of afo) {
    const k = n(r.IDordre_fabrication)
    const l = afoByOf.get(k)
    if (l) l.push(r); else afoByOf.set(k, [r])
  }
  const lotsByEcru = new Map<number, number[]>()
  for (const r of afst) {
    const k = n(r.IDstock_ecru)
    const l = lotsByEcru.get(k)
    if (l) l.push(n(r.IDstock_fil)); else lotsByEcru.set(k, [n(r.IDstock_fil)])
  }
  const compKey = (ref: number, colE: number, colF: number) => `${ref}|${colE}|${colF}`
  const pctByComp = new Map<string, number>()
  for (const r of comp) pctByComp.set(compKey(n(r.IDref_ecru), n(r.IDcolori_ecru), n(r.IDcolori_fil)), n(r.pourcentage))

  // ── références 100 % élasthanne (règle 1 du barème fil)
  const libMatiere = new Map<number, string>()
  for (const r of mp) libMatiere.set(n(pick(r, /^IDmati/i)), String(pick(r, /^libelle/i) ?? ''))
  /** Accents repliés : le pont peut renvoyer « elasthanne recycl<FFFD> ». */
  const estMatiereElasthanne = (idMat: number) =>
    /elasthanne/i.test((libMatiere.get(idMat) ?? '').normalize('NFD').replace(/[̀-ͯ]/g, ''))
  const compoByRefFil = new Map<number, { mat: number; pct: number }[]>()
  for (const r of afm) {
    const ref = n(pick(r, /^IDRef_fil$/i))
    const l = compoByRefFil.get(ref)
    const e = { mat: n(pick(r, /^IDMati/i)), pct: n(pick(r, /^pourcentage$/i)) }
    if (l) l.push(e); else compoByRefFil.set(ref, [e])
  }
  const refsElasthanne = new Set<number>()
  for (const [ref, l] of compoByRefFil) {
    // `pourcentage` est une FRACTION ici (0.31 = 31 %), pas 0-100.
    if (l.length > 0 && l.every((x) => estMatiereElasthanne(x.mat)) &&
        Math.abs(l.reduce((t, x) => t + x.pct, 0) - 1) < 0.02) {
      refsElasthanne.add(ref)
    }
  }

  /** €/kg de fil d'une pièce écru, et si son coût est complet. Production
   *  interne → consommation réelle de l'OF ; pièce achetée à un tricoteur →
   *  composition de la référence appliquée aux lots qui lui sont affectés.
   *  Prix = celui de la COMMANDE, jamais le catalogue. */
  function coutFilEcru(se: Record<string, unknown>): { prix: number; complet: boolean; sansPrix: number[] } {
    let prix = 0
    let complet = true
    const sansPrix: number[] = []
    const marque = (lot: Record<string, unknown>) => {
      if (n(lot.IDclient) === CLIENT_ETM && !prixCommandeFil.has(n(lot.IDref_fil_commande))) {
        complet = false
        if (!sansPrix.includes(n(lot.IDstock_fil))) sansPrix.push(n(lot.IDstock_fil))
      }
    }
    const idOf = n(se.IDordre_fabrication)
    if (idOf !== 0) {
      for (const a of afoByOf.get(idOf) ?? []) {
        const lot = filById.get(n(a.IDstock_fil))
        if (!lot) continue
        prix += (n(a.pourcentage) / 100) * (prixCommandeFil.get(n(lot.IDref_fil_commande)) ?? 0)
        marque(lot)
      }
      return { prix, complet, sansPrix }
    }
    for (const idLot of lotsByEcru.get(n(se.IDstock_ecru)) ?? []) {
      const lot = filById.get(idLot)
      if (!lot) continue
      const pct = pctByComp.get(compKey(n(se.IDref_ecru), n(se.IDcolori_ecru), n(lot.IDcolori_fil))) ?? 0
      prix += (pct * (prixCommandeFil.get(n(lot.IDref_fil_commande)) ?? 0)) / 100
      marque(lot)
    }
    return { prix, complet, sansPrix }
  }

  /** Façon tricotage : le prix réel de la ligne sst, sinon le prix standard de
   *  la référence écru (le repli de la requête légataire). */
  function coutTricotage(se: Record<string, unknown>, refEcru: number): number {
    const idSrc = n(se.IDref_commande_source)
    if (prixLcs.has(idSrc)) return prixLcs.get(idSrc) as number
    return prixRefEcru.get(refEcru) ?? 0
  }

  // Forfaits d'ennoblissement (grille standard, tranche figée)
  const tranches = tte.filter((t) =>
    n(t.IDsous_traitant) === 0 && n(t.quantite_mini) <= TRANCHE_QUANTITE && n(t.quantite_maxi) >= TRANCHE_QUANTITE)
  const prixTraitement = new Map<number, number>()
  const prixTeinture = new Map<number, number>()
  for (const t of tranches) {
    const kt = n(t.IDtraitement); if (kt) prixTraitement.set(kt, (prixTraitement.get(kt) ?? 0) + n(t.prix))
    const kd = n(t.IDteinture); if (kd) prixTeinture.set(kd, (prixTeinture.get(kd) ?? 0) + n(t.prix))
  }
  const traitementsOfRefFini = new Map<number, number[]>()
  for (const r of trf) {
    const k = n(r.IDref_fini)
    const l = traitementsOfRefFini.get(k)
    if (l) l.push(n(r.IDtraitement)); else traitementsOfRefFini.set(k, [n(r.IDtraitement)])
  }

  const lignes: LigneBrute[] = []
  /** `brut × (1 − taux)` : l'expression de l'ancien accumulateur, inchangée. */
  const ligne = (
    type: TypeStock, tranche: string, poids: number, prixKg: number, brut: number, incomplete: boolean,
    ou: Pick<LigneBrute, 'id' | 'idmagasin' | 'idref' | 'idcoloris' | 'idfournisseur' | 'numero' | 'date' | 'lotsSansPrix' | 'idecru'>,
  ) => {
    const taux = BAREMES[type].bareme[tranche].taux
    lignes.push({ type, ...ou, poids, prixKg, brut, tranche, taux, net: brut * (1 - taux), incomplete })
  }
  /** `IDmagasin` / `IDMagasin` selon la table : la casse de la clé n'est pas sûre. */
  const magasinDe = (row: Record<string, unknown>) => n(pick(row, /^idmagasin$/i))
  const texte = (v: unknown) => String(v ?? '').trim()

  // ── 1. FIL
  for (const lot of sfil) {
    const kgLot = n(lot.stock)
    // Le fil confié (autres IDclient) est dans nos murs mais pas à notre bilan.
    if (kgLot <= 0 || n(lot.IDclient) !== CLIENT_ETM) continue
    const pu = prixCommandeFil.get(n(lot.IDref_fil_commande))
    const prixKg = pu != null && pu > 0 ? pu : prixCatalogueFil.get(n(lot.IDref_fil)) ?? 0
    const date = d8(lot.date_entree)
    const sansPrix = pu == null || pu <= 0
    ligne(
      'fil', bucketFil(refsElasthanne.has(n(lot.IDref_fil)), kgLot, date, asOf),
      kgLot, prixKg, kgLot * prixKg, sansPrix,
      {
        id: n(lot.IDstock_fil), idmagasin: magasinDe(lot), idref: n(lot.IDref_fil), idcoloris: n(lot.IDcolori_fil),
        idfournisseur: n(pick(lot, /^idfournisseur$/i)), numero: texte(lot.lot), date,
        lotsSansPrix: sansPrix ? [n(lot.IDstock_fil)] : [], idecru: 0,
      },
    )
  }

  // ── 2 & 3. TOMBÉ DE MÉTIER — écru encore en stock, scindé par l'affectation
  //
  // « en stock » = non expédié ET pas encore devenu un rouleau fini (règle ETM
  // de CLAUDE.md). Le partage dispo / en ennoblissement se fait sur
  // `IDref_commande_affectation` : une pièce affectée à un ennoblisseur est
  // partie en traitement. Ce n'est PAS le magasin — MATEL apparaît dans les
  // deux inventaires imprimés, donc le critère lui est orthogonal.
  const ecruConsomme = new Set<number>()
  for (const f of fini) { const s = n(f.IDstock_ecru); if (s > 0) ecruConsomme.add(s) }
  for (const se of ecru) {
    if (n(se.IDligne_expedition_ETM) !== 0) continue
    if (ecruConsomme.has(n(se.IDstock_ecru))) continue
    const poids = n(se.poids)
    const { prix: cf, complet, sansPrix } = coutFilEcru(se)
    // Un écru n'est pas encore ennobli : son coût est fil + façon tricotage.
    const prixKg = cf + coutTricotage(se, n(se.IDref_ecru))
    const date = d8(se.date_saisie)
    ligne(
      n(se.IDref_commande_affectation) !== 0 ? 'tm_en_cours' : 'tm_dispo',
      bucketPiece(n(se.second_choix) === 1, date, asOf), poids, prixKg, poids * prixKg, !complet,
      {
        id: n(se.IDstock_ecru), idmagasin: magasinDe(se), idref: n(se.IDref_ecru), idcoloris: n(se.IDcolori_ecru),
        idfournisseur: 0, numero: texte(se.numero), date, lotsSansPrix: sansPrix, idecru: 0,
      },
    )
  }

  // ── 4. FINI
  for (const roll of fini) {
    if (n(roll.IDligne_expedition) !== 0) continue
    if (n(roll.IDetat_stock_fini) !== ETAT_EN_STOCK) continue
    const se = ecruById.get(n(roll.IDstock_ecru))
    if (!se) continue
    const poids = n(se.poids)
    const { prix: cf, complet, sansPrix } = coutFilEcru(se)
    const ct = coutTricotage(se, refEcruOfFini.get(n(roll.IDref_fini)) ?? 0)
    let ce = prixLcs.get(n(roll.IDref_commande_source)) ?? 0
    if (!ce) {
      let traitements = 0
      for (const t of traitementsOfRefFini.get(n(roll.IDref_fini)) ?? []) traitements += prixTraitement.get(t) ?? 0
      ce = traitements + (prixTeinture.get(teintureOfColoris.get(n(roll.IDColoris)) ?? 0) ?? 0)
    }
    const date = d8(roll.date_saisie)
    // Le poids valorisé est celui de l'écru d'origine, comme sur l'état légataire.
    const prixKg = cf + ct + ce
    ligne(
      'fini', bucketPiece(n(roll.second_choix) === 1, date, asOf), poids, prixKg, poids * prixKg, !complet,
      {
        id: n(roll.IDstock_fini), idmagasin: magasinDe(roll), idref: n(roll.IDref_fini), idcoloris: n(roll.IDColoris),
        idfournisseur: 0, numero: texte(roll.numero), date, lotsSansPrix: sansPrix, idecru: n(roll.IDstock_ecru),
      },
    )
  }

  return lignes
}

// ── Le détail : les mêmes lignes, avec leurs libellés ─────────────────────

/** Magasin 0 = l'usine : pas de ligne `sous_traitant`. L'état d'inventaire a
 *  toujours imprimé « Ets Malterre ». */
export const MAGASIN_USINE = 'Ets Malterre'

/** YYYYMMDD → YYYY-MM-DD, `null` si la date manque. */
function iso(d: string): string | null {
  return /^\d{8}$/.test(d) && d !== '00000000' ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null
}

/** « REF - coloris » (CLAUDE.md § Conventions), ou la référence seule. */
function article(ref: string | undefined, coloris: string | undefined): string {
  const r = (ref ?? '').trim()
  const c = (coloris ?? '').trim()
  return r && c ? `${r} - ${c}` : r || c
}

/** La valorisation ET ses lignes libellées. Lit les libellés en PostgreSQL
 *  natif (noms de colonnes en minuscules) : sept petites tables de plus, que
 *  `valoriserStock` (appelé par les écrans finance) ne paie pas. */
export async function valoriserStockDetail(asOf: string = todayDigits()): Promise<ValorisationDetail> {
  const db = mpsPg()
  type Nom = { id: number; nom: string | null }
  const [brutes, refFil, colFil, frs, sst, refEcru, colEcru, refFini, colFini] = await Promise.all([
    calculerLignes(asOf),
    db<Nom[]>`SELECT idref_fil AS id, reference::text AS nom FROM ref_fil`,
    db<Nom[]>`SELECT idcolori_fil AS id, reference::text AS nom FROM colori_fil`,
    db<Nom[]>`SELECT idfournisseur AS id, nom::text AS nom FROM fournisseur`,
    db<Nom[]>`SELECT idsous_traitant AS id, nom::text AS nom FROM sous_traitant`,
    db<Nom[]>`SELECT idref_ecru AS id, reference::text AS nom FROM ref_ecru`,
    db<Nom[]>`SELECT idcolori_ecru AS id, reference::text AS nom FROM colori_ecru`,
    db<(Nom & { teinture: number })[]>`
      SELECT idref_fini AS id, reference::text AS nom, avec_teinture AS teinture FROM ref_fini`,
    db<Nom[]>`SELECT idref_fini_colori AS id, reference::text AS nom FROM ref_fini_colori`,
  ])
  const noms = (rows: readonly Nom[]) => new Map(rows.map((r) => [Number(r.id), (r.nom ?? '').trim()]))
  const nRefFil = noms(refFil), nColFil = noms(colFil), nFrs = noms(frs), nSst = noms(sst)
  const nRefEcru = noms(refEcru), nColEcru = noms(colEcru), nRefFini = noms(refFini), nColFini = noms(colFini)
  const teinture = new Map(refFini.map((r) => [Number(r.id), Number(r.teinture) || 0]))

  const coloris = (l: LigneBrute): string => {
    if (l.type === 'fil') return nColFil.get(l.idcoloris) ?? ''
    if (l.type !== 'fini') return nColEcru.get(l.idcoloris) ?? ''
    // Le coloris d'un fini se lit selon `avec_teinture` : un lavé (0) garde
    // celui de l'écru, un teint (1 / 2) a le sien (CLAUDE.md § polymorphism).
    return ((teinture.get(l.idref) ?? 0) === 0 ? nColEcru.get(l.idcoloris) : nColFini.get(l.idcoloris)) ?? ''
  }
  const reference = (l: LigneBrute): string =>
    article((l.type === 'fil' ? nRefFil : l.type === 'fini' ? nRefFini : nRefEcru).get(l.idref), coloris(l))

  // ── Ce que les contrôles de l'inventaire lisent en plus (rare : lu à part).
  const idsLots = [...new Set(brutes.flatMap((l) => l.lotsSansPrix))]
  const finisSansPoids = brutes.filter((l) => l.type === 'fini' && l.poids <= 0)
  const [lots, rouleaux, ecrus] = await Promise.all([
    idsLots.length === 0 ? [] : db<{ id: number; lot: string | null; idcommande: number | null }[]>`
      SELECT s.idstock_fil AS id, s.lot::text AS lot, c.idcommande_fil AS idcommande
      FROM stock_fil s LEFT JOIN ref_fil_commande c ON c.idref_fil_commande = s.idref_fil_commande
      WHERE s.idstock_fil IN ${db(idsLots)}`,
    finisSansPoids.length === 0 ? [] : db<{ id: number; poids: number | null }[]>`
      SELECT idstock_fini AS id, poids FROM stock_fini WHERE idstock_fini IN ${db(finisSansPoids.map((l) => l.id))}`,
    finisSansPoids.length === 0 ? [] : db<{ id: number; numero: string | null }[]>`
      SELECT idstock_ecru AS id, numero::text AS numero FROM stock_ecru
      WHERE idstock_ecru IN ${db(finisSansPoids.map((l) => l.idecru))}`,
  ])
  const lotDe = new Map(lots.map((r) => [Number(r.id), { id: Number(r.id), lot: (r.lot ?? '').trim(), idcommande: Number(r.idcommande) || 0 }]))
  const poidsRouleau = new Map(rouleaux.map((r) => [Number(r.id), Number(r.poids) || 0]))
  const numeroEcru = new Map(ecrus.map((r) => [Number(r.id), (r.numero ?? '').trim()]))
  const controle = (l: LigneBrute): ControleLigne => {
    const c: ControleLigne = {}
    if (!coloris(l).trim()) c.colorisIntrouvable = true
    if (l.lotsSansPrix.length > 0) {
      c.lots = l.lotsSansPrix.map((id) => lotDe.get(id) ?? { id, lot: '', idcommande: 0 })
    }
    if (l.type === 'fini' && l.poids <= 0) {
      c.origine = { idecru: l.idecru, numero: numeroEcru.get(l.idecru) ?? '', poidsRouleau: poidsRouleau.get(l.id) ?? 0 }
    }
    return c
  }

  const lignes = brutes.map((l): LigneValorisation => ({
    type: l.type,
    id: l.id,
    idmagasin: l.idmagasin,
    magasin: l.idmagasin === 0 ? MAGASIN_USINE : nSst.get(l.idmagasin) || `Magasin n° ${l.idmagasin}`,
    reference: reference(l),
    numero: l.numero,
    fournisseur: l.type === 'fil' ? nFrs.get(l.idfournisseur) || null : null,
    date: iso(l.date),
    poids: l.poids,
    prixKg: l.prixKg,
    brut: l.brut,
    tranche: l.tranche,
    trancheLabel: libelleTranche(l.type, l.tranche),
    taux: l.taux,
    net: l.net,
    incomplete: l.incomplete,
    controle: controle(l),
  }))
  return { valorisation: agreger(asOf, brutes), lignes }
}

// ── Cache ─────────────────────────────────────────────────────────────────
//
// `valoriserStock` lit une douzaine de tables en entier (stock_fini ~45 k
// lignes, stock_ecru, composition_ecru…). C'est acceptable pour un widget qu'on
// ouvre, pas pour deux endpoints finance appelés à chaque affichage d'écran.
// Le stock ne bouge pas à la seconde : 5 minutes de mémoïsation suffisent, et
// c'est le même ordre que le cache des détecteurs de notifications (60 s).

const TTL_MS = 5 * 60_000
let cache: { at: number; jour: string; data: ValorisationStock } | null = null

/** `valoriserStock()` mémoïsé. Le cache est invalidé au changement de JOUR en
 *  plus du TTL : les règles d'âge sont relatives à la date, donc un résultat
 *  calculé hier est faux aujourd'hui même s'il a moins de 5 minutes. */
export async function valoriserStockCache(): Promise<ValorisationStock> {
  const jour = todayDigits()
  if (cache && cache.jour === jour && Date.now() - cache.at < TTL_MS) return cache.data
  const data = await valoriserStock()
  cache = { at: Date.now(), jour, data }
  return data
}
