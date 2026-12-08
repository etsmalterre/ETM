// Tricobot's reader of Mazet's invoices (Expe › Transporteurs › Factures;
// Vincent 2026-12-08). Deterministic, no AI: Mazet's PDF is clean text, read
// by its positions (pdf.js through `unpdf`), since its plain text glues the
// columns together (« 17502/11 » = 175 kg, the 2nd of November).
//
// Called on the drop of a PDF (lib/expe-factures.ts). An automate on the mail
// facturation@mazet.fr, then maybe an agent, will call the same reader. A PDF
// it does not recognise gives null: Tricobot says so and the invoice is typed.
//
// The layout read (invoice 61118041 of 2026-11-30, Mazet Messagerie Roye):
//   - head: « Date », « Facture N° » titles, their values on the row below;
//   - a line = a row with the day « dd/mm » at the far left and the
//     8-digit « Récépissé », its figures under the column titles « Poids réel »,
//     « Unités taxées » (« 180 kg »), « Total HT »; the next row holds the
//     destinataire and « dépt localité »;
//   - foot: « TOTAL DU TRAFIC … » (the transport), « Surcharge gasoil <mois>
//     (Taux pour la distribution : 32.11% sur 315.64 ) », the « Contribution »
//     rows, « Base HT / Taux / TVA / TOTAL TTC », « ECHEANCE : dd/mm/yyyy ».

import { extractText, getDocumentProxy } from 'unpdf'

/** One piece of text of the PDF, at its position (points, y upwards). */
export interface ItemPdf { x: number; y: number; s: string; page: number }

export interface LigneLue {
  recepisse: string
  /** 'YYYY-MM-DD' */
  jour: string
  destinataire: string
  departement: string
  localite: string
  poids_reel: number | null
  poids_taxe: number | null
  montant_ht: number | null
}

export interface FactureLue {
  lecteur: 'mazet'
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
}

/** Every text item of a PDF, page by page. */
export async function itemsDuPdf(contenu: Uint8Array): Promise<ItemPdf[]> {
  const pdf = await getDocumentProxy(new Uint8Array(contenu))
  const items: ItemPdf[] = []
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p)
    const c = await page.getTextContent()
    for (const i of c.items as { str?: string; transform?: number[] }[]) {
      const s = (i.str ?? '').replace(/\s+/g, ' ').trim()
      if (s && i.transform) items.push({ x: i.transform[4], y: i.transform[5], s, page: p })
    }
  }
  return items
}

/** The whole text, to say what a PDF is when no reader knows it. */
export async function texteDuPdf(contenu: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(contenu))
  const { text } = await extractText(pdf, { mergePages: true })
  return String(text)
}

const montant = (s: string): number | null => {
  const m = s.replace(/\s|€/g, '').match(/^-?\d+(?:[.,]\d{1,2})?$/)
  return m ? Number(m[0].replace(',', '.')) : null
}
const jourIso = (d: string) => { const [j, m, a] = d.split('/'); return `${a}-${m}-${j}` }

/** Items on the same row as `y` (pdf rows wobble by a point or so). */
const rangee = (items: readonly ItemPdf[], it: ItemPdf, tol = 2) =>
  items.filter((o) => o.page === it.page && Math.abs(o.y - it.y) <= tol).sort((a, b) => a.x - b.x)

/** The item closest in x to `x` among `xs`. */
const auPlusPres = (xs: readonly ItemPdf[], x: number) =>
  xs.reduce<ItemPdf | null>((best, o) => (best === null || Math.abs(o.x - x) < Math.abs(best.x - x) ? o : best), null)

/** True when the items look like a Mazet invoice. */
export function estFactureMazet(items: readonly ItemPdf[]): boolean {
  const t = items.map((i) => i.s).join(' ')
  return /MAZET/i.test(t) && /Récépissé/i.test(t) && /Unités/i.test(t) && /Facture N°/i.test(t)
}

