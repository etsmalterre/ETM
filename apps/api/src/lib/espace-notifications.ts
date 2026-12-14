// What a customer chooses to receive by e-mail from Malterre, set by the person themself in the espace client
// (« Mon compte › Notifications », Vincent 2026-12-14) — written by
//   PUT /api/site/espace/clients/:id/contacts/:idContact/notifications
// (routes/webservice-site.ts). These are the contact's own ticks that ETM already reads to pick the recipients of
// the mails it sends (Clients › Gestion › Contacts, « Reçoit »): order confirmations (`envoi_commande`), avis
// d'expédition (`envoi_bl`), invoices and avoirs (`envoi_facture`). Nothing new is sent: the next mail of that kind
// simply follows the person's choice. Mails that don't exist yet (a délai that moves, an order changed) are
// a feature of their own, to be decided; each one, once built, adds a tick here.
//
// Guards, before any write: the contact is one of THAT client's, visible, and has an ACTIVE espace client access
// (lib/espace-client-acces.ts): the portal names the person signed in, and only a person with a login sets their
// own ticks. Never touched here: `envoi_soumission`, `envoi_etude_coloris` (their recipient rules have fallbacks a
// customer could not see, `lib/etude-ligne-client.ts`), name, e-mail, phone, visibility — those stay the ADV's.
// Every change is journaled in the espace client's journal (`action = 'notifications'`).

import { conn, contactsErp, accesDuClient } from './espace-client-acces.js'
import { mpsPg } from './mps-pg.js'

export const NOTIFICATIONS = ['commandes', 'expeditions', 'factures'] as const
export type Notification = (typeof NOTIFICATIONS)[number]
export type Notifications = Record<Notification, boolean>

/** The contact column each choice is. */
const COLONNE: Record<Notification, 'envoi_commande' | 'envoi_bl' | 'envoi_facture'> = {
  commandes: 'envoi_commande',
  expeditions: 'envoi_bl',
  factures: 'envoi_facture',
}

export class RefusNotifications extends Error {
  constructor(public status: 404, message: string) { super(message) }
}

/** The journal's line for a change: « expéditions oui, factures non ». Pure. */
export function detailChangement(avant: Notifications, apres: Partial<Notifications>): string {
  return NOTIFICATIONS.filter((n) => apres[n] !== undefined && apres[n] !== avant[n])
    .map((n) => `${n} ${apres[n] ? 'oui' : 'non'}`)
    .join(', ')
}

async function lire(idContact: number): Promise<Notifications> {
  const [r] = await mpsPg()<{ envoi_commande: number | null; envoi_bl: number | null; envoi_facture: number | null }[]>`
    SELECT envoi_commande, envoi_bl, envoi_facture FROM contact WHERE idcontact = ${idContact}`
  return { commandes: Number(r?.envoi_commande) === 1, expeditions: Number(r?.envoi_bl) === 1, factures: Number(r?.envoi_facture) === 1 }
}

async function verifier(idClient: number, idContact: number): Promise<void> {
  const c = (await contactsErp([idContact])).get(idContact)
  if (!c || c.IDclient !== idClient || !c.visible) throw new RefusNotifications(404, 'Contact introuvable.')
  const acces = (await accesDuClient(idClient)).find((a) => a.idcontact === idContact)
  if (!acces?.actif) throw new RefusNotifications(404, 'Contact introuvable.')
}

/** The person's choices, as ETM will apply them to the next mail. */
export async function notificationsContact(idClient: number, idContact: number): Promise<Notifications> {
  await verifier(idClient, idContact)
  return lire(idContact)
}

/** Sets the choices given (the others are kept), journals what changed, returns them all. */
export async function changerNotifications(
  idClient: number, idContact: number, choix: Partial<Notifications>, par: string,
): Promise<Notifications> {
  await verifier(idClient, idContact)
  const avant = await lire(idContact)
  const detail = detailChangement(avant, choix)
  if (!detail) return avant
  const sql = mpsPg()
  for (const n of NOTIFICATIONS) {
    if (choix[n] === undefined || choix[n] === avant[n]) continue
    await sql`UPDATE contact SET ${sql(COLONNE[n])} = ${choix[n] ? 1 : 0} WHERE idcontact = ${idContact}`
  }
  const s = await conn()
  await s`
    INSERT INTO journal (idcontact, idclient, action, par, detail)
    VALUES (${idContact}, ${idClient}, 'notifications', ${par.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Espace client'}, ${detail})`
  return lire(idContact)
}
