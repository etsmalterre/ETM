// The lab tablet « Tirelle » (apps/tirelle, routes/tirelle.ts, 2026-11-03):
// Laetitia's controls of the tirelles, done in the lab instead of on a PC.
//
// What happens to a lot's tirelle, physically (Vincent, 2026-11-03):
//   - the dyer's carton of tirelles arrives with the lot (the dyer's own
//     controls come by mail and are typed in ETM, not here);
//   - BEFORE THE WASH: she cuts a round and a 50 × 50 cm square (lot written on
//     it) out of each tirelle, weighs the round, measures the laize (hors tout,
//     and on the few references that ask it the laize utile between the glued
//     lisières, #1448), compares
//     the round with the BIB of the ref + coloris (the client-validated square
//     of the étude coloris, lib/coloris-lot.ts), and on
//     the references that ask it stretches a 10 cm strip both ways beside a
//     ruler: the allongement H / L in % (lib/allongement.ts, 2026-11-10);
//   - the squares are washed and dried, as many at once as she likes;
//   - AFTER THE WASH: she measures stab H, stab L and vrillage on the square,
//     stores square + tirelle in a box of the shelf (A1 to F8,
//     lib/tirelle-boites.ts) and marks the lot done.
// Two statuses only (Vincent, 2026-11-03: « pas besoin d'étapes ») — the
// machine and the dryer are not tracked, a lot simply waits in « après
// lavage » until it is done. The status moves on its own once the measures
// asked before the wash are given.
// A reprise (lib/reprises.ts) opens the lot's next PASS (Vincent 2026-12-10):
// the controls start again empty, the old tirelle stays in its box, and the
// reworked lot comes back to « avant lavage » with its own tirelle, its card
// saying « Reprise N » and showing the earlier pass's measures. Before that
// date a reprise asked the lab to bin round, square and tirelle (« à jeter »).
//
// The measures live where they always did, on suivilot (*_tirelle,
// coloris_tirelle, emplacement_tirelle) — Qualité › Suivi lots reads and edits
// the same columns. `tirelle_labo` (migration 0057) only holds « done » (its
// `a_jeter_*` / `jete_le` columns are the bin runs before 2026-12-10). What
// is ASKED stays the reference's (lib/controles-lot.ts) and the coloris rule
// stays lib/coloris-lot.ts.

import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'
import {
  CONTROLES_PAR_DEFAUT,
  controlesDeRef,
  mesuresManquantes,
  type ControlesRef,
  type MesuresDemandees,
} from './controles-lot.js'
import { bibs, colorisAControler, lireVerdictColoris, type VerdictColoris } from './coloris-lot.js'
import { horsBornes, horsRetrait } from './analyse-qualite.js'
import { VRILLAGE_MAX, lireSaisieVrillage, VrillageInvalide } from './vrillage.js'
import { lireSaisieStab, StabInvalide, valeurStab } from './stabilites.js'
import { AllongementInvalide, allongementHors, lireSaisieAllongement, valeurAllongement } from './allongement.js'
import { RELANCE_J, plusJoursOuvres } from './cycle-ennoblissement.js'
import { joursOuvresEntre } from './jours-ouvres.js'
import { lireBoite } from './tirelle-boites.js'
import { mesuresDeSnapshot, passesCourantes, receptionPasse } from './reprises.js'

// ── The steps (pure) ─────────────────────────────────────

export type EtapeLabo = 'avant_lavage' | 'apres_lavage'

export const ORDRE_ETAPES: EtapeLabo[] = ['avant_lavage', 'apres_lavage']

export const LIBELLE_ETAPE: Record<EtapeLabo, string> = {
  avant_lavage: 'Contrôles avant lavage',
  apres_lavage: 'Contrôles après lavage',
}

export interface LaboRow {
  termine_le: string | null
}

export interface MesuresTirelle {
  /** The laize hors tout. */
  laize: number
  /** The laize utile (#1448), 0 = not measured. */
  laizeutile: number
  poids: number
  /** NULL = not measured, 0 is a measure (#1358). */
  stabh: number | null
  stabl: number | null
  vrillage: number | null
  /** NULL = not measured, 0 is a measure (lib/allongement.ts). */
  allongementh: number | null
  allongementl: number | null
  coloris: VerdictColoris | null
}

/** What is measured before the wash (on the round) / after it (on the square). */
export function demandesParPhase(d: MesuresDemandees, colorisDu: boolean): { rond: string[]; carre: string[] } {
  const rond: string[] = []
  if (d.laize) rond.push('laize')
  if (d.laizeUtile) rond.push('laize utile')
  if (d.poids) rond.push('poids')
  if (d.allongement) rond.push('allongement')
  if (colorisDu) rond.push('coloris')
  const carre: string[] = []
  if (d.stabilites) carre.push('stabilités')
  if (d.vrillage) carre.push('vrillage')
  return { rond, carre }
}

