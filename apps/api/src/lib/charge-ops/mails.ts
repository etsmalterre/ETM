// Console › « Charge opérationnelle »: the mail flow, from Gmail to `mail_flux`
// (migration 0100). Rules in regles.ts.
//
// ⚠️ READ-ONLY on Gmail, always: the Superviseur's client (scope
// gmail.readonly, lib/agents/superviseur/boites.ts), never the gmail.modify
// client of lib/gmail-reader.ts. Headers only (format `metadata`): a body is
// never fetched. Of the headers, three booleans are stored and, for one year,
// the subject and the correspondent (the list behind a chart part).

import { boiteErreur, lireEntete, listerMessages, type EnteteMessage } from '../agents/superviseur/boites.js'
import { mpsPg } from '../mps-pg.js'
import { BOITE_PARTAGEE, BOITES_CHARGE, CONSERVATION_TEXTE_JOURS } from './boites.js'
import { heureArchive, ligneMail, type LigneMail } from './regles.js'

/** A list that reaches this many ids is taken as cut: nothing is concluded from it. */
const MAX_IDS = 50_000

/** Chats, spam, trash and drafts are not mail flow. */
const HORS_FLUX = '-in:chats -in:spam -in:trash -in:drafts'

const PARALLELE = 6
const LOT_SQL = 500

const lots = <T>(xs: readonly T[], n: number): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out
}

const attendre = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Gmail asks to slow down (per-user rate limit) or hiccups: worth another try. */
function aReessayer(err: unknown): boolean {
  const e = err as { code?: number | string; message?: string }
  const code = Number(e?.code)
  return code === 429 || code === 500 || code === 502 || code === 503 || (code === 403 && /rate|quota/i.test(String(e?.message)))
    || /EAI_AGAIN|ETIMEDOUT|ECONNRESET|socket hang up/i.test(String(e?.message))
}

async function avecReprise<T>(fn: () => Promise<T>): Promise<T> {
  for (let essai = 0; ; essai++) {
    try {
      return await fn()
    } catch (err) {
      // Gmail's quota is per user and per MINUTE: the waits must add up to more
      // than one (2 + 4 + 8 + 16 + 32 + 64 s), or a burst fails for good.
      if (essai >= 6 || !aReessayer(err)) throw err
      await attendre(2000 * 2 ** essai)
    }
  }
}

const introuvable = (err: unknown) => (err as { code?: number }).code === 404 || /not found/i.test(String((err as Error)?.message))

async function lireEntetes(boite: string, ids: readonly string[]): Promise<EnteteMessage[]> {
  const out: EnteteMessage[] = []
  let i = 0
  const worker = async () => {
    while (i < ids.length) {
      const id = ids[i++]
      try {
        out.push(await avecReprise(() => lireEntete(boite, id)))
      } catch (err) {
        // Deleted between the list and the get: skip it.
        if (introuvable(err)) continue
        throw err
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLELE, ids.length) }, worker))
  return out
}

async function idsConnus(boite: string, ids: readonly string[]): Promise<Set<string>> {
  const sql = mpsPg()
  const connus = new Set<string>()
  for (const lot of lots(ids, 5000)) {
    // `lu`: a row a mark created (envois.ts, marquerTraiteParTricobot) holds
    // nothing of the header yet, and is read like an unknown mail.
    const rows = await sql<{ gmail_id: string }[]>`SELECT gmail_id FROM mail_flux WHERE boite = ${boite} AND lu AND gmail_id = ANY(${lot as string[]})`
    for (const r of rows) connus.add(r.gmail_id)
  }
  return connus
}

/** Upsert. A row already there keeps its archive state (the archive pass and
 *  Tricobot own it): only the facts read on the header are refreshed, so a
 *  changed rule is applied by reading the mailbox again. */
