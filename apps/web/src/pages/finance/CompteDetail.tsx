import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  History,
  Landmark,
  Loader2,
  Pencil,
  Save,
  Scale,
  StickyNote,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { UnsavedChangesDialog } from '@/components/shared/UnsavedChangesDialog'
import { useUnsavedGuard } from '@/hooks/useUnsavedGuard'
import { cn } from '@/lib/utils'
import { apiFetch } from '@/lib/api'
import { depassement, PctPill } from '@/lib/depassement'
// Relative, not `@/`: TRM compiles this file through its `@etm` alias, where
// `@/` is TRM's own src — and TRM has no such hook.
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { EcrituresCompte } from './EcrituresCompte'
import { BUCKETS, eur, libelleOf, type FinanceLine, type FinancePayload, type HistoriquePoint } from './commun'

// Rapports › Finance — the page of ONE compte, opened by a click on its row
// (Vincent, 2026-12-24: a full page, never a side panel). Its accounting
// entries take the centre (`EcrituresCompte`); beside them, what the former
// drawer held and must never be lost: nature (fixe / variable), montants,
// description, historique annuel — the first and the third editable with
// `edit_compte_description`.
//
// Mounted by `../RapportFinance.tsx` on the same route (`?compte=<id>`), so it
// is SHARED WITH TRM too: every `@/` import here must exist in both apps.

/** From this window width the entries and the compte's cards sit side by side
 *  (the « full » step of the 3-panel layout, §4); under it, two tabs. */
const COTE_A_COTE = '(min-width: 1400px)'

type Onglet = 'ecritures' | 'compte'
const ONGLETS: { key: Onglet; label: string; icon: typeof BookOpen }[] = [
  { key: 'ecritures', label: 'Écritures', icon: BookOpen },
  { key: 'compte', label: 'Compte', icon: Landmark },
]

/** What the page edits: the free-text note and the fixe/variable bucket. */
interface CompteDraft {
  description: string
  variable: number
}

interface ComptePatchResult {
  IDcompte_compta: number
  description: string
  variable: number
}

interface CompteDetailProps {
  compte: FinanceLine
  /** Same endpoint prefix the list was given. */
  basePath: string
  annee: number | null
  anneePrecedente: number | null
  /** YYYYMMDD of the balance on screen: what the entries are compared with. */
  dateArrete: string | null
  canEdit: boolean
  /** The neighbours in the list as the user left it; null at either end. */
  precedent: FinanceLine | null
  suivant: FinanceLine | null
  onAller: (id: number) => void
  onRetour: () => void
  /** Fired after a persisted fixe/variable change so the list follows the
   *  compte into its new bucket. */
  onCompteMoved: (variable: number) => void
}

