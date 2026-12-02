import { describe, expect, it } from 'vitest'
import { assemblerNotesTricoteur, texteDefautEcru } from './notes-tricoteur.js'

describe('texteDefautEcru', () => {
  it('prefers the visitage description', () => {
    expect(texteDefautEcru({ description: ' Maille 1m - 3m ', type_defaut: 'Maille', taille_cm: 0, nombre: 0 })).toBe('Maille 1m - 3m')
  })
  it('falls back to the type with its count or its length', () => {
    expect(texteDefautEcru({ description: null, type_defaut: 'Trou', taille_cm: 0, nombre: 2 })).toBe('Trou ×2')
    expect(texteDefautEcru({ description: '', type_defaut: 'Maille', taille_cm: 25, nombre: 0 })).toBe('Maille 25 cm')
    expect(texteDefautEcru({ description: null, type_defaut: 'Tache', taille_cm: null, nombre: 1 })).toBe('Tache')
  })
})

describe('assemblerNotesTricoteur', () => {
  it('reads one piece as is (order 3905, roll 3611/4)', () => {
    expect(assemblerNotesTricoteur([{ numero: '3611/4', observations: 'Leger trous a 10m', defauts: [] }])).toEqual({
      observations_tricoteur: 'Leger trous a 10m',
      defauts_tricoteur: null,
    })
  })
  it('lists one piece’s defects one per line', () => {
    expect(assemblerNotesTricoteur([{ numero: '3611/4', observations: ' ', defauts: ['Trou ×2', 'Maille 25 cm'] }])).toEqual({
      observations_tricoteur: null,
      defauts_tricoteur: 'Trou ×2\nMaille 25 cm',
    })
  })
  it('names the piece when the roll merges several', () => {
    expect(assemblerNotesTricoteur([
      { numero: '3510/11', observations: '1 volard a 10m', defauts: ['Trou ×2'] },
      { numero: '3510/2', observations: null, defauts: [] },
      { numero: '3510/3', observations: 'Fin de lot', defauts: ['Tache', 'Maille 25 cm'] },
    ])).toEqual({
      observations_tricoteur: '3510/11 : 1 volard a 10m\n3510/3 : Fin de lot',
      defauts_tricoteur: '3510/11 : Trou ×2\n3510/3 : Tache, Maille 25 cm',
    })
  })
  it('says nothing when the pieces say nothing', () => {
    expect(assemblerNotesTricoteur([{ numero: '1/1', observations: null, defauts: [] }])).toEqual({
      observations_tricoteur: null,
      defauts_tricoteur: null,
    })
  })
})
