// Expe: « À faire partir » and the transports made of it (lib/expe-transport.ts),
// mounted in routes/expe.ts behind exigerExpe(). Decided with Vincent
// 2026-11-30.
//
// Nothing here creates or changes an avis or a bon, and no stock moves: the
// documents are made in ETM. What is written is the transport (which
// documents, how many racks, the carrier on the documents, the dates) and its
// dated facts. Every write and every mail needs the key `edit_transports` of
// Expe's own store.
//
//   GET    /a-faire-partir                     the documents no transport carries
//   GET    /envois?jours=30                the transports
//   POST   /envois                         make a transport of the documents named
//   PUT    /envois/:id                     racks, carrier, tracking number, dates,
//                                          weighed load (each change journaled)
//   DELETE /envois/:id                     undo it (no pickup asked yet)
//   POST   /envois/:id/faits               declare « parti » or « livré » on a day
//   DELETE /envois/:id/faits/:idfait       cancel one of those, declared by mistake
//   PUT    /envois/:id/statut              the status chosen by hand (the pill
//                                          « Changer »): dates the fact that
//                                          proves it, cancels the facts beyond
//   GET    /envois/:id/fichiers, POST (multipart `fichier`), GET|DELETE /fichiers/:idf
//                                          files dropped on it (signed CMR, photo)
//   GET    /envois/:id/proposition         the carrier and the pickup day to offer
//   GET    /lien-suivi?idtransporteur=&numero_suivi=&recepisse=
//                                          the tracking link a carrier and its
//                                          numbers give, before they are saved
//   GET    /envois/:id/documents/pdf       every document of the transport, one PDF
//   GET    /envois/:id/demande/pdf | /demande/email-defaults, POST /demande/email
//                                          the pickup request to the carrier; its
//                                          send is the fact « enlèvement demandé »
//   GET    /envois/:id/annonce/email-defaults, POST /annonce/email
//                                          tell the sous-traitant receiving bons
//                                          what comes and when
//   GET    /documents/:type/:id/pdf        one document as ETM prints it
//   GET    /bons/:idbon/pieces             the rolls of one bon (those of an
//                                          avis: GET /avis/:kind/:id/pieces)
//
// The price requests, their offers and the relances: routes/expe-cotation.ts.
// Once an offer is kept, the pickup request answers in the thread of its
// price request (« c'est d'accord pour votre offre »), as Laetitia did by hand.

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import React from 'react'
import { renderToBuffer } from '@react-pdf/renderer'
import multer from 'multer'
import { PDFDocument } from 'pdf-lib'
import { z } from 'zod'
import { isEffectiveAdmin } from '../lib/auth.js'
import { lireJours } from '../lib/expe-departs.js'
import {
  RefusTransport, STATUT_REFUS, TAILLE_MAX_FICHIER, ajouterFichier, annulerFait, blocage, lireDocuments, aujourdHuiParis, changerStatut, creerTransport, declarerFait, libellePrix,
  defaireTransport, derniereDemande, enregistrerMail, lireCreation, lireFait, lireFichier, lireModifTransport, lireStatut, lireTransport, listerAFairePartir,
  listerFichiers, listerTransports, modifierColisTransport, modifierTransport, supprimerFichier,
  type DocumentTransporte, type Transport,
} from '../lib/expe-transport.js'
import { creerColis, lireSaisieColis } from '../lib/expe-colis.js'
import { modelesSuivi, numeroPublic, suiviTransport } from '../lib/expe-lien-suivi.js'
import { detailEchantillons } from '../lib/expe-echantillons.js'
import { ajouterJoursOuvres } from '../lib/jours-ouvres.js'
import { destinatairesDemande, lireFiche } from '../lib/expe-transporteurs.js'
import { nouveauMessageId, sendMailDansFil } from '../lib/gmail.js'
import { RefusCotation, STATUT_REFUS_COTATION, filCotation, offreRetenue } from '../lib/expe-cotation.js'
import { mpsPg } from '../lib/mps-pg.js'
import { DemandeEnlevementPdf, type DemandeEnlevementPdfData } from '../lib/pdf/DemandeEnlevementPdf.js'
import { corpsAvecConsigne } from '../lib/consigne-livraison.js'
import { expeUserHasPermission } from '../lib/permissions-expe.js'
import { nomUtilisateur } from '../lib/stock-fini-mesures.js'
import { getUserEmail } from '../lib/user-emails.js'
import { buildBlDiversPdfData, buildBlPdfData, loadEnlevementAdresse, renderBlDiversPdfBuffer, renderBlPdfBuffer } from './expeditions.js'
import { buildBonTransfertPdfData, loadRouleauxLines, renderBonTransfertPdfBuffer } from './transferts.js'

export const expeTransportRouter: RouterType = Router()

/** When the factory's dock takes trucks, as written on every request sent
 *  from Moreuil (2026-11). */
