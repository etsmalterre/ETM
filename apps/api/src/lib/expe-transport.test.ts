import { describe, expect, it } from 'vitest'
import {
  POIDS_RACK_VIDE_KG, actionTransport, blocage, cleTrajet, lireCreation, lireFait, lireModifTransport, placesAuSol, poidsBrut,
  statutTransport, transportDe, type DocLu, type Fait, type TypeFait,
} from './expe-transport.js'

const fait = (type: TypeFait, date = '2026-11-26'): Pick<Fait, 'type' | 'date'> => ({ type, date })
const USINE = { id: 0, nom: 'Usine' }
const MATEL = { id: 9, nom: 'MATEL' }
const ADRESSE_MATEL = {
  nom: 'MATEL TEXTILES COULEURS', adresse1: '93 RUE DE MATEL', adresse2: '', adresse3: '', cp: '42300', ville: 'ROANNE', pays: 'France', a_definir: false,
}

function doc(plus: Partial<DocLu> = {}): DocLu {
  return {
    type: 'bon_transfert', id: 4515, date: '2026-11-26', client: '', commande_numero: null, reference: '029', coloris: 'ecru', nature: 'ecru',
    nb_rouleaux: 10, nb_cartons: 0, poids: 200.5, metrage: 0, envoye_le: null,
    lieu: USINE, destinataire: 'MATEL', iddestinataire_sst: 9, destination: ADRESSE_MATEL, idadresse: 24,
    idtransporteur: 21, transporteur: 'LACHAL 59', transporteur_mail: 'exploitation59@lachal.com', idenvoi: 5,
    ...plus,
  }
}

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
  it('adds the empty racks to the goods', () => {
    expect(poidsBrut(2000, 7)).toBe(2000 + 7 * POIDS_RACK_VIDE_KG)
  })
})

describe('what may travel together', () => {
  it('is one trip: same place, same delivery address', () => {
    expect(cleTrajet(USINE, 24)).toBe(cleTrajet({ id: 0, nom: 'Usine' }, 24))
    expect(cleTrajet(USINE, 24)).not.toBe(cleTrajet(MATEL, 24))
    expect(cleTrajet(USINE, 24)).not.toBe(cleTrajet(USINE, 25))
  })
  it('says why a document cannot leave yet', () => {
    expect(blocage({ lieu: USINE, destination: ADRESSE_MATEL, idadresse: 24 })).toBeNull()
    expect(blocage({ lieu: USINE, destination: { ...ADRESSE_MATEL, a_definir: true }, idadresse: 795 })).toContain('à définir')
    expect(blocage({ lieu: USINE, destination: null, idadresse: 0 })).toContain('Aucune adresse')
    expect(blocage({ lieu: { id: null, nom: 'Lieu à préciser' }, destination: ADRESSE_MATEL, idadresse: 24 })).toContain('Aucun rouleau')
  })
})

describe('statutTransport', () => {
  it('is in preparation until the racks are counted', () => {
    expect(statutTransport({ nb_racks: null, faits: [] })).toBe('en_preparation')
    expect(statutTransport({ nb_racks: 7, faits: [] })).toBe('pret_a_partir')
  })
  it('follows the furthest fact', () => {
    expect(statutTransport({ nb_racks: 7, faits: [fait('enlevement_demande')] })).toBe('depart_demande')
    expect(statutTransport({ nb_racks: 7, faits: [fait('enlevement_demande'), fait('parti')] })).toBe('en_transit')
    expect(statutTransport({ nb_racks: 7, faits: [fait('enlevement_demande'), fait('parti'), fait('livre')] })).toBe('livre')
  })
  it('telling the recipient is not a step', () => {
    expect(statutTransport({ nb_racks: 7, faits: [fait('destinataire_prevenu')] })).toBe('pret_a_partir')
  })
  it('a delivery declared without a departure is a delivery', () => {
    expect(statutTransport({ nb_racks: null, faits: [fait('livre')] })).toBe('livre')
  })
})

