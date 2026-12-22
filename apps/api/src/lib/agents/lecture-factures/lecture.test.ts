import { describe, expect, it } from 'vitest'
import { saisieSchema } from '../../factures-recues-regles.js'
import { NOTE_MAX } from '../notes-courtes.js'
import { agentDef, agentsDe } from '../catalog.js'
import { compteDe, corrections, nomComparable, normaliser, societeAdressee } from './lecture.js'

const brut = {
  type: 'facture', numero: ' F-12 ', date_facture: '01/12/2026', date_echeance: '31/02/2026', date_livraison: '', numero_commande: '', nature: 'services',
  devise: 'eur', client: 'ETS MALTERRE', fournisseur_nom: 'Dupont  SAS', fournisseur_adresse: '1 rue A, 80000 Amiens', fournisseur_siren: '552 081 317 00012',
  fournisseur_tva: 'FR 40 552081317', iban: 'FR76 3000', total_ht: 100, total_tva: 0, total_ttc: 100, deja_paye: null, mode_paiement: 'virement',
  conditions_paiement: '', tva_debits: false, remarques: [],
  lignes: [{ designation: 'Entretien', quantite: 1, prix_unitaire: 100, montant_ht: 100, tva: '20' }],
}

describe('Lecture factures', () => {
  it('turns the model’s answer into what the form accepts, whatever it says', () => {
    const f = normaliser(brut)
    expect(f.lue).toMatchObject({ numero: 'F-12', date_facture: '2026-12-01', date_echeance: null, devise: 'EUR', fournisseur_nom: 'Dupont SAS', fournisseur_siren: '552081317', total_tva: 0 })
    for (const x of [brut, {}, null, { ...brut, devise: '€', nature: 'x', iban: 'A'.repeat(50), total_ht: 'abc', lignes: [{ tva: 'autre', designation: 'x', quantite: -1 }] }]) {
      const { lue } = normaliser(x)
      expect(saisieSchema.safeParse({ ...lue, compte_fournisseur: '', notes: '', lignes: lue.lignes.map((l) => ({ ...l, compte: '' })) }).success).toBe(true)
    }
    expect(normaliser({ lignes: [{ tva: 'autre', designation: 'x' }] }).remarques).toHaveLength(1)
  })

  it('reads an avoir printed in negative as positive, its discount kept the other way', () => {
    const { lue } = normaliser({ ...brut, type: 'avoir', total_ht: -90, total_ttc: -108, lignes: [
      { designation: 'Retour', quantite: -1, prix_unitaire: 100, montant_ht: -100, tva: '20' }, { designation: 'Remise', quantite: null, prix_unitaire: null, montant_ht: 10, tva: '20' }] })
    expect([lue.total_ht, lue.total_ttc, ...lue.lignes.map((l) => l.montant_ht)]).toEqual([90, 108, 100, -10])
  })

  it('takes the totals of the printed VAT table when it adds up, and its rate', () => {
    // Hetzner, 2026-10-01: a German supplier billing the French VAT.
    const h = { ...brut, total_ht: 22.58, total_tva: 0, total_ttc: 27.1, lignes: [{ ...brut.lignes[0], montant_ht: 22.58, tva: 'intracom' }] }
    const { lue } = normaliser({ ...h, tableau_tva: [{ taux: 20, base: 22.58, montant: 4.52 }] })
    expect([lue.total_ht, lue.total_tva, lue.total_ttc, lue.lignes[0].tva]).toEqual([22.58, 4.52, 27.1, '20'])
    // One that does not add up changes nothing.
    expect(normaliser({ ...h, tableau_tva: [{ taux: 20, base: 10, montant: 2 }] }).lue).toMatchObject({ total_ht: 22.58, total_tva: 0 })
  })

  it('knows which company it is addressed to', () => {
    expect(societeAdressee('Tricotage Malterre SAS')).toBe(2)
    expect(societeAdressee('Établissements MALTERRE')).toBe(1)
    expect(societeAdressee('Vincent Malterre')).toBeNull()
    expect(societeAdressee('')).toBeNull()
    expect(societeAdressee('TRICOTAGE MALTERRRE')).toBe(2)
    expect(societeAdressee('LIVA Holding SAS')).toBe('autre')
  })

  it('finds the Sage account when it is sure, and says nothing otherwise', () => {
    const comptes = [{ compte: '40AIR', libelle: 'AIR LIQUIDE' }, { compte: '40SFR', libelle: 'SFR' }, { compte: '40MA1', libelle: 'MARTIN PAUL' }, { compte: '40MA2', libelle: 'MARTIN JEAN' }]
    const qui = (nom: string, plus = {}) => ({ fournisseur_nom: nom, fournisseur_siren: '', fournisseur_tva: '', iban: '', ...plus })
    expect(nomComparable('Société Air-Liquide S.A.')).toBe('AIR LIQUIDE')
    expect(compteDe(qui('Air Liquide France Industrie SA'), [], comptes)?.compte).toBe('40AIR')
    expect(compteDe(qui('SAS MATEL COULEURS TEXTILES'), [], [...comptes, { compte: '40MATEL', libelle: 'MATEL TEXTILES COULEURS' }])?.compte).toBe('40MATEL')
    expect(compteDe(qui('SFRANCE'), [], comptes)).toBeNull()
    expect(compteDe(qui('MARTIN'), [], comptes)).toBeNull()
    expect(compteDe(qui(''), [], comptes)).toBeNull()
    const connus = [{ compte: '40SFR', nom: 'SFR Business', siren: '343059564', tva: '', iban: '', charge: '626000' }]
    expect(compteDe(qui('Société française du radiotéléphone', { fournisseur_siren: '343059564' }), connus, comptes)).toEqual({ compte: '40SFR', charge: '626000' })
  })

  it('says what a person changed, and nothing for a change of case or spaces', () => {
    const { lue } = normaliser(brut)
    expect(corrections(lue, { ...lue, fournisseur_nom: 'DUPONT SAS' })).toEqual([])
    expect(corrections(lue, { ...lue, date_echeance: '2026-12-31', total_ttc: 120 })).toEqual(['Échéance vide → 31/12/2026', 'Total TTC 100 → 120'])
    // Filled by the supplier's account: not his error; over what he read, it is.
    expect(corrections(lue, { ...lue, fournisseur_adresse: '2 rue B' }, ['fournisseur_adresse'])).toHaveLength(1)
    expect(corrections({ ...lue, iban: '' }, { ...lue, iban: 'FR1' }, ['iban'])).toEqual([])
    const [l] = lue.lignes
    expect(corrections(lue, { ...lue, lignes: [{ ...l, designation: 'Entretien annuel', tva: '10' }, { ...l, designation: 'Port' }] }))
      .toEqual(['Ligne 1 désignation Entretien → Entretien annuel', 'Ligne 1 TVA 20 → 10', 'Ligne ajoutée : Port'])
    expect(corrections(lue, { ...lue, lignes: [] })).toEqual(['Ligne 1 retirée : Entretien'])
  })

  it('is one agent, listed for the two companies and not for Expe', () => {
    const def = agentDef('lecture-factures', 'etm')!
    expect(agentDef('lecture-factures', 'trm')).toBe(def)
    expect(agentsDe('etm')).toContain(def)
    expect(agentsDe('trm')).toContain(def)
    expect(agentsDe('expe')).not.toContain(def)
    expect(def.versionInitiale.note.length).toBeLessThanOrEqual(NOTE_MAX)
  })
})
