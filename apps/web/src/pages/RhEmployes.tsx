// RH › Employés: who works here: identity, photo, hire date, birthday.
// Fiche layout (mps_designer §4), three panels like every other Fiche: the
// list, the Suivi in the centre (what one works on), and on the right the
// fiche itself under three tabs, Identité, Contrat and Documents
// (components/rh/DocumentsTab.tsx). Behind the RH grant (components/rh/RhGate.tsx,
// apps/api/src/lib/rh-acces.ts). Data in the PostgreSQL database `rh`
// (apps/api/src/lib/rh-store.ts), never in HFSQL.
//
// One screen for both companies (2026-12-03): the console shows it under an
// ETM tab and a TRM tab, each with `societe`, and the list then holds that
// company's employees only. A fiche created there belongs to it; the field
// « Société » moves a fiche to the other one.
//
// Someone who left is ARCHIVED, never deleted (2026-12-03): the departure date
// is the one source of truth (API lib/rh-depart.ts, `employe.archive` computed
// there). « Archiver » asks for that date, « Désarchiver » clears it, and the
// list shows « Actifs » by default. An archived fiche stays fully usable.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  CalendarDays,
  Cake,
  FileText,
  IdCard,
  ImageIcon,
  Loader2,
  Mail,
  Pencil,
  Save,
  Trash2,
  User,
  X,
} from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { PopoverSelect, SearchableCombobox } from '@/components/ui/popover-select'
import { MasterDetailLayout } from '@/components/layout/MasterDetailLayout'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { UnsavedChangesDialog } from '@/components/shared/UnsavedChangesDialog'
import { useUnsavedGuard } from '@/hooks/useUnsavedGuard'
import { useAutoSelectFirst } from '@/hooks/useAutoSelectFirst'
import { useResponsiveLayout } from '@/hooks/useResponsiveLayout'
import { RhGate } from '@/components/rh/RhGate'
import { EmployeList, filtrerEmployes, filtrerParEtat, useEmployeSelection, useEmployes, type FiltreEtat } from '@/components/rh/EmployeList'
import { SuiviCard } from '@/components/rh/SuiviCard'
import { DocumentsTab, useDocumentsRh } from '@/components/rh/DocumentsTab'
import { apiFetch, API_URL } from '@/lib/api'
import { cn } from '@/lib/utils'
import {
  age,
  dateLocale,
  fmtHeures,
  formatAnciennete,
  formatDateFr,
  initiales,
  joursAvantAnniversaire,
  nomComplet,
  nomSociete,
  photoUrl,
  SOCIETES_RH,
  todayIso,
  type Employe,
  type SocieteRh,
} from '@/lib/rh'

const inputClass = 'w-full h-8 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'
const editSectionClass = 'border-l-4 border-l-accent/70 bg-accent/[0.03]'
const MAX_PHOTO_BYTES = 10 * 1024 * 1024
// PopoverSelect is keyed by number: the company's IDsociete (1 = ETM, 2 = TRM).
const OPTIONS_SOCIETE = SOCIETES_RH.map((x) => ({ id: x.id, primary: x.nom }))

interface Draft {
  prenom: string
  nom: string
  societe: SocieteRh
  poste: string
  email: string
  dateEmbauche: string
  dateNaissance: string
  dateDepart: string
  idutilisateur: number
  heuresContrat: string
}

function draftDe(e: Employe): Draft {
  return {
    prenom: e.prenom,
    nom: e.nom,
    societe: e.societe,
    poste: e.poste,
    email: e.email,
    dateEmbauche: e.dateEmbauche ?? '',
    dateNaissance: e.dateNaissance ?? '',
    dateDepart: e.dateDepart ?? '',
    idutilisateur: e.idutilisateur ?? 0,
    heuresContrat: String(e.heuresContrat).replace('.', ','),
  }
}

interface UtilisateurErp {
  IDutilisateur: number
  prenom: string | null
  nom: string | null
}

/** `societe`: the company whose employees are listed (the console's ETM and
 *  TRM tabs). Omitted = everyone. */
export function RhEmployes({ societe }: { societe?: SocieteRh }) {
  return (
    <RhGate>
      <RhEmployesScreen societe={societe} />
    </RhGate>
  )
}

