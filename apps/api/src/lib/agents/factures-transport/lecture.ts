// Agent « Transport » (Expe, slug factures-transport, Vincent 2026-12-10): the pure half of the
// reading. The prompt and strict JSON schema the model fills from the OCR text
// of a carrier's invoice, whatever the carrier, and the normalisation of what
// it returns into the shape Expe stores (lib/expe-factures.ts). No I/O here
// (tests: lecture.test.ts).
//
// The model only READS: it copies what is printed. Everything that compares
// (the grid of the day, our weight, the foot recomputed) is code, in
// lib/expe-factures.ts, so a remark can never claim a gap the figures do not
// show. Its `remarques` are what it noticed while reading (a line it could not
// read, a charge with no place in the schema, an avoir).
//
// Replaces the deterministic Mazet reader of 2026-12-08 (one reader per format
// does not scale: Vincent 2026-12-10).

import type { TarifLu } from './tarif.js'

export const FACTURE_TRANSPORT_PROMPT_V1 = `Tu es Tricobot, l'assistant de Malterre (ETS MALTERRE ou TRICOTAGE MALTERRE). Tu lis la facture d'un transporteur (messagerie, affrètement, express : Mazet, Cognard, DPD, Dachser…) adressée à Malterre, à partir de son texte OCR, et tu en recopies les données.

En-tête :
- transporteur : le nom de l'entreprise qui facture, tel qu'imprimé.
- type_document : "facture", ou "avoir" si le document est un avoir.
- numero : le numéro de la facture tel qu'imprimé, sans espace.
- date_facture, date_echeance : au format JJ/MM/AAAA, "" si absente.

lignes : une entrée par envoi facturé (un récépissé, une expédition), dans l'ordre, sur toutes les pages. Ignore les en-têtes de colonnes répétés et les sous-totaux.
- recepisse : le numéro de l'envoi chez le transporteur (récépissé, n° d'expédition, n° de colis, lettre de voiture), "" si absent.
- date : le jour de l'envoi tel qu'imprimé (JJ/MM ou JJ/MM/AAAA), "" si absent.
- destinataire : le nom du destinataire de l'envoi seul, "" si absent.
- departement : le département de livraison (2 chiffres, 3 pour l'outre-mer), tiré du code postal ou du "dépt" imprimé, "" si absent.
- localite : la ville de livraison, sans le département ni le code postal.
Beaucoup de factures réunissent le départ et l'arrivée dans une même colonne ("Expéditeur / Destinataire", "Dépt Localité") : le départ vient d'abord, l'arrivée ensuite. L'expéditeur est presque toujours Malterre, souvent tronqué par la largeur de la colonne ("TRICOTAGE MALTE", "ETS MALTERRE"), au départ de Moreuil (80) : ne le recopie jamais dans destinataire, departement ni localite. Exemple : "TRICOTAGE MALTE GANT MAILLE | 80 MOREUIL 60 MARGNY les COMPIE" donne destinataire "GANT MAILLE", departement "60", localite "MARGNY les COMPIE".
- poids_reel : le poids réel en kg (colonne Poids, Poids réel), null si absent.
- poids_taxe : le poids taxé en kg (Unités taxées, Poids taxé), null si absent.
- montant_ht : le montant HT de la ligne, null si absent.

Pied :
- total_transport : le total des envois avant surcharges (TOTAL DU TRAFIC, Total transport, Total prestations), null si absent.
- gasoil_libelle : le libellé de la surcharge gazole / carburant (ex. "Surcharge gasoil novembre"), "" si absente ; gasoil_taux : son taux en % ; gasoil_base : le montant sur lequel il s'applique ; gasoil_montant : son montant HT. null si absents.
- contributions : les autres frais ajoutés au pied (contribution, taxe, frais de dossier, éco-participation…), libellé et montant HT chacun.
- total_ht : la base HT totale ; tva : le montant de TVA ; total_ttc : le total TTC (ou net à payer). null si absents.

remarques : seulement ce que la personne qui vérifie doit regarder sur le PDF parce que tu n'as pas pu le recopier sûrement, une phrase courte chacune, en la tutoyant. Seuls cas : une ligne, un poids ou un montant illisible ; un frais facturé qui n'entre dans aucune case ci-dessus ; un document qui est un avoir ; une page qui semble manquer. Jamais de commentaire sur ce qui est normal (les contributions et le gasoil au pied, le format des dates, un nom ou une ville tronqués par la largeur d'une colonne, la présentation). Vide dans presque tous les cas.

Nombres : décimaux avec un point (la virgule française convertie, les espaces des milliers retirés), sans unité.
Ne calcule rien, ne devine rien : recopie ce qui est imprimé. Réponds uniquement avec le JSON.`

const nombre = { type: ['number', 'null'] } as const

