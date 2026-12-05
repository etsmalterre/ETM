// Console › « Charge opérationnelle »: who writes. The mails behind a chart
// part counted by correspondent (GET /mails/correspondants), and the key that
// groups them, which the list takes back as a filter (GET /mails/liste
// ?correspondant=) so a part's count and its list are the same number.
//
// Pure. The key is read from `mail_flux.correspondant` as the collector stored
// it (regles.ts `correspondantDe`: « Name <address> » or the address for a
// received mail, the first recipient's address then « + N » for a sent one).
//
// ⚠️ ONE grouping rule, `cleCorrespondant`:
//   - a company's domain (mateltextiles.fr): everyone there is one correspondent;
//   - EXCEPT where a domain would put unrelated people together: a public mail
//     provider (gmail.com, orange.fr…) gives one entry per ADDRESS;
//   - and the house's own domains too: a colleague is a person, « etsmalterre.com »
//     as one part would say nothing.
// A sub-domain is its own key (bounce.linkedin.com is not linkedin.com): no
// public-suffix list here, and the senders it would merge are automatic ones.

import { estInterne } from '../agents/superviseur/reponses.js'

/** Mail providers of the general public: a domain there is not a company. */
const FOURNISSEURS_PUBLICS: ReadonlySet<string> = new Set([
  'wanadoo.fr', 'orange.fr', 'free.fr', 'laposte.net', 'sfr.fr', 'neuf.fr', 'bbox.fr', 'numericable.fr', 'club-internet.fr', 'aliceadsl.fr',
  'cegetel.net', 'voila.fr', 'nordnet.fr', 'me.com', 'mac.com', 'proton.me', 'pm.me',
])
/** The same, whatever the country ending (hotmail.fr, hotmail.com, outlook.be…). */
const FAMILLES_PUBLIQUES = /^(gmail|googlemail|hotmail|outlook|live|msn|yahoo|ymail|gmx|aol|icloud|protonmail)\.[a-z.]+$/

export const estFournisseurPublic = (domaine: string): boolean => FOURNISSEURS_PUBLICS.has(domaine) || FAMILLES_PUBLIQUES.test(domaine)

/** The address inside a stored correspondent, lower case; null without one. */
export function adresseCorrespondant(correspondant: string | null | undefined): string | null {
  if (!correspondant) return null
  const m = /<([^<>\s]+@[^<>\s]+)>\s*$/.exec(correspondant) ?? /([^\s<>,;"'()]+@[^\s<>,;"'()]+)/.exec(correspondant)
  const adresse = m?.[1].toLowerCase().replace(/\.+$/, '')
  return adresse && /^[^@]+@[^@]+$/.test(adresse) ? adresse : null
}

/** What a mail is grouped under: the domain, or the whole address for a public
 *  provider and for a colleague. Null = no correspondent kept (past its year,
 *  never read) or none with an address. */
export function cleCorrespondant(correspondant: string | null | undefined): string | null {
  const adresse = adresseCorrespondant(correspondant)
  if (!adresse) return null
  const domaine = adresse.slice(adresse.indexOf('@') + 1)
  return estFournisseurPublic(domaine) || estInterne(adresse) ? adresse : domaine
}

export interface ComptageCorrespondants {
  /** Every mail counted. = correspondants + autres.mails + inconnus. */
  total: number
  /** Mails without a usable correspondent (see `cleCorrespondant`). */
  inconnus: number
  /** The biggest ones, most mails first (then by key, so the order is stable). */
  correspondants: { cle: string; libelle: string; mails: number }[]
  /** What is beyond the limit. */
  autres: { correspondants: number; mails: number }
}

/** The correspondents of a set of mails, the `limite` biggest named. */
export function compterCorrespondants(correspondants: readonly (string | null | undefined)[], limite: number): ComptageCorrespondants {
  const parCle = new Map<string, number>()
  let inconnus = 0
  for (const c of correspondants) {
    const cle = cleCorrespondant(c)
    if (cle === null) inconnus++
    else parCle.set(cle, (parCle.get(cle) ?? 0) + 1)
  }
  const tries = [...parCle].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  const reste = tries.slice(limite)
  return {
    total: correspondants.length,
    inconnus,
    // The key reads well as it is (a domain, an address): no name lookup.
    correspondants: tries.slice(0, limite).map(([cle, mails]) => ({ cle, libelle: cle, mails })),
    autres: { correspondants: reste.length, mails: reste.reduce((n, [, m]) => n + m, 0) },
  }
}