const HORAIRES_USINE = 'De 8h30 à 12h et de 14h à 17h30 (fermé entre 12h et 14h)'

export const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
/** '2026-11-30' → « 30 novembre 2026 ». */
export const dateLongue = (ymd: string) => `${Number(ymd.slice(8, 10))} ${MOIS[Number(ymd.slice(5, 7)) - 1]} ${ymd.slice(0, 4)}`
/** '2026-11-30' → « 30/11/2026 ». */
export const dateCourte = (ymd: string | null) => (ymd ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : '')
export const kg = (n: number) => Math.round(n).toLocaleString('fr-FR').replace(/ | /g, ' ')
export const pluriel = (n: number, mot: string, marque = 's') => `${n} ${mot}${n > 1 ? marque : ''}`

/** The working day after 'YYYY-MM-DD' (lib/jours-ouvres.ts counts in YYYYMMDD). */
export function prochainJourOuvre(ymd: string): string {
  const d = ajouterJoursOuvres(ymd.replace(/-/g, ''), 1)
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
}

/** « 84 rouleaux · 2 cartons ». */
export function libelleContenu(t: Pick<Transport, 'nb_rouleaux' | 'nb_cartons'>): string {
  // Samples and free parcels count no roll nor carton: one parcel.
  return [
    t.nb_rouleaux > 0 ? pluriel(t.nb_rouleaux, 'rouleau', 'x') : '',
    t.nb_cartons > 0 ? pluriel(t.nb_cartons, 'carton') : '',
  ].filter(Boolean).join(' · ') || 'un colis'
}

/** « Avis N°12500, N°12501 · Bordereaux de livraison N°4515 »: the documents
 *  as the carrier and the receiver know them. */
export function libelleDocuments(docs: readonly Pick<DocumentTransporte, 'type' | 'id'>[]): string {
  const numeros = (types: string[]) => docs.filter((d) => types.includes(d.type)).map((d) => `N°${d.id}`)
  const avis = numeros(['avis', 'avis_divers'])
  const bons = numeros(['bon_transfert'])
  const echantillons = numeros(['echantillons'])
  return [
    avis.length ? `${avis.length > 1 ? 'Avis d’expédition' : 'Avis d’expédition'} ${avis.join(', ')}` : '',
    bons.length ? `${bons.length > 1 ? 'Bordereaux de livraison' : 'Bordereau de livraison'} ${bons.join(', ')}` : '',
    echantillons.length ? `Échantillons ${echantillons.join(', ')}` : '',
  ].filter(Boolean).join(' · ')
}

export function idDe(brut: string): number | null {
  const id = /^\d+$/.test(brut) ? Number(brut) : NaN
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** True when the caller may write; else the 403 is written. exigerExpe()
 *  already refused a request without a session. */
export async function peutModifier(req: Request, res: Response): Promise<boolean> {
  if (await expeUserHasPermission(req.userId as number, isEffectiveAdmin(req), 'edit_transports')) return true
  res.status(403).json({ error: 'forbidden', message: 'Vous n’avez pas le droit de modifier un transport.' })
  return false
}

export const auteur = async (req: Request) => ({ id: req.userId as number, nom: await nomUtilisateur(req.userId as number) })

/** Turn a refusal into its HTTP answer; anything else is a 500. */
export function repondreErreur(res: Response, err: unknown, quoi: string): void {
  if (err instanceof RefusTransport) {
    res.status(STATUT_REFUS[err.code]).json({ error: err.code, message: err.message })
    return
  }
  if (err instanceof RefusCotation) {
    res.status(STATUT_REFUS_COTATION[err.code]).json({ error: err.code, message: err.message })
    return
  }
  console.error(`Error ${quoi}:`, err)
  res.status(500).json({ error: 'Internal server error' })
}

/** The pickup address of each place, read once per place. */
async function avecEnlevements(transports: Transport[]): Promise<Transport[]> {
  const lieux = Array.from(new Set(transports.map((t) => t.lieu.id).filter((id): id is number => id !== null)))
  const adresses = new Map<number, Awaited<ReturnType<typeof loadEnlevementAdresse>>>()
  await Promise.all(lieux.map(async (id) => { adresses.set(id, await loadEnlevementAdresse(id)) }))
  for (const t of transports) t.enlevement = t.lieu.id !== null ? adresses.get(t.lieu.id) ?? null : null
  return transports
}

/** The transport with its pickup address, or null (the 404 is written). */
export async function chargerTransport(req: Request, res: Response): Promise<Transport | null> {
  const id = idDe(req.params.id)
  const t = id ? await lireTransport(id) : null
  if (!t) { res.status(404).json({ error: 'transport_introuvable', message: 'Ce transport n’existe plus. Actualisez la liste.' }); return null }
  return (await avecEnlevements([t]))[0]
}

// ── The two lists ────────────────────────────────────────

expeTransportRouter.get('/a-faire-partir', async (_req: Request, res: Response) => {
  try {
    res.json({ documents: await listerAFairePartir() })
  } catch (err) {
    repondreErreur(res, err, 'listing Expe documents to ship')
  }
})

expeTransportRouter.get('/envois', async (req: Request, res: Response) => {
  try {
    const jours = lireJours(req.query.jours)
    res.json({ jours, transports: await avecEnlevements(await listerTransports(jours)) })
  } catch (err) {
    repondreErreur(res, err, 'listing Expe transports')
  }
})

// ── The transport itself ─────────────────────────────────

expeTransportRouter.post('/envois', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const docs = lireCreation(req.body)
    if (!docs) { res.status(400).json({ error: 'validation', message: 'Sélection invalide.' }); return }
    res.status(201).json(await creerTransport(docs, await auteur(req)))
  } catch (err) {
    repondreErreur(res, err, 'creating Expe transport')
  }
})

