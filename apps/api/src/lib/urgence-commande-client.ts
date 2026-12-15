// Clients › Commandes: what there is to do on an open order, and when (ETM).
//
// Doctrine (Vincent, 2026-10-08, sharpened 2026-10-22 for every Malterre app): rouge = something
// Malterre must do NOW, time is lost until it is done; ambre = something Malterre could do now, not
// urgent, that puts us ahead of our promises (ship before the délai); neutral = nothing for us to do,
// including while someone else acts in time (TRM knitting, the dyer dyeing, the lab, the client).
// The order takes the colour of its most urgent line: the line's computed status
// (lib/statut-ligne-client.ts) crossed with its délai (ligne_commande_client.date_livraison).
//
// A line « à lancer » (écru / fini) is red whatever its délai (Vincent, 2026-10-23): there is always
// something to do now — reserve its yarn (stock or a supplier order, the Fil tab) or launch it, and
// TRM must be able to start any order it receives (planning is no reason to wait). Once its yarn is
// reserved on a supplier order the line reads « attente fil » and turns neutral. Until then the
// délai-based palier (rouge ≤ 35 j / ambre ≤ 56 j fini, ≤ 10 / 21 j écru) applied.
//
// Thresholds measured on mps_dev, 1 905 écru/fini lines ordered since 2024 (p50 / p80):
//   ready  shipped 3–9 j before the délai (median)                           → rouge ≤ 3 j,  ambre ≤ 10 j
// `screen_notes.md` § 3 « Urgence des commandes ».
//
// ONE date per line, D = date_livraison = « Prête le » (doctrine des délais §5 bis, Vincent 2026-10-28):
// production always runs on D (the Malterre reserve of the doctrine is the margin). How a ready line
// leaves is the ORDER's (lib/mode-expedition.ts), two questions (2026-10-11, Isabelle's review: ready
// orders the client will call for were red for months):
//   départ des_que_prete  ship as soon as ready, at the latest on D: amber ahead, red near D
//   départ date_exacte    leaves our factory ON D, never before (LIVA #1354): neutral before D, red
//                         from D (« Expédier » acts the date — the avis is what ETM sees as shipped,
//                         and the demande de transport asks a pickup the same day), never amber
//   départ sur_appel      ready from D, the client will call: nothing to do until 4 months past D, then
//                         chase (per client: client.relance_sur_appel, 0 = these 4 months — 2026-10-14)
//   groupee (« ensemble », with any départ)  a ready line waits, neutral, while another line of the
//                         order is still in production (the lagging line carries the urgency)
// (« commande_complete » as a mode = dès que prête + groupee, kept for old callers.)
// The first D is the engagement (delai_annonce), moving D is a journaled report (lib/report-ligne-client.ts).
//
// A line waiting for yarn reserved on a supplier order (lib/reservation-fil.ts, 2026-10-23) is
// neutral while the supplier is in time: Malterre did its part when it ordered. Once the supplier's
// date has passed, chasing it is ours to do: red. A supplier order line without a date: red too,
// asking for one is ours. And a supplier date pushed back (a report, lib/report-delai-fil.ts) from which
// the line can no longer be ready by D: red now, « date client intenable » (Vincent 2026-11-16), as for a
// knitter's or a dyer's délai.
//
// A line « à lancer » carrying a launch date (lib/lancement-ligne.ts, doctrine des délais §5, 2026-10-28)
// waits on purpose: neutral before the date, red from it (« lancement prévu le JJ/MM »). The date is the
// only way to hold a line; it acts on « à lancer » alone (once launched, the status moves on).
// Except a launch date planned too late (Vincent 2026-10-30): launched on it, the line would be ready
// after its délai, so the delay is known today — red now, the person moves the planning, asks the
// dyer for an urgency or calls the client for a report.
//
// A fini line « à lancer » whose écru is knitted and reserved but sits with us (the factory, never a
// dyer) names the transfer, not the launch (Vincent 2026-11-27, order 3957): the dyer order is made
// where the pieces are, so « à lancer » offered no gesture. Still red — moving the pieces is ours, now.
//
// A line without a délai is red (2026-10-22): giving the client a délai is ours to do now. Except a fini
// line still waiting for its étude coloris (lib/etude-ligne-client.ts): no délai can be given, the only
// action is to chase the lab or the client once they take longer than usual — red, never amber.
//
// An urgency asked of the knitter or of the dyer (lib/urgence-sst.ts, Vincent 2026-11-16) holds « date
// client intenable »: the person asked the partner to go faster to keep the client's date, and there is
// nothing to do at Malterre until it answers — neutral until the day the answer is expected, then red,
// « relancer le tricoteur / l'ennoblisseur ». The partner's délai ends it: the earliest date is then a
// real figure, in time or not.
// Never once D is passed: an urgency cannot save a date already missed.
// The same of the yarn supplier (lib/urgence-fil.ts, Vincent 2026-11-30, order 3959): asked to deliver
// earlier, a line « attente fil » is neutral until its answer is due, then red, « relancer le
// fournisseur ». A supplier past its own date is still chased as before.
//
// A divers line carries no production and nothing leaves without stock (lib/stock-divers-dispo.ts). While
// the stock on hand does not cover what is left to ship, there is nothing to do at Malterre: the goods
// are not there, and ETM does not know where a divers article comes from. Neutral until D, as a line
// waiting for its yarn or its knitting (Vincent 2026-11-27: « stock à entrer » at D-3 named an action
// nobody could take); once D has passed the promise is missed, red, « en retard, sans stock » (get the
// goods in or report the date). With the stock on hand it is a ready line: amber ahead, red near D.
//
// The card says two things, never mixed: the liseré + reason = what there is to do (no date: the card
// orients, the detail tells why; urgenceCommande), the pill = where the order stands (avancementCommande).

