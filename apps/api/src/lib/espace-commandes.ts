// A customer's own orders, as the espace client (espace-client-etsmalterre) shows them — read by
// GET /api/site/espace/clients/:id/commandes[/:idCommande] (routes/webservice-site.ts).
//
// Same data and rules as Clients › Commandes (routes/commandes-client.ts, whose helpers are reused), with two
// differences:
//  - scoped to ONE client: an order of another client is « not found », never an error that tells it exists;
//  - only what the customer may see. Never add: commentaire_interne (« Journal »), observations_facturation,
//    client.commentaire (« Fiche client »), IDdossier, the proforma, tombé de métier, subcontractors (supply tabs),
//    roll reservations / magasins, and the LINE commentaire (staff shorthand: « en stt », « S LE 09/01 » — the
//    confirmation PDF doesn't print it). The ORDER commentaire is the customer-facing one: the PDF prints it.
//
// Shown since 2026-12-03 (Vincent): where the matter of a line stands, as the QUANTITIES of the order screen's gauge
// (`avancement`: shipped, ready, at the dyer, on the knitting machines, yarn reserved) — figures only. What stays
// out: who knits or dyes, their dates and urgencies, the earliest date and its margin, the line's red / amber
// colour (our to-do list, not the order's state), launch dates, yarn orders.
//
// Said since 2026-12-14 (Vincent, feature espace-client-apel): a line that leaves « sur appel du client »
// (`surAppel`, the line's départ, lib/mode-expedition.ts). Its date is then the day its matter is ready, not a
// departure: such a line is never the order's `prochaineExpedition`, the order counts it apart (`surAppel`). What
// stays out: the client's « relance sur appel » delay and when we chase him (ours).
//
// Shown since 2026-12-14 (Vincent, feature num-suivi): what Expe knows of the trip of each shipment, because an
// order read « expédiée » then « soldée » with nothing in between: in transit / delivered with their day (a person
// declares them in Expe), the number the carrier knows it by and the link to the carrier's own tracking
// (`suivi`, lib/expe-transport.ts `suiviAvis`), and for an order wholly shipped where its shipments stand
// (`livraison`). What stays out: the delivery day the carrier announced (decided the same day: the customer would
// read it as our promise), the pickup request, the racks, the weight weighed, the transport's price, its comment,
// its journal and files, the récépissé as such.
//
// Downloadable since 2026-12-14 (Vincent, feature espace-client-doc): the documents Malterre already sends the
// customer about an order, as the very PDF of the ERP — its definitive invoices and avoirs (`facturePdfCommande`)
// and the avis d'expédition of each shipment (`bonLivraisonPdfCommande`: ETM's « bon de livraison », which the
// customer only ever reads as « Avis d'expédition », on the PDF, its mail and the invoice). A document is served only when it is in
// the list `commandeClient` gives for THAT order of THAT client: never by its bare id. What stays out: a proforma,
// an invoice of another société or billed to another client, the « info matières » and transport request PDFs.
//
// Status: ETM's only order status is est_soldee, closed by hand. The customer sees what actually shipped
// (statutCommande below). « Expédié » is ETM's own figure (lineReservationAggregates: rolls of the line with
// état Expédié or on a shipment; divers: the expedition_divers ledger). Donation orders are not the customer's.

import { LIBELLE_COLORIS_EN_ETUDE } from './etude-ligne-client.js'
import { query, fixEncoding } from './hfsql-auto.js'
import { pickVal } from './accented-keys.js'
import { stripRtf } from './rtf-utils.js'
import { SEUIL_EXPEDIE } from './statut-ligne-client.js'
import { commandesEnPreparation, estEnPreparation } from './preparation-commande.js'
import { departLigne } from './mode-expedition.js'
import { mpsPg } from './mps-pg.js'
import { TRANSPORTS_DEPUIS, cleAvis, suiviDesAvis, type SuiviAvis } from './expe-transport.js'
import { withAdresseADefinir, isAdresseADefinir } from './adresse-a-definir.js'
import {
  diversKey,
  diversShippedByArticle,
  filReserveParLigne,
  lineDim,
  lineReservationAggregates,
  resolveColorisLabel,
  resolveDiversVariations,
  resolveLineLabels,
  resolveRefLabel,
  resolveTransporteurNamesCC,
  uniteLabel,
  type AgregatLigne,
  buildClientPdfData,
  renderClientPdfBuffer,
} from '../routes/commandes-client.js'
import { buildBlDiversPdfData, buildBlPdfData, renderBlDiversPdfBuffer, renderBlPdfBuffer } from '../routes/expeditions.js'
import { factureDefinitivePdfEtm } from '../routes/factures.js'

// ── Status (pure) ───────────────────────────────────────────

export type StatutCommande = 'en_cours' | 'partielle' | 'expediee' | 'soldee'
/** `soldee`: the order was closed before this line shipped in full (cancelled, delivered short…). */
export type StatutLigne = 'a_venir' | 'partielle' | 'expediee' | 'soldee'

/** A line counts as shipped from SEUIL_EXPEDIE (90 %) of its quantity: rolls never add up to the exact metre/kilo
 *  ordered, and a 760 ml delivery on an 800 ml line must not read « partiellement expédiée » for ever. One
 *  threshold for ETM and the espace client: lib/statut-ligne-client.ts (2026-10-08, was 95 % here). */
export { SEUIL_EXPEDIE }

