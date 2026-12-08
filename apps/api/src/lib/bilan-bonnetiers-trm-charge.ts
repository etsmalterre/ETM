// TRM Production › Bilan bonnetiers: the reads (rules in
// lib/bilan-bonnetiers-trm.ts). Native PostgreSQL for the mps tables, and the
// pointeuse through analyserJours(), the daily email's own reader, so a day is
// never judged two ways.
//
// Times: every mps timestamp is Paris wall-clock without a zone; it is read as
// text and turned into epoch ms by msHeureParis, like the pointeuse's, so the
// two line up whatever the server's TZ.
import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'
import { msHeureParis } from './pointage-etat.js'
import { tousLesSalaries } from './pointage.js'
import { analyserJours } from './rapports-pointage-envoi.js'
import { HORAIRES_FIXES } from './rapport-pointage.js'
import {
  INDICATEURS,
  calculerBilan,
  moisDe,
  objectifsAu,
  type Action,
  type Bilan,
  type Indicateur,
  type Indicateurs,
  type JourPointe,
  type LigneObjectif,
  type Personne,
  type BilanBonnetier,
} from './bilan-bonnetiers-trm.js'

// ── Day-hours staff, on punctuality only (Vincent 2026-12-08) ──
// Nicolas, Mickaël (régleurs) and Olivier work fixed day hours, not shifts:
// no pause of 20 min, no share of the bonnetiers' tasks. Only the « À
// l'heure » tab takes them, with the one rule of the morning report (more
// than 5 min late or early), judged against their schedule (HORAIRES_FIXES,
// the report's). A half day (gone before the lunch ends, or come after it
// starts) is an arrangement: not judged.

/** « YYYYMMDDHH24MISS » (Paris) → epoch ms. */
const ms = (s: string | null): number | null =>
  s ? msHeureParis(+s.slice(0, 4), +s.slice(4, 6), +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14)) : null

/** YYYY-MM-DD → its first ms (Paris), and the first ms of the next day. */
const debutJour = (j: string) => msHeureParis(+j.slice(0, 4), +j.slice(5, 7), +j.slice(8, 10))
const lendemain = (j: string) => {
  const t = new Date(Date.UTC(+j.slice(0, 4), +j.slice(5, 7) - 1, +j.slice(8, 10) + 1))
  return t.toISOString().slice(0, 10)
}

/** The days of a period, YYYYMMDD. */
function joursDe(du: string, au: string): string[] {
  const out: string[] = []
  for (let j = du; j <= au; j = lendemain(j)) out.push(j.replace(/-/g, ''))
  return out
}

export interface Donnees {
  personnes: Personne[]
  /** Day-hours staff with a fixed schedule, followed on punctuality only. */
  journee: (Personne & { horaire: string })[]
  jours: JourPointe[]
  actions: Action[]
}

/** The bonnetiers that can be followed: not régleurs, not archived, plus the
 *  archived ones who worked in the period. `exclus` = out of the bilan. */
/** Names from the bonnetier table (photos and names match the rest of the bilan). */
async function personnesMps(ids: number[]): Promise<Personne[]> {
  if (!ids.length) return []
  const rows = await mpsPg()<{ idbonnetier: string; prenom: string | null; nom: string | null }[]>`
    SELECT idbonnetier, prenom::text AS prenom, nom::text AS nom FROM bonnetier WHERE idbonnetier = ANY(${ids}::bigint[]) ORDER BY prenom`
  return rows.map((r) => ({ id: Number(r.idbonnetier), prenom: (r.prenom ?? '').trim(), nom: (r.nom ?? '').trim() }))
}

export async function bonnetiersCandidats(): Promise<(Personne & { archive: boolean; exclu: boolean })[]> {
  const sql = mpsPg()
  const rows = await sql<{ idbonnetier: string; prenom: string | null; nom: string | null; archive: string; exclu: boolean }[]>`
    SELECT b.idbonnetier, b.prenom::text AS prenom, b.nom::text AS nom, b.archive,
           (x.idbonnetier IS NOT NULL) AS exclu
    FROM bonnetier b LEFT JOIN trm_bilan_exclu x ON x.idbonnetier = b.idbonnetier
    WHERE COALESCE(b.regleur, 0) = 0
    ORDER BY b.prenom`
  return rows.map((r) => ({
    id: Number(r.idbonnetier),
    prenom: (r.prenom ?? '').trim(),
    nom: (r.nom ?? '').trim(),
    archive: Number(r.archive) !== 0,
    exclu: r.exclu,
  }))
}

