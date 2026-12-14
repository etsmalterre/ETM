// Agent « Achats divers »: PostgreSQL (migration 0126_achats_divers).
//   achat_divers       the purchases, their state recomputed from their mails;
//   achat_divers_mail  one row per mail read = one point of the skill.
// Every write of a purchase goes through `ecrire` / `retirer` + `recalculer`:
// its columns are never set by hand (etat.ts).

import type { Sql } from 'postgres'
import { mpsPg } from '../../mps-pg.js'
import type { StatutPoint } from '../competences.js'
import { etatAchat, rapprocher, type AchatConnu, type Rapprochement, type StatutAchat } from './etat.js'
import type { LectureAchat } from './lecture.js'

export type ModePoint = 'observation' | 'supervise' | 'autonome'

export interface PointAchat {
  id: number
  idachat: number | null
  boite: string
  messageId: string
  threadId: string
  mailLe: string
  sujet: string
  runId: string
  version: number
  mode: ModePoint
  decision: 'saisie' | 'aide'
  lecture: LectureAchat
  doutes: string[]
  statut: StatutPoint
  ecrit: boolean
  archive: boolean
  commentaire: string | null
  douteJustifie: boolean | null
  douteCommentaire: string | null
  revuPar: string | null
  revuLe: string | null
  creeLe: string
}

export interface Achat {
  id: number
  boite: string
  marchand: string
  numeroCommande: string
  designation: string
  montant: number | null
  statut: StatutAchat
  commandeLe: string | null
  expedieLe: string | null
  livraisonPrevue: string | null
  livreLe: string | null
  annuleLe: string | null
  transporteur: string
  suivi: string
  recuLe: string | null
  recuPar: string | null
  creeLe: string
  majLe: string
}

type Ligne = Record<string, unknown>

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null)
/** A `date` column read as text ('YYYY-MM-DD'). */
const jour = (v: unknown): string | null => (v ? String(v).slice(0, 10) : null)

const versPoint = (r: Ligne): PointAchat => ({
  id: Number(r.id),
  idachat: r.idachat == null ? null : Number(r.idachat),
  boite: String(r.boite),
  messageId: String(r.message_id),
  threadId: String(r.thread_id ?? ''),
  mailLe: iso(r.mail_le)!,
  sujet: String(r.sujet ?? ''),
  runId: String(r.agent_run),
  version: Number(r.version),
  mode: r.mode as ModePoint,
  decision: r.decision as PointAchat['decision'],
  lecture: r.lecture as LectureAchat,
  doutes: Array.isArray(r.doutes) ? (r.doutes as string[]) : [],
  statut: r.statut as StatutPoint,
  ecrit: !!r.ecrit,
  archive: !!r.archive,
  commentaire: (r.commentaire as string) ?? null,
  douteJustifie: r.doute_justifie == null ? null : !!r.doute_justifie,
  douteCommentaire: (r.doute_commentaire as string) ?? null,
  revuPar: (r.revu_par as string) ?? null,
  revuLe: iso(r.revu_le),
  creeLe: iso(r.cree_le)!,
})

const versAchat = (r: Ligne): Achat => ({
  id: Number(r.id),
  boite: String(r.boite),
  marchand: String(r.marchand),
  numeroCommande: String(r.numero_commande ?? ''),
  designation: String(r.designation ?? ''),
  montant: r.montant == null ? null : Number(r.montant),
  statut: r.statut as StatutAchat,
  commandeLe: jour(r.commande_le),
  expedieLe: jour(r.expedie_le),
  livraisonPrevue: jour(r.livraison_prevue),
  livreLe: jour(r.livre_le),
  annuleLe: jour(r.annule_le),
  transporteur: String(r.transporteur ?? ''),
  suivi: String(r.suivi ?? ''),
  recuLe: iso(r.recu_le),
  recuPar: (r.recu_par as string) ?? null,
  creeLe: iso(r.cree_le)!,
  majLe: iso(r.maj_le)!,
})

