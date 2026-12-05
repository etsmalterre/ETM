// A RH fiche linked to its bonnetier: reading the two databases and writing
// the link (rules and the why in lib/rh-bonnetier.ts).
//
// Two writers of `employe.idbonnetier`, one path: the fiche's save
// (routes/rh.ts: `refusLien` → `modifierEmploye` → `apresLien`) and the
// one-shot script (scripts/rh-lier-bonnetiers.ts: `lierBonnetier`, which is
// the same three steps). `bonnetier` itself is never written.

import { adopterPhotoBonnetier, oublierLiensPhoto } from './bonnetier-photo.js'
import { selectBonnetiers } from './production-trm.js'
import { ecrireLienBonnetier, estLienDejaPris, listerFichesBonnetiers } from './rh-store.js'
import type { RefusLien } from './rh-bonnetier.js'

const nomFiche = (f: { prenom: string; nom: string }) => [f.prenom, f.nom].filter(Boolean).join(' ').trim()

export interface BonnetierRh {
  id: number
  prenom: string
  nom: string
  archive: boolean
  /** The fiche that holds this bonnetier, or null: it is free. */
  fiche: { id: number; nom: string } | null
}

/** Every bonnetier with the fiche that holds it: those still in the workshop
 *  first, then by name. */
export async function listerBonnetiersRh(): Promise<BonnetierRh[]> {
  const [bonnetiers, fiches] = await Promise.all([selectBonnetiers(), listerFichesBonnetiers()])
  const parBonnetier = new Map(fiches.map((f) => [f.idBonnetier, { id: f.idEmploye, nom: nomFiche(f) }]))
  return bonnetiers
    .map((b) => ({ id: b.id, prenom: b.prenom, nom: b.nom, archive: !!b.archive, fiche: parBonnetier.get(b.id) ?? null }))
    .sort((a, b) =>
      Number(a.archive) - Number(b.archive)
      || a.prenom.localeCompare(b.prenom, 'fr', { sensitivity: 'base' })
      || a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' })
      || a.id - b.id)
}

/** Why this fiche may not take this bonnetier, or null. */
export async function refusLien(idEmploye: number, idBonnetier: number): Promise<RefusLien | null> {
  const b = (await listerBonnetiersRh()).find((x) => x.id === idBonnetier)
  if (!b) return { code: 'bonnetier_inconnu' }
  if (b.fiche && b.fiche.id !== idEmploye) return { code: 'bonnetier_deja_lie', fiche: b.fiche }
  return null
}

/** The same refusal once the unique index has spoken (two saves at once). */
export async function refusApresConflit(idEmploye: number, idBonnetier: number): Promise<RefusLien> {
  return (await refusLien(idEmploye, idBonnetier)) ?? { code: 'bonnetier_deja_lie', fiche: { id: 0, nom: 'un autre employé' } }
}

/**
 * After the link was written: the workshop's photo readers forget who held
 * whom, and a fiche without a photo adopts its bonnetier's. True when a photo
 * was adopted.
 */
export async function apresLien(idEmploye: number, idBonnetier: number | null, par: string): Promise<boolean> {
  oublierLiensPhoto()
  return idBonnetier ? adopterPhotoBonnetier(idEmploye, idBonnetier, par) : false
}

export type ResultatLien = { ok: true; photoAdoptee: boolean } | { ok: false; refus: RefusLien }

/** Link a fiche to a bonnetier (null = unlink), outside a fiche's save. */
export async function lierBonnetier(idEmploye: number, idBonnetier: number | null, par: string): Promise<ResultatLien> {
  if (idBonnetier) {
    const refus = await refusLien(idEmploye, idBonnetier)
    if (refus) return { ok: false, refus }
  }
  try {
    if (!(await ecrireLienBonnetier(idEmploye, idBonnetier, par))) throw new Error(`rh: employe ${idEmploye} not found`)
  } catch (err) {
    if (idBonnetier && estLienDejaPris(err)) return { ok: false, refus: await refusApresConflit(idEmploye, idBonnetier) }
    throw err
  }
  return { ok: true, photoAdoptee: await apresLien(idEmploye, idBonnetier, par) }
}