// A free parcel (lib/expe-colis.ts): made in « Transports » › « Nouveau colis ».
expeTransportRouter.post('/colis', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const s = lireSaisieColis(req.body)
    if (!s) { res.status(400).json({ error: 'validation', message: 'Indiquez le destinataire, la rue, le code postal et la ville.' }); return }
    const par = await auteur(req)
    const cree = await creerColis(s, par)
    if (!cree) { res.status(400).json({ error: 'validation', message: 'Ce lieu de départ n’existe plus.' }); return }
    // The carrier and the tracking go through the one writer of a transport.
    const modif = lireModifTransport({ idtransporteur: req.body?.idtransporteur, numero_suivi: req.body?.numero_suivi })
    if (modif) await modifierTransport(cree.idenvoi, modif, par)
    res.status(201).json(cree)
  } catch (err) {
    repondreErreur(res, err, 'creating Expe parcel')
  }
})

expeTransportRouter.put('/colis/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const s = lireSaisieColis(req.body)
    if (!id || !s) { res.status(400).json({ error: 'validation', message: 'Indiquez le destinataire, la rue, le code postal et la ville.' }); return }
    await modifierColisTransport(id, s, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondreErreur(res, err, 'updating Expe parcel')
  }
})

// The eye on samples (« À faire partir », a transport): what to put in the parcel.
expeTransportRouter.get('/echantillons/:id', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    const d = id ? await detailEchantillons(id) : null
    if (!d) { res.status(404).json({ error: 'document_introuvable', message: 'Cet envoi d’échantillons n’existe plus.' }); return }
    res.json(d)
  } catch (err) {
    repondreErreur(res, err, 'reading Expe samples')
  }
})

expeTransportRouter.put('/envois/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const modif = lireModifTransport(req.body)
    if (!id || !modif) { res.status(400).json({ error: 'validation', message: 'Modification invalide.' }); return }
    await modifierTransport(id, modif, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondreErreur(res, err, 'updating Expe transport')
  }
})

expeTransportRouter.delete('/envois/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    if (!id) { res.status(400).json({ error: 'validation' }); return }
    await defaireTransport(id)
    res.json({ ok: true })
  } catch (err) {
    repondreErreur(res, err, 'undoing Expe transport')
  }
})

expeTransportRouter.post('/envois/:id/faits', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const fait = lireFait(req.body)
    if (!id || !fait) { res.status(400).json({ error: 'validation', message: 'Date invalide.' }); return }
    await declarerFait(id, fait, await auteur(req))
    res.status(201).json({ ok: true })
  } catch (err) {
    repondreErreur(res, err, 'declaring Expe transport fact')
  }
})

expeTransportRouter.delete('/envois/:id/faits/:idfait', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const idfait = idDe(req.params.idfait)
    if (!id || !idfait) { res.status(400).json({ error: 'validation' }); return }
    await annulerFait(id, idfait, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondreErreur(res, err, 'cancelling Expe transport fact')
  }
})

expeTransportRouter.put('/envois/:id/statut', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const vers = lireStatut(req.body)
    if (!id || !vers) { res.status(400).json({ error: 'validation', message: 'Statut ou date invalide.' }); return }
    await changerStatut(id, vers, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondreErreur(res, err, 'changing Expe transport status')
  }
})

// ── Files dropped on a transport (tab « Documents ») ─────

const televersement = multer({ storage: multer.memoryStorage(), limits: { fileSize: TAILLE_MAX_FICHIER, files: 1 } })

/** multer decodes the multipart filename as Latin-1; browsers send UTF-8. */
const nomTeleverse = (f: Express.Multer.File) => Buffer.from(f.originalname ?? '', 'latin1').toString('utf8').trim()

