// Tricobot's points on the carriers' invoices (claude_doc/agents_autonomie.md,
// skill « Facturation » (key verification) of the agent « Transport »). One point per
// invoice he checked (Vincent 2026-12-11: the unit is what he would do alone,
// validate an invoice), written on the invoice itself (migration
// 0124_expe_facture_point): its carrier comes with it, for the day another
// carrier is read.
//
//   saisie  he would have validated it alone: judged at the validation
//           (nothing changed = validée, anything changed = corrigée), or done
//           alone in autonomie (« autonome », non revu, until a person changes
//           it: corrigée);
//   aide    he asked, with his doubts: resolved by « Ai-je bien fait de te
//           demander ? » (the discernement).

import type { Sql } from 'postgres'
import { mpsPg } from '../../mps-pg.js'
import type { PointMesure } from '../competences.js'
import type { AgentRun } from '../store.js'

export interface PointFacture {
  agent_run: string
  decision: 'saisie' | 'aide'
  mode: 'supervise' | 'autonome' | null
  propose_le: string
  valide_le: string | null
  corrige: boolean
  doute_justifie: boolean | null
}

/** An invoice's point as the measures read it. Pure. */
export function pointDeFacture(f: PointFacture): PointMesure {
  const autonome = f.mode === 'autonome'
  if (f.decision === 'aide') {
    return f.valide_le
      ? { decision: 'aide', statut: 'resolue', douteJustifie: f.doute_justifie, le: f.propose_le }
      : { decision: 'aide', statut: 'a_revoir', le: f.propose_le }
  }
  if (autonome) return { decision: 'saisie', statut: f.corrige ? 'corrigee' : 'autonome', le: f.propose_le, autonome: true }
  return { decision: 'saisie', statut: !f.valide_le ? 'a_revoir' : f.corrige ? 'corrigee' : 'validee', le: f.propose_le }
}

/** Every point of a version of the skill (null = every version): the version
 *  is the one of the run that read the invoice. */
export async function pointsFactures(runs: readonly AgentRun[], version: number | null, sql: Sql = mpsPg()): Promise<PointMesure[]> {
  const versionDe = new Map(runs.map((r) => [r.id, r.version]))
  const rows = await sql<PointFacture[]>`
    SELECT agent_run, tricobot_decision AS decision, tricobot_mode AS mode,
           tricobot_propose_le::text AS propose_le, tricobot_valide_le::text AS valide_le,
           tricobot_corrige AS corrige, tricobot_doute_justifie AS doute_justifie
      FROM transporteur_facture
     WHERE tricobot_decision IS NOT NULL AND tricobot_propose_le IS NOT NULL AND supprime_le IS NULL
     ORDER BY tricobot_propose_le`
  return rows.filter((f) => version === null || versionDe.get(f.agent_run) === version).map(pointDeFacture)
}
