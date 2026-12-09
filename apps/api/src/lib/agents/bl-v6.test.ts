import { describe, expect, it } from 'vitest'
import { BL_PROMPT_V1, BL_PROMPT_V6, avecDefautsLus, controlerExtraction, defautsRelus, estBloquant, lisDefauts, normaliserExtraction, partiesDuPrompt, piecesACompter, roulesCombinees } from './bl-extraction.js'
import { PROMPT_BONTEMPS, PROMPT_TAD, PROMPTS_PROFILS_V6, profilDe, promptDe, reglesDe } from './bl-profils.js'
import { piecesComparees } from './bl-ennoblisseur-db.js'

// BL v6 (2026-12-09): each roll's defects for its bonification (LIVA #1449),
// and TAD's combined rolls (BL 346472, v5 feedback).

const tad = profilDe('tad')!

describe('a v6 prompt: v5\'s reading word for word, then the defects', () => {
  it('a version before v6 counts nothing', () => {
    for (const p of [BL_PROMPT_V1, PROMPT_TAD, PROMPT_BONTEMPS]) {
      expect(lisDefauts(p)).toBe(false)
      expect(partiesDuPrompt(p)).toEqual({ lecture: p, defauts: null })
    }
  })
  it('MATEL and TAD read exactly as v5, Bontemps copies its remarks; each counts its defects', () => {
    expect(partiesDuPrompt(BL_PROMPT_V6).lecture).toBe(BL_PROMPT_V1)
    expect(partiesDuPrompt(PROMPTS_PROFILS_V6.tad).lecture).toBe(PROMPT_TAD)
    expect(partiesDuPrompt(PROMPTS_PROFILS_V6.bontemps).lecture).not.toBe(PROMPT_BONTEMPS)
    for (const p of [BL_PROMPT_V6, ...Object.values(PROMPTS_PROFILS_V6)]) {
      expect(partiesDuPrompt(p).defauts).toMatch(/defauts_ponctuels[\s\S]*defauts_longs[\s\S]*defauts_a_compter/)
    }
    expect(partiesDuPrompt(PROMPTS_PROFILS_V6.tad).defauts).toContain('V = trou')
  })
  it('a v5 version (no prompts of its own) reads TAD with the v5 prompt, the v6 one with its stored prompt', () => {
    expect(promptDe(tad, { prompt: BL_PROMPT_V1 })).toBe(PROMPT_TAD)
    expect(promptDe(tad, { prompt: BL_PROMPT_V6, promptsProfils: PROMPTS_PROFILS_V6 })).toBe(PROMPTS_PROFILS_V6.tad)
  })
})

describe('avecDefautsLus: the code reads what it understands whole, the model the rest', () => {
  const e = normaliserExtraction({
    numero_commande: '9194', numero_bordereau: '109963A', ligne: 1, nombre_pieces: 4, poids_total: null, metrage_total: null,
    pieces: [
      { numero_piece: '3617/4', poids: 20.8, metrage: 74.2, observations: 'tirelles 2 taches, aiguille/5m' },
      { numero_piece: '3617/5', poids: 20.8, metrage: 73.5, observations: 'Nombreux défauts' },
      { numero_piece: '3617/6', poids: 21, metrage: 74.8, observations: '' },
      { numero_piece: '3617/7', poids: 21, metrage: 74.1, observations: '3 taches, 1aiguille/2m, Tirelles' },
    ],
  })
  it('only the observations the code cannot read whole are asked', () => {
    expect(piecesACompter(e)).toEqual([
      { numero_piece: '3617/4', observation: 'tirelles 2 taches, aiguille/5m' },
      { numero_piece: '3617/5', observation: 'Nombreux défauts' },
    ])
  })
  it('the model on its pieces, matched on the number; the code on the others; a piece left out = none read', () => {
    const lu = avecDefautsLus(e, { pieces: [
      { numero_piece: '3617/5', defauts_ponctuels: 0, defauts_longs: [], defauts_a_compter: true },
      { numero_piece: '3617/4', defauts_ponctuels: 2, defauts_longs: [{ nombre: 1, longueur_m: 5 }], defauts_a_compter: false },
    ] })
    expect(lu.pieces[0].defauts).toEqual({ ponctuels: 2, longs: [{ nombre: 1, longueurM: 5 }] })
    expect(lu.pieces[0].defauts_a_compter).toBeUndefined()
    expect(lu.pieces[1].defauts_a_compter).toBe(true)
    expect(lu.pieces[2].defauts).toEqual({ ponctuels: 0, longs: [] })
    expect(lu.pieces[3].defauts).toEqual({ ponctuels: 3, longs: [{ nombre: 1, longueurM: 2 }] })
    const sans = avecDefautsLus(e, { pieces: [] })
    expect(sans.pieces[0].defauts).toBeNull()
    expect(sans.pieces[3].defauts).toEqual({ ponctuels: 3, longs: [{ nombre: 1, longueurM: 2 }] })
    // The reading itself is never touched.
    expect(lu.pieces.map((p) => [p.numero_piece, p.poids, p.metrage, p.observations])).toEqual(e.pieces.map((p) => [p.numero_piece, p.poids, p.metrage, p.observations]))
  })
})

