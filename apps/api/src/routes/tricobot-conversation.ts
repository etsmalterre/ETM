// /api/tricobot-conversation — Tricobot's conversation, opened from
// Tricobot's head in ETM's header (feature ia-general, Vincent 2026-12-21/22):
// a general AI that answers questions about the factory, read-only.
//
//   GET  /etat     whether the caller may talk to Tricobot, and whether the
//                  model is plugged in yet
//   POST /message  { messages: [{ role, texte }], ecran: { chemin, titre, sujet? } }
//                  → { reponse, branche }
//
// The model (lib/tricobot-conversation/cerveau.ts) runs once ANTHROPIC_API_KEY
// is set — the company's Claude API account (Vincent 2026-12-22: never a
// personal subscription); until then the route answers that Tricobot is not
// connected yet. Tricobot reads ETM through the API's own GET routes, as the
// person (lib/tricobot-conversation/lecture.ts). Its one write is the journal
// row of each question (table tricobot_conversation).
//
// Guard: a session, then the key `tricobot_conversation` (admins always pass).

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import { isEffectiveAdmin } from '../lib/auth.js'
import { userHasPermission } from '../lib/permissions.js'
import { mpsPg } from '../lib/mps-pg.js'
import { repondre } from '../lib/tricobot-conversation/cerveau.js'
import { lireEtm } from '../lib/tricobot-conversation/lecture.js'

export const tricobotConversationRouter: RouterType = Router()

/** A whole conversation is sent each time: keep it bounded. */
const MESSAGES_MAX = 40
const TEXTE_MAX = 4000

const corpsMessage = z.object({
  messages: z
    .array(z.object({ role: z.enum(['personne', 'tricobot']), texte: z.string().trim().min(1).max(TEXTE_MAX) }))
    .min(1)
    .max(MESSAGES_MAX),
  ecran: z
    .object({
      chemin: z.string().max(300),
      titre: z.string().max(200),
      sujet: z
        .object({
          quoi: z.string().max(80),
          id: z.union([z.number(), z.string().max(40)]),
          libelle: z.string().max(200).optional(),
          lecture: z.string().max(200).optional(),
        })
        .optional(),
    })
    .optional(),
})

/** Whether the model is plugged in. The key is read lazily (dotenv runs after import). */
export function tricobotBranche(): boolean {
  return !!process.env.ANTHROPIC_API_KEY?.trim()
}

async function peutParler(req: Request, res: Response): Promise<boolean> {
  if (req.userId === undefined) {
    res.status(401).json({ error: 'not authenticated' })
    return false
  }
  if (!(await userHasPermission(req.userId, isEffectiveAdmin(req), 'tricobot_conversation'))) {
    res.status(403).json({ error: 'permission denied: tricobot_conversation' })
    return false
  }
  return true
}

tricobotConversationRouter.get('/etat', async (req: Request, res: Response) => {
  try {
    if (req.userId === undefined) {
      res.json({ autorise: false, branche: false })
      return
    }
    const autorise = await userHasPermission(req.userId, isEffectiveAdmin(req), 'tricobot_conversation')
    res.json({ autorise, branche: autorise && tricobotBranche() })
  } catch (err) {
    console.error('Error reading Tricobot conversation state:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

tricobotConversationRouter.post('/message', async (req: Request, res: Response) => {
  try {
    if (!(await peutParler(req, res))) return
    const corps = corpsMessage.safeParse(req.body)
    if (!corps.success) {
      res.status(400).json({ error: 'invalid_body' })
      return
    }
    if (!tricobotBranche()) {
      res.json({
        branche: false,
        reponse:
          'Je ne suis pas encore branché : on me relie à mon cerveau très bientôt. ' +
          'D’ici là, je ne peux pas encore répondre à tes questions sur l’usine.',
      })
      return
    }
    const { messages, ecran } = corps.data
    if (messages[messages.length - 1].role !== 'personne') {
      res.status(400).json({ error: 'invalid_body' })
      return
    }
    const userId = req.userId!
    const t0 = Date.now()
    const question = messages[messages.length - 1].texte
    const journal = (r: { reponse: string; lectures?: string[]; modele?: string; entree?: number; sortie?: number; erreur?: string }) =>
      mpsPg()`
        INSERT INTO tricobot_conversation (idutilisateur, ecran, question, reponse, lectures, modele, jetons_entree, jetons_sortie, duree_ms, erreur)
        VALUES (${userId}, ${ecran?.titre ?? ''}, ${question}, ${r.reponse}, ${JSON.stringify(r.lectures ?? [])}::jsonb,
                ${r.modele ?? ''}, ${r.entree ?? 0}, ${r.sortie ?? 0}, ${Date.now() - t0}, ${r.erreur ?? ''})`.catch((e) =>
        console.error('Tricobot conversation: journal not written', e),
      )
    try {
      const [moi] = await mpsPg()<{ prenom: string | null; nom: string | null }[]>`
        SELECT prenom, nom FROM utilisateur WHERE idutilisateur = ${userId}`
      const personne = `${moi?.prenom ?? ''} ${moi?.nom ?? ''}`.trim() || 'une personne de l’entreprise'
      const r = await repondre(req, personne, messages, ecran)
      await journal({ reponse: r.reponse, lectures: r.lectures, modele: r.modele, entree: r.jetonsEntree, sortie: r.jetonsSortie })
      res.json({ branche: true, reponse: r.reponse })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('Tricobot conversation: model call failed', err)
      await journal({ reponse: '', erreur: message.slice(0, 500) })
      const credit = /credit balance/i.test(message)
      res.json({
        branche: true,
        reponse: credit
          ? 'Mon compte n’a plus de crédit : préviens Vincent.'
          : 'Je n’ai pas réussi à répondre (erreur de mon côté). Réessaie dans un instant.',
      })
    }
  } catch (err) {
    console.error('Error in Tricobot conversation:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Dev only: what Tricobot would read at an address, without the model — to
// check the catalogue and the person's rights. Never mounted in production.
if (process.env.NODE_ENV !== 'production') {
  tricobotConversationRouter.get('/essai-lecture', async (req: Request, res: Response) => {
    try {
      if (!(await peutParler(req, res))) return
      const adresse = typeof req.query.adresse === 'string' ? req.query.adresse : ''
      res.type('text/plain').send(await lireEtm(req, adresse))
    } catch (err) {
      console.error('Tricobot essai-lecture:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  })
}
