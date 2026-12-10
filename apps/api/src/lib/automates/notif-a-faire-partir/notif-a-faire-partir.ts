// Tâche planifiée « Notifications À faire partir » (Expe, Vincent 2026-12-09; an
// automate entry of nature 'tache', catalog.ts): every
// minute, what is new in Expe's « À faire partir » (lib/expe-transport.ts
// listerAFairePartir: the avis, avis divers and bons de transfert ETM made
// that no transport carries) becomes a Windows notification (lib/web-push.ts)
// to the members of Expe who opted in a browser.
//
// Why a notification and no colour: a document arriving is no action due
// (Laetitia often waits for several avis before making a transport), so the
// screen shows no red nor amber for it (the Malterre rule). She asked to know
// when one arrives, without watching the screen.
//
// Rules:
//   - One notification per document, never two: the dated fact
//     `push_notifie` (app 'expe', subject 'avis:12561'), claimed before the
//     send. A document that leaves the list (a transport made) and comes back
//     (« Défaire ») is not notified again.
//   - The first run notifies nothing: it records every document already
//     there (primed, `envoye` false) and the subject `amorce:a-faire-partir`.
//   - Grouped by recipient: the documents of one destinataire notified today
//     and still waiting make ONE notification, its tag replaced by the next
//     (« 3 nouveaux avis pour Gant Maille »), a tag per tab.
//   - Who: every opted-in browser of a member of Expe who may open the tab
//     (`screen_a_faire_partir`, the tab not hidden; an admin always). No key
//     of its own.
//   - The click opens Expe on the tab (Expéditions or Transferts).
//
// Essai: computes what it would send, records and sends nothing.

import type { Issue } from '../catalog.js'
import { listerAFairePartir, type DocumentAFairePartir, type TypeDoc } from '../../expe-transport.js'
import {
  abonnements, clePubliquePush, envoyerPush, marquerNotifies, notifies,
  type AbonnementPush, type BilanEnvoi, type MessagePush, type TypePush,
} from '../../web-push.js'
import { expeUserCanOpenScreen } from '../../permissions-expe.js'
import { membres } from '../../utilisateur-apps.js'
import { mpsPg } from '../../mps-pg.js'

export const SLUG = 'notif-a-faire-partir'
export const VERSION = 1
export const VERSIONS = [
  {
    version: 1,
    date: '2026-12-09',
    note: 'Première version : une notification Windows par nouveau document de « À faire partir », regroupée par destinataire, aux membres d’Expe qui l’ont activée.',
  },
] as const

export const SUJET_AMORCE = 'amorce:a-faire-partir'

/** Its card in Expe's « Notifications Windows » (switched on per browser). */
export const TYPE_A_FAIRE_PARTIR: TypePush = {
  cle: 'a_faire_partir',
  titre: 'À faire partir',
  description: 'Un avis, un avis divers ou un bon de transfert arrive dans À faire partir.',
}

/** The tabs of « À faire partir » this person may open. */
export async function famillesVisibles(idutilisateur: number, admin: boolean): Promise<Famille[]> {
  const out: Famille[] = []
  for (const famille of ['expeditions', 'transferts'] as const) {
    if (await expeUserCanOpenScreen(idutilisateur, admin, '/a-faire-partir', `/a-faire-partir/${famille}`)) out.push(famille)
  }
  return out
}

export type Famille = 'expeditions' | 'transferts'

/** The tab of « À faire partir » a document shows in. */
export const familleDe = (type: TypeDoc): Famille => (type === 'bon_transfert' ? 'transferts' : 'expeditions')

export const sujetDe = (d: Pick<DocumentAFairePartir, 'type' | 'id'>): string => `${d.type}:${d.id}`

export type DocNotifie = Pick<DocumentAFairePartir, 'type' | 'id' | 'destinataire' | 'commande_numero'>

export interface Groupe {
  famille: Famille
  destinataire: string
  /** Every document of the group, the new ones and those notified earlier today. */
  docs: DocNotifie[]
}

