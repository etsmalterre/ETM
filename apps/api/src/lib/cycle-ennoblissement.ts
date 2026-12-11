// Sous-traitants › Ennoblissement: the life cycle of a dye order and of each of
// its lots (decided with Vincent 2026-10-11, plan ~/.claude/plans/cycle-ennoblissement.md).
//
// Built from Pierre-Emmanuel's Journal (571 orders, oct. 2025 → oct. 2026), where
// he typed one code per lot: ACP (waiting for the dyer's measures; ACB at
// Bontemps), ACL (waiting for our control on the tirelle), « lot/s » (soumission
// sent to the client), « coloris validé » (the client accepted the COLORIS before the
// stenter — read as « lot validated » until LIVA #1313),
// « reprise » / lot suffixed R. On the 16 open lots of 2026-10-11 every code
// matched data ETM already holds, so the steps are COMPUTED here and nothing new
// is typed: he stops writing codes and relance dates.
//
//   Lot steps (first match wins) — since 2026-10-22 (LIVA #1304) the Suivi lots
//   screen owns the whole cycle: soumissions, the client's answers, the rapport
//   de contrôle and the validation are lot gestures there, and « Valider le
//   lot » is refused while anything below is still to do (prealablesValidation).
//   Two soumissions since LIVA #1313 (lib/soumission-lot.ts): the COLORIS one,
//   before the stenter — the lot exists before its reception then — and the
//   STABILITÉS one, on the received rolls:
//     valide              suivilot état 3 (or the legacy état 4 « expédié »)
//     en_reprise          état 2, or an open reprise (lib/reprises.ts — the dyer reworks it)
//     coloris_soumis      a coloris soumission names the lot, the client has not answered
//     reteinture          the client refused the coloris before the stenter: MATEL dyes
//                         the lot again (same number) and tells us when to submit it again
//     ok_ramer_a_envoyer  coloris accepted, not received, the « coloris validé » mail not sent
//     en_rame             « coloris validé » sent: the dyer puts the lot on the stenter and ships it —
//                         due with its line's délai, not a number of days after the mail (2026-11-26)
//     soumis              a stabilités soumission names the lot, no answer yet
//     refuse_client       the client refused it (or the coloris of a received lot):
//                         the only way on is « Reprendre »
//     coloris_a_soumettre a received lot whose coloris the client asks, never submitted
//     attente_mesures     the dyer's laize / poids / stabilités incomplete (ACP):
//                         shown « Contrôle ennoblisseur »
//     attente_tirelle     our tirelle laize / poids / stabilités incomplete (ACL):
//                         « Contrôle Malterre » — either control is skipped when
//                         the reference does not ask it (lib/controles-lot.ts)
//     a_soumettre         the client asks the stabilités for this reference
//                         (Clients › Gestion, designation_client.soumettre), none sent
//                         since the lot's last return from reprise
//     rc_a_envoyer        a client switched « rapport de contrôle » holds pieces of
//                         the lot not shipped yet, and has not been sent its report
//     a_valider           nothing left to do: the responsable qualité validates
//
// Every step says whose move it is and when to chase: the relance is computed
// from the step's own date, never typed. A soumission waits for the CLIENT until
// the day of our relance, chosen ONCE when the mail leaves (Vincent 2026-12-09,
// migration 0114: RELANCE_J.soumis (5) working days proposed,
// changed at most to RELANCE_CLIENT_MAX_J, never afterwards: if we said we would
// chase it that day, we chase it). Then it is ours to chase it (« Relancer le
// client » on Suivi lots, an e-mail recorded in relance_soumission, Vincent
// 2026-11-27), which sets the next day the same way. A soumission sent before
// 0114 reads the computed day (`relanceClientDue`). Our relances move only OUR
// next chase. The dyer gets back the WHOLE wait of a coloris asked before the
// stenter (Vincent 2026-12-09, order 9186): from the send to the « coloris
// validé » mail (or the answer, on a refusal) its délai is pushed day for day,
// and while the answer is waited it has no clock (`calendrierTraitement`). The DYER's controls of a received lot
// are chased the same way (« Relancer l'ennoblisseur », relance_controle, same
// day): red once the control window is over, calm RELANCE_J.relance_controle
// working days after each relance. So is the TIRELLE our own control waits for
// (« Contrôle Malterre »), when the dyer did not send it (motif 'tirelle', 0125,
// Vincent 2026-12-11): never a « repousser le délai », the mail is the fact.
// Delays below are first estimates, to be
// corrected from PE's use like the point's rules.

import { mpsPg } from './mps-pg.js'
import { ajouterJoursOuvres, joursOuvresEntre } from './jours-ouvres.js'
import { consumedEcruIds } from './fini-sources.js'
import { faitsReprises, receptionPasse } from './reprises.js'
import { clientsDesLots, cleLotLigne } from './rapport-controle-lot.js'
import { echeanceDelai, lireFaitsDelai, relanceDue, derniereRelance, historiqueDelai, type EvenementDelai, type FaitsDelai } from './delai-sst.js'
import { urgenceDemandee, urgencesLignes, type UrgenceLigne } from './urgence-sst.js'
import { delaiEchu, lireRelancesRetard, retardCalme } from './relance-retard-sst.js'
import { natureInferee, naturesDemandees, type NatureSoumission } from './soumission-lot.js'
import { CONTROLES_PAR_DEFAUT, controlesDeRef, mesuresManquantes, type ControlesRef } from './controles-lot.js'
import { colorisAControler } from './coloris-lot.js'

export type EtapeLot =
  | 'coloris_soumis'
  | 'reteinture'
  | 'ok_ramer_a_envoyer'
  | 'en_rame'
  | 'coloris_a_soumettre'
  | 'attente_mesures'
  | 'attente_tirelle'
  | 'a_soumettre'
  | 'soumis'
  | 'refuse_client'
  | 'rc_a_envoyer'
  | 'a_valider'
  | 'en_reprise'
  | 'valide'

export type Main = 'teinturier' | 'nous' | 'client'

/** suivilot.idetatlot */
export const ETAT_LOT = { EN_CONTROLE: 1, EN_REPRISE: 2, VALIDE: 3, EXPEDIE: 4, ATTENTE_DECISION: 5 } as const

/** One soumission of the lot (coloris or stabilités). */
export interface SoumissionFait {
  /** The client asks it for this reference (designation_client.soumettre). */
  requise: boolean
  /** The latest one sent that still counts. 'YYYY-MM-DD' — a stabilités
   *  soumission sent before the lot's latest return from reprise, or a coloris
   *  one before its latest re-dye, was about the old lot. */
  envoyeeLe: string | null
  /** The client's answer to it, recorded on Suivi lots. null = not answered yet.
   *  `le` 'YYYY-MM-DD HH:MM:SS.mmm' (ms: an answer and a new send can share a second). */
  reponse: { accepte: boolean; commentaire: string; le: string; par?: string } | null
  /** The days we chased the client for this answer since that send (« Relancer
   *  le client », relance_soumission), sorted. 'YYYY-MM-DD'. Absent = never. */
  relances?: string[]
  /** The day it is ours to chase the client again: the one chosen when the latest mail left (the send, or our
   *  latest relance), else that mail + the setting's working days. Absent = the computed day
   *  (`relanceClientDue`). 'YYYY-MM-DD' */
  relancePrevue?: string
}

export const SANS_SOUMISSION: SoumissionFait = { requise: false, envoyeeLe: null, reponse: null }

export interface LotFait {
  lot: string
  idsuivilot: number
  /** Its dye line (suivilot.idligne_commande_sous_traitant); 0 = known only from a soumission mail. */
  idligne?: number
  etat: number
  /** suivilot.date: the day the lot was received (BL). 'YYYY-MM-DD'. null =
   *  not received yet: the lot exists through its coloris soumission. */
  reception: string | null
  /** The day the CURRENT pass was received (lib/reprises.ts receptionPasse()):
   *  the last return from reprise when the lot was reworked. The control windows
   *  count from it (Vincent 2026-12-10: a lot back from reprise follows the
   *  normal procedure). Absent = `reception`. */
  receptionPasse?: string | null
  /** The dyer's control is done: laize, poids and stabilités given (*_sst), or
   *  the reference does not ask it (lib/controles-lot.ts). */
  mesuresTeinturier: boolean
  /** Our control of the tirelle is done (*_tirelle), or not asked. */
  tirelleMesuree: boolean
  /** The measures still missing of each control asked (for the reasons shown). */
  manqueTeinturier?: string[]
  manqueMalterre?: string[]
  /** The days we chased the dyer for its controls since the lot came (back) to us
   *  (« Relancer l'ennoblisseur », relance_controle), sorted. 'YYYY-MM-DD'. Absent = never. */
  relancesControle?: string[]
  /** The days we chased the dyer for the TIRELLE our control waits for
   *  (« Relancer l'ennoblisseur » at « Contrôle Malterre », motif 'tirelle'), sorted. */
  relancesTirelle?: string[]
  /** What the lot's reference asks. Absent = both controls. */
  controles?: ControlesRef
  coloris: SoumissionFait
  stabilites: SoumissionFait
  /** The « coloris validé » mail, sent after the client accepted the coloris. 'YYYY-MM-DD' */
  okRamerLe?: string | null
  /** The dyer's time on the lot's LINE (`tempsDesLignes`): from the bon de commande to the line's délai, pushed
   *  by what the client took beyond its days on the line's coloris answers. What a lot « en rame » is due by
   *  (Vincent 2026-11-26). Absent: the line carries no délai, or the lot no line. */
  tempsLigne?: { depuis: string | null; echeance: string; relancesRetard?: string[] } | null
  /** Clients still owed a rapport de contrôle for this lot (names). */
  rcAEnvoyer?: string[]
  /** A reprise of the lot is open at the dyer (lib/reprises.ts). */
  repriseOuverte?: boolean
  /** …its nature: back on the stenter or re-dyed (LIVA #1313). */
  repriseNature?: 'rame' | 'teinture' | null
  /** How many reprises the lot went through (« repris ×N »). */
  reprises?: number
  /** The open reprise's motif. */
  repriseMotif?: string | null
}

