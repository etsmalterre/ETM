// Expe › Transporteurs › Tarif (repo expe; Vincent 2026-12-08): a carrier's
// price grids, to check its invoices line by line (the invoice of a month is
// checked against the grid of each line's pickup day).
//
// Mazet's model only, on purpose not generalised (migration 0106):
//   - a price by département of delivery, and Mazet's own rows for the
//     « haute montagne » and « île » communes of its list
//     (transporteur_localite), never the base x 1.7 recomputed: its figures
//     differ by a cent here and there;
//   - 19 weight tranches (TRANCHES): a flat price for each 10 kg up to 99 kg,
//     then a price a 100 kg for each 100 kg up to 1000 kg, on the weight
//     rounded up to the next 10 kg (« unités taxées »: 175 kg → 180 → 1,8);
//   - the gasoil surcharge is not in the grid: a monthly rate, at the foot of
//     the invoice.
//
// A grid is valid from a day to a day (or open); the periods of one carrier
// never overlap. It is corrected in the screen (prices, period, wording); the
// first one, Mazet 2026, was imported by migration 0107.

import type { Sql } from 'postgres'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'
import type { Auteur } from './expe-envoi.js'

export type Zone = 'normale' | 'haute_montagne' | 'ile'
export const ZONES: readonly Zone[] = ['normale', 'haute_montagne', 'ile']

export interface Tranche {
  /** kg, inclusive. */
  de: number
  a: number
  /** true: a flat price; false: a price a 100 kg. */
  forfait: boolean
}

/** The 19 tranches of a grid's rows, in the order of `prix`. */
export const TRANCHES: readonly Tranche[] = [
  ...Array.from({ length: 10 }, (_, i) => ({ de: i * 10, a: i * 10 + 9, forfait: true })),
  ...Array.from({ length: 9 }, (_, i) => ({ de: (i + 1) * 100, a: i === 8 ? 1000 : (i + 1) * 100 + 99, forfait: false })),
]

/** The rows of a grid made from nothing: Mazet's départements (01 to 95,
 *  Corsica 20, Monaco 98), every price empty. */
export const DEPARTEMENTS: readonly (readonly [string, string])[] = [
  ['01', 'Ain'], ['02', 'Aisne'], ['03', 'Allier'], ['04', 'Alpes-de-Haute-Provence'], ['05', 'Hautes-Alpes'],
  ['06', 'Alpes-Maritimes'], ['07', 'Ardèche'], ['08', 'Ardennes'], ['09', 'Ariège'], ['10', 'Aube'], ['11', 'Aude'],
  ['12', 'Aveyron'], ['13', 'Bouches-du-Rhône'], ['14', 'Calvados'], ['15', 'Cantal'], ['16', 'Charente'],
  ['17', 'Charente-Maritime'], ['18', 'Cher'], ['19', 'Corrèze'], ['20', 'Corse'], ['21', "Côte-d'Or"],
  ['22', "Côtes-d'Armor"], ['23', 'Creuse'], ['24', 'Dordogne'], ['25', 'Doubs'], ['26', 'Drôme'], ['27', 'Eure'],
  ['28', 'Eure-et-Loir'], ['29', 'Finistère'], ['30', 'Gard'], ['31', 'Haute-Garonne'], ['32', 'Gers'],
  ['33', 'Gironde'], ['34', 'Hérault'], ['35', 'Ille-et-Vilaine'], ['36', 'Indre'], ['37', 'Indre-et-Loire'],
  ['38', 'Isère'], ['39', 'Jura'], ['40', 'Landes'], ['41', 'Loir-et-Cher'], ['42', 'Loire'], ['43', 'Haute-Loire'],
  ['44', 'Loire-Atlantique'], ['45', 'Loiret'], ['46', 'Lot'], ['47', 'Lot-et-Garonne'], ['48', 'Lozère'],
  ['49', 'Maine-et-Loire'], ['50', 'Manche'], ['51', 'Marne'], ['52', 'Haute-Marne'], ['53', 'Mayenne'],
  ['54', 'Meurthe-et-Moselle'], ['55', 'Meuse'], ['56', 'Morbihan'], ['57', 'Moselle'], ['58', 'Nièvre'],
  ['59', 'Nord'], ['60', 'Oise'], ['61', 'Orne'], ['62', 'Pas-de-Calais'], ['63', 'Puy-de-Dôme'],
  ['64', 'Pyrénées-Atlantiques'], ['65', 'Hautes-Pyrénées'], ['66', 'Pyrénées-Orientales'], ['67', 'Bas-Rhin'],
  ['68', 'Haut-Rhin'], ['69', 'Rhône'], ['70', 'Haute-Saône'], ['71', 'Saône-et-Loire'], ['72', 'Sarthe'],
  ['73', 'Savoie'], ['74', 'Haute-Savoie'], ['75', 'Paris'], ['76', 'Seine-Maritime'], ['77', 'Seine-et-Marne'],
  ['78', 'Yvelines'], ['79', 'Deux-Sèvres'], ['80', 'Somme'], ['81', 'Tarn'], ['82', 'Tarn-et-Garonne'],
  ['83', 'Var'], ['84', 'Vaucluse'], ['85', 'Vendée'], ['86', 'Vienne'], ['87', 'Haute-Vienne'], ['88', 'Vosges'],
  ['89', 'Yonne'], ['90', 'Territoire de Belfort'], ['91', 'Essonne'], ['92', 'Hauts-de-Seine'],
  ['93', 'Seine-Saint-Denis'], ['94', 'Val-de-Marne'], ['95', "Val-d'Oise"], ['98', 'Monaco'],
]

