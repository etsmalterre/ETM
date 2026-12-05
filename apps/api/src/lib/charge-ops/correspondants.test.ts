import { describe, expect, it } from 'vitest'
import { adresseCorrespondant, cleCorrespondant, compterCorrespondants, estFournisseurPublic } from './correspondants.js'
import { filtrerMails, type MailSerie } from './series.js'

describe('cleCorrespondant: what a mail is grouped under', () => {
  it('reads the address of a stored correspondent, received or sent', () => {
    expect(adresseCorrespondant('Céline FERNANDES <MCT.Celine@MatelTextiles.fr>')).toBe('mct.celine@mateltextiles.fr')
    expect(adresseCorrespondant('commandes@client-exemple.fr')).toBe('commandes@client-exemple.fr')
    // Sent: the first recipient, then « + N ».
    expect(adresseCorrespondant('achats@client-exemple.fr + 2')).toBe('achats@client-exemple.fr')
    // A name that holds an address of its own: the one between < > is the sender's.
    expect(adresseCorrespondant('"a@b.fr via Outil" <notification@outil.com>')).toBe('notification@outil.com')
  })

  it('a company is its domain; a public provider and a colleague are one address each', () => {
    expect(cleCorrespondant('Céline <mct.celine@mateltextiles.fr>')).toBe('mateltextiles.fr')
    expect(cleCorrespondant('Autre <compta@MATELTEXTILES.FR>')).toBe('mateltextiles.fr')
    expect(cleCorrespondant('Jean Dupont <jean.dupont@gmail.com>')).toBe('jean.dupont@gmail.com')
    expect(cleCorrespondant('marie@orange.fr + 1')).toBe('marie@orange.fr')
    expect(cleCorrespondant('x@hotmail.fr')).toBe('x@hotmail.fr')
    expect(cleCorrespondant('Isabelle <isabelle@etsmalterre.com>')).toBe('isabelle@etsmalterre.com')
    // A sub-domain is its own key.
    expect(cleCorrespondant('LinkedIn <x@bounce.linkedin.com>')).toBe('bounce.linkedin.com')
  })

  it('public providers: the usual ones, whatever the country ending, never a company that looks alike', () => {
    for (const d of ['gmail.com', 'outlook.fr', 'hotmail.com', 'yahoo.co.uk', 'wanadoo.fr', 'free.fr', 'laposte.net', 'sfr.fr', 'icloud.com']) expect(estFournisseurPublic(d)).toBe(true)
    for (const d of ['mateltextiles.fr', 'livetex.fr', 'gmail-pro.fr', 'freeway.fr']) expect(estFournisseurPublic(d)).toBe(false)
  })

  it('no correspondent kept, an empty one, or one without an address: no key', () => {
    for (const c of [null, undefined, '', 'Expéditeur inconnu', 'undisclosed-recipients:;']) expect(cleCorrespondant(c)).toBeNull()
  })
})

describe('compterCorrespondants', () => {
  const mails = [
    'A <a@mateltextiles.fr>', 'B <b@mateltextiles.fr>', 'C <c@mateltextiles.fr>',
    'D <d@danjoux.fr>', 'D <d@danjoux.fr>',
    'E <e@gmail.com>', 'F <f@gmail.com>',
    'G <g@client.fr>',
    null, '',
  ]

  it('most mails first, then by key; the parts add up to the total', () => {
    const c = compterCorrespondants(mails, 15)
    expect(c.correspondants).toEqual([
      { cle: 'mateltextiles.fr', libelle: 'mateltextiles.fr', mails: 3 },
      { cle: 'danjoux.fr', libelle: 'danjoux.fr', mails: 2 },
      { cle: 'client.fr', libelle: 'client.fr', mails: 1 },
      { cle: 'e@gmail.com', libelle: 'e@gmail.com', mails: 1 },
      { cle: 'f@gmail.com', libelle: 'f@gmail.com', mails: 1 },
    ])
    expect(c).toMatchObject({ total: 10, inconnus: 2, autres: { correspondants: 0, mails: 0 } })
  })

  it.each([1, 2, 3, 50])('limit %i: what is beyond it goes to `autres`, the sum still holds', (limite) => {
    const c = compterCorrespondants(mails, limite)
    expect(c.correspondants.length).toBe(Math.min(limite, 5))
    expect(c.autres.correspondants).toBe(5 - c.correspondants.length)
    expect(c.correspondants.reduce((n, x) => n + x.mails, 0) + c.autres.mails + c.inconnus).toBe(c.total)
  })

  it('nothing to count', () => {
    expect(compterCorrespondants([], 15)).toEqual({ total: 0, inconnus: 0, correspondants: [], autres: { correspondants: 0, mails: 0 } })
  })
})

