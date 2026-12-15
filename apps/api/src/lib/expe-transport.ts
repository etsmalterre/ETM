// Expe: what leaves, and the transports a person makes of it (repo expe).
// Decided with Vincent 2026-11-30, in two screens:
//
//   « À faire partir »  every avis d'expédition, avis divers and bon de transfert
//                   (rolls) ETM made since TRANSPORTS_DEPUIS that no transport
//                   carries yet. Laetitia ticks the ones that leave together
//                   and makes a transport of them: they leave this list and
//                   the transport appears in the other one, like communicating
//                   vessels.
//   « Transports »  the transports, through five steps, until delivered.
//
// The grouping is a PERSON's, never computed: measured on 12 months, a bon
// carries one reference (373 of 373) and a truck is several bons, sometimes
// of two days; 63 % of the avis travel with another one. Nothing in the data
// says which leave together. (The computed grouping of the avis,
// lib/expe-transports.ts, only feeds the old GET /transports of Expe 0.3.x.)
//
// A transport is an `envoi` (migration 0086) and its documents
// (`envoi_document`, type 'avis' | 'avis_divers' | 'bon_transfert' |
// 'echantillons', the samples sent to a prospect, lib/expe-echantillons.ts).
// Its documents leave from the same place to the same delivery address. A
// free parcel (lib/expe-colis.ts) carries no document: its row `envoi_colis`
// gives the place, the receiver, the address and the carrier instead.
//
// THE STATUS IS COMPUTED from dated facts, never stored (docs/plan.md §3):
//   en_preparation   the transport exists, the racks are not counted yet
//   pret_a_partir    the number of racks is known: the goods are packed
//   depart_demande   the pickup request was e-mailed to the carrier, or a
//                    person declared it asked (someone else ordered the truck)
//   en_transit       a person declared the truck gone
//   livre            a person confirmed the delivery
//
// THE STATUS PILL OF EXPE (« Changer », Vincent 2026-12-07) still writes no
// status: choosing one dates the fact that proves it and cancels the facts
// beyond it. `changementsStatut` is the one place that says what each choice
// does, read by the screen (Transport.changements_statut) and by the write.
// Why it exists: MATEL orders Cognard itself for what leaves from its dock,
// so our pickup mail never goes and the transport stayed « prêt à partir ».
//
// RED AND AMBER (one rule for every Malterre app): red = Malterre must act
// now, amber = Malterre could act now, neutral = someone else works in normal
// time. The dates a red is read from are the carrier's own answer to the
// request; a price request (lib/expe-cotation.ts) and a relance give the
// carrier a window of working hours, as ETM's relances of the sous-traitants
// (Vincent 2026-12-01: red only when we have something to do).
// `actionTransport` is the one place that decides, and it always names the
// gesture.

import type { Sql } from 'postgres'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'
import { destinationDe, lieuDe, lireDeparts, type Depart, type Destination, type LieuDepart } from './expe-departs.js'
import type { AdresseEnlevement } from './expe-transports.js'
import type { Auteur } from './expe-envoi.js'
import { lieuxQuiCommandent } from './expe-sous-traitants.js'
import { lienSuivi, lireLien, modelesSuivi, numeroPublic, suiviTransport } from './expe-lien-suivi.js'
import { blocageProspect, lireEchantillonsDocs, reporterSurProspects } from './expe-echantillons.js'
import { colisDe, lireColis, modifierColis, type ColisBrut, type SaisieColis } from './expe-colis.js'
import { loadEnlevementAdresse } from '../routes/expeditions.js'
import {
  FENETRE_HO, actionConsultation, cotationsDe, lireConsultations, maintenantParis, offreARetenir, plusHeuresOuvrees, relanceDe,
  type Cotation, type LignesConsultation, type Relance,
} from './expe-cotation.js'

/** Documents dated before this day are not offered: they left before Expe
 *  followed the transports. ⚠️ Set it to the day the feature goes live before
 *  deploying, else the documents already gone since then show « à faire partir ». */
export const TRANSPORTS_DEPUIS = '2026-11-30'

/** An empty rack with its bars. Measured on the carrier requests for the
 *  returns of empty racks (2026-11): 640 kg for 16 racks, every time. */
export const POIDS_RACK_VIDE_KG = 40

export type TypeDoc = 'avis' | 'avis_divers' | 'bon_transfert' | 'echantillons'
export type StatutTransport = 'en_preparation' | 'pret_a_partir' | 'depart_demande' | 'en_transit' | 'livre'
export type TypeFait = 'enlevement_demande' | 'destinataire_prevenu' | 'parti' | 'livre'

/** A dated fact of a transport (table envoi_evenement). Cancelled ones are
 *  never read. */
export interface Fait {
  id: number
  type: TypeFait
  /** 'YYYY-MM-DD': the day the fact happened. */
  date: string
  /** 'YYYY-MM-DD HH:MM:SS' (Europe/Paris): when it was recorded. */
  cree_le: string
  par: string
  /** Who a mail was sent to (request, announcement). */
  destinataires: string[]
  /** A pickup request declared by a person: Expe sent no mail, someone else
   *  asked the carrier (the sous-traitant, a phone call). Cancellable, unlike
   *  a request that left by mail. */
  sans_mail: boolean
}

/** A document a transport carries. */
export interface DocumentTransporte {
  type: TypeDoc
  /** The document's number. */
  id: number
  /** 'YYYY-MM-DD' */
  date: string | null
  /** The client of an avis, '' for a bon. */
  client: string
  commande_numero: number | null
  /** The reference(s) of a bon's rolls (one per bon), '' for an avis. */
  reference: string
  /** The coloris of a bon's rolls ('ecru', a dye…), '' for an avis. */
  coloris: string
  /** What its rolls are: tombé de métier, fini, both; null without rolls
   *  (an avis divers carries cartons). */
  nature: 'ecru' | 'fini' | 'mixte' | null
  nb_rouleaux: number
  nb_cartons: number
  poids: number
  metrage: number
  /** When the avis was e-mailed (null: not yet, or a bon). */
  envoye_le: string | null
}

/** A document no transport carries yet. */
export interface DocumentAFairePartir extends DocumentTransporte {
  lieu: LieuDepart
  /** Who receives it: the client of an avis, the sous-traitant of a bon. */
  destinataire: string
  destination: Destination | null
  /** Documents of one trip may share a transport: same place, same address. */
  trajet: string
  /** The town the goods leave from (the pickup address of the place). */
  ville_depart: string
  idtransporteur: number
  transporteur: string
  /** The carrier to offer when a transport is made of it: the one of the
   *  last pickup asked to the same address, else its own (0: none). */
  idtransporteur_propose: number
  /** Why it cannot go in a transport yet (null: it can), with the gesture. */
  bloque: string | null
}

export interface ActionTransport {
  couleur: 'rouge' | 'ambre'
  /** What Malterre does, printed in the colour. */
  geste: string
}

export interface Transport {
  idenvoi: number
  statut: StatutTransport
  action: ActionTransport | null
  /** 'YYYY-MM-DD': the day the transport was made. */
  date: string
  lieu: LieuDepart
  /** The place orders its own pickups (expe_sous_traitant, Expe ›
   *  Sous-traitants): MATEL books Cognard itself and ships its parcels. No
   *  pickup request is ours to do; « Départ demandé » records its notice. */
  enlevement_par_lieu: boolean
  /** Pickup address of the place, filled by the route. */
  enlevement: AdresseEnlevement | null
  /** Who receives it (client or sous-traitant). */
  destinataire: string
  /** The sous-traitant receiving its bons (0: none): who « Prévenir » writes to. */
  iddestinataire_sst: number
  destination: Destination | null
  /** The delivery address (adresse.idadresse), 0 when unknown. */
  idadresse: number
  /** What the carrier must do at that address (adresse.consigne_livraison,
   *  migration 0096): printed on the pickup request; '' when none. */
  consigne_livraison: string
  /** The carrier when every document names the same one, 0 / '' otherwise. */
  idtransporteur: number
  transporteur: string
  /** Where the carrier is written to ('' when it has no address). */
  transporteur_mail: string
  numero_suivi: string
  /** The carrier's own number of the shipment (Mazet's « Récépissé »): the
   *  key its invoice lines are matched by. '' when not known. */
  recepisse: string
  /** A tracking link pasted on this transport ('' when none): it wins over
   *  the carrier's own (lib/expe-lien-suivi.ts). */
  lien_suivi: string
  /** The link that opens the carrier's tracking of this transport: the one
   *  pasted, else the carrier's with the number in it; '' when none. Computed. */
  lien_suivi_ouvert: string
  /** Its carrier has a public tracking page (typed on its fiche). False for a
   *  carrier with none: the row says so instead of « - ». Computed. */
  suivi_en_ligne: boolean
  /** Free text typed by a person in « Modifier » ('' when none). */
  commentaire: string
  nb_racks: number | null
  /** Floor places of the racks, stacked two high. */
  places_sol: number | null
  /** The goods plus the empty racks; null while the racks are not counted. */
  poids_brut: number | null
  /** What the loaded racks weighed, typed by a person after the weighing;
   *  null until then. The pickup request reads it before the estimate. */
  poids_pese: number | null
  /** 'YYYY-MM-DD': the pickup day asked, then the one the carrier confirmed. */
  enlevement_prevu: string | null
  /** 'YYYY-MM-DD': the latest delivery day the carrier announced. */
  livraison_prevue: string | null
  documents: DocumentTransporte[]
  /** A free parcel (no document): what it holds, typed when it was made.
   *  null for a transport of documents. */
  colis: { contenu: string } | null
  nb_rouleaux: number
  nb_cartons: number
  poids: number
  faits: Fait[]
  /** Everything that happened to it, newest first (tab « Journal »). */
  journal: EntreeJournal[]
  /** Files dropped on it (tab « Documents »). */
  nb_fichiers: number
  /** A pickup was asked: the transport can no longer be undone. */
  engage: boolean
  /** What choosing each of the five statuses by hand would do (the pill
   *  « Changer »), in the order of the steps. */
  changements_statut: ChangementStatut[]
  /** The prices asked to carriers (tab « Prix »), oldest first. */
  cotations: Cotation[]
  /** The offer kept (envoi_offre.id), null when none. */
  idoffre_retenue: number | null
  /** € HT agreed with the carrier: the offer kept, or typed when it was named
   *  d'autorité with a known tariff. */
  prix_convenu: number | null
  /** Our relances of the carrier for its pickup or its delivery. */
  relances: Relance[]
}

/** One line of the journal of a transport: its creation, a fact (or its
 *  cancellation), a modification, a file added or removed. Computed from
 *  envoi, envoi_evenement and envoi_journal; nothing is written for it. */
export interface EntreeJournal {
  cle: string
  /** 'YYYY-MM-DD HH:MM:SS' (Europe/Paris). */
  quand: string
  par: string
  titre: string
  details: string[]
  /** A fact later cancelled: drawn struck through. */
  annule: boolean
  /** A departure or a delivery that can still be cancelled (edit mode). */
  idfait: number | null
}

/** What a person can change on a transport, as the journal names it. */
export interface EtatModifiable {
  transporteur: string
  nb_racks: number | null
  numero_suivi: string
  recepisse: string
  lien_suivi: string
  enlevement_prevu: string | null
  livraison_prevue: string | null
  poids_pese: number | null
  prix_convenu: number | null
  /** « BTL, 155 € HT »: the offer kept, '' when none. */
  offre_retenue: string
  commentaire: string
}

/** One field a modification changed, as written in the journal. */
export interface Changement { champ: string; avant: string; apres: string }

// ── Rules (pure) ─────────────────────────────────────────

/** Racks travel stacked two high: 7 racks take 4 places. */
export function placesAuSol(nbRacks: number): number {
  return Math.ceil(nbRacks / 2)
}

/** What the carrier loads: the goods and the racks holding them. */
export function poidsBrut(poids: number, nbRacks: number): number {
  return poids + nbRacks * POIDS_RACK_VIDE_KG
}

/** What rolls are: all tombé de métier, all fini, or both; null when none. */
export function natureDe(nb: number, nbEcru: number): DocumentTransporte['nature'] {
  if (!(nb > 0)) return null
  if (nbEcru >= nb) return 'ecru'
  return nbEcru > 0 ? 'mixte' : 'fini'
}

/** Documents of one trip: same pickup place, same delivery address. */
export function cleTrajet(lieu: LieuDepart, idadresse: number): string {
  return `l${lieu.id ?? 'x'}_a${idadresse}`
}

