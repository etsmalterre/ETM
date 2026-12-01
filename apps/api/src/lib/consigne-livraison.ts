// « Consigne de livraison » of a delivery address (adresse.consigne_livraison,
// migration 0096, Vincent 2026-12-01): what the carrier must do there
// (appointment to book, reception hours, tail lift, call before). It goes to
// the carrier on Expe's pickup request (PDF + mail). Never `adresse.commentaire`,
// an internal note.

import { CORPS_RICHE } from './email-riche.js'

/** The value a request body carries: trimmed text, '' to clear, undefined when
 *  the field was not sent (a caller that does not know it never blanks it). */
export function consigneLivraison(v: unknown): string | undefined {
  if (v === undefined) return undefined
  if (v === null) return ''
  return String(v).replace(/\r\n?/g, '\n').trim()
}

/** The editor's « Rouge (alerte) », one of COULEURS_EMAIL (kept by nettoyerHtmlEmail). */
export const ROUGE_CONSIGNE = '#c62828'

function echapper(t: string): string {
  return t
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const paragraphe = (t: string) => `<p>${echapper(t).replace(/\n/g, '<br>')}</p>`

/**
 * A mail body made of paragraphs, with the delivery instruction between
 * `avant` and `apres`. Without an instruction: plain text, the paragraphs
 * joined by a blank line (the body as it always was). With one: a rich body
 * (CORPS_RICHE + HTML, every text escaped), the instruction in bold red so the
 * carrier cannot miss it (Vincent 2026-12-01).
 */
export function corpsAvecConsigne(avant: string[], consigne: string | null | undefined, apres: string[]): string {
  const c = (consigne ?? '').replace(/\r\n?/g, '\n').trim()
  if (!c) return [...avant, ...apres].join('\n\n')
  const lignes = c.split('\n').map((l) => echapper(l.trim())).filter(Boolean)
  const texte = lignes.length > 1 ? `<br>${lignes.join('<br>')}` : ` ${lignes[0]}`
  const bloc = `<p><strong><span style="color:${ROUGE_CONSIGNE}">CONSIGNE DE LIVRAISON :${texte}</span></strong></p>`
  return CORPS_RICHE + [...avant.map(paragraphe), bloc, ...apres.map(paragraphe)].join('')
}
