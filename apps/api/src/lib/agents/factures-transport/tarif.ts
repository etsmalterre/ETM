// Agent « Transport » (slug factures-transport) v2 (Vincent 2026-12-10): the price of each
// invoice line read in the carrier's TARIFF, the document valid on the line's
// day (Expe › Transporteurs › Tarif, lib/expe-tarifs.ts). The pure half: the
// prompt, the strict schema, the grouping of lines by document and the
// computation. No I/O here (tests: tarif.test.ts).
//
// The split of the work (« reading is the model's, checking is code »):
//   - the model finds, for each line, the UNIT price in the tariff and cites
//     the box it took it from (« Mazet 2027, dépt 60, tranche 100-199 kg :
//     38,59 € / 100 kg »), with the rule it read for the weight (rounded up
//     to 10 kg, a minimum), or says it found none;
//   - the code multiplies (`prixDeLigne`), and lib/expe-factures.ts compares
//     with what was billed, adds the gasoil and the totals.
// The model is never given what the line was billed: it would look for it.

/** The tariff prompt of v2 (`promptsProfils.tarif` of the version). */
export const TARIF_PROMPT_V1 = `Tu es Tricobot, l'assistant de Malterre. Tu as sous les yeux le TARIF d'un transporteur (le texte de son document : grille au poids par département, prix au rack, à la palette, au mètre de plancher, conditions) et des lignes de sa facture (un envoi chacune : jour, département et ville de livraison, poids). Pour chaque ligne, tu trouves dans le tarif le prix UNITAIRE qui s'applique et tu cites la case d'où tu le tires.

Pour chaque ligne (son "index") :
- trouve : true si le tarif donne un prix pour cet envoi, false sinon (département absent, poids hors grille, tarif au devis, document illisible).
- document : le libellé du tarif où tu as lu le prix, tel qu'il t'est donné.
- ligne_tarif : la ligne du tarif d'où tu tires le prix, recopiée telle quelle depuis son début (pour une grille par département, la ligne qui COMMENCE par le numéro du département de la ligne de facture, ex. "A=60 | B=Oise | C=25.36 | …"), "" si aucune. Vérifie que son département est bien celui de la ligne de facture avant de lire le prix.
- colonne : l'intitulé de la colonne d'où tu tires le prix, recopié de la ligne d'en-tête avec sa lettre (ex. "M=100 à 199 Kg"), "" si aucune. Dans un tableur, chaque case porte la lettre de sa colonne : le prix est la case de ligne_tarif qui porte la MÊME lettre que l'en-tête choisi.
- case : où est le prix, en une phrase courte, assez précise pour que la personne le retrouve : la feuille ou la page, la ligne (département, zone), la colonne (tranche de poids, nombre de palettes). Exemple : "Mazet 2027, dépt 60 Oise, tranche 100-199 kg : 38,59 € / 100 kg".
- prix : le prix unitaire en € HT, tel qu'imprimé dans la case : dans ligne_tarif, la valeur de la colonne choisie. null si non trouvé.
- unite : "forfait" (le prix est celui de l'envoi entier, ex. une tranche de 0 à 9 kg), "cent_kg" (prix aux 100 kg), "kg" (prix au kg), "unite" (prix par palette, rack, colis, mètre de plancher).
- poids : "reel" ou "taxe", le poids de la ligne auquel le tarif s'applique ("reel" si le tarif ne dit rien).
- arrondi_kg : si le tarif dit que le poids est arrondi à la dizaine (ou à la centaine) supérieure avant de choisir la tranche et de multiplier, le pas en kg (10, 100) ; null sinon.
- minimum : le minimum de perception de l'envoi en € HT si le tarif en impose un, null sinon.
- quantite : pour "unite" seulement, le nombre d'unités facturées si la ligne le dit, null sinon.

Pour choisir la tranche de poids : applique d'abord l'arrondi que dit le tarif, puis prends la tranche qui contient ce poids (ex. 195 kg arrondi à 200 kg : tranche 200-299 kg). Une ville en "haute montagne", "île" ou "zone excentrée" prend la ligne ou la majoration que le tarif prévoit pour elle, si le tarif en a une.
Ne fais aucune multiplication, ne calcule aucun total : le code le fait. Ne devine jamais un prix : si la case n'existe pas, trouve = false et case dit pourquoi en quelques mots.
Nombres décimaux avec un point. Réponds uniquement avec le JSON, une entrée par ligne donnée.`