/** `expedie` null = not measurable (a line in U or m² on rolls): it stays « à venir » until the order is soldée. */
export function statutLigne(quantite: number, expedie: number | null): StatutLigne {
  if (expedie === null || expedie <= 0) return 'a_venir'
  if (quantite <= 0 || expedie >= quantite * SEUIL_EXPEDIE) return 'expediee'
  return 'partielle'
}

export function statutCommande(estSoldee: boolean, lignes: StatutLigne[]): StatutCommande {
  if (estSoldee) return 'soldee'
  if (lignes.length > 0 && lignes.every((s) => s === 'expediee')) return 'expediee'
  if (lignes.some((s) => s === 'partielle' || s === 'expediee')) return 'partielle'
  return 'en_cours'
}

/** What an open order still has to ship, as the customer reads it: the earliest planned ship date among the lines
 *  that leave by themselves, and how many lines wait for the customer's call (« sur appel »: their date is the day
 *  they are ready, never a planned departure). A line shipped counts in neither. Pure. */
export function resteAPartir(
  lignes: readonly { statut: StatutLigne; date: string | null; surAppel: boolean }[],
): { prochaineExpedition: string | null; surAppel: number } {
  let prochaine: string | null = null
  let surAppel = 0
  for (const l of lignes) {
    if (l.statut === 'expediee' || l.statut === 'soldee') continue
    if (l.surAppel) surAppel += 1
    else if (l.date && (!prochaine || l.date < prochaine)) prochaine = l.date
  }
  return { prochaineExpedition: prochaine, surAppel }
}

/** The trip of a shipment, as Expe knows it (a person declares « parti » and « livré » there). */
export interface SuiviExpedition {
  /** null: nothing says it left yet. */
  etape: 'en_transit' | 'livree' | null
  /** YYYY-MM-DD */
  partiLe: string | null
  livreLe: string | null
  /** The number the carrier knows the shipment by. */
  numero: string | null
  /** The carrier's own tracking page for it (http / https). */
  lien: string | null
}

export function suiviExpedition(s: SuiviAvis | undefined): SuiviExpedition | null {
  if (!s) return null
  return {
    etape: s.etape === 'livre' ? 'livree' : s.etape,
    partiLe: s.parti_le,
    livreLe: s.livre_le,
    numero: s.numero || null,
    lien: s.lien || null,
  }
}

/** Where the shipments of an order wholly shipped stand; null when nothing can be said. */
export type LivraisonCommande = 'en_transit' | 'livree'

/** Only for an order « expédiée » (everything left): « livrée » when every shipment Expe follows was declared
 *  delivered, « en transit » when one is on the road. A shipment from before Expe followed the transports
 *  (TRANSPORTS_DEPUIS) says nothing and is left out: no fact, no step. One made since and not in a transport yet
 *  holds the order at « expédiée ». Pure. */
export function livraisonCommande(
  statut: StatutCommande, expeditions: readonly { date: string | null; suivi: Pick<SuiviExpedition, 'etape'> | null }[],
): LivraisonCommande | null {
  if (statut !== 'expediee') return null
  const suivies = expeditions.filter((e) => e.suivi !== null || (e.date !== null && e.date >= TRANSPORTS_DEPUIS))
  if (suivies.length === 0) return null
  if (suivies.every((e) => e.suivi?.etape === 'livree')) return 'livree'
  return suivies.some((e) => e.suivi?.etape === 'en_transit') ? 'en_transit' : null
}

/** Where the matter of a line stands, in the line's unit: one figure per stage, the furthest along first — the
 *  segments of its gauge. */
export interface AvancementLigne {
  expedie: number
  /** in stock, validated: ready to ship */
  pret: number
  /** at the dyer, quality control included */
  ennoblissement: number
  /** on a knitting order, still to knit */
  tricotage: number
  /** yarn reserved for the line, as the fabric it will make */
  fil: number
}

const round1 = (v: number) => Math.round(Math.max(0, v) * 10) / 10

/** The customer's gauge from ETM's figures. The yarn reserved carries a margin for knitting defects and can go
 *  beyond the line (the order screen shows it, 2026-10-26): here it stops at what the other stages leave of the
 *  quantity — a customer reads « 1 537 ml » on a 1 440 ml line as a mistake. */
export function avancementLigne(
  quantite: number, expedie: number, etapes: { pret: number; ennoblissement: number; tricotage: number }, fil: number,
): AvancementLigne {
  const avant = expedie + etapes.pret + etapes.ennoblissement + etapes.tricotage
  return {
    expedie: round1(expedie),
    pret: round1(etapes.pret),
    ennoblissement: round1(etapes.ennoblissement),
    tricotage: round1(etapes.tricotage),
    fil: round1(Math.min(fil, quantite - avant)),
  }
}

