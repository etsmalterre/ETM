import { describe, it, expect } from 'vitest'
import { colonneMesure, controlesDeRef, mesuresManquantes, CONTROLES_PAR_DEFAUT } from './controles-lot.js'

describe('mesuresManquantes', () => {
  it('the coloris joins the Malterre control when owed (#1332)', () => {
    expect(mesuresManquantes({ laize: 160, poids: 210, stabH: -3, stabL: 0, vrillage: 2, colorisManquant: true })).toEqual(['coloris'])
    expect(mesuresManquantes({ laize: 160, poids: 210, stabH: -3, stabL: 0, vrillage: 2, colorisManquant: false })).toEqual([])
  })
  it('a complete control: laize, poids and one stabilité side', () => {
    expect(mesuresManquantes({ laize: 160, poids: 210, stabH: -3, stabL: 0, vrillage: 2 })).toEqual([])
    expect(mesuresManquantes({ laize: 160, poids: 210, stabH: 0, stabL: 2, vrillage: 2 })).toEqual([])
  })
  it('names what is missing, in display order', () => {
    expect(mesuresManquantes({ laize: 0, poids: 0, stabH: null, stabL: null, vrillage: 2 })).toEqual(['laize', 'poids', 'stabilités'])
    // The old rule (laize OR poids) passed this lot: stabilités are now due too.
    expect(mesuresManquantes({ laize: 160, poids: 210, stabH: null, stabL: null, vrillage: 2 })).toEqual(['stabilités'])
    expect(mesuresManquantes({ laize: 0, poids: 210, stabH: -2, stabL: -1, vrillage: 2 })).toEqual(['laize'])
  })
  it('0 / 0 is an ultra-stable matter, a real measure (#1358); one side missing is not measured', () => {
    expect(mesuresManquantes({ laize: 160, poids: 210, stabH: 0, stabL: 0, vrillage: 2 })).toEqual([])
    expect(mesuresManquantes({ laize: 160, poids: 210, stabH: 0, stabL: null, vrillage: 2 })).toEqual(['stabilités'])
  })
})

describe('mesuresManquantes with what the reference asks (#1345)', () => {
  const sansStabs = { laize: true, laizeUtile: false, poids: true, stabilites: false, vrillage: true, allongement: false }
  it('a bord côte without stabs at Malterre: laize + poids complete the control', () => {
    expect(mesuresManquantes({ laize: 163, poids: 418, stabH: 0, stabL: 0, vrillage: 2 }, sansStabs)).toEqual([])
    expect(mesuresManquantes({ laize: 0, poids: 418, stabH: 0, stabL: 0, vrillage: 2 }, sansStabs)).toEqual(['laize'])
  })
  it('the coloris stays due whatever the measures', () => {
    expect(mesuresManquantes({ laize: 163, poids: 418, stabH: 0, stabL: 0, vrillage: 2, colorisManquant: true }, sansStabs)).toEqual(['coloris'])
  })
})

describe('vrillage (#1345)', () => {
  const base = { laize: 160, poids: 210, stabH: -3, stabL: 0 }
  it('NULL is not measured, 0 is a measure', () => {
    expect(mesuresManquantes({ ...base, vrillage: null })).toEqual(['vrillage'])
    expect(mesuresManquantes(base)).toEqual(['vrillage'])
    expect(mesuresManquantes({ ...base, vrillage: 0 })).toEqual([])
  })
  it('not asked: never missing', () => {
    expect(mesuresManquantes({ ...base, vrillage: null }, { laize: true, laizeUtile: false, poids: true, stabilites: true, vrillage: false, allongement: false })).toEqual([])
  })
})

describe('controlesDeRef', () => {
  const tout = { laize: true, laizeUtile: false, poids: true, stabilites: true, vrillage: true, allongement: false }
  const rien = { laize: false, laizeUtile: false, poids: false, stabilites: false, vrillage: false, allongement: false }
  it('everything asked unless explicitly 0', () => {
    expect(controlesDeRef(undefined)).toEqual(CONTROLES_PAR_DEFAUT)
    expect(controlesDeRef({})).toEqual(CONTROLES_PAR_DEFAUT)
    expect(controlesDeRef({ controle_ennoblisseur: 1, controle_malterre: 1 })).toEqual(CONTROLES_PAR_DEFAUT)
  })
  it('a side stored 0 asks none of its measures', () => {
    const c = controlesDeRef({ controle_ennoblisseur: 0, controle_malterre: 1, controle_ennoblisseur_stab: 1 })
    expect(c.ennoblisseur).toBe(false)
    expect(c.mesures.ennoblisseur).toEqual(rien)
    expect(c.malterre).toBe(true)
    expect(c.mesures.malterre).toEqual(tout)
  })
  it('one measure off: the side stays asked, without it', () => {
    const c = controlesDeRef({ controle_ennoblisseur: 1, controle_malterre: 1, controle_malterre_stab: 0 })
    expect(c.malterre).toBe(true)
    expect(c.mesures.malterre).toEqual({ laize: true, laizeUtile: false, poids: true, stabilites: false, vrillage: true, allongement: false })
    expect(c.mesures.ennoblisseur).toEqual(tout)
  })
  it('every measure off = the side is not asked', () => {
    const c = controlesDeRef({ controle_malterre: 1, controle_malterre_laize: 0, controle_malterre_poids: 0, controle_malterre_stab: 0, controle_malterre_vrillage: 0 })
    expect(c.malterre).toBe(false)
  })
})