expeTransportRouter.get('/envois/:id/fichiers', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    if (!id) { res.status(400).json({ error: 'validation' }); return }
    res.json({ fichiers: await listerFichiers(id) })
  } catch (err) {
    repondreErreur(res, err, 'listing Expe transport files')
  }
})

expeTransportRouter.post('/envois/:id/fichiers', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    if (!id) { res.status(400).json({ error: 'validation' }); return }
    // multer runs after the guard: a caller without the right never streams a file in.
    try {
      await new Promise<void>((resolve, reject) => televersement.single('fichier')(req, res, (err: unknown) => (err ? reject(err) : resolve())))
    } catch (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'fichier_trop_gros', message: 'Le fichier dépasse 25 Mo.' })
        return
      }
      throw err
    }
    if (!req.file || req.file.buffer.length === 0) { res.status(400).json({ error: 'fichier_manquant', message: 'Le fichier est vide.' }); return }
    const fichier = await ajouterFichier(id, { nom: nomTeleverse(req.file), type_mime: req.file.mimetype, contenu: req.file.buffer }, await auteur(req))
    res.status(201).json(fichier)
  } catch (err) {
    repondreErreur(res, err, 'adding Expe transport file')
  }
})

expeTransportRouter.get('/envois/:id/fichiers/:idfichier', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    const idfichier = idDe(req.params.idfichier)
    const f = id && idfichier ? await lireFichier(id, idfichier) : null
    if (!f) { res.status(404).json({ error: 'fichier_introuvable', message: 'Ce document n’existe plus.' }); return }
    res.setHeader('Content-Type', f.type_mime || 'application/octet-stream')
    res.setHeader('Content-Disposition', `${req.query.telecharger ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(f.nom)}`)
    // Shown in the dialog's iframe, as every /pdf route.
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.end(f.contenu)
  } catch (err) {
    repondreErreur(res, err, 'reading Expe transport file')
  }
})

expeTransportRouter.delete('/envois/:id/fichiers/:idfichier', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const idfichier = idDe(req.params.idfichier)
    if (!id || !idfichier) { res.status(400).json({ error: 'validation' }); return }
    await supprimerFichier(id, idfichier, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondreErreur(res, err, 'removing Expe transport file')
  }
})

// What to offer when the pickup is about to be asked: the carrier of the last
// request to this address, and the next working day.
expeTransportRouter.get('/envois/:id/proposition', async (req: Request, res: Response) => {
  try {
    const t = await chargerTransport(req, res)
    if (!t) return
    res.json({
      idtransporteur: t.idtransporteur || (await derniereDemande(t.idadresse)).idtransporteur,
      enlevement: t.enlevement_prevu ?? prochainJourOuvre(aujourdHuiParis()),
    })
  } catch (err) {
    repondreErreur(res, err, 'reading Expe transport proposition')
  }
})

// The row « Lien de suivi » while the transport is being corrected (Vincent
// 2026-12-15): what the carrier chosen and the numbers typed will give, by the
// one rule (lib/expe-lien-suivi.ts), so « Modifier » shows the link the save
// will show. Reads the carrier's fiche only, writes nothing.
expeTransportRouter.get('/lien-suivi', async (req: Request, res: Response) => {
  try {
    const texte = (v: unknown) => (typeof v === 'string' ? v.slice(0, 200) : '')
    const idtransporteur = Number.parseInt(texte(req.query.idtransporteur), 10)
    const id = Number.isInteger(idtransporteur) && idtransporteur > 0 ? idtransporteur : 0
    const modele = (await modelesSuivi(mpsPg(), [id])).get(id)
    res.json(suiviTransport({ modele, numero: numeroPublic(texte(req.query.numero_suivi), texte(req.query.recepisse)) }))
  } catch (err) {
    repondreErreur(res, err, 'reading Expe tracking link')
  }
})

// ── What a bon carries ───────────────────────────────────

expeTransportRouter.get('/bons/:idbon/pieces', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.idbon)
    if (!id) { res.status(404).json({ error: 'not found' }); return }
    const lignes = await loadRouleauxLines(id)
    res.json({
      id,
      rouleaux: lignes.map((l) => ({
        id: l.IDpiece_transfert,
        kind: l.type === 'fini' ? 'fini' : 'ecru',
        reference: l.reference,
        numero: l.numero || null,
        lot: l.lot || null,
        poids: l.poids,
        metrage: l.metrage,
        coloris_reference: l.coloris_reference || null,
        second_choix: l.second_choix > 0,
        observations: l.observations,
        defauts: l.defauts,
      })),
    })
  } catch (err) {
    repondreErreur(res, err, 'reading Expe bon pieces')
  }
})

// ── PDFs ─────────────────────────────────────────────────

export function envoyerPdf(res: Response, buffer: Buffer, nom: string): void {
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', `inline; filename="${nom}"`)
  // Cross-origin iframe embedding (SendEmailDialog preview), as every /pdf route.
  res.removeHeader('X-Frame-Options')
  res.removeHeader('Content-Security-Policy')
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  res.end(buffer)
}

