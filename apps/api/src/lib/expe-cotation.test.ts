import { describe, expect, it } from 'vitest'
import { actionConsultation, cotationsDe, etatCotation, heuresOuvreesEntre, lireOffre, lireRelance, plusHeuresOuvrees, relanceDue, type Offre } from './expe-cotation.js'
import { actionTransport } from './expe-transport.js'

// 2026-12-01 is a Tuesday; 2026-12-04 a Friday; 2026-12-25 a holiday.

describe('plusHeuresOuvrees', () => {
  it('counts within the morning', () => {
    expect(plusHeuresOuvrees('2026-12-01 08:30:00', 3)).toBe('2026-12-01 11:30:00')
  })
  it('skips the lunch break: asked 10:37, chased from 16:37 (BTL, 2026-11-02)', () => {
    expect(plusHeuresOuvrees('2026-12-01 10:37:00', 4)).toBe('2026-12-01 16:37:00')
  })
  it('carries an afternoon request to the next morning', () => {
    expect(plusHeuresOuvrees('2026-12-01 16:00:00', 4)).toBe('2026-12-02 11:00:00')
  })
  it('starts at the opening when asked before it, or during lunch', () => {
    expect(plusHeuresOuvrees('2026-12-01 07:00:00', 1)).toBe('2026-12-01 09:30:00')
    expect(plusHeuresOuvrees('2026-12-01 12:30:00', 1)).toBe('2026-12-01 15:00:00')
  })
  it('skips the weekend and the holidays', () => {
    expect(plusHeuresOuvrees('2026-12-04 17:00:00', 4)).toBe('2026-12-07 12:00:00')
    expect(plusHeuresOuvrees('2026-12-24 17:00:00', 1)).toBe('2026-12-28 09:00:00')
  })
  it('counts from the next opening after the evening', () => {
    expect(plusHeuresOuvrees('2026-12-01 19:00:00', 4)).toBe('2026-12-02 14:30:00')
  })
})

describe('relanceDue / etatCotation', () => {
  const demandee = '2026-12-01 10:00:00'
  it('restarts the window at each relance', () => {
    expect(relanceDue(demandee, [])).toBe('2026-12-01 16:00:00')
    expect(relanceDue(demandee, [{ cree_le: '2026-12-01 16:30:00' }])).toBe('2026-12-02 11:30:00')
  })
  it('waits, then is ours to chase, until an answer', () => {
    const c = { demandee_le: demandee, sans_solution: false, offres: [] as Offre[], relances: [] }
    expect(etatCotation(c, '2026-12-01 15:59:00').etat).toBe('attendue')
    expect(etatCotation(c, '2026-12-01 16:00:00').etat).toBe('a_relancer')
    expect(etatCotation({ ...c, sans_solution: true }, '2026-12-02 09:00:00')).toEqual({ etat: 'repondu', relance_due: null, heures_ecoulees: null })
  })

  it('counts the working hours since the request or the last relance', () => {
    expect(heuresOuvreesEntre('2026-12-01 10:30:00', '2026-12-01 11:30:00')).toBe(1)
    // Lunch and the night do not count: 10:30 → 12:00 (1,5) + 14:00 → 17:30 (3,5) + 8:30 → 9:00 (0,5).
    expect(heuresOuvreesEntre('2026-12-01 10:30:00', '2026-12-02 09:00:00')).toBe(5.5)
    expect(heuresOuvreesEntre('2026-12-01 12:30:00', '2026-12-01 13:30:00')).toBe(0)
    expect(heuresOuvreesEntre('2026-12-01 11:00:00', '2026-12-01 10:00:00')).toBe(0)
  })
})

const offre = (o: Partial<Offre> = {}): Offre => ({
  id: 1, idcotation: 1, libelle: '', prix_ht: 155, gasoil_compris: false, enlevement_propose: null, livraison_proposee: null,
  valide_jusqu_au: null, commentaire: '', cree_le: '2026-12-01 11:00:00', par: 'Laetitia', expiree: false, ...o,
})
const cot = (transporteur: string, etat: 'attendue' | 'a_relancer' | 'repondu', offres: Offre[] = []) => ({ transporteur, etat, offres })

describe('actionConsultation', () => {
  it('is neutral while every carrier is in its window', () => {
    expect(actionConsultation([cot('BTL', 'attendue'), cot('DSV', 'attendue')], false)).toBeNull()
  })
  it('is amber once a price is in and others are still expected', () => {
    expect(actionConsultation([cot('BTL', 'repondu', [offre()]), cot('DSV', 'attendue')], false))
      .toEqual({ couleur: 'ambre', geste: 'Choisir le transporteur (1 prix reçu, 1 attendu)' })
  })
  it('is red to chase the carriers past their window, without a price', () => {
    expect(actionConsultation([cot('BTL', 'a_relancer'), cot('DSV', 'a_relancer'), cot('Lachal', 'attendue')], false))
      .toEqual({ couleur: 'rouge', geste: 'Relancer BTL et DSV' })
  })
  it('is red to choose once everyone answered', () => {
    expect(actionConsultation([cot('BTL', 'repondu', [offre(), offre({ id: 2 })]), cot('DSV', 'repondu')], false))
      .toEqual({ couleur: 'rouge', geste: 'Choisir le transporteur (2 prix reçus)' })
  })
  it('is red to choose or chase when a price is in and a carrier is late', () => {
    expect(actionConsultation([cot('BTL', 'repondu', [offre()]), cot('DSV', 'a_relancer')], false)?.geste)
      .toBe('Choisir le transporteur (1 prix reçu) ou relancer DSV')
  })
  it('asks for other carriers when nobody has a valid offer', () => {
    expect(actionConsultation([cot('BTL', 'repondu'), cot('DSV', 'repondu', [offre({ expiree: true })])], false))
      .toEqual({ couleur: 'rouge', geste: 'Aucune offre valable : demander des prix à d’autres transporteurs' })
  })
  it('says nothing once an offer is kept, or when no price was asked', () => {
    expect(actionConsultation([cot('BTL', 'a_relancer')], true)).toBeNull()
    expect(actionConsultation([], false)).toBeNull()
    // A carrier set aside: its offer is no longer a choice.
    expect(actionConsultation([{ ...cot('BTL', 'repondu', [offre()]), sans_solution: true }, cot('DSV', 'repondu')], false)?.geste)
      .toBe('Aucune offre valable : demander des prix à d’autres transporteurs')
  })
})

