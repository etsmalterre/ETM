// Expe › Sous-traitants (lib/expe-sous-traitants.ts), mounted on
// /api/expe/sous-traitants behind exigerExpe(). Reading is open to every
// member; a setting needs the key `edit_sous_traitants` of Expe's store.
//
//   GET /fiches       every sous-traitant with its transport settings
//   PUT /fiches/:id   { commande_enlevements }

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { isEffectiveAdmin } from '../lib/auth.js'
import { RefusSousTraitant, lireModifSousTraitant, listerSousTraitants, modifierSousTraitant } from '../lib/expe-sous-traitants.js'
import { expeUserHasPermission } from '../lib/permissions-expe.js'
import { nomUtilisateur } from '../lib/stock-fini-mesures.js'

export const expeSousTraitantsRouter: RouterType = Router()

expeSousTraitantsRouter.get('/fiches', async (_req: Request, res: Response) => {
  try {
    res.json(await listerSousTraitants())
  } catch (err) {
    console.error('Error listing Expe sous-traitants:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

expeSousTraitantsRouter.put('/fiches/:id', async (req: Request, res: Response) => {
  try {
    if (!(await expeUserHasPermission(req.userId as number, isEffectiveAdmin(req), 'edit_sous_traitants'))) {
      res.status(403).json({ error: 'forbidden', message: 'Vous n’avez pas le droit de régler les sous-traitants.' })
      return
    }
    const id = /^\d+$/.test(req.params.id) ? Number(req.params.id) : 0
    const m = lireModifSousTraitant(req.body)
    if (!(id > 0) || !m) { res.status(400).json({ error: 'validation', message: 'Réglage invalide.' }); return }
    await modifierSousTraitant(id, m, { id: req.userId as number, nom: await nomUtilisateur(req.userId as number) })
    res.json({ ok: true })
  } catch (err) {
    if (err instanceof RefusSousTraitant) { res.status(404).json({ error: err.code, message: err.message }); return }
    console.error('Error updating Expe sous-traitant:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})
