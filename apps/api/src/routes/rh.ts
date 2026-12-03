// RH menu (Console Administration): employees and their workload.
//
// Mounted behind the console membership (index.ts). Every route but /acces
// goes through requireRh() (lib/rh-acces.ts): 404 without the Écrans grant.
// The data lives in PostgreSQL `rh` (lib/rh-store.ts).
//
//   GET    /api/rh/acces                         — anyone: may I?
//   GET    /api/rh/employes
//   POST   /api/rh/employes        { prenom, nom, societe }
//   GET    /api/rh/employes/:id
//   PUT    /api/rh/employes/:id
//   DELETE /api/rh/employes/:id
//   PUT    /api/rh/employes/:id/depart   { dateDepart }    « Archiver » (a date) / « Désarchiver » (null)
//   GET|PUT|DELETE /api/rh/employes/:id/photo
//   GET    /api/rh/employes/:id/documents                 never the bytes
//   POST   /api/rh/employes/:id/documents    multipart    `fichier` + `libelle`
//   GET    /api/rh/employes/:id/documents/:did            the file
//   PUT    /api/rh/employes/:id/documents/:did  { libelle }
//   DELETE /api/rh/employes/:id/documents/:did
//   GET    /api/rh/employes/:id/charge[?version=]
//   POST   /api/rh/employes/:id/charge   { dateReleve, note, taches[] }
//   DELETE /api/rh/employes/:id/charge/:versionId
//   GET    /api/rh/employes/:id/charge/evolution[?mois=12]
//   GET    /api/rh/indicateurs
//   GET    /api/rh/employes/:id/evenements              — suivi, newest first
//   POST   /api/rh/employes/:id/evenements   multipart  — `donnees` (JSON) + `pieces` files; append-only
//   GET    /api/rh/employes/:id/evenements/:eid/pieces/:pid
//   GET    /api/rh/employes/:id/evenements/export.pdf
//   GET    /api/rh/evenements/verification              — the whole chain, re-hashed

import { Router, type Request, type Response, type NextFunction, type Router as RouterType } from 'express'
import multer from 'multer'
import sharp from 'sharp'
import { z } from 'zod'
import { requireRh, personneRhAutorisee } from '../lib/rh-acces.js'
import {
  RhIndisponible,
  rhConfigure,
  journaliser,
  listerEmployes,
  lireEmploye,
  creerEmploye,
  modifierEmploye,
  supprimerEmploye,
  ecrireDepart,
  lirePhoto,
  ecrirePhoto,
  listerDocuments,
  compterDocuments,
  ajouterDocument,
  lireDocument,
  renommerDocument,
  supprimerDocument,
  listerVersions,
  versionsCompletes,
  enregistrerVersion,
  supprimerVersion,
  listerEvenements,
  compterEvenements,
  ajouterEvenement,
  lirePiece,
  chaineComplete,
  RectificatifInvalide,
  SOCIETES_RH,
} from '../lib/rh-store.js'
import { TYPES_EVENEMENT, verifierChaine } from '../lib/rh-suivi.js'
import { MESSAGE_DEPART_AVANT_EMBAUCHE, aujourdhuiParis, refusDepart } from '../lib/rh-depart.js'
import {
  MAX_DOCUMENT_BYTES,
  MAX_LIBELLE,
  MESSAGES_REFUS_DOCUMENT,
  afficheEnLigne,
  libelleDocument,
  refusAjoutDocument,
} from '../lib/rh-documents.js'
import { renderToBuffer } from '@react-pdf/renderer'
import React from 'react'
import { SuiviRhPdf } from '../lib/pdf/SuiviRhPdf.js'
import { normaliserTache, estMesuree, heuresSemaine, totauxSimples, evolutionMensuelle, moisListe, volumeLisse, lundiDe } from '../lib/rh-charge.js'
import { INDICATEURS, volumesPour } from '../lib/rh-indicateurs.js'

export const rhRouter: RouterType = Router()

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } })

/** multer reads filenames as latin1; browsers send UTF-8. */
const nomFichier = (f: Express.Multer.File) => Buffer.from(f.originalname, 'latin1').toString('utf8')