/** The trip of a document: samples have no address row, their prospect is
 *  the address. */
export function trajetDe(d: { type: TypeDoc; lieu: LieuDepart; idadresse: number; idprospect?: number }): string {
  return d.type === 'echantillons' ? `l${d.lieu.id ?? 'x'}_p${d.idprospect ?? 0}` : cleTrajet(d.lieu, d.idadresse)
}

/** Why a document cannot go in a transport, or null. */
export function blocage(d: { type?: TypeDoc; lieu: LieuDepart; destination: Destination | null; idadresse: number }): string | null {
  // Samples go to the prospect's own address, typed on its request.
  if (d.type === 'echantillons') return blocageProspect(d.destination)
  if (d.destination?.a_definir) return 'Adresse de livraison à définir : choisissez-la sur l’avis dans ETM.'
  if (!(d.idadresse > 0)) return 'Aucune adresse de livraison : complétez le document dans ETM.'
  if (d.lieu.id === null) return 'Aucun rouleau sur l’avis : on ne sait pas d’où il part.'
  return null
}

const dernier = (faits: readonly Pick<Fait, 'type' | 'date'>[], type: TypeFait) => faits.filter((f) => f.type === type).at(-1) ?? null

/** The furthest step a fact proves. A delivery declared without a departure
 *  is still a delivery. */
export function statutTransport(t: {
  nb_racks: number | null
  faits: readonly Pick<Fait, 'type' | 'date'>[]
  /** The place books its own pickups (MATEL): « Prêt à partir » has no fact
   *  of ours there (it packs, we learn it from its notice), so the transport
   *  stays « en préparation » until the pickup is announced, racks or not
   *  (Vincent 2026-12-09). */
  enlevement_par_lieu?: boolean
}): StatutTransport {
  if (dernier(t.faits, 'livre')) return 'livre'
  if (dernier(t.faits, 'parti')) return 'en_transit'
  if (dernier(t.faits, 'enlevement_demande')) return 'depart_demande'
  if (t.enlevement_par_lieu) return 'en_preparation'
  // Racks counted, or « Sans rack » (0): the packing is known.
  return t.nb_racks != null ? 'pret_a_partir' : 'en_preparation'
}

export const ORDRE_STATUTS: readonly StatutTransport[] = ['en_preparation', 'pret_a_partir', 'depart_demande', 'en_transit', 'livre']

/** The fact that proves each of the three steps a fact proves. */
const PREUVE: Partial<Record<StatutTransport, 'enlevement_demande' | 'parti' | 'livre'>> = {
  depart_demande: 'enlevement_demande', en_transit: 'parti', livre: 'livre',
}

/** What choosing a status by hand does. */
export interface ChangementStatut {
  statut: StatutTransport
  /** Why it cannot be chosen, or null. */
  bloque: string | null
  /** The fact a person dates to get there. Null when it stands already, and
   *  for the two first steps: those are read from the racks, never declared. */
  declare: 'enlevement_demande' | 'parti' | 'livre' | null
  /** The facts cancelled on the way back. */
  annule: Pick<Fait, 'id' | 'type' | 'date'>[]
}

/** What choosing each status does, in the order of the steps. Going forward
 *  dates the fact that proves the step (no step in between is required: a
 *  truck MATEL ordered has no racks counted here); going back cancels the
 *  facts beyond it. A request that left by mail cannot be taken back, and the
 *  two first steps follow the racks. The current status changes nothing. */
export function changementsStatut(t: {
  statut: StatutTransport
  nb_racks: number | null
  faits: readonly Pick<Fait, 'id' | 'type' | 'date' | 'sans_mail'>[]
  /** The place books its own pickups: four steps, no « Prêt à partir ». */
  enlevement_par_lieu?: boolean
}): ChangementStatut[] {
  const racks = t.nb_racks != null && !t.enlevement_par_lieu
  const etapeProuvee = (type: TypeFait) => ORDRE_STATUTS.findIndex((s) => PREUVE[s] === type)
  return ORDRE_STATUTS.flatMap((statut, rang): ChangementStatut[] => {
    if (t.enlevement_par_lieu && statut === 'pret_a_partir') return []
    if (statut === t.statut) return [{ statut, bloque: null, declare: null, annule: [] }]
    const annule = t.faits.filter((f) => etapeProuvee(f.type) > rang)
    const preuve = PREUVE[statut] ?? null
    const bloque = annule.some((f) => f.type === 'enlevement_demande' && !f.sans_mail)
      ? 'La demande d’enlèvement est partie par e-mail : elle ne peut pas être annulée.'
      : statut === 'pret_a_partir' && !racks ? 'Saisissez d’abord les racks, ou « Sans rack » (Modifier).'
      : statut === 'en_preparation' && racks ? 'Les racks sont saisis : le transport est prêt à partir.'
      : null
    return [{
      statut,
      bloque,
      declare: preuve && !t.faits.some((f) => f.type === preuve) ? preuve : null,
      annule: annule.map((f) => ({ id: f.id, type: f.type, date: f.date })),
    }]
  })
}

