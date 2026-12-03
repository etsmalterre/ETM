// Archiving a client's reference (Clients › Gestion › Références, LIVA #1430).
//
// An archived `designation_client` leaves the client's catalogue: order and
// devis pickers, the client's negotiated price (lib/tarif-client.ts), the
// soumissions and the espace client all skip it already. What was missing is
// the gesture, and its one guard:
//
//   a reference still carried by an order that is not « soldée » cannot be
//   archived (Vincent 2026-12-03). Out of the catalogue, a line of that order
//   re-priced later would fall back to the standard grid, without its contract
//   or coefficient.
//
// Unarchiving has no guard. The hidden « Reference Associée » rows (caché = 1)
// are never archived on their own: they follow their parent's settings.
//
// The same orders lock three settings of the reference (Vincent 2026-12-03):
//   - its ARTICLE (finition + internal reference) once any order of the client,
//     soldée or not, carried it: another article is another reference;
//   - its selling UNIT while an order that is not soldée carries it;
//   - each COLORIS while an order that is not soldée carries it (a coloris
//     unticked is archived, never deleted: its price and contracts stay).
//
// A line carries a reference by its type + internal reference: ETM never
// writes `ligne_commande_client.iddesignation_client` (0 on 104 of the 189
// open lines, 2026-12-03), so two references of one client on the same article
// share their orders.

import { mpsPg } from './mps-pg.js'

/** What a designation points at: a fini (IDref_fini > 0) or else a tombé de métier. */
export interface RefDesignation {
  IDref_fini: number
  IDref_ecru: number
}

/** One line of an order of the client that is not « soldée ». */
export interface LigneOuverte {
  numero: string
  /** ligne_commande_client.type: 1 = écru, 2 = fini, 3 = divers. */
  type: number
  idreference: number
  /** The line's coloris, in the catalog of its reference (dyed: ref_fini_colori, washed / écru: colori_ecru). */
  idcolori?: number
}

/** The line type and internal reference a designation is ordered under.
 *  A designation with a fini is a FINI reference even when its row also names
 *  the écru it is made of: it never matches an écru line. */
function cibleDe(ref: RefDesignation): { type: number; id: number } {
  return ref.IDref_fini > 0 ? { type: 2, id: ref.IDref_fini } : { type: 1, id: ref.IDref_ecru }
}

const trierNumeros = (numeros: Iterable<string>) =>
  [...new Set(numeros)].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true }))

/** The numbers of the open orders that carry the reference, sorted, once each. */
export function commandesBloquantes(ref: RefDesignation, lignes: LigneOuverte[]): string[] {
  const { type, id } = cibleDe(ref)
  if (!(id > 0)) return []
  return trierNumeros(lignes.filter((l) => l.type === type && l.idreference === id).map((l) => l.numero))
}

/** Among the coloris about to leave the reference, those an open order carries,
 *  with the orders. Empty = every one of them may go. */
export function colorisBloquants(
  ref: RefDesignation, colorisRetires: number[], lignes: LigneOuverte[],
): { coloris: number[]; numeros: string[] } {
  const { type, id } = cibleDe(ref)
  const retires = new Set(colorisRetires.filter((c) => c > 0))
  if (!(id > 0) || retires.size === 0) return { coloris: [], numeros: [] }
  const coloris = new Set<number>()
  const numeros: string[] = []
  for (const l of lignes) {
    const c = l.idcolori ?? 0
    if (l.type === type && l.idreference === id && retires.has(c)) { coloris.add(c); numeros.push(l.numero) }
  }
  return { coloris: [...coloris].sort((a, b) => a - b), numeros: trierNumeros(numeros) }
}

/** « une commande non soldée (N° 3944) » / « des commandes non soldées (N° 1, N° 2 et 3 autres) ». */
function commandesEnClair(numeros: string[]): string {
  const liste = numeros.slice(0, 5).map((n) => `N° ${n}`).join(', ')
  const reste = numeros.length > 5 ? ` et ${numeros.length - 5} autre${numeros.length - 5 > 1 ? 's' : ''}` : ''
  return numeros.length === 1 ? `une commande non soldée (${liste})` : `des commandes non soldées (${liste}${reste})`
}

/** The sentence shown when the archive is refused. */
export function messageRefusArchivage(numeros: string[]): string {
  return `Cette référence est sur ${commandesEnClair(numeros)} : elle ne peut pas être archivée.`
}

