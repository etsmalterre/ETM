import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Droplets, Loader2, Mail } from 'lucide-react'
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
  // A date chosen here holds while the server still accepts it.
  const [choisie, setChoisie] = useState('')
  const max = p ? hfsqlDateToInput(p.reponse_max) : ''
  const reponse = p ? (choisie && choisie <= max ? choisie : hfsqlDateToInput(p.reponse_proposee)) : ''
  // The date is frozen with the dialog: the card reloads behind it as soon as the mail is sent.
  const [cible, setCible] = useState<{ idclient: number; nom: string; reponse: string } | null>(null)
  const base = `/commandes-client/${commandeId}/teinture-groupee/${ligne.ligne_id}`
  const rafraichir = () => {
    invalidateCommandeClientCaches(queryClient)
    queryClient.invalidateQueries({ queryKey: ['commande-client', commandeId] })
  }
  const ecarter = useMutation({ mutationFn: () => apiFetch(`${base}/ecarter`, { method: 'POST' }), onSuccess: rafraichir })

  return (
    <div className={cn('p-3 rounded-lg border shadow-sm space-y-2', p ? 'border-amber-500/40 bg-amber-50' : 'bg-card')}>
      <div>
        <p className={cn('text-xs font-semibold flex items-center gap-1.5', p ? 'text-amber-800' : 'text-muted-foreground')}>
          <Droplets className="h-3.5 w-3.5 flex-shrink-0" />Teinture à grouper
        </p>
        <p className="mt-1 text-sm font-medium">{ligne.article}</p>
        {p && (
          <p className="text-xs text-muted-foreground">
            {fmtNum(p.kg, 0)} kg à teindre{p.palier ? `, prix suivant à partir de ${fmtNum(p.palier.a_partir_de, 0)} kg` : ', déjà au meilleur prix de teinture'}
          </p>
        )}
      </div>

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

      {p && (
        <>
          <p className="text-xs text-foreground/80">
            {p.candidats.length > 1 ? 'Ces clients ont' : 'Ce client a'} déjà acheté cet article. Proposez-{p.candidats.length > 1 ? 'leur' : 'lui'} de se joindre à la teinture : une passe plus grosse coûte moins cher.
          </p>
          {p.candidats.map((c) => (
            <div key={c.idclient} className="flex items-center gap-2 rounded-md border bg-white px-2.5 py-1.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate" title={c.nom}>{c.nom}</p>
                <p className="text-xs text-muted-foreground">
                  {c.achats > 1 ? `${c.achats} achats, le dernier` : '1 achat,'} le {formatHfsqlDate(c.dernier)}, {c.achats > 1 ? 'environ ' : ''}{fmtNum(c.quantite, 0)} {c.unite === 3 ? 'Ml' : 'kg'}
                </p>
                <p className="text-xs text-muted-foreground" title="Prix au kilo du teinturier, avec sa quantité habituelle, par rapport à deux teintures séparées">
                  Teinture : <span className="font-medium text-foreground">−{c.baisse} %</span> pour lui{c.baisse_ligne > 0 && <>, <span className="font-medium text-foreground">−{c.baisse_ligne} %</span> pour cette commande</>}
                </p>
              </div>
              {canEdit && (
                <Button size="sm" variant="outline" className="h-7 px-2 text-xs flex-shrink-0" onClick={() => setCible({ idclient: c.idclient, nom: c.nom, reponse })}>
                  <Mail className="h-3.5 w-3.5 mr-1" />Écrire
                </Button>
              )}
            </div>
          ))}
          {canEdit && (
            <div className="flex items-center gap-2 pt-0.5">
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground" title={`Au plus tard le ${formatHfsqlDate(p.reponse_max)} pour tenir le délai de la commande.${p.tenable ? ' La teinture sera planifiée à cette date.' : ''}`}>
                Réponse avant le
                <input type="date" value={reponse} max={max} onChange={(e) => setChoisie(e.target.value)} autoComplete="off"
                  className="h-7 px-1.5 text-xs rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring" />
              </label>
              <button type="button" onClick={() => ecarter.mutate()} disabled={ecarter.isPending}
                title="Ne plus proposer de grouper cette ligne"
                className="ml-auto text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-50 flex items-center gap-1">
                {ecarter.isPending && <Loader2 className="h-3 w-3 animate-spin" />}Pas cette fois
              </button>
            </div>
          )}
          {ecarter.isError && <p className="text-xs text-destructive">L’enregistrement a échoué, réessayez.</p>}
        </>
      )}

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
