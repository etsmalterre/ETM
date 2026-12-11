import { describe, expect, it } from 'vitest'
import { delaiControle, demandesParPhase, etapeLabo, horsTolerance, type LaboRow } from './tirelle-labo.js'

const TOUT = { laize: true, laizeUtile: false, poids: true, stabilites: true, vrillage: true, allongement: false }
const labo = (p: Partial<LaboRow> = {}): LaboRow => ({
  termine_le: null, ...p,
})
const TOUT_MANQUE = ['laize', 'poids', 'stabilités', 'vrillage', 'coloris']

describe('etapeLabo', () => {
  it('a received lot starts « avant lavage »', () => {
    expect(etapeLabo({ demandees: TOUT, colorisDu: true, manque: TOUT_MANQUE, labo: null })).toBe('avant_lavage')
  })

  it('moves to « après lavage » on its own once laize, poids and coloris are given', () => {
    expect(etapeLabo({ demandees: TOUT, colorisDu: true, manque: ['stabilités', 'vrillage'], labo: null })).toBe('apres_lavage')
  })

  it('a missing coloris verdict alone keeps the lot before the wash (MA109452, 2026-10)', () => {
    expect(etapeLabo({ demandees: TOUT, colorisDu: true, manque: ['coloris'], labo: null })).toBe('avant_lavage')
  })

  it('waits « après lavage » even with every measure given, until marked done', () => {
    expect(etapeLabo({ demandees: TOUT, colorisDu: true, manque: [], labo: labo() })).toBe('apres_lavage')
    expect(etapeLabo({ demandees: TOUT, colorisDu: true, manque: [], labo: labo({ termine_le: '2026-11-03T11:00:00Z' }) })).toBeNull()
  })

  it('a reference asking nothing before the wash goes straight to « après lavage »', () => {
    const d = { laize: false, laizeUtile: false, poids: false, stabilites: true, vrillage: false, allongement: false }
    expect(etapeLabo({ demandees: d, colorisDu: false, manque: ['stabilités'], labo: null })).toBe('apres_lavage')
  })

  it('a lot back from reprise starts its new pass « avant lavage » — nothing to throw (2026-12-10)', () => {
    // ouvrirPasseReprise() lifted « done » and emptied the controls.
    expect(etapeLabo({ demandees: TOUT, colorisDu: true, manque: TOUT_MANQUE, labo: labo() })).toBe('avant_lavage')
  })
})

describe('demandesParPhase', () => {
  it('laize, poids and coloris on the round; stabilités and vrillage on the square', () => {
    expect(demandesParPhase(TOUT, true)).toEqual({ rond: ['laize', 'poids', 'coloris'], carre: ['stabilités', 'vrillage'] })
    expect(demandesParPhase(TOUT, false).rond).toEqual(['laize', 'poids'])
  })
  it('the allongement H / L is measured before the wash, when the reference asks it', () => {
    expect(demandesParPhase({ ...TOUT, allongement: true }, true).rond).toEqual(['laize', 'poids', 'allongement', 'coloris'])
  })
})

describe('etapeLabo with the allongement', () => {
  it('a missing allongement keeps the lot before the wash', () => {
    expect(etapeLabo({ demandees: { ...TOUT, allongement: true }, colorisDu: false, manque: ['allongement', 'stabilités'], labo: null })).toBe('avant_lavage')
    expect(etapeLabo({ demandees: { ...TOUT, allongement: true }, colorisDu: false, manque: ['stabilités'], labo: null })).toBe('apres_lavage')
  })
})

