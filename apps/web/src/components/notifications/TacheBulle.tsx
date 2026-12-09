// The bubble of a menu, a tab or the bell. Red (`ton` 'tache', the default):
// how many of the person's tasks are there (§41 red). Light grey ('compte',
// Vincent 2026-12-09, Expe's « À faire partir »): a plain count, nothing to do
// (the Malterre rule: no colour without an action). Nothing at 0. `point`: a
// bare dot (the collapsed sidebar, where a number has no room).

import { cn } from '@/lib/utils'

export function TacheBulle({
  count, point = false, ton = 'tache', titre, className,
}: {
  count: number
  point?: boolean
  ton?: 'tache' | 'compte'
  /** The tooltip; default « N tâche(s) à faire ». */
  titre?: string
  className?: string
}) {
  if (count <= 0) return null
  const tooltip = titre ?? `${count} tâche${count > 1 ? 's' : ''} à faire`
  const couleur = ton === 'compte' ? 'bg-zinc-200 text-zinc-700' : 'bg-destructive text-white'
  if (point) {
    return <span title={tooltip} className={cn('h-2.5 w-2.5 rounded-full ring-2 ring-primary', couleur, className)} />
  }
  return (
    <span
      title={tooltip}
      className={cn(
        'inline-flex h-4 min-w-4 flex-shrink-0 items-center justify-center rounded-full px-1',
        'text-[10px] font-bold leading-none tabular-nums shadow-sm',
        couleur,
        className,
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}
