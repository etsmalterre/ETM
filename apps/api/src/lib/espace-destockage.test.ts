import { describe, expect, it } from 'vitest'
import { colorisVisible, grilleDestockage, rouleauDestockage, type RouleauRow } from './espace-destockage.js'
import type { TarifTranche } from './pricing-fini-tarif.js'

const tranches = [10, 9, 8.5, 8, 7.5, 7, 6.5, 6, 5.5].map((p) => ({ moPrixDeVenteAuMl: p, moPrixDeVenteAuKg: p * 2 }) as TarifTranche)
const tarif = { ref_ecru: { IDref_ecru: 1, reference: 'X', poids: 20, prix: 1 }, rendement: 2.4000000953, tranches }
const mode = { tarif_mode: 'standard' as const, contrat_actif: null, contrat_expire: false, prix_unit: 'Ml' as const }
const contrat = { IDcontrat_tarif: 1, date_debut: '20260101', date_expiration: '20271231', tranches: [{ nb_rouleaux: 1, prix: 8 }, { nb_rouleaux: 5, prix: 6 }] }

const row = (plus: Partial<RouleauRow> = {}): RouleauRow => ({
  id: 1, numero: '3560/70 ', ref: 1, idcoloris: 2, reference: '128A', designation: 'jersey', coloris: 'noir', metrage: 50, poids: 20,
  ml_non_factures: 0, second_choix: 0, remise: 30, motif: 'defaut_aspect', note: ' Maille ', clients: null, ...plus,
})

describe('colorisVisible', () => {
  it('shows everything to everyone, but a coloris of one client’s catalogue only', () => {
    expect(colorisVisible(null, 5)).toBe(true)
    expect(colorisVisible([7, 8], 5)).toBe(true)
    expect(colorisVisible([5], 5)).toBe(true)
    expect(colorisVisible([7], 5)).toBe(false)
  })
})

describe('grilleDestockage', () => {
  it('sends the nine bands of the standard grid outside the client’s catalogue, by the metre', () => {
    const g = grilleDestockage(tarif, null)!
    expect(g.tailleRouleau).toBe(48)
    expect(g.tranches.map((t) => t.rouleaux)).toEqual([0, 1, 2, 3, 4, 5, 10, 15, 30])
    expect(g.tranches[0].prix).toBe(10)
    expect(g.tranches[8].prix).toBe(5.5)
  })
  it('prices by the kilo a designation sold by the kilo', () => {
    expect(grilleDestockage(tarif, { ...mode, prix_unit: 'Kg' })).toMatchObject({ tailleRouleau: 20, tranches: [{ prix: 20 }, {}, {}, {}, {}, {}, {}, {}, {}] })
  })
  it('follows an active contract, and shows no price once it expired', () => {
    const g = grilleDestockage(tarif, { ...mode, tarif_mode: 'contrat', contrat_actif: contrat })!
    expect(g.tranches.map((t) => t.prix)).toEqual([8, 8, 8, 8, 8, 6, 6, 6, 6])
    expect(grilleDestockage(tarif, { ...mode, tarif_mode: 'contrat', contrat_expire: true })).toBeNull()
  })
  it('has no price for a reference the engine refuses', () => {
    expect(grilleDestockage({ ...tarif, ref_ecru: null }, null)).toBeNull()
    expect(grilleDestockage({ ...tarif, tranches: [] }, null)).toBeNull()
    expect(grilleDestockage({ ...tarif, rendement: 0 }, null)).toBeNull()
  })
})

describe('rouleauDestockage', () => {
  it('tells the reason in words and bills the roll less its Ml non facturés', () => {
    expect(rouleauDestockage(row({ ml_non_factures: 10 }), 'Ml')).toMatchObject({
      numero: '3560/70', metrage: 50, quantite: 40, remise: 30, motifLibelle: 'Défaut d’aspect', note: 'Maille', secondChoix: false,
    })
    expect(rouleauDestockage(row({ ml_non_factures: 10 }), 'Kg')!.quantite).toBe(16)
  })
  it('leaves out a roll with nothing to bill', () => {
    expect(rouleauDestockage(row({ metrage: 0 }), 'Ml')).toBeNull()
  })
})
