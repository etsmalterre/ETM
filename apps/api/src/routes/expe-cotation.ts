// Expe: « Demander des prix », the offers, the relances (Vincent 2026-12-01,
// lib/expe-cotation.ts), mounted in routes/expe.ts behind exigerExpe(). Every
// write and every mail needs Expe's key `edit_transports`.
//
//   GET    /envois/:id/cotation/defaults        the carriers to offer (those of
//                                               the last round to this address
//                                               ticked), the subject and body
//   GET    /envois/:id/cotation/pdf?idtransporteur=N
//                                               the price request sheet
//   POST   /envois/:id/cotations                one mail a carrier, each a
//                                               request (partial failures said)
//   PUT    /envois/:id/cotations/:idc           { sans_solution }
//   POST   /envois/:id/cotations/:idc/offres    an answer typed from its mail
//   DELETE /envois/:id/offres/:ido              an offer typed by mistake
//   POST   /envois/:id/retenue                  { idoffre | null }: keep an
//                                               offer (carrier, price, dates)
//   POST   /envois/:id/relances                 a relance by phone
//   GET    /envois/:id/relance/email-defaults?objet=&idcotation=
//   POST   /envois/:id/relance/email?objet=&idcotation=
//                                               a relance by mail, in the
//                                               thread it chases

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import {
  ajouterOffre, derniereConsultation, enregistrerCotation, enregistrerRelance, filCotation, lireOffre, lireRelance,
  marquerSansSolution, supprimerOffre, type ObjetRelance,
} from '../lib/expe-cotation.js'
import { retenirOffre, type Transport } from '../lib/expe-transport.js'
import { destinatairesCotation, listerFiches } from '../lib/expe-transporteurs.js'
import { nouveauMessageId } from '../lib/gmail.js'
import { mpsPg } from '../lib/mps-pg.js'
import { nomUtilisateur } from '../lib/stock-fini-mesures.js'
import { corpsAvecConsigne } from '../lib/consigne-livraison.js'
import {
  auteur, chargerTransport, dateCourte, demandePdf, donneesDemande, emailBody, envoyer, envoyerPdf, idDe, kg, libelleContenu,
  libelleDocuments, peutModifier, pluriel, repondreEchecEnvoi, repondreErreur, reponse,
} from './expe-transport.js'

export const expeCotationRouter: RouterType = Router()

/** « 1 050 kg en 3 racks gerbés (2 places au sol) », or the goods alone
 *  before the racks are counted. */
function charge(t: Transport): string {
  const poids = kg(t.poids_pese ?? t.poids_brut ?? t.poids)
  if (!t.nb_racks) return `${poids} kg de marchandises (${libelleContenu(t)}), racks à préciser`
  return `${poids} kg en ${pluriel(t.nb_racks, 'rack')}${t.nb_racks > 1 ? ' gerbés' : ''} (${pluriel(t.places_sol ?? 1, 'place')} au sol)`
}

const ligneAdresse = (a: Transport['enlevement'] | Transport['destination']) =>
  a ? [a.nom, [a.cp, a.ville].filter(Boolean).join(' ')].map((s) => (s ?? '').trim()).filter(Boolean).join(', ') : ''

/** The request as Laetitia wrote it: « il me faudrait une cotation et un
 *  délai pour ceci », the pickup, the load, the delivery. */
function corpsCotation(t: Transport): string {
  return corpsAvecConsigne([
    'Bonjour,',
    `Pourriez-vous nous donner votre prix et votre délai pour ce transport :`,
    `- Enlèvement : ${ligneAdresse(t.enlevement) || t.lieu.nom}${t.enlevement_prevu ? `, à partir du ${dateCourte(t.enlevement_prevu)}` : ''}`,
    `- ${charge(t)}`,
    `- Livraison : ${ligneAdresse(t.destination) || t.destinataire}`,
  ], t.consigne_livraison, [
    'Le détail est dans la demande ci-jointe. Ce n’est pas encore une commande : nous vous confirmerons l’enlèvement.',
    'Merci d’avance,',
    'Cordialement,',
  ])
}

