// Expe, « Demander des prix » and the relances of a transport (Vincent
// 2026-12-01, repo expe docs/plan.md step 3; migration 0099).
//
// Read in Laetitia's mailbox (2026-03 → 2026-12): before a truck she often
// asks 4 to 9 carriers « une cotation et un délai pour ceci », one mail each,
// types nothing anywhere, compares the answers in her head and writes « c'est
// ok pour moi » in the thread of the one she keeps: that answer IS the order.
// She also names a carrier d'autorité (« comme d'habitude ») or asks nothing.
// So the step is OPTIONAL: a transport without a request is untouched.
//
//   envoi_cotation   one request mailed to one carrier
//   envoi_offre      what it answered, typed from its mail (several options a
//                    carrier: express / messagerie)
//   envoi.idoffre_retenue, prix_convenu   the offer kept, the price agreed
//   envoi_relance    we chased a carrier: for its answer, a pickup or a
//                    delivery past its day (mail or phone)
//
// TIMING, as ETM's relances of the sous-traitants (lib/cycle-ennoblissement.ts,
// lib/delai-sst.ts): the one who waits has a window, counted from the request
// and from each of our relances since; in the window nothing is coloured, past
// it the move is ours. Carriers answer within hours, not days (the round of
// 2026-10-19: 9 carriers asked, every answer the same day; BTL on 2026-11-02 in
// 2 h), so the window is counted in WORKING HOURS of the factory. 4 h ≈ half a
// working day: asked at 10:37, chased from 16:37; asked at 16:00, from 11:00
// the next working day. A first estimate (Vincent 2026-12-01), to correct from
// the requests and answers this table now dates.

import type { Sql } from 'postgres'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'
import { estOuvre } from './jours-ouvres.js'
import type { Auteur } from './expe-envoi.js'

/** The carrier's working hours to answer, then again after each relance. */
export const FENETRE_HO = 4

/** The factory's working slots, minutes from midnight (the dock's hours,
 *  routes/expe-transport.ts HORAIRES_USINE). */
const CRENEAUX: readonly [number, number][] = [[8 * 60 + 30, 12 * 60], [14 * 60, 17 * 60 + 30]]

export type ObjetRelance = 'cotation' | 'enlevement' | 'livraison'
export type CanalRelance = 'email' | 'telephone'

export interface Offre {
  id: number
  idcotation: number
  libelle: string
  /** € HT, null when the carrier gave a délai without a price. */
  prix_ht: number | null
  gasoil_compris: boolean
  /** 'YYYY-MM-DD' */
  enlevement_propose: string | null
  livraison_proposee: string | null
  valide_jusqu_au: string | null
  commentaire: string
  /** 'YYYY-MM-DD HH:MM:SS' (Europe/Paris) */
  cree_le: string
  par: string
  /** Its validity is over: it cannot be kept any more. */
  expiree: boolean
}

export interface Relance {
  id: number
  objet: ObjetRelance
  idcotation: number | null
  canal: CanalRelance
  note: string
  /** 'YYYY-MM-DD HH:MM:SS' (Europe/Paris) */
  cree_le: string
  par: string
}

export interface Cotation {
  id: number
  idtransporteur: number
  transporteur: string
  /** Who the request went to. */
  destinataires: string[]
  /** 'YYYY-MM-DD HH:MM:SS' (Europe/Paris): when it was mailed. */
  demandee_le: string
  par: string
  /** « Non retenu » (Vincent 2026-12-01): set aside by Laetitia, because the
   *  carrier has no solution, is too dear or too slow. Counts as answered;
   *  its offers are no longer choices. Column sans_solution_le. */
  sans_solution: boolean
  offres: Offre[]
  relances: Relance[]
  /** Where the carrier stands: 'attendue' within its window, 'a_relancer'
   *  past it, 'repondu' (an offer, or set aside). */
  etat: 'attendue' | 'a_relancer' | 'repondu'
  /** 'YYYY-MM-DD HH:MM:SS': when it is ours to chase it, null once answered. */
  relance_due: string | null
  /** Working hours since the request or our last relance, null once answered:
   *  the segments of « Prochaines étapes » (one per hour of FENETRE_HO). */
  heures_ecoulees: number | null
}

// ── Working hours (pure) ─────────────────────────────────

/** 'YYYY-MM-DD HH:MM[:SS]' → { ymd, minutes }. */
function decouper(moment: string): { ymd: string; minutes: number } {
  return { ymd: moment.slice(0, 10), minutes: Number(moment.slice(11, 13)) * 60 + Number(moment.slice(14, 16)) }
}