export interface LigneGrille {
  departement: string
  zone: Zone
  libelle: string
  /** € HT, one per tranche; null where the grid says nothing. */
  prix: (number | null)[]
}

export interface ResumeGrille {
  id: number
  idtransporteur: number
  /** 'YYYY-MM-DD' */
  valable_du: string
  /** 'YYYY-MM-DD', null = open. */
  valable_au: string | null
  libelle: string
  conditions: string
  /** 'YYYY-MM-DD HH:MM' (Europe/Paris) and who: the last change. */
  modifie_le: string
  modifie_par: string
}

export interface Grille extends ResumeGrille {
  lignes: LigneGrille[]
  nb_localites: number
}

// ── Rules (pure) ─────────────────────────────────────────

const arrondi2 = (n: number) => Math.round(n * 100) / 100

/** The weight the carrier bills a 100 kg: rounded up to the next 10 kg past
 *  99 kg; the real weight below (a flat price). */
export function poidsTaxe(poids: number): number {
  return poids > 99 ? Math.ceil(poids / 10 - 1e-9) * 10 : poids
}

/** Index in TRANCHES of a weight (kg, real), null beyond 1000 kg taxed or
 *  for nothing. « > 9 à 19 »: 9,5 kg is in the second tranche. */
export function indiceTranche(poids: number): number | null {
  if (!(poids > 0)) return null
  if (poids <= 99) return poids <= 9 ? 0 : Math.ceil((poids - 9) / 10 - 1e-9)
  const taxe = poidsTaxe(poids)
  if (taxe > 1000) return null
  return 10 + Math.min(8, Math.floor(taxe / 100) - 1)
}

export interface Calcul {
  departement: string
  zone: Zone
  poids: number
  poids_taxe: number
  tranche: Tranche
  /** The grid's figure: the flat price, or the price a 100 kg. */
  prix_grille: number
  /** 100 kg units billed (1,8 for 180 kg); null for a flat price. */
  unites: number | null
  /** € HT. */
  montant: number
}

export type RefusCalcul =
  | { refus: 'poids'; message: string }
  | { refus: 'departement'; message: string }
  | { refus: 'tranche'; message: string }

/** What a grid says a shipment costs, before the gasoil. Pure. */
export function calculerPrix(lignes: readonly LigneGrille[], departement: string, zone: Zone, poids: number): Calcul | RefusCalcul {
  const i = indiceTranche(poids)
  if (i === null) return { refus: 'poids', message: poids > 0 ? 'Au-delà de 1000 kg, la grille ne donne pas de prix.' : 'Poids invalide.' }
  const ligne = lignes.find((l) => l.departement === departement && l.zone === zone)
  if (!ligne) {
    const quoi = zone === 'normale' ? '' : zone === 'ile' ? ' (île)' : ' (haute montagne)'
    return { refus: 'departement', message: `La grille n’a pas de prix pour le ${departement}${quoi}.` }
  }
  const prix = ligne.prix[i]
  if (prix == null) return { refus: 'tranche', message: 'La grille n’a pas de prix pour cette tranche.' }
  const tranche = TRANCHES[i]
  const taxe = poidsTaxe(poids)
  const unites = tranche.forfait ? null : taxe / 100
  return {
    departement, zone, poids, poids_taxe: taxe, tranche, prix_grille: prix, unites,
    montant: unites === null ? prix : arrondi2(unites * prix),
  }
}

