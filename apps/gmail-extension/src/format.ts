// Pure wording / formatting helpers (French UI, same vocabulary as ETM's
// Agents IA screens: apps/web/src/pages/AgentsIa.tsx, components/agents-ia/Triage.tsx).

import type { Categorie, Conversation, LigneFacture, Message, PointAchat, Presence, RunStatut, GmailContext } from './types'

export const STATUT_LABEL: Partial<Record<RunStatut, string>> = {
  ecrit: 'Enregistré',
  simule: 'Simulé',
  a_verifier: 'À vérifier',
  verifie: 'Vérifié',
  deja_importe: 'Déjà importé',
  ignore: 'Ignoré',
  erreur: 'Erreur',
  trie: 'Trié',
}

/** Pill tone of a run statut (sidepanel.css .pill.<tone>). */
export function statutTone(s: RunStatut): 'ok' | 'warn' | 'bad' | 'muted' {
  if (s === 'ecrit' || s === 'verifie' || s === 'trie') return 'ok'
  if (s === 'a_verifier') return 'warn'
  if (s === 'erreur') return 'bad'
  return 'muted'
}

export const TRANSMISSION_LABEL: Record<string, string> = {
  transmis: 'Transmis',
  deja_traite: 'Déjà traité',
  non_transmis: 'Non transmis',
  erreur: 'Erreur',
}

export const ORGANISATION_LABEL: Record<string, string> = {
  interne: 'Interne',
  client: 'Client',
  sous_traitant: 'Sous-traitant',
  fournisseur: 'Fournisseur',
  transporteur: 'Transporteur',
  prospect: 'Prospect',
}

export const TRAITEMENT_LABEL: Record<string, string> = {
  validee: 'Validée',
  reclamee: 'Réclamée',
  reclamation_close: 'Réclamation close',
}

/** The agent's verdict on an invoice line, as Sous-traitants › Factures says it. */
export function verdictLigne(l: Pick<LigneFacture, 'verdict' | 'nature'>): { label: string; tone: 'ok' | 'warn' | 'bad' | 'muted' } {
  if (l.verdict === 'info') return { label: 'Info', tone: 'muted' }
  if (l.verdict === 'conforme') return { label: 'Conforme', tone: 'ok' }
  return l.nature === 'non_verifie' ? { label: 'Non vérifié', tone: 'warn' } : { label: 'Écart', tone: 'bad' }
}

export function libelleCategorie(cle: string, categories: readonly Categorie[]): string {
  return categories.find(c => c.cle === cle)?.libelle ?? cle
}

const euro = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' })
const nombre = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 })

// Intl uses narrow no-break spaces; plain spaces read the same and test simply.
const plain = (s: string) => s.replace(/[  ]/g, ' ')

export function formatEuro(n: number | null): string {
  return n === null ? '' : plain(euro.format(n))
}

export function formatNombre(n: number | null, unite = ''): string {
  return n === null ? '' : plain(nombre.format(n)) + (unite ? ` ${unite}` : '')
}

