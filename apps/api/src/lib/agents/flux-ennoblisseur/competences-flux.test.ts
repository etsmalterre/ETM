import { describe, expect, it } from 'vitest'
import { apportMesures, mesurer, type PointMesure } from '../competences.js'
import type { AgentRun, Evaluation } from '../store.js'
import { pointSelonPilote, pointsBl, referenceBl } from './competences-flux.js'

const par = { id: 1, nom: 'Pilote' }
const run = (o: Partial<AgentRun>): AgentRun => ({
  id: 'r', slug: 'bl-ennoblisseur', createdAt: '2026-11-03T10:00:00Z', source: 'triage', mode: 'actif', fichiers: [], version: 4, model: '',
  statut: 'ecrit', resultat: {}, resume: '', coutUsd: 0, dureeMs: 0, ...o,
})
const note = (n: Evaluation['note']): Evaluation => ({ note: n, commentaire: '', par, le: '2026-11-04T15:00:00Z' })
const verifie = { statutAvant: 'a_verifier' as const, commentaire: '', par, le: '2026-11-04T15:04:00Z' }

describe('the BL point of a run in service', () => {
  it('a BL written is a saisie: its score is the fiabilité', () => {
    expect(pointsBl([run({})])).toMatchObject([{ decision: 'saisie', statut: 'a_revoir' }])
    expect(pointsBl([run({ evaluation: note('reussite') })])).toMatchObject([{ decision: 'saisie', statut: 'validee' }])
    expect(pointsBl([run({ evaluation: note('echec') })])).toMatchObject([{ decision: 'saisie', statut: 'corrigee' }])
  })

  it('a BL Tricobot received alone is an autonomous point: non revu, then judged by a correction', () => {
    const seul = { ecriture: { seul: { le: '2026-12-14T15:33:00Z', rouleaux: 12 } } }
    expect(pointsBl([run({ resultat: seul })])).toMatchObject([{ decision: 'saisie', statut: 'autonome', autonome: true }])
    // A roll corrected afterwards scores the run (échec): corrected, and still done alone.
    expect(pointsBl([run({ resultat: seul, evaluation: note('echec') })])).toMatchObject([{ decision: 'saisie', statut: 'corrigee', autonome: true }])
    // Drawn alone but left to a person (a check was raised): an ordinary supervised point.
    const refuse = pointsBl([run({ resultat: { ecriture: { seulRefuse: 'Un contrôle a été levé sur ce BL : il attend une personne.' } } })])
    expect(refuse).toMatchObject([{ decision: 'saisie', statut: 'a_revoir' }])
    expect(refuse[0].autonome).toBeUndefined()
    expect(mesurer(pointsBl([run({ resultat: seul })]))).toMatchObject({ nonRevus: 1, aRevoir: 0 })
  })

  it('a BL left to a person is an aide: the score a pilot gives it says whether asking was right', () => {
    // Blocked on a roll printed twice, the person had it cut: asking was right.
    expect(pointsBl([run({ statut: 'verifie', verification: verifie, evaluation: note('reussite') })]))
      .toMatchObject([{ decision: 'aide', statut: 'resolue', douteJustifie: true }])
    // Blocked on « 9040+9045 » while everything could be resolved: it could decide alone.
    expect(pointsBl([run({ statut: 'verifie', verification: verifie, evaluation: note('echec') })]))
      .toMatchObject([{ decision: 'aide', statut: 'resolue', douteJustifie: false }])
    // Scored before anyone marked it « vérifié »: judged all the same.
    expect(pointsBl([run({ statut: 'a_verifier', evaluation: note('reussite') })]))
      .toMatchObject([{ decision: 'aide', statut: 'resolue', douteJustifie: true }])
  })

  it('an aide nobody scored still waits, even once handled by hand', () => {
    expect(pointsBl([run({ statut: 'a_verifier' })])).toMatchObject([{ decision: 'aide', statut: 'a_revoir', douteJustifie: null }])
    expect(pointsBl([run({ statut: 'verifie', verification: verifie })])).toMatchObject([{ decision: 'aide', statut: 'a_revoir', douteJustifie: null }])
  })

  it('an error checked by hand, a duplicate, an ignored mail and a PDF test are no point', () => {
    expect(pointsBl([
      run({ statut: 'verifie', verification: { ...verifie, statutAvant: 'erreur' } }),
      run({ statut: 'deja_importe' }),
      run({ statut: 'ignore' }),
      run({ statut: 'erreur' }),
      run({ source: 'essai_manuel' }),
    ])).toEqual([])
  })

  it('the discernement counts the scored requests only, never the unscored ones as justified', () => {
    const points = pointsBl([
      run({ statut: 'verifie', verification: verifie, evaluation: note('reussite') }),
      run({ statut: 'verifie', verification: verifie, evaluation: note('echec') }),
      run({ statut: 'verifie', verification: verifie }),
      run({ evaluation: note('reussite') }),
    ])
    const m = mesurer(points)
    expect(m.discernement).toMatchObject({ num: 1, den: 2 })
    expect(m.fiabilite).toMatchObject({ num: 1, den: 1 })
    expect(m.autonomie).toMatchObject({ num: 1, den: 4 })
    expect(m.aRevoir).toBe(1)
  })

  it('one run brings one point to the measures that apply to it', () => {
    const z = { plus: 0, moins: 0, attente: 0, nonRevu: 0 }
    // It asked and was right to: nothing on the fiabilité, −1 autonomie, +1 discernement.
    expect(apportMesures(pointsBl([run({ statut: 'verifie', verification: verifie, evaluation: note('reussite') })])))
      .toEqual({ fiabilite: z, autonomie: { ...z, moins: 1 }, discernement: { ...z, plus: 1 } })
    // It asked, nobody judged yet.
    expect(apportMesures(pointsBl([run({ statut: 'a_verifier' })])))
      .toEqual({ fiabilite: z, autonomie: { ...z, moins: 1 }, discernement: { ...z, attente: 1 } })
    // It acted and was corrected at the réception.
    expect(apportMesures(pointsBl([run({ evaluation: note('echec') })])))
      .toEqual({ fiabilite: { ...z, moins: 1 }, autonomie: { ...z, plus: 1 }, discernement: z })
  })
})

