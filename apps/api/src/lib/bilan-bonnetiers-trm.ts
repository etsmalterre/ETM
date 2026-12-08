// TRM Production › Bilan bonnetiers: the pure rules (2026-12-08). No I/O here;
// the reads are in lib/bilan-bonnetiers-trm-charge.ts, the routes in
// routes/bilan-bonnetiers-trm.ts, the screen in TRM apps/web
// pages/ProductionBilanBonnetiers.tsx. Dossier: TRM claude_doc/bilan-bonnetiers.md.
//
// Vincent (2026-12-08): measures, not reproaches. He compares the bonnetiers
// with each other to set objectives, then prints each one's figures for the
// individual interview, as percentages against the objective.
//
// ── Who ──
// The bonnetiers of the atelier: `bonnetier.regleur = 0`, minus the ones he
// took out (`trm_bilan_exclu`: Olivier, the magasinier). Their actions only;
// an action of a régleur or of Olivier counts for nobody.
//
// ── The work: « part prise » ──
// The schedules are staggered (5-12, 9-16, 13-20 measured on prod), never two
// fixed partners, so a share is judged at the moment of each action: an action
// done while n followed bonnetiers were clocked in (pauses excluded) was owed
// 1/n by each of them. A bonnetier's part = what he did / what he owed × 100;
// 100 = he took his share. An action by someone not clocked in owes him alone
// (6 such actions in two months on prod: a forgotten clock-in, not a reason to
// spread his work on the others).
// The tasks: fins de pièce (`Fin du tricotage`), nettoyages, défauts noted at
// the machine (`defaut_qualite.Type_Spotteur = 1`, the spotter is the
// bonnetier) and pieces visited or weighed (`Visitage / Pesage tombé métier`).
// The overall part weighs each task by the minutes it takes (POIDS_MIN): the
// share of the workload's TIME a bonnetier took, so a visit counts more than a
// défaut. Fin de pièce 5 and nettoyage 3 are the TRS forfaits (lib/trs-trm.ts);
// visit 5 and défaut 1 are estimates.
//
// ── The pointeuse ──
// Days come from analyserJours() (lib/rapports-pointage-envoi.ts), the rules of
// the daily pointage email: the same arrival, departure and pause minutes, so
// this screen and the email never judge a day differently.
//   - Pause (Vincent 2026-12-08): they all sit around 19-21 min, so the measure
//     is the minute, not a ± 5 window that every day passes. A day counts when
//     its pause is 20 min or less. ONLY the Pause button counts (début and fin
//     de pause): the gap between two lines of a day is a sortie (an arranged
//     absence: 2 h 15 on 12/11 for Daunovan), or a slip Laetitia corrects, never
//     a pause — the email's rule counts it as one, the bilan does not. A day
//     with no Pause pressed is out of the average, counted apart. No 15-25 min
//     window: a 28 min pause is the drift to see, an 8 min one a real pause;
//     45 min is only a guard against a forgotten end of pause (never seen).
//   - Punctuality, on days with a planning row only: late = arrival more than
//     5 min after it, early departure = more than 5 min before its end (the
//     email's thresholds, imported: one rule, Vincent 2026-12-08). A day whose
//     arrival is more than 60 min off the planning is not judged: on prod those were swapped shifts the planning
//     never got (70-111 min « late » on average), not lateness.
//
// ── Pieces left to the next team (Vincent 2026-12-08) ──
// Every poste counts, not only the atelier's last departure: when he clocks
// out, the pieces finished during his poste and still not visited are left
// to the next team. The last 30 min are not his to visit (a piece that just
// came off is visited by whoever is there next), so they do not count.
// A poste leaves ~3 pieces as a matter of course (median, S2 2026, of ~14
// finished): what annoys the next team is the loaded poste, so the indicator
// is the share of his postes that left 5 pieces or more (SEUIL_POSTE_CHARGE),
// lower is better, no objective. Two who leave together have the same poste:
// it counts for both, so it is a team view, kept out of the individual bilan
// and its PDF (Vincent 2026-12-08).

