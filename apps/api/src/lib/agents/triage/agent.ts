// Agent « Triage » — the top agent of contact@etsmalterre.com (decision
// Vincent 2026-10-05, inspired by MFProd's email-classifier). Every mail the
// mailbox receives is given one or more categories (categories.ts) by
// Mistral, labelled in Gmail under Tricobot/, and handed to the agent behind its
// category (transmission.ts: BL Ennoblisseur, Factures Ennoblisseur, Transport;
// Achats › Divers from isabelle@).
//
// Pipeline per mail: the whole thread (lireFil — the two messages before give
// context) → the sender's company from ETM's contacts (annuaire.ts) → one
// chatJson call with the categories as a strict enum (prompt.ts) → in
// « actif »: hand-off, then the Gmail labels (the sub-category of a BL or an
// invoice is the dyer the agent behind recognised).
//
// ⚠️ Scored « correct by default »: nobody confirms a triage. A person
// corrects the categories in Agents IA › Exécutions (correction.ts — the
// Triage's work IS the triage, so it is corrected there, by exception to
// « feedback where the work is done »), with why = échec. A correction hands
// the mail to the agent of a new category (MFProd's gap: it never did).
//
// What is read: received mail only (never what contact@ sent), from
// `startedAt` and at most the last 7 days (what came before: a pilot's
// reprise, reprise.ts) — the listing is paged, so a burst
// never pushes a mail out of reach (MFProd looked at the latest 50). A mail
// whose triage fails is retried on the next polls, 3 times at most.
//
// Mode « essai » classifies and stores the run, and writes nothing: no
// label, no hand-off.
//
// ONE Triage per mailbox (Vincent 2026-12-11, constantes.ts `TRIAGES`): every
// function takes the `BoiteTriage` it works for (contact@'s by default). A
// mailbox hands a mail only to the agents of its own `cibles` (isabelle@: the
// purchases to « Achats › Divers », 2026-12-14; a BL landing there is only
// labelled), and only contact@'s Triage tells the dyers' agents it read the
// mailbox (relais.ts).

import { chatJson } from '../../mistral.js'
import {
  ajouterLibelle,
  assurerLibelle,
  lireFil,
  listerTousMessages,
  retirerLibelle,
  type MessageComplet,
} from '../../gmail-reader.js'
import {
  ajouterRun,
  lireRuns,
  modifierRun,
  nouvelIdRun,
  type AgentMode,
  type AgentRun,
  type AgentState,
  type AgentVersion,
  type Auteur,
  type RunSource,
  type VersionInitiale,
} from '../store.js'
import { noteCourteDe } from '../notes-courtes.js'
import { TRIAGE_BOITE, TRIAGE_CONTACT, TRIAGE_SLUG, transmet, transmetA, triageDe, type BoiteTriage } from './constantes.js'
import { categorie, libelleActuel, libelleGmail, normaliserCategories, type Categorie } from './categories.js'
import { adresseDe, annuaire, identifier, type Organisation } from './annuaire.js'
import { entreeTriage, remplacer, TRIAGE_PROMPT_V1, TRIAGE_PROMPT_V3, TRIAGE_PROMPT_V4, TRIAGE_SCHEMA, type ReponseTriage } from './prompt.js'
import { DESTINATAIRES, sousCategorie, transmettre, type Destinataire, type Transmission } from './transmission.js'
import { noterReleveTriage } from './relais.js'
import { BL_ENNOBLISSEUR_SLUG } from '../bl-ennoblisseur.js'
import { ACHATS_SLUG } from '../achats/constantes.js'
import { libelleVisible } from '../libelles-tricobot.js'
import { archiverMailRegle } from '../flux-ennoblisseur/archivage-mail.js'

export { TRIAGE_SLUG, TRIAGE_BOITE, TRIAGE_CONTACT }
export type { BoiteTriage }

export const TRIAGE_VERSION_INITIALE: VersionInitiale = {
  model: 'mistral-small-latest',
  prompt: TRIAGE_PROMPT_V1,
  note: 'Version initiale — 14 catégories, calibrées sur une semaine de contact@ (29/09 – 05/10/2026).',
}

/** Shipped with the code, published from the Prompt tab (never automatically). */
export const TRIAGE_PROMPT_LIVRE: VersionInitiale = {
  model: 'mistral-small-latest',
  prompt: TRIAGE_PROMPT_V3,
  note: noteCourteDe('triage', 3),
}