/** Working days the other side gets before we chase. Estimates (2026-10-11). */
export const RELANCE_J = {
  /** « En contrôle » (Vincent 2026-11-03): once the BL is in and the rolls received,
   *  the lot has this long, counted from its reception, for the dyer's measures,
   *  our tirelle, the soumission, the rapport de contrôle and « Valider le lot ».
   *  Red only after: relance the dyer or do the Malterre controls. The Point still
   *  asks the measures every day, only the colour waits. */
  controle: 5,
  /** The dyer's days after we chased it for its controls, before it is ours to
   *  chase again (Vincent 2026-11-27) — what it gets after a relance of its délai
   *  too (lib/delai-sst.ts RELANCE_SUIVANTE_J). */
  relance_controle: 2,
  /** The tirelle chased (« Relancer l'ennoblisseur pour la tirelle »): the time
   *  to send it, receive it and do our controls (Vincent 2026-12-11). */
  relance_tirelle: 3,
  /** The client answers a soumission; and, once we chased it, the days it gets
   *  again before the next relance (Vincent 2026-11-27: « repartir pour 5 jours »).
   *  Only the day proposed since 2026-12-09: the person sending the mail may move
   *  it (at most RELANCE_CLIENT_MAX_J), never afterwards. */
  soumis: 5,
  /** The dyer rames the lot and ships it after the « coloris validé » — only when its line carries no délai:
   *  a lot « en rame » is due with its line's délai (`LotFait.tempsLigne`, Vincent 2026-11-26: the bon de
   *  livraison on the last day of the délai is on time; three days from the mail was an estimate of 2026-10-22
   *  that turned a lot red, or kept it calm, against its own order). */
  en_rame: 3,
  /** Our own decisions outside the control window (refused by the client,
   *  coloris validé to pass on): flagged once they wait this long. */
  nous: 1,
} as const

export interface EtatLot {
  lot: string
  idsuivilot: number
  etape: EtapeLot
  main: Main | null
  /** When to chase whoever has the move. 'YYYY-MM-DD', null = nothing to chase. */
  relance: string | null
  /** Reprises the lot went through (0 = never reworked). */
  reprises: number
  /** The step's window (depuisEtape): since when, and the working days it gets.
   *  null = no date known (en reprise, reteinture). */
  fenetre: { depuis: string; delai: number } | null
}


/** Today, 'YYYY-MM-DD', in the server's time zone. */
function aujourdhuiIsoLocal(): string {
  const t = new Date()
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}

/** `iso` + n working days: no weekend, no French public holiday (lib/jours-ouvres.ts, #1339). */
export function plusJoursOuvres(iso: string, n: number): string {
  const r = ajouterJoursOuvres(iso.replace(/-/g, ''), n)
  return `${r.slice(0, 4)}-${r.slice(4, 6)}-${r.slice(6, 8)}`
}

const enAttente = (s: SoumissionFait) => !!s.envoyeeLe && !s.reponse
const refusee = (s: SoumissionFait) => !!s.envoyeeLe && !!s.reponse && !s.reponse.accepte

/** The last day the client heard from us about this soumission: its send, or
 *  our latest relance since. null = never sent. Pure. */
export function dernierContactClient(s: Pick<SoumissionFait, 'envoyeeLe' | 'relances'>): string | null {
  if (!s.envoyeeLe) return null
  const derniere = s.relances?.at(-1)
  return derniere && derniere > s.envoyeeLe ? derniere : s.envoyeeLe
}

/** The farthest relance day the person sending may choose: working days after the mail (Vincent 2026-12-09). */
export const RELANCE_CLIENT_MAX_J = 10

/** When it is ours to chase the client for its answer: the day chosen when the latest mail left (the send, then
 *  each relance: `relancePrevue`), else RELANCE_J.soumis working days after the latest of the send and our
 *  relances — calm in between, then due again, and so on. null = never sent. Pure. */
export function relanceClientDue(s: Pick<SoumissionFait, 'envoyeeLe' | 'relances' | 'relancePrevue'>): string | null {
  const contact = dernierContactClient(s)
  if (!contact) return null
  return s.relancePrevue ?? plusJoursOuvres(contact, RELANCE_J.soumis)
}

/** The relance day proposed when a mail to the client leaves on `jour`: `jours` working days after it. Pure. */
export const relanceProposee = (jour: string, jours: number): string => plusJoursOuvres(jour, jours)

/** The relance day of a mail to the client leaving on `jour`: the one chosen in the dialog, else the one proposed
 *  (`jours`, the setting), with its refusal (null = valid). Pure. */
export function relanceChoisie(jour: string, jours: number, choisie?: string | null): { date: string; refus: string | null } {
  const date = choisie || relanceProposee(jour, jours)
  return { date, refus: refusRelancePrevue(jour, date) }
}

/** What the dialog of a mail to the client proposes for its relance day, and the farthest day it accepts. Pure. */
export const relanceDialogue = (jour: string, jours: number) => ({ proposee: relanceProposee(jour, jours), max: plusJoursOuvres(jour, RELANCE_CLIENT_MAX_J) })

/** Refusal of a relance day chosen when a mail leaves on `jour`: after that day, at most RELANCE_CLIENT_MAX_J
 *  working days after it. The message, or null when valid. Pure. */
export function refusRelancePrevue(jour: string, date: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Date de relance invalide.'
  if (date <= jour) return 'La relance doit être après aujourd’hui.'
  const max = plusJoursOuvres(jour, RELANCE_CLIENT_MAX_J)
  if (date > max) return `La relance ne peut pas dépasser ${RELANCE_CLIENT_MAX_J} jours ouvrés (le ${max.slice(8, 10)}/${max.slice(5, 7)}).`
  return null
}

/** When it is ours to chase the dyer for the controls of a received lot: the end
 *  of the control window (reception + RELANCE_J.controle), or
 *  RELANCE_J.relance_controle working days after our latest relance when that is
 *  later — calm in between, then due again, and so on. A relance sent before the
 *  window ended never shortens it. null = not received. Pure. */
export function relanceControleDue(
  l: Pick<LotFait, 'reception' | 'receptionPasse' | 'relancesControle' | 'relancesTirelle'>,
  motif: MotifRelanceControle = 'controles',
): string | null {
  const r = debutControle(l)
  if (!r) return null
  const fin = plusJoursOuvres(r, RELANCE_J.controle)
  const derniere = relancesDuMotif(l, motif).at(-1)
  const apres = derniere ? plusJoursOuvres(derniere, joursApresRelance(motif)) : null
  return apres && apres > fin ? apres : fin
}

/** What a « Relancer l'ennoblisseur » chases: its controls (« Contrôle
 *  ennoblisseur ») or the tirelle our own control waits for (« Contrôle Malterre »). */
export type MotifRelanceControle = 'controles' | 'tirelle'

/** The motif a relance takes at this step; null = the dyer holds nothing we wait for. */
export function motifRelanceControle(etape: EtapeLot): MotifRelanceControle | null {
  return etape === 'attente_mesures' ? 'controles' : etape === 'attente_tirelle' ? 'tirelle' : null
}

/** Working days the dyer gets after a relance of this motif. */
export function joursApresRelance(motif: MotifRelanceControle): number {
  return motif === 'tirelle' ? RELANCE_J.relance_tirelle : RELANCE_J.relance_controle
}

function relancesDuMotif(l: Pick<LotFait, 'relancesControle' | 'relancesTirelle'>, motif: MotifRelanceControle): string[] {
  return (motif === 'tirelle' ? l.relancesTirelle : l.relancesControle) ?? []
}

/** Where the controls' window starts: the reception of the current pass. Pure. */
export function debutControle(l: Pick<LotFait, 'reception' | 'receptionPasse'>): string | null {
  return l.reception ? l.receptionPasse ?? l.reception : null
}

export function etapeLot(l: LotFait): EtapeLot {
  if (l.etat === ETAT_LOT.VALIDE || l.etat === ETAT_LOT.EXPEDIE) return 'valide'
  if (l.etat === ETAT_LOT.EN_REPRISE || l.repriseOuverte) return 'en_reprise'
  const { coloris: c, stabilites: s } = l
  const recu = !!l.reception
  // The coloris first: it is decided before the stenter, while the lot is at the dyer.
  if (enAttente(c)) return 'coloris_soumis'
  if (refusee(c)) return recu ? 'refuse_client' : 'reteinture'
  if (!recu) return c.reponse?.accepte ? (l.okRamerLe ? 'en_rame' : 'ok_ramer_a_envoyer') : 'attente_mesures'
  // A stabilités soumission already out waits on the client whatever else is missing.
  if (enAttente(s)) return 'soumis'
  if (refusee(s)) return 'refuse_client'
  if (c.requise && !c.envoyeeLe) return 'coloris_a_soumettre'
  if (!l.mesuresTeinturier) return 'attente_mesures'
  if (!l.tirelleMesuree) return 'attente_tirelle'
  if (s.requise && !s.envoyeeLe) return 'a_soumettre'
  if ((l.rcAEnvoyer?.length ?? 0) > 0) return 'rc_a_envoyer'
  return 'a_valider'
}

/** One thing standing between the lot and « Valider le lot ». */
export interface Prealable {
  texte: string
  /** The step it belongs to: the card leads with the one matching etapeLot(). */
  etape: EtapeLot | null
  /** Whose move it is. */
  main: Main
}

/** What still stands between the lot and « Valider le lot », in the order the
 *  work is done, with whose move each is. Empty = the responsable qualité may
 *  validate. The texts are shown as is on Suivi lots and returned by the 409. */
