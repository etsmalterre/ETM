import { describe, expect, it } from 'vitest'
import { libellePasse, mesuresDeSnapshot, piecesDePasse, receptionPasse, refusLotSuffixe, suffixeReprise } from './reprises.js'

describe('suffixeReprise', () => {
  it('reads the canonical R', () => {
    expect(suffixeReprise('MA109102R')).toEqual({ base: 'MA109102', rang: 1, canonique: true })
  })
  it('reads the prod variants (2026-10-12 census)', () => {
    expect(suffixeReprise('ma100941r')).toEqual({ base: 'MA100941', rang: 1, canonique: false })
    expect(suffixeReprise('Ma107641R')?.base).toBe('MA107641')
    expect(suffixeReprise('97699R')).toEqual({ base: '97699', rang: 1, canonique: false })
    expect(suffixeReprise('MA106799-R')?.base).toBe('MA106799')
    expect(suffixeReprise('MA96212 REPRIS')).toEqual({ base: 'MA96212', rang: 1, canonique: false })
    expect(suffixeReprise('Ma77897repris')?.base).toBe('MA77897')
    expect(suffixeReprise('MA104376R1')?.rang).toBe(1)
    expect(suffixeReprise('MA104848R2')).toEqual({ base: 'MA104848', rang: 2, canonique: false })
    expect(suffixeReprise('MA104374R3')?.rang).toBe(3)
    expect(suffixeReprise('MA107825TER')).toEqual({ base: 'MA107825', rang: 3, canonique: false })
    expect(suffixeReprise('MA106117BR2')).toEqual({ base: 'MA106117B', rang: 2, canonique: false })
  })
  it('leaves letters, plain lots and free text alone', () => {
    for (const l of ['MA109102', 'MA102828B', 'MA 109402B', 'MA105228A', 'MA104164TUB', 'MA107895 ET 107887', 'MA107971 - SURTEINTU', 'BON3976', 'TA530425', '']) {
      expect(suffixeReprise(l)).toBeNull()
    }
  })
})

describe('refusLotSuffixe', () => {
  it('refuses a newly typed R', () => {
    expect(refusLotSuffixe('MA109102R', 'MA109102')).toMatch(/MA109102/)
    expect(refusLotSuffixe('MA109102R')).not.toBeNull()
    // short codes too (2026-10-12: « 1234R » went through on a test lot)
    expect(refusLotSuffixe('1234R', '1234')).toMatch(/1234/)
    expect(refusLotSuffixe('BON3976 R2', 'BON3976')).not.toBeNull()
  })
  it('lets the dyer number and an unchanged old lot pass', () => {
    expect(refusLotSuffixe('MA109102', 'MA109102R')).toBeNull()
    expect(refusLotSuffixe('MA109102R', 'MA109102R')).toBeNull()
    expect(refusLotSuffixe('MA 109402B', 'ma19402')).toBeNull()
  })
})

describe('passes (2026-12-10)', () => {
  it('names a pass', () => {
    expect(libellePasse(0)).toBe('1re passe')
    expect(libellePasse(2)).toBe('Reprise 2')
  })
  it('reads a reprise snapshot, keeping null stabs apart from 0 (#1358)', () => {
    // MA109484's snapshot (prod 2026-10-20): no laize utile, no vrillage, no allongement yet.
    const m = mesuresDeSnapshot({ idetatlot: 1, laize_sst: 154, poids_sst: 277, stabh_sst: -4, stabl_sst: -5, idsuivilot: 5980, laize_tirelle: 153, poids_tirelle: 264, stabh_tirelle: 0, stabl_tirelle: null, coloris_tirelle: 'ecart' })
    expect(m).toMatchObject({ laize_sst: 154, laizeutile_sst: 0, stabh_tirelle: 0, stabl_tirelle: null, vrillage_sst: null, coloris_tirelle: 'ecart' })
  })
  it('a historical reprise kept no flat snapshot: no pass', () => {
    expect(mesuresDeSnapshot({ suivilot_fusionne: [{ laize_sst: 156 }] })).toBeNull()
    expect(mesuresDeSnapshot(null)).toBeNull()
  })
  it('the current pass is received at the latest return from reprise', () => {
    expect(receptionPasse('2026-11-02', '2026-11-20')).toBe('2026-11-20')
    expect(receptionPasse('2026-11-02', null)).toBe('2026-11-02')
    expect(receptionPasse(null, '2026-11-20')).toBeNull()
  })

describe('piecesDePasse', () => {
  it('keeps before and after of a roll back, only before of a roll still away, sorted by numero', () => {
    const r = piecesDePasse([
      { idstock_fini: 2, numero: '3612/10', poids_avant: 20, metrage_avant: 45, poids_apres: null, metrage_apres: null, revenu: false },
      { idstock_fini: 1, numero: '3612/2', poids_avant: 19.8, metrage_avant: 42.7, poids_apres: 19.5, metrage_apres: 40.1, revenu: true },
    ])
    expect(r.map((p) => p.numero)).toEqual(['3612/2', '3612/10'])
    expect(r[0]).toMatchObject({ poids: 19.8, metrage: 42.7, poidsApres: 19.5, metrageApres: 40.1 })
    expect(r[1]).toMatchObject({ poidsApres: null, metrageApres: null })
  })
})
})