/** The first version of a Triage on another mailbox: contact@'s prompt in
 *  service (v3), naming its own mailbox (Vincent 2026-12-11: the same
 *  categories to start with; it diverges by versions). */
export function versionInitialeBoite(boite: string): VersionInitiale {
  return {
    model: 'mistral-small-latest',
    prompt: remplacer(TRIAGE_PROMPT_V3, 'la boîte contact@etsmalterre.com', `la boîte ${boite}`),
    note: `Version initiale — le prompt v3 du Triage de contact@, pour la boîte ${boite}.`,
  }
}

/** Shipped for a mailbox whose purchases Tricobot follows (lib/agents/achats/,
 *  Vincent 2026-12-14): v4, with the category « Achat ». Offered in its Prompt
 *  tab until a pilot publishes it; without it no mail is sorted « Achat » and
 *  the Triage hands nothing to the agent « Achats › Divers ». */
export function versionLivreeBoite(boite: string): VersionInitiale {
  return {
    model: 'mistral-small-latest',
    prompt: remplacer(TRIAGE_PROMPT_V4, 'la boîte contact@etsmalterre.com', `la boîte ${boite}`),
    note: NOTE_TRIAGE_ACHAT,
  }
}

export const NOTE_TRIAGE_ACHAT = 'Nouvelle catégorie Achat : le suivi d’un achat en ligne (commande, expédition, livraison) n’est plus indésirable ni transport : ces mails sont transmis à l’agent Achats › Divers.'

/** A new mail older than this is never triaged (the agent was off, or it is a backfill). */
const FENETRE_MS = 7 * 86_400_000
/** Mails triaged per poll, oldest first (the rest waits for the next minute). */
const MAX_PAR_RELEVE = 25
/** A triage or a hand-off that fails is retried this many times in all. */
export const MAX_TENTATIVES = 3

export interface CorrectionTriage {
  avant: string[]
  apres: string[]
  commentaire: string
  par: Auteur
  le: string
}

/** What a Triage run stores in `resultat` (read by the web screen). The mail
 *  body is NOT stored (it stays in Gmail, GET /runs/:id/mail reads it). */
export interface ResultatTriage {
  expediteur: { adresse: string; organisation: Organisation | null }
  a: string
  cc: string
  piecesJointes: string[]
  /** The first lines of the body, for the list's tooltip. */
  extrait: string
  raison: string
  /** What the model chose. */
  categoriesAgent: string[]
  /** What stands (the model's, or a person's correction). */
  categories: string[]
  sousCategories: Record<string, string | null>
  transmissions: Transmission[]
  /** Gmail label names applied (actif only). */
  libelles: string[]
  erreurLibelles: string | null
  corrections: CorrectionTriage[]
}

export const resultatTriage = (r: AgentRun) => r.resultat as unknown as ResultatTriage

const libellesCategories = (cles: readonly string[]) => cles.map((c) => categorie(c)?.libelle ?? c)

export function resumeTriage(res: Pick<ResultatTriage, 'categories' | 'sousCategories'>, sujet: string): string {
  const cats = res.categories.map((c) => {
    const sc = res.sousCategories[c]
    return `${categorie(c)?.libelle ?? c}${sc ? ` (${sc})` : ''}`
  })
  return `${cats.join(' + ')} — ${sujet || '(sans objet)'}`
}

// ── Gmail labels ─────────────────────────────────────────

/** Set the mail's Tricobot/ labels to `voulus`: add the missing ones, remove
 *  those of the previous triage that no longer stand. `avant` may come from a
 *  run stored before the rename (« ETM/… »): read as today's name, never
 *  looked up as is (that would create an empty « ETM/X »). Best effort:
 *  returns the labels now on the mail and the error, if any. */
async function poserLibelles(t: BoiteTriage, messageId: string, voulus: readonly string[], avantStocke: readonly string[]): Promise<{ libelles: string[]; erreur: string | null }> {
  const avant = [...new Set(avantStocke.map(libelleActuel))]
  const visible = (nom: string) => libelleVisible(nom, t.cibles.includes(ACHATS_SLUG))
  try {
    for (const nom of avant.filter((x) => !voulus.includes(x))) await retirerLibelle(t.boite, messageId, await assurerLibelle(t.boite, nom, visible))
    for (const nom of voulus.filter((x) => !avant.includes(x))) await ajouterLibelle(t.boite, messageId, await assurerLibelle(t.boite, nom, visible))
    return { libelles: [...voulus], erreur: null }
  } catch (err) {
    const erreur = err instanceof Error ? err.message : String(err)
    console.error(`[agents] ${t.slug}: labels failed for ${messageId}:`, erreur)
    return { libelles: [...avant], erreur }
  }
}

