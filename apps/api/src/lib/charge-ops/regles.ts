// Console › « Charge opérationnelle »: the pure rules (tested in
// regles.test.ts). No database, no Gmail here.
//
//   - a mail header → its `mail_flux` row (direction, automatic, internal);
//   - journal_activite rows → `activite_jour` rows (per Paris day, account,
//     app and screen);
//   - saisie_agent points → Tricobot's `activite_jour` rows.
//
// ⚠️ Of a mail, the row keeps three booleans, its subject and its
// correspondent (Vincent 2026-12-05: a click on a chart part lists the mails it
// counts), the last two for one year only. NEVER the body, a snippet nor an
// attachment: the header is all that is ever read.

import type { EnteteMessage } from '../agents/superviseur/boites.js'
import { estInterne, estNoReply } from '../agents/superviseur/reponses.js'
import { partiesParis } from '../pointage-etat.js'
import { CONSERVATION_TEXTE_JOURS } from './boites.js'

// ── Mails ────────────────────────────────────────────────

/** What the rules read of a header. */
export type EnteteUtile = Pick<EnteteMessage, 'boite' | 'id' | 'threadId' | 'de' | 'deNom' | 'a' | 'cc' | 'sujet' | 'date' | 'envoye' | 'archive' | 'automatique'>

export interface LigneMail {
  boite: string
  gmailId: string
  threadId: string
  le: Date
  sens: 'recu' | 'envoye'
  automatique: boolean
  interne: boolean
  archive: boolean
  archiveLe: Date | null
  /** The subject, '' when the mail has none; null past the retention. */
  objet: string | null
  /** Who wrote it (received) or whom it went to (sent); null past the retention. */
  correspondant: string | null
}

export const OBJET_MAX = 300
export const CORRESPONDANT_MAX = 200

const couper = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

/** One display string for the other side of a mail. Received: « Name <address> »,
 *  the address alone without a name. Sent: the first recipient's address, then
 *  « + N » for the others (To and Cc, the list `interne` is decided on). */
export function correspondantDe(e: Pick<EnteteUtile, 'envoye' | 'de' | 'deNom' | 'a' | 'cc'>): string {
  if (e.envoye) {
    const tous = [...e.a, ...e.cc]
    if (!tous.length) return ''
    return couper(tous.length > 1 ? `${tous[0]} + ${tous.length - 1}` : tous[0], CORRESPONDANT_MAX)
  }
  const nom = e.deNom.replace(/\s+/g, ' ').trim()
  if (!e.de) return couper(nom, CORRESPONDANT_MAX)
  return couper(nom && nom.toLowerCase() !== e.de ? `${nom} <${e.de}>` : e.de, CORRESPONDANT_MAX)
}

/** Is a mail of that date still within the retention of its subject and correspondent? */
export function texteConserve(leMs: number, maintenantMs: number): boolean {
  return leMs >= maintenantMs - CONSERVATION_TEXTE_JOURS * 86_400_000
}

/** A mail first seen already archived is dated by the pass only when it
 *  arrived within this window: then « archived at the time of the pass » is
 *  true to the window. An older one (the reprise, a long outage) was archived
 *  at a time nobody saw: its hour stays unknown. */
export const FRAICHEUR_ARCHIVE_MS = 2 * 3_600_000

/** One header → one `mail_flux` row. `vuLe` = the time of the collector's pass,
 *  null for the reprise (which never dates an archive). `maintenant` decides
 *  whether the subject and the correspondent are still kept. */
export function ligneMail(e: EnteteUtile, vuLe: Date | null, maintenant: Date = vuLe ?? new Date()): LigneMail {
  const sens = e.envoye ? 'envoye' : 'recu'
  const destinataires = [...e.a, ...e.cc]
  // The other side is ours: who wrote to us, or everyone we wrote to.
  const interne = e.envoye ? destinataires.length > 0 && destinataires.every(estInterne) : !!e.de && estInterne(e.de)
  // A machine wrote it: the headers say so, or a received mail's sender does.
  const automatique = e.automatique || (!e.envoye && estNoReply(e.de))
  // Handled = out of the inbox (company rule 2026-10-07). A sent mail is never « archived ».
  const archive = !e.envoye && e.archive
  // Gmail dates a few mails in the future (isabelle@, one mail dated a month
  // ahead, 2026-12-05): a mail we hold cannot have arrived after the pass.
  const date = vuLe !== null && e.date > vuLe.getTime() ? vuLe.getTime() : e.date
  const frais = vuLe !== null && date >= vuLe.getTime() - FRAICHEUR_ARCHIVE_MS
  const garde = texteConserve(date, maintenant.getTime())
  return {
    boite: e.boite,
    gmailId: e.id,
    threadId: e.threadId,
    le: new Date(date),
    sens,
    automatique,
    interne,
    archive,
    archiveLe: archive && frais ? vuLe : null,
    objet: garde ? couper(e.sujet.replace(/\s+/g, ' ').trim(), OBJET_MAX) : null,
    correspondant: garde ? correspondantDe(e) : null,
  }
}

