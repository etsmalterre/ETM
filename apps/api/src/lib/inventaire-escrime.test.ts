// The fencing stock in the yearly inventory: MFProd's lines, depreciated here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MfprodInjoignable, lignesEscrime, versLigneStock, type LigneMfprod } from './inventaire-escrime.js'
import {
  etatDepuisLignes, lireCleProbleme, naturesDe, problemesDesLignes, totalDesEtats, versLigneInventaire,
} from './inventaire.js'
import { reglesDepreciation } from './valorisation-stock.js'

const ligne = (p: Partial<LigneMfprod> = {}): LigneMfprod => ({
  objet: 'piste', id: 1040, magasin: 'Ets Malterre', reference: 'Piste 17 m - Bleue - 1er Choix', numero: '11221402',
  date: '2026-01-27', quantite: 1, unite: 'piste', prixUnitaire: 924.82, declasse: false, alerte: null, ...p,
})
const JOUR = '2026-12-31'

describe('versLigneStock', () => {
  it('applies the pieces’ scale: 0 % under a year, 50 % to two, 90 % beyond or without a date', () => {
    const taux = (date: string | null) => versLigneStock(ligne({ date }), JOUR).taux
    expect([taux('2026-01-27'), taux('2025-06-01'), taux('2024-01-17'), taux(null)]).toEqual([0, 0.5, 0.9, 0.9])
  })
  it('takes 90 % off a downgraded or second-hand piste, however recent', () => {
    const l = versLigneStock(ligne({ declasse: true }), JOUR)
    expect(l.taux).toBe(0.9)
    expect(l.net).toBeCloseTo(92.48, 2)
    expect(l.trancheLabel).toBe('Déclassé ou occasion')
    expect(reglesDepreciation('escrime')[0]).toBe("Pistes déclassées ou d'occasion : -90 %")
  })
  it('multiplies by the quantity and keeps the unit', () => {
    const l = versLigneInventaire(versLigneStock(ligne({ objet: 'achat', quantite: 44, unite: 'pièce', prixUnitaire: 20 }), JOUR))
    expect(l).toMatchObject({ poids: 44, unite: 'pièce', prixKg: 20, brut: 880 })
  })
})

describe('the escrime état', () => {
  it('counts in the euros of the inventory, never in its kilos', () => {
    const etat = etatDepuisLignes('escrime', [versLigneInventaire(versLigneStock(ligne(), JOUR))])
    const total = totalDesEtats([{ type: 'fil', lignes: 1, poids: 100, brut: 500, net: 500 }, etat])
    expect(total).toMatchObject({ lignes: 2, poids: 100 })
    expect(total.brut).toBeCloseTo(1424.82, 2)
  })
})

describe('its lines to check', () => {
  const problemes = (p: Partial<LigneMfprod>) => problemesDesLignes([versLigneStock(ligne(p), JOUR)], new Map())

  it('says what MFProd says of a missing price, under a key of its own', () => {
    const [p] = problemes({ objet: 'article', id: 12002, unite: 'pièce', alerte: 'Aucune commande : valorisé à 0 €.' })
    expect(p).toMatchObject({ cle: 'mf_article-12002-cout_incomplet', lienErp: null, detail: 'Aucune commande : valorisé à 0 €.' })
    expect(lireCleProbleme(p.cle)).toEqual({ objet: 'mf_article', id: 12002, nature: 'cout_incomplet' })
  })
  it('asks for a missing date only where the age changes the value', () => {
    expect(problemes({ date: null })[0]).toMatchObject({ nature: 'date_manquante', lienMfprod: '/stock/pistes/1040' })
    expect(naturesDe(versLigneStock(ligne({ date: null, declasse: true }), JOUR))).toEqual([])
    expect(naturesDe(versLigneStock(ligne({ date: null, prixUnitaire: 0 }), JOUR))).toEqual([])
  })
})

describe('lignesEscrime', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock.mockReset())
    vi.stubEnv('MFPROD_API_URL', 'http://mf/api')
    vi.stubEnv('MFPROD_TOKEN', 'secret')
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

  it('reads MFProd with the shared secret', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ lignes: [ligne()] }) })
    expect(await lignesEscrime(JOUR)).toHaveLength(1)
    expect(fetchMock.mock.calls[0][0]).toBe('http://mf/api/mps/inventaire')
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ 'x-mfprod-token': 'secret' })
  })
  it('fails when MFProd is down, refuses or is not configured: never an escrime at 0 €', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    await expect(lignesEscrime(JOUR)).rejects.toBeInstanceOf(MfprodInjoignable)
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401 })
    await expect(lignesEscrime(JOUR)).rejects.toBeInstanceOf(MfprodInjoignable)
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({}) })
    await expect(lignesEscrime(JOUR)).rejects.toBeInstanceOf(MfprodInjoignable)
    vi.stubEnv('MFPROD_API_URL', '')
    await expect(lignesEscrime(JOUR)).rejects.toBeInstanceOf(MfprodInjoignable)
  })
})
