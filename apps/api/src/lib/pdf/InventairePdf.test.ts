// The inventory documents: their pagination is COMPUTED (inventaire-pages.ts)
// because @react-pdf's own costs the square of the row count (16 s for the
// fini of 2026, with the API answering nobody). This pins the plan's rules,
// and that the sheets printed are the sheets planned: a block taller than its
// planned height would spill onto extra sheets.
import { describe, it, expect } from 'vitest'
import React from 'react'
import { renderToBuffer, type DocumentProps } from '@react-pdf/renderer'
import { InventairePdf } from './InventairePdf.js'
import { LIGNE_HAUTEUR, hauteurLigne, paginer, type Bloc } from './inventaire-pages.js'
import type { DocInventaire, LigneInventaire } from '../inventaire.js'

function pageCount(pdf: Buffer): number {
  return (pdf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length
}

/** Every string the document prints (claude_doc/pdf_email.md: walk the tree). */
function pdfStrings(node: unknown, out: string[] = []): string[] {
  if (node == null || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const c of node) pdfStrings(c, out); return out }
  const el = node as { type?: unknown; props?: Record<string, unknown> }
  if (typeof el.type === 'function') return pdfStrings((el.type as (p: unknown) => unknown)(el.props), out)
  if (el.props?.children !== undefined) pdfStrings(el.props.children, out)
  if (el.props?.extraPages !== undefined) pdfStrings(el.props.extraPages, out)
  return out
}

const ligne = (i: number, p: Partial<LigneInventaire> = {}): LigneInventaire => ({
  magasin: 'Ets Malterre', reference: `${String(100 + (i % 40)).padStart(3, '0')}A - ecru`, numero: `3157/${i + 1}`,
  fournisseur: null, date: '2026-09-16', poids: 15.2, unite: null, prixKg: 9.74, brut: 148.02, taux: 0, net: 148.02,
  incomplete: false, tranche: "Moins d'un an", ...p,
})

/** 150 pieces over three magasins, some references long enough to wrap. */
function stock(): LigneInventaire[] {
  const lignes: LigneInventaire[] = []
  for (let i = 0; i < 3; i++) lignes.push(ligne(i, { magasin: 'ESAT Tissu' }))
  for (let i = 0; i < 90; i++) {
    lignes.push(ligne(i, i % 17 === 0
      ? { reference: '224A - 0312 ecru olive 17-0836 TCX 63635 63635/1 teinture double grand teint lavage' }
      : {}))
  }
  for (let i = 0; i < 57; i++) lignes.push(ligne(i, { magasin: 'MATEL', incomplete: i === 5 }))
  return lignes
}

const genres = (page: Bloc[]) => page.map((b) => b.genre)

describe('paginer', () => {
  const lignes = stock()
  const pages = paginer('fini', lignes)

  it('prints every line once, in order', () => {
    const imprimees = pages.flat().filter((b) => b.genre === 'ligne').map((b) => (b as { ligne: LigneInventaire }).ligne)
    expect(imprimees).toEqual(lignes)
  })

  it('opens every sheet on the magasin it lists, « suite » when it continues', () => {
    expect(pages.length).toBeGreaterThan(3)
    for (const [p, page] of pages.entries()) {
      const tete = page[0]
      expect(tete.genre).toBe('entete')
      const premiereLigne = page.find((b) => b.genre === 'ligne') as { ligne: LigneInventaire } | undefined
      if (tete.genre === 'entete' && premiereLigne) expect(tete.magasin).toBe(premiereLigne.ligne.magasin)
      if (tete.genre === 'entete') expect(tete.suite).toBe(p > 0 && pages[p - 1].at(-1)?.genre === 'ligne')
    }
  })

  it('names each magasin once without « suite », and never leaves its head without a row', () => {
    const tetes = pages.flat().filter((b) => b.genre === 'entete' && !b.suite).map((b) => (b as { magasin: string }).magasin)
    expect(tetes).toEqual(['ESAT Tissu', 'Ets Malterre', 'MATEL'])
    for (const page of pages) {
      page.forEach((b, i) => { if (b.genre === 'entete') expect(page[i + 1]?.genre).toBe('ligne') })
    }
  })

  it('keeps a subtotal with its last row and the grand total with the last subtotal', () => {
    for (const page of pages) {
      page.forEach((b, i) => { if (b.genre === 'sousTotal') expect(page[i - 1]?.genre).toBe('ligne') })
    }
    const derniere = pages.at(-1)!
    expect(genres(derniere).slice(-2)).toEqual(['sousTotal', 'total'])
    expect(pages.flat().filter((b) => b.genre === 'total')).toHaveLength(1)
  })

  it('gives the subtotals and the total of what it lists', () => {
    const sous = pages.flat().filter((b) => b.genre === 'sousTotal') as Extract<Bloc, { genre: 'sousTotal' }>[]
    expect(sous.map((s) => [s.magasin, s.montants.lignes])).toEqual([['ESAT Tissu', 3], ['Ets Malterre', 90], ['MATEL', 57]])
    const total = pages.at(-1)!.at(-1) as Extract<Bloc, { genre: 'total' }>
    expect(total.montants.lignes).toBe(150)
    expect(total.montants.brut).toBeCloseTo(150 * 148.02, 6)
    expect(total.note).toBe(true)
  })

  it('plans more room for a row whose reference wraps', () => {
    expect(hauteurLigne('fini', ligne(0))).toBe(LIGNE_HAUTEUR)
    expect(hauteurLigne('fini', lignes[3])).toBeGreaterThan(LIGNE_HAUTEUR)
    // The fil document has a narrower reference column and a supplier column.
    expect(hauteurLigne('fil', ligne(0, { fournisseur: 'Filature de la Vallée de la Somme et du Santerre réunies' })))
      .toBeGreaterThan(LIGNE_HAUTEUR)
  })

  it('plans one sheet, without a block, for an empty stock', () => {
    expect(paginer('fil', [])).toEqual([[]])
  })
})