describe('actionTransport', () => {
  const base = { transporteur: 'LACHAL 59', enlevement_prevu: null, livraison_prevue: null, faits: [] as Pick<Fait, 'type' | 'date'>[] }
  const a = (t: Partial<Parameters<typeof actionTransport>[0]>, jour: string) =>
    actionTransport({ ...base, statut: 'en_preparation', ...t } as Parameters<typeof actionTransport>[0], jour)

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
  const envoi = { id: 5, numero_suivi: '', nb_racks: 3, enlevement_prevu: null, livraison_prevue: null, cree_le: '2026-11-26 10:00:00' }

  it('sums its documents and counts places and gross weight from the racks', () => {
    const t = transportDe(envoi, [doc(), doc({ id: 4516 })], [], '2026-11-26')
    expect(t.nb_rouleaux).toBe(20)
    expect(t.poids).toBe(401)
    expect(t.places_sol).toBe(2)
    expect(t.poids_brut).toBe(401 + 3 * POIDS_RACK_VIDE_KG)
    expect(t.statut).toBe('pret_a_partir')
    expect(t.action?.couleur).toBe('rouge')
    expect(t.lieu.id).toBe(0)
    expect(t.destinataire).toBe('MATEL')
    expect(t.iddestinataire_sst).toBe(9)
    expect(t.idadresse).toBe(24)
    expect(t.engage).toBe(false)
  })
  it('carries avis and their cartons, named by their client', () => {
    const t = transportDe(envoi, [
      doc({ type: 'avis', id: 12500, client: 'Lemahieu', destinataire: 'Lemahieu', iddestinataire_sst: 0, reference: '', nb_rouleaux: 3 }),
      doc({ type: 'avis_divers', id: 900, client: 'Lemahieu', destinataire: 'Lemahieu', iddestinataire_sst: 0, reference: '', nb_rouleaux: 0, nb_cartons: 2, poids: 0 }),
    ], [], '2026-11-26')
    expect(t.destinataire).toBe('Lemahieu')
    expect(t.iddestinataire_sst).toBe(0)
    expect(t.nb_rouleaux).toBe(3)
    expect(t.nb_cartons).toBe(2)
    expect(t.documents.map((d) => `${d.type}-${d.id}`)).toEqual(['avis-12500', 'avis_divers-900'])
  })
  it('names the carrier only when every document agrees', () => {
    expect(transportDe(envoi, [doc(), doc({ id: 4516 })], [], '2026-11-26').transporteur).toBe('LACHAL 59')
    const t = transportDe(envoi, [doc(), doc({ id: 4516, idtransporteur: 3, transporteur: 'Divers' })], [], '2026-11-26')
    expect(t.idtransporteur).toBe(0)
    expect(t.transporteur).toBe('')
  })
  it('is committed once the pickup was asked, and keeps who was written to', () => {
    const t = transportDe(envoi, [doc()], [{
      id: 9, idenvoi: 5, type: 'enlevement_demande', date: '2026-11-26', cree_le: '2026-11-26 15:06:00', par: 'Laetitia Tellier',
      detail: { to: ['exploitation59@lachal.com'], cc: ['pe@example.com'] },
    }], '2026-11-26')
    expect(t.statut).toBe('depart_demande')
    expect(t.engage).toBe(true)
    expect(t.faits[0].destinataires).toEqual(['exploitation59@lachal.com', 'pe@example.com'])
  })
  it('has no places nor gross weight while the racks are not counted', () => {
    const t = transportDe({ ...envoi, nb_racks: null }, [doc()], [], '2026-11-26')
    expect(t.places_sol).toBeNull()
    expect(t.poids_brut).toBeNull()
    expect(t.statut).toBe('en_preparation')
  })
})

describe('bodies', () => {
  it('reads the documents of a new transport, each once', () => {
    expect(lireCreation({ documents: [{ type: 'bon_transfert', id: 4515 }, { type: 'avis', id: 12500 }, { type: 'bon_transfert', id: 4515 }] })?.documents)
      .toEqual([{ type: 'bon_transfert', id: 4515 }, { type: 'avis', id: 12500 }])
    // The carrier and the racks may come with it, or wait.
    expect(lireCreation({ documents: [{ type: 'avis', id: 1 }], idtransporteur: 21, nb_racks: 7 }))
      .toEqual({ documents: [{ type: 'avis', id: 1 }], idtransporteur: 21, nb_racks: 7 })
    expect(lireCreation({ documents: [{ type: 'avis', id: 1 }], nb_racks: 0 })).toBeNull()
    expect(lireCreation({ documents: [] })).toBeNull()
    expect(lireCreation({ documents: [{ type: 'facture', id: 1 }] })).toBeNull()
  })
  it('reads a modification, and refuses one that names nothing', () => {
    expect(lireModifTransport({})).toBeNull()
    expect(lireModifTransport({ nb_racks: 7 })).toEqual({ nb_racks: 7 })
    expect(lireModifTransport({ nb_racks: 0 })).toBeNull()
    expect(lireModifTransport({ nb_racks: null })).toEqual({ nb_racks: null })
    expect(lireModifTransport({ numero_suivi: '  AB   12 ' })).toEqual({ numero_suivi: 'AB 12' })
    expect(lireModifTransport({ livraison_prevue: '2026-12-01' })).toEqual({ livraison_prevue: '2026-12-01' })
    expect(lireModifTransport({ livraison_prevue: '01/12/2026' })).toBeNull()
  })
  it('reads a fact to declare', () => {
    expect(lireFait({ type: 'parti', date: '2026-11-27' })).toEqual({ type: 'parti', date: '2026-11-27' })
    expect(lireFait({ type: 'enlevement_demande', date: '2026-11-27' })).toBeNull()
    expect(lireFait({ type: 'livre', date: 'demain' })).toBeNull()
  })
})
