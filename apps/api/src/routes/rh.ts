// RH menu (Console Administration): employees and their workload.
//
// Mounted behind the console membership (index.ts). Every route but /acces
// goes through requireRh() (lib/rh-acces.ts): 404 without a RH screen of the
// console's rights. Then each route its company's (Vincent 2026-12-09): a
// fiche and everything under it needs RH › Employés of the fiche's company
// (its Entretiens tab, RH › Entretiens too), a campaign RH › Entretiens of its
// company (rh-entretiens.ts); the list holds the companies opened. Inside a
// fiche each tab can be hidden (2026-12-10, lib/console-droits.ts): Suivi
// (/evenements*), Arrêts (/arrets*), Entretiens (/entretiens*) answer 404 when
// theirs is, and the documents are filtered and refused by their own tab
// (a contract by Contrat, anything else by Documents, an avis by its arrêt too).
// A signed interview is an event of the Suivi: without the Entretiens tab the
// Suivi gives its card (title, date), never its text nor its scan (2026-12-14).
// The data lives in PostgreSQL `rh` (lib/rh-store.ts).
//
//   GET    /api/rh/acces                         — anyone: may I?
//   GET    /api/rh/employes
//   POST   /api/rh/employes        { prenom, nom, societe }
//   GET    /api/rh/employes/:id
//   PUT    /api/rh/employes/:id
//   DELETE /api/rh/employes/:id
//   PUT    /api/rh/employes/:id/depart   { dateDepart }    « Archiver » (a date) / « Désarchiver » (null)
//   GET|PUT|DELETE /api/rh/employes/:id/photo    linked to a bonnetier or an account, it is their photo too
//   GET    /api/rh/bonnetiers                              the bonnetiers a fiche can be linked to, with who holds each
//   GET    /api/rh/comptes                                 the ERP person accounts a fiche can be linked to, idem
//   GET    /api/rh/employes/:id/documents                 never the bytes
//   POST   /api/rh/employes/:id/documents    multipart    `fichier` + `libelle` (+ `categorie` = contrat, else an ordinary document)
//   GET    /api/rh/employes/:id/documents/:did            the file
//   PUT    /api/rh/employes/:id/documents/:did  { libelle }
//   DELETE /api/rh/employes/:id/documents/:did
//   GET    /api/rh/employes/:id/arrets                    { arrets (with their avis), joursDouzeMois }
//   POST   /api/rh/employes/:id/arrets       multipart    `donnees` (JSON) + optional `fichier` (the avis)
//   PUT    /api/rh/employes/:id/arrets/:aid  { nature, dateDebut, dateFin, note }   a correction
//   POST   /api/rh/employes/:id/arrets/:aid/prolongation  multipart  `donnees` { dateFin } + optional `fichier`
//   POST   /api/rh/employes/:id/arrets/:aid/documents     multipart  `fichier` + `libelle`: one more avis
//   DELETE /api/rh/employes/:id/arrets/:aid               its avis stay on the fiche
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
import { z } from 'zod'
import {
  requireRh,
  personneRhAutorisee,
  rhDroits,
  ecransRh,
  refuseRh,
  refuseOnglet,
  ongletDuChemin,
  documentVisible,
  ongletDepot,
} from '../lib/rh-acces.js'
import { isEffectiveAdmin } from '../lib/auth.js'
import {
  RhIndisponible,
  rhConfigure,
  journaliser,
  listerEmployes,
  lireEmploye,
  societeEmploye,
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
  rangementDocument,
  renommerDocument,
  supprimerDocument,
  listerArrets,
  compterArrets,
  creerArret,
  modifierArret,
  prolongerArret,
  joindreAvis,
  supprimerArret,
  ArretRefuse,
  type AvisArret,
  type ChampsArret,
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
  estCompteDejaPris,
  type SocieteRh,
  estLienDejaPris,
  ecrireLienBonnetier,
  type Employe,
} from '../lib/rh-store.js'
import { oublierLiensPhoto, photoDeFiche } from '../lib/bonnetier-photo.js'
import { apresLien, listerBonnetiersRh, refusApresConflit, refusLien } from '../lib/rh-bonnetier-lien.js'
import { messageRefusLien, type RefusLien } from '../lib/rh-bonnetier.js'
import { listerComptesRh, refusCompte, refusCompteApresConflit } from '../lib/rh-compte-lien.js'
import { messageRefusCompte, type RefusCompte } from '../lib/rh-compte.js'
import { TYPES_EVENEMENT, verifierChaine } from '../lib/rh-suivi.js'
import { MESSAGE_DEPART_AVANT_EMBAUCHE, aujourdhuiParis, estArchive, refusDepart } from '../lib/rh-depart.js'
import { saveTouchesAtelier } from '../lib/rh-atelier.js'
import { NomRequisAtelier, appliquerAtelier, bonnetiersTenus, type FicheAAppliquer, type ResultatAtelier } from '../lib/rh-atelier-ecritures.js'
import {
  MAX_DOCUMENT_BYTES,
  MAX_LIBELLE,
  MESSAGES_REFUS_DOCUMENT,
  afficheEnLigne,
  categorieDocument,
  libelleDocument,
  refusAjoutDocument,
} from '../lib/rh-documents.js'
import {
  MAX_NOTE_ARRET,
  MESSAGES_REFUS_ARRET,
  NATURES_ARRET,
  etatArret,
  joursArret,
  joursDouzeMois,
  libelleAvis,
  trierArrets,
  type NatureArret,
} from '../lib/rh-arrets.js'
import { renderToBuffer } from '@react-pdf/renderer'
import React from 'react'
import { SuiviRhPdf } from '../lib/pdf/SuiviRhPdf.js'
import { monterEntretiens } from './rh-entretiens.js'
import { idsEvenementsEntretien } from '../lib/rh-entretiens-store.js'
import { CONTENU_RESERVE, reserverEvenement } from '../lib/rh-entretiens.js'
import type { OngletEmploye } from '../lib/console-droits.js'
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
  const { ouvre, onglet } = await rhDroits(req.userId, isEffectiveAdmin(req))
  res.json({ autorise: true, personne: personne.label, configure: rhConfigure(), ecrans: ecransRh(ouvre, onglet) })
}))

