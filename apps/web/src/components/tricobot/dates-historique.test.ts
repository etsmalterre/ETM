import { describe, expect, it } from 'vitest'
import { groupesParJour, quand } from './dates-historique'

const maintenant = new Date(2026, 11, 22, 9, 0)
const le = (j: number, h: number) => new Date(2026, 11, j, h, 5).toISOString()

describe('groupesParJour', () => {
  it('groups by calendar day, not by 24 hours', () => {
    const g = groupesParJour([22, 21, 18, 1].map((j) => ({ modifieLe: le(j, 23) })), maintenant)
    expect(g.map((x) => x.titre)).toEqual(['Aujourd’hui', 'Hier', 'Ces 7 derniers jours', 'Ces 30 derniers jours'])
  })
})

describe('quand', () => {
  it('gives the hour when it is recent, the day otherwise', () => {
    expect(quand(le(21, 8), maintenant)).toBe('08:05')
    expect(quand(le(3, 8), maintenant)).toBe('03/12/2026')
  })
})
