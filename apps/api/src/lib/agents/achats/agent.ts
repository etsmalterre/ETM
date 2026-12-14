// Agent « Achats divers » (Vincent 2026-12-14): Tricobot follows the online
// purchases of a mailbox (Isabelle's first) from the merchants' mails: order
// confirmed, shipped, out for delivery, delivered. He « takes the
// information » (writes the purchase in ETM, tables achat_divers /
// achat_divers_mail) and archives the mail. The dashboard widget « Suivi des
// achats » lists the purchases under way.
//
// Where its mails come from: the Triage of the mailbox (one reader per
// mailbox). It reads the Triage's runs sorted « Achat » (category `achat`,
// no hand-off: a Triage that only labels stays one) and reads each mail once.
//
// One skill, one point per mail (claude_doc/agents_autonomie.md § 10):
//   observation  he reads and records what he WOULD do; nothing in ETM, nothing
//                in Gmail, nobody sees him. A pilot judges his runs in Agents IA.
//   supervisé    he proposes, on top of the mail in Gmail (the extension), with
//                ONE question per measure (Vincent 2026-12-14):
//                - no doubt: « J'ai lu ce mail. J'y ai pris cette information :
//                  … Est-ce correct ? ». Oui = written and archived; Non =
//                  « Qu'est-ce qui n'est pas correct ? », nothing written, the
//                  mail stays, the why is kept (the next version is written
//                  from them). That answer is his Fiabilité.
//                - a doubt: « En autonomie, je n'aurais pas traité ce mail sans
//                  toi. J'aurais bien fait ? » Oui / Non with why (his
//                  Discernement), then what to do with the mail (record it, or
//                  leave it), sent together.
//                Nothing enters ETM before the answer.
//   autonomie    the share drawn (store.ts `tirerCompetence`) of the mails he
//                has no doubt on is written and archived alone; the rest is
//                asked as in supervisé. A doubt always wins.
// A doubt (the model's `certain: false`, or a check of the code: lecture.ts
// `verifier`, etat.ts `rapprocher`) makes the point an « aide »: he says why
// and asks.
//
// ⚠️ The mailbox is confidential (triage/constantes.ts `lecteurs`): what he
// read is its readers' only (triage/acces.ts `lecteurAgent`, `masquerRun`).
// ⚠️ A mail is archived in production only: a dev API never moves real mail.

import type { BilanObservation } from '../flux-ennoblisseur/observation.js'
import { chatJson } from '../../mistral.js'
import { archiverMessage, desarchiverMessage, lireFil } from '../../gmail-reader.js'
import type { PointMesure, StatutPoint } from '../competences.js'
import { enregistrerRetour } from '../retours.js'
import {
  ajouterRun, etatCompetence, lireEtat, lireRuns, modePlafonne, modifierRun, noteBinaire, nouvelIdRun, tirerCompetence, versionActive,
  type AgentRun, type AgentState, type AgentVersion, type Auteur, type RunSource, type RunStatut, type VersionInitiale,
} from '../store.js'
import type { BoiteTriage } from '../triage/constantes.js'
import { ACHATS_NOM, ACHATS_SLUG, ACHATS_TRIAGES, CATEGORIE_ACHAT, COMPETENCE_SUIVI, boiteDesAchats, essaiDev } from './constantes.js'
import {
  achat as lireAchat, creerPoint, ecrire, EcritureImpossible, noterReponse, noterSeul, oublierPoint, point as lirePoint, pointsDesMessages, pointsDuFil, rapprochement, retirer,
  type Achat, type ModePoint, type PointAchat,
} from './db.js'
import { LIBELLE_STATUT } from './etat.js'
import { ACHAT_PROMPT_V1, ACHAT_SCHEMA, informationLecture, normaliserLecture, objetLecture, phraseLecture, verifier, type LectureAchat } from './lecture.js'

export { ACHATS_NOM, ACHATS_SLUG, COMPETENCE_SUIVI }

export const ACHATS_VERSION_INITIALE: VersionInitiale = {
  model: 'mistral-medium-latest',
  prompt: ACHAT_PROMPT_V1,
  note: 'Version initiale : lit les mails des marchands (commande, expédition, livraison, retard, annulation) et suit chaque achat dans ETM.',
}

