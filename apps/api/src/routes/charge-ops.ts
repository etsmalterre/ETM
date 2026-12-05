// Console › « Charge opérationnelle » — /api/charge-ops (ETM), read-only.
// The screen (Console Administration, admin-malterre pages/ChargeOperationnelle.tsx)
// follows the mail flow of the followed mailboxes and each account's writes in
// the app over the long term (plan ~/.claude/plans/charge-operationnelle.md).
//
//   GET /comptes                                   the left list: team, shared mailbox, persons, Tricobot
//   GET /mails?compte=&du=&au=&pas=                the mail series of an entry that has a mailbox
//   GET /ecritures?compte=&du=&au=&pas=            the write series of the team, a person or Tricobot
//
// `du` / `au` = Paris days `YYYY-MM-DD`, both included; `pas` = jour | semaine
// (ISO, from Monday) | mois. A period ending after today is cut at today.
//
// One route set per app (createChargeOpsRouter), mounted for ETM only today.
// Guard: the console's membership alone (exigerConsole at the mount, decision
// Vincent 2026-12-05): no grant, no key of its own.
//
// ⚠️ An answer carries counts only: never a subject, a Gmail id, nor an address
// other than a followed mailbox's own. The series are pure (lib/charge-ops/series.ts),
// the reads are in lib/charge-ops/lecture.ts: keep these routes thin.

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import {
  categoriesTriage, CLE_AUTRES, CLE_EQUIPE, CLE_TRICOBOT, compteDe, LEGENDE_CATEGORIES, lireEcritures, lireMails, listerComptes,
  type ChargeOpsScope,
} from '../lib/charge-ops/lecture.js'
import { decalerJour, ID_TRICOBOT, jourDe } from '../lib/charge-ops/regles.js'
import { finJourMs, PAS, serieEcritures, serieMails } from '../lib/charge-ops/series.js'

/** Three years of days is the most one answer draws. */
const PERIODE_MAX_J = 1100

/** Screens named in the write series; the others are grouped. */
const MAX_ECRANS = 8

const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !isNaN(Date.parse(`${s}T00:00:00Z`)), 'date invalide')

const periode = z
  .object({ compte: z.string().min(1).max(40), du: jour, au: jour, pas: z.enum(PAS as [string, ...string[]]).default('jour') })
  .refine((q) => q.du <= q.au, { message: 'du après au' })
  .refine((q) => decalerJour(q.du, PERIODE_MAX_J) >= q.au, { message: `période de plus de ${PERIODE_MAX_J} jours` })

function echec(res: Response, err: unknown, quoi: string): void {
  console.error(`[charge-ops] ${quoi}:`, err)
  res.status(500).json({ error: 'Internal server error' })
}

/** The validated period, cut at today. Answers 400 itself. */
function lirePeriode(req: Request, res: Response) {
  const q = periode.safeParse(req.query)
  if (!q.success) {
    res.status(400).json({ error: 'requete_invalide', message: q.error.issues.map((i) => i.message).join(' ; ') })
    return null
  }
  const maintenantMs = Date.now()
  const aujourdhui = jourDe(maintenantMs)
  const au = q.data.au > aujourdhui ? aujourdhui : q.data.au
  return { compte: q.data.compte, du: q.data.du, au, pas: q.data.pas as (typeof PAS)[number], maintenantMs }
}

export function createChargeOpsRouter(scope: ChargeOpsScope): RouterType {
  const router: RouterType = Router()

  router.get('/comptes', async (_req: Request, res: Response) => {
    try {
      res.json({ app: scope.app, comptes: await listerComptes(scope) })
    } catch (err) {
      echec(res, err, 'comptes')
    }
  })

  router.get('/mails', async (req: Request, res: Response) => {
    const p = lirePeriode(req, res)
    if (!p) return
    try {
      const compte = await compteDe(scope, p.compte)
      if (!compte?.boite) {
        res.status(404).json({ error: 'compte_sans_boite' })
        return
      }
      const partagee = compte.boite === scope.boitePartagee
      const triage = partagee ? await categoriesTriage() : null
      // A period wholly in the future has no day left once cut at today.
      const vide = p.du > p.au
      const l = await lireMails(compte.boite, finJourMs(decalerJour(p.du, -1)), finJourMs(p.au), triage?.parMail ?? null)
      res.json({
        compte: compte.cle,
        boite: compte.boite,
        pas: p.pas,
        du: p.du,
        au: p.au,
        // The first day each source can tell. Null = that source has nothing yet.
        bornes: { mails: l.mailsDepuis, categories: triage?.depuis ?? null, archives: l.archivesDepuis },
        categories: partagee ? LEGENDE_CATEGORIES : null,
        points: vide ? [] : serieMails(l.mails, l.suivis, {
          du: p.du, au: p.au, pas: p.pas, partagee, categoriesDepuis: triage?.depuis ?? null, archivesDepuis: l.archivesDepuis, maintenantMs: p.maintenantMs,
        }),
      })
    } catch (err) {
      echec(res, err, 'mails')
    }
  })

  router.get('/ecritures', async (req: Request, res: Response) => {
    const p = lirePeriode(req, res)
    if (!p) return
    try {
      const comptes = await listerComptes(scope)
      const compte = comptes.find((c) => c.cle === p.compte)
      if (!compte || compte.type === 'boite') {
        res.status(404).json({ error: 'compte_sans_ecritures' })
        return
      }
      const equipe = compte.cle === CLE_EQUIPE
      const id = equipe ? null : compte.cle === CLE_TRICOBOT ? ID_TRICOBOT : Number(compte.cle.slice(1))
      const l = await lireEcritures(scope, p.du, p.au, id)
      const serie = p.du > p.au ? { points: [], ecrans: [] } : serieEcritures(l.lignes, { du: p.du, au: p.au, pas: p.pas, parCompte: equipe, maxEcrans: MAX_ECRANS })
      // The legend of the team's stack, in the left list's order: the persons,
      // the other accounts if any wrote, Tricobot last.
      const presents = new Set(l.lignes.map((x) => x.compte))
      const legende = equipe
        ? [
            ...comptes.filter((c) => c.type === 'personne' && presents.has(c.cle)).map((c) => ({ cle: c.cle, nom: c.nom })),
            ...(presents.has(CLE_AUTRES) ? [{ cle: CLE_AUTRES, nom: 'Autres comptes' }] : []),
            ...(presents.has(CLE_TRICOBOT) ? [{ cle: CLE_TRICOBOT, nom: 'Tricobot' }] : []),
          ]
        : null
      res.json({
        compte: compte.cle,
        pas: p.pas,
        du: p.du,
        au: p.au,
        bornes: { ecritures: l.depuis },
        comptes: legende,
        ecrans: serie.ecrans,
        points: serie.points,
      })
    } catch (err) {
      echec(res, err, 'ecritures')
    }
  })

  return router
}
