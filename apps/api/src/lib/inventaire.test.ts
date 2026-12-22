// Pure rules of the yearly inventory (Console Administration › Inventaire).
import { describe, it, expect } from 'vitest'
import {
  ARCHIVES_WINDEV, DOCS_INVENTAIRE, DOCUMENTS, RECUL_MAX_JOURS, TYPES_ERP, TYPES_INVENTAIRE, TYPE_STOCK, ajouterJours, dateFr,
  estDateIso, estDocInventaire, estTypeInventaire, etatDepuisLignes, jjmmaaaa, lignesDuDocument, nomArchiveWindev,
  nomDocument, ordreImpression, parMagasin, refusDateArrete, sommer, totalDesEtats,
  anneeDe, cleProbleme, estVerrouille, lireCleProbleme, naturesDe, problemesDesLignes, resteAVerifier,
  type LigneControlee, type LigneInventaire, type TypeStock, type Verification,
} from './inventaire.js'
import { reglesDepreciation } from './valorisation-stock.js'

const ligne = (p: Partial<LigneInventaire> = {}): LigneInventaire => ({
  magasin: 'Ets Malterre', reference: '003 - ecru', numero: '988/1', fournisseur: null, date: '2026-01-10',
  poids: 20, unite: null, prixKg: 5, brut: 100, taux: 0.5, net: 50, incomplete: false, tranche: '1 à 2 ans', ...p,
})

describe('figures by five, documents by four', () => {
  it('files four documents: fil and fini as WinDev did, ONE tombé de métier and the escrime under their own types', () => {
    expect(DOCS_INVENTAIRE).toEqual(['fil', 'tm', 'fini', 'escrime'])
    expect(nomDocument('fil', '2026-12-31')).toBe('Inventaire_Fil_31122026')
    expect(nomDocument('tm', '2026-12-31')).toBe('Inventaire_tm_31122026')
    expect(nomDocument('fini', '2026-12-31')).toBe('Inventaire_fini_31122026')
    expect(nomDocument('escrime', '2026-12-31')).toBe('Inventaire_escrime_31122026')
    expect(DOCS_INVENTAIRE.map((d) => DOCUMENTS[d].typeDoc)).toEqual([9, 34, 12, 35])
    expect(DOCUMENTS.tm.sujet).toBe('Stock tombé de métier')
    // Every état is printed by exactly one document.
    expect(DOCS_INVENTAIRE.flatMap((d) => DOCUMENTS[d].types)).toEqual(TYPES_INVENTAIRE)
  })

  it('keeps the four compta types, and WinDev’s four archive names', () => {
    expect(TYPES_ERP.map((t) => TYPE_STOCK[t])).toEqual([1, 2, 3, 4])
    expect(TYPES_ERP.map((t) => ARCHIVES_WINDEV[t].typeDoc)).toEqual([9, 10, 11, 12])
    expect(nomArchiveWindev('tm_dispo', '2025-12-31')).toBe('Inventaire_tm_dispo_31122025')
    expect(nomArchiveWindev('tm_en_cours', '2025-12-31')).toBe('Inventaire_tm_en_cours_31122025')
    // The two tombé de métier prints of a closing: one document, disponible first.
    expect([ARCHIVES_WINDEV.tm_dispo, ARCHIVES_WINDEV.tm_en_cours].map((a) => [a.doc, a.ordre])).toEqual([['tm', 0], ['tm', 1]])
    // A new type never reuses one of WinDev's.
    expect(TYPES_ERP.map((t) => ARCHIVES_WINDEV[t].typeDoc)).not.toContain(DOCUMENTS.tm.typeDoc)
  })

  it('prints the two tombé de métier états as one stock: a magasin in both is ONE group', () => {
    const l = (type: TypeStock, id: number, magasin: string, reference: string, numero: string) =>
      ({ type, id, magasin, reference, numero, date: null })
    const lignes = [
      l('tm_en_cours', 1, 'MATEL', '120 - ecru', '3510/2'),
      l('fil', 2, 'Tricotage Malterre', 'Coton 50/1 - ecru', '10465'),
      l('tm_dispo', 3, 'MATEL', '120 - ecru', '3510/10'),
      l('tm_dispo', 4, 'Ets Malterre', '988 - ecru', '988/2'),
      l('tm_en_cours', 5, 'MATEL', '029 - ecru', '2114/7'),
      l('fini', 6, 'MATEL', '120A - noir', '3510/1'),
      l('tm_dispo', 7, 'MATEL', '120 - ecru', '3510/1'),
    ]
    const tm = lignesDuDocument('tm', lignes)
    expect(tm.map((x) => x.id)).toEqual([4, 5, 7, 1, 3])
    expect(parMagasin(tm.map((x) => ({ ...x, poids: 1, brut: 1, net: 1 }))).map((g) => [g.magasin, g.lignes]))
      .toEqual([['Ets Malterre', 1], ['MATEL', 4]])
    expect(lignesDuDocument('fil', lignes).map((x) => x.id)).toEqual([2])
    expect(lignesDuDocument('fini', lignes).map((x) => x.id)).toEqual([6])
  })

  it('writes the date as DDMMYYYY and as the French date', () => {
    expect(jjmmaaaa('2025-12-31')).toBe('31122025')
    expect(dateFr('2025-12-31')).toBe('31/12/2025')
    expect(() => jjmmaaaa('31/12/2025')).toThrow()
  })

  it('knows the five états, the four documents, and nothing else', () => {
    expect(estDocInventaire('tm')).toBe(true)
    expect(estDocInventaire('tm_dispo')).toBe(false)
    expect(estDocInventaire(undefined)).toBe(false)
    expect(estTypeInventaire('tm')).toBe(false)
    expect(estTypeInventaire('tm_en_cours')).toBe(true)
    expect(estTypeInventaire('escrime')).toBe(true)
    expect(estTypeInventaire(undefined)).toBe(false)
  })
})