export function CompteDetail({
  compte,
  basePath,
  annee,
  anneePrecedente,
  dateArrete,
  canEdit,
  precedent,
  suivant,
  onAller,
  onRetour,
  onCompteMoved,
}: CompteDetailProps) {
  const queryClient = useQueryClient()
  const coteACote = useMediaQuery(COTE_A_COTE)
  const [onglet, setOnglet] = useState<Onglet>('ecritures')
  const [isEditing, setIsEditing] = useState(false)
  const [draft, setDraft] = useState<CompteDraft>({ description: '', variable: 0 })
  const originalRef = useRef<CompteDraft>({ description: '', variable: 0 })
  const id = compte.IDcompte_compta

  const { data: historique, isLoading: histLoading } = useQuery<HistoriquePoint[]>({
    queryKey: ['rapport-finance-historique', id],
    queryFn: () => apiFetch<HistoriquePoint[]>(`${basePath}/comptes/${id}/historique`),
    staleTime: 5 * 60 * 1000,
  })

  const saveMut = useMutation({
    mutationFn: (patch: Partial<CompteDraft>) =>
      apiFetch<ComptePatchResult>(`${basePath}/comptes/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    onSuccess: (updated) => {
      // Patch the cached row before invalidating, so the page shows what was
      // saved without waiting for the balance to be read again.
      queryClient.setQueriesData<FinancePayload>({ queryKey: ['rapport-finance'] }, (prev) =>
        prev
          ? {
              ...prev,
              lignes: prev.lignes.map((l) =>
                l.IDcompte_compta === updated.IDcompte_compta
                  ? { ...l, description: updated.description, variable: updated.variable }
                  : l,
              ),
            }
          : prev,
      )
      queryClient.invalidateQueries({ queryKey: ['rapport-finance'] })
      setIsEditing(false)
      if (updated.variable !== originalRef.current.variable) onCompteMoved(updated.variable)
    },
  })

  // Leaving edit mode whenever the page targets another compte keeps the
  // draft from bleeding across comptes.
  useEffect(() => {
    setIsEditing(false)
  }, [id])

  const startEdit = useCallback(() => {
    const snapshot: CompteDraft = {
      description: compte.description ?? '',
      variable: compte.variable === 1 ? 1 : 0,
    }
    originalRef.current = snapshot
    setDraft(snapshot)
    setIsEditing(true)
    // What is edited lives on the « Compte » side: show it (a no-op when both sit side by side).
    setOnglet('compte')
  }, [compte])

  const cancelEdit = useCallback(() => {
    setIsEditing(false)
    setDraft(originalRef.current)
  }, [])

  const isDirty =
    isEditing &&
    (draft.description !== originalRef.current.description || draft.variable !== originalRef.current.variable)

  /** Sends only what actually changed — an untouched field must never be
   *  rewritten (and `variable` in particular must not be reasserted). */
  const commit = useCallback(async () => {
    const o = originalRef.current
    const patch: Partial<CompteDraft> = {}
    if (draft.description !== o.description) patch.description = draft.description
    if (draft.variable !== o.variable) patch.variable = draft.variable
    if (Object.keys(patch).length === 0) {
      setIsEditing(false)
      return
    }
    await saveMut.mutateAsync(patch)
  }, [draft, saveMut])

  // Unsaved-changes guard (§28). Leaving this page is always a navigation —
  // back to the list, another compte, the browser's back button, the sidebar —
  // so the hook's route blocker covers every exit.
  const guard = useUnsavedGuard({
    isDirty,
    save: async () => {
      await commit()
    },
    onDiscard: cancelEdit,
  })

  // The largest absolute year value sets the bar scale.
  const histMax = Math.max(1, ...(historique ?? []).map((p) => Math.abs(p.montant)))
  // Most recent year on top — the user reads the current exercice first and
  // scans backwards, the same direction as the année picker of the list.
  const histRows = useMemo(() => [...(historique ?? [])].sort((a, b) => b.annee - a.annee), [historique])

  // The badge and the Nature card follow the pending choice while editing, so
  // the header never contradicts the selector beside it.
  const shownVariable = isEditing ? draft.variable : compte.variable

  return (
    <div className="h-full min-h-0 flex flex-col gap-3">
      {/* Header (§6): back to the list, the compte, its actions. */}
      <div className="flex-shrink-0 pt-0.5">
        <div className="flex items-center gap-2 sm:gap-3">
          <Button
            variant="outline"
            size="icon"
            className="h-9 w-9 flex-shrink-0"
            title="Retour à la liste des comptes"
            onClick={onRetour}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div
            className={cn(
              'hidden sm:flex h-11 w-11 rounded-lg items-center justify-center flex-shrink-0',
              isEditing ? 'bg-accent/15' : 'icon-box-gold',
            )}
          >
            <Landmark className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-3">
              <h1
                className="text-xl sm:text-2xl font-heading font-bold tracking-tight truncate"
                title={`${compte.numero} - ${libelleOf(compte)}`}
              >
                <span className="tabular-nums">{compte.numero}</span> - {libelleOf(compte)}
              </h1>
              {isEditing && (
                <Badge className="hidden md:inline-flex bg-accent text-accent-foreground flex-shrink-0 gap-1 shadow-sm">
                  <Pencil className="h-3 w-3" />
                  Mode edition
                </Badge>
              )}
            </div>
            <div className="flex gap-1.5 mt-1 flex-wrap">
              <Badge variant="secondary" className="text-xs">
                {shownVariable === 1 ? 'Charge variable' : 'Charge fixe'}
              </Badge>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-shrink-0">
            {isEditing ? (
              <>
                <Button variant="outline" size="sm" onClick={cancelEdit} disabled={saveMut.isPending} title="Annuler">
                  <X className="h-3.5 w-3.5 sm:mr-1.5" />
                  <span className="hidden sm:inline">Annuler</span>
                </Button>
                <Button size="sm" onClick={() => void commit()} disabled={saveMut.isPending} title="Enregistrer">
                  {saveMut.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 sm:mr-1.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5 sm:mr-1.5" />
                  )}
                  <span className="hidden sm:inline">Enregistrer</span>
                </Button>
              </>
            ) : (
              <>
                {/* The list's neighbours: reading the comptes one after the other
                    without going back to the list each time. Not on a phone,
                    where the title needs the room. */}
                <Button
                  variant="outline"
                  size="icon"
                  className="hidden sm:inline-flex h-9 w-9"
                  disabled={!precedent}
                  title={precedent ? `Compte précédent : ${precedent.numero} - ${libelleOf(precedent)}` : 'Premier compte de la liste'}
                  onClick={() => precedent && onAller(precedent.IDcompte_compta)}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  className="hidden sm:inline-flex h-9 w-9"
                  disabled={!suivant}
                  title={suivant ? `Compte suivant : ${suivant.numero} - ${libelleOf(suivant)}` : 'Dernier compte de la liste'}
                  onClick={() => suivant && onAller(suivant.IDcompte_compta)}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
                {canEdit && (
                  <Button variant="gold" size="sm" onClick={startEdit} title="Modifier">
                    <Pencil className="h-3.5 w-3.5 sm:mr-1.5" />
                    <span className="hidden sm:inline">Modifier</span>
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
        <div
          className={cn(
            'h-1 w-24 mt-3 rounded-full',
            isEditing ? 'bg-accent' : 'bg-gradient-to-r from-accent via-accent to-accent/30',
          )}
        />
      </div>

      {/* Too narrow for both: the entries and the compte's cards take turns (§8 tab bar). */}
      {!coteACote && (
        <div className="flex-shrink-0 flex border p-1 gap-1 rounded-lg bg-zinc-200/50">
          {ONGLETS.map((o) => (
            <button
              key={o.key}
              type="button"
              onClick={() => setOnglet(o.key)}
              className={cn(
                'flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-medium rounded-md transition-colors',
                onglet === o.key ? 'bg-accent text-accent-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent/10',
              )}
            >
              <o.icon className="h-3.5 w-3.5" />
              {o.label}
            </button>
          ))}
        </div>
      )}

      <div className="flex-1 min-h-0 flex gap-4">
        {(coteACote || onglet === 'ecritures') && (
          <div className="flex-1 min-w-0 min-h-0 overflow-y-auto scrollbar-transparent">
            <EcrituresCompte
              basePath={basePath}
              compteId={id}
              numero={compte.numero}
              annee={annee}
              // An estimated amount is not the balance's: nothing to compare the entries with.
              montantBalance={compte.estime ? null : compte.montant}
              dateArrete={dateArrete}
            />
          </div>
        )}

        {(coteACote || onglet === 'compte') && (
          <div
            className={cn(
              'min-h-0 rounded-xl border bg-zinc-100/80 overflow-y-auto p-3 space-y-3 scrollbar-transparent',
              coteACote ? 'w-96 flex-shrink-0' : 'flex-1 min-w-0',
            )}
          >
            {/* Which of the two lists the compte belongs to — the classification
                the accountant's export gets wrong often enough that the user
                has to be able to correct it here. First card: it qualifies
                every figure below it. */}
            <Carte icon={<Scale className="h-3.5 w-3.5 text-accent" />} title="Nature de la charge" highlight={isEditing}>
              {isEditing ? (
                <div className="space-y-2">
                  <div className="flex gap-1">
                    {BUCKETS.map((b) => {
                      const active = (draft.variable === 1 ? 'variable' : 'fixe') === b.key
                      return (
                        <button
                          key={b.key}
                          type="button"
                          onClick={() => setDraft((prev) => ({ ...prev, variable: b.key === 'variable' ? 1 : 0 }))}
                          className={cn(
                            'flex-1 px-2 py-1.5 text-xs rounded-md transition-colors',
                            active
                              ? 'bg-accent text-accent-foreground shadow-sm font-medium'
                              : 'text-muted-foreground hover:bg-accent/10',
                          )}
                        >
                          {b.label}
                        </button>
                      )
                    })}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Le compte change de liste et bascule d’un total à l’autre.
                  </p>
                </div>
              ) : (
                <KV label="Catégorie" value={compte.variable === 1 ? 'Charge variable' : 'Charge fixe'} />
              )}
            </Carte>

            <Carte icon={<Wallet className="h-3.5 w-3.5 text-accent" />} title="Montants" highlight={isEditing}>
              <div className="space-y-1.5">
                <KV label={annee ? `Montant ${annee}` : 'Montant'} value={eur(compte.montant)} mono />
                <KV
                  label={anneePrecedente ? `Montant ${anneePrecedente}` : 'Montant N-1'}
                  value={eur(compte.montant_precedent)}
                  mono
                />
                <KV
                  label="Écart"
                  value={
                    <span className={cn(compte.ecart > 0 && 'text-red-600', compte.ecart < 0 && 'text-emerald-700')}>
                      {compte.ecart > 0 ? '+' : ''}
                      {eur(compte.ecart)}
                    </span>
                  }
                  mono
                />
                <KV
                  label="Pourcentage"
                  value={
                    // A labeled row still needs a value, so the card falls
                    // back to the app's usual em-dash rather than a blank.
                    depassement(compte.pourcentage, compte.montant_precedent) ? (
                      <PctPill pourcentage={compte.pourcentage} precedent={compte.montant_precedent} />
                    ) : (
                      '—'
                    )
                  }
                />
              </div>
            </Carte>

            <Carte icon={<StickyNote className="h-3.5 w-3.5 text-accent" />} title="Description" highlight={isEditing}>
              {isEditing ? (
                <div className="space-y-2">
                  <textarea
                    rows={3}
                    value={draft.description}
                    maxLength={255}
                    onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
                    placeholder="Annotation libre (ex. « Salaires Isa, Pierrot »)"
                  />
                  {saveMut.isError && (
                    <p className="text-xs text-destructive">
                      {(saveMut.error as Error)?.message || 'Enregistrement impossible'}
                    </p>
                  )}
                </div>
              ) : compte.description ? (
                <p className="text-sm text-muted-foreground whitespace-pre-line">{compte.description}</p>
              ) : (
                <p className="text-sm text-muted-foreground italic">Aucune description</p>
              )}
            </Carte>

            <Carte icon={<History className="h-3.5 w-3.5 text-accent" />} title="Historique annuel">
              {histLoading ? (
                <div className="flex justify-center py-4">
                  <Loader2 className="h-5 w-5 animate-spin text-accent" />
                </div>
              ) : !historique || historique.length === 0 ? (
                <p className="text-sm text-muted-foreground italic">Aucun historique</p>
              ) : (
                // Single series over a handful of years: direct-labeled
                // horizontal bars, one hue, recessive baseline. No legend —
                // the card title names the series.
                <div className="space-y-2">
                  {histRows.map((p) => {
                    const width = Math.max(2, (Math.abs(p.montant) / histMax) * 100)
                    return (
                      <div key={p.annee} className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground tabular-nums w-9 flex-shrink-0">{p.annee}</span>
                        <div className="flex-1 min-w-0 h-4 bg-zinc-200/70 rounded-sm overflow-hidden">
                          <div
                            className={cn('h-full rounded-r-sm', p.montant < 0 ? 'bg-zinc-400' : 'bg-accent')}
                            style={{ width: `${width}%` }}
                          />
                        </div>
                        <span className="text-xs tabular-nums text-right w-[92px] flex-shrink-0">{eur(p.montant)}</span>
                      </div>
                    )
                  })}
                  <p className="text-[10px] text-muted-foreground pt-1 flex items-center gap-1">
                    <TrendingUp className="h-3 w-3" />
                    Solde de fin d’exercice, dernier arrêté de chaque année.
                  </p>
                </div>
              )}
            </Carte>
          </div>
        )}
      </div>

      <UnsavedChangesDialog open={guard.showDialog} onAction={guard.handleAction} isSaving={guard.isSaving} />
    </div>
  )
}

// ── Pieces ─────────────────────────────────────────────

function Carte({
  icon,
  title,
  highlight,
  children,
}: {
  icon: React.ReactNode
  title: string
  highlight?: boolean
  children: React.ReactNode
}) {
  return (
    <div
      className={cn(
        'rounded-lg border border-border/60 bg-card p-3 shadow-sm',
        highlight && 'border-l-4 border-l-accent/70 bg-accent/[0.03]',
      )}
    >
      <div className="flex items-center gap-2 mb-2">
        {icon}
        <h3 className="text-sm font-semibold">{title}</h3>
      </div>
      {children}
    </div>
  )
}

function KV({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={cn('text-sm text-right truncate', mono && 'tabular-nums')}>{value}</span>
    </div>
  )
}
