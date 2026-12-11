import { describe, expect, it } from 'vitest'
import {
  clarificationDe, doutesTricobot, estJalon, lireDecision, verdictTricobot, mailClarification, statutDe,
  actionFacture, controlerLigne, controlerPied, echeanceDe, transportDuTransporteur, type ControleLigne, type FacturationTransport, type TransportFacture,
} from './expe-factures.js'
import type { TarifLu } from './agents/factures-transport/tarif.js'
import type { Transport } from './expe-transport.js'

// What Tricobot read in Mazet's tariff for that line (v2).
const LU: TarifLu = {
  idtarif: 4, document: 'Mazet 2026', trouve: true, case: 'Mazet 2026, dépt 60, tranche 100-199 kg : 36,79 € / 100 kg',
  prix: 36.79, unite: 'cent_kg', poids: 'reel', arrondi_kg: 10, minimum: null, quantite: null,
}
const ligne = { poids_reel: 175, montant_ht: 66.22, idenvoi: null, sans_transport: '', tarif_lu: LU }
const transport = (plus: Partial<TransportFacture> = {}): TransportFacture => ({
  idenvoi: 12, destinataire: 'GANT MAILLE', destination: null, lieu: { id: 0, nom: 'Usine' } as TransportFacture['lieu'], transporteur: 'MAZET',
  depart: '2026-11-02', poids_pese: 175, poids_brut: 215, recepisse: '65478637', documents: [], prix_convenu: null, colis: null, ...plus,
})

describe('a line of an invoice', () => {
  it('right to the cent with the tariff read, matched by its récépissé: the code multiplies', () => {
    expect(controlerLigne(ligne, transport())).toMatchObject({
      transport: 'recepisse', source: 'tarif', prix_attendu: 66.22, ecart_prix: 0, etat: 'ok', tarif: { prix: 66.22 },
    })
  })
  it('a price off the tariff is an écart, its amount said', () => {
    expect(controlerLigne({ ...ligne, montant_ht: 70 }, transport())).toMatchObject({ ecart_prix: 3.78, etat: 'ecart' })
  })
  it('our weight beside, the estimate while nothing is weighed', () => {
    expect(controlerLigne(ligne, transport({ poids_pese: null, poids_brut: 180 }))).toMatchObject({ notre_poids: 180, poids_estime: true, etat: 'ok' })
  })
  it('no transport: to match, unless a reason is given', () => {
    expect(controlerLigne(ligne, null).etat).toBe('a_rapprocher')
    expect(controlerLigne({ ...ligne, sans_transport: 'Avant Expe' }, null)).toMatchObject({ transport: 'sans_transport', etat: 'ok' })
  })
  it('the « Prix convenu » of its transport before the tariff', () => {
    expect(controlerLigne(ligne, transport({ prix_convenu: 60 }))).toMatchObject({ source: 'convenu', prix_attendu: 60, ecart_prix: 6.22, etat: 'ecart' })
  })
  it('a tariff with no price for it: the model\'s reason, and an écart', () => {
    const c = controlerLigne({ ...ligne, tarif_lu: { ...LU, trouve: false, prix: null, case: 'Département absent du tarif' } }, transport())
    expect(c).toMatchObject({ prix_attendu: null, message: 'Département absent du tarif', etat: 'ecart' })
  })
  it('no tariff read: said, and an écart', () => {
    expect(controlerLigne({ ...ligne, tarif_lu: null }, transport())).toMatchObject({ message: 'Aucun tarif lu pour ce jour.', etat: 'ecart' })
  })
})

describe('a transport of a carrier (tab « Transports »)', () => {
  const t = (plus: Partial<Transport> = {}) => ({
    idenvoi: 12, statut: 'livre', date: '2026-12-01', faits: [], enlevement_prevu: '2026-12-02', destinataire: 'GANT MAILLE', destination: null,
    lieu: { id: 0, nom: 'Usine' }, nb_racks: 2, poids_pese: null, poids_brut: 255, poids: 175, recepisse: '', numero_suivi: '', documents: [],
    colis: null, prix_convenu: null, ...plus,
  }) as unknown as Transport
  const ligneF = (plus: Partial<FacturationTransport> = {}): FacturationTransport => ({
    idfacture: 3, numero: '61118041', date_facture: '2026-11-30', idligne: 9, recepisse: '65478637', montant_ht: 66.22, prix_tarif: 66.22,
    statut: 'a_verifier', a_fichier: true, action: { couleur: 'rouge', geste: 'Vérifier la facture 61118041' }, ...plus,
  })
  it('not billed: nothing expected but its « Prix convenu », no écart', () => {
    expect(transportDuTransporteur(t(), [])).toMatchObject({ depart: '2026-12-02', poids: 255, poids_estime: true, facture_ht: null, prix_attendu: null, ecart: null })
    expect(transportDuTransporteur(t({ prix_convenu: 80 }), [])).toMatchObject({ prix_attendu: 80, source_prix: 'convenu', ecart: null })
  })
  it('billed: the lines summed against the tariff', () => {
    const r = transportDuTransporteur(t({ poids_pese: 250 }), [ligneF(), ligneF({ idligne: 10, montant_ht: 10, prix_tarif: 8 })])
    expect(r).toMatchObject({ poids: 250, poids_estime: false, facture_ht: 76.22, prix_attendu: 74.22, source_prix: 'tarif', ecart: 2 })
  })
  it('one line with no price from the tariff: no price expected', () => {
    expect(transportDuTransporteur(t(), [ligneF({ prix_tarif: null })])).toMatchObject({ facture_ht: 66.22, prix_attendu: null, ecart: null })
  })
  it('no racks counted: the goods alone, estimated', () => {
    expect(transportDuTransporteur(t({ poids_brut: null, nb_racks: null }), [])).toMatchObject({ poids: 175, poids_estime: true })
  })
})

