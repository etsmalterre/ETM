// Windows notifications (Web Push, Vincent 2026-12-09), the client side for
// every app: which kinds of notification this person switches on in this
// browser. The API sends (apps/api lib/web-push.ts, routes/push.ts mounted by
// each app with its catalog of kinds); the app's service worker shows them
// (Expe: public/push-sw.js). The dialog: components/push/DialogueNotifications.tsx.
//
// `base` is the app's mount of routes/push.ts (Expe: '/expe/push').

import { apiFetch } from '@/lib/api'

export interface TypePush {
  cle: string
  titre: string
  description: string
}

/** Why no kind can be switched on in this browser (null: they can). */
export type BlocagePush =
  /** No service worker or no Push API (old browser, plain http). */
  | 'non_supporte'
  /** The API has no VAPID keys. */
  | 'non_configure'
  /** The person refused, or the browser's settings block this site. */
  | 'bloque'

export interface EtatPush {
  blocage: BlocagePush | null
  cle: string | null
  types: TypePush[]
  /** The kinds on for this person in this browser. */
  actifs: string[]
}

interface ReponseEtat {
  cle: string | null
  types: TypePush[]
  actifs: string[]
  autre: boolean
}

export interface OptionsPush {
  /** The app's mount of routes/push.ts, e.g. '/expe/push'. */
  base: string
  /** Dev only: the push worker registered alone (production: the app's PWA worker imports it). */
  workerDev?: string
}

export function pushSupporte(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext &&
    'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

/** What the dialog shows, from what the browser and the API say. Pure. */
export function etatDe(a: {
  supporte: boolean
  permission: NotificationPermission
  /** The browser holds a subscription made with the API's current key. */
  abonne: boolean
  reponse: Pick<ReponseEtat, 'cle' | 'types' | 'actifs'> | null
}): EtatPush {
  const r = a.reponse
  const types = r?.types ?? []
  if (!a.supporte) return { blocage: 'non_supporte', cle: null, types, actifs: [] }
  if (!r?.cle) return { blocage: 'non_configure', cle: null, types, actifs: [] }
  if (a.permission === 'denied') return { blocage: 'bloque', cle: r.cle, types, actifs: [] }
  const vivant = a.abonne && a.permission === 'granted'
  return { blocage: null, cle: r.cle, types, actifs: vivant ? r.actifs : [] }
}

/** A VAPID key (base64url) as the Push API wants it. */
export function cleEnOctets(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  const brut = atob(b64)
  const out = new Uint8Array(new ArrayBuffer(brut.length))
  for (let i = 0; i < brut.length; i++) out[i] = brut.charCodeAt(i)
  return out
}

/** The kinds on after switching one. Pure. */
export function basculer(actifs: readonly string[], cle: string, on: boolean): string[] {
  return on ? [...new Set([...actifs, cle])] : actifs.filter((c) => c !== cle)
}

function memesOctets(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false
  const x = new Uint8Array(a)
  return x.length === b.length && x.every((v, i) => v === b[i])
}

async function abonnementActuel(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration()
  return reg ? reg.pushManager.getSubscription() : null
}

const avecEndpoint = (base: string, sub: PushSubscription | null) =>
  `${base}${sub ? `?endpoint=${encodeURIComponent(sub.endpoint)}` : ''}`

export async function lireEtatPush(o: OptionsPush): Promise<EtatPush> {
  if (!pushSupporte()) return etatDe({ supporte: false, permission: 'default', abonne: false, reponse: null })
  const sub = await abonnementActuel()
  const r = await apiFetch<ReponseEtat>(avecEndpoint(o.base, sub))
  return etatDe({
    supporte: true,
    permission: Notification.permission,
    abonne: !!sub && !!r.cle && memesOctets(sub.options.applicationServerKey, cleEnOctets(r.cle)),
    reponse: r,
  })
}

async function enregistrement(o: OptionsPush): Promise<ServiceWorkerRegistration> {
  if (import.meta.env.DEV && o.workerDev) await navigator.serviceWorker.register(o.workerDev)
  return await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Le service worker de l’application ne répond pas : actualisez la page.')), 15_000)),
  ])
}

/** Switch one kind on or off in this browser. On: the browser asks its
 *  permission the first time. Returns the new state. */
export async function basculerTypePush(o: OptionsPush, etat: EtatPush, cle: string, on: boolean): Promise<EtatPush> {
  if (!etat.cle) return etat
  const actifs = basculer(etat.actifs, cle, on)
  if (on) {
    const permission = await Notification.requestPermission()
    if (permission === 'denied') return { ...etat, blocage: 'bloque', actifs: [] }
    if (permission !== 'granted') return etat
  }
  let sub = await abonnementActuel()
  if (!on && !sub) return { ...etat, actifs }
  if (on) {
    const reg = await enregistrement(o)
    const octets = cleEnOctets(etat.cle)
    sub = await reg.pushManager.getSubscription()
    // Subscribed with another key (the server's keys changed): start again.
    if (sub && !memesOctets(sub.options.applicationServerKey, octets)) {
      await sub.unsubscribe()
      sub = null
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: octets })
  }
  const r = await apiFetch<{ actifs: string[] }>(`${o.base}/abonnement`, {
    method: 'PUT',
    body: JSON.stringify({ abonnement: sub!.toJSON(), types: actifs }),
  })
  // Nothing left on for anyone in this browser: drop its subscription.
  if (r.actifs.length === 0) {
    const reste = await apiFetch<ReponseEtat>(avecEndpoint(o.base, sub))
    if (!reste.autre) await sub!.unsubscribe()
  }
  return { ...etat, actifs: r.actifs }
}

export async function testerPush(o: OptionsPush): Promise<void> {
  const sub = await abonnementActuel()
  if (!sub) throw new Error('Aucune notification n’est activée sur ce navigateur.')
  await apiFetch(`${o.base}/test`, { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) })
}

/** The server's French reason of a failed call, else a generic one. */
export function messageErreurPush(err: unknown): string {
  const body = (err as { body?: { message?: unknown } } | null)?.body
  if (body && typeof body.message === 'string') return body.message
  if (err instanceof Error && !err.message.startsWith('API ')) return err.message
  return 'L’opération a échoué. Réessayez.'
}
