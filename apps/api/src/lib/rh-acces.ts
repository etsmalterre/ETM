// Who may open the RH menu.
//
// RH lives in the Console Administration (2026-10-27), so two gates stand in
// front of it, each enforced server-side:
//
//   1. console membership (`exigerConsole`, lib/console-acces.ts, mounted on
//      /rh in index.ts): a non-member gets 404 before reaching this file;
//   2. the console's own rights (lib/console-droits.ts, Vincent 2026-12-09):
//      RH › Employés and RH › Entretiens, per company. Until then it was one
//      grant of ETM's Écrans axis (`screen_rh`) for both companies, and
//      Entretiens had no key: Laetitia needed Tricotage Malterre's employees
//      alone, without the interviews. Every /rh route checks it: the router
//      needs one of the four (requireRh), each route its company's
//      (`req.rhOuvre`, routes/rh.ts and rh-entretiens.ts). Inside an open
//      Employés, each tab of a fiche can be hidden (2026-12-10): its routes
//      answer 404 (`req.rhOnglet`, `ongletDuChemin`, `documentVisible`).
//
// Until 2026-10-27 a third lock asked for a personal « code RH », then the
// account password again (cookie `mps_rh`, 12 h). It dated from the name
// picker, when anyone could log in as anyone; with password login (2026-09-30)
// and the console gate it only re-asked the password the session already
// proved, so it was removed (decision Vincent 2026-10-27). The `rh.code_acces`
// table stays, unused, like every append-only migration of lib/rh-store.ts.

import type { Request, Response, NextFunction, RequestHandler } from 'express'
import { query } from './hfsql-auto.js'
import { isEffectiveAdmin } from './auth.js'
import { droitsConsoleComplets, type OngletEmploye } from './console-droits.js'
import type { SocieteRh } from './rh-store.js'

export interface PersonneRh {
  /** Stable key stored in the database (journal) — one per PERSON,
   *  not per `utilisateur` row (Isabelle has home + bureau, one key). */
  cle: string
  label: string
}

/** The two people who held RH before it joined the Écrans axis: their keys
 *  stay what the database already stores their journal under. */
const CLES_HISTORIQUES = [
  { cle: 'vincent', prenom: 'vincent', nom: 'malterre', label: 'Vincent Malterre' },
  { cle: 'isabelle', prenom: 'isabelle', nom: 'malterre', label: 'Isabelle Malterre' },
] as const

const ascii = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/** Who a `utilisateur` row is for RH — identity only, access is peutOuvrirRh.
 *  Keyed by name so every PC row of a person shares one key. Any other
 *  person gets `u-<prénom>-<nom>`: the `u-` prefix can never collide with a
 *  historical key. */
export function personneRh(u: { prenom?: string | null; nom?: string | null }): PersonneRh | null {
  const prenom = (u.prenom ?? '').trim()
  const nom = (u.nom ?? '').trim()
  const p = prenom.toLowerCase()
  const n = nom.toLowerCase()
  const hist = CLES_HISTORIQUES.find((x) => x.prenom === p && x.nom === n)
  if (hist) return { cle: hist.cle, label: hist.label }
  const slug = ascii(`${prenom} ${nom}`)
  if (!slug) return null
  return { cle: `u-${slug}`, label: `${prenom} ${nom}`.trim() }
}

/** A RH screen of the console. */
export type EcranRh = 'employes' | 'entretiens'

/** What a user may open in RH, company by company. */
export type RhOuvre = (societe: SocieteRh, ecran: EcranRh) => boolean

/** Which tabs of a fiche a user may open, company by company. */
export type RhOnglet = (societe: SocieteRh, onglet: OngletEmploye) => boolean

export async function rhDroits(userId: number | undefined, admin: boolean): Promise<{ ouvre: RhOuvre; onglet: RhOnglet }> {
  const d = await droitsConsoleComplets(userId, admin)
  return {
    ouvre: (societe, ecran) => d.ouvre(societe, ecran === 'employes' ? 'rh_employes' : 'rh_entretiens'),
    onglet: d.onglet,
  }
}

export async function rhOuvre(userId: number | undefined, admin: boolean): Promise<RhOuvre> {
  return (await rhDroits(userId, admin)).ouvre
}

const ONGLETS: readonly OngletEmploye[] = ['suivi', 'arrets', 'entretiens', 'contrat', 'documents']

export interface EcransRhSociete {
  employes: boolean
  entretiens: boolean
  /** The fiche's tabs (Identité aside), each open or not. */
  onglets: Record<OngletEmploye, boolean>
}

/** What the screens are told (GET /rh/acces): each company's two screens and
 *  the tabs of its fiches. */