async function ecrireLignes(lignes: readonly LigneMail[]): Promise<void> {
  const sql = mpsPg()
  for (const lot of lots(lignes, LOT_SQL)) {
    const rows = lot.map((l) => ({
      boite: l.boite, gmail_id: l.gmailId, thread_id: l.threadId, le: l.le, sens: l.sens,
      automatique: l.automatique, interne: l.interne, archive: l.archive, archive_le: l.archiveLe,
      objet: l.objet, correspondant: l.correspondant, lu: true,
    }))
    await sql`
      INSERT INTO mail_flux ${sql(rows, 'boite', 'gmail_id', 'thread_id', 'le', 'sens', 'automatique', 'interne', 'archive', 'archive_le', 'objet', 'correspondant', 'lu')}
      ON CONFLICT (boite, gmail_id) DO UPDATE SET
        thread_id = EXCLUDED.thread_id, le = EXCLUDED.le, sens = EXCLUDED.sens,
        automatique = EXCLUDED.automatique, interne = EXCLUDED.interne,
        objet = EXCLUDED.objet, correspondant = EXCLUDED.correspondant, lu = true`
  }
}

export interface Releve {
  /** Ids Gmail listed over the window. */
  listes: number
  /** Headers read and written (essai: that would be written). */
  ecrits: number
}

export interface OptionsReleve {
  /** The time of the pass, which dates a fresh mail first seen archived; null = the reprise. */
  vuLe: Date | null
  /** Read again the mails already stored (a rule changed). */
  toutRelire?: boolean
  /** false = read and count, write nothing. */
  ecrire: boolean
}

/** The mails of one mailbox over [debutMs, finMs[ (finMs null = until now),
 *  received and sent, into `mail_flux`. Idempotent. */
export async function releverBoite(boite: string, debutMs: number, finMs: number | null, o: OptionsReleve): Promise<Releve> {
  // One second of overlap on each side: Gmail's bounds are in whole seconds.
  const q = [`after:${Math.floor(debutMs / 1000) - 1}`, finMs === null ? '' : `before:${Math.ceil(finMs / 1000) + 1}`, HORS_FLUX].filter(Boolean).join(' ')
  const ids = await avecReprise(() => listerMessages(boite, q, MAX_IDS))
  if (ids.length >= MAX_IDS) throw new Error(`${boite} : plus de ${MAX_IDS} mails sur la période, à relever par fenêtres plus courtes.`)
  let aLire = ids
  if (!o.toutRelire) {
    const connus = await idsConnus(boite, ids)
    aLire = ids.filter((id) => !connus.has(id))
  }
  // Counting needs no header: a dry run stops at the list.
  if (!o.ecrire) return { listes: ids.length, ecrits: aLire.length }
  const lignes = (await lireEntetes(boite, aLire)).map((e) => ligneMail(e, o.vuLe))
  await ecrireLignes(lignes)
  return { listes: ids.length, ecrits: lignes.length }
}

export interface PasseArchives {
  /** Received mails still in the inbox after the pass. */
  enAttente: number
  /** Left the inbox since the previous pass. */
  archives: number
  /** Archived mails a person put back in the inbox. */
  revenus: number
}

/** What left the inbox since the last pass: a stored received mail no longer
 *  there is archived (company rule 2026-10-07: handled = archived, never
 *  deleted). It is dated by this pass when the previous one is recent
 *  (regles.ts heureArchive, `mail_releve`), else its hour stays unknown. */
export async function passeArchives(boite: string, o: { maintenant: Date; ecrire: boolean }): Promise<PasseArchives> {
  const sql = mpsPg()
  const liste = await avecReprise(() => listerMessages(boite, 'in:inbox', MAX_IDS))
  // A cut list would archive everything beyond the cut.
  if (liste.length >= MAX_IDS) throw new Error(`${boite} : boîte de réception de plus de ${MAX_IDS} mails, archives non relevées.`)
  const enBoite = new Set(liste)
  const [precedente] = await sql<{ archives_le: Date }[]>`SELECT archives_le FROM mail_releve WHERE boite = ${boite}`
  const archiveLe = heureArchive(o.maintenant, precedente?.archives_le ?? null)
  const stockes = await sql<{ gmail_id: string; archive: boolean }[]>`
    SELECT gmail_id, archive FROM mail_flux WHERE boite = ${boite} AND sens = 'recu' AND (NOT archive OR gmail_id = ANY(${liste}))`
  const sortis = stockes.filter((r) => !r.archive && !enBoite.has(r.gmail_id)).map((r) => r.gmail_id)
  const revenus = stockes.filter((r) => r.archive && enBoite.has(r.gmail_id)).map((r) => r.gmail_id)
  if (o.ecrire) {
    for (const lot of lots(sortis, 5000)) {
      await sql`UPDATE mail_flux SET archive = true, archive_le = ${archiveLe} WHERE boite = ${boite} AND gmail_id = ANY(${lot}) AND NOT archive`
    }
    // Back in the inbox = waiting again.
    for (const lot of lots(revenus, 5000)) {
      await sql`UPDATE mail_flux SET archive = false, archive_le = NULL WHERE boite = ${boite} AND gmail_id = ANY(${lot}) AND archive`
    }
    await sql`
      INSERT INTO mail_releve (boite, archives_le) VALUES (${boite}, ${o.maintenant})
      ON CONFLICT (boite) DO UPDATE SET archives_le = EXCLUDED.archives_le`
  }
  const attente = stockes.filter((r) => !r.archive).length - sortis.length + revenus.length
  return { enAttente: attente, archives: sortis.length, revenus: revenus.length }
}

