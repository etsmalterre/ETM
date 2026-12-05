// Console › « Charge opérationnelle »: the mailboxes whose flow is followed
// (decision Vincent 2026-12-05). A list of its own: never SUPERVISEUR_BOITES,
// which holds a mailbox Vincent excluded here and serves another purpose.

/** The shared mailbox: the only one where « who handled the mail » (Tricobot
 *  alone, Tricobot then a person, a person alone) is told apart. */
export const BOITE_PARTAGEE = 'contact@etsmalterre.com'

export const BOITES_CHARGE: readonly string[] = [
  BOITE_PARTAGEE,
  'isabelle@etsmalterre.com',
  // Laetitia (laetitia@ does not exist).
  'l.tellier@etsmalterre.com',
  // Nico.
  'n.antonino@etsmalterre.com',
]

/** The mail history is read back to this day (two full years to compare seasons). */
export const REPRISE_MAILS_DEPUIS = '2025-01-01'

/** A mail's subject and correspondent are kept this long, then cleared (the
 *  journal's own retention; decision Vincent 2026-12-05). The row and what it
 *  counts stay. */
export const CONSERVATION_TEXTE_JOURS = 365

/** journal_activite starts that day (lib/journal-activite.ts). */
export const REPRISE_JOURNAL_DEPUIS = '2026-10-06'
