import { describe, expect, it } from 'vitest'
import { avancementLigne, isoDate, livraisonCommande, resteAPartir, statutCommande, statutLigne, suiviExpedition } from './espace-commandes.js'

describe('statutLigne', () => {
  it('reads nothing shipped as « à venir », including an unmeasurable line', () => {
    expect(statutLigne(800, 0)).toBe('a_venir')
    expect(statutLigne(800, null)).toBe('a_venir')
  })
  it('counts a line shipped from 90 % (rolls never add up to the exact metre)', () => {
    expect(statutLigne(800, 719)).toBe('partielle')
    expect(statutLigne(800, 720)).toBe('expediee')
    expect(statutLigne(800, 854)).toBe('expediee')
  })
})

describe('statutCommande', () => {
  it('soldée wins whatever shipped', () => {
    expect(statutCommande(true, ['a_venir'])).toBe('soldee')
  })
  it('expédiée only when every line is', () => {
    expect(statutCommande(false, ['expediee', 'expediee'])).toBe('expediee')
    expect(statutCommande(false, ['expediee', 'a_venir'])).toBe('partielle')
    expect(statutCommande(false, ['partielle'])).toBe('partielle')
    expect(statutCommande(false, ['a_venir', 'a_venir'])).toBe('en_cours')
    expect(statutCommande(false, [])).toBe('en_cours')
  })
})

describe('isoDate', () => {
  it('turns HFSQL YYYYMMDD into ISO and drops empties', () => {
    expect(isoDate('20260925')).toBe('2026-09-25')
    expect(isoDate('20260925143000')).toBe('2026-09-25')
    expect(isoDate('')).toBeNull()
    expect(isoDate('00000000')).toBeNull()
    expect(isoDate(null)).toBeNull()
  })
})

describe('avancementLigne', () => {
  it('gives each stage in the line unit, rounded to the decimetre', () => {
    expect(avancementLigne(1430, 10, { pret: 853.94, ennoblissement: 908.26, tricotage: 0 }, 0))
      .toEqual({ expedie: 10, pret: 853.9, ennoblissement: 908.3, tricotage: 0, fil: 0 })
  })
  it('stops the yarn reserved at what the other stages leave of the quantity', () => {
    // 660 kg of yarn reserved make ~1 537 ml for a 1 440 ml line: the customer reads 1 440.
    expect(avancementLigne(1440, 0, { pret: 0, ennoblissement: 0, tricotage: 0 }, 1537).fil).toBe(1440)
    expect(avancementLigne(1440, 0, { pret: 0, ennoblissement: 0, tricotage: 1000 }, 1537).fil).toBe(440)
    expect(avancementLigne(1440, 800, { pret: 700, ennoblissement: 0, tricotage: 0 }, 300).fil).toBe(0)
  })
})

describe('suiviExpedition', () => {
  it('is null for a shipment Expe knows nothing of', () => {
    expect(suiviExpedition(undefined)).toBeNull()
  })
  it('gives the customer the step, its days, the number and the link', () => {
    expect(suiviExpedition({ etape: 'livre', parti_le: '2026-12-08', livre_le: '2026-12-09', numero: '10804002089134', lien: 'https://suivi.transporteur.fr/colis/10804002089134' }))
      .toEqual({ etape: 'livree', partiLe: '2026-12-08', livreLe: '2026-12-09', numero: '10804002089134', lien: 'https://suivi.transporteur.fr/colis/10804002089134' })
    expect(suiviExpedition({ etape: null, parti_le: null, livre_le: null, numero: '', lien: '' }))
      .toEqual({ etape: null, partiLe: null, livreLe: null, numero: null, lien: null })
  })
})

describe('livraisonCommande', () => {
  const bl = (etape: 'en_transit' | 'livree' | null, date = '2026-12-08') => ({ date, suivi: { etape } })
  const horsExpe = (date: string) => ({ date, suivi: null })
  it('says nothing of an order not wholly shipped, nor of a closed one', () => {
    expect(livraisonCommande('partielle', [bl('livree')])).toBeNull()
    expect(livraisonCommande('en_cours', [])).toBeNull()
    expect(livraisonCommande('soldee', [bl('livree')])).toBeNull()
  })
  it('is delivered when every shipment followed was declared delivered', () => {
    expect(livraisonCommande('expediee', [bl('livree'), bl('livree')])).toBe('livree')
  })
  it('is in transit while one shipment is on the road', () => {
    expect(livraisonCommande('expediee', [bl('livree'), bl('en_transit')])).toBe('en_transit')
    expect(livraisonCommande('expediee', [bl('en_transit'), bl(null)])).toBe('en_transit')
  })
  it('stays « expédiée » while a shipment has not left, or is in no transport yet', () => {
    expect(livraisonCommande('expediee', [bl('livree'), bl(null)])).toBeNull()
    expect(livraisonCommande('expediee', [bl('livree'), horsExpe('2026-12-10')])).toBeNull()
  })
  it('leaves out the shipments from before Expe followed the transports: no fact, no step', () => {
    expect(livraisonCommande('expediee', [horsExpe('2026-10-02')])).toBeNull()
    expect(livraisonCommande('expediee', [horsExpe('2026-10-02'), bl('livree')])).toBe('livree')
    expect(livraisonCommande('expediee', [{ date: null, suivi: null }])).toBeNull()
  })
})

describe('resteAPartir', () => {
  const l = (statut: 'a_venir' | 'partielle' | 'expediee' | 'soldee', date: string | null, surAppel = false) => ({ statut, date, surAppel })

  it('takes the earliest date of the lines still to ship', () => {
    expect(resteAPartir([l('a_venir', '2027-01-18'), l('partielle', '2027-01-04'), l('expediee', '2026-11-02')]))
      .toEqual({ prochaineExpedition: '2027-01-04', surAppel: 0 })
  })

  it('a line « sur appel » is no planned shipment: counted apart, its date left out', () => {
    // Le Slip Français N°3900: ready on 23/11, waiting for the customer's call.
    expect(resteAPartir([l('a_venir', '2026-11-23', true), l('partielle', '2026-12-04', true), l('a_venir', '2027-01-25')]))
      .toEqual({ prochaineExpedition: '2027-01-25', surAppel: 2 })
    expect(resteAPartir([l('a_venir', '2026-11-23', true)])).toEqual({ prochaineExpedition: null, surAppel: 1 })
  })

  it('a line « sur appel » that has left counts no more', () => {
    expect(resteAPartir([l('expediee', '2026-11-23', true), l('soldee', null, true)])).toEqual({ prochaineExpedition: null, surAppel: 0 })
  })
})
