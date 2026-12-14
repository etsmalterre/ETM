import { describe, expect, it } from 'vitest'
import {
  POIDS_RACK_VIDE_KG, actionTransport, blocage, cleTrajet, lireCreation, lireFait, lireModifTransport, placesAuSol, poidsBrut,
  changementsStatut, changementsTransport, journalDe, lireStatut, statutTransport, transportDe, type DocLu, type EtatModifiable, type Fait,
  type StatutTransport, type TypeFait,
  TRANSPORTS_DEPUIS, etatBon, listeBon, suiviAvis, suiviBon,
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
  it('has no « Prêt à partir » where the place books its own pickups, racks or not', () => {
    expect(statutTransport({ nb_racks: 1, faits: [], enlevement_par_lieu: true })).toBe('en_preparation')
    expect(statutTransport({ nb_racks: 1, faits: [fait('enlevement_demande')], enlevement_par_lieu: true })).toBe('depart_demande')
    const choix = changementsStatut({ statut: 'en_preparation', nb_racks: 1, faits: [], enlevement_par_lieu: true })
    expect(choix.map((c) => c.statut)).toEqual(['en_preparation', 'depart_demande', 'en_transit', 'livre'])
    expect(choix.find((c) => c.statut === 'depart_demande')?.declare).toBe('enlevement_demande')
  })
  it('is ready without racks once « Sans rack » is said (0)', () => {
    expect(statutTransport({ nb_racks: 0, faits: [] })).toBe('pret_a_partir')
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

describe('the status chosen by hand', () => {
  let n = 0
  const f = (type: TypeFait, sans_mail = false) => ({ id: ++n, type, date: '2026-12-03', sans_mail })
  const vers = (t: Parameters<typeof changementsStatut>[0], statut: StatutTransport) => changementsStatut(t).find((c) => c.statut === statut)!

  // MATEL orders Cognard itself: no rack counted, no mail from Expe.
  it('jumps forward by dating the fact that proves the step, racks or not', () => {
    const t = { statut: 'en_preparation' as const, nb_racks: null, faits: [] }
    expect(vers(t, 'depart_demande')).toMatchObject({ bloque: null, declare: 'enlevement_demande', annule: [] })
    expect(vers(t, 'en_transit')).toMatchObject({ bloque: null, declare: 'parti', annule: [] })
    expect(vers(t, 'livre')).toMatchObject({ bloque: null, declare: 'livre', annule: [] })
  })
  it('changes nothing for the current status', () => {
    expect(vers({ statut: 'pret_a_partir', nb_racks: 2, faits: [] }, 'pret_a_partir')).toEqual({ statut: 'pret_a_partir', bloque: null, declare: null, annule: [] })
  })
  it('leaves the two first steps to the racks', () => {
    expect(vers({ statut: 'en_preparation', nb_racks: null, faits: [] }, 'pret_a_partir').bloque).toContain('racks')
    expect(vers({ statut: 'pret_a_partir', nb_racks: 2, faits: [] }, 'en_preparation').bloque).toContain('racks')
  })
  it('goes back by cancelling the facts beyond the step', () => {
    const demande = f('enlevement_demande', true)
    const parti = f('parti')
    const livre = f('livre')
    const t = { statut: 'livre' as const, nb_racks: 2, faits: [demande, parti, livre] }
    expect(vers(t, 'en_transit')).toMatchObject({ bloque: null, declare: null, annule: [{ id: livre.id, type: 'livre' }] })
    expect(vers(t, 'depart_demande').annule.map((x) => x.type)).toEqual(['parti', 'livre'])
    expect(vers(t, 'pret_a_partir')).toMatchObject({ bloque: null, declare: null })
    expect(vers(t, 'pret_a_partir').annule.map((x) => x.type)).toEqual(['enlevement_demande', 'parti', 'livre'])
    expect(vers(t, 'en_preparation').bloque).toContain('racks')
  })
  it('dates the missing step when going back to one never declared', () => {
    const livre = f('livre')
    const c = vers({ statut: 'livre', nb_racks: null, faits: [livre] }, 'en_transit')
    expect(c).toMatchObject({ bloque: null, declare: 'parti', annule: [{ id: livre.id }] })
  })
  it('never takes back a request that left by mail', () => {
    const t = { statut: 'en_transit' as const, nb_racks: 2, faits: [f('enlevement_demande'), f('parti')] }
    expect(vers(t, 'pret_a_partir').bloque).toContain('e-mail')
    expect(vers(t, 'depart_demande')).toMatchObject({ bloque: null, declare: null })
  })
  it('telling the recipient is never cancelled', () => {
    const t = { statut: 'en_transit' as const, nb_racks: 2, faits: [f('destinataire_prevenu'), f('parti')] }
    expect(vers(t, 'pret_a_partir').annule.map((x) => x.type)).toEqual(['parti'])
  })
  it('reads its body', () => {
    expect(lireStatut({ statut: 'livre', date: '2026-12-04' })).toEqual({ statut: 'livre', date: '2026-12-04', livraison_prevue: null })
    expect(lireStatut({ statut: 'pret_a_partir' })).toEqual({ statut: 'pret_a_partir', date: null, livraison_prevue: null })
    expect(lireStatut({ statut: 'en_transit', date: '2026-12-09', livraison_prevue: '2026-12-11' }))
      .toEqual({ statut: 'en_transit', date: '2026-12-09', livraison_prevue: '2026-12-11' })
    expect(lireStatut({ statut: 'perdu' })).toBeNull()
    expect(lireStatut({ statut: 'livre', date: '04/12/2026' })).toBeNull()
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
  it('stays neutral when the place books its own pickup (MATEL): we wait for its notice', () => {
    expect(a({ statut: 'pret_a_partir', enlevement_par_lieu: true }, '2026-11-26')).toBeNull()
    expect(a({ statut: 'en_preparation', enlevement_par_lieu: true }, '2026-11-26')).toBeNull()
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
  it('« Sans rack »: ready, no floor place, the goods alone as gross weight', () => {
    const t = transportDe({ ...envoi, nb_racks: 0 }, [doc()], [], '2026-11-26')
    expect(t.statut).toBe('pret_a_partir')
    expect(t.places_sol).toBe(0)
    expect(t.poids_brut).toBe(t.poids)
  })
  it('knows the place orders its own pickups, and then asks nothing of us', () => {
    const matel = doc({ lieu: { id: 31, nom: 'MATEL' } })
    const t = transportDe(envoi, [matel], [], '2026-11-26', [], 0, undefined, new Set([31]))
    expect(t.enlevement_par_lieu).toBe(true)
    expect(t.action).toBeNull()
    expect(transportDe(envoi, [matel], [], '2026-11-26').action).toEqual({ couleur: 'rouge', geste: 'Demander l’enlèvement' })
  })
})

describe('bodies', () => {
  it('reads the documents of a new transport, each once', () => {
    expect(lireCreation({ documents: [{ type: 'bon_transfert', id: 4515 }, { type: 'avis', id: 12500 }, { type: 'bon_transfert', id: 4515 }] })?.documents)
      .toEqual([{ type: 'bon_transfert', id: 4515 }, { type: 'avis', id: 12500 }])
    // The carrier and the racks may come with it, or wait.
    expect(lireCreation({ documents: [{ type: 'avis', id: 1 }], idtransporteur: 21, nb_racks: 7 }))
      .toEqual({ documents: [{ type: 'avis', id: 1 }], idtransporteur: 21, nb_racks: 7 })
    expect(lireCreation({ documents: [{ type: 'avis', id: 1 }], nb_racks: 0 })?.nb_racks).toBe(0)
    expect(lireCreation({ documents: [{ type: 'avis', id: 1 }], nb_racks: -1 })).toBeNull()
    expect(lireCreation({ documents: [] })).toBeNull()
    expect(lireCreation({ documents: [{ type: 'facture', id: 1 }] })).toBeNull()
  })
  it('reads a modification, and refuses one that names nothing', () => {
    expect(lireModifTransport({})).toBeNull()
    expect(lireModifTransport({ nb_racks: 7 })).toEqual({ nb_racks: 7 })
    expect(lireModifTransport({ nb_racks: 0 })).toEqual({ nb_racks: 0 })
    expect(lireModifTransport({ nb_racks: -1 })).toBeNull()
    expect(lireModifTransport({ nb_racks: null })).toEqual({ nb_racks: null })
    expect(lireModifTransport({ numero_suivi: '  AB   12 ' })).toEqual({ numero_suivi: 'AB 12' })
    // A tracking link is a web address or nothing (lib/expe-lien-suivi.ts).
    expect(lireModifTransport({ lien_suivi: ' www.transporteur.fr/suivi/ABC ' })).toEqual({ lien_suivi: 'https://www.transporteur.fr/suivi/ABC' })
    expect(lireModifTransport({ lien_suivi: '' })).toEqual({ lien_suivi: '' })
    expect(lireModifTransport({ lien_suivi: 'javascript:alert(1)' })).toBeNull()
    expect(lireModifTransport({ livraison_prevue: '2026-12-01' })).toEqual({ livraison_prevue: '2026-12-01' })
    expect(lireModifTransport({ livraison_prevue: '01/12/2026' })).toBeNull()
  })
  it('reads a fact to declare', () => {
    expect(lireFait({ type: 'parti', date: '2026-11-27' })).toEqual({ type: 'parti', date: '2026-11-27' })
    expect(lireFait({ type: 'enlevement_demande', date: '2026-11-27' })).toBeNull()
    expect(lireFait({ type: 'livre', date: 'demain' })).toBeNull()
  })
})

describe('the weighed load', () => {
  it('is read from the envoi, and accepted by a modification', () => {
    const envoi = { id: 5, numero_suivi: '', nb_racks: 4, enlevement_prevu: null, livraison_prevue: null, cree_le: '2026-11-26 10:00:00' }
    expect(transportDe({ ...envoi, poids_pese: 951 }, [doc()], [], '2026-11-26').poids_pese).toBe(951)
    expect(transportDe(envoi, [doc()], [], '2026-11-26').poids_pese).toBeNull()
    expect(lireModifTransport({ poids_pese: 951.5 })).toEqual({ poids_pese: 951.5 })
    expect(lireModifTransport({ poids_pese: null })).toEqual({ poids_pese: null })
    expect(lireModifTransport({ poids_pese: 0 })).toBeNull()
  })
  it('a récépissé, spaces folded', () => {
    expect(lireModifTransport({ recepisse: ' 6547  8637 ' })).toEqual({ recepisse: '6547 8637' })
  })
  it('a comment, its lines kept, blanks trimmed', () => {
    expect(lireModifTransport({ commentaire: '  RDV pris  \r\n\r\n\r\nHayon  ' })).toEqual({ commentaire: 'RDV pris\n\nHayon' })
    expect(lireModifTransport({ commentaire: '   ' })).toEqual({ commentaire: '' })
  })
})

describe('changementsTransport', () => {
  const avant: EtatModifiable = {
    transporteur: 'LACHAL 59', nb_racks: 3, numero_suivi: '', recepisse: '', lien_suivi: '', enlevement_prevu: null, livraison_prevue: null, poids_pese: null,
    prix_convenu: null, offre_retenue: '', commentaire: '',
  }
  it('names each field that changed, before and after', () => {
    expect(changementsTransport(avant, { ...avant, nb_racks: 4, poids_pese: 932, enlevement_prevu: '2026-12-02' })).toEqual([
      { champ: 'Enlèvement prévu', avant: '', apres: '02/12/2026' },
      { champ: 'Racks', avant: '3', apres: '4' },
      { champ: 'Poids pesé', avant: '', apres: '932 kg' },
    ])
  })
  it('names the récépissé, after the tracking number', () => {
    expect(changementsTransport(avant, { ...avant, numero_suivi: 'X1', recepisse: '65478637' })).toEqual([
      { champ: 'N° de suivi', avant: '', apres: 'X1' },
      { champ: 'Récépissé', avant: '', apres: '65478637' },
    ])
  })
  it('names the tracking link pasted on the transport', () => {
    expect(changementsTransport(avant, { ...avant, lien_suivi: 'https://suivi.transporteur.fr/t/ABC' })).toEqual([
      { champ: 'Lien de suivi', avant: '', apres: 'https://suivi.transporteur.fr/t/ABC' },
    ])
  })
  it('is empty when nothing changed', () => {
    expect(changementsTransport(avant, { ...avant })).toEqual([])
  })
  it('names the offer kept and the price agreed', () => {
    expect(changementsTransport(avant, { ...avant, offre_retenue: 'BTL, 155 € HT', prix_convenu: 155 })).toEqual([
      { champ: 'Offre retenue', avant: '', apres: 'BTL, 155 € HT' },
      { champ: 'Prix convenu', avant: '', apres: '155 € HT' },
    ])
  })
  it('names the comment on one line', () => {
    expect(changementsTransport(avant, { ...avant, commentaire: 'RDV pris\nHayon' })).toEqual([
      { champ: 'Commentaire', avant: '', apres: 'RDV pris / Hayon' },
    ])
  })
})

describe('journalDe', () => {
  const envoi = { cree_le: '2026-11-30 09:00:00', cree_par: 'Laetitia' }
  const brut = (o: Partial<Parameters<typeof journalDe>[1][number]>) => ({
    id: 1, idenvoi: 5, type: 'parti' as const, date: '2026-11-30', cree_le: '2026-11-30 15:00:00', par: 'Laetitia', detail: null, ...o,
  })
  it('lists creation, facts, cancellations and changes, newest first', () => {
    const j = journalDe(envoi, [
      brut({ id: 7, type: 'enlevement_demande', cree_le: '2026-11-30 10:00:00', detail: { to: ['exploit@lachal.fr'] } }),
      brut({ id: 8, annule_le: '2026-11-30 16:00:00', annule_par: 'Vincent' }),
    ], [
      { id: 3, idenvoi: 5, action: 'modifie', detail: { changements: [{ champ: 'Racks', avant: '', apres: '4' }] }, cree_le: '2026-11-30 09:30:00', par: 'Laetitia' },
      { id: 4, idenvoi: 5, action: 'fichier_ajoute', detail: { nom: 'CMR.pdf' }, cree_le: '2026-11-30 17:00:00', par: 'Laetitia' },
    ])
    expect(j.map((e) => e.titre)).toEqual([
      'Document ajouté', 'Départ annulé', 'Déclaré parti le 30/11/2026', 'Enlèvement demandé', 'Modifié', 'Transport créé',
    ])
    expect(j[2]).toMatchObject({ annule: true, idfait: null })
    expect(j[3].details).toEqual(['À exploit@lachal.fr'])
    expect(j[4].details).toEqual(['Racks : - → 4'])
  })
  it('names who announced a pickup they booked, and says « Sans rack »', () => {
    const j = journalDe(envoi, [brut({ id: 10, type: 'enlevement_demande', detail: { sans_mail: true, annonce_par: 'MATEL' } })], [
      { id: 5, idenvoi: 5, action: 'modifie', detail: { changements: [{ champ: 'Racks', avant: '', apres: 'Sans rack' }] }, cree_le: '2026-11-30 09:30:00', par: 'Laetitia' },
    ])
    expect(j.map((e) => e.titre)).toContain('Ramasse annoncée par MATEL le 30/11/2026')
    const k = journalDe(envoi, [brut({ id: 11, type: 'enlevement_demande', detail: { sans_mail: true, annonce_par: 'MATEL', ramasse_le: '2026-12-11' } })], [])
    expect(k.map((e) => e.titre)).toContain('Ramasse annoncée par MATEL pour le 11/12/2026')
    expect(changementsTransport(
      { transporteur: '', nb_racks: null, numero_suivi: '', recepisse: '', lien_suivi: '', enlevement_prevu: null, livraison_prevue: null, poids_pese: null, prix_convenu: null, offre_retenue: '', commentaire: '' },
      { transporteur: '', nb_racks: 0, numero_suivi: '', recepisse: '', lien_suivi: '', enlevement_prevu: null, livraison_prevue: null, poids_pese: null, prix_convenu: null, offre_retenue: '', commentaire: '' },
    )).toEqual([{ champ: 'Racks', avant: '', apres: 'Sans rack' }])
  })
  it('offers to cancel a departure still standing', () => {
    expect(journalDe(envoi, [brut({ id: 9 })], [])[0].idfait).toBe(9)
  })
  it('a pickup request declared by hand is dated and cancellable, a mailed one is not', () => {
    const main = journalDe(envoi, [brut({ id: 10, type: 'enlevement_demande', date: '2026-12-03', detail: { sans_mail: true } })], [])[0]
    expect(main).toMatchObject({ titre: 'Enlèvement déclaré demandé le 03/12/2026', idfait: 10 })
    expect(journalDe(envoi, [brut({ id: 11, type: 'enlevement_demande', detail: { to: ['a@b.fr'] } })], [])[0].idfait).toBeNull()
    const annule = journalDe(envoi, [brut({ id: 12, type: 'enlevement_demande', detail: { sans_mail: true }, annule_le: '2026-12-03 16:00:00' })], [])
    expect(annule[0].titre).toBe('Demande d’enlèvement annulée')
  })
  it('keeps cancelled facts out of the status', () => {
    const e = { id: 5, numero_suivi: '', nb_racks: 3, enlevement_prevu: null, livraison_prevue: null, cree_le: '2026-11-26 10:00:00' }
    const t = transportDe(e, [doc()], [brut({ annule_le: '2026-11-30 16:00:00' })], '2026-11-30')
    expect(t.statut).toBe('pret_a_partir')
    expect(t.journal.length).toBe(3)
  })
})

describe('where a bon stands in ETM', () => {
  const bon = { date: '2026-12-01', idenvoi: 1, cree_le: '2026-12-01', nb_racks: 1, enlevement_prevu: '2026-12-02', livraison_prevue: '2026-12-04' }
  const rien = { cree_le: null, nb_racks: null, enlevement_prevu: null, livraison_prevue: null, demande_le: null, parti_le: null, livre_le: null }
  it('is « à faire partir » while no transport carries it', () => {
    expect(etatBon({ date: TRANSPORTS_DEPUIS, statut: null })).toBe('a_faire_partir')
    expect(suiviBon({ ...bon, idenvoi: null, cree_le: null, nb_racks: null, enlevement_prevu: null, livraison_prevue: null, faits: [] }))
      .toEqual({ etat: 'a_faire_partir', idenvoi: null, verrouille: false, ...rien })
  })
  it('knows nothing of a bon from before Expe', () => {
    expect(etatBon({ date: '2026-11-27', statut: null })).toBeNull()
    expect(etatBon({ date: null, statut: null })).toBeNull()
    expect(suiviBon({ ...bon, date: '2026-11-27', idenvoi: null, faits: [] })).toBeNull()
  })
  it('follows its transport, whatever its date', () => {
    expect(etatBon({ date: '2026-11-27', statut: 'en_transit' })).toBe('en_transit')
    // Bon 4519 on 2026-12-02: asked on the 1st, gone on the 2nd.
    expect(suiviBon({ ...bon, faits: [fait('enlevement_demande', '2026-12-01'), fait('parti', '2026-12-02')] })).toEqual({
      etat: 'en_transit', idenvoi: 1, verrouille: true, cree_le: '2026-12-01', nb_racks: 1,
      enlevement_prevu: '2026-12-02', livraison_prevue: '2026-12-04', demande_le: '2026-12-01', parti_le: '2026-12-02', livre_le: null,
    })
  })
  it('locks the bon from the pickup request on', () => {
    expect(suiviBon({ ...bon, nb_racks: null, faits: [] })?.verrouille).toBe(false)
    expect(suiviBon({ ...bon, faits: [] })?.verrouille).toBe(false)
    expect(suiviBon({ ...bon, faits: [fait('enlevement_demande')] })?.verrouille).toBe(true)
  })
  it('is « en cours » until delivered; a bon from before Expe is done', () => {
    expect(listeBon('a_faire_partir')).toBe('en_cours')
    expect(listeBon('en_preparation')).toBe('en_cours')
    expect(listeBon('en_transit')).toBe('en_cours')
    expect(listeBon('livre')).toBe('termines')
    expect(listeBon(null)).toBe('termines')
  })
})

describe('what the customer may know of an avis (espace client)', () => {
  const rien = { numero_suivi: '', recepisse: '', lien_suivi: '', faits: [] }
  it('says nothing while no person declared it gone', () => {
    expect(suiviAvis(rien)).toEqual({ etape: null, parti_le: null, livre_le: null, numero: '', lien: '' })
    expect(suiviAvis({ ...rien, faits: [fait('enlevement_demande')] }).etape).toBeNull()
  })
  it('in transit once declared gone, delivered once declared delivered', () => {
    expect(suiviAvis({ ...rien, faits: [fait('parti', '2026-12-08')] })).toMatchObject({ etape: 'en_transit', parti_le: '2026-12-08', livre_le: null })
    expect(suiviAvis({ ...rien, faits: [fait('parti', '2026-12-08'), fait('livre', '2026-12-09')] }))
      .toMatchObject({ etape: 'livre', parti_le: '2026-12-08', livre_le: '2026-12-09' })
  })
  it('a delivery declared without a departure is a delivery', () => {
    expect(suiviAvis({ ...rien, faits: [fait('livre', '2026-12-08')] })).toMatchObject({ etape: 'livre', parti_le: null, livre_le: '2026-12-08' })
  })
  it('gives the number the carrier knows it by: the « N° de suivi », else the « Récépissé »', () => {
    expect(suiviAvis({ ...rien, numero_suivi: '10804002089134' }).numero).toBe('10804002089134')
    expect(suiviAvis({ ...rien, recepisse: '1973042' }).numero).toBe('1973042')
    expect(suiviAvis({ ...rien, numero_suivi: 'Par eux même' }).numero).toBe('')
  })
  it('gives the link: the one pasted on the transport, else the carrier’s with the number', () => {
    const modele = 'https://suivi.transporteur.fr/colis/{numero}'
    expect(suiviAvis({ ...rien, numero_suivi: '10804002089134', modele }).lien).toBe('https://suivi.transporteur.fr/colis/10804002089134')
    expect(suiviAvis({ ...rien, modele }).lien).toBe('')
    expect(suiviAvis({ ...rien, lien_suivi: 'https://autre.fr/t/ABC', modele }).lien).toBe('https://autre.fr/t/ABC')
  })
})
