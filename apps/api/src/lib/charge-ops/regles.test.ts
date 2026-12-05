import { describe, expect, it } from 'vitest'
import {
  agregerJournal, agregerTricobot, appDe, decalerJour, ecranDe, fenetresMois, FRAICHEUR_ARCHIVE_MS, heureArchive, ID_TRICOBOT,
  correspondantDe, CORRESPONDANT_MAX, jourDe, ligneMail, OBJET_MAX, PASSE_ARCHIVES_MAX_MS, texteConserve, premierJourRecalculable, type EnteteUtile, type LigneJournal, type PointAgent,
} from './regles.js'
import { BOITES_CHARGE } from './boites.js'

const T = Date.UTC(2026, 11, 4, 9, 0, 0) // 2026-12-04 10:00 Paris

const entete = (x: Partial<EnteteUtile> = {}): EnteteUtile => ({
  boite: 'contact@etsmalterre.com', id: 'g1', threadId: 't1', de: 'client@exemple.fr', deNom: 'Client Exemple', a: ['contact@etsmalterre.com'], cc: [],
  sujet: 'Commande 3944',
  date: T, envoye: false, archive: false, automatique: false, ...x,
})

describe('the followed mailboxes', () => {
  it('are the four Vincent named, never Pierrot’s', () => {
    expect([...BOITES_CHARGE].sort()).toEqual([
      'contact@etsmalterre.com', 'isabelle@etsmalterre.com', 'l.tellier@etsmalterre.com', 'n.antonino@etsmalterre.com',
    ])
  })
})

