import { describe, expect, it } from 'vitest'
import { avancementLigne, isoDate, statutCommande, statutLigne } from './espace-commandes.js'

describe('statutLigne', () => {
  it('reads nothing shipped as « à venir », including an unmeasurable line', () => {
    expect(statutLigne(800, 0)).toBe('a_venir')
    expect(statutLigne(800, null)).toBe('a_venir')
  })
  it('counts a line shipped from 90 % (rolls never add up to the exact metre)', () => {
    expect(statutLigne(800, 719)).toBe('partielle')
    expect(statutLigne(800, 720)).toBe('expediee')
    expect(statutLigne(800, 854)).toBe('expediee')
  })
})

describe('statutCommande', () => {
  it('soldée wins whatever shipped', () => {
    expect(statutCommande(true, ['a_venir'])).toBe('soldee')
  })
  it('expédiée only when every line is', () => {
    expect(statutCommande(false, ['expediee', 'expediee'])).toBe('expediee')
    expect(statutCommande(false, ['expediee', 'a_venir'])).toBe('partielle')
    expect(statutCommande(false, ['partielle'])).toBe('partielle')
    expect(statutCommande(false, ['a_venir', 'a_venir'])).toBe('en_cours')
    expect(statutCommande(false, [])).toBe('en_cours')
  })
})

describe('isoDate', () => {
  it('turns HFSQL YYYYMMDD into ISO and drops empties', () => {
    expect(isoDate('20260925')).toBe('2026-09-25')
    expect(isoDate('20260925143000')).toBe('2026-09-25')
    expect(isoDate('')).toBeNull()
    expect(isoDate('00000000')).toBeNull()
    expect(isoDate(null)).toBeNull()
  })
})

describe('avancementLigne', () => {
  it('gives each stage in the line unit, rounded to the decimetre', () => {
    expect(avancementLigne(1430, 10, { pret: 853.94, ennoblissement: 908.26, tricotage: 0 }, 0))
      .toEqual({ expedie: 10, pret: 853.9, ennoblissement: 908.3, tricotage: 0, fil: 0 })
  })
  it('stops the yarn reserved at what the other stages leave of the quantity', () => {
    // 660 kg of yarn reserved make ~1 537 ml for a 1 440 ml line: the customer reads 1 440.
    expect(avancementLigne(1440, 0, { pret: 0, ennoblissement: 0, tricotage: 0 }, 1537).fil).toBe(1440)
    expect(avancementLigne(1440, 0, { pret: 0, ennoblissement: 0, tricotage: 1000 }, 1537).fil).toBe(440)
    expect(avancementLigne(1440, 800, { pret: 700, ennoblissement: 0, tricotage: 0 }, 300).fil).toBe(0)
  })
})
