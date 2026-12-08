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
//   GET    /fiches/:id/grilles       its price grids, latest period first
//   POST   /fiches/:id/grilles       { valable_du, valable_au, libelle, copie_de } a grid
//   GET    /grilles/:id              a grid with its rows and TRANCHES
//   PUT    /grilles/:id              period, wording, conditions, rows changed
//   DELETE /grilles/:id              a grid
//   GET    /grilles/:id/localites?q= the communes of its « haute montagne » / « île » rows
//   GET    /grilles/:id/prix?departement=&zone=&poids=
//                                    what it says a shipment costs (lib/expe-grilles.ts)
//   GET    /fiches/:id/factures      its invoices, checked (lib/expe-factures.ts)
//   POST   /fiches/:id/factures      multipart `fichier`: a PDF dropped, read by Tricobot
//   GET    /factures/:id             an invoice, line by line, with its checks
//   GET    /factures/:id/pdf         its PDF
//   PUT    /factures/:id             corrected (or typed) as a whole
//   PUT    /factures/:id/verifiee    { verifiee }: the fact « a person checked it »
//   DELETE /factures/:id             removed (kept, supprime_le)
//   GET    /factures/lignes/:id/candidats   the transports a line may be matched to
//   PUT    /factures/lignes/:id/transport   { idenvoi } | { sans_transport } | { aucun }
//
// (GET /api/expe/transporteurs itself, the choice list, is routes/expe.ts.)

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import multer from 'multer'
import { z } from 'zod'
import { isEffectiveAdmin } from '../lib/auth.js'
import {
  RefusTransporteur, ajouterContact, archiverContact, creerTransporteur, lireContact, lireModifTransporteur, listerFiches,
  modifierContact, modifierTransporteur,
} from '../lib/expe-transporteurs.js'
import {
  RefusGrille, TRANCHES, ZONES, calculerPrix, chercherLocalites, creerGrille, lireCreationGrille, lireGrille, lireModifGrille, listerGrilles,
  modifierGrille, supprimerGrille, type Zone,
} from '../lib/expe-grilles.js'
import {
  RefusFacture, actionsFactures, candidats, deposerFacture, lireFacture, lireFichierFacture, lireRapprochement, lireSaisieFacture,
  listerFactures, marquerVerifiee, modifierFacture, rapprocherLigne, supprimerFacture,
} from '../lib/expe-factures.js'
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

const STATUT_GRILLE: Record<RefusGrille['code'], number> = { introuvable: 404, chevauchement: 409, copie_introuvable: 404 }
const STATUT_FACTURE: Record<RefusFacture['code'], number> = {
  introuvable: 404, deja_deposee: 409, pas_un_pdf: 400, ligne_introuvable: 404, transport_introuvable: 404,
}

function repondre(res: Response, err: unknown, quoi: string): void {
  if (err instanceof RefusTransporteur) { res.status(STATUT[err.code]).json({ error: err.code, message: err.message }); return }
  if (err instanceof RefusGrille) { res.status(STATUT_GRILLE[err.code]).json({ error: err.code, message: err.message }); return }
  if (err instanceof RefusFacture) {
    res.status(STATUT_FACTURE[err.code]).json({ error: err.code, message: err.message, ...(err.idfacture && { idfacture: err.idfacture }) })
    return
  }
  console.error(`Error ${quoi}:`, err)
  res.status(500).json({ error: 'Internal server error' })
}

expeTransporteursRouter.get('/fiches', async (_req: Request, res: Response) => {
  try {
    // Each carrier with what its invoices ask of Malterre (null: nothing).
    const [fiches, actions] = await Promise.all([listerFiches(), actionsFactures()])
    res.json(fiches.map((f) => ({ ...f, action_factures: actions.get(f.id) ?? null })))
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

// ── Price grids (lib/expe-grilles.ts) ─────────────────────

const auteur = async (req: Request) => ({ id: req.userId as number, nom: await nomUtilisateur(req.userId as number) })

expeTransporteursRouter.get('/fiches/:id/grilles', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    if (!id) { res.status(404).json({ error: 'not found' }); return }
    res.json(await listerGrilles(id))
  } catch (err) {
    repondre(res, err, 'listing Expe carrier grids')
  }
})

expeTransporteursRouter.post('/fiches/:id/grilles', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const c = lireCreationGrille(req.body)
    if (!id || !c) { res.status(400).json({ error: 'validation', message: 'Période invalide.' }); return }
    const existe = await lireFicheExiste(id)
    if (!existe) { res.status(404).json({ error: 'introuvable', message: 'Ce transporteur n’existe plus.' }); return }
    res.status(201).json({ id: await creerGrille(id, c, await auteur(req)) })
  } catch (err) {
    repondre(res, err, 'creating Expe carrier grid')
  }
})

expeTransporteursRouter.get('/grilles/:id', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    const g = id ? await lireGrille(id) : null
    if (!g) { res.status(404).json({ error: 'introuvable', message: 'Cette grille n’existe plus.' }); return }
    // The tranches come with it: the screen draws its columns from them.
    res.json({ ...g, tranches: TRANCHES })
  } catch (err) {
    repondre(res, err, 'reading Expe carrier grid')
  }
})

expeTransporteursRouter.put('/grilles/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const m = lireModifGrille(req.body)
    if (!id || !m) { res.status(400).json({ error: 'validation', message: 'Modification invalide.' }); return }
    await modifierGrille(id, m, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'updating Expe carrier grid')
  }
})