/** The sentence shown when the selling unit may not change. */
export function messageRefusUnite(numeros: string[]): string {
  return `Cette référence est sur ${commandesEnClair(numeros)} : son unité de vente ne peut pas changer.`
}

/** The sentence shown when a coloris may not be unticked. */
export function messageRefusColoris(libelles: string[], numeros: string[]): string {
  return libelles.length === 1
    ? `Le coloris ${libelles[0]} est sur ${commandesEnClair(numeros)} : il ne peut pas être retiré.`
    : `Les coloris ${libelles.join(', ')} sont sur ${commandesEnClair(numeros)} : ils ne peuvent pas être retirés.`
}

/** The sentence shown when the article of an ordered reference is changed. */
export const MESSAGE_ARTICLE_COMMANDE =
  'Cette référence a déjà été commandée par le client : son article (finition, référence interne) ne peut plus changer. '
  + 'Créez une nouvelle référence et archivez celle-ci.'

/** Key of an article in `refsCommandees()`. */
export function cleArticle(ref: RefDesignation): string {
  const { type, id } = cibleDe(ref)
  return `${type}:${id}`
}

/** Every article the client ever ordered, soldée or not (keys of `cleArticle`). */
export async function refsCommandees(idClient: number): Promise<Set<string>> {
  const rows = await mpsPg()<{ type: number | null; idreference: number | null }[]>`
    SELECT DISTINCT l.type, l.idreference
      FROM ligne_commande_client l
      JOIN commande_client cc ON cc.idcommande_client = l.idcommande_client
     WHERE cc.idclient = ${idClient} AND l.type IN (1, 2) AND l.idreference > 0`
  return new Set(rows.map((r) => `${Number(r.type) || 0}:${Number(r.idreference) || 0}`))
}

/** The écru and fini lines of the client's orders that are not « soldée ». */
export async function lignesOuvertes(idClient: number): Promise<LigneOuverte[]> {
  const rows = await mpsPg()<{ numero: number | string | null; type: number | null; idreference: number | null; idcolori: number | null }[]>`
    SELECT cc.numero, l.type, l.idreference, l.idcolori
      FROM ligne_commande_client l
      JOIN commande_client cc ON cc.idcommande_client = l.idcommande_client
     WHERE cc.idclient = ${idClient} AND COALESCE(cc.est_soldee, 0) = 0
       AND l.type IN (1, 2) AND l.idreference > 0`
  // `numero` is an integer column on PostgreSQL: String() it before any string method.
  return rows.map((r) => ({
    numero: String(r.numero ?? ''), type: Number(r.type) || 0,
    idreference: Number(r.idreference) || 0, idcolori: Number(r.idcolori) || 0,
  }))
}

export type ResultatArchivage =
  | { ok: true }
  | { ok: false; raison: 'introuvable' }
  | { ok: false; raison: 'commande_en_cours'; numeros: string[]; message: string }

/** Archive or unarchive one reference of a client. Scoped to the client (another
 *  client's designation, or a hidden associated row, is « introuvable »). */
export async function archiverRefClient(idClient: number, did: number, archive: boolean): Promise<ResultatArchivage> {
  const sql = mpsPg()
  const [d] = await sql<{ idref_fini: number | null; idref_ecru: number | null }[]>`
    SELECT idref_fini, idref_ecru FROM designation_client
     WHERE iddesignation_client = ${did} AND idclient = ${idClient} AND COALESCE(cache, 0) = 0`
  if (!d) return { ok: false, raison: 'introuvable' }

  if (archive) {
    const numeros = commandesBloquantes(
      { IDref_fini: Number(d.idref_fini) || 0, IDref_ecru: Number(d.idref_ecru) || 0 },
      await lignesOuvertes(idClient),
    )
    if (numeros.length > 0) {
      return { ok: false, raison: 'commande_en_cours', numeros, message: messageRefusArchivage(numeros) }
    }
  }
  // date_modification is what the website snapshot dates the reference with;
  // written in the API's local time, like every other writer of the row (as text:
  // a timestamp parameter would go through the driver's UTC conversion).
  await sql`
    UPDATE designation_client SET archive = ${archive ? 1 : 0}, date_modification = ${maintenant()}::text::timestamp
     WHERE iddesignation_client = ${did} AND idclient = ${idClient}`
  return { ok: true }
}

function maintenant(): string {
  const d = new Date()
  const p = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
