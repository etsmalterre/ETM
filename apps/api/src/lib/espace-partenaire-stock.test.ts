import { describe, expect, it } from 'vitest'
import { etatRouleau } from './espace-partenaire-stock.js'

describe('a finished roll in the partner’s stock', () => {
  it('reads its état as the partner does: Malterre’s « attente de décision » and no état are « en contrôle »', () => {
    expect(etatRouleau(1)).toBe('en_controle')
    expect(etatRouleau(2)).toBe('en_reprise')
    expect(etatRouleau(3)).toBe('valide')
    expect(etatRouleau(5)).toBe('en_controle')
    expect(etatRouleau(0)).toBe('en_controle')
    expect(etatRouleau(null)).toBe('en_controle')
  })
})
