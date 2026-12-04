import { describe, expect, it } from 'vitest'
import {
  arretEnCours,
  chevauche,
  dateValide,
  debutDouzeMois,
  etatArret,
  joursArret,
  joursDouzeMois,
  libelleAvis,
  refusArret,
  refusProlongation,
  trierArrets,
} from './rh-arrets.js'

const p = (dateDebut: string, dateFin: string) => ({ dateDebut, dateFin })

describe('dates d’un arrêt', () => {
  it('accepts real calendar days only', () => {
    expect(dateValide('2026-12-04')).toBe(true)
    expect(dateValide('2028-02-29')).toBe(true)
    expect(dateValide('2026-02-29')).toBe(false)
    expect(dateValide('2026-13-01')).toBe(false)
    expect(dateValide('04/12/2026')).toBe(false)
    expect(dateValide('')).toBe(false)
  })

  it('counts calendar days, first and last included', () => {
    expect(joursArret(p('2026-12-04', '2026-12-04'))).toBe(1)
    expect(joursArret(p('2026-12-01', '2026-12-10'))).toBe(10)
    // Across a month, a year and a leap day.
    expect(joursArret(p('2026-12-28', '2027-01-03'))).toBe(7)
    expect(joursArret(p('2028-02-27', '2028-03-01'))).toBe(4)
    // Across the change to winter time: still whole days.
    expect(joursArret(p('2026-10-24', '2026-10-26'))).toBe(3)
  })
})

describe('en arrêt aujourd’hui', () => {
  const aujourdhui = '2026-12-04'

  it('runs from the first day to the last, both included', () => {
    expect(etatArret(p('2026-12-04', '2026-12-10'), aujourdhui)).toBe('en_cours')
    expect(etatArret(p('2026-11-20', '2026-12-04'), aujourdhui)).toBe('en_cours')
    expect(etatArret(p('2026-12-04', '2026-12-04'), aujourdhui)).toBe('en_cours')
  })

  it('ends by itself the day after its end date', () => {
    expect(etatArret(p('2026-11-20', '2026-12-03'), aujourdhui)).toBe('termine')
  })

  it('has not started before its first day', () => {
    expect(etatArret(p('2026-12-05', '2026-12-10'), aujourdhui)).toBe('a_venir')
  })

  it('finds the arrêt that covers today, or none', () => {
    const passe = { id: 1, ...p('2026-10-01', '2026-10-05') }
    const courant = { id: 2, ...p('2026-12-01', '2026-12-10') }
    const futur = { id: 3, ...p('2027-01-04', '2027-01-08') }
    expect(arretEnCours([passe, courant, futur], aujourdhui)).toBe(courant)
    expect(arretEnCours([passe, futur], aujourdhui)).toBeNull()
    expect(arretEnCours([], aujourdhui)).toBeNull()
  })
})

describe('ordre des arrêts sur la fiche', () => {
  it('puts the running arrêt first, then those to come, then the past ones', () => {
    const ordre = trierArrets([
      p('2026-03-02', '2026-03-06'),
      p('2027-02-01', '2027-02-05'),
      p('2026-12-01', '2026-12-10'),
      p('2026-09-14', '2026-09-15'),
      p('2027-01-04', '2027-01-08'),
    ], '2026-12-04')
    expect(ordre.map((a) => a.dateDebut)).toEqual(['2026-12-01', '2027-01-04', '2027-02-01', '2026-09-14', '2026-03-02'])
  })

  it('leaves the list it was given untouched', () => {
    const liste = [p('2026-03-02', '2026-03-06'), p('2026-12-01', '2026-12-10')]
    trierArrets(liste, '2026-12-04')
    expect(liste[0].dateDebut).toBe('2026-03-02')
  })
})

describe('chevauchement de deux arrêts', () => {
  it('overlaps when they share at least one day', () => {
    expect(chevauche(p('2026-12-01', '2026-12-10'), p('2026-12-10', '2026-12-15'))).toBe(true)
    expect(chevauche(p('2026-12-01', '2026-12-10'), p('2026-12-03', '2026-12-04'))).toBe(true)
    expect(chevauche(p('2026-12-03', '2026-12-04'), p('2026-12-01', '2026-12-10'))).toBe(true)
  })

  it('does not overlap when one starts the day after the other ends', () => {
    expect(chevauche(p('2026-12-01', '2026-12-10'), p('2026-12-11', '2026-12-15'))).toBe(false)
    expect(chevauche(p('2026-12-11', '2026-12-15'), p('2026-12-01', '2026-12-10'))).toBe(false)
  })
})

