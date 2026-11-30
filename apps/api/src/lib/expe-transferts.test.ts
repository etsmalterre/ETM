import { describe, expect, it } from 'vitest'
import {
  POIDS_RACK_VIDE_KG, actionTransfert, estSuivi, lireCreation, lireFait, lireModifTransfert, placesAuSol, poidsBrut, statutTransfert,
  transportDe, type Fait, type TypeFait,
} from './expe-transferts.js'

const fait = (type: TypeFait, date = '2026-11-26'): Pick<Fait, 'type' | 'date'> => ({ type, date })

describe('placesAuSol', () => {
  // The four cases read on the requests sent in 2026-11.
  it('stacks the racks two high', () => {
    expect(placesAuSol(1)).toBe(1)
    expect(placesAuSol(3)).toBe(2)
    expect(placesAuSol(5)).toBe(3)
    expect(placesAuSol(7)).toBe(4)
  })
})

describe('poidsBrut', () => {
  it('adds the empty racks to the rolls', () => {
    expect(poidsBrut(2000, 7)).toBe(2000 + 7 * POIDS_RACK_VIDE_KG)
  })
})

describe('estSuivi', () => {
  it('follows the rolls the factory sends to MATEL only', () => {
    expect(estSuivi({ type_matiere: 1, idmagasin_source: 0, idmagasin_destination: 9 })).toBe(true)
    expect(estSuivi({ type_matiere: 2, idmagasin_source: 0, idmagasin_destination: 9 })).toBe(false)
    expect(estSuivi({ type_matiere: 1, idmagasin_source: 9, idmagasin_destination: 0 })).toBe(false)
    expect(estSuivi({ type_matiere: 1, idmagasin_source: 0, idmagasin_destination: 38 })).toBe(false)
  })
})

describe('statutTransfert', () => {
  it('is in preparation until the racks are counted', () => {
    expect(statutTransfert({ nb_racks: null, faits: [] })).toBe('en_preparation')
    expect(statutTransfert({ nb_racks: 7, faits: [] })).toBe('pret_a_partir')
  })
  it('follows the furthest fact', () => {
    expect(statutTransfert({ nb_racks: 7, faits: [fait('enlevement_demande')] })).toBe('depart_demande')
    expect(statutTransfert({ nb_racks: 7, faits: [fait('enlevement_demande'), fait('parti')] })).toBe('en_transit')
    expect(statutTransfert({ nb_racks: 7, faits: [fait('enlevement_demande'), fait('parti'), fait('livre')] })).toBe('livre')
  })
  it('telling the recipient is not a step', () => {
    expect(statutTransfert({ nb_racks: 7, faits: [fait('destinataire_prevenu')] })).toBe('pret_a_partir')
  })
  it('a delivery declared without a departure is a delivery', () => {
    expect(statutTransfert({ nb_racks: null, faits: [fait('livre')] })).toBe('livre')
  })
})

describe('actionTransfert', () => {
  const base = { transporteur: 'LACHAL 59', enlevement_prevu: null, livraison_prevue: null, faits: [] as Pick<Fait, 'type' | 'date'>[] }
  const a = (t: Partial<Parameters<typeof actionTransfert>[0]>, jour: string) =>
    actionTransfert({ ...base, statut: 'en_preparation', ...t } as Parameters<typeof actionTransfert>[0], jour)

  it('says nothing while the goods are being packed, nor once delivered', () => {
    expect(a({ statut: 'en_preparation' }, '2026-11-26')).toBeNull()
    expect(a({ statut: 'livre' }, '2026-11-26')).toBeNull()
  })
  it('is red as soon as the racks are ready: the pickup is ours to ask', () => {
    expect(a({ statut: 'pret_a_partir' }, '2026-11-26')).toEqual({ couleur: 'rouge', geste: 'Demander l’enlèvement' })
  })
  it('stays neutral while the carrier is within the pickup day it gave', () => {
    const t = { statut: 'depart_demande' as const, enlevement_prevu: '2026-11-27', livraison_prevue: '2026-12-01', faits: [fait('enlevement_demande')] }
    expect(a(t, '2026-11-26')).toBeNull()
    expect(a(t, '2026-11-27')).toBeNull()
    expect(a(t, '2026-11-28')).toEqual({ couleur: 'rouge', geste: 'Enlèvement prévu le 27/11 : déclarer parti ou relancer LACHAL 59' })
  })
  it('asks for the carrier’s dates from the day after the request', () => {
    const t = { statut: 'depart_demande' as const, faits: [fait('enlevement_demande', '2026-11-26')] }
    expect(a(t, '2026-11-26')).toBeNull()
    expect(a(t, '2026-11-27')?.couleur).toBe('ambre')
  })
  it('is red once the delivery day announced has passed', () => {
    const t = { statut: 'en_transit' as const, livraison_prevue: '2026-12-01' }
    expect(a(t, '2026-12-01')).toBeNull()
    expect(a(t, '2026-12-02')).toEqual({ couleur: 'rouge', geste: 'Livraison prévue le 01/12 : demander à LACHAL 59 si c’est livré' })
  })
  it('on the road without a delivery day, the day could be typed in', () => {
    expect(a({ statut: 'en_transit' }, '2026-12-01')?.couleur).toBe('ambre')
  })
  it('names a carrier even when none is set', () => {
    expect(a({ statut: 'en_transit', transporteur: '', livraison_prevue: '2026-12-01' }, '2026-12-05')?.geste).toContain('le transporteur')
  })
})