/** A mail older than this is never read (the agent was off). */
const FENETRE_MS = 7 * 86_400_000
/** Mails read per poll, oldest first. */
const MAX_PAR_RELEVE = 15
/** A reading that fails is retried this many times in all. */
export const MAX_TENTATIVES = 3
/** The mail's text given to the model, at most. */
const TEXTE_MAX = 12_000

/** The point of a run as the run carries it (mirrored from achat_divers_mail at each
 *  change): the Exécutions list and the measures read it without the database. */
export interface PointDuRun {
  id: number
  decision: 'saisie' | 'aide'
  statut: StatutPoint
  autonome: boolean
  douteJustifie: boolean | null
}

/** What a run stores in `resultat`. The mail's body is NOT stored (it stays in Gmail). */
export interface ResultatAchat {
  boite: string
  /** The Triage run that sorted the mail « Achat ». */
  triageRun: string | null
  lecture: LectureAchat | null
  /** Why he asks, one sentence each; empty when he has no doubt. */
  doutes: string[]
  /** What he says of the mail, in one line. */
  phrase: string
  /** The purchase the mail goes on, known when he read it (null: a new one, or none). */
  idachat: number | null
  nouveau: boolean
  point: PointDuRun | null
}

export const resultatAchat = (run: AgentRun) => run.resultat as unknown as ResultatAchat

/** The skill's mode as it runs. Its default is « off »: a pilot starts it in observation. */
export const modeSuivi = (state: AgentState) => modePlafonne(state.mode, etatCompetence(state, COMPETENCE_SUIVI, 'off').mode)

/** The Paris day ('YYYY-MM-DD') of an ISO date. */
export const jourParis = (iso: string): string => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' })

/** What the model is given: the mail's day (to resolve « aujourd'hui »), its sender, subject and text. Pure. */
export function entreeAchat(m: { de: string; sujet: string; date: string; texte: string }): string {
  const jour = jourParis(m.date)
  const nomJour = new Date(m.date).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long' })
  return `Date du mail : ${jour} (${nomJour})\nExpéditeur : ${m.de}\nObjet : ${m.sujet}\n\nTexte du mail :\n\n${m.texte.slice(0, TEXTE_MAX)}`
}

// ── Points and measures ──────────────────────────────────

/** The point a run brings, as the measures read it. In observation the pilot's score
 *  on the run judges it (saisie: was the reading right; aide: was asking right). Pure. */
export function pointsDuRun(run: AgentRun): PointMesure[] {
  const p = resultatAchat(run).point
  if (!p || run.source === 'essai_manuel' || run.statut === 'erreur' || run.statut === 'ignore') return []
  if (run.mode === 'essai') {
    const note = run.evaluation ? noteBinaire(run.evaluation.note) : null
    if (p.decision === 'aide') {
      return [{ decision: 'aide', statut: note ? 'resolue' : 'observation', douteJustifie: note ? note === 'reussite' : null, le: run.createdAt, proposition: null, observation: true }]
    }
    return [{ decision: 'saisie', statut: !note ? 'observation' : note === 'reussite' ? 'validee' : 'corrigee', le: run.createdAt, observation: true }]
  }
  if (p.decision === 'aide') return [{ decision: 'aide', statut: p.statut, douteJustifie: p.douteJustifie, le: run.createdAt, proposition: null }]
  return [{ decision: 'saisie', statut: p.statut, le: run.createdAt, ...(p.autonome ? { autonome: true } : {}) }]
}

/** The skill's bilan in observation (Agents IA › Score). Nothing is typed in ETM to compare
 *  his reading with: a pilot who reads the mailbox says, on the run, whether he read the mail
 *  right. Accord = read right; a doubt (« aurait demandé ») is counted apart, never judged.
 *  Given masked runs (a non-reader), the gaps carry no words. Pure. */
