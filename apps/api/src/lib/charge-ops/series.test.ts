import { describe, expect, it } from 'vitest'
import { msHeureParis } from '../pointage-etat.js'
import {
  AUTRES_ECRANS, bandeTraitement, debutSeau, enAttenteA, finJourMs, finSeau, mediane, SANS_TRIAGE, seaux, serieEcritures, serieMails,
  type ActiviteSerie, type MailSerie, type OptionsMails,
} from './series.js'

/** A Paris wall-clock instant, `2026-12-01 10:30`. */
const ms = (t: string) => {
  const [j, h = '00:00'] = t.split(' ')
  const [y, m, d] = j.split('-').map(Number)
  const [hh, mm] = h.split(':').map(Number)
  return msHeureParis(y, m, d, hh, mm)
}

describe('buckets', () => {
  it('a week starts on Monday, a month on the 1st', () => {
    expect(debutSeau('2026-12-03', 'jour')).toBe('2026-12-03')
    expect(debutSeau('2026-12-03', 'semaine')).toBe('2026-11-30') // Thursday → Monday
    expect(debutSeau('2026-11-30', 'semaine')).toBe('2026-11-30') // Monday
    expect(debutSeau('2026-12-06', 'semaine')).toBe('2026-11-30') // Sunday
    expect(debutSeau('2026-12-03', 'mois')).toBe('2026-12-01')
  })

  it('a bucket ends on its last day', () => {
    expect(finSeau('2026-12-03', 'jour')).toBe('2026-12-03')
    expect(finSeau('2026-11-30', 'semaine')).toBe('2026-12-06')
    expect(finSeau('2026-02-01', 'mois')).toBe('2026-02-28')
    expect(finSeau('2028-02-01', 'mois')).toBe('2028-02-29')
  })

  it('every bucket touching the period, empty ones included', () => {
    expect(seaux('2026-12-01', '2026-12-03', 'jour')).toEqual(['2026-12-01', '2026-12-02', '2026-12-03'])
    expect(seaux('2026-12-03', '2026-12-15', 'semaine')).toEqual(['2026-11-30', '2026-12-07', '2026-12-14'])
    expect(seaux('2026-11-15', '2027-01-02', 'mois')).toEqual(['2026-11-01', '2026-12-01', '2027-01-01'])
    expect(seaux('2026-12-05', '2026-12-01', 'jour')).toEqual([])
  })

  it('a Paris day ends at midnight, summer and winter', () => {
    expect(finJourMs('2026-12-04')).toBe(Date.UTC(2026, 11, 4, 23, 0))
    expect(finJourMs('2026-07-04')).toBe(Date.UTC(2026, 6, 4, 22, 0))
  })
})

describe('mediane', () => {
  it('the middle value, the mean of the two middle ones, null when empty', () => {
    expect(mediane([5, 1, 9])).toBe(5)
    expect(mediane([4, 1, 2, 9])).toBe(3)
    expect(mediane([])).toBeNull()
  })
})

const mail = (x: Partial<MailSerie> & { le: string; archiveLe?: string }): MailSerie => {
  const { le, archiveLe, ...reste } = x
  return {
    jour: le.slice(0, 10), leMs: ms(le), sens: 'recu', automatique: false, interne: false,
    archive: archiveLe !== undefined, archiveLeMs: archiveLe ? ms(archiveLe) : null, archiveJour: archiveLe ? archiveLe.slice(0, 10) : null,
    traitePar: null, prepareParTricobot: false, categories: null, ...reste,
  }
}

describe('bandeTraitement', () => {
  it('Tricobot alone, Tricobot then a person, a person alone', () => {
    expect(bandeTraitement({ traitePar: 'tricobot', prepareParTricobot: false })).toBe('tricobot')
    // He prepared it, then went on to archive it himself: his alone.
    expect(bandeTraitement({ traitePar: 'tricobot', prepareParTricobot: true })).toBe('tricobot')
    expect(bandeTraitement({ traitePar: null, prepareParTricobot: true })).toBe('tricobotPuisPersonne')
    expect(bandeTraitement({ traitePar: null, prepareParTricobot: false })).toBe('personne')
  })
})

