// « Déstockage » of the espace client: the finished rolls Malterre sells off, as ONE client sees them — read by
// GET /api/site/espace/clients/:id/destockage (routes/webservice-site.ts). The shape is the portal's contract (its
// packages/api `DestockageApi`), field for field.
//
// Decided by Vincent, 2026-12-21:
//   - only what was put in déstockage with a discount AND a reason (lib/destockage.ts): the ~280 rolls flagged
//     before that feature (« à fixer ») never show;
//   - every client sees every déstockage. One exception, agreed with him: a coloris that is in ONE client's
//     catalogue only is shown to that client alone (it may be their own colour);
//   - whole rolls: a client picks rolls, never metres.
//
// Left out: a roll reserved, shipped, given away, not « Validé », or OWNED by a client (`idproprietaire`: feat
// coop's rolls sit in our stock, they are not ours to sell).
//
// The price is the order line's (lib/pricing-ligne-client.ts): the client's normal unit price at the band the
// quantity reaches — contract, coefficient or standard grid; standard for a pair outside their catalogue — less
// the rolls' discount weighted by quantity. The nine bands are sent, not the ones of `lst_tranche`: the ERP bills
// on the nine. `grille` null = no price to show (contract expired, reference the engine refuses): the portal says
// so, never a standard price in place of an expired contract.
//
// Never sent: `observations` (shelf codes, internal remarks), the lot, the place, whose coloris it is.

import { mpsPg } from './mps-pg.js'
import { MOTIFS_DESTOCKAGE, REMISES, type MotifDestockage } from './destockage.js'
import { partFacturee } from './ml-non-factures.js'
import { calcTarifRefFini, type TarifResult } from './pricing-fini-tarif.js'
import { contratPriceFn } from './pricing-ligne-client.js'
import { rollSizeFor } from './roll-geometry.js'
import { NB_RLX_TO_TRANCHE_IDX, resolveLigneTarifMode, type LigneTarifMode, type PrixUnit } from './tarif-client.js'
import { getSiteSnapshot } from './webservice-site-store.js'

export interface GrilleDestockage {
  /** Quantity of one roll of the tariff, in `unite`: what the bands count in (a real roll is often shorter). */
  tailleRouleau: number
  /** The nine bands; `rouleaux` 0 = less than one. € HT per `unite`, before the discount. */
  tranches: { rouleaux: number; prix: number }[]
}

export interface RouleauDestockage {
  id: number
  numero: string
  metrage: number
  poids: number
  /** What is billed, in the article's `unite` (its « Ml non facturés » taken off). */
  quantite: number
  remise: number
  motif: MotifDestockage
  motifLibelle: string
  /** The sentence written for the client, '' when none. */
  note: string
  secondChoix: boolean
}

export interface ArticleDestockage {
  idRefFini: number
  idColoris: number
  reference: string
  titre: string
  coloris: string
  contexture: string
  /** g/m², 0 when unknown */
  poidsM2: number
  /** cm, 0 when unknown */
  laize: number
  vertus: { IDVertu: number; Label: string }[]
  matiere: { label: string; proportion: number }[]
  unite: PrixUnit
  grille: GrilleDestockage | null
  rouleaux: RouleauDestockage[]
}

export interface RouleauRow {
  id: number; numero: string | null; ref: number; idcoloris: number; reference: string | null; designation: string | null; coloris: string | null
  metrage: number | null; poids: number | null; ml_non_factures: number | null; second_choix: number | null
  remise: number; motif: string; note: string | null
  /** Clients whose live catalogue holds this coloris (at most 2 are listed: one is all the rule needs to tell). */
  clients: number[] | null
}

/** Whether this client may see the coloris: everyone, unless it is in one client's catalogue only. Pure. */
export function colorisVisible(clients: readonly number[] | null, idClient: number): boolean {
  return clients?.length !== 1 || clients[0] === idClient
}

