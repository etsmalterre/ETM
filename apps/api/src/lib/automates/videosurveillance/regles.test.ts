import { describe, expect, it } from 'vitest'
import { calculerCible, conforme, coupeeALaMain, detectionsActives, lundiParis, plagesJours, tableFixe, tablesCibles, type Poste } from './regles.js'
import { indexHeure, plagesLisibles, semaineDepuisLundi } from '../../reolink.js'
import { msHeureParis } from '../../pointage-etat.js'

const h = (jour: string, heure: number, mi = 0) => msHeureParis(+jour.slice(0, 4), +jour.slice(5, 7), +jour.slice(8, 10), heure, mi)
const poste = (jour: string, debut: number, finJour: string, fin: number): Poste => ({ debutMs: h(jour, debut), finMs: h(finJour, fin) })

// Week of Monday 2026-10-05 … Sunday 2026-10-11, next week from 2026-10-12.
const semaineType: Poste[] = [
  poste('2026-10-05', 5, '2026-10-05', 13),
  poste('2026-10-05', 13, '2026-10-05', 21),
  poste('2026-10-06', 5, '2026-10-06', 13),
  poste('2026-10-06', 21, '2026-10-07', 5), // one night shift, Tue → Wed
  // next week planned too (one shift is enough to count as planned)
  poste('2026-10-12', 5, '2026-10-12', 13),
]

describe('tableFixe', () => {
  it('is the NVR schedule of before the automate: Fri 18h → Mon 05h', () => {
    expect(plagesLisibles(tableFixe())).toEqual(['ven. 18h → lun. 05h'])
  })
})

describe('plagesLisibles', () => {
  it('reads a table Monday first, with the Sunday → Monday run kept whole', () => {
    const t = Array(168).fill('0')
    t[indexHeure(3, 10)] = '1'
    t[indexHeure(3, 11)] = '1'
    for (let x = 22; x < 24; x++) t[indexHeure(7, x)] = '1'
    for (let x = 0; x < 3; x++) t[indexHeure(1, x)] = '1'
    expect(plagesLisibles(t.join(''))).toEqual(['mer. 10h → mer. 12h', 'dim. 22h → lun. 03h'])
  })

  it('handles empty and full tables', () => {
    expect(plagesLisibles('0'.repeat(168))).toEqual([])
    expect(plagesLisibles('1'.repeat(168))).toEqual(['toute la semaine'])
  })
})

describe('lundiParis', () => {
  it('gives the Monday of the ISO week, Sunday included', () => {
    expect(lundiParis(h('2026-10-11', 23, 30))).toBe('2026-10-05')
    expect(lundiParis(h('2026-10-12', 0, 30))).toBe('2026-10-12')
  })
})

