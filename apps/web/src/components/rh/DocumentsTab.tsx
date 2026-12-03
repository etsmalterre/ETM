// RH › Employés › right panel › « Documents »: the files kept on a fiche
// (contract, avenant, diploma, attestation…). Ordinary documents: a label can
// be changed and a document deleted, in edit mode only; what must stand as
// evidence goes to the Suivi (SuiviCard.tsx), which is append-only.
// Rules and limits: apps/api/src/lib/rh-documents.ts. Each change is saved at
// once, like the photo: it is never part of the fiche's draft.

import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, FileText, ImageIcon, Loader2, Pencil, Plus, Trash2, Upload, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { apiFetch, API_URL } from '@/lib/api'
import { formatFileSize } from '@/lib/email'
import { cn } from '@/lib/utils'
import { MAX_DOCUMENT_BYTES, documentAffichable, documentUrl, type DocumentRh } from '@/lib/rh'

const inputClass = 'w-full h-8 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'
const editSectionClass = 'border-l-4 border-l-accent/70 bg-accent/[0.03]'

/** Under the fiche's own key, so whatever refreshes the fiche refreshes them. */
export const cleDocuments = (employeId: number) => ['rh', 'employe', employeId, 'documents'] as const

export function useDocumentsRh(employeId: number | null, enabled = true) {
  return useQuery<DocumentRh[]>({
    queryKey: cleDocuments(employeId ?? 0),
    queryFn: () => apiFetch(`/rh/employes/${employeId}/documents`),
    enabled: enabled && employeId !== null,
    retry: false,
  })
}

const sansExtension = (nom: string) => nom.replace(/\.[A-Za-z0-9]{1,8}$/, '').trim() || nom

