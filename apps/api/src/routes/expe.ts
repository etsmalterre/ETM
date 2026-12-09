// Expe (expe.intra.etsmalterre.com, repo expe): the routes only the shipping
// and transfer tracking app calls. Mounted at /api/expe behind exigerExpe()
// (index.ts): members of the app 'expe' only, 404 for anyone else.
//
// Expe is a window on the documents ETM, TRM and MFProd create: these routes
// never create an avis, a bon de transfert or an invoice, and never move stock.
// What they write is the physical movement: the carrier chosen (on the avis)
// and the shipment's tracking number (lib/expe-envoi.ts).
//
//   GET /transports?jours=30  the ETM transports of the window: the avis and
//                             avis divers grouped by what travels together,
//                             each with its computed status
//                             (lib/expe-departs.ts, lib/expe-transports.ts)
//   GET /avis/:kind/:id/pieces[?lieu=N]
//                             what an avis carries: its rolls under the order
//                             line they ship (kind formelle), its cartons and
//                             their articles (kind divers). `lieu` = the place
//                             the transport leaves from (magasin id, 0 = the
//                             factory): only the rolls sitting there
//                             (lib/expe-pieces.ts)
//   GET /transporteurs        the carriers a transport can be given
//   PUT /transports           write the carrier and / or the tracking number of
//                             a transport, named by its avis. Key
//                             `edit_transports` of Expe's own store
//                             (lib/expe-envoi.ts)
//   /push/…                   Windows notifications: the kinds on in this
//                             browser and its test (routes/push.ts,
//                             lib/web-push.ts)
//   POST /push/veiller        run the automate « Notifications À faire partir »
//                             now (lib/automates/notif-a-faire-partir): a dev or
//                             worktree API has no tick. An admin, or any member
//                             outside production.
//
// ⚠️ GET /transports and PUT /transports serve Expe 0.3.x only (the computed
// grouping of the avis). Since 2026-11-30 a transport is MADE by a person, for
// avis and bons alike: « À faire partir » and the transports live in
// routes/expe-transport.ts (GET /a-faire-partir, /envois…). Remove these two once
// Expe 0.4 is deployed.

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { listerDeparts, lireJours } from '../lib/expe-departs.js'
import { isEffectiveAdmin } from '../lib/auth.js'
import { RefusTransport, lireModifTransport, listerTransporteurs, modifierTransport } from '../lib/expe-envoi.js'
import { lireLieu } from '../lib/expe-pieces.js'
import { expeUserHasPermission } from '../lib/permissions-expe.js'
import { nomUtilisateur } from '../lib/stock-fini-mesures.js'
import { grouperEnTransports, type AdresseEnlevement } from '../lib/expe-transports.js'
import { loadEnlevementAdresse, loadPiecesAvis } from './expeditions.js'
import { expeTransportRouter } from './expe-transport.js'
import { expeCotationRouter } from './expe-cotation.js'
import { expeTransporteursRouter } from './expe-transporteurs.js'
import { expeSousTraitantsRouter } from './expe-sous-traitants.js'
import { createPushRouter } from './push.js'
import { SondageEnCoursError, sonder } from '../lib/agents/scheduler.js'
import { cleTache } from '../lib/automates/execution.js'
import { SLUG as SLUG_NOTIF_A_FAIRE_PARTIR, TYPE_A_FAIRE_PARTIR, famillesVisibles } from '../lib/automates/notif-a-faire-partir/notif-a-faire-partir.js'

export const expeRouter: RouterType = Router()

expeRouter.use('/', expeTransportRouter)
expeRouter.use('/', expeCotationRouter)
expeRouter.use('/transporteurs', expeTransporteursRouter)
expeRouter.use('/sous-traitants', expeSousTraitantsRouter)

