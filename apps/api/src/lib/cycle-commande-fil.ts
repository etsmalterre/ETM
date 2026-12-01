// Fils › Commandes — the life of a yarn order after its yarn is received
// (decision Vincent 2026-10-13, follow-up of LIVA #1292).
//
// `commande_fil.etat` stays what it always was: 1 = every line received (the
// lines are then locked). On top of it the order is only « terminée » when
// nothing is missing any more:
//   - certificat : every received lot of an organic yarn (`ref_fil.bio = 1`)
//                  is covered by a GOTS transaction certificate (ged type 5) —
//                  one linked to that lot through `stock_fil_ged`, or one with
//                  no lot link at all (the screen's long-standing rule: a
//                  document without lots applies to every lot of the order) ;
//   - facture    : at least one supplier invoice (ged type 1) is attached.
// Whether an invoice is paid is followed in the accounts, not here (the
// « réglée » tick of #1292 was removed, Vincent 2026-12-01).
// Nobody moves these states by hand: they follow the documents. The one
// escape is « Clôturer quand même » (its own right, journaled with a reason
// in `commande_fil_cloture`), for a supplier that never sends the certificate
// or an invoice that will never come.
//
// Only orders dated from 2026-01-01 obey the rule; older ones stay terminée
// and their gaps are shown for information (`manques`).

import { mpsPg } from './mps-pg.js'
import { etatsArbitrage } from './arbitrage-fil.js'
import { rougeEtapeFil, type EtapeCommandeFil } from './delai-fil.js'
import { documentsCommandeFil, quoiDocuments } from './documents-fil.js'

export const TYPE_DOC_FACTURE_FIL = 1
export const TYPE_DOC_CERTIFICAT_GOTS = 5
/** First order date (inclusive, ISO) the cycle applies to. */
export const DEBUT_CYCLE_COMMANDE_FIL = '2026-01-01'

// arbitrage: a line received short of what client lines reserved on it, its split not yet checked by
// a person (lib/arbitrage-fil.ts, Vincent 2026-10-30).
export type AttenteCommandeFil = 'arbitrage' | 'certificat' | 'facture'
export const ORDRE_ATTENTES: AttenteCommandeFil[] = ['arbitrage', 'certificat', 'facture']

export interface LotBio {
  IDstock_fil: number
  lot: string | null
  /** Covered by a GOTS certificate of the order. */
  certifie: boolean
  /** Stock entry (ISO date) — when it was received. */
  date_entree: string | null
}

export interface ClotureForcee {
  /** ISO local date-time (Europe/Paris). */
  le: string
  par: string | null
  motif: string
}

export interface FaitsCommandeFil {
  etat: number
  /** The order date falls on or after DEBUT_CYCLE_COMMANDE_FIL. */
  sousRegle: boolean
  lotsBio: LotBio[]
  nbFactures: number
  clotureForcee: ClotureForcee | null
  /** First lot received on the order (ISO date), null = none yet. */
  premiereReception: string | null
  /** Lines received short whose split between client lines no person has checked yet. */
  lignesAArbitrer?: number
}

export interface CycleCommandeFil {
  /** en_cours = yarn still awaited; attente = received, something missing. */
  etape: 'en_cours' | 'attente' | 'terminee'
  /** What keeps the order open (empty unless etape = attente). */
  attentes: AttenteCommandeFil[]
  /** What is missing whatever the stage or the date — the information shown
   *  on an order still awaiting yarn, or on one older than the rule. */
  manques: AttenteCommandeFil[]
  sous_regle: boolean
  lots_bio: LotBio[]
  lots_bio_sans_certificat: number
  nb_factures: number
  cloture_forcee: ClotureForcee | null
  premiere_reception: string | null
  lignes_a_arbitrer: number
}

export function cycleCommandeFil(f: FaitsCommandeFil): CycleCommandeFil {
  const sansCertificat = f.lotsBio.filter((l) => !l.certifie).length
  const manques: AttenteCommandeFil[] = []
  if ((f.lignesAArbitrer ?? 0) > 0) manques.push('arbitrage')
  if (sansCertificat > 0) manques.push('certificat')
  if (f.nbFactures === 0) manques.push('facture')

  let etape: CycleCommandeFil['etape']
  let attentes: AttenteCommandeFil[] = []
  if (f.etat !== 1) etape = 'en_cours'
  // The split of a short reception is checked by a person whatever the order's date (never by a forced close).
  else if (!f.sousRegle || f.clotureForcee) {
    attentes = manques.filter((a) => a === 'arbitrage')
    etape = attentes.length > 0 ? 'attente' : 'terminee'
  }
  else {
    attentes = manques
    etape = attentes.length > 0 ? 'attente' : 'terminee'
  }

  return {
    etape,
    attentes,
    manques,
    sous_regle: f.sousRegle,
    lots_bio: f.lotsBio,
    lots_bio_sans_certificat: sansCertificat,
    nb_factures: f.nbFactures,
    // A forced close only means something while the yarn is received.
    cloture_forcee: f.etat === 1 ? f.clotureForcee : null,
    premiere_reception: f.premiereReception,
    lignes_a_arbitrer: f.lignesAArbitrer ?? 0,
  }
}

