import { describe, expect, it } from 'vitest'
import { controlerPied } from '../../expe-factures.js'
import { corrections, departement, jourLigne, normaliserFacture, type FactureActuelle, type FactureLue } from './lecture.js'

// What the model answers for Mazet's invoice 61118041 of 2026-11-30, the one
// the deterministic reader was proven on (2026-12-08): the same figures must
// come out, to the cent.
const REPONSE_MAZET = {
  transporteur: 'MAZET MESSAGERIE', type_document: 'facture', numero: '61118041', date_facture: '30/11/2026', date_echeance: '30/12/2026',
  lignes: [
    { recepisse: '65478637', date: '02/11', destinataire: 'GANT MAILLE', departement: '60', localite: 'MARGNY les COMPIE', poids_reel: 175, poids_taxe: 180, montant_ht: 66.22 },
    { recepisse: '65479157', date: '05/11', destinataire: 'X', departement: '59', localite: 'LILLE', poids_reel: '430', poids_taxe: 430, montant_ht: '100,36' },
    { recepisse: '65480698', date: '24/11', destinataire: 'Y', departement: '60', localite: 'BEAUVAIS', poids_reel: 140, poids_taxe: 140, montant_ht: 51.51 },
    { recepisse: '65480991', date: '26/11', destinataire: 'Z', departement: '49300', localite: 'CHOLET', poids_reel: 110, poids_taxe: 110, montant_ht: 49.72 },
    { recepisse: '65480995', date: '26/11', destinataire: 'W', departement: '80', localite: 'ROYE', poids_reel: 130, poids_taxe: 130, montant_ht: 47.83 },
    { recepisse: '', date: '', destinataire: '', departement: '', localite: '', poids_reel: null, poids_taxe: null, montant_ht: 315.64 },
  ],
  total_transport: 315.64, gasoil_libelle: 'Surcharge gasoil novembre', gasoil_taux: 32.11, gasoil_base: 315.64, gasoil_montant: 101.35,
  contributions: [
    { libelle: 'Contribution A', montant: 8 }, { libelle: 'Contribution B', montant: 12.52 }, { libelle: 'Contribution C', montant: 3.25 },
    { libelle: 'Contribution D', montant: 4.45 }, { libelle: 'Contribution E', montant: 4.9 },
  ],
  total_ht: 450.11, tva: 90.02, total_ttc: 540.13, remarques: [' ', 'Une page semble manquer.'],
}

describe('the reading of a carrier invoice', () => {
  const f = normaliserFacture(REPONSE_MAZET)

  it('reads the head', () => {
    expect(f).toMatchObject({ lecteur: 'tricobot', avoir: false, numero: '61118041', date_facture: '2026-11-30', echeance: '2026-12-30' })
  })

  it('reads the lines, days in the invoice’s year, a sub-total dropped', () => {
    expect(f.lignes.map((l) => [l.recepisse, l.jour, l.departement, l.poids_reel, l.poids_taxe, l.montant_ht])).toEqual([
      ['65478637', '2026-11-02', '60', 175, 180, 66.22],
      ['65479157', '2026-11-05', '59', 430, 430, 100.36],
      ['65480698', '2026-11-24', '60', 140, 140, 51.51],
      ['65480991', '2026-11-26', '49', 110, 110, 49.72],
      ['65480995', '2026-11-26', '80', 130, 130, 47.83],
    ])
  })

  it('reads the foot, and it holds together', () => {
    expect(f.gasoil).toEqual({ libelle: 'Surcharge gasoil novembre', taux: 32.11, base: 315.64, montant: 101.35 })
    expect(f.contributions.map((c) => c.montant)).toEqual([8, 12.52, 3.25, 4.45, 4.9])
    expect([f.total_transport, f.total_ht, f.tva, f.total_ttc]).toEqual([315.64, 450.11, 90.02, 540.13])
    expect(controlerPied({
      ...f, gasoil_taux: f.gasoil!.taux, gasoil_base: f.gasoil!.base, gasoil_montant: f.gasoil!.montant,
    }).every((c) => c.ok)).toBe(true)
    expect(f.remarques).toEqual(['Une page semble manquer.'])
  })

  it('an avoir, no gasoil, nothing readable', () => {
    const v = normaliserFacture({ type_document: 'avoir', numero: ' AV 12 ', gasoil_libelle: '', gasoil_montant: null })
    expect(v).toMatchObject({ avoir: true, numero: 'AV12', gasoil: null, lignes: [], date_facture: null, remarques: [] })
    expect(normaliserFacture(null).numero).toBe('')
  })

  it('a day without its year, a département from a postcode', () => {
    expect(jourLigne('28/12', '2027-01-15')).toBe('2026-12-28')
    expect(jourLigne('03/01/27', null)).toBe('2027-01-03')
    expect(jourLigne('32/01', '2027-01-15')).toBeNull()
    expect(departement('97411')).toBe('974')
    expect(departement('2a')).toBe('2A')
    expect(departement('Oise')).toBe('')
  })
})

describe('what a person corrected in the reading', () => {
  const lue: FactureLue = normaliserFacture(REPONSE_MAZET)
  const telle = (): FactureActuelle => ({
    numero: lue.numero, date_facture: lue.date_facture, echeance: lue.echeance, total_transport: lue.total_transport,
    gasoil_taux: lue.gasoil!.taux, gasoil_base: lue.gasoil!.base, gasoil_montant: lue.gasoil!.montant,
    contributions: lue.contributions, total_ht: lue.total_ht, tva: lue.tva, total_ttc: lue.total_ttc,
    lignes: lue.lignes.map((l) => ({ ...l })),
  })

  it('nothing: a réussite', () => {
    expect(corrections(lue, telle())).toEqual([])
  })

  it('a weight, a line removed, a line added, the TVA: one line each', () => {
    const a = telle()
    a.lignes[0].poids_reel = 180
    a.lignes.splice(1, 1)
    a.lignes.push({ recepisse: '65499999', jour: '2026-11-28', destinataire: 'V', departement: '75', localite: 'PARIS', poids_reel: 10, poids_taxe: 10, montant_ht: 12 })
    a.tva = 90.03
    expect(corrections(lue, a)).toEqual([
      'TVA 90,02 → 90,03',
      'Ligne 65478637 poids réel 175 → 180',
      'Ligne 65479157 retirée',
      'Ligne 65499999 ajoutée',
    ])
  })

  it('a récépissé corrected on a line is that line, not a removal', () => {
    const a = telle()
    a.lignes[2].recepisse = '65480699'
    expect(corrections(lue, a)).toEqual(['Ligne 65480698 récépissé 65480698 → 65480699'])
  })
})
