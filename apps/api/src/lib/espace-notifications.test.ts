import { describe, expect, it } from 'vitest'
import { detailChangement, NOTIFICATIONS } from './espace-notifications.js'

describe('espace client notifications', () => {
  const avant = { commandes: true, expeditions: false, factures: true }

  it('journals only what changed, in a fixed order', () => {
    expect(detailChangement(avant, { factures: false, expeditions: true })).toBe('expeditions oui, factures non')
  })

  it('says nothing when the choice is the same, or absent', () => {
    expect(detailChangement(avant, { commandes: true })).toBe('')
    expect(detailChangement(avant, {})).toBe('')
  })

  it('offers only the three ticks ETM reads for a client mail', () => {
    expect([...NOTIFICATIONS]).toEqual(['commandes', 'expeditions', 'factures'])
  })
})
