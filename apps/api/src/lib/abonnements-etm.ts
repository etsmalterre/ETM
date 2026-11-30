// Notification subscriptions that exist in ETM only — next to the legacy
// catalog (`abonnement_notif`, shared with WinDev) in the same « Liste des
// abonnements » dialog and the same Notifications widget.
//
// Why not a row in `abonnement_notif` (decision 2026-09-28): WinDev would list
// a subscription it can never fill, and adding a row to that HFSQL table is a
// file-copy deploy on the shared server. An ETM-only subscription is stored
// here, per user, like the hidden cards (notification-hidden.json).
//
// Ids live far above the legacy catalog's (small autoincrements) so the two
// never collide in the widget, which keys everything by abonnement id.
//
// ⚠️ TODO migration: move to PostgreSQL with the other JSON stores.

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PermissionKey } from './permission-keys.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FILE_PATH = path.resolve(__dirname, '../../data/abonnements-etm.json')

/** Agent Superviseur — the points of its morning report, to handle. */
export const ABONNEMENT_SUPERVISEUR = 100001
/** Agent Factures Ennoblisseur — the dyers' invoices with a gap, to handle (LIVA #1255). */
export const ABONNEMENT_FACTURES_SST = 100002
// The red families (Vincent 2026-11-18): a task = something red on a list, someone at Malterre must
// act now. A person subscribes to the families that are theirs (the sales administrator: client
// orders) and gets one task per red item: the list's own rule, read by lib/taches/sources.ts.
export const ABONNEMENT_COMMANDES_CLIENT = 100003
/** Sous-traitants › Ennoblissement AND Tricotage: one subscription since 2026-11-30 (Vincent: one list
 *  of subscriptions, short). It kept the id of the former « Ennoblissement à traiter ». */
export const ABONNEMENT_COMMANDES_SST = 100004
/** The former « Tricotage à traiter », merged into ABONNEMENT_COMMANDES_SST: a stored 100005 is read as it. */
const ABONNEMENT_TRICOTAGE_FUSIONNE = 100005
export const ABONNEMENT_SUIVI_LOTS = 100006
export const ABONNEMENT_COMMANDES_FIL = 100007
/** Every task left red more than 2 working days, whoever it belongs to (lib/taches/registre.ts). */
export const ABONNEMENT_RETARD = 100008
/** Not a subscription: the id the reminders of lib/rappels.ts wear in the feed (keys, icon, filter).
 *  A reminder reaches the person it is for, with nothing to tick. */
export const ID_RAPPELS = 100009
/** Finis › Études coloris: an étude whose relance is due (lib/etude-etape.ts). */
export const ABONNEMENT_ETUDES_COLORIS = 100010

export interface AbonnementEtm {
  id: number
  nom: string
  description: string
  /** Mapped to an icon by the widget (iconFor). */
  icone: string
  /** Offered only to users holding it — its sub-permission of
   *  `dashboard_notifications` (lib/permission-keys.ts). */
  permission: PermissionKey
}

