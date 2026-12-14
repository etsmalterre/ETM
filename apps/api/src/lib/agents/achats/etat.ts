// Agent « Achats divers »: the state of a purchase, RECOMPUTED from the
// mails written on it (never typed, never patched): a mail validated late, or
// one a person takes back, always gives the same purchase. Pure (tests:
// etat.test.ts).
//
// The steps go one way: commandé → expédié → en cours de livraison → livré.
// A mail announcing an earlier step than one already reached (a late « commande
// confirmée ») fills its date and moves nothing back. A delay moves the
// delivery day only. A cancellation wins unless a later mail delivers.

import { designationDe, type LectureAchat, type TypeMail } from './lecture.js'

export type StatutAchat = 'commande' | 'expedie' | 'livraison' | 'livre' | 'annule'

/** The steps of a purchase under way, in order (the widget's progress). */
export const ETAPES: readonly StatutAchat[] = ['commande', 'expedie', 'livraison', 'livre']

export const LIBELLE_STATUT: Record<StatutAchat, string> = {
  commande: 'Commandé',
  expedie: 'Expédié',
  livraison: 'En cours de livraison',
  livre: 'Livré',
  annule: 'Annulé',
}

const ETAPE_DU_MAIL: Partial<Record<TypeMail, StatutAchat>> = {
  commande: 'commande',
  expedition: 'expedie',
  livraison_en_cours: 'livraison',
  livre: 'livre',
  annulation: 'annule',
}

export interface EvenementAchat {
  /** ISO date Gmail received the mail. */
  mailLe: string
  lecture: LectureAchat
}

export interface EtatAchat {
  marchand: string
  numeroCommande: string
  designation: string
  montant: number | null
  statut: StatutAchat
  commandeLe: string | null
  expedieLe: string | null
  livraisonPrevue: string | null
  livreLe: string | null
  annuleLe: string | null
  transporteur: string
  suivi: string
}

/** The purchase its written mails describe, null without any. Pure. */
export function etatAchat(evenements: readonly EvenementAchat[]): EtatAchat | null {
  const evs = evenements.filter((e) => e.lecture.type !== 'autre').slice().sort((a, b) => a.mailLe.localeCompare(b.mailLe))
  if (!evs.length) return null
  const e: EtatAchat = {
    marchand: '', numeroCommande: '', designation: '', montant: null, statut: 'commande',
    commandeLe: null, expedieLe: null, livraisonPrevue: null, livreLe: null, annuleLe: null, transporteur: '', suivi: '',
  }
  let rang = -1
  let nbArticles = 0
  let annule = false
  for (const { mailLe, lecture: l } of evs) {
    const jour = l.dateEvenement ?? mailLe.slice(0, 10)
    if (!e.marchand && l.marchand) e.marchand = l.marchand
    if (!e.numeroCommande && l.numeroCommande) e.numeroCommande = l.numeroCommande
    // The mail naming the most articles says best what was bought.
    if (l.articles.length > nbArticles) { e.designation = designationDe(l); nbArticles = l.articles.length }
    if (l.montant !== null) e.montant = l.montant
    if (l.livraisonPrevue) e.livraisonPrevue = l.livraisonPrevue
    if (l.transporteur) e.transporteur = l.transporteur
    if (l.suivi) e.suivi = l.suivi
    const etape = ETAPE_DU_MAIL[l.type]
    if (!etape) continue
    if (etape === 'annule') { annule = true; e.annuleLe = jour; continue }
    if (etape === 'commande') e.commandeLe ??= jour
    if (etape === 'expedie') e.expedieLe ??= jour
    if (etape === 'livre') { e.livreLe ??= jour; annule = false }
    rang = Math.max(rang, ETAPES.indexOf(etape))
  }
  e.statut = annule ? 'annule' : ETAPES[Math.max(rang, 0)]
  if (!annule) e.annuleLe = null
  return e
}

/** Under way: neither delivered, cancelled, nor marked received by a person. */
export const enCours = (a: { statut: StatutAchat; recuLe: string | null }): boolean => a.statut !== 'livre' && a.statut !== 'annule' && !a.recuLe

// ── Which purchase a mail is about ───────────────────────

export interface AchatConnu {
  id: number
  marchand: string
  numeroCommande: string
  suivi: string
  designation: string
  statut: StatutAchat
  recuLe: string | null
}

export interface Rapprochement {
  /** The purchase the mail goes on; null = a new one, or none found. */
  idachat: number | null
  /** A new purchase would be created from this mail. */
  nouveau: boolean
  /** Why he cannot tell alone, said to the person; null when he can. */
  doute: string | null
}

const meme = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** The stored purchase a reading belongs to, among those of its mailbox.
 *  By the order number (and the merchant when both name one), else by the
 *  parcel's tracking number. Without either he asks, proposing the one purchase
 *  under way at that merchant when there is exactly one. Pure. */
export function rapprocher(l: Pick<LectureAchat, 'marchand' | 'numeroCommande' | 'suivi'>, connus: readonly AchatConnu[]): Rapprochement {
  if (l.numeroCommande) {
    const trouve = connus.find((a) => meme(a.numeroCommande, l.numeroCommande) && (!l.marchand || !a.marchand || meme(a.marchand, l.marchand)))
    if (trouve) return { idachat: trouve.id, nouveau: false, doute: null }
    if (!l.marchand) return { idachat: null, nouveau: true, doute: 'Je ne sais pas chez quel marchand cette commande a été passée.' }
    return { idachat: null, nouveau: true, doute: null }
  }
  if (l.suivi) {
    const parSuivi = connus.find((a) => a.suivi && meme(a.suivi, l.suivi))
    if (parSuivi) return { idachat: parSuivi.id, nouveau: false, doute: null }
  }
  const candidats = l.marchand ? connus.filter((a) => enCours(a) && meme(a.marchand, l.marchand)) : []
  if (candidats.length === 1) {
    const c = candidats[0]
    return { idachat: c.id, nouveau: false, doute: `Ce mail ne donne pas de numéro de commande. Je pense qu’il s’agit de « ${c.designation || `commande ${c.numeroCommande}`} ».` }
  }
  return {
    idachat: null,
    nouveau: !!l.marchand,
    doute: 'Ce mail ne donne pas de numéro de commande : je ne sais pas à quel achat le rattacher.',
  }
}
