import { describe, it, expect } from 'vitest'
import {
  cleArticle, colorisBloquants, commandesBloquantes, messageRefusArchivage, messageRefusColoris,
  messageRefusUnite, type LigneOuverte,
} from './archive-ref-client.js'

const ligne = (numero: string, type: number, idreference: number): LigneOuverte => ({ numero, type, idreference })

describe('commandesBloquantes', () => {
  const lignes = [
    ligne('3944', 2, 639),
    ligne('3944', 2, 639), // two lines of the same order: listed once
    ligne('3957', 2, 639),
    ligne('3960', 2, 1697), // another fini
    ligne('3961', 1, 639),  // an écru line that happens to share the id
    ligne('3962', 3, 639),  // divers
  ]

  it('lists the open orders carrying the fini, once each, sorted', () => {
    expect(commandesBloquantes({ IDref_fini: 639, IDref_ecru: 0 }, lignes)).toEqual(['3944', '3957'])
  })

  it('reads a designation with a fini as a fini, even when the row also names its écru', () => {
    expect(commandesBloquantes({ IDref_fini: 1697, IDref_ecru: 639 }, lignes)).toEqual(['3960'])
  })

  it('matches a tombé de métier on écru lines only', () => {
    expect(commandesBloquantes({ IDref_fini: 0, IDref_ecru: 639 }, lignes)).toEqual(['3961'])
  })

  it('lets a reference no open order carries be archived', () => {
    expect(commandesBloquantes({ IDref_fini: 1809, IDref_ecru: 0 }, lignes)).toEqual([])
    expect(commandesBloquantes({ IDref_fini: 0, IDref_ecru: 0 }, lignes)).toEqual([])
  })

  it('sorts order numbers as numbers', () => {
    expect(commandesBloquantes({ IDref_fini: 5, IDref_ecru: 0 }, [ligne('10012', 2, 5), ligne('3999', 2, 5)]))
      .toEqual(['3999', '10012'])
  })
})

describe('messageRefusArchivage', () => {
  it('names the one order', () => {
    expect(messageRefusArchivage(['3944']))
      .toBe('Cette référence est sur une commande non soldée (N° 3944) : elle ne peut pas être archivée.')
  })

  it('names several orders and counts the ones beyond five', () => {
    expect(messageRefusArchivage(['1', '2'])).toContain('des commandes non soldées (N° 1, N° 2)')
    expect(messageRefusArchivage(['1', '2', '3', '4', '5', '6', '7'])).toContain('N° 5 et 2 autres)')
    expect(messageRefusArchivage(['1', '2', '3', '4', '5', '6'])).toContain('N° 5 et 1 autre)')
  })
})

describe('colorisBloquants', () => {
  const l = (numero: string, type: number, idreference: number, idcolori: number): LigneOuverte => ({ numero, type, idreference, idcolori })
  const lignes = [
    l('3944', 2, 639, 12),
    l('3957', 2, 639, 12),
    l('3957', 2, 639, 15),
    l('3960', 2, 700, 14), // the same coloris id on another article
    l('3961', 1, 639, 14), // an écru line sharing the ids
  ]

  it('keeps only the removed coloris an open order of the reference carries', () => {
    expect(colorisBloquants({ IDref_fini: 639, IDref_ecru: 0 }, [12, 14], lignes))
      .toEqual({ coloris: [12], numeros: ['3944', '3957'] })
  })

  it('lets a coloris no open order carries go', () => {
    expect(colorisBloquants({ IDref_fini: 639, IDref_ecru: 0 }, [14, 99], lignes)).toEqual({ coloris: [], numeros: [] })
    expect(colorisBloquants({ IDref_fini: 639, IDref_ecru: 0 }, [], lignes)).toEqual({ coloris: [], numeros: [] })
  })

  it('reads a tombé de métier on écru lines', () => {
    expect(colorisBloquants({ IDref_fini: 0, IDref_ecru: 639 }, [14], lignes)).toEqual({ coloris: [14], numeros: ['3961'] })
  })

  it('never blocks on a line without a coloris', () => {
    expect(colorisBloquants({ IDref_fini: 639, IDref_ecru: 0 }, [0], [l('1', 2, 639, 0)])).toEqual({ coloris: [], numeros: [] })
  })
})

describe('the other refusals', () => {
  it('says why the unit may not change', () => {
    expect(messageRefusUnite(['3944']))
      .toBe('Cette référence est sur une commande non soldée (N° 3944) : son unité de vente ne peut pas changer.')
  })

  it('names the coloris and the orders', () => {
    expect(messageRefusColoris(['0806 Blanc Malterre'], ['3944']))
      .toBe('Le coloris 0806 Blanc Malterre est sur une commande non soldée (N° 3944) : il ne peut pas être retiré.')
    expect(messageRefusColoris(['Blanc', 'Marine'], ['1', '2']))
      .toBe('Les coloris Blanc, Marine sont sur des commandes non soldées (N° 1, N° 2) : ils ne peuvent pas être retirés.')
  })

  it('keys an article by line type and internal reference', () => {
    expect(cleArticle({ IDref_fini: 1697, IDref_ecru: 639 })).toBe('2:1697')
    expect(cleArticle({ IDref_fini: 0, IDref_ecru: 639 })).toBe('1:639')
  })
})
