// The red bubble of a menu, a tab or the bell: how many of the person's tasks are there (§41 red).
// Nothing at 0. `point`: a bare dot (the collapsed sidebar, where a number has no room).

import { cn } from '@/lib/utils'

export function TacheBulle({ count, point = false, className }: { count: number; point?: boolean; className?: string }) {
  if (count <= 0) return null
  const titre = `${count} tâche${count > 1 ? 's' : ''} à faire`
  if (point) {
    return <span title={titre} className={cn('h-2.5 w-2.5 rounded-full bg-destructive ring-2 ring-primary', className)} />
  }
  return (
    <span
      title={titre}
      className={cn(
        'inline-flex h-4 min-w-4 flex-shrink-0 items-center justify-center rounded-full bg-destructive px-1',
        'text-[10px] font-bold leading-none tabular-nums text-white shadow-sm',
        className,
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}
