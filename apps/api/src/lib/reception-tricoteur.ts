// Receiving the écru of a knitter other than Tricotage Malterre (LIVA #1411, Chamatex order 9155).
//
// Two facts the reception needs that TRM's rolls never asked for:
//
// 1. A knitter may bring its own yarn (Chamatex buys it and sells us the écru): such a line has no
//    yarn of ours affected (no asso_fil_lignecmdsst row), so the reception must not wait for one.
//    Its shares are typed on the order (lib/parts-tricotage.ts: the entry point).
//    Once a roll was received that way, affecting our yarn to the line makes no sense: refused.
//
// 2. A roll is where the knitter delivered it: an external knitter usually ships straight to the
//    dyer (9155: « Matel, 93 rue de Matel, Roanne »). Its `IDmagasin` is that place — 0 = the
//    factory, shown « Malterre », else the dyer's sous_traitant id — or « Ennoblir » from the client
//    line stays greyed with « pièces à transférer » (lib/statut-ligne-client.ts `ecruATransferer`).
//    The order's delivery address is written under the KNITTER (the address book is per partner),
//    so the place is recognised by street + postcode against the dyers' own addresses; the person
//    confirms or corrects it in the reception dialog.

import { mpsPg } from './mps-pg.js'
import { TRICOTAGE_MALTERRE_ID } from './sst-tricotage.js'

export const TYPE_SST_ENNOBLISSEUR = 2

export interface LieuReception { id: number; nom: string }

export interface ReceptionTricoteur {
  /** the knitter brings its yarn: rolls are received without any yarn of ours affected */
  filDuTricoteur: boolean
  /** the place is asked at the reception: an external knitter (TRM's rolls reach the factory) */
  lieuDemande: boolean
  /** where a roll lands by default (0 = Malterre) */
  lieuDefaut: number
  /** the places a roll can land: Malterre, then the dyers */
  lieux: LieuReception[]
}

/** Pure: an address reduced to what identifies a place (case, accents, spaces, punctuation). */
export function cleAdresse(adresse1: string | null | undefined, cp: string | null | undefined): string {
  const rue = String(adresse1 ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const code = String(cp ?? '').replace(/\s+/g, '')
  return rue && code ? `${rue}|${code}` : ''
}

/** Pure: the knitter brings its yarn when it is not TRM and no yarn of ours is affected to the line. */
export function filDuTricoteur(p: { idSousTraitant: number; nbAffectations: number }): boolean {
  return p.idSousTraitant !== TRICOTAGE_MALTERRE_ID && p.nbAffectations === 0
}

/** Pure: the dyer whose own address is the delivery address, else 0 (Malterre). */
export function lieuDeLivraison(
  livraison: { idsous_traitant: number; adresse1: string | null; cp: string | null } | null,
  ennoblisseurs: ReadonlySet<number>,
  adressesEnnoblisseurs: readonly { idsous_traitant: number; adresse1: string | null; cp: string | null }[],
): number {
  if (!livraison) return 0
  if (ennoblisseurs.has(livraison.idsous_traitant)) return livraison.idsous_traitant
  const cle = cleAdresse(livraison.adresse1, livraison.cp)
  if (!cle) return 0
  const trouves = new Set(adressesEnnoblisseurs
    .filter((a) => cleAdresse(a.adresse1, a.cp) === cle)
    .map((a) => a.idsous_traitant))
  return trouves.size === 1 ? [...trouves][0] : 0
}

/** The places a roll can land: Malterre, then the visible dyers by name. */
export async function lieuxReception(): Promise<LieuReception[]> {
  const rows = await mpsPg()<{ idsous_traitant: number; nom: string | null }[]>`
    SELECT idsous_traitant, nom FROM sous_traitant
    WHERE idtype_sst = ${TYPE_SST_ENNOBLISSEUR} AND est_visible = 1
    ORDER BY nom`
  return [
    { id: 0, nom: 'Malterre' },
    ...rows.map((r) => ({ id: Number(r.idsous_traitant), nom: String(r.nom ?? '').trim() || `#${r.idsous_traitant}` })),
  ]
}

/** What the reception of a knitting line needs to know. */
export async function receptionTricoteur(commandeId: number, ligneId: number): Promise<ReceptionTricoteur> {
  const sql = mpsPg()
  const [cmd] = await sql<{ idsous_traitant: number; idadresse_livraison: number }[]>`
    SELECT idsous_traitant, idadresse_livraison FROM commande_sous_traitant
    WHERE idcommande_sous_traitant = ${commandeId}`
  const idSst = Number(cmd?.idsous_traitant) || 0
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM asso_fil_lignecmdsst WHERE idligne_commande_sous_traitant = ${ligneId}`
  const lieux = await lieuxReception()
  // TRM's rolls reach ETM through its own shipping: the factory, as before.
  if (idSst === TRICOTAGE_MALTERRE_ID) return { filDuTricoteur: false, lieuDemande: false, lieuDefaut: 0, lieux }

  const ennoblisseurs = new Set(lieux.map((l) => l.id).filter((id) => id > 0))
  const idAdr = Number(cmd?.idadresse_livraison) || 0
  const [livraison] = idAdr > 0
    ? await sql<{ idsous_traitant: number; adresse1: string | null; cp: string | null }[]>`
        SELECT idsous_traitant, adresse1, cp FROM adresse WHERE idadresse = ${idAdr}`
    : []
  const adresses = ennoblisseurs.size > 0
    ? await sql<{ idsous_traitant: number; adresse1: string | null; cp: string | null }[]>`
        SELECT idsous_traitant, adresse1, cp FROM adresse WHERE idsous_traitant IN ${sql([...ennoblisseurs])}`
    : []
  return {
    filDuTricoteur: filDuTricoteur({ idSousTraitant: idSst, nbAffectations: Number(n) || 0 }),
    lieuDemande: true,
    lieuDefaut: lieuDeLivraison(
      livraison ? { ...livraison, idsous_traitant: Number(livraison.idsous_traitant) || 0 } : null,
      ennoblisseurs,
      adresses.map((a) => ({ ...a, idsous_traitant: Number(a.idsous_traitant) || 0 })),
    ),
    lieux,
  }
}
