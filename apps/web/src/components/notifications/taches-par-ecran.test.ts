import { describe, expect, it } from 'vitest'
import { compterParEcran } from './taches-par-ecran'
import type { NotificationRow } from './NotificationsFeed'

const row = (o: Partial<NotificationRow>): NotificationRow => ({
  key: Math.random().toString(), abonnementId: 100003, titre: '', description: '', icone: '', hidden: false, niveau: 'rouge', ...o,
})

describe('compterParEcran', () => {
  it('counts the person’s tasks on the screen their link opens', () => {
    const m = compterParEcran([
      row({ lien: '/clients/commandes?commande=1' }),
      row({ lien: '/clients/commandes?commande=2' }),
      row({ lien: '/sous-traitants/tricotage?commande=3' }),
    ])
    expect(m.get('/clients/commandes')).toBe(2)
    expect(m.get('/sous-traitants/tricotage')).toBe(1)
  })

  it('leaves reminders, Superviseur points and other people’s late tasks to the bell', () => {
    const m = compterParEcran([
      row({ lien: '/qualite/suivi-lots?lot=1', rappel: { id: 1, echeance: '', pour_id: 1, pour: '', par: '', cree_le: '' } }),
      row({ lien: '/fils/commandes?commande=1', superviseur: {} as NotificationRow['superviseur'] }),
      row({ lien: '/clients/commandes?commande=9', chez: ['Isabelle'] }),
      row({ lien: '/clients/commandes?commande=8', chez: [] }),
      row({ lien: '/clients/commandes?commande=7', niveau: null }),
      row({ lien: null }),
    ])
    expect(m.size).toBe(0)
  })
})