export async function chargerDonnees(du: string, au: string): Promise<Donnees> {
  const sql = mpsPg()
  const debut = `${du} 00:00:00`
  const fin = `${lendemain(au)} 00:00:00`
  const [candidats, salaries, journees, evenements, defauts, absences] = await Promise.all([
    bonnetiersCandidats(),
    tousLesSalaries(),
    analyserJours(joursDe(du, au)),
    sql<{ evenement: string; idbonnetier: string; d: string }[]>`
      SELECT evenement::text AS evenement, idbonnetier, to_char(date, 'YYYYMMDDHH24MISS') AS d
      FROM evenement_piece
      WHERE date >= ${debut}::text::timestamp AND date < ${fin}::text::timestamp
        AND evenement::text IN ('Fin du tricotage', 'Nettoyage', 'Visitage tombé métier', 'Pesage tombé métier')`,
    sql<{ idspotteur: string; d: string }[]>`
      SELECT idspotteur, to_char(date, 'YYYYMMDDHH24MISS') AS d
      FROM defaut_qualite
      WHERE date >= ${debut}::text::timestamp AND date < ${fin}::text::timestamp AND type_spotteur = 1`,
    // The desiderata's absences (from 2026-12-08 on; older ones have no hours).
    sql<{ idbonnetier: string; debut: string; fin: string }[]>`
      SELECT idbonnetier, to_char(debut, 'YYYYMMDDHH24MISS') AS debut, to_char(fin, 'YYYYMMDDHH24MISS') AS fin
      FROM desiderata
      WHERE debut IS NOT NULL AND fin IS NOT NULL AND debut < ${fin}::text::timestamp AND fin > ${debut}::text::timestamp`,
  ])
  const absencesDe = new Map<number, { debut: number; fin: number }[]>()
  for (const a of absences) {
    const k = Number(a.idbonnetier)
    absencesDe.set(k, [...(absencesDe.get(k) ?? []), { debut: ms(a.debut)!, fin: ms(a.fin)! }])
  }

  const idMps = new Map(salaries.filter((s) => s.idMps > 0).map((s) => [s.id, s.idMps]))
  const jours: JourPointe[] = journees.flatMap((j) =>
    j.lignes.flatMap((l) => {
      const idBonnetier = idMps.get(l.salarie.id)
      if (!idBonnetier) return []
      let prevu = l.prevu
      const h = HORAIRES_FIXES[l.salarie.id]
      if (!prevu && h && l.debut !== null && l.fin !== null) {
        const heure = (hm: string) => msHeureParis(+j.jour.slice(0, 4), +j.jour.slice(4, 6), +j.jour.slice(6, 8), +hm.slice(0, 2), +hm.slice(3, 5))
        const demiJournee = l.fin < heure(h.reprise) || l.debut > heure(h.midi)
        if (!demiJournee) prevu = { debut: heure(h.matin), fin: heure(h.soir) }
      }
      const absencePrevue = !!prevu && (absencesDe.get(idBonnetier) ?? []).some((a) => a.debut < prevu!.fin && a.fin > prevu!.debut)
      return [{ idBonnetier, jour: j.jour, debut: l.debut, fin: l.fin, pauses: l.pauses, pauseMin: l.pauseBoutonMin, prevu, absencePrevue }]
    }),
  )
  const hh = (hm: string) => `${+hm.slice(0, 2)} h${hm.slice(3) === '00' ? '' : ` ${hm.slice(3)}`}`
  const journee = await personnesMps(
    salaries.filter((s) => !s.supprime && s.idMps > 0 && HORAIRES_FIXES[s.id]).map((s) => s.idMps),
  ).then((ps) => ps.map((p) => {
    const s = salaries.find((x) => x.idMps === p.id)!
    const h = HORAIRES_FIXES[s.id]
    return { ...p, horaire: `${hh(h.matin)} – ${hh(h.soir)}` }
  }))
  const tache = (e: string): Action['tache'] => (e === 'Fin du tricotage' ? 'fins' : e === 'Nettoyage' ? 'nettoyages' : 'visitages')
  const actions: Action[] = [
    ...evenements.flatMap((e) => {
      const t = ms(e.d)
      return t === null ? [] : [{ tache: tache(e.evenement), idBonnetier: Number(e.idbonnetier), ms: t }]
    }),
    ...defauts.flatMap((d) => {
      const t = ms(d.d)
      return t === null ? [] : [{ tache: 'defauts' as const, idBonnetier: Number(d.idspotteur), ms: t }]
    }),
  ]

  // Followed: not excluded, and either still employed or present in the period.
  const actifs = new Set([...jours.map((j) => j.idBonnetier), ...actions.map((a) => a.idBonnetier)])
  const personnes = candidats.filter((c) => !c.exclu && (!c.archive || actifs.has(c.id))).map(({ id, prenom, nom }) => ({ id, prenom, nom }))
  // A bonnetier with nothing at all in the period says nothing: left out.
  const avecDonnees = personnes.filter((p) => actifs.has(p.id))

  const suivis = new Set(avecDonnees.map((p) => p.id))
  return {
    personnes: avecDonnees,
    // One who is also a followed bonnetier is judged there, not twice.
    journee: journee.filter((p) => !suivis.has(p.id) && jours.some((j) => j.idBonnetier === p.id)),
    jours,
    actions,
  }
}

export async function lignesObjectifs(): Promise<LigneObjectif[]> {
  const rows = await mpsPg()<{ indicateur: string; valeur: string | null; depuis: string }[]>`
    SELECT indicateur, valeur::text AS valeur, to_char(depuis, 'YYYY-MM-DD') AS depuis FROM trm_bilan_objectif`
  return rows
    .filter((r) => (INDICATEURS as readonly string[]).includes(r.indicateur))
    .map((r) => ({ indicateur: r.indicateur as Indicateur, valeur: r.valeur === null ? null : Number(r.valeur), depuis: r.depuis }))
}