describe('the foot of invoice 61118041', () => {
  const pied = controlerPied({
    lignes: [66.22, 100.36, 51.51, 49.72, 47.83].map((m) => ({ montant_ht: m })),
    total_transport: 315.64, gasoil_taux: 32.11, gasoil_base: 315.64, gasoil_montant: 101.35,
    contributions: [8, 12.52, 3.25, 4.45, 4.9].map((m) => ({ montant: m })), total_ht: 450.11, tva: 90.02, total_ttc: 540.13,
  })
  it('every total right', () => {
    expect(pied.map((p) => [p.attendu, p.ok])).toEqual([[315.64, true], [101.35, true], [450.11, true], [540.13, true]])
  })
})

describe('what an invoice asks of Malterre', () => {
  const f = { numero: '61118041', echeance: '2026-12-30', date_facture: '2026-11-30' }
  it('its state follows its lines', () => {
    expect(statutDe([])).toBe('a_verifier')
    expect(statutDe(['conforme', null])).toBe('a_verifier')
    expect(statutDe(['ecart', null])).toBe('a_verifier')
    expect(statutDe(['conforme', 'conforme'])).toBe('conforme')
    expect(statutDe(['conforme', 'ecart'])).toBe('ecart')
  })
  it('red to check, its due date said in its last 7 days, nothing once conforme', () => {
    expect(actionFacture(f, 'a_verifier', null, '2026-12-08')).toEqual({ couleur: 'rouge', geste: 'Vérifier la facture 61118041' })
    expect(actionFacture(f, 'a_verifier', null, '2026-12-23')).toEqual({ couleur: 'rouge', geste: 'Vérifier la facture 61118041 (échéance le 30/12/2026)' })
    expect(actionFacture(f, 'conforme', null, '2026-12-23')).toBeNull()
  })
  it('an écart: red until asked, the carrier has 3 working days, then red to chase', () => {
    expect(actionFacture(f, 'ecart', null, '2026-12-10', 'MAZET')).toEqual({ couleur: 'rouge', geste: 'Clarifier l’écart de la facture 61118041' })
    // Asked on Thursday 10/12: Fri, Mon, Tue are its 3 working days.
    const c = clarificationDe([{ type: 'demande', canal: 'email', cree_le: '2026-12-10 16:00', cree_par: 'Laetitia' }])!
    expect(c.reponse_due).toBe('2026-12-15')
    expect(actionFacture(f, 'ecart', c, '2026-12-15', 'MAZET')).toBeNull()
    expect(actionFacture(f, 'ecart', c, '2026-12-16', 'MAZET')).toEqual({
      couleur: 'rouge', geste: 'Relancer MAZET (facture 61118041, sans réponse depuis le 10/12/2026)',
    })
    // A call on the 16th gives it 3 working days again (Christmas skipped).
    const r = clarificationDe([
      { type: 'demande', canal: 'email', cree_le: '2026-12-10 16:00', cree_par: 'Laetitia' },
      { type: 'relance', canal: 'telephone', cree_le: '2026-12-22 09:00', cree_par: 'Laetitia' },
    ])!
    expect([r.nb_relances, r.dernier_canal, r.reponse_due]).toEqual([1, 'telephone', '2026-12-28'])
  })
  it('the request lists the écarts with their notes', () => {
    const m = mailClarification({
      numero: '61118041', date_facture: '2026-11-30', total_ht: 450.11,
      ecarts: [{ jour: '2026-11-05', recepisse: '65479157', destinataire: 'Bontemps', departement: '59', localite: 'VILLERS OUTREAUX', note: '430 kg facturés, 410 pesés' }],
    })
    expect(m.sujet).toBe('Facture N°61118041 - demande de clarification - ETS Malterre')
    expect(m.corps).toContain('- 05/11/2026, récépissé 65479157 (Bontemps, 59 VILLERS OUTREAUX) : 430 kg facturés, 410 pesés')
    expect(m.corps).toContain('l’écart suivant')
  })
  it('an écart says what is wrong', () => {
    expect(lireDecision({ decision: 'ecart', note: '  ' })).toBeNull()
    expect(lireDecision({ decision: 'ecart', note: ' 180 kg facturés, 175 pesés ' })).toEqual({ decision: 'ecart', note: '180 kg facturés, 175 pesés' })
    expect(lireDecision({ decision: 'conforme', note: 'x' })).toEqual({ decision: 'conforme', note: '' })
    expect(lireDecision({ decision: null })).toEqual({ decision: null, note: '' })
  })
  it('due 30 days after its date when not printed', () => {
    expect(echeanceDe({ echeance: null, date_facture: '2026-11-30' })).toBe('2026-12-30')
  })
})