import type { EtatLigneClient } from './statut-ligne-client.js'
import type { AttenteEtude } from './etude-ligne-client.js'

export const SEUILS_URGENCE = {
  expedierRouge: 3,
  expedierAmbre: 10,
  /** a ready line this far past its délai is probably a remainder nobody will take */
  soldeApres: 60,
  /** a ready line « sur appel » is chased this long after its délai (Isabelle: 4 months) */
  relanceAppel: 120,
} as const

export const MODES_LIVRAISON = ['des_que_prete', 'date_exacte', 'sur_appel', 'commande_complete'] as const
export type ModeLivraison = (typeof MODES_LIVRAISON)[number]

/** ligne_commande_client.mode_livraison (smallint) → mode; anything unknown reads « dès que prête ». */
export function modeLivraisonDe(v: unknown): ModeLivraison {
  return MODES_LIVRAISON[Number(v)] ?? 'des_que_prete'
}

export type NiveauUrgence = 'rouge' | 'ambre'

export interface UrgenceCommande {
  niveau: NiveauUrgence
  /** French, shown on the card: the action only, « 2 lignes à lancer » */
  raison: string
}

export interface LigneUrgence {
  etat: EtatLigneClient
  /** ligne_commande_client.TYPE: 1 écru, 2 fini, 3 divers */
  typeKind: number
  /** D, YYYYMMDD (« ready to ship on »), or anything else for « no date » */
  dateLivraison: string | null
  /** the order's départ; absent = « dès que prête » */
  modeLivraison?: ModeLivraison
  /** the order ships all its lines together (with any départ) */
  groupee?: boolean
  /** groupee only: another line of the order is still in production */
  commandeIncomplete?: boolean
  /** mode sur_appel only: the client's own relance delay in days (client.relance_sur_appel);
   *  absent or 0 = SEUILS_URGENCE.relanceAppel */
  relanceAppel?: number
  /** a fini line waiting for its étude coloris (lib/etude-ligne-client.ts etudeUrgence); absent otherwise */
  etude?: { attente: AttenteEtude; relanceLe: string | null }
  /** état attente_fil: the earliest supplier date of the yarn it waits for (YYYYMMDD; null = none given) */
  filAttenduLe?: string | null
  /** the launch date of the line's next step (ligne_commande_client.date_lancement, YYYYMMDD); absent = none */
  lancementLe?: string | null
  /** what waits for that date (the tab where it was planned): the red reason names that action */
  lancementEtape?: 'fil' | 'tricotage' | 'ennoblissement' | null
  /** fini line à lancer: its écru is reserved, covers the line, and none of it is at a dyer
   *  (lib/statut-ligne-client.ts ecruATransferer): the action is the transfer */
  ecruATransferer?: boolean
  /** the earliest ready date if the line is launched on lancementLe (lib/delai-au-plus-tot.ts from that
   *  day, YYYYMMDD); after dateLivraison = planned too late */
  preteSiLanceLe?: string | null
  /** the launch is planned « en urgence » (lib/lancement-ligne.ts) and the date to ask of the partner
   *  holds the client's date: the delay is dealt with, nothing to do before the launch date */
  urgencePrevue?: boolean
  /** état tricotage / ennoblisseur: the earliest ready date from where the matter is now, the partners'
   *  current délais included (lib/delai-au-plus-tot.ts, YYYYMMDD); after dateLivraison = the client's date
   *  can no longer be held (LIVA #1364) */
  preteAuPlusTot?: string | null
  /** a partner was asked for an urgency on the step this line waits for and its answer is awaited
   *  (lib/urgence-sst.ts): the day it is expected (YYYYMMDD); absent = none asked */
  urgenceReponseLe?: string | null
  /** …and whose step it is: the reason names who to chase. Absent = the knitter. */
  urgenceChez?: 'fil' | 'tricotage' | 'ennoblissement' | null
  /** divers line only: the stock on hand does not cover what is left to ship (lib/stock-divers-dispo.ts).
   *  Nothing leaves without stock: the line waits for it, neutral until D, late after. */
  stockManquant?: boolean
}