import { DEBORD_MAX_MIN, DEPART_AVANCE_MAX_MIN, TOLERANCE_MIN } from './rapport-pointage.js'

export const TACHES = ['fins', 'nettoyages', 'defauts', 'visitages'] as const
export type Tache = (typeof TACHES)[number]

export const LIBELLES_TACHE: Record<Tache, string> = {
  fins: 'Fins de pièce',
  nettoyages: 'Nettoyages',
  defauts: 'Défauts notés',
  visitages: 'Pièces visitées',
}

/** Minutes a task takes, to weigh the overall part. */
export const POIDS_MIN: Record<Tache, number> = { fins: 5, nettoyages: 3, defauts: 1, visitages: 5 }

export const PAUSE_CIBLE_MIN = 20
/** A Pause-button pause beyond this is a forgotten end of pause (guard; none on prod). */
export const PAUSE_ABERRANTE_MIN = 45
// The daily email's own constants: the two never judge a day differently.
export const RETARD_TOLERANCE_MIN = TOLERANCE_MIN
export const DEPART_TOLERANCE_MIN = DEPART_AVANCE_MAX_MIN
export const AVANCE_MIN = DEBORD_MAX_MIN
/** An arrival this far from the planning row is a planning that was not updated. */
export const HORS_PLANNING_MIN = 60
/** A piece finished this close to his departure is not his to have visited. */
export const MARGE_FIN_POSTE_MS = 30 * 60_000
/** A poste that leaves this many pieces or more is a loaded one. */
export const SEUIL_POSTE_CHARGE = 5

/** The figures an objective is set on, all percentages. */
export const INDICATEURS = [
  'travail',
  'fins',
  'nettoyages',
  'defauts',
  'visitages',
  'pauses',
  'ponctualite',
  'pieces_laissees',
] as const
export type Indicateur = (typeof INDICATEURS)[number]

export const LIBELLES_INDICATEUR: Record<Indicateur, string> = {
  travail: 'Part du travail',
  fins: 'Fins de pièce',
  nettoyages: 'Nettoyages',
  defauts: 'Défauts notés',
  visitages: 'Pièces visitées',
  pauses: 'Pauses de 20 min',
  ponctualite: 'Jours à l’heure',
  pieces_laissees: 'Postes à 5 pièces laissées ou plus',
}

export type Indicateurs = Record<Indicateur, number | null>

const MIN = 60_000

// ── Inputs ───────────────────────────────────────────────

export interface Plage {
  debut: number
  fin: number
}

/** One clocked day of a followed bonnetier (a LigneRapport, reduced). */
export interface JourPointe {
  idBonnetier: number
  /** YYYYMMDD. */
  jour: string
  /** First clock-in / last clock-out, epoch ms; fin null while the day is open. */
  debut: number | null
  fin: number | null
  /** Clocked pauses and the gaps between two lines (cut out of the presence). */
  pauses: Plage[]
  /** The Pause button alone, in minutes: what the pause figures read. */
  pauseMin: number
  /** The planning row of the day. */
  prevu: Plage | null
}

export interface Action {
  tache: Tache
  idBonnetier: number
  ms: number
}

export interface Piece {
  finMs: number
  /** First roll weighed or visited from it; null = not yet. */
  visiteMs: number | null
}

export interface Personne {
  id: number
  prenom: string
  nom: string
}

// ── Output ───────────────────────────────────────────────

export interface PartTache {
  fait: number
  /** What he owed, to one decimal. */
  du: number
  /** fait / du × 100, null when nothing was owed. */
  part: number | null
}