/** Wrap a handler: RhIndisponible → 503, anything else → 500. */
function h(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, _next: NextFunction) => {
    fn(req, res).catch((err) => {
      if (err instanceof RhIndisponible) {
        res.status(503).json({ error: 'rh_indisponible', message: 'La base RH n’est pas configurée sur ce serveur.' })
        return
      }
      console.error(`rh ${req.method} ${req.path}:`, err)
      if (!res.headersSent) res.status(500).json({ error: 'Internal server error' })
    })
  }
}

const idParam = (req: Request) => {
  const id = Number(req.params.id)
  return Number.isInteger(id) && id > 0 ? id : null
}

// ── Access ───────────────────────────────────────────────

rhRouter.get('/acces', h(async (req, res) => {
  const personne = await personneRhAutorisee(req)
  if (!personne) {
    res.json({ autorise: false })
    return
  }
  res.json({ autorise: true, personne: personne.label, configure: rhConfigure() })
}))

// Everything below needs the RH grant.
rhRouter.use(requireRh())

// ── Employees ────────────────────────────────────────────

rhRouter.get('/employes', h(async (_req, res) => {
  res.json(await listerEmployes())
}))

rhRouter.get('/employes/:id', h(async (req, res) => {
  const id = idParam(req)
  const e = id ? await lireEmploye(id) : null
  if (!e) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  res.json(e)
}))

// `societe` is optional on both writes: a console bundle from before
// 2026-12-03 does not send it (a new fiche is then TRM's, the column's default;
// a saved one stays where it is).
const SOCIETE = z.enum(SOCIETES_RH)
const CreateSchema = z.object({
  prenom: z.string().trim().min(1).max(100),
  nom: z.string().trim().max(100).default(''),
  societe: SOCIETE.default('trm'),
})

rhRouter.post('/employes', h(async (req, res) => {
  const parsed = CreateSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues })
    return
  }
  const id = await creerEmploye(parsed.data.prenom, parsed.data.nom, parsed.data.societe, req.personneRh!.cle)
  await journaliser(req.personneRh!.cle, 'creation_employe', String(id))
  res.status(201).json({ id })
}))

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable()
const UpdateSchema = z.object({
  prenom: z.string().trim().min(1).max(100),
  nom: z.string().trim().max(100),
  poste: z.string().trim().max(200),
  email: z.union([z.literal(''), z.string().trim().email().max(200)]),
  dateEmbauche: DATE,
  dateNaissance: DATE,
  idutilisateur: z.number().int().positive().nullable(),
  heuresContrat: z.number().positive().max(60),
  societe: SOCIETE.optional(),
  // Optional like `societe`: a console bundle from before 2026-12-03 does not
  // send it, and the departure date then stays as it is.
  dateDepart: DATE.optional(),
})

/** 400 in the shape of a validation failure, so the fiche names the field. */
function refuserDepart(res: Response): void {
  res.status(400).json({
    error: 'depart_avant_embauche',
    message: MESSAGE_DEPART_AVANT_EMBAUCHE,
    issues: [{ path: ['dateDepart'], message: MESSAGE_DEPART_AVANT_EMBAUCHE }],
  })
}

rhRouter.put('/employes/:id', h(async (req, res) => {
  const id = idParam(req)
  const parsed = UpdateSchema.safeParse(req.body)
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
    return
  }
  const actuel = await lireEmploye(id)
  if (!actuel) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  const depart = parsed.data.dateDepart === undefined ? actuel.dateDepart : parsed.data.dateDepart
  if (refusDepart(parsed.data.dateEmbauche, depart)) {
    refuserDepart(res)
    return
  }
  if (!(await modifierEmploye(id, parsed.data, req.personneRh!.cle))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  await journaliser(req.personneRh!.cle, 'modification_employe', String(id))
  res.json(await lireEmploye(id))
}))

// The departure date alone: « Archiver » sends a date, « Désarchiver » null.
// Archived = that date is today or earlier (lib/rh-depart.ts); a date to come
// is accepted and keeps the fiche active until then.
const DepartSchema = z.object({ dateDepart: DATE })

rhRouter.put('/employes/:id/depart', h(async (req, res) => {
  const id = idParam(req)
  const parsed = DepartSchema.safeParse(req.body)
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
    return
  }
  const employe = await lireEmploye(id)
  if (!employe) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  if (refusDepart(employe.dateEmbauche, parsed.data.dateDepart)) {
    refuserDepart(res)
    return
  }
  await ecrireDepart(id, parsed.data.dateDepart, req.personneRh!.cle)
  await journaliser(req.personneRh!.cle, 'depart_employe', `${id}:${parsed.data.dateDepart ?? 'efface'}`)
  res.json(await lireEmploye(id))
}))