const nombre = { type: ['number', 'null'] } as const

export const TARIF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    lignes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          index: { type: 'integer' },
          trouve: { type: 'boolean' },
          document: { type: 'string' },
          ligne_tarif: { type: 'string' },
          colonne: { type: 'string' },
          case: { type: 'string' },
          prix: nombre,
          unite: { type: 'string', enum: ['forfait', 'cent_kg', 'kg', 'unite'] },
          poids: { type: 'string', enum: ['reel', 'taxe'] },
          arrondi_kg: nombre,
          minimum: nombre,
          quantite: nombre,
        },
        required: ['index', 'trouve', 'document', 'ligne_tarif', 'colonne', 'case', 'prix', 'unite', 'poids', 'arrondi_kg', 'minimum', 'quantite'],
      },
    },
  },
  required: ['lignes'],
} as const

export type UniteTarif = 'forfait' | 'cent_kg' | 'kg' | 'unite'

/** What the model read in the tariff for one line (stored on the line,
 *  transporteur_facture_ligne.tarif_lu). */
export interface TarifLu {
  /** The tariff document (transporteur_tarif.id) it was given. */
  idtarif: number | null
  document: string
  trouve: boolean
  case: string
  prix: number | null
  unite: UniteTarif
  poids: 'reel' | 'taxe'
  arrondi_kg: number | null
  minimum: number | null
  quantite: number | null
}

const arrondi2 = (n: number) => Math.round(n * 100) / 100

