// RH › Employés › centre › tab « Entretiens »: the interview campaigns the
// person takes part in. The campaign is WRITTEN in
// RH › Entretiens (points, prints); the signed paper is FILED here, on the
// person's record (Vincent, 2026-12-04), and found here without scrolling the
// Suivi. Storage unchanged: the scan is an « Entretien » event of the Suivi,
// written by the signing transaction (hash chain); a wrong scan is replaced
// the Suivi's way, by a rectificatif, in edit mode like any correction.
// « Ouvrir » reads it through this tab's own route (`signatureUrl`), so the tab
// works for someone who does not have the Suivi's.
// The API computes every status; nothing is derived here.
//
// ⚠️ No red, no amber: a status names where a part stands, nothing is due
// (the red / amber rule of every Malterre app).

import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Check, FileSignature, Loader2, Printer, Upload, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FichierViewer } from '@/components/rh/DocumentsTab'
import { apiFetch, API_URL } from '@/lib/api'
import { formatFileSize } from '@/lib/email'
import { cn } from '@/lib/utils'
import { documentAffichable, formatDateFr, todayIso } from '@/lib/rh'
import {
  LIBELLES_STATUT,
  MAX_SCAN_BYTES,
  PARTIES,
  documentPartieUrl,
  libelleTypeEntretien,
  signatureUrl,
  type EntretienEmploye,
  type PartieEntretien,
  type PartieParticipant,
  type StatutPartie,
} from '@/lib/rh-entretiens'

// § 11: the standard input, h-8.
const inputClass = 'w-full h-8 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'
/** Campaigns shown before « Afficher les entretiens précédents ». */
const VISIBLES = 4

/** Under the fiche's own key, so whatever refreshes the fiche refreshes them. */
export const cleEntretiensEmploye = (employeId: number) => ['rh', 'employe', employeId, 'entretiens'] as const

/** Where a part stands, neutral on purpose. Shared with RH › Entretiens. */
export function StatutPill({ statut, prefixe }: { statut: StatutPartie; prefixe?: string }) {
  return (
    <Badge
      variant={statut === 'a_signer' ? 'secondary' : 'outline'}
      className={cn('text-[10px] py-0 gap-1 flex-shrink-0', statut !== 'a_signer' && 'text-muted-foreground')}
    >
      {statut === 'signe' && <Check className="h-2.5 w-2.5" />}
      {prefixe ? `${prefixe} : ${LIBELLES_STATUT[statut].toLowerCase()}` : LIBELLES_STATUT[statut]}
    </Badge>
  )
}

interface Cible {
  entretien: EntretienEmploye
  partie: PartieEntretien
}

