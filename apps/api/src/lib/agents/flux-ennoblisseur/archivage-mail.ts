// The mail of a BL leaves the inbox by itself once everything Tricobot found
// in it is settled (Vincent 2026-12-15): « la boucle est bouclée dans Gmail ».
//
//   supervisé  the moment a person validates the réception in ETM (or corrects
//              it, refuses it, settles an aide): never a « Compris » clicked in
//              Gmail, which would archive a mail whose réception still waits;
//   autonome   as soon as Tricobot received the BL alone.
//
// ⚠️ « An archived mail is a handled one » (company rule, the Superviseur and
// Charge opérationnelle read it): so the rule below is strict, and a doubt
// leaves the mail in the inbox, where a person archives it as before.
//   - the mailbox's Triage sorted this mail as a BL and NOTHING else (a
//     question in the same mail, an invoice attached: a person reads it);
//   - no other agent handled it;
//   - every BL of the mail has its point, and none waits for a person;
//   - Tricobot did not archive it already (a mail put back in the inbox by a
//     person stays there).
// Only THIS message leaves: a reply of the dyer in the same conversation keeps
// the conversation in the inbox. Production only: a dev API never moves real
// mail (it logs what it would have done).
//
// Never throws: the réception a person just validated must not fail on Gmail.

import { mpsPg } from '../../mps-pg.js'
import { archiverMessage } from '../../gmail-reader.js'
import { marquerTraiteParTricobot } from '../../charge-ops/mails.js'
import { lireRuns, modifierRun, type AgentRun } from '../store.js'
import { triageDeBoite } from '../triage/constantes.js'

/** `saisie_agent.competence` and the Triage category of a delivery note. */
const BL = 'bl'
const CATEGORIE_BL = 'bl_ennoblisseur'

export interface PointDuMail {
  runId: string
  statut: string
}

export interface EtatMail {
  /** The BL agent's runs on this message. */
  runs: readonly AgentRun[]
  /** Their points (`saisie_agent`, competence « bl »). */
  points: readonly PointDuMail[]
  /** What the mailbox's Triage says this mail is; null when it did not sort it. */
  categories: readonly string[] | null
  /** Another agent handled this mail too (an invoice in the same mail). */
  autreAgent: boolean
}

export interface Verdict {
  archiver: boolean
  /** Why not (for the log), '' when it goes. */
  raison: string
  /** Every BL of the mail was received by Tricobot alone: nobody touched it. */
  seul: boolean
}

const non = (raison: string): Verdict => ({ archiver: false, raison, seul: false })

/** A run that archived its mail says so in its `resultat`. */
export const mailArchive = (r: AgentRun): { le: string } | null => ((r.resultat ?? {}) as { mailArchive?: { le: string } | null }).mailArchive ?? null

/** Whether the mail of these BL runs is settled and may leave the inbox. Pure. */
export function mailRegle(e: EtatMail): Verdict {
  if (e.runs.some((r) => mailArchive(r))) return non('déjà archivé par Tricobot')
  const repris = new Set(e.runs.map((r) => r.retraiteDe).filter(Boolean))
  const runs = e.runs.filter((r) => r.mode === 'actif' && r.source !== 'essai_manuel' && (r.competence ?? BL) === BL && !repris.has(r.id))
  if (runs.length === 0) return non('aucune exécution en service sur ce mail')
  if (e.categories === null) return non('le Triage n’a pas trié ce mail')
  if (e.categories.length !== 1 || e.categories[0] !== CATEGORIE_BL) return non(`le mail n’est pas qu’un BL (${e.categories.join(', ') || 'sans catégorie'})`)
  if (e.autreAgent) return non('un autre agent a traité ce mail')
  const parRun = new Map(e.points.map((p) => [p.runId, p]))
  let regles = 0
  for (const r of runs) {
    const p = parRun.get(r.id)
    if (p) {
      if (p.statut === 'a_revoir') return non('un BL attend une personne')
      regles++
    } else if (r.statut !== 'ignore' && r.statut !== 'deja_importe' && r.statut !== 'verifie') {
      // Written or blocked without its point, an error: nothing says it is settled.
      return non(`une exécution « ${r.statut} » sans point`)
    }
  }
  if (regles === 0) return non('aucun BL traité dans ce mail')
  const seul = runs.every((r) => {
    const p = parRun.get(r.id)
    return !p || p.statut === 'autonome'
  })
  return { archiver: true, raison: '', seul }
}

const enProduction = () => process.env.NODE_ENV === 'production'

/** What `mailRegle` reads of one mail of the BL agent's mailbox; null when the agent has no run on it. */
export async function etatDuMail(messageId: string): Promise<EtatMail | null> {
  // Imported here: bl-ennoblisseur.ts imports this folder (a cycle at module load otherwise).
  const { BL_ENNOBLISSEUR_SLUG, BL_ENNOBLISSEUR_BOITE } = await import('../bl-ennoblisseur.js')
  const duMail = (r: AgentRun) => r.message?.id === messageId
  const runs = (await lireRuns(BL_ENNOBLISSEUR_SLUG)).filter(duMail)
  if (runs.length === 0) return null
  const triage = triageDeBoite(BL_ENNOBLISSEUR_BOITE)
  const tris = triage ? (await lireRuns(triage.slug)).filter((r) => duMail(r) && r.statut === 'trie') : []
  const dernier = tris.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)
  const categories = dernier ? ((dernier.resultat as { categories?: string[] }).categories ?? []) : null
  let autreAgent = false
  for (const slug of triage?.cibles ?? []) {
    if (slug !== BL_ENNOBLISSEUR_SLUG && (await lireRuns(slug)).some(duMail)) autreAgent = true
  }
  const sql = mpsPg()
  const points = await sql<PointDuMail[]>`
    SELECT run_id AS "runId", statut FROM saisie_agent WHERE message_id = ${messageId} AND competence = ${BL}`
  return { runs, points, categories, autreAgent }
}

/** Archive the mail of a BL when it is settled (`mailRegle`). Called after
 *  every gesture that judges a BL point, and by the Triage once it stored the
 *  run of a mail it handed over. Returns whether the mail left the inbox. */
export async function archiverMailRegle(messageId: string | null | undefined): Promise<boolean> {
  if (!messageId) return false
  try {
    const etat = await etatDuMail(messageId)
    if (!etat) return false
    const v = mailRegle(etat)
    if (!v.archiver) return false
    const { BL_ENNOBLISSEUR_SLUG, BL_ENNOBLISSEUR_BOITE, etiqueterVerifie } = await import('../bl-ennoblisseur.js')
    if (!enProduction()) {
      console.log(`[agents] ${BL_ENNOBLISSEUR_SLUG}: dev, le mail ${messageId} serait archivé${v.seul ? ' (traité seul)' : ''}`)
      return false
    }
    await archiverMessage(BL_ENNOBLISSEUR_BOITE, messageId)
    const le = new Date().toISOString()
    for (const r of etat.runs) await modifierRun(BL_ENNOBLISSEUR_SLUG, r.id, (x) => { x.resultat = { ...x.resultat, mailArchive: { le } } })
    // Settled: the mail no longer wears « BL à vérifier » (best effort, like every label).
    await etiqueterVerifie(messageId)
    // Charge opérationnelle's « Tricobot seul » exists only through this call (charge-ops/mails.ts).
    if (v.seul) await marquerTraiteParTricobot(BL_ENNOBLISSEUR_BOITE, messageId)
    return true
  } catch (err) {
    console.error(`[agents] bl: archive of ${messageId} failed, the mail stays in the inbox:`, err instanceof Error ? err.message : err)
    return false
  }
}
