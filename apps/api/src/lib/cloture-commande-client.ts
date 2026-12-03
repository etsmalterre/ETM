// A client order is not closed (« soldée ») while pieces in stock are still reserved to it
// (Vincent 2026-12-03, LIVA #1433).
//
// What happened: Isabelle found two rolls of 228/122 reserved to order 2717, of February 2024 and
// closed. Reserved, they were offered to nobody: « pas dispo » for almost two years. Measured that
// day: 30 fini rolls (3 330 Ml) and 5 écru pieces still reserved to 16 closed orders. Most were closed
// in WinDev; one in ETM (3861, closed the day after its last 16 rolls came in, 2 489 Ml of surplus).
// Closing was one click on the footer pill, with no check at all.
//
// The rule: a piece still in stock (fini or écru, wherever it sits) reserved to a line of the order
// refuses the closing, 409 `pieces_en_stock_reservees`, with the pieces. The person then either ships
// them, or releases them: the refusal's dialog offers « Libérer et clôturer », which sends back the
// pieces it showed (`liberer`). A piece reserved in between is not in that list: the closing is
// refused again, with the new list, so nothing is ever released unseen.
//
// Écru counts as much as fini: an écru piece reserved to the line and sitting at the dyer comes back
// as a fini roll reserved to an order closed meanwhile, the same dead stock by the other end.
//
// No way round it: a piece reserved to a closed order has no meaning. Reopening is never guarded.
// The orders closed before the rule keep their pieces until someone reopens them: closing them again
// then goes through this file.
//
// « In stock » is the stock screens' own rule: a fini roll not on an avis and not « Expédié » (two
// facts, routes/stock-fini.ts IN_STOCK_SQL), an écru piece not on an ETM avis and not dyed (its own
// fini child or a merged roll's component, lib/fini-sources.ts); a donated piece has left stock.

import type { Sql } from 'postgres'
import { LIEU_MALTERRE } from './lieu-expedition.js'
import { mpsPg } from './mps-pg.js'

export type FormePiece = 'fini' | 'ecru'

/** A piece in stock still reserved to a line of the order. */
export interface PieceReservee {
  forme: FormePiece
  id: number
  numero: string
  lot: string
  /** « REF - coloris ». */
  article: string
  poids: number
  metrage: number
  /** Where it sits: « Malterre » or the sous-traitant. */
  lieu: string
  /** A fini roll's état (« Validé », « En Contrôle »…); null on an écru piece. */
  etat: string | null
  /** The écru piece is on a dyer's order line: it is being dyed for this order. */
  en_teinture: boolean
}

/** The pieces the person saw in the refusal and agreed to release. */
export interface PiecesALiberer { fini: number[]; ecru: number[] }

export interface RefusCloture {
  error: 'pieces_en_stock_reservees'
  message: string
  pieces: PieceReservee[]
}

/** « REF - coloris », the coloris left out when the piece has none. */
export function articleDe(reference: string | null | undefined, coloris: string | null | undefined): string {
  const ref = (reference ?? '').trim()
  const col = (coloris ?? '').trim()
  return col ? `${ref} - ${col}` : ref
}

const entiers = (ids: unknown): number[] =>
  Array.isArray(ids) ? [...new Set(ids.map(Number).filter((x) => Number.isInteger(x) && x > 0))] : []

/** What `liberer` holds once read from a request body: ids only, each once. */
export function lireALiberer(brut: unknown): PiecesALiberer {
  const o = (brut && typeof brut === 'object' ? brut : {}) as { fini?: unknown; ecru?: unknown }
  return { fini: entiers(o.fini), ecru: entiers(o.ecru) }
}

/** The reserved pieces the person did NOT agree to release (all of them when nothing was sent). */
export function piecesNonAcceptees(pieces: readonly PieceReservee[], aLiberer: PiecesALiberer): PieceReservee[] {
  const fini = new Set(aLiberer.fini)
  const ecru = new Set(aLiberer.ecru)
  return pieces.filter((p) => !(p.forme === 'fini' ? fini : ecru).has(p.id))
}

/** The refusal, or null when the order may be closed (`deuxiemeFois`: the list changed since the person saw it). */
export function refusCloture(pieces: readonly PieceReservee[], deuxiemeFois = false): RefusCloture | null {
  if (pieces.length === 0) return null
  const n = pieces.length
  const quoi = n === 1 ? '1 pièce en stock est encore réservée' : `${n} pièces en stock sont encore réservées`
  const fin = n === 1 ? 'expédiez-la ou libérez-la avant de clôturer.' : 'expédiez-les ou libérez-les avant de clôturer.'
  const message = deuxiemeFois
    ? `La réservation a changé entre-temps : ${quoi} à cette commande. Vérifiez la liste avant de clôturer.`
    : `${quoi} à cette commande : ${fin}`
  return { error: 'pieces_en_stock_reservees', message, pieces: [...pieces] }
}

// ── Reads ──────────────────────────────────────────────

const lieuDe = (idmagasin: unknown, nom: string | null) =>
  Number(idmagasin) > 0 ? ((nom ?? '').trim() || `magasin ${Number(idmagasin)}`) : LIEU_MALTERRE

const trier = (pieces: PieceReservee[]) =>
  pieces.sort((a, b) => a.article.localeCompare(b.article, 'fr', { numeric: true })
    || a.numero.localeCompare(b.numero, 'fr', { numeric: true }))

