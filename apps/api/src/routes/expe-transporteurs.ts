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
//   GET    /fiches/:id/tarifs        its tariffs, documents with a period (lib/expe-tarifs.ts)
//   POST   /fiches/:id/tarifs        multipart `fichier` + libelle, valable_du, valable_au
//   PUT    /tarifs/:id               { libelle, valable_du, valable_au }
//   DELETE /tarifs/:id               removed (kept, supprime_le)
//   GET    /tarifs/:id/fichier       its file
//   GET    /fiches/:id/transports    its transports with the invoice lines billing them
//   GET    /fiches/:id/factures      its invoices, checked (lib/expe-factures.ts)
//   POST   /fiches/:id/factures      multipart `fichier`: a PDF dropped, read by Tricobot
//   GET    /factures/:id             an invoice, line by line, with its checks
//   GET    /factures/:id/pdf         its PDF
//   PUT    /factures/:id             corrected (or typed) as a whole
//   POST   /factures/:id/transports  { idenvoi }: a transport rapproché by hand, a line of its own
//   DELETE /factures/lignes/:id      a line taken off
//   PUT    /factures/lignes/:id/decision { decision: conforme|ecart|null, note, pourquoi? }: a person's verdict
//   POST   /factures/:id/tricobot/valider   Tricobot's matching and verdicts validated (scored)
//   GET    /factures/:id/clarification/email-defaults   the request of an écart, else its relance
//   POST   /factures/:id/clarification/email   sent (the request with the invoice's PDF; a relance in its thread)
//   POST   /factures/:id/clarification/appel   { note }: a relance by phone, noted
//   DELETE /factures/:id             removed (kept, supprime_le)
//   GET    /factures/lignes/:id/candidats   the transports a line may be matched to
//   PUT    /factures/lignes/:id/transport   { idenvoi } | { sans_transport } | { aucun }, and pourquoi?
//
// (GET /api/expe/transporteurs itself, the choice list, is routes/expe.ts.)

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import multer from 'multer'
import { z } from 'zod'
import { isEffectiveAdmin } from '../lib/auth.js'
import {
  RefusTransporteur, ajouterContact, archiverContact, creerTransporteur, lireContact, lireModifTransporteur, listerFiches,
  destinatairesFacture, modifierContact, modifierTransporteur,
} from '../lib/expe-transporteurs.js'
import { nouveauMessageId } from '../lib/gmail.js'
import { emailBody, envoyer, repondreEchecEnvoi, reponse } from './expe-transport.js'
import {
  RefusFacture, actionsFactures, ajouterTransport, candidats, deciderLigne, validerVerification, enregistrerClarification, factureAClarifier, lireDecision, mailClarification, mailRelanceClarification, deposerFacture, lireFacture, lireFichierFacture, lireRapprochement, lireSaisieFacture,
  listerFactures, listerTransportsDuTransporteur, modifierFacture, rapprocherLigne, retirerLigne, supprimerFacture,
} from '../lib/expe-factures.js'
import { RefusTarif, deposerTarif, lireFichierTarif, lireSaisieTarif, listerTarifs, modifierTarif, supprimerTarif } from '../lib/expe-tarifs.js'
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

const STATUT_FACTURE: Record<RefusFacture['code'], number> = {
  introuvable: 404, deja_deposee: 409, pas_un_pdf: 400, ligne_introuvable: 404, transport_introuvable: 404,
  deja_sur_la_facture: 409, pas_en_ecart: 409, pas_a_valider: 409, ligne_lue: 409, avis_requis: 400,
}

const STATUT_TARIF: Record<RefusTarif['code'], number> = { introuvable: 404, format: 400, periode: 400 }

function repondre(res: Response, err: unknown, quoi: string): void {
  if (err instanceof RefusTarif) { res.status(STATUT_TARIF[err.code]).json({ error: err.code, message: err.message }); return }
  if (err instanceof RefusTransporteur) { res.status(STATUT[err.code]).json({ error: err.code, message: err.message }); return }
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
    if (!id || !m) { res.status(400).json({ error: 'validation', message: 'Modification invalide : vérifiez l’adresse e-mail et le lien de suivi.' }); return }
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

const auteur = async (req: Request) => ({ id: req.userId as number, nom: await nomUtilisateur(req.userId as number) })

async function lireFicheExiste(id: number): Promise<boolean> {
  return (await listerFiches()).some((f) => f.id === id)
}

// ── Invoices (lib/expe-factures.ts) ───────────────────────

const depot = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } })

/** The multipart `fichier` read (after the right was checked: a caller
 *  without it never streams a file in). false: answered already. */
async function recevoirFichier(req: Request, res: Response): Promise<boolean> {
  try {
    await new Promise<void>((resolve, reject) => depot.single('fichier')(req, res, (err: unknown) => (err ? reject(err) : resolve())))
  } catch (err) {
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'fichier_trop_gros', message: 'Le fichier dépasse 25 Mo.' })
      return false
    }
    throw err
  }
  if (!req.file || req.file.buffer.length === 0) { res.status(400).json({ error: 'fichier_manquant', message: 'Le fichier est vide.' }); return false }
  return true
}

