// ── Suivi des achats widget (Vincent 2026-12-14) ──────────────
// The miscellaneous purchases Tricobot follows from the merchants' mails
// (agent « Suivi des achats », apps/api/src/lib/agents/achats/): each purchase
// under way with the step it reached (commandé, expédié, en cours de
// livraison, livré), then those closed in the last days, dimmed.
//
// Nothing here is red nor amber: a parcel on its way is someone else working
// (mps_designer §41). The one gesture is « Reçu », for a parcel that arrived
// without a delivery mail. Tricobot's questions are answered in Gmail, on the
// mail itself; the widget only says how many wait.
//
// A purchase read in a confidential mailbox is listed for that mailbox's
// readers only: the API filters, the widget shows what it is given.

import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Loader2, Mail, RotateCw, ShoppingBag } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CardContent } from '@/components/ui/card'
import { TricobotMascot } from '@/components/icons/TricobotMascot'
import { apiFetch } from '@/lib/api'
import { formatHfsqlDate } from '@/lib/dates'
import { fmtNum } from '@/lib/format'
import { cn } from '@/lib/utils'
import { WidgetFrame } from './WidgetFrame'

export interface AchatSuivi {
  id: number
  marchand: string
  numeroCommande: string
  designation: string
  montant: number | null
  statut: 'commande' | 'expedie' | 'livraison' | 'livre' | 'annule'
  libelle: string
  /** The step reached, an index of `etapes`. */
  etape: number
  enCours: boolean
  commandeLe: string | null
  expedieLe: string | null
  livraisonPrevue: string | null
  livreLe: string | null
  annuleLe: string | null
  transporteur: string
  suivi: string
  recuLe: string | null
  recuPar: string | null
  termineLe: string | null
  dernierMailLe: string | null
  lienGmail: string | null
}

interface Reponse {
  achats: AchatSuivi[]
  etapes: string[]
  enAttente: number
}

const CLE = ['achats-divers'] as const

const jour = (iso: string | null): string => (iso ? formatHfsqlDate(iso.slice(0, 10)) : '')

/** What the purchase waits for, or how it ended: one short sentence. */
export function suiteAchat(a: AchatSuivi): string {
  if (a.statut === 'annule') return a.annuleLe ? `Annulé le ${jour(a.annuleLe)}` : 'Annulé'
  if (a.statut === 'livre') return a.livreLe ? `Livré le ${jour(a.livreLe)}` : 'Livré'
  if (a.recuLe) return `Reçu le ${jour(a.recuLe)}${a.recuPar ? ` (${a.recuPar})` : ''}`
  if (a.livraisonPrevue) return `Livraison prévue le ${jour(a.livraisonPrevue)}`
  if (a.statut === 'commande') return a.commandeLe ? `Commandé le ${jour(a.commandeLe)}` : 'Commandé'
  return a.expedieLe ? `Expédié le ${jour(a.expedieLe)}` : 'Expédié'
}

/** Under way first, the soonest delivery on top (no date last); then the closed ones, latest first. */
export function trierAchats(achats: readonly AchatSuivi[]): AchatSuivi[] {
  return [...achats].sort((a, b) =>
    Number(b.enCours) - Number(a.enCours) ||
    (a.enCours
      ? (a.livraisonPrevue ?? '9999').localeCompare(b.livraisonPrevue ?? '9999')
      : (b.termineLe ?? '').localeCompare(a.termineLe ?? '')) ||
    b.id - a.id,
  )
}

/** The four steps as one bar: reached in navy, to come in grey. */
function Avancement({ etapes, etape, annule }: { etapes: string[]; etape: number; annule: boolean }) {
  return (
    <div className="mt-2">
      <div className="flex gap-1" role="img" aria-label={annule ? 'Annulé' : `Étape ${etape + 1} sur ${etapes.length} : ${etapes[etape] ?? ''}`}>
        {etapes.map((e, i) => (
          <span key={e} className={cn('h-1.5 flex-1 rounded-full', !annule && i <= etape ? 'bg-primary' : 'bg-zinc-200')} />
        ))}
      </div>
      <div className="mt-1 flex gap-1 text-[10px] leading-tight">
        {etapes.map((e, i) => (
          <span key={e} className={cn('flex-1 truncate', !annule && i === etape ? 'font-semibold text-foreground' : 'text-muted-foreground/70')}>{e}</span>
        ))}
      </div>
    </div>
  )
}

