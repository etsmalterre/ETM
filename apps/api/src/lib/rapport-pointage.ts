/**
 * Pure rules of the daily « Rapport de pointage » email (TRM notification
 * `notif_rapport_pointage`) — the port of the n8n workflow « pointage » that
 * mailed it from the WebDev localapi until 2026-09-22. No I/O here: the reads
 * and the sending live in lib/rapports-pointage-envoi.ts, the markup in
 * lib/rapport-pointage-email.ts.
 *
 * What changed from the n8n node « Logique » (decisions of 2026-09-22):
 *   - two populations with their own rules instead of one:
 *       · on shift = the salarié's linked bonnetier (`lst_salarie.id_mps`) has a
 *         `planning_bonnetier` row that day. Judged against that row, 20 min of
 *         pause in all;
 *       · day hours = everyone else, judged against their fixed schedule
 *         (`HORAIRES_FIXES`, 09:00-12:00 / 14:00-18:00 when not listed).
 *   - a 5 min tolerance on a late arrival (n8n flagged 06:01), 10 min on an
 *     early departure (2026-10-05);
 *   - arriving more than 10 min early or leaving more than 10 min late is
 *     flagged too (2026-09-24: overlap the company pays for and does not need);
 *   - a day-hours lunch more than 10 min shorter or longer than its schedule
 *     is flagged (2026-10-05);
 *   - a clock-out missing between two clock-ins is flagged (n8n kept only the
 *     day's first start and last end, so a forgotten lunch clock-out was
 *     invisible and inflated the day);
 *   - salariés matched by id, not by first name.
 * Kept from n8n: a stamp is rounded to the minute from 31 s up; for a shift
 * worker the gap between two lines of the day counts as pause.
 */
import type { LigneHoraire } from './pointage-etat.js'

/** Minutes of slack on a late arrival and on a late return from lunch. */
export const TOLERANCE_MIN = 5
/** Minutes a salarié may arrive before / leave after the expected time. Past
 *  that, the overlap is time the company pays for and does not need
 *  (Vincent, 2026-09-24) — flagged red like a lateness. */
export const DEBORD_MAX_MIN = 10
/** Minutes a salarié may leave before the expected end: the same 5 as a late
 *  arrival (Vincent, 2026-12-08: one simple rule, « plus de 5 minutes », for
 *  everyone; 10 from 2026-10-05, after Mickael left 8 min early following a
 *  short lunch). 5 still clears the 1-4 min queue at the tablet (68 of 651
 *  bonnetier days in a year). Judged on its own, never offset by the lunch. */
export const DEPART_AVANCE_MAX_MIN = 5
/** Minutes a day-hours lunch may run shorter or longer than its schedule
 *  (`reprise − midi`), 2026-10-05: a short lunch is overlap like an early
 *  arrival, a long one is time off work. */
export const REPAS_ECART_MAX_MIN = 10
/** Pause allowed to a shift worker over the whole shift. */
export const PAUSE_EQUIPE_MAX_MIN = 20
/** A day-hours schedule: morning start, lunch out, lunch back, evening end, « HH:MM ». */
export interface Horaire {
  matin: string
  midi: string
  reprise: string
  soir: string
}

/** Expected day hours of a salarié who is not in the bonnetier planning. */
export const HORAIRE_JOURNEE: Horaire = { matin: '09:00', midi: '12:00', reprise: '14:00', soir: '18:00' }

/**
 * The fixed schedules, by `lst_salarie.id` (given by Vincent on 2026-09-22).
 * Kept in code on purpose (his choice that day): a change is a commit and an
 * /etm_deploy. A salarié not listed here gets HORAIRE_JOURNEE.
 */
export const HORAIRES_FIXES: Readonly<Record<number, Horaire>> = {
  1: { matin: '09:00', midi: '12:00', reprise: '14:00', soir: '18:00' }, // Nicolas Antonino
  20: { matin: '09:00', midi: '12:00', reprise: '14:00', soir: '18:00' }, // Mickael Grivelet
  5: { matin: '08:30', midi: '12:00', reprise: '14:00', soir: '17:30' }, // Olivier Petit
}

/** The schedule a day-hours salarié is judged against. */
export const horaireDe = (idSalarie: number): Horaire => HORAIRES_FIXES[idSalarie] ?? HORAIRE_JOURNEE

export interface Plage {
  /** Epoch ms. */
  debut: number
  fin: number
}

export interface SalarieRapport {
  id: number
  prenom: string
  nom: string
}