const DAY = 86_400_000
const jourSuivant = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) + DAY).toISOString().slice(0, 10)
const ouvre = (ymd: string) => estOuvre(ymd.replace(/-/g, ''))
const versMoment = (ymd: string, minutes: number) =>
  `${ymd} ${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`

/** `depuis` + `heures` working hours of the factory (8:30-12:00, 14:00-17:30,
 *  working days): the moment the window closes. A start outside the hours
 *  counts from the next opening. Pure. */
export function plusHeuresOuvrees(depuis: string, heures: number): string {
  let { ymd, minutes } = decouper(depuis)
  let reste = Math.round(heures * 60)
  for (let garde = 0; garde < 400; garde++) {
    if (ouvre(ymd)) {
      for (const [debut, fin] of CRENEAUX) {
        if (minutes >= fin) continue
        const depart = Math.max(minutes, debut)
        if (depart + reste <= fin) return versMoment(ymd, depart + reste)
        reste -= fin - depart
        minutes = fin
      }
    }
    ymd = jourSuivant(ymd)
    minutes = 0
  }
  return versMoment(ymd, minutes)
}

/** Working hours of the factory between two moments (0 when `jusqua` is not
 *  after `depuis`), to the quarter hour. Pure. */
export function heuresOuvreesEntre(depuis: string, jusqua: string): number {
  if (jusqua <= depuis) return 0
  const a = decouper(depuis)
  const b = decouper(jusqua)
  let ymd = a.ymd
  let minutes = 0
  for (let garde = 0; garde < 400 && ymd <= b.ymd; garde++) {
    if (ouvre(ymd)) {
      const debutJour = ymd === a.ymd ? a.minutes : 0
      const finJour = ymd === b.ymd ? b.minutes : 24 * 60
      for (const [debut, fin] of CRENEAUX) minutes += Math.max(0, Math.min(fin, finJour) - Math.max(debut, debutJour))
    }
    ymd = jourSuivant(ymd)
  }
  return Math.round(minutes / 15) / 4
}

/** The moment it is ours to chase again: `FENETRE_HO` working hours after the
 *  latest of the start and our relances. Pure. */
export function relanceDue(depuis: string, relances: readonly Pick<Relance, 'cree_le'>[]): string {
  const dernier = [depuis, ...relances.map((r) => r.cree_le)].sort().at(-1) as string
  return plusHeuresOuvrees(dernier, FENETRE_HO)
}

/** Where a request stands at `maintenant` ('YYYY-MM-DD HH:MM:SS'). Pure. */
export function etatCotation(
  c: Pick<Cotation, 'demandee_le' | 'sans_solution' | 'offres' | 'relances'>, maintenant: string,
): Pick<Cotation, 'etat' | 'relance_due' | 'heures_ecoulees'> {
  if (c.sans_solution || c.offres.length > 0) return { etat: 'repondu', relance_due: null, heures_ecoulees: null }
  const due = relanceDue(c.demandee_le, c.relances)
  const depuis = [c.demandee_le, ...c.relances.map((r) => r.cree_le)].sort().at(-1) as string
  return { etat: maintenant >= due ? 'a_relancer' : 'attendue', relance_due: due, heures_ecoulees: heuresOuvreesEntre(depuis, maintenant) }
}

export interface ActionConsultation {
  couleur: 'rouge' | 'ambre'
  geste: string
}

const listeNoms = (noms: string[]) => (noms.length <= 1 ? noms.join('') : `${noms.slice(0, -1).join(', ')} et ${noms.at(-1)}`)
const prix = (n: number) => `${n} prix`

/** What the price requests of a transport ask of Malterre, or null when the
 *  carriers are working in normal time (or nothing was asked, or an offer is
 *  kept). Red: a carrier is past its window (chase it), or everyone answered
 *  and the choice is ours. Amber: offers are in, others still expected: we
 *  could choose already. Pure. */
