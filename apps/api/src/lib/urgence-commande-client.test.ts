import { describe, expect, it } from 'vitest'
import { avancementCommande, etatAffiche, modeLivraisonDe, relanceAppelLe, urgenceCommande, urgenceLigne, type LigneUrgence } from './urgence-commande-client.js'

const today = new Date(2026, 9, 8) // 08/10/2026
const dans = (j: number) => {
  const d = new Date(2026, 9, 8 + j)
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
}
const l = (etat: LigneUrgence['etat'], j: number | null, typeKind = 2): LigneUrgence =>
  ({ etat, typeKind, dateLivraison: j === null ? null : dans(j) })
const niveau = (x: LigneUrgence) => urgenceLigne(x, today)?.niveau ?? null

describe('urgenceLigne', () => {
  it('écru / fini à lancer is rouge whatever the délai: reserving the yarn or launching is ours now', () => {
    expect(niveau(l('a_lancer', 35))).toBe('rouge')
    expect(niveau(l('a_lancer', 200))).toBe('rouge')
    expect(niveau(l('a_lancer', 200, 1))).toBe('rouge')
    expect(niveau(l('a_lancer', -5, 1))).toBe('rouge')
  })
  it('prête à expédier (and an unshipped divers line): rouge ≤ 3 j, ambre ≤ 10 j', () => {
    expect(niveau(l('pae', 3))).toBe('rouge')
    expect(niveau(l('pae', 10))).toBe('ambre')
    expect(niveau(l('pae', 11))).toBe(null)
    expect(niveau(l('a_lancer', 5, 3))).toBe('ambre')
    expect(niveau(l('a_lancer', 30, 3))).toBe(null)
  })
  it('a divers line without the stock to ship waits for it: neutral until its date, late after (3951)', () => {
    const sansStock = (j: number, p: Partial<LigneUrgence> = {}): LigneUrgence => ({ ...l('a_lancer', j, 3), stockManquant: true, ...p })
    // 3951: 10 units ordered, none in stock, due in 3 days — nothing to do at Malterre
    expect(niveau(sansStock(3))).toBe(null)
    expect(niveau(sansStock(8))).toBe(null)
    expect(niveau(sansStock(0))).toBe(null)
    expect(urgenceLigne(sansStock(-1), today)).toMatchObject({ niveau: 'rouge', action: 'retard_stock' })
    expect(urgenceCommande([sansStock(-2), sansStock(-1)], today)).toEqual({ niveau: 'rouge', raison: '2 lignes en retard, sans stock' })
    expect(urgenceCommande([sansStock(2)], today)).toBe(null)
    // whatever its départ: a date exacte without stock cannot leave on D either
    expect(niveau(sansStock(0, { modeLivraison: 'date_exacte' }))).toBe(null)
    expect(urgenceLigne(sansStock(-1, { modeLivraison: 'date_exacte' }), today)?.action).toBe('retard_stock')
    // a remainder nobody will take is still to close
    expect(urgenceLigne(sansStock(-61), today)?.action).toBe('solder')
    // with its stock on hand it is a ready line
    expect(urgenceLigne(l('a_lancer', 3, 3), today)).toMatchObject({ niveau: 'rouge', action: 'expedier' })
    expect(niveau(l('a_lancer', 8, 3))).toBe('ambre')
    // never on a roll line, whatever the flag says
    expect(urgenceLigne({ ...l('pae', 3), stockManquant: true }, today)?.action).toBe('expedier')
  })
  it('a divers line waiting for its stock reads « attente stock » and holds an order that ships together', () => {
    expect(etatAffiche('a_lancer', 3, null, today, null, true)).toBe('attente_stock')
    expect(etatAffiche('a_lancer', 3, null, today, null, false)).toBe('a_lancer')
    expect(etatAffiche('a_lancer', 2, null, today, null, true)).toBe('a_lancer')
    expect(etatAffiche('expediee', 3, null, today, null, true)).toBe('expediee')
    expect(avancementCommande(['attente_stock', 'pae'], false)).toBe('attente_stock')
    expect(avancementCommande(['attente_stock', 'a_lancer'], false)).toBe('a_lancer')
    // « ensemble »: the ready roll line waits for the divers line's stock
    const pret: LigneUrgence = { ...l('pae', 2), groupee: true }
    const divers: LigneUrgence = { ...l('a_lancer', 2, 3), groupee: true, stockManquant: true }
    expect(urgenceCommande([pret, divers], today)).toBe(null)
    expect(urgenceCommande([pret, { ...divers, stockManquant: false }], today)?.raison).toBe('2 lignes à expédier')
  })
  it('a ready line 60+ days past its délai asks to ship or close', () => {
    expect(urgenceLigne(l('pae', -61), today)?.action).toBe('solder')
    expect(urgenceLigne(l('pae', -60), today)?.action).toBe('expedier')
  })
  it('in progress elsewhere is neutral until the délai has passed', () => {
    expect(niveau(l('tricotage', 0))).toBe(null)
    expect(niveau(l('ennoblisseur', 1))).toBe(null)
    expect(niveau(l('ennoblisseur', -1))).toBe('rouge')
    expect(niveau(l('tricotage', -1, 1))).toBe('rouge')
  })
  it('a partner délai that leaves no margin is rouge now: the client date cannot be held (LIVA #1364)', () => {
    const enno = (j: number, prete: number): LigneUrgence => ({ ...l('ennoblisseur', j), preteAuPlusTot: dans(prete) })
    expect(urgenceLigne(enno(10, 12), today)).toMatchObject({ niveau: 'rouge', action: 'intenable' })
    expect(niveau(enno(10, 10))).toBe(null)
    expect(urgenceLigne({ ...l('tricotage', 10, 1), preteAuPlusTot: dans(11) }, today)?.action).toBe('intenable')
    expect(urgenceLigne(enno(-1, 5), today)?.action).toBe('ennoblisseur') // already late: chase first
    expect(urgenceCommande([enno(10, 12), enno(20, 25)], today)?.raison).toBe('2 lignes : date client intenable')
  })
  it('an urgency asked of the knitter holds « intenable » until its answer is due, then it is ours to chase', () => {
    const trico = (j: number, prete: number, reponse: number): LigneUrgence =>
      ({ ...l('tricotage', j), preteAuPlusTot: dans(prete), urgenceReponseLe: dans(reponse) })
    expect(niveau(trico(10, 12, 2))).toBe(null) // answer expected in 2 days: we wait
    expect(niveau(trico(10, 12, 0))).toBe(null) // …today: still expected
    expect(urgenceLigne(trico(10, 12, -1), today)).toMatchObject({ niveau: 'rouge', action: 'relancer_urgence' })
    expect(urgenceCommande([trico(10, 12, -1)], today)?.raison).toBe('1 ligne : urgence demandée, relancer le tricoteur')
    // The same asked of the dyer (the écru is there): the reason names who to chase.
    const enno: LigneUrgence = { ...l('ennoblisseur', 10), preteAuPlusTot: dans(12), urgenceReponseLe: dans(-1), urgenceChez: 'ennoblissement' }
    expect(urgenceCommande([enno], today)?.raison).toBe('1 ligne : urgence demandée, relancer l’ennoblisseur')
    expect(niveau({ ...enno, urgenceReponseLe: dans(1) })).toBe(null)
    // The earliest date rests on the date wished while the answer is awaited (lib/delai-au-plus-tot.ts):
    // it holding the client's date says nothing, an answer overdue is ours to chase.
    expect(niveau(trico(10, 10, 1))).toBe(null)
    expect(urgenceLigne(trico(10, 10, -1), today)?.action).toBe('relancer_urgence')
    // D already passed: an urgency cannot save it.
    expect(urgenceLigne(trico(-1, 5, 2), today)?.action).toBe('tricotage')
    // The order takes the colour of its other lines: neutral only when every line is.
    expect(urgenceCommande([trico(10, 12, 2), { ...l('ennoblisseur', 10), preteAuPlusTot: dans(12) }], today)?.raison).toBe('1 ligne : date client intenable')
    expect(urgenceCommande([trico(10, 12, 2)], today)).toBe(null)
  })
  it('shipped or closed lines are always neutral, even late or without délai', () => {
    expect(niveau(l('expediee', -100))).toBe(null)
    expect(niveau(l('soldee', null))).toBe(null)
  })
  it('a line still to deliver without a délai is rouge: giving one is ours to do now', () => {
    expect(niveau(l('a_lancer', null))).toBe('rouge')
    expect(niveau(l('ennoblisseur', null))).toBe('rouge')
  })
  it('a line waiting for reserved yarn is neutral while the supplier is in time, then asks to chase it', () => {
    // 3911 bleu 1721: délai in 49 days, red « à lancer » until the yarn is reserved on order 723, due in 13 days
    expect(niveau(l('a_lancer', 49))).toBe('rouge')
    expect(niveau({ ...l('attente_fil', 49), filAttenduLe: dans(13) })).toBe(null)
    expect(niveau({ ...l('attente_fil', 49), filAttenduLe: dans(0) })).toBe(null)
    expect(niveau({ ...l('attente_fil', 49), filAttenduLe: dans(-1) })).toBe('rouge')
    expect(niveau({ ...l('attente_fil', 49), filAttenduLe: null })).toBe('rouge')
    expect(niveau({ ...l('attente_fil', null), filAttenduLe: dans(13) })).toBe('rouge') // no client délai: give one
    expect(urgenceCommande([{ ...l('attente_fil', 49), filAttenduLe: dans(-3) }], today)?.raison)
      .toBe(`1 ligne en attente de fil : relancer le fournisseur`)
  })
  it('a supplier date pushed back that leaves no room before the client date is red now', () => {
    const attente = (prete: number): LigneUrgence => ({ ...l('attente_fil', 49), filAttenduLe: dans(20), preteAuPlusTot: dans(prete) })
    expect(urgenceLigne(attente(45), today)).toBe(null)
    expect(urgenceLigne(attente(52), today)).toMatchObject({ niveau: 'rouge', action: 'intenable' })
    // a supplier past its date is chased first
    expect(urgenceLigne({ ...attente(52), filAttenduLe: dans(-2) }, today)?.action).toBe('relancer_fournisseur')
  })
  it('an urgency asked of the yarn supplier holds « date client intenable » until its answer is due', () => {
    // Order 3959: yarn due in 8 days, ready 3 days after the client date; the supplier is asked to deliver earlier.
    const attente = (reponse: number, delai = 49): LigneUrgence =>
      ({ ...l('attente_fil', delai), filAttenduLe: dans(8), preteAuPlusTot: dans(delai + 3), urgenceChez: 'fil', urgenceReponseLe: dans(reponse) })
    expect(urgenceLigne({ ...attente(2), urgenceReponseLe: null, urgenceChez: null }, today)?.action).toBe('intenable')
    expect(urgenceLigne(attente(2), today)).toBe(null)
    expect(urgenceLigne(attente(0), today)).toBe(null)
    expect(urgenceLigne(attente(-1), today)).toMatchObject({ niveau: 'rouge', action: 'relancer_urgence_fil' })
    expect(urgenceCommande([attente(-1)], today)?.raison).toBe('1 ligne : urgence demandée, relancer le fournisseur')
    // a supplier line without a date whose date is asked through the urgency waits for the answer too
    expect(urgenceLigne({ ...attente(2), filAttenduLe: null }, today)).toBe(null)
    // the supplier past its own date is still chased; and an urgency saves no date already missed
    expect(urgenceLigne({ ...attente(2), filAttenduLe: dans(-1) }, today)?.action).toBe('relancer_fournisseur')
    expect(urgenceLigne(attente(2, -1), today)?.action).toBe('intenable')
    // a line already in knitting whose deciding step is the yarn names the supplier
    expect(urgenceLigne({ ...l('tricotage', 49), urgenceChez: 'fil', urgenceReponseLe: dans(-1) }, today)?.action).toBe('relancer_urgence_fil')
  })
  it('a line « à lancer » held by a launch date is neutral before it, red from it', () => {
    const held = (lancement: number, delai: number | null = 60, etat: LigneUrgence['etat'] = 'a_lancer'): LigneUrgence =>
      ({ ...l(etat, delai), lancementLe: dans(lancement) })
    expect(niveau(held(5))).toBe(null)
    expect(niveau(held(1))).toBe(null)
    expect(niveau(held(0))).toBe('rouge')
    expect(niveau(held(-3))).toBe('rouge')
    expect(urgenceCommande([held(-3)], today)?.raison)
      .toBe(`1 ligne à lancer`)
    // the date only holds a line still to launch, never one without a délai or already launched
    expect(niveau(held(10, null))).toBe('rouge')
    expect(niveau(held(10, -2, 'tricotage'))).toBe('rouge')
    expect(niveau({ ...held(10, 49, 'attente_fil'), filAttenduLe: dans(-1) })).toBe('rouge')
    expect(niveau({ ...l('a_lancer', 60), lancementLe: 'n/a' })).toBe('rouge')
  })
  it('the step planned names the action of the red reason', () => {
    const held = (etape: LigneUrgence['lancementEtape']): LigneUrgence => ({ ...l('a_lancer', 60), lancementLe: dans(-2), lancementEtape: etape })
    expect(urgenceCommande([held('ennoblissement')], today)?.raison).toBe(`1 ligne à ennoblir`)
    expect(urgenceCommande([held('tricotage'), held('tricotage')], today)?.raison).toBe(`2 lignes à tricoter`)
    expect(urgenceCommande([held('fil')], today)?.raison).toBe(`1 ligne : fil à commander`)
    expect(niveau({ ...held('ennoblissement'), lancementLe: dans(3) })).toBe(null)
  })
  it('écru reserved with us, none at a dyer: the red reason names the transfer (3957, 2026-11-27)', () => {
    const chezNous = (p: Partial<LigneUrgence> = {}): LigneUrgence => ({ ...l('a_lancer', 45), ecruATransferer: true, ...p })
    expect(urgenceLigne(chezNous(), today)).toMatchObject({ niveau: 'rouge', action: 'transferer' })
    expect(urgenceCommande([chezNous(), l('a_lancer', 45)], today)?.raison).toBe('1 ligne : pièces à transférer')
    // held by a launch date: neutral before it, the transfer from it (dyeing planned, or no step)
    expect(niveau(chezNous({ lancementLe: dans(3), lancementEtape: 'ennoblissement' }))).toBe(null)
    expect(urgenceLigne(chezNous({ lancementLe: dans(0), lancementEtape: 'ennoblissement' }), today)?.action).toBe('transferer')
    expect(urgenceLigne(chezNous({ lancementLe: dans(0) }), today)?.action).toBe('transferer')
    // another step was planned: its own action
    expect(urgenceLigne(chezNous({ lancementLe: dans(0), lancementEtape: 'tricotage' }), today)?.action).toBe('tricoter')
    // never on an écru line (its pieces are ready as they are)
    expect(urgenceLigne({ ...chezNous(), typeKind: 1 }, today)?.action).toBe('lancer')
  })
  it('a launch date planned too late is red now: the delay is already known (3892, 2026-10-30)', () => {
    const held = (prete: number | null): LigneUrgence => ({ ...l('a_lancer', 80), lancementLe: dans(70), lancementEtape: 'ennoblissement', preteSiLanceLe: prete == null ? null : dans(prete) })
    expect(niveau(held(95))).toBe('rouge')
    expect(niveau(held(80))).toBe(null)
    expect(niveau(held(null))).toBe(null)
    expect(urgenceCommande([held(95)], today)?.raison)
      .toBe(`1 ligne planifiée trop tard`)
    // the displayed état stays « planifiée »: the pill says where it stands, the liseré what to do
    expect(etatAffiche('a_lancer', 2, dans(70), today)).toBe('planifiee')
  })
  it('…unless the launch is planned « en urgence » and that holds the date (3949, 2026-11-23)', () => {
    const held = (p: Partial<LigneUrgence>): LigneUrgence => ({ ...l('a_lancer', 25), lancementLe: dans(2), lancementEtape: 'ennoblissement', preteSiLanceLe: dans(30), ...p })
    expect(niveau(held({}))).toBe('rouge')
    expect(niveau(held({ urgencePrevue: true }))).toBe(null)
    // On the launch date the line is to launch, red, urgency planned or not.
    expect(urgenceCommande([held({ urgencePrevue: true, lancementLe: dans(0) })], today)?.raison).toBe(`1 ligne à ennoblir`)
  })
  it('a line waiting for its étude shows who holds it, before « à lancer » on the order (3904, 2026-10-30)', () => {
    expect(etatAffiche('a_lancer', 2, null, today, { attente: 'client' })).toBe('etude_client')
    expect(etatAffiche('a_lancer', 2, null, today, { attente: 'labo' })).toBe('etude_labo')
    expect(etatAffiche('a_lancer', 2, null, today, { attente: 'type' })).toBe('etude_type')
    expect(avancementCommande(['etude_labo', 'etude_type'], false)).toBe('etude_type')
    expect(etatAffiche('a_lancer', 2, null, today, { attente: 'acceptee' })).toBe('a_lancer')
    expect(etatAffiche('tricotage', 2, null, today, { attente: 'client' })).toBe('tricotage')
    expect(avancementCommande(['ennoblisseur', 'ennoblisseur', 'etude_client', 'etude_client'], false)).toBe('etude_client')
    expect(avancementCommande(['a_lancer', 'etude_labo'], false)).toBe('etude_labo')
  })
  it('a line in étude coloris asks no délai, only a relance once it is due', () => {
    const e = (attente: 'type' | 'labo' | 'client' | 'acceptee' | 'annulee', j: number | null, delai: number | null = null): LigneUrgence =>
      ({ ...l('a_lancer', delai), etude: { attente, relanceLe: j === null ? null : dans(j) } })
    expect(niveau(e('labo', 3))).toBe(null)
    expect(niveau(e('labo', 3, 5))).toBe(null) // a délai typed anyway is not judged
    expect(niveau(e('client', 1))).toBe(null)
    expect(niveau(e('client', 0))).toBe('rouge')
    expect(niveau(e('type', 1))).toBe(null)
    expect(urgenceCommande([e('type', 0)], today)).toEqual({ niveau: 'rouge', raison: `1 ligne en étude coloris : relancer le client pour le type` })
    expect(niveau(e('labo', -4))).toBe('rouge')
    expect(niveau(e('annulee', null))).toBe('rouge')
    expect(niveau(e('acceptee', null))).toBe('rouge')
    expect(niveau({ ...e('labo', -4), etat: 'expediee' })).toBe(null)
    expect(urgenceCommande([e('client', -2), l('a_lancer', 80)], today))
      .toEqual({ niveau: 'rouge', raison: `1 ligne en étude coloris : relancer le client` })
  })
})

