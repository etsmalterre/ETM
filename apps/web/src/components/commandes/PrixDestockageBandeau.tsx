// Clients › Commandes, line drawer: rolls in déstockage are reserved to the
// line, and its unit price does not carry their discount yet (API
// lib/prix-destockage.ts). Reserving never reprices the line by itself: the
// order may already be confirmed to the client. One click applies the price,
// recomputed by the API.

import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { AlertCircle, BadgePercent, Check, ChevronRight, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { apiFetch } from '@/lib/api'
import { fmtNum } from '@/lib/format'
import { useHasPermission } from '@/contexts/PermissionsContext'

export interface PrixDestockage {
  nb: number
  /** The rolls' common discount, null when they differ. */
  remise: number | null
  quantite: number
  prix_normal: number
  prix_remise: number
  prix_actuel: number
  facturee: boolean
}

export const prixEgaux = (a: number, b: number) => Math.round(a * 100) === Math.round(b * 100)

export function PrixDestockageBandeau<P>({ commandeId, ligneId, prix, prixNormal, uniteLabel, soldee, onApplied }: {
  commandeId: number
  ligneId: number
  prix: PrixDestockage | null
  /** The déstockage rolls were just taken off a line still at their price: its normal price. */
  prixNormal: number | null
  uniteLabel: string
  soldee: boolean
  onApplied: (payload: P) => void
}) {
  const canEdit = useHasPermission('edit_commandes_client')
  const [error, setError] = useState<string | null>(null)
  const mut = useMutation({
    mutationFn: () => apiFetch<P>(`/commandes-client/${commandeId}/lignes/${ligneId}/prix-destockage`, { method: 'POST' }),
    onMutate: () => setError(null),
    onSuccess: onApplied,
    onError: (e: Error & { body?: unknown }) =>
      setError((e.body as { message?: string } | undefined)?.message ?? 'Impossible de changer le prix.'),
  })
  if (!prix && prixNormal === null) return null

  const applique = !!prix && prixEgaux(prix.prix_actuel, prix.prix_remise)
  const cible = prix ? prix.prix_remise : (prixNormal ?? 0)
  const eur = (v: number) => `${fmtNum(v, 2)} €/${uniteLabel}`
  const texte = prix
    ? `${prix.nb} rouleau${prix.nb > 1 ? 'x' : ''} en déstockage${prix.remise ? ` à −${prix.remise} %` : ''} (${fmtNum(prix.quantite, 1)} ${uniteLabel})`
    : 'Plus de rouleau en déstockage sur la ligne'

  return (
    <div className="rounded-lg border border-border/60 bg-white px-3 py-2 shadow-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <BadgePercent className="h-4 w-4 text-accent flex-shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium">{texte}</p>
          <p className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
            {applique && prix ? (
              <>
                <Check className="h-3 w-3 text-green-600" />
                Prix de la ligne remisé : {eur(cible)} au lieu de {eur(prix.prix_normal)}
              </>
            ) : (
              <>
                {prix ? `Prix de la ligne : ${eur(prix.prix_actuel)}` : 'Prix de la ligne encore remisé'}
                <ChevronRight className="h-3 w-3" />
                <span className="font-semibold text-foreground">{eur(cible)}</span>
                {prix?.facturee && ' · ligne déjà facturée, le prix ne change plus'}
              </>
            )}
          </p>
        </div>
        {!applique && !soldee && !prix?.facturee && canEdit && (
          <Button size="sm" className="h-7 text-xs flex-shrink-0" onClick={() => mut.mutate()} disabled={mut.isPending}>
            {mut.isPending && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}
            {prix ? 'Appliquer la remise' : 'Remettre le prix normal'}
          </Button>
        )}
      </div>
      {error && (
        <p className="mt-1.5 flex items-start gap-1.5 text-xs text-destructive">
          <AlertCircle className="h-3.5 w-3.5 flex-shrink-0 mt-px" />{error}
        </p>
      )}
    </div>
  )
}
