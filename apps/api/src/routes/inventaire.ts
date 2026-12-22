// Console Administration › Inventaire: the yearly stock inventory of ETS
// Malterre (2026-12-05). Mounted on /api/inventaire behind `exigerConsole()`:
// reading = membership of the console, every write = the action key
// `arreter_inventaire` of ETM's store.
//
//   GET    /                      the arrêtés, newest first
//   GET    /apercu[?date=]        the stock as it is now, valued (ages from
//                                 `date`, today by default)
//   GET    /apercu/:type/lignes   its lines, in print order
//   GET    /:id                   one arrêté
//   GET    /:id/:type/lignes      its frozen lines ([] for a WinDev one)
//   POST   /            { date }  arrête: lines frozen, 3 PDFs, compta rows;
//                                 ONE per year (409)
//   POST   /:id/regenerer         the same inventory from the stock as it is
//                                 now, same date, same id
//   DELETE /:id                   an open console arrêté only
//   GET    /:id/problemes         its lines to check ([] once locked)
//   PUT    /:id/problemes/:cle/verifie     « vérifié », who and when
//   DELETE /:id/problemes/:cle/verifie     taken back
//   GET    /:id/document/:doc     doc = fil | tm | fini | escrime: ONE PDF (a WinDev
//                                 closing's two tombé de métier prints come
//                                 one after the other). No file extension in
//                                 an /api path: the prod nginx would 404 it
//
// An inventory is LOCKED once its year is over (and WinDev's always are): no
// delete, no regeneration, no verification change, 409 each.
// Figures by five états, documents by four (lib/inventaire.ts). The console
// screen shows the documents only since 2026-12-05; the aperçu and the line
// routes stay (the guard and a later detail view read them).
//
// Errors are `{ error: '<French sentence>' }`: the screen shows it as is.
// Rules: lib/inventaire.ts; storage: lib/inventaire-arrete.ts; the valuation:
// lib/valorisation-stock.ts.

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { isEffectiveAdmin } from '../lib/auth.js'
import { userHasPermission } from '../lib/permissions.js'
import { aujourdhuiParis } from '../lib/rh-depart.js'
import {
  estDocInventaire, estTypeInventaire, refusDateArrete, versLigneInventaire, type TypeInventaire,
} from '../lib/inventaire.js'
import {
  ArreteExistant, apercu, arreter, documentInventaire, lignesInventaire, lireInventaire, listerInventaires,
  marquerVerifie, problemesInventaire, regenerer, supprimerInventaire, type Refus,
} from '../lib/inventaire-arrete.js'
import { MfprodInjoignable } from '../lib/inventaire-escrime.js'
import { auteur } from './agents-ia.js'

export const inventaireRouter: RouterType = Router()

const INTROUVABLE = 'Inventaire introuvable.'

const MFPROD = 'MFProd ne répond pas : son stock escrime fait partie de l’inventaire. Réessayez dans un instant.'

/** 503 sent, true, when the stock could not be read because of MFProd. */
function sansMfprod(res: Response, err: unknown): boolean {
  if (!(err instanceof MfprodInjoignable)) return false
  res.status(503).json({ error: MFPROD })
  return true
}

function echec(res: Response, err: unknown, quoi: string): void {
  console.error(`inventaire: ${quoi}`, err)
  if (sansMfprod(res, err)) return
  res.status(500).json({ error: 'L’inventaire n’a pas pu être lu. Réessayez dans un instant.' })
}

/** The `:id` of an arrêté, or null after a 404. */
function idDe(req: Request, res: Response): number | null {
  const id = Number(req.params.id)
  if (!/^\d+$/.test(String(req.params.id)) || !Number.isSafeInteger(id) || id <= 0) {
    res.status(404).json({ error: INTROUVABLE })
    return null
  }
  return id
}

/** Why an inventory does not change, per gesture: 404 or 409 sent, true when
 *  `issue` was a refusal. */
