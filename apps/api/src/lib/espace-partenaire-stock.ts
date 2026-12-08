// What a sous-traitant holds of Malterre's, as the espace partenaire (espace-partenaire-etsmalterre) shows it —
// read by GET /api/site/espace/partenaires/:id/stock (routes/webservice-site.ts). The shape is the portal's
// contract (its packages/api `StockApi`), field for field.
//
// Vincent 2026-12-08: « un menu stock qui permet [au partenaire] de voir le stock tombé de métier qui est chez lui,
// le stock tombé de métier qui est chez lui et affecté à des commandes, et le stock fini également qui est chez
// lui » — one flat list of pieces per side, all the finished rolls not shipped with their state, visible at once.
//
// Where a piece is: its magasin (`stock_*.IDmagasin` → sous_traitant.IDsous_traitant; 0 = at the factory) — the
// rule that copies a dyer on the BL of what it ships (routes/expeditions.ts) and lists « Rouleaux présents sur le
// site » on Sous-traitants › Gestion (routes/sous-traitants.ts `/:id/rolls`). Same populations as ETM:
//   - écru: Tombé Métier › Stock's « in stock » rule (routes/stock-ecru.ts `ETM_ECRU_IN_STOCK_WHERE`: ETM's own,
//     not shipped from ETM, not dyed into a fini, not given away; a piece merged into a grouped roll is out too),
//     at this magasin. « Affectée » is the état of the Gestion sheet (lib/ecru-etat-sst.ts `etatEcruChezSst`): an
//     open line of an order placed with THIS partner (« En traitement »); anything else is free stock
//     (« En stock »: no line, a line done, an order with another sous-traitant);
//   - fini: not shipped (no expedition line, état ≠ 4 « Expédié »), at this magasin, whatever its état — en
//     contrôle, en reprise or validé (Vincent the same day); « Attente de décision » and a roll without an état
//     read « en contrôle »: Malterre decides, nothing is asked of the partner.
// The order of a piece is named only when it is the partner's own and its bon de commande was e-mailed
// (`commandesEnvoyees`); an affected piece of an order Malterre still prepares reads « en préparation ». It opens
// only while the order is in the partner's space (`commandeOuverte`: the list of « Commandes », whose twelve
// sliding months take a finished order out — a roll validated in 2022 still names the order it came from).
//
// Shown: the piece's number, its article (« REF - coloris », écru or fini), weight, métrage, the day it entered
// stock, and for a roll its dyeing lot and état. An écru piece also names the bon de transfert that brought it
// to this partner, number and date (Vincent 2026-12-08, asked by MATEL: the dyer enters écru in its own ERP by
// that number): the LATEST bon whose destination is this magasin (`piece_transfert` → `bon_transfert`; a piece
// can go back and forth — 7 of MATEL's 531, mps_dev that day). None for 9 of them, which reached it otherwise
// (moved before the Transferts screen). Not for a roll: the finished rolls come back on the partner's own BL,
// 13 of MATEL's 1 094 ever went on a bon de transfert. Never add (Vincent the same day: « Non » to a « réservée » mark):
// the client line a piece is reserved to — not even that there is one (`IDligne_commande_client`: 813 of MATEL's
// 1 094 rolls and 145 of its écru pieces, 2026-12-08) —, the pieces' `observations` and `observation_sst` (free
// fields: lots, companies, customer orders), `visiteur`, `second_choix`, the knitting lot and OF of an écru piece,
// `emplacement` / `conteneur` (Malterre's own storage), `destockage` / `don`, prices and valuations
// (lib/valorisation-stock.ts). No colour: stock is a fact, nothing is late or due in it.

import { mpsPg } from './mps-pg.js'
import { mergedComponentEcruIds } from './fini-sources.js'
import { article, commandesEnvoyees, libelles, listeCommandesPartenaire, type LigneRow } from './espace-partenaire-commandes.js'
import { etatEcruChezSst, ECRU_EN_TRAITEMENT } from './ecru-etat-sst.js'

export type EtatRouleauStock = 'en_controle' | 'en_reprise' | 'valide'

export interface PieceEcrueStock {
  id: number
  /** « OF/n° » as printed on the piece's label. */
  numero: string
  /** « REF - coloris » of the écru. */
  article: string
  poidsKg: number
  /** null when the piece was never measured. */
  metrage: number | null
  /** YYYY-MM-DD: the day it entered Malterre's stock (knitted or received), not the day it reached the partner —
   *  ETM does not keep that one. */
  entreeLe: string | null
  /** For an affected piece: the order it is for, when the partner knows it; null otherwise (free stock, or an
   *  order whose bon de commande is not sent yet). */
  commande: number | null
  /** The order is in the partner's « Commandes » and its page opens. */
  commandeOuverte: boolean
  /** The bon de transfert that brought it to this partner (its Numéro, = IDbon_transfert); null when none did.
   *  Optional for the portal: an older API does not send it. */
  bonTransfert: number | null
  /** YYYY-MM-DD: that bon's date. */
  bonTransfertLe: string | null
}