/** A Mazet invoice read from its items, null when it is not one. Pure. */
export function lireFactureMazet(items: readonly ItemPdf[]): FactureLue | null {
  if (!estFactureMazet(items)) return null

  // Head: the row of values under « Facture N° ».
  const titreNumero = items.find((i) => i.s === 'Facture N°')
  let numero = ''
  let dateFacture: string | null = null
  if (titreNumero) {
    const dessous = items
      .filter((i) => i.page === titreNumero.page && i.y < titreNumero.y && i.y > titreNumero.y - 30)
    numero = auPlusPres(dessous.filter((i) => /^\d{6,12}$/.test(i.s)), titreNumero.x)?.s ?? ''
    const d = dessous.find((i) => /^\d{2}\/\d{2}\/\d{4}$/.test(i.s))
    dateFacture = d ? jourIso(d.s) : null
  }
  const echeanceTexte = items.map((i) => i.s).join(' ').match(/ECHEANCE\s*:\s*(\d{2}\/\d{2}\/\d{4})/i)
  const annee = Number((dateFacture ?? '').slice(0, 4)) || new Date().getFullYear()
  const moisFacture = Number((dateFacture ?? '').slice(5, 7)) || 12

  // The columns of the lines, by their titles.
  const titre = (re: RegExp) => items.find((i) => re.test(i.s))
  const colPoids = titre(/^Poids$/)
  const colUnites = titre(/^Unités$/)
  const colTotal = titre(/^Total HT$/)

  const lignes: LigneLue[] = []
  const departs = items.filter((i) => /^\d{2}\/\d{2}$/.test(i.s) && i.x < 50)
  for (const jour of departs) {
    const r = rangee(items, jour)
    const recepisse = r.find((i) => /^\d{7,10}$/.test(i.s))
    if (!recepisse) continue
    const nombres = r.filter((i) => i.x > recepisse.x + 100)
    const poids = colPoids ? auPlusPres(nombres.filter((i) => /^\d+(?:[.,]\d+)?$/.test(i.s) && Math.abs(i.x - colPoids.x) < 25), colPoids.x) : null
    const unites = colUnites ? auPlusPres(nombres.filter((i) => /kg$/i.test(i.s)), colUnites.x) : null
    const total = colTotal ? auPlusPres(nombres.filter((i) => montant(i.s) !== null && /[.,]\d{2}$/.test(i.s)), colTotal.x) : null
    // The destinataire's row: the next one down, under the expéditeur.
    const suivante = items
      .filter((i) => i.page === jour.page && i.y < jour.y - 2 && i.y > jour.y - 16)
      .sort((a, b) => a.x - b.x)
    const destinataire = suivante.find((i) => Math.abs(i.x - 125) < 30)?.s ?? ''
    const lieu = suivante.find((i) => /^\d{2,3}\s/.test(i.s))?.s ?? ''
    const [dd, mm] = jour.s.split('/').map(Number)
    const an = mm > moisFacture ? annee - 1 : annee
    lignes.push({
      recepisse: recepisse.s,
      jour: `${an}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`,
      destinataire,
      departement: lieu.match(/^(\d{2,3})\s/)?.[1] ?? '',
      localite: lieu.replace(/^\d{2,3}\s+/, ''),
      poids_reel: poids ? Number(poids.s.replace(',', '.')) : null,
      poids_taxe: unites ? Number(unites.s.replace(/kg/i, '').trim().replace(',', '.')) : null,
      montant_ht: total ? montant(total.s) : null,
    })
  }

  // Foot: a label and the amount at the far right of its row.
  const montantDeRangee = (it: ItemPdf) => {
    const r = rangee(items, it).filter((o) => o.x > it.x && montant(o.s) !== null && /[.,]\d{2}$/.test(o.s))
    return r.length ? montant(r[r.length - 1].s) : null
  }
  const trafic = items.find((i) => /^TOTAL DU TRAFIC/i.test(i.s))
  const ligneGasoil = items.find((i) => /^Surcharge gasoil/i.test(i.s))
  let gasoil: FactureLue['gasoil'] = null
  if (ligneGasoil) {
    const m = ligneGasoil.s.match(/([\d.,]+)\s*%\s*sur\s*([\d.,]+)/i)
    gasoil = {
      libelle: ligneGasoil.s.replace(/\s*\(.*$/, '').trim(),
      taux: m ? Number(m[1].replace(',', '.')) : null,
      base: m ? Number(m[2].replace(',', '.')) : null,
      montant: montantDeRangee(ligneGasoil),
    }
  }
  const contributions = items
    .filter((i) => /Contribution/i.test(i.s) && i.s.length < 60)
    .map((i) => ({ libelle: i.s.replace(/\s+/g, ' ').trim(), montant: montantDeRangee(i) }))
    .filter((c): c is { libelle: string; montant: number } => c.montant !== null)

  // « Base HT / Taux / TVA / TOTAL TTC »: the values just below their titles.
  const sous = (re: RegExp) => {
    const t = titre(re)
    if (!t) return null
    const v = auPlusPres(items.filter((i) => i.page === t.page && i.y < t.y && i.y > t.y - 35 && montant(i.s) !== null && /[.,]\d{2}/.test(i.s)), t.x)
    return v ? montant(v.s) : null
  }

  return {
    lecteur: 'mazet',
    numero,
    date_facture: dateFacture,
    echeance: echeanceTexte ? jourIso(echeanceTexte[1]) : null,
    lignes,
    total_transport: trafic ? montantDeRangee(trafic) : null,
    gasoil,
    contributions,
    total_ht: sous(/^Base HT$/),
    tva: sous(/^TVA$/),
    total_ttc: sous(/^TOTAL TTC$/),
  }
}
