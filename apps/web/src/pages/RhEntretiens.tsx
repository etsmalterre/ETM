// RH › Entretiens: the individual interview campaigns of a company, the one
// of the console's entity selector: the route `/rh/:societe/entretiens` gives
// the required `societe` prop (Vincent, 2026-12-05; a switch on top of the
// list from 2026-12-04 to that day). Another company is another route: the
// screen remounts, and the unsaved-changes guard stops the route change
// first (`useBlocker`). A Fiche:
// the campaigns in the list; in the centre what one works on, under two
// master tabs, « Partie générale » (the points gone through with everybody)
// and « Parties personnelles » (one participant at a time: their own points
// and their two documents, with previous / next to prepare ten in a row); in
// the right panel the participants (the way from one to another) and the
// campaign's own fields. Rules: apps/api/src/lib/rh-entretiens.ts. Behind the
// RH grant (components/rh/RhGate.tsx) like RH › Employés.
//
// - Annexes (components/rh/EntretienAnnexes.tsx): files joined to the general
//   part or to a personal one, printed after it; added in edit mode but saved
//   at once (never part of the draft), frozen with the part.
// - Texts are written in edit mode. Going to another participant saves what
//   was typed without a question, so nothing waits for the last « Enregistrer ».
// - This screen PREPARES and PRINTS; nothing is signed here (Vincent,
//   2026-12-04). The signed paper is filed on the person's fiche, RH ›
//   Employés, card « Entretiens » (components/rh/EntretiensCard.tsx), reached
//   by a participant's « Fiche »: it becomes an « Entretien » event of their
//   Suivi and the text of that part is then frozen. The states and « N / M
//   signés » are read here, so that one sees who is left. The API decides
//   every status and what is frozen.
// - ⚠️ No red, no amber: a status names where a part stands, there is no
//   deadline here, so nothing is due (the red / amber rule of every Malterre app).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Copy,
  FileSignature,
  IdCard,
  Info,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Printer,
  Save,
  Search,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PopoverSelect } from '@/components/ui/popover-select'
import { MasterDetailLayout } from '@/components/layout/MasterDetailLayout'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { UnsavedChangesDialog } from '@/components/shared/UnsavedChangesDialog'
import { useUnsavedGuard } from '@/hooks/useUnsavedGuard'
import { useAutoSelectFirst } from '@/hooks/useAutoSelectFirst'
import { RhGate } from '@/components/rh/RhGate'
import { memoriserEmploye, useEmployes } from '@/components/rh/EmployeList'
import { PointsEdition, PointsLecture } from '@/components/rh/EntretienPoints'
import { AnnexesPartie } from '@/components/rh/EntretienAnnexes'
import { StatutPill } from '@/components/rh/EntretiensCard'
import { MasterTabBody, MasterTabs, useMasterTab, type MasterTab } from '@/components/shared/MasterTabs'
import { apiFetch } from '@/lib/api'
import { cn } from '@/lib/utils'
import { SOCIETES_RH, etatOngletFiche, formatDateFr, nomComplet, nomSociete, type SocieteRh } from '@/lib/rh'
import {
  MAX_PERIODE,
  MAX_TITRE_ENTRETIEN,
  PARTIES,
  TYPES_ENTRETIEN,
  documentPartieUrl,
  documentsEntretienUrl,
  libelleTypeEntretien,
  type EntretienDetail,
  type EntretienResume,
  type ParticipantEntretien,
  type PartieEntretien,
  type PointEntretien,
  type TypeEntretien,
} from '@/lib/rh-entretiens'

// § 11: the standard input, h-8.
const inputClass = 'w-full h-8 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'
const OPTIONS_TYPE = TYPES_ENTRETIEN.map((t, i) => ({ id: i + 1, primary: t.label }))

type ErreurApi = Error & { body?: { message?: string } }
const messageDe = (err: unknown, defaut: string) => (err as ErreurApi)?.body?.message ?? defaut

/** What edit mode holds: the campaign's fields, the general points and every
 *  participant's personal points (so going from one to the next loses nothing). */
interface Draft {
  titre: string
  type: TypeEntretien
  periode: string
  generaux: PointEntretien[]
  personnels: Record<number, PointEntretien[]>
}

function draftDe(e: EntretienDetail): Draft {
  return {
    titre: e.titre,
    type: e.type,
    periode: e.periode,
    generaux: e.points.map((p) => ({ ...p })),
    personnels: Object.fromEntries(e.participants.map((p) => [p.id, p.points.map((x) => ({ ...x }))])),
  }
}

const egal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function RhEntretiens({ societe }: { societe: SocieteRh }) {
  return (
    <RhGate>
      <RhEntretiensScreen key={societe} societe={societe} />
    </RhGate>
  )
}

type CentreTab = 'generale' | 'personnelles'
type SidebarTab = 'participants' | 'informations'