describe('allongement (2026-11-10)', () => {
  const base = { laize: 160, poids: 210, stabH: -3, stabL: 0, vrillage: 2 }
  const avec = { laize: true, laizeUtile: false, poids: true, stabilites: true, vrillage: true, allongement: true }
  it('off by default: a reference without the switch never asks it', () => {
    expect(controlesDeRef({}).mesures.malterre.allongement).toBe(false)
    expect(controlesDeRef({ controle_malterre: 1, controle_malterre_allongement: 0 }).mesures.malterre.allongement).toBe(false)
    expect(mesuresManquantes(base)).toEqual([])
  })
  it('on: Malterre owes it, never the ennoblisseur', () => {
    const c = controlesDeRef({ controle_malterre_allongement: 1, controle_ennoblisseur_allongement: 1 })
    expect(c.mesures.malterre.allongement).toBe(true)
    expect(c.mesures.ennoblisseur.allongement).toBe(false)
  })
  it('both sides measured, 0 included', () => {
    expect(mesuresManquantes(base, avec)).toEqual(['allongement'])
    expect(mesuresManquantes({ ...base, allongementH: 90, allongementL: null }, avec)).toEqual(['allongement'])
    expect(mesuresManquantes({ ...base, allongementH: 90, allongementL: 0 }, avec)).toEqual([])
  })
  it('the allongement alone keeps the side asked', () => {
    const c = controlesDeRef({ controle_malterre: 1, controle_malterre_laize: 0, controle_malterre_poids: 0, controle_malterre_stab: 0, controle_malterre_vrillage: 0, controle_malterre_allongement: 1 })
    expect(c.malterre).toBe(true)
  })
})

describe('laize utile (#1448)', () => {
  const base = { laize: 162, poids: 270, stabH: -3, stabL: 0, vrillage: 2 }
  it('off by default on both sides', () => {
    const c = controlesDeRef({})
    expect(c.mesures.ennoblisseur.laizeUtile).toBe(false)
    expect(c.mesures.malterre.laizeUtile).toBe(false)
    expect(mesuresManquantes(base)).toEqual([])
  })
  it('switched on per side, the ennoblisseur included', () => {
    const c = controlesDeRef({ controle_ennoblisseur_laize_utile: 1, controle_malterre_laize_utile: 0 })
    expect(c.mesures.ennoblisseur.laizeUtile).toBe(true)
    expect(c.mesures.malterre.laizeUtile).toBe(false)
  })
  it('a side stored 0 asks it no more than its other measures', () => {
    expect(controlesDeRef({ controle_ennoblisseur: 0, controle_ennoblisseur_laize_utile: 1 }).mesures.ennoblisseur.laizeUtile).toBe(false)
  })
  it('asked: 0 or absent is missing, right after the laize hors tout', () => {
    const d = { ...controlesDeRef({ controle_malterre_laize_utile: 1 }).mesures.malterre }
    expect(mesuresManquantes(base, d)).toEqual(['laize utile'])
    expect(mesuresManquantes({ ...base, laize: 0, laizeUtile: 0 }, d)).toEqual(['laize', 'laize utile'])
    expect(mesuresManquantes({ ...base, laizeUtile: 158 }, d)).toEqual([])
  })
  it('the laize utile alone keeps the side asked', () => {
    const c = controlesDeRef({ controle_ennoblisseur_laize: 0, controle_ennoblisseur_poids: 0, controle_ennoblisseur_stab: 0, controle_ennoblisseur_vrillage: 0, controle_ennoblisseur_laize_utile: 1 })
    expect(c.ennoblisseur).toBe(true)
  })
  it('its switch column', () => {
    expect(colonneMesure('ennoblisseur', 'laizeUtile')).toBe('controle_ennoblisseur_laize_utile')
    expect(colonneMesure('malterre', 'laizeUtile')).toBe('controle_malterre_laize_utile')
  })
})