/** The client's nine prices on one article, or null when it has none to show. Pure. */
export function grilleDestockage(
  tarif: Pick<TarifResult, 'ref_ecru' | 'rendement' | 'tranches'>,
  mode: Pick<LigneTarifMode, 'tarif_mode' | 'contrat_actif' | 'contrat_expire' | 'prix_unit'> | null,
): GrilleDestockage | null {
  if (mode?.contrat_expire || !tarif.ref_ecru || tarif.tranches.length === 0) return null
  const unite = mode?.prix_unit === 'Kg' ? 1 : 3
  const tailleRouleau = rollSizeFor(unite, tarif.ref_ecru.poids, tarif.rendement)
  if (!(tailleRouleau > 0)) return null
  let prixA = (j: number) => (unite === 3 ? tarif.tranches[j].moPrixDeVenteAuMl : tarif.tranches[j].moPrixDeVenteAuKg)
  if (mode?.tarif_mode === 'contrat') {
    const rendement = Math.round(tarif.rendement * 100) / 100
    const contrat = mode.contrat_actif && contratPriceFn(mode.contrat_actif, unite, rendement, mode.prix_unit)
    if (!contrat) return null
    prixA = contrat
  }
  const tranches = Object.entries(NB_RLX_TO_TRANCHE_IDX)
    .map(([rouleaux, idx]) => ({ rouleaux: Number(rouleaux), prix: prixA(idx) }))
    .sort((a, b) => a.rouleaux - b.rouleaux)
  return tranches.every((t) => t.prix > 0) ? { tailleRouleau, tranches } : null
}

/** One row as the client reads it, or null when nothing of it is billed. Pure. */
export function rouleauDestockage(r: RouleauRow, unite: PrixUnit): RouleauDestockage | null {
  const quantite = Math.round(partFacturee(r, unite === 'Kg' ? 'poids' : 'metrage') * 100) / 100
  if (!(quantite > 0)) return null
  const motif = r.motif as MotifDestockage
  return {
    id: r.id,
    numero: String(r.numero ?? '').trim(),
    metrage: Math.round((Number(r.metrage) || 0) * 100) / 100,
    poids: Math.round((Number(r.poids) || 0) * 100) / 100,
    quantite,
    remise: Number(r.remise),
    motif,
    motifLibelle: MOTIFS_DESTOCKAGE[motif],
    note: String(r.note ?? '').trim(),
    secondChoix: Number(r.second_choix) === 1,
  }
}

async function lireRouleaux(): Promise<RouleauRow[]> {
  const sql = mpsPg()
  return await sql<RouleauRow[]>`
    SELECT sf.idstock_fini AS id, sf.numero::text AS numero, sf.idref_fini AS ref, sf.idcoloris,
           rf.reference::text AS reference, rf.designation::text AS designation,
           (CASE WHEN COALESCE(rf.avec_teinture, 0) <> 0 THEN rfc.reference ELSE ce.reference END)::text AS coloris,
           sf.metrage::float8 AS metrage, sf.poids::float8 AS poids, sf.ml_non_factures::float8 AS ml_non_factures, sf.second_choix,
           sf.destockage_remise AS remise, sf.destockage_motif AS motif, sf.destockage_note AS note,
           (SELECT array_agg(x.idclient) FROM (
              SELECT DISTINCT dc.idclient FROM designation_client dc
                JOIN ref_client_colori rc ON rc.iddesignation_client = dc.iddesignation_client
               WHERE dc.idref_fini = sf.idref_fini AND COALESCE(dc.archive, 0) = 0 AND COALESCE(rc.archive, 0) = 0
                 AND (CASE WHEN COALESCE(rf.avec_teinture, 0) <> 0 THEN rc.idref_fini_colori ELSE rc.idcolori_ecru END) = sf.idcoloris
               LIMIT 2) x) AS clients
      FROM stock_fini sf
      JOIN ref_fini rf ON rf.idref_fini = sf.idref_fini
      LEFT JOIN ref_fini_colori rfc ON rfc.idref_fini_colori = sf.idcoloris
      LEFT JOIN colori_ecru ce ON ce.idcolori_ecru = sf.idcoloris
     WHERE sf.destockage = 1 AND sf.destockage_remise IN ${sql(REMISES)} AND sf.destockage_motif IN ${sql(Object.keys(MOTIFS_DESTOCKAGE))}
       AND sf.idetat_stock_fini = 3
       AND COALESCE(sf.idligne_commande_client, 0) = 0 AND COALESCE(sf.idligne_expedition, 0) = 0
       AND COALESCE(sf.don, 0) = 0 AND COALESCE(sf.idcommande_donation, 0) = 0 AND COALESCE(sf.idproprietaire, 0) = 0
     ORDER BY sf.metrage DESC, sf.idstock_fini`
}