export function actionConsultation(
  cotations: readonly (Pick<Cotation, 'transporteur' | 'etat' | 'offres'> & { sans_solution?: boolean })[], offreRetenue: boolean,
): ActionConsultation | null {
  if (offreRetenue || cotations.length === 0) return null
  const valables = cotations.filter((c) => !c.sans_solution).flatMap((c) => c.offres.filter((o) => !o.expiree)).length
  const enRetard = cotations.filter((c) => c.etat === 'a_relancer').map((c) => c.transporteur)
  const attendues = cotations.filter((c) => c.etat === 'attendue').length
  if (enRetard.length > 0 && valables === 0) return { couleur: 'rouge', geste: `Relancer ${listeNoms(enRetard)}` }
  if (attendues === 0 && enRetard.length === 0) {
    return valables > 0
      ? { couleur: 'rouge', geste: `Choisir le transporteur (${prix(valables)} reçu${valables > 1 ? 's' : ''})` }
      : { couleur: 'rouge', geste: 'Aucune offre valable : demander des prix à d’autres transporteurs' }
  }
  if (enRetard.length > 0) {
    return { couleur: 'rouge', geste: `Choisir le transporteur (${prix(valables)} reçu${valables > 1 ? 's' : ''}) ou relancer ${listeNoms(enRetard)}` }
  }
  if (valables > 0) {
    return { couleur: 'ambre', geste: `Choisir le transporteur (${prix(valables)} reçu${valables > 1 ? 's' : ''}, ${attendues} attendu${attendues > 1 ? 's' : ''})` }
  }
  return null
}

/** Now in Europe/Paris, 'YYYY-MM-DD HH:MM:SS'. */
export function maintenantParis(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).format(d).replace('T', ' ')
}

// ── Reading ──────────────────────────────────────────────

const txt = (v: unknown): string => (v == null ? '' : String(v).trim())
const num = (v: unknown): number => (v == null || v === '' ? 0 : Number(v))
const adresses = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => txt(x)).filter(Boolean) : [])

export interface CotationBrute {
  id: number
  idenvoi: number
  idtransporteur: number
  transporteur: string
  destinataires: { to?: unknown; cc?: unknown } | null
  cree_le: string
  par: string | null
  sans_solution_le: string | null
}

export interface OffreBrute {
  id: number
  idcotation: number
  idenvoi: number
  libelle: string
  prix_ht: number | null
  gasoil_compris: boolean
  enlevement_propose: string | null
  livraison_proposee: string | null
  valide_jusqu_au: string | null
  commentaire: string
  cree_le: string
  par: string | null
  supprime_le: string | null
  supprime_par: string | null
}

export interface RelanceBrute {
  id: number
  idenvoi: number
  objet: ObjetRelance
  idcotation: number | null
  canal: CanalRelance
  note: string
  detail: { to?: unknown } | null
  cree_le: string
  par: string | null
}

export interface LignesConsultation {
  cotations: CotationBrute[]
  offres: OffreBrute[]
  relances: RelanceBrute[]
}

const PARIS = (col: string) => `to_char(${col} AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS')`

/** Every request, offer (removed ones too, for the journal) and relance of
 *  some envois, in three queries. */
export async function lireConsultations(sql: Sql, ids: number[]): Promise<LignesConsultation> {
  if (ids.length === 0) return { cotations: [], offres: [], relances: [] }
  const [cotations, offres, relances] = await Promise.all([
    sql<CotationBrute[]>`
      SELECT id, idenvoi, idtransporteur, transporteur, destinataires,
             ${sql.unsafe(PARIS('cree_le'))} AS cree_le, cree_par AS par, ${sql.unsafe(PARIS('sans_solution_le'))} AS sans_solution_le
        FROM envoi_cotation WHERE idenvoi IN ${sql(ids)} ORDER BY cree_le, id`,
    sql<OffreBrute[]>`
      SELECT o.id, o.idcotation, c.idenvoi, o.libelle, o.prix_ht::float8 AS prix_ht, o.gasoil_compris,
             o.enlevement_propose::text AS enlevement_propose, o.livraison_proposee::text AS livraison_proposee,
             o.valide_jusqu_au::text AS valide_jusqu_au, o.commentaire,
             ${sql.unsafe(PARIS('o.cree_le'))} AS cree_le, o.cree_par AS par,
             ${sql.unsafe(PARIS('o.supprime_le'))} AS supprime_le, o.supprime_par
        FROM envoi_offre o JOIN envoi_cotation c ON c.id = o.idcotation
       WHERE c.idenvoi IN ${sql(ids)} ORDER BY o.cree_le, o.id`,
    sql<RelanceBrute[]>`
      SELECT id, idenvoi, objet, idcotation, canal, note, detail, ${sql.unsafe(PARIS('cree_le'))} AS cree_le, cree_par AS par
        FROM envoi_relance WHERE idenvoi IN ${sql(ids)} ORDER BY cree_le, id`,
  ])
  return { cotations, offres, relances }
}

