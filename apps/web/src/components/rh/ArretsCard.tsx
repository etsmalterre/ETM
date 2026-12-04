// RH › Employés › centre › « Arrêts de travail »: the sick leaves of an
// employee, above the Suivi. An arrêt is an object of its own: not a Suivi
// entry (append-only, and an arrêt changes: prolongation, early return), not a
// bare document (no dates, so nobody could tell who is absent today).
// Rules: apps/api/src/lib/rh-arrets.ts. The API computes the state, the days
// and the order; nothing is derived here.
//
// ⚠️ NEVER a medical reason: no « motif » field, here or in the API.
// ⚠️ No red, no amber anywhere on this card: an employee on leave is waiting,
// Malterre has nothing to do (the red / amber rule of every Malterre app).
//
// A new arrêt, a prolongation and one more avis are saved on their own, in
// view mode too, like an event of the Suivi: never part of the fiche's draft.
// Correcting and deleting follow the Documents tab: edit mode, with a confirm.
// A prolongation pushes the end of the SAME arrêt: never a second row.

import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  CalendarOff,
  CalendarPlus,
  Loader2,
  MessageSquare,
  Paperclip,
  Pencil,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PopoverSelect } from '@/components/ui/popover-select'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { AjoutDialog, DocumentViewer, ouvrirDocument } from '@/components/rh/DocumentsTab'
import { apiFetch, API_URL } from '@/lib/api'
import { formatFileSize } from '@/lib/email'
import { cn } from '@/lib/utils'
import {
  MAX_DOCUMENT_BYTES,
  MAX_NOTE_ARRET,
  NATURES_ARRET,
  formatDateFr,
  formatJours,
  libelleNature,
  todayIso,
  type ArretRh,
  type ArretsFiche,
  type DocumentRh,
  type NatureArret,
} from '@/lib/rh'

// § 11: the standard input, h-8.
const inputClass = 'w-full h-8 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'
/** Past arrêts shown before « Afficher les précédents ». */
const PASSES_VISIBLES = 3

/** Under the fiche's own key, so whatever refreshes the fiche refreshes them. */
export const cleArrets = (employeId: number) => ['rh', 'employe', employeId, 'arrets'] as const

export function useArretsRh(employeId: number | null, enabled = true) {
  return useQuery<ArretsFiche>({
    queryKey: cleArrets(employeId ?? 0),
    queryFn: () => apiFetch(`/rh/employes/${employeId}/arrets`),
    enabled: enabled && employeId !== null,
    retry: false,
  })
}

/** A multipart write: the browser sets the boundary, so not apiFetch (JSON only). */
async function envoyer(url: string, donnees: unknown, fichier: File | null): Promise<void> {
  const fd = new FormData()
  fd.append('donnees', JSON.stringify(donnees))
  if (fichier) fd.append('fichier', fichier)
  const res = await fetch(`${API_URL}${url}`, { method: 'POST', body: fd, credentials: 'include' })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.message ?? `Erreur HTTP ${res.status}`)
  }
}