describe('transportDe', () => {
  const bon = (id: number, plus: Record<string, unknown> = {}) => ({
    id, date: '2026-11-26', type_matiere: 1, idmagasin_source: 0, idmagasin_destination: 9, idadresse: 24,
    idtransporteur: 21, transporteur: 'LACHAL 59', transporteur_mail: 'exploitation59@lachal.com', source: null, destinataire: 'MATEL',
    idenvoi: 5, adr_nom: 'MATEL TEXTILES COULEURS', adr_adresse1: '93 RUE DE MATEL', adr_adresse2: null, adr_adresse3: null,
    adr_cp: '42300', adr_ville: 'ROANNE', adr_pays: 'France', nb: 10, poids: 200.5, metrage: 0, reference: '029', ...plus,
  })
  const envoi = { id: 5, numero_suivi: '', nb_racks: 3, enlevement_prevu: null, livraison_prevue: null, cree_le: '2026-11-26 10:00:00' }

  it('sums its bons and counts places and gross weight from the racks', () => {
    const t = transportDe(envoi, [bon(1), bon(2)], [], '2026-11-26')
    expect(t.nb_rouleaux).toBe(20)
    expect(t.poids).toBe(401)
    expect(t.places_sol).toBe(2)
    expect(t.poids_brut).toBe(401 + 3 * POIDS_RACK_VIDE_KG)
    expect(t.statut).toBe('pret_a_partir')
    expect(t.action?.couleur).toBe('rouge')
    expect(t.lieu.id).toBe(0)
    expect(t.destinataire).toEqual({ id: 9, nom: 'MATEL' })
    expect(t.engage).toBe(false)
  })
  it('names the carrier only when every bon agrees', () => {
    expect(transportDe(envoi, [bon(1), bon(2)], [], '2026-11-26').transporteur).toBe('LACHAL 59')
    const t = transportDe(envoi, [bon(1), bon(2, { idtransporteur: 3, transporteur: 'Divers' })], [], '2026-11-26')
    expect(t.idtransporteur).toBe(0)
    expect(t.transporteur).toBe('')
  })
  it('is committed once the pickup was asked, and keeps who was written to', () => {
    const t = transportDe(envoi, [bon(1)], [{
      id: 9, idenvoi: 5, type: 'enlevement_demande', date: '2026-11-26', cree_le: '2026-11-26 15:06:00', par: 'Laetitia Tellier',
      detail: { to: ['exploitation59@lachal.com'], cc: ['pe@example.com'] },
    }], '2026-11-26')
    expect(t.statut).toBe('depart_demande')
    expect(t.engage).toBe(true)
    expect(t.faits[0].destinataires).toEqual(['exploitation59@lachal.com', 'pe@example.com'])
  })
  it('has no places nor gross weight while the racks are not counted', () => {
    const t = transportDe({ ...envoi, nb_racks: null }, [bon(1)], [], '2026-11-26')
    expect(t.places_sol).toBeNull()
    expect(t.poids_brut).toBeNull()
    expect(t.statut).toBe('en_preparation')
  })
})

describe('bodies', () => {
  it('reads the bons of a new transport, each once', () => {
    expect(lireCreation({ bons: [4515, 4516, 4515] })).toEqual([4515, 4516])
    expect(lireCreation({ bons: [] })).toBeNull()
    expect(lireCreation({ bons: ['4515'] })).toBeNull()
  })
  it('reads a modification, and refuses one that names nothing', () => {
    expect(lireModifTransfert({})).toBeNull()
    expect(lireModifTransfert({ nb_racks: 7 })).toEqual({ nb_racks: 7 })
    expect(lireModifTransfert({ nb_racks: 0 })).toBeNull()
    expect(lireModifTransfert({ nb_racks: null })).toEqual({ nb_racks: null })
    expect(lireModifTransfert({ numero_suivi: '  AB   12 ' })).toEqual({ numero_suivi: 'AB 12' })
    expect(lireModifTransfert({ livraison_prevue: '2026-12-01' })).toEqual({ livraison_prevue: '2026-12-01' })
    expect(lireModifTransfert({ livraison_prevue: '01/12/2026' })).toBeNull()
  })
  it('reads a fact to declare', () => {
    expect(lireFait({ type: 'parti', date: '2026-11-27' })).toEqual({ type: 'parti', date: '2026-11-27' })
    expect(lireFait({ type: 'enlevement_demande', date: '2026-11-27' })).toBeNull()
    expect(lireFait({ type: 'livre', date: 'demain' })).toBeNull()
  })
})