export function bilanObservationAchats(runs: readonly AgentRun[], version: number | null): BilanObservation {
  const lus = runs.filter((r) => r.mode === 'essai' && r.source !== 'essai_manuel' && r.statut !== 'erreur' && r.statut !== 'ignore'
    && !!resultatAchat(r).point && (version === null || r.version === version))
  const p = { compares: 0, accords: 0, desaccords: 0, omissions: 0, aides: 0, enAttente: 0 }
  const ecarts: BilanObservation['ecarts'] = []
  for (const r of [...lus].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const res = resultatAchat(r)
    if (res.point!.decision === 'aide') { p.aides++; continue }
    if (!r.evaluation) { p.enAttente++; continue }
    p.compares++
    if (noteBinaire(r.evaluation.note) === 'reussite') { p.accords++; continue }
    p.desaccords++
    if (ecarts.length < 20) ecarts.push({ le: r.evaluation.le, quoi: r.message?.sujet || 'Mail d’achat', type: 'desaccord', agent: res.phrase || null, personne: r.evaluation.commentaire || null, citation: res.lecture?.citation ?? '' })
  }
  return { mails: { recus: lus.length, lus: lus.length, attente: p.enAttente, sansReaction: 0 }, points: p, ecarts, dernierePasse: null }
}

/** Every point of a version of the skill (null = every version). */
export async function pointsAchats(runs: readonly AgentRun[], version: number | null): Promise<PointMesure[]> {
  return runs.filter((r) => version === null || r.version === version).flatMap(pointsDuRun)
}

/** What a run is about, in a word (the runs list's « Référence »). */
export function referenceAchat(run: AgentRun): string | null {
  const l = resultatAchat(run).lecture
  if (!l || l.type === 'autre') return null
  return [l.marchand, l.numeroCommande].filter(Boolean).join(' ') || null
}

const miroir = (p: Pick<PointAchat, 'id' | 'decision' | 'statut' | 'mode' | 'douteJustifie'>): PointDuRun => ({
  id: p.id, decision: p.decision, statut: p.statut, autonome: p.mode === 'autonome', douteJustifie: p.douteJustifie,
})

/** Mirror the stored point on its run, with the run's statut when it changed. */
async function refleter(idpoint: number, statutRun?: RunStatut, verification?: AgentRun['verification']): Promise<void> {
  const p = await lirePoint(idpoint)
  if (!p) return
  await modifierRun(ACHATS_SLUG, p.runId, (r) => {
    r.resultat = { ...r.resultat, point: miroir(p), idachat: p.idachat }
    if (statutRun) r.statut = statutRun
    if (verification) r.verification = verification
  })
}

// ── Archiving ────────────────────────────────────────────

const enProduction = () => process.env.NODE_ENV === 'production'

/** Archive the mail in Gmail. Production only: a dev API never moves real mail.
 *  Never throws: a mail that could not be archived stays in the inbox, and the
 *  point says so (`archive` false). */
async function archiver(boite: string, messageId: string): Promise<boolean> {
  if (!enProduction()) return false
  try {
    await archiverMessage(boite, messageId)
    return true
  } catch (err) {
    console.error(`[agents] ${ACHATS_SLUG}: archive of ${messageId} failed:`, err instanceof Error ? err.message : err)
    return false
  }
}

async function desarchiver(boite: string, messageId: string): Promise<void> {
  if (!enProduction()) return
  try { await desarchiverMessage(boite, messageId) } catch (err) {
    console.error(`[agents] ${ACHATS_SLUG}: unarchive of ${messageId} failed:`, err instanceof Error ? err.message : err)
  }
}

// ── Reading one mail ─────────────────────────────────────

export interface ContexteAchat {
  triage: BoiteTriage
  /** The skill's mode as it runs (never « off » here). */
  mode: 'essai' | 'supervise' | 'autonomie'
  version: AgentVersion
  source: RunSource
  lancePar: Auteur | null
  triageRun: string | null
}

/** Read one mail of a followed mailbox. Throws when Gmail, Mistral or the
 *  database fails (the poll records an « erreur » run and retries). */