/** client.relance_sur_appel → the delay the rule uses: 0, empty or invalid = the default. */
export function relanceAppelDe(v: unknown): number {
  const n = Math.round(Number(v))
  return Number.isFinite(n) && n > 0 ? n : SEUILS_URGENCE.relanceAppel
}

/** A divers line still to ship whose stock on hand does not cover what is left: it waits for its stock. */
function attendStock(l: Pick<LigneUrgence, 'etat' | 'typeKind' | 'stockManquant'>): boolean {
  return l.etat === 'attente_stock' || (l.typeKind === 3 && l.etat === 'a_lancer' && !!l.stockManquant)
}

/** A line that has not reached « prête à expédier » yet (divers: no production, ready once its stock is in). */
function enProduction(l: Pick<LigneUrgence, 'etat' | 'typeKind' | 'stockManquant'>): boolean {
  return l.etat === 'tricotage' || l.etat === 'ennoblisseur' || l.etat === 'attente_fil' || l.etat === 'planifiee'
    || (l.etat === 'a_lancer' && l.typeKind !== 3) || attendStock(l)
}

/** True while some line of the order is still in production: a « commande complète » line waits for it. */
export function commandeIncomplete(lignes: readonly Pick<LigneUrgence, 'etat' | 'typeKind' | 'stockManquant'>[]): boolean {
  return lignes.some(enProduction)
}

type Action = 'intenable' | 'relancer_urgence' | 'relancer_urgence_enno' | 'relancer_urgence_fil' | 'planif_tardive' | 'lancer' | 'transferer' | 'commander_fil' | 'tricoter' | 'ennoblir' | 'expedier' | 'retard_stock' | 'solder' | 'relancer' | 'tricotage' | 'ennoblisseur' | 'sans_delai'
  | 'relancer_fournisseur' | 'fil_sans_date'
  | 'etude_type' | 'etude_labo' | 'etude_client' | 'etude_acceptee' | 'etude_annulee'

interface Verdict {
  niveau: NiveauUrgence
  action: Action
  jours: number | null
  /** the date that ranks it (never printed: the card only orients, the detail tells why) */
  date: string | null
}

const ymd = (v: string | null | undefined) => (v && /^\d{8}$/.test(v) ? v : null)

const RANG: Record<NiveauUrgence, number> = { rouge: 2, ambre: 1 }

function joursAvant(date: string, today: Date): number {
  const t = new Date(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8))
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  return Math.round((t.getTime() - d.getTime()) / 86_400_000)
}

/** The day a ready line « sur appel » is chased, YYYYMMDD: the first day past its délai + the client's
 *  relance delay. Null when the line does not wait for the client's call (not ready, another départ, held
 *  by « ensemble », no délai). urgenceLigne turns the line red on that day and the line's card prints it
 *  (« Relance le », Vincent 2026-12-15: nobody could tell when the reminder would come): one rule. */
export function relanceAppelLe(
  l: Pick<LigneUrgence, 'etat' | 'typeKind' | 'dateLivraison' | 'modeLivraison' | 'groupee' | 'commandeIncomplete' | 'relanceAppel'>,
): string | null {
  if (!(l.etat === 'pae' || l.etat === 'attente_stock' || (l.etat === 'a_lancer' && l.typeKind === 3))) return null
  if ((l.modeLivraison ?? 'des_que_prete') !== 'sur_appel') return null
  if (l.groupee && l.commandeIncomplete) return null
  const date = ymd(l.dateLivraison)
  if (!date) return null
  const d = new Date(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8) + relanceAppelDe(l.relanceAppel) + 1)
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
}

