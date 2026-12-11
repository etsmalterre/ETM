// Console › « Charge opérationnelle »: what the routes read (routes/charge-ops.ts):
// the accounts of the left list, the rows behind the mail series and the write
// series, and each source's first day. The series themselves are pure (series.ts).
//
// ⚠️ The series leave with counts only. The list behind a chart part
// (lireMailsListe, Vincent 2026-12-05) leaves with a date, a correspondent and
// a subject, never a body, and on a mailbox a Triage reads (contact@,
// isabelle@) the id of the mail's Triage run (the console opens that run to
// correct the triage; the body is read live by the Triage's own route, never
// stored, behind that Triage's readers: lib/agents/triage/acces.ts). Nothing leaves with a
// Gmail id: it only joins a mail to its Triage run and to its thread.

import { lireRuns, type AgentRun } from '../agents/store.js'
import { CATEGORIES, normaliserCategories, triageCorrige } from '../agents/triage/categories.js'
import { triageDeBoite, type BoiteTriage } from '../agents/triage/constantes.js'
import { mpsPg } from '../mps-pg.js'
import { BOITE_PARTAGEE, BOITES_CHARGE } from './boites.js'
import { ID_TRICOBOT, jourDe } from './regles.js'
import { SANS_TRIAGE, type ActiviteSerie, type Expediteur, type MailSerie } from './series.js'

/** One mount's perimeter: an app's writes, and the mailboxes followed for it. */
export interface ChargeOpsScope {
  app: string
  boites: readonly string[]
  boitePartagee: string
}

export const CHARGE_OPS_ETM: ChargeOpsScope = { app: 'etm', boites: BOITES_CHARGE, boitePartagee: BOITE_PARTAGEE }

// ── Accounts ─────────────────────────────────────────────

export const CLE_EQUIPE = 'equipe'
export const CLE_TRICOBOT = 'tricobot'
/** A write of an account that is not a person (a station, a device). */
export const CLE_AUTRES = 'autres'
export const clePersonne = (id: number) => `u${id}`

export interface Compte {
  /** `equipe`, `u<idutilisateur>` or `tricobot`: the `compte` of the series routes. */
  cle: string
  type: 'equipe' | 'personne' | 'tricobot'
  nom: string
  /** The followed mailbox this entry reads: the shared one for the team, a
   *  person's own address, null without one. */
  boite: string | null
  /** The mail series has data. */
  mails: boolean
  /** The write series has data. */
  ecritures: boolean
}

interface Personne {
  id: number
  nom: string
  email: string | null
}

const nomDe = (r: { prenom: string | null; nom: string | null; identifiant: string | null; id: number }) =>
  `${r.prenom ?? ''} ${r.nom ?? ''}`.trim() || r.identifiant || `Utilisateur ${r.id}`

/** The persons of a mount: an account of type « personne » that wrote in the
 *  app, or whose own e-mail address (the one the Gmail send uses,
 *  lib/user-emails.ts) is a followed mailbox. Never a station nor a device. */
async function personnes(scope: ChargeOpsScope): Promise<Personne[]> {
  const perso = scope.boites.filter((b) => b !== scope.boitePartagee)
  const rows = await mpsPg()<{ id: number; prenom: string | null; nom: string | null; identifiant: string | null; email: string | null }[]>`
    SELECT u.idutilisateur AS id, u.prenom::text AS prenom, u.nom::text AS nom, u.identifiant::text AS identifiant, lower(u.email::text) AS email
    FROM utilisateur u
    WHERE u.type_compte = 'personne'
      AND (lower(u.email::text) = ANY(${perso}) OR EXISTS (SELECT 1 FROM activite_jour a WHERE a.idutilisateur = u.idutilisateur AND a.app = ${scope.app}))`
  return rows
    .map((r) => ({ id: Number(r.id), nom: nomDe(r), email: r.email && perso.includes(r.email) ? r.email : null }))
    .sort((a, b) => a.nom.localeCompare(b.nom, 'fr') || a.id - b.id)
}

/** The left list, in its order: the whole team, each person (by name),
 *  Tricobot. The team entry carries the shared mailbox beside everyone's writes
 *  (one card for both, decision Vincent 2026-12-05): the shared mailbox has no
 *  entry of its own. Each entry says what it has, so the screen only shows the
 *  tabs with data. */