// Everything below needs a RH screen.
rhRouter.use(requireRh())

// A fiche and everything under it: RH › Employés of its company, and for its
// Entretiens tab RH › Entretiens too; a tab's routes, that tab open (the
// documents' check is theirs, below). An unknown fiche answers 404 as before.
// The company is kept for the routes below (`res.locals.societeRh`).
rhRouter.use('/employes/:id', (req: Request, res: Response, next: NextFunction) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) { next(); return }
  societeEmploye(id).then((societe) => {
    if (!societe) { next(); return }
    if (refuseRh(req, res, societe, 'employes')) return
    if (/^\/entretiens(\/|$)/.test(req.path) && refuseRh(req, res, societe, 'entretiens')) return
    const onglet = ongletDuChemin(req.path)
    if (onglet && refuseOnglet(req, res, societe, onglet)) return
    res.locals.societeRh = societe
    next()
  }).catch(next)
})

// ── Employees ────────────────────────────────────────────

// The companies opened only: Employés, or Entretiens (its participants are
// picked in this list).
rhRouter.get('/employes', h(async (req, res) => {
  const ouvre = req.rhOuvre!
  res.json((await listerEmployes()).filter((e) => ouvre(e.societe, 'employes') || ouvre(e.societe, 'entretiens')))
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
  if (refuseRh(req, res, parsed.data.societe, 'employes')) return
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
  // The ERP account this fiche is (2026-12-10, lib/rh-compte.ts): back on the
  // fiche as « Compte », its photo is the account's. Optional: omitted = the
  // link is left as it is (a console bundle from before), null = unlinked.
  idutilisateur: z.number().int().positive().nullable().optional(),
  // The bonnetier this fiche is (2026-12-05, lib/rh-bonnetier.ts). Optional:
  // omitted = the link is left as it is (a console bundle from before, an ETS
  // Malterre fiche), null = unlinked. Linked, the fiche's photo is the one of
  // the atelier, the pointeuse and the TRS.
  idbonnetier: z.number().int().positive().nullable().optional(),
  // Optional since 2026-12-04: the fiche no longer shows nor sends the contract
  // hours nor the company (Vincent: « Supprimer ces champs »). Both columns
  // stay; a console bundle from before still sends them and they are written.
  heuresContrat: z.number().positive().max(60).optional(),
  societe: SOCIETE.optional(),
  // Optional like `societe`: a console bundle from before 2026-12-03 does not
  // send it, and the departure date then stays as it is.
  dateDepart: DATE.optional(),
  // Contact details (2026-12-04), optional for the same reason: omitted = left
  // as it is, '' = cleared. Light checks only: an e-mail looks like one, a
  // phone is free text (spaces, dots, +33), no format on the address. Their
  // values never go to `rh.journal`: the journal line stays the fiche's id.
  emailPerso: z.union([z.literal(''), z.string().trim().email().max(200)]).optional(),
  telephone: z.string().trim().max(30).optional(),
  adresse: z.string().trim().max(200).optional(),
  codePostal: z.string().trim().max(10).optional(),
  ville: z.string().trim().max(100).optional(),
  urgenceNom: z.string().trim().max(100).optional(),
  urgenceTelephone: z.string().trim().max(30).optional(),
})

/** 400 in the shape of a validation failure, so the fiche names the field. */
function refuserDepart(res: Response): void {
  res.status(400).json({
    error: 'depart_avant_embauche',
    message: MESSAGE_DEPART_AVANT_EMBAUCHE,
    issues: [{ path: ['dateDepart'], message: MESSAGE_DEPART_AVANT_EMBAUCHE }],
  })
}

/** What decides a fiche's workshop, with the departure date it would have. */
function ficheAtelier(e: Employe, dateDepart: string | null): FicheAAppliquer {
  return {
    societe: e.societe,
    poste: e.poste,
    archive: estArchive(dateDepart, aujourdhuiParis()),
    idbonnetier: e.idbonnetier,
    prenom: e.prenom,
    nom: e.nom,
    dateEmbauche: e.dateEmbauche,
    dateDepart,
  }
}

/** 409 when another fiche holds the account, 400 when it does not exist. */
function refuserCompte(res: Response, refus: RefusCompte): void {
  res.status(refus.code === 'compte_deja_lie' ? 409 : 400).json({ error: refus.code, message: messageRefusCompte(refus) })
}

/** 409 when another fiche holds the bonnetier, 400 when it does not exist. */
function refuserLien(res: Response, refus: RefusLien): void {
  res.status(refus.code === 'bonnetier_deja_lie' ? 409 : 400).json({ error: refus.code, message: messageRefusLien(refus) })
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
  // Moved to the other company: it must be open too.
  if (parsed.data.societe && refuseRh(req, res, parsed.data.societe, 'employes')) return
  const depart = parsed.data.dateDepart === undefined ? actuel.dateDepart : parsed.data.dateDepart
  if (refusDepart(parsed.data.dateEmbauche, depart)) {
    refuserDepart(res)
    return
  }
  // The link to a bonnetier, when this save moves it: checked before anything
  // is written, so a refusal leaves the whole fiche as it was.
  const lien = parsed.data.idbonnetier
  const lienChange = lien !== undefined && lien !== actuel.idbonnetier
  if (lienChange && lien !== null) {
    const refus = await refusLien(id, lien)
    if (refus) {
      refuserLien(res, refus)
      return
    }
  }
  // The workshop (lib/rh-atelier.ts): a Tricotage Malterre fiche whose poste
  // or departure moves makes its bonnetier and its salarié of the pointeuse
  // follow, BEFORE the fiche is written: a refusal (no surname to make a
  // bonnetier of) leaves everything as it was, and the bonnetier made or
  // taken over is the link the fiche saves below.
  const avant = ficheAtelier(actuel, actuel.dateDepart)
  const apres: FicheAAppliquer = {
    ...ficheAtelier(actuel, depart),
    prenom: parsed.data.prenom,
    nom: parsed.data.nom,
    poste: parsed.data.poste,
    societe: parsed.data.societe ?? actuel.societe,
    dateEmbauche: parsed.data.dateEmbauche,
    idbonnetier: lien !== undefined ? lien : actuel.idbonnetier,
  }
  let atelier: ResultatAtelier | null = null
  if (saveTouchesAtelier(avant, apres)) {
    try {
      atelier = await appliquerAtelier(apres, await bonnetiersTenus(id))
    } catch (err) {
      if (err instanceof NomRequisAtelier) {
        res.status(400).json({ error: 'nom_requis_atelier', message: err.message, issues: [{ path: ['nom'], message: err.message }] })
        return
      }
      throw err
    }
  }
  const lienFinal = atelier && atelier.idbonnetier !== apres.idbonnetier ? atelier.idbonnetier : lien
  // The same for the ERP account.
  const compte = parsed.data.idutilisateur
  const compteChange = compte !== undefined && compte !== actuel.idutilisateur
  if (compteChange && compte !== null) {
    const refus = await refusCompte(id, compte)
    if (refus) {
      refuserCompte(res, refus)
      return
    }
  }
  try {
    if (!(await modifierEmploye(id, { ...parsed.data, idbonnetier: lienFinal }, req.personneRh!.cle))) {
      res.status(404).json({ error: 'Not found' })
      return
    }
  } catch (err) {
    // Two saves at once took the same bonnetier or account: the unique index kept one.
    if (lienFinal && lienFinal !== actuel.idbonnetier && estLienDejaPris(err)) {
      refuserLien(res, await refusApresConflit(id, lienFinal))
      return
    }
    if (compteChange && compte !== null && estCompteDejaPris(err)) {
      refuserCompte(res, await refusCompteApresConflit(id, compte))
      return
    }
    throw err
  }
  await journaliser(req.personneRh!.cle, 'modification_employe', String(id))
  if (atelier && atelier.changements.length > 0) {
    await journaliser(req.personneRh!.cle, 'atelier', `${id}:${atelier.changements.join(',')}`)
  }
  if (compteChange) {
    // The header and Utilisateurs now show this fiche's photo (or the stored one).
    oublierLiensPhoto()
    await journaliser(req.personneRh!.cle, 'lien_compte', `${id}:${compte ?? 'efface'}`)
  }
  if (lienFinal !== undefined && lienFinal !== actuel.idbonnetier) {
    // A fiche without a photo adopts its bonnetier's: the answer below carries it.
    const adoptee = await apresLien(id, lienFinal, req.personneRh!.cle)
    await journaliser(req.personneRh!.cle, 'lien_bonnetier', `${id}:${lienFinal ?? 'efface'}${adoptee ? ':photo_adoptee' : ''}`)
  }
  res.json(await lireEmploye(id))
}))