// Descriptions: one short line, the actions only (Vincent 2026-11-30).
// The order of the « Liste des abonnements » dialog (Vincent 2026-11-30): the red families, then the
// two agents' families (Superviseur, Factures), whose cards are the only place their points are handled.
export const ABONNEMENTS_ETM: readonly AbonnementEtm[] = [
  {
    id: ABONNEMENT_COMMANDES_CLIENT,
    nom: 'Commandes clients à traiter',
    description: 'À préparer, à lancer, à expédier, délai à donner.',
    icone: 'commande_client',
    permission: 'dashboard_notif_commandes_client',
  },
  {
    id: ABONNEMENT_COMMANDES_SST,
    nom: 'Commandes sous-traitants à traiter',
    description: 'Ennoblissement et tricotage : bon à envoyer, délai à relancer ou dépassé.',
    icone: 'commande_sst',
    permission: 'dashboard_notif_ennoblissement',
  },
  {
    id: ABONNEMENT_ETUDES_COLORIS,
    nom: 'Études coloris à traiter',
    description: 'Client ou laboratoire à relancer.',
    icone: 'etude_coloris',
    permission: 'dashboard_notif_etudes_coloris',
  },
  {
    id: ABONNEMENT_SUIVI_LOTS,
    nom: 'Suivi lots à traiter',
    description: 'Contrôle à faire, ennoblisseur ou client à relancer.',
    icone: 'lot',
    permission: 'dashboard_notif_suivi_lots',
  },
  {
    id: ABONNEMENT_COMMANDES_FIL,
    nom: 'Commandes de fil à traiter',
    description: 'Fournisseur à relancer, certificat ou facture manquant.',
    icone: 'commande_fil',
    permission: 'dashboard_notif_commandes_fil_rouges',
  },
  {
    id: ABONNEMENT_RETARD,
    nom: 'Tâches en retard (plus de 2 jours ouvrés)',
    description: 'Toute tâche rouge depuis plus de 2 jours ouvrés, chez tout le monde.',
    icone: 'retard',
    permission: 'dashboard_notif_retard',
  },
  {
    id: ABONNEMENT_SUPERVISEUR,
    nom: 'Superviseur — points à traiter',
    description: 'Les points du contrôle du matin.',
    icone: 'superviseur',
    // Also lets the widget's « Traité » / « Fausse alerte » through
    // (routes/agents-ia.ts traiteurPoints), without the Agents IA scoring right.
    permission: 'dashboard_notif_superviseur',
  },
  {
    id: ABONNEMENT_FACTURES_SST,
    nom: 'Factures sous-traitants — écarts',
    description: 'Les factures d’ennoblisseurs avec un écart.',
    icone: 'facture_sst',
    permission: 'dashboard_notif_factures_sst',
  },
]

export const estAbonnementEtm = (id: number) => ABONNEMENTS_ETM.some((a) => a.id === id)

type Fichier = Record<string, number[]>

async function lire(): Promise<Fichier> {
  try {
    const f = JSON.parse(await fs.readFile(FILE_PATH, 'utf8')) as Fichier
    // « Tricotage à traiter » became part of « Commandes sous-traitants à traiter » (2026-11-30).
    for (const [user, ids] of Object.entries(f)) {
      if (ids.includes(ABONNEMENT_TRICOTAGE_FUSIONNE)) {
        f[user] = [...new Set(ids.map((id) => (id === ABONNEMENT_TRICOTAGE_FUSIONNE ? ABONNEMENT_COMMANDES_SST : id)))]
      }
    }
    return f
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw err
  }
}

let queue: Promise<unknown> = Promise.resolve()
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn)
  queue = next.catch(() => undefined)
  return next
}

/** Who is subscribed to what: abonnement id → user ids (the names printed on a late task). */
export async function abonnesEtm(): Promise<Map<number, number[]>> {
  const out = new Map<number, number[]>()
  for (const [user, ids] of Object.entries(await lire())) {
    for (const id of ids.filter(estAbonnementEtm)) out.set(id, [...(out.get(id) ?? []), Number(user)])
  }
  return out
}

/** The ETM-only subscriptions of one user. */
export async function getUserAbonnementsEtm(userId: number): Promise<number[]> {
  return ((await lire())[String(userId)] ?? []).filter(estAbonnementEtm)
}

/** Replace the ETM-only subscriptions of one user among `offerts` (the ones
 *  they can see); those they cannot see are kept untouched. */
export function setUserAbonnementsEtm(userId: number, voulus: readonly number[], offerts: readonly number[]): Promise<number[]> {
  return exclusive(async () => {
    const f = await lire()
    const avant = (f[String(userId)] ?? []).filter(estAbonnementEtm)
    const apres = [...new Set([
      ...avant.filter((id) => !offerts.includes(id)),
      ...voulus.filter((id) => offerts.includes(id)),
    ])].sort((a, b) => a - b)
    if (apres.length) f[String(userId)] = apres
    else delete f[String(userId)]
    await fs.mkdir(path.dirname(FILE_PATH), { recursive: true })
    const tmp = `${FILE_PATH}.${process.pid}.tmp`
    await fs.writeFile(tmp, JSON.stringify(f, null, 1), 'utf8')
    await fs.rename(tmp, FILE_PATH)
    return apres
  })
}