describe('ligneMail', () => {
  it('a received mail from outside, still in the inbox', () => {
    expect(ligneMail(entete(), new Date(T + 60_000))).toEqual({
      boite: 'contact@etsmalterre.com', gmailId: 'g1', threadId: 't1', le: new Date(T), sens: 'recu',
      automatique: false, interne: false, archive: false, archiveLe: null,
      objet: 'Commande 3944', correspondant: 'Client Exemple <client@exemple.fr>',
    })
  })

  it('keeps the subject and the correspondent, and nothing else of the content', () => {
    const l = ligneMail(entete(), new Date(T))
    expect(Object.keys(l).sort()).toEqual(['archive', 'archiveLe', 'automatique', 'boite', 'correspondant', 'gmailId', 'interne', 'le', 'objet', 'sens', 'threadId'])
  })

  it('past one year, neither the subject nor the correspondent is kept', () => {
    const unAn = 365 * 86_400_000
    expect(ligneMail(entete(), null, new Date(T + unAn - 1000))).toMatchObject({ objet: 'Commande 3944', correspondant: 'Client Exemple <client@exemple.fr>' })
    expect(ligneMail(entete(), null, new Date(T + unAn + 1000))).toMatchObject({ objet: null, correspondant: null })
    expect(texteConserve(T, T + unAn)).toBe(true)
    expect(texteConserve(T, T + unAn + 1)).toBe(false)
  })

  it('a mail without a subject is read and empty, not unknown; a long one is cut', () => {
    expect(ligneMail(entete({ sujet: '  ' }), new Date(T)).objet).toBe('')
    expect(ligneMail(entete({ sujet: 'Re:\r\n  commande' }), new Date(T)).objet).toBe('Re: commande')
    expect(ligneMail(entete({ sujet: 'x'.repeat(OBJET_MAX + 50) }), new Date(T)).objet).toHaveLength(OBJET_MAX)
  })

  it('the correspondent: who wrote a received mail, whom a sent one went to', () => {
    expect(correspondantDe({ envoye: false, de: 'client@exemple.fr', deNom: 'Client Exemple', a: [], cc: [] })).toBe('Client Exemple <client@exemple.fr>')
    // No name, or the address repeated as the name: the address alone.
    expect(correspondantDe({ envoye: false, de: 'client@exemple.fr', deNom: '', a: [], cc: [] })).toBe('client@exemple.fr')
    expect(correspondantDe({ envoye: false, de: 'client@exemple.fr', deNom: 'Client@Exemple.fr', a: [], cc: [] })).toBe('client@exemple.fr')
    expect(correspondantDe({ envoye: true, de: 'contact@etsmalterre.com', deNom: 'ETS Malterre', a: ['client@exemple.fr'], cc: [] })).toBe('client@exemple.fr')
    expect(correspondantDe({ envoye: true, de: '', deNom: '', a: ['a@exemple.fr', 'b@exemple.fr'], cc: ['c@exemple.fr'] })).toBe('a@exemple.fr + 2')
    expect(correspondantDe({ envoye: true, de: '', deNom: '', a: [], cc: [] })).toBe('')
    expect(correspondantDe({ envoye: false, de: 'x@exemple.fr', deNom: 'n'.repeat(400), a: [], cc: [] })).toHaveLength(CORRESPONDANT_MAX)
  })

  it('received from a colleague is internal, on any of our domains', () => {
    expect(ligneMail(entete({ de: 'isabelle@etsmalterre.com' }), null).interne).toBe(true)
    expect(ligneMail(entete({ de: 'atelier@tricotage-malterre.fr' }), null).interne).toBe(true)
    expect(ligneMail(entete({ de: '' }), null).interne).toBe(false)
  })

  it('a sent mail is internal only when every recipient is ours', () => {
    const envoye = { envoye: true, de: 'contact@etsmalterre.com' }
    expect(ligneMail(entete({ ...envoye, a: ['isabelle@etsmalterre.com'], cc: ['l.tellier@etsmalterre.com'] }), null).interne).toBe(true)
    expect(ligneMail(entete({ ...envoye, a: ['client@exemple.fr'], cc: ['isabelle@etsmalterre.com'] }), null).interne).toBe(false)
    // Recipients in Bcc only: nothing says it stayed inside.
    expect(ligneMail(entete({ ...envoye, a: [], cc: [] }), null).interne).toBe(false)
  })

  it('automatic: the headers say so, or a received mail comes from a no-reply address', () => {
    expect(ligneMail(entete({ automatique: true }), null).automatique).toBe(true)
    expect(ligneMail(entete({ de: 'noreply@transporteur.fr' }), null).automatique).toBe(true)
    expect(ligneMail(entete({ de: 'no-reply@banque.fr' }), null).automatique).toBe(true)
    expect(ligneMail(entete(), null).automatique).toBe(false)
  })

  it('a sent mail is never « archived »', () => {
    const l = ligneMail(entete({ envoye: true, archive: false, a: ['client@exemple.fr'] }), new Date(T))
    expect(l).toMatchObject({ sens: 'envoye', archive: false, archiveLe: null })
  })

  it('first seen archived: dated by the pass only when the mail is fresh', () => {
    const passe = new Date(T + 30 * 60_000)
    expect(ligneMail(entete({ archive: true }), passe)).toMatchObject({ archive: true, archiveLe: passe })
    const tard = new Date(T + FRAICHEUR_ARCHIVE_MS + 60_000)
    expect(ligneMail(entete({ archive: true }), tard)).toMatchObject({ archive: true, archiveLe: null })
  })

  it('a mail Gmail dates in the future is dated by the pass that read it', () => {
    const passe = new Date(T)
    const l = ligneMail(entete({ date: T + 30 * 86_400_000, archive: true }), passe)
    expect(l).toMatchObject({ le: passe, archive: true, archiveLe: passe })
  })

  it('the reprise never dates an archive', () => {
    expect(ligneMail(entete({ archive: true }), null)).toMatchObject({ archive: true, archiveLe: null })
  })
})

describe('heureArchive', () => {
  it('the pass dates what left the inbox when the previous one is recent', () => {
    const maintenant = new Date(T)
    expect(heureArchive(maintenant, new Date(T - 3_600_000))).toBe(maintenant)
    expect(heureArchive(maintenant, new Date(T - PASSE_ARCHIVES_MAX_MS))).toBe(maintenant)
  })

  it('a first pass, or one after an outage, leaves the hour unknown', () => {
    expect(heureArchive(new Date(T), null)).toBeNull()
    expect(heureArchive(new Date(T), new Date(T - PASSE_ARCHIVES_MAX_MS - 1))).toBeNull()
  })
})