rhRouter.delete('/employes/:id', h(async (req, res) => {
  const id = idParam(req)
  // A suivi is evidence: the database refuses to lose it (FK RESTRICT), say why first.
  if (id && (await compterEvenements(id)) > 0) {
    res.status(409).json({
      error: 'suivi_existant',
      message: 'Cet employé a un suivi RH : sa fiche ne peut pas être supprimée.',
    })
    return
  }
  // The documents go with the fiche (CASCADE), like the photo and the relevés:
  // the journal keeps how many were lost.
  const documents = id ? await compterDocuments(id) : 0
  if (!id || !(await supprimerEmploye(id))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  await journaliser(req.personneRh!.cle, 'suppression_employe', documents > 0 ? `${id}:${documents} documents` : String(id))
  res.json({ ok: true })
}))

// ── Photo (stored resized in PostgreSQL, never on disk) ──

rhRouter.get('/employes/:id/photo', h(async (req, res) => {
  const id = idParam(req)
  const photo = id ? await lirePhoto(id) : null
  if (!photo) {
    res.status(404).json({ error: 'No photo' })
    return
  }
  res.setHeader('Content-Type', 'image/jpeg')
  // Private: personal data, never kept by a shared cache. The URL carries
  // ?v=<photoMaj>, so the browser may keep it for the session.
  res.setHeader('Cache-Control', 'private, max-age=3600')
  // The dev web app runs on another port: helmet's same-origin default would
  // block the <img>. Still gated by requireRh() above.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  res.end(photo)
}))

rhRouter.put('/employes/:id/photo', upload.single('photo'), h(async (req, res) => {
  const id = idParam(req)
  if (!id || !req.file || req.file.buffer.length === 0) {
    res.status(400).json({ error: 'missing photo file' })
    return
  }
  let jpeg: Buffer
  try {
    jpeg = await sharp(req.file.buffer)
      .rotate()
      .resize(512, 512, { fit: 'cover', position: 'attention' })
      .jpeg({ quality: 85 })
      .toBuffer()
  } catch {
    res.status(400).json({ error: 'photo_illisible', message: 'Ce fichier n’est pas une image lisible.' })
    return
  }
  const photoMaj = await ecrirePhoto(id, jpeg, req.personneRh!.cle)
  if (!photoMaj) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  res.json({ photoMaj })
}))

rhRouter.delete('/employes/:id/photo', h(async (req, res) => {
  const id = idParam(req)
  if (id) await ecrirePhoto(id, null, req.personneRh!.cle)
  res.json({ photoMaj: null })
}))

// ── Documents (ordinary files of a fiche, lib/rh-documents.ts) ──
// Unlike the Suivi they can be renamed and deleted. Bytes in PostgreSQL only.

const uploadDocument = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } })

const didParam = (req: Request) => {
  const did = Number(req.params.did)
  return Number.isInteger(did) && did > 0 ? did : null
}