export function formatDate(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${String(d.getFullYear()).slice(2)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** « Céline FERNANDES <mct.celine@…> » → « Céline FERNANDES ». */
export function nomExpediteur(de: string): string {
  const m = /^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/.exec(de)
  return (m && m[1].trim()) || de.replace(/[<>]/g, '').trim()
}

/** Something on this message waits for a person. */
export function aVerifier(m: Message): boolean {
  if (m.triage?.statut === 'erreur') return true
  if (m.bl.some(b => b.statut === 'a_verifier' || b.statut === 'erreur')) return true
  return m.factures.some(f => f.statut === 'erreur' || (f.statut === 'a_verifier' && !f.traitement))
}

/** An agent handled this mail (a BL, an invoice, a purchase), as opposed to
 *  the Triage that only sorted it. */
export function traiteParUnAgent(m: Message): boolean {
  return m.bl.length > 0 || m.factures.length > 0 || (m.achats?.length ?? 0) > 0
}

/** The purchase mail of the conversation Tricobot waits for an answer on
 *  (« Est-ce correct ? », or his question when he has a doubt): the oldest. */
export function achatEnAttente(conv: Conversation): PointAchat | null {
  for (const m of conv.messages) {
    const p = m.achats?.find(a => a.question === 'saisie' || a.question === 'aide')
    if (p) return p
  }
  return null
}

/** Tricobot on the conversation (Vincent 2026-12-15): the oldest mail where a person has
 *  something to do, else the last one he handled. Null: he has nothing to say here. */
export function presenceDuFil(conv: Conversation): (Presence & { messageId: string }) | null {
  const avec = conv.messages.filter((m): m is Message & { presence: Presence } => !!m.presence)
  const m = avec.find(x => x.presence.etat === 'attend') ?? avec[avec.length - 1]
  return m ? { ...m.presence, messageId: m.id } : null
}

/** An ERP path the API gave, as a link of this ETM; null for anything that is not a plain path. */
export function lienErp(erpUrl: string, chemin: string | undefined): string | null {
  return chemin && /^\/[^/\\]/.test(chemin) ? `${erpUrl.replace(/\/+$/, '')}${chemin}` : null
}

const ACHAT_DIT: Record<PointAchat['etat'], string> = {
  attente: 'attend ta réponse',
  enregistre: 'achat enregistré',
  refuse: 'achat non enregistré',
  laisse: 'mail laissé tel quel',
  corrige: 'achat corrigé',
}

export interface BadgeSummary {
  text: string
  /** A BL, an invoice or a purchase mail waits for a person. An uncorrected triage counts as right. */
  attention: boolean
}

/** Chip shown next to the Gmail subject, only where Tricobot handled a mail AS
 *  AN AGENT (Vincent 2026-12-14): a BL, an invoice, a purchase. A mail the
 *  Triage only sorted gets no chip: its category is in the side panel and in
 *  its Gmail label. Null = no chip. */
export function badgeSummary(conv: Conversation): BadgeSummary | null {
  const traites = conv.messages.filter(traiteParUnAgent)
  if (traites.length === 0) return null
  const last = traites[traites.length - 1]
  const parts: string[] = []
  const bl = last.bl.find(b => b.bordereau)
  if (bl) parts.push(`BL ${bl.bordereau}`)
  const facture = last.factures.find(f => f.numero)
  if (facture) parts.push(`facture ${facture.numero}`)
  const attente = achatEnAttente(conv)
  const achat = attente ?? last.achats?.[last.achats.length - 1]
  // What the mail said (« Commande annulée le 18/12/2026 »), worded by the API: « achat
  // enregistré » on a cancellation misled (Vincent 2026-12-21).
  if (achat) parts.push((achat.etat === 'enregistre' && achat.information) || ACHAT_DIT[achat.etat])
  if (parts.length === 0) parts.push('traité')
  return { text: parts.join(' · '), attention: attente !== null || conv.messages.some(m => aVerifier(m) || m.presence?.etat === 'attend') }
}

/** The conversation a Gmail tab shows (mailbox + thread), '' in a list view: what a badge
 *  answers about, so that a late answer never lands on another mail. */
export const filDe = (c: Pick<GmailContext, 'mailbox' | 'threadId'> | null): string => (c?.threadId ? `${c.mailbox ?? ''}|${c.threadId}` : '')

/** '2026-12-13' → '13/12/2026'. */
export function jourFr(iso: string | null): string {
  return iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : ''
}

/** What he read besides the sentence: the merchant, the order, the parcel. One short line each. */
export function detailsAchat(p: PointAchat): string[] {
  const l = p.lecture
  const out: string[] = []
  const qui = [l.marchand, l.numeroCommande && `commande ${l.numeroCommande}`].filter(Boolean).join(' · ')
  if (qui) out.push(qui)
  const colis = [l.transporteur, l.suivi && `suivi ${l.suivi}`].filter(Boolean).join(' · ')
  if (colis) out.push(colis)
  if (l.montant !== null) out.push(`Total ${formatEuro(l.montant)}`)
  return out
}
