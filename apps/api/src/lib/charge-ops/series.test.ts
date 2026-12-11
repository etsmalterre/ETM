import { describe, expect, it } from 'vitest'
import { msHeureParis } from '../pointage-etat.js'
import {
  AUTRES_ECRANS, bandeTraitement, debutSeau, enAttenteA, filtrerMails, finJourMs, finSeau, mediane, SANS_TRIAGE, seaux, serieEcritures, serieMails,
  type ActiviteSerie, type FiltreMails, type MailSerie, type OptionsMails, type PointMails,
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
    traitePar: null, prepareParTricobot: false, categories: null, reponse: false, envoyePar: 'personne', ...reste,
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
  du: '2026-12-01', au: '2026-12-03', pas: 'jour', partagee: false, categoriesDepuis: null, archivesDepuis: null, expediteursDepuis: null,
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

  it('a personal mailbox no Triage reads has neither categories nor bands', () => {
    const [p] = serieMails([mail({ le: '2026-12-01 09:00', categories: ['qualite'] })], [], opts())
    expect(p.categories).toBeNull()
    expect(p.categoriesParOrigine).toBeNull()
    expect(p.traitement).toBeNull()
  })

  it('a personal mailbox its own Triage reads (isabelle@) has categories, never the bands', () => {
    const [p] = serieMails([mail({ le: '2026-12-01 09:00', categories: ['qualite'] }), mail({ le: '2026-12-01 10:00' })], [], opts({ categoriesDepuis: '2026-12-01' }))
    expect(p.categories).toEqual({ qualite: 1, [SANS_TRIAGE]: 1 })
    expect(p.categoriesParOrigine).not.toBeNull()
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
    expect(p.map((x) => x.categoriesParOrigine)).toEqual([null, { externes: { qualite: 1 }, internes: {}, auto: {} }])
    expect(serieMails([], [], opts({ partagee: true, categoriesDepuis: null }))[0].categoriesParOrigine).toBeNull()
  })

  it('shared mailbox: the categories split by origin add up to the categories, key by key', () => {
    const mails = [
      mail({ le: '2026-12-01 09:00', categories: ['bl_ennoblisseur', 'facture_sous_traitant'] }),
      mail({ le: '2026-12-01 10:00', interne: true, categories: ['bl_ennoblisseur', 'interne'] }),
      // Automatic wins over internal, as for recusAuto.
      mail({ le: '2026-12-01 11:00', automatique: true, interne: true, categories: ['indesirable'] }),
      mail({ le: '2026-12-01 12:00', automatique: true, categories: ['bl_ennoblisseur'] }),
      mail({ le: '2026-12-01 13:00' }),
      mail({ le: '2026-12-01 14:00', interne: true }),
      mail({ le: '2026-12-01 15:00', sens: 'envoye', categories: ['qualite'] }),
    ]
    const [p] = serieMails(mails, [], opts({ partagee: true, categoriesDepuis: '2026-10-05' }))
    expect(p.categoriesParOrigine).toEqual({
      externes: { bl_ennoblisseur: 1, facture_sous_traitant: 1, [SANS_TRIAGE]: 1 },
      internes: { bl_ennoblisseur: 1, interne: 1, [SANS_TRIAGE]: 1 },
      auto: { indesirable: 1, bl_ennoblisseur: 1 },
    })
    const o = p.categoriesParOrigine!
    const cles = new Set([...Object.keys(p.categories!), ...Object.keys(o.externes), ...Object.keys(o.internes), ...Object.keys(o.auto)])
    for (const k of cles) expect((o.externes[k] ?? 0) + (o.internes[k] ?? 0) + (o.auto[k] ?? 0)).toBe(p.categories![k])
  })

  it('sent: replies against new threads, on every mailbox', () => {
    const mails = [
      mail({ le: '2026-12-01 09:00', sens: 'envoye', reponse: true }),
      mail({ le: '2026-12-01 10:00', sens: 'envoye', reponse: true, interne: true }),
      mail({ le: '2026-12-01 11:00', sens: 'envoye' }),
      // A received mail is never a reply of ours.
      mail({ le: '2026-12-01 12:00', reponse: true }),
    ]
    const [p] = serieMails(mails, [], opts())
    expect(p).toMatchObject({ envoyes: 3, envoyesReponses: 2, envoyesInternes: 1 })
  })

  it('sent: who sent adds up to the sent mails; null before the first day the sender is known', () => {
    const mails = [
      mail({ le: '2026-12-01 09:00', sens: 'envoye', envoyePar: 'application' }),
      mail({ le: '2026-12-02 09:00', sens: 'envoye' }),
      mail({ le: '2026-12-02 10:00', sens: 'envoye', envoyePar: 'application' }),
      mail({ le: '2026-12-02 11:00', sens: 'envoye', envoyePar: 'tricobot' }),
      mail({ le: '2026-12-02 12:00', envoyePar: 'application' }),
    ]
    const p = serieMails(mails, [], opts({ expediteursDepuis: '2026-12-02' }))
    expect(p.map((x) => x.envoyesPar)).toEqual([null, { personne: 1, tricobot: 1, application: 1 }, { personne: 0, tricobot: 0, application: 0 }])
    for (const x of p) if (x.envoyesPar) expect(x.envoyesPar.personne + x.envoyesPar.tricobot + x.envoyesPar.application).toBe(x.envoyes)
    // No day known at all, on any mailbox: null, never zeros.
    expect(serieMails(mails, [], opts()).every((x) => x.envoyesPar === null)).toBe(true)
    // A bucket that straddles the day: only the mails sent from that day on are
    // told apart (the one of the 1st is in `envoyes` alone), whatever the step.
    const [sem] = serieMails(mails, [], opts({ du: '2026-11-30', au: '2026-12-06', pas: 'semaine', expediteursDepuis: '2026-12-02' }))
    expect(sem.envoyesPar).toEqual({ personne: 1, tricobot: 1, application: 1 })
    expect(sem.envoyes).toBe(4)
    // A bucket whose days from that one are all after `au`: still null.
    const [avant] = serieMails(mails, [], opts({ du: '2026-11-30', au: '2026-12-01', pas: 'semaine', expediteursDepuis: '2026-12-02' }))
    expect(avant.envoyesPar).toBeNull()
  })

  it('shared mailbox: the sent mails by the categories of their thread, null where the categories are', () => {
    const mails = [
      mail({ le: '2026-12-01 09:00', sens: 'envoye', reponse: true, categories: ['bl_ennoblisseur', 'qualite'] }),
      mail({ le: '2026-12-01 10:00', sens: 'envoye', reponse: true, categories: ['qualite'] }),
      // A reply in a thread the Triage never saw, and a new thread.
      mail({ le: '2026-12-01 11:00', sens: 'envoye', reponse: true }),
      mail({ le: '2026-12-01 12:00', sens: 'envoye' }),
      mail({ le: '2026-12-01 13:00', categories: ['transport'] }),
    ]
    const [p] = serieMails(mails, [], opts({ partagee: true, categoriesDepuis: '2026-10-05' }))
    expect(p.categoriesEnvoyes).toEqual({ bl_ennoblisseur: 1, qualite: 2, [SANS_TRIAGE]: 2 })
    expect(p.categories).toEqual({ transport: 1 })
    // A personal mailbox its own Triage reads: the same rule.
    expect(serieMails(mails, [], opts({ categoriesDepuis: '2026-10-05' }))[0].categoriesEnvoyes).toEqual(p.categoriesEnvoyes)
    // A bucket before the Triage's first day, no Triage at all.
    expect(serieMails(mails, [], opts({ partagee: true, categoriesDepuis: '2026-12-02' }))[0].categoriesEnvoyes).toBeNull()
    expect(serieMails(mails, [], opts({ partagee: true }))[0].categoriesEnvoyes).toBeNull()
  })

  it('shared mailbox: the sent categories split by recipient add up to the sent categories, key by key', () => {
    const mails = [
      mail({ le: '2026-12-01 09:00', sens: 'envoye', categories: ['bl_ennoblisseur', 'qualite'] }),
      mail({ le: '2026-12-01 10:00', sens: 'envoye', interne: true, categories: ['qualite', 'interne'] }),
      mail({ le: '2026-12-01 11:00', sens: 'envoye' }),
      mail({ le: '2026-12-01 12:00', sens: 'envoye', interne: true }),
      // A received internal mail is not a sent one.
      mail({ le: '2026-12-01 13:00', interne: true, categories: ['transport'] }),
    ]
    const [p] = serieMails(mails, [], opts({ partagee: true, categoriesDepuis: '2026-10-05' }))
    expect(p.categoriesEnvoyesParDestinataire).toEqual({
      externes: { bl_ennoblisseur: 1, qualite: 1, [SANS_TRIAGE]: 1 },
      internes: { qualite: 1, interne: 1, [SANS_TRIAGE]: 1 },
    })
    const d = p.categoriesEnvoyesParDestinataire!
    const cles = new Set([...Object.keys(p.categoriesEnvoyes!), ...Object.keys(d.externes), ...Object.keys(d.internes)])
    for (const k of cles) expect((d.externes[k] ?? 0) + (d.internes[k] ?? 0)).toBe(p.categoriesEnvoyes![k])
    // Null where the sent categories are: before the Triage's first day, no Triage.
    expect(serieMails(mails, [], opts({ categoriesDepuis: '2026-10-05' }))[0].categoriesEnvoyesParDestinataire).toEqual(p.categoriesEnvoyesParDestinataire)
    expect(serieMails(mails, [], opts({ partagee: true, categoriesDepuis: '2026-12-02' }))[0].categoriesEnvoyesParDestinataire).toBeNull()
    expect(serieMails(mails, [], opts({ partagee: true }))[0].categoriesEnvoyesParDestinataire).toBeNull()
    // Not null: both keys are there, even empty.
    expect(serieMails([], [], opts({ partagee: true, categoriesDepuis: '2026-10-05' }))[0].categoriesEnvoyesParDestinataire).toEqual({ externes: {}, internes: {} })
  })

  it('a mail from before the Triage’s first day is under no category, whatever the step', () => {
    const mails = [
      mail({ le: '2026-10-02 09:00' }),
      mail({ le: '2026-10-02 10:00', sens: 'envoye' }),
      mail({ le: '2026-10-06 09:00', categories: ['qualite'] }),
      mail({ le: '2026-10-07 09:00' }),
    ]
    const o = { du: '2026-10-01', au: '2026-10-31', partagee: true, categoriesDepuis: '2026-10-05' }
    const somme = (pas: 'jour' | 'mois') => serieMails(mails, [], opts({ ...o, pas })).reduce((n, p) => n + Object.values(p.categories ?? {}).reduce((a, b) => a + b, 0), 0)
    const [mois] = serieMails(mails, [], opts({ ...o, pas: 'mois' }))
    expect(mois.categories).toEqual({ qualite: 1, [SANS_TRIAGE]: 1 })
    expect(mois.categoriesEnvoyes).toEqual({})
    expect(mois.recus).toBe(3)
    expect(somme('jour')).toBe(somme('mois'))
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

describe('filtrerMails: the list behind a chart part is the series’ number', () => {
  // A varied month on the shared mailbox, the Triage starting on the 3rd.
  const mails: MailSerie[] = [
    mail({ le: '2026-12-01 09:00' }),
    mail({ le: '2026-12-01 10:00', sens: 'envoye' }),
    mail({ le: '2026-12-03 09:00', categories: ['bl_ennoblisseur', 'qualite'] }),
    mail({ le: '2026-12-03 10:00', interne: true, categories: ['interne'] }),
    mail({ le: '2026-12-03 11:00', automatique: true, interne: true, categories: ['indesirable'] }),
    mail({ le: '2026-12-04 09:00', prepareParTricobot: true, categories: ['bl_ennoblisseur'] }),
    mail({ le: '2026-12-04 10:00', traitePar: 'tricobot', categories: ['bl_ennoblisseur', 'transport'] }),
    mail({ le: '2026-12-04 11:00' }),
    mail({ le: '2026-12-04 12:00', automatique: true }),
    mail({ le: '2026-12-05 09:00', sens: 'envoye', reponse: true, categories: ['bl_ennoblisseur', 'qualite'] }),
    mail({ le: '2026-12-05 10:00', sens: 'envoye', interne: true, envoyePar: 'application', categories: ['qualite'] }),
    mail({ le: '2026-12-05 11:00', sens: 'envoye', envoyePar: 'tricobot' }),
    mail({ le: '2026-12-08 09:00', categories: ['qualite'] }),
    // Outside the period asked.
    mail({ le: '2026-12-20 09:00', categories: ['qualite'] }),
  ]
  const du = '2026-12-01'
  const au = '2026-12-10'
  // The Triage starts on the 3rd, the sender is known from the 5th at 00:00.
  const ctx = { partagee: true, categoriesDepuis: '2026-12-03', expediteursDepuis: '2026-12-05' }
  const points = (pas: 'jour' | 'semaine' | 'mois') => serieMails(mails, [], opts({ du, au, pas, ...ctx }))
  const somme = (pas: 'jour' | 'semaine' | 'mois', lire: (p: PointMails) => number | undefined) => points(pas).reduce((n, p) => n + (lire(p) ?? 0), 0)
  const total = (f: FiltreMails) => filtrerMails(mails, ctx, f, du, au).mails.length

  it.each(['jour', 'semaine', 'mois'] as const)('each filter gives the series’ sum by %s', (pas) => {
    expect(total({ sens: 'recu' })).toBe(somme(pas, (p) => p.recus + p.recusAuto))
    expect(total({ sens: 'envoye' })).toBe(somme(pas, (p) => p.envoyes))
    expect(total({ sens: 'recu', origine: 'externes' })).toBe(somme(pas, (p) => p.recusExternes))
    expect(total({ sens: 'recu', origine: 'internes' })).toBe(somme(pas, (p) => p.recusInternes))
    expect(total({ sens: 'recu', origine: 'auto' })).toBe(somme(pas, (p) => p.recusAuto))
    expect(total({ sens: 'envoye', destinataire: 'internes' })).toBe(somme(pas, (p) => p.envoyesInternes))
    expect(total({ sens: 'envoye', destinataire: 'externes' })).toBe(somme(pas, (p) => p.envoyes - p.envoyesInternes))
    for (const b of ['personne', 'tricobotPuisPersonne', 'tricobot'] as const) {
      expect(total({ sens: 'recu', traitement: b })).toBe(somme(pas, (p) => p.traitement?.[b]))
    }
    for (const e of ['personne', 'tricobot', 'application'] as const) {
      expect(total({ sens: 'envoye', expediteur: e })).toBe(somme(pas, (p) => p.envoyesPar?.[e]))
    }
    for (const k of ['bl_ennoblisseur', 'qualite', 'interne', 'indesirable', 'transport', SANS_TRIAGE]) {
      expect(total({ sens: 'recu', categories: [k] })).toBe(somme(pas, (p) => p.categories?.[k]))
      expect(total({ sens: 'envoye', categories: [k] })).toBe(somme(pas, (p) => p.categoriesEnvoyes?.[k]))
      for (const o of ['externes', 'internes', 'auto'] as const) {
        expect(total({ sens: 'recu', categories: [k], origine: o })).toBe(somme(pas, (p) => p.categoriesParOrigine?.[o][k]))
      }
      for (const d of ['externes', 'internes'] as const) {
        expect(total({ sens: 'envoye', categories: [k], destinataire: d })).toBe(somme(pas, (p) => p.categoriesEnvoyesParDestinataire?.[d][k]))
      }
    }
  })

  it('the series filtered by categories: each total = the list of the same chips, a mail in two counted once', () => {
    const chips = ['bl_ennoblisseur', 'qualite']
    for (const pas of ['jour', 'semaine', 'mois'] as const) {
      const p = serieMails(mails, [], opts({ du, au, pas, ...ctx, categories: chips }))
      const s = (lire: (x: PointMails) => number | undefined) => p.reduce((n, x) => n + (lire(x) ?? 0), 0)
      const liste = (f: Omit<FiltreMails, 'categories'>) => filtrerMails(mails, ctx, { ...f, categories: chips }, du, au)
      // Received: 4 mails (one in BL + qualité), none automatic.
      expect(s((x) => x.recus + x.recusAuto)).toBe(liste({ sens: 'recu' }).mails.length)
      expect(s((x) => x.recus)).toBe(4)
      // Sent: by their thread's categories (the 5th's two), the third one has none.
      expect(s((x) => x.envoyes)).toBe(liste({ sens: 'envoye' }).mails.length)
      expect(s((x) => x.envoyes)).toBe(2)
      for (const b of ['personne', 'tricobotPuisPersonne', 'tricobot'] as const) {
        expect(s((x) => x.traitement?.[b])).toBe(liste({ sens: 'recu', traitement: b }).mails.length)
      }
      for (const e of ['personne', 'tricobot', 'application'] as const) {
        expect(s((x) => x.envoyesPar?.[e])).toBe(liste({ sens: 'envoye', expediteur: e }).mails.length)
      }
      // The category stacks hold the asked keys only, and add up to `occurrences`.
      expect(Object.keys(p.reduce((o, x) => ({ ...o, ...x.categories }), {})).sort()).toEqual(chips)
      expect(s((x) => (x.categories?.bl_ennoblisseur ?? 0) + (x.categories?.qualite ?? 0))).toBe(liste({ sens: 'recu' }).occurrences)
      expect(s((x) => (x.categoriesEnvoyes?.bl_ennoblisseur ?? 0) + (x.categoriesEnvoyes?.qualite ?? 0))).toBe(liste({ sens: 'envoye' }).occurrences)
    }
  })

  it('the series filtered by categories: waiting mails and handling time follow the chips', () => {
    const suivis = [
      mail({ le: '2026-12-03 09:00', categories: ['qualite'] }),
      mail({ le: '2026-12-03 10:00', categories: ['transport'] }),
      mail({ le: '2026-12-03 11:00', categories: ['qualite'], archiveLe: '2026-12-04 11:00' }),
      mail({ le: '2026-12-03 12:00', categories: ['transport'], archiveLe: '2026-12-04 08:00' }),
      // Before the Triage: no category, never under a chip.
      mail({ le: '2026-12-01 09:00' }),
    ]
    const o = opts({ du, au, ...ctx, archivesDepuis: '2026-12-01', categories: ['qualite'] })
    const p = serieMails([], suivis, o)
    const jour = (j: string) => p.find((x) => x.debut === j)!
    expect(jour('2026-12-03').enAttente).toBe(2)
    expect(jour('2026-12-05').enAttente).toBe(1)
    expect(jour('2026-12-04')).toMatchObject({ delaiMedianH: 24, delaiN: 1 })
    // Unfiltered, the same day holds both.
    const tous = serieMails([], suivis, { ...o, categories: undefined })
    expect(tous.find((x) => x.debut === '2026-12-03')!.enAttente).toBe(5)
    expect(tous.find((x) => x.debut === '2026-12-04')).toMatchObject({ delaiN: 2 })
  })

  it('several categories: the mail is listed once, `occurrences` is what the stacked segment adds up to', () => {
    const l = filtrerMails(mails, ctx, { sens: 'recu', categories: ['bl_ennoblisseur', 'qualite', 'transport'] }, du, au)
    // 3 BL + 2 qualité + 1 transport in the series, over 4 mails.
    expect(l.occurrences).toBe(somme('jour', (p) => (p.categories?.bl_ennoblisseur ?? 0) + (p.categories?.qualite ?? 0) + (p.categories?.transport ?? 0)))
    expect(l.occurrences).toBe(6)
    expect(l.mails).toHaveLength(4)
    // Without a category filter, both are the number of mails.
    const tous = filtrerMails(mails, ctx, { sens: 'recu' }, du, au)
    expect(tous.occurrences).toBe(tous.mails.length)
  })

  it('newest first, with each mail’s classification; a mail before the Triage has no category', () => {
    const l = filtrerMails(mails, ctx, { sens: 'recu' }, du, au)
    expect(l.mails.map((x) => x.mail.leMs)).toEqual([...l.mails.map((x) => x.mail.leMs)].sort((a, b) => b - a))
    expect(l.mails[0].classement).toEqual({ sens: 'recu', origine: 'externes', destinataire: null, categories: ['qualite'], traitement: 'personne', envoyePar: null })
    expect(l.mails[l.mails.length - 1].classement.categories).toBeNull()
    expect(total({ sens: 'recu', categories: [SANS_TRIAGE] })).toBe(2)
  })

  it('a mail sent before the first day the sender is known has no sender, and no sender filter finds it', () => {
    const envoyes = filtrerMails(mails, ctx, { sens: 'envoye' }, du, au).mails
    expect(envoyes.map((x) => [x.mail.jour, x.classement.envoyePar])).toEqual([
      ['2026-12-05', 'tricobot'], ['2026-12-05', 'application'], ['2026-12-05', 'personne'], ['2026-12-01', null],
    ])
    expect(total({ sens: 'envoye', expediteur: 'personne' })).toBe(1)
    // Nothing says at all: no mail has a sender.
    const sans = { ...ctx, expediteursDepuis: null }
    expect(filtrerMails(mails, sans, { sens: 'envoye' }, du, au).mails.every((x) => x.classement.envoyePar === null)).toBe(true)
    expect(filtrerMails(mails, sans, { sens: 'envoye', expediteur: 'personne' }, du, au).mails).toHaveLength(0)
  })

  it('a personal mailbox: no category, no band, the rest holds', () => {
    const perso = { partagee: false, categoriesDepuis: null, expediteursDepuis: null }
    expect(filtrerMails(mails, perso, { sens: 'recu', categories: ['qualite'] }, du, au).mails).toHaveLength(0)
    expect(filtrerMails(mails, perso, { sens: 'recu', traitement: 'personne' }, du, au).mails).toHaveLength(0)
    expect(filtrerMails(mails, perso, { sens: 'recu', origine: 'auto' }, du, au).mails).toHaveLength(2)
  })
})
