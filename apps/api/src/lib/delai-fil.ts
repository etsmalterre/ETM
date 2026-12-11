// Where a yarn order stands while its yarn is awaited, and when it is ours to chase the
// supplier (Vincent 2026-12-01: « un système similaire à Sous-traitants › Commandes, une
// section qui montre l'étape en cours avec des segments, et la possibilité de relancer le
// fournisseur pour avoir un délai ou lorsque le délai est échu »).
//
// Two steps, each on its own clock, both possibly at once on an order with several lines:
//   - ATTENTE DÉLAI: a line still to receive has no delivery date. The supplier gets
//     DELAI_FOURNISSEUR_J working days from the bon de commande (its first send, else the
//     order date for a bon sent before 2026-12-01, when nothing noted it) — the dyers' rule
//     (lib/delai-sst.ts relanceDue): ours to chase from the working day after, then again
//     RELANCE_SUIVANTE_J working days after each « Relancer la demande de délai ». A line
//     whose date is asked through an urgency awaiting its answer (lib/urgence-fil.ts) is not
//     asked twice: the urgency's clock speaks for it.
//   - LIVRAISON: the earliest delivery date of the lines still to receive, the supplier's
//     days from the demand to that date drawn one segment per working day. Once the date has
//     come with the yarn not in, a NEW date is wanted: « Relancer le délai dépassé » may leave
//     every working day until it comes (lib/relance-retard-sst.ts retardCalme, Vincent's
//     choice the same day); the order is calm the day the mail left.
//
// Sending the mail IS the relance (as on Sous-traitants and Suivi lots): `mail_commande_fil`
// (migration 0097, append-only) keeps the bon and every relance.

import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'
import { ouvresEntre, relanceDue, RELANCE_SUIVANTE_J } from './delai-sst.js'
import { delaiEchu, retardCalme } from './relance-retard-sst.js'

/** Working days a yarn supplier gets after the bon de commande to give its delivery date. */
export const DELAI_FOURNISSEUR_J = 3
export { RELANCE_SUIVANTE_J }

export type TypeMailFil = 'bon' | 'relance_delai' | 'relance_retard' | 'demande_docs'

export interface FaitsMailFil {
  /** First bon de commande sent, 'YYYY-MM-DD' (Paris); null = none noted. */
  bonLe: string | null
  /** Our relances of the délai, sorted 'YYYY-MM-DD'. */
  relancesDelai: string[]
  /** Our relances of a passed date, sorted 'YYYY-MM-DD'. */
  relancesRetard: string[]
  /** Our requests of the missing documents (lib/documents-fil.ts), sorted 'YYYY-MM-DD'. */
  demandesDocs?: string[]
}

export interface LigneOuverteFil {
  /** The line's delivery date, 'YYYY-MM-DD', null = none given. */
  delai: string | null
  /** An urgency asked of the supplier on the line awaits its answer. */
  urgenceEnAttente: boolean
}

export interface QuestionDelaiFil {
  /** The day the délai was asked (bon, else order date), 'YYYY-MM-DD'. */
  demandeLe: string
  /** Working days since. */
  joursDepuis: number
  /** Working days the supplier gets. */
  joursAccordes: number
  /** The day it is ours to chase, 'YYYY-MM-DD'. */
  relance: string
  /** That day has come: red. */
  aRelancer: boolean
  derniereRelance: string | null
  /** Lines still without a date (not counting those asked through an urgency). */
  lignes: number
}

export interface LivraisonFil {
  /** The earliest delivery date of the lines still to receive, 'YYYY-MM-DD'. */
  date: string
  /** Working days from the demand to that date (one segment each, at least 1). */
  joursTotal: number
  /** …of which behind us (capped at joursTotal). */
  joursEcoules: number
  /** Working days left to that date; negative = late by that many. */
  joursRestants: number
  /** The date has come with the yarn not in: a new date is wanted. */
  depassee: boolean
  /** …and we chased it today: calm until the next working day. */
  relanceeAujourdhui: boolean
  derniereRelance: string | null
  /** Lines still to receive on a date. */
  lignes: number
}

export interface EtapeCommandeFil {
  delai: QuestionDelaiFil | null
  livraison: LivraisonFil | null
  /** Lines without a date whose date is asked through an urgency awaiting its answer. */
  lignesPressees: number
}

const derniere = (jours: readonly string[], depuis: string): string | null => jours.filter((j) => j >= depuis).at(-1) ?? null

