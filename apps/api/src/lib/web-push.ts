// Web Push: a Windows (or any desktop) notification sent BY THE API to the
// browsers a person opted in, even with the app closed, as long as Chrome or
// Edge runs. A brick of the API for every app (Vincent 2026-12-09); Expe is
// its first client (lib/automates/notif-a-faire-partir).
//
// The standard VAPID protocol (npm `web-push`): the app's service worker
// subscribes with the public key, the browser gives an endpoint at its push
// service (Google's for Chrome, Microsoft's for Edge), the API posts the
// encrypted payload there. Table `push_abonnement` (migration 0109): one row
// per browser and app, the person who opted in it last, and the kinds of
// notification switched on there (`types`: each app's catalog, given to
// routes/push.ts; a browser with none left is deleted). An endpoint the push
// service answers 404 / 410 to is gone (the person cleared it, the browser
// dropped it): its row is deleted at that send.
//
// Keys: WEB_PUSH_PUBLIC_KEY / WEB_PUSH_PRIVATE_KEY in the API's env, never
// committed (`npx web-push generate-vapid-keys`), WEB_PUSH_SUBJECT optional
// (a mailto: or https: URL the push services may use to reach us). Without the
// keys the brick says « non configuré » and sends nothing. Changing the keys
// strands every subscription: each browser must opt in again.
//
// The payload is the contract with the apps' service worker (Expe:
// public/push-sw.js): { titre, corps, tag?, url?, icone? }. A notification with
// the tag of one still shown replaces it (and pops again).

import webpush from 'web-push'
import { z } from 'zod'
import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'

export type AppPush = 'etm' | 'trm' | 'expe'

export interface ClesVapid {
  publique: string
  privee: string
  sujet: string
}

export function clesVapid(env: NodeJS.ProcessEnv = process.env): ClesVapid | null {
  const publique = env.WEB_PUSH_PUBLIC_KEY?.trim()
  const privee = env.WEB_PUSH_PRIVATE_KEY?.trim()
  if (!publique || !privee) return null
  return { publique, privee, sujet: env.WEB_PUSH_SUBJECT?.trim() || 'https://www.etsmalterre.com' }
}

/** The public key the browsers subscribe with (null: push not configured). */
export function clePubliquePush(): string | null {
  return clesVapid()?.publique ?? null
}

/** What a browser hands over (PushSubscription.toJSON()). */
export interface AbonnementNavigateur {
  endpoint: string
  p256dh: string
  auth: string
}

const schemaAbonnement = z.object({
  endpoint: z.string().url().max(2000).refine((u) => u.startsWith('https://'), 'https only'),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
})

export function lireAbonnement(body: unknown): AbonnementNavigateur | null {
  const r = schemaAbonnement.safeParse(body)
  return r.success ? { endpoint: r.data.endpoint, p256dh: r.data.keys.p256dh, auth: r.data.keys.auth } : null
}

export interface AbonnementPush extends AbonnementNavigateur {
  id: number
  idutilisateur: number
}

/** A kind of notification a person switches on or off, one card of the dialog. */
export interface TypePush {
  /** Stored in push_abonnement.types, never renamed. */
  cle: string
  titre: string
  description: string
}

/** The kinds switched on for this browser and person. None: the browser is
 *  forgotten. A browser carries one subscription per app: whoever switches a
 *  kind on there last receives its notifications. */
export async function abonner(
  app: AppPush, idutilisateur: number, a: AbonnementNavigateur, navigateur: string, types: readonly string[], sql: Sql = mpsPg(),
): Promise<void> {
  if (types.length === 0) {
    await desabonner(app, idutilisateur, a.endpoint, sql)
    return
  }
  await sql`
    INSERT INTO push_abonnement (app, idutilisateur, endpoint, p256dh, auth, navigateur, types)
    VALUES (${app}, ${idutilisateur}, ${a.endpoint}, ${a.p256dh}, ${a.auth}, ${navigateur.slice(0, 300)}, ${sql.array(types as string[])})
    ON CONFLICT (app, endpoint) DO UPDATE
      SET idutilisateur = EXCLUDED.idutilisateur, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
          navigateur = EXCLUDED.navigateur, types = EXCLUDED.types, cree_le = CASE
            WHEN push_abonnement.idutilisateur = EXCLUDED.idutilisateur THEN push_abonnement.cree_le ELSE now() END`
}

/** Opt this browser out, for this person only (another one's opt-in stays). */
export async function desabonner(app: AppPush, idutilisateur: number, endpoint: string, sql: Sql = mpsPg()): Promise<void> {
  await sql`DELETE FROM push_abonnement WHERE app = ${app} AND endpoint = ${endpoint} AND idutilisateur = ${idutilisateur}`
}

/** Who this browser's notifications go to and which kinds (null: nobody, the
 *  API does not know it). */
