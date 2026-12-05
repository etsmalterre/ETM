import { describe, expect, it } from 'vitest'
import {
  etagPhoto,
  messageRefusLien,
  plierNom,
  proposerLiens,
  sourcePhoto,
  type BonnetierALier,
  type FicheALier,
  type LienPhoto,
} from './rh-bonnetier.js'

const fiche = (id: number, prenom: string, nom = '', extra: Partial<FicheALier> = {}): FicheALier =>
  ({ id, prenom, nom, societe: 'trm', idbonnetier: null, ...extra })
const bonnetier = (id: number, prenom: string, nom = '', archive = 0): BonnetierALier => ({ id, prenom, nom, archive })

describe('which photo a bonnetier shows', () => {
  const liens = new Map<number, LienPhoto>([
    [30, { idEmploye: 4, version: 1_764_900_000_000 }],
    [15, { idEmploye: 7, version: null }],
  ])

  it('lets the linked fiche decide, photo or not', () => {
    expect(sourcePhoto(30, liens)).toEqual({ origine: 'rh', idEmploye: 4, version: 1_764_900_000_000 })
    expect(sourcePhoto(15, liens)).toEqual({ origine: 'rh', idEmploye: 7, version: null })
  })

  it('keeps bonnetier.photo when no fiche is linked, and when RH is out of reach', () => {
    expect(sourcePhoto(2, liens)).toEqual({ origine: 'bonnetier' })
    expect(sourcePhoto(30, null)).toEqual({ origine: 'bonnetier' })
  })
})

describe('ETag of a photo answer', () => {
  const rh = (version: number | null) => ({ origine: 'rh' as const, idEmploye: 4, version })

  it('changes when the photo changes in RH', () => {
    expect(etagPhoto(rh(1_764_900_000_000), 96)).not.toBe(etagPhoto(rh(1_764_900_000_001), 96))
    expect(etagPhoto(rh(1_764_900_000_000), 96)).toBe(etagPhoto(rh(1_764_900_000_000), 96))
  })

  it('changes with the size asked', () => {
    expect(etagPhoto(rh(1_764_900_000_000), 96)).not.toBe(etagPhoto(rh(1_764_900_000_000), 132))
    expect(etagPhoto({ origine: 'bonnetier' }, 96)).not.toBe(etagPhoto({ origine: 'bonnetier' }, 132))
  })

  it('changes when a link is made or removed', () => {
    expect(etagPhoto(rh(1_764_900_000_000), 96)).not.toBe(etagPhoto({ origine: 'bonnetier' }, 96))
  })

  it('is absent when the linked fiche has no photo', () => {
    expect(etagPhoto(rh(null), 96)).toBeNull()
  })

  it('is a quoted string and names no fiche', () => {
    const tag = etagPhoto({ origine: 'rh', idEmploye: 987_654, version: 1_764_900_000_000 }, 96)!
    expect(tag).toMatch(/^"[a-z0-9-]+"$/)
    expect(tag).not.toContain('987654')
  })
})

describe('linking fiches to bonnetiers by name', () => {
  it('folds accents, case and spaces', () => {
    expect(plierNom('  Anaïs ')).toBe('anais')
    expect(plierNom('ANGÉLIQUE')).toBe('angelique')
    expect(plierNom('Jean   Pierre')).toBe('jean pierre')
  })

  it('links a first name to the one active bonnetier who bears it', () => {
    const r = proposerLiens(
      [fiche(1, 'Anais'), fiche(2, 'Angelique')],
      [bonnetier(22, 'Anaïs', 'DUPONT'), bonnetier(24, 'ANGÉLIQUE', 'MARTIN'), bonnetier(3, 'Paul', 'DURAND')],
    )
    expect(r.liens.map((l) => [l.fiche.id, l.bonnetier.id])).toEqual([[1, 22], [2, 24]])
    expect(r.sansLien).toEqual([])
  })

  it('compares the surname when both sides have one', () => {
    const bonnetiers = [bonnetier(30, 'Marie', 'BOURSIER'), bonnetier(31, 'Marie', 'LEROY')]
    const r = proposerLiens([fiche(1, 'Marie', 'Boursier'), fiche(2, 'Marie', 'Petit'), fiche(3, 'Marie')], bonnetiers)
    expect(r.liens.map((l) => [l.fiche.id, l.bonnetier.id])).toEqual([[1, 30]])
    expect(r.sansLien.map((s) => [s.fiche.id, s.raison])).toEqual([[2, 'aucun'], [3, 'plusieurs']])
  })

  it('never guesses a nickname', () => {
    const r = proposerLiens([fiche(1, 'Nico')], [bonnetier(16, 'Nicolas', 'MOREL')])
    expect(r.liens).toEqual([])
    expect(r.sansLien).toEqual([{ fiche: fiche(1, 'Nico'), raison: 'aucun' }])
  })

  it('ignores an archived bonnetier, even as the only homonym', () => {
    const r = proposerLiens([fiche(1, 'Olivier')], [bonnetier(19, 'Olivier', 'PETIT'), bonnetier(5, 'Olivier', 'ANCIEN', 1)])
    expect(r.liens.map((l) => l.bonnetier.id)).toEqual([19])
    expect(proposerLiens([fiche(1, 'Olivier')], [bonnetier(5, 'Olivier', 'ANCIEN', 1)]).sansLien[0].raison).toBe('aucun')
  })

  it('leaves alone a fiche already linked, and an ETS Malterre fiche', () => {
    const r = proposerLiens(
      [fiche(1, 'Mickael', '', { idbonnetier: 15 }), fiche(2, 'Olivier', '', { societe: 'etm' })],
      [bonnetier(15, 'Mickaël'), bonnetier(19, 'Olivier')],
    )
    expect(r).toEqual({ liens: [], sansLien: [] })
  })

  it('refuses a bonnetier another fiche already holds', () => {
    const r = proposerLiens(
      [fiche(1, 'Marie', 'Boursier', { idbonnetier: 30 }), fiche(2, 'Marie')],
      [bonnetier(30, 'Marie', 'BOURSIER')],
    )
    expect(r.liens).toEqual([])
    expect(r.sansLien).toMatchObject([{ raison: 'deja_lie', idFiche: 1 }])
  })

  it('refuses both when two fiches without a link claim the same bonnetier', () => {
    const r = proposerLiens([fiche(1, 'Marie'), fiche(2, 'marie')], [bonnetier(30, 'Marie', 'BOURSIER')])
    expect(r.liens).toEqual([])
    expect(r.sansLien.map((s) => [s.fiche.id, s.raison])).toEqual([[1, 'dispute'], [2, 'dispute']])
  })
})

describe('a link refused', () => {
  it('names the fiche that holds the bonnetier', () => {
    expect(messageRefusLien({ code: 'bonnetier_deja_lie', fiche: { id: 4, nom: 'Marie Boursier' } }))
      .toBe('Ce bonnetier est déjà lié à la fiche de Marie Boursier.')
    expect(messageRefusLien({ code: 'bonnetier_inconnu' })).toBe('Ce bonnetier n’existe pas.')
  })
})