describe('what a BL run is about', () => {
  it('is its lot once resolved, else the bordereau as printed, else nothing', () => {
    expect(referenceBl(run({ resultat: { resolution: { lot: 'MA109675' }, extraction: { numero_bordereau: '109675A' } } }))).toBe('Lot MA109675')
    expect(referenceBl(run({ resultat: { resolution: null, extraction: { numero_bordereau: '109675A' } } }))).toBe('BL 109675A')
    expect(referenceBl(run({ statut: 'erreur', resultat: {} }))).toBeNull()
  })
})

describe('a pilot’s score set in Agents IA over a stored point', () => {
  const point = (o: Partial<PointMesure>): PointMesure => ({ decision: 'saisie', statut: 'validee', le: '2026-12-17T10:13:00Z', proposition: null, ...o })
  const pilote = (n: Evaluation['note'], avant: Evaluation['avant'] = null): Evaluation => ({ ...note(n), avant })

  it('has the last word: a correction judged unfair, a BL done alone and checked (2026-12-21)', () => {
    const points = [
      pointSelonPilote(point({ statut: 'corrigee' }), pilote('reussite', note('echec'))),
      pointSelonPilote(point({ statut: 'autonome', autonome: true }), pilote('reussite')),
    ]
    expect(points[1].autonome).toBe(true)
    expect(mesurer(points)).toMatchObject({ fiabilite: { num: 2, den: 2 }, nonRevus: 0 })
    expect(pointSelonPilote(point({}), pilote('echec'))).toMatchObject({ statut: 'corrigee' })
  })

  it('settles an aide: was it right to ask?', () => {
    const aide = point({ decision: 'aide', statut: 'a_revoir' })
    expect(pointSelonPilote(aide, pilote('reussite'))).toMatchObject({ statut: 'resolue', douteJustifie: true })
    expect(pointSelonPilote(aide, pilote('echec'))).toMatchObject({ statut: 'resolue', douteJustifie: false })
  })

  it('leaves the point alone without a pilot’s score, or once ETM scored the run again', () => {
    const p = point({ statut: 'corrigee' })
    expect(pointSelonPilote(p, null)).toBe(p)
    expect(pointSelonPilote(p, undefined)).toBe(p)
    expect(pointSelonPilote(p, note('echec'))).toBe(p)
  })
})