describe('calculerCible', () => {
  const now = h('2026-10-05', 0, 20) // Monday 00:20

  it('disarms shifts with one hour of margin, arms the rest', () => {
    const { table, semainesNonPlanifiees } = calculerCible(semaineType, now)
    expect(semainesNonPlanifiees).toEqual([])
    const lin = semaineDepuisLundi(table)
    // Monday: shifts 05–21 → off 04–22 (22h is off: the shift ends at 21 + 1 h margin)
    expect(lin.slice(0, 24)).toBe('1111' + '0'.repeat(18) + '11')
    // Tuesday: 05–13 then the night shift 21 → Wed 05, armed in the 14h–20h gap;
    // armed from Wed 06h through the weekend up to Monday's first shift.
    expect(plagesLisibles(table)).toEqual(['lun. 22h → mar. 04h', 'mar. 14h → mar. 20h', 'mer. 06h → lun. 04h'])
  })

  it('an hour touched by the margin is occupied, even partly', () => {
    const { table } = calculerCible([poste('2026-10-05', 5, '2026-10-05', 13), poste('2026-10-12', 5, '2026-10-12', 6)], now)
    // shift 05:00 → margin from 04:00; hour 04 occupied, hour 03 armed
    expect(table[indexHeure(1, 3)]).toBe('1')
    expect(table[indexHeure(1, 4)]).toBe('0')
    expect(table[indexHeure(1, 13)]).toBe('0')
    expect(table[indexHeure(1, 14)]).toBe('1')
  })

  it('a week without any planning row takes the fixed schedule', () => {
    const seulementCetteSemaine = semaineType.slice(0, 4)
    const now2 = h('2026-10-08', 15) // Thursday: the horizon runs into next week
    const { table, semainesNonPlanifiees } = calculerCible(seulementCetteSemaine, now2)
    expect(semainesNonPlanifiees).toEqual(['2026-10-12'])
    const fixe = tableFixe()
    // Next week's Monday–Thursday 14h come from the fixed schedule…
    expect(table[indexHeure(1, 3)]).toBe(fixe[indexHeure(1, 3)])
    expect(table[indexHeure(1, 10)]).toBe('0')
    // …while this week's Friday–Sunday, planned-but-empty, are armed all day.
    expect(table[indexHeure(5, 10)]).toBe('1')
    expect(table[indexHeure(6, 10)]).toBe('1')
  })

  it('nothing planned at all → exactly the fixed schedule', () => {
    const { table, semainesNonPlanifiees } = calculerCible([], now)
    expect(table).toBe(tableFixe())
    expect(semainesNonPlanifiees).toEqual(['2026-10-05'])
  })

  it('the autumn DST day keeps 168 valid slots', () => {
    const dst = h('2026-10-25', 0) // Sunday, 03:00 → 02:00
    const { table } = calculerCible([poste('2026-10-26', 5, '2026-10-26', 13), poste('2026-10-19', 5, '2026-10-19', 13)], dst)
    expect(table).toMatch(/^[01]{168}$/)
    expect(table[indexHeure(7, 2)]).toBe('1')
    expect(table[indexHeure(1, 6)]).toBe('0')
  })
})

describe('calculerCible — the factory declared closed (v4)', () => {
  // Christmas 2026 as it happened: last shift Wed 23/12 until 12h, closed from
  // 24/12 to 03/01, back on Mon 04/01 at 5h. The week of 28/12 has no planning.
  const noel = [{ du: '20261224', au: '20270103' }]
  const postes = [poste('2026-12-23', 5, '2026-12-23', 12), poste('2027-01-04', 5, '2027-01-04', 13)]
  const mardi = h('2026-12-29', 10)

  it('a declared day alerts all day, even in a week without planning', () => {
    const sans = calculerCible(postes, mardi)
    expect(sans.semainesNonPlanifiees).toEqual(['2026-12-28'])
    expect(sans.table[indexHeure(3, 10)]).toBe('0') // Wednesday 10h: the fixed schedule, nothing pushed

    const { table, semainesNonPlanifiees, joursFermes } = calculerCible(postes, mardi, noel)
    expect(semainesNonPlanifiees).toEqual([])
    expect(joursFermes).toEqual(['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'])
    for (const jour of [2, 3, 4, 5, 6, 7]) expect(table[indexHeure(jour, 10)]).toBe('1')
    // Monday 04/01, the return: its shift 05–13 disarms 04h–13h, as on any planned week.
    expect(table[indexHeure(1, 3)]).toBe('1')
    expect(table[indexHeure(1, 4)]).toBe('0')
    expect(table[indexHeure(1, 13)]).toBe('0')
    expect(table[indexHeure(1, 14)]).toBe('1')
  })

  it('a shift planned on a declared day keeps its hours, margin included', () => {
    const now = h('2026-10-05', 0, 20)
    const toute = [{ du: '20261005', au: '20261011' }]
    const { table, joursFermes } = calculerCible(semaineType, now, toute)
    expect(joursFermes).toHaveLength(7)
    expect(table).toBe(calculerCible(semaineType, now).table)
    expect(semaineDepuisLundi(table).slice(0, 24)).toBe('1111' + '0'.repeat(18) + '11')
  })

  it('the open days of a week without planning keep the fixed schedule', () => {
    const now2 = h('2026-10-08', 15)
    const { table, semainesNonPlanifiees, joursFermes } = calculerCible(semaineType.slice(0, 4), now2, [{ du: '20261012', au: '20261013' }])
    expect(joursFermes).toEqual(['2026-10-12', '2026-10-13'])
    expect(semainesNonPlanifiees).toEqual(['2026-10-12'])
    expect(table[indexHeure(1, 10)]).toBe('1') // Monday, declared closed
    expect(table[indexHeure(2, 10)]).toBe('1') // Tuesday, declared closed
    expect(table[indexHeure(3, 10)]).toBe('0') // Wednesday: fixed schedule
  })
})