export function ArretsCard({ employeId, isEditing }: { employeId: number; isEditing: boolean }) {
  const queryClient = useQueryClient()
  const { data, isLoading, isError } = useArretsRh(employeId)
  const [saisie, setSaisie] = useState<{ arret: ArretRh | null } | null>(null)
  const [aProlonger, setAProlonger] = useState<ArretRh | null>(null)
  const [avisPour, setAvisPour] = useState<ArretRh | null>(null)
  const [aSupprimer, setASupprimer] = useState<ArretRh | null>(null)
  const [vu, setVu] = useState<DocumentRh | null>(null)
  const [tousLesPasses, setTousLesPasses] = useState(false)

  // The fiche's key covers the arrêts, the documents (an avis is one) and the
  // header's badge; the list wears the « En arrêt » chip.
  const rafraichir = () => {
    queryClient.invalidateQueries({ queryKey: ['rh', 'employe', employeId] })
    queryClient.invalidateQueries({ queryKey: ['rh', 'employes'] })
  }

  const suppression = useMutation({
    mutationFn: (a: ArretRh) => apiFetch(`/rh/employes/${employeId}/arrets/${a.id}`, { method: 'DELETE' }),
    onSuccess: () => { rafraichir(); setASupprimer(null) },
  })

  const arrets = data?.arrets ?? []
  const passes = arrets.filter((a) => a.etat === 'termine')
  const masques = tousLesPasses ? 0 : Math.max(0, passes.length - PASSES_VISIBLES)
  const visibles = masques > 0 ? arrets.slice(0, arrets.length - masques) : arrets
  // A prolongation often arrives once the arrêt has ended: the latest past
  // arrêt can still be prolonged, the older ones cannot.
  const dernierPasse = passes[0]?.id ?? null

  return (
    <>
      {/* The body of the fiche's « Arrêts de travail » tab: no card around it, the tab already names it. */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          {!!data && data.joursDouzeMois > 0 && (
            <p className="text-xs text-muted-foreground">{formatJours(data.joursDouzeMois)} sur les 12 derniers mois</p>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 ml-auto text-accent hover:text-accent hover:bg-accent/10"
            title="Nouvel arrêt"
            onClick={() => setSaisie({ arret: null })}
          >
            <Plus className="h-3.5 w-3.5 sm:mr-1" />
            <span className="hidden sm:inline">Nouvel arrêt</span>
          </Button>
        </div>
          {isLoading ? (
            <div className="h-10 bg-muted animate-pulse rounded" />
          ) : isError ? (
            <p className="text-sm text-destructive flex items-center gap-1.5"><AlertCircle className="h-4 w-4" />Les arrêts n’ont pas pu être chargés.</p>
          ) : arrets.length === 0 ? (
            <p className="text-sm text-muted-foreground italic">Aucun arrêt de travail.</p>
          ) : (
            <>
              {visibles.map((a) => (
                <ArretItem
                  key={a.id}
                  arret={a}
                  isEditing={isEditing}
                  prolongeable={a.etat !== 'termine' || a.id === dernierPasse}
                  onProlonger={() => setAProlonger(a)}
                  onJoindre={() => setAvisPour(a)}
                  onCorriger={() => setSaisie({ arret: a })}
                  onSupprimer={() => { suppression.reset(); setASupprimer(a) }}
                  onVoir={(d) => ouvrirDocument(employeId, d, setVu)}
                />
              ))}
              {passes.length > PASSES_VISIBLES && (
                <button
                  type="button"
                  onClick={() => setTousLesPasses((v) => !v)}
                  className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                >
                  {tousLesPasses ? 'Masquer les arrêts plus anciens' : `Afficher les arrêts plus anciens (${masques})`}
                </button>
              )}
            </>
          )}
      </div>

      <ArretDialog
        employeId={employeId}
        ouvert={saisie !== null}
        arret={saisie?.arret ?? null}
        onClose={() => setSaisie(null)}
        onEnregistre={rafraichir}
      />
      <ProlongerDialog employeId={employeId} arret={aProlonger} onClose={() => setAProlonger(null)} onProlonge={rafraichir} />
      <AjoutDialog
        employeId={employeId}
        arretId={avisPour?.id}
        open={avisPour !== null}
        onClose={() => setAvisPour(null)}
        onAjoute={rafraichir}
      />
      <DocumentViewer employeId={employeId} document={vu} onClose={() => setVu(null)} />
      <ConfirmDialog
        open={aSupprimer !== null}
        title="Supprimer l’arrêt"
        description={aSupprimer
          ? `L’arrêt du ${formatDateFr(aSupprimer.dateDebut)} au ${formatDateFr(aSupprimer.dateFin)} sera supprimé.${
              aSupprimer.documents.length > 0
                ? ` ${aSupprimer.documents.length === 1 ? 'Son avis reste' : `Ses ${aSupprimer.documents.length} avis restent`} dans les documents de la fiche.`
                : ''
            }`
          : undefined}
        isPending={suppression.isPending}
        error={suppression.error ? ((suppression.error as Error & { body?: { message?: string } }).body?.message ?? 'La suppression a échoué.') : null}
        onCancel={() => { setASupprimer(null); suppression.reset() }}
        onConfirm={() => { if (aSupprimer) suppression.mutate(aSupprimer) }}
      />
    </>
  )
}

// ── One arrêt ──────────────────────────────────────────

function ArretItem({ arret: a, isEditing, prolongeable, onProlonger, onJoindre, onCorriger, onSupprimer, onVoir }: {
  arret: ArretRh
  isEditing: boolean
  prolongeable: boolean
  onProlonger: () => void
  onJoindre: () => void
  onCorriger: () => void
  onSupprimer: () => void
  onVoir: (d: DocumentRh) => void
}) {
  const passe = a.etat === 'termine'
  const enCours = a.etat === 'en_cours'
  return (
    // Neutral on purpose: zinc for the running arrêt and those to come, muted
    // for the past ones. Never a red nor an amber edge.
    <div className={cn('group rounded-lg border-l-4 border border-border/60 bg-zinc-100/80 p-3', passe ? 'border-l-border' : 'border-l-zinc-500/60')}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className={cn('h-7 w-7 rounded-md flex items-center justify-center flex-shrink-0', passe ? 'bg-muted' : 'bg-zinc-500/10')}>
            <CalendarOff className={cn('h-3.5 w-3.5', passe ? 'text-muted-foreground' : 'text-zinc-600')} />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-medium truncate">{libelleNature(a.nature)}</p>
            <p className="text-[11px] text-muted-foreground truncate">
              Du {formatDateFr(a.dateDebut)} au {formatDateFr(a.dateFin)} · {formatJours(a.jours)}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {enCours && <Badge variant="secondary" className="text-[10px] py-0">En cours</Badge>}
          {a.etat === 'a_venir' && <Badge variant="outline" className="text-[10px] py-0 text-muted-foreground">À venir</Badge>}
          {prolongeable && (
            <Button
              variant="outline"
              size="sm"
              // One obvious gesture on the running arrêt; on the others it waits for the hover.
              className={cn('h-7 px-2 text-xs bg-white', !enCours && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity')}
              title="Repousser la fin de cet arrêt et joindre le nouvel avis"
              onClick={onProlonger}
            >
              <CalendarPlus className="h-3.5 w-3.5 mr-1" />Prolonger
            </Button>
          )}
          {isEditing && (
            <div className="flex gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
              <Button variant="ghost" size="icon" className="h-6 w-6" title="Corriger l’arrêt" onClick={onCorriger}>
                <Pencil className="h-3 w-3" />
              </Button>
              <Button variant="ghost" size="icon" className="h-6 w-6 text-destructive hover:text-destructive" title="Supprimer l’arrêt" onClick={onSupprimer}>
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          )}
        </div>
      </div>

      <div className="ml-9 mt-2 space-y-1.5">
        {a.note.trim() && (
          <div className="flex items-start gap-1.5">
            <MessageSquare className="h-3 w-3 text-muted-foreground/50 flex-shrink-0 mt-0.5" />
            <p className="text-[11px] text-muted-foreground italic">{a.note.trim()}</p>
          </div>
        )}
        <div className="flex flex-wrap gap-1.5">
          {a.documents.map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => onVoir(d)}
              title={`${d.nomFichier} · ajouté le ${new Date(d.ajouteLe).toLocaleDateString('fr-FR')} par ${d.ajoutePar}`}
              className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-white px-2 py-0.5 text-[11px] hover:border-accent/50 hover:text-accent transition-colors max-w-full"
            >
              <Paperclip className="h-3 w-3 flex-shrink-0" />
              <span className="truncate">{d.libelle}</span>
            </button>
          ))}
          <button
            type="button"
            onClick={onJoindre}
            title="Joindre un avis à cet arrêt"
            className="inline-flex items-center gap-1 rounded-md border border-dashed border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground hover:border-accent/40 hover:text-accent transition-colors"
          >
            <Plus className="h-3 w-3" />Joindre un avis
          </button>
        </div>
      </div>
    </div>
  )
}

// ── The file of an avis ────────────────────────────────

function ChampAvis({ label, fichier, onChoisi, onErreur }: {
  label: string
  fichier: File | null
  onChoisi: (f: File | null) => void
  onErreur: (message: string) => void
}) {
  const fileRef = useRef<HTMLInputElement | null>(null)
  const choisir = (f: File | undefined) => {
    if (!f) return
    if (f.size === 0) { onErreur('Ce fichier est vide.'); return }
    if (f.size > MAX_DOCUMENT_BYTES) { onErreur(`« ${f.name} » dépasse 15 Mo.`); return }
    onChoisi(f)
  }
  return (
    <div className="space-y-1">
      <label className="text-xs font-medium text-muted-foreground">{label}</label>
      <div className="flex items-center gap-1">
        <input
          ref={fileRef}
          type="file"
          accept=".pdf,image/*"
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
          <span className={cn('truncate', !fichier && 'text-muted-foreground')}>{fichier ? fichier.name : 'Choisir un fichier (facultatif)'}</span>
          {fichier && <span className="text-muted-foreground flex-shrink-0 ml-auto">{formatFileSize(fichier.size)}</span>}
        </button>
        {fichier && (
          <Button variant="ghost" size="sm" className="h-8 px-2 flex-shrink-0" title="Retirer le fichier" onClick={() => onChoisi(null)}>
            <X className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    </div>
  )
}

// ── New arrêt, or the correction of one ────────────────

const OPTIONS_NATURE = NATURES_ARRET.map((n, i) => ({ id: i + 1, primary: n.label }))

function ArretDialog({ employeId, ouvert, arret, onClose, onEnregistre }: {
  employeId: number
  ouvert: boolean
  /** null = a new arrêt; else the one being corrected. */
  arret: ArretRh | null
  onClose: () => void
  onEnregistre: () => void
}) {
  const [nature, setNature] = useState<NatureArret>('maladie')
  const [dateDebut, setDateDebut] = useState('')
  const [dateFin, setDateFin] = useState('')
  const [note, setNote] = useState('')
  const [fichier, setFichier] = useState<File | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)

  // Fresh form on every open.
  useEffect(() => {
    if (!ouvert) return
    setNature(arret?.nature ?? 'maladie')
    setDateDebut(arret?.dateDebut ?? todayIso())
    setDateFin(arret?.dateFin ?? '')
    setNote(arret?.note ?? '')
    setFichier(null)
    setErreur(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ouvert])

  const envoi = useMutation({
    mutationFn: async () => {
      const donnees = { nature, dateDebut, dateFin, note: note.trim() }
      if (arret) {
        await apiFetch(`/rh/employes/${employeId}/arrets/${arret.id}`, { method: 'PUT', body: JSON.stringify(donnees) })
        return
      }
      await envoyer(`/rh/employes/${employeId}/arrets`, donnees, fichier)
    },
    onSuccess: () => { onEnregistre(); onClose() },
    onError: (err: Error & { body?: { message?: string } }) => setErreur(err.body?.message ?? err.message ?? 'L’enregistrement a échoué.'),
  })

  const fermer = () => { if (!envoi.isPending) onClose() }
  const finAvantDebut = !!dateDebut && !!dateFin && dateFin < dateDebut
  const complet = !!dateDebut && !!dateFin && !finAvantDebut

  return (
    <Dialog open={ouvert} onOpenChange={(o) => { if (!o) fermer() }}>
      <DialogContent className="max-w-md max-h-[90dvh] overflow-y-auto" onClose={fermer}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {arret ? <Pencil className="h-5 w-5 text-accent" /> : <CalendarOff className="h-5 w-5 text-accent" />}
            {arret ? 'Corriger l’arrêt' : 'Nouvel arrêt'}
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Nature</label>
            <PopoverSelect
              hideEmpty
              options={OPTIONS_NATURE}
              value={NATURES_ARRET.findIndex((n) => n.cle === nature) + 1}
              onChange={(id) => { const n = NATURES_ARRET[id - 1]; if (n) setNature(n.cle) }}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Du</label>
              <input className={inputClass} type="date" value={dateDebut} onChange={(e) => setDateDebut(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Au (fin prévue)</label>
              <input className={inputClass} type="date" value={dateFin} min={dateDebut || undefined} onChange={(e) => setDateFin(e.target.value)} autoFocus={!arret} />
            </div>
          </div>
          {!arret && (
            <ChampAvis label="Avis d’arrêt" fichier={fichier} onChoisi={(f) => { setErreur(null); setFichier(f) }} onErreur={setErreur} />
          )}
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Note</label>
            <input
              className={inputClass}
              value={note}
              maxLength={MAX_NOTE_ARRET}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Facultatif. Jamais de motif médical."
            />
          </div>
          {(erreur || finAvantDebut) && (
            <p className="text-xs text-destructive flex items-center gap-1">
              <AlertCircle className="h-3 w-3 flex-shrink-0" />{finAvantDebut ? 'La fin de l’arrêt ne peut pas précéder son début.' : erreur}
            </p>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={fermer} disabled={envoi.isPending}><X className="h-3.5 w-3.5 mr-1.5" />Annuler</Button>
          <Button onClick={() => { setErreur(null); envoi.mutate() }} disabled={!complet || envoi.isPending}>
            {envoi.isPending && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Prolongation: a new end and its avis, on the same arrêt ──

function ProlongerDialog({ employeId, arret, onClose, onProlonge }: {
  employeId: number
  arret: ArretRh | null
  onClose: () => void
  onProlonge: () => void
}) {
  const [dateFin, setDateFin] = useState('')
  const [fichier, setFichier] = useState<File | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)

  useEffect(() => {
    if (!arret) return
    setDateFin('')
    setFichier(null)
    setErreur(null)
  }, [arret])

  const envoi = useMutation({
    mutationFn: () => envoyer(`/rh/employes/${employeId}/arrets/${arret?.id}/prolongation`, { dateFin }, fichier),
    onSuccess: () => { onProlonge(); onClose() },
    onError: (err) => setErreur(err instanceof Error ? err.message : 'L’enregistrement a échoué.'),
  })

  if (!arret) return null
  const fermer = () => { if (!envoi.isPending) onClose() }
  const pasRepoussee = !!dateFin && dateFin <= arret.dateFin

  return (
    <Dialog open onOpenChange={(o) => { if (!o) fermer() }}>
      <DialogContent className="max-w-md" onClose={fermer}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarPlus className="h-5 w-5 text-accent" />Prolonger l’arrêt
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <p className="text-sm text-muted-foreground">
            {libelleNature(arret.nature)}, du {formatDateFr(arret.dateDebut)} au {formatDateFr(arret.dateFin)}.
          </p>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Nouvelle date de fin</label>
            <input className={inputClass} type="date" value={dateFin} min={arret.dateFin} onChange={(e) => setDateFin(e.target.value)} autoFocus />
          </div>
          <ChampAvis label="Avis de prolongation" fichier={fichier} onChoisi={(f) => { setErreur(null); setFichier(f) }} onErreur={setErreur} />
          {(erreur || pasRepoussee) && (
            <p className="text-xs text-destructive flex items-center gap-1">
              <AlertCircle className="h-3 w-3 flex-shrink-0" />
              {pasRepoussee ? `La nouvelle fin doit être après le ${formatDateFr(arret.dateFin)}.` : erreur}
            </p>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={fermer} disabled={envoi.isPending}><X className="h-3.5 w-3.5 mr-1.5" />Annuler</Button>
          <Button onClick={() => { setErreur(null); envoi.mutate() }} disabled={!dateFin || pasRepoussee || envoi.isPending}>
            {envoi.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <CalendarPlus className="h-3.5 w-3.5 mr-1.5" />}
            Prolonger
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