export const FACTURE_TRANSPORT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    transporteur: { type: 'string' },
    type_document: { type: 'string', enum: ['facture', 'avoir'] },
    numero: { type: 'string' },
    date_facture: { type: 'string' },
    date_echeance: { type: 'string' },
    lignes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          recepisse: { type: 'string' },
          date: { type: 'string' },
          destinataire: { type: 'string' },
          departement: { type: 'string' },
          localite: { type: 'string' },
          poids_reel: nombre,
          poids_taxe: nombre,
          montant_ht: nombre,
        },
        required: ['recepisse', 'date', 'destinataire', 'departement', 'localite', 'poids_reel', 'poids_taxe', 'montant_ht'],
      },
    },
    total_transport: nombre,
    gasoil_libelle: { type: 'string' },
    gasoil_taux: nombre,
    gasoil_base: nombre,
    gasoil_montant: nombre,
    contributions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { libelle: { type: 'string' }, montant: nombre },
        required: ['libelle', 'montant'],
      },
    },
    total_ht: nombre,
    tva: nombre,
    total_ttc: nombre,
    remarques: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'transporteur', 'type_document', 'numero', 'date_facture', 'date_echeance', 'lignes', 'total_transport', 'gasoil_libelle',
    'gasoil_taux', 'gasoil_base', 'gasoil_montant', 'contributions', 'total_ht', 'tva', 'total_ttc', 'remarques',
  ],
} as const

export interface LigneLue {
  /** v2: what was read in the tariff for it (tarif.ts), absent without. */
  tarif?: TarifLu | null
  recepisse: string
  /** 'YYYY-MM-DD', null when unreadable. */
  jour: string | null
  destinataire: string
  departement: string
  localite: string
  poids_reel: number | null
  poids_taxe: number | null
  montant_ht: number | null
}

/** An invoice as read, in the shape Expe stores. */
export interface FactureLue {
  /** Who read it: 'tricobot' (this agent); 'mazet' on the invoices of the
   *  deterministic reader (2026-12-08 to 2026-12-10). */
  lecteur: string
  transporteur: string
  avoir: boolean
  numero: string
  date_facture: string | null
  echeance: string | null
  lignes: LigneLue[]
  total_transport: number | null
  gasoil: { libelle: string; taux: number | null; base: number | null; montant: number | null } | null
  contributions: { libelle: string; montant: number }[]
  total_ht: number | null
  tva: number | null
  total_ttc: number | null
  remarques: string[]
}

// ── Normalisation ────────────────────────────────────────

function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v !== 'string') return null
  const s = v.replace(/[\s €%]|kg/gi, '').replace(',', '.')
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null
}

const txt = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')

const iso = (a: number, m: number, j: number) => `${a}-${String(m).padStart(2, '0')}-${String(j).padStart(2, '0')}`

/** « 30/11/2026 » → « 2026-11-30 »; anything else → null. */
export function dateIso(s: string): string | null {
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s.trim())
  if (!m) return null
  const j = Number(m[1])
  const mo = Number(m[2])
  if (mo < 1 || mo > 12 || j < 1 || j > 31) return null
  return iso(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), mo, j)
}

/** A line's day: as printed with its year, else « dd/mm » in the year of the
 *  invoice (the year before when its month is after the invoice's: a
 *  December shipment on a January invoice). */
export function jourLigne(s: string, dateFacture: string | null): string | null {
  const complet = dateIso(s)
  if (complet) return complet
  const m = /^(\d{1,2})[/.-](\d{1,2})$/.exec(s.trim())
  if (!m) return null
  const j = Number(m[1])
  const mo = Number(m[2])
  if (mo < 1 || mo > 12 || j < 1 || j > 31) return null
  const annee = Number((dateFacture ?? '').slice(0, 4)) || new Date().getFullYear()
  const moisFacture = Number((dateFacture ?? '').slice(5, 7)) || 12
  return iso(mo > moisFacture ? annee - 1 : annee, mo, j)
}

/** The département: two or three figures; a postcode gives its first two
 *  (three for the DOM, 97x). */
export function departement(s: string): string {
  const d = s.replace(/\s/g, '')
  if (/^\d{5}$/.test(d)) return d.startsWith('97') ? d.slice(0, 3) : d.slice(0, 2)
  if (/^\d{2,3}$/.test(d)) return d
  if (/^2[AB]$/i.test(d)) return d.toUpperCase()
  return ''
}

