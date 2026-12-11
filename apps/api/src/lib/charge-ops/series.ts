// Console › « Charge opérationnelle »: the series the screen draws, as pure
// functions (tested in series.test.ts). Input = rows of `mail_flux` and
// `activite_jour` already read (lecture.ts), output = one point per bucket.
//
// A bucket is a Paris day, an ISO week (from Monday) or a month, named by its
// first day. Every bucket of the period is returned, empty ones included: the
// screen draws a continuous axis and never has to guess a missing day.
//
// ⚠️ A series never invents history: what a source cannot tell before a given
// day (categories before the Triage, waiting mails and handling time before the
// first dated archive) is `null` there, never 0.
//
// ⚠️ ONE classification per mail, `classerMail`: the series count with it and
// the list behind a chart part (`filtrerMails`, GET /mails/liste) filters with
// it, so a part's count and its list are the same number. Never a second rule.

import { msHeureParis } from '../pointage-etat.js'
import { cleCorrespondant } from './correspondants.js'
import { decalerJour } from './regles.js'

export type Pas = 'jour' | 'semaine' | 'mois'
export const PAS: readonly Pas[] = ['jour', 'semaine', 'mois']

// ── Buckets ──────────────────────────────────────────────

/** The first day of the bucket a day falls in. */
export function debutSeau(jour: string, pas: Pas): string {
  if (pas === 'jour') return jour
  if (pas === 'mois') return `${jour.slice(0, 7)}-01`
  const [y, m, d] = jour.split('-').map(Number)
  const depuisLundi = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7
  return decalerJour(jour, -depuisLundi)
}