/** Every piece in stock still reserved to a line of the order, fini rolls first. */
export async function piecesReserveesEnStock(idCommande: number, sql: Sql = mpsPg()): Promise<PieceReservee[]> {
  if (!(idCommande > 0)) return []
  const [fini, ecru] = await Promise.all([
    // A fini's coloris lives in the catalog its teinture names (0 = washed: the écru's coloris).
    sql<{ id: number; numero: string | null; lot: string | null; poids: number | null; metrage: number | null
      mag: number | null; lieu: string | null; etat: string | null; ref: string | null; coloris: string | null }[]>`
      select sf.idstock_fini as id, sf.numero, sf.lot, sf.poids, sf.metrage, sf.idmagasin as mag, st.nom as lieu,
             esf.libelle as etat, rf.reference as ref,
             case when coalesce(rf.avec_teinture, 0) = 0 then ce.reference else rfc.reference end as coloris
        from stock_fini sf
        join ligne_commande_client l on l.idligne_commande_client = sf.idligne_commande_client
        left join ref_fini rf on rf.idref_fini = sf.idref_fini
        left join ref_fini_colori rfc on rfc.idref_fini_colori = sf.idcoloris
        left join colori_ecru ce on ce.idcolori_ecru = sf.idcoloris
        left join etat_stock_fini esf on esf.idetat_stock_fini = sf.idetat_stock_fini
        left join sous_traitant st on st.idsous_traitant = sf.idmagasin
       where l.idcommande_client = ${idCommande} and sf.idligne_commande_client > 0
         and coalesce(sf.idligne_expedition, 0) = 0 and coalesce(sf.idetat_stock_fini, 0) <> 4
         and coalesce(sf.idcommande_donation, 0) = 0`,
    sql<{ id: number; numero: string | null; lot: string | null; poids: number | null; metrage: number | null
      mag: number | null; lieu: string | null; ref: string | null; coloris: string | null; teinture: number | null }[]>`
      select se.idstock_ecru as id, se.numero, se.lot, se.poids, se.metrage, se.idmagasin as mag, st.nom as lieu,
             re.reference as ref, ce.reference as coloris, se.idref_commande_affectation as teinture
        from stock_ecru se
        join ligne_commande_client l on l.idligne_commande_client = se.idligne_commande_client
        left join ref_ecru re on re.idref_ecru = se.idref_ecru
        left join colori_ecru ce on ce.idcolori_ecru = se.idcolori_ecru
        left join sous_traitant st on st.idsous_traitant = se.idmagasin
       where l.idcommande_client = ${idCommande} and se.idligne_commande_client > 0
         and coalesce(se.idligne_expedition_etm, 0) = 0 and coalesce(se.idcommande_donation, 0) = 0
         and not exists (select 1 from stock_fini sf where sf.idstock_ecru = se.idstock_ecru)
         and not exists (select 1 from stock_fini_source s where s.idstock_ecru = se.idstock_ecru)`,
  ])
  return [
    ...trier(fini.map((r): PieceReservee => ({
      forme: 'fini', id: Number(r.id), numero: (r.numero ?? '').trim(), lot: (r.lot ?? '').trim(),
      article: articleDe(r.ref, r.coloris), poids: Number(r.poids) || 0, metrage: Number(r.metrage) || 0,
      lieu: lieuDe(r.mag, r.lieu), etat: (r.etat ?? '').trim() || null, en_teinture: false,
    }))),
    ...trier(ecru.map((r): PieceReservee => ({
      forme: 'ecru', id: Number(r.id), numero: (r.numero ?? '').trim(), lot: (r.lot ?? '').trim(),
      article: articleDe(r.ref, r.coloris), poids: Number(r.poids) || 0, metrage: Number(r.metrage) || 0,
      lieu: lieuDe(r.mag, r.lieu), etat: null, en_teinture: Number(r.teinture) > 0,
    }))),
  ]
}

/**
 * Close the order. With pieces in stock still reserved to it, only when the person agreed to release
 * every one of them (`aLiberer`): they are released and the order closed in ONE transaction; any
 * other piece refuses the whole closing and nothing is written.
 */
export async function cloturerCommande(
  idCommande: number,
  aLiberer: PiecesALiberer = { fini: [], ecru: [] },
): Promise<{ ok: true; liberees: number } | { ok: false; refus: RefusCloture }> {
  return mpsPg().begin(async (t) => {
    const tx = t as unknown as Sql
    const pieces = await piecesReserveesEnStock(idCommande, tx)
    const restantes = piecesNonAcceptees(pieces, aLiberer)
    const demande = aLiberer.fini.length + aLiberer.ecru.length > 0
    const refus = refusCloture(restantes.length > 0 ? pieces : [], demande)
    if (refus) return { ok: false as const, refus }
    // Only what is reserved to THIS order's lines, and still in stock: the ids come from a browser.
    const fini = pieces.filter((p) => p.forme === 'fini').map((p) => p.id)
    const ecru = pieces.filter((p) => p.forme === 'ecru').map((p) => p.id)
    if (fini.length > 0) await tx`update stock_fini set idligne_commande_client = 0 where idstock_fini in ${tx(fini)}`
    if (ecru.length > 0) await tx`update stock_ecru set idligne_commande_client = 0 where idstock_ecru in ${tx(ecru)}`
    await tx`update commande_client set est_soldee = 1 where idcommande_client = ${idCommande}`
    return { ok: true as const, liberees: pieces.length }
  })
}
