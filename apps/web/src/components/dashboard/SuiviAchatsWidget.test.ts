import { describe, expect, it } from 'vitest'
import { suiteAchat, trierAchats, type AchatSuivi } from './SuiviAchatsWidget'

const achat = (over: Partial<AchatSuivi> = {}): AchatSuivi => ({
  id: 1, marchand: 'Amazon', numeroCommande: '404-1', designation: 'Switch PoE', montant: 49.9, statut: 'expedie', libelle: 'Expédié', etape: 1, enCours: true,
  commandeLe: '2026-12-11', expedieLe: '2026-12-13', livraisonPrevue: null, livreLe: null, annuleLe: null, transporteur: '', suivi: '',
  recuLe: null, recuPar: null, termineLe: null, dernierMailLe: null, lienGmail: null, ...over,
})

describe('Suivi des achats widget', () => {
  it('says what the purchase waits for, or how it ended', () => {
    expect(suiteAchat(achat({ livraisonPrevue: '2026-12-15' }))).toBe('Livraison prévue le 15/12/2026')
    expect(suiteAchat(achat())).toBe('Expédié le 13/12/2026')
    expect(suiteAchat(achat({ statut: 'commande', expedieLe: null }))).toBe('Commandé le 11/12/2026')
    expect(suiteAchat(achat({ statut: 'livre', livreLe: '2026-12-16', livraisonPrevue: '2026-12-15' }))).toBe('Livré le 16/12/2026')
    expect(suiteAchat(achat({ statut: 'annule', annuleLe: null }))).toBe('Annulé')
    // A person's « Reçu » closes a purchase no delivery mail closed.
    expect(suiteAchat(achat({ recuLe: '2026-12-14T10:02:00.000Z', recuPar: 'Isabelle', livraisonPrevue: '2026-12-15' }))).toBe('Reçu le 14/12/2026 (Isabelle)')
  })

  it('lists the purchases under way first, the soonest delivery on top, then the closed ones, latest first', () => {
    const ids = trierAchats([
      achat({ id: 1, enCours: false, termineLe: '2026-12-10' }),
      achat({ id: 2, livraisonPrevue: '2026-12-17' }),
      achat({ id: 3 }),
      achat({ id: 4, livraisonPrevue: '2026-12-14' }),
      achat({ id: 5, enCours: false, termineLe: '2026-12-12' }),
    ]).map((a) => a.id)
    expect(ids).toEqual([4, 2, 3, 5, 1])
  })
})
