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
 *  every agent that is no confidential Triage. */
export async function lecteurAgent(req: Pick<Request, 'userId' | 'session'>, slug: string): Promise<boolean> {
  const t = triageDe(slug)
  return !t || lecteurTriage(req, t)
}

/** A Triage run as a non-reader sees it: no extract, no reason, no attachment
 *  name, no words of a correction, a score or a note (who and when stay). Pure. */
export function masquerRunTriage(r: AgentRun): AgentRun {
  const res = { ...(r.resultat ?? {}) } as Record<string, unknown>
  if ('extrait' in res) res.extrait = ''
  if ('raison' in res) res.raison = ''
  if (Array.isArray(res.piecesJointes)) res.piecesJointes = []
  if (Array.isArray(res.corrections)) res.corrections = (res.corrections as Array<Record<string, unknown>>).map((c) => ({ ...c, commentaire: '' }))
  return {
    ...r,
    resultat: res,
    evaluation: r.evaluation ? { ...r.evaluation, commentaire: '' } : r.evaluation,
    notesDev: r.notesDev?.map((n) => ({ ...n, commentaire: '' })),
    lecons: r.lecons?.map((n) => ({ ...n, commentaire: '' })),
    // The screens say why the extract, the reason and the words are empty.
    contenuMasque: true,
  } as AgentRun
}
