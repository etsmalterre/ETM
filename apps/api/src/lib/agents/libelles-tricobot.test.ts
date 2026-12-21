import { describe, expect, it } from 'vitest'
import { estAncienLibelle, estLibelleDeTri, planifierLibelles, planifierRetrait } from './libelles-tricobot.js'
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

describe('planifierRetrait (a label = an agent really handled the mail)', () => {
  const l = (nom: string) => ({ id: `id:${nom}`, nom })
  const ops = (noms: string[], achats: boolean) => planifierRetrait(noms.map(l), achats).map((x) => [x.op, x.nom])

  it('takes the sorting out, nested labels first, and keeps the agents\' own', () => {
    expect(ops(['Tricobot', 'Tricobot/BL ennoblisseur', 'Tricobot/BL ennoblisseur/MATEL', 'Tricobot/Administratif', 'Tricobot/BL traité', 'Tricobot/BL à vérifier'], false)).toEqual([
      ['supprimer', 'Tricobot/BL ennoblisseur/MATEL'],
      ['supprimer', 'Tricobot/Administratif'],
      ['garder', 'Tricobot/BL à vérifier'],
      ['supprimer', 'Tricobot/BL ennoblisseur'],
      ['garder', 'Tricobot/BL traité'],
      ['garder', 'Tricobot'],
    ])
  })
  it('« Achat » is filtered where purchases are followed, removed elsewhere', () => {
    expect(ops(['Tricobot/Achat'], true)).toEqual([['filtrer', 'Tricobot/Achat']])
    expect(ops(['Tricobot/Achat'], false)).toEqual([['supprimer', 'Tricobot/Achat']])
  })
  it('never plans a label outside Tricobot, never removes one it does not know', () => {
    expect(ops(['ADV', 'Transport', 'Tricobots', 'Tricobots/Transport', 'ETM/Transport'], false)).toEqual([])
    expect(ops(['Tricobot/À moi', 'Tricobot/Transport/DSV'], false).map(([op]) => op)).toEqual(['garder', 'garder'])
    expect(estLibelleDeTri('Transport')).toBe(false)
  })
})