describe('enAttenteA', () => {
  const soir = ms('2026-12-02 00:00') // end of 2026-12-01
  it('received before, not out of the inbox by then', () => {
    expect(enAttenteA(mail({ le: '2026-12-01 10:00' }), soir)).toBe(true)
    expect(enAttenteA(mail({ le: '2026-12-01 10:00', archiveLe: '2026-12-02 09:00' }), soir)).toBe(true)
    expect(enAttenteA(mail({ le: '2026-12-01 10:00', archiveLe: '2026-12-01 16:00' }), soir)).toBe(false)
  })

  it('not yet received, or sent: never waiting', () => {
    expect(enAttenteA(mail({ le: '2026-12-02 08:00' }), soir)).toBe(false)
    expect(enAttenteA(mail({ le: '2026-12-01 10:00', sens: 'envoye' }), soir)).toBe(false)
  })

  it('archived at an hour nobody saw: taken as gone', () => {
    expect(enAttenteA(mail({ le: '2026-12-01 10:00', archive: true }), soir)).toBe(false)
  })
})

const opts = (x: Partial<OptionsMails> = {}): OptionsMails => ({
  du: '2026-12-01', au: '2026-12-03', pas: 'jour', partagee: false, categoriesDepuis: null, archivesDepuis: null,
  maintenantMs: ms('2026-12-10 12:00'), ...x,
})