export async function lireMailAchat(messageId: string, threadId: string, ctx: ContexteAchat): Promise<AgentRun> {
  const t0 = Date.now()
  const boite = ctx.triage.boite
  const fil = await lireFil(boite, threadId)
  const m = fil.find((x) => x.id === messageId)
  if (!m) throw new Error(`message ${messageId} introuvable dans son fil`)
  const r = await chatJson({ model: ctx.version.model, system: ctx.version.prompt, user: entreeAchat(m), schemaName: 'achat_mail', schema: ACHAT_SCHEMA })
  const lecture = normaliserLecture(r.data)
  const verdict = verifier(lecture, `${m.sujet}\n${m.texte}`, jourParis(m.date))
  const id = nouvelIdRun()
  const res: ResultatAchat = { boite, triageRun: ctx.triageRun, lecture, doutes: [], phrase: phraseLecture(lecture, '', jourParis(m.date)), idachat: null, nouveau: false, point: null }
  let statut: RunStatut = 'ignore'
  if (verdict.decision !== 'rien') {
    const rap = await rapprochement(boite, lecture)
    res.idachat = rap.idachat
    res.nouveau = rap.nouveau
    res.doutes = [...verdict.doutes, ...(rap.doute ? [rap.doute] : [])]
    res.phrase = phraseLecture(lecture, rap.achat?.designation ?? '', jourParis(m.date))
    const decision = res.doutes.length ? 'aide' : 'saisie'
    // A doubt always wins: the draw is only made for a mail he has no doubt on.
    const seul = ctx.mode === 'autonomie' && decision === 'saisie' && (await tirerCompetence(ACHATS_SLUG, ACHATS_VERSION_INITIALE, COMPETENCE_SUIVI, 'off'))
    const mode: ModePoint = ctx.mode === 'essai' ? 'observation' : seul ? 'autonome' : 'supervise'
    const idpoint = await creerPoint({
      boite, messageId: m.id, threadId: m.threadId, mailLe: m.date, sujet: m.sujet.slice(0, 300), runId: id, version: ctx.version.version,
      mode, decision, lecture, doutes: res.doutes, statut: ctx.mode === 'essai' ? 'observation' : 'a_revoir',
    })
    // Read, nothing written yet: in observation nobody is asked, in supervisé the person is asked
    // in Gmail. Never « à vérifier »: that is a pilot's task in Agents IA, and there is none here.
    statut = 'simule'
    res.point = { id: idpoint, decision, statut: ctx.mode === 'essai' ? 'observation' : 'a_revoir', autonome: false, douteJustifie: null }
    if (seul) {
      try {
        const a = await ecrire(idpoint)
        await noterSeul(idpoint, await archiver(boite, m.id))
        res.idachat = a.id
        res.point = { ...res.point, statut: 'autonome', autonome: true }
        statut = 'ecrit'
      } catch (err) {
        // Could not write alone: the point stays asked, as in supervisé.
        if (!(err instanceof EcritureImpossible)) throw err
        res.doutes = [...res.doutes, err.message]
      }
    }
  }
  const run: AgentRun = {
    id,
    slug: ACHATS_SLUG,
    createdAt: new Date().toISOString(),
    source: ctx.source,
    mode: ctx.mode === 'essai' ? 'essai' : 'actif',
    lancePar: ctx.lancePar,
    message: { id: m.id, threadId: m.threadId, de: m.de, sujet: m.sujet, date: m.date },
    fichiers: [],
    version: ctx.version.version,
    model: ctx.version.model,
    statut,
    competence: COMPETENCE_SUIVI,
    resultat: res as unknown as Record<string, unknown>,
    resume: res.phrase,
    coutUsd: r.usd,
    dureeMs: Date.now() - t0,
  }
  await ajouterRun(run)
  return run
}

/** The dev trial (constantes.ts `essaiDev`): read this mail of a trial mailbox now, as in
 *  supervisé, whatever the skill's mode. A mail already tried is read afresh (its earlier point
 *  is forgotten). The run is a manual trial, out of every score (`horsScore`). */
export async function essayerMail(t: BoiteTriage, messageId: string, threadId: string, par: Auteur): Promise<AgentRun> {
  if (!essaiDev()) throw new Error('the dev trial does not exist in production')
  for (const p of await pointsDesMessages(t.boite, [messageId])) await oublierPoint(p.id)
  const state = await lireEtat(ACHATS_SLUG, ACHATS_VERSION_INITIALE)
  return lireMailAchat(messageId, threadId, { triage: t, mode: 'supervise', version: versionActive(state), source: 'essai_manuel', lancePar: par, triageRun: null })
}

// ── The poll ─────────────────────────────────────────────

interface MailTrie { id: string; threadId: string; triageRun: string }

/** The mails a poll must (still) read among those a Triage sorted « Achat »:
 *  not read yet, or only failed fewer than MAX_TENTATIVES times. Oldest first. Pure. */
