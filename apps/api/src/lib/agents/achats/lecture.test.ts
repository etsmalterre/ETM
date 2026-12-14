import { describe, expect, it } from 'vitest'
import { ACHAT_PROMPT_V1, ACHAT_SCHEMA, TYPES_MAIL, designationDe, informationLecture, jourValide, normaliserLecture, objetLecture, phraseLecture, verifier, type LectureAchat } from './lecture.js'

const MAIL = `Votre commande a été expédiée
Bonjour, votre colis est en route. Commande n° 404-1234567-7654321.
Article : Switch PoE 8 ports TP-Link TL-SG108PE. Livraison prévue le mardi 15 décembre.
Suivi : 6A12345678901 par Colissimo.`

const lue = (x: Partial<LectureAchat> = {}): LectureAchat => ({
  raison: 'Amazon annonce l’expédition.', type: 'expedition', marchand: 'Amazon', numeroCommande: '404-1234567-7654321',
  articles: [{ designation: 'Switch PoE', quantite: 1 }], montant: null, dateEvenement: '2026-12-13', livraisonPrevue: '2026-12-15',
  transporteur: 'Colissimo', suivi: '6A12345678901', citation: 'votre colis est en route', certain: true, doute: '', ...x,
})

describe('normaliserLecture', () => {
  it('keeps what is well formed, empties the rest', () => {
    const l = normaliserLecture({
      raison: ' ok ', type: 'expedition', marchand: ' Amazon ', numero_commande: '404-1', articles: [{ designation: 'Switch  PoE', quantite: 2 }, { designation: '', quantite: 1 }, null],
      montant_total: 49.999, date_evenement: '2026-12-13', livraison_prevue: '2026-02-30', transporteur: '', numero_suivi: '', citation: 'x', certain: true, doute: '',
    })
    expect(l.marchand).toBe('Amazon')
    expect(l.articles).toEqual([{ designation: 'Switch PoE', quantite: 2 }])
    expect(l.montant).toBe(50)
    expect(l.dateEvenement).toBe('2026-12-13')
    expect(l.livraisonPrevue).toBeNull() // 30 February is no day
  })
  it('an unknown type reads as « autre », garbage as an empty reading', () => {
    expect(normaliserLecture({ type: 'cadeau' }).type).toBe('autre')
    expect(normaliserLecture(null)).toMatchObject({ type: 'autre', marchand: '', articles: [], montant: null })
    expect(jourValide('13/12/2026')).toBeNull()
  })
  it('the schema is strict and lists every field the reading keeps', () => {
    expect(ACHAT_SCHEMA.properties.type.enum).toEqual(TYPES_MAIL)
    expect([...ACHAT_SCHEMA.required].sort()).toEqual(Object.keys(ACHAT_SCHEMA.properties).sort())
    expect(ACHAT_SCHEMA.required[0]).toBe('raison') // the reason first
    for (const t of TYPES_MAIL) expect(ACHAT_PROMPT_V1).toContain(`"${t}"`)
    expect(ACHAT_PROMPT_V1).not.toMatch(/[—–]/)
  })
})

describe('verifier (the model reads, the code checks)', () => {
  it('a clean reading is a saisie', () => {
    expect(verifier(lue(), MAIL, '2026-12-13')).toEqual({ decision: 'saisie', doutes: [] })
  })
  it('a mail that announces no step is nothing: no point', () => {
    expect(verifier(lue({ type: 'autre', citation: '' }), MAIL, '2026-12-13').decision).toBe('rien')
  })
  it('the model’s own doubt asks, with its words', () => {
    const v = verifier(lue({ certain: false, doute: 'Deux commandes dans ce mail.' }), MAIL, '2026-12-13')
    expect(v).toEqual({ decision: 'aide', doutes: ['Deux commandes dans ce mail.'] })
  })
  it('a citation, an order number or a tracking number that is not in the mail asks', () => {
    expect(verifier(lue({ citation: 'votre colis a été livré' }), MAIL, '2026-12-13').decision).toBe('aide')
    expect(verifier(lue({ numeroCommande: '404-9999999-0000000' }), MAIL, '2026-12-13').doutes[0]).toContain('404-9999999-0000000')
    expect(verifier(lue({ suivi: 'XX000' }), MAIL, '2026-12-13').decision).toBe('aide')
  })
  it('the citation is matched whatever the case, the accents and the spacing', () => {
    expect(verifier(lue({ citation: 'Votre  colis est en ROUTE.' }), MAIL, '2026-12-13').decision).toBe('saisie')
    expect(verifier(lue({ citation: 'votre commande a ete expediee' }), MAIL, '2026-12-13').decision).toBe('saisie')
  })
  it('a date after the mail, or a delivery in six months, asks', () => {
    expect(verifier(lue({ dateEvenement: '2026-12-20' }), MAIL, '2026-12-13').decision).toBe('aide')
    expect(verifier(lue({ livraisonPrevue: '2027-09-01' }), MAIL, '2026-12-13').decision).toBe('aide')
    // The day after the mail is still fine (a mail sent late at night, another time zone).
    expect(verifier(lue({ dateEvenement: '2026-12-14' }), MAIL, '2026-12-13').decision).toBe('saisie')
  })
})

