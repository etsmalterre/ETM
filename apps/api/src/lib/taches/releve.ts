// The relevé of the red families: read what is red now, write the register.
//
// Two callers, one function:
//   - the automate « Tâches rouges » (lib/automates/taches-rouges/), every
//     10 minutes in production, so that `depuis` is right even when nobody has
//     the app open (the 2-working-day rule counts from it);
//   - the notification feed (routes/abonnements.ts), which asks for the
//     families it is about to show to be FRESH: a person who has just handled
//     an order must not find it still red in the bell. Memoised 60 s per
//     family, like the legacy detectors (lib/abonnements.ts).
//
// The memo is forgotten by every successful write (`oublierApresEcriture`,
// LIVA #1412): Isabelle handled a red order, it turned neutral, and the bell
// and the menus' bubbles kept it until a reload — the web refetches the feed
// right after a write, and the memo served the relevé of before.
//
// A family that fails to read leaves its register rows untouched: yesterday's
// red is better than an emptied family (and its `depuis` are kept).

import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { synchroniser } from './registre.js'
import type { SourceRouge } from './sources.js'

const FRAICHEUR_MS = 60_000

/** Last successful relevé of each family (ms). */
const releveLe = new Map<string, number>()
/** A relevé under way, with the generation it started in: two readers arriving together share it. */
const enCours = new Map<string, { generation: number; p: Promise<number> }>()
/** Bumped by every forget: a relevé started before a write neither marks itself fresh nor is joined. */
let generation = 0

/** Read one family and write its register. Returns how many items are red. Throws when the read fails. */
export function relever(source: SourceRouge): Promise<number> {
  const deja = enCours.get(source.cle)
  if (deja && deja.generation === generation) return deja.p
  const gen = generation
  const p = (async () => {
    const relevees = await source.relever()
    await synchroniser(source.cle, relevees)
    // Read before a write that landed meanwhile: written, but not fresh.
    if (gen === generation) releveLe.set(source.cle, Date.now())
    return relevees.length
  })().finally(() => { if (enCours.get(source.cle)?.p === p) enCours.delete(source.cle) })
  enCours.set(source.cle, { generation: gen, p })
  return p
}

/** Make sure the register of these families is at most a minute old. Never throws:
 *  a family that cannot be read is logged and keeps what the register had. */
export async function assurerFrais(sources: readonly SourceRouge[]): Promise<void> {
  const maintenant = Date.now()
  await Promise.all(sources
    .filter((s) => maintenant - (releveLe.get(s.cle) ?? 0) > FRAICHEUR_MS)
    .map((s) => relever(s).catch((err) => { console.error(`[taches] relevé « ${s.cle} » failed:`, err) })))
}

/** Forget the memo: the next read hits the lists (the feed's refresh button, every write). */
export function oublierReleves(): void {
  releveLe.clear()
  generation++
}

const ECRITURES = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
/** Writes that move no red: machines, the dashboard layout, the feed itself, tickets, sessions. */
const SANS_EFFET = [/^\/api\/recorder\//, /^\/api\/user-profiles/, /^\/api\/abonnements/, /^\/api\/tickets/, /^\/api\/auth\//]

/** Any successful write of a person may turn a red item neutral (or the reverse): which family it
 *  touches is not worth guessing — a shipment, a reservation, a lot move client orders too. */
export function oublierApresEcriture(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!ECRITURES.has(req.method)) return next()
    const chemin = req.originalUrl.split('?')[0]
    if (SANS_EFFET.some((r) => r.test(chemin))) return next()
    // Forgotten BEFORE the response leaves (not on 'finish'): the web refetches the feed as soon
    // as it reads the answer, and must find the memo already gone.
    const end = res.end.bind(res) as (...a: unknown[]) => Response
    res.end = ((...a: unknown[]) => {
      if (res.statusCode < 400) oublierReleves()
      return end(...a)
    }) as Response['end']
    next()
  }
}
