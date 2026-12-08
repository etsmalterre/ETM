// RH › Entretiens: the annexes of a part, the general one (`idparticipant`
// null, the same for everybody) or one participant's personal one. A PDF or
// a PNG / JPEG image, appended to the part's printed document so that the
// paper signed carries it (API rules: apps/api/src/lib/rh-entretiens.ts
// « Annexes »). Added, renamed and deleted in edit mode, saved at once like the
// documents of a fiche (DocumentsTab.tsx, whose viewer and drop surface this
// reuses); frozen with the part once it is signed.

import { useRef, useState, useEffect } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, FileText, ImageIcon, Loader2, Paperclip, Pencil, Plus, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { FileDropZone } from '@/components/shared/FileDropZone'
import { FichierViewer } from '@/components/rh/DocumentsTab'
import { apiFetch } from '@/lib/api'
import { formatFileSize } from '@/lib/email'
import { cn } from '@/lib/utils'
import {
  MAX_ANNEXES,
  MAX_ANNEXE_BYTES,
  TYPES_ANNEXE,
  annexeUrl,
  annexesPartieUrl,
  type AnnexeEntretien,
} from '@/lib/rh-entretiens'

const inputClass = 'w-full h-8 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'
const editSectionClass = 'border-l-4 border-l-accent/70 bg-accent/[0.03]'

const sansExtension = (nom: string) => nom.replace(/\.[A-Za-z0-9]{1,8}$/, '').trim() || nom

/** What the browser can refuse before sending; the API checks again. */
function refusFichier(f: File): string | null {
  if (f.size === 0) return 'Fichier vide.'
  if (!TYPES_ANNEXE.includes(f.type)) return 'Un PDF, ou une image PNG ou JPEG.'
  if (f.size > MAX_ANNEXE_BYTES) return 'Plus de 15 Mo.'
  return null
}

/** Throws an Error carrying the API's own sentence. */
async function envoyerAnnexe(entretienId: number, idparticipant: number | null, fichier: File): Promise<void> {
  const fd = new FormData()
  fd.append('fichier', fichier)
  fd.append('libelle', sansExtension(fichier.name))
  // Multipart: the browser sets the boundary, so not apiFetch (JSON only).
  const res = await fetch(annexesPartieUrl(entretienId, idparticipant), { method: 'POST', body: fd, credentials: 'include' })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.message ?? `Erreur HTTP ${res.status}`)
  }
}

