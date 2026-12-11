import { describe, expect, it } from 'vitest'
import { calculDeLigne, groupesParTarif, messageTarif, normaliserTarifs, prixDeLigne, type TarifLu } from './tarif.js'
import { tarifsDuJour } from '../../expe-tarifs.js'

const lu = (plus: Partial<TarifLu> = {}): TarifLu => ({
  idtarif: 1, document: 'Mazet 2026', trouve: true, case: '', prix: 36.79, unite: 'cent_kg', poids: 'reel', arrondi_kg: 10,
  minimum: null, quantite: null, ...plus,
})

describe('the price of a line from the tariff read', () => {
  // The five lines of Mazet's invoice 61118041, from the unit prices of its 2026 grid.
  it.each([
    [36.79, 175, 66.22],
    [23.34, 430, 100.36],
    [36.79, 140, 51.51],
    [45.2, 110, 49.72],
    [36.79, 130, 47.83],
  ])('%d € / 100 kg at %d kg rounded up to 10 kg: %d €', (prix, poids, montant) => {
    expect(prixDeLigne(lu({ prix }), { poids_reel: poids, poids_taxe: null })).toBe(montant)
  })
  it('a flat price is the price', () => {
    expect(prixDeLigne(lu({ unite: 'forfait', prix: 20.33 }), { poids_reel: 35, poids_taxe: null })).toBe(20.33)
  })
  it('the weight taxed when the tariff says so, the minimum applied', () => {
    expect(prixDeLigne(lu({ poids: 'taxe', arrondi_kg: null, unite: 'kg', prix: 0.5 }), { poids_reel: 100, poids_taxe: 120 })).toBe(60)
    expect(prixDeLigne(lu({ minimum: 80 }), { poids_reel: 175, poids_taxe: null })).toBe(80)
  })
  it('the calculation written out for a person to check it', () => {
    const nb = (t: string | null) => t?.replace(/\u202f|\u00a0/g, ' ')
    expect(nb(calculDeLigne(lu(), { poids_reel: 175, poids_taxe: null }))).toBe('180 kg (175 kg arrondis à 10 kg) × 36,79 € / 100 kg = 66,22 €')
    expect(nb(calculDeLigne(lu({ prix: 23.34 }), { poids_reel: 430, poids_taxe: null }))).toBe('430 kg × 23,34 € / 100 kg = 100,36 €')
    expect(nb(calculDeLigne(lu({ minimum: 80 }), { poids_reel: 175, poids_taxe: null }))).toBe('180 kg (175 kg arrondis à 10 kg) × 36,79 € / 100 kg = 66,22 €, sous le minimum : 80,00 €')
    expect(nb(calculDeLigne(lu({ unite: 'unite', prix: 45, quantite: 3 }), { poids_reel: null, poids_taxe: null }))).toBe('3 × 45,00 € = 135,00 €')
    expect(calculDeLigne(lu({ prix: null }), { poids_reel: 175, poids_taxe: null })).toBeNull()
  })
  it('by the unit (racks, pallets)', () => {
    expect(prixDeLigne(lu({ unite: 'unite', prix: 45, quantite: 3 }), { poids_reel: null, poids_taxe: null })).toBe(135)
  })
  it('nothing found, or no weight: no price', () => {
    expect(prixDeLigne(lu({ trouve: false }), { poids_reel: 175, poids_taxe: null })).toBeNull()
    expect(prixDeLigne(lu(), { poids_reel: null, poids_taxe: null })).toBeNull()
    expect(prixDeLigne(null, { poids_reel: 175, poids_taxe: null })).toBeNull()
  })
})

describe('the tariff valid on the day of a line', () => {
  const tarifs = [
    { id: 1, valable_du: '2026-01-01', valable_au: '2026-11-30' },
    { id: 2, valable_du: '2026-12-01', valable_au: '2027-11-30' },
    { id: 3, valable_du: '2026-12-01', valable_au: null },
  ]
  it('the period holds the day, its two ends included', () => {
    expect(tarifsDuJour(tarifs, '2026-11-30').map((t) => t.id)).toEqual([1])
    expect(tarifsDuJour(tarifs, '2026-12-01').map((t) => t.id)).toEqual([3, 2])
    expect(tarifsDuJour(tarifs, '2028-01-01').map((t) => t.id)).toEqual([3])
    expect(tarifsDuJour(tarifs, '2025-12-31')).toEqual([])
    expect(tarifsDuJour(tarifs, null)).toEqual([])
  })
  it('one model call per set of documents; a line with none goes without', () => {
    const lignes = [{ jour: '2026-11-28' }, { jour: '2026-12-03' }, { jour: '2026-11-02' }, { jour: '2025-06-01' }]
    expect(groupesParTarif(lignes, (j) => tarifsDuJour(tarifs, j)).map((g) => ({ ids: g.tarifs.map((t) => t.id), indices: g.indices })))
      .toEqual([{ ids: [1], indices: [0, 2] }, { ids: [3, 2], indices: [1] }])
  })
})

describe('what the model returns', () => {
  const docs = [{ id: 1, libelle: 'Mazet 2026' }, { id: 2, libelle: 'Palettes' }]
  it('only the lines it was given, each once, the document it cites', () => {
    const m = normaliserTarifs({ lignes: [
      { index: 0, trouve: true, document: 'Tarif Mazet 2026', case: 'dépt 60', prix: 36.79, unite: 'cent_kg', poids: 'reel', arrondi_kg: 10, minimum: null, quantite: null },
      { index: 0, trouve: true, document: '', case: '', prix: 1, unite: 'kg', poids: 'reel', arrondi_kg: null, minimum: null, quantite: null },
      { index: 7, trouve: true, document: '', case: '', prix: 1, unite: 'kg', poids: 'reel', arrondi_kg: null, minimum: null, quantite: null },
      { index: 1, trouve: true, document: '?', case: 'x', prix: null, unite: 'bizarre', poids: 'taxe', arrondi_kg: null, minimum: null, quantite: null },
    ] }, [0, 1], docs)
    expect([...m.keys()]).toEqual([0, 1])
    expect(m.get(0)).toMatchObject({ idtarif: 1, prix: 36.79, unite: 'cent_kg' })
    // « trouvé » without a price is not found.
    expect(m.get(1)).toMatchObject({ idtarif: null, trouve: false, unite: 'forfait', poids: 'taxe' })
  })
  it('never gives the model what was billed', () => {
    const m = messageTarif('MAZET', [{ libelle: 'Mazet 2026', periode: 'p', texte: 't' }], [
      { index: 0, jour: '2026-11-02', destinataire: 'GANT MAILLE', departement: '60', localite: 'MARGNY', poids_reel: 175, poids_taxe: 180, montant_ht: 66.22 } as never,
    ])
    expect(m).not.toContain('66.22')
    expect(m).toContain('"poids_reel":175')
  })
})