describe('fenetresMois', () => {
  it('cuts at each month start and keeps both ends', () => {
    const f = fenetresMois(Date.UTC(2025, 0, 1), Date.UTC(2025, 2, 10, 12))
    expect(f.map((x) => [new Date(x.debut).toISOString().slice(0, 10), new Date(x.fin).toISOString().slice(0, 10)])).toEqual([
      ['2025-01-01', '2025-02-01'], ['2025-02-01', '2025-03-01'], ['2025-03-01', '2025-03-10'],
    ])
    expect(f[2].fin).toBe(Date.UTC(2025, 2, 10, 12))
  })

  it('a start inside a month, an empty range', () => {
    expect(fenetresMois(Date.UTC(2026, 11, 3), Date.UTC(2026, 11, 5))).toEqual([{ debut: Date.UTC(2026, 11, 3), fin: Date.UTC(2026, 11, 5) }])
    expect(fenetresMois(5, 5)).toEqual([])
  })
})

describe('days', () => {
  it('a day is the Paris day', () => {
    expect(jourDe(Date.UTC(2026, 11, 4, 22, 59))).toBe('2026-12-04')
    expect(jourDe(Date.UTC(2026, 11, 4, 23, 0))).toBe('2026-12-05') // midnight in Paris (winter)
    expect(jourDe(Date.UTC(2026, 6, 4, 22, 0))).toBe('2026-07-05') // midnight in Paris (summer)
  })

  it('decalerJour crosses months and years', () => {
    expect(decalerJour('2026-03-01', -1)).toBe('2026-02-28')
    expect(decalerJour('2026-12-31', 1)).toBe('2027-01-01')
  })

  it('a day older than the journal keeps is never rebuilt', () => {
    expect(premierJourRecalculable('2027-12-05', 365)).toBe('2026-12-06')
  })
})

describe('appDe / ecranDe', () => {
  it('the app is the first label of our intranet hosts', () => {
    expect(appDe('etm.intra.etsmalterre.com')).toBe('etm')
    expect(appDe('trm.intra.etsmalterre.com')).toBe('trm')
    expect(appDe('atelier.intra.etsmalterre.com')).toBe('atelier')
    expect(appDe('admin.intra.etsmalterre.com:443')).toBe('admin')
  })

  it('a developer’s machine, no Referer, a foreign host', () => {
    expect(appDe('localhost:3001')).toBe('dev')
    expect(appDe(null)).toBe('autre')
    expect(appDe('mail.google.com')).toBe('autre')
    expect(appDe('a.b.intra.etsmalterre.com')).toBe('autre')
  })

  it('a screen is its path, one line whatever record is open', () => {
    expect(ecranDe('/clients/commandes?commande=3944')).toBe('/clients/commandes')
    expect(ecranDe('/metier/26')).toBe('/metier/:id')
    expect(ecranDe('/sous-traitants/ennoblissement/')).toBe('/sous-traitants/ennoblissement')
    expect(ecranDe('/')).toBe('/')
    expect(ecranDe(null)).toBe('')
  })
})

const j = (x: Partial<LigneJournal> = {}): LigneJournal => ({
  le: new Date(T), idutilisateur: 4, appareil: null, methode: 'PUT', chemin: '/api/commandes-client/12', statut: 200,
  origine: 'etm.intra.etsmalterre.com', ecran: '/clients/commandes?commande=12', ...x,
})

