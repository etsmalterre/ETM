// Console › « Charge opérationnelle » — /api/charge-ops (ETM), read-only.
// The screen (Console Administration, admin-malterre pages/ChargeOperationnelle.tsx)
// follows the mail flow of the followed mailboxes and each account's writes in
// the app over the long term (plan ~/.claude/plans/charge-operationnelle.md).
//
//   GET /comptes                                   the left list: team, persons, Tricobot
//   GET /mails?compte=&du=&au=&pas=[&categorie=]   the mail series of an entry that has a mailbox (the team's = the shared one)
//   GET /mails/liste?compte=&du=&au=&sens=…        the mails behind one part of a mail chart
//   GET /mails/correspondants?(same filters)       those mails counted by who wrote them (or whom they went to)
//   GET /ecritures?compte=&du=&au=&pas=            the write series of the team, a person or Tricobot
//
// `du` / `au` = Paris days `YYYY-MM-DD`, both included; `pas` = jour | semaine
// (ISO, from Monday) | mois. A period ending after today is cut at today.
//
// One route set per app (createChargeOpsRouter), mounted for ETM only today.
// Guard: the console's membership alone (exigerConsole at the mount, decision
// Vincent 2026-12-05): no grant, no key of its own.
//
// ⚠️ The series carry counts only. /mails/liste alone names mails (Vincent
// 2026-12-05: a click on a chart part lists what it counts): a date, a
// correspondent and a subject, kept one year, and on a mailbox a Triage reads
// (contact@, isabelle@: one Triage per mailbox) the id of the mail's Triage
// run and that Triage's slug (the console opens that run, whose own route
// reads the mail live from Gmail behind the Triage's readers, to correct it). NEVER a body, a
// snippet, an attachment nor a Gmail id, on any route here. The series and the list's filter
// are pure and share ONE per-mail classification (lib/charge-ops/series.ts),
// the reads are in lib/charge-ops/lecture.ts: keep these routes thin.

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import {
  categoriesTriage, triageDeLaBoite, CLE_AUTRES, CLE_EQUIPE, CLE_TRICOBOT, compteDe, expediteursDepuis, LEGENDE_CATEGORIES, lireEcritures, lireMails, lireMailsListe,
  listerComptes,
  type ChargeOpsScope, type MailListe,
} from '../lib/charge-ops/lecture.js'
import { decalerJour, ID_TRICOBOT, jourDe } from '../lib/charge-ops/regles.js'
import { compterCorrespondants } from '../lib/charge-ops/correspondants.js'
import { lecteurTriage } from '../lib/agents/triage/acces.js'
import { filtrerMails, finJourMs, PAS, serieEcritures, serieMails, type FiltreMails, type ListeMails } from '../lib/charge-ops/series.js'

/** Three years of days is the most one answer draws. */
const PERIODE_MAX_J = 1100

/** Screens named in the write series; the others are grouped. */
const MAX_ECRANS = 8

const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !isNaN(Date.parse(`${s}T00:00:00Z`)), 'date invalide')

/** `categorie=` of /mails, /mails/liste and /mails/correspondants: category keys, comma-separated. */
const categorie = z.string().min(1).max(400).optional()

/** The keys of a `categorie=`, checked against the legend. A refusal = a 400
 *  message; categories exist on a mailbox a Triage reads only. */
function lireCategories(brut: string | undefined, triee: boolean): { categories?: string[] } | { refus: string } {
  const categories = brut?.split(',').map((c) => c.trim()).filter(Boolean)
  if (!categories?.length) return {}
  if (!triee) return { refus: 'categorie : boîte sans Triage' }
  const inconnue = categories.find((c) => !LIBELLES_CATEGORIES.has(c))
  if (inconnue) return { refus: `catégorie inconnue : ${inconnue}` }
  return { categories }
}

const periode = z
  .object({ compte: z.string().min(1).max(40), du: jour, au: jour, pas: z.enum(PAS as [string, ...string[]]).default('jour'), categorie })
  .refine((q) => q.du <= q.au, { message: 'du après au' })
  .refine((q) => decalerJour(q.du, PERIODE_MAX_J) >= q.au, { message: `période de plus de ${PERIODE_MAX_J} jours` })

