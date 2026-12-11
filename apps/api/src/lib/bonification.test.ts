import { describe, expect, it } from 'vitest'
import { analyserDefauts, bonificationReception, lireDefauts, metrageNet, poidsNet, validerBonification, bonificationDesDefauts, defautsDuModele } from './bonification.js'

// Real BL observations of MATEL and the tare / net MATEL wrote by hand on
// Simone Pérèle's tableau de métrage (prod, 2026-12-09).
const MATEL: Array<[string, number, number, number, number]> = [
  // observation, brut, net MATEL, tare MATEL
  ['2 défauts, 5 taches', 109.2, 108.5, 7, 0],
  ['1 trou', 107.9, 107.8, 1, 0],
  ['3 taches', 108.9, 108.6, 3, 0],
  ['2 taches, 2 défauts', 108.8, 108.4, 4, 0],
  ['1FC, 1 tache, 3 défauts', 106.5, 106, 5, 0],
  ['5 trous, 2 fausses coutures, tirelles', 100.8, 100.1, 7, 0],
  ['1 coupe, 3 taches, 2 défauts', 108, 107.4, 6, 0],
  ['1 FC, 4 taches, 1 défaut', 109.1, 108.5, 6, 0],
  ['1FC, aiguille/5m, 6 taches, 3 salissures', 109.8, 103.8, 11, 0],
  ['2 trous, 1aiguille/2m, 4 taches', 106.8, 104.2, 7, 0],
  ['1 cassure, 1 trou, 1 défaut, 6 taches', 108.5, 107.6, 9, 0],
  ['Tirelles', 103.4, 103.4, 0, 0],
  ['', 108.5, 108.5, 0, 0],
]

