// ── Where the person's tasks are: one count per screen ─────
// The red bubbles of the menus (Vincent 2026-11-30): the bell says how many tasks, the menus say
// where. Read from the bell's own feed (same query, same cache), never a second count:
//   - a task of a family the person subscribed to counts on the screen its link opens;
//   - a reminder, a Superviseur point (handled in the bell) and another person's late task
//     (« Tâches en retard », the direction's view: it carries `chez`) stay in the bell only.
// So the menus' bubbles never add up to more than the bell's.

import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { surEcriture } from '@/lib/api'
import { useHasPermission } from '@/contexts/PermissionsContext'
import { CLE_TACHES, chargerTaches, type FeedResponse, type NotificationRow } from './NotificationsFeed'

/** The count follows the work: read again every 2 minutes and whenever the person comes back to the tab. */
const SONDAGE_MS = 2 * 60_000

/** The person's tasks, the bell's query (one cache entry for the bell, the feed and the menus). */
export function useTaches() {
  // The API refuses the feed without this right (it names client orders and stock levels).
  const autorise = useHasPermission('dashboard_notifications')
  const query = useQuery<FeedResponse>({
    queryKey: CLE_TACHES,
    queryFn: chargerTaches,
    enabled: autorise,
    staleTime: 30_000,
    refetchInterval: SONDAGE_MS,
    refetchOnWindowFocus: true,
    retry: false,
  })
  return { autorise, query }
}

/** Writes that move no task: the feed itself, the dashboard layout, tickets, the session. */
const SANS_EFFET = [/^\/abonnements/, /^\/user-profiles/, /^\/tickets/, /^\/auth\//, /^\/rappels/]
/** A save is often several writes in a row (header, then lines): one recount after the last. */
const REGROUPEMENT_MS = 400

/** Recount the person's tasks after every successful write (LIVA #1412: an order handled stayed red
 *  in the bell and the menus until a reload). The API forgets its memo on the same write
 *  (lib/taches/releve.ts), so the recount reads the lists as they are now. Mount ONCE (the bell). */
export function useRecompterApresEcriture(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    let minuterie: ReturnType<typeof setTimeout> | undefined
    const desabonner = surEcriture((path) => {
      if (SANS_EFFET.some((r) => r.test(path))) return
      clearTimeout(minuterie)
      minuterie = setTimeout(() => { queryClient.invalidateQueries({ queryKey: CLE_TACHES }) }, REGROUPEMENT_MS)
    })
    return () => { clearTimeout(minuterie); desabonner() }
  }, [queryClient])
}

/** Screen path (no query string) → how many of the person's tasks it holds. */
export function compterParEcran(rows: readonly NotificationRow[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const r of rows) {
    if (r.niveau !== 'rouge' || r.rappel || r.superviseur || r.chez !== undefined || !r.lien) continue
    const ecran = r.lien.split(/[?#]/)[0].replace(/\/+$/, '')
    if (!ecran) continue
    out.set(ecran, (out.get(ecran) ?? 0) + 1)
  }
  return out
}

/** The bubbles of the menus: a screen's count, and a menu's (the sum of its screens). */
export function useTachesParEcran() {
  const { autorise, query } = useTaches()
  const parEcran = autorise ? compterParEcran(query.data?.rows ?? []) : new Map<string, number>()
  return {
    ecran: (href: string) => parEcran.get(href) ?? 0,
    menu: (hrefs: readonly string[]) => hrefs.reduce((n, h) => n + (parEcran.get(h) ?? 0), 0),
  }
}
