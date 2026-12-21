// Moving the agents' Gmail labels from « ETM/… » to « Tricobot/… » (Vincent
// 2026-12-13). The planning half of scripts/renommer-libelles-tricobot.ts:
// pure (names in, actions out), so it is tested without Gmail.
//
// A label is RENAMED (labels.patch: same id, every mail keeps it) unless its
// new name already exists (the new API created it before the script ran):
// then it is MERGED (its mails get the existing label, the old one is deleted).
// Nothing outside « ETM » / « ETM/… » is ever touched.

import { ANCIENNE_RACINE, CATEGORIES, LIBELLE_RACINE, libelleActuel } from './triage/categories.js'

export interface LibelleGmail {
  id: string
  nom: string
}

export type ActionLibelle =
  | { op: 'renommer'; id: string; de: string; vers: string }
  | { op: 'fusionner'; id: string; de: string; vers: string; versId: string }

/** Whether a label is one of the agents' old ones. Exact case: « ETM » only. */
export const estAncienLibelle = (nom: string): boolean => nom === ANCIENNE_RACINE || nom.startsWith(`${ANCIENNE_RACINE}/`)

/** The actions that move a mailbox's old labels under the new root, in the
 *  order to run them: sorted by new name (readable), except the root's merge,
 *  kept last so the old « ETM » goes once its children have left it. Gmail
 *  compares names without case: an existing « tricobot/x » is a merge target.
 *  Idempotent: once run, a mailbox plans nothing. */
export function planifierLibelles(libelles: readonly LibelleGmail[]): ActionLibelle[] {
  const parNom = new Map(libelles.map((l) => [l.nom.toLowerCase(), l]))
  const actions: ActionLibelle[] = []
  for (const l of libelles) {
    if (!estAncienLibelle(l.nom)) continue
    const vers = libelleActuel(l.nom)
    const cible = parNom.get(vers.toLowerCase())
    actions.push(cible ? { op: 'fusionner', id: l.id, de: l.nom, vers: cible.nom, versId: cible.id } : { op: 'renommer', id: l.id, de: l.nom, vers })
  }
  const dernier = (a: ActionLibelle) => (a.op === 'fusionner' && a.de === ANCIENNE_RACINE ? 1 : 0)
  return actions.sort((a, b) => dernier(a) - dernier(b) || a.vers.localeCompare(b.vers, 'fr'))
}

// ── Which labels exist (Vincent 2026-12-21) ──────────────
// A mail carries a « Tricobot/… » label only when an agent REALLY handled it, and the
// agent that did sets it itself: « BL traité » / « BL à vérifier » (bl-ennoblisseur.ts),
// « Achat » (achats/agent.ts, once the purchase is written in ETM). The Triage sets
// none: the sorting is read in the console. Its old labels (one per category) are taken
// out of the mailboxes by scripts/retirer-libelles-tri.ts, whose plan is made here.

export const LIBELLE_ACHAT = `${LIBELLE_RACINE}/Achat`

/** Whether a label is one the Triage set until 2026-12-21: exactly a category's name, or
 *  one level under the two that were nested by dyer. */
export function estLibelleDeTri(nom: string): boolean {
  return CATEGORIES.some((c) => {
    const base = `${LIBELLE_RACINE}/${c.libelle}`
    return nom === base || ((c.cle === 'bl_ennoblisseur' || c.cle === 'facture_sous_traitant') && nom.startsWith(`${base}/`))
  })
}

export type RetraitLibelle = LibelleGmail & {
  /** supprimer: the label goes, its mails stay as they are; filtrer: « Achat » where
   *  purchases are followed, kept on the mails written in ETM and taken off the others;
   *  garder: an agent's label, or one under Tricobot/ nobody here knows. */
  op: 'supprimer' | 'filtrer' | 'garder'
}

/** What becomes of a mailbox's Tricobot labels, the nested ones before their parent.
 *  Labels outside « Tricobot » are not in the plan. Pure. */
export function planifierRetrait(libelles: readonly LibelleGmail[], achatsSuivis: boolean): RetraitLibelle[] {
  return libelles
    .filter((l) => l.nom === LIBELLE_RACINE || l.nom.startsWith(`${LIBELLE_RACINE}/`))
    .map((l): RetraitLibelle => ({
      id: l.id, nom: l.nom,
      op: achatsSuivis && l.nom === LIBELLE_ACHAT ? 'filtrer' : estLibelleDeTri(l.nom) ? 'supprimer' : 'garder',
    }))
    .sort((a, b) => b.nom.split('/').length - a.nom.split('/').length || a.nom.localeCompare(b.nom, 'fr'))
}
