import { describe, expect, it } from 'vitest'
import { cycleCommandeFil, lotCertifie, urgenceCommandeFil, type FaitsCommandeFil } from './cycle-commande-fil.js'

const recue: FaitsCommandeFil = {
  etat: 1,
  sousRegle: true,
  lotsBio: [],
  nbFactures: 1,
  clotureForcee: null,
  premiereReception: '2026-09-01',
}

describe('cycleCommandeFil', () => {
  it('yarn still awaited = en cours, whatever is missing', () => {
    const c = cycleCommandeFil({ ...recue, etat: 0, nbFactures: 0 })
    expect(c.etape).toBe('en_cours')
    expect(c.attentes).toEqual([])
    expect(c.manques).toEqual(['facture'])
  })

  it('received, invoice attached, no organic lot = terminée', () => {
    expect(cycleCommandeFil(recue).etape).toBe('terminee')
  })

  it('received without any invoice = attente facture', () => {
    const c = cycleCommandeFil({ ...recue, nbFactures: 0 })
    expect(c.etape).toBe('attente')
    expect(c.attentes).toEqual(['facture'])
  })

  it('an organic lot without certificate = attente certificat, counted per lot', () => {
    const c = cycleCommandeFil({
      ...recue,
      lotsBio: [
        { IDstock_fil: 1, lot: 'A', certifie: true, date_entree: '2026-09-01' },
        { IDstock_fil: 2, lot: 'B', certifie: false, date_entree: '2026-09-01' },
      ],
    })
    expect(c.attentes).toEqual(['certificat'])
    expect(c.lots_bio_sans_certificat).toBe(1)
  })

  it('several gaps at once, in a fixed order', () => {
    const c = cycleCommandeFil({
      ...recue,
      nbFactures: 0,
      lotsBio: [{ IDstock_fil: 1, lot: 'A', certifie: false, date_entree: '2026-09-01' }],
    })
    expect(c.attentes).toEqual(['certificat', 'facture'])
  })

  it('an order older than the rule stays terminée, its gaps kept as information', () => {
    const c = cycleCommandeFil({ ...recue, sousRegle: false, nbFactures: 0 })
    expect(c.etape).toBe('terminee')
    expect(c.attentes).toEqual([])
    expect(c.manques).toEqual(['facture'])
  })

  it('« Clôturer quand même » terminates despite the gaps', () => {
    const forcee = { le: '2026-10-13T10:00', par: 'Pierre-Emmanuel Roux', motif: 'Fournisseur sans certificat' }
    const c = cycleCommandeFil({ ...recue, nbFactures: 0, clotureForcee: forcee })
    expect(c.etape).toBe('terminee')
    expect(c.cloture_forcee).toEqual(forcee)
    expect(c.manques).toEqual(['facture'])
  })

  it('a forced close does not survive reopening the order', () => {
    const forcee = { le: '2026-10-13T10:00', par: null, motif: 'x' }
    const c = cycleCommandeFil({ ...recue, etat: 0, clotureForcee: forcee })
    expect(c.etape).toBe('en_cours')
    expect(c.cloture_forcee).toBeNull()
  })
})

describe('lotCertifie', () => {
  it('a certificate naming the lot covers it', () => {
    expect(lotCertifie(7, [{ lots: [7, 8] }])).toBe(true)
  })
  it('a certificate naming other lots does not', () => {
    expect(lotCertifie(9, [{ lots: [7, 8] }])).toBe(false)
  })
  it('a certificate naming no lot covers every lot of the order', () => {
    expect(lotCertifie(9, [{ lots: [7] }, { lots: [] }])).toBe(true)
  })
  it('no certificate covers nothing', () => {
    expect(lotCertifie(9, [])).toBe(false)
  })
})

describe('urgenceCommandeFil — red only (2026-12-01)', () => {
  const today = '2026-10-13'
  const enCours = cycleCommandeFil({ ...recue, etat: 0 })
  const livraison = (date: string, relancee = false) => ({
    delai: null, lignesPressees: 0,
    livraison: { date, joursTotal: 5, joursEcoules: 5, joursRestants: 0, depassee: date <= today, relanceeAujourdhui: relancee, derniereRelance: null, lignes: 1 },
  })

  it('a terminée order is neutral', () => {
    expect(urgenceCommandeFil(cycleCommandeFil(recue), today, null, null, [])).toBeNull()
  })

  it('yarn awaited: red once the date has passed and nobody chased today, never amber before', () => {
    expect(urgenceCommandeFil(enCours, today, null, livraison('2026-10-13'), [])?.niveau).toBe('rouge')
    expect(urgenceCommandeFil(enCours, today, null, livraison('2026-10-13', true), [])).toBeNull()
    expect(urgenceCommandeFil(enCours, today, null, livraison('2026-10-15'), [])).toBeNull()
  })

  it('an urgency whose answer is overdue is red', () => {
    expect(urgenceCommandeFil(enCours, today, 'attente', livraison('2026-10-30'), [])).toBeNull()
    expect(urgenceCommandeFil(enCours, today, 'a_relancer', livraison('2026-10-30'), [])?.raison).toBe('Urgence demandée : relancer le fournisseur')
  })

  it('received: an invoice still to attach is neutral, the request of the documents red once due', () => {
    const sansFacture = cycleCommandeFil({ ...recue, nbFactures: 0, premiereReception: '2026-10-10' })
    expect(urgenceCommandeFil(sansFacture, today, null, null, [])).toBeNull()
    expect(urgenceCommandeFil(sansFacture, '2026-10-26', null, null, [])?.raison).toBe('Facture : demander au fournisseur')
  })

  it('a split to check is red: nobody else does it, the order cannot close before', () => {
    const c = cycleCommandeFil({ ...recue, lignesAArbitrer: 1 })
    expect(urgenceCommandeFil(c, today, null, null, [])).toEqual({ niveau: 'rouge', raison: 'Répartition du fil reçu à vérifier' })
  })
})
