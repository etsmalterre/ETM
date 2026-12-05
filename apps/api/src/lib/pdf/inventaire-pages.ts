// Pagination of the inventory documents (InventairePdf.tsx), computed here
// instead of left to @react-pdf.
//
// WHY: the paginator of @react-pdf lays the rest of the flow out again at
// every page it cuts, so its cost grows with the SQUARE of the row count.
// Measured 2026-12-05 on the dev stock: 16 s for the fini (1 476 rows, 59
// pages), 27 s for one PDF per état, and a render is synchronous CPU work:
// the MPS API would answer nobody meanwhile (ETM, TRM, the atelier phones,
// the TRS collector). With one logical Page per sheet the paginator has
// nothing to cut and the render is linear.
//
// So every block has a KNOWN height (the constants below are the ones the
// styles of InventairePdf.tsx use), and a row that will wrap is given the
// room for its lines from an estimate of its text width, on the generous
// side. If a row still came out taller than planned, @react-pdf would carry
// the overflow onto one more sheet: an ugly page, never a lost line.
// `InventairePdf.test.ts` renders a document and checks that the sheets
// printed are the sheets planned.

import { parMagasin, sommer, type DocInventaire, type LigneInventaire, type Montants } from '../inventaire.js'

// ── Geometry, in points ──────────────────────────────────

/** A4 landscape. */
const PAGE_HAUTEUR = 595.28
const PAGE_LARGEUR = 841.89
/** MalterreDocument: header band, bottom reserve, horizontal gutters. */
const EN_TETE_DOCUMENT = 96
const PIED_DOCUMENT = 80
const GOUTTIERE = 36
/** Gap under the header band: `contentPaddingTop` on the first sheet,
 *  HEADER_PAGE_PADDING_TOP − HEADER_HEIGHT on the others. */
export const MARGE_HAUT_PREMIERE = 14
const MARGE_HAUT_SUIVANTES = 10
/** Never plan a sheet to the last point. */
const SECURITE = 6

/** The band of the first sheet: three figures and the rules. */
export const BANDE_HAUTEUR = 96
/** A magasin's name and the column header. */
export const EN_TETE_MAGASIN = { margeHaut: 12, nom: 16, colonnes: 20 } as const
const EN_TETE_HAUTEUR = EN_TETE_MAGASIN.margeHaut + EN_TETE_MAGASIN.nom + EN_TETE_MAGASIN.colonnes
/** A row of one text line, and what each further line adds (8 pt × 1,2). */
export const LIGNE_HAUTEUR = 14
export const POLICE_LIGNE = 8
const INTERLIGNE = POLICE_LIGNE * 1.2
export const SOUS_TOTAL_HAUTEUR = 17
/** The grand total (its top margin included) and the note under it. */
export const TOTAL = { margeHaut: 14, hauteur: 26, note: 16 } as const

const HAUTEUR_PREMIERE =
  PAGE_HAUTEUR - EN_TETE_DOCUMENT - MARGE_HAUT_PREMIERE - PIED_DOCUMENT - BANDE_HAUTEUR - SECURITE
const HAUTEUR_SUIVANTES = PAGE_HAUTEUR - EN_TETE_DOCUMENT - MARGE_HAUT_SUIVANTES - PIED_DOCUMENT - SECURITE

// ── Columns ──────────────────────────────────────────────

/** Row padding and cell padding, both sides. */
export const LIGNE_MARGE_H = 6
export const CELLULE_MARGE_H = 3

/** Widths in % of the table, each set summing to 100. `libelle` is the label
 *  of a total row: everything left of « poids ». */
export const COLONNES = {
  fil: { reference: 27, numero: 8, fournisseur: 14, date: 9, poids: 9, prix: 8, brut: 10, taux: 6, net: 9, libelle: 58 },
  piece: { reference: 32, numero: 11, fournisseur: 0, date: 10, poids: 10, prix: 9, brut: 11, taux: 7, net: 10, libelle: 53 },
} as const

export function colonnesDe(doc: DocInventaire): (typeof COLONNES)['fil' | 'piece'] {
  return doc === 'fil' ? COLONNES.fil : COLONNES.piece
}

/** Room for the text of a column of `pourcent` %. */
function largeurTexte(pourcent: number): number {
  const table = PAGE_LARGEUR - 2 * GOUTTIERE - 2 * LIGNE_MARGE_H
  return (table * pourcent) / 100 - 2 * CELLULE_MARGE_H
}