export async function listerComptes(scope: ChargeOpsScope): Promise<Compte[]> {
  const sql = mpsPg()
  const [gens, avecMails, avecEcritures] = await Promise.all([
    personnes(scope),
    sql<{ boite: string }[]>`SELECT DISTINCT boite FROM mail_flux WHERE boite = ANY(${scope.boites as string[]})`,
    sql<{ id: number }[]>`SELECT DISTINCT idutilisateur AS id FROM activite_jour WHERE app = ${scope.app}`,
  ])
  const boites = new Set(avecMails.map((r) => r.boite))
  const ecrivent = new Set(avecEcritures.map((r) => Number(r.id)))
  return [
    {
      cle: CLE_EQUIPE, type: 'equipe', nom: 'Toute l’équipe', boite: scope.boitePartagee,
      mails: boites.has(scope.boitePartagee), ecritures: ecrivent.size > 0,
    },
    ...gens.map((p): Compte => ({
      cle: clePersonne(p.id), type: 'personne', nom: p.nom, boite: p.email,
      mails: p.email !== null && boites.has(p.email), ecritures: ecrivent.has(p.id),
    })),
    { cle: CLE_TRICOBOT, type: 'tricobot', nom: 'Tricobot', boite: null, mails: false, ecritures: ecrivent.has(ID_TRICOBOT) },
  ]
}

/** The entry a `compte` key names in this mount, null when it names none. */
export async function compteDe(scope: ChargeOpsScope, cle: string): Promise<Compte | null> {
  return (await listerComptes(scope)).find((c) => c.cle === cle) ?? null
}

// ── Mails ────────────────────────────────────────────────

interface LigneMailFlux {
  gmail_id: string
  jour: string
  le: Date
  sens: 'recu' | 'envoye'
  automatique: boolean
  interne: boolean
  archive: boolean
  archive_le: Date | null
  archive_jour: string | null
  traite_par: string | null
  prepare_par_tricobot: boolean
  envoye_par: string | null
}

/** Unmarked = a person: only the code that sends without one marks its mails. */
const expediteurDe = (v: string | null): Expediteur => (v === 'tricobot' || v === 'application' ? v : 'personne')

/** The received mail a sent mail borrows its categories from: the latest
 *  triaged received mail of its thread dated before it (`recus`, latest first).
 *  Also read by the Triage run's thread (routes/agents-ia.ts). */
export function sourceDuFil(recus: readonly string[] | undefined, categories: ReadonlyMap<string, string[]> | null): string | null {
  if (!recus || !categories) return null
  return recus.find((id) => categories.has(id)) ?? null
}

/** The categories of a sent mail: those of its `sourceDuFil`. */
function categoriesDuFil(recus: readonly string[] | undefined, categories: Map<string, string[]> | null): string[] | null {
  const id = sourceDuFil(recus, categories)
  return id === null ? null : categories!.get(id)!
}

/** `fils` = for each sent mail, the received mails of its thread dated before
 *  it, latest first (absent = none: a new thread). */
const versSerie = (r: LigneMailFlux, categories: Map<string, string[]> | null, fils: Map<string, string[]> | null): MailSerie => ({
  jour: r.jour,
  leMs: r.le.getTime(),
  sens: r.sens,
  automatique: r.automatique,
  interne: r.interne,
  archive: r.archive,
  archiveLeMs: r.archive_le ? r.archive_le.getTime() : null,
  archiveJour: r.archive_jour,
  traitePar: r.traite_par,
  prepareParTricobot: r.prepare_par_tricobot,
  categories: r.sens === 'envoye' ? categoriesDuFil(fils?.get(r.gmail_id), categories) : categories?.get(r.gmail_id) ?? null,
  reponse: r.sens === 'envoye' && (fils?.has(r.gmail_id) ?? false),
  envoyePar: expediteurDe(r.envoye_par),
})

export interface CategoriesTriage {
  /** Gmail id → the categories that stand on the mail (a person's correction included). */
  parMail: Map<string, string[]>
  /** Gmail id → the run those categories come from, and whether a person
   *  corrected it (`triageCorrige`, as Agents IA › Exécutions marks it). */
  runs: Map<string, { id: string; corrige: boolean }>
  /** Paris day of the Triage's first run, null when it has none. */
  depuis: string | null
}

/** The Triage that reads a mailbox (one per mailbox), null without one. */
export const triageDeLaBoite = (boite: string): BoiteTriage | null => triageDeBoite(boite) ?? null

/** A mailbox's categories, read from the runs of ITS Triage
 *  (data/agents/runs-<slug>.json on the API host: a worktree API has none
 *  unless the file was copied); null for a mailbox no Triage reads. Never a
 *  second classification: `resultat.categories` is what stands, the model's or
 *  a person's correction. A mail triaged twice keeps its latest run. */