/** Where a lot stands in the lab, or null when the lab is done with it.
 *  `manque` = mesuresManquantes() of the Malterre side (the cycle's own list).
 *  Measures typed on a PC (Suivi lots) count: the tablet never asks twice. */
export function etapeLabo(f: {
  demandees: MesuresDemandees
  colorisDu: boolean
  manque: string[]
  labo: LaboRow | null
}): EtapeLabo | null {
  const { labo } = f
  if (labo?.termine_le) return null
  const { rond } = demandesParPhase(f.demandees, f.colorisDu)
  if (rond.some((m) => f.manque.includes(m))) return 'avant_lavage'
  // Waits here, washed or not, until she marks it done (casier).
  return 'apres_lavage'
}

// ── Tolerances (Qualité › Analyse's rules) ───────────────

export interface Tolerances {
  /** The fiche's laize hors-tout min · max. */
  laize: { min: number; max: number }
  /** The fiche's laize utile min · max (#1448). */
  laizeutile: { min: number; max: number }
  poids: { min: number; max: number }
  /** Référentiel retraits (negative = shrinkage); null = none. */
  stabh: number | null
  stabl: number | null
  vrillageMax: number
  /** The fiche's « Allongement H / L » min · max; 0 = no bound. */
  allongementh: { min: number; max: number }
  allongementl: { min: number; max: number }
}

export interface HorsTolerance {
  laize: boolean | null
  laizeutile: boolean | null
  poids: boolean | null
  stabh: boolean | null
  stabl: boolean | null
  vrillage: boolean | null
  allongementh: boolean | null
  allongementl: boolean | null
  coloris: boolean | null
}

const pos = (v: number) => (v > 0 ? v : null)

export function horsTolerance(m: MesuresTirelle, t: Tolerances): HorsTolerance {
  return {
    laize: horsBornes(pos(m.laize), t.laize.min, t.laize.max),
    laizeutile: horsBornes(pos(m.laizeutile), t.laizeutile.min, t.laizeutile.max),
    poids: horsBornes(pos(m.poids), t.poids.min, t.poids.max),
    stabh: horsRetrait(m.stabh, t.stabh),
    stabl: horsRetrait(m.stabl, t.stabl),
    vrillage: m.vrillage == null ? null : m.vrillage > t.vrillageMax,
    allongementh: allongementHors(m.allongementh, t.allongementh.min, t.allongementh.max),
    allongementl: allongementHors(m.allongementl, t.allongementl.min, t.allongementl.max),
    coloris: m.coloris == null ? null : m.coloris === 'ecart',
  }
}

// ── The lab's deadline (pure) ───────────────────────────

/** Where a lot stands against the lab's window: the tirelle reaches us ~3 days
 *  after the BL, +2 to wash and dry it — RELANCE_J.controle (5 working days,
 *  public holidays excluded) from the reception, the very échéance Qualité ›
 *  Suivi lots turns red on. Red from that day on (to do now), blue before.
 *  The dyer chased for a tirelle it did not send (« Relancer l'ennoblisseur pour
 *  la tirelle », 2026-12-11) gets RELANCE_J.relance_tirelle days from that
 *  relance, as on Suivi lots (`relanceControleDue`). */
export interface DelaiControle {
  /** ISO date the controls are due. */
  echeance: string
  /** Calendar days since the reception (« reçu il y a N j »). */
  joursDepuis: number
  /** Working days left before the échéance; 0 = today, negative = late. */
  restants: number
  rouge: boolean
}

