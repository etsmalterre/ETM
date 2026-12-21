import { describe, expect, it } from 'vitest'
import { colorisEcruDeBase } from './ecru-de-base.js'

const E329 = [
  { id: 1551, reference: 'ecru/ecru' },
  { id: 1552, reference: 'gris8985/ecru' },
  { id: 1599, reference: 'gris8985/gris8985' },
  { id: 1750, reference: 'grisMC9626/ecru' },
]

describe('colorisEcruDeBase', () => {
  it('takes the fiche when no coloris is named « ecru » (329B, order 3969, LIVA #1469)', () => {
    expect(colorisEcruDeBase(E329, 1551)).toEqual([1551])
  })
  it('keeps the coloris named « ecru », whatever the fiche says', () => {
    const c = [{ id: 1161, reference: 'ecru' }, { id: 125, reference: 'gris8985' }]
    expect(colorisEcruDeBase(c, 1161)).toEqual([1161])
    expect(colorisEcruDeBase(c, 125)).toEqual([1161])
    expect(colorisEcruDeBase(c, 0)).toEqual([1161])
  })
  it('says nothing without a fiche, or with the coloris of another écru', () => {
    expect(colorisEcruDeBase(E329, 0)).toEqual([])
    expect(colorisEcruDeBase(E329, 1161)).toEqual([])
  })
})
