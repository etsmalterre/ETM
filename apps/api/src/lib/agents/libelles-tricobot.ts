// Moving the agents' Gmail labels from « ETM/… » to « Tricobot/… » (Vincent
// 2026-12-13). The planning half of scripts/renommer-libelles-tricobot.ts:
// pure (names in, actions out), so it is tested without Gmail.
//
// A label is RENAMED (labels.patch: same id, every mail keeps it) unless its
// new name already exists (the new API created it before the script ran):
// then it is MERGED (its mails get the existing label, the old one is deleted).
// Nothing outside « ETM » / « ETM/… » is ever touched.

import { ANCIENNE_RACINE, LIBELLE_RACINE, libelleActuel } from './triage/categories.js'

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

// ── Which labels a person sees (Vincent 2026-12-21) ──────
// A « Tricobot/<category> » on every mail said nothing any more: a person sees only
// the labels of the mails an agent ACTED on. The others are HIDDEN, never removed:
// they stay on the mails, searchable, and the console shows the sorting. A new agent
// that acts on mails makes its label visible here.

const VISIBLES: ReadonlySet<string> = new Set([LIBELLE_RACINE, `${LIBELLE_RACINE}/BL traité`, `${LIBELLE_RACINE}/BL à vérifier`])
const LIBELLE_ACHAT = `${LIBELLE_RACINE}/Achat`

/** Whether Gmail shows this label (inbox list and left column). « Achat » only in a
 *  mailbox whose purchases an agent follows. Labels that are not Tricobot's: always. Pure. */
export function libelleVisible(nom: string, achatsSuivis: boolean): boolean {
  if (nom !== LIBELLE_RACINE && !nom.startsWith(`${LIBELLE_RACINE}/`)) return true
  return VISIBLES.has(nom) || (achatsSuivis && nom === LIBELLE_ACHAT)
}