describe('the date of an arrêté', () => {
  const aujourdhui = '2027-01-04'

  it('takes today and the 31/12 clicked in the first days of January', () => {
    expect(refusDateArrete('2027-01-04', aujourdhui)).toBeNull()
    expect(refusDateArrete('2026-12-31', aujourdhui)).toBeNull()
  })

  it('never a date to come', () => {
    expect(refusDateArrete('2027-01-05', aujourdhui)).toMatch(/futur/)
  })

  it(`goes back ${RECUL_MAX_JOURS} days and not one more`, () => {
    expect(refusDateArrete(ajouterJours(aujourdhui, -RECUL_MAX_JOURS), aujourdhui)).toBeNull()
    expect(refusDateArrete(ajouterJours(aujourdhui, -RECUL_MAX_JOURS - 1), aujourdhui)).toMatch(/31 jours/)
  })

  it('refuses what is not a calendar date', () => {
    for (const v of ['31/12/2026', '2026-02-30', '2026-13-01', '', 20261231, null, undefined]) {
      expect(refusDateArrete(v, aujourdhui)).toMatch(/invalide/)
    }
    expect(estDateIso('2028-02-29')).toBe(true)
    expect(estDateIso('2027-02-29')).toBe(false)
  })

  it('moves a date across a month and a year', () => {
    expect(ajouterJours('2027-01-04', -31)).toBe('2026-12-04')
    expect(ajouterJours('2026-12-31', 1)).toBe('2027-01-01')
  })
})