export interface LigneRapport {
  salarie: SalarieRapport
  /** 'equipe' = judged against its planning row, 'journee' = day hours. */
  regime: 'equipe' | 'journee'
  /** The planning row, for a shift worker. */
  prevu: Plage | null
  /** First clock-in / last clock-out of the day, epoch ms rounded to the minute; null = not clocked. */
  debut: number | null
  fin: number | null
  /** Pauses shown in the report, in order: clocked ones, plus for a shift worker the gaps between lines. */
  pauses: Plage[]
  pauseMin: number
  /** The Pause button alone (début and fin de pause), without the gaps
   *  between two lines: what the bonnetiers' bilan measures. */
  pauseBoutonMin: number
  /** Day hours only: the gaps between two lines of the day, i.e. the lunch
   *  clocked out and back in. Shown apart from the pauses and never counted
   *  in `pauseMin` (it is not paid time off the machine, it is time off work). */
  repas: Plage[]
  repasMin: number
  /** Time actually working: first clock-in to last clock-out, minus the pauses
   *  and the lunch (Vincent, 2026-09-22). null while the day is not closed. */
  enPosteMin: number | null
  /** What to check, in words — empty when the day is in order. */
  alertes: string[]
  /** Which cells turn red. */
  rouge: { debut: boolean; fin: boolean; pause: boolean; repas: boolean }
}

const MIN = 60_000

/** n8n's rounding: to the minute, from 31 s up. `s` in epoch seconds, 0 = none. */
export function arrondiMinute(s: number): number | null {
  if (!s) return null
  return Math.floor((s + 29) / 60) * 60 * 1000
}

/** lst_salarie stores first names in capitals (« DAUNOVAN »); the report writes
 *  them as names (« Daunovan », « Jean-Marc »). */
export function prenomAffiche(s: string): string {
  return s.toLocaleLowerCase('fr').replace(/(^|[\s-])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toLocaleUpperCase('fr'))
}

const dureeMin = (p: Plage) => Math.max(0, Math.round((p.fin - p.debut) / MIN))