/** Between two inbox comparisons further apart than this, « it left the inbox
 *  at the time of the pass » is no longer true to the hour. */
export const PASSE_ARCHIVES_MAX_MS = 3 * 3_600_000

/** The hour given to the mails a pass finds gone from the inbox: the pass
 *  itself when the previous one is recent, else unknown (a first pass, an
 *  outage: they left at some point nobody saw). */
export function heureArchive(maintenant: Date, precedente: Date | null): Date | null {
  return precedente !== null && maintenant.getTime() - precedente.getTime() <= PASSE_ARCHIVES_MAX_MS ? maintenant : null
}

/** [debut, fin[ cut at each UTC month start: the reprise reads one month at a
 *  time (progress, a resumable run, and far under any id cap). */
export function fenetresMois(debutMs: number, finMs: number): Array<{ debut: number; fin: number }> {
  const out: Array<{ debut: number; fin: number }> = []
  let d = debutMs
  while (d < finMs) {
    const t = new Date(d)
    const suivant = Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 1)
    const f = Math.min(suivant, finMs)
    out.push({ debut: d, fin: f })
    d = f
  }
  return out
}

// ── Days ─────────────────────────────────────────────────

const p2 = (x: number) => String(x).padStart(2, '0')

/** The Paris day of an instant, `YYYY-MM-DD` (a PostgreSQL date). */
export function jourDe(ms: number): string {
  const p = partiesParis(ms)
  return `${p.y}-${p2(p.mo)}-${p2(p.d)}`
}

