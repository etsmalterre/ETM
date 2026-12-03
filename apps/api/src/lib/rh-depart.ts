// RH › Employés: the departure of an employee. Pure rules; storage in
// rh-store.ts (`employe.date_depart`, migration 6), routes in routes/rh.ts.
//
// ONE source of truth: the departure date. An employee is archived when that
// date is set and is today or earlier (Paris date). There is no separate flag:
// a date still to come (a notice period) keeps the fiche among the active ones
// until the day comes, and clearing the date brings the fiche back.
// An archived fiche stays fully usable: its Suivi still takes events (a letter
// sent after the departure belongs there) and documents can still be added.

/** Today in France as YYYY-MM-DD, never UTC: just after midnight the UTC date
 *  is still yesterday. */
export function aujourdhuiParis(maintenant: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(maintenant)
}

/** Dates are YYYY-MM-DD, so they compare as text. */
export function estArchive(dateDepart: string | null | undefined, aujourdhui: string): boolean {
  return !!dateDepart && dateDepart <= aujourdhui
}

/** Why a departure date is refused, or null. Nobody leaves before being hired:
 *  such a date is always a typo. */
export function refusDepart(dateEmbauche: string | null, dateDepart: string | null): 'depart_avant_embauche' | null {
  if (!dateDepart || !dateEmbauche) return null
  return dateDepart < dateEmbauche ? 'depart_avant_embauche' : null
}

export const MESSAGE_DEPART_AVANT_EMBAUCHE = 'La date de départ ne peut pas précéder la date d’embauche.'