function RhEntretiensScreen({ societe }: { societe: SocieteRh }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [isEditing, setIsEditing] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [autoEditForId, setAutoEditForId] = useState<number | null>(null)
  // Held here and not in DetailMain: the right panel's participants open
  // « Parties personnelles ». Back to the general part on another campaign (§ 39.3).
  const [centreTab, setCentreTab] = useMasterTab<CentreTab>('generale', selectedId)
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('participants')
  const [participantId, setParticipantId] = useState<number | null>(null)
  const [saisie, setSaisie] = useState<{ source: EntretienDetail | null } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [aRetirer, setARetirer] = useState<ParticipantEntretien | null>(null)
  const originalRef = useRef<Draft | null>(null)

  const { data: entretiens, isLoading, isError } = useQuery<EntretienResume[]>({
    queryKey: ['rh', 'entretiens', societe],
    queryFn: () => apiFetch(`/rh/entretiens?societe=${societe}`),
    retry: false,
  })
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!entretiens || !q) return entretiens ?? []
    return entretiens.filter((e) => `${e.titre} ${e.periode} ${libelleTypeEntretien(e.type)}`.toLowerCase().includes(q))
  }, [entretiens, searchQuery])

  useAutoSelectFirst({
    rows: filtered,
    selectedId,
    getId: (e) => e.id,
    select: setSelectedId,
    suspended: isEditing || autoEditForId !== null || isLoading,
  })

  const { data: detail, isLoading: detailLoading } = useQuery<EntretienDetail>({
    queryKey: ['rh', 'entretien', selectedId],
    queryFn: () => apiFetch(`/rh/entretiens/${selectedId}`),
    enabled: selectedId !== null,
    retry: false,
  })

  // Another campaign: no participant carried over.
  useEffect(() => { setParticipantId(null) }, [selectedId])

  const participant = useMemo(
    () => detail?.participants.find((p) => p.id === participantId) ?? detail?.participants[0] ?? null,
    [detail, participantId],
  )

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

  const isDirty = useMemo(
    () => isEditing && !!draft && !!originalRef.current && !egal(draft, originalRef.current),
    [isEditing, draft],
  )

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['rh', 'entretiens'] })
    queryClient.invalidateQueries({ queryKey: ['rh', 'entretien', selectedId] })
  }, [queryClient, selectedId])

  /** Save every piece of the draft that changed and that is not frozen. Throws
   *  when one is refused; what was saved before it stays saved. */
  const sauver = useCallback(async () => {
    const avant = originalRef.current
    if (!draft || !avant || !detail) return
    setSaveError(null)
    setIsSaving(true)
    try {
      if (!draft.titre.trim()) throw Object.assign(new Error('titre'), { body: { message: 'Le titre est obligatoire.' } })
      const base = `/rh/entretiens/${detail.id}`
      const envoi = (url: string, body: unknown) => apiFetch(url, { method: 'PUT', body: JSON.stringify(body) })
      const entete = { titre: draft.titre.trim(), type: draft.type, periode: draft.periode.trim() }
      if (!detail.signe && !egal(entete, { titre: avant.titre, type: avant.type, periode: avant.periode })) {
        await envoi(base, entete)
      }
      if (!detail.generaleFigee && !egal(draft.generaux, avant.generaux)) {
        await envoi(`${base}/points`, { points: draft.generaux })
      }
      for (const p of detail.participants) {
        const siens = draft.personnels[p.id]
        if (!siens || p.personnelle.statut === 'signe' || egal(siens, avant.personnels[p.id] ?? [])) continue
        await envoi(`${base}/participants/${p.id}/points`, { points: siens })
      }
      originalRef.current = JSON.parse(JSON.stringify(draft)) as Draft
      // Re-render so that `isDirty` reads the new original.
      setDraft((d) => (d ? { ...d } : d))
    } catch (err) {
      setSaveError(messageDe(err, 'L’enregistrement a échoué.'))
      throw err
    } finally {
      setIsSaving(false)
      invalidate()
    }
  }, [draft, detail, invalidate])

  const guard = useUnsavedGuard({
    isDirty,
    save: sauver,
    onDiscard: () => setIsEditing(false),
  })

  const handleSelect = useCallback((id: number) => {
    guard.guardAction(() => {
      setIsEditing(false)
      setSelectedId(id)
    })
  }, [guard])

  /** To another participant: what was typed is saved first, without a question. */
  const allerAuParticipant = useCallback(async (id: number) => {
    if (isEditing && isDirty) {
      try { await sauver() } catch { return }
    }
    setParticipantId(id)
    setCentreTab('personnelles')
  }, [isEditing, isDirty, sauver])

  const deleteMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/rh/entretiens/${id}`, { method: 'DELETE' }),
    onSuccess: (_d, deletedId) => {
      const reste = filtered.filter((e) => e.id !== deletedId)
      queryClient.invalidateQueries({ queryKey: ['rh', 'entretiens'] })
      setConfirmDelete(false)
      setIsEditing(false)
      setSelectedId(reste[0]?.id ?? null)
    },
  })

  const retraitMutation = useMutation({
    mutationFn: (p: ParticipantEntretien) => apiFetch(`/rh/entretiens/${selectedId}/participants/${p.id}`, { method: 'DELETE' }),
    onSuccess: () => { invalidate(); setARetirer(null) },
  })

  const ajoutMutation = useMutation({
    mutationFn: (idemploye: number) => apiFetch<{ id: number }>(`/rh/entretiens/${selectedId}/participants`, {
      method: 'POST',
      body: JSON.stringify({ idemploye }),
    }),
    onSuccess: invalidate,
  })

  const ouvrirFiche = (p: ParticipantEntretien) => {
    // The console routes this screen at /rh/:societe/entretiens and the
    // fiches at /rh/:societe/employes, which opens on the employee remembered
    // for that company, and on its « Entretiens » tab: that is where the
    // signed paper is filed. The company of the address is the PERSON's: the
    // campaign's own in every case the screens allow (a participant is added
    // from the campaign's company), and still the right list for a fiche the
    // API moved to the other company since.
    memoriserEmploye(p.societe, p.idemploye)
    navigate(`../../${p.societe}/employes`, { relative: 'path', state: etatOngletFiche('entretiens') })
  }

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d))

  return (
    <>
      <MasterDetailLayout
        list={
          <EntretienList
            entretiens={filtered}
            isLoading={isLoading}
            isError={isError}
            selectedId={selectedId}
            onSelect={handleSelect}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onNew={() => setSaisie({ source: null })}
            isEditing={isEditing}
          />
        }
        detailHeader={
          <DetailHeader
            entretien={detail ?? null}
            isLoading={detailLoading && selectedId !== null}
            isEditing={isEditing}
            draft={draft}
            onStartEdit={startEdit}
            onCancel={() => setIsEditing(false)}
            onSave={() => { sauver().then(() => setIsEditing(false)).catch(() => {}) }}
            isSaving={isSaving}
            onDelete={() => { deleteMutation.reset(); setConfirmDelete(true) }}
            onDupliquer={() => detail && setSaisie({ source: detail })}
          />
        }
        detail={
          <DetailMain
            entretien={detail ?? null}
            isLoading={detailLoading && selectedId !== null}
            hasSelection={selectedId !== null}
            isEditing={isEditing}
            isDirty={isDirty}
            draft={draft}
            onDraft={set}
            saveError={saveError}
            tab={centreTab}
            onTab={setCentreTab}
            participant={participant}
            onParticipant={allerAuParticipant}
            onOuvrirFiche={ouvrirFiche}
          />
        }
        sidebar={selectedId !== null ? (
          <DetailSidebar
            entretien={detail ?? null}
            isLoading={detailLoading}
            isEditing={isEditing}
            draft={draft}
            onDraft={set}
            tab={sidebarTab}
            onTab={setSidebarTab}
            participantId={centreTab === 'personnelles' ? (participant?.id ?? null) : null}
            onParticipant={allerAuParticipant}
            onRetirer={(p) => { retraitMutation.reset(); setARetirer(p) }}
            onAjouter={(idemploye) => ajoutMutation.mutate(idemploye)}
            ajoutEnCours={ajoutMutation.isPending}
            erreurAjout={ajoutMutation.error ? messageDe(ajoutMutation.error, 'L’ajout a échoué.') : null}
          />
        ) : null}
        sidebarTitle="Participants"
        hasSelection={selectedId !== null}
        onBack={() => guard.guardAction(() => { setIsEditing(false); setSelectedId(null) })}
      />

      <UnsavedChangesDialog open={guard.showDialog} onAction={guard.handleAction} isSaving={guard.isSaving} />

      <EntretienDialog
        societe={societe}
        ouvert={saisie !== null}
        source={saisie?.source ?? null}
        onClose={() => setSaisie(null)}
        onCree={(id, dans) => {
          queryClient.invalidateQueries({ queryKey: ['rh', 'entretiens'] })
          // A duplicate made for the other company lives in that company's list.
          if (dans !== societe) return
          setSearchQuery('')
          setSelectedId(id)
          setAutoEditForId(id)
        }}
      />

      <ConfirmDialog
        open={confirmDelete}
        title="Supprimer l’entretien"
        description={detail ? `« ${detail.titre} », ses points et ses parties personnelles seront supprimés. Cette action est irréversible.` : undefined}
        isPending={deleteMutation.isPending}
        error={deleteMutation.error ? messageDe(deleteMutation.error, 'La suppression a échoué.') : null}
        onCancel={() => { setConfirmDelete(false); deleteMutation.reset() }}
        onConfirm={() => { if (selectedId !== null) deleteMutation.mutate(selectedId) }}
      />

      <ConfirmDialog
        open={aRetirer !== null}
        title="Retirer le participant"
        confirmLabel="Retirer"
        description={aRetirer ? `${nomComplet(aRetirer)} sera retiré de cet entretien, avec sa partie personnelle.` : undefined}
        isPending={retraitMutation.isPending}
        error={retraitMutation.error ? messageDe(retraitMutation.error, 'Le retrait a échoué.') : null}
        onCancel={() => { setARetirer(null); retraitMutation.reset() }}
        onConfirm={() => { if (aRetirer) retraitMutation.mutate(aRetirer) }}
      />
    </>
  )
}

// ── Left panel: the campaigns ──────────────────────────

function EntretienList({ entretiens, isLoading, isError, selectedId, onSelect, searchQuery, onSearchChange, onNew, isEditing }: {
  entretiens: EntretienResume[]
  isLoading: boolean
  isError: boolean
  selectedId: number | null
  onSelect: (id: number) => void
  searchQuery: string
  onSearchChange: (q: string) => void
  onNew: () => void
  isEditing: boolean
}) {
  return (
    <div className="flex flex-col h-full rounded-lg border shadow-sm bg-zinc-100/80">
      <div className="p-3 border-b rounded-t-lg bg-zinc-200/50">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            type="text"
            placeholder="Rechercher..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            autoComplete="off"
            className="w-full h-9 pl-9 pr-3 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
      </div>
      <div className="flex-1 overflow-auto p-3 space-y-2 scrollbar-transparent">
        {isLoading ? (
          <div className="flex items-center justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>
        ) : isError ? (
          <div className="flex flex-col items-center justify-center py-8 text-destructive">
            <AlertCircle className="h-6 w-6 mb-2" />
            <p className="text-sm">Impossible de charger les entretiens</p>
          </div>
        ) : entretiens.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
            <ClipboardList className="h-12 w-12 mb-3 opacity-50" />
            <p className="text-sm">Aucun entretien</p>
          </div>
        ) : (
          entretiens.map((e) => (
            <div
              key={e.id}
              onClick={() => onSelect(e.id)}
              className={cn(
                'p-3 border rounded-lg cursor-pointer transition-all',
                selectedId === e.id ? 'border-accent bg-white ring-1 ring-accent' : 'border-border bg-white hover:border-accent/50',
              )}
            >
              <p className="font-medium text-sm truncate">{e.titre}</p>
              <div className="flex items-center justify-between gap-2 mt-0.5">
                <p className="text-xs text-muted-foreground truncate">
                  {[libelleTypeEntretien(e.type), e.periode].filter(Boolean).join(' · ')}
                </p>
                <span className="text-xs text-muted-foreground flex-shrink-0 tabular-nums" title="Participants qui ont tout signé">
                  {e.signes} / {e.participants} signés
                </span>
              </div>
            </div>
          ))
        )}
      </div>
      <div className="p-3 border-t text-xs text-muted-foreground flex items-center justify-between rounded-b-lg bg-zinc-200/50">
        <span>{entretiens.length} entretien{entretiens.length !== 1 ? 's' : ''}</span>
        {!isEditing && (
          <Button size="sm" variant="ghost" onClick={onNew} className="text-accent hover:text-accent hover:bg-accent/10">
            <Plus className="h-3.5 w-3.5 mr-1" />Nouveau
          </Button>
        )}
      </div>
    </div>
  )
}

// ── Header ─────────────────────────────────────────────

function DetailHeader({ entretien, isLoading, isEditing, draft, onStartEdit, onCancel, onSave, isSaving, onDelete, onDupliquer }: {
  entretien: EntretienDetail | null
  isLoading: boolean
  isEditing: boolean
  draft: Draft | null
  onStartEdit: () => void
  onCancel: () => void
  onSave: () => void
  isSaving: boolean
  onDelete: () => void
  onDupliquer: () => void
}) {
  if (!entretien && !isLoading) return null
  const source = isEditing && draft ? draft : entretien
  const imprimable = !!entretien && entretien.participants.some((p) => p.generale.statut !== 'a_preparer' || p.personnelle.statut !== 'a_preparer')
  return (
    <div className="flex-shrink-0 pt-0.5">
      <div className="flex items-center gap-3">
        <div className={cn('h-11 w-11 rounded-lg flex items-center justify-center flex-shrink-0', isEditing ? 'bg-accent/15' : 'icon-box-gold')}>
          <ClipboardList className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          {isLoading ? (
            <div className="h-8 w-48 bg-muted animate-pulse rounded" />
          ) : entretien && source ? (
            <>
              <div className="flex items-center gap-3">
                <h1 className="min-w-0 text-2xl font-heading font-bold tracking-tight truncate">
                  {source.titre.trim() || <span className="font-normal italic text-muted-foreground">Sans titre</span>}
                </h1>
                {isEditing && (
                  <Badge className="bg-accent text-accent-foreground flex-shrink-0 gap-1 shadow-sm">
                    <Pencil className="h-3 w-3" />Mode edition
                  </Badge>
                )}
              </div>
              <div className="flex gap-1.5 mt-1 flex-wrap">
                <Badge variant="secondary" className="text-xs">{libelleTypeEntretien(source.type)}</Badge>
                {source.periode.trim() && <Badge variant="outline" className="text-xs text-muted-foreground">{source.periode.trim()}</Badge>}
              </div>
            </>
          ) : null}
        </div>
        {!isLoading && entretien && (
          <div className="flex items-center gap-2 flex-shrink-0">
            {isEditing ? (
              <>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-9 w-9 text-destructive hover:text-destructive"
                  title={entretien.signe ? 'Un document est signé : cet entretien ne peut plus être supprimé' : 'Supprimer l’entretien'}
                  disabled={entretien.signe}
                  onClick={onDelete}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="sm" onClick={onCancel}><X className="h-3.5 w-3.5 mr-1.5" />Annuler</Button>
                <Button size="sm" onClick={onSave} disabled={isSaving || !draft?.titre.trim()}>
                  {isSaving ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
                  Enregistrer
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-9 w-9"
                  title={imprimable ? 'Imprimer tous les documents' : 'Aucun point à imprimer'}
                  disabled={!imprimable}
                  onClick={() => window.open(documentsEntretienUrl(entretien.id), '_blank', 'noopener')}
                >
                  <Printer className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="icon" className="h-9 w-9" title="Dupliquer (nouvel entretien avec la même partie générale)" onClick={onDupliquer}>
                  <Copy className="h-4 w-4" />
                </Button>
                <Button variant="gold" size="sm" onClick={onStartEdit}><Pencil className="h-3.5 w-3.5 mr-1.5" />Modifier</Button>
              </>
            )}
          </div>
        )}
      </div>
      <div className={cn('h-1 w-24 mt-3 rounded-full', isEditing ? 'bg-accent' : 'bg-gradient-to-r from-accent via-accent to-accent/30')} />
    </div>
  )
}

function Fige({ children }: { children: string }) {
  return (
    <p className="text-xs text-muted-foreground flex items-center gap-1.5">
      <Lock className="h-3 w-3 flex-shrink-0" />{children}
    </p>
  )
}

// ── Centre: the general part, or one participant ───────

// The Classeur's master tabs (mps_designer § 39), drawn by the shared MasterTabs.
const CENTRE_TABS: MasterTab<CentreTab>[] = [
  { key: 'generale', label: 'Partie générale', icon: ClipboardList },
  { key: 'personnelles', label: 'Parties personnelles', icon: User },
]

function DetailMain({ entretien, isLoading, hasSelection, isEditing, isDirty, draft, onDraft, saveError, tab, onTab, participant, onParticipant, onOuvrirFiche }: {
  entretien: EntretienDetail | null
  isLoading: boolean
  hasSelection: boolean
  isEditing: boolean
  isDirty: boolean
  draft: Draft | null
  onDraft: <K extends keyof Draft>(k: K, v: Draft[K]) => void
  saveError: string | null
  tab: CentreTab
  onTab: (t: CentreTab) => void
  participant: ParticipantEntretien | null
  onParticipant: (id: number) => void
  onOuvrirFiche: (p: ParticipantEntretien) => void
}) {
  if (!hasSelection) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="icon-box-gold h-16 w-16 mx-auto"><ClipboardList className="h-8 w-8" /></div>
          <p className="text-muted-foreground text-sm">Sélectionnez un entretien dans la liste</p>
        </div>
      </div>
    )
  }
  if (isLoading) return <div className="flex-1 flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
  if (!entretien) return null

  const editable = isEditing && !!draft
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Above the tabs: it shows whatever the tab. */}
      {saveError && (
        <div className="flex-shrink-0 mb-3 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 flex-shrink-0" />{saveError}
        </div>
      )}
      <MasterTabs tabs={CENTRE_TABS} active={tab} onChange={onTab} />

      <MasterTabBody>
        {/* No titled card: the tab already names the general part (§ 39.3). */}
        {tab === 'generale' && (
          <>
            {entretien.generaleFigee && <Fige>Signée par un participant : le texte est figé.</Fige>}
            {editable && !entretien.generaleFigee ? (
              <PointsEdition points={draft.generaux} onChange={(pts) => onDraft('generaux', pts)} />
            ) : (
              <div className="rounded-lg border bg-card shadow-sm p-4">
                <PointsLecture points={entretien.points} vide="Aucun point. « Modifier » pour écrire la partie générale." />
              </div>
            )}
            <AnnexesPartie
              entretienId={entretien.id}
              idparticipant={null}
              annexes={entretien.annexes}
              isEditing={editable}
              figee={entretien.generaleFigee}
            />
          </>
        )}

        {tab === 'personnelles' && !participant && (
          <p className="text-sm text-muted-foreground italic px-1">Aucun participant.</p>
        )}

        {tab === 'personnelles' && participant && (
          <ParticipantVue
            entretien={entretien}
            participant={participant}
            editable={editable}
            isDirty={isDirty}
            points={editable ? (draft.personnels[participant.id] ?? participant.points) : participant.points}
            onPoints={(pts) => draft && onDraft('personnels', { ...draft.personnels, [participant.id]: pts })}
            onParticipant={onParticipant}
            onOuvrirFiche={onOuvrirFiche}
          />
        )}
      </MasterTabBody>
    </div>
  )
}

function ParticipantVue({ entretien, participant: p, editable, isDirty, points, onPoints, onParticipant, onOuvrirFiche }: {
  entretien: EntretienDetail
  participant: ParticipantEntretien
  editable: boolean
  isDirty: boolean
  points: PointEntretien[]
  onPoints: (pts: PointEntretien[]) => void
  onParticipant: (id: number) => void
  onOuvrirFiche: (p: ParticipantEntretien) => void
}) {
  const rang = entretien.participants.findIndex((x) => x.id === p.id)
  const precedent = entretien.participants[rang - 1]
  const suivant = entretien.participants[rang + 1]
  const personnelleFigee = p.personnelle.statut === 'signe'
  return (
    <>
      {/* Previous / next: ten personal parts are prepared in a row. */}
      <div className="flex items-center gap-2 rounded-lg border bg-white px-3 py-2">
        <Button variant="outline" size="icon" className="h-8 w-8 flex-shrink-0" title="Participant précédent" disabled={!precedent} onClick={() => precedent && onParticipant(precedent.id)}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="min-w-0 flex-1 text-center">
          <p className="text-sm font-semibold truncate">{nomComplet(p)}</p>
          <p className="text-[11px] text-muted-foreground truncate">
            {[p.poste, `${rang + 1} / ${entretien.participants.length}`].filter(Boolean).join(' · ')}
          </p>
        </div>
        <Button variant="ghost" size="sm" className="h-8 flex-shrink-0 text-accent hover:text-accent hover:bg-accent/10" title="Ouvrir la fiche de l’employé" onClick={() => onOuvrirFiche(p)}>
          <IdCard className="h-3.5 w-3.5 sm:mr-1" /><span className="hidden sm:inline">Fiche</span>
        </Button>
        <Button variant="outline" size="icon" className="h-8 w-8 flex-shrink-0" title="Participant suivant" disabled={!suivant} onClick={() => suivant && onParticipant(suivant.id)}>
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      <Card className="card-premium">
        <CardHeader className="pb-2 space-y-1">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <User className="h-4 w-4 text-accent" />Partie personnelle
          </CardTitle>
          {personnelleFigee && <Fige>Signée : le texte est figé.</Fige>}
        </CardHeader>
        <CardContent>
          {editable && !personnelleFigee ? (
            <PointsEdition key={p.id} points={points} onChange={onPoints} />
          ) : (
            <PointsLecture points={p.points} vide="Aucun point : pas de partie personnelle à imprimer." />
          )}
        </CardContent>
      </Card>

      <AnnexesPartie
        entretienId={entretien.id}
        idparticipant={p.id}
        annexes={p.annexes}
        isEditing={editable}
        figee={personnelleFigee}
      />

      <Card className="card-premium">
        <CardHeader className="flex flex-row items-center gap-2 pb-2 space-y-0">
          <FileSignature className="h-4 w-4 text-accent flex-shrink-0" />
          <CardTitle className="text-sm font-semibold">Documents</CardTitle>
          {/* The signed paper is filed on the person's fiche, not here. */}
          {(p.generale.statut === 'a_signer' || p.personnelle.statut === 'a_signer') && (
            <Button variant="ghost" size="sm" className="h-7 ml-auto text-accent hover:text-accent hover:bg-accent/10" onClick={() => onOuvrirFiche(p)}>
              <IdCard className="h-3.5 w-3.5 mr-1" />Déposer sur la fiche
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-2">
          {PARTIES.map((partie) => (
            <DocumentPartie
              key={partie.cle}
              entretienId={entretien.id}
              participant={p}
              partie={partie.cle}
              label={partie.label}
              // What prints is what is SAVED: not while a text waits.
              enAttente={isDirty}
            />
          ))}
        </CardContent>
      </Card>
    </>
  )
}

/** One part of a participant: where it stands (read-only) and its print. */
function DocumentPartie({ entretienId, participant: p, partie, label, enAttente }: {
  entretienId: number
  participant: ParticipantEntretien
  partie: PartieEntretien
  label: string
  enAttente: boolean
}) {
  const { statut, signature } = p[partie]
  return (
    // § 7: through cn(), which resolves the thin left edge; a static string draws a 4 px bar.
    <div className={cn('rounded-lg border-l-4 border border-border/60 bg-zinc-100/80 p-3 flex items-center gap-2 flex-wrap', 'border-l-border')}>
      <div className="min-w-0 flex-1 flex items-center gap-2 flex-wrap">
        <p className="text-sm font-medium">{label}</p>
        <StatutPill statut={statut} />
        {signature && <span className="text-[11px] text-muted-foreground">le {formatDateFr(signature.dateEntretien)}</span>}
      </div>
      {statut !== 'a_preparer' && (
        <Button
          variant="outline"
          size="sm"
          className="h-7 px-2 text-xs bg-white"
          title={enAttente ? 'Enregistrez d’abord les modifications' : 'Ouvrir le document à imprimer'}
          disabled={enAttente}
          onClick={() => window.open(documentPartieUrl(entretienId, p.id, partie), '_blank', 'noopener')}
        >
          <Printer className="h-3.5 w-3.5 mr-1" />Imprimer
        </Button>
      )}
    </div>
  )
}

// ── Right panel: the participants, the campaign's fields ──

const SIDEBAR_TABS: { key: SidebarTab; label: string; icon: React.ElementType }[] = [
  { key: 'participants', label: 'Participants', icon: Users },
  { key: 'informations', label: 'Informations', icon: Info },
]

// §8.1: a card of a sidebar tab is white on the zinc panel.
const carteClass = 'p-3 rounded-lg border bg-card shadow-sm'
// §9: what can be changed in edit mode wears the gold edge.
const editSectionClass = 'border-l-4 border-l-accent/70 bg-accent/[0.03]'

function DetailSidebar({ entretien, isLoading, isEditing, draft, onDraft, tab, onTab, participantId, onParticipant, onRetirer, onAjouter, ajoutEnCours, erreurAjout }: {
  entretien: EntretienDetail | null
  isLoading: boolean
  isEditing: boolean
  draft: Draft | null
  onDraft: <K extends keyof Draft>(k: K, v: Draft[K]) => void
  tab: SidebarTab
  onTab: (t: SidebarTab) => void
  /** The participant shown in the centre, if one is. */
  participantId: number | null
  onParticipant: (id: number) => void
  onRetirer: (p: ParticipantEntretien) => void
  onAjouter: (idemploye: number) => void
  ajoutEnCours: boolean
  erreurAjout: string | null
}) {
  const { data: employes } = useEmployes()
  if (isLoading) {
    return (
      <div className="w-96 flex-shrink-0 bg-muted/30 rounded-xl border p-4 space-y-4">
        {[1, 2, 3].map((i) => <div key={i} className="h-14 bg-muted animate-pulse rounded-lg" />)}
      </div>
    )
  }
  if (!entretien) return null

  // Who can join: the company's employees who have not left and are not in yet.
  const dedans = new Set(entretien.participants.map((p) => p.idemploye))
  const candidats = (employes ?? [])
    .filter((e) => e.societe === entretien.societe && !e.archive && !dedans.has(e.id))
    .map((e) => ({ id: e.id, primary: nomComplet(e), secondary: e.poste || undefined }))
  const fait = entretien.participants.filter((p) => p.generale.statut === 'signe' && p.personnelle.statut !== 'a_signer').length

  return (
    <div className="w-96 flex-shrink-0 rounded-xl border flex flex-col overflow-hidden bg-zinc-100/80">
      <div className="flex border-b p-1 gap-1 rounded-t-xl bg-zinc-200/50">
        {SIDEBAR_TABS.map((t) => {
          const Icon = t.icon
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => onTab(t.key)}
              className={cn(
                'flex-1 flex items-center justify-center gap-1.5 px-2 py-2 text-sm font-medium rounded-md transition-colors',
                tab === t.key ? 'bg-accent text-accent-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent/10',
              )}
            >
              <Icon className="h-3.5 w-3.5" />{t.label}
            </button>
          )
        })}
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-2 scrollbar-transparent">
        {tab === 'participants' && (
          <>
            {entretien.participants.length === 0 && <p className="text-sm text-muted-foreground italic">Aucun participant.</p>}
            {entretien.participants.map((p) => {
              const signe = p.generale.statut === 'signe' || p.personnelle.statut === 'signe'
              return (
                <div
                  key={p.id}
                  onClick={() => onParticipant(p.id)}
                  className={cn(
                    'group cursor-pointer transition-all',
                    carteClass,
                    // § 8.1: the card one can act on in edit mode (a signed participant cannot be removed).
                    isEditing && !signe && editSectionClass,
                    participantId === p.id ? 'border-accent ring-1 ring-accent' : 'hover:border-accent/50',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-medium truncate">{nomComplet(p)}</p>
                    {isEditing && !signe && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 flex-shrink-0 text-destructive hover:text-destructive opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                        title="Retirer de cet entretien"
                        onClick={(ev) => { ev.stopPropagation(); onRetirer(p) }}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                  <div className="flex gap-1.5 mt-1.5 flex-wrap">
                    <StatutPill statut={p.generale.statut} prefixe="Générale" />
                    <StatutPill statut={p.personnelle.statut} prefixe="Personnelle" />
                  </div>
                </div>
              )
            })}
            {isEditing && candidats.length > 0 && (
              <div className="pt-1 space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Ajouter un participant</label>
                <PopoverSelect
                  options={candidats}
                  value={0}
                  onChange={(id) => { if (id > 0) onAjouter(id) }}
                  emptyLabel="Choisir une personne"
                  hideEmpty
                  disabled={ajoutEnCours}
                />
                {erreurAjout && <p className="text-xs text-destructive">{erreurAjout}</p>}
              </div>
            )}
          </>
        )}

        {tab === 'informations' && (
          <div className={cn(carteClass, 'space-y-3', isEditing && !entretien.signe && editSectionClass)}>
            {isEditing && draft && !entretien.signe ? (
              <>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Titre</label>
                  <input className={inputClass} value={draft.titre} maxLength={MAX_TITRE_ENTRETIEN} onChange={(e) => onDraft('titre', e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Type</label>
                  <PopoverSelect
                    hideEmpty
                    options={OPTIONS_TYPE}
                    value={TYPES_ENTRETIEN.findIndex((t) => t.cle === draft.type) + 1}
                    onChange={(id) => { const t = TYPES_ENTRETIEN[id - 1]; if (t) onDraft('type', t.cle) }}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Période</label>
                  <input className={inputClass} value={draft.periode} maxLength={MAX_PERIODE} onChange={(e) => onDraft('periode', e.target.value)} placeholder="Ex. Décembre 2026" />
                </div>
              </>
            ) : (
              <>
                <KV label="Titre">{entretien.titre}</KV>
                <KV label="Type">{libelleTypeEntretien(entretien.type)}</KV>
                <KV label="Période">{entretien.periode || <span className="text-muted-foreground italic">Non renseignée</span>}</KV>
                {isEditing && entretien.signe && <Fige>Un document est signé : ces informations sont figées.</Fige>}
              </>
            )}
            <KV label="Société">{nomSociete(entretien.societe)}</KV>
            <KV label="Créé le">{new Date(entretien.creeLe).toLocaleDateString('fr-FR')}</KV>
            <KV label="Participants">{`${fait} / ${entretien.participants.length} signés`}</KV>
          </div>
        )}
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

// ── New campaign, or the duplicate of one ──────────────

function EntretienDialog({ societe, ouvert, source, onClose, onCree }: {
  societe: SocieteRh
  ouvert: boolean
  /** null = a new campaign; else the one whose general part is copied. */
  source: EntretienDetail | null
  onClose: () => void
  onCree: (id: number, dans: SocieteRh) => void
}) {
  const [titre, setTitre] = useState('')
  const [type, setType] = useState<TypeEntretien>('obligatoire')
  const [periode, setPeriode] = useState('')
  const [dans, setDans] = useState<SocieteRh>(societe)

  useEffect(() => {
    if (!ouvert) return
    setTitre(source?.titre ?? 'Entretien individuel')
    setType(source?.type ?? 'obligatoire')
    setPeriode('')
    setDans(societe)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ouvert])

  const envoi = useMutation({
    mutationFn: () => apiFetch<{ id: number }>(source ? `/rh/entretiens/${source.id}/dupliquer` : '/rh/entretiens', {
      method: 'POST',
      body: JSON.stringify({ societe: dans, titre: titre.trim(), type, periode: periode.trim() }),
    }),
    onSuccess: (data) => { onCree(data.id, dans); onClose() },
  })
  useEffect(() => { if (ouvert) envoi.reset() }, [ouvert]) // eslint-disable-line react-hooks/exhaustive-deps

  const fermer = () => { if (!envoi.isPending) onClose() }
  return (
    <Dialog open={ouvert} onOpenChange={(o) => { if (!o) fermer() }}>
      <DialogContent className="max-w-md" onClose={fermer}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {source ? <Copy className="h-5 w-5 text-accent" /> : <ClipboardList className="h-5 w-5 text-accent" />}
            {source ? 'Dupliquer l’entretien' : 'Nouvel entretien'}
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          {source && <p className="text-sm text-muted-foreground">La partie générale est reprise, pas les parties personnelles.</p>}
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Titre</label>
            <input className={inputClass} value={titre} maxLength={MAX_TITRE_ENTRETIEN} onChange={(e) => setTitre(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Type</label>
              <PopoverSelect
                hideEmpty
                options={OPTIONS_TYPE}
                value={TYPES_ENTRETIEN.findIndex((t) => t.cle === type) + 1}
                onChange={(id) => { const t = TYPES_ENTRETIEN[id - 1]; if (t) setType(t.cle) }}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Période</label>
              <input className={inputClass} value={periode} maxLength={MAX_PERIODE} onChange={(e) => setPeriode(e.target.value)} placeholder="Ex. Décembre 2026" autoFocus />
            </div>
          </div>
          {source && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Société</label>
              <PopoverSelect
                hideEmpty
                options={SOCIETES_RH.map((s) => ({ id: s.id, primary: s.nom }))}
                value={SOCIETES_RH.find((s) => s.code === dans)?.id ?? 0}
                onChange={(id) => { const s = SOCIETES_RH.find((x) => x.id === id); if (s) setDans(s.code) }}
              />
            </div>
          )}
          {envoi.error && (
            <p className="text-xs text-destructive flex items-center gap-1">
              <AlertCircle className="h-3 w-3 flex-shrink-0" />{messageDe(envoi.error, 'La création a échoué.')}
            </p>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={fermer} disabled={envoi.isPending}><X className="h-3.5 w-3.5 mr-1.5" />Annuler</Button>
          <Button onClick={() => envoi.mutate()} disabled={!titre.trim() || envoi.isPending}>
            {envoi.isPending && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
            {source ? 'Dupliquer' : 'Créer'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
