import { useCallback, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, IdCard, Loader2, Plus, Search } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SocieteChoix } from '@/components/rh/SocieteChoix'
import { apiFetch } from '@/lib/api'
import { cn } from '@/lib/utils'
import { initiales, nomComplet, photoUrl, type Employe, type SocieteRh } from '@/lib/rh'

export function useEmployes() {
  return useQuery<Employe[]>({ queryKey: ['rh', 'employes'], queryFn: () => apiFetch('/rh/employes'), retry: false })
}

const STORAGE_KEY = 'rh-employe'

/** The selected employee, remembered for the browser tab so coming back to RH
 *  opens the same person. One memory per company: the other company's list
 *  does not hold that person. Read once: the screen remounts when the company
 *  changes (RhEmployes `key`). */
export function useEmployeSelection(societe: SocieteRh): [number | null, (id: number | null) => void] {
  const cle = `${STORAGE_KEY}-${societe}`
  const [id, setId] = useState<number | null>(() => {
    try {
      const v = Number(sessionStorage.getItem(cle))
      return v > 0 ? v : null
    } catch {
      return null
    }
  })
  const select = useCallback((next: number | null) => {
    setId(next)
    try {
      if (next) sessionStorage.setItem(cle, String(next))
      else sessionStorage.removeItem(cle)
    } catch { /* storage unavailable — selection just isn't remembered */ }
  }, [cle])
  return [id, select]
}

/** Remember an employee as the selected one of a company's list, so that a
 *  link from another RH screen (Entretiens) opens the list on that fiche. */
export function memoriserEmploye(societe: SocieteRh, id: number): void {
  try { sessionStorage.setItem(`${STORAGE_KEY}-${societe}`, String(id)) } catch { /* storage unavailable */ }
}

export function filtrerEmployes(employes: Employe[] | undefined, q: string): Employe[] {
  if (!employes) return []
  const s = q.trim().toLowerCase()
  if (!s) return employes
  return employes.filter((e) => `${nomComplet(e)} ${e.poste}`.toLowerCase().includes(s))
}

/** The list's §5 filter: who is still here, who left, everyone. */
export type FiltreEtat = 'actifs' | 'archives' | 'tous'

const FILTRES_ETAT: { key: FiltreEtat; label: string }[] = [
  { key: 'actifs', label: 'Actifs' },
  { key: 'archives', label: 'Archivés' },
  { key: 'tous', label: 'Tous' },
]

/** Archived = the API's `archive` (departure date reached), never a rule of its own here. */
export function filtrerParEtat(employes: Employe[] | undefined, filtre: FiltreEtat): Employe[] | undefined {
  if (!employes || filtre === 'tous') return employes
  return employes.filter((e) => (filtre === 'archives' ? e.archive : !e.archive))
}

export function EmployeList({ societe, onSocieteChange, employes, isLoading, isError, selectedId, onSelect, searchQuery, onSearchChange, filtre, onFiltreChange, onNew, isCreating, isEditing }: {
  societe: SocieteRh
  onSocieteChange: (s: SocieteRh) => void
  employes: Employe[]
  isLoading: boolean
  isError: boolean
  selectedId: number | null
  onSelect: (id: number) => void
  searchQuery: string
  onSearchChange: (q: string) => void
  filtre: FiltreEtat
  onFiltreChange: (f: FiltreEtat) => void
  /** Omitted = no « Nouveau ». */
  onNew?: () => void
  isCreating?: boolean
  isEditing: boolean
}) {
  return (
    <div className="flex flex-col h-full rounded-lg border shadow-sm bg-zinc-100/80">
      <div className="p-3 border-b rounded-t-lg bg-zinc-200/50 space-y-2">
        <SocieteChoix societe={societe} onChange={onSocieteChange} />
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            type="text"
            placeholder="Rechercher..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            autoComplete="off"
            className="w-full h-9 pl-9 pr-3 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
        <div className="flex flex-wrap gap-1">
          {FILTRES_ETAT.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => onFiltreChange(opt.key)}
              className={cn(
                'px-2 py-1 text-xs rounded-md transition-colors flex-grow basis-[calc(33.333%-0.25rem)]',
                filtre === opt.key ? 'bg-accent text-accent-foreground shadow-sm font-medium' : 'text-muted-foreground hover:bg-accent/10',
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex-1 overflow-auto p-3 space-y-2 scrollbar-transparent">
        {isLoading ? (
          <div className="flex items-center justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>
        ) : isError ? (
          <div className="flex flex-col items-center justify-center py-8 text-destructive">
            <AlertCircle className="h-6 w-6 mb-2" />
            <p className="text-sm">Impossible de charger les employés</p>
          </div>
        ) : employes.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
            <IdCard className="h-12 w-12 mb-3 opacity-50" />
            <p className="text-sm">{filtre === 'archives' ? 'Aucun employé archivé' : 'Aucun employé'}</p>
          </div>
        ) : (
          employes.map((e) => (
            <div
              key={e.id}
              onClick={() => onSelect(e.id)}
              className={cn(
                'p-3 border rounded-lg cursor-pointer transition-all flex items-center gap-3',
                selectedId === e.id ? 'border-accent bg-white ring-1 ring-accent' : 'border-border bg-white hover:border-accent/50',
              )}
            >
              <Avatar className="h-9 w-9 text-xs" src={photoUrl(e)} alt={nomComplet(e)} fallback={initiales(e)} />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-sm truncate">{nomComplet(e)}</p>
                {e.poste && <p className="text-xs text-muted-foreground truncate">{e.poste}</p>}
              </div>
              {/* The API's `arretEnCours`: neutral, nobody at Malterre has anything to do. */}
              {e.arretEnCours && (
                <Badge variant="outline" className="text-[10px] py-0 text-muted-foreground flex-shrink-0">En arrêt</Badge>
              )}
              {/* Told apart only where both are listed (« Tous », or a search). */}
              {e.archive && filtre !== 'archives' && (
                <Badge variant="outline" className="text-[10px] py-0 text-muted-foreground flex-shrink-0">Archivé</Badge>
              )}
            </div>
          ))
        )}
      </div>
      <div className="p-3 border-t text-xs text-muted-foreground flex items-center justify-between rounded-b-lg bg-zinc-200/50">
        <span>{employes.length} employé{employes.length !== 1 ? 's' : ''}</span>
        {onNew && !isEditing && (
          <Button size="sm" variant="ghost" onClick={onNew} disabled={isCreating} className="text-accent hover:text-accent hover:bg-accent/10">
            <Plus className="h-3.5 w-3.5 mr-1" />Nouveau
          </Button>
        )}
      </div>
    </div>
  )
}