/** Labels, sub-categories and hand-offs of a set of categories on one mail.
 *  Hands over only the categories not handed yet (`deja`), and only to the
 *  agents this mailbox hands to (`cibles`; elsewhere the sub-category comes
 *  from the sender). `triageRun`: the run that sorted the mail. */
async function appliquer(
  t: BoiteTriage,
  cles: readonly string[],
  messageId: string,
  org: Organisation | null,
  deja: readonly Transmission[],
  par: Auteur | null,
  message: MessageComplet | undefined,
  destinataires: Record<string, Destinataire>,
  triageRun: string,
): Promise<{ transmissions: Transmission[]; sousCategories: Record<string, string | null> }> {
  const transmissions: Transmission[] = []
  const cats = cles.map(categorie).filter((c): c is Categorie => !!c)
  for (const c of cats) {
    if (!transmetA(t, c.cible)) continue
    const fait = deja.some((x) => x.agent === c.cible && (x.statut === 'transmis' || x.statut === 'deja_traite'))
    if (!fait) transmissions.push(await transmettre(c, messageId, { triage: t, par, message, destinataires, expediteur: org, triageRun }))
  }
  const toutes = [...deja, ...transmissions]
  const sousCategories: Record<string, string | null> = {}
  for (const c of cats) sousCategories[c.cle] = await sousCategorie(c, org, toutes, destinataires)
  return { transmissions, sousCategories }
}

// ── One mail ─────────────────────────────────────────────

export interface ContexteTriage {
  mode: AgentMode
  version: AgentVersion
  source: RunSource
  lancePar: Auteur | null
  /** Replay: the run is returned, never stored, nothing written (mode must be essai). */
  simulation?: boolean
  /** Reprise: the labels are set as in « actif », the run is returned and the
   *  caller stores it (by batch, ajouterRuns). */
  differe?: boolean
  destinataires?: Record<string, Destinataire>
  /** The mailbox triaged; contact@'s by default. */
  triage?: BoiteTriage
}

/** Triage one message of the mailbox. Throws when Gmail or Mistral fails (the
 *  poll records an « erreur » run). */
export async function trierMessage(messageId: string, threadId: string, ctx: ContexteTriage): Promise<AgentRun> {
  if (ctx.simulation && ctx.mode === 'actif') throw new Error('simulation en mode actif')
  const t0 = Date.now()
  const t = ctx.triage ?? TRIAGE_CONTACT
  const fil = await lireFil(t.boite, threadId)
  const i = fil.findIndex((x) => x.id === messageId)
  if (i < 0) throw new Error(`message ${messageId} introuvable dans son fil`)
  const m = fil[i]
  const org = identifier(m.de, await annuaire())
  const r = await chatJson({
    model: ctx.version.model,
    system: ctx.version.prompt,
    user: entreeTriage(m, org, fil.slice(0, i)),
    schemaName: 'triage_mail',
    schema: TRIAGE_SCHEMA,
  })
  const rep = r.data as Partial<ReponseTriage>
  const categories = normaliserCategories(rep.categories ?? [])
  const res: ResultatTriage = {
    expediteur: { adresse: adresseDe(m.de), organisation: org },
    a: m.a,
    cc: m.cc,
    piecesJointes: m.piecesJointes.map((p) => p.nom),
    extrait: m.texte.replace(/\s+/g, ' ').slice(0, 300),
    raison: String(rep.raison ?? '').trim(),
    categoriesAgent: categories,
    categories,
    sousCategories: {},
    transmissions: [],
    libelles: [],
    erreurLibelles: null,
    corrections: [],
  }
  const id = nouvelIdRun()
  const destinataires = ctx.destinataires ?? DESTINATAIRES
  if (ctx.mode === 'actif') {
    const a = await appliquer(t, categories, m.id, org, [], ctx.lancePar, m, destinataires, id)
    res.transmissions = a.transmissions
    res.sousCategories = a.sousCategories
    const l = await poserLibelles(t, m.id, categories.map((c) => libelleGmail(categorie(c)!, a.sousCategories[c])), [])
    res.libelles = l.libelles
    res.erreurLibelles = l.erreur
  } else {
    // essai: the sub-category from the sender only (no agent read the PDF).
    for (const c of categories) res.sousCategories[c] = await sousCategorie(categorie(c)!, org, [], destinataires)
  }
  const run: AgentRun = {
    id,
    slug: t.slug,
    createdAt: new Date().toISOString(),
    source: ctx.source,
    mode: ctx.mode,
    lancePar: ctx.lancePar,
    message: { id: m.id, threadId: m.threadId, de: m.de, sujet: m.sujet, date: m.date },
    fichiers: [],
    version: ctx.version.version,
    model: ctx.version.model,
    statut: 'trie',
    resultat: res as unknown as Record<string, unknown>,
    resume: resumeTriage(res, m.sujet),
    coutUsd: r.usd,
    dureeMs: Date.now() - t0,
  }
  if (!ctx.simulation && !ctx.differe) {
    await ajouterRun(run)
    // A BL Tricobot received alone: its mail leaves the inbox now that this run says the
    // mail was nothing but a BL (flux-ennoblisseur/archivage-mail.ts reads it).
    if (res.transmissions.some((x) => x.agent === BL_ENNOBLISSEUR_SLUG && x.statut === 'transmis')) await archiverMailRegle(m.id)
  }
  return run
}

