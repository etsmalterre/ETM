// Agent « Achats divers »: constants shared with the Triage's access rule
// and the Gmail extension's conversation. No import but the Triage's own
// constants (no cycle: catalog.ts imports the agent, the agent imports this).

import { TRIAGES, type BoiteTriage } from '../triage/constantes.js'

export const ACHATS_SLUG = 'suivi-achats'
/** Its names on every screen of the console: the group « Achats » and, under it, its one
 *  skill « Divers » (Vincent 2026-12-14: yarn purchases may come under « Achats » one day,
 *  and they are the core business, « vraiment très différent des achats du quotidien » that
 *  this skill follows). The dashboard widget stays « Suivi des achats ». Slug and skill key
 *  are unchanged (runs, state and the database depend on them). Users only ever see
 *  « Tricobot ». */
export const ACHATS_NOM = 'Achats'
export const COMPETENCE_SUIVI_NOM = 'Divers'
/** Its one skill (claude_doc/agents_autonomie.md § 10): one point per mail read. */
export const COMPETENCE_SUIVI = 'suivi'
/** The Triage category whose mails it reads (triage/categories.ts). */
export const CATEGORIE_ACHAT = 'achat'

/** The mailboxes whose purchases are followed: those whose Triage hands him its mails
 *  sorted « Achat » (triage/constantes.ts `cibles`, ONE fact; Vincent 2026-12-14: « on
 *  commencerait par le mettre sur la boîte à Isa »). Another mailbox = this agent's slug
 *  in its Triage's `cibles`, and a prompt of that Triage that knows the category. */
export const ACHATS_TRIAGES: readonly BoiteTriage[] = TRIAGES.filter((t) => t.cibles.includes(ACHATS_SLUG))

/** The followed mailbox of that address (case ignored), undefined when it is not followed. */
export const boiteSuivie = (boite: string | null | undefined): BoiteTriage | undefined => {
  const b = boite?.trim().toLowerCase()
  return b ? ACHATS_TRIAGES.find((t) => t.boite.toLowerCase() === b) : undefined
}

// ── The dev trial (never in production) ──────────────────
// Vincent 2026-12-14: « un faux agent de dev que je mets sur Gmail ». Outside production a
// person may have the agent read ONE mail, on their click in the extension's panel (« Essai de
// dev »): Tricobot then comes over that mail in the real Gmail, as he does in supervisé. The
// mail is really read (its text goes to the model, as in production); nothing is ever archived
// from dev. No poll ever reads such a mailbox. Which mail: one of their OWN mailbox, or, for a
// pilot, one of the shared mailbox (contact@, where the company's order mails arrive and whose
// every mail the Triage already reads). Never a personal mailbox that is not theirs.

/** Whether this API offers the dev trial: never in production. */
export const essaiDev = (): boolean => process.env.NODE_ENV !== 'production'

/** The mailbox of a dev trial. A shared mailbox (a Triage without readers: contact@) keeps the
 *  usual rights, and the route asks a pilot; any other address has its owner as only reader.
 *  Undefined in production, and for a confidential Triage's mailbox (isabelle@: followed for
 *  real, and nobody's to try on). */
export const boiteEssai = (boite: string | null | undefined): BoiteTriage | undefined => {
  const b = boite?.trim().toLowerCase()
  if (!essaiDev() || !b) return undefined
  const triage = TRIAGES.find((t) => t.boite.toLowerCase() === b)
  if (triage?.lecteurs) return undefined
  return { slug: 'essai-dev', boite: b, cibles: [], lecteurs: triage ? null : [b] }
}

/** The shared mailboxes a dev trial may read (empty in production). */
export const boitesEssaiPartagees = (): string[] =>
  TRIAGES.flatMap((t) => (boiteEssai(t.boite) ? [t.boite.toLowerCase()] : []))

/** The mailbox whose purchase mails may be shown and answered: a followed one, or (dev only)
 *  the one of a trial. */
export const boiteDesAchats = (boite: string | null | undefined): BoiteTriage | undefined =>
  boiteSuivie(boite) ?? boiteEssai(boite)