/** The état SHOWN (pill, order scale, list tags): a line « à lancer » held by a launch date still to
 *  come is « planifiée » — a decision taken, nothing to do before the date (Vincent 2026-10-28). From
 *  the date on it is « à lancer » again, red. Divers lines have no launch. urgenceLigne keeps reading
 *  the computed a_lancer + lancementLe, so the colour rule does not move. Same for a line waiting for its
 *  étude coloris: « en étude » (lab) / « attente client », before à lancer on the order's scale.
 *  A divers line short of the stock to ship is « attente stock » (Vincent 2026-11-27). */
export function etatAffiche(etat: EtatLigneClient, typeKind: number, lancementLe: string | null | undefined, today: Date,
  etude?: { attente: AttenteEtude } | null, stockManquant?: boolean): EtatLigneClient {
  if (attendStock({ etat, typeKind, stockManquant })) return 'attente_stock'
  if (etat !== 'a_lancer' || typeKind === 3) return etat
  // Waiting for its étude coloris: who holds it (Vincent 2026-10-30). Accepted / cancelled = à lancer, red.
  if (etude?.attente === 'type') return 'etude_type'
  if (etude?.attente === 'labo') return 'etude_labo'
  if (etude?.attente === 'client') return 'etude_client'
  const d = ymd(lancementLe)
  return d && joursAvant(d, today) > 0 ? 'planifiee' : etat
}

