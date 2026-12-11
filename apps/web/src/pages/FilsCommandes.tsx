import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { UnsavedChangesDialog } from '@/components/shared/UnsavedChangesDialog'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { useUnsavedGuard } from '@/hooks/useUnsavedGuard'
import {
  ClipboardList,
  Scale,
  ShoppingCart,
  Search,
  Loader2,
  AlertCircle,
  MapPin,
  Info,
  BookOpen,
  Pencil,
  Plus,
  X,
  Save,
  Trash2,
  MessageSquare,
  Leaf,
  CheckCircle2,
  Clock,
  Package,
  Link2,
  Unlink,
  Printer,
  AtSign,
  FileText,
  Upload,
  ReceiptText,
  Hourglass,
  ShieldAlert,
  ShieldCheck,
  ChevronUp,
  RotateCcw,
  BellRing,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { PopoverSelect, SearchableCombobox } from '@/components/ui/popover-select'
import { MasterDetailLayout } from '@/components/layout/MasterDetailLayout'
import { useAutoSelectFirst } from '@/hooks/useAutoSelectFirst'
import { useHasPermission } from '@/contexts/PermissionsContext'
import { SmartSearchInput, filterRowsByTags, type SearchTagDef } from '@/components/stock/SmartSearchInput'
import { BobineIcon } from '@/components/icons/BobineIcon'
import { Tooltip } from '@/components/ui/tooltip'
import { LineStat, SOULIGNE_INFO } from '@/components/commandes/LineStat'
import { DelaiField } from '@/components/commandes/DelaiField'
import { SendEmailDialog } from '@/components/email/SendEmailDialog'
import { MailMenuButton, type MailChoix } from '@/components/email/MailMenuButton'
import { UrgenceChoix, UrgenceMail, URGENCE_VIDE, jjmmIso, urgenceSaisieManque, useGesteUrgence, type MailUrgence, type UrgenceLigne, type UrgenceSaisie } from '@/components/sst/Urgence'
import { UrgenceIcon } from '@/components/sst/UrgenceIcon'
import { ProchainesEtapesFil, type DocumentsFil, type EtapeCommandeFil } from '@/components/fils/ProchainesEtapesFil'
import { cn } from '@/lib/utils'
import { formatHfsqlDate, hfsqlDateToInput, inputDateToHfsql } from '@/lib/dates'
import { fmtNum } from '@/lib/format'
import { apiFetch, API_URL } from '@/lib/api'
import { postEmail } from '@/lib/email'
import { RappelButton } from '@/components/rappels/RappelButton'

// ── Types ──────────────────────────────────────────────

interface CommandeListRow {
  IDcommande_fil: number
  IDfournisseur: number
  date_commande: string | null
  etat: number | null
  commentaire: string | null
  fournisseur_nom: string
  total_kg: number
  total_eur: number
  nb_lignes: number
  earliest_delivery: string | null
  cycle: CycleResume | null
  /** What there is to do, and when (API urgenceCommandeFil); null = neutral. */
  urgence: { niveau: NiveauUrgence; raison: string } | null
  /** a line still to receive was asked « en urgence » of the supplier (API lib/urgence-fil.ts) */
  urgente?: boolean
}

/** Red only (Vincent 2026-12-01): nothing else is coloured. */
type NiveauUrgence = 'rouge'

// The order's stage once its yarn is received (API lib/cycle-commande-fil.ts):
// terminée only when its organic lots are GOTS-certified and an invoice is
// attached — or closed anyway (« Clôturer quand même »). Payment is followed in
// the accounts, not here (Vincent 2026-12-01).
type AttenteCommande = 'arbitrage' | 'certificat' | 'facture'
type EtapeCommande = 'en_cours' | 'attente' | 'terminee'

interface ClotureForcee {
  le: string
  par: string | null
  motif: string
}

interface CycleResume {
  etape: EtapeCommande
  attentes: AttenteCommande[]
  manques: AttenteCommande[]
  sous_regle: boolean
  lots_bio: number
  lots_bio_sans_certificat: number
  nb_factures: number
  cloture_forcee: ClotureForcee | null
  /** lines received short whose split between client lines is still to check */
  lignes_a_arbitrer?: number
}

interface LotBio {
  IDstock_fil: number
  lot: string | null
  certifie: boolean
}

interface CycleCommande extends Omit<CycleResume, 'lots_bio'> {
  lots_bio: LotBio[]
}

type StatusFilter = 'en_cours' | 'attente' | 'terminee' | 'all'

const PERMISSION_CLOTURER = 'cloturer_commande_fil'

interface LigneCommande {
  IDref_fil_commande: number
  IDcommande_fil: number
  IDref_fil: number
  IDcolori_fil: number
  quantite: number | null
  unite: number | null
  prix_unitaire: number | null
  date_livraison: string | null
  etat: number | null
  ref_fil: string | null
  colori_reference: string | null
  ref_fil_bio: number | null
  nb_lots_lies?: number
  total_kg_lie?: number
  /** received short of its client reservations (API lib/arbitrage-fil.ts): the split to check */
  arbitrage?: ArbitrageLigne | null
  /** YYYYMMDD the first delivery date given: the supplier's engagement (API lib/report-delai-fil.ts) */
  date_delai?: string | null
  /** asked of the supplier « en urgence » (API lib/urgence-fil.ts): awaited, to chase, or answered;
   *  null = none, or the line is received */
  urgence?: UrgenceLigne | null
  /** working days the current date is behind that engagement */
  retard_delai?: number
  /** no engagement yet, or given today: the date is still set without a report */
  delai_corrigeable?: boolean
  reports_delai?: ReportDelaiFil[]
}

type ImputableFil = 'fournisseur' | 'malterre'

/** One push of a line's delivery date after the supplier's engagement. */
interface ReportDelaiFil {
  le: string
  /** YYYYMMDD */
  ancien: string
  nouveau: string
  motif: string
  imputable: ImputableFil
  par: string | null
}

const IMPUTABLES_FIL: { id: ImputableFil; label: string }[] = [
  { id: 'fournisseur', label: 'Fournisseur' },
  { id: 'malterre', label: 'Malterre' },
]

interface StockLotLite {
  IDstock_fil: number
  IDfournisseur: number
  IDref_fil: number
  IDcolori_fil: number
  IDref_fil_commande: number | null
  stock: number | null
  stock_initial: number | null
  lot: string | null
  lot_frs: string | null
  emplacement: string | null
  date_entree: string | null
  niveau: number | null
  termine: number | null
  controle: number | null
  bio: number | null
  ref_fil: string | null
  colori_reference: string | null
  fournisseur_nom: string | null
}

interface LineStockPayload {
  linked: StockLotLite[]
  available: StockLotLite[]
}

interface AdresseLite {
  IDadresse: number
  nom: string | null
  adresse1: string | null
  adresse2: string | null
  adresse3: string | null
  cp: string | null
  ville: string | null
  pays: string | null
}

interface CommandeDetail {
  IDcommande_fil: number
  IDfournisseur: number
  date_commande: string | null
  etat: number | null
  commentaire: string | null
  journal: string | null
  IDadresse_fournisseur: number | null
  IDadresse_livraison: number | null
  IDmode_paiement: number | null
  IDecheance: number | null
  fournisseur_nom: string
  mode_paiement_libelle: string | null
  echeance_libelle: string | null
  adresse_facturation: AdresseLite | null
  adresse_livraison: AdresseLite | null
  lignes: LigneCommande[]
  cycle: CycleCommande | null
  /** where the yarn stands while awaited, when the supplier is ours to chase (API lib/delai-fil.ts) */
  etape?: EtapeCommandeFil | null
  /** « Attente doc »: what the supplier still owes us, when to ask again (API lib/documents-fil.ts) */
  documents?: DocumentsFil | null
  /** for whom its yarn is held (API reservationsDeCommandeFil): on its lines or on the lots born from them */
  reservations?: ReservationCommande[]
}

/** A line received short (API EtatArbitrage): kg received, kg reserved that no lot serves, check due. */
interface ArbitrageLigne {
  recu_kg: number
  manque_kg: number
  a_arbitrer: boolean
  confirme: { le: string; par: string | null; modifie: boolean } | null
}

/** One client line's hold on this order's yarn: still to receive (« commande »), on a received lot
 *  (« lot »), or taken by the knitting order launched from that line (« consommee »). */
interface ReservationCommande {
  idref_fil_commande: number
  idstock_fil: number
  lot: string | null
  etat: 'commande' | 'lot' | 'consommee' | 'liberee'
  kg: number
  idligne_commande_client: number
  idcommande_client: number
  numero: string | null
  client: string | null
  /** the client line's article: « 040A - gris8985 » */
  article: string | null
  /** the client line's délai (YYYYMMDD): the reception serves the earliest first */
  delai: string | null
}

/** kg reserved still to receive on these order lines (what a reception close would release). */
function kgAReceptionner(reservations: ReservationCommande[] | undefined, lineIds?: number[]): number {
  return (reservations ?? [])
    .filter((r) => r.etat === 'commande' && (!lineIds || lineIds.includes(r.idref_fil_commande)))
    .reduce((s, r) => s + r.kg, 0)
}

/** « Cde 3929 (Le teeshirt propre) » for each client order in the list, once. */
function commandesClientes(reservations: ReservationCommande[]): string {
  const vus = new Map<number, string>()
  for (const r of reservations) {
    if (!vus.has(r.idcommande_client)) vus.set(r.idcommande_client, `Cde ${r.numero ?? '—'}${r.client ? ` (${r.client})` : ''}`)
  }
  return [...vus.values()].join(', ')
}

interface ModePaiement {
  IDmode_paiement: number
  libelle: string
}

interface Echeance {
  IDecheance: number
  libelle: string
  nb_jours: number
}

interface FournisseurLite {
  IDfournisseur: number
  nom: string
}

interface RefFilLookup {
  IDcolori_fil: number
  colori_reference: string | null
  colori_prix_kg: number | null
  IDref_fil: number
  ref_fil_reference: string | null
  bio: number | null
  titrage: number | null
}

interface AdresseLookup extends AdresseLite {
  est_defaut: number
  est_defaut_facturation: number
  est_defaut_livraison: number
}

// ── API helpers ────────────────────────────────────────
// Shared apiFetch + API_URL — see apps/web/src/lib/api.ts

// ── Shared styling ─────────────────────────────────────

const inputClass = 'w-full h-8 px-2.5 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring'
const editSectionClass = 'border-l-4 border-l-accent/70 bg-accent/[0.03]'

// ── Status helpers ─────────────────────────────────────

function CommandeEtatBadge({ etat, className }: { etat: number | null; className?: string }) {
  if (etat === 1) return <Badge variant="success" className={cn('text-[10px] py-0 gap-1', className)}><CheckCircle2 className="h-2.5 w-2.5" />Terminée</Badge>
  return <Badge variant="default" className={cn('text-[10px] py-0 gap-1', className)}><Clock className="h-2.5 w-2.5" />En cours</Badge>
}

/** A missing GOTS certificate or invoice is ONE state, « Attente doc » (Vincent 2026-12-01): which
 *  document is in the order's « Suivi de la commande » card (Info tab) and in the hover. */
const estDoc = (a: AttenteCommande) => a === 'certificat' || a === 'facture'

/** « Attente doc », « Attente répartition », or both — the sidebar footer. */
function attenteLabel(attentes: AttenteCommande[]): string {
  const parts = [attentes.some(estDoc) && 'doc', attentes.includes('arbitrage') && 'répartition'].filter(Boolean)
  return `Attente ${parts.join(' · ')}`
}

/** The list badge: one word, the documents first (the card's own line already names a split to check). */
function attenteCourt(attentes: AttenteCommande[]): string {
  return attentes.some(estDoc) ? 'Attente doc' : 'Attente répartition'
}

/** What each gap means, in a sentence (tooltips, the forced-close dialog). */
function attenteDetail(a: AttenteCommande, cycle: Pick<CycleResume, 'lots_bio_sans_certificat' | 'lignes_a_arbitrer'>): string {
  if (a === 'arbitrage') {
    const n = cycle.lignes_a_arbitrer ?? 1
    return `${n} ligne${n > 1 ? 's' : ''} reçue${n > 1 ? 's' : ''} en partie : répartition entre les commandes client à vérifier`
  }
  if (a === 'certificat') {
    const n = cycle.lots_bio_sans_certificat
    return `${n} lot${n > 1 ? 's' : ''} bio sans certificat GOTS`
  }
  return 'Aucune facture fournisseur jointe'
}

/** The order's stage on the left-list card — same solid colours as the
 *  sidebar footer (mps_designer §29.8). */
function CommandeEtapeBadge({ cycle, etat, className }: { cycle: CycleResume | null; etat: number | null; className?: string }) {
  if (!cycle) return <CommandeEtatBadge etat={etat} className={className} />
  if (cycle.etape === 'attente') {
    return (
      <Badge
        variant="outline"
        className={cn('text-[10px] py-0 gap-1 border text-white bg-amber-500 border-amber-500', className)}
        title={cycle.attentes.map((a) => attenteDetail(a, cycle)).join('\n')}
      >
        <Hourglass className="h-2.5 w-2.5" />{attenteCourt(cycle.attentes)}
      </Badge>
    )
  }
  return <CommandeEtatBadge etat={cycle.etape === 'terminee' ? 1 : 0} className={className} />
}

// Returns a delivery-urgency flag based on the earliest line delivery date.
// 'late'  = today >= delivery date, OR no delivery date specified (red left edge)
// null    = not urgent, or commande is terminée (never amber, 2026-12-01)
function deliveryUrgency(earliestHfsql: string | null, etat: number | null): 'late' | null {
  if (etat === 1) return null
  if (!earliestHfsql || !/^\d{8}$/.test(earliestHfsql)) return 'late'
  const y = Number(earliestHfsql.slice(0, 4))
  const m = Number(earliestHfsql.slice(4, 6)) - 1
  const d = Number(earliestHfsql.slice(6, 8))
  const target = new Date(y, m, d)
  target.setHours(0, 0, 0, 0)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diffDays = Math.round((target.getTime() - today.getTime()) / 86_400_000)
  if (diffDays <= 0) return 'late'
  return null
}

/** Calendar days a YYYYMMDD date is past, 0 when not past. */
function joursDepasses(hfsql: string): number {
  if (!/^\d{8}$/.test(hfsql)) return 0
  const cible = new Date(Number(hfsql.slice(0, 4)), Number(hfsql.slice(4, 6)) - 1, Number(hfsql.slice(6, 8)))
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diff = Math.round((today.getTime() - cible.getTime()) / 86_400_000)
  return diff > 0 ? diff : 0
}

function etatColors(etat: number | null) {
  if (etat === 1) {
    return {
      border: 'border-l-green-500/60',
      iconBg: 'bg-green-500/10',
      iconColor: 'text-green-600',
    }
  }
  return {
    border: 'border-l-amber-400/60',
    iconBg: 'bg-amber-400/10',
    iconColor: 'text-amber-600',
  }
}

// ── Main Page ──────────────────────────────────────────

export function FilsCommandes() {
  const queryClient = useQueryClient()
  // Deep link /fils/commandes?commande=<IDcommande_fil> (the dashboard's
  // « Fils en commande » widget) arrives with the commande selected. Consumed
  // once below so a later refresh doesn't pin the selection.
  const [searchParams, setSearchParams] = useSearchParams()
  const linkedCommandeId = (() => {
    const raw = parseInt(searchParams.get('commande') ?? '', 10)
    return isNaN(raw) || raw <= 0 ? null : raw
  })()
  const [selectedId, setSelectedId] = useState<number | null>(linkedCommandeId)
  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('en_cours')
  const [urgenceOn, setUrgenceOn] = useState<Record<NiveauUrgence, boolean>>({ rouge: false })
  const [activeTags, setActiveTags] = useState<string[]>([])
  useEffect(() => {
    if (searchParams.has('commande')) {
      const next = new URLSearchParams(searchParams)
      next.delete('commande')
      setSearchParams(next, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [isEditing, setIsEditing] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [stockDrawerLineId, setStockDrawerLineId] = useState<number | null>(null)
  const [emailModalOpen, setEmailModalOpen] = useState(false)
  const [relanceUrgenceMail, setRelanceUrgenceMail] = useState<MailUrgence | null>(null)
  // « Relancer la demande de délai » / « Relancer le délai dépassé »: the mail IS the relance.
  const [relanceFilMail, setRelanceFilMail] = useState<{ quoi: 'delai' | 'retard' | 'docs'; articles: string; t: number } | null>(null)
  // Set by CreateCommandeDialog's onCreated; watched by an effect that flips
  // the screen into edit mode once the detail for the new commande loads.
  const [autoEditForId, setAutoEditForId] = useState<number | null>(null)
  // Page-level in-app delete confirmation (replaces native confirm()).
  const [deleteCommandeConfirmOpen, setDeleteCommandeConfirmOpen] = useState(false)

  // Edit-mode draft state for the header
  const [editDateCommande, setEditDateCommande] = useState('')
  const [editCommentaire, setEditCommentaire] = useState('')
  const [editJournal, setEditJournal] = useState('')
  const [editIDModePaiement, setEditIDModePaiement] = useState<number>(0)
  const [editIDEcheance, setEditIDEcheance] = useState<number>(0)
  const [editIDAdresseFacturation, setEditIDAdresseFacturation] = useState<number>(0)
  const [editIDAdresseLivraison, setEditIDAdresseLivraison] = useState<number>(0)

  // Snapshot of the draft at edit-start, used to compute `isDirty`.
  const originalDraftRef = useRef<{
    dateCommande: string
    commentaire: string
    journal: string
    IDmodePaiement: number
    IDecheance: number
    IDadresseFact: number
    IDadresseLiv: number
  } | null>(null)

  // Surfaced from LignesSection via callback — true if a line edit/new form is open.
  const [linesDirty, setLinesDirty] = useState(false)

  const { data: commandes, isLoading, isError, error } = useQuery<CommandeListRow[]>({
    queryKey: ['commandes-fil', statusFilter],
    queryFn: () => apiFetch(`/commandes-fil?etat=${statusFilter}`),
  })

  const { data: detail, isLoading: detailLoading } = useQuery<CommandeDetail>({
    queryKey: ['commande-fil', selectedId],
    queryFn: () => apiFetch(`/commandes-fil/${selectedId}`),
    enabled: selectedId !== null,
  })

  // Reset the stock-linkage drawer every time the active commande changes.
  // Without this the previous commande's drawer state leaks into the next
  // one: the rows container stays shrunk to max-h-[40%], no drawer renders
  // (the new commande has no matching line id), and the totals footer
  // floats up next to the rows list instead of staying pinned at the bottom.
  useEffect(() => {
    setStockDrawerLineId(null)
  }, [selectedId])

  const invalidateAll = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['commandes-fil'] })
    queryClient.invalidateQueries({ queryKey: ['commande-fil', selectedId] })
  }, [queryClient, selectedId])

  const startEdit = useCallback(() => {
    if (!detail) return
    const snapshot = {
      dateCommande: hfsqlDateToInput(detail.date_commande),
      commentaire: detail.commentaire?.trim() ?? '',
      journal: detail.journal?.trim() ?? '',
      IDmodePaiement: detail.IDmode_paiement ?? 0,
      IDecheance: detail.IDecheance ?? 0,
      IDadresseFact: detail.IDadresse_fournisseur ?? 0,
      IDadresseLiv: detail.IDadresse_livraison ?? 0,
    }
    setEditDateCommande(snapshot.dateCommande)
    setEditCommentaire(snapshot.commentaire)
    setEditJournal(snapshot.journal)
    setEditIDModePaiement(snapshot.IDmodePaiement)
    setEditIDEcheance(snapshot.IDecheance)
    setEditIDAdresseFacturation(snapshot.IDadresseFact)
    setEditIDAdresseLivraison(snapshot.IDadresseLiv)
    originalDraftRef.current = snapshot
    setStockDrawerLineId(null) // Edit mode hides the stock drawer
    setIsEditing(true)
  }, [detail])

  const cancelEdit = useCallback(() => setIsEditing(false), [])

  // Dirty check: any header field differs from the edit-start snapshot,
  // OR any sub-form (new line, line edit) is open.
  const isDirty = useMemo(() => {
    if (!isEditing) return false
    const o = originalDraftRef.current
    if (!o) return false
    if (editDateCommande !== o.dateCommande) return true
    if (editCommentaire !== o.commentaire) return true
    if (editJournal !== o.journal) return true
    if (editIDModePaiement !== o.IDmodePaiement) return true
    if (editIDEcheance !== o.IDecheance) return true
    if (editIDAdresseFacturation !== o.IDadresseFact) return true
    if (editIDAdresseLivraison !== o.IDadresseLiv) return true
    if (linesDirty) return true
    return false
  }, [isEditing, editDateCommande, editCommentaire, editJournal, editIDModePaiement, editIDEcheance, editIDAdresseFacturation, editIDAdresseLivraison, linesDirty])

  const saveHeaderMut = useMutation({
    mutationFn: () => apiFetch(`/commandes-fil/${selectedId}`, {
      method: 'PUT',
      body: JSON.stringify({
        date_commande: inputDateToHfsql(editDateCommande),
        commentaire: editCommentaire,
        journal: editJournal,
        IDmode_paiement: editIDModePaiement || 0,
        IDecheance: editIDEcheance || 0,
        IDadresse_fournisseur: editIDAdresseFacturation || 0,
        IDadresse_livraison: editIDAdresseLivraison || 0,
      }),
    }),
    onSuccess: () => { invalidateAll(); setIsEditing(false) },
  })

  const deleteMut = useMutation({
    mutationFn: (id: number) => apiFetch(`/commandes-fil/${id}`, { method: 'DELETE' }),
    onSuccess: (_data, deletedId) => {
      // Pick the next commande to surface *before* invalidation, while the
      // cached list still contains the full pre-delete set. The
      // auto-select-first effect reads stale data during the refetch gap,
      // so we set the new selection explicitly here instead of nulling it.
      const cached = queryClient.getQueryData<CommandeListRow[]>(['commandes-fil', statusFilter]) ?? []
      const remaining = cached.filter((c) => c.IDcommande_fil !== deletedId)
      queryClient.invalidateQueries({ queryKey: ['commandes-fil'] })
      setIsEditing(false)
      setDeleteCommandeConfirmOpen(false)
      setSelectedId(remaining.length > 0 ? remaining[0].IDcommande_fil : null)
    },
  })

  // Auto-enter edit mode after a new commande is created: CreateCommandeDialog
  // sets `autoEditForId`, then we wait for the detail query to finish loading
  // before calling startEdit — it needs `detail` to snapshot the draft.
  useEffect(() => {
    if (autoEditForId !== null && detail?.IDcommande_fil === autoEditForId) {
      startEdit()
      setAutoEditForId(null)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoEditForId, detail])

  const guard = useUnsavedGuard({
    isDirty,
    save: async () => {
      await saveHeaderMut.mutateAsync()
    },
    onDiscard: () => {
      setIsEditing(false)
    },
  })

  const toggleEtatMut = useMutation({
    mutationFn: (newEtat: number) => apiFetch(`/commandes-fil/${selectedId}`, {
      method: 'PUT',
      body: JSON.stringify({ etat: newEtat }),
    }),
    onSuccess: invalidateAll,
  })

  // Closing the reception while client lines still wait for yarn on it (Vincent 2026-10-30): a pause
  // naming what will be released (a line's own close has the same pause, in LignesSection).
  const [closeReceptionOpen, setCloseReceptionOpen] = useState(false)

  // « Clôturer quand même » — its own right; the dialog asks the reason.
  const canForceClose = useHasPermission(PERMISSION_CLOTURER)
  const [forceCloseOpen, setForceCloseOpen] = useState(false)
  const cancelForceCloseMut = useMutation({
    mutationFn: () => apiFetch(`/commandes-fil/${selectedId}/cloture-forcee`, { method: 'DELETE' }),
    onSuccess: invalidateAll,
  })

  const handleSelect = useCallback((id: number) => {
    guard.guardAction(() => {
      setIsEditing(false)
      setSelectedId(id)
    })
  }, [guard])

  const handleStatusFilterChange = useCallback((s: StatusFilter) => {
    guard.guardAction(() => {
      setIsEditing(false)
      setStatusFilter(s)
      // Clear selection so the auto-select effect picks the first row of the new list
      setSelectedId(null)
    })
  }, [guard])

  const filtered = useMemo(() => {
    if (!commandes) return []
    if (!searchQuery.trim()) return commandes
    const q = searchQuery.toLowerCase()
    return commandes.filter((c) =>
      String(c.IDcommande_fil).includes(q)
      || (c.fournisseur_nom ?? '').toLowerCase().includes(q)
      || (c.commentaire ?? '').toLowerCase().includes(q)
    )
  }, [commandes, searchQuery])

  // Counter pill (mps_designer §41): rouge = to do now, the only colour — counted over the loaded
  // list; the toggle disarms when its bucket empties (the pill hides at 0, an armed empty filter
  // would strand the user).
  const urgenceCounts: Record<NiveauUrgence, number> = { rouge: 0 }
  for (const r of filtered) if (r.urgence) urgenceCounts[r.urgence.niveau] += 1
  const urgenceActive: Record<NiveauUrgence, boolean> = {
    rouge: urgenceOn.rouge && urgenceCounts.rouge > 0,
  }
  const urgenceRows = urgenceActive.rouge
    ? filtered.filter((r) => r.urgence && urgenceActive[r.urgence.niveau])
    : filtered
  // Stage tags in the search bar, counted over the loaded list WITHOUT the
  // free text (the text that finds a tag also narrows the list).
  const tags = useMemo(() => etapeTags(commandes ?? []), [commandes])
  const visibleRows = filterRowsByTags(urgenceRows, activeTags, tags)

  // Keep the selection valid against the (possibly search-filtered) list: when
  // the selected commande isn't among the current results, select the one at
  // the top. Covers both the initial load and search narrowing the list — so
  // typing in the search bar auto-selects the first visible commande. Skip
  // while editing so we never discard unsaved changes out from under the user.
  useAutoSelectFirst({
    rows: visibleRows,
    selectedId,
    getId: (c) => c.IDcommande_fil,
    select: setSelectedId,
    // While the list loads, `filtered` is [] and the hook would drop a
    // deep-linked selection before the commande it names has arrived.
    suspended: isEditing || isLoading,
  })

  return (
    <>
      <MasterDetailLayout
        list={
          <CommandeList
            rows={visibleRows}
            isLoading={isLoading}
            isError={isError}
            error={error as Error | null}
            selectedId={selectedId}
            onSelect={handleSelect}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            tags={tags}
            activeTags={activeTags}
            onActiveTagsChange={(keys) => setActiveTags(keys.slice(-1))}
            urgenceCounts={urgenceCounts}
            urgenceOn={urgenceActive}
            onToggleUrgence={(n) => setUrgenceOn((v) => ({ ...v, [n]: !v[n] }))}
            statusFilter={statusFilter}
            onStatusFilterChange={handleStatusFilterChange}
            onNew={() => setCreateOpen(true)}
            isEditing={isEditing}
          />
        }
        detailHeader={
          <DetailHeader
            commande={detail ?? null}
            isLoading={detailLoading && selectedId !== null}
            isEditing={isEditing}
            onStartEdit={startEdit}
            onCancelEdit={cancelEdit}
            onSave={() => saveHeaderMut.mutate()}
            isSaving={saveHeaderMut.isPending}
            onDelete={() => setDeleteCommandeConfirmOpen(true)}
            onPrintClick={() => {
              if (selectedId !== null) {
                window.open(`${API_URL}/commandes-fil/${selectedId}/pdf`, '_blank')
              }
            }}
            mails={detail ? mailsCommandeFil(detail, {
              bon: () => setEmailModalOpen(true),
              relance: (quoi, articles) => setRelanceFilMail({ quoi, articles, t: Date.now() }),
              urgence: (ligneId, article) => setRelanceUrgenceMail({ ligneId, geste: 'relance', article, t: Date.now() }),
            }) : []}
          />
        }
        detail={
          <DetailMain
            commande={detail ?? null}
            isLoading={detailLoading && selectedId !== null}
            hasSelection={selectedId !== null}
            isEditing={isEditing}
            onMutationSuccess={invalidateAll}
            onLinesDirtyChange={setLinesDirty}
            stockDrawerLineId={stockDrawerLineId}
            onOpenStockDrawer={setStockDrawerLineId}
          />
        }
        sidebar={selectedId !== null ? (
          <DetailSidebar
            commande={detail ?? null}
            isLoading={detailLoading}
            isEditing={isEditing}
            editDateCommande={editDateCommande}
            onEditDateCommandeChange={setEditDateCommande}
            editCommentaire={editCommentaire}
            onEditCommentaireChange={setEditCommentaire}
            editJournal={editJournal}
            onEditJournalChange={setEditJournal}
            editIDModePaiement={editIDModePaiement}
            onEditIDModePaiementChange={setEditIDModePaiement}
            editIDEcheance={editIDEcheance}
            onEditIDEcheanceChange={setEditIDEcheance}
            editIDAdresseFacturation={editIDAdresseFacturation}
            onEditIDAdresseFacturationChange={setEditIDAdresseFacturation}
            editIDAdresseLivraison={editIDAdresseLivraison}
            onEditIDAdresseLivraisonChange={setEditIDAdresseLivraison}
            onToggleEtat={() => {
              const next = detail?.etat === 1 ? 0 : 1
              // Closing the reception releases what client lines still wait for on it: say so first.
              if (next === 1 && kgAReceptionner(detail?.reservations) > 0.05) setCloseReceptionOpen(true)
              else toggleEtatMut.mutate(next)
            }}
            isTogglingEtat={toggleEtatMut.isPending || cancelForceCloseMut.isPending}
            canForceClose={canForceClose}
            onForceClose={() => setForceCloseOpen(true)}
            onCancelForceClose={() => cancelForceCloseMut.mutate()}
          />
        ) : null}
        sidebarTitle="Informations"
        hasSelection={selectedId !== null}
        onBack={() => guard.guardAction(() => { setIsEditing(false); setSelectedId(null) })}
      />

      <UnsavedChangesDialog
        open={guard.showDialog}
        onAction={guard.handleAction}
        isSaving={guard.isSaving}
      />

      <CreateCommandeDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(newId) => {
          setCreateOpen(false)
          queryClient.invalidateQueries({ queryKey: ['commandes-fil'] })
          setSelectedId(newId)
          // Flag the new commande so the effect flips into edit mode as
          // soon as its detail query resolves.
          setAutoEditForId(newId)
        }}
      />

      <ClotureReceptionDialog
        open={closeReceptionOpen}
        titre="Clôturer la réception"
        reservations={(detail?.reservations ?? []).filter((r) => r.etat === 'commande')}
        isPending={toggleEtatMut.isPending}
        onCancel={() => setCloseReceptionOpen(false)}
        onConfirm={() => toggleEtatMut.mutate(1, { onSuccess: () => setCloseReceptionOpen(false) })}
      />

      {detail?.cycle && (
        <ForceCloseDialog
          open={forceCloseOpen}
          commandeId={detail.IDcommande_fil}
          cycle={detail.cycle}
          onClose={() => setForceCloseOpen(false)}
          onDone={() => { setForceCloseOpen(false); invalidateAll() }}
        />
      )}

      <ConfirmDialog
        open={deleteCommandeConfirmOpen}
        title="Supprimer la commande"
        description="Cette action supprimera la commande et toutes ses lignes. Elle est irréversible."
        confirmLabel="Supprimer"
        isPending={deleteMut.isPending}
        onCancel={() => setDeleteCommandeConfirmOpen(false)}
        onConfirm={() => {
          if (selectedId !== null) deleteMut.mutate(selectedId)
        }}
      />

      {selectedId !== null && (
        <UrgenceMail
          famille="fil" commandeId={selectedId} mail={relanceUrgenceMail}
          contextLabel={detail?.fournisseur_nom ?? undefined} onClose={() => setRelanceUrgenceMail(null)}
          onSent={invalidateAll}
        />
      )}

      {selectedId !== null && (
        <SendEmailDialog
          open={emailModalOpen}
          onClose={() => setEmailModalOpen(false)}
          contextLabel={detail?.fournisseur_nom ?? undefined}
          queryKey={['commande-fil-email-defaults', selectedId]}
          loadDefaults={() => apiFetch(`/commandes-fil/${selectedId}/email-defaults`)}
          pdfUrl={`${API_URL}/commandes-fil/${selectedId}/pdf`}
          pdfAttachmentLabel={`commande-fournisseur-${selectedId}.pdf`}
          onSend={async (p) => {
            await postEmail(`${API_URL}/commandes-fil/${selectedId}/email`, p, { includeAttachPdf: true })
            // The bon starts the supplier's délai clock (API lib/delai-fil.ts).
            invalidateAll()
          }}
        />
      )}

      {selectedId !== null && relanceFilMail && (
        <SendEmailDialog
          open
          onClose={() => setRelanceFilMail(null)}
          title={relanceFilMail.quoi === 'delai' ? 'Relancer la demande de délai' : relanceFilMail.quoi === 'retard' ? 'Relancer le délai dépassé' : detail?.documents?.derniereDemande ? 'Relancer les documents' : 'Demander les documents'}
          contextLabel={detail?.fournisseur_nom ?? undefined}
          queryKey={['commande-fil-relance-email', selectedId, relanceFilMail.quoi, relanceFilMail.t]}
          loadDefaults={() => apiFetch(`/commandes-fil/${selectedId}/relance/${relanceFilMail.quoi}/email-defaults?articles=${encodeURIComponent(relanceFilMail.articles)}`)}
          pdfUrl={`${API_URL}/commandes-fil/${selectedId}/pdf`}
          pdfAttachmentLabel={`commande-fournisseur-${selectedId}.pdf`}
          onSend={async (p) => {
            await postEmail(`${API_URL}/commandes-fil/${selectedId}/relance/${relanceFilMail.quoi}/email`, p, { includeAttachPdf: true })
            // Calm again until the next chase day, here and in the list.
            invalidateAll()
          }}
        />
      )}
    </>
  )
}

// ── Left Panel: List ───────────────────────────────────

// Liseré + reason of a card (mps_designer §41): neutral by default.
const URGENCE_CARD: Record<NiveauUrgence, { lisere: string; selected: string; hover: string; text: string }> = {
  rouge: {
    lisere: 'shadow-[inset_4px_0_0_0_rgb(239_68_68)]',
    selected: 'border-red-500 ring-1 ring-red-500',
    hover: 'border-border hover:border-red-500/50',
    text: 'text-red-600',
  },
}

const URGENCE_PILLS: Array<{ niveau: NiveauUrgence; title: string; on: string; off: string }> = [
  {
    niveau: 'rouge',
    title: 'Commandes avec quelque chose à faire maintenant (délai ou documents à relancer, répartition à vérifier)',
    on: 'bg-red-500 text-white border-red-500 shadow-sm',
    off: 'bg-red-500/10 text-red-700 border-red-500/30 hover:bg-red-500/20',
  },
]

// Stage tags of the search bar (SmartSearchInput, like Clients › Commandes):
// one per stage / missing document, drawn as the card's own pills.
function EtapeTagPill({ tone, icon: Icon, children }: {
  tone: 'primary' | 'amber' | 'success'
  icon: React.ElementType
  children: React.ReactNode
}) {
  return (
    <span className={cn(
      'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium text-white whitespace-nowrap',
      tone === 'primary' && 'bg-primary border-primary',
      tone === 'amber' && 'bg-amber-500 border-amber-500',
      tone === 'success' && 'bg-success border-success',
    )}>
      <Icon className="h-3 w-3" />{children}
    </span>
  )
}

function etapeTags(rows: CommandeListRow[]): SearchTagDef<CommandeListRow>[] {
  const etape = (r: CommandeListRow): EtapeCommande => r.cycle?.etape ?? (r.etat === 1 ? 'terminee' : 'en_cours')
  const defs: Array<{ key: string; label: string; tone: 'primary' | 'amber' | 'success'; icon: React.ElementType; predicate: (r: CommandeListRow) => boolean }> = [
    { key: 'etape:en_cours', label: 'Fil attendu', tone: 'primary', icon: Clock, predicate: (r) => etape(r) === 'en_cours' },
    { key: 'attente:arbitrage', label: 'Attente répartition', tone: 'amber', icon: Scale, predicate: (r) => !!r.cycle?.manques.includes('arbitrage') },
    { key: 'attente:doc', label: 'Attente doc', tone: 'amber', icon: Hourglass, predicate: (r) => !!r.cycle?.attentes.some(estDoc) },
    { key: 'etape:terminee', label: 'Terminée', tone: 'success', icon: CheckCircle2, predicate: (r) => etape(r) === 'terminee' },
  ]
  return defs.map((d) => ({
    key: d.key,
    label: d.label,
    renderPill: (trailing) => <EtapeTagPill tone={d.tone} icon={d.icon}>{d.label}{trailing}</EtapeTagPill>,
    count: rows.filter(d.predicate).length,
    predicate: d.predicate,
  }))
}

function CommandeList({
  rows, isLoading, isError, error,
  selectedId, onSelect,
  searchQuery, onSearchChange,
  statusFilter, onStatusFilterChange,
  tags, activeTags, onActiveTagsChange,
  urgenceCounts, urgenceOn, onToggleUrgence,
  onNew, isEditing,
}: {
  rows: CommandeListRow[]
  isLoading: boolean
  isError: boolean
  error: Error | null
  selectedId: number | null
  onSelect: (id: number) => void
  searchQuery: string
  onSearchChange: (q: string) => void
  statusFilter: StatusFilter
  onStatusFilterChange: (s: StatusFilter) => void
  tags: SearchTagDef<CommandeListRow>[]
  activeTags: string[]
  onActiveTagsChange: (keys: string[]) => void
  /** Loaded commandes per urgence level — the counters right of the search (0 hides one). */
  urgenceCounts: Record<NiveauUrgence, number>
  urgenceOn: Record<NiveauUrgence, boolean>
  onToggleUrgence: (n: NiveauUrgence) => void
  onNew: () => void
  isEditing: boolean
}) {
  return (
    <div className="flex flex-col h-full rounded-lg border shadow-sm bg-zinc-100/80">
      {/* Search + filter header */}
      <div className="p-3 border-b rounded-t-lg bg-zinc-200/50 space-y-2">
        <div className="flex items-center gap-2">
          <SmartSearchInput<never, CommandeListRow>
            className="flex-1 min-w-0"
            value={searchQuery}
            onValueChange={onSearchChange}
            tags={tags}
            activeTags={activeTags}
            onActiveTagsChange={onActiveTagsChange}
            placeholder="Rechercher (n°, fournisseur...)"
            chipPlaceholder="Rechercher…"
          />
          {URGENCE_PILLS.map((p) => urgenceCounts[p.niveau] > 0 && (
            <button
              key={p.niveau}
              type="button"
              onClick={() => onToggleUrgence(p.niveau)}
              aria-pressed={urgenceOn[p.niveau]}
              title={p.title}
              className={cn(
                'h-7 min-w-[1.75rem] px-1.5 inline-flex items-center justify-center rounded-md text-xs font-semibold tabular-nums border transition-colors flex-shrink-0',
                urgenceOn[p.niveau] ? p.on : p.off,
              )}
            >
              {urgenceCounts[p.niveau]}
            </button>
          ))}
        </div>
        <div className="flex gap-1">
          {([
            { key: 'en_cours', label: 'En cours', title: 'Commandes pas encore terminées : fil attendu, ou reçu en attente d’un document' },
            { key: 'attente', label: 'En attente', title: 'Fil reçu, il manque un certificat GOTS ou une facture' },
            { key: 'terminee', label: 'Terminées', title: undefined },
            { key: 'all', label: 'Toutes', title: undefined },
          ] as const).map((opt) => (
            <button
              key={opt.key}
              onClick={() => onStatusFilterChange(opt.key)}
              title={opt.title}
              className={cn(
                'flex-1 px-2 py-1 text-xs rounded-md transition-colors whitespace-nowrap',
                statusFilter === opt.key
                  ? 'bg-accent text-accent-foreground shadow-sm font-medium'
                  : 'text-muted-foreground hover:bg-accent/10'
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable list body */}
      <div className="flex-1 overflow-auto p-3 space-y-2 scrollbar-transparent">
        {isLoading ? (
          <div className="flex items-center justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>
        ) : isError ? (
          <div className="flex flex-col items-center justify-center py-8 text-destructive">
            <AlertCircle className="h-6 w-6 mb-2" />
            <p className="text-sm">{error?.message || 'Erreur'}</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
            <ShoppingCart className="h-12 w-12 mb-3 opacity-50" />
            <p className="text-sm">Aucune commande</p>
          </div>
        ) : rows.map((row) => {
          const isSelected = selectedId === row.IDcommande_fil
          // Neutral by default (mps_designer §41): the liseré says there is
          // something to do now (API urgenceCommandeFil, red only).
          const u = row.urgence ? URGENCE_CARD[row.urgence.niveau] : null
          return (
            <div
              key={row.IDcommande_fil}
              onClick={() => onSelect(row.IDcommande_fil)}
              className={cn(
                'p-3 border rounded-lg cursor-pointer transition-all bg-white',
                isSelected
                  ? (u?.selected ?? 'border-zinc-400 ring-1 ring-zinc-400')
                  : (u?.hover ?? 'border-border hover:border-zinc-400/60'),
                u?.lisere,
              )}
            >
              <div className="flex items-center gap-2">
                <ShoppingCart className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                <span className="font-medium text-sm whitespace-nowrap">N° {row.IDcommande_fil}</span>
                <CommandeEtapeBadge cycle={row.cycle} etat={row.etat} className="ml-auto whitespace-nowrap flex-shrink-0" />
              </div>
              <p className="text-xs text-muted-foreground mt-1 truncate">{row.fournisseur_nom || '—'}</p>
              {row.urgence && u && (
                <p className={cn('text-[11px] font-medium mt-1 truncate', u.text)} title={row.urgence.raison}>
                  {row.urgence.raison}
                </p>
              )}
              <div className="flex items-center gap-2 mt-1 text-[11px] text-muted-foreground">
                {row.date_commande && <span>{formatHfsqlDate(row.date_commande)}</span>}
                {row.total_kg > 0 && (
                  <span className="ml-auto px-1.5 py-0.5 rounded bg-zinc-200/80 tabular-nums">
                    {fmtNum(row.total_kg)} kg
                  </span>
                )}
                {row.total_eur > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-accent/10 font-medium text-foreground tabular-nums">
                    {fmtNum(row.total_eur)} €
                  </span>
                )}
                {row.urgente && <UrgenceIcon className="h-4 w-4" title="Urgence demandée au fournisseur" />}
              </div>
            </div>
          )
        })}
      </div>

      {/* Footer with count + Nouvelle button */}
      <div className="p-3 border-t text-xs text-muted-foreground flex items-center justify-between rounded-b-lg bg-zinc-200/50">
        <span>{rows.length} commande{rows.length !== 1 ? 's' : ''}</span>
        {!isEditing && (
          <Button size="sm" variant="ghost" onClick={onNew} className="text-accent hover:text-accent hover:bg-accent/10">
            <Plus className="h-3.5 w-3.5 mr-1" />Nouvelle
          </Button>
        )}
      </div>
    </div>
  )
}

// ── Center: Detail Header ──────────────────────────────

function DetailHeader({
  commande, isLoading, isEditing,
  onStartEdit, onCancelEdit, onSave, isSaving,
  onDelete, onPrintClick, mails,
}: {
  commande: CommandeDetail | null
  isLoading: boolean
  isEditing: boolean
  onStartEdit: () => void
  onCancelEdit: () => void
  onSave: () => void
  isSaving: boolean
  onDelete: () => void
  onPrintClick: () => void
  /** Every mail the order can send now, from the one mail button (mailsCommandeFil). */
  mails: MailChoix[]
}) {
  if (!commande && !isLoading) return null

  return (
    <div className="flex-shrink-0 pt-0.5">
      <div className="flex items-center gap-3">
        <div className={cn('h-11 w-11 rounded-lg flex items-center justify-center', isEditing ? 'bg-accent/15' : 'icon-box-gold')}>
          <ShoppingCart className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          {isLoading ? (
            <div className="h-8 w-48 bg-muted animate-pulse rounded" />
          ) : (
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-heading font-bold tracking-tight truncate">
                N° {commande?.IDcommande_fil}
                <span className="text-muted-foreground font-normal"> · {commande?.fournisseur_nom || '—'}</span>
              </h1>
              <div className="flex items-center gap-2 flex-shrink-0">
                {commande?.date_commande && (
                  <Badge variant="secondary" className="text-xs">{formatHfsqlDate(commande.date_commande)}</Badge>
                )}
                {isEditing && (
                  <Badge className="bg-accent text-accent-foreground gap-1 shadow-sm">
                    <Pencil className="h-3 w-3" />Mode edition
                  </Badge>
                )}
              </div>
            </div>
          )}
        </div>
        {!isLoading && commande && (
          <div className="flex items-center gap-2 flex-shrink-0">
            {isEditing ? (
              <>
                <Button variant="outline" size="icon" className="h-9 w-9 text-destructive hover:text-destructive" title="Supprimer" onClick={onDelete}>
                  <Trash2 className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="sm" onClick={onCancelEdit}>
                  <X className="h-3.5 w-3.5 mr-1.5" />Annuler
                </Button>
                <Button size="sm" onClick={onSave} disabled={isSaving}>
                  <Save className="h-3.5 w-3.5 mr-1.5" />
                  {isSaving ? 'Enregistrement...' : 'Enregistrer'}
                </Button>
              </>
            ) : (
              <>
                <RappelButton type="commande_fil" id={commande?.IDcommande_fil} titre={`Commande de fil N° ${commande?.IDcommande_fil ?? ''}`} />
                <Button variant="outline" size="icon" className="h-9 w-9" title="Imprimer" onClick={onPrintClick}>
                  <Printer className="h-4 w-4" />
                </Button>
                <MailMenuButton mails={mails} />
                <Button variant="gold" size="sm" onClick={onStartEdit}>
                  <Pencil className="h-3.5 w-3.5 mr-1.5" />Modifier
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      <div className={cn('h-1 w-24 mt-3 rounded-full', isEditing ? 'bg-accent' : 'bg-gradient-to-r from-accent via-accent to-accent/30')} />
    </div>
  )
}

// ── Center: Detail Main ────────────────────────────────

function DetailMain({
  commande, isLoading, hasSelection, isEditing, onMutationSuccess, onLinesDirtyChange, stockDrawerLineId, onOpenStockDrawer,
}: {
  commande: CommandeDetail | null
  isLoading: boolean
  hasSelection: boolean
  isEditing: boolean
  onMutationSuccess: () => void
  onLinesDirtyChange: (dirty: boolean) => void
  stockDrawerLineId: number | null
  onOpenStockDrawer: (lineId: number | null) => void
}) {
  if (!hasSelection) return (
    <div className="flex-1 flex items-center justify-center">
      <div className="text-center space-y-3">
        <div className="icon-box-gold h-16 w-16 mx-auto"><ShoppingCart className="h-8 w-8" /></div>
        <p className="text-muted-foreground text-sm">Sélectionnez une commande dans la liste</p>
      </div>
    </div>
  )
  if (isLoading) return <div className="flex-1 flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
  if (!commande) return null

  const totalKg = commande.lignes.reduce((s, l) => s + (l.quantite != null ? Number(l.quantite) : 0), 0)
  const totalEur = commande.lignes.reduce((s, l) => s + (l.quantite != null && l.prix_unitaire != null ? Number(l.quantite) * Number(l.prix_unitaire) : 0), 0)

  return (
    <LignesSection
      commande={commande}
      isEditing={isEditing}
      totalKg={totalKg}
      totalEur={totalEur}
      onMutationSuccess={onMutationSuccess}
      onLinesDirtyChange={onLinesDirtyChange}
      stockDrawerLineId={stockDrawerLineId}
      onOpenStockDrawer={onOpenStockDrawer}
    />
  )
}

// ── Center: Lignes Section ─────────────────────────────

function LignesSection({
  commande, isEditing, totalKg, totalEur, onMutationSuccess, onLinesDirtyChange, stockDrawerLineId, onOpenStockDrawer,
}: {
  commande: CommandeDetail
  isEditing: boolean
  totalKg: number
  totalEur: number
  onMutationSuccess: () => void
  onLinesDirtyChange: (dirty: boolean) => void
  stockDrawerLineId: number | null
  onOpenStockDrawer: (lineId: number | null) => void
}) {
  // A line is added and edited in a dialog, like a client order line (Vincent 2026-11-16).
  const [lineDialogOpen, setLineDialogOpen] = useState(false)
  const [editingLine, setEditingLine] = useState<LigneCommande | null>(null)
  const [urgenceMail, setUrgenceMail] = useState<MailUrgence | null>(null)
  const [deleteLineConfirmId, setDeleteLineConfirmId] = useState<number | null>(null)
  // « Marquer livrée » on a line client lines still wait for yarn on: the same pause as the order's close.
  const [closeLineId, setCloseLineId] = useState<number | null>(null)

  // Lines are locked when the commande is terminée. Header edits remain
  // allowed; to modify lines the user must reopen the commande via the
  // sidebar status pill. Server enforces this too — UI just hides the
  // affordances. See commandes-fil.ts §refuseIfTerminee.
  const linesLocked = commande.etat === 1

  // Close line forms when editing is turned off globally, or when the
  // commande gets auto-closed mid-edit (e.g. user toggled the last line
  // to terminé and the server flipped commande.etat).
  useEffect(() => {
    if (!isEditing || linesLocked) {
      setLineDialogOpen(false)
      setEditingLine(null)
    }
  }, [isEditing, linesLocked])

  // Surface sub-form dirty state to the page so the unsaved-changes guard
  // can catch navigation while a line form is open.
  useEffect(() => {
    onLinesDirtyChange(lineDialogOpen)
  }, [lineDialogOpen, onLinesDirtyChange])

  const { data: refLookup } = useQuery<RefFilLookup[]>({
    queryKey: ['commande-fil-refs', commande.IDfournisseur],
    queryFn: () => apiFetch(`/commandes-fil/lookups/refs-fil?fournisseur=${commande.IDfournisseur}`),
    enabled: isEditing && !!commande.IDfournisseur,
  })

  // Group lookup refs by IDref_fil (one entry per ref, with an array of coloris)
  const refsGrouped = useMemo(() => {
    if (!refLookup) return []
    const map = new Map<number, { IDref_fil: number; reference: string; bio: boolean; coloris: { IDcolori_fil: number; reference: string }[] }>()
    for (const r of refLookup) {
      if (!map.has(r.IDref_fil)) {
        map.set(r.IDref_fil, {
          IDref_fil: r.IDref_fil,
          reference: r.ref_fil_reference ?? '—',
          bio: !!r.bio,
          coloris: [],
        })
      }
      map.get(r.IDref_fil)!.coloris.push({
        IDcolori_fil: r.IDcolori_fil,
        reference: r.colori_reference ?? '—',
      })
    }
    return Array.from(map.values())
  }, [refLookup])

  const deleteLineMut = useMutation({
    mutationFn: (lineId: number) => apiFetch(`/commandes-fil/lignes/${lineId}`, { method: 'DELETE' }),
    onSuccess: onMutationSuccess,
  })

  const toggleLineEtatMut = useMutation({
    mutationFn: ({ lineId, etat }: { lineId: number; etat: number }) =>
      apiFetch(`/commandes-fil/lignes/${lineId}`, {
        method: 'PUT',
        body: JSON.stringify({ etat }),
      }),
    onSuccess: onMutationSuccess,
  })

  const startAddLine = () => { setEditingLine(null); setLineDialogOpen(true) }
  const startEditLine = (l: LigneCommande) => { setEditingLine(l); setLineDialogOpen(true) }
  const closeLineDialog = () => { setLineDialogOpen(false); setEditingLine(null) }

  const drawerOpen = stockDrawerLineId !== null && !isEditing
  const drawerLigne = drawerOpen
    ? commande.lignes.find((l) => l.IDref_fil_commande === stockDrawerLineId) ?? null
    : null

  return (
    <>
    <div className="flex-1 min-h-0 flex flex-col">
      <div
        className={cn(
          'overflow-auto space-y-2 p-1 scrollbar-transparent',
          drawerOpen ? 'flex-shrink-0 max-h-[40%]' : 'flex-1 min-h-0'
        )}
      >
        {commande.lignes.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
            <BobineIcon className="h-12 w-12 mb-3 opacity-40" />
            <p className="text-sm">Aucune ligne</p>
            {isEditing && !linesLocked && (
              <Button variant="outline" size="sm" className="mt-3" onClick={startAddLine}>
                <Plus className="h-3.5 w-3.5 mr-1.5" />Ajouter une ligne
              </Button>
            )}
          </div>
        ) : (
          commande.lignes.map((l) => {
            return (
              <LineCard
                key={l.IDref_fil_commande}
                line={l}
                isEditing={isEditing}
                linesLocked={linesLocked}
                isStockDrawerOpen={stockDrawerLineId === l.IDref_fil_commande}
                onEdit={() => startEditLine(l)}
                onDelete={() => setDeleteLineConfirmId(l.IDref_fil_commande)}
                aRecevoirKg={l.etat === 1 ? 0 : kgAReceptionner(commande.reservations, [l.IDref_fil_commande])}
                onToggleEtat={() => {
                  if (l.etat !== 1 && kgAReceptionner(commande.reservations, [l.IDref_fil_commande]) > 0.05) setCloseLineId(l.IDref_fil_commande)
                  else toggleLineEtatMut.mutate({ lineId: l.IDref_fil_commande, etat: l.etat === 1 ? 0 : 1 })
                }}
                onOpenStockDrawer={onOpenStockDrawer}
              />
            )
          })
        )}

        {isEditing && !linesLocked && commande.lignes.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={startAddLine}
            className="w-full text-muted-foreground hover:text-accent hover:bg-accent/5 border border-dashed border-border/60 hover:border-accent/40"
          >
            <Plus className="h-3.5 w-3.5 mr-1.5" />Ajouter une ligne
          </Button>
        )}
      </div>

      {/* In-screen stock linkage drawer — grows into the center panel below the lines list */}
      {drawerOpen && drawerLigne && (
        <div className="flex-1 min-h-0 flex flex-col mt-3 rounded-lg border border-border/60 overflow-hidden bg-zinc-50/80 animate-in slide-in-from-bottom-4 fade-in-0 duration-200">
          <StockLinkDrawer
            commandeId={commande.IDcommande_fil}
            ligne={drawerLigne}
            reservations={commande.reservations ?? []}
            onClose={() => onOpenStockDrawer(null)}
            onSuccess={onMutationSuccess}
          />
        </div>
      )}

      {/* Totals footer pinned at bottom */}
      {commande.lignes.length > 0 && (
        <div className="flex-shrink-0 mt-3 pt-3 border-t border-border/60 flex items-center justify-between text-sm font-medium">
          <span className="text-muted-foreground text-xs uppercase tracking-wide">
            Total · {commande.lignes.length} ligne{commande.lignes.length > 1 ? 's' : ''}
          </span>
          <div className="flex items-center gap-4 tabular-nums">
            <span>{fmtNum(totalKg, 1)} kg</span>
            <span className="text-accent text-base">{fmtNum(totalEur, 2)} €</span>
          </div>
        </div>
      )}
    </div>

    <LineFormDialog
      open={lineDialogOpen}
      commande={commande}
      line={editingLine}
      refsGrouped={refsGrouped}
      onClose={closeLineDialog}
      onSuccess={(mail) => { closeLineDialog(); onMutationSuccess(); if (mail) setUrgenceMail(mail) }}
    />
    {/* The mail that tells the supplier of an urgency asked or given up (closed unsent = told by phone). */}
    <UrgenceMail
      famille="fil" commandeId={commande.IDcommande_fil} mail={urgenceMail}
      contextLabel={commande.fournisseur_nom ?? undefined} onClose={() => setUrgenceMail(null)}
      onSent={onMutationSuccess}
    />
    <ClotureReceptionDialog
      open={closeLineId !== null}
      titre="Marquer la ligne livrée"
      reservations={(commande.reservations ?? []).filter((r) => r.etat === 'commande' && r.idref_fil_commande === closeLineId)}
      isPending={toggleLineEtatMut.isPending}
      onCancel={() => setCloseLineId(null)}
      onConfirm={() => {
        if (closeLineId !== null) toggleLineEtatMut.mutate({ lineId: closeLineId, etat: 1 }, { onSuccess: () => setCloseLineId(null) })
      }}
    />
    <ConfirmDialog
      open={deleteLineConfirmId !== null}
      title="Supprimer la ligne"
      description="Cette ligne de commande sera supprimée définitivement."
      confirmLabel="Supprimer"
      isPending={deleteLineMut.isPending}
      onCancel={() => setDeleteLineConfirmId(null)}
      onConfirm={() => {
        if (deleteLineConfirmId !== null) {
          deleteLineMut.mutate(deleteLineConfirmId, {
            onSuccess: () => setDeleteLineConfirmId(null),
          })
        }
      }}
    />
    </>
  )
}

function LineCard({
  line, isEditing, linesLocked, isStockDrawerOpen, aRecevoirKg, onEdit, onDelete, onToggleEtat, onOpenStockDrawer,
}: {
  line: LigneCommande
  /** kg client lines still wait for on this line (0 once received) */
  aRecevoirKg: number
  isEditing: boolean
  linesLocked: boolean
  isStockDrawerOpen: boolean
  onEdit: () => void
  onDelete: () => void
  onToggleEtat: () => void
  onOpenStockDrawer: (lineId: number | null) => void
}) {
  const { border, iconBg, iconColor } = etatColors(line.etat)
  const qty = Number(line.quantite) || 0
  const prix = Number(line.prix_unitaire) || 0
  const lineTotal = qty * prix
  const nbLotsLies = line.nb_lots_lies ?? 0
  const totalKgLie = line.total_kg_lie ?? 0
  const livree = line.etat === 1
  const recuPct = qty > 0 ? Math.min(100, (totalKgLie / qty) * 100) : 0
  const clickable = !isEditing

  // The delivery date, pinned right of the figures under the pill like a client line's « Prête le »
  // (Vincent 2026-12-01): the supplier's engagement, its delay once pushed back, every report in the hover.
  // Asked of the supplier « en urgence » (mps_designer §47): the siren beside the date, what was asked
  // and when the answer is due in the date's hover (Vincent 2026-12-01). Red only when the answer is overdue.
  const urgence = line.urgence && !livree ? line.urgence : null
  const sirene = urgence ? (
    <UrgenceIcon className={cn('h-3.5 w-3.5', urgence.etat === 'a_relancer' && 'text-red-600')} />
  ) : null
  const delaiCoin: React.ReactNode = line.date_livraison ? (() => {
    const lineUrgency = deliveryUrgency(line.date_livraison, line.etat)
    const retard = livree ? 0 : (line.retard_delai ?? 0)
    const depasse = lineUrgency === 'late' ? joursDepasses(line.date_livraison) : 0
    return (
      <Tooltip side="top" content={
        <DelaiFilDetail date={line.date_livraison} engagement={line.date_delai ?? ''} retard={retard}
          depasse={depasse} livree={livree} reports={line.reports_delai ?? []} urgence={urgence} />
      }>
        <div>
          <LineStat
            label="Livraison"
            value={
              <span className="inline-flex items-center gap-1.5">
                {sirene}
                <span className={cn(SOULIGNE_INFO, lineUrgency === 'late' ? 'text-red-600' : undefined)}>
                  {formatHfsqlDate(line.date_livraison)}
                </span>
              </span>
            }
          />
          {(depasse >= 1 || retard > 0) && (
            <p className="mt-0.5 flex items-center justify-end gap-1.5 text-[11px] whitespace-nowrap font-medium text-red-600">
              {depasse >= 1 && <span>Dépassé de {depasse} jour{depasse > 1 ? 's' : ''} : relancer</span>}
              {retard > 0 && line.date_delai && (
                <span title={`Engagement initial : ${formatHfsqlDate(line.date_delai)}`}>
                  {depasse >= 1
                    ? <><span className="text-muted-foreground font-normal">· </span>retard {retard} j</>
                    : `Retard ${retard} j sur l’engagement du ${formatHfsqlDate(line.date_delai)}`}
                </span>
              )}
            </p>
          )}
        </div>
      </Tooltip>
    )
  })() : urgence ? (
    // No date yet: the siren alone, its hover says what was asked.
    <Tooltip side="top" content={<UrgenceFilDetail urgence={urgence} />}>
      <div>
        <LineStat label="Livraison" value={<span className="inline-flex items-center gap-1.5">{sirene}<span className={SOULIGNE_INFO}>—</span></span>} />
      </div>
    </Tooltip>
  ) : null

  return (
    <div
      className={cn(
        'group rounded-lg border-l-4 border border-border/60 bg-zinc-100/80 p-3.5',
        border,
        clickable && 'cursor-pointer hover:bg-zinc-100 hover:border-accent/40 transition-colors',
        isStockDrawerOpen && 'ring-1 ring-accent bg-accent/[0.06] border-accent/50'
      )}
      onClick={clickable ? () => onOpenStockDrawer(isStockDrawerOpen ? null : line.IDref_fil_commande) : undefined}
    >
      {/* Top row: icon, « REF - coloris », délai in the corner — the client and sous-traitant line
          cards' header, so the three order screens read alike (Vincent 2026-12-01). */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 min-w-0">
          <div title="Fil" className={cn('h-10 w-10 rounded-lg flex items-center justify-center flex-shrink-0', iconBg)}>
            <BobineIcon className={cn('h-[22px] w-[22px]', iconColor)} />
          </div>
          <div className="min-w-0 flex items-center gap-2">
            <p className="text-base font-semibold truncate">
              {line.ref_fil || '—'}
              {line.colori_reference ? <span className="font-normal text-muted-foreground"> - {line.colori_reference}</span> : null}
            </p>
            {!!line.ref_fil_bio && (
              <Badge className="bg-green-500/10 text-green-700 text-[10px] py-0 px-1.5 gap-0.5 flex-shrink-0">
                <Leaf className="h-2.5 w-2.5" />Bio
              </Badge>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {!!line.arbitrage?.a_arbitrer && (
            <Badge variant="outline" className="text-[10px] py-0 px-1.5 gap-0.5 border-amber-500/40 bg-amber-500/10 text-amber-800"
              title="Reçu en partie : la répartition entre les commandes client est à vérifier (onglet Réservations)">
              <Scale className="h-2.5 w-2.5" />Répartition à vérifier
            </Badge>
          )}
          <CommandeEtatBadge etat={line.etat} />
          {isEditing && !linesLocked && (
            <div className="flex gap-0.5">
              <Button
                variant="ghost" size="icon" className="h-6 w-6"
                onClick={(e) => { e.stopPropagation(); onToggleEtat() }}
                title={livree ? 'Marquer en cours' : 'Marquer livrée'}
              >
                {livree ? <Clock className="h-3 w-3" /> : <CheckCircle2 className="h-3 w-3" />}
              </Button>
              <Button variant="ghost" size="icon" className="h-6 w-6" onClick={(e) => { e.stopPropagation(); onEdit() }}>
                <Pencil className="h-3 w-3" />
              </Button>
              <Button variant="ghost" size="icon" className="h-6 w-6 text-destructive hover:text-destructive" onClick={(e) => { e.stopPropagation(); onDelete() }}>
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Stat row: Commandé · Reçu · Réservé à recevoir · Prix u. · Montant — the client and
          sous-traitant line cards' vocabulary (components/commandes/LineStat). */}
      <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-1.5">
        <LineStat label="Commandé" value={qty > 0 ? `${fmtNum(qty, 1)} kg` : '—'} />
        {totalKgLie > 0 && (
          <LineStat
            label="Reçu"
            value={
              <span className="inline-flex items-baseline gap-1.5">
                {fmtNum(totalKgLie, 1)} kg
                <span className="font-normal text-muted-foreground">· {nbLotsLies} lot{nbLotsLies > 1 ? 's' : ''}</span>
              </span>
            }
          />
        )}
        {aRecevoirKg > 0.05 && (
          <LineStat
            label="Réservé à recevoir"
            value={`${fmtNum(aRecevoirKg, 1)} kg`}
            title="Fil réservé pour des lignes de commande client, encore à recevoir sur cette ligne"
          />
        )}
        {prix > 0 && <LineStat label="Prix u." value={`${fmtNum(prix, 2)} €/Kg`} />}
        {lineTotal > 0 && <LineStat label="Montant" value={`${fmtNum(lineTotal, 2)} €`} />}
        {delaiCoin && <div className="ml-auto text-right">{delaiCoin}</div>}
      </div>

      {/* Progress gauge, like the client and sous-traitant lines': what came in against the order. */}
      {qty > 0 && (
        <div className="mt-2.5 flex items-center gap-2">
          <div className="h-1.5 flex-1 rounded-full bg-zinc-200 overflow-hidden">
            <div
              className={cn('h-full rounded-full transition-all', recuPct >= 99.9 || livree ? 'bg-green-500' : 'bg-accent')}
              style={{ width: `${livree ? 100 : recuPct}%` }}
            />
          </div>
          <span className="text-xs text-muted-foreground tabular-nums flex-shrink-0">
            Reçu {fmtNum(totalKgLie, 1)} / {fmtNum(qty, 1)} kg
          </span>
        </div>
      )}
    </div>
  )
}

// ── Stock linkage drawer ───────────────────────────────

function StockLinkDrawer({
  commandeId, ligne, reservations, onClose, onSuccess,
}: {
  commandeId: number
  ligne: LigneCommande
  /** the order's reservations: a linked lot shows what client lines hold on it */
  reservations: ReservationCommande[]
  onClose: () => void
  onSuccess: () => void
}) {
  const queryClient = useQueryClient()
  const queryKey = ['commande-fil-stock', commandeId, ligne.IDref_fil_commande]

  const { data, isLoading, isError } = useQuery<LineStockPayload>({
    queryKey,
    queryFn: () => apiFetch(`/commandes-fil/${commandeId}/lignes/${ligne.IDref_fil_commande}/stock`),
  })

  const linkMut = useMutation({
    mutationFn: (stockId: number) => apiFetch(
      `/commandes-fil/${commandeId}/lignes/${ligne.IDref_fil_commande}/stock/${stockId}`,
      { method: 'PUT' }
    ),
    onSuccess: (payload: LineStockPayload) => {
      queryClient.setQueryData(queryKey, payload)
      onSuccess()
    },
  })

  const unlinkMut = useMutation({
    mutationFn: (stockId: number) => apiFetch(
      `/commandes-fil/${commandeId}/lignes/${ligne.IDref_fil_commande}/stock/${stockId}`,
      { method: 'DELETE' }
    ),
    onSuccess: (payload: LineStockPayload) => {
      queryClient.setQueryData(queryKey, payload)
      onSuccess()
    },
  })

  const linked = data?.linked ?? []
  const available = data?.available ?? []
  // Two contents (Vincent 2026-10-30): the line's lots, and for whom its yarn is held (§31.4 tab strip).
  const [onglet, setOnglet] = useState<'lots' | 'reservations'>('lots')
  const resasLigne = reservations.filter((r) => r.idref_fil_commande === ligne.IDref_fil_commande)
  const onglets = [
    { key: 'lots' as const, label: 'Lots', icon: Package },
    { key: 'reservations' as const, label: 'Réservations', icon: ClipboardList },
  ]

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden bg-zinc-100/80">
      <div className="flex-shrink-0 flex items-center border-b bg-zinc-200/50 p-1 gap-1">
        {onglets.map((t) => {
          const Icon = t.icon
          const active = onglet === t.key
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setOnglet(t.key)}
              className={cn(
                'flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer',
                active ? 'bg-accent text-accent-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent/10',
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          )
        })}
        <div className="ml-auto flex items-center pr-1">
          <Button variant="ghost" size="icon" onClick={onClose} className="h-7 w-7" title="Fermer">
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {onglet === 'reservations' ? (
        <div className="flex-1 overflow-y-auto p-3 scrollbar-transparent">
          <ReservationsLigne ligne={ligne} reservations={resasLigne} onChanged={onSuccess} />
        </div>
      ) : (
      <div className="flex-1 overflow-y-auto p-3 space-y-4 scrollbar-transparent">
        {isLoading && (
          <div className="space-y-2">
            {[1, 2, 3].map((i) => <div key={i} className="h-14 bg-muted animate-pulse rounded-lg" />)}
          </div>
        )}
        {isError && (
          <div className="flex flex-col items-center justify-center py-6 text-destructive">
            <AlertCircle className="h-6 w-6 mb-2" />
            <p className="text-sm">Erreur de chargement</p>
          </div>
        )}
        {!isLoading && !isError && linked.length === 0 && available.length === 0 && (
          <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
            <Package className="h-8 w-8 mb-2 opacity-50" />
            <p className="text-sm font-medium">Aucun lot en stock</p>
            <p className="text-xs mt-1">Aucun lot de fil correspondant à cette ligne n'est encore entré en stock.</p>
          </div>
        )}

        {linked.length > 0 && (
          <section>
            <h3 className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold mb-1.5">
              Lots liés ({linked.length})
            </h3>
            <div className="space-y-1.5">
              {linked.map((lot) => (
                <StockLotRow
                  key={lot.IDstock_fil}
                  lot={lot}
                  reservations={reservations.filter((r) => r.idstock_fil === lot.IDstock_fil)}
                  action="unlink"
                  onAction={() => unlinkMut.mutate(lot.IDstock_fil)}
                  isBusy={unlinkMut.isPending && unlinkMut.variables === lot.IDstock_fil}
                />
              ))}
            </div>
          </section>
        )}

        {available.length > 0 && (
          <section>
            <h3 className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold mb-1.5">
              Lots disponibles ({available.length})
            </h3>
            <div className="space-y-1.5">
              {available.map((lot) => (
                <StockLotRow
                  key={lot.IDstock_fil}
                  lot={lot}
                  action="link"
                  onAction={() => linkMut.mutate(lot.IDstock_fil)}
                  isBusy={linkMut.isPending && linkMut.variables === lot.IDstock_fil}
                />
              ))}
            </div>
          </section>
        )}

        {!isLoading && !isError && linked.length > 0 && available.length === 0 && (
          <p className="text-xs text-muted-foreground italic text-center">
            Aucun lot supplémentaire disponible pour ce fournisseur.
          </p>
        )}
      </div>
      )}
    </div>
  )
}

function StockLotRow({
  lot, reservations = [], action, onAction, isBusy,
}: {
  lot: StockLotLite
  /** client lines holding yarn on this lot: shown before anyone dissociates it */
  reservations?: ReservationCommande[]
  action: 'link' | 'unlink'
  onAction: () => void
  isBusy: boolean
}) {
  const stockKg = Number(lot.stock) || 0
  const initialKg = Number(lot.stock_initial) || 0
  return (
    <div className="rounded-lg border border-border/60 bg-card shadow-sm p-3 flex items-center gap-3">
      <div className="h-8 w-8 rounded-md bg-zinc-100 flex items-center justify-center flex-shrink-0">
        <BobineIcon className="h-4 w-4 text-muted-foreground" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-semibold truncate">Lot {lot.lot || '—'}</span>
          {lot.lot_frs && (
            <span className="text-xs text-muted-foreground truncate">· frs: {lot.lot_frs}</span>
          )}
          {!!lot.bio && (
            <Badge className="bg-green-500/10 text-green-700 text-[10px] py-0 px-1.5 gap-0.5">
              <Leaf className="h-2.5 w-2.5" />Bio
            </Badge>
          )}
          {!!lot.termine && (
            <Badge variant="secondary" className="text-[10px] py-0 px-1.5">Terminé</Badge>
          )}
        </div>
        <div className="flex items-center gap-3 mt-1 text-[11px] text-muted-foreground tabular-nums">
          <span className="font-medium text-foreground">{fmtNum(stockKg, 1)} kg</span>
          {initialKg > 0 && initialKg !== stockKg && (
            <span>/ {fmtNum(initialKg, 1)} kg initial</span>
          )}
          {lot.emplacement && (
            <span className="flex items-center gap-0.5"><MapPin className="h-2.5 w-2.5" />{lot.emplacement}</span>
          )}
          {lot.date_entree && (
            <span>entré {formatHfsqlDate(lot.date_entree)}</span>
          )}
        </div>
        {reservations.length > 0 && (
          <p className="mt-1 text-[11px] text-muted-foreground truncate">
            <span className="font-medium text-foreground tabular-nums">{fmtNum(reservations.reduce((t, r) => t + r.kg, 0), 1)} kg réservés</span>
            {' : '}{commandesClientes(reservations)}
          </p>
        )}
      </div>
      <Button
        size="sm"
        variant={action === 'link' ? 'default' : 'outline'}
        onClick={onAction}
        disabled={isBusy}
        className="flex-shrink-0"
      >
        {isBusy ? (
          <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
        ) : action === 'link' ? (
          <Link2 className="h-3.5 w-3.5 mr-1.5" />
        ) : (
          <Unlink className="h-3.5 w-3.5 mr-1.5" />
        )}
        {action === 'link' ? 'Lier' : 'Dissocier'}
      </Button>
    </div>
  )
}

/** Every e-mail a yarn order can send now, from its ONE header mail button (mps_designer §42): the bon
 *  de commande, always; « Relancer la demande de délai » while a line still to receive has no date;
 *  « Relancer le délai dépassé » once the earliest date has passed with the yarn not in (every working
 *  day until a new date comes); « Relancer la demande d'urgence » for each line whose urgency awaits the
 *  supplier's answer. Red = the chase day has come (the API's step, API lib/delai-fil.ts) — sending the
 *  mail IS the relance. */
function mailsCommandeFil(commande: CommandeDetail, ouvrir: {
  bon: () => void
  relance: (quoi: 'delai' | 'retard' | 'docs', articles: string) => void
  urgence: (ligneId: number, article: string) => void
}): MailChoix[] {
  const mails: MailChoix[] = [{ key: 'bon', label: 'Envoyer le bon de commande', icon: FileText, onSelect: ouvrir.bon }]
  const article = (l: LigneCommande) => [l.ref_fil, l.colori_reference].filter(Boolean).join(' - ')
  const ouvertes = commande.lignes.filter((l) => l.etat !== 1)
  const etape = commande.etat === 1 ? null : commande.etape
  if (etape?.delai) {
    const sansDate = ouvertes.filter((l) => !l.date_livraison && !(l.urgence && l.urgence.etat !== 'repondue'))
    mails.push({
      key: 'relance_delai', label: 'Relancer la demande de délai', icon: BellRing,
      niveau: etape.delai.aRelancer ? 'rouge' : null,
      onSelect: () => ouvrir.relance('delai', [...new Set(sansDate.map(article))].join(', ')),
    })
  }
  if (etape?.livraison?.depassee) {
    const jour = etape.livraison.date.replace(/-/g, '')
    const enRetard = ouvertes.filter((l) => !!l.date_livraison && l.date_livraison.replace(/-/g, '').slice(0, 8) <= jour)
    mails.push({
      key: 'relance_retard', label: 'Relancer le délai dépassé', icon: BellRing,
      // Chased today: calm, the mail stays offered.
      niveau: etape.livraison.relanceeAujourdhui ? null : 'rouge',
      onSelect: () => ouvrir.relance('retard', [...new Set(enRetard.map(article))].join(', ')),
    })
  }
  // « Attente doc »: the GOTS certificates (and the invoice after 15 days) asked in one mail.
  const docs = commande.documents
  if (docs && (docs.certificats > 0 || docs.facture)) {
    mails.push({
      key: 'demande_docs', label: docs.derniereDemande ? 'Relancer les documents' : 'Demander les documents', icon: BellRing,
      niveau: docs.aDemander ? 'rouge' : null,
      onSelect: () => ouvrir.relance('docs', ''),
    })
  }
  const urgentes = commande.lignes.filter((l) => l.urgence && l.urgence.etat !== 'repondue')
  for (const l of urgentes) {
    const nom = article(l)
    mails.push({
      key: `relance_urgence_${l.IDref_fil_commande}`,
      label: `Relancer la demande d’urgence${urgentes.length > 1 ? ` · ${nom}` : ''}`,
      icon: BellRing,
      niveau: l.urgence?.etat === 'a_relancer' ? 'rouge' : null,
      onSelect: () => ouvrir.urgence(l.IDref_fil_commande, nom),
    })
  }
  return mails
}

const emptyLineForm = { IDref_fil: 0, IDcolori_fil: 0, quantite: '', prix_unitaire: '', date_livraison: '' }

/** Add / edit one yarn order line, in a dialog shaped like a client order line's (Clients › Commandes,
 *  Vincent 2026-11-16). The delivery date is the supplier's engagement (API lib/report-delai-fil.ts):
 *  the first one is frozen, pushing it later asks why and who it is due to; an earlier date is free. */
function LineFormDialog({
  open, commande, line, refsGrouped, onClose, onSuccess,
}: {
  open: boolean
  commande: CommandeDetail
  /** null = a new line */
  line: LigneCommande | null
  refsGrouped: { IDref_fil: number; reference: string; bio: boolean; coloris: { IDcolori_fil: number; reference: string }[] }[]
  onClose: () => void
  /** `mail`: an urgency was asked or given up — the mail that tells the supplier opens next */
  onSuccess: (mail?: MailUrgence | null) => void
}) {
  const isNew = line === null
  const [form, setForm] = useState(emptyLineForm)
  const [report, setReport] = useState<{ motif: string; imputable: ImputableFil | null }>({ motif: '', imputable: null })
  const [urgence, setUrgence] = useState<UrgenceSaisie>(URGENCE_VIDE)
  const [error, setError] = useState<string | null>(null)
  const finUrgence = useGesteUrgence(commande.IDcommande_fil, undefined, 'fil')

  useEffect(() => {
    if (!open) return
    setForm(line ? {
      IDref_fil: line.IDref_fil,
      IDcolori_fil: line.IDcolori_fil,
      quantite: line.quantite != null ? String(line.quantite) : '',
      prix_unitaire: line.prix_unitaire != null ? String(line.prix_unitaire) : '',
      date_livraison: hfsqlDateToInput(line.date_livraison),
    } : emptyLineForm)
    setReport({ motif: '', imputable: null })
    setUrgence(URGENCE_VIDE)
    setError(null)
  }, [open, line])

  const ymd = (v: string | null | undefined) => (v && /^\d{8}$/.test(v) ? v : '')
  const dateSaisie = ymd(inputDateToHfsql(form.date_livraison))
  const dateLigne = ymd(line?.date_livraison)
  const engagement = ymd(line?.date_delai)
  // What a new date is compared with: the line's date, else its engagement (a date cleared since).
  const reference = dateLigne || engagement
  // No engagement yet, or given today (a typo is still corrected): the date typed IS the engagement.
  const libre = isNew || !engagement || !!line?.delai_corrigeable
  const estReport = !libre && !!dateSaisie && !!reference && dateSaisie > reference
  const donneEngagement = libre && !!dateSaisie && dateSaisie !== dateLigne
  // « Passer en urgence » (API lib/urgence-fil.ts): on a line still to receive, while no urgency
  // awaits its answer. The date wished comes before the delivery date in the form.
  const urgenceEnAttente = !!line?.urgence && line.urgence.etat !== 'repondue'
  const urgenceOfferte = !isNew && line?.etat !== 1 && !urgenceEnAttente
  const dateFormIso = form.date_livraison || null
  const article = [line?.ref_fil, line?.colori_reference].filter(Boolean).join(' - ')
  const fournisseur = commande.fournisseur_nom?.trim() || 'le fournisseur'

  const saveMut = useMutation({
    mutationFn: async () => {
      const body = JSON.stringify({
        IDref_fil: form.IDref_fil,
        IDcolori_fil: form.IDcolori_fil,
        quantite: Number(form.quantite) || 0,
        prix_unitaire: Number(form.prix_unitaire) || 0,
        date_livraison: inputDateToHfsql(form.date_livraison),
        ...(estReport ? { report: { motif: report.motif.trim(), imputable: report.imputable } } : {}),
      })
      if (isNew) return apiFetch(`/commandes-fil/${commande.IDcommande_fil}/lignes`, { method: 'POST', body })
      await apiFetch(`/commandes-fil/lignes/${line!.IDref_fil_commande}`, { method: 'PUT', body })
      // The urgency is asked once the line is saved: its date wished is read against the date just written.
      if (urgenceOfferte && urgence.active) {
        await apiFetch(`/commandes-fil/${commande.IDcommande_fil}/lignes/${line!.IDref_fil_commande}/urgence`, {
          method: 'POST', body: JSON.stringify({ date_souhaitee: urgence.date }),
        })
      }
    },
    onSuccess: () => onSuccess(!isNew && urgenceOfferte && urgence.active
      ? { ligneId: line!.IDref_fil_commande, geste: 'demande', article, t: Date.now() }
      : null),
    onError: (e: unknown) => {
      setError((e as { body?: { message?: string } } | null)?.body?.message ?? (e instanceof Error ? e.message : 'Erreur'))
    },
  })

  const selectedRef = refsGrouped.find((r) => r.IDref_fil === form.IDref_fil)
  const coloris = selectedRef?.coloris ?? []
  const manque = form.IDref_fil === 0 ? 'Choisissez une référence'
    : form.IDcolori_fil === 0 ? 'Choisissez un coloris'
    : !(Number(form.quantite) > 0) ? 'Indiquez la quantité'
    : estReport && (!report.imputable || !report.motif.trim()) ? 'Indiquez pourquoi la livraison est repoussée et à qui c’est dû'
    : urgenceOfferte ? urgenceSaisieManque(urgence, dateFormIso)
    : null

  if (!open) return null

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-md" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BobineIcon className="h-5 w-5 text-accent" />
            {isNew ? 'Nouvelle ligne' : 'Modifier la ligne'}
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Référence</label>
            <SearchableCombobox<{ IDref_fil: number; reference: string; bio: boolean }>
              options={refsGrouped}
              value={form.IDref_fil}
              onChange={(id) => setForm({ ...form, IDref_fil: id, IDcolori_fil: 0 })}
              getId={(r) => r.IDref_fil}
              getPrimary={(r) => `${r.reference}${r.bio ? ' (Bio)' : ''}`}
              placeholder="Choisir une référence"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Coloris</label>
            <PopoverSelect
              options={coloris.map((c) => ({ id: c.IDcolori_fil, primary: c.reference }))}
              value={form.IDcolori_fil}
              onChange={(id) => setForm({ ...form, IDcolori_fil: id })}
              disabled={!form.IDref_fil}
              emptyLabel="— Choisir —"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <LabeledInput label="Quantité (kg)" type="number" value={form.quantite} onChange={(v) => setForm({ ...form, quantite: v })} />
            <LabeledInput label="Prix (€/kg)" type="number" value={form.prix_unitaire} onChange={(v) => setForm({ ...form, prix_unitaire: v })} />
          </div>
          <DelaiField
            label="Livraison"
            aide="La date de livraison donnée par le fournisseur : la première est son engagement"
            vide="Pas encore de date"
            value={form.date_livraison}
            engagement={libre ? null : engagement}
            onChange={(v) => setForm({ ...form, date_livraison: v })}
          />
          {/* The first date given is the engagement: said when it is being given. */}
          {donneEngagement && (
            <p className="flex items-start gap-1.5 text-xs font-medium text-amber-700">
              <Info className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
              Cette date est l’engagement du fournisseur : la repousser ensuite demandera un motif et comptera comme un retard.
            </p>
          )}
          {estReport && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-3 space-y-2">
              <p className="text-xs text-amber-800">
                La livraison du {formatHfsqlDate(reference)} était donnée : pourquoi est-elle repoussée, et à qui le report est-il dû ?
              </p>
              <div className="flex gap-1">
                {IMPUTABLES_FIL.map((i) => (
                  <button key={i.id} type="button" onClick={() => setReport({ ...report, imputable: i.id })}
                    className={cn('px-3 py-1 rounded-md text-xs font-medium border transition-colors',
                      report.imputable === i.id ? 'bg-accent text-accent-foreground border-accent' : 'bg-white border-input text-muted-foreground hover:text-foreground')}>
                    {i.label}
                  </button>
                ))}
              </div>
              <input value={report.motif} onChange={(e) => setReport({ ...report, motif: e.target.value })}
                placeholder="Motif du report (ex. : retard de filature, transport, commande modifiée…)"
                autoComplete="off"
                className="w-full h-8 px-2.5 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring" />
            </div>
          )}
          {/* Beside the date: the one way to ask the supplier for an earlier date (API lib/urgence-fil.ts). */}
          {urgenceOfferte && (
            <div className="rounded-lg border border-border/60 bg-card px-3 py-2.5">
              <UrgenceChoix
                value={urgence} onChange={setUrgence} disabled={saveMut.isPending}
                qui={fournisseur} libelle="Passer en urgence" avant={dateFormIso}
              />
            </div>
          )}
          {/* An urgency already on the line: said here, with the ways to end it. */}
          {line?.urgence && line.etat !== 1 && (
            <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
              <UrgenceIcon className="mt-0.5" />
              <span>
                {urgenceEnAttente ? 'Urgence demandée' : 'Déjà passée en urgence'} le {jjmmIso(line.urgence.demandeeLe)}
                {line.urgence.dateSouhaitee ? `, souhaitée pour le ${jjmmIso(line.urgence.dateSouhaitee)}` : ''}
                {urgenceEnAttente ? '.' : ' : le fournisseur a répondu.'}
                {' '}
                {/* The supplier cannot: its date stands, the urgency is over (no mail: it said so). */}
                {urgenceEnAttente && (
                  <>
                    <button
                      type="button" disabled={finUrgence.isPending}
                      onClick={() => finUrgence.mutate({ ligneId: line.IDref_fil_commande, geste: 'refus' }, { onSuccess: () => onSuccess(null) })}
                      title={`${fournisseur} ne peut pas livrer plus tôt : ${line.urgence.delaiAvant ? `sa livraison du ${jjmmIso(line.urgence.delaiAvant)} est maintenue` : 'sa date reste à donner'}, la ligne n’est plus marquée urgente`}
                      className="font-medium underline underline-offset-2 hover:text-foreground cursor-pointer disabled:opacity-50"
                    >
                      Urgence refusée
                    </button>
                    {' · '}
                  </>
                )}
                <button
                  type="button" disabled={finUrgence.isPending}
                  // Given up: the supplier is told too (it was pressed), then back to the order.
                  onClick={() => finUrgence.mutate({ ligneId: line.IDref_fil_commande, geste: 'levee' }, {
                    onSuccess: () => onSuccess({ ligneId: line.IDref_fil_commande, geste: 'levee', article, t: Date.now() }),
                  })}
                  title="Nous y renonçons : la ligne n’est plus marquée urgente"
                  className="font-medium underline underline-offset-2 hover:text-foreground cursor-pointer disabled:opacity-50"
                >
                  Retirer l’urgence
                </button>
              </span>
            </p>
          )}
          {error && (
            <div className="flex items-start gap-1.5 text-xs text-destructive mt-3">
              <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" /><span>{error}</span>
            </div>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onClose}>Annuler</Button>
          <Button onClick={() => saveMut.mutate()} disabled={!!manque || saveMut.isPending} title={manque ?? undefined}>
            {saveMut.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The hover of a line's delivery date: where it stands against the supplier's engagement and every
 *  report with its motif and who it is due to — the card of a sous-traitant line's délai
 *  (Sous-traitants › Commandes, DelaiSstDetail). */
/** The urgency asked of the supplier, as the delivery date's hover tells it. */
function UrgenceFilDetail({ urgence }: { urgence: UrgenceLigne }) {
  return (
    <div className="space-y-0.5">
      <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-primary/70">
        <UrgenceIcon />Urgence demandée
      </p>
      {urgence.dateSouhaitee && (
        <p className="text-xs">Livraison souhaitée le <span className="font-semibold tabular-nums">{jjmmIso(urgence.dateSouhaitee)}</span></p>
      )}
      {urgence.etat === 'attente' && (
        <p className="text-xs text-muted-foreground">Réponse du fournisseur attendue le {jjmmIso(urgence.reponseAttendue)}</p>
      )}
      {urgence.etat === 'a_relancer' && (
        <p className="text-xs font-medium text-red-600">Sans réponse depuis le {jjmmIso(urgence.reponseAttendue)} : relancer le fournisseur</p>
      )}
    </div>
  )
}

function DelaiFilDetail({ date, engagement, retard, depasse, livree, reports, urgence }: {
  /** the urgency asked of the supplier, still open */
  urgence?: UrgenceLigne | null
  /** YYYYMMDD the current delivery date */
  date: string
  /** YYYYMMDD the first date given, '' when unknown */
  engagement: string
  /** working days the date is behind the engagement */
  retard: number
  /** calendar days past the date, 0 when not past */
  depasse: number
  livree: boolean
  reports: ReportDelaiFil[]
}) {
  const leJour = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? '' : d.toLocaleDateString('fr-FR') }
  return (
    <div className="w-max min-w-[260px] max-w-[360px] py-1 font-normal">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-primary/70">Livraison</p>
      <p className="text-sm font-semibold tabular-nums">{formatHfsqlDate(date)}</p>
      {livree ? (
        <p className="text-xs text-green-700">Ligne livrée</p>
      ) : depasse >= 1 ? (
        <p className="text-xs font-medium text-red-600">Dépassée de {depasse} jour{depasse > 1 ? 's' : ''} : relancer le fournisseur</p>
      ) : null}

      {urgence && (
        <div className="mt-2 pt-2 border-t border-border/60">
          <UrgenceFilDetail urgence={urgence} />
        </div>
      )}

      <div className="mt-2 pt-2 border-t border-border/60 space-y-1 text-xs tabular-nums">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-muted-foreground">Engagement initial</span>
          <span className="font-semibold">{engagement ? formatHfsqlDate(engagement) : '—'}</span>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-muted-foreground">Retard sur l’engagement</span>
          <span className={cn('font-semibold', retard > 0 ? 'text-red-600' : 'text-green-700')}>
            {retard > 0 ? `${retard} j ouvré${retard > 1 ? 's' : ''}` : 'Aucun'}
          </span>
        </div>
      </div>

      <div className="mt-2 pt-2 border-t border-border/60">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-primary/70">
          {reports.length === 0 ? 'Aucun report' : `Report${reports.length > 1 ? 's' : ''} (${reports.length})`}
        </p>
        {reports.length > 0 && (
          <div className="mt-1.5 space-y-2">
            {reports.map((r, i) => (
              <div key={`${r.le}-${i}`} className="text-xs">
                <div className="flex items-center gap-2 tabular-nums">
                  <span className="font-semibold">{formatHfsqlDate(r.ancien).slice(0, 5)} → {formatHfsqlDate(r.nouveau).slice(0, 5)}</span>
                  <span className={cn('rounded-full border px-1.5 py-0 text-[10px] font-medium',
                    r.imputable === 'malterre' ? 'border-amber-500/30 bg-amber-500/10 text-amber-800' : 'border-sky-500/25 bg-sky-500/10 text-sky-700')}>
                    {r.imputable === 'malterre' ? 'Dû à Malterre' : 'Dû au fournisseur'}
                  </span>
                </div>
                <p className="mt-0.5 text-foreground/90 whitespace-pre-wrap">{r.motif}</p>
                <p className="text-[11px] text-muted-foreground">{[r.par, leJour(r.le)].filter(Boolean).join(' · ')}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ── Right Panel: Sidebar with Tabs ─────────────────────

type SidebarTab = 'info' | 'adresses' | 'docs'

function DetailSidebar({
  commande, isLoading, isEditing,
  editDateCommande, onEditDateCommandeChange,
  editCommentaire, onEditCommentaireChange,
  editJournal, onEditJournalChange,
  editIDModePaiement, onEditIDModePaiementChange,
  editIDEcheance, onEditIDEcheanceChange,
  editIDAdresseFacturation, onEditIDAdresseFacturationChange,
  editIDAdresseLivraison, onEditIDAdresseLivraisonChange,
  onToggleEtat, isTogglingEtat,
  canForceClose, onForceClose, onCancelForceClose,
}: {
  commande: CommandeDetail | null
  isLoading: boolean
  isEditing: boolean
  editDateCommande: string
  onEditDateCommandeChange: (v: string) => void
  editCommentaire: string
  onEditCommentaireChange: (v: string) => void
  editJournal: string
  onEditJournalChange: (v: string) => void
  editIDModePaiement: number
  onEditIDModePaiementChange: (v: number) => void
  editIDEcheance: number
  onEditIDEcheanceChange: (v: number) => void
  editIDAdresseFacturation: number
  onEditIDAdresseFacturationChange: (v: number) => void
  editIDAdresseLivraison: number
  onEditIDAdresseLivraisonChange: (v: number) => void
  onToggleEtat: () => void
  isTogglingEtat: boolean
  canForceClose: boolean
  onForceClose: () => void
  onCancelForceClose: () => void
}) {
  const [activeTab, setActiveTab] = useState<SidebarTab>('info')

  const { data: modesPaiement } = useQuery<ModePaiement[]>({
    queryKey: ['lookup-modes-paiement'],
    queryFn: () => apiFetch('/commandes-fil/lookups/modes-paiement'),
    enabled: isEditing,
  })
  const { data: echeances } = useQuery<Echeance[]>({
    queryKey: ['lookup-echeances'],
    queryFn: () => apiFetch('/commandes-fil/lookups/echeances'),
    enabled: isEditing,
  })
  const { data: adresses } = useQuery<AdresseLookup[]>({
    queryKey: ['commande-fil-adresses', commande?.IDfournisseur],
    queryFn: () => apiFetch(`/commandes-fil/lookups/adresses?fournisseur=${commande?.IDfournisseur}`),
    enabled: isEditing && !!commande?.IDfournisseur,
  })

  if (isLoading) return (
    <div className="w-96 flex-shrink-0 bg-muted/30 rounded-xl border p-4 space-y-4">
      <div className="flex gap-2">
        <div className="h-8 flex-1 bg-muted animate-pulse rounded-md" />
        <div className="h-8 flex-1 bg-muted animate-pulse rounded-md" />
        <div className="h-8 flex-1 bg-muted animate-pulse rounded-md" />
      </div>
      {[1, 2, 3].map((i) => <div key={i} className="h-24 bg-muted animate-pulse rounded-lg" />)}
    </div>
  )
  if (!commande) return null

  const tabs: { key: SidebarTab; label: string; icon: React.ElementType }[] = [
    { key: 'info', label: 'Info', icon: Info },
    { key: 'adresses', label: 'Adresses', icon: MapPin },
    { key: 'docs', label: 'Docs', icon: FileText },
  ]

  return (
    <div className="w-96 flex-shrink-0 flex flex-col gap-3 min-h-0">
      <div className="flex-1 min-h-0 rounded-xl border flex flex-col overflow-hidden bg-zinc-100/80">
      <div className="flex border-b p-1 gap-1 rounded-t-xl bg-zinc-200/50">
        {tabs.map((tab) => {
          const Icon = tab.icon
          return (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={cn(
                'flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-medium rounded-md transition-colors',
                activeTab === tab.key
                  ? 'bg-accent text-accent-foreground shadow-sm'
                  : 'text-muted-foreground hover:bg-accent/10'
              )}
            >
              <Icon className="h-3.5 w-3.5" />{tab.label}
            </button>
          )
        })}
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-2 scrollbar-transparent">
        {activeTab === 'info' && (
          <InfoTab
            commande={commande}
            isEditing={isEditing}
            modesPaiement={modesPaiement ?? []}
            echeances={echeances ?? []}
            editDateCommande={editDateCommande}
            onEditDateCommandeChange={onEditDateCommandeChange}
            editCommentaire={editCommentaire}
            onEditCommentaireChange={onEditCommentaireChange}
            editJournal={editJournal}
            onEditJournalChange={onEditJournalChange}
            editIDModePaiement={editIDModePaiement}
            onEditIDModePaiementChange={onEditIDModePaiementChange}
            editIDEcheance={editIDEcheance}
            onEditIDEcheanceChange={onEditIDEcheanceChange}
          />
        )}
        {activeTab === 'adresses' && (
          <AdressesTab
            commande={commande}
            isEditing={isEditing}
            adresses={adresses ?? []}
            editIDAdresseFacturation={editIDAdresseFacturation}
            onEditIDAdresseFacturationChange={onEditIDAdresseFacturationChange}
            editIDAdresseLivraison={editIDAdresseLivraison}
            onEditIDAdresseLivraisonChange={onEditIDAdresseLivraisonChange}
          />
        )}
        {activeTab === 'docs' && (
          <DocsTab commande={commande} isEditing={isEditing} />
        )}
      </div>
      </div>
      <StatusFooter
        etat={commande.etat}
        cycle={commande.cycle}
        onToggle={onToggleEtat}
        isToggling={isTogglingEtat}
        disabled={isEditing}
        canForceClose={canForceClose}
        onForceClose={onForceClose}
        onCancelForceClose={onCancelForceClose}
      />
    </div>
  )
}

// ── Sidebar Status Footer ──────────────────────────────

/** « Clôturée quand même le 13/10/2026 par … : motif ». */
function clotureForceeDetail(c: ClotureForcee): string {
  const date = `${c.le.slice(8, 10)}/${c.le.slice(5, 7)}/${c.le.slice(0, 4)}`
  return `Clôturée quand même le ${date}${c.par ? ` par ${c.par}` : ''} : ${c.motif}`
}

// Three stages (lib/cycle-commande-fil.ts): « En cours » (yarn awaited) →
// « Attente … » once received while a certificate / invoice / payment is
// missing → « Terminée ». Only the reception is moved by hand (Clôturer /
// Rouvrir); the waits follow the documents, and « Clôturer quand même »
// (own right, reason required) is the escape — a §29.4 menu on the waiting
// and forced stages, the §29.3 split toggle otherwise.
function StatusFooter({
  etat, cycle, onToggle, isToggling, disabled,
  canForceClose, onForceClose, onCancelForceClose,
}: {
  etat: number | null
  cycle: CycleCommande | null
  onToggle: () => void
  isToggling: boolean
  disabled: boolean
  canForceClose: boolean
  onForceClose: () => void
  onCancelForceClose: () => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [menuOpen])

  const etape: EtapeCommande = cycle?.etape ?? (etat === 1 ? 'terminee' : 'en_cours')
  const forcee = cycle?.cloture_forcee ?? null

  if (etape === 'attente' || forcee) {
    const isAttente = etape === 'attente'
    const Icon = isAttente ? Hourglass : CheckCircle2
    const label = isAttente ? attenteLabel(cycle!.attentes) : 'Terminée · forcée'
    const title = isAttente
      ? cycle!.attentes.map((a) => attenteDetail(a, cycle!)).join('\n')
      : clotureForceeDetail(forcee!)
    const items: Array<{ key: string; label: string; icon: React.ElementType; onClick: () => void }> = []
    if (isAttente && canForceClose) items.push({ key: 'force', label: 'Clôturer quand même…', icon: CheckCircle2, onClick: onForceClose })
    if (!isAttente && canForceClose) items.push({ key: 'unforce', label: 'Annuler la clôture forcée', icon: RotateCcw, onClick: onCancelForceClose })
    items.push({ key: 'reopen', label: 'Rouvrir la réception', icon: Clock, onClick: onToggle })
    return (
      <div ref={rootRef} className="flex-shrink-0 relative">
        <div className={cn(
          'rounded-xl border shadow-sm overflow-hidden flex items-stretch h-11',
          isAttente ? 'bg-amber-500 border-amber-500' : 'bg-success border-success',
        )}>
          <div className="flex items-center gap-2 px-3 flex-1 text-white min-w-0" title={title}>
            <Icon className="h-4 w-4 flex-shrink-0" />
            <span className="text-sm font-bold uppercase tracking-wide truncate">{label}</span>
          </div>
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            disabled={disabled || isToggling}
            title="Changer l’état"
            className="px-3.5 bg-white/15 hover:bg-white/25 active:bg-white/30 disabled:bg-white/5 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-semibold border-l border-white/25 flex items-center gap-1.5 transition-colors"
          >
            {isToggling
              ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
              : <ChevronUp className={cn('h-3.5 w-3.5 transition-transform', menuOpen && 'rotate-180')} />}
            Changer
          </button>
        </div>
        {menuOpen && (
          <div className="absolute bottom-full right-0 mb-1 w-full min-w-[220px] rounded-lg border bg-white shadow-lg overflow-hidden z-50">
            {items.map((item) => {
              const ItemIcon = item.icon
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => { setMenuOpen(false); item.onClick() }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left transition-colors hover:bg-zinc-100"
                >
                  <ItemIcon className="h-4 w-4 text-muted-foreground" />
                  {item.label}
                </button>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  const isTerminee = etape === 'terminee'
  const Icon = isTerminee ? CheckCircle2 : Clock
  const label = isTerminee ? 'Terminée' : 'En cours'
  const actionLabel = isTerminee ? 'Rouvrir' : 'Clôturer'
  const ActionIcon = isTerminee ? Clock : CheckCircle2

  return (
    <div
      className={cn(
        'flex-shrink-0 rounded-xl border shadow-sm overflow-hidden flex items-stretch h-11',
        isTerminee ? 'bg-success border-success' : 'bg-primary border-primary'
      )}
    >
      <div className="flex items-center gap-2 px-3 flex-1 text-white min-w-0">
        <Icon className="h-4 w-4 flex-shrink-0" />
        <span className="text-sm font-bold uppercase tracking-wide truncate">{label}</span>
      </div>
      <button
        type="button"
        onClick={onToggle}
        disabled={disabled || isToggling}
        title={isTerminee ? 'Rouvrir la réception du fil' : 'Tout le fil est reçu'}
        className="px-3.5 bg-white/15 hover:bg-white/25 active:bg-white/30 disabled:bg-white/5 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-semibold border-l border-white/25 flex items-center gap-1.5 transition-colors"
      >
        <ActionIcon className="h-3.5 w-3.5" />
        {actionLabel}
      </button>
    </div>
  )
}

// ── « Clôturer quand même » ────────────────────────────

function ForceCloseDialog({ open, commandeId, cycle, onClose, onDone }: {
  open: boolean
  commandeId: number
  cycle: CycleCommande
  onClose: () => void
  onDone: () => void
}) {
  const [motif, setMotif] = useState('')
  useEffect(() => { if (open) setMotif('') }, [open])
  const mut = useMutation({
    mutationFn: () => apiFetch(`/commandes-fil/${commandeId}/cloture-forcee`, {
      method: 'POST',
      body: JSON.stringify({ motif: motif.trim() }),
    }),
    onSuccess: onDone,
  })
  const serverMessage = (mut.error as { body?: { message?: string } } | null)?.body?.message
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-md" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-accent" />
            Clôturer quand même
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 space-y-1">
            <p className="text-xs font-semibold text-amber-800">Il manque encore :</p>
            {cycle.attentes.map((a) => (
              <p key={a} className="text-sm text-amber-900 flex items-center gap-1.5">
                <Hourglass className="h-3.5 w-3.5 flex-shrink-0" />{attenteDetail(a, cycle)}
              </p>
            ))}
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Motif (obligatoire)</label>
            <textarea
              value={motif}
              onChange={(e) => setMotif(e.target.value)}
              rows={3}
              autoFocus
              placeholder="Ex. : le fournisseur ne délivre pas de certificat de transaction"
              className="w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
            />
          </div>
          <p className="text-[11px] text-muted-foreground">
            La commande passe « Terminée ». Le motif, votre nom et la date restent visibles sur la commande.
          </p>
          {mut.isError && (
            <div className="flex items-center gap-1.5 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
              <span>{serverMessage ?? 'La commande n’a pas pu être clôturée.'}</span>
            </div>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onClose} disabled={mut.isPending}>Annuler</Button>
          <Button onClick={() => mut.mutate()} disabled={mut.isPending || motif.trim().length === 0}>
            {mut.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />}
            Clôturer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Réservations of one order line (Vincent 2026-10-30) ──
// For whom the line's yarn is held. A stacked bar worth the ordered quantity (one segment per client
// order, the free part grey: lengths on one line read better than pie angles and the free part has
// its place), then one row per client line: article, where the yarn is (to receive, on a lot, at the
// knitter), kg; released yarn (« libéré, non livré ») struck through, kept for history. Neutral.

const SEGMENTS = ['bg-accent-blue', 'bg-teal', 'bg-terracotta', 'bg-primary', 'bg-gold'] as const

function ReservationsLigne({ ligne, reservations, onChanged }: { ligne: LigneCommande; reservations: ReservationCommande[]; onChanged: () => void }) {
  const [repartirOpen, setRepartirOpen] = useState(false)
  const confirmerMut = useMutation({
    mutationFn: () => apiFetch(`/commandes-fil/lignes/${ligne.IDref_fil_commande}/arbitrage`, { method: 'POST' }),
    onSuccess: onChanged,
  })
  const vivantes = reservations.filter((r) => r.etat !== 'liberee')
  const parCommande = new Map<number, { r: ReservationCommande; kg: number }>()
  for (const r of vivantes) {
    const e = parCommande.get(r.idcommande_client) ?? { r, kg: 0 }
    e.kg += r.kg
    parCommande.set(r.idcommande_client, e)
  }
  const segments = [...parCommande.values()]
  const reserve = segments.reduce((t, x) => t + x.kg, 0)
  const quantite = Number(ligne.quantite) || 0
  const total = Math.max(quantite, reserve)
  const libre = Math.max(0, quantite - reserve)
  const couleur = new Map(segments.map((x, i) => [x.r.idcommande_client, SEGMENTS[i % SEGMENTS.length]]))
  const etatLabel = (r: ReservationCommande) =>
    r.etat === 'lot' ? `en lot ${r.lot ?? '—'}` : r.etat === 'consommee' ? 'au tricotage' : r.etat === 'liberee' ? 'libéré, non livré' : 'à recevoir'

  if (reservations.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
        <ClipboardList className="h-8 w-8 mb-2 opacity-50" />
        <p className="text-sm font-medium">Aucune réservation</p>
        <p className="text-xs mt-1">Le fil de cette ligne n’est réservé pour aucune commande client : {fmtNum(quantite, 1)} kg libres.</p>
      </div>
    )
  }

  const arb = ligne.arbitrage
  // Who still waits (on the order) or lost yarn (released) after the reception's split.
  const enManque = new Map<number, { r: ReservationCommande; kg: number }>()
  for (const r of reservations) {
    if (r.etat !== 'commande' && r.etat !== 'liberee') continue
    const e = enManque.get(r.idcommande_client) ?? { r, kg: 0 }
    e.kg += r.kg
    enManque.set(r.idcommande_client, e)
  }
  const manqueTexte = [...enManque.values()]
    .map((x) => `la Cde ${x.r.numero ?? '—'} ${x.r.etat === 'liberee' ? 'perd' : 'attend encore'} ${fmtNum(x.kg, 1)} kg`).join(', ')

  return (
    <div className="space-y-3">
      {arb && arb.manque_kg > 0.05 && arb.recu_kg > 0.005 && (arb.a_arbitrer ? (
        <div className="rounded-lg border-l-4 border-l-amber-500/70 border border-border/60 bg-card shadow-sm p-3 space-y-2">
          <p className="flex items-start gap-1.5 text-xs text-amber-900">
            <Scale className="h-3.5 w-3.5 mt-px flex-shrink-0 text-amber-600" />
            <span>
              <span className="font-semibold tabular-nums">{fmtNum(arb.recu_kg, 1)} kg reçus</span> pour {fmtNum(reservations.reduce((t, r) => t + r.kg, 0), 1)} kg réservés.
              {' '}Répartition proposée par délai client : {manqueTexte || '—'}.
            </span>
          </p>
          <div className="flex items-center justify-end gap-2">
            {confirmerMut.isError && (
              <span className="mr-auto text-xs text-destructive">{(confirmerMut.error as { body?: { message?: string } })?.body?.message ?? 'La validation a échoué'}</span>
            )}
            <Button variant="outline" size="sm" onClick={() => setRepartirOpen(true)} disabled={confirmerMut.isPending}>
              <Pencil className="h-3.5 w-3.5 mr-1.5" />Répartir autrement
            </Button>
            <Button size="sm" onClick={() => confirmerMut.mutate()} disabled={confirmerMut.isPending}>
              {confirmerMut.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />}
              Valider la répartition
            </Button>
          </div>
        </div>
      ) : arb.confirme && (
        <div className="flex items-center gap-2 px-1 text-[11px] text-muted-foreground">
          <CheckCircle2 className="h-3.5 w-3.5 text-green-600 flex-shrink-0" />
          <span className="min-w-0 truncate">
            Répartition {arb.confirme.modifie ? 'modifiée' : 'vérifiée'} le {formatHfsqlDate(arb.confirme.le.slice(0, 10).replace(/-/g, ''))} à {arb.confirme.le.slice(11, 16)}
            {arb.confirme.par ? ` par ${arb.confirme.par}` : ''}{manqueTexte ? ` : ${manqueTexte}` : ''}
          </span>
          <button type="button" onClick={() => setRepartirOpen(true)} className="ml-auto flex-shrink-0 text-accent-blue hover:underline">Répartir autrement</button>
        </div>
      ))}
      <RepartirDialog open={repartirOpen} ligne={ligne} reservations={reservations}
        onClose={() => setRepartirOpen(false)} onDone={() => { setRepartirOpen(false); onChanged() }} />
      <div className="rounded-lg border border-border/60 bg-card shadow-sm p-3 space-y-2">
        <div className="flex items-baseline justify-between text-xs">
          <span className="text-muted-foreground">{fmtNum(quantite, 1)} kg commandés</span>
          <span className="tabular-nums"><span className="font-semibold">{fmtNum(reserve, 1)} kg</span> réservés · {fmtNum(libre, 1)} kg libres</span>
        </div>
        <div className="flex h-7 w-full overflow-hidden rounded-md bg-zinc-200">
          {segments.map((x) => {
            const pct = total > 0 ? (x.kg / total) * 100 : 0
            const nom = `Cde ${x.r.numero ?? '—'}${x.r.client ? ` · ${x.r.client}` : ''}`
            return (
              <div key={x.r.idcommande_client} title={`${nom} : ${fmtNum(x.kg, 1)} kg`}
                className={cn('h-full flex items-center px-2 min-w-0 text-[11px] font-medium text-white border-r border-white/60 last:border-r-0', couleur.get(x.r.idcommande_client))}
                style={{ width: `${pct}%` }}>
                {pct >= 18 && <span className="truncate">Cde {x.r.numero ?? '—'} · {fmtNum(x.kg, 0)} kg</span>}
              </div>
            )
          })}
          {libre > 0.05 && (
            <div title={`Libre : ${fmtNum(libre, 1)} kg`} className="h-full flex items-center px-2 min-w-0 text-[11px] text-muted-foreground"
              style={{ width: `${(libre / total) * 100}%` }}>
              {libre / total >= 0.18 && <span className="truncate">libre · {fmtNum(libre, 0)} kg</span>}
            </div>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-border/60 bg-card shadow-sm overflow-x-auto scrollbar-transparent">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-[10px] uppercase tracking-wide text-primary/80 bg-primary/10 border-b border-primary/10">
              <th className="px-2.5 py-1.5 font-semibold text-left whitespace-nowrap">Client · Cde</th>
              <th className="px-2.5 py-1.5 font-semibold text-left w-full">Article</th>
              <th className="px-2.5 py-1.5 font-semibold text-left whitespace-nowrap">État</th>
              <th className="px-2.5 py-1.5 font-semibold text-right whitespace-nowrap">kg</th>
            </tr>
          </thead>
          <tbody>
            {[...vivantes, ...reservations.filter((r) => r.etat === 'liberee')].map((r, i) => {
              const liberee = r.etat === 'liberee'
              return (
                <tr key={i} className={cn('border-b border-border/40 last:border-0', liberee && 'text-muted-foreground')}>
                  <td className="px-2.5 py-2 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5">
                      {!liberee && <span className={cn('h-2.5 w-2.5 rounded-sm flex-shrink-0', couleur.get(r.idcommande_client))} />}
                      <span className="truncate max-w-[10rem]">{r.client || '—'}</span>
                      <Link to={`/clients/commandes?commande=${r.idcommande_client}`} className="text-accent-blue hover:underline tabular-nums">
                        {r.numero ?? '—'}
                      </Link>
                    </span>
                  </td>
                  <td className="px-2.5 py-2 whitespace-nowrap">{r.article || '—'}</td>
                  <td className="px-2.5 py-2 whitespace-nowrap">{etatLabel(r)}</td>
                  <td className={cn('px-2.5 py-2 whitespace-nowrap text-right tabular-nums', liberee ? 'line-through' : 'font-semibold')}>{fmtNum(r.kg, 1)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** « Répartir autrement » (Vincent 2026-10-30): per client line, the kg it takes from the line's lots.
 *  The lots' total stays what the reception placed; a line takes at least what its knitting order
 *  already took, at most what it reserved; the rest waits on the order (or is released once the line
 *  is closed). Rows by client délai, the order the reception served them in. */
function RepartirDialog({ open, ligne, reservations, onClose, onDone }: {
  open: boolean
  ligne: LigneCommande
  reservations: ReservationCommande[]
  onClose: () => void
  onDone: () => void
}) {
  const clients = useMemo(() => {
    const m = new Map<number, { r: ReservationCommande; total: number; lot: number; tricotage: number }>()
    for (const r of reservations) {
      const e = m.get(r.idligne_commande_client) ?? { r, total: 0, lot: 0, tricotage: 0 }
      e.total += r.kg
      if (r.etat === 'lot') e.lot += r.kg
      if (r.etat === 'consommee') e.tricotage += r.kg
      m.set(r.idligne_commande_client, e)
    }
    return [...m.values()].sort((a, b) => (a.r.delai ?? '99999999').localeCompare(b.r.delai ?? '99999999'))
  }, [reservations])
  const surLots = clients.reduce((t, c) => t + c.lot, 0)
  const [saisie, setSaisie] = useState<Map<number, string>>(new Map())
  const [ouvert, setOuvert] = useState(false)
  if (open !== ouvert) {
    setOuvert(open)
    if (open) setSaisie(new Map(clients.map((c) => [c.r.idligne_commande_client, String(Math.round((c.lot + c.tricotage) * 100) / 100).replace('.', ',')])))
  }
  const kgDe = (id: number) => {
    const v = Number((saisie.get(id) ?? '').replace(',', '.').replace(/\s/g, ''))
    return Number.isFinite(v) && v >= 0 ? v : NaN
  }
  const place = clients.reduce((t, c) => t + (kgDe(c.r.idligne_commande_client) || 0) - c.tricotage, 0)
  const ecart = Math.round((place - surLots) * 100) / 100
  const horsBornes = clients.find((c) => {
    const v = kgDe(c.r.idligne_commande_client)
    return !Number.isFinite(v) || v < c.tricotage - 0.005 || v > c.total + 0.005
  })
  const mut = useMutation({
    mutationFn: () => apiFetch(`/commandes-fil/lignes/${ligne.IDref_fil_commande}/repartition`, {
      method: 'PUT',
      body: JSON.stringify({ parts: clients.map((c) => ({ idligne_commande_client: c.r.idligne_commande_client, kg_lot: Math.round(kgDe(c.r.idligne_commande_client) * 100) / 100 })) }),
    }),
    onSuccess: onDone,
  })
  const peutValider = !horsBornes && Math.abs(ecart) <= 0.05 && !mut.isPending
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !mut.isPending) onClose() }}>
      <DialogContent className="max-w-xl" onClose={mut.isPending ? undefined : onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Scale className="h-5 w-5 text-accent" />Répartir le fil reçu
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <p className="text-xs text-muted-foreground">
            {fmtNum(surLots, 1)} kg reçus à partager. Ce qu’une commande ne prend pas sur le lot reste à recevoir sur la commande de fil
            {ligne.etat === 1 ? ' (ligne close : il sera libéré)' : ''}.
          </p>
          <div className="rounded-lg border border-border/60 overflow-hidden">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[10px] uppercase tracking-wide text-primary/80 bg-primary/10 border-b border-primary/10">
                  <th className="px-2.5 py-1.5 font-semibold text-left">Client · Cde</th>
                  <th className="px-2.5 py-1.5 font-semibold text-left whitespace-nowrap">Délai</th>
                  <th className="px-2.5 py-1.5 font-semibold text-right whitespace-nowrap">Réservé</th>
                  <th className="px-2.5 py-1.5 font-semibold text-right whitespace-nowrap">Sur le lot</th>
                  <th className="px-2.5 py-1.5 font-semibold text-right whitespace-nowrap">Manque</th>
                </tr>
              </thead>
              <tbody>
                {clients.map((c) => {
                  const id = c.r.idligne_commande_client
                  const v = kgDe(id)
                  const faux = !Number.isFinite(v) || v < c.tricotage - 0.005 || v > c.total + 0.005
                  const manque = Number.isFinite(v) ? Math.max(0, c.total - v) : 0
                  return (
                    <tr key={id} className="border-b border-border/40 last:border-0">
                      <td className="px-2.5 py-2">
                        <span className="block truncate max-w-[12rem]">{c.r.client || '—'}</span>
                        <span className="text-[11px] text-muted-foreground">Cde {c.r.numero ?? '—'}{c.r.article ? ` · ${c.r.article}` : ''}</span>
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap tabular-nums">{c.r.delai ? formatHfsqlDate(c.r.delai) : '—'}</td>
                      <td className="px-2.5 py-2 whitespace-nowrap text-right tabular-nums">{fmtNum(c.total, 1)}</td>
                      <td className="px-2.5 py-2 whitespace-nowrap text-right">
                        <span className="relative inline-block">
                          <input type="text" inputMode="decimal" value={saisie.get(id) ?? ''} disabled={mut.isPending}
                            onChange={(e) => setSaisie((prev) => new Map(prev).set(id, e.target.value))}
                            title={`Entre ${fmtNum(c.tricotage, 1)} et ${fmtNum(c.total, 1)} kg`}
                            className={cn('w-24 h-8 pl-2 pr-7 text-sm text-right tabular-nums font-semibold rounded-md border bg-white focus:outline-none focus:ring-2 focus:ring-ring',
                              faux ? 'border-destructive text-destructive' : 'border-input')} />
                          <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-muted-foreground pointer-events-none">kg</span>
                        </span>
                      </td>
                      <td className={cn('px-2.5 py-2 whitespace-nowrap text-right tabular-nums', manque > 0.05 ? 'text-amber-700 font-medium' : 'text-muted-foreground')}>
                        {manque > 0.05 ? fmtNum(manque, 1) : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className={cn('text-xs tabular-nums', Math.abs(ecart) > 0.05 ? 'text-destructive' : 'text-muted-foreground')}>
            {fmtNum(place, 1)} kg placés sur {fmtNum(surLots, 1)} kg reçus
            {ecart > 0.05 ? ` : ${fmtNum(ecart, 1)} kg de trop` : ecart < -0.05 ? ` : encore ${fmtNum(-ecart, 1)} kg à placer` : ''}
          </p>
          {mut.isError && (
            <p className="flex items-start gap-1.5 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5 mt-px flex-shrink-0" />
              {(mut.error as { body?: { message?: string } })?.body?.message ?? 'La répartition a échoué'}
            </p>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onClose} disabled={mut.isPending}>Annuler</Button>
          <Button onClick={() => mut.mutate()} disabled={!peutValider}>
            {mut.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />}
            Valider la répartition
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Closing a reception (the order, or one line) while client lines still wait for yarn on it: their
 *  reservations are released (« Libéré, non livré ») and those lines must find their yarn elsewhere. */
function ClotureReceptionDialog({ open, titre, reservations, isPending, onCancel, onConfirm }: {
  open: boolean
  titre: string
  reservations: ReservationCommande[]
  isPending: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const kg = reservations.reduce((t, r) => t + r.kg, 0)
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !isPending) onCancel() }}>
      <DialogContent className="max-w-md" onClose={isPending ? undefined : onCancel}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-accent" />{titre}
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-900">
            <span className="font-semibold tabular-nums">{fmtNum(kg, 1)} kg</span> réservés pour {commandesClientes(reservations)}{' '}
            ne sont pas encore reçus : ils seront libérés, et ces lignes devront trouver leur fil ailleurs.
          </div>
          <p className="text-[11px] text-muted-foreground">Les lots déjà reçus gardent leurs réservations.</p>
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onCancel} disabled={isPending}>Annuler</Button>
          <Button onClick={onConfirm} disabled={isPending}>
            {isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />}
            Clôturer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Sidebar Tab: Info ──────────────────────────────────

function InfoTab({
  commande, isEditing, modesPaiement, echeances,
  editDateCommande, onEditDateCommandeChange,
  editCommentaire, onEditCommentaireChange,
  editJournal, onEditJournalChange,
  editIDModePaiement, onEditIDModePaiementChange,
  editIDEcheance, onEditIDEcheanceChange,
}: {
  commande: CommandeDetail
  isEditing: boolean
  modesPaiement: ModePaiement[]
  echeances: Echeance[]
  editDateCommande: string
  onEditDateCommandeChange: (v: string) => void
  editCommentaire: string
  onEditCommentaireChange: (v: string) => void
  editJournal: string
  onEditJournalChange: (v: string) => void
  editIDModePaiement: number
  onEditIDModePaiementChange: (v: number) => void
  editIDEcheance: number
  onEditIDEcheanceChange: (v: number) => void
}) {
  return (
    <div className="space-y-3">
      {/* Where the yarn stands while awaited, and when to chase the supplier (Vincent 2026-12-01). */}
      <ProchainesEtapesFil etape={commande.etat !== 1 ? commande.etape : null} documents={commande.documents} />
      {/* What the order still needs before it is terminée (Vincent 2026-12-01). */}
      {commande.cycle && <SuiviCard cycle={commande.cycle} etat={commande.etat} />}
      {/* Metadata card */}
      <div className={cn('p-3 rounded-lg border bg-card shadow-sm space-y-2', isEditing && editSectionClass)}>
        <KV label="Fournisseur" value={commande.fournisseur_nom || '—'} />
        <KV
          label="Date commande"
          value={isEditing ? (
            <input
              type="date"
              value={editDateCommande}
              onChange={(e) => onEditDateCommandeChange(e.target.value)}
              className="h-7 px-2 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring text-right"
            />
          ) : (commande.date_commande ? formatHfsqlDate(commande.date_commande) : '—')}
        />
        <KV
          label="Mode paiement"
          value={isEditing ? (
            <PopoverSelect
              size="sm"
              options={modesPaiement.map((m) => ({ id: m.IDmode_paiement, primary: m.libelle }))}
              value={editIDModePaiement}
              onChange={onEditIDModePaiementChange}
              emptyLabel="—"
            />
          ) : (commande.mode_paiement_libelle || '—')}
        />
        <KV
          label="Échéance"
          value={isEditing ? (
            <PopoverSelect
              size="sm"
              options={echeances.map((e) => ({ id: e.IDecheance, primary: e.libelle }))}
              value={editIDEcheance}
              onChange={onEditIDEcheanceChange}
              emptyLabel="—"
            />
          ) : (commande.echeance_libelle || '—')}
        />
      </div>

      {/* Commentaire card */}
      <div className={cn('p-3 rounded-lg border bg-card shadow-sm', isEditing && editSectionClass)}>
        <p className="text-xs font-semibold text-muted-foreground mb-2 flex items-center gap-1.5">
          <MessageSquare className="h-3.5 w-3.5" />Commentaire
        </p>
        {isEditing ? (
          <textarea
            value={editCommentaire}
            onChange={(e) => onEditCommentaireChange(e.target.value)}
            rows={4}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
          />
        ) : commande.commentaire?.trim() ? (
          <p className="text-sm text-muted-foreground whitespace-pre-line">{commande.commentaire.trim()}</p>
        ) : (
          <p className="text-sm text-muted-foreground italic">Aucun commentaire</p>
        )}
      </div>

      {/* Journal card: under the comment so it reads without a tab switch (LIVA #1271) */}
      <JournalCard
        commande={commande}
        isEditing={isEditing}
        editJournal={editJournal}
        onEditJournalChange={onEditJournalChange}
      />
    </div>
  )
}

// ── Sidebar Tab: Adresses ──────────────────────────────

function AdressesTab({
  commande, isEditing, adresses,
  editIDAdresseFacturation, onEditIDAdresseFacturationChange,
  editIDAdresseLivraison, onEditIDAdresseLivraisonChange,
}: {
  commande: CommandeDetail
  isEditing: boolean
  adresses: AdresseLookup[]
  editIDAdresseFacturation: number
  onEditIDAdresseFacturationChange: (v: number) => void
  editIDAdresseLivraison: number
  onEditIDAdresseLivraisonChange: (v: number) => void
}) {
  return (
    <div className="space-y-3">
      <AdresseCard
        label="Facturation"
        adresse={commande.adresse_facturation}
        isEditing={isEditing}
        options={adresses}
        selectedId={editIDAdresseFacturation}
        onSelect={onEditIDAdresseFacturationChange}
      />
      <AdresseCard
        label="Livraison"
        adresse={commande.adresse_livraison}
        isEditing={isEditing}
        options={adresses}
        selectedId={editIDAdresseLivraison}
        onSelect={onEditIDAdresseLivraisonChange}
      />
    </div>
  )
}

function AdresseCard({
  label, adresse, isEditing, options, selectedId, onSelect,
}: {
  label: string
  adresse: AdresseLite | null
  isEditing: boolean
  options: AdresseLookup[]
  selectedId: number
  onSelect: (id: number) => void
}) {
  const [pickerOpen, setPickerOpen] = useState(false)
  // In edit mode, resolve the selected adresse from the lookup list so the preview
  // reflects the draft selection (not the saved one). Fall back to the saved adresse
  // if the lookup hasn't loaded yet.
  const displayAdresse: AdresseLite | null = isEditing
    ? (options.find((o) => o.IDadresse === selectedId) ?? adresse)
    : adresse

  return (
    <div className={cn('p-3 rounded-lg border bg-card shadow-sm', isEditing && editSectionClass)}>
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
          <MapPin className="h-3.5 w-3.5" />{label}
        </p>
        {isEditing && (
          <Button
            variant="outline"
            size="sm"
            className="h-6 px-2 text-[11px] gap-1"
            onClick={() => setPickerOpen(true)}
          >
            <Search className="h-3 w-3" />
            Choisir
          </Button>
        )}
      </div>
      {displayAdresse ? (
        <div className="text-xs text-muted-foreground space-y-0.5">
          {displayAdresse.nom && <p className="font-medium text-foreground">{displayAdresse.nom}</p>}
          {displayAdresse.adresse1 && <p>{displayAdresse.adresse1}</p>}
          {displayAdresse.adresse2 && <p>{displayAdresse.adresse2}</p>}
          {displayAdresse.adresse3 && <p>{displayAdresse.adresse3}</p>}
          {(displayAdresse.cp || displayAdresse.ville) && <p>{[displayAdresse.cp, displayAdresse.ville].filter(Boolean).join(' ')}</p>}
          {displayAdresse.pays && <p>{displayAdresse.pays}</p>}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground italic">Aucune adresse</p>
      )}
      <AdressePickerDialog
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        label={label}
        options={options}
        selectedId={selectedId}
        onSelect={(id) => { onSelect(id); setPickerOpen(false) }}
      />
    </div>
  )
}

function AdressePickerDialog({
  open, onClose, label, options, selectedId, onSelect,
}: {
  open: boolean
  onClose: () => void
  label: string
  options: AdresseLookup[]
  selectedId: number
  onSelect: (id: number) => void
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-lg space-y-4" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MapPin className="h-5 w-5 text-accent" />
            Choisir une adresse de {label.toLowerCase()}
          </DialogTitle>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto space-y-2 px-1">
          {options.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
              <MapPin className="h-10 w-10 mb-2 opacity-40" />
              <p className="text-sm">Aucune adresse disponible</p>
            </div>
          ) : options.map((a) => {
            const isSelected = a.IDadresse === selectedId
            return (
              <button
                key={a.IDadresse}
                type="button"
                onClick={() => onSelect(a.IDadresse)}
                className={cn(
                  'w-full text-left p-3 rounded-lg border transition-all',
                  isSelected
                    ? 'border-accent bg-accent/5 ring-1 ring-accent'
                    : 'border-border bg-card hover:border-accent/50 hover:bg-accent/[0.02]'
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-medium text-sm truncate">{a.nom || `Adresse #${a.IDadresse}`}</p>
                      {!!a.est_defaut && (
                        <Badge variant="secondary" className="text-[10px] py-0">Principale</Badge>
                      )}
                      {!!a.est_defaut_facturation && (
                        <Badge variant="outline" className="text-[10px] py-0">Facturation</Badge>
                      )}
                      {!!a.est_defaut_livraison && (
                        <Badge variant="outline" className="text-[10px] py-0">Livraison</Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground mt-1 space-y-0.5">
                      {a.adresse1 && <p className="truncate">{a.adresse1}</p>}
                      {a.adresse2 && <p className="truncate">{a.adresse2}</p>}
                      {a.adresse3 && <p className="truncate">{a.adresse3}</p>}
                      {(a.cp || a.ville) && <p>{[a.cp, a.ville].filter(Boolean).join(' ')}</p>}
                      {a.pays && <p>{a.pays}</p>}
                    </div>
                  </div>
                  {isSelected && <CheckCircle2 className="h-4 w-4 text-accent flex-shrink-0 mt-0.5" />}
                </div>
              </button>
            )
          })}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Annuler</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Sidebar Tab: Docs ──────────────────────────────────

interface GedDocument {
  IDged: number
  nom: string | null
  commentaire: string | null
  IDtype_doc: number
  type_nom: string | null
  linked_lots: Array<{ IDstock_fil: number; lot: string | null }>
}

interface TypeDoc {
  IDtype_doc: number
  nom: string
}

/** Pill of one organic lot: covered by a GOTS certificate of the order, or not. */
function LotCertificatPill({ lot }: { lot: LotBio }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium whitespace-nowrap',
        lot.certifie
          ? 'bg-green-500/10 text-green-700 border-green-500/25'
          : 'bg-red-500/10 text-red-700 border-red-500/25',
      )}
    >
      {lot.certifie ? <ShieldCheck className="h-3 w-3" /> : <ShieldAlert className="h-3 w-3" />}
      {lot.certifie ? 'Certificat GOTS' : 'Certificat manquant'}
    </span>
  )
}

/** Top of the Info tab: what the order still needs before it is terminée —
 *  each organic lot's certificate, the invoices, a forced close. */
function SuiviCard({ cycle, etat }: { cycle: CycleCommande; etat: number | null }) {
  const factures = cycle.nb_factures === 0
    ? 'Aucune facture jointe'
    : `${cycle.nb_factures} jointe${cycle.nb_factures > 1 ? 's' : ''}`
  const factureOk = cycle.nb_factures > 0
  return (
    <div className="p-3 rounded-lg border bg-card shadow-sm space-y-2">
      <p className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
        <ShieldCheck className="h-3.5 w-3.5" />Suivi de la commande
      </p>
      {cycle.lots_bio.length > 0 && (
        <div className="space-y-1">
          {cycle.lots_bio.map((l) => (
            <div key={l.IDstock_fil} className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-sm min-w-0">
                <Leaf className="h-3.5 w-3.5 text-green-600 flex-shrink-0" />
                <span className="truncate">Lot {l.lot || '—'}</span>
              </span>
              <LotCertificatPill lot={l} />
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm">
          <ReceiptText className="h-3.5 w-3.5 text-muted-foreground" />Factures
        </span>
        <span className={cn('text-xs', factureOk ? 'text-green-700' : 'text-muted-foreground')}>
          {factures}
        </span>
      </div>
      {cycle.cloture_forcee && (
        <p className="text-[11px] text-muted-foreground italic border-t border-border/50 pt-2">
          {clotureForceeDetail(cycle.cloture_forcee)}
        </p>
      )}
      {!cycle.sous_regle && etat === 1 && cycle.manques.length > 0 && (
        <p className="text-[11px] text-muted-foreground italic border-t border-border/50 pt-2">
          Commande antérieure au 01/01/2026 : ces manques n’empêchent pas qu’elle soit terminée.
        </p>
      )}
    </div>
  )
}

function DocsTab({ commande, isEditing }: { commande: CommandeDetail; isEditing: boolean }) {
  const queryClient = useQueryClient()
  const commandeId = commande.IDcommande_fil
  const docsQueryKey = ['commande-fil-docs', commandeId] as const

  const { data, isLoading, error } = useQuery<GedDocument[]>({
    queryKey: docsQueryKey,
    queryFn: () => apiFetch(`/commandes-fil/${commandeId}/documents`),
  })

  const [viewDoc, setViewDoc] = useState<GedDocument | null>(null)
  const [editingDoc, setEditingDoc] = useState<GedDocument | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [deleteDocConfirm, setDeleteDocConfirm] = useState<GedDocument | null>(null)

  // Documents drive the order's stage (certificat / facture), so a
  // change here refreshes the detail and the list too.
  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: docsQueryKey })
    queryClient.invalidateQueries({ queryKey: ['commande-fil', commandeId] })
    queryClient.invalidateQueries({ queryKey: ['commandes-fil'] })
  }, [queryClient, commandeId])

  const deleteMut = useMutation({
    mutationFn: (idged: number) =>
      apiFetch(`/commandes-fil/${commandeId}/documents/${idged}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  })

  return (
    <>
      {isLoading && (
        <div className="flex items-center justify-center py-6">
          <Loader2 className="h-4 w-4 animate-spin text-accent" />
        </div>
      )}

      {!!error && (
        <div className="flex items-center gap-1.5 py-3 text-xs text-destructive">
          <AlertCircle className="h-3.5 w-3.5" />
          <span>Erreur de chargement</span>
        </div>
      )}

      {!isLoading && !error && !data?.length && (
        <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
          <FileText className="h-10 w-10 mb-3 opacity-40" />
          <p className="text-sm font-medium">Aucun document</p>
          <p className="text-[11px] mt-1 text-center">
            Les bons de commande, factures et autres documents liés à cette commande apparaîtront ici.
          </p>
        </div>
      )}

      {!!data?.length && (
        <div className="space-y-2">
          {data.map((doc) => {
            const title = doc.nom?.trim() || `Document #${doc.IDged}`
            return (
              <div
                key={doc.IDged}
                onClick={() => isEditing ? setEditingDoc(doc) : setViewDoc(doc)}
                className={cn(
                  'group p-3 rounded-lg border bg-card shadow-sm cursor-pointer hover:border-accent/40 transition-colors',
                  isEditing && editSectionClass,
                )}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div className="h-7 w-7 rounded-md flex items-center justify-center flex-shrink-0 bg-amber-400/10">
                    <FileText className="h-3.5 w-3.5 text-amber-600" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium truncate" title={title}>{title}</p>
                    {!!doc.type_nom && (
                      <p className="text-[11px] text-muted-foreground truncate">{doc.type_nom}</p>
                    )}
                  </div>
                  {doc.linked_lots.length > 0 && (
                    <div
                      className="flex items-center gap-1 min-w-0 max-w-[45%]"
                      title={doc.linked_lots.map((l) => `Lot ${l.lot || '—'}`).join(', ')}
                    >
                      <BobineIcon className="h-3 w-3 text-accent flex-shrink-0" />
                      <p className="text-[10px] text-muted-foreground truncate">
                        {doc.linked_lots.map((l) => `Lot ${l.lot || '—'}`).join(', ')}
                      </p>
                    </div>
                  )}
                  {isEditing && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-destructive hover:text-destructive opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                      onClick={(e) => {
                        e.stopPropagation()
                        setDeleteDocConfirm(doc)
                      }}
                      title="Supprimer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  )}
                </div>
                {!!doc.commentaire?.trim() && (
                  <div className="flex items-start gap-1.5 mt-2 ml-9">
                    <MessageSquare className="h-3 w-3 text-muted-foreground/50 flex-shrink-0 mt-0.5" />
                    <p className="text-[11px] text-muted-foreground italic">{doc.commentaire.trim()}</p>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {isEditing && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full mt-2 text-muted-foreground hover:text-foreground"
          onClick={() => setCreateOpen(true)}
        >
          <Plus className="h-4 w-4 mr-1.5" />Ajouter un document
        </Button>
      )}

      <DocViewDialog
        commandeId={commandeId}
        doc={viewDoc}
        onClose={() => setViewDoc(null)}
      />

      <DocCreateEditDialog
        open={createOpen || editingDoc !== null}
        commandeId={commandeId}
        doc={editingDoc}
        lotsBio={commande.cycle?.lots_bio ?? []}
        onClose={() => { setCreateOpen(false); setEditingDoc(null) }}
        onSuccess={() => { setCreateOpen(false); setEditingDoc(null); invalidate() }}
      />

      <ConfirmDialog
        open={deleteDocConfirm !== null}
        title="Supprimer le document"
        description={deleteDocConfirm ? `« ${deleteDocConfirm.nom?.trim() || `Document #${deleteDocConfirm.IDged}`} » sera supprimé définitivement.` : undefined}
        confirmLabel="Supprimer"
        isPending={deleteMut.isPending}
        onCancel={() => setDeleteDocConfirm(null)}
        onConfirm={() => {
          if (deleteDocConfirm) {
            deleteMut.mutate(deleteDocConfirm.IDged, {
              onSuccess: () => setDeleteDocConfirm(null),
            })
          }
        }}
      />
    </>
  )
}

interface DocLotsPayload {
  linked: StockLotLite[]
  available: StockLotLite[]
}

const TYPE_DOC_CERTIFICAT_GOTS = 5

function DocCreateEditDialog({
  open, commandeId, doc, lotsBio, onClose, onSuccess,
}: {
  open: boolean
  commandeId: number
  doc: GedDocument | null  // null = create mode
  /** The order's organic lots — a new GOTS certificate is tied to the ones it covers. */
  lotsBio: LotBio[]
  onClose: () => void
  onSuccess: () => void
}) {
  const isNew = doc === null
  const queryClient = useQueryClient()
  // New GOTS certificate: which organic lots it covers (pre-ticked = the ones
  // no certificate covers yet). Asked only when there is a choice to make.
  const [lotsCertifies, setLotsCertifies] = useState<Set<number>>(new Set())
  const [nom, setNom] = useState('')
  const [idTypeDoc, setIdTypeDoc] = useState<number>(0)
  const [commentaire, setCommentaire] = useState('')
  const [newFile, setNewFile] = useState<File | null>(null)
  const [newFileUrl, setNewFileUrl] = useState<string | null>(null)
  const [removeFichier, setRemoveFichier] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pendingLotId, setPendingLotId] = useState<number | null>(null)
  // "all lots" (default) vs "specific selection". Initialized from server
  // state on first data arrival: zero stock_fil_ged rows = "all".
  const [allLotsMode, setAllLotsMode] = useState(true)
  const modeInitializedRef = useRef(false)

  const { data: typeDocs } = useQuery<TypeDoc[]>({
    queryKey: ['commande-fil-types-doc'],
    queryFn: () => apiFetch('/commandes-fil/lookups/type-doc'),
    enabled: open,
  })

  // Doc ↔ lot linkage — only meaningful once the doc has an IDged (i.e.
  // in edit mode). At create time the lots section stays hidden until the
  // user re-opens the dialog after the initial save.
  const lotsQueryKey = ['commande-fil-doc-lots', commandeId, doc?.IDged ?? 0] as const
  const { data: lotsData, isLoading: lotsLoading } = useQuery<DocLotsPayload>({
    queryKey: lotsQueryKey,
    queryFn: () => apiFetch(`/commandes-fil/${commandeId}/documents/${doc!.IDged}/lots`),
    enabled: open && !isNew && doc !== null,
  })

  const toggleLotMut = useMutation({
    mutationFn: async ({ stockId, linked }: { stockId: number; linked: boolean }): Promise<DocLotsPayload> => {
      const method = linked ? 'DELETE' : 'PUT'
      return apiFetch(`/commandes-fil/${commandeId}/documents/${doc!.IDged}/lots/${stockId}`, { method })
    },
    onMutate: ({ stockId }) => { setPendingLotId(stockId) },
    onSuccess: (payload) => {
      queryClient.setQueryData(lotsQueryKey, payload)
      // Keep the parent docs list in sync — the linked_lots field on each
      // card reflects stock_fil_ged and must refresh after any toggle — and
      // the order's stage, which reads which lots a certificate covers.
      queryClient.invalidateQueries({ queryKey: ['commande-fil-docs', commandeId] })
      queryClient.invalidateQueries({ queryKey: ['commande-fil', commandeId] })
      queryClient.invalidateQueries({ queryKey: ['commandes-fil'] })
      setPendingLotId(null)
    },
    onError: () => { setPendingLotId(null) },
  })

  const clearLotsMut = useMutation({
    mutationFn: (): Promise<DocLotsPayload> =>
      apiFetch(`/commandes-fil/${commandeId}/documents/${doc!.IDged}/lots`, { method: 'DELETE' }),
    onSuccess: (payload) => {
      queryClient.setQueryData(lotsQueryKey, payload)
      queryClient.invalidateQueries({ queryKey: ['commande-fil-docs', commandeId] })
      queryClient.invalidateQueries({ queryKey: ['commande-fil', commandeId] })
      queryClient.invalidateQueries({ queryKey: ['commandes-fil'] })
    },
  })

  // Initialize the toggle state from the first server payload: if the doc
  // has no per-lot rows, treat it as "applies to all lots" by default.
  useEffect(() => {
    if (!open) { modeInitializedRef.current = false; return }
    if (lotsData && !modeInitializedRef.current) {
      setAllLotsMode(lotsData.linked.length === 0)
      modeInitializedRef.current = true
    }
  }, [open, lotsData])

  const handleAllLotsToggle = (nextAll: boolean) => {
    setAllLotsMode(nextAll)
    // Flipping back to "all" clears any previously-selected specific links.
    if (nextAll && lotsData && lotsData.linked.length > 0) {
      clearLotsMut.mutate()
    }
  }

  // Combined + sorted list for stable rendering (linked on top, then
  // available, each sorted by ref / colori / lot).
  const lotRows = useMemo(() => {
    if (!lotsData) return [] as Array<StockLotLite & { isLinked: boolean }>
    const sortFn = (a: StockLotLite, b: StockLotLite) =>
      (a.ref_fil ?? '').localeCompare(b.ref_fil ?? '') ||
      (a.colori_reference ?? '').localeCompare(b.colori_reference ?? '') ||
      (a.lot ?? '').localeCompare(b.lot ?? '')
    return [
      ...[...lotsData.linked].sort(sortFn).map((l) => ({ ...l, isLinked: true })),
      ...[...lotsData.available].sort(sortFn).map((l) => ({ ...l, isLinked: false })),
    ]
  }, [lotsData])

  // Reset form whenever the dialog opens (or the target doc changes).
  useEffect(() => {
    if (!open) return
    setNom(doc?.nom ?? '')
    setIdTypeDoc(doc?.IDtype_doc ?? 0)
    setCommentaire(doc?.commentaire ?? '')
    setNewFile(null)
    if (newFileUrl) URL.revokeObjectURL(newFileUrl)
    setNewFileUrl(null)
    setRemoveFichier(false)
    setError(null)
    setIsSaving(false)
    setLotsCertifies(new Set(lotsBio.filter((l) => !l.certifie).map((l) => l.IDstock_fil)))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, doc?.IDged])

  const isNewCertificat = isNew && idTypeDoc === TYPE_DOC_CERTIFICAT_GOTS && lotsBio.length > 0
  const askLots = isNewCertificat && lotsBio.length > 1

  // Clean up blob URL when dialog closes.
  useEffect(() => {
    if (!open && newFileUrl) {
      URL.revokeObjectURL(newFileUrl)
      setNewFileUrl(null)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const handleFilePick = (f: File) => {
    if (newFileUrl) URL.revokeObjectURL(newFileUrl)
    setNewFile(f)
    setNewFileUrl(URL.createObjectURL(f))
    setRemoveFichier(false)
  }

  const handleRemoveFile = () => {
    if (newFileUrl) URL.revokeObjectURL(newFileUrl)
    setNewFile(null)
    setNewFileUrl(null)
    setRemoveFichier(true)
  }

  const handleSave = async () => {
    setError(null)
    setIsSaving(true)
    try {
      const formData = new FormData()
      formData.append('nom', nom)
      formData.append('commentaire', commentaire)
      formData.append('IDtype_doc', String(idTypeDoc))
      if (newFile) formData.append('fichier', newFile)
      if (removeFichier && !newFile) formData.append('remove_fichier', '1')
      if (isNewCertificat) {
        const ids = askLots ? [...lotsCertifies] : lotsBio.map((l) => l.IDstock_fil)
        if (ids.length === 0) throw new Error('Cochez au moins un lot couvert par ce certificat.')
        formData.append('lots', ids.join(','))
      }

      const url = isNew
        ? `${API_URL}/commandes-fil/${commandeId}/documents`
        : `${API_URL}/commandes-fil/${commandeId}/documents/${doc!.IDged}`
      const method = isNew ? 'POST' : 'PUT'
      // Raw fetch with credentials: the shared apiFetch forces JSON, which
      // would clobber multer's multipart boundary.
      const res = await fetch(url, { method, body: formData, credentials: 'include' })
      if (!res.ok) {
        const txt = await res.text().catch(() => '')
        throw new Error(txt || `HTTP ${res.status}`)
      }
      onSuccess()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erreur inconnue')
      setIsSaving(false)
    }
  }

  // Preview source: freshly-picked file blob OR existing stored blob OR nothing.
  const previewUrl = newFileUrl
    ? newFileUrl
    : !isNew && !removeFichier && doc
      ? `${API_URL}/commandes-fil/${commandeId}/documents/${doc.IDged}/fichier#view=FitH`
      : null

  if (!open) return null

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-5xl h-[85vh] flex flex-col" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-accent" />
            {isNew ? 'Ajouter un document' : 'Modifier le document'}
          </DialogTitle>
        </DialogHeader>
        <div className="flex-1 min-h-0 flex gap-4">
          {/* Left: form fields */}
          <div className="w-80 flex-shrink-0 overflow-y-auto space-y-3 px-1">
            <LabeledInput label="Nom" value={nom} onChange={setNom} autoFocus />
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Type de document</label>
              <PopoverSelect
                options={(typeDocs ?? []).map((t) => ({ id: t.IDtype_doc, primary: t.nom }))}
                value={idTypeDoc}
                onChange={setIdTypeDoc}
                emptyLabel="— Aucun —"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Commentaire</label>
              <textarea
                value={commentaire}
                onChange={(e) => setCommentaire(e.target.value)}
                rows={4}
                className="w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
              />
            </div>
            {askLots && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                  <BobineIcon className="h-3.5 w-3.5 text-accent" />Lots couverts par ce certificat
                </label>
                <div className="rounded-md border border-input bg-white">
                  {lotsBio.map((l) => (
                    <label
                      key={l.IDstock_fil}
                      className="flex items-center gap-2 px-2 py-1.5 border-b border-border/40 last:border-0 hover:bg-accent/5 cursor-pointer select-none"
                    >
                      <input
                        type="checkbox"
                        checked={lotsCertifies.has(l.IDstock_fil)}
                        onChange={() => setLotsCertifies((prev) => {
                          const next = new Set(prev)
                          if (next.has(l.IDstock_fil)) next.delete(l.IDstock_fil); else next.add(l.IDstock_fil)
                          return next
                        })}
                        className="h-3.5 w-3.5 rounded border-input text-accent focus:ring-2 focus:ring-ring cursor-pointer"
                      />
                      <span className="text-[11px] font-medium flex-1 truncate">Lot {l.lot || '—'}</span>
                      {l.certifie && <span className="text-[10px] text-green-700">déjà certifié</span>}
                    </label>
                  ))}
                </div>
                <p className="text-[10px] text-muted-foreground">
                  Cochez les lots des livraisons que ce certificat liste. Un lot reçu plus tard ne sera pas couvert.
                </p>
              </div>
            )}
            {!isNew && doc && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg border border-border/60 bg-white shadow-sm">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                      <BobineIcon className="h-3.5 w-3.5 text-accent" />
                      <span>Appliquer à tous les lots</span>
                    </div>
                    <p className="text-[10px] text-muted-foreground mt-0.5">
                      {allLotsMode
                        ? 'Ce document concerne toute la commande'
                        : lotsData
                          ? `${lotsData.linked.length} lot${lotsData.linked.length > 1 ? 's' : ''} sélectionné${lotsData.linked.length > 1 ? 's' : ''}`
                          : 'Sélection spécifique'}
                    </p>
                  </div>
                  {clearLotsMut.isPending && <Loader2 className="h-3 w-3 animate-spin text-accent flex-shrink-0" />}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={allLotsMode}
                    disabled={lotsLoading || clearLotsMut.isPending}
                    onClick={() => handleAllLotsToggle(!allLotsMode)}
                    className={cn(
                      'relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors',
                      'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                      'disabled:opacity-50 disabled:cursor-not-allowed',
                      allLotsMode ? 'bg-accent shadow-inner' : 'bg-zinc-300 hover:bg-zinc-400/80',
                    )}
                  >
                    <span
                      className={cn(
                        'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-200 ease-out',
                        allLotsMode ? 'translate-x-[18px]' : 'translate-x-0.5',
                      )}
                    />
                  </button>
                </div>

                {!allLotsMode && (
                  <div className="rounded-md border border-input bg-white max-h-48 overflow-y-auto scrollbar-transparent">
                    {lotsLoading && (
                      <div className="flex items-center justify-center py-4">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                      </div>
                    )}
                    {!lotsLoading && lotRows.length === 0 && (
                      <p className="px-2 py-3 text-[11px] text-muted-foreground italic text-center">
                        Aucun lot de fil pour cette commande
                      </p>
                    )}
                    {!lotsLoading && lotRows.length > 0 && (
                      <ul>
                        {lotRows.map((lot) => {
                          const isPending = pendingLotId === lot.IDstock_fil
                          return (
                            <li
                              key={lot.IDstock_fil}
                              className="flex items-center gap-2 px-2 py-1.5 border-b border-border/40 last:border-0 hover:bg-accent/5"
                            >
                              <input
                                type="checkbox"
                                checked={lot.isLinked}
                                disabled={isPending || toggleLotMut.isPending}
                                onChange={() => toggleLotMut.mutate({ stockId: lot.IDstock_fil, linked: lot.isLinked })}
                                className="h-3.5 w-3.5 rounded border-input text-accent focus:ring-2 focus:ring-ring cursor-pointer disabled:cursor-not-allowed"
                              />
                              <div className="min-w-0 flex-1">
                                <p className="text-[11px] font-medium truncate">
                                  {lot.ref_fil ?? '—'}
                                  {!!lot.colori_reference && <span className="text-muted-foreground"> · {lot.colori_reference}</span>}
                                </p>
                                <p className="text-[10px] text-muted-foreground truncate">
                                  Lot {lot.lot || '—'}
                                  {lot.stock != null && <span> · {fmtNum(Number(lot.stock), 1)} kg</span>}
                                  {!!lot.bio && <span className="text-green-600"> · Bio</span>}
                                </p>
                              </div>
                              {isPending && <Loader2 className="h-3 w-3 animate-spin text-accent flex-shrink-0" />}
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
            {!!error && (
              <div className="flex items-start gap-1.5 text-xs text-destructive">
                <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
                <span className="break-all">{error}</span>
              </div>
            )}
          </div>

          {/* Right: viewer + file controls + action buttons */}
          <div className="flex-1 min-w-0 flex flex-col gap-2">
            <div className="flex-1 min-h-0 rounded-lg border border-border/60 bg-zinc-50 overflow-hidden">
              {previewUrl ? (
                <iframe src={previewUrl} className="w-full h-full" title="Document" />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center text-muted-foreground">
                  <FileText className="h-12 w-12 mb-2 opacity-30" />
                  <p className="text-sm">Aucun fichier</p>
                  <p className="text-[11px]">Choisissez un fichier ci-dessous</p>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <label className="cursor-pointer">
                <input
                  type="file"
                  className="hidden"
                  /* No `accept` filter: documents can be any file type (PDF,
                   * image, Excel, Word, email…). Omitting it makes the Windows
                   * picker show all files by default instead of forcing the
                   * user to switch to "Tous les fichiers". */
                  onClick={(e) => { (e.target as HTMLInputElement).value = '' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) handleFilePick(f)
                  }}
                />
                <span className={cn(inputClass, 'inline-flex items-center gap-1.5 cursor-pointer hover:bg-accent/5 w-auto px-3')}>
                  <Upload className="h-3.5 w-3.5" />
                  {newFile ? newFile.name : 'Choisir un fichier'}
                </span>
              </label>
              {(newFile || (!isNew && !removeFichier && doc)) && (
                <Button variant="ghost" size="sm" className="h-8 px-2" onClick={handleRemoveFile} title="Retirer le fichier">
                  <X className="h-3.5 w-3.5" />
                </Button>
              )}
              <div className="flex items-center gap-2 ml-auto">
                <Button variant="outline" size="sm" onClick={onClose} disabled={isSaving}>Annuler</Button>
                {/* A document without a type was saved but listed nowhere (#1456). */}
                <Button
                  size="sm"
                  onClick={handleSave}
                  disabled={isSaving || idTypeDoc === 0}
                  title={idTypeDoc === 0 ? 'Choisissez le type du document' : undefined}
                >
                  {isSaving && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                  <Save className="h-3.5 w-3.5 mr-1.5" />
                  Enregistrer
                </Button>
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function DocViewDialog({
  commandeId, doc, onClose,
}: { commandeId: number; doc: GedDocument | null; onClose: () => void }) {
  const [fichierOk, setFichierOk] = useState<boolean | null>(null)

  useEffect(() => {
    if (!doc) { setFichierOk(null); return }
    setFichierOk(null)
    fetch(`${API_URL}/commandes-fil/${commandeId}/documents/${doc.IDged}/fichier`, {
      method: 'HEAD',
      credentials: 'include',
    })
      .then((r) => setFichierOk(r.ok))
      .catch(() => setFichierOk(false))
  }, [doc?.IDged, commandeId])

  if (!doc) return null

  return (
    <Dialog open={!!doc} onOpenChange={() => onClose()}>
      {fichierOk ? (
        <div
          className="relative z-50 w-[60vw] max-w-3xl h-[95vh]"
          onClick={(e) => e.stopPropagation()}
        >
          <iframe
            src={`${API_URL}/commandes-fil/${commandeId}/documents/${doc.IDged}/fichier#view=FitH`}
            className="w-full h-full rounded-lg"
            title={doc.nom ?? 'Document'}
          />
        </div>
      ) : (
        <DialogContent className="max-w-sm" onClose={onClose}>
          <div className="flex items-center justify-center py-8 text-muted-foreground">
            <div className="text-center space-y-2">
              <FileText className="h-12 w-12 mx-auto opacity-30" />
              <p className="text-sm">
                {fichierOk === null ? 'Chargement...' : 'Aucun document attaché'}
              </p>
            </div>
          </div>
        </DialogContent>
      )}
    </Dialog>
  )
}

// ── Info tab: Journal card ─────────────────────────────

function JournalCard({
  commande, isEditing, editJournal, onEditJournalChange,
}: {
  commande: CommandeDetail
  isEditing: boolean
  editJournal: string
  onEditJournalChange: (v: string) => void
}) {
  return (
    <div className={cn('p-3 rounded-lg border bg-card shadow-sm', isEditing && editSectionClass)}>
      <p className="text-xs font-semibold text-muted-foreground mb-2 flex items-center gap-1.5">
        <BookOpen className="h-3.5 w-3.5" />Journal
      </p>
      {isEditing ? (
        <textarea
          value={editJournal}
          onChange={(e) => onEditJournalChange(e.target.value)}
          rows={8}
          placeholder="Entrées de journal..."
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y font-mono"
        />
      ) : commande.journal?.trim() ? (
        <p className="text-sm text-muted-foreground whitespace-pre-line font-mono">{commande.journal.trim()}</p>
      ) : (
        <p className="text-sm text-muted-foreground italic">Aucune entrée de journal</p>
      )}
    </div>
  )
}

// ── Create Dialog ──────────────────────────────────────

function CreateCommandeDialog({
  open, onClose, onCreated,
}: {
  open: boolean
  onClose: () => void
  onCreated: (newId: number) => void
}) {
  const [fournisseurId, setFournisseurId] = useState<number>(0)
  const [dateCommande, setDateCommande] = useState<string>(() => new Date().toISOString().slice(0, 10))
  const [modePaiementId, setModePaiementId] = useState<number>(0)
  const [echeanceId, setEcheanceId] = useState<number>(0)
  const [adresseFactId, setAdresseFactId] = useState<number>(0)
  const [adresseLivId, setAdresseLivId] = useState<number>(0)
  const [commentaire, setCommentaire] = useState('')

  const { data: fournisseurs } = useQuery<FournisseurLite[]>({
    queryKey: ['fournisseurs-lite'],
    queryFn: () => apiFetch('/fournisseurs'),
    enabled: open,
  })
  const { data: modesPaiement } = useQuery<ModePaiement[]>({
    queryKey: ['lookup-modes-paiement'],
    queryFn: () => apiFetch('/commandes-fil/lookups/modes-paiement'),
    enabled: open,
  })
  const { data: echeances } = useQuery<Echeance[]>({
    queryKey: ['lookup-echeances'],
    queryFn: () => apiFetch('/commandes-fil/lookups/echeances'),
    enabled: open,
  })
  const { data: adresses } = useQuery<AdresseLookup[]>({
    queryKey: ['create-commande-adresses', fournisseurId],
    queryFn: () => apiFetch(`/commandes-fil/lookups/adresses?fournisseur=${fournisseurId}`),
    enabled: open && fournisseurId > 0,
  })

  // Auto-select default addresses when supplier changes
  useEffect(() => {
    if (!adresses) return
    const defaultFact = adresses.find((a) => a.est_defaut_facturation) ?? adresses.find((a) => a.est_defaut) ?? adresses[0]
    const defaultLiv = adresses.find((a) => a.est_defaut_livraison) ?? adresses.find((a) => a.est_defaut) ?? adresses[0]
    setAdresseFactId(defaultFact?.IDadresse ?? 0)
    setAdresseLivId(defaultLiv?.IDadresse ?? 0)
  }, [adresses])

  // Reset when dialog closes
  useEffect(() => {
    if (!open) {
      setFournisseurId(0)
      setDateCommande(new Date().toISOString().slice(0, 10))
      setModePaiementId(0)
      setEcheanceId(0)
      setAdresseFactId(0)
      setAdresseLivId(0)
      setCommentaire('')
    }
  }, [open])

  const createMut = useMutation({
    mutationFn: () => apiFetch('/commandes-fil', {
      method: 'POST',
      body: JSON.stringify({
        IDfournisseur: fournisseurId,
        date_commande: inputDateToHfsql(dateCommande),
        IDmode_paiement: modePaiementId || 0,
        IDecheance: echeanceId || 0,
        IDadresse_fournisseur: adresseFactId || 0,
        IDadresse_livraison: adresseLivId || 0,
        commentaire,
      }),
    }),
    onSuccess: (data: { IDcommande_fil: number }) => onCreated(data.IDcommande_fil),
  })

  const canSave = fournisseurId > 0 && dateCommande.length > 0

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-md" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShoppingCart className="h-5 w-5 text-accent" />
            Nouvelle commande
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Fournisseur</label>
            <SearchableCombobox<FournisseurLite>
              options={fournisseurs ?? []}
              value={fournisseurId}
              onChange={setFournisseurId}
              getId={(f) => f.IDfournisseur}
              getPrimary={(f) => f.nom}
              placeholder="Choisir un fournisseur"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Date commande</label>
            <input
              type="date"
              value={dateCommande}
              onChange={(e) => setDateCommande(e.target.value)}
              className={cn(inputClass, 'h-9')}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Mode paiement</label>
              <PopoverSelect
                options={(modesPaiement ?? []).map((m) => ({ id: m.IDmode_paiement, primary: m.libelle }))}
                value={modePaiementId}
                onChange={setModePaiementId}
                emptyLabel="—"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Échéance</label>
              <PopoverSelect
                options={(echeances ?? []).map((e) => ({ id: e.IDecheance, primary: e.libelle }))}
                value={echeanceId}
                onChange={setEcheanceId}
                emptyLabel="—"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Commentaire</label>
            <textarea
              value={commentaire}
              onChange={(e) => setCommentaire(e.target.value)}
              rows={3}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Annuler</Button>
          <Button onClick={() => createMut.mutate()} disabled={!canSave || createMut.isPending}>
            {createMut.isPending ? (
              <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Création...</>
            ) : (
              <><Save className="h-3.5 w-3.5 mr-1.5" />Créer</>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── Shared components ──────────────────────────────────

function KV({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-sm text-right truncate">{value}</span>
    </div>
  )
}

function LabeledInput({
  label, value, onChange, type = 'text', autoFocus,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  type?: string
  autoFocus?: boolean
}) {
  return (
    <div className="space-y-1">
      <label className="text-xs font-medium text-muted-foreground">{label}</label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoFocus={autoFocus}
        autoComplete="off"
        data-form-type="other"
        data-lpignore="true"
        className={inputClass}
      />
    </div>
  )
}