// The prices barely move within minutes; the rolls are read at each call (one reserved in ETM must leave at once).
const TTL_MS = 5 * 60_000
type Prix = { unite: PrixUnit; grille: GrilleDestockage | null }
const cachePrix = new Map<string, { at: number; valeur: Promise<Prix> }>()

async function chargerPrix(idClient: number, ref: number, coloris: number): Promise<Prix> {
  const mode = await resolveLigneTarifMode({ IDclient: idClient, type: 2, IDreference: ref, IDcolori: coloris })
  const coefficient = mode?.tarif_mode === 'coefficient' && mode.coefficient > 0 ? { coefficient: mode.coefficient / 100 } : undefined
  const tarif = await calcTarifRefFini(ref, coloris, coefficient)
  return { unite: mode?.prix_unit ?? 'Ml', grille: grilleDestockage(tarif, mode) }
}

function prixArticle(idClient: number, ref: number, coloris: number): Promise<Prix> {
  const now = Date.now()
  for (const [k, v] of cachePrix) if (now - v.at >= TTL_MS) cachePrix.delete(k)
  const cle = `${idClient}|${ref}|${coloris}`
  const hit = cachePrix.get(cle)
  if (hit) return hit.valeur
  const valeur = chargerPrix(idClient, ref, coloris)
  cachePrix.set(cle, { at: now, valeur })
  valeur.catch(() => cachePrix.delete(cle))
  return valeur
}

export async function destockageClient(idClient: number): Promise<ArticleDestockage[]> {
  const [rows, site] = await Promise.all([lireRouleaux(), getSiteSnapshot()])
  const groupes = new Map<string, RouleauRow[]>()
  for (const r of rows) {
    if (!colorisVisible(r.clients, idClient)) continue
    const cle = `${r.ref}|${r.idcoloris}`
    groupes.set(cle, [...(groupes.get(cle) ?? []), r])
  }
  const out: ArticleDestockage[] = []
  const aFaire = [...groupes.values()]
  // A few articles at a time: each one is a dozen small queries.
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let g = aFaire.pop(); g; g = aFaire.pop()) {
      const { ref, idcoloris, reference, designation, coloris } = g[0]
      const { unite, grille } = await prixArticle(idClient, ref, idcoloris)
      const rouleaux = g.map((r) => rouleauDestockage(r, unite)).filter((r): r is RouleauDestockage => r !== null)
      if (rouleaux.length === 0) continue
      // Absent for an archived reference: its rolls are still for sale, under its name alone.
      const fiche = site.refInterne[String(ref)]?.ref_produit
      out.push({
        idRefFini: ref, idColoris: idcoloris,
        reference: String(reference ?? '').trim(), titre: String(designation ?? '').trim(), coloris: String(coloris ?? '').trim(),
        contexture: fiche?.contexture ?? '', poidsM2: fiche?.poids ?? 0, laize: fiche?.laize ?? 0,
        vertus: fiche?.vertus ?? [], matiere: fiche?.matiere ?? [],
        unite, grille, rouleaux,
      })
    }
  }))
  return out.sort((a, b) => a.reference.localeCompare(b.reference, 'fr', { numeric: true }) || a.coloris.localeCompare(b.coloris, 'fr'))
}
