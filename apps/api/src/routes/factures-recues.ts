// Console Administration › Comptabilité › Factures reçues (2026-12-22), one
// router per company behind `exigerConsole` (the screen's grant is the whole
// right, reads and writes):
//
//   GET    /                         the invoices, newest first
//   GET    /comptes                  the company's Sage accounts, the suppliers known
//   POST   /                         multipart, `fichier` optional: a new empty invoice
//   GET    /:id                      one invoice
//   PUT    /:id                      saved as a whole (saisieSchema)
//   DELETE /:id                      removed (kept, supprime_le)
//   POST   /:id/documents            multipart `fichier`
//   GET    /:id/documents/:doc       its bytes, inline
//   DELETE /:id/documents/:doc       removed (kept, supprime_le)
//   POST   /:id/lecture              read (again) by Tricobot, in the background
//   POST   /:id/valider              what he read is checked: his score
//   GET    /export                   what the next XImport file would hold, the one waiting
//   POST   /export                   make the file ({ ids }: what the person was shown)
//   GET    /export/:id/fichier       XImport.txt
//   POST   /export/:id/confirmer     loaded into Sage: its invoices are « Terminées »
//   POST   /export/:id/annuler       not loaded: they are to do again
//   POST   /:id/rouvrir              a « Terminée » put back to do
//   PUT    /:id/retour               why he was wrong (« Former Tricobot »)
//
// Errors are `{ error: '<French sentence>' }`: the screen shows it as is.

import { Router, type Request, type RequestHandler, type Response, type Router as RouterType } from 'express'
import multer from 'multer'
import {
  RefusFactureRecue, ajouterDocument, commenter, comptes, creer, lancerLecture, lire, lireDocument, lister, modifier, retirerDocument, supprimer, valider,
  type Fichier, type SocieteFacture,
} from '../lib/factures-recues.js'
import { annulerExport, apercuExport, confirmerExport, fichierExport, genererExport, rouvrir } from '../lib/factures-recues-export.js'
import { refusSaisie, saisieSchema } from '../lib/factures-recues-regles.js'
import { auteur } from './agents-ia.js'

const MO = 25
const depot = multer({ storage: multer.memoryStorage(), limits: { fileSize: MO * 1024 * 1024, files: 1 } })

const idDe = (v: string) => {
  if (!/^\d{1,15}$/.test(v) || Number(v) === 0) throw new RefusFactureRecue(404, 'Cette facture n’existe plus.')
  return Number(v)
}

async function recevoir(req: Request, res: Response): Promise<Fichier | null> {
  try {
    await new Promise<void>((ok, ko) => depot.single('fichier')(req, res, (e: unknown) => (e ? ko(e) : ok())))
  } catch (e) {
    if (e instanceof multer.MulterError) {
      throw e.code === 'LIMIT_FILE_SIZE'
        ? new RefusFactureRecue(413, `Le fichier dépasse ${MO} Mo.`)
        : new RefusFactureRecue(400, 'Le fichier n’a pas pu être reçu.')
    }
    throw e
  }
  if (!req.file) return null
  // multer decodes the multipart filename as Latin-1; browsers send UTF-8.
  const nom = Buffer.from(req.file.originalname ?? '', 'latin1').toString('utf8').trim() || 'facture'
  return { nom, contenu: req.file.buffer }
}

