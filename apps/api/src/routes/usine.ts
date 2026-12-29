// Console Administration › Usine: when the factory is closed (Vincent
// 2026-12-29). Mounted on /api/usine behind `exigerMenuConsole('usine')`: the
// menu's grant is the whole right, reads and writes. ONE calendar for the
// building, no company in the path. Rules and readers: lib/fermetures-usine.ts.
//
//   GET    /calendrier[?annee=]   every closure (oldest first, each with the
//                                 working days it takes and the day the
//                                 factory is back), the public holidays
//                                 of `annee` (this year by default), and
//                                 today's state: open or not, and the day the
//                                 factory is back
//   POST   /fermetures            { du, au, motif? }  YYYYMMDD
//   PUT    /fermetures/:id        the same body
//   DELETE /fermetures/:id
//
// Errors are `{ error: '<French sentence>' }`: the screen shows it as is.

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import { aujourdhuiParis } from '../lib/rh-depart.js'
import { ajouterJoursOuvres, estOuvre, joursFeries, nomsFeries, type Periode } from '../lib/jours-ouvres.js'
import {
  ajouterFermetureUsine, fermeturesUsine, modifierFermetureUsine, refusFermeture, supprimerFermetureUsine,
  type FermetureUsine,
} from '../lib/fermetures-usine.js'
import { nomUtilisateur } from '../lib/stock-fini-mesures.js'

export const usineRouter: RouterType = Router()

const DAY = 86_400_000
const versMs = (ymd: string) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8))
const versYmd = (ms: number) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '')

/** Working days a closure takes: its days that are neither a weekend nor a
 *  public holiday. */
function joursOuvresDe(f: Periode): number {
  let n = 0
  for (let t = versMs(f.du); t <= versMs(f.au); t += DAY) if (estOuvre(versYmd(t))) n++
  return n
}

/** Why the factory is shut on `jour`, or null when it works. */
function raisonFermee(jour: string, fermetures: readonly FermetureUsine[]): { raison: 'fermeture' | 'ferie' | 'weekend'; motif: string | null } | null {
  const f = fermetures.find((x) => jour >= x.du && jour <= x.au)
  if (f) return { raison: 'fermeture', motif: f.motif }
  if (joursFeries(+jour.slice(0, 4)).has(jour)) {
    return { raison: 'ferie', motif: nomsFeries(+jour.slice(0, 4)).find((x) => x.jour === jour)?.nom ?? null }
  }
  const dow = new Date(versMs(jour)).getUTCDay()
  return dow === 0 || dow === 6 ? { raison: 'weekend', motif: null } : null
}

usineRouter.get('/calendrier', async (req: Request, res: Response) => {
  try {
    const aujourdhui = aujourdhuiParis().replace(/-/g, '')
    const demandee = parseInt(String(req.query.annee ?? ''), 10)
    const annee = demandee >= 2000 && demandee <= 2100 ? demandee : +aujourdhui.slice(0, 4)
    const fermetures = await fermeturesUsine()
    const fermee = raisonFermee(aujourdhui, fermetures)
    res.json({
      aujourdhui,
      annee,
      feries: nomsFeries(annee),
      // `reprise`: the first day the factory works after the closure.
      fermetures: fermetures.map((f) => ({ ...f, joursOuvres: joursOuvresDe(f), reprise: ajouterJoursOuvres(f.au, 1, fermetures) })),
      etat: {
        ouverte: !fermee,
        ...(fermee ?? {}),
        // The first day the factory works again (today when it is open).
        reprise: fermee ? ajouterJoursOuvres(aujourdhui, 1, fermetures) : aujourdhui,
        // The next closure still to come, when the factory is open.
        prochaine: fermetures.find((f) => f.du > aujourdhui) ?? null,
      },
    })
  } catch (err) {
    console.error('Error reading the factory calendar:', err)
    res.status(500).json({ error: 'Lecture du calendrier impossible.' })
  }
})

const corps = z.object({
  du: z.string().regex(/^\d{8}$/),
  au: z.string().regex(/^\d{8}$/),
  motif: z.string().trim().max(120).optional().nullable(),
})

/** The body checked against the other closures; answers the refusal itself. */
async function lireCorps(req: Request, res: Response, saufId?: number): Promise<{ du: string; au: string; motif: string | null } | null> {
  const parsed = corps.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: 'Dates attendues : début et fin de la fermeture.' }); return null }
  const f = { du: parsed.data.du, au: parsed.data.au, motif: parsed.data.motif?.trim() || null }
  const autres = (await fermeturesUsine()).filter((x) => x.id !== saufId)
  const refus = refusFermeture(f, autres)
  if (refus) { res.status(400).json({ error: refus }); return null }
  return f
}

const auteur = async (req: Request) => (req.userId ? await nomUtilisateur(req.userId) : null)

usineRouter.post('/fermetures', async (req: Request, res: Response) => {
  try {
    const f = await lireCorps(req, res)
    if (!f) return
    res.status(201).json({ id: await ajouterFermetureUsine(f, await auteur(req)) })
  } catch (err) {
    console.error('Error adding a factory closure:', err)
    res.status(500).json({ error: 'Enregistrement impossible.' })
  }
})

usineRouter.put('/fermetures/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (!(id > 0)) { res.status(404).json({ error: 'Fermeture introuvable.' }); return }
    const f = await lireCorps(req, res, id)
    if (!f) return
    if (!(await modifierFermetureUsine(id, f, await auteur(req)))) { res.status(404).json({ error: 'Fermeture introuvable.' }); return }
    res.json({ ok: true })
  } catch (err) {
    console.error('Error changing a factory closure:', err)
    res.status(500).json({ error: 'Enregistrement impossible.' })
  }
})

usineRouter.delete('/fermetures/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10)
    if (!(id > 0) || !(await supprimerFermetureUsine(id))) { res.status(404).json({ error: 'Fermeture introuvable.' }); return }
    res.json({ ok: true })
  } catch (err) {
    console.error('Error deleting a factory closure:', err)
    res.status(500).json({ error: 'Suppression impossible.' })
  }
})