describe('the list filtered by a correspondent is that entry’s count', () => {
  type M = MailSerie & { correspondant: string | null }
  const mail = (le: string, correspondant: string | null, extra: Partial<MailSerie> = {}): M => ({
    jour: le.slice(0, 10), leMs: Date.parse(`${le.replace(' ', 'T')}:00.000Z`), sens: 'recu', automatique: false, interne: false, categories: null,
    archive: false, archiveLeMs: null, archiveJour: null, traitePar: null, prepareParTricobot: false, reponse: false, envoyePar: 'personne',
    correspondant, ...extra,
  })
  const mails: M[] = [
    mail('2026-12-01 09:00', 'A <a@mateltextiles.fr>', { categories: ['bl_ennoblisseur'] }),
    mail('2026-12-01 10:00', 'B <b@mateltextiles.fr>', { categories: ['bl_ennoblisseur', 'qualite'] }),
    mail('2026-12-02 09:00', 'C <c@mateltextiles.fr>', { categories: ['qualite'] }),
    mail('2026-12-02 10:00', 'D <d@danjoux.fr>', { categories: ['bl_ennoblisseur'] }),
    mail('2026-12-02 11:00', 'E <e@gmail.com>', { categories: ['bl_ennoblisseur'] }),
    mail('2026-12-03 09:00', null, { categories: ['bl_ennoblisseur'] }),
    mail('2026-12-03 10:00', 'a@mateltextiles.fr + 1', { sens: 'envoye', categories: ['bl_ennoblisseur'] }),
    mail('2026-12-20 09:00', 'A <a@mateltextiles.fr>', { categories: ['bl_ennoblisseur'] }),
  ]
  const ctx = { partagee: true, categoriesDepuis: '2026-12-01', expediteursDepuis: null }
  const du = '2026-12-01'
  const au = '2026-12-10'

  it.each([
    { sens: 'recu' as const },
    { sens: 'recu' as const, categories: ['bl_ennoblisseur'] },
    { sens: 'recu' as const, categories: ['bl_ennoblisseur', 'qualite'] },
    { sens: 'envoye' as const },
  ])('filter %o', (f) => {
    const l = filtrerMails(mails, ctx, f, du, au)
    const c = compterCorrespondants(l.mails.map((x) => x.mail.correspondant), 15)
    expect(c.total).toBe(l.mails.length)
    expect(c.correspondants.reduce((n, x) => n + x.mails, 0) + c.autres.mails + c.inconnus).toBe(c.total)
    for (const x of c.correspondants) expect(filtrerMails(mails, ctx, { ...f, correspondant: x.cle }, du, au).mails).toHaveLength(x.mails)
  })

  it('one category: its senders', () => {
    const l = filtrerMails(mails, ctx, { sens: 'recu', categories: ['bl_ennoblisseur'] }, du, au)
    expect(compterCorrespondants(l.mails.map((x) => x.mail.correspondant), 15)).toEqual({
      total: 5, inconnus: 1,
      correspondants: [
        { cle: 'mateltextiles.fr', libelle: 'mateltextiles.fr', mails: 2 },
        { cle: 'danjoux.fr', libelle: 'danjoux.fr', mails: 1 },
        { cle: 'e@gmail.com', libelle: 'e@gmail.com', mails: 1 },
      ],
      autres: { correspondants: 0, mails: 0 },
    })
  })
})