export function prealablesDetail(l: LotFait): Prealable[] {
  if (l.etat === ETAT_LOT.VALIDE || l.etat === ETAT_LOT.EXPEDIE) return [{ texte: 'Lot déjà validé', etape: 'valide', main: 'nous' }]
  const out: Prealable[] = []
  const recu = !!l.reception
  const { coloris: c, stabilites: s } = l
  if (l.etat === ETAT_LOT.EN_REPRISE || l.repriseOuverte) out.push({ texte: 'En reprise chez l’ennoblisseur', etape: 'en_reprise', main: 'teinturier' })
  if (enAttente(c)) out.push({ texte: 'Réponse client : coloris', etape: 'coloris_soumis', main: 'client' })
  else if (refusee(c)) {
    out.push(recu
      ? { texte: 'Coloris refusé : à reprendre', etape: 'refuse_client', main: 'nous' }
      : { texte: 'Coloris refusé : repart en teinture', etape: 'reteinture', main: 'teinturier' })
  } else if (c.requise && !c.envoyeeLe) out.push({ texte: 'Soumission coloris à envoyer', etape: 'coloris_a_soumettre', main: 'nous' })
  else if (!recu && c.reponse?.accepte && !l.okRamerLe) out.push({ texte: 'OK coloris à transmettre à l’ennoblisseur', etape: 'ok_ramer_a_envoyer', main: 'nous' })
  if (!recu) {
    out.push({ texte: 'Lot pas encore reçu', etape: c.reponse?.accepte ? 'en_rame' : 'attente_mesures', main: 'teinturier' })
    return out
  }
  if (!l.mesuresTeinturier) out.push({ texte: `Ennoblisseur : ${(l.manqueTeinturier?.length ? l.manqueTeinturier : ['laize', 'poids', 'stabilités']).join(', ')}`, etape: 'attente_mesures', main: 'teinturier' })
  if (!l.tirelleMesuree) out.push({ texte: `Malterre : ${(l.manqueMalterre?.length ? l.manqueMalterre : ['laize', 'poids', 'stabilités']).join(', ')}`, etape: 'attente_tirelle', main: 'nous' })
  if (enAttente(s)) out.push({ texte: 'Réponse client : stabilités', etape: 'soumis', main: 'client' })
  else if (refusee(s)) out.push({ texte: 'Stabilités refusées : à reprendre', etape: 'refuse_client', main: 'nous' })
  else if (s.requise && !s.envoyeeLe) out.push({ texte: 'Soumission stabilités à envoyer', etape: 'a_soumettre', main: 'nous' })
  for (const nom of l.rcAEnvoyer ?? []) out.push({ texte: `Rapport de contrôle à envoyer : ${nom}`, etape: 'rc_a_envoyer', main: 'nous' })
  return out
}

/** The texts of prealablesDetail(): the button's reason and the 409. */
export function prealablesValidation(l: LotFait): string[] {
  return prealablesDetail(l).map((p) => p.texte)
}

/** The one prealable the lot waits for before its flow goes on: the one of its
 *  step (etapeLot), else the first of ours, else the first. null = nothing left. */
export function prealableAttendu(etape: EtapeLot, prealables: Prealable[]): Prealable | null {
  return prealables.find((p) => p.etape === etape) ?? prealables.find((p) => p.main === 'nous') ?? prealables[0] ?? null
}

const MAIN: Record<EtapeLot, Main | null> = {
  coloris_soumis: 'client',
  reteinture: 'teinturier',
  ok_ramer_a_envoyer: 'nous',
  en_rame: 'teinturier',
  coloris_a_soumettre: 'nous',
  attente_mesures: 'teinturier',
  attente_tirelle: 'nous',
  a_soumettre: 'nous',
  soumis: 'client',
  refuse_client: 'nous',
  rc_a_envoyer: 'nous',
  a_valider: 'nous',
  en_reprise: 'teinturier',
  valide: null,
}

/** The control steps of a received lot: one window from the reception (RELANCE_J.controle). */
const CONTROLE_RECU: EtapeLot[] = ['attente_mesures', 'attente_tirelle', 'coloris_a_soumettre', 'a_soumettre', 'rc_a_envoyer', 'a_valider']

/** Since when the lot is at its step and how many working days the step gets
 *  before we chase (the same dates as etatLot's relance). The control steps share
 *  one window from the reception (« en contrôle » = 5 working days, 2026-11-03):
 *  2 days in is fine, 5 is a problem (Vincent 2026-11-05). A soumission's window
 *  is the client's 5 days since we last asked (the send, then each relance); the
 *  dyer's controls, once chased, the 2 days since that relance.
 *  null = no date known (en reprise, reteinture: the dyer gives it back in the point). */
export function depuisEtape(l: LotFait, etape: EtapeLot = etapeLot(l)): { depuis: string; delai: number } | null {
  const r = debutControle(l)
  // The dyer chased once its window was over (its controls, or the tirelle it did
  // not send): its days since we last asked.
  const motif = r ? motifRelanceControle(etape) : null
  const relanceControle = motif ? relancesDuMotif(l, motif).at(-1) : undefined
  if (motif && relanceControle && relanceControleDue(l, motif)! > plusJoursOuvres(r!, RELANCE_J.controle)) return { depuis: relanceControle, delai: joursApresRelance(motif) }
  if (CONTROLE_RECU.includes(etape) && r) return { depuis: r, delai: RELANCE_J.controle }
  // The client's window starts again at each relance: the days since we last asked.
  if (etape === 'coloris_soumis' && l.coloris.envoyeeLe) return fenetreClient(l.coloris)
  if (etape === 'soumis' && l.stabilites.envoyeeLe) return fenetreClient(l.stabilites)
  if (etape === 'ok_ramer_a_envoyer' && l.coloris.reponse) return { depuis: l.coloris.reponse.le.slice(0, 10), delai: RELANCE_J.nous }
  if (etape === 'en_rame') {
    // Due with its line: the dyer's days from the bon de commande to the line's délai, as its order counts them.
    const depuis = l.tempsLigne ? l.tempsLigne.depuis ?? l.okRamerLe : null
    if (l.tempsLigne && depuis) return { depuis, delai: Math.max(1, joursOuvresDepuis(depuis, l.tempsLigne.echeance)) }
    if (l.okRamerLe) return { depuis: l.okRamerLe, delai: RELANCE_J.en_rame }
  }
  if (etape === 'refuse_client' && r) return { depuis: r, delai: RELANCE_J.nous }
  return null
}

/** The client's window on a soumission: from the latest mail to the chosen relance day. */
function fenetreClient(s: SoumissionFait): { depuis: string; delai: number } {
  const depuis = dernierContactClient(s)!
  return { depuis, delai: Math.max(1, joursOuvresDepuis(depuis, relanceClientDue(s)!)) }
}

/** Working days from `depuis` to `today` ('YYYY-MM-DD'), the start day excluded. */
export function joursOuvresDepuis(depuis: string, today: string): number {
  return Math.max(0, joursOuvresEntre(depuis.replace(/-/g, ''), today.replace(/-/g, '')))
}

export function etatLot(l: LotFait): EtatLot {
  const etape = etapeLot(l)
  const r = debutControle(l)
  let relance: string | null = null
  if ((etape === 'attente_mesures' || etape === 'attente_tirelle') && r) relance = relanceControleDue(l, motifRelanceControle(etape)!)
  else if (CONTROLE_RECU.includes(etape) && r) relance = plusJoursOuvres(r, RELANCE_J.controle)
  else if (etape === 'coloris_soumis') relance = relanceClientDue(l.coloris)
  else if (etape === 'soumis') relance = relanceClientDue(l.stabilites)
  else if (etape === 'ok_ramer_a_envoyer' && l.coloris.reponse) relance = plusJoursOuvres(l.coloris.reponse.le.slice(0, 10), RELANCE_J.nous)
  else if (etape === 'en_rame') relance = l.tempsLigne?.echeance ?? (l.okRamerLe ? plusJoursOuvres(l.okRamerLe, RELANCE_J.en_rame) : null)
  else if (etape === 'refuse_client' && r) relance = plusJoursOuvres(r, RELANCE_J.nous)
  // en_reprise / reteinture: the dyer gives the date back in the point, nothing to compute.
  return { lot: l.lot, idsuivilot: l.idsuivilot, etape, main: MAIN[etape], relance, reprises: l.reprises ?? 0, fenetre: depuisEtape(l, etape) }
}

// ── The order ─────────────────────────────────────────────

/** Order steps on Sous-traitants › Ennoblissement. One step for every lot still open,
 *  « En contrôle »: the lot's detail (contrôle ennoblisseur / Malterre, soumissions…)
 *  lives on Qualité › Suivi lots. Once every lot is validated, the order goes back
 *  « En traitement » while écru is still at the dyer (Vincent 2026-11-02; « En
 *  réception » removed). A lot in reprise is back at the dyer too: it no longer
 *  holds the order « En contrôle », the order is « En traitement » again on its
 *  line's délai — no « En reprise » order step (Vincent 2026-11-16, LIVA #1377). */
export type EtapeCommande = 'non_envoye' | 'attente_delai' | 'en_teinture' | 'en_controle' | 'a_cloturer' | 'terminee'

/** The step as every screen prints it (Sous-traitants › Ennoblissement, a client line's Ennoblissement tab). */
export const LIBELLE_ETAPE_COMMANDE: Record<EtapeCommande, string> = {
  non_envoye: 'À envoyer',
  attente_delai: 'Attente délai',
  en_teinture: 'En traitement',
  en_controle: 'En contrôle',
  a_cloturer: 'À clôturer',
  terminee: 'Terminée',
}