export function AnnexesPartie({ entretienId, idparticipant, annexes, isEditing, figee }: {
  entretienId: number
  idparticipant: number | null
  annexes: AnnexeEntretien[]
  isEditing: boolean
  /** The part is signed: its annexes are read only. */
  figee: boolean
}) {
  const queryClient = useQueryClient()
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [vue, setVue] = useState<AnnexeEntretien | null>(null)
  const [renommee, setRenommee] = useState<AnnexeEntretien | null>(null)
  const [aSupprimer, setASupprimer] = useState<AnnexeEntretien | null>(null)
  const [enCours, setEnCours] = useState(false)
  const [refuses, setRefuses] = useState<Array<{ nom: string; raison: string }>>([])

  const modifiable = isEditing && !figee
  const rafraichir = () => queryClient.invalidateQueries({ queryKey: ['rh', 'entretien', entretienId] })

  // Another part (previous / next participant): no refusal carried over.
  useEffect(() => { setRefuses([]) }, [entretienId, idparticipant])

  const suppression = useMutation({
    mutationFn: (a: AnnexeEntretien) => apiFetch(`/rh/entretiens/${entretienId}/annexes/${a.id}`, { method: 'DELETE' }),
    onSuccess: () => { rafraichir(); setASupprimer(null) },
  })

  // One file after the other: a refusal never loses the others, and is named.
  const ajouter = async (fichiers: File[]) => {
    if (enCours || fichiers.length === 0) return
    setEnCours(true)
    setRefuses([])
    const rates: Array<{ nom: string; raison: string }> = []
    let place = MAX_ANNEXES - annexes.length
    for (const f of fichiers) {
      const refus = refusFichier(f) ?? (place <= 0 ? `${MAX_ANNEXES} annexes au maximum.` : null)
      if (refus) { rates.push({ nom: f.name, raison: refus }); continue }
      try {
        await envoyerAnnexe(entretienId, idparticipant, f)
        place--
      } catch (err) {
        rates.push({ nom: f.name, raison: err instanceof Error ? err.message : 'L’ajout a échoué.' })
      }
    }
    await rafraichir()
    setRefuses(rates)
    setEnCours(false)
  }

  return (
    <Card className="card-premium">
      <CardHeader className="flex flex-row items-center gap-2 pb-2 space-y-0">
        <Paperclip className="h-4 w-4 text-accent flex-shrink-0" />
        <CardTitle className="text-sm font-semibold">Annexes</CardTitle>
      </CardHeader>
      <CardContent>
        <FileDropZone
          className="space-y-2"
          enabled={modifiable && !enCours}
          message="Déposer pour ajouter aux annexes"
          disabledMessage={enCours || figee ? undefined : '« Modifier » pour ajouter une annexe'}
          onFiles={ajouter}
        >
          {annexes.length === 0 && (
            <p className="text-sm text-muted-foreground italic">Aucune annexe.</p>
          )}

          {annexes.map((a, i) => {
            const Icone = a.typeMime.startsWith('image/') ? ImageIcon : FileText
            return (
              <div
                key={a.id}
                onClick={() => (modifiable ? setRenommee(a) : setVue(a))}
                title={modifiable ? 'Renommer l’annexe' : 'Ouvrir l’annexe'}
                className={cn(
                  'group rounded-lg border-l-4 border border-border/60 bg-zinc-100/80 p-3 cursor-pointer hover:border-accent/40 transition-colors',
                  modifiable ? 'border-l-accent/70' : 'border-l-amber-400/60',
                )}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div className="h-7 w-7 rounded-md flex items-center justify-center flex-shrink-0 bg-amber-400/10">
                    <Icone className="h-3.5 w-3.5 text-amber-600" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium truncate"><span className="tabular-nums text-accent">{i + 1}.</span> {a.libelle}</p>
                    <p className="text-[11px] text-muted-foreground truncate">{a.nomFichier} · {formatFileSize(a.taille)}</p>
                  </div>
                  {modifiable && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-destructive hover:text-destructive opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                      title="Supprimer l’annexe"
                      onClick={(e) => { e.stopPropagation(); suppression.reset(); setASupprimer(a) }}
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  )}
                </div>
              </div>
            )
          })}

          {enCours && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />Ajout en cours…</p>
          )}

          {refuses.length > 0 && (
            <div className="p-3 rounded-lg border bg-card shadow-sm">
              <div className="flex items-start gap-2">
                <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0 text-destructive" />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-xs font-medium text-destructive">{refuses.length > 1 ? 'Fichiers non ajoutés' : 'Fichier non ajouté'}</p>
                  {refuses.map((r, i) => (
                    <p key={i} className="text-[11px] text-muted-foreground break-words">« {r.nom} » : {r.raison}</p>
                  ))}
                </div>
                <Button variant="ghost" size="icon" className="h-6 w-6 flex-shrink-0" title="Fermer" onClick={() => setRefuses([])}>
                  <X className="h-3 w-3" />
                </Button>
              </div>
            </div>
          )}

          {modifiable && annexes.length < MAX_ANNEXES && (
            <>
              <input
                ref={fileRef}
                type="file"
                multiple
                accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                className="hidden"
                onClick={(e) => { (e.target as HTMLInputElement).value = '' }}
                onChange={(e) => ajouter(Array.from(e.target.files ?? []))}
              />
              <Button
                variant="ghost"
                size="sm"
                disabled={enCours}
                onClick={() => fileRef.current?.click()}
                className="w-full text-muted-foreground hover:text-accent hover:bg-accent/5 border border-dashed border-border/60 hover:border-accent/40"
              >
                <Plus className="h-3.5 w-3.5 mr-1.5" />Ajouter une annexe
              </Button>
            </>
          )}
        </FileDropZone>
      </CardContent>

      <FichierViewer
        fichier={vue ? { url: annexeUrl(entretienId, vue.id), typeMime: vue.typeMime, titre: vue.libelle } : null}
        onClose={() => setVue(null)}
      />
      <RenommerAnnexe entretienId={entretienId} annexe={renommee} onClose={() => setRenommee(null)} onRenommee={rafraichir} />
      <ConfirmDialog
        open={aSupprimer !== null}
        title="Supprimer l’annexe"
        description={aSupprimer ? `« ${aSupprimer.libelle} » (${aSupprimer.nomFichier}) ne sera plus jointe à cette partie.` : undefined}
        isPending={suppression.isPending}
        error={suppression.error ? ((suppression.error as Error & { body?: { message?: string } }).body?.message ?? 'La suppression a échoué.') : null}
        onCancel={() => { setASupprimer(null); suppression.reset() }}
        onConfirm={() => { if (aSupprimer) suppression.mutate(aSupprimer) }}
      />
    </Card>
  )
}

function RenommerAnnexe({ entretienId, annexe: a, onClose, onRenommee }: {
  entretienId: number
  annexe: AnnexeEntretien | null
  onClose: () => void
  onRenommee: () => void
}) {
  const [libelle, setLibelle] = useState('')
  const [erreur, setErreur] = useState<string | null>(null)

  useEffect(() => {
    if (!a) return
    setLibelle(a.libelle)
    setErreur(null)
  }, [a])

  const envoi = useMutation({
    mutationFn: () => apiFetch(`/rh/entretiens/${entretienId}/annexes/${a?.id}`, {
      method: 'PUT',
      body: JSON.stringify({ libelle: libelle.trim() }),
    }),
    onSuccess: () => { onRenommee(); onClose() },
    onError: (err) => setErreur((err as Error & { body?: { message?: string } }).body?.message ?? 'L’enregistrement a échoué.'),
  })

  if (!a) return null
  const fermer = () => { if (!envoi.isPending) onClose() }
  const valide = libelle.trim() !== ''
  const valider = () => {
    if (!valide || envoi.isPending) return
    if (libelle.trim() === a.libelle) { onClose(); return }
    setErreur(null)
    envoi.mutate()
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) fermer() }}>
      <DialogContent className="max-w-md" onClose={fermer}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil className="h-5 w-5 text-accent" />Renommer l’annexe
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Nom de l’annexe</label>
            <input
              className={inputClass}
              value={libelle}
              maxLength={200}
              autoFocus
              onChange={(e) => setLibelle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') valider() }}
            />
            <p className="text-[11px] text-muted-foreground truncate">Fichier : {a.nomFichier}</p>
          </div>
          {erreur && (
            <p className="text-xs text-destructive flex items-center gap-1"><AlertCircle className="h-3 w-3 flex-shrink-0" />{erreur}</p>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={fermer} disabled={envoi.isPending}><X className="h-3.5 w-3.5 mr-1.5" />Annuler</Button>
          <Button onClick={valider} disabled={!valide || envoi.isPending}>
            {envoi.isPending && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
