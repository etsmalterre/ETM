// A RH fiche linked to its ERP account: reading the two databases and
// checking the link (rules and the why in lib/rh-compte.ts). One writer of
// `employe.idutilisateur`: the fiche's save (routes/rh.ts: `refusCompte` →
// `modifierEmploye` → `oublierLiensPhoto`). `utilisateur` is never written.

import { mpsPg } from './mps-pg.js'
import { listerFichesComptes } from './rh-store.js'
import type { RefusCompte } from './rh-compte.js'

const nomFiche = (f: { prenom: string; nom: string }) => [f.prenom, f.nom].filter(Boolean).join(' ').trim()

export interface CompteRh {
  id: number
  prenom: string
  nom: string
  /** Deactivated: the person left. */
  inactif: boolean
  /** The fiche that holds this account, or null: it is free. */
  fiche: { id: number; nom: string } | null
}

/** Every person account (never a poste nor an appareils account) with the
 *  fiche that holds it: the active ones first, then by name. */
export async function listerComptesRh(): Promise<CompteRh[]> {
  const sql = mpsPg()
  const [comptes, fiches] = await Promise.all([
    sql<{ idutilisateur: number; prenom: string | null; nom: string | null; actif: boolean }[]>`
      SELECT idutilisateur, prenom, nom, actif FROM utilisateur WHERE type_compte = 'personne'`,
    listerFichesComptes(),
  ])
  const parCompte = new Map(fiches.map((f) => [f.idUtilisateur, { id: f.idEmploye, nom: nomFiche(f) }]))
  return comptes
    .map((c) => ({
      id: c.idutilisateur,
      prenom: (c.prenom ?? '').trim(),
      nom: (c.nom ?? '').trim(),
      inactif: !c.actif,
      fiche: parCompte.get(c.idutilisateur) ?? null,
    }))
    .sort((a, b) =>
      Number(a.inactif) - Number(b.inactif)
      || a.prenom.localeCompare(b.prenom, 'fr', { sensitivity: 'base' })
      || a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' })
      || a.id - b.id)
}

/** Why this fiche may not take this account, or null. */
export async function refusCompte(idEmploye: number, idUtilisateur: number): Promise<RefusCompte | null> {
  const c = (await listerComptesRh()).find((x) => x.id === idUtilisateur)
  if (!c) return { code: 'compte_inconnu' }
  if (c.fiche && c.fiche.id !== idEmploye) return { code: 'compte_deja_lie', fiche: c.fiche }
  return null
}

/** The same refusal once the unique index has spoken (two saves at once). */
export async function refusCompteApresConflit(idEmploye: number, idUtilisateur: number): Promise<RefusCompte> {
  return (await refusCompte(idEmploye, idUtilisateur)) ?? { code: 'compte_deja_lie', fiche: { id: 0, nom: 'un autre employé' } }
}