export interface BilanBonnetier extends Personne {
  jours: number
  /** Minutes clocked in, pauses excluded. */
  presenceMin: number
  taches: Record<Tache, PartTache>
  /** All tasks weighed by POIDS_MIN, in minutes. */
  travail: { faitMin: number; duMin: number; part: number | null }
  pauses: {
    /** Closed days with a Pause-button pause (more than 0, at most PAUSE_ABERRANTE_MIN). */
    jours: number
    /** Of those, the days over 20 min. */
    auDela: number
    /** Their average, to one decimal; null without one. */
    moyenneMin: number | null
    /** Σ (pause − 20) on those days, signed (Vincent 2026-12-08): a short
     *  pause offsets a long one, where « beyond 20 » only ever added up. */
    soldeMin: number
    /** Closed days with no Pause pressed and no sortie: out of the figures, counted. */
    sansPause: number
    /** Those days by length: under 18, 18-20, 21-22, over 22 min (whole minutes). */
    tranches: [number, number, number, number]
  }
  ponctualite: {
    /** Days with a planning row, closed, arrival within HORS_PLANNING_MIN. */
    joursJuges: number
    aLHeure: number
    retards: number
    retardMin: number
    avances: number
    departsAnticipes: number
    /** Days with a planning row whose arrival is more than an hour off. */
    horsPlanning: number
  }
  piecesLaissees: {
    /** His postes judged (closed). */
    postes: number
    /** Postes that left SEUIL_POSTE_CHARGE pieces or more. */
    charges: number
    /** The pieces his postes left, in all. */
    pieces: number
  }
  indicateurs: Indicateurs
}

export interface Bilan {
  bonnetiers: BilanBonnetier[]
  /** Actions of the period done by someone outside the bilan (régleurs, Olivier). */
  horsBilan: Record<Tache, number>
  /** All actions of the period by the followed bonnetiers. */
  total: Record<Tache, number>
}

// ── Rules ────────────────────────────────────────────────

const pct = (a: number, b: number): number | null => (b > 0 ? Math.round((a / b) * 1000) / 10 : null)
const un = (x: number) => Math.round(x * 10) / 10

/** The day's presence without its pauses. */
export function presence(j: JourPointe): Plage[] {
  if (j.debut === null || j.fin === null || j.fin <= j.debut) return []
  let cur: Plage[] = [{ debut: j.debut, fin: j.fin }]
  for (const p of j.pauses) {
    cur = cur.flatMap((x) =>
      p.fin <= x.debut || p.debut >= x.fin
        ? [x]
        : [
            { debut: x.debut, fin: p.debut },
            { debut: p.fin, fin: x.fin },
          ].filter((y) => y.fin > y.debut),
    )
  }
  return cur
}

/** The indicators of a bilan line, in %. */
export function indicateursDe(b: Omit<BilanBonnetier, 'indicateurs'>): Indicateurs {
  return {
    travail: b.travail.part,
    fins: b.taches.fins.part,
    nettoyages: b.taches.nettoyages.part,
    defauts: b.taches.defauts.part,
    visitages: b.taches.visitages.part,
    pauses: pct(b.pauses.jours - b.pauses.auDela, b.pauses.jours),
    ponctualite: pct(b.ponctualite.aLHeure, b.ponctualite.joursJuges),
    pieces_laissees: pct(b.piecesLaissees.charges, b.piecesLaissees.postes),
  }
}

const estPauseReelle = (min: number) => min > 0 && min <= PAUSE_ABERRANTE_MIN

/** The pause figures of closed days. */
export function bilanPauses(fermes: readonly JourPointe[]): BilanBonnetier['pauses'] {
  const reels = fermes.filter((j) => estPauseReelle(j.pauseMin))
  const total = reels.reduce((s, j) => s + j.pauseMin, 0)
  return {
    jours: reels.length,
    auDela: reels.filter((j) => j.pauseMin > PAUSE_CIBLE_MIN).length,
    moyenneMin: reels.length ? un(total / reels.length) : null,
    soldeMin: Math.round(total - PAUSE_CIBLE_MIN * reels.length),
    // A day with a sortie between two lines and no Pause pressed is an
    // arrangement (Vincent 2026-12-08): ignored, not « sans pause ».
    sansPause: fermes.filter((j) => j.pauseMin === 0 && j.pauses.length === 0).length,
    tranches: reels.reduce<[number, number, number, number]>((t, j) => {
      const m = Math.round(j.pauseMin)
      t[m < 18 ? 0 : m <= 20 ? 1 : m <= 22 ? 2 : 3]++
      return t
    }, [0, 0, 0, 0]),
  }
}

const vide = (): Record<Tache, number> => ({ fins: 0, nettoyages: 0, defauts: 0, visitages: 0 })

