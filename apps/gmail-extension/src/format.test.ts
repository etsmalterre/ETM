import { describe, it, expect } from 'vitest'
import { achatEnAttente, badgeSummary, detailsAchat, formatEuro, formatNombre, jourFr, lienErp, nomExpediteur, presenceDuFil, verdictLigne } from './format'
import type { Conversation, Message, PointAchat, Presence } from './types'

const achat = (over: Partial<PointAchat> = {}): PointAchat => ({
  id: 7, messageId: 'a', threadId: 't', mailLe: '2026-12-13T09:00:00.000Z', sujet: 'Expédié', decision: 'saisie', etat: 'attente', question: 'saisie', phrase: 'Switch PoE : expédié le 13/12/2026', doutes: [], applicable: true, seul: false, archive: false,
  lecture: { marchand: 'Amazon', numeroCommande: '404-1', articles: [{ designation: 'Switch PoE', quantite: 1 }], montant: 49.9, dateEvenement: '2026-12-13', livraisonPrevue: null, transporteur: 'Colissimo', suivi: '6A1' },
  achat: null, commentaire: null, reponduPar: null, reponduLe: null, ...over,
})

const message = (over: Partial<Message> = {}): Message => ({
  id: 'a', threadId: 'a', de: '', sujet: '', date: '2026-10-13T11:21:26.000Z', triage: null, bl: [], factures: [], ...over,
})
const conv = (messages: Message[]): Conversation => ({
  boite: 'contact@etsmalterre.com', suivie: true, messages,
  categories: [{ cle: 'bl_ennoblisseur', libelle: 'BL ennoblisseur', description: '', agent: 'bl-ennoblisseur' }],
  droits: { corrigerTriage: false, piloter: false, factures: false },
})

describe('badgeSummary (a chip only where Tricobot handled a mail as an agent)', () => {
  it('is null when Tricobot never saw the conversation', () => {
    expect(badgeSummary(conv([]))).toBeNull()
  })

  it('is null for a mail the Triage only sorted (Vincent 2026-12-14)', () => {
    const triage = { categories: ['bl_ennoblisseur'], statut: 'trie' } as Message['triage']
    expect(badgeSummary(conv([message({ triage })]))).toBeNull()
    // A Triage that failed is no agent's work either: the side panel says it.
    expect(badgeSummary(conv([message({ triage: { categories: [], statut: 'erreur' } as unknown as Message['triage'] })]))).toBeNull()
  })

  it('names the BL of the last mail an agent handled, without the Triage category', () => {
    const triage = { categories: ['bl_ennoblisseur'], statut: 'trie' } as Message['triage']
    const bl = { bordereau: '109484A', statut: 'ecrit' } as Message['bl'][number]
    expect(badgeSummary(conv([message({ triage, bl: [bl] }), message({ id: 'b', triage })]))).toEqual({ text: 'BL 109484A', attention: false })
  })

  it('asks for attention while a BL or an open invoice waits for a person', () => {
    const bl = { bordereau: null, statut: 'a_verifier' } as Message['bl'][number]
    expect(badgeSummary(conv([message({ bl: [bl] })]))?.attention).toBe(true)
    const close = { numero: 'FA1', statut: 'a_verifier', traitement: 'validee' } as Message['factures'][number]
    expect(badgeSummary(conv([message({ factures: [close] })]))).toEqual({ text: 'facture FA1', attention: false })
  })

  it('a purchase mail: waiting for the answer, then what became of it', () => {
    expect(badgeSummary(conv([message({ achats: [achat()] })]))).toEqual({ text: 'attend ta réponse', attention: true })
    expect(badgeSummary(conv([message({ achats: [achat({ etat: 'enregistre', question: null })] })]))).toEqual({ text: 'achat enregistré', attention: false })
    expect(badgeSummary(conv([message({ achats: [achat({ etat: 'enregistre', question: null, information: 'Commande annulée le 18/12/2026' })] })]))?.text).toBe('Commande annulée le 18/12/2026')
    expect(badgeSummary(conv([message({ achats: [achat({ etat: 'refuse', question: null })] })]))?.text).toBe('achat non enregistré')
  })
})

