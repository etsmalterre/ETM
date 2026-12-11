import { describe, expect, it } from 'vitest'
import { etapeCommandeFil, rougeEtapeFil, type FaitsMailFil } from './delai-fil.js'
import { cycleCommandeFil, urgenceCommandeFil } from './cycle-commande-fil.js'

const vide: FaitsMailFil = { bonLe: null, relancesDelai: [], relancesRetard: [] }
// Mon 2026-11-30 → Thu 2026-12-03 = 3 working days.
const BON = '2026-11-30'

describe('etapeCommandeFil — attente délai', () => {
  it('gives the supplier 3 working days from the bon, ours to chase the working day after', () => {
    const p = { dateCommande: '2026-11-27', faits: { ...vide, bonLe: BON }, lignes: [{ delai: null, urgenceEnAttente: false }] }
    const e = etapeCommandeFil(p, '2026-12-03')!
    expect(e.delai).toMatchObject({ demandeLe: BON, joursDepuis: 3, joursAccordes: 3, relance: '2026-12-04', aRelancer: false })
    expect(etapeCommandeFil(p, '2026-12-04')!.delai!.aRelancer).toBe(true)
    expect(rougeEtapeFil(etapeCommandeFil(p, '2026-12-04'))).toBe('Délai à relancer')
  })

  it('counts from the order date when no bon was noted', () => {
    const e = etapeCommandeFil({ dateCommande: '2026-11-27', faits: vide, lignes: [{ delai: null, urgenceEnAttente: false }] }, '2026-12-01')!
    expect(e.delai!.demandeLe).toBe('2026-11-27')
    expect(e.delai!.relance).toBe('2026-12-03')
  })

  it('a relance calms it for 2 working days', () => {
    const faits = { ...vide, bonLe: BON, relancesDelai: ['2026-12-04'] }
    const p = { dateCommande: BON, faits, lignes: [{ delai: null, urgenceEnAttente: false }] }
    expect(etapeCommandeFil(p, '2026-12-07')!.delai).toMatchObject({ relance: '2026-12-08', aRelancer: false, derniereRelance: '2026-12-04' })
    expect(etapeCommandeFil(p, '2026-12-08')!.delai!.aRelancer).toBe(true)
  })

  it('does not ask a date already asked through an urgency awaiting its answer', () => {
    const e = etapeCommandeFil({ dateCommande: BON, faits: vide, lignes: [{ delai: null, urgenceEnAttente: true }] }, '2026-12-10')!
    expect(e.delai).toBeNull()
    expect(e.lignesPressees).toBe(1)
  })
})

describe('etapeCommandeFil — livraison', () => {
  it('draws one segment per working day from the demand to the earliest date', () => {
    const e = etapeCommandeFil({
      dateCommande: BON, faits: vide,
      lignes: [{ delai: '2026-12-14', urgenceEnAttente: false }, { delai: '2026-12-11', urgenceEnAttente: false }],
    }, '2026-12-03')!
    expect(e.livraison).toMatchObject({ date: '2026-12-11', joursTotal: 9, joursEcoules: 3, joursRestants: 6, depassee: false, lignes: 2 })
    expect(rougeEtapeFil(e)).toBeNull()
  })

  it('a passed date is red until chased, calm the day of the relance only', () => {
    const lignes = [{ delai: '2026-12-02', urgenceEnAttente: false }]
    const e = etapeCommandeFil({ dateCommande: BON, faits: vide, lignes }, '2026-12-03')!
    expect(e.livraison).toMatchObject({ depassee: true, joursRestants: -1, joursEcoules: e.livraison!.joursTotal })
    expect(rougeEtapeFil(e)).toBe('Livraison du 02/12 dépassée : relancer le fournisseur')
    const faits = { ...vide, relancesRetard: ['2026-12-03'] }
    expect(rougeEtapeFil(etapeCommandeFil({ dateCommande: BON, faits, lignes }, '2026-12-03'))).toBeNull()
    expect(rougeEtapeFil(etapeCommandeFil({ dateCommande: BON, faits, lignes }, '2026-12-04'))).not.toBeNull()
  })

  it('the day of the date is the supplier’s: neutral on it, red the working day after (2026-12-11)', () => {
    const lignes = [{ delai: '2026-12-11', urgenceEnAttente: false }] // a Friday
    expect(etapeCommandeFil({ dateCommande: BON, faits: vide, lignes }, '2026-12-11')!.livraison).toMatchObject({ depassee: false, joursRestants: 0 })
    expect(rougeEtapeFil(etapeCommandeFil({ dateCommande: BON, faits: vide, lignes }, '2026-12-11'))).toBeNull()
    expect(rougeEtapeFil(etapeCommandeFil({ dateCommande: BON, faits: vide, lignes }, '2026-12-14'))).toBe('Livraison du 11/12 dépassée : relancer le fournisseur')
  })

  it('no open line: no step', () => {
    expect(etapeCommandeFil({ dateCommande: BON, faits: vide, lignes: [] }, '2026-12-03')).toBeNull()
  })
})

describe('urgenceCommandeFil with the step', () => {
  const cycle = cycleCommandeFil({ etat: 0, sousRegle: true, lotsBio: [], nbFactures: 0, clotureForcee: null, premiereReception: null })
  it('a line without a date is neutral while the supplier is in time, red once due a relance', () => {
    const p = { dateCommande: BON, faits: vide, lignes: [{ delai: null, urgenceEnAttente: false }] }
    expect(urgenceCommandeFil(cycle, '2026-12-02', null, etapeCommandeFil(p, '2026-12-02'), [])).toBeNull()
    expect(urgenceCommandeFil(cycle, '2026-12-04', null, etapeCommandeFil(p, '2026-12-04'), [])).toEqual({ niveau: 'rouge', raison: 'Délai à relancer' })
  })
  it('never amber before the date', () => {
    const e = etapeCommandeFil({ dateCommande: BON, faits: vide, lignes: [{ delai: '2026-12-05', urgenceEnAttente: false }] }, '2026-12-03')
    expect(urgenceCommandeFil(cycle, '2026-12-03', null, e, [])).toBeNull()
  })
})