/** A duration as the report writes it: « 20 min » under an hour, « 2 h 08 » from one. */
export function dureeTexte(min: number): string {
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`
}

/** « HH:MM » of an epoch ms, Paris wall clock. */
export function hhmm(ms: number, tz = 'Europe/Paris'): string {
  return new Intl.DateTimeFormat('fr-FR', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms)
}

/**
 * One salarié's day. `lignes` are that salarié's lst_horaire lines whose DATE
 * is the day (a night shift sits on its evening). `heure(hhmm)` turns an
 * expected « HH:MM » of that day into epoch ms (Paris) — injected so the rules
 * stay free of time-zone code and tests can pin it.
 */
export function analyserJournee(
  salarie: SalarieRapport,
  lignes: readonly LigneHoraire[],
  prevu: Plage | null,
  heure: (hhmm: string) => number,
  horaire: Horaire = HORAIRE_JOURNEE,
): LigneRapport {
  const tri = [...lignes].sort((a, b) => a.debut - b.debut)
  const regime = prevu ? 'equipe' : 'journee'
  const alertes: string[] = []
  const rouge = { debut: false, fin: false, pause: false, repas: false }

  const debut = tri.length ? arrondiMinute(tri[0].debut) : null
  const fin = tri.length ? arrondiMinute(tri[tri.length - 1].fin) : null

  // Clocked pauses (an unfinished one has no end and is not counted, like cumulPausesMin).
  const pauses: Plage[] = []
  for (const l of tri) {
    for (const [d, f] of [[l.debut_pause1, l.fin_pause1], [l.debut_pause2, l.fin_pause2]] as const) {
      const pd = arrondiMinute(d), pf = arrondiMinute(f)
      if (pd !== null && pf !== null && pf > pd) pauses.push({ debut: pd, fin: pf })
    }
  }
  const pauseBoutonMin = pauses.reduce((t, p) => t + dureeMin(p), 0)
  // Between two lines: a forgotten clock-out, or a pause (shift worker) / the lunch (day hours).
  const repas: Plage[] = []
  for (let i = 0; i < tri.length - 1; i++) {
    const f = arrondiMinute(tri[i].fin), d = arrondiMinute(tri[i + 1].debut)
    if (f === null) {
      alertes.push(`sortie non pointée entre ${hhmm(arrondiMinute(tri[i].debut)!)} et ${d !== null ? hhmm(d) : '?'}`)
    } else if (d !== null && d > f) {
      ;(regime === 'equipe' ? pauses : repas).push({ debut: f, fin: d })
    }
  }
  pauses.sort((a, b) => a.debut - b.debut)
  const pauseMin = pauses.reduce((t, p) => t + dureeMin(p), 0)

  if (debut === null) { alertes.push('aucun pointage'); rouge.debut = true }
  if (debut !== null && fin === null) { alertes.push('fin de poste non pointée'); rouge.fin = true }

  const tol = TOLERANCE_MIN * MIN
  const debord = DEBORD_MAX_MIN * MIN
  const avance = DEPART_AVANCE_MAX_MIN * MIN
  const retard = (reel: number, attendu: number) => `${Math.round((reel - attendu) / MIN)} min`
  // Start and end of the day, against the planning row or the schedule: late
  // beyond TOLERANCE_MIN, leaving early beyond DEPART_AVANCE_MAX_MIN, too early /
  // too late beyond DEBORD_MAX_MIN.
  const controlerArrivee = (reel: number, attendu: number) => {
    if (reel > attendu + tol) alertes.push(`arrivée ${hhmm(reel)} au lieu de ${hhmm(attendu)} (${retard(reel, attendu)} de retard)`)
    else if (reel < attendu - debord) alertes.push(`arrivée ${hhmm(reel)} au lieu de ${hhmm(attendu)} (${retard(attendu, reel)} d’avance)`)
    else return
    rouge.debut = true
  }
  const controlerDepart = (reel: number, attendu: number) => {
    if (reel < attendu - avance) alertes.push(`départ ${hhmm(reel)} au lieu de ${hhmm(attendu)} (${retard(attendu, reel)} plus tôt)`)
    else if (reel > attendu + debord) alertes.push(`départ ${hhmm(reel)} au lieu de ${hhmm(attendu)} (${retard(reel, attendu)} plus tard)`)
    else return
    rouge.fin = true
  }

  if (prevu) {
    if (debut !== null) controlerArrivee(debut, prevu.debut)
    if (fin !== null) controlerDepart(fin, prevu.fin)
    if (pauseMin > PAUSE_EQUIPE_MAX_MIN) {
      alertes.push(`${pauseMin} min de pause pour ${PAUSE_EQUIPE_MAX_MIN} prévues`)
      rouge.pause = true
    }
  } else if (debut !== null) {
    const matin = heure(horaire.matin), midi = heure(horaire.midi)
    const reprise = heure(horaire.reprise), soir = heure(horaire.soir)
    controlerArrivee(debut, matin)
    // The lunch: one uninterrupted line across 12:00-14:00 means it was never clocked.
    const traverse = tri.find((l) => {
      const d = arrondiMinute(l.debut), f = arrondiMinute(l.fin)
      return d !== null && f !== null && d < midi && f > reprise
    })
    if (traverse) alertes.push('pause de midi non pointée')
    // Back from lunch: the first line that starts after noon, when the morning was worked.
    const iApresMidi = tri.findIndex((l) => arrondiMinute(l.debut)! >= midi)
    if (iApresMidi >= 0 && debut < midi) {
      const d = arrondiMinute(tri[iApresMidi].debut)!
      // The lunch = the gap before that line; none when its clock-out was forgotten.
      const sortie = iApresMidi > 0 ? arrondiMinute(tri[iApresMidi - 1].fin) : null
      const prevuMin = Math.round((reprise - midi) / MIN)
      const ecart = sortie !== null && d > sortie ? Math.round((d - sortie) / MIN) - prevuMin : 0
      if (Math.abs(ecart) > REPAS_ECART_MAX_MIN) {
        // Says more than the late-return line, which it replaces when the lunch ran long.
        alertes.push(`repas de ${dureeTexte(prevuMin + ecart)} au lieu de ${dureeTexte(prevuMin)} (${Math.abs(ecart)} min ${ecart < 0 ? 'de moins' : 'de plus'})`)
        rouge.repas = true
      } else if (d > reprise + tol) {
        alertes.push(`reprise ${hhmm(d)} au lieu de ${horaire.reprise} (${retard(d, reprise)} de retard)`)
        rouge.repas = true
      }
    }
    if (fin !== null) controlerDepart(fin, soir)
  }

  const repasMin = repas.reduce((t, p) => t + dureeMin(p), 0)
  const enPosteMin = debut !== null && fin !== null ? Math.max(0, Math.round((fin - debut) / MIN) - pauseMin - repasMin) : null
  return { salarie, regime, prevu, debut, fin, pauses, pauseMin, pauseBoutonMin, repas, repasMin, enPosteMin, alertes, rouge }
}

/** Order of the report: by first clock-in, never-clocked (planned) salariés last. */
export function ordreRapport(a: LigneRapport, b: LigneRapport): number {
  return (a.debut ?? Infinity) - (b.debut ?? Infinity) || a.salarie.prenom.localeCompare(b.salarie.prenom, 'fr')
}

/**
 * The days a report sent on `jour` (YYYYMMDD, Paris) covers: the day before,
 * and on a Monday the whole weekend with Friday (n8n skipped Saturday and
 * Sunday). `jourSemaine` is 1 = Monday … 7 = Sunday.
 */
export function joursCouverts(jour: string, jourSemaine: number): string[] {
  return joursPrecedents(jour, jourSemaine === 1 ? 3 : 1)
}

/** The `n` days before `jour` (YYYYMMDD), oldest first — `jour` itself excluded. */
export function joursPrecedents(jour: string, n: number): string[] {
  const d = Date.UTC(+jour.slice(0, 4), +jour.slice(4, 6) - 1, +jour.slice(6, 8))
  const out: string[] = []
  for (let i = n; i >= 1; i--) {
    const t = new Date(d - i * 86_400_000)
    out.push(`${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, '0')}${String(t.getUTCDate()).padStart(2, '0')}`)
  }
  return out
}

/**
 * One salarié's last `n` worked days, newest first, out of the days the report
 * rules analysed for them (Pointage › Salariés, « 7 derniers jours »). A worked
 * day is the report's own population: a day with a clocked line or a planning
 * row. A weekday with neither is an absence the rules cannot tell from a day
 * off, and the email leaves it out too (decision 2026-09-24).
 */
export function derniersJoursTravailles<T extends { lignes: readonly LigneRapport[] }>(jours: readonly T[], n: number): T[] {
  return jours.filter((j) => j.lignes.length > 0).slice(-n).reverse()
}
