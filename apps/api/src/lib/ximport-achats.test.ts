import { describe, expect, it } from 'vitest'
import type { Ligne } from './factures-recues-regles.js'
import { ecritureAchat, fichierAchats, type FactureAExporter } from './ximport-achats.js'

const l = (montant_ht: number, tva: Ligne['tva'] = '20', compte = '624200'): Ligne => ({ designation: 'x', quantite: null, prix_unitaire: null, montant_ht, tva, compte })
const MAZET: FactureAExporter = {
  id: 8, type: 'facture', numero: '61118041', date_facture: '2026-11-30', date_echeance: '2026-12-30', devise: 'EUR',
  fournisseur_nom: 'MAZET MESSAGERIE SAS', compte_fournisseur: '40MAZET', lignes: [l(315.64), l(134.47)], total_ht: 450.11, total_tva: 90.02, total_ttc: 540.13,
}
const NOMS: Record<string, string> = { '40MAZET': 'MAZET', '624200': 'Transports sur ventes', '445667': 'TVA déductible 20 %' }
const libelle = (c: string) => NOMS[c] ?? ''
const vers = (f: Partial<FactureAExporter>, societe: 1 | 2 = 1) => {
  const r = ecritureAchat({ ...MAZET, ...f }, societe, libelle)
  if ('motif' in r) return r.motif
  const total = (s: string) => r.mouvement.lignes.filter((x) => x.sens === s).reduce((t, x) => t + Math.round(x.montant * 100), 0)
  expect(total('D')).toBe(total('C'))
  return r.mouvement.lignes.map((x) => `${x.compte} ${x.montant.toFixed(2)} ${x.sens}`)
}

describe('the purchase entry', () => {
  it('writes the record of the sales export, the other way round', () => {
    const r = ecritureAchat(MAZET, 1, libelle)
    if ('motif' in r) throw new Error(r.motif)
    expect(fichierAchats([r.mouvement])).toBe([
      '    1AC202611302026123061118041    40MAZET    61118041 MAZET MESSAGERIE       540.13C61118041          MAZET                             O2003',
      '    1AC20261130        61118041    624200     61118041 MAZET MESSAGERIE       450.11D61118041          Transports sur ventes             O2003',
      '    1AC20261130        61118041    445667     61118041 MAZET MESSAGERIE        90.02D61118041          TVA deductible 20 %               O2003',
    ].map((x) => `${x}\r\n`).join(''))
  })

  it('reverses an avoir, and a discount alone on its account', () => {
    expect(vers({ type: 'avoir' })).toEqual(['40MAZET 540.13 D', '624200 450.11 C', '445667 90.02 C'])
    expect(vers({ lignes: [l(500), l(-49.89, '20', '609100')] })).toEqual(['40MAZET 540.13 C', '624200 500.00 D', '609100 49.89 C', '445667 90.02 D'])
  })

  it('splits the charges and the rates, the printed VAT to the centime', () => {
    expect(vers({ lignes: [l(100), l(50, '5.5', '606100')], total_ht: 150, total_tva: 22.76, total_ttc: 172.76 }))
      .toEqual(['40MAZET 172.76 C', '624200 100.00 D', '606100 50.00 D', '445667 20.01 D', '445662 2.75 D'])
  })

  it('declares the VAT of an intra-EU purchase, due and deductible, on each company’s accounts', () => {
    const f = { lignes: [l(100, 'intracom')], total_ht: 100, total_tva: 0, total_ttc: 100 }
    expect(vers(f)).toEqual(['40MAZET 100.00 C', '624200 100.00 D', '445660 20.00 D', '445750 20.00 C'])
    expect(vers(f, 2)).toContain('445710 20.00 C')
  })

  it('books the VAT of a fixed asset on its own account, where there is one', () => {
    const f = { lignes: [l(450.11, '20', '215400')] }
    expect(vers(f)).toContain('445627 90.02 D')
    expect(vers(f, 2)).toBe('TVA sur immobilisation, à saisir dans Sage')
  })

  it('says why an invoice cannot leave', () => {
    expect(vers({ devise: 'USD' })).toBe('facture en USD, à saisir dans Sage')
    expect(vers({ total_ttc: 540 })).toBe('HT + TVA ne font pas le TTC')
    expect(vers({ lignes: [l(450)] })).toBe('les lignes ne font pas le total HT')
    expect(vers({ lignes: [l(450.11, 'exoneree')] })).toBe('la TVA des lignes ne fait pas le total TVA')
    expect(vers({ lignes: [l(450.11, 'autoliquidation')] })).toBe('TVA autoliquidée, à saisir dans Sage')
  })

  it('keeps the end of a long number, and gives a receipt one', () => {
    const piece = (f: Partial<FactureAExporter>) => { const r = ecritureAchat({ ...MAZET, ...f }, 1, libelle); return 'motif' in r ? '' : r.mouvement.piece }
    expect(piece({ numero: 'FAC-2026-11-000451' })).toBe('26-11-000451')
    expect(piece({ type: 'recu', numero: '' })).toBe('R8')
  })
})