/**
 * The bilan of `personnes` over the days, actions and pieces given (already
 * cut to the period by the caller). `jours` may hold other salariés' days: only
 * the followed bonnetiers' count.
 */
export function calculerBilan(
  personnes: readonly Personne[],
  jours: readonly JourPointe[],
  actions: readonly Action[],
  pieces: readonly Piece[],
): Bilan {
  const suivis = new Set(personnes.map((p) => p.id))
  const sesJours = new Map<number, JourPointe[]>()
  for (const j of jours) if (suivis.has(j.idBonnetier)) sesJours.set(j.idBonnetier, [...(sesJours.get(j.idBonnetier) ?? []), j])
  const presences = new Map<number, Plage[]>()
  for (const [id, js] of sesJours) presences.set(id, js.flatMap(presence))
  const presentsA = (t: number) =>
    [...presences].filter(([, ps]) => ps.some((p) => t >= p.debut && t <= p.fin)).map(([id]) => id)

  // The work.
  const fait = new Map<number, Record<Tache, number>>()
  const du = new Map<number, Record<Tache, number>>()
  const horsBilan = vide()
  const total = vide()
  for (const a of actions) {
    if (!suivis.has(a.idBonnetier)) {
      horsBilan[a.tache]++
      continue
    }
    total[a.tache]++
    const f = fait.get(a.idBonnetier) ?? vide()
    f[a.tache]++
    fait.set(a.idBonnetier, f)
    const presents = presentsA(a.ms)
    const pool = presents.includes(a.idBonnetier) ? presents : [a.idBonnetier]
    for (const id of pool) {
      const d = du.get(id) ?? vide()
      d[a.tache] += 1 / pool.length
      du.set(id, d)
    }
  }

  // Pieces left: every poste, his pieces still unvisited when he clocks out.
  const spans = [...sesJours].flatMap(([id, js]) =>
    js.filter((j) => j.debut !== null && j.fin !== null && j.fin > j.debut).map((j) => ({ id, debut: j.debut!, fin: j.fin! })),
  )
  const laissees = new Map<number, { postes: number; charges: number; pieces: number }>()
  for (const s of spans) {
    const enAttente = pieces.filter(
      (p) => p.finMs >= s.debut && p.finMs <= s.fin - MARGE_FIN_POSTE_MS && (p.visiteMs === null || p.visiteMs > s.fin),
    ).length
    const l = laissees.get(s.id) ?? { postes: 0, charges: 0, pieces: 0 }
    l.postes++
    if (enAttente >= SEUIL_POSTE_CHARGE) l.charges++
    l.pieces += enAttente
    laissees.set(s.id, l)
  }


  const bonnetiers = personnes.map((p): BilanBonnetier => {
    const js = sesJours.get(p.id) ?? []
    const f = fait.get(p.id) ?? vide()
    const d = du.get(p.id) ?? vide()
    const taches = Object.fromEntries(
      TACHES.map((t) => [t, { fait: f[t], du: un(d[t]), part: pct(f[t], d[t]) }]),
    ) as Record<Tache, PartTache>
    const faitMin = TACHES.reduce((s, t) => s + f[t] * POIDS_MIN[t], 0)
    const duMin = TACHES.reduce((s, t) => s + d[t] * POIDS_MIN[t], 0)

    const fermes = js.filter((j) => j.debut !== null && j.fin !== null)
    const pauses = bilanPauses(fermes)

    const ponctualite = { joursJuges: 0, aLHeure: 0, retards: 0, retardMin: 0, avances: 0, departsAnticipes: 0, horsPlanning: 0 }
    for (const j of fermes) {
      if (!j.prevu) continue
      const ecart = (j.debut! - j.prevu.debut) / MIN
      if (Math.abs(ecart) > HORS_PLANNING_MIN) {
        ponctualite.horsPlanning++
        continue
      }
      ponctualite.joursJuges++
      const retard = ecart > RETARD_TOLERANCE_MIN
      const anticipe = j.fin! < j.prevu.fin - DEPART_TOLERANCE_MIN * MIN
      if (retard) {
        ponctualite.retards++
        ponctualite.retardMin += Math.round(ecart)
      }
      if (ecart < -AVANCE_MIN) ponctualite.avances++
      if (anticipe) ponctualite.departsAnticipes++
      if (!retard && !anticipe) ponctualite.aLHeure++
    }

    const l = laissees.get(p.id) ?? { postes: 0, charges: 0, pieces: 0 }
    const sans: Omit<BilanBonnetier, 'indicateurs'> = {
      ...p,
      jours: js.length,
      presenceMin: Math.round(js.flatMap(presence).reduce((s, x) => s + (x.fin - x.debut), 0) / MIN),
      taches,
      travail: { faitMin, duMin: Math.round(duMin), part: pct(faitMin, duMin) },
      pauses,
      ponctualite,
      piecesLaissees: l,
    }
    return { ...sans, indicateurs: indicateursDe(sans) }
  })

  return { bonnetiers, horsBilan, total }
}