function refuse(res: Response, issue: unknown, geste: 'supprimer' | 'regenerer' | 'verifier'): issue is Refus {
  if (issue === 'introuvable') {
    res.status(404).json({ error: INTROUVABLE })
    return true
  }
  if (issue === 'windev') {
    res.status(409).json({
      error: geste === 'supprimer'
        ? 'Un inventaire arrêté par WinDev fait partie de l’archive : il ne se supprime pas.'
        : geste === 'regenerer'
          ? 'Un inventaire arrêté par WinDev fait partie de l’archive : il ne se régénère pas.'
          : 'Un inventaire arrêté par WinDev fait partie de l’archive : ses lignes ne se vérifient pas.',
    })
    return true
  }
  if (issue === 'verrouille') {
    res.status(409).json({
      error: geste === 'supprimer'
        ? 'Cet inventaire est verrouillé, son année est close : il ne se supprime plus.'
        : geste === 'regenerer'
          ? 'Cet inventaire est verrouillé, son année est close : il ne se régénère plus.'
          : 'Cet inventaire est verrouillé, son année est close : ses vérifications ne changent plus.',
    })
    return true
  }
  return false
}

/** The `:type` of an état, or null after a 404. */
function typeDe(req: Request, res: Response): TypeInventaire | null {
  const type = req.params.type
  if (!estTypeInventaire(type)) {
    res.status(404).json({ error: 'État d’inventaire inconnu.' })
    return null
  }
  return type
}

/** The date an aperçu or an arrêté is asked for: `brute` when given (checked),
 *  else today in France. null after a 400. */
function dateDe(brute: unknown, res: Response): string | null {
  const aujourdhui = aujourdhuiParis()
  if (brute === undefined || brute === null || brute === '') return aujourdhui
  const refus = refusDateArrete(brute, aujourdhui)
  if (refus) {
    res.status(400).json({ error: refus })
    return null
  }
  return brute as string
}

/** 401 / 403 unless the caller may arrêter (and delete a trial arrêté). */
async function peutArreter(req: Request, res: Response): Promise<number | null> {
  if (req.userId === undefined) {
    res.status(401).json({ error: 'Vous n’êtes pas connecté.' })
    return null
  }
  if (!(await userHasPermission(req.userId, isEffectiveAdmin(req), 'arreter_inventaire'))) {
    res.status(403).json({ error: 'Vous n’avez pas le droit d’arrêter l’inventaire.' })
    return null
  }
  return req.userId
}

// ── Reads ────────────────────────────────────────────────────────────────

inventaireRouter.get('/', async (_req, res) => {
  try {
    res.json({ inventaires: await listerInventaires() })
  } catch (err) { echec(res, err, 'liste') }
})

inventaireRouter.get('/apercu', async (req, res) => {
  const date = dateDe(req.query.date, res)
  if (date === null) return
  try {
    res.json((await apercu(date)).inventaire)
  } catch (err) { echec(res, err, 'aperçu') }
})

inventaireRouter.get('/apercu/:type/lignes', async (req, res) => {
  const type = typeDe(req, res)
  if (type === null) return
  const date = dateDe(req.query.date, res)
  if (date === null) return
  try {
    res.json({ lignes: (await apercu(date)).lignes[type].map(versLigneInventaire) })
  } catch (err) { echec(res, err, 'lignes de l’aperçu') }
})

inventaireRouter.get('/:id', async (req, res) => {
  const id = idDe(req, res)
  if (id === null) return
  try {
    const inventaire = await lireInventaire(id)
    if (!inventaire) { res.status(404).json({ error: INTROUVABLE }); return }
    res.json(inventaire)
  } catch (err) { echec(res, err, `arrêté ${id}`) }
})

inventaireRouter.get('/:id/document/:doc', async (req, res) => {
  const id = idDe(req, res)
  if (id === null) return
  const quoi = req.params.doc
  if (!estDocInventaire(quoi)) {
    res.status(404).json({ error: 'Document d’inventaire inconnu.' })
    return
  }
  try {
    const doc = await documentInventaire(id, quoi)
    if (!doc) {
      res.status(404).json({ error: 'Ce document n’est pas archivé.' })
      return
    }
    // Shown in an iframe of the console, another origin in dev
    // (claude_doc/pdf_email.md § Iframe-embedding requirement).
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${doc.nom.replace(/[^\w.-]/g, '_')}.pdf"`)
    res.setHeader('Cache-Control', 'private, no-cache')
    res.send(doc.fichier)
  } catch (err) { echec(res, err, `document ${quoi} de l’arrêté ${id}`) }
})