describe('agregerJournal', () => {
  it('one row per day, account, app and screen', () => {
    const out = agregerJournal([
      j(),
      j({ le: new Date(T + 60_000) }),
      j({ le: new Date(T + 120_000), ecran: '/qualite/suivi-lots', chemin: '/api/suivi-lots/3' }),
      j({ le: new Date(T + 180_000), idutilisateur: 2, origine: 'trm.intra.etsmalterre.com', ecran: '/production/of' }),
      j({ le: new Date(T + 86_400_000) }),
    ])
    expect(out).toEqual([
      { jour: '2026-12-04', idutilisateur: 4, app: 'etm', ecran: '/clients/commandes', ecritures: 2, gestes: 2, refus: 0, propositions: 0 },
      { jour: '2026-12-04', idutilisateur: 4, app: 'etm', ecran: '/qualite/suivi-lots', ecritures: 1, gestes: 1, refus: 0, propositions: 0 },
      { jour: '2026-12-04', idutilisateur: 2, app: 'trm', ecran: '/production/of', ecritures: 1, gestes: 1, refus: 0, propositions: 0 },
      { jour: '2026-12-05', idutilisateur: 4, app: 'etm', ecran: '/clients/commandes', ecritures: 1, gestes: 1, refus: 0, propositions: 0 },
    ])
  })

  it('reads kept for their 5xx, sign-ins and a developer’s machine are not activity', () => {
    expect(agregerJournal([
      j({ methode: 'GET', statut: 500 }),
      j({ methode: 'POST', chemin: '/api/auth/login' }),
      j({ origine: 'localhost:3001' }),
    ])).toEqual([])
  })

  it('a refused write is counted apart and is not a click', () => {
    const [l] = agregerJournal([j({ statut: 409 }), j({ le: new Date(T + 10_000), statut: 500 }), j({ le: new Date(T + 20_000) })])
    expect(l).toMatchObject({ ecritures: 1, gestes: 1, refus: 2 })
  })

  it('writes of one account less than 2 s apart are one click, whatever the order read', () => {
    const [l] = agregerJournal([
      j({ le: new Date(T + 5_500) }),
      j({ le: new Date(T) }),
      j({ le: new Date(T + 1_500) }),
      j({ le: new Date(T + 3_000) }),
    ])
    // T, +1.5 s, +3 s chain into one click; +5.5 s starts another.
    expect(l).toMatchObject({ ecritures: 4, gestes: 2 })
  })

  it('two phones of one « Appareils » account click on their own', () => {
    const base = { idutilisateur: 14, origine: 'atelier.intra.etsmalterre.com', chemin: '/api/atelier/of/1/pieces', methode: 'POST' }
    const out = agregerJournal([
      j({ ...base, appareil: '7', ecran: '/metier/26' }),
      j({ ...base, appareil: '9', ecran: '/metier/25', le: new Date(T + 500) }),
    ])
    expect(out).toEqual([
      { jour: '2026-12-04', idutilisateur: 14, app: 'atelier', ecran: '/metier/:id', ecritures: 2, gestes: 2, refus: 0, propositions: 0 },
    ])
  })

  it('a write just before midnight belongs to its Paris day', () => {
    const out = agregerJournal([j({ le: new Date(Date.UTC(2026, 11, 4, 22, 59, 59)) }), j({ le: new Date(Date.UTC(2026, 11, 4, 23, 0, 1)) })])
    expect(out.map((l) => l.jour)).toEqual(['2026-12-04', '2026-12-05'])
  })
})

const p = (x: Partial<PointAgent> = {}): PointAgent => ({ creeLe: new Date(T), agent: 'bl-ennoblisseur', competence: 'bl', mode: 'supervise', decision: 'saisie', ...x })

describe('agregerTricobot', () => {
  it('written alone is a write, prepared for a person is a proposal', () => {
    expect(agregerTricobot([
      p(),
      p({ decision: 'aide' }),
      p({ mode: 'autonome' }),
      p({ mode: 'autonome' }),
      p({ mode: 'autonome', decision: 'aide' }),
    ])).toEqual([
      { jour: '2026-12-04', idutilisateur: ID_TRICOBOT, app: 'etm', ecran: 'bl-ennoblisseur/bl', ecritures: 2, gestes: 2, refus: 0, propositions: 3 },
    ])
  })

  it('observation and « rien » are not counted', () => {
    expect(agregerTricobot([p({ mode: 'observation' }), p({ decision: 'rien' }), p({ mode: 'autonome', decision: 'rien' })])).toEqual([])
  })

  it('one row per day and skill', () => {
    const out = agregerTricobot([p(), p({ creeLe: new Date(T + 86_400_000) }), p({ competence: 'delais' })])
    expect(out.map((l) => `${l.jour} ${l.ecran}`)).toEqual(['2026-12-04 bl-ennoblisseur/bl', '2026-12-05 bl-ennoblisseur/bl', '2026-12-04 bl-ennoblisseur/delais'])
  })
})
