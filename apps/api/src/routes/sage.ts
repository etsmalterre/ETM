// The entries read from Sage 50 by `apps/sage-lecteur`:
//
//   POST /api/sage/ecritures   a folder's entries, whole
//   POST /api/sage/inchange    nothing moved since the last sending (409: send it all)
//   POST /api/sage/documents/manquants | /documents/fichier | /documents   the documents
//
// Write only, for a headless program: a shared secret (SAGE_TOKEN), like the
// recorder. Fails closed: without the secret every call is refused.

import { timingSafeEqual } from 'node:crypto'
import { Router, type Request, type RequestHandler, type Response, type Router as RouterType } from 'express'
import type { z } from 'zod'
import { documentsSchema, enregistrerDocuments, enregistrerFichier, fichierSchema, fichiersManquants } from '../lib/sage-documents.js'
import { RefusSage, confirmerLecture, enregistrerLecture, inchangeSchema, lectureSchema } from '../lib/sage-ecritures.js'

export const sageRouter: RouterType = Router()

const exigerCle: RequestHandler = (req, res, next) => {
  const attendu = Buffer.from(process.env.SAGE_TOKEN ?? '')
  const recu = Buffer.from(req.header('x-sage-token') ?? '')
  if (!attendu.length) return void res.status(503).json({ error: 'SAGE_TOKEN n’est pas configuré.' })
  if (recu.length !== attendu.length || !timingSafeEqual(recu, attendu)) return void res.status(401).json({ error: 'Clé refusée.' })
  next()
}

const recevoir = <S extends z.ZodTypeAny>(schema: S, faire: (x: z.output<S>) => Promise<unknown>) => async (req: Request, res: Response) => {
  const lu = schema.safeParse(req.body)
  if (!lu.success) return void res.status(400).json({ error: 'Lecture illisible.', detail: lu.error.issues.slice(0, 3) })
  try {
    res.json((await faire(lu.data)) ?? { ok: true })
  } catch (e) {
    if (e instanceof RefusSage) return void res.status(e.statut).json({ error: e.message })
    console.error('[sage]', e)
    res.status(500).json({ error: 'L’envoi n’a pas pu être enregistré.' })
  }
}

sageRouter.use(exigerCle)
sageRouter.post('/ecritures', recevoir(lectureSchema, enregistrerLecture))
sageRouter.post('/inchange', recevoir(inchangeSchema, confirmerLecture))
sageRouter.post('/documents/manquants', recevoir(documentsSchema, fichiersManquants))
sageRouter.post('/documents/fichier', recevoir(fichierSchema, enregistrerFichier))
sageRouter.post('/documents', recevoir(documentsSchema, enregistrerDocuments))