describe('print order', () => {
  const l = (type: 'fil' | 'fini', magasin: string, reference: string, numero: string, date: string | null, id = 0) =>
    ({ type, magasin, reference, numero, date, id })

  it('sorts the magasins by name, whatever the case', () => {
    const tri = ordreImpression([
      l('fini', 'MATEL', '003A - ecru', '1/1', null),
      l('fini', 'Feat Coop', '003A - ecru', '1/1', null),
      l('fini', 'FRANCE TEINTURE', '003A - ecru', '1/1', null),
      l('fini', 'Ets Malterre', '003A - ecru', '1/1', null),
    ])
    expect(tri.map((x) => x.magasin)).toEqual(['Ets Malterre', 'Feat Coop', 'FRANCE TEINTURE', 'MATEL'])
  })

  it('lists pieces by reference then piece number, 988/2 before 988/10', () => {
    const tri = ordreImpression([
      l('fini', 'MATEL', '007A - ecru', '3157/2', '2025-09-16'),
      l('fini', 'MATEL', '003A - ecru', '988/10', '2023-05-31'),
      l('fini', 'MATEL', '003A - ecru', '988/2', '2023-04-03'),
      l('fini', 'MATEL', '007A - ecru', '3157/12', '2025-09-16'),
    ])
    expect(tri.map((x) => x.numero)).toEqual(['988/2', '988/10', '3157/2', '3157/12'])
  })

  it('lists fil by date d’entrée, newest first, a lot without a date last', () => {
    const tri = ordreImpression([
      l('fil', 'Tricotage Malterre', '1/26 LIN - ecru', '10463', '2025-12-10'),
      l('fil', 'Tricotage Malterre', '1/50 COTON - ecru', '9000', null),
      l('fil', 'Tricotage Malterre', '1/50 COTON - ecru', '10465', '2025-12-18'),
      l('fil', 'Tricotage Malterre', '1/28 COTON - ecru', '10464', '2025-12-10'),
    ])
    expect(tri.map((x) => x.numero)).toEqual(['10465', '10463', '10464', '9000'])
  })

  it('returns a new array', () => {
    const lignes = [l('fini', 'B', 'x', '1', null), l('fini', 'A', 'x', '1', null)]
    ordreImpression(lignes)
    expect(lignes[0].magasin).toBe('B')
  })
})

describe('totals are the sum of the lines', () => {
  const lignes = [
    ligne({ magasin: 'Ets Malterre', poids: 20, brut: 100, net: 50 }),
    ligne({ magasin: 'Ets Malterre', poids: 10, brut: 60, net: 6, incomplete: true }),
    ligne({ magasin: 'MATEL', poids: 5, brut: 40, net: 40 }),
  ]

  it('sums kg, valeur d’achat and valeur actuelle', () => {
    expect(sommer(lignes)).toEqual({ lignes: 3, poids: 35, brut: 200, net: 96 })
    expect(sommer([])).toEqual({ lignes: 0, poids: 0, brut: 0, net: 0 })
  })

  it('groups by magasin in the order the lines come, each with its subtotal', () => {
    const groupes = parMagasin(lignes)
    expect(groupes.map((g) => [g.magasin, g.lignes, g.poids, g.brut, g.net])).toEqual([
      ['Ets Malterre', 2, 30, 160, 56],
      ['MATEL', 1, 5, 40, 40],
    ])
    expect(groupes[0].contenu).toHaveLength(2)
  })

  it('builds an état whose magasins add up to it', () => {
    const etat = etatDepuisLignes('fini', lignes)
    expect(etat).toMatchObject({ type: 'fini', lignes: 3, poids: 35, brut: 200, net: 96, incompletes: 1 })
    expect(etat.magasins).toEqual([
      { magasin: 'Ets Malterre', lignes: 2, poids: 30, brut: 160, net: 56 },
      { magasin: 'MATEL', lignes: 1, poids: 5, brut: 40, net: 40 },
    ])
    expect(totalDesEtats([etat, etatDepuisLignes('fil', lignes.slice(2))])).toEqual({
      lignes: 4, poids: 40, brut: 240, net: 136,
    })
  })
})

describe('the rules printed are the ones applied', () => {
  it('prints the piece barème: fini over 2 years at 90 %, as since 2023', () => {
    for (const type of ['fini', 'tm_dispo', 'tm_en_cours'] as const) {
      expect(reglesDepreciation(type)).toEqual([
        'Pièces second choix : -90 %',
        "Pièces de moins d'un an : 0 %",
        'Pièces entre 1 et 2 ans : -50 %',
        'Pièces de plus de 2 ans : -90 %',
      ])
    }
  })

  it('prints the fil barème in the order it applies', () => {
    expect(reglesDepreciation('fil')).toEqual([
      'Stocks 100 % élasthanne : 0 %',
      "Stocks de moins de 100 kg et de plus d'un an : -90 %",
      "Stocks de moins d'un an : 0 %",
      'Stocks entre 1 et 2 ans : -50 %',
      'Stocks entre 2 et 3 ans : -75 %',
      'Stocks de plus de 3 ans : -90 %',
    ])
  })
})