/** One document as ETM prints it: the avis (bon de livraison), the avis
 *  divers, the bordereau of a bon. */
async function pdfDocument(d: Pick<DocumentTransporte, 'type' | 'id'>): Promise<Buffer | null> {
  if (d.type === 'avis') {
    const data = await buildBlPdfData(d.id)
    return data ? renderBlPdfBuffer(data) : null
  }
  if (d.type === 'avis_divers') {
    const data = await buildBlDiversPdfData(d.id)
    return data ? renderBlDiversPdfBuffer(data) : null
  }
  // Samples have no printed document: their list is read in Expe.
  if (d.type === 'echantillons') return null
  const data = await buildBonTransfertPdfData('rouleaux', d.id)
  return data ? renderBonTransfertPdfBuffer(data) : null
}

/** Every document of the transport in one file. */
async function documentsPdf(docs: readonly Pick<DocumentTransporte, 'type' | 'id'>[]): Promise<Buffer> {
  const out = await PDFDocument.create()
  for (const d of docs) {
    const pdf = await pdfDocument(d)
    if (!pdf) continue
    const src = await PDFDocument.load(pdf)
    for (const page of await out.copyPages(src, src.getPageIndices())) out.addPage(page)
  }
  out.setTitle(`Transport ${docs.map((d) => d.id).join('-')}`)
  return Buffer.from(await out.save())
}

const nomDocuments = (t: Transport) => `transport-${t.idenvoi}-documents.pdf`

// One document, printed from « À faire partir ». An avis whose address is still
// « à définir » is not printed, as in ETM (the delivery block would be wrong).
expeTransportRouter.get('/documents/:type/:id/pdf', async (req: Request, res: Response) => {
  try {
    const type = req.params.type === 'avis' || req.params.type === 'avis_divers' || req.params.type === 'bon_transfert' ? req.params.type : null
    const id = idDe(req.params.id)
    if (!type || !id) { res.status(404).json({ error: 'not found' }); return }
    const [doc] = await lireDocuments(mpsPg(), [{ type, id }])
    if (!doc) { res.status(404).json({ error: 'document_introuvable', message: 'Ce document n’existe plus.' }); return }
    if (doc.destination?.a_definir) { res.status(409).json({ error: 'adresse_a_definir', message: blocage(doc) }); return }
    const pdf = await pdfDocument(doc)
    if (!pdf) { res.status(404).json({ error: 'document_introuvable', message: 'Ce document n’existe plus.' }); return }
    const nom = type === 'bon_transfert' ? `bordereau-transfert-${id}.pdf` : type === 'avis' ? `BL-${id}.pdf` : `BL-divers-${id}.pdf`
    envoyerPdf(res, pdf, nom)
  } catch (err) {
    repondreErreur(res, err, 'rendering Expe document PDF')
  }
})

expeTransportRouter.get('/envois/:id/documents/pdf', async (req: Request, res: Response) => {
  try {
    const t = await chargerTransport(req, res)
    if (!t) return
    envoyerPdf(res, await documentsPdf(t.documents), nomDocuments(t))
  } catch (err) {
    repondreErreur(res, err, 'rendering Expe transport documents PDF')
  }
})

const A_COMPTER = 'Comptez d’abord les racks de ce transport, ou indiquez « Sans rack ».'

/** « 1 050 kg en 3 racks gerbés (2 places au sol) », « 12 kg, sans rack (2 cartons) ». */
export function chargeDemande(t: Pick<Transport, 'nb_racks' | 'places_sol' | 'poids_pese' | 'poids_brut' | 'poids' | 'nb_rouleaux' | 'nb_cartons'>): string {
  const poids = kg(t.poids_pese ?? t.poids_brut ?? t.poids)
  if (t.nb_racks == null) return `${poids} kg de marchandises (${libelleContenu(t)}), racks à préciser`
  if (t.nb_racks === 0) return `${poids} kg, sans rack (${libelleContenu(t)})`
  return `${poids} kg en ${pluriel(t.nb_racks, 'rack')}${t.nb_racks > 1 ? ' gerbés' : ''} (${pluriel(t.places_sol ?? 1, 'place')} au sol)`
}

/** The sheet of the pickup request; the price request (`cotation`) may leave
 *  before the racks are counted, and names the carrier asked. */