describe('lireDefauts — the charter as MATEL applies it', () => {
  it.each(MATEL)('« %s »', (obs, brut, net, tare) => {
    const d = lireDefauts(obs)
    expect(d.nbDefauts).toBe(tare)
    expect(metrageNet(brut, d.bonificationMl)).toBeCloseTo(net, 2)
  })

  it('reads a length in cm, a « sur N m », semicolons', () => {
    expect(lireDefauts('barre/30cm; 2 trous')).toEqual({ nbDefauts: 3, bonificationMl: 0.5 })
    expect(lireDefauts('1 barrure sur 3 m')).toEqual({ nbDefauts: 1, bonificationMl: 3 })
  })

  it('« N*Lm » is N long defects of L m each (MATEL, BL v5 corpus)', () => {
    expect(lireDefauts('3*2m mal uni')).toEqual({ nbDefauts: 3, bonificationMl: 6 })
    expect(lireDefauts('1 salissures, 5 TB, 2*3m mal uni')).toEqual({ nbDefauts: 8, bonificationMl: 6.6 })
    expect(lireDefauts('2 x 1,5 m barré')).toEqual({ nbDefauts: 2, bonificationMl: 3 })
    // The count anywhere in the part, before or after the length.
    expect(lireDefauts('2 taches, cassure 3*2m')).toEqual({ nbDefauts: 5, bonificationMl: 6.2 })
    expect(lireDefauts('2 taches, barrures blanches/2m*2')).toEqual({ nbDefauts: 4, bonificationMl: 4.2 })
  })

  it('« 1m50 » is 1,50 m', () => {
    expect(lireDefauts('aig sur 1m50')).toEqual({ nbDefauts: 1, bonificationMl: 1.5 })
  })

  it('a count before a length is one zone (Vincent 2026-12-11), a count times a length distinct pieces', () => {
    expect(lireDefauts('2 aig sur 1m50')).toEqual({ nbDefauts: 2, bonificationMl: 1.5 })
    expect(lireDefauts('2 passages TH/6m')).toEqual({ nbDefauts: 2, bonificationMl: 6 })
    expect(lireDefauts('3 taches, 2 barres/30cm')).toEqual({ nbDefauts: 5, bonificationMl: 0.6 })
    expect(analyserDefauts('2 aig sur 1m50').defauts).toEqual({ ponctuels: 0, longs: [{ nombre: 2, longueurM: 1.5, zone: true }] })
    // Unchanged: N*L, L*N, no count.
    expect(analyserDefauts('3*2m mal uni').defauts.longs).toEqual([{ nombre: 3, longueurM: 2 }])
    expect(analyserDefauts('barrures/2m*2').defauts.longs).toEqual([{ nombre: 2, longueurM: 2 }])
    expect(analyserDefauts('aiguille/5m').defauts.longs).toEqual([{ nombre: 1, longueurM: 5 }])
  })

  it('« mot*N » is N ponctual defects (MATEL, BL 109986A)', () => {
    expect(lireDefauts('Tirelles, cassures*4')).toEqual({ nbDefauts: 4, bonificationMl: 0.4 })
    expect(lireDefauts('taches * 2, 1 trou')).toEqual({ nbDefauts: 3, bonificationMl: 0.3 })
    expect(lireDefauts('trous x3')).toEqual({ nbDefauts: 3, bonificationMl: 0.3 })
    expect(analyserDefauts('Tirelles, cassures*4').complet).toBe(true)
    expect(analyserDefauts('1 salissure, *').complet).toBe(true)
    expect(lireDefauts('1 salissure, *')).toEqual({ nbDefauts: 1, bonificationMl: 0.1 })
    // A leading count and a trailing one: a form the rule does not know.
    expect(analyserDefauts('1 cassure*4').complet).toBe(false)
  })

  it('« /10 premiers m »: the roll\'s first or last metres are one long defect', () => {
    expect(lireDefauts('cassure/10 premiers m')).toEqual({ nbDefauts: 1, bonificationMl: 10 })
    expect(lireDefauts('2 taches, salissure/3 derniers m')).toEqual({ nbDefauts: 3, bonificationMl: 3.2 })
    expect(lireDefauts('Salissures/2m')).toEqual({ nbDefauts: 1, bonificationMl: 2 })
  })

  it('a « long » defect of 10 cm or less is a ponctual one', () => {
    expect(lireDefauts('1 maille coulée/5cm')).toEqual({ nbDefauts: 1, bonificationMl: 0.1 })
  })

  it('a decimal comma inside a length is not a separator', () => {
    expect(lireDefauts('12 trous, 1maille/2,5m')).toEqual({ nbDefauts: 13, bonificationMl: 3.7 })
  })
  it('a bare number is not a count (« 74,9 », a length in the wrong field)', () => {
    expect(lireDefauts('74,9')).toEqual({ nbDefauts: 0, bonificationMl: 0 })
    expect(lireDefauts('Défauts de tricotage, +20trous')).toEqual({ nbDefauts: 20, bonificationMl: 2 })
  })
  it('TAD codes: every number counts, ponctual (legend B V J R FC)', () => {
    expect(lireDefauts('2J 4V 5R')).toEqual({ nbDefauts: 11, bonificationMl: 1.1 })
    expect(lireDefauts('2J 3V 3R 1F')).toEqual({ nbDefauts: 9, bonificationMl: 0.9 })
    expect(lireDefauts('2e choix 3V 4R')).toEqual({ nbDefauts: 7, bonificationMl: 0.7 })
    expect(lireDefauts('2e choix, 16V *')).toEqual({ nbDefauts: 16, bonificationMl: 1.6 })
    expect(lireDefauts('2 TB')).toEqual({ nbDefauts: 2, bonificationMl: 0.2 })
  })
  it('null / blank reads nothing', () => {
    expect(lireDefauts(null)).toEqual({ nbDefauts: 0, bonificationMl: 0 })
    expect(lireDefauts('   ')).toEqual({ nbDefauts: 0, bonificationMl: 0 })
  })
})

