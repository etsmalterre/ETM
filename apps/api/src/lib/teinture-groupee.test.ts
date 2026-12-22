import { describe, expect, it } from 'vitest'
import { baisseTeinture, candidatsDe, deuxNiveaux, mailInvitation, mailOccasion, prixGroupe, prixReconnu, prochainPalier, type Achat } from './teinture-groupee.js'

// MATEL's « simple teinture » (extract).
const bandes = [
  { quantite_mini: 0, quantite_maxi: 15, prix: 17.83 },
  { quantite_mini: 16, quantite_maxi: 20, prix: 15.42 },
  { quantite_mini: 21, quantite_maxi: 40, prix: 12.29 },
  { quantite_mini: 41, quantite_maxi: 60, prix: 10.75 },
  { quantite_mini: 61, quantite_maxi: 80, prix: 9.4 },
  { quantite_mini: 81, quantite_maxi: 300, prix: 8.05 },
  { quantite_mini: 301, quantite_maxi: 999999, prix: 4.82 },
]
const achat = (idclient: number, idcommande: number, date: string, quantite: number, unite = 3, idcolori = 7): Achat => ({ idclient, idcolori, idcommande, date, quantite, unite })

describe('prochainPalier', () => {
  it('names the next cheaper band and the missing kilos', () => {
    expect(prochainPalier(bandes, 60)).toEqual({ a_partir_de: 61, manque: 1 })
    expect(prochainPalier(bandes, 80.4)).toEqual({ a_partir_de: 81, manque: 1 })
  })
  it('is null once the dyer’s price no longer falls, or without a tariff', () => {
    expect(prochainPalier(bandes, 320)).toBeNull()
    expect(prochainPalier([], 60)).toBeNull()
  })
})

describe('baisseTeinture', () => {
  it('compares the bands with and without the added weight', () => {
    expect(baisseTeinture(bandes, 60, 41)).toBe(25)
    expect(baisseTeinture(bandes, 90, 20)).toBe(0)
  })
})

describe('candidatsDe', () => {
  const p = { rendement: 2, kgLigne: 60, bandes }
  it('counts orders, not lines, and takes the median quantity', () => {
    const [c] = candidatsDe([achat(1, 10, '20260301', 40), achat(1, 10, '20260301', 60), achat(1, 11, '20260801', 200), achat(1, 12, '20260601', 120)], p)
    expect(c).toMatchObject({ idclient: 1, achats: 3, dernier: '20260801', quantite: 120, kg: 60, unite: 3 })
  })
  it('puts the regulars first, then the latest buyer', () => {
    const r = candidatsDe([achat(1, 10, '20261101', 100), achat(2, 20, '20260201', 100), achat(2, 21, '20260301', 100), achat(3, 30, '20261201', 100)], p)
    expect(r.map((c) => c.idclient)).toEqual([2, 3, 1])
  })
  it('reads the gain on both sides: a big line gains nothing, the small buyer a lot', () => {
    expect(candidatsDe([achat(1, 10, '20261101', 40)], { ...p, kgLigne: 400 })[0]).toMatchObject({ kg: 20, baisse: 69, baisse_ligne: 0 })
  })
  it('leaves out who only buys cuts', () => {
    expect(candidatsDe([achat(1, 10, '20261101', 5)], p)).toEqual([])
  })
  it('reads a kilo line as kilos', () => {
    expect(candidatsDe([achat(1, 10, '20261101', 50, 1)], p)[0]).toMatchObject({ kg: 50, quantite: 50, unite: 1 })
  })
})