export function donneesDemande(
  t: Transport, expediteur: string, variante: 'enlevement' | 'cotation' = 'enlevement', transporteurNom?: string,
): DemandeEnlevementPdfData | null {
  if (!t.enlevement) return null
  if (variante === 'enlevement' && (t.nb_racks == null || t.places_sol == null || t.poids_brut == null)) return null
  return {
    variante,
    numero: t.idenvoi,
    dateLong: dateLongue(aujourdHuiParis()),
    expediteur: `${expediteur} - Ets Malterre`,
    transporteurNom: transporteurNom ?? (t.transporteur || null),
    // The weighed load when typed, else the estimate (goods + empty racks),
    // else (a price asked before packing) the goods alone.
    poidsBrut: t.poids_pese ?? t.poids_brut ?? t.poids,
    nbRacks: t.nb_racks,
    placesSol: t.places_sol,
    contenu: libelleContenu(t),
    documents: libelleDocuments(t.documents),
    enlevement: t.enlevement,
    horaires: t.lieu.id === 0 ? HORAIRES_USINE : '',
    enlevementSouhaite: dateCourte(t.enlevement_prevu),
    livraison: t.destination && !t.destination.a_definir ? t.destination : null,
    consigneLivraison: t.consigne_livraison,
  }
}

export async function demandePdf(data: DemandeEnlevementPdfData): Promise<Buffer> {
  return renderToBuffer(
    React.createElement(DemandeEnlevementPdf, { data }) as unknown as React.ReactElement<import('@react-pdf/renderer').DocumentProps>,
  )
}

expeTransportRouter.get('/envois/:id/demande/pdf', async (req: Request, res: Response) => {
  try {
    const t = await chargerTransport(req, res)
    if (!t) return
    const data = donneesDemande(t, await nomUtilisateur(req.userId as number))
    if (!data) { res.status(409).json({ error: 'racks_a_compter', message: A_COMPTER }); return }
    envoyerPdf(res, await demandePdf(data), `demande-enlevement-${t.idenvoi}.pdf`)
  } catch (err) {
    repondreErreur(res, err, 'rendering Expe demande PDF')
  }
})

// ── Mails ────────────────────────────────────────────────

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface Destinataire { email: string; name?: string; source: 'contact' | 'manual'; contactId?: number }

expeTransportRouter.get('/envois/:id/demande/email-defaults', async (req: Request, res: Response) => {
  try {
    const t = await chargerTransport(req, res)
    if (!t) return
    if (t.nb_racks == null) { res.status(409).json({ error: 'racks_a_compter', message: A_COMPTER }); return }
    // The carrier's contacts ticked « destinataire des demandes », else its
    // own mail (Expe › Transporteurs, lib/expe-transporteurs.ts).
    const fiche = t.idtransporteur > 0 ? await lireFiche(t.idtransporteur) : null
    const { selected, suggestions } = fiche
      ? destinatairesDemande(fiche)
      : { selected: [] as Destinataire[], suggestions: [] as Destinataire[] }
    const ou = [t.destination?.nom || t.destinataire, t.destination?.ville ? `(${t.destination.ville})` : ''].filter(Boolean).join(' ')
    // An offer kept: the request answers in the thread of its price request,
    // to the people who quoted (« c'est ok pour moi », as Laetitia wrote).
    const fil = await filDeLOffre(t)
    if (fil) {
      const gardes = new Set(fil.to.map((e) => e.toLowerCase()))
      for (let i = selected.length - 1; i >= 0; i--) {
        if (!gardes.has(selected[i].email.toLowerCase())) suggestions.push(...selected.splice(i, 1))
      }
      const vus = new Set(selected.map((d) => d.email.toLowerCase()))
      for (const email of fil.to) {
        if (!vus.has(email.toLowerCase())) { vus.add(email.toLowerCase()); selected.push({ email, source: 'manual' }) }
      }
    }
    // Plain text as always; a rich body with the instruction in bold red when
    // the delivery address has one (lib/consigne-livraison.ts).
    const body = corpsAvecConsigne([
      `Bonjour,`,
      ...(fil ? [`C’est d’accord pour votre offre${fil.prix ? ` (${fil.prix})` : ''}, merci.`] : []),
      `Veuillez trouver ci-joint notre demande d'enlèvement : ${chargeDemande(t)}, à enlever chez ${t.enlevement?.nom ?? 'ETS Malterre'}` +
        `${t.enlevement_prevu ? ` le ${dateCourte(t.enlevement_prevu)}` : ''}, pour livraison chez ${ou}.`,
    ], t.consigne_livraison, [
      `Merci de nous confirmer par retour la date d'enlèvement et la date de livraison.`,
      `Cordialement,`,
    ])
    res.json({
      recipients: { selected, suggestions },
      cc: fil ? fil.cc : (await derniereDemande(t.idadresse)).cc,
      subject: fil ? reponse(fil.sujet) : `Demande d'enlèvement N°${t.idenvoi} - ETS Malterre`,
      body,
    })
  } catch (err) {
    repondreErreur(res, err, 'building Expe demande email defaults')
  }
})

