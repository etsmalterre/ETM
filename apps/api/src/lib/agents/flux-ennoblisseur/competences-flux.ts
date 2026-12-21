// The skills of « Flux Ennoblisseur » (ex-BL Ennoblisseur, slug kept) and how
// each one's measures are read (claude_doc/agents_autonomie.md §7).
//
//   bl   the delivery notes — measures re-read from the runs: « à vérifier » =
//        an aide, judged by the pilot's score on the run (was asking right?);
//        « écrit » = a saisie judged at the réception. Its prompt is the agent's.
//
// « Délais » and « Contrôles » (a dyer's reply to our Point, read in observation
// only) were removed on 2026-11-27: the dyers type their délais and their
// measures themselves in the espace partenaire. Their stored runs and points
// (`competence` 'delais' / 'controles') are ignored everywhere, never an error
// (`runsDesCompetences`).

import type { ModeCompetence, PointMesure } from '../competences.js'
import { noteBinaire, type AgentRun, type Evaluation } from '../store.js'
import { saisiesDeCompetence, pointDe } from './saisies.js'
import type { BilanObservation } from './observation.js'

export interface CompetenceDef {
  cle: string
  nom: string
  description: string
  /** The modes a pilot may choose, in order. */
  modes: readonly ModeCompetence[]
  /** The mode before a pilot sets one. */
  defaut: ModeCompetence
  /** Every point of a version of the skill (null = every version), as the measures read them. */
  points(runs: readonly AgentRun[], slug: string, version: number | null): Promise<PointMesure[]>
  /** The points one run brings, read on the run itself (the BL's): the runs list
   *  and the run dialog show them. Absent: nothing shown per run. */
  pointsDuRun?(run: AgentRun): PointMesure[]
  /** What the run is about, in a word (the runs list's « Référence »). */
  reference?(run: AgentRun): string | null
  /** The skill's bilan while in observation (the Score's Accord and its gaps). Absent: the
   *  BL's, compared with the rolls received. The runs are given as the caller may see them. */
  observation?(runs: readonly AgentRun[], version: number | null): BilanObservation
}

/** The « skill » of a mail that went to none (Vincent 2026-11-11): no PDF to read. It is
 *  the agent's, shown with its mails (mails.ts), never among the BL's runs. */
export const SANS_COMPETENCE = 'aucune'

/** A run belongs to the skill it names. A run naming none is the BL's (every BL run, and
 *  all of them before 2026-11-05), unless it read no file at all: then no skill had it. A
 *  PDF the BL looked at and set aside (« Pas un BL ») stays the BL's: that was its call. */
export const competenceDuRun = (r: Pick<AgentRun, 'competence' | 'statut' | 'fichiers'>, defaut = 'bl') =>
  r.competence ?? (r.statut === 'ignore' && r.fichiers.length === 0 ? SANS_COMPETENCE : defaut)

/** The runs of an agent with skills, without those of a skill it no longer has (`cles`: its
 *  skills today). A stored run of a removed skill is ignored, never an error. */
export const runsDesCompetences = <R extends Pick<AgentRun, 'competence' | 'statut' | 'fichiers'>>(runs: readonly R[], cles: readonly string[]): R[] =>
  runs.filter((r) => { const c = competenceDuRun(r, cles[0]); return c === SANS_COMPETENCE || cles.includes(c) })

/** BL: one point per document read. Written = a saisie, judged by the réception
 *  (silence = validée, a correction = corrigée): its score is the Fiabilité.
 *  « à vérifier » (or checked since) = an aide: the score a pilot gives that run
 *  in Agents IA answers « was it right to ask? », the Discernement (Vincent
 *  2026-11-11: réussite = the block was justified, échec = it could decide alone).
 *  Not scored yet = still waiting for a person, whether or not the run was marked
 *  « vérifié » (handling the BL by hand is not judging the request). A BL Tricobot
 *  received alone (autonomie) is an autonomous point: « non revu » until a person
 *  corrects a roll of it. In
 *  observation (essai) the same points, judged by the rolls received
 *  (bl-observation.ts). Errors, ignored mails, PDF tests are no decision. */
