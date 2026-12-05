// A RH fiche linked to its bonnetier: the pure rules (2026-12-05).
//
// Vincent: « RH est l'endroit où je charge ou change une photo » and it then
// shows everywhere in the workshop. The link is `rh.employe.idbonnetier`
// (migration slot 11 of lib/rh-store.ts), at most one fiche per bonnetier.
//
// Which photo a bonnetier shows:
//   - a fiche is linked to it: the FICHE decides, its photo or none at all (a
//     photo removed in RH is gone everywhere);
//   - no fiche is linked: `mps.bonnetier.photo`, as before (the bonnetiers who
//     left, kept for the Prime and Visitage history). That column is never
//     written any more.
// The reading and the HTTP answer are in lib/bonnetier-photo.ts, the link's
// writers in lib/rh-bonnetier-lien.ts. Nothing here touches a database.

// ── Which photo ──────────────────────────────────────────

export type SourcePhoto =
  /** A fiche is linked: `version` is its `photo_maj` in ms, null = no photo. */
  | { origine: 'rh'; idEmploye: number; version: number | null }
  /** No fiche linked (or the RH database is out of reach): `bonnetier.photo`. */
  | { origine: 'bonnetier' }

export interface LienPhoto {
  idEmploye: number
  /** `photo_maj` in ms, null = the fiche has no photo. */
  version: number | null
}

/** `liens` = bonnetier id → its fiche; null when RH could not be read. */
export function sourcePhoto(idBonnetier: number, liens: ReadonlyMap<number, LienPhoto> | null): SourcePhoto {
  const lien = liens?.get(idBonnetier)
  return lien ? { origine: 'rh', idEmploye: lien.idEmploye, version: lien.version } : { origine: 'bonnetier' }
}

/**
 * The ETag of a photo answer, null when the source says there is no photo.
 * It changes with the photo (the fiche's `photo_maj`), with who decides (a
 * link made or removed) and with the size asked. `bonnetier.photo` is never
 * written, hence its constant tag. No id in it: the URL already names the
 * bonnetier, and a fiche id is nobody's business in the workshop.
 */
export function etagPhoto(source: SourcePhoto, size: number): string | null {
  if (source.origine === 'bonnetier') return `"b-${size}"`
  return source.version === null ? null : `"r${source.version.toString(36)}-${size}"`
}

// ── Linking by name (the one-shot script) ────────────────

/** Accents, case and repeated spaces ignored. */
export function plierNom(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

export interface FicheALier {
  id: number
  prenom: string
  nom: string
  societe: string
  idbonnetier: number | null
}

export interface BonnetierALier {
  id: number
  prenom: string
  nom: string
  /** Truthy = archived. */
  archive: number | boolean
}

export type SansLien<F extends FicheALier = FicheALier, B extends BonnetierALier = BonnetierALier> =
  | { fiche: F; raison: 'aucun' }
  | { fiche: F; raison: 'plusieurs'; candidats: B[] }
  /** The one bonnetier of that name already belongs to another fiche. */
  | { fiche: F; raison: 'deja_lie'; bonnetier: B; idFiche: number }
  /** Several fiches without a link point at the same bonnetier. */
  | { fiche: F; raison: 'dispute'; bonnetier: B }

export interface PropositionLiens<F extends FicheALier = FicheALier, B extends BonnetierALier = BonnetierALier> {
  liens: { fiche: F; bonnetier: B }[]
  sansLien: SansLien<F, B>[]
}

/**
 * For each Tricotage Malterre fiche without a link: the bonnetier of the same
 * first name (and the same surname when BOTH have one), when exactly ONE
 * bonnetier who is not archived matches and no fiche holds it. Anything less
 * sure is left to a person, with the reason.
 */
export function proposerLiens<F extends FicheALier, B extends BonnetierALier>(fiches: F[], bonnetiers: B[]): PropositionLiens<F, B> {
  const tenus = new Map<number, number>()
  for (const f of fiches) if (f.idbonnetier) tenus.set(f.idbonnetier, f.id)
  const actifs = bonnetiers.filter((b) => !b.archive)

  const candidats: { fiche: F; bonnetier: B }[] = []
  const sansLien: SansLien<F, B>[] = []
  for (const fiche of fiches) {
    if (fiche.societe !== 'trm' || fiche.idbonnetier) continue
    const prenom = plierNom(fiche.prenom)
    const nom = plierNom(fiche.nom)
    const memes = actifs.filter((b) => {
      if (!prenom || plierNom(b.prenom) !== prenom) return false
      const nomB = plierNom(b.nom)
      return !nom || !nomB || nomB === nom
    })
    if (memes.length === 0) sansLien.push({ fiche, raison: 'aucun' })
    else if (memes.length > 1) sansLien.push({ fiche, raison: 'plusieurs', candidats: memes })
    else if (tenus.has(memes[0].id)) sansLien.push({ fiche, raison: 'deja_lie', bonnetier: memes[0], idFiche: tenus.get(memes[0].id)! })
    else candidats.push({ fiche, bonnetier: memes[0] })
  }

  const demandes = new Map<number, number>()
  for (const c of candidats) demandes.set(c.bonnetier.id, (demandes.get(c.bonnetier.id) ?? 0) + 1)
  const liens: { fiche: F; bonnetier: B }[] = []
  for (const c of candidats) {
    if (demandes.get(c.bonnetier.id) === 1) liens.push(c)
    else sansLien.push({ fiche: c.fiche, raison: 'dispute', bonnetier: c.bonnetier })
  }
  return { liens, sansLien }
}

// ── A link refused ───────────────────────────────────────

export type RefusLien =
  | { code: 'bonnetier_inconnu' }
  | { code: 'bonnetier_deja_lie'; fiche: { id: number; nom: string } }

export function messageRefusLien(refus: RefusLien): string {
  return refus.code === 'bonnetier_inconnu'
    ? 'Ce bonnetier n’existe pas.'
    : `Ce bonnetier est déjà lié à la fiche de ${refus.fiche.nom}.`
}
