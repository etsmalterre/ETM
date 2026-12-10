// RH › Employés: who works here: identity, photo, hire date, birthday.
// Three panels: the list; in the centre what one works on, under three tabs
// (Suivi, Arrêts de travail, Entretiens: the Classeur of mps_designer § 39,
// its row drawn by components/shared/MasterTabs.tsx); and
// on the right the fiche itself under three tabs, Identité, Contrat and
// Documents (components/rh/DocumentsTab.tsx). Behind the RH grant (components/rh/RhGate.tsx,
// apps/api/src/lib/rh-acces.ts). Data in the PostgreSQL database `rh`
// (apps/api/src/lib/rh-store.ts), never in HFSQL.
//
// RH is where a photo is loaded or changed (2026-12-05). A Tricotage Malterre
// fiche's Poste is its level in the workshop (2026-12-10, Vincent: « c'est la
// fiche de poste »): Bonnetier novice, Bonnetier or Régleur makes its bonnetier
// and its salarié of the pointeuse (made, or found by its name), « Autre » is
// free text; its photo is then the one of the atelier, the pointeuse and the
// TRS, and its departure takes it out of them (API lib/rh-atelier.ts). There
// is no « Bonnetier » field any more. Any fiche names its ERP account
// (« Compte », 2026-12-10): its photo is then the account's, in the header
// and in Utilisateurs (API lib/rh-compte.ts).
//
// One screen for both companies (2026-12-03). The company comes from the
// console: its entity selector, under the logo, and the route
// `/rh/:societe/employes` give the required `societe` prop (Vincent,
// 2026-12-05; from 2026-12-04 to that day it was a switch in the screen, on
// top of the list). The list holds that company's employees only, and a fiche
// created there belongs to it. Another company is another route: the screen
// remounts (`key`), so no selection, search nor draft crosses over, and the
// unsaved-changes guard stops the route change first (`useBlocker`).
//
// Someone who left is ARCHIVED, never deleted (2026-12-03): the departure date
// is the one source of truth (API lib/rh-depart.ts, `employe.archive` computed
// there). « Archiver » asks for that date, « Désarchiver » clears it, and the
// list shows « Actifs » by default. An archived fiche stays fully usable.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  CalendarDays,
  CalendarOff,
  ClipboardList,
  NotebookPen,
  Cake,
  FileText,
  IdCard,
  ImageIcon,
  Loader2,
  Mail,
  Pencil,
  Phone,
  Save,
  Trash2,
  User,
  X,
} from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { MasterDetailLayout } from '@/components/layout/MasterDetailLayout'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PopoverSelect } from '@/components/ui/popover-select'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { UnsavedChangesDialog } from '@/components/shared/UnsavedChangesDialog'
import { useUnsavedGuard } from '@/hooks/useUnsavedGuard'
import { useAutoSelectFirst } from '@/hooks/useAutoSelectFirst'
import { useResponsiveLayout } from '@/hooks/useResponsiveLayout'
import { RhGate } from '@/components/rh/RhGate'
import { useRhAcces } from '@/hooks/useRhAcces'
import { EmployeList, filtrerEmployes, filtrerParEtat, useEmployeSelection, useEmployes, type FiltreEtat } from '@/components/rh/EmployeList'
import { SuiviCard } from '@/components/rh/SuiviCard'
import { ArretsCard, useArretsRh } from '@/components/rh/ArretsCard'
import { EntretiensCard } from '@/components/rh/EntretiensCard'
import { MasterTabBody, MasterTabs, useMasterTab, type MasterTab } from '@/components/shared/MasterTabs'
import { DepotDocuments, DocumentsTab, useDocumentsRh } from '@/components/rh/DocumentsTab'
import { apiFetch, API_URL } from '@/lib/api'
import { cn } from '@/lib/utils'
import {
  age,
  dateLocale,
  formatAnciennete,
  formatDateFr,
  initiales,
  joursAvantAnniversaire,
  MAX_TELEPHONE,
  nomComplet,
  ongletAffiche,
  ongletDemande,
  ongletOuvert,
  photoUrl,
  POSTES_ATELIER,
  posteAtelierDe,
  todayIso,
  type CompteRh,
  type Employe,
  type OngletFiche,
  type SocieteRh,
} from '@/lib/rh'