/** The département a French postal code delivers to ('20' for Corsica,
 *  '98' for Monaco), null when it is not one. */
export function departementDe(codePostal: string): string | null {
  const cp = codePostal.replace(/\s+/g, '')
  return /^\d{5}$/.test(cp) ? cp.slice(0, 2) : null
}

/** A commune's name made comparable: capitals, no accent, « SAINT » → « ST ». */
export function nomCommune(s: string): string {
  return s
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .replace(/\bSAINTE\b/g, 'STE').replace(/\bSAINT\b/g, 'ST')
    .trim()
}

export interface Localite { departement: string; code_postal: string; code_insee: string; libelle: string; zone: Exclude<Zone, 'normale'> }

/** The zone of a delivery address: its commune in the grid's list (same
 *  postal code, same name), else 'normale'. Pure. */
export function zoneDe(localites: readonly Localite[], codePostal: string, ville: string): Zone {
  const cp = codePostal.replace(/\s+/g, '')
  const nom = nomCommune(ville)
  return localites.find((l) => l.code_postal === cp && nomCommune(l.libelle) === nom)?.zone ?? 'normale'
}

/** Whether two periods share a day (null = open end). Pure. */
export function chevauche(a: { du: string; au: string | null }, b: { du: string; au: string | null }): boolean {
  return (a.au === null || b.du <= a.au) && (b.au === null || a.du <= b.au)
}

// ── Reading ─────────────────────────────────────────────

interface GrilleBrute {
  id: number
  idtransporteur: number
  valable_du: string
  valable_au: string | null
  libelle: string
  conditions: string
  modifie_le: string
  modifie_par: string | null
}

const COLONNES = (sql: Sql) => sql`
  id, idtransporteur, valable_du::text AS valable_du, valable_au::text AS valable_au, libelle, conditions,
  to_char(modifie_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI') AS modifie_le, modifie_par`

const resume = (g: GrilleBrute): ResumeGrille => ({
  id: Number(g.id), idtransporteur: Number(g.idtransporteur), valable_du: g.valable_du, valable_au: g.valable_au,
  libelle: g.libelle, conditions: g.conditions, modifie_le: g.modifie_le, modifie_par: g.modifie_par ?? '',
})

const ORDRE_ZONE: Record<Zone, number> = { normale: 0, haute_montagne: 1, ile: 2 }

/** A carrier's grids, the latest period first. */
export async function listerGrilles(idtransporteur: number, sql: Sql = mpsPg()): Promise<ResumeGrille[]> {
  const rows = await sql<GrilleBrute[]>`
    SELECT ${COLONNES(sql)} FROM transporteur_grille WHERE idtransporteur = ${idtransporteur} ORDER BY valable_du DESC, id DESC`
  return rows.map(resume)
}

export async function lireGrille(id: number, sql: Sql = mpsPg()): Promise<Grille | null> {
  const [g] = await sql<GrilleBrute[]>`SELECT ${COLONNES(sql)} FROM transporteur_grille WHERE id = ${id}`
  if (!g) return null
  const [lignes, [{ n }]] = await Promise.all([
    sql<{ departement: string; zone: Zone; libelle: string; prix: (number | null)[] }[]>`
      SELECT departement, zone, libelle, to_jsonb(prix) AS prix FROM transporteur_grille_ligne WHERE idgrille = ${id}`,
    sql<{ n: number }[]>`SELECT count(*)::int AS n FROM transporteur_localite WHERE idgrille = ${id}`,
  ])
  return {
    ...resume(g),
    lignes: lignes
      .map((l) => ({ departement: l.departement, zone: l.zone, libelle: l.libelle, prix: l.prix.map((p) => (p == null ? null : Number(p))) }))
      .sort((a, b) => a.departement.localeCompare(b.departement) || ORDRE_ZONE[a.zone] - ORDRE_ZONE[b.zone]),
    nb_localites: Number(n),
  }
}