const extraAttachmentSchema = z.object({
  filename: z.string().min(1).max(255),
  content_base64: z.string().min(1),
  content_type: z.string().min(1).max(100),
})
export const emailBody = z.object({
  to: z.array(z.string().email()).min(1),
  cc: z.array(z.string().email()).optional(),
  bcc: z.array(z.string().email()).optional(),
  subject: z.string().min(1).max(500),
  body: z.string().min(1).max(20000),
  attach_pdf: z.boolean().optional(),
  extra_attachments: z.array(extraAttachmentSchema).optional(),
  dev_skip_send: z.boolean().optional(),
})
const ALLOW_DEV_SKIP_SEND = process.env.NODE_ENV !== 'production'

export type Mail = z.infer<typeof emailBody>
export type PieceJointe = { filename: string; content: Buffer; contentType: string }

export interface FilMail {
  /** Our Message-ID to stamp, for later mails to answer in this one's thread. */
  messageId?: string
  /** Answer in a thread: its Message-ID and Gmail thread id. */
  inReplyTo?: string
  threadId?: string | null
}

/** Send a mail from the caller's own address (the carrier's answer comes back
 *  to that mailbox). Returns the Gmail ids, or null when the 400 was written.
 *  In development « Faux envoi » skips Gmail and keeps every side effect. */
export async function envoyer(
  req: Request, res: Response, mail: Mail, pdf: PieceJointe | null, fil: FilMail = {},
): Promise<{ id: string; threadId: string | null } | null> {
  if (mail.dev_skip_send === true && ALLOW_DEV_SKIP_SEND) {
    console.log(`[dev-skip-send] Expe transport, fake send to ${mail.to.join(', ')}`)
    return { id: `dev-skip-${Date.now()}`, threadId: fil.threadId ?? `dev-thread-${Date.now()}` }
  }
  const from = await getUserEmail(req.userId as number)
  if (!from) {
    res.status(400).json({
      error: 'no_sender_email',
      message: "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans la console Administration › Utilisateurs.",
    })
    return null
  }
  const attachments: PieceJointe[] = pdf && mail.attach_pdf !== false ? [pdf] : []
  for (const a of mail.extra_attachments ?? []) {
    attachments.push({ filename: a.filename, content: Buffer.from(a.content_base64, 'base64'), contentType: a.content_type })
  }
  return sendMailDansFil({
    from, fromName: `${await nomUtilisateur(req.userId as number)} - ETS Malterre`,
    to: mail.to, cc: mail.cc, bcc: mail.bcc, subject: mail.subject, body: mail.body,
    attachments: attachments.length > 0 ? attachments : undefined,
    messageId: fil.messageId, inReplyTo: fil.inReplyTo, threadId: fil.threadId,
  })
}

/** « Re: Demande de cotation… », never « Re: Re: ». */
export const reponse = (sujet: string) => (/^re\s*:/i.test(sujet) ? sujet : `Re: ${sujet}`)

/** The thread of the price request whose offer is kept, or null. */
async function filDeLOffre(t: Transport): Promise<(NonNullable<Awaited<ReturnType<typeof filCotation>>> & { prix: string }) | null> {
  if (!t.idoffre_retenue) return null
  const o = await offreRetenue(t.idenvoi)
  if (!o) return null
  const fil = await filCotation(t.idenvoi, o.idcotation)
  if (!fil || !fil.message_id) return null
  return { ...fil, prix: [o.libelle, libellePrix(o.prix_ht)].filter(Boolean).join(', ') }
}

export function repondreEchecEnvoi(res: Response, err: unknown): void {
  if (err instanceof RefusTransport || err instanceof RefusCotation) { repondreErreur(res, err, ''); return }
  console.error('Error sending Expe transport email:', err)
  res.status(500).json({ error: 'send_failed', message: err instanceof Error ? err.message : 'Internal server error' })
}

expeTransportRouter.post('/envois/:id/demande/email', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const parsed = emailBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const t = await chargerTransport(req, res)
    if (!t) return
    const data = donneesDemande(t, await nomUtilisateur(req.userId as number))
    if (!data) { res.status(409).json({ error: 'racks_a_compter', message: A_COMPTER }); return }
    if (!(t.idtransporteur > 0)) {
      res.status(409).json({ error: 'transporteur_a_choisir', message: 'Choisissez d’abord le transporteur de ce transport.' })
      return
    }
    // In the thread of the price request kept, else a thread of its own that
    // the relances of the pickup and of the delivery answer in.
    const fil = await filDeLOffre(t)
    const rfc = fil ? undefined : nouveauMessageId('expe-enlevement')
    const envoi = await envoyer(req, res, parsed.data, {
      filename: `demande-enlevement-${t.idenvoi}.pdf`, content: await demandePdf(data), contentType: 'application/pdf',
    }, fil ? { inReplyTo: fil.message_id, threadId: fil.thread_id } : { messageId: rfc })
    if (envoi === null) return
    const messageId = envoi.id
    // The mail is the fact « enlèvement demandé »: it keeps what was asked,
    // and the address it is for prefills the next request there.
    await enregistrerMail(t.idenvoi, 'enlevement_demande', {
      to: parsed.data.to, cc: parsed.data.cc ?? [], message_id: messageId, idadresse: t.idadresse,
      rfc_message_id: fil ? fil.message_id : rfc, thread_id: envoi.threadId, sujet: parsed.data.subject,
      idtransporteur: t.idtransporteur, transporteur: t.transporteur,
      nb_racks: t.nb_racks, places_sol: t.places_sol, poids_brut: t.poids_brut, poids_pese: t.poids_pese, poids: t.poids,
      enlevement_souhaite: t.enlevement_prevu, consigne_livraison: t.consigne_livraison, documents: t.documents.map((d) => ({ type: d.type, id: d.id })),
    }, await auteur(req))
    res.json({ ok: true, messageId })
  } catch (err) {
    repondreEchecEnvoi(res, err)
  }
})