const inputClass = 'w-full h-8 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'
const editSectionClass = 'border-l-4 border-l-accent/70 bg-accent/[0.03]'
const MAX_PHOTO_BYTES = 10 * 1024 * 1024

interface Draft {
  prenom: string
  nom: string
  poste: string
  email: string
  dateEmbauche: string
  dateNaissance: string
  dateDepart: string
  emailPerso: string
  telephone: string
  adresse: string
  codePostal: string
  ville: string
  urgenceNom: string
  urgenceTelephone: string
  /** The ERP account this fiche is, 0 = none. */
  idutilisateur: number
}

function draftDe(e: Employe): Draft {
  return {
    prenom: e.prenom,
    nom: e.nom,
    poste: e.poste,
    email: e.email,
    dateEmbauche: e.dateEmbauche ?? '',
    dateNaissance: e.dateNaissance ?? '',
    dateDepart: e.dateDepart ?? '',
    emailPerso: e.coordonnees?.emailPerso ?? '',
    telephone: e.coordonnees?.telephone ?? '',
    adresse: e.coordonnees?.adresse ?? '',
    codePostal: e.coordonnees?.codePostal ?? '',
    ville: e.coordonnees?.ville ?? '',
    urgenceNom: e.coordonnees?.urgenceNom ?? '',
    urgenceTelephone: e.coordonnees?.urgenceTelephone ?? '',
    idutilisateur: e.idutilisateur ?? 0,
  }
}

export function RhEmployes({ societe }: { societe: SocieteRh }) {
  return (
    <RhGate societe={societe} ecran="employes">
      <RhEmployesScreen key={societe} societe={societe} />
    </RhGate>
  )
}

