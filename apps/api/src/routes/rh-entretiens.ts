// RH › Entretiens: the individual interview campaigns (rules lib/rh-entretiens.ts,
// storage lib/rh-entretiens-store.ts). Mounted by routes/rh.ts on its own
// router, AFTER requireRh(): the console membership, then a RH screen of the
// console's rights (lib/rh-acces.ts); each campaign then needs RH › Entretiens
// of its company (Vincent 2026-12-09). Every write goes to rh.journal.
//
//   GET    /api/rh/entretiens?societe=etm|trm               the campaigns, newest first
//   POST   /api/rh/entretiens  { societe, titre, type, periode }
//   GET    /api/rh/entretiens/:id                           general part + participants
//   PUT    /api/rh/entretiens/:id  { titre, type, periode } frozen once a document is signed
//   DELETE /api/rh/entretiens/:id                           refused once a document is signed
//   POST   /api/rh/entretiens/:id/dupliquer  { societe, titre, type, periode }   copies the general points only
//   PUT    /api/rh/entretiens/:id/points  { points }        the general part
//   POST   /api/rh/entretiens/:id/participants  { idemploye }
//   DELETE /api/rh/entretiens/:id/participants/:pid         refused once signed
//   PUT    /api/rh/entretiens/:id/participants/:pid/points  { points }   the personal part
//   GET    /api/rh/entretiens/:id/participants/:pid/:partie.pdf          generale | personnelle
//   GET    /api/rh/entretiens/:id/documents.pdf             every participant's documents, to print once
//   POST   /api/rh/entretiens/:id/participants/:pid/signature  multipart  `donnees` { partie, dateEntretien } + `fichier`
//   POST   /api/rh/entretiens/:id/annexes                  multipart  `fichier` + `libelle`: an annex of the general part
//   POST   /api/rh/entretiens/:id/participants/:pid/annexes  multipart  the same, of that personal part
//   GET    /api/rh/entretiens/:id/annexes/:aid             the file
//   PUT    /api/rh/entretiens/:id/annexes/:aid  { libelle }
//   DELETE /api/rh/entretiens/:id/annexes/:aid
// Annexes (lib/rh-entretiens.ts): a PDF or a PNG / JPEG image, listed in GET
// /entretiens/:id (never the bytes), appended to the part's printed PDF and to
// documents.pdf, frozen with the part (409 partie_signee).
//
//   GET    /api/rh/employes/:id/entretiens                  the campaigns one employee takes part in
//   GET    /api/rh/employes/:id/entretiens/signatures/:eid/:pid   a signed scan
//
// The signed scan is an attachment of a Suivi event. The fiche's Entretiens tab
// reads it through its own route (2026-12-14: the Suivi's route answered 404 to
// someone with Entretiens and without Suivi), which serves the attachments of
// the interviews' events only, never another event of the Suivi.

import type { NextFunction, Request, RequestHandler, Response, Router } from 'express'
import React from 'react'
import { renderToBuffer } from '@react-pdf/renderer'
import { PDFDocument } from 'pdf-lib'
import { z } from 'zod'
import { journaliser, lirePiece, SOCIETES_RH } from '../lib/rh-store.js'
import { refuseRh } from '../lib/rh-acces.js'
import { afficheEnLigne } from '../lib/rh-documents.js'
import { annexeIllisible, joindreAnnexe } from '../lib/rh-entretiens-pdf.js'
import { aujourdhuiParis } from '../lib/rh-depart.js'
import {
  MAX_LIBELLE_ANNEXE,
  MAX_PERIODE,
  MAX_TITRE_ENTRETIEN,
  MESSAGES_REFUS_ENTRETIEN,
  PARTIES,
  TYPES_ENTRETIEN,
  annexeAcceptee,
  estConflit,
  libelleAnnexe,
  refusSignature,
  type PartieEntretien,
  type TypeEntretien,
} from '../lib/rh-entretiens.js'
import {
  EntretienRefuse,
  ajouterAnnexe,
  ajouterParticipant,
  contenusAnnexes,
  creerEntretien,
  idsEvenementsEntretien,
  ecrirePoints,
  lireAnnexe,
  lireEntretien,
  societeEntretien,
  listerEntretiens,
  listerEntretiensEmploye,
  modifierEntretien,
  renommerAnnexe,
  retirerParticipant,
  signerPartie,
  supprimerAnnexe,
  supprimerEntretien,
  type AnnexeEntretien,
  type EntretienDetail,
  type ParticipantEntretien,
} from '../lib/rh-entretiens-store.js'
import { EntretienPdf } from '../lib/pdf/EntretienPdf.js'