describe('bonificationDesDefauts — what Tricobot read', () => {
  it('10 cm per ponctual defect, the length of a long one', () => {
    expect(bonificationDesDefauts({ ponctuels: 10, longs: [{ nombre: 1, longueurM: 5 }] })).toEqual({ nbDefauts: 11, bonificationMl: 6 })
    expect(bonificationDesDefauts({ ponctuels: 0, longs: [{ nombre: 2, longueurM: 0.05 }] })).toEqual({ nbDefauts: 2, bonificationMl: 0.2 })
  })
  it('a zone counts its length once; without `zone` (runs before 2026-12-11) each piece its length', () => {
    expect(bonificationDesDefauts({ ponctuels: 0, longs: [{ nombre: 2, longueurM: 1.5, zone: true }] })).toEqual({ nbDefauts: 2, bonificationMl: 1.5 })
    expect(bonificationDesDefauts({ ponctuels: 0, longs: [{ nombre: 2, longueurM: 1.5 }] })).toEqual({ nbDefauts: 2, bonificationMl: 3 })
    expect(defautsDuModele(0, [{ nombre: 2, longueur_m: 6, zone: true }])).toEqual({ ponctuels: 0, longs: [{ nombre: 2, longueurM: 6, zone: true }] })
    expect(defautsDuModele(0, [{ nombre: 2, longueur_m: 6, zone: false }])).toEqual({ ponctuels: 0, longs: [{ nombre: 2, longueurM: 6 }] })
  })
  it('defautsDuModele: null without figures, tolerant otherwise', () => {
    expect(defautsDuModele(undefined, undefined)).toBeNull()
    expect(defautsDuModele(3, [{ nombre: 1, longueur_m: '2,5' }])).toEqual({ ponctuels: 3, longs: [{ nombre: 1, longueurM: 2.5 }] })
  })
  it('wins over the text at the reception', () => {
    expect(bonificationReception({}, '2J 4V 5R', 50, { ponctuels: 2, longs: [] })).toEqual({ ok: true, nbDefauts: 2, bonificationMl: 0.2 })
  })
})

describe('validerBonification', () => {
  it('accepts a decimal comma and rounds', () => {
    expect(validerBonification('3', '0,35', 100)).toEqual({ ok: true, nbDefauts: 3, bonificationMl: 0.35 })
  })
  it('refuses a negative, a non-integer count, or a bonification as long as the roll', () => {
    expect(validerBonification(-1, 0, 100).ok).toBe(false)
    expect(validerBonification(1.5, 0, 100).ok).toBe(false)
    expect(validerBonification(1, -0.1, 100).ok).toBe(false)
    expect(validerBonification(1, 100, 100).ok).toBe(false)
  })
})

describe('poidsNet — rule of three', () => {
  it('poids × net ÷ brut', () => {
    expect(poidsNet(21.6, 109.8, 103.8)).toBe(20.42)
    expect(poidsNet(21.5, 108.1, 108.1)).toBe(21.5)
  })
  it('no length: the weight as is', () => {
    expect(poidsNet(20, 0, 0)).toBe(20)
  })
})

describe('bonificationReception', () => {
  it('reads the observation when nothing is typed', () => {
    expect(bonificationReception({}, '2 trous, 1aiguille/2m, 4 taches', 106.8)).toEqual({ ok: true, nbDefauts: 7, bonificationMl: 2.6 })
  })
  it('the typed figures win, validated', () => {
    expect(bonificationReception({ nb_defauts: 3, bonification_ml: 1 }, '2 trous', 100)).toEqual({ ok: true, nbDefauts: 3, bonificationMl: 1 })
    expect(bonificationReception({ nb_defauts: 3, bonification_ml: 200 }, '', 100).ok).toBe(false)
  })
  it('a reading longer than the roll keeps the count, no length', () => {
    expect(bonificationReception({}, 'aiguille/50m', 30)).toEqual({ ok: true, nbDefauts: 1, bonificationMl: 0 })
  })
})

describe('analyserDefauts: what the rule understands whole', () => {
  it('counts, lengths, TAD codes and « Tirelles » are understood', () => {
    for (const o of ['2 trous, 1aiguille/2m, 4 taches', '2J 4V 5R', 'Tirelles, 3 taches', '2e choix, 16V *', '3*2m mal uni', ''])
      expect(analyserDefauts(o).complet).toBe(true)
    expect(analyserDefauts('2 trous, 1aiguille/2m, 4 taches').defauts).toEqual({ ponctuels: 6, longs: [{ nombre: 1, longueurM: 2 }] })
  })
  it('plain words, a part opening on a word, a figure after the count are not', () => {
    for (const o of ['Traces noires début de pièce', 'Marbrures', 'tirelles 1 tache', 'tirelles 2 aig sur 1m50', '5 TB dont 2/2m', 'Trace noire à 5cm du bord/30m', '5J 1B 6V 11', '1TB, aiguille', '74,9', '?'])
      expect(analyserDefauts(o).complet).toBe(false)
  })
})