expeRouter.post('/push/veiller', async (req: Request, res: Response) => {
  try {
    if (process.env.NODE_ENV === 'production' && !isEffectiveAdmin(req)) {
      res.status(403).json({ error: 'forbidden', message: 'Réservé à l’administrateur.' })
      return
    }
    const userId = req.userId as number
    const runs = await sonder(cleTache(SLUG_NOTIF_A_FAIRE_PARTIR), { id: userId, nom: await nomUtilisateur(userId) })
    res.json({ runs })
  } catch (err) {
    if (err instanceof SondageEnCoursError) { res.status(409).json({ error: 'en_cours', message: 'Une vérification est déjà en cours.' }); return }
    console.error('Error running the Expe notifications:', err)
    res.status(500).json({ error: 'Internal server error', message: err instanceof Error ? err.message : String(err) })
  }
})

expeRouter.use('/push', createPushRouter('expe', {
  // One kind today, for whoever may open a tab of « À faire partir ».
  types: async (req) => ((await famillesVisibles(req.userId as number, isEffectiveAdmin(req))).length ? [TYPE_A_FAIRE_PARTIR] : []),
  test: {
    titre: 'Notifications Expéditions activées',
    corps: 'Une notification comme celle-ci arrivera quand un document entrera dans À faire partir.',
    tag: 'test',
    url: '/a-faire-partir',
    icone: '/icons/expe-192.png',
  },
}))

expeRouter.get('/transports', async (req: Request, res: Response) => {
  try {
    const jours = lireJours(req.query.jours)
    const transports = grouperEnTransports(await listerDeparts(jours))

    // One pickup address per place (a handful of places, whatever the window).
    const lieux = Array.from(new Set(transports.map((t) => t.lieu.id).filter((id): id is number => id !== null)))
    const adresses = new Map<number, AdresseEnlevement>()
    await Promise.all(lieux.map(async (id) => { adresses.set(id, await loadEnlevementAdresse(id)) }))
    for (const t of transports) t.enlevement = t.lieu.id !== null ? adresses.get(t.lieu.id) ?? null : null

    res.json({ jours, transports })
  } catch (err) {
    console.error('Error fetching Expe transports:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

expeRouter.get('/avis/:kind/:id/pieces', async (req: Request, res: Response) => {
  try {
    const kind = req.params.kind === 'formelle' || req.params.kind === 'divers' ? req.params.kind : null
    const id = /^\d+$/.test(req.params.id) ? Number(req.params.id) : NaN
    if (!kind || !Number.isSafeInteger(id) || id <= 0) { res.status(404).json({ error: 'not found' }); return }
    const pieces = await loadPiecesAvis(kind, id, lireLieu(req.query.lieu))
    if (!pieces) { res.status(404).json({ error: 'not found' }); return }
    res.json(pieces)
  } catch (err) {
    console.error('Error fetching Expe avis pieces:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

expeRouter.get('/transporteurs', async (_req: Request, res: Response) => {
  try {
    res.json(await listerTransporteurs())
  } catch (err) {
    console.error('Error fetching Expe transporteurs:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const STATUT_REFUS: Record<RefusTransport['code'], number> = {
  avis_introuvable: 404,
  transporteur_introuvable: 404,
  envois_differents: 409,
}

expeRouter.put('/transports', async (req: Request, res: Response) => {
  try {
    // exigerExpe() (index.ts) already refused a request without a session.
    const userId = req.userId as number
    if (!(await expeUserHasPermission(userId, isEffectiveAdmin(req), 'edit_transports'))) {
      res.status(403).json({ error: 'forbidden', message: 'Vous n’avez pas le droit de modifier un transport.' })
      return
    }
    const modif = lireModifTransport(req.body)
    if (!modif) { res.status(400).json({ error: 'validation', message: 'Modification invalide.' }); return }
    const fait = await modifierTransport(modif, { id: userId, nom: await nomUtilisateur(userId) })
    res.json({ ok: true, ...fait })
  } catch (err) {
    if (err instanceof RefusTransport) {
      res.status(STATUT_REFUS[err.code]).json({ error: err.code, message: err.message })
      return
    }
    console.error('Error updating Expe transport:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})