describe('achatEnAttente (Tricobot over the mail)', () => {
  it('the oldest purchase mail of the conversation he waits for an answer on', () => {
    const c = conv([
      message({ achats: [achat({ id: 1, etat: 'enregistre', question: null })] }),
      message({ id: 'b', achats: [achat({ id: 2 })] }),
      message({ id: 'c', achats: [achat({ id: 3, decision: 'aide', question: 'aide' })] }),
    ])
    expect(achatEnAttente(c)?.id).toBe(2)
  })
  it('none once answered; the discernment question never brings him back over the mail', () => {
    expect(achatEnAttente(conv([message({ achats: [achat({ etat: 'laisse', question: 'discernement' })] })]))).toBeNull()
    expect(achatEnAttente(conv([message()]))).toBeNull()
  })
  it('says the merchant, the order and the parcel under his sentence', () => {
    expect(detailsAchat(achat())).toEqual(['Amazon · commande 404-1', 'Colissimo · suivi 6A1', 'Total 49,90 €'])
    expect(detailsAchat(achat({ lecture: { ...achat().lecture, numeroCommande: '', transporteur: '', suivi: '', montant: null } }))).toEqual(['Amazon'])
    expect(jourFr('2026-12-13')).toBe('13/12/2026')
  })
})

describe('formatting', () => {
  it('formats French numbers with plain spaces', () => {
    expect(formatEuro(3276.48)).toBe('3 276,48 €')
    expect(formatNombre(19.8, 'kg')).toBe('19,8 kg')
  })

  it('keeps the display name of a sender', () => {
    expect(nomExpediteur('"Céline FERNANDES" <mct.celine@mateltextiles.fr>')).toBe('Céline FERNANDES')
    expect(nomExpediteur('<contact@bontemps.fr>')).toBe('contact@bontemps.fr')
  })

  it('names an invoice line verdict like the Factures screen', () => {
    expect(verdictLigne({ verdict: 'ecart', nature: 'non_verifie' }).label).toBe('Non vérifié')
    expect(verdictLigne({ verdict: 'ecart', nature: 'reel' }).tone).toBe('bad')
  })
})

describe('presenceDuFil (Tricobot on the mail he handled, Vincent 2026-12-15)', () => {
  const presence = (over: Partial<Presence> = {}): Presence => ({
    etat: 'fait', pourToi: false, titre: 'C’est bon, j’ai géré ce mail.', lignes: ['BL 1 : réceptionné.'], consigne: null,
    lien: { libelle: 'Voir la commande 9040', chemin: '/sous-traitants/ennoblissement?commande=9040' }, archive: true, ...over,
  })
  const bl = { bordereau: '109401A', statut: 'ecrit' } as Message['bl'][number]

  it('is null where he has nothing to say (an older API, a mail only sorted)', () => {
    expect(presenceDuFil(conv([message(), message({ id: 'b', presence: null })]))).toBeNull()
  })

  it('stands on the oldest mail where a person has something to do', () => {
    const attend = presence({ etat: 'attend', pourToi: true, titre: 'J’ai traité ce mail.' })
    const c = conv([message({ id: 'a', presence: presence() }), message({ id: 'b', presence: attend }), message({ id: 'c', presence: attend }), message({ id: 'd', presence: presence() })])
    expect(presenceDuFil(c)).toMatchObject({ messageId: 'b', etat: 'attend' })
  })

  it('else on the last mail he handled', () => {
    expect(presenceDuFil(conv([message({ id: 'a', presence: presence() }), message({ id: 'b', presence: presence({ archive: false }) }), message({ id: 'c' })]))).toMatchObject({ messageId: 'b', archive: false })
  })

  it('turns the chip to attention while a réception waits', () => {
    expect(badgeSummary(conv([message({ bl: [bl], presence: presence({ etat: 'attend' }) })]))).toEqual({ text: 'BL 109401A', attention: true })
    expect(badgeSummary(conv([message({ bl: [bl], presence: presence() })]))).toEqual({ text: 'BL 109401A', attention: false })
  })

  it('opens only a plain path of the ERP', () => {
    expect(lienErp('https://etm.intra.etsmalterre.com/', '/sous-traitants/ennoblissement?commande=9040')).toBe('https://etm.intra.etsmalterre.com/sous-traitants/ennoblissement?commande=9040')
    expect(lienErp('http://localhost:3001', '//evil.example/x')).toBeNull()
    expect(lienErp('http://localhost:3001', 'https://evil.example')).toBeNull()
    expect(lienErp('http://localhost:3001', undefined)).toBeNull()
  })
})