export function aLire(triages: readonly AgentRun[], miens: readonly AgentRun[], depuis: number): MailTrie[] {
  const echecs = new Map<string, number>()
  const faits = new Set<string>()
  for (const r of miens) {
    const mid = r.message?.id
    if (!mid) continue
    if (r.statut === 'erreur') echecs.set(mid, (echecs.get(mid) ?? 0) + 1)
    else faits.add(mid)
  }
  const vus = new Set<string>()
  const out: MailTrie[] = []
  for (const r of [...triages].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const mid = r.message?.id
    if (!mid || r.statut !== 'trie' || vus.has(mid)) continue
    const categories = (r.resultat as { categories?: unknown }).categories
    if (!Array.isArray(categories) || !categories.includes(CATEGORIE_ACHAT)) continue
    if (new Date(r.createdAt).getTime() < depuis) continue
    vus.add(mid)
    if (faits.has(mid) || (echecs.get(mid) ?? 0) >= MAX_TENTATIVES) continue
    out.push({ id: mid, threadId: r.message!.threadId, triageRun: r.id })
  }
  return out
}

/** The catalog's `sonder`: read the mails the Triages sorted « Achat » since the
 *  agent started (7 days at most), MAX_PAR_RELEVE per poll. */
export async function sonder(state: AgentState, version: AgentVersion, lancePar: Auteur | null = null): Promise<AgentRun[]> {
  const mode = modeSuivi(state)
  if (mode === 'off' || !state.startedAt) return []
  const depuis = Math.max(new Date(state.startedAt).getTime(), Date.now() - FENETRE_MS)
  const miens = await lireRuns(ACHATS_SLUG)
  const runs: AgentRun[] = []
  for (const t of ACHATS_TRIAGES) {
    const mails = aLire(await lireRuns(t.slug), miens, depuis).slice(0, MAX_PAR_RELEVE - runs.length)
    for (const x of mails) {
      try {
        runs.push(await lireMailAchat(x.id, x.threadId, { triage: t, mode, version, source: 'triage', lancePar, triageRun: x.triageRun }))
      } catch (err) {
        const erreur = err instanceof Error ? err.message : String(err)
        console.error(`[agents] ${ACHATS_SLUG}: ${x.id} failed:`, erreur)
        const run: AgentRun = {
          id: nouvelIdRun(), slug: ACHATS_SLUG, createdAt: new Date().toISOString(), source: 'triage', mode: mode === 'essai' ? 'essai' : 'actif', lancePar,
          message: { id: x.id, threadId: x.threadId, de: '', sujet: '', date: '' }, fichiers: [], version: version.version, model: version.model,
          statut: 'erreur', erreur, competence: COMPETENCE_SUIVI,
          resultat: { boite: t.boite, triageRun: x.triageRun, lecture: null, doutes: [], phrase: '', idachat: null, nouveau: false, point: null } satisfies ResultatAchat as unknown as Record<string, unknown>,
          resume: `Lecture impossible : ${erreur.slice(0, 200)}`, coutUsd: 0, dureeMs: 0,
        }
        await ajouterRun(run)
        runs.push(run)
      }
    }
  }
  return runs
}

// ── A person's answer (Gmail extension) ──────────────────

export type ReponseAchat =
  /** « Est-ce correct ? » Oui: written in ETM, the mail archived. */
  | { type: 'oui' }
  /** Non: nothing written, the mail stays, what was wrong is kept. */
  | { type: 'non'; pourquoi: string }
  /** An aide: « enregistre et archive » after all. `justifie`: the answer to « je n'aurais
   *  pas traité ce mail sans toi. J'aurais bien fait ? », asked first and sent with it. */
  | { type: 'appliquer'; justifie?: boolean; commentaire?: string }
  /** An aide: leave the mail, record nothing. `justifie`: as above. */
  | { type: 'laisser'; justifie?: boolean; commentaire?: string }
  /** An aide settled without that answer: « J'aurais bien fait ? », asked after. */
  | { type: 'discernement'; justifie: boolean; commentaire?: string }
  /** What he wrote (validated, or alone) was wrong: taken back, the mail returns to the inbox. */
  | { type: 'corriger'; pourquoi: string }

export class ReponseRefusee extends Error {
  constructor(message: string, public readonly code: number = 409) { super(message) }
}

/** Whether he was right to ask, when it is said with the decision on an aide. « Non » says
 *  why (doctrine § 2): what would have let him decide alone. Pure. */
