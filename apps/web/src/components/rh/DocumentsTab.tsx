// RH › Employés › right panel: the files kept on a fiche, in two tabs since
// 2026-12-04 (Vincent: « dans contrat je veux pouvoir charger des contrats et
// l'onglet documents sert à charger tous autres documents »). « Contrat »
// lists and loads the contracts and avenants (`categorie` = contrat),
// « Documents » everything else (diploma, attestation, the avis of an arrêt…).
// ONE component for both, `DocumentsTab` with its `categorie`: same cards,
// same dialogs, same rules, same limit for the fiche. A label can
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
import { FileDropZone } from '@/components/shared/FileDropZone'
import { apiFetch, API_URL } from '@/lib/api'
import { formatFileSize } from '@/lib/email'
import { cn } from '@/lib/utils'
import { MAX_DOCUMENT_BYTES, documentAffichable, documentUrl, formatDateFr, type CategorieDocument, type DocumentRh } from '@/lib/rh'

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

/** What differs between the two lists: their words only. */
const TEXTES: Record<CategorieDocument, {
  aucun: string; exemples: string; ajouter: string; exemple: string
  renommer: string; supprimer: string; nomDu: string
  deposer: string; modifierPourDeposer: string
}> = {
  autre: {
    aucun: 'Aucun document',
    exemples: 'Diplômes, attestations, courriers…',
    ajouter: 'Ajouter un document',
    exemple: 'Ex. Attestation de formation',
    renommer: 'Renommer le document',
    supprimer: 'Supprimer le document',
    nomDu: 'Nom du document',
    deposer: 'Déposer pour ajouter aux documents',
    modifierPourDeposer: '« Modifier » pour ajouter un document',
  },
  contrat: {
    aucun: 'Aucun contrat',
    exemples: 'Contrat de travail, avenants…',
    ajouter: 'Ajouter un contrat',
    exemple: 'Ex. Contrat de travail',
    renommer: 'Renommer le contrat',
    supprimer: 'Supprimer le contrat',
    nomDu: 'Nom du contrat',
    deposer: 'Déposer pour ajouter aux contrats',
    modifierPourDeposer: '« Modifier » pour ajouter un contrat',
  },
}

/** The documents of one category: `contrat` in the « Contrat » tab, `autre`
 *  (the default) in « Documents ». Both read the fiche's one list. */
export function DocumentsTab({ employeId, isEditing, categorie = 'autre' }: {
  employeId: number
  isEditing: boolean
  categorie?: CategorieDocument
}) {
  const queryClient = useQueryClient()
  const { data: tous, isLoading, isError } = useDocumentsRh(employeId)
  const data = tous?.filter((d) => d.categorie === categorie)
  const textes = TEXTES[categorie]
  const [vu, setVu] = useState<DocumentRh | null>(null)
  const [renomme, setRenomme] = useState<DocumentRh | null>(null)
  const [ajoutOuvert, setAjoutOuvert] = useState(false)
  const [aSupprimer, setASupprimer] = useState<DocumentRh | null>(null)

  const rafraichir = () => {
    queryClient.invalidateQueries({ queryKey: cleDocuments(employeId) })
    // An avis renamed or deleted here is also listed on its arrêt (ArretsCard.tsx, `cleArrets`).
    queryClient.invalidateQueries({ queryKey: ['rh', 'employe', employeId, 'arrets'] })
  }

  const suppression = useMutation({
    mutationFn: (d: DocumentRh) => apiFetch(`/rh/employes/${employeId}/documents/${d.id}`, { method: 'DELETE' }),
    onSuccess: () => { rafraichir(); setASupprimer(null) },
  })

  // View mode opens the document; edit mode opens its label (§8.3).
  const ouvrir = (d: DocumentRh) => {
    if (isEditing) { setRenomme(d); return }
    ouvrirDocument(employeId, d, setVu)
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
          <p className="text-sm font-medium">{textes.aucun}</p>
          <p className="text-[11px] mt-1 text-center">
            {textes.exemples}{!isEditing && ' « Modifier » pour en ajouter.'}
          </p>
        </div>
      )}

      {data?.map((d) => {
        const Icone = d.typeMime.startsWith('image/') ? ImageIcon : FileText
        return (
          <div
            key={d.id}
            onClick={() => ouvrir(d)}
            title={isEditing ? textes.renommer : 'Ouvrir le document'}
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
            {/* An avis of an arrêt de travail (ArretsCard.tsx): also listed on its arrêt. */}
            {d.arret && (
              <p className="text-[11px] text-muted-foreground ml-9 truncate">
                Arrêt de travail du {formatDateFr(d.arret.dateDebut)} au {formatDateFr(d.arret.dateFin)}
              </p>
            )}
          </div>
        )
      })}

      {isEditing && !isLoading && !isError && (
        <Button variant="ghost" size="sm" className="w-full text-muted-foreground hover:text-foreground" onClick={() => setAjoutOuvert(true)}>
          <Plus className="h-4 w-4 mr-1.5" />{textes.ajouter}
        </Button>
      )}

      <DocumentViewer employeId={employeId} document={vu} onClose={() => setVu(null)} />
      <AjoutDialog employeId={employeId} open={ajoutOuvert} onClose={() => setAjoutOuvert(false)} onAjoute={rafraichir} categorie={categorie} />
      <RenommerDialog employeId={employeId} document={renomme} onClose={() => setRenomme(null)} onRenomme={rafraichir} />
      <ConfirmDialog
        open={aSupprimer !== null}
        title={textes.supprimer}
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

