// /api/tricobot-conversation — Tricobot's conversation, opened from
// Tricobot's head in ETM's header (feature ia-general, Vincent 2026-12-21/22):
// a general AI that answers questions about the factory, read-only.
//
//   GET  /etat     whether the caller may talk to Tricobot, and whether the
//                  model is plugged in yet
//   POST /message  { messages: [{ role, texte, fichiers?, documents?, brouillons? }],
//                    ecran: { chemin, titre, sujet? }, fil? }
//                  → { reponse, branche, brouillons, fil }
//   GET /fils?q=, GET|DELETE /fils/:id            the person's kept conversations
//   GET /souvenirs, DELETE /souvenirs/:id         what Tricobot remembers of them
//   POST /dictee   a recording (raw body, audio/*) → { texte }; never kept
//
// The model (lib/tricobot-conversation/cerveau.ts) runs once ANTHROPIC_API_KEY
// is set — the company's Claude API account (Vincent 2026-12-22: never a
// personal subscription); until then the route answers that Tricobot is not
// connected yet. Tricobot reads ETM through the API's own GET routes, as the
// person (lib/tricobot-conversation/lecture.ts). It writes the journal row of each
// question (tricobot_conversation) and, asked for one, a mail DRAFT in a mailbox
// ticked for the person (lib/tricobot-conversation/brouillons.ts).
//
// Guard: a session, then the key `tricobot_conversation` (admins always pass).