export interface RouleauFiniStock {
  id: number
  numero: string
  /** The dyeing lot. */
  lot: string
  /** « REF - coloris » of the finished article. */
  article: string
  poidsKg: number
  metrage: number | null
  /** YYYY-MM-DD: the day Malterre received it (its BL read). */
  entreeLe: string | null
  etat: EtatRouleauStock
  /** The partner's order it came back from (its own, bon de commande sent); null otherwise. */
  commande: number | null
  commandeOuverte: boolean
}

export interface StockPartenaire {
  /** Free écru: no open order of this partner on it. */
  ecruDisponible: PieceEcrueStock[]
  /** Écru affected to an open line of one of this partner's orders. */
  ecruAffecte: (PieceEcrueStock & { enPreparation: boolean })[]
  fini: RouleauFiniStock[]
}

/** A stock_fini état (etat_stock_fini) as the partner reads it. Pure. */
export function etatRouleau(idEtat: number | null | undefined): EtatRouleauStock {
  const e = Number(idEtat) || 0
  if (e === 2) return 'en_reprise'
  if (e === 3) return 'valide'
  return 'en_controle'
}

const round1 = (v: number) => Math.round(v * 10) / 10
const str = (v: unknown) => String(v ?? '').trim()
const metrage = (v: unknown) => (Number(v) > 0 ? round1(Number(v)) : null)
/** Newest first, then the number: the order of ETM's stock screens. */
const parEntree = <T extends { entreeLe: string | null; numero: string }>(a: T, b: T) =>
  (b.entreeLe ?? '').localeCompare(a.entreeLe ?? '') || a.numero.localeCompare(b.numero, 'fr', { numeric: true })

interface EcruRow {
  id: number; numero: string | null; ref: number; coloris: number; poids: number; metrage: number | null; entree: string | null; ligne: number
  bt: number | null; bt_le: string | null
}
interface FiniRow { id: number; numero: string | null; lot: string | null; ref: number; coloris: number; poids: number; metrage: number | null; entree: string | null; etat: number | null; ligne: number }

