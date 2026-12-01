import { describe, expect, it } from 'vitest'
import { joursRetard } from './relance-retard-sst.js'

// Order 9120 (MATEL): délai Friday 27/11/2026, relanced Tuesday 01/12 at 08:09.
describe('joursRetard', () => {
  it('the bar starts on the day we relanced: today grey', () => {
    expect(joursRetard('2026-11-27', ['2026-12-01'], '2026-12-01')).toEqual({
      jours: [{ jour: '2026-12-01', du: false }],
      prochaine: '2026-12-02',
    })
  })

  it('the next working day without a new délai is red', () => {
    expect(joursRetard('2026-11-27', ['2026-12-01'], '2026-12-02').jours).toEqual([
      { jour: '2026-12-01', du: false },
      { jour: '2026-12-02', du: true },
    ])
  })

  it('a new relance restarts the bar', () => {
    expect(joursRetard('2026-11-27', ['2026-12-01', '2026-12-02'], '2026-12-02')).toEqual({
      jours: [{ jour: '2026-12-02', du: false }],
      prochaine: '2026-12-03',
    })
  })

  it('never chased: from the day after the délai, every day red', () => {
    expect(joursRetard('2026-11-27', ['2026-11-20'], '2026-12-01')).toEqual({
      jours: [{ jour: '2026-11-30', du: true }, { jour: '2026-12-01', du: true }],
      prochaine: '2026-11-27',
    })
  })
})