/** A lot is covered when one certificate of the order names it, or when one
 *  certificate of the order names no lot at all (applies to every lot). */
export function lotCertifie(
  idStockFil: number,
  certificats: Array<{ lots: number[] }>,
): boolean {
  return certificats.some((c) => c.lots.length === 0 || c.lots.includes(idStockFil))
}

// ── What there is to do now (the list's liseré + red counter) ──
//
// RED ONLY (Vincent 2026-12-01: « l'ambre n'apporte pas de valeur », Fils › Commandes first):
// red = something Malterre must do now, nothing else is coloured.
//   - yarn awaited (lib/delai-fil.ts): a line without a date whose délai is due a relance
//     (3 working days after the bon, 2 after each relance), or the earliest date passed and
//     not chased today;
//   - an urgency asked of the supplier (lib/urgence-fil.ts): neutral while its answer is
//     awaited, red once it is overdue;
//   - « Attente doc » (lib/documents-fil.ts): the documents' request is due — the GOTS
//     certificate from the reception, the invoice from 15 days, 10 working days after each
//     request;
//   - a line received short of what several client lines reserved: its split to check is red
//     (lib/arbitrage-fil.ts): nobody else does it and the order cannot close before.
// Was amber until then, now neutral: delivery within 3 days, an invoice to attach in its
// first 15 days (170 of 178 orders received since 2025 had theirs: a filing that happens anyway).
export type NiveauUrgenceFil = 'rouge'
export interface UrgenceCommandeFil {
  niveau: NiveauUrgenceFil
  raison: string
}

/**
 * @param urgenceDemandee an urgency asked of the supplier on an open line: its answer is awaited,
 *                        or overdue (lib/urgence-sst.ts urgenceDemandee)
 * @param etape where the yarn stands (lib/delai-fil.ts), null once received
 * @param demandesDocs our requests of the missing documents, sorted 'YYYY-MM-DD'
 */
export function urgenceCommandeFil(
  c: CycleCommandeFil,
  today: string,
  urgenceDemandee: 'attente' | 'a_relancer' | null,
  etape: EtapeCommandeFil | null,
  demandesDocs: readonly string[],
): UrgenceCommandeFil | null {
  if (c.etape === 'terminee') return null
  const rouge = (raison: string): UrgenceCommandeFil => ({ niveau: 'rouge', raison })
  if (c.etape === 'en_cours') {
    const r = rougeEtapeFil(etape)
    if (r) return rouge(r)
    if (urgenceDemandee === 'a_relancer') return rouge('Urgence demandée : relancer le fournisseur')
  } else {
    const d = documentsCommandeFil(c, demandesDocs, today)
    if (d?.aDemander) return rouge(`${quoiDocuments(d)} : ${d.derniereDemande ? 'relancer le fournisseur' : 'demander au fournisseur'}`)
  }
  return c.lignes_a_arbitrer > 0 ? rouge('Répartition du fil reçu à vérifier') : null
}

/** Today in Europe/Paris, ISO. */
export function aujourdhuiParis(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(new Date())
}

/** The cycle of each given order, read in one pass (5 queries whatever the
 *  number of orders). Unknown ids are absent from the map. */
