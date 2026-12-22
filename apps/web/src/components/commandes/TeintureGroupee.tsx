import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Droplets, Loader2, Mail, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SendEmailDialog } from '@/components/email/SendEmailDialog'
import { useHasPermission } from '@/contexts/PermissionsContext'
import { apiFetch, API_URL } from '@/lib/api'
import { invalidateCommandeClientCaches } from '@/lib/cache-sync'
import { formatHfsqlDate, hfsqlDateToInput } from '@/lib/dates'
import { postEmail } from '@/lib/email'
import { fmtNum } from '@/lib/format'
import { cn } from '@/lib/utils'

interface Candidat {
  idclient: number; nom: string
  achats: number
  /** YYYYMMDD */
  dernier: string
  quantite: number; unite: number
  /** % off the dyer's price for this client / for the order's line */
  baisse: number; baisse_ligne: number
}
interface Invitation { idclient: number; nom: string; le: string; par: string | null; reponse_le: string; commande: number | null }
interface LigneAGrouper {
  ligne_id: number
  article: string
  proposition: {
    kg: number
    palier: { a_partir_de: number; manque: number } | null
    tenable: boolean
    reponse_proposee: string; reponse_max: string
    candidats: Candidat[]
  } | null
  invitations: Invitation[]
}

/** Info tab of a validated order: the other clients who already bought the fabric it is about to dye, to
 *  invite by mail to join the dyeing (API lib/teinture-groupee.ts, Vincent 2026-12-22). Amber = we could do
 *  it now and nothing is lost if we don't; neutral once written, while the client answers. Nothing at all
 *  when there is nobody to propose. */
export function TeintureGroupee({ commandeId }: { commandeId: number }) {
  const { data } = useQuery<{ lignes: LigneAGrouper[] }>({
    queryKey: ['commande-client', commandeId, 'teinture-groupee'],
    queryFn: () => apiFetch(`/commandes-client/${commandeId}/teinture-groupee`),
    staleTime: 0,
  })
  return <>{(data?.lignes ?? []).map((l) => <Carte key={l.ligne_id} commandeId={commandeId} ligne={l} />)}</>
}

function Carte({ commandeId, ligne }: { commandeId: number; ligne: LigneAGrouper }) {
  const queryClient = useQueryClient()
  const canEdit = useHasPermission('edit_commandes_client')
  const p = ligne.proposition
  // The answer date is the server's (it is only read in the mail), frozen with the dialog: the card
  // reloads behind it as soon as the mail is sent.
  const [cible, setCible] = useState<{ idclient: number; nom: string; reponse: string } | null>(null)
  const base = `/commandes-client/${commandeId}/teinture-groupee/${ligne.ligne_id}`
  const rafraichir = () => {
    invalidateCommandeClientCaches(queryClient)
    queryClient.invalidateQueries({ queryKey: ['commande-client', commandeId] })
  }
  const ecarter = useMutation({ mutationFn: () => apiFetch(`${base}/ecarter`, { method: 'POST' }), onSuccess: rafraichir })

  return (
    <div className={cn('rounded-lg shadow-sm overflow-hidden', p ? 'border-2 border-amber-500 bg-amber-50' : 'border bg-card')}>
      {p ? (
        <div className="flex items-center gap-2 bg-amber-500 px-3 py-2 text-white">
          <Droplets className="h-5 w-5 flex-shrink-0" />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="text-sm font-bold">Teinture à grouper !</p>
            <p className="text-xs truncate" title={`${ligne.article}, ${fmtNum(p.kg, 0)} kg à teindre`}>{ligne.article}</p>
          </div>
          {canEdit && (
            <button type="button" onClick={() => ecarter.mutate()} disabled={ecarter.isPending}
              aria-label="Pas cette fois" title="Pas cette fois : ne plus proposer de grouper cette ligne"
              className="rounded p-1 hover:bg-white/20 disabled:opacity-50 flex-shrink-0">
              {ecarter.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
            </button>
          )}
        </div>
      ) : (
        <div className="px-3 pt-3">
          <p className="text-xs font-semibold flex items-center gap-1.5 text-muted-foreground">
            <Droplets className="h-3.5 w-3.5 flex-shrink-0" />Teinture à grouper
          </p>
          <p className="mt-1 text-sm font-medium">{ligne.article}</p>
        </div>
      )}
      <div className="p-3 space-y-2">
      {ligne.invitations.map((i) => (
        <div key={`${i.idclient}-${i.le}`} className="flex items-start gap-2 rounded-md border bg-white px-2.5 py-1.5" title={i.par ? `E-mail envoyé par ${i.par}` : undefined}>
          {i.commande ? <Check className="h-3.5 w-3.5 mt-0.5 flex-shrink-0 text-green-600" /> : <Mail className="h-3.5 w-3.5 mt-0.5 flex-shrink-0 text-muted-foreground" />}
          <div className="min-w-0">
            <p className="text-sm font-medium truncate">{i.nom}</p>
            <p className="text-xs text-muted-foreground">
              {i.commande
                ? `A commandé depuis : N° ${i.commande}`
                : `Contacté le ${new Date(i.le).toLocaleDateString('fr-FR')}, réponse attendue avant le ${formatHfsqlDate(i.reponse_le)}`}
            </p>
          </div>
        </div>
      ))}

      {p?.candidats.map((c) => (
        <div key={c.idclient} className="flex items-center gap-2">
          <div className="min-w-0 flex-1"
            title={`${c.achats > 1 ? `${c.achats} achats, le dernier` : '1 achat,'} le ${formatHfsqlDate(c.dernier)}, ${fmtNum(c.quantite, 0)} ${c.unite === 3 ? 'Ml' : 'kg'}${c.baisse_ligne > 0 ? `. Teinture −${c.baisse_ligne} % aussi pour cette commande` : ''}`}>
            <p className="text-base font-semibold truncate leading-tight">{c.nom}</p>
            <p className="text-sm font-bold text-amber-700">Teinture −{c.baisse} %</p>
          </div>
          {canEdit && (
            <Button size="sm" className="flex-shrink-0"
              onClick={() => setCible({ idclient: c.idclient, nom: c.nom, reponse: hfsqlDateToInput(p.reponse_proposee) })}>
              <Mail className="h-4 w-4 mr-1.5" />Proposer
            </Button>
          )}
        </div>
      ))}
      {ecarter.isError && <p className="text-xs text-destructive">L’enregistrement a échoué, réessayez.</p>}
      </div>

      {cible && (
        <SendEmailDialog
          open
          onClose={() => setCible(null)}
          title="Proposer de grouper la teinture"
          contextLabel={cible.nom}
          queryKey={['teinture-groupee-email-defaults', ligne.ligne_id, cible.idclient, cible.reponse]}
          loadDefaults={() => apiFetch(`${base}/clients/${cible.idclient}/email-defaults?reponse=${cible.reponse}`)}
          onSend={async (payload) => {
            await postEmail(`${API_URL}${base}/clients/${cible.idclient}/email`, payload, { extraBody: { reponse_le: cible.reponse } })
            rafraichir()
          }}
        />
      )}
    </div>
  )
}
