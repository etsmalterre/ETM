// The tracking link of a shipment (Vincent 2026-12-14, feature num-suivi):
// what Expe shows beside a transport's number, and what the espace client
// gives the customer to follow its goods on the carrier's own site.
//
// Two places hold a link, both typed by a person in Expe:
//   expe_transporteur.lien_suivi  the carrier's tracking page, typed once on
//                                 its fiche. « {numero} » in it stands for the
//                                 shipment's number; without it the link is
//                                 the carrier's page, where the number is typed.
//   envoi.lien_suivi              a link pasted on ONE transport (a carrier
//                                 with no public page, a one-off): it wins.
//
// The number a customer may read is `numeroPublic`: the « N° de suivi », else
// the « Récépissé ». Measured 2026-12-14 on the 23 first transports: Laetitia
// types DPD's parcel number in the first and Cognard's or Mazet's in the
// second, never both; either is what the carrier asks for.
//
// One rule, read by Expe (lib/expe-transport.ts) and by the espace client
// (lib/espace-commandes.ts). Pure, except `modelesSuivi`.

import type { Sql } from 'postgres'

/** What stands for the shipment's number in a carrier's link. */
export const JOKER_NUMERO = '{numero}'
export const LIEN_SUIVI_MAX = 500

/** A link as a person typed it: '' when empty, null when it is not a web
 *  address. « www.transporteur.fr/suivi » gets its https://. Only http(s):
 *  the customer's browser opens it. */
export function lireLien(v: unknown): string | null {
  const s = (typeof v === 'string' ? v : '').trim()
  if (s === '') return ''
  if (s.length > LIEN_SUIVI_MAX || /\s/.test(s)) return null
  const avecProtocole = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`
  let url: URL
  try { url = new URL(avecProtocole.split(JOKER_NUMERO).join('0')) } catch { return null }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (!url.hostname.includes('.')) return null
  return avecProtocole
}

/** The number the carrier knows the shipment by, as typed: the « N° de
 *  suivi », else the « Récépissé ». A value with no digit is a note (« Par eux
 *  même », seen 2026-12-01), never a number: '' then. */
export function numeroPublic(numeroSuivi: string | null | undefined, recepisse: string | null | undefined): string {
  return [numeroSuivi, recepisse].map((s) => (s ?? '').trim()).find((s) => /\d/.test(s)) ?? ''
}

/** The first number of what was typed: « 10804002079140 et 41 » (two parcels)
 *  opens the first one. '' when nothing in it reads as a number. */
export function premierNumero(numero: string): string {
  return numero.match(/[A-Za-z0-9]*\d[A-Za-z0-9]*/g)?.find((m) => m.length >= 5) ?? ''
}

/** The link that opens the carrier's tracking of a shipment, '' when there is
 *  none: the one pasted on the transport, else the carrier's with the number
 *  in it. A carrier's link without « {numero} » is its page, given only when
 *  there is a number to type there. */
export function lienSuivi(s: { lien?: string | null; modele?: string | null; numero: string }): string {
  const colle = lireLien(s.lien ?? '')
  if (colle) return colle.split(JOKER_NUMERO).join('')
  const modele = lireLien(s.modele ?? '')
  if (!modele) return ''
  if (!modele.includes(JOKER_NUMERO)) return s.numero.trim() === '' ? '' : modele
  const numero = premierNumero(s.numero)
  return numero === '' ? '' : modele.split(JOKER_NUMERO).join(encodeURIComponent(numero))
}

/** What the row « Lien de suivi » of a transport says, in Expe: the link that
 *  opens (as `lienSuivi`), and whether its carrier has a tracking page at all.
 *  Without one (Cognard, Lachal: a customer space behind a login) the row says
 *  « Pas de suivi en ligne » instead of waiting for a number. Asked by Expe's
 *  « Modifier » for the carrier and the numbers being typed (Vincent
 *  2026-12-15: the link showed only once saved, over a field left empty). */
export function suiviTransport(s: { lien?: string | null; modele?: string | null; numero: string }): { lien: string; en_ligne: boolean } {
  return { lien: lienSuivi(s), en_ligne: !!lireLien(s.modele ?? '') }
}

/** The tracking link of each of these carriers (those that have one). */
export async function modelesSuivi(sql: Sql, idsTransporteur: readonly number[]): Promise<Map<number, string>> {
  const ids = Array.from(new Set(idsTransporteur.filter((id) => id > 0)))
  if (ids.length === 0) return new Map()
  const rows = await sql<{ id: number; lien: string }[]>`
    SELECT idtransporteur AS id, lien_suivi AS lien FROM expe_transporteur
     WHERE idtransporteur IN ${sql(ids)} AND lien_suivi <> ''`
  return new Map(rows.map((r) => [Number(r.id), r.lien]))
}