// The sous-traitant receiving bons is told what comes and when: its contacts
// ticked « bon de transfert » (contact.envoi_bt, as ETM's own mail of a bon),
// the others one click away. A client already gets its avis from ETM.
expeTransportRouter.get('/envois/:id/annonce/email-defaults', async (req: Request, res: Response) => {
  try {
    const t = await chargerTransport(req, res)
    if (!t) return
    if (!(t.iddestinataire_sst > 0)) {
      res.status(409).json({ error: 'pas_de_sous_traitant', message: 'Ce transport ne livre aucun sous-traitant.' })
      return
    }
    const contacts = await mpsPg()<{ idcontact: number; nom: string | null; prenom: string | null; mail: string | null; envoi_bt: number | null }[]>`
      SELECT idcontact, nom::text AS nom, prenom::text AS prenom, mail::text AS mail, envoi_bt
        FROM contact
       WHERE idsous_traitant = ${t.iddestinataire_sst} AND coalesce(est_visible, 1) <> 0
       ORDER BY idcontact`
    const selected: Destinataire[] = []
    const suggestions: Destinataire[] = []
    const vus = new Set<string>()
    for (const c of contacts) {
      const email = (c.mail ?? '').trim()
      if (!EMAIL.test(email) || vus.has(email.toLowerCase())) continue
      vus.add(email.toLowerCase())
      const name = [c.prenom, c.nom].map((s) => (s ?? '').trim()).filter(Boolean).join(' ')
      const d: Destinataire = { email, source: 'contact', contactId: Number(c.idcontact), ...(name ? { name } : {}) }
      if (Number(c.envoi_bt) === 1) selected.push(d); else suggestions.push(d)
    }
    const quoi = t.nb_racks ? `${pluriel(t.nb_racks, 'rack')} (${libelleContenu(t)}, ${kg(t.poids)} kg)` : `${libelleContenu(t)} (${kg(t.poids)} kg)`
    const dates = [
      t.enlevement_prevu ? `Enlèvement prévu le ${dateCourte(t.enlevement_prevu)}.` : '',
      t.livraison_prevue ? `Livraison annoncée au plus tard le ${dateCourte(t.livraison_prevue)}.` : '',
    ].filter(Boolean).join(' ')
    const docs = libelleDocuments(t.documents)
    const body =
      `Bonjour,\n\n` +
      `Nous vous expédions ${quoi}${t.transporteur ? ` par ${t.transporteur}` : ''}.\n` +
      `${dates ? `${dates}\n` : ''}\n` +
      `${docs}, ci-joint.\n\n` +
      `Cordialement,`
    res.json({
      recipients: { selected, suggestions },
      subject: `Expédition ETS Malterre : ${t.nb_racks ? pluriel(t.nb_racks, 'rack') : libelleContenu(t)}, ${docs}`,
      body,
    })
  } catch (err) {
    repondreErreur(res, err, 'building Expe annonce email defaults')
  }
})

expeTransportRouter.post('/envois/:id/annonce/email', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const parsed = emailBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const t = await chargerTransport(req, res)
    if (!t) return
    const envoi = await envoyer(req, res, parsed.data, {
      filename: nomDocuments(t), content: await documentsPdf(t.documents), contentType: 'application/pdf',
    })
    if (envoi === null) return
    const messageId = envoi.id
    await enregistrerMail(t.idenvoi, 'destinataire_prevenu', {
      to: parsed.data.to, cc: parsed.data.cc ?? [], message_id: messageId,
      enlevement_prevu: t.enlevement_prevu, livraison_prevue: t.livraison_prevue, nb_racks: t.nb_racks,
    }, await auteur(req))
    res.json({ ok: true, messageId })
  } catch (err) {
    repondreEchecEnvoi(res, err)
  }
})