export function relanceDe(r: RelanceBrute): Relance {
  return {
    id: Number(r.id), objet: r.objet, idcotation: r.idcotation == null ? null : Number(r.idcotation),
    canal: r.canal, note: txt(r.note), cree_le: r.cree_le, par: txt(r.par),
  }
}

/** The requests of one envoi with their live offers and their state. Pure. */
export function cotationsDe(l: LignesConsultation, idenvoi: number, maintenant: string): Cotation[] {
  const aujourdHui = maintenant.slice(0, 10)
  return l.cotations.filter((c) => Number(c.idenvoi) === idenvoi).map((c) => {
    const offres: Offre[] = l.offres
      .filter((o) => Number(o.idcotation) === Number(c.id) && !o.supprime_le)
      .map((o) => ({
        id: Number(o.id), idcotation: Number(o.idcotation), libelle: txt(o.libelle),
        prix_ht: o.prix_ht == null ? null : num(o.prix_ht), gasoil_compris: !!o.gasoil_compris,
        enlevement_propose: o.enlevement_propose, livraison_proposee: o.livraison_proposee, valide_jusqu_au: o.valide_jusqu_au,
        commentaire: txt(o.commentaire), cree_le: o.cree_le, par: txt(o.par),
        expiree: o.valide_jusqu_au != null && o.valide_jusqu_au < aujourdHui,
      }))
    const relances = l.relances.filter((r) => r.objet === 'cotation' && Number(r.idcotation) === Number(c.id)).map(relanceDe)
    const base = {
      id: Number(c.id), idtransporteur: Number(c.idtransporteur), transporteur: txt(c.transporteur),
      destinataires: [...adresses(c.destinataires?.to), ...adresses(c.destinataires?.cc)],
      demandee_le: c.cree_le, par: txt(c.par), sans_solution: !!c.sans_solution_le, offres, relances,
    }
    return { ...base, ...etatCotation(base, maintenant) }
  })
}

// ── Writing ──────────────────────────────────────────────

export class RefusCotation extends Error {
  constructor(public code: 'cotation_introuvable' | 'offre_introuvable' | 'offre_expiree' | 'transport_engage' | 'transport_introuvable', message: string) {
    super(message)
  }
}

export const STATUT_REFUS_COTATION: Record<RefusCotation['code'], number> = {
  cotation_introuvable: 404, offre_introuvable: 404, transport_introuvable: 404, offre_expiree: 409, transport_engage: 409,
}

/** A request was mailed to a carrier. Returns its id. */
export async function enregistrerCotation(
  idenvoi: number,
  c: { idtransporteur: number; transporteur: string; idadresse: number; to: string[]; cc: string[]; sujet: string; message_id: string; thread_id: string | null },
  par: Auteur, sql: Sql = mpsPg(),
): Promise<number> {
  const [row] = await sql<{ id: number }[]>`
    INSERT INTO envoi_cotation (idenvoi, idtransporteur, transporteur, idadresse, destinataires, sujet, message_id, thread_id, cree_par_id, cree_par)
    VALUES (${idenvoi}, ${c.idtransporteur}, ${c.transporteur}, ${c.idadresse}, ${sql.json({ to: c.to, cc: c.cc })}, ${c.sujet},
            ${c.message_id}, ${c.thread_id}, ${par.id}, ${par.nom})
    RETURNING id`
  return Number(row.id)
}

/** The carriers asked in the last round for this delivery address (the
 *  requests of its latest day), offered first for the next one. */
export async function derniereConsultation(idadresse: number, sql: Sql = mpsPg()): Promise<number[]> {
  if (!(idadresse > 0)) return []
  const rows = await sql<{ idtransporteur: number }[]>`
    SELECT DISTINCT idtransporteur FROM envoi_cotation
     WHERE idadresse = ${idadresse}
       AND (cree_le AT TIME ZONE 'Europe/Paris')::date = (
         SELECT max((cree_le AT TIME ZONE 'Europe/Paris')::date) FROM envoi_cotation WHERE idadresse = ${idadresse})`
  return rows.map((r) => Number(r.idtransporteur))
}