expeCotationRouter.get('/envois/:id/cotation/defaults', async (req: Request, res: Response) => {
  try {
    const t = await chargerTransport(req, res)
    if (!t) return
    const [fiches, derniers] = await Promise.all([listerFiches(), derniereConsultation(t.idadresse)])
    const coches = new Set(derniers)
    const deja = new Set(t.cotations.map((c) => c.idtransporteur))
    const transporteurs = fiches
      .filter((f) => f.visible || coches.has(f.id))
      .map((f) => ({ id: f.id, nom: f.nom, ...destinatairesCotation(f), coche: coches.has(f.id) && !deja.has(f.id), deja_demande: deja.has(f.id) }))
    res.json({
      transporteurs,
      subject: `Demande de cotation N°${t.idenvoi} - ETS Malterre`,
      body: corpsCotation(t),
    })
  } catch (err) {
    repondreErreur(res, err, 'building Expe price request defaults')
  }
})

expeCotationRouter.get('/envois/:id/cotation/pdf', async (req: Request, res: Response) => {
  try {
    const t = await chargerTransport(req, res)
    if (!t) return
    const id = idDe(String(req.query.idtransporteur ?? ''))
    const nom = id ? (await listerFiches()).find((f) => f.id === id)?.nom : undefined
    const data = donneesDemande(t, await nomUtilisateur(req.userId as number), 'cotation', nom ?? '')
    if (!data) { res.status(409).json({ error: 'lieu_inconnu', message: 'On ne sait pas d’où part ce transport.' }); return }
    envoyerPdf(res, await demandePdf(data), `demande-cotation-${t.idenvoi}.pdf`)
  } catch (err) {
    repondreErreur(res, err, 'rendering Expe price request PDF')
  }
})

const corpsCotations = emailBody.omit({ to: true, cc: true, bcc: true }).extend({
  envois: z.array(z.object({
    idtransporteur: z.number().int().positive(),
    to: z.array(z.string().email()).min(1),
    cc: z.array(z.string().email()).optional(),
  })).min(1).max(30),
})

/** « Bonjour, » becomes « Bonjour Cédric, » when the mail goes to one person
 *  whose first name the carrier's sheet knows (she writes it so). */
function salutation(body: string, prenom: string): string {
  return prenom ? body.replace(/^Bonjour,/, `Bonjour ${prenom},`) : body
}

expeCotationRouter.post('/envois/:id/cotations', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const parsed = corpsCotations.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const t = await chargerTransport(req, res)
    if (!t) return
    const fiches = await listerFiches()
    const nomExpediteur = await nomUtilisateur(req.userId as number)
    const par = await auteur(req)
    const resultats: { idtransporteur: number; transporteur: string; ok: boolean; message?: string }[] = []
    for (const e of parsed.data.envois) {
      const fiche = fiches.find((f) => f.id === e.idtransporteur)
      const nom = fiche?.nom ?? `Transporteur ${e.idtransporteur}`
      try {
        if (!fiche) throw new Error('Ce transporteur n’existe plus.')
        const data = donneesDemande(t, nomExpediteur, 'cotation', nom)
        if (!data) throw new Error('On ne sait pas d’où part ce transport.')
        const seul = e.to.length === 1 ? fiche.contacts.find((c) => c.mail.trim().toLowerCase() === e.to[0].toLowerCase()) : undefined
        const mail = { ...parsed.data, to: e.to, cc: e.cc, body: salutation(parsed.data.body, seul?.prenom.trim() ?? '') }
        const messageId = nouveauMessageId('expe-cotation')
        // A 400 written by envoyer (no sender address) is the same for every carrier: stop there.
        const envoi = await envoyer(req, res, mail, {
          filename: `demande-cotation-${t.idenvoi}.pdf`, content: await demandePdf(data), contentType: 'application/pdf',
        }, { messageId })
        if (envoi === null) return
        await enregistrerCotation(t.idenvoi, {
          idtransporteur: fiche.id, transporteur: nom, idadresse: t.idadresse, to: e.to, cc: e.cc ?? [],
          sujet: parsed.data.subject, message_id: messageId, thread_id: envoi.threadId,
        }, par)
        resultats.push({ idtransporteur: e.idtransporteur, transporteur: nom, ok: true })
      } catch (err) {
        console.error(`Error sending Expe price request to carrier ${e.idtransporteur}:`, err)
        resultats.push({ idtransporteur: e.idtransporteur, transporteur: nom, ok: false, message: err instanceof Error ? err.message : 'Envoi impossible' })
      }
    }
    const echecs = resultats.filter((r) => !r.ok)
    if (echecs.length === resultats.length) {
      res.status(500).json({ error: 'send_failed', message: `Aucune demande n’est partie : ${echecs.map((r) => `${r.transporteur} (${r.message})`).join(', ')}`, resultats })
      return
    }
    res.status(201).json({ ok: echecs.length === 0, resultats })
  } catch (err) {
    repondreEchecEnvoi(res, err)
  }
})

