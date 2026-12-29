// Automate « Vidéosurveillance » — arms the Reolink NVR motion push when the
// factory is closed, from the TRM atelier planning. Rules in regles.ts, NVR
// client in lib/reolink.ts, doctrine in screen_notes.md § 13 « Automates ».
//
// A run: read planning_bonnetier (one flat SELECT) and the factory's declared
// closures (lib/fermetures-usine.ts, v4) → NVR session: online
// channels + their push settings (the snapshot kept in the run) → target MD
// table → channels that differ → essai: report only; actif: SetPushV20 on those
// channels (scheduleEnable + the table of every detection a person left on;
// a detection switched off stays off — v3, `tablesCibles`), re-read and check.
// ⚠️ A channel whose push a person switched off (`enable` = 0, Reolink app) is
// never written — v2, regles.ts `coupeeALaMain`.

import { createHash } from 'node:crypto'
import { query } from '../../hfsql-auto.js'
import { parseDtParisMs } from '../../pointage-etat.js'
import { avecSession, canaux, ecrirePush, lirePush, plagesLisibles, ReolinkError, type PushCanal, type Session } from '../../reolink.js'
import { calculerCible, conforme, coupeeALaMain, detectionsActives, lundiParis, plagesJours, tableFixe, tablesCibles, type Cible, type Poste } from './regles.js'
import { periodesUsine } from '../../fermetures-usine.js'
import type { Issue } from '../catalog.js'

export const SLUG = 'videosurveillance'
export const VERSION = 4
export const VERSIONS = [
  {
    version: 1,
    date: '2026-09-28',
    note: 'Première version : notifications « mouvement » sur toutes les caméras quand aucune équipe de l’atelier TRM n’est planifiée (une heure de marge avant et après chaque équipe). Semaine sans planning → planning fixe du vendredi 18 h au lundi 5 h.',
  },
  {
    version: 2,
    date: '2026-09-29',
    note: 'Une caméra dont les notifications ont été coupées à la main (application Reolink) n’est plus réactivée : l’automate la laisse telle quelle et la signale, jusqu’à ce que quelqu’un rallume ses notifications.',
  },
  {
    version: 3,
    date: '2026-09-30',
    note: 'L’automate ne règle plus que les horaires. Les détections choisies dans l’application Reolink (mouvement, personne, véhicule, animal) sont respectées : une détection décochée n’est jamais rallumée, et toutes les détections cochées suivent le planning.',
  },
  {
    version: 4,
    date: '2026-12-29',
    note: 'Un jour où l’usine est déclarée fermée (console, Usine) est en alerte toute la journée, même dans une semaine sans planning. Une équipe planifiée ce jour-là garde ses heures, avec l’heure de marge.',
  },
] as const

const JOUR_MS = 86_400_000

const ymd = (iso: string) => iso.replace(/-/g, '')
const plusJours = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * JOUR_MS).toISOString().slice(0, 10)

/** The planned shifts from the day before this ISO week to the end of the week
 *  after next (the 168-hour horizon never runs past it). All rows count. */
export async function lirePlanning(nowMs: number): Promise<Poste[]> {
  const lundi = lundiParis(nowMs)
  const du = ymd(plusJours(lundi, -1))
  const au = ymd(plusJours(lundi, 21))
  const rows = await query<Record<string, unknown>>(
    `SELECT IDbonnetier, date_debut, date_fin FROM planning_bonnetier
     WHERE date_debut >= '${du}000000' AND date_debut < '${au}000000'`,
  )
  const postes: Poste[] = []
  for (const r of rows) {
    const d = parseDtParisMs(r.date_debut)
    const f = parseDtParisMs(r.date_fin)
    if (d !== null && f !== null && f > d) postes.push({ debutMs: d, finMs: f })
  }
  return postes.sort((a, b) => a.debutMs - b.debutMs)
}

interface VueCanal {
  canal: number
  nom: string
  enable: number
  scheduleEnable: number
  /** v3: the push ranges of each detection a person left on (MD, AI_PEOPLE…).
   *  v1/v2 runs carry `md` / `plages` / `autres` instead. */
  detections: Record<string, string[]>
  /** Push switched off by a person (or every detection unticked): left alone. */
  coupee: boolean
}

function vueCanal(canal: number, nom: string, push: PushCanal): VueCanal {
  const detections = Object.fromEntries(detectionsActives(push).map((evt) => [evt, plagesLisibles(push.schedule.table[evt])]))
  return { canal, nom, enable: push.enable, scheduleEnable: push.scheduleEnable, detections, coupee: coupeeALaMain(push) }
}

/** `fermee`: the declared closed days of the horizon as the screen prints them
 *  (« du 29/12 au 03/01 »), empty when there is none. */
const vueCible = (c: Cible) => ({ md: c.table, plages: plagesLisibles(c.table), semainesNonPlanifiees: c.semainesNonPlanifiees, joursFermes: c.joursFermes, fermee: plagesJours(c.joursFermes) })

