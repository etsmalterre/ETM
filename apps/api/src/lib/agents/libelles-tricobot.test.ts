import { describe, expect, it } from 'vitest'
import { estAncienLibelle, planifierLibelles } from './libelles-tricobot.js'
import { libelleActuel } from './triage/categories.js'

describe('libelleActuel', () => {
  it('reads a stored « ETM/… » label as « Tricobot/… »', () => {
    expect(libelleActuel('ETM')).toBe('Tricobot')
    expect(libelleActuel('ETM/Transport')).toBe('Tricobot/Transport')
    expect(libelleActuel('ETM/BL ennoblisseur/MATEL')).toBe('Tricobot/BL ennoblisseur/MATEL')
  })
  it('leaves any other name alone', () => {
    for (const n of ['Tricobot/Transport', 'ETMX/Autre', 'ETMA', 'etm/Autre', 'Clients/ETM/Autre', 'INBOX']) expect(libelleActuel(n)).toBe(n)
  })
})

describe('planifierLibelles', () => {
  it('renames every old label, nothing else', () => {
    const plan = planifierLibelles([
      { id: 'L1', nom: 'ETM' },
      { id: 'L2', nom: 'ETM/Transport' },
      { id: 'L3', nom: 'ETM/BL ennoblisseur/MATEL' },
      { id: 'L4', nom: 'Fournisseurs' },
      { id: 'L5', nom: 'ETMX' },
      { id: 'INBOX', nom: 'INBOX' },
    ])
    expect(plan).toEqual([
      { op: 'renommer', id: 'L1', de: 'ETM', vers: 'Tricobot' },
      { op: 'renommer', id: 'L3', de: 'ETM/BL ennoblisseur/MATEL', vers: 'Tricobot/BL ennoblisseur/MATEL' },
      { op: 'renommer', id: 'L2', de: 'ETM/Transport', vers: 'Tricobot/Transport' },
    ])
  })

  it('merges into a label the new API already created, the root last', () => {
    const plan = planifierLibelles([
      { id: 'L1', nom: 'ETM' },
      { id: 'L2', nom: 'ETM/Autre' },
      { id: 'L3', nom: 'ETM/Transport' },
      { id: 'N1', nom: 'Tricobot' },
      { id: 'N2', nom: 'tricobot/Autre' },
    ])
    expect(plan).toEqual([
      { op: 'fusionner', id: 'L2', de: 'ETM/Autre', vers: 'tricobot/Autre', versId: 'N2' },
      { op: 'renommer', id: 'L3', de: 'ETM/Transport', vers: 'Tricobot/Transport' },
      { op: 'fusionner', id: 'L1', de: 'ETM', vers: 'Tricobot', versId: 'N1' },
    ])
  })

  it('is idempotent: once moved, nothing to do', () => {
    expect(planifierLibelles([{ id: 'N1', nom: 'Tricobot' }, { id: 'N2', nom: 'Tricobot/Autre' }])).toEqual([])
    expect(planifierLibelles([])).toEqual([])
  })

  it('knows its labels by exact case', () => {
    expect(estAncienLibelle('ETM')).toBe(true)
    expect(estAncienLibelle('ETM/Autre')).toBe(true)
    expect(estAncienLibelle('etm/Autre')).toBe(false)
    expect(estAncienLibelle('ETM2')).toBe(false)
  })
})