/** The groups to notify: one per tab and destinataire holding a new document,
 *  with the documents of the same tab and destinataire already notified today
 *  (still waiting), so the replacing notification counts them all. */
export function regrouper(nouveaux: readonly DocNotifie[], dejaDuJour: readonly DocNotifie[]): Groupe[] {
  const groupes = new Map<string, Groupe>()
  const cle = (d: DocNotifie) => `${familleDe(d.type)}\u0000${d.destinataire}`
  for (const d of nouveaux) {
    const k = cle(d)
    const g = groupes.get(k) ?? { famille: familleDe(d.type), destinataire: d.destinataire, docs: [] }
    g.docs.push(d)
    groupes.set(k, g)
  }
  for (const d of dejaDuJour) groupes.get(cle(d))?.docs.push(d)
  for (const g of groupes.values()) g.docs.sort((a, b) => a.type.localeCompare(b.type) || a.id - b.id)
  return [...groupes.values()]
}

const LIBELLE: Record<TypeDoc, string> = { avis: 'Avis', avis_divers: 'Avis divers', bon_transfert: 'Bon', echantillons: 'Échantillons' }

/** What one group's notification says. */
export function messageDe(g: Groupe): MessagePush {
  const n = g.docs.length
  const pour = g.destinataire ? ` pour ${g.destinataire}` : ''
  let titre: string
  if (g.famille === 'transferts') titre = n === 1 ? `Nouveau bon${pour}` : `${n} nouveaux bons${pour}`
  else if (g.docs.every((d) => d.type === 'echantillons')) titre = `Échantillons à envoyer${pour}`
  else if (n === 1) titre = g.docs[0].type === 'avis_divers' ? `Nouvel avis divers${pour}` : `Nouvel avis${pour}`
  else titre = `${n} nouveaux avis${pour}`

  const parType: string[] = []
  for (const type of ['avis', 'avis_divers', 'bon_transfert', 'echantillons'] as const) {
    const ids = g.docs.filter((d) => d.type === type).map((d) => d.id)
    if (ids.length) parType.push(`${LIBELLE[type]} N° ${ids.join(', ')}`)
  }
  const commande = n === 1 && g.docs[0].commande_numero ? ` (commande ${g.docs[0].commande_numero})` : ''
  const onglet = g.famille === 'transferts' ? 'Transferts' : 'Expéditions'
  return {
    titre,
    corps: `${parType.join(' · ')}${commande}\nÀ faire partir › ${onglet}`,
    tag: `a-faire-partir:${g.famille}:${g.destinataire}`,
    url: `/a-faire-partir/${g.famille}`,
    icone: '/icons/expe-192.png',
  }
}

/** The browsers where « À faire partir » is on, of the people who may open each tab. */
async function destinataires(): Promise<Record<Famille, AbonnementPush[]>> {
  const tous = await abonnements('expe', { type: TYPE_A_FAIRE_PARTIR.cle })
  const out: Record<Famille, AbonnementPush[]> = { expeditions: [], transferts: [] }
  if (tous.length === 0) return out
  const ids = [...new Set(tous.map((a) => a.idutilisateur))]
  const comptes = await mpsPg()<{ id: string; est_admin: boolean; actif: boolean }[]>`
    SELECT idutilisateur AS id, est_admin, actif FROM utilisateur WHERE idutilisateur IN ${mpsPg()(ids)}`
  const parId = new Map(comptes.map((c) => [Number(c.id), c]))
  const membresExpe = await membres('expe')
  for (const id of ids) {
    const c = parId.get(id)
    if (!c || !c.actif) continue
    const admin = c.est_admin
    // Membership unknown (no table): the admins only, as lib/expe-acces.ts.
    if (!(membresExpe ? membresExpe.has(id) || admin : admin)) continue
    const siens = tous.filter((a) => a.idutilisateur === id)
    for (const famille of await famillesVisibles(id, admin)) out[famille].push(...siens)
  }
  return out
}

