// A RH fiche linked to its ERP account: the pure rules (2026-12-10).
//
// Vincent: the photo put in RH is the users' photo, managed there only. The
// link is `rh.employe.idutilisateur` (unique since migration slot 13 of
// lib/rh-store.ts), set on the fiche's « Compte » field, at most one fiche per
// account. The same rule as the bonnetiers (lib/rh-bonnetier.ts):
//   - a fiche is linked to the account: the FICHE decides, its photo or none
//     at all (a photo removed in RH is gone from the header and Utilisateurs);
//   - no fiche is linked: the photo stored in lib/user-profiles.ts, as before.
//     That store is read-only since then: nothing writes a photo there.
//   - RH not configured or out of reach: the stored photo, never a break.
// The reading and the HTTP answer are in lib/compte-photo.ts, the link's
// checks in lib/rh-compte-lien.ts. Nothing here touches a database.

import type { LienPhoto } from './rh-bonnetier.js'

export type SourcePhotoCompte =
  /** A fiche is linked: `version` is its `photo_maj` in ms, null = no photo. */
  | { origine: 'rh'; idEmploye: number; version: number | null }
  /** No fiche linked (or RH out of reach): the stored profile photo,
   *  `version` its `updatedAt`, null = none. */
  | { origine: 'profil'; version: number | null }

/**
 * Which photo an account shows. `liens` = account id → its fiche, null when RH
 * could not be read; `stockee` = the stored photo's `updatedAt`, or null.
 */
export function sourcePhotoCompte(
  idUtilisateur: number,
  liens: ReadonlyMap<number, LienPhoto> | null,
  stockee: number | null,
): SourcePhotoCompte {
  const lien = liens?.get(idUtilisateur)
  return lien ? { origine: 'rh', idEmploye: lien.idEmploye, version: lien.version } : { origine: 'profil', version: stockee }
}

/**
 * The `photoVersion` every answer carries (`?v=` of the photo URL): null when
 * there is no photo. Negative for a fiche's photo, so a link made or removed
 * never hands back the version of the other source.
 */
export function versionPhotoCompte(source: SourcePhotoCompte): number | null {
  if (source.version === null) return null
  return source.origine === 'rh' ? -source.version : source.version
}

/** The ETag of a photo answer, null when there is no photo. No id in it. */
export function etagPhotoCompte(source: SourcePhotoCompte): string | null {
  if (source.version === null) return null
  return `"${source.origine === 'rh' ? 'r' : 'p'}${source.version.toString(36)}"`
}

// ── A link refused ───────────────────────────────────────

export type RefusCompte =
  | { code: 'compte_inconnu' }
  | { code: 'compte_deja_lie'; fiche: { id: number; nom: string } }

export function messageRefusCompte(refus: RefusCompte): string {
  return refus.code === 'compte_inconnu'
    ? 'Ce compte n’existe pas.'
    : `Ce compte est déjà lié à la fiche de ${refus.fiche.nom}.`
}
