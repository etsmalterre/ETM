// /api/tricobot-conversation — Tricobot's conversation, the round bubble at
// the bottom right of ETM (feature ia-general, Vincent 2026-12-21): a general
// AI that answers questions about the factory, read-only.
//
//   GET  /etat     whether the caller may talk to Tricobot, and whether the
//                  model is plugged in yet
//   POST /message  { messages: [{ role, texte }], ecran: { chemin, titre } }
//                  → { reponse, branche }
//
// Step 1 (2026-12-22): the bubble only. The model is plugged in once the
// company's Claude API account exists (decided by Vincent 2026-12-22: an API
// account of the company, never a personal subscription); until then the
// route answers that Tricobot is not connected yet. Nothing here ever writes.
//
// Guard: a session, then the key `tricobot_conversation` (admins always pass).

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import { isEffectiveAdmin } from '../lib/auth.js'
import { userHasPermission } from '../lib/permissions.js'

export const tricobotConversationRouter: RouterType = Router()

/** A whole conversation is sent each time: keep it bounded. */
const MESSAGES_MAX = 40
const TEXTE_MAX = 4000

const corpsMessage = z.object({
  messages: z
    .array(z.object({ role: z.enum(['personne', 'tricobot']), texte: z.string().trim().min(1).max(TEXTE_MAX) }))
    .min(1)
    .max(MESSAGES_MAX),
  ecran: z.object({ chemin: z.string().max(300), titre: z.string().max(200) }).optional(),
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
    // Step 2: the model, with read-only tools on the database.
    res.json({ branche: true, reponse: 'Je suis branché, mais je ne sais pas encore lire la base : ça arrive.' })
  } catch (err) {
    console.error('Error in Tricobot conversation:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})