export function discernementDe(rep: { justifie?: boolean; commentaire?: string }): { douteJustifie: boolean; douteCommentaire: string | null } | null {
  if (rep.justifie === undefined) return null
  const commentaire = rep.commentaire?.trim() ?? ''
  if (!rep.justifie && !commentaire) throw new ReponseRefusee('Dis-moi ce qui m’aurait permis de décider seul.', 400)
  return { douteJustifie: rep.justifie, douteCommentaire: commentaire || null }
}

/** Apply a person's answer to a point. Returns the point as it stands. */
export async function repondre(idpoint: number, rep: ReponseAchat, par: Auteur): Promise<PointAchat> {
  const p = await lirePoint(idpoint)
  if (!p || p.mode === 'observation') throw new ReponseRefusee('Point introuvable.', 404)
  const le = new Date().toISOString()
  const retour = (juste: boolean, commentaire: string) => enregistrerRetour({ slug: ACHATS_SLUG, runId: p.runId, cle: null, juste, commentaire, par })
  const attend = p.statut === 'a_revoir'
  switch (rep.type) {
    case 'oui':
    case 'appliquer': {
      if (!attend || (rep.type === 'oui') !== (p.decision === 'saisie')) throw new ReponseRefusee('Tricobot n’attend plus cette réponse.')
      // Checked before anything is written: a « Non » without its why writes nothing.
      const doute = rep.type === 'appliquer' ? discernementDe(rep) : null
      try {
        await ecrire(idpoint)
      } catch (err) {
        if (err instanceof EcritureImpossible) throw new ReponseRefusee(err.message, 422)
        throw err
      }
      const archive = await archiver(p.boite, p.messageId)
      await noterReponse(idpoint, { statut: p.decision === 'saisie' ? 'validee' : 'resolue', archive, ...(doute ?? {}), par })
      if (p.decision === 'saisie') await retour(true, '')
      else if (doute) await retour(doute.douteJustifie, doute.douteCommentaire ?? '')
      await refleter(idpoint, 'ecrit')
      break
    }
    case 'non': {
      if (!attend || p.decision !== 'saisie') throw new ReponseRefusee('Tricobot n’attend plus cette réponse.')
      const pourquoi = rep.pourquoi.trim()
      if (!pourquoi) throw new ReponseRefusee('Dis-moi pourquoi, c’est ce qui me fera progresser.', 400)
      await noterReponse(idpoint, { statut: 'supprimee', commentaire: pourquoi, par })
      await retour(false, pourquoi)
      await refleter(idpoint)
      break
    }
    case 'laisser': {
      if (!attend || p.decision !== 'aide') throw new ReponseRefusee('Tricobot n’attend plus cette réponse.')
      const doute = discernementDe(rep)
      await noterReponse(idpoint, { statut: 'resolue', ...(doute ?? {}), par })
      if (doute) await retour(doute.douteJustifie, doute.douteCommentaire ?? '')
      await refleter(idpoint, 'verifie', { statutAvant: 'simule', commentaire: 'Mail laissé dans la boîte, rien enregistré.', par, le })
      break
    }
    case 'discernement': {
      if (p.decision !== 'aide' || p.statut !== 'resolue') throw new ReponseRefusee('Cette question ne se pose pas sur ce mail.')
      const doute = discernementDe(rep)!
      await noterReponse(idpoint, { statut: 'resolue', ...doute, par })
      await retour(doute.douteJustifie, doute.douteCommentaire ?? '')
      await refleter(idpoint)
      break
    }
    case 'corriger': {
      if (!p.ecrit || (p.statut !== 'validee' && p.statut !== 'autonome' && p.statut !== 'resolue')) throw new ReponseRefusee('Il n’y a rien à corriger sur ce mail.')
      const pourquoi = rep.pourquoi.trim()
      if (!pourquoi) throw new ReponseRefusee('Dis-moi ce qui n’allait pas, c’est ce qui me fera progresser.', 400)
      await retirer(idpoint)
      if (p.archive) await desarchiver(p.boite, p.messageId)
      await noterReponse(idpoint, { statut: 'corrigee', commentaire: pourquoi, archive: false, par })
      await retour(false, pourquoi)
      await refleter(idpoint, 'simule')
      break
    }
  }
  return (await lirePoint(idpoint))!
}

// ── What the screens show ────────────────────────────────