/** Opens a document where the fiche can show it, else downloads it. Shared
 *  with the avis of an arrêt (ArretsCard.tsx): one viewer for both. */
export function ouvrirDocument(employeId: number, d: DocumentRh, voir: (d: DocumentRh) => void): void {
  if (documentAffichable(d.typeMime)) voir(d)
  // Anything a browser does not render safely is served as a download.
  else window.open(documentUrl(employeId, d), '_blank', 'noopener')
}

export function DocumentViewer({ employeId, document: d, onClose }: { employeId: number; document: DocumentRh | null; onClose: () => void }) {
  return <FichierViewer fichier={d ? { url: documentUrl(employeId, d), typeMime: d.typeMime, titre: d.libelle } : null} onClose={onClose} />
}

/** The fiche's one viewer, for any file it serves: a document, an avis, the
 *  signed scan of an interview (EntretiensCard.tsx). A PDF or an image only:
 *  the caller checks `documentAffichable` first. */
export function FichierViewer({ fichier: f, onClose }: {
  fichier: { url: string; typeMime: string; titre: string } | null
  onClose: () => void
}) {
  // § 18.B / § 21: asked with a HEAD first, so a file that is gone shows a
  // sentence, never the API's JSON inside a frame.
  const [etat, setEtat] = useState<'verification' | 'ok' | 'absent'>('verification')
  const url = f?.url
  useEffect(() => {
    if (!url) return
    let actif = true
    setEtat('verification')
    fetch(url, { method: 'HEAD', credentials: 'include' })
      .then((r) => { if (actif) setEtat(r.ok ? 'ok' : 'absent') })
      .catch(() => { if (actif) setEtat('absent') })
    return () => { actif = false }
  }, [url])

  if (!f || etat === 'verification') return null
  if (etat === 'absent') {
    return (
      <Dialog open onOpenChange={() => onClose()}>
        <DialogContent className="max-w-sm" onClose={onClose}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertCircle className="h-5 w-5 text-accent" />Fichier introuvable
            </DialogTitle>
          </DialogHeader>
          <p className="mt-4 text-sm text-muted-foreground">« {f.titre} » n’a pas pu être ouvert.</p>
          <DialogFooter className="mt-4">
            <Button variant="outline" onClick={onClose}><X className="h-3.5 w-3.5 mr-1.5" />Fermer</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }
  return (
    <Dialog open onOpenChange={() => onClose()}>
      {f.typeMime === 'application/pdf' ? (
        <div className="relative z-50 w-[60vw] max-w-3xl h-[95vh]" onClick={(e) => e.stopPropagation()}>
          <iframe src={`${f.url}#view=FitH`} className="w-full h-full rounded-lg bg-white" title={f.titre} />
        </div>
      ) : (
        <div className="relative z-50 max-w-[90vw] max-h-[95vh] flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
          <img src={f.url} alt={f.titre} className="max-w-full max-h-[95vh] object-contain rounded-lg bg-white" />
        </div>
      )}
    </Dialog>
  )
}

// ── Add: one file and its label ────────────────────────

/** What the browser can refuse before sending; the API checks again. */
function refusFichier(f: File): string | null {
  if (f.size === 0) return 'Ce fichier est vide.'
  if (f.size > MAX_DOCUMENT_BYTES) return `« ${f.name} » dépasse 15 Mo.`
  return null
}

/** The ONE way a file reaches a fiche, from the dialog and from a drop.
 *  Throws an Error carrying the API's own sentence. */
async function envoyerDocument(employeId: number, fichier: File, libelle: string, ou: { arretId?: number; categorie?: CategorieDocument }): Promise<void> {
  const fd = new FormData()
  fd.append('fichier', fichier)
  fd.append('libelle', libelle.trim())
  if (!ou.arretId) fd.append('categorie', ou.categorie ?? 'autre')
  // Multipart: the browser sets the boundary, so not apiFetch (JSON only).
  const cible = ou.arretId ? `arrets/${ou.arretId}/documents` : 'documents'
  const res = await fetch(`${API_URL}/rh/employes/${employeId}/${cible}`, { method: 'POST', body: fd, credentials: 'include' })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.message ?? `Erreur HTTP ${res.status}`)
  }
}

