import { describe, expect, it } from 'vitest'
import { cycleCommandeFil, urgenceCommandeFil } from './cycle-commande-fil.js'
import { documentsCommandeFil, mailDemandeDocuments, quoiDocuments } from './documents-fil.js'

// Order 728's shape: two organic lots received 2026-11-26, no certificate, no invoice.
const recu = '2026-11-26'
const cycle = (nbFactures = 0, certifie = false) => cycleCommandeFil({
  etat: 1, sousRegle: true, nbFactures, clotureForcee: null, premiereReception: recu,
  lotsBio: [
    { IDstock_fil: 1841, lot: '10574', certifie, date_entree: recu },
    { IDstock_fil: 1842, lot: '10575', certifie, date_entree: recu },
  ],
})

describe('documentsCommandeFil', () => {
  it('asks the certificate from the reception; the invoice is ours to attach for 15 days', () => {
    const d = documentsCommandeFil(cycle(), [], '2026-12-01')!
    expect(d).toMatchObject({ certificats: 2, facture: false, factureAJoindre: true, aDemanderDes: recu, relance: recu, aDemander: true })
    expect(quoiDocuments(d)).toBe('Certificat GOTS')
  })

  it('a request calms it for 10 working days', () => {
    const d = documentsCommandeFil(cycle(), ['2026-12-01'], '2026-12-14')!
    expect(d).toMatchObject({ relance: '2026-12-15', aDemander: false, joursDepuisDemande: 9, derniereDemande: '2026-12-01' })
    expect(documentsCommandeFil(cycle(), ['2026-12-01'], '2026-12-15')!.aDemander).toBe(true)
  })

  it('the invoice joins the request from 15 days after the reception', () => {
    const d = documentsCommandeFil(cycle(), [], '2026-12-11')!
    expect(d).toMatchObject({ facture: true, factureAJoindre: false })
    expect(quoiDocuments(d)).toBe('Certificat GOTS et facture')
  })

  it('invoice alone: nothing to ask before 15 days', () => {
    const d = documentsCommandeFil(cycle(0, true), [], '2026-12-01')!
    expect(d).toMatchObject({ certificats: 0, aDemanderDes: '2026-12-11', aDemander: false, factureAJoindre: true })
  })

  it('nothing missing, or yarn still awaited: null', () => {
    expect(documentsCommandeFil(cycle(1, true), [], '2026-12-01')).toBeNull()
    expect(documentsCommandeFil({ ...cycle(), etape: 'en_cours' }, [], '2026-12-01')).toBeNull()
  })
})

describe('urgenceCommandeFil with the requests', () => {
  it('red while the request is due, neutral once asked — an invoice to attach included', () => {
    expect(urgenceCommandeFil(cycle(), '2026-12-01', null, null, [])).toEqual({ niveau: 'rouge', raison: 'Certificat GOTS : demander au fournisseur' })
    expect(urgenceCommandeFil(cycle(1), '2026-12-02', null, null, ['2026-12-01'])).toBeNull()
    expect(urgenceCommandeFil(cycle(), '2026-12-02', null, null, ['2026-12-01'])).toBeNull()
  })
})

describe('mailDemandeDocuments', () => {
  it('names the supplier lots and the invoice', () => {
    const m = mailDemandeDocuments({ numero: 728, commandeLe: '2026-10-22', recuLe: recu, lots: ['K215495', 'K215496'], facture: true, derniereDemande: '2026-12-01' })
    expect(m.subject).toBe('Relance — Documents de notre commande N°728 — ETS Malterre')
    expect(m.body).toContain('- le certificat de transaction GOTS des lots K215495, K215496\n- votre facture')
    expect(m.body).toContain('Malgré notre demande du 01/12/2026')
  })
})