const euroFr = (n: number) => `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
const kgFr = (n: number) => `${n.toLocaleString('fr-FR')} kg`

/** The multiplication of prixDeLigne written out for a person to check it at a
 *  glance (Vincent 2026-12-11): « 180 kg (175 kg arrondis à 10 kg) × 36,79 € /
 *  100 kg = 66,22 € ». null when there is no price. Pure. */
export function calculDeLigne(t: TarifLu | null, l: { poids_reel: number | null; poids_taxe: number | null }): string | null {
  if (!t || !t.trouve || t.prix === null) return null
  let formule: string
  let brut: number
  if (t.unite === 'forfait') { formule = `Forfait`; brut = t.prix }
  else if (t.unite === 'unite') { const q = t.quantite ?? 1; formule = `${q} × ${euroFr(t.prix)}`; brut = t.prix * q }
  else {
    const base = t.poids === 'taxe' ? (l.poids_taxe ?? l.poids_reel) : l.poids_reel
    if (base === null || !(base > 0)) return null
    const pas = t.arrondi_kg && t.arrondi_kg > 0 ? t.arrondi_kg : null
    const poids = pas ? Math.ceil(base / pas - 1e-9) * pas : base
    const quoi = poids !== base ? `${kgFr(poids)} (${kgFr(base)} arrondis à ${kgFr(pas!)})` : kgFr(poids)
    formule = t.unite === 'cent_kg' ? `${quoi} × ${euroFr(t.prix)} / 100 kg` : `${quoi} × ${euroFr(t.prix)} / kg`
    brut = t.unite === 'cent_kg' ? (poids / 100) * t.prix : poids * t.prix
  }
  brut = arrondi2(brut)
  if (t.minimum !== null && brut < t.minimum) return `${formule} = ${euroFr(brut)}, sous le minimum : ${euroFr(t.minimum)}`
  return `${formule} = ${euroFr(brut)}`
}

/** The price of a line from what was read in the tariff: the code's
 *  multiplication. null when nothing was found or a figure misses. Pure. */
export function prixDeLigne(t: TarifLu | null, l: { poids_reel: number | null; poids_taxe: number | null }): number | null {
  if (!t || !t.trouve || t.prix === null) return null
  let montant: number
  if (t.unite === 'forfait') montant = t.prix
  else if (t.unite === 'unite') montant = t.prix * (t.quantite ?? 1)
  else {
    const base = t.poids === 'taxe' ? (l.poids_taxe ?? l.poids_reel) : l.poids_reel
    if (base === null || !(base > 0)) return null
    const pas = t.arrondi_kg && t.arrondi_kg > 0 ? t.arrondi_kg : null
    const poids = pas ? Math.ceil(base / pas - 1e-9) * pas : base
    montant = t.unite === 'cent_kg' ? (poids / 100) * t.prix : poids * t.prix
  }
  if (t.minimum !== null && montant < t.minimum) montant = t.minimum
  return arrondi2(montant)
}

/** The lines of an invoice grouped by the documents valid on their day (one
 *  model call per group; lines with no document, none). Pure. */
export function groupesParTarif<L extends { jour: string | null }, T extends { id: number }>(
  lignes: readonly L[], tarifsDuJour: (jour: string | null) => T[],
): Array<{ tarifs: T[]; indices: number[] }> {
  const groupes = new Map<string, { tarifs: T[]; indices: number[] }>()
  lignes.forEach((l, i) => {
    const tarifs = tarifsDuJour(l.jour)
    if (tarifs.length === 0) return
    const cle = tarifs.map((t) => t.id).join(',')
    const g = groupes.get(cle) ?? { tarifs, indices: [] }
    g.indices.push(i)
    groupes.set(cle, g)
  })
  return [...groupes.values()]
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const UNITES: readonly UniteTarif[] = ['forfait', 'cent_kg', 'kg', 'unite']

/** What the model returned, by line index (only the indices it was given).
 *  `idtarif`: the document whose wording it cites, else the only one. Pure. */
export function normaliserTarifs(
  data: unknown, indices: readonly number[], tarifs: ReadonlyArray<{ id: number; libelle: string }>,
): Map<number, TarifLu> {
  const out = new Map<number, TarifLu>()
  const permis = new Set(indices)
  const lignes = Array.isArray((data as { lignes?: unknown })?.lignes) ? (data as { lignes: unknown[] }).lignes : []
  for (const brut of lignes) {
    const r = (brut ?? {}) as Record<string, unknown>
    const index = typeof r.index === 'number' ? r.index : NaN
    if (!permis.has(index) || out.has(index)) continue
    const document = typeof r.document === 'string' ? r.document.trim() : ''
    const cite = tarifs.find((t) => t.libelle && document.toLowerCase().includes(t.libelle.toLowerCase()))
    const prix = num(r.prix)
    out.set(index, {
      idtarif: cite?.id ?? (tarifs.length === 1 ? tarifs[0].id : null),
      document,
      trouve: r.trouve === true && prix !== null,
      case: typeof r.case === 'string' ? r.case.replace(/\s+/g, ' ').trim().slice(0, 300) : '',
      prix,
      unite: UNITES.includes(r.unite as UniteTarif) ? (r.unite as UniteTarif) : 'forfait',
      poids: r.poids === 'taxe' ? 'taxe' : 'reel',
      arrondi_kg: num(r.arrondi_kg),
      minimum: num(r.minimum),
      quantite: num(r.quantite),
    })
  }
  return out
}

/** The user message of one call: the documents, then the lines (never their amount). */
export function messageTarif(
  transporteur: string,
  tarifs: ReadonlyArray<{ libelle: string; periode: string; texte: string }>,
  lignes: ReadonlyArray<{ index: number; jour: string | null; destinataire: string; departement: string; localite: string; poids_reel: number | null; poids_taxe: number | null }>,
): string {
  const docs = tarifs.map((t) => `### Tarif « ${t.libelle} » (${t.periode})\n\n${t.texte}`).join('\n\n')
  const ls = lignes.map((l) => JSON.stringify({
    index: l.index, jour: l.jour, destinataire: l.destinataire, departement: l.departement, localite: l.localite,
    poids_reel: l.poids_reel, poids_taxe: l.poids_taxe,
  })).join('\n')
  return `Transporteur : ${transporteur}.\n\n${docs}\n\n### Lignes de la facture\n\n${ls}`
}