// ── Objectives ───────────────────────────────────────────

/** The indicators that take an objective (Vincent 2026-12-08). A task share
 *  needs none: the shares balance out, the team's average is 100 % by
 *  construction, so its objective is always « his part », 100 %. Punctuality
 *  needs none either: being on time is the rule, 100 %, not a target to set
 *  (same day). The pauses and the pieces left keep one. */
export const AVEC_OBJECTIF = ['pauses'] as const satisfies readonly Indicateur[]
export const avecObjectif = (i: Indicateur) => (AVEC_OBJECTIF as readonly Indicateur[]).includes(i)

/** What a result is read against: its objective, or 100 % (his part, every day on time). */
export const cibleDe = (i: Indicateur, objectifs: Indicateurs): number | null =>
  avecObjectif(i) ? objectifs[i] : i === 'pieces_laissees' ? null : 100

/** The indicators read the other way: lower is better. */
export const plusBasMieux = (i: Indicateur) => i === 'pieces_laissees'
/** A team view, not his alone (two who leave together share a poste): out of
 *  the individual bilan and its PDF. */
export const horsBilanIndividuel = (i: Indicateur) => i === 'pieces_laissees'

export interface LigneObjectif {
  indicateur: Indicateur
  /** null = no objective from that day on. */
  valeur: number | null
  /** YYYY-MM-DD. */
  depuis: string
}

/** The objectives in force on `jour` (YYYY-MM-DD): for each indicator, its
 *  latest row dated on or before that day. Dated like the Prime's barèmes, so a
 *  past period prints with the objective it had. */
export function objectifsAu(lignes: readonly LigneObjectif[], jour: string): Indicateurs {
  const out = Object.fromEntries(INDICATEURS.map((i) => [i, null])) as Indicateurs
  const depuis = Object.fromEntries(INDICATEURS.map((i) => [i, ''])) as Record<Indicateur, string>
  for (const l of lignes) {
    // Rows saved before task shares lost their objective stay in the table, unread.
    if (!avecObjectif(l.indicateur)) continue
    if (l.depuis > jour || l.depuis < depuis[l.indicateur]) continue
    out[l.indicateur] = l.valeur
    depuis[l.indicateur] = l.depuis
  }
  return out
}

// ── Periods ──────────────────────────────────────────────

/** The calendar months a period touches, each cut to the period. YYYY-MM-DD in and out. */
export function moisDe(du: string, au: string): { mois: string; du: string; au: string }[] {
  const out: { mois: string; du: string; au: string }[] = []
  let y = +du.slice(0, 4)
  let m = +du.slice(5, 7)
  for (;;) {
    const mois = `${y}-${String(m).padStart(2, '0')}`
    if (mois > au.slice(0, 7)) break
    const dernier = new Date(Date.UTC(y, m, 0)).getUTCDate()
    const debut = `${mois}-01` < du ? du : `${mois}-01`
    const fin = `${mois}-${String(dernier).padStart(2, '0')}` > au ? au : `${mois}-${String(dernier).padStart(2, '0')}`
    out.push({ mois, du: debut, au: fin })
    if (++m > 12) {
      m = 1
      y++
    }
  }
  return out
}