/** The grid of a carrier valid on a day, null when none. */
export async function grilleDuJour(idtransporteur: number, jour: string, sql: Sql = mpsPg()): Promise<Grille | null> {
  const [g] = await sql<{ id: number }[]>`
    SELECT id FROM transporteur_grille
     WHERE idtransporteur = ${idtransporteur} AND valable_du <= ${jour}::date AND (valable_au IS NULL OR valable_au >= ${jour}::date)
     ORDER BY valable_du DESC LIMIT 1`
  return g ? lireGrille(Number(g.id), sql) : null
}

/** The communes of a grid's list matching a postal code or a name, 50 at most. */
export async function chercherLocalites(idgrille: number, q: string, sql: Sql = mpsPg()): Promise<Localite[]> {
  const t = q.trim()
  if (t.length < 2) return []
  const motif = `%${nomCommune(t)}%`
  const rows = await sql<Localite[]>`
    SELECT departement, code_postal, code_insee, libelle, zone FROM transporteur_localite
     WHERE idgrille = ${idgrille}
       AND (code_postal LIKE ${t.replace(/\s+/g, '') + '%'} OR upper(translate(libelle, 'éèêëàâäîïôöùûüç-''', 'EEEEAAAIIOOUUUC  ')) LIKE ${motif})
     ORDER BY code_postal, libelle LIMIT 50`
  return rows
}

// ── Writing ─────────────────────────────────────────────

export class RefusGrille extends Error {
  constructor(public code: 'introuvable' | 'chevauchement' | 'copie_introuvable', message: string) { super(message) }
}

const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)))
const prix = z.number().nonnegative().max(100_000).nullable()

const corpsCreation = z.object({
  valable_du: jour,
  valable_au: jour.nullable().default(null),
  libelle: z.string().trim().max(200).default(''),
  /** Start from this grid's rows and communes (then correct them); null:
   *  one empty row per département (DEPARTEMENTS). */
  copie_de: z.number().int().positive().nullable().default(null),
}).refine((g) => g.valable_au === null || g.valable_au >= g.valable_du)
export type CreationGrille = z.infer<typeof corpsCreation>

export function lireCreationGrille(body: unknown): CreationGrille | null {
  const p = corpsCreation.safeParse(body)
  return p.success ? p.data : null
}

const corpsModif = z.object({
  valable_du: jour.optional(),
  valable_au: jour.nullable().optional(),
  libelle: z.string().trim().max(200).optional(),
  conditions: z.string().max(4000).optional(),
  /** Only the rows changed. */
  lignes: z.array(z.object({
    departement: z.string().regex(/^\d{2}$/),
    zone: z.enum(['normale', 'haute_montagne', 'ile']),
    libelle: z.string().trim().max(100).optional(),
    prix: z.array(prix).length(19),
  })).max(500).optional(),
})
export type ModifGrille = z.infer<typeof corpsModif>

export function lireModifGrille(body: unknown): ModifGrille | null {
  const p = corpsModif.safeParse(body)
  if (!p.success || Object.values(p.data).every((v) => v === undefined)) return null
  return {
    ...p.data,
    ...(p.data.lignes && { lignes: p.data.lignes.map((l) => ({ ...l, prix: l.prix.map((x) => (x == null ? null : arrondi2(x))) })) }),
  }
}

async function periodeLibre(tx: Sql, idtransporteur: number, du: string, au: string | null, sauf: number): Promise<void> {
  const autres = await tx<{ du: string; au: string | null }[]>`
    SELECT valable_du::text AS du, valable_au::text AS au FROM transporteur_grille WHERE idtransporteur = ${idtransporteur} AND id <> ${sauf}`
  if (autres.some((o) => chevauche(o, { du, au }))) {
    throw new RefusGrille('chevauchement', 'Une autre grille de ce transporteur couvre déjà une partie de cette période.')
  }
}

