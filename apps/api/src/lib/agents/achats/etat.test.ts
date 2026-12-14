import { describe, expect, it } from 'vitest'
import { enCours, etatAchat, rapprocher, type AchatConnu, type EvenementAchat } from './etat.js'
import type { LectureAchat, TypeMail } from './lecture.js'

const l = (type: TypeMail, x: Partial<LectureAchat> = {}): LectureAchat => ({
  raison: '', type, marchand: 'Amazon', numeroCommande: '404-1', articles: [], montant: null, dateEvenement: null, livraisonPrevue: null,
  transporteur: '', suivi: '', citation: '', certain: true, doute: '', ...x,
})
const ev = (jour: string, lecture: LectureAchat): EvenementAchat => ({ mailLe: `${jour}T08:00:00.000Z`, lecture })

describe('etatAchat (recomputed from the mails written)', () => {
  it('follows the purchase from mail to mail', () => {
    const e = etatAchat([
      ev('2026-12-10', l('commande', { articles: [{ designation: 'Switch PoE', quantite: 1 }], montant: 49.9, livraisonPrevue: '2026-12-16' })),
      ev('2026-12-13', l('expedition', { transporteur: 'Colissimo', suivi: '6A1', livraisonPrevue: '2026-12-15' })),
    ])!
    expect(e).toMatchObject({
      marchand: 'Amazon', numeroCommande: '404-1', designation: 'Switch PoE', montant: 49.9, statut: 'expedie',
      commandeLe: '2026-12-10', expedieLe: '2026-12-13', livraisonPrevue: '2026-12-15', transporteur: 'Colissimo', suivi: '6A1', livreLe: null,
    })
  })
  it('the order the mails are validated in does not matter, and a late « commande » moves nothing back', () => {
    const mails = [ev('2026-12-13', l('expedition')), ev('2026-12-15', l('livre', { dateEvenement: '2026-12-15' })), ev('2026-12-10', l('commande'))]
    expect(etatAchat(mails)).toEqual(etatAchat([...mails].reverse()))
    expect(etatAchat(mails)!.statut).toBe('livre')
    expect(etatAchat(mails)!.commandeLe).toBe('2026-12-10')
  })
  it('a delay moves the delivery day only', () => {
    const e = etatAchat([ev('2026-12-13', l('expedition', { livraisonPrevue: '2026-12-15' })), ev('2026-12-15', l('retard', { livraisonPrevue: '2026-12-18' }))])!
    expect(e.statut).toBe('expedie')
    expect(e.livraisonPrevue).toBe('2026-12-18')
  })
  it('a cancellation wins, unless a later mail delivers', () => {
    const annule = [ev('2026-12-10', l('commande')), ev('2026-12-11', l('annulation'))]
    expect(etatAchat(annule)).toMatchObject({ statut: 'annule', annuleLe: '2026-12-11' })
    expect(etatAchat([...annule, ev('2026-12-14', l('livre'))])).toMatchObject({ statut: 'livre', annuleLe: null })
  })
  it('no written mail, no purchase', () => {
    expect(etatAchat([])).toBeNull()
    expect(etatAchat([ev('2026-12-10', l('autre'))])).toBeNull()
  })
  it('under way until delivered, cancelled or marked received', () => {
    expect(enCours({ statut: 'expedie', recuLe: null })).toBe(true)
    expect(enCours({ statut: 'expedie', recuLe: '2026-12-16T09:00:00.000Z' })).toBe(false)
    expect(enCours({ statut: 'livre', recuLe: null })).toBe(false)
    expect(enCours({ statut: 'annule', recuLe: null })).toBe(false)
  })
})

describe('rapprocher (which purchase a mail is about)', () => {
  const connus: AchatConnu[] = [
    { id: 1, marchand: 'Amazon', numeroCommande: '404-1', suivi: '6A1', designation: 'Switch PoE', statut: 'expedie', recuLe: null },
    { id: 2, marchand: 'LDLC', numeroCommande: 'L-77', suivi: '', designation: 'Écran', statut: 'livre', recuLe: null },
  ]
  it('by the order number, whatever the case', () => {
    expect(rapprocher({ marchand: 'amazon', numeroCommande: '404-1', suivi: '' }, connus)).toEqual({ idachat: 1, nouveau: false, doute: null })
  })
  it('an unknown order number opens a new purchase, without a doubt when the merchant is named', () => {
    expect(rapprocher({ marchand: 'Amazon', numeroCommande: '404-2', suivi: '' }, connus)).toEqual({ idachat: null, nouveau: true, doute: null })
    expect(rapprocher({ marchand: '', numeroCommande: '404-2', suivi: '' }, connus).doute).toMatch(/quel marchand/)
  })
  it('the same number at another merchant is another purchase', () => {
    expect(rapprocher({ marchand: 'LDLC', numeroCommande: '404-1', suivi: '' }, connus).idachat).toBeNull()
  })
  it('a carrier’s mail is matched by the tracking number', () => {
    expect(rapprocher({ marchand: '', numeroCommande: '', suivi: '6a1' }, connus)).toEqual({ idachat: 1, nouveau: false, doute: null })
  })
  it('no number at all: he asks, proposing the one purchase under way at that merchant', () => {
    const r = rapprocher({ marchand: 'Amazon', numeroCommande: '', suivi: '' }, connus)
    expect(r.idachat).toBe(1)
    expect(r.doute).toContain('Switch PoE')
    // LDLC's only purchase is delivered: nothing to propose.
    expect(rapprocher({ marchand: 'LDLC', numeroCommande: '', suivi: '' }, connus)).toMatchObject({ idachat: null, nouveau: true })
    expect(rapprocher({ marchand: '', numeroCommande: '', suivi: '' }, connus)).toMatchObject({ idachat: null, nouveau: false })
  })
})
