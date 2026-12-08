import { describe, expect, it } from 'vitest'
import { actionFacture, controlerLigne, controlerPied, echeanceDe, type TransportFacture } from './expe-factures.js'
import type { Grille } from './expe-grilles.js'

const OISE = [25.36, 26.13, 26.94, 27.77, 30.19, 32.45, 34.53, 35.6, 37.07, 38.62, 36.79, 31.2, 29.72, 28.24, 27.28, 26.61, 25.55, 24.7, 24.0]
const GRILLE: Grille = {
  id: 1, idtransporteur: 7, valable_du: '2026-01-01', valable_au: '2026-11-30', libelle: 'Messagerie 2026', conditions: '',
  modifie_le: '', modifie_par: '', nb_localites: 0, lignes: [{ departement: '60', zone: 'normale', libelle: 'Oise', prix: OISE }],
}
const ligne = { departement: '60', localite: 'MARGNY les COMPIE', poids_reel: 175, montant_ht: 66.22, idenvoi: null, sans_transport: '' }
const transport = (plus: Partial<TransportFacture> = {}): TransportFacture => ({
  idenvoi: 12, destinataire: 'GANT MAILLE', destination: null, lieu: { id: 0, nom: 'Usine' } as TransportFacture['lieu'], transporteur: 'MAZET',
  depart: '2026-11-02', poids_pese: 175, poids_brut: 215, recepisse: '65478637', documents: [], ...plus,
})

describe('a line of an invoice', () => {
  it('right to the cent, matched by its récépissé', () => {
    const c = controlerLigne(ligne, transport(), GRILLE, [])
    expect(c).toMatchObject({ transport: 'recepisse', prix_attendu: 66.22, ecart_prix: 0, etat: 'ok' })
  })
  it('a price off the grid is an écart, its amount said', () => {
    expect(controlerLigne({ ...ligne, montant_ht: 70 }, transport(), GRILLE, [])).toMatchObject({ ecart_prix: 3.78, etat: 'ecart' })
  })
  it('billed heavier than we weighed: an écart, the price at our weight said', () => {
    const c = controlerLigne(ligne, transport({ poids_pese: 160 }), GRILLE, [])
    expect(c).toMatchObject({ prix_au_notre_poids: 58.86, etat: 'ecart' })
  })
  it('the estimate stands for the weight while nothing is weighed', () => {
    expect(controlerLigne(ligne, transport({ poids_pese: null, poids_brut: 180 }), GRILLE, [])).toMatchObject({ poids_estime: true, etat: 'ok' })
  })
  it('no transport: to match, unless a reason is given', () => {
    expect(controlerLigne(ligne, null, GRILLE, []).etat).toBe('a_rapprocher')
    expect(controlerLigne({ ...ligne, sans_transport: 'Avant Expe' }, null, GRILLE, [])).toMatchObject({ transport: 'sans_transport', etat: 'ok' })
  })
  it('no grid on that day: said, and an écart', () => {
    expect(controlerLigne(ligne, transport(), null, [])).toMatchObject({ message: 'Aucune grille ne couvre ce jour.', etat: 'ecart' })
  })
  it('the zone from the locality printed, truncated', () => {
    const hm = [{ departement: '60', code_postal: '60280', code_insee: '', libelle: 'MARGNY LES COMPIEGNE', zone: 'haute_montagne' as const }]
    expect(controlerLigne(ligne, null, GRILLE, hm).zone).toBe('haute_montagne')
  })
})

describe('the foot of invoice 61118041', () => {
  const pied = controlerPied({
    lignes: [66.22, 100.36, 51.51, 49.72, 47.83].map((m) => ({ montant_ht: m })),
    total_transport: 315.64, gasoil_taux: 32.11, gasoil_base: 315.64, gasoil_montant: 101.35,
    contributions: [8, 12.52, 3.25, 4.45, 4.9].map((m) => ({ montant: m })), total_ht: 450.11, tva: 90.02, total_ttc: 540.13,
  })
  it('every total right', () => {
    expect(pied.map((p) => [p.attendu, p.ok])).toEqual([[315.64, true], [101.35, true], [450.11, true], [540.13, true]])
  })
})

describe('what an invoice asks of Malterre', () => {
  const f = { numero: '61118041', verifiee_le: null, echeance: '2026-12-30', date_facture: '2026-11-30' }
  it('amber to check, red from 7 days before it is due, nothing once checked', () => {
    expect(actionFacture(f, '2026-12-08')).toEqual({ couleur: 'ambre', geste: 'Vérifier la facture 61118041' })
    expect(actionFacture(f, '2026-12-23')).toEqual({ couleur: 'rouge', geste: 'Vérifier la facture 61118041 (échéance le 30/12/2026)' })
    expect(actionFacture({ ...f, verifiee_le: '2026-12-08 10:00' }, '2026-12-23')).toBeNull()
  })
  it('due 30 days after its date when not printed', () => {
    expect(echeanceDe({ echeance: null, date_facture: '2026-11-30' })).toBe('2026-12-30')
  })
})