expeTransporteursRouter.delete('/grilles/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    if (!id) { res.status(400).json({ error: 'validation' }); return }
    await supprimerGrille(id)
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'deleting Expe carrier grid')
  }
})

expeTransporteursRouter.get('/grilles/:id/localites', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    if (!id) { res.status(404).json({ error: 'not found' }); return }
    res.json(await chercherLocalites(id, typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : ''))
  } catch (err) {
    repondre(res, err, 'searching Expe grid communes')
  }
})

expeTransporteursRouter.get('/grilles/:id/prix', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    const departement = typeof req.query.departement === 'string' ? req.query.departement.trim() : ''
    const zone = (ZONES as readonly string[]).includes(String(req.query.zone ?? 'normale')) ? (String(req.query.zone ?? 'normale') as Zone) : null
    const poids = Number(String(req.query.poids ?? '').replace(',', '.'))
    if (!id || !/^\d{2}$/.test(departement) || !zone || !Number.isFinite(poids)) {
      res.status(400).json({ error: 'validation', message: 'Département (2 chiffres) et poids attendus.' })
      return
    }
    const g = await lireGrille(id)
    if (!g) { res.status(404).json({ error: 'introuvable', message: 'Cette grille n’existe plus.' }); return }
    res.json(calculerPrix(g.lignes, departement, zone, poids))
  } catch (err) {
    repondre(res, err, 'computing Expe grid price')
  }
})

async function lireFicheExiste(id: number): Promise<boolean> {
  return (await listerFiches()).some((f) => f.id === id)
}

// ── Invoices (lib/expe-factures.ts) ───────────────────────

const depot = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } })

expeTransporteursRouter.get('/fiches/:id/factures', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    if (!id) { res.status(404).json({ error: 'not found' }); return }
    res.json(await listerFactures(id))
  } catch (err) {
    repondre(res, err, 'listing Expe carrier invoices')
  }
})

expeTransporteursRouter.post('/fiches/:id/factures', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    if (!id || !(await lireFicheExiste(id))) { res.status(404).json({ error: 'introuvable', message: 'Ce transporteur n’existe plus.' }); return }
    // multer runs after the guard: a caller without the right never streams a file in.
    try {
      await new Promise<void>((resolve, reject) => depot.single('fichier')(req, res, (err: unknown) => (err ? reject(err) : resolve())))
    } catch (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'fichier_trop_gros', message: 'Le fichier dépasse 25 Mo.' })
        return
      }
      throw err
    }
    if (!req.file || req.file.buffer.length === 0) { res.status(400).json({ error: 'fichier_manquant', message: 'Le fichier est vide.' }); return }
    // multer decodes the multipart filename as Latin-1; browsers send UTF-8.
    const nom = Buffer.from(req.file.originalname ?? '', 'latin1').toString('utf8').trim() || 'facture.pdf'
    res.status(201).json(await deposerFacture(id, { nom, type: req.file.mimetype, contenu: req.file.buffer }, await auteur(req)))
  } catch (err) {
    repondre(res, err, 'adding Expe carrier invoice')
  }
})

expeTransporteursRouter.get('/factures/lignes/:id/candidats', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    if (!id) { res.status(404).json({ error: 'not found' }); return }
    res.json(await candidats(id))
  } catch (err) {
    repondre(res, err, 'listing Expe invoice line candidates')
  }
})

expeTransporteursRouter.put('/factures/lignes/:id/transport', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const r = lireRapprochement(req.body)
    if (!id || !r) { res.status(400).json({ error: 'validation', message: 'Rapprochement invalide (une raison ?).' }); return }
    await rapprocherLigne(id, r, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'matching Expe invoice line')
  }
})

expeTransporteursRouter.get('/factures/:id', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    const f = id ? await lireFacture(id) : null
    if (!f) { res.status(404).json({ error: 'introuvable', message: 'Cette facture n’existe plus.' }); return }
    res.json(f)
  } catch (err) {
    repondre(res, err, 'reading Expe carrier invoice')
  }
})

expeTransporteursRouter.get('/factures/:id/pdf', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    const f = id ? await lireFichierFacture(id) : null
    if (!f) { res.status(404).json({ error: 'introuvable', message: 'Cette facture n’a pas de PDF.' }); return }
    res.setHeader('Content-Type', f.type || 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.nom)}`)
    // Shown in the dialog's iframe, as every /pdf route.
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.end(f.contenu)
  } catch (err) {
    repondre(res, err, 'reading Expe carrier invoice PDF')
  }
})

expeTransporteursRouter.put('/factures/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const s = lireSaisieFacture(req.body)
    if (!id || !s) { res.status(400).json({ error: 'validation', message: 'Facture invalide.' }); return }
    await modifierFacture(id, s, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'updating Expe carrier invoice')
  }
})

expeTransporteursRouter.put('/factures/:id/verifiee', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    if (!id || typeof req.body?.verifiee !== 'boolean') { res.status(400).json({ error: 'validation' }); return }
    await marquerVerifiee(id, req.body.verifiee, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'checking Expe carrier invoice')
  }
})

expeTransporteursRouter.delete('/factures/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    if (!id) { res.status(400).json({ error: 'validation' }); return }
    await supprimerFacture(id, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'removing Expe carrier invoice')
  }
})