describe('actionTransport with prices and relances', () => {
  const base = {
    statut: 'pret_a_partir' as const, enlevement_prevu: null, livraison_prevue: null, transporteur: 'BTL', faits: [],
  }
  it('lets the request decide while no offer is kept, even with the racks counted', () => {
    expect(actionTransport({ ...base, cotations: [cot('BTL', 'attendue')] }, '2026-12-01 11:00:00')).toBeNull()
    expect(actionTransport({ ...base, cotations: [cot('BTL', 'attendue')], idoffre_retenue: 4 }, '2026-12-01 11:00:00'))
      .toEqual({ couleur: 'rouge', geste: 'Demander l’enlèvement' })
  })
  it('acts on a request asked before the goods are packed', () => {
    expect(actionTransport({ ...base, statut: 'en_preparation', cotations: [cot('BTL', 'a_relancer')] }, '2026-12-01 17:00:00'))
      .toEqual({ couleur: 'rouge', geste: 'Relancer BTL' })
  })
  it('calms a pickup past its day for a window after a relance', () => {
    const t = { ...base, statut: 'depart_demande' as const, enlevement_prevu: '2026-11-30', livraison_prevue: '2026-12-02', faits: [{ type: 'enlevement_demande' as const, date: '2026-11-27' }] }
    expect(actionTransport(t, '2026-12-01 09:00:00')?.couleur).toBe('rouge')
    const relance = [{ objet: 'enlevement' as const, cree_le: '2026-12-01 09:00:00' }]
    expect(actionTransport({ ...t, relances: relance }, '2026-12-01 12:00:00')).toBeNull()
    expect(actionTransport({ ...t, relances: relance }, '2026-12-01 15:00:00')?.couleur).toBe('rouge')
  })
  it('calms a delivery past its day the same way, by its own relances only', () => {
    const t = { ...base, statut: 'en_transit' as const, livraison_prevue: '2026-11-30', faits: [] }
    expect(actionTransport({ ...t, relances: [{ objet: 'livraison' as const, cree_le: '2026-12-01 09:00:00' }] }, '2026-12-01 10:00:00')).toBeNull()
    expect(actionTransport({ ...t, relances: [{ objet: 'enlevement' as const, cree_le: '2026-12-01 09:00:00' }] }, '2026-12-01 10:00:00')?.couleur).toBe('rouge')
  })
})

describe('cotationsDe', () => {
  it('keeps the live offers, marks the expired ones, reads the state', () => {
    const l = {
      cotations: [{ id: 7, idenvoi: 3, idtransporteur: 12, transporteur: 'BTL', destinataires: { to: ['a@btl.fr'] }, cree_le: '2026-12-01 10:00:00', par: 'Laetitia', sans_solution_le: null }],
      offres: [
        { id: 1, idcotation: 7, idenvoi: 3, libelle: '', prix_ht: 155, gasoil_compris: false, enlevement_propose: null, livraison_proposee: null, valide_jusqu_au: '2026-11-30', commentaire: '', cree_le: '2026-12-01 12:00:00', par: 'L', supprime_le: null, supprime_par: null },
        { id: 2, idcotation: 7, idenvoi: 3, libelle: '', prix_ht: 140, gasoil_compris: false, enlevement_propose: null, livraison_proposee: null, valide_jusqu_au: null, commentaire: '', cree_le: '2026-12-01 12:00:00', par: 'L', supprime_le: '2026-12-01 12:05:00', supprime_par: 'L' },
      ],
      relances: [],
    }
    const [c] = cotationsDe(l, 3, '2026-12-01 13:00:00')
    expect(c.offres.map((o) => [o.id, o.expiree])).toEqual([[1, true]])
    expect(c.etat).toBe('repondu')
    expect(c.destinataires).toEqual(['a@btl.fr'])
  })
})

describe('reading the bodies', () => {
  it('reads an offer, rounded to the cent, and refuses an empty one', () => {
    expect(lireOffre({ prix_ht: 31.734 })?.prix_ht).toBe(31.73)
    expect(lireOffre({ prix_ht: null })).toBeNull()
    expect(lireOffre({ prix_ht: null, commentaire: 'Chargement demain en foulée' })?.commentaire).toBe('Chargement demain en foulée')
  })
  it('reads a relance: a price relance names its request', () => {
    expect(lireRelance({ objet: 'cotation', idcotation: 4, canal: 'telephone' })).toMatchObject({ objet: 'cotation', idcotation: 4 })
    expect(lireRelance({ objet: 'cotation' })).toBeNull()
    expect(lireRelance({ objet: 'enlevement', idcotation: 4 })).toBeNull()
  })
})