export interface CommandeFait {
  est_soldee: boolean
  /** Max line status rank: 0 Non_Envoye, 1 Attente_Delai, 2 anything later. */
  rangStatut: 0 | 1 | 2
  /** The délai question: asked, relances, reports (lib/delai-sst.ts). */
  delaiFaits?: FaitsDelai
  /** Earliest délai of a line not delivered yet, 'YYYY-MM-DD'. */
  delai: string | null
  /** Every distinct délai of a line not delivered yet, sorted ('YYYY-MM-DD'). */
  delaisLignes?: string[]
  /** The lines not delivered yet that carry a délai (whose lots wait on whom). */
  lignesOuvertes?: { id: number; delai: string; reporteClient?: number }[]
  lots: LotFait[]
  /** Écru pieces still at the dyer (handed over, not back dyed): the « solde ». */
  ecruChezTeinturier: number
  /** Urgencies asked of the dyer on its open lines (lib/urgence-sst.ts). */
  urgences?: UrgencesCommande
  /** The days we chased a passed délai of the order (lib/relance-retard-sst.ts), sorted. 'YYYY-MM-DD'. */
  relancesRetard?: string[]
}

/** What a dyer's order holds of « passer en urgence » (lib/urgence-sst.ts, Vincent 2026-11-16: the
 *  knitter's feature, extended to the dyer the same day). */
export interface UrgencesCommande {
  /** the urgencies of its open lines, awaited or answered */
  lignes: Pick<UrgenceLigne, 'etat' | 'reponseAttendue'>[]
  /** every open line still without a délai was pressed and awaits its answer: « Attente délai » and
   *  the urgency are then ONE question, on the urgency's clock */
  couvreAttente: boolean
}

/** A lot back at the dyer for a reprise (LIVA #1377). */
export interface RepriseEnCours {
  lot: string
  /** Its dye line; 0 = unknown. */
  idligne: number
  /** Why it went back (the motif typed at « Reprendre »): the report of the
   *  line's délai starts from it. */
  motif: string | null
}

export interface EtatCommande {
  etape: EtapeCommande
  main: Main | null
  relance: string | null
  /** Lots received and still open (not validated / shipped), with their step. */
  lots: EtatLot[]
  /** Pieces still at the dyer while lots came back. */
  solde: boolean
  /** attente_delai only: the délai question (lib/delai-sst.ts). */
  delai?: EtatDelai
  /** While the dyer works on the order (en traitement, or a solde still at
   *  the dyer): from the bon de commande to the earliest open line's délai —
   *  the Journal's « Prochaines étapes » card (Vincent 2026-11-11). */
  traitement?: EtatTraitement
  /** Lots back at the dyer for a reprise. */
  enReprise?: RepriseEnCours[]
  /** Urgencies asked of the dyer on its open lines (lib/urgence-sst.ts). */
  urgences?: UrgencesCommande
  /** The dyer holds the order past its délai (`relance`): the days we chased it for a new one
   *  (lib/relance-retard-sst.ts). The order is calm until the working day after the latest. */
  relancesRetard?: string[]
}

/** The client answers a coloris soumission while the dyed matter waits at the
 *  dyer (Vincent 2026-11-11). The dyer cannot finish the lot meanwhile: since
 *  2026-12-09 (order 9186) it gets back EVERY working day of it, from the send to
 *  the day it is told — the « coloris validé » mail, or the client's refusal. */
export interface AttenteClient {
  lot: string
  /** The soumission sent, 'YYYY-MM-DD'. */
  du: string
  /** The client's answer, 'YYYY-MM-DD'. null = still waited. */
  reponduLe: string | null
  /** The end of the dyer's wait, 'YYYY-MM-DD': the « coloris validé » mail (accepted), or the answer (refused).
   *  null = still waited — the client's answer, or our mail once it came. */
  au: string | null
  /** The day it is ours to chase the client (`relanceClientDue`); null once it answered. */
  relanceDue: string | null
}

export interface EtatTraitement {
  /** The bon de commande sent (else the day the délai came back), 'YYYY-MM-DD'. */
  depuis: string | null
  /** The earliest open line's délai, 'YYYY-MM-DD'. */
  delai: string
  /** The later délais of other open lines, sorted. */
  autres: string[]
  /** The coloris answers asked to the client on that line's lots, before their reception. */
  attentes: AttenteClient[]
  /** Working days the dyer waited on the answers given (`AttenteClient`, the send
   *  to `au`): its délai is pushed by them. A still-waited answer adds its days
   *  (calendrierTraitement). */
  retardClient: number
  /** Working days already given back to the dyer by reports due to the client
   *  (the délai was moved, lib/report-delai-sst.ts): not pushed a second time. */
  reporteClient: number
}

/** Working days the dyer waited on an answer: the send excluded, `fin` (the end of the wait, or today) included. */
export function joursAttenteClient(a: Pick<AttenteClient, 'du'>, fin: string): number {
  return joursOuvresDepuis(a.du, fin)
}

const retardClientDe = (attentes: readonly AttenteClient[]) => attentes.reduce((n, a) => n + (a.au ? joursAttenteClient(a, a.au) : 0), 0)

/** The coloris answers asked to the client on these lots before their reception: the client's time inside the
 *  dyer's. A coloris asked on rolls already received is the control's time, not the dyer's. The wait ends when
 *  the dyer is told: the « coloris validé » mail (a lot received without it, before that mail existed: its
 *  reception), or the client's refusal. */
function attentesDe(lots: readonly LotFait[]): AttenteClient[] {
  return lots
    .filter((l) => !!l.coloris.envoyeeLe && (!l.reception || l.coloris.envoyeeLe < l.reception))
    .map((l) => {
      const r = l.coloris.reponse
      const reponduLe = r ? r.le.slice(0, 10) : null
      const au = !r ? null : r.accepte ? l.okRamerLe ?? l.reception ?? null : reponduLe
      return { lot: l.lot, du: l.coloris.envoyeeLe!, reponduLe, au, relanceDue: r ? null : relanceClientDue(l.coloris) }
    })
    .sort((a, b) => a.du.localeCompare(b.du))
}

/** The dyer's time on each line not delivered yet that carries a délai: from the bon de commande to that délai
 *  pushed by the client's wait on the line's coloris answers (`calendrierTraitement().sortie`, the day the
 *  order's card expects the dyer). What a lot « en rame » on that line is due by. Pure. */
export function tempsDesLignes(c: CommandeFait, today: string): Map<number, { depuis: string | null; echeance: string; relancesRetard?: string[] }> {
  const out = new Map<number, { depuis: string | null; echeance: string; relancesRetard?: string[] }>()
  const depuis = c.delaiFaits?.demandeLe ?? c.delaiFaits?.reponduLe ?? null
  for (const ligne of c.lignesOuvertes ?? []) {
    const attentes = attentesDe(c.lots.filter((l) => l.idligne === ligne.id))
    const t: EtatTraitement = {
      depuis, delai: ligne.delai, autres: [], attentes,
      retardClient: retardClientDe(attentes),
      reporteClient: ligne.reporteClient ?? 0,
    }
    out.set(ligne.id, { depuis, echeance: calendrierTraitement(t, today).sortie, ...(c.relancesRetard?.length ? { relancesRetard: c.relancesRetard } : {}) })
  }
  return out
}

/** The working days the dyer waited on the client for the coloris of one line's lots, up to `fin` (the line's
 *  first lot received, or today): what « Qualité de service » adds to the first délai promised before judging it
 *  (lib/qualite-service-sst.ts, Vincent 2026-12-09). Pure. */
export function joursAttenteLigne(c: Pick<CommandeFait, 'lots'>, idligne: number, fin: string): number {
  return attentesDe(c.lots.filter((l) => l.idligne === idligne)).reduce((n, a) => {
    const f = a.au && a.au < fin ? a.au : fin
    return n + (f > a.du ? joursAttenteClient(a, f) : 0)
  }, 0)
}

/** The facts of an order with, on each lot, the time of its line (`LotFait.tempsLigne`). Pure. */
export function avecTempsDesLignes(c: CommandeFait, today: string): CommandeFait {
  const temps = tempsDesLignes(c, today)
  return { ...c, lots: c.lots.map((l) => (l.idligne && temps.has(l.idligne) ? { ...l, tempsLigne: temps.get(l.idligne)! } : l)) }
}

function traitementDe(c: CommandeFait): EtatTraitement | undefined {
  if (!c.delai) return undefined
  // The délai is each line's: only the lots of the line(s) the card follows.
  const lignes = c.lignesOuvertes ? new Set(c.lignesOuvertes.filter((l) => l.delai === c.delai).map((l) => l.id)) : null
  const attentes = attentesDe(c.lots.filter((l) => !lignes || !l.idligne || lignes.has(l.idligne)))
  return {
    depuis: c.delaiFaits?.demandeLe ?? c.delaiFaits?.reponduLe ?? null,
    delai: c.delai,
    autres: (c.delaisLignes ?? []).filter((d) => d > c.delai!),
    attentes,
    retardClient: retardClientDe(attentes),
    reporteClient: Math.max(0, ...(c.lignesOuvertes ?? []).filter((l) => l.delai === c.delai).map((l) => l.reporteClient ?? 0)),
  }
}

/** Who holds the hand on one working day of the dyer's time. */
export type JourTraitement = 'sst' | 'client' | 'client_prevu' | 'avenir'

export interface CalendrierTraitement {
  /** One entry per working day from the bon (excluded) to the sortie (included);
   *  empty without a start date. `client_prevu` = the client's days until the
   *  relance day, `avenir` = the dyer's days to come. */
  jours: JourTraitement[]
  /** The wait not over: since when, working days so far, and the day it is expected to end (the relance day; today
   *  once the client answered and our « coloris validé » mail is still to send, `reponduLe`). The dyer has no
   *  clock meanwhile. */
  attente: { lot: string; depuis: string; jours: number; fin: string; reponduLe: string | null } | null
  /** The days the dyer waited on the client to date, the wait not over included. */
  retardClient: number
  /** …the part of it no report has put on the délai yet. */
  resteClient: number
  /** The délai pushed by the dyer's days of wait not yet reported — while a wait is not over, as if it ended on its
   *  expected day: when the dyer is expected. */
  sortie: string
}

