import { describe, expect, it } from 'vitest'
import { ETAT_BON, aujourdHui, etapesBon, jourFr, precisionSuivi, type SuiviBon } from './suivi-transfert'

const suivi = (plus: Partial<SuiviBon>): SuiviBon => ({
  etat: 'a_faire_partir', idenvoi: null, verrouille: false, cree_le: null, nb_racks: null,
  enlevement_prevu: null, livraison_prevue: null, demande_le: null, parti_le: null, livre_le: null,
  ...plus,
})

// Bon 4519 on 2026-12-02: asked on the 1st, gone on the 2nd, due on the 4th.
const BON_4519 = suivi({
  etat: 'en_transit', idenvoi: 1, verrouille: true, cree_le: '2026-12-01', nb_racks: 1,
  enlevement_prevu: '2026-12-02', livraison_prevue: '2026-12-04', demande_le: '2026-12-01', parti_le: '2026-12-02',
})

describe('precisionSuivi', () => {
  it('says what is known of the trip at each step', () => {
    expect(precisionSuivi(suivi({}))).toBe('Dans aucun transport')
    expect(precisionSuivi(suivi({ etat: 'depart_demande', idenvoi: 1 }))).toBe('Enlèvement demandé au transporteur')
    expect(precisionSuivi(suivi({ etat: 'depart_demande', idenvoi: 1, enlevement_prevu: '2026-12-02' }))).toBe('Enlèvement prévu le 02/12/2026')
    expect(precisionSuivi(BON_4519)).toBe('Parti le 02/12/2026 · livraison prévue le 04/12/2026')
    expect(precisionSuivi(suivi({ etat: 'en_transit', idenvoi: 1, parti_le: '2026-12-02' }))).toBe('Parti le 02/12/2026')
    expect(precisionSuivi(suivi({ etat: 'livre', idenvoi: 1, livre_le: '2026-12-04' }))).toBe('Livré le 04/12/2026')
  })
})

describe('etapesBon', () => {
  const lire = (s: SuiviBon, jour = '2026-12-02') => etapesBon(s, jour).map((e) => [e.label, e.avancement, e.legende])

  it('tells the five steps of the transport, with what is known of each', () => {
    expect(lire(BON_4519)).toEqual([
      ['En préparation', 'passee', 'Transport créé le 01/12/2026'],
      ['Prêt à partir', 'passee', '1 rack'],
      ['Départ demandé', 'passee', 'Demandé le 01/12/2026'],
      ['En transit', 'atteinte', 'Parti le 02/12/2026'],
      ['Livré', 'a_venir', 'Livraison prévue le 04/12/2026'],
    ])
  })
  it('puts « à faire partir » ahead while no transport carries the bon', () => {
    expect(lire(suivi({}))).toEqual([
      ['À faire partir', 'atteinte', 'Dans aucun transport'],
      ['En préparation', 'a_venir', ''],
      ['Prêt à partir', 'a_venir', ''],
      ['Départ demandé', 'a_venir', ''],
      ['En transit', 'a_venir', ''],
      ['Livré', 'a_venir', ''],
    ])
  })
  it('gives the days the carrier announced while they are awaited', () => {
    const demande = suivi({ etat: 'depart_demande', idenvoi: 1, verrouille: true, cree_le: '2026-12-01', nb_racks: 7, enlevement_prevu: '2026-12-03', demande_le: '2026-12-01' })
    expect(lire(demande).slice(1)).toEqual([
      ['Prêt à partir', 'passee', '7 racks'],
      ['Départ demandé', 'atteinte', 'Demandé le 01/12/2026'],
      ['En transit', 'a_venir', 'Enlèvement prévu le 03/12/2026'],
      ['Livré', 'a_venir', ''],
    ])
  })
  it('says a planned day gone by in plain words, the day itself is not late', () => {
    expect(lire(BON_4519, '2026-12-04').at(-1)).toEqual(['Livré', 'a_venir', 'Livraison prévue le 04/12/2026'])
    expect(lire(BON_4519, '2026-12-05').at(-1)).toEqual(['Livré', 'a_venir', 'Livraison prévue le 04/12/2026, dépassée'])
    const demande = suivi({ etat: 'depart_demande', idenvoi: 1, enlevement_prevu: '2026-12-03' })
    expect(lire(demande, '2026-12-04')[3]).toEqual(['En transit', 'a_venir', 'Enlèvement prévu le 03/12/2026, dépassé'])
  })
  it('ends on the delivery', () => {
    const livre = etapesBon({ ...BON_4519, etat: 'livre', livre_le: '2026-12-04' }, '2026-12-10')
    expect(livre.map((e) => e.avancement)).toEqual(['passee', 'passee', 'passee', 'passee', 'atteinte'])
    expect(livre.at(-1)?.legende).toBe('Livré le 04/12/2026')
  })
})

describe('the state pill', () => {
  it('is a state, never an action: neither red nor amber', () => {
    for (const meta of Object.values(ETAT_BON)) expect(meta.classes).not.toMatch(/red|amber|destructive|warning|orange|gold/)
  })
  it('reads a day in French', () => {
    expect(jourFr('2026-12-04')).toBe('04/12/2026')
    expect(jourFr(null)).toBe('')
    expect(aujourdHui(new Date(2026, 11, 2, 23, 30))).toBe('2026-12-02')
  })
})
