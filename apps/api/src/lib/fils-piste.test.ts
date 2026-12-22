import { describe, expect, it } from 'vitest'
import { assemblerFilsPiste } from './fils-piste.js'

const cuivre = { idRefFil: 85, idColoriFil: 802 }
const ht = { idRefFil: 84, idColoriFil: 795 }

describe('assemblerFilsPiste', () => {
  const out = assemblerFilsPiste({
    recette: [
      { ...ht, reference: 'HT', pourcentage: 14.5 },
      { ...cuivre, reference: 'CU', pourcentage: 71 },
      { ...ht, reference: 'HT', pourcentage: 14.5 },
    ],
    lots: [{ ...cuivre, stock: 200 }, { ...cuivre, stock: 84.81 }, { ...ht, stock: 470.84 }, { idRefFil: 84, idColoriFil: 797, stock: 50 }],
    commandes: [
      { ...cuivre, kg: 400, recuKg: 0, commandeLe: '2025-12-22', livraison: '2027-01-08' },
      { ...cuivre, kg: 800, recuKg: 650.5, commandeLe: '2025-06-04', livraison: null },
      { ...ht, kg: 500, recuKg: 500.6, commandeLe: '2026-07-16', livraison: '2026-10-23' },
    ],
    poidsRouleauKg: 32.6,
    freinte: 0.05,
  })

  it('counts a yarn on two feeds once, biggest share first', () => {
    expect(out.map((f) => f.reference)).toEqual(['CU', 'HT'])
    expect(out[1].besoinRouleauKg).toBeCloseTo((32.6 * 0.29) / 0.95, 2)
  })
  it('adds the lots of the recipe\'s coloris only', () => {
    expect(out.map((f) => f.stockKg)).toEqual([284.81, 470.84])
  })
  it('takes the freinte on top of the knitted weight', () => {
    expect(out[0].besoinRouleauKg).toBeCloseTo((32.6 * 0.71) / 0.95, 2)
  })
  it('keeps the open orders with their yarn, for what is still to receive', () => {
    expect(out[0].commandes).toEqual([
      { kg: 400, commandeLe: '2025-12-22', livraison: '2027-01-08' },
      { kg: 149.5, commandeLe: '2025-06-04', livraison: null },
    ])
    expect(out[1].commandes).toEqual([])
  })
})