function RhEmployesScreen({ societe }: { societe: SocieteRh }) {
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
  // A link may name the centre tab to open (RH › Entretiens › « Fiche » opens
  // « Entretiens », where the signed paper is filed). The request is read
  // once, then cleared from the history entry so that a reload does not
  // replay it.
  const location = useLocation()
  const navigate = useNavigate()
  const [ongletInitial] = useState<OngletFiche | null>(() => ongletDemande(location.state))
  useEffect(() => {
    if (ongletDemande(location.state)) navigate(location.pathname + location.search, { replace: true, state: null })
  }, [location, navigate])
  // The right panel's tab is held here: « Nouveau » must open « Identité »,
  // where the name is typed. A plain « Modifier » leaves the tab alone.
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('identite')
  // Below 1400 px the right panel is a closed drawer: no focus sent into it.
  const { showSidebar } = useResponsiveLayout()
  const originalRef = useRef<Draft | null>(null)

  const { data: employes, isLoading, isError } = useEmployes()
  // One list in the cache for both companies: the choice only narrows it.
  const deLaSociete = useCallback(
    (liste: Employe[] | undefined) => liste?.filter((e) => e.societe === societe),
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
      // Neither the company nor the contract hours: the fiche no longer shows
      // them (Vincent, 2026-12-04), the API leaves both as they are.
      return apiFetch(`/rh/employes/${selectedId}`, {
        method: 'PUT',
        body: JSON.stringify({
          prenom: draft.prenom.trim(),
          nom: draft.nom.trim(),
          poste: draft.poste.trim(),
          email: draft.email.trim(),
          dateEmbauche: draft.dateEmbauche || null,
          dateNaissance: draft.dateNaissance || null,
          dateDepart: draft.dateDepart || null,
          emailPerso: draft.emailPerso.trim(),
          telephone: draft.telephone.trim(),
          adresse: draft.adresse.trim(),
          codePostal: draft.codePostal.trim(),
          ville: draft.ville.trim(),
          urgenceNom: draft.urgenceNom.trim(),
          urgenceTelephone: draft.urgenceTelephone.trim(),
          // No bonnetier: the API makes or finds it from the poste (lib/rh-atelier.ts).
          idutilisateur: draft.idutilisateur || null,
        }),
      })
    },
    // A fiche just linked may have taken its bonnetier's photo: the refetch
    // of the fiche and of the list brings it.
    onSuccess: () => {
      invalidate()
      queryClient.invalidateQueries({ queryKey: ['rh', 'comptes'] })
      setIsEditing(false)
    },
    onError: (err: Error & { body?: { message?: string; issues?: Array<{ path: string[] }> } }) => {
      const champ = err.body?.issues?.[0]?.path?.[0]
      const libelles: Record<string, string> = {
        prenom: 'Le prénom est obligatoire.',
        email: 'L’email pro n’est pas une adresse valide.',
        emailPerso: 'L’email perso n’est pas une adresse valide.',
        dateDepart: 'La date de départ ne peut pas précéder la date d’embauche.',
      }
      // A refusal of the API comes with its own sentence (the account another
      // fiche holds, a workshop poste without a surname).
      setSaveError((champ && libelles[champ]) || err.body?.message || 'L’enregistrement a échoué.')
    },
  })

  const createMutation = useMutation({
    mutationFn: () => apiFetch<{ id: number }>('/rh/employes', {
      method: 'POST',
      body: JSON.stringify({ prenom: 'Nouvel employé', nom: '', societe }),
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
  const arretsASupprimer = useArretsRh(selectedId, confirmDelete)
  const nbArrets = arretsASupprimer.data?.arrets.length ?? 0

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
            saveError={isEditing ? saveError : null}
            isEditing={isEditing}
            employeId={selectedId}
            ongletInitial={ongletInitial}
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
          ? `La fiche de ${nomComplet(detail)}, sa photo${nbDocuments > 0 ? `, ${nbDocuments === 1 ? 'son document' : `ses ${nbDocuments} documents`}` : ''}${nbArrets > 0 ? `, ${nbArrets === 1 ? 'son arrêt de travail' : `ses ${nbArrets} arrêts de travail`}` : ''} et tous ses relevés de charge seront supprimés. Cette action est irréversible.`
          : undefined}
        isPending={deleteMutation.isPending || documentsASupprimer.isLoading || arretsASupprimer.isLoading}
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
      {/* No photo and no icon box in this header, the name only (Vincent,
          2026-12-05, on two captures: « enleve la photo d'ici », then « enleve
          aussi l'icone, je ne veux que le prenom et nom »). His decision for
          this screen, against mps_designer § 6 which prescribes the box: do
          not put it back. `min-h-11` keeps the height the box gave the row,
          so the header does not move between view, edit and loading. */}
      <div className="flex items-center gap-3 min-h-11">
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
              {(poste || depart || employe.arretEnCours) && (
                <div className="flex gap-1.5 mt-1 flex-wrap">
                  {poste && <Badge variant="secondary" className="text-xs">{poste}</Badge>}
                  {/* Neutral on purpose: someone on leave is waiting, there is nothing for Malterre to do. */}
                  {employe.arretEnCours && (
                    <Badge variant="outline" className="text-xs text-muted-foreground">
                      En arrêt jusqu’au {formatDateFr(employe.arretEnCours.dateFin)}
                    </Badge>
                  )}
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

// ── Centre: the arrêts de travail, then the Suivi ──────

// A Classeur (mps_designer § 39): one tab's content at a time, each with its
// own actions. The row is the shared MasterTabs, never redrawn here.
const MAIN_TABS: MasterTab<OngletFiche>[] = [
  { key: 'suivi', label: 'Suivi', icon: NotebookPen },
  { key: 'arrets', label: 'Arrêts de travail', icon: CalendarOff },
  { key: 'entretiens', label: 'Entretiens', icon: ClipboardList },
]

function DetailMain({ employe, employeId, isLoading, hasSelection, saveError, isEditing, ongletInitial }: {
  employe: Employe | null
  /** The selection, known before the fiche is loaded. */
  employeId: number | null
  isLoading: boolean
  hasSelection: boolean
  saveError: string | null
  isEditing: boolean
  ongletInitial: OngletFiche | null
}) {
  // Back to « Suivi » on every other employee (§ 39.3); a link's tab applies
  // to the fiche it opens.
  const [tab, setTab] = useMasterTab<OngletFiche>('suivi', employeId, ongletInitial)
  // The tabs the console's rights open for the fiche's company (2026-12-10):
  // each can be hidden, and Entretiens also follows RH › Entretiens (Vincent
  // 2026-12-09). A hidden tab, the default « Suivi » or a link's, falls back on
  // the first one open.
  const { data: acces } = useRhAcces()
  const ecrans = employe ? acces?.ecrans?.[employe.societe] : undefined
  const ouvert = (o: OngletFiche) =>
    ongletOuvert(ecrans?.onglets, o) && (o !== 'entretiens' || ecrans?.entretiens !== false)
  const onglets = MAIN_TABS.filter((t) => ouvert(t.key))
  const affiche = ongletAffiche(tab, MAIN_TABS.map((t) => t.key), ouvert)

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
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Here rather than beside the fields: below 1400 px the right panel is a
          closed drawer. Above the tabs: it shows whatever the tab. */}
      {saveError && (
        <div className="flex-shrink-0 mb-3 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 flex-shrink-0" />{saveError}
        </div>
      )}
      {affiche && (
        <>
          <MasterTabs tabs={onglets} active={affiche} onChange={setTab} />
          {/* Usable while the fiche is edited too: an event, an arrêt and a signed
              interview are saved on their own, never with the fiche. */}
          <MasterTabBody>
            {affiche === 'suivi' && <SuiviCard employeId={employe.id} />}
            {affiche === 'arrets' && <ArretsCard employeId={employe.id} isEditing={isEditing} />}
            {affiche === 'entretiens' && <EntretiensCard employeId={employe.id} nom={nomComplet(employe)} isEditing={isEditing} />}
          </MasterTabBody>
        </>
      )}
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
  // Contrat and Documents can be hidden by the console's rights (2026-12-10);
  // Identité is the fiche itself. A hidden tab shows Identité.
  const { data: acces } = useRhAcces()
  const onglets = employe ? acces?.ecrans?.[employe.societe].onglets : undefined
  const ouvert = (t: SidebarTab) => t === 'identite' || ongletOuvert(onglets, t)
  const affiche: SidebarTab = ouvert(activeTab) ? activeTab : 'identite'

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
        {SIDEBAR_TABS.filter((t) => ouvert(t.key)).map((tab) => {
          const Icon = tab.icon
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => onTabChange(tab.key)}
              className={cn(
                'flex-1 flex items-center justify-center gap-1.5 px-2 py-2 text-sm font-medium rounded-md transition-colors',
                affiche === tab.key ? 'bg-accent text-accent-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent/10',
              )}
            >
              <Icon className="h-3.5 w-3.5" />{tab.label}
            </button>
          )
        })}
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-2 scrollbar-transparent">
        {affiche === 'identite' && (
          <IdentiteTab employe={employe} isEditing={isEditing} draft={draft} onDraft={onDraft} onPhotoChanged={onPhotoChanged} autoFocusPrenom={autoFocusPrenom} />
        )}
        {affiche === 'contrat' && (
          <ContratTab employe={employe} isEditing={isEditing} draft={draft} onDraft={onDraft} />
        )}
        {affiche === 'documents' && <DocumentsTab employeId={employe.id} isEditing={isEditing} />}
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
  const anniv = joursAvantAnniversaire(employe.dateNaissance)

  return (
    <>
      {/* View mode: who the person is, right of the photo (Vincent, 2026-12-04:
          « on pourrait mettre ces infos ici, non ? », then « il faut mettre nom
          en haut (pas compte etm) et poste en bas sur cette carte »): the name,
          stronger, the poste under it; an empty poste shows nothing. Edit
          mode: the photo's own controls take that place, and the fields come
          in the same order in the block below (prénom, nom, poste). */}
      <div className={cn(carteClass, isEditing && editSectionClass)}>
        <PhotoBlock employe={employe} isEditing={isEditing} onChanged={onPhotoChanged}>
          <p className="text-base font-semibold leading-snug break-words">{nomComplet(employe)}</p>
          {employe.poste && <p className="text-sm text-muted-foreground break-words">{employe.poste}</p>}
        </PhotoBlock>
      </div>
      {isEditing && draft && (
        <div className={cn(carteClass, 'space-y-2', editSectionClass)}>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Prénom">
                <input className={inputClass} value={draft.prenom} onChange={(e) => onDraft('prenom', e.target.value)} autoFocus={autoFocusPrenom} />
              </Field>
              <Field label="Nom">
                <input className={inputClass} value={draft.nom} onChange={(e) => onDraft('nom', e.target.value)} />
              </Field>
            </div>
            {employe.societe === 'trm' ? (
              <PosteAtelierField value={draft.poste} onChange={(v) => onDraft('poste', v)} />
            ) : (
              <Field label="Poste">
                <input className={inputClass} value={draft.poste} onChange={(e) => onDraft('poste', e.target.value)} placeholder="Ex. Accueil et expéditions" />
              </Field>
            )}
            <CompteField employeId={employe.id} value={draft.idutilisateur} onChange={(id) => onDraft('idutilisateur', id)} />
            <Field label="Date de naissance">
              <input className={inputClass} type="date" value={draft.dateNaissance} onChange={(e) => onDraft('dateNaissance', e.target.value)} />
            </Field>
        </div>
      )}
      {/* The birthday is who the person is, not their contract: second block,
          right under the photo (Vincent, 2026-12-04: « l'anniv c'est dans
          l'onglet identité stp », then « remonte l'anniversaire »). */}
      {!isEditing && (
        <DateTile
          icon={<Cake className="h-4 w-4" />}
          label="Anniversaire"
          value={employe.dateNaissance ? `${age(employe.dateNaissance)} ans` : null}
          detail={
            employe.dateNaissance
              ? `Né(e) le ${formatDateFr(employe.dateNaissance)} · ${anniv === 0 ? 'c’est aujourd’hui !' : `dans ${anniv} jour${anniv === 1 ? '' : 's'}`}`
              // Empty: « Non renseigné » says it all (Vincent, 2026-12-04:
              // « retire ce label: Date de naissance non renseignée »).
              : null
          }
          // Not for someone who left.
          highlight={!(employe.archive && employe.dateDepart) && anniv !== null && anniv <= 7}
        />
      )}
      <CoordonneesCards employe={employe} isEditing={isEditing} draft={draft} onDraft={onDraft} />
    </>
  )
}

/** Which ERP account this fiche is (edit mode, both companies). Offered: the
 *  person accounts no other fiche holds, the active ones first. Mounted in
 *  edit mode only, so the list is read on demand. */
function CompteField({ employeId, value, onChange }: {
  employeId: number
  value: number
  onChange: (id: number) => void
}) {
  const { data: comptes, isLoading } = useQuery<CompteRh[]>({
    queryKey: ['rh', 'comptes'],
    queryFn: () => apiFetch('/rh/comptes'),
  })
  const options = useMemo(
    () => (comptes ?? [])
      .filter((c) => !c.fiche || c.fiche.id === employeId)
      .map((c) => ({
        id: c.id,
        primary: [c.prenom, c.nom].filter(Boolean).join(' ') || `Compte ${c.id}`,
        secondary: c.inactif ? 'désactivé' : undefined,
      })),
    [comptes, employeId],
  )
  return (
    <Field label="Compte">
      <PopoverSelect
        options={options}
        value={value}
        onChange={onChange}
        emptyLabel="Aucun"
        mutedSecondary
        disabled={isLoading}
      />
      <p className="text-[11px] text-muted-foreground">
        La photo de cette fiche est alors celle du compte dans l’ERP.
      </p>
    </Field>
  )
}

// The Poste of a Tricotage Malterre fiche: its level in the workshop, or
// « Autre » with the text typed under it. Ids are local to the field.
const AUTRE = POSTES_ATELIER.length + 1
const OPTIONS_POSTE = [
  ...POSTES_ATELIER.map((p, i) => ({ id: i + 1, primary: p })),
  { id: AUTRE, primary: 'Autre' },
]

/** Bonnetier novice, Bonnetier or Régleur (the workshop follows), or « Autre ». */
function PosteAtelierField({ value, onChange }: { value: string; onChange: (poste: string) => void }) {
  const atelier = posteAtelierDe(value)
  // « Autre » picked with nothing typed yet stays « Autre ».
  const [autre, setAutre] = useState(() => !atelier && value.trim() !== '')
  const choix = atelier ? POSTES_ATELIER.indexOf(atelier) + 1 : autre ? AUTRE : 0
  return (
    <Field label="Poste">
      <PopoverSelect
        options={OPTIONS_POSTE}
        value={choix}
        onChange={(id) => {
          if (id === AUTRE) {
            setAutre(true)
            if (atelier) onChange('')
          } else {
            setAutre(false)
            onChange(id === 0 ? '' : POSTES_ATELIER[id - 1])
          }
        }}
        emptyLabel="Non renseigné"
      />
      {choix === AUTRE && (
        <input className={inputClass} value={value} maxLength={200} onChange={(e) => onChange(e.target.value)} placeholder="Ex. Maintenance" autoFocus />
      )}
      <p className="text-[11px] text-muted-foreground">
        {atelier
          ? 'Son bonnetier et la pointeuse suivent la fiche : atelier, pointeuse, TRS et sa photo.'
          : choix === AUTRE
            ? 'Hors de l’atelier : son bonnetier est archivé, la pointeuse le garde.'
            : 'Bonnetier novice, Bonnetier ou Régleur l’ajoute à l’atelier et à la pointeuse.'}
      </p>
    </Field>
  )
}

/** « Coordonnées » then « Personne à prévenir » (Vincent, 2026-12-04: « on
 *  pourrait renseigner email pro et email perso ainsi que le numéro de tel et
 *  l'adresse perso »). All optional, part of the fiche's draft. « Personne à
 *  prévenir » is a card of its own with its two fields: it can be dropped
 *  without touching the rest. */
function CoordonneesCards({ employe, isEditing, draft, onDraft }: {
  employe: Employe
  isEditing: boolean
  draft: Draft | null
  onDraft: <K extends keyof Draft>(k: K, v: Draft[K]) => void
}) {
  const c = employe.coordonnees
  const titreClass = 'text-xs font-semibold text-muted-foreground flex items-center gap-1.5'
  const lien = 'text-accent-blue hover:underline'

  if (isEditing && draft) {
    return (
      <>
        <div className={cn(carteClass, 'space-y-2', editSectionClass)}>
          <p className={titreClass}><Mail className="h-3.5 w-3.5" />Coordonnées</p>
          <Field label="Email pro">
            <input className={inputClass} type="email" value={draft.email} maxLength={200} onChange={(e) => onDraft('email', e.target.value)} placeholder="prenom@etsmalterre.com" />
          </Field>
          <Field label="Email perso">
            <input className={inputClass} type="email" value={draft.emailPerso} maxLength={200} onChange={(e) => onDraft('emailPerso', e.target.value)} />
          </Field>
          <Field label="Téléphone">
            <input className={inputClass} type="tel" value={draft.telephone} maxLength={MAX_TELEPHONE} onChange={(e) => onDraft('telephone', e.target.value)} />
          </Field>
          <Field label="Adresse">
            <input className={inputClass} value={draft.adresse} maxLength={200} onChange={(e) => onDraft('adresse', e.target.value)} />
          </Field>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Code postal">
              <input className={inputClass} value={draft.codePostal} maxLength={10} onChange={(e) => onDraft('codePostal', e.target.value)} />
            </Field>
            <div className="col-span-2">
              <Field label="Ville">
                <input className={inputClass} value={draft.ville} maxLength={100} onChange={(e) => onDraft('ville', e.target.value)} />
              </Field>
            </div>
          </div>
        </div>
        <div className={cn(carteClass, 'space-y-2', editSectionClass)}>
          <p className={titreClass}><Phone className="h-3.5 w-3.5" />Personne à prévenir</p>
          <Field label="Nom">
            <input className={inputClass} value={draft.urgenceNom} maxLength={100} onChange={(e) => onDraft('urgenceNom', e.target.value)} />
          </Field>
          <Field label="Téléphone">
            <input className={inputClass} type="tel" value={draft.urgenceTelephone} maxLength={MAX_TELEPHONE} onChange={(e) => onDraft('urgenceTelephone', e.target.value)} />
          </Field>
        </div>
      </>
    )
  }

  const email = (adresse: string | undefined) =>
    adresse ? <a href={`mailto:${adresse}`} className={lien}>{adresse}</a> : vide
  const telephone = (numero: string | undefined) =>
    numero ? <a href={`tel:${numero.replace(/[^+\d]/g, '')}`} className={lien}>{numero}</a> : vide
  const localite = [c?.codePostal, c?.ville].filter(Boolean).join(' ')
  return (
    <>
      <div className={cn(carteClass, 'space-y-2')}>
        <p className={titreClass}><Mail className="h-3.5 w-3.5" />Coordonnées</p>
        <KV label="Email pro">{email(employe.email)}</KV>
        <KV label="Email perso">{email(c?.emailPerso)}</KV>
        <KV label="Téléphone">{telephone(c?.telephone)}</KV>
        {/* Not a KV: an address runs on two lines and is never cut. */}
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xs text-muted-foreground flex-shrink-0">Adresse</span>
          <span className="text-sm text-right min-w-0 break-words">
            {c?.adresse || localite ? (
              <>{c?.adresse}{c?.adresse && localite && <br />}{localite}</>
            ) : vide}
          </span>
        </div>
      </div>
      <div className={cn(carteClass, 'space-y-2')}>
        <p className={titreClass}><Phone className="h-3.5 w-3.5" />Personne à prévenir</p>
        <KV label="Nom">{c?.urgenceNom || vide}</KV>
        <KV label="Téléphone">{telephone(c?.urgenceTelephone)}</KV>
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
  // The contracts are saved on their own, like every document: listed in both
  // modes, under the dates.
  const contrats = <DocumentsTab employeId={employe.id} isEditing={isEditing} categorie="contrat" />

  if (isEditing && draft) {
    return (
      <DepotDocuments employeId={employe.id} isEditing categorie="contrat">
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
      </div>
      {contrats}
      </DepotDocuments>
    )
  }

  // Someone who left: the ancienneté stops at the departure, not today.
  const parti = employe.archive && employe.dateDepart ? employe.dateDepart : null
  return (
    <DepotDocuments employeId={employe.id} isEditing={false} categorie="contrat">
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
      {employe.dateDepart && (
        <div className={carteClass}>
          <KV label={employe.archive ? 'Départ' : 'Départ prévu'}>{formatDateFr(employe.dateDepart)}</KV>
        </div>
      )}
      {contrats}
    </DepotDocuments>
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
  /** The line under the value; null = no line. */
  detail: string | null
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
      {detail && <p className="text-[11px] text-muted-foreground mt-1.5 ml-9">{detail}</p>}
    </div>
  )
}

/** The photo with, on its right: in view mode `children` (the fiche's facts),
 *  in edit mode the photo's own controls. */
function PhotoBlock({ employe, isEditing, onChanged, children }: {
  employe: Employe
  isEditing: boolean
  onChanged: () => void
  children?: React.ReactNode
}) {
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
      <Avatar className="h-24 w-24 flex-shrink-0 rounded-xl text-2xl shadow-sm" src={photoUrl(employe)} alt={nomComplet(employe)} fallback={initiales(employe)} />
      {isEditing ? (
        <div className="min-w-0 space-y-1.5">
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
        </div>
      ) : (
        <div className="min-w-0 flex-1 space-y-0.5">{children}</div>
      )}
    </div>
  )
}
