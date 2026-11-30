// Expe: the transfers (repo expe, docs/plan.md step 2). Vincent 2026-11-30,
// first flow only: the rolls the factory sends to MATEL.
//
// The bon de transfert keeps being made in ETM (Transferts › Rouleaux). What
// Expe adds is the truck: which bons leave together, in how many racks, the
// pickup asked to the carrier, the dates it answers, the departure and the
// delivery.
//
// Measured on 12 months (dev copy of production, 2026-11-30): 381 bons factory
// → MATEL on 72 days, about 5 bons and 2 tonnes per pickup. A bon carries ONE
// reference (373 of 373), so a truck is several bons, and sometimes the bons
// of two days: nothing in the data says which travel together. Unlike the avis
// (lib/expe-transports.ts, a computed grouping), a transfer transport is
// therefore MADE by a person: an envoi (lib/expe-envoi.ts) and its bons.
//
// THE STATUS IS COMPUTED from dated facts, never stored (docs/plan.md §3),
// on the five steps of the avis:
//   en_preparation   the transport exists, the racks are not counted yet
//   pret_a_partir    the number of racks is known: the goods are packed
//   depart_demande   the pickup request was e-mailed to the carrier
//   en_transit       a person declared the truck gone
//   livre            a person confirmed the delivery
// A bon in no transport is not a status of a transport: it is « à organiser ».
//
// RED AND AMBER (one rule for every Malterre app): red = Malterre must act
// now, amber = Malterre could act now, neutral = someone else works in normal
// time. No threshold is invented here: the two dates a red is read from are
// the carrier's own answer to the request. `actionTransfert` below is the one
// place that decides, and it always names the gesture.

import type { Sql } from 'postgres'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'
import { MATEL_IDSOUS_TRAITANT } from './pricing-sst.js'
import { destinationDe, lieuDe, type Destination, type LieuDepart } from './expe-departs.js'
import type { AdresseEnlevement } from './expe-transports.js'
import type { Auteur } from './expe-envoi.js'

/** Where a bon must go to be followed here. One flow for a start (Vincent
 *  2026-11-30); another destination joins by being added to this list. */
export const DESTINATIONS_SUIVIES: readonly number[] = [MATEL_IDSOUS_TRAITANT]

/** Bons dated before this day are not offered: they left before Expe followed
 *  the transfers. ⚠️ Set it to the day the feature goes live before deploying,
 *  else the bons already gone since then show as « à organiser ». */
export const TRANSFERTS_DEPUIS = '2026-11-23'

/** An empty rack with its bars. Measured on the carrier requests for the
 *  returns of empty racks (2026-11): 640 kg for 16 racks, every time. */
export const POIDS_RACK_VIDE_KG = 40

export type StatutTransfert = 'en_preparation' | 'pret_a_partir' | 'depart_demande' | 'en_transit' | 'livre'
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
}

export interface BonTransporte {
  /** The bon's number. */
  id: number
  /** 'YYYY-MM-DD' */
  date: string | null
  /** The reference(s) of its rolls: one per bon, as measured. */
  reference: string
  nb_rouleaux: number
  poids: number
  metrage: number
}

export interface Destinataire { id: number; nom: string }

export interface BonAOrganiser extends BonTransporte {
  lieu: LieuDepart
  destinataire: Destinataire
  ville: string
}

export interface ActionTransfert {
  couleur: 'rouge' | 'ambre'
  /** What Malterre does, printed in the colour. */
  geste: string
}

export interface TransportTransfert {
  idenvoi: number
  statut: StatutTransfert
  action: ActionTransfert | null
  /** 'YYYY-MM-DD': the day the transport was made. */
  date: string
  lieu: LieuDepart
  /** Pickup address of the place, filled by the route. */
  enlevement: AdresseEnlevement | null
  destinataire: Destinataire
  destination: Destination | null
  /** The carrier when every bon names the same one, 0 / '' otherwise. */
  idtransporteur: number
  transporteur: string
  /** Where the carrier is written to ('' when it has no address). */
  transporteur_mail: string
  numero_suivi: string
  nb_racks: number | null
  /** Floor places of the racks, stacked two high. */
  places_sol: number | null
  /** The rolls plus the empty racks; null while the racks are not counted. */
  poids_brut: number | null
  /** 'YYYY-MM-DD': the pickup day asked, then the one the carrier confirmed. */
  enlevement_prevu: string | null
  /** 'YYYY-MM-DD': the latest delivery day the carrier announced. */
  livraison_prevue: string | null
  bons: BonTransporte[]
  nb_rouleaux: number
  poids: number
  faits: Fait[]
  /** A pickup was asked: its bons can no longer change in ETM. */
  engage: boolean
}