/** Rows one list answer holds at most; `total` still counts them all. */
const LISTE_MAX = 500

const LIBELLES_CATEGORIES = new Map(LEGENDE_CATEGORIES.map((c) => [c.cle, c.libelle]))

/** Correspondents one answer names at most, and by default; the rest is `autres`. */
const CORRESPONDANTS_MAX = 50
const CORRESPONDANTS_DEFAUT = 15

/** The part of a chart asked for: /mails/liste and /mails/correspondants take
 *  the SAME filters, so the list and the count are of the same mails. */
const filtres = (limiteMax: number, limiteDefaut: number) =>
  z
    .object({
      compte: z.string().min(1).max(40),
      du: jour,
      au: jour,
      sens: z.enum(['recu', 'envoye'], { errorMap: () => ({ message: 'sens : recu ou envoye' }) }),
      origine: z.enum(['externes', 'internes', 'auto']).optional(),
      destinataire: z.enum(['externes', 'internes']).optional(),
      categorie,
      traitement: z.enum(['personne', 'tricobotPuisPersonne', 'tricobot']).optional(),
      expediteur: z.enum(['personne', 'tricobot', 'application']).optional(),
      // One `cle` of /mails/correspondants: a domain, or an address.
      correspondant: z.string().trim().toLowerCase().min(1).max(200).optional(),
      limite: z.coerce.number().int().min(1).max(limiteMax).default(limiteDefaut),
    })
    .refine((q) => q.du <= q.au, { message: 'du après au' })
    .refine((q) => decalerJour(q.du, PERIODE_MAX_J) >= q.au, { message: `période de plus de ${PERIODE_MAX_J} jours` })
    .refine((q) => q.sens === 'recu' || (q.origine === undefined && q.traitement === undefined), { message: 'origine et traitement : mails reçus seulement' })
    .refine((q) => q.sens === 'envoye' || (q.destinataire === undefined && q.expediteur === undefined), { message: 'destinataire et expediteur : mails envoyés seulement' })

const liste = filtres(LISTE_MAX, LISTE_MAX)
const correspondants = filtres(CORRESPONDANTS_MAX, CORRESPONDANTS_DEFAUT)

