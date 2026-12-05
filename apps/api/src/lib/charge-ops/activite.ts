// Console › « Charge opérationnelle »: the writes in the apps, from
// `journal_activite` (people) and `saisie_agent` (Tricobot) to `activite_jour`
// (migration 0100). Rules in regles.ts.
//
// Whole Paris days only (today is never aggregated), rebuilt day by day:
// DELETE + INSERT of the range in one transaction, so a changed rule is applied
// by aggregating again. ⚠️ Never further back than the journal still holds
// (premierJourRecalculable): beyond that the aggregate is the only record.

import { DUREE_CONSERVATION_JOURS, purgerJournal } from '../journal-activite.js'
import { mpsPg } from '../mps-pg.js'
import { msHeureParis } from '../pointage-etat.js'
import { agregerJournal, agregerTricobot, decalerJour, jourDe, premierJourRecalculable, type LigneActivite, type LigneJournal, type PointAgent } from './regles.js'

/** Epoch ms of 00:00 Paris on a `YYYY-MM-DD`. */
function debutJourMs(jour: string): number {
  const [y, m, d] = jour.split('-').map(Number)
  return msHeureParis(y, m, d)
}

const jourPg = (v: unknown): string => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10))

export interface Agregat {
  /** First and last day rebuilt, null when there was no whole day to rebuild. */
  debut: string | null
  fin: string | null
  lignes: number
  ecritures: number
  propositions: number
}

/** Rebuilds `activite_jour` from `depuis` (default: the last day already
 *  aggregated, else the journal's first day) to yesterday. Idempotent, and it
 *  catches up by itself whatever days were missed. `ecrire` false = count only. */
export async function agregerActivite(o: { depuis?: string; ecrire: boolean; maintenantMs?: number }): Promise<Agregat> {
  const sql = mpsPg()
  const aujourdhui = jourDe(o.maintenantMs ?? Date.now())
  const fin = decalerJour(aujourdhui, -1)
  let debut = o.depuis
  if (!debut) {
    const [a] = await sql<{ jour: unknown }[]>`SELECT max(jour) AS jour FROM activite_jour`
    if (a?.jour) debut = jourPg(a.jour)
    else {
      const [j] = await sql<{ le: Date | null }[]>`SELECT min(le) AS le FROM journal_activite`
      debut = j?.le ? jourDe(j.le.getTime()) : fin
    }
  }
  const plancher = premierJourRecalculable(aujourdhui, DUREE_CONSERVATION_JOURS)
  if (debut < plancher) debut = plancher
  if (debut > fin) return { debut: null, fin: null, lignes: 0, ecritures: 0, propositions: 0 }

  const de = new Date(debutJourMs(debut))
  const a = new Date(debutJourMs(aujourdhui))
  const journal = await sql<LigneJournal[]>`
    SELECT le, idutilisateur, appareil, methode, chemin, statut, origine, ecran
    FROM journal_activite WHERE le >= ${de} AND le < ${a} AND methode <> 'GET'`
  const points = await sql<PointAgent[]>`
    SELECT cree_le AS "creeLe", agent, competence, mode, decision
    FROM saisie_agent WHERE cree_le >= ${de} AND cree_le < ${a}`
  const lignes: LigneActivite[] = [...agregerJournal(journal), ...agregerTricobot(points)]

  if (o.ecrire) {
    await sql.begin(async (t) => {
      const tx = t as unknown as typeof sql // postgres.js typing: TransactionSql loses its call signatures
      await tx`DELETE FROM activite_jour WHERE jour >= ${debut} AND jour <= ${fin}`
      for (let i = 0; i < lignes.length; i += 1000) {
        await tx`INSERT INTO activite_jour ${tx(lignes.slice(i, i + 1000), 'jour', 'idutilisateur', 'app', 'ecran', 'ecritures', 'gestes', 'refus', 'propositions')}`
      }
    })
  }
  return {
    debut,
    fin,
    lignes: lignes.length,
    ecritures: lignes.reduce((n, l) => n + l.ecritures, 0),
    propositions: lignes.reduce((n, l) => n + l.propositions, 0),
  }
}

/** The nightly pair: the aggregate FIRST, then the journal's one-year purge
 *  (which had no caller since the « Rapport d'activité » agent was removed on
 *  2026-11-27). The purge never runs when the aggregate failed: what it
 *  deletes must already be in `activite_jour`. */
export async function agregerPuisPurger(): Promise<{ agregat: Agregat; purgees: number }> {
  const agregat = await agregerActivite({ ecrire: true })
  const purgees = await purgerJournal()
  return { agregat, purgees }
}
