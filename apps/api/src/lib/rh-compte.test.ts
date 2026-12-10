import { describe, expect, it } from 'vitest'
import type { LienPhoto } from './rh-bonnetier.js'
import { etagPhotoCompte, messageRefusCompte, sourcePhotoCompte, versionPhotoCompte } from './rh-compte.js'

describe('which photo an account shows', () => {
  const liens = new Map<number, LienPhoto>([
    [12, { idEmploye: 2, version: 1_765_300_000_000 }],
    [4, { idEmploye: 1, version: null }],
  ])

  it('lets the linked fiche decide, its photo or none, whatever was stored', () => {
    expect(sourcePhotoCompte(12, liens, 1_700_000_000_000)).toEqual({ origine: 'rh', idEmploye: 2, version: 1_765_300_000_000 })
    expect(sourcePhotoCompte(4, liens, 1_700_000_000_000)).toEqual({ origine: 'rh', idEmploye: 1, version: null })
  })

  it('keeps the stored photo when no fiche is linked, and when RH is out of reach', () => {
    expect(sourcePhotoCompte(7, liens, 1_700_000_000_000)).toEqual({ origine: 'profil', version: 1_700_000_000_000 })
    expect(sourcePhotoCompte(12, null, 1_700_000_000_000)).toEqual({ origine: 'profil', version: 1_700_000_000_000 })
    expect(sourcePhotoCompte(7, liens, null)).toEqual({ origine: 'profil', version: null })
  })
})

describe('photoVersion of an account', () => {
  it('is null without a photo, on either side', () => {
    expect(versionPhotoCompte({ origine: 'rh', idEmploye: 1, version: null })).toBeNull()
    expect(versionPhotoCompte({ origine: 'profil', version: null })).toBeNull()
  })

  it('changes when the photo changes in RH', () => {
    const a = versionPhotoCompte({ origine: 'rh', idEmploye: 1, version: 1_765_300_000_000 })
    const b = versionPhotoCompte({ origine: 'rh', idEmploye: 1, version: 1_765_300_000_001 })
    expect(a).not.toBeNull()
    expect(a).not.toBe(b)
  })

  it('never gives the stored photo’s version to a fiche’s photo of the same date', () => {
    const t = 1_765_300_000_000
    expect(versionPhotoCompte({ origine: 'rh', idEmploye: 1, version: t })).not.toBe(versionPhotoCompte({ origine: 'profil', version: t }))
  })
})

describe('ETag of an account photo', () => {
  it('is absent without a photo', () => {
    expect(etagPhotoCompte({ origine: 'rh', idEmploye: 1, version: null })).toBeNull()
    expect(etagPhotoCompte({ origine: 'profil', version: null })).toBeNull()
  })

  it('changes with the photo and with who decides, and names no fiche', () => {
    const t = 1_765_300_000_000
    const rh = etagPhotoCompte({ origine: 'rh', idEmploye: 987_654, version: t })!
    expect(rh).not.toBe(etagPhotoCompte({ origine: 'rh', idEmploye: 987_654, version: t + 1 }))
    expect(rh).not.toBe(etagPhotoCompte({ origine: 'profil', version: t }))
    expect(rh).toMatch(/^"[a-z0-9]+"$/)
    expect(rh).not.toContain('987654')
  })
})

describe('a link to an account refused', () => {
  it('names the fiche that holds it', () => {
    expect(messageRefusCompte({ code: 'compte_deja_lie', fiche: { id: 2, nom: 'Laetitia Tellier' } }))
      .toBe('Ce compte est déjà lié à la fiche de Laetitia Tellier.')
    expect(messageRefusCompte({ code: 'compte_inconnu' })).toBe('Ce compte n’existe pas.')
  })
})