export async function categoriesTriage(boite: string): Promise<CategoriesTriage | null> {
  const t = triageDeBoite(boite)
  return t ? indexerTriage(await lireRuns(t.slug)) : null
}

/** Pure (tests): the runs, oldest first, as the series and the list read them. */
export function indexerTriage(runs: readonly (Pick<AgentRun, 'id' | 'message' | 'resultat' | 'createdAt' | 'evaluation'> & Partial<Pick<AgentRun, 'source'>>)[]): CategoriesTriage {
  const parMail = new Map<string, string[]>()
  const parRun = new Map<string, { id: string; corrige: boolean }>()
  let premier: string | null = null
  for (const r of runs) {
    const id = r.message?.id
    const cats = (r.resultat as { categories?: unknown } | undefined)?.categories
    // A triage that failed has a mail but no category: that mail has no run.
    if (!id || !Array.isArray(cats)) continue
    parMail.set(id, normaliserCategories(cats))
    parRun.set(id, { id: r.id, corrige: triageCorrige(r) })
    // A live run sorts from when it ran; a reprise's mail was received long
    // before (triage/reprise.ts): the categories go back to that mail.
    const recu = r.source === 'reprise' && r.message?.date && Number.isFinite(Date.parse(r.message.date)) ? r.message.date : null
    const le = recu ?? r.createdAt
    if (premier === null || Date.parse(le) < Date.parse(premier)) premier = le
  }
  return { parMail, runs: parRun, depuis: premier ? jourDe(Date.parse(premier)) : null }
}

/** The legend of the category series, in the catalog's order, « no run » last. */
export const LEGENDE_CATEGORIES: ReadonlyArray<{ cle: string; libelle: string }> = [
  ...CATEGORIES.map((c) => ({ cle: c.cle, libelle: c.libelle })),
  { cle: SANS_TRIAGE, libelle: 'Non trié' },
]

/** A mail of the list behind a chart part: the series' row, with the two
 *  texts kept for it (null = not read yet, or past their year). */
export interface MailListe extends MailSerie {
  objet: string | null
  correspondant: string | null
  /** A received mail of a mailbox a Triage reads: the run that classified it,
   *  null without one (and for every sent mail, every mailbox without a Triage). */
  runId: string | null
  /** A person corrected that run. */
  corrige: boolean
}

export interface LectureMails {
  mails: MailSerie[]
  suivis: MailSerie[]
  /** First Paris day the mailbox has a mail stored. */
  mailsDepuis: string | null
  /** First Paris day an archive of this mailbox was dated. */
  archivesDepuis: string | null
  /** First day the sender of a sent mail is known (`charge_ops_repere`). */
  expediteursDepuis: string | null
}

const COLONNES = `
  gmail_id, to_char(le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS jour, le, sens, automatique, interne, archive, archive_le,
  to_char(archive_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS archive_jour, traite_par, prepare_par_tricobot, envoye_par`

/** For each sent mail of [de, a[, the received mails of its thread dated before
 *  it, latest first. Only ids: they join a sent mail to a Triage run, and stay here. */
async function filsDesEnvoyes(boite: string, de: Date, a: Date): Promise<Map<string, string[]>> {
  const paires = await mpsPg()<{ envoye: string; recu: string }[]>`
    SELECT e.gmail_id AS envoye, r.gmail_id AS recu
    FROM mail_flux e
    JOIN mail_flux r ON r.boite = e.boite AND r.thread_id = e.thread_id AND r.sens = 'recu' AND r.le < e.le
    WHERE e.boite = ${boite} AND e.sens = 'envoye' AND e.le >= ${de} AND e.le < ${a} AND e.thread_id <> ''
    ORDER BY r.le DESC, r.gmail_id`
  const fils = new Map<string, string[]>()
  for (const p of paires) {
    const xs = fils.get(p.envoye)
    if (xs) xs.push(p.recu)
    else fils.set(p.envoye, [p.recu])
  }
  return fils
}

/** The mails of one mailbox over [deMs, aMs[ with their subject and their
 *  correspondent, classified exactly as the series read them (same columns,
 *  same threads): the list behind a chart part. */
