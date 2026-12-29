import { describe, expect, it } from 'vitest'
import { estFerme, estJour, refusFermeture } from './fermetures-usine.js'
import { ajouterJoursOuvres, joursFeries, joursOuvresEntre, nomsFeries } from './jours-ouvres.js'

const noel = { du: '20261224', au: '20270103' }

describe('refusFermeture', () => {
  it('accepts a period, a single day included', () => {
    expect(refusFermeture(noel, [])).toBeNull()
    expect(refusFermeture({ du: '20260515', au: '20260515' }, [noel])).toBeNull()
  })

  it('refuses a day that does not exist, an end before the start, more than a year', () => {
    expect(estJour('20260230')).toBe(false)
    expect(refusFermeture({ du: '20260230', au: '20260301' }, [])).toBe('Date invalide.')
    expect(refusFermeture({ du: '20260105', au: '20260104' }, [])).toBe('La fin de la fermeture précède son début.')
    expect(refusFermeture({ du: '20260101', au: '20270301' }, [])).toBe('Une fermeture ne dépasse pas un an.')
  })

  it('refuses dates that overlap a closure already entered, and names it', () => {
    expect(refusFermeture({ du: '20270103', au: '20270108' }, [noel])).toBe('Ces dates chevauchent la fermeture du 24/12/2026 au 03/01/2027.')
    expect(refusFermeture({ du: '20270104', au: '20270108' }, [noel])).toBeNull()
  })
})

describe('the factory closed, in working days', () => {
  it('a day of a closure is closed, its bounds included', () => {
    expect(estFerme('20261224', [noel])).toBe(true)
    expect(estFerme('20270103', [noel])).toBe(true)
    expect(estFerme('20261223', [noel])).toBe(false)
    expect(estFerme('20270104', [noel])).toBe(false)
  })

  it('the quality control started on 22/12 ends after the holidays, not during them', () => {
    // 5 working days from Tue 22/12/2026: without the closure 23, 24, 28, 29, 30 (25/12 is a holiday).
    expect(ajouterJoursOuvres('20261222', 5)).toBe('20261230')
    // With it: Wed 23/12, then Mon 04/01 → Thu 07/01.
    expect(ajouterJoursOuvres('20261222', 5, [noel])).toBe('20270107')
    expect(joursOuvresEntre('20261223', '20270104', [noel])).toBe(1)
  })
})

describe('nomsFeries', () => {
  it('names the eleven French public holidays, the same days joursFeries counts', () => {
    const f = nomsFeries(2026)
    expect(f).toHaveLength(11)
    expect(f.find((x) => x.nom === 'Lundi de Pâques')!.jour).toBe('20260406')
    expect(f.find((x) => x.nom === 'Ascension')!.jour).toBe('20260514')
    expect(f.find((x) => x.nom === 'Lundi de Pentecôte')!.jour).toBe('20260525')
    expect(new Set(f.map((x) => x.jour))).toEqual(joursFeries(2026))
    expect(f.map((x) => x.jour)).toEqual([...f.map((x) => x.jour)].sort())
  })
})
