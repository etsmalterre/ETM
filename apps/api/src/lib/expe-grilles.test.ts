import { describe, expect, it } from 'vitest'
import {
  TRANCHES, calculerPrix, chevauche, departementDe, indiceTranche, lireModifGrille, nomCommune, poidsTaxe, zoneDe,
  type LigneGrille,
} from './expe-grilles.js'

// Mazet 2026 (migration 0107), the rows the invoice of November 2026 needs.
const ligne = (departement: string, prix: number[], zone: LigneGrille['zone'] = 'normale'): LigneGrille => ({ departement, zone, libelle: '', prix })
const MAZET: LigneGrille[] = [
  ligne('49', [29.94, 30.87, 31.85, 32.82, 35.68, 38.35, 40.82, 42.08, 43.83, 45.66, 45.2, 35.92, 33.69, 31.95, 30.83, 30.03, 28.77, 27.77, 26.94]),
  ligne('59', [18.53, 19.12, 19.71, 20.33, 22.09, 23.74, 25.26, 26.05, 27.14, 28.26, 26.06, 24.78, 23.95, 23.34, 22.38, 21.65, 21.03, 20.5, 20.05]),
  ligne('60', [25.36, 26.13, 26.94, 27.77, 30.19, 32.45, 34.53, 35.6, 37.07, 38.62, 36.79, 31.2, 29.72, 28.24, 27.28, 26.61, 25.55, 24.7, 24.0]),
  ligne('80', [25.36, 26.13, 26.94, 27.77, 30.19, 32.45, 34.53, 35.6, 37.07, 38.62, 36.79, 31.2, 29.72, 28.24, 27.28, 26.61, 25.55, 24.7, 24.0]),
  ligne('01', [58.88, 60.68, 62.58, 64.5, 70.1, 75.38, 80.19, 82.67, 88.79, 93.72, 90.86, 89.7, 85.42, 71.31, 68.97, 67.23, 64.54, 62.38, 60.6], 'haute_montagne'),
]

describe('the tranches', () => {
  it('10 flat prices to 99 kg, 9 prices a 100 kg to 1000 kg', () => {
    expect(TRANCHES).toHaveLength(19)
    expect(TRANCHES[9]).toEqual({ de: 90, a: 99, forfait: true })
    expect(TRANCHES[10]).toEqual({ de: 100, a: 199, forfait: false })
    expect(TRANCHES[18]).toEqual({ de: 900, a: 1000, forfait: false })
  })
  it('« > 9 à 19 »: 9 kg in the first, 9,5 kg and 19 kg in the second', () => {
    expect(indiceTranche(9)).toBe(0)
    expect(indiceTranche(9.5)).toBe(1)
    expect(indiceTranche(19)).toBe(1)
    expect(indiceTranche(99)).toBe(9)
  })
  it('past 99 kg, the weight rounded up to 10 kg picks the tranche', () => {
    expect(poidsTaxe(175)).toBe(180)
    expect(poidsTaxe(430)).toBe(430)
    expect(poidsTaxe(99.5)).toBe(100)
    expect(indiceTranche(175)).toBe(10)
    expect(indiceTranche(195)).toBe(11)
    expect(indiceTranche(1000)).toBe(18)
    expect(indiceTranche(1001)).toBeNull()
    expect(indiceTranche(0)).toBeNull()
  })
})

describe('the price of a shipment', () => {
  // The five lines of Mazet's invoice 61118041 of 2026-11-30, right to the cent.
  it.each([
    ['60', 175, 66.22],
    ['59', 430, 100.36],
    ['60', 140, 51.51],
    ['49', 110, 49.72],
    ['80', 130, 47.83],
  ])('dept %s, %d kg: %d €', (dept, poids, montant) => {
    const c = calculerPrix(MAZET, dept, 'normale', poids)
    expect('montant' in c && c.montant).toBe(montant)
  })
  it('the detail of a line: 180 kg taxed, 1,8 x 36,79', () => {
    const c = calculerPrix(MAZET, '60', 'normale', 175)
    expect(c).toMatchObject({ poids_taxe: 180, unites: 1.8, prix_grille: 36.79 })
  })
  it('a flat price below 100 kg', () => {
    expect(calculerPrix(MAZET, '59', 'normale', 35)).toMatchObject({ montant: 20.33, unites: null })
  })
  it('the zone row, never the base x 1.7', () => {
    expect(calculerPrix(MAZET, '01', 'haute_montagne', 5)).toMatchObject({ montant: 58.88 })
  })
  it('says why when the grid has no price', () => {
    expect(calculerPrix(MAZET, '01', 'normale', 10)).toMatchObject({ refus: 'departement' })
    expect(calculerPrix(MAZET, '59', 'normale', 1200)).toMatchObject({ refus: 'poids' })
  })
})

describe('the zone of an address', () => {
  const liste = [{ departement: '01', code_postal: '01110', code_insee: '01185', libelle: 'HAUTEVILLE LOMPNES', zone: 'haute_montagne' as const }]
  it('the same postal code and name', () => {
    expect(zoneDe(liste, '01110', 'Hauteville-Lompnès')).toBe('haute_montagne')
    expect(zoneDe(liste, '01110', 'Tenay')).toBe('normale')
  })
  it('a name made comparable', () => {
    expect(nomCommune('Saint-Maurice-aux-Riches-Hommes')).toBe('ST MAURICE AUX RICHES HOMMES')
  })
  it('the département of a postal code', () => {
    expect(departementDe('60 000')).toBe('60')
    expect(departementDe('20090')).toBe('20')
    expect(departementDe('B-7700')).toBeNull()
  })
})

describe('periods', () => {
  it('overlap when they share a day, an open end runs forever', () => {
    expect(chevauche({ du: '2026-01-01', au: '2026-11-30' }, { du: '2026-12-01', au: null })).toBe(false)
    expect(chevauche({ du: '2026-01-01', au: '2026-11-30' }, { du: '2026-11-30', au: null })).toBe(true)
    expect(chevauche({ du: '2026-01-01', au: null }, { du: '2027-06-01', au: '2027-12-31' })).toBe(true)
  })
})

describe('a grid corrected', () => {
  it('prices to the cent, 19 a row', () => {
    const m = lireModifGrille({ lignes: [{ departement: '60', zone: 'normale', prix: [...Array(18).fill(1), 2.345] }] })
    expect(m?.lignes?.[0].prix[18]).toBe(2.35)
    expect(lireModifGrille({ lignes: [{ departement: '60', zone: 'normale', prix: [1] }] })).toBeNull()
    expect(lireModifGrille({})).toBeNull()
  })
})