export function DocumentsTab({ employeId, isEditing }: { employeId: number; isEditing: boolean }) {
  const queryClient = useQueryClient()
  const { data, isLoading, isError } = useDocumentsRh(employeId)
  const [vu, setVu] = useState<DocumentRh | null>(null)
  const [renomme, setRenomme] = useState<DocumentRh | null>(null)
  const [ajoutOuvert, setAjoutOuvert] = useState(false)
  const [aSupprimer, setASupprimer] = useState<DocumentRh | null>(null)

  const rafraichir = () => queryClient.invalidateQueries({ queryKey: cleDocuments(employeId) })

  const suppression = useMutation({
    mutationFn: (d: DocumentRh) => apiFetch(`/rh/employes/${employeId}/documents/${d.id}`, { method: 'DELETE' }),
    onSuccess: () => { rafraichir(); setASupprimer(null) },
  })

  // View mode opens the document; edit mode opens its label (§8.3).
  const ouvrir = (d: DocumentRh) => {
    if (isEditing) { setRenomme(d); return }
    if (documentAffichable(d.typeMime)) setVu(d)
    // Anything a browser does not render safely is served as a download.
    else window.open(documentUrl(employeId, d), '_blank', 'noopener')
  }

  return (
    <>
      {isLoading && (
        <div className="flex items-center justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-accent" /></div>
      )}

      {isError && (
        <div className="flex items-center gap-1.5 py-3 text-xs text-destructive">
          <AlertCircle className="h-3.5 w-3.5" /><span>Impossible de charger les documents</span>
        </div>
      )}

      {!isLoading && !isError && !data?.length && (
        <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
          <FileText className="h-10 w-10 mb-3 opacity-40" />
          <p className="text-sm font-medium">Aucun document</p>
          <p className="text-[11px] mt-1 text-center">
            Contrat, avenants, diplômes, attestations…{!isEditing && ' « Modifier » pour en ajouter.'}
          </p>
        </div>
      )}

      {data?.map((d) => {
        const Icone = d.typeMime.startsWith('image/') ? ImageIcon : FileText
        return (
          <div
            key={d.id}
            onClick={() => ouvrir(d)}
            title={isEditing ? 'Renommer le document' : 'Ouvrir le document'}
            className={cn(
              'group p-3 rounded-lg border bg-card shadow-sm cursor-pointer hover:border-accent/40 transition-colors',
              isEditing && editSectionClass,
            )}
          >
            <div className="flex items-center gap-2 min-w-0">
              <div className="h-7 w-7 rounded-md flex items-center justify-center flex-shrink-0 bg-amber-400/10">
                <Icone className="h-3.5 w-3.5 text-amber-600" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate">{d.libelle}</p>
                <p className="text-[11px] text-muted-foreground truncate">{d.nomFichier} · {formatFileSize(d.taille)}</p>
              </div>
              {isEditing && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 text-destructive hover:text-destructive opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                  title="Supprimer"
                  onClick={(e) => { e.stopPropagation(); suppression.reset(); setASupprimer(d) }}
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground mt-2 ml-9 truncate">
              Ajouté le {new Date(d.ajouteLe).toLocaleDateString('fr-FR')} par {d.ajoutePar}
            </p>
          </div>
        )
      })}

      {isEditing && !isLoading && !isError && (
        <Button variant="ghost" size="sm" className="w-full text-muted-foreground hover:text-foreground" onClick={() => setAjoutOuvert(true)}>
          <Plus className="h-4 w-4 mr-1.5" />Ajouter un document
        </Button>
      )}

      <DocumentViewer employeId={employeId} document={vu} onClose={() => setVu(null)} />
      <AjoutDialog employeId={employeId} open={ajoutOuvert} onClose={() => setAjoutOuvert(false)} onAjoute={rafraichir} />
      <RenommerDialog employeId={employeId} document={renomme} onClose={() => setRenomme(null)} onRenomme={rafraichir} />
      <ConfirmDialog
        open={aSupprimer !== null}
        title="Supprimer le document"
        description={aSupprimer ? `« ${aSupprimer.libelle} » (${aSupprimer.nomFichier}) sera supprimé de la fiche. Cette action est irréversible.` : undefined}
        isPending={suppression.isPending}
        error={suppression.error ? ((suppression.error as Error & { body?: { message?: string } }).body?.message ?? 'La suppression a échoué.') : null}
        onCancel={() => { setASupprimer(null); suppression.reset() }}
        onConfirm={() => { if (aSupprimer) suppression.mutate(aSupprimer) }}
      />
    </>
  )
}

// ── Viewer: a PDF or an image, without chrome (§18.B) ──

function DocumentViewer({ employeId, document: d, onClose }: { employeId: number; document: DocumentRh | null; onClose: () => void }) {
  if (!d) return null
  const url = documentUrl(employeId, d)
  return (
    <Dialog open onOpenChange={() => onClose()}>
      {d.typeMime === 'application/pdf' ? (
        <div className="relative z-50 w-[60vw] max-w-3xl h-[95vh]" onClick={(e) => e.stopPropagation()}>
          <iframe src={`${url}#view=FitH`} className="w-full h-full rounded-lg bg-white" title={d.libelle} />
        </div>
      ) : (
        <div className="relative z-50 max-w-[90vw] max-h-[95vh] flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
          <img src={url} alt={d.libelle} className="max-w-full max-h-[95vh] object-contain rounded-lg bg-white" />
        </div>
      )}
    </Dialog>
  )
}

// ── Add: one file and its label ────────────────────────

function AjoutDialog({ employeId, open, onClose, onAjoute }: {
  employeId: number
  open: boolean
  onClose: () => void
  onAjoute: () => void
}) {
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [fichier, setFichier] = useState<File | null>(null)
  const [libelle, setLibelle] = useState('')
  const [erreur, setErreur] = useState<string | null>(null)

  // Fresh form on every open.
  useEffect(() => {
    if (!open) return
    setFichier(null)
    setLibelle('')
    setErreur(null)
  }, [open])

  const envoi = useMutation({
    mutationFn: async () => {
      if (!fichier) throw new Error('Choisissez un fichier.')
      const fd = new FormData()
      fd.append('fichier', fichier)
      fd.append('libelle', libelle.trim())
      // Multipart: the browser sets the boundary, so not apiFetch (JSON only).
      const res = await fetch(`${API_URL}/rh/employes/${employeId}/documents`, { method: 'POST', body: fd, credentials: 'include' })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        throw new Error(body?.message ?? `Erreur HTTP ${res.status}`)
      }
      return res.json()
    },
    onSuccess: () => { onAjoute(); onClose() },
    onError: (err) => setErreur(err instanceof Error ? err.message : 'L’ajout a échoué.'),
  })

  const choisir = (f: File | undefined) => {
    if (!f) return
    setErreur(null)
    if (f.size === 0) { setErreur('Ce fichier est vide.'); return }
    if (f.size > MAX_DOCUMENT_BYTES) { setErreur(`« ${f.name} » dépasse 15 Mo.`); return }
    setFichier(f)
    // The label follows the file until the person types their own.
    if (!libelle.trim() || (fichier && libelle === sansExtension(fichier.name))) setLibelle(sansExtension(f.name))
  }

  const fermer = () => { if (!envoi.isPending) onClose() }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) fermer() }}>
      <DialogContent className="max-w-md" onClose={fermer}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Plus className="h-5 w-5 text-accent" />Ajouter un document
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Fichier</label>
            <div className="flex items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                className="hidden"
                onClick={(e) => { (e.target as HTMLInputElement).value = '' }}
                onChange={(e) => choisir(e.target.files?.[0])}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className={cn(inputClass, 'inline-flex items-center gap-1.5 hover:bg-accent/5 min-w-0 text-left')}
              >
                <Upload className="h-3.5 w-3.5 flex-shrink-0" />
                <span className="truncate">{fichier ? fichier.name : 'Choisir un fichier'}</span>
                {fichier && <span className="text-muted-foreground flex-shrink-0 ml-auto">{formatFileSize(fichier.size)}</span>}
              </button>
            </div>
            <p className="text-[11px] text-muted-foreground">15 Mo au maximum. Un PDF ou une image s’ouvre dans la fiche, un autre fichier se télécharge.</p>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Nom du document</label>
            <input className={inputClass} value={libelle} maxLength={200} onChange={(e) => setLibelle(e.target.value)} placeholder="Ex. Contrat de travail" />
          </div>
          {erreur && (
            <p className="text-xs text-destructive flex items-center gap-1"><AlertCircle className="h-3 w-3 flex-shrink-0" />{erreur}</p>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={fermer} disabled={envoi.isPending}><X className="h-3.5 w-3.5 mr-1.5" />Annuler</Button>
          <Button onClick={() => { setErreur(null); envoi.mutate() }} disabled={!fichier || envoi.isPending}>
            {envoi.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Plus className="h-3.5 w-3.5 mr-1.5" />}
            Ajouter
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Rename: the label only, the file never changes ─────

function RenommerDialog({ employeId, document: d, onClose, onRenomme }: {
  employeId: number
  document: DocumentRh | null
  onClose: () => void
  onRenomme: () => void
}) {
  const [libelle, setLibelle] = useState('')
  const [erreur, setErreur] = useState<string | null>(null)

  useEffect(() => {
    if (!d) return
    setLibelle(d.libelle)
    setErreur(null)
  }, [d])

  const envoi = useMutation({
    mutationFn: () => apiFetch(`/rh/employes/${employeId}/documents/${d?.id}`, {
      method: 'PUT',
      body: JSON.stringify({ libelle: libelle.trim() }),
    }),
    onSuccess: () => { onRenomme(); onClose() },
    onError: () => setErreur('L’enregistrement a échoué.'),
  })

  if (!d) return null
  const fermer = () => { if (!envoi.isPending) onClose() }
  const valide = libelle.trim() !== ''
  const valider = () => {
    if (!valide || envoi.isPending) return
    if (libelle.trim() === d.libelle) { onClose(); return }
    setErreur(null)
    envoi.mutate()
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) fermer() }}>
      <DialogContent className="max-w-md" onClose={fermer}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil className="h-5 w-5 text-accent" />Renommer le document
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Nom du document</label>
            <input
              className={inputClass}
              value={libelle}
              maxLength={200}
              autoFocus
              onChange={(e) => setLibelle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') valider() }}
            />
            <p className="text-[11px] text-muted-foreground truncate">Fichier : {d.nomFichier}</p>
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