const COLONNES_ACHAT = `id, boite, marchand, numero_commande, designation, montant, statut, commande_le::text, expedie_le::text,
  livraison_prevue::text, livre_le::text, annule_le::text, transporteur, suivi, recu_le, recu_par, cree_le, maj_le`

// ── Points ───────────────────────────────────────────────

export async function point(id: number, sql: Sql = mpsPg()): Promise<PointAchat | null> {
  const [r] = await sql`SELECT * FROM achat_divers_mail WHERE id = ${id}`
  return r ? versPoint(r) : null
}

/** The points of some mails of one mailbox (the Gmail extension's conversation). */
export async function pointsDesMessages(boite: string, messageIds: readonly string[], sql: Sql = mpsPg()): Promise<PointAchat[]> {
  if (!messageIds.length) return []
  const rows = await sql`SELECT * FROM achat_divers_mail WHERE boite = ${boite} AND message_id IN ${sql([...messageIds])} ORDER BY mail_le`
  return rows.map(versPoint)
}

/** The points of a conversation of one mailbox: its thread's, and those of the mails named. */
export async function pointsDuFil(boite: string, threadId: string | null, messageIds: readonly string[], sql: Sql = mpsPg()): Promise<PointAchat[]> {
  if (!threadId && !messageIds.length) return []
  const rows = await sql`
    SELECT * FROM achat_divers_mail
     WHERE boite = ${boite} AND (thread_id = ${threadId ?? ''} OR message_id IN ${sql(messageIds.length ? [...messageIds] : [''])})
     ORDER BY mail_le`
  return rows.map(versPoint)
}

/** The latest written mail of each of these purchases (the widget's link back to Gmail). */
export async function derniersMails(idachats: readonly number[], sql: Sql = mpsPg()): Promise<Map<number, { threadId: string; mailLe: string }>> {
  const out = new Map<number, { threadId: string; mailLe: string }>()
  if (!idachats.length) return out
  const rows = await sql`
    SELECT DISTINCT ON (idachat) idachat, thread_id, mail_le FROM achat_divers_mail
     WHERE ecrit AND idachat IN ${sql([...idachats])} ORDER BY idachat, mail_le DESC`
  for (const r of rows) out.set(Number(r.idachat), { threadId: String(r.thread_id ?? ''), mailLe: iso(r.mail_le)! })
  return out
}

/** The mails written on one purchase, oldest first. */
export async function pointsDeAchat(idachat: number, sql: Sql = mpsPg()): Promise<PointAchat[]> {
  const rows = await sql`SELECT * FROM achat_divers_mail WHERE idachat = ${idachat} ORDER BY mail_le`
  return rows.map(versPoint)
}

/** The points of these mailboxes that wait for a person's answer in Gmail, oldest first. */
export async function pointsEnAttente(boites: readonly string[], sql: Sql = mpsPg()): Promise<PointAchat[]> {
  if (!boites.length) return []
  const rows = await sql`SELECT * FROM achat_divers_mail WHERE statut = 'a_revoir' AND boite IN ${sql([...boites])} ORDER BY mail_le`
  return rows.map(versPoint)
}

export interface NouveauPoint {
  boite: string
  messageId: string
  threadId: string
  mailLe: string
  sujet: string
  runId: string
  version: number
  mode: ModePoint
  decision: 'saisie' | 'aide'
  lecture: LectureAchat
  doutes: string[]
  statut: StatutPoint
}

/** Store the point of a mail. A mail read again (a retry after an error) replaces its point
 *  only while nobody answered it. Returns the point's id. */