// The bonnetiers of the workshop, for the fiche's « Bonnetier » field: each
// with the fiche that already holds it (one fiche per bonnetier).
rhRouter.get('/bonnetiers', h(async (_req, res) => {
  res.json(await listerBonnetiersRh())
}))

// The ERP person accounts, for the fiche's « Compte » field: each with the
// fiche that already holds it (one fiche per account).
rhRouter.get('/comptes', h(async (_req, res) => {
  res.json(await listerComptesRh())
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
  // The workshop follows a departure reached or undone (lib/rh-atelier.ts);
  // a date to come is applied by the tâche « Départs de l'atelier » that day.
  const avantDepart = ficheAtelier(employe, employe.dateDepart)
  const apresDepart = ficheAtelier(employe, parsed.data.dateDepart)
  const atelier = saveTouchesAtelier(avantDepart, apresDepart)
    ? await appliquerAtelier(apresDepart, await bonnetiersTenus(id))
    : null
  await ecrireDepart(id, parsed.data.dateDepart, req.personneRh!.cle)
  if (atelier && atelier.idbonnetier !== employe.idbonnetier) {
    // Back in the workshop under a bonnetier of his name: the fiche takes it.
    await ecrireLienBonnetier(id, atelier.idbonnetier, req.personneRh!.cle)
    await apresLien(id, atelier.idbonnetier, req.personneRh!.cle)
  }
  await journaliser(req.personneRh!.cle, 'depart_employe', `${id}:${parsed.data.dateDepart ?? 'efface'}`)
  if (atelier && atelier.changements.length > 0) {
    await journaliser(req.personneRh!.cle, 'atelier', `${id}:${atelier.changements.join(',')}`)
  }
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
  // The documents and the arrêts de travail go with the fiche (CASCADE), like
  // the photo and the relevés: the journal keeps how many were lost.
  const documents = id ? await compterDocuments(id) : 0
  const arrets = id ? await compterArrets(id) : 0
  if (!id || !(await supprimerEmploye(id))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  // Its bonnetier, if it had one, is back on `bonnetier.photo`.
  oublierLiensPhoto()
  const perdus = [documents > 0 ? `${documents} documents` : '', arrets > 0 ? `${arrets} arrets` : ''].filter(Boolean)
  await journaliser(req.personneRh!.cle, 'suppression_employe', perdus.length > 0 ? `${id}:${perdus.join(', ')}` : String(id))
  res.json({ ok: true })
}))

// ── Photo (stored resized in PostgreSQL, never on disk) ──
// RH is where a photo is loaded or changed. On a fiche linked to a bonnetier
// it is also the photo of the atelier, the pointeuse and the TRS, served
// there by lib/bonnetier-photo.ts: each write below makes those readers look
// again (`oublierLiensPhoto`), and a photo removed here is gone everywhere.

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
    jpeg = await photoDeFiche(req.file.buffer)
  } catch {
    res.status(400).json({ error: 'photo_illisible', message: 'Ce fichier n’est pas une image lisible.' })
    return
  }
  const photoMaj = await ecrirePhoto(id, jpeg, req.personneRh!.cle)
  if (!photoMaj) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  oublierLiensPhoto()
  res.json({ photoMaj })
}))