/** Pure. `dateCommande` 'YYYY-MM-DD'; `lignes` = the lines still to receive (none: null). */
export function etapeCommandeFil(p: {
  dateCommande: string | null
  faits: FaitsMailFil
  lignes: readonly LigneOuverteFil[]
}, aujourdhui: string): EtapeCommandeFil | null {
  if (p.lignes.length === 0) return null
  const demandeLe = p.faits.bonLe ?? p.dateCommande ?? aujourdhui
  const sansDate = p.lignes.filter((l) => !l.delai)
  const pressees = sansDate.filter((l) => l.urgenceEnAttente).length
  const aDemander = sansDate.length - pressees

  let delai: QuestionDelaiFil | null = null
  if (aDemander > 0) {
    const relances = p.faits.relancesDelai.filter((j) => j >= demandeLe)
    const relance = relanceDue({
      demandeLe, premiereDemandeJ: DELAI_FOURNISSEUR_J, dateNotif: null, reports: [], reponduLe: null,
      relances: relances.map((jour) => ({ jour, canal: 'email' as const, par: null, note: null })),
    })!
    delai = {
      demandeLe, joursDepuis: Math.max(0, ouvresEntre(demandeLe, aujourdhui)), joursAccordes: DELAI_FOURNISSEUR_J,
      relance, aRelancer: relance <= aujourdhui, derniereRelance: relances.at(-1) ?? null, lignes: aDemander,
    }
  }

  let livraison: LivraisonFil | null = null
  const datees = p.lignes.map((l) => l.delai).filter((d): d is string => !!d).sort()
  if (datees.length > 0) {
    const date = datees[0]
    const total = Math.max(1, ouvresEntre(demandeLe, date))
    // The supplier's whole day: passed from the working day after it (lib/relance-retard-sst.ts).
    const depassee = delaiEchu(date, aujourdhui)
    livraison = {
      date, joursTotal: total,
      joursEcoules: Math.min(total, Math.max(0, ouvresEntre(demandeLe, aujourdhui))),
      joursRestants: ouvresEntre(aujourdhui, date),
      depassee,
      relanceeAujourdhui: depassee && retardCalme(p.faits.relancesRetard, date, aujourdhui),
      derniereRelance: derniere(p.faits.relancesRetard, date),
      lignes: datees.length,
    }
  }
  return { delai, livraison, lignesPressees: pressees }
}

/** The order's red, if any, from its step (lib/cycle-commande-fil.ts urgenceCommandeFil reads it). */
export function rougeEtapeFil(e: EtapeCommandeFil | null): string | null {
  if (!e) return null
  if (e.livraison?.depassee && !e.livraison.relanceeAujourdhui) {
    return `Livraison du ${e.livraison.date.slice(8, 10)}/${e.livraison.date.slice(5, 7)} dépassée : relancer le fournisseur`
  }
  if (e.delai?.aRelancer) return 'Délai à relancer'
  return null
}

// ── Reads ────────────────────────────────────────────────

/** The mails of each order (bon, relances), in one read. */
export async function lireMailsCommandesFil(ids: readonly number[], sql: Sql = mpsPg()): Promise<Map<number, FaitsMailFil>> {
  const out = new Map<number, FaitsMailFil>()
  const cmd = [...new Set(ids.filter((x) => x > 0))]
  for (const id of cmd) out.set(id, { bonLe: null, relancesDelai: [], relancesRetard: [], demandesDocs: [] })
  if (cmd.length === 0) return out
  const rows = await sql<{ id: number; type: TypeMailFil; jour: string }[]>`
    SELECT idcommande_fil AS id, type, to_char(le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS jour
      FROM mail_commande_fil WHERE idcommande_fil = ANY(${cmd}) ORDER BY le, id`
  for (const r of rows) {
    const f = out.get(Number(r.id))!
    if (r.type === 'bon') f.bonLe ??= r.jour
    else if (r.type === 'relance_delai') f.relancesDelai.push(r.jour)
    else if (r.type === 'relance_retard') f.relancesRetard.push(r.jour)
    else f.demandesDocs!.push(r.jour)
  }
  return out
}

/** A mail left: the fact the step reads. Append-only. */
export async function noterMailCommandeFil(d: {
  idcommande: number; type: TypeMailFil; destinataires: readonly string[]; par: { id: number; nom: string | null }
}, sql: Sql = mpsPg()): Promise<void> {
  await sql`
    INSERT INTO mail_commande_fil (idcommande_fil, type, destinataires, par_id, par)
    VALUES (${d.idcommande}, ${d.type}, ${d.destinataires.join(', ').slice(0, 2000)}, ${d.par.id}, ${d.par.nom})`
}