describe('serieMails', () => {
  it('received without the automatic ones, split internal / external; sent with its internal share', () => {
    const mails = [
      mail({ le: '2026-12-01 09:00' }),
      mail({ le: '2026-12-01 10:00', interne: true }),
      mail({ le: '2026-12-01 11:00', automatique: true }),
      mail({ le: '2026-12-01 12:00', sens: 'envoye' }),
      mail({ le: '2026-12-01 13:00', sens: 'envoye', interne: true }),
      mail({ le: '2026-12-03 09:00' }),
    ]
    const p = serieMails(mails, [], opts())
    expect(p.map((x) => x.debut)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03'])
    expect(p[0]).toMatchObject({ recus: 2, recusAuto: 1, recusInternes: 1, recusExternes: 1, envoyes: 2, envoyesInternes: 1 })
    expect(p[1]).toMatchObject({ recus: 0, recusAuto: 0, envoyes: 0 })
    expect(p[2]).toMatchObject({ recus: 1, recusExternes: 1 })
  })

  it('a personal mailbox has neither categories nor bands', () => {
    const [p] = serieMails([mail({ le: '2026-12-01 09:00', categories: ['qualite'] })], [], opts({ categoriesDepuis: '2026-10-05' }))
    expect(p.categories).toBeNull()
    expect(p.traitement).toBeNull()
  })

  it('shared mailbox: a mail with several categories is counted in each, one without a run in its own bucket', () => {
    const mails = [
      mail({ le: '2026-12-01 09:00', categories: ['bl_ennoblisseur', 'facture_sous_traitant'] }),
      mail({ le: '2026-12-01 10:00', categories: ['bl_ennoblisseur'] }),
      mail({ le: '2026-12-01 11:00', automatique: true, categories: ['indesirable'] }),
      mail({ le: '2026-12-01 12:00' }),
      mail({ le: '2026-12-01 13:00', sens: 'envoye', categories: ['qualite'] }),
    ]
    const [p] = serieMails(mails, [], opts({ partagee: true, categoriesDepuis: '2026-10-05' }))
    expect(p.categories).toEqual({ bl_ennoblisseur: 2, facture_sous_traitant: 1, indesirable: 1, [SANS_TRIAGE]: 1 })
  })

  it('no category before the Triage’s first day: null, never zeros', () => {
    const o = opts({ du: '2026-09-28', au: '2026-10-11', pas: 'semaine', partagee: true, categoriesDepuis: '2026-10-05' })
    const p = serieMails([mail({ le: '2026-09-29 09:00' }), mail({ le: '2026-10-06 09:00', categories: ['qualite'] })], [], o)
    expect(p.map((x) => x.categories)).toEqual([null, { qualite: 1 }])
    expect(serieMails([], [], opts({ partagee: true, categoriesDepuis: null }))[0].categories).toBeNull()
  })

  it('shared mailbox: the three bands over the received non-automatic mails', () => {
    const mails = [
      mail({ le: '2026-12-01 09:00', traitePar: 'tricobot' }),
      mail({ le: '2026-12-01 10:00', prepareParTricobot: true }),
      mail({ le: '2026-12-01 11:00' }),
      mail({ le: '2026-12-01 12:00' }),
      mail({ le: '2026-12-01 13:00', automatique: true, traitePar: 'tricobot' }),
      mail({ le: '2026-12-01 14:00', sens: 'envoye' }),
    ]
    const [p] = serieMails(mails, [], opts({ partagee: true }))
    expect(p.traitement).toEqual({ tricobot: 1, tricobotPuisPersonne: 1, personne: 2 })
    expect(p.recus).toBe(4)
  })

  it('waiting at the end of each day, from the first dated archive only', () => {
    const suivis = [
      mail({ le: '2026-11-28 09:00' }), // still waiting
      mail({ le: '2026-12-01 09:00', archiveLe: '2026-12-02 10:00' }),
      mail({ le: '2026-12-02 09:00', archiveLe: '2026-12-02 15:00' }),
      mail({ le: '2026-12-03 09:00', automatique: true }),
    ]
    const p = serieMails([], suivis, opts({ archivesDepuis: '2026-12-02' }))
    expect(p.map((x) => [x.enAttente, x.enAttenteAuto])).toEqual([[null, null], [1, 0], [1, 1]])
  })

  it('the current bucket is read now, not at an evening still to come', () => {
    const suivis = [mail({ le: '2026-12-03 09:00' }), mail({ le: '2026-12-03 18:00' })]
    const p = serieMails([], suivis, opts({ archivesDepuis: '2026-12-01', maintenantMs: ms('2026-12-03 12:00') }))
    expect(p[2].enAttente).toBe(1)
  })

  it('a week is read at its last evening, or at the end of the period', () => {
    const suivis = [mail({ le: '2026-12-02 09:00', archiveLe: '2026-12-05 09:00' })]
    const semaine = { du: '2026-11-30', pas: 'semaine' as const, archivesDepuis: '2026-11-30' }
    expect(serieMails([], suivis, opts({ ...semaine, au: '2026-12-06' }))[0].enAttente).toBe(0)
    expect(serieMails([], suivis, opts({ ...semaine, au: '2026-12-03' }))[0].enAttente).toBe(1)
  })

  it('handling time: the median, on the day the mail left the inbox', () => {
    const suivis = [
      mail({ le: '2026-12-01 09:00', archiveLe: '2026-12-02 10:00' }), // 25 h
      mail({ le: '2026-12-02 09:00', archiveLe: '2026-12-02 11:00' }), // 2 h
      mail({ le: '2026-12-02 09:00', archiveLe: '2026-12-02 13:00' }), // 4 h
      mail({ le: '2026-12-02 09:00', archiveLe: '2026-12-02 09:30', automatique: true }),
      mail({ le: '2026-12-02 09:00', archive: true }), // hour unknown
    ]
    const p = serieMails([], suivis, opts({ archivesDepuis: '2026-12-02' }))
    expect(p.map((x) => [x.delaiMedianH, x.delaiN])).toEqual([[null, 0], [4, 3], [null, 0]])
  })

  it('nothing outside the period is counted', () => {
    const p = serieMails([mail({ le: '2026-11-30 23:00' }), mail({ le: '2026-12-04 00:30' })], [], opts())
    expect(p.reduce((n, x) => n + x.recus, 0)).toBe(0)
  })
})

const ligne = (x: Partial<ActiviteSerie> = {}): ActiviteSerie => ({
  jour: '2026-12-01', compte: 'u4', ecran: '/clients/commandes', gestes: 10, ecritures: 14, refus: 1, propositions: 0, ...x,
})

describe('serieEcritures', () => {
  const o = { du: '2026-12-01', au: '2026-12-03', pas: 'jour' as const, parCompte: true, maxEcrans: 2 }

  it('one point per bucket, the measures summed', () => {
    const { points } = serieEcritures([ligne(), ligne({ ecran: '/finis/stock', gestes: 3, ecritures: 3, refus: 0 }), ligne({ jour: '2026-12-03' })], o)
    expect(points.map((p) => [p.debut, p.gestes, p.ecritures, p.refus])).toEqual([
      ['2026-12-01', 13, 17, 1], ['2026-12-02', 0, 0, 0], ['2026-12-03', 10, 14, 1],
    ])
  })

  it('the team view is stacked by account, Tricobot beside with his proposals', () => {
    const { points } = serieEcritures([
      ligne(),
      ligne({ compte: 'u2', gestes: 4, ecritures: 4, refus: 0 }),
      ligne({ compte: 'tricobot', ecran: 'bl-ennoblisseur/bl', gestes: 2, ecritures: 2, refus: 0, propositions: 5 }),
    ], o)
    expect(points[0].parCompte).toEqual({
      u4: { gestes: 10, ecritures: 14, refus: 1, propositions: 0 },
      u2: { gestes: 4, ecritures: 4, refus: 0, propositions: 0 },
      tricobot: { gestes: 2, ecritures: 2, refus: 0, propositions: 5 },
    })
    expect(points[0]).toMatchObject({ gestes: 16, propositions: 5 })
    expect(points[1].parCompte).toEqual({})
  })

  it('one account: no split by account', () => {
    expect(serieEcritures([ligne()], { ...o, parCompte: false }).points[0].parCompte).toBeNull()
  })

  it('the top screens of the PERIOD keep their name, the rest is grouped', () => {
    const { points, ecrans } = serieEcritures([
      ligne({ ecran: '/a', gestes: 1, ecritures: 1, refus: 0 }),
      ligne({ ecran: '/b', gestes: 5, ecritures: 5, refus: 0 }),
      ligne({ ecran: '/c', gestes: 2, ecritures: 2, refus: 0 }),
      ligne({ ecran: '/a', jour: '2026-12-02', gestes: 9, ecritures: 9, refus: 0 }),
      ligne({ ecran: '/d', jour: '2026-12-02', gestes: 1, ecritures: 1, refus: 0 }),
    ], o)
    expect(ecrans.map((e) => [e.ecran, e.gestes])).toEqual([['/a', 10], ['/b', 5], [AUTRES_ECRANS, 3]])
    expect(Object.fromEntries(Object.entries(points[0].parEcran).map(([k, v]) => [k, v.gestes]))).toEqual({ '/a': 1, '/b': 5, [AUTRES_ECRANS]: 2 })
    expect(Object.fromEntries(Object.entries(points[1].parEcran).map(([k, v]) => [k, v.gestes]))).toEqual({ '/a': 9, [AUTRES_ECRANS]: 1 })
  })

  it('Tricobot’s skills rank by what he proposed when he wrote nothing alone', () => {
    const { ecrans } = serieEcritures([
      ligne({ compte: 'tricobot', ecran: 'x/a', gestes: 0, ecritures: 0, refus: 0, propositions: 2 }),
      ligne({ compte: 'tricobot', ecran: 'x/b', gestes: 0, ecritures: 0, refus: 0, propositions: 7 }),
    ], { ...o, maxEcrans: 1 })
    expect(ecrans.map((e) => [e.ecran, e.propositions])).toEqual([['x/b', 7], [AUTRES_ECRANS, 2]])
  })

  it('weeks and months, nothing outside the period', () => {
    const lignes = [ligne({ jour: '2026-11-30' }), ligne({ jour: '2026-12-06' }), ligne({ jour: '2026-12-07' }), ligne({ jour: '2026-12-20' })]
    const s = serieEcritures(lignes, { ...o, du: '2026-11-30', au: '2026-12-13', pas: 'semaine' })
    expect(s.points.map((p) => [p.debut, p.gestes])).toEqual([['2026-11-30', 20], ['2026-12-07', 10]])
    const m = serieEcritures(lignes, { ...o, du: '2026-11-01', au: '2026-12-31', pas: 'mois' })
    expect(m.points.map((p) => [p.debut, p.gestes])).toEqual([['2026-11-01', 10], ['2026-12-01', 30]])
  })
})