describe('one inventory per year, locked when its year is over', () => {
  it('reads the year on the inventory’s date', () => {
    expect(anneeDe('2026-12-31')).toBe(2026)
  })

  it('leaves the current year’s inventory open, to the last day', () => {
    expect(estVerrouille('2026-12-05', 'console', '2026-12-05')).toBe(false)
    expect(estVerrouille('2026-12-05', 'console', '2026-12-31')).toBe(false)
  })

  it('locks it on 1 January, even a 31/12 generated on 4 January', () => {
    expect(estVerrouille('2026-12-05', 'console', '2027-01-01')).toBe(true)
    expect(estVerrouille('2026-12-31', 'console', '2027-01-04')).toBe(true)
  })

  it('always locks a WinDev closing, never the aperçu', () => {
    expect(estVerrouille('2026-12-31', 'windev', '2026-12-31')).toBe(true)
    expect(estVerrouille('2020-01-01', 'apercu', '2026-12-31')).toBe(false)
  })
})

describe('the problems of an inventory', () => {
  const l = (p: Partial<LigneControlee> = {}): LigneControlee => ({
    type: 'fini', id: 100, magasin: 'Ets Malterre', reference: '120A - noir', numero: '3510/1', date: '2026-03-01',
    poids: 20, prixKg: 8, brut: 160, taux: 0, incomplete: false, controle: {}, ...p,
  })
  const aucune = new Map<string, Verification>()

  it('finds nothing on a line in order', () => {
    expect(naturesDe(l())).toEqual([])
    expect(problemesDesLignes([l()], aucune)).toEqual([])
  })

  it('gives a line every nature it is under, in the list’s order', () => {
    expect(naturesDe(l({ incomplete: true, poids: 0, date: null, controle: { colorisIntrouvable: true } })))
      .toEqual(['cout_incomplet', 'poids_nul', 'date_manquante', 'coloris_introuvable'])
  })

  it('keys a problem on the STOCK ITEM: a piece keeps its key from disponible to en ennoblissement', () => {
    expect(cleProbleme(l({ type: 'tm_dispo', id: 27930 }), 'date_manquante')).toBe('ecru-27930-date_manquante')
    expect(cleProbleme(l({ type: 'tm_en_cours', id: 27930 }), 'date_manquante')).toBe('ecru-27930-date_manquante')
    expect(cleProbleme(l({ type: 'fil', id: 152 }), 'cout_incomplet')).toBe('fil-152-cout_incomplet')
    expect(lireCleProbleme('fini-16316-coloris_introuvable')).toEqual({ objet: 'fini', id: 16316, nature: 'coloris_introuvable' })
    for (const v of ['fini-0-poids_nul', 'tm_dispo-5-poids_nul', 'fini-5-escrime', 'fini-5', "fini-5-poids_nul'--", '', null, 12]) {
      expect(lireCleProbleme(v)).toBeNull()
    }
  })

  it('sends a yarn lot priced 0 € on its order to that order: the one case ETM corrects on screen', () => {
    const [p] = problemesDesLignes([l({
      type: 'fil', id: 1412, numero: '10145', incomplete: true, prixKg: 3.47,
      controle: { lots: [{ id: 1412, lot: '10145', idcommande: 417 }] },
    })], aucune)
    expect(p).toMatchObject({
      cle: 'fil-1412-cout_incomplet', nature: 'cout_incomplet', type: 'fil', numero: '10145',
      lienErp: '/fils/commandes?commande=417', corrigeable: true, verifie: null,
    })
    expect(p.detail).toBe("Prix d'achat à 0 € sur la commande de fil n° 417 : valorisé au prix catalogue (3,47 €/kg).")
  })

  it('opens the lot itself when it has no order, and says what it was valued at', () => {
    const sans = (prixKg: number) => problemesDesLignes([l({
      type: 'fil', id: 152, numero: '9017', incomplete: true, prixKg, controle: { lots: [{ id: 152, lot: '9017', idcommande: 0 }] },
    })], aucune)[0]
    expect(sans(0)).toMatchObject({ lienErp: '/fils/stock?lot=152', corrigeable: false })
    expect(sans(0).detail).toBe('Lot sans commande de fil ni prix catalogue : valorisé à 0 €.')
    expect(sans(5.78).detail).toBe('Lot sans commande de fil : valorisé au prix catalogue (5,78 €/kg).')
  })

  it('sends a piece whose yarn has no price to the LOT, which is what misses it', () => {
    const [p] = problemesDesLignes([l({
      type: 'tm_dispo', id: 44187, incomplete: true, controle: { lots: [{ id: 1589, lot: '10322', idcommande: 0 }] },
    })], aucune)
    expect(p).toMatchObject({ cle: 'ecru-44187-cout_incomplet', lienErp: '/fils/stock?lot=1589', corrigeable: false })
    expect(p.detail).toBe("Fil du lot 10322 sans prix d'achat : son coût n'est pas compté dans la pièce.")
    const [deux] = problemesDesLignes([l({
      incomplete: true, controle: { lots: [{ id: 1, lot: '10322', idcommande: 0 }, { id: 2, lot: '', idcommande: 0 }] },
    })], aucune)
    expect(deux.detail).toBe("Fils des lots 10322, n° 2 sans prix d'achat : leur coût n'est pas compté dans la pièce.")
  })

  it('says a roll weighed 0 kg is weighed on its écru piece, and what the roll itself weighs', () => {
    const [p] = problemesDesLignes([l({
      id: 2454, poids: 0, brut: 0, controle: { origine: { idecru: 28204, numero: '7629/23', poidsRouleau: 12.8 } },
    })], aucune)
    expect(p).toMatchObject({ nature: 'poids_nul', lienErp: '/finis/stock?piece=2454', corrigeable: false })
    expect(p.detail).toBe("Pièce écru d'origine 7629/23 à 0 kg : rouleau valorisé à 0 € alors qu'il pèse 12,8 kg.")
    expect(problemesDesLignes([l({ type: 'tm_dispo', poids: 0 })], aucune)[0].detail).toBe('Poids à 0 kg : pièce valorisée à 0 €.')
  })

  it('says what a missing date costs, and opens the piece', () => {
    const [p] = problemesDesLignes([l({ type: 'tm_dispo', id: 27930, date: null, taux: 0.9 })], aucune)
    expect(p).toMatchObject({ nature: 'date_manquante', lienErp: '/tombe-metier/stock?piece=27930', corrigeable: false })
    expect(p.detail).toBe('Date de saisie manquante : âge inconnu, dépréciation appliquée de 90 %.')
  })

  it('never writes an em dash in a sentence', () => {
    const tout = problemesDesLignes([
      l({ incomplete: true, poids: 0, date: null, controle: { colorisIntrouvable: true } }),
      l({ type: 'fil', id: 2, incomplete: true, poids: 0, date: null, controle: { colorisIntrouvable: true } }),
      l({ type: 'tm_en_cours', id: 3, incomplete: true, poids: 0, date: null, controle: { colorisIntrouvable: true } }),
    ], aucune)
    expect(tout).toHaveLength(12)
    for (const p of tout) {
      expect(p.detail).not.toMatch(/\u2014/)
      expect(p.detail.endsWith('.')).toBe(true)
      expect(p.lienErp).toMatch(/^\/(fils|finis|tombe-metier)\/stock\?(lot|piece)=\d+$/)
    }
  })

  it('lists what is not verified first, then by nature, type, magasin, reference, numero', () => {
    const lignes = [
      l({ id: 1, numero: '988/10', date: null }),
      l({ id: 2, numero: '988/2', date: null }),
      l({ id: 3, magasin: 'MATEL', reference: '003A - noir', poids: 0 }),
      l({ id: 4, type: 'tm_dispo', reference: '988 - ecru', poids: 0 }),
      l({ id: 5, type: 'fil', incomplete: true }),
      l({ id: 6, date: null, numero: '100/1' }),
    ]
    const verifie: Verification = { par: { id: 1, nom: 'Vincent Malterre' }, le: '2026-12-05T17:00:00.000Z' }
    const problemes = problemesDesLignes(lignes, new Map([['fini-6-date_manquante', verifie]]))
    expect(problemes.map((p) => p.cle)).toEqual([
      'fil-5-cout_incomplet',
      'ecru-4-poids_nul', 'fini-3-poids_nul',
      'fini-2-date_manquante', 'fini-1-date_manquante',
      'fini-6-date_manquante',
    ])
    expect(problemes.at(-1)?.verifie).toEqual(verifie)
    expect(resteAVerifier(problemes)).toBe(5)
  })
})
