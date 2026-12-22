// Clients › Commandes, Info tab: « Teinture à grouper » (rule and wording: lib/teinture-groupee.ts).
// Mounted on /api/commandes-client next to its big router, whose helpers it reuses.
//   GET  /:id/teinture-groupee                                          the card
//   GET  /:id/teinture-groupee/:ligneId/clients/:idclient/email-defaults the invitation, ?reponse=YYYY-MM-DD
//   POST /:id/teinture-groupee/:ligneId/clients/:idclient/email          sends it, notes it, holds the dyeing

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import { fixEncoding, query } from '../lib/hfsql-auto.js'
import { mpsPg } from '../lib/mps-pg.js'
import { aujourdhuiYmd } from '../lib/delai-au-plus-tot.js'
import { ajouterJoursOuvres } from '../lib/jours-ouvres.js'
import { sendMail } from '../lib/gmail.js'
import { getUserEmail } from '../lib/user-emails.js'
import { datesLancement, fixerDateLancement } from '../lib/lancement-ligne.js'
import { refuseSiEnPreparation, validation } from '../lib/preparation-commande.js'
import { faitsLignesClient, statutLigneClient, SEUIL_EXPEDIE, type FaitsLigneClient } from '../lib/statut-ligne-client.js'
import { nomUtilisateur } from '../lib/stock-fini-mesures.js'
import { resolveLigneTarifMode } from '../lib/tarif-client.js'
import {
  achatsArticle, articleTeint, clientsSollicites, colorisPartage, deuxNiveaux, exemplePrix, finiLibre, invitationsLignes, lignesOuvertes, mailInvitation,
  mailOccasion, noterInvitation, prochainPalier, REPONSE_MAX_J, REPONSE_MIN_J, REPONSE_PROPOSEE_J, tarifsReference, type Candidat, type Invitation,
} from '../lib/teinture-groupee.js'
import {
  ALLOW_DEV_SKIP_SEND, dernierJourReponse, destinatairesClient, emailBody, requireEditCommandes, resolveClientNames,
  resolveColorisLabel, resolveLineLabels, resolveRefLabel,
} from './commandes-client.js'

export const teintureGroupeeRouter: RouterType = Router()

interface LigneRow { id: number; ref: number; coloris: number; quantite: number; unite: number; delai: string | null }
interface CommandeRow { idclient: number; lignes: LigneRow[] }

/** The order when its lines can be grouped (ETM, validated, open, no donation) with its fini lines that
 *  have their coloris and wait for no étude; null otherwise. */
async function commandeAGrouper(id: number): Promise<CommandeRow | null> {
  const sql = mpsPg()
  const [c] = await sql<{ idclient: number }[]>`
    SELECT idclient FROM commande_client
     WHERE idcommande_client = ${id} AND idsociete = 1 AND COALESCE(est_soldee, 0) = 0 AND COALESCE(donation, 0) = 0`
  if (!c || !(await validation(id)).validee_le) return null
  const lignes = await sql<LigneRow[]>`
    SELECT idligne_commande_client AS id, idreference AS ref, idcolori AS coloris, quantite::float8 AS quantite, unite,
           to_char(date_livraison, 'YYYYMMDD') AS delai
      FROM ligne_commande_client
     WHERE idcommande_client = ${id} AND type = 2 AND idreference > 0 AND idcolori > 0 AND quantite > 0
     ORDER BY date_livraison NULLS LAST, idligne_commande_client`
  return { idclient: Number(c.idclient), lignes: lignes.map((l) => ({ ...l, id: Number(l.id), ref: Number(l.ref), coloris: Number(l.coloris) })) }
}

const faitsDe = (ls: readonly { id: number; ref: number; quantite: number; unite: number }[]) =>
  faitsLignesClient(ls.map((l) => ({ id: l.id, typeKind: 2, refId: l.ref, unite: l.unite, quantite: l.quantite, soldee: false })))

const AVANT_TEINTURE = new Set(['a_lancer', 'attente_fil', 'tricotage'])

interface Proposition {
  article: string
  kg: number
  palier: { a_partir_de: number; manque: number } | null
  /** its écru is there or being knitted: only the dyeing waits, so the line can be held until the answer */
  tenable: boolean
  /** YYYYMMDD */
  reponse_proposee: string
  reponse_max: string
  /** `autre_coloris`: the coloris it last bought the fabric in, when it never took this one (the second
   *  level, a commercial offer); null for a buyer of this very coloris. The latter come first. */
  candidats: (Candidat & { nom: string; autre_coloris: string | null; exemple: boolean })[]
}