inventaireRouter.get('/:id/problemes', async (req, res) => {
  const id = idDe(req, res)
  if (id === null) return
  try {
    const problemes = await problemesInventaire(id)
    if (!problemes) { res.status(404).json({ error: INTROUVABLE }); return }
    res.json({ problemes })
  } catch (err) { echec(res, err, `problèmes de l’arrêté ${id}`) }
})

inventaireRouter.get('/:id/:type/lignes', async (req, res) => {
  const id = idDe(req, res)
  if (id === null) return
  const type = typeDe(req, res)
  if (type === null) return
  try {
    const lignes = await lignesInventaire(id, type)
    if (!lignes) { res.status(404).json({ error: INTROUVABLE }); return }
    res.json({ lignes })
  } catch (err) { echec(res, err, `lignes ${type} de l’arrêté ${id}`) }
})

// ── Writes ───────────────────────────────────────────────────────────────

inventaireRouter.post('/', async (req, res) => {
  const uid = await peutArreter(req, res)
  if (uid === null) return
  const date = dateDe((req.body as { date?: unknown } | undefined)?.date, res)
  if (date === null) return
  try {
    res.status(201).json(await arreter(date, await auteur(uid)))
  } catch (err) {
    // 23505: two clicks at once, the unique index (company, year) kept one.
    if (err instanceof ArreteExistant || (err as { code?: string }).code === '23505') {
      res.status(409).json({ error: err instanceof ArreteExistant ? err.message : `Un inventaire existe déjà pour ${date.slice(0, 4)}.` })
      return
    }
    console.error('inventaire: arrêté', err)
    if (sansMfprod(res, err)) return
    res.status(500).json({ error: 'L’inventaire n’a pas pu être arrêté : rien n’a été enregistré.' })
  }
})

inventaireRouter.post('/:id/regenerer', async (req, res) => {
  const uid = await peutArreter(req, res)
  if (uid === null) return
  const id = idDe(req, res)
  if (id === null) return
  try {
    const issue = await regenerer(id, await auteur(uid))
    if (refuse(res, issue, 'regenerer')) return
    res.json(issue)
  } catch (err) {
    console.error(`inventaire: régénération de l’arrêté ${id}`, err)
    if (sansMfprod(res, err)) return
    res.status(500).json({ error: 'L’inventaire n’a pas pu être régénéré : il est resté tel qu’il était.' })
  }
})

/** PUT = « vérifié » by the caller, DELETE = taken back. */
async function verifier(req: Request, res: Response, marque: boolean): Promise<void> {
  const uid = await peutArreter(req, res)
  if (uid === null) return
  const id = idDe(req, res)
  if (id === null) return
  try {
    const issue = await marquerVerifie(id, String(req.params.cle), marque ? await auteur(uid) : null)
    if (refuse(res, issue, 'verifier')) return
    if (issue === 'inconnu') {
      res.status(404).json({ error: 'Cette ligne à vérifier n’existe pas, ou plus, sur cet inventaire.' })
      return
    }
    res.json(issue)
  } catch (err) {
    console.error(`inventaire: vérification ${req.params.cle} de l’arrêté ${id}`, err)
    res.status(500).json({ error: 'La vérification n’a pas pu être enregistrée.' })
  }
}

inventaireRouter.put('/:id/problemes/:cle/verifie', (req, res) => verifier(req, res, true))
inventaireRouter.delete('/:id/problemes/:cle/verifie', (req, res) => verifier(req, res, false))

inventaireRouter.delete('/:id', async (req, res) => {
  const uid = await peutArreter(req, res)
  if (uid === null) return
  const id = idDe(req, res)
  if (id === null) return
  try {
    if (refuse(res, await supprimerInventaire(id), 'supprimer')) return
    res.status(204).end()
  } catch (err) {
    console.error(`inventaire: suppression de l’arrêté ${id}`, err)
    res.status(500).json({ error: 'L’inventaire n’a pas pu être supprimé : rien n’a été modifié.' })
  }
})
