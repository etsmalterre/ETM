// Web Push (lib/web-push.ts): the opt-in of a browser, per app. One factory,
// mounted by each app behind its own gate (Expe: /api/expe/push, routes/expe.ts).
// The person is the session's: nobody opts in a browser for someone else.
//
//   GET    /?endpoint=…   { cle: the VAPID public key (null: not configured),
//                           abonnement: 'moi' | 'autre' | 'aucun' } for this browser
//   POST   /abonnement    opt this browser in (PushSubscription.toJSON())
//   DELETE /abonnement?endpoint=…   opt it out
//   POST   /test          { endpoint }: a test notification to this browser

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import {
  PushNonConfigure, abonnements, abonner, clePubliquePush, desabonner, envoyerPush, lireAbonnement, titulaire,
  type AppPush, type MessagePush,
} from '../lib/web-push.js'

export interface OptionsPush {
  /** The test notification, its click target included. */
  test: MessagePush
}

const endpointDe = (v: unknown): string | null => (typeof v === 'string' && v.startsWith('https://') && v.length <= 2000 ? v : null)

export function createPushRouter(app: AppPush, options: OptionsPush): RouterType {
  const r = Router()

  r.get('/', async (req: Request, res: Response) => {
    try {
      const endpoint = endpointDe(req.query.endpoint)
      const qui = endpoint ? await titulaire(app, endpoint) : null
      res.json({ cle: clePubliquePush(), abonnement: qui === null ? 'aucun' : qui === req.userId ? 'moi' : 'autre' })
    } catch (err) {
      console.error(`Error reading push state (${app}):`, err)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  r.post('/abonnement', async (req: Request, res: Response) => {
    try {
      const a = lireAbonnement(req.body)
      if (!a) { res.status(400).json({ error: 'validation', message: 'Abonnement invalide.' }); return }
      if (!clePubliquePush()) { res.status(503).json({ error: 'non_configure', message: new PushNonConfigure().message }); return }
      await abonner(app, req.userId as number, a, req.get('user-agent') ?? '')
      res.json({ ok: true })
    } catch (err) {
      console.error(`Error saving push subscription (${app}):`, err)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  r.delete('/abonnement', async (req: Request, res: Response) => {
    try {
      const endpoint = endpointDe(req.query.endpoint)
      if (!endpoint) { res.status(400).json({ error: 'validation', message: 'Navigateur non précisé.' }); return }
      await desabonner(app, req.userId as number, endpoint)
      res.json({ ok: true })
    } catch (err) {
      console.error(`Error removing push subscription (${app}):`, err)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  r.post('/test', async (req: Request, res: Response) => {
    try {
      const endpoint = endpointDe((req.body as { endpoint?: unknown } | undefined)?.endpoint)
      const cible = endpoint ? (await abonnements(app, [req.userId as number])).find((a) => a.endpoint === endpoint) : undefined
      if (!cible) {
        res.status(404).json({ error: 'non_abonne', message: 'Les notifications ne sont pas activées pour vous sur ce navigateur.' })
        return
      }
      const b = await envoyerPush(app, [cible], options.test)
      if (b.retires) {
        res.status(410).json({ error: 'perdu', message: 'Le navigateur ne reçoit plus les notifications : activez-les à nouveau.' })
        return
      }
      if (b.erreurs.length) {
        res.status(502).json({ error: 'echec', message: `Le service de notification a refusé l’envoi (${b.erreurs[0]}).` })
        return
      }
      res.json({ ok: true })
    } catch (err) {
      if (err instanceof PushNonConfigure) { res.status(503).json({ error: 'non_configure', message: err.message }); return }
      console.error(`Error sending a test push (${app}):`, err)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  return r
}
