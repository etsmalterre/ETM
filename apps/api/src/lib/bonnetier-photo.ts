/**
 * Square JPEG portrait of a bonnetier, for every screen of the workshop:
 * Production › Prime, Visitage, the atelier phones and the TRS tablet
 * (routes/prime-trm.ts), the OF timelines (routes/of-trm.ts) and the pointage
 * tablet (routes/pointage.ts, through `lst_salarie.id_mps`).
 *
 * WHICH photo (2026-12-05, rules in lib/rh-bonnetier.ts): when a RH fiche is
 * linked to the bonnetier (`rh.employe.idbonnetier`) the fiche decides, its
 * photo or none at all; a bonnetier no fiche is linked to keeps
 * `bonnetier.photo`. That column is read here and never written. When the RH
 * database is not configured or does not answer, `bonnetier.photo` is served
 * rather than break the workshop.
 *
 * A photo changed in RH shows at the next load of any screen: the answer is
 * `no-cache` with an ETag made of the photo's version, so the browser asks
 * again each time and gets a 304 while nothing moved. Every route answers
 * through `repondrePhotoBonnetier`.
 *
 * The stored `bonnetier.photo` are large originals (750–1300 px with EXIF
 * orientation); sharp resizes them to a crisp avatar, the browser's own
 * 1000 px → 44 px downscale is what made them look muddy. Reading that column
 * needs `queryRaw`: `query()` decodes the blob as UTF-8 and returns a string
 * that looks like data (claude_doc/hfsql_odbc.md).
 */
import type { Request, Response } from 'express'
import sharp from 'sharp'
import { queryRaw } from './hfsql-auto.js'
import { ecrirePhotoSiAbsente, lirePhoto, listerFichesBonnetiers, rhConfigure } from './rh-store.js'
import { etagPhoto, sourcePhoto, type LienPhoto, type SourcePhoto } from './rh-bonnetier.js'
import { oublierLiensComptes } from './compte-photo.js'

/** Resized photos, keyed by source, version and size: a photo changed in RH
 *  has a new version, hence a new key, and the old one ages out. */
const cache = new Map<string, Buffer>()
const CACHE_MAX = 200

/** `?size=` of a photo route: 96 by default, clamped to 32–512. */
export function taillePhoto(raw: unknown): number {
  return Math.min(512, Math.max(32, parseInt(String(raw ?? '96'), 10) || 96))
}

// ── Which fiche holds which bonnetier ────────────────────
// One small read of `rh.employe` serves a whole screen of avatars: kept 2 s,
// and dropped at once by every RH write that moves a link or a photo
// (`oublierLiensPhoto`). The 2 s only matter to another API process on the
// same database (dev worktrees). A failed read is remembered for 30 s, so a
// RH database that is down costs one connection timeout, not one per avatar.

const LIENS_MS = 2_000
const LIENS_ECHEC_MS = 30_000
let liens: { expire: number; valeur: Promise<Map<number, LienPhoto> | null> } | null = null

async function liensPhoto(): Promise<Map<number, LienPhoto> | null> {
  if (!rhConfigure()) return null
  const maintenant = Date.now()
  if (liens && maintenant < liens.expire) return liens.valeur
  const entree: NonNullable<typeof liens> = {
    expire: maintenant + LIENS_MS,
    valeur: listerFichesBonnetiers().then(
      (fiches) => new Map(fiches.map((f) => [f.idBonnetier, { idEmploye: f.idEmploye, version: f.photoMaj ? f.photoMaj.getTime() : null }])),
      (err) => {
        console.warn('[bonnetier-photo] RH database out of reach, serving bonnetier.photo:', err instanceof Error ? err.message : err)
        entree.expire = Date.now() + LIENS_ECHEC_MS
        return null
      },
    ),
  }
  liens = entree
  return entree.valeur
}

/** To call after any RH write that moves a link or a fiche's photo. Also
 *  forgets the accounts' links (lib/compte-photo.ts): one call for both. */
export function oublierLiensPhoto(): void {
  liens = null
  oublierLiensComptes()
}

export async function sourcePhotoBonnetier(id: number): Promise<SourcePhoto> {
  return sourcePhoto(id, await liensPhoto())
}

// ── Reading ──────────────────────────────────────────────

/** `bonnetier.photo` as stored; null when there is no readable JPEG. */
async function photoHistorique(id: number): Promise<Buffer | null> {
  const rows = await queryRaw(`SELECT photo FROM bonnetier WHERE IDbonnetier = ${id}`)
  const v = rows[0]?.photo
  const buf = v instanceof ArrayBuffer ? Buffer.from(v) : Buffer.isBuffer(v) ? v : null
  // JPEG magic check: anything else (empty memo, bridge text mangling) → none.
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null
  return buf
}