import express, { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import { isEffectiveAdmin } from '../lib/auth.js'
import { userHasPermission } from '../lib/permissions.js'
import { mpsPg } from '../lib/mps-pg.js'
import { repondre } from '../lib/tricobot-conversation/cerveau.js'
import { garderEchange, lireFilGarde, lireSouvenirs, listerFils, oublier, proprietaire, supprimerFil } from '../lib/tricobot-conversation/historique.js'
import { lireEtm } from '../lib/tricobot-conversation/lecture.js'
import { BoiteRefusee, boitesCochees, boitesLisibles, boitesPossibles, cocherBoites } from '../lib/tricobot-conversation/boites.js'
import { FichierRefuse, TYPES_FICHIER, verifierFichiers } from '../lib/tricobot-conversation/fichiers.js'
import { dicter } from '../lib/tricobot-conversation/dictee.js'
import { requireAdmin } from '../lib/auth.js'

export const tricobotConversationRouter: RouterType = Router()

/** A whole conversation is sent each time: keep it bounded. */
const MESSAGES_MAX = 40
const TEXTE_MAX = 4000
/** Tricobot's own answers come back too, and may be longer than a question. */
const REPONSE_MAX = 40_000

const corpsMessage = z.object({
  messages: z
    .array(z.discriminatedUnion('role', [
      z.object({
        role: z.literal('personne'),
        texte: z.string().trim().min(1).max(TEXTE_MAX),
        fichiers: z.array(z.object({ nom: z.string().trim().min(1).max(200), type: z.enum(TYPES_FICHIER), contenu: z.string().min(1) })).max(20).optional(),
        documents: z.array(z.string().max(200)).max(20).optional(),
      }),
      z.object({
        role: z.literal('tricobot'),
        texte: z.string().trim().min(1).max(REPONSE_MAX),
        brouillons: z.array(z.object({
          id: z.string().max(80), boite: z.string().max(200), conversation: z.string().max(80),
          a: z.array(z.string().max(200)).max(20), cc: z.array(z.string().max(200)).max(20),
          objet: z.string().max(500), corps: z.string().max(10_000),
        })).max(5).optional(),
      }),
    ]))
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
  /** The kept conversation this one goes on with. */
  fil: z.number().int().positive().optional(),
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
      res.json({ autorise: false, branche: false, historique: false })
      return
    }
    const autorise = await userHasPermission(req.userId, isEffectiveAdmin(req), 'tricobot_conversation')
    res.json({ autorise, branche: autorise && tricobotBranche(), historique: autorise && proprietaire(req) !== null })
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
    const { messages, ecran, fil } = corps.data
    if (messages[messages.length - 1].role !== 'personne') {
      res.status(400).json({ error: 'invalid_body' })
      return
    }
    const fichiers = messages.flatMap((m) => (m.role === 'personne' ? (m.fichiers ?? []) : []))
    try {
      await verifierFichiers(fichiers)
    } catch (err) {
      if (!(err instanceof FichierRefuse)) throw err
      res.status(422).json({ error: 'fichier_refuse', message: err.message })
      return
    }
    const userId = req.userId!
    const t0 = Date.now()
    const question = messages[messages.length - 1].texte
    const journal = (r: { reponse: string; lectures?: string[]; modele?: string; entree?: number; sortie?: number; erreur?: string }) =>
      mpsPg()`
        INSERT INTO tricobot_conversation (idutilisateur, ecran, question, reponse, lectures, modele, jetons_entree, jetons_sortie, duree_ms, erreur)
        VALUES (${userId}, ${ecran?.titre ?? ''}, ${question}, ${r.reponse}, ${mpsPg().json(r.lectures ?? [])},
                ${r.modele ?? ''}, ${r.entree ?? 0}, ${r.sortie ?? 0}, ${Date.now() - t0}, ${r.erreur ?? ''})`.catch((e) =>
        console.error('Tricobot conversation: journal not written', e),
      )
    // An answer may take longer than nginx waits for a silent API (60 s): a
    // space now and then, which JSON ignores. Every answer below is a 200.
    res.type('json')
    const vivant = setInterval(() => res.write(' '), 20_000)
    const rendre = (corps: object) => {
      clearInterval(vivant)
      res.end(JSON.stringify(corps))
    }
    try {
      const [moi] = await mpsPg()<{ prenom: string | null; nom: string | null }[]>`
        SELECT prenom, nom FROM utilisateur WHERE idutilisateur = ${userId}`
      const personne = `${moi?.prenom ?? ''} ${moi?.nom ?? ''}`.trim() || 'une personne de l’entreprise'
      const moiMeme = proprietaire(req)
      const [boites, souvenirs] = await Promise.all([boitesLisibles(req), moiMeme === null ? [] : lireSouvenirs(moiMeme)])
      const r = await repondre(req, personne, messages, ecran, boites, moiMeme === null ? null : { userId: moiMeme, fil, souvenirs })
      // An answer built from a mailbox may quote its mails: the journal keeps
      // the question and which mailbox was read, never the answer (the spirit
      // of « never a mail's body » of mail_flux).
      // A document given to Tricobot, likewise: not even its name is kept.
      const lus = [...r.boitesLues, ...(fichiers.length ? [`${fichiers.length} document(s) joint(s)`] : []), ...(r.passeLu ? ['des conversations passées'] : [])]
      const garde = lus.length ? `[réponse non gardée : a lu ${lus.join(', ')}]` : r.reponse
      await journal({ reponse: garde, lectures: r.lectures, modele: r.modele, entree: r.jetonsEntree, sortie: r.jetonsSortie })
      // The person's own history, the whole answer (historique.ts). Not kept is
      // no reason to lose the answer.
      const derniere = messages[messages.length - 1]
      const documents = derniere.role === 'personne' ? (derniere.fichiers ?? []).map((f) => f.nom) : []
      const filGarde = moiMeme === null ? undefined : await garderEchange(moiMeme, fil, { question, documents, reponse: r.reponse, brouillons: r.brouillons }).catch((e) => {
        console.error('Tricobot conversation: history not written', e)
        return undefined
      })
      rendre({ branche: true, reponse: r.reponse, brouillons: r.brouillons, fil: filGarde })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('Tricobot conversation: model call failed', err)
      await journal({ reponse: '', erreur: message.slice(0, 500) })
      const credit = /credit balance/i.test(message)
      rendre({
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

// ── The person's history and what Tricobot remembers of them ──
// Theirs only: « Voir comme » finds nothing (proprietaire()).

const pourMoi = (faire: (userId: number, req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
  try {
    if (!(await peutParler(req, res))) return
    const moi = proprietaire(req)
    if (moi === null) {
      res.status(403).json({ error: 'voir_comme' })
      return
    }
    await faire(moi, req, res)
  } catch (err) {
    console.error('Tricobot history:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
}
const idDe = (req: Request) => (/^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : 0)

tricobotConversationRouter.get('/fils', pourMoi(async (moi, req, res) => {
  res.json(await listerFils(moi, typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : ''))
}))
tricobotConversationRouter.get('/fils/:id', pourMoi(async (moi, req, res) => {
  const f = await lireFilGarde(moi, idDe(req))
  if (f) res.json(f)
  else res.status(404).json({ error: 'not found' })
}))
tricobotConversationRouter.delete('/fils/:id', pourMoi(async (moi, req, res) => {
  res.status((await supprimerFil(moi, idDe(req))) ? 200 : 404).json({})
}))
tricobotConversationRouter.get('/souvenirs', pourMoi(async (moi, _req, res) => {
  res.json(await lireSouvenirs(moi))
}))
tricobotConversationRouter.delete('/souvenirs/:id', pourMoi(async (moi, req, res) => {
  res.status((await oublier(moi, idDe(req))) ? 200 : 404).json({})
}))

// ── Dictation ─────────────────────────────────────────────
// The recording goes to the transcription (lib/mistral.ts) and is dropped; the
// text goes back to the person's field, who reads it before sending.

tricobotConversationRouter.post(
  '/dictee',
  // The right first: nobody else's megabytes are read.
  async (req: Request, res: Response, next) => {
    try {
      if (await peutParler(req, res)) next()
    } catch (err) {
      next(err)
    }
  },
  express.raw({ type: 'audio/*', limit: '10mb' }),
  async (req: Request, res: Response) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: 'invalid_body' })
      return
    }
    try {
      res.json({ texte: await dicter(req.body, req.headers['content-type'] ?? 'audio/webm') })
    } catch (err) {
      console.error('Tricobot dictation failed:', err)
      res.status(502).json({ error: 'dictee_impossible' })
    }
  },
)

// ── The mailboxes ticked per person (console › Utilisateurs, admins only) ──
//   GET /boites/possibles   contact@ and the domain addresses of the accounts
//   GET /boites/:userId     { boites }
//   PUT /boites/:userId     { boites } → { boites }

tricobotConversationRouter.get('/boites/possibles', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return
  try {
    res.json(await boitesPossibles())
  } catch (err) {
    console.error('Tricobot boites possibles:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

tricobotConversationRouter.get('/boites/:userId', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return
  const id = parseInt(req.params.userId, 10)
  if (!(id > 0)) {
    res.status(400).json({ error: 'invalid id' })
    return
  }
  try {
    res.json({ boites: await boitesCochees(id) })
  } catch (err) {
    console.error('Tricobot boites:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const corpsBoites = z.object({ boites: z.array(z.string().max(200)).max(50) })

tricobotConversationRouter.put('/boites/:userId', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return
  const id = parseInt(req.params.userId, 10)
  const corps = corpsBoites.safeParse(req.body)
  if (!(id > 0) || !corps.success) {
    res.status(400).json({ error: 'invalid body' })
    return
  }
  try {
    res.json({ boites: await cocherBoites(id, corps.data.boites) })
  } catch (err) {
    if (err instanceof BoiteRefusee) {
      res.status(400).json({ error: 'boite_refusee', boites: err.boites })
      return
    }
    console.error('Tricobot cocher boites:', err)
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