/** Who can be invited to a line's dyeing, null when there is nothing to propose. */
async function proposition(l: LigneRow, f: FaitsLigneClient, idclient: number): Promise<Proposition | null> {
  const art = await articleTeint(l.ref, l.coloris)
  if (!art) return null
  const reste = l.quantite - f.expedie - f.pret
  const kg = l.unite === 3 ? reste / art.rendement : reste
  const palier = prochainPalier(art.bandes, kg)
  if (kg <= 0) return null

  const [achats, partage] = await Promise.all([achatsArticle(l.ref, idclient), colorisPartage(l.coloris)])
  const niveaux = deuxNiveaux(achats, l.coloris, partage, { rendement: art.rendement, kgLigne: kg, bandes: art.bandes })
  const autres = new Set(niveaux.autreColoris.map((c) => c.idclient))
  let candidats = [...niveaux.memeColoris, ...niveaux.autreColoris]
  if (candidats.length === 0) return null
  const libre = await finiLibre(l.ref, l.coloris)
  if ((l.unite === 3 ? libre.metrage : libre.poids) >= reste * SEUIL_EXPEDIE) return null

  const ids = candidats.map((c) => c.idclient)
  const [sollicites, toutesOuvertes, tarifs] = await Promise.all([clientsSollicites(ids), lignesOuvertes(l.ref, ids), tarifsReference(l.ref, [...autres])])
  // A buyer of this coloris waits for this coloris; the others for the fabric, whatever its colour.
  const ouvertes = toutesOuvertes.filter((o) => autres.has(o.idclient) || o.idcolori === l.coloris)
  const faits = await faitsDe(ouvertes.map((o) => ({ ...o, ref: l.ref })))
  const enAttente = new Set(ouvertes.filter((o) => statutLigneClient(faits.get(o.id)!, '').etat !== 'expediee').map((o) => o.idclient))
  candidats = candidats.filter((c) => !sollicites.has(c.idclient) && !enAttente.has(c.idclient))
  // Not in its catalogue any more, or at contract prices: nothing to offer.
  const offrables = await Promise.all(candidats.map(async (c) => {
    if (autres.has(c.idclient)) { const t = tarifs.get(c.idclient); return !!t && !t.contrat }
    const m = await resolveLigneTarifMode({ IDclient: c.idclient, type: 2, IDreference: l.ref, IDcolori: l.coloris })
    return !!m && m.tarif_mode !== 'contrat'
  }))
  candidats = candidats.filter((_, i) => offrables[i])
  if (candidats.length === 0) return null

  const ecruPret = f.nbEcruLibre > 0 && f.expedie + f.pret + f.ecruLibre >= l.quantite * SEUIL_EXPEDIE
  const attente = await dernierJourReponse(
    { id: l.id, typeKind: 2, refId: l.ref, coloriId: l.coloris, unite: l.unite, quantite: l.quantite },
    { delai: l.delai, ecruPret, minJ: REPONSE_MIN_J, maxJ: REPONSE_MAX_J })
  // No time to wait: the client may still answer fast, but the line's dyeing is not held for it.
  const max = attente ?? ajouterJoursOuvres(aujourdhuiYmd(), REPONSE_MIN_J)
  const proposee = ajouterJoursOuvres(aujourdhuiYmd(), REPONSE_PROPOSEE_J)

  const [labels, noms] = await Promise.all([
    resolveLineLabels([l.coloris, ...candidats.map((c) => c.idcolori)].map((IDcolori) => ({ IDreference: l.ref, IDcolori, type_kind: 2 }))),
    resolveClientNames(candidats.map((c) => c.idclient)),
  ])
  return {
    article: [resolveRefLabel(labels, l.ref, 2).label, resolveColorisLabel(labels, l.coloris, 2, l.ref)].filter(Boolean).join(' - '),
    kg, palier,
    // While its yarn is still to come, a date on the dyeing would also hide « to knit » once it is in.
    tenable: !!attente && (ecruPret || statutLigneClient(f, '').etat === 'tricotage'),
    reponse_proposee: proposee < max ? proposee : max,
    reponse_max: max,
    candidats: candidats.map((c) => ({
      ...c, nom: noms.get(c.idclient) ?? `Client ${c.idclient}`,
      autre_coloris: autres.has(c.idclient) ? resolveColorisLabel(labels, c.idcolori, 2, l.ref) : null,
      // Its margin is negotiated on the coloris it buys: the standard price of this one is not its price.
      exemple: !tarifs.get(c.idclient)?.coefficient,
    })),
  }
}