describe('deuxNiveaux', () => {
  const p = { rendement: 2, kgLigne: 60, bandes }
  const achats = [achat(1, 10, '20260301', 100), achat(1, 11, '20260401', 100, 3, 8), achat(2, 20, '20260501', 100, 3, 8), achat(2, 20, '20260501', 60, 3, 9)]
  it('puts a buyer of the coloris in the first level only, the others in the second', () => {
    const r = deuxNiveaux(achats, 7, true, p)
    expect(r.memeColoris.map((c) => c.idclient)).toEqual([1])
    expect(r.autreColoris.map((c) => c.idclient)).toEqual([2])
    // One order, two coloris: two dyeings of 50 and 30 kg, not one of 80.
    expect(r.autreColoris[0]).toMatchObject({ achats: 1, kg: 40, idcolori: 8 })
  })
  it('never offers a colour that belongs to one client', () => {
    const r = deuxNiveaux(achats, 7, false, p)
    expect(r.memeColoris).toHaveLength(1)
    expect(r.autreColoris).toEqual([])
  })
  it('wants a real saving for the second level', () => {
    // 100 kg join 90: same band, nothing to offer; 70 kg join 60: 9.40 → 8.05, 14 %.
    expect(deuxNiveaux([achat(2, 20, '20260501', 200, 3, 8)], 7, true, { ...p, kgLigne: 90 }).autreColoris).toEqual([])
    expect(deuxNiveaux([achat(2, 20, '20260501', 140, 3, 8)], 7, true, p).autreColoris[0]).toMatchObject({ baisse: 14 })
  })
})

describe('prixGroupe', () => {
  const p = { normal: 20.67, teinteKg: 14, kg: 21, kgLigne: 200, bandes, unite: 3, rendement: 2.5 }
  it('takes off the dyeing saving only, per metre', () => {
    // 14 × (1 − 8.05 / 12.29) = 4.83 €/kg, 1.932 €/Ml
    expect(prixGroupe(p)).toBe(18.74)
  })
  it('takes it off per kilo on a kilo line', () => {
    expect(prixGroupe({ ...p, normal: 50, unite: 1 })).toBe(45.18)
  })
  it('shows nothing when the pass does not get cheaper', () => {
    expect(prixGroupe({ ...p, kg: 100, kgLigne: 50 })).toBeNull()
    expect(prixGroupe({ ...p, bandes: [] })).toBeNull()
  })
})

describe('prixReconnu', () => {
  it('refuses a price above what the client really paid for as much', () => {
    expect(prixReconnu(20.67, 51, { quantite: 51, prix: 21.42 })).toBe(true)
    expect(prixReconnu(20.67, 51, { quantite: 51, prix: 15 })).toBe(false)
    expect(prixReconnu(20.67, 51, null)).toBe(true)
  })
  it('does not compare with a much larger order', () => {
    expect(prixReconnu(20.67, 51, { quantite: 500, prix: 9 })).toBe(true)
  })
})

describe('mailInvitation', () => {
  it('shows the example with the normal price struck through', () => {
    const m = mailInvitation({ article: 'X', dernier: '20260812', reponseLe: '20270104', exemple: { quantite: 51, unite: 3, normal: 20.67, groupe: 17.4 } })
    expect(m.body).toContain('pour 51 mètres : **17,40 € HT le mètre** au lieu de ~~20,67 €~~.')
  })
  it('never says that another client is ordering', () => {
    const m = mailInvitation({ article: '128A - 0806 Noir Malterre', dernier: '20260812', reponseLe: '20270104' })
    expect(m.body).toContain('avant le 04/01/2027')
    expect(m.body).toContain('dernière commande le 12/08/2026')
    expect(m.body).not.toMatch(/autre client|un client/i)
  })
})

describe('mailOccasion', () => {
  it('offers the colour, without the usual purchases, another client or an invitation to join', () => {
    const m = mailOccasion({ article: '128A - 0806 Rouge Malterre', reponseLe: '20270104', exemple: { quantite: 51, unite: 3, normal: 20.67, groupe: 17.4 } })
    expect(m.body).toContain('17,40 € HT le mètre** au lieu de ~~20,67 €~~')
    expect(m.body).toContain('avant le 04/01/2027')
    expect(m.subject + m.body).not.toMatch(/autre client|un client|joindre|rejoi|dernière commande|déjà commandé|habitu/i)
  })
})
