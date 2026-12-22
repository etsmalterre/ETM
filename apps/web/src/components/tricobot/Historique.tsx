// The Tricobot chatbot's history, in place of the conversation (Vincent
// 2026-12-22): the person's past conversations, to reopen and go on with, and
// what Tricobot remembers of them. Theirs only, erased after a year; the API
// answers nothing in « Voir comme » (the button is not shown then).
//
// API: /api/tricobot-conversation/fils and /souvenirs.

import { useDeferredValue, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, MessageSquare, Search, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { apiFetch } from '@/lib/api'
import { cn } from '@/lib/utils'
import { groupesParJour, quand } from './dates-historique'

export interface Fil { id: number; titre: string; modifieLe: string }
interface Souvenir { id: number; texte: string; creeLe: string }
type ASupprimer = { quoi: 'fils' | 'souvenirs'; id: number; libelle: string }

const CLE = ['tricobot-conversation', 'historique'] as const

export function Historique({ ouvertId, onOuvrir, onSupprime }: { ouvertId?: number; onOuvrir: (id: number) => void; onSupprime: (id: number) => void }) {
  const queryClient = useQueryClient()
  const [recherche, setRecherche] = useState('')
  const q = useDeferredValue(recherche.trim())
  const [cible, setCible] = useState<ASupprimer | null>(null)

  const fils = useQuery({
    queryKey: [...CLE, 'fils', q],
    queryFn: () => apiFetch<Fil[]>(`/tricobot-conversation/fils?q=${encodeURIComponent(q)}`),
    placeholderData: keepPreviousData,
    staleTime: 0,
  })
  const souvenirs = useQuery({
    queryKey: [...CLE, 'souvenirs'],
    queryFn: () => apiFetch<Souvenir[]>('/tricobot-conversation/souvenirs'),
    staleTime: 0,
  })
  const supprimer = useMutation({
    mutationFn: (c: ASupprimer) => apiFetch(`/tricobot-conversation/${c.quoi}/${c.id}`, { method: 'DELETE' }),
    onSuccess: (_r, c) => {
      if (c.quoi === 'fils') onSupprime(c.id)
      setCible(null)
      void queryClient.invalidateQueries({ queryKey: CLE })
    },
  })
  const demander = (c: ASupprimer) => { supprimer.reset(); setCible(c) }

  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-b-lg bg-zinc-100">
      <div className="flex-shrink-0 border-b border-border/60 bg-zinc-200/50 p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input autoFocus value={recherche} onChange={(e) => setRecherche(e.target.value)} placeholder="Chercher dans mes conversations…" className="bg-white pl-9" />
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 scrollbar-transparent">
        {fils.isPending ? (
          <Loader2 className="mx-auto h-5 w-5 animate-spin text-accent" />
        ) : fils.isError ? (
          <p className="text-sm text-destructive">L’historique n’a pas pu être lu. Réessaie dans un instant.</p>
        ) : fils.data.length === 0 ? (
          <p className="text-sm italic text-muted-foreground">{q ? 'Aucune conversation trouvée' : 'Aucune conversation pour l’instant'}</p>
        ) : (
          groupesParJour(fils.data, new Date()).map((g) => (
            <section key={g.titre}>
              <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">{g.titre}</h3>
              <ul className="space-y-1">
                {g.fils.map((f) => (
                  <li key={f.id} className="group relative">
                    <button
                      type="button"
                      onClick={() => onOuvrir(f.id)}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-lg border border-border/60 bg-card py-2 pl-3 pr-11 text-left text-sm shadow-sm transition-colors hover:border-primary/40',
                        f.id === ouvertId && 'border-primary/50 bg-primary/5',
                      )}
                    >
                      <MessageSquare className="h-4 w-4 flex-shrink-0 text-accent" />
                      <span className="min-w-0 flex-1 truncate">{f.titre}</span>
                      <span className="flex-shrink-0 text-xs tabular-nums text-muted-foreground">{quand(f.modifieLe, new Date())}</span>
                    </button>
                    <Supprimer titre="Supprimer la conversation" onClick={() => demander({ quoi: 'fils', id: f.id, libelle: f.titre })} />
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}

        {!q && !!souvenirs.data?.length && (
          <section>
            <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">Ce que je retiens de toi</h3>
            <ul className="space-y-1">
              {souvenirs.data.map((s) => (
                <li key={s.id} className="group relative rounded-lg border border-border/60 bg-card py-2 pl-3 pr-11 text-sm shadow-sm">
                  {s.texte}
                  <Supprimer titre="Oublier" onClick={() => demander({ quoi: 'souvenirs', id: s.id, libelle: s.texte })} />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <p className="flex-shrink-0 border-t border-border/60 px-4 py-2 text-xs text-muted-foreground">
        Visible par toi seul. Une conversation s’efface un an après son dernier message.
      </p>

      <ConfirmDialog
        open={!!cible}
        title={cible?.quoi === 'souvenirs' ? 'Oublier ceci ?' : 'Supprimer la conversation ?'}
        description={cible ? `« ${cible.libelle} »` : undefined}
        confirmLabel={cible?.quoi === 'souvenirs' ? 'Oublier' : 'Supprimer'}
        isPending={supprimer.isPending}
        error={supprimer.isError ? 'La suppression n’a pas marché. Réessaie dans un instant.' : null}
        onConfirm={() => cible && supprimer.mutate(cible)}
        onCancel={() => setCible(null)}
      />
    </div>
  )
}

function Supprimer({ titre, onClick }: { titre: string; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      title={titre}
      aria-label={titre}
      onClick={onClick}
      className="absolute right-1.5 top-1/2 h-7 w-7 -translate-y-1/2 text-muted-foreground opacity-0 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
    >
      <Trash2 className="h-3.5 w-3.5" />
    </Button>
  )
}