rhRouter.delete('/employes/:id/photo', h(async (req, res) => {
  const id = idParam(req)
  if (id) await ecrirePhoto(id, null, req.personneRh!.cle)
  oublierLiensPhoto()
  res.json({ photoMaj: null })
}))

// ── Documents (ordinary files of a fiche, lib/rh-documents.ts) ──
// Unlike the Suivi they can be renamed and deleted. Bytes in PostgreSQL only.

const uploadDocument = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } })

const didParam = (req: Request) => {
  const did = Number(req.params.did)
  return Number.isInteger(did) && did > 0 ? did : null
}

/** The tabs open on this fiche (its company's, kept by the /employes/:id guard). */
function ongletsDeLaFiche(req: Request, res: Response): (o: OngletEmploye) => boolean {
  const societe = res.locals.societeRh as SocieteRh | undefined
  return (o) => !!societe && !!req.rhOnglet?.(societe, o)
}

/** 404 (sent here) for a document of another fiche, or one whose tab is hidden. */
async function refuseDocument(req: Request, res: Response, id: number | null, did: number | null): Promise<boolean> {
  const rangement = id && did ? await rangementDocument(id, did) : null
  if (rangement && documentVisible(rangement, ongletsDeLaFiche(req, res))) return false
  res.status(404).json({ error: 'Not found' })
  return true
}

