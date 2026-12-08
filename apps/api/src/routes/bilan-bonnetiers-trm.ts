// /api/bilan-bonnetiers-trm — TRM Production › Bilan bonnetiers (2026-12-08).
// Rules in lib/bilan-bonnetiers-trm.ts, reads in lib/bilan-bonnetiers-trm-charge.ts,
// the printed sheet in lib/pdf/BilanBonnetierPdf.tsx.
//
// Every route, reads included, is behind `view_bilan_bonnetiers` (closed by
// default; Vincent alone, 2026-12-08): the screen names people and their
// figures.
//
//   GET /?du=YYYY-MM-DD&au=YYYY-MM-DD   the bilan of the period, months included
//   GET /pdf?du&au&b=<id>[,<id>…]       the printed sheets, one page each (a day-hours
//                                        salarié: punctuality only)
//   GET /reglages                        objectives in force + their history + the bonnetiers followed
//   PUT /reglages                        { objectifs?, exclus? }
import { Router, type Request, type Response, type Router as RouterType } from 'express'
import React from 'react'
import { renderToBuffer } from '@react-pdf/renderer'
import { z } from 'zod'
import { trmUserHasPermission } from '../lib/permissions-trm.js'
import { isEffectiveAdmin } from '../lib/auth.js'
import { AVEC_OBJECTIF, objectifsAu } from '../lib/bilan-bonnetiers-trm.js'
import {
  bonnetiersCandidats,
  construireBilan,
  enregistrerReglages,
  lignesObjectifs,
} from '../lib/bilan-bonnetiers-trm-charge.js'
import { BilanBonnetierPdf, type BilanBonnetierPdfData } from '../lib/pdf/BilanBonnetierPdf.js'

export const bilanBonnetiersTrmRouter: RouterType = Router()

const CLE = 'view_bilan_bonnetiers'
/** Longest period asked at once: a year and a bit (the semester is the usual one). */
const JOURS_MAX = 400

async function garde(req: Request, res: Response): Promise<boolean> {
  if (req.userId === undefined) {
    res.status(401).json({ error: 'not authenticated' })
    return false
  }
  const ok = await trmUserHasPermission(req.userId, isEffectiveAdmin(req), CLE)
  if (!ok) res.status(403).json({ error: `permission denied: ${CLE}` })
  return ok
}

/** Today in Paris, YYYY-MM-DD. */
export function aujourdhuiParis(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(now)
}

const JOUR = /^\d{4}-\d{2}-\d{2}$/

/** The asked period, its end capped at today; null when malformed. */
function periode(req: Request): { du: string; au: string } | null {
  const du = String(req.query.du ?? '')
  let au = String(req.query.au ?? '')
  if (!JOUR.test(du) || !JOUR.test(au) || du > au) return null
  const today = aujourdhuiParis()
  if (au > today) au = today
  if (du > au) return null
  const jours = (Date.parse(`${au}T00:00:00Z`) - Date.parse(`${du}T00:00:00Z`)) / 86_400_000
  return jours > JOURS_MAX ? null : { du, au }
}

const MOIS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
const dateLongue = (j: string) => `${+j.slice(8, 10)} ${MOIS_FR[+j.slice(5, 7) - 1].replace(/^./, (c) => c.toUpperCase())} ${j.slice(0, 4)}`

bilanBonnetiersTrmRouter.get('/', async (req: Request, res: Response) => {
  try {
    if (!(await garde(req, res))) return
    const p = periode(req)
    if (!p) {
      res.status(400).json({ error: `du et au : YYYY-MM-DD, du ≤ au, ${JOURS_MAX} jours au plus` })
      return
    }
    res.json(await construireBilan(p.du, p.au))
  } catch (err) {
    console.error('bilan-bonnetiers-trm GET:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

bilanBonnetiersTrmRouter.get('/pdf', async (req: Request, res: Response) => {
  try {
    if (!(await garde(req, res))) return
    const p = periode(req)
    if (!p) {
      res.status(400).json({ error: 'période invalide' })
      return
    }
    const bilan = await construireBilan(p.du, p.au)
    const voulus = String(req.query.b ?? '')
      .split(',')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)
    // A day-hours salarié (Nicolas, Mickaël, Olivier) prints too, on punctuality
    // only (Vincent 2026-12-08); « all » stays the bonnetiers.
    const connu = (id: number) => bilan.bonnetiers.some((b) => b.id === id) || bilan.journee.some((j) => j.id === id)
    const ids = voulus.length ? voulus.filter(connu) : bilan.bonnetiers.map((b) => b.id)
    if (!ids.length) {
      res.status(404).json({ error: 'aucun bonnetier sur cette période' })
      return
    }
    const data: BilanBonnetierPdfData = { bilan, ids, printedDate: dateLongue(aujourdhuiParis()) }
    const buffer = await renderToBuffer(
      React.createElement(BilanBonnetierPdf, { data }) as unknown as React.ReactElement<import('@react-pdf/renderer').DocumentProps>,
    )
    const nom = ids.length === 1 ? [...bilan.bonnetiers, ...bilan.journee].find((b) => b.id === ids[0])!.prenom.toLowerCase() : 'equipe'
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="bilan-${encodeURIComponent(nom)}-${p.du}-${p.au}.pdf"`)
    // The web origin embeds it (mps_designer § 21).
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.send(buffer)
  } catch (err) {
    console.error('bilan-bonnetiers-trm PDF:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

bilanBonnetiersTrmRouter.get('/reglages', async (req: Request, res: Response) => {
  try {
    if (!(await garde(req, res))) return
    const [lignes, candidats] = await Promise.all([lignesObjectifs(), bonnetiersCandidats()])
    res.json({
      objectifs: objectifsAu(lignes, aujourdhuiParis()),
      historique: lignes.sort((a, b) => b.depuis.localeCompare(a.depuis) || a.indicateur.localeCompare(b.indicateur)),
      bonnetiers: candidats.filter((c) => !c.archive).map(({ id, prenom, nom, exclu }) => ({ id, prenom, nom, suivi: !exclu })),
    })
  } catch (err) {
    console.error('bilan-bonnetiers-trm reglages GET:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const valeur = z.number().min(0).max(300).nullable()
const corpsReglages = z
  .object({
    objectifs: z.object(Object.fromEntries(AVEC_OBJECTIF.map((i) => [i, valeur.optional()]))).strict().optional(),
    exclus: z.array(z.number().int().positive()).max(200).optional(),
  })
  .strict()

bilanBonnetiersTrmRouter.put('/reglages', async (req: Request, res: Response) => {
  try {
    if (!(await garde(req, res))) return
    const body = corpsReglages.safeParse(req.body)
    if (!body.success) {
      res.status(400).json({ error: 'réglages invalides', details: body.error.issues })
      return
    }
    await enregistrerReglages(
      (body.data.objectifs ?? {}) as Parameters<typeof enregistrerReglages>[0],
      body.data.exclus,
      aujourdhuiParis(),
      req.userId!,
    )
    res.json({ ok: true })
  } catch (err) {
    console.error('bilan-bonnetiers-trm reglages PUT:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})
