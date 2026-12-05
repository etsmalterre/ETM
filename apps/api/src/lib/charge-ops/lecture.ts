// Console › « Charge opérationnelle »: what the routes read (routes/charge-ops.ts):
// the accounts of the left list, the rows behind the mail series and the write
// series, and each source's first day. The series themselves are pure (series.ts).
//
// ⚠️ Nothing read here leaves with a Gmail id nor an address other than a
// followed mailbox's own: the Gmail id only joins a mail to its Triage run.

import { lireRuns } from '../agents/store.js'
import { CATEGORIES, normaliserCategories } from '../agents/triage/categories.js'
import { TRIAGE_SLUG } from '../agents/triage/constantes.js'
import { mpsPg } from '../mps-pg.js'
import { BOITE_PARTAGEE, BOITES_CHARGE } from './boites.js'
import { ID_TRICOBOT, jourDe } from './regles.js'
import { SANS_TRIAGE, type ActiviteSerie, type MailSerie } from './series.js'

/** One mount's perimeter: an app's writes, and the mailboxes followed for it. */
export interface ChargeOpsScope {
  app: string
  boites: readonly string[]
  boitePartagee: string
}

export const CHARGE_OPS_ETM: ChargeOpsScope = { app: 'etm', boites: BOITES_CHARGE, boitePartagee: BOITE_PARTAGEE }

// ── Accounts ─────────────────────────────────────────────

export const CLE_EQUIPE = 'equipe'
export const CLE_PARTAGEE = 'partagee'
export const CLE_TRICOBOT = 'tricobot'
/** A write of an account that is not a person (a station, a device). */
export const CLE_AUTRES = 'autres'
export const clePersonne = (id: number) => `u${id}`

export interface Compte {
  /** `equipe`, `partagee`, `u<idutilisateur>` or `tricobot`: the `compte` of the series routes. */
  cle: string
  type: 'equipe' | 'boite' | 'personne' | 'tricobot'
  nom: string
  /** The followed mailbox this entry reads (its own address), null without one. */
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

/** The left list, in its order: the whole team, the shared mailbox, each
 *  person (by name), Tricobot. Each entry says what it has, so the screen only
 *  shows the tabs with data. */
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
    { cle: CLE_EQUIPE, type: 'equipe', nom: 'Toute l’équipe', boite: null, mails: false, ecritures: ecrivent.size > 0 },
    {
      cle: CLE_PARTAGEE, type: 'boite', nom: scope.boitePartagee.split('@')[0] + '@', boite: scope.boitePartagee,
      mails: boites.has(scope.boitePartagee), ecritures: false,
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
}

const versSerie = (r: LigneMailFlux, categories: Map<string, string[]> | null): MailSerie => ({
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
  categories: categories?.get(r.gmail_id) ?? null,
})

export interface CategoriesTriage {
  /** Gmail id → the categories that stand on the mail (a person's correction included). */
  parMail: Map<string, string[]>
  /** Paris day of the Triage's first run, null when it has none. */
  depuis: string | null
}

/** The Triage's categories, read from its runs (data/agents/runs-triage.json on
 *  the API host: a worktree API has none unless the file was copied). Never a
 *  second classification: `resultat.categories` is what stands, the model's or
 *  a person's correction. A mail triaged twice keeps its latest run. */
export async function categoriesTriage(): Promise<CategoriesTriage> {
  const parMail = new Map<string, string[]>()
  let premier: string | null = null
  for (const r of await lireRuns(TRIAGE_SLUG)) {
    const id = r.message?.id
    const cats = (r.resultat as { categories?: unknown } | undefined)?.categories
    // A triage that failed has a mail but no category: that mail has no run.
    if (!id || !Array.isArray(cats)) continue
    parMail.set(id, normaliserCategories(cats))
    if (premier === null || r.createdAt < premier) premier = r.createdAt
  }
  return { parMail, depuis: premier ? jourDe(Date.parse(premier)) : null }
}

/** The legend of the category series, in the catalog's order, « no run » last. */
export const LEGENDE_CATEGORIES: ReadonlyArray<{ cle: string; libelle: string }> = [
  ...CATEGORIES.map((c) => ({ cle: c.cle, libelle: c.libelle })),
  { cle: SANS_TRIAGE, libelle: 'Non trié' },
]

export interface LectureMails {
  mails: MailSerie[]
  suivis: MailSerie[]
  /** First Paris day the mailbox has a mail stored. */
  mailsDepuis: string | null
  /** First Paris day an archive of this mailbox was dated. */
  archivesDepuis: string | null
}

/** The rows of one mailbox behind a mail series over [deMs, aMs[. */
export async function lireMails(boite: string, deMs: number, aMs: number, categories: Map<string, string[]> | null): Promise<LectureMails> {
  const sql = mpsPg()
  const de = new Date(deMs)
  const a = new Date(aMs)
  const colonnes = sql`
    gmail_id, to_char(le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS jour, le, sens, automatique, interne, archive, archive_le,
    to_char(archive_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS archive_jour, traite_par, prepare_par_tricobot`
  const [mails, suivis, [bornes]] = await Promise.all([
    sql<LigneMailFlux[]>`SELECT ${colonnes} FROM mail_flux WHERE boite = ${boite} AND le >= ${de} AND le < ${a}`,
    // Received before the end, and still in the inbox or out of it since the start.
    sql<LigneMailFlux[]>`
      SELECT ${colonnes} FROM mail_flux
      WHERE boite = ${boite} AND sens = 'recu' AND le < ${a} AND (NOT archive OR archive_le >= ${de})`,
    sql<{ mails: string | null; archives: string | null }[]>`
      SELECT to_char(min(le) AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS mails,
             to_char(min(archive_le) AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS archives
      FROM mail_flux WHERE boite = ${boite}`,
  ])
  return {
    mails: mails.map((r) => versSerie(r, categories)),
    suivis: suivis.map((r) => versSerie(r, null)),
    mailsDepuis: bornes?.mails ?? null,
    archivesDepuis: bornes?.archives ?? null,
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
