import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { lireFactureMazet, type ItemPdf } from './lecteur-facture-mazet.js'

// The items of Mazet's invoice 61118041 of 2026-11-30 (its payment and legal
// lines left out), as itemsDuPdf gave them.
const ITEMS: ItemPdf[] = JSON.parse(readFileSync(new URL('./lecteur-facture-mazet.fixture.json', import.meta.url), 'utf8'))

describe('Tricobot’s Mazet reader', () => {
  const f = lireFactureMazet(ITEMS)!
  it('reads the head', () => {
    expect(f).toMatchObject({ lecteur: 'mazet', numero: '61118041', date_facture: '2026-11-30', echeance: '2026-12-30' })
  })
  it('reads the five lines, columns apart', () => {
    expect(f.lignes.map((l) => [l.recepisse, l.jour, l.departement, l.poids_reel, l.poids_taxe, l.montant_ht])).toEqual([
      ['65478637', '2026-11-02', '60', 175, 180, 66.22],
      ['65479157', '2026-11-05', '59', 430, 430, 100.36],
      ['65480698', '2026-11-24', '60', 140, 140, 51.51],
      ['65480991', '2026-11-26', '49', 110, 110, 49.72],
      ['65480995', '2026-11-26', '80', 130, 130, 47.83],
    ])
    expect(f.lignes[0]).toMatchObject({ destinataire: 'GANT MAILLE', localite: 'MARGNY les COMPIE' })
  })
  it('reads the foot', () => {
    expect(f.total_transport).toBe(315.64)
    expect(f.gasoil).toEqual({ libelle: 'Surcharge gasoil novembre', taux: 32.11, base: 315.64, montant: 101.35 })
    expect(f.contributions.map((c) => c.montant)).toEqual([8, 12.52, 3.25, 4.45, 4.9])
    expect([f.total_ht, f.tva, f.total_ttc]).toEqual([450.11, 90.02, 540.13])
  })
  it('knows nothing of another PDF', () => {
    expect(lireFactureMazet([{ x: 10, y: 10, s: 'FACTURE Cognard', page: 1 }])).toBeNull()
  })
})