describe('arrêt refusé', () => {
  const autres = [p('2026-11-02', '2026-11-06')]

  it('accepts dates clear of every other arrêt', () => {
    expect(refusArret(p('2026-12-01', '2026-12-10'), autres)).toBeNull()
    expect(refusArret(p('2026-11-07', '2026-11-07'), autres)).toBeNull()
    expect(refusArret(p('2026-12-01', '2026-12-10'), [])).toBeNull()
  })

  it('refuses an end before the start', () => {
    expect(refusArret(p('2026-12-10', '2026-12-01'), [])).toBe('fin_avant_debut')
  })

  it('refuses a day that does not exist', () => {
    expect(refusArret(p('2026-02-30', '2026-03-02'), [])).toBe('date_invalide')
    expect(refusArret(p('2026-03-01', ''), [])).toBe('date_invalide')
  })

  it('refuses dates that overlap another arrêt', () => {
    expect(refusArret(p('2026-11-06', '2026-11-12'), autres)).toBe('chevauchement')
    expect(refusArret(p('2026-10-20', '2026-12-01'), autres)).toBe('chevauchement')
  })
})

describe('prolongation', () => {
  const arret = p('2026-12-01', '2026-12-10')

  it('pushes the end date', () => {
    expect(refusProlongation(arret, '2026-12-20', [])).toBeNull()
    expect(refusProlongation(arret, '2026-12-11', [])).toBeNull()
  })

  it('never brings the end back, nor keeps it', () => {
    expect(refusProlongation(arret, '2026-12-10', [])).toBe('fin_non_repoussee')
    expect(refusProlongation(arret, '2026-12-05', [])).toBe('fin_non_repoussee')
  })

  it('refuses to run into the next arrêt', () => {
    const suivant = [p('2026-12-18', '2026-12-22')]
    expect(refusProlongation(arret, '2026-12-17', suivant)).toBeNull()
    expect(refusProlongation(arret, '2026-12-18', suivant)).toBe('chevauchement')
  })

  it('refuses a day that does not exist', () => {
    expect(refusProlongation(arret, '2026-12-32', [])).toBe('date_invalide')
  })
})

describe('jours d’arrêt sur douze mois', () => {
  const aujourdhui = '2026-12-04'

  it('starts the day after the same day a year earlier', () => {
    expect(debutDouzeMois('2026-12-04')).toBe('2025-12-05')
    expect(debutDouzeMois('2027-01-01')).toBe('2026-01-02')
    // 29 February has no same day a year earlier: the window is the full leap year.
    expect(debutDouzeMois('2028-02-29')).toBe('2027-03-01')
    expect(debutDouzeMois('2029-02-28')).toBe('2028-02-29')
  })

  it('adds up the arrêts of the window', () => {
    expect(joursDouzeMois([p('2026-03-02', '2026-03-06'), p('2026-09-14', '2026-09-15')], aujourdhui)).toBe(7)
    expect(joursDouzeMois([], aujourdhui)).toBe(0)
  })

  it('counts only the days inside the window', () => {
    // Started before the window: 5, 6, 7 December 2025 count.
    expect(joursDouzeMois([p('2025-11-20', '2025-12-07')], aujourdhui)).toBe(3)
    // Wholly before it.
    expect(joursDouzeMois([p('2025-11-01', '2025-12-04')], aujourdhui)).toBe(0)
  })

  it('counts a running arrêt up to today, and no arrêt to come', () => {
    expect(joursDouzeMois([p('2026-12-01', '2026-12-20')], aujourdhui)).toBe(4)
    expect(joursDouzeMois([p('2026-12-05', '2026-12-20')], aujourdhui)).toBe(0)
  })
})

describe('libellé d’un avis', () => {
  it('names the arrêt it belongs to', () => {
    expect(libelleAvis('initial', p('2026-12-01', '2026-12-10'))).toBe('Avis d’arrêt du 01/12/2026')
    expect(libelleAvis('prolongation', p('2026-12-01', '2026-12-20'))).toBe('Avis de prolongation jusqu’au 20/12/2026')
  })
})