expeCotationRouter.put('/envois/:id/cotations/:idc', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const idc = idDe(req.params.idc)
    const p = z.object({ sans_solution: z.boolean() }).safeParse(req.body)
    if (!id || !idc || !p.success) { res.status(400).json({ error: 'validation' }); return }
    await marquerSansSolution(id, idc, p.data.sans_solution, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondreErreur(res, err, 'updating Expe price request')
  }
})

expeCotationRouter.post('/envois/:id/cotations/:idc/offres', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const idc = idDe(req.params.idc)
    const offre = lireOffre(req.body)
    if (!id || !idc || !offre) { res.status(400).json({ error: 'validation', message: 'Saisissez au moins un prix, une date ou un commentaire.' }); return }
    res.status(201).json({ id: await ajouterOffre(id, idc, offre, await auteur(req)) })
  } catch (err) {
    repondreErreur(res, err, 'adding Expe offer')
  }
})

expeCotationRouter.delete('/envois/:id/offres/:ido', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const ido = idDe(req.params.ido)
    if (!id || !ido) { res.status(400).json({ error: 'validation' }); return }
    await supprimerOffre(id, ido, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondreErreur(res, err, 'removing Expe offer')
  }
})

expeCotationRouter.post('/envois/:id/retenue', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const p = z.object({ idoffre: z.number().int().positive().nullable() }).safeParse(req.body)
    if (!id || !p.success) { res.status(400).json({ error: 'validation' }); return }
    await retenirOffre(id, p.data.idoffre, await auteur(req))
    res.json({ ok: true })
  } catch (err) {
    repondreErreur(res, err, 'keeping Expe offer')
  }
})

expeCotationRouter.post('/envois/:id/relances', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const id = idDe(req.params.id)
    const r = lireRelance(req.body)
    if (!id || !r) { res.status(400).json({ error: 'validation', message: 'Relance invalide.' }); return }
    await enregistrerRelance(id, { ...r, canal: 'telephone' }, null, await auteur(req))
    res.status(201).json({ ok: true })
  } catch (err) {
    repondreErreur(res, err, 'recording Expe relance')
  }
})

// ── A relance by mail, in the thread it chases ───────────

interface FilRelance {
  to: string[]
  cc: string[]
  sujet: string
  /** The Message-ID answered, '' when unknown (a request sent before Expe stamped one). */
  message_id: string
  thread_id: string | null
}

function lireObjet(req: Request): { objet: ObjetRelance; idcotation: number | null } | null {
  const r = lireRelance({
    objet: req.query.objet,
    idcotation: req.query.idcotation ? Number(req.query.idcotation) : null,
  })
  return r ? { objet: r.objet, idcotation: r.idcotation } : null
}