describe('the history of an invoice', () => {
  it('keeps its steps, not the work on its lines', () => {
    expect(['Déposée (61118041.pdf)', 'Facture en écart', 'Clarification demandée par mail', 'Relance par mail', 'Facture conforme'].every(estJalon)).toBe(true)
    expect(['Transport N° 21 conforme', 'Transport N° 21 rapproché', 'Corrigée', 'Lue par Tricobot (agent, v2)'].some(estJalon)).toBe(false)
  })
})

describe('Tricobot checks a line', () => {
  const c = (plus: Partial<ControleLigne>): ControleLigne => ({
    transport: 'recepisse', tarif: { document: 'Tarif Mazet 2026', case: 'dépt 59, 400-499 kg', trouve: true, prix: 100.36, calcul: '430 kg × 23,34 € / 100 kg = 100,36 €' },
    source: 'tarif', prix_attendu: 100.36, ecart_prix: 0, notre_poids: 410, poids_estime: false, message: null, etat: 'ok', ...plus,
  })
  it('conforme when the price is the tariff’s, écart with the gap, nothing he cannot check', () => {
    expect(verdictTricobot({ recepisse: '65479157', montant_ht: 100.36 }, c({}))).toEqual({
      decision: 'conforme', pourquoi: 'Tarif (dépt 59, 400-499 kg) : 430 kg × 23,34 € / 100 kg = 100,36 €. Facturé pareil.',
    })
    expect(verdictTricobot({ recepisse: '65479157', montant_ht: 102.5 }, c({ ecart_prix: 2.14, etat: 'ecart' })).decision).toBe('ecart')
    expect(verdictTricobot({ recepisse: '65479157', montant_ht: 100.36 }, c({ etat: 'a_rapprocher', transport: 'a_rapprocher' })).decision).toBeNull()
    expect(verdictTricobot({ recepisse: '65479157', montant_ht: 100.36 }, c({ prix_attendu: null, message: 'Aucun tarif lu pour ce jour.', etat: 'ecart' })).decision).toBeNull()
  })
  it('his proposal waits for a person, in red', () => {
    expect(statutDe(['conforme'], true)).toBe('a_valider')
    expect(actionFacture({ numero: '61118041', echeance: null, date_facture: null }, 'a_valider', null, '2026-12-10'))
      .toEqual({ couleur: 'rouge', geste: 'Valider la vérification de Tricobot (facture 61118041)' })
  })
})

describe('would Tricobot validate an invoice alone', () => {
  const ligne = { idenvoi_tricobot: 21, decision_tricobot: 'conforme' as const, pourquoi_tricobot: 'Récépissé 65478637 : transport N° 21.' }
  const sure = { numero: '61118041', remarques: [], pied: [{ libelle: 'Total HT', ok: true }], lignes: [ligne, { ...ligne, idenvoi_tricobot: 22 }] }
  it('yes when nothing is left to doubt', () => {
    expect(doutesTricobot(sure)).toEqual([])
  })
  it('no, and why, otherwise', () => {
    expect(doutesTricobot({ ...sure, lignes: [{ ...ligne, pourquoi_tricobot: 'Seul transport vers le 80 parti autour du 26/11/2026 : N° 25.' }] }))
      .toEqual(['1 ligne rapprochée par la date, pas par le récépissé.'])
    expect(doutesTricobot({ ...sure, lignes: [{ ...ligne, decision_tricobot: 'ecart' }, { ...ligne, idenvoi_tricobot: null, decision_tricobot: null }] }))
      .toEqual(['1 ligne sans transport trouvé.', '1 écart de prix.'])
    expect(doutesTricobot({ ...sure, remarques: ['Page 2 illisible.'], pied: [{ libelle: 'Total HT', ok: false }] }))
      .toEqual(['Le pied ne retombe pas : Total HT.', 'Sur le PDF : Page 2 illisible.'])
  })
})