// ── Mailbox polling ──────────────────────────────────────

/** The mails a poll must (still) triage: not triaged yet, or only failed
 *  fewer than MAX_TENTATIVES times. Pure (tests). */
export function aTrier(ids: ReadonlyArray<{ id: string; threadId: string }>, runs: readonly AgentRun[]): Array<{ id: string; threadId: string }> {
  const echecs = new Map<string, number>()
  const faits = new Set<string>()
  for (const r of runs) {
    const mid = r.message?.id
    if (!mid) continue
    if (r.statut === 'erreur') echecs.set(mid, (echecs.get(mid) ?? 0) + 1)
    else faits.add(mid)
  }
  return ids.filter((x) => !faits.has(x.id) && (echecs.get(x.id) ?? 0) < MAX_TENTATIVES)
}

/** Read the mailbox: every new received mail since the agent started (7 days
 *  at most), oldest first, MAX_PAR_RELEVE per poll. */
export async function sonderBoite(state: AgentState, version: AgentVersion, lancePar: Auteur | null = null, t: BoiteTriage = TRIAGE_CONTACT): Promise<AgentRun[]> {
  if (state.mode === 'off' || !state.startedAt) return []
  const depuis = Math.max(new Date(state.startedAt).getTime(), Date.now() - FENETRE_MS)
  const q = `after:${Math.floor(depuis / 1000)} -in:sent -in:drafts -in:chats -in:spam -in:trash`
  const liste = await listerTousMessages(t.boite, q, 2000)
  const nouveaux = aTrier(liste, await lireRuns(t.slug)).reverse().slice(0, MAX_PAR_RELEVE)
  const runs: AgentRun[] = []
  for (const x of nouveaux) {
    try {
      runs.push(await trierMessage(x.id, x.threadId, { mode: state.mode, version, source: 'gmail', lancePar, triage: t }))
    } catch (err) {
      const erreur = err instanceof Error ? err.message : String(err)
      console.error(`[agents] ${t.slug}: ${x.id} failed:`, erreur)
      const run: AgentRun = {
        id: nouvelIdRun(), slug: t.slug, createdAt: new Date().toISOString(), source: 'gmail', mode: state.mode, lancePar,
        message: { id: x.id, threadId: x.threadId, de: '', sujet: '', date: '' }, fichiers: [], version: version.version, model: version.model,
        statut: 'erreur', erreur, resultat: {}, resume: `Tri impossible : ${erreur.slice(0, 200)}`, coutUsd: 0, dureeMs: 0,
      }
      await ajouterRun(run)
      runs.push(run)
    }
  }
  if (state.mode === 'actif' && transmet(t)) await relancer(t, lancePar)
  // contact@ was read: the agents behind it keep leaving it to the Triage (relais.ts).
  if (t.slug === TRIAGE_CONTACT.slug) noterReleveTriage()
  return runs
}

/** Hand-offs that failed (the agent behind crashed, Gmail timed out) are
 *  retried on the next polls of that mailbox, for 3 days, MAX_TENTATIVES times in all. */
