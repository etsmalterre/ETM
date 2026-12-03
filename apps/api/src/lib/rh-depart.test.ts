import { describe, expect, it } from 'vitest'
import { aujourdhuiParis, estArchive, refusDepart } from './rh-depart.js'

describe('archivage d’un employé', () => {
  const aujourdhui = '2026-12-03'

  it('keeps a fiche without a departure date among the active ones', () => {
    expect(estArchive(null, aujourdhui)).toBe(false)
    expect(estArchive(undefined, aujourdhui)).toBe(false)
    expect(estArchive('', aujourdhui)).toBe(false)
  })

  it('keeps a departure still to come active until the day comes', () => {
    expect(estArchive('2026-12-04', aujourdhui)).toBe(false)
    expect(estArchive('2027-01-31', aujourdhui)).toBe(false)
  })

  it('archives from the departure day on', () => {
    expect(estArchive('2026-12-03', aujourdhui)).toBe(true)
    expect(estArchive('2026-12-02', aujourdhui)).toBe(true)
    expect(estArchive('2019-06-30', aujourdhui)).toBe(true)
  })
})

describe('aujourd’hui à Paris', () => {
  it('is the French date, not the UTC one, around midnight', () => {
    // 23:30 UTC on the 2nd is already the 3rd in Paris (winter, UTC+1).
    expect(aujourdhuiParis(new Date('2026-12-02T23:30:00Z'))).toBe('2026-12-03')
    // 22:30 UTC on 30 June is already 1 July in Paris (summer, UTC+2).
    expect(aujourdhuiParis(new Date('2026-06-30T22:30:00Z'))).toBe('2026-07-01')
    expect(aujourdhuiParis(new Date('2026-12-03T12:00:00Z'))).toBe('2026-12-03')
  })
})

describe('date de départ refusée', () => {
  it('refuses a departure before the hire date', () => {
    expect(refusDepart('2020-03-01', '2020-02-29')).toBe('depart_avant_embauche')
  })

  it('accepts the hire day itself, a later day, and a cleared date', () => {
    expect(refusDepart('2020-03-01', '2020-03-01')).toBeNull()
    expect(refusDepart('2020-03-01', '2026-11-26')).toBeNull()
    expect(refusDepart('2020-03-01', null)).toBeNull()
  })

  it('has nothing to compare without a hire date', () => {
    expect(refusDepart(null, '2026-11-26')).toBeNull()
  })
})