/** Width of `texte` in Lato at `police` pt, estimated per class of character
 *  and on the generous side (real widths are about 10 % under). */
export function largeurEstimee(texte: string, police: number): number {
  let em = 0
  for (const c of texte) {
    if (c === ' ') em += 0.3
    else if (/[A-ZÀ-ÖØ-Þ]/.test(c)) em += 0.72
    else if (/[0-9]/.test(c)) em += 0.6
    else if (/[a-zà-öø-ÿ]/.test(c)) em += 0.56
    else em += 0.45
  }
  return em * police
}

/** Text lines `texte` takes in a column of `pourcent` %. Words wrap whole, so
 *  a line is counted full at 92 % of the room. */
function lignesDeTexte(texte: string, pourcent: number): number {
  if (!texte || pourcent <= 0) return 1
  return Math.max(1, Math.ceil(largeurEstimee(texte, POLICE_LIGNE) / (largeurTexte(pourcent) * 0.92)))
}

/** Height planned for the row of `ligne`. */
export function hauteurLigne(doc: DocInventaire, ligne: LigneInventaire): number {
  const col = colonnesDe(doc)
  const n = Math.max(
    lignesDeTexte(ligne.reference, col.reference),
    lignesDeTexte(ligne.numero, col.numero),
    doc === 'fil' ? lignesDeTexte(ligne.fournisseur ?? '', col.fournisseur) : 1,
  )
  return LIGNE_HAUTEUR + (n - 1) * INTERLIGNE
}

// ── The plan ─────────────────────────────────────────────

export type Bloc =
  /** `suite`: the magasin continues from the sheet before. */
  | { genre: 'entete'; magasin: string; suite: boolean }
  | { genre: 'ligne'; ligne: LigneInventaire; hauteur: number }
  | { genre: 'sousTotal'; magasin: string; montants: Montants }
  | { genre: 'total'; montants: Montants; note: boolean }

/** The sheets of the document `doc`, each a list of blocks, from its lines
 *  in print order. The first sheet also carries the band (not a block).
 *
 *  Rules: every sheet opens on the name of the magasin it lists and the column
 *  header; a magasin never starts at the foot of a sheet without a row; its
 *  subtotal stays with its last row; the grand total stays with the last
 *  subtotal. */
export function paginer(doc: DocInventaire, lignes: readonly LigneInventaire[]): Bloc[][] {
  const magasins = parMagasin(lignes)
  if (magasins.length === 0) return [[]]
  const note = lignes.some((l) => l.incomplete)
  const hauteurTotal = TOTAL.margeHaut + TOTAL.hauteur + (note ? TOTAL.note : 0)

  const pages: Bloc[][] = []
  let page: Bloc[] = []
  let reste = HAUTEUR_PREMIERE
  const tourner = () => {
    pages.push(page)
    page = []
    reste = HAUTEUR_SUIVANTES
  }

  magasins.forEach((m, mi) => {
    m.contenu.forEach((ligne, i) => {
      const hauteur = hauteurLigne(doc, ligne)
      const premiere = i === 0
      const derniere = i === m.contenu.length - 1
      let besoin = hauteur
      if (premiere) besoin += EN_TETE_HAUTEUR
      if (derniere) besoin += SOUS_TOTAL_HAUTEUR + (mi === magasins.length - 1 ? hauteurTotal : 0)
      // A fresh sheet always has the room: never turn an empty one.
      if (besoin > reste && page.length > 0) {
        tourner()
        if (!premiere) {
          page.push({ genre: 'entete', magasin: m.magasin, suite: true })
          reste -= EN_TETE_HAUTEUR
        }
      }
      if (premiere) {
        page.push({ genre: 'entete', magasin: m.magasin, suite: false })
        reste -= EN_TETE_HAUTEUR
      }
      page.push({ genre: 'ligne', ligne, hauteur })
      reste -= hauteur
    })
    const { contenu: _contenu, magasin, ...montants } = m
    page.push({ genre: 'sousTotal', magasin, montants })
    reste -= SOUS_TOTAL_HAUTEUR
  })
  page.push({ genre: 'total', montants: sommer(lignes), note })
  pages.push(page)
  return pages
}
