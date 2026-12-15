// « Tricobot » feedback given where the work is done (decision Vincent
// 2026-10-02; lib/agents/retours.ts). Users only see Tricobot; each route
// below knows which agent produced the item and sends the feedback there.
//
//   PUT /bl-reception — rolls received from a BL Tricobot pre-filled
//     (Sous-traitants › Commandes › Réception): received as pre-filled =
//     réussite, any pre-filled value changed = échec with what changed (and
//     why, if said). Scored per BL run, the one that wrote the lot.
//
//   GET /bls?ligneId=: the BLs Tricobot read for this sst order line, written
//     or left to a person (blocked checks, with his reasons): the réception
//     shows the PDF beside the rolls and the reasons instead of « aucun
//     rouleau » (LIVA #1347, lib/agents/bls-ligne.ts).
//   GET /bl-pdf?ligneId=&runId=&n=: one PDF of such a run, for the réception's
//     viewer (Agents IA's own file route is the console's, closed to the ERP).
//   POST /bl-explication: what the person explains about a BL Tricobot left to
//     them (« Tu peux m'expliquer ce cas ? »): a lesson on the run, no score.
//
//   GET /conversation — what Tricobot did with a Gmail conversation, for the
//     Tricobot Gmail extension (apps/gmail-extension).
//   GET /fil — that conversation's mails, read live from Gmail (+ attachments).
//   POST /achats/:id/reponse : the answer given to Tricobot in Gmail on a
//     purchase mail (agent « Achats divers », lib/agents/achats/).
//
// Gate: the screen where the work is done (Écrans), no action key.

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import { userCanOpenScreen, userHasPermission } from '../lib/permissions.js'
import { isEffectiveAdmin } from '../lib/auth.js'
import { auteur } from './agents-ia.js'
import { enregistrerRetour } from '../lib/agents/retours.js'
import { BL_ENNOBLISSEUR_SLUG, runDuLot } from '../lib/agents/bl-ennoblisseur.js'
import { blsDeLigne, runSurLaLigne } from '../lib/agents/bls-ligne.js'
import { receptionFaite } from '../lib/agents/flux-ennoblisseur/saisies.js'
import { lireFichier, lireRuns, modifierRun } from '../lib/agents/store.js'
import { agentsDeLaBoite, chargerConversation, filConnu, lireFilConversation } from '../lib/tricobot-conversation.js'
import { TRIAGES, triageDeBoite } from '../lib/agents/triage/constantes.js'
import { lecteurTriage } from '../lib/agents/triage/acces.js'
import { boiteDesAchats, boiteEssai, essaiDev } from '../lib/agents/achats/constantes.js'
import { essayerMail, repondre as repondreAchat, ReponseRefusee, resultatAchat, vuePoint } from '../lib/agents/achats/agent.js'
import { achat as achatDivers, point as pointAchat } from '../lib/agents/achats/db.js'
import { gmailLectureErreur, lireFil, lirePieceJointe } from '../lib/gmail-reader.js'
import { ECRAN_FACTURES_SST } from './factures-sst.js'

export const tricobotRouter: RouterType = Router()

async function garde(req: Request, res: Response, menu: string, ecran: string): Promise<number | null> {
  if (req.userId === undefined) {
    res.status(401).json({ error: 'not authenticated' })
    return null
  }
  if (!(await userCanOpenScreen(req.userId, isEffectiveAdmin(req), menu, ecran))) {
    res.status(403).json({ error: 'écran non accessible' })
    return null
  }
  return req.userId
}

const blReception = z.object({
  ligneId: z.number().int().positive(),
  lots: z.array(z.object({
    lot: z.string().trim().min(1).max(100),
    /** What the person changed in Tricobot's pre-fill, one line each (« 3505/14 poids 21,4 → 24,1 »). */
    corrections: z.array(z.string().max(300)).max(200),
  })).min(1).max(50),
  /** The person's why, when they gave one. */
  commentaire: z.string().max(2000).default(''),
})