export async function creerPoint(p: NouveauPoint, sql: Sql = mpsPg()): Promise<number> {
  const [r] = await sql<{ id: number }[]>`
    INSERT INTO achat_divers_mail (boite, message_id, thread_id, mail_le, sujet, agent_run, version, mode, decision, lecture, doutes, statut)
    VALUES (${p.boite}, ${p.messageId}, ${p.threadId}, ${p.mailLe}, ${p.sujet}, ${p.runId}, ${p.version}, ${p.mode}, ${p.decision},
            ${sql.json(p.lecture as never)}, ${sql.json(p.doutes)}, ${p.statut})
    ON CONFLICT (boite, message_id) DO UPDATE SET
      thread_id = EXCLUDED.thread_id, mail_le = EXCLUDED.mail_le, sujet = EXCLUDED.sujet, agent_run = EXCLUDED.agent_run,
      version = EXCLUDED.version, mode = EXCLUDED.mode, decision = EXCLUDED.decision, lecture = EXCLUDED.lecture,
      doutes = EXCLUDED.doutes, statut = EXCLUDED.statut
    WHERE achat_divers_mail.revu_le IS NULL AND NOT achat_divers_mail.ecrit
    RETURNING id`
  if (r) return Number(r.id)
  const [deja] = await sql<{ id: number }[]>`SELECT id FROM achat_divers_mail WHERE boite = ${p.boite} AND message_id = ${p.messageId}`
  return Number(deja.id)
}

// ── Purchases ────────────────────────────────────────────

export async function achat(id: number, sql: Sql = mpsPg()): Promise<Achat | null> {
  const [r] = await sql.unsafe(`SELECT ${COLONNES_ACHAT} FROM achat_divers WHERE id = $1`, [id])
  return r ? versAchat(r) : null
}

/** The purchases of these mailboxes, newest first. */
export async function achatsDesBoites(boites: readonly string[], sql: Sql = mpsPg()): Promise<Achat[]> {
  if (!boites.length) return []
  const rows = await sql.unsafe(`SELECT ${COLONNES_ACHAT} FROM achat_divers WHERE boite = ANY($1) ORDER BY cree_le DESC, id DESC`, [[...boites]])
  return rows.map(versAchat)
}

const connu = (a: Achat): AchatConnu => ({
  id: a.id, marchand: a.marchand, numeroCommande: a.numeroCommande, suivi: a.suivi, designation: a.designation, statut: a.statut, recuLe: a.recuLe,
})

/** Which stored purchase of its mailbox a reading belongs to (etat.ts `rapprocher`). */
export async function rapprochement(boite: string, lecture: LectureAchat, sql: Sql = mpsPg()): Promise<Rapprochement & { achat: Achat | null }> {
  const tous = await achatsDesBoites([boite], sql)
  const r = rapprocher(lecture, tous.map(connu))
  return { ...r, achat: r.idachat === null ? null : tous.find((a) => a.id === r.idachat) ?? null }
}

/** Recompute a purchase from its written mails; a purchase left with none is removed. */
export async function recalculer(idachat: number, sql: Sql = mpsPg()): Promise<Achat | null> {
  const points = (await pointsDeAchat(idachat, sql)).filter((p) => p.ecrit)
  const e = etatAchat(points.map((p) => ({ mailLe: p.mailLe, lecture: p.lecture })))
  if (!e) {
    await sql`DELETE FROM achat_divers WHERE id = ${idachat}`
    return null
  }
  await sql`
    UPDATE achat_divers SET
      marchand = CASE WHEN ${e.marchand} <> '' THEN ${e.marchand} ELSE marchand END,
      numero_commande = CASE WHEN ${e.numeroCommande} <> '' THEN ${e.numeroCommande} ELSE numero_commande END,
      designation = ${e.designation}, montant = ${e.montant}, statut = ${e.statut},
      commande_le = ${e.commandeLe}, expedie_le = ${e.expedieLe}, livraison_prevue = ${e.livraisonPrevue},
      livre_le = ${e.livreLe}, annule_le = ${e.annuleLe}, transporteur = ${e.transporteur}, suivi = ${e.suivi}, maj_le = now()
    WHERE id = ${idachat}`
  return achat(idachat, sql)
}

export class EcritureImpossible extends Error {}

/** Write a point's reading on its purchase (found again NOW: an earlier mail of
 *  the same order may have been validated since the reading), creating the
 *  purchase when the mail opens one. Returns the purchase. Throws
 *  EcritureImpossible when there is no purchase to put it on. */