teintureGroupeeRouter.get('/:id/teinture-groupee', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) { res.status(400).json({ error: 'Invalid ID' }); return }
    const cmd = await commandeAGrouper(id)
    if (!cmd || cmd.lignes.length === 0) { res.json({ lignes: [] }); return }
    const [faits, invitations] = await Promise.all([faitsDe(cmd.lignes), invitationsLignes(cmd.lignes.map((l) => l.id))])
    const avant = cmd.lignes.filter((l) => AVANT_TEINTURE.has(statutLigneClient(faits.get(l.id)!, '').etat))
    const invitees = (ligneId: number) => invitations.filter((i) => i.idligne === ligneId)
    // One proposal per article: an order split over several dates proposes its earliest line only.
    const vus = new Set<string>()
    const out: { ligne_id: number; proposition: Proposition | null; invitations: Invitation[]; article: string }[] = []
    for (const l of avant) {
      const cle = `${l.ref}-${l.coloris}`
      const deja = invitees(l.id)
      const p = vus.has(cle) ? null : await proposition(l, faits.get(l.id)!, cmd.idclient)
      vus.add(cle)
      if (!p && deja.length === 0) continue
      out.push({ ligne_id: l.id, proposition: p, invitations: deja, article: p?.article ?? '' })
    }
    const sansArticle = avant.filter((l) => out.some((o) => o.ligne_id === l.id && !o.article))
    const [labels, noms] = await Promise.all([
      resolveLineLabels(sansArticle.map((l) => ({ IDreference: l.ref, IDcolori: l.coloris, type_kind: 2 }))),
      resolveClientNames(out.flatMap((o) => o.invitations.map((i) => i.idclient))),
    ])
    for (const l of sansArticle) {
      out.find((o) => o.ligne_id === l.id)!.article =
        [resolveRefLabel(labels, l.ref, 2).label, resolveColorisLabel(labels, l.coloris, 2, l.ref)].filter(Boolean).join(' - ')
    }
    res.json({ lignes: out.map((o) => ({ ...o, invitations: o.invitations.map((i) => ({ ...i, nom: noms.get(i.idclient) ?? `Client ${i.idclient}` })) })) })
  } catch (err) {
    console.error('Error building the grouped dyeing card:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const PLUS_PROPOSE = 'Ce client ne peut plus être invité : la commande a avancé, ou il a déjà été sollicité. Rouvrez la commande.'

/** The line and the client still proposed, checked again before the mail is prepared and before it leaves
 *  (sends the error itself). */
async function invitable(req: Request, res: Response, reponse: unknown): Promise<{ id: number; ligneId: number; ref: number; coloris: number; p: Proposition; c: Proposition['candidats'][number]; reponseLe: string } | null> {
  const id = parseInt(req.params.id, 10)
  const ligneId = parseInt(req.params.ligneId, 10)
  const idclient = parseInt(req.params.idclient, 10)
  if (isNaN(id) || isNaN(ligneId) || isNaN(idclient) || typeof reponse !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(reponse)) {
    res.status(400).json({ error: 'Invalid parameters' }); return null
  }
  const cmd = await commandeAGrouper(id)
  const l = cmd?.lignes.find((x) => x.id === ligneId)
  const f = l && (await faitsDe([l])).get(l.id)
  const p = l && f && AVANT_TEINTURE.has(statutLigneClient(f, '').etat) ? await proposition(l, f, cmd!.idclient) : null
  const c = p?.candidats.find((x) => x.idclient === idclient)
  if (!p || !c) { res.status(409).json({ error: 'plus_propose', message: PLUS_PROPOSE }); return null }
  const reponseLe = reponse.replace(/-/g, '')
  if (reponseLe <= aujourdhuiYmd() || reponseLe > p.reponse_max) {
    res.status(409).json({ error: 'reponse_hors_delai', message: 'Cette date de réponse ne laisse plus le temps de teindre pour le délai de la commande.' }); return null
  }
  return { id, ligneId, ref: l!.ref, coloris: l!.coloris, p, c, reponseLe }
}

teintureGroupeeRouter.get('/:id/teinture-groupee/:ligneId/clients/:idclient/email-defaults', async (req: Request, res: Response) => {
  try {
    const i = await invitable(req, res, req.query.reponse)
    if (!i) return
    const [recipients, exemple] = await Promise.all([
      destinatairesClient(i.c.idclient),
      i.c.exemple
        ? exemplePrix({ idclient: i.c.idclient, idref: i.ref, idcolori: i.coloris, quantite: i.c.quantite, unite: i.c.unite, kgLigne: i.p.kg, autreColoris: i.c.autre_coloris != null })
        : null,
    ])
    res.json({
      recipients,
      ...(i.c.autre_coloris != null
        ? mailOccasion({ article: i.p.article, reponseLe: i.reponseLe, exemple })
        : mailInvitation({ article: i.p.article, dernier: i.c.dernier, reponseLe: i.reponseLe, exemple })),
    })
  } catch (err) {
    console.error('Error preparing a grouped dyeing invitation:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const envoiBody = emailBody.extend({ reponse_le: z.string() })

teintureGroupeeRouter.post('/:id/teinture-groupee/:ligneId/clients/:idclient/email', async (req: Request, res: Response) => {
  try {
    if (!(await requireEditCommandes(req, res))) return
    const userId = req.userId!
    if (await refuseSiEnPreparation(res, parseInt(req.params.id, 10) || 0, 'd’écrire à d’autres clients')) return
    const parsed = envoiBody.safeParse(req.body)
    if (!parsed.success) { res.status(400).json({ error: 'Validation failed', details: parsed.error.issues }); return }
    const d = parsed.data
    const i = await invitable(req, res, d.reponse_le)
    if (!i) return

    const [u] = await fixEncoding(await query<{ prenom: string | null; nom: string | null }>(
      `SELECT IDutilisateur, prenom, nom FROM utilisateur WHERE IDutilisateur = ${userId}`), 'utilisateur', 'IDutilisateur', ['prenom', 'nom'])
    if (d.dev_skip_send === true && ALLOW_DEV_SKIP_SEND) {
      console.log(`[dev-skip-send] teinture groupée, ligne ${i.ligneId}: fake send to ${d.to.join(', ')}`)
    } else {
      const from = await getUserEmail(userId)
      if (!from) {
        res.status(400).json({ error: 'no_sender_email', message: "Aucune adresse email n'est associée à votre compte. Un administrateur doit en définir une dans Paramètres › Utilisateurs." })
        return
      }
      const nom = [u?.prenom, u?.nom].map((s) => (s ?? '').trim()).filter(Boolean).join(' ')
      await sendMail({
        from, fromName: nom ? `${nom} - ETS Malterre` : 'ETS Malterre', to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, body: d.body,
        attachments: d.extra_attachments?.map((a) => ({ filename: a.filename, content: Buffer.from(a.content_base64, 'base64'), contentType: a.content_type })),
      })
    }

    // The mail is gone: what follows never answers an error that would make the user send it twice.
    let tenue = false
    try {
      const qui = { parId: userId, par: await nomUtilisateur(userId) }
      await noterInvitation({ ligneId: i.ligneId, idclient: i.c.idclient, reponseLe: i.reponseLe, adresses: [...d.to, ...(d.cc ?? []), ...(d.bcc ?? [])], ...qui })
      // The dyeing waits for the answer (« Planifier », red again that day), unless it already waits longer.
      if (i.p.tenable) {
        const actuel = (await datesLancement([i.ligneId])).get(i.ligneId)
        if (!actuel || actuel.date < i.reponseLe) await fixerDateLancement({ ligneId: i.ligneId, date: i.reponseLe, etape: 'ennoblissement', ...qui })
        tenue = true
      }
    } catch (e) {
      console.error(`Grouped dyeing invitation sent but not noted (line ${i.ligneId}, client ${i.c.idclient}):`, e)
    }
    res.json({ ok: true, tenue })
  } catch (err) {
    console.error('Error sending a grouped dyeing invitation:', err)
    res.status(500).json({ error: 'send_failed', message: err instanceof Error ? err.message : 'Internal server error' })
  }
})