/** What the model returned, in Expe's shape. Pure. */
export function normaliserFacture(data: unknown): FactureLue {
  const d = (data ?? {}) as Record<string, unknown>
  const dateFacture = dateIso(txt(d.date_facture))
  const lignes = (Array.isArray(d.lignes) ? d.lignes : [])
    .map((l) => {
      const r = (l ?? {}) as Record<string, unknown>
      return {
        recepisse: txt(r.recepisse).replace(/\s+/g, ''),
        jour: jourLigne(txt(r.date), dateFacture),
        destinataire: txt(r.destinataire),
        departement: departement(txt(r.departement)),
        localite: txt(r.localite),
        poids_reel: num(r.poids_reel),
        poids_taxe: num(r.poids_taxe),
        montant_ht: num(r.montant_ht),
      } satisfies LigneLue
    })
    // A sub-total the model kept anyway: nothing but an amount, or nothing.
    .filter((l) => l.recepisse !== '' || l.destinataire !== '' || l.jour !== null)
  const gasoil = {
    libelle: txt(d.gasoil_libelle), taux: num(d.gasoil_taux), base: num(d.gasoil_base), montant: num(d.gasoil_montant),
  }
  const contributions = (Array.isArray(d.contributions) ? d.contributions : [])
    .map((c) => ({ libelle: txt((c as Record<string, unknown>)?.libelle), montant: num((c as Record<string, unknown>)?.montant) }))
    .filter((c): c is { libelle: string; montant: number } => c.libelle !== '' && c.montant !== null)
  return {
    lecteur: 'tricobot',
    transporteur: txt(d.transporteur),
    avoir: d.type_document === 'avoir',
    numero: txt(d.numero).replace(/\s+/g, ''),
    date_facture: dateFacture,
    echeance: dateIso(txt(d.date_echeance)),
    lignes,
    total_transport: num(d.total_transport),
    gasoil: gasoil.libelle || gasoil.montant !== null ? gasoil : null,
    contributions,
    total_ht: num(d.total_ht),
    tva: num(d.tva),
    total_ttc: num(d.total_ttc),
    remarques: (Array.isArray(d.remarques) ? d.remarques : []).map(txt).filter(Boolean).slice(0, 10),
  }
}

// ── What a person corrected ──────────────────────────────

/** The invoice as it stands, in the fields the reading wrote. */
export type FactureActuelle = Pick<
  FactureLue, 'numero' | 'date_facture' | 'echeance' | 'total_transport' | 'contributions' | 'total_ht' | 'tva' | 'total_ttc' | 'lignes'
> & { gasoil_taux: number | null; gasoil_base: number | null; gasoil_montant: number | null }

const vu = (v: string | number | null) => (v === null || v === '' ? '∅' : typeof v === 'number' ? String(v).replace('.', ',') : v)
const pareil = (a: string | number | null, b: string | number | null) =>
  typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.005 : (a ?? '') === (b ?? '')

/** What a person changed in what Tricobot read, one line each (« Ligne
 *  65478637 poids réel 175 → 180 »): the échec's corrections. Pure. */
export function corrections(lue: FactureLue, actuelle: FactureActuelle): string[] {
  const out: string[] = []
  const tete: Array<[string, string | number | null, string | number | null]> = [
    ['numéro', lue.numero, actuelle.numero],
    ['date', lue.date_facture, actuelle.date_facture],
    ['échéance', lue.echeance, actuelle.echeance],
    ['total du transport', lue.total_transport, actuelle.total_transport],
    ['taux gasoil', lue.gasoil?.taux ?? null, actuelle.gasoil_taux],
    ['base gasoil', lue.gasoil?.base ?? null, actuelle.gasoil_base],
    ['gasoil', lue.gasoil?.montant ?? null, actuelle.gasoil_montant],
    ['total HT', lue.total_ht, actuelle.total_ht],
    ['TVA', lue.tva, actuelle.tva],
    ['total TTC', lue.total_ttc, actuelle.total_ttc],
  ]
  for (const [quoi, a, b] of tete) if (!pareil(a, b)) out.push(`${quoi[0].toUpperCase()}${quoi.slice(1)} ${vu(a)} → ${vu(b)}`)
  const somme = (cs: readonly { montant: number }[]) => Math.round(cs.reduce((n, c) => n + c.montant, 0) * 100) / 100
  if (lue.contributions.length !== actuelle.contributions.length || !pareil(somme(lue.contributions), somme(actuelle.contributions))) {
    out.push(`Contributions ${lue.contributions.length} (${vu(somme(lue.contributions))} €) → ${actuelle.contributions.length} (${vu(somme(actuelle.contributions))} €)`)
  }
  // A line is the same line by its récépissé; one whose récépissé was corrected
  // is the line at the same place, when that one matches no récépissé read.
  const lus = new Set(lue.lignes.map((l) => l.recepisse).filter(Boolean))
  const prises = new Set<number>()
  for (const [i, l] of lue.lignes.entries()) {
    let j = l.recepisse ? actuelle.lignes.findIndex((x, k) => !prises.has(k) && x.recepisse === l.recepisse) : -1
    if (j < 0 && i < actuelle.lignes.length && !prises.has(i) && !lus.has(actuelle.lignes[i].recepisse)) j = i
    const nom = `Ligne ${l.recepisse || i + 1}`
    if (j < 0) { out.push(`${nom} retirée`); continue }
    prises.add(j)
    const a = actuelle.lignes[j]
    const champs: Array<[string, Exclude<keyof LigneLue, 'tarif'>]> = [
      ['récépissé', 'recepisse'], ['jour', 'jour'], ['destinataire', 'destinataire'], ['département', 'departement'],
      ['localité', 'localite'], ['poids réel', 'poids_reel'], ['poids taxé', 'poids_taxe'], ['montant', 'montant_ht'],
    ]
    for (const [quoi, c] of champs) if (!pareil(l[c], a[c])) out.push(`${nom} ${quoi} ${vu(l[c])} → ${vu(a[c])}`)
  }
  for (const [k, a] of actuelle.lignes.entries()) if (!prises.has(k)) out.push(`Ligne ${a.recepisse || k + 1} ajoutée`)
  return out
}