describe('urgenceLigne: mode de livraison of a ready line', () => {
  const pae = (j: number, modeLivraison: LigneUrgence['modeLivraison']): LigneUrgence =>
    ({ etat: 'pae', typeKind: 2, dateLivraison: dans(j), modeLivraison })

  it('« sur appel » is neutral until 4 months past the délai, then asks to chase the client', () => {
    expect(niveau(pae(-30, 'sur_appel'))).toBe(null)
    expect(niveau(pae(-120, 'sur_appel'))).toBe(null)
    expect(urgenceLigne(pae(-121, 'sur_appel'), today)).toMatchObject({ niveau: 'rouge', action: 'relancer' })
  })
  it('« sur appel » prints the day it will be chased, the day the line turns red', () => {
    const le = (l: LigneUrgence) => relanceAppelLe(l)
    const ligne: LigneUrgence = { etat: 'pae', typeKind: 2, dateLivraison: '20261113', modeLivraison: 'sur_appel' }
    expect(le(ligne)).toBe('20270314')
    expect(le({ ...ligne, relanceAppel: 30 })).toBe('20261214')
    expect(le({ ...ligne, relanceAppel: 0 })).toBe('20270314')
    // red from that day, neutral the day before
    expect(urgenceLigne(ligne, new Date(2027, 2, 13))).toBe(null)
    expect(urgenceLigne(ligne, new Date(2027, 2, 14))).toMatchObject({ niveau: 'rouge', action: 'relancer' })
    // no date to print when the line does not wait for the client's call
    expect(le({ ...ligne, modeLivraison: 'des_que_prete' })).toBe(null)
    expect(le({ ...ligne, etat: 'tricotage' })).toBe(null)
    expect(le({ ...ligne, etat: 'expediee' })).toBe(null)
    expect(le({ ...ligne, dateLivraison: null })).toBe(null)
    expect(le({ ...ligne, groupee: true, commandeIncomplete: true })).toBe(null)
    expect(le({ ...ligne, groupee: true, commandeIncomplete: false })).toBe('20270314')
  })
  it('« sur appel » follows the client’s own relance delay, 0 = the default', () => {
    expect(niveau({ ...pae(-121, 'sur_appel'), relanceAppel: 180 })).toBe(null)
    expect(niveau({ ...pae(-181, 'sur_appel'), relanceAppel: 180 })).toBe('rouge')
    expect(niveau({ ...pae(-31, 'sur_appel'), relanceAppel: 30 })).toBe('rouge')
    expect(niveau({ ...pae(-121, 'sur_appel'), relanceAppel: 0 })).toBe('rouge')
    // only « sur appel » reads it
    expect(niveau({ ...pae(-5, 'des_que_prete'), relanceAppel: 365 })).toBe('rouge')
  })
  it('« date exacte » ships ON its date D (one date per line, 2026-10-28): neutral before, red from D, never amber (#1354)', () => {
    expect(niveau(pae(30, 'date_exacte'))).toBe(null)
    expect(niveau(pae(10, 'date_exacte'))).toBe(null)
    expect(niveau(pae(3, 'date_exacte'))).toBe(null)
    expect(niveau(pae(1, 'date_exacte'))).toBe(null)
    expect(niveau(pae(0, 'date_exacte'))).toBe('rouge')
    expect(urgenceLigne(pae(-61, 'date_exacte'), today)?.action).toBe('solder')
  })
  it('« ensemble » holds a ready line whatever the départ, while another is in production', () => {
    expect(niveau({ ...pae(-5, 'des_que_prete'), groupee: true, commandeIncomplete: true })).toBe(null)
    expect(niveau({ ...pae(2, 'date_exacte'), groupee: true, commandeIncomplete: true })).toBe(null)
    expect(niveau({ ...pae(-5, 'des_que_prete'), groupee: true })).toBe('rouge')
  })
  it('« date exacte » without its date is a line without date: red, give one', () => {
    expect(urgenceLigne({ etat: 'pae', typeKind: 2, dateLivraison: null, modeLivraison: 'date_exacte' }, today)?.action).toBe('sans_delai')
  })
  it('the mode never changes the production stages, which run on the délai', () => {
    const lancer: LigneUrgence = { etat: 'a_lancer', typeKind: 2, dateLivraison: dans(20), modeLivraison: 'sur_appel' }
    expect(niveau(lancer)).toBe('rouge')
  })
  it('« commande complète » waits while another line is in production, then ships like « dès que prête »', () => {
    expect(niveau({ ...pae(-5, 'commande_complete'), commandeIncomplete: true })).toBe(null)
    expect(niveau(pae(-5, 'commande_complete'))).toBe('rouge')
    // the order: the ready line waits, the lagging line alone speaks
    expect(urgenceCommande([pae(-5, 'commande_complete'), l('ennoblisseur', 20)], today)).toBe(null)
    expect(urgenceCommande([pae(-5, 'commande_complete'), l('pae', 30), l('expediee', -40)], today)?.niveau).toBe('rouge')
    // a divers line not shipped yet is ready by nature: it never holds the order back
    expect(urgenceCommande([pae(-5, 'commande_complete'), { ...l('a_lancer', 30), typeKind: 3 }], today)?.niveau).toBe('rouge')
  })
  it('the reason names the action only, never a date (the card orients, Vincent 2026-10-30)', () => {
    expect(urgenceCommande([pae(0, 'date_exacte')], today)?.raison)
      .toBe(`1 ligne à expédier`)
    expect(urgenceCommande([pae(-130, 'sur_appel')], today)?.raison)
      .toBe(`1 ligne sur appel : relancer le client`)
  })
})

