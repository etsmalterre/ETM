import { describe, expect, it } from 'vitest'
import { cleAdresse, filDuTricoteur, lieuDeLivraison } from './reception-tricoteur.js'

describe('reception-tricoteur', () => {
  it('reduces an address to street + postcode, case and accents ignored', () => {
    expect(cleAdresse('93 RUE DE MATEL', '42300')).toBe(cleAdresse('93 rue de Matel ', '42 300'))
    expect(cleAdresse('Rue Émile', '1000')).toBe(cleAdresse('rue emile', '1000'))
    expect(cleAdresse('', '42300')).toBe('')
  })

  it('an external knitter without our yarn brings its own; TRM never does', () => {
    expect(filDuTricoteur({ idSousTraitant: 93, nbAffectations: 0 })).toBe(true)
    expect(filDuTricoteur({ idSousTraitant: 93, nbAffectations: 2 })).toBe(false)
    expect(filDuTricoteur({ idSousTraitant: 1, nbAffectations: 0 })).toBe(false)
  })

  const dyers = new Set([9, 6])
  const adresses = [
    { idsous_traitant: 9, adresse1: '93 RUE DE MATEL', cp: '42300' },
    { idsous_traitant: 6, adresse1: '1 rue de Tad', cp: '69000' },
  ]

  it('Chamatex 9155: its « Matel » delivery address is MATEL', () => {
    expect(lieuDeLivraison({ idsous_traitant: 93, adresse1: '93 rue de Matel', cp: '42300' }, dyers, adresses)).toBe(9)
  })

  it('an address of the dyer itself is that dyer', () => {
    expect(lieuDeLivraison({ idsous_traitant: 6, adresse1: 'ailleurs', cp: '1' }, dyers, adresses)).toBe(6)
  })

  it('anywhere else, or ambiguous, is Malterre', () => {
    expect(lieuDeLivraison({ idsous_traitant: 93, adresse1: 'route de St Romain', cp: '07290' }, dyers, adresses)).toBe(0)
    expect(lieuDeLivraison(null, dyers, adresses)).toBe(0)
    const deux = [...adresses, { idsous_traitant: 6, adresse1: '93 rue de Matel', cp: '42300' }]
    expect(lieuDeLivraison({ idsous_traitant: 93, adresse1: '93 rue de Matel', cp: '42300' }, dyers, deux)).toBe(0)
  })
})