// Those of the tabs open only: the list feeds Contrat and Documents (an
// arrêt's avis come with its arrêt, GET …/arrets).
rhRouter.get('/employes/:id/documents', h(async (req, res) => {
  const id = idParam(req)
  const voit = ongletsDeLaFiche(req, res)
  if (!id || !(voit('contrat') || voit('documents')) || !(await lireEmploye(id))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  res.json((await listerDocuments(id)).filter((d) => documentVisible(d, voit)))
}))

/** One file in the field `fichier`, with the document limits. Shared by the
 *  documents of a fiche and the avis of an arrêt, which are documents too. */
function recevoirFichier(req: Request, res: Response, next: NextFunction): void {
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
}

rhRouter.post('/employes/:id/documents', recevoirFichier, h(async (req, res) => {
  const id = idParam(req)
  // Loaded from its tab: a contract from Contrat, anything else from Documents.
  const ouvert = ongletsDeLaFiche(req, res)(ongletDepot(categorieDocument(req.body?.categorie)))
  if (!id || !ouvert || !(await lireEmploye(id))) {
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
    // « Contrat » tab = a contract; anything else, or nothing, an ordinary document.
    categorie: categorieDocument(req.body?.categorie),
  }, req.personneRh!.label)
  await journaliser(req.personneRh!.cle, 'ajout_document', `${id}:${doc.id}:${doc.sha256}${doc.categorie === 'contrat' ? ':contrat' : ''}`)
  res.status(201).json(doc)
}))