async function relancer(t: BoiteTriage, par: Auteur | null, destinataires: Record<string, Destinataire> = DESTINATAIRES): Promise<void> {
  const limite = Date.now() - 3 * 86_400_000
  const runs = (await lireRuns(t.slug)).filter((r) => r.mode === 'actif' && Date.parse(r.createdAt) > limite
    && resultatTriage(r).transmissions?.some((x) => x.statut === 'erreur' && x.tentatives < MAX_TENTATIVES))
  for (const r of runs) {
    const res = resultatTriage(r)
    const nouvelles: Transmission[] = []
    for (const x of res.transmissions) {
      const c = categorie(x.categorie)
      if (x.statut !== 'erreur' || x.tentatives >= MAX_TENTATIVES || !c || !res.categories.includes(c.cle) || !transmetA(t, c.cible)) { nouvelles.push(x); continue }
      nouvelles.push(await transmettre(c, r.message!.id, { triage: t, par, destinataires, tentatives: x.tentatives + 1, expediteur: res.expediteur.organisation, triageRun: r.id }))
    }
    const sousCategories: Record<string, string | null> = {}
    for (const cle of res.categories) sousCategories[cle] = await sousCategorie(categorie(cle)!, res.expediteur.organisation, nouvelles, destinataires)
    const l = await poserLibelles(t, r.message!.id, res.categories.map((c) => libelleGmail(categorie(c)!, sousCategories[c])), res.libelles)
    await modifierRun(t.slug, r.id, (x) => {
      const y = resultatTriage(x)
      y.transmissions = nouvelles
      y.sousCategories = sousCategories
      y.libelles = l.libelles
      y.erreurLibelles = l.erreur
      x.resume = resumeTriage(y, x.message?.sujet ?? '')
    })
  }
}

// ── Correction ───────────────────────────────────────────

export class CorrectionInvalide extends Error {}

/** A correction hands the mail to the new category's agent only while the
 *  mail is this young. ⚠️ Since 2026-12-05 the Triage is also corrected from
 *  the console's « Charge opérationnelle », on mails of any age: correcting a
 *  two-month-old mail to « BL ennoblisseur » while reading statistics must not
 *  send that old BL to the BL agent today (Vincent 2026-12-05; the number of
 *  days is provisional, his to fix). */
export const CORRECTION_TRANSMET_JOURS = 7

/** Whether correcting this run would hand its mail to the agent behind a new
 *  category: an « actif » run, on a mail received at most
 *  CORRECTION_TRANSMET_JOURS ago (Gmail's own date; the run's when unreadable).
 *  ONE rule: corrigerTriage obeys it, the run's GET tells the dialogs. */
export function correctionTransmet(run: Pick<AgentRun, 'mode' | 'message' | 'createdAt'> & { slug?: string }, maintenant: number = Date.now()): boolean {
  if (run.mode !== 'actif') return false
  // A mailbox that hands nothing over never does on a correction either. One that does
  // hands a corrected mail to the agents of its own `cibles` only (appliquer).
  const t = run.slug !== undefined ? triageDe(run.slug) : undefined
  if (t && !transmet(t)) return false
  const recu = Date.parse(run.message?.date ?? '')
  const le = Number.isFinite(recu) ? recu : Date.parse(run.createdAt)
  return maintenant - le <= CORRECTION_TRANSMET_JOURS * 86_400_000
}

const RAISON_TROP_ANCIEN = `mail de plus de ${CORRECTION_TRANSMET_JOURS} jours : une correction ne le transmet plus`

const memes = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x))

/** A person changes a run's categories (Agents IA › Exécutions, the Gmail
 *  extension, the console's mail list). The new categories stand, the Gmail
 *  labels follow, and a new category's agent gets the mail (an « actif » run
 *  on a recent mail only, `correctionTransmet`: on an older mail everything
 *  else happens the same, and the hand-over that did not happen is kept on the
 *  run as « non transmis » with its reason). The score: échec with why — back to
 *  the model's own categories = the correction is withdrawn (no score).
 *  What an agent already did for a category now removed is NOT undone: the
 *  answer lists it (`dejaTraites`) for the person to handle there.
 *
 *  `remplace` (Vincent 2026-12-07: a correction given the wrong way round):
 *  the author of the run's LATEST correction amends it in place instead of
 *  stacking a second one. The entry keeps its `avant` (what stood before that
 *  correction) and takes the new categories, why, author and date. The same
 *  categories are allowed then (the why alone changes: no label nor hand-over
 *  work); new ones move the labels and the hand-overs from what stands now,
 *  exactly as a correction does. Back to the model's categories = no score,
 *  the entry stays (as a plain return keeps its own). */
