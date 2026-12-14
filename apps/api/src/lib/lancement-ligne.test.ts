import { describe, expect, it } from 'vitest'
import { leveeParLancement } from './lancement-ligne.js'

describe('leveeParLancement', () => {
  it('ends the plan of the step launched', () => {
    expect(leveeParLancement('fil', 'fil')).toBe(true)
    expect(leveeParLancement('tricotage', 'tricotage')).toBe(true)
    expect(leveeParLancement('ennoblissement', 'ennoblissement')).toBe(true)
  })

  // Order 3959 (2026-12-14): « Commander le fil le 30/11 » survived the knitting order and came back
  // as the line's red reason once the pieces were knitted.
  it('ends the plan of an earlier step', () => {
    expect(leveeParLancement('fil', 'tricotage')).toBe(true)
    expect(leveeParLancement('fil', 'ennoblissement')).toBe(true)
    expect(leveeParLancement('tricotage', 'ennoblissement')).toBe(true)
  })

  it('keeps the plan of a later step', () => {
    expect(leveeParLancement('tricotage', 'fil')).toBe(false)
    expect(leveeParLancement('ennoblissement', 'fil')).toBe(false)
    expect(leveeParLancement('ennoblissement', 'tricotage')).toBe(false)
  })

  it('ends a date without a step', () => {
    expect(leveeParLancement(null, 'fil')).toBe(true)
  })
})