export function delaiControle(reception: string | null, today: string, relanceTirelle?: string | null): DelaiControle | null {
  if (!reception) return null
  const r = reception.slice(0, 10)
  const fin = plusJoursOuvres(r, RELANCE_J.controle)
  const apres = relanceTirelle && relanceTirelle >= r ? plusJoursOuvres(relanceTirelle, RELANCE_J.relance_tirelle) : null
  const echeance = apres && apres > fin ? apres : fin
  const joursDepuis = Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${r}T00:00:00Z`)) / 86_400_000))
  const restants = joursOuvresEntre(today.replace(/-/g, ''), echeance.replace(/-/g, ''))
  return { echeance, joursDepuis, restants, rouge: echeance <= today }
}

/** Today in Europe/Paris, ISO. */
function aujourdhui(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(new Date())
}

// ── Reads ────────────────────────────────────────────────

export interface LotLabo {
  idsuivilot: number
  lot: string
  reception: string | null
  sous_traitant: string
  reference: string
  coloris: string
  etape: EtapeLabo
  /** The measures the reference asks of us, by phase. */
  demandes: { rond: string[]; carre: string[] }
  /** Still missing among them (mesuresManquantes). */
  manque: string[]
  mesures: MesuresTirelle
  tolerances: Tolerances
  hors: HorsTolerance
  /** The coloris's client-validated bib (its étude coloris): null when the lot
   *  is not a dyed fini or ETM knows no bib for it (then: the binder's). */
  bib: { etude: number; date: string | null } | null
  emplacement: string
  /** The lot's free observations — the very field of Qualité › Suivi lots. */
  observations: string
  /** Who the lot is for, by name (sorted; empty = stock). */
  clients: string[]
  /** The lab's window from the reception of the current pass (null before it). */
  delai: DelaiControle | null
  /** The lot's pass (lib/reprises.ts): 0 = « 1re passe », n = « Reprise n ». */
  passe: number
  /** Our measures of the pass before (null: first pass, or not kept): to compare, never to copy. */
  passePrecedente: MesuresTirelle | null
}

interface LotBrut {
  idsuivilot: string
  lot: string | null
  etat: string
  reception: string | null
  ref: string
  coloris_id: string
  idcoloris: string
  laize_tirelle: string | null
  laizeutile_tirelle: string | null
  poids_tirelle: string | null
  stabh_tirelle: string | null
  stabl_tirelle: string | null
  vrillage_tirelle: string | null
  allongementh_tirelle: string | null
  allongementl_tirelle: string | null
  coloris_tirelle: string | null
  emplacement: string | null
  observations: string | null
  ligne_sst: string | null
  cmd_sst: string | null
  stabh_demandee: string | null
  stabl_demandee: string | null
  sst: string | null
  labo_id: string | null
  termine_le: string | null
}

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0)
const ts = (v: unknown) => (v == null ? null : new Date(v as string).toISOString())

/** The lots that have something to do in the lab, or the given ones (any state,
 *  for the writes: `ids`). Ordered by reception, oldest first. */
export async function lireLotsLabo(opts: { ids?: number[] } = {}, sql: Sql = mpsPg()): Promise<LotLabo[]> {
  const ids = opts.ids?.filter((x) => x > 0)
  // In the queue: a lot received and still open (not in reprise, not validated),
  // or one the lab already holds and has not finished.
  const filtre = ids
    ? sql`s.idsuivilot = ANY(${ids})`
    : sql`((s.date IS NOT NULL AND COALESCE(s.idetatlot, 0) NOT IN (2, 3, 4))
           OR (t.idsuivilot IS NOT NULL AND t.termine_le IS NULL AND COALESCE(s.idetatlot, 0) <> 2))`
  const rows = await sql<LotBrut[]>`
    SELECT s.idsuivilot, trim(s.lot::text) AS lot, COALESCE(s.idetatlot, 0) AS etat,
           to_char(s.date, 'YYYY-MM-DD') AS reception,
           COALESCE(NULLIF(s.idref_fini, 0), l.idreference, 0) AS ref,
           COALESCE(s.idref_fini_colori, 0) AS coloris_id, COALESCE(s.idcoloris, 0) AS idcoloris,
           s.laize_tirelle, s.poids_tirelle, s.stabh_tirelle, s.stabl_tirelle, s.vrillage_tirelle, s.coloris_tirelle,
           s.allongementh_tirelle, s.allongementl_tirelle, s.laizeutile_tirelle,
           trim(s.emplacement_tirelle::text) AS emplacement, s.observations::text AS observations,
           COALESCE(s.idligne_commande_sous_traitant, 0) AS ligne_sst, COALESCE(l.idcommande_sous_traitant, 0) AS cmd_sst,
           s.stabh_demandee, s.stabl_demandee, st.nom::text AS sst,
           t.idsuivilot AS labo_id, t.termine_le
    FROM suivilot s
    LEFT JOIN ligne_commande_sous_traitant l ON l.idligne_commande_sous_traitant = s.idligne_commande_sous_traitant
    LEFT JOIN sous_traitant st ON st.idsous_traitant = s.idsous_traitant
    LEFT JOIN tirelle_labo t ON t.idsuivilot = s.idsuivilot
    WHERE ${filtre}
    ORDER BY s.date NULLS LAST, s.idsuivilot`
  if (rows.length === 0) return []

  const refIds = [...new Set(rows.map((r) => num(r.ref)).filter((x) => x > 0))]
  const refs = new Map<number, Record<string, unknown>>()
  if (refIds.length) {
    const rr = await sql<Record<string, unknown>[]>`
      SELECT idref_fini AS id, trim(reference::text) AS reference, COALESCE(avec_teinture, 0)::int AS avec_teinture,
        COALESCE(laizeht_min, 0)::float8 AS laize_min, COALESCE(laizeht_max, 0)::float8 AS laize_max,
        COALESCE(laizeutile_min, 0)::float8 AS laizeutile_min, COALESCE(laizeutile_max, 0)::float8 AS laizeutile_max,
        COALESCE(poids_min, 0)::float8 AS poids_min, COALESCE(poids_max, 0)::float8 AS poids_max,
        COALESCE(stab_hauteur, 0)::float8 AS stab_hauteur, COALESCE(stab_largeur, 0)::float8 AS stab_largeur,
        COALESCE(allongementh_min, 0)::float8 AS allongementh_min, COALESCE(allongementh_max, 0)::float8 AS allongementh_max,
        COALESCE(allongementl_min, 0)::float8 AS allongementl_min, COALESCE(allongementl_max, 0)::float8 AS allongementl_max,
        controle_ennoblisseur, controle_malterre,
        controle_ennoblisseur_laize, controle_ennoblisseur_poids, controle_ennoblisseur_stab, controle_ennoblisseur_vrillage,
        controle_malterre_laize, controle_malterre_poids, controle_malterre_stab, controle_malterre_vrillage,
        controle_malterre_allongement, controle_ennoblisseur_laize_utile, controle_malterre_laize_utile
      FROM ref_fini WHERE idref_fini = ANY(${refIds})`
    for (const r of rr) refs.set(Number(r.id), r)
  }
  const teinte = (ref: number) => num(refs.get(ref)?.avec_teinture)

  // Coloris names: a dyed fini's in ref_fini_colori, a wash-only fini's in colori_ecru (#1158).
  const finiCol = [...new Set(rows.filter((r) => teinte(num(r.ref)) > 0).map((r) => num(r.coloris_id)).filter((x) => x > 0))]
  const ecruCol = [...new Set(rows.filter((r) => teinte(num(r.ref)) === 0).map((r) => num(r.idcoloris)).filter((x) => x > 0))]
  const [nomsFini, nomsEcru] = await Promise.all([
    finiCol.length ? sql<{ id: number; nom: string | null }[]>`SELECT idref_fini_colori AS id, trim(reference::text) AS nom FROM ref_fini_colori WHERE idref_fini_colori = ANY(${finiCol})` : [],
    ecruCol.length ? sql<{ id: number; nom: string | null }[]>`SELECT idcolori_ecru AS id, trim(reference::text) AS nom FROM colori_ecru WHERE idcolori_ecru = ANY(${ecruCol})` : [],
  ])
  const nomFini = new Map(nomsFini.map((r) => [Number(r.id), r.nom ?? '']))
  const nomEcru = new Map(nomsEcru.map((r) => [Number(r.id), r.nom ?? '']))

  const clients = await clientsDesLotsLabo(rows.map((r) => ({
    id: Number(r.idsuivilot), ligne: num(r.ligne_sst), lot: r.lot ?? '', commande: num(r.cmd_sst),
  })), sql)

  const today = aujourdhui()
  const bibParColoris = await bibs(rows.map((r) => num(r.coloris_id)))
  const passes = await passesCourantes(rows.map((r) => Number(r.idsuivilot)), sql)
  // The latest « Relancer l'ennoblisseur pour la tirelle » of each lot (0125).
  const relancesTirelle = new Map<number, string>()
  const idsLots = rows.map((r) => Number(r.idsuivilot))
  if (idsLots.length > 0) {
    const rel = await sql<{ id: number; jour: string }[]>`
      SELECT idsuivilot AS id, to_char(max(relance_le) AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS jour
        FROM relance_controle WHERE motif = 'tirelle' AND idsuivilot = ANY(${idsLots}) GROUP BY idsuivilot`
    for (const x of rel) relancesTirelle.set(Number(x.id), x.jour)
  }
  const precedentes = await mesuresPassesPrecedentes(rows.filter((r) => passes.has(Number(r.idsuivilot))).map((r) => Number(r.idsuivilot)), sql)

  const out: LotLabo[] = []
  for (const r of rows) {
    const id = Number(r.idsuivilot)
    const ref = num(r.ref)
    const fiche = refs.get(ref)
    const controles: ControlesRef = fiche ? controlesDeRef(fiche) : CONTROLES_PAR_DEFAUT
    const labo: LaboRow | null = r.labo_id != null ? { termine_le: ts(r.termine_le) } : null
    // A reference « sans contrôle Malterre » asks nothing of the lab.
    if (!controles.malterre) continue
    const colorisId = num(r.coloris_id)
    const bib = bibParColoris.get(colorisId) ?? null
    const avecTeinture = teinte(ref)
    const mesures: MesuresTirelle = {
      laize: num(r.laize_tirelle),
      laizeutile: num(r.laizeutile_tirelle),
      poids: num(r.poids_tirelle),
      stabh: valeurStab(r.stabh_tirelle),
      stabl: valeurStab(r.stabl_tirelle),
      vrillage: r.vrillage_tirelle == null ? null : num(r.vrillage_tirelle),
      allongementh: valeurAllongement(r.allongementh_tirelle),
      allongementl: valeurAllongement(r.allongementl_tirelle),
      coloris: lireVerdictColoris(r.coloris_tirelle),
    }
    const colorisDu = controles.malterre && colorisAControler(avecTeinture)
    const demandees = controles.mesures.malterre
    const manque = mesuresManquantes(
      { laize: mesures.laize, laizeUtile: mesures.laizeutile, poids: mesures.poids, stabH: mesures.stabh, stabL: mesures.stabl, vrillage: mesures.vrillage,
        allongementH: mesures.allongementh, allongementL: mesures.allongementl, colorisManquant: colorisDu && !mesures.coloris },
      demandees,
    )
    const etape = etapeLabo({ demandees, colorisDu, manque, labo })
    if (!etape) continue
    // Nothing asked missing and the lab never touched it: done on a PC, not ours.
    if (manque.length === 0 && !labo) continue
    const stabRef = (lotV: unknown, ficheV: unknown) => {
      const v = num(lotV) !== 0 ? num(lotV) : num(ficheV)
      return v !== 0 ? v : null
    }
    const tolerances: Tolerances = {
      laize: { min: num(fiche?.laize_min), max: num(fiche?.laize_max) },
      laizeutile: { min: num(fiche?.laizeutile_min), max: num(fiche?.laizeutile_max) },
      poids: { min: num(fiche?.poids_min), max: num(fiche?.poids_max) },
      stabh: stabRef(r.stabh_demandee, fiche?.stab_hauteur),
      stabl: stabRef(r.stabl_demandee, fiche?.stab_largeur),
      vrillageMax: VRILLAGE_MAX,
      allongementh: { min: num(fiche?.allongementh_min), max: num(fiche?.allongementh_max) },
      allongementl: { min: num(fiche?.allongementl_min), max: num(fiche?.allongementl_max) },
    }
    out.push({
      idsuivilot: id,
      lot: r.lot ?? '',
      reception: r.reception,
      sous_traitant: (r.sst ?? '').trim(),
      reference: String(fiche?.reference ?? ''),
      coloris: avecTeinture > 0 ? nomFini.get(colorisId) ?? '' : nomEcru.get(num(r.idcoloris)) ?? '',
      etape,
      demandes: demandesParPhase(demandees, colorisDu),
      manque,
      mesures,
      tolerances,
      hors: horsTolerance(mesures, tolerances),
      bib: avecTeinture > 0 && bib ? { etude: bib.idetude_col, date: bib.acceptee_le } : null,
      emplacement: (r.emplacement ?? '').trim(),
      observations: (r.observations ?? '').trim(),
      clients: clients.get(id) ?? [],
      delai: delaiControle(receptionPasse(r.reception, passes.get(id)?.recueLe), today, relancesTirelle.get(id)),
      passe: passes.get(id)?.passe ?? 0,
      passePrecedente: precedentes.get(id) ?? null,
    })
  }
  return out
}

/** Per suivilot id: our measures of the pass before the current one (the
 *  latest reprise's snapshot, lib/reprises.ts). Absent when not kept. */
async function mesuresPassesPrecedentes(ids: number[], sql: Sql): Promise<Map<number, MesuresTirelle>> {
  const out = new Map<number, MesuresTirelle>()
  if (ids.length === 0) return out
  const rows = await sql<{ id: number; avant: unknown }[]>`
    SELECT DISTINCT ON (s.idsuivilot) s.idsuivilot AS id, r.lot_avant AS avant
    FROM suivilot s
    JOIN reprise r ON r.idligne_commande_sous_traitant = s.idligne_commande_sous_traitant AND r.lot = trim(s.lot::text)
    WHERE s.idsuivilot = ANY(${ids}) AND r.lot_avant IS NOT NULL
    ORDER BY s.idsuivilot, r.rang DESC`
  for (const r of rows) {
    const m = mesuresDeSnapshot(r.avant)
    if (!m) continue
    out.set(Number(r.id), {
      laize: m.laize_tirelle, laizeutile: m.laizeutile_tirelle, poids: m.poids_tirelle,
      stabh: m.stabh_tirelle, stabl: m.stabl_tirelle, vrillage: m.vrillage_tirelle,
      allongementh: m.allongementh_tirelle, allongementl: m.allongementl_tirelle, coloris: m.coloris_tirelle,
    })
  }
  return out
}

/** The clients each lot is for — Qualité › Suivi lots' rule (#1249), batched:
 *  the lot's fini rolls reserved to client lines; before any reception, the
 *  écru on the dyer line reserved to client lines; the sst order's header
 *  (`commande_sous_traitant.idcommande_client`, set only when the order was
 *  launched from a client line) as the last resort. */
export async function clientsDesLotsLabo(
  lots: Array<{ id: number; ligne: number; lot: string; commande: number }>,
  sql: Sql = mpsPg(),
): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>()
  const lignes = [...new Set(lots.map((l) => l.ligne).filter((x) => x > 0))]
  const commandes = [...new Set(lots.map((l) => l.commande).filter((x) => x > 0))]
  if (lignes.length === 0 && commandes.length === 0) return out
  const [finis, ecrus, entetes] = await Promise.all([
    lignes.length ? sql<{ ligne: number; lot: string; nom: string | null }[]>`
      SELECT DISTINCT sf.idref_commande_source AS ligne, trim(sf.lot::text) AS lot, trim(c.nom::text) AS nom
      FROM stock_fini sf
      JOIN ligne_commande_client lcc ON lcc.idligne_commande_client = sf.idligne_commande_client
      JOIN commande_client cc ON cc.idcommande_client = lcc.idcommande_client
      JOIN client c ON c.idclient = cc.idclient
      WHERE sf.idref_commande_source = ANY(${lignes}) AND sf.idligne_commande_client > 0` : [],
    lignes.length ? sql<{ ligne: number; nom: string | null }[]>`
      SELECT DISTINCT se.idref_commande_affectation AS ligne, trim(c.nom::text) AS nom
      FROM stock_ecru se
      JOIN ligne_commande_client lcc ON lcc.idligne_commande_client = se.idligne_commande_client
      JOIN commande_client cc ON cc.idcommande_client = lcc.idcommande_client
      JOIN client c ON c.idclient = cc.idclient
      WHERE se.idref_commande_affectation = ANY(${lignes}) AND se.idligne_commande_client > 0` : [],
    commandes.length ? sql<{ commande: number; nom: string | null }[]>`
      SELECT cst.idcommande_sous_traitant AS commande, trim(c.nom::text) AS nom
      FROM commande_sous_traitant cst
      JOIN commande_client cc ON cc.idcommande_client = cst.idcommande_client
      JOIN client c ON c.idclient = cc.idclient
      WHERE cst.idcommande_sous_traitant = ANY(${commandes}) AND COALESCE(cst.idcommande_client, 0) > 0` : [],
  ])
  const ajouter = (m: Map<string, Set<string>>, cle: string, nom: string | null) => {
    if (!nom) return
    const s = m.get(cle) ?? new Set<string>()
    s.add(nom)
    m.set(cle, s)
  }
  const parLot = new Map<string, Set<string>>()
  for (const f of finis) ajouter(parLot, `${Number(f.ligne)}|${f.lot}`, f.nom)
  const parLigne = new Map<string, Set<string>>()
  for (const e of ecrus) ajouter(parLigne, String(Number(e.ligne)), e.nom)
  const parCommande = new Map<string, Set<string>>()
  for (const e of entetes) ajouter(parCommande, String(Number(e.commande)), e.nom)
  for (const l of lots) {
    const noms = parLot.get(`${l.ligne}|${l.lot.trim()}`) ?? parLigne.get(String(l.ligne)) ?? parCommande.get(String(l.commande))
    if (noms?.size) out.set(l.id, [...noms].sort((a, b) => a.localeCompare(b, 'fr')))
  }
  return out
}

// ── Writes ───────────────────────────────────────────────

export class RefusLabo extends Error {
  constructor(public code: string, message: string, public status = 409) { super(message) }
}

async function lotOuRefus(id: number, sql: Sql = mpsPg()): Promise<LotLabo> {
  const [l] = await lireLotsLabo({ ids: [id] }, sql)
  if (!l) throw new RefusLabo('lot_inconnu', 'Ce lot n’est plus dans le labo.', 404)
  return l
}

/** A typed decimal (« 155 », « 155,5 »), null when empty. */
function lireNombre(v: unknown): number | null {
  if (v === null || v === undefined) return null
  const s = String(v).trim().replace(',', '.')
  if (s === '') return null
  const x = Number(s)
  if (!Number.isFinite(x)) throw new RefusLabo('nombre_invalide', `« ${String(v)} » n’est pas un nombre.`, 400)
  return x
}

export const OBSERVATIONS_MAX = 2000

/** The lot's observations as typed on the tablet: a string replaces the field
 *  (same field and same gesture as Qualité › Suivi lots), absent leaves it. */
function lireObservations(v: unknown): string | undefined {
  return typeof v === 'string' ? v.trim().slice(0, OBSERVATIONS_MAX) : undefined
}

function borner(x: number | null, min: number, max: number, libelle: string): number | null {
  if (x === null) return null
  if (x < min || x > max) throw new RefusLabo('valeur_hors_limites', `${libelle} : ${x} est hors des limites (${min} à ${max}).`, 400)
  return Math.round(x * 10) / 10
}

async function toucherLabo(sql: Sql, id: number): Promise<void> {
  await sql`INSERT INTO tirelle_labo (idsuivilot) VALUES (${id}) ON CONFLICT (idsuivilot) DO NOTHING`
}

/** Before the wash (on the round): laize hors tout, laize utile (when the
 *  reference asks it, #1448), poids, allongement H / L (a 10 cm
 *  strip, when the reference asks it), coloris vs the bib. Every
 *  measure the reference asks here is required; a later call corrects them.
 *  Once given, the lot moves to « après lavage » on its own. An écart of
 *  coloris carries its why into the lot's observations, like on Suivi lots
 *  (`note`, sent by builds older than the observations field). */
export async function enregistrerAvantLavage(id: number, b: { laize?: unknown; laizeutile?: unknown; poids?: unknown; allongementh?: unknown; allongementl?: unknown; coloris?: unknown; note?: unknown; observations?: unknown }): Promise<LotLabo | null> {
  const l = await lotOuRefus(id)
  const laize = borner(lireNombre(b.laize), 10, 400, l.demandes.rond.includes('laize utile') ? 'Laize hors tout' : 'Laize')
  const laizeutile = borner(lireNombre(b.laizeutile), 10, 400, 'Laize utile')
  const poids = borner(lireNombre(b.poids), 10, 2000, 'Poids')
  const coloris = b.coloris === undefined || b.coloris === null || b.coloris === '' ? null : lireVerdictColoris(b.coloris)
  if (b.coloris && !coloris) throw new RefusLabo('coloris_invalide', 'Coloris : conforme ou écart.', 400)
  let allongementh: number | null
  let allongementl: number | null
  try {
    allongementh = lireSaisieAllongement('allongementh_tirelle', b.allongementh, 'L’allongement H')
    allongementl = lireSaisieAllongement('allongementl_tirelle', b.allongementl, 'L’allongement L')
  } catch (e) {
    if (e instanceof AllongementInvalide) throw new RefusLabo('valeur_hors_limites', e.message, 400)
    throw e
  }
  const manque: string[] = []
  if (l.demandes.rond.includes('laize') && !laize) manque.push(l.demandes.rond.includes('laize utile') ? 'la laize hors tout' : 'la laize')
  if (l.demandes.rond.includes('laize utile') && !laizeutile) manque.push('la laize utile')
  if (l.demandes.rond.includes('poids') && !poids) manque.push('le poids')
  // 0 is a measure; a value already on the lot (typed on a PC) stands for the one left empty.
  if (l.demandes.rond.includes('allongement') && ((allongementh ?? l.mesures.allongementh) === null || (allongementl ?? l.mesures.allongementl) === null)) {
    manque.push('les deux allongements')
  }
  if (l.demandes.rond.includes('coloris') && !coloris) manque.push('le coloris')
  if (manque.length) throw new RefusLabo('mesure_manquante', `Il manque ${manque.join(', ')}.`, 400)
  const note = typeof b.note === 'string' ? b.note.trim().slice(0, 500) : ''
  const observations = lireObservations(b.observations)

  await mpsPg().begin(async (t) => {
    const tx = t as unknown as Sql
    await tx`UPDATE suivilot SET
        laize_tirelle = ${laize ?? l.mesures.laize}, laizeutile_tirelle = ${laizeutile ?? l.mesures.laizeutile},
        poids_tirelle = ${poids ?? l.mesures.poids},
        coloris_tirelle = ${coloris ?? l.mesures.coloris},
        allongementh_tirelle = ${allongementh ?? l.mesures.allongementh},
        allongementl_tirelle = ${allongementl ?? l.mesures.allongementl}
      WHERE idsuivilot = ${id}`
    if (observations !== undefined) await tx`UPDATE suivilot SET observations = ${observations} WHERE idsuivilot = ${id}`
    if (coloris === 'ecart' && note) {
      await tx`UPDATE suivilot SET observations = trim(both E'\n' from COALESCE(observations::text, '') || E'\n' || ${`Écart coloris (tirelle) : ${note}`})
        WHERE idsuivilot = ${id}`
    }
    await toucherLabo(tx, id)
  })
  return (await lireLotsLabo({ ids: [id] }))[0] ?? null
}

/** After the wash (on the square): stab H, stab L, vrillage, and the box
 *  (A1 to F8, `casier` on the wire) where square and tirelle are stored. One
 *  gesture: the lab is done with the lot. Values already on the lot (typed on
 *  a PC) may be left as they are. */
export async function terminerApresLavage(id: number, b: { stabh?: unknown; stabl?: unknown; vrillage?: unknown; casier?: unknown; observations?: unknown }): Promise<void> {
  const l = await lotOuRefus(id)
  if (l.etape !== 'apres_lavage') {
    throw new RefusLabo('avant_lavage_incomplet', 'Finissez d’abord les contrôles avant lavage (laize, poids, coloris).')
  }
  let stabh: number | null
  let stabl: number | null
  try {
    stabh = lireSaisieStab('stabh_tirelle', b.stabh, 'Stab H')
    stabl = lireSaisieStab('stabl_tirelle', b.stabl, 'Stab L')
  } catch (e) {
    if (e instanceof StabInvalide) throw new RefusLabo('valeur_hors_limites', e.message, 400)
    throw e
  }
  let vrillage: number | null
  try {
    vrillage = lireSaisieVrillage('vrillage_tirelle', b.vrillage)
  } catch (e) {
    if (e instanceof VrillageInvalide) throw new RefusLabo('vrillage_invalide', e.message, 400)
    throw e
  }
  // A box of the shelf, never free text: « vider la boîte » finds its lots by it (#1380).
  const saisi = typeof b.casier === 'string' ? b.casier.trim() : ''
  const casier = lireBoite(saisi)
  if (saisi && !casier) throw new RefusLabo('boite_inconnue', 'Choisissez la boîte de rangement, de A1 à F8.', 400)
  const observations = lireObservations(b.observations)
  const manque: string[] = []
  // 0 / 0 is an ultra-stable matter, a real measure (#1358). A value already on
  // the lot (typed on a PC) stands for the one left empty.
  if (l.demandes.carre.includes('stabilités') && ((stabh ?? l.mesures.stabh) === null || (stabl ?? l.mesures.stabl) === null)) {
    manque.push('les deux stabilités')
  }
  if (l.demandes.carre.includes('vrillage') && vrillage === null) manque.push('le vrillage')
  if (!casier) manque.push('la boîte')
  if (manque.length) throw new RefusLabo('mesure_manquante', `Il manque ${manque.join(', ')}.`, 400)

  await mpsPg().begin(async (t) => {
    const tx = t as unknown as Sql
    await tx`UPDATE suivilot SET
        stabh_tirelle = ${stabh ?? l.mesures.stabh}, stabl_tirelle = ${stabl ?? l.mesures.stabl},
        vrillage_tirelle = ${vrillage ?? l.mesures.vrillage}, emplacement_tirelle = ${casier}
      WHERE idsuivilot = ${id}`
    if (observations !== undefined) await tx`UPDATE suivilot SET observations = ${observations} WHERE idsuivilot = ${id}`
    await toucherLabo(tx, id)
    await tx`UPDATE tirelle_labo SET termine_le = now(), maj_le = now() WHERE idsuivilot = ${id}`
  })
}

// ── Reprise (called by lib/reprises.ts, inside its transaction) ───

/** A reprise opens the lot's next PASS (Vincent 2026-12-10, lib/reprises.ts):
 *  suivilot starts it with both controls empty, the dyer's and ours — the
 *  pass that ends was copied into `reprise.lot_avant` just before. Nothing is
 *  thrown away: the old tirelle stays in its box (the lot keeps its
 *  `emplacement_tirelle`), and the lab's « done » is lifted, so the reworked
 *  lot comes back on the tablet at « avant lavage » once it is received. */
export async function ouvrirPasseReprise(tx: Sql, ligneId: number, lot: string): Promise<void> {
  const lots = await tx<{ idsuivilot: number; recu: boolean }[]>`
    SELECT idsuivilot, date IS NOT NULL AS recu
    FROM suivilot WHERE idligne_commande_sous_traitant = ${ligneId} AND trim(lot::text) = ${lot}`
  if (lots.length === 0) return
  const ids = lots.map((l) => Number(l.idsuivilot))
  await tx`UPDATE suivilot SET
      laize_sst = 0, poids_sst = 0, rendement_sst = 0, stabh_sst = NULL, stabl_sst = NULL, vrillage_sst = NULL,
      laize_tirelle = 0, poids_tirelle = 0, rendement_tirelle = 0, stabh_tirelle = NULL, stabl_tirelle = NULL,
      vrillage_tirelle = NULL, coloris_tirelle = NULL, allongementh_tirelle = NULL, allongementl_tirelle = NULL,
      laizeutile_sst = 0, laizeutile_tirelle = 0
    WHERE idsuivilot = ANY(${ids})`
  for (const l of lots) {
    if (!l.recu) continue
    await tx`
      INSERT INTO tirelle_labo (idsuivilot) VALUES (${l.idsuivilot})
      ON CONFLICT (idsuivilot) DO UPDATE SET termine_le = NULL, maj_le = now()`
  }
}

/** Where the lab stands on one lot, for Qualité › Suivi lots. null = nothing in the lab. */
export async function etatLaboDuLot(id: number): Promise<{ etape: EtapeLabo | null; libelle: string; termine_le: string | null } | null> {
  const [row] = await mpsPg()<{ termine_le: string | null }[]>`SELECT termine_le FROM tirelle_labo WHERE idsuivilot = ${id}`
  const [l] = await lireLotsLabo({ ids: [id] })
  if (!row && !l) return null
  if (l) return { etape: l.etape, libelle: LIBELLE_ETAPE[l.etape], termine_le: null }
  return row?.termine_le ? { etape: null, libelle: 'Terminé au labo', termine_le: ts(row.termine_le) } : null
}
