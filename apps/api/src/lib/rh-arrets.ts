// RH › Employés › Arrêts de travail: the sick leaves of an employee. Pure
// rules; storage in rh-store.ts (`arret`, migration 7), routes in routes/rh.ts.
//
// An arrêt is an object of its own on the fiche: not a Suivi entry (the Suivi
// is append-only evidence, and an arrêt changes: prolongation, early return),
// not a bare document (no dates, so nobody could tell who is absent today).
//
// ⚠️ NEVER a medical reason: there is no « motif » field and there must never
// be one. The employer knows the nature of the leave (which decides the pay
// rules) and its dates, nothing else. The note is for practical facts only.
//
// - A prolongation is NOT a new row: the same arrêt's end date is pushed and
//   the new avis is attached to it. The journal keeps the old and new dates.
// - Two arrêts of one employee never overlap.
// - « En arrêt » = début <= today <= fin, Paris date, computed on read (like
//   `archive`, lib/rh-depart.ts): the web never derives it. An arrêt ends by
//   itself on its end date; nobody confirms a return.
// - The avis d'arrêt are ordinary documents of the fiche (lib/rh-documents.ts)
//   attached to the arrêt by `employe_document.idarret`: they show in the
//   Documents tab and count in its limits. Deleting an arrêt keeps them.

export const NATURES_ARRET = [
  { cle: 'maladie', label: 'Maladie' },
  { cle: 'accident_travail', label: 'Accident du travail' },
  { cle: 'maladie_professionnelle', label: 'Maladie professionnelle' },
  { cle: 'maternite_paternite', label: 'Maternité / paternité' },
] as const

export type NatureArret = (typeof NATURES_ARRET)[number]['cle']

export const MAX_NOTE_ARRET = 300

/** The dates of an arrêt, YYYY-MM-DD both, end included. */
export interface PeriodeArret {
  dateDebut: string
  dateFin: string
}

const JOUR_MS = 86_400_000

/** A real calendar day written YYYY-MM-DD (2026-02-30 is not one). */
export function dateValide(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false
  const t = new Date(`${d}T00:00:00Z`)
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d
}

const enJours = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / JOUR_MS)

/** Calendar days of an arrêt, first and last day included. */
export function joursArret(p: PeriodeArret): number {
  return Math.max(0, enJours(p.dateFin) - enJours(p.dateDebut) + 1)
}

export type EtatArret = 'a_venir' | 'en_cours' | 'termine'

/** Dates are YYYY-MM-DD, so they compare as text. */
export function etatArret(p: PeriodeArret, aujourdhui: string): EtatArret {
  if (p.dateDebut > aujourdhui) return 'a_venir'
  return p.dateFin >= aujourdhui ? 'en_cours' : 'termine'
}

/** The arrêt that covers today, or null. At most one: arrêts never overlap. */
export function arretEnCours<T extends PeriodeArret>(arrets: T[], aujourdhui: string): T | null {
  return arrets.find((a) => etatArret(a, aujourdhui) === 'en_cours') ?? null
}

/** The order of the fiche's card: the arrêt that runs today, then those to
 *  come (the nearest first), then the past ones (the latest first). */
export function trierArrets<T extends PeriodeArret>(arrets: T[], aujourdhui: string): T[] {
  const rang: Record<EtatArret, number> = { en_cours: 0, a_venir: 1, termine: 2 }
  return [...arrets].sort((a, b) => {
    const ea = etatArret(a, aujourdhui)
    const eb = etatArret(b, aujourdhui)
    if (ea !== eb) return rang[ea] - rang[eb]
    const ordre = a.dateDebut < b.dateDebut ? -1 : a.dateDebut > b.dateDebut ? 1 : 0
    return ea === 'a_venir' ? ordre : -ordre
  })
}

export function chevauche(a: PeriodeArret, b: PeriodeArret): boolean {
  return a.dateDebut <= b.dateFin && b.dateDebut <= a.dateFin
}

/** First day of the twelve months that end today: 2026-12-04 → 2025-12-05. */
export function debutDouzeMois(aujourdhui: string): string {
  const [y, m, j] = aujourdhui.split('-').map(Number)
  // Same day a year earlier, clamped to the month's end (29 February → 28).
  const finDuMois = new Date(Date.UTC(y - 1, m, 0)).getUTCDate()
  const unAnAvant = Date.UTC(y - 1, m - 1, Math.min(j, finDuMois))
  return new Date(unAnAvant + JOUR_MS).toISOString().slice(0, 10)
}

/** Calendar days of arrêt over the twelve months that end today. Days still to
 *  come (the rest of a running arrêt, a planned one) are not counted. */
export function joursDouzeMois(arrets: PeriodeArret[], aujourdhui: string): number {
  const debut = debutDouzeMois(aujourdhui)
  let total = 0
  for (const a of arrets) {
    const du = a.dateDebut > debut ? a.dateDebut : debut
    const au = a.dateFin < aujourdhui ? a.dateFin : aujourdhui
    if (du <= au) total += joursArret({ dateDebut: du, dateFin: au })
  }
  return total
}

export type RefusArret = 'date_invalide' | 'fin_avant_debut' | 'chevauchement' | 'fin_non_repoussee'

/** Why an arrêt's dates are refused, or null. `autres` = the employee's other
 *  arrêts (the one being corrected left out by the caller). */
export function refusArret(p: PeriodeArret, autres: PeriodeArret[]): RefusArret | null {
  if (!dateValide(p.dateDebut) || !dateValide(p.dateFin)) return 'date_invalide'
  if (p.dateFin < p.dateDebut) return 'fin_avant_debut'
  return autres.some((a) => chevauche(p, a)) ? 'chevauchement' : null
}

/** Why a prolongation is refused, or null: it pushes the end date, it never
 *  brings it back (an early return is a correction of the arrêt). */
export function refusProlongation(arret: PeriodeArret, nouvelleFin: string, autres: PeriodeArret[]): RefusArret | null {
  if (!dateValide(nouvelleFin)) return 'date_invalide'
  if (nouvelleFin <= arret.dateFin) return 'fin_non_repoussee'
  return refusArret({ dateDebut: arret.dateDebut, dateFin: nouvelleFin }, autres)
}

export const MESSAGES_REFUS_ARRET: Record<RefusArret, string> = {
  date_invalide: 'Une date de l’arrêt n’est pas valide.',
  fin_avant_debut: 'La fin de l’arrêt ne peut pas précéder son début.',
  chevauchement: 'Ces dates chevauchent un autre arrêt de cette personne : prolongez l’arrêt existant.',
  fin_non_repoussee: 'Une prolongation repousse la fin de l’arrêt : choisissez une date plus tardive.',
}

const fr = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`

/** The label of an avis when none was typed: it says which arrêt it belongs to. */
export function libelleAvis(genre: 'initial' | 'prolongation', p: PeriodeArret): string {
  return genre === 'initial' ? `Avis d’arrêt du ${fr(p.dateDebut)}` : `Avis de prolongation jusqu’au ${fr(p.dateFin)}`
}