/** A point as Gmail's extension shows it: what Tricobot says and what he asks. */
export interface VuePointAchat {
  id: number
  messageId: string
  /** The mail he read: its thread, its day and its subject (the conversation shows the mail
   *  even when no other agent's run carries it). */
  threadId: string
  mailLe: string
  sujet: string
  decision: 'saisie' | 'aide'
  /** attente: he waits for an answer; enregistre: written in ETM; refuse: « Non »;
   *  laisse: an aide left as is; corrige: written then taken back. */
  etat: 'attente' | 'enregistre' | 'refuse' | 'laisse' | 'corrige'
  /** What he waits for now, null when nothing. */
  question: 'saisie' | 'aide' | 'discernement' | null
  /** « Switch POE : expédié le 13/12/2026 ». */
  phrase: string
  /** The same in two parts, for Tricobot over the mail: what was bought (a title), and the
   *  one piece of information he took from the mail (« Livraison prévue le 26/11/2026 »). */
  objet: string
  information: string
  doutes: string[]
  /** An aide he could still write (a purchase to put it on). */
  applicable: boolean
  /** Written alone (autonomie). */
  seul: boolean
  archive: boolean
  lecture: {
    marchand: string
    numeroCommande: string
    articles: LectureAchat['articles']
    montant: number | null
    dateEvenement: string | null
    livraisonPrevue: string | null
    transporteur: string
    suivi: string
  }
  /** The purchase it is written on, as ETM shows it. */
  achat: { id: number; designation: string; marchand: string; statut: string } | null
  commentaire: string | null
  reponduPar: string | null
  reponduLe: string | null
}

const ETAT_DU_STATUT: Partial<Record<StatutPoint, VuePointAchat['etat']>> = {
  a_revoir: 'attente', autonome: 'enregistre', validee: 'enregistre', supprimee: 'refuse', corrigee: 'corrige',
}

/** Pure given the purchase. An observation point is never shown: null. */
export function vuePoint(p: PointAchat, a: Achat | null): VuePointAchat | null {
  if (p.mode === 'observation') return null
  const l = p.lecture
  const etat: VuePointAchat['etat'] = p.statut === 'resolue' ? (p.ecrit ? 'enregistre' : 'laisse') : ETAT_DU_STATUT[p.statut] ?? 'attente'
  const question: VuePointAchat['question'] = p.statut === 'a_revoir' ? p.decision
    : p.decision === 'aide' && p.statut === 'resolue' && p.douteJustifie === null ? 'discernement' : null
  return {
    id: p.id,
    messageId: p.messageId,
    threadId: p.threadId,
    mailLe: p.mailLe,
    sujet: p.sujet,
    decision: p.decision,
    etat,
    question,
    phrase: phraseLecture(l, a?.designation ?? '', jourParis(p.mailLe)),
    objet: objetLecture(l, a?.designation ?? ''),
    information: informationLecture(l, jourParis(p.mailLe)),
    doutes: p.doutes,
    applicable: !!l.marchand || a !== null,
    seul: p.mode === 'autonome' && p.statut === 'autonome',
    archive: p.archive,
    lecture: {
      marchand: l.marchand, numeroCommande: l.numeroCommande, articles: l.articles, montant: l.montant,
      dateEvenement: l.dateEvenement, livraisonPrevue: l.livraisonPrevue, transporteur: l.transporteur, suivi: l.suivi,
    },
    achat: a ? { id: a.id, designation: a.designation, marchand: a.marchand, statut: LIBELLE_STATUT[a.statut] } : null,
    commentaire: p.commentaire,
    reponduPar: p.revuPar,
    reponduLe: p.revuLe,
  }
}

/** The points of a conversation of a followed mailbox, as the extension shows them
 *  (observation ones left out). Empty on a mailbox that is not followed. */
export async function vuesDuFil(boite: string | null, threadId: string | null, messageIds: readonly string[]): Promise<VuePointAchat[]> {
  const t = boiteDesAchats(boite)
  if (!t) return []
  const points = await pointsDuFil(t.boite, threadId, messageIds)
  const out: VuePointAchat[] = []
  for (const p of points) {
    const v = vuePoint(p, p.idachat !== null ? await lireAchat(p.idachat) : null)
    if (v) out.push(v)
  }
  return out
}

/** Whether the agent is on at all (the extension asks nothing of the database otherwise). */
export async function suiviEnService(): Promise<boolean> {
  return modeSuivi(await lireEtat(ACHATS_SLUG, ACHATS_VERSION_INITIALE)) !== 'off'
}