const MAX_JOURS_CALENDRIER = 60

/** The card's gauge: each working day of the dyer's time coloured by who held
 *  the hand. Read from facts only (soumissions sent, answers recorded). Pure. */
export function calendrierTraitement(t: EtatTraitement, today: string): CalendrierTraitement {
  const enAttente = t.attentes.find((a) => !a.au) ?? null
  // The client's days still to come: up to the relance day, while its answer is waited.
  const finAttente = enAttente && !enAttente.reponduLe ? enAttente.relanceDue ?? today : null
  const finProjetee = finAttente && finAttente > today ? finAttente : today
  const retardClient = t.retardClient + (enAttente ? joursAttenteClient(enAttente, today) : 0)
  const resteClient = Math.max(0, retardClient - t.reporteClient)
  const projete = Math.max(0, t.retardClient + (enAttente ? joursAttenteClient(enAttente, finProjetee) : 0) - t.reporteClient)
  const sortie = projete > 0 ? plusJoursOuvres(t.delai, projete) : t.delai
  const jours: JourTraitement[] = []
  if (t.depuis && t.depuis < sortie) {
    for (let d = plusJoursOuvres(t.depuis, 1); d <= sortie && jours.length < MAX_JOURS_CALENDRIER; d = plusJoursOuvres(d, 1)) {
      if (d <= today) jours.push(t.attentes.some((a) => a.du < d && d <= (a.au ?? today)) ? 'client' : 'sst')
      else jours.push(finAttente && d <= finAttente ? 'client_prevu' : 'avenir')
    }
  }
  return {
    jours,
    attente: enAttente
      ? { lot: enAttente.lot, depuis: enAttente.du, jours: joursOuvresDepuis(enAttente.du, today), fin: finAttente ?? today, reponduLe: enAttente.reponduLe }
      : null,
    retardClient,
    resteClient,
    sortie,
  }
}

/** Whose move and when to chase while the dyer holds the order (en traitement,
 *  or a solde): the client while a coloris answer is waited (until the relance
 *  day, then ours to chase IT — never the dyer for a délai the client is eating —
 *  `relanceClientDue`), ours once it answered and the « coloris validé » mail is
 *  still to send, else the dyer on its délai pushed by the days it waited. */
function chasseTraitement(c: CommandeFait, t: EtatTraitement | undefined): { main: Main; relance: string | null; relancesRetard?: string[] } {
  const enAttente = t?.attentes.find((a) => !a.au)
  if (enAttente?.reponduLe) return { main: 'nous', relance: plusJoursOuvres(enAttente.reponduLe, RELANCE_J.nous) }
  if (enAttente) return { main: 'client', relance: enAttente.relanceDue }
  const reste = t ? Math.max(0, t.retardClient - t.reporteClient) : 0
  return {
    main: 'teinturier', relance: t && reste > 0 ? plusJoursOuvres(t.delai, reste) : c.delai,
    ...(c.relancesRetard?.length ? { relancesRetard: c.relancesRetard } : {}),
  }
}

export interface EtatDelai {
  /** The day the délai was asked (first bon de commande sent), 'YYYY-MM-DD'. */
  demandeLe: string | null
  /** From when the délai is due, 'YYYY-MM-DD'. */
  echeance: string | null
  /** Latest relance: day and channel. */
  derniereRelance: { jour: string; canal: string } | null
  historique: EvenementDelai[]
}

export function etatCommande(c: CommandeFait): EtatCommande {
  const e = etatSansUrgence(c)
  // Nothing is pressed any more once the order is closed.
  return c.urgences && e.etape !== 'terminee' ? { ...e, urgences: c.urgences } : e
}

function etatSansUrgence(c: CommandeFait): EtatCommande {
  const tous = c.lots.map(etatLot)
  const ouverts = tous.filter((l) => l.etape !== 'valide')
  // « En contrôle » starts with a reception (Vincent 2026-11-03: the BL in, the
  // rolls received = delivered). A lot open before it (coloris soumis, validé,
  // en rame, reteinture) is still the dyer's work: the order stays « en
  // traitement » on its délai, the lot is followed on Suivi lots.
  // A lot in reprise is back at the dyer (LIVA #1377): not « received and open ».
  const recus = c.lots.map((l, i) => ({ l, e: tous[i] })).filter(({ l, e }) => e.etape !== 'valide' && e.etape !== 'en_reprise' && !!l.reception)
  // A solde = écru still at the dyer once something came back.
  const solde = c.lots.some((l) => !!l.reception) && c.ecruChezTeinturier > 0
  if (c.est_soldee) return { etape: 'terminee', main: null, relance: null, lots: ouverts, solde: false }
  const delaiLigne = new Map((c.lignesOuvertes ?? []).map((l) => [l.id, l.delai]))
  const enReprise: RepriseEnCours[] = c.lots.filter((_, i) => tous[i].etape === 'en_reprise')
    .map((l) => ({ lot: l.lot, idligne: l.idligne ?? 0, motif: l.repriseMotif ?? null }))
  // The dyer's time while it holds matter of the order. Reprises alone (no
  // solde): the délai followed is the one of the reworked lots' lines — the
  // older délai of a delivered line says nothing of them. That délai is usually
  // past the day the lot goes back: a reprise is a delay, the order is red at
  // once until the line's délai is pushed (a report), like any late délai.
  const chezTeinturier = () => {
    const delaisReprise = enReprise.map((r) => delaiLigne.get(r.idligne)).filter((d): d is string => !!d).sort()
    const vue = !solde && delaisReprise.length > 0 ? { ...c, delai: delaisReprise[0] } : c
    const t = traitementDe(vue)
    return { ...chasseTraitement(vue, t), traitement: t, ...(enReprise.length > 0 ? { enReprise } : {}) }
  }
  if (c.lots.length === 0) {
    if (c.rangStatut === 0) return { etape: 'non_envoye', main: 'nous', relance: null, lots: [], solde: false }
    if (c.rangStatut === 1) {
      // Red = due and nobody chased since (LIVA #1314): a relance pushes it back.
      const f = c.delaiFaits ?? { demandeLe: null, dateNotif: null, relances: [], reports: [], reponduLe: null }
      const r = derniereRelance(f)
      return {
        etape: 'attente_delai', main: 'teinturier', relance: relanceDue(f), lots: [], solde: false,
        delai: { demandeLe: f.demandeLe, echeance: echeanceDelai(f), derniereRelance: r ? { jour: r.jour, canal: r.canal } : null, historique: historiqueDelai(f) },
      }
    }
    const t = traitementDe(c)
    return { etape: 'en_teinture', ...chasseTraitement(c, t), lots: [], solde: false, traitement: t }
  }
  // A received lot still open = « en contrôle ». The order carries no chase of its own
  // then (Vincent 2026-11-03): each lot has its 5-working-day control window and
  // turns red on Qualité › Suivi lots (urgenceLot), the one place the work is
  // done (the dyer types its measures in the espace partenaire, and is chased from the lot). Only écru still at
  // the dyer (a solde) keeps the order on the dyer's délai. Every lot validated:
  // back « en traitement » while écru is still at the dyer, else ours to close
  // (Vincent 2026-11-02). A lot in reprise beside a lot in control keeps the
  // dyer's délai the same way: its rolls are at the dyer.
  if (recus.length > 0) {
    if (!solde && enReprise.length === 0) return { etape: 'en_controle', main: null, relance: null, lots: ouverts, solde }
    return { etape: 'en_controle', ...chezTeinturier(), lots: ouverts, solde }
  }
  // Nothing in control and matter at the dyer — a solde, a lot before its
  // reception, a lot in reprise: « en traitement » on the délai.
  if (solde || ouverts.length > 0) return { etape: 'en_teinture', ...chezTeinturier(), lots: ouverts, solde }
  // Every lot validated, nothing left at the dyer: ours to close (8565).
  return { etape: 'a_cloturer', main: 'nous', relance: null, lots: ouverts, solde }
}

/** Red when the chase date is today or past; never amber (Vincent 2026-12-01: red only — an amber
 *  « relance demain » only announced the red to come).
 *  An urgency asked of the dyer (lib/urgence-sst.ts) reads like the knitter's: its answer overdue is
 *  red whatever the rest says (« relancer l'ennoblisseur »); and while it is awaited on every line
 *  still without a délai, « Attente délai » has nothing to chase — the dyer was asked again through
 *  the urgency, waiting is never red. */
export function urgenceCommande(e: EtatCommande, today: string): 'late' | null {
  if (e.etape === 'terminee') return null
  const demandee = urgenceDemandeeDe(e, today)
  if (demandee === 'a_relancer') return 'late'
  if (e.etape === 'attente_delai' && demandee === 'attente' && e.urgences?.couvreAttente) return null
  if (!e.relance) return null
  // The dyer holding the order: its relance day is its délai, whole — red from the working day
  // after it (lib/relance-retard-sst.ts delaiEchu). A passed délai chased by mail is calm until
  // the next working day.
  const du = e.main === 'teinturier' && e.etape !== 'attente_delai' ? delaiEchu(e.relance, today) : e.relance <= today
  if (du) return retardChasse(e, today) ? null : 'late'
  return null
}

/** True while the dyer holds the order past its délai and we chased it today (or on the last
 *  working day's evening): nothing to do before the next working day. */
export function retardChasse(e: EtatCommande, today: string): boolean {
  return e.main === 'teinturier' && e.etape !== 'attente_delai' && !!e.relance && retardCalme(e.relancesRetard, e.relance, today)
}

/** True when the dyer holds the order past its délai: « Relancer le délai dépassé » is offered
 *  (every working day until a new délai is given). */
export function delaiDepasse(e: EtatCommande, today: string): boolean {
  return e.main === 'teinturier' && (e.etape === 'en_teinture' || e.etape === 'en_controle') && !!e.relance && delaiEchu(e.relance, today)
}