export async function corrigerTriage(
  runId: string,
  cles: readonly string[],
  commentaire: string,
  par: Auteur,
  destinataires: Record<string, Destinataire> = DESTINATAIRES,
  maintenant: number = Date.now(),
  options: { remplace?: boolean; triage?: BoiteTriage } = {},
): Promise<{ run: AgentRun; dejaTraites: Transmission[] } | null> {
  const t = options.triage ?? TRIAGE_CONTACT
  const avant = (await lireRuns(t.slug)).find((r) => r.id === runId)
  if (!avant) return null
  if (avant.statut !== 'trie') throw new CorrectionInvalide('Seul un mail trié se corrige.')
  const res = resultatTriage(avant)
  const apres = normaliserCategories(cles)
  const remplace = options.remplace === true
  const derniere = res.corrections?.at(-1)
  if (remplace) {
    if (!derniere) throw new CorrectionInvalide('Ce mail n’a pas de correction à modifier.')
    if (derniere.par?.id !== par.id) throw new CorrectionInvalide('Seul l’auteur de la dernière correction peut la modifier.')
  }
  const inchangees = memes(apres, res.categories)
  if (inchangees && !remplace) throw new CorrectionInvalide('Ce sont déjà ses catégories.')
  const retour = memes(apres, res.categoriesAgent)
  if (!retour && !commentaire.trim()) throw new CorrectionInvalide('Une correction de Tricobot se donne avec un pourquoi.')
  const messageId = avant.message!.id
  const org = res.expediteur.organisation

  let transmissions: Transmission[] = []
  let sousCategories: Record<string, string | null> = res.sousCategories
  let libelles = res.libelles
  let erreurLibelles = res.erreurLibelles
  if (inchangees) {
    // A why-only amendment: labels and hand-overs stand as they are.
  } else if (correctionTransmet(avant, maintenant)) {
    const a = await appliquer(t, apres, messageId, org, res.transmissions, par, undefined, destinataires, runId)
    transmissions = a.transmissions
    sousCategories = a.sousCategories
  } else {
    // An « actif » run on an old mail: what was not handed over is said on the run.
    if (avant.mode === 'actif') {
      const le = new Date(maintenant).toISOString()
      for (const cle of apres) {
        const c = categorie(cle)
        if (!c || !transmetA(t, c.cible) || res.transmissions.some((x) => x.agent === c.cible && (x.statut === 'transmis' || x.statut === 'deja_traite'))) continue
        transmissions.push({
          categorie: c.cle, agent: c.cible, nom: destinataires[c.cible]?.nom ?? c.cible, le,
          statut: 'non_transmis', raison: RAISON_TROP_ANCIEN, runs: [], tentatives: 0,
        })
      }
    }
    sousCategories = {}
    for (const c of apres) sousCategories[c] = await sousCategorie(categorie(c)!, org, res.transmissions, destinataires)
  }
  if (avant.mode === 'actif' && !inchangees) {
    const l = await poserLibelles(t, messageId, apres.map((c) => libelleGmail(categorie(c)!, sousCategories[c])), res.libelles)
    libelles = l.libelles
    erreurLibelles = l.erreur
  }
  const dejaTraites = inchangees ? [] : res.transmissions.filter((x) => x.statut === 'transmis' && !apres.includes(x.categorie))
  const le = new Date().toISOString()
  const run = await modifierRun(t.slug, runId, (x) => {
    const y = resultatTriage(x)
    const anciennes = y.corrections ?? []
    y.corrections = remplace
      ? [...anciennes.slice(0, -1), { avant: anciennes.at(-1)!.avant, apres, commentaire: commentaire.trim(), par, le }]
      : [...anciennes, { avant: y.categories, apres, commentaire: commentaire.trim(), par, le }]
    y.categories = apres
    y.sousCategories = sousCategories
    y.transmissions = [...y.transmissions, ...transmissions]
    y.libelles = libelles
    y.erreurLibelles = erreurLibelles
    x.resume = resumeTriage(y, x.message?.sujet ?? '')
    // The score lives on the run (lib/agents/retours.ts shape): binary, the
    // why is what the next prompt version is written from.
    x.evaluation = retour ? null : { note: 'echec', commentaire: commentaire.trim(), par, le }
  })
  if (!run) return null
  console.log(`[agents] ${t.slug}: run ${runId} ${remplace ? 'correction amended' : 'corrected'} by ${par.nom}: ${libellesCategories(res.categories).join(' + ')} → ${libellesCategories(apres).join(' + ')}`)
  return { run, dejaTraites }
}
