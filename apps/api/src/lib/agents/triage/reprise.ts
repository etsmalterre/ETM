// Agent « Triage » — the reprise: a pilot has a Triage sort the mails its
// mailbox received BEFORE it started (Vincent 2026-12-11, isabelle@'s three
// months: « fais-le »). Live, a Triage reads from `startedAt` only (agent.ts
// `sonderBoite`); the reprise reads the N days before it, up to that instant.
//
// Each mail is sorted as in « actif »: its Gmail labels are set, a real run is
// stored, correctable like any other. Three differences:
//   - the run's source is « reprise »: it stays OUT of the score (store.ts
//     `horsScore`) — nobody looked at those mails, so silence proves nothing;
//     it counts in Charge opérationnelle (that is what it is for);
//   - nothing is ever handed to an agent behind (an old BL must not reach the
//     BL agent today), whatever the mailbox;
//   - runs are stored by batch (one write per BATCH mails).
//
// No hole, no double with the live poll: the reprise reads up to `startedAt`
// (+ one minute), the poll from it; a mail that already has a run is skipped
// (`aTrier`, failed ones retried 3 times at most), checked again when a batch
// is stored (store.ts `ajouterRunsSansDoublon`, inside the write queue). It
// never takes the agent's lock (verrous.ts): the minute's poll keeps running
// through the two hours of a reprise. So the reprise can be launched again
// after a stop (API restart, Mistral down): it resumes where it was.
//
// ⚠️ It runs INSIDE the API, never as a script: data/agents/ is written by one
// process only (json-store.ts `exclusive` and the locks are in-process), and
// the live poll writes the same runs file every minute.

import { listerTousMessages } from '../../gmail-reader.js'
import { ajouterRunsSansDoublon, lireRuns, nouvelIdRun, type AgentRun, type AgentState, type AgentVersion, type Auteur } from '../store.js'
import { aTrier, trierMessage } from './agent.js'
import type { BoiteTriage } from './constantes.js'

/** The furthest back a reprise goes (Vincent 2026-12-11: three months). */
export const REPRISE_JOURS_MAX = 90
/** Mails sorted, then stored in one write. */
const BATCH = 10
/** The reprise ends where the live poll starts, plus this overlap (a mail on
 *  the boundary second is sorted once: the skip of `aTrier` decides). */
const CHEVAUCHEMENT_MS = 60_000

export interface EtatReprise {
  debut: string
  fin: string | null
  lancePar: Auteur | null
  jours: number
  /** The period read: mails received from `du` to `au` (ISO). */
  du: string
  au: string
  /** Mails of the period, those already sorted before (skipped), sorted now, failed. */
  total: number
  deja: number
  tries: number
  erreurs: number
  coutUsd: number
  /** Why it stopped (Gmail listing failed…), null when it ran to the end. */
  erreur: string | null
}

const etats = new Map<string, EtatReprise>()

/** The last reprise of an agent (running or done), null without one since the API started. */
export const etatReprise = (slug: string): EtatReprise | null => etats.get(slug) ?? null
export const repriseEnCours = (slug: string): boolean => { const e = etats.get(slug); return !!e && !e.fin }

export class RepriseRefusee extends Error {}

/** The period a reprise reads: `jours` back from now, up to the agent's start
 *  (+ overlap). Throws RepriseRefusee when the agent is not « actif » (its
 *  start would not exist, and an « essai » sets no label) or `jours` is out of
 *  range. Pure (tests). */
export function periodeReprise(state: Pick<AgentState, 'mode' | 'startedAt'>, jours: number, maintenant: number = Date.now()): { du: number; au: number } {
  if (state.mode !== 'actif' || !state.startedAt) throw new RepriseRefusee('La reprise se lance sur un Triage en service (actif).')
  if (!Number.isInteger(jours) || jours < 1 || jours > REPRISE_JOURS_MAX) throw new RepriseRefusee(`La reprise remonte de 1 à ${REPRISE_JOURS_MAX} jours.`)
  const au = Date.parse(state.startedAt) + CHEVAUCHEMENT_MS
  const du = maintenant - jours * 86_400_000
  if (du >= au) throw new RepriseRefusee('Rien à reprendre : le Triage était déjà en service sur toute la période.')
  return { du, au }
}