/** The mail thread of a request, to answer in it (the pickup request, a relance). */
export async function filCotation(
  idenvoi: number, idcotation: number, sql: Sql = mpsPg(),
): Promise<{ idtransporteur: number; transporteur: string; to: string[]; cc: string[]; sujet: string; message_id: string; thread_id: string | null } | null> {
  const [c] = await sql<{ idtransporteur: number; transporteur: string; destinataires: { to?: unknown; cc?: unknown } | null; sujet: string; message_id: string | null; thread_id: string | null }[]>`
    SELECT idtransporteur, transporteur, destinataires, sujet, message_id, thread_id
      FROM envoi_cotation WHERE id = ${idcotation} AND idenvoi = ${idenvoi}`
  if (!c) return null
  return {
    idtransporteur: Number(c.idtransporteur), transporteur: txt(c.transporteur),
    to: adresses(c.destinataires?.to), cc: adresses(c.destinataires?.cc), sujet: txt(c.sujet),
    message_id: txt(c.message_id), thread_id: c.thread_id,
  }
}

const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)))

const corpsOffre = z.object({
  libelle: z.string().trim().max(120).default(''),
  prix_ht: z.number().nonnegative().max(1_000_000).nullable(),
  gasoil_compris: z.boolean().default(false),
  enlevement_propose: jour.nullable().default(null),
  livraison_proposee: jour.nullable().default(null),
  valide_jusqu_au: jour.nullable().default(null),
  commentaire: z.string().trim().max(1000).default(''),
}).refine((o) => o.prix_ht != null || o.enlevement_propose != null || o.livraison_proposee != null || o.commentaire !== '', 'Une offre dit au moins un prix, une date ou un mot.')

export type SaisieOffre = z.infer<typeof corpsOffre>

export function lireOffre(body: unknown): SaisieOffre | null {
  const p = corpsOffre.safeParse(body)
  return p.success ? { ...p.data, prix_ht: p.data.prix_ht == null ? null : Math.round(p.data.prix_ht * 100) / 100 } : null
}

/** What a carrier answered, typed from its mail. An answer also clears a
 *  « non retenu » given before. */
