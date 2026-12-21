// Déstockage of a finished roll (Vincent 2026-12-21, API lib/destockage.ts):
// a discount, a reason and a sentence the client will read. One family for
// Finis › Stock (drawer, « Édition groupée », list) and Clients › Commandes.
//
// Every roll in déstockage is meant for the espace client: there is no
// « visible » switch. A roll flagged before the discount existed has none yet:
// it reads « À fixer », in neutral (it blocks nobody).

import { useId } from 'react'
import { BadgePercent } from 'lucide-react'
import { PopoverSelect } from '@/components/ui/popover-select'
import { cn } from '@/lib/utils'

/** Same keys as the API's MOTIFS_DESTOCKAGE (and the CHECK of migration 0128). */
export const MOTIFS_DESTOCKAGE = [
  { id: 1, cle: 'fin_de_serie', primary: 'Fin de série' },
  { id: 2, cle: 'surstock', primary: 'Surstock' },
  { id: 3, cle: 'defaut_aspect', primary: 'Défaut d’aspect' },
  { id: 4, cle: 'hors_tolerance', primary: 'Hors tolérance' },
]
/** The only discounts (Vincent 2026-12-21: no free field). Same list as the API's REMISES. */
const REMISES = [20, 30, 50]
const NOTE_MAX = 300

export const libelleMotif = (cle: string | null | undefined) =>
  MOTIFS_DESTOCKAGE.find((m) => m.cle === cle)?.primary ?? ''

export interface SaisieDestockage {
  actif: boolean
  remise: string
  motif: string
  note: string
}

export const DESTOCKAGE_VIDE: SaisieDestockage = { actif: false, remise: '', motif: '', note: '' }

export interface RouleauDestockage {
  destockage?: number | null
  destockage_remise?: number | null
  destockage_motif?: string | null
  destockage_note?: string | null
}

export function saisieDepuis(r: RouleauDestockage): SaisieDestockage {
  const remise = Number(r.destockage_remise) || 0
  return {
    actif: !!r.destockage,
    remise: remise > 0 ? String(remise) : '',
    motif: r.destockage_motif ?? '',
    note: r.destockage_note ?? '',
  }
}

/** What several rolls share, to open « Édition groupée » on their real state:
 *  in déstockage only when they ALL are, each field only when it is the same everywhere. */
export function saisieCommune(rouleaux: RouleauDestockage[]): { valeur: SaisieDestockage; nbActifs: number; differents: boolean } {
  const saisies = rouleaux.map(saisieDepuis)
  const nbActifs = saisies.filter((s) => s.actif).length
  if (nbActifs === 0 || nbActifs < saisies.length) return { valeur: DESTOCKAGE_VIDE, nbActifs, differents: false }
  const premier = saisies[0]
  const commun = (k: 'remise' | 'motif' | 'note') => (saisies.every((s) => s[k] === premier[k]) ? premier[k] : '')
  const valeur = { actif: true, remise: commun('remise'), motif: commun('motif'), note: commun('note') }
  return { valeur, nbActifs, differents: saisies.some((s) => !memeDestockage(s, valeur)) }
}

export const memeDestockage = (a: SaisieDestockage, b: SaisieDestockage) =>
  a.actif === b.actif
  && (!a.actif || (a.remise === b.remise && a.motif === b.motif && a.note.trim() === b.note.trim()))

/** Same rule as the API's validerDestockage; null when it can be saved. */
export function erreurDestockage(s: SaisieDestockage): string | null {
  if (!s.actif) return null
  if (!REMISES.includes(Number(s.remise))) return 'Déstockage : choisissez la remise.'
  if (!libelleMotif(s.motif)) return 'Déstockage : choisissez la raison.'
  return null
}

export const corpsDestockage = (s: SaisieDestockage) =>
  s.actif ? { actif: true, remise: Number(s.remise), motif: s.motif, note: s.note.trim() } : { actif: false }

/** « −30 % », or « À fixer » while no discount is decided. Nothing on a roll that is not in déstockage. */
export function DestockageBadge({ rouleau, className }: { rouleau: RouleauDestockage; className?: string }) {
  if (!rouleau.destockage) return null
  const remise = Number(rouleau.destockage_remise) || 0
  const details = [libelleMotif(rouleau.destockage_motif), (rouleau.destockage_note ?? '').trim()].filter(Boolean).join(' · ')
  return (
    <span
      title={remise > 0 ? `En déstockage à −${remise} %${details ? ` : ${details}` : ''}` : 'En déstockage, remise à fixer'}
      className={cn(
        'inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0 text-[10px] font-semibold tabular-nums whitespace-nowrap',
        remise > 0 ? 'border-primary/25 bg-primary/10 text-primary' : 'border-stone-300 bg-stone-100 text-stone-600',
        className,
      )}
    >
      <BadgePercent className="h-2.5 w-2.5 flex-shrink-0" />
      {remise > 0 ? `−${remise} %` : 'À fixer'}
    </span>
  )
}

/** Discount, reason and message: the fields shown once the roll is in déstockage. */
export function DestockageChamps({ valeur, onChange }: {
  valeur: SaisieDestockage
  onChange: (v: SaisieDestockage) => void
}) {
  const id = useId()
  const champ = 'text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring'
  return (
    <div className="space-y-2.5">
      <div>
        <p className="text-xs text-muted-foreground mb-1">Remise</p>
        <div className="flex items-center gap-1.5">
          {REMISES.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={valeur.remise === String(r)}
              onClick={() => onChange({ ...valeur, remise: String(r) })}
              className={cn(
                'h-8 px-2.5 rounded-md border text-sm font-medium tabular-nums transition-colors cursor-pointer',
                valeur.remise === String(r)
                  ? 'bg-accent text-accent-foreground border-accent'
                  : 'bg-white border-input hover:bg-accent/10 hover:text-accent',
              )}
            >
              {r} %
            </button>
          ))}
        </div>
      </div>
      <div>
        <p className="text-xs text-muted-foreground mb-1">Raison</p>
        <PopoverSelect
          options={MOTIFS_DESTOCKAGE}
          value={MOTIFS_DESTOCKAGE.find((m) => m.cle === valeur.motif)?.id ?? 0}
          onChange={(n: number) => onChange({ ...valeur, motif: MOTIFS_DESTOCKAGE.find((m) => m.id === n)?.cle ?? '' })}
          emptyLabel="Choisir…"
          size="sm"
        />
      </div>
      <div>
        <label htmlFor={`${id}-note`} className="block text-xs text-muted-foreground mb-1">Message au client (facultatif)</label>
        <textarea
          id={`${id}-note`}
          rows={2}
          maxLength={NOTE_MAX}
          value={valeur.note}
          onChange={(e) => onChange({ ...valeur, note: e.target.value })}
          placeholder="Ex. : légère variation de teinte d’un rouleau à l’autre"
          className={cn(champ, 'w-full px-2.5 py-1.5 resize-none')}
        />
      </div>
    </div>
  )
}