/** The mail a relance answers: the price request, else the pickup request. */
async function filARelancer(t: Transport, objet: ObjetRelance, idcotation: number | null): Promise<FilRelance | null> {
  if (objet === 'cotation' && idcotation) {
    const c = await filCotation(t.idenvoi, idcotation)
    return c ? { to: c.to, cc: c.cc, sujet: c.sujet, message_id: c.message_id, thread_id: c.thread_id } : null
  }
  // A request declared by hand (someone else asked the carrier) has no mail
  // to answer.
  const [d] = await mpsPg()<{ detail: Record<string, unknown> | null }[]>`
    SELECT detail FROM envoi_evenement
     WHERE idenvoi = ${t.idenvoi} AND type = 'enlevement_demande' AND annule_le IS NULL
       AND detail->>'sans_mail' IS DISTINCT FROM 'true'
     ORDER BY cree_le DESC LIMIT 1`
  if (!d?.detail) return null
  const liste = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(Boolean) : [])
  return {
    to: liste(d.detail.to), cc: liste(d.detail.cc),
    sujet: String(d.detail.sujet ?? `Demande d'enlèvement N°${t.idenvoi} - ETS Malterre`),
    message_id: String(d.detail.rfc_message_id ?? ''), thread_id: d.detail.thread_id ? String(d.detail.thread_id) : null,
  }
}

function corpsRelance(t: Transport, objet: ObjetRelance): string {
  const docs = libelleDocuments(t.documents)
  if (objet === 'cotation') {
    return 'Bonjour,\n\nAvez-vous pu regarder notre demande de prix ci-dessous ? Merci de nous indiquer votre tarif et votre délai.\n\nCordialement,'
  }
  if (objet === 'enlevement') {
    return `Bonjour,\n\nL’enlèvement de notre transport N°${t.idenvoi} (${docs}) était prévu le ${dateCourte(t.enlevement_prevu)}. ` +
      'Pouvez-vous nous dire où il en est ?\n\nCordialement,'
  }
  return `Bonjour,\n\nLa livraison de notre transport N°${t.idenvoi} chez ${t.destination?.nom || t.destinataire} était annoncée au plus tard le ` +
    `${dateCourte(t.livraison_prevue)}. Pouvez-vous nous confirmer qu’elle est faite${t.numero_suivi ? ` (suivi ${t.numero_suivi})` : ''} ?\n\nCordialement,`
}

expeCotationRouter.get('/envois/:id/relance/email-defaults', async (req: Request, res: Response) => {
  try {
    const t = await chargerTransport(req, res)
    if (!t) return
    const o = lireObjet(req)
    if (!o) { res.status(400).json({ error: 'validation' }); return }
    const fil = await filARelancer(t, o.objet, o.idcotation)
    res.json({
      recipients: { selected: (fil?.to ?? []).map((email) => ({ email, source: 'manual' })), suggestions: [] },
      cc: fil?.cc ?? [],
      subject: fil ? reponse(fil.sujet) : `Transport N°${t.idenvoi} - ETS Malterre`,
      body: corpsRelance(t, o.objet),
    })
  } catch (err) {
    repondreErreur(res, err, 'building Expe relance email defaults')
  }
})

expeCotationRouter.post('/envois/:id/relance/email', async (req: Request, res: Response) => {
  try {
    if (!(await peutModifier(req, res))) return
    const parsed = emailBody.safeParse(req.body)
    const o = lireObjet(req)
    if (!parsed.success || !o) { res.status(400).json({ error: 'Validation failed' }); return }
    const t = await chargerTransport(req, res)
    if (!t) return
    const fil = await filARelancer(t, o.objet, o.idcotation)
    const envoi = await envoyer(req, res, parsed.data, null, fil?.message_id ? { inReplyTo: fil.message_id, threadId: fil.thread_id } : {})
    if (envoi === null) return
    await enregistrerRelance(t.idenvoi, { ...o, canal: 'email', note: '' }, {
      to: parsed.data.to, cc: parsed.data.cc ?? [], message_id: envoi.id,
    }, await auteur(req))
    res.json({ ok: true, messageId: envoi.id })
  } catch (err) {
    repondreEchecEnvoi(res, err)
  }
})
