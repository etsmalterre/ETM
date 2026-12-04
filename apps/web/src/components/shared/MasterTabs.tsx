// The master tabs of a « Classeur » (mps_designer § 39): the ONE way to put a
// row of tabs on top of a Fiche's centre panel. A screen imports this, it
// never redraws the row: a hand-drawn variant (a zinc band, tabs stretched to
// the full width, counts in the labels) is how RH drifted from the standard
// on 2026-12-04.
//
// What § 39.3 fixes, and this file carries:
// - gold pill active, tabs sized to their label and left-aligned, on the
//   natural page background; the only chrome is the divider under the row;
// - NO count in a tab label (there is no prop for one, on purpose): a count on
//   a closed tab makes every dataset load on every selection;
// - the tab goes back to the default on every selection change
//   (`useMasterTab`), so one never lands on a stale tab of the previous record;
// - a tab body is a fragment on the page background (`MasterTabBody`), its
//   rows in § 7 styling, without a card whose header repeats the tab's label.

import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

export interface MasterTab<K extends string> {
  key: K
  label: string
  icon: React.ElementType
}

export function MasterTabs<K extends string>({ tabs, active, onChange }: {
  tabs: readonly MasterTab<K>[]
  active: K
  onChange: (key: K) => void
}) {
  return (
    <div className="flex-shrink-0 flex items-center gap-1 border-b border-border/60 pb-2">
      {tabs.map((t) => {
        const Icon = t.icon
        return (
          <button
            key={t.key}
            type="button"
            onClick={() => onChange(t.key)}
            className={cn(
              'flex items-center gap-1.5 px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap',
              active === t.key ? 'bg-accent text-accent-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent/10 hover:text-accent',
            )}
          >
            <Icon className="h-3.5 w-3.5" />{t.label}
          </button>
        )
      })}
    </div>
  )
}

/** The scrolling body under the row, for a tab that is a plain list of rows.
 *  px-1 / pb-1 keep focus rings and hover borders clear of the overflow clip.
 *  A tab that owns its scrolling (an in-screen drawer, § 31) draws its own. */
export function MasterTabBody({ children }: { children: React.ReactNode }) {
  return <div className="flex-1 min-h-0 overflow-auto space-y-2 pt-3 px-1 pb-1">{children}</div>
}

/** The active tab of a Classeur: `defaultTab` (the record's main content)
 *  again whenever another record is selected. `initial` is for a link that
 *  names its tab: it applies to the first record shown, then the rule takes
 *  over. */
export function useMasterTab<K extends string>(
  defaultTab: K,
  recordId: number | null | undefined,
  initial?: K | null,
): [K, (key: K) => void] {
  const [tab, setTab] = useState<K>(initial ?? defaultTab)
  const shown = useRef<number | null>(null)
  useEffect(() => {
    if (recordId == null) return
    if (shown.current !== null && shown.current !== recordId) setTab(defaultTab)
    shown.current = recordId
  }, [recordId, defaultTab])
  return [tab, setTab]
}