/** Start a reprise in the background and return its state at once. Throws
 *  RepriseRefusee (bad period, not actif, one already running). */
export function lancerReprise(t: BoiteTriage, state: AgentState, version: AgentVersion, jours: number, par: Auteur | null): EtatReprise {
  if (repriseEnCours(t.slug)) throw new RepriseRefusee('Une reprise est déjà en cours.')
  const p = periodeReprise(state, jours)
  const e: EtatReprise = {
    debut: new Date().toISOString(), fin: null, lancePar: par, jours,
    du: new Date(p.du).toISOString(), au: new Date(p.au).toISOString(),
    total: 0, deja: 0, tries: 0, erreurs: 0, coutUsd: 0, erreur: null,
  }
  etats.set(t.slug, e)
  console.log(`[agents] ${t.slug}: reprise of ${jours} days started (${e.du} → ${e.au})`)
  reprendre(t, version, e, par)
    .catch((err) => {
      e.erreur = err instanceof Error ? err.message : String(err)
      console.error(`[agents] ${t.slug}: reprise stopped:`, e.erreur)
    })
    .finally(() => {
      e.fin = new Date().toISOString()
      console.log(`[agents] ${t.slug}: reprise ended — ${e.tries} sorted, ${e.deja} already, ${e.erreurs} errors, ${e.coutUsd.toFixed(4)} $`)
    })
  return e
}

/** The reprise itself, oldest mail first. Exported for the tests. */
export async function reprendre(t: BoiteTriage, version: AgentVersion, e: EtatReprise, par: Auteur | null): Promise<void> {
  // Never a hand-off from a reprise, whatever the mailbox (header comment).
  const sansTransmission: BoiteTriage = { ...t, transmet: false }
  const du = Math.floor(Date.parse(e.du) / 1000)
  const au = Math.ceil(Date.parse(e.au) / 1000)
  const q = `after:${du} before:${au} -in:sent -in:drafts -in:chats -in:spam -in:trash`
  const liste = (await listerTousMessages(t.boite, q, 20_000)).reverse()
  e.total = liste.length
  e.deja = liste.length - aTrier(liste, await lireRuns(t.slug)).length
  for (let i = 0; i < liste.length; i += BATCH) {
    // Read again per batch: the poll or a correction may have stored since.
    const lot = aTrier(liste.slice(i, i + BATCH), await lireRuns(t.slug))
    const runs: AgentRun[] = []
    for (const x of lot) {
      try {
        runs.push(await trierMessage(x.id, x.threadId, { mode: 'actif', version, source: 'reprise', lancePar: par, triage: sansTransmission, differe: true }))
      } catch (err) {
        const erreur = err instanceof Error ? err.message : String(err)
        console.error(`[agents] ${t.slug}: reprise ${x.id} failed:`, erreur)
        runs.push({
          id: nouvelIdRun(), slug: t.slug, createdAt: new Date().toISOString(), source: 'reprise', mode: 'actif', lancePar: par,
          message: { id: x.id, threadId: x.threadId, de: '', sujet: '', date: '' }, fichiers: [], version: version.version, model: version.model,
          statut: 'erreur', erreur, resultat: {}, resume: `Tri impossible : ${erreur.slice(0, 200)}`, coutUsd: 0, dureeMs: 0,
        })
      }
    }
    // A run is paid whether it is stored or dropped as a double.
    for (const r of runs) e.coutUsd += r.coutUsd || 0
    const gardes = await ajouterRunsSansDoublon(t.slug, runs)
    for (const r of gardes) { if (r.statut === 'erreur') e.erreurs++; else e.tries++ }
    e.deja += runs.length - gardes.length
  }
}