describe('InventairePdf', () => {
  const rendre = (doc: DocInventaire, lignes: LigneInventaire[]) =>
    renderToBuffer(
      React.createElement(InventairePdf, { data: { doc, date: '2026-12-31', lignes } }) as unknown as React.ReactElement<DocumentProps>,
    )

  it('prints exactly the sheets planned (pieces)', async () => {
    const lignes = stock()
    const pdf = await rendre('fini', lignes)
    expect(pageCount(pdf)).toBe(paginer('fini', lignes).length)
  }, 30_000)

  it('prints exactly the sheets planned (fil)', async () => {
    const lignes = stock().map((l, i) => ({ ...l, fournisseur: i % 9 === 0 ? 'Weber & Heusseur' : 'TEXPRO', numero: String(10400 + i) }))
    const pdf = await rendre('fil', lignes)
    expect(pageCount(pdf)).toBe(paginer('fil', lignes).length)
  }, 30_000)

  it('prints one sheet for an empty stock', async () => {
    expect(pageCount(await rendre('tm', []))).toBe(1)
  }, 30_000)

  it('says what the WinDev print said: figures, rules, lines by magasin, totals', () => {
    const lignes = stock()
    const textes = pdfStrings(InventairePdf({ data: { doc: 'fini', date: '2026-12-31', lignes } }))
    const tout = textes.join('|')
    expect(tout).toContain('Stock fini')
    expect(tout).toContain('31/12/2026')
    expect(tout).toContain("Valeur d'achat")
    expect(tout).toContain('Pièces de plus de 2 ans : -90 %')
    expect(tout).toContain('Total MATEL (57 lignes)')
    expect(tout).toContain('Total stock fini (150 lignes)')
    expect(tout).toContain('Coût incomplet')
    // The column header comes with every magasin head: each sheet has one.
    const tetes = paginer('fini', lignes).flat().filter((b) => b.genre === 'entete').length
    expect(textes.filter((t) => t === 'Numéro').length).toBe(tetes)
    expect(tout).not.toContain('Fournisseur')
    // No em dash, anywhere (house rule).
    expect(tout).not.toMatch(/\u2014/)
  })

  it('prints the tombé de métier as ONE stock: nothing tells disponible from en ennoblissement', () => {
    const lignes = stock()
    const textes = pdfStrings(InventairePdf({ data: { doc: 'tm', date: '2026-12-31', lignes } }))
    const tout = textes.join('|')
    expect(tout).toContain('Stock tombé de métier')
    expect(tout).toContain('Total stock tombé de métier (150 lignes)')
    expect(tout).not.toMatch(/disponible|ennoblissement|en cours/i)
    // The piece rules, once (the band of the first sheet).
    expect(textes.filter((t) => t.includes('Pièces de plus de 2 ans : -90 %'))).toHaveLength(1)
    // A magasin has one subtotal, whatever its pieces are waiting for.
    expect(textes.filter((t) => t.startsWith('Total MATEL'))).toHaveLength(1)
  })

  it('gives the fil document its lot and supplier columns', () => {
    const lignes = [ligne(0, { magasin: 'Tricotage Malterre', numero: '10465', fournisseur: 'TEXPRO' })]
    const tout = pdfStrings(InventairePdf({ data: { doc: 'fil', date: '2026-12-31', lignes } })).join('|')
    expect(tout).toContain('Stock de fil')
    expect(tout).toContain('Lot')
    expect(tout).toContain('Fournisseur')
    expect(tout).toContain('TEXPRO')
    expect(tout).toContain('Stocks entre 2 et 3 ans : -75 %')
  })
})
