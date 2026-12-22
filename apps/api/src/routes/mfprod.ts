// What MFProd (the fencing ERP, its own database) reads from the platform. Read-only.
//
// The caller is MFProd's API, not a person: a shared secret (MFPROD_TOKEN, header
// x-mfprod-token), like routes/recorder.ts. It FAILS CLOSED when the secret is not set.

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { filsPiste } from '../lib/fils-piste.js'

export const mfprodRouter: RouterType = Router()

mfprodRouter.use((req: Request, res: Response, next) => {
  const attendu = process.env.MFPROD_TOKEN
  if (!attendu) {
    res.status(503).json({ error: 'mfprod API disabled: MFPROD_TOKEN is not configured' })
    return
  }
  if (req.header('x-mfprod-token') !== attendu) {
    res.status(401).json({ error: 'bad or missing x-mfprod-token' })
    return
  }
  next()
})

/** GET /api/mfprod/fils-piste — the yarns of a piste: stock, need per roll, open orders. */
mfprodRouter.get('/fils-piste', async (_req: Request, res: Response) => {
  try {
    res.json(await filsPiste())
  } catch (e) {
    console.error('GET /mfprod/fils-piste', e)
    res.status(500).json({ error: 'Lecture des fils de piste impossible' })
  }
})