describe('laize utile (#1448)', () => {
  it('measured on the round, right after the laize hors tout, when the reference asks it', () => {
    expect(demandesParPhase({ ...TOUT, laizeUtile: true }, true).rond).toEqual(['laize', 'laize utile', 'poids', 'coloris'])
  })
  it('a missing laize utile keeps the lot before the wash', () => {
    expect(etapeLabo({ demandees: { ...TOUT, laizeUtile: true }, colorisDu: false, manque: ['laize utile', 'stabilités'], labo: null })).toBe('avant_lavage')
  })
  it('judged on the fiche’s laize utile bounds, not the hors-tout ones', () => {
    const t = { laize: { min: 160, max: 164 }, laizeutile: { min: 156, max: 160 }, poids: { min: 0, max: 0 }, stabh: null, stabl: null, vrillageMax: 5, allongementh: { min: 0, max: 0 }, allongementl: { min: 0, max: 0 } }
    const m = { laize: 162, laizeutile: 158, poids: 0, stabh: null, stabl: null, vrillage: null, allongementh: null, allongementl: null, coloris: null }
    expect(horsTolerance(m, t)).toMatchObject({ laize: false, laizeutile: false })
    expect(horsTolerance({ ...m, laizeutile: 162 }, t)).toMatchObject({ laize: false, laizeutile: true })
  })
})

describe('horsTolerance', () => {
  const t = { laize: { min: 150, max: 160 }, laizeutile: { min: 146, max: 150 }, poids: { min: 200, max: 220 }, stabh: -5, stabl: -3, vrillageMax: 5, allongementh: { min: 85, max: 95 }, allongementl: { min: 0, max: 0 } }
  it('reads the fiche bounds, the retrait référentiel and the vrillage max', () => {
    const h = horsTolerance({ laize: 162, laizeutile: 0, poids: 210, stabh: -6, stabl: -2, vrillage: 5, allongementh: 80, allongementl: 120, coloris: 'ecart' }, t)
    expect(h).toEqual({ laize: true, laizeutile: null, poids: false, stabh: true, stabl: false, vrillage: false, allongementh: true, allongementl: null, coloris: true })
  })
  it('says nothing about what is not measured', () => {
    const h = horsTolerance({ laize: 0, laizeutile: 0, poids: 0, stabh: null, stabl: null, vrillage: null, allongementh: null, allongementl: null, coloris: null }, t)
    expect(h).toEqual({ laize: null, laizeutile: null, poids: null, stabh: null, stabl: null, vrillage: null, allongementh: null, allongementl: null, coloris: null })
  })
  it('0 / 0 is an ultra-stable matter, within tolerance (#1358)', () => {
    const h = horsTolerance({ laize: 155, laizeutile: 0, poids: 210, stabh: 0, stabl: 0, vrillage: 0, allongementh: 90, allongementl: null, coloris: null }, t)
    expect(h).toMatchObject({ stabh: false, stabl: false, vrillage: false })
  })
})

describe('delaiControle', () => {
  // Mon 2026-11-02 + 5 working days = Mon 2026-11-09 (Wed 11/11 is a holiday, not in the window).
  it('is due 5 working days after the reception, blue before', () => {
    expect(delaiControle('2026-11-02', '2026-11-04')).toEqual({ echeance: '2026-11-09', joursDepuis: 2, restants: 3, rouge: false })
  })
  it('turns red on the due day itself', () => {
    expect(delaiControle('2026-11-02', '2026-11-09')).toMatchObject({ restants: 0, rouge: true })
  })
  it('counts the working days late, holidays excluded', () => {
    // Due Mon 09/11; Thu 12/11 is 2 working days later (11/11 is a holiday).
    expect(delaiControle('2026-11-02', '2026-11-12')).toMatchObject({ joursDepuis: 10, restants: -2, rouge: true })
  })
  it('skips weekends', () => {
    // Fri 2026-11-06 + 5 working days = Fri 13/11 (holiday 11/11 skipped → Mon 16/11).
    expect(delaiControle('2026-11-06', '2026-11-06')?.echeance).toBe('2026-11-16')
  })
  it('has nothing without a reception', () => {
    expect(delaiControle(null, '2026-11-09')).toBeNull()
  })
  it('a tirelle chased from the dyer gives 3 working days from the relance (2026-12-11)', () => {
    // Due Mon 09/11; chased Tue 10/11 → Mon 16/11 (11/11 a holiday).
    expect(delaiControle('2026-11-02', '2026-11-12', '2026-11-10')).toMatchObject({ echeance: '2026-11-16', rouge: false })
    // A relance of an earlier pass (before this reception) does not count.
    expect(delaiControle('2026-11-02', '2026-11-12', '2026-10-30')?.echeance).toBe('2026-11-09')
  })
})
