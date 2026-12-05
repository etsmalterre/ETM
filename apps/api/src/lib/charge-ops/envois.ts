// Console › « Charge opérationnelle »: who SENT a mail, when no person wrote it
// (migration 0101). Gmail does not know whether a mail of a mailbox was typed
// by its owner or sent by our code under their name: the sending code says so
// here, at the send (lib/gmail.ts, option `expediteur`).
//
//   absent        a person composed it: the send dialog (subject and body come
//                 from the request), or Gmail itself. Nothing is written.
//   'application' the code wrote it with nobody in front of it: a notification
//                 (lib/notify.ts), a scheduled report.
//   'tricobot'    an agent wrote AND sent it by itself. None does today.
//
// The measure starts the day after the migration ran (`charge_ops_repere`,
// key `expediteurs`): before it nothing was marked, and nothing says who sent.
//
// Kept apart from mails.ts on purpose: lib/gmail.ts imports this file, which
// must not pull the Gmail readers in.

import { mpsPg } from '../mps-pg.js'
import { BOITES_CHARGE } from './boites.js'

/** A sender that is not a person. */
export type ExpediteurAuto = 'application' | 'tricobot'

/** Marks a mail our code just sent from a followed mailbox. The collector
 *  usually has not seen it yet (it passes hourly): the row is created, and the
 *  collector fills in what it reads on the header without touching the mark.
 *  Returns false for a mailbox that is not followed. Never throws: a measure
 *  must not fail a send that already left. */
export async function noterEnvoi(boite: string, gmailId: string, threadId: string | null, par: ExpediteurAuto): Promise<boolean> {
  const b = boite.trim().toLowerCase()
  if (!BOITES_CHARGE.includes(b) || !gmailId) return false
  try {
    await mpsPg()`
      INSERT INTO mail_flux (boite, gmail_id, thread_id, le, sens, envoye_par)
      VALUES (${b}, ${gmailId}, ${threadId ?? ''}, now(), 'envoye', ${par})
      ON CONFLICT (boite, gmail_id) DO UPDATE SET envoye_par = EXCLUDED.envoye_par`
    return true
  } catch (err) {
    console.error('[charge-ops] noterEnvoi failed:', err instanceof Error ? err.message : err)
    return false
  }
}
