// « Relancer le délai dépassé » of a sous-traitant order (Vincent 2026-11-27).
//
// A line's délai is the partner's engagement (lib/report-delai-sst.ts). Once it
// has passed with the goods not in, the order is red « Délai du … dépassé » and
// what we want is a NEW délai. The relance is an e-mail, sent from the order's
// mail button or in the sous-traitant's grouped relance (lib/relance-groupee-sst.ts),
// and recorded here (`relance_retard_sst`, migration 0089, append-only).
//
// ⚠️ The day of the délai is the partner's own, whole (Vincent 2026-12-11, order 9177 MATEL:
// « il a toute la journée pour nous l'envoyer »): a délai is passed, red and chased, from the
// working day AFTER it (`delaiEchu`), never on the day itself. One rule for dyers, knitters
// and yarn suppliers.
//
// ⚠️ A passed délai may be chased EVERY working day until a new délai is given
// (Vincent, same day): the relance calms the order for the day it is sent, and
// it is red again the next working day. A new délai (a report) or the reception
// ends it; a relance older than the délai now in place counts for nothing.

import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'
import { plusOuvres } from './delai-sst.js'

/** The first day a délai (`echeance`, the day the partner was expected, 'YYYY-MM-DD') is passed:
 *  the working day after it. Pure. */
export function premierJourRetard(echeance: string): string {
  return plusOuvres(echeance, 1)
}

/** True once the délai is passed (`today` on or after the working day after it): ours to chase. Pure. */
export function delaiEchu(echeance: string, today: string): boolean {
  return premierJourRetard(echeance) <= today
}

/** True while a passed délai (`echeance`, the day the partner was expected) was chased and the next
 *  chase day has not come: the working day after our latest relance. `relances` sorted, 'YYYY-MM-DD'. Pure. */
export function retardCalme(relances: readonly string[] | undefined, echeance: string, today: string): boolean {
  const derniere = (relances ?? []).filter((r) => r >= echeance).at(-1)
  return !!derniere && plusOuvres(derniere, 1) > today
}

/** Our relances of a passed délai, per order, sorted ('YYYY-MM-DD', Paris). */
export async function lireRelancesRetard(ids: readonly number[], sql: Sql = mpsPg()): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>()
  const cmdIds = [...new Set(ids.filter((x) => x > 0))]
  if (cmdIds.length === 0) return out
  const rows = await sql<{ cmd: number; jour: string }[]>`
    SELECT idcommande_sous_traitant AS cmd, to_char(relance_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS jour
    FROM relance_retard_sst WHERE idcommande_sous_traitant = ANY(${cmdIds}) ORDER BY relance_le`
  for (const r of rows) out.set(Number(r.cmd), [...(out.get(Number(r.cmd)) ?? []), r.jour])
  return out
}

/** What the order's detail tells of its passed délai (« Prochaines étapes », its own bar since
 *  Vincent 2026-12-01, order 9120, and the line's délai corner). The bar is the wait since OUR
 *  latest relance (Vincent: « elle commence le jour où on relance »): one entry per working day
 *  from that relance (from the day after the délai while never chased) up to today; a day is
 *  `due` from the working day the relance is due again — red, time lost — and grey before. */
export interface RetardDetail {
  /** Working days since the latest relance (its day included), oldest first, today last. */
  jours: { jour: string; du: boolean }[]
  /** Our latest relance of this passed délai, null when never chased since. */
  derniere: { le: string; par: string | null } | null
  /** 'YYYY-MM-DD': the working day a relance is due (today or past = red), retardCalme's rule. */
  prochaine: string
}

/** Pure: the days of the bar and the next chase day. `echeance` = the day the partner was
 *  expected; `relances` = our relance days, sorted 'YYYY-MM-DD'. */
export function joursRetard(echeance: string, relances: readonly string[], today: string): Pick<RetardDetail, 'jours' | 'prochaine'> {
  const derniere = relances.filter((r) => r >= echeance).at(-1)
  const prochaine = plusOuvres(derniere ?? echeance, 1)
  const jours: RetardDetail['jours'] = []
  for (let d = derniere ?? plusOuvres(echeance, 1); d <= today && jours.length < 120; d = plusOuvres(d, 1)) {
    jours.push({ jour: d, du: d >= prochaine })
  }
  return { jours, prochaine }
}

export async function retardDetail(idcommande: number, echeance: string, today: string, sql: Sql = mpsPg()): Promise<RetardDetail> {
  const rows = await sql<{ le: Date; jour: string; par: string | null }[]>`
    SELECT relance_le AS le, to_char(relance_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS jour, relance_par AS par
    FROM relance_retard_sst
    WHERE idcommande_sous_traitant = ${idcommande}
    ORDER BY relance_le`
  const depuis = rows.filter((r) => r.jour >= echeance)
  const last = depuis.at(-1)
  return {
    ...joursRetard(echeance, depuis.map((r) => r.jour), today),
    derniere: last ? { le: new Date(last.le).toISOString(), par: last.par } : null,
  }
}

/** The relance e-mail left: the fact the cycle reads (retardCalme). Append-only. */
export async function enregistrerRelanceRetard(opts: {
  idcommande: number
  par: { id: number; nom: string | null }
  destinataires: readonly string[]
}, sql: Sql = mpsPg()): Promise<void> {
  await sql`
    INSERT INTO relance_retard_sst (idcommande_sous_traitant, relance_par_id, relance_par, destinataires)
    VALUES (${opts.idcommande}, ${opts.par.id}, ${opts.par.nom}, ${opts.destinataires.join(', ').slice(0, 2000)})`
}

const jjmmaaaa = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`

/** The relance mail of one order as it opens: short, the person reads it before it leaves.
 *  `articles`: « REF - coloris » of the late lines; `delai` the passed délai ('YYYY-MM-DD'). Pure. */
export function mailRelanceRetard(p: { numero: number; articles: string | null; delai: string | null; derniereRelance: string | null }): { subject: string; body: string } {
  return {
    subject: `Relance — Délai dépassé de notre commande N°${p.numero} — ETS Malterre`,
    body: 'Bonjour,\n\n'
      + `Notre commande N°${p.numero}${p.articles ? ` (${p.articles})` : ''}`
      + `${p.delai ? ` était prévue pour le ${jjmmaaaa(p.delai)}` : ' a dépassé son délai'} et `
      + `${p.derniereRelance ? `malgré notre relance du ${jjmmaaaa(p.derniereRelance)}, ` : ''}nous ne l’avons pas reçue.`
      + '\n\nPouvez-vous nous donner un nouveau délai ?\n\nMerci d’avance.\n\nCordialement,',
  }
}
