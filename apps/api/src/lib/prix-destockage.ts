// The price of a client line whose reserved rolls are in déstockage
// (lib/destockage.ts): what the line's drawer shows, and the one-click write.
// Nothing changes a price without a click: reserving a roll never reprices the
// line by itself, the order may already be confirmed to the client.

import { mpsPg } from './mps-pg.js'
import { calcLignePriceClient, prixDeLigne } from './pricing-ligne-client.js'

export interface PrixDestockage {
  nb: number
  remise: number | null
  quantite: number
  /** The client's normal price for the line's quantity. */
  prix_normal: number
  prix_remise: number
  /** What the line carries today. */
  prix_actuel: number
  /** Already on an invoice: the price no longer moves. */
  facturee: boolean
}

interface Ligne { idclient: number; type: number; idreference: number; idcolori: number; quantite: number; unite: number; prix: number; facturee: boolean }

async function chargerLigne(commandeId: number, ligneId: number): Promise<Ligne | null> {
  const [l] = await mpsPg()<Ligne[]>`
    SELECT c.idclient, l.type, l.idreference, l.idcolori, l.quantite, l.unite, l.prix,
           EXISTS (SELECT 1 FROM ligne_expedition le
                    WHERE le.idligne_commande_client = l.idligne_commande_client AND le.est_facture = 1) AS facturee
      FROM ligne_commande_client l JOIN commande_client c ON c.idcommande_client = l.idcommande_client
     WHERE l.idligne_commande_client = ${ligneId} AND l.idcommande_client = ${commandeId}`
  return l ?? null
}

const tarifer = (commandeId: number, ligneId: number, l: Ligne) => calcLignePriceClient({
  type: Number(l.type), IDreference: Number(l.idreference), IDcolori: Number(l.idcolori),
  quantite: Number(l.quantite) || 0, unite: Number(l.unite),
  IDclient: Number(l.idclient), IDcommande_client: commandeId, IDligne_commande_client: ligneId,
})

/** Null when no reserved roll carries a discount, or the line has no tariff price. */
export async function prixDestockage(commandeId: number, ligneId: number): Promise<PrixDestockage | null> {
  const l = await chargerLigne(commandeId, ligneId)
  if (!l) return null
  const r = await tarifer(commandeId, ligneId, l)
  if (!r.destockage || r.prix == null) return null
  const { nb, remise, quantite, prix } = r.destockage
  return { nb, remise, quantite, prix_normal: r.prix, prix_remise: prix, prix_actuel: Number(l.prix) || 0, facturee: l.facturee }
}

export type ApplicationPrix = { ok: true; prix: number } | { ok: false; raison: 'introuvable' | 'facturee' | 'sans_tarif' }

/** Give the line the price its rolls earn: discounted, or the normal one when
 *  its last déstockage roll was taken off. Recomputed here, never trusted from
 *  the browser. */
export async function appliquerPrixDestockage(commandeId: number, ligneId: number): Promise<ApplicationPrix> {
  const l = await chargerLigne(commandeId, ligneId)
  if (!l) return { ok: false, raison: 'introuvable' }
  if (l.facturee) return { ok: false, raison: 'facturee' }
  const r = await tarifer(commandeId, ligneId, l)
  const prix = prixDeLigne(r)
  if (!r.priceable || r.blocked || prix == null) return { ok: false, raison: 'sans_tarif' }
  await mpsPg()`UPDATE ligne_commande_client SET prix = ${prix} WHERE idligne_commande_client = ${ligneId}`
  return { ok: true, prix }
}