/** The body of the fiche's « Entretiens » tab (no card around it: the tab already names it). */
export function EntretiensCard({ employeId, nom, isEditing }: { employeId: number; nom: string; isEditing: boolean }) {
  const queryClient = useQueryClient()
  const [tout, setTout] = useState(false)
  const [aSigner, setASigner] = useState<Cible | null>(null)
  const [vu, setVu] = useState<{ url: string; typeMime: string; titre: string } | null>(null)

  const { data: entretiens, isLoading, isError } = useQuery<EntretienEmploye[]>({
    queryKey: cleEntretiensEmploye(employeId),
    queryFn: () => apiFetch(`/rh/employes/${employeId}/entretiens`),
    retry: false,
  })
  // Another fiche: back to the latest campaigns.
  useEffect(() => { setTout(false) }, [employeId])

  const ouvrir = (e: EntretienEmploye, partie: PartieEntretien) => {
    const s = e[partie].signature
    if (!s?.piece) return
    const url = signatureUrl(employeId, s.idevenement, s.piece.id)
    if (documentAffichable(s.piece.typeMime)) setVu({ url, typeMime: s.piece.typeMime, titre: s.piece.nom })
    else window.open(url, '_blank', 'noopener')
  }

  const visibles = tout ? (entretiens ?? []) : (entretiens ?? []).slice(0, VISIBLES)
  const enPlus = Math.max(0, (entretiens?.length ?? 0) - VISIBLES)

  return (
    <>
      <div className="space-y-2">
          {isLoading ? (
            <div className="flex justify-center py-3"><Loader2 className="h-5 w-5 animate-spin text-accent" /></div>
          ) : isError ? (
            <p className="text-sm text-destructive flex items-center gap-1.5"><AlertCircle className="h-4 w-4" />Impossible de charger les entretiens.</p>
          ) : !entretiens?.length ? (
            <p className="text-sm text-muted-foreground italic">Aucun entretien.</p>
          ) : (
            <>
              {visibles.map((e) => (
                // § 7: through cn(), which resolves the thin left edge; a static string draws a 4 px bar.
                <div key={e.identretien} className={cn('rounded-lg border-l-4 border border-border/60 bg-zinc-100/80 p-3 space-y-2', 'border-l-border')}>
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{e.titre}</p>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {[libelleTypeEntretien(e.type), e.periode].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  {PARTIES.map((partie) => (
                    <LignePartie
                      key={partie.cle}
                      label={partie.label}
                      partie={e[partie.cle]}
                      isEditing={isEditing}
                      onImprimer={() => window.open(documentPartieUrl(e.identretien, e.idparticipant, partie.cle), '_blank', 'noopener')}
                      onSigner={() => setASigner({ entretien: e, partie: partie.cle })}
                      onOuvrir={() => ouvrir(e, partie.cle)}
                    />
                  ))}
                </div>
              ))}
              {enPlus > 0 && (
                <button
                  type="button"
                  onClick={() => setTout((v) => !v)}
                  className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                >
                  {tout ? 'Masquer les entretiens précédents' : `Afficher les entretiens précédents (${enPlus})`}
                </button>
              )}
            </>
          )}
      </div>

      <SignatureDialog
        cible={aSigner}
        nom={nom}
        onClose={() => setASigner(null)}
        onSigne={() => {
          queryClient.invalidateQueries({ queryKey: cleEntretiensEmploye(employeId) })
          // The signed interview is an event of the Suivi, and the campaign's count follows.
          queryClient.invalidateQueries({ queryKey: ['rh', 'evenements', employeId] })
          queryClient.invalidateQueries({ queryKey: ['rh', 'entretiens'] })
          queryClient.invalidateQueries({ queryKey: ['rh', 'entretien'] })
        }}
      />

      <FichierViewer fichier={vu} onClose={() => setVu(null)} />
    </>
  )
}

function LignePartie({ label, partie, isEditing, onImprimer, onSigner, onOuvrir }: {
  label: string
  partie: PartieParticipant
  isEditing: boolean
  onImprimer: () => void
  onSigner: () => void
  onOuvrir: () => void
}) {
  const { statut, signature } = partie
  return (
    <div className="group flex items-center gap-2 flex-wrap rounded-md border border-border/60 bg-white px-2.5 py-1.5">
      <div className="min-w-0 flex-1 flex items-center gap-2 flex-wrap">
        <p className="text-sm">{label}</p>
        <StatutPill statut={statut} />
        {signature && <span className="text-[11px] text-muted-foreground">le {formatDateFr(signature.dateEntretien)}</span>}
      </div>
      {/* A wrong scan is replaced the Suivi's way, in edit mode like any correction. */}
      {statut === 'signe' && isEditing && (
        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity" title="Remplacer le document signé" onClick={onSigner}>
          <Upload className="h-3.5 w-3.5 mr-1" />Remplacer
        </Button>
      )}
      {statut !== 'a_preparer' && (
        <Button variant="outline" size="sm" className="h-7 px-2 text-xs" title="Ouvrir le document à imprimer" onClick={onImprimer}>
          <Printer className="h-3.5 w-3.5 mr-1" />Imprimer
        </Button>
      )}
      {statut === 'a_signer' && (
        <Button variant="outline" size="sm" className="h-7 px-2 text-xs" title="Déposer le document signé" onClick={onSigner}>
          <Upload className="h-3.5 w-3.5 mr-1" />Document signé
        </Button>
      )}
      {signature?.piece && (
        <Button variant="outline" size="sm" className="h-7 px-2 text-xs" title={signature.piece.nom} onClick={onOuvrir}>
          <FileSignature className="h-3.5 w-3.5 mr-1" />Ouvrir
        </Button>
      )}
    </div>
  )
}

// ── The signed scan: to the employee's Suivi ───────────

function SignatureDialog({ cible, nom, onClose, onSigne }: {
  cible: Cible | null
  nom: string
  onClose: () => void
  onSigne: () => void
}) {
  const [date, setDate] = useState('')
  const [fichier, setFichier] = useState<File | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!cible) return
    setDate(cible.entretien[cible.partie].signature?.dateEntretien ?? todayIso())
    setFichier(null)
    setErreur(null)
  }, [cible])

  const envoi = useMutation({
    // Multipart: the browser sets the boundary, so not apiFetch (JSON only).
    mutationFn: async () => {
      if (!cible || !fichier) return
      const fd = new FormData()
      fd.append('donnees', JSON.stringify({ partie: cible.partie, dateEntretien: date }))
      fd.append('fichier', fichier)
      const { identretien, idparticipant } = cible.entretien
      const res = await fetch(`${API_URL}/rh/entretiens/${identretien}/participants/${idparticipant}/signature`, {
        method: 'POST',
        body: fd,
        credentials: 'include',
      })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        throw new Error(body?.message ?? `Erreur HTTP ${res.status}`)
      }
    },
    onSuccess: () => { onSigne(); onClose() },
    onError: (err) => setErreur(err instanceof Error ? err.message : 'L’enregistrement a échoué.'),
  })

  if (!cible) return null
  const remplace = cible.entretien[cible.partie].statut === 'signe'
  const label = PARTIES.find((x) => x.cle === cible.partie)!.label
  const fermer = () => { if (!envoi.isPending) onClose() }
  const choisir = (f: File | undefined) => {
    if (!f) return
    if (f.size === 0) { setErreur('Ce fichier est vide.'); return }
    if (f.size > MAX_SCAN_BYTES) { setErreur(`« ${f.name} » dépasse 15 Mo.`); return }
    setErreur(null)
    setFichier(f)
  }
  const futur = !!date && date > todayIso()

  return (
    <Dialog open onOpenChange={(o) => { if (!o) fermer() }}>
      <DialogContent className="max-w-md" onClose={fermer}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSignature className="h-5 w-5 text-accent" />{remplace ? 'Remplacer le document signé' : 'Document signé'}
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <p className="text-sm text-muted-foreground">
            {label}, {nom}. {remplace ? 'L’ancien document reste dans le Suivi.' : 'Le texte de cette partie sera figé.'}
          </p>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Date de l’entretien</label>
            <input className={inputClass} type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Document signé (PDF ou image)</label>
            <input
              ref={fileRef}
              type="file"
              accept=".pdf,image/jpeg,image/png,image/webp"
              className="hidden"
              onClick={(e) => { (e.target as HTMLInputElement).value = '' }}
              onChange={(e) => choisir(e.target.files?.[0])}
            />
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => fileRef.current?.click()} className={cn(inputClass, 'inline-flex items-center gap-1.5 hover:bg-accent/5 min-w-0 text-left')}>
                <Upload className="h-3.5 w-3.5 flex-shrink-0" />
                <span className={cn('truncate', !fichier && 'text-muted-foreground')}>{fichier ? fichier.name : 'Choisir un fichier'}</span>
                {fichier && <span className="text-muted-foreground flex-shrink-0 ml-auto">{formatFileSize(fichier.size)}</span>}
              </button>
              {/* § 22: a picked file can be cleared. */}
              {fichier && (
                <Button variant="ghost" size="sm" className="h-8 px-2 flex-shrink-0" title="Retirer le fichier" onClick={() => setFichier(null)}>
                  <X className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </div>
          {(erreur || futur) && (
            <p className="text-xs text-destructive flex items-center gap-1">
              <AlertCircle className="h-3 w-3 flex-shrink-0" />{futur ? 'La date de l’entretien ne peut pas être dans le futur.' : erreur}
            </p>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={fermer} disabled={envoi.isPending}><X className="h-3.5 w-3.5 mr-1.5" />Annuler</Button>
          <Button onClick={() => { setErreur(null); envoi.mutate() }} disabled={!date || futur || !fichier || envoi.isPending}>
            {envoi.isPending && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