/** The last day of a bucket, given its first. */
export function finSeau(debut: string, pas: Pas): string {
  if (pas === 'jour') return debut
  if (pas === 'semaine') return decalerJour(debut, 6)
  const [y, m] = debut.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

/** Every bucket touching [du, au], by its first day, oldest first. */
export function seaux(du: string, au: string, pas: Pas): string[] {
  const out: string[] = []
  for (let d = debutSeau(du, pas); d <= au; d = decalerJour(finSeau(d, pas), 1)) out.push(d)
  return out
}

/** Epoch ms of the end of a Paris day (00:00 the next day). */
export function finJourMs(jour: string): number {
  const [y, m, d] = decalerJour(jour, 1).split('-').map(Number)
  return msHeureParis(y, m, d)
}

/** The middle value (the mean of the two middle ones), null when empty. */
export function mediane(xs: readonly number[]): number | null {
  if (!xs.length) return null
  const t = [...xs].sort((a, b) => a - b)
  const i = t.length >> 1
  return t.length % 2 ? t[i] : (t[i - 1] + t[i]) / 2
}

const arrondi1 = (x: number) => Math.round(x * 10) / 10

// ── Mails ────────────────────────────────────────────────

/** One `mail_flux` row as the series read it. No Gmail id, no address. */
export interface MailSerie {
  /** Paris day of the mail. */
  jour: string
  leMs: number
  sens: 'recu' | 'envoye'
  automatique: boolean
  interne: boolean
  archive: boolean
  archiveLeMs: number | null
  /** Paris day it left the inbox, when a pass dated it. */
  archiveJour: string | null
  traitePar: string | null
  prepareParTricobot: boolean
  /** Shared mailbox: the Triage's categories for this mail, null = no run. For
   *  a SENT mail: those of the latest triaged received mail of its thread
   *  dated before it, null when there is none. */
  categories: string[] | null
  /** A sent mail whose thread holds a received mail of the mailbox dated before it. */
  reponse: boolean
  /** Who sent it. A mail nothing marked is a person's (lib/charge-ops/envois.ts). */
  envoyePar: Expediteur
}

/** Who sent a mail: a person (the send dialog, or Gmail itself), an agent by
 *  itself, or the ERP by itself (a notification, a report). */
export type Expediteur = 'personne' | 'tricobot' | 'application'

/** A received mail the Triage has no run for (before 2026-10-05, or a stop). */
export const SANS_TRIAGE = 'sans_triage'

export type Bande = 'tricobot' | 'tricobotPuisPersonne' | 'personne'

/** Who handled a mail of the shared mailbox (decision Vincent 2026-12-05).
 *  Tricobot alone = he handled AND archived it himself; Tricobot then a
 *  person = he prepared, a person validated (counted on the people's side);
 *  a person alone = the rest, a mail still waiting included. */
export function bandeTraitement(m: Pick<MailSerie, 'traitePar' | 'prepareParTricobot'>): Bande {
  if (m.traitePar === 'tricobot') return 'tricobot'
  return m.prepareParTricobot ? 'tricobotPuisPersonne' : 'personne'
}

/** Was this received mail still in the inbox at `instantMs`? An archived mail
 *  whose hour nobody saw is taken as gone: it cannot be placed in time. */
export function enAttenteA(m: Pick<MailSerie, 'sens' | 'leMs' | 'archive' | 'archiveLeMs'>, instantMs: number): boolean {
  if (m.sens !== 'recu' || m.leMs > instantMs) return false
  if (!m.archive) return true
  return m.archiveLeMs !== null && m.archiveLeMs > instantMs
}

/** Where a received mail comes from, in the order the series decide it:
 *  automatic first, then a colleague, else a person outside. */
export type Origine = 'externes' | 'internes' | 'auto'

export function origineDe(m: Pick<MailSerie, 'automatique' | 'interne'>): Origine {
  return m.automatique ? 'auto' : m.interne ? 'internes' : 'externes'
}

/** Who a sent mail went to: colleagues only, or at least one person outside. */
export type Destinataire = 'externes' | 'internes'

/** What classifies a mail, beside the mail itself. */
export interface ContexteMails {
  /** The shared mailbox: « who handled » (Tricobot alone, then a person…). */
  partagee: boolean
  /** First day the mailbox's Triage has a run, null = none at all, or a
   *  mailbox no Triage reads (categories exist wherever one does: contact@,
   *  isabelle@ since 2026-12-11). */
  categoriesDepuis: string | null
  /** First day the sender of a sent mail is known, null = not yet. */
  expediteursDepuis: string | null
}

/** How one mail is counted. A field that does not apply is null. */
export interface Classement {
  sens: 'recu' | 'envoye'
  /** Received: where it comes from. */
  origine: Origine | null
  /** Sent: whom it went to. */
  destinataire: Destinataire | null
  /** The category keys it is counted under (SANS_TRIAGE without a run). Null =
   *  not counted by category: a mailbox no Triage reads, or a mail from before the
   *  Triage's first day (a rule per MAIL, so a sum over a period does not
   *  depend on the step). */
  categories: string[] | null
  /** Received, not automatic, shared mailbox: who handled it. */
  traitement: Bande | null
  /** Sent, from the first day the sender is known: who sent it. Null before
   *  that day (nothing was marked: it cannot be told), a rule per MAIL too. */
  envoyePar: Expediteur | null
}

export function classerMail(m: MailSerie, c: ContexteMails): Classement {
  const recu = m.sens === 'recu'
  const trie = c.categoriesDepuis !== null && m.jour >= c.categoriesDepuis
  return {
    sens: m.sens,
    origine: recu ? origineDe(m) : null,
    destinataire: recu ? null : m.interne ? 'internes' : 'externes',
    categories: trie ? (m.categories ?? [SANS_TRIAGE]) : null,
    traitement: recu && c.partagee && !m.automatique ? bandeTraitement(m) : null,
    envoyePar: !recu && c.expediteursDepuis !== null && m.jour >= c.expediteursDepuis ? m.envoyePar : null,
  }
}

/** The part of a chart a list is asked for: every given field must match. */
export interface FiltreMails {
  sens: 'recu' | 'envoye'
  origine?: Origine
  destinataire?: Destinataire
  /** A mail matches when it is counted under one of them. */
  categories?: readonly string[]
  traitement?: Bande
  expediteur?: Expediteur
  /** One key of `cleCorrespondant` (a domain, or an address): the mails of
   *  that correspondent. Not a classification: it reads the mail's stored text. */
  correspondant?: string
}

export function correspondAuFiltre(cl: Classement, f: FiltreMails): boolean {
  if (cl.sens !== f.sens) return false
  if (f.origine !== undefined && cl.origine !== f.origine) return false
  if (f.destinataire !== undefined && cl.destinataire !== f.destinataire) return false
  if (f.traitement !== undefined && cl.traitement !== f.traitement) return false
  if (f.expediteur !== undefined && cl.envoyePar !== f.expediteur) return false
  if (f.categories !== undefined && !(cl.categories ?? []).some((c) => f.categories!.includes(c))) return false
  return true
}

export interface ListeMails<T> {
  /** The matching mails, newest first. */
  mails: { mail: T; classement: Classement }[]
  /** What the category series add up to for these mails: a mail counted under
   *  two of the asked categories counts twice there, once in `mails`. Equal to
   *  `mails.length` without a category filter. */
  occurrences: number
}

/** The mails of [du, au] behind a chart part. */
export function filtrerMails<T extends MailSerie & { correspondant?: string | null }>(
  mails: readonly T[], c: ContexteMails, f: FiltreMails, du: string, au: string,
): ListeMails<T> {
  const retenus: { mail: T; classement: Classement }[] = []
  let occurrences = 0
  for (const mail of mails) {
    if (mail.jour < du || mail.jour > au) continue
    const classement = classerMail(mail, c)
    if (!correspondAuFiltre(classement, f)) continue
    if (f.correspondant !== undefined && cleCorrespondant(mail.correspondant) !== f.correspondant) continue
    retenus.push({ mail, classement })
    occurrences += f.categories ? (classement.categories ?? []).filter((k) => f.categories!.includes(k)).length : 1
  }
  retenus.sort((a, b) => b.mail.leMs - a.mail.leMs)
  return { mails: retenus, occurrences }
}

export interface PointMails {
  /** First day of the bucket. */
  debut: string
  /** Received, the automatic ones left out. = recusInternes + recusExternes. */
  recus: number
  recusAuto: number
  recusInternes: number
  recusExternes: number
  envoyes: number
  envoyesInternes: number
  /** Sent in a thread that already held a received mail of the mailbox. New
   *  threads = envoyes - envoyesReponses. */
  envoyesReponses: number
  /** Who sent, over the mails sent from the first day the sender is known.
   *  Null for a bucket wholly before that day (nothing was marked before it).
   *  The three add up to `envoyes`, except in the ONE bucket that straddles
   *  that day, where the mails sent before it are in `envoyes` only. */
  envoyesPar: Record<Expediteur, number> | null
  /** Shared mailbox, same nulls as `categories`: every sent mail under the
   *  categories of its thread (MailSerie.categories), several = counted in
   *  each, SANS_TRIAGE without one. */
  categoriesEnvoyes: Record<string, number> | null
  /** `categoriesEnvoyes` split by who the mail went to, same counting and same
   *  nulls: `internes` = the mails of envoyesInternes (every recipient is ours),
   *  `externes` = the others. For every key, externes + internes = categoriesEnvoyes. */
  categoriesEnvoyesParDestinataire: Record<Destinataire, Record<string, number>> | null
  /** Shared mailbox, from the Triage's first day: every received mail (automatic
   *  included) per category, a mail with several counted in each; SANS_TRIAGE
   *  for a mail without a run. Null elsewhere. */
  categories: Record<string, number> | null
  /** `categories` split by the mail's origin (the one of recusExternes /
   *  recusInternes / recusAuto), same counting and same nulls: for every key,
   *  externes + internes + auto = categories. */
  categoriesParOrigine: Record<Origine, Record<string, number>> | null
  /** Shared mailbox: the received non-automatic mails by who handled. Null elsewhere. */
  traitement: Record<Bande, number> | null
  /** Received non-automatic mails still in the inbox at the end of the bucket
   *  (now, for the current one). Null before the first dated archive. */
  enAttente: number | null
  /** The same, for the automatic ones. */
  enAttenteAuto: number | null
  /** Median hours (calendar, not working hours) from reception to archive, over
   *  the non-automatic mails that left the inbox in the bucket. Null when none. */
  delaiMedianH: number | null
  /** How many mails that median is taken over. */
  delaiN: number
}

export interface OptionsMails extends ContexteMails {
  du: string
  au: string
  pas: Pas
  /** First day an archive was dated for this mailbox, null = none yet. */
  archivesDepuis: string | null
  maintenantMs: number
  /** The category chips of the screen: only the mails counted under one of
   *  them (`classerMail(...).categories`, a sent mail by its thread's), the SAME
   *  test as /mails/liste's `categorie`, in every measure of the point
   *  (received, sent, bands, senders, waiting, handling time). A mail under two
   *  of them counts once there, and in `categories*` under each ASKED key only
   *  (what the list's `occurrences` adds up to). A mail from before the Triage's
   *  first day has no category, so no filter finds it: the route moves
   *  `bornes.mails` to that day. Absent = no filter. */
  categories?: readonly string[]
}

/** The keys of a classification an asked category set keeps; null = the mail
 *  is not counted. Without a filter, every key it has. */
function categoriesRetenues(cl: Classement, filtre: readonly string[] | undefined): string[] | null {
  if (!filtre) return cl.categories
  const k = (cl.categories ?? []).filter((c) => filtre.includes(c))
  return k.length ? k : null
}

/** `mails` = the mails of the period; `suivis` = the received mails that were,
 *  or may have been, in the inbox during it (received before its end, and not
 *  archived or archived since its start). */
export function serieMails(mails: readonly MailSerie[], suivisTous: readonly MailSerie[], o: OptionsMails): PointMails[] {
  // A received mail followed in the inbox passes the chips by its own classification.
  const suivis = o.categories ? suivisTous.filter((m) => categoriesRetenues(classerMail(m, o), o.categories) !== null) : suivisTous
  const points = new Map<string, PointMails>()
  for (const debut of seaux(o.du, o.au, o.pas)) {
    const fin = finSeau(debut, o.pas)
    const dernier = fin < o.au ? fin : o.au
    const instant = Math.min(finJourMs(dernier), o.maintenantMs)
    const date = o.archivesDepuis !== null && dernier >= o.archivesDepuis
    let enAttente = 0
    let enAttenteAuto = 0
    if (date) {
      for (const m of suivis) {
        if (!enAttenteA(m, instant)) continue
        if (m.automatique) enAttenteAuto++
        else enAttente++
      }
    }
    const trie = o.categoriesDepuis !== null && fin >= o.categoriesDepuis
    points.set(debut, {
      debut,
      recus: 0, recusAuto: 0, recusInternes: 0, recusExternes: 0, envoyes: 0, envoyesInternes: 0,
      envoyesReponses: 0,
      envoyesPar: o.expediteursDepuis !== null && dernier >= o.expediteursDepuis ? { personne: 0, tricobot: 0, application: 0 } : null,
      categoriesEnvoyes: trie ? {} : null,
      categoriesEnvoyesParDestinataire: trie ? { externes: {}, internes: {} } : null,
      categories: trie ? {} : null,
      categoriesParOrigine: trie ? { externes: {}, internes: {}, auto: {} } : null,
      traitement: o.partagee ? { tricobot: 0, tricobotPuisPersonne: 0, personne: 0 } : null,
      enAttente: date ? enAttente : null,
      enAttenteAuto: date ? enAttenteAuto : null,
      delaiMedianH: null,
      delaiN: 0,
    })
  }
  for (const m of mails) {
    if (m.jour < o.du || m.jour > o.au) continue
    const p = points.get(debutSeau(m.jour, o.pas))
    if (!p) continue
    const cl = classerMail(m, o)
    const categories = categoriesRetenues(cl, o.categories)
    if (o.categories && categories === null) continue
    if (cl.destinataire !== null) {
      p.envoyes++
      if (cl.destinataire === 'internes') p.envoyesInternes++
      if (m.reponse) p.envoyesReponses++
      if (p.envoyesPar && cl.envoyePar) p.envoyesPar[cl.envoyePar]++
      if (categories && p.categoriesEnvoyes && p.categoriesEnvoyesParDestinataire) {
        const parDestinataire = p.categoriesEnvoyesParDestinataire[cl.destinataire]
        for (const c of categories) {
          p.categoriesEnvoyes[c] = (p.categoriesEnvoyes[c] ?? 0) + 1
          parDestinataire[c] = (parDestinataire[c] ?? 0) + 1
        }
      }
      continue
    }
    const origine = cl.origine ?? 'externes'
    if (categories && p.categories && p.categoriesParOrigine) {
      const parOrigine = p.categoriesParOrigine[origine]
      for (const c of categories) {
        p.categories[c] = (p.categories[c] ?? 0) + 1
        parOrigine[c] = (parOrigine[c] ?? 0) + 1
      }
    }
    if (origine === 'auto') {
      p.recusAuto++
      continue
    }
    p.recus++
    if (origine === 'internes') p.recusInternes++
    else p.recusExternes++
    if (p.traitement && cl.traitement) p.traitement[cl.traitement]++
  }
  // Handling time, on the day the mail LEFT the inbox: counted on the day it
  // arrived, the last days would only hold the mails handled fast.
  const delais = new Map<string, number[]>()
  for (const m of suivis) {
    if (m.sens !== 'recu' || m.automatique || m.archiveLeMs === null || m.archiveJour === null) continue
    if (m.archiveJour < o.du || m.archiveJour > o.au) continue
    const cle = debutSeau(m.archiveJour, o.pas)
    const xs = delais.get(cle) ?? []
    xs.push(Math.max(0, m.archiveLeMs - m.leMs) / 3_600_000)
    delais.set(cle, xs)
  }
  for (const [cle, xs] of delais) {
    const p = points.get(cle)
    if (!p) continue
    p.delaiMedianH = arrondi1(mediane(xs)!)
    p.delaiN = xs.length
  }
  return [...points.values()]
}

// ── Writes ───────────────────────────────────────────────

export interface Mesures {
  /** Clicks: the headline measure (a save that sends several writes is one act). */
  gestes: number
  ecritures: number
  refus: number
  /** Tricobot only: points prepared for a person. Never added to the people's. */
  propositions: number
}

/** One `activite_jour` row, its account already named by its key. */
export interface ActiviteSerie extends Mesures {
  jour: string
  /** `u<id>` a person, `tricobot`, `autres` any other account (a station, a device). */
  compte: string
  ecran: string
}

export interface PointEcritures extends Mesures {
  debut: string
  /** The whole team only: the same measures per account key. */
  parCompte: Record<string, Mesures> | null
  /** Per screen: the top ones of the period, the rest under AUTRES_ECRANS. */
  parEcran: Record<string, Mesures>
}

export interface EcranSerie extends Mesures {
  ecran: string
}

export const AUTRES_ECRANS = 'autres'

const vide = (): Mesures => ({ gestes: 0, ecritures: 0, refus: 0, propositions: 0 })

function ajouter(a: Mesures, b: Mesures): void {
  a.gestes += b.gestes
  a.ecritures += b.ecritures
  a.refus += b.refus
  a.propositions += b.propositions
}

export interface OptionsEcritures {
  du: string
  au: string
  pas: Pas
  /** The team view: each point also split by account. */
  parCompte: boolean
  /** Screens kept by name; the others are grouped. */
  maxEcrans: number
}

export function serieEcritures(lignes: readonly ActiviteSerie[], o: OptionsEcritures): { points: PointEcritures[]; ecrans: EcranSerie[] } {
  const dans = lignes.filter((l) => l.jour >= o.du && l.jour <= o.au)
  // The top screens over the whole period, so a screen keeps its name (and its
  // colour) from one bucket to the next.
  const totaux = new Map<string, Mesures>()
  for (const l of dans) {
    const t = totaux.get(l.ecran) ?? vide()
    ajouter(t, l)
    totaux.set(l.ecran, t)
  }
  const poids = (m: Mesures) => m.gestes + m.propositions
  const classes = [...totaux.entries()].sort((a, b) => poids(b[1]) - poids(a[1]) || a[0].localeCompare(b[0]))
  const gardes = new Set(classes.slice(0, o.maxEcrans).map(([e]) => e))
  const ecrans: EcranSerie[] = classes.slice(0, o.maxEcrans).map(([ecran, m]) => ({ ecran, ...m }))
  if (classes.length > o.maxEcrans) {
    const reste = vide()
    for (const [, m] of classes.slice(o.maxEcrans)) ajouter(reste, m)
    ecrans.push({ ecran: AUTRES_ECRANS, ...reste })
  }

  const points = new Map<string, PointEcritures>()
  for (const debut of seaux(o.du, o.au, o.pas)) points.set(debut, { debut, ...vide(), parCompte: o.parCompte ? {} : null, parEcran: {} })
  for (const l of dans) {
    const p = points.get(debutSeau(l.jour, o.pas))
    if (!p) continue
    ajouter(p, l)
    if (p.parCompte) ajouter((p.parCompte[l.compte] ??= vide()), l)
    ajouter((p.parEcran[gardes.has(l.ecran) ? l.ecran : AUTRES_ECRANS] ??= vide()), l)
  }
  return { points: [...points.values()], ecrans }
}
