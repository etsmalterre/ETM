// « Tricobot » feedback — the one way an agent learns how it did (decision
// Vincent 2026-10-02). Users only ever see Tricobot; each item an agent
// produced carries its feedback back to that agent's run:
//   - silence when a person handled the item = réussite (recorded at the
//     moment of the human action that proves review: an invoice validated,
//     rolls received, a point marked « Traité »);
//   - a correction (an edit of what Tricobot wrote, or the Tricobot icon) =
//     échec, with why — what the next prompt version is written from.
// Never given in Agents IA (the admin side only shows it).
//
// A réussite needs no words, but it keeps the ones a person wrote (2026-12-07):
// « Oui » to « Avais-je raison de demander ton avis ? » comes with an optional
// « Qu'est-ce qui rendait ce cas douteux ? », and that answer is a lesson too.
// Until then every réussite was stored with an empty comment, so the console
// never showed it. A caller whose comment only makes sense with a correction
// (the réception dialog, one comment for several lots) passes '' itself.
//
// Storage stays on the run (`evaluation` for an agent scored per run, BL;
// `avisPoints[cle]` for one scored per item) until the agent stores move to
// PostgreSQL. Factures writes its line scores through its own table
// (factures-sst/suivi.ts) and the Superviseur through its widget route —
// both land in the same fields.

import { modifierRun, type Auteur, type Evaluation } from './store.js'

export interface Retour {
  slug: string
  runId: string
  /** The item within the run, or null for an agent scored per run. */
  cle: string | null
  /** true = nobody had anything to correct (most often in silence). */
  juste: boolean
  /** What the person wrote. Required when not juste, unless corrections say it;
   *  optional when juste, and kept when given. */
  commentaire: string
  /** BL: the fields the person changed in the pre-fill, one line each — stored
   *  apart from the comment so both stay readable (2026-10-12). */
  corrections?: string[]
  par: Auteur
  /** An échec already recorded stays: a later silent pass over the same item
   *  (a second partial réception of the same BL) must not erase a correction. */
  garderEchec?: boolean
}

/** Record one feedback on a run. Returns false when the run no longer exists. */
export async function enregistrerRetour(r: Retour): Promise<boolean> {
  if (!r.juste && !r.commentaire.trim() && !r.corrections?.length) throw new Error('Une correction de Tricobot se donne avec un pourquoi.')
  const e: Evaluation = r.juste
    ? { note: 'reussite', commentaire: r.commentaire.trim(), par: r.par, le: new Date().toISOString() }
    : { note: 'echec', commentaire: r.commentaire.trim(), ...(r.corrections?.length ? { corrections: r.corrections } : {}), par: r.par, le: new Date().toISOString() }
  const run = await modifierRun(r.slug, r.runId, (x) => {
    const avant = r.cle ? x.avisPoints?.[r.cle] : x.evaluation
    if (r.garderEchec && r.juste && avant?.note === 'echec') return
    if (r.cle) x.avisPoints = { ...(x.avisPoints ?? {}), [r.cle]: e }
    else x.evaluation = e
  })
  return run !== null
}