export async function lireMailsListe(boite: string, deMs: number, aMs: number, triage: CategoriesTriage | null): Promise<MailListe[]> {
  const sql = mpsPg()
  const de = new Date(deMs)
  const a = new Date(aMs)
  const [mails, fils] = await Promise.all([
    sql<(LigneMailFlux & { objet: string | null; correspondant: string | null })[]>`
      SELECT ${sql.unsafe(COLONNES)}, objet, correspondant FROM mail_flux WHERE boite = ${boite} AND le >= ${de} AND le < ${a}`,
    filsDesEnvoyes(boite, de, a),
  ])
  return mails.map((r) => {
    // A sent mail borrows its thread's categories: it has no run of its own.
    const run = r.sens === 'recu' ? triage?.runs.get(r.gmail_id) : undefined
    return { ...versSerie(r, triage?.parMail ?? null, fils), objet: r.objet, correspondant: r.correspondant, runId: run?.id ?? null, corrige: run?.corrige ?? false }
  })
}

/** First day the sender of a sent mail is known (`charge_ops_repere`, written
 *  by migration 0101), null when nothing says. */
export async function expediteursDepuis(): Promise<string | null> {
  const [r] = await mpsPg()<{ jour: string }[]>`SELECT to_char(jour, 'YYYY-MM-DD') AS jour FROM charge_ops_repere WHERE cle = 'expediteurs'`
  return r?.jour ?? null
}

/** The rows of one mailbox behind a mail series over [deMs, aMs[. */
export async function lireMails(boite: string, deMs: number, aMs: number, categories: Map<string, string[]> | null): Promise<LectureMails> {
  const sql = mpsPg()
  const de = new Date(deMs)
  const a = new Date(aMs)
  const colonnes = sql.unsafe(COLONNES)
  const [mails, suivis, [bornes], fils, depuis] = await Promise.all([
    sql<LigneMailFlux[]>`SELECT ${colonnes} FROM mail_flux WHERE boite = ${boite} AND le >= ${de} AND le < ${a}`,
    // Received before the end, and still in the inbox or out of it since the start.
    sql<LigneMailFlux[]>`
      SELECT ${colonnes} FROM mail_flux
      WHERE boite = ${boite} AND sens = 'recu' AND le < ${a} AND (NOT archive OR archive_le >= ${de})`,
    sql<{ mails: string | null; archives: string | null }[]>`
      SELECT to_char(min(le) AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS mails,
             to_char(min(archive_le) AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS archives
      FROM mail_flux WHERE boite = ${boite}`,
    filsDesEnvoyes(boite, de, a),
    expediteursDepuis(),
  ])
  return {
    mails: mails.map((r) => versSerie(r, categories, fils)),
    suivis: suivis.map((r) => versSerie(r, null, null)),
    mailsDepuis: bornes?.mails ?? null,
    archivesDepuis: bornes?.archives ?? null,
    expediteursDepuis: depuis,
  }
}

// ── Writes ───────────────────────────────────────────────

export interface LectureEcritures {
  lignes: ActiviteSerie[]
  /** First day the app has a write aggregated. */
  depuis: string | null
}

/** The rows behind a write series over [du, au]: one account (`idutilisateur`,
 *  ID_TRICOBOT for Tricobot) or everyone (null). Each row's account is named by
 *  its key: a person, Tricobot, or CLE_AUTRES for a station or a device. */
export async function lireEcritures(scope: ChargeOpsScope, du: string, au: string, idutilisateur: number | null): Promise<LectureEcritures> {
  const sql = mpsPg()
  const [rows, [borne]] = await Promise.all([
    sql<{ jour: string; id: number; type_compte: string | null; ecran: string; ecritures: number; gestes: number; refus: number; propositions: number }[]>`
      SELECT to_char(a.jour, 'YYYY-MM-DD') AS jour, a.idutilisateur AS id, u.type_compte, a.ecran, a.ecritures, a.gestes, a.refus, a.propositions
      FROM activite_jour a LEFT JOIN utilisateur u ON u.idutilisateur = a.idutilisateur
      WHERE a.app = ${scope.app} AND a.jour >= ${du} AND a.jour <= ${au}
        ${idutilisateur === null ? sql`` : sql`AND a.idutilisateur = ${idutilisateur}`}`,
    sql<{ depuis: string | null }[]>`SELECT to_char(min(jour), 'YYYY-MM-DD') AS depuis FROM activite_jour WHERE app = ${scope.app}`,
  ])
  return {
    lignes: rows.map((r) => ({
      jour: r.jour,
      compte: Number(r.id) === ID_TRICOBOT ? CLE_TRICOBOT : r.type_compte === 'personne' ? clePersonne(Number(r.id)) : CLE_AUTRES,
      ecran: r.ecran,
      ecritures: r.ecritures,
      gestes: r.gestes,
      refus: r.refus,
      propositions: r.propositions,
    })),
    depuis: borne?.depuis ?? null,
  }
}