export function SuiviAchatsWidget() {
  const queryClient = useQueryClient()

  // Fresh on every arrival: Tricobot writes all day, from the mails.
  const query = useQuery<Reponse>({
    queryKey: CLE,
    queryFn: () => apiFetch('/achats-divers'),
    staleTime: 0,
    refetchOnMount: 'always',
  })

  const recu = useMutation({
    mutationFn: ({ id, recu: r }: { id: number; recu: boolean }) =>
      apiFetch(`/achats-divers/${id}/recu`, { method: 'PUT', body: JSON.stringify({ recu: r }) }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: CLE }),
  })

  const achats = useMemo(() => trierAchats(query.data?.achats ?? []), [query.data])
  const etapes = query.data?.etapes ?? []
  const enCours = achats.filter((a) => a.enCours).length
  const enAttente = query.data?.enAttente ?? 0

  return (
    <WidgetFrame
      icon={ShoppingBag}
      title="Suivi des achats"
      actions={
        <button
          type="button"
          onClick={() => query.refetch()}
          disabled={query.isFetching}
          title="Actualiser"
          className="flex-shrink-0 rounded-md p-1.5 text-white/70 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        >
          {query.isFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCw className="h-4 w-4" />}
        </button>
      }
    >
      <CardContent className="flex h-full flex-col gap-3 p-3">
        {!query.isLoading && !query.isError && (achats.length > 0 || enAttente > 0) && (
          <div className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border/60 bg-zinc-100/80 px-3 py-2">
            <p className="text-sm">
              <span className="font-semibold tabular-nums">{enCours}</span> achat{enCours > 1 ? 's' : ''} en cours
            </p>
            {enAttente > 0 && (
              <p className="ml-auto flex items-center gap-1.5 text-sm text-muted-foreground">
                <TricobotMascot className="h-5 w-5 flex-shrink-0" />
                Tricobot attend ta réponse sur <span className="font-semibold tabular-nums text-foreground">{enAttente}</span> mail{enAttente > 1 ? 's' : ''} dans Gmail
              </p>
            )}
          </div>
        )}

        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto scrollbar-transparent p-1">
          {query.isLoading && (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-accent" />
            </div>
          )}

          {query.isError && (
            <p className="py-8 text-center text-sm text-destructive">Impossible de charger les achats.</p>
          )}

          {!query.isLoading && !query.isError && achats.length === 0 && (
            <div className="flex flex-col items-center justify-center py-10 text-muted-foreground">
              <ShoppingBag className="mb-3 h-12 w-12 opacity-40" />
              <p className="text-sm">Aucun achat en cours</p>
            </div>
          )}

          {achats.map((a) => {
            const annule = a.statut === 'annule'
            const enEnvoi = recu.isPending && recu.variables?.id === a.id
            const colis = [a.transporteur, a.suivi && `suivi ${a.suivi}`].filter(Boolean).join(' · ')
            return (
              <div
                key={a.id}
                className={cn('rounded-lg border border-border/60 bg-white p-2.5', !a.enCours && 'opacity-60')}
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium leading-snug" title={a.designation}>
                      {a.designation || `Achat ${a.marchand}`}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {a.marchand || 'Marchand inconnu'}
                      {a.numeroCommande && <> · N° {a.numeroCommande}</>}
                      {a.montant !== null && <> · {fmtNum(a.montant, 2)} €</>}
                    </p>
                  </div>
                  {a.lienGmail && (
                    <a
                      href={a.lienGmail}
                      target="_blank"
                      rel="noreferrer"
                      title="Ouvrir le dernier mail dans Gmail"
                      className="flex-shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-zinc-100 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Mail className="h-4 w-4" />
                    </a>
                  )}
                </div>

                <Avancement etapes={etapes} etape={a.etape} annule={annule} />

                <div className="mt-1.5 flex items-center gap-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{suiteAchat(a)}</p>
                    {colis && <p className="truncate text-muted-foreground">{colis}</p>}
                  </div>
                  {a.enCours && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 flex-shrink-0 px-2.5 text-xs"
                      disabled={recu.isPending}
                      title="Le colis est arrivé"
                      onClick={() => recu.mutate({ id: a.id, recu: true })}
                    >
                      {enEnvoi ? <Loader2 className="animate-spin" /> : <Check />}Reçu
                    </Button>
                  )}
                  {!a.enCours && a.recuLe && a.statut !== 'livre' && !annule && (
                    <button
                      type="button"
                      className="flex-shrink-0 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground disabled:opacity-50"
                      disabled={recu.isPending}
                      onClick={() => recu.mutate({ id: a.id, recu: false })}
                    >
                      Pas encore reçu
                    </button>
                  )}
                </div>
              </div>
            )
          })}

          {recu.isError && (
            <p className="py-1 text-center text-xs text-destructive">L’enregistrement a échoué. Réessaie.</p>
          )}
        </div>
      </CardContent>
    </WidgetFrame>
  )
}