/** A mail of the shared mailbox Tricobot prepared for a person: a supervised
 *  point of `saisie_agent` names it (its message_id is the Gmail id in
 *  contact@). Returns how many rows were newly marked. */
export async function marquerPrepares(): Promise<number> {
  const r = await mpsPg()`
    UPDATE mail_flux m SET prepare_par_tricobot = true
    WHERE m.boite = ${BOITE_PARTAGEE} AND NOT m.prepare_par_tricobot
      AND EXISTS (SELECT 1 FROM saisie_agent s WHERE s.message_id = m.gmail_id AND s.mode = 'supervise')`
  return r.count
}

/** ⚠️ THE CONTRACT WITH TRICOBOT. An autonomous skill that handled a mail AND
 *  archived it itself says so here: Gmail does not know who archives, so the
 *  « Tricobot seul » band exists only through this call. Called by the BL skill
 *  when it archives a mail it received alone (flux-ennoblisseur/archivage-mail.ts).
 *
 *  The mail may not be collected yet (he archives within minutes, the
 *  collector passes hourly): the row is then created, and the collector fills
 *  in what it reads on the header. He archived it now, so the hour is exact.
 *  Returns false for a mailbox that is not followed. Never throws on a
 *  database failure the caller could do nothing about: it logs and returns
 *  false (a measure must not fail the skill's work). */
export async function marquerTraiteParTricobot(boite: string, gmailId: string): Promise<boolean> {
  const b = boite.trim().toLowerCase()
  if (!BOITES_CHARGE.includes(b) || !gmailId) return false
  try {
    await mpsPg()`
      INSERT INTO mail_flux (boite, gmail_id, le, sens, archive, archive_le, traite_par)
      VALUES (${b}, ${gmailId}, now(), 'recu', true, now(), 'tricobot')
      ON CONFLICT (boite, gmail_id) DO UPDATE SET
        traite_par = 'tricobot', archive = true, archive_le = COALESCE(mail_flux.archive_le, now())`
    return true
  } catch (err) {
    console.error('[charge-ops] marquerTraiteParTricobot failed:', err instanceof Error ? err.message : err)
    return false
  }
}

/** Clears the subject and the correspondent of the mails past their retention
 *  (one year, like the journal). The rows and what they count stay. Returns
 *  how many mails were cleared. */
export async function purgerTextes(): Promise<number> {
  const r = await mpsPg()`
    UPDATE mail_flux SET objet = NULL, correspondant = NULL
    WHERE le < now() - make_interval(days => ${CONSERVATION_TEXTE_JOURS}) AND (objet IS NOT NULL OR correspondant IS NOT NULL)`
  return r.count
}

/** Where to resume a mailbox: its latest stored mail, or null when none is
 *  stored. Never a date ahead of now: the mailbox would not be read until then. */
export async function dernierMail(boite: string): Promise<Date | null> {
  const [r] = await mpsPg()<{ le: Date | null }[]>`SELECT max(le) AS le FROM mail_flux WHERE boite = ${boite} AND le <= now()`
  return r?.le ?? null
}

export { boiteErreur }