expeTransporteursRouter.get('/fiches/:id/factures', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    if (!id) { res.status(404).json({ error: 'not found' }); return }
    res.json(await listerFactures(id))
  } catch (err) {
    repondre(res, err, 'listing Expe carrier invoices')
  }
})

// ── Tariffs, as documents (lib/expe-tarifs.ts) ────────────

expeTransporteursRouter.get('/fiches/:id/tarifs', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    if (!id) { res.status(404).json({ error: 'not found' }); return }
    res.json(await listerTarifs(id))
  } catch (err) {
    repondre(res, err, 'listing Expe carrier tariffs')
  }
})

expeTransporteursRouter.post('/fiches/:id/tarifs', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    if (!id || !(await lireFicheExiste(id))) { res.status(404).json({ error: 'introuvable', message: 'Ce transporteur n’existe plus.' }); return }
    if (!(await recevoirFichier(req, res))) return
    const s = lireSaisieTarif(req.body)
    if (!s) { res.status(400).json({ error: 'validation', message: 'Période invalide (le « au » avant le « du » ?).' }); return }
    const nom = Buffer.from(req.file!.originalname ?? '', 'latin1').toString('utf8').trim() || 'tarif'
    res.status(201).json({ id: await deposerTarif(id, { nom, contenu: req.file!.buffer }, s, await auteur(req)) })
  } catch (err) {
    repondre(res, err, 'adding Expe carrier tariff')
  }
})

expeTransporteursRouter.put('/tarifs/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const s = lireSaisieTarif(req.body)
    if (!id || !s) { res.status(400).json({ error: 'validation', message: 'Période invalide (le « au » avant le « du » ?).' }); return }
    await modifierTarif(id, s, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'updating Expe carrier tariff')
  }
})

expeTransporteursRouter.delete('/tarifs/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    if (!id) { res.status(400).json({ error: 'validation' }); return }
    await supprimerTarif(id, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'removing Expe carrier tariff')
  }
})

expeTransporteursRouter.get('/tarifs/:id/fichier', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    const f = id ? await lireFichierTarif(id) : null
    if (!f) { res.status(404).json({ error: 'introuvable', message: 'Ce tarif n’existe plus.' }); return }
    res.setHeader('Content-Type', f.type || 'application/octet-stream')
    // A PDF opens in the dialog's iframe; a spreadsheet downloads.
    res.setHeader('Content-Disposition', `${/pdf/.test(f.type) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.nom)}`)
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.end(f.contenu)
  } catch (err) {
    repondre(res, err, 'reading Expe carrier tariff file')
  }
})

expeTransporteursRouter.get('/fiches/:id/transports', async (req: Request, res: Response) => {
  try {
    const id = idDe(req.params.id)
    if (!id) { res.status(404).json({ error: 'not found' }); return }
    res.json(await listerTransportsDuTransporteur(id))
  } catch (err) {
    repondre(res, err, 'listing Expe carrier transports')
  }
})

expeTransporteursRouter.post('/fiches/:id/factures', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    if (!id || !(await lireFicheExiste(id))) { res.status(404).json({ error: 'introuvable', message: 'Ce transporteur n’existe plus.' }); return }
    if (!(await recevoirFichier(req, res))) return
    // multer decodes the multipart filename as Latin-1; browsers send UTF-8.
    const nom = Buffer.from(req.file!.originalname ?? '', 'latin1').toString('utf8').trim() || 'facture.pdf'
    res.status(201).json(await deposerFacture(id, { nom, type: req.file!.mimetype, contenu: req.file!.buffer }, await auteur(req)))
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

expeTransporteursRouter.post('/factures/:id/transports', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const idenvoi = Number((req.body as { idenvoi?: unknown } | undefined)?.idenvoi)
    if (!id || !Number.isInteger(idenvoi) || idenvoi <= 0) { res.status(400).json({ error: 'validation', message: 'Transport invalide.' }); return }
    res.json(await ajouterTransport(id, idenvoi, await auteur(req), undefined, pourquoiDe(req.body)))
  } catch (err) {
    repondre(res, err, 'adding a transport to an Expe carrier invoice')
  }
})

expeTransporteursRouter.delete('/factures/lignes/:id', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    if (!id) { res.status(404).json({ error: 'not found' }); return }
    await retirerLigne(id, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'removing an Expe carrier invoice line')
  }
})

expeTransporteursRouter.put('/factures/lignes/:id/transport', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const r = lireRapprochement(req.body)
    if (!id || !r) { res.status(400).json({ error: 'validation', message: 'Rapprochement invalide (une raison ?).' }); return }
    await rapprocherLigne(id, r, await auteur(req), undefined, pourquoiDe(req.body))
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

expeTransporteursRouter.put('/factures/lignes/:id/decision', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const d = lireDecision(req.body)
    if (!id || !d) { res.status(400).json({ error: 'validation', message: 'Un écart dit ce qui ne va pas.' }); return }
    await deciderLigne(id, d, await auteur(req), undefined, pourquoiDe(req.body))
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'deciding an Expe carrier invoice line')
  }
})