tricobotRouter.put('/bl-reception', async (req, res) => {
  const uid = await garde(req, res, '/sous-traitants', '/sous-traitants/ennoblissement')
  if (uid === null) return
  const p = blReception.safeParse(req.body)
  if (!p.success) { res.status(400).json({ error: 'corps invalide' }); return }
  try {
    const par = await auteur(uid)
    const retours: Array<{ lot: string; runId: string | null; juste: boolean }> = []
    for (const { lot, corrections } of p.data.lots) {
      const run = await runDuLot(p.data.ligneId, lot)
      const juste = corrections.length === 0
      if (run) {
        // The person's comment and the field changes are stored apart: both matter.
        const commentaire = juste ? '' : p.data.commentaire.trim()
        await enregistrerRetour({ slug: BL_ENNOBLISSEUR_SLUG, runId: run.id, cle: null, juste, commentaire, corrections: juste ? [] : corrections, par, garderEchec: true })
      }
      // The BL's point waiting on the order (the prise en main) is judged by this réception too.
      await receptionFaite(p.data.ligneId, lot, corrections, p.data.commentaire, par)
      retours.push({ lot, runId: run?.id ?? null, juste })
    }
    res.json({ retours })
  } catch (err) {
    console.error('[tricobot] bl-reception failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── GET /bls, /bl-pdf: the BLs Tricobot read for a line, at the réception ──
const ligneDe = (req: Request, res: Response): number | null => {
  const ligneId = parseInt(String(req.query.ligneId ?? ''), 10)
  if (!Number.isFinite(ligneId) || ligneId <= 0) { res.status(400).json({ error: 'ligneId invalide' }); return null }
  return ligneId
}

tricobotRouter.get('/bls', async (req, res) => {
  if (await garde(req, res, '/sous-traitants', '/sous-traitants/ennoblissement') === null) return
  const ligneId = ligneDe(req, res)
  if (ligneId === null) return
  try {
    res.json({ bls: blsDeLigne(await lireRuns(BL_ENNOBLISSEUR_SLUG), ligneId) })
  } catch (err) {
    console.error('[tricobot] bls failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

tricobotRouter.get('/bl-pdf', async (req, res) => {
  if (await garde(req, res, '/sous-traitants', '/sous-traitants/ennoblissement') === null) return
  const ligneId = ligneDe(req, res)
  if (ligneId === null) return
  const runId = String(req.query.runId ?? '')
  const n = parseInt(String(req.query.n ?? '0'), 10)
  try {
    // Only a run of THIS line: the gate is the line's screen, not Agents IA.
    const run = (await lireRuns(BL_ENNOBLISSEUR_SLUG)).find((r) => r.id === runId)
    const f = run && runSurLaLigne(run, ligneId) ? run.fichiers?.[n] : undefined
    const buf = f ? await lireFichier(f.fichier) : null
    if (!f || !buf) { res.status(404).json({ error: 'BL introuvable' }); return }
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(f.nom)}"`)
    // Shown in the réception dialog's iframe (web and API on different origins).
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.end(buf)
  } catch (err) {
    console.error('[tricobot] bl-pdf failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const blExplication = z.object({
  ligneId: z.number().int().positive(),
  runId: z.string().min(1).max(100),
  commentaire: z.string().trim().min(1).max(2000),
})

tricobotRouter.post('/bl-explication', async (req, res) => {
  const uid = await garde(req, res, '/sous-traitants', '/sous-traitants/ennoblissement')
  if (uid === null) return
  const p = blExplication.safeParse(req.body)
  if (!p.success) { res.status(400).json({ error: 'corps invalide' }); return }
  try {
    const run = (await lireRuns(BL_ENNOBLISSEUR_SLUG)).find((r) => r.id === p.data.runId)
    if (!run || !runSurLaLigne(run, p.data.ligneId)) { res.status(404).json({ error: 'BL introuvable' }); return }
    const par = await auteur(uid)
    const lecon = { commentaire: p.data.commentaire, par, le: new Date().toISOString() }
    await modifierRun(BL_ENNOBLISSEUR_SLUG, run.id, (x) => { x.lecons = [...(x.lecons ?? []), lecon] })
    res.json({ ok: true })
  } catch (err) {
    console.error('[tricobot] bl-explication failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── GET /conversation — the Tricobot Gmail extension's panel ──
// ?boite=<mailbox open in Gmail>&thread=<hex>&messages=<hex>,<hex>…
// What Tricobot did with that conversation (lib/tricobot-conversation.ts) and
// which of the panel's gestures the caller may make. Read: any session.

const GMAIL_ID = /^[0-9a-f]{6,32}$/i
const MAX_MESSAGES = 100

tricobotRouter.get('/conversation', async (req, res) => {
  if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
  const uid = req.userId
  const texte = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const thread = texte(req.query.thread) || null
  const messages = texte(req.query.messages).split(',').map((s) => s.trim()).filter(Boolean)
  const boite = texte(req.query.boite).toLowerCase() || null
  if (thread !== null && !GMAIL_ID.test(thread)) { res.status(400).json({ error: 'thread invalide' }); return }
  if (messages.length > MAX_MESSAGES || messages.some((id) => !GMAIL_ID.test(id))) { res.status(400).json({ error: 'messages invalides' }); return }
  if (thread === null && messages.length === 0) { res.status(400).json({ error: 'thread ou messages requis' }); return }
  if (boite !== null && !/^[^\s@]+@[^\s@]+$/.test(boite)) { res.status(400).json({ error: 'boîte invalide' }); return }
  try {
    const admin = isEffectiveAdmin(req)
    // The confidential Triages (isabelle@) the caller may not read: masked.
    const masques = new Set<string>()
    for (const t of TRIAGES) if (t.lecteurs && !(await lecteurTriage(req, t))) masques.add(t.slug)
    const confidentiel = boite !== null ? triageDeBoite(boite) : undefined
    // « Achats divers »: what he read in a followed mailbox is its readers' only.
    const suivie = boiteDesAchats(boite)
    const achats = !!suivie && (await lecteurTriage(req, suivie))
    // Validating a réception: the screen where it is done (routes/tricobot-saisies.ts `garde`).
    const reception = await userCanOpenScreen(uid, admin, '/sous-traitants', '/sous-traitants/ennoblissement')
    const [conversation, piloter, correcteur, factures] = await Promise.all([
      chargerConversation(boite, thread, messages, masques, achats, reception),
      userHasPermission(uid, admin, 'edit_agents_ia'),
      userHasPermission(uid, admin, 'corriger_triage'),
      userCanOpenScreen(uid, admin, '/sous-traitants', ECRAN_FACTURES_SST),
    ])
    res.json({
      ...conversation,
      // Dev only: « Essai de dev » has the agent read the open mail (the caller's own mailbox,
      // or the shared one for a pilot).
      ...(achats && essaiPermis(boiteEssai(boite), piloter) ? { essai: true } : {}),
      // Triage: pilot or corriger_triage (routes/agents-ia.ts correcteurTriage).
      // BL « vérifié » / échec: the pilot's gestures (pilote). Invoice lines:
      // whoever checks the invoices.
      // A confidential mailbox: its readers correct its Triage, and they alone.
      droits: {
        corrigerTriage: confidentiel?.lecteurs ? !masques.has(confidentiel.slug) : piloter || correcteur,
        piloter,
        factures,
        // Answering Tricobot on a purchase mail: the readers of the mailbox (Isabelle on hers).
        achats,
        // Validating the réception of a BL he prepared: he comes over the mail for them.
        reception,
      },
    })
  } catch (err) {
    console.error('[tricobot] conversation failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── POST /achats/:id/reponse : the answer to Tricobot on a purchase mail ──
// Given in Gmail, on top of the mail (the extension's overlay): « Est-ce correct ? »
// Oui / Non with what was wrong; on a doubt, « je n'aurais pas traité ce mail sans
// toi. J'aurais bien fait ? » sent with the mail applied or left; a correction of
// what he wrote. Who: a reader of the
// mailbox the mail was read in (lib/agents/achats/agent.ts `repondre`).

const reponseAchat = z.discriminatedUnion('type', [
  z.object({ type: z.literal('oui') }),
  z.object({ type: z.literal('non'), pourquoi: z.string().trim().min(1).max(2000) }),
  z.object({ type: z.literal('appliquer'), justifie: z.boolean().optional(), commentaire: z.string().trim().max(2000).optional() }),
  z.object({ type: z.literal('laisser'), justifie: z.boolean().optional(), commentaire: z.string().trim().max(2000).optional() }),
  z.object({ type: z.literal('discernement'), justifie: z.boolean(), commentaire: z.string().trim().max(2000).optional() }),
  z.object({ type: z.literal('corriger'), pourquoi: z.string().trim().min(1).max(2000) }),
])

tricobotRouter.post('/achats/:id/reponse', async (req, res) => {
  if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
  const id = parseInt(req.params.id, 10)
  const p = reponseAchat.safeParse(req.body)
  if (!Number.isFinite(id) || id <= 0 || !p.success) {
    res.status(400).json({ error: p.success ? 'point invalide' : 'Dis-moi pourquoi, c’est ce qui me fera progresser.' })
    return
  }
  try {
    const point = await pointAchat(id)
    const t = point ? boiteDesAchats(point.boite) : undefined
    // A point of a mailbox the caller does not read does not exist for them.
    if (!point || !t || !(await lecteurTriage(req, t))) { res.status(404).json({ error: 'Point introuvable.' }); return }
    const apres = await repondreAchat(id, p.data, await auteur(req.userId))
    res.json({ point: vuePoint(apres, apres.idachat !== null ? await achatDivers(apres.idachat) : null) })
  } catch (err) {
    if (err instanceof ReponseRefusee) { res.status(err.code).json({ error: err.message }); return }
    console.error('[tricobot] achats reponse failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── POST /achats/essai : the dev trial (never in production) ──
// « Essai de dev » in the extension's panel: the agent reads the mail open in the caller's OWN
// mailbox (or the shared one, for a pilot), as in supervisé, and Tricobot comes over it in
// Gmail. 404 in production.

/** A shared mailbox is tried by a pilot; a personal one by its owner (`lecteurTriage`). */
const essaiPermis = (t: ReturnType<typeof boiteEssai>, piloter: boolean): boolean => !!t && (t.lecteurs !== null || piloter)

const essaiAchat = z.object({
  boite: z.string().trim().toLowerCase().regex(/^[^\s@]+@[^\s@]+$/).max(200),
  thread: z.string().trim().regex(GMAIL_ID),
  message: z.string().trim().regex(GMAIL_ID),
})

tricobotRouter.post('/achats/essai', async (req, res) => {
  if (!essaiDev()) { res.status(404).json({ error: 'not found' }); return }
  if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return }
  const p = essaiAchat.safeParse(req.body)
  if (!p.success) { res.status(400).json({ error: 'mail invalide' }); return }
  const t = boiteEssai(p.data.boite)
  const piloter = await userHasPermission(req.userId, isEffectiveAdmin(req), 'edit_agents_ia')
  if (!t || !(await lecteurTriage(req, t)) || !essaiPermis(t, piloter)) {
    res.status(403).json({ error: 'L’essai lit ta propre boîte, ou la boîte partagée pour un pilote.' })
    return
  }
  try {
    const run = await essayerMail(t, p.data.message.toLowerCase(), p.data.thread.toLowerCase(), await auteur(req.userId))
    const r = resultatAchat(run)
    res.json({ lu: r.point !== null, phrase: r.phrase, raison: r.lecture?.raison ?? '' })
  } catch (err) {
    console.error('[tricobot] achats essai failed:', err)
    res.status(502).json({ error: `Lecture impossible : ${gmailLectureErreur(err)}` })
  }
})

// ── GET /fil — the thread as chat bubbles (the panel's « Conversation » tab) ──
// ?boite=&thread=. Only a mailbox an agent reads, only a thread Tricobot
// handled (filConnu): the route never opens the mailbox at large.

async function filAutorise(req: Request, res: Response): Promise<{ boite: string; thread: string } | null> {
  if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return null }
  const boite = typeof req.query.boite === 'string' ? req.query.boite.trim().toLowerCase() : ''
  const thread = String(req.params.thread ?? req.query.thread ?? '').trim()
  if (!GMAIL_ID.test(thread)) { res.status(400).json({ error: 'thread invalide' }); return null }
  if (!boite || agentsDeLaBoite(boite).size === 0) { res.status(404).json({ error: 'boîte non suivie' }); return null }
  // A confidential mailbox (isabelle@): its readers only (lib/agents/triage/acces.ts).
  const t = triageDeBoite(boite)
  if (t?.lecteurs && !(await lecteurTriage(req, t))) { res.status(403).json({ error: 'contenu_reserve' }); return null }
  if (!(await filConnu(boite, thread))) { res.status(404).json({ error: 'Tricobot n’a pas traité cette conversation.' }); return null }
  return { boite, thread }
}

tricobotRouter.get('/fil', async (req, res) => {
  const f = await filAutorise(req, res)
  if (!f) return
  try {
    res.json({ messages: await lireFilConversation(f.boite, f.thread) })
  } catch (err) {
    console.error('[tricobot] fil failed:', err)
    res.status(502).json({ error: gmailLectureErreur(err) })
  }
})

/** One attachment of a message of that thread, streamed from Gmail. */
tricobotRouter.get('/fil/:thread/messages/:message/pieces/:n', async (req, res) => {
  const f = await filAutorise(req, res)
  if (!f) return
  try {
    const m = (await lireFil(f.boite, f.thread)).find((x) => x.id === req.params.message)
    const p = m?.piecesJointes[parseInt(req.params.n, 10)]
    if (!m || !p) { res.status(404).json({ error: 'pièce jointe introuvable' }); return }
    const buf = await lirePieceJointe(f.boite, m.id, p.attachmentId)
    res.setHeader('Content-Type', p.mimeType || 'application/octet-stream')
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(p.nom)}`)
    res.send(buf)
  } catch (err) {
    console.error('[tricobot] pièce jointe failed:', err)
    res.status(502).json({ error: gmailLectureErreur(err) })
  }
})