/** What routes/rh.ts lends: its error wrapper, its one-file upload and its file-name reader. */
export interface OutilsRh {
  h: (fn: (req: Request, res: Response) => Promise<void>) => RequestHandler
  recevoirFichier: (req: Request, res: Response, next: NextFunction) => void
  nomFichier: (f: Express.Multer.File) => string
}

const entier = (v: unknown) => {
  const n = Number(v)
  return Number.isInteger(n) && n > 0 ? n : null
}

const TYPES = TYPES_ENTRETIEN.map((t) => t.cle) as [TypeEntretien, ...TypeEntretien[]]
const ChampsSchema = z.object({
  titre: z.string().trim().min(1).max(MAX_TITRE_ENTRETIEN),
  type: z.enum(TYPES),
  periode: z.string().trim().max(MAX_PERIODE).default(''),
})
const CreationSchema = ChampsSchema.extend({ societe: z.enum(SOCIETES_RH) })
// Lengths are judged by the rules (refusPoints), which answer in French.
const PointsSchema = z.object({ points: z.array(z.object({ titre: z.string(), texte: z.string() })).max(200) })
const ParticipantSchema = z.object({ idemploye: z.number().int().positive() })
const SignatureSchema = z.object({
  partie: z.enum(PARTIES.map((p) => p.cle) as [PartieEntretien, ...PartieEntretien[]]),
  dateEntretien: z.string(),
})

function repondreRefus(res: Response, err: unknown): void {
  if (!(err instanceof EntretienRefuse)) throw err
  if (err.code === 'introuvable') {
    res.status(404).json({ error: 'Not found' })
    return
  }
  res.status(estConflit(err.code) ? 409 : 400).json({ error: err.code, message: MESSAGES_REFUS_ENTRETIEN[err.code] })
}

const nomDe = (p: ParticipantEntretien) => [p.prenom, p.nom].filter(Boolean).join(' ')

type Contenus = Map<number, { typeMime: string; contenu: Buffer }>

/** One part of one participant as printed: the document, then its annexes. */
async function rendrePartie(
  e: EntretienDetail,
  p: ParticipantEntretien,
  partie: PartieEntretien,
  contenus: Contenus,
): Promise<PDFDocument> {
  const annexes: AnnexeEntretien[] = partie === 'generale' ? e.annexes : p.annexes
  const out = await PDFDocument.load(await rendre(e, p, partie, annexes))
  for (const a of annexes) {
    const c = contenus.get(a.id)
    if (c) await joindreAnnexe(out, c)
  }
  return out
}

async function rendre(e: EntretienDetail, p: ParticipantEntretien, partie: PartieEntretien, annexes: AnnexeEntretien[]): Promise<Buffer> {
  return renderToBuffer(
    React.createElement(EntretienPdf, {
      data: {
        societe: e.societe,
        titre: e.titre,
        type: e.type,
        periode: e.periode,
        partie,
        employe: { nom: nomDe(p), poste: p.poste },
        points: partie === 'generale' ? e.points : p.points,
        annexes: annexes.map((a) => a.libelle),
      },
    }) as unknown as React.ReactElement<import('@react-pdf/renderer').DocumentProps>,
  )
}

