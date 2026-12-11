import { describe, expect, it } from 'vitest'
import { mesurer } from '../competences.js'
import { pointDeFacture, type PointFacture } from './points.js'

const base: PointFacture = { agent_run: 'r', decision: 'saisie', mode: 'supervise', propose_le: '2026-12-11', valide_le: null, corrige: false, doute_justifie: null }

describe('one point per invoice Tricobot checked', () => {
  it('a « saisie » waits, then is validée or corrigée', () => {
    expect(pointDeFacture(base).statut).toBe('a_revoir')
    expect(pointDeFacture({ ...base, valide_le: '2026-12-11' }).statut).toBe('validee')
    expect(pointDeFacture({ ...base, valide_le: '2026-12-11', corrige: true }).statut).toBe('corrigee')
  })
  it('done alone: non revu until a person changes it', () => {
    expect(pointDeFacture({ ...base, mode: 'autonome', valide_le: '2026-12-11' })).toMatchObject({ statut: 'autonome', autonome: true })
    expect(pointDeFacture({ ...base, mode: 'autonome', valide_le: '2026-12-11', corrige: true })).toMatchObject({ statut: 'corrigee', autonome: true })
  })
  it('an « aide » is resolved by the person’s answer', () => {
    expect(pointDeFacture({ ...base, decision: 'aide' }).statut).toBe('a_revoir')
    expect(pointDeFacture({ ...base, decision: 'aide', valide_le: '2026-12-11', doute_justifie: false })).toMatchObject({ statut: 'resolue', douteJustifie: false })
  })
  it('the three measures read them', () => {
    const m = mesurer([
      pointDeFacture({ ...base, valide_le: 'x' }),
      pointDeFacture({ ...base, valide_le: 'x', corrige: true }),
      pointDeFacture({ ...base, decision: 'aide', valide_le: 'x', doute_justifie: true }),
    ])
    expect(m.fiabilite).toMatchObject({ num: 1, den: 2 })
    expect(m.autonomie).toMatchObject({ num: 2, den: 3 })
    expect(m.discernement).toMatchObject({ num: 1, den: 1 })
  })
})