export interface MoisBilan {
  /** YYYY-MM. */
  mois: string
  du: string
  au: string
  /** `pauseMin`: his average pause that month (Pause button only), for the minutes curve. */
  bonnetiers: { id: number; indicateurs: Indicateurs; pauseMin: number | null }[]
  /** The day-hours staff's punctuality that month, %. */
  journee: { id: number; ponctualite: number | null }[]
  /** Days the workshop ran that month (a followed bonnetier clocked in). */
  joursAtelier: number
  /** Under JOURS_MOIS_COURT: too few days to judge (August's holidays, the
   *  month in progress); the charts grey it, its figures stay (Vincent 2026-12-08). */
  court: boolean
}

/** A month with fewer worked days than this is greyed on the charts: a normal
 *  month has 17-22, August 6. Half a month, rounded down. */
export const JOURS_MOIS_COURT = 10

/** A day-hours salarié in the « À l'heure » tab. */
export interface JourneeBilan extends Personne {
  /** « 9 h – 18 h ». */
  horaire: string
  ponctualite: BilanBonnetier['ponctualite']
  /** Days on time / days judged, %. */
  aLHeure: number | null
}

export interface ReponseBilan extends Bilan {
  du: string
  au: string
  mois: MoisBilan[]
  journee: JourneeBilan[]
  /** In force on the period's last day. */
  objectifs: Indicateurs
}

export async function construireBilan(du: string, au: string): Promise<ReponseBilan> {
  const [d, objectifs] = await Promise.all([chargerDonnees(du, au), lignesObjectifs()])
  const bilan = calculerBilan(d.personnes, d.jours, d.actions)
  // Punctuality only: no actions, so nothing else of theirs is read.
  const ponctualiteJournee = (jours: JourPointe[]) => calculerBilan(d.journee, jours, []).bonnetiers
  const journee = ponctualiteJournee(d.jours).map((b): JourneeBilan => ({
    id: b.id, prenom: b.prenom, nom: b.nom, horaire: d.journee.find((p) => p.id === b.id)!.horaire,
    ponctualite: b.ponctualite, aLHeure: b.indicateurs.ponctualite,
  }))
  const mois = moisDe(du, au).map((m): MoisBilan => {
    const a = debutJour(m.du)
    const b = debutJour(lendemain(m.au))
    const jdu = m.du.replace(/-/g, ''), jau = m.au.replace(/-/g, '')
    const r = calculerBilan(
      d.personnes,
      d.jours.filter((j) => j.jour >= jdu && j.jour <= jau),
      d.actions.filter((x) => x.ms >= a && x.ms < b),
    )
    const suivis = new Set(d.personnes.map((p) => p.id))
    const joursAtelier = new Set(d.jours.filter((j) => j.jour >= jdu && j.jour <= jau && suivis.has(j.idBonnetier) && j.debut).map((j) => j.jour)).size
    return {
      ...m,
      joursAtelier,
      court: joursAtelier < JOURS_MOIS_COURT,
      bonnetiers: r.bonnetiers.map((x) => ({ id: x.id, indicateurs: x.indicateurs, pauseMin: x.pauses.moyenneMin })),
      journee: ponctualiteJournee(d.jours.filter((j) => j.jour >= jdu && j.jour <= jau)).map((x) => ({ id: x.id, ponctualite: x.indicateurs.ponctualite })),
    }
  })
  return { du, au, ...bilan, mois, journee, objectifs: objectifsAu(objectifs, au) }
}

/** Saves the objectives from `jour` (YYYY-MM-DD, today) on: one row per
 *  indicator whose value changes; the same day twice overwrites. */
export async function enregistrerReglages(
  valeurs: Partial<Record<Indicateur, number | null>>,
  exclus: number[] | undefined,
  jour: string,
  idutilisateur: number,
): Promise<void> {
  const sql = mpsPg()
  const enVigueur = objectifsAu(await lignesObjectifs(), jour)
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    for (const i of INDICATEURS) {
      if (!(i in valeurs)) continue
      const v = valeurs[i] ?? null
      if (v === enVigueur[i]) continue
      await tx`
        INSERT INTO trm_bilan_objectif (indicateur, valeur, depuis, saisi_par)
        VALUES (${i}, ${v}, ${jour}::date, ${idutilisateur})
        ON CONFLICT (indicateur, depuis) DO UPDATE SET valeur = EXCLUDED.valeur, saisi_le = now(), saisi_par = EXCLUDED.saisi_par`
    }
    if (exclus) {
      await tx`DELETE FROM trm_bilan_exclu WHERE NOT (idbonnetier = ANY(${exclus}::bigint[]))`
      for (const id of exclus) {
        await tx`INSERT INTO trm_bilan_exclu (idbonnetier, saisi_par) VALUES (${id}, ${idutilisateur}) ON CONFLICT DO NOTHING`
      }
    }
  })
}