/** One line's verdict, null when there is nothing to do on our side. */
export function urgenceLigne(l: LigneUrgence, today: Date): Verdict | null {
  if (l.etat === 'soldee' || l.etat === 'expediee' || l.etat === 'planifiee') return null
  // Waiting for its étude coloris: the délai means nothing yet, only the relance does.
  if (l.etude) {
    const { attente, relanceLe } = l.etude
    if (attente === 'annulee') return { niveau: 'rouge', action: 'etude_annulee', jours: null, date: null }
    if (attente === 'acceptee') return { niveau: 'rouge', action: 'etude_acceptee', jours: null, date: null }
    const due = ymd(relanceLe)
    if (!due) return null
    const jr = joursAvant(due, today)
    return jr <= 0
      ? { niveau: 'rouge', action: attente === 'type' ? 'etude_type' : attente === 'labo' ? 'etude_labo' : 'etude_client', jours: jr, date: due }
      : null
  }
  const date = ymd(l.dateLivraison)
  // A line still to deliver without a délai: giving one is ours to do, now.
  if (!date) return { niveau: 'rouge', action: 'sans_delai', jours: null, date: null }
  const j = joursAvant(date, today)
  const S = SEUILS_URGENCE
  const palier = (action: Action, rouge: number, ambre: number): Verdict | null =>
    j <= rouge ? { niveau: 'rouge', action, jours: j, date } : j <= ambre ? { niveau: 'ambre', action, jours: j, date } : null

  // Divers lines carry no production: « à lancer » means « not shipped yet ».
  if (l.etat === 'pae' || l.etat === 'attente_stock' || (l.etat === 'a_lancer' && l.typeKind === 3)) {
    const mode = l.modeLivraison ?? 'des_que_prete'
    if ((mode === 'commande_complete' || l.groupee) && l.commandeIncomplete) return null
    if (mode === 'sur_appel') {
      const relance = relanceAppelLe(l)
      return relance && joursAvant(relance, today) <= 0 ? { niveau: 'rouge', action: 'relancer', jours: j, date } : null
    }
    if (j < -S.soldeApres) return { niveau: 'rouge', action: 'solder', jours: j, date }
    // A divers line whose stock does not cover what is left cannot ship (Vincent 2026-11-27): it waits
    // for its stock, neutral until D like any line waiting for its matter; late once D has passed.
    if (attendStock(l)) return j < 0 ? { niveau: 'rouge', action: 'retard_stock', jours: j, date } : null
    if (mode === 'date_exacte') {
      // Leaves ON D: nothing to do before (shipping early is not what the client asked), « Expédier »
      // on the day; never amber.
      return j <= 0 ? { niveau: 'rouge', action: 'expedier', jours: j, date } : null
    }
    return palier('expedier', S.expedierRouge, S.expedierAmbre)
  }
  if (l.etat === 'attente_fil') {
    const due = ymd(l.filAttenduLe)
    // The supplier was asked for an urgency (lib/urgence-fil.ts): its answer is its date. Nothing to do
    // until the answer is due, then chase it. Never once D is passed.
    const reponse = j >= 0 && l.urgenceChez === 'fil' ? ymd(l.urgenceReponseLe) : null
    if (reponse && joursAvant(reponse, today) < 0) {
      return { niveau: 'rouge', action: 'relancer_urgence_fil', jours: joursAvant(reponse, today), date: reponse }
    }
    if (!due) return reponse ? null : { niveau: 'rouge', action: 'fil_sans_date', jours: null, date: null }
    const jf = joursAvant(due, today)
    if (jf < 0) return { niveau: 'rouge', action: 'relancer_fournisseur', jours: jf, date: due }
    if (reponse) return null
    // The supplier is in time on its current date, but that date (its reports, lib/report-delai-fil.ts)
    // leaves no room for the knitting and the dyeing: the client's date cannot be held, ours to say now.
    const prete = ymd(l.preteAuPlusTot)
    return prete && prete > date ? { niveau: 'rouge', action: 'intenable', jours: j, date } : null
  }
  if (l.etat === 'a_lancer') {
    // Its écru is with us, not at a dyer: what there is to do is the transfer (no dyer order without it).
    const transferer = l.typeKind === 2 && !!l.ecruATransferer
    // Held on purpose until its launch date: nothing to do before it.
    const lancement = ymd(l.lancementLe)
    if (lancement) {
      const jl = joursAvant(lancement, today)
      const prete = ymd(l.preteSiLanceLe)
      // …unless the plan itself answers it: launched that day « en urgence » (the partner is asked
      // with the order). A plan, not a promise — only offered for a launch close enough.
      if (jl > 0 && prete && prete > date && !l.urgencePrevue) {
        return { niveau: 'rouge', action: 'planif_tardive', jours: j, date }
      }
      if (jl > 0) return null
      const parEtape = { fil: 'commander_fil', tricotage: 'tricoter', ennoblissement: 'ennoblir' } as const
      const etape = l.lancementEtape ?? null
      const action: Action = transferer && (etape === null || etape === 'ennoblissement') ? 'transferer'
        : etape ? parEtape[etape] : 'lancer'
      return { niveau: 'rouge', action, jours: jl, date: lancement }
    }
    return { niveau: 'rouge', action: transferer ? 'transferer' : 'lancer', jours: j, date }
  }
  // tricotage / ennoblisseur: someone else acts; only a passed délai is ours to chase.
  if (j < 0) return { niveau: 'rouge', action: l.etat, jours: j, date }
  if (l.etat !== 'tricotage' && l.etat !== 'ennoblisseur') return null
  // The partner was asked for an urgency: nothing to do until its answer is due, then chase it. The
  // earliest date then rests on the date wished (lib/delai-au-plus-tot.ts), so it cannot tell whether
  // the client's date is at stake: an answer overdue is always ours to chase.
  const reponse = ymd(l.urgenceReponseLe)
  if (reponse) {
    const jr = joursAvant(reponse, today)
    const action: Action = l.urgenceChez === 'ennoblissement' ? 'relancer_urgence_enno'
      : l.urgenceChez === 'fil' ? 'relancer_urgence_fil' : 'relancer_urgence'
    return jr >= 0 ? null : { niveau: 'rouge', action, jours: jr, date: reponse }
  }
  // …or a partner's délai (its reports, LIVA #1364) that leaves no margin: the client's date cannot be held,
  // ours to tell the client and move the line's date (a report, imputable to the partner).
  const prete = ymd(l.preteAuPlusTot)
  return prete && prete > date ? { niveau: 'rouge', action: 'intenable', jours: j, date } : null
}

