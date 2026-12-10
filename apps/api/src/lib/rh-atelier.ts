// A Tricotage Malterre fiche IS its person of the workshop: the pure rules
// (2026-12-10, Vincent).
//
// « C'est un peu la fiche de poste chez Tricotage Malterre » : a person of the
// workshop is a bonnetier novice, a bonnetier or a régleur (a régleur is a
// bonnetier too). The fiche's Poste is picked among those three (or « Autre »,
// free text), and it drives the workshop:
//   - one of the three: the fiche's bonnetier exists and is active (created,
//     or the free bonnetier of the same name taken over), with the level of the
//     poste (`regleur`, `idrole_employe`), and the salarié of the pointeuse
//     exists and is not deleted. A régleur opens the whole régleur ecosystem:
//     wanted (« tant mieux, c'est le but »);
//   - « Autre » (a non-empty poste that is none of the three) on a linked
//     fiche: the person left the workshop, not the company: the bonnetier is
//     archived, the pointeuse keeps them (they still clock in);
//   - the person left (departure date reached): the bonnetier is archived and
//     the salarié deleted (`is_deleted`, never a row removed: the Prime, the
//     Visitage and the time clock keep their history). A date removed brings
//     them back;
//   - an empty poste never moves anything (the fiches from before this rule).
// « Novice » is a label for now (it may count in the Prime or the pay later,
// never in the Planning nor the Bilan); the workshop stores it as the legacy
// did, `idrole_employe` 1 « apprenti ». The legacy role 3 « visiteur » is not
// offered.
//
// The writes are lib/rh-atelier-ecritures.ts; when they run: routes/rh.ts (a
// save that moves the poste or the departure) and the tâche « Départs de
// l'atelier » (a departure date that arrives). Nothing here touches a database.

import { plierNom } from './rh-bonnetier.js'

export type PosteAtelier = 'novice' | 'bonnetier' | 'regleur'

export const POSTES_ATELIER: Record<PosteAtelier, { libelle: string; role: number; regleur: number }> = {
  novice: { libelle: 'Bonnetier novice', role: 1, regleur: 0 },
  bonnetier: { libelle: 'Bonnetier', role: 2, regleur: 0 },
  regleur: { libelle: 'Régleur', role: 4, regleur: 1 },
}

const PAR_LIBELLE = new Map(
  (Object.keys(POSTES_ATELIER) as PosteAtelier[]).map((k) => [plierNom(POSTES_ATELIER[k].libelle), k]),
)

/** The workshop poste a fiche's Poste names (accents and case ignored), or null. */
export function posteAtelier(poste: string | null | undefined): PosteAtelier | null {
  return PAR_LIBELLE.get(plierNom(poste ?? '')) ?? null
}

/** The poste a linked fiche takes from its bonnetier (the one-shot backfill). */
export function posteDuBonnetier(b: { regleur: number; role: number }): PosteAtelier {
  if (b.regleur || b.role === 4) return 'regleur'
  if (b.role === 1) return 'novice'
  return 'bonnetier'
}

/** What the workshop must be for one fiche. */
export type EtatAtelier =
  /** Nothing to do (an ETS Malterre fiche, an empty poste, no bonnetier to touch). */
  | { action: 'rien' }
  /** Active bonnetier with this level, salarié present: created when needed. */
  | { action: 'atelier'; poste: PosteAtelier }
  /** Left the workshop, still in the company: bonnetier archived, pointeuse untouched. */
  | { action: 'hors_atelier' }
  /** Left the company: bonnetier archived, salarié deleted. */
  | { action: 'depart' }

export interface FicheAtelier {
  societe: string
  poste: string
  /** The departure date is today or earlier (lib/rh-depart.ts). */
  archive: boolean
  idbonnetier: number | null
}

export function etatAtelier(f: FicheAtelier): EtatAtelier {
  if (f.societe !== 'trm') return { action: 'rien' }
  if (f.archive) return f.idbonnetier ? { action: 'depart' } : { action: 'rien' }
  const poste = posteAtelier(f.poste)
  if (poste) return { action: 'atelier', poste }
  if (f.poste.trim() !== '' && f.idbonnetier) return { action: 'hors_atelier' }
  return { action: 'rien' }
}

/** A save moves the workshop only when it moves what decides it. */
export function saveTouchesAtelier(avant: FicheAtelier, apres: FicheAtelier): boolean {
  if (apres.societe !== 'trm') return false
  if (avant.archive !== apres.archive) return true
  if (posteAtelier(avant.poste) !== posteAtelier(apres.poste)) return true
  // « Autre » typed over an empty poste on a linked fiche.
  if (plierNom(avant.poste) !== plierNom(apres.poste) && etatAtelier(apres).action === 'hors_atelier') return true
  // An atelier poste on a fiche without its bonnetier yet: it gets one.
  return etatAtelier(apres).action === 'atelier' && !apres.idbonnetier
}

// ── Who is who ───────────────────────────────────────────

export interface PersonneNommee {
  id: number
  prenom: string
  nom: string
}

/** The one person of that first name AND surname among `liste`, or null (none, or several). */
export function memeNom<P extends PersonneNommee>(prenom: string, nom: string, liste: P[]): P | null {
  const p = plierNom(prenom)
  const n = plierNom(nom)
  if (!p || !n) return null
  const memes = liste.filter((x) => plierNom(x.prenom) === p && plierNom(x.nom) === n)
  return memes.length === 1 ? memes[0] : null
}

/**
 * The 3-letter login of a new salarié of the pointeuse. Nobody types it: the
 * pointeuse picks a face and never reads it (Vincent 2026-12-10, « c'est du
 * déclaratif »); only Admin Pointage still requires one, unique among every
 * row, deleted ones included. The legacy's habit first (the surname's first
 * three letters), then the initials, then a letter and a digit.
 */
export function loginLibre(prenom: string, nom: string, pris: Iterable<string>): string {
  const dejaPris = new Set([...pris].map((l) => l.trim().toUpperCase()))
  const lettres = (s: string) => plierNom(s).toUpperCase().replace(/[^A-Z]/g, '')
  const p = lettres(prenom)
  const n = lettres(nom)
  const candidats: string[] = []
  if (n.length >= 3) candidats.push(n.slice(0, 3))
  if (p && n.length >= 2) candidats.push(p[0] + n.slice(0, 2))
  if (p.length >= 3) candidats.push(p.slice(0, 3))
  const base = (n || p || 'X')[0]
  const base2 = (n || p || 'XX').slice(0, 2).padEnd(2, 'X')
  for (let i = 1; i <= 9; i++) candidats.push(`${base2}${i}`)
  for (let i = 10; i <= 99; i++) candidats.push(`${base}${i}`)
  const libre = candidats.find((c) => !dejaPris.has(c))
  if (libre) return libre
  throw new Error('rh-atelier: no free pointeuse login')
}
