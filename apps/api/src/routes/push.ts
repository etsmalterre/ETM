// Web Push (lib/web-push.ts): which kinds of notification a person switches on
// in this browser, per app. One factory, mounted by each app behind its own
// gate (Expe: /api/expe/push, routes/expe.ts) with its catalog of kinds; the
// dialog is ETM web's components/push/DialogueNotifications.tsx. The person is
// the session's: nobody switches a browser on for someone else.
//
//   GET    /?endpoint=…   { cle: the VAPID public key (null: not configured),
//                           types: the kinds this person may receive,
//                           actifs: those switched on for them in this browser,
//                           autre: this browser notifies another person }
//   PUT    /abonnement    { abonnement: PushSubscription.toJSON(), types: [...] }
//                           the kinds on in this browser (none: forgotten)
//   DELETE /abonnement?endpoint=…   every kind off in this browser
//   POST   /test          { endpoint }: a test notification to this browser

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import {
  PushNonConfigure, abonnements, abonner, clePubliquePush, desabonner, envoyerPush, lireAbonnement, titulaire,
  type AppPush, type MessagePush, type TypePush,
} from '../lib/web-push.js'

export interface OptionsPush {
  /** The kinds this person may switch on (their rights decide). */
  types(req: Request): Promise<TypePush[]>
  /** The test notification, its click target included. */
  test: MessagePush
}

const endpointDe = (v: unknown): string | null => (typeof v === 'string' && v.startsWith('https://') && v.length <= 2000 ? v : null)

/** The kinds asked, kept when the person may receive them. Pure. */
export function typesRetenus(demandes: unknown, permis: readonly TypePush[]): string[] | null {
  if (!Array.isArray(demandes) || !demandes.every((t) => typeof t === 'string')) return null
  return permis.map((t) => t.cle).filter((c) => demandes.includes(c))
}

export function createPushRouter(app: AppPush, options: OptionsPush): RouterType {
  const r = Router()

  r.get('/', async (req: Request, res: Response) => {
    try {
      const endpoint = endpointDe(req.query.endpoint)
      const t = endpoint ? await titulaire(app, endpoint) : null
      const types = await options.types(req)
      const moi = t?.idutilisateur === req.userId
      res.json({
        cle: clePubliquePush(),
        types,
        actifs: moi ? types.map((x) => x.cle).filter((c) => t!.types.includes(c)) : [],
        autre: !!t && !moi,
      })
    } catch (err) {
      console.error(`Error reading push state (${app}):`, err)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  r.put('/abonnement', async (req: Request, res: Response) => {
    try {
      const body = req.body as { abonnement?: unknown; types?: unknown } | undefined
      const a = lireAbonnement(body?.abonnement)
      const types = typesRetenus(body?.types, await options.types(req))
      if (!a || !types) { res.status(400).json({ error: 'validation', message: 'Abonnement invalide.' }); return }
      if (!clePubliquePush()) { res.status(503).json({ error: 'non_configure', message: new PushNonConfigure().message }); return }
      await abonner(app, req.userId as number, a, req.get('user-agent') ?? '', types)
      res.json({ actifs: types })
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
      const cible = endpoint
        ? (await abonnements(app, { idsUtilisateurs: [req.userId as number] })).find((a) => a.endpoint === endpoint)
        : undefined
      if (!cible) {
        res.status(404).json({ error: 'non_abonne', message: 'Aucune notification n’est activée pour vous sur ce navigateur.' })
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