/** `YYYY-MM-DD` moved by `n` days. */
export function decalerJour(jour: string, n: number): string {
  const [y, m, d] = jour.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** The oldest day whose aggregate may be REBUILT from the journal: the purge
 *  deletes rows older than `conservationJours`, so an older day is no longer
 *  whole in the journal and rebuilding it would erase its totals. */
export function premierJourRecalculable(aujourdhui: string, conservationJours: number): string {
  return decalerJour(aujourdhui, -(conservationJours - 1))
}

// ── Journal → activite_jour ──────────────────────────────

/** Tricobot's account in `activite_jour` (no `utilisateur` row has id 0). */
export const ID_TRICOBOT = 0

export interface LigneActivite {
  /** Paris day, `YYYY-MM-DD`. */
  jour: string
  idutilisateur: number
  app: string
  ecran: string
  /** Writes that went through (answer below 400). Tricobot: points written alone. */
  ecritures: number
  /** Clicks: writes of one account less than GESTE_MS apart are one. */
  gestes: number
  /** Writes refused or failed (answer 4xx / 5xx). */
  refus: number
  /** Tricobot only: points prepared for a person. */
  propositions: number
}

const SUFFIXE_INTRA = '.intra.etsmalterre.com'

/** The app a journal row was written from, read on its Referer host
 *  (`journal_activite.origine`): `etm.intra.etsmalterre.com` → `etm`, and so on
 *  for trm, atelier, admin, expe, tirelle. `dev` = a developer's machine, never
 *  counted. `autre` = no Referer, or a host that is none of ours. */
export function appDe(origine: string | null | undefined): string {
  const hote = (origine ?? '').trim().toLowerCase().replace(/:\d+$/, '')
  if (!hote) return 'autre'
  if (hote === 'localhost' || hote === '127.0.0.1' || hote === '[::1]') return 'dev'
  if (hote.endsWith(SUFFIXE_INTRA)) {
    const nom = hote.slice(0, -SUFFIXE_INTRA.length)
    if (/^[a-z0-9-]+$/.test(nom)) return nom
  }
  return 'autre'
}

/** The screen of a journal row (`journal_activite.ecran` = path + query of the
 *  page): the path alone, a numeric segment read as « one record »
 *  (`/metier/26` → `/metier/:id`), so one screen is one line whatever was open. */
export function ecranDe(ecran: string | null | undefined): string {
  const chemin = (ecran ?? '').split(/[?#]/)[0].trim()
  if (!chemin) return ''
  const segments = chemin.split('/').filter(Boolean).map((s) => (/^\d+$/.test(s) ? ':id' : s))
  return `/${segments.join('/')}`
}

export interface LigneJournal {
  le: Date
  idutilisateur: number
  /** The enrolled device behind an « Appareils » account, when there is one. */
  appareil: string | null
  methode: string
  chemin: string
  statut: number
  origine: string | null
  ecran: string | null
}

const ECRITURES = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** Signing in or out is not work done in the app. */
const HORS_ACTIVITE = [/^\/api\/auth\//]

/** Two writes of one account closer than this are one click: a save often
 *  sends several requests (the removed « Rapport d'activité » agent's rule). */
export const GESTE_MS = 2000

/** journal_activite rows → `activite_jour` rows. Reads (the journal keeps the
 *  5xx ones), sign-ins and a developer's machine are left out. */
export function agregerJournal(lignes: readonly LigneJournal[]): LigneActivite[] {
  const parCle = new Map<string, LigneActivite>()
  const ligne = (jour: string, idutilisateur: number, app: string, ecran: string): LigneActivite => {
    const cle = `${jour}|${idutilisateur}|${app}|${ecran}`
    let l = parCle.get(cle)
    if (!l) {
      l = { jour, idutilisateur, app, ecran, ecritures: 0, gestes: 0, refus: 0, propositions: 0 }
      parCle.set(cle, l)
    }
    return l
  }
  // Last write that went through, per account, device and app: a click is
  // counted where it started.
  const dernier = new Map<string, number>()
  const triees = [...lignes].sort((a, b) => a.le.getTime() - b.le.getTime())
  for (const j of triees) {
    if (!ECRITURES.has(j.methode.toUpperCase())) continue
    if (HORS_ACTIVITE.some((r) => r.test(j.chemin))) continue
    const app = appDe(j.origine)
    if (app === 'dev') continue
    const t = j.le.getTime()
    const l = ligne(jourDe(t), j.idutilisateur, app, ecranDe(j.ecran))
    if (j.statut >= 400) {
      l.refus++
      continue
    }
    l.ecritures++
    const fil = `${j.idutilisateur}|${j.appareil ?? ''}|${app}`
    const avant = dernier.get(fil)
    if (avant === undefined || t - avant > GESTE_MS) l.gestes++
    dernier.set(fil, t)
  }
  return [...parCle.values()]
}

// ── Tricobot ─────────────────────────────────────────────

export interface PointAgent {
  creeLe: Date
  agent: string
  competence: string
  /** supervise | autonome | observation. */
  mode: string
  /** saisie | rien | aide. */
  decision: string
}

/** saisie_agent points → Tricobot's `activite_jour` rows (app `etm`, screen =
 *  agent/skill). A point written alone (autonomous « saisie ») is a write; a
 *  point a person has to settle (supervised, or an « aide ») is a proposal.
 *  Left out: « observation » (invisible, judged against what a person typed)
 *  and « rien » (he read the mail and had nothing to write). */
export function agregerTricobot(points: readonly PointAgent[]): LigneActivite[] {
  const parCle = new Map<string, LigneActivite>()
  for (const p of points) {
    if (p.mode === 'observation' || p.decision === 'rien') continue
    const jour = jourDe(p.creeLe.getTime())
    const ecran = `${p.agent}/${p.competence}`
    const cle = `${jour}|${ecran}`
    let l = parCle.get(cle)
    if (!l) {
      l = { jour, idutilisateur: ID_TRICOBOT, app: 'etm', ecran, ecritures: 0, gestes: 0, refus: 0, propositions: 0 }
      parCle.set(cle, l)
    }
    if (p.mode === 'autonome' && p.decision === 'saisie') {
      l.ecritures++
      l.gestes++
    } else {
      l.propositions++
    }
  }
  return [...parCle.values()]
}