describe('what Tricobot says', () => {
  it('« Switch PoE : expédié le 13/12/2026, livraison prévue le 15/12/2026 »', () => {
    expect(phraseLecture(lue())).toBe('Switch PoE : expédié le 13/12/2026, livraison prévue le 15/12/2026')
    expect(phraseLecture(lue({ type: 'livre', dateEvenement: '2026-12-15' }))).toBe('Switch PoE : livré le 15/12/2026')
  })
  it('names the purchase it already knows when the mail names no article', () => {
    expect(phraseLecture(lue({ articles: [], livraisonPrevue: null }), 'Switch PoE')).toBe('Switch PoE : expédié le 13/12/2026')
    expect(phraseLecture(lue({ articles: [], livraisonPrevue: null, dateEvenement: null }))).toBe('Commande 404-1234567-7654321 : expédié')
    // No date in the mail: the step happened the day the mail came.
    expect(phraseLecture(lue({ livraisonPrevue: null, dateEvenement: null }), '', '2026-12-13')).toBe('Switch PoE : expédié le 13/12/2026')
    // A delay is not dated by its mail.
    expect(phraseLecture(lue({ type: 'retard', livraisonPrevue: '2026-12-18', dateEvenement: null }), '', '2026-12-13')).toBe('Switch PoE : en retard, livraison prévue le 18/12/2026')
    expect(phraseLecture(lue({ articles: [], numeroCommande: '', livraisonPrevue: null, dateEvenement: null }))).toBe('Achat Amazon : expédié')
  })
  it('several articles are summed up', () => {
    const articles = [{ designation: 'A', quantite: 2 }, { designation: 'B', quantite: null }, { designation: 'C', quantite: 1 }, { designation: 'D', quantite: 1 }]
    expect(designationDe({ articles, numeroCommande: '', marchand: '' })).toBe('2 × A, B et 2 autres')
  })
})

describe('what Tricobot says over the mail: the object, then the one piece of information', () => {
  it('names what was bought, without the merchant nor the order number', () => {
    expect(objetLecture(lue())).toBe('Switch PoE')
    expect(objetLecture(lue({ articles: [{ designation: 'Armoire haute', quantite: 3 }] }))).toBe('3 × Armoire haute')
    expect(objetLecture(lue({ articles: [] }), 'Switch PoE')).toBe('Switch PoE')
    expect(objetLecture(lue({ articles: [] }))).toBe('Commande 404-1234567-7654321')
  })

  it('an order: the delivery day when the mail gives one, else that the order is placed', () => {
    expect(informationLecture(lue({ type: 'commande', dateEvenement: '2026-10-04', livraisonPrevue: '2026-11-26' }))).toBe('Livraison prévue le 26/11/2026')
    expect(informationLecture(lue({ type: 'commande', dateEvenement: null, livraisonPrevue: null }), '2026-10-04')).toBe('Commande passée le 04/10/2026')
  })

  it('says each step in a few words', () => {
    expect(informationLecture(lue())).toBe('Expédié, livraison prévue le 15/12/2026')
    expect(informationLecture(lue({ livraisonPrevue: null }))).toBe('Expédié le 13/12/2026')
    expect(informationLecture(lue({ type: 'livraison_en_cours', livraisonPrevue: '2026-12-14' }))).toBe('En cours de livraison, prévue le 14/12/2026')
    expect(informationLecture(lue({ type: 'livraison_en_cours', livraisonPrevue: null }))).toBe('En cours de livraison')
    expect(informationLecture(lue({ type: 'livre', dateEvenement: '2026-12-15' }))).toBe('Livré le 15/12/2026')
    expect(informationLecture(lue({ type: 'retard', livraisonPrevue: '2026-12-20' }))).toBe('Livraison retardée, prévue le 20/12/2026')
    expect(informationLecture(lue({ type: 'retard', livraisonPrevue: null }))).toBe('Livraison retardée')
    expect(informationLecture(lue({ type: 'annulation', dateEvenement: null }))).toBe('Commande annulée')
    expect(informationLecture(lue({ type: 'autre' }))).toBe('')
  })

  it('never the merchant, the order number nor the amount', () => {
    for (const type of TYPES_MAIL) {
      const dit = informationLecture(lue({ type, montant: 357.66 }))
      expect(dit).not.toMatch(/Amazon|404-|357/)
    }
  })
})
