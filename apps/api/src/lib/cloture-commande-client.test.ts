import { describe, expect, it } from 'vitest'
import { articleDe, lireALiberer, piecesNonAcceptees, refusCloture, type PieceReservee } from './cloture-commande-client.js'

const piece = (forme: 'fini' | 'ecru', id: number, numero: string): PieceReservee => ({
  forme, id, numero, lot: 'MA102137', article: '228/122 - 2005 DTM Black Lace 61735/2',
  poids: 21.2, metrage: 105.3, lieu: 'MATEL', etat: forme === 'fini' ? 'Validé' : null, en_teinture: false,
})

// Order 2717 (LIVA #1433): closed in February 2024 with two rolls of 228/122 still reserved to it.
const CDE_2717 = [piece('fini', 101, '2418/19'), piece('fini', 102, '2418/20')]

describe('an article reads « REF - coloris »', () => {
  it('joins the reference and its coloris with a spaced hyphen', () => {
    expect(articleDe('280A', ' BLANC 90200 ')).toBe('280A - BLANC 90200')
  })
  it('is the reference alone without a coloris', () => {
    expect(articleDe('E062', null)).toBe('E062')
    expect(articleDe('E062', '  ')).toBe('E062')
  })
})

describe('closing an order with pieces in stock still reserved to it', () => {
  it('lets an order with nothing reserved in stock be closed', () => {
    expect(refusCloture([])).toBeNull()
  })

  it('refuses, counts the pieces and hands them back (order 2717)', () => {
    const refus = refusCloture(CDE_2717)
    expect(refus?.error).toBe('pieces_en_stock_reservees')
    expect(refus?.message).toBe(
      '2 pièces en stock sont encore réservées à cette commande : expédiez-les ou libérez-les avant de clôturer.',
    )
    expect(refus?.pieces.map((p) => p.numero)).toEqual(['2418/19', '2418/20'])
  })

  it('speaks in the singular for one piece', () => {
    expect(refusCloture([CDE_2717[0]])?.message).toBe(
      '1 pièce en stock est encore réservée à cette commande : expédiez-la ou libérez-la avant de clôturer.',
    )
  })

  it('says the list changed when a piece was reserved after the person saw it', () => {
    expect(refusCloture(CDE_2717, true)?.message).toBe(
      'La réservation a changé entre-temps : 2 pièces en stock sont encore réservées à cette commande. Vérifiez la liste avant de clôturer.',
    )
  })
})

describe('what the person agreed to release', () => {
  it('accepts nothing when nothing was sent: every piece still refuses', () => {
    expect(piecesNonAcceptees(CDE_2717, lireALiberer(undefined))).toEqual(CDE_2717)
  })

  it('accepts the pieces named, by form', () => {
    expect(piecesNonAcceptees(CDE_2717, { fini: [101, 102], ecru: [] })).toEqual([])
  })

  it('keeps a piece reserved in between: it was never shown', () => {
    const depuis = [...CDE_2717, piece('fini', 103, '2418/21')]
    expect(piecesNonAcceptees(depuis, { fini: [101, 102], ecru: [] }).map((p) => p.numero)).toEqual(['2418/21'])
  })

  it('never takes a fini id for an écru piece of the same id', () => {
    const ecru = piece('ecru', 101, '3550/16')
    expect(piecesNonAcceptees([ecru], { fini: [101], ecru: [] })).toEqual([ecru])
    expect(piecesNonAcceptees([ecru], { fini: [], ecru: [101] })).toEqual([])
  })

  it('reads ids only from a request body, each once', () => {
    expect(lireALiberer({ fini: [101, '102', 101, -3, 'x', 1.5], ecru: null })).toEqual({ fini: [101, 102], ecru: [] })
    expect(lireALiberer('tout')).toEqual({ fini: [], ecru: [] })
    expect(lireALiberer(true)).toEqual({ fini: [], ecru: [] })
  })
})