export async function titulaire(app: AppPush, endpoint: string, sql: Sql = mpsPg()): Promise<{ idutilisateur: number; types: string[] } | null> {
  const [r] = await sql<{ idutilisateur: string; types: string[] }[]>`
    SELECT idutilisateur, types FROM push_abonnement WHERE app = ${app} AND endpoint = ${endpoint}`
  return r ? { idutilisateur: Number(r.idutilisateur), types: r.types } : null
}

/** The subscriptions of an app: some people's, those with a kind switched on. */
export async function abonnements(
  app: AppPush, f: { idsUtilisateurs?: readonly number[]; type?: string } = {}, sql: Sql = mpsPg(),
): Promise<AbonnementPush[]> {
  const ids = f.idsUtilisateurs
  if (ids && ids.length === 0) return []
  const rows = await sql<{ id: string; idutilisateur: string; endpoint: string; p256dh: string; auth: string }[]>`
    SELECT id, idutilisateur, endpoint, p256dh, auth FROM push_abonnement
     WHERE app = ${app} ${ids ? sql`AND idutilisateur IN ${sql(ids as number[])}` : sql``}
       ${f.type ? sql`AND ${f.type} = ANY (types)` : sql``}
     ORDER BY id`
  return rows.map((r) => ({ id: Number(r.id), idutilisateur: Number(r.idutilisateur), endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth }))
}

/** What a notification says, the service worker's contract. */
export interface MessagePush {
  titre: string
  corps: string
  /** Same tag as a notification still shown: replaces it. */
  tag?: string
  /** Opened (or brought forward) on a click, a path of the app. */
  url?: string
  icone?: string
}

export interface BilanEnvoi {
  envoyes: number
  /** Subscriptions the push service no longer knows: deleted. */
  retires: number
  erreurs: string[]
}

/** The push service forgot this endpoint: the browser will never get it again. */
export function abonnementPerdu(statusCode: number | undefined): boolean {
  return statusCode === 404 || statusCode === 410
}

/** Send one message to subscriptions. Never throws for a failed endpoint: each
 *  one is reported, a lost one deleted. Throws when push is not configured. */
export async function envoyerPush(app: AppPush, cibles: readonly AbonnementPush[], m: MessagePush, sql: Sql = mpsPg()): Promise<BilanEnvoi> {
  const cles = clesVapid()
  if (!cles) throw new PushNonConfigure()
  const bilan: BilanEnvoi = { envoyes: 0, retires: 0, erreurs: [] }
  const payload = JSON.stringify(m)
  for (const a of cibles) {
    try {
      await webpush.sendNotification(
        { endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } },
        payload,
        // A day: a PC switched off over the night still gets it in the morning.
        { TTL: 24 * 3600, vapidDetails: { subject: cles.sujet, publicKey: cles.publique, privateKey: cles.privee } },
      )
      bilan.envoyes++
      await sql`UPDATE push_abonnement SET dernier_envoi_le = now() WHERE id = ${a.id}`
    } catch (err) {
      const statusCode = (err as { statusCode?: number }).statusCode
      if (abonnementPerdu(statusCode)) {
        bilan.retires++
        await sql`DELETE FROM push_abonnement WHERE id = ${a.id} AND app = ${app}`
      } else {
        bilan.erreurs.push(`${statusCode ?? ''} ${err instanceof Error ? err.message : String(err)}`.trim())
      }
    }
  }
  return bilan
}

export class PushNonConfigure extends Error {
  constructor() {
    super('Notifications non configurées sur le serveur (clés WEB_PUSH_PUBLIC_KEY / WEB_PUSH_PRIVATE_KEY absentes).')
  }
}

// ── What was notified (table push_notifie) ───────────────

/** The subjects of `sujets` already recorded, with whether they were sent and
 *  whether that was today (Paris). */
export async function notifies(
  app: AppPush, sujets: readonly string[], sql: Sql = mpsPg(),
): Promise<Map<string, { envoye: boolean; duJour: boolean }>> {
  if (sujets.length === 0) return new Map()
  const rows = await sql<{ sujet: string; envoye: boolean; du_jour: boolean }[]>`
    SELECT sujet, envoye,
           (notifie_le AT TIME ZONE 'Europe/Paris')::date = (now() AT TIME ZONE 'Europe/Paris')::date AS du_jour
      FROM push_notifie WHERE app = ${app} AND sujet IN ${sql(sujets as string[])}`
  return new Map(rows.map((r) => [r.sujet, { envoye: r.envoye, duJour: r.du_jour }]))
}

/** Record subjects as notified; returns those this call recorded (another pass
 *  that got there first keeps them: never two notifications). */
export async function marquerNotifies(app: AppPush, sujets: readonly string[], envoye: boolean, sql: Sql = mpsPg()): Promise<string[]> {
  if (sujets.length === 0) return []
  const rows = await sql<{ sujet: string }[]>`
    INSERT INTO push_notifie ${sql(sujets.map((sujet) => ({ app, sujet, envoye })))}
    ON CONFLICT (app, sujet) DO NOTHING
    RETURNING sujet`
  return rows.map((r) => r.sujet)
}