export function ecransRh(ouvre: RhOuvre, onglet: RhOnglet): Record<SocieteRh, EcransRhSociete> {
  const de = (s: SocieteRh): EcransRhSociete => ({
    employes: ouvre(s, 'employes'),
    entretiens: ouvre(s, 'entretiens'),
    onglets: Object.fromEntries(ONGLETS.map((o) => [o, onglet(s, o)])) as Record<OngletEmploye, boolean>,
  })
  return { etm: de('etm'), trm: de('trm') }
}

// ── The tabs behind a fiche's routes ─────────────────────

/** The tab a route under /employes/:id serves (`chemin` = what follows the
 *  id), or null: the fiche itself (Identité, photo, charge). Documents are
 *  decided per document (`documentVisible`), never by the path. */
export function ongletDuChemin(chemin: string): Exclude<OngletEmploye, 'contrat' | 'documents'> | null {
  if (/^\/evenements(\/|$)/.test(chemin)) return 'suivi'
  if (/^\/arrets(\/|$)/.test(chemin)) return 'arrets'
  if (/^\/entretiens(\/|$)/.test(chemin)) return 'entretiens'
  return null
}

/** Whether a document of a fiche is shown to someone with these tabs: a
 *  contract in Contrat, anything else in Documents, and an arrêt's avis on
 *  its arrêt too. */
export function documentVisible(
  d: { categorie: string; arret: unknown | null },
  onglet: (o: OngletEmploye) => boolean,
): boolean {
  if (d.categorie === 'contrat') return onglet('contrat')
  return onglet('documents') || (d.arret != null && onglet('arrets'))
}

/** The tab where a new document of this category is loaded. */
export const ongletDepot = (categorie: string): OngletEmploye => (categorie === 'contrat' ? 'contrat' : 'documents')

/** The first lock: one of RH's screens open in one company. */
export async function peutOuvrirRh(userId: number | undefined, admin: boolean): Promise<boolean> {
  if (!userId) return false
  const ouvre = await rhOuvre(userId, admin)
  return (['etm', 'trm'] as const).some((s) => ouvre(s, 'employes') || ouvre(s, 'entretiens'))
}

// ── Who is the current user (cached: one HFSQL read per user per 5 min) ──

const CACHE_MS = 5 * 60_000
const cache = new Map<number, { at: number; personne: PersonneRh | null }>()

export async function personneRhDeUtilisateur(userId: number | undefined): Promise<PersonneRh | null> {
  if (!userId) return null
  const hit = cache.get(userId)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.personne
  const rows = await query<{ prenom: string | null; nom: string | null }>(
    `SELECT prenom, nom FROM utilisateur WHERE IDutilisateur = ${Number(userId)}`,
  )
  const personne = rows[0] ? personneRh(rows[0]) : null
  cache.set(userId, { at: Date.now(), personne })
  return personne
}

/** The RH person behind this request, or null when they may not open RH. */
export async function personneRhAutorisee(req: Request): Promise<PersonneRh | null> {
  if (!(await peutOuvrirRh(req.userId, isEffectiveAdmin(req)))) return null
  return personneRhDeUtilisateur(req.userId)
}

// ── Route guard ──────────────────────────────────────────

declare global {
  namespace Express {
    interface Request {
      /** Set by requireRh(): the RH person behind the request (journal key). */
      personneRh?: PersonneRh
      /** Set by requireRh(): what they may open, company by company. */
      rhOuvre?: RhOuvre
      /** Set by requireRh(): which tabs of a fiche, company by company. */
      rhOnglet?: RhOnglet
    }
  }
}

/** 404 for anyone without a RH screen (it does not exist for them). */
export function requireRh(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    personneRhAutorisee(req)
      .then(async (personne) => {
        if (!personne) {
          res.status(404).json({ error: 'Not found' })
          return
        }
        req.personneRh = personne
        const droits = await rhDroits(req.userId, isEffectiveAdmin(req))
        req.rhOuvre = droits.ouvre
        req.rhOnglet = droits.onglet
        next()
      })
      .catch(next)
  }
}

/** A route's own check: its company's screen, or 404 (sent here). */
export function refuseRh(req: Request, res: Response, societe: SocieteRh | null | undefined, ecran: EcranRh): boolean {
  if (societe && req.rhOuvre?.(societe, ecran)) return false
  res.status(404).json({ error: 'Not found' })
  return true
}

/** A route's check of a fiche's tab: open, or 404 (sent here). */
export function refuseOnglet(req: Request, res: Response, societe: SocieteRh | null | undefined, onglet: OngletEmploye): boolean {
  if (societe && req.rhOnglet?.(societe, onglet)) return false
  res.status(404).json({ error: 'Not found' })
  return true
}
