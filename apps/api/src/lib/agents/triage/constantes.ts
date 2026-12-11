// Agent « Triage » — constants shared with the agents it hands mail to. No
// import here: bl-ennoblisseur.ts and factures-sst/agent.ts read them (through
// relais.ts), and the Triage imports those agents (no cycle).
//
// ONE Triage per mailbox (Vincent 2026-12-11): the same code, parameterised
// by a `BoiteTriage`, each with its own slug, runs, versions, prompt, mode and
// score. Agents IA shows them side by side in the folder « Triage », each named
// by its mailbox.

export const TRIAGE_SLUG = 'triage'

/** The mailbox the Triage reads — the one every dyer, client and supplier writes to. */
export const TRIAGE_BOITE = process.env.AGENT_TRIAGE_BOITE?.trim() || 'contact@etsmalterre.com'

export const TRIAGE_ISABELLE_SLUG = 'triage-isabelle'
export const TRIAGE_ISABELLE_BOITE = 'isabelle@etsmalterre.com'

/** Vincent's account: a reader of every confidential mailbox (decision 2026-12-11). */
export const LECTEUR_DIRECTION = 'vincent@etsmalterre.com'

export interface BoiteTriage {
  /** The agent's slug. ⚠️ contact@'s stays `triage`: runs, corrections, Charge
   *  opérationnelle and Tricobot's links depend on it. */
  slug: string
  boite: string
  /** Hands mail to the agents behind a category (BL Ennoblisseur, Factures,
   *  Transport) and is the Triage they wait for (relais.ts). contact@ only:
   *  those agents read their attachments from contact@. On another mailbox
   *  « actif » = the Gmail labels only (Vincent 2026-12-11: a mistake costs
   *  a wrong label, nothing more). */
  transmet: boolean
  /** The accounts (by their `utilisateur.email`) who may open a mail's content
   *  (thread, attachments, the extract and the model's reason) and correct its
   *  triage. Null = the usual rights of Agents IA (corriger_triage). Others
   *  still see the date, the correspondent, the subject and the categories. */
  lecteurs: readonly string[] | null
}

export const TRIAGES: readonly BoiteTriage[] = [
  { slug: TRIAGE_SLUG, boite: TRIAGE_BOITE, transmet: true, lecteurs: null },
  // Isabelle's own mailbox (Vincent 2026-12-11): « actif » from day one, labels only.
  { slug: TRIAGE_ISABELLE_SLUG, boite: TRIAGE_ISABELLE_BOITE, transmet: false, lecteurs: [TRIAGE_ISABELLE_BOITE, LECTEUR_DIRECTION] },
]

/** The Triage of an agent slug, undefined when the agent is no Triage. */
export const triageDe = (slug: string): BoiteTriage | undefined => TRIAGES.find((t) => t.slug === slug)

/** The Triage that reads a mailbox (case ignored), undefined without one. */
export const triageDeBoite = (boite: string): BoiteTriage | undefined => {
  const b = boite.trim().toLowerCase()
  return TRIAGES.find((t) => t.boite.toLowerCase() === b)
}

/** contact@'s Triage: the one the agents behind wait for. */
export const TRIAGE_CONTACT: BoiteTriage = TRIAGES[0]

/** Whether an account (its email, null without one) may read the content of
 *  this Triage's mails and correct them. Pure (tests). */
export function estLecteur(t: BoiteTriage, email: string | null): boolean {
  if (!t.lecteurs) return true
  const e = email?.trim().toLowerCase()
  return !!e && t.lecteurs.some((x) => x.toLowerCase() === e)
}