async function photoDe(id: number, source: SourcePhoto, size: number): Promise<Buffer | null> {
  if (source.origine === 'rh' && source.version === null) return null
  const cacheKey = source.origine === 'rh' ? `r${source.idEmploye}:${source.version}:${size}` : `b${id}:${size}`
  const cached = cache.get(cacheKey)
  if (cached) return cached

  const original = source.origine === 'rh' ? await lirePhoto(source.idEmploye) : await photoHistorique(id)
  if (!original) return null

  let out: Buffer
  try {
    // .rotate() applies the EXIF orientation before the cover-crop.
    out = await sharp(original).rotate().resize(size, size, { fit: 'cover', position: 'centre' }).jpeg({ quality: 85 }).toBuffer()
  } catch (resizeErr) {
    // A photo sharp cannot decode still shows — just unresized.
    console.warn(`[bonnetier-photo] resize failed for bonnetier ${id}:`, resizeErr)
    out = original
  }
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(cacheKey, out)
  return out
}

/** The photo with the source it really came from: a fiche's photo that cannot
 *  be read (RH lost meanwhile) falls back to `bonnetier.photo`. */
async function lirePhotoBonnetier(id: number, source: SourcePhoto, size: number): Promise<{ source: SourcePhoto; photo: Buffer | null }> {
  if (source.origine === 'rh') {
    try {
      return { source, photo: await photoDe(id, source, size) }
    } catch (err) {
      console.warn(`[bonnetier-photo] RH photo unreadable for bonnetier ${id}, serving bonnetier.photo:`, err instanceof Error ? err.message : err)
      source = { origine: 'bonnetier' }
    }
  }
  return { source, photo: await photoDe(id, source, size) }
}

/** null when the bonnetier has no photo. */
export async function photoBonnetier(id: number, size: number): Promise<Buffer | null> {
  return (await lirePhotoBonnetier(id, await sourcePhotoBonnetier(id), size)).photo
}

// ── The HTTP answer of every photo route ─────────────────

/**
 * 200 with the JPEG, 304 when the browser already holds this version, 404
 * when there is no photo (the screens fall back to initials). `private,
 * no-cache`: kept by the browser, asked again at each load, so a photo
 * changed in RH is never hidden behind an old copy.
 */
export async function repondrePhotoBonnetier(req: Request, res: Response, id: number, size: number): Promise<void> {
  res.setHeader('Cache-Control', 'private, no-cache')
  // The apps run on other origins than the API: helmet's same-origin default
  // would block the <img>.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')

  const annoncee = await sourcePhotoBonnetier(id)
  const etag = etagPhoto(annoncee, size)
  if (etag) {
    res.setHeader('ETag', etag)
    // Express compares If-None-Match with the header just set.
    if (req.fresh) {
      res.status(304).end()
      return
    }
  }

  const { source, photo } = await lirePhotoBonnetier(id, annoncee, size)
  const etagServi = photo ? etagPhoto(source, size) : null
  if (!photo || !etagServi) {
    res.removeHeader('ETag')
    res.status(404).json({ error: 'No photo' })
    return
  }
  res.setHeader('ETag', etagServi)
  res.setHeader('Content-Type', 'image/jpeg')
  res.send(photo)
}

// ── A fiche's own photo ──────────────────────────────────

/** What RH stores for a fiche: a 512 px square JPEG, cropped on the subject.
 *  Throws when the bytes are not a readable image. */
export function photoDeFiche(original: Buffer): Promise<Buffer> {
  return sharp(original)
    .rotate()
    .resize(512, 512, { fit: 'cover', position: 'attention' })
    .jpeg({ quality: 85 })
    .toBuffer()
}

/**
 * Linking adopts: a fiche without a photo takes its bonnetier's existing one,
 * treated as an upload, so a link never makes a face disappear from the
 * workshop. That is also how the photos WinDev held enter RH. True when a
 * photo was copied; never over a photo the fiche already has.
 */
export async function adopterPhotoBonnetier(idEmploye: number, idBonnetier: number, par: string): Promise<boolean> {
  if (await lirePhoto(idEmploye)) return false
  const original = await photoHistorique(idBonnetier)
  if (!original) return false
  let jpeg: Buffer
  try {
    jpeg = await photoDeFiche(original)
  } catch (err) {
    console.warn(`[bonnetier-photo] bonnetier ${idBonnetier}: photo not adopted, unreadable:`, err instanceof Error ? err.message : err)
    return false
  }
  const ecrite = await ecrirePhotoSiAbsente(idEmploye, jpeg, par)
  oublierLiensPhoto()
  return ecrite
}