export interface Transferts {
  a_organiser: BonAOrganiser[]
  transports: TransportTransfert[]
}

// ── Rules (pure) ─────────────────────────────────────────

/** Racks travel stacked two high: 7 racks take 4 places. */
export function placesAuSol(nbRacks: number): number {
  return Math.ceil(nbRacks / 2)
}

/** What the carrier loads: the rolls and the racks holding them. */
export function poidsBrut(poidsRouleaux: number, nbRacks: number): number {
  return poidsRouleaux + nbRacks * POIDS_RACK_VIDE_KG
}

/** A bon Expe follows: rolls leaving the factory for a followed destination. */
export function estSuivi(b: { type_matiere: number; idmagasin_source: number; idmagasin_destination: number }): boolean {
  return b.type_matiere === 1 && b.idmagasin_source === 0 && DESTINATIONS_SUIVIES.includes(b.idmagasin_destination)
}

const dernier = (faits: readonly Pick<Fait, 'type' | 'date'>[], type: TypeFait) => faits.filter((f) => f.type === type).at(-1) ?? null

/** The furthest step a fact proves. A delivery declared without a departure
 *  is still a delivery. */
export function statutTransfert(t: { nb_racks: number | null; faits: readonly Pick<Fait, 'type' | 'date'>[] }): StatutTransfert {
  if (dernier(t.faits, 'livre')) return 'livre'
  if (dernier(t.faits, 'parti')) return 'en_transit'
  if (dernier(t.faits, 'enlevement_demande')) return 'depart_demande'
  return t.nb_racks != null && t.nb_racks > 0 ? 'pret_a_partir' : 'en_preparation'
}