/** Why a person changed Tricobot's proposal (optional, his lesson). */
const pourquoiDe = (body: unknown): string => {
  const p = (body as { pourquoi?: unknown } | null)?.pourquoi
  return typeof p === 'string' ? p.trim().slice(0, 1000) : ''
}

expeTransporteursRouter.post('/factures/:id/tricobot/valider', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    if (!id) { res.status(400).json({ error: 'validation', message: 'Facture invalide.' }); return }
    // An invoice he asked about: « Ai-je bien fait de te demander ? » (discernement).
    const b = (req.body ?? {}) as { avis?: { justifie?: unknown; pourquoi?: unknown } }
    const avis = b.avis && typeof b.avis.justifie === 'boolean'
      ? { justifie: b.avis.justifie, pourquoi: typeof b.avis.pourquoi === 'string' ? b.avis.pourquoi.slice(0, 1000) : '' }
      : null
    await validerVerification(id, await auteur(req), undefined, avis)
    res.json({ ok: true })
  } catch (err) {
    repondre(res, err, 'validating Tricobot on an Expe carrier invoice')
  }
})

// ── Clarifying an écart: the mail, its relances ─────────

/** The invoice to clarify, refused when it has no écart. */
async function aClarifier(req: Request, res: Response) {
  const id = idDe(req.params.id)
  const f = id ? await factureAClarifier(id) : null
  if (!f) { res.status(404).json({ error: 'not found' }); return null }
  if (f.statut !== 'ecart') { res.status(409).json({ error: 'pas_en_ecart', message: 'Cette facture n’a pas d’écart à clarifier.' }); return null }
  return f
}

expeTransporteursRouter.get('/factures/:id/clarification/email-defaults', async (req: Request, res: Response) => {
  try {
    const f = await aClarifier(req, res)
    if (!f) return
    if (f.fil) {
      res.json({
        recipients: { selected: f.fil.to.map((email) => ({ email, source: 'manual' })), suggestions: [] },
        cc: f.fil.cc, subject: reponse(f.fil.sujet), body: mailRelanceClarification(f.numero),
      })
      return
    }
    const fiche = (await listerFiches()).find((x) => x.id === f.idtransporteur)
    const m = mailClarification(f)
    res.json({ recipients: fiche ? destinatairesFacture(fiche) : { selected: [], suggestions: [] }, cc: [], subject: m.sujet, body: m.corps })
  } catch (err) {
    repondre(res, err, 'building an Expe invoice clarification mail')
  }
})

/** The request (its invoice's PDF attached), or a relance in its thread. */
expeTransporteursRouter.post('/factures/:id/clarification/email', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const parsed = emailBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const f = await aClarifier(req, res)
    if (!f) return
    const par = await auteur(req)
    if (f.fil) {
      const envoi = await envoyer(req, res, parsed.data, null, f.fil.message_id ? { inReplyTo: f.fil.message_id, threadId: f.fil.thread_id } : {})
      if (envoi === null) return
      await enregistrerClarification(f.id, {
        type: 'relance', canal: 'email', to: parsed.data.to, cc: parsed.data.cc ?? [], sujet: parsed.data.subject, message_id: envoi.id, thread_id: envoi.threadId,
      }, par)
      res.json({ ok: true })
      return
    }
    const fichier = await lireFichierFacture(f.id)
    const messageId = nouveauMessageId('expe-facture')
    const envoi = await envoyer(req, res, parsed.data,
      fichier ? { filename: fichier.nom || `facture-${f.numero}.pdf`, content: fichier.contenu, contentType: fichier.type || 'application/pdf' } : null,
      { messageId })
    if (envoi === null) return
    await enregistrerClarification(f.id, {
      type: 'demande', canal: 'email', to: parsed.data.to, cc: parsed.data.cc ?? [], sujet: parsed.data.subject, message_id: messageId, thread_id: envoi.threadId,
    }, par)
    res.status(201).json({ ok: true })
  } catch (err) {
    repondreEchecEnvoi(res, err)
  }
})

/** A relance by phone, noted (the carrier's time starts again). */
expeTransporteursRouter.post('/factures/:id/clarification/appel', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const note = z.object({ note: z.string().max(1000).default('') }).safeParse(req.body ?? {})
    if (!note.success) { res.status(400).json({ error: 'validation' }); return }
    const f = await aClarifier(req, res)
    if (!f) return
    if (!f.fil) { res.status(409).json({ error: 'pas_de_demande', message: 'Demandez d’abord la clarification par mail.' }); return }
    await enregistrerClarification(f.id, { type: 'relance', canal: 'telephone', note: note.data.note.trim() }, await auteur(req))
    res.status(201).json({ ok: true })
  } catch (err) {
    repondre(res, err, 'noting a call on an Expe invoice clarification')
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