const fmtLundi = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`

/** Read the NVR, bring every channel to `table`, record everything in `resultat`. */
async function appliquer(s: Session, table: string, mode: 'essai' | 'actif', resultat: Record<string, unknown>): Promise<{ changes: VueCanal[]; total: number; coupees: string[] }> {
  const liste = await canaux(s)
  if (!liste.length) throw new ReolinkError('NVR : aucune caméra en ligne.')
  const avant = await lirePush(s, liste.map((c) => c.canal))
  resultat.instantane = Object.fromEntries(avant)
  const aChanger = new Map<number, PushCanal>()
  for (const c of liste) {
    const push = avant.get(c.canal)!
    if (conforme(push, table)) continue
    aChanger.set(c.canal, { ...push, scheduleEnable: 1, schedule: { ...push.schedule, table: tablesCibles(push, table) } })
  }
  resultat.canaux = liste.map((c) => ({ ...vueCanal(c.canal, c.nom, avant.get(c.canal)!), change: aChanger.has(c.canal) }))
  if (mode === 'actif' && aChanger.size) {
    await ecrirePush(s, aChanger)
    const apres = await lirePush(s, [...aChanger.keys()])
    const rates = [...apres].filter(([, p]) => !conforme(p, table)).map(([canal]) => liste.find((c) => c.canal === canal)?.nom ?? canal)
    resultat.apres = Object.fromEntries(apres)
    if (rates.length) throw new ReolinkError(`NVR : écriture non prise en compte sur ${rates.join(', ')}.`)
  }
  return {
    changes: liste.filter((c) => aChanger.has(c.canal)).map((c) => vueCanal(c.canal, c.nom, avant.get(c.canal)!)),
    total: liste.length,
    coupees: liste.filter((c) => coupeeALaMain(avant.get(c.canal)!)).map((c) => c.nom),
  }
}

/** Every summary names the cameras switched off by hand, so one left off
 *  after the cleaning does not go unnoticed. */
const noteCoupees = (coupees: string[]) =>
  coupees.length ? ` Notifications coupées à la main, laissées telles quelles : ${coupees.join(', ')}.` : ''

export async function executer(mode: 'essai' | 'actif', resultat: Record<string, unknown>): Promise<Issue> {
  const now = Date.now()
  const [postes, fermetures] = await Promise.all([lirePlanning(now), periodesUsine()])
  resultat.planning = { postes: postes.map((p) => ({ debut: new Date(p.debutMs).toISOString(), fin: new Date(p.finMs).toISOString() })) }
  const cible = calculerCible(postes, now, fermetures)
  resultat.cible = vueCible(cible)
  const { changes, total, coupees } = await avecSession((s) => appliquer(s, cible.table, mode, resultat))
  const repli = (cible.joursFermes.length ? ` Usine déclarée fermée ${plagesJours(cible.joursFermes)}.` : '')
    + (cible.semainesNonPlanifiees.length
      ? ` Semaine du ${cible.semainesNonPlanifiees.map(fmtLundi).join(', du ')} sans planning : planning fixe.`
      : '')
  const empreinte = createHash('sha1').update(cible.table + changes.map((c) => c.canal).join(',')).digest('hex').slice(0, 12)
  const actives = total - coupees.length
  const aJour = actives === total ? `Les ${total} caméras sont déjà à jour.` : `${actives} caméra(s) sur ${total} déjà à jour.`
  if (!changes.length) return { statut: 'inchange', resume: `${aJour}${noteCoupees(coupees)}${repli}`, empreinte }
  const quoi = changes.length === total ? `les ${total} caméras` : `${changes.length} caméra(s) sur ${total}`
  const alertes = `Alertes : ${cible.table.includes('1') ? plagesLisibles(cible.table).join(', ') : 'aucune'}.`
  return mode === 'actif'
    ? { statut: 'applique', resume: `Planning mis à jour sur ${quoi}. ${alertes}${noteCoupees(coupees)}${repli}` }
    : { statut: 'simule', resume: `Changerait ${quoi}. ${alertes}${noteCoupees(coupees)}${repli}`, empreinte }
}

/** Leaving « actif »: the fixed schedule back once — a computed week left on
 *  the NVR would repeat every week, wrong. */
export async function remettreFixe(resultat: Record<string, unknown>): Promise<Issue> {
  const table = tableFixe()
  resultat.cible = { md: table, plages: plagesLisibles(table), semainesNonPlanifiees: [], joursFermes: [], fermee: '' }
  const { changes, total, coupees } = await avecSession((s) => appliquer(s, table, 'actif', resultat))
  return changes.length
    ? { statut: 'applique', resume: `Planning fixe remis sur ${changes.length} caméra(s) sur ${total} (vendredi 18 h → lundi 5 h).${noteCoupees(coupees)}` }
    : { statut: 'inchange', resume: `Les caméras avaient déjà le planning fixe.${noteCoupees(coupees)}` }
}

/** « État » tab: the NVR as it is now, and what the planning asks for now. */
export async function etat() {
  const now = Date.now()
  const [postes, fermetures] = await Promise.all([lirePlanning(now), periodesUsine()])
  const cible = calculerCible(postes, now, fermetures)
  const cameras = await avecSession(async (s) => {
    const liste = await canaux(s)
    const pushs = await lirePush(s, liste.map((c) => c.canal))
    return liste.map((c) => ({ ...vueCanal(c.canal, c.nom, pushs.get(c.canal)!), conforme: conforme(pushs.get(c.canal)!, cible.table) }))
  })
  return { lu: new Date(now).toISOString(), cible: vueCible(cible), fixe: plagesLisibles(tableFixe()), cameras }
}