/** A new grid, empty or a copy of another one of the same carrier. */
export async function creerGrille(idtransporteur: number, c: CreationGrille, par: Auteur, sql: Sql = mpsPg()): Promise<number> {
  return sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await tx`SELECT pg_advisory_xact_lock(hashtext('transporteur_grille'), ${idtransporteur}::int)`
    await periodeLibre(tx, idtransporteur, c.valable_du, c.valable_au, 0)
    let conditions = ''
    if (c.copie_de) {
      const [src] = await tx<{ conditions: string }[]>`
        SELECT conditions FROM transporteur_grille WHERE id = ${c.copie_de} AND idtransporteur = ${idtransporteur}`
      if (!src) throw new RefusGrille('copie_introuvable', 'La grille à recopier n’existe plus.')
      conditions = src.conditions
    }
    const [g] = await tx<{ id: number }[]>`
      INSERT INTO transporteur_grille (idtransporteur, valable_du, valable_au, libelle, conditions, cree_par_id, cree_par, modifie_par)
      VALUES (${idtransporteur}, ${c.valable_du}, ${c.valable_au}, ${c.libelle}, ${conditions}, ${par.id}, ${par.nom}, ${par.nom})
      RETURNING id`
    if (c.copie_de) {
      await tx`INSERT INTO transporteur_grille_ligne (idgrille, departement, zone, libelle, prix)
               SELECT ${g.id}, departement, zone, libelle, prix FROM transporteur_grille_ligne WHERE idgrille = ${c.copie_de}`
      await tx`INSERT INTO transporteur_localite (idgrille, departement, code_postal, code_insee, libelle, zone)
               SELECT ${g.id}, departement, code_postal, code_insee, libelle, zone FROM transporteur_localite WHERE idgrille = ${c.copie_de}`
    } else {
      await tx`
        INSERT INTO transporteur_grille_ligne (idgrille, departement, zone, libelle, prix)
        SELECT ${g.id}, d, 'normale', l, array_fill(NULL::numeric, ARRAY[19])
          FROM unnest(${DEPARTEMENTS.map(([d]) => d) as never}::text[], ${DEPARTEMENTS.map(([, l]) => l) as never}::text[]) AS x (d, l)`
    }
    return Number(g.id)
  }) as Promise<number>
}

export async function modifierGrille(id: number, m: ModifGrille, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const [g] = await tx<{ idtransporteur: number; du: string; au: string | null }[]>`
      SELECT idtransporteur, valable_du::text AS du, valable_au::text AS au FROM transporteur_grille WHERE id = ${id} FOR UPDATE`
    if (!g) throw new RefusGrille('introuvable', 'Cette grille n’existe plus.')
    const du = m.valable_du ?? g.du
    const au = m.valable_au !== undefined ? m.valable_au : g.au
    if (au !== null && au < du) throw new RefusGrille('chevauchement', 'La fin de validité précède son début.')
    if (m.valable_du !== undefined || m.valable_au !== undefined) {
      await tx`SELECT pg_advisory_xact_lock(hashtext('transporteur_grille'), ${Number(g.idtransporteur)}::int)`
      await periodeLibre(tx, Number(g.idtransporteur), du, au, id)
      await tx`UPDATE transporteur_grille SET valable_du = ${du}, valable_au = ${au} WHERE id = ${id}`
    }
    if (m.libelle !== undefined) await tx`UPDATE transporteur_grille SET libelle = ${m.libelle} WHERE id = ${id}`
    if (m.conditions !== undefined) await tx`UPDATE transporteur_grille SET conditions = ${m.conditions} WHERE id = ${id}`
    for (const l of m.lignes ?? []) {
      await tx`
        INSERT INTO transporteur_grille_ligne (idgrille, departement, zone, libelle, prix)
        VALUES (${id}, ${l.departement}, ${l.zone}, ${l.libelle ?? ''}, ${l.prix as never}::numeric(10,2)[])
        ON CONFLICT (idgrille, departement, zone) DO UPDATE
          SET prix = EXCLUDED.prix ${l.libelle !== undefined ? tx`, libelle = EXCLUDED.libelle` : tx``}`
    }
    await tx`UPDATE transporteur_grille SET modifie_le = now(), modifie_par = ${par.nom} WHERE id = ${id}`
  })
}

export async function supprimerGrille(id: number, sql: Sql = mpsPg()): Promise<void> {
  const fait = await sql`DELETE FROM transporteur_grille WHERE id = ${id} RETURNING id`
  if (fait.length === 0) throw new RefusGrille('introuvable', 'Cette grille n’existe plus.')
}