/** `arretId`: the file is an avis of that arrêt de travail (ArretsCard.tsx).
 *  It is stored as a document of the fiche all the same. `categorie`: the tab
 *  it is added from; an avis is never a contract. */
export function AjoutDialog({ employeId, open, onClose, onAjoute, arretId, categorie = 'autre' }: {
  employeId: number
  open: boolean
  onClose: () => void
  onAjoute: () => void
  arretId?: number
  categorie?: CategorieDocument
}) {
  const textes = TEXTES[categorie]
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
      await envoyerDocument(employeId, fichier, libelle, { arretId, categorie })
    },
    onSuccess: () => { onAjoute(); onClose() },
    onError: (err) => setErreur(err instanceof Error ? err.message : 'L’ajout a échoué.'),
  })

  const choisir = (f: File | undefined) => {
    if (!f) return
    setErreur(null)
    const refus = refusFichier(f)
    if (refus) { setErreur(refus); return }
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
            <Plus className="h-5 w-5 text-accent" />{arretId ? 'Joindre un avis' : textes.ajouter}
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
              {/* § 22: a picked file can be cleared. */}
              {fichier && (
                <Button variant="ghost" size="sm" className="h-8 px-2 flex-shrink-0" title="Retirer le fichier" onClick={() => setFichier(null)}>
                  <X className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground">15 Mo au maximum. Un PDF ou une image s’ouvre dans la fiche, un autre fichier se télécharge.</p>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">{arretId ? 'Nom du document' : textes.nomDu}</label>
            <input className={inputClass} value={libelle} maxLength={200} onChange={(e) => setLibelle(e.target.value)} placeholder={arretId ? 'Ex. Avis de prolongation' : textes.exemple} />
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

// ── Drop: files dragged onto a tab ─────────────────────

/** Wraps a tab's content so files dropped on it are added to the fiche in
 *  `categorie`, each exactly as « Ajouter » would (same route, same checks, the
 *  label from the file name). The button stays: a drop is one more way in.
 *  Like the button, only in edit mode. Several files: one after the other, a
 *  refusal never loses the others, and the refused ones are named. Wired on
 *  « Contrat » only (Vincent 2026-12-04: « on peut glisser/déposer dans
 *  contrat »); another tab takes it by wrapping its content the same way. */
export function DepotDocuments({ employeId, isEditing, categorie, children }: {
  employeId: number
  isEditing: boolean
  categorie: CategorieDocument
  children: React.ReactNode
}) {
  const queryClient = useQueryClient()
  const textes = TEXTES[categorie]
  const [enCours, setEnCours] = useState(false)
  const [refuses, setRefuses] = useState<Array<{ nom: string; raison: string }>>([])

  const deposer = async (fichiers: File[]) => {
    if (enCours) return
    setEnCours(true)
    setRefuses([])
    const rates: Array<{ nom: string; raison: string }> = []
    for (const f of fichiers) {
      const refus = refusFichier(f)
      if (refus) { rates.push({ nom: f.name, raison: f.size === 0 ? refus : 'Plus de 15 Mo.' }); continue }
      try {
        await envoyerDocument(employeId, f, sansExtension(f.name), { categorie })
      } catch (err) {
        rates.push({ nom: f.name, raison: err instanceof Error ? err.message : 'L’ajout a échoué.' })
      }
    }
    queryClient.invalidateQueries({ queryKey: cleDocuments(employeId) })
    setRefuses(rates)
    setEnCours(false)
  }

  return (
    <FileDropZone
      className="min-h-full space-y-2"
      enabled={isEditing && !enCours}
      message={textes.deposer}
      disabledMessage={enCours ? undefined : textes.modifierPourDeposer}
      onFiles={deposer}
    >
      {children}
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
    </FileDropZone>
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
  const textes = TEXTES[d.categorie] ?? TEXTES.autre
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
            <Pencil className="h-5 w-5 text-accent" />{textes.renommer}
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">{textes.nomDu}</label>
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