describe('plagesJours', () => {
  it('joins consecutive days, across a month and a year', () => {
    expect(plagesJours(['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01'])).toBe('du 29/12 au 01/01')
    expect(plagesJours(['2026-12-24'])).toBe('le 24/12')
    expect(plagesJours(['2026-10-12', '2026-10-13', '2026-10-15'])).toBe('du 12/10 au 13/10, le 15/10')
    expect(plagesJours([])).toBe('')
  })
})

describe('conforme — push switched off by hand (v2)', () => {
  const cible = tableFixe()
  const autre = '0'.repeat(168)
  const push = (enable: number, scheduleEnable: number, md: string) => ({ enable, scheduleEnable, schedule: { table: { MD: md, AI_PEOPLE: autre } } })

  it('a channel switched off by a person is never written, whatever its schedule', () => {
    expect(coupeeALaMain(push(0, 1, autre))).toBe(true)
    expect(conforme(push(0, 1, autre), cible)).toBe(true)
    expect(conforme(push(0, 0, autre), cible)).toBe(true)
  })

  it('a channel switched on gets the target schedule', () => {
    expect(conforme(push(1, 1, cible), cible)).toBe(true)
    expect(conforme(push(1, 0, cible), cible)).toBe(false)
  })
})

describe('detections chosen by a person (v3)', () => {
  const cible = tableFixe()
  const vide = '0'.repeat(168)
  const ancienne = '1'.repeat(24) + '0'.repeat(144)
  const push = (tables: Record<string, string>, enable = 1) => ({ enable, scheduleEnable: 1, schedule: { table: tables } })
  // The parking camera on 2026-09-29: motion unticked, people + vehicles kept.
  const parking = push({ MD: vide, AI_PEOPLE: ancienne, AI_VEHICLE: ancienne, AI_DOG_CAT: vide })

  it('a detection left on is one with any hour on', () => {
    expect(detectionsActives(parking)).toEqual(['AI_PEOPLE', 'AI_VEHICLE'])
  })

  it('writes the window on the detections left on, never turns another one back on', () => {
    expect(conforme(parking, cible)).toBe(false)
    expect(tablesCibles(parking, cible)).toEqual({ MD: vide, AI_PEOPLE: cible, AI_VEHICLE: cible, AI_DOG_CAT: vide })
    // …and once written, the channel is at the target: motion stays off.
    expect(conforme(push(tablesCibles(parking, cible)), cible)).toBe(true)
  })

  it('every detection must follow the window', () => {
    expect(conforme(push({ MD: cible, AI_PEOPLE: ancienne }), cible)).toBe(false)
    expect(conforme(push({ MD: cible, AI_PEOPLE: cible, AI_VEHICLE: vide }), cible)).toBe(true)
  })

  it('every detection unticked = switched off by hand', () => {
    const rien = push({ MD: vide, AI_PEOPLE: vide })
    expect(coupeeALaMain(rien)).toBe(true)
    expect(conforme(rien, cible)).toBe(true)
  })

  it('a target with no hour on is never written (it would erase the choice)', () => {
    expect(conforme(parking, vide)).toBe(true)
  })
})