const jourMois = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`

/** What Malterre has to do on a transport today, or null when someone else is
 *  working in normal time. `aujourdHui` is 'YYYY-MM-DD'. */
export function actionTransfert(
  t: Pick<TransportTransfert, 'statut' | 'enlevement_prevu' | 'livraison_prevue' | 'transporteur'> & { faits: readonly Pick<Fait, 'type' | 'date'>[] },
  aujourdHui: string,
): ActionTransfert | null {
  const qui = t.transporteur || 'le transporteur'
  if (t.statut === 'pret_a_partir') return { couleur: 'rouge', geste: 'Demander l’enlèvement' }
  if (t.statut === 'depart_demande') {
    // The pickup day has passed and nobody declared the truck gone: either it
    // left (to declare) or it did not come (to chase). Both are ours to do.
    if (t.enlevement_prevu && aujourdHui > t.enlevement_prevu) {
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
    if (t.livraison_prevue && aujourdHui > t.livraison_prevue) {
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

// ── Reading ──────────────────────────────────────────────

const txt = (v: unknown): string => (v == null ? '' : String(v).trim())
const num = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) ? x : 0 }

interface BonBrut {
  id: number
  date: string | null
  type_matiere: number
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
}

/** The bons of roll transfers matching `filtre`, each with its totals. */
async function lireBons(sql: Sql, filtre: ReturnType<Sql>): Promise<BonBrut[]> {
  return sql<BonBrut[]>`
    SELECT b.idbon_transfert AS id, b.date::text AS date, b.type_matiere,
           coalesce(b.idmagasin_source, 0) AS idmagasin_source, coalesce(b.idmagasin_destination, 0) AS idmagasin_destination,
           b.idadresse_destination AS idadresse, b.idtransporteur, t.nom::text AS transporteur, t.mail::text AS transporteur_mail,
           so.nom::text AS source, de.nom::text AS destinataire, ed.idenvoi,
           a.nom::text AS adr_nom, a.adresse1::text AS adr_adresse1, a.adresse2::text AS adr_adresse2,
           a.adresse3::text AS adr_adresse3, a.cp::text AS adr_cp, a.ville::text AS adr_ville, a.pays::text AS adr_pays,
           p.nb, p.poids, p.metrage, p.reference
      FROM bon_transfert b
      LEFT JOIN envoi_document ed ON ed.type_doc = 'bon_transfert' AND ed.iddocument = b.idbon_transfert
      LEFT JOIN transporteur t ON t.idtransporteur = b.idtransporteur AND b.idtransporteur > 0
      LEFT JOIN sous_traitant so ON so.idsous_traitant = b.idmagasin_source AND b.idmagasin_source > 0
      LEFT JOIN sous_traitant de ON de.idsous_traitant = b.idmagasin_destination AND b.idmagasin_destination > 0
      LEFT JOIN adresse a ON a.idadresse = b.idadresse_destination AND b.idadresse_destination > 0
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS nb,
               sum(coalesce(se.poids, 0) + coalesce(sf.poids, 0))::float8 AS poids,
               sum(coalesce(se.metrage, 0) + coalesce(sf.metrage, 0))::float8 AS metrage,
               string_agg(DISTINCT coalesce(re.reference, rf.reference)::text, ', ') AS reference
          FROM piece_transfert pt
          LEFT JOIN stock_ecru se ON pt.idpiece_ecru > 0 AND se.idstock_ecru = pt.idpiece_ecru
          LEFT JOIN ref_ecru re ON re.idref_ecru = se.idref_ecru
          LEFT JOIN stock_fini sf ON pt.idpiece_fini > 0 AND sf.idstock_fini = pt.idpiece_fini
          LEFT JOIN ref_fini rf ON rf.idref_fini = sf.idref_fini
         WHERE pt.idbon_transfert = b.idbon_transfert
      ) p ON true
     WHERE b.type_matiere = 1 AND ${filtre}
     ORDER BY b.idbon_transfert`
}

function bonDe(b: BonBrut): BonTransporte {
  return { id: Number(b.id), date: b.date, reference: txt(b.reference), nb_rouleaux: num(b.nb), poids: num(b.poids), metrage: num(b.metrage) }
}

interface EnvoiBrut {
  id: number
  numero_suivi: string | null
  nb_racks: number | null
  enlevement_prevu: string | null
  livraison_prevue: string | null
  cree_le: string
}

interface FaitBrut {
  id: number
  idenvoi: number
  type: TypeFait
  date: string
  cree_le: string
  par: string | null
  detail: { to?: unknown; cc?: unknown } | null
}

const adresses = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => txt(x)).filter(Boolean) : [])

function faitDe(f: FaitBrut): Fait {
  return {
    id: Number(f.id), type: f.type, date: f.date, cree_le: f.cree_le, par: txt(f.par),
    destinataires: [...adresses(f.detail?.to), ...adresses(f.detail?.cc)],
  }
}

/** One transport from its rows. Pure. */
export function transportDe(e: EnvoiBrut, bons: readonly BonBrut[], faits: readonly FaitBrut[], aujourdHui: string): TransportTransfert {
  const premier = bons[0]
  const lesFaits = faits.map(faitDe)
  const nbRacks = e.nb_racks != null && num(e.nb_racks) > 0 ? num(e.nb_racks) : null
  const idsTransporteur = new Set(bons.map((b) => num(b.idtransporteur)))
  const unSeul = idsTransporteur.size === 1 && num(premier.idtransporteur) > 0
  const poids = bons.reduce((n, b) => n + num(b.poids), 0)
  const statut = statutTransfert({ nb_racks: nbRacks, faits: lesFaits })
  const t: TransportTransfert = {
    idenvoi: Number(e.id),
    statut,
    action: null,
    date: e.cree_le.slice(0, 10),
    lieu: lieuDe(num(premier.idmagasin_source), premier.source),
    enlevement: null,
    destinataire: { id: num(premier.idmagasin_destination), nom: txt(premier.destinataire) || `Magasin ${num(premier.idmagasin_destination)}` },
    destination: destinationDe(premier),
    idtransporteur: unSeul ? num(premier.idtransporteur) : 0,
    transporteur: unSeul ? txt(premier.transporteur) : '',
    transporteur_mail: unSeul ? txt(premier.transporteur_mail) : '',
    numero_suivi: txt(e.numero_suivi),
    nb_racks: nbRacks,
    places_sol: nbRacks ? placesAuSol(nbRacks) : null,
    poids_brut: nbRacks ? poidsBrut(poids, nbRacks) : null,
    enlevement_prevu: e.enlevement_prevu,
    livraison_prevue: e.livraison_prevue,
    bons: bons.map(bonDe),
    nb_rouleaux: bons.reduce((n, b) => n + num(b.nb), 0),
    poids,
    faits: lesFaits,
    engage: lesFaits.some((f) => f.type === 'enlevement_demande' || f.type === 'parti' || f.type === 'livre'),
  }
  t.action = actionTransfert(t, aujourdHui)
  return t
}

async function lireTransports(sql: Sql, envois: EnvoiBrut[], aujourdHui: string): Promise<TransportTransfert[]> {
  if (envois.length === 0) return []
  const ids = envois.map((e) => Number(e.id))
  const [bons, faits] = await Promise.all([
    lireBons(sql, sql`ed.idenvoi IN ${sql(ids)}`),
    sql<FaitBrut[]>`
      SELECT id, idenvoi, type, date_fait::text AS date,
             to_char(cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS cree_le, cree_par AS par, detail
        FROM envoi_evenement
       WHERE idenvoi IN ${sql(ids)} AND annule_le IS NULL
       ORDER BY cree_le, id`,
  ])
  return envois
    .map((e) => ({ e, sesBons: bons.filter((b) => Number(b.idenvoi) === Number(e.id)) }))
    // A transport whose every bon was deleted in ETM carries nothing.
    .filter(({ sesBons }) => sesBons.length > 0)
    .map(({ e, sesBons }) => transportDe(e, sesBons, faits.filter((f) => Number(f.idenvoi) === Number(e.id)), aujourdHui))
}

const ENVOI_COLONNES = (sql: Sql) => sql`
  e.id, e.numero_suivi, e.nb_racks, e.enlevement_prevu::text AS enlevement_prevu, e.livraison_prevue::text AS livraison_prevue,
  to_char(e.cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS cree_le`

/** The transfers of the screen: the bons no transport carries yet, and the
 *  transports still open or made within `jours` days. */
export async function listerTransferts(jours: number, sql: Sql = mpsPg()): Promise<Transferts> {
  const aujourdHui = aujourdHuiParis()
  const [libres, envois] = await Promise.all([
    lireBons(sql, sql`
      ed.idenvoi IS NULL AND coalesce(b.idmagasin_source, 0) = 0
      AND b.idmagasin_destination IN ${sql([...DESTINATIONS_SUIVIES])} AND b.date >= ${TRANSFERTS_DEPUIS}::date`),
    sql<EnvoiBrut[]>`
      SELECT ${ENVOI_COLONNES(sql)}
        FROM envoi e
       WHERE EXISTS (SELECT 1 FROM envoi_document d WHERE d.idenvoi = e.id AND d.type_doc = 'bon_transfert')
         AND (e.cree_le >= now() - make_interval(days => ${jours}::int)
              OR NOT EXISTS (SELECT 1 FROM envoi_evenement v WHERE v.idenvoi = e.id AND v.type = 'livre' AND v.annule_le IS NULL))
       ORDER BY e.id DESC`,
  ])
  return {
    // A bon without a roll is still being filled in ETM.
    a_organiser: libres.filter((b) => num(b.nb) > 0).map((b) => ({
      ...bonDe(b),
      lieu: lieuDe(num(b.idmagasin_source), b.source),
      destinataire: { id: num(b.idmagasin_destination), nom: txt(b.destinataire) || `Magasin ${num(b.idmagasin_destination)}` },
      ville: txt(b.adr_ville),
    })),
    transports: await lireTransports(sql, envois, aujourdHui),
  }
}

/** One transfer transport, or null when the envoi carries no bon. */
export async function lireTransfert(idenvoi: number, sql: Sql = mpsPg()): Promise<TransportTransfert | null> {
  const envois = await sql<EnvoiBrut[]>`SELECT ${ENVOI_COLONNES(sql)} FROM envoi e WHERE e.id = ${idenvoi}`
  return (await lireTransports(sql, envois, aujourdHuiParis()))[0] ?? null
}

// ── Writing ──────────────────────────────────────────────

export type CodeRefus =
  | 'transport_introuvable' | 'bon_introuvable' | 'bon_non_suivi' | 'bon_vide' | 'bons_incompatibles' | 'deja_dans_transport'
  | 'transport_engage' | 'transporteur_introuvable' | 'deja_declare' | 'date_invalide' | 'fait_introuvable'

/** A refusal the route turns into an HTTP status and a French message. */
export class RefusTransfert extends Error {
  constructor(public code: CodeRefus, message: string) { super(message) }
}

export const STATUT_REFUS: Record<CodeRefus, number> = {
  transport_introuvable: 404,
  bon_introuvable: 404,
  fait_introuvable: 404,
  transporteur_introuvable: 404,
  bon_non_suivi: 409,
  bon_vide: 409,
  bons_incompatibles: 409,
  deja_dans_transport: 409,
  transport_engage: 409,
  deja_declare: 409,
  date_invalide: 400,
}

const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)))

const corpsCreation = z.object({ bons: z.array(z.number().int().positive()).min(1).max(100) })

/** The bons of POST /api/expe/transferts, each once, or null. */
export function lireCreation(body: unknown): number[] | null {
  const p = corpsCreation.safeParse(body)
  return p.success ? Array.from(new Set(p.data.bons)) : null
}

/** Make a transport of bons that travel together: same place, same
 *  destination, same delivery address, none already in a transport. */
export async function creerTransfert(ids: readonly number[], par: Auteur, sql: Sql = mpsPg()): Promise<{ idenvoi: number }> {
  return sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const bons = await lireBons(tx, tx`b.idbon_transfert IN ${tx([...ids])}`)
    if (bons.length !== ids.length) throw new RefusTransfert('bon_introuvable', 'Un de ces bons n’existe plus. Actualisez la liste.')
    if (bons.some((b) => b.idenvoi != null)) {
      throw new RefusTransfert('deja_dans_transport', 'Un de ces bons est déjà dans un transport. Actualisez la liste.')
    }
    if (bons.some((b) => !estSuivi({ type_matiere: num(b.type_matiere), idmagasin_source: num(b.idmagasin_source), idmagasin_destination: num(b.idmagasin_destination) }))) {
      throw new RefusTransfert('bon_non_suivi', 'Un de ces bons ne fait pas partie des transferts suivis ici.')
    }
    if (bons.some((b) => num(b.nb) === 0)) throw new RefusTransfert('bon_vide', 'Un de ces bons ne porte aucun rouleau.')
    const trajets = new Set(bons.map((b) => `${num(b.idmagasin_source)}_${num(b.idmagasin_destination)}_${num(b.idadresse)}`))
    if (trajets.size > 1) {
      throw new RefusTransfert('bons_incompatibles', 'Ces bons ne vont pas à la même adresse : ils ne peuvent pas voyager dans le même transport.')
    }
    const [cree] = await tx<{ id: number }[]>`
      INSERT INTO envoi (cree_par_id, cree_par, modifie_par_id, modifie_par)
      VALUES (${par.id}, ${par.nom}, ${par.id}, ${par.nom})
      RETURNING id`
    const idenvoi = Number(cree.id)
    for (const b of bons) {
      await tx`INSERT INTO envoi_document (idenvoi, type_doc, iddocument) VALUES (${idenvoi}, 'bon_transfert', ${Number(b.id)})`
    }
    return { idenvoi }
  }) as Promise<{ idenvoi: number }>
}

async function exigerTransfert(tx: Sql, idenvoi: number): Promise<number[]> {
  const docs = await tx<{ iddocument: number }[]>`
    SELECT iddocument FROM envoi_document WHERE idenvoi = ${idenvoi} AND type_doc = 'bon_transfert'`
  if (docs.length === 0) throw new RefusTransfert('transport_introuvable', 'Ce transport n’existe plus. Actualisez la liste.')
  return docs.map((d) => Number(d.iddocument))
}

async function estEngage(tx: Sql, idenvoi: number): Promise<boolean> {
  const faits = await tx`
    SELECT 1 FROM envoi_evenement
     WHERE idenvoi = ${idenvoi} AND annule_le IS NULL AND type IN ('enlevement_demande', 'parti', 'livre') LIMIT 1`
  return faits.length > 0
}

/** Undo a transport nobody asked a pickup for: its bons go back to « à
 *  organiser ». Nothing of a bon is touched. */
export async function defaireTransfert(idenvoi: number, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await exigerTransfert(tx, idenvoi)
    if (await estEngage(tx, idenvoi)) {
      throw new RefusTransfert('transport_engage', 'L’enlèvement de ce transport a déjà été demandé : il ne peut plus être défait.')
    }
    await tx`DELETE FROM envoi WHERE id = ${idenvoi}`
  })
}

export interface ModifTransfert {
  /** null = not counted (yet). */
  nb_racks?: number | null
  /** 0 = no carrier. Written on the bons. */
  idtransporteur?: number
  numero_suivi?: string
  enlevement_prevu?: string | null
  livraison_prevue?: string | null
}

const corpsModif = z.object({
  nb_racks: z.number().int().positive().max(200).nullable().optional(),
  idtransporteur: z.number().int().nonnegative().optional(),
  numero_suivi: z.string().max(400).optional(),
  enlevement_prevu: jour.nullable().optional(),
  livraison_prevue: jour.nullable().optional(),
})

/** The body of PUT /api/expe/transferts/:id, or null. A body that names no
 *  field is not a modification. */
export function lireModifTransfert(body: unknown): ModifTransfert | null {
  const p = corpsModif.safeParse(body)
  if (!p.success) return null
  const d = p.data
  if (Object.values(d).every((v) => v === undefined)) return null
  const out: ModifTransfert = { ...d }
  if (d.numero_suivi !== undefined) {
    out.numero_suivi = d.numero_suivi.replace(/\s+/g, ' ').trim()
    if (out.numero_suivi.length > 200) return null
  }
  return out
}

/** Write what a person knows of a transport. The carrier goes on its bons
 *  (bon_transfert.idtransporteur, printed on the bordereau), as an avis's
 *  carrier goes on the avis. */
export async function modifierTransfert(idenvoi: number, m: ModifTransfert, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const bons = await exigerTransfert(tx, idenvoi)
    if (m.idtransporteur !== undefined) {
      if (m.idtransporteur > 0) {
        const connu = await tx`SELECT 1 FROM transporteur WHERE idtransporteur = ${m.idtransporteur}`
        if (connu.length === 0) throw new RefusTransfert('transporteur_introuvable', 'Ce transporteur n’existe plus.')
      }
      await tx`UPDATE bon_transfert SET idtransporteur = ${m.idtransporteur} WHERE idbon_transfert IN ${tx(bons)}`
    }
    if (m.nb_racks !== undefined) await tx`UPDATE envoi SET nb_racks = ${m.nb_racks} WHERE id = ${idenvoi}`
    if (m.numero_suivi !== undefined) await tx`UPDATE envoi SET numero_suivi = ${m.numero_suivi} WHERE id = ${idenvoi}`
    if (m.enlevement_prevu !== undefined) await tx`UPDATE envoi SET enlevement_prevu = ${m.enlevement_prevu}::date WHERE id = ${idenvoi}`
    if (m.livraison_prevue !== undefined) await tx`UPDATE envoi SET livraison_prevue = ${m.livraison_prevue}::date WHERE id = ${idenvoi}`
    await tx`UPDATE envoi SET modifie_le = now(), modifie_par_id = ${par.id}, modifie_par = ${par.nom} WHERE id = ${idenvoi}`
  })
}

const corpsFait = z.object({ type: z.enum(['parti', 'livre']), date: jour })

/** The body of POST /api/expe/transferts/:id/faits, or null. */
export function lireFait(body: unknown): { type: 'parti' | 'livre'; date: string } | null {
  const p = corpsFait.safeParse(body)
  return p.success ? p.data : null
}

/** A person declares the truck gone, or the goods delivered, on a given day
 *  (never a day to come). Each is declared once. */
export async function declarerFait(
  idenvoi: number, fait: { type: 'parti' | 'livre'; date: string }, par: Auteur, sql: Sql = mpsPg(), aujourdHui = aujourdHuiParis(),
): Promise<void> {
  if (fait.date > aujourdHui) throw new RefusTransfert('date_invalide', 'Cette date n’est pas encore arrivée.')
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await exigerTransfert(tx, idenvoi)
    const deja = await tx`
      SELECT 1 FROM envoi_evenement WHERE idenvoi = ${idenvoi} AND type = ${fait.type} AND annule_le IS NULL LIMIT 1`
    if (deja.length > 0) {
      throw new RefusTransfert('deja_declare', fait.type === 'parti' ? 'Ce transport est déjà déclaré parti.' : 'Ce transport est déjà déclaré livré.')
    }
    await tx`
      INSERT INTO envoi_evenement (idenvoi, type, date_fait, cree_par_id, cree_par)
      VALUES (${idenvoi}, ${fait.type}, ${fait.date}::date, ${par.id}, ${par.nom})`
  })
}

/** Cancel a departure or a delivery declared by mistake. The row stays. A
 *  mail that was sent cannot be taken back: those facts are not cancellable. */
export async function annulerFait(idenvoi: number, idfait: number, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  const fait = await sql`
    UPDATE envoi_evenement SET annule_le = now(), annule_par_id = ${par.id}, annule_par = ${par.nom}
     WHERE id = ${idfait} AND idenvoi = ${idenvoi} AND annule_le IS NULL AND type IN ('parti', 'livre')
     RETURNING id`
  if (fait.length === 0) throw new RefusTransfert('fait_introuvable', 'Ce fait n’existe plus. Actualisez la liste.')
}

/** Record a mail that was sent: the pickup request to the carrier, or the
 *  announcement to whoever receives the goods. `detail` keeps what it said. */
export async function enregistrerMail(
  idenvoi: number, type: 'enlevement_demande' | 'destinataire_prevenu', detail: Record<string, unknown>, par: Auteur, sql: Sql = mpsPg(),
): Promise<void> {
  await sql`
    INSERT INTO envoi_evenement (idenvoi, type, detail, cree_par_id, cree_par)
    VALUES (${idenvoi}, ${type}, ${sql.json(detail as Parameters<Sql['json']>[0])}, ${par.id}, ${par.nom})`
}

/** Who was in copy of the last pickup request sent for this destination: the
 *  people to keep informed are the same from one truck to the next. */
export async function copiesHabituelles(iddestination: number, sql: Sql = mpsPg()): Promise<string[]> {
  const rows = await sql<{ detail: { cc?: unknown } | null }[]>`
    SELECT v.detail
      FROM envoi_evenement v
     WHERE v.type = 'enlevement_demande' AND v.annule_le IS NULL
       AND EXISTS (
         SELECT 1 FROM envoi_document d JOIN bon_transfert b ON b.idbon_transfert = d.iddocument
          WHERE d.idenvoi = v.idenvoi AND d.type_doc = 'bon_transfert' AND b.idmagasin_destination = ${iddestination})
     ORDER BY v.cree_le DESC LIMIT 1`
  return adresses(rows[0]?.detail?.cc)
}

/** The carrier of the last pickup asked for this destination (0: none yet):
 *  what the next transport is offered. */
export async function transporteurHabituel(iddestination: number, sql: Sql = mpsPg()): Promise<number> {
  const rows = await sql<{ idtransporteur: number | null }[]>`
    SELECT b.idtransporteur
      FROM envoi_evenement v
      JOIN envoi_document d ON d.idenvoi = v.idenvoi AND d.type_doc = 'bon_transfert'
      JOIN bon_transfert b ON b.idbon_transfert = d.iddocument
     WHERE v.type = 'enlevement_demande' AND v.annule_le IS NULL AND b.idmagasin_destination = ${iddestination}
     ORDER BY v.cree_le DESC LIMIT 1`
  return num(rows[0]?.idtransporteur)
}

// ── What ETM's own screen needs to know (routes/transferts.ts) ──

export interface TransportDuBon {
  idenvoi: number
  statut: StatutTransfert
  /** A pickup was asked: the bon can no longer change. */
  verrouille: boolean
}

/** The transport a bon de transfert travels in, or null. */
export async function transportDuBon(idbon: number, sql: Sql = mpsPg()): Promise<TransportDuBon | null> {
  const [lien] = await sql<{ idenvoi: number; nb_racks: number | null }[]>`
    SELECT d.idenvoi, e.nb_racks FROM envoi_document d JOIN envoi e ON e.id = d.idenvoi
     WHERE d.type_doc = 'bon_transfert' AND d.iddocument = ${idbon}`
  if (!lien) return null
  const faits = await sql<{ type: TypeFait; date: string }[]>`
    SELECT type, date_fait::text AS date FROM envoi_evenement
     WHERE idenvoi = ${Number(lien.idenvoi)} AND annule_le IS NULL ORDER BY cree_le, id`
  const statut = statutTransfert({ nb_racks: lien.nb_racks, faits })
  return { idenvoi: Number(lien.idenvoi), statut, verrouille: statut !== 'en_preparation' && statut !== 'pret_a_partir' }
}

export const BON_VERROUILLE = 'L’enlèvement de ce bon a été demandé au transporteur (Expe) : il ne peut plus être modifié. Voyez avec la personne qui suit les transports.'

/** A bon deleted in ETM leaves its transport; a transport left without a bon
 *  disappears with it. Only for a bon that is not locked. */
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