function RhEmployesScreen({ societe }: { societe?: SocieteRh }) {
  const queryClient = useQueryClient()
  const [selectedId, setSelectedId] = useEmployeSelection(societe)
  const [searchQuery, setSearchQuery] = useState('')
  const [filtre, setFiltre] = useState<FiltreEtat>('actifs')
  const [isEditing, setIsEditing] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [autoEditForId, setAutoEditForId] = useState<number | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [archiverOuvert, setArchiverOuvert] = useState(false)
  const [confirmDesarchiver, setConfirmDesarchiver] = useState(false)
  // The right panel's tab is held here: « Nouveau » must open « Identité »,
  // where the name is typed. A plain « Modifier » leaves the tab alone.
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('identite')
  // Below 1400 px the right panel is a closed drawer: no focus sent into it.
  const { showSidebar } = useResponsiveLayout()
  const originalRef = useRef<Draft | null>(null)

  const { data: employes, isLoading, isError } = useEmployes()
  // One list in the cache for both companies: the tab only narrows it.
  const deLaSociete = useCallback(
    (liste: Employe[] | undefined) => (societe ? liste?.filter((e) => e.societe === societe) : liste),
    [societe],
  )
  const filtered = useMemo(
    () => filtrerEmployes(filtrerParEtat(deLaSociete(employes), filtre), searchQuery),
    [employes, deLaSociete, filtre, searchQuery],
  )

  useAutoSelectFirst({
    rows: filtered,
    selectedId,
    getId: (e) => e.id,
    select: setSelectedId,
    // Suspended while the list loads, or the remembered selection is dropped.
    suspended: isEditing || autoEditForId !== null || isLoading,
  })

  const { data: detail, isLoading: detailLoading } = useQuery<Employe>({
    queryKey: ['rh', 'employe', selectedId],
    queryFn: () => apiFetch(`/rh/employes/${selectedId}`),
    enabled: selectedId !== null,
    retry: false,
  })

  const startEdit = useCallback(() => {
    if (!detail) return
    const d = draftDe(detail)
    originalRef.current = d
    setDraft(d)
    setSaveError(null)
    setIsEditing(true)
  }, [detail])

  useEffect(() => {
    if (autoEditForId !== null && detail?.id === autoEditForId) {
      startEdit()
      setAutoEditForId(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoEditForId, detail])

  const isDirty = useMemo(() => {
    if (!isEditing || !draft || !originalRef.current) return false
    return JSON.stringify(draft) !== JSON.stringify(originalRef.current)
  }, [isEditing, draft])

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['rh', 'employes'] })
    queryClient.invalidateQueries({ queryKey: ['rh', 'employe', selectedId] })
  }, [queryClient, selectedId])

  const saveMutation = useMutation({
    mutationFn: () => {
      if (!draft) throw new Error('no draft')
      const heures = Number(draft.heuresContrat.replace(',', '.'))
      return apiFetch(`/rh/employes/${selectedId}`, {
        method: 'PUT',
        body: JSON.stringify({
          prenom: draft.prenom.trim(),
          nom: draft.nom.trim(),
          societe: draft.societe,
          poste: draft.poste.trim(),
          email: draft.email.trim(),
          dateEmbauche: draft.dateEmbauche || null,
          dateNaissance: draft.dateNaissance || null,
          dateDepart: draft.dateDepart || null,
          idutilisateur: draft.idutilisateur > 0 ? draft.idutilisateur : null,
          heuresContrat: heures,
        }),
      })
    },
    onSuccess: () => { invalidate(); setIsEditing(false) },
    onError: (err: Error & { body?: { issues?: Array<{ path: string[] }> } }) => {
      const champ = err.body?.issues?.[0]?.path?.[0]
      const libelles: Record<string, string> = {
        prenom: 'Le prénom est obligatoire.',
        email: 'L’adresse email n’est pas valide.',
        heuresContrat: 'Les heures du contrat doivent être un nombre entre 1 et 60.',
        dateDepart: 'La date de départ ne peut pas précéder la date d’embauche.',
      }
      setSaveError((champ && libelles[champ]) || 'L’enregistrement a échoué.')
    },
  })

  const createMutation = useMutation({
    mutationFn: () => apiFetch<{ id: number }>('/rh/employes', {
      method: 'POST',
      body: JSON.stringify({ prenom: 'Nouvel employé', nom: '', societe: societe ?? 'etm' }),
    }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['rh', 'employes'] })
      // A new fiche is active: show it in the list it belongs to.
      setFiltre('actifs')
      setSelectedId(data.id)
      setSidebarTab('identite')
      setAutoEditForId(data.id)
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/rh/employes/${id}`, { method: 'DELETE' }),
    onSuccess: (_d, deletedId) => {
      const cached = queryClient.getQueryData<Employe[]>(['rh', 'employes']) ?? []
      const remaining = filtrerEmployes(filtrerParEtat(deLaSociete(cached), filtre), searchQuery).filter((e) => e.id !== deletedId)
      queryClient.invalidateQueries({ queryKey: ['rh', 'employes'] })
      setConfirmDelete(false)
      setSelectedId(remaining[0]?.id ?? null)
    },
  })

  // « Archiver » (a date) and « Désarchiver » (null) write the departure date
  // alone, then leave edit mode, as Clients › Gestion does: the fiche moves to
  // the other filter and useAutoSelectFirst re-targets the list.
  const departMutation = useMutation({
    mutationFn: (dateDepart: string | null) => apiFetch(`/rh/employes/${selectedId}/depart`, {
      method: 'PUT',
      body: JSON.stringify({ dateDepart }),
    }),
    onSuccess: () => {
      invalidate()
      setIsEditing(false)
      setArchiverOuvert(false)
      setConfirmDesarchiver(false)
    },
  })
  const erreurDepart = departMutation.error
    ? ((departMutation.error as Error & { body?: { message?: string } }).body?.message ?? 'L’enregistrement a échoué.')
    : null

  // What a delete takes with it, for the confirm's text: asked only then.
  const documentsASupprimer = useDocumentsRh(selectedId, confirmDelete)
  const nbDocuments = documentsASupprimer.data?.length ?? 0

  const guard = useUnsavedGuard({
    isDirty,
    save: async () => { await saveMutation.mutateAsync() },
    onDiscard: () => setIsEditing(false),
  })

  const handleSelect = useCallback((id: number) => {
    guard.guardAction(() => {
      setIsEditing(false)
      setSelectedId(id)
    })
  }, [guard, setSelectedId])

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d))

  return (
    <>
      <MasterDetailLayout
        list={
          <EmployeList
            employes={filtered}
            isLoading={isLoading}
            isError={isError}
            selectedId={selectedId}
            onSelect={handleSelect}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            filtre={filtre}
            onFiltreChange={setFiltre}
            onNew={() => createMutation.mutate()}
            isCreating={createMutation.isPending}
            isEditing={isEditing}
          />
        }
        detailHeader={
          <DetailHeader
            employe={detail ?? null}
            isLoading={detailLoading && selectedId !== null}
            isEditing={isEditing}
            draft={draft}
            onStartEdit={startEdit}
            onCancel={() => setIsEditing(false)}
            onSave={() => { setSaveError(null); saveMutation.mutate() }}
            isSaving={saveMutation.isPending}
            onDelete={() => setConfirmDelete(true)}
            onArchiver={() => { departMutation.reset(); setArchiverOuvert(true) }}
            onDesarchiver={() => { departMutation.reset(); setConfirmDesarchiver(true) }}
          />
        }
        detail={
          <DetailMain
            employe={detail ?? null}
            isLoading={detailLoading && selectedId !== null}
            hasSelection={selectedId !== null}
            saveError={saveError}
          />
        }
        sidebar={selectedId !== null ? (
          <DetailSidebar
            employe={detail ?? null}
            isLoading={detailLoading}
            isEditing={isEditing}
            draft={draft}
            onDraft={set}
            onPhotoChanged={invalidate}
            activeTab={sidebarTab}
            onTabChange={setSidebarTab}
            autoFocusPrenom={showSidebar}
          />
        ) : null}
        sidebarTitle="Informations"
        hasSelection={selectedId !== null}
        onBack={() => guard.guardAction(() => { setIsEditing(false); setSelectedId(null) })}
      />

      <UnsavedChangesDialog open={guard.showDialog} onAction={guard.handleAction} isSaving={guard.isSaving} />

      <ConfirmDialog
        open={confirmDelete}
        title="Supprimer l’employé"
        description={detail
          ? `La fiche de ${nomComplet(detail)}, sa photo${nbDocuments > 0 ? `, ${nbDocuments === 1 ? 'son document' : `ses ${nbDocuments} documents`}` : ''} et tous ses relevés de charge seront supprimés. Cette action est irréversible.`
          : undefined}
        isPending={deleteMutation.isPending || documentsASupprimer.isLoading}
        error={deleteMutation.error ? ((deleteMutation.error as Error & { body?: { message?: string } }).body?.message ?? 'La suppression a échoué.') : null}
        onCancel={() => { setConfirmDelete(false); deleteMutation.reset() }}
        onConfirm={() => {
          if (selectedId === null) return
          setIsEditing(false)
          deleteMutation.mutate(selectedId)
        }}
      />

      <ArchiverDialog
        open={archiverOuvert}
        employe={detail ?? null}
        perdModifs={isDirty}
        isPending={departMutation.isPending}
        erreur={erreurDepart}
        onCancel={() => setArchiverOuvert(false)}
        onConfirm={(date) => departMutation.mutate(date)}
      />

      <ConfirmDialog
        open={confirmDesarchiver}
        variant="default"
        title="Désarchiver l’employé"
        description={detail
          ? `La date de départ du ${formatDateFr(detail.dateDepart)} sera effacée et la fiche de ${nomComplet(detail)} reviendra parmi les actifs.${isDirty ? ' Les modifications en cours sur la fiche ne seront pas enregistrées.' : ''}`
          : undefined}
        confirmLabel="Désarchiver"
        isPending={departMutation.isPending}
        error={erreurDepart}
        onCancel={() => setConfirmDesarchiver(false)}
        onConfirm={() => departMutation.mutate(null)}
      />
    </>
  )
}

// ── « Archiver »: the departure date ───────────────────

function ArchiverDialog({ open, employe, perdModifs, isPending, erreur, onCancel, onConfirm }: {
  open: boolean
  employe: Employe | null
  /** The fiche holds unsaved changes: archiving leaves edit mode without them. */
  perdModifs: boolean
  isPending: boolean
  erreur: string | null
  onCancel: () => void
  onConfirm: (dateDepart: string) => void
}) {
  const [date, setDate] = useState('')

  // Today by default, or the departure already planned.
  useEffect(() => {
    if (open) setDate(employe?.dateDepart ?? todayIso())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!employe) return null
  const aVenir = date > todayIso()
  const avantEmbauche = !!date && !!employe.dateEmbauche && date < employe.dateEmbauche
  const fermer = () => { if (!isPending) onCancel() }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) fermer() }}>
      <DialogContent className="max-w-md" onClose={fermer}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Archive className="h-5 w-5 text-accent" />Archiver l’employé
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <p className="text-sm text-muted-foreground">
            {nomComplet(employe)} ne fait plus partie des effectifs à partir de sa date de départ.
          </p>
          <Field label="Date de départ">
            <input className={inputClass} type="date" value={date} onChange={(e) => setDate(e.target.value)} autoFocus />
          </Field>
          {avantEmbauche ? (
            <p className="text-xs text-destructive flex items-center gap-1">
              <AlertCircle className="h-3 w-3 flex-shrink-0" />
              La date de départ ne peut pas précéder la date d’embauche ({formatDateFr(employe.dateEmbauche)}).
            </p>
          ) : date && (
            <p className="text-xs text-muted-foreground">
              {aVenir
                ? `Départ à venir : la fiche reste parmi les actifs jusqu’au ${formatDateFr(date)}, puis passe dans les archivés.`
                : 'La fiche passe dans les archivés. Son suivi et ses documents restent ouverts.'}
            </p>
          )}
          {perdModifs && (
            <p className="text-xs text-muted-foreground">Les modifications en cours sur la fiche ne seront pas enregistrées.</p>
          )}
          {erreur && (
            <p className="text-xs text-destructive flex items-center gap-1"><AlertCircle className="h-3 w-3 flex-shrink-0" />{erreur}</p>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={fermer} disabled={isPending}><X className="h-3.5 w-3.5 mr-1.5" />Annuler</Button>
          <Button onClick={() => onConfirm(date)} disabled={!date || avantEmbauche || isPending}>
            {isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Archive className="h-3.5 w-3.5 mr-1.5" />}
            {aVenir ? 'Enregistrer le départ' : 'Archiver'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Header ─────────────────────────────────────────────

function DetailHeader({ employe, isLoading, isEditing, draft, onStartEdit, onCancel, onSave, isSaving, onDelete, onArchiver, onDesarchiver }: {
  employe: Employe | null
  isLoading: boolean
  isEditing: boolean
  draft: Draft | null
  onStartEdit: () => void
  onCancel: () => void
  onSave: () => void
  isSaving: boolean
  onDelete: () => void
  onArchiver: () => void
  onDesarchiver: () => void
}) {
  if (!employe && !isLoading) return null
  // Read-only here: the name and the poste are typed in the right panel
  // (« Identité »), and while editing the header follows the draft.
  const source = isEditing && draft ? draft : employe
  const titre = source ? nomComplet({ prenom: source.prenom.trim(), nom: source.nom.trim() }) : ''
  const poste = source?.poste.trim() ?? ''
  // The departure shown is the saved one: the archive is decided by the API.
  const depart = employe?.dateDepart ?? null
  return (
    <div className="flex-shrink-0 pt-0.5">
      <div className="flex items-center gap-3">
        {employe && !isEditing ? (
          <Avatar className="h-11 w-11 rounded-lg text-sm" src={photoUrl(employe)} alt={nomComplet(employe)} fallback={initiales(employe)} />
        ) : (
          <div className={cn('h-11 w-11 rounded-lg flex items-center justify-center', isEditing ? 'bg-accent/15' : 'icon-box-gold')}>
            <IdCard className="h-5 w-5" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          {isLoading ? (
            <div className="h-8 w-48 bg-muted animate-pulse rounded" />
          ) : employe ? (
            <>
              <div className="flex items-center gap-3">
                <h1 className="min-w-0 text-2xl font-heading font-bold tracking-tight truncate">
                  {titre || <span className="font-normal italic text-muted-foreground">Sans nom</span>}
                </h1>
                {isEditing && (
                  <Badge className="bg-accent text-accent-foreground flex-shrink-0 gap-1 shadow-sm">
                    <Pencil className="h-3 w-3" />Mode edition
                  </Badge>
                )}
              </div>
              {(poste || depart) && (
                <div className="flex gap-1.5 mt-1 flex-wrap">
                  {poste && <Badge variant="secondary" className="text-xs">{poste}</Badge>}
                  {depart && (
                    <Badge variant="outline" className="text-xs text-muted-foreground">
                      {employe.archive ? 'Départ le' : 'Départ prévu le'} {formatDateFr(depart)}
                    </Badge>
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>
        {!isLoading && employe && (
          <div className="flex items-center gap-2 flex-shrink-0">
            {isEditing ? (
              <>
                {/* §6.1: archive and delete live in edit mode only, before Annuler. */}
                {employe.archive ? (
                  <Button variant="outline" size="icon" className="h-9 w-9" title="Désarchiver" onClick={onDesarchiver}>
                    <ArchiveRestore className="h-4 w-4" />
                  </Button>
                ) : (
                  <Button variant="outline" size="icon" className="h-9 w-9" title="Archiver (date de départ)" onClick={onArchiver}>
                    <Archive className="h-4 w-4" />
                  </Button>
                )}
                <Button variant="outline" size="icon" className="h-9 w-9 text-destructive hover:text-destructive" title="Supprimer l’employé" onClick={onDelete}>
                  <Trash2 className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="sm" onClick={onCancel}><X className="h-3.5 w-3.5 mr-1.5" />Annuler</Button>
                <Button size="sm" onClick={onSave} disabled={isSaving || !draft?.prenom.trim()}>
                  {isSaving ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
                  Enregistrer
                </Button>
              </>
            ) : (
              <Button variant="gold" size="sm" onClick={onStartEdit}><Pencil className="h-3.5 w-3.5 mr-1.5" />Modifier</Button>
            )}
          </div>
        )}
      </div>
      <div className={cn('h-1 w-24 mt-3 rounded-full', isEditing ? 'bg-accent' : 'bg-gradient-to-r from-accent via-accent to-accent/30')} />
    </div>
  )
}

// ── Centre: the Suivi ──────────────────────────────────

function DetailMain({ employe, isLoading, hasSelection, saveError }: {
  employe: Employe | null
  isLoading: boolean
  hasSelection: boolean
  saveError: string | null
}) {
  if (!hasSelection) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="icon-box-gold h-16 w-16 mx-auto"><IdCard className="h-8 w-8" /></div>
          <p className="text-muted-foreground text-sm">Sélectionnez un employé dans la liste</p>
        </div>
      </div>
    )
  }
  if (isLoading) return <div className="flex-1 flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
  if (!employe) return null

  return (
    <div className="flex-1 min-h-0 overflow-auto space-y-4 pb-1">
      {/* Here rather than beside the fields: below 1400 px the right panel is a closed drawer. */}
      {saveError && (
        <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 flex-shrink-0" />{saveError}
        </div>
      )}
      {/* Shown while the fiche is edited too: an event is saved on its own, never with the fiche. */}
      <SuiviCard employeId={employe.id} />
    </div>
  )
}

// ── Right panel: the fiche, under two tabs ─────────────

type SidebarTab = 'identite' | 'contrat' | 'documents'

const SIDEBAR_TABS: { key: SidebarTab; label: string; icon: React.ElementType }[] = [
  { key: 'identite', label: 'Identité', icon: User },
  { key: 'contrat', label: 'Contrat', icon: CalendarDays },
  { key: 'documents', label: 'Documents', icon: FileText },
]

// §8.1: a card of a sidebar tab is white on the zinc panel.
const carteClass = 'p-3 rounded-lg border bg-card shadow-sm'

function DetailSidebar({ employe, isLoading, isEditing, draft, onDraft, onPhotoChanged, activeTab, onTabChange, autoFocusPrenom }: {
  employe: Employe | null
  isLoading: boolean
  isEditing: boolean
  draft: Draft | null
  onDraft: <K extends keyof Draft>(k: K, v: Draft[K]) => void
  onPhotoChanged: () => void
  activeTab: SidebarTab
  onTabChange: (tab: SidebarTab) => void
  autoFocusPrenom: boolean
}) {
  if (isLoading) {
    return (
      <div className="w-96 flex-shrink-0 bg-muted/30 rounded-xl border p-4 space-y-4">
        <div className="flex gap-2">
          <div className="h-8 flex-1 bg-muted animate-pulse rounded-md" />
          <div className="h-8 flex-1 bg-muted animate-pulse rounded-md" />
        </div>
        {[1, 2].map((i) => <div key={i} className="h-24 bg-muted animate-pulse rounded-lg" />)}
      </div>
    )
  }
  if (!employe) return null

  return (
    <div className="w-96 flex-shrink-0 rounded-xl border flex flex-col overflow-hidden bg-zinc-100/80">
      <div className="flex border-b p-1 gap-1 rounded-t-xl bg-zinc-200/50">
        {SIDEBAR_TABS.map((tab) => {
          const Icon = tab.icon
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => onTabChange(tab.key)}
              className={cn(
                'flex-1 flex items-center justify-center gap-1.5 px-2 py-2 text-sm font-medium rounded-md transition-colors',
                activeTab === tab.key ? 'bg-accent text-accent-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent/10',
              )}
            >
              <Icon className="h-3.5 w-3.5" />{tab.label}
            </button>
          )
        })}
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-2 scrollbar-transparent">
        {activeTab === 'identite' && (
          <IdentiteTab employe={employe} isEditing={isEditing} draft={draft} onDraft={onDraft} onPhotoChanged={onPhotoChanged} autoFocusPrenom={autoFocusPrenom} />
        )}
        {activeTab === 'contrat' && (
          <ContratTab employe={employe} isEditing={isEditing} draft={draft} onDraft={onDraft} />
        )}
        {activeTab === 'documents' && <DocumentsTab employeId={employe.id} isEditing={isEditing} />}
      </div>
    </div>
  )
}

function KV({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-xs text-muted-foreground flex-shrink-0">{label}</span>
      <span className="text-sm text-right min-w-0 truncate">{children}</span>
    </div>
  )
}

const vide = <span className="text-muted-foreground italic">Non renseigné</span>

function IdentiteTab({ employe, isEditing, draft, onDraft, onPhotoChanged, autoFocusPrenom }: {
  employe: Employe
  isEditing: boolean
  draft: Draft | null
  onDraft: <K extends keyof Draft>(k: K, v: Draft[K]) => void
  onPhotoChanged: () => void
  autoFocusPrenom: boolean
}) {
  const { data: utilisateurs } = useQuery<UtilisateurErp[]>({
    queryKey: ['auth-users'],
    queryFn: () => apiFetch('/auth/users'),
    staleTime: 5 * 60_000,
  })
  const compte = utilisateurs?.find((u) => u.IDutilisateur === employe.idutilisateur)

  return (
    <>
      <div className={cn(carteClass, isEditing && editSectionClass)}>
        <PhotoBlock employe={employe} isEditing={isEditing} onChanged={onPhotoChanged} />
      </div>
      <div className={cn(carteClass, 'space-y-2', isEditing && editSectionClass)}>
        {isEditing && draft ? (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Prénom">
                <input className={inputClass} value={draft.prenom} onChange={(e) => onDraft('prenom', e.target.value)} autoFocus={autoFocusPrenom} />
              </Field>
              <Field label="Nom">
                <input className={inputClass} value={draft.nom} onChange={(e) => onDraft('nom', e.target.value)} />
              </Field>
            </div>
            <Field label="Poste">
              <input className={inputClass} value={draft.poste} onChange={(e) => onDraft('poste', e.target.value)} placeholder="Ex. Accueil et expéditions" />
            </Field>
            <Field label="Email">
              <input className={inputClass} type="email" value={draft.email} onChange={(e) => onDraft('email', e.target.value)} placeholder="prenom@etsmalterre.com" />
            </Field>
            <Field label="Compte ETM">
              <SearchableCombobox
                options={utilisateurs ?? []}
                value={draft.idutilisateur}
                onChange={(id) => onDraft('idutilisateur', id)}
                getId={(u) => u.IDutilisateur}
                getPrimary={(u) => [u.prenom, u.nom].filter(Boolean).join(' ')}
                placeholder="Aucun (rechercher un utilisateur)"
              />
            </Field>
          </>
        ) : (
          <>
            <KV label="Poste">{employe.poste || vide}</KV>
            <KV label="Email">
              {employe.email ? (
                <a href={`mailto:${employe.email}`} className="text-accent-blue hover:underline inline-flex items-center gap-1">
                  <Mail className="h-3 w-3" />{employe.email}
                </a>
              ) : vide}
            </KV>
            <KV label="Compte ETM">{compte ? [compte.prenom, compte.nom].filter(Boolean).join(' ') : vide}</KV>
          </>
        )}
      </div>
    </>
  )
}

function ContratTab({ employe, isEditing, draft, onDraft }: {
  employe: Employe
  isEditing: boolean
  draft: Draft | null
  onDraft: <K extends keyof Draft>(k: K, v: Draft[K]) => void
}) {
  if (isEditing && draft) {
    return (
      <div className={cn(carteClass, 'space-y-2', editSectionClass)}>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Date d’embauche">
            <input className={inputClass} type="date" value={draft.dateEmbauche} onChange={(e) => onDraft('dateEmbauche', e.target.value)} />
          </Field>
          <Field label="Date de départ">
            <input className={inputClass} type="date" value={draft.dateDepart} onChange={(e) => onDraft('dateDepart', e.target.value)} />
          </Field>
        </div>
        {draft.dateDepart && (
          <p className="text-[11px] text-muted-foreground">
            {draft.dateDepart > todayIso()
              ? 'Départ à venir : la fiche reste parmi les actifs jusque-là.'
              : 'Date de départ atteinte : la fiche est archivée.'}
          </p>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Field label="Date de naissance">
            <input className={inputClass} type="date" value={draft.dateNaissance} onChange={(e) => onDraft('dateNaissance', e.target.value)} />
          </Field>
          <Field label="Heures par semaine">
            <input className={inputClass} inputMode="decimal" value={draft.heuresContrat} onChange={(e) => onDraft('heuresContrat', e.target.value)} />
          </Field>
        </div>
        <Field label="Société">
          <PopoverSelect
            hideEmpty
            options={OPTIONS_SOCIETE}
            value={SOCIETES_RH.find((x) => x.code === draft.societe)?.id ?? 0}
            onChange={(id) => {
              const choisie = SOCIETES_RH.find((x) => x.id === id)
              if (choisie) onDraft('societe', choisie.code)
            }}
          />
        </Field>
      </div>
    )
  }

  const anniv = joursAvantAnniversaire(employe.dateNaissance)
  // Someone who left: the ancienneté stops at the departure, not today.
  const parti = employe.archive && employe.dateDepart ? employe.dateDepart : null
  return (
    <>
      {parti ? (
        <DateTile
          icon={<CalendarDays className="h-4 w-4" />}
          label="Dans l’entreprise pendant"
          value={employe.dateEmbauche ? formatAnciennete(employe.dateEmbauche, dateLocale(parti)) : null}
          detail={employe.dateEmbauche
            ? `Du ${formatDateFr(employe.dateEmbauche)} au ${formatDateFr(parti)}`
            : `Date d’embauche non renseignée, départ le ${formatDateFr(parti)}`}
        />
      ) : (
        <DateTile
          icon={<CalendarDays className="h-4 w-4" />}
          label="Dans l’entreprise depuis"
          value={employe.dateEmbauche ? formatAnciennete(employe.dateEmbauche) : null}
          detail={employe.dateEmbauche ? `Embauche le ${formatDateFr(employe.dateEmbauche)}` : 'Date d’embauche non renseignée'}
        />
      )}
      <DateTile
        icon={<Cake className="h-4 w-4" />}
        label="Anniversaire"
        value={employe.dateNaissance ? `${age(employe.dateNaissance)} ans` : null}
        detail={
          employe.dateNaissance
            ? `Né(e) le ${formatDateFr(employe.dateNaissance)} · ${anniv === 0 ? 'c’est aujourd’hui !' : `dans ${anniv} jour${anniv === 1 ? '' : 's'}`}`
            : 'Date de naissance non renseignée'
        }
        highlight={!parti && anniv !== null && anniv <= 7}
      />
      <div className={cn(carteClass, 'space-y-2')}>
        <KV label="Société">{nomSociete(employe.societe)}</KV>
        <KV label="Contrat">{fmtHeures(employe.heuresContrat)} par semaine</KV>
        {employe.dateDepart && (
          <KV label={employe.archive ? 'Départ' : 'Départ prévu'}>{formatDateFr(employe.dateDepart)}</KV>
        )}
      </div>
    </>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <label className="text-xs font-medium text-muted-foreground">{label}</label>
      {children}
    </div>
  )
}

function DateTile({ icon, label, value, detail, highlight }: {
  icon: React.ReactNode
  label: string
  value: string | null
  detail: string
  highlight?: boolean
}) {
  return (
    <div className={carteClass}>
      <div className="flex items-center gap-2">
        {/* The week before a birthday: the icon box turns solid gold. */}
        <div className={cn('h-7 w-7 rounded-md flex items-center justify-center flex-shrink-0', highlight ? 'bg-accent text-accent-foreground' : 'bg-amber-400/10 text-amber-600')}>{icon}</div>
        <div className="min-w-0">
          <p className="text-[11px] text-muted-foreground">{label}</p>
          <p className={cn('text-base font-semibold', !value && 'text-muted-foreground italic font-normal text-sm')}>{value ?? 'Non renseigné'}</p>
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground mt-1.5 ml-9">{detail}</p>
    </div>
  )
}

function PhotoBlock({ employe, isEditing, onChanged }: { employe: Employe; isEditing: boolean; onChanged: () => void }) {
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData()
      fd.append('photo', file)
      const res = await fetch(`${API_URL}/rh/employes/${employe.id}/photo`, { method: 'PUT', body: fd, credentials: 'include' })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        throw new Error(body?.message ?? `Erreur HTTP ${res.status}`)
      }
      return res.json()
    },
    onSuccess: onChanged,
    onError: (err) => setErreur(err instanceof Error ? err.message : 'Erreur'),
  })
  const remove = useMutation({
    mutationFn: () => apiFetch(`/rh/employes/${employe.id}/photo`, { method: 'DELETE' }),
    onSuccess: onChanged,
  })

  return (
    <div className="flex items-center gap-4">
      <Avatar className="h-24 w-24 rounded-xl text-2xl shadow-sm" src={photoUrl(employe)} alt={nomComplet(employe)} fallback={initiales(employe)} />
      {isEditing ? (
        <div className="space-y-1.5">
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="hidden"
            onClick={(e) => { (e.target as HTMLInputElement).value = '' }}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (!f) return
              setErreur(null)
              if (f.size > MAX_PHOTO_BYTES) { setErreur('L’image dépasse 10 Mo.'); return }
              upload.mutate(f)
            }}
          />
          <Button variant="outline" size="sm" disabled={upload.isPending} onClick={() => fileRef.current?.click()}>
            {upload.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <ImageIcon className="h-3.5 w-3.5 mr-1.5" />}
            {employe.photoMaj ? 'Changer la photo…' : 'Choisir une photo…'}
          </Button>
          {employe.photoMaj && (
            <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
              <Trash2 className="h-3.5 w-3.5 mr-1.5" />Supprimer la photo
            </Button>
          )}
          {erreur && <p className="text-xs text-destructive flex items-center gap-1"><AlertCircle className="h-3 w-3" />{erreur}</p>}
          <p className="text-[11px] text-muted-foreground">Enregistrée tout de suite, recadrée en carré.</p>
        </div>
      ) : !employe.photoMaj ? (
        <p className="text-xs text-muted-foreground italic">Pas encore de photo : « Modifier » pour en ajouter une.</p>
      ) : null}
    </div>
  )
}