const jourMois = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`

/** What Malterre has to do on a transport today, or null when someone else is
 *  working in normal time. `aujourdHui` is 'YYYY-MM-DD'. */
export function actionTransport(
  t: Pick<Transport, 'statut' | 'enlevement_prevu' | 'livraison_prevue' | 'transporteur'> & {
    enlevement_par_lieu?: boolean
    faits: readonly Pick<Fait, 'type' | 'date'>[]
    cotations?: readonly Pick<Cotation, 'transporteur' | 'etat' | 'offres'>[]
    idoffre_retenue?: number | null
    relances?: readonly Pick<Relance, 'objet' | 'cree_le'>[]
  },
  /** 'YYYY-MM-DD HH:MM:SS' (Europe/Paris), or a bare day. */
  maintenant: string,
): ActionTransport | null {
  const aujourdHui = maintenant.slice(0, 10)
  const qui = t.transporteur || 'le transporteur'
  // We chased the carrier: it has its window again before it is ours.
  const calme = (objet: Relance['objet']) => {
    const derniere = (t.relances ?? []).filter((r) => r.objet === objet).map((r) => r.cree_le).sort().at(-1)
    return !!derniere && maintenant < plusHeuresOuvrees(derniere, FENETRE_HO)
  }
  if (t.statut === 'en_preparation' || t.statut === 'pret_a_partir') {
    // Prices asked and none kept yet: the request decides (carriers working
    // in their window = nothing to do, even once the racks are counted).
    const cotations = t.cotations ?? []
    if (cotations.length > 0 && !t.idoffre_retenue) return actionConsultation(cotations, false)
    // The place books its own pickup: we wait for its notice, nothing to do.
    if (t.enlevement_par_lieu) return null
    return t.statut === 'pret_a_partir' ? { couleur: 'rouge', geste: 'Demander l’enlèvement' } : null
  }
  if (t.statut === 'depart_demande') {
    // The pickup day has passed and nobody declared the truck gone: either it
    // left (to declare) or it did not come (to chase). Both are ours to do,
    // until we chased it (calm for a window).
    if (t.enlevement_prevu && aujourdHui > t.enlevement_prevu && !calme('enlevement')) {
      return { couleur: 'rouge', geste: `Enlèvement prévu le ${jourMois(t.enlevement_prevu)} : déclarer parti ou relancer ${qui}` }
    }
    // The carrier answers a request within minutes (measured on 7 requests,
    // 2026-11: 5 to 20 minutes, the next morning for one sent at 6 pm). From
    // the day after, its dates could be typed in: without them no delay can
    // ever be read.
    const demande = dernier(t.faits, 'enlevement_demande')
    if (!t.livraison_prevue && demande && aujourdHui > demande.date) {
      return { couleur: 'ambre', geste: 'Saisir les dates annoncées par le transporteur' }
    }
    return null
  }
  if (t.statut === 'en_transit') {
    if (t.livraison_prevue && aujourdHui > t.livraison_prevue && !calme('livraison')) {
      return { couleur: 'rouge', geste: `Livraison prévue le ${jourMois(t.livraison_prevue)} : demander à ${qui} si c’est livré` }
    }
    if (!t.livraison_prevue) return { couleur: 'ambre', geste: 'Saisir la date de livraison annoncée par le transporteur' }
    return null
  }
  return null
}

/** Today in Europe/Paris, 'YYYY-MM-DD'. */
export function aujourdHuiParis(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(new Date())
}

// ── Reading the documents ────────────────────────────────

const txt = (v: unknown): string => (v == null ? '' : String(v).trim())
const num = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) ? x : 0 }
/** The racks of an envoi: null = not given yet, 0 = « Sans rack » (a parcel,
 *  or goods the carrier palletises; migration 0111). */
export const racksLus = (v: unknown): number | null => (v == null || !(Number(v) >= 0) ? null : Number(v))

/** A document with where it leaves from and where it goes: the shape both
 *  screens are built from. */
export interface DocLu extends DocumentTransporte {
  lieu: LieuDepart
  destinataire: string
  iddestinataire_sst: number
  destination: Destination | null
  idadresse: number
  idtransporteur: number
  transporteur: string
  transporteur_mail: string
  idenvoi: number | null
  /** Samples: the prospect receiving them. */
  idprospect?: number
}

interface BonBrut {
  id: number
  date: string | null
  idmagasin_source: number
  idmagasin_destination: number
  idadresse: number | null
  idtransporteur: number | null
  transporteur: string | null
  transporteur_mail: string | null
  source: string | null
  destinataire: string | null
  idenvoi: number | null
  adr_nom: string | null
  adr_adresse1: string | null
  adr_adresse2: string | null
  adr_adresse3: string | null
  adr_cp: string | null
  adr_ville: string | null
  adr_pays: string | null
  nb: number | null
  poids: number | null
  metrage: number | null
  reference: string | null
  coloris: string | null
  nb_ecru: number | null
}

/** The roll bons matching `filtre` (alias b = bon_transfert, ed = its link). */
async function lireBons(sql: Sql, filtre: ReturnType<Sql>): Promise<DocLu[]> {
  const rows = await sql<BonBrut[]>`
    SELECT b.idbon_transfert AS id, b.date::text AS date,
           coalesce(b.idmagasin_source, 0) AS idmagasin_source, coalesce(b.idmagasin_destination, 0) AS idmagasin_destination,
           b.idadresse_destination AS idadresse, b.idtransporteur, t.nom::text AS transporteur, t.mail::text AS transporteur_mail,
           so.nom::text AS source, de.nom::text AS destinataire, ed.idenvoi,
           a.nom::text AS adr_nom, a.adresse1::text AS adr_adresse1, a.adresse2::text AS adr_adresse2,
           a.adresse3::text AS adr_adresse3, a.cp::text AS adr_cp, a.ville::text AS adr_ville, a.pays::text AS adr_pays,
           p.nb, p.nb_ecru, p.poids, p.metrage, p.reference, p.coloris
      FROM bon_transfert b
      LEFT JOIN envoi_document ed ON ed.type_doc = 'bon_transfert' AND ed.iddocument = b.idbon_transfert
      LEFT JOIN transporteur t ON t.idtransporteur = b.idtransporteur AND b.idtransporteur > 0
      LEFT JOIN sous_traitant so ON so.idsous_traitant = b.idmagasin_source AND b.idmagasin_source > 0
      LEFT JOIN sous_traitant de ON de.idsous_traitant = b.idmagasin_destination AND b.idmagasin_destination > 0
      LEFT JOIN adresse a ON a.idadresse = b.idadresse_destination AND b.idadresse_destination > 0
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS nb, (count(*) FILTER (WHERE pt.idpiece_ecru > 0))::int AS nb_ecru,
               sum(coalesce(se.poids, 0) + coalesce(sf.poids, 0))::float8 AS poids,
               sum(coalesce(se.metrage, 0) + coalesce(sf.metrage, 0))::float8 AS metrage,
               string_agg(DISTINCT coalesce(re.reference, rf.reference)::text, ', ') AS reference,
               -- A fini's coloris reads in the dyed catalogue, or in the écru
               -- one when its reference is sold undyed (avec_teinture = 0), as
               -- routes/transferts.ts loadRouleauxLines.
               string_agg(DISTINCT coalesce(cse.reference, CASE WHEN coalesce(rf.avec_teinture, 0) = 0 THEN csf.reference ELSE rfc.reference END)::text, ', ') AS coloris
          FROM piece_transfert pt
          LEFT JOIN stock_ecru se ON pt.idpiece_ecru > 0 AND se.idstock_ecru = pt.idpiece_ecru
          LEFT JOIN ref_ecru re ON re.idref_ecru = se.idref_ecru
          LEFT JOIN colori_ecru cse ON cse.idcolori_ecru = se.idcolori_ecru
          LEFT JOIN stock_fini sf ON pt.idpiece_fini > 0 AND sf.idstock_fini = pt.idpiece_fini
          LEFT JOIN ref_fini rf ON rf.idref_fini = sf.idref_fini
          LEFT JOIN colori_ecru csf ON csf.idcolori_ecru = sf.idcoloris
          LEFT JOIN ref_fini_colori rfc ON rfc.idref_fini_colori = sf.idcoloris
         WHERE pt.idbon_transfert = b.idbon_transfert
      ) p ON true
     WHERE b.type_matiere = 1 AND ${filtre}
     ORDER BY b.idbon_transfert`
  return rows.map((b) => {
    const dest = num(b.idmagasin_destination)
    return {
      type: 'bon_transfert' as const,
      id: Number(b.id), date: b.date, client: '', commande_numero: null, reference: txt(b.reference), coloris: txt(b.coloris),
      nature: natureDe(num(b.nb), num(b.nb_ecru)),
      nb_rouleaux: num(b.nb), nb_cartons: 0, poids: num(b.poids), metrage: num(b.metrage), envoye_le: null,
      lieu: lieuDe(num(b.idmagasin_source), b.source),
      // Magasin 0 is the factory itself.
      destinataire: dest > 0 ? (txt(b.destinataire) || `Magasin ${dest}`) : 'Ets Malterre',
      iddestinataire_sst: dest,
      destination: destinationDe(b),
      idadresse: num(b.idadresse),
      idtransporteur: num(b.idtransporteur), transporteur: txt(b.transporteur), transporteur_mail: txt(b.transporteur_mail),
      idenvoi: b.idenvoi != null ? Number(b.idenvoi) : null,
    }
  })
}

/** An avis read by lib/expe-departs.ts. An avis whose rolls sit in two places
 *  gives two departures: it is taken at the first (none measured in 12 months). */
function docDeDepart(d: Depart): DocLu {
  return {
    type: d.kind === 'divers' ? 'avis_divers' : 'avis',
    id: d.id, date: d.date, client: d.client, commande_numero: d.commande_numero, reference: '', coloris: '',
    nature: d.kind === 'divers' ? null : natureDe(d.nb_colis, d.nb_ecru),
    nb_rouleaux: d.kind === 'formelle' ? d.nb_colis : 0,
    nb_cartons: d.kind === 'divers' ? d.nb_colis : 0,
    poids: d.poids, metrage: d.metrage, envoye_le: d.envoye_le,
    lieu: d.lieu, destinataire: d.client, iddestinataire_sst: 0, destination: d.destination, idadresse: d.idadresse,
    idtransporteur: d.idtransporteur, transporteur: d.transporteur, transporteur_mail: '',
    idenvoi: d.idenvoi,
  }
}

async function lireAvis(filtreAvis: ReturnType<Sql>, filtreDivers: ReturnType<Sql>): Promise<DocLu[]> {
  const vus = new Set<string>()
  return (await lireDeparts(filtreAvis, filtreDivers)).map(docDeDepart).filter((d) => {
    const cle = `${d.type}-${d.id}`
    if (vus.has(cle)) return false
    vus.add(cle)
    return true
  })
}

/** Carriers' mail addresses, for the avis (their reader does not carry it). */
async function mailsTransporteurs(sql: Sql, ids: number[]): Promise<Map<number, string>> {
  const u = Array.from(new Set(ids.filter((x) => x > 0)))
  if (u.length === 0) return new Map()
  const rows = await sql<{ id: number; mail: string | null }[]>`
    SELECT idtransporteur AS id, mail::text AS mail FROM transporteur WHERE idtransporteur IN ${sql(u)}`
  return new Map(rows.map((r) => [Number(r.id), txt(r.mail)]))
}

function pourEcran(d: DocLu): DocumentTransporte {
  return {
    type: d.type, id: d.id, date: d.date, client: d.client, commande_numero: d.commande_numero, reference: d.reference, coloris: d.coloris, nature: d.nature,
    nb_rouleaux: d.nb_rouleaux, nb_cartons: d.nb_cartons, poids: d.poids, metrage: d.metrage, envoye_le: d.envoye_le,
  }
}

/** « À faire partir »: every document made since TRANSPORTS_DEPUIS that no
 *  transport carries. A bon without a roll is still being filled in ETM. */
export async function listerAFairePartir(sql: Sql = mpsPg()): Promise<DocumentAFairePartir[]> {
  const [avis, bons, echantillons] = await Promise.all([
    lireAvis(
      sql`ed.idenvoi IS NULL AND e.date >= ${TRANSPORTS_DEPUIS}::date`,
      sql`ed.idenvoi IS NULL AND d.date >= ${TRANSPORTS_DEPUIS}::date`,
    ),
    lireBons(sql, sql`ed.idenvoi IS NULL AND b.date >= ${TRANSPORTS_DEPUIS}::date`),
    lireEchantillonsDocs(sql, sql`ed.idenvoi IS NULL`),
  ])
  const docs = [...avis, ...bons.filter((b) => b.nb_rouleaux > 0), ...echantillons]
  // One read per delivery address (a handful), not per document.
  // The town each place ships from: its pickup address (one read per place).
  const villes = new Map<number | null, string>()
  await Promise.all(Array.from(new Set(docs.map((d) => d.lieu.id))).map(async (id) => {
    villes.set(id, id === null ? '' : txt((await loadEnlevementAdresse(id)).ville))
  }))
  const habituels = new Map<number, number>()
  await Promise.all(Array.from(new Set(docs.map((d) => d.idadresse).filter((a) => a > 0))).map(async (a) => {
    habituels.set(a, (await derniereDemande(a, sql)).idtransporteur)
  }))
  return docs
    .map((d) => ({
      ...pourEcran(d),
      lieu: d.lieu,
      destinataire: d.destinataire,
      destination: d.destination,
      trajet: trajetDe(d),
      ville_depart: villes.get(d.lieu.id) ?? '',
      idtransporteur: d.idtransporteur,
      transporteur: d.transporteur,
      idtransporteur_propose: habituels.get(d.idadresse) || d.idtransporteur,
      bloque: blocage(d),
    }))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.id - a.id)
}

// ── Reading the transports ───────────────────────────────

interface EnvoiBrut {
  id: number
  numero_suivi: string | null
  recepisse?: string | null
  lien_suivi?: string | null
  commentaire?: string | null
  nb_racks: number | null
  enlevement_prevu: string | null
  livraison_prevue: string | null
  cree_le: string
  cree_par?: string | null
  poids_pese?: number | null
  idoffre_retenue?: number | null
  prix_convenu?: number | null
}

/** A row of envoi_evenement, cancelled ones included (the journal shows them). */
export interface FaitBrut {
  id: number
  idenvoi: number
  type: TypeFait
  date: string
  cree_le: string
  par: string | null
  detail: { to?: unknown; cc?: unknown; sans_mail?: unknown; annonce_par?: unknown; ramasse_le?: unknown } | null
  annule_le?: string | null
  annule_par?: string | null
}

/** A row of envoi_journal. */
export interface LigneJournalBrut {
  id: number
  idenvoi: number
  action: 'modifie' | 'fichier_ajoute' | 'fichier_supprime'
  detail: { changements?: unknown; nom?: unknown } | null
  cree_le: string
  par: string | null
}

const TITRE_FAIT: Record<TypeFait, string> = {
  enlevement_demande: 'Enlèvement demandé',
  destinataire_prevenu: 'Destinataire prévenu',
  parti: 'Déclaré parti',
  livre: 'Déclaré livré',
}

/** '2026-11-30' → « 30/11/2026 ». */
export const dateFr = (ymd: string | null | undefined): string => (ymd ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : '')

const changementsDe = (v: unknown): Changement[] => (Array.isArray(v)
  ? v.map((c) => ({ champ: txt(c?.champ), avant: txt(c?.avant), apres: txt(c?.apres) })).filter((c) => c.champ !== '')
  : [])

const CONSULTATION_VIDE: LignesConsultation = { cotations: [], offres: [], relances: [] }

/** « 155 € HT », « 312,50 € HT hors gasoil ». */
export function libellePrix(prix: number | null, gasoilCompris?: boolean): string {
  if (prix == null) return ''
  const montant = prix.toLocaleString('fr-FR', { minimumFractionDigits: Number.isInteger(prix) ? 0 : 2, maximumFractionDigits: 2 }).replace(/ | /g, ' ')
  return `${montant} € HT${gasoilCompris === false ? ' hors gasoil' : ''}`
}

const CANAL: Record<Relance['canal'], string> = { email: 'par e-mail', telephone: 'par téléphone' }

/** The journal of a transport, newest first. Pure. */
export function journalDe(
  e: Pick<EnvoiBrut, 'cree_le' | 'cree_par'>, faits: readonly FaitBrut[], lignes: readonly LigneJournalBrut[],
  consultation: LignesConsultation = CONSULTATION_VIDE,
): EntreeJournal[] {
  const out: EntreeJournal[] = [{ cle: 'cree', quand: e.cree_le, par: txt(e.cree_par), titre: 'Transport créé', details: [], annule: false, idfait: null }]
  for (const f of faits) {
    // Declared by a person on a day (a mail carries its own date and cannot
    // be taken back): the three facts the status pill writes and cancels.
    const sansMail = f.type === 'enlevement_demande' && f.detail?.sans_mail === true
    const jourFait = f.type === 'parti' || f.type === 'livre' || sansMail
    const a = [...adresses(f.detail?.to), ...adresses(f.detail?.cc)]
    const annoncePar = txt(f.detail?.annonce_par)
    const titre = sansMail ? (annoncePar ? `Ramasse annoncée par ${annoncePar}` : 'Enlèvement déclaré demandé') : TITRE_FAIT[f.type]
    out.push({
      cle: `fait-${f.id}`,
      quand: f.cree_le,
      par: txt(f.par),
      // An announced pickup names its day, which can be to come (Vincent
      // 2026-12-09): « pour le », not the day the notice was recorded.
      titre: annoncePar && typeof f.detail?.ramasse_le === 'string' ? `${titre} pour le ${dateFr(f.detail.ramasse_le)}`
        : jourFait ? `${titre} le ${dateFr(f.date)}` : titre,
      details: sansMail ? (annoncePar ? [] : ['Sans e-mail d’Expe : demandé par quelqu’un d’autre']) : a.length > 0 ? [`À ${a.join(', ')}`] : [],
      annule: !!f.annule_le,
      idfait: jourFait && !f.annule_le ? Number(f.id) : null,
    })
    if (f.annule_le) {
      out.push({
        cle: `annule-${f.id}`,
        quand: f.annule_le,
        par: txt(f.annule_par),
        titre: f.type === 'parti' ? 'Départ annulé' : f.type === 'livre' ? 'Livraison annulée' : sansMail ? 'Demande d’enlèvement annulée' : 'Fait annulé',
        details: [`${titre} le ${dateFr(f.date)} par erreur`],
        annule: false,
        idfait: null,
      })
    }
  }
  for (const l of lignes) {
    const nom = txt(l.detail?.nom)
    out.push({
      cle: `journal-${l.id}`,
      quand: l.cree_le,
      par: txt(l.par),
      titre: l.action === 'modifie' ? 'Modifié' : l.action === 'fichier_ajoute' ? 'Document ajouté' : 'Document supprimé',
      details: l.action === 'modifie'
        ? changementsDe(l.detail?.changements).map((c) => `${c.champ} : ${c.avant || '-'} → ${c.apres || '-'}`)
        : nom ? [nom] : [],
      annule: false,
      idfait: null,
    })
  }
  const nomCotation = new Map(consultation.cotations.map((c) => [Number(c.id), txt(c.transporteur)]))
  for (const c of consultation.cotations) {
    const a = [...adresses(c.destinataires?.to), ...adresses(c.destinataires?.cc)]
    out.push({ cle: `cotation-${c.id}`, quand: c.cree_le, par: txt(c.par), titre: `Prix demandé à ${txt(c.transporteur)}`, details: a.length > 0 ? [`À ${a.join(', ')}`] : [], annule: false, idfait: null })
    if (c.sans_solution_le) {
      out.push({ cle: `sans-solution-${c.id}`, quand: c.sans_solution_le, par: '', titre: `${txt(c.transporteur)} non retenu`, details: [], annule: false, idfait: null })
    }
  }
  for (const o of consultation.offres) {
    const qui = nomCotation.get(Number(o.idcotation)) ?? ''
    const details = [
      [txt(o.libelle), libellePrix(o.prix_ht == null ? null : num(o.prix_ht), !!o.gasoil_compris)].filter(Boolean).join(' : '),
      o.enlevement_propose ? `Enlèvement le ${dateFr(o.enlevement_propose)}` : '',
      o.livraison_proposee ? `Livraison le ${dateFr(o.livraison_proposee)}` : '',
      o.valide_jusqu_au ? `Valable jusqu’au ${dateFr(o.valide_jusqu_au)}` : '',
      txt(o.commentaire),
    ].filter(Boolean)
    out.push({ cle: `offre-${o.id}`, quand: o.cree_le, par: txt(o.par), titre: `Offre de ${qui}`, details, annule: !!o.supprime_le, idfait: null })
    if (o.supprime_le) {
      out.push({ cle: `offre-supprimee-${o.id}`, quand: o.supprime_le, par: txt(o.supprime_par), titre: `Offre de ${qui} supprimée`, details: [], annule: false, idfait: null })
    }
  }
  for (const r of consultation.relances) {
    const qui = r.idcotation != null ? nomCotation.get(Number(r.idcotation)) ?? 'le transporteur' : 'le transporteur'
    const pourquoi = r.objet === 'cotation' ? 'pour son prix' : r.objet === 'enlevement' ? 'pour l’enlèvement' : 'pour la livraison'
    const a = adresses(r.detail?.to)
    out.push({
      cle: `relance-${r.id}`, quand: r.cree_le, par: txt(r.par), titre: `Relancé ${qui} ${pourquoi}, ${CANAL[r.canal]}`,
      details: [a.length > 0 ? `À ${a.join(', ')}` : '', txt(r.note)].filter(Boolean), annule: false, idfait: null,
    })
  }
  // Newest first; at the same second, the one written last first.
  return out.map((x, i) => ({ x, i })).sort((a, b) => b.x.quand.localeCompare(a.x.quand) || b.i - a.i).map(({ x }) => x)
}

const kgJournal = (n: number | null) => (n == null ? '' : `${String(Math.round(n * 10) / 10).replace('.', ',')} kg`)

/** The fields that differ between two states, in the order of the screen. Pure. */
export function changementsTransport(avant: EtatModifiable, apres: EtatModifiable): Changement[] {
  const champs: [string, (s: EtatModifiable) => string][] = [
    ['Transporteur', (s) => s.transporteur],
    ['N° de suivi', (s) => s.numero_suivi],
    ['Récépissé', (s) => s.recepisse],
    ['Lien de suivi', (s) => s.lien_suivi],
    ['Enlèvement prévu', (s) => dateFr(s.enlevement_prevu)],
    ['Livraison au plus tard', (s) => dateFr(s.livraison_prevue)],
    ['Racks', (s) => (s.nb_racks == null ? '' : s.nb_racks === 0 ? 'Sans rack' : String(s.nb_racks))],
    ['Poids pesé', (s) => kgJournal(s.poids_pese)],
    ['Offre retenue', (s) => s.offre_retenue],
    ['Prix convenu', (s) => libellePrix(s.prix_convenu)],
    // On one line: the journal draws one line per field.
    ['Commentaire', (s) => s.commentaire.replace(/\s*\n\s*/g, ' / ')],
  ]
  return champs
    .map(([champ, lire]) => ({ champ, avant: lire(avant), apres: lire(apres) }))
    .filter((c) => c.avant !== c.apres)
}

const adresses = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => txt(x)).filter(Boolean) : [])

function faitDe(f: FaitBrut): Fait {
  return {
    id: Number(f.id), type: f.type, date: f.date, cree_le: f.cree_le, par: txt(f.par),
    destinataires: [...adresses(f.detail?.to), ...adresses(f.detail?.cc)],
    sans_mail: f.detail?.sans_mail === true,
  }
}

/** One transport from its rows. Pure. */
export function transportDe(
  e: EnvoiBrut, docs: readonly DocLu[], tousFaits: readonly FaitBrut[], maintenant: string,
  lignesJournal: readonly LigneJournalBrut[] = [], nbFichiers = 0, consultation: LignesConsultation = CONSULTATION_VIDE,
  /** The sous-traitants that order their own pickups (lib/expe-sous-traitants.ts). */
  lieuxQuiCommandent: ReadonlySet<number> = new Set(),
  /** A free parcel's own row, for a transport without documents. */
  colisBrut: ColisBrut | null = null,
): Transport {
  const colis = colisBrut ? colisDe(colisBrut) : null
  // What a transport's documents give, a free parcel gives itself.
  const premier: Pick<DocLu, 'lieu' | 'destinataire' | 'destination' | 'idadresse' | 'idtransporteur' | 'transporteur' | 'transporteur_mail'> =
    docs.find((d) => d.type === 'bon_transfert') ?? docs[0] ?? {
      lieu: colis!.lieu, destinataire: colis!.destinataire, destination: colis!.destination, idadresse: 0,
      idtransporteur: colis!.idtransporteur, transporteur: colis!.transporteur, transporteur_mail: colis!.transporteur_mail,
    }
  // Cancelled facts are only for the journal: a status never reads them.
  const lesFaits = tousFaits.filter((f) => !f.annule_le).map(faitDe)
  const nbRacks = racksLus(e.nb_racks)
  const idsTransporteur = new Set(docs.length > 0 ? docs.map((d) => d.idtransporteur) : [premier.idtransporteur])
  const unSeul = idsTransporteur.size === 1 && premier.idtransporteur > 0
  const poids = docs.reduce((n, d) => n + d.poids, 0)
  const parLieu = premier.lieu.id != null && premier.lieu.id > 0 && lieuxQuiCommandent.has(premier.lieu.id)
  const statut = statutTransport({ nb_racks: nbRacks, faits: lesFaits, enlevement_par_lieu: parLieu })
  const t: Transport = {
    idenvoi: Number(e.id),
    statut,
    action: null,
    date: e.cree_le.slice(0, 10),
    lieu: premier.lieu,
    enlevement_par_lieu: parLieu,
    enlevement: null,
    destinataire: premier.destinataire,
    iddestinataire_sst: docs.find((d) => d.iddestinataire_sst > 0)?.iddestinataire_sst ?? 0,
    destination: premier.destination,
    idadresse: premier.idadresse,
    consigne_livraison: '',
    idtransporteur: unSeul ? premier.idtransporteur : 0,
    transporteur: unSeul ? premier.transporteur : '',
    transporteur_mail: unSeul ? premier.transporteur_mail : '',
    numero_suivi: txt(e.numero_suivi),
    recepisse: txt(e.recepisse),
    lien_suivi: txt(e.lien_suivi),
    // The carrier's own link is added by the reader (lireTransports).
    lien_suivi_ouvert: lienSuivi({ lien: txt(e.lien_suivi), numero: numeroPublic(e.numero_suivi, e.recepisse) }),
    suivi_en_ligne: false,
    commentaire: txt(e.commentaire),
    nb_racks: nbRacks,
    places_sol: nbRacks != null ? placesAuSol(nbRacks) : null,
    poids_brut: nbRacks != null ? poidsBrut(poids, nbRacks) : null,
    poids_pese: e.poids_pese != null && num(e.poids_pese) > 0 ? num(e.poids_pese) : null,
    enlevement_prevu: e.enlevement_prevu,
    livraison_prevue: e.livraison_prevue,
    documents: [...docs].sort((a, b) => a.type.localeCompare(b.type) || a.id - b.id).map(pourEcran),
    colis: colis ? { contenu: colis.contenu } : null,
    nb_rouleaux: docs.reduce((n, d) => n + d.nb_rouleaux, 0),
    nb_cartons: docs.reduce((n, d) => n + d.nb_cartons, 0),
    poids,
    faits: lesFaits,
    journal: journalDe(e, tousFaits, lignesJournal, consultation),
    nb_fichiers: nbFichiers,
    engage: lesFaits.some((f) => f.type === 'enlevement_demande' || f.type === 'parti' || f.type === 'livre'),
    changements_statut: changementsStatut({ statut, nb_racks: nbRacks, faits: lesFaits, enlevement_par_lieu: parLieu }),
    cotations: cotationsDe(consultation, Number(e.id), maintenant),
    idoffre_retenue: e.idoffre_retenue != null ? Number(e.idoffre_retenue) : null,
    prix_convenu: e.prix_convenu != null ? num(e.prix_convenu) : null,
    relances: consultation.relances.filter((r) => r.objet !== 'cotation' && Number(r.idenvoi) === Number(e.id)).map(relanceDe),
  }
  t.action = actionTransport(t, maintenant)
  return t
}

/** The documents of some envois, with the carriers' addresses. */
async function documentsDesEnvois(sql: Sql, ids: number[]): Promise<DocLu[]> {
  if (ids.length === 0) return []
  const [avis, bons, echantillons] = await Promise.all([
    lireAvis(sql`ed.idenvoi IN ${sql(ids)}`, sql`ed.idenvoi IN ${sql(ids)}`),
    lireBons(sql, sql`ed.idenvoi IN ${sql(ids)}`),
    lireEchantillonsDocs(sql, sql`ed.idenvoi IN ${sql(ids)}`),
  ])
  const mails = await mailsTransporteurs(sql, avis.map((a) => a.idtransporteur))
  for (const a of avis) a.transporteur_mail = mails.get(a.idtransporteur) ?? ''
  return [...avis, ...bons, ...echantillons]
}

async function lireTransports(sql: Sql, envois: EnvoiBrut[], maintenant: string): Promise<Transport[]> {
  if (envois.length === 0) return []
  const ids = envois.map((e) => Number(e.id))
  const [docs, faits, lignes, fichiers, consultation, quiCommandent, colis] = await Promise.all([
    documentsDesEnvois(sql, ids),
    sql<FaitBrut[]>`
      SELECT id, idenvoi, type, date_fait::text AS date,
             to_char(cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS cree_le, cree_par AS par, detail,
             to_char(annule_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS annule_le, annule_par
        FROM envoi_evenement
       WHERE idenvoi IN ${sql(ids)}
       ORDER BY cree_le, id`,
    sql<LigneJournalBrut[]>`
      SELECT id, idenvoi, action, detail,
             to_char(cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS cree_le, cree_par AS par
        FROM envoi_journal
       WHERE idenvoi IN ${sql(ids)}
       ORDER BY cree_le, id`,
    sql<{ idenvoi: number; n: number }[]>`
      SELECT idenvoi, count(*)::int AS n FROM envoi_fichier
       WHERE idenvoi IN ${sql(ids)} AND supprime_le IS NULL
       GROUP BY idenvoi`,
    lireConsultations(sql, ids),
    lieuxQuiCommandent(sql),
    lireColis(sql, ids),
  ])
  const de = <T extends { idenvoi: number | null }>(rows: readonly T[], id: number) => rows.filter((r) => Number(r.idenvoi) === id)
  const transports = envois
    .map((e) => ({ e, sesDocs: de(docs, Number(e.id)) }))
    // A transport whose every document was deleted in ETM carries nothing;
    // a free parcel carries itself.
    .filter(({ e, sesDocs }) => sesDocs.length > 0 || colis.has(Number(e.id)))
    .map(({ e, sesDocs }) => transportDe(
      e, sesDocs, de(faits, Number(e.id)), maintenant, de(lignes, Number(e.id)), de(fichiers, Number(e.id))[0]?.n ?? 0,
      {
        cotations: de(consultation.cotations, Number(e.id)),
        offres: de(consultation.offres, Number(e.id)),
        relances: de(consultation.relances, Number(e.id)),
      },
      quiCommandent,
      sesDocs.length > 0 ? null : colis.get(Number(e.id)) ?? null,
    ))
  const [consignes, modeles] = await Promise.all([
    consignesLivraison(sql, transports.map((t) => t.idadresse)),
    modelesSuivi(sql, transports.map((t) => t.idtransporteur)),
  ])
  for (const t of transports) {
    t.consigne_livraison = consignes.get(t.idadresse) ?? ''
    const suivi = suiviTransport({ lien: t.lien_suivi, modele: modeles.get(t.idtransporteur), numero: numeroPublic(t.numero_suivi, t.recepisse) })
    t.lien_suivi_ouvert = suivi.lien
    t.suivi_en_ligne = suivi.en_ligne
  }
  return transports
}

/** The delivery instruction of each address (one query), '' left out. */
async function consignesLivraison(sql: Sql, idsAdresse: number[]): Promise<Map<number, string>> {
  const ids = Array.from(new Set(idsAdresse.filter((a) => a > 0)))
  if (ids.length === 0) return new Map()
  const rows = await sql<{ idadresse: number; consigne: string }[]>`
    SELECT idadresse::int AS idadresse, consigne_livraison AS consigne FROM adresse
     WHERE idadresse IN ${sql(ids)} AND consigne_livraison <> ''`
  return new Map(rows.map((r) => [Number(r.idadresse), r.consigne.trim()]))
}

const ENVOI_COLONNES = (sql: Sql) => sql`
  e.id, e.numero_suivi, e.recepisse, e.lien_suivi, e.commentaire, e.nb_racks, e.enlevement_prevu::text AS enlevement_prevu, e.livraison_prevue::text AS livraison_prevue,
  e.poids_pese::float8 AS poids_pese, e.cree_par, e.idoffre_retenue, e.prix_convenu::float8 AS prix_convenu,
  to_char(e.cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS cree_le`

/** « Transports »: the transports still open, and those made within `jours` days. */
export async function listerTransports(jours: number, sql: Sql = mpsPg()): Promise<Transport[]> {
  const envois = await sql<EnvoiBrut[]>`
    SELECT ${ENVOI_COLONNES(sql)}
      FROM envoi e
     WHERE (EXISTS (SELECT 1 FROM envoi_document d WHERE d.idenvoi = e.id) OR EXISTS (SELECT 1 FROM envoi_colis c WHERE c.idenvoi = e.id))
       AND (e.cree_le >= now() - make_interval(days => ${jours}::int)
            OR NOT EXISTS (SELECT 1 FROM envoi_evenement v WHERE v.idenvoi = e.id AND v.type = 'livre' AND v.annule_le IS NULL))
     ORDER BY e.id DESC`
  return lireTransports(sql, envois, maintenantParis())
}

/** The transports of these envois (those carrying something), whatever their
 *  age: an invoice names old ones (lib/expe-factures.ts). */
export async function lireTransportsDe(ids: readonly number[], sql: Sql = mpsPg()): Promise<Transport[]> {
  if (ids.length === 0) return []
  const envois = await sql<EnvoiBrut[]>`SELECT ${ENVOI_COLONNES(sql)} FROM envoi e WHERE e.id IN ${sql([...new Set(ids)])}`
  return lireTransports(sql, envois, maintenantParis())
}

/** One transport, or null when the envoi carries nothing. */
export async function lireTransport(idenvoi: number, sql: Sql = mpsPg()): Promise<Transport | null> {
  const envois = await sql<EnvoiBrut[]>`SELECT ${ENVOI_COLONNES(sql)} FROM envoi e WHERE e.id = ${idenvoi}`
  return (await lireTransports(sql, envois, maintenantParis()))[0] ?? null
}

// ── Writing ──────────────────────────────────────────────

export type CodeRefus =
  | 'transport_introuvable' | 'document_introuvable' | 'document_bloque' | 'bon_vide' | 'trajets_differents' | 'deja_dans_transport'
  | 'transport_engage' | 'transporteur_introuvable' | 'deja_declare' | 'date_invalide' | 'fait_introuvable' | 'fichier_introuvable'
  | 'statut_refuse'

/** A refusal the route turns into an HTTP status and a French message. */
export class RefusTransport extends Error {
  constructor(public code: CodeRefus, message: string) { super(message) }
}

export const STATUT_REFUS: Record<CodeRefus, number> = {
  transport_introuvable: 404,
  document_introuvable: 404,
  fait_introuvable: 404,
  fichier_introuvable: 404,
  transporteur_introuvable: 404,
  document_bloque: 409,
  bon_vide: 409,
  trajets_differents: 409,
  deja_dans_transport: 409,
  transport_engage: 409,
  deja_declare: 409,
  statut_refuse: 409,
  date_invalide: 400,
}

const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)))

export interface RefDocument { type: TypeDoc; id: number }

const corpsCreation = z.object({
  documents: z.array(z.object({ type: z.enum(['avis', 'avis_divers', 'bon_transfert', 'echantillons']), id: z.number().int().positive() })).min(1).max(100),
  idtransporteur: z.number().int().nonnegative().optional(),
  nb_racks: z.number().int().nonnegative().max(200).nullable().optional(),
})

export interface Creation {
  documents: RefDocument[]
  /** 0 / absent: chosen later. Written on the documents. */
  idtransporteur?: number
  /** null / absent: not counted yet (« en préparation »). */
  nb_racks?: number | null
}

/** The body of POST /api/expe/envois (each document once), or null. Vincent
 *  2026-11-30: the carrier and the racks are given when the transport is made,
 *  once the goods are packed; both may wait. */
export function lireCreation(body: unknown): Creation | null {
  const p = corpsCreation.safeParse(body)
  if (!p.success) return null
  const vus = new Set<string>()
  const documents = p.data.documents.filter((d) => {
    const cle = `${d.type}-${d.id}`
    if (vus.has(cle)) return false
    vus.add(cle)
    return true
  })
  return { documents, idtransporteur: p.data.idtransporteur, nb_racks: p.data.nb_racks }
}

const idsDe = (docs: readonly RefDocument[], type: TypeDoc) => docs.filter((d) => d.type === type).map((d) => d.id)

/** The documents named, read with what decides whether they travel together. */
export async function lireDocuments(sql: Sql, docs: readonly RefDocument[]): Promise<DocLu[]> {
  const avis = idsDe(docs, 'avis')
  const divers = idsDe(docs, 'avis_divers')
  const bons = idsDe(docs, 'bon_transfert')
  const echantillons = idsDe(docs, 'echantillons')
  const [a, b, e] = await Promise.all([
    avis.length + divers.length === 0 ? Promise.resolve([]) : lireAvis(
      avis.length ? sql`e.idexpedition IN ${sql(avis)}` : sql`false`,
      divers.length ? sql`d.idexpedition_divers IN ${sql(divers)}` : sql`false`,
    ),
    bons.length === 0 ? Promise.resolve([]) : lireBons(sql, sql`b.idbon_transfert IN ${sql(bons)}`),
    echantillons.length === 0 ? Promise.resolve([]) : lireEchantillonsDocs(sql, sql`pe.id IN ${sql(echantillons)}`),
  ])
  return [...a, ...b, ...e]
}

/** Make a transport of documents that travel together: same place, same
 *  delivery address, none already in a transport. */
export async function creerTransport(c: Creation, par: Auteur, sql: Sql = mpsPg()): Promise<{ idenvoi: number }> {
  const refs = c.documents
  const idenvoi = await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const docs = await lireDocuments(tx, refs)
    if (docs.length !== refs.length) throw new RefusTransport('document_introuvable', 'Un de ces documents n’existe plus. Actualisez la liste.')
    if (docs.some((d) => d.idenvoi != null)) {
      throw new RefusTransport('deja_dans_transport', 'Un de ces documents est déjà dans un transport. Actualisez la liste.')
    }
    const bloque = docs.map(blocage).find(Boolean)
    if (bloque) throw new RefusTransport('document_bloque', bloque)
    if (docs.some((d) => d.type === 'bon_transfert' && d.nb_rouleaux === 0)) throw new RefusTransport('bon_vide', 'Un de ces bons ne porte aucun rouleau.')
    if (new Set(docs.map(trajetDe)).size > 1) {
      throw new RefusTransport('trajets_differents', 'Ces documents ne partent pas du même lieu vers la même adresse : ils ne peuvent pas voyager ensemble.')
    }
    const [cree] = await tx<{ id: number }[]>`
      INSERT INTO envoi (cree_par_id, cree_par, modifie_par_id, modifie_par)
      VALUES (${par.id}, ${par.nom}, ${par.id}, ${par.nom})
      RETURNING id`
    const idenvoi = Number(cree.id)
    for (const d of docs) {
      await tx`INSERT INTO envoi_document (idenvoi, type_doc, iddocument) VALUES (${idenvoi}, ${d.type}, ${d.id})`
    }
    return idenvoi
  }) as number
  // What was given with it, through the one writer of a transport (the same
  // checks, the carrier on the documents).
  const modif: ModifTransport = {}
  if (c.idtransporteur && c.idtransporteur > 0) modif.idtransporteur = c.idtransporteur
  if (c.nb_racks != null) modif.nb_racks = c.nb_racks
  // Samples are one parcel: packed when they are sent, « Sans rack ».
  else if (refs.every((d) => d.type === 'echantillons')) modif.nb_racks = 0
  if (Object.keys(modif).length > 0) await modifierTransport(idenvoi, modif, par, sql)
  return { idenvoi }
}

async function documentsDe(tx: Sql, idenvoi: number): Promise<RefDocument[]> {
  const docs = await tx<{ type_doc: TypeDoc; iddocument: number }[]>`
    SELECT type_doc, iddocument FROM envoi_document WHERE idenvoi = ${idenvoi}`
  if (docs.length === 0) {
    // A free parcel carries no document.
    const [colis] = await tx`SELECT 1 FROM envoi_colis WHERE idenvoi = ${idenvoi}`
    if (colis) return []
    throw new RefusTransport('transport_introuvable', 'Ce transport n’existe plus. Actualisez la liste.')
  }
  return docs.map((d) => ({ type: d.type_doc, id: Number(d.iddocument) }))
}

async function estEngage(tx: Sql, idenvoi: number): Promise<boolean> {
  const faits = await tx`
    SELECT 1 FROM envoi_evenement
     WHERE idenvoi = ${idenvoi} AND annule_le IS NULL AND type IN ('enlevement_demande', 'parti', 'livre') LIMIT 1`
  return faits.length > 0
}

/** Undo a transport nobody asked a pickup for: its documents go back to « à
 *  expédier ». Nothing of a document is touched. */
export async function defaireTransport(idenvoi: number, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await documentsDe(tx, idenvoi)
    if (await estEngage(tx, idenvoi)) {
      throw new RefusTransport('transport_engage', 'L’enlèvement de ce transport a déjà été demandé : il ne peut plus être défait.')
    }
    await tx`DELETE FROM envoi WHERE id = ${idenvoi}`
  })
}

export interface ModifTransport {
  /** null = not counted (yet). */
  nb_racks?: number | null
  /** 0 = no carrier. Written on the documents. */
  idtransporteur?: number
  numero_suivi?: string
  recepisse?: string
  /** A web address, '' = none (lib/expe-lien-suivi.ts). */
  lien_suivi?: string
  /** Free text, '' = none. */
  commentaire?: string
  enlevement_prevu?: string | null
  livraison_prevue?: string | null
  /** kg, the loaded racks weighed; null = not weighed (yet). */
  poids_pese?: number | null
  /** € HT agreed; null = none. */
  prix_convenu?: number | null
  /** The offer kept (envoi_offre.id of this transport); null = none. Only
   *  through retenirOffre: it checks the offer and fills the rest. */
  idoffre_retenue?: number | null
}

const corpsModif = z.object({
  nb_racks: z.number().int().nonnegative().max(200).nullable().optional(),
  idtransporteur: z.number().int().nonnegative().optional(),
  numero_suivi: z.string().max(400).optional(),
  recepisse: z.string().max(200).optional(),
  lien_suivi: z.string().max(1000).optional(),
  commentaire: z.string().max(4000).optional(),
  enlevement_prevu: jour.nullable().optional(),
  livraison_prevue: jour.nullable().optional(),
  poids_pese: z.number().positive().max(100_000).nullable().optional(),
  prix_convenu: z.number().nonnegative().max(1_000_000).nullable().optional(),
})

/** The body of PUT /api/expe/envois/:id, or null. A body that names no field
 *  is not a modification. */
export function lireModifTransport(body: unknown): ModifTransport | null {
  const p = corpsModif.safeParse(body)
  if (!p.success) return null
  const d = p.data
  if (Object.values(d).every((v) => v === undefined)) return null
  const out: ModifTransport = { ...d }
  if (d.prix_convenu != null) out.prix_convenu = Math.round(d.prix_convenu * 100) / 100
  if (d.numero_suivi !== undefined) {
    out.numero_suivi = d.numero_suivi.replace(/\s+/g, ' ').trim()
    if (out.numero_suivi.length > 200) return null
  }
  if (d.recepisse !== undefined) {
    out.recepisse = d.recepisse.replace(/\s+/g, ' ').trim()
    if (out.recepisse.length > 60) return null
  }
  if (d.lien_suivi !== undefined) {
    const lien = lireLien(d.lien_suivi)
    if (lien === null) return null
    out.lien_suivi = lien
  }
  // Lines kept (a note can be a short list), blanks at the ends and runs of
  // empty lines dropped.
  if (d.commentaire !== undefined) out.commentaire = d.commentaire.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
  return out
}

/** Write what a person knows of a transport. The carrier goes on its
 *  documents (expedition / expedition_divers / bon_transfert.idtransporteur):
 *  ETM prints it from there. An invoiced avis too: no invoice reads it. */
export async function modifierTransport(idenvoi: number, m: ModifTransport, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const docs = await documentsDe(tx, idenvoi)
    const avant = await etatModifiable(tx, idenvoi, docs)
    const apres: EtatModifiable = {
      ...avant,
      ...(m.nb_racks !== undefined && { nb_racks: m.nb_racks }),
      ...(m.numero_suivi !== undefined && { numero_suivi: m.numero_suivi }),
      ...(m.recepisse !== undefined && { recepisse: m.recepisse }),
      ...(m.lien_suivi !== undefined && { lien_suivi: m.lien_suivi }),
      ...(m.commentaire !== undefined && { commentaire: m.commentaire }),
      ...(m.enlevement_prevu !== undefined && { enlevement_prevu: m.enlevement_prevu }),
      ...(m.livraison_prevue !== undefined && { livraison_prevue: m.livraison_prevue }),
      ...(m.poids_pese !== undefined && { poids_pese: m.poids_pese == null ? null : Math.round(m.poids_pese * 10) / 10 }),
      ...(m.prix_convenu !== undefined && { prix_convenu: m.prix_convenu }),
    }
    if (m.idoffre_retenue !== undefined) apres.offre_retenue = m.idoffre_retenue ? await libelleOffre(tx, idenvoi, m.idoffre_retenue) : ''
    if (m.idtransporteur !== undefined) {
      if (m.idtransporteur > 0) {
        const [connu] = await tx<{ nom: string | null }[]>`SELECT nom::text AS nom FROM transporteur WHERE idtransporteur = ${m.idtransporteur}`
        if (!connu) throw new RefusTransport('transporteur_introuvable', 'Ce transporteur n’existe plus.')
        apres.transporteur = txt(connu.nom)
      } else {
        apres.transporteur = ''
      }
      const avis = idsDe(docs, 'avis')
      const divers = idsDe(docs, 'avis_divers')
      const bons = idsDe(docs, 'bon_transfert')
      if (avis.length) await tx`UPDATE expedition SET idtransporteur = ${m.idtransporteur} WHERE idsociete = 1 AND idexpedition IN ${tx(avis)}`
      if (divers.length) await tx`UPDATE expedition_divers SET idtransporteur = ${m.idtransporteur} WHERE idexpedition_divers IN ${tx(divers)}`
      if (bons.length) await tx`UPDATE bon_transfert SET idtransporteur = ${m.idtransporteur} WHERE idbon_transfert IN ${tx(bons)}`
      const echantillons = idsDe(docs, 'echantillons')
      if (echantillons.length) await tx`UPDATE prospect_echantillons SET idtransporteur = ${m.idtransporteur} WHERE id IN ${tx(echantillons)}`
      if (docs.length === 0) await tx`UPDATE envoi_colis SET idtransporteur = ${m.idtransporteur} WHERE idenvoi = ${idenvoi}`
    }
    if (m.nb_racks !== undefined) await tx`UPDATE envoi SET nb_racks = ${m.nb_racks} WHERE id = ${idenvoi}`
    if (m.numero_suivi !== undefined) await tx`UPDATE envoi SET numero_suivi = ${m.numero_suivi} WHERE id = ${idenvoi}`
    if (m.recepisse !== undefined) await tx`UPDATE envoi SET recepisse = ${m.recepisse} WHERE id = ${idenvoi}`
    if (m.lien_suivi !== undefined) await tx`UPDATE envoi SET lien_suivi = ${m.lien_suivi} WHERE id = ${idenvoi}`
    if (m.commentaire !== undefined) await tx`UPDATE envoi SET commentaire = ${m.commentaire} WHERE id = ${idenvoi}`
    if (m.enlevement_prevu !== undefined) await tx`UPDATE envoi SET enlevement_prevu = ${m.enlevement_prevu}::date WHERE id = ${idenvoi}`
    if (m.livraison_prevue !== undefined) await tx`UPDATE envoi SET livraison_prevue = ${m.livraison_prevue}::date WHERE id = ${idenvoi}`
    if (m.poids_pese !== undefined) await tx`UPDATE envoi SET poids_pese = ${apres.poids_pese} WHERE id = ${idenvoi}`
    if (m.prix_convenu !== undefined) await tx`UPDATE envoi SET prix_convenu = ${m.prix_convenu} WHERE id = ${idenvoi}`
    if (m.idoffre_retenue !== undefined) await tx`UPDATE envoi SET idoffre_retenue = ${m.idoffre_retenue} WHERE id = ${idenvoi}`
    await tx`UPDATE envoi SET modifie_le = now(), modifie_par_id = ${par.id}, modifie_par = ${par.nom} WHERE id = ${idenvoi}`
    // The journal keeps what changed, field by field (tab « Journal »).
    const changements = changementsTransport(avant, apres)
    if (changements.length > 0) await journaliser(tx, idenvoi, 'modifie', { changements }, par)
    await reporterSurProspects(tx, idenvoi)
  })
}

/** Rewrite a free parcel's own fields (place, receiver, address, content),
 *  journaled like every field of a transport. */
export async function modifierColisTransport(idenvoi: number, s: SaisieColis, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const changements = await modifierColis(tx, idenvoi, s)
    if (changements === null) throw new RefusTransport('transport_introuvable', 'Ce colis n’existe plus, ou son lieu de départ. Actualisez la liste.')
    if (changements.length === 0) return
    await tx`UPDATE envoi SET modifie_le = now(), modifie_par_id = ${par.id}, modifie_par = ${par.nom} WHERE id = ${idenvoi}`
    await journaliser(tx, idenvoi, 'modifie', { changements }, par)
  })
}

/** What the journal compares a modification against: the envoi's own fields
 *  and the carrier its documents name (« plusieurs » when they differ). */
async function etatModifiable(tx: Sql, idenvoi: number, docs: readonly RefDocument[]): Promise<EtatModifiable> {
  const [e] = await tx<{ nb_racks: number | null; numero_suivi: string | null; recepisse: string | null; lien_suivi: string | null; commentaire: string | null; enlevement_prevu: string | null; livraison_prevue: string | null; poids_pese: number | null; prix_convenu: number | null; idoffre_retenue: number | null }[]>`
    SELECT nb_racks, numero_suivi, recepisse, lien_suivi, commentaire, enlevement_prevu::text AS enlevement_prevu, livraison_prevue::text AS livraison_prevue,
           poids_pese::float8 AS poids_pese, prix_convenu::float8 AS prix_convenu, idoffre_retenue
      FROM envoi WHERE id = ${idenvoi}`
  const avis = idsDe(docs, 'avis')
  const divers = idsDe(docs, 'avis_divers')
  const bons = idsDe(docs, 'bon_transfert')
  const ids = new Set<number>()
  const lire = async (rows: Promise<{ id: number | null }[]>) => { for (const r of await rows) ids.add(num(r.id)) }
  if (avis.length) await lire(tx`SELECT idtransporteur AS id FROM expedition WHERE idsociete = 1 AND idexpedition IN ${tx(avis)}`)
  if (divers.length) await lire(tx`SELECT idtransporteur AS id FROM expedition_divers WHERE idexpedition_divers IN ${tx(divers)}`)
  if (bons.length) await lire(tx`SELECT idtransporteur AS id FROM bon_transfert WHERE idbon_transfert IN ${tx(bons)}`)
  const echantillons = idsDe(docs, 'echantillons')
  if (echantillons.length) await lire(tx`SELECT idtransporteur AS id FROM prospect_echantillons WHERE id IN ${tx(echantillons)}`)
  if (docs.length === 0) await lire(tx`SELECT idtransporteur AS id FROM envoi_colis WHERE idenvoi = ${idenvoi}`)
  let transporteur = ''
  if (ids.size > 1) transporteur = 'plusieurs'
  else if (ids.size === 1 && [...ids][0] > 0) {
    const [r] = await tx<{ nom: string | null }[]>`SELECT nom::text AS nom FROM transporteur WHERE idtransporteur = ${[...ids][0]}`
    transporteur = txt(r?.nom)
  }
  return {
    transporteur,
    nb_racks: racksLus(e?.nb_racks),
    numero_suivi: txt(e?.numero_suivi),
    recepisse: txt(e?.recepisse),
    lien_suivi: txt(e?.lien_suivi),
    enlevement_prevu: e?.enlevement_prevu ?? null,
    livraison_prevue: e?.livraison_prevue ?? null,
    poids_pese: e?.poids_pese != null ? num(e.poids_pese) : null,
    prix_convenu: e?.prix_convenu != null ? num(e.prix_convenu) : null,
    offre_retenue: e?.idoffre_retenue ? await libelleOffre(tx, idenvoi, Number(e.idoffre_retenue)) : '',
    commentaire: txt(e?.commentaire),
  }
}

/** « BTL, Express, 155 € HT »: an offer as the journal names it. */
async function libelleOffre(tx: Sql, idenvoi: number, idoffre: number): Promise<string> {
  const [o] = await tx<{ transporteur: string; libelle: string; prix_ht: number | null; gasoil_compris: boolean }[]>`
    SELECT c.transporteur, o.libelle, o.prix_ht::float8 AS prix_ht, o.gasoil_compris
      FROM envoi_offre o JOIN envoi_cotation c ON c.id = o.idcotation
     WHERE o.id = ${idoffre} AND c.idenvoi = ${idenvoi}`
  if (!o) return ''
  return [txt(o.transporteur), txt(o.libelle), libellePrix(o.prix_ht == null ? null : num(o.prix_ht), o.gasoil_compris)].filter(Boolean).join(', ')
}

/** Keep an offer: its carrier goes on the documents, its price is the price
 *  agreed, its dates (when it gave some) the pickup and delivery days. null:
 *  keep none any more (the carrier and the dates stay, the price goes).
 *  Refused once the pickup was asked: the carrier already has its order. */
export async function retenirOffre(idenvoi: number, idoffre: number | null, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  if (await estEngage(sql, idenvoi)) {
    throw new RefusTransport('transport_engage', 'L’enlèvement de ce transport a déjà été demandé : l’offre ne peut plus changer.')
  }
  if (idoffre == null) {
    await modifierTransport(idenvoi, { idoffre_retenue: null, prix_convenu: null }, par, sql)
    return
  }
  const o = await offreARetenir(idenvoi, idoffre, sql)
  await modifierTransport(idenvoi, {
    idoffre_retenue: o.idoffre,
    idtransporteur: o.idtransporteur,
    prix_convenu: o.prix_ht,
    ...(o.enlevement_propose && { enlevement_prevu: o.enlevement_propose }),
    ...(o.livraison_proposee && { livraison_prevue: o.livraison_proposee }),
  }, par, sql)
}

async function journaliser(tx: Sql, idenvoi: number, action: LigneJournalBrut['action'], detail: Record<string, unknown>, par: Auteur): Promise<void> {
  await tx`
    INSERT INTO envoi_journal (idenvoi, action, detail, cree_par_id, cree_par)
    VALUES (${idenvoi}, ${action}, ${tx.json(detail as Parameters<Sql['json']>[0])}, ${par.id}, ${par.nom})`
}

// ── Files (tab « Documents ») ────────────────────────────

/** A file dropped on a transport, without its bytes. */
export interface FichierTransport {
  id: number
  nom: string
  type_mime: string
  taille: number
  /** 'YYYY-MM-DD HH:MM:SS' (Europe/Paris). */
  cree_le: string
  par: string
}

/** 25 MB: a scanned CMR or a phone photo, never a video. */
export const TAILLE_MAX_FICHIER = 25 * 1024 * 1024

export async function listerFichiers(idenvoi: number, sql: Sql = mpsPg()): Promise<FichierTransport[]> {
  const rows = await sql<(FichierTransport & { par: string | null })[]>`
    SELECT id, nom, type_mime, taille,
           to_char(cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS cree_le, cree_par AS par
      FROM envoi_fichier
     WHERE idenvoi = ${idenvoi} AND supprime_le IS NULL
     ORDER BY cree_le DESC, id DESC`
  return rows.map((r) => ({ ...r, id: Number(r.id), taille: num(r.taille), par: txt(r.par) }))
}

/** Add a file to a transport, at any step: a signed CMR comes back after the
 *  delivery. The journal says so. */
export async function ajouterFichier(
  idenvoi: number, f: { nom: string; type_mime: string; contenu: Buffer }, par: Auteur, sql: Sql = mpsPg(),
): Promise<FichierTransport> {
  return await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await documentsDe(tx, idenvoi)
    const nom = f.nom.replace(/\s+/g, ' ').trim().slice(0, 250) || 'Document'
    const [row] = await tx<{ id: number; cree_le: string }[]>`
      INSERT INTO envoi_fichier (idenvoi, nom, type_mime, taille, contenu, cree_par_id, cree_par)
      VALUES (${idenvoi}, ${nom}, ${f.type_mime || 'application/octet-stream'}, ${f.contenu.length}, ${f.contenu}, ${par.id}, ${par.nom})
      RETURNING id, to_char(cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS cree_le`
    await journaliser(tx, idenvoi, 'fichier_ajoute', { nom, idfichier: Number(row.id) }, par)
    return { id: Number(row.id), nom, type_mime: f.type_mime, taille: f.contenu.length, cree_le: row.cree_le, par: par.nom }
  }) as FichierTransport
}

/** The bytes of one file, or null. */
export async function lireFichier(
  idenvoi: number, idfichier: number, sql: Sql = mpsPg(),
): Promise<{ nom: string; type_mime: string; contenu: Buffer } | null> {
  const [row] = await sql<{ nom: string; type_mime: string; contenu: Buffer }[]>`
    SELECT nom, type_mime, contenu FROM envoi_fichier
     WHERE id = ${idfichier} AND idenvoi = ${idenvoi} AND supprime_le IS NULL`
  return row ?? null
}

/** Remove a file from a transport. The row stays (supprime_le). */
export async function supprimerFichier(idenvoi: number, idfichier: number, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const [row] = await tx<{ nom: string }[]>`
      UPDATE envoi_fichier SET supprime_le = now(), supprime_par_id = ${par.id}, supprime_par = ${par.nom}
       WHERE id = ${idfichier} AND idenvoi = ${idenvoi} AND supprime_le IS NULL
       RETURNING nom`
    if (!row) throw new RefusTransport('fichier_introuvable', 'Ce document n’existe plus. Actualisez la liste.')
    await journaliser(tx, idenvoi, 'fichier_supprime', { nom: row.nom, idfichier }, par)
  })
}

const corpsFait = z.object({ type: z.enum(['parti', 'livre']), date: jour })

/** The body of POST /api/expe/envois/:id/faits, or null. */
export function lireFait(body: unknown): { type: 'parti' | 'livre'; date: string } | null {
  const p = corpsFait.safeParse(body)
  return p.success ? p.data : null
}

/** A person declares the truck gone, or the goods delivered, on a given day
 *  (never a day to come). Each is declared once. */
export async function declarerFait(
  idenvoi: number, fait: { type: 'parti' | 'livre'; date: string }, par: Auteur, sql: Sql = mpsPg(), aujourdHui = aujourdHuiParis(),
): Promise<void> {
  if (fait.date > aujourdHui) throw new RefusTransport('date_invalide', 'Cette date n’est pas encore arrivée.')
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await documentsDe(tx, idenvoi)
    const deja = await tx`
      SELECT 1 FROM envoi_evenement WHERE idenvoi = ${idenvoi} AND type = ${fait.type} AND annule_le IS NULL LIMIT 1`
    if (deja.length > 0) {
      throw new RefusTransport('deja_declare', fait.type === 'parti' ? 'Ce transport est déjà déclaré parti.' : 'Ce transport est déjà déclaré livré.')
    }
    await tx`
      INSERT INTO envoi_evenement (idenvoi, type, date_fait, cree_par_id, cree_par)
      VALUES (${idenvoi}, ${fait.type}, ${fait.date}::date, ${par.id}, ${par.nom})`
    await reporterSurProspects(tx, idenvoi)
  })
}

const corpsStatut = z.object({
  statut: z.enum(['en_preparation', 'pret_a_partir', 'depart_demande', 'en_transit', 'livre']),
  date: jour.nullish(),
  /** With « parti »: the delivery day the carrier gives, to come or not
   *  (Vincent 2026-12-09); it becomes the transport's planned delivery. */
  livraison_prevue: jour.nullish(),
})

/** The body of PUT /api/expe/envois/:id/statut, or null. */
export function lireStatut(body: unknown): { statut: StatutTransport; date: string | null; livraison_prevue?: string | null } | null {
  const p = corpsStatut.safeParse(body)
  return p.success ? { statut: p.data.statut, date: p.data.date ?? null, livraison_prevue: p.data.livraison_prevue ?? null } : null
}

/** A person chooses the status of a transport (the pill « Changer »): what
 *  `changementsStatut` says of that choice is written in one go. `date` is
 *  the day of the fact to declare, never a day to come; except a pickup
 *  announced by a place that books its own (MATEL): `date` is then the
 *  pickup day it gave, to come or not (Vincent 2026-12-09). The fact is dated
 *  the day it was learnt (that day at the latest), and the day becomes the
 *  transport's « Enlèvement prévu », journaled. */
export async function changerStatut(
  idenvoi: number, vers: { statut: StatutTransport; date: string | null; livraison_prevue?: string | null }, par: Auteur, sql: Sql = mpsPg(), aujourdHui = aujourdHuiParis(),
): Promise<void> {
  // A place that books its own pickups announced it: the fact says who.
  const avant = await lireTransport(idenvoi, sql)
  const annoncePar = avant?.enlevement_par_lieu ? avant.lieu.nom : null
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await documentsDe(tx, idenvoi)
    // The plan is read from the facts: one change at a time on a transport.
    const [envoi] = await tx<{ nb_racks: number | null }[]>`SELECT nb_racks FROM envoi WHERE id = ${idenvoi} FOR UPDATE`
    const lus = await tx<{ id: number; type: TypeFait; date: string; sans_mail: boolean }[]>`
      SELECT id, type, date_fait::text AS date, COALESCE(detail->>'sans_mail', '') = 'true' AS sans_mail
        FROM envoi_evenement WHERE idenvoi = ${idenvoi} AND annule_le IS NULL ORDER BY cree_le, id`
    const faits = lus.map((f) => ({ id: Number(f.id), type: f.type, date: f.date, sans_mail: f.sans_mail }))
    const nbRacks = racksLus(envoi?.nb_racks)
    const parLieu = avant?.enlevement_par_lieu === true
    const statut = statutTransport({ nb_racks: nbRacks, faits, enlevement_par_lieu: parLieu })
    // Already there (a second click, another session): nothing to write.
    if (vers.statut === statut) return
    const plan = changementsStatut({ statut, nb_racks: nbRacks, faits, enlevement_par_lieu: parLieu }).find((c) => c.statut === vers.statut)
    if (!plan) return
    if (plan.bloque) throw new RefusTransport('statut_refuse', plan.bloque)
    if (plan.declare && !vers.date) throw new RefusTransport('date_invalide', 'Indiquez le jour.')
    const annonce = plan.declare === 'enlevement_demande' && annoncePar !== null
    if (plan.declare && !annonce && vers.date && vers.date > aujourdHui) throw new RefusTransport('date_invalide', 'Cette date n’est pas encore arrivée.')
    if (plan.annule.length > 0) {
      await tx`
        UPDATE envoi_evenement SET annule_le = now(), annule_par_id = ${par.id}, annule_par = ${par.nom}
         WHERE idenvoi = ${idenvoi} AND annule_le IS NULL AND id IN ${tx(plan.annule.map((f) => f.id))}`
    }
    if (plan.declare) {
      await tx`
        INSERT INTO envoi_evenement (idenvoi, type, date_fait, detail, cree_par_id, cree_par)
        VALUES (${idenvoi}, ${plan.declare}, ${annonce && vers.date! > aujourdHui ? aujourdHui : vers.date}::date,
                ${plan.declare === 'enlevement_demande'
                  ? tx.json({ sans_mail: true, ...(annonce && { annonce_par: annoncePar, ramasse_le: vers.date }) })
                  : null},
                ${par.id}, ${par.nom})`
    }
    // The day a place announced becomes the planned pickup; the delivery day
    // given at departure the planned delivery. Journaled as a modification.
    const enlevement = annonce && vers.date ? vers.date : null
    const livraison = plan.declare === 'parti' && vers.livraison_prevue ? vers.livraison_prevue : null
    if (enlevement || livraison) {
      const docs = await documentsDe(tx, idenvoi)
      const avantModif = await etatModifiable(tx, idenvoi, docs)
      const apres = {
        ...avantModif,
        ...(enlevement && { enlevement_prevu: enlevement }),
        ...(livraison && { livraison_prevue: livraison }),
      }
      const changements = changementsTransport(avantModif, apres)
      if (changements.length > 0) {
        await tx`
          UPDATE envoi SET enlevement_prevu = ${apres.enlevement_prevu}::date, livraison_prevue = ${apres.livraison_prevue}::date,
                 modifie_le = now(), modifie_par_id = ${par.id}, modifie_par = ${par.nom}
           WHERE id = ${idenvoi}`
        await journaliser(tx, idenvoi, 'modifie', { changements }, par)
      }
    }
    await reporterSurProspects(tx, idenvoi)
  })
}

/** Cancel a departure, a delivery or a pickup request declared by mistake.
 *  The row stays. A mail that was sent cannot be taken back: a request Expe
 *  e-mailed is not cancellable. */
export async function annulerFait(idenvoi: number, idfait: number, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  const fait = await sql`
    UPDATE envoi_evenement SET annule_le = now(), annule_par_id = ${par.id}, annule_par = ${par.nom}
     WHERE id = ${idfait} AND idenvoi = ${idenvoi} AND annule_le IS NULL
       AND (type IN ('parti', 'livre') OR (type = 'enlevement_demande' AND detail->>'sans_mail' = 'true'))
     RETURNING id`
  if (fait.length === 0) throw new RefusTransport('fait_introuvable', 'Ce fait n’existe plus. Actualisez la liste.')
}

/** Record a mail that was sent: the pickup request to the carrier, or the
 *  announcement to whoever receives the goods. `detail` keeps what it said;
 *  `idadresse` in it is how the next request for that address is prefilled. */
export async function enregistrerMail(
  idenvoi: number, type: 'enlevement_demande' | 'destinataire_prevenu', detail: Record<string, unknown>, par: Auteur, sql: Sql = mpsPg(),
): Promise<void> {
  await sql`
    INSERT INTO envoi_evenement (idenvoi, type, detail, cree_par_id, cree_par)
    VALUES (${idenvoi}, ${type}, ${sql.json(detail as Parameters<Sql['json']>[0])}, ${par.id}, ${par.nom})`
}

/** The last pickup request sent for this delivery address: its carrier and
 *  who was in copy, offered for the next truck to the same place. */
export async function derniereDemande(idadresse: number, sql: Sql = mpsPg()): Promise<{ idtransporteur: number; cc: string[] }> {
  const [row] = await sql<{ detail: { cc?: unknown; idtransporteur?: unknown } | null }[]>`
    SELECT detail FROM envoi_evenement
     WHERE type = 'enlevement_demande' AND annule_le IS NULL AND (detail->>'idadresse')::bigint = ${idadresse}
     ORDER BY cree_le DESC LIMIT 1`
  return { idtransporteur: num(row?.detail?.idtransporteur), cc: adresses(row?.detail?.cc) }
}

// ── What ETM's own screen needs to know (routes/transferts.ts) ──

export interface TransportDuBon {
  idenvoi: number
  statut: StatutTransport
  /** A pickup was asked: the bon can no longer change. */
  verrouille: boolean
}

/** The transport a bon de transfert travels in, or null. */
export async function transportDuBon(idbon: number, sql: Sql = mpsPg()): Promise<TransportDuBon | null> {
  const [lien] = await sql<{ idenvoi: number; nb_racks: number | null; par_lieu: boolean }[]>`
    SELECT d.idenvoi, e.nb_racks, coalesce(x.commande_enlevements, false) AS par_lieu
      FROM envoi_document d JOIN envoi e ON e.id = d.idenvoi
      JOIN bon_transfert b ON b.idbon_transfert = d.iddocument
      LEFT JOIN expe_sous_traitant x ON x.idsous_traitant = b.idmagasin_source AND b.idmagasin_source > 0
     WHERE d.type_doc = 'bon_transfert' AND d.iddocument = ${idbon}`
  if (!lien) return null
  const faits = await sql<{ type: TypeFait; date: string }[]>`
    SELECT type, date_fait::text AS date FROM envoi_evenement
     WHERE idenvoi = ${Number(lien.idenvoi)} AND annule_le IS NULL ORDER BY cree_le, id`
  const statut = statutTransport({ nb_racks: lien.nb_racks, faits, enlevement_par_lieu: lien.par_lieu === true })
  return { idenvoi: Number(lien.idenvoi), statut, verrouille: statut !== 'en_preparation' && statut !== 'pret_a_partir' }
}

// Where a bon stands, for Transferts › Rouleaux (Vincent 2026-12-02): ETM shows
// what Expe knows, in two lists « En cours » / « Terminés », and does nothing
// about it — no gesture, no red: the transports are followed in Expe.

/** The step of the bon's transport, or « à faire partir » while no transport
 *  carries it (Expe's first screen). */
export type EtatBon = 'a_faire_partir' | StatutTransport
export type ListeBons = 'en_cours' | 'termines'

export interface SuiviBon {
  etat: EtatBon
  /** Its transport in Expe, null while « à faire partir ». */
  idenvoi: number | null
  /** A pickup was asked: the bon can no longer change. */
  verrouille: boolean
  /** 'YYYY-MM-DD', the day its transport was made in Expe. */
  cree_le: string | null
  /** Counted in Expe once the load is ready; null until then. */
  nb_racks: number | null
  /** 'YYYY-MM-DD', the carrier's own dates; null until typed in Expe. */
  enlevement_prevu: string | null
  livraison_prevue: string | null
  /** 'YYYY-MM-DD': the day the pickup was asked, then the day a person
   *  declared it gone / delivered. */
  demande_le: string | null
  parti_le: string | null
  livre_le: string | null
}

/** null = a bon from before Expe followed the transports: nothing is known
 *  of its trip, and nothing ever will. */
export function etatBon(b: { date: string | null; statut: StatutTransport | null }): EtatBon | null {
  if (b.statut) return b.statut
  return b.date != null && b.date.slice(0, 10) >= TRANSPORTS_DEPUIS ? 'a_faire_partir' : null
}

/** « En cours » until the delivery is declared, as Expe's own two lists; a
 *  bon from before Expe is done. */
export function listeBon(etat: EtatBon | null): ListeBons {
  return etat === null || etat === 'livre' ? 'termines' : 'en_cours'
}

export function suiviBon(b: {
  date: string | null
  idenvoi: number | null
  cree_le: string | null
  nb_racks: number | null
  enlevement_prevu: string | null
  livraison_prevue: string | null
  faits: readonly Pick<Fait, 'type' | 'date'>[]
  enlevement_par_lieu?: boolean
}): SuiviBon | null {
  const dansUnTransport = b.idenvoi != null
  const statut = dansUnTransport ? statutTransport(b) : null
  const etat = etatBon({ date: b.date, statut })
  if (!etat) return null
  return {
    etat,
    idenvoi: b.idenvoi,
    verrouille: statut !== null && statut !== 'en_preparation' && statut !== 'pret_a_partir',
    cree_le: dansUnTransport ? b.cree_le : null,
    nb_racks: dansUnTransport ? racksLus(b.nb_racks) : null,
    enlevement_prevu: dansUnTransport ? b.enlevement_prevu : null,
    livraison_prevue: dansUnTransport ? b.livraison_prevue : null,
    demande_le: dernier(b.faits, 'enlevement_demande')?.date ?? null,
    parti_le: dernier(b.faits, 'parti')?.date ?? null,
    livre_le: dernier(b.faits, 'livre')?.date ?? null,
  }
}

/** Where each of these roll bons stands; a bon from before Expe has no entry. */
export async function suiviDesBons(ids: readonly number[], sql: Sql = mpsPg()): Promise<Map<number, SuiviBon>> {
  const suivis = new Map<number, SuiviBon>()
  if (ids.length === 0) return suivis
  const bons = await sql<{
    id: number; date: string | null; idenvoi: number | null; cree_le: string | null; nb_racks: number | null
    enlevement_prevu: string | null; livraison_prevue: string | null; par_lieu: boolean
  }[]>`
    SELECT b.idbon_transfert AS id, b.date::text AS date, ed.idenvoi, e.nb_racks,
           coalesce(x.commande_enlevements, false) AS par_lieu,
           to_char(e.cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS cree_le,
           e.enlevement_prevu::text AS enlevement_prevu, e.livraison_prevue::text AS livraison_prevue
      FROM bon_transfert b
      LEFT JOIN envoi_document ed ON ed.type_doc = 'bon_transfert' AND ed.iddocument = b.idbon_transfert
      LEFT JOIN envoi e ON e.id = ed.idenvoi
      LEFT JOIN expe_sous_traitant x ON x.idsous_traitant = b.idmagasin_source AND b.idmagasin_source > 0
     WHERE b.idbon_transfert IN ${sql([...ids])}`
  const envois = [...new Set(bons.flatMap((b) => (b.idenvoi != null ? [Number(b.idenvoi)] : [])))]
  const faits = envois.length === 0 ? [] : await sql<{ idenvoi: number; type: TypeFait; date: string }[]>`
    SELECT idenvoi, type, date_fait::text AS date FROM envoi_evenement
     WHERE idenvoi IN ${sql(envois)} AND annule_le IS NULL ORDER BY cree_le, id`
  for (const b of bons) {
    const idenvoi = b.idenvoi != null ? Number(b.idenvoi) : null
    const suivi = suiviBon({
      date: b.date, idenvoi, cree_le: b.cree_le, nb_racks: b.nb_racks,
      enlevement_prevu: b.enlevement_prevu, livraison_prevue: b.livraison_prevue, enlevement_par_lieu: b.par_lieu === true,
      faits: idenvoi === null ? [] : faits.filter((f) => Number(f.idenvoi) === idenvoi),
    })
    if (suivi) suivis.set(Number(b.id), suivi)
  }
  return suivis
}

/** The roll bons of the list « En cours », newest first. ⚠️ The SQL twin of
 *  `listeBon(etatBon(…))`: « à faire partir » is `listerAFairePartir`'s own
 *  filter, « not delivered » the first line of `statutTransport`. Change them
 *  together. */
export async function bonsEnCours(sql: Sql = mpsPg()): Promise<number[]> {
  const rows = await sql<{ id: number }[]>`
    SELECT b.idbon_transfert AS id
      FROM bon_transfert b
      LEFT JOIN envoi_document ed ON ed.type_doc = 'bon_transfert' AND ed.iddocument = b.idbon_transfert
     WHERE b.type_matiere = 1
       AND CASE WHEN ed.idenvoi IS NULL THEN b.date >= ${TRANSPORTS_DEPUIS}::date
                ELSE NOT EXISTS (SELECT 1 FROM envoi_evenement v
                                  WHERE v.idenvoi = ed.idenvoi AND v.type = 'livre' AND v.annule_le IS NULL) END
     ORDER BY b.idbon_transfert DESC`
  return rows.map((r) => Number(r.id))
}

// What the CUSTOMER may know of the trip of its avis (espace client, Vincent
// 2026-12-14: an order read « expédiée » then « soldée », with nothing in
// between). Only what a person declared: gone, delivered (decided the same
// day: yes, though Laetitia declares it by hand), the number the carrier
// knows the shipment by and the link to its tracking. Never the delivery day
// the carrier announced (decided the same day: the customer would read it as
// our promise), nor the racks, the weight weighed, the price, the comment,
// the journal. Read by lib/espace-commandes.ts.

export interface SuiviAvis {
  /** How far a declared fact takes it; null while nothing says it left. */
  etape: 'en_transit' | 'livre' | null
  /** 'YYYY-MM-DD': the day a person declared it gone / delivered. */
  parti_le: string | null
  livre_le: string | null
  /** The number the carrier knows it by ('' when none), lib/expe-lien-suivi.ts. */
  numero: string
  /** The link to the carrier's tracking ('' when none). */
  lien: string
}

/** Pure. The step is `statutTransport`'s: a delivery declared without a
 *  departure is still a delivery. */
export function suiviAvis(a: {
  numero_suivi: string | null
  recepisse: string | null
  lien_suivi: string | null
  /** The tracking link of the avis's carrier, when it has one. */
  modele?: string | null
  faits: readonly Pick<Fait, 'type' | 'date'>[]
}): SuiviAvis {
  const statut = statutTransport({ nb_racks: null, faits: a.faits })
  const numero = numeroPublic(a.numero_suivi, a.recepisse)
  return {
    etape: statut === 'livre' || statut === 'en_transit' ? statut : null,
    parti_le: dernier(a.faits, 'parti')?.date ?? null,
    livre_le: dernier(a.faits, 'livre')?.date ?? null,
    numero,
    lien: lienSuivi({ lien: a.lien_suivi, modele: a.modele, numero }),
  }
}

export const cleAvis = (type: 'avis' | 'avis_divers', id: number): string => `${type}:${id}`

/** Where each of these avis (ETM's) and avis divers stands, by `cleAvis`. An
 *  avis no transport carries has no entry: Expe knows nothing of it. */
export async function suiviDesAvis(avis: readonly number[], divers: readonly number[], sql: Sql = mpsPg()): Promise<Map<string, SuiviAvis>> {
  const suivis = new Map<string, SuiviAvis>()
  interface Ligne { id: number; idenvoi: number; numero_suivi: string | null; recepisse: string | null; lien_suivi: string | null; idtransporteur: number | null }
  const [lAvis, lDivers] = await Promise.all([
    avis.length === 0 ? [] as Ligne[] : sql<Ligne[]>`
      SELECT ed.iddocument AS id, ed.idenvoi, e.numero_suivi, e.recepisse, e.lien_suivi, x.idtransporteur
        FROM envoi_document ed JOIN envoi e ON e.id = ed.idenvoi
        LEFT JOIN expedition x ON x.idexpedition = ed.iddocument AND x.idsociete = 1
       WHERE ed.type_doc = 'avis' AND ed.iddocument IN ${sql([...new Set(avis)])}`,
    divers.length === 0 ? [] as Ligne[] : sql<Ligne[]>`
      SELECT ed.iddocument AS id, ed.idenvoi, e.numero_suivi, e.recepisse, e.lien_suivi, x.idtransporteur
        FROM envoi_document ed JOIN envoi e ON e.id = ed.idenvoi
        LEFT JOIN expedition_divers x ON x.idexpedition_divers = ed.iddocument
       WHERE ed.type_doc = 'avis_divers' AND ed.iddocument IN ${sql([...new Set(divers)])}`,
  ])
  const lignes = [...lAvis.map((l) => ({ ...l, type: 'avis' as const })), ...lDivers.map((l) => ({ ...l, type: 'avis_divers' as const }))]
  if (lignes.length === 0) return suivis
  const envois = [...new Set(lignes.map((l) => Number(l.idenvoi)))]
  const [faits, modeles] = await Promise.all([
    sql<{ idenvoi: number; type: TypeFait; date: string }[]>`
      SELECT idenvoi, type, date_fait::text AS date FROM envoi_evenement
       WHERE idenvoi IN ${sql(envois)} AND annule_le IS NULL ORDER BY cree_le, id`,
    modelesSuivi(sql, lignes.map((l) => Number(l.idtransporteur) || 0)),
  ])
  for (const l of lignes) {
    suivis.set(cleAvis(l.type, Number(l.id)), suiviAvis({
      numero_suivi: l.numero_suivi, recepisse: l.recepisse, lien_suivi: l.lien_suivi,
      modele: modeles.get(Number(l.idtransporteur) || 0),
      faits: faits.filter((f) => Number(f.idenvoi) === Number(l.idenvoi)),
    }))
  }
  return suivis
}

export const BON_VERROUILLE ='L’enlèvement de ce bon a été demandé au transporteur (Expe) : il ne peut plus être modifié. Voyez avec la personne qui suit les transports.'

/** A bon deleted in ETM leaves its transport; a transport left without a
 *  document disappears with it. Only for a bon that is not locked. */
export async function oublierBon(idbon: number, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const liens = await tx<{ idenvoi: number }[]>`
      DELETE FROM envoi_document WHERE type_doc = 'bon_transfert' AND iddocument = ${idbon} RETURNING idenvoi`
    for (const l of liens) {
      await tx`DELETE FROM envoi e WHERE e.id = ${Number(l.idenvoi)} AND NOT EXISTS (SELECT 1 FROM envoi_document d WHERE d.idenvoi = e.id)`
    }
  })
}