export async function stockPartenaire(idSousTraitant: number): Promise<StockPartenaire> {
  const sql = mpsPg()
  const [ecruRows, finiRows, merged] = await Promise.all([
    sql<EcruRow[]>`
      SELECT se.idstock_ecru AS id, trim(se.numero::text) AS numero, COALESCE(se.idref_ecru, 0) AS ref,
             COALESCE(se.idcolori_ecru, 0) AS coloris, COALESCE(se.poids, 0)::float8 AS poids, se.metrage::float8 AS metrage,
             to_char(se.date_saisie, 'YYYY-MM-DD') AS entree, COALESCE(se.idref_commande_affectation, 0) AS ligne,
             bt.id AS bt, to_char(bt.date, 'YYYY-MM-DD') AS bt_le
      FROM stock_ecru se
      LEFT JOIN LATERAL (
        SELECT b.idbon_transfert AS id, b.date FROM piece_transfert pt
        JOIN bon_transfert b ON b.idbon_transfert = pt.idbon_transfert
        WHERE pt.idpiece_ecru = se.idstock_ecru AND b.idmagasin_destination = se.idmagasin
        ORDER BY b.idbon_transfert DESC LIMIT 1) bt ON true
      WHERE se.idmagasin = ${idSousTraitant} AND se.idsociete = 1
        AND COALESCE(se.idligne_expedition_etm, 0) = 0
        AND NOT EXISTS (SELECT 1 FROM stock_fini sf WHERE sf.idstock_ecru = se.idstock_ecru)
        AND COALESCE(se.idcommande_donation, 0) = 0`,
    sql<FiniRow[]>`
      SELECT idstock_fini AS id, trim(numero::text) AS numero, trim(lot::text) AS lot, COALESCE(idref_fini, 0) AS ref,
             COALESCE(idcoloris, 0) AS coloris, COALESCE(poids, 0)::float8 AS poids, metrage::float8 AS metrage,
             to_char(date_saisie, 'YYYY-MM-DD') AS entree, idetat_stock_fini AS etat, COALESCE(idref_commande_source, 0) AS ligne
      FROM stock_fini
      WHERE idmagasin = ${idSousTraitant}
        AND COALESCE(idligne_expedition, 0) = 0 AND COALESCE(idetat_stock_fini, 0) <> 4`,
    mergedComponentEcruIds(),
  ])
  const ecru = ecruRows.filter((r) => !merged.has(Number(r.id)))

  // The lines behind the pieces: the écru's affectation, the roll's source line.
  const ligneIds = [...new Set([...ecru, ...finiRows].map((r) => Number(r.ligne)).filter((x) => x > 0))]
  const lignes = ligneIds.length === 0 ? [] : await sql<{ id: number; cmd: number; statut: string | null; sst: number }[]>`
    SELECT l.idligne_commande_sous_traitant AS id, l.idcommande_sous_traitant AS cmd, l.sstatut::text AS statut,
           COALESCE(c.idsous_traitant, 0) AS sst
    FROM ligne_commande_sous_traitant l
    JOIN commande_sous_traitant c ON c.idcommande_sous_traitant = l.idcommande_sous_traitant
    WHERE l.idligne_commande_sous_traitant = ANY(${ligneIds})`
  const ligne = new Map(lignes.map((l) => [Number(l.id), { cmd: Number(l.cmd), statut: l.statut, sst: Number(l.sst) }]))
  const [envoyees, ouvertes] = await Promise.all([
    commandesEnvoyees(idSousTraitant, lignes.map((l) => Number(l.cmd))),
    lignes.length === 0 ? Promise.resolve(new Set<number>()) : listeCommandesPartenaire(idSousTraitant).then((cs) => new Set(cs.map((c) => c.id))),
  ])
  const commandeVue = (idLigne: number): number | null => {
    const cmd = ligne.get(idLigne)?.cmd ?? 0
    return envoyees.has(cmd) ? cmd : null
  }

  // Labels: an écru piece names a ref_ecru / colori_ecru, a roll a ref_fini and its coloris (wash or dyed) — the
  // same resolution as an order line of each type (`libelles`).
  const commeLigne = (r: { id: number; ref: number; coloris: number }, type: number): LigneRow =>
    ({ id: Number(r.id), cmd: 0, type, ref: Number(r.ref), coloris: Number(r.coloris), quantite: 0, delai: null, termine: false })
  const [nomsEcru, nomsFini] = await Promise.all([
    libelles(ecru.map((r) => commeLigne(r, 1))),
    libelles(finiRows.map((r) => commeLigne(r, 2))),
  ])
  const nom = (noms: Map<number, { reference: string; coloris: string }>, id: number) =>
    article(noms.get(id)?.reference ?? '', noms.get(id)?.coloris ?? '')

  const ecruDisponible: PieceEcrueStock[] = []
  const ecruAffecte: (PieceEcrueStock & { enPreparation: boolean })[] = []
  for (const r of ecru) {
    const id = Number(r.id)
    const l = ligne.get(Number(r.ligne))
    const etat = etatEcruChezSst(idSousTraitant, l ? { IDcommande_sous_traitant: l.cmd, sstatut: l.statut } : undefined, l?.sst)
    const piece: PieceEcrueStock = {
      id, numero: str(r.numero), article: nom(nomsEcru, id), poidsKg: round1(Number(r.poids) || 0),
      metrage: metrage(r.metrage), entreeLe: r.entree, commande: null, commandeOuverte: false,
      bonTransfert: Number(r.bt) > 0 ? Number(r.bt) : null, bonTransfertLe: Number(r.bt) > 0 ? r.bt_le : null,
    }
    if (etat.etat_libelle === ECRU_EN_TRAITEMENT) {
      const commande = commandeVue(Number(r.ligne))
      ecruAffecte.push({ ...piece, commande, commandeOuverte: commande !== null && ouvertes.has(commande), enPreparation: commande === null })
    } else {
      ecruDisponible.push(piece)
    }
  }
  const fini: RouleauFiniStock[] = finiRows.map((r) => {
    const id = Number(r.id)
    const commande = commandeVue(Number(r.ligne))
    return {
      id, numero: str(r.numero), lot: str(r.lot), article: nom(nomsFini, id), poidsKg: round1(Number(r.poids) || 0),
      metrage: metrage(r.metrage), entreeLe: r.entree, etat: etatRouleau(r.etat), commande,
      commandeOuverte: commande !== null && ouvertes.has(commande),
    }
  })
  return { ecruDisponible: ecruDisponible.sort(parEntree), ecruAffecte: ecruAffecte.sort(parEntree), fini: fini.sort(parEntree) }
}