describe('modeLivraisonDe', () => {
  it('reads the smallint, anything unknown is « dès que prête »', () => {
    expect(modeLivraisonDe(0)).toBe('des_que_prete')
    expect(modeLivraisonDe(1)).toBe('date_exacte')
    expect(modeLivraisonDe('2')).toBe('sur_appel')
    expect(modeLivraisonDe(3)).toBe('commande_complete')
    expect(modeLivraisonDe(null)).toBe('des_que_prete')
    expect(modeLivraisonDe(9)).toBe('des_que_prete')
  })
})

describe('urgenceCommande', () => {
  it('is neutral when no line asks for anything (and for an order without lines)', () => {
    expect(urgenceCommande([l('tricotage', 20), l('expediee', -5)], today)).toBe(null)
    expect(urgenceCommande([], today)).toBe(null)
  })
  it('takes the most urgent line and counts every line sharing its action, whatever its level', () => {
    // 3900: 3 lines due in 29 j (rouge) + 3 in 50 j (ambre) are one launch
    const u = urgenceCommande([l('a_lancer', 50), l('a_lancer', 29), l('a_lancer', 29), l('ennoblisseur', 5)], today)
    expect(u).toEqual({ niveau: 'rouge', raison: `3 lignes à lancer` })
  })
  it('red beats amber, and a passed délai says so', () => {
    const u = urgenceCommande([l('pae', 8), l('ennoblisseur', -6)], today)
    expect(u?.niveau).toBe('rouge')
    expect(u?.raison).toBe('1 ligne en ennoblissement en retard')
  })
  it('names lines without délai', () => {
    expect(urgenceCommande([l('a_lancer', null, 3), l('a_lancer', null, 3)], today))
      .toEqual({ niveau: 'rouge', raison: '2 lignes sans délai : en donner un' })
  })
})

