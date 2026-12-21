import { describe, expect, it } from 'vitest'
import type { VuePointAchat } from './agent.js'
import { presenceAchat } from './presence-mail.js'

const vue = (over: Partial<VuePointAchat> = {}): VuePointAchat => ({
  id: 7, messageId: 'a', threadId: 't', mailLe: '2026-12-18T14:02:00.000Z', sujet: 'Article annulé', decision: 'saisie', etat: 'enregistre', question: null,
  phrase: 'Bande LED : annulé le 18/12/2026', objet: 'Bande LED', information: 'Commande annulée le 18/12/2026', doutes: [], applicable: true, seul: false, archive: true,
  lecture: { marchand: 'Amazon', numeroCommande: '403-1', articles: [], montant: null, dateEvenement: null, livraisonPrevue: null, transporteur: '', suivi: '' },
  achat: null, commentaire: null, reponduPar: 'Isabelle', reponduLe: '2026-12-18T15:00:00.000Z', ...over,
})

describe('presenceAchat: Tricobot on a purchase mail he handled', () => {
  it('says what he took, who validated it, and that the mail is archived', () => {
    expect(presenceAchat([vue()])).toEqual({
      etat: 'fait', pourToi: false, titre: 'C’est bon, j’ai géré ce mail.',
      lignes: ['Bande LED : annulé le 18/12/2026.', 'C’est noté dans ETM, validé par Isabelle le 18/12.', 'J’ai archivé ce mail.'],
      consigne: null, lien: null, archive: true,
    })
  })
  it('says he did it alone', () => {
    expect(presenceAchat([vue({ seul: true, reponduPar: null, reponduLe: null, archive: false })])!.lignes).toEqual(['Bande LED : annulé le 18/12/2026.', 'Je l’ai noté seul dans ETM.'])
  })
  it('never claims to have handled a mail he left, or took back', () => {
    for (const etat of ['refuse', 'laisse', 'corrige'] as const) expect(presenceAchat([vue({ etat, archive: false })])!.titre).toBe('J’ai laissé ce mail dans la boîte.')
  })
  it('says nothing while he waits for an answer, nor without a point', () => {
    expect(presenceAchat([vue({ etat: 'attente', question: 'saisie' })])).toBeNull()
    expect(presenceAchat([])).toBeNull()
  })
})
