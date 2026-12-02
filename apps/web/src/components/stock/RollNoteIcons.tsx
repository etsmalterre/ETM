import { AlertTriangle, MessageSquare } from 'lucide-react'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

// A roll's notes as small hover icons on the right of its card, the text in
// the tooltip — keeps a list of rolls compact where full-width banners would
// double its height. Shared by Clients › Commandes (Affectation drawer) and
// Transferts (bon lines + picker, #1297) so a roll reads the same everywhere.
// Both are <button>s: on the factory touchscreen a tap focuses them, which is
// what opens the tooltip there, and the click never reaches the row behind.

/** One author's text in a tooltip (LIVA #1424): a fini roll carries notes from
 *  several hands — the knitter's on its écru, the dyer's, Malterre's — and the
 *  tooltip names each. */
export interface RollNoteSource {
  label: string
  text?: string | null
}

const sourcesNonVides = (sources: readonly RollNoteSource[] | undefined) =>
  (sources ?? []).map((s) => ({ label: s.label, text: (s.text ?? '').trim() })).filter((s) => s.text.length > 0)

/** A fini roll's observations, by author: the knitter's on its écru, then Malterre's own note. */
export function observationsFini(r: { observations?: string | null; observations_tricoteur?: string | null }): RollNoteSource[] {
  return [
    { label: 'Tricoteur', text: r.observations_tricoteur },
    { label: 'Malterre', text: r.observations },
  ]
}

/** A fini roll's defects, by author: the visitage of its écru, then the dyer's report. */
export function defautsFini(r: { observation_sst?: string | null; defauts_tricoteur?: string | null }): RollNoteSource[] {
  return [
    { label: 'Tricoteur', text: r.defauts_tricoteur },
    { label: 'Ennoblisseur', text: r.observation_sst },
  ]
}

/** The tooltip's texts: bare when `text` is given, one labelled block per author otherwise. */
function TexteNotes({ text, sources }: { text: string; sources: Array<{ label: string; text: string }> }) {
  if (sources.length === 0) return text.length > 0 ? <p className="text-sm font-normal whitespace-pre-line">{text}</p> : null
  return (
    <div className="space-y-1.5">
      {sources.map((s) => (
        <div key={s.label}>
          <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground whitespace-nowrap">{s.label}</p>
          <p className="text-sm font-normal whitespace-pre-line">{s.text}</p>
        </div>
      ))}
    </div>
  )
}

/** Red triangle: 2e choix and/or the defect text (fini: by author, `defautsFini`,
 *  écru: the visitage defects). Renders nothing when there is neither. */
export function RollDefautsIcon({ secondChoix = false, text, sources }: {
  secondChoix?: boolean
  text?: string | null
  /** Several authors (a fini roll): each text under its label. */
  sources?: readonly RollNoteSource[]
}) {
  const parSource = sourcesNonVides(sources)
  const defauts = parSource.length > 0 ? '' : (text ?? '').trim()
  if (!secondChoix && defauts.length === 0 && parSource.length === 0) return null
  return (
    <Tooltip
      side="left"
      content={
        <div className="w-max max-w-[320px] space-y-1.5 py-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-red-700 whitespace-nowrap">
            Défauts
          </p>
          {secondChoix && (
            <p className="text-xs font-bold uppercase tracking-wide text-red-700">2e choix</p>
          )}
          <TexteNotes text={defauts} sources={parSource} />
        </div>
      }
    >
      <button
        type="button"
        aria-label="Défauts"
        onClick={(e) => e.stopPropagation()}
        className="h-6 w-6 rounded-md flex items-center justify-center flex-shrink-0 cursor-pointer border border-red-200 bg-red-50 hover:bg-red-100 transition-colors"
      >
        <AlertTriangle className="h-3.5 w-3.5 text-red-600" />
      </button>
    </Tooltip>
  )
}

/** Blue bubble: the roll's free-text observations (fini: by author, `observationsFini`).
 *  `onClick` makes it the edit affordance (Clients › Commandes); without it the
 *  icon only shows the text. Renders nothing when the roll has no observations. */
export function RollObservationsIcon({ text, sources, onClick }: {
  text?: string | null
  /** Several authors (a fini roll): each text under its label. */
  sources?: readonly RollNoteSource[]
  onClick?: () => void
}) {
  const parSource = sourcesNonVides(sources)
  const obs = parSource.length > 0 ? '' : (text ?? '').trim()
  if (obs.length === 0 && parSource.length === 0) return null
  return (
    <Tooltip
      side="left"
      content={
        <div className="w-max max-w-[320px] space-y-1.5 py-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-blue-700 whitespace-nowrap">
            Observations
          </p>
          <TexteNotes text={obs} sources={parSource} />
        </div>
      }
    >
      <button
        type="button"
        aria-label="Observations"
        onClick={(e) => { e.stopPropagation(); onClick?.() }}
        className={cn(
          // A hand on every tooltip trigger, clickable or not (Vincent 2026-11-30).
          'h-6 w-6 rounded-md flex items-center justify-center flex-shrink-0 cursor-pointer border border-blue-200 bg-blue-50 transition-colors',
          onClick && 'hover:bg-blue-100',
        )}
      >
        <MessageSquare className="h-3.5 w-3.5 text-blue-600" />
      </button>
    </Tooltip>
  )
}