/** The later of two days, null when either source has nothing yet. */
const plusTard = (a: string | null, b: string | null): string | null => (a === null || b === null ? null : a > b ? a : b)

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
  return { compte: q.data.compte, du: q.data.du, au, pas: q.data.pas as (typeof PAS)[number], categorie: q.data.categorie, maintenantMs }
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
      const triee = triageDeLaBoite(compte.boite) !== null
      const filtre = lireCategories(p.categorie, triee)
      if ('refus' in filtre) {
        res.status(400).json({ error: 'requete_invalide', message: filtre.refus })
        return
      }
      const triage = await categoriesTriage(compte.boite)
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
        // Filtered by category, no mail before the Triage's first day has one,
        // so the series starts there (the later of both days; none = null).
        bornes: { mails: filtre.categories ? plusTard(l.mailsDepuis, triage?.depuis ?? null) : l.mailsDepuis, categories: triage?.depuis ?? null, archives: l.archivesDepuis, expediteurs: l.expediteursDepuis },
        categories: triee ? LEGENDE_CATEGORIES : null,
        points: vide ? [] : serieMails(l.mails, l.suivis, {
          du: p.du, au: p.au, pas: p.pas, partagee, categoriesDepuis: triage?.depuis ?? null, archivesDepuis: l.archivesDepuis, expediteursDepuis: l.expediteursDepuis,
          maintenantMs: p.maintenantMs, categories: filtre.categories,
        }),
      })
    } catch (err) {
      echec(res, err, 'mails')
    }
  })

  /** The mails a filter names, read and classified once for both routes.
   *  Null = the refusal is already sent. */
  async function mailsDuFiltre(
    schema: typeof liste, req: Request, res: Response,
  ): Promise<{ q: z.infer<typeof liste>; compte: string; boite: string; du: string; au: string; l: ListeMails<MailListe>; triage: { slug: string; lecteur: boolean } | null } | null> {
    const q = schema.safeParse(req.query)
    const refus = (message: string) => {
      res.status(400).json({ error: 'requete_invalide', message })
      return null
    }
    if (!q.success) return refus(q.error.issues.map((i) => i.message).join(' ; '))
    const compte = await compteDe(scope, q.data.compte)
    if (!compte?.boite) {
      res.status(404).json({ error: 'compte_sans_boite' })
      return null
    }
    const partagee = compte.boite === scope.boitePartagee
    if (!partagee && q.data.traitement) return refus('traitement : boîte partagée seulement')
    const t = triageDeLaBoite(compte.boite)
    const lues = lireCategories(q.data.categorie, t !== null)
    if ('refus' in lues) return refus(lues.refus)
    const { categories } = lues
    const aujourdhui = jourDe(Date.now())
    const au = q.data.au > aujourdhui ? aujourdhui : q.data.au
    const du = q.data.du
    const triage = await categoriesTriage(compte.boite)
    const filtre: FiltreMails = {
      sens: q.data.sens, origine: q.data.origine, destinataire: q.data.destinataire, categories,
      traitement: q.data.traitement, expediteur: q.data.expediteur, correspondant: q.data.correspondant,
    }
    const [lus, depuis] = await Promise.all([
      du > au ? [] : lireMailsListe(compte.boite, finJourMs(decalerJour(du, -1)), finJourMs(au), triage),
      expediteursDepuis(),
    ])
    const l = filtrerMails(lus, { partagee, categoriesDepuis: triage?.depuis ?? null, expediteursDepuis: depuis }, filtre, du, au)
    return { q: q.data, compte: compte.cle, boite: compte.boite, du, au, l, triage: t ? { slug: t.slug, lecteur: await lecteurTriage(req, t) } : null }
  }

  router.get('/mails/correspondants', async (req: Request, res: Response) => {
    try {
      const m = await mailsDuFiltre(correspondants, req, res)
      if (!m) return
      // `total` = the list's `total` for the same filters; each entry's `mails`
      // = the list's `total` with `correspondant=<cle>` added.
      res.json({
        compte: m.compte, boite: m.boite, du: m.du, au: m.au, sens: m.q.sens,
        ...compterCorrespondants(m.l.mails.map((x) => x.mail.correspondant), m.q.limite),
      })
    } catch (err) {
      echec(res, err, 'mails/correspondants')
    }
  })

  router.get('/mails/liste', async (req: Request, res: Response) => {
    try {
      const m = await mailsDuFiltre(liste, req, res)
      if (!m) return
      const { q, l, du, au } = m
      res.json({
        compte: m.compte,
        boite: m.boite,
        du,
        au,
        sens: q.sens,
        // The Triage of this mailbox: the agent whose run `runId` names, and
        // whether the caller may open it (read the mail, correct the triage).
        // Null = no Triage reads it.
        triage: m.triage,
        // Every matching mail, beyond the rows returned.
        total: l.mails.length,
        // What the category series add up to for them (a mail under two of the
        // asked categories counts twice there). = total without `categorie`.
        occurrences: l.occurrences,
        limite: q.limite,
        mails: l.mails.slice(0, q.limite).map(({ mail, classement }) => ({
          le: new Date(mail.leMs).toISOString(),
          sens: mail.sens,
          correspondant: mail.correspondant,
          objet: mail.objet,
          origine: classement.origine,
          destinataire: classement.destinataire,
          categories: classement.categories?.map((cle) => ({ cle, libelle: LIBELLES_CATEGORIES.get(cle) ?? cle })) ?? null,
          traitement: classement.traitement,
          envoyePar: classement.envoyePar,
          // The Triage run behind `categories` (a received mail of a mailbox a
          // Triage reads): the console opens it, as `triage.slug`'s run, to read
          // the mail and correct the triage (`triage.lecteur`).
          runId: mail.runId,
          corrige: mail.corrige,
        })),
      })
    } catch (err) {
      echec(res, err, 'mails/liste')
    }
  })

  router.get('/ecritures', async (req: Request, res: Response) => {
    const p = lirePeriode(req, res)
    if (!p) return
    try {
      const comptes = await listerComptes(scope)
      const compte = comptes.find((c) => c.cle === p.compte)
      if (!compte) {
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
