// Who may read a Triage's mails (Vincent 2026-12-11). contact@ is the shared
// mailbox: the usual rights of Agents IA. A personal mailbox (isabelle@) is
// confidential: its content (the thread, the attachments, the run's extract,
// the model's reason, the words of a correction or a note) and the correction
// of its triage belong to its `lecteurs` (constantes.ts) — Isabelle and
// Vincent. Everyone else sees the date, the correspondent, the subject and the
// categories, and the numbers, as Charge opérationnelle shows them.
//
// ⚠️ « Voir comme »: BOTH the person behind the session and the account looked
// through must be readers. Vincent seeing as someone else sees what they see;
// nobody reads Isabelle's mail by looking through her account.

import type { Request } from 'express'
import { getUserEmail } from '../../user-emails.js'
import type { AgentRun } from '../store.js'
import { ACHATS_SLUG, ACHATS_TRIAGES } from '../achats/constantes.js'
import { estLecteur, triageDe, type BoiteTriage } from './constantes.js'

/** Whether the caller may read this Triage's mails and correct them. True on a
 *  mailbox without readers; false without a session (a device, anonymous). */
export async function lecteurTriage(req: Pick<Request, 'userId' | 'session'>, t: BoiteTriage): Promise<boolean> {
  if (!t.lecteurs) return true
  const reel = req.session?.idutilisateur
  const vu = req.userId
  if (reel === undefined || vu === undefined) return false
  const ids = reel === vu ? [reel] : [reel, vu]
  const emails = await Promise.all(ids.map((id) => getUserEmail(id).catch(() => null)))
  return emails.every((e) => estLecteur(t, e))
}

/** Whether the caller may read the content of this agent's runs: true for
 *  every agent that reads no confidential mailbox. « Achats divers » reads
 *  the mails of the mailboxes it follows (Vincent 2026-12-14, Isabelle's
 *  first): what it read there belongs to the readers of each of them. */
export async function lecteurAgent(req: Pick<Request, 'userId' | 'session'>, slug: string): Promise<boolean> {
  if (slug === ACHATS_SLUG) {
    for (const b of ACHATS_TRIAGES) if (!(await lecteurTriage(req, b))) return false
    return true
  }
  const t = triageDe(slug)
  return !t || lecteurTriage(req, t)
}

/** A run of a confidential mailbox (a Triage's, or « Achats divers »'s) as a
 *  non-reader sees it: no extract, no reason, no attachment name, nothing of
 *  what was read in the mail, no words of a correction, a score or a note (who
 *  and when stay). Pure. */
export function masquerRunTriage(r: AgentRun): AgentRun {
  const res = { ...(r.resultat ?? {}) } as Record<string, unknown>
  if ('extrait' in res) res.extrait = ''
  if ('raison' in res) res.raison = ''
  if (Array.isArray(res.piecesJointes)) res.piecesJointes = []
  if (Array.isArray(res.corrections)) res.corrections = (res.corrections as Array<Record<string, unknown>>).map((c) => ({ ...c, commentaire: '' }))
  // A Triage's hand-offs: the line of each run of the agent behind is what THAT agent read
  // in the mail (« Achats › Divers »: the purchase), and a failed hand-off's reason may
  // quote it. Who got the mail and how it went stay.
  if (Array.isArray(res.transmissions)) {
    res.transmissions = (res.transmissions as Array<Record<string, unknown>>).map((x) => ({
      ...x,
      ...(x.statut === 'erreur' ? { raison: '' } : {}),
      runs: Array.isArray(x.runs) ? (x.runs as Array<Record<string, unknown>>).map((r) => ({ ...r, resume: '' })) : [],
    }))
  }
  // « Achats divers »: what he read in the mail (the purchase, the passage cited, his
  // doubts) and the one line that says it. The point's state stays (the numbers).
  const achat = r.slug === ACHATS_SLUG
  if (achat) { res.lecture = null; res.doutes = []; res.phrase = '' }
  return {
    ...r,
    ...(achat ? { resume: '' } : {}),
    resultat: res,
    evaluation: r.evaluation ? { ...r.evaluation, commentaire: '' } : r.evaluation,
    notesDev: r.notesDev?.map((n) => ({ ...n, commentaire: '' })),
    lecons: r.lecons?.map((n) => ({ ...n, commentaire: '' })),
    // The screens say why the extract, the reason and the words are empty.
    contenuMasque: true,
  } as AgentRun
}
