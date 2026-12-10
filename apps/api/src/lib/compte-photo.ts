/**
 * The photo of an ERP account: the header avatar, « Mon profil » and the
 * Utilisateurs screen of the Console Administration.
 *
 * WHICH photo (2026-12-10, rules in lib/rh-compte.ts): the RH fiche linked to
 * the account (`rh.employe.idutilisateur`) decides, its photo or none; an
 * account no fiche is linked to keeps the photo stored in lib/user-profiles.ts
 * (read-only now). RH not configured or out of reach: the stored photo.
 *
 * Every answer that names a photo (`hasPhoto` / `photoVersion` of
 * /user-profiles, `photoVersion` of /comptes) goes through `photosComptes`, and
 * the photo itself through `repondrePhotoCompte`: `private, no-cache` with an
 * ETag, so a photo changed in RH shows at the next load (a 304 while nothing
 * moved), on the model of lib/bonnetier-photo.ts.
 */
import type { Request, Response } from 'express'
import { getAllUserProfiles, getUserPhotoPath, getUserProfile, type PhotoExt } from './user-profiles.js'
import { lirePhoto, listerFichesComptes, rhConfigure } from './rh-store.js'
import type { LienPhoto } from './rh-bonnetier.js'
import { etagPhotoCompte, sourcePhotoCompte, versionPhotoCompte, type SourcePhotoCompte } from './rh-compte.js'

// ── Which fiche holds which account ──────────────────────
// Same cache as the bonnetiers': 2 s, dropped by every RH write that moves a
// link or a photo (`oublierLiensComptes`, called by `oublierLiensPhoto`); a
// failed read remembered 30 s, so RH down costs one timeout, not one per avatar.

const LIENS_MS = 2_000
const LIENS_ECHEC_MS = 30_000
let liens: { expire: number; valeur: Promise<Map<number, LienPhoto> | null> } | null = null

async function liensComptes(): Promise<Map<number, LienPhoto> | null> {
  if (!rhConfigure()) return null
  const maintenant = Date.now()
  if (liens && maintenant < liens.expire) return liens.valeur
  const entree: NonNullable<typeof liens> = {
    expire: maintenant + LIENS_MS,
    valeur: listerFichesComptes().then(
      (fiches) => new Map(fiches.map((f) => [f.idUtilisateur, { idEmploye: f.idEmploye, version: f.photoMaj ? f.photoMaj.getTime() : null }])),
      (err) => {
        console.warn('[compte-photo] RH database out of reach, serving the stored photos:', err instanceof Error ? err.message : err)
        entree.expire = Date.now() + LIENS_ECHEC_MS
        return null
      },
    ),
  }
  liens = entree
  return entree.valeur
}

/** To call after any RH write that moves a link or a fiche's photo. */
export function oublierLiensComptes(): void {
  liens = null
}

/** One account's source, for its own answers. */
export async function sourcePhotoDuCompte(id: number): Promise<SourcePhotoCompte> {
  const [l, profil] = await Promise.all([liensComptes(), getUserProfile(id)])
  return sourcePhotoCompte(id, l, profil.photo?.updatedAt ?? null)
}

/** For a list: account id → `photoVersion` (null = no photo), one RH read. */
export async function photosComptes(): Promise<(id: number) => number | null> {
  const [l, profils] = await Promise.all([liensComptes(), getAllUserProfiles()])
  return (id) => versionPhotoCompte(sourcePhotoCompte(id, l, profils[id]?.photo?.updatedAt ?? null))
}

/** `hasPhoto` / `photoVersion` of one account's profile answer. */
export async function champsPhotoCompte(id: number): Promise<{ hasPhoto: boolean; photoVersion: number | null }> {
  const v = versionPhotoCompte(await sourcePhotoDuCompte(id))
  return { hasPhoto: v !== null, photoVersion: v }
}

// ── The HTTP answer ──────────────────────────────────────

const EXT_TO_MIME: Record<PhotoExt, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
}

function sansPhoto(res: Response): void {
  res.removeHeader('ETag')
  res.status(404).json({ error: 'No photo' })
}

/** 200 with the image, 304 when the browser holds this version, 404 when the
 *  account has no photo (the screens fall back to initials). */
export async function repondrePhotoCompte(req: Request, res: Response, id: number): Promise<void> {
  res.setHeader('Cache-Control', 'private, no-cache')
  res.setHeader('Content-Disposition', 'inline')
  // The apps run on other origins than the API: helmet's same-origin default
  // would block the <img>.
  res.removeHeader('X-Frame-Options')
  res.removeHeader('Content-Security-Policy')
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')

  let source = await sourcePhotoDuCompte(id)
  const etag = etagPhotoCompte(source)
  if (!etag) {
    sansPhoto(res)
    return
  }
  res.setHeader('ETag', etag)
  // Express compares If-None-Match with the header just set.
  if (req.fresh) {
    res.status(304).end()
    return
  }

  if (source.origine === 'rh') {
    try {
      const photo = await lirePhoto(source.idEmploye)
      if (!photo) {
        sansPhoto(res)
        return
      }
      res.setHeader('Content-Type', 'image/jpeg')
      res.end(photo)
      return
    } catch (err) {
      // RH lost since the links were read: the stored photo, never a break.
      console.warn(`[compte-photo] RH photo unreadable for account ${id}, serving the stored one:`, err instanceof Error ? err.message : err)
      const profil = await getUserProfile(id)
      source = { origine: 'profil', version: profil.photo?.updatedAt ?? null }
    }
  }

  const fichier = await getUserPhotoPath(id)
  const etagServi = etagPhotoCompte(source)
  if (!fichier || !etagServi) {
    sansPhoto(res)
    return
  }
  res.setHeader('ETag', etagServi)
  res.setHeader('Content-Type', EXT_TO_MIME[fichier.ext])
  res.sendFile(fichier.path, (err) => {
    if (err && !res.headersSent) sansPhoto(res)
  })
}