export function pointsBl(runs: readonly AgentRun[]): PointMesure[] {
  const out: PointMesure[] = []
  for (const r of runs) {
    // Observation (essai, 2026-11-05): a BL read and not pre-filled, judged against the réception (bl-observation.ts).
    if (competenceDuRun(r) === 'bl' && r.mode === 'essai' && r.source !== 'essai_manuel' && (r.statut === 'simule' || r.statut === 'a_verifier')) {
      const aide = r.statut === 'a_verifier'
      out.push({
        decision: aide ? 'aide' : 'saisie',
        statut: r.observation?.statut ?? 'observation',
        douteJustifie: r.observation?.douteJustifie ?? null,
        le: r.createdAt,
        proposition: null,
        observation: true,
      })
      continue
    }
    if (competenceDuRun(r) !== 'bl' || r.mode !== 'actif' || r.source === 'essai_manuel') continue
    const aide = r.statut === 'a_verifier' || (r.statut === 'verifie' && r.verification?.statutAvant === 'a_verifier')
    const note = r.evaluation ? noteBinaire(r.evaluation.note) : null
    if (aide) {
      out.push({ decision: 'aide', statut: note ? 'resolue' : 'a_revoir', douteJustifie: note ? note === 'reussite' : null, le: r.createdAt, proposition: null })
      continue
    }
    if (r.statut !== 'ecrit') continue
    // Received alone by Tricobot (autonomie, `ecriture.seul`): nobody has to look, so an
    // unscored one is « non revu », never waiting; a roll corrected later scores it (échec).
    const seul = !!(r.resultat as { ecriture?: { seul?: unknown } | null } | null)?.ecriture?.seul
    out.push({
      decision: 'saisie',
      statut: note === 'reussite' ? 'validee' : note === 'echec' ? 'corrigee' : seul ? 'autonome' : 'a_revoir',
      le: r.createdAt,
      ...(seul ? { autonome: true } : {}),
    })
  }
  return out
}

/** A stored BL point under the score a pilot set on its run in Agents IA, when there is
 *  one (`avant` present: only that route writes it): the pilot has the last word, so the
 *  Score and the runs list always say the same thing (Vincent 2026-12-21: 91 % with
 *  nothing but +1 in the list). Read, never written on the point: `saisie_agent.statut`
 *  also drives the réception (a roll corrected later, the order's card) and the mail's
 *  archiving. A later correction in ETM replaces the run's score, and counts again. Pure. */
export function pointSelonPilote(p: PointMesure, e: Evaluation | null | undefined): PointMesure {
  if (!e || e.avant === undefined) return p
  const juste = noteBinaire(e.note) === 'reussite'
  if (p.decision === 'aide') return { ...p, statut: 'resolue', douteJustifie: juste }
  return { ...p, statut: juste ? 'validee' : 'corrigee' }
}

/** What a BL run is about, in a word, for the « Référence » column of the runs
 *  list (Vincent 2026-11-11): its lot once resolved, else the bordereau as
 *  printed, else nothing (an error, a PDF that was no BL). Pure. */
export function referenceBl(r: Pick<AgentRun, 'resultat'>): string | null {
  const res = r.resultat as { resolution?: { lot?: string } | null; extraction?: { numero_bordereau?: string } | null }
  const lot = res.resolution?.lot?.trim()
  if (lot) return `Lot ${lot}`
  const bl = res.extraction?.numero_bordereau?.trim()
  return bl ? `BL ${bl}` : null
}

export const COMPETENCES_FLUX: readonly CompetenceDef[] = [
  {
    cle: 'bl',
    nom: 'BL',
    description: 'Lit les bordereaux de livraison et propose la réception des rouleaux. En supervisé, chaque BL attend sa validation dans Sous-traitants › Ennoblissement : valider, c’est réceptionner. En autonome, un BL tiré au sort et sans aucun contrôle levé est réceptionné seul.',
    // Autonomy since v5 (2026-11-27), step by step (Vincent, 2026-11-11): a BL
    // drawn « alone » is received by Tricobot only when it raised not a single
    // check (reception-bl.ts `seulPossible`).
    modes: ['off', 'essai', 'supervise', 'autonomie'],
    defaut: 'supervise',
    pointsDuRun: (r) => pointsBl([r]),
    reference: referenceBl,
    // Since 2026-11-11 a BL leaves a point in saisie_agent (reception-bl.ts);
    // the runs before it are still read from the history.
    points: async (runs, slug, v) => {
      const saisies = await saisiesDeCompetence(slug, 'bl', v ?? undefined)
      const avecPoint = new Set(saisies.map((s) => s.runId))
      const anciens = runs.filter((r) => !avecPoint.has(r.id) && (v === null || r.version === v))
      const notes = new Map(runs.map((r) => [r.id, r.evaluation]))
      return [...pointsBl(anciens), ...saisies.map((x) => pointSelonPilote(pointDe(x), notes.get(x.runId)))]
    },
  },
]