rhRouter.get('/employes/:id/documents/:did', h(async (req, res) => {
  const id = idParam(req)
  const did = didParam(req)
  if (await refuseDocument(req, res, id, did)) return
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
  if (await refuseDocument(req, res, id, did)) return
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
  if (await refuseDocument(req, res, id, did)) return
  if (!id || !did || !(await supprimerDocument(id, did))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  await journaliser(req.personneRh!.cle, 'suppression_document', `${id}:${did}`)
  res.json({ ok: true })
}))

// ── Arrêts de travail (lib/rh-arrets.ts) ─────────────────
// An object of its own on the fiche: dates and a nature, NEVER a medical
// reason. Its avis are documents of the fiche (above), attached to it. Every
// write is scoped to the fiche and journaled; « en arrêt » is computed here.

const aidParam = (req: Request) => {
  const aid = Number(req.params.aid)
  return Number.isInteger(aid) && aid > 0 ? aid : null
}

const JOUR = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const NATURES = NATURES_ARRET.map((n) => n.cle) as [NatureArret, ...NatureArret[]]
const ArretSchema = z.object({
  nature: z.enum(NATURES),
  dateDebut: JOUR,
  dateFin: JOUR,
  note: z.string().trim().max(MAX_NOTE_ARRET).default(''),
})
const ProlongationSchema = z.object({ dateFin: JOUR })

/** The JSON part of a multipart body (`donnees`), or null. */
function donnees(req: Request): unknown {
  try { return JSON.parse(String(req.body?.donnees ?? '')) } catch { return null }
}

/** The file of the request as an avis, or null when none was sent. */
function avisRecu(req: Request, libelleParDefaut: string): AvisArret | null {
  if (!req.file || req.file.buffer.length === 0) return null
  const saisi = typeof req.body?.libelle === 'string' ? req.body.libelle.trim() : ''
  return {
    libelle: (saisi || libelleParDefaut).slice(0, MAX_LIBELLE),
    nomFichier: nomFichier(req.file).slice(0, 200),
    typeMime: req.file.mimetype || 'application/octet-stream',
    contenu: req.file.buffer,
  }
}

/** Answer a refused write on an arrêt; anything else goes on to h(). */
function repondreRefusArret(res: Response, err: unknown): void {
  if (!(err instanceof ArretRefuse)) throw err
  if (err.code === 'introuvable') {
    res.status(404).json({ error: 'Not found' })
    return
  }
  if (err.code === 'fichier_manquant' || err.code === 'trop_de_documents') {
    res.status(err.code === 'trop_de_documents' ? 409 : 400).json({ error: err.code, message: MESSAGES_REFUS_DOCUMENT[err.code] })
    return
  }
  res.status(err.code === 'chevauchement' ? 409 : 400).json({ error: err.code, message: MESSAGES_REFUS_ARRET[err.code] })
}

/** The arrêts of a fiche as the card shows them: ordered, each with its state
 *  and its days, plus the total over the last twelve months. */
async function arretsDeLaFiche(idemploye: number) {
  const aujourdhui = aujourdhuiParis()
  const arrets = await listerArrets(idemploye)
  return {
    arrets: trierArrets(arrets, aujourdhui).map((a) => ({ ...a, etat: etatArret(a, aujourdhui), jours: joursArret(a) })),
    joursDouzeMois: joursDouzeMois(arrets, aujourdhui),
  }
}

rhRouter.get('/employes/:id/arrets', h(async (req, res) => {
  const id = idParam(req)
  if (!id || !(await lireEmploye(id))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  res.json(await arretsDeLaFiche(id))
}))

rhRouter.post('/employes/:id/arrets', recevoirFichier, h(async (req, res) => {
  const id = idParam(req)
  const parsed = ArretSchema.safeParse(donnees(req))
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
    return
  }
  const c: ChampsArret = parsed.data
  try {
    const aid = await creerArret(id, c, avisRecu(req, libelleAvis('initial', c)), req.personneRh!.label)
    await journaliser(req.personneRh!.cle, 'creation_arret', `${id}:${aid}:${c.nature} ${c.dateDebut} -> ${c.dateFin}`)
    res.status(201).json({ id: aid })
  } catch (err) {
    repondreRefusArret(res, err)
  }
}))

rhRouter.put('/employes/:id/arrets/:aid', h(async (req, res) => {
  const id = idParam(req)
  const aid = aidParam(req)
  const parsed = ArretSchema.safeParse(req.body)
  if (!id || !aid || !parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
    return
  }
  const c: ChampsArret = parsed.data
  try {
    const avant = await modifierArret(id, aid, c, req.personneRh!.label)
    await journaliser(
      req.personneRh!.cle,
      'modification_arret',
      `${id}:${aid}:${avant.nature} ${avant.dateDebut} -> ${avant.dateFin} => ${c.nature} ${c.dateDebut} -> ${c.dateFin}`,
    )
    res.json({ ok: true })
  } catch (err) {
    repondreRefusArret(res, err)
  }
}))

// A prolongation pushes the end of the SAME arrêt and attaches the new avis:
// never a second row. The journal keeps the end it had.
rhRouter.post('/employes/:id/arrets/:aid/prolongation', recevoirFichier, h(async (req, res) => {
  const id = idParam(req)
  const aid = aidParam(req)
  const parsed = ProlongationSchema.safeParse(donnees(req))
  if (!id || !aid || !parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
    return
  }
  const { dateFin } = parsed.data
  try {
    const avis = avisRecu(req, libelleAvis('prolongation', { dateDebut: dateFin, dateFin }))
    const { ancienneFin } = await prolongerArret(id, aid, dateFin, avis, req.personneRh!.label)
    await journaliser(req.personneRh!.cle, 'prolongation_arret', `${id}:${aid}:fin ${ancienneFin} => ${dateFin}`)
    res.json({ ok: true })
  } catch (err) {
    repondreRefusArret(res, err)
  }
}))

rhRouter.post('/employes/:id/arrets/:aid/documents', recevoirFichier, h(async (req, res) => {
  const id = idParam(req)
  const aid = aidParam(req)
  // The label falls back on the file name, as for any document of the fiche.
  const avis = req.file ? avisRecu(req, libelleDocument('', nomFichier(req.file))) : null
  if (!id || !aid || !avis) {
    res.status(400).json({ error: 'fichier_manquant', message: MESSAGES_REFUS_DOCUMENT.fichier_manquant })
    return
  }
  try {
    const doc = await joindreAvis(id, aid, avis, req.personneRh!.label)
    await journaliser(req.personneRh!.cle, 'ajout_avis_arret', `${id}:${aid}:${doc.id}:${doc.sha256}`)
    res.status(201).json({ id: doc.id })
  } catch (err) {
    repondreRefusArret(res, err)
  }
}))

rhRouter.delete('/employes/:id/arrets/:aid', h(async (req, res) => {
  const id = idParam(req)
  const aid = aidParam(req)
  const supprime = id && aid ? await supprimerArret(id, aid) : null
  if (!supprime) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  await journaliser(
    req.personneRh!.cle,
    'suppression_arret',
    `${id}:${aid}:${supprime.dateDebut} -> ${supprime.dateFin}${supprime.documents > 0 ? `, ${supprime.documents} documents gardes` : ''}`,
  )
  res.json({ ok: true })
}))

// ── Entretiens (individual interview campaigns, routes/rh-entretiens.ts) ──
// On this router, so behind requireRh() like everything above.
monterEntretiens(rhRouter, { h, recevoirFichier, nomFichier })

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

/** The interviews' events of a fiche this reader may not open: all of them
 *  without the fiche's Entretiens tab (the screen and the tab, as its own
 *  routes ask), none with it. */
async function evenementsReserves(req: Request, res: Response, idemploye: number): Promise<Set<number>> {
  const societe = res.locals.societeRh as SocieteRh | undefined
  const ouvert = !!societe && !!req.rhOuvre?.(societe, 'entretiens') && !!req.rhOnglet?.(societe, 'entretiens')
  return ouvert ? new Set() : idsEvenementsEntretien(idemploye)
}

rhRouter.get('/employes/:id/evenements', h(async (req, res) => {
  const id = idParam(req)
  if (!id || !(await lireEmploye(id))) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  const [evenements, reserves] = await Promise.all([listerEvenements(id), evenementsReserves(req, res, id)])
  res.json(evenements.map((e) => (reserves.has(e.id) ? reserverEvenement(e) : { ...e, reserve: false })))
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
  // An interview's event one may not read is not rectified either: the same
  // answer as an event of another fiche.
  if (parsed.data.rectifie !== null && (await evenementsReserves(req, res, id)).has(parsed.data.rectifie)) {
    res.status(400).json({ error: 'rectifie_invalide', message: 'L’événement à rectifier n’appartient pas à ce dossier.' })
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
  const [tous, chaine, reserves] = await Promise.all([
    listerEvenements(employe.id),
    chaineComplete(),
    evenementsReserves(req, res, employe.id),
  ])
  // The chain is checked whole; an interview's text is printed to its readers only.
  const evenements = tous.map((e) => (reserves.has(e.id) ? { ...reserverEvenement(e), contenu: CONTENU_RESERVE } : e))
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
  const lisible = id && Number.isInteger(eid) && Number.isInteger(pid) && !(await evenementsReserves(req, res, id)).has(eid)
  const piece = lisible ? await lirePiece(id, eid, pid) : null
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