export async function cyclesCommandesFil(ids: number[]): Promise<Map<number, CycleCommandeFil>> {
  const out = new Map<number, CycleCommandeFil>()
  if (ids.length === 0) return out
  const sql = mpsPg()

  const [entetes, lots, certificats, factures, clotures, lignes] = await Promise.all([
    sql<{ id: number; etat: number; sous_regle: boolean; premiere_reception: string | null }[]>`
      SELECT cf.idcommande_fil::int AS id, coalesce(cf.etat, 0)::int AS etat,
             coalesce(cf.date_commande >= ${DEBUT_CYCLE_COMMANDE_FIL}::date, false) AS sous_regle,
             (SELECT min(sf.date_entree)::text FROM stock_fil sf
              JOIN ref_fil_commande r ON r.idref_fil_commande = sf.idref_fil_commande
              WHERE r.idcommande_fil = cf.idcommande_fil) AS premiere_reception
      FROM commande_fil cf
      WHERE cf.idcommande_fil = ANY(${ids})`,
    sql<{ id: number; idstock_fil: number; lot: string | null; date_entree: string | null }[]>`
      SELECT rfc.idcommande_fil::int AS id, sf.idstock_fil::int AS idstock_fil, sf.lot::text AS lot,
             sf.date_entree::text AS date_entree
      FROM stock_fil sf
      JOIN ref_fil_commande rfc ON rfc.idref_fil_commande = sf.idref_fil_commande
      JOIN ref_fil rf ON rf.idref_fil = sf.idref_fil
      WHERE rfc.idcommande_fil = ANY(${ids}) AND rf.bio = 1
      ORDER BY sf.lot, sf.idstock_fil`,
    sql<{ id: number; lots: number[] }[]>`
      SELECT g.idreference::int AS id,
             coalesce(array_agg(x.idstock_fil::int) FILTER (WHERE x.idstock_fil IS NOT NULL), '{}') AS lots
      FROM ged g
      LEFT JOIN stock_fil_ged x ON x.idged = g.idged
      WHERE g.idreference = ANY(${ids}) AND g.idtype_doc = ${TYPE_DOC_CERTIFICAT_GOTS}
      GROUP BY g.idged, g.idreference`,
    sql<{ id: number; n: number }[]>`
      SELECT idreference::int AS id, count(*)::int AS n
      FROM ged
      WHERE idreference = ANY(${ids}) AND idtype_doc = ${TYPE_DOC_FACTURE_FIL}
      GROUP BY idreference`,
    sql<{ id: number; action: string; le: string; par: string | null; motif: string }[]>`
      SELECT DISTINCT ON (idcommande_fil)
             idcommande_fil::int AS id, action,
             to_char(le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD"T"HH24:MI') AS le, par, motif
      FROM commande_fil_cloture
      WHERE idcommande_fil = ANY(${ids})
      ORDER BY idcommande_fil, le DESC, id DESC`,
    sql<{ id: number; ligne: number }[]>`
      SELECT idcommande_fil::int AS id, idref_fil_commande::int AS ligne FROM ref_fil_commande
      WHERE idcommande_fil = ANY(${ids})`,
  ])
  const arbitrages = await etatsArbitrage(lignes.map((l) => l.ligne))
  const aArbitrer = new Map<number, number>()
  for (const l of lignes) if (arbitrages.get(l.ligne)?.a_arbitrer) aArbitrer.set(l.id, (aArbitrer.get(l.id) ?? 0) + 1)

  const certsParCommande = new Map<number, Array<{ lots: number[] }>>()
  for (const c of certificats) {
    const arr = certsParCommande.get(c.id) ?? []
    arr.push({ lots: c.lots })
    certsParCommande.set(c.id, arr)
  }
  const lotsParCommande = new Map<number, Array<{ idstock_fil: number; lot: string | null; date_entree: string | null }>>()
  for (const l of lots) {
    const arr = lotsParCommande.get(l.id) ?? []
    arr.push(l)
    lotsParCommande.set(l.id, arr)
  }
  const facturesParCommande = new Map(factures.map((f) => [f.id, f]))
  const clotureParCommande = new Map(clotures.map((c) => [c.id, c]))

  for (const e of entetes) {
    const certs = certsParCommande.get(e.id) ?? []
    const f = facturesParCommande.get(e.id)
    const c = clotureParCommande.get(e.id)
    out.set(e.id, cycleCommandeFil({
      etat: e.etat,
      sousRegle: e.sous_regle,
      lotsBio: (lotsParCommande.get(e.id) ?? []).map((l) => ({
        IDstock_fil: l.idstock_fil,
        lot: l.lot?.trim() || null,
        certifie: lotCertifie(l.idstock_fil, certs),
        date_entree: l.date_entree,
      })),
      nbFactures: f?.n ?? 0,
      clotureForcee: c && c.action === 'cloture' ? { le: c.le, par: c.par, motif: c.motif } : null,
      premiereReception: e.premiere_reception,
      lignesAArbitrer: aArbitrer.get(e.id) ?? 0,
    }))
  }
  return out
}

/** Whether the order's latest journal row is a forced close. */
export async function clotureForceeActive(commandeId: number): Promise<boolean> {
  const rows = await mpsPg()<{ action: string }[]>`
    SELECT action FROM commande_fil_cloture
    WHERE idcommande_fil = ${commandeId}
    ORDER BY le DESC, id DESC LIMIT 1`
  return rows[0]?.action === 'cloture'
}

/** Journal a forced close (or its cancellation). */
export async function journaliserCloture(
  commandeId: number,
  action: 'cloture' | 'annulation',
  par: { id: number; nom: string } | null,
  motif: string,
): Promise<void> {
  await mpsPg()`
    INSERT INTO commande_fil_cloture (idcommande_fil, action, le, par_id, par, motif)
    VALUES (${commandeId}, ${action}, now(), ${par?.id ?? null}, ${par?.nom ?? null}, ${motif})`
}