/** HFSQL YYYYMMDD → YYYY-MM-DD; anything else (empty, 0, garbage) → null. */
export function isoDate(v: unknown): string | null {
  const s = String(v ?? '').trim().slice(0, 8)
  if (!/^\d{8}$/.test(s) || s === '00000000') return null
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`
}

const round2 = (v: number) => Math.round(v * 100) / 100

function chunks<T>(arr: T[], size = 500): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

async function queryIn<T>(ids: number[], sql: (inList: string) => string): Promise<T[]> {
  const u = Array.from(new Set(ids.filter((x) => Number.isInteger(x) && x > 0)))
  const out: T[] = []
  for (const c of chunks(u)) out.push(...(await query<T>(sql(c.join(',')))))
  return out
}

// ── Shapes (the portal's, camelCase — the WordPress plugin never reads espace/*) ──

export interface CommandeResume {
  id: number
  numero: number | null
  date: string | null
  /** The customer's own order reference (their PO). */
  refClient: string | null
  statut: StatutCommande
  nbLignes: number
  lignesExpediees: number
  /** Σ quantité × prix, € HT, before remise and frais de port. */
  montantHt: number
  /** Earliest planned ship date of a line not shipped yet and not « sur appel » (open orders only). */
  prochaineExpedition: string | null
  /** Lines not shipped yet that leave when the customer calls for them (open orders only). */
  surAppel: number
  /** Malterre references on the order, for the portal's search. */
  references: string[]
  /** An order wholly shipped: where its shipments stand (null: nothing known, or not wholly shipped). */
  livraison: LivraisonCommande | null
}

export interface Adresse {
  nom: string
  lignes: string[]
  cp: string
  ville: string
  pays: string
}

export interface LigneCommande {
  id: number
  type: 'fini' | 'ecru' | 'divers'
  /** Malterre reference (fini / écru) or article name (divers). */
  reference: string
  coloris: string | null
  /** Divers: the variation labels (couleur, taille…). */
  variantes: string[]
  /** The customer's catalogue entry (IDdesignation_client) of this reference, when it has exactly one. */
  idCatalogue: number | null
  quantite: number
  /** Ml, Kg, unité, m² */
  unite: string
  prix: number
  montant: number
  /** Planned ship date (ETM « Expédition »), not a delivery date. On a line `surAppel`: the day it is ready. */
  expeditionPrevue: string | null
  /** The line leaves when the customer calls for it (départ « sur appel du client »), not on a date. */
  surAppel: boolean
  /** Shipped so far, in the line's unit; null when it can't be measured. */
  expedie: number | null
  statut: StatutLigne
  /** The stages of the line's matter; null for a divers line, a line in U or m², and on a closed order. */
  avancement: AvancementLigne | null
}

export interface Expedition {
  /** The BL number (ETM: the expedition's id). */
  numero: number
  kind: 'formelle' | 'divers'
  date: string | null
  transporteur: string | null
  nbRouleaux: number
  nbColis: number
  metrage: number
  poids: number
  /** Its trip; null when Expe knows nothing of it (a shipment from before Expe, or in no transport yet). */
  suivi: SuiviExpedition | null
  /** Its bon de livraison can be downloaded (`bonLivraisonPdfCommande`); false while its address is « À définir ». */
  bon: boolean
}

export interface FactureCommande {
  /** IDfacture: what `facturePdfCommande` is asked for. */
  id: number
  numero: number | null
  date: string | null
  type: 'facture' | 'avoir'
}

export interface CommandeDetail extends Omit<CommandeResume, 'references'> {
  commentaire: string | null
  adresseLivraison: Adresse | null
  adresseFacturation: Adresse | null
  modePaiement: string | null
  echeance: string | null
  /** € HT */
  remise: number
  fraisPort: number
  /** montantHt − remise + fraisPort */
  netHt: number
  lignes: LigneCommande[]
  expeditions: Expedition[]
  factures: FactureCommande[]
}

// ── Lines → shipped + status ────────────────────────────────

interface LigneRow {
  IDligne_commande_client: number
  IDcommande_client: number
  type_kind: number
  IDreference: number | null
  IDcolori: number | null
  /** the étude coloris the line waits for (lib/etude-ligne-client.ts) */
  IDetude_col: number | null
  IDVariation1: number | null
  IDVariation2: number | null
  quantite: number | null
  unite: number | null
  prix: number | null
  date_livraison: string | null
  /** the line's départ (lib/mode-expedition.ts `departLigne`) */
  mode_livraison: number | null
}

const estSurAppel = (l: LigneRow) => departLigne(l.mode_livraison) === 'sur_appel'

const LIGNE_COLS = `IDligne_commande_client, IDcommande_client, TYPE AS type_kind, IDreference, IDcolori,
  IDVariation1, IDVariation2, quantite, unite, prix, date_livraison, IDetude_col, mode_livraison`

/** Shipped quantity per line id, in the line's own unit (null = not measurable); `agregats` (the order screen's
 *  gauge aggregates of the roll lines) is filled on the way for who needs the other stages. */
async function expedieParLigne(lignes: LigneRow[], agregats?: Map<number, AgregatLigne>): Promise<Map<number, number | null>> {
  const out = new Map<number, number | null>()
  if (lignes.length === 0) return out
  const agg = await lineReservationAggregates(lignes.filter((l) => Number(l.type_kind) !== 3).map((l) => ({
    id: Number(l.IDligne_commande_client),
    typeKind: Number(l.type_kind) || 0,
    refId: Number(l.IDreference) || 0,
  })))
  if (agregats) for (const [id, a] of agg) agregats.set(id, a)
  const commandesDivers = Array.from(new Set(lignes.filter((l) => Number(l.type_kind) === 3).map((l) => Number(l.IDcommande_client))))
  const divers = new Map<number, Map<string, number>>()
  for (const id of commandesDivers) divers.set(id, await diversShippedByArticle(id))

  // Legacy shipments put rolls on a shipment line without reserving them to the order line first, so the
  // reservation aggregate misses them: count the rolls of the line's shipment lines too, and keep the larger.
  const rollLines = lignes.filter((l) => Number(l.type_kind) !== 3)
  const le = await queryIn<{ IDligne_expedition: number; IDligne_commande_client: number }>(rollLines.map((l) => Number(l.IDligne_commande_client)),
    (ids) => `SELECT IDligne_expedition, IDligne_commande_client FROM ligne_expedition WHERE IDligne_commande_client IN (${ids})`)
  const ligneParLe = new Map(le.map((r) => [Number(r.IDligne_expedition), Number(r.IDligne_commande_client)]))
  const leIds = [...ligneParLe.keys()]
  const [finiExp, ecruExp] = await Promise.all([
    queryIn<{ le: number; metrage: number | null; poids: number | null }>(leIds,
      (ids) => `SELECT IDligne_expedition AS le, metrage, poids FROM stock_fini WHERE IDligne_expedition IN (${ids})`),
    queryIn<{ le: number; metrage: number | null; poids: number | null }>(leIds,
      (ids) => `SELECT IDligne_expedition_ETM AS le, metrage, poids FROM stock_ecru WHERE IDligne_expedition_ETM IN (${ids})`),
  ])
  const surBl = new Map<number, { metrage: number; poids: number }>()
  for (const r of [...finiExp, ...ecruExp]) {
    const lid = ligneParLe.get(Number(r.le)) ?? 0
    if (!lid) continue
    const a = surBl.get(lid) ?? { metrage: 0, poids: 0 }
    a.metrage += Number(r.metrage) || 0
    a.poids += Number(r.poids) || 0
    surBl.set(lid, a)
  }

  for (const l of lignes) {
    const id = Number(l.IDligne_commande_client)
    const unite = Number(l.unite) || 0
    if (Number(l.type_kind) === 3) {
      const key = diversKey(Number(l.IDreference) || 0, Number(l.IDVariation1) || 0, Number(l.IDVariation2) || 0)
      out.set(id, round2(divers.get(Number(l.IDcommande_client))?.get(key) ?? 0))
    } else if (unite === 1 || unite === 3) {
      const a = agg.get(id)
      const b = surBl.get(id)
      const metrage = lineDim(unite) === 'metrage'
      out.set(id, round2(Math.max(a ? (metrage ? a.exp_metrage : a.exp_poids) : 0, b ? (metrage ? b.metrage : b.poids) : 0)))
    } else {
      out.set(id, null)
    }
  }
  return out
}

// ── List ────────────────────────────────────────────────────

/** Every order of the client, newest first. Shipped quantities are only worked out for open orders (a soldée order
 *  is « Soldée » whatever shipped), which keeps a 500-order history to a handful of flat queries. */
export async function listeCommandesClient(idClient: number): Promise<CommandeResume[]> {
  let heads = (await fixEncoding(
    await query<{ IDcommande_client: number; numero: number | null; date_commande: string | null; ref_client: string | null; est_soldee: number | null; donation: number | null }>(
      `SELECT IDcommande_client, numero, date_commande, ref_client, est_soldee, donation FROM commande_client
       WHERE IDclient = ${idClient} AND IDsociete = 1 AND IDcommande_ETM = 0
       ORDER BY IDcommande_client DESC`,
    ),
    'commande_client', 'IDcommande_client', ['ref_client'],
  )).filter((h) => Number(h.donation) !== 1)
  // An order still « En préparation » is not the client's to see yet (doctrine des délais §5 ter).
  const enPreparation = await commandesEnPreparation(heads.map((h) => Number(h.IDcommande_client)))
  heads = heads.filter((h) => !enPreparation.has(Number(h.IDcommande_client)))
  if (heads.length === 0) return []

  const lignes = await queryIn<LigneRow>(heads.map((h) => Number(h.IDcommande_client)),
    (ids) => `SELECT ${LIGNE_COLS} FROM ligne_commande_client WHERE IDcommande_client IN (${ids})`)
  const parCommande = new Map<number, LigneRow[]>()
  for (const l of lignes) {
    const arr = parCommande.get(Number(l.IDcommande_client)) ?? []
    arr.push(l)
    parCommande.set(Number(l.IDcommande_client), arr)
  }

  const ouvertes = new Set(heads.filter((h) => Number(h.est_soldee) !== 1).map((h) => Number(h.IDcommande_client)))
  const [maps, expedie] = await Promise.all([
    resolveLineLabels(lignes.map((l) => ({ IDreference: l.IDreference, IDcolori: l.IDcolori, type_kind: Number(l.type_kind) || 0 }))),
    expedieParLigne(lignes.filter((l) => ouvertes.has(Number(l.IDcommande_client)))),
  ])

  const out: CommandeResume[] = []
  const statutParCommande = new Map<number, StatutCommande>()
  for (const h of heads) {
    const id = Number(h.IDcommande_client)
    const ls = parCommande.get(id) ?? []
    if (ls.length === 0) continue // an order being keyed in, nothing to show yet
    const ouverte = ouvertes.has(id)
    const statuts = ls.map((l) => statutLigne(Number(l.quantite) || 0, ouverte ? (expedie.get(Number(l.IDligne_commande_client)) ?? null) : null))
    const reste = ouverte
      ? resteAPartir(ls.map((l, i) => ({ statut: statuts[i], date: isoDate(l.date_livraison), surAppel: estSurAppel(l) })))
      : { prochaineExpedition: null, surAppel: 0 }
    const references = Array.from(new Set(ls
      .map((l) => resolveRefLabel(maps, Number(l.IDreference) || 0, Number(l.type_kind) || 0).label.trim())
      .filter(Boolean)))
    const statut = statutCommande(!ouverte, statuts)
    statutParCommande.set(id, statut)
    out.push({
      id,
      numero: h.numero != null ? Number(h.numero) : null,
      date: isoDate(h.date_commande),
      refClient: String(h.ref_client ?? '').trim() || null,
      statut,
      nbLignes: ls.length,
      lignesExpediees: ouverte ? statuts.filter((s) => s === 'expediee').length : ls.length,
      montantHt: round2(ls.reduce((s, l) => s + (Number(l.quantite) || 0) * (Number(l.prix) || 0), 0)),
      prochaineExpedition: reste.prochaineExpedition,
      surAppel: reste.surAppel,
      references,
      livraison: null,
    })
  }
  // Only the orders wholly shipped and still open have a trip to tell: a handful.
  const expediees = out.filter((c) => c.statut === 'expediee').map((c) => c.id)
  const bls = await expeditionsSuivies(expediees)
  for (const c of out) c.livraison = livraisonCommande(c.statut, bls.get(c.id) ?? [])
  return out
}

/** The shipments of these orders with what Expe knows of each, for `livraisonCommande`. */
async function expeditionsSuivies(idsCommande: number[]): Promise<Map<number, { date: string | null; suivi: SuiviExpedition | null }[]>> {
  const out = new Map<number, { date: string | null; suivi: SuiviExpedition | null }[]>()
  const ids = Array.from(new Set(idsCommande.filter((x) => Number.isInteger(x) && x > 0)))
  if (ids.length === 0) return out
  const sql = mpsPg()
  const [avis, divers] = await Promise.all([
    sql<{ idcommande: number; id: number; date: string | null }[]>`
      SELECT idcommande_client AS idcommande, idexpedition AS id, date::text AS date
        FROM expedition WHERE idsociete = 1 AND idcommande_client IN ${sql(ids)}`,
    sql<{ idcommande: number; id: number; date: string | null }[]>`
      SELECT idcommande_client AS idcommande, idexpedition_divers AS id, date::text AS date
        FROM expedition_divers WHERE idcommande_client IN ${sql(ids)}`,
  ])
  const suivis = await suiviDesAvis(avis.map((a) => Number(a.id)), divers.map((d) => Number(d.id)), sql)
  const ajouter = (type: 'avis' | 'avis_divers', r: { idcommande: number; id: number; date: string | null }) => {
    const liste = out.get(Number(r.idcommande)) ?? []
    liste.push({ date: r.date ? r.date.slice(0, 10) : null, suivi: suiviExpedition(suivis.get(cleAvis(type, Number(r.id)))) })
    out.set(Number(r.idcommande), liste)
  }
  for (const a of avis) ajouter('avis', a)
  for (const d of divers) ajouter('avis_divers', d)
  return out
}

// ── Detail ──────────────────────────────────────────────────

function adresse(row: any): Adresse | null {
  if (!row) return null
  const t = (v: unknown) => String(v ?? '').trim()
  return {
    nom: t(row.nom),
    lignes: [row.adresse1, row.adresse2, row.adresse3].map(t).filter(Boolean),
    cp: t(row.cp),
    ville: t(row.ville),
    pays: t(row.pays),
  }
}

async function lireAdresse(id: number): Promise<Adresse | null> {
  if (!(id > 0)) return null
  if (isAdresseADefinir(id)) return null
  const rows = await query<any>(`SELECT IDadresse, nom, adresse1, adresse2, adresse3, cp, ville, pays FROM adresse WHERE IDadresse = ${id}`)
  const fixed = await fixEncoding(rows, 'adresse', 'IDadresse', ['nom', 'adresse1', 'adresse2', 'adresse3', 'ville', 'pays'])
  return adresse(withAdresseADefinir(fixed[0] ?? null))
}

async function libelle(table: 'mode_paiement' | 'echeance', id: number): Promise<string | null> {
  if (!(id > 0)) return null
  const pk = table === 'mode_paiement' ? 'IDmode_paiement' : 'IDecheance'
  const rows = await fixEncoding(await query<any>(`SELECT ${pk}, libelle FROM ${table} WHERE ${pk} = ${id}`), table, pk, ['libelle'])
  return String(rows[0]?.libelle ?? '').trim() || null
}

/** IDref_fini → the client's IDdesignation_client, when the client has exactly one live designation of it. */
async function designationsParRef(idClient: number): Promise<Map<number, number>> {
  // « Live » = neither archived nor a hidden « Reference Associée » row: the portal has no page for
  // those (isShopDesignation), so an order line must not link to one (LIVA #1430). The two flags are
  // accented columns: read off a SELECT * by prefix, never named.
  const rows = (await query<Record<string, unknown>>(
    `SELECT * FROM designation_client WHERE IDclient = ${idClient}`,
  )).filter((r) => !Number(pickVal(r, /^archiv/i)) && !Number(pickVal(r, /^cach/i)))
  const seen = new Map<number, number[]>()
  for (const r of rows) {
    const ref = Number(r.IDref_fini) || 0
    if (ref > 0) seen.set(ref, [...(seen.get(ref) ?? []), Number(r.IDdesignation_client)])
  }
  return new Map([...seen].filter(([, ids]) => ids.length === 1).map(([ref, ids]) => [ref, ids[0]]))
}

async function expeditionsCommande(idCommande: number): Promise<{ expeditions: Expedition[]; leIds: number[]; diversIds: number[] }> {
  const [heads, diversHeads] = await Promise.all([
    query<{ IDexpedition: number; dexp: string | null; IDtransporteur: number | null; IDadresse: number | null }>(
      `SELECT IDexpedition, DATE AS dexp, IDtransporteur, IDadresse FROM expedition WHERE IDcommande_client = ${idCommande} AND IDsociete = 1`,
    ),
    query<{ IDexpedition_divers: number; dexp: string | null; IDtransporteur: number | null; IDadresse: number | null }>(
      `SELECT IDexpedition_divers, DATE AS dexp, IDtransporteur, IDadresse FROM expedition_divers WHERE IDcommande_client = ${idCommande}`,
    ),
  ])
  const le = await queryIn<{ IDligne_expedition: number; IDexpedition: number }>(heads.map((h) => Number(h.IDexpedition)),
    (ids) => `SELECT IDligne_expedition, IDexpedition FROM ligne_expedition WHERE IDexpedition IN (${ids})`)
  const leIds = le.map((r) => Number(r.IDligne_expedition)).filter((x) => x > 0)
  const expParLe = new Map(le.map((r) => [Number(r.IDligne_expedition), Number(r.IDexpedition)]))
  const [fini, ecru, cartons, transporteurs, suivis] = await Promise.all([
    queryIn<{ le: number; metrage: number | null; poids: number | null }>(leIds,
      (ids) => `SELECT IDligne_expedition AS le, metrage, poids FROM stock_fini WHERE IDligne_expedition IN (${ids})`),
    queryIn<{ le: number; metrage: number | null; poids: number | null }>(leIds,
      (ids) => `SELECT IDligne_expedition_ETM AS le, metrage, poids FROM stock_ecru WHERE IDligne_expedition_ETM IN (${ids})`),
    queryIn<{ IDexpedition_divers: number }>(diversHeads.map((h) => Number(h.IDexpedition_divers)),
      (ids) => `SELECT IDexpedition_divers FROM ligne_expedition_divers WHERE IDexpedition_divers IN (${ids})`),
    resolveTransporteurNamesCC([...heads, ...diversHeads].map((h) => Number(h.IDtransporteur) || 0)),
    suiviDesAvis(heads.map((h) => Number(h.IDexpedition)), diversHeads.map((h) => Number(h.IDexpedition_divers))),
  ])

  const acc = new Map<number, { n: number; metrage: number; poids: number }>()
  for (const r of [...fini, ...ecru]) {
    const exp = expParLe.get(Number(r.le)) ?? 0
    if (!exp) continue
    const a = acc.get(exp) ?? { n: 0, metrage: 0, poids: 0 }
    a.n += 1
    a.metrage += Number(r.metrage) || 0
    a.poids += Number(r.poids) || 0
    acc.set(exp, a)
  }
  const colis = new Map<number, number>()
  for (const c of cartons) colis.set(Number(c.IDexpedition_divers), (colis.get(Number(c.IDexpedition_divers)) ?? 0) + 1)

  const expeditions: Expedition[] = [
    // A shipment with no roll yet is one being prepared: not the customer's news.
    ...heads.filter((h) => acc.has(Number(h.IDexpedition))).map((h): Expedition => {
      const a = acc.get(Number(h.IDexpedition))!
      return {
        numero: Number(h.IDexpedition),
        kind: 'formelle',
        date: isoDate(h.dexp),
        transporteur: transporteurs.get(Number(h.IDtransporteur) || 0) || null,
        nbRouleaux: a.n,
        nbColis: 0,
        metrage: round2(a.metrage),
        poids: round2(a.poids),
        suivi: suiviExpedition(suivis.get(cleAvis('avis', Number(h.IDexpedition)))),
        bon: !isAdresseADefinir(Number(h.IDadresse) || 0),
      }
    }),
    ...diversHeads.filter((h) => colis.has(Number(h.IDexpedition_divers))).map((h): Expedition => ({
      numero: Number(h.IDexpedition_divers),
      kind: 'divers',
      date: isoDate(h.dexp),
      transporteur: transporteurs.get(Number(h.IDtransporteur) || 0) || null,
      nbRouleaux: 0,
      nbColis: colis.get(Number(h.IDexpedition_divers)) ?? 0,
      metrage: 0,
      poids: 0,
      suivi: suiviExpedition(suivis.get(cleAvis('avis_divers', Number(h.IDexpedition_divers)))),
      bon: !isAdresseADefinir(Number(h.IDadresse) || 0),
    })),
  ].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.numero - a.numero)
  return { expeditions, leIds, diversIds: diversHeads.map((h) => Number(h.IDexpedition_divers)) }
}

/** Definitive invoices and credit notes of the order's shipments (ETM links them through ligne_facture →
 *  ligne_expedition; divers through facture.IDexpedition_divers). No proforma. Invoices keyed before that link
 *  existed can't be found. Only those billed to this client: the list is also what may be downloaded. */
async function facturesCommande(idClient: number, leIds: number[], diversIds: number[]): Promise<FactureCommande[]> {
  const viaLignes = await queryIn<{ IDfacture: number }>(leIds,
    (ids) => `SELECT IDfacture FROM ligne_facture WHERE IDligne_expedition IN (${ids})`)
  const viaDivers = await queryIn<{ IDfacture: number }>(diversIds,
    (ids) => `SELECT IDfacture FROM facture WHERE IDexpedition_divers IN (${ids})`)
  const rows = await queryIn<{ IDfacture: number; numero: number | null; DATE: string | null; TYPE: number | null; IDsociete: number | null; IDclient: number | null }>(
    [...viaLignes, ...viaDivers].map((r) => Number(r.IDfacture)),
    (ids) => `SELECT IDfacture, numero, DATE, TYPE, IDsociete, IDclient FROM facture WHERE IDfacture IN (${ids})`)
  return rows
    .filter((r) => Number(r.IDsociete) === 1 && Number(r.IDclient) === idClient)
    .map((r): FactureCommande => ({
      id: Number(r.IDfacture),
      numero: r.numero != null ? Number(r.numero) : null,
      date: isoDate(r.DATE),
      type: Number(r.TYPE) === 2 ? 'avoir' : 'facture',
    }))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || (b.numero ?? 0) - (a.numero ?? 0))
}

/** One order of the client, or null — also when it exists but belongs to someone else, or is a donation. */
export async function commandeClient(idClient: number, idCommande: number): Promise<CommandeDetail | null> {
  const rows = await query<any>(
    `SELECT IDcommande_client, IDclient, IDsociete, IDcommande_ETM, numero, date_commande, ref_client, commentaire,
            IDadresse_livraison, IDadresse_facturation, IDmode_paiement, IDecheance, remise, frais_port, est_soldee, donation
     FROM commande_client WHERE IDcommande_client = ${idCommande}`,
  )
  const h = (await fixEncoding(rows, 'commande_client', 'IDcommande_client', ['ref_client', 'commentaire']))[0] as any
  if (!h || Number(h.IDclient) !== idClient || Number(h.IDsociete) !== 1 || Number(h.IDcommande_ETM) !== 0 || Number(h.donation) === 1) return null
  if (await estEnPreparation(idCommande)) return null

  const lignesRaw = await query<LigneRow>(
    `SELECT ${LIGNE_COLS} FROM ligne_commande_client WHERE IDcommande_client = ${idCommande} ORDER BY IDligne_commande_client`,
  )
  const lignes = lignesRaw
  const soldee = Number(h.est_soldee) === 1

  // The gauge's stages (order screen: `avancement`), open orders only: a closed one has nothing left to follow.
  const mesurable = (l: LigneRow) => Number(l.type_kind) !== 3 && (Number(l.unite) === 1 || Number(l.unite) === 3)
  const agregats = new Map<number, AgregatLigne>()
  const [maps, expedie, fil, designations, variations, livraison, facturation, modePaiement, echeance, exp] = await Promise.all([
    resolveLineLabels(lignes.map((l) => ({ IDreference: l.IDreference, IDcolori: l.IDcolori, type_kind: Number(l.type_kind) || 0 }))),
    expedieParLigne(lignes, agregats),
    soldee
      ? new Map<number, number>()
      : filReserveParLigne(lignes.filter(mesurable).map((l) => ({
        id: Number(l.IDligne_commande_client), typeKind: Number(l.type_kind) || 0, refId: Number(l.IDreference) || 0,
        coloriId: Number(l.IDcolori) || 0, unite: Number(l.unite) || 0,
      }))),
    designationsParRef(idClient),
    resolveDiversVariations(lignes.filter((l) => Number(l.type_kind) === 3).flatMap((l) => [Number(l.IDVariation1) || 0, Number(l.IDVariation2) || 0])),
    lireAdresse(Number(h.IDadresse_livraison) || 0),
    lireAdresse(Number(h.IDadresse_facturation) || 0),
    libelle('mode_paiement', Number(h.IDmode_paiement) || 0),
    libelle('echeance', Number(h.IDecheance) || 0),
    expeditionsCommande(idCommande),
  ])
  const factures = await facturesCommande(idClient, exp.leIds, exp.diversIds)

  const lignesOut = lignes.map((l): LigneCommande => {
    const typeKind = Number(l.type_kind) || 0
    const refId = Number(l.IDreference) || 0
    const quantite = Number(l.quantite) || 0
    const prix = Number(l.prix) || 0
    const e = expedie.get(Number(l.IDligne_commande_client)) ?? null
    const type = typeKind === 3 ? 'divers' : typeKind === 1 ? 'ecru' : 'fini'
    return {
      id: Number(l.IDligne_commande_client),
      type,
      reference: resolveRefLabel(maps, refId, typeKind).label.trim(),
      // A line still waiting for its étude coloris says so, never the étude's internal libellé.
      coloris: !(Number(l.IDcolori) > 0) && Number(l.IDetude_col) > 0
        ? LIBELLE_COLORIS_EN_ETUDE
        : resolveColorisLabel(maps, Number(l.IDcolori) || 0, typeKind, refId).trim() || null,
      variantes: type === 'divers'
        ? [Number(l.IDVariation1) || 0, Number(l.IDVariation2) || 0].map((v) => (v > 0 ? variations.get(v)?.trim() : '')).filter((v): v is string => !!v)
        : [],
      idCatalogue: type === 'fini' ? (designations.get(refId) ?? null) : null,
      quantite,
      unite: uniteLabel(l.unite),
      prix: Math.round(prix * 10_000) / 10_000,
      montant: round2(quantite * prix),
      expeditionPrevue: isoDate(l.date_livraison),
      surAppel: estSurAppel(l),
      expedie: e,
      statut: soldee && statutLigne(quantite, e) !== 'expediee' ? 'soldee' : statutLigne(quantite, e),
      avancement: (() => {
        const a = agregats.get(Number(l.IDligne_commande_client))
        if (soldee || e === null || !mesurable(l)) return null
        const m = lineDim(Number(l.unite)) === 'metrage'
        return avancementLigne(quantite, e, {
          pret: a ? (m ? a.pret_metrage : a.pret_poids) : 0,
          ennoblissement: a ? (m ? a.enno_metrage : a.enno_poids) : 0,
          tricotage: a ? (m ? a.trico_metrage : a.trico_poids) : 0,
        }, fil.get(Number(l.IDligne_commande_client)) ?? 0)
      })(),
    }
  })
  const statuts = lignesOut.map((l) => l.statut)
  const montantHt = round2(lignesOut.reduce((s, l) => s + l.montant, 0))
  const remise = round2(Number(h.remise) || 0)
  const fraisPort = round2(Number(h.frais_port) || 0)
  const reste = soldee
    ? { prochaineExpedition: null, surAppel: 0 }
    : resteAPartir(lignesOut.map((l) => ({ statut: l.statut, date: l.expeditionPrevue, surAppel: l.surAppel })))

  const statut = statutCommande(soldee, statuts)
  return {
    id: idCommande,
    numero: h.numero != null ? Number(h.numero) : null,
    date: isoDate(h.date_commande),
    refClient: String(h.ref_client ?? '').trim() || null,
    statut,
    livraison: livraisonCommande(statut, exp.expeditions),
    nbLignes: lignesOut.length,
    lignesExpediees: statuts.filter((s) => s === 'expediee').length,
    montantHt,
    prochaineExpedition: reste.prochaineExpedition,
    surAppel: reste.surAppel,
    commentaire: stripRtf(h.commentaire ?? '').trim() || null,
    adresseLivraison: livraison,
    adresseFacturation: facturation,
    modePaiement,
    echeance,
    remise,
    fraisPort,
    netHt: round2(montantHt - remise + fraisPort),
    lignes: lignesOut,
    expeditions: exp.expeditions,
    factures,
  }
}

/** The order confirmation PDF — the document Malterre sends the customer (Clients › Commandes « PDF »), or null when
 *  the order isn't this client's. Same ownership rule as commandeClient. */
export async function confirmationCommandePdf(idClient: number, idCommande: number): Promise<{ numero: string | null; pdf: Buffer } | null> {
  if (!(await commandeDuClient(idClient, idCommande))) return null
  const data = await buildClientPdfData(idCommande)
  if (!data) return null
  return { numero: data.numero || null, pdf: await renderClientPdfBuffer(data) }
}

/** The order is this client's to see: the ownership rule of commandeClient, for its documents. */
async function commandeDuClient(idClient: number, idCommande: number): Promise<boolean> {
  const rows = await query<{ IDclient: number; IDsociete: number; IDcommande_ETM: number; donation: number | null }>(
    `SELECT IDclient, IDsociete, IDcommande_ETM, donation FROM commande_client WHERE IDcommande_client = ${idCommande}`,
  )
  const h = rows[0]
  if (!h || Number(h.IDclient) !== idClient || Number(h.IDsociete) !== 1 || Number(h.IDcommande_ETM) !== 0 || Number(h.donation) === 1) return false
  return !(await estEnPreparation(idCommande))
}

/** An invoice or avoir of the order, as the PDF Malterre sends — null when the order isn't this client's, or when
 *  the invoice isn't one of those the order's page lists (another order's, another client's, a proforma). */
export async function facturePdfCommande(
  idClient: number, idCommande: number, idFacture: number,
): Promise<{ numero: string; type: 'facture' | 'avoir'; pdf: Buffer } | null> {
  if (!(await commandeDuClient(idClient, idCommande))) return null
  const exp = await expeditionsCommande(idCommande)
  const factures = await facturesCommande(idClient, exp.leIds, exp.diversIds)
  if (!factures.some((f) => f.id === idFacture)) return null
  const doc = await factureDefinitivePdfEtm(idFacture)
  return doc ? { numero: doc.numero, type: doc.type === 2 ? 'avoir' : 'facture', pdf: doc.pdf } : null
}

/** The bon de livraison of one of the order's shipments, as the PDF Malterre sends — null when the order isn't this
 *  client's, when the shipment isn't one of those the order's page lists, or while its address is « À définir ». */
export async function bonLivraisonPdfCommande(
  idClient: number, idCommande: number, kind: Expedition['kind'], numero: number,
): Promise<{ numero: number; pdf: Buffer } | null> {
  if (!(await commandeDuClient(idClient, idCommande))) return null
  const { expeditions } = await expeditionsCommande(idCommande)
  if (!expeditions.some((e) => e.kind === kind && e.numero === numero && e.bon)) return null
  if (kind === 'divers') {
    const data = await buildBlDiversPdfData(numero)
    return data ? { numero, pdf: await renderBlDiversPdfBuffer(data) } : null
  }
  const data = await buildBlPdfData(numero)
  return data ? { numero, pdf: await renderBlPdfBuffer(data) } : null
}