const LIBELLE: Record<Action, [string, string]> = {
  intenable: ['ligne : date client intenable', 'lignes : date client intenable'],
  relancer_urgence: ['ligne : urgence demandée, relancer le tricoteur', 'lignes : urgence demandée, relancer le tricoteur'],
  relancer_urgence_enno: ['ligne : urgence demandée, relancer l’ennoblisseur', 'lignes : urgence demandée, relancer l’ennoblisseur'],
  relancer_urgence_fil: ['ligne : urgence demandée, relancer le fournisseur', 'lignes : urgence demandée, relancer le fournisseur'],
  planif_tardive: ['ligne planifiée trop tard', 'lignes planifiées trop tard'],
  lancer: ['ligne à lancer', 'lignes à lancer'],
  transferer: ['ligne : pièces à transférer', 'lignes : pièces à transférer'],
  commander_fil: ['ligne : fil à commander', 'lignes : fil à commander'],
  tricoter: ['ligne à tricoter', 'lignes à tricoter'],
  ennoblir: ['ligne à ennoblir', 'lignes à ennoblir'],
  expedier: ['ligne à expédier', 'lignes à expédier'],
  retard_stock: ['ligne en retard, sans stock', 'lignes en retard, sans stock'],
  solder: ['ligne à expédier ou solder', 'lignes à expédier ou solder'],
  relancer: ['ligne sur appel : relancer le client', 'lignes sur appel : relancer le client'],
  tricotage: ['ligne en tricotage en retard', 'lignes en tricotage en retard'],
  ennoblisseur: ['ligne en ennoblissement en retard', 'lignes en ennoblissement en retard'],
  sans_delai: ['ligne sans délai : en donner un', 'lignes sans délai : en donner un'],
  relancer_fournisseur: ['ligne en attente de fil : relancer le fournisseur', 'lignes en attente de fil : relancer le fournisseur'],
  fil_sans_date: ['ligne en attente de fil sans date : la demander au fournisseur', 'lignes en attente de fil sans date : la demander au fournisseur'],
  etude_type: ['ligne en étude coloris : relancer le client pour le type', 'lignes en étude coloris : relancer le client pour le type'],
  etude_labo: ['ligne en étude coloris : relancer l’ennoblisseur', 'lignes en étude coloris : relancer l’ennoblisseur'],
  etude_client: ['ligne en étude coloris : relancer le client', 'lignes en étude coloris : relancer le client'],
  etude_acceptee: ['ligne : coloris accepté, à choisir sur la ligne', 'lignes : coloris accepté, à choisir sur la ligne'],
  etude_annulee: ['ligne sur une étude annulée : choisir un coloris', 'lignes sur une étude annulée : choisir un coloris'],
}


/** The order's colour = its most urgent line; the reason names that line's action, how many lines
 *  share it at any level (3900: 3 lines due 06/11 + 3 due 27/11 are launched together, « 6 lignes
 *  à lancer »), and the most urgent délai. Null = neutral. */
export function urgenceCommande(lignes: readonly LigneUrgence[], today: Date): UrgenceCommande | null {
  const incomplete = commandeIncomplete(lignes)
  const verdicts = lignes
    .map((l) => urgenceLigne({ ...l, commandeIncomplete: incomplete }, today))
    .filter((v): v is Verdict => v !== null)
  if (verdicts.length === 0) return null
  // Most urgent first: level, then earliest délai (no délai last within a level).
  const cle = (v: Verdict) => -RANG[v.niveau] * 1e6 + (v.jours ?? 1e5)
  verdicts.sort((a, b) => cle(a) - cle(b))
  const top = verdicts[0]
  const memes = verdicts.filter((v) => v.action === top.action)
  const [un, plusieurs] = LIBELLE[top.action]
  const n = memes.length
  // The action only, no date (Vincent 2026-10-30): the card orients, the detail screen tells why.
  return { niveau: top.niveau, raison: `${n} ${n > 1 ? plusieurs : un}` }
}

/** Most advanced last. */
const ECHELLE: readonly EtatLigneClient[] = ['etude_type', 'etude_labo', 'etude_client', 'a_lancer', 'planifiee', 'attente_fil', 'attente_stock', 'tricotage', 'ennoblisseur', 'pae', 'expediee', 'soldee']

/** Where an order stands, on the line pills' own scale: its least advanced line still to deliver
 *  (that line holds the order back); « expediee » once every line left; « soldee » when closed.
 *  Null for an open order without lines (a donation attaches pieces, not lines). */
export function avancementCommande(etats: readonly EtatLigneClient[], soldee: boolean): EtatLigneClient | null {
  if (soldee) return 'soldee'
  if (etats.length === 0) return null
  const restants = etats.filter((e) => e !== 'expediee' && e !== 'soldee')
  if (restants.length === 0) return 'expediee'
  return restants.reduce((a, b) => (ECHELLE.indexOf(b) < ECHELLE.indexOf(a) ? b : a))
}