export async function ecrire(idpoint: number, sql: Sql = mpsPg()): Promise<Achat> {
  return sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const [brut] = await tx`SELECT * FROM achat_divers_mail WHERE id = ${idpoint} FOR UPDATE`
    if (!brut) throw new EcritureImpossible('Point introuvable.')
    const p = versPoint(brut)
    if (p.ecrit && p.idachat !== null) {
      const deja = await achat(p.idachat, tx)
      if (deja) return deja
    }
    const r = await rapprochement(p.boite, p.lecture, tx)
    let idachat = r.idachat
    if (idachat === null) {
      if (!r.nouveau || !p.lecture.marchand) throw new EcritureImpossible('Je ne sais pas à quel achat rattacher ce mail.')
      const [cree] = await tx<{ id: number }[]>`
        INSERT INTO achat_divers (boite, marchand, numero_commande) VALUES (${p.boite}, ${p.lecture.marchand}, ${p.lecture.numeroCommande})
        RETURNING id`
      idachat = Number(cree.id)
    }
    await tx`UPDATE achat_divers_mail SET idachat = ${idachat}, ecrit = true WHERE id = ${idpoint}`
    const a = await recalculer(idachat, tx)
    if (!a) throw new EcritureImpossible('Ce mail n’annonce aucune étape d’un achat.')
    return a
  }) as Promise<Achat>
}

/** Take a point's reading back from its purchase (a correction): the purchase is recomputed
 *  without it, and removed when it was its only mail. */
export async function retirer(idpoint: number, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const [r] = await tx<{ idachat: number | null }[]>`SELECT idachat FROM achat_divers_mail WHERE id = ${idpoint} FOR UPDATE`
    if (!r) return
    await tx`UPDATE achat_divers_mail SET ecrit = false, idachat = NULL WHERE id = ${idpoint}`
    if (r.idachat !== null) await recalculer(Number(r.idachat), tx)
  })
}

/** Dev trial only: forget a mail's point so that the mail can be read again; its purchase is
 *  recomputed without it (and removed when it was its only mail). */
export async function oublierPoint(idpoint: number, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const [r] = await tx<{ idachat: number | null }[]>`DELETE FROM achat_divers_mail WHERE id = ${idpoint} RETURNING idachat`
    if (r && r.idachat !== null) await recalculer(Number(r.idachat), tx)
  })
}

/** What a person's answer leaves on the point. */
export async function noterReponse(
  idpoint: number,
  v: { statut: StatutPoint; commentaire?: string | null; douteJustifie?: boolean | null; douteCommentaire?: string | null; archive?: boolean; par: { id: number; nom: string } },
  sql: Sql = mpsPg(),
): Promise<void> {
  await sql`
    UPDATE achat_divers_mail SET
      statut = ${v.statut},
      commentaire = COALESCE(${v.commentaire ?? null}, commentaire),
      doute_justifie = COALESCE(${v.douteJustifie ?? null}, doute_justifie),
      doute_commentaire = COALESCE(${v.douteCommentaire ?? null}, doute_commentaire),
      archive = COALESCE(${v.archive ?? null}, archive),
      revu_par_id = ${v.par.id}, revu_par = ${v.par.nom}, revu_le = now()
    WHERE id = ${idpoint}`
}

/** Tricobot wrote and archived alone (mode autonome): no person on it. */
export async function noterSeul(idpoint: number, archive: boolean, sql: Sql = mpsPg()): Promise<void> {
  await sql`UPDATE achat_divers_mail SET statut = 'autonome', archive = ${archive} WHERE id = ${idpoint}`
}

/** A person's « Reçu » on a purchase no delivery mail closed (or its withdrawal). */
export async function marquerRecu(idachat: number, par: string | null, sql: Sql = mpsPg()): Promise<Achat | null> {
  if (par === null) await sql`UPDATE achat_divers SET recu_le = NULL, recu_par = NULL, maj_le = now() WHERE id = ${idachat}`
  else await sql`UPDATE achat_divers SET recu_le = now(), recu_par = ${par}, maj_le = now() WHERE id = ${idachat}`
  return achat(idachat, sql)
}
