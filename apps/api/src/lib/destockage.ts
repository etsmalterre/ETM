// « Déstockage » of finished rolls (Vincent 2026-12-21). A roll put in
// déstockage carries a DISCOUNT and the REASON the client will read:
//   - `stock_fini.destockage`          the flag (legacy column, 0/1);
//   - `stock_fini.destockage_remise`   the discount in % (0 = not decided yet:
//                                      the rolls flagged before this feature);
//   - `stock_fini.destockage_motif`    a key of MOTIFS_DESTOCKAGE;
//   - `stock_fini.destockage_note`     a free sentence, WRITTEN FOR THE CLIENT.
//
// ⚠️ « Tout ce qui est mis en déstockage, ce sera visible dans l'espace client.
// Sinon, on le mettra tout simplement pas en déstockage » (Vincent): there is no
// « visible » switch, and none is to be added. `stock_fini.observations` holds
// shelf codes and internal remarks: never shown as the reason.
//
// The discount applies to the client's NORMAL price of the line (its band, its
// contract or its coefficient): remiseLigne() below, called by
// pricing-ligne-client.ts, so the order form, the line's drawer and the côte
// reprice all read one rule.

import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'
import { partFacturee, type RouleauFacturable } from './ml-non-factures.js'

/** The reasons, as the client reads them. Mirrored in apps/web components/stock/Destockage.tsx
 *  The CHECK of migration 0128 also allows `fin_de_serie`, dropped before release (Vincent). */
export const MOTIFS_DESTOCKAGE = {
  surstock: 'Surstock',
  defaut_aspect: 'Défaut d’aspect',
  hors_tolerance: 'Hors tolérance',
} as const
export type MotifDestockage = keyof typeof MOTIFS_DESTOCKAGE

/** The only discounts (Vincent 2026-12-21: no free value). Mirrored in the web component. */
export const REMISES = [20, 30, 50]
export const NOTE_MAX = 300

export interface Destockage {
  actif: boolean
  remise: number
  motif: MotifDestockage | ''
  note: string
}

const AUCUN: Destockage = { actif: false, remise: 0, motif: '', note: '' }

export type SaisieDestockage = { ok: true; valeur: Destockage } | { ok: false; message: string }

/** Validate what the screen sends. Leaving déstockage clears everything;
 *  entering it needs a discount and a reason. Pure. */
export function validerDestockage(saisie: unknown): SaisieDestockage {
  const s = (saisie ?? {}) as Record<string, unknown>
  if (typeof s.actif !== 'boolean') return { ok: false, message: 'Déstockage : saisie invalide.' }
  if (!s.actif) return { ok: true, valeur: { ...AUCUN } }
  const remise = Number(s.remise)
  if (!REMISES.includes(remise)) return { ok: false, message: 'Déstockage : choisissez la remise.' }
  const motif = String(s.motif ?? '')
  if (!Object.hasOwn(MOTIFS_DESTOCKAGE, motif)) {
    return { ok: false, message: 'Déstockage : choisissez la raison.' }
  }
  const note = String(s.note ?? '').trim()
  if (note.length > NOTE_MAX) {
    return { ok: false, message: `Déstockage : le message au client dépasse ${NOTE_MAX} caractères.` }
  }
  return { ok: true, valeur: { actif: true, remise, motif: motif as MotifDestockage, note } }
}

/** Write the same déstockage on one or several rolls. */
export async function ecrireDestockage(ids: number[], v: Destockage, db: Sql = mpsPg()): Promise<void> {
  if (ids.length === 0) return
  await db`
    UPDATE stock_fini
       SET destockage = ${v.actif ? 1 : 0}, destockage_remise = ${v.remise},
           destockage_motif = ${v.motif}, destockage_note = ${v.note}
     WHERE idstock_fini IN ${db(ids)}`
}

// ── The discount on a client order line ─────────────────────────────────────

export interface RouleauLigne extends RouleauFacturable {
  destockage: number | null
  destockage_remise: number | null
}

export interface RemiseLigne {
  /** Discounted rolls reserved to the line, and their billed quantity in the line's unit. */
  nb: number
  quantite: number
  /** The discount of those rolls: the common one, or null when they differ. */
  remise: number | null
  /** Share taken off the line's unit price (0.3 = the whole line is at −30 %). */
  taux: number
}

/** The discount a line earns from the rolls reserved to it. A line has ONE unit
 *  price, so its rolls' discounts are weighted by quantity over the whole line:
 *  what no déstockage roll covers stays at the normal price. Null when no
 *  reserved roll carries a discount. Pure. */
export function remiseLigne(rouleaux: RouleauLigne[], quantiteLigne: number, dim: 'metrage' | 'poids'): RemiseLigne | null {
  let nb = 0
  let quantite = 0
  let remisee = 0
  let total = 0
  const remises = new Set<number>()
  for (const r of rouleaux) {
    const q = partFacturee(r, dim)
    total += q
    const remise = Number(r.destockage) === 1 ? Number(r.destockage_remise) || 0 : 0
    if (remise <= 0 || q <= 0) continue
    nb++
    quantite += q
    remisee += q * remise
    remises.add(remise)
  }
  if (nb === 0) return null
  // The rolls rarely make the exact quantity ordered: a few metres missing on a
  // line served by déstockage only are not « the rest at the normal price ».
  const base = nb === rouleaux.length && total >= quantiteLigne * COUVERTURE ? total : Math.max(quantiteLigne, total)
  return {
    nb,
    quantite: Math.round(quantite * 100) / 100,
    remise: remises.size === 1 ? [...remises][0] : null,
    taux: remisee / base / 100,
  }
}

/** Rolls covering 90 % of a line cover it: the shipped threshold of the order lines (SEUIL_EXPEDIE). */
const COUVERTURE = 0.9

/** The rolls reserved to a client line, with what the discount needs. */
export async function rouleauxDeLigne(IDligne_commande_client: number): Promise<RouleauLigne[]> {
  if (!(IDligne_commande_client > 0)) return []
  return await mpsPg()<RouleauLigne[]>`
    SELECT poids, metrage, ml_non_factures, destockage, destockage_remise
      FROM stock_fini WHERE idligne_commande_client = ${IDligne_commande_client}`
}
