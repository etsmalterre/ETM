// Commandes client — customer orders (commande_client / ligne_commande_client).
// The central client-facing screen: manage orders and RESERVE finished/écru
// stock rolls to each order line (the "Stock Affecté à la commande" ↔ "Stock
// disponible" affectation). Mirrors the structure of commandes-sous-traitant.ts
// but for the ETM client ledger — there is NO TRM cross-ledger mirror here
// (the sst route writes INTO commande_client; this route IS that table).
//
// Hard rules baked in (verified against live data + CLAUDE.md HFSQL section):
//  - ETM scope: every read/write is IDsociete = 1 AND IDcommande_ETM = 0
//    (IDsociete=2 rows are TRM mirrors, owned by the sister-company view).
//  - numero allocator: MAX(numero)+1 WHERE IDsociete=1, with a retry loop.
//  - Accented commande_client columns (archivé/expedié/envoyé_client) and
//    ligne columns (delai_annoncé/déverrouiller) are NEVER named in SQL — the
//    Linux iODBC bridge can't tokenize them. SELECT * + prune for reads;
//    omit on writes (HFSQL zero-fills).
//  - `SELECT * FROM client` returns 0 rows on this driver — explicit columns only.
//  - ligne_commande_client.TYPE is a reserved word (alias `TYPE AS type_kind`,
//    write uppercase) and IDcolori is lowercase (not IDColoris).
//  - Line polymorphism: type 1 = écru (ref_ecru + colori_ecru), 2 = fini
//    (ref_fini + coloris by avec_teinture), 3 = divers (ref_divers, display-only).
//  - unite enum: 1 = Kg (poids), 3 = Ml (metrage), 4 = U, 5 = m². The
//    affectation gauge sums poids for Kg lines, metrage for Ml lines.
//  - Reservation pointer: stock_ecru.IDligne_commande_client /
//    stock_fini.IDligne_commande_client (distinct from the sst affectation).

import { rouleauxEstimesParLigne, type RouleauxEstimes } from '../lib/rouleaux-estimes.js'
import { ecruATransferer, faitsLignesClient, filAttenduLe, statutLigneClient, type EtatLigneClient, type FaitsLigneClient } from '../lib/statut-ligne-client.js'
import { attendEtude, dateEnEtude, etudesParId, etudeUrgence, refusLienEtude, LIBELLE_COLORIS_EN_ETUDE, MENTION_DELAI_EN_ETUDE } from '../lib/etude-ligne-client.js'
import { nomUtilisateur } from '../lib/stock-fini-mesures.js'
import { mpsPg } from '../lib/mps-pg.js'
import { LIBELLE_ETAPE_COMMANDE, etatCommande, lireCommandesEnnoblissement } from '../lib/cycle-ennoblissement.js'
import {
  reservationsDesLignes, lignesCommandeFil, fixerReservation,
  etatReservation, compteDansReserve, RefusReservation, plafondReservation, DEPASSEMENT_RESERVATION, type FilAttendu,
} from '../lib/reservation-fil.js'
import {
  lotsLibres, planLancement, ecrireAffectation, messageFilNonCouvert, nomsFils, filsALancer, ordreDeService, filNonReserve,
  avecLignesJointes, ecruCouvertParReservation, type LotLibre, type PaireFil,
} from '../lib/lancement-tricotage.js'
import { memeTricot, ordreAutresLignes, raisonRefusTricot, type AutreLigneTricot } from '../lib/trico-autres-lignes.js'
import { ciblesDuLot, planArbitrage, appliquerArbitrage, RefusArbitrage, sourcesTricotage, fixerFilEnTricotage, fixerPartTricotage, lectureTricotage, resteATricoterPour, type CibleArbitrage, type EffetArbitrage } from '../lib/engagement-tricotage.js'
import { partsTricotage, filEngageSansPart } from '../lib/parts-tricotage.js'
import { noterCommandeSst } from '../lib/journal-commande-sst.js'
import { freinteTricotage, freintesTricotage, origineFreinte, filPourEcru, ecruPourFil, besoinFil, MARGE_SECURITE_FIL, ARRONDI_FIL_KG } from '../lib/freinte-tricotage.js'
import { avancementCommande, commandeIncomplete, etatAffiche, modeLivraisonDe, relanceAppelDe, relanceAppelLe, urgenceCommande, urgenceLigne, type LigneUrgence, type UrgenceCommande } from '../lib/urgence-commande-client.js'
import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import { refusEcruEnMl, rendementVenteEcru, loadRendementsVenteEcru, loadRendementVenteEcru } from '../lib/unite-ecru.js'
import { TYPE_DIVERS, loadUniteRefDivers, uniteLigneDivers } from '../lib/unite-divers.js'
import multer from 'multer'
import { renderToBuffer } from '@react-pdf/renderer'
import React from 'react'
import { query, queryRaw, fixEncoding } from '../lib/hfsql-auto.js'
import { CommandeClientPdf, type CommandeClientPdfData } from '../lib/pdf/CommandeClientPdf.js'
import { FacturePdf, type FacturePdfData } from '../lib/pdf/FacturePdf.js'
import { formatSirenForDocument } from '../lib/siren.js'
import { CGV_ATTACHMENT_FILENAME, CGV_MENTION, cgvAttachment, getCgvPdf } from '../lib/cgv.js'
import { ValeurDonationPdf } from '../lib/pdf/ValeurDonationPdf.js'
import { buildDonationValeurData, type DonationValeurPdfData } from '../lib/donation-valeur.js'
import { attachDonationSql, detachDonationSql, planDonationSet } from '../lib/donation-pieces.js'
import { FINI_EXPEDIABLE_SQL, finiNonValideRefus, isFiniExpediable, refsExpedieesDesReception } from '../lib/fini-expediable.js'
import { LIEU_MALTERRE, refusLieuExpedition } from '../lib/lieu-expedition.js'
import { cloturerCommande, lireALiberer } from '../lib/cloture-commande-client.js'
import { calcLignePriceClient, expiredContractMessage } from '../lib/pricing-ligne-client.js'
import { cotesARevoir, appliquerReprix } from '../lib/reprix-associes.js'
import { appliquerPrixDestockage, prixDestockage, type PrixDestockage } from '../lib/prix-destockage.js'
import { prixUnitOf, resolveLigneTarifMode } from '../lib/tarif-client.js'
import { calcTarifSST } from '../lib/pricing-sst.js'
import { loadClientTvaRate, loadMentionTva } from '../lib/tva.js'
import { sendMail } from '../lib/gmail.js'
import { getUserEmail } from '../lib/user-emails.js'
import { stripRtf, wrapRtf } from '../lib/rtf-utils.js'
import { userHasPermission } from '../lib/permissions.js'
import { isEffectiveAdmin } from '../lib/auth.js'
import { IS_WINDOWS, esc, n, dateDigits as dateStr, addWorkingDays, canNameAccented } from '../lib/sst-shared.js'
import { resolveSstAdresses } from '../lib/sst-adresses.js'
import { createKnitOrder, TRICOTAGE_MALTERRE_ID } from './commandes-sous-traitant.js'
import { computeDateEcheance, loadEcheanceRule } from './factures.js'
import { repairAliased, repairAllJoins } from './stock-fini.js'
import { notesTricoteurParFini } from '../lib/notes-tricoteur.js'
import { suivilotsDesFinis } from '../lib/suivilot-fini.js'
import { fetchDefectsByEcru, defautSummary, type DefautQualite } from './stock-ecru.js'
import { adjustDiversStock, loadDiversItems, type DiversItem } from './expeditions.js'
import { refusStockDivers, stockDiversManquant } from '../lib/stock-divers-dispo.js'
import { consumedEcruIds, finiIdsByComponentEcru, mergedComponentEcruIds } from '../lib/fini-sources.js'
import { kgATricoterParLigne } from '../lib/tricotage-restant.js'
import { reserverPiecesTricotees } from '../lib/repartition-tricotage.js'
import { reservationsClient } from '../lib/reservations-client.js'
import { ECRU_CONSUMED_ERROR, ennoSupplyBuckets, liveEcruRolls, type EnnoEcruRow } from '../lib/ennoblissement-supply.js'
import {
  ECRU_AT_DYER_MESSAGE, RESERVATION_MISFIT_ERROR, ecruStillAtDyer, findReservationMisfits, misfitMessage, reservationFitsDyeLine,
} from '../lib/reservation-teinture.js'
import { colorisEcruDeBase } from '../lib/ecru-de-base.js'
import { chargerAutresLignes } from '../lib/enno-autres-lignes.js'
import { adresseADefinirRow, isAdresseADefinir, withAdresseADefinir } from '../lib/adresse-a-definir.js'
import { filEtmSql } from '../lib/fil-gere-etm.js'
import { appliquerDateLignes, codeDepartLigne, DEPARTS_LIGNE, departLigne, EXPEDITION_DEFAUT, expeditions, fixerExpedition, type Expedition } from '../lib/mode-expedition.js'
import { commandesEnPreparation, estEnPreparation, mettreEnPreparation, refuseSiEnPreparation, validation, validerCommande } from '../lib/preparation-commande.js'
import { enregistrerReport, estUnReport, IMPUTABLES, reportsLigne } from '../lib/report-ligne-client.js'
import { ETAPES_LANCEMENT, URGENCE_PREVUE_MAX_J, datesLancement, fixerDateLancement, fixerUrgenceSansDate, historiqueLancement, leverAuLancement, urgencesSansDate, versDatePg, type EtapeLancement, type Lancement } from '../lib/lancement-ligne.js'
import { besoinsParStade, type StadesLigne } from '../lib/besoin-stades.js'
import { aujourdhuiYmd, dateSouhaiteeUrgence, delaiAuPlusTot, ennoblissementApresTricotage, etapeALancer, FIL_ESTIME_JOURS, partenairesParDefaut, type DelaiAuPlusTot, type EtapePressee, type UrgenceEtape } from '../lib/delai-au-plus-tot.js'
import { demanderUrgence, enAttenteDeReponse, refusUrgenceNouvelleLigne, URGENCE_ENNOBLISSEUR_MIN_J, UrgenceRefusee, urgencesLignes } from '../lib/urgence-sst.js'
import { urgencesLignesFil } from '../lib/urgence-fil.js'
import { ajouterJoursOuvres, joursOuvresEntre } from '../lib/jours-ouvres.js'
import { ecrireFichier, ecrireFichierOuAnnuler } from '../lib/fichier-binaire.js'

const upload = multer({ storage: multer.memoryStorage() })
export const commandesClientRouter: RouterType = Router()

// type_doc 7 = "commande client" — the bon de commande type for the
// envoi_email audit log and the ged document allowlist (verified live).
// Exported because TRM's confirmation de commande logs into the same ledger:
// `commande_client` is one table for both sociétés, so an id can only ever
// belong to one of them and the two apps' rows can't collide.
export const TYPE_DOC_COMMANDE_CLIENT = 7

// ── Small SQL/format helpers (copied from commandes-sous-traitant.ts) ──

/** SQL literal for a user-supplied text value. Pure ASCII → quoted literal;
 *  anything with accents → Latin-1 hex literal (the Linux iODBC bridge
 *  corrupts raw multi-byte UTF-8 embedded in a SQL line). */
function sqlText(value: string | null | undefined): string {
  const v = (value ?? '').toString()
  if (v === '') return "''"
  if (/^[\x09\x0A\x0D\x20-\x7E]*$/.test(v)) return `'${esc(v)}'`
  const ascii = v
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/ /g, ' ')
  const bytes = Buffer.from(
    Array.from(ascii, (ch) => {
      const c = ch.codePointAt(0) ?? 0x3f
      return c <= 0xff ? c : 0x3f
    }),
  )
  return `x'${bytes.toString('hex')}'`
}

function nowHfsqlDatetime(): string {
  const d = new Date()
  const pad = (x: number, w = 2) => String(x).padStart(w, '0')
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.` +
    `${pad(d.getMilliseconds(), 3)}`
  )
}

const FRENCH_MONTHS = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
] as const

function formatHfsqlDateLongFr(raw: string | null | undefined): string {
  if (!raw) return ''
  const s = String(raw)
  if (!/^\d{8}$/.test(s)) return ''
  const day = parseInt(s.slice(6, 8), 10)
  const month = parseInt(s.slice(4, 6), 10)
  const year = s.slice(0, 4)
  if (month < 1 || month > 12) return ''
  return `${day} ${FRENCH_MONTHS[month - 1]} ${year}`
}

function formatHfsqlDateFr(raw: string | null | undefined): string {
  if (!raw) return ''
  const s = String(raw)
  if (/^\d{8}$/.test(s)) return `${s.slice(6, 8)}/${s.slice(4, 6)}/${s.slice(0, 4)}`
  return ''
}

function cleanAddrField(s: string | null | undefined): string | null {
  if (!s) return null
  const t = String(s).trim()
  if (!t) return null
  if (/^[.\-_·•\s]+$/.test(t)) return null
  return t
}

/** Decode an ODBC value (ArrayBuffer / string) to a JS string. */
function decode(v: unknown): string | null {
  if (v instanceof ArrayBuffer) return Buffer.from(v).toString('utf8')
  if (typeof v === 'string') return v
  return null
}

/** Normalise for accent-insensitive contains-matching (search). */
function norm(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

// ── Line unit + dimension semantics ──────────────────────
// unite enum (hardcoded WinDev combo; no lookup table). Verified empirically:
// Kg lines track stock poids, Ml lines track stock metrage.

export function uniteLabel(u: number | null | undefined): string {
  switch (Number(u)) {
    case 1: return 'Kg'
    case 3: return 'Ml'
    case 4: return 'unité'
    case 5: return 'm²'
    default: return ''
  }
}

/** Which roll dimension a line's quantite is measured in. */
export function lineDim(unite: number | null | undefined): 'metrage' | 'poids' {
  return Number(unite) === 3 ? 'metrage' : 'poids'
}

/** Roll kind a line reserves: type 1 → écru, type 2 → fini, else none. */
export function lineStockKind(typeKind: number): 'ecru' | 'fini' | 'none' {
  if (typeKind === 1) return 'ecru'
  if (typeKind === 2) return 'fini'
  return 'none'
}

// ── Lifecycle helpers ────────────────────────────────────

async function loadCommandeSoldee(commandeId: number): Promise<number | null> {
  const rows = await query<{ est_soldee: number | null }>(
    `SELECT est_soldee FROM commande_client WHERE IDcommande_client = ${commandeId}`,
  )
  if (rows.length === 0) return null
  return rows[0].est_soldee ?? 0
}

async function loadCommandeIdForLine(lineId: number): Promise<number | null> {
  const rows = await query<{ IDcommande_client: number }>(
    `SELECT IDcommande_client FROM ligne_commande_client WHERE IDligne_commande_client = ${lineId}`,
  )
  if (rows.length === 0) return null
  return Number(rows[0].IDcommande_client) || null
}

/** A piece attached to a donation has left stock (#1154) — reserving it to a
 *  client line would only re-create the invisible gauge inflation of LIVA
 *  #1173. The pools already hide donated pieces; this catches a stale tab. */
function refuseIfDonated(res: Response, IDcommande_donation: unknown): boolean {
  if ((Number(IDcommande_donation) || 0) <= 0) return false
  res.status(409).json({ error: 'piece_donnee', message: 'Cette pièce est attachée à une commande de donation : elle ne peut plus être affectée à une commande client.' })
  return true
}

/** A fini roll flagged « don » in Finis › Stock is set aside for a gift
 *  (#1276): it may go on a donation order, never on a client line. Only NEW
 *  links are refused — a roll already on the line keeps its link. */
function refuseIfADonner(res: Response, don: unknown): boolean {
  if (!(Number(don) > 0)) return false
  res.status(409).json({ error: 'piece_a_donner', message: 'Ce rouleau est marqué « à donner » : il ne peut être joint qu’à une commande de donation.' })
  return true
}

function refuseIfSoldee(res: Response, est_soldee: number | null): boolean {
  if (est_soldee === 1) {
    res.status(409).json({
      error: 'commande_soldee',
      message: 'Commande soldée — rouvrir la commande pour la modifier.',
    })
    return true
  }
  return false
}

/** Next numero for the ETM client ledger (IDsociete=1). Legacy data has gaps,
 *  so MAX+1 matches the allocator; concurrent POSTs retry on collision. */
async function nextNumero(): Promise<number> {
  const r = await query<{ m: number | null }>(
    `SELECT MAX(numero) AS m FROM commande_client WHERE IDsociete = 1`,
  )
  return (Number(r[0]?.m) || 0) + 1
}

type EtatCommande = {
  urgence: UrgenceCommande | null
  avancement: EtatLigneClient | null
  etats: EtatLigneClient[]
  /** how the order leaves (lib/mode-expedition.ts) */
  expedition: Expedition
  /** « ensemble »: the latest D of its lines still to ship, null when one has none */
  depart: string | null
}

/** Each open order's state (lib/urgence-commande-client.ts): the line status ladder over all the
 *  given lines, batched, then per order what there is to do and when (urgence) and where it stands
 *  (avancement). Closed orders are not passed in: neutral and « soldée ». */
async function etatCommandesOuvertes(lignes: any[], relanceParCommande: Map<number, number>): Promise<Map<number, EtatCommande>> {
  const out = new Map<number, EtatCommande>()
  if (lignes.length === 0) return out
  const diversCmds = lignes.filter((l) => Number(l.type_kind) === 3).map((l) => Number(l.IDcommande_client))
  const [diversShipped, diversStock] = await Promise.all([
    diversShippedByCommandes(diversCmds),
    // Nothing leaves without stock: a divers line short of it waits for it (« attente stock »).
    diversStockByArticle(lignes.filter((l) => Number(l.type_kind) === 3).map((l) => Number(l.IDreference) || 0)),
  ])
  const faits = await faitsLignesClient(lignes.map((l) => {
    const typeKind = Number(l.type_kind) || 0
    return {
      id: Number(l.IDligne_commande_client) || 0,
      typeKind,
      refId: Number(l.IDreference) || 0,
      unite: Number(l.unite) || 0,
      quantite: Number(l.quantite) || 0,
      soldee: false,
      expedieDivers: typeKind === 3
        ? (diversShipped.get(Number(l.IDcommande_client))?.get(diversKey(Number(l.IDreference) || 0, Number(l.IDVariation1) || 0, Number(l.IDVariation2) || 0)) ?? 0)
        : undefined,
    }
  }))
  const [etudes, lancements, sansDate, exps] = await Promise.all([
    etudesParId(lignes.map((l) => Number(l.IDetude_col) || 0)),
    datesLancement(lignes.map((l) => Number(l.IDligne_commande_client) || 0)),
    urgencesSansDate(lignes.map((l) => Number(l.IDligne_commande_client) || 0)),
    expeditions(lignes.map((l) => Number(l.IDcommande_client) || 0)),
  ])
  // A launch date planned too late is red now, unless it is planned « en urgence » and that holds the
  // client's date (lib/urgence-commande-client.ts, lib/lancement-ligne.ts).
  const aujourdhui = aujourdhuiYmd()
  const planifies = await lancementsPlanifies(lignes
    .filter((l) => faits.get(Number(l.IDligne_commande_client)) && statutLigneClient(faits.get(Number(l.IDligne_commande_client))!, '').etat === 'a_lancer')
    .map((l) => ({
      id: Number(l.IDligne_commande_client) || 0, typeKind: Number(l.type_kind) || 0, refId: Number(l.IDreference) || 0,
      coloriId: Number(l.IDcolori) || 0, unite: Number(l.unite) || 0, quantite: Number(l.quantite) || 0,
      // Only a date still to come: from it on the line is « à lancer », red, whatever was planned.
      lancement: [lancements.get(Number(l.IDligne_commande_client))].find((x) => x && x.date > aujourdhui),
      delai: typeof l.date_livraison === 'string' ? l.date_livraison : null,
    })))
  // A line at a partner whose délai leaves no margin is red now (LIVA #1364): its earliest date from
  // where the matter is, the partners' current délais included. Only lines in production: a partner
  // order exists only on a validated order, so no Malterre reserve is counted.
  // A line waiting for its yarn too (order 3959, 2026-11-30): urgenceLigne reads the same earliest date
  // on « attente fil », and without it here the detail was red while the list card stayed neutral.
  const enProd = lignes.filter((l) => {
    const f = faits.get(Number(l.IDligne_commande_client))
    const etat = f ? statutLigneClient(f, '').etat : null
    return etat === 'tricotage' || etat === 'ennoblisseur' || etat === 'attente_fil'
  })
  const auPlusTot = new Map<number, DelaiAuPlusTot | null>()
  if (enProd.length > 0) {
    const calculs = await calculsAuPlusTot(enProd.map((l) => ({
      id: Number(l.IDligne_commande_client) || 0, typeKind: Number(l.type_kind) || 0, refId: Number(l.IDreference) || 0,
      coloriId: Number(l.IDcolori) || 0, unite: Number(l.unite) || 0, quantite: Number(l.quantite) || 0,
    })))
    for (const l of enProd) {
      const lid = Number(l.IDligne_commande_client) || 0
      const c = calculs.get(lid)
      // …with the urgency planned for the dyeing that follows a knitting in progress (LIVA #1396).
      if (c) auPlusTot.set(lid, auPlusTotDeLaLigne(c, {
        today: aujourdhui, delai: typeof l.date_livraison === 'string' ? l.date_livraison : null,
        urgencePrevue: sansDate.has(lid) && statutLigneClient(faits.get(lid)!, '').etat === 'tricotage',
      }))
    }
  }
  const parCommande = new Map<number, LigneUrgence[]>()
  for (const l of lignes) {
    const f = faits.get(Number(l.IDligne_commande_client))
    if (!f) continue
    const cid = Number(l.IDcommande_client)
    const arr = parCommande.get(cid) ?? []
    arr.push({
      etat: statutLigneClient(f, '').etat,
      typeKind: Number(l.type_kind) || 0,
      dateLivraison: typeof l.date_livraison === 'string' ? l.date_livraison : null,
      ...urgenceExpedition(exps.get(cid), l.mode_livraison),
      relanceAppel: relanceParCommande.get(cid),
      etude: etudeUrgence(Number(l.IDetude_col) || 0, Number(l.IDcolori) || 0, etudes),
      filAttenduLe: filAttenduLe(f),
      lancementLe: lancements.get(Number(l.IDligne_commande_client))?.date ?? null,
      lancementEtape: lancements.get(Number(l.IDligne_commande_client))?.etape ?? null,
      ecruATransferer: ecruATransferer(f),
      preteSiLanceLe: planifies.get(Number(l.IDligne_commande_client))?.standard?.date ?? null,
      urgencePrevue: !!lancements.get(Number(l.IDligne_commande_client))?.urgencePrevue && !!planifies.get(Number(l.IDligne_commande_client))?.urgence?.tient,
      preteAuPlusTot: auPlusTot.get(Number(l.IDligne_commande_client))?.date ?? null,
      urgenceReponseLe: urgenceEtapeDe(auPlusTot.get(Number(l.IDligne_commande_client)))?.reponseAttendue ?? null,
      urgenceChez: urgenceChezDe(auPlusTot.get(Number(l.IDligne_commande_client))),
      stockManquant: Number(l.type_kind) === 3 && stockDiversManquant(
        diversStock.get(diversKey(Number(l.IDreference) || 0, Number(l.IDVariation1) || 0, Number(l.IDVariation2) || 0)),
        f.quantite - f.expedie,
      ),
    })
    parCommande.set(cid, arr)
  }
  const today = new Date()
  for (const [cid, ls] of parCommande) {
    // Pill and tags show « planifiée »; the colour reads the computed état + its launch date.
    const affiches = ls.map((x) => etatAffiche(x.etat, x.typeKind, x.lancementLe, today, x.etude, x.stockManquant))
    const restantes = ls.filter((x) => x.etat !== 'expediee' && x.etat !== 'soldee')
    out.set(cid, {
      urgence: urgenceCommande(ls, today),
      avancement: avancementCommande(affiches, false),
      etats: [...new Set(affiches)],
      expedition: exps.get(cid) ?? EXPEDITION_DEFAUT,
      depart: exps.get(cid)?.groupee ? departDe(restantes.map((x) => x.dateLivraison)) : null,
    })
  }
  return out
}

/** Each line's shown status, as the Clients › Commandes list and line pills show it: the computed
 *  ladder (lib/statut-ligne-client.ts) read through etatAffiche (planifiée, études, attente stock).
 *  A line of a closed order is « soldée ». Used by Rapports › Commandes clients (LIVA #1446), so the
 *  report and the screen never disagree. Lines need: IDligne_commande_client, IDcommande_client,
 *  type_kind, IDreference, IDcolori, IDVariation1/2, unite, quantite, IDetude_col. */
export async function etatsAffichesLignes(lignes: any[], soldees: ReadonlySet<number>): Promise<Map<number, EtatLigneClient>> {
  const out = new Map<number, EtatLigneClient>()
  const ouvertes = lignes.filter((l) => !soldees.has(Number(l.IDcommande_client)))
  for (const l of lignes) if (soldees.has(Number(l.IDcommande_client))) out.set(Number(l.IDligne_commande_client) || 0, 'soldee')
  if (ouvertes.length === 0) return out
  const divers = ouvertes.filter((l) => Number(l.type_kind) === 3)
  const keyOf = (l: any) => diversKey(Number(l.IDreference) || 0, Number(l.IDVariation1) || 0, Number(l.IDVariation2) || 0)
  const [diversShipped, diversStock, etudes, lancements] = await Promise.all([
    diversShippedByCommandes(divers.map((l) => Number(l.IDcommande_client))),
    diversStockByArticle(divers.map((l) => Number(l.IDreference) || 0)),
    etudesParId(ouvertes.map((l) => Number(l.IDetude_col) || 0)),
    datesLancement(ouvertes.map((l) => Number(l.IDligne_commande_client) || 0)),
  ])
  const faits = await faitsLignesClient(ouvertes.map((l) => {
    const typeKind = Number(l.type_kind) || 0
    return {
      id: Number(l.IDligne_commande_client) || 0,
      typeKind,
      refId: Number(l.IDreference) || 0,
      unite: Number(l.unite) || 0,
      quantite: Number(l.quantite) || 0,
      soldee: false,
      expedieDivers: typeKind === 3 ? (diversShipped.get(Number(l.IDcommande_client))?.get(keyOf(l)) ?? 0) : undefined,
    }
  }))
  const today = new Date()
  for (const l of ouvertes) {
    const lid = Number(l.IDligne_commande_client) || 0
    const f = faits.get(lid)
    if (!f) continue
    const typeKind = Number(l.type_kind) || 0
    out.set(lid, etatAffiche(
      statutLigneClient(f, '').etat,
      typeKind,
      lancements.get(lid)?.date ?? null,
      today,
      etudeUrgence(Number(l.IDetude_col) || 0, Number(l.IDcolori) || 0, etudes),
      typeKind === 3 && stockDiversManquant(diversStock.get(keyOf(l)), f.quantite - f.expedie),
    ))
  }
  return out
}

/** How a line leaves, as the urgency rule reads it (lib/urgence-commande-client.ts): its own départ, the
 *  order's « ensemble ». */
function urgenceExpedition(e: Expedition | undefined, modeLigne: unknown): Pick<LigneUrgence, 'modeLivraison' | 'groupee'> {
  return { modeLivraison: departLigne(modeLigne), groupee: (e ?? EXPEDITION_DEFAUT).groupee }
}

/** « Ensemble »: the order leaves around the latest D of its lines still to ship; null when
 *  one of them has no date yet (or none is left). */
function departDe(dates: (string | null)[]): string | null {
  if (dates.length === 0 || dates.some((d) => !d || !/^\d{8}$/.test(d))) return null
  return (dates as string[]).reduce((m, d) => (d > m ? d : m))
}

// ── Client name resolution (batched, flat — never SELECT *) ──

export async function resolveClientNames(clientIds: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const ids = Array.from(new Set(clientIds.filter((x) => x > 0)))
  if (ids.length === 0) return out
  const rows = await query<{ IDclient: number; nom: string | null }>(
    `SELECT IDclient, nom FROM client WHERE IDclient IN (${ids.join(',')})`,
  )
  const fixed = await fixEncoding(rows, 'client', 'IDclient', ['nom'])
  for (const r of fixed) out.set(Number(r.IDclient), (r.nom ?? '').toString().trim())
  return out
}

/** Each client's « relance sur appel » delay in days (client.relance_sur_appel, 0 = default). */
async function relanceAppelParClient(clientIds: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>()
  const ids = Array.from(new Set(clientIds.filter((x) => x > 0)))
  if (ids.length === 0) return out
  const rows = await query<{ IDclient: number; relance_sur_appel: number | null }>(
    `SELECT IDclient, relance_sur_appel FROM client WHERE IDclient IN (${ids.join(',')})`,
  )
  for (const r of rows) out.set(Number(r.IDclient), relanceAppelDe(r.relance_sur_appel))
  return out
}

// ── Validation schemas ───────────────────────────────────

const commandeBody = z.object({
  IDclient: z.number().int().positive().optional(),
  date_commande: z.string().optional(),
  ref_client: z.string().optional(),
  IDadresse_livraison: z.number().int().nonnegative().optional(),
  IDadresse_facturation: z.number().int().nonnegative().optional(),
  IDmode_paiement: z.number().int().nonnegative().optional(),
  IDecheance: z.number().int().nonnegative().optional(),
  commentaire: z.string().optional(),
  commentaire_interne: z.string().optional(),
  remise: z.number().optional(),
  frais_port: z.number().optional(),
  est_soldee: z.number().int().min(0).max(1).optional(),
  donation: z.number().int().min(0).max(1).optional(),
  // « Expédier toutes les lignes ensemble » (lib/mode-expedition.ts); the départ is each line's.
  expedition_groupee: z.boolean().optional(),
})

const ligneBody = z.object({
  type: z.number().int().optional(),
  IDreference: z.number().int().nonnegative().optional(),
  IDcolori: z.number().int().nonnegative().optional(),
  // Fini only: the étude coloris the line waits for (lib/etude-ligne-client.ts), 0 = none
  IDetude_col: z.number().int().nonnegative().optional(),
  // Divers (type 3) only: the two variation axes of ref_divers
  // (sTypeVariation1/2 — Couleur / Taille / Reference). Together with
  // IDreference they identify the exact article the line ships.
  IDVariation1: z.number().int().nonnegative().optional(),
  IDVariation2: z.number().int().nonnegative().optional(),
  quantite: z.number().optional(),
  unite: z.number().int().optional(),
  prix: z.number().optional(),
  poids: z.number().optional(),
  // D: the line is ready to ship on it, whatever the mode (doctrine des délais §8). The mode only
  // says what follows « ready » (lib/urgence-commande-client.ts); date_expedition_prevue is retired.
  date_livraison: z.string().optional(),
  commentaire: z.string().optional(),
  // The line's départ (lib/mode-expedition.ts departLigne).
  mode_livraison: z.enum(DEPARTS_LIGNE).optional(),
  // Moving a D already given: why, and who it is due to (lib/report-ligne-client.ts). Required then.
  report: z.object({ motif: z.string().trim().min(1), imputable: z.enum(IMPUTABLES) }).optional(),
})



// ════════════════════════════════════════════════════════
//  LOOKUPS  (literal paths — must register before /:id)
// ════════════════════════════════════════════════════════

// Clients — explicit columns (SELECT * fails on this table), est_visible only
// (the IDsociete partition is not used to filter clients — verified live).
commandesClientRouter.get('/lookups/clients', async (_req: Request, res: Response) => {
  try {
    // ETM scope — client is partitioned by IDsociete (1=ETM, 2=TRM, 3=Confection);
    // without this the picker leaks the sister companies' clients into the ETM list.
    const rows = await query<{ IDclient: number; nom: string | null; IDmode_paiement: number | null; IDecheance: number | null }>(
      `SELECT IDclient, nom, IDmode_paiement, IDecheance FROM client WHERE est_visible = 1 AND IDsociete = 1 ORDER BY nom`,
    )
    const fixed = await fixEncoding(rows, 'client', 'IDclient', ['nom'])
    res.json(fixed.map((r) => ({
      IDclient: Number(r.IDclient),
      nom: (r.nom ?? '').toString(),
      // Client-sheet defaults — prefill the new-order modal's payment fields.
      IDmode_paiement: Number(r.IDmode_paiement) || 0,
      IDecheance: Number(r.IDecheance) || 0,
    })))
  } catch (err) {
    console.error('Error fetching clients lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Addresses for a client (delivery + billing pickers).
commandesClientRouter.get('/lookups/adresses', async (req: Request, res: Response) => {
  try {
    const cid = parseInt(String(req.query.client ?? ''), 10)
    if (isNaN(cid)) { res.status(400).json({ error: 'client query parameter required' }); return }
    const rows = await query(
      `SELECT IDadresse, nom, adresse1, adresse2, adresse3, cp, ville, pays,
              est_defaut, est_defaut_facturation, est_defaut_livraison
       FROM adresse
       WHERE IDclient = ${cid} AND (est_visible IS NULL OR est_visible = 1)
       ORDER BY est_defaut DESC, IDadresse`,
    )
    const fixed = await fixEncoding(rows, 'adresse', 'IDadresse', [
      'nom', 'adresse1', 'adresse2', 'adresse3', 'ville', 'pays',
    ])
    // Opt-in (LIVA #1189): the order's delivery picker also offers the legacy
    // « À définir » placeholder, appended LAST and never flagged as a default
    // so no caller picks it by accident. Avis and billing pickers never ask.
    if (req.query.a_definir === '1') {
      res.json([...fixed, { ...adresseADefinirRow(), est_defaut: 0, est_defaut_facturation: 0, est_defaut_livraison: 0 }])
      return
    }
    res.json(fixed)
  } catch (err) {
    console.error('Error fetching adresses lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Resolve the set of references a client is allowed to order, from
// designation_client (the legacy per-client product catalog). Each row ties a
// client to EITHER an IDref_fini OR an IDref_ecru. `archivé`/`caché` are accented
// columns — never name them in SQL (the Linux bridge storms on accented
// identifiers); SELECT * + prune in JS via pickKey (case-insensitive prefix).
function pickKey(row: Record<string, unknown>, re: RegExp): unknown {
  const k = Object.keys(row).find((key) => re.test(key))
  return k ? row[k] : undefined
}
/** The client's live catalogue entries on one side (fini or écru): neither archived
 *  nor hidden. The ids AND the selling units are read from these rows only, so an
 *  archived entry never decides a unit (a reference archived in Ml and created
 *  again in Kg, LIVA #1430). */
async function assignedRefs(
  clientId: number, col: 'IDref_fini' | 'IDref_ecru',
): Promise<{ id: number; unite: number; IDref_fini: number }[]> {
  const rows = await query<Record<string, unknown>>(
    `SELECT * FROM designation_client WHERE IDclient = ${clientId} AND ${col} > 0`,
  )
  const out: { id: number; unite: number; IDref_fini: number }[] = []
  for (const r of rows) {
    if (Number(pickKey(r, /^archiv/i)) === 1) continue // archivé
    if (Number(pickKey(r, /^cach/i)) === 1) continue   // caché
    const id = Number(r[col])
    if (id > 0) out.push({ id, unite: Number(r.unite) || 0, IDref_fini: Number(r.IDref_fini) || 0 })
  }
  return out
}

/** The coloris a client buys on a reference — its `ref_client_colori` rows under
 *  the (non archived, non caché) designation_client entries for that ref.
 *
 *  Returns BOTH coloris columns because which one holds the id depends on the
 *  ref (project_avec_teinture_coloris_rule: dyed refs use `IDref_fini_colori`,
 *  washed ones `IDcolori_ecru`) and legacy rows do not always follow the rule.
 *  The caller decides by intersecting with the list it is actually showing —
 *  see `scopeColoris`. */
async function clientColorisIds(
  clientId: number, kind: 1 | 2, refId: number,
): Promise<{ expected: Set<number>; other: Set<number> }> {
  const expectedIds = new Set<number>()
  const otherIds = new Set<number>()
  if (!(clientId > 0) || !(refId > 0)) return { expected: expectedIds, other: otherIds }
  const refCol = kind === 1 ? 'IDref_ecru' : 'IDref_fini'
  const dRows = await query<Record<string, unknown>>(
    `SELECT * FROM designation_client WHERE IDclient = ${clientId} AND ${refCol} = ${refId}`,
  )
  const dIds = dRows
    .filter((r) => Number(pickKey(r, /^archiv/i)) !== 1 && Number(pickKey(r, /^cach/i)) !== 1)
    .map((r) => Number(r.IDdesignation_client))
    .filter((n) => n > 0)
  if (dIds.length === 0) return { expected: expectedIds, other: otherIds }

  const rccRows = await query<Record<string, unknown>>(
    `SELECT * FROM ref_client_colori WHERE IDdesignation_client IN (${dIds.join(',')})`,
  )
  const active = rccRows.filter((r) => Number(pickKey(r, /^archiv/i)) !== 1)
  let expectedCol: 'IDref_fini_colori' | 'IDcolori_ecru' = 'IDcolori_ecru'
  if (kind === 2) {
    const fRows = await query<{ avec_teinture: number | null }>(
      `SELECT avec_teinture FROM ref_fini WHERE IDref_fini = ${refId}`,
    )
    expectedCol = (Number(fRows[0]?.avec_teinture) || 0) !== 0 ? 'IDref_fini_colori' : 'IDcolori_ecru'
  }
  const otherCol = expectedCol === 'IDref_fini_colori' ? 'IDcolori_ecru' : 'IDref_fini_colori'
  for (const r of active) {
    const a = Number(r[expectedCol]) || 0; if (a > 0) expectedIds.add(a)
    const b = Number(r[otherCol]) || 0; if (b > 0) otherIds.add(b)
  }
  return { expected: expectedIds, other: otherIds }
}

/** Narrow a coloris list to the client's catalogue.
 *
 *  Three states, and the last two both fall back to the full list rather than
 *  handing the user an empty picker — a catalogue gap must never make a
 *  reference unorderable:
 *   • catalogue usable        → only its coloris, plus `current` if outside it;
 *   • no catalogue at all     → everything, every row flagged (13 of the 2 025
 *                               live fini entries have no ref_client_colori);
 *   • catalogue that matches   → same fallback. Real case: client 202 / ref 1426
 *     nothing on this list       registers écru coloris of a ref_ecru the fini
 *                                no longer points at, so the two id sets are
 *                                disjoint and strict filtering emptied the list.
 *
 *  `current` (the coloris an existing line already carries) is always kept and
 *  flagged, so editing an old line never blanks its coloris — 381 of the 7 062
 *  legacy lines sit outside the catalogue they were entered from. */
function scopeColoris<T extends { id: number }>(
  rows: T[], sets: { expected: Set<number>; other: Set<number> }, current: number,
): (T & { hors_catalogue: boolean })[] {
  const hits = (s: Set<number>) => rows.filter((r) => s.has(r.id)).length
  const allowed = hits(sets.expected) > 0 ? sets.expected : hits(sets.other) > 0 ? sets.other : null
  if (!allowed) return rows.map((r) => ({ ...r, hors_catalogue: true }))
  return rows
    .filter((r) => allowed.has(r.id) || (current > 0 && r.id === current))
    .map((r) => ({ ...r, hors_catalogue: !allowed.has(r.id) }))
}

// Écru references (type-1 lines). When `client` is given, restrict to the refs
// assigned to that client in designation_client (the buyable catalogue).
commandesClientRouter.get('/lookups/refs-ecru', async (req: Request, res: Response) => {
  try {
    const cid = parseInt(String(req.query.client ?? ''), 10)
    let idFilter = ''
    // Écrus this client's designation says Ml (LIVA #1355): sold by the metre to
    // it when the reference allows it (prixUnitOf), by the Kg otherwise.
    const enMl = new Set<number>()
    if (!isNaN(cid) && cid > 0) {
      const refs = await assignedRefs(cid, 'IDref_ecru')
      const ids = [...new Set(refs.map((r) => r.id))]
      if (ids.length === 0) { res.json([]); return }
      idFilter = `WHERE IDref_ecru IN (${ids.join(',')})`
      // A row that also names a fini is the fini's entry, not the écru's.
      for (const u of refs) if (u.IDref_fini === 0 && u.unite === 3) enMl.add(u.id)
    }
    const rows = await query<{
      IDref_ecru: number; reference: string | null; designation: string | null
      vente_au_metre: number | null; rendement_metre: number | null
    }>(
      `SELECT IDref_ecru, reference, designation, vente_au_metre, rendement_metre FROM ref_ecru ${idFilter} ORDER BY reference`,
    )
    const fixed = await fixEncoding(rows, 'ref_ecru', 'IDref_ecru', ['reference', 'designation'])
    res.json(fixed.map((r) => ({
      IDref_ecru: Number(r.IDref_ecru), reference: r.reference ?? '', designation: r.designation ?? '',
      // Ml per kg when the écru is sold by the metre (LIVA #1355), 0 = by the kg only.
      rendement_vente: rendementVenteEcru(r),
      // The client's selling unit (1 Kg, 3 Ml) — the line form shows it, never a picker.
      unite_vente: prixUnitOf({ IDref_fini: 0, unite: enMl.has(Number(r.IDref_ecru)) ? 3 : 1, ecruAuMetre: rendementVenteEcru(r) > 0 }) === 'Ml' ? 3 : 1,
    })))
  } catch (err) {
    console.error('Error fetching refs-ecru lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Coloris of an écru ref. With `client`, the list is narrowed to the coloris
// that client buys on it (Clients › Gestion), because a reference can carry
// hundreds of coloris made for OTHER customers — picking one of those is how a
// line ends up ordering a colour this client never bought.
// Without `client` the full list is returned, which is what Clients › Gestion
// itself needs (it is the screen where the catalogue is built).
commandesClientRouter.get('/lookups/colori-ecru', async (req: Request, res: Response) => {
  try {
    const refEcru = parseInt(String(req.query.ref_ecru ?? ''), 10)
    const cid = parseInt(String(req.query.client ?? ''), 10) || 0
    const current = parseInt(String(req.query.current ?? ''), 10) || 0
    // colori_ecru fails on SELECT *; explicit columns. Filter by ref when given.
    const where = !isNaN(refEcru) && refEcru > 0 ? `WHERE IDref_ecru = ${refEcru}` : ''
    const rows = await query<{ IDcolori_ecru: number; reference: string | null }>(
      `SELECT IDcolori_ecru, reference FROM colori_ecru ${where} ORDER BY reference`,
    )
    const fixed = await fixEncoding(rows, 'colori_ecru', 'IDcolori_ecru', ['reference'])
    const mapped = fixed.map((r) => ({ id: Number(r.IDcolori_ecru), reference: r.reference ?? '' }))
    if (cid > 0 && refEcru > 0) {
      const allowed = await clientColorisIds(cid, 1, refEcru)
      res.json(scopeColoris(mapped, allowed, current).map((r) => ({
        IDcolori_ecru: r.id, reference: r.reference, hors_catalogue: r.hors_catalogue,
      })))
      return
    }
    res.json(mapped.map((r) => ({ IDcolori_ecru: r.id, reference: r.reference })))
  } catch (err) {
    console.error('Error fetching colori-ecru lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Finished references (type-2 lines) — carry avec_teinture so the FE picks the
// correct coloris catalog.
commandesClientRouter.get('/lookups/refs-fini', async (req: Request, res: Response) => {
  try {
    // ref_fini supports SELECT of explicit columns; archivé is accented so we
    // never name it — prune archived rows in JS via a SELECT *-free read.
    // When `client` is given, restrict to the refs assigned to that client in
    // designation_client (the buyable catalogue).
    const cid = parseInt(String(req.query.client ?? ''), 10)
    let idFilter = ''
    // The selling unit is the client's designation's (lib/tarif-client.ts prixUnitOf): Ml, or Kg when
    // the designation says so (Sigvaris, #1253). The line form shows it instead of a unit picker.
    const auKg = new Set<number>()
    if (!isNaN(cid) && cid > 0) {
      const refs = await assignedRefs(cid, 'IDref_fini')
      const ids = [...new Set(refs.map((r) => r.id))]
      if (ids.length === 0) { res.json([]); return }
      idFilter = `WHERE IDref_fini IN (${ids.join(',')})`
      for (const u of refs) if (prixUnitOf({ IDref_fini: u.id, unite: u.unite }) === 'Kg') auKg.add(u.id)
    }
    const rows = await query<{
      IDref_fini: number; reference: string | null; designation: string | null; avec_teinture: number | null
    }>(
      `SELECT IDref_fini, reference, designation, avec_teinture FROM ref_fini ${idFilter} ORDER BY reference`,
    )
    const fixed = await fixEncoding(rows, 'ref_fini', 'IDref_fini', ['reference', 'designation'])
    res.json(fixed.map((r) => ({
      IDref_fini: Number(r.IDref_fini),
      reference: r.reference ?? '',
      designation: r.designation ?? '',
      avec_teinture: Number(r.avec_teinture) || 0,
      unite_vente: auKg.has(Number(r.IDref_fini)) ? 1 : 3,
    })))
  } catch (err) {
    console.error('Error fetching refs-fini lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// The études coloris a fini line of this client may wait for (lib/etude-ligne-client.ts): running
// ones (attente labo / soumis au client) on that reference, not already linked to another line
// (one line = one étude). `line` keeps the line's own étude in the list whatever its state.
commandesClientRouter.get('/lookups/etudes-coloris', async (req: Request, res: Response) => {
  try {
    const client = parseInt(String(req.query.client ?? ''), 10) || 0
    const ref = parseInt(String(req.query.ref_fini ?? ''), 10) || 0
    const line = parseInt(String(req.query.line ?? ''), 10) || 0
    if (!(client > 0) || !(ref > 0)) { res.status(400).json({ error: 'client and ref_fini required' }); return }
    const [rows, liees] = await Promise.all([
      query<{ IDetude_col: number; libelle: string | null; statut_col: number }>(
        `SELECT IDetude_col, libelle, statut_col FROM etude_col WHERE IDclient = ${client} AND IDref_fini = ${ref}`),
      query<{ IDetude_col: number; IDligne_commande_client: number }>(
        `SELECT IDetude_col, IDligne_commande_client FROM ligne_commande_client WHERE IDetude_col > 0`),
    ])
    const prises = new Map(liees.map((r) => [Number(r.IDetude_col), Number(r.IDligne_commande_client)]))
    const fixed = await fixEncoding(rows, 'etude_col', 'IDetude_col', ['libelle'])
    const offertes = fixed.filter((r) => {
      const id = Number(r.IDetude_col)
      const lienne = prises.get(id)
      if (line > 0 && lienne === line) return true
      return lienne === undefined && (Number(r.statut_col) === 1 || Number(r.statut_col) === 2)
    })
    const etats = await etudesParId(offertes.map((r) => Number(r.IDetude_col)))
    res.json(offertes
      .map((r) => {
        const e = etats.get(Number(r.IDetude_col))
        return { id: Number(r.IDetude_col), libelle: (r.libelle ?? '').toString().trim(), attente: e?.attente ?? 'labo' }
      })
      .sort((a, b) => b.id - a.id))
  } catch (err) {
    console.error('Error fetching etudes-coloris lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Coloris for a ref_fini — branch on avec_teinture (0 = colori_ecru of the
// ref's IDref_ecru, 1/2 = ref_fini_colori). Returned id goes into IDcolori.
// `client` narrows the list to that client's catalogue, `current` keeps an
// existing line's coloris visible — see /lookups/colori-ecru above.
commandesClientRouter.get('/lookups/colori-fini', async (req: Request, res: Response) => {
  try {
    const refFini = parseInt(String(req.query.ref_fini ?? ''), 10)
    if (isNaN(refFini) || refFini <= 0) { res.status(400).json({ error: 'ref_fini query parameter required' }); return }
    const cid = parseInt(String(req.query.client ?? ''), 10) || 0
    const current = parseInt(String(req.query.current ?? ''), 10) || 0
    const refRows = await query<{ avec_teinture: number | null; IDref_ecru: number | null }>(
      `SELECT avec_teinture, IDref_ecru FROM ref_fini WHERE IDref_fini = ${refFini}`,
    )
    const avecTeinture = Number(refRows[0]?.avec_teinture) || 0
    let mapped: { id: number; reference: string }[]
    if (avecTeinture === 0) {
      const idEcru = Number(refRows[0]?.IDref_ecru) || 0
      const rows = await query<{ IDcolori_ecru: number; reference: string | null }>(
        `SELECT IDcolori_ecru, reference FROM colori_ecru WHERE IDref_ecru = ${idEcru} ORDER BY reference`,
      )
      const fixed = await fixEncoding(rows, 'colori_ecru', 'IDcolori_ecru', ['reference'])
      mapped = fixed.map((r) => ({ id: Number(r.IDcolori_ecru), reference: r.reference ?? '' }))
    } else {
      const rows = await query<{ IDref_fini_colori: number; reference: string | null }>(
        `SELECT IDref_fini_colori, reference FROM ref_fini_colori WHERE IDref_fini = ${refFini} ORDER BY reference`,
      )
      const fixed = await fixEncoding(rows, 'ref_fini_colori', 'IDref_fini_colori', ['reference'])
      mapped = fixed.map((r) => ({ id: Number(r.IDref_fini_colori), reference: r.reference ?? '' }))
    }
    if (cid > 0) {
      const allowed = await clientColorisIds(cid, 2, refFini)
      res.json(scopeColoris(mapped, allowed, current))
      return
    }
    res.json(mapped)
  } catch (err) {
    console.error('Error fetching colori-fini lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Divers references (type-3 lines).
commandesClientRouter.get('/lookups/refs-divers', async (_req: Request, res: Response) => {
  try {
    const rows = await query<{ IDref_divers: number; designation: string | null; unite: number | null }>(
      `SELECT IDref_divers, designation, unite FROM ref_divers ORDER BY designation`,
    )
    const fixed = await fixEncoding(rows, 'ref_divers', 'IDref_divers', ['designation'])
    res.json(fixed.map((r) => ({
      IDref_divers: Number(r.IDref_divers),
      designation: r.designation ?? '',
      unite: Number(r.unite) || 0,
    })))
  } catch (err) {
    console.error('Error fetching refs-divers lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// The earliest date of a line being typed (line dialog, doctrine des délais §5 ter): from its matter
// reserved when it exists (?ligne=), none for a new one. Computed, never stored here.
commandesClientRouter.get('/lookups/au-plus-tot', async (req: Request, res: Response) => {
  try {
    const num = (k: string) => Number(req.query[k]) || 0
    const l: LigneAuPlusTot = { id: num('ligne'), typeKind: num('type'), refId: num('ref'), coloriId: num('colori'), unite: num('unite'), quantite: num('quantite') }
    if (l.refId <= 0 || !(l.quantite > 0)) { res.json(null); return }
    const date = String(req.query.date ?? '').replace(/-/g, '')
    const a = (await auPlusTotLignes([l], /^\d{8}$/.test(date) ? date : null)).get(l.id) ?? null
    res.json(a ? { ...a, marge: margeJours(a, date) } : null)
  } catch (err) {
    console.error('Error computing au-plus-tot:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.get('/lookups/modes-paiement', async (_req: Request, res: Response) => {
  try {
    const rows = await query<{ IDmode_paiement: number; libelle: string | null }>(
      `SELECT IDmode_paiement, libelle FROM mode_paiement WHERE est_visible = 1 ORDER BY libelle`,
    )
    const fixed = await fixEncoding(rows, 'mode_paiement', 'IDmode_paiement', ['libelle'])
    res.json(fixed.map((r) => ({ IDmode_paiement: Number(r.IDmode_paiement), libelle: r.libelle ?? '' })))
  } catch (err) {
    console.error('Error fetching modes-paiement lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.get('/lookups/echeances', async (_req: Request, res: Response) => {
  try {
    const rows = await query<{ IDecheance: number; libelle: string | null }>(
      `SELECT IDecheance, libelle FROM echeance WHERE est_visible = 1 ORDER BY IDecheance`,
    )
    const fixed = await fixEncoding(rows, 'echeance', 'IDecheance', ['libelle'])
    res.json(fixed.map((r) => ({ IDecheance: Number(r.IDecheance), libelle: r.libelle ?? '' })))
  } catch (err) {
    console.error('Error fetching echeances lookup:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Auto-price + roll-count note for a line being entered (PrixDeVenteV4 port).
// Returns the suggested unit price and the roll geometry so the form can show the
// "N Rouleaux (X Ml)" indicator. Never throws — unpriceable inputs come back with
// priceable=false so the UI just falls back to manual entry.
//
// `client` is REQUIRED in practice: the price a client pays depends on its tarif
// mode for that (référence × coloris) — contrat négocié, coefficient fixe, or the
// standard grid — and an expired contract comes back `blocked` so the form can
// refuse the line. Omitting it prices standard, which is what a client with no
// negotiated tarif pays anyway.
commandesClientRouter.get('/lookups/line-price', async (req: Request, res: Response) => {
  try {
    const type = parseInt(String(req.query.type ?? ''), 10) || 0
    const IDreference = parseInt(String(req.query.ref ?? ''), 10) || 0
    const IDcolori = parseInt(String(req.query.coloris ?? ''), 10) || 0
    const quantite = Number(req.query.quantite ?? 0) || 0
    const unite = parseInt(String(req.query.unite ?? ''), 10) || 0
    const IDclient = parseInt(String(req.query.client ?? ''), 10) || 0
    // The order (and the line itself on an edit) let a côte take its molleton's band.
    const IDcommande_client = parseInt(String(req.query.commande ?? ''), 10) || 0
    const IDligne_commande_client = parseInt(String(req.query.ligne ?? ''), 10) || 0
    const result = await calcLignePriceClient({
      type, IDreference, IDcolori, quantite, unite, IDclient, IDcommande_client, IDligne_commande_client,
    })
    res.json({ ...result, unite_label: uniteLabel(unite) })
  } catch (err) {
    console.error('Error computing line price:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  URGENCY  (header pills: late / soon, deadline = earliest open-line date)
// ════════════════════════════════════════════════════════

async function computeUrgencyBuckets(): Promise<{ late: Set<number>; soon: Set<number> }> {
  const late = new Set<number>()
  const soon = new Set<number>()
  const openRows = await query<{ IDcommande_client: number }>(
    `SELECT IDcommande_client FROM commande_client
     WHERE IDsociete = 1 AND IDcommande_ETM = 0 AND est_soldee = 0`,
  )
  const openIds = openRows.map((r) => Number(r.IDcommande_client)).filter((x) => x > 0)
  if (openIds.length === 0) return { late, soon }

  // Earliest line delivery deadline per open commande.
  const lineRows = await query<{ IDcommande_client: number; date_livraison: string | null }>(
    `SELECT IDcommande_client, date_livraison FROM ligne_commande_client
     WHERE IDcommande_client IN (${openIds.join(',')})`,
  )
  const earliest = new Map<number, string | null>()
  for (const id of openIds) earliest.set(id, null)
  for (const l of lineRows) {
    const cid = Number(l.IDcommande_client)
    const dl = typeof l.date_livraison === 'string' ? l.date_livraison : ''
    if (!/^\d{8}$/.test(dl)) continue
    const prev = earliest.get(cid) ?? null
    if (prev === null || dl < prev) earliest.set(cid, dl)
  }

  const today = new Date(); today.setHours(0, 0, 0, 0)
  for (const id of openIds) {
    const e = earliest.get(id) ?? null
    if (!e) { late.add(id); continue } // no valid deadline = data problem → red
    const target = new Date(Number(e.slice(0, 4)), Number(e.slice(4, 6)) - 1, Number(e.slice(6, 8)))
    target.setHours(0, 0, 0, 0)
    const diff = Math.round((target.getTime() - today.getTime()) / 86_400_000)
    if (diff <= 0) late.add(id)
    else if (diff <= 3) soon.add(id)
  }
  return { late, soon }
}

// ── GET /api/commandes-client/du-jour?date=YYYYMMDD ──────────────────
// "Commandes du jour" dashboard widget: the client orders taken on a given day
// (today by default) and what they represent in chiffre d'affaires.
//
// MUST stay declared before '/:id' or "du-jour" is captured as an id.
//
// Money, so it is permission-gated on the API too (like /rapports/ca-*): the
// widget being hidden is not a control, and this endpoint exposes per-client
// order values.
//
// An order's value is Σ(quantite × prix) over its lines — the same plain
// product `commandes-client.ts` already uses for a line's `montant`. (The
// caveat that bites sst ennoblisseur lines, where quantite is Ml and prix is
// €/Kg, does NOT apply here: client lines price their own unit.)
const DU_JOUR_MAX = 100

commandesClientRouter.get('/du-jour', async (req: Request, res: Response) => {
  if (req.userId === undefined) {
    res.status(401).json({ error: 'not authenticated' }); return
  }
  const allowed = await userHasPermission(
    req.userId, isEffectiveAdmin(req), 'dashboard_commandes_jour',
  )
  if (!allowed) {
    res.status(403).json({ error: 'permission denied: dashboard_commandes_jour' }); return
  }

  // `?date=` exists so the day is testable and so a future "hier" control is a
  // query change, not an endpoint change. Anything malformed falls back to today.
  const raw = String(req.query.date ?? '').replace(/\D/g, '')
  const now = new Date()
  const today = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
  const date = raw.length === 8 ? raw : today

  try {
    // commande_client carries accented columns (archivé, expedié, envoyé_client)
    // — name only the ASCII ones.
    const cmds = await query<{
      IDcommande_client: number; IDclient: number; numero: number | null
      donation: number; est_soldee: number
    }>(
      `SELECT TOP ${DU_JOUR_MAX} IDcommande_client, IDclient, numero, donation, est_soldee
       FROM commande_client
       WHERE date_commande = '${esc(date)}' AND IDsociete = 1 AND IDcommande_ETM = 0
       ORDER BY IDcommande_client DESC`,
    )

    // When there's nothing today, say when the last order actually was rather
    // than leaving the user wondering whether the widget is broken.
    let lastOrderDate: string | null = null
    if (cmds.length === 0) {
      const last = await query<{ date_commande: string | null }>(
        `SELECT TOP 1 date_commande FROM commande_client
         WHERE IDsociete = 1 AND IDcommande_ETM = 0 AND date_commande <> '' AND date_commande < '${esc(date)}'
         ORDER BY date_commande DESC`,
      )
      lastOrderDate = (last[0]?.date_commande ?? null) as string | null
    }

    const ids = cmds.map((c) => Number(c.IDcommande_client)).filter((x) => x > 0)
    const montantByCmd = new Map<number, number>()
    if (ids.length > 0) {
      const lignes = await query<{ IDcommande_client: number; quantite: number | null; prix: number | null }>(
        `SELECT IDcommande_client, quantite, prix FROM ligne_commande_client
         WHERE IDcommande_client IN (${ids.join(',')})`,
      )
      for (const l of lignes) {
        const k = Number(l.IDcommande_client)
        montantByCmd.set(k, (montantByCmd.get(k) ?? 0) + (Number(l.quantite) || 0) * (Number(l.prix) || 0))
      }
    }

    const clientNames = new Map<number, string>()
    const clientIds = Array.from(new Set(cmds.map((c) => Number(c.IDclient)).filter((x) => x > 0)))
    if (clientIds.length > 0) {
      const rows = await query<{ IDclient: number; nom: string | null }>(
        `SELECT IDclient, nom FROM client WHERE IDclient IN (${clientIds.join(',')})`,
      )
      for (const r of await fixEncoding(rows as any[], 'client', 'IDclient', ['nom'])) {
        clientNames.set(Number((r as any).IDclient), ((r as any).nom ?? '').toString().trim())
      }
    }
    const commandes = cmds.map((c) => {
      const id = Number(c.IDcommande_client)
      return {
        IDcommande_client: id,
        numero: c.numero == null ? null : Number(c.numero),
        client: clientNames.get(Number(c.IDclient)) || '—',
        montant: montantByCmd.get(id) ?? 0,
        donation: Number(c.donation) === 1,
        est_soldee: Number(c.est_soldee) === 1,
      }
    })

    // Donations are orders but not revenue, so they're listed and flagged yet
    // kept out of the CA. (In practice they carry no priced lines, so this
    // changes nothing today — it just stops a priced donation from ever
    // inflating the figure.)
    const total_ht = commandes
      .filter((c) => !c.donation)
      .reduce((s, c) => s + c.montant, 0)

    res.json({
      date,
      count: commandes.length,
      total_ht,
      donation_count: commandes.filter((c) => c.donation).length,
      last_order_date: lastOrderDate,
      truncated: commandes.length >= DU_JOUR_MAX,
      commandes,
    })
  } catch (err) {
    console.error('Error fetching commandes du jour:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.get('/urgency-counts', async (_req: Request, res: Response) => {
  try {
    const { late, soon } = await computeUrgencyBuckets()
    res.json({ late: late.size, soon: soon.size })
  } catch (err) {
    console.error('Error fetching urgency counts:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  LIST
// ════════════════════════════════════════════════════════

/** Commandes carrying at least one line whose article reference matches `q`.
 *  Matches the very labels the line cards show: ref_fini.reference (type 2),
 *  ref_ecru.reference (type 1) and ref_divers.designation (type 3). Two steps —
 *  LIKE over the catalogs, then one IN over the lines — because the line table
 *  only stores the polymorphic IDreference.
 *
 *  Skipped for non-ASCII input: a raw accented literal in a SQL line corrupts
 *  the Linux ODBC bridge, and article references are ASCII codes anyway.
 *  ref_divers carries an accented `archivé` column — never named here. */
const REF_SEARCH_CATALOG_CAP = 500
const REF_SEARCH_COMMANDE_CAP = 500

async function findCommandeIdsByRefLabel(q: string): Promise<number[]> {
  if (!/^[\x20-\x7E]+$/.test(q)) return []
  const e = esc(q)
  const [finiRows, ecruRows, diversRows] = await Promise.all([
    query<{ IDref_fini: number }>(
      `SELECT TOP ${REF_SEARCH_CATALOG_CAP} IDref_fini FROM ref_fini WHERE reference LIKE '%${e}%'`,
    ),
    query<{ IDref_ecru: number }>(
      `SELECT TOP ${REF_SEARCH_CATALOG_CAP} IDref_ecru FROM ref_ecru WHERE reference LIKE '%${e}%'`,
    ),
    query<{ IDref_divers: number }>(
      `SELECT TOP ${REF_SEARCH_CATALOG_CAP} IDref_divers FROM ref_divers WHERE designation LIKE '%${e}%'`,
    ),
  ])
  const ids = (rows: any[], key: string): number[] =>
    Array.from(new Set(rows.map((r) => Number(r[key]) || 0).filter((x) => x > 0)))
  const finiIds = ids(finiRows, 'IDref_fini')
  const ecruIds = ids(ecruRows, 'IDref_ecru')
  const diversIds = ids(diversRows, 'IDref_divers')

  // Type-scoped, because IDreference is polymorphic: the same numeric id can
  // exist in all three catalogs and would otherwise cross-match.
  const orParts: string[] = []
  if (finiIds.length > 0) orParts.push(`(TYPE = 2 AND IDreference IN (${finiIds.join(',')}))`)
  if (ecruIds.length > 0) orParts.push(`(TYPE = 1 AND IDreference IN (${ecruIds.join(',')}))`)
  if (diversIds.length > 0) orParts.push(`(TYPE = 3 AND IDreference IN (${diversIds.join(',')}))`)
  if (orParts.length === 0) return []

  const lignes = await query<{ IDcommande_client: number }>(
    `SELECT IDcommande_client FROM ligne_commande_client WHERE ${orParts.join(' OR ')}`,
  )
  return Array.from(new Set(lignes.map((l) => Number(l.IDcommande_client) || 0).filter((x) => x > 0)))
    .sort((a, b) => b - a)
    .slice(0, REF_SEARCH_COMMANDE_CAP)
}

commandesClientRouter.get('/', async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q ?? '').trim()
    const statusFilter = String(req.query.status ?? 'all')
    const limitRaw = parseInt(String(req.query.limit ?? ''), 10)
    const limit = isNaN(limitRaw) ? 100 : Math.min(Math.max(limitRaw, 1), 500)
    const beforeIdRaw = parseInt(String(req.query.before_id ?? ''), 10)
    const beforeId = isNaN(beforeIdRaw) || beforeIdRaw <= 0 ? null : beforeIdRaw
    const isSearching = q.length > 0

    const whereParts: string[] = ['cc.IDsociete = 1', 'cc.IDcommande_ETM = 0']
    if (statusFilter === 'terminee') whereParts.push('cc.est_soldee = 1')
    else if (statusFilter === 'open') whereParts.push('cc.est_soldee = 0')

    // Search: numero exact (digits) OR client-name contains. Client list is
    // small (~650 visible) so we resolve name matches in JS to dodge LIKE
    // accent issues, then push the matching IDclient set as an IN-list.
    if (isSearching) {
      const orParts: string[] = []
      if (/^\d+$/.test(q)) orParts.push(`cc.numero = ${parseInt(q, 10)}`)
      const [clientRows, refCommandeIds] = await Promise.all([
        query<{ IDclient: number; nom: string | null }>(
          `SELECT IDclient, nom FROM client WHERE est_visible = 1`,
        ),
        findCommandeIdsByRefLabel(q),
      ])
      const fixedClients = await fixEncoding(clientRows, 'client', 'IDclient', ['nom'])
      const nq = norm(q)
      const matchIds = fixedClients
        .filter((c) => norm((c.nom ?? '').toString()).includes(nq))
        .map((c) => Number(c.IDclient))
        .filter((x) => x > 0)
      if (matchIds.length > 0) orParts.push(`cc.IDclient IN (${matchIds.join(',')})`)
      // Article reference: commandes with at least one matching line.
      if (refCommandeIds.length > 0) orParts.push(`cc.IDcommande_client IN (${refCommandeIds.join(',')})`)
      if (orParts.length === 0) { res.json([]); return }
      whereParts.push(`(${orParts.join(' OR ')})`)
    }

    // Urgency narrowing (urgency_in=late,soon).
    const urgencyTokens = String(req.query.urgency_in ?? '')
      .split(',').map((s) => s.trim()).filter((s) => s === 'late' || s === 'soon')
    if (urgencyTokens.length > 0) {
      const buckets = await computeUrgencyBuckets()
      const merged = new Set<number>()
      if (urgencyTokens.includes('late')) for (const id of buckets.late) merged.add(id)
      if (urgencyTokens.includes('soon')) for (const id of buckets.soon) merged.add(id)
      if (merged.size === 0) { res.json([]); return }
      whereParts.push(`cc.IDcommande_client IN (${Array.from(merged).join(',')})`)
    }
    if (!isSearching && beforeId !== null) whereParts.push(`cc.IDcommande_client < ${beforeId}`)

    const whereSql = `WHERE ${whereParts.join(' AND ')}`
    const commandes = await query<any>(
      `SELECT TOP ${limit} cc.IDcommande_client, cc.IDclient, cc.numero, cc.date_commande, cc.est_soldee
       FROM commande_client cc
       ${whereSql}
       ORDER BY cc.IDcommande_client DESC`,
    )

    const ids = commandes.map((c: any) => Number(c.IDcommande_client)).filter(Boolean)
    const clientIds = commandes.map((c: any) => Number(c.IDclient)).filter(Boolean)
    const clientNames = await resolveClientNames(clientIds)
    // « En préparation »: red from its creation, preparing it is ours to do now (lib/preparation-commande.ts).
    const enPreparation = await commandesEnPreparation(commandes.map((c: any) => Number(c.IDcommande_client)))

    // Line aggregates: nb_lignes, total_qte, total_eur (Σ qty×prix), earliest.
    const totalsMap = new Map<number, { total_eur: number; total_qte: number; nb_lignes: number; earliest_delivery: string | null }>()
    let etatMap = new Map<number, EtatCommande>()
    if (ids.length > 0) {
      const lignes = await query<any>(
        `SELECT IDligne_commande_client, IDcommande_client, TYPE AS type_kind, IDreference, IDcolori, IDVariation1, IDVariation2,
                unite, quantite, prix, date_livraison, mode_livraison, IDetude_col
         FROM ligne_commande_client WHERE IDcommande_client IN (${ids.join(',')})`,
      )
      const ouvertes = new Set(commandes.filter((c: any) => Number(c.est_soldee) !== 1).map((c: any) => Number(c.IDcommande_client)))
      const relanceParClient = await relanceAppelParClient(clientIds)
      const relanceParCommande = new Map<number, number>(commandes.map((c: any) =>
        [Number(c.IDcommande_client), relanceAppelDe(relanceParClient.get(Number(c.IDclient)))]))
      etatMap = await etatCommandesOuvertes(lignes.filter((l: any) => ouvertes.has(Number(l.IDcommande_client))), relanceParCommande)
      for (const l of lignes) {
        const id = Number(l.IDcommande_client)
        const acc = totalsMap.get(id) ?? { total_eur: 0, total_qte: 0, nb_lignes: 0, earliest_delivery: null }
        const qty = Number(l.quantite) || 0
        const price = Number(l.prix) || 0
        acc.total_qte += qty
        acc.total_eur += qty * price
        acc.nb_lignes += 1
        const dl = typeof l.date_livraison === 'string' ? l.date_livraison : ''
        if (/^\d{8}$/.test(dl) && (acc.earliest_delivery === null || dl < acc.earliest_delivery)) {
          acc.earliest_delivery = dl
        }
        totalsMap.set(id, acc)
      }
    }

    const result = commandes.map((c: any) => {
      const cid = Number(c.IDcommande_client)
      const totals = totalsMap.get(cid) ?? { total_eur: 0, total_qte: 0, nb_lignes: 0, earliest_delivery: null }
      return {
        IDcommande_client: cid,
        IDclient: Number(c.IDclient) || 0,
        numero: c.numero != null ? Number(c.numero) : null,
        date_commande: c.date_commande ?? null,
        est_soldee: Number(c.est_soldee) || 0,
        client_nom: clientNames.get(Number(c.IDclient)) ?? '',
        // where it stands (line pills' scale) + what there is to do and when; soldée = neutral
        avancement: Number(c.est_soldee) === 1 ? 'soldee' : (etatMap.get(cid)?.avancement ?? null),
        urgence: urgenceAffichee(cid, enPreparation, etatMap),
        en_preparation: enPreparation.has(cid),
        // How it leaves and when (« ensemble »: latest D of the lines still to ship; date demandée: the client's).
        expedition_groupee: (etatMap.get(cid)?.expedition ?? EXPEDITION_DEFAUT).groupee,
        depart_commande: etatMap.get(cid)?.depart ?? null,
        // distinct statuses of its lines: the list's search tags (« au moins une ligne ») filter on it
        etats_lignes: Number(c.est_soldee) === 1 ? ['soldee'] : (etatMap.get(cid)?.etats ?? []),
        ...totals,
      }
    })
    res.json(result)
  } catch (err) {
    console.error('Error fetching commandes-client:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** What the list card of an order says there is to do: ONE rule for the list and for the red tasks of
 *  the notification centre (commandesRouges). « En préparation » is red from its creation. */
function urgenceAffichee(cid: number, enPreparation: Set<number>, etatMap: Map<number, EtatCommande>): UrgenceCommande | null {
  return enPreparation.has(cid) ? { niveau: 'rouge', raison: 'Commande à préparer puis valider' } : (etatMap.get(cid)?.urgence ?? null)
}

export interface CommandeRouge { id: number; numero: number | null; client: string; raison: string }

/** Every open ETM order whose list card is RED now, with the action the card prints (the relevé of the
 *  family « Commandes clients à traiter », lib/taches/sources.ts). Same population as the list (société 1,
 *  no TRM mirror), same rule (urgenceAffichee): never a second way to say an order is red. */
export async function commandesRouges(): Promise<CommandeRouge[]> {
  const commandes = await query<any>(
    `SELECT cc.IDcommande_client, cc.IDclient, cc.numero
     FROM commande_client cc
     WHERE cc.IDsociete = 1 AND cc.IDcommande_ETM = 0 AND cc.est_soldee = 0
     ORDER BY cc.IDcommande_client DESC`,
  )
  const ids = commandes.map((c: any) => Number(c.IDcommande_client)).filter(Boolean)
  if (ids.length === 0) return []
  const clientIds = commandes.map((c: any) => Number(c.IDclient)).filter(Boolean)
  const [clientNames, enPreparation, relanceParClient] = await Promise.all([
    resolveClientNames(clientIds),
    commandesEnPreparation(ids),
    relanceAppelParClient(clientIds),
  ])
  const lignes: any[] = []
  // Chunked like every IN list on ids: 76 open orders today, a backlog must not build one huge list.
  for (let i = 0; i < ids.length; i += 200) {
    lignes.push(...await query<any>(
      `SELECT IDligne_commande_client, IDcommande_client, TYPE AS type_kind, IDreference, IDcolori, IDVariation1, IDVariation2,
              unite, quantite, prix, date_livraison, mode_livraison, IDetude_col
       FROM ligne_commande_client WHERE IDcommande_client IN (${ids.slice(i, i + 200).join(',')})`,
    ))
  }
  const relanceParCommande = new Map<number, number>(commandes.map((c: any) =>
    [Number(c.IDcommande_client), relanceAppelDe(relanceParClient.get(Number(c.IDclient)))]))
  const etatMap = await etatCommandesOuvertes(lignes, relanceParCommande)
  const out: CommandeRouge[] = []
  for (const c of commandes) {
    const cid = Number(c.IDcommande_client)
    const u = urgenceAffichee(cid, enPreparation, etatMap)
    if (u?.niveau !== 'rouge') continue
    out.push({ id: cid, numero: c.numero != null ? Number(c.numero) : null, client: clientNames.get(Number(c.IDclient)) ?? '', raison: u.raison })
  }
  return out
}

// ════════════════════════════════════════════════════════
//  LINE REF / COLORIS RESOLUTION (shared by detail + PDF)
// ════════════════════════════════════════════════════════

interface ResolvedMaps {
  ecru: Map<number, string>
  fini: Map<number, string>
  divers: Map<number, string>
  finiAvecTeinture: Map<number, number>
  colorisFini: Map<number, string>
  colorisEcru: Map<number, string>
}

/** Batch-resolve all ref + coloris labels for a set of lines. */
// Total "tombé de métier" (écru) ordered on a commande, aggregated by écru ref
// AND input coloris. Each line's écru weight: Kg lines (unite=1) count their
// quantite directly; Ml fini lines (unite=3) convert via ref_fini.rendement
// (kg = ml / rendement). Fini lines (type=2) trace to ref_fini.IDref_ecru;
// écru lines (type=1) use the ref directly and are in kg (an old Ml écru line
// counts 0, unless the écru is sold by the metre — LIVA #1355). Divers lines (type=3) are excluded.
// Input coloris per line: dyed finis (avec_teinture 1/2) consume the natural
// "ecru" base; wash-only finis (avec_teinture 0) and écru lines carry a
// colori_ecru id on the line itself — the écru consumed is knitted in that
// exact coloris (e.g. 040A/gris8985 ← écru 040/gris8985).
interface TombeMetierRow { IDref_ecru: number; ref_label: string; coloris_label: string; poids_kg: number }
async function computeTombeMetier(
  lignes: Array<{ type_kind: number; IDreference: number; IDcolori: number; quantite: number; unite: number }>,
): Promise<TombeMetierRow[]> {
  const finiIds = new Set<number>()
  const ecruLineIds = new Set<number>()
  for (const l of lignes) {
    const ref = Number(l.IDreference) || 0
    if (ref <= 0) continue
    if (Number(l.type_kind) === 2) finiIds.add(ref)
    else if (Number(l.type_kind) === 1) ecruLineIds.add(ref)
  }
  const finiMap = new Map<number, { ecru: number; rdt: number; avecTeinture: number }>()
  if (finiIds.size > 0) {
    const rows = await query<{ IDref_fini: number; IDref_ecru: number | null; rendement: number | null; avec_teinture: number | null }>(
      `SELECT IDref_fini, IDref_ecru, rendement, avec_teinture FROM ref_fini WHERE IDref_fini IN (${[...finiIds].join(',')})`,
    )
    for (const r of rows)
      finiMap.set(Number(r.IDref_fini), {
        ecru: Number(r.IDref_ecru) || 0,
        rdt: Number(r.rendement) || 0,
        avecTeinture: Number(r.avec_teinture) || 0,
      })
  }
  const ecruIds = new Set<number>(ecruLineIds)
  for (const v of finiMap.values()) if (v.ecru > 0) ecruIds.add(v.ecru)
  const ecruMap = new Map<number, { reference: string }>()
  if (ecruIds.size > 0) {
    const rows = await query<{ IDref_ecru: number; reference: string | null }>(
      `SELECT IDref_ecru, reference FROM ref_ecru WHERE IDref_ecru IN (${[...ecruIds].join(',')})`,
    )
    const fixed = await fixEncoding(rows, 'ref_ecru', 'IDref_ecru', ['reference'])
    for (const r of fixed) ecruMap.set(Number(r.IDref_ecru), { reference: (r.reference ?? '').toString() })
  }
  // Lines that carry a colori_ecru id (écru lines + wash-only fini lines) need
  // its label; dyed fini lines use the fixed "ecru" label.
  const coloriEcruIds = new Set<number>()
  for (const l of lignes) {
    const t = Number(l.type_kind) || 0
    const colId = Number(l.IDcolori) || 0
    if (colId <= 0) continue
    if (t === 1 || (t === 2 && finiMap.get(Number(l.IDreference) || 0)?.avecTeinture === 0)) coloriEcruIds.add(colId)
  }
  const coloriEcruLabels = coloriEcruIds.size > 0 ? await resolveEcruColoris([...coloriEcruIds]) : new Map<number, string>()

  // An écru line in Ml converts by the reference's « Vente au mètre » rendement (LIVA #1355).
  const rdtVenteEcru = await loadRendementsVenteEcru([...ecruLineIds])
  const agg = new Map<string, { IDref_ecru: number; ref_label: string; coloris_label: string; kg: number }>()
  for (const l of lignes) {
    const t = Number(l.type_kind) || 0
    const ref = Number(l.IDreference) || 0
    const colId = Number(l.IDcolori) || 0
    const qte = Number(l.quantite) || 0
    const unite = Number(l.unite) || 0
    if (ref <= 0 || qte <= 0) continue
    let ecruRef = 0
    let rdt = 0
    let coloris = ''
    if (t === 2) {
      const f = finiMap.get(ref)
      if (!f) continue
      ecruRef = f.ecru
      rdt = f.rdt
      coloris = f.avecTeinture === 0 ? (coloriEcruLabels.get(colId) ?? '').trim() : 'ecru'
    } else if (t === 1) {
      ecruRef = ref
      rdt = rdtVenteEcru.get(ref) ?? 0
      coloris = (coloriEcruLabels.get(colId) ?? '').trim()
    } else continue
    if (ecruRef <= 0) continue
    const kg = unite === 1 ? qte : (rdt > 0 ? qte / rdt : 0)
    if (kg <= 0) continue
    const key = `${ecruRef}|${coloris}`
    const a = agg.get(key) ?? { IDref_ecru: ecruRef, ref_label: ecruMap.get(ecruRef)?.reference ?? '', coloris_label: coloris, kg: 0 }
    a.kg += kg
    agg.set(key, a)
  }
  return [...agg.values()]
    .map((a): TombeMetierRow => ({ IDref_ecru: a.IDref_ecru, ref_label: a.ref_label, coloris_label: a.coloris_label, poids_kg: Math.round(a.kg * 100) / 100 }))
    .sort((x, y) => x.ref_label.localeCompare(y.ref_label) || x.coloris_label.localeCompare(y.coloris_label))
}

export async function resolveLineLabels(
  lignes: Array<{ IDreference: number | null; IDcolori: number | null; type_kind: number }>,
): Promise<ResolvedMaps> {
  const refIds = Array.from(new Set(lignes.map((l) => Number(l.IDreference) || 0).filter((x) => x > 0)))
  const coloriIds = Array.from(new Set(lignes.map((l) => Number(l.IDcolori) || 0).filter((x) => x > 0)))
  const ecru = new Map<number, string>()
  const fini = new Map<number, string>()
  const divers = new Map<number, string>()
  const finiAvecTeinture = new Map<number, number>()
  const colorisFini = new Map<number, string>()
  const colorisEcru = new Map<number, string>()

  if (refIds.length > 0) {
    const [ecruRows, finiRows, diversRows] = await Promise.all([
      query<{ IDref_ecru: number; reference: string | null }>(
        `SELECT IDref_ecru, reference FROM ref_ecru WHERE IDref_ecru IN (${refIds.join(',')})`,
      ),
      query<{ IDref_fini: number; reference: string | null; avec_teinture: number | null }>(
        `SELECT IDref_fini, reference, avec_teinture FROM ref_fini WHERE IDref_fini IN (${refIds.join(',')})`,
      ),
      query<{ IDref_divers: number; designation: string | null }>(
        `SELECT IDref_divers, designation FROM ref_divers WHERE IDref_divers IN (${refIds.join(',')})`,
      ),
    ])
    for (const r of await fixEncoding(ecruRows, 'ref_ecru', 'IDref_ecru', ['reference']))
      ecru.set(Number(r.IDref_ecru), (r.reference ?? '').toString())
    for (const r of await fixEncoding(finiRows, 'ref_fini', 'IDref_fini', ['reference'])) {
      fini.set(Number(r.IDref_fini), (r.reference ?? '').toString())
      finiAvecTeinture.set(Number(r.IDref_fini), Number((r as any).avec_teinture) || 0)
    }
    for (const r of await fixEncoding(diversRows, 'ref_divers', 'IDref_divers', ['designation']))
      divers.set(Number(r.IDref_divers), (r.designation ?? '').toString())
  }
  if (coloriIds.length > 0) {
    const [finiC, ecruC] = await Promise.all([
      query<{ IDref_fini_colori: number; reference: string | null }>(
        `SELECT IDref_fini_colori, reference FROM ref_fini_colori WHERE IDref_fini_colori IN (${coloriIds.join(',')})`,
      ),
      query<{ IDcolori_ecru: number; reference: string | null }>(
        `SELECT IDcolori_ecru, reference FROM colori_ecru WHERE IDcolori_ecru IN (${coloriIds.join(',')})`,
      ),
    ])
    for (const c of await fixEncoding(finiC, 'ref_fini_colori', 'IDref_fini_colori', ['reference']))
      colorisFini.set(Number(c.IDref_fini_colori), (c.reference ?? '').toString())
    for (const c of await fixEncoding(ecruC, 'colori_ecru', 'IDcolori_ecru', ['reference']))
      colorisEcru.set(Number(c.IDcolori_ecru), (c.reference ?? '').toString())
  }
  return { ecru, fini, divers, finiAvecTeinture, colorisFini, colorisEcru }
}

export function resolveRefLabel(maps: ResolvedMaps, IDref: number, typeKind: number): { label: string; kind: 'ecru' | 'fini' | 'divers' | null } {
  if (IDref <= 0) return { label: '', kind: null }
  if (typeKind === 1) return maps.ecru.has(IDref) ? { label: maps.ecru.get(IDref)!, kind: 'ecru' } : { label: '', kind: 'ecru' }
  if (typeKind === 2) return maps.fini.has(IDref) ? { label: maps.fini.get(IDref)!, kind: 'fini' } : { label: '', kind: 'fini' }
  if (typeKind === 3) return maps.divers.has(IDref) ? { label: maps.divers.get(IDref)!, kind: 'divers' } : { label: '', kind: 'divers' }
  // Unknown type — best effort across catalogs.
  if (maps.fini.has(IDref)) return { label: maps.fini.get(IDref)!, kind: 'fini' }
  if (maps.ecru.has(IDref)) return { label: maps.ecru.get(IDref)!, kind: 'ecru' }
  if (maps.divers.has(IDref)) return { label: maps.divers.get(IDref)!, kind: 'divers' }
  return { label: '', kind: null }
}

export function resolveColorisLabel(maps: ResolvedMaps, IDcolori: number, typeKind: number, IDref: number): string {
  if (IDcolori <= 0) return ''
  if (typeKind === 2) {
    const dyed = (maps.finiAvecTeinture.get(IDref) ?? 1) !== 0
    return dyed
      ? (maps.colorisFini.get(IDcolori) ?? maps.colorisEcru.get(IDcolori) ?? '')
      : (maps.colorisEcru.get(IDcolori) ?? maps.colorisFini.get(IDcolori) ?? '')
  }
  // écru (type 1) and fallback
  return maps.colorisEcru.get(IDcolori) ?? maps.colorisFini.get(IDcolori) ?? ''
}

/** One line's affecté, in both dims, split by where the matter stands (the line gauge's stages,
 *  2026-10-23): shipped, ready (a fini roll, or an écru roll on an écru line), at the dyer (an écru
 *  roll on a fini line), being knitted (affectation_cmd_tricotage). total = the sum. */
export interface AgregatLigne {
  nb_rolls: number
  total_metrage: number
  total_poids: number
  exp_metrage: number
  exp_poids: number
  pret_metrage: number
  pret_poids: number
  enno_metrage: number
  enno_poids: number
  trico_metrage: number
  trico_poids: number
  /** by form, whatever the stage (lib/besoin-stades.ts): fini rolls, écru pieces not dyed yet */
  fini_metrage: number
  fini_poids: number
  ecru_metrage: number
  ecru_poids: number
  /** fini rolls not validated yet, not shipped (still in quality control) + the latest one's entry, YYYYMMDD */
  controle_metrage: number
  controle_poids: number
  controle_recu_le: string | null
  /** écru still écru, affected to a dyer's line (stock_ecru.IDref_commande_affectation), per sst line id */
  ecru_chez_sst: Record<number, { metrage: number; poids: number }>
}

const agregatVide = (): AgregatLigne => ({
  nb_rolls: 0, total_metrage: 0, total_poids: 0, exp_metrage: 0, exp_poids: 0,
  pret_metrage: 0, pret_poids: 0, enno_metrage: 0, enno_poids: 0, trico_metrage: 0, trico_poids: 0,
  fini_metrage: 0, fini_poids: 0, ecru_metrage: 0, ecru_poids: 0,
  controle_metrage: 0, controle_poids: 0, controle_recu_le: null, ecru_chez_sst: {},
})

/** A roll's entry (stock_fini.date_saisie) as YYYYMMDD, whatever shape the driver returns. */
function ymdSaisie(v: unknown): string | null {
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null
    return `${v.getFullYear()}${String(v.getMonth() + 1).padStart(2, '0')}${String(v.getDate()).padStart(2, '0')}`
  }
  const d = String(v ?? '').replace(/[^0-9]/g, '').slice(0, 8)
  return /^(19|20)\d{6}$/.test(d) ? d : null
}

/** Per-line "affecté" aggregates keyed by IDligne_commande_client. The gauge
 *  counts EVERY affectation source, matching the legacy "854 / 800 Ml" figure
 *  on commande 3686:
 *   - stock_fini rolls reserved to the line (their own métrage),
 *   - stock_ecru rolls reserved to the line — at a dyer or not — whose métrage
 *    contribution is poids × rendement (écru rolls carry metrage = 0; legacy
 *    validates 240.60 kg × 3.548387 = 853.74 Ml),
 *   - what is still to knit of the affectation_cmd_tricotage planning (poids × rendement): the
 *     knitted part is already counted as its pieces, a done knitting line counts 0
 *     (kgATricoterParLigne — order 3885 showed 1 346,3 / 761,6 Ml).
 *  Needs each line's ref to resolve the rendement, hence the meta input. */
export async function lineReservationAggregates(
  lines: Array<{ id: number; typeKind: number; refId: number }>,
): Promise<Map<number, AgregatLigne>> {
  const out = new Map<number, AgregatLigne>()
  const metas = lines.filter((l) => l.id > 0)
  if (metas.length === 0) return out
  const inList = metas.map((l) => l.id).join(',')

  // rendement per fini line (batched); an écru line has none.
  const finiRefIds = Array.from(new Set(metas.filter((l) => lineStockKind(l.typeKind) === 'fini').map((l) => l.refId).filter((x) => x > 0)))
  const rdtByFini = new Map<number, number>()
  if (finiRefIds.length > 0) {
    const r = await query<{ IDref_fini: number; rendement: number | null }>(
      `SELECT IDref_fini, rendement FROM ref_fini WHERE IDref_fini IN (${finiRefIds.join(',')})`,
    )
    for (const row of r) rdtByFini.set(Number(row.IDref_fini), Number(row.rendement) || 0)
  }
  // An écru line is in kg — its pieces count by weight — unless its reference is
  // sold by the metre (LIVA #1355): then a piece is poids × its rendement Ml.
  const rdtByEcru = await loadRendementsVenteEcru(metas.filter((l) => lineStockKind(l.typeKind) === 'ecru').map((l) => l.refId))
  const rdtByLine = new Map<number, number>()
  for (const l of metas) {
    const kind = lineStockKind(l.typeKind)
    rdtByLine.set(l.id, kind === 'fini' ? (rdtByFini.get(l.refId) ?? 0) : (rdtByEcru.get(l.refId) ?? 0))
  }

  const [ecruRaw, fini, trico, mergedComponents] = await Promise.all([
    // Écru only counts while still écru: a roll already dyed into a stock_fini
    // (IDstock_ecru back-pointer) is represented by that fini roll — counting
    // its écru form too double-counted the gauge (commande 3643 showed
    // 4 404,8 / 1 635,0 Ml). Same NOT EXISTS as the available-écru pools.
    // A donated piece has left stock (#1154) and is hidden by every tab of
    // the screen — it must not feed the gauge either (LIVA #1173: 1448/17,
    // 10 kg in donation 2071 yet reserved to the Thuasne line, added 29,8 Ml
    // nobody could find). The legacy windows still write the two FKs
    // independently, so the filter stays even after the data repair.
    query<{ IDstock_ecru: number; IDligne_commande_client: number; metrage: number | null; poids: number | null; IDligne_expedition_ETM: number | null; IDref_commande_affectation: number | null }>(
      `SELECT se.IDstock_ecru, se.IDligne_commande_client, se.metrage, se.poids, se.IDligne_expedition_ETM, se.IDref_commande_affectation
       FROM stock_ecru se WHERE se.IDligne_commande_client IN (${inList})
         AND (se.IDcommande_donation IS NULL OR se.IDcommande_donation = 0)
         AND NOT EXISTS (SELECT 1 FROM stock_fini sfx WHERE sfx.IDstock_ecru = se.IDstock_ecru)`,
    ),
    query<{ IDligne_commande_client: number; IDref_fini: number | null; metrage: number | null; poids: number | null; IDligne_expedition: number | null; IDetat_stock_fini: number | null; date_saisie: unknown }>(
      `SELECT IDligne_commande_client, IDref_fini, metrage, poids, IDligne_expedition, IDetat_stock_fini, date_saisie FROM stock_fini
       WHERE IDligne_commande_client IN (${inList})
         AND (IDcommande_donation IS NULL OR IDcommande_donation = 0)`,
    ),
    // What is still to knit, never the planning kept forever (lib/tricotage-restant.ts).
    kgATricoterParLigne(metas.map((l) => l.id)),
    // Pieces merged into a grouped roll (LIVA #1149) are consumed too, but the
    // link table cannot join the NOT EXISTS above — filter them out in JS.
    mergedComponentEcruIds(),
  ])
  const ecru = ecruRaw.filter((r) => !mergedComponents.has(Number(r.IDstock_ecru)))
  // References switched « Expédier dès la réception » (#1351): their En Contrôle rolls are ready.
  const desReception = await refsExpedieesDesReception(fini.map((r) => Number(r.IDref_fini)))
  const acc = (lid: number) => {
    const a = out.get(lid) ?? agregatVide()
    out.set(lid, a)
    return a
  }
  const lineKind = new Map(metas.map((l) => [l.id, lineStockKind(l.typeKind)]))
  for (const r of fini) {
    const lid = Number(r.IDligne_commande_client) || 0
    if (lid === 0) continue
    const a = acc(lid)
    const metrage = Number(r.metrage) || 0
    const poids = Number(r.poids) || 0
    a.nb_rolls += 1
    a.total_metrage += metrage
    a.total_poids += poids
    a.fini_metrage += metrage
    a.fini_poids += poids
    // Shipped = état Expédié or attached to an expedition line. Ready = a roll that may ship
    // (lib/fini-expediable.ts: validated, or En contrôle on a reference shipped « dès la réception »,
    // #1351); the others are still the dyer's — the line status says « en ennoblissement » for them
    // too (statut-ligne-client.ts).
    if (Number(r.IDetat_stock_fini) === 4 || (Number(r.IDligne_expedition) || 0) > 0) {
      a.exp_metrage += metrage
      a.exp_poids += poids
    } else if (isFiniExpediable(r.IDetat_stock_fini, desReception.has(Number(r.IDref_fini)))) {
      a.pret_metrage += metrage
      a.pret_poids += poids
    } else {
      a.enno_metrage += metrage
      a.enno_poids += poids
      // Back from the dyer, not validated: what is left of the quality control (lib/delai-au-plus-tot.ts).
      a.controle_metrage += metrage
      a.controle_poids += poids
      const recu = ymdSaisie(r.date_saisie)
      if (recu && (!a.controle_recu_le || recu > a.controle_recu_le)) a.controle_recu_le = recu
    }
  }
  for (const r of ecru) {
    const lid = Number(r.IDligne_commande_client) || 0
    if (lid === 0) continue
    const a = acc(lid)
    const poids = Number(r.poids) || 0
    const rdt = rdtByLine.get(lid) ?? 0
    const metrage = rdt > 0 ? poids * rdt : Number(r.metrage) || 0
    a.nb_rolls += 1
    a.total_metrage += metrage
    a.total_poids += poids
    a.ecru_metrage += metrage
    a.ecru_poids += poids
    if ((Number(r.IDligne_expedition_ETM) || 0) > 0) {
      a.exp_metrage += metrage
      a.exp_poids += poids
    } else if (lineKind.get(lid) === 'fini') {
      // Still écru on a fini line: it goes (or went) to the dyer.
      a.enno_metrage += metrage
      a.enno_poids += poids
      const sst = Number(r.IDref_commande_affectation) || 0
      if (sst > 0) {
        const c = a.ecru_chez_sst[sst] ?? (a.ecru_chez_sst[sst] = { metrage: 0, poids: 0 })
        c.metrage += metrage
        c.poids += poids
      }
    } else {
      a.pret_metrage += metrage
      a.pret_poids += poids
    }
  }
  for (const [lid, poids] of trico) {
    const a = acc(lid)
    a.total_metrage += poids * (rdtByLine.get(lid) ?? 0)
    a.total_poids += poids
    a.trico_metrage += poids * (rdtByLine.get(lid) ?? 0)
    a.trico_poids += poids
  }
  for (const a of out.values()) {
    for (const k of Object.keys(a) as (keyof AgregatLigne)[]) { const v = a[k]; if (k !== 'nb_rolls' && typeof v === 'number') (a as any)[k] = round2c(v) }
    // The écru at each dyer is a share of ecru_metrage / ecru_poids: same precision (order 3945).
    for (const c of Object.values(a.ecru_chez_sst)) { c.metrage = round2c(c.metrage); c.poids = round2c(c.poids) }
  }
  return out
}

// ════════════════════════════════════════════════════════
//  DIVERS LINES (type 3) — article identity + shipment ledger
//  A divers line is NOT backed by stock rolls: it names a catalog article
//  (ref_divers) narrowed by up to two variation axes (IDVariation1/2 →
//  ref_divers_variation). It ships through the expedition_divers ledger, whose
//  header carries an IDcommande_client back-pointer:
//    expedition_divers (IDcommande_client = this order)
//      └ ligne_expedition_divers   = a CARTON (detail_ligne = its label)
//          └ ref_divers_expedie    = one row per article shipped in the carton
//  "Expédié" for a line = Σ quantite of the items whose (ref, v1, v2) matches
//  the line. On-hand comes from stock_divers, keyed on the same triple.
// ════════════════════════════════════════════════════════

/** Article key for a divers line / shipped item — ref + both variation axes. */
export function diversKey(refId: number, v1: number, v2: number): string {
  return `${refId}|${v1}|${v2}`
}

/** Batch-resolve ref_divers_variation labels (accent repair via repairAliased,
 *  same as the Expéditions screen — designation is a plain-named column). */
export async function resolveDiversVariations(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const u = Array.from(new Set(ids.filter((x) => Number.isInteger(x) && x > 0)))
  if (u.length === 0) return out
  const raw = await query<any>(
    `SELECT IDref_divers_variation, designation FROM ref_divers_variation WHERE IDref_divers_variation IN (${u.join(',')})`,
  )
  const fixed = await repairAliased(raw, 'ref_divers_variation', 'IDref_divers_variation', { designation: 'designation' })
  for (const v of fixed as any[]) out.set(Number(v.IDref_divers_variation), (v.designation ?? '').toString())
  return out
}

/** All expedition_divers headers attached to a commande, newest first. */
async function diversExpeditionIds(commandeId: number): Promise<number[]> {
  const rows = await query<{ IDexpedition_divers: number }>(
    `SELECT IDexpedition_divers FROM expedition_divers WHERE IDcommande_client = ${commandeId}`,
  )
  return rows.map((r) => Number(r.IDexpedition_divers)).filter((x) => x > 0).sort((a, b) => b - a)
}

/** Σ shipped quantity per article key across the commande's divers shipments. */
export async function diversShippedByArticle(commandeId: number): Promise<Map<string, number>> {
  return (await diversShippedByCommandes([commandeId])).get(commandeId) ?? new Map()
}

/** Same, batched over several commandes (the list computes every open order's line status). */
export async function diversShippedByCommandes(commandeIds: number[]): Promise<Map<number, Map<string, number>>> {
  const out = new Map<number, Map<string, number>>()
  const ids = Array.from(new Set(commandeIds.filter((x) => Number.isInteger(x) && x > 0)))
  if (ids.length === 0) return out
  const exps = await query<{ IDexpedition_divers: number; IDcommande_client: number }>(
    `SELECT IDexpedition_divers, IDcommande_client FROM expedition_divers WHERE IDcommande_client IN (${ids.join(',')})`,
  )
  const cmdParExp = new Map(exps.map((e) => [Number(e.IDexpedition_divers), Number(e.IDcommande_client)]))
  if (cmdParExp.size === 0) return out
  const cartons = await query<{ IDligne_expedition_divers: number; IDexpedition_divers: number }>(
    `SELECT IDligne_expedition_divers, IDexpedition_divers FROM ligne_expedition_divers WHERE IDexpedition_divers IN (${[...cmdParExp.keys()].join(',')})`,
  )
  const cmdParCarton = new Map(cartons.map((c) => [Number(c.IDligne_expedition_divers), cmdParExp.get(Number(c.IDexpedition_divers)) ?? 0]))
  if (cmdParCarton.size === 0) return out
  const items = await query<any>(
    `SELECT IDligne_expedition_divers, quantite, IDref_divers, IDVariation1, IDVariation2 FROM ref_divers_expedie ` +
      `WHERE IDligne_expedition_divers IN (${[...cmdParCarton.keys()].join(',')})`,
  )
  for (const i of items as any[]) {
    const cmd = cmdParCarton.get(Number(i.IDligne_expedition_divers)) ?? 0
    if (!cmd) continue
    const m = out.get(cmd) ?? new Map<string, number>()
    const k = diversKey(Number(i.IDref_divers) || 0, Number(i.IDVariation1) || 0, Number(i.IDVariation2) || 0)
    m.set(k, round2c((m.get(k) ?? 0) + (Number(i.quantite) || 0)))
    out.set(cmd, m)
  }
  return out
}

/** On-hand stock_divers quantity for a set of article keys (0 when untracked). */
async function diversStockByArticle(refIds: number[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const u = Array.from(new Set(refIds.filter((x) => x > 0)))
  if (u.length === 0) return out
  const rows = await query<any>(
    `SELECT IDref_divers, quantite, IDVariation1, IDVariation2 FROM stock_divers WHERE IDref_divers IN (${u.join(',')})`,
  )
  for (const r of rows as any[]) {
    const k = diversKey(Number(r.IDref_divers) || 0, Number(r.IDVariation1) || 0, Number(r.IDVariation2) || 0)
    out.set(k, round2c((out.get(k) ?? 0) + (Number(r.quantite) || 0)))
  }
  return out
}

// ════════════════════════════════════════════════════════
//  DETAIL
// ════════════════════════════════════════════════════════

commandesClientRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }

    // SELECT * is safe on commande_client (unlike client); accented keys
    // (archivé/expedié/envoyé_client) come back mangled and are simply ignored.
    const rows = await query<any>(`SELECT * FROM commande_client WHERE IDcommande_client = ${id}`)
    if (rows.length === 0) { res.status(404).json({ error: 'Commande not found' }); return }
    const fixedHeader = await fixEncoding(rows, 'commande_client', 'IDcommande_client',
      ['ref_client', 'commentaire', 'commentaire_interne', 'observations_facturation'])
    const h = fixedHeader[0] as any
    // commentaire fields read as plain (legacy reads commande_client.commentaire
    // as plain text); stripRtf defensively in case a row still carries RTF.
    h.commentaire = stripRtf(h.commentaire) || null
    h.commentaire_interne = stripRtf(h.commentaire_interne) || null
    h.observations_facturation = stripRtf(h.observations_facturation) || null

    const IDclient = Number(h.IDclient) || 0
    const [clientNames, ficheRows, adrLivRows, adrFacRows, lignesRaw] = await Promise.all([
      resolveClientNames([IDclient]),
      // "Fiche client" = client.commentaire — customer-specific handling notes
      // the legacy app surfaces on every commande (procedures, contrôle rules…).
      IDclient > 0
        ? query<any>(`SELECT IDclient, commentaire, relance_sur_appel FROM client WHERE IDclient = ${IDclient}`)
        : Promise.resolve([]),
      h.IDadresse_livraison
        ? query(`SELECT IDadresse, nom, adresse1, adresse2, adresse3, cp, ville, pays FROM adresse WHERE IDadresse = ${n(h.IDadresse_livraison)}`)
        : Promise.resolve([]),
      h.IDadresse_facturation
        ? query(`SELECT IDadresse, nom, adresse1, adresse2, adresse3, cp, ville, pays FROM adresse WHERE IDadresse = ${n(h.IDadresse_facturation)}`)
        : Promise.resolve([]),
      // TYPE is a reserved word → alias type_kind. IDcolori is lowercase. The
      // accented delai_annoncé (PG: delai_annonce) only where it can be named.
      query<any>(
        `SELECT IDligne_commande_client, IDcommande_client, TYPE AS type_kind,
                IDreference, IDcolori, IDVariation1, IDVariation2,
                quantite, unite, prix, poids, date_livraison, commentaire,
                mode_livraison, IDetude_col${canNameAccented() ? ', delai_annonce AS delai_initial' : ''}
         FROM ligne_commande_client
         WHERE IDcommande_client = ${id}
         ORDER BY IDligne_commande_client`,
      ),
    ])

    // 795 « A Définir » reads as one clean label (LIVA #1189).
    const adrLiv = withAdresseADefinir((await fixEncoding(adrLivRows, 'adresse', 'IDadresse', ['nom', 'adresse1', 'adresse2', 'adresse3', 'ville', 'pays']))[0] ?? null)
    const adrFac = (await fixEncoding(adrFacRows, 'adresse', 'IDadresse', ['nom', 'adresse1', 'adresse2', 'adresse3', 'ville', 'pays']))[0] ?? null
    const ficheFixed = (await fixEncoding(ficheRows, 'client', 'IDclient', ['commentaire']))[0] as any
    const clientFiche = (stripRtf(ficheFixed?.commentaire) || '').trim() || null
    const lignesFixed = (await fixEncoding(lignesRaw, 'ligne_commande_client', 'IDligne_commande_client', ['commentaire'])) as any[]
    for (const l of lignesFixed) l.commentaire = stripRtf(l.commentaire) || null

    const lignesForResolve = lignesFixed.map((l) => ({
      IDreference: Number(l.IDreference) || 0,
      IDcolori: Number(l.IDcolori) || 0,
      type_kind: Number(l.type_kind) || 0,
    }))
    const maps = await resolveLineLabels(lignesForResolve)
    const aggMap = await lineReservationAggregates(lignesFixed.map((l) => ({
      id: Number(l.IDligne_commande_client) || 0,
      typeKind: Number(l.type_kind) || 0,
      refId: Number(l.IDreference) || 0,
    })))
    // Yarn reserved but not launched yet, as écru the line can make (lib/reservation-fil.ts):
    // the scarcest yarn decides. Shown as the gauge's last stage, never beyond the quantity.
    const filParLigne = await filReserveParLigne(lignesFixed.filter((l: any) => Number(l.type_kind) !== 3).map((l: any) => ({
      id: Number(l.IDligne_commande_client), typeKind: Number(l.type_kind) || 0, refId: Number(l.IDreference) || 0,
      coloriId: Number(l.IDcolori) || 0, unite: Number(l.unite) || 0,
    })))

    // Divers lines carry no rolls — their variation labels and shipped totals
    // come from the ref_divers_variation catalog and the expedition_divers ledger.
    const diversLines = lignesFixed.filter((l) => Number(l.type_kind) === 3)
    const [variationLabels, diversShipped, diversStock] = await Promise.all([
      resolveDiversVariations(diversLines.flatMap((l) => [Number(l.IDVariation1) || 0, Number(l.IDVariation2) || 0])),
      diversLines.length > 0 ? diversShippedByArticle(id) : Promise.resolve(new Map<string, number>()),
      diversStockByArticle(diversLines.map((l) => Number(l.IDreference) || 0)),
    ])

    // Computed status per line (lib/statut-ligne-client.ts): shown next to the free commentaire, never written to it.
    const soldee = Number(h.est_soldee) === 1
    const faits = await faitsLignesClient(lignesFixed.map((l) => {
      const typeKind = Number(l.type_kind) || 0
      const refId = Number(l.IDreference) || 0
      return {
        id: Number(l.IDligne_commande_client) || 0,
        typeKind,
        refId,
        unite: Number(l.unite) || 0,
        quantite: Number(l.quantite) || 0,
        soldee,
        expedieDivers: typeKind === 3
          ? (diversShipped.get(diversKey(refId, Number(l.IDVariation1) || 0, Number(l.IDVariation2) || 0)) ?? 0)
          : undefined,
      }
    }))
    // A divers line whose stock on hand does not cover what is left to ship: it waits for its stock.
    const sansStock = (l: any): boolean => {
      const f = faits.get(Number(l.IDligne_commande_client))
      return Number(l.type_kind) === 3 && !!f && stockDiversManquant(
        diversStock.get(diversKey(Number(l.IDreference) || 0, Number(l.IDVariation1) || 0, Number(l.IDVariation2) || 0)),
        f.quantite - f.expedie,
      )
    }
    // A « commande complète » line waits while another line of the order is still in production
    // (or a divers line waits for its stock).
    const incomplete = commandeIncomplete(lignesFixed.flatMap((l) => {
      const f = faits.get(Number(l.IDligne_commande_client))
      return f ? [{ etat: statutLigneClient(f, '').etat, typeKind: Number(l.type_kind) || 0, stockManquant: sansStock(l) }] : []
    }))

    const [etudes, lancements, sansDate, exps] = await Promise.all([
      etudesParId(lignesFixed.map((l) => Number(l.IDetude_col) || 0)),
      datesLancement(lignesFixed.map((l) => Number(l.IDligne_commande_client) || 0)),
      urgencesSansDate(lignesFixed.map((l) => Number(l.IDligne_commande_client) || 0)),
      expeditions([id]),
    ])
    const expedition = exps.get(id) ?? EXPEDITION_DEFAUT
    // Rolls the line represents, sized like the Fiche tarif (lib/rouleaux-estimes.ts) — hover of « Commandé ».
    const rouleaux = await rouleauxEstimesParLigne(lignesFixed.map((l) => ({
      id: Number(l.IDligne_commande_client), typeKind: Number(l.type_kind) || 0, refId: Number(l.IDreference) || 0,
      unite: Number(l.unite) || 0, quantite: Number(l.quantite) || 0,
    })))
    // Earliest date per line while it is still to make (doctrine des délais §5 ter).
    const partenaires = soldee ? null : await partenairesParDefaut()
    const today = aujourdhuiYmd()
    // Matter already at a partner (its délai) and the order's state: an order « En cours » reads its lines
    // in margin / delay, without the Malterre reserve (lib/delai-au-plus-tot.ts, Vincent 2026-11-02).
    const [ordresParLigne, enPrepLignes, desReception] = partenaires
      ? await Promise.all([
        ordresEnCoursParLigne(lignesFixed.map((l) => Number(l.IDligne_commande_client) || 0), aggMap),
        commandesEnPreparation([id]),
        // References shipped « dès la réception » (#1351): no quality control in their earliest date.
        refsExpedieesDesReception(lignesFixed.filter((l) => lineStockKind(Number(l.type_kind) || 0) === 'fini').map((l) => Number(l.IDreference) || 0)),
      ])
      : [new Map<number, OrdresLigne>(), new Set<number>(), new Set<number>()]
    const commandeEnCours = !enPrepLignes.has(id)

    const lignes = lignesFixed.map((l) => {
      const typeKind = Number(l.type_kind) || 0
      const refId = Number(l.IDreference) || 0
      const colId = Number(l.IDcolori) || 0
      const etudeId = Number(l.IDetude_col) || 0
      const etude = etudeId > 0 ? (etudes.get(etudeId) ?? null) : null
      const f = faits.get(Number(l.IDligne_commande_client))
      const statut = f ? statutLigneClient(f, uniteLabel(l.unite) || (lineDim(l.unite) === 'metrage' ? 'Ml' : 'Kg')) : null
      const resolved = resolveRefLabel(maps, refId, typeKind)
      const agg = aggMap.get(Number(l.IDligne_commande_client)) ?? agregatVide()
      const qty = Number(l.quantite) || 0
      const prix = Number(l.prix) || 0
      const v1 = Number(l.IDVariation1) || 0
      const v2 = Number(l.IDVariation2) || 0
      const dateLigne = typeof l.date_livraison === 'string' && /^\d{8}$/.test(l.date_livraison) ? l.date_livraison : null
      // The line's earliest date, from any day (lib/delai-au-plus-tot.ts); null on a divers line.
      const kindLigne = lineStockKind(typeKind)
      const calcul: CalculLigne | null = partenaires && kindLigne !== 'none' ? {
        calc: (aujourdhui, plan, dateRetenue = null) => auPlusTotDe(
          { id: Number(l.IDligne_commande_client), typeKind, refId, coloriId: colId, unite: Number(l.unite) || 0, quantite: qty },
          agg, filParLigne.get(Number(l.IDligne_commande_client)) ?? 0, f, rouleaux.get(Number(l.IDligne_commande_client)), partenaires, aujourdhui,
          dateRetenue, ordresParLigne.get(Number(l.IDligne_commande_client)), commandeEnCours, desReception, plan),
        kind: kindLigne,
        sansControle: kindLigne === 'fini' && desReception.has(refId),
        partenaires,
      } : null
      // Launched on its planned date, ready on… (a planning too late is red now, lib/urgence-commande-client.ts),
      // and the urgency that launch is planned with (lib/lancement-ligne.ts). On the launch day and after,
      // the plan still tells the launch dialog to open « en urgence ».
      const lancement = lancements.get(Number(l.IDligne_commande_client))
      // The dyeing planned « en urgence » without a launch date (LIVA #1396): it follows the knitting.
      const prevueSansDate = !lancement && sansDate.has(Number(l.IDligne_commande_client))
      const planifie = calcul && statut?.etat === 'a_lancer' && (lancement || prevueSansDate)
        ? lancementPlanifie(calcul, { today, lance: lancement?.date ?? null, etape: lancement ? lancement.etape : 'ennoblissement', delai: dateLigne })
        : null
      const aVenir = !!lancement && lancement.date > today
      const preteSiLance = planifie && aVenir ? (planifie.standard?.date ?? null) : null
      // « En tricotage »: the urgency the dyeing that follows can be planned with (the Ennoblissement
      // tab offers it), null when the line is in time or its dyeing does not follow that knitting.
      const apresTricotage = calcul && statut?.etat === 'tricotage' && !soldee
        ? urgenceApresTricotage(calcul, { today, delai: dateLigne })
        : null
      const urgencePrevue = lancement?.urgencePrevue ? (planifie?.urgence ?? null)
        : prevueSansDate ? (statut?.etat === 'tricotage' ? apresTricotage : (planifie?.urgence ?? null))
          : null
      // The timeline of a line held by a launch date to come: from that date, with its planned urgency
      // while it holds the client's date (the hover of the line's date).
      const frisePlanifiee = planifie && aVenir ? (urgencePrevue?.tient ? planifie.avecUrgence : planifie.standard) : null
      // The earliest date from where the matter is now (the hover of the line's date, and its colour: a
      // partner's délai that leaves no margin is red, LIVA #1364).
      const auPlusTotLigne = calcul
        ? auPlusTotDeLaLigne(calcul, { today, delai: dateLigne, urgencePrevue: prevueSansDate && statut?.etat === 'tricotage', dateRetenue: dateLigne })
        : null
      return {
        IDligne_commande_client: Number(l.IDligne_commande_client),
        IDcommande_client: Number(l.IDcommande_client),
        type: typeKind,
        IDreference: refId,
        IDcolori: colId,
        IDVariation1: v1,
        IDVariation2: v2,
        variation1_label: typeKind === 3 && v1 > 0 ? (variationLabels.get(v1) ?? null) : null,
        variation2_label: typeKind === 3 && v2 > 0 ? (variationLabels.get(v2) ?? null) : null,
        quantite: qty,
        unite: Number(l.unite) || 0,
        unite_label: uniteLabel(l.unite),
        prix,
        poids: Number(l.poids) || 0,
        date_livraison: l.date_livraison ?? null,
        // The engagement: the first D given (frozen, doctrine des délais §8), null when unknown (lines older than 2026-10-11).
        delai_initial: typeof l.delai_initial === 'string' && /^\d{8}$/.test(l.delai_initial) ? l.delai_initial : null,
        mode_livraison: departLigne(l.mode_livraison),
        // The launch date of the next step (lib/lancement-ligne.ts): holds a line « à lancer » until then.
        date_lancement: lancement?.date ?? null,
        etape_lancement: lancement ? lancement.etape : prevueSansDate ? 'ennoblissement' as const : null,
        /** the earliest ready date if launched on date_lancement (YYYYMMDD), null without a date to come */
        prete_si_lance_le: preteSiLance,
        /** the launch is planned « en urgence »: the date to ask of the partner (YYYYMMDD), the working
         *  days that leaves it against its standard, and whether the client's date then holds; null =
         *  none planned, or none needed any more */
        urgence_prevue: urgencePrevue,
        /** « en tricotage »: the urgency its dyeing can be planned with, without a launch date (`prevue`
         *  = it is); null when there is none to plan and none planned */
        urgence_apres_tricotage: statut?.etat === 'tricotage' && !soldee && (apresTricotage || prevueSansDate)
          ? { prevue: prevueSansDate, urgence: apresTricotage }
          : null,
        /** the timeline from the launch date (the wait, then the steps), null without a date to come */
        au_plus_tot_planifie: frisePlanifiee
          ? { ...frisePlanifiee, marge: margeJours(frisePlanifiee, dateLigne), en_cours: commandeEnCours }
          : null,
        commentaire: l.commentaire ?? null,
        ref_label: resolved.label || null,
        ref_kind: resolved.kind,
        colori_reference: resolveColorisLabel(maps, colId, typeKind, refId) || null,
        // The étude coloris the line waits for (or came from, once its coloris is set).
        IDetude_col: etudeId,
        etude: etude
          ? { id: etude.id, libelle: etude.libelle, attente: etude.attente, depuis: etude.attenteDepuis, relance_le: etude.relanceLe, derniere_relance: etude.derniereRelance }
          : null,
        montant: qty * prix,
        rouleaux_estimes: rouleaux.get(Number(l.IDligne_commande_client)) ?? null,
        au_plus_tot: auPlusTotLigne
          ? { ...auPlusTotLigne, marge: margeJours(auPlusTotLigne, dateLigne), en_cours: commandeEnCours }
          : null,
        // affectation aggregates + the gauge basis (poids for Kg, metrage for Ml)
        nb_rolls: agg.nb_rolls,
        total_metrage: agg.total_metrage,
        total_poids: agg.total_poids,
        affecte: lineDim(l.unite) === 'metrage' ? agg.total_metrage : agg.total_poids,
        // The gauge's stages, in the line's dim (the yarn reserved: filParLigne, below).
        avancement: (() => {
          const m = lineDim(l.unite) === 'metrage'
          const lid = Number(l.IDligne_commande_client)
          return {
            expedie: m ? agg.exp_metrage : agg.exp_poids,
            pret: m ? agg.pret_metrage : agg.pret_poids,
            ennoblissement: m ? agg.enno_metrage : agg.enno_poids,
            tricotage: m ? agg.trico_metrage : agg.trico_poids,
            fil: filParLigne.get(lid) ?? 0,
          }
        })(),
        expedie: typeKind === 3
          ? (diversShipped.get(diversKey(refId, v1, v2)) ?? 0)
          : lineDim(l.unite) === 'metrage' ? agg.exp_metrage : agg.exp_poids,
        // Shown état: « planifiée » while its launch date is to come (etatAffiche); the colour below
        // still reads the computed état + the date.
        statut: statut && !soldee
          ? { ...statut, etat: etatAffiche(statut.etat, typeKind, lancements.get(Number(l.IDligne_commande_client))?.date, new Date(), etudeUrgence(etudeId, colId, etudes), sansStock(l)) }
          : statut,
        // A ready line « sur appel »: the day the client is to be chased (the day it turns red), printed
        // on its card. Internal: never in the espace client (lib/espace-commandes.ts « stays out »).
        relance_appel_le: statut && !soldee
          ? relanceAppelLe({
            etat: statut.etat,
            typeKind,
            dateLivraison: typeof l.date_livraison === 'string' ? l.date_livraison : null,
            ...urgenceExpedition(expedition, l.mode_livraison),
            commandeIncomplete: incomplete,
            relanceAppel: relanceAppelDe(ficheRows[0]?.relance_sur_appel),
          })
          : null,
        // The line's own colour on the list's rule (closed order: neutral), drives the délai's tint.
        urgence: statut && !soldee
          ? urgenceLigne({
            etat: statut.etat,
            typeKind,
            dateLivraison: typeof l.date_livraison === 'string' ? l.date_livraison : null,
            ...urgenceExpedition(expedition, l.mode_livraison),
            commandeIncomplete: incomplete,
            relanceAppel: relanceAppelDe(ficheRows[0]?.relance_sur_appel),
            etude: etudeUrgence(etudeId, colId, etudes),
            filAttenduLe: f ? filAttenduLe(f) : null,
            lancementLe: lancement?.date ?? null,
            lancementEtape: lancement?.etape ?? null,
            ecruATransferer: !!f && ecruATransferer(f),
            preteSiLanceLe: preteSiLance,
            urgencePrevue: !!urgencePrevue?.tient,
            preteAuPlusTot: auPlusTotLigne?.date ?? null,
            urgenceReponseLe: urgenceEtapeDe(auPlusTotLigne)?.reponseAttendue ?? null,
            urgenceChez: urgenceChezDe(auPlusTotLigne),
            stockManquant: sansStock(l),
          }, new Date())?.niveau ?? null
          : null,
      }
    })

    // Donation orders attach stock pieces instead of lignes; the count drives
    // the UI lock on the Donation toggle (can't untick while pieces remain).
    let nbDonationPieces = 0
    if (Number(h.donation) === 1) {
      const [pe, pf] = await Promise.all([
        query<{ nb: number }>(`SELECT COUNT(*) AS nb FROM stock_ecru WHERE IDcommande_donation = ${id}`),
        query<{ nb: number }>(`SELECT COUNT(*) AS nb FROM stock_fini WHERE IDcommande_donation = ${id}`),
      ])
      nbDonationPieces = (Number(pe[0]?.nb) || 0) + (Number(pf[0]?.nb) || 0)
    }

    const tombe_metier = await computeTombeMetier(lignesFixed.map((l) => ({
      type_kind: Number(l.type_kind) || 0,
      IDreference: Number(l.IDreference) || 0,
      IDcolori: Number(l.IDcolori) || 0,
      quantite: Number(l.quantite) || 0,
      unite: Number(l.unite) || 0,
    })))

    // « En préparation » until « Valider la commande » (lib/preparation-commande.ts, doctrine des délais §5 ter).
    const [enPrep, valid] = await Promise.all([commandesEnPreparation([id]), validation(id)])
    const enPreparation = enPrep.has(id)

    res.json({
      IDcommande_client: id,
      IDclient,
      client_nom: clientNames.get(IDclient) ?? '',
      en_preparation: enPreparation,
      validee_le: enPreparation ? null : valid.validee_le,
      validee_par: enPreparation ? null : valid.validee_par,
      client_fiche: clientFiche,
      // Days after the délai before a ready « sur appel » line turns red (client's own or 120).
      relance_sur_appel: relanceAppelDe(ficheRows[0]?.relance_sur_appel),
      numero: h.numero != null ? Number(h.numero) : null,
      date_commande: h.date_commande ?? null,
      ref_client: h.ref_client ?? null,
      IDadresse_livraison: Number(h.IDadresse_livraison) || 0,
      IDadresse_facturation: Number(h.IDadresse_facturation) || 0,
      IDmode_paiement: Number(h.IDmode_paiement) || 0,
      IDecheance: Number(h.IDecheance) || 0,
      commentaire: h.commentaire ?? null,
      commentaire_interne: h.commentaire_interne ?? null,
      observations_facturation: h.observations_facturation ?? null,
      est_soldee: Number(h.est_soldee) || 0,
      donation: Number(h.donation) || 0,
      // « Expédier toutes les lignes ensemble » (lib/mode-expedition.ts); the départ is each line's.
      expedition_groupee: expedition.groupee,
      nb_donation_pieces: nbDonationPieces,
      remise: Number(h.remise) || 0,
      frais_port: Number(h.frais_port) || 0,
      IDdossier: Number(h.IDdossier) || 0,
      adresse_livraison: adrLiv,
      adresse_facturation: adrFac,
      lignes,
      tombe_metier,
    })
  } catch (err) {
    console.error('Error fetching commande-client detail:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  HEADER CRUD
// ════════════════════════════════════════════════════════

/** Guard for the commande write paths: create, header edit, delete, line
 *  CRUD (edit_commandes_client permission). View-mode workflows (état pill,
 *  affectation, expédier, observations, documents, email) stay open.
 *  Sends the 401/403 itself and returns false when the caller is not allowed. */
export async function requireEditCommandes(req: Request, res: Response): Promise<boolean> {
  if (req.userId === undefined) {
    res.status(401).json({ error: 'not authenticated' })
    return false
  }
  const allowed = await userHasPermission(req.userId, isEffectiveAdmin(req), 'edit_commandes_client')
  if (!allowed) {
    res.status(403).json({ error: 'permission denied: edit_commandes_client' })
    return false
  }
  return true
}

commandesClientRouter.post('/', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const parsed = commandeBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const d = parsed.data
    if (!d.IDclient) { res.status(400).json({ error: 'IDclient is required' }); return }

    const dateCmd = d.date_commande ? dateStr(d.date_commande) : (() => {
      const t = new Date()
      return `${t.getFullYear()}${String(t.getMonth() + 1).padStart(2, '0')}${String(t.getDate()).padStart(2, '0')}`
    })()

    // numero allocator with collision retry. Accented columns omitted (HFSQL
    // zero-fills archivé/expedié/envoyé_client).
    let newNumero = 0
    let inserted = false
    let lastErr: unknown = null
    for (let attempt = 0; attempt < 3 && !inserted; attempt++) {
      newNumero = await nextNumero()
      try {
        await query(
          `INSERT INTO commande_client
             (IDclient, IDsociete, IDcommande_ETM, numero, date_commande,
              IDadresse_livraison, IDadresse_facturation, IDmode_paiement, IDecheance,
              ref_client, commentaire, est_soldee, remise, donation,
              attente_paiement, frais_port, IDdossier)
           VALUES
             (${n(d.IDclient)}, 1, 0, ${newNumero}, '${dateCmd}',
              ${n(d.IDadresse_livraison ?? 0)}, ${n(d.IDadresse_facturation ?? 0)},
              ${n(d.IDmode_paiement ?? 0)}, ${n(d.IDecheance ?? 0)},
              ${sqlText(d.ref_client ?? '')}, ${sqlText(d.commentaire ?? '')}, 0,
              ${Number(d.remise) || 0}, 0, 0, ${Number(d.frais_port) || 0}, 0)`,
        )
        inserted = true
      } catch (e) { lastErr = e }
    }
    if (!inserted) throw lastErr ?? new Error('insert failed after 3 attempts')

    const newRows = await query<{ IDcommande_client: number }>(
      `SELECT IDcommande_client FROM commande_client
       WHERE IDsociete = 1 AND numero = ${newNumero} ORDER BY IDcommande_client DESC`,
    )
    const newId = Number(newRows[0]?.IDcommande_client) || 0
    // A new order is prepared before it commits to anything (doctrine des délais §5 ter).
    if (newId > 0) await mettreEnPreparation(newId)
    res.status(201).json({ IDcommande_client: newId })
  } catch (err) {
    console.error('Error creating commande-client:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.put('/:id', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const parsed = commandeBody.partial().safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const d = parsed.data

    const sets: string[] = []
    if (d.IDclient !== undefined) sets.push(`IDclient = ${n(d.IDclient)}`)
    if (d.date_commande !== undefined) sets.push(`date_commande = '${dateStr(d.date_commande)}'`)
    if (d.ref_client !== undefined) sets.push(`ref_client = ${sqlText(d.ref_client)}`)
    if (d.IDadresse_livraison !== undefined) sets.push(`IDadresse_livraison = ${n(d.IDadresse_livraison)}`)
    if (d.IDadresse_facturation !== undefined) sets.push(`IDadresse_facturation = ${n(d.IDadresse_facturation)}`)
    if (d.IDmode_paiement !== undefined) sets.push(`IDmode_paiement = ${n(d.IDmode_paiement)}`)
    if (d.IDecheance !== undefined) sets.push(`IDecheance = ${n(d.IDecheance)}`)
    if (d.commentaire !== undefined) sets.push(`commentaire = ${sqlText(d.commentaire)}`)
    if (d.commentaire_interne !== undefined) sets.push(`commentaire_interne = ${sqlText(d.commentaire_interne)}`)
    if (d.remise !== undefined) sets.push(`remise = ${Number(d.remise) || 0}`)
    if (d.frais_port !== undefined) sets.push(`frais_port = ${Number(d.frais_port) || 0}`)
    // Closing has ONE door, PUT /:id/etat: its own permission, and the pieces still reserved in stock
    // (lib/cloture-commande-client.ts). This route never moves the state (it took it without either check).
    if (d.est_soldee !== undefined) {
      const actuel = await loadCommandeSoldee(id)
      if (actuel !== null && d.est_soldee !== (actuel === 1 ? 1 : 0)) {
        res.status(409).json({ error: 'etat_par_cloture', message: 'L’état de la commande se change par « Clôturer » / « Rouvrir », au pied de la fiche.' })
        return
      }
    }
    if (d.donation !== undefined) {
      // Permission-gated: only 403 when the value actually changes, so a
      // client echoing the current flag alongside other header edits passes.
      const cur = await query<{ donation: number | null }>(
        `SELECT donation FROM commande_client WHERE IDcommande_client = ${id}`,
      )
      const currentDonation = Number(cur[0]?.donation) === 1 ? 1 : 0
      if (d.donation !== currentDonation) {
        if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
        const allowed = await userHasPermission(req.userId, isEffectiveAdmin(req), 'donation_commande_client')
        if (!allowed) { res.status(403).json({ error: 'permission denied: donation_commande_client' }); return }
        // The flag rewires the whole order model (lignes ↔ donation pieces),
        // so it can only flip while the commande is still empty on both sides.
        if (d.donation === 1) {
          const lr = await query<{ nb: number }>(
            `SELECT COUNT(*) AS nb FROM ligne_commande_client WHERE IDcommande_client = ${id}`,
          )
          if ((Number(lr[0]?.nb) || 0) > 0) {
            res.status(409).json({
              error: 'donation_has_lines',
              message: 'Impossible d’activer la donation : la commande a déjà des lignes.',
            })
            return
          }
        } else {
          const [pe, pf] = await Promise.all([
            query<{ nb: number }>(`SELECT COUNT(*) AS nb FROM stock_ecru WHERE IDcommande_donation = ${id}`),
            query<{ nb: number }>(`SELECT COUNT(*) AS nb FROM stock_fini WHERE IDcommande_donation = ${id}`),
          ])
          if ((Number(pe[0]?.nb) || 0) + (Number(pf[0]?.nb) || 0) > 0) {
            res.status(409).json({
              error: 'donation_has_pieces',
              message: 'Impossible de désactiver la donation : des pièces sont encore attachées à la commande.',
            })
            return
          }
        }
        sets.push(`donation = ${d.donation}`)
      }
    }
    if (sets.length === 0 && d.expedition_groupee === undefined) { res.status(400).json({ error: 'No fields to update' }); return }

    if (sets.length > 0) await query(`UPDATE commande_client SET ${sets.join(', ')} WHERE IDcommande_client = ${id}`)
    if (d.expedition_groupee !== undefined) await fixerExpedition(id, { groupee: d.expedition_groupee })
    res.json({ ok: true })
  } catch (err) {
    console.error('Error updating commande-client:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// « Valider la commande », one way: no road back to « En préparation » (doctrine des délais §5 ter, lib/preparation-commande.ts).
commandesClientRouter.post('/:id/valider', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(id))) return
    if (!(await estEnPreparation(id))) { res.status(409).json({ error: 'deja_validee', message: 'La commande est déjà validée.' }); return }
    // A line without a date takes its earliest date (doctrine des délais §5 ter) — never a line waiting
    // for its étude coloris: validated without a date, it takes one once the coloris is accepted.
    const lignes = await mpsPg()<{ id: number; t: number; r: number; c: number; u: number; q: number }[]>`
      SELECT idligne_commande_client AS id, type AS t, idreference AS r, idcolori AS c, unite AS u, quantite AS q
        FROM ligne_commande_client WHERE idcommande_client = ${id} AND date_livraison IS NULL
         AND NOT (idetude_col > 0 AND COALESCE(idcolori, 0) = 0)`
    const plusTot = await auPlusTotLignes(lignes.map((l) => ({
      id: Number(l.id), typeKind: Number(l.t) || 0, refId: Number(l.r) || 0, coloriId: Number(l.c) || 0, unite: Number(l.u) || 0, quantite: Number(l.q) || 0,
    })))
    const dates = new Map([...plusTot].flatMap(([lid, d]) => (d ? [[lid, d.date] as [number, string]] : [])))
    const r = await validerCommande(id, req.userId ?? 0, req.userId ? await nomUtilisateur(req.userId) : null, dates)
    if (!r.ok) { res.status(409).json({ error: 'validation_impossible', message: r.message }); return }
    res.json({ ok: true })
  } catch (err) {
    console.error('Error validating commande-client:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Binary est_soldee toggle (sidebar footer pill) — gated on its own
// cloture_commande_client permission (NOT edit_commandes_client: closing /
// reopening is a distinct responsibility from editing the commande).
commandesClientRouter.put('/:id/etat', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
    const allowed = await userHasPermission(req.userId, isEffectiveAdmin(req), 'cloture_commande_client')
    if (!allowed) { res.status(403).json({ error: 'permission denied: cloture_commande_client' }); return }
    const est = Number(req.body?.est_soldee) === 1 ? 1 : 0
    // Never closed while pieces in stock are still reserved to it (#1433): 409 with the pieces, and
    // `liberer` (the pieces the refusal showed) releases them with the closing. Reopening is free.
    if (est === 1) {
      const r = await cloturerCommande(id, lireALiberer(req.body?.liberer))
      if (!r.ok) { res.status(409).json(r.refus); return }
      res.json({ ok: true, est_soldee: 1, liberees: r.liberees })
      return
    }
    await query(`UPDATE commande_client SET est_soldee = 0 WHERE IDcommande_client = ${id}`)
    res.json({ ok: true, est_soldee: 0 })
  } catch (err) {
    console.error('Error toggling commande-client etat:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.delete('/:id', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    // Release every reserved roll, then delete the lines, then the header.
    const lineRows = await query<{ IDligne_commande_client: number }>(
      `SELECT IDligne_commande_client FROM ligne_commande_client WHERE IDcommande_client = ${id}`,
    )
    const lineIds = lineRows.map((r) => Number(r.IDligne_commande_client)).filter((x) => x > 0)
    if (lineIds.length > 0) {
      const inList = lineIds.join(',')
      await query(`UPDATE stock_ecru SET IDligne_commande_client = 0 WHERE IDligne_commande_client IN (${inList})`)
      await query(`UPDATE stock_fini SET IDligne_commande_client = 0 WHERE IDligne_commande_client IN (${inList})`)
    }
    // Release donation pieces too. Attaching a fini roll stamped état 4
    // (the stock exit, #1154) — the detach rolls it back to 3, else the roll
    // would be an « Expédié » ghost with no avis (lib/donation-pieces.ts).
    for (const sql of detachDonationSql('ecru', id)) await query(sql)
    for (const sql of detachDonationSql('fini', id)) await query(sql)
    await query(`DELETE FROM ligne_commande_client WHERE IDcommande_client = ${id}`)
    await query(`DELETE FROM commande_client WHERE IDcommande_client = ${id}`)
    res.json({ ok: true })
  } catch (err) {
    console.error('Error deleting commande-client:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  DONATION PIECES — stock attached directly to a donation commande.
//  Legacy model (WinDev "Donation" tab): a donation commande has NO
//  ligne_commande_client rows. Instead individual stock pieces point at the
//  commande via stock_ecru.IDcommande_donation / stock_fini.IDcommande_donation.
//  The picker offers the full in-stock population: not shipped, not reserved
//  to a client line, not affected to a dyer (écru), not attached to another
//  donation. stock_divers has no IDcommande_donation column — only tombé de
//  métier (écru) and fini participate, matching the legacy dialog.
// ════════════════════════════════════════════════════════

interface DonationPiece {
  id: number
  ref_label: string | null
  coloris_reference: string | null
  numero: string | null
  poids: number
  metrage: number
  lot: string | null
  date_saisie: string | null
  second_choix: number
  observations: string | null
  /** Écru only — defect summary from defaut_qualite ("Maille 100 cm; Trou"). */
  defauts: string | null
  /** Candidates only — piece already attached to THIS commande. */
  attached: 0 | 1
}

// Eligibility fragments shared by the candidates list and the attach
// validation. HFSQL stores "no FK" as 0 (not NULL) — always guard both.
// `donationScope` widens IDcommande_donation to "free OR mine".
function ecruDonationWhere(commandeId: number): string {
  return `se.IDsociete = 1
    AND (se.IDligne_expedition_ETM IS NULL OR se.IDligne_expedition_ETM = 0)
    AND (se.IDligne_commande_client IS NULL OR se.IDligne_commande_client = 0)
    AND (se.IDref_commande_affectation IS NULL OR se.IDref_commande_affectation = 0)
    AND (se.IDcommande_donation IS NULL OR se.IDcommande_donation = 0 OR se.IDcommande_donation = ${commandeId})
    AND NOT EXISTS (SELECT 1 FROM stock_fini sfx WHERE sfx.IDstock_ecru = se.IDstock_ecru)`
}
function finiDonationWhere(commandeId: number): string {
  return `(sf.IDligne_expedition IS NULL OR sf.IDligne_expedition = 0)
    AND (sf.IDetat_stock_fini IS NULL OR sf.IDetat_stock_fini <> 4)
    AND (sf.IDligne_commande_client IS NULL OR sf.IDligne_commande_client = 0)
    AND (sf.IDcommande_donation IS NULL OR sf.IDcommande_donation = 0 OR sf.IDcommande_donation = ${commandeId})`
}

const ECRU_DONATION_SELECT = `SELECT se.IDstock_ecru, se.IDref_ecru, se.IDcolori_ecru, se.IDcommande_donation,
    se.numero, se.lot, se.poids, se.metrage, se.second_choix, se.observations, se.date_saisie,
    re.reference AS ref_label, ce.reference AS coloris_reference
  FROM stock_ecru se
  LEFT JOIN ref_ecru re ON se.IDref_ecru = re.IDref_ecru
  LEFT JOIN colori_ecru ce ON se.IDcolori_ecru = ce.IDcolori_ecru`

// Coloris is polymorphic by ref_fini.avec_teinture (0 = wash → colori_ecru,
// 1/2 = dyed → ref_fini_colori); select both labels and let repairAllJoins
// collapse them to coloris_reference (same pattern as stock-fini.ts).
const FINI_DONATION_SELECT = `SELECT sf.IDstock_fini, sf.IDref_fini, sf.IDColoris, sf.IDetat_stock_fini, sf.IDcommande_donation,
    sf.numero, sf.lot, sf.poids, sf.metrage, sf.second_choix, sf.observations, sf.date_saisie,
    rf.reference AS ref_fini, rf.avec_teinture, rfc.reference AS coloris_dyed, ce.reference AS coloris_wash
  FROM stock_fini sf
  LEFT JOIN ref_fini rf ON sf.IDref_fini = rf.IDref_fini
  LEFT JOIN ref_fini_colori rfc ON sf.IDColoris = rfc.IDref_fini_colori
  LEFT JOIN colori_ecru ce ON sf.IDColoris = ce.IDcolori_ecru`

async function hydrateDonationEcru(rows: any[], commandeId: number): Promise<DonationPiece[]> {
  let fixed = await repairAliased(rows, 'stock_ecru', 'IDstock_ecru', {
    numero: 'numero', lot: 'lot', observations: 'observations',
  })
  fixed = await repairAliased(fixed, 'ref_ecru', 'IDref_ecru', { ref_label: 'reference' })
  fixed = await repairAliased(fixed, 'colori_ecru', 'IDcolori_ecru', { coloris_reference: 'reference' })
  const defectsByEcru = await fetchDefectsByEcru(fixed.map((r: any) => Number(r.IDstock_ecru) || 0))
  return fixed.map((r: any) => ({
    id: Number(r.IDstock_ecru),
    ref_label: (r.ref_label ?? '').toString().trim() || null,
    coloris_reference: (r.coloris_reference ?? '').toString().trim() || null,
    numero: (r.numero ?? '').toString().trim() || null,
    poids: Number(r.poids) || 0,
    metrage: Number(r.metrage) || 0,
    lot: (r.lot ?? '').toString().trim() || null,
    date_saisie: r.date_saisie ?? null,
    second_choix: Number(r.second_choix) || 0,
    observations: (r.observations ?? '').toString().trim() || null,
    defauts: defautSummary(defectsByEcru.get(Number(r.IDstock_ecru) || 0) ?? []) || null,
    attached: Number(r.IDcommande_donation) === commandeId ? 1 : 0,
  }))
}

async function hydrateDonationFini(rows: any[], commandeId: number): Promise<DonationPiece[]> {
  let fixed = await repairAliased(rows, 'stock_fini', 'IDstock_fini', {
    numero: 'numero', lot: 'lot', observations: 'observations',
  })
  // Repairs ref_fini/coloris labels and collapses coloris_dyed/coloris_wash →
  // coloris_reference per avec_teinture. Missing aliases (etat, magasin) are
  // simply skipped by repairAliased.
  fixed = await repairAllJoins(fixed)
  return fixed.map((r: any) => ({
    id: Number(r.IDstock_fini),
    ref_label: (r.ref_fini ?? '').toString().trim() || null,
    coloris_reference: (r.coloris_reference ?? '').toString().trim() || null,
    numero: (r.numero ?? '').toString().trim() || null,
    poids: Number(r.poids) || 0,
    metrage: Number(r.metrage) || 0,
    lot: (r.lot ?? '').toString().trim() || null,
    date_saisie: r.date_saisie ?? null,
    second_choix: Number(r.second_choix) || 0,
    observations: (r.observations ?? '').toString().trim() || null,
    defauts: null,
    attached: Number(r.IDcommande_donation) === commandeId ? 1 : 0,
  }))
}

/** Attached pieces of both kinds — shared by the GET and the PUT response. */
async function buildDonationPieces(commandeId: number): Promise<{ ecru: DonationPiece[]; fini: DonationPiece[] }> {
  const [ecruRaw, finiRaw] = await Promise.all([
    query<any>(`${ECRU_DONATION_SELECT} WHERE se.IDcommande_donation = ${commandeId} ORDER BY re.reference, se.numero`),
    query<any>(`${FINI_DONATION_SELECT} WHERE sf.IDcommande_donation = ${commandeId} ORDER BY rf.reference, sf.numero`),
  ])
  const [ecru, fini] = await Promise.all([
    hydrateDonationEcru(ecruRaw, commandeId),
    hydrateDonationFini(finiRaw, commandeId),
  ])
  return { ecru, fini }
}

// GET /:id/donation-pieces — pieces currently attached to this commande.
commandesClientRouter.get('/:id/donation-pieces', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    res.json(await buildDonationPieces(id))
  } catch (err) {
    console.error('Error fetching donation pieces:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// GET /:id/donation-candidates?kind=ecru|fini — the full eligible stock for
// the picker dialog. Pieces already attached to THIS commande are included
// with attached=1 (they render pre-checked).
commandesClientRouter.get('/:id/donation-candidates', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const kind = req.query.kind === 'fini' ? 'fini' : 'ecru'
    // Pieces already attached to THIS commande are always listed (pre-checked),
    // even when no longer "available" stock — e.g. état Expédié after the
    // donation shipped — so the user can still see and detach them.
    if (kind === 'ecru') {
      const rows = await query<any>(
        `${ECRU_DONATION_SELECT} WHERE (se.IDcommande_donation = ${id} OR (${ecruDonationWhere(id)})) ORDER BY re.reference, se.numero`,
      )
      res.json(await hydrateDonationEcru(rows, id))
    } else {
      const rows = await query<any>(
        `${FINI_DONATION_SELECT} WHERE (sf.IDcommande_donation = ${id} OR (${finiDonationWhere(id)})) ORDER BY rf.reference, sf.numero`,
      )
      res.json(await hydrateDonationFini(rows, id))
    }
  } catch (err) {
    console.error('Error fetching donation candidates:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// PUT /:id/donation-pieces { kind: 'ecru'|'fini', ids: number[] } —
// replace-set semantics per kind: `ids` becomes the attached set (the picker's
// Valider sends the full checked list). Adds are re-validated against the
// eligibility filters; pieces claimed elsewhere since the dialog opened are
// skipped, never stolen. Returns the refreshed attached payload (§31.6).
commandesClientRouter.put('/:id/donation-pieces', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const kind = req.body?.kind === 'fini' ? 'fini' : req.body?.kind === 'ecru' ? 'ecru' : null
    if (!kind) { res.status(400).json({ error: 'kind must be ecru or fini' }); return }
    const ids: number[] = (Array.isArray(req.body?.ids) ? req.body.ids : [])
      .map((x: unknown) => parseInt(String(x), 10))
      .filter((x: number) => Number.isInteger(x) && x > 0)
    if (ids.length > 5000) { res.status(400).json({ error: 'too many ids' }); return }

    const head = await query<{ donation: number | null; est_soldee: number | null }>(
      `SELECT donation, est_soldee FROM commande_client WHERE IDcommande_client = ${id}`,
    )
    if (head.length === 0) { res.status(404).json({ error: 'Commande not found' }); return }
    if (refuseIfSoldee(res, Number(head[0].est_soldee) || 0)) return
    if (Number(head[0].donation) !== 1) {
      res.status(409).json({ error: 'not_donation', message: 'Cette commande n’est pas une donation.' })
      return
    }

    const table = kind === 'ecru' ? 'stock_ecru' : 'stock_fini'
    const pk = kind === 'ecru' ? 'IDstock_ecru' : 'IDstock_fini'
    const currentRows = await query<any>(
      `SELECT ${pk} AS pid FROM ${table} WHERE IDcommande_donation = ${id}`,
    )
    const { toAdd, toRemove } = planDonationSet(currentRows.map((r: any) => Number(r.pid)), ids)

    let added = 0
    if (toAdd.length > 0) {
      // Re-validate adds so a piece shipped / reserved / claimed by another
      // donation since the dialog opened is silently skipped.
      const alias = kind === 'ecru' ? 'se' : 'sf'
      const eligWhere = kind === 'ecru' ? ecruDonationWhere(id) : finiDonationWhere(id)
      const eligRows = await query<any>(
        `SELECT ${alias}.${pk} AS pid FROM ${table} ${alias}
         WHERE ${alias}.${pk} IN (${toAdd.join(',')}) AND ${eligWhere}`,
      )
      const eligible = eligRows.map((r: any) => Number(r.pid)).filter((x: number) => x > 0)
      if (eligible.length > 0) {
        // Attaching IS the stock exit: a fini roll also takes état 4
        // « Expédié », as the legacy FEN_Ligne_Donation did (#1154). Écru has
        // no état — the TM stock filters on IDcommande_donation itself.
        for (const sql of attachDonationSql(kind, id, eligible)) await query(sql)
        added = eligible.length
      }
    }
    if (toRemove.length > 0) {
      // Fini: état 4 → 3 first (only on rolls still in 4), then clear the FK.
      for (const sql of detachDonationSql(kind, id, toRemove)) await query(sql)
    }

    res.json({ ok: true, added, removed: toRemove.length, skipped: toAdd.length - added, ...(await buildDonationPieces(id)) })
  } catch (err) {
    console.error('Error updating donation pieces:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  LINE CRUD
// ════════════════════════════════════════════════════════

/** A reference whose client contract has lapsed is not sellable — refuse the
 *  write, don't let it through on the standard grid. The UI blocks first; this
 *  is the authority (and covers a stale form or a direct API call).
 *  Returns true when it has answered 409. */
async function refuseIfContratExpire(
  res: Response,
  commandeId: number,
  line: { type: number; IDreference: number; IDcolori: number },
): Promise<boolean> {
  if (line.type !== 1 && line.type !== 2) return false
  const rows = await query<{ IDclient: number | null }>(
    `SELECT IDclient FROM commande_client WHERE IDcommande_client = ${commandeId}`,
  )
  const IDclient = Number(rows[0]?.IDclient) || 0
  if (!(IDclient > 0)) return false
  const mode = await resolveLigneTarifMode({
    IDclient, type: line.type, IDreference: line.IDreference, IDcolori: line.IDcolori,
  })
  if (!mode?.contrat_expire) return false
  res.status(409).json({ error: 'contrat_expire', message: expiredContractMessage(mode) })
  return true
}

commandesClientRouter.post('/:id/lignes', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(id))) return
    // Donation orders carry stock pieces, not lignes — refuse so the two
    // models can never mix on one commande.
    const donRows = await query<{ donation: number | null }>(
      `SELECT donation FROM commande_client WHERE IDcommande_client = ${id}`,
    )
    if (Number(donRows[0]?.donation) === 1) {
      res.status(409).json({
        error: 'commande_donation',
        message: 'Commande en donation — les pièces s’attachent via l’onglet Donation, pas par des lignes.',
      })
      return
    }
    const parsed = ligneBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const d = parsed.data
    // An écru in Ml only when its reference is sold by the metre (LIVA #1355).
    {
      const refus = await refusEcruEnMl(d.type, d.unite, d.IDreference)
      if (refus) { res.status(400).json({ error: 'ecru_en_kg', message: refus }); return }
    }
    const typeKind = Number(d.type) || 0
    // A divers line is in its reference's unit, never a picked one (LIVA #1371, lib/unite-divers.ts).
    const unite = typeKind === TYPE_DIVERS
      ? uniteLigneDivers({ uniteRef: await loadUniteRefDivers(d.IDreference), demandee: d.unite })
      : d.unite
    const mode = d.mode_livraison ?? 'des_que_prete'
    if (await refuseIfContratExpire(res, id, {
      type: typeKind, IDreference: d.IDreference ?? 0, IDcolori: d.IDcolori ?? 0,
    })) return
    // A line waiting for its étude coloris carries no coloris yet (one line = one étude).
    const etudeId = typeKind === 2 ? (d.IDetude_col ?? 0) : 0
    if (etudeId > 0) {
      const refus = await refusLienEtude(etudeId, { idCommande: id, typeKind, refId: d.IDreference ?? 0, idLigne: null })
      if (refus) { res.status(409).json({ error: 'etude_invalide', message: refus }); return }
    }
    // TYPE written uppercase (reserved word); IDcolori lowercase; commentaire
    // accent-safe via sqlText. The first délai is frozen in delai_annonce (accented
    // under HFSQL: named only where it can be).
    const enPreparation = await estEnPreparation(id)
    let delai = d.date_livraison ? dateStr(d.date_livraison) : ''
    // A line born waiting for its étude coloris has no date: it takes one once the coloris is accepted.
    if (etudeId > 0) {
      const r = dateEnEtude({ enPreparation, actuelle: '', demandee: delai })
      if ('refus' in r) { res.status(409).json({ error: 'date_en_etude', message: r.refus }); return }
      delai = r.date
    }
    if (await refuseDatePassee(res, id, delai)) return
    // In préparation nothing is an engagement yet: the validation freezes the dates (§5 ter).
    const annonce = canNameAccented() && delai && !enPreparation
    await query(
      `INSERT INTO ligne_commande_client
         (IDcommande_client, IDligne_commande_ETM, TYPE, IDreference, IDcolori,
          IDVariation1, IDVariation2,
          quantite, unite, prix, poids, date_livraison, commentaire,
          mode_livraison, IDetude_col${annonce ? ', delai_annonce' : ''})
       VALUES
         (${id}, 0, ${typeKind}, ${n(d.IDreference ?? 0)}, ${etudeId > 0 ? 0 : n(d.IDcolori ?? 0)},
          ${n(typeKind === 3 ? (d.IDVariation1 ?? 0) : 0)}, ${n(typeKind === 3 ? (d.IDVariation2 ?? 0) : 0)},
          ${Number(d.quantite) || 0}, ${n(unite ?? 0)}, ${Number(d.prix) || 0},
          ${Number(d.poids) || 0}, '${delai}',
          ${sqlText(d.commentaire ?? '')},
          ${codeDepartLigne(mode)}, ${etudeId}${annonce ? `, '${delai}'` : ''})`,
    )
    const newRows = await query<{ IDligne_commande_client: number }>(
      `SELECT IDligne_commande_client FROM ligne_commande_client
       WHERE IDcommande_client = ${id} ORDER BY IDligne_commande_client DESC`,
    )
    res.status(201).json({ IDligne_commande_client: Number(newRows[0]?.IDligne_commande_client) || 0 })
  } catch (err) {
    console.error('Error creating ligne-commande-client:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.put('/lignes/:lineId', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const lineId = parseInt(req.params.lineId, 10)
    if (isNaN(lineId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const commandeId = await loadCommandeIdForLine(lineId)
    if (commandeId == null) { res.status(404).json({ error: 'Line not found' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    const parsed = ligneBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const d = parsed.data
    // An écru in Ml only when its reference is sold by the metre (LIVA #1355).
    {
      const refId = d.IDreference ?? Number((await query<{ IDreference: number }>(
        `SELECT IDreference FROM ligne_commande_client WHERE IDligne_commande_client = ${lineId}`,
      ))[0]?.IDreference ?? 0)
      const refus = await refusEcruEnMl(d.type, d.unite, refId)
      if (refus) { res.status(400).json({ error: 'ecru_en_kg', message: refus }); return }
    }
    let curDelai = { delai: '', initial: '', mode: modeLivraisonDe(0) }
    let curEtude = 0
    let nextType = 0
    let nextRef = 0
    let nextColori = 0
    // The unit to write, undefined = untouched. A divers line takes its reference's (LIVA #1371).
    let uniteEcrite: number | undefined = d.unite

    // Contract guard on update. The body is partial, so the check runs on the
    // line as it WOULD be, and only when the payload actually changes something
    // commercial (référence, coloris, quantité, prix). A line taken while the
    // contract was still valid stays editable for its date or its comment —
    // blocking those would punish the user for a lapse they can't fix here.
    {
      const cur = await query<Record<string, unknown>>(
        `SELECT TYPE, IDreference, IDcolori, quantite, unite, prix, date_livraison, mode_livraison, IDetude_col${canNameAccented() ? ', delai_annonce AS delai_initial' : ''}
         FROM ligne_commande_client WHERE IDligne_commande_client = ${lineId}`,
      )
      const row = cur[0] ?? {}
      curEtude = Number(row.IDetude_col) || 0
      curDelai = { delai: dateStr(row.date_livraison), initial: dateStr(row.delai_initial), mode: modeLivraisonDe(row.mode_livraison) }
      // TYPE is a reserved word — ODBC hands the key back uppercased.
      const curType = Number(row.TYPE ?? (row as { type?: unknown }).type) || 0
      const next = {
        type: d.type ?? curType,
        IDreference: d.IDreference ?? (Number(row.IDreference) || 0),
        IDcolori: d.IDcolori ?? (Number(row.IDcolori) || 0),
      }
      const commercialChange =
        next.type !== curType ||
        next.IDreference !== (Number(row.IDreference) || 0) ||
        next.IDcolori !== (Number(row.IDcolori) || 0) ||
        (d.quantite !== undefined && Number(d.quantite) !== (Number(row.quantite) || 0)) ||
        // `prix` is a 4-byte REAL: compare at the centime, never raw floats.
        (d.prix !== undefined && Math.round(Number(d.prix) * 100) !== Math.round((Number(row.prix) || 0) * 100))
      if (commercialChange && await refuseIfContratExpire(res, commandeId, next)) return
      nextType = next.type
      nextRef = next.IDreference
      nextColori = next.IDcolori
      if (next.type === TYPE_DIVERS) {
        // A line that keeps its article keeps a unit saved earlier until someone changes it;
        // a new article brings its own unit (lib/unite-divers.ts).
        const curUnite = Number(row.unite) || 0
        const memeArticle = curType === TYPE_DIVERS && next.IDreference === (Number(row.IDreference) || 0)
        const voulue = uniteLigneDivers({
          uniteRef: await loadUniteRefDivers(next.IDreference), demandee: d.unite,
          uniteLigne: memeArticle ? curUnite : undefined,
        })
        uniteEcrite = voulue === curUnite && d.unite === undefined ? undefined : voulue
      }

      // Pieces reserved to the line were picked for its article + coloris; a
      // new one would leave them promised to a product nobody ordered
      // (LIVA #1261). Dyed écru is history (its fini roll carries the link).
      const productChange =
        next.type !== curType ||
        next.IDreference !== (Number(row.IDreference) || 0) ||
        next.IDcolori !== (Number(row.IDcolori) || 0)
      if (productChange) {
        const [finiN, ecruRows] = await Promise.all([
          query<{ n: number }>(`SELECT COUNT(*) AS n FROM stock_fini WHERE IDligne_commande_client = ${lineId}`),
          query<{ IDstock_ecru: number }>(`SELECT IDstock_ecru FROM stock_ecru WHERE IDligne_commande_client = ${lineId}`),
        ])
        const ecruIds = ecruRows.map((r) => Number(r.IDstock_ecru))
        const consumed = await consumedEcruIds(ecruIds)
        const reserved = (Number(finiN[0]?.n) || 0) + ecruIds.filter((id) => !consumed.has(id)).length
        if (reserved > 0) {
          res.status(409).json({
            error: 'pieces_reservees',
            message: `${reserved} pièce${reserved > 1 ? 's sont réservées' : ' est réservée'} à cette ligne : `
              + 'retirez les réservations avant de changer la référence ou le coloris.',
          })
          return
        }
      }
    }

    // The étude link (one line = one étude): checked when it changes or when the line's article does.
    const etudeId = nextType === 2 ? (d.IDetude_col ?? curEtude) : 0
    if (etudeId > 0 && (etudeId !== curEtude || d.IDreference !== undefined || d.type !== undefined)) {
      const refus = await refusLienEtude(etudeId, { idCommande: commandeId, typeKind: nextType, refId: nextRef, idLigne: lineId })
      if (refus) { res.status(409).json({ error: 'etude_invalide', message: refus }); return }
    }

    const sets: string[] = []
    if (etudeId !== curEtude) sets.push(`IDetude_col = ${etudeId}`)
    if (d.type !== undefined) sets.push(`TYPE = ${Number(d.type) || 0}`)
    if (d.IDreference !== undefined) sets.push(`IDreference = ${n(d.IDreference)}`)
    if (d.IDcolori !== undefined) sets.push(`IDcolori = ${n(d.IDcolori)}`)
    // Variations only mean anything on divers lines — switching a line to
    // écru/fini clears them so a stale axis can't survive the type change.
    if (d.IDVariation1 !== undefined) sets.push(`IDVariation1 = ${n(d.type !== undefined && d.type !== 3 ? 0 : d.IDVariation1)}`)
    if (d.IDVariation2 !== undefined) sets.push(`IDVariation2 = ${n(d.type !== undefined && d.type !== 3 ? 0 : d.IDVariation2)}`)
    if (d.quantite !== undefined) sets.push(`quantite = ${Number(d.quantite) || 0}`)
    if (uniteEcrite !== undefined) sets.push(`unite = ${n(uniteEcrite)}`)
    if (d.prix !== undefined) sets.push(`prix = ${Number(d.prix) || 0}`)
    if (d.poids !== undefined) sets.push(`poids = ${Number(d.poids) || 0}`)
    // Moving a D already given is a report: why and who it is due to are required (QS, §8) — once the
    // order is validated; while it is prepared the dates move freely (doctrine des délais §5 ter).
    const enPreparation = await estEnPreparation(commandeId)
    let nextDelai = d.date_livraison !== undefined ? dateStr(d.date_livraison) : curDelai.delai
    // Waiting for its étude coloris once saved: no date is written on it (lib/etude-ligne-client.ts).
    const enEtude = attendEtude(etudeId, nextColori)
    if (enEtude) {
      const r = dateEnEtude({ enPreparation, actuelle: curDelai.delai, demandee: nextDelai })
      if ('refus' in r) { res.status(409).json({ error: 'date_en_etude', message: r.refus }); return }
      nextDelai = r.date
    }
    const report = !enPreparation && estUnReport(curDelai.delai, nextDelai)
    if (report && !d.report) {
      res.status(400).json({ error: 'report_requis', message: 'La date était un engagement : indiquez pourquoi elle change et à qui le report est dû.' })
      return
    }
    if (enPreparation && nextDelai !== curDelai.delai && await refuseDatePassee(res, commandeId, nextDelai)) return
    if (d.date_livraison !== undefined || nextDelai !== curDelai.delai) {
      const next = nextDelai
      sets.push(`date_livraison = '${next}'`)
      // Freeze the first délai ever given: the one already on the line when this change
      // replaces it (a line from before 2026-10-11 has no delai_annonce), else this one.
      if (canNameAccented() && !enPreparation && !curDelai.initial && next !== curDelai.delai) {
        const premier = curDelai.delai || next
        if (premier) sets.push(`delai_annonce = '${premier}'`)
      }
    }
    if (d.mode_livraison !== undefined) sets.push(`mode_livraison = ${codeDepartLigne(d.mode_livraison)}`)
    if (d.commentaire !== undefined) sets.push(`commentaire = ${sqlText(d.commentaire)}`)
    if (sets.length === 0) { res.status(400).json({ error: 'No fields to update' }); return }

    await query(`UPDATE ligne_commande_client SET ${sets.join(', ')} WHERE IDligne_commande_client = ${lineId}`)
    if (report && d.report) {
      await enregistrerReport({
        ligneId: lineId, ancienne: curDelai.delai, nouvelle: nextDelai, motif: d.report.motif, imputable: d.report.imputable,
        parId: req.userId ?? 0, par: req.userId ? await nomUtilisateur(req.userId) : null,
      })
    }
    res.json({ ok: true })
  } catch (err) {
    console.error('Error updating ligne-commande-client:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// One date D written on several lines at once (Info › Expédition: the date convenue, or « même date
// pour toutes les lignes »). Lines that had another D need one why / whom for all (400 report_requis).
const datesLignesBody = z.object({
  date: z.string().regex(/^\d{8}$/),
  ligneIds: z.array(z.number().int().positive()).min(1),
  report: z.object({ motif: z.string().trim().min(1), imputable: z.enum(IMPUTABLES) }).optional(),
  /** « Expédier toutes les lignes ensemble »: the common date is written with the option itself */
  groupee: z.boolean().optional(),
})

commandesClientRouter.put('/:id/lignes-date', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(id))) return
    const parsed = datesLignesBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    // Before the lines' earliest dates is allowed (#1341: an urgency arranged with the partners), never in the past.
    if (await estEnPreparation(id) && parsed.data.date < aujourdhuiYmd()) {
      res.status(409).json({ error: 'date_passee', message: 'La date ne peut pas être avant aujourd\u2019hui.' })
      return
    }
    const r = await appliquerDateLignes({
      commandeId: id, ligneIds: parsed.data.ligneIds, date: parsed.data.date, report: parsed.data.report ?? null,
      engager: !(await estEnPreparation(id)),
      parId: req.userId ?? 0, par: req.userId ? await nomUtilisateur(req.userId) : null,
    })
    if (!r.ok) {
      res.status(400).json({ error: 'report_requis', message: `${r.reportRequis} ligne${r.reportRequis > 1 ? 's avaient' : ' avait'} déjà une date : c'était un engagement, indiquez pourquoi elle change et à qui le report est dû.` })
      return
    }
    if (parsed.data.groupee !== undefined) await fixerExpedition(id, { groupee: parsed.data.groupee })
    res.json({ ok: true, lignes: r.lignes })
  } catch (err) {
    console.error('Error applying a date to the lines:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// The reports of a line's date D (doctrine des délais §8): every move of the engagement since it was given.
commandesClientRouter.get('/lignes/:lineId/reports', async (req: Request, res: Response) => {
  try {
    const lineId = parseInt(req.params.lineId, 10)
    if (isNaN(lineId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const commandeId = await loadCommandeIdForLine(lineId)
    if (commandeId == null) { res.status(404).json({ error: 'Line not found' }); return }
    res.json({ reports: await reportsLigne(lineId) })
  } catch (err) {
    console.error('Error fetching line reports:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.delete('/lignes/:lineId', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const lineId = parseInt(req.params.lineId, 10)
    if (isNaN(lineId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const commandeId = await loadCommandeIdForLine(lineId)
    if (commandeId == null) { res.status(404).json({ error: 'Line not found' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    // Release this line's reserved rolls first.
    await query(`UPDATE stock_ecru SET IDligne_commande_client = 0 WHERE IDligne_commande_client = ${lineId}`)
    await query(`UPDATE stock_fini SET IDligne_commande_client = 0 WHERE IDligne_commande_client = ${lineId}`)
    await query(`DELETE FROM ligne_commande_client WHERE IDligne_commande_client = ${lineId}`)
    res.json({ ok: true })
  } catch (err) {
    console.error('Error deleting ligne-commande-client:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// GET /api/commandes-client/:id/cotes-a-revoir?refs=1744,1744&coloris=5242,5100
// — after a molleton line was added, edited or deleted (the (ref, coloris)
// pairs it had before and after), the côte lines of the same coloris whose auto
// price now differs (LIVA #1217). The screen asks before anything is written.
commandesClientRouter.get('/:id/cotes-a-revoir', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ints = (v: unknown) => String(v ?? '').split(',').map((s) => parseInt(s, 10) || 0)
    const refs = ints(req.query.refs)
    const coloris = ints(req.query.coloris)
    const molletons = refs
      .map((IDref_fini, i) => ({ IDref_fini, IDcolori: coloris[i] ?? 0 }))
      .filter((m) => m.IDref_fini > 0 && m.IDcolori > 0)
      .slice(0, 10)
    res.json(await cotesARevoir(id, molletons))
  } catch (err) {
    console.error('Error listing côte lines to reprice:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// POST /api/commandes-client/:id/cotes-a-revoir { lignes: [id…] } — apply the
// recomputed prices (each re-priced server-side, invoiced lines skipped).
commandesClientRouter.post('/:id/cotes-a-revoir', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(id))) return
    const parsed = z.object({ lignes: z.array(z.number().int().positive()).min(1).max(100) }).safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed' }); return }
    res.json({ updated: await appliquerReprix(id, parsed.data.lignes) })
  } catch (err) {
    console.error('Error repricing côte lines:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  AFFECTATION  (reserve écru / fini rolls to a line)
// ════════════════════════════════════════════════════════

interface ClientLineContext {
  commandeId: number
  ligneId: number
  typeKind: number
  kind: 'ecru' | 'fini' | 'none'
  refId: number
  coloriId: number
  /** The line waits for its étude coloris (lib/reservation-teinture.ts). */
  enEtude?: boolean
  unite: number
  quantite: number
}

async function loadClientLineContext(commandeId: number, ligneId: number): Promise<ClientLineContext | null> {
  // IDcolori is lowercase on ligne_commande_client (not IDColoris); TYPE is reserved.
  const rows = await query<any>(
    `SELECT IDcommande_client, TYPE AS type_kind, IDreference, IDcolori, IDetude_col AS etude_id, unite, quantite
     FROM ligne_commande_client WHERE IDligne_commande_client = ${ligneId}`,
  )
  if (rows.length === 0) return null
  const l = rows[0]
  if (Number(l.IDcommande_client) !== commandeId) return null
  const typeKind = Number(l.type_kind) || 0
  return {
    commandeId,
    ligneId,
    typeKind,
    kind: lineStockKind(typeKind),
    refId: Number(l.IDreference) || 0,
    coloriId: Number(l.IDcolori) || 0,
    enEtude: (Number(l.etude_id) || 0) > 0,
    unite: Number(l.unite) || 0,
    quantite: Number(l.quantite) || 0,
  }
}

interface RollLite {
  id: number
  numero: string | null
  lot: string | null
  poids: number | null
  metrage: number | null
  coloris_reference: string | null
  magasin_nom: string | null
  second_choix: number | null
  observations: string | null
  /** Fini only — the ennoblisseur's defect report (stock_fini.observation_sst). */
  observation_sst: string | null
  /** Fini only — the knitter's notes on the source écru piece(s) (lib/notes-tricoteur.ts, #1424). */
  observations_tricoteur?: string | null
  defauts_tricoteur?: string | null
  /** Fini only — « Ml non facturés » + motif (lib/ml-non-factures.ts). */
  ml_non_factures?: number
  ml_non_factures_motif?: string | null
  /** Fini only — in déstockage, its discount in % (0 = not decided) and reason (lib/destockage.ts). */
  destockage?: number
  destockage_remise?: number
  destockage_motif?: string
  /** Fini only — its lot's sheet in Qualité › Suivi lots (0 = none). */
  idsuivilot?: number
  etat_label: string | null
  /** Roll already shipped (état Expédié / expedition line set) — the
   *  affectation is locked, unlink is refused. */
  expedie: boolean
  /** Fini: only « Validé » rolls ship (#1235). Écru carries no état → true. */
  expediable: boolean
}

const ETAT_FINI_LABELS: Record<number, string> = {
  1: 'En Contrôle', 2: 'En Reprise', 3: 'Validé', 4: 'Expédié', 5: 'Attente décision',
}

/** Resolve magasin (sous_traitant) names for a set of IDmagasin. */
async function resolveMagasinNames(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const u = Array.from(new Set(ids.filter((x) => x > 0)))
  if (u.length === 0) return out
  const rows = await query<{ IDsous_traitant: number; nom: unknown }>(
    `SELECT IDsous_traitant, CONVERT(nom USING 'UTF-8') AS nom FROM sous_traitant WHERE IDsous_traitant IN (${u.join(',')})`,
  )
  for (const r of rows) out.set(Number(r.IDsous_traitant), decode(r.nom) ?? '')
  return out
}

/** Resolve company names (IDsociete → societe.nom): 1=Ets Malterre, 2=Tricotage
 *  Malterre, 3=Malterre Confection. Used to label factory ("à l'usine") écru by
 *  its owning company. Names are ASCII so no CONVERT/fixEncoding needed. */
async function resolveSocieteNames(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const u = Array.from(new Set(ids.filter((x) => x > 0)))
  if (u.length === 0) return out
  const rows = await query<{ IDsociete: number; nom: string | null }>(
    `SELECT IDsociete, nom FROM societe WHERE IDsociete IN (${u.join(',')})`,
  )
  for (const r of rows) out.set(Number(r.IDsociete), (r.nom ?? '').toString())
  return out
}

/** Resolve coloris labels for écru rolls (IDcolori_ecru → colori_ecru). */
async function resolveEcruColoris(coloriIds: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const u = Array.from(new Set(coloriIds.filter((x) => x > 0)))
  if (u.length === 0) return out
  const rows = await query<{ IDcolori_ecru: number; reference: string | null }>(
    `SELECT IDcolori_ecru, reference FROM colori_ecru WHERE IDcolori_ecru IN (${u.join(',')})`,
  )
  for (const r of await fixEncoding(rows, 'colori_ecru', 'IDcolori_ecru', ['reference']))
    out.set(Number(r.IDcolori_ecru), (r.reference ?? '').toString())
  return out
}

/** Resolve coloris labels for fini rolls — branch by the line ref's avec_teinture. */
async function resolveFiniColoris(coloriIds: number[], avecTeinture: number): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const u = Array.from(new Set(coloriIds.filter((x) => x > 0)))
  if (u.length === 0) return out
  if (avecTeinture === 0) {
    const rows = await query<{ IDcolori_ecru: number; reference: string | null }>(
      `SELECT IDcolori_ecru, reference FROM colori_ecru WHERE IDcolori_ecru IN (${u.join(',')})`,
    )
    for (const r of await fixEncoding(rows, 'colori_ecru', 'IDcolori_ecru', ['reference']))
      out.set(Number(r.IDcolori_ecru), (r.reference ?? '').toString())
  } else {
    const rows = await query<{ IDref_fini_colori: number; reference: string | null }>(
      `SELECT IDref_fini_colori, reference FROM ref_fini_colori WHERE IDref_fini_colori IN (${u.join(',')})`,
    )
    for (const r of await fixEncoding(rows, 'ref_fini_colori', 'IDref_fini_colori', ['reference']))
      out.set(Number(r.IDref_fini_colori), (r.reference ?? '').toString())
  }
  return out
}

async function fetchAffectationPayload(ctx: ClientLineContext) {
  const dim = lineDim(ctx.unite) as 'metrage' | 'poids'
  const base = {
    kind: ctx.kind,
    unite: ctx.unite,
    unite_label: uniteLabel(ctx.unite),
    dim,
    target_qty: ctx.quantite,
    // Combined "affecté" gauge — rolls (both stock tables) + tricotage
    // planning allocations, in the line's dim. Drives the line bar, the
    // drawer bar and the create-order modal footers.
    affecte_total: 0,
    linked: [] as RollLite[],
    available: [] as RollLite[],
    /** Rolls in déstockage are reserved to the line: the price they give it. */
    prix_destockage: null as PrixDestockage | null,
  }
  if (ctx.kind === 'none' || ctx.refId <= 0) return base
  const agg = (await lineReservationAggregates([
    { id: ctx.ligneId, typeKind: ctx.typeKind, refId: ctx.refId },
  ])).get(ctx.ligneId)
  if (agg) base.affecte_total = dim === 'metrage' ? agg.total_metrage : agg.total_poids

  if (ctx.kind === 'ecru') {
    // Linked = rolls reserved to this line. Available = ETM rolls of this ref,
    // not reserved/shipped/at-a-dyer, and not already consumed into a fini roll.
    const [linkedRaw, availRaw] = await Promise.all([
      query<any>(
        `SELECT IDstock_ecru, numero, lot, poids, metrage, IDcolori_ecru, IDmagasin, second_choix, observations, IDligne_expedition_ETM
         FROM stock_ecru WHERE IDligne_commande_client = ${ctx.ligneId}
         ORDER BY date_saisie DESC, IDstock_ecru DESC`,
      ),
      query<any>(
        `SELECT IDstock_ecru, numero, lot, poids, metrage, IDcolori_ecru, IDmagasin, second_choix, observations, IDligne_expedition_ETM
         FROM stock_ecru
         WHERE IDref_ecru = ${ctx.refId} AND IDsociete = 1
           AND (${ctx.coloriId} = 0 OR IDcolori_ecru = ${ctx.coloriId})
           AND (IDligne_commande_client IS NULL OR IDligne_commande_client = 0)
           AND (IDcommande_donation IS NULL OR IDcommande_donation = 0)
           AND (IDligne_expedition_ETM IS NULL OR IDligne_expedition_ETM = 0)
           AND (IDref_commande_affectation IS NULL OR IDref_commande_affectation = 0)
         ORDER BY date_saisie DESC, IDstock_ecru DESC`,
      ),
    ])
    // Drop available écru rolls already consumed into a stock_fini (dyed).
    const availIds = availRaw.map((r: any) => Number(r.IDstock_ecru)).filter((x: number) => x > 0)
    const consumed = await consumedEcruIds(availIds)
    const avail = availRaw.filter((r: any) => !consumed.has(Number(r.IDstock_ecru)))
    const linkedFixed = await fixEncoding(linkedRaw, 'stock_ecru', 'IDstock_ecru', ['numero', 'lot', 'observations'])
    const availFixed = await fixEncoding(avail, 'stock_ecru', 'IDstock_ecru', ['numero', 'lot', 'observations'])
    const magNames = await resolveMagasinNames([...linkedFixed, ...availFixed].map((r: any) => Number(r.IDmagasin)))
    const colNames = await resolveEcruColoris([...linkedFixed, ...availFixed].map((r: any) => Number(r.IDcolori_ecru)))
    const toRoll = (r: any): RollLite => ({
      id: Number(r.IDstock_ecru),
      numero: r.numero ?? null,
      lot: r.lot ?? null,
      poids: Number(r.poids) || 0,
      metrage: Number(r.metrage) || 0,
      coloris_reference: colNames.get(Number(r.IDcolori_ecru)) ?? null,
      magasin_nom: Number(r.IDmagasin) > 0 ? (magNames.get(Number(r.IDmagasin)) ?? null) : 'Malterre',
      second_choix: Number(r.second_choix) || 0,
      observations: r.observations ?? null,
      observation_sst: null,
      etat_label: null,
      expedie: (Number(r.IDligne_expedition_ETM) || 0) > 0,
      expediable: true,
    })
    base.linked = linkedFixed.map(toRoll)
    base.available = availFixed.map(toRoll)
    return base
  }

  // fini
  const refRows = await query<{ avec_teinture: number | null }>(
    `SELECT avec_teinture FROM ref_fini WHERE IDref_fini = ${ctx.refId}`,
  )
  const avecTeinture = Number(refRows[0]?.avec_teinture) || 0
  const [linkedRaw, availRaw] = await Promise.all([
    query<any>(
      `SELECT IDstock_fini, numero, lot, poids, metrage, IDColoris, IDmagasin, second_choix, observations, observation_sst, IDetat_stock_fini, IDligne_expedition, ml_non_factures, ml_non_factures_motif, destockage, destockage_remise, destockage_motif
       FROM stock_fini WHERE IDligne_commande_client = ${ctx.ligneId}
       ORDER BY date_saisie DESC, IDstock_fini DESC`,
    ),
    query<any>(
      `SELECT IDstock_fini, numero, lot, poids, metrage, IDColoris, IDmagasin, second_choix, observations, observation_sst, IDetat_stock_fini, IDligne_expedition, ml_non_factures, ml_non_factures_motif, destockage, destockage_remise, destockage_motif
       FROM stock_fini
       WHERE IDref_fini = ${ctx.refId}
         AND (${ctx.coloriId} = 0 OR IDColoris = ${ctx.coloriId})
         AND (IDligne_commande_client IS NULL OR IDligne_commande_client = 0)
         AND (IDcommande_donation IS NULL OR IDcommande_donation = 0)
         AND (don IS NULL OR don = 0)
         AND (IDligne_expedition IS NULL OR IDligne_expedition = 0)
         AND (IDetat_stock_fini IS NULL OR IDetat_stock_fini <> 4)
       ORDER BY date_saisie DESC, IDstock_fini DESC`,
    ),
  ])
  const linkedFixed = await fixEncoding(linkedRaw, 'stock_fini', 'IDstock_fini', ['numero', 'lot', 'observations', 'observation_sst'])
  const availFixed = await fixEncoding(availRaw, 'stock_fini', 'IDstock_fini', ['numero', 'lot', 'observations', 'observation_sst'])
  const magNames = await resolveMagasinNames([...linkedFixed, ...availFixed].map((r: any) => Number(r.IDmagasin)))
  const colNames = await resolveFiniColoris([...linkedFixed, ...availFixed].map((r: any) => Number(r.IDColoris)), avecTeinture)
  // Every roll here is of the line's reference (#1351: « Expédier dès la réception »).
  const desReception = (await refsExpedieesDesReception([ctx.refId])).has(ctx.refId)
  // What the knitter said about each roll's écru (LIVA #1424): gone from view once dyed otherwise.
  const notesTricoteur = await notesTricoteurParFini([...linkedFixed, ...availFixed].map((r: any) => Number(r.IDstock_fini)))
  // The Lot cell links to the lot's sheet in Suivi lots.
  const suivis = await suivilotsDesFinis([...linkedFixed, ...availFixed].map((r: any) => Number(r.IDstock_fini)))
  const toRoll = (r: any): RollLite => ({
    id: Number(r.IDstock_fini),
    numero: r.numero ?? null,
    lot: r.lot ?? null,
    poids: Number(r.poids) || 0,
    metrage: Number(r.metrage) || 0,
    coloris_reference: colNames.get(Number(r.IDColoris)) ?? null,
    magasin_nom: Number(r.IDmagasin) > 0 ? (magNames.get(Number(r.IDmagasin)) ?? null) : 'Malterre',
    second_choix: Number(r.second_choix) || 0,
    observations: r.observations ?? null,
    observation_sst: r.observation_sst ?? null,
    observations_tricoteur: notesTricoteur.get(Number(r.IDstock_fini))?.observations_tricoteur ?? null,
    defauts_tricoteur: notesTricoteur.get(Number(r.IDstock_fini))?.defauts_tricoteur ?? null,
    ml_non_factures: Number(r.ml_non_factures) || 0,
    ml_non_factures_motif: r.ml_non_factures_motif ?? null,
    destockage: Number(r.destockage) || 0,
    destockage_remise: Number(r.destockage_remise) || 0,
    destockage_motif: r.destockage_motif ?? '',
    idsuivilot: suivis.get(Number(r.IDstock_fini))?.idsuivilot ?? 0,
    etat_label: ETAT_FINI_LABELS[Number(r.IDetat_stock_fini)] ?? null,
    expediable: isFiniExpediable(r.IDetat_stock_fini, desReception),
    expedie: Number(r.IDetat_stock_fini) === 4 || (Number(r.IDligne_expedition) || 0) > 0,
  })
  base.linked = linkedFixed.map(toRoll)
  base.available = availFixed.map(toRoll)
  if (base.linked.some((r) => (r.destockage ?? 0) > 0 && (r.destockage_remise ?? 0) > 0)) {
    base.prix_destockage = await prixDestockage(ctx.commandeId, ctx.ligneId)
  }
  return base
}

// ════════════════════════════════════════════════════════
//  SUPPLY — in-progress sous-traitant orders feeding a client line
//  (Tricotage = knitting the écru, Ennoblissement = dyeing it to the fini).
//  Read-only planning view. Mirrors the legacy "Gestion ligne de commande"
//  Ennoblissement / Tricotage tabs. Validated against legacy on commande 3686:
//   - Ennoblissement disponible/affecté = input écru (stock_ecru via
//     IDref_commande_affectation) × fini rendement; affecté = rolls reserved
//     to THIS client line only.
//   - Tricotage reads the affectation_cmd_tricotage planning table (NOT
//     stock_ecru rolls): affecté = poids allocated to THIS client line,
//     disponible = line quantite − ALL allocations, métrage = affecté × rdt.
// ════════════════════════════════════════════════════════

interface SupplyTricoRow {
  id: number
  commande_id: number
  date_commande: string | null
  sous_traitant_nom: string | null
  date_livraison: string | null
  etat_label: string
  poids_disponible: number
  /** écru kg the order still brings that no client line holds: what this line can reserve on it
   *  (an order knitting our yarn: pieces already delivered to the stock are not in it) */
  pour_stock: number
  poids_affecte: number
  metrage_potentiel: number
  /** the knitting line's quantity, kg */
  quantite: number
  /** this line takes every piece the exact lines leave (« Toute la commande » / « Tout le reste »,
   *  lib/repartition-tricotage.ts) */
  toute_commande: boolean
  /** kg of the order's pieces the line already holds, and what is still to come to it: the row shows
   *  the matter still in the order, as the zone above shows the yarn still to knit (the pieces
   *  received are tombé de métier now, counted there — never twice). */
  poids_recu: number
  poids_reste: number
  metrage_reste: number
  /** the knitter brings the yarn: the order is an entry point, a share is typed on it. On an order
   *  knitting our yarn, a line's share is the yarn it holds there (lib/parts-tricotage.ts). */
  entree: boolean
  /** the other client lines' reservations on this knitting line */
  autres_reservations: { ligne_id?: number; client_nom: string | null; commande_numero: number | null; article: string | null; poids: number; toute_commande: boolean }[]
}
interface SupplyEnnoRow {
  id: number
  commande_id: number
  date_commande: string | null
  sous_traitant_nom: string | null
  date_livraison: string | null
  etat_label: string
  qte_disponible: number
  qte_affecte: number
}
interface SupplyPayload {
  applicable: boolean
  tricotage: SupplyTricoRow[]
  ennoblissement: SupplyEnnoRow[]
}

// Open (in-progress) line statuses — sent to the sous-traitant and awaiting /
// in production. Excludes Non_Envoye (draft) and Terminé (done). ASCII literals
// only, so no accented-identifier hazard on the Linux bridge.
// Which sst lines still feed a client line: everything that is NOT finished —
// deliberately a denylist. It used to enumerate the open statuts
// ('En_Cours','Attente_Delai'), which silently hid every other live state: a
// brand-new order starts `Non_Envoye` (so an order created from the drawer's
// own "Nouvelle commande" button never showed up in the table right above it,
// and neither did a knitting order for any external tricoteur — createKnitOrder
// only uses Attente_Delai for Tricotage Malterre), and the legacy
// `Notification` / `Soumis_Au_Client` lines were invisible too. `Terminé` is
// the only finished state (isLineDone in sst-shared) and `cst.est_soldee = 0`
// already drops settled orders.
//
// Matched on the ASCII prefix on purpose — the value is accented and naming
// 'Terminé' in SQL would push raw UTF-8 through the Linux bridge (CLAUDE.md:
// corrupts it). A JS-side isLineDone() is NOT an option either: ODBC returns
// the value as 'Termin�', so the comparison would never match and every
// finished line would be treated as open. Verified 2026-07-30.
const SUPPLY_NOT_DONE = (alias: string) =>
  `(${alias}.sstatut IS NULL OR ${alias}.sstatut NOT LIKE 'Termin%')`

const SSTATUT_LABELS: Array<[prefix: string, label: string]> = [
  ['En_Cours', 'En cours'], ['Attente_Delai', 'Attente délai'], ['Non_Envoye', 'Non envoyé'],
  ['Notification', 'Notification'], ['Soumis_Au_Client', 'Soumis au client'],
  ['A_Soumettre', 'À soumettre'], ['Non_Affect', 'Non affecté'], ['Delai_Expir', 'Délai expiré'],
  ['En_Contr', 'En contrôle'], ['En_Reprise', 'En reprise'], ['En_Cr', 'En création'],
  ['Termin', 'Terminé'],
]

/** Label for a legacy `sstatut`. Keyed on the ASCII prefix because the accented
 *  values arrive mangled from ODBC (`Delai_Expiré` → `Delai_Expir�`), so an
 *  exact-match map would fall through and print the mojibake to the user. */
function sstatutLabel(raw: unknown): string {
  const s = String(raw ?? '').trim()
  const ascii = s.replace(/[^\x20-\x7E]/g, '')
  for (const [prefix, label] of SSTATUT_LABELS) if (ascii.startsWith(prefix)) return label
  return ascii || s
}
const round2c = (v: number) => Math.round(v * 100) / 100

/** « REF - coloris » of client lines, as their order prints them (a line waiting for its étude says so):
 *  what tells apart two lines of the same order reserving on one knitting order. */
export async function articlesDesLignesClient(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const lccIds = Array.from(new Set(ids.filter((x) => x > 0)))
  if (lccIds.length === 0) return out
  const rows = await query<any>(
    `SELECT IDligne_commande_client AS lcc, TYPE AS type_kind, IDreference, IDcolori, IDetude_col
       FROM ligne_commande_client WHERE IDligne_commande_client IN (${lccIds.join(',')})`,
  )
  const maps = await resolveLineLabels(rows.map((r: any) => ({
    IDreference: Number(r.IDreference) || 0, IDcolori: Number(r.IDcolori) || 0, type_kind: Number(r.type_kind) || 0,
  })))
  for (const r of rows) {
    const typeKind = Number(r.type_kind) || 0
    const refId = Number(r.IDreference) || 0
    const colId = Number(r.IDcolori) || 0
    const coloris = colId === 0 && (Number(r.IDetude_col) || 0) > 0
      ? LIBELLE_COLORIS_EN_ETUDE
      : resolveColorisLabel(maps, colId, typeKind, refId)
    const article = [resolveRefLabel(maps, refId, typeKind).label, coloris].filter((s) => s && s.trim()).join(' - ')
    if (article) out.set(Number(r.lcc), article)
  }
  return out
}

async function buildTricotage(ecruRefId: number, rendement: number, coloriIds: number[], ligneId: number): Promise<SupplyTricoRow[]> {
  // Coloris filter: a tricoteur line's IDColoris is the colori_ecru being
  // knitted. Without it, a 029/gris-anthracite knitting order leaks into the
  // supply view of a line that needs 029/ecru (legacy commande 8524 case).
  // Empty list → no filter (coloris restriction couldn't be resolved).
  const coloriFilter = coloriIds.length > 0 ? ` AND lcs.IDColoris IN (${coloriIds.join(',')})` : ''
  const lines = await query<any>(
    `SELECT lcs.IDligne_commande_sous_traitant AS lid, lcs.quantite AS q, lcs.date_livraison AS dl,
            lcs.sstatut AS st, cst.IDsous_traitant AS sstid,
            cst.IDcommande_sous_traitant AS cid, cst.date_commande AS dc
       FROM ligne_commande_sous_traitant lcs
       JOIN commande_sous_traitant cst ON cst.IDcommande_sous_traitant = lcs.IDcommande_sous_traitant
      WHERE lcs.type = 1 AND lcs.IDreference = ${ecruRefId}${coloriFilter}
        AND cst.est_soldee = 0 AND ${SUPPLY_NOT_DONE('lcs')}`,
  )
  if (lines.length === 0) return []
  const lineIds = lines.map((l: any) => Number(l.lid)).filter((x: number) => x > 0)
  // Planning allocations, NOT produced rolls: legacy binds this grid to the
  // affectation_cmd_tricotage table. "Affecté" is the weight allocated to THIS
  // client line; "disponible" is the line quantity minus allocations to ANY
  // line (commande 3686: lines 8558/8464 have no allocation rows → legacy
  // shows dispo 6388/4000, affecté 0 — even with 240.8 kg of produced rolls
  // reserved to the client line via stock_ecru).
  const affThis = new Map<number, number>()
  const allocAll = new Map<number, number>()
  // How each reservation is meant (lib/repartition-tricotage.ts): this line's mode, and the other client
  // lines' reservations (who, kg, mode) — the dialog's gauge « client A · client B · stock ».
  const touteThis = new Set<number>()
  const autres = new Map<number, { lcc: number; poids: number; toute: boolean }[]>()
  const parts = await partsTricotage({ lsst: lineIds })
  if (lineIds.length > 0) {
    const rows = [...parts.values()].flatMap((k) => k.parts.map((p) => ({ lid: k.lsst, lcc: p.lcc, poids_affecte: p.poids, toute_commande: p.toute ? 1 : 0 })))
    for (const r of rows) {
      const lid = Number(r.lid)
      const p = Number(r.poids_affecte) || 0
      allocAll.set(lid, (allocAll.get(lid) ?? 0) + p)
      if (Number(r.lcc) === ligneId) {
        affThis.set(lid, (affThis.get(lid) ?? 0) + p)
        if (Number(r.toute_commande) === 1) touteThis.add(lid)
      } else if (p !== 0) {
        const arr = autres.get(lid) ?? []
        const prev = arr.find((x) => x.lcc === Number(r.lcc))
        if (prev) { prev.poids += p; prev.toute ||= Number(r.toute_commande) === 1 }
        else arr.push({ lcc: Number(r.lcc), poids: p, toute: Number(r.toute_commande) === 1 })
        autres.set(lid, arr)
      }
    }
  }
  const autresLcc = [...autres.values()].flat().map((x) => x.lcc)
  const [{ clientByLcc, commandeNumByLcc }, articleByLcc] = await Promise.all([
    reservationsClient(autresLcc),
    articlesDesLignesClient(autresLcc),
  ])
  const sstNames = await resolveMagasinNames(lines.map((l: any) => Number(l.sstid)))
  // What the line already received of each order it has a share of, and what an order knitting our
  // yarn still brings for the stock: the part another client line can take (LIVA #1398).
  const recuDe = new Map<number, number>()
  const pourStock = new Map<number, number>()
  for (const lid of lineIds) {
    const entree = parts.get(lid)?.entree ?? false
    if (!affThis.has(lid) && entree) continue
    const lecture = await lectureTricotage(lid)
    if (affThis.has(lid)) recuDe.set(lid, lecture?.parts.find((p) => p.lcc === ligneId)?.recu ?? 0)
    if (!entree && lecture) pourStock.set(lid, lecture.stock.aVenir)
  }
  return lines.map((l: any) => {
    const lid = Number(l.lid)
    const aff = affThis.get(lid) ?? 0
    const recu = Math.min(aff, recuDe.get(lid) ?? 0)
    const dispo = Math.max(0, (Number(l.q) || 0) - (allocAll.get(lid) ?? 0))
    return {
      id: lid,
      commande_id: Number(l.cid),
      date_commande: l.dc ?? null,
      sous_traitant_nom: sstNames.get(Number(l.sstid)) ?? null,
      date_livraison: l.dl ?? null,
      etat_label: sstatutLabel(l.st),
      poids_disponible: round2c(dispo),
      poids_affecte: round2c(aff),
      metrage_potentiel: round2c(aff * rendement),
      poids_recu: round2c(recu),
      poids_reste: round2c(aff - recu),
      metrage_reste: round2c((aff - recu) * rendement),
      quantite: round2c(Number(l.q) || 0),
      toute_commande: touteThis.has(lid),
      entree: parts.get(lid)?.entree ?? false,
      pour_stock: round2c(pourStock.get(lid) ?? dispo),
      autres_reservations: (autres.get(lid) ?? []).map((x) => ({
        ligne_id: x.lcc,
        client_nom: clientByLcc.get(x.lcc) ?? null,
        commande_numero: commandeNumByLcc.get(x.lcc) ?? null,
        article: articleByLcc.get(x.lcc) ?? null,
        poids: round2c(x.poids),
        toute_commande: x.toute,
      })),
    }
  })
}

async function buildEnnoblissement(finiRefId: number, rendement: number, coloriId: number, ligneId: number): Promise<SupplyEnnoRow[]> {
  // Match the client line's coloris too: an ennoblisseur line is keyed on
  // (fini ref, ref_fini_colori) via lcs.IDColoris. Without this filter a dye
  // order for a different coloris of the same ref_fini (e.g. 029A Blanc) leaks
  // into the supply view of an 029A Marine client line. coloriId=0 → no filter.
  const lines = await query<any>(
    `SELECT lcs.IDligne_commande_sous_traitant AS lid, lcs.date_livraison AS dl,
            lcs.sstatut AS st, cst.IDsous_traitant AS sstid,
            cst.IDcommande_sous_traitant AS cid, cst.date_commande AS dc
       FROM ligne_commande_sous_traitant lcs
       JOIN commande_sous_traitant cst ON cst.IDcommande_sous_traitant = lcs.IDcommande_sous_traitant
      WHERE lcs.type = 2 AND lcs.IDreference = ${finiRefId}
        AND (${coloriId} = 0 OR lcs.IDColoris = ${coloriId})
        AND cst.est_soldee = 0 AND ${SUPPLY_NOT_DONE('lcs')}`,
  )
  if (lines.length === 0) return []
  const lineIds = lines.map((l: any) => Number(l.lid)).filter((x: number) => x > 0)
  // Input écru affected to each ennoblisseur line, split by client-affectation.
  // "Affecté" counts ONLY the rolls reserved to THIS client line (legacy shows
  // per-line affectation — commande 3686 vs sst 8558/8559 case). Rolls reserved
  // to another client line or to a donation commande are spoken for elsewhere:
  // they count in neither column (not affecté here, never disponible).
  // A roll already dyed (fini child or merged component) is a fini roll now —
  // out of both columns, like the gauge (LIVA #1188, lib/ennoblissement-supply.ts).
  let affKg = new Map<number, number>()
  let dispoKg = new Map<number, number>()
  if (lineIds.length > 0) {
    const rows = await query<any>(
      `SELECT IDstock_ecru AS id, IDref_commande_affectation AS lid, IDligne_commande_client AS lcc, IDcommande_donation AS don, poids
         FROM stock_ecru WHERE IDref_commande_affectation IN (${lineIds.join(',')})`,
    )
    const shaped: EnnoEcruRow[] = rows.map((r: any) => ({
      id: Number(r.id) || 0,
      lid: Number(r.lid) || 0,
      lcc: Number(r.lcc) || 0,
      don: Number(r.don) || 0,
      poids: Number(r.poids) || 0,
    }))
    const consumed = await consumedEcruIds(shaped.map((r) => r.id))
    ;({ affKg, dispoKg } = ennoSupplyBuckets(shaped, ligneId, consumed))
  }
  const sstNames = await resolveMagasinNames(lines.map((l: any) => Number(l.sstid)))
  // The order's step, as Sous-traitants › Ennoblissement computes it (lib/cycle-ennoblissement.ts) —
  // never the legacy line sstatut, which said « En cours » on an order in réception (9090, 2026-10-30).
  const faits = await lireCommandesEnnoblissement([...new Set(lines.map((l: any) => Number(l.cid)))])
  return lines.map((l: any) => {
    const lid = Number(l.lid)
    const f = faits.get(Number(l.cid))
    return {
      id: lid,
      commande_id: Number(l.cid),
      date_commande: l.dc ?? null,
      sous_traitant_nom: sstNames.get(Number(l.sstid)) ?? null,
      date_livraison: l.dl ?? null,
      etat_label: f ? LIBELLE_ETAPE_COMMANDE[etatCommande(f).etape] : sstatutLabel(l.st),
      qte_disponible: round2c((dispoKg.get(lid) ?? 0) * rendement),
      qte_affecte: round2c((affKg.get(lid) ?? 0) * rendement),
    }
  })
}

async function fetchSupplyPayload(ctx: ClientLineContext): Promise<SupplyPayload> {
  const base: SupplyPayload = { applicable: false, tricotage: [], ennoblissement: [] }
  if (ctx.kind === 'none' || ctx.refId <= 0) return base

  let ecruRefId = 0
  let finiRefId = 0
  let rendement = 0
  // Écru coloris the tricotage view is restricted to (same rule as the
  // écru-disponible pool / stock-fil panel): dyed finis knit the natural
  // "ecru" base, wash finis and écru lines knit the line's own colori_ecru.
  let ecruColoris: number[] = []
  if (ctx.kind === 'fini') {
    finiRefId = ctx.refId
    const r = await query<{ IDref_ecru: number | null; rendement: number | null; avec_teinture: number | null }>(
      `SELECT IDref_ecru, rendement, avec_teinture FROM ref_fini WHERE IDref_fini = ${finiRefId}`,
    )
    ecruRefId = Number(r[0]?.IDref_ecru) || 0
    rendement = Number(r[0]?.rendement) || 0
    const avecTeinture = Number(r[0]?.avec_teinture) || 0
    if (ecruRefId > 0) ecruColoris = await ennoInputColoriIds(ecruRefId, avecTeinture, ctx.coloriId, ctx.refId)
  } else {
    ecruRefId = ctx.refId
    // A tombé de métier is knitted and sold by the kg: no rendement (ref_ecru.rendement retired
    // 2026-10-26) — except one sold by the metre (LIVA #1355), whose Ml line converts by its own.
    rendement = await loadRendementVenteEcru(ecruRefId)
    if (ctx.coloriId > 0) ecruColoris = [ctx.coloriId]
  }
  // Use the raw rendement (NOT rounded) — the écru→fini métrage must match the
  // legacy exactly (e.g. 240.60 kg × 3.548387 = 853.74 ml, validated).

  const tricotage = ecruRefId > 0 ? await buildTricotage(ecruRefId, rendement, ecruColoris, ctx.ligneId) : []
  const ennoblissement = finiRefId > 0 ? await buildEnnoblissement(finiRefId, rendement, ctx.coloriId, ctx.ligneId) : []
  return { applicable: true, tricotage, ennoblissement }
}

commandesClientRouter.get('/:id/lignes/:ligneId/supply', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    res.json(await fetchSupplyPayload(ctx))
  } catch (err) {
    console.error('Error fetching line supply:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.get('/:id/lignes/:ligneId/pieces', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    res.json(await fetchAffectationPayload(ctx))
  } catch (err) {
    console.error('Error fetching line affectation:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Reserve / release an écru roll.
commandesClientRouter.put('/:id/lignes/:ligneId/pieces/ecru/:stockId', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    const stockId = parseInt(req.params.stockId, 10)
    if (isNaN(commandeId) || isNaN(ligneId) || isNaN(stockId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'ecru') { res.status(404).json({ error: 'Écru line not found' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    const rollRows = await query<{ IDref_ecru: number; IDcolori_ecru: number | null; IDligne_commande_client: number | null; IDcommande_donation: number | null }>(
      `SELECT IDref_ecru, IDcolori_ecru, IDligne_commande_client, IDcommande_donation FROM stock_ecru WHERE IDstock_ecru = ${stockId}`,
    )
    if (rollRows.length === 0) { res.status(404).json({ error: 'Stock ecru not found' }); return }
    if (Number(rollRows[0].IDref_ecru) !== ctx.refId) { res.status(400).json({ error: 'Roll ref does not match the line' }); return }
    if (ctx.coloriId > 0 && Number(rollRows[0].IDcolori_ecru) !== ctx.coloriId) { res.status(400).json({ error: 'Roll coloris does not match the line' }); return }
    if (refuseIfDonated(res, rollRows[0].IDcommande_donation)) return
    const current = Number(rollRows[0].IDligne_commande_client) || 0
    if (current !== 0 && current !== ligneId) { res.status(409).json({ error: 'Roll already reserved to another line' }); return }
    if ((await ecruStillAtDyer([stockId])).length > 0) {
      res.status(409).json({ error: RESERVATION_MISFIT_ERROR, message: ECRU_AT_DYER_MESSAGE }); return
    }
    await query(`UPDATE stock_ecru SET IDligne_commande_client = ${ligneId} WHERE IDstock_ecru = ${stockId}`)
    res.json(await fetchAffectationPayload(ctx))
  } catch (err) {
    console.error('Error linking ecru to client line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.delete('/:id/lignes/:ligneId/pieces/ecru/:stockId', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    const stockId = parseInt(req.params.stockId, 10)
    if (isNaN(commandeId) || isNaN(ligneId) || isNaN(stockId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'ecru') { res.status(404).json({ error: 'Écru line not found' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    // A shipped roll's affectation is locked — the expedition owns it.
    const rollRows = await query<{ IDligne_expedition_ETM: number | null }>(
      `SELECT IDligne_expedition_ETM FROM stock_ecru WHERE IDstock_ecru = ${stockId}`,
    )
    if (rollRows.length > 0 && (Number(rollRows[0].IDligne_expedition_ETM) || 0) > 0) {
      res.status(409).json({ error: 'Roll already shipped — affectation locked' }); return
    }
    await query(`UPDATE stock_ecru SET IDligne_commande_client = 0 WHERE IDstock_ecru = ${stockId} AND IDligne_commande_client = ${ligneId}`)
    res.json(await fetchAffectationPayload(ctx))
  } catch (err) {
    console.error('Error unlinking ecru from client line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Reserve / release a fini roll.
commandesClientRouter.put('/:id/lignes/:ligneId/pieces/fini/:stockId', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    const stockId = parseInt(req.params.stockId, 10)
    if (isNaN(commandeId) || isNaN(ligneId) || isNaN(stockId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'fini') { res.status(404).json({ error: 'Fini line not found' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    const rollRows = await query<{ IDref_fini: number; IDColoris: number | null; IDligne_commande_client: number | null; IDetat_stock_fini: number | null; IDcommande_donation: number | null; don: number | null }>(
      `SELECT IDref_fini, IDColoris, IDligne_commande_client, IDetat_stock_fini, IDcommande_donation, don FROM stock_fini WHERE IDstock_fini = ${stockId}`,
    )
    if (rollRows.length === 0) { res.status(404).json({ error: 'Stock fini not found' }); return }
    if (Number(rollRows[0].IDref_fini) !== ctx.refId) { res.status(400).json({ error: 'Roll ref does not match the line' }); return }
    if (ctx.coloriId > 0 && Number(rollRows[0].IDColoris) !== ctx.coloriId) { res.status(400).json({ error: 'Roll coloris does not match the line' }); return }
    if (refuseIfDonated(res, rollRows[0].IDcommande_donation)) return
    const current = Number(rollRows[0].IDligne_commande_client) || 0
    if (current !== 0 && current !== ligneId) { res.status(409).json({ error: 'Roll already reserved to another line' }); return }
    if (current !== ligneId && refuseIfADonner(res, rollRows[0].don)) return
    await query(`UPDATE stock_fini SET IDligne_commande_client = ${ligneId} WHERE IDstock_fini = ${stockId}`)
    res.json(await fetchAffectationPayload(ctx))
  } catch (err) {
    console.error('Error linking fini to client line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.delete('/:id/lignes/:ligneId/pieces/fini/:stockId', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    const stockId = parseInt(req.params.stockId, 10)
    if (isNaN(commandeId) || isNaN(ligneId) || isNaN(stockId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'fini') { res.status(404).json({ error: 'Fini line not found' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    // A shipped roll's affectation is locked — the expedition owns it.
    const rollRows = await query<{ IDetat_stock_fini: number | null; IDligne_expedition: number | null }>(
      `SELECT IDetat_stock_fini, IDligne_expedition FROM stock_fini WHERE IDstock_fini = ${stockId}`,
    )
    if (rollRows.length > 0
      && (Number(rollRows[0].IDetat_stock_fini) === 4 || (Number(rollRows[0].IDligne_expedition) || 0) > 0)) {
      res.status(409).json({ error: 'Roll already shipped — affectation locked' }); return
    }
    await query(`UPDATE stock_fini SET IDligne_commande_client = 0 WHERE IDstock_fini = ${stockId} AND IDligne_commande_client = ${ligneId}`)
    res.json(await fetchAffectationPayload(ctx))
  } catch (err) {
    console.error('Error unlinking fini from client line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Give the line the price its déstockage rolls earn (or the normal one again,
// once they are taken off). Always a click, never a side effect of reserving.
commandesClientRouter.post('/:id/lignes/:ligneId/prix-destockage', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'fini') { res.status(404).json({ error: 'Line not found or does not match kind' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    const r = await appliquerPrixDestockage(commandeId, ligneId)
    if (!r.ok) {
      const message = r.raison === 'facturee' ? 'Ligne déjà facturée : son prix ne change plus.'
        : r.raison === 'sans_tarif' ? 'Cette ligne n’a pas de prix calculé : saisissez le prix à la main.'
          : 'Ligne introuvable.'
      res.status(r.raison === 'introuvable' ? 404 : 409).json({ error: `prix_${r.raison}`, message })
      return
    }
    res.json(await fetchAffectationPayload(ctx))
  } catch (err) {
    console.error('Error applying the déstockage price:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Batch-reserve rolls (Affectation tab "Stock disponible" multi-select).
// All-or-nothing: every roll is validated up front with the same rules as the
// per-roll PUT, before any UPDATE runs — a bad id can't leave the batch
// half-applied. Returns the refreshed payload like the per-roll endpoints.
const batchAffectSchema = z.object({
  stockIds: z.array(z.number().int().positive()).min(1).max(500),
})

commandesClientRouter.post('/:id/lignes/:ligneId/pieces/:kind/affecter', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const kindParam = req.params.kind
    if (kindParam !== 'ecru' && kindParam !== 'fini') { res.status(400).json({ error: 'Invalid kind' }); return }
    const parsed = batchAffectSchema.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const stockIds = Array.from(new Set(parsed.data.stockIds))
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== kindParam) { res.status(404).json({ error: 'Line not found or does not match kind' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return

    const table = kindParam === 'ecru' ? 'stock_ecru' : 'stock_fini'
    const pk = kindParam === 'ecru' ? 'IDstock_ecru' : 'IDstock_fini'
    const refCol = kindParam === 'ecru' ? 'IDref_ecru' : 'IDref_fini'
    const colCol = kindParam === 'ecru' ? 'IDcolori_ecru' : 'IDColoris'
    const idList = stockIds.join(',')
    const rows = await query<Record<string, unknown>>(
      `SELECT ${pk}, ${refCol}, ${colCol}, IDligne_commande_client, IDcommande_donation${kindParam === 'fini' ? ', don' : ''} FROM ${table} WHERE ${pk} IN (${idList})`,
    )
    const byId = new Map(rows.map((r) => [Number(r[pk]), r]))
    for (const sid of stockIds) {
      const r = byId.get(sid)
      if (!r) { res.status(404).json({ error: `Stock ${kindParam} ${sid} not found` }); return }
      if (Number(r[refCol]) !== ctx.refId) { res.status(400).json({ error: `Roll ${sid}: ref does not match the line` }); return }
      if (ctx.coloriId > 0 && Number(r[colCol]) !== ctx.coloriId) { res.status(400).json({ error: `Roll ${sid}: coloris does not match the line` }); return }
      if (refuseIfDonated(res, r.IDcommande_donation)) return
      const current = Number(r.IDligne_commande_client) || 0
      if (current !== 0 && current !== ligneId) { res.status(409).json({ error: `Roll ${sid} already reserved to another line` }); return }
      if (current !== ligneId && refuseIfADonner(res, r.don)) return
    }
    if (kindParam === 'ecru' && (await ecruStillAtDyer(stockIds)).length > 0) {
      res.status(409).json({ error: RESERVATION_MISFIT_ERROR, message: ECRU_AT_DYER_MESSAGE }); return
    }
    await query(`UPDATE ${table} SET IDligne_commande_client = ${ligneId} WHERE ${pk} IN (${idList})`)
    res.json(await fetchAffectationPayload(ctx))
  } catch (err) {
    console.error('Error batch-linking rolls to client line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Update a roll's free-text observations from the affectation drawer.
// Roll-level metadata (same column FinisStock edits), so no soldée guard —
// but the roll must belong to this line's ref and be either unreserved or
// reserved to THIS line (i.e. actually visible in the drawer).
const rollObsSchema = z.object({ observations: z.string().max(2000) })

commandesClientRouter.put('/:id/lignes/:ligneId/pieces/:kind/:stockId/observations', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    const stockId = parseInt(req.params.stockId, 10)
    const kind = req.params.kind
    if (isNaN(commandeId) || isNaN(ligneId) || isNaN(stockId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (kind !== 'ecru' && kind !== 'fini') { res.status(400).json({ error: 'Invalid kind' }); return }
    const parsed = rollObsSchema.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
    const allowed = await userHasPermission(req.userId, isEffectiveAdmin(req), 'edit_observations_rouleaux')
    if (!allowed) { res.status(403).json({ error: 'permission denied: edit_observations_rouleaux' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== kind) { res.status(404).json({ error: 'Line not found or kind mismatch' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return

    const table = kind === 'fini' ? 'stock_fini' : 'stock_ecru'
    const pk = kind === 'fini' ? 'IDstock_fini' : 'IDstock_ecru'
    const refCol = kind === 'fini' ? 'IDref_fini' : 'IDref_ecru'
    const rollRows = await query<{ ref: number; lcc: number | null }>(
      `SELECT ${refCol} AS ref, IDligne_commande_client AS lcc FROM ${table} WHERE ${pk} = ${stockId}`,
    )
    if (rollRows.length === 0) { res.status(404).json({ error: 'Roll not found' }); return }
    if (Number(rollRows[0].ref) !== ctx.refId) { res.status(400).json({ error: 'Roll ref does not match the line' }); return }
    const current = Number(rollRows[0].lcc) || 0
    if (current !== 0 && current !== ligneId) { res.status(409).json({ error: 'Roll reserved to another line' }); return }

    await query(`UPDATE ${table} SET observations = ${sqlText(parsed.data.observations)} WHERE ${pk} = ${stockId}`)
    res.json(await fetchAffectationPayload(ctx))
  } catch (err) {
    console.error('Error updating roll observations:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  ENNOBLISSEMENT roll affectation — reserve a dyer's INPUT écru
//  rolls (stock_ecru via IDref_commande_affectation = the ennoblisseur
//  sst line) to THIS client fini line (stock_ecru.IDligne_commande_client).
//  Mirrors the legacy double-click "transfer" modal on the Ennoblissement
//  tab. Same column buildEnnoblissement reads, so the supply table stays
//  consistent. Roll quantity is reported in the client line's unite
//  (ml = poids × fini rendement when unite=Ml, else raw poids in kg).
// ════════════════════════════════════════════════════════

/** Resolve the fini rendement + ennoblisseur (sous_traitant) name for an sst line. */
async function loadEnnoLineMeta(sstLineId: number, finiRefId: number): Promise<{ rendement: number; sstNom: string | null }> {
  const rRows = await query<{ rendement: number | null }>(
    `SELECT rendement FROM ref_fini WHERE IDref_fini = ${finiRefId}`,
  )
  const rendement = Number(rRows[0]?.rendement) || 0
  const stRows = await query<{ IDsous_traitant: number | null }>(
    `SELECT cst.IDsous_traitant
       FROM ligne_commande_sous_traitant lcs
       JOIN commande_sous_traitant cst ON cst.IDcommande_sous_traitant = lcs.IDcommande_sous_traitant
      WHERE lcs.IDligne_commande_sous_traitant = ${sstLineId}`,
  )
  const sstId = Number(stRows[0]?.IDsous_traitant) || 0
  const sstNom = sstId > 0 ? (await resolveMagasinNames([sstId])).get(sstId) ?? null : null
  return { rendement, sstNom }
}

/** Who a piece is for, as the dialog prints it: this line, another client order, a donation, or stock. */
type ReservationPiece = { kind: 'ligne' | 'autre' | 'don' | 'stock'; label: string }

/** « Cde 3922 · Le slip Français » for each client line id. */
async function libellesLignesClient(ids: number[]): Promise<Map<number, string>> {
  const u = [...new Set(ids.filter((x) => x > 0))]
  if (u.length === 0) return new Map()
  const rows = await mpsPg()<{ id: number; numero: number | null; nom: string | null }[]>`
    SELECT l.idligne_commande_client AS id, c.numero, cl.nom
      FROM ligne_commande_client l
      JOIN commande_client c ON c.idcommande_client = l.idcommande_client
      LEFT JOIN client cl ON cl.idclient = c.idclient
     WHERE l.idligne_commande_client = ANY(${u})`
  return new Map(rows.map((r) => [Number(r.id), `Cde ${r.numero ?? '?'}${r.nom?.trim() ? ` · ${r.nom.trim()}` : ''}`]))
}

function reservationPiece(lcc: number, donation: number, ligneId: number, libelles: Map<number, string>): ReservationPiece {
  if (donation > 0) return { kind: 'don', label: 'Don' }
  if (lcc === ligneId) return { kind: 'ligne', label: 'Cette ligne' }
  if (lcc > 0) return { kind: 'autre', label: libelles.get(lcc) ?? 'Autre commande' }
  return { kind: 'stock', label: 'Stock' }
}

interface FiniDePiece {
  id: number
  numero: string | null
  poids: number
  metrage: number
  etat_label: string | null
  expedie: boolean
  /** where the roll is: its magasin, « Expédiée » once shipped */
  localisation: string
  reservation: ReservationPiece
  observations: string | null
  /** the dyer's defect report (stock_fini.observation_sst) */
  defauts: string | null
  second_choix: boolean
}

interface PieceEnno {
  id: number
  numero: string | null
  poids: number
  /** the écru's own length when it was measured (usually 0 on a tombé de métier) */
  metrage: number
  /** where the écru is (its magasin, normally the dyer) */
  localisation: string
  /** chez_ennoblisseur = still écru at the dyer; recue = back as fini (its rolls in `finis`) */
  situation: 'chez_ennoblisseur' | 'recue'
  /** at the dyer, free or this line's, not donated: the tick-box moves it */
  modifiable: boolean
  /** at the dyer only */
  reservation: ReservationPiece | null
  observations: string | null
  /** visitage defects (defaut_qualite) */
  defauts: string | null
  second_choix: boolean
  finis: FiniDePiece[]
}

/** Every piece of a dyer line, as the « Pièces de la commande » table shows it (Vincent 2026-10-30):
 *  still at the dyer (reserved to this line, free, or held elsewhere) or back as fini (the rolls, their
 *  état and who they are reserved to). Only a piece at the dyer, free or this line's, is modifiable here;
 *  a fini roll's reservation is changed in the Affectation tab. */
async function fetchEnnoRollsPayload(ctx: ClientLineContext, sstLineId: number) {
  const { rendement, sstNom } = await loadEnnoLineMeta(sstLineId, ctx.refId)
  const dim = lineDim(ctx.unite)
  const sql = mpsPg()
  const ecrus = await sql<{ id: number; numero: string | null; poids: number | null; metrage: number | null; mag: number | null; lcc: number | null; don: number | null; obs: string | null; sc: number | null }[]>`
    SELECT idstock_ecru AS id, numero, poids, metrage, idmagasin AS mag, idligne_commande_client AS lcc, idcommande_donation AS don,
           observations AS obs, second_choix AS sc
      FROM stock_ecru WHERE idref_commande_affectation = ${sstLineId}`
  const ecruIds = ecrus.map((e) => Number(e.id))
  const consumed = await consumedEcruIds(ecruIds)
  // Fini rolls born from these pieces: first piece (stock_fini.idstock_ecru) or component of a merged roll.
  const [directs, fusion, defects] = await Promise.all([
    ecruIds.length > 0
      ? sql<{ id: number; ecru: number }[]>`SELECT idstock_fini AS id, idstock_ecru AS ecru FROM stock_fini WHERE idstock_ecru = ANY(${ecruIds})`
      : Promise.resolve([] as { id: number; ecru: number }[]),
    finiIdsByComponentEcru(ecruIds),
    fetchDefectsByEcru(ecruIds.filter((id) => !consumed.has(id))),
  ])
  const finiParEcru = new Map<number, Set<number>>()
  const ajoute = (e: number, f: number) => { const set = finiParEcru.get(e) ?? new Set<number>(); set.add(f); finiParEcru.set(e, set) }
  for (const d of directs) ajoute(Number(d.ecru), Number(d.id))
  for (const [e, fs] of fusion) for (const f of fs) ajoute(e, f)
  const finiIds = [...new Set([...finiParEcru.values()].flatMap((set) => [...set]))]
  const finis = finiIds.length > 0
    ? await sql<{ id: number; numero: string | null; poids: number | null; metrage: number | null; mag: number | null; etat: number | null; lcc: number | null; don: number | null; exp: number | null; obs: string | null; sst: string | null; sc: number | null }[]>`
        SELECT idstock_fini AS id, numero, poids, metrage, idmagasin AS mag, idetat_stock_fini AS etat, idligne_commande_client AS lcc,
               idcommande_donation AS don, idligne_expedition AS exp, observations AS obs, observation_sst AS sst, second_choix AS sc
          FROM stock_fini WHERE idstock_fini = ANY(${finiIds})`
    : []
  const finiById = new Map(finis.map((f) => [Number(f.id), f]))
  const libelles = await libellesLignesClient([...ecrus.map((e) => Number(e.lcc) || 0), ...finis.map((f) => Number(f.lcc) || 0)])
  const texte = (v: string | null | undefined) => (v ?? '').trim() || null
  // Where a piece is: its magasin (0 = the factory, « Malterre »), « Expédiée » once on an expedition.
  const magNoms = await resolveMagasinNames([...ecrus.map((e) => Number(e.mag) || 0), ...finis.map((f) => Number(f.mag) || 0)])
  const lieu = (mag: number) => (mag > 0 ? (magNoms.get(mag)?.trim() || sstNom || '—') : 'Malterre')

  const pieces: PieceEnno[] = ecrus.map((e) => {
    const id = Number(e.id)
    const lcc = Number(e.lcc) || 0
    const don = Number(e.don) || 0
    const recue = consumed.has(id)
    return {
      id,
      numero: texte(e.numero),
      poids: Number(e.poids) || 0,
      metrage: Number(e.metrage) || 0,
      localisation: lieu(Number(e.mag) || 0),
      situation: recue ? 'recue' : 'chez_ennoblisseur',
      modifiable: !recue && don === 0 && (lcc === 0 || lcc === ctx.ligneId),
      reservation: recue ? null : reservationPiece(lcc, don, ctx.ligneId, libelles),
      observations: texte(e.obs),
      defauts: recue ? null : defautSummary(defects.get(id) ?? []) || null,
      second_choix: Number(e.sc) > 0,
      finis: recue
        ? [...(finiParEcru.get(id) ?? [])].map((fid) => finiById.get(fid)).filter((f): f is NonNullable<typeof f> => !!f).map((f) => ({
          id: Number(f.id),
          numero: texte(f.numero),
          poids: Number(f.poids) || 0,
          metrage: Number(f.metrage) || 0,
          etat_label: ETAT_FINI_LABELS[Number(f.etat)] ?? null,
          expedie: Number(f.etat) === 4 || (Number(f.exp) || 0) > 0,
          localisation: Number(f.etat) === 4 || (Number(f.exp) || 0) > 0 ? 'Expédiée' : lieu(Number(f.mag) || 0),
          reservation: reservationPiece(Number(f.lcc) || 0, Number(f.don) || 0, ctx.ligneId, libelles),
          observations: texte(f.obs),
          defauts: texte(f.sst),
          second_choix: Number(f.sc) > 0,
        }))
        : [],
    }
  })
  // Modifiable first (this line's, then free), then the others; by piece number inside.
  const rang = (x: PieceEnno) => (x.modifiable ? (x.reservation?.kind === 'ligne' ? 0 : 1) : x.situation === 'chez_ennoblisseur' ? 2 : 3)
  pieces.sort((a, b) => rang(a) - rang(b) || String(a.numero ?? '').localeCompare(String(b.numero ?? ''), 'fr', { numeric: true }))
  // Reserved toward the client line target, in the line's unite: pieces at the dyer held by this line.
  const reserved = pieces
    .filter((x) => x.situation === 'chez_ennoblisseur' && x.reservation?.kind === 'ligne')
    .reduce((acc, x) => acc + (dim === 'metrage' ? x.poids * rendement : x.poids), 0)
  return {
    kind: 'ecru' as const,
    unite: ctx.unite,
    unite_label: uniteLabel(ctx.unite),
    dim,
    target_qty: ctx.quantite,
    rendement,
    sst_nom: sstNom,
    reserved: Math.round(reserved * 100) / 100,
    pieces,
  }
}

commandesClientRouter.get('/:id/lignes/:ligneId/supply/ennoblissement/:sstLineId/rolls', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    const sstLineId = parseInt(req.params.sstLineId, 10)
    if (isNaN(commandeId) || isNaN(ligneId) || isNaN(sstLineId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'fini') { res.status(404).json({ error: 'Fini line not found' }); return }
    res.json(await fetchEnnoRollsPayload(ctx, sstLineId))
  } catch (err) {
    console.error('Error fetching ennoblissement rolls:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const ennoRollsBody = z.object({
  /** écru pieces of the dyer line to reserve to this client line */
  reserver: z.array(z.number().int().positive()).max(500).default([]),
  /** écru pieces of the dyer line to release (only this line's) */
  liberer: z.array(z.number().int().positive()).max(500).default([]),
})

// The « Pièces de la commande » table's « Enregistrer »: reserve / release a dyer line's input écru for this
// client fini line, all checked before anything is written (a refusal names the piece, nothing moves).
commandesClientRouter.put('/:id/lignes/:ligneId/supply/ennoblissement/:sstLineId/rolls', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    const sstLineId = parseInt(req.params.sstLineId, 10)
    if (isNaN(commandeId) || isNaN(ligneId) || isNaN(sstLineId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const parsed = ennoRollsBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'fini') { res.status(404).json({ error: 'Fini line not found' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    const { reserver, liberer } = parsed.data
    if (reserver.length > 0) {
      // The dyer line must make this line's article + coloris (LIVA #1261).
      const dyeRows = await query<{ IDreference: number | null; IDColoris: number | null }>(
        `SELECT IDreference, IDColoris FROM ligne_commande_sous_traitant WHERE IDligne_commande_sous_traitant = ${sstLineId}`,
      )
      const dye = { ref: Number(dyeRows[0]?.IDreference) || 0, coloris: Number(dyeRows[0]?.IDColoris) || 0 }
      if (!reservationFitsDyeLine({ type: ctx.typeKind, ref: ctx.refId, coloris: ctx.coloriId, enEtude: ctx.enEtude }, dye)) {
        res.status(409).json({ error: RESERVATION_MISFIT_ERROR, message: 'Cette commande d’ennoblissement teint une autre référence ou un autre coloris que la ligne.' })
        return
      }
      const rows = await mpsPg()<{ id: number; numero: string | null; sst: number | null; lcc: number | null; don: number | null }[]>`
        SELECT idstock_ecru AS id, numero, idref_commande_affectation AS sst, idligne_commande_client AS lcc, idcommande_donation AS don
          FROM stock_ecru WHERE idstock_ecru = ANY(${reserver})`
      const consumed = await consumedEcruIds(reserver)
      const byId = new Map(rows.map((r) => [Number(r.id), r]))
      for (const id of reserver) {
        const r = byId.get(id)
        const nom = r?.numero?.trim() || `#${id}`
        if (!r || Number(r.sst) !== sstLineId) { res.status(400).json({ error: 'piece_hors_commande', message: `La pièce ${nom} n’est pas sur cette commande d’ennoblissement.` }); return }
        if ((Number(r.don) || 0) > 0) { res.status(409).json({ error: 'piece_donnee', message: `La pièce ${nom} est attachée à une commande de donation.` }); return }
        if (consumed.has(id)) { res.status(409).json({ ...ECRU_CONSUMED_ERROR, message: `La pièce ${nom} est déjà revenue en fini : réservez son rouleau dans l’onglet Affectation.` }); return }
        const lcc = Number(r.lcc) || 0
        if (lcc !== 0 && lcc !== ligneId) { res.status(409).json({ error: 'piece_reservee_ailleurs', message: `La pièce ${nom} est réservée à une autre commande.` }); return }
      }
    }
    await mpsPg().begin(async (trx) => {
      const tx = trx as unknown as ReturnType<typeof mpsPg> // postgres.js typing: TransactionSql loses its call signatures
      if (reserver.length > 0) {
        await tx`UPDATE stock_ecru SET idligne_commande_client = ${ligneId}
                  WHERE idstock_ecru = ANY(${reserver}) AND idref_commande_affectation = ${sstLineId}
                    AND (idligne_commande_client IS NULL OR idligne_commande_client = 0 OR idligne_commande_client = ${ligneId})`
      }
      if (liberer.length > 0) {
        await tx`UPDATE stock_ecru SET idligne_commande_client = 0
                  WHERE idstock_ecru = ANY(${liberer}) AND idref_commande_affectation = ${sstLineId}
                    AND idligne_commande_client = ${ligneId}`
      }
    })
    res.json(await fetchEnnoRollsPayload(ctx, sstLineId))
  } catch (err) {
    console.error('Error reserving ennoblissement pieces:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  CREATE ENNOBLISSEUR ORDER from a client fini line — the upstream
//  half of the Ennoblissement tab. List the tombé-de-métier (écru)
//  rolls available across every location for this line's écru ref, then
//  commission a NEW commande_sous_traitant whose single type=2 line dyes
//  this line's ref_fini/coloris. The chosen écru rolls are affected to the
//  new sst line (IDref_commande_affectation) and, when free, reserved to
//  this client line (IDligne_commande_client). Affect-only: roll location
//  (IDmagasin) is untouched — physical shipment is a separate step. Ports
//  the legacy "create dyeing order from the line" flow.
// ════════════════════════════════════════════════════════

interface AvailableEcruRoll extends RollLite {
  /** Visitage defects of the écru piece (defaut_qualite) — the red hover
   *  icon of the « Ennoblir » create-order dialog (#1282). */
  defects: DefautQualite[]
  reserved_elsewhere: boolean
  /** Already reserved to THIS client line (counted in affecte_total) — the
   *  create-order gauge must not add it a second time. */
  reserved_to_line: boolean
  /** The other client line a reserved_elsewhere piece is promised to, and whether it may still go on
   *  an order made from this line (lib/enno-autres-lignes.ts: same article, order validated). */
  reservee_a: { ligne_id: number; commande_id: number; numero: string; client_nom: string; raison: string | null } | null
  /** Where the piece is (0 = the factory) and whether that place is a dyer: the
   *  Ennoblissement tab's « Réserver » selector groups by it and offers
   *  « Réserver et ennoblir » on a dyer's group. */
  magasin_id: number
  magasin_ennoblisseur: boolean
}

/** type_sst per sous-traitant (2 = Ennoblisseur — memory project_type_sst_ids). */
async function resolveSousTraitantTypes(ids: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>()
  const u = Array.from(new Set(ids.filter((x) => x > 0)))
  if (u.length === 0) return out
  const rows = await query<{ IDsous_traitant: number; IDtype_sst: number | null }>(
    `SELECT IDsous_traitant, IDtype_sst FROM sous_traitant WHERE IDsous_traitant IN (${u.join(',')})`,
  )
  for (const r of rows) out.set(Number(r.IDsous_traitant), Number(r.IDtype_sst) || 0)
  return out
}

// The ennoblisseur dyes the NATURAL écru base only. A ref_ecru carries several
// colori_ecru: the undyed base ("ecru") plus color-knitted variants knitted from
// pre-dyed yarn (e.g. "Gris clair C5010") that physically can't be re-dyed to a
// target fini coloris. Legacy's "écru disponible" panel counts only the "ecru"
// base — so we must too (without this, ref 029A/MATEL showed 485 kg = all coloris
// instead of 256.30 kg = the ecru base). Returns the base colori_ecru ids for a
// ref (normally exactly one). Some refs name their base otherwise (« ecru/ecru »,
// « natural », « crudonata »): the base is then the one on the fini's fiche
// (lib/ecru-de-base.ts, LIVA #1469). Empty ⇒ neither is known, in which case
// callers fall back to the whole pool rather than hide everything.
async function naturalEcruColoriIds(ecruRefId: number, finiRefId: number): Promise<number[]> {
  if (ecruRefId <= 0) return []
  const [coloris, fiche] = await Promise.all([
    query<{ IDcolori_ecru: number; reference: string | null }>(
      `SELECT IDcolori_ecru, reference FROM colori_ecru WHERE IDref_ecru = ${ecruRefId}`,
    ),
    finiRefId > 0
      ? query<{ IDcolori_ecru: number | null }>(`SELECT IDcolori_ecru FROM ref_fini WHERE IDref_fini = ${finiRefId}`)
      : [],
  ])
  return colorisEcruDeBase(
    coloris.map((c) => ({ id: Number(c.IDcolori_ecru) || 0, reference: c.reference ?? '' })),
    Number(fiche[0]?.IDcolori_ecru) || 0,
  )
}

// Which colori_ecru can feed this client line's ennoblissement? Branches on
// ref_fini.avec_teinture (the coloris-catalog rule):
//  - Dyed finis (avec_teinture 1/2): only the natural "ecru" base — the dyer
//    needs undyed input (naturalEcruColoriIds above).
//  - Wash-only finis (avec_teinture 0): the line's IDColoris IS a colori_ecru
//    id — the fini is built from tombé de métier in that exact coloris (e.g.
//    040A gris8985 ← écru 040 gris8985), NOT from the "ecru" base. Without
//    this branch, a 040A/gris8985 line wrongly showed the 040/ecru pool.
//    Line without a coloris ⇒ empty (callers fall back to the whole pool).
async function ennoInputColoriIds(ecruRefId: number, avecTeinture: number, lineColoriId: number, finiRefId: number): Promise<number[]> {
  if (avecTeinture === 0) return lineColoriId > 0 ? [lineColoriId] : []
  return naturalEcruColoriIds(ecruRefId, finiRefId)
}

async function fetchEnnoAvailableRolls(ctx: ClientLineContext, magasinId = 0) {
  // The écru a fini line needs is ref_fini.IDref_ecru. Use the RAW rendement
  // (NOT rounded) so the Ml projection matches the legacy / supply table.
  const r = await query<{ IDref_ecru: number | null; rendement: number | null; avec_teinture: number | null }>(
    `SELECT IDref_ecru, rendement, avec_teinture FROM ref_fini WHERE IDref_fini = ${ctx.refId}`,
  )
  const ecruRefId = Number(r[0]?.IDref_ecru) || 0
  const rendement = Number(r[0]?.rendement) || 0
  const avecTeinture = Number(r[0]?.avec_teinture) || 0
  const base = {
    unite: ctx.unite,
    unite_label: uniteLabel(ctx.unite),
    dim: lineDim(ctx.unite) as 'metrage' | 'poids',
    rendement,
    rolls: [] as AvailableEcruRoll[],
  }
  if (ecruRefId <= 0) return base

  // Available = ETM écru of this ref, not yet affected to a dyer, not shipped
  // out, not reserved to a donation commande (IDcommande_donation), not already
  // consumed into a fini roll. Coloris restricted per avec_teinture (see
  // ennoInputColoriIds): natural "ecru" base for dyed finis, the line's own
  // colori_ecru for wash-only finis. We DO surface rolls reserved to another
  // client line (flagged reserved_elsewhere) so the user sees the whole base
  // pool — the create step guards the reservation. When magasinId>0 scope to
  // that location.
  const ecruColoris = await ennoInputColoriIds(ecruRefId, avecTeinture, ctx.coloriId, ctx.refId)
  const coloriFilter = ecruColoris.length > 0 ? ` AND IDcolori_ecru IN (${ecruColoris.join(',')})` : ''
  const magFilter = magasinId > 0 ? ` AND IDmagasin = ${magasinId}` : ''
  // Same orphan-roll exclusion as the by-location aggregate (fetchEnnoLocations) so the
  // selectable rolls match the counted poids: knitted on a TRM line or an external knitter's line.
  const rows = await query<any>(
    `SELECT IDstock_ecru, numero, lot, poids, metrage, IDcolori_ecru, IDmagasin,
            IDligne_commande_client, second_choix, observations
     FROM stock_ecru
     WHERE IDref_ecru = ${ecruRefId} AND IDsociete = 1${magFilter}${coloriFilter}
       AND ${ECRU_TRACABLE_SQL}
       AND (IDcommande_donation IS NULL OR IDcommande_donation = 0)
       AND (IDref_commande_affectation IS NULL OR IDref_commande_affectation = 0)
       AND (IDligne_expedition_ETM IS NULL OR IDligne_expedition_ETM = 0)
     ORDER BY date_saisie DESC, IDstock_ecru DESC`,
  )
  const ids = rows.map((x: any) => Number(x.IDstock_ecru)).filter((x: number) => x > 0)
  const consumed = await consumedEcruIds(ids)
  const kept = rows.filter((x: any) => !consumed.has(Number(x.IDstock_ecru)))
  const fixed = await fixEncoding(kept, 'stock_ecru', 'IDstock_ecru', ['numero', 'lot', 'observations'])
  const magNames = await resolveMagasinNames(fixed.map((x: any) => Number(x.IDmagasin)))
  const magTypes = await resolveSousTraitantTypes(fixed.map((x: any) => Number(x.IDmagasin) || 0))
  const colNames = await resolveEcruColoris(fixed.map((x: any) => Number(x.IDcolori_ecru)))
  const defectsByEcru = await fetchDefectsByEcru(fixed.map((x: any) => Number(x.IDstock_ecru) || 0))
  const lccOf = (x: any) => Number(x.IDligne_commande_client) || 0
  const autres = await chargerAutresLignes(
    fixed.map(lccOf).filter((l: number) => l > 0 && l !== ctx.ligneId),
    { ref: ctx.refId, coloris: ctx.coloriId },
  )
  base.rolls = fixed.map((x: any): AvailableEcruRoll => ({
    id: Number(x.IDstock_ecru),
    numero: x.numero ?? null,
    lot: x.lot ?? null,
    poids: Number(x.poids) || 0,
    metrage: Number(x.metrage) || 0,
    coloris_reference: colNames.get(Number(x.IDcolori_ecru)) ?? null,
    magasin_nom: magNames.get(Number(x.IDmagasin)) ?? null,
    second_choix: Number(x.second_choix) || 0,
    observations: x.observations ?? null,
    observation_sst: null,
    defects: defectsByEcru.get(Number(x.IDstock_ecru)) ?? [],
    etat_label: null,
    expedie: false,
    expediable: true,
    reserved_elsewhere:
      (Number(x.IDligne_commande_client) || 0) > 0 && Number(x.IDligne_commande_client) !== ctx.ligneId,
    reserved_to_line: Number(x.IDligne_commande_client) === ctx.ligneId,
    reservee_a: (() => {
      const a = autres.get(lccOf(x))
      return a ? { ligne_id: a.ligneId, commande_id: a.commandeId, numero: a.numero, client_nom: a.client_nom, raison: a.raison } : null
    })(),
    magasin_id: Number(x.IDmagasin) || 0,
    magasin_ennoblisseur: (Number(x.IDmagasin) || 0) > 0 && magTypes.get(Number(x.IDmagasin)) === 2,
  }))
  return base
}

commandesClientRouter.get('/:id/lignes/:ligneId/supply/ennoblissement/available-rolls', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'fini') { res.status(404).json({ error: 'Fini line not found' }); return }
    const magasinId = parseInt(String(req.query.magasin ?? '0'), 10) || 0
    res.json(await fetchEnnoAvailableRolls(ctx, magasinId))
  } catch (err) {
    console.error('Error fetching ennoblissement available rolls:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Matière écru of a fini line: the Ennoblissement tab's top zone (decision Vincent 2026-10-28) ──
// The écru pieces reserved to the line (stock_ecru.IDligne_commande_client), wherever they are — at
// the factory, at the knitter, already on a dyer order — plus the écru still to knit for it, against
// what the line still needs in écru once its fini rolls are counted (lib/besoin-stades.ts). The
// selector reserves free pieces (PUT), a piece is released one by one (DELETE). A piece already on a
// dyer order may only be reserved to a line of that order's article + coloris (LIVA #1261).

interface EcruReserve extends RollLite {
  magasin_id: number
  magasin_ennoblisseur: boolean
  /** the dyer order the piece is on, 0 = none yet */
  IDcommande_sous_traitant: number
  sst_nom: string | null
}

async function fetchMatiereEcru(ctx: ClientLineContext) {
  const r = await query<{ IDref_ecru: number | null; rendement: number | null }>(
    `SELECT IDref_ecru, rendement FROM ref_fini WHERE IDref_fini = ${ctx.refId}`,
  )
  const ecruRefId = Number(r[0]?.IDref_ecru) || 0
  const rendement = Number(r[0]?.rendement) || 0
  const dim = lineDim(ctx.unite)
  const [agg, rows] = await Promise.all([
    lineReservationAggregates([{ id: ctx.ligneId, typeKind: ctx.typeKind, refId: ctx.refId }]),
    query<any>(
      `SELECT IDstock_ecru, numero, lot, poids, metrage, IDcolori_ecru, IDmagasin, second_choix, observations,
              IDref_commande_affectation, IDcommande_donation
         FROM stock_ecru WHERE IDligne_commande_client = ${ctx.ligneId}
        ORDER BY date_saisie, IDstock_ecru`,
    ),
  ])
  const stades = stadesDeAgregat(ctx, agg.get(ctx.ligneId))
  // Same pieces as the gauge counts: never a donated one, never one already dyed.
  const vivantes = rows.filter((x: any) => (Number(x.IDcommande_donation) || 0) === 0)
  const consumed = await consumedEcruIds(vivantes.map((x: any) => Number(x.IDstock_ecru)))
  const fixed = await fixEncoding(liveEcruRolls(vivantes, consumed), 'stock_ecru', 'IDstock_ecru', ['numero', 'lot', 'observations'])
  const sstLines = [...new Set(fixed.map((x: any) => Number(x.IDref_commande_affectation) || 0).filter((x) => x > 0))]
  const commandeDeLigne = new Map<number, { cmd: number; sst: number }>()
  if (sstLines.length > 0) {
    const ls = await query<{ lid: number; cid: number; sstid: number }>(
      `SELECT lcs.IDligne_commande_sous_traitant AS lid, cst.IDcommande_sous_traitant AS cid, cst.IDsous_traitant AS sstid
         FROM ligne_commande_sous_traitant lcs
         JOIN commande_sous_traitant cst ON cst.IDcommande_sous_traitant = lcs.IDcommande_sous_traitant
        WHERE lcs.IDligne_commande_sous_traitant IN (${sstLines.join(',')})`,
    )
    for (const l of ls) commandeDeLigne.set(Number(l.lid), { cmd: Number(l.cid), sst: Number(l.sstid) })
  }
  const [magNames, colNames, magTypes] = await Promise.all([
    resolveMagasinNames([...fixed.map((x: any) => Number(x.IDmagasin) || 0), ...[...commandeDeLigne.values()].map((c) => c.sst)]),
    resolveEcruColoris(fixed.map((x: any) => Number(x.IDcolori_ecru))),
    resolveSousTraitantTypes(fixed.map((x: any) => Number(x.IDmagasin) || 0)),
  ])
  const pieces = fixed.map((x: any): EcruReserve => {
    const c = commandeDeLigne.get(Number(x.IDref_commande_affectation) || 0)
    const mag = Number(x.IDmagasin) || 0
    return {
      id: Number(x.IDstock_ecru),
      numero: x.numero ?? null,
      lot: x.lot ?? null,
      poids: Number(x.poids) || 0,
      metrage: Number(x.metrage) || 0,
      coloris_reference: colNames.get(Number(x.IDcolori_ecru)) ?? null,
      magasin_nom: mag > 0 ? (magNames.get(mag) ?? null) : 'Malterre',
      second_choix: Number(x.second_choix) || 0,
      observations: x.observations ?? null,
      observation_sst: null,
      etat_label: null,
      expedie: false,
      expediable: true,
      magasin_id: mag,
      // A piece reserved at a dyer and on no dyer order yet: the line can be dyed there.
      magasin_ennoblisseur: mag > 0 && magTypes.get(mag) === 2,
      IDcommande_sous_traitant: c?.cmd ?? 0,
      sst_nom: c ? (magNames.get(c.sst) ?? null) : null,
    }
  })
  return {
    applicable: ecruRefId > 0,
    unite_label: uniteLabel(ctx.unite),
    dim,
    rendement,
    ecru_ref_label: await resolveEcruRefLabel(ecruRefId),
    // In the line's unit: what the fini rolls cover, then the écru (pieces + still to knit).
    stades,
    pieces,
  }
}

commandesClientRouter.get('/:id/lignes/:ligneId/matiere/ecru', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'fini') { res.status(404).json({ error: 'Fini line not found' }); return }
    res.json(await fetchMatiereEcru(ctx))
  } catch (err) {
    console.error('Error fetching the line écru:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const reserverEcruBody = z.object({ stockIds: z.array(z.number().int().positive()).min(1) })

// Reserve écru pieces to the fini line, all or nothing: each must be this fini's écru base, ETM's,
// still écru, not shipped, not donated, free (or already this line's), and when it sits on a dyer
// order, that order must dye this line's article + coloris.
commandesClientRouter.put('/:id/lignes/:ligneId/matiere/ecru', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const parsed = reserverEcruBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'fini') { res.status(404).json({ error: 'Fini line not found' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    const ids = [...new Set(parsed.data.stockIds)]
    const ref = await query<{ IDref_ecru: number | null; avec_teinture: number | null }>(
      `SELECT IDref_ecru, avec_teinture FROM ref_fini WHERE IDref_fini = ${ctx.refId}`,
    )
    const ecruRefId = Number(ref[0]?.IDref_ecru) || 0
    if (ecruRefId <= 0) { res.status(400).json({ error: 'sans_ecru', message: "La référence finie n'a pas de tombé de métier." }); return }
    const coloris = await ennoInputColoriIds(ecruRefId, Number(ref[0]?.avec_teinture) || 0, ctx.coloriId, ctx.refId)
    const rows = await query<any>(
      `SELECT IDstock_ecru, numero, IDref_ecru, IDcolori_ecru, IDsociete, IDligne_commande_client, IDcommande_donation,
              IDref_commande_affectation, IDligne_expedition_ETM
         FROM stock_ecru WHERE IDstock_ecru IN (${ids.join(',')})`,
    )
    if (rows.length !== ids.length) { res.status(404).json({ error: 'introuvable', message: 'Une pièce sélectionnée est introuvable.' }); return }
    const consumed = await consumedEcruIds(ids)
    const dyeLines = [...new Set(rows.map((x: any) => Number(x.IDref_commande_affectation) || 0).filter((x) => x > 0))]
    const dyeKey = new Map<number, { ref: number; coloris: number }>()
    if (dyeLines.length > 0) {
      for (const d of await query<{ lid: number; IDreference: number | null; IDColoris: number | null }>(
        `SELECT IDligne_commande_sous_traitant AS lid, IDreference, IDColoris FROM ligne_commande_sous_traitant
          WHERE IDligne_commande_sous_traitant IN (${dyeLines.join(',')})`,
      )) dyeKey.set(Number(d.lid), { ref: Number(d.IDreference) || 0, coloris: Number(d.IDColoris) || 0 })
    }
    const refus = (code: string, message: string) => { res.status(409).json({ error: code, message }); return }
    for (const x of rows) {
      const nom = String(x.numero ?? x.IDstock_ecru).trim()
      if (Number(x.IDref_ecru) !== ecruRefId || (coloris.length > 0 && !coloris.includes(Number(x.IDcolori_ecru)))) {
        return refus('autre_ecru', `La pièce ${nom} n'est pas le tombé de métier de cette référence.`)
      }
      if (Number(x.IDsociete) !== 1) return refus('piece_trm', `La pièce ${nom} est encore à TRM : elle sera réservable une fois expédiée à Ets Malterre.`)
      if ((Number(x.IDcommande_donation) || 0) > 0) return refus('piece_donnee', `La pièce ${nom} est attachée à une commande de donation.`)
      if (consumed.has(Number(x.IDstock_ecru))) return refus(ECRU_CONSUMED_ERROR.error, ECRU_CONSUMED_ERROR.message)
      if ((Number(x.IDligne_expedition_ETM) || 0) > 0) return refus('piece_expediee', `La pièce ${nom} est expédiée.`)
      const lcc = Number(x.IDligne_commande_client) || 0
      if (lcc !== 0 && lcc !== ligneId) return refus('piece_reservee', `La pièce ${nom} est réservée à une autre ligne.`)
      const dye = dyeKey.get(Number(x.IDref_commande_affectation) || 0)
      if (dye && !reservationFitsDyeLine({ type: ctx.typeKind, ref: ctx.refId, coloris: ctx.coloriId, enEtude: ctx.enEtude }, dye)) {
        return refus(RESERVATION_MISFIT_ERROR, `La pièce ${nom} est sur une commande d’ennoblissement d’une autre référence ou d’un autre coloris.`)
      }
    }
    await query(
      `UPDATE stock_ecru SET IDligne_commande_client = ${ligneId}
        WHERE IDstock_ecru IN (${ids.join(',')}) AND (IDligne_commande_client IS NULL OR IDligne_commande_client = 0)`,
    )
    res.json(await fetchMatiereEcru(ctx))
  } catch (err) {
    console.error('Error reserving écru to the line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.delete('/:id/lignes/:ligneId/matiere/ecru/:stockId', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    const stockId = parseInt(req.params.stockId, 10)
    if (isNaN(commandeId) || isNaN(ligneId) || isNaN(stockId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'fini') { res.status(404).json({ error: 'Fini line not found' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    // A dyed piece is a fini roll now: its affectation moves on the Affectation tab.
    if ((await consumedEcruIds([stockId])).has(stockId)) { res.status(409).json(ECRU_CONSUMED_ERROR); return }
    await query(`UPDATE stock_ecru SET IDligne_commande_client = 0 WHERE IDstock_ecru = ${stockId} AND IDligne_commande_client = ${ligneId}`)
    res.json(await fetchMatiereEcru(ctx))
  } catch (err) {
    console.error('Error releasing écru from the line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Tombé-de-métier (écru) of this fini's écru ref, available and AGGREGATED by
// current location (sous-traitant magasin). Powers the legacy "029 - écru
// disponible" panel: rows grouped into "chez les ennoblisseurs" (IDtype_sst=2)
// vs "à l'usine" (other sous-traitants, e.g. tricoteurs/TRM). Factory-only
// rolls (IDmagasin=0) are excluded — only real sous-traitant locations show.
interface EnnoLocationRow {
  IDsous_traitant: number
  location_nom: string
  is_ennoblisseur: boolean
  group: 'ennoblisseur' | 'usine'
  nb_rolls: number
  poids: number
  metrage_potentiel: number
}

/** ref_ecru.reference for a single id (the écru "029" code), encoding-repaired. */
async function resolveEcruRefLabel(ecruRefId: number): Promise<string> {
  if (ecruRefId <= 0) return ''
  const rows = await query<{ IDref_ecru: number; reference: string | null }>(
    `SELECT IDref_ecru, reference FROM ref_ecru WHERE IDref_ecru = ${ecruRefId}`,
  )
  const fixed = await fixEncoding(rows, 'ref_ecru', 'IDref_ecru', ['reference'])
  return (fixed[0]?.reference ?? '').toString()
}

/** An écru piece that counts as available: traceable to a knitting order, TRM's or an external
 *  knitter's (LIVA #1411); legacy orphan rolls with neither stay out. */
const ECRU_TRACABLE_SQL = '(IDLigne_Commande_TRM > 0 OR IDref_commande_source > 0)'

async function fetchEnnoLocations(ctx: ClientLineContext) {
  const r = await query<{ IDref_ecru: number | null; rendement: number | null; avec_teinture: number | null }>(
    `SELECT IDref_ecru, rendement, avec_teinture FROM ref_fini WHERE IDref_fini = ${ctx.refId}`,
  )
  const ecruRefId = Number(r[0]?.IDref_ecru) || 0
  const rendement = Number(r[0]?.rendement) || 0
  const avecTeinture = Number(r[0]?.avec_teinture) || 0
  const ecruRefLabel = await resolveEcruRefLabel(ecruRefId)
  const base = {
    rendement,
    unite_label: uniteLabel(ctx.unite),
    ecru_ref_label: ecruRefLabel,
    // Coloris the pool is filtered on ("ecru", "gris8985", …) so the UI can
    // title the panel truthfully; '' when the pool is unfiltered.
    ecru_coloris_label: '',
    locations: [] as EnnoLocationRow[],
  }
  if (ecruRefId <= 0) return base

  // Coloris restriction per avec_teinture (see ennoInputColoriIds): dyed finis
  // count only the natural "ecru" base (color-knitted variants aren't dyeable —
  // the per-location totals match legacy); wash-only finis count the line's own
  // colori_ecru (their input tombé de métier is knitted in that coloris).
  const ecruColoris = await ennoInputColoriIds(ecruRefId, avecTeinture, ctx.coloriId, ctx.refId)
  if (ecruColoris.length > 0) {
    const names = await resolveEcruColoris(ecruColoris)
    base.ecru_coloris_label = Array.from(new Set(ecruColoris.map((id) => (names.get(id) ?? '').trim()).filter(Boolean))).join(', ')
  }
  const coloriFilter = ecruColoris.length > 0 ? ` AND IDcolori_ecru IN (${ecruColoris.join(',')})` : ''
  // No IDsociete/IDmagasin restriction: legacy's "écru disponible" panel spans the
  // Malterre companies. Écru at a sous-traitant magasin (IDmagasin>0) groups under
  // that location; écru still at the factory (IDmagasin=0) is "à l'usine", grouped
  // by its owning company — that's how the in-house knitter Tricotage Malterre
  // (IDsociete=2, IDmagasin=0) surfaces. IDsociete>0 drops legacy-invisible rows.
  // IDLigne_Commande_TRM>0: only écru traceable to a TRM knitting order counts —
  // legacy excludes orphan rolls (old / 2nd-choix scraps with no TRM line). This
  // is what splits TRM 233.30→198.90 while leaving MATEL 256.30 untouched (all its
  // rolls carry a TRM line); it is NOT a second_choix filter (MATEL's 256.30
  // includes a 2nd-choix roll, so second_choix=0 would wrongly drop it).
  // Since LIVA #1411 a roll received from an external knitter counts too (IDref_commande_source =
  // its knitting line, no TRM line): Chamatex ships straight to the dyer, the line must see it.
  // IDcommande_donation=0: rolls reserved to a donation commande client are
  // already spoken for — legacy never counts them as écru disponible (bug seen
  // on ref 040: 44.7 kg of donation rolls showed as available at the usine).
  const rows = await query<{ IDstock_ecru: number; IDmagasin: number | null; IDsociete: number | null; poids: number | null }>(
    `SELECT IDstock_ecru, IDmagasin, IDsociete, poids FROM stock_ecru
      WHERE IDref_ecru = ${ecruRefId} AND IDsociete > 0${coloriFilter}
        AND ${ECRU_TRACABLE_SQL}
        AND (IDcommande_donation IS NULL OR IDcommande_donation = 0)
        AND (IDref_commande_affectation IS NULL OR IDref_commande_affectation = 0)
        AND (IDligne_expedition_ETM IS NULL OR IDligne_expedition_ETM = 0)`,
  )
  const ids = rows.map((x) => Number(x.IDstock_ecru)).filter((x) => x > 0)
  const consumed = await consumedEcruIds(ids)
  // Key by magasin when at a sous-traitant, else by owning company (à l'usine).
  const agg = new Map<string, { magId: number; socId: number; nb: number; poids: number }>()
  for (const x of rows) {
    if (consumed.has(Number(x.IDstock_ecru))) continue
    const mag = Number(x.IDmagasin) || 0
    const soc = Number(x.IDsociete) || 0
    const key = mag > 0 ? `m${mag}` : `s${soc}`
    const a = agg.get(key) ?? { magId: mag, socId: soc, nb: 0, poids: 0 }
    a.nb += 1
    a.poids += Number(x.poids) || 0
    agg.set(key, a)
  }
  const cells = Array.from(agg.values())
  const magIds = cells.filter((a) => a.magId > 0).map((a) => a.magId)
  const socIds = cells.filter((a) => a.magId === 0).map((a) => a.socId)
  const [names, types, socNames] = await Promise.all([
    resolveMagasinNames(magIds),
    resolveSousTraitantTypes(magIds),
    resolveSocieteNames(socIds),
  ])
  base.locations = cells
    .map((a): EnnoLocationRow => {
      if (a.magId > 0) {
        const isEnno = types.get(a.magId) === 2
        return {
          IDsous_traitant: a.magId,
          location_nom: names.get(a.magId) ?? `#${a.magId}`,
          is_ennoblisseur: isEnno,
          group: isEnno ? 'ennoblisseur' : 'usine',
          nb_rolls: a.nb,
          poids: round2c(a.poids),
          metrage_potentiel: round2c(a.poids * rendement),
        }
      }
      // Factory écru (IDmagasin=0): "à l'usine", labelled by owning company. No
      // create button — you only commission a dyer that already holds the écru.
      // Synthetic negative id keeps the React key distinct from any real dyer.
      return {
        IDsous_traitant: -a.socId,
        location_nom: socNames.get(a.socId) ?? `Société #${a.socId}`,
        is_ennoblisseur: false,
        group: 'usine',
        nb_rolls: a.nb,
        poids: round2c(a.poids),
        metrage_potentiel: round2c(a.poids * rendement),
      }
    })
    // Ennoblisseur rows first (they bear the create button), then by name.
    .sort((x, y) => (x.is_ennoblisseur === y.is_ennoblisseur ? x.location_nom.localeCompare(y.location_nom) : x.is_ennoblisseur ? -1 : 1))
  return base
}

// ── Open-OF yarn debt per stock_fil lot ──────────────────
// Legacy "disponible" is NOT the raw lot stock: it subtracts the yarn still
// needed by OPEN ordres de fabrication drawing on the lot (asso_fil_of →
// ordre_fabrication.est_termine = 0): remaining écru to knit (OF.quantite −
// Σ stock_ecru produced) × pourcentage/100. Validated to the cent on
// commande 3686: coton 5736.53 − 2414.25 = 3322.29, élasthanne 568.75 −
// 261.10 = 307.65.
async function openOfPendingByLot(lotIdsIn: number[]): Promise<Map<number, number>> {
  const pendingByLot = new Map<number, number>()
  const lotIds = Array.from(new Set(lotIdsIn.filter((x) => x > 0)))
  if (lotIds.length === 0) return pendingByLot
  const assoOf = await query<{ IDstock_fil: number; IDordre_fabrication: number; pourcentage: number | null }>(
    `SELECT IDstock_fil, IDordre_fabrication, pourcentage FROM asso_fil_of
     WHERE IDstock_fil IN (${lotIds.join(',')}) AND IDordre_fabrication > 0`,
  )
  const ofIds = Array.from(new Set(assoOf.map((a) => Number(a.IDordre_fabrication)).filter((x) => x > 0)))
  if (ofIds.length === 0) return pendingByLot
  const openRows = await query<{ IDordre_fabrication: number; quantite: number | null; IDref_ecru: number | null }>(
    `SELECT IDordre_fabrication, quantite, IDref_ecru FROM ordre_fabrication
     WHERE IDordre_fabrication IN (${ofIds.join(',')}) AND est_termine = 0`,
  )
  const openQ = new Map(openRows.map((o) => [Number(o.IDordre_fabrication), Number(o.quantite) || 0]))
  // What an OF has left to knit is écru: the yarn it still draws is that ÷ (1 − freinte de tricotage).
  const ecruOf = new Map(openRows.map((o) => [Number(o.IDordre_fabrication), Number(o.IDref_ecru) || 0]))
  const freintes = await freintesTricotage([...ecruOf.values()])
  if (openQ.size === 0) return pendingByLot
  const prodRows = await query<{ ofid: number; kg: number | null }>(
    `SELECT IDordre_fabrication AS ofid, SUM(poids) AS kg FROM stock_ecru
     WHERE IDordre_fabrication IN (${Array.from(openQ.keys()).join(',')})
     GROUP BY IDordre_fabrication`,
  )
  const prodByOf = new Map(prodRows.map((r) => [Number(r.ofid), Number(r.kg) || 0]))
  for (const a of assoOf) {
    const ofid = Number(a.IDordre_fabrication)
    const q = openQ.get(ofid)
    if (q === undefined) continue
    const remaining = Math.max(0, q - (prodByOf.get(ofid) ?? 0))
    const lot = Number(a.IDstock_fil)
    const taux = freintes.get(ecruOf.get(ofid) ?? 0)?.taux ?? 0
    pendingByLot.set(lot, (pendingByLot.get(lot) ?? 0) + filPourEcru(remaining * ((Number(a.pourcentage) || 0) / 100), taux))
  }
  return pendingByLot
}

// ── Tricotage: "Stock de fil disponible" — yarn on hand usable to knit this
// line's écru (legacy right-hand panel of the Tricotage tab), net of the yarn
// still needed by open ordres de fabrication. Yarn is scoped
// by composition_ecru (which yarn ref + coloris the écru is knitted from),
// aggregated per holding location (stock_fil.IDMagasin → sous_traitant, e.g.
// "Tricotage Malterre"; 0 = à l'usine). Métrage potentiel per yarn bucket:
// the fabric its weight can produce — poids / (pourcentage/100) × rendement,
// with the same rendement the rest of the supply view uses (fini's for fini
// lines, écru's for écru lines).

interface StockFilYarnRow {
  IDref_fil: number
  IDcolori_fil: number
  reference: string
  coloris: string
  pourcentage: number
  poids: number
  metrage_potentiel: number
}
interface StockFilLocationRow {
  magasin_id: number
  magasin_nom: string
  /** True when the holding sous-traitant is a knitter (IDtype_sst=1) — those
   *  rows bear the per-location "Nouvelle commande" launcher in the UI. */
  is_tricoteur: boolean
  yarns: StockFilYarnRow[]
}

/** « ecru », « gris8985 »…: the coloris of the écru a line knits, as every tab of the line's drawer
 *  titles its panel (« 029 /ecru »). Several when the pool is not narrowed to one. */
async function libelleColorisEcru(ecruColoris: number[]): Promise<string> {
  const names = await resolveEcruColoris(ecruColoris)
  return Array.from(new Set(ecruColoris.map((id) => (names.get(id) ?? '').trim()).filter(Boolean))).join(', ')
}

async function fetchTricoStockFil(ctx: ClientLineContext) {
  const base = {
    rendement: 0,
    ecru_ref_label: '',
    ecru_coloris_label: '',
    locations: [] as StockFilLocationRow[],
  }
  if (ctx.kind === 'none' || ctx.refId <= 0) return base

  // Resolve the écru being knitted + the rendement used for Ml projections
  // (identical to fetchSupplyPayload so the two Tricotage sections agree).
  let ecruRefId = 0
  let rendement = 0
  let ecruColoris: number[] = []
  if (ctx.kind === 'fini') {
    const r = await query<{ IDref_ecru: number | null; rendement: number | null; avec_teinture: number | null }>(
      `SELECT IDref_ecru, rendement, avec_teinture FROM ref_fini WHERE IDref_fini = ${ctx.refId}`,
    )
    ecruRefId = Number(r[0]?.IDref_ecru) || 0
    rendement = Number(r[0]?.rendement) || 0
    const avecTeinture = Number(r[0]?.avec_teinture) || 0
    // Same coloris restriction as the écru-disponible pool: dyed finis knit the
    // natural "ecru" base; wash-only finis knit the line's own colori_ecru.
    if (ecruRefId > 0) ecruColoris = await ennoInputColoriIds(ecruRefId, avecTeinture, ctx.coloriId, ctx.refId)
  } else {
    ecruRefId = ctx.refId
    // A tombé de métier is knitted and sold by the kg: no rendement (ref_ecru.rendement retired
    // 2026-10-26) — except one sold by the metre (LIVA #1355), whose Ml line converts by its own.
    rendement = await loadRendementVenteEcru(ecruRefId)
    if (ctx.coloriId > 0) ecruColoris = [ctx.coloriId]
  }
  base.rendement = rendement
  if (ecruRefId <= 0) return base
  base.ecru_ref_label = await resolveEcruRefLabel(ecruRefId)
  base.ecru_coloris_label = await libelleColorisEcru(ecruColoris)

  // Composition pairs — which (yarn ref, yarn coloris, %) knit this écru.
  // Coloris-scoped first; if the scoped variant has no composition rows,
  // fall back to every variant of the écru (composition data is sparse).
  const pairQuery = (coloriIn: string) => query<{ IDref_fil: number; IDcolori_fil: number; pourcentage: number | null }>(
    `SELECT DISTINCT IDref_fil, IDcolori_fil, pourcentage FROM composition_ecru
     WHERE IDref_ecru = ${ecruRefId}${coloriIn} AND IDref_fil > 0`,
  )
  let pairRows = ecruColoris.length > 0
    ? await pairQuery(` AND IDcolori_ecru IN (${ecruColoris.join(',')})`)
    : await pairQuery('')
  if (pairRows.length === 0 && ecruColoris.length > 0) pairRows = await pairQuery('')
  const pairs = pairRows
    .map((p) => ({ IDref_fil: Number(p.IDref_fil) || 0, IDcolori_fil: Number(p.IDcolori_fil) || 0, pourcentage: Number(p.pourcentage) || 0 }))
    .filter((p) => p.IDref_fil > 0 && p.pourcentage > 0)
  if (pairs.length === 0) return base
  const pctByPair = new Map<string, number>()
  for (const p of pairs) {
    const k = `${p.IDref_fil}:${p.IDcolori_fil}`
    if (!pctByPair.has(k)) pctByPair.set(k, p.pourcentage)
  }

  // On-hand yarn lots matching the composition (stock > 0 = active lots,
  // same filter as the sst tricoteur "Stock fil" tab).
  const pairClause = Array.from(pctByPair.keys())
    .map((k) => { const [rf, cf] = k.split(':'); return `(IDref_fil = ${rf} AND IDcolori_fil = ${cf})` })
    .join(' OR ')
  const lots = await query<{ IDstock_fil: number; IDref_fil: number; IDcolori_fil: number; IDMagasin: number | null; stock: number | null }>(
    `SELECT IDstock_fil, IDref_fil, IDcolori_fil, IDMagasin, stock FROM stock_fil
     WHERE (${pairClause}) AND stock > 0 AND ${filEtmSql()}`,
  )

  const pendingByLot = await openOfPendingByLot(lots.map((l) => Number(l.IDstock_fil)))

  // Aggregate per (location, yarn ref, yarn coloris), net of open-OF needs.
  const agg = new Map<string, { magId: number; refFil: number; coloriFil: number; poids: number }>()
  for (const l of lots) {
    const magId = Number(l.IDMagasin) || 0
    const key = `${magId}|${Number(l.IDref_fil)}:${Number(l.IDcolori_fil)}`
    const a = agg.get(key) ?? { magId, refFil: Number(l.IDref_fil), coloriFil: Number(l.IDcolori_fil), poids: 0 }
    a.poids += (Number(l.stock) || 0) - (pendingByLot.get(Number(l.IDstock_fil)) ?? 0)
    agg.set(key, a)
  }
  const cells = Array.from(agg.values())

  // Composition pairs with NO on-hand lot anywhere still get a row — the
  // user must see at a glance which yarn of the composition is missing
  // (e.g. 180102's coton/ecru 45% with every lot depleted). They group
  // under a synthetic "Sans stock" location (magasin_id = -1, sorted last).
  const stockedPairs = new Set(cells.map((c) => `${c.refFil}:${c.coloriFil}`))
  for (const k of pctByPair.keys()) {
    if (stockedPairs.has(k)) continue
    const [rf, cf] = k.split(':')
    cells.push({ magId: -1, refFil: Number(rf), coloriFil: Number(cf), poids: 0 })
  }

  // Display names — flat batched lookups (no JOIN+CONVERT).
  const refFilIds = Array.from(new Set(cells.map((c) => c.refFil)))
  const coloriFilIds = Array.from(new Set(cells.map((c) => c.coloriFil).filter((x) => x > 0)))
  const magIds = cells.map((c) => c.magId).filter((x) => x > 0)
  const refFilNames = new Map<number, string>()
  if (refFilIds.length > 0) {
    const r = await query<{ IDref_fil: number; reference: string | null }>(
      `SELECT IDref_fil, reference FROM ref_fil WHERE IDref_fil IN (${refFilIds.join(',')})`,
    )
    for (const row of await fixEncoding(r, 'ref_fil', 'IDref_fil', ['reference']))
      refFilNames.set(Number(row.IDref_fil), (row.reference ?? '').toString().trim())
  }
  const coloriFilNames = new Map<number, string>()
  if (coloriFilIds.length > 0) {
    const r = await query<{ IDcolori_fil: number; reference: string | null }>(
      `SELECT IDcolori_fil, reference FROM colori_fil WHERE IDcolori_fil IN (${coloriFilIds.join(',')})`,
    )
    for (const row of await fixEncoding(r, 'colori_fil', 'IDcolori_fil', ['reference']))
      coloriFilNames.set(Number(row.IDcolori_fil), (row.reference ?? '').toString().trim())
  }
  const [magNames, magTypes] = await Promise.all([
    resolveMagasinNames(magIds),
    resolveSousTraitantTypes(magIds),
  ])

  // Group per location, ennoblisseur-style ordering (name asc, usine last).
  const byLocation = new Map<number, StockFilLocationRow>()
  for (const c of cells) {
    const loc = byLocation.get(c.magId) ?? {
      magasin_id: c.magId,
      magasin_nom: c.magId > 0 ? (magNames.get(c.magId) ?? `#${c.magId}`) : c.magId === 0 ? "À l'usine" : 'Sans stock',
      is_tricoteur: c.magId > 0 && magTypes.get(c.magId) === 1,
      yarns: [],
    }
    const pct = pctByPair.get(`${c.refFil}:${c.coloriFil}`) ?? 0
    loc.yarns.push({
      IDref_fil: c.refFil,
      IDcolori_fil: c.coloriFil,
      reference: refFilNames.get(c.refFil) ?? `#${c.refFil}`,
      coloris: coloriFilNames.get(c.coloriFil) ?? '',
      pourcentage: pct,
      poids: round2c(c.poids),
      metrage_potentiel: pct > 0 ? round2c((c.poids / (pct / 100)) * rendement) : 0,
    })
    byLocation.set(c.magId, loc)
  }
  // Order: sous-traitant locations by name, then "À l'usine", then "Sans stock".
  const locRank = (l: StockFilLocationRow) => (l.magasin_id > 0 ? 0 : l.magasin_id === 0 ? 1 : 2)
  base.locations = Array.from(byLocation.values())
    .sort((a, b) => (locRank(a) !== locRank(b) ? locRank(a) - locRank(b) : a.magasin_nom.localeCompare(b.magasin_nom)))
  for (const loc of base.locations) loc.yarns.sort((a, b) => a.reference.localeCompare(b.reference))
  return base
}

commandesClientRouter.get('/:id/lignes/:ligneId/supply/tricotage/stock-fil', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    res.json(await fetchTricoStockFil(ctx))
  } catch (err) {
    console.error('Error fetching tricotage stock fil:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Tricotage: create a TRM knit order from the client line ──
// Mirrors the legacy "Commande de Tricotage Malterre" modal opened from the
// Tricotage tab: two weight inputs (kg affected to this client commande + kg
// for the ETM general stock) make one tricoteur line at the sister-company
// knitter. On Valider legacy writes: commande_sous_traitant + line (validated
// on cst 8582), an affectation_cmd_tricotage row for the affected part, and
// one asso_fil_lignecmdsst yarn reservation per composition yarn against the
// TRM lot (validated on lines 8558/8464: quantite = total × pourcentage).

/** Écru ref + rendement + écru-coloris restriction for a client line —
 *  identical resolution to fetchSupplyPayload / fetchTricoStockFil. */
async function resolveTricoEcru(ctx: ClientLineContext): Promise<{ ecruRefId: number; rendement: number; ecruColoris: number[] }> {
  let ecruRefId = 0
  let rendement = 0
  let ecruColoris: number[] = []
  if (ctx.kind === 'fini') {
    const r = await query<{ IDref_ecru: number | null; rendement: number | null; avec_teinture: number | null }>(
      `SELECT IDref_ecru, rendement, avec_teinture FROM ref_fini WHERE IDref_fini = ${ctx.refId}`,
    )
    ecruRefId = Number(r[0]?.IDref_ecru) || 0
    rendement = Number(r[0]?.rendement) || 0
    const avecTeinture = Number(r[0]?.avec_teinture) || 0
    if (ecruRefId > 0) ecruColoris = await ennoInputColoriIds(ecruRefId, avecTeinture, ctx.coloriId, ctx.refId)
  } else if (ctx.kind === 'ecru') {
    ecruRefId = ctx.refId
    // A tombé de métier is knitted and sold by the kg: no rendement (ref_ecru.rendement retired
    // 2026-10-26) — except one sold by the metre (LIVA #1355), whose Ml line converts by its own.
    rendement = await loadRendementVenteEcru(ecruRefId)
    if (ctx.coloriId > 0) ecruColoris = [ctx.coloriId]
  }
  return { ecruRefId, rendement, ecruColoris }
}

/** Composition pairs (yarn ref, coloris, %) for an écru — coloris-scoped with
 *  fallback to all variants, same rule as fetchTricoStockFil. */
async function tricoCompositionPairs(ecruRefId: number, ecruColoris: number[]) {
  const pairQuery = (coloriIn: string) => query<{ IDref_fil: number; IDcolori_fil: number; pourcentage: number | null }>(
    `SELECT DISTINCT IDref_fil, IDcolori_fil, pourcentage FROM composition_ecru
     WHERE IDref_ecru = ${ecruRefId}${coloriIn} AND IDref_fil > 0`,
  )
  let pairRows = ecruColoris.length > 0
    ? await pairQuery(` AND IDcolori_ecru IN (${ecruColoris.join(',')})`)
    : await pairQuery('')
  if (pairRows.length === 0 && ecruColoris.length > 0) pairRows = await pairQuery('')
  return pairRows
    .map((p) => ({ IDref_fil: Number(p.IDref_fil) || 0, IDcolori_fil: Number(p.IDcolori_fil) || 0, pourcentage: Number(p.pourcentage) || 0 }))
    .filter((p) => p.IDref_fil > 0 && p.pourcentage > 0)
}

/** Fournisseur name per ref_fil_commande line id (batched flat lookups:
 *  ref_fil_commande → commande_fil → fournisseur, accents repaired). */
async function fournisseurByRfc(rfcIds: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const ids = Array.from(new Set(rfcIds.filter((x) => x > 0)))
  if (ids.length === 0) return out
  const rfc = await query<{ IDref_fil_commande: number; IDcommande_fil: number }>(
    `SELECT IDref_fil_commande, IDcommande_fil FROM ref_fil_commande WHERE IDref_fil_commande IN (${ids.join(',')})`,
  )
  const cmdIds = Array.from(new Set(rfc.map((r) => Number(r.IDcommande_fil)).filter((x) => x > 0)))
  if (cmdIds.length === 0) return out
  const cmds = await query<{ IDcommande_fil: number; IDfournisseur: number }>(
    `SELECT IDcommande_fil, IDfournisseur FROM commande_fil WHERE IDcommande_fil IN (${cmdIds.join(',')})`,
  )
  const frsIds = Array.from(new Set(cmds.map((c) => Number(c.IDfournisseur)).filter((x) => x > 0)))
  const frsNames = new Map<number, string>()
  if (frsIds.length > 0) {
    const rows = await query<{ IDfournisseur: number; nom: string | null }>(
      `SELECT IDfournisseur, nom FROM fournisseur WHERE IDfournisseur IN (${frsIds.join(',')})`,
    )
    for (const r of await fixEncoding(rows, 'fournisseur', 'IDfournisseur', ['nom']))
      frsNames.set(Number(r.IDfournisseur), ((r as any).nom ?? '').toString().trim())
  }
  const frsByCmd = new Map(cmds.map((c) => [Number(c.IDcommande_fil), frsNames.get(Number(c.IDfournisseur)) ?? '']))
  for (const r of rfc) out.set(Number(r.IDref_fil_commande), frsByCmd.get(Number(r.IDcommande_fil)) ?? '')
  return out
}

/** The other client lines a knitting order launched from `ligneId` may knit for too (LIVA #1398,
 *  lib/trico-autres-lignes.ts): every line holding, in stock at this knitter, yarn of the recipe and
 *  knitting the same écru + coloris. A line that knits something else with the same yarn is left out:
 *  it is not this order's to carry. `lots` = the knitter's lots of the recipe (lotsLibres). */
async function autresLignesTricot(p: {
  commandeId: number; ligneId: number
  ecruRefId: number; ecruColoris: number[]
  paires: readonly PaireFil[]; freinte: number
  lots: readonly LotLibre[]
}): Promise<AutreLigneTricot[]> {
  const lotIds = p.lots.map((l) => l.id)
  if (lotIds.length === 0 || !(p.ecruRefId > 0)) return []
  const resas = await mpsPg()<{ lot: number; ligne: number; kg: number }[]>`
    SELECT idstock_fil AS lot, idligne_commande_client AS ligne, SUM(quantite)::float8 AS kg
      FROM reservation_fil
     WHERE idstock_fil = ANY(${lotIds}) AND liberee_le IS NULL AND idasso_fil_lignecmdsst = 0
       AND idligne_commande_client <> ${p.ligneId}
     GROUP BY idstock_fil, idligne_commande_client`
  const ids = [...new Set(resas.map((r) => Number(r.ligne)).filter((x) => x > 0))]
  if (ids.length === 0) return []
  // IDcolori is lowercase on ligne_commande_client (not IDColoris); TYPE is reserved.
  const lines = await query<any>(
    `SELECT IDligne_commande_client AS lid, IDcommande_client AS cid, TYPE AS type_kind, IDreference, IDcolori, IDetude_col AS etude_id, unite, quantite, date_livraison AS dl
       FROM ligne_commande_client WHERE IDligne_commande_client IN (${ids.join(',')})`,
  )
  const coloris0 = p.ecruColoris[0] ?? 0
  const memes: { l: any; lid: number; cid: number }[] = []
  for (const l of lines) {
    const typeKind = Number(l.type_kind) || 0
    const ctx: ClientLineContext = {
      commandeId: Number(l.cid) || 0, ligneId: Number(l.lid) || 0, typeKind, kind: lineStockKind(typeKind),
      refId: Number(l.IDreference) || 0, coloriId: Number(l.IDcolori) || 0, enEtude: (Number(l.etude_id) || 0) > 0,
      unite: Number(l.unite) || 0, quantite: Number(l.quantite) || 0,
    }
    if (ctx.kind === 'none') continue
    const e = await resolveTricoEcru(ctx)
    const coloris = e.ecruColoris.includes(coloris0) ? coloris0 : (e.ecruColoris[0] ?? 0)
    if (memeTricot({ ecru: p.ecruRefId, coloris: coloris0 }, { ecru: e.ecruRefId, coloris })) memes.push({ l, lid: ctx.ligneId, cid: ctx.commandeId })
  }
  if (memes.length === 0) return []
  const cmdIds = [...new Set(memes.map((m) => m.cid))]
  const lids = memes.map((m) => m.lid)
  const [cmds, enPrep, { clientByLcc }, articles, noms] = await Promise.all([
    query<{ IDcommande_client: number; numero: unknown; est_soldee: number | null }>(
      `SELECT IDcommande_client, numero, est_soldee FROM commande_client WHERE IDcommande_client IN (${cmdIds.join(',')})`,
    ),
    commandesEnPreparation(cmdIds),
    reservationsClient(lids),
    articlesDesLignesClient(lids),
    nomsFils(p.paires),
  ])
  const cmdById = new Map(cmds.map((c) => [Number(c.IDcommande_client), c]))
  return memes.map(({ l, lid, cid }): AutreLigneTricot => {
    const mes = resas.filter((r) => Number(r.ligne) === lid)
    const kgLot = new Map(mes.map((r) => [Number(r.lot), round2c(Number(r.kg) || 0)]))
    // The line's yarn at this knitter, as lots the pure rules read (`reserveLigne` = its kg).
    const sesLots = p.lots.map((x) => ({ ...x, reserveLigne: kgLot.get(x.id) ?? 0 }))
    const manquants = p.paires
      .filter((x) => x.pourcentage > 0 && !sesLots.some((y) => y.refFil === x.refFil && y.coloriFil === x.coloriFil && y.reserveLigne > 0))
      .map((x) => noms.get(`${x.refFil}:${x.coloriFil}`) ?? `fil ${x.refFil}`)
    const cmd = cmdById.get(cid)
    return {
      ligneId: lid,
      commandeId: cid,
      numero: String(cmd?.numero ?? '').trim() || '?',
      client_nom: clientByLcc.get(lid) ?? '',
      article: articles.get(lid) ?? '',
      delai: String(l.dl ?? '').replace(/\D/g, '').slice(0, 8),
      ecru_kg: ecruCouvertParReservation({ paires: p.paires, lots: sesLots, freinte: p.freinte }),
      lots: [...kgLot].map(([id, kg]) => ({ id, kg })),
      meme_commande: cid === p.commandeId,
      raison: raisonRefusTricot({ memeEcru: true, enPreparation: enPrep.has(cid), soldee: Number(cmd?.est_soldee) === 1, manquants }),
    }
  }).sort(ordreAutresLignes)
}

commandesClientRouter.get('/:id/lignes/:ligneId/supply/tricotage/new-order-context', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    // Which knitter's stock the dialog shows (yarn can sit at several
    // tricoteurs) — defaults to the sister company.
    const magasin = parseInt(String(req.query.magasin ?? ''), 10) || TRICOTAGE_MALTERRE_ID
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }

    const { ecruRefId, rendement, ecruColoris } = await resolveTricoEcru(ctx)
    if (ecruRefId <= 0) { res.json({ applicable: false }); return }

    const [ecruLabel, coloriNames, pairs, freinte] = await Promise.all([
      resolveEcruRefLabel(ecruRefId),
      resolveEcruColoris(ecruColoris),
      tricoCompositionPairs(ecruRefId, ecruColoris),
      freinteTricotage(ecruRefId),
    ])

    // On-hand lots at the chosen knitter with what is free on each (lib/lancement-tricotage.ts):
    // the dialog picks among them, nothing leaves without its yarn. + open yarn purchase orders
    // (etat=0), for information only — yarn on order never launches.
    const yarns: any[] = []
    if (pairs.length > 0) {
      const pairClause = pairs.map((p) => `(IDref_fil = ${p.IDref_fil} AND IDcolori_fil = ${p.IDcolori_fil})`).join(' OR ')
      const [fils, pending] = await Promise.all([
        filsALancer({
          magasin, ligneClient: ligneId, freinte: freinte.taux,
          paires: pairs.map((p) => ({ refFil: p.IDref_fil, coloriFil: p.IDcolori_fil, pourcentage: p.pourcentage })),
        }),
        query<{ IDref_fil_commande: number; IDref_fil: number; IDcolori_fil: number; quantite: number | null; date_livraison: string | null }>(
          `SELECT IDref_fil_commande, IDref_fil, IDcolori_fil, quantite, date_livraison FROM ref_fil_commande
           WHERE (${pairClause}) AND etat = 0`,
        ),
      ])
      const frsNames = await fournisseurByRfc(pending.map((p) => Number(p.IDref_fil_commande)))
      for (const f of fils) {
        // yarn kg → the écru it makes (freinte de tricotage) → Ml through the fini's rendement.
        const mlOf = (kg: number) => (f.pourcentage > 0 ? round2c(ecruPourFil(kg / (f.pourcentage / 100), freinte.taux) * rendement) : 0)
        yarns.push({
          ...f,
          stock: f.stock.map((l) => ({ ...l, metrage: mlOf(l.poids) })),
          pending: pending
            .filter((o) => Number(o.IDref_fil) === f.IDref_fil && Number(o.IDcolori_fil) === f.IDcolori_fil)
            .map((o) => ({
              id: Number(o.IDref_fil_commande),
              date_livraison: o.date_livraison ?? null,
              fournisseur: frsNames.get(Number(o.IDref_fil_commande)) ?? '',
              poids: round2c(Number(o.quantite) || 0),
              metrage: mlOf(Number(o.quantite) || 0),
            })),
        })
      }
    }

    // The other client lines this order may knit for too (LIVA #1398): same écru, their yarn reserved here.
    const paires = pairs.map((p) => ({ refFil: p.IDref_fil, coloriFil: p.IDcolori_fil, pourcentage: p.pourcentage }))
    const autres_lignes = paires.length === 0 ? [] : await autresLignesTricot({
      commandeId, ligneId, ecruRefId, ecruColoris, paires, freinte: freinte.taux,
      lots: await lotsLibres({ magasin, paires, ligneClient: ligneId }),
    })

    res.json({
      applicable: true,
      ecru_ref_label: ecruLabel,
      ecru_coloris_label: coloriNames.get(ecruColoris[0] ?? 0) ?? '',
      rendement,
      freinte_tricotage: { taux: freinte.taux, origine: origineFreinte(freinte) },
      yarns,
      autres_lignes,
    })
  } catch (err) {
    console.error('Error fetching tricotage new-order context:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const tricoOrderBody = z.object({
  // The knitter — any tricoteur location from the stock-fil panel; defaults
  // to the sister company for backward compatibility.
  IDsous_traitant: z.number().int().positive().default(TRICOTAGE_MALTERRE_ID),
  // Kg allocated to THIS client commande — legacy allows negative adjustments.
  poids_affecte: z.number().finite().default(0),
  // Kg knitted for the ETM general stock — never negative.
  poids_stock: z.number().finite().min(0).default(0),
  date_commande: z.string().optional(),
  // The order goes out « en urgence » (lib/urgence-sst.ts): the date wished. Absent = no date is asked,
  // the knitter gives its délai (Attente_Delai) — never a « date demandée » by default.
  urgence: z.object({
    date_souhaitee: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    note: z.string().max(1000).optional(),
  }).optional(),
  // The yarn lots the order goes out with (stock_fil ids at the knitter) — every yarn of the
  // composition must be covered (lib/lancement-tricotage.ts).
  lots: z.array(z.number().int().positive()).default([]),
  // The other client lines the order knits for too, with the yarn reserved to each at this knitter
  // (LIVA #1398, lib/trico-autres-lignes.ts). Their kg are the server's: what that yarn makes.
  autres_lignes: z.array(z.number().int().positive()).max(30).default([]),
})

commandesClientRouter.post('/:id/lignes/:ligneId/supply/tricotage/orders', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (await refuseSiEnPreparation(res, commandeId, 'de lancer le tricotage')) return
    const parsed = tricoOrderBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const d = parsed.data
    if (!(round2c(d.poids_affecte + d.poids_stock) > 0)) { res.status(400).json({ error: 'Total weight must be positive' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind === 'none') { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return

    const { ecruRefId, ecruColoris } = await resolveTricoEcru(ctx)
    if (ecruRefId <= 0) { res.status(400).json({ error: 'Line has no écru ref to knit' }); return }
    // A knit order names its coloris (LIVA #1215) — it decides the yarns.
    if (!((ecruColoris[0] ?? 0) > 0)) {
      res.status(400).json({ error: 'coloris_requis', message: "La ligne n'a pas de coloris : choisissez-en un avant de lancer le tricotage." })
      return
    }

    // Only actual knitters take knitting orders (defensive against a stale
    // client passing a dyer's magasin id).
    const sstTypes = await resolveSousTraitantTypes([d.IDsous_traitant])
    if (sstTypes.get(d.IDsous_traitant) !== 1) {
      res.status(400).json({ error: 'Sous-traitant is not a tricoteur' })
      return
    }

    // The order goes out with its yarn or not at all: plan the asso rows from the chosen lots
    // BEFORE writing anything (lib/lancement-tricotage.ts).
    const pairs = await tricoCompositionPairs(ecruRefId, ecruColoris)
    const paires = pairs.map((p) => ({ refFil: p.IDref_fil, coloriFil: p.IDcolori_fil, pourcentage: p.pourcentage }))
    const freinte = (await freinteTricotage(ecruRefId)).taux
    const jointes = [...new Set(d.autres_lignes)].filter((x) => x !== ligneId)
    // `lots`: reserveLigne = the launching line's own yarn; what the joining lines hold comes beside.
    const lots = await lotsLibres({ magasin: d.IDsous_traitant, paires, ligneClient: ligneId, lignesJointes: jointes })
    // One order for several client lines (LIVA #1398): each joining line must be able to launch
    // itself (same knit, order validated, all its yarn here); its part is what its yarn makes.
    let partsJointes = 0
    if (jointes.length > 0) {
      const candidates = await autresLignesTricot({
        commandeId, ligneId, ecruRefId, ecruColoris, paires, freinte,
        lots: await lotsLibres({ magasin: d.IDsous_traitant, paires, ligneClient: ligneId }),
      })
      for (const id of jointes) {
        const c = candidates.find((x) => x.ligneId === id)
        if (!c || c.raison || !(c.ecru_kg > 0)) {
          res.status(409).json({
            error: 'ligne_non_joignable',
            message: c
              ? `La commande ${c.numero}${c.article ? ` (${c.article})` : ''} ne peut pas partir sur cette commande de tricotage : ${c.raison ?? 'aucun fil réservé chez ce tricoteur'}.`
              : "Une des lignes cochées n'a plus de fil réservé chez ce tricoteur : rouvrez le lancement.",
          })
          return
        }
        partsJointes += c.ecru_kg
      }
    }
    const total = round2c(d.poids_affecte + d.poids_stock + partsJointes)
    // Reserving and ordering are two gestures (decision Vincent 2026-10-28): from the line, an order
    // knits the line's part with the yarn reserved to it at this knitter, never with free yarn; only
    // what is knitted on top « pour le stock » may take free lots. No reserved matter, no order.
    if (!(d.poids_affecte > 0)) {
      res.status(409).json({ error: 'sans_matiere_reservee', message: 'Une commande lancée depuis la ligne tricote pour la ligne, avec le fil qui lui est réservé. Pour du stock seul, passez par Sous-traitants › Tricotage.' })
      return
    }
    const nonReserve = filNonReserve({ affecteKg: d.poids_affecte, paires, lots, freinte })
    if (nonReserve.length > 0) {
      const noms = await nomsFils(paires)
      const fmt = (x: number) => x.toLocaleString('fr-FR', { maximumFractionDigits: 1 })
      res.status(409).json({
        error: 'fil_non_reserve',
        message: `Le fil réservé à la ligne chez ce tricoteur ne couvre pas sa part : ${nonReserve
          .map((m) => `${noms.get(`${m.refFil}:${m.coloriFil}`) ?? `fil ${m.refFil}`} : ${fmt(m.couvert)} kg réservés sur ${fmt(m.besoin)} kg`)
          .join(' ; ')}. Réservez d'abord le fil (onglet Fil ou Tricotage).`,
      })
      return
    }
    // From the line: every kg reserved to it goes to the knitter, safety margin included (planLancement).
    const plan = planLancement({ totalKg: total, paires, choisis: d.lots, freinte, lots: avecLignesJointes(lots, jointes), emporterReserve: true })
    if (!plan.ok) {
      const noms = await nomsFils(paires)
      res.status(409).json({
        error: 'fil_non_couvert',
        message: paires.length === 0
          ? "La composition de l'écru n'a pas de fil : complétez-la avant de lancer le tricotage."
          : messageFilNonCouvert(plan, (rf, cf) => noms.get(`${rf}:${cf}`) ?? `fil ${rf}`),
        manques: plan.manques,
      })
      return
    }

    const created = await createKnitOrder({
      sstId: d.IDsous_traitant,
      ecruRefId,
      coloriEcruId: ecruColoris[0] ?? 0,
      quantiteKg: total,
      dateCommande: d.date_commande,
      ...(d.urgence && req.userId !== undefined
        ? { urgence: { dateSouhaitee: d.urgence.date_souhaitee, note: d.urgence.note, par: { id: req.userId, nom: await nomUtilisateur(req.userId) } } }
        : {}),
    })

    // The line's share of the order is the yarn reserved to it that the order takes, just below
    // (lib/parts-tricotage.ts, 2026-11-13): nothing is typed on the order. Knitted wholly for the line,
    // its yarn covers the order and it takes every piece (« couvreTout »).
    // One asso row per lot taken; the line's reservations on those lots go to the order.
    await ecrireAffectation({ sstLine: created.IDligne_commande_sous_traitant, ligneClient: ligneId, autresLignes: jointes, entrees: plan.entrees })
    // The knitting is launched: a launch date that held it is over (lib/lancement-ligne.ts), for
    // every line the order knits for.
    const par = req.userId ? await nomUtilisateur(req.userId) : null
    for (const id of [ligneId, ...jointes]) await leverAuLancement({ ligneId: id, etape: 'tricotage', parId: req.userId ?? 0, par })

    res.status(201).json({ ok: true, ...created })
  } catch (err) {
    console.error('Error creating tricotage order from client line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const tricoAffectationBody = z.object({
  // Kg of this knitting order allocated to THIS client line. Legacy allows
  // negative adjustments, so no lower bound — only the over-allocation guard.
  poids_affecte: z.number().finite(),
  // « Toute la commande » (every knitted piece goes to the line) vs « Quantité exacte » (the line
  // takes its kg, the rest goes to stock) — lib/repartition-tricotage.ts. Absent = exact.
  toute_commande: z.boolean().optional(),
  // An order knitting OUR yarn: the person saw which other client line gives up part of its share.
  arbitrage: z.boolean().optional(),
  // An order knitting OUR yarn: nothing is written, the answer says what the choice takes.
  apercu: z.boolean().optional(),
})

// Adjust the affectation_cmd_tricotage allocation of one tricoteur line to
// this client line (row click on the Tricotage tab — the knitting counterpart
// of the ennoblissement roll-transfer modal). Replaces the (sst line, client
// line) allocation with the given value; 0 clears it.
commandesClientRouter.put('/:id/lignes/:ligneId/supply/tricotage/:sstLineId/affectation', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    const sstLineId = parseInt(req.params.sstLineId, 10)
    if (isNaN(commandeId) || isNaN(ligneId) || isNaN(sstLineId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const parsed = tricoAffectationBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    let value = parsed.data.poids_affecte
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind === 'none') { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return

    const lcs = await query<{ quantite: number | null; type_kind: number | null; ecru: number | null; coloris: number | null; cid: number | null }>(
      `SELECT quantite, type AS type_kind, IDreference AS ecru, IDColoris AS coloris, IDcommande_sous_traitant AS cid
         FROM ligne_commande_sous_traitant WHERE IDligne_commande_sous_traitant = ${sstLineId}`,
    )
    if (lcs.length === 0 || Number(lcs[0].type_kind) !== 1) { res.status(404).json({ error: 'Ligne tricoteur introuvable' }); return }
    const quantite = Number(lcs[0].quantite) || 0
    // A share is typed on an order only when it lets matter in: the knitter brings the yarn. On an
    // order knitting OUR yarn the share IS the yarn the line holds in it (lib/parts-tricotage.ts,
    // Vincent 2026-11-13), set from here too since LIVA #1398: the kg asked become the yarn of the
    // recipe, taken from what the order knits for the stock (lib/engagement-tricotage.ts
    // fixerPartTricotage). Until then the click only read the order and sent the person to
    // « Réserver du fil », lot by lot.
    if (!((await partsTricotage({ lsst: [sstLineId] })).get(sstLineId)?.entree ?? false)) {
      const { ecruRefId, ecruColoris } = await resolveTricoEcru(ctx)
      const besoins = await besoinsFilDeLigne(ctx)
      if (!besoins || Number(lcs[0].ecru) !== ecruRefId || (ecruColoris.length > 0 && !ecruColoris.includes(Number(lcs[0].coloris) || 0))) {
        res.status(409).json({ error: 'autre_tricot', message: "Cette commande tricote un autre écru que celui de la ligne." })
        return
      }
      const apercu = parsed.data.apercu === true
      const par = req.userId ? await nomUtilisateur(req.userId) : null
      let r: Awaited<ReturnType<typeof fixerPartTricotage>>
      try {
        r = await fixerPartTricotage({
          ligne: ligneId, lsst: sstLineId,
          ecru: parsed.data.toute_commande === true ? 'stock' : Math.max(0, value),
          // What the line still has to knit, + 10 % (the yarn reservations' own tolerance), to the kilo.
          max: Math.ceil(besoins.kgAProduire * (1 + DEPASSEMENT_RESERVATION) - 0.005),
          arbitrage: parsed.data.arbitrage === true, apercu,
          parId: req.userId ?? 0, par,
        })
      } catch (e) {
        if (e instanceof RefusArbitrage) { res.status(409).json({ error: e.code, message: e.message }); return }
        throw e
      }
      const delta = round2c(r.a - r.de)
      // The line does not hold its need twice: the yarn it kept IN STOCK for what the order now knits
      // for it goes back free (newest reservation first). Only what THIS gesture makes useless:
      // yarn already in excess before is the person's to release, and yarn on a supplier order too.
      const apres = Math.max(0, besoins.kgAProduire - Math.max(0, delta))
      const liberes: { lot: number; refFil: number; coloriFil: number; kg: number; garde: number }[] = []
      if (delta > 0.005) {
        for (const f of besoins.fils) {
          const avant = Math.max(0, f.reserve - f.besoin)
          let trop = round2c(Math.max(0, f.reserve - besoinFil(apres, besoins.freinte.taux, f.pourcentage / 100).besoin) - avant)
          if (!(trop > 0.05)) continue
          const parLot = new Map<number, { kg: number; dernier: number }>()
          for (const x of besoins.resas) {
            if (x.idref_fil !== f.refFil || x.idcolori_fil !== f.coloriFil || etatReservation(x) !== 'lot') continue
            const e = parLot.get(x.idstock_fil) ?? { kg: 0, dernier: 0 }
            parLot.set(x.idstock_fil, { kg: e.kg + x.quantite, dernier: Math.max(e.dernier, x.id) })
          }
          for (const [lot, e] of [...parLot].sort((a, b) => b[1].dernier - a[1].dernier)) {
            if (!(trop > 0.05)) break
            const kg = round2c(Math.min(e.kg, trop))
            liberes.push({ lot, refFil: f.refFil, coloriFil: f.coloriFil, kg, garde: round2c(e.kg - kg) })
            trop = round2c(trop - kg)
          }
        }
      }
      const arbitrage = r.arbitrage
        ? { libre: r.arbitrage.libre, kg: r.arbitrage.kg, effets: await effetsLisibles(r.arbitrage.effets, r.arbitrage.cibles.map((c) => ({ ...c, ecru: ecruRefId, coloris: Number(lcs[0].coloris) || 0 }))) }
        : null
      const fmt = (x: number) => x.toLocaleString('fr-FR', { maximumFractionDigits: 1 })
      if (r.arbitrage && !apercu && parsed.data.arbitrage !== true) {
        res.status(409).json({
          error: 'arbitrage_requis',
          message: `Cette commande de tricotage ne tricote que ${fmt(r.arbitrage.libre)} kg pour le stock : ${fmt(r.arbitrage.kg)} kg sont à reprendre à une autre ligne client.`,
          arbitrage,
        })
        return
      }
      if (!apercu) {
        for (const l of liberes) {
          await fixerReservation({ ligneClient: ligneId, source: { kind: 'lot', id: l.lot }, kg: l.garde, parId: req.userId ?? 0, par })
        }
        if (Math.abs(delta) > 0.005) {
          const numero = (await reservationsClient([ligneId])).commandeNumByLcc.get(ligneId)
          const article = (await articlesDesLignesClient([ligneId])).get(ligneId)
          await noterCommandeSst({
            idcommande: Number(lcs[0].cid) || 0,
            evenement: 'etat',
            detail: `Part de la commande client ${numero ?? ''}${article ? ` (${article})` : ''} : ${fmt(r.de)} → ${fmt(r.a)} kg`.replace('  ', ' '),
            par: req.userId ? { id: req.userId, nom: par ?? '' } : null,
          })
        }
      }
      // The words the window prints: each yarn with its lot.
      // The yarn the order still holds, lot by lot (what it has left to knit, in yarn): the window's
      // « Fil de la commande », the reading the launch window gives of the yarn it takes.
      const lecture = apercu ? await lectureTricotage(sstLineId) : null
      const tenus = lecture
        ? lecture.ligne.lots
          .map((l) => ({ lot: l.lot, refFil: l.refFil, coloriFil: l.coloriFil, kg: lecture.engagement.get(l.lot) ?? 0 }))
          .filter((l) => l.kg > 0.005)
        : []
      const lotIds = [...new Set([...r.fil.map((x) => x.lot), ...liberes.map((x) => x.lot), ...tenus.map((x) => x.lot)])]
      const [noms, lotsNoms] = await Promise.all([
        nomsFils(besoins.fils.map((f) => ({ refFil: f.refFil, coloriFil: f.coloriFil, pourcentage: f.pourcentage }))),
        lotIds.length === 0 ? Promise.resolve([]) : mpsPg()<{ id: number; lot: string | null }[]>`
          SELECT idstock_fil AS id, lot FROM stock_fil WHERE idstock_fil = ANY(${lotIds})`,
      ])
      const lotNom = new Map(lotsNoms.map((x) => [Number(x.id), String(x.lot ?? '').trim()]))
      const lisible = (x: { lot: number; refFil: number; coloriFil: number; kg: number }) => ({
        fil: noms.get(`${x.refFil}:${x.coloriFil}`) ?? `fil ${x.refFil}`, lot: lotNom.get(x.lot) ?? '', kg: x.kg,
      })
      res.json({
        ok: true, apercu,
        de: r.de, a: r.a, pour_stock: r.stock,
        max: round2c(r.de + Math.ceil(besoins.kgAProduire * (1 + DEPASSEMENT_RESERVATION) - 0.005)),
        besoin: round2c(besoins.kgAProduire),
        fil: r.fil.map(lisible),
        liberes: liberes.map(lisible),
        fil_commande: tenus.map(lisible).sort((x, y) => x.fil.localeCompare(y.fil, 'fr') || x.lot.localeCompare(y.lot, 'fr')),
        arbitrage,
      })
      return
    }

    // Over-allocation guard: allocations across ALL client lines stay within
    // the knitting order's quantity.
    const allocs = await query<{ lcc: number; poids_affecte: number | null; toute_commande: number | null }>(
      `SELECT IDligne_commande_client AS lcc, poids_affecte, toute_commande FROM affectation_cmd_tricotage
        WHERE IDligne_commande_sous_traitant = ${sstLineId}`,
    )
    const others = allocs.filter((a) => Number(a.lcc) !== ligneId && (Number(a.poids_affecte) || 0) !== 0)
    const othersTotal = others.reduce((s, a) => s + (Number(a.poids_affecte) || 0), 0)
    // « Toute la commande » / « Tout le reste »: the line takes what the other lines leave, so its kg
    // are the order's quantity less theirs, whatever was sent. One such line per knitting line.
    const toute = parsed.data.toute_commande === true
    if (toute) {
      if (others.some((a) => Number(a.toute_commande) === 1)) {
        res.status(409).json({
          error: 'reste_deja_pris',
          message: 'Une autre commande client prend déjà tout le reste de cette commande tricoteur : choisissez une quantité exacte.',
        })
        return
      }
      value = round2c(Math.max(0, quantite - othersTotal))
      if (value <= 0) {
        res.status(409).json({ error: 'rien_a_prendre', message: 'Les autres commandes client ont déjà réservé toute la commande tricoteur.' })
        return
      }
    }
    // Another line on « tout le reste » gives way to an exact reservation (and takes the kg back
    // when one shrinks): only the exact lines bound this one.
    const resteAutre = toute ? null : others.find((a) => Number(a.toute_commande) === 1) ?? null
    const bornes = resteAutre ? others.filter((a) => a !== resteAutre) : others
    const bornesTotal = bornes.reduce((s, a) => s + (Number(a.poids_affecte) || 0), 0)
    if (value + bornesTotal > quantite + 0.01) {
      res.status(400).json({ error: 'Le poids affecté dépasse le disponible de la commande tricoteur' })
      return
    }
    if (resteAutre) {
      const reste = round2c(quantite - bornesTotal - value)
      if (reste <= 0.01) {
        res.status(409).json({
          error: 'reste_vide',
          message: "Une autre commande client prend tout le reste de cette commande tricoteur : réduisez la quantité pour lui en laisser, ou passez-la en quantité exacte.",
        })
        return
      }
      await query(
        `UPDATE affectation_cmd_tricotage SET poids_affecte = ${n(reste)}
          WHERE IDligne_commande_sous_traitant = ${sstLineId} AND IDligne_commande_client = ${Number(resteAutre.lcc)}`,
      )
    }

    await query(
      `DELETE FROM affectation_cmd_tricotage
        WHERE IDligne_commande_sous_traitant = ${sstLineId} AND IDligne_commande_client = ${ligneId}`,
    )
    if (value !== 0) {
      await query(
        `INSERT INTO affectation_cmd_tricotage (poids_affecte, IDligne_commande_sous_traitant, IDligne_commande_client, toute_commande)
         VALUES (${n(value)}, ${sstLineId}, ${ligneId}, ${toute ? 1 : 0})`,
      )
    }
    // Pieces already knitted and still free go to the line(s) now (lib/repartition-tricotage.ts).
    const reservees = await reserverPiecesTricotees([sstLineId])
    res.json({ ok: true, poids_affecte: value, toute_commande: toute, pieces_reservees: reservees })
  } catch (err) {
    console.error('Error updating tricotage affectation:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// « Prévoir une urgence » on a line « en tricotage » (LIVA #1396): the dyeing that follows the knitting
// is planned « en urgence », without a launch date. Offered where it is the answer — the same rules as
// with a launch date (below), the end of the knitting standing for the launch.
const urgencePrevueBody = z.object({ active: z.boolean() })

commandesClientRouter.put('/:id/lignes/:ligneId/urgence-prevue', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (await refuseSiEnPreparation(res, commandeId, 'de prévoir une urgence')) return
    const parsed = urgencePrevueBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind === 'none') { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    if (parsed.data.active) {
      const l = { id: ligneId, typeKind: ctx.typeKind, refId: ctx.refId, coloriId: ctx.coloriId, unite: ctx.unite, quantite: ctx.quantite }
      const [faits, calculs, [row]] = await Promise.all([
        faitsLignesClient([{ ...l, soldee: false }]),
        calculsAuPlusTot([l]),
        mpsPg()<{ d: string | null }[]>`
          SELECT to_char(date_livraison, 'YYYYMMDD') AS d FROM ligne_commande_client WHERE idligne_commande_client = ${ligneId}`,
      ])
      const f = faits.get(ligneId)
      const c = calculs.get(ligneId)
      const enTricotage = !!f && statutLigneClient(f, '').etat === 'tricotage'
      const u = enTricotage && c ? urgenceApresTricotage(c, { today: aujourdhuiYmd(), delai: row?.d ?? null }) : null
      const refus = !enTricotage ? 'La ligne n’est pas en tricotage : planifiez son lancement.'
        : !u ? 'Aucune urgence à prévoir pour cette ligne.'
          : u.trop_loin ? `Fin du tricotage à plus de ${URGENCE_PREVUE_MAX_J} jours ouvrés : trop tôt pour prévoir une urgence.`
            : u.trop_court ? `L’urgence laisserait ${u.jours} jours ouvrés à l’ennoblisseur, il lui en faut au moins ${URGENCE_ENNOBLISSEUR_MIN_J} : reportez le délai.`
              : !u.tient ? 'Même en urgence, la ligne ne serait pas prête à sa date.'
                : null
      if (refus) { res.status(409).json({ error: 'urgence_prevue_impossible', message: refus }); return }
    }
    await fixerUrgenceSansDate({
      ligneId, active: parsed.data.active,
      parId: req.userId ?? 0, par: req.userId ? await nomUtilisateur(req.userId) : null,
    })
    res.json({ prevue: (await urgencesSansDate([ligneId])).has(ligneId) })
  } catch (err) {
    console.error('Error planning an urgency on a line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Lancement: the launch date of the line's next step (lib/lancement-ligne.ts) ──
// Doctrine des délais §5 (decision Vincent 2026-10-28): the only way to hold a line « à lancer » on
// purpose. Before the date the line is neutral, from it red. Every change is kept with its why.

commandesClientRouter.get('/:id/lignes/:ligneId/lancement', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    const [dates, historique] = await Promise.all([datesLancement([ligneId]), historiqueLancement(ligneId)])
    res.json(lancementPayload(dates.get(ligneId), historique))
  } catch (err) {
    console.error('Error fetching line launch date:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

function lancementPayload(l: Lancement | undefined, historique: Awaited<ReturnType<typeof historiqueLancement>>) {
  return { date: l?.date ?? null, etape: l?.etape ?? null, urgence_prevue: !!l?.urgencePrevue, historique }
}

/** What launching a line on `date` gives: its ready date at the partners' standards, and the urgency
 *  the launch can be planned with (lib/lancement-ligne.ts) —
 *  `trop_loin` when the launch is too far away for a planned urgency to be the answer. */
async function effetLancement(ctx: ClientLineContext, ligneId: number, date: string, etape: EtapeLancement | null) {
  const l = { id: ligneId, typeKind: ctx.typeKind, refId: ctx.refId, coloriId: ctx.coloriId, unite: ctx.unite, quantite: ctx.quantite }
  const [calculs, [row]] = await Promise.all([
    calculsAuPlusTot([l]),
    mpsPg()<{ d: string | null }[]>`
      SELECT to_char(date_livraison, 'YYYYMMDD') AS d FROM ligne_commande_client WHERE idligne_commande_client = ${ligneId}`,
  ])
  const c = calculs.get(ligneId)
  const delai = row?.d ?? null
  const today = aujourdhuiYmd()
  const plan = c ? lancementPlanifie(c, { today, lance: date, etape, delai }) : null
  const prete = plan?.standard?.date ?? null
  const tropTard = !!(prete && delai && prete > delai)
  return {
    prete_le: prete,
    delai,
    trop_tard: tropTard,
    urgence: plan?.urgence ? { ...plan.urgence, trop_loin: joursOuvresEntre(today, date) > URGENCE_PREVUE_MAX_J } : null,
  }
}

// What a launch date gives (the Planifier dialog's warning, before saving): the earliest ready date if
// the line is launched that day, whether it misses the line's « Prête le », and the urgency it can
// then be planned with.
commandesClientRouter.get('/:id/lignes/:ligneId/lancement/prete-le', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    const date = String(req.query.date ?? '')
    if (isNaN(commandeId) || isNaN(ligneId) || !/^\d{8}$/.test(date)) { res.status(400).json({ error: 'Invalid parameters' }); return }
    const etape = z.enum(ETAPES_LANCEMENT).safeParse(req.query.etape)
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind === 'none') { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    res.json(await effetLancement(ctx, ligneId, date, etape.success ? etape.data : null))
  } catch (err) {
    console.error('Error computing the ready date of a launch date:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const lancementBody = z.object({
  /** YYYYMMDD, null = remove the date */
  date: z.string().regex(/^\d{8}$/).nullable(),
  /** the tab where « Planifier » was clicked: what waits for the date */
  etape: z.enum(ETAPES_LANCEMENT).nullable().optional(),
  /** « Prévoir une urgence »: launched that day, the partner is asked a date with the order */
  urgence_prevue: z.boolean().optional(),
})

commandesClientRouter.put('/:id/lignes/:ligneId/lancement', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (await refuseSiEnPreparation(res, commandeId, 'de planifier un lancement')) return
    const parsed = lancementBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind === 'none') { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    if (parsed.data.date !== null && !versDatePg(parsed.data.date)) {
      res.status(400).json({ error: 'date_invalide', message: 'Date de lancement invalide.' })
      return
    }
    // A launch planned in the past turns the line red at once (order 3968: « 20/01 » typed, the year
    // left at the current one). Removing the date stays allowed.
    if (parsed.data.date !== null && parsed.data.date < aujourdhuiYmd()) {
      res.status(409).json({ error: 'date_passee', message: 'Date de lancement passée : vérifiez l’année.' })
      return
    }
    // An urgency is planned only where it is the answer: the launch misses the client's date, the date
    // to ask of the partner holds it, and the launch is close (a delay known weeks ahead is solved by
    // launching earlier, never by pressing the partner).
    const urgencePrevue = parsed.data.date !== null && parsed.data.urgence_prevue === true
    if (urgencePrevue) {
      const u = (await effetLancement(ctx, ligneId, parsed.data.date!, parsed.data.etape ?? null)).urgence
      const refus = !u ? 'Aucune urgence à prévoir pour ce lancement.'
        : u.trop_loin ? `Lancement à plus de ${URGENCE_PREVUE_MAX_J} jours ouvrés : avancez la date plutôt que de prévoir une urgence.`
          : u.trop_court ? `L’urgence laisserait ${u.jours} jours ouvrés à l’ennoblisseur, il lui en faut au moins ${URGENCE_ENNOBLISSEUR_MIN_J} : avancez le lancement ou reportez le délai.`
          : !u.tient ? 'Même en urgence, la ligne ne serait pas prête à sa date.'
            : null
      if (refus) { res.status(409).json({ error: 'urgence_prevue_impossible', message: refus }); return }
    }
    await fixerDateLancement({
      ligneId,
      date: parsed.data.date,
      etape: parsed.data.etape ?? null,
      urgencePrevue,
      parId: req.userId ?? 0,
      par: req.userId ? await nomUtilisateur(req.userId) : null,
    })
    const [dates, historique] = await Promise.all([datesLancement([ligneId]), historiqueLancement(ligneId)])
    res.json(lancementPayload(dates.get(ligneId), historique))
  } catch (err) {
    console.error('Error setting line launch date:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  EXPÉDITIONS — per-line shipment view + quick-ship
//  Mirrors the legacy "Gestion ligne de commande" Expédition tab (list the
//  expeditions carrying this line's rolls + the rolls per expedition) and the
//  Affectation tab's "Expédier" button (select affected rolls → one new
//  expedition). Reuses the expedition/ligne_expedition model of the
//  Expéditions screen: rolls point at ligne_expedition via
//  stock_fini.IDligne_expedition / stock_ecru.IDligne_expedition_ETM.
// ════════════════════════════════════════════════════════

export async function resolveTransporteurNamesCC(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const u = Array.from(new Set(ids.filter((x) => x > 0)))
  if (u.length === 0) return out
  const rows = await query<{ IDtransporteur: number; nom: string | null }>(
    `SELECT IDtransporteur, nom FROM transporteur WHERE IDtransporteur IN (${u.join(',')})`,
  )
  for (const r of await fixEncoding(rows, 'transporteur', 'IDtransporteur', ['nom']))
    out.set(Number((r as any).IDtransporteur), ((r as any).nom ?? '').toString().trim())
  return out
}

/** The line's stages from its gauge aggregate, in the line's dim (lib/besoin-stades.ts). */
function stadesDeAgregat(ctx: Pick<ClientLineContext, 'kind' | 'unite' | 'quantite'>, a: AgregatLigne | undefined): StadesLigne {
  const m = lineDim(ctx.unite) === 'metrage'
  const x = a ?? agregatVide()
  return besoinsParStade({
    kind: ctx.kind === 'fini' ? 'fini' : 'ecru',
    quantite: ctx.quantite,
    fini: m ? x.fini_metrage : x.fini_poids,
    ecru: m ? x.ecru_metrage : x.ecru_poids,
    tricotage: m ? x.trico_metrage : x.trico_poids,
  })
}

/** What a client line still needs of each yarn of its recipe, in kg: its quantity in écru kg, less
 *  what is already affected (rolls, knitting orders — the gauge's « Affecté »), ÷ (1 − freinte de
 *  tricotage of the écru), × the yarn's share, less its open reservations (supplier order, lot). The cap of every reservation (never reserve
 *  beyond the line's need) and the need each tab shows. */
async function besoinsFilDeLigne(ctx: ClientLineContext) {
  const { ecruRefId, rendement, ecruColoris } = await resolveTricoEcru(ctx)
  if (ecruRefId <= 0) return null
  const metrage = lineDim(ctx.unite) === 'metrage'
  const enKg = (x: number) => (metrage ? (rendement > 0 ? x / rendement : 0) : x)
  const [pairs, resas, agg, freinte, sansPart] = await Promise.all([
    tricoCompositionPairs(ecruRefId, ecruColoris),
    reservationsDesLignes([ctx.ligneId]),
    lineReservationAggregates([{ id: ctx.ligneId, typeKind: ctx.typeKind, refId: ctx.refId }]),
    freinteTricotage(ecruRefId),
    // Yarn the line holds in a knitting order that makes no écru share yet (another yarn of the
    // recipe is missing there): the knitting does not count it, so it stays reserved yarn.
    filEngageSansPart(ctx.ligneId),
  ])
  const a = agg.get(ctx.ligneId)
  const kgLigne = round2c(enKg(ctx.quantite))
  const kgAffecte = round2c(enKg(a ? (metrage ? a.total_metrage : a.total_poids) : 0))
  // Écru still to make = what the fini rolls, the écru pieces and the knitting leave (lib/besoin-stades.ts).
  const kgAProduire = enKg(stadesDeAgregat(ctx, a).aTricoter)
  const fils = pairs.map((p) => {
    const reserve = round2c(resas
      .filter((r) => r.idref_fil === p.IDref_fil && r.idcolori_fil === p.IDcolori_fil && compteDansReserve(etatReservation(r)))
      .reduce((x, r) => x + r.quantite, 0) + (sansPart.get(`${p.IDref_fil}:${p.IDcolori_fil}`) ?? 0))
    // Freinte + safety margin, rounded up to the kilo (lib/freinte-tricotage.ts besoinFil).
    const b = besoinFil(kgAProduire, freinte.taux, p.pourcentage / 100)
    const besoin = b.besoin
    // How the need is obtained, step by step (the Fil tab's tooltip).
    const calcul = { kg_ecru: round2c(kgAProduire * (p.pourcentage / 100)), fil: round2c(b.fil), avec_marge: round2c(b.avecMarge), besoin }
    // What a single reservation may still add: up to need + 10 % (plafondReservation).
    const plafond = plafondReservation(besoin)
    return { refFil: p.IDref_fil, coloriFil: p.IDcolori_fil, pourcentage: p.pourcentage, besoin, calcul, reserve, manque: round2c(Math.max(0, besoin - reserve)), plafond, encorePossible: round2c(Math.max(0, plafond - reserve)) }
  })
  return { ecruRefId, rendement, ecruColoris, kgLigne, kgAffecte, kgAProduire: round2c(kgAProduire), pairs, resas, fils, freinte, sansPart }
}

/** Per line, the open yarn reservations (supplier order, lot) as the écru they let the line make
 *  (yarn × (1 − freinte de tricotage)),
 *  in the line's dim: the scarcest yarn of the recipe decides (a line has its matter only when
 *  every yarn is there). The order screen's gauge shows it as its last stage, « Fil réservé ».
 *  Reservations a knitting order took are counted through its affectation, never here. */
export async function filReserveParLigne(
  lignes: { id: number; typeKind: number; refId: number; coloriId: number; unite: number }[],
): Promise<Map<number, number>> {
  const out = new Map<number, number>()
  const resas = (await reservationsDesLignes(lignes.map((l) => l.id))).filter((r) => compteDansReserve(etatReservation(r)))
  if (resas.length === 0) return out
  for (const l of lignes) {
    const mes = resas.filter((r) => r.idligne_commande_client === l.id)
    const kind = lineStockKind(l.typeKind)
    if (mes.length === 0 || kind === 'none') continue
    const { ecruRefId, rendement, ecruColoris } = await resolveTricoEcru({
      commandeId: 0, ligneId: l.id, typeKind: l.typeKind, kind, refId: l.refId, coloriId: l.coloriId, unite: l.unite, quantite: 0,
    })
    if (ecruRefId <= 0) continue
    const freinte = await freinteTricotage(ecruRefId)
    let kg = Infinity
    for (const p of await tricoCompositionPairs(ecruRefId, ecruColoris)) {
      if (!(p.pourcentage > 0)) continue
      const r = mes.filter((x) => x.idref_fil === p.IDref_fil && x.idcolori_fil === p.IDcolori_fil).reduce((s, x) => s + x.quantite, 0)
      // + the centime a reservation of the rounded need may lack (8,45 kg for 8,4546).
      kg = Math.min(kg, (r + 0.01) / (p.pourcentage / 100))
    }
    if (!Number.isFinite(kg) || !(kg > 0)) continue
    // Yarn → the écru it makes, after the freinte de tricotage.
    kg = ecruPourFil(kg, freinte.taux)
    out.set(l.id, round2c(lineDim(l.unite) === 'metrage' ? kg * rendement : kg))
  }
  return out
}

// ── Earliest date per line (lib/delai-au-plus-tot.ts, doctrine des délais §5 ter) ──

interface LigneAuPlusTot { id: number; typeKind: number; refId: number; coloriId: number; unite: number; quantite: number }
type Partenaires = Awaited<ReturnType<typeof partenairesParDefaut>>

/** The latest arrival of the yarn reserved on supplier orders (an undated one = the yarn estimate). */
function arriveeFil(f: FaitsLigneClient | undefined, today: string): string | null {
  if (!f || f.filAttendu.length === 0) return null
  if (f.filAttendu.some((a) => !a.date)) return ajouterJoursOuvres(today, FIL_ESTIME_JOURS)
  return f.filAttendu.map((a) => String(a.date)).sort().at(-1) ?? null
}

/** The supplier order that yarn waits on, for the « Fil » step: an undated one (the estimate), else the
 *  latest date, with the supplier's engagement (lib/report-delai-fil.ts). */
function commandeFilAttendue(f: FaitsLigneClient | undefined): { partenaire: string | null; delai: string | null; engagement: string | null; urgence: UrgenceEtape | null } | null {
  if (!f || f.filAttendu.length === 0) return null
  // While an urgency asked of the supplier awaits its answer (lib/urgence-fil.ts), the date wished
  // stands for its date: the order that decides is the latest on that reading.
  const fin = (x: FilAttendu) => x.urgence?.dateSouhaitee ?? x.date
  const a = f.filAttendu.find((x) => !fin(x))
    ?? [...f.filAttendu].sort((x, y) => String(fin(y)).localeCompare(String(fin(x))))[0]
  return { partenaire: a.fournisseur ?? null, delai: a.date, engagement: a.engagement ?? null, urgence: a.urgence ?? null }
}

/** Matter of a client line already at a partner on a launched order (lib/delai-au-plus-tot.ts): the écru
 *  at a dyer (per dyer line, with its délai) and the knitting launched (its latest délai). Flat queries. */
interface OrdresLigne {
  enno: { metrage: number; poids: number; partenaire: string | null; delai: string | null; engagement: string | null; urgence: UrgenceEtape | null }[]
  /** `urgence`: asked of the knitter on that line and still awaiting its answer (lib/urgence-sst.ts) */
  tricotage: { partenaire: string | null; delai: string | null; engagement: string | null; urgence: UrgenceEtape | null } | null
}
async function ordresEnCoursParLigne(lineIds: readonly number[], agg: Map<number, AgregatLigne>): Promise<Map<number, OrdresLigne>> {
  const out = new Map<number, OrdresLigne>()
  const ids = [...new Set(lineIds.filter((x) => x > 0))]
  if (ids.length === 0) return out
  const sql = mpsPg()
  const miennes = new Set(ids)
  const alloc = [...(await partsTricotage({ lcc: ids })).values()]
    .flatMap((k) => k.parts.filter((p) => miennes.has(p.lcc) && p.poids > 0).map((p) => ({ lcc: p.lcc, lsst: k.lsst })))
  const sstIds = new Set<number>(alloc.map((r) => Number(r.lsst)))
  for (const id of ids) for (const k of Object.keys(agg.get(id)?.ecru_chez_sst ?? {})) sstIds.add(Number(k))
  if (sstIds.size === 0) return out
  const lignes = await sql<{ id: number; delai: string | null; engagement: string | null; sstatut: string | null; soldee: number | null; nom: string | null }[]>`
    SELECT l.idligne_commande_sous_traitant AS id, to_char(l.date_livraison, 'YYYYMMDD') AS delai,
           to_char(l.date_delai, 'YYYYMMDD') AS engagement, l.sstatut,
           c.est_soldee AS soldee, st.nom
      FROM ligne_commande_sous_traitant l
      LEFT JOIN commande_sous_traitant c ON c.idcommande_sous_traitant = l.idcommande_sous_traitant
      LEFT JOIN sous_traitant st ON st.idsous_traitant = c.idsous_traitant
     WHERE l.idligne_commande_sous_traitant = ANY(${[...sstIds] as any})`
  const parId = new Map(lignes.map((l) => [Number(l.id), l]))
  // Urgencies asked of the knitter or the dyer on those order lines, with or without a délai.
  const today = aujourdhuiYmd()
  const compact = (iso: string) => iso.replace(/-/g, '')
  const urgences = await urgencesLignes(
    [...sstIds].map((id) => ({ id, delai: parId.get(id)?.delai ?? null })),
    `${today.slice(0, 4)}-${today.slice(4, 6)}-${today.slice(6, 8)}`, sql)
  // Only an urgency still awaiting its answer holds the line: once answered, the délai speaks.
  const urgenceDe = (idLigneSst: number): UrgenceEtape | null => {
    const u = urgences.get(idLigneSst)
    return enAttenteDeReponse(u) ? {
      demandeeLe: compact(u.demandeeLe), reponseAttendue: compact(u.reponseAttendue), aRelancer: u.etat === 'a_relancer',
      dateSouhaitee: u.dateSouhaitee ? compact(u.dateSouhaitee) : null,
    } : null
  }
  const nom = (l: { nom: string | null } | undefined) => String(l?.nom ?? '').trim() || null
  const ouverte = (l: { sstatut: string | null; soldee: number | null } | undefined) =>
    !!l && !String(l.sstatut ?? '').startsWith('Termin') && Number(l.soldee) !== 1
  for (const id of ids) {
    const enno = Object.entries(agg.get(id)?.ecru_chez_sst ?? {}).map(([k, v]) => {
      const l = parId.get(Number(k))
      return { ...v, partenaire: nom(l), delai: l?.delai ?? null, engagement: l?.engagement ?? null, urgence: ouverte(l) ? urgenceDe(Number(k)) : null }
    })
    // The knitting launched: the latest délai of its open knitting lines (one knitting order in practice).
    const trico = alloc.filter((a) => Number(a.lcc) === id).map((a) => parId.get(Number(a.lsst))).filter(ouverte)
    const tard = trico.sort((x, y) => String(y!.delai ?? '99999999').localeCompare(String(x!.delai ?? '99999999')))[0]
    out.set(id, {
      enno,
      tricotage: tard ? {
        partenaire: nom(tard), delai: tard.delai ?? null, engagement: tard.engagement ?? null,
        urgence: urgenceDe(Number(tard.id)),
      } : null,
    })
  }
  return out
}

/** From the facts the detail route already holds; null on a divers line. `desReception` = the references
 *  switched « Expédier dès la réception » (#1351, refsExpedieesDesReception): no quality control ahead of
 *  them — always passed, never defaulted, so a caller cannot forget the exception. */
function auPlusTotDe(l: LigneAuPlusTot, agg: AgregatLigne, fil: number, f: FaitsLigneClient | undefined,
  rouleaux: RouleauxEstimes | null | undefined, p: Partenaires, today: string, dateRetenue: string | null,
  ordres: OrdresLigne | undefined, enCours: boolean, desReception: ReadonlySet<number>, plan?: PlanCalcul): DelaiAuPlusTot | null {
  const kind = lineStockKind(l.typeKind)
  if (kind === 'none') return null
  const m = lineDim(l.unite) === 'metrage'
  return delaiAuPlusTot({
    ...plan,
    kind,
    quantite: l.quantite,
    fini: m ? agg.fini_metrage : agg.fini_poids,
    finiEnControle: m ? agg.controle_metrage : agg.controle_poids,
    finiRecuLe: agg.controle_recu_le,
    ecruChezEnnoblisseur: (ordres?.enno ?? []).map((o) => ({ quantite: m ? o.metrage : o.poids, partenaire: o.partenaire, delai: o.delai, engagement: o.engagement, urgence: o.urgence })),
    tricotageLance: ordres?.tricotage ?? null,
    enCours,
    sansControle: kind === 'fini' && desReception.has(l.refId),
    ecru: m ? agg.ecru_metrage : agg.ecru_poids,
    tricotage: m ? agg.trico_metrage : agg.trico_poids,
    fil,
    filAttenduLe: arriveeFil(f, today),
    filCommande: commandeFilAttendue(f),
    kgParUnite: !m ? 1 : rouleaux && rouleaux.rendement > 0 ? 1 / rouleaux.rendement : null,
    aujourdhui: today,
    dateRetenue,
    ...p,
  })
}

/** A timeline computed from a launch date (lib/delai-au-plus-tot.ts): the wait before it, and the
 *  urgency planned with it. */
interface PlanCalcul { attenteDepuis?: string | null; urgencePrevue?: { etape: EtapePressee; souhaitee: string } | null }

/** One line's earliest date, its facts already fetched: from which day, with which plan. */
interface CalculLigne {
  calc: (aujourdhui: string, plan?: PlanCalcul, dateRetenue?: string | null) => DelaiAuPlusTot | null
  kind: 'fini' | 'ecru'
  sansControle: boolean
  partenaires: Partenaires
}

/** The steps a launch can be planned « en urgence » for: the two a partner makes. */
const ETAPE_PRESSEE: Partial<Record<EtapeLancement, EtapePressee>> = { tricotage: 'Tricotage', ennoblissement: 'Ennoblissement' }

/** The urgency a launch can be planned with (lib/lancement-ligne.ts): the date to ask of the partner,
 *  what it asks of it (working days against its standard), and whether the client's date then holds. */
interface UrgencePrevue {
  souhaitee: string; jours: number; standard: number
  /** YYYYMMDD the day the step starts: the launch date, or the end of the knitting it follows */
  du: string
  /** it would ask a dyer under its floor (lib/urgence-sst.ts URGENCE_ENNOBLISSEUR_MIN_J): never asked */
  trop_court: boolean
  /** the client's date holds with it, and it can be asked */
  tient: boolean
}

/** A line « à lancer » and its launch date: what launching that day gives. */
interface LancementPlanifie {
  /** launched that day at the partners' standards (opening on the wait when the day is to come) */
  standard: DelaiAuPlusTot | null
  /** the urgency it can be planned with; null when none would help (in time, no partner step, a date
   *  the partner cannot be asked) */
  urgence: UrgencePrevue | null
  /** the timeline with that urgency */
  avecUrgence: DelaiAuPlusTot | null
}

/** `lance` null = no launch date (LIVA #1396): the timeline is today's, and the step is the one still
 *  to launch wherever it sits in it — the dyeing after a knitting in progress, or now. */
function lancementPlanifie(c: CalculLigne, p: { today: string; lance: string | null; etape: EtapeLancement | null; delai: string | null }): LancementPlanifie {
  const depart = p.lance ? apresAujourdhui(p.lance, p.today) : p.today
  const attente = p.lance ? { attenteDepuis: p.today } : {}
  const standard = c.calc(depart, attente)
  const vide = { standard, urgence: null, avecUrgence: null }
  const etape = p.etape ? ETAPE_PRESSEE[p.etape] : undefined
  if (!standard || !etape || !p.delai || !/^\d{8}$/.test(p.delai) || standard.date <= p.delai) return vide
  // The step the launch date holds, still at the partner's standard (not matter already at a partner).
  const pas = etapeALancer(standard, etape)
  const souhaitee = dateSouhaiteeUrgence({ etape, kind: c.kind, delaiClient: p.delai, sansControle: c.sansControle, ...c.partenaires })
  if (!pas || !souhaitee || souhaitee <= pas.du || souhaitee >= pas.au) return vide
  const avecUrgence = c.calc(depart, { ...attente, urgencePrevue: { etape, souhaitee } })
  const ferm = etape === 'Tricotage' ? c.partenaires.tricoteur.fermetures : c.partenaires.ennoblisseur.fermetures
  const jours = joursOuvresEntre(pas.du, souhaitee, ferm)
  const tropCourt = etape === 'Ennoblissement' && jours < URGENCE_ENNOBLISSEUR_MIN_J
  return {
    standard,
    avecUrgence,
    urgence: { souhaitee, jours, standard: pas.jours, du: pas.du, trop_court: tropCourt, tient: !tropCourt && !!avecUrgence && avecUrgence.date <= p.delai },
  }
}

/** « Prévoir une urgence » on a line « en tricotage » (LIVA #1396, Vincent 2026-11-24): no launch date
 *  to hold, the dyeing starts when the knitting ends. The urgency its dyer can be planned with, from
 *  today's timeline — null when the line is in time, or when its dyeing does not follow a knitting
 *  already launched. `trop_loin`: the knitting ends too far away for an urgency to be the answer. */
function urgenceApresTricotage(c: CalculLigne, p: { today: string; delai: string | null }): (UrgencePrevue & { trop_loin: boolean }) | null {
  const plan = lancementPlanifie(c, { today: p.today, lance: null, etape: 'ennoblissement', delai: p.delai })
  if (!plan.urgence || !ennoblissementApresTricotage(plan.standard)) return null
  return { ...plan.urgence, trop_loin: joursOuvresEntre(p.today, plan.urgence.du) > URGENCE_PREVUE_MAX_J }
}

/** A line's earliest date from where its matter is now. `urgencePrevue`: its dyeing is planned « en
 *  urgence » after the knitting in progress (lib/lancement-ligne.ts urgencesSansDate) — while that plan
 *  holds the client's date `delai`, the dyeing ends on the date we will ask, so the line reads in time. */
function auPlusTotDeLaLigne(c: CalculLigne, p: { today: string; delai: string | null; urgencePrevue: boolean; dateRetenue?: string | null }): DelaiAuPlusTot | null {
  const u = p.urgencePrevue ? urgenceApresTricotage(c, p) : null
  return c.calc(p.today, u?.tient ? { urgencePrevue: { etape: 'Ennoblissement', souhaitee: u.souhaitee } } : undefined, p.dateRetenue ?? null)
}

/** The lines held by a launch date (order list): what launching that day gives, and its planned urgency. */
async function lancementsPlanifies(lignes: (LigneAuPlusTot & { lancement: Lancement | undefined; delai: string | null })[]): Promise<Map<number, LancementPlanifie>> {
  const tenues = lignes.filter((l) => l.lancement)
  const out = new Map<number, LancementPlanifie>()
  if (tenues.length === 0) return out
  const calculs = await calculsAuPlusTot(tenues)
  const today = aujourdhuiYmd()
  for (const l of tenues) {
    const c = calculs.get(l.id)
    if (c) out.set(l.id, lancementPlanifie(c, { today, lance: l.lancement!.date, etape: l.lancement!.etape, delai: l.delai }))
  }
  return out
}

/** The same, fetching the facts (validation of an order). */
async function auPlusTotLignes(lignes: LigneAuPlusTot[], dateRetenue: string | null = null): Promise<Map<number, DelaiAuPlusTot | null>> {
  const today = aujourdhuiYmd()
  return new Map([...(await calculsAuPlusTot(lignes))].map(([id, c]) => [id, c.calc(today, undefined, dateRetenue)]))
}

/** The facts of each line (divers left out), ready to compute its earliest date from any day. */
async function calculsAuPlusTot(lignes: LigneAuPlusTot[]): Promise<Map<number, CalculLigne>> {
  const ls = lignes.filter((l) => lineStockKind(l.typeKind) !== 'none')
  const [agg, fil, faits, rouleaux, p] = await Promise.all([
    lineReservationAggregates(ls),
    filReserveParLigne(ls),
    faitsLignesClient(ls.map((l) => ({ id: l.id, typeKind: l.typeKind, refId: l.refId, unite: l.unite, quantite: l.quantite, soldee: false }))),
    rouleauxEstimesParLigne(ls),
    partenairesParDefaut(),
  ])
  const [ordres, desReception, valides] = await Promise.all([
    ordresEnCoursParLigne(ls.map((l) => l.id), agg),
    refsExpedieesDesReception(ls.filter((l) => lineStockKind(l.typeKind) === 'fini').map((l) => l.refId)),
    ls.length === 0 ? [] : mpsPg()<{ id: number }[]>`
      SELECT l.idligne_commande_client AS id FROM ligne_commande_client l
        JOIN commande_client c ON c.idcommande_client = l.idcommande_client
       WHERE l.idligne_commande_client = ANY(${ls.map((l) => l.id) as any}) AND c.validee_le IS NOT NULL`,
  ])
  const enCours = new Set(valides.map((r) => Number(r.id)))
  return new Map(ls.map((l) => {
    const kind = lineStockKind(l.typeKind) as 'fini' | 'ecru'
    return [l.id, {
      calc: (aujourdhui: string, plan?: PlanCalcul, dateRetenue: string | null = null) => auPlusTotDe(l, agg.get(l.id) ?? agregatVide(), fil.get(l.id) ?? 0,
        faits.get(l.id), rouleaux.get(l.id), p, aujourdhui, dateRetenue, ordres.get(l.id), enCours.has(l.id), desReception, plan),
      kind,
      sansControle: kind === 'fini' && desReception.has(l.refId),
      partenaires: p,
    }]
  }))
}

/** The last day a client invited to join a line's dyeing can answer (lib/teinture-groupee.ts), YYYYMMDD,
 *  null when waiting is not possible: the line's « Prête le » must hold with the dyeing launched that day.
 *  `ecruPret` = only the dyeing is left to launch: it can start on any of those days. Otherwise the yarn /
 *  knitting goes on meanwhile: the dyeing starts when it ends, plus the line's margin (order 3975). */
export async function dernierJourReponse(l: LigneAuPlusTot, p: { delai: string | null; ecruPret: boolean; minJ: number; maxJ: number }): Promise<string | null> {
  const c = (await calculsAuPlusTot([l])).get(l.id)
  if (!c) return null
  const today = aujourdhuiYmd()
  const trop = (a: DelaiAuPlusTot | null) => !a || (!!p.delai && a.date > p.delai)
  const plusTot = ajouterJoursOuvres(today, p.minJ)
  if (!p.ecruPret) {
    const a = c.calc(today)
    const pas = etapeALancer(a, 'Ennoblissement')
    if (!a || trop(a) || !pas) return null
    const marge = p.delai ? joursOuvresEntre(a.date, p.delai, c.partenaires.ennoblisseur.fermetures) : p.maxJ
    const limite = ajouterJoursOuvres(pas.du, marge)
    const plafond = ajouterJoursOuvres(today, p.maxJ)
    const max = limite < plafond ? limite : plafond
    return max < plusTot ? null : max
  }
  let dernier: string | null = null
  for (let j = p.minJ; j <= p.maxJ; j++) {
    const jour = ajouterJoursOuvres(today, j)
    if (trop(c.calc(jour, { attenteDepuis: today }))) break
    dernier = jour
  }
  return dernier
}

/** The urgency asked of a partner on a step of the earliest date still without a délai (the knitting). */
function urgenceEtapeDe(a: DelaiAuPlusTot | null | undefined): UrgenceEtape | null {
  return a?.etapes.find((e) => e.urgence)?.urgence ?? null
}

/** …and whose step carries it: the reason names who to chase (lib/urgence-commande-client.ts). */
function urgenceChezDe(a: DelaiAuPlusTot | null | undefined): 'fil' | 'tricotage' | 'ennoblissement' | null {
  const e = a?.etapes.find((x) => x.urgence)
  return !e ? null : e.libelle === 'Ennoblissement' ? 'ennoblissement' : e.libelle === 'Fil' ? 'fil' : 'tricotage'
}

/** The later of a launch date (YYYYMMDD) and today: a passed date launches today. */
function apresAujourdhui(d: string | null | undefined, today: string): string {
  return d && /^\d{8}$/.test(d) && d > today ? d : today
}

/** Working days between the earliest date and the date retained (Malterre's calendar), null without a date. */
function margeJours(a: DelaiAuPlusTot, date: string | null | undefined): number | null {
  return date && /^\d{8}$/.test(date) ? joursOuvresEntre(a.date, date) : null
}

/** A date retained in the past is refused while the order is in préparation. A date before the earliest
 *  one is allowed (#1341, Vincent 2026-11-02: an order can be taken and rushed with the partners); the
 *  screen shows it amber with how many working days it is short. Answers 409 and returns true when refused. */
async function refuseDatePassee(res: Response, commandeId: number, date: string): Promise<boolean> {
  if (!/^\d{8}$/.test(date) || !(await estEnPreparation(commandeId))) return false
  if (date >= aujourdhuiYmd()) return false
  res.status(409).json({ error: 'date_passee', message: 'La date ne peut pas être avant aujourd\u2019hui.' })
  return true
}

/** Magasin names for lots (0 = the factory, « Malterre », as on the stock screens). */
async function nomsMagasins(ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>([[0, 'Malterre']])
  const u = [...new Set(ids.filter((x) => x > 0))]
  if (u.length === 0) return out
  const rows = await mpsPg()<{ id: number; nom: string | null }[]>`
    SELECT idsous_traitant AS id, nom FROM sous_traitant WHERE idsous_traitant IN ${mpsPg()(u)}`
  for (const r of rows) out.set(Number(r.id), String(r.nom ?? '').trim())
  return out
}

// ── Fil: the yarn a line needs, and the yarn reserved for it ──
// The « Fil » tab (decision Vincent 2026-10-23, lib/reservation-fil.ts): per yarn of the écru's
// composition, the line's need (its quantity in écru kg × the yarn's share), the stock on hand, the
// supplier orders still to receive — each with what is still free on it — and the line's own
// reservations. « Réserver » takes kg of an order line for this client line; the line then reads
// « attente fil » until the lot arrives (created from the order line on TRM Fils › Stock).

commandesClientRouter.get('/:id/lignes/:ligneId/fil', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    const { ecruRefId, rendement, ecruColoris } = await resolveTricoEcru(ctx)
    if (ecruRefId <= 0) { res.json({ applicable: false }); return }

    // The line's quantity in écru kg: a Ml line through the rendement (Ml per kg).
    const kgLigne = lineDim(ctx.unite) === 'metrage'
      ? (rendement > 0 ? round2c(ctx.quantite / rendement) : 0)
      : ctx.quantite
    const [ecruLabel, pairs, resas] = await Promise.all([
      resolveEcruRefLabel(ecruRefId),
      tricoCompositionPairs(ecruRefId, ecruColoris),
      reservationsDesLignes([ligneId]),
    ])
    const sql = mpsPg()
    const paires = [
      ...pairs.map((p) => ({ refFil: p.IDref_fil, coloriFil: p.IDcolori_fil })),
      // A reservation on a yarn the recipe no longer names still shows.
      ...resas.map((r) => ({ refFil: r.idref_fil, coloriFil: r.idcolori_fil })),
    ].filter((p, i, a) => a.findIndex((q) => q.refFil === p.refFil && q.coloriFil === p.coloriFil) === i)
    const freinte = await freinteTricotage(ecruRefId)
    const freinteOut = { taux: freinte.taux, source: freinte.source, origine: origineFreinte(freinte) }
    if (paires.length === 0) {
      res.json({ applicable: true, ecru_ref_label: ecruLabel, ecru_coloris_label: await libelleColorisEcru(ecruColoris), rendement, kg_ligne: kgLigne, kg_fil_ligne: besoinFil(kgLigne, freinte.taux).besoin, freinte_tricotage: freinteOut, yarns: [], reservations: [] })
      return
    }

    const lignesCmd = await lignesCommandeFil({
      paires,
      ouvertes: true,
    })
    const cmdIds = [...new Set([...lignesCmd.map((l) => l.id), ...resas.map((r) => r.idref_fil_commande)].filter((x) => x > 0))]
    const toutesLignes = new Map((await lignesCommandeFil({ ids: cmdIds })).map((l) => [l.id, l]))
    const [frs, attente, lots, noms] = await Promise.all([
      fournisseurByRfc(cmdIds),
      sql<{ cmd: number; kg: number }[]>`
        SELECT idref_fil_commande AS cmd, SUM(quantite)::float8 AS kg FROM reservation_fil
         WHERE idref_fil_commande IN ${sql([0, ...cmdIds])} AND idstock_fil = 0 AND liberee_le IS NULL
         GROUP BY idref_fil_commande`,
      query<{ IDstock_fil: number; IDref_fil: number; IDcolori_fil: number; stock: number | null; lot: string | null }>(
        `SELECT IDstock_fil, IDref_fil, IDcolori_fil, stock, lot FROM stock_fil
          WHERE (${paires.map((p) => `(IDref_fil = ${p.refFil} AND IDcolori_fil = ${p.coloriFil})`).join(' OR ')})
            AND stock > 0 AND ${filEtmSql()}`,
      ),
      sql<{ kind: string; id: number; label: string | null }[]>`
        SELECT 'ref' AS kind, idref_fil AS id, reference AS label FROM ref_fil WHERE idref_fil IN ${sql(paires.map((p) => p.refFil))}
        UNION ALL
        SELECT 'col', idcolori_fil, reference FROM colori_fil WHERE idcolori_fil IN ${sql([0, ...paires.map((p) => p.coloriFil)])}`,
    ])
    const attenteParCmd = new Map(attente.map((a) => [Number(a.cmd), Number(a.kg)]))
    // Who else waits on each order line (the reservation dialog's répartition): the other client lines.
    const autresSurCmd = await sql<{ cmd: number; lcc: number; kg: number }[]>`
      SELECT idref_fil_commande AS cmd, idligne_commande_client AS lcc, SUM(quantite)::float8 AS kg FROM reservation_fil
       WHERE idref_fil_commande IN ${sql([0, ...cmdIds])} AND idstock_fil = 0 AND liberee_le IS NULL
         AND idligne_commande_client <> ${ligneId}
       GROUP BY idref_fil_commande, idligne_commande_client
       ORDER BY idligne_commande_client`
    const autresLcc = autresSurCmd.map((a) => Number(a.lcc))
    const [{ clientByLcc, commandeNumByLcc }, articleByLcc] = await Promise.all([
      reservationsClient(autresLcc),
      articlesDesLignesClient(autresLcc),
    ])
    const nomRef = new Map(noms.filter((n) => n.kind === 'ref').map((n) => [Number(n.id), (n.label ?? '').trim()]))
    const nomCol = new Map(noms.filter((n) => n.kind === 'col').map((n) => [Number(n.id), (n.label ?? '').trim()]))
    // Stock on hand: net of what open OFs still draw (legacy « disponible ») and of the lots'
    // reservations not yet held by a knitting order.
    const pendingByLot = await openOfPendingByLot(lots.map((l) => Number(l.IDstock_fil)))
    const surLots = await sql<{ lot: number; kg: number }[]>`
      SELECT idstock_fil AS lot, SUM(quantite)::float8 AS kg FROM reservation_fil
       WHERE idstock_fil IN ${sql([0, ...lots.map((l) => Number(l.IDstock_fil))])} AND liberee_le IS NULL AND idasso_fil_lignecmdsst = 0
       GROUP BY idstock_fil`
    const reserveLot = new Map(surLots.map((r) => [Number(r.lot), Number(r.kg)]))
    const lotLabel = new Map(lots.map((l) => [Number(l.IDstock_fil), (l.lot ?? '').toString().trim()]))

    const pct = new Map(pairs.map((p) => [`${p.IDref_fil}:${p.IDcolori_fil}`, p.pourcentage]))
    // Lots of every knitter the line can still reserve on (free, net of this line's own hold).
    const besoins = await besoinsFilDeLigne(ctx)
    const lotsReservables = await lotsLibres({
      magasin: null, ligneClient: ligneId,
      paires: paires.map((p) => ({ refFil: p.refFil, coloriFil: p.coloriFil, pourcentage: pct.get(`${p.refFil}:${p.coloriFil}`) ?? 0 })),
    })
    const [magasins, typesMagasins] = await Promise.all([
      nomsMagasins(lotsReservables.map((l) => l.magasin)),
      resolveSousTraitantTypes(lotsReservables.map((l) => l.magasin)),
    ])
    // Yarn held by knitting orders of ANOTHER écru can be taken by arbitration (lib/engagement-tricotage.ts);
    // held by an order of this line's écru, the line reserves on the order itself (Tricotage tab).
    const engages = lotsReservables.flatMap((l) => l.engagements ?? [])
    const [nomsEcrus, nomsColorisEcru] = await Promise.all([
      Promise.all([...new Set(engages.map((e) => e.ecru))].map(async (id) => [id, await resolveEcruRefLabel(id)] as const)).then((x) => new Map(x)),
      resolveEcruColoris(engages.map((e) => e.coloris)),
    ])
    const memeEcru = (e: { ecru: number; coloris: number }) => e.ecru === ecruRefId && (ecruColoris.length === 0 || ecruColoris.includes(e.coloris))
    // Yarn a knitting order of THIS écru holds: the line reserves it there (what the order knits for
    // the stock, or another line's share by arbitration) and receives the pieces.
    const enTricotage = await sourcesTricotage({ ecru: ecruRefId, coloris: ecruColoris, ligne: ligneId })
    // Who holds each lot's yarn, for the selector's gauge: the other client lines (reserved on the
    // lot, or their share of a knitting order drawing on it) and what those orders knit for the stock.
    const lotIds = lotsReservables.map((l) => l.id)
    const [autresSurLot, ciblesParLot] = await Promise.all([
      sql<{ lot: number; lcc: number; kg: number }[]>`
        SELECT idstock_fil AS lot, idligne_commande_client AS lcc, SUM(quantite)::float8 AS kg FROM reservation_fil
         WHERE idstock_fil IN ${sql([0, ...lotIds])} AND liberee_le IS NULL AND idasso_fil_lignecmdsst = 0
           AND idligne_commande_client <> ${ligneId}
         GROUP BY idstock_fil, idligne_commande_client`,
      Promise.all(lotsReservables.filter((l) => (l.engagements ?? []).length > 0).map(async (l) => [l.id, await ciblesDuLot(l.id)] as const))
        .then((x) => new Map(x)),
    ])
    const tenuParLot = new Map<number, { lignes: Map<number, number>; stock: { commande: number; kg: number }[] }>()
    for (const l of lotsReservables) {
      const lignes = new Map<number, number>()
      const stock: { commande: number; kg: number }[] = []
      for (const a of autresSurLot) if (Number(a.lot) === l.id) lignes.set(Number(a.lcc), (lignes.get(Number(a.lcc)) ?? 0) + Number(a.kg))
      for (const c of ciblesParLot.get(l.id) ?? []) {
        // Écru of the order → yarn of this lot (its share when the order draws the yarn from several lots).
        const tout = filPourEcru(c.reste * (c.pct / 100), c.freinte)
        const fil = (ecru: number) => filPourEcru(ecru * (c.pct / 100), c.freinte) * (tout > 0.005 ? Math.min(1, c.engage / tout) : 1)
        // Only what is still to knit: the yarn of the pieces waiting at the knitter has left the lot.
        const aTricoter = resteATricoterPour(c)
        for (const p of aTricoter.lignes) if (p.lcc !== ligneId) lignes.set(p.lcc, (lignes.get(p.lcc) ?? 0) + fil(p.kg))
        if (aTricoter.stock > 0.05) stock.push({ commande: c.commande, kg: round2c(fil(aTricoter.stock)) })
      }
      tenuParLot.set(l.id, { lignes, stock })
    }
    const lccTenus = [...tenuParLot.values()].flatMap((t) => [...t.lignes.keys()])
    const [quiTient, articlesTenus] = await Promise.all([reservationsClient(lccTenus), articlesDesLignesClient(lccTenus)])
    const fournisseurs = new Map<number, string>()
    const frsIds = [...new Set(lotsReservables.map((l) => l.fournisseur).filter((x) => x > 0))]
    if (frsIds.length > 0) {
      for (const r of await mpsPg()<{ id: number; nom: string | null }[]>`
        SELECT idfournisseur AS id, nom FROM fournisseur WHERE idfournisseur IN ${mpsPg()(frsIds)}`) {
        fournisseurs.set(Number(r.id), String(r.nom ?? '').trim())
      }
    }
    // What this line holds on each supplier order line (still waiting on it).
    const mienSurCmd = new Map<number, number>()
    for (const r of resas) {
      if (r.idstock_fil === 0 && r.idref_fil_commande > 0 && etatReservation(r) === 'commande') {
        mienSurCmd.set(r.idref_fil_commande, round2c((mienSurCmd.get(r.idref_fil_commande) ?? 0) + r.quantite))
      }
    }
    // The urgency asked of the supplier on each of those order lines (lib/urgence-fil.ts): the siren.
    const urgencesFil = await urgencesLignesFil(lignesCmd.map((l) => ({ id: l.id, delai: l.date_livraison })))
    const yarns = paires.map((p) => {
      const k = `${p.refFil}:${p.coloriFil}`
      const pourcentage = pct.get(k) ?? 0
      const mesLots = lots.filter((l) => Number(l.IDref_fil) === p.refFil && Number(l.IDcolori_fil) === p.coloriFil)
      const stock = mesLots.reduce((s, l) => s + (Number(l.stock) || 0) - (pendingByLot.get(Number(l.IDstock_fil)) ?? 0), 0)
      const reserveSurLots = mesLots.reduce((s, l) => s + (reserveLot.get(Number(l.IDstock_fil)) ?? 0), 0)
      const mesResas = resas.filter((r) => r.idref_fil === p.refFil && r.idcolori_fil === p.coloriFil)
      return {
        IDref_fil: p.refFil,
        IDcolori_fil: p.coloriFil,
        reference: nomRef.get(p.refFil) ?? `#${p.refFil}`,
        coloris: nomCol.get(p.coloriFil) ?? '',
        pourcentage,
        besoin_kg: besoinFil(kgLigne, freinte.taux, pourcentage / 100).besoin,
        // How the need still to cover is obtained (on the écru still to make), for the tooltip.
        calcul: besoins?.fils.find((f) => f.refFil === p.refFil && f.coloriFil === p.coloriFil)?.calcul ?? null,
        reserve_kg: besoins?.fils.find((f) => f.refFil === p.refFil && f.coloriFil === p.coloriFil)?.reserve
          ?? round2c(mesResas.filter((r) => compteDansReserve(etatReservation(r))).reduce((s, r) => s + r.quantite, 0)),
        stock_kg: round2c(Math.max(0, stock)),
        stock_libre_kg: round2c(Math.max(0, stock - reserveSurLots)),
        // What is still to cover once rolls and knitting orders are counted (the reservation cap).
        manque_kg: besoins?.fils.find((f) => f.refFil === p.refFil && f.coloriFil === p.coloriFil)?.manque ?? 0,
        // The most the line may hold of this yarn (need + 10 %): « Tout affecter » stops there.
        plafond_kg: besoins?.fils.find((f) => f.refFil === p.refFil && f.coloriFil === p.coloriFil)?.plafond ?? 0,
        lots: lotsReservables
          .filter((l) => l.refFil === p.refFil && l.coloriFil === p.coloriFil)
          .sort(ordreDeService)
          .map((l) => ({
            IDstock_fil: l.id,
            lot: l.lot,
            magasin: magasins.get(l.magasin) ?? '',
            // The Tricotage tab groups the reserved lots per knitter and launches from a knitter's group.
            magasin_id: l.magasin,
            tricoteur: l.magasin > 0 && typesMagasins.get(l.magasin) === 1,
            fournisseur: fournisseurs.get(l.fournisseur) ?? '',
            date_entree: l.dateEntree,
            stock: round2c(l.stock),
            // What the lot entered with: the selector prints it beside the lot (Vincent 2026-11-16).
            stock_initial: round2c(l.stockInitial),
            // Free for anyone else, and what this line already holds on it.
            dispo: round2c(Math.max(0, l.libre - l.reserveLigne)),
            pour_ligne: l.reserveLigne,
            // The line's yarn of this lot already in knitting orders of its écru (it receives the pieces).
            en_tricotage: round2c(enTricotage.filter((t) => t.lot === l.id).reduce((x, t) => x + t.mien, 0)),
            // What the line can add with nobody losing: the lot's free yarn and what those orders knit for the stock.
            sans_arbitrage: round2c(Math.max(0, l.libre - l.reserveLigne) + enTricotage.filter((t) => t.lot === l.id).reduce((x, t) => x + t.libre, 0)),
            // What an arbitration can add: other lines' shares of those orders, and the orders of another écru.
            prenable: round2c((l.engagements ?? []).filter((e) => !memeEcru(e)).reduce((x, e) => x + e.kg, 0)
              + enTricotage.filter((t) => t.lot === l.id).reduce((x, t) => x + t.autres, 0)),
            // Who else holds yarn of the lot (the gauge).
            repartition: [
              ...[...(tenuParLot.get(l.id)?.lignes ?? [])].filter(([, kg]) => kg > 0.05).map(([lcc, kg]) => ({
                type: 'ligne' as const,
                client_nom: quiTient.clientByLcc.get(lcc) ?? null,
                commande_numero: quiTient.commandeNumByLcc.get(lcc) ?? null,
                article: articlesTenus.get(lcc) ?? null,
                kg: round2c(kg),
              })),
              ...(tenuParLot.get(l.id)?.stock ?? []).map((x) => ({ type: 'stock' as const, client_nom: null, commande_numero: x.commande, article: null, kg: x.kg })),
            ],
            engagements: (l.engagements ?? []).map((e) => ({
              commande: e.commande,
              article: [nomsEcrus.get(e.ecru), nomsColorisEcru.get(e.coloris)].filter((x) => x && x.trim()).join(' - '),
              kg: round2c(e.kg),
              meme_ecru: memeEcru(e),
            })),
          }))
          .filter((l) => l.dispo > 0 || l.pour_ligne > 0 || l.prenable > 0 || l.en_tricotage > 0 || l.sans_arbitrage > 0),
        // Yarn the line holds in a knitting order that makes no écru share yet (inside reserve_kg).
        sans_part_kg: besoins?.sansPart.get(k) ?? 0,
        tricotages: enTricotage
          .filter((t) => t.refFil === p.refFil && t.coloriFil === p.coloriFil && (t.libre > 0.05 || t.mien > 0.05 || t.autres > 0.05))
          .map((t) => ({
            IDstock_fil: t.lot,
            lot: lotLabel.get(t.lot) || String(t.lot),
            IDligne_commande_sous_traitant: t.lsst,
            commande: t.commande,
            libre: t.libre,
            pour_ligne: t.mien,
            autres: t.autres,
            part_ecru: t.partEcru,
            recu_ecru: t.recuEcru,
          })),
        commandes: lignesCmd
          .filter((l) => l.idref_fil === p.refFil && l.idcolori_fil === p.coloriFil)
          .map((l) => {
            const reste = round2c(Math.max(0, l.quantite - l.recu))
            return {
              IDref_fil_commande: l.id,
              IDcommande_fil: l.idcommande_fil,
              fournisseur: frs.get(l.id) ?? '',
              date_livraison: l.date_livraison,
              /** asked of the supplier « en urgence » (awaited, to chase or answered); null = none */
              urgence: urgencesFil.get(l.id) ?? null,
              quantite: l.quantite,
              recu: l.recu,
              reste,
              reserve: round2c(attenteParCmd.get(l.id) ?? 0),
              libre: round2c(Math.max(0, reste - (attenteParCmd.get(l.id) ?? 0))),
              pour_ligne: mienSurCmd.get(l.id) ?? 0,
              autres_reservations: autresSurCmd.filter((a) => Number(a.cmd) === l.id).map((a) => ({
                client_nom: clientByLcc.get(Number(a.lcc)) ?? null,
                commande_numero: commandeNumByLcc.get(Number(a.lcc)) ?? null,
                article: articleByLcc.get(Number(a.lcc)) ?? null,
                kg: round2c(Number(a.kg)),
              })),
            }
          }),
      }
    })
    res.json({
      applicable: true,
      ecru_ref_label: ecruLabel,
      ecru_coloris_label: await libelleColorisEcru(ecruColoris),
      rendement,
      kg_ligne: kgLigne,
      // The yarn the whole line takes (écru ÷ (1 − freinte), + margin, rounded): the 100 % yarn's need.
      kg_fil_ligne: besoinFil(kgLigne, freinte.taux).besoin,
      freinte_tricotage: freinteOut,
      marge_securite: MARGE_SECURITE_FIL,
      arrondi_kg: ARRONDI_FIL_KG,
      // One roll of the écru (catalogue ref_ecru.poids, 0 = unknown): the tooltip's roll count.
      poids_rouleau: Number((await sql<{ poids: number | null }[]>`SELECT poids::float8 AS poids FROM ref_ecru WHERE idref_ecru = ${ecruRefId}`)[0]?.poids) || 0,
      kg_affecte: besoins?.kgAffecte ?? 0,
      yarns,
      reservations: resas.map((r) => {
        const l = toutesLignes.get(r.idref_fil_commande)
        return {
          id: r.id,
          IDref_fil: r.idref_fil,
          IDcolori_fil: r.idcolori_fil,
          kg: r.quantite,
          etat: etatReservation(r),
          IDcommande_fil: l?.idcommande_fil ?? 0,
          fournisseur: frs.get(r.idref_fil_commande) ?? '',
          date_livraison: l?.date_livraison ?? null,
          // A waiting reservation on an order line received or closed without it: released soon.
          ligne_close: !!l && (l.etat !== 0 || l.etat_commande !== 0),
          lot: r.idstock_fil > 0 ? (lotLabel.get(r.idstock_fil) || String(r.idstock_fil)) : null,
          IDligne_commande_sous_traitant: r.idligne_commande_sous_traitant,
          motif: r.motif_liberation,
          cree_le: r.cree_le,
          cree_par: r.cree_par,
        }
      }),
    })
  } catch (err) {
    console.error('Error fetching line yarn:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// The Fil tab's row dialog: sets what the line holds on one lot or supplier order line (0 = none).
const fixerReservationBody = z.object({
  IDref_fil_commande: z.number().int().positive().optional(),
  IDstock_fil: z.number().int().positive().optional(),
  // With IDstock_fil: the yarn of that lot held by this knitting line (of the line's écru).
  IDligne_commande_sous_traitant: z.number().int().positive().optional(),
  kg: z.number().finite().min(0),
  // The person saw what the knitting orders holding the lot lose, and validated it.
  arbitrage: z.boolean().optional(),
}).refine((b) => !!b.IDref_fil_commande !== !!b.IDstock_fil, { message: 'IDref_fil_commande ou IDstock_fil' })

/** A lot's yarn held by knitting orders of another écru, taken for a client line (decision Vincent
 *  2026-11-13, lib/engagement-tricotage.ts): the plan with the words the dialog prints. */
async function arbitrageLot(p: { lot: number; ligneId: number; kg: number; ecruRefId: number; ecruColoris: number[] }): Promise<{
  libre: number
  actuel: number
  manque: number
  plan: ReturnType<typeof planArbitrage> | null
  cibles: (CibleArbitrage & { ecru: number; coloris: number })[]
}> {
  const sql = mpsPg()
  const [lot] = await sql<{ ref: number; col: number; magasin: number }[]>`
    SELECT idref_fil AS ref, idcolori_fil AS col, idmagasin AS magasin FROM stock_fil WHERE idstock_fil = ${p.lot}`
  if (!lot) return { libre: 0, actuel: 0, manque: 0, plan: null, cibles: [] }
  const [l] = (await lotsLibres({ magasin: Number(lot.magasin) || 0, ligneClient: p.ligneId,
    paires: [{ refFil: Number(lot.ref), coloriFil: Number(lot.col), pourcentage: 100 }] })).filter((x) => x.id === p.lot)
  const [{ kg: actuel }] = await sql<{ kg: number }[]>`
    SELECT COALESCE(SUM(quantite), 0)::float8 AS kg FROM reservation_fil
     WHERE idligne_commande_client = ${p.ligneId} AND idstock_fil = ${p.lot} AND liberee_le IS NULL AND idasso_fil_lignecmdsst = 0`
  const libre = round2c(Math.max(0, (l?.libre ?? 0) - (l?.reserveLigne ?? 0)))
  const manque = round2c(p.kg - Number(actuel) - libre)
  if (!(manque > 0.005)) return { libre, actuel: Number(actuel), manque: 0, plan: null, cibles: [] }
  const cibles = (await ciblesDuLot(p.lot)).filter((c) => !(c.ecru === p.ecruRefId && (p.ecruColoris.length === 0 || p.ecruColoris.includes(c.coloris))))
  // Two centikilos more than asked: each weight is rounded to the centikilo on its way.
  return { libre, actuel: Number(actuel), manque, plan: planArbitrage(manque + 0.02, cibles), cibles }
}

/** The effects of an arbitration, with who loses what, for the validation dialog. */
async function effetsLisibles(effets: readonly EffetArbitrage[], cibles: readonly (CibleArbitrage & { ecru: number; coloris: number })[]) {
  const lccs = effets.flatMap((e) => e.lignes.map((l) => l.lcc))
  const [{ clientByLcc, commandeNumByLcc }, articles, nomsColoris] = await Promise.all([
    reservationsClient(lccs),
    articlesDesLignesClient(lccs),
    resolveEcruColoris(cibles.map((c) => c.coloris)),
  ])
  const out = []
  for (const e of effets) {
    const c = cibles.find((x) => x.lsst === e.lsst)
    out.push({
      commande: e.commande,
      article: c ? [await resolveEcruRefLabel(c.ecru), nomsColoris.get(c.coloris)].filter((x) => x && x.trim()).join(' - ') : '',
      de: e.deQuantite,
      a: e.aQuantite,
      interne: e.interne,
      fil: e.fil,
      stock: e.stock,
      lignes: e.lignes.map((l) => ({
        ligne_id: l.lcc,
        client_nom: clientByLcc.get(l.lcc) ?? null,
        commande_numero: commandeNumByLcc.get(l.lcc) ?? null,
        article: articles.get(l.lcc) ?? null,
        delai: c?.parts.find((x) => x.lcc === l.lcc)?.delai || null,
        perd: l.perd,
      })),
    })
  }
  return out
}

/** The line's yarn is all reserved (lots, supplier orders): a launch date that held « commander le
 *  fil » is over (lib/lancement-ligne.ts; order 3959, 2026-12-14 — the date stayed, and came back as the
 *  line's red reason once it was knitted). While a yarn of the recipe still lacks, the plan stands. */
async function leverFilSiCouvert(ctx: ClientLineContext, qui: { parId: number; par: string | null }): Promise<void> {
  if ((await datesLancement([ctx.ligneId])).get(ctx.ligneId)?.etape !== 'fil') return
  const besoins = await besoinsFilDeLigne(ctx)
  if (!besoins || besoins.fils.some((f) => f.manque > 0.05)) return
  await leverAuLancement({ ligneId: ctx.ligneId, etape: 'fil', ...qui })
}

commandesClientRouter.put('/:id/lignes/:ligneId/fil/reservations/source', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const parsed = fixerReservationBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind === 'none') { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    const besoins = await besoinsFilDeLigne(ctx)
    let fil: { refFil: number; coloriFil: number } | null = null
    if (parsed.data.IDref_fil_commande) {
      const [l] = await lignesCommandeFil({ ids: [parsed.data.IDref_fil_commande] })
      if (l) fil = { refFil: l.idref_fil, coloriFil: l.idcolori_fil }
    } else {
      const [l] = await mpsPg()<{ ref: number; col: number }[]>`
        SELECT idref_fil AS ref, idcolori_fil AS col FROM stock_fil WHERE idstock_fil = ${parsed.data.IDstock_fil!}`
      if (l) fil = { refFil: Number(l.ref), coloriFil: Number(l.col) }
    }
    const besoin = fil && besoins?.fils.find((f) => f.refFil === fil!.refFil && f.coloriFil === fil!.coloriFil)
    if (!besoin) {
      res.status(400).json({ error: 'fil_hors_composition', message: "Ce fil n'entre pas dans la composition de la ligne." })
      return
    }
    const par = req.userId ? await nomUtilisateur(req.userId) : null
    // Yarn a knitting order of the line's écru holds: the line takes it there and will receive the
    // pieces (lib/engagement-tricotage.ts). Beyond what the order knits for the stock, another line
    // gives up part of its share: validated first.
    if (parsed.data.IDstock_fil && parsed.data.IDligne_commande_sous_traitant) {
      const { ecruRefId, ecruColoris } = await resolveTricoEcru(ctx)
      const r = await fixerFilEnTricotage({
        ligne: ligneId, lsst: parsed.data.IDligne_commande_sous_traitant, lot: parsed.data.IDstock_fil, kg: parsed.data.kg,
        max: besoin.encorePossible, arbitrage: parsed.data.arbitrage === true, parId: req.userId ?? 0, par,
      })
      if (r.arbitrage) {
        const fmt = (x: number) => x.toLocaleString('fr-FR', { maximumFractionDigits: 1 })
        res.status(409).json({
          error: 'arbitrage_requis',
          message: `Cette commande de tricotage n'a que ${fmt(r.arbitrage.libre)} kg de ce fil pour le stock : ${fmt(r.arbitrage.kg)} kg sont à reprendre à une autre ligne client.`,
          arbitrage: {
            libre: r.arbitrage.libre, kg: r.arbitrage.kg,
            effets: await effetsLisibles(r.arbitrage.effets, r.arbitrage.cibles.map((c) => ({ ...c, ecru: ecruRefId, coloris: ecruColoris[0] ?? 0 }))),
          },
        })
        return
      }
      await leverFilSiCouvert(ctx, { parId: req.userId ?? 0, par })
      res.json({ ok: true })
      return
    }
    // One gesture per lot, wherever its yarn is (Vincent 2026-11-13: the screen shows lots, nothing
    // else): `kg` = what the line holds of the lot, in stock and in the knitting orders of its écru
    // together. More is taken, in this order: what those orders knit for the stock (the line then
    // receives the pieces), the lot's free yarn, and beyond, by arbitration — another client line's
    // share of those orders, then the orders of another écru, which knit less. Nothing is written
    // before the person validates what an arbitration costs. Less: the free yarn first.
    if (parsed.data.IDstock_fil) {
      const lot = parsed.data.IDstock_fil
      const { ecruRefId, ecruColoris } = await resolveTricoEcru(ctx)
      const fmt = (x: number) => x.toLocaleString('fr-FR', { maximumFractionDigits: 1 })
      const qui = { parId: req.userId ?? 0, par }
      const [etat, tricots] = await Promise.all([
        arbitrageLot({ lot, ligneId, kg: 0, ecruRefId, ecruColoris }),
        sourcesTricotage({ ecru: ecruRefId, coloris: ecruColoris, ligne: ligneId }).then((xs) => xs.filter((x) => x.lot === lot)),
      ])
      const tenu = round2c(etat.actuel + tricots.reduce((x, t) => x + t.mien, 0))
      const delta = round2c(parsed.data.kg - tenu)
      if (delta < -0.005) {
        let moins = -delta
        const duLot = Math.min(moins, etat.actuel)
        if (duLot > 0.005) {
          await fixerReservation({ ligneClient: ligneId, source: { kind: 'lot', id: lot }, kg: round2c(etat.actuel - duLot), ...qui })
          moins = round2c(moins - duLot)
        }
        for (const t of [...tricots].sort((a, b) => b.mien - a.mien)) {
          if (!(moins > 0.005)) break
          const x = Math.min(moins, t.mien)
          await fixerFilEnTricotage({ ligne: ligneId, lsst: t.lsst, lot, kg: round2c(t.mien - x), arbitrage: false, ...qui })
          moins = round2c(moins - x)
        }
      } else if (delta > 0.005) {
        if (delta > besoin.encorePossible + 0.05) {
          res.status(409).json({ error: 'au_dela_du_besoin', message: `La ligne ne peut réserver que ${fmt(Math.max(0, besoin.encorePossible))} kg de plus de ce fil.` })
          return
        }
        let reste = delta
        const prend = (max: number) => { const x = round2c(Math.max(0, Math.min(reste, max))); reste = round2c(reste - x); return x }
        const prises = tricots.map((t) => ({ t, stock: prend(t.libre), autres: 0 }))
        const duLot = prend(etat.libre)
        for (const p of prises) p.autres = prend(p.t.autres)
        const autreEcru = reste
        const planLot = autreEcru > 0.005
          ? await arbitrageLot({ lot, ligneId, kg: round2c(etat.actuel + duLot + autreEcru), ecruRefId, ecruColoris })
          : null
        if (planLot && !planLot.plan?.ok) {
          const possible = round2c(delta - autreEcru + (planLot.plan?.libere ?? 0))
          res.status(409).json({ error: 'libre_insuffisant', message: `Ce lot ne peut donner que ${fmt(possible)} kg de plus à la ligne.` })
          return
        }
        const arbitrages = prises.filter((p) => p.autres > 0.005)
        if ((arbitrages.length > 0 || planLot) && !parsed.data.arbitrage) {
          const effets = []
          for (const p of arbitrages) {
            // Beyond what the order knits for the stock: it answers with the plan, nothing written.
            const r = await fixerFilEnTricotage({ ligne: ligneId, lsst: p.t.lsst, lot, kg: round2c(p.t.mien + p.stock + p.autres), arbitrage: false, ...qui })
            if (r.arbitrage) effets.push(...await effetsLisibles(r.arbitrage.effets, r.arbitrage.cibles.map((c) => ({ ...c, ecru: ecruRefId, coloris: ecruColoris[0] ?? 0 }))))
          }
          if (planLot?.plan) effets.push(...await effetsLisibles(planLot.plan.effets, planLot.cibles))
          const libre = round2c(delta - autreEcru - arbitrages.reduce((x, p) => x + p.autres, 0))
          res.status(409).json({
            error: 'arbitrage_requis',
            message: `Ce lot n'a que ${fmt(libre)} kg que personne ne tient : ${fmt(delta - libre)} kg sont à reprendre.`,
            arbitrage: { libre, kg: round2c(delta - libre), effets },
          })
          return
        }
        for (const p of prises) {
          if (!(p.stock + p.autres > 0.005)) continue
          await fixerFilEnTricotage({ ligne: ligneId, lsst: p.t.lsst, lot, kg: round2c(p.t.mien + p.stock + p.autres), arbitrage: true, ...qui })
        }
        if (planLot?.plan) {
          await appliquerArbitrage(planLot.plan.effets)
          const numero = (await reservationsClient([ligneId])).commandeNumByLcc.get(ligneId)
          for (const e of planLot.plan.effets) {
            await noterCommandeSst({
              idcommande: e.commande,
              evenement: 'etat',
              detail: `Quantité ramenée de ${fmt(e.deQuantite)} à ${fmt(e.aQuantite)} kg : ${fmt(e.fil)} kg de fil repris pour la commande client ${numero ?? ''}`.trim(),
              par: req.userId ? { id: req.userId, nom: par ?? '' } : null,
            })
          }
        }
        if (duLot + autreEcru > 0.005) {
          await fixerReservation({ ligneClient: ligneId, source: { kind: 'lot', id: lot }, kg: round2c(etat.actuel + duLot + autreEcru), max: besoin.encorePossible, ...qui })
        }
      }
      await leverFilSiCouvert(ctx, qui)
      res.json({ ok: true })
      return
    }
    await fixerReservation({
      ligneClient: ligneId,
      source: { kind: 'commande', id: parsed.data.IDref_fil_commande! },
      kg: parsed.data.kg,
      max: besoin.encorePossible,
      parId: req.userId ?? 0,
      par,
    })
    await leverFilSiCouvert(ctx, { parId: req.userId ?? 0, par })
    res.json({ ok: true })
  } catch (err) {
    if (err instanceof RefusArbitrage) { res.status(409).json({ error: err.code, message: err.message }); return }
    if (err instanceof RefusReservation) { res.status(409).json({ error: err.code, message: err.message }); return }
    console.error('Error setting a yarn reservation:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.get('/:id/lignes/:ligneId/expeditions', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx) { res.status(404).json({ error: 'Line not found or does not belong to commande' }); return }
    const dim = lineDim(ctx.unite) as 'metrage' | 'poids'
    const base = { dim, unite_label: uniteLabel(ctx.unite), expeditions: [] as any[] }
    if (ctx.kind === 'none') { res.json(base); return }

    const le = await query<{ IDligne_expedition: number; IDexpedition: number }>(
      `SELECT IDligne_expedition, IDexpedition FROM ligne_expedition WHERE IDligne_commande_client = ${ligneId}`,
    )
    const leIds = le.map((r) => Number(r.IDligne_expedition)).filter((x) => x > 0)
    const expByLe = new Map(le.map((r) => [Number(r.IDligne_expedition), Number(r.IDexpedition)]))
    const expIds = Array.from(new Set(le.map((r) => Number(r.IDexpedition)).filter((x) => x > 0)))
    if (expIds.length === 0) { res.json(base); return }

    // DATE is a reserved word → alias (same quirk as the Expéditions screen).
    const heads = await query<any>(
      `SELECT IDexpedition, DATE AS dexp, est_valide, est_facture, IDtransporteur, IDadresse, inclureRapportQualite
         FROM expedition WHERE IDexpedition IN (${expIds.join(',')})`,
    )

    // This line's rolls on those expeditions.
    const rollsRaw = leIds.length === 0 ? [] : ctx.kind === 'fini'
      ? await query<any>(
          `SELECT IDstock_fini AS id, numero, lot, poids, metrage, IDmagasin, IDligne_expedition AS le
             FROM stock_fini WHERE IDligne_expedition IN (${leIds.join(',')}) ORDER BY numero`,
        )
      : await query<any>(
          `SELECT IDstock_ecru AS id, numero, lot, poids, metrage, IDmagasin, IDligne_expedition_ETM AS le
             FROM stock_ecru WHERE IDligne_expedition_ETM IN (${leIds.join(',')}) ORDER BY numero`,
        )
    const rollsFixed = await fixEncoding(rollsRaw, ctx.kind === 'fini' ? 'stock_fini' : 'stock_ecru',
      ctx.kind === 'fini' ? 'IDstock_fini' : 'IDstock_ecru', ['numero', 'lot'])

    const [magNames, transNames, adrRows] = await Promise.all([
      resolveMagasinNames((rollsFixed as any[]).map((r) => Number(r.IDmagasin))),
      resolveTransporteurNamesCC(heads.map((h: any) => Number(h.IDtransporteur))),
      (async () => {
        const ids = Array.from(new Set(heads.map((h: any) => Number(h.IDadresse)).filter((x: number) => x > 0)))
        if (ids.length === 0) return new Map<number, { nom: string; ville: string }>()
        const rows = await query<any>(`SELECT IDadresse, nom, ville FROM adresse WHERE IDadresse IN (${ids.join(',')})`)
        const fixed = await fixEncoding(rows, 'adresse', 'IDadresse', ['nom', 'ville'])
        return new Map<number, { nom: string; ville: string }>(
          (fixed as any[]).map((a) => [Number(a.IDadresse), { nom: (a.nom ?? '').toString().trim(), ville: (a.ville ?? '').toString().trim() }]),
        )
      })(),
    ])

    const rollsByExp = new Map<number, any[]>()
    for (const r of rollsFixed as any[]) {
      const expId = expByLe.get(Number(r.le)) ?? 0
      if (expId === 0) continue
      const arr = rollsByExp.get(expId) ?? []
      arr.push({
        id: Number(r.id),
        numero: r.numero ?? null,
        lot: r.lot ?? null,
        poids: round2c(Number(r.poids) || 0),
        metrage: round2c(Number(r.metrage) || 0),
        magasin_nom: Number(r.IDmagasin) > 0 ? (magNames.get(Number(r.IDmagasin)) ?? null) : LIEU_MALTERRE,
      })
      rollsByExp.set(expId, arr)
    }

    base.expeditions = heads
      .map((h: any) => {
        const expId = Number(h.IDexpedition)
        const rolls = rollsByExp.get(expId) ?? []
        const adr = adrRows.get(Number(h.IDadresse))
        return {
          IDexpedition: expId,
          date: h.dexp ?? null,
          est_valide: Number(h.est_valide) || 0,
          est_facture: Number(h.est_facture) || 0,
          inclure_rapport: Number(h.inclureRapportQualite) || 0,
          transporteur_nom: transNames.get(Number(h.IDtransporteur)) ?? '',
          adresse_nom: isAdresseADefinir(h.IDadresse) ? 'À définir' : adr?.nom ?? '',
          adresse_ville: isAdresseADefinir(h.IDadresse) ? '' : adr?.ville ?? '',
          // LIVA #1189 — the BL and the demande de transport refuse it.
          adresse_a_definir: isAdresseADefinir(h.IDadresse),
          nb_rolls: rolls.length,
          poids: round2c(rolls.reduce((s: number, r: any) => s + r.poids, 0)),
          metrage: round2c(rolls.reduce((s: number, r: any) => s + r.metrage, 0)),
          rolls,
        }
      })
      .sort((a: any, b: any) => b.IDexpedition - a.IDexpedition)
    res.json(base)
  } catch (err) {
    console.error('Error fetching line expeditions:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const expedierBody = z.object({
  stockIds: z.array(z.number().int().positive()).min(1),
})

// Quick-ship: legacy Affectation tab "Expédier" — one new expedition for the
// commande carrying the selected (affected, unshipped) rolls of this line.
// Header defaults mirror the Expéditions screen's create: livraison address
// from the commande, carrier from the client, est_valide = 0 (the BL is
// validated from the Expéditions screen).
commandesClientRouter.post('/:id/lignes/:ligneId/expedier', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (await refuseSiEnPreparation(res, commandeId, 'd’expédier')) return
    const parsed = expedierBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind === 'none') { res.status(404).json({ error: 'Ligne non expédiable' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return

    // Keep only rolls affected to this line and not already on an expedition.
    const inIds = parsed.data.stockIds.join(',')
    const rollRows = ctx.kind === 'fini'
      ? await query<any>(
          `SELECT IDstock_fini AS id, IDligne_commande_client AS lcc, IDligne_expedition AS le, IDetat_stock_fini, IDref_fini, numero
             FROM stock_fini WHERE IDstock_fini IN (${inIds})`,
        )
      : await query<any>(
          `SELECT IDstock_ecru AS id, IDligne_commande_client AS lcc, IDligne_expedition_ETM AS le
             FROM stock_ecru WHERE IDstock_ecru IN (${inIds})`,
        )
    const usable = rollRows.filter((r: any) => Number(r.lcc) === ligneId && (Number(r.le) || 0) === 0)
    if (usable.length === 0) { res.status(400).json({ error: 'Aucun rouleau expédiable dans la sélection' }); return }
    // Only validated fini rolls ship (#1235): refuse the whole request rather
    // than silently leave some behind, so the user sees which ones to untick.
    if (ctx.kind === 'fini') {
      const desReception = await refsExpedieesDesReception(usable.map((r: any) => Number(r.IDref_fini)))
      const nonValides = usable.filter((r: any) => !isFiniExpediable(r.IDetat_stock_fini, desReception.has(Number(r.IDref_fini))))
      if (nonValides.length > 0) {
        res.status(409).json(finiNonValideRefus(nonValides.map((r: any) => String(r.numero ?? r.id))))
        return
      }
    }

    // One avis, one place (lib/lieu-expedition.ts): rolls sitting in two places are two pickups,
    // refused before anything is written so the person splits the selection.
    const refusLieu = await refusLieuExpedition({ idExpedition: null, forme: ctx.kind, stockIds: usable.map((r: any) => Number(r.id)) })
    if (refusLieu) { res.status(409).json(refusLieu); return }

    // Header defaults: livraison address from the commande, carrier from the
    // client. donation inherits the commande's flag so material shipped from a
    // donation order never generates a proforma downstream (legacy behavior).
    const cmdRows = await query<{ IDclient: number; IDadresse_livraison: number; donation: number | null }>(
      `SELECT IDclient, IDadresse_livraison, donation FROM commande_client WHERE IDcommande_client = ${commandeId} AND IDsociete = 1`,
    )
    if (cmdRows.length === 0) { res.status(400).json({ error: 'Commande introuvable' }); return }
    const clientRows = await query<{ IDtransporteur: number; inclureRapportQualite: number | null }>(
      `SELECT IDtransporteur, inclureRapportQualite FROM client WHERE IDclient = ${Number(cmdRows[0].IDclient) || 0}`,
    )
    // The rapport de contrôle no longer rides on the BL (LIVA #1304: sent per
    // lot from Qualité › Suivi lots) — the legacy per-shipment flag stays 0.
    const inclureRc = 0
    const today = dateStr(new Date().toISOString().slice(0, 10))
    await query(
      `INSERT INTO expedition (IDsociete, IDcommande_client, IDadresse, IDtransporteur, IDcontact, DATE, donation, affiche_observations, est_valide, est_facture, inclureRapportQualite)
       VALUES (1, ${commandeId}, ${Number(cmdRows[0].IDadresse_livraison) || 0}, ${Number(clientRows[0]?.IDtransporteur) || 0}, 0, '${today}', ${Number(cmdRows[0].donation) === 1 ? 1 : 0}, 1, 0, 0, ${inclureRc})`,
    )
    const expRows = await query<{ IDexpedition: number }>(
      `SELECT IDexpedition FROM expedition WHERE IDcommande_client = ${commandeId} ORDER BY IDexpedition DESC`,
    )
    const expId = Number(expRows[0]?.IDexpedition) || 0
    if (expId <= 0) { res.status(500).json({ error: 'Header insert lookup failed' }); return }

    await query(`INSERT INTO ligne_expedition (IDexpedition, IDligne_commande_client, est_facture) VALUES (${expId}, ${ligneId}, 0)`)
    const leRows = await query<{ IDligne_expedition: number }>(
      `SELECT TOP 1 IDligne_expedition FROM ligne_expedition WHERE IDexpedition = ${expId} AND IDligne_commande_client = ${ligneId} ORDER BY IDligne_expedition DESC`,
    )
    const leId = Number(leRows[0]?.IDligne_expedition) || 0
    if (leId <= 0) { res.status(500).json({ error: "Création de la ligne d'expédition échouée" }); return }

    for (const r of usable) {
      const sid = Number(r.id)
      if (ctx.kind === 'fini') {
        await query(
          `UPDATE stock_fini SET IDligne_expedition = ${leId}
            WHERE IDstock_fini = ${sid} AND IDligne_commande_client = ${ligneId} AND ${FINI_EXPEDIABLE_SQL}
              AND (IDligne_expedition IS NULL OR IDligne_expedition = 0)`,
        )
      } else {
        await query(
          `UPDATE stock_ecru SET IDligne_expedition_ETM = ${leId}
            WHERE IDstock_ecru = ${sid} AND IDligne_commande_client = ${ligneId}
              AND (IDligne_expedition_ETM IS NULL OR IDligne_expedition_ETM = 0)`,
        )
      }
    }

    res.status(201).json({ ok: true, IDexpedition: expId, shipped: usable.length })
  } catch (err) {
    console.error('Error creating expedition from client line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  EXPÉDITIONS DIVERS — per-line drawer + grouped shipment
//  Ports the legacy Commandes › Expédition tab for divers lines (stock
//  disponible + "Expédier" quantity prompt) and the FEN_Expéditions_Groupées
//  modal (one expedition_divers per order, several cartons, articles inside).
//  Writes go through the same expedition_divers model the Clients ›
//  Expéditions screen edits, and through adjustDiversStock so the stock_divers
//  ledger stays in sync with the legacy app.
// ════════════════════════════════════════════════════════

interface DiversLineContext {
  commandeId: number
  ligneId: number
  refId: number
  v1: number
  v2: number
  unite: number
  quantite: number
  prix: number
}

/** Load a divers (type 3) line, refusing anything else. */
async function loadDiversLineContext(commandeId: number, ligneId: number): Promise<DiversLineContext | null> {
  const rows = await query<any>(
    `SELECT IDcommande_client, TYPE AS type_kind, IDreference, IDVariation1, IDVariation2, unite, quantite, prix
     FROM ligne_commande_client WHERE IDligne_commande_client = ${ligneId}`,
  )
  if (rows.length === 0) return null
  const l = rows[0]
  if (Number(l.IDcommande_client) !== commandeId) return null
  if (Number(l.type_kind) !== 3) return null
  return {
    commandeId,
    ligneId,
    refId: Number(l.IDreference) || 0,
    v1: Number(l.IDVariation1) || 0,
    v2: Number(l.IDVariation2) || 0,
    unite: Number(l.unite) || 0,
    quantite: Number(l.quantite) || 0,
    prix: Number(l.prix) || 0,
  }
}

interface DiversCartonOut {
  IDligne_expedition_divers: number
  detail_ligne: string
  items: DiversItem[]
}
interface DiversExpeditionOut {
  IDexpedition_divers: number
  date: string | null
  ref_client: string | null
  est_valide: number
  est_facture: number
  locked: number
  IDtransporteur: number
  transporteur_nom: string
  IDadresse: number
  adresse_nom: string
  adresse_ville: string
  cartons: DiversCartonOut[]
}

/** Every divers shipment attached to a commande, with cartons + articles.
 *  One round-trip per table (headers / cartons / items), newest expedition first. */
async function loadCommandeDiversExpeditions(commandeId: number): Promise<DiversExpeditionOut[]> {
  const expIds = await diversExpeditionIds(commandeId)
  if (expIds.length === 0) return []
  const inExp = expIds.join(',')
  // DATE is a reserved word → alias (same quirk as the Expéditions screen).
  const heads = await query<any>(
    `SELECT IDexpedition_divers, DATE AS dexp, ref_client, est_valide, est_facture, IDtransporteur, IDadresse
       FROM expedition_divers WHERE IDexpedition_divers IN (${inExp})`,
  )
  const headsFixed = await fixEncoding(heads, 'expedition_divers', 'IDexpedition_divers', ['ref_client'])
  const cartonsRaw = await query<any>(
    `SELECT IDligne_expedition_divers, IDexpedition_divers, detail_ligne
       FROM ligne_expedition_divers WHERE IDexpedition_divers IN (${inExp}) ORDER BY IDligne_expedition_divers`,
  )
  const cartonsFixed = await fixEncoding(cartonsRaw, 'ligne_expedition_divers', 'IDligne_expedition_divers', ['detail_ligne'])
  const cartonIds = (cartonsFixed as any[]).map((c) => Number(c.IDligne_expedition_divers)).filter((x) => x > 0)
  const [itemsByCarton, transNames, adrRows] = await Promise.all([
    loadDiversItems(cartonIds),
    resolveTransporteurNamesCC((headsFixed as any[]).map((h) => Number(h.IDtransporteur))),
    (async () => {
      const ids = Array.from(new Set((headsFixed as any[]).map((h) => Number(h.IDadresse)).filter((x: number) => x > 0)))
      if (ids.length === 0) return new Map<number, { nom: string; ville: string }>()
      const rows = await query<any>(`SELECT IDadresse, nom, ville FROM adresse WHERE IDadresse IN (${ids.join(',')})`)
      const fixed = await fixEncoding(rows, 'adresse', 'IDadresse', ['nom', 'ville'])
      return new Map<number, { nom: string; ville: string }>(
        (fixed as any[]).map((a) => [Number(a.IDadresse), { nom: (a.nom ?? '').toString().trim(), ville: (a.ville ?? '').toString().trim() }]),
      )
    })(),
  ])

  const cartonsByExp = new Map<number, DiversCartonOut[]>()
  for (const c of cartonsFixed as any[]) {
    const expId = Number(c.IDexpedition_divers) || 0
    const cid = Number(c.IDligne_expedition_divers) || 0
    const arr = cartonsByExp.get(expId) ?? []
    arr.push({
      IDligne_expedition_divers: cid,
      detail_ligne: stripRtf(c.detail_ligne) ?? '',
      items: itemsByCarton.get(cid) ?? [],
    })
    cartonsByExp.set(expId, arr)
  }

  return (headsFixed as any[])
    .map((h): DiversExpeditionOut => {
      const expId = Number(h.IDexpedition_divers) || 0
      const adr = adrRows.get(Number(h.IDadresse))
      const estFacture = Number(h.est_facture) || 0
      return {
        IDexpedition_divers: expId,
        date: h.dexp ?? null,
        ref_client: h.ref_client ?? null,
        est_valide: Number(h.est_valide) || 0,
        est_facture: estFacture,
        // Facturée → the whole shipment is read-only (same rule as the
        // Expéditions screen; its endpoints reject the writes anyway).
        locked: estFacture === 1 ? 1 : 0,
        IDtransporteur: Number(h.IDtransporteur) || 0,
        transporteur_nom: transNames.get(Number(h.IDtransporteur)) ?? '',
        IDadresse: Number(h.IDadresse) || 0,
        adresse_nom: adr?.nom ?? '',
        adresse_ville: adr?.ville ?? '',
        cartons: cartonsByExp.get(expId) ?? [],
      }
    })
    .sort((a, b) => b.IDexpedition_divers - a.IDexpedition_divers)
}

/** Header defaults for a new expedition_divers on this commande: client +
 *  livraison address + ref_client from the order, carrier from the client
 *  (mirrors the écru/fini quick-ship defaults). */
async function diversExpeditionDefaults(commandeId: number): Promise<
  { IDclient: number; IDadresse: number; IDtransporteur: number; ref_client: string } | null
> {
  const cmdRows = await query<any>(
    `SELECT IDcommande_client, IDclient, IDadresse_livraison, numero, date_commande, ref_client
       FROM commande_client WHERE IDcommande_client = ${commandeId} AND IDsociete = 1`,
  )
  if (cmdRows.length === 0) return null
  const fixed = (await fixEncoding(cmdRows, 'commande_client', 'IDcommande_client', ['ref_client']))[0] as any
  const IDclient = Number(cmdRows[0].IDclient) || 0
  const clientRows = IDclient > 0
    ? await query<{ IDtransporteur: number }>(`SELECT IDtransporteur FROM client WHERE IDclient = ${IDclient}`)
    : []
  // Legacy seeds ref_client with the order's own customer reference, falling
  // back to "Commande C<numero> du <date>" — the label seen on live rows.
  const numero = cmdRows[0].numero != null ? Number(cmdRows[0].numero) : 0
  const fallback = numero > 0
    ? `Commande C${numero}${cmdRows[0].date_commande ? ` du ${formatHfsqlDateFr(cmdRows[0].date_commande)}` : ''}`
    : ''
  return {
    IDclient,
    IDadresse: Number(cmdRows[0].IDadresse_livraison) || 0,
    IDtransporteur: Number(clientRows[0]?.IDtransporteur) || 0,
    ref_client: (fixed?.ref_client ?? '').toString().trim() || fallback,
  }
}

/** Create an expedition_divers for a commande and return its id. */
async function createDiversExpeditionForCommande(commandeId: number): Promise<number> {
  const d = await diversExpeditionDefaults(commandeId)
  if (!d) return 0
  const before = await query<{ m: number | null }>(`SELECT MAX(IDexpedition_divers) AS m FROM expedition_divers`)
  const beforeId = Number(before[0]?.m) || 0
  await query(
    `INSERT INTO expedition_divers (IDclient, ref_client, IDadresse, IDtransporteur, DATE, est_valide, est_facture, IDcommande_client) ` +
      `VALUES (${d.IDclient}, ${sqlText(d.ref_client)}, ${d.IDadresse}, ${d.IDtransporteur}, '${dateStr(new Date().toISOString().slice(0, 10))}', 0, 0, ${commandeId})`,
  )
  const rows = await query<{ id: number }>(
    `SELECT TOP 1 IDexpedition_divers AS id FROM expedition_divers WHERE IDexpedition_divers > ${beforeId} ORDER BY IDexpedition_divers DESC`,
  )
  return Number(rows[0]?.id) || 0
}

/** First carton of an expedition, creating "CARTON 1" when there is none. */
async function ensureDiversCarton(expId: number): Promise<number> {
  const existing = await query<{ IDligne_expedition_divers: number }>(
    `SELECT IDligne_expedition_divers FROM ligne_expedition_divers WHERE IDexpedition_divers = ${expId} ORDER BY IDligne_expedition_divers`,
  )
  const ids = existing.map((r) => Number(r.IDligne_expedition_divers)).filter((x) => x > 0)
  if (ids.length > 0) return ids[ids.length - 1]
  const before = await query<{ m: number | null }>(`SELECT MAX(IDligne_expedition_divers) AS m FROM ligne_expedition_divers`)
  const beforeId = Number(before[0]?.m) || 0
  await query(
    `INSERT INTO ligne_expedition_divers (IDexpedition_divers, detail_ligne) VALUES (${expId}, ${sqlText(wrapRtf('CARTON 1'))})`,
  )
  const rows = await query<{ id: number }>(
    `SELECT TOP 1 IDligne_expedition_divers AS id FROM ligne_expedition_divers WHERE IDligne_expedition_divers > ${beforeId} ORDER BY IDligne_expedition_divers DESC`,
  )
  return Number(rows[0]?.id) || 0
}

// Drawer payload for a divers line: the article it names, what's on hand, what
// already shipped, and the cartons carrying it.
commandesClientRouter.get('/:id/lignes/:ligneId/divers', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadDiversLineContext(commandeId, ligneId)
    if (!ctx) { res.status(404).json({ error: 'Ligne divers introuvable' }); return }

    const key = diversKey(ctx.refId, ctx.v1, ctx.v2)
    const [refRows, varLabels, stockMap, expeditions] = await Promise.all([
      ctx.refId > 0
        ? query<any>(`SELECT IDref_divers, designation FROM ref_divers WHERE IDref_divers = ${ctx.refId}`)
        : Promise.resolve([]),
      resolveDiversVariations([ctx.v1, ctx.v2]),
      diversStockByArticle([ctx.refId]),
      loadCommandeDiversExpeditions(commandeId),
    ])
    const refFixed = (await repairAliased(refRows as any[], 'ref_divers', 'IDref_divers', { designation: 'designation' }))[0] as any

    // Keep only the cartons that actually carry this line's article, and expose
    // the matching item so the drawer can show its quantity + price.
    const scoped = expeditions
      .map((e) => ({
        ...e,
        cartons: e.cartons
          .map((c) => ({
            ...c,
            items: c.items.filter((i) => diversKey(i.IDref_divers, i.IDVariation1, i.IDVariation2) === key),
          }))
          .filter((c) => c.items.length > 0),
      }))
      .filter((e) => e.cartons.length > 0)

    const expedie = scoped.reduce(
      (s, e) => s + e.cartons.reduce((cs, c) => cs + c.items.reduce((is, i) => is + i.quantite, 0), 0),
      0,
    )

    res.json({
      IDligne_commande_client: ligneId,
      IDref_divers: ctx.refId,
      ref_designation: (refFixed?.designation ?? '').toString(),
      IDVariation1: ctx.v1,
      variation1_label: ctx.v1 > 0 ? (varLabels.get(ctx.v1) ?? null) : null,
      IDVariation2: ctx.v2,
      variation2_label: ctx.v2 > 0 ? (varLabels.get(ctx.v2) ?? null) : null,
      unite: ctx.unite,
      unite_label: uniteLabel(ctx.unite),
      prix: round2c(ctx.prix),
      quantite_commandee: round2c(ctx.quantite),
      quantite_expediee: round2c(expedie),
      // stock_divers on-hand for this exact article; null = no ledger row
      // (the combo is untracked — legacy opens rows from Gestion Stock Divers).
      stock_disponible: stockMap.has(key) ? round2c(stockMap.get(key)!) : null,
      expeditions: scoped,
    })
  } catch (err) {
    console.error('Error fetching divers line shipments:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const expedierDiversBody = z.object({
  quantite: z.number().positive(),
  /** Target shipment. Omitted / 0 → append to the order's open (non-facturée)
   *  shipment, creating one when there is none. */
  IDexpedition_divers: z.number().int().nonnegative().optional(),
  IDligne_expedition_divers: z.number().int().nonnegative().optional(),
})

// Quick-ship a divers line — the legacy "Expédier" button + quantity prompt.
commandesClientRouter.post('/:id/lignes/:ligneId/expedier-divers', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (await refuseSiEnPreparation(res, commandeId, 'd’expédier')) return
    const parsed = expedierDiversBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const ctx = await loadDiversLineContext(commandeId, ligneId)
    if (!ctx) { res.status(404).json({ error: 'Ligne divers introuvable' }); return }
    if (ctx.refId <= 0) { res.status(400).json({ error: 'Ligne sans référence divers' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return
    const qty = round2c(parsed.data.quantite)
    if (!(qty > 0)) { res.status(400).json({ error: 'Quantité invalide' }); return }
    // Nothing leaves without stock (lib/stock-divers-dispo.ts) — asked before the avis and its carton
    // are created, so a refusal leaves no empty shipment behind.
    const refusStock = await refusStockDivers([{ ref: ctx.refId, v1: ctx.v1, v2: ctx.v2, quantite: qty }])
    if (refusStock) { res.status(409).json(refusStock); return }

    // Target carton: explicit, else the last carton of the order's open
    // shipment, else a fresh shipment + CARTON 1.
    let cartonId = Number(parsed.data.IDligne_expedition_divers) || 0
    let expId = Number(parsed.data.IDexpedition_divers) || 0
    if (cartonId > 0) {
      const owner = await query<{ IDexpedition_divers: number }>(
        `SELECT IDexpedition_divers FROM ligne_expedition_divers WHERE IDligne_expedition_divers = ${cartonId}`,
      )
      expId = Number(owner[0]?.IDexpedition_divers) || 0
      if (expId <= 0) { res.status(400).json({ error: 'Carton introuvable' }); return }
    }
    if (expId <= 0) {
      const open = (await loadCommandeDiversExpeditions(commandeId)).find((e) => e.locked === 0)
      expId = open?.IDexpedition_divers ?? 0
    }
    if (expId <= 0) {
      expId = await createDiversExpeditionForCommande(commandeId)
      if (expId <= 0) { res.status(500).json({ error: "Création de l'expédition échouée" }); return }
    }
    // The shipment must belong to this order and not be invoiced.
    const head = await query<{ IDcommande_client: number; est_facture: number | null }>(
      `SELECT IDcommande_client, est_facture FROM expedition_divers WHERE IDexpedition_divers = ${expId}`,
    )
    if (head.length === 0 || Number(head[0].IDcommande_client) !== commandeId) {
      res.status(400).json({ error: 'Expédition hors de cette commande' }); return
    }
    if (Number(head[0].est_facture) === 1) {
      res.status(409).json({ error: 'expedition_facturee', message: 'Expédition facturée — non modifiable.' }); return
    }
    if (cartonId <= 0) cartonId = await ensureDiversCarton(expId)
    if (cartonId <= 0) { res.status(500).json({ error: 'Création du carton échouée' }); return }

    // unite comes from the catalog (ref_divers), price from the order line —
    // that's what the customer is billed, and what live rows carry.
    const refRows = await query<{ unite: number | null }>(`SELECT IDref_divers, unite FROM ref_divers WHERE IDref_divers = ${ctx.refId}`)
    if (refRows.length === 0) { res.status(400).json({ error: 'Référence divers introuvable' }); return }
    await query(
      `INSERT INTO ref_divers_expedie (IDligne_expedition_divers, designation, quantite, unite, prix, IDref_divers, IDVariation1, IDVariation2) ` +
        `VALUES (${cartonId}, '', ${qty}, ${Number(refRows[0].unite) || 0}, ${round2c(ctx.prix)}, ${ctx.refId}, ${ctx.v1}, ${ctx.v2})`,
    )
    await adjustDiversStock(ctx.refId, ctx.v1, ctx.v2, -qty)

    res.status(201).json({ ok: true, IDexpedition_divers: expId, IDligne_expedition_divers: cartonId, quantite: qty })
  } catch (err) {
    console.error('Error shipping divers line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Grouped-shipment payload: every divers shipment of the order with its
// cartons and articles, plus the order's shippable lines and their remainders.
commandesClientRouter.get('/:id/expeditions-divers', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const lignesRaw = await query<any>(
      `SELECT IDligne_commande_client, TYPE AS type_kind, IDreference, IDVariation1, IDVariation2, quantite, unite, prix
         FROM ligne_commande_client WHERE IDcommande_client = ${id} ORDER BY IDligne_commande_client`,
    )
    const diversLines = (lignesRaw as any[]).filter((l) => Number(l.type_kind) === 3)
    const refIds = Array.from(new Set(diversLines.map((l) => Number(l.IDreference) || 0).filter((x) => x > 0)))

    const [expeditions, shipped, stock, varLabels, refRows, defaults] = await Promise.all([
      loadCommandeDiversExpeditions(id),
      diversLines.length > 0 ? diversShippedByArticle(id) : Promise.resolve(new Map<string, number>()),
      diversStockByArticle(refIds),
      resolveDiversVariations(diversLines.flatMap((l) => [Number(l.IDVariation1) || 0, Number(l.IDVariation2) || 0])),
      refIds.length > 0
        ? query<any>(`SELECT IDref_divers, designation FROM ref_divers WHERE IDref_divers IN (${refIds.join(',')})`)
        : Promise.resolve([]),
      diversExpeditionDefaults(id),
    ])
    const refFixed = await repairAliased(refRows as any[], 'ref_divers', 'IDref_divers', { designation: 'designation' })
    const refName = new Map<number, string>()
    for (const r of refFixed as any[]) refName.set(Number(r.IDref_divers), (r.designation ?? '').toString())

    const lignes = diversLines.map((l) => {
      const refId = Number(l.IDreference) || 0
      const v1 = Number(l.IDVariation1) || 0
      const v2 = Number(l.IDVariation2) || 0
      const key = diversKey(refId, v1, v2)
      const commandee = round2c(Number(l.quantite) || 0)
      const expediee = round2c(shipped.get(key) ?? 0)
      return {
        IDligne_commande_client: Number(l.IDligne_commande_client),
        IDref_divers: refId,
        ref_designation: refName.get(refId) ?? '',
        IDVariation1: v1,
        variation1_label: v1 > 0 ? (varLabels.get(v1) ?? null) : null,
        IDVariation2: v2,
        variation2_label: v2 > 0 ? (varLabels.get(v2) ?? null) : null,
        unite: Number(l.unite) || 0,
        unite_label: uniteLabel(l.unite),
        prix: round2c(Number(l.prix) || 0),
        quantite_commandee: commandee,
        quantite_expediee: expediee,
        reste: round2c(Math.max(0, commandee - expediee)),
        stock_disponible: stock.has(key) ? round2c(stock.get(key)!) : null,
      }
    })

    res.json({ lignes, expeditions, defaults })
  } catch (err) {
    console.error('Error fetching commande divers expeditions:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Open a new grouped shipment on this order (header seeded from the order).
commandesClientRouter.post('/:id/expeditions-divers', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (await refuseSiEnPreparation(res, id, 'd’expédier')) return
    if (refuseIfSoldee(res, await loadCommandeSoldee(id))) return
    const expId = await createDiversExpeditionForCommande(id)
    if (expId <= 0) { res.status(400).json({ error: 'Commande introuvable' }); return }
    await ensureDiversCarton(expId)
    res.status(201).json({ ok: true, IDexpedition_divers: expId })
  } catch (err) {
    console.error('Error creating commande divers expedition:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.get('/:id/lignes/:ligneId/supply/ennoblissement/available-by-location', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'fini') { res.status(404).json({ error: 'Fini line not found' }); return }
    res.json(await fetchEnnoLocations(ctx))
  } catch (err) {
    console.error('Error fetching ennoblissement locations:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const ennoOrderBody = z.object({
  IDsous_traitant: z.number().int().positive(),
  date_commande: z.string().optional(),
  date_livraison: z.string().optional(),
  /** The dyer order's comment (commande_sous_traitant.commentaire, RTF like the Sous-traitants screen writes it). */
  commentaire: z.string().max(4000).optional(),
  stockEcruIds: z.array(z.number().int().positive()).min(1),
  /** Ignored since 2026-10-28 (was LIVA #1115's per-roll « lien »): the order no longer reserves.
   *  A roll already reserved to the line is dyed for it, a free roll for the stock. */
  linkStockEcruIds: z.array(z.number().int().positive()).optional(),
  /** The order goes out « en urgence » (lib/urgence-sst.ts): the date wished. */
  urgence: z.object({
    date_souhaitee: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    note: z.string().max(1000).optional(),
  }).optional(),
})

commandesClientRouter.post('/:id/lignes/:ligneId/supply/ennoblissement/orders', async (req: Request, res: Response) => {
  try {
    const commandeId = parseInt(req.params.id, 10)
    const ligneId = parseInt(req.params.ligneId, 10)
    if (isNaN(commandeId) || isNaN(ligneId)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (await refuseSiEnPreparation(res, commandeId, 'd’envoyer à l’ennoblisseur')) return
    const parsed = ennoOrderBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const d = parsed.data
    const ctx = await loadClientLineContext(commandeId, ligneId)
    if (!ctx || ctx.kind !== 'fini') { res.status(404).json({ error: 'Fini line not found' }); return }
    if (refuseIfSoldee(res, await loadCommandeSoldee(commandeId))) return

    // Resolve the fini's écru ref + rendement (line ↔ dye trace).
    const refRows = await query<{ IDref_ecru: number | null; rendement: number | null }>(
      `SELECT IDref_ecru, rendement FROM ref_fini WHERE IDref_fini = ${ctx.refId}`,
    )
    const ecruRefId = Number(refRows[0]?.IDref_ecru) || 0
    const rendement = Number(refRows[0]?.rendement) || 0
    if (ecruRefId <= 0) { res.status(400).json({ error: 'Fini ref has no écru ref' }); return }
    // The dyer line copies the client line's coloris (LIVA #1215).
    if (!(ctx.coloriId > 0)) {
      res.status(400).json({ error: 'coloris_requis', message: "La ligne n'a pas de coloris : choisissez-en un avant de lancer l'ennoblissement." })
      return
    }

    // Keep only selected rolls that are this écru ref, still free of a dyer
    // affectation, and not reserved to a donation commande (defensive against
    // a stale client cache).
    const rollRows = await query<{
      IDstock_ecru: number; IDref_ecru: number; poids: number | null
      IDref_commande_affectation: number | null; IDcommande_donation: number | null; IDligne_commande_client: number | null
    }>(
      `SELECT IDstock_ecru, IDref_ecru, poids, IDref_commande_affectation, IDcommande_donation, IDligne_commande_client
         FROM stock_ecru WHERE IDstock_ecru IN (${d.stockEcruIds.join(',')})`,
    )
    const usable = rollRows.filter(
      (r) =>
        Number(r.IDref_ecru) === ecruRefId &&
        (Number(r.IDref_commande_affectation) || 0) === 0 &&
        (Number(r.IDcommande_donation) || 0) === 0,
    )
    if (usable.length === 0) { res.status(400).json({ error: 'No usable rolls in selection' }); return }
    // Reserving and ordering are two gestures (decision Vincent 2026-10-28): the order dyes the écru
    // reserved to the line (Ennoblissement tab, top zone); free pieces may only go on top, for the
    // stock. No reserved piece, no order from the line. Pieces reserved to ANOTHER client line of the
    // same article may ride along, any client (2026-11-02, lib/enno-autres-lignes.ts), when that
    // line's order could have sent them itself.
    const lcc = (r: { IDligne_commande_client: number | null }) => Number(r.IDligne_commande_client) || 0
    const autresIds = [...new Set(usable.map(lcc).filter((l) => l !== 0 && l !== ligneId))]
    const autres = await chargerAutresLignes(autresIds, { ref: ctx.refId, coloris: ctx.coloriId })
    for (const id of autresIds) {
      const a = autres.get(id)
      if (!a || a.raison) {
        res.status(409).json({ error: 'piece_reservee', message: a ? `Une pièce choisie est réservée à la commande ${a.numero} (${a.raison}).` : 'Une pièce choisie est réservée à une autre ligne.' })
        return
      }
    }
    if (!usable.some((r) => lcc(r) === ligneId)) {
      res.status(409).json({ error: 'sans_matiere_reservee', message: "Aucune pièce réservée à la ligne : réservez d'abord le tombé de métier (onglet Ennoblissement), puis lancez l'ennoblissement. Pour du stock seul, passez par Sous-traitants › Ennoblissement." })
      return
    }
    // A roll already promised to a line of another article/coloris keeps that
    // reservation here — it would be dyed into the wrong product (LIVA #1261).
    const misfits = await findReservationMisfits(usable.map((r) => Number(r.IDstock_ecru)), { ref: ctx.refId, coloris: ctx.coloriId })
    if (misfits.length > 0) {
      res.status(409).json({ error: RESERVATION_MISFIT_ERROR, message: misfitMessage(misfits, 'Ennoblissement refusé') })
      return
    }
    const totalPoids = usable.reduce((s, r) => s + (Number(r.poids) || 0), 0)

    // ── Create the dyer order header. Ennoblisseurs are external sous-
    //    traitants → NO TRM cross-ledger mirror (and no bridge-storm risk).
    //    IDcommande_client / IDligne_commande_client are the provenance
    //    back-pointers legacy's CreerCommandeEnnoblissement writes (3 830 of
    //    4 812 dyer orders carry them); nothing in ETM reads them, the WinDev
    //    sous-traitant screen does.
    const dateCmd = dateStr(d.date_commande ?? '')
    // Born « en urgence »: the date wished is checked BEFORE anything is written (a dyer is never asked
    // under its floor, lib/urgence-sst.ts) — afterwards the order would exist without its urgency.
    if (d.urgence) {
      const refus = await refusUrgenceNouvelleLigne({
        typeLigne: 2, idsousTraitant: d.IDsous_traitant, commandeLe: dateCmd || aujourdhuiYmd(), dateSouhaitee: d.urgence.date_souhaitee,
      })
      if (refus) { res.status(400).json({ error: 'date_souhaitee_invalide', message: refus }); return }
    }
    // Header addresses = the dyer's defaults (this insert wrote 0/0 until
    // 2026-09-14: 12 MATEL orders since July printed without any address).
    const adr = await resolveSstAdresses(d.IDsous_traitant)
    await query(
      `INSERT INTO commande_sous_traitant
       (IDsous_traitant, date_commande, est_soldee, commentaire, journal,
        IDadresse_sous_traitant, IDadresse_livraison, IDdossier, IDcommande_client, IDligne_commande_client)
       VALUES (${d.IDsous_traitant}, '${dateCmd}', 0, '${esc(wrapRtf(d.commentaire?.trim() ?? ''))}', '',
               ${adr.principal}, ${adr.livraison}, 0, ${commandeId}, ${ligneId})`,
    )
    const hdr = await query<{ IDcommande_sous_traitant: number }>(
      `SELECT IDcommande_sous_traitant FROM commande_sous_traitant
        WHERE IDsous_traitant = ${d.IDsous_traitant} ORDER BY IDcommande_sous_traitant DESC`,
    )
    const newCmdId = Number(hdr[0]?.IDcommande_sous_traitant) || 0
    if (newCmdId <= 0) { res.status(500).json({ error: 'Header insert lookup failed' }); return }

    // ── Create the single ennoblisseur line (type=2). quantite is the metrage
    //    to dye (Ml = Σ écru poids × raw rendement); unite=0 + prix=€/Kg match
    //    how the Sous-traitants screen stores ennoblisseur lines. A fresh order
    //    has not been sent → sstatut starts Non_Envoye.
    const dateLiv = dateStr(d.date_livraison ?? '')
    const quantiteMl = Math.round(totalPoids * rendement * 100) / 100
    await query(
      `INSERT INTO ligne_commande_sous_traitant
       (IDcommande_sous_traitant, type, IDreference, IDColoris, quantite, unite, prix,
        date_livraison, date_delai, sstatut, commentaire)
       VALUES (${newCmdId}, 2, ${ctx.refId}, ${ctx.coloriId}, ${quantiteMl}, 0, 0,
               '${dateLiv}', '${dateLiv}', 'Non_Envoye', '')`,
    )
    const lineRows = await query<{ IDligne_commande_sous_traitant: number }>(
      `SELECT IDligne_commande_sous_traitant FROM ligne_commande_sous_traitant
        WHERE IDcommande_sous_traitant = ${newCmdId} ORDER BY IDligne_commande_sous_traitant DESC`,
    )
    const newLineId = Number(lineRows[0]?.IDligne_commande_sous_traitant) || 0
    if (newLineId <= 0) { res.status(500).json({ error: 'Line insert lookup failed' }); return }

    // ── Affect rolls to the new dyer line. The reservations stay as they are: the line's pieces are
    //    dyed for it, the free ones for the stock (« disponible » on the Ennoblissement tab).
    for (const r of usable) {
      await query(`UPDATE stock_ecru SET IDref_commande_affectation = ${newLineId} WHERE IDstock_ecru = ${Number(r.IDstock_ecru)}`)
    }
    const linked = usable.filter((r) => lcc(r) === ligneId).length

    // ── Auto-price (best-effort: stays 0 when the dyer has no tariff data).
    let prix = 0
    try {
      prix = await calcTarifSST({
        xPoids: totalPoids,
        IDsous_traitant: d.IDsous_traitant,
        IDref_fini: ctx.refId,
        IDref_fini_colori: ctx.coloriId,
      })
      if (prix > 0) {
        await query(`UPDATE ligne_commande_sous_traitant SET prix = ${n(prix)} WHERE IDligne_commande_sous_traitant = ${newLineId}`)
      }
    } catch (e) {
      console.error('[enno-order] auto-price failed for line', newLineId, e)
    }

    // The dyeing is launched for every line whose pieces go: a launch date that held it is over
    // (lib/lancement-ligne.ts).
    const par = req.userId ? await nomUtilisateur(req.userId) : null
    for (const l of [ligneId, ...autresIds]) {
      await leverAuLancement({ ligneId: l, etape: 'ennoblissement', parId: req.userId ?? 0, par })
    }

    // Born « en urgence »: asked with the order. The order exists whatever happens here.
    let urgenceErreur: string | undefined
    if (d.urgence && req.userId !== undefined) {
      try {
        await demanderUrgence({
          idcommande: newCmdId, idligne: newLineId, dateSouhaitee: d.urgence.date_souhaitee, note: d.urgence.note,
          par: { id: req.userId, nom: par }, aujourdhui: `${aujourdhuiYmd().slice(0, 4)}-${aujourdhuiYmd().slice(4, 6)}-${aujourdhuiYmd().slice(6, 8)}`,
        })
      } catch (e) {
        urgenceErreur = e instanceof UrgenceRefusee ? e.message : 'L’urgence n’a pas pu être notée.'
        if (!(e instanceof UrgenceRefusee)) console.error('Error recording urgency on a new dyer order:', e)
      }
    }

    res.status(201).json({
      ok: true,
      ...(urgenceErreur ? { urgence_erreur: urgenceErreur } : {}),
      IDcommande_sous_traitant: newCmdId,
      IDligne_commande_sous_traitant: newLineId,
      affected: usable.length,
      linked,
      autres_lignes: autresIds.length,
      prix,
    })
  } catch (err) {
    console.error('Error creating ennoblisseur order from client line:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  PDF  (bon de commande client)
// ════════════════════════════════════════════════════════

async function loadModePaiementLabel(id: number): Promise<string | null> {
  if (!(id > 0)) return null
  const rows = await query<{ libelle: string | null }>(`SELECT IDmode_paiement, libelle FROM mode_paiement WHERE IDmode_paiement = ${id}`)
  const fixed = await fixEncoding(rows, 'mode_paiement', 'IDmode_paiement', ['libelle'])
  return (fixed[0]?.libelle ?? null) as string | null
}

async function loadEcheanceLabel(id: number): Promise<string | null> {
  if (!(id > 0)) return null
  const rows = await query<{ libelle: string | null }>(`SELECT IDecheance, libelle FROM echeance WHERE IDecheance = ${id}`)
  const fixed = await fixEncoding(rows, 'echeance', 'IDecheance', ['libelle'])
  return (fixed[0]?.libelle ?? null) as string | null
}

export async function buildClientPdfData(id: number): Promise<CommandeClientPdfData | null> {
  const rows = await query<any>(`SELECT * FROM commande_client WHERE IDcommande_client = ${id}`)
  if (rows.length === 0) return null
  const fixedHeader = await fixEncoding(rows, 'commande_client', 'IDcommande_client', ['ref_client', 'commentaire'])
  const h = fixedHeader[0] as any
  h.commentaire = stripRtf(h.commentaire) || null

  const IDclient = Number(h.IDclient) || 0
  const [clientNames, adrLivRows, adrFacRows, lignesRaw, tvaRate, modePaiement, echeance] = await Promise.all([
    resolveClientNames([IDclient]),
    h.IDadresse_livraison ? query(`SELECT IDadresse, nom, adresse1, adresse2, adresse3, cp, ville, pays FROM adresse WHERE IDadresse = ${n(h.IDadresse_livraison)}`) : Promise.resolve([]),
    h.IDadresse_facturation ? query(`SELECT IDadresse, nom, adresse1, adresse2, adresse3, cp, ville, pays FROM adresse WHERE IDadresse = ${n(h.IDadresse_facturation)}`) : Promise.resolve([]),
    query<any>(
      `SELECT IDligne_commande_client, TYPE AS type_kind, IDreference, IDcolori, IDVariation1, IDVariation2,
              quantite, unite, prix, date_livraison, IDetude_col
       FROM ligne_commande_client WHERE IDcommande_client = ${id} ORDER BY IDligne_commande_client`,
    ),
    // The client's own rate, NOT the ETM default — an "Exonération" client
    // (export) must be billed at 0 % on every document (lib/tva.ts).
    loadClientTvaRate(IDclient),
    loadModePaiementLabel(Number(h.IDmode_paiement) || 0),
    loadEcheanceLabel(Number(h.IDecheance) || 0),
  ])

  // 795 « A Définir » reads as one clean label (LIVA #1189).
  const adrLiv = withAdresseADefinir((await fixEncoding(adrLivRows, 'adresse', 'IDadresse', ['nom', 'adresse1', 'adresse2', 'adresse3', 'ville', 'pays']))[0] ?? null)
  const adrFac = (await fixEncoding(adrFacRows, 'adresse', 'IDadresse', ['nom', 'adresse1', 'adresse2', 'adresse3', 'ville', 'pays']))[0] ?? null
  const lignesFixed = lignesRaw as any[]
  const diversVariations = (l: any) => [Number(l.IDVariation1) || 0, Number(l.IDVariation2) || 0]
  const [maps, variationLabels] = await Promise.all([
    resolveLineLabels(lignesFixed.map((l) => ({
      IDreference: Number(l.IDreference) || 0, IDcolori: Number(l.IDcolori) || 0, type_kind: Number(l.type_kind) || 0,
    }))),
    resolveDiversVariations(lignesFixed.filter((l) => Number(l.type_kind) === 3).flatMap(diversVariations)),
  ])

  const lignes = lignesFixed.map((l) => {
    const typeKind = Number(l.type_kind) || 0
    const refId = Number(l.IDreference) || 0
    const colId = Number(l.IDcolori) || 0
    const resolved = resolveRefLabel(maps, refId, typeKind)
    const qty = Number(l.quantite) || 0
    const prix = Number(l.prix) || 0
    const dateLivraison = formatHfsqlDateFr(l.date_livraison)
    // A divers article has no coloris: its variations (couleur, taille…) take
    // that slot, joined like the invoice line (LIVA #1299).
    const coloris = typeKind === 3
      ? diversVariations(l).map((v) => (v > 0 ? (variationLabels.get(v) ?? '').trim() : '')).filter(Boolean).join(' - ')
      : colId === 0 && (Number(l.IDetude_col) || 0) > 0
        ? LIBELLE_COLORIS_EN_ETUDE
        : resolveColorisLabel(maps, colId, typeKind, refId)
    return {
      ref_label: resolved.label || null,
      colori_reference: coloris || null,
      quantite: qty,
      unite_label: uniteLabel(l.unite),
      prix,
      montant: qty * prix,
      date_livraison: dateLivraison,
      // Validated without a date while its coloris is studied: the confirmation says when it will come.
      mention: typeKind === 2 && attendEtude(l.IDetude_col, colId) && !dateLivraison ? MENTION_DELAI_EN_ETUDE : null,
    }
  })

  const cleanAddr = (a: any | null) => a ? {
    nom: cleanAddrField(a.nom), adresse1: cleanAddrField(a.adresse1), adresse2: cleanAddrField(a.adresse2),
    adresse3: cleanAddrField(a.adresse3), cp: cleanAddrField(a.cp), ville: cleanAddrField(a.ville), pays: cleanAddrField(a.pays),
  } : null

  return {
    numero: String(h.numero ?? id),
    dateCommande: formatHfsqlDateLongFr(h.date_commande),
    clientNom: clientNames.get(IDclient) ?? '',
    refClient: (h.ref_client ?? null) as string | null,
    adresseFacturation: cleanAddr(adrFac),
    adresseLivraison: cleanAddr(adrLiv),
    modePaiement: modePaiement,
    echeance: echeance,
    commentaire: h.commentaire ?? null,
    remise: Number(h.remise) || 0,
    fraisPort: Number(h.frais_port) || 0,
    tvaRate,
    mentionTva: await loadMentionTva(tvaRate, (adrFac ?? adrLiv)?.pays as string | null | undefined, IDclient),
    // ETS Malterre's CGV acceptance mention (lib/cgv.ts) — TRM's builder
    // renders the same template without it.
    mentionCgv: CGV_MENTION,
    lignes,
  }
}

export async function renderClientPdfBuffer(data: CommandeClientPdfData): Promise<Buffer> {
  return renderToBuffer(
    React.createElement(CommandeClientPdf, { data }) as unknown as React.ReactElement<
      import('@react-pdf/renderer').DocumentProps
    >,
  )
}

// ── CGV (conditions générales de vente) ──────────────────
// Text in lib/pdf/CgvPdf.tsx, rendering + cache in lib/cgv.ts. Always attached
// to confirmation-de-commande emails (and devis emails, routes/devis.ts);
// previewable in the send-email dialog through this route.
// Registered before /:id/pdf so the literal segment wins over the param route.
commandesClientRouter.get('/cgv/pdf', async (_req: Request, res: Response) => {
  try {
    const buf = await getCgvPdf()
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${CGV_ATTACHMENT_FILENAME}"`)
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.send(buf)
  } catch (err) {
    console.error('Error rendering CGV PDF:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.get('/:id/pdf', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const data = await buildClientPdfData(id)
    if (!data) { res.status(404).json({ error: 'Commande not found' }); return }
    const buffer = await renderClientPdfBuffer(data)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="confirmation-commande-${data.numero}.pdf"`)
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.send(buffer)
  } catch (err) {
    console.error('Error rendering commande-client PDF:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  FACTURE PROFORMA  (commande-based, generated on the fly)
// ════════════════════════════════════════════════════════
//
// A proforma invoice derived straight from the commande header + lines —
// NEVER persisted to facturation (no facture_prov row, no proforma numero
// consumed). Rendered with the same FacturePdf template as facturation
// proformas ("Facture proforma" title, bank-coordinates card, non-contractual
// mention) so clients see one consistent proforma look, extended with the
// commande's remise / frais de port totals rows. Dated at generation time.

// Proforma numero = 1 000 000 + commande numero (e.g. commande 3658 →
// proforma N°1003658). The offset guarantees it can never collide with the
// numbers issued by clients/facturation — definitive facture.numero (~9k)
// and facturation-proforma IDfacture_prov (~13k) are both far below 1M —
// while staying purely numeric and deterministic (same commande → same
// proforma number on every re-print/re-send).
const PROFORMA_NUMERO_OFFSET = 1_000_000

/** Today as HFSQL YYYYMMDD. */
function todayHfsqlDate(): string {
  const d = new Date()
  const pad = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
}

export async function buildProformaPdfData(id: number): Promise<FacturePdfData | null> {
  const base = await buildClientPdfData(id)
  if (!base) return null

  const hdr = await query<{ IDclient: number; IDecheance: number }>(
    `SELECT IDclient, IDecheance FROM commande_client WHERE IDcommande_client = ${id}`,
  )
  const IDclient = Number(hdr[0]?.IDclient) || 0
  const IDecheance = Number(hdr[0]?.IDecheance) || 0

  // Billing defaults from the client row — the same source facture creation
  // uses (factures.ts billingDefaults). The TVA rate already comes from the
  // client via buildClientPdfData; only the VAT number is read here.
  let numTva: string | null = null
  let siren: string | null = null
  const tvaRate = base.tvaRate
  if (IDclient > 0) {
    try {
      const cli = await query<{ num_tva: string | null; siren: unknown }>(
        `SELECT num_tva, siren FROM client WHERE IDclient = ${IDclient}`,
      )
      numTva = ((cli[0]?.num_tva ?? '').toString().trim()) || null
      // LIVA #1130 — same rule as the definitive invoice (factures.ts).
      siren = formatSirenForDocument(cli[0]?.siren)
    } catch { /* keep defaults */ }
  }

  const todayYmd = todayHfsqlDate()
  const echRule = await loadEcheanceRule(IDecheance)

  return {
    numero: String(PROFORMA_NUMERO_OFFSET + (Number(base.numero) || id)),
    refCommande: base.numero,
    type: 1,
    isProforma: true,
    dateFacture: formatHfsqlDateLongFr(todayYmd),
    clientNom: base.clientNom,
    siren,
    numTva,
    adresseFacturation: base.adresseFacturation,
    modePaiement: base.modePaiement,
    echeance: base.echeance,
    echeanceDate: computeDateEcheance(todayYmd, echRule),
    tvaRate,
    mentionTva: base.mentionTva,
    remise: base.remise,
    fraisPort: base.fraisPort,
    lignes: base.lignes.map((l) => ({
      designation: [l.ref_label, l.colori_reference].filter((s) => s && s.trim()).join(' - ') || '—',
      quantite: l.quantite,
      unite: l.unite_label,
      prix: l.prix,
      montant: l.montant,
    })),
  }
}

async function renderProformaPdfBuffer(data: FacturePdfData): Promise<Buffer> {
  return renderToBuffer(
    React.createElement(FacturePdf, { data }) as unknown as React.ReactElement<
      import('@react-pdf/renderer').DocumentProps
    >,
  )
}

/** The proforma (print + email) is permission-gated: users without the right
 *  only ever get the confirmation de commande. Responds 401/403 itself and
 *  returns false when the caller must stop. */
async function requireProformaPermission(req: Request, res: Response): Promise<boolean> {
  if (req.userId === undefined) {
    res.status(401).json({ error: 'not authenticated' })
    return false
  }
  const allowed = await userHasPermission(req.userId, isEffectiveAdmin(req), 'proforma_commande_client')
  if (!allowed) {
    res.status(403).json({ error: 'permission denied: proforma_commande_client' })
    return false
  }
  return true
}

commandesClientRouter.get('/:id/proforma/pdf', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (!(await requireProformaPermission(req, res))) return
    const data = await buildProformaPdfData(id)
    if (!data) { res.status(404).json({ error: 'Commande not found' }); return }
    const buffer = await renderProformaPdfBuffer(data)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="proforma-${data.numero}.pdf"`)
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.send(buffer)
  } catch (err) {
    console.error('Error rendering commande-client proforma PDF:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  CALCUL DE LA VALEUR  (donation orders only)
// ════════════════════════════════════════════════════════
//
// Cost valuation of the stock pieces attached to a donation commande — the
// legacy ETAT_ValeurDonation report. Only offered on donation orders (a normal
// order carries lignes, not attached pieces). The figures are built by
// buildDonationValeurData; see that module for the cost model.

const DONATION_VALEUR_NOTES = 'donation-valeur'

async function renderDonationValeurBuffer(data: DonationValeurPdfData): Promise<Buffer> {
  return renderToBuffer(
    React.createElement(ValeurDonationPdf, { data }) as unknown as React.ReactElement<
      import('@react-pdf/renderer').DocumentProps
    >,
  )
}

function donationValeurFilename(numero: string): string {
  return `calcul-valeur-donation-${numero}.pdf`
}

/** Loads the valuation and rejects non-donation orders. Responds itself and
 *  returns null when the caller must stop. */
async function loadDonationValeur(id: number, res: Response): Promise<DonationValeurPdfData | null> {
  const data = await buildDonationValeurData(id)
  if (!data) { res.status(404).json({ error: 'Commande not found' }); return null }
  if (!data.isDonation) {
    res.status(400).json({
      error: 'not_a_donation',
      message: "Le calcul de la valeur n'existe que sur les commandes de type donation.",
    })
    return null
  }
  return data
}

commandesClientRouter.get('/:id/donation-valeur/pdf', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const data = await loadDonationValeur(id, res)
    if (!data) return
    const buffer = await renderDonationValeurBuffer(data)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${donationValeurFilename(data.numero)}"`)
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.send(buffer)
  } catch (err) {
    console.error('Error rendering donation valeur PDF:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  EMAIL  (bon de commande client → Gmail)
// ════════════════════════════════════════════════════════

interface EmailRecipientPayload { email: string; name?: string; source: 'contact'; contactId: number }
interface EmailDefaultsPayload {
  recipients: { selected: EmailRecipientPayload[]; suggestions: EmailRecipientPayload[] }
  subject: string
  body: string
  clientNom: string
  numero: string
}

/** The client's visible contacts with a mail address: those ticked « commandes » selected, the others suggested. */
export async function destinatairesClient(IDclient: number): Promise<{ selected: EmailRecipientPayload[]; suggestions: EmailRecipientPayload[] }> {
  const contactRows = await query<{ IDcontact: number; nom: string | null; prenom: string | null; mail: string | null; envoi_commande: number | null; est_visible: number | null }>(
    `SELECT IDcontact, nom, prenom, mail, envoi_commande, est_visible FROM contact WHERE IDclient = ${IDclient}`,
  )
  const fixedContacts = await fixEncoding(contactRows, 'contact', 'IDcontact', ['nom', 'prenom', 'mail'])

  const selected: EmailRecipientPayload[] = []
  const suggestions: EmailRecipientPayload[] = []
  const seen = new Set<string>()
  for (const c of fixedContacts as any[]) {
    if (c.est_visible === 0) continue
    const raw = (c.mail ?? '').toString().trim()
    if (!raw || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) continue
    const key = raw.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const displayName = [c.prenom, c.nom].map((s: string | null) => (s ?? '').toString().trim()).filter((s: string) => s.length > 0).join(' ')
    const recipient: EmailRecipientPayload = { email: raw, source: 'contact', contactId: Number(c.IDcontact) }
    if (displayName) recipient.name = displayName
    if (c.envoi_commande === 1) selected.push(recipient)
    else suggestions.push(recipient)
  }
  return { selected, suggestions }
}

async function buildEmailDefaults(
  id: number,
  variant: 'confirmation' | 'proforma' | 'donation-valeur' = 'confirmation',
): Promise<EmailDefaultsPayload | null> {
  const rows = await query<{ IDclient: number; numero: number | null }>(
    `SELECT IDclient, numero FROM commande_client WHERE IDcommande_client = ${id}`,
  )
  if (rows.length === 0) return null
  const IDclient = Number(rows[0].IDclient) || 0
  const numero = String(rows[0].numero ?? id)

  const [clientNames, { selected, suggestions }] = await Promise.all([resolveClientNames([IDclient]), destinatairesClient(IDclient)])
  const clientNom = clientNames.get(IDclient) ?? ''

  if (variant === 'donation-valeur') {
    const subject = `Calcul de la valeur - Donation N°${numero} - ETS Malterre`
    const body =
      `Bonjour,\n\n` +
      `Veuillez trouver ci-joint le calcul de la valeur des pièces de la donation N°${numero}.\n\n` +
      `Nous restons à votre disposition pour toute information complémentaire.\n\n` +
      `Cordialement,`
    return { recipients: { selected, suggestions }, subject, body, clientNom, numero }
  }

  if (variant === 'proforma') {
    const subject = `Facture proforma - Commande N°${numero} - ETS Malterre`
    const body =
      `Bonjour,\n\n` +
      `Veuillez trouver ci-joint notre facture proforma relative à votre commande N°${numero}.\n\n` +
      `Nous restons à votre disposition pour toute information complémentaire.\n\n` +
      `Cordialement,`
    return { recipients: { selected, suggestions }, subject, body, clientNom, numero }
  }

  // Order recap in the body itself so key terms are verifiable without
  // opening the PDF. Reuses the PDF data builder so both always agree.
  let recap = ''
  try {
    const pdfData = await buildClientPdfData(id)
    if (pdfData && pdfData.lignes.length > 0) {
      const lines = pdfData.lignes.map((l) => {
        const ref = [l.ref_label, l.colori_reference].filter((s) => s && s.trim()).join(' - ')
        const qty = `${l.quantite.toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' ')} ${l.unite_label}`.trim()
        const liv = l.date_livraison ? ` - expédition ${l.date_livraison}` : ''
        return `  •  ${ref || 'Ligne'} : ${qty}${liv}`
      })
      recap = `Récapitulatif :\n${lines.join('\n')}\n\n`
    }
  } catch (e) {
    // Recap is best-effort — the attached PDF stays the reference document.
    console.error('email-defaults recap build failed:', (e as Error).message)
  }

  const subject = `Confirmation de commande N°${numero} - ETS Malterre`
  const body =
    `Bonjour,\n\n` +
    `Veuillez trouver ci-joint la confirmation de votre commande N°${numero}, accompagnée de nos conditions générales de vente.\n\n` +
    recap +
    `**Nous vous remercions de vérifier attentivement les termes de ce document (références, coloris, quantités, délais) et de nous signaler toute anomalie sous 48 heures. Sans retour de votre part dans ce délai, la commande sera considérée comme acceptée en l'état.**\n\n` +
    `Nous restons à votre disposition pour toute information complémentaire.\n\n` +
    `Cordialement,`
  return { recipients: { selected, suggestions }, subject, body, clientNom, numero }
}

commandesClientRouter.get('/:id/email-defaults', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const defaults = await buildEmailDefaults(id)
    if (!defaults) { res.status(404).json({ error: 'Commande not found' }); return }
    res.json(defaults)
  } catch (err) {
    console.error('Error building email defaults:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.get('/:id/proforma/email-defaults', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (!(await requireProformaPermission(req, res))) return
    const defaults = await buildEmailDefaults(id, 'proforma')
    if (!defaults) { res.status(404).json({ error: 'Commande not found' }); return }
    res.json(defaults)
  } catch (err) {
    console.error('Error building proforma email defaults:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.get('/:id/donation-valeur/email-defaults', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const defaults = await buildEmailDefaults(id, 'donation-valeur')
    if (!defaults) { res.status(404).json({ error: 'Commande not found' }); return }
    res.json(defaults)
  } catch (err) {
    console.error('Error building donation valeur email defaults:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const extraAttachmentSchema = z.object({
  filename: z.string().min(1).max(255),
  content_base64: z.string().min(1),
  content_type: z.string().min(1).max(100),
})
export const emailBody = z.object({
  to: z.array(z.string().email()).min(1, 'At least one recipient is required'),
  cc: z.array(z.string().email()).optional(),
  bcc: z.array(z.string().email()).optional(),
  subject: z.string().min(1).max(500),
  body: z.string().min(1).max(20000),
  attach_pdf: z.boolean().optional(),
  extra_attachments: z.array(extraAttachmentSchema).optional(),
  dev_skip_send: z.boolean().optional(),
})
export const ALLOW_DEV_SKIP_SEND = process.env.NODE_ENV !== 'production'

async function logEnvoiEmails(idTypeDoc: number, idReference: number, recipients: string[], societe: string, notes = ''): Promise<void> {
  if (recipients.length === 0) return
  const ts = nowHfsqlDatetime()
  for (const raw of recipients) {
    const addr = String(raw).trim()
    if (!addr) continue
    try {
      if (canNameAccented()) {
        await query(
          `INSERT INTO envoi_email (DATE, adresse, société, IDreference, invalidé, notes, IDtype_doc)
           VALUES ('${ts}', ${sqlText(addr)}, ${sqlText(societe || '')}, ${idReference}, 0, ${sqlText(notes)}, ${idTypeDoc})`,
        )
      } else {
        // Linux bridge can't tokenize accented société/invalidé — omit (HFSQL zero-fills).
        await query(
          `INSERT INTO envoi_email (DATE, adresse, IDreference, notes, IDtype_doc)
           VALUES ('${ts}', ${sqlText(addr)}, ${idReference}, ${sqlText(notes)}, ${idTypeDoc})`,
        )
      }
    } catch (e) {
      console.error(`envoi_email log failed (${idTypeDoc}/${idReference}/${addr}):`, (e as Error).message)
    }
  }
}

commandesClientRouter.post('/:id/email', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (await refuseSiEnPreparation(res, id, 'd’envoyer la confirmation au client')) return
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
    const parsed = emailBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const devSkip = parsed.data.dev_skip_send === true && ALLOW_DEV_SKIP_SEND

    let messageId: string
    if (devSkip) {
      messageId = `dev-skip-${Date.now()}`
      console.log(`[dev-skip-send] commande_client #${id} — fake send to ${parsed.data.to.join(', ')}`)
    } else {
      const senderEmail = await getUserEmail(req.userId)
      if (!senderEmail) {
        res.status(400).json({
          error: 'no_sender_email',
          message: "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans Paramètres › Utilisateurs.",
        })
        return
      }
      const userRows = await query<{ prenom: string | null; nom: string | null }>(
        `SELECT IDutilisateur, prenom, nom FROM utilisateur WHERE IDutilisateur = ${req.userId}`,
      )
      const fixedUser = await fixEncoding(userRows, 'utilisateur', 'IDutilisateur', ['prenom', 'nom'])
      const u = (fixedUser[0] as any) ?? null
      const displayName = u ? [u.prenom, u.nom].filter((s: string | null) => s && s.trim()).map((s: string) => s.trim()).join(' ') : ''
      const fromName = displayName ? `${displayName} - ETS Malterre` : 'ETS Malterre'

      const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = []
      if (parsed.data.attach_pdf !== false) {
        const data = await buildClientPdfData(id)
        if (!data) { res.status(404).json({ error: 'Commande not found' }); return }
        const buffer = await renderClientPdfBuffer(data)
        attachments.push({ filename: `confirmation-commande-${data.numero}.pdf`, content: buffer, contentType: 'application/pdf' })
      }
      // CGV ride along on every confirmation email.
      attachments.push(await cgvAttachment())
      for (const a of parsed.data.extra_attachments ?? []) {
        attachments.push({ filename: a.filename, content: Buffer.from(a.content_base64, 'base64'), contentType: a.content_type })
      }
      messageId = await sendMail({
        from: senderEmail, fromName, to: parsed.data.to, cc: parsed.data.cc, bcc: parsed.data.bcc,
        subject: parsed.data.subject, body: parsed.data.body,
        attachments: attachments.length > 0 ? attachments : undefined,
      })
    }

    // Audit: one envoi_email row per recipient with IDtype_doc=7 (commande client).
    const allRecipients = [...parsed.data.to, ...(parsed.data.cc ?? [])]
    let societe = ''
    try {
      const cr = await query<{ IDclient: number }>(`SELECT IDclient FROM commande_client WHERE IDcommande_client = ${id}`)
      const names = await resolveClientNames([Number(cr[0]?.IDclient) || 0])
      societe = names.get(Number(cr[0]?.IDclient) || 0) ?? ''
    } catch { /* informational */ }
    await logEnvoiEmails(TYPE_DOC_COMMANDE_CLIENT, id, allRecipients, societe)

    res.json({ ok: true, messageId })
  } catch (err) {
    console.error('Error sending commande-client email:', err)
    const message = err instanceof Error ? err.message : 'Internal server error'
    res.status(500).json({ error: 'send_failed', message })
  }
})

// Proforma variant: attaches the on-the-fly proforma PDF, NO CGV (matches
// facturation emails), and logs with notes='proforma' so the historique tab
// can label these sends distinctly. Nothing is written to facturation.
commandesClientRouter.post('/:id/proforma/email', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
    if (!(await requireProformaPermission(req, res))) return
    const parsed = emailBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const devSkip = parsed.data.dev_skip_send === true && ALLOW_DEV_SKIP_SEND

    let messageId: string
    if (devSkip) {
      messageId = `dev-skip-${Date.now()}`
      console.log(`[dev-skip-send] commande_client #${id} proforma — fake send to ${parsed.data.to.join(', ')}`)
    } else {
      const senderEmail = await getUserEmail(req.userId)
      if (!senderEmail) {
        res.status(400).json({
          error: 'no_sender_email',
          message: "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans Paramètres › Utilisateurs.",
        })
        return
      }
      const userRows = await query<{ prenom: string | null; nom: string | null }>(
        `SELECT IDutilisateur, prenom, nom FROM utilisateur WHERE IDutilisateur = ${req.userId}`,
      )
      const fixedUser = await fixEncoding(userRows, 'utilisateur', 'IDutilisateur', ['prenom', 'nom'])
      const u = (fixedUser[0] as any) ?? null
      const displayName = u ? [u.prenom, u.nom].filter((s: string | null) => s && s.trim()).map((s: string) => s.trim()).join(' ') : ''
      const fromName = displayName ? `${displayName} - ETS Malterre` : 'ETS Malterre'

      const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = []
      if (parsed.data.attach_pdf !== false) {
        const data = await buildProformaPdfData(id)
        if (!data) { res.status(404).json({ error: 'Commande not found' }); return }
        const buffer = await renderProformaPdfBuffer(data)
        attachments.push({ filename: `proforma-${data.numero}.pdf`, content: buffer, contentType: 'application/pdf' })
      }
      for (const a of parsed.data.extra_attachments ?? []) {
        attachments.push({ filename: a.filename, content: Buffer.from(a.content_base64, 'base64'), contentType: a.content_type })
      }
      messageId = await sendMail({
        from: senderEmail, fromName, to: parsed.data.to, cc: parsed.data.cc, bcc: parsed.data.bcc,
        subject: parsed.data.subject, body: parsed.data.body,
        attachments: attachments.length > 0 ? attachments : undefined,
      })
    }

    // Audit: same envoi_email ledger as confirmations (IDtype_doc=7) but
    // tagged notes='proforma' — the historique read splits the label on it.
    const allRecipients = [...parsed.data.to, ...(parsed.data.cc ?? [])]
    let societe = ''
    try {
      const cr = await query<{ IDclient: number }>(`SELECT IDclient FROM commande_client WHERE IDcommande_client = ${id}`)
      const names = await resolveClientNames([Number(cr[0]?.IDclient) || 0])
      societe = names.get(Number(cr[0]?.IDclient) || 0) ?? ''
    } catch { /* informational */ }
    await logEnvoiEmails(TYPE_DOC_COMMANDE_CLIENT, id, allRecipients, societe, 'proforma')

    res.json({ ok: true, messageId })
  } catch (err) {
    console.error('Error sending commande-client proforma email:', err)
    const message = err instanceof Error ? err.message : 'Internal server error'
    res.status(500).json({ error: 'send_failed', message })
  }
})

// Donation "calcul de la valeur" variant: attaches the valuation PDF, no CGV,
// and logs with notes='donation-valeur' so the historique tab labels it.
commandesClientRouter.post('/:id/donation-valeur/email', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
    const parsed = emailBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const devSkip = parsed.data.dev_skip_send === true && ALLOW_DEV_SKIP_SEND

    let messageId: string
    if (devSkip) {
      messageId = `dev-skip-${Date.now()}`
      console.log(`[dev-skip-send] commande_client #${id} donation valeur — fake send to ${parsed.data.to.join(', ')}`)
    } else {
      const senderEmail = await getUserEmail(req.userId)
      if (!senderEmail) {
        res.status(400).json({
          error: 'no_sender_email',
          message: "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans Paramètres › Utilisateurs.",
        })
        return
      }
      const userRows = await query<{ prenom: string | null; nom: string | null }>(
        `SELECT IDutilisateur, prenom, nom FROM utilisateur WHERE IDutilisateur = ${req.userId}`,
      )
      const fixedUser = await fixEncoding(userRows, 'utilisateur', 'IDutilisateur', ['prenom', 'nom'])
      const u = (fixedUser[0] as any) ?? null
      const displayName = u ? [u.prenom, u.nom].filter((s: string | null) => s && s.trim()).map((s: string) => s.trim()).join(' ') : ''
      const fromName = displayName ? `${displayName} - ETS Malterre` : 'ETS Malterre'

      const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = []
      if (parsed.data.attach_pdf !== false) {
        const data = await loadDonationValeur(id, res)
        if (!data) return
        const buffer = await renderDonationValeurBuffer(data)
        attachments.push({ filename: donationValeurFilename(data.numero), content: buffer, contentType: 'application/pdf' })
      }
      for (const a of parsed.data.extra_attachments ?? []) {
        attachments.push({ filename: a.filename, content: Buffer.from(a.content_base64, 'base64'), contentType: a.content_type })
      }
      messageId = await sendMail({
        from: senderEmail, fromName, to: parsed.data.to, cc: parsed.data.cc, bcc: parsed.data.bcc,
        subject: parsed.data.subject, body: parsed.data.body,
        attachments: attachments.length > 0 ? attachments : undefined,
      })
    }

    const allRecipients = [...parsed.data.to, ...(parsed.data.cc ?? [])]
    let societe = ''
    try {
      const cr = await query<{ IDclient: number }>(`SELECT IDclient FROM commande_client WHERE IDcommande_client = ${id}`)
      const names = await resolveClientNames([Number(cr[0]?.IDclient) || 0])
      societe = names.get(Number(cr[0]?.IDclient) || 0) ?? ''
    } catch { /* informational */ }
    await logEnvoiEmails(TYPE_DOC_COMMANDE_CLIENT, id, allRecipients, societe, DONATION_VALEUR_NOTES)

    res.json({ ok: true, messageId })
  } catch (err) {
    console.error('Error sending donation valeur email:', err)
    const message = err instanceof Error ? err.message : 'Internal server error'
    res.status(500).json({ error: 'send_failed', message })
  }
})

// ════════════════════════════════════════════════════════
//  HISTORIQUE  (envoi_email timeline for this commande)
// ════════════════════════════════════════════════════════

commandesClientRouter.get('/:id/historique', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    // envoi_email rows keyed on this commande (IDreference = id). société is
    // accented → omit on Linux; read base columns only.
    // adresse is an email (ASCII) so no encoding repair is needed. société is
    // accented → never named. DATE is a reserved word, returned as `DATE`.
    const rows = await query<{ adresse: string | null; DATE: string | null; notes: string | null }>(
      `SELECT adresse, DATE, notes FROM envoi_email WHERE IDreference = ${id} AND IDtype_doc = ${TYPE_DOC_COMMANDE_CLIENT}`,
    )
    // The legacy WinDev app never writes envoi_email for commandes client — it
    // only flips commande_client.envoyé_client. Accented column → SELECT * and
    // resolve the (possibly mangled) key via pickKey.
    const ccRows = await query<Record<string, unknown>>(
      `SELECT * FROM commande_client WHERE IDcommande_client = ${id}`,
    )
    const legacySent = ccRows.length > 0 && Number(pickKey(ccRows[0], /^envoy/i)) === 1
    // Group by send timestamp + document kind (one event, possibly multiple
    // recipients). Every document sent from this screen shares IDtype_doc=7, so
    // `notes` is what distinguishes them: '' = confirmation, 'proforma',
    // 'donation-valeur'.
    const NOTES_LABELS: Record<string, string> = {
      proforma: 'Facture proforma',
      [DONATION_VALEUR_NOTES]: 'Calcul de la valeur',
    }
    const byDate = new Map<string, { DATE: string; notes: string; recipients: string[] }>()
    for (const r of rows as any[]) {
      const dt = (r.DATE ?? '').toString()
      const notes = (r.notes ?? '').toString().trim()
      const key = `${dt}|${notes}`
      const acc = byDate.get(key) ?? { DATE: dt, notes, recipients: [] as string[] }
      const addr = (r.adresse ?? '').toString().trim()
      if (addr) acc.recipients.push(addr)
      byDate.set(key, acc)
    }
    const events: Array<{ kind: 'email' | 'legacy'; type_label: string; recipients: string[]; DATE: string }> =
      Array.from(byDate.values())
        .map((e) => ({
          kind: 'email' as const,
          type_label: NOTES_LABELS[e.notes] ?? 'Confirmation de commande',
          recipients: e.recipients,
          DATE: e.DATE,
        }))
        .sort((a, b) => (a.DATE < b.DATE ? 1 : -1))
    // Legacy flag carries no date/recipient — only surface it when no ETM
    // confirmation send is already in the timeline, appended last (undated).
    const hasConfirmation = events.some((e) => e.type_label === 'Confirmation de commande')
    if (legacySent && !hasConfirmation) {
      events.push({ kind: 'legacy', type_label: 'Confirmation de commande', recipients: [], DATE: '' })
    }
    res.json(events)
  } catch (err) {
    console.error('Error fetching commande-client historique:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ════════════════════════════════════════════════════════
//  DOCUMENTS  (polymorphic GED — discriminator IDcommande_client = id)
// ════════════════════════════════════════════════════════
//
// Client-commande docs: discriminate on IDcommande_client = id AND
// IDcommande_sous_traitant = 0. Show every doc type attached to the order
// (the discriminator already scopes it); the create dialog offers all visible
// type_doc. type_doc 7 = "commande client" is the canonical bon-de-commande type.

commandesClientRouter.get('/:id/documents', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const rows = await query<{ IDged: number; nom: string | null; commentaire: string | null; IDtype_doc: number }>(
      `SELECT g.IDged, g.nom, g.commentaire, g.IDtype_doc
       FROM ged g
       WHERE g.IDcommande_client = ${id} AND g.IDcommande_sous_traitant = 0
       ORDER BY g.IDged DESC`,
    )
    const fixed = await fixEncoding(rows, 'ged', 'IDged', ['nom', 'commentaire'])
    const typeIds = Array.from(new Set(fixed.map((r) => r.IDtype_doc).filter((t) => t > 0)))
    const typeMap = new Map<number, string>()
    if (typeIds.length > 0) {
      const typeRows = await query<{ IDtype_doc: number; nom: string }>(
        `SELECT IDtype_doc, nom FROM type_doc WHERE IDtype_doc IN (${typeIds.join(',')})`,
      )
      const fixedTypes = await fixEncoding(typeRows, 'type_doc', 'IDtype_doc', ['nom'])
      for (const t of fixedTypes) typeMap.set(t.IDtype_doc, t.nom)
    }
    res.json(fixed.map((r) => ({
      IDged: r.IDged, nom: r.nom, commentaire: r.commentaire,
      IDtype_doc: r.IDtype_doc, type_nom: typeMap.get(r.IDtype_doc) ?? null,
    })))
  } catch (err) {
    console.error('Error listing commande-client documents:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.get('/:id/documents/:idged/fichier', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    const idged = parseInt(req.params.idged, 10)
    if (isNaN(id) || isNaN(idged)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const rows = await queryRaw(
      `SELECT fichier FROM ged WHERE IDged = ${idged} AND IDcommande_client = ${id} AND IDcommande_sous_traitant = 0`,
    )
    if (rows.length === 0) { res.status(404).json({ error: 'Document not found' }); return }
    const fichier = (rows[0] as any).fichier
    if (fichier == null) { res.status(404).json({ error: 'No file attached' }); return }
    let buf: Buffer
    if (fichier instanceof ArrayBuffer) buf = Buffer.from(fichier)
    else if (Buffer.isBuffer(fichier)) buf = fichier
    else { res.status(404).json({ error: 'No file attached' }); return }
    if (buf.length === 0 || (buf.length === 1 && buf[0] === 0)) { res.status(404).json({ error: 'No file attached' }); return }
    let contentType = 'application/octet-stream'
    if (buf.length >= 4) {
      const hb = buf.subarray(0, 4)
      if (hb[0] === 0x25 && hb[1] === 0x50 && hb[2] === 0x44 && hb[3] === 0x46) contentType = 'application/pdf'
      else if (hb[0] === 0x89 && hb[1] === 0x50 && hb[2] === 0x4e && hb[3] === 0x47) contentType = 'image/png'
      else if (hb[0] === 0xff && hb[1] === 0xd8) contentType = 'image/jpeg'
    }
    res.setHeader('Content-Type', contentType)
    res.setHeader('Content-Disposition', 'inline')
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.end(buf)
  } catch (err) {
    console.error('Error serving commande-client document:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.post('/:id/documents', upload.single('fichier'), async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const cf = await query(`SELECT IDcommande_client FROM commande_client WHERE IDcommande_client = ${id}`)
    if (cf.length === 0) { res.status(404).json({ error: 'Commande not found' }); return }
    const nom = (req.body.nom ?? '').toString()
    const commentaire = (req.body.commentaire ?? '').toString()
    const idTypeDoc = parseInt(req.body.IDtype_doc, 10) || TYPE_DOC_COMMANDE_CLIENT
    await query(
      `INSERT INTO ged (nom, commentaire, IDtype_doc, IDreference, IDcommande_client, IDcommande_sous_traitant, IDdossier)
       VALUES (${sqlText(nom)}, ${sqlText(commentaire)}, ${idTypeDoc}, ${id}, ${id}, 0, 0)`,
    )
    const newRows = await query<{ IDged: number }>(
      `SELECT IDged FROM ged WHERE IDcommande_client = ${id} AND IDcommande_sous_traitant = 0 AND IDtype_doc = ${idTypeDoc} ORDER BY IDged DESC`,
    )
    if (newRows.length === 0) { res.status(500).json({ error: 'Insert lookup failed' }); return }
    const newId = newRows[0].IDged
    if (req.file && req.file.buffer.length > 0) {
      await ecrireFichierOuAnnuler('ged', newId, req.file.buffer)
    }
    res.status(201).json({ IDged: newId })
  } catch (err) {
    console.error('Error creating commande-client document:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.put('/:id/documents/:idged', upload.single('fichier'), async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    const idged = parseInt(req.params.idged, 10)
    if (isNaN(id) || isNaN(idged)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const scope = await query(`SELECT IDged FROM ged WHERE IDged = ${idged} AND IDcommande_client = ${id} AND IDcommande_sous_traitant = 0`)
    if (scope.length === 0) { res.status(404).json({ error: 'Document not found' }); return }
    const sets: string[] = []
    if (req.body.nom !== undefined) sets.push(`nom = ${sqlText(String(req.body.nom))}`)
    if (req.body.commentaire !== undefined) sets.push(`commentaire = ${sqlText(String(req.body.commentaire))}`)
    if (req.body.IDtype_doc !== undefined) sets.push(`IDtype_doc = ${parseInt(req.body.IDtype_doc, 10) || 0}`)
    if (sets.length > 0) await query(`UPDATE ged SET ${sets.join(', ')} WHERE IDged = ${idged}`)
    if (req.file && req.file.buffer.length > 0) {
      await ecrireFichier('ged', idged, req.file.buffer)
    } else if (req.body.remove_fichier === '1') {
      await query(`UPDATE ged SET fichier = NULL WHERE IDged = ${idged}`)
    }
    res.json({ ok: true })
  } catch (err) {
    console.error('Error updating commande-client document:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.delete('/:id/documents/:idged', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    const idged = parseInt(req.params.idged, 10)
    if (isNaN(id) || isNaN(idged)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const scope = await query(`SELECT IDged FROM ged WHERE IDged = ${idged} AND IDcommande_client = ${id} AND IDcommande_sous_traitant = 0`)
    if (scope.length === 0) { res.status(404).json({ error: 'Document not found' }); return }
    await query(`DELETE FROM ged WHERE IDged = ${idged}`)
    res.json({ ok: true })
  } catch (err) {
    console.error('Error deleting commande-client document:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── Factures liées (auto-discovered, shown in the Docs tab) ──
//
// The facturation ledger carries no usable direct commande FK
// (facture.IDcommande_client is always 0 — verified live 2026-07); the
// reliable link is commande → expedition.IDcommande_client →
// ligne_expedition → ligne_facture(_prov).IDligne_expedition. Returns the
// definitive factures / avoirs plus still-open facturation proformas covering
// this commande's shipments. Legacy ligne_facture rows predating the
// IDligne_expedition link simply won't be found — the Docs tab only shows the
// invoice "when it can be found".
commandesClientRouter.get('/:id/factures', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }

    const chunk500 = <T,>(arr: T[]): T[][] => {
      const out: T[][] = []
      for (let i = 0; i < arr.length; i += 500) out.push(arr.slice(i, i + 500))
      return out
    }

    const expRows = await query<{ IDexpedition: number }>(
      `SELECT IDexpedition FROM expedition WHERE IDcommande_client = ${id}`,
    )
    const expIds = expRows.map((r) => Number(r.IDexpedition)).filter((x) => x > 0)
    if (expIds.length === 0) { res.json([]); return }

    const leIds: number[] = []
    for (const chunk of chunk500(expIds)) {
      const rows = await query<{ IDligne_expedition: number }>(
        `SELECT IDligne_expedition FROM ligne_expedition WHERE IDexpedition IN (${chunk.join(',')})`,
      )
      for (const r of rows) { const v = Number(r.IDligne_expedition); if (v > 0) leIds.push(v) }
    }
    if (leIds.length === 0) { res.json([]); return }

    const defIds = new Set<number>()
    const provIds = new Set<number>()
    for (const chunk of chunk500(leIds)) {
      const defRows = await query<{ IDfacture: number }>(
        `SELECT IDfacture FROM ligne_facture WHERE IDligne_expedition IN (${chunk.join(',')})`,
      )
      for (const r of defRows) { const v = Number(r.IDfacture); if (v > 0) defIds.add(v) }
      const provRows = await query<{ IDfacture_prov: number }>(
        `SELECT IDfacture_prov FROM ligne_facture_prov WHERE IDligne_expedition IN (${chunk.join(',')})`,
      )
      for (const r of provRows) { const v = Number(r.IDfacture_prov); if (v > 0) provIds.add(v) }
    }

    // DATE / TYPE are reserved words — select them uppercase (same trick as
    // factures.ts). Display numero convention: definitive shows its numero
    // column, proforma shows its PK (facture_prov.numero is vestigial).
    const out: Array<{ kind: 'def' | 'prov'; id: number; numero: number | null; date: string | null; type: number }> = []
    for (const chunk of chunk500(Array.from(defIds))) {
      const rows = await query<any>(
        `SELECT IDfacture, numero, DATE, TYPE FROM facture WHERE IDfacture IN (${chunk.join(',')})`,
      )
      for (const r of rows) {
        out.push({
          kind: 'def',
          id: Number(r.IDfacture),
          numero: r.numero != null ? Number(r.numero) : null,
          date: r.DATE != null ? String(r.DATE) : null,
          type: Number(r.TYPE) || 1,
        })
      }
    }
    for (const chunk of chunk500(Array.from(provIds))) {
      const rows = await query<any>(
        `SELECT IDfacture_prov, DATE, TYPE FROM facture_prov WHERE IDfacture_prov IN (${chunk.join(',')})`,
      )
      for (const r of rows) {
        out.push({
          kind: 'prov',
          id: Number(r.IDfacture_prov),
          numero: Number(r.IDfacture_prov),
          date: r.DATE != null ? String(r.DATE) : null,
          type: Number(r.TYPE) || 1,
        })
      }
    }
    // Definitive first, then proformas; newest first within each group.
    out.sort((a, b) => (a.kind === b.kind ? b.id - a.id : a.kind === 'def' ? -1 : 1))
    res.json(out)
  } catch (err) {
    console.error('Error listing commande-client factures:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

commandesClientRouter.get('/lookups/type-doc', async (_req: Request, res: Response) => {
  try {
    const rows = await query<{ IDtype_doc: number; nom: string | null }>(
      `SELECT IDtype_doc, nom FROM type_doc ORDER BY nom`,
    )
    const fixed = await fixEncoding(rows, 'type_doc', 'IDtype_doc', ['nom'])
    res.json(fixed.map((r) => ({ IDtype_doc: Number(r.IDtype_doc), nom: r.nom ?? '' })))
  } catch (err) {
    console.error('Error listing client type-doc:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Keep `addWorkingDays` import referenced for future relance use.
void addWorkingDays