/** The order's urgency asked of the dyer: 'attente' while an answer is awaited, 'a_relancer' once
 *  one is overdue, null without any awaited. */
export function urgenceDemandeeDe(e: EtatCommande, today: string): 'attente' | 'a_relancer' | null {
  return e.urgences && e.etape !== 'terminee' ? urgenceDemandee(e.urgences.lignes, today) : null
}

/** A lot's card colour on Qualité › Suivi lots (mps_designer §41). */
export interface UrgenceLot {
  niveau: 'rouge'
  /** Printed under the card, in the colour: who to chase, since when. */
  raison: string
}

/** The lot's own chase date read like the order's (urgenceCommande): red from the
 *  relance day, never amber (Vincent 2026-12-02: red only — the amber « relance
 *  demain » only announced the red to come) — so a lot is red on Suivi lots
 *  exactly when it turns its order red on Sous-traitants › Ennoblissement. A
 *  validated lot still owing a rapport de contrôle is our move, like the step
 *  rc_a_envoyer. */
export function urgenceLot(l: LotFait, today: string): UrgenceLot | null {
  const e = etatLot(l)
  let { relance, main } = e
  if (e.etape === 'valide') {
    if ((l.rcAEnvoyer?.length ?? 0) === 0 || !l.reception) return null
    relance = plusJoursOuvres(debutControle(l)!, RELANCE_J.controle)
    main = 'nous'
  }
  if (!relance) return null
  // « En rame », due with its line: the line's délai, the dyer's whole day — red from the working
  // day after it, like its order (lib/relance-retard-sst.ts delaiEchu); its order's passed délai
  // chased by mail calms it too, until the next working day.
  if (e.etape === 'en_rame' && l.tempsLigne?.echeance) {
    if (!delaiEchu(relance, today) || retardCalme(l.tempsLigne.relancesRetard, relance, today)) return null
    return { niveau: 'rouge', raison: `Délai du ${relance.slice(8, 10)}/${relance.slice(5, 7)} dépassé` }
  }
  if (e.etape === 'en_rame' && relance <= today && retardCalme(l.tempsLigne?.relancesRetard, relance, today)) return null
  if (relance > today) return null
  const quoi = main === 'teinturier' ? 'Relancer l’ennoblisseur' : main === 'client' ? 'Relancer le client' : 'À traiter'
  return { niveau: 'rouge', raison: relance < today ? `${quoi} depuis le ${relance.slice(8, 10)}/${relance.slice(5, 7)}` : `${quoi} aujourd’hui` }
}

/** « MA109331 », « 109331/s », « MA109102R » (an old reprise suffix): the digits
 *  name the lot. A reprise is data now (lib/reprises.ts): a soumission sent
 *  before the lot came back from reprise no longer counts, by date. */
export function cleLot(s: string): string {
  const m = /(\d{5,})/.exec(s)
  return m ? m[1] : s.trim().toUpperCase()
}

// ── Reading the facts (native PostgreSQL) ────────────────

const TYPE_DOC_SOUMISSION = 15

function rang(sstatut: string | null): 0 | 1 | 2 {
  const s = (sstatut ?? '').trim()
  if (s === 'Non_Envoye') return 0
  if (s === 'Attente_Delai') return 1
  return 2
}

/** One soumission sent, as the reader assembles it. `ts` 'YYYY-MM-DD HH:MM:SS.mmm'. `relancePrevue`: the relance
 *  day chosen at the send (0114); absent before. */
export interface EnvoiSoumission { nature: NatureSoumission; jour: string; ts: string; relancePrevue?: string | null }
/** One relance of the client for an answer still waited (relance_soumission). */
export interface RelanceSoumission { nature: NatureSoumission; jour: string; ts: string; relancePrevue?: string | null }
/** One answer of the client, its nature resolved. */
export interface ReponseSoumission { nature: NatureSoumission; accepte: boolean; commentaire: string; ts: string; par: string }

const plusRecent = <T extends { ts: string }>(xs: T[]): T | null =>
  xs.reduce<T | null>((m, x) => (!m || x.ts > m.ts ? x : m), null)

/** The lot's soumission of one nature, from its sends and the client's
 *  answers: the latest send still valid (not before `invalideAvant`, the day
 *  the lot came back reworked), the latest answer given after it, our
 *  relances of the client since that send (an older one chased an older
 *  question), and the next relance day: the one chosen with the latest of those
 *  mails, else that mail + `joursReponse` working days (RELANCE_J.soumis). Pure. */
export function faitSoumission(
  nature: NatureSoumission,
  requise: boolean,
  envois: EnvoiSoumission[],
  reponses: ReponseSoumission[],
  invalideAvant: string | null,
  relances: RelanceSoumission[] = [],
  joursReponse: number = RELANCE_J.soumis,
): SoumissionFait {
  const dernier = plusRecent(envois.filter((e) => e.nature === nature && (!invalideAvant || e.jour >= invalideAvant)))
  if (!dernier) return { requise, envoyeeLe: null, reponse: null }
  const rep = plusRecent(reponses.filter((r) => r.nature === nature && r.ts >= dernier.ts))
  const siennes = relances.filter((r) => r.nature === nature && r.ts >= dernier.ts)
  const jours = siennes.map((r) => r.jour).sort()
  // The latest mail that counts as a contact (dernierContactClient: a relance the day of the send is not one).
  const derniereRelance = plusRecent(siennes.filter((r) => r.jour > dernier.jour))
  const contact = derniereRelance ?? dernier
  const relancePrevue = contact.relancePrevue && contact.relancePrevue > contact.jour ? contact.relancePrevue : plusJoursOuvres(contact.jour, joursReponse)
  return {
    requise,
    envoyeeLe: dernier.jour,
    reponse: rep ? { accepte: rep.accepte, commentaire: rep.commentaire, le: rep.ts, par: rep.par } : null,
    ...(jours.length > 0 ? { relances: jours } : {}),
    relancePrevue,
  }
}