export async function executer(mode: 'essai' | 'actif', resultat: Record<string, unknown>): Promise<Issue> {
  const docs = await listerAFairePartir()
  const deja = await notifies('expe', [SUJET_AMORCE, ...docs.map(sujetDe)])

  // First run: what is already there is the stock, not news.
  if (!deja.has(SUJET_AMORCE)) {
    resultat.amorce = docs.length
    if (mode === 'essai') return { statut: 'simule', resume: `Premier passage : ${docs.length} document(s) déjà là seraient notés sans notification (essai).`, empreinte: 'amorce' }
    await marquerNotifies('expe', docs.map(sujetDe), false)
    await marquerNotifies('expe', [SUJET_AMORCE], false)
    return { statut: 'applique', resume: `Premier passage : ${docs.length} document(s) déjà là, notés sans notification.` }
  }

  const nouveaux = docs.filter((d) => !deja.has(sujetDe(d)))
  if (nouveaux.length === 0) return { statut: 'inchange', resume: 'Rien de nouveau dans À faire partir.' }

  const cibles = await destinataires()
  const sansPush = !clePubliquePush()
  const sujets = nouveaux.map(sujetDe)
  resultat.nouveaux = sujets

  if (mode === 'essai') {
    const groupes = regrouper(nouveaux, [])
    resultat.messages = groupes.map((g) => ({ ...messageDe(g), navigateurs: cibles[g.famille].length }))
    return {
      statut: 'simule',
      resume: `${nouveaux.length} nouveau(x) document(s), ${groupes.length} notification(s) prête(s), rien envoyé (essai).`,
      empreinte: sujets.join(','),
    }
  }

  // Claim before sending: a document recorded by another pass is not ours.
  // Recorded as sent only when someone can receive it.
  const sujetsNouveaux = new Set<string>()
  for (const famille of ['expeditions', 'transferts'] as const) {
    const siens = nouveaux.filter((d) => familleDe(d.type) === famille).map(sujetDe)
    const envoye = !sansPush && cibles[famille].length > 0
    for (const s of await marquerNotifies('expe', siens, envoye)) if (envoye) sujetsNouveaux.add(s)
  }
  const aEnvoyer = nouveaux.filter((d) => sujetsNouveaux.has(sujetDe(d)))
  if (aEnvoyer.length === 0) {
    return {
      statut: 'applique',
      resume: `${nouveaux.length} nouveau(x) document(s), notés sans notification : ${sansPush ? 'les notifications ne sont pas configurées sur le serveur' : 'personne ne les a activées'}.`,
    }
  }

  const dejaDuJour = docs.filter((d) => {
    const n = deja.get(sujetDe(d))
    return n?.envoye && n.duJour
  })
  const groupes = regrouper(aEnvoyer, dejaDuJour)
  const bilan: BilanEnvoi = { envoyes: 0, retires: 0, erreurs: [] }
  const envoyes: unknown[] = []
  for (const g of groupes) {
    const m = messageDe(g)
    const b = await envoyerPush('expe', cibles[g.famille], m)
    bilan.envoyes += b.envoyes
    bilan.retires += b.retires
    bilan.erreurs.push(...b.erreurs)
    envoyes.push({ ...m, envoyes: b.envoyes, retires: b.retires, erreurs: b.erreurs })
  }
  resultat.messages = envoyes
  const retires = bilan.retires ? `, ${bilan.retires} navigateur(s) qui ne les reçoivent plus retiré(s)` : ''
  const resume = `${aEnvoyer.length} nouveau(x) document(s) : ${groupes.length} notification(s), ${bilan.envoyes} envoi(s)${retires}.`
  if (bilan.erreurs.length && bilan.envoyes === 0) return { statut: 'erreur', resume: `${resume} Erreur : ${bilan.erreurs[0]}` }
  return { statut: 'applique', resume }
}