export function createFacturesRecuesRouter(societe: SocieteFacture): RouterType {
  const router: RouterType = Router()

  const route = (quoi: string, f: (req: Request, res: Response, qui: number) => Promise<void>): RequestHandler => async (req, res) => {
    if (req.userId === undefined) { res.status(401).json({ error: 'Vous n’êtes pas connecté.' }); return }
    try {
      await f(req, res, req.userId)
    } catch (err) {
      if (err instanceof RefusFactureRecue) { res.status(err.status).json({ error: err.message }); return }
      console.error(`[factures-recues] ${quoi}`, err)
      res.status(500).json({ error: 'La demande n’a pas abouti. Réessayez dans un instant.' })
    }
  }

  router.get('/', route('list', async (_req, res) => { res.json({ factures: await lister(societe) }) }))
  router.get('/comptes', route('accounts', async (_req, res) => { res.json(await comptes(societe)) }))

  router.post('/', route('create', async (req, res, qui) => {
    const fichier = await recevoir(req, res)
    const par = await auteur(qui)
    const id = await creer(societe, fichier, par)
    // Read at once. A reading that cannot start never loses the invoice: it is typed.
    if (fichier) await lancerLecture(societe, id, par).catch((err) => console.error('[factures-recues] start reading', id, err))
    res.status(201).json(await lire(societe, id))
  }))

  // Before /:id.
  router.get('/export', route('export preview', async (_req, res) => { res.json(await apercuExport(societe)) }))
  router.post('/export', route('export', async (req, res, qui) => {
    const ids: unknown = req.body?.ids
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((x) => Number.isSafeInteger(x))) throw new RefusFactureRecue(400, 'Aucune facture à exporter.')
    await genererExport(societe, ids as number[], await auteur(qui))
    res.status(201).json(await apercuExport(societe))
  }))
  router.get('/export/:id/fichier', route('export file', async (req, res) => {
    const contenu = await fichierExport(societe, idDe(req.params.id))
    // Single-byte like the sales export; the content is ASCII.
    res.setHeader('Content-Type', 'text/plain; charset=iso-8859-1')
    res.setHeader('Content-Disposition', 'attachment; filename="XImport.txt"')
    res.setHeader('Cache-Control', 'private, no-store')
    res.end(Buffer.from(contenu, 'latin1'))
  }))
  router.post('/export/:id/confirmer', route('export confirm', async (req, res, qui) => {
    await confirmerExport(societe, idDe(req.params.id), await auteur(qui))
    res.json(await apercuExport(societe))
  }))
  router.post('/export/:id/annuler', route('export cancel', async (req, res, qui) => {
    await annulerExport(societe, idDe(req.params.id), await auteur(qui))
    res.json(await apercuExport(societe))
  }))
  router.post('/:id/rouvrir', route('reopen', async (req, res) => {
    const id = idDe(req.params.id)
    await rouvrir(societe, id)
    res.json(await lire(societe, id))
  }))

  router.get('/:id', route('read', async (req, res) => { res.json(await lire(societe, idDe(req.params.id))) }))

  router.put('/:id', route('save', async (req, res, qui) => {
    const id = idDe(req.params.id)
    const s = saisieSchema.safeParse(req.body)
    if (!s.success) throw new RefusFactureRecue(400, refusSaisie(s.error))
    await modifier(societe, id, s.data, await auteur(qui))
    res.json(await lire(societe, id))
  }))

  router.delete('/:id', route('delete', async (req, res, qui) => {
    await supprimer(societe, idDe(req.params.id), await auteur(qui))
    res.json({ ok: true })
  }))

  router.post('/:id/lecture', route('read with Tricobot', async (req, res, qui) => {
    const id = idDe(req.params.id)
    if (!(await lancerLecture(societe, id, await auteur(qui)))) {
      throw new RefusFactureRecue(409, 'Tricobot est à l’arrêt : le mettre en service dans Agents IA › Lecture facture.')
    }
    res.status(202).json(await lire(societe, id))
  }))

  router.post('/:id/valider', route('validate', async (req, res, qui) => {
    const id = idDe(req.params.id)
    const { commentaire, repris } = req.body ?? {}
    await valider(societe, id, await auteur(qui), typeof commentaire === 'string' ? commentaire.trim().slice(0, 2000) : '',
      Array.isArray(repris) ? repris.filter((x): x is string => typeof x === 'string') : [])
    res.json(await lire(societe, id))
  }))

  router.put('/:id/retour', route('feedback', async (req, res) => {
    const id = idDe(req.params.id)
    const c = typeof req.body?.commentaire === 'string' ? req.body.commentaire.trim().slice(0, 2000) : ''
    if (!c) throw new RefusFactureRecue(400, 'Écrivez ce que Tricobot doit retenir.')
    await commenter(societe, id, c)
    res.json(await lire(societe, id))
  }))

  router.post('/:id/documents', route('add document', async (req, res, qui) => {
    const id = idDe(req.params.id)
    const fichier = await recevoir(req, res)
    if (!fichier) throw new RefusFactureRecue(400, 'Aucun fichier reçu.')
    const iddocument = await ajouterDocument(societe, id, fichier, await auteur(qui))
    res.status(201).json({ iddocument, facture: await lire(societe, id) })
  }))

  router.get('/:id/documents/:doc', route('read document', async (req, res) => {
    const d = await lireDocument(societe, idDe(req.params.id), idDe(req.params.doc))
    res.setHeader('Content-Type', d.type)
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.nom)}`)
    res.setHeader('Cache-Control', 'private, no-cache')
    // Shown in the console's viewer, another origin in dev (mps_designer § 21).
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.end(d.fichier)
  }))

  router.delete('/:id/documents/:doc', route('remove document', async (req, res, qui) => {
    const id = idDe(req.params.id)
    await retirerDocument(societe, id, idDe(req.params.doc), await auteur(qui))
    res.json(await lire(societe, id))
  }))

  return router
}