describe('avancementCommande', () => {
  it('is the least advanced line still to deliver', () => {
    expect(avancementCommande(['expediee', 'ennoblisseur', 'pae', 'expediee'], false)).toBe('ennoblisseur')
    expect(avancementCommande(['pae', 'a_lancer'], false)).toBe('a_lancer')
    expect(avancementCommande(['tricotage', 'ennoblisseur'], false)).toBe('tricotage')
    expect(avancementCommande(['tricotage', 'attente_fil'], false)).toBe('attente_fil')
    expect(avancementCommande(['attente_fil', 'a_lancer'], false)).toBe('a_lancer')
  })
  it('is expédiée once every line left, soldée when closed, null without lines', () => {
    expect(avancementCommande(['expediee', 'expediee'], false)).toBe('expediee')
    expect(avancementCommande(['a_lancer'], true)).toBe('soldee')
    expect(avancementCommande([], true)).toBe('soldee')
    expect(avancementCommande([], false)).toBe(null)
  })
})

describe('etatAffiche: « planifiée » (Vincent 2026-10-28)', () => {
  const today = new Date(2026, 9, 28)
  it('shows a line to launch held by a date still to come as planifiée', () => {
    expect(etatAffiche('a_lancer', 2, '20261116', today)).toBe('planifiee')
  })
  it('is à lancer again from the date on', () => {
    expect(etatAffiche('a_lancer', 2, '20261028', today)).toBe('a_lancer')
    expect(etatAffiche('a_lancer', 2, '20261020', today)).toBe('a_lancer')
  })
  it('leaves any other état, a divers line and a line without date alone', () => {
    expect(etatAffiche('tricotage', 2, '20261116', today)).toBe('tricotage')
    expect(etatAffiche('a_lancer', 3, '20261116', today)).toBe('a_lancer')
    expect(etatAffiche('a_lancer', 1, null, today)).toBe('a_lancer')
  })
  it('ranks just above à lancer on the order scale', () => {
    expect(avancementCommande(['planifiee', 'a_lancer'], false)).toBe('a_lancer')
    expect(avancementCommande(['planifiee', 'tricotage'], false)).toBe('planifiee')
  })
  it('a planifiée line is neutral', () => {
    expect(urgenceLigne({ etat: 'planifiee', typeKind: 2, dateLivraison: '20261001' }, today)).toBeNull()
  })
})