/** A stored file as it was loaded: shown inline when a browser renders its type safely, downloaded otherwise. */
function envoyerFichier(res: Response, f: { nom: string; typeMime: string; contenu: Buffer }): void {
  const inline = afficheEnLigne(f.typeMime)
  res.setHeader('Content-Type', inline ? f.typeMime : 'application/octet-stream')
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.nom)}`)
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.removeHeader('X-Frame-Options')
  res.removeHeader('Content-Security-Policy')
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  res.end(f.contenu)
}

function envoyerPdf(res: Response, buf: Buffer | Uint8Array, nom: string): void {
  const slug = nom.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', `inline; filename="${slug || 'entretien'}.pdf"`)
  res.setHeader('Cache-Control', 'private, no-store')
  res.removeHeader('X-Frame-Options')
  res.removeHeader('Content-Security-Policy')
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  res.end(Buffer.from(buf))
}

export function monterEntretiens(router: Router, { h, recevoirFichier, nomFichier }: OutilsRh): void {
  // A campaign and everything under it: RH › Entretiens of its company
  // (Vincent 2026-12-09, lib/rh-acces.ts). An unknown one answers 404 as before.
  router.use('/entretiens/:id', (req, res, next) => {
    const id = entier(req.params.id)
    if (!id) { next(); return }
    societeEntretien(id).then((societe) => {
      if (!societe) { next(); return }
      if (refuseRh(req, res, societe, 'entretiens')) return
      next()
    }).catch(next)
  })

  // The companies opened only.
  router.get('/entretiens', h(async (req, res) => {
    const societe = SOCIETES_RH.find((s) => s === req.query.societe)
    if (societe && refuseRh(req, res, societe, 'entretiens')) return
    const ouvre = req.rhOuvre!
    res.json((await listerEntretiens(societe)).filter((e) => ouvre(e.societe, 'entretiens')))
  }))

  // The campaigns one employee takes part in: the fiche's « Entretiens » card,
  // where the signed paper is filed (the signature route below is unchanged).
  router.get('/employes/:id/entretiens', h(async (req, res) => {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    res.json(await listerEntretiensEmploye(id))
  }))

  // A signed scan, read from the fiche's Entretiens tab (the guard of
  // /employes/:id in routes/rh.ts asks for that tab on this path).
  router.get('/employes/:id/entretiens/signatures/:eid/:pid', h(async (req, res) => {
    const id = entier(req.params.id)
    const eid = entier(req.params.eid)
    const pid = entier(req.params.pid)
    const sienne = id && eid && pid ? (await idsEvenementsEntretien(id)).has(eid) : false
    const piece = sienne ? await lirePiece(id!, eid!, pid!) : null
    if (!piece) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    await journaliser(req.personneRh!.cle, 'consultation_piece', `${id}:${eid}:${pid}`)
    envoyerFichier(res, piece)
  }))

  router.post('/entretiens', h(async (req, res) => {
    const parsed = CreationSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues })
      return
    }
    const { societe, ...champs } = parsed.data
    if (refuseRh(req, res, societe, 'entretiens')) return
    const id = await creerEntretien(societe, champs, [], req.personneRh!.label, aujourdhuiParis())
    await journaliser(req.personneRh!.cle, 'creation_entretien', `${id}:${societe}`)
    res.status(201).json({ id })
  }))

  router.get('/entretiens/:id', h(async (req, res) => {
    const id = entier(req.params.id)
    const e = id ? await lireEntretien(id, aujourdhuiParis()) : null
    if (!e) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    res.json(e)
  }))

  router.put('/entretiens/:id', h(async (req, res) => {
    const id = entier(req.params.id)
    const parsed = ChampsSchema.safeParse(req.body)
    if (!id || !parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
      return
    }
    try {
      await modifierEntretien(id, parsed.data, req.personneRh!.label)
      await journaliser(req.personneRh!.cle, 'modification_entretien', String(id))
      res.json({ ok: true })
    } catch (err) {
      repondreRefus(res, err)
    }
  }))

  router.delete('/entretiens/:id', h(async (req, res) => {
    const id = entier(req.params.id)
    if (!id) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    try {
      await supprimerEntretien(id)
      await journaliser(req.personneRh!.cle, 'suppression_entretien', String(id))
      res.json({ ok: true })
    } catch (err) {
      repondreRefus(res, err)
    }
  }))

  // The next round starts here: a new campaign with the general points of an
  // existing one. Personal points are never copied.
  router.post('/entretiens/:id/dupliquer', h(async (req, res) => {
    const id = entier(req.params.id)
    const parsed = CreationSchema.safeParse(req.body)
    if (!id || !parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
      return
    }
    if (refuseRh(req, res, parsed.data.societe, 'entretiens')) return
    const aujourdhui = aujourdhuiParis()
    const source = await lireEntretien(id, aujourdhui)
    if (!source) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    const { societe, ...champs } = parsed.data
    try {
      const copie = await creerEntretien(societe, champs, source.points, req.personneRh!.label, aujourdhui)
      await journaliser(req.personneRh!.cle, 'duplication_entretien', `${id} -> ${copie}:${societe}`)
      res.status(201).json({ id: copie })
    } catch (err) {
      repondreRefus(res, err)
    }
  }))

  const ecrire = (personnelle: boolean) => h(async (req, res) => {
    const id = entier(req.params.id)
    const pid = personnelle ? entier(req.params.pid) : null
    const parsed = PointsSchema.safeParse(req.body)
    if (!id || (personnelle && !pid) || !parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
      return
    }
    try {
      const n = await ecrirePoints(id, pid, parsed.data.points, req.personneRh!.label)
      await journaliser(req.personneRh!.cle, 'points_entretien', `${id}:${pid ?? 'generale'}:${n} points`)
      res.json({ ok: true })
    } catch (err) {
      repondreRefus(res, err)
    }
  })
  router.put('/entretiens/:id/points', ecrire(false))
  router.put('/entretiens/:id/participants/:pid/points', ecrire(true))

  router.post('/entretiens/:id/participants', h(async (req, res) => {
    const id = entier(req.params.id)
    const parsed = ParticipantSchema.safeParse(req.body)
    if (!id || !parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
      return
    }
    try {
      const pid = await ajouterParticipant(id, parsed.data.idemploye)
      await journaliser(req.personneRh!.cle, 'ajout_participant', `${id}:${pid}:employe ${parsed.data.idemploye}`)
      res.status(201).json({ id: pid })
    } catch (err) {
      repondreRefus(res, err)
    }
  }))

  router.delete('/entretiens/:id/participants/:pid', h(async (req, res) => {
    const id = entier(req.params.id)
    const pid = entier(req.params.pid)
    if (!id || !pid) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    try {
      const idemploye = await retirerParticipant(id, pid)
      await journaliser(req.personneRh!.cle, 'retrait_participant', `${id}:${pid}:employe ${idemploye}`)
      res.json({ ok: true })
    } catch (err) {
      repondreRefus(res, err)
    }
  }))

  // Every participant's documents in one file, in the list's order, each
  // rendered on its own (its own page numbers) then joined: he prints once.
  router.get('/entretiens/:id/documents.pdf', h(async (req, res) => {
    const id = entier(req.params.id)
    const e = id ? await lireEntretien(id, aujourdhuiParis()) : null
    if (!e) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    const out = await PDFDocument.create()
    const contenus = await contenusAnnexes(e.id)
    for (const p of e.participants) {
      for (const partie of PARTIES) {
        // A part without a point is not printed.
        if ((partie.cle === 'generale' ? e.points : p.points).length === 0) continue
        const src = await rendrePartie(e, p, partie.cle, contenus)
        for (const page of await out.copyPages(src, src.getPageIndices())) out.addPage(page)
      }
    }
    if (out.getPageCount() === 0) {
      res.status(409).json({ error: 'partie_vide', message: 'Cet entretien n’a encore aucun point à imprimer.' })
      return
    }
    await journaliser(req.personneRh!.cle, 'impression_entretien', `${e.id}:tous`)
    envoyerPdf(res, await out.save(), `${e.titre} ${e.periode}`)
  }))

  router.get('/entretiens/:id/participants/:pid/:partie.pdf', h(async (req, res) => {
    const id = entier(req.params.id)
    const pid = entier(req.params.pid)
    const partie = PARTIES.find((x) => x.cle === req.params.partie)?.cle
    const e = id && pid && partie ? await lireEntretien(id, aujourdhuiParis()) : null
    const p = e?.participants.find((x) => x.id === pid)
    if (!e || !p || !partie) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    if ((partie === 'generale' ? e.points : p.points).length === 0) {
      res.status(409).json({ error: 'partie_vide', message: MESSAGES_REFUS_ENTRETIEN.partie_vide })
      return
    }
    await journaliser(req.personneRh!.cle, 'impression_entretien', `${e.id}:${p.id}:${partie}`)
    const doc = await rendrePartie(e, p, partie, await contenusAnnexes(e.id))
    envoyerPdf(res, await doc.save(), `${e.titre} ${e.periode} ${partie} ${nomDe(p)}`)
  }))

  // The signed scan goes to the employee's Suivi, through the Suivi's writer.
  router.post('/entretiens/:id/participants/:pid/signature', recevoirFichier, h(async (req, res) => {
    const id = entier(req.params.id)
    const pid = entier(req.params.pid)
    let brut: unknown
    try { brut = JSON.parse(String(req.body?.donnees ?? '')) } catch { brut = null }
    const parsed = SignatureSchema.safeParse(brut)
    if (!id || !pid || !parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
      return
    }
    const aujourdhui = aujourdhuiParis()
    const e = await lireEntretien(id, aujourdhui)
    const p = e?.participants.find((x) => x.id === pid)
    if (!e || !p) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    const { partie, dateEntretien } = parsed.data
    const refus = refusSignature({
      statut: p[partie].statut,
      dateEntretien,
      aujourdhui,
      fichier: req.file ? { typeMime: req.file.mimetype, taille: req.file.buffer.length } : null,
    })
    if (refus) {
      res.status(400).json({ error: refus, message: MESSAGES_REFUS_ENTRETIEN[refus] })
      return
    }
    try {
      const r = await signerPartie(id, pid, partie, dateEntretien, {
        nom: nomFichier(req.file!).slice(0, 200),
        typeMime: req.file!.mimetype,
        contenu: req.file!.buffer,
      }, req.personneRh!.label)
      // The Suivi's own journal line first: an entry was added to it.
      await journaliser(req.personneRh!.cle, 'ajout_evenement', `${r.idemploye}:${r.idevenement}:${r.hash}`)
      await journaliser(
        req.personneRh!.cle,
        r.remplace === null ? 'signature_entretien' : 'remplacement_signature_entretien',
        `${id}:${pid}:${partie}:evenement ${r.idevenement}${r.remplace === null ? '' : ` remplace ${r.remplace}`}`,
      )
      res.status(201).json({ idevenement: r.idevenement })
    } catch (err) {
      repondreRefus(res, err)
    }
  }))

  // ── Annexes ──

  const ajouter = (personnelle: boolean) => h(async (req, res) => {
    const id = entier(req.params.id)
    const pid = personnelle ? entier(req.params.pid) : null
    if (!id || (personnelle && !pid)) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    const f = req.file
    if (!f || f.buffer.length === 0) {
      res.status(400).json({ error: 'fichier_manquant', message: MESSAGES_REFUS_ENTRETIEN.fichier_manquant })
      return
    }
    const typeMime = f.mimetype || 'application/octet-stream'
    if (!annexeAcceptee(typeMime)) {
      res.status(400).json({ error: 'annexe_refusee', message: MESSAGES_REFUS_ENTRETIEN.annexe_refusee })
      return
    }
    if (await annexeIllisible(typeMime, f.buffer)) {
      res.status(400).json({ error: 'annexe_illisible', message: MESSAGES_REFUS_ENTRETIEN.annexe_illisible })
      return
    }
    const nom = nomFichier(f).slice(0, 200)
    try {
      const a = await ajouterAnnexe(id, pid, {
        libelle: libelleAnnexe(typeof req.body?.libelle === 'string' ? req.body.libelle : '', nom),
        nomFichier: nom,
        typeMime,
        contenu: f.buffer,
      }, req.personneRh!.label)
      await journaliser(req.personneRh!.cle, 'ajout_annexe_entretien', `${id}:${pid ?? 'generale'}:${a.id}:${a.sha256}`)
      res.status(201).json(a)
    } catch (err) {
      repondreRefus(res, err)
    }
  })
  router.post('/entretiens/:id/annexes', recevoirFichier, ajouter(false))
  router.post('/entretiens/:id/participants/:pid/annexes', recevoirFichier, ajouter(true))

  router.get('/entretiens/:id/annexes/:aid', h(async (req, res) => {
    const id = entier(req.params.id)
    const aid = entier(req.params.aid)
    const a = id && aid ? await lireAnnexe(id, aid) : null
    if (!a) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    await journaliser(req.personneRh!.cle, 'consultation_annexe_entretien', `${id}:${aid}`)
    envoyerFichier(res, { nom: a.nomFichier, typeMime: a.typeMime, contenu: a.contenu })
  }))

  const LibelleSchema = z.object({ libelle: z.string().trim().min(1).max(MAX_LIBELLE_ANNEXE) })

  router.put('/entretiens/:id/annexes/:aid', h(async (req, res) => {
    const id = entier(req.params.id)
    const aid = entier(req.params.aid)
    const parsed = LibelleSchema.safeParse(req.body)
    if (!id || !aid || !parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.success ? undefined : parsed.error.issues })
      return
    }
    try {
      await renommerAnnexe(id, aid, parsed.data.libelle, req.personneRh!.label)
      await journaliser(req.personneRh!.cle, 'renommage_annexe_entretien', `${id}:${aid}`)
      res.json({ ok: true })
    } catch (err) {
      repondreRefus(res, err)
    }
  }))

  router.delete('/entretiens/:id/annexes/:aid', h(async (req, res) => {
    const id = entier(req.params.id)
    const aid = entier(req.params.aid)
    if (!id || !aid) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    try {
      const a = await supprimerAnnexe(id, aid, req.personneRh!.label)
      await journaliser(req.personneRh!.cle, 'suppression_annexe_entretien', `${id}:${a.idparticipant ?? 'generale'}:${aid}`)
      res.json({ ok: true })
    } catch (err) {
      repondreRefus(res, err)
    }
  }))
}
