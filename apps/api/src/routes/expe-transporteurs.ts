// Expe › Transporteurs (lib/expe-transporteurs.ts), mounted on
// /api/expe/transporteurs behind exigerExpe(). Reading is open to every
// member; every write needs the key `edit_transporteurs` of Expe's store.
//
//   GET    /fiches                   every carrier with its contacts
//   POST   /fiches                   { nom } a new carrier
//   PUT    /fiches/:id               nom, tel, mail, commentaire, visible
//   POST   /fiches/:id/contacts      a contact
//   PUT    /contacts/:id             a contact corrected
//   DELETE /contacts/:id             a contact archived
//
// (GET /api/expe/transporteurs itself, the choice list, is routes/expe.ts.)

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import { isEffectiveAdmin } from '../lib/auth.js'
import {
  RefusTransporteur, ajouterContact, archiverContact, creerTransporteur, lireContact, lireModifTransporteur, listerFiches,
  modifierContact, modifierTransporteur,
} from '../lib/expe-transporteurs.js'
import { expeUserHasPermission } from '../lib/permissions-expe.js'
import { nomUtilisateur } from '../lib/stock-fini-mesures.js'

export const expeTransporteursRouter: RouterType = Router()

const STATUT: Record<RefusTransporteur['code'], number> = { introuvable: 404, nom_vide: 400, nom_pris: 409 }

function idDe(brut: string): number | null {
  const id = /^\d+$/.test(brut) ? Number(brut) : NaN
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

async function peutModifier(req: Request, res: Response): Promise<boolean> {
  if (await expeUserHasPermission(req.userId as number, isEffectiveAdmin(req), 'edit_transporteurs')) return true
  res.status(403).json({ error: 'forbidden', message: 'Vous n’avez pas le droit de gérer les transporteurs.' })
  return false
}

function repondre(res: Response, err: unknown, quoi: string): void {
  if (err instanceof RefusTransporteur) { res.status(STATUT[err.code]).json({ error: err.code, message: err.message }); return }
  console.error(`Error ${quoi}:`, err)
  res.status(500).json({ error: 'Internal server error' })
}

expeTransporteursRouter.get('/fiches', async (_req: Request, res: Response) => {
  try {
    res.json(await listerFiches())
  } catch (err) {
    repondre(res, err, 'listing Expe carriers')
  }
})

expeTransporteursRouter.post('/fiches', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const p = z.object({ nom: z.string().max(100) }).safeParse(req.body)
    if (!p.success) { res.status(400).json({ error: 'validation', message: 'Nom invalide.' }); return }
    res.status(201).json({ id: await creerTransporteur(p.data.nom) })
  } catch (err) {
    repondre(res, err, 'creating Expe carrier')
  }
})

expeTransporteursRouter.put('/fiches/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const m = lireModifTransporteur(req.body)
    if (!id || !m) { res.status(400).json({ error: 'validation', message: 'Modification invalide (adresse e-mail ?).' }); return }
    await modifierTransporteur(id, m)
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'updating Expe carrier')
  }
})

expeTransporteursRouter.post('/fiches/:id/contacts', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const c = lireContact(req.body)
    if (!id || !c) { res.status(400).json({ error: 'validation', message: 'Un nom ou une adresse e-mail valide est obligatoire.' }); return }
    const idcontact = await ajouterContact(id, c, { id: req.userId as number, nom: await nomUtilisateur(req.userId as number) })
    res.status(201).json({ id: idcontact })
  } catch (err) {
    repondre(res, err, 'adding Expe carrier contact')
  }
})

expeTransporteursRouter.put('/contacts/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const c = lireContact(req.body)
    if (!id || !c) { res.status(400).json({ error: 'validation', message: 'Un nom ou une adresse e-mail valide est obligatoire.' }); return }
    await modifierContact(id, c)
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'updating Expe carrier contact')
  }
})

expeTransporteursRouter.delete('/contacts/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    if (!id) { res.status(400).json({ error: 'validation' }); return }
    await archiverContact(id)
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'archiving Expe carrier contact')
  }
})
