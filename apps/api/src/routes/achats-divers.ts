// « Suivi des achats »: the purchases Tricobot follows from the merchants'
// mails (lib/agents/achats/, Vincent 2026-12-14), for the dashboard widget.
//
//   GET /            the purchases under way, those closed in the last days,
//                    and how many mails wait for an answer in Gmail;
//   PUT /:id/recu    a person's « Reçu » on a purchase no delivery mail closed
//                    (or its withdrawal).
//
// Gate: the widget's key `dashboard_suivi_achats`, AND the mailbox: a purchase
// read in a confidential mailbox (Isabelle's) is its readers' only
// (lib/agents/triage/acces.ts). Never the mail's text here: the purchase and
// its steps only.

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import { isEffectiveAdmin } from '../lib/auth.js'
import { userHasPermission } from '../lib/permissions.js'
import { ACHATS_TRIAGES, boiteEssai, boitesEssaiPartagees } from '../lib/agents/achats/constantes.js'
import { getUserEmail } from '../lib/user-emails.js'
import { achat, achatsDesBoites, derniersMails, marquerRecu, pointsEnAttente, type Achat } from '../lib/agents/achats/db.js'
import { enCours, ETAPES, LIBELLE_STATUT } from '../lib/agents/achats/etat.js'
import { lecteurTriage } from '../lib/agents/triage/acces.js'
import { auteur } from './agents-ia.js'

export const achatsDiversRouter: RouterType = Router()

/** A closed purchase stays listed this long (delivered, cancelled or marked received). */
const JOURS_TERMINES = 10

/** The followed mailboxes the caller reads, or null (and the answer sent) without the widget's right. */
async function boitesLues(req: Request, res: Response): Promise<string[] | null> {
  if (req.userId === undefined) { res.status(401).json({ error: 'not authenticated' }); return null }
  if (!(await userHasPermission(req.userId, isEffectiveAdmin(req), 'dashboard_suivi_achats'))) {
    res.status(403).json({ error: 'permission requise' })
    return null
  }
  const out: string[] = []
  for (const t of ACHATS_TRIAGES) if (await lecteurTriage(req, t)) out.push(t.boite)
  // Dev only: the purchases of a trial (« Essai de dev »), in the shared mailbox or in the
  // caller's own.
  out.push(...boitesEssaiPartagees())
  const essai = boiteEssai(await getUserEmail(req.userId).catch(() => null))
  if (essai?.lecteurs && (await lecteurTriage(req, essai))) out.push(essai.boite)
  return out
}

function vue(a: Achat, dernier: { threadId: string; mailLe: string } | undefined) {
  const termineLe = a.statut === 'livre' ? a.livreLe : a.statut === 'annule' ? a.annuleLe : a.recuLe ? a.recuLe.slice(0, 10) : null
  return {
    id: a.id,
    marchand: a.marchand,
    numeroCommande: a.numeroCommande,
    designation: a.designation,
    montant: a.montant,
    statut: a.statut,
    libelle: a.recuLe && a.statut !== 'livre' && a.statut !== 'annule' ? 'Reçu' : LIBELLE_STATUT[a.statut],
    /** The step reached among commandé, expédié, en cours de livraison, livré (0 to 3). */
    etape: a.recuLe ? ETAPES.length - 1 : Math.max(0, ETAPES.indexOf(a.statut)),
    enCours: enCours(a),
    commandeLe: a.commandeLe,
    expedieLe: a.expedieLe,
    livraisonPrevue: a.livraisonPrevue,
    livreLe: a.livreLe,
    annuleLe: a.annuleLe,
    transporteur: a.transporteur,
    suivi: a.suivi,
    recuLe: a.recuLe,
    recuPar: a.recuPar,
    termineLe,
    dernierMailLe: dernier?.mailLe ?? null,
    /** The latest mail read, in the mailbox it was read in. */
    lienGmail: dernier?.threadId ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(a.boite)}#all/${dernier.threadId}` : null,
  }
}

achatsDiversRouter.get('/', async (req, res) => {
  const boites = await boitesLues(req, res)
  if (!boites) return
  try {
    const tous = await achatsDesBoites(boites)
    const limite = new Date(Date.now() - JOURS_TERMINES * 86_400_000).toISOString().slice(0, 10)
    const gardes = tous.filter((a) => enCours(a) || (vue(a, undefined).termineLe ?? '') >= limite)
    const derniers = await derniersMails(gardes.map((a) => a.id))
    const enAttente = await pointsEnAttente(boites)
    res.json({
      achats: gardes.map((a) => vue(a, derniers.get(a.id))),
      etapes: ETAPES.map((e) => LIBELLE_STATUT[e]),
      /** Mails Tricobot read and waits for an answer on, in Gmail. */
      enAttente: enAttente.length,
    })
  } catch (err) {
    console.error('[achats-divers] list failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const recuBody = z.object({ recu: z.boolean() })

achatsDiversRouter.put('/:id/recu', async (req, res) => {
  const boites = await boitesLues(req, res)
  if (!boites) return
  const id = parseInt(req.params.id, 10)
  const p = recuBody.safeParse(req.body)
  if (!Number.isFinite(id) || id <= 0 || !p.success) { res.status(400).json({ error: 'corps invalide' }); return }
  try {
    const a = await achat(id)
    // A purchase of a mailbox the caller does not read does not exist for them.
    if (!a || !boites.includes(a.boite)) { res.status(404).json({ error: 'achat introuvable' }); return }
    const apres = await marquerRecu(id, p.data.recu ? (await auteur(req.userId!)).nom : null)
    res.json({ achat: apres ? vue(apres, (await derniersMails([id])).get(id)) : null })
  } catch (err) {
    console.error('[achats-divers] recu failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})