rhRouter.get('/employes/:id/documents', h(async (req, res) => {
  const id = idParam(req)
  if (!id || !(await lireEmploye(id))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  res.json(await listerDocuments(id))
}))

rhRouter.post('/employes/:id/documents', (req, res, next) => {
  uploadDocument.single('fichier')(req, res, (err: unknown) => {
    if (err) {
      const trop = err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
      res.status(400).json({
        error: 'document_invalide',
        message: trop ? MESSAGES_REFUS_DOCUMENT.trop_lourd : 'Document refusé (un seul fichier à la fois).',
      })
      return
    }
    next()
  })
}, h(async (req, res) => {
  const id = idParam(req)
  if (!id || !(await lireEmploye(id))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  const refus = refusAjoutDocument(await compterDocuments(id), req.file?.buffer.length ?? 0)
  if (refus || !req.file) {
    const code = refus ?? 'fichier_manquant'
    res.status(code === 'trop_de_documents' ? 409 : 400).json({ error: code, message: MESSAGES_REFUS_DOCUMENT[code] })
    return
  }
  const nom = nomFichier(req.file).slice(0, 200)
  const doc = await ajouterDocument(id, {
    libelle: libelleDocument(typeof req.body?.libelle === 'string' ? req.body.libelle : '', nom),
    nomFichier: nom,
    typeMime: req.file.mimetype || 'application/octet-stream',
    contenu: req.file.buffer,
  }, req.personneRh!.label)
  await journaliser(req.personneRh!.cle, 'ajout_document', `${id}:${doc.id}:${doc.sha256}`)
  res.status(201).json(doc)
}))

rhRouter.get('/employes/:id/documents/:did', h(async (req, res) => {
  const id = idParam(req)
  const did = didParam(req)
  const doc = id && did ? await lireDocument(id, did) : null
  if (!doc) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  await journaliser(req.personneRh!.cle, 'consultation_document', `${id}:${did}`)
  const inline = afficheEnLigne(doc.typeMime)
  res.setHeader('Content-Type', inline ? doc.typeMime : 'application/octet-stream')
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(doc.nomFichier)}`,
  )
  // Personal data: never kept by a shared cache, nor by the browser.
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  // The fiche shows it in a viewer (an iframe from the web app's origin).
  res.removeHeader('X-Frame-Options')
  res.removeHeader('Content-Security-Policy')
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  res.end(doc.contenu)
}))

const LibelleSchema = z.object({ libelle: z.string().trim().min(1).max(MAX_LIBELLE) })

rhRouter.put('/employes/:id/documents/:did', h(async (req, res) => {
  const id = idParam(req)
  const did = didParam(req)
  const parsed = LibelleSchema.safeParse(req.body)
  if (!id || !did || !parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
    return
  }
  if (!(await renommerDocument(id, did, parsed.data.libelle))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  await journaliser(req.personneRh!.cle, 'renommage_document', `${id}:${did}`)
  res.json({ ok: true })
}))

rhRouter.delete('/employes/:id/documents/:did', h(async (req, res) => {
  const id = idParam(req)
  const did = didParam(req)
  if (!id || !did || !(await supprimerDocument(id, did))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  await journaliser(req.personneRh!.cle, 'suppression_document', `${id}:${did}`)
  res.json({ ok: true })
}))

// ── Workload ─────────────────────────────────────────────

/** Monday of the last complete week: the current one is still being counted. */
const derniereSemaineComplete = () => lundiDe(new Date(Date.now() - 7 * 86_400_000))

rhRouter.get('/employes/:id/charge', h(async (req, res) => {
  const id = idParam(req)
  const employe = id ? await lireEmploye(id) : null
  if (!employe) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  const versions = await versionsCompletes(employe.id)
  const derniere = versions[versions.length - 1] ?? null
  const wanted = Number(req.query.version)
  const v = (wanted && versions.find((x) => x.id === wanted)) || derniere
  if (!v) {
    res.json({ versions: await listerVersions(employe.id), version: null })
    return
  }
  // The latest relevé shows its CURRENT value: a measured task takes the
  // volume of the last 4 complete weeks. An older relevé shows what was typed.
  const actuelle = v.id === derniere?.id
  const volumes = actuelle ? await volumesPour(v.taches.filter(estMesuree).map((t) => t.indicateur!)) : new Map()
  const semaine = derniereSemaineComplete()
  const heures = actuelle ? heuresSemaine(v.taches, volumes, semaine, 4) : v.taches.map((t) => t.heures)
  res.json({
    versions: await listerVersions(employe.id),
    version: {
      id: v.id,
      dateReleve: v.dateReleve,
      actuelle,
      taches: v.taches.map((t, i) => {
        const vol = actuelle && estMesuree(t) ? volumes.get(t.indicateur!) : undefined
        return {
          ...t,
          heuresActuelles: heures[i],
          volumeHebdo: vol ? Math.round(volumeLisse(vol, semaine, 4) * 10) / 10 : null,
        }
      }),
      totaux: totauxSimples(v.taches, heures),
    },
  })
}))

const TacheSchema = z.object({
  nom: z.string().trim().min(1).max(200),
  description: z.string().max(4000).default(''),
  methode: z.string().max(4000).default(''),
  heures: z.number().min(0).max(60),
  automatisable: z.enum(['oui', 'partiel', 'non', 'inconnu']),
  automatise: z.boolean(),
  categorie: z.enum(['tache', 'improductivite_structurelle']),
  indicateur: z.string().nullable(),
  minutesParUnite: z.number().min(0).max(600).nullable(),
  volumeSaisi: z.number().min(0).max(10000).nullable().default(null),
  unite: z.string().max(40).default(''),
  /** % of the task that can be automated; null = not assessed. */
  partAutomatisable: z.number().int().min(0).max(100).nullable().default(null),
})
const VersionSchema = z.object({
  dateReleve: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().max(4000).default(''),
  taches: z.array(TacheSchema).max(100),
})

rhRouter.post('/employes/:id/charge', h(async (req, res) => {
  const id = idParam(req)
  const parsed = VersionSchema.safeParse(req.body)
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
    return
  }
  if (!(await lireEmploye(id))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  const inconnu = parsed.data.taches.find((t) => t.indicateur && !INDICATEURS.some((i) => i.cle === t.indicateur))
  if (inconnu) {
    res.status(400).json({ error: 'indicateur_inconnu', message: `Indicateur inconnu : ${inconnu.indicateur}` })
    return
  }
  const taches = parsed.data.taches.map(normaliserTache)
  const versionId = await enregistrerVersion(id, parsed.data.dateReleve, parsed.data.note.trim(), taches, req.personneRh!.cle)
  await journaliser(req.personneRh!.cle, 'releve_charge', `${id}:${parsed.data.dateReleve}`)
  res.status(201).json({ id: versionId })
}))

rhRouter.delete('/employes/:id/charge/:versionId', h(async (req, res) => {
  const id = idParam(req)
  const versionId = Number(req.params.versionId)
  if (!id || !Number.isInteger(versionId) || !(await supprimerVersion(id, versionId))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  await journaliser(req.personneRh!.cle, 'suppression_releve', `${id}:${versionId}`)
  res.json({ ok: true })
}))

rhRouter.get('/employes/:id/charge/evolution', h(async (req, res) => {
  const id = idParam(req)
  const employe = id ? await lireEmploye(id) : null
  if (!employe) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  const n = Math.min(36, Math.max(3, Number(req.query.mois) || 12))
  const versions = await versionsCompletes(employe.id)
  const volumes = await volumesPour(versions.flatMap((v) => v.taches.filter(estMesuree).map((t) => t.indicateur!)))
  res.json({
    points: evolutionMensuelle(versions, volumes, moisListe(new Date(), n), derniereSemaineComplete()),
    releves: versions.map((v) => ({ id: v.id, dateReleve: v.dateReleve })),
  })
}))

// ── Suivi (append-only evidence, lib/rh-suivi.ts) ────────
// No PUT, no DELETE — on purpose, and the database refuses them anyway.

const MAX_PIECE_BYTES = 15 * 1024 * 1024
const uploadPieces = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PIECE_BYTES, files: 10 } })

const EvenementSchema = z.object({
  dateEvenement: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  type: z.enum(TYPES_EVENEMENT.map((t) => t.cle) as [string, ...string[]]),
  titre: z.string().trim().min(1).max(200),
  presents: z.string().trim().max(500).default(''),
  contenu: z.string().trim().min(1).max(20000),
  rectifie: z.number().int().positive().nullable().default(null),
})

rhRouter.get('/employes/:id/evenements', h(async (req, res) => {
  const id = idParam(req)
  if (!id || !(await lireEmploye(id))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  res.json(await listerEvenements(id))
}))

rhRouter.post('/employes/:id/evenements', (req, res, next) => {
  uploadPieces.array('pieces', 10)(req, res, (err: unknown) => {
    if (err) {
      const trop = err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
      res.status(400).json({
        error: 'pieces_invalides',
        message: trop ? 'Une pièce jointe dépasse 15 Mo.' : 'Pièces jointes refusées (10 au maximum).',
      })
      return
    }
    next()
  })
}, h(async (req, res) => {
  const id = idParam(req)
  let brut: unknown
  try { brut = JSON.parse(String(req.body?.donnees ?? '')) } catch { brut = null }
  const parsed = EvenementSchema.safeParse(brut)
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
    return
  }
  if (parsed.data.type === 'rectificatif' && parsed.data.rectifie === null) {
    res.status(400).json({ error: 'rectifie_requis', message: 'Un rectificatif doit désigner l’événement qu’il corrige.' })
    return
  }
  // Today in France, not UTC — just after midnight the UTC date is still yesterday.
  const aujourdhui = aujourdhuiParis()
  if (parsed.data.dateEvenement > aujourdhui) {
    res.status(400).json({ error: 'date_future', message: 'La date de l’événement ne peut pas être dans le futur.' })
    return
  }
  if (!(await lireEmploye(id))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  const files = (req.files as Express.Multer.File[] | undefined) ?? []
  const pieces = files
    .filter((f) => f.buffer.length > 0)
    .map((f) => ({ nom: nomFichier(f).slice(0, 200), typeMime: f.mimetype || 'application/octet-stream', contenu: f.buffer }))
  try {
    const r = await ajouterEvenement(id, parsed.data, pieces, req.personneRh!.label)
    await journaliser(req.personneRh!.cle, 'ajout_evenement', `${id}:${r.id}:${r.hash}`)
    res.status(201).json(r)
  } catch (err) {
    if (err instanceof RectificatifInvalide) {
      res.status(400).json({ error: 'rectifie_invalide', message: 'L’événement à rectifier n’appartient pas à ce dossier.' })
      return
    }
    throw err
  }
}))

rhRouter.get('/employes/:id/evenements/export.pdf', h(async (req, res) => {
  const id = idParam(req)
  const employe = id ? await lireEmploye(id) : null
  if (!employe) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  const [evenements, chaine] = await Promise.all([listerEvenements(employe.id), chaineComplete()])
  const v = verifierChaine(chaine.maillons)
  const ok = v.ok && chaine.piecesAlterees.length === 0
  const detail = !v.ok
    ? `Rupture à l’événement N° ${v.idCasse} (${v.raison === 'contenu' ? 'contenu modifié' : 'événement manquant avant lui'}).`
    : chaine.piecesAlterees.length > 0
      ? `Pièce jointe modifiée sur l’événement N° ${chaine.piecesAlterees.join(', ')}.`
      : `${v.nombre} événement${v.nombre > 1 ? 's' : ''} du registre recalculé${v.nombre > 1 ? 's' : ''} à l’export, chaîne intacte.`
  const nom = [employe.prenom, employe.nom].filter(Boolean).join(' ')
  const buf = await renderToBuffer(
    React.createElement(SuiviRhPdf, {
      data: {
        employe: { nom, poste: employe.poste, dateEmbauche: employe.dateEmbauche },
        evenements,
        exportePar: req.personneRh!.label,
        exporteLe: new Date().toISOString(),
        verification: { ok, nombre: v.nombre, detail },
      },
    }) as unknown as React.ReactElement<import('@react-pdf/renderer').DocumentProps>,
  )
  await journaliser(req.personneRh!.cle, 'export_suivi', String(employe.id))
  const slug = nom.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', `inline; filename="suivi-${slug || employe.id}.pdf"`)
  res.setHeader('Cache-Control', 'private, no-store')
  res.removeHeader('X-Frame-Options')
  res.removeHeader('Content-Security-Policy')
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  res.end(buf)
}))

rhRouter.get('/employes/:id/evenements/:eid/pieces/:pid', h(async (req, res) => {
  const id = idParam(req)
  const eid = Number(req.params.eid)
  const pid = Number(req.params.pid)
  const piece = id && Number.isInteger(eid) && Number.isInteger(pid) ? await lirePiece(id, eid, pid) : null
  if (!piece) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  await journaliser(req.personneRh!.cle, 'consultation_piece', `${id}:${eid}:${pid}`)
  // Only types a browser renders safely are shown inline; everything else downloads.
  const inline = afficheEnLigne(piece.typeMime)
  res.setHeader('Content-Type', inline ? piece.typeMime : 'application/octet-stream')
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(piece.nom)}`,
  )
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.removeHeader('X-Frame-Options')
  res.removeHeader('Content-Security-Policy')
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  res.end(piece.contenu)
}))

rhRouter.get('/evenements/verification', h(async (_req, res) => {
  const chaine = await chaineComplete()
  res.json({ ...verifierChaine(chaine.maillons), piecesAlterees: chaine.piecesAlterees })
}))

rhRouter.get('/indicateurs', (_req, res) => {
  res.json(INDICATEURS.map((i) => ({ cle: i.cle, label: i.label, unite: i.unite })))
})
