import { describe, expect, it } from 'vitest'
import { anneeDemandee, assemblerEcritures, natureCompte, type LigneLue } from './finance-ecritures.js'

// Synthetic lines (never a real entry: the books name suppliers and pay).
function ligne(p: Partial<LigneLue> & Pick<LigneLue, 'num_mouvement' | 'num_ligne' | 'compte'>): LigneLue {
  return {
    date: '2026-03-12',
    journal: 'AC',
    libelle: 'Fournisseur exemple - facture 12',
    piece: 'FA12',
    debit: 0,
    credit: 0,
    echeance: null,
    lettrage: '',
    date_lettrage: null,
    analytique: '',
    statut: 'Validée',
    ...p,
  }
}

describe('natureCompte', () => {
  it('names an account by its longest known prefix', () => {
    expect(natureCompte('401000')).toBe('Fournisseurs')
    expect(natureCompte('40AMAZO')).toBe('Fournisseurs')
    expect(natureCompte('445660')).toBe('TVA déductible')
    expect(natureCompte('445710')).toBe('TVA collectée')
    expect(natureCompte('447000')).toBe('État')
    expect(natureCompte('512000')).toBe('Banque')
    expect(natureCompte('421000')).toBe('Rémunérations dues')
    expect(natureCompte('602110')).toBe('Charges')
  })

  it('says nothing of an account it cannot place', () => {
    expect(natureCompte('')).toBe('')
    expect(natureCompte('9ZZ')).toBe('')
  })
})

describe('anneeDemandee', () => {
  const maintenant = new Date(2026, 11, 24)

  it('keeps a plausible year', () => {
    expect(anneeDemandee('2025', maintenant)).toBe(2025)
    expect(anneeDemandee('2027', maintenant)).toBe(2027)
  })

  it('falls back to the current year', () => {
    expect(anneeDemandee(undefined, maintenant)).toBe(2026)
    expect(anneeDemandee('abc', maintenant)).toBe(2026)
    expect(anneeDemandee('1800', maintenant)).toBe(2026)
    expect(anneeDemandee('2028', maintenant)).toBe(2026)
  })
})

describe('assemblerEcritures', () => {
  const facture = [
    ligne({ num_mouvement: 7, num_ligne: 1, compte: '602110', debit: 100 }),
    ligne({ num_mouvement: 7, num_ligne: 3, compte: '40EXEMP', credit: 120, lettrage: 'A' }),
    ligne({ num_mouvement: 7, num_ligne: 2, compte: '445660', debit: 20 }),
  ]

  it('gives each entry the other lines of its mouvement, in Sage order', () => {
    const { ecritures } = assemblerEcritures('602110', [facture[0]], facture)
    expect(ecritures).toHaveLength(1)
    expect(ecritures[0].contreparties.map((c) => [c.compte, c.nature, c.debit, c.credit])).toEqual([
      ['445660', 'TVA déductible', 20, 0],
      ['40EXEMP', 'Fournisseurs', 0, 120],
    ])
  })

  it('never lists a line of the compte itself as a contrepartie', () => {
    const deux = [
      ligne({ num_mouvement: 9, num_ligne: 1, compte: '602110', debit: 60 }),
      ligne({ num_mouvement: 9, num_ligne: 2, compte: '602110', debit: 40 }),
      ligne({ num_mouvement: 9, num_ligne: 3, compte: '401000', credit: 100 }),
    ]
    const { ecritures } = assemblerEcritures('602110', deux.slice(0, 2), deux)
    expect(ecritures).toHaveLength(2)
    for (const e of ecritures) expect(e.contreparties.map((c) => c.compte)).toEqual(['401000'])
  })

  it('does not mix two mouvements that share a number on different dates', () => {
    const lignes = [
      ligne({ num_mouvement: 1, num_ligne: 1, compte: '602110', debit: 10, date: '2026-01-05' }),
      ligne({ num_mouvement: 1, num_ligne: 2, compte: '401000', credit: 10, date: '2026-01-05' }),
      ligne({ num_mouvement: 1, num_ligne: 2, compte: '512000', credit: 99, date: '2026-06-30' }),
    ]
    const { ecritures } = assemblerEcritures('602110', [lignes[0]], lignes)
    expect(ecritures[0].contreparties.map((c) => c.compte)).toEqual(['401000'])
  })

  it('prefers the name the balance gives an account', () => {
    const od = [
      ligne({ num_mouvement: 3, num_ligne: 1, compte: '641100', debit: 1000 }),
      ligne({ num_mouvement: 3, num_ligne: 2, compte: '645100', debit: 400 }),
    ]
    const { ecritures } = assemblerEcritures('641100', [od[0]], od, new Map([['645100', 'Cotisations URSSAF']]))
    expect(ecritures[0].contreparties[0].nature).toBe('Cotisations URSSAF')
  })

  it('totals to the centime, an avoir on the credit side', () => {
    const lignes = [
      ligne({ num_mouvement: 1, num_ligne: 1, compte: '602110', debit: 0.1 }),
      ligne({ num_mouvement: 2, num_ligne: 1, compte: '602110', debit: 0.2 }),
      ligne({ num_mouvement: 3, num_ligne: 1, compte: '602110', credit: 0.05 }),
    ]
    expect(assemblerEcritures('602110', lignes, lignes).totaux).toEqual({ debit: 0.3, credit: 0.05, solde: 0.25 })
  })

  it('trims what Sage pads', () => {
    const l = ligne({ num_mouvement: 1, num_ligne: 1, compte: '602110', journal: 'AC ', piece: ' FA1 ', libelle: ' x ' })
    const [e] = assemblerEcritures('602110', [l], [l]).ecritures
    expect([e.journal, e.piece, e.libelle]).toEqual(['AC', 'FA1', 'x'])
  })
})