const piece = (numero_piece: string, poids: number | null, metrage: number | null, observations = '') =>
  ({ numero_piece, composants: [numero_piece], poids, metrage, observations })

describe('defects named without their number', () => {
  it('warn, never block: the BL is written and a person counts them at the réception', () => {
    const e = {
      numero_commande: '9194', numero_bordereau: '109963A', ligne: 1, numero_of: '', destinataire: '',
      nombre_pieces: 2, poids_total: 41.6, metrage_total: 147.7,
      pieces: [piece('3617/4', 20.8, 74.2, '2 taches'), { ...piece('3617/5', 20.8, 73.5, 'Nombreux défauts'), defauts_a_compter: true }],
    }
    const cs = controlerExtraction(e)
    expect(estBloquant(cs)).toBe(false)
    const c = cs.find((x) => x.code === 'defauts_a_compter')!
    expect(c.gravite).toBe('avertissement')
    expect(c.message).toContain('3617/5 (« Nombreux défauts »)')
  })
})

describe('the model reads, the code checks: defects counted differently', () => {
  const avec = (obs: string, ponctuels: number, longs: Array<{ nombre: number; longueurM: number }> = []) => ({ ...piece('3589/1', 20, 100, obs), defauts: { ponctuels, longs } })
  it('a figure in the observation: both readings must agree', () => {
    expect(defautsRelus([avec('2 taches, aiguille/5m', 2, [{ nombre: 1, longueurM: 5 }])])).toEqual([])
    // Counted twice by the model (backtest 2026-12-09).
    expect(defautsRelus([avec('1 salissure/2m', 1, [{ nombre: 1, longueurM: 2 }])])).toEqual([
      { numero: '3589/1', observation: '1 salissure/2m', tricobot: '2 (2,1 m)', relecture: '1 (2 m)' },
    ])
  })
  it('plain words are the model\'s alone; a piece left to a person is not compared', () => {
    expect(defautsRelus([avec('Traces noires début de pièce', 1)])).toEqual([])
    expect(defautsRelus([{ ...avec('3 taches, nombreux trous', 3), defauts_a_compter: true }])).toEqual([])
  })
  it('warns, never blocks', () => {
    const e = { numero_commande: '9194', numero_bordereau: '109963A', ligne: 1, numero_of: '', destinataire: '', nombre_pieces: 1, poids_total: 20, metrage_total: 100,
      pieces: [avec('1 salissure/2m', 1, [{ nombre: 1, longueurM: 2 }])] }
    const cs = controlerExtraction(e)
    expect(estBloquant(cs)).toBe(false)
    expect(cs.find((c) => c.code === 'defauts_relus')?.message).toContain('3589/1 « 1 salissure/2m » : Tricobot 2 (2,1 m), relecture 1 (2 m)')
  })
})

// BL 346472 (TAD, 2026-12-04): 3578/43 and 3578/44 combined into one roll.
const bl346472 = {
  numero_commande: '9098', numero_bordereau: '346472', ligne: null, numero_of: '532111', destinataire: '',
  nombre_pieces: 7, poids_total: 111.5, metrage_total: 309.2,
  pieces: [
    piece('3578/40', 19.3, 53.7), piece('3578/41', 20, 54.1), piece('3578/42', 19.7, 54.4), piece('3578/45', 19.4, 55.1),
    piece('3578/46', 19, 51), piece('3578/43', 5.1, 0), piece('3578/44', 9, 41),
  ],
}

describe('TAD combined rolls', () => {
  it('a run of weighed pieces at 0 m closed by a piece with a length', () => {
    expect(roulesCombinees(bl346472.pieces)).toEqual([[5, 6]])
    expect(roulesCombinees([piece('a', 5, 0), piece('b', 4, 0), piece('c', 9, 30)])).toEqual([[0, 1, 2]])
    // An unweighed piece at 0 m or a 0 m piece at the end is no combined roll.
    expect(roulesCombinees([piece('a', 0, 0), piece('b', 9, 30)])).toEqual([])
    expect(roulesCombinees([piece('a', 9, 30), piece('b', 5, 0)])).toEqual([])
  })
  it('on a TAD BL the roll is one roll for the métrage check (41 m for 14,1 kg is right)', () => {
    expect(controlerExtraction(bl346472, reglesDe(tad, 'bl')).some((c) => c.code === 'metrage_suspect')).toBe(false)
    // The same figures read as separate pieces (v5, or another dyer): 41 m for 9 kg is suspect.
    expect(controlerExtraction(bl346472, reglesDe(tad, 'mise_a_dispo')).some((c) => c.code === 'metrage_suspect')).toBe(true)
  })
  it('a confirmed roll gives each piece its own length for the comparison', () => {
    const roules = [{ pieces: ['3578/43', '3578/44'], metrage: 41, parPiece: [13, 28] }]
    const ps = piecesComparees(bl346472.pieces, roules)
    expect(ps.slice(5).map((p) => p.metrage)).toEqual([13, 28])
    expect(ps.slice(0, 5)).toEqual(bl346472.pieces.slice(0, 5))
    expect(piecesComparees(bl346472.pieces, undefined)).toEqual(bl346472.pieces)
  })
})
