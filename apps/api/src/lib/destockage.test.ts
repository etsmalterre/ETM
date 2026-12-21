import { describe, expect, it } from 'vitest'
import { MOTIFS_DESTOCKAGE, remiseLigne, validerDestockage, type RouleauLigne } from './destockage.js'
import { MIGRATIONS } from './mps-schema.js'

const r = (metrage: number, remise = 0, plus: Partial<RouleauLigne> = {}): RouleauLigne =>
  ({ poids: metrage / 2, metrage, destockage: remise > 0 ? 1 : 0, destockage_remise: remise, ...plus })

describe('validerDestockage', () => {
  it('needs a discount and a reason', () => {
    expect(validerDestockage({ actif: true, remise: 30, motif: 'surstock', note: ' Fin de saison ' }))
      .toEqual({ ok: true, valeur: { actif: true, remise: 30, motif: 'surstock', note: 'Fin de saison' } })
    for (const remise of [0, -20, 25, 90, 12.5, 'x', undefined]) {
      expect(validerDestockage({ actif: true, remise, motif: 'surstock' }).ok).toBe(false)
    }
    for (const motif of ['', 'autre', 'toString', undefined]) {
      expect(validerDestockage({ actif: true, remise: 20, motif }).ok).toBe(false)
    }
    expect(validerDestockage({ actif: true, remise: 20, motif: 'surstock', note: 'x'.repeat(301) }).ok).toBe(false)
  })
  it('clears everything when the roll leaves déstockage', () => {
    expect(validerDestockage({ actif: false, remise: 30, motif: 'surstock', note: 'x' }))
      .toEqual({ ok: true, valeur: { actif: false, remise: 0, motif: '', note: '' } })
  })
  it('refuses a malformed value', () => {
    expect(validerDestockage(undefined).ok).toBe(false)
    expect(validerDestockage({ actif: 1 }).ok).toBe(false)
  })
  it('keeps its reasons in step with the database CHECK', () => {
    const sql = MIGRATIONS.find((m) => m.name === '0128_destockage')!.sql
    for (const k of Object.keys(MOTIFS_DESTOCKAGE)) expect(sql).toContain(`'${k}'`)
  })
})

describe('remiseLigne', () => {
  it('is null without a discounted roll, a flagged roll without a discount included', () => {
    expect(remiseLigne([], 100, 'metrage')).toBeNull()
    expect(remiseLigne([r(50)], 50, 'metrage')).toBeNull()
    expect(remiseLigne([r(50, 0, { destockage: 1 })], 50, 'metrage')).toBeNull()
    expect(remiseLigne([r(50, 30, { destockage: 0 })], 50, 'metrage')).toBeNull()
  })
  it('gives the whole discount when every roll carries it', () => {
    expect(remiseLigne([r(60, 30), r(40, 30)], 100, 'metrage')).toEqual({ nb: 2, quantite: 100, remise: 30, taux: 0.3 })
    // rolls over, or a little under, the quantity ordered
    expect(remiseLigne([r(110, 30)], 100, 'metrage')!.taux).toBeCloseTo(0.3)
    expect(remiseLigne([r(95, 30)], 100, 'metrage')!.taux).toBeCloseTo(0.3)
  })
  it('keeps the rest of the line at the normal price', () => {
    expect(remiseLigne([r(50, 30)], 200, 'metrage')!.taux).toBeCloseTo(0.075)
    expect(remiseLigne([r(50, 50), r(50)], 100, 'metrage')!.taux).toBeCloseTo(0.25)
  })
  it('weighs different discounts and says there is no common one', () => {
    const x = remiseLigne([r(50, 20), r(50, 50)], 100, 'metrage')!
    expect(x.taux).toBeCloseTo(0.35)
    expect(x.remise).toBeNull()
  })
  it('counts the billed metres only, and kilos on a Kg line', () => {
    expect(remiseLigne([r(50, 50, { ml_non_factures: 10 }), r(40)], 80, 'metrage')!).toMatchObject({ quantite: 40, taux: 0.25 })
    expect(remiseLigne([r(100, 20)], 50, 'poids')).toEqual({ nb: 1, quantite: 50, remise: 20, taux: 0.2 })
  })
})