/** The facts of each dye order, in a few flat reads. */
export async function lireCommandesEnnoblissement(ids: number[]): Promise<Map<number, CommandeFait>> {
  const out = new Map<number, CommandeFait>()
  const cmdIds = [...new Set(ids.filter((x) => x > 0))]
  if (cmdIds.length === 0) return out
  const sql = mpsPg()

  const faitsDelaiP = lireFaitsDelai(cmdIds, sql)
  // Reports of a line's délai due to the client (late coloris answers, migration 0074).
  const reportsClientP = sql<{ idl: number; a: string; n: string }[]>`
    SELECT idligne_commande_sous_traitant AS idl, to_char(ancien_delai, 'YYYY-MM-DD') AS a, to_char(delai_donne, 'YYYY-MM-DD') AS n
      FROM delai_sst_evenement
     WHERE type = 'report_delai' AND imputable = 'client' AND idcommande_sous_traitant = ANY(${cmdIds})`
  const [entetes, lignes, envoisMail, envoisNature, reponses, oksRamer, relancesClient, relancesControle] = await Promise.all([
    sql<{ id: number; est_soldee: number; idcommande_client: number }[]>`
      SELECT idcommande_sous_traitant AS id, est_soldee,
             COALESCE(idcommande_client, 0) AS idcommande_client
      FROM commande_sous_traitant WHERE idcommande_sous_traitant = ANY(${cmdIds})`,
    sql<{ id: number; cmd: number; type: number; sstatut: string | null; delai: string | null; idref_fini: number }[]>`
      SELECT idligne_commande_sous_traitant AS id, idcommande_sous_traitant AS cmd, type, sstatut::text AS sstatut,
             to_char(date_livraison, 'YYYY-MM-DD') AS delai, COALESCE(idreference, 0) AS idref_fini
      FROM ligne_commande_sous_traitant WHERE idcommande_sous_traitant = ANY(${cmdIds})`,
    // The mail log: one row per recipient — one send per (order, lot, day).
    sql<{ cmd: number; notes: string | null; jour: string; ts: string }[]>`
      SELECT idreference AS cmd, notes::text AS notes, to_char(date, 'YYYY-MM-DD') AS jour,
             to_char(max(date), 'YYYY-MM-DD HH24:MI:SS.MS') AS ts FROM envoi_email
      WHERE idtype_doc = ${TYPE_DOC_SOUMISSION} AND idreference = ANY(${cmdIds}) AND COALESCE(invalide, 0) = 0
      GROUP BY idreference, notes, to_char(date, 'YYYY-MM-DD')`,
    // What each send was, since LIVA #1313 (lib/soumission-lot.ts).
    sql<{ cmd: number; lot: string; nature: NatureSoumission; jour: string; ts: string; prevue: string | null }[]>`
      SELECT idcommande_sous_traitant AS cmd, lot, nature,
             to_char(envoyee_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS jour,
             to_char(envoyee_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS.MS') AS ts,
             to_char(relance_prevue, 'YYYY-MM-DD') AS prevue
      FROM soumission_lot WHERE idcommande_sous_traitant = ANY(${cmdIds})`,
    // The client's answers, recorded on Suivi lots (LIVA #1304; nature since #1313).
    sql<{ cmd: number; lot: string | null; nature: NatureSoumission | null; reponse: number; commentaire: string | null; ts: string; par: string | null }[]>`
      SELECT idcommande_sous_traitant AS cmd, lot::text AS lot, nature, COALESCE(reponse, 0)::int AS reponse, commentaire,
             to_char(COALESCE(saisi_le AT TIME ZONE 'Europe/Paris', date::timestamp), 'YYYY-MM-DD HH24:MI:SS.MS') AS ts,
             saisi_par AS par
      FROM reponse_soumission WHERE idcommande_sous_traitant = ANY(${cmdIds})`,
    sql<{ cmd: number; lot: string; ts: string }[]>`
      SELECT idcommande_sous_traitant AS cmd, lot,
             to_char(envoye_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS.MS') AS ts
      FROM ok_a_ramer_envoi WHERE idcommande_sous_traitant = ANY(${cmdIds})`,
    // « Relancer le client »: our relances for an answer still waited (0087).
    sql<{ cmd: number; lot: string; nature: NatureSoumission; jour: string; ts: string; prevue: string | null }[]>`
      SELECT idcommande_sous_traitant AS cmd, lot, nature,
             to_char(relance_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS jour,
             to_char(relance_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS.MS') AS ts,
             to_char(relance_prevue, 'YYYY-MM-DD') AS prevue
      FROM relance_soumission WHERE idcommande_sous_traitant = ANY(${cmdIds})`,
    // « Relancer l'ennoblisseur »: our relances for its controls (0088).
    sql<{ idsuivilot: number; jour: string; motif: MotifRelanceControle }[]>`
      SELECT idsuivilot, to_char(relance_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS jour, motif
      FROM relance_controle WHERE idcommande_sous_traitant = ANY(${cmdIds})`,
  ])

  const faitsDelai = await faitsDelaiP
  const relancesRetard = await lireRelancesRetard(cmdIds, sql)
  const reporteClient = new Map<number, number>()
  for (const r of await reportsClientP) {
    if (r.a && r.n && r.n > r.a) reporteClient.set(Number(r.idl), (reporteClient.get(Number(r.idl)) ?? 0) + joursOuvresDepuis(r.a, r.n))
  }
  const lineIds = lignes.map((l) => Number(l.id))
  // Urgencies asked of the dyer, on its lines not delivered yet (lib/urgence-sst.ts). The day they are
  // read on does not matter here: urgenceCommande() decides « overdue » on the answer day.
  const ouverte = (l: { sstatut: string | null }) => !String(l.sstatut ?? '').startsWith('Termin')
  const urgencesParLigne = await urgencesLignes(lignes.filter(ouverte).map((l) => ({ id: Number(l.id), delai: l.delai })), '0000-00-00', sql)
  const [lots, ecru, clientsPieces] = lineIds.length === 0 ? [[], [], []] : await Promise.all([
    sql<{
      idsuivilot: number; ligne: number; lot: string | null; etat: number; reception: string | null; idref_fini: number
      laize_sst: number; poids_sst: number; stabh_sst: number | null; stabl_sst: number | null
      laize_tirelle: number; poids_tirelle: number; stabh_tirelle: number | null; stabl_tirelle: number | null
      vrillage_sst: number | null; vrillage_tirelle: number | null
      allongementh_tirelle: number | null; allongementl_tirelle: number | null
      laizeutile_sst: number; laizeutile_tirelle: number
      idref_fini_colori: number; coloris_tirelle: string | null
    }[]>`
      SELECT idsuivilot, idligne_commande_sous_traitant AS ligne, lot::text AS lot, COALESCE(idetatlot, 0)::int AS etat,
             to_char(date, 'YYYY-MM-DD') AS reception, COALESCE(idref_fini, 0) AS idref_fini,
             COALESCE(laize_sst, 0) AS laize_sst, COALESCE(poids_sst, 0) AS poids_sst,
             stabh_sst, stabl_sst,
             COALESCE(laize_tirelle, 0) AS laize_tirelle, COALESCE(poids_tirelle, 0) AS poids_tirelle,
             stabh_tirelle, stabl_tirelle,
             vrillage_sst, vrillage_tirelle, allongementh_tirelle, allongementl_tirelle,
             COALESCE(laizeutile_sst, 0)::float8 AS laizeutile_sst, COALESCE(laizeutile_tirelle, 0)::float8 AS laizeutile_tirelle,
             COALESCE(idref_fini_colori, 0) AS idref_fini_colori, coloris_tirelle
      FROM suivilot WHERE idligne_commande_sous_traitant = ANY(${lineIds})`,
    sql<{ ligne: number; idecru: number }[]>`
      SELECT idref_commande_affectation AS ligne, idstock_ecru AS idecru
      FROM stock_ecru WHERE idref_commande_affectation = ANY(${lineIds})`,
    // The client of a line: through the pieces (the order header is often 0, #1249).
    sql<{ ligne: number; idclient: number }[]>`
      SELECT DISTINCT se.idref_commande_affectation AS ligne, cc.idclient
      FROM stock_ecru se
      JOIN ligne_commande_client lcc ON lcc.idligne_commande_client = se.idligne_commande_client
      JOIN commande_client cc ON cc.idcommande_client = lcc.idcommande_client
      WHERE se.idref_commande_affectation = ANY(${lineIds}) AND se.idligne_commande_client > 0`,
  ])

  const enteteClient = await (async () => {
    const ccIds = [...new Set(entetes.map((e) => Number(e.idcommande_client)).filter((x) => x > 0))]
    if (ccIds.length === 0) return new Map<number, number>()
    const rows = await sql<{ id: number; idclient: number }[]>`
      SELECT idcommande_client AS id, idclient FROM commande_client WHERE idcommande_client = ANY(${ccIds})`
    return new Map(rows.map((r) => [Number(r.id), Number(r.idclient)]))
  })()

  // Soumissions asked per (client, ref fini): Clients › Gestion, a bit set.
  const clientsParLigne = new Map<number, Set<number>>()
  const ajouter = (ligne: number, client: number) => {
    if (!(client > 0)) return
    const set = clientsParLigne.get(ligne) ?? new Set<number>()
    set.add(client)
    clientsParLigne.set(ligne, set)
  }
  const cmdParId = new Map(entetes.map((e) => [Number(e.id), e]))
  for (const l of lignes) ajouter(Number(l.id), enteteClient.get(Number(cmdParId.get(Number(l.cmd))?.idcommande_client)) ?? 0)
  for (const r of clientsPieces) ajouter(Number(r.ligne), Number(r.idclient))
  const tousClients = [...new Set([...clientsParLigne.values()].flatMap((s) => [...s]))]
  const refs = [...new Set(lignes.map((l) => Number(l.idref_fini)).filter((x) => x > 0))]
  const demandes = new Map<string, NatureSoumission[]>()
  if (tousClients.length > 0 && refs.length > 0) {
    const rows = await sql<{ idclient: number; idref_fini: number; soumettre: number }[]>`
      SELECT idclient, idref_fini, COALESCE(soumettre, 0)::int AS soumettre FROM designation_client
      WHERE idclient = ANY(${tousClients}) AND idref_fini = ANY(${refs})
        AND COALESCE(soumettre, 0) > 0 AND COALESCE(archive, 0) = 0`
    for (const r of rows) {
      const k = `${r.idclient}:${r.idref_fini}`
      demandes.set(k, [...new Set([...(demandes.get(k) ?? []), ...naturesDemandees(r.soumettre)])])
    }
  }
  const naturesLigne = (ligne: number): NatureSoumission[] => {
    const l = lignes.find((x) => Number(x.id) === ligne)
    if (!l) return []
    return [...new Set([...(clientsParLigne.get(ligne) ?? [])].flatMap((c) => demandes.get(`${c}:${Number(l.idref_fini)}`) ?? []))]
  }

  // The controls each reference asks (lib/controles-lot.ts): the lot's own
  // ref first (suivilot.idref_fini), else its dye line's.
  const refsLots = [...new Set([...refs, ...lots.map((s) => Number(s.idref_fini))].filter((x) => x > 0))]
  const controlesParRef = new Map<number, ControlesRef>()
  const teinteParRef = new Map<number, number>()
  if (refsLots.length > 0) {
    const rows = await sql<({ id: number; avec_teinture: number } & Record<string, unknown>)[]>`
      SELECT idref_fini AS id, controle_ennoblisseur, controle_malterre,
        controle_ennoblisseur_laize, controle_ennoblisseur_poids, controle_ennoblisseur_stab, controle_ennoblisseur_vrillage,
        controle_malterre_laize, controle_malterre_poids, controle_malterre_stab, controle_malterre_vrillage,
        controle_malterre_allongement, controle_ennoblisseur_laize_utile, controle_malterre_laize_utile,
        COALESCE(avec_teinture, 0)::int AS avec_teinture
      FROM ref_fini WHERE idref_fini = ANY(${refsLots})`
    for (const r of rows) { controlesParRef.set(Number(r.id), controlesDeRef(r)); teinteParRef.set(Number(r.id), Number(r.avec_teinture)) }
  }
  // The coloris control (#1332): every lot of a dyed fini, against its bib.
  const colorisManquant = (s: (typeof lots)[number], ref: number) =>
    !s.coloris_tirelle && colorisAControler(teinteParRef.get(ref) ?? 0)
  /** The control facts of one suivilot row. */
  const controlesDuLot = (s: (typeof lots)[number]) => {
    const ref = Number(s.idref_fini) > 0 ? Number(s.idref_fini) : Number(ligneParId.get(Number(s.ligne))?.idref_fini)
    const controles = controlesParRef.get(ref) ?? CONTROLES_PAR_DEFAUT
    const manqueTeinturier = controles.ennoblisseur
      ? mesuresManquantes({ laize: s.laize_sst, laizeUtile: s.laizeutile_sst, poids: s.poids_sst, stabH: s.stabh_sst, stabL: s.stabl_sst, vrillage: s.vrillage_sst }, controles.mesures.ennoblisseur) : []
    const manqueMalterre = controles.malterre
      ? mesuresManquantes({ laize: s.laize_tirelle, laizeUtile: s.laizeutile_tirelle, poids: s.poids_tirelle, stabH: s.stabh_tirelle, stabL: s.stabl_tirelle, vrillage: s.vrillage_tirelle, allongementH: s.allongementh_tirelle, allongementL: s.allongementl_tirelle, colorisManquant: colorisManquant(s, ref) }, controles.mesures.malterre) : []
    return {
      mesuresTeinturier: manqueTeinturier.length === 0,
      tirelleMesuree: manqueMalterre.length === 0,
      manqueTeinturier,
      manqueMalterre,
      controles,
    }
  }

  // The « solde »: écru handed over and not back dyed (own fini or merged component).
  const [revenus, reprises] = await Promise.all([consumedEcruIds(ecru.map((r) => Number(r.idecru))), faitsReprises(lineIds)])
  const chezTeinturier = new Map<number, number>()
  for (const r of ecru) if (!revenus.has(Number(r.idecru))) chezTeinturier.set(Number(r.ligne), (chezTeinturier.get(Number(r.ligne)) ?? 0) + 1)

  // Each lot by `${cmd}:${digits}`: its line and its reception (the history is
  // classified against it).
  const ligneParId = new Map(lignes.map((l) => [Number(l.id), l]))
  const aDesChiffres = (s: string) => /\d{5,}/.test(s)
  const lotParCle = new Map<string, { ligne: number; reception: string | null }>()
  for (const s of lots) {
    const lot = String(s.lot ?? '').trim()
    const cmd = Number(ligneParId.get(Number(s.ligne))?.cmd)
    if (!lot || !cmd) continue
    const k = `${cmd}:${cleLot(lot)}`
    const prev = lotParCle.get(k)
    if (!prev || (s.reception && (!prev.reception || s.reception < prev.reception))) lotParCle.set(k, { ligne: Number(s.ligne), reception: s.reception })
  }

  // The sends: what soumission_lot says, else inferred from the date.
  const envoisParCle = new Map<string, EnvoiSoumission[]>()
  const pousser = (k: string, e: EnvoiSoumission) => envoisParCle.set(k, [...(envoisParCle.get(k) ?? []), e])
  const connusDuJour = new Set<string>()
  for (const e of envoisNature) {
    if (!aDesChiffres(e.lot)) continue
    const k = `${e.cmd}:${cleLot(e.lot)}`
    connusDuJour.add(`${k}:${e.jour}`)
    pousser(k, { nature: e.nature, jour: e.jour, ts: e.ts, relancePrevue: e.prevue })
  }
  for (const e of envoisMail) {
    const notes = e.notes ?? ''
    if (!aDesChiffres(notes)) continue // an étude coloris send shares type 15 (no lot in notes)
    const k = `${e.cmd}:${cleLot(notes)}`
    if (connusDuJour.has(`${k}:${e.jour}`)) continue
    const lot = lotParCle.get(k)
    pousser(k, { nature: natureInferee(e.jour, lot?.reception ?? null, lot ? naturesLigne(lot.ligne) : []), jour: e.jour, ts: e.ts })
  }
  // The answers; one typed before #1313 answered the send it followed.
  const reponsesParCle = new Map<string, ReponseSoumission[]>()
  for (const r of reponses) {
    const k = `${r.cmd}:${cleLot(r.lot ?? '')}`
    const nature = r.nature ?? plusRecent((envoisParCle.get(k) ?? []).filter((e) => e.ts <= r.ts))?.nature ?? 'stabilites'
    reponsesParCle.set(k, [...(reponsesParCle.get(k) ?? []), {
      nature, accepte: Number(r.reponse) === 1, commentaire: (r.commentaire ?? '').trim(), ts: r.ts, par: (r.par ?? '').trim(),
    }])
  }
  const okParCle = new Map<string, string>()
  for (const o of oksRamer) {
    const k = `${o.cmd}:${cleLot(o.lot)}`
    if ((okParCle.get(k) ?? '') < o.ts) okParCle.set(k, o.ts)
  }
  const relancesParCle = new Map<string, RelanceSoumission[]>()
  for (const r of relancesClient) {
    const k = `${r.cmd}:${cleLot(r.lot)}`
    relancesParCle.set(k, [...(relancesParCle.get(k) ?? []), { nature: r.nature, jour: r.jour, ts: r.ts, relancePrevue: r.prevue }])
  }
  const relancesControleParLot = new Map<string, string[]>()
  for (const r of relancesControle) {
    const k = `${Number(r.idsuivilot)}:${r.motif}`
    relancesControleParLot.set(k, [...(relancesControleParLot.get(k) ?? []), r.jour])
  }
  /** Our relances of the dyer (its controls, or the tirelle) since the lot came
   *  (back) to us: an older one chased the controls of before its reprise. */
  const relancesControleDuLot = (idsuivilot: number, motif: MotifRelanceControle, reception: string | null, dernierRetour: string | null | undefined): string[] => {
    const depuis = [reception, dernierRetour].filter((d): d is string => !!d).sort().at(-1)
    return (relancesControleParLot.get(`${idsuivilot}:${motif}`) ?? []).filter((j) => !depuis || j >= depuis).sort()
  }
  const rcParLot = await clientsDesLots(lots.map((s) => ({ ligne: Number(s.ligne), lot: String(s.lot ?? '') })))

  /** The soumission facts of one lot. */
  const soumissionsDuLot = (k: string, natures: NatureSoumission[], rep: { dernierRetour: string | null; dernierRetourTeinture: string | null } | undefined) => {
    const envois = envoisParCle.get(k) ?? []
    const reps = reponsesParCle.get(k) ?? []
    const rels = relancesParCle.get(k) ?? []
    const coloris = faitSoumission('coloris', natures.includes('coloris'), envois, reps, rep?.dernierRetourTeinture ?? null, rels)
    const stabilites = faitSoumission('stabilites', natures.includes('stabilites'), envois, reps, rep?.dernierRetour ?? null, rels)
    const ok = okParCle.get(k)
    const okRamerLe = coloris.reponse?.accepte && ok && ok >= coloris.reponse.le ? ok.slice(0, 10) : null
    return { coloris, stabilites, okRamerLe }
  }

  for (const e of entetes) {
    const id = Number(e.id)
    const sesLignes = lignes.filter((l) => Number(l.cmd) === id)
    const sesLots: LotFait[] = lots
      .filter((s) => Number(ligneParId.get(Number(s.ligne))?.cmd) === id && String(s.lot ?? '').trim())
      .map((s) => {
        const rep = reprises.get(`${Number(s.ligne)}:${String(s.lot).trim()}`)
        const k = `${id}:${cleLot(String(s.lot))}`
        const relancesCtl = relancesControleDuLot(Number(s.idsuivilot), 'controles', s.reception, rep?.dernierRetour)
        const relancesTir = relancesControleDuLot(Number(s.idsuivilot), 'tirelle', s.reception, rep?.dernierRetour)
        return {
          ...(relancesCtl.length > 0 ? { relancesControle: relancesCtl } : {}),
          ...(relancesTir.length > 0 ? { relancesTirelle: relancesTir } : {}),
          lot: String(s.lot).trim(),
          idsuivilot: Number(s.idsuivilot),
          idligne: Number(s.ligne),
          etat: Number(s.etat),
          reception: s.reception,
          ...(s.reception && rep?.dernierRetour ? { receptionPasse: receptionPasse(s.reception, rep.dernierRetour) } : {}),
          ...controlesDuLot(s),
          ...soumissionsDuLot(k, naturesLigne(Number(s.ligne)), rep),
          rcAEnvoyer: (rcParLot.get(cleLotLigne(Number(s.ligne), String(s.lot))) ?? []).filter((c) => c.du).map((c) => c.nom),
          repriseOuverte: rep?.ouverte ?? false,
          repriseNature: rep?.natureOuverte ?? null,
          reprises: rep?.nombre ?? 0,
          repriseMotif: rep?.motifOuverte ?? null,
        }
      })
    // A soumission sent before 2026-10-22 for a lot not received yet (9023 /
    // 9037) has no suivilot row: the lot exists only in the email. Since
    // LIVA #1313 the coloris soumission creates the row.
    const connus = new Set(sesLots.map((l) => cleLot(l.lot)))
    for (const k of envoisParCle.keys()) {
      const [cmd, cle] = k.split(':')
      if (Number(cmd) !== id || connus.has(cle)) continue
      sesLots.push({
        lot: `MA${cle}`, idsuivilot: 0, idligne: 0, etat: 0, reception: null, mesuresTeinturier: false, tirelleMesuree: false,
        ...soumissionsDuLot(k, [], undefined),
      })
    }
    const ouvertes = sesLignes.filter((l) => !String(l.sstatut ?? '').startsWith('Termin') && !!l.delai)
    const delais = ouvertes.map((l) => l.delai!).sort()
    const pressees = sesLignes.filter(ouverte).map((l) => ({ l, u: urgencesParLigne.get(Number(l.id)) })).filter((x): x is { l: typeof x.l; u: UrgenceLigne } => !!x.u)
    const sansDelai = sesLignes.filter((l) => ouverte(l) && !l.delai)
    out.set(id, avecTempsDesLignes({
      ...(pressees.length > 0 ? { urgences: {
        lignes: pressees.map(({ u }) => ({ etat: u.etat, reponseAttendue: u.reponseAttendue })),
        couvreAttente: sansDelai.length > 0 && sansDelai.every((l) => { const u = urgencesParLigne.get(Number(l.id)); return !!u && u.etat !== 'repondue' }),
      } } : {}),
      est_soldee: Number(e.est_soldee) === 1,
      rangStatut: Math.max(0, ...sesLignes.map((l) => rang(l.sstatut))) as 0 | 1 | 2,
      ...(relancesRetard.has(id) ? { relancesRetard: relancesRetard.get(id)! } : {}),
      delaiFaits: faitsDelai.get(id),
      delai: delais[0] ?? null,
      delaisLignes: [...new Set(delais)],
      lignesOuvertes: ouvertes.map((l) => ({ id: Number(l.id), delai: l.delai!, reporteClient: reporteClient.get(Number(l.id)) ?? 0 })),
      lots: sesLots,
      ecruChezTeinturier: sesLignes.reduce((n, l) => n + (chezTeinturier.get(Number(l.id)) ?? 0), 0),
    }, aujourdhuiIsoLocal()))
  }
  return out
}
