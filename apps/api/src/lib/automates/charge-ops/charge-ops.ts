// Tâche planifiée « Charge opérationnelle » (an automate entry of nature 'tache', catalog.ts): the hourly collector behind the console
// section of the same name (lib/charge-ops/, PG `mail_flux` and
// `activite_jour`, migration 0100).
//
// Every hour, for each followed mailbox (lib/charge-ops/boites.ts): the new
// mails (headers only, read-only), then what left the inbox since the last
// pass. Once per Paris day (the first pass after midnight, and the first after
// a restart: both are idempotent): the day's writes aggregated from the
// journal, then the journal's one-year purge.
//
// An automate rather than a timer of its own: the engine brings the lock, the
// production-only tick, the off switch, the trace of each pass and « Lancer
// maintenant ». The catch-up needs no state: each mailbox resumes from its
// latest stored mail, the aggregate from its latest day.
//
// It writes its own tables only, and deletes journal rows and Tricobot
// chatbot conversations past their year.
// Essai reads and counts, writes and deletes nothing.

import { agregerActivite, agregerPuisPurger } from '../../charge-ops/activite.js'
import { BOITES_CHARGE } from '../../charge-ops/boites.js'
import { boiteErreur, dernierMail, marquerPrepares, passeArchives, purgerTextes, releverBoite } from '../../charge-ops/mails.js'
import { fenetresMois, jourDe } from '../../charge-ops/regles.js'
import { purgerFils } from '../../tricobot-conversation/historique.js'
import type { Issue } from '../catalog.js'

export const SLUG = 'charge-ops'
export const VERSION = 1
export const VERSIONS = [
  {
    version: 1,
    date: '2026-12-05',
    note: 'Première version : relève chaque heure les mails reçus, envoyés et archivés de quatre boîtes, sans leur contenu, et chaque nuit les écritures de la veille par compte et par écran.',
  },
] as const

/** A mailbox resumes this far before its latest stored mail: a mail delivered
 *  late carries an older date. Ids already stored are not read again. */
const RECOUVREMENT_MS = 24 * 3_600_000

/** A mailbox with nothing stored starts here; the history before is the
 *  reprise script's (scripts/charge-ops-reprise.ts). */
const PREMIER_RELEVE_MS = 7 * 24 * 3_600_000

/** The Paris day whose aggregate + purge ran in this process. */
let jourNuit: string | null = null

export async function executer(mode: 'essai' | 'actif', resultat: Record<string, unknown>): Promise<Issue> {
  const ecrire = mode === 'actif'
  const maintenant = new Date()
  const boites: Record<string, unknown> = {}
  const erreurs: string[] = []
  let nouveaux = 0
  let archives = 0
  resultat.boites = boites
  for (const boite of BOITES_CHARGE) {
    try {
      const dernier = await dernierMail(boite)
      const depuis = dernier ? dernier.getTime() - RECOUVREMENT_MS : maintenant.getTime() - PREMIER_RELEVE_MS
      let lus = 0
      // After a long stop, month by month like the reprise.
      for (const f of fenetresMois(depuis, maintenant.getTime())) {
        const fin = f.fin >= maintenant.getTime() ? null : f.fin
        lus += (await releverBoite(boite, f.debut, fin, { vuLe: maintenant, ecrire })).ecrits
      }
      const a = await passeArchives(boite, { maintenant, ecrire })
      boites[boite] = { nouveaux: lus, archives: a.archives, revenus: a.revenus, enAttente: a.enAttente }
      nouveaux += lus
      archives += a.archives
    } catch (err) {
      boites[boite] = `erreur : ${boiteErreur(boite, err)}`
      erreurs.push(boite)
    }
  }
  if (ecrire) resultat.prepares = await marquerPrepares()

  // The nightly part. A failure here is reported, and tried again next hour.
  const jour = jourDe(maintenant.getTime())
  let nuit = ''
  if (jourNuit !== jour) {
    try {
      if (ecrire) {
        const { agregat, purgees } = await agregerPuisPurger()
        resultat.activite = { ...agregat, purgees }
        // Subjects and correspondents past their year (the rows stay).
        resultat.textesEffaces = await purgerTextes()
        // The Tricobot chatbot's conversations past their year.
        resultat.conversationsTricobotEffacees = await purgerFils()
        nuit = agregat.debut ? ` Écritures agrégées du ${agregat.debut} au ${agregat.fin}.` : ''
        jourNuit = jour
      } else {
        resultat.activite = await agregerActivite({ ecrire: false })
      }
    } catch (err) {
      resultat.activite = `erreur : ${err instanceof Error ? err.message : String(err)}`
      erreurs.push('écritures')
    }
  }

  const compte = `${nouveaux} mail(s) relevé(s), ${archives} sorti(s) de la boîte de réception.`
  if (erreurs.length) return { statut: 'erreur', resume: `${compte} Non relevé : ${erreurs.join(', ')}.` }
  if (!ecrire) return { statut: 'simule', resume: `${compte} Rien n’est écrit (essai).`, empreinte: JSON.stringify(boites) }
  // A quiet hour is not worth a kept run (execution.ts aGarder).
  return nouveaux || archives || nuit ? { statut: 'applique', resume: `${compte}${nuit}` } : { statut: 'inchange', resume: 'Aucun mail nouveau, aucun mail archivé.' }
}