export async function ajouterOffre(idenvoi: number, idcotation: number, o: SaisieOffre, par: Auteur, sql: Sql = mpsPg()): Promise<number> {
  return sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const [c] = await tx`SELECT 1 FROM envoi_cotation WHERE id = ${idcotation} AND idenvoi = ${idenvoi}`
    if (!c) throw new RefusCotation('cotation_introuvable', 'Cette demande de prix n’existe plus. Actualisez la page.')
    await tx`UPDATE envoi_cotation SET sans_solution_le = NULL, sans_solution_par = NULL WHERE id = ${idcotation}`
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO envoi_offre (idcotation, libelle, prix_ht, gasoil_compris, enlevement_propose, livraison_proposee, valide_jusqu_au, commentaire, cree_par_id, cree_par)
      VALUES (${idcotation}, ${o.libelle}, ${o.prix_ht}, ${o.gasoil_compris}, ${o.enlevement_propose}::date, ${o.livraison_proposee}::date,
              ${o.valide_jusqu_au}::date, ${o.commentaire}, ${par.id}, ${par.nom})
      RETURNING id`
    return Number(row.id)
  }) as Promise<number>
}

/** Remove an offer typed by mistake. The row stays. The offer kept cannot be
 *  removed: « Ne plus retenir » first. */
export async function supprimerOffre(idenvoi: number, idoffre: number, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const [retenue] = await tx`SELECT 1 FROM envoi WHERE id = ${idenvoi} AND idoffre_retenue = ${idoffre}`
    if (retenue) throw new RefusCotation('transport_engage', 'Cette offre est retenue : ne la retenez plus avant de la supprimer.')
    const fait = await tx`
      UPDATE envoi_offre o SET supprime_le = now(), supprime_par = ${par.nom}
        FROM envoi_cotation c
       WHERE o.id = ${idoffre} AND c.id = o.idcotation AND c.idenvoi = ${idenvoi} AND o.supprime_le IS NULL
       RETURNING o.id`
    if (fait.length === 0) throw new RefusCotation('offre_introuvable', 'Cette offre n’existe plus. Actualisez la page.')
  })
}

/** « Non retenu »: the carrier is set aside (or taken back: false). */
export async function marquerSansSolution(idenvoi: number, idcotation: number, sansSolution: boolean, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  const fait = sansSolution
    ? await sql`UPDATE envoi_cotation SET sans_solution_le = now(), sans_solution_par = ${par.nom} WHERE id = ${idcotation} AND idenvoi = ${idenvoi} RETURNING id`
    : await sql`UPDATE envoi_cotation SET sans_solution_le = NULL, sans_solution_par = NULL WHERE id = ${idcotation} AND idenvoi = ${idenvoi} RETURNING id`
  if (fait.length === 0) throw new RefusCotation('cotation_introuvable', 'Cette demande de prix n’existe plus. Actualisez la page.')
}

/** The offer to keep, read with its carrier, or a refusal. */
export async function offreARetenir(idenvoi: number, idoffre: number, sql: Sql = mpsPg(), aujourdHui = maintenantParis().slice(0, 10)): Promise<{
  idoffre: number; idcotation: number; idtransporteur: number; transporteur: string; prix_ht: number | null;
  enlevement_propose: string | null; livraison_proposee: string | null
}> {
  const [o] = await sql<{ idcotation: number; idtransporteur: number; transporteur: string; prix_ht: number | null; enlevement_propose: string | null; livraison_proposee: string | null; valide_jusqu_au: string | null }[]>`
    SELECT o.idcotation, c.idtransporteur, c.transporteur, o.prix_ht::float8 AS prix_ht,
           o.enlevement_propose::text AS enlevement_propose, o.livraison_proposee::text AS livraison_proposee, o.valide_jusqu_au::text AS valide_jusqu_au
      FROM envoi_offre o JOIN envoi_cotation c ON c.id = o.idcotation
     WHERE o.id = ${idoffre} AND c.idenvoi = ${idenvoi} AND o.supprime_le IS NULL`
  if (!o) throw new RefusCotation('offre_introuvable', 'Cette offre n’existe plus. Actualisez la page.')
  if (o.valide_jusqu_au && o.valide_jusqu_au < aujourdHui) throw new RefusCotation('offre_expiree', 'Cette offre n’est plus valable : redemandez un prix.')
  return {
    idoffre, idcotation: Number(o.idcotation), idtransporteur: Number(o.idtransporteur), transporteur: txt(o.transporteur),
    prix_ht: o.prix_ht == null ? null : num(o.prix_ht), enlevement_propose: o.enlevement_propose, livraison_proposee: o.livraison_proposee,
  }
}

/** The offer kept, with its request (for the pickup request to answer in its thread). */
export async function offreRetenue(idenvoi: number, sql: Sql = mpsPg()): Promise<{ idoffre: number; idcotation: number; prix_ht: number | null; libelle: string } | null> {
  const [r] = await sql<{ idoffre: number; idcotation: number; prix_ht: number | null; libelle: string }[]>`
    SELECT o.id AS idoffre, o.idcotation, o.prix_ht::float8 AS prix_ht, o.libelle
      FROM envoi e JOIN envoi_offre o ON o.id = e.idoffre_retenue
     WHERE e.id = ${idenvoi}`
  return r ? { idoffre: Number(r.idoffre), idcotation: Number(r.idcotation), prix_ht: r.prix_ht == null ? null : num(r.prix_ht), libelle: txt(r.libelle) } : null
}

const corpsRelance = z.object({
  objet: z.enum(['cotation', 'enlevement', 'livraison']),
  idcotation: z.number().int().positive().nullable().default(null),
  canal: z.enum(['email', 'telephone']).default('telephone'),
  note: z.string().trim().max(1000).default(''),
}).refine((r) => (r.objet === 'cotation') === (r.idcotation != null), 'Une relance de prix nomme sa demande.')

export type SaisieRelance = z.infer<typeof corpsRelance>

export function lireRelance(body: unknown): SaisieRelance | null {
  const p = corpsRelance.safeParse(body)
  return p.success ? p.data : null
}

/** We chased a carrier. A phone call is recorded as typed; a mail with what it
 *  said (`detail`). */
export async function enregistrerRelance(
  idenvoi: number, r: SaisieRelance, detail: Record<string, unknown> | null, par: Auteur, sql: Sql = mpsPg(),
): Promise<void> {
  if (r.idcotation != null) {
    const [c] = await sql`SELECT 1 FROM envoi_cotation WHERE id = ${r.idcotation} AND idenvoi = ${idenvoi}`
    if (!c) throw new RefusCotation('cotation_introuvable', 'Cette demande de prix n’existe plus. Actualisez la page.')
  } else {
    const [e] = await sql`SELECT 1 FROM envoi WHERE id = ${idenvoi}`
    if (!e) throw new RefusCotation('transport_introuvable', 'Ce transport n’existe plus. Actualisez la liste.')
  }
  await sql`
    INSERT INTO envoi_relance (idenvoi, objet, idcotation, canal, note, detail, cree_par_id, cree_par)
    VALUES (${idenvoi}, ${r.objet}, ${r.idcotation}, ${r.canal}, ${r.note},
            ${detail ? sql.json(detail as Parameters<Sql['json']>[0]) : null}, ${par.id}, ${par.nom})`
}
