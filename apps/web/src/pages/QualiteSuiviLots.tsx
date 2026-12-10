// Qualité › Suivi Lots — quality-control lot tracking.
//
// Master-detail screen mirroring SousTraitantsCommandes / EtudesColoris:
//   - left list of lots (suivilot) with search + En cours / Terminé / Tous filter
//   - center: Prochaines étapes (the step the lot waits for, first since
//     2026-11-27) + Récapitulatif de la commande (read-only) + spec banner + Pièces du
//     lot sub-table (read-only, per-roll Rdt = metrage/poids + Moyenne footer)
//   - right sidebar tabs: Contrôles (editable) / Documents / Défauts / Client
//   - status footer pill = the lot's computed STEP (LIVA #1304: attente contrôle
//     ennoblisseur / Malterre, à soumettre, soumis, refusé, rapport à envoyer, à
//     valider, en reprise, validé — components/qualite/LotCycle.tsx); its menu
//     holds the gestures: client accepts / refuses, Valider (refused by the API
//     while anything is left to do), Reprendre. The soumission and the rapport
//     de contrôle are sent from the header. The En cours / Terminé filters key
//     off the état (Validé = Terminé) — plus validated lots still owing an RC.
//   - LIVA #1313: a lot exists BEFORE its reception once its coloris is
//     submitted (« Soumettre un coloris » under the list: the lot the dyer
//     announces, typed). The client's yes on the coloris is the « coloris validé »,
//     mailed to the dyer from the footer / header; a refusal re-dyes the lot.
//
// Edit mode (Modifier → Enregistrer) only touches the Contrôles measurements +
// observations + emplacement (the box of the lab's shelf holding the tirelle,
// #1380). The legacy « fin d'archivage » date left the screen on 2026-11-18:
// a tirelle is kept until its box is emptied. Plugged into the shared
// unsaved-changes guard.

import { useState, useMemo, useEffect, useCallback, useRef, createContext, useContext } from 'react'
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import {
  ShieldCheck,
  ShieldOff,
  BellRing,
  Search,
  Loader2,
  AlertCircle,
  Pencil,
  X,
  Save,
  Clock,
  RotateCcw,
  CheckCircle2,
  Truck,
  User,
  ChevronUp,
  Ruler,
  Package,
  FileText,
  AlertTriangle,
  Building2,
  ClipboardCheck,
  Factory,
  MessageSquare,
  LineChart,
  MailCheck,
  Palette,
  Plus,
  Send,
  History,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Tooltip } from '@/components/ui/tooltip'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { PopoverSelect } from '@/components/ui/popover-select'
import { BoiteTirellePicker, BoiteTirelleValeur } from '@/components/qualite/BoiteTirelle'
import { MasterDetailLayout } from '@/components/layout/MasterDetailLayout'
import { useAutoSelectFirst } from '@/hooks/useAutoSelectFirst'
import { UnsavedChangesDialog } from '@/components/shared/UnsavedChangesDialog'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { useUnsavedGuard } from '@/hooks/useUnsavedGuard'
import { apiFetch, API_URL } from '@/lib/api'
import { invalidateLotQualityCaches, invalidateStockCaches, STOCK_QUERY_FRESHNESS } from '@/lib/cache-sync'
import { postEmail } from '@/lib/email'
import { SendEmailDialog } from '@/components/email/SendEmailDialog'
import {
  SoumissionLotPicker,
  buildSoumissionLotQuery,
  type EligibleLot,
  type LotBloque,
} from '@/components/qualite/SoumissionLotPicker'
import {
  CycleCard,
  ETAPE_LOT_META,
  EtapeLotPill,
  LotCycleFooter,
  RcMenuButton,
  RefusClientDialog,
  natureEnAttente,
  SANS_SOUMISSIONS,
  type AttenduLot,
  type ClientRc,
  type EtapeLot,
  type GesteLot,
  type NatureSoumission,
  type PrealableLot,
  type RelanceClientLot,
  type RelanceEnnoblisseurLot,
  type SoumissionsLot,
} from '@/components/qualite/LotCycle'
import { MailMenuButton, type MailChoix } from '@/components/email/MailMenuButton'
import { FiniRollIcon } from '@/components/icons/FiniRollIcon'
import { JournalLotTab } from '@/components/qualite/JournalLot'
import { SmartSearchInput, filterRowsByTags, type SearchTagDef } from '@/components/stock/SmartSearchInput'
import { useHasPermission } from '@/contexts/PermissionsContext'
import { fmtNum } from '@/lib/format'
import { formatHfsqlDate } from '@/lib/dates'
import { SchemaControle, type SchemaKind } from '@/components/qualite/SchemaControle'
import { cn } from '@/lib/utils'
import { RappelButton } from '@/components/rappels/RappelButton'

// ── Types ────────────────────────────────────────────────

type Etat = 1 | 2 | 3 | 4 | 5

interface ListRow {
  IDsuivilot: number
  lot: string
  sous_traitant_nom: string
  IDetatLot: number | null
  etat_libelle: string | null
  /** Computed step (LIVA #1304); null on a lot tied to no dye order. */
  etape?: EtapeLot | null
  /** A validated lot still owes a client its rapport de contrôle. */
  rc_a_envoyer?: boolean
  /** Red card (§41, red only since 2026-12-02): the lot's relance is due (API urgenceLot). */
  urgence?: { niveau: 'rouge'; raison: string } | null
  date: string | null
}

interface QualityEntry {
  source: string
  author: string
  text: string
}

interface PieceRow {
  IDstock_fini: number
  numero: string
  poids: number
  metrage: number
  rdt: number | null
  valid: boolean | null
  quality: QualityEntry[]
  /** The roll's own note (stock_fini.observations), edited by « Valider sans contrôle ». */
  observations?: string
  second_choix?: boolean
  expedie?: boolean
}

interface ClientInfo {
  IDcommande_client: number
  IDclient: number
  nom: string
  numero: string | null
  ref_client: string | null
}

interface RepriseLot {
  id: number
  rang: number
  statut: 'ouverte' | 'close'
  origine: 'geste' | 'historique'
  motif: string | null
  envoye_le: string | null
  envoye_par: string | null
  retour_le: string | null
  retour_par: string | null
  lot_saisi: string | null
  rouleaux: number
}

/** One earlier pass of the lot (API lib/reprises.ts passesDuLot, 2026-12-10):
 *  both controls as they stood before the reprise that ended it. */
interface PasseLot {
  /** 0 = « 1re passe », n = « Reprise n ». */
  passe: number
  /** 'YYYY-MM-DD': the reprise that ended it was opened. */
  finLe: string | null
  mesures: {
    laize_sst: number; laizeutile_sst: number; poids_sst: number
    stabh_sst: number | null; stabl_sst: number | null; vrillage_sst: number | null
    laize_tirelle: number; laizeutile_tirelle: number; poids_tirelle: number
    stabh_tirelle: number | null; stabl_tirelle: number | null; vrillage_tirelle: number | null
    allongementh_tirelle: number | null; allongementl_tirelle: number | null
    coloris_tirelle: 'conforme' | 'ecart' | null
  }
  /** The rolls its reprise took back: before, and after when back (absent on an older API). */
  pieces?: PiecePasse[]
}

interface PiecePasse {
  idstock_fini: number
  numero: string
  poids: number
  metrage: number
  poidsApres: number | null
  metrageApres: number | null
}

const libellePasse = (passe: number) => (passe <= 0 ? '1re passe' : `Reprise ${passe}`)

interface SuiviLotDetail {
  IDsuivilot: number
  lot: string
  DATE: string | null
  IDcommande_sous_traitant: number
  IDligne_commande_sous_traitant: number
  IDsous_traitant: number
  date_commande: string | null
  reference: string
  coloris: string
  commentaire: string
  laize_demandee: number
  poids_demande: number
  rendement_demande: number
  freinte_demandee: number
  stabH_demandee: number
  stabL_demandee: number
  laize_sst: number
  poids_sst: number
  rendement_sst: number
  freinte_sst: number
  /** NULL = not measured, 0 is a measure (#1358). */
  stabH_sst: number | null
  stabL_sst: number | null
  laize_tirelle: number
  poids_tirelle: number
  rendement_tirelle: number
  stabH_tirelle: number | null
  stabL_tirelle: number | null
  /** Vrillage in % (LIVA #1332): null = not measured, 0 is a measure. Absent on an older API. */
  vrillage_sst?: number | null
  vrillage_tirelle?: number | null
  /** In tolerance up to this %, included. */
  vrillage_max?: number
  /** Allongement H / L in % on the tirelle (2026-11-10, Malterre only): null = not
   *  measured, 0 is a measure. Absent on an older API. */
  allongementH_tirelle?: number | null
  allongementL_tirelle?: number | null
  /** The fiche's « Allongement H / L » min · max; 0 = no bound. */
  allongement_tolerance?: { h: { min: number; max: number }; l: { min: number; max: number } }
  /** Laize utile (LIVA #1448), both sides: 0 = not measured, like the laize hors
   *  tout. Absent on an older API. */
  laizeUtile_sst?: number
  laizeUtile_tirelle?: number
  /** The fiche's laize utile min · max; 0 = no bound. */
  laize_utile_tolerance?: { min: number; max: number }
  /** Malterre's coloris check against the rond 0 (LIVA #1332). Absent on an older API. */
  coloris_tirelle?: 'conforme' | 'ecart' | null
  coloris_controle?: ColorisControle
  /** Where the lab tablet (apps/tirelle) stands on the lot; null = not in the lab. */
  labo?: { etape: string | null; libelle: string; termine_le: string | null } | null
  observations: string
  emplacement_tirelle: string
  IDetatLot: number | null
  etat_libelle: string | null
  /** The lot's reprises at the dyer, oldest first (absent on an older API). */
  reprises?: RepriseLot[]
  /** Its EARLIER passes, oldest first; the current pass is the fields above (absent on an older API). */
  passes?: PasseLot[]
  pieces: PieceRow[]
  moyenne_rdt: number | null
  rendement_mini: number | null
  rendement_maxi: number | null
  ref_bounds: RefBounds
  /** Client orders served by the lot, read from its pieces (#1249) — several
   *  when one sst order feeds more than one client order. */
  clients: ClientInfo[]
  // The lot's cycle (LIVA #1304) — absent on an older API.
  etape?: EtapeLot | null
  /** What still blocks « Valider le lot », in order. */
  prealables?: string[]
  /** The same with whose move each is (Journal tab, 2026-11-10). */
  prealables_detail?: PrealableLot[]
  /** The step the flow waits for and since when (2026-11-05). */
  attendu?: AttenduLot | null
  /** The lot came back from the dyer (false: it exists through its coloris soumission, LIVA #1313). */
  recu?: boolean
  /** Coloris (before the stenter) and stabilités soumissions (LIVA #1313). */
  soumissions?: SoumissionsLot
  /** 'YYYY-MM-DD': the « coloris validé » mailed to the dyer. */
  /** The client's answer to a soumission is waited: « Relancer le client » (API relanceClientDuDetail). */
  relance_client?: RelanceClientLot | null
  /** A received lot waits for the dyer's controls: « Relancer l'ennoblisseur » (API relanceEnnoblisseurDuDetail). */
  relance_ennoblisseur?: RelanceEnnoblisseurLot | null
  ok_ramer_le?: string | null
  /** The controls the lot's reference asks (Finis › Références, 2026-10-26). Absent = both. */
  controles?: {
    ennoblisseur: boolean
    malterre: boolean
    /** Per measure (#1345); absent from an older API = all asked. */
    mesures?: Record<'ennoblisseur' | 'malterre', { laize: boolean; laizeUtile?: boolean; poids: boolean; stabilites: boolean; vrillage?: boolean; allongement?: boolean }>
  }
  /** The clients its pieces are affected to: the rapport de contrôle's recipients. */
  clients_rc?: ClientRc[]
}

interface LotColoris {
  idsuivilot: number
  lot: string
  date: string | null
  verdict: 'conforme' | 'ecart' | null
}

interface ColorisControle {
  /** The lot owes the check: dyed fini and not the rond 0. */
  demande: boolean
  /** The first lot of this ref + coloris: its round is the reference in the binder. */
  rond0: { idsuivilot: number; lot: string; date: string | null } | null
  est_rond0: boolean
  /** Last lots of the ref + coloris, newest first. */
  historique: LotColoris[]
}

interface RefBounds {
  /** The laize hors tout (laizeHT). */
  laize_min: number
  laize_max: number
  /** The laize utile (#1448), merged in from laize_utile_tolerance. */
  laize_utile_min?: number
  laize_utile_max?: number
  poids_min: number
  poids_max: number
  stab_hauteur: number
  stab_largeur: number
}

interface DocRow {
  IDged: number
  nom: string | null
  commentaire: string | null
  IDtype_doc: number
  type_nom: string | null
}

type StatusFilter = 'en_cours' | 'termine' | 'tous'

// État metadata — shared by the list-card icon and the footer pill.
const ETAT_META: Record<Etat, {
  label: string
  icon: typeof Clock
  solidBg: string
  iconColor: string
}> = {
  1: { label: 'En contrôle', icon: Clock, solidBg: 'bg-primary border-primary', iconColor: 'text-primary' },
  2: { label: 'En reprise', icon: RotateCcw, solidBg: 'bg-orange-500 border-orange-500', iconColor: 'text-orange-600' },
  3: { label: 'Validé', icon: CheckCircle2, solidBg: 'bg-success border-success', iconColor: 'text-green-600' },
  4: { label: 'Expédié', icon: Truck, solidBg: 'bg-blue-500 border-blue-500', iconColor: 'text-blue-600' },
  5: { label: 'Attente Client', icon: User, solidBg: 'bg-violet-500 border-violet-500', iconColor: 'text-violet-600' },
}
const ETAT_ORDER: Etat[] = [1, 2, 3, 4, 5]

// The responsable qualité's only two manual verdicts. Other états are
// system-driven (reception → 1, soumission → 5, rework re-reception → 1).
const ETAT_ACTIONS: Etat[] = [3, 2] // Valider, Reprendre

function etatOf(id: number | null | undefined): Etat | null {
  const v = Number(id)
  return ETAT_ORDER.includes(v as Etat) ? (v as Etat) : null
}

const FILTERS: { key: StatusFilter; label: string }[] = [
  { key: 'en_cours', label: 'En cours' },
  { key: 'termine', label: 'Terminé' },
  { key: 'tous', label: 'Tous' },
]

// Editable Contrôles draft — strings so inputs allow free typing / empty.
interface EditState {
  laize_sst: string
  poids_sst: string
  rendement_sst: string
  stabH_sst: string
  stabL_sst: string
  laize_tirelle: string
  poids_tirelle: string
  rendement_tirelle: string
  stabH_tirelle: string
  stabL_tirelle: string
  vrillage_sst: string
  vrillage_tirelle: string
  allongementH_tirelle: string
  allongementL_tirelle: string
  laizeUtile_sst: string
  laizeUtile_tirelle: string
  coloris_tirelle: '' | 'conforme' | 'ecart'
  observations: string
  emplacement_tirelle: string
}

function numStr(v: number): string {
  return v === 0 ? '' : String(v)
}

/** A stabilité: only null (not measured) is empty, 0 is a measure (#1358). */
function stabStr(v: number | null): string {
  return v == null ? '' : String(v)
}

function snapshotEdit(d: SuiviLotDetail): EditState {
  return {
    laize_sst: numStr(d.laize_sst),
    poids_sst: numStr(d.poids_sst),
    rendement_sst: numStr(d.rendement_sst),
    stabH_sst: stabStr(d.stabH_sst),
    stabL_sst: stabStr(d.stabL_sst),
    laize_tirelle: numStr(d.laize_tirelle),
    poids_tirelle: numStr(d.poids_tirelle),
    rendement_tirelle: numStr(d.rendement_tirelle),
    stabH_tirelle: stabStr(d.stabH_tirelle),
    stabL_tirelle: stabStr(d.stabL_tirelle),
    // 0 is a real vrillage: only null (not measured) is empty.
    vrillage_sst: d.vrillage_sst == null ? '' : String(d.vrillage_sst),
    vrillage_tirelle: d.vrillage_tirelle == null ? '' : String(d.vrillage_tirelle),
    // 0 is a real allongement too: only null is empty.
    allongementH_tirelle: d.allongementH_tirelle == null ? '' : String(d.allongementH_tirelle),
    allongementL_tirelle: d.allongementL_tirelle == null ? '' : String(d.allongementL_tirelle),
    laizeUtile_sst: numStr(d.laizeUtile_sst ?? 0),
    laizeUtile_tirelle: numStr(d.laizeUtile_tirelle ?? 0),
    coloris_tirelle: d.coloris_tirelle ?? '',
    observations: d.observations ?? '',
    emplacement_tirelle: d.emplacement_tirelle ?? '',
  }
}

// ── Page ─────────────────────────────────────────────────

export function QualiteSuiviLots() {
  const queryClient = useQueryClient()
  // Only the responsable qualité (and admins) can interact — everyone else
  // sees the screen read-only (no Modifier, no status change).
  const canManage = useHasPermission('responsable_qualite')
  // LIVA #1419: a lot the controls will never come for, validated anyway.
  const canSansControle = useHasPermission('valider_lot_sans_controle')
  // Deep link ?lot=<IDsuivilot>[&statut=en_cours|termine|tous]: the link names the
  // list holding the lot, or the lot is not in it and the first row steals the
  // selection. Without `statut`: « Terminés » (Qualité › Analyse links validated lots);
  // Sous-traitants › Ennoblissement links its open lots with statut=en_cours.
  const [searchParams, setSearchParams] = useSearchParams()
  const linkedLotId = (() => {
    const raw = parseInt(searchParams.get('lot') ?? '', 10)
    return isNaN(raw) || raw <= 0 ? null : raw
  })()
  const linkedStatut = searchParams.get('statut')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(
    linkedLotId === null ? 'en_cours'
      : linkedStatut === 'en_cours' || linkedStatut === 'tous' ? linkedStatut
      : 'termine',
  )
  const [searchQuery, setSearchQuery] = useState('')
  // Counter-pill toggles (mps_designer §41) and the search-bar step tag (one at a time).
  const [rougeOn, setRougeOn] = useState(false)
  const [activeTags, setActiveTags] = useState<string[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(linkedLotId)
  useEffect(() => {
    if (searchParams.has('lot') || searchParams.has('statut')) {
      const next = new URLSearchParams(searchParams)
      next.delete('lot')
      next.delete('statut')
      setSearchParams(next, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [isEditing, setIsEditing] = useState(false)
  const [graphOpen, setGraphOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<'controles' | 'documents' | 'actions' | 'journal'>('controles')
  const [edit, setEdit] = useState<EditState | null>(null)
  const originalRef = useRef<EditState | null>(null)

  // ── Queries ─────────────────────────────────────────────
  const {
    data: lots,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ['suivi-lots', statusFilter],
    queryFn: () => apiFetch<ListRow[]>(`/suivi-lots?status=${statusFilter}`),
  })

  const { data: detail, isLoading: detailLoading, isError: detailError } = useQuery({
    queryKey: ['suivi-lot', selectedId],
    queryFn: () => apiFetch<SuiviLotDetail>(`/suivi-lots/${selectedId}`),
    enabled: selectedId !== null,
  })

  const invalidateAll = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['suivi-lots'] })
    queryClient.invalidateQueries({ queryKey: ['suivi-lot', selectedId] })
  }, [queryClient, selectedId])

  // ── Edit lifecycle ──────────────────────────────────────
  const startEdit = useCallback(() => {
    if (!detail) return
    const snap = snapshotEdit(detail)
    setEdit(snap)
    originalRef.current = snap
    setActiveTab('controles')
    setIsEditing(true)
  }, [detail])

  const cancelEdit = useCallback(() => {
    setIsEditing(false)
    setEdit(null)
    originalRef.current = null
  }, [])

  const isDirty = useMemo(() => {
    if (!isEditing || !edit || !originalRef.current) return false
    return JSON.stringify(edit) !== JSON.stringify(originalRef.current)
  }, [isEditing, edit])

  const setEditField = useCallback(<K extends keyof EditState>(key: K, value: string) => {
    setEdit((prev) => (prev ? { ...prev, [key]: value } : prev))
  }, [])

  // ── Mutations ───────────────────────────────────────────
  const saveMut = useMutation({
    mutationFn: () => {
      if (!edit) throw new Error('no edit state')
      return apiFetch(`/suivi-lots/${selectedId}`, {
        method: 'PUT',
        body: JSON.stringify({
          laize_sst: edit.laize_sst,
          poids_sst: edit.poids_sst,
          rendement_sst: edit.rendement_sst,
          stabH_sst: edit.stabH_sst,
          stabL_sst: edit.stabL_sst,
          laize_tirelle: edit.laize_tirelle,
          poids_tirelle: edit.poids_tirelle,
          rendement_tirelle: edit.rendement_tirelle,
          stabH_tirelle: edit.stabH_tirelle,
          stabL_tirelle: edit.stabL_tirelle,
          vrillage_sst: edit.vrillage_sst,
          vrillage_tirelle: edit.vrillage_tirelle,
          allongementH_tirelle: edit.allongementH_tirelle,
          allongementL_tirelle: edit.allongementL_tirelle,
          laizeUtile_sst: edit.laizeUtile_sst,
          laizeUtile_tirelle: edit.laizeUtile_tirelle,
          coloris_tirelle: edit.coloris_tirelle || null,
          observations: edit.observations,
          emplacement_tirelle: edit.emplacement_tirelle,
        }),
      })
    },
    onSuccess: () => {
      invalidateAll()
      setIsEditing(false)
      setEdit(null)
      originalRef.current = null
    },
  })

  // Validating the last open lot of a dye order leaves it « À clôturer »: the API names that order and
  // the screen asks whether to close it (LIVA #1427). Kept apart from the selection, which moves on
  // once the validated lot leaves « En cours ».
  const [commandeACloturer, setCommandeACloturer] = useState<number | null>(null)
  const clotureMut = useMutation({
    mutationFn: (id: number) =>
      apiFetch(`/commandes-sous-traitant/${id}/etat`, { method: 'PUT', body: JSON.stringify({ est_soldee: 1 }) }),
    onSuccess: () => { invalidateLotQualityCaches(queryClient); setCommandeACloturer(null) },
  })
  const proposerCloture = useCallback((r: { commande_a_cloturer?: number | null } | undefined) => {
    if (r?.commande_a_cloturer) { clotureMut.reset(); setCommandeACloturer(r.commande_a_cloturer) }
  }, [clotureMut])

  // Reprendre asks its motif first (RepriseMotifDialog): a reprise is recorded.
  const [repriseOpen, setRepriseOpen] = useState(false)
  const etatMut = useMutation({
    mutationFn: ({ etat, motif, nature }: { etat: Etat; motif?: string; nature?: 'rame' | 'teinture' }) =>
      apiFetch<{ commande_a_cloturer?: number | null }>(`/suivi-lots/${selectedId}/etat`, {
        method: 'POST',
        body: JSON.stringify({ etat, motif, nature }),
      }),
    // Valider/Reprendre changes lot état and (on Reprendre) flags the lot's
    // rolls — both surface on Sous-traitants › Commandes, so refresh both
    // screens, not just this one.
    onSuccess: (r) => { invalidateLotQualityCaches(queryClient); setRepriseOpen(false); proposerCloture(r) },
  })

  // The client's answer to the soumission waiting for it (LIVA #1304; coloris or
  // stabilités since #1313): a refusal asks why.
  const [refusOpen, setRefusOpen] = useState(false)
  // The « coloris validé » mail to the dyer (LIVA #1313).
  const [okRamerOpen, setOkRamerOpen] = useState(false)
  // « Relancer le client »: the relance mail of a soumission whose answer is waited (2026-11-27).
  const [relanceClientOpen, setRelanceClientOpen] = useState(false)
  // « Relancer l'ennoblisseur »: the relance mail for the dyer's controls of a received lot (same day).
  const [relanceEnnoblisseurOpen, setRelanceEnnoblisseurOpen] = useState(false)
  const natureReponse: NatureSoumission = (detail?.etape && natureEnAttente(detail.etape)) ?? 'stabilites'
  const reponseMut = useMutation({
    mutationFn: (p: { accepte: boolean; commentaire?: string }) =>
      apiFetch(`/suivi-lots/${selectedId}/reponse-client`, { method: 'POST', body: JSON.stringify({ ...p, nature: natureReponse }) }),
    onSuccess: (_r, p) => {
      invalidateLotQualityCaches(queryClient)
      setRefusOpen(false)
      // A coloris accepted before the reception goes straight on to the dyer's
      // mail; cancelling it leaves the step « Coloris validé, à transmettre ».
      if (p.accepte && natureReponse === 'coloris' && !detail?.recu) setOkRamerOpen(true)
    },
  })
  // « Valider sans contrôle » (LIVA #1419): motif + the rolls' 2e choix and notes, one save.
  const [sansControleOpen, setSansControleOpen] = useState(false)
  const sansControleMut = useMutation({
    mutationFn: (p: SansControlePayload) =>
      apiFetch<{ commande_a_cloturer?: number | null }>(`/suivi-lots/${selectedId}/valider-sans-controle`, { method: 'POST', body: JSON.stringify(p) }),
    onSuccess: (r) => {
      invalidateLotQualityCaches(queryClient)
      invalidateStockCaches(queryClient)
      setSansControleOpen(false)
      proposerCloture(r)
    },
  })
  const onGeste = useCallback((g: GesteLot) => {
    etatMut.reset()
    reponseMut.reset()
    if (g === 'valider') etatMut.mutate({ etat: 3 })
    else if (g === 'valider_sans_controle') { sansControleMut.reset(); setSansControleOpen(true) }
    else if (g === 'reprendre') setRepriseOpen(true)
    else if (g === 'accepte') reponseMut.mutate({ accepte: true })
    else if (g === 'ok_ramer') setOkRamerOpen(true)
    else if (g === 'relance_client') setRelanceClientOpen(true)
    else if (g === 'relance_ennoblisseur') setRelanceEnnoblisseurOpen(true)
    else setRefusOpen(true)
  }, [etatMut, reponseMut, sansControleMut])
  // A refused lot is taken back for the client's reason — a refused coloris re-dyes it.
  const soumissions = detail?.soumissions ?? SANS_SOUMISSIONS
  const refusColoris = soumissions.coloris.reponse && !soumissions.coloris.reponse.accepte ? soumissions.coloris.reponse : null
  const refus = detail?.etape === 'refuse_client'
    ? (refusColoris ?? (soumissions.stabilites.reponse && !soumissions.stabilites.reponse.accepte ? soumissions.stabilites.reponse : null))
    : null
  const motifReprise = refus?.commentaire ? `Refus client : ${refus.commentaire}` : ''
  // « Reprendre » asks rame or teinture only where the coloris is a matter (the client checks it).
  const repriseAvecNature = !!(soumissions.coloris.requise || soumissions.coloris.envoyee_le)
  const repriseNatureInitiale: 'rame' | 'teinture' = detail?.etape === 'refuse_client' && refusColoris ? 'teinture' : 'rame'

  // Soumission — the dye order's endpoints, narrowed to this lot (the picker
  // still names the client order and why a lot cannot go, LIVA #1302).
  const cmdId = detail?.IDcommande_sous_traitant ?? 0
  const { data: soumissionData } = useQuery<{ lots: EligibleLot[]; bloques?: LotBloque[] }>({
    queryKey: ['commande-sst-lots-eligibles', cmdId],
    queryFn: () => apiFetch(`/commandes-sous-traitant/${cmdId}/soumission/lots-eligibles`),
    enabled: canManage && cmdId > 0 && !isEditing,
    ...STOCK_QUERY_FRESHNESS,
  })
  const lotCourant = (detail?.lot ?? '').trim()
  const recu = detail?.recu ?? true
  // Which soumission the header button sends (LIVA #1313): the coloris while it
  // is the matter (asked and never sent, or re-dyed), else the stabilités.
  const natureSoumission: NatureSoumission =
    !recu || detail?.etape === 'coloris_a_soumettre' || detail?.etape === 'coloris_soumis' ? 'coloris' : 'stabilites'
  const soumissionLots = (soumissionData?.lots ?? [])
    .filter((l) => l.natures.includes(natureSoumission))
    .flatMap((l): EligibleLot[] => {
      if (recu) return l.kind === 'received' && l.lot.trim() === lotCourant ? [l] : []
      // Not received: the dyer line's coloris candidate, under this lot's number.
      return l.kind === 'manual' && l.ligneId === detail?.IDligne_commande_sous_traitant
        ? [{ ...l, kind: 'received', lot: lotCourant, key: `${l.key}|${lotCourant}` }]
        : []
    })
  const soumissionBloques = recu ? (soumissionData?.bloques ?? []).filter((b) => b.lot.trim() === lotCourant) : []
  const [soumissionPickerOpen, setSoumissionPickerOpen] = useState(false)
  // The lot being submitted, its dye order and which soumission.
  const [soumissionLot, setSoumissionLot] = useState<{ lot: EligibleLot; cmd: number; nature: NatureSoumission } | null>(null)
  // « Soumettre un coloris »: a lot the dyer announces, not received yet (LIVA #1313).
  const [colorisPickerOpen, setColorisPickerOpen] = useState(false)
  const { data: colorisCandidats } = useQuery<EligibleLot[]>({
    queryKey: ['suivi-lots-soumission-coloris'],
    queryFn: () => apiFetch('/suivi-lots/soumission-coloris/candidats'),
    enabled: canManage && colorisPickerOpen,
    ...STOCK_QUERY_FRESHNESS,
  })
  // Rapport de contrôle: the client it goes to.
  const [rcClient, setRcClient] = useState<ClientRc | null>(null)

  // ── Guard ───────────────────────────────────────────────
  const guard = useUnsavedGuard({
    isDirty,
    save: async () => {
      await saveMut.mutateAsync()
    },
    onDiscard: cancelEdit,
  })

  const handleSelect = useCallback(
    (id: number) => {
      guard.guardAction(() => {
        setIsEditing(false)
        setEdit(null)
        originalRef.current = null
        setSelectedId(id)
      })
    },
    [guard],
  )

  const handleBack = useCallback(() => {
    guard.guardAction(() => {
      setIsEditing(false)
      setEdit(null)
      originalRef.current = null
      setSelectedId(null)
    })
  }, [guard])

  const handleStatusFilter = useCallback(
    (f: StatusFilter) => {
      guard.guardAction(() => {
        setIsEditing(false)
        setEdit(null)
        originalRef.current = null
        setStatusFilter(f)
        setSelectedId(null)
      })
    },
    [guard],
  )

  // ── Filtering + auto-select ─────────────────────────────
  // The red counter pill (§41) counts the status filter's list; its toggle disarms when the bucket
  // empties (the pill is hidden at 0, an armed empty filter would strand the user).
  const rougeCount = useMemo(() => (lots ?? []).filter((l) => l.urgence).length, [lots])
  const rougeActive = rougeOn && rougeCount > 0
  // The open lot's card is red: its overdue step also marks the header's mail / rapport buttons.
  const lotRouge = !!lots?.find((l) => l.IDsuivilot === selectedId)?.urgence
  // Step tags, counted over the status filter's list without the free text (the text typed to
  // find a tag would otherwise narrow the list it is counted on).
  const tags = useMemo(() => lotTags(lots ?? []), [lots])

  const filtered = useMemo(() => {
    if (!lots) return []
    const q = searchQuery.trim().toLowerCase()
    let out = !q ? lots : lots.filter((l) => {
      const e = etatOf(l.IDetatLot)
      const uiLabel = l.etape ? ETAPE_LOT_META[l.etape].label : e ? ETAT_META[e].label : ''
      return [l.lot, l.sous_traitant_nom, l.etat_libelle ?? '', uiLabel, l.rc_a_envoyer ? 'rapport à envoyer' : '']
        .join(' ')
        .toLowerCase()
        .includes(q)
    })
    if (rougeActive) out = out.filter((l) => l.urgence)
    return filterRowsByTags(out, activeTags, tags)
  }, [lots, searchQuery, rougeActive, activeTags, tags])

  // Keep the selection valid against the (search-filtered) list. Skip while
  // editing so we never discard unsaved changes.
  useAutoSelectFirst({
    rows: filtered,
    selectedId,
    getId: (l) => l.IDsuivilot,
    select: setSelectedId,
    // isLoading: the list is [] until it arrives — a linked lot must survive it.
    suspended: isEditing || isLoading,
  })

  // A deep-linked lot (?lot=) must also show in the LEFT list: scroll its card
  // to the top once the list holds it (same rule as Clients › Commandes).
  const deepLinkRef = useRef<number | null>(linkedLotId)
  useEffect(() => {
    const id = deepLinkRef.current
    if (id === null || isLoading || !lots) return
    deepLinkRef.current = null
    if (!filtered.some((l) => l.IDsuivilot === id)) return
    requestAnimationFrame(() => document.querySelector(`[data-suivilot="${id}"]`)?.scrollIntoView({ block: 'start' }))
  }, [lots, isLoading, filtered])

  // ── Render ──────────────────────────────────────────────
  return (
    <>
      <MasterDetailLayout
        hasSelection={selectedId !== null}
        onBack={handleBack}
        sidebarTitle="Contrôles"
        list={
          <LotList
            rows={filtered}
            totalCount={lots?.length ?? 0}
            isLoading={isLoading}
            isError={isError}
            selectedId={selectedId}
            onSelect={handleSelect}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            tags={tags}
            activeTags={activeTags}
            onActiveTagsChange={(keys) => setActiveTags(keys.slice(-1))}
            rougeCount={rougeCount}
            rougeOn={rougeActive}
            onToggleRouge={() => setRougeOn((v) => !v)}
            statusFilter={statusFilter}
            onStatusFilterChange={handleStatusFilter}
            onSoumettreColoris={canManage && !isEditing ? () => setColorisPickerOpen(true) : undefined}
          />
        }
        detailHeader={
          detail ? (
            <LotDetailHeader
              detail={detail}
              rouge={lotRouge}
              isEditing={isEditing}
              saving={saveMut.isPending}
              canManage={canManage}
              onStartEdit={startEdit}
              onCancelEdit={cancelEdit}
              onSave={() => saveMut.mutate()}
              onOpenGraph={() => setGraphOpen(true)}
              soumissionCount={soumissionLots.length + soumissionBloques.length}
              natureSoumission={natureSoumission}
              onSoumettre={() => setSoumissionPickerOpen(true)}
              onOkRamer={() => setOkRamerOpen(true)}
              onRelanceClient={() => setRelanceClientOpen(true)}
              onRelanceEnnoblisseur={() => setRelanceEnnoblisseurOpen(true)}
              clientsRc={detail.clients_rc ?? []}
              onRapportControle={setRcClient}
            />
          ) : detailLoading ? (
            <div className="flex items-center justify-center h-24">
              <Loader2 className="h-6 w-6 animate-spin text-accent" />
            </div>
          ) : null
        }
        detail={
          detail ? (
            <RecapSection detail={detail} rouge={lotRouge} />
          ) : detailError && selectedId !== null ? (
            // A failed detail load used to leave the panel blank (#1264).
            <div className="flex flex-col items-center justify-center py-10 text-destructive">
              <AlertCircle className="h-6 w-6 mb-2" />
              <span className="text-sm">Erreur de chargement du lot</span>
            </div>
          ) : selectedId === null && !isLoading ? (
            <EmptyDetailState />
          ) : null
        }
        sidebar={
          detail ? (
            <LotSidebar
              detail={detail}
              isEditing={isEditing}
              edit={edit}
              canManage={canManage}
              peutSansControle={canSansControle}
              onEditField={setEditField}
              activeTab={activeTab}
              onTabChange={setActiveTab}
              onEtatChange={(e) => (e === 2 ? (etatMut.reset(), setRepriseOpen(true)) : etatMut.mutate({ etat: e }))}
              etatChanging={etatMut.isPending || reponseMut.isPending}
              onGeste={onGeste}
              cycleError={
                (etatMut.isError && !repriseOpen && etatMut.error instanceof Error ? etatMut.error.message : null)
                ?? (reponseMut.isError && !refusOpen && reponseMut.error instanceof Error ? reponseMut.error.message : null)
              }
            />
          ) : null
        }
      />

      <UnsavedChangesDialog open={guard.showDialog} onAction={guard.handleAction} isSaving={guard.isSaving} />

      <LotTrendDialog open={graphOpen} onClose={() => setGraphOpen(false)} lotId={selectedId} />

      <ConfirmDialog
        open={commandeACloturer !== null}
        variant="default"
        title={`Clôturer la commande ${commandeACloturer ?? ''}`}
        description="Tous ses lots sont validés."
        confirmLabel="Clôturer"
        cancelLabel="Plus tard"
        isPending={clotureMut.isPending}
        error={clotureMut.error instanceof Error ? clotureMut.error.message : null}
        onCancel={() => setCommandeACloturer(null)}
        onConfirm={() => { if (commandeACloturer !== null) clotureMut.mutate(commandeACloturer) }}
      />

      <RepriseMotifDialog
        open={repriseOpen}
        lot={detail?.lot ?? ''}
        isPending={etatMut.isPending}
        error={etatMut.error instanceof Error ? etatMut.error.message : null}
        initialMotif={motifReprise}
        avecNature={repriseAvecNature}
        initialNature={repriseNatureInitiale}
        onCancel={() => setRepriseOpen(false)}
        onConfirm={(motif, nature) => etatMut.mutate({ etat: 2, motif, nature })}
      />

      <ValiderSansControleDialog
        open={sansControleOpen}
        lot={detail?.lot ?? ''}
        pieces={detail?.pieces ?? []}
        isPending={sansControleMut.isPending}
        error={sansControleMut.error instanceof Error ? sansControleMut.error.message : null}
        onCancel={() => setSansControleOpen(false)}
        onConfirm={(p) => sansControleMut.mutate(p)}
      />

      <RefusClientDialog
        open={refusOpen}
        lot={detail?.lot ?? ''}
        nature={natureReponse}
        recu={recu}
        isPending={reponseMut.isPending}
        error={reponseMut.error instanceof Error ? reponseMut.error.message : null}
        onCancel={() => setRefusOpen(false)}
        onConfirm={(commentaire) => reponseMut.mutate({ accepte: false, commentaire })}
      />

      <SoumissionLotPicker
        open={soumissionPickerOpen}
        lots={soumissionLots}
        bloques={soumissionBloques}
        title={natureSoumission === 'coloris' ? 'Soumettre le coloris au client' : 'Soumettre les stabilités au client'}
        onClose={() => setSoumissionPickerOpen(false)}
        onSelect={(l) => { setSoumissionLot({ lot: l, cmd: cmdId, nature: natureSoumission }); setSoumissionPickerOpen(false) }}
      />
      <SoumissionLotPicker
        open={colorisPickerOpen}
        lots={colorisCandidats ?? []}
        bloques={[]}
        title="Soumettre un coloris (avant rame)"
        intro="Le lot que l’ennoblisseur annonce (« on peut soumettre le lot MA… cde N ») : la fiche part à l’ennoblisseur, qui y joint l’échantillon et l’envoie au client. Le lot apparaît ici dès l’envoi."
        onClose={() => setColorisPickerOpen(false)}
        onSelect={(l) => {
          setSoumissionLot({ lot: l, cmd: l.idcommande_sous_traitant ?? 0, nature: 'coloris' })
          setColorisPickerOpen(false)
        }}
      />
      {soumissionLot && soumissionLot.cmd > 0 && (
        <SendEmailDialog
          open
          onClose={() => setSoumissionLot(null)}
          title={soumissionLot.nature === 'coloris' ? 'Envoyer la soumission coloris' : undefined}
          contextLabel={`Lot ${soumissionLot.lot.lot} · ${soumissionLot.lot.client_nom}`}
          queryKey={['commande-sst-soumission-email-defaults', soumissionLot.cmd, soumissionLot.lot.key, soumissionLot.lot.lot, soumissionLot.nature]}
          loadDefaults={() => apiFetch(`/commandes-sous-traitant/${soumissionLot.cmd}/soumission/email-defaults?${buildSoumissionLotQuery(soumissionLot.lot, soumissionLot.nature)}`)}
          pdfUrl={`${API_URL}/commandes-sous-traitant/${soumissionLot.cmd}/soumission/pdf?${buildSoumissionLotQuery(soumissionLot.lot, soumissionLot.nature)}`}
          pdfAttachmentLabel={`soumission-${soumissionLot.nature === 'coloris' ? 'coloris' : 'lot'}-${soumissionLot.lot.lot}.pdf`}
          // The client's rapport de contrôle rides with a stabilités soumission
          // (LIVA #1349): the server lists it only when the client is owed it.
          optionalServerAttachments={soumissionLot.nature === 'stabilites' && selectedId !== null && detail?.lot === soumissionLot.lot.lot ? [{
            id: 'rapport-controle',
            label: `rapport-controle-${soumissionLot.lot.lot}.pdf`,
            url: `${API_URL}/suivi-lots/${selectedId}/rapport-controle/pdf?client=${soumissionLot.lot.IDclient}`,
            defaultChecked: false,
          }] : undefined}
          onSend={async (p) => {
            await postEmail(`${API_URL}/commandes-sous-traitant/${soumissionLot.cmd}/soumission/email`, p, {
              includeAttachPdf: true,
              extraBody: {
                ref_fini: soumissionLot.lot.IDref_fini,
                coloris: soumissionLot.lot.IDColoris,
                lot: soumissionLot.lot.lot,
                commande_client: soumissionLot.lot.IDcommande_client,
                nature: soumissionLot.nature,
                attach_rc: p.optionalAttachments?.['rapport-controle'] === true,
              },
            })
            // The lot moves to « soumis » here and on the dye order (a coloris one is created).
            invalidateLotQualityCaches(queryClient)
            queryClient.invalidateQueries({ queryKey: ['suivi-lots-soumission-coloris'] })
            queryClient.invalidateQueries({ queryKey: ['commande-sst-journal', soumissionLot.cmd] })
          }}
        />
      )}
      {selectedId !== null && okRamerOpen && (
        <SendEmailDialog
          open
          onClose={() => setOkRamerOpen(false)}
          title="Transmettre la validation du coloris"
          contextLabel={`Lot ${detail?.lot ?? ''}`}
          queryKey={['suivi-lot-ok-ramer-email-defaults', selectedId]}
          loadDefaults={() => apiFetch(`/suivi-lots/${selectedId}/ok-ramer/email-defaults`)}
          onSend={async (p) => {
            await postEmail(`${API_URL}/suivi-lots/${selectedId}/ok-ramer/email`, p)
            invalidateLotQualityCaches(queryClient)
          }}
        />
      )}
      {selectedId !== null && relanceClientOpen && (
        <SendEmailDialog
          open
          onClose={() => setRelanceClientOpen(false)}
          title="Relancer le client"
          contextLabel={`Lot ${detail?.lot ?? ''}`}
          queryKey={['suivi-lot-relance-client-email-defaults', selectedId, detail?.relance_client?.nombre ?? 0]}
          loadDefaults={() => apiFetch(`/suivi-lots/${selectedId}/relance-client/email-defaults`)}
          onSend={async (p) => {
            await postEmail(`${API_URL}/suivi-lots/${selectedId}/relance-client/email`, p)
            // The lot is calm again until the relance day chosen, here and on its dye order.
            invalidateLotQualityCaches(queryClient)
            queryClient.invalidateQueries({ queryKey: ['commande-sst-journal', cmdId] })
          }}
        />
      )}
      {selectedId !== null && relanceEnnoblisseurOpen && (
        <SendEmailDialog
          open
          onClose={() => setRelanceEnnoblisseurOpen(false)}
          title="Relancer l’ennoblisseur"
          contextLabel={`Lot ${detail?.lot ?? ''}`}
          queryKey={['suivi-lot-relance-ennoblisseur-email-defaults', selectedId, detail?.relance_ennoblisseur?.nombre ?? 0]}
          loadDefaults={() => apiFetch(`/suivi-lots/${selectedId}/relance-ennoblisseur/email-defaults`)}
          onSend={async (p) => {
            await postEmail(`${API_URL}/suivi-lots/${selectedId}/relance-ennoblisseur/email`, p)
            // The lot is calm again for 2 working days; its dye order's journal tells the relance.
            invalidateLotQualityCaches(queryClient)
            queryClient.invalidateQueries({ queryKey: ['commande-sst-journal', cmdId] })
          }}
        />
      )}
      {selectedId !== null && rcClient && (
        <SendEmailDialog
          open
          onClose={() => setRcClient(null)}
          title="Envoyer le rapport de contrôle"
          contextLabel={`Lot ${detail?.lot ?? ''} · ${rcClient.nom}`}
          queryKey={['suivi-lot-rc-email-defaults', selectedId, rcClient.idclient]}
          loadDefaults={() => apiFetch(`/suivi-lots/${selectedId}/rapport-controle/email-defaults?client=${rcClient.idclient}`)}
          pdfUrl={`${API_URL}/suivi-lots/${selectedId}/rapport-controle/pdf?client=${rcClient.idclient}`}
          pdfAttachmentLabel={`rapport-controle-${detail?.lot ?? ''}.pdf`}
          onSend={async (p) => {
            await postEmail(`${API_URL}/suivi-lots/${selectedId}/rapport-controle/email`, p, {
              includeAttachPdf: true,
              extraBody: { client: rcClient.idclient },
            })
            invalidateLotQualityCaches(queryClient)
          }}
        />
      )}
    </>
  )
}

// ── Left list ────────────────────────────────────────────

// The card's red (mps_designer §41, raw palette): the lot's relance is due. Red only, never amber
// (Vincent 2026-12-02: red = the person can and must do something; « demain » only announced it).
const CARTE_ROUGE = {
  lisere: 'shadow-[inset_4px_0_0_0_rgb(239_68_68)]',
  selected: 'border-red-500 ring-1 ring-red-500',
  hover: 'border-border hover:border-red-500/50',
  text: 'text-red-600',
}

// Search-bar tags: one per step, in the cycle's order. « Rapport à envoyer » also holds the
// validated lots still owing a rapport de contrôle (their step reads « Validé »).
const ETAPE_TAG_ORDER: EtapeLot[] = [
  'coloris_soumis', 'reteinture', 'ok_ramer_a_envoyer', 'en_rame', 'coloris_a_soumettre',
  'attente_mesures', 'attente_tirelle', 'a_soumettre', 'soumis', 'refuse_client',
  'rc_a_envoyer', 'a_valider', 'en_reprise', 'valide',
]

function lotTags(rows: ListRow[]): SearchTagDef<ListRow>[] {
  return ETAPE_TAG_ORDER.map((etape): SearchTagDef<ListRow> => {
    const predicate = etape === 'rc_a_envoyer'
      ? (r: ListRow) => r.etape === 'rc_a_envoyer' || !!r.rc_a_envoyer
      : (r: ListRow) => r.etape === etape
    return {
      key: `etape:${etape}`,
      label: ETAPE_LOT_META[etape].label,
      renderPill: (trailing) => <EtapeLotPill etape={etape}>{trailing}</EtapeLotPill>,
      count: rows.filter(predicate).length,
      predicate,
    }
  })
}

/** The card's status pill: the computed step, else (a lot tied to no dye order) the état. */
function LotStatutPill({ row, className }: { row: ListRow; className?: string }) {
  if (row.etape) return <EtapeLotPill etape={row.etape} className={className} />
  const e = etatOf(row.IDetatLot)
  if (!e) return null
  const meta = ETAT_META[e]
  const Icon = meta.icon
  return (
    <Badge variant="outline" className={cn('text-[10px] py-0 gap-1 border text-white whitespace-nowrap', meta.solidBg, className)}>
      <Icon className="h-2.5 w-2.5" />
      {meta.label}
    </Badge>
  )
}

function LotList({
  rows,
  totalCount,
  isLoading,
  isError,
  selectedId,
  onSelect,
  searchQuery,
  onSearchChange,
  tags,
  activeTags,
  onActiveTagsChange,
  rougeCount,
  rougeOn,
  onToggleRouge,
  statusFilter,
  onStatusFilterChange,
  onSoumettreColoris,
}: {
  rows: ListRow[]
  totalCount: number
  isLoading: boolean
  isError: boolean
  selectedId: number | null
  onSelect: (id: number) => void
  searchQuery: string
  onSearchChange: (v: string) => void
  tags: SearchTagDef<ListRow>[]
  activeTags: string[]
  onActiveTagsChange: (keys: string[]) => void
  /** Red lots: the counter pill (§41). 0 hides it. */
  rougeCount: number
  rougeOn: boolean
  onToggleRouge: () => void
  statusFilter: StatusFilter
  onStatusFilterChange: (f: StatusFilter) => void
  /** « Soumettre un coloris » (LIVA #1313); absent = not allowed / edit mode. */
  onSoumettreColoris?: () => void
}) {
  return (
    <div className="flex flex-col h-full rounded-lg border shadow-sm bg-zinc-100/80">
      {/* Search + filter */}
      <div className="p-3 border-b rounded-t-lg bg-zinc-200/50 space-y-2">
        <div className="flex items-center gap-2">
          <SmartSearchInput<never, ListRow>
            className="flex-1 min-w-0"
            value={searchQuery}
            onValueChange={onSearchChange}
            tags={tags}
            activeTags={activeTags}
            onActiveTagsChange={onActiveTagsChange}
            placeholder="Rechercher un lot…"
            chipPlaceholder="Rechercher…"
          />
          {/* Counter pill: the red lots (relance due). A number-only toggle, hidden
              when there is none (mps_designer §41). */}
          {rougeCount > 0 && (
            <button
              type="button"
              onClick={onToggleRouge}
              aria-pressed={rougeOn}
              title="Lots à relancer ou à traiter maintenant"
              className={cn(
                'h-7 min-w-[1.75rem] px-1.5 inline-flex items-center justify-center rounded-md text-xs font-semibold tabular-nums border transition-colors flex-shrink-0',
                rougeOn ? 'bg-red-500 text-white border-red-500 shadow-sm' : 'bg-red-500/10 text-red-700 border-red-500/30 hover:bg-red-500/20',
              )}
            >
              {rougeCount}
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => onStatusFilterChange(opt.key)}
              className={cn(
                'px-2 py-1 text-xs rounded-md transition-colors flex-grow basis-[calc(33.333%-0.25rem)]',
                statusFilter === opt.key
                  ? 'bg-accent text-accent-foreground shadow-sm font-medium'
                  : 'text-muted-foreground hover:bg-accent/10',
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Rows */}
      <div className="flex-1 overflow-auto p-3 space-y-2 scrollbar-transparent">
        {isLoading ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-accent" />
          </div>
        ) : isError ? (
          <div className="flex flex-col items-center justify-center py-10 text-destructive">
            <AlertCircle className="h-6 w-6 mb-2" />
            <span className="text-sm">Erreur de chargement</span>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-muted-foreground">
            <ShieldCheck className="h-12 w-12 opacity-40 mb-2" />
            <span className="text-sm">Aucun lot</span>
          </div>
        ) : (
          rows.map((row) => {
            const isSelected = selectedId === row.IDsuivilot
            // Neutral by default (§41): the liseré says the lot's relance is due.
            const u = row.urgence ? CARTE_ROUGE : null
            const rcDu = !!row.rc_a_envoyer && row.etape === 'valide'
            return (
              <div
                key={row.IDsuivilot}
                data-suivilot={row.IDsuivilot}
                onClick={() => onSelect(row.IDsuivilot)}
                className={cn(
                  'p-3 border rounded-lg cursor-pointer transition-all bg-white scroll-mt-[9px]',
                  isSelected
                    ? (u?.selected ?? 'border-zinc-400 ring-1 ring-zinc-400')
                    : (u?.hover ?? 'border-border hover:border-zinc-400/60'),
                  u?.lisere,
                )}
              >
                <div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                      <span className="font-medium text-sm tabular-nums flex-shrink-0">{row.lot || '—'}</span>
                      <LotStatutPill row={row} className="ml-auto min-w-0" />
                    </div>
                    <p className="text-xs text-muted-foreground mt-1 truncate">{row.sous_traitant_nom || '—'}</p>
                    {row.urgence && u && (
                      <p className={cn('text-[11px] font-medium mt-1 truncate', u.text)} title={row.urgence.raison}>
                        {row.urgence.raison}
                      </p>
                    )}
                  </div>
                </div>
                {(row.date || rcDu || row.etape) && (
                  <div className="flex items-center gap-2 mt-1 text-[11px] text-muted-foreground">
                    {row.date ? <span>Reçu le {formatHfsqlDate(row.date)}</span> : row.etape && <span className="italic">Pas encore réceptionné</span>}
                    {rcDu && (
                      <span className="ml-auto flex-shrink-0 rounded-full border border-zinc-200 bg-zinc-100 px-1.5 text-[10px] font-medium text-zinc-700" title="Rapport de contrôle à envoyer">
                        RC à envoyer
                      </span>
                    )}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      {/* Footer count + « Soumettre un coloris »: the way a lot enters before its
          reception (§5 « + Nouveau » slot, LIVA #1313). */}
      <div className="p-3 border-t text-xs text-muted-foreground flex items-center justify-between rounded-b-lg bg-zinc-200/50">
        <span>
          {rows.length} lot{rows.length !== 1 ? 's' : ''}
          {totalCount !== rows.length ? ` / ${totalCount}` : ''}
        </span>
        {onSoumettreColoris && (
          <Button
            size="sm"
            variant="ghost"
            className="text-accent hover:text-accent hover:bg-accent/10"
            title="Soumettre au client le coloris d’un lot que l’ennoblisseur annonce, avant rame"
            onClick={onSoumettreColoris}
          >
            <Plus className="h-3.5 w-3.5 mr-1" />Soumettre un coloris
          </Button>
        )}
      </div>
    </div>
  )
}

// ── Detail header ────────────────────────────────────────

/** Today, 'YYYY-MM-DD', local. */
function aujourdhuiIso(): string {
  const t = new Date()
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}

function LotDetailHeader({
  detail,
  rouge,
  isEditing,
  saving,
  canManage,
  onStartEdit,
  onCancelEdit,
  onSave,
  onOpenGraph,
  soumissionCount,
  natureSoumission,
  onSoumettre,
  onOkRamer,
  onRelanceClient,
  onRelanceEnnoblisseur,
  clientsRc,
  onRapportControle,
}: {
  detail: SuiviLotDetail
  /** The lot's card is red (API urgenceLot): its step is overdue. */
  rouge: boolean
  isEditing: boolean
  saving: boolean
  canManage: boolean
  onStartEdit: () => void
  onCancelEdit: () => void
  onSave: () => void
  onOpenGraph: () => void
  /** Eligible + blocked soumission candidates for this lot (0 = no button). */
  soumissionCount: number
  /** What the soumission button sends: the coloris or the stabilités (LIVA #1313). */
  natureSoumission: NatureSoumission
  onSoumettre: () => void
  onOkRamer: () => void
  onRelanceClient: () => void
  onRelanceEnnoblisseur: () => void
  /** The lot's clients — the rapport de contrôle's possible recipients. */
  clientsRc: ClientRc[]
  onRapportControle: (c: ClientRc) => void
}) {
  // Every e-mail the lot can send leaves from ONE header button (Vincent 2026-11-27):
  // a menu when there are several, the mail itself when there is one. §41, red only
  // (2026-12-02): a red dot = a relance due, or a mail of ours the lot's overdue step asks for.
  const today = aujourdhuiIso()
  const mails: MailChoix[] = []
  if (soumissionCount > 0) {
    mails.push({
      key: 'soumission',
      label: natureSoumission === 'coloris' ? 'Soumettre le coloris au client' : 'Soumettre les stabilités au client',
      icon: natureSoumission === 'coloris' ? Palette : Send,
      niveau: rouge && (detail.etape === 'a_soumettre' || detail.etape === 'coloris_a_soumettre') ? 'rouge' : null,
      onSelect: onSoumettre,
    })
  }
  if (detail.etape === 'ok_ramer_a_envoyer' || detail.etape === 'en_rame') {
    mails.push({
      key: 'ok_ramer', label: 'Transmettre la validation du coloris', icon: MailCheck,
      niveau: rouge && detail.etape === 'ok_ramer_a_envoyer' ? 'rouge' : null, onSelect: onOkRamer,
    })
  }
  if (detail.relance_client) {
    mails.push({ key: 'relance_client', label: 'Relancer le client', icon: BellRing, niveau: detail.relance_client.due <= today ? 'rouge' : null, onSelect: onRelanceClient })
  }
  if (detail.relance_ennoblisseur) {
    mails.push({ key: 'relance_ennoblisseur', label: 'Relancer l’ennoblisseur', icon: BellRing, niveau: detail.relance_ennoblisseur.due <= today ? 'rouge' : null, onSelect: onRelanceEnnoblisseur })
  }
  return (
    <div className="flex-shrink-0 pt-0.5">
      <div className="flex items-center gap-3">
        <div className={cn('h-11 w-11 rounded-lg flex items-center justify-center', isEditing ? 'bg-accent/15' : 'icon-box-gold')}>
          <ShieldCheck className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-heading font-bold tracking-tight truncate">{detail.lot || `Lot #${detail.IDsuivilot}`}</h1>
            {isEditing && (
              <Badge className="bg-accent text-accent-foreground flex-shrink-0 gap-1 shadow-sm">
                <Pencil className="h-3 w-3" />
                Mode édition
              </Badge>
            )}
          </div>
          {!isEditing && (
            <div className="flex gap-1.5 mt-1 flex-wrap items-center text-sm text-muted-foreground">
              <span className="truncate">{detail.reference || '—'}</span>
              {(detail.reprises?.length ?? 0) > 0 && (
                <span
                  className="inline-flex items-center gap-0.5 rounded-full border border-orange-200 bg-orange-100 px-1.5 py-0 text-[10px] font-medium text-orange-800 flex-shrink-0"
                  title="Lot repris chez l’ennoblisseur (détail sous le récapitulatif)"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  {detail.reprises!.length > 1 ? `Repris ×${detail.reprises!.length}` : 'Repris'}
                </span>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {isEditing ? (
            <>
              <Button variant="outline" size="sm" onClick={onCancelEdit}>
                <X className="h-3.5 w-3.5 mr-1.5" />
                Annuler
              </Button>
              <Button size="sm" onClick={onSave} disabled={saving}>
                {saving ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
                Enregistrer
              </Button>
            </>
          ) : (
            <>
              <RappelButton type="lot_fini" id={detail.IDsuivilot} titre={`Lot ${detail.lot ?? ''}`} />
              <Button
                variant="outline"
                size="icon"
                className="h-9 w-9"
                title="Graphique d'évolution"
                onClick={onOpenGraph}
              >
                <LineChart className="h-4 w-4" />
              </Button>
              {canManage && <MailMenuButton mails={mails} />}
              {canManage && clientsRc.length > 0 && (
                <RcMenuButton clients={clientsRc} rouge={rouge && (detail.etape === 'rc_a_envoyer' || detail.etape === 'valide')} onSelect={onRapportControle} />
              )}
              {canManage && (
                <Button variant="gold" size="sm" onClick={onStartEdit}>
                  <Pencil className="h-3.5 w-3.5 mr-1.5" />
                  Modifier
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      <div className={cn('h-1 w-24 mt-3 rounded-full', isEditing ? 'bg-accent' : 'bg-gradient-to-r from-accent via-accent to-accent/30')} />
    </div>
  )
}

// ── Évolution (graphique) ────────────────────────────────
//
// "Graphique" modal: trend of the control measurements across every lot that
// shares this lot's référence AND sous-traitant (so values stay comparable).
// One point per lot, newest 200 (UI windows to 50/100/200). Self-contained SVG
// line chart — no charting dependency.

// Per-lot point (laize / poids / stab — measured once per lot).
interface TrendPoint {
  IDsuivilot: number
  lot: string
  date: string | null
  laize_sst: number; poids_sst: number; stabH_sst: number | null; stabL_sst: number | null
  laize_tirelle: number; poids_tirelle: number; stabH_tirelle: number | null; stabL_tirelle: number | null
  laize_demandee: number; poids_demande: number; stabH_demandee: number; stabL_demandee: number
}
// Per-roll point (rendement = the roll's actual rdt = metrage/poids).
interface TrendRoll {
  IDstock_fini: number
  IDsuivilot: number
  numero: string
  lot: string
  date: string | null
  rdt: number
  rendement_demande: number
}
interface TrendSerie {
  current_id: number
  reference: string
  sous_traitant_id: number
  sous_traitant_nom: string
  sous_traitants: { id: number; nom: string }[]
  points: TrendPoint[]
  rolls: TrendRoll[]
}

// Rendement is plotted per roll; laize / poids / stab per lot.
type ParamKey = 'rendement' | 'laize' | 'poids' | 'stabH' | 'stabL'
type SerieKey = 'roll' | 'sst' | 'tirelle' | 'cible'

const LOT_PARAMS: {
  key: Exclude<ParamKey, 'rendement'>; label: string; decimals: number
  fields: { sst: keyof TrendPoint; tirelle: keyof TrendPoint; cible: keyof TrendPoint }
}[] = [
  { key: 'laize', label: 'Laize', decimals: 1, fields: { sst: 'laize_sst', tirelle: 'laize_tirelle', cible: 'laize_demandee' } },
  { key: 'poids', label: 'Poids', decimals: 1, fields: { sst: 'poids_sst', tirelle: 'poids_tirelle', cible: 'poids_demande' } },
  { key: 'stabH', label: 'Stab H', decimals: 1, fields: { sst: 'stabH_sst', tirelle: 'stabH_tirelle', cible: 'stabH_demandee' } },
  { key: 'stabL', label: 'Stab L', decimals: 1, fields: { sst: 'stabL_sst', tirelle: 'stabL_tirelle', cible: 'stabL_demandee' } },
]
const PARAM_TABS: { key: ParamKey; label: string }[] = [
  { key: 'rendement', label: 'Rendement' },
  ...LOT_PARAMS.map((p) => ({ key: p.key as ParamKey, label: p.label })),
]

const SERIE_META: Record<SerieKey, { label: string; color: string; dashed?: boolean }> = {
  roll: { label: 'Rendement (rouleau)', color: 'hsl(var(--accent))' },
  sst: { label: 'Sous-traitant', color: 'hsl(var(--accent))' },
  tirelle: { label: 'Tirelle', color: 'hsl(var(--accent-blue))' },
  cible: { label: 'Demandé', color: 'hsl(var(--muted-foreground))', dashed: true },
}
const TREND_WINDOWS = [50, 100, 200] as const

// One X-axis point — a roll (rendement) or a lot (the other params).
interface ChartPoint {
  id: number
  primary: string
  secondary?: string
  date: string | null
  isCurrent: boolean
  values: Partial<Record<SerieKey, number | null>>
}

function trendDateLabel(d: string | null): string {
  return d && /^\d{8}$/.test(d) ? formatHfsqlDate(d) : '—'
}

function LotTrendDialog({
  open,
  onClose,
  lotId,
}: {
  open: boolean
  onClose: () => void
  lotId: number | null
}) {
  const [param, setParam] = useState<ParamKey>('rendement')
  const [activeSeries, setActiveSeries] = useState<Record<SerieKey, boolean>>({ roll: true, sst: true, tirelle: true, cible: false })
  const [windowSize, setWindowSize] = useState<(typeof TREND_WINDOWS)[number]>(50)
  // null = plot the current lot's own sous-traitant (the API default).
  const [selectedSstId, setSelectedSstId] = useState<number | null>(null)

  // Reset the sous-traitant scope when switching lots — a sst valid for one
  // référence may not exist for another.
  useEffect(() => { setSelectedSstId(null) }, [lotId])

  const { data, isLoading, isError } = useQuery({
    queryKey: ['suivi-lot-serie', lotId, selectedSstId],
    queryFn: () => apiFetch<TrendSerie>(`/suivi-lots/${lotId}/serie${selectedSstId != null ? `?sst=${selectedSstId}` : ''}`),
    enabled: open && lotId !== null,
    placeholderData: keepPreviousData,
  })

  const isRendement = param === 'rendement'
  const sstOptions = data?.sous_traitants ?? []
  const plottedSstId = selectedSstId ?? data?.sous_traitant_id ?? 0

  // Chart model for the selected param: rendement → one point per roll;
  // laize / poids / stab → one point per lot.
  const model = useMemo(() => {
    const curId = data?.current_id ?? -1
    if (isRendement) {
      const rolls = (data?.rolls ?? []).slice(-windowSize)
      const points: ChartPoint[] = rolls.map((r) => ({
        id: r.IDstock_fini,
        primary: r.numero || `#${r.IDstock_fini}`,
        secondary: r.lot || undefined,
        date: r.date,
        isCurrent: r.IDsuivilot === curId,
        values: {
          roll: r.rdt > 0 ? r.rdt : null,
          cible: r.rendement_demande > 0 ? r.rendement_demande : null,
        },
      }))
      return { unit: 'roll' as const, decimals: 2, seriesKeys: ['roll', 'cible'] as SerieKey[], points, total: data?.rolls.length ?? 0 }
    }
    const cfg = LOT_PARAMS.find((p) => p.key === param)!
    const lots = (data?.points ?? []).slice(-windowSize)
    const num = (l: TrendPoint, f: keyof TrendPoint) => {
      const v = l[f] as number
      return typeof v === 'number' && v > 0 ? v : null
    }
    // A stabilité is negative (shrinkage) and 0 is a measure; null = not measured (#1358).
    // Its référentiel keeps 0 = nothing asked.
    const estStab = cfg.key === 'stabH' || cfg.key === 'stabL'
    const mesure = (l: TrendPoint, f: keyof TrendPoint) => {
      if (!estStab) return num(l, f)
      const v = l[f] as number | null
      return typeof v === 'number' && Number.isFinite(v) ? v : null
    }
    const cible = (l: TrendPoint, f: keyof TrendPoint) => {
      if (!estStab) return num(l, f)
      const v = l[f] as number
      return typeof v === 'number' && v !== 0 ? v : null
    }
    const points: ChartPoint[] = lots.map((l) => ({
      id: l.IDsuivilot,
      primary: l.lot || `Lot #${l.IDsuivilot}`,
      date: l.date,
      isCurrent: l.IDsuivilot === curId,
      values: { sst: mesure(l, cfg.fields.sst), tirelle: mesure(l, cfg.fields.tirelle), cible: cible(l, cfg.fields.cible) },
    }))
    return { unit: 'lot' as const, decimals: cfg.decimals, seriesKeys: ['sst', 'tirelle', 'cible'] as SerieKey[], points, total: data?.points.length ?? 0 }
  }, [data, param, windowSize, isRendement])

  const visibleSeries = model.seriesKeys.filter((s) => activeSeries[s])
  const hasAnyData = (data?.points.length ?? 0) > 0 || (data?.rolls.length ?? 0) > 0
  const hasCurrent = model.points.some((p) => p.isCurrent)
  const unitWord = (count: number) => (model.unit === 'roll' ? `rouleau${count > 1 ? 'x' : ''}` : `lot${count > 1 ? 's' : ''}`)

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-4xl w-[92vw] h-[82vh] flex flex-col" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 min-w-0">
            <LineChart className="h-5 w-5 text-accent flex-shrink-0" />
            <span>Évolution des contrôles</span>
            {!!data && !!data.reference && (
              <span className="text-sm font-normal text-muted-foreground truncate">— {data.reference}</span>
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="mt-4 flex-1 min-h-0 flex flex-col gap-3">
          {/* Sous-traitant scope — selectable when several worked on the réf */}
          {sstOptions.length > 0 && (
            <div className="flex items-center gap-2">
              <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Sous-traitant</span>
              {sstOptions.length > 1 ? (
                <PopoverSelect
                  size="sm"
                  hideEmpty
                  options={sstOptions.map((s) => ({ id: s.id, primary: s.nom }))}
                  value={plottedSstId}
                  onChange={(id) => setSelectedSstId(id)}
                />
              ) : (
                <span className="text-sm font-medium">{sstOptions[0].nom}</span>
              )}
            </div>
          )}

          {/* Parameter selector */}
          <div className="flex flex-wrap gap-1">
            {PARAM_TABS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => setParam(p.key)}
                className={cn(
                  'px-3 py-1.5 text-xs rounded-md transition-colors',
                  param === p.key ? 'bg-accent text-accent-foreground shadow-sm font-medium' : 'text-muted-foreground hover:bg-accent/10',
                )}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Window + series toggles */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Fenêtre</span>
              <div className="flex gap-1">
                {TREND_WINDOWS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setWindowSize(w)}
                    className={cn(
                      'px-2.5 py-1 text-xs rounded-md transition-colors tabular-nums',
                      windowSize === w ? 'bg-accent text-accent-foreground shadow-sm font-medium' : 'text-muted-foreground hover:bg-accent/10',
                    )}
                  >
                    {w}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-1">
              {model.seriesKeys.map((s) => {
                const meta = SERIE_META[s]
                const active = activeSeries[s]
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setActiveSeries((prev) => ({ ...prev, [s]: !prev[s] }))}
                    className={cn(
                      'px-2.5 py-1 text-xs rounded-md border flex items-center gap-1.5 transition-colors',
                      active ? 'bg-white border-border shadow-sm' : 'border-transparent text-muted-foreground hover:bg-white/60',
                    )}
                  >
                    <span className="h-2 w-2 rounded-full" style={{ background: meta.color, opacity: active ? 1 : 0.35 }} />
                    {meta.label}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Chart */}
          <div className="flex-1 min-h-0 rounded-lg border border-border/60 bg-white p-3 relative">
            {isLoading ? (
              <div className="absolute inset-0 flex items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-accent" />
              </div>
            ) : isError ? (
              <div className="absolute inset-0 flex items-center justify-center text-sm text-destructive">
                Erreur de chargement
              </div>
            ) : !hasAnyData ? (
              <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground italic px-6 text-center">
                Aucun lot comparable (même référence et même sous-traitant).
              </div>
            ) : model.points.length === 0 ? (
              <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground italic px-6 text-center">
                {isRendement ? 'Aucun rouleau reçu pour ce paramètre.' : 'Aucune donnée disponible pour ce paramètre.'}
              </div>
            ) : visibleSeries.length === 0 ? (
              <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground italic">
                Sélectionnez au moins une série.
              </div>
            ) : (
              <TrendChart points={model.points} seriesKeys={visibleSeries} decimals={model.decimals} />
            )}
          </div>

          {hasAnyData && model.points.length > 0 && (
            <p className="text-[11px] text-muted-foreground flex-shrink-0">
              {model.points.length} {unitWord(model.points.length)} affiché{model.points.length > 1 ? 's' : ''}
              {model.total > model.points.length ? ` (sur ${model.total})` : ''}
              {hasCurrent ? ` · ${model.unit === 'roll' ? 'les rouleaux du lot courant sont cerclés' : 'le lot courant est cerclé'} en or` : ''} · 0 = non mesuré (omis)
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function TrendChart({
  points,
  seriesKeys,
  decimals,
}: {
  points: ChartPoint[]
  seriesKeys: SerieKey[]
  decimals: number
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [height, setHeight] = useState(0)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const measure = () => { setWidth(el.clientWidth); setHeight(el.clientHeight) }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const valOf = (pt: ChartPoint, s: SerieKey): number | null => {
    // The model already left out what is not measured (a stabilité may be ≤ 0, #1358).
    const v = pt.values[s]
    return v != null && Number.isFinite(v) ? v : null
  }

  const M = { top: 16, right: 16, bottom: 30, left: 48 }
  const plotW = Math.max(0, width - M.left - M.right)
  const plotH = Math.max(0, height - M.top - M.bottom)
  const n = points.length

  // Y domain across active series (null = not measured).
  const allVals: number[] = []
  for (const pt of points) for (const s of seriesKeys) { const v = valOf(pt, s); if (v != null) allVals.push(v) }
  const hasData = allVals.length > 0
  let yMin = hasData ? Math.min(...allVals) : 0
  let yMax = hasData ? Math.max(...allVals) : 1
  if (yMin === yMax) { yMin -= 1; yMax += 1 }
  const yPad = (yMax - yMin) * 0.1
  yMin -= yPad; yMax += yPad

  const xFor = (i: number) => M.left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW)
  const yFor = (v: number) => M.top + plotH - ((v - yMin) / (yMax - yMin)) * plotH

  const pathFor = (s: SerieKey): string => {
    let d = ''
    let pen = false
    points.forEach((pt, i) => {
      const v = valOf(pt, s)
      if (v == null) { pen = false; return }
      d += `${pen ? 'L' : 'M'}${xFor(i).toFixed(1)} ${yFor(v).toFixed(1)} `
      pen = true
    })
    return d.trim()
  }

  const yTicks = Array.from({ length: 5 }, (_, i) => yMin + (i / 4) * (yMax - yMin))
  const xTickCount = Math.min(6, n)
  const xTickIdx = Array.from(
    new Set(
      n <= 1 ? [0] : Array.from({ length: xTickCount }, (_, i) => Math.round((i / (xTickCount - 1)) * (n - 1))),
    ),
  )
  // Indices belonging to the current lot (one in lot mode, several in roll mode).
  const currentIdx: number[] = []
  points.forEach((p, i) => { if (p.isCurrent) currentIdx.push(i) })

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!width || n === 0 || plotW <= 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    const i = n <= 1 ? 0 : Math.round(((x - M.left) / plotW) * (n - 1))
    setHoverIdx(Math.max(0, Math.min(n - 1, i)))
  }

  const muted = 'hsl(var(--muted-foreground))'
  const border = 'hsl(var(--border))'
  const accent = 'hsl(var(--accent))'
  const ready = width > 0 && height > 0

  return (
    <div ref={wrapRef} className="relative h-full w-full">
      {ready && (
        <svg
          width={width}
          height={height}
          onMouseMove={handleMove}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {/* Horizontal gridlines + Y labels */}
          {yTicks.map((t, i) => {
            const y = yFor(t)
            return (
              <g key={i}>
                <line x1={M.left} y1={y} x2={M.left + plotW} y2={y} style={{ stroke: border }} strokeWidth={1} strokeDasharray={i === 0 ? undefined : '3 3'} />
                <text x={M.left - 6} y={y + 3} textAnchor="end" fontSize={10} style={{ fill: muted }}>
                  {fmtNum(t, decimals)}
                </text>
              </g>
            )
          })}

          {/* X labels (dates) */}
          {xTickIdx.map((idx, k) => {
            const x = xFor(idx)
            const anchor = k === 0 ? 'start' : k === xTickIdx.length - 1 ? 'end' : 'middle'
            return (
              <text key={idx} x={x} y={M.top + plotH + 16} textAnchor={anchor} fontSize={10} style={{ fill: muted }}>
                {trendDateLabel(points[idx]?.date ?? null)}
              </text>
            )
          })}

          {/* Current-lot guide(s) */}
          {currentIdx.map((i) => (
            <line
              key={`cur-${i}`}
              x1={xFor(i)} y1={M.top} x2={xFor(i)} y2={M.top + plotH}
              style={{ stroke: accent }} strokeWidth={1} strokeDasharray="4 3" opacity={0.35}
            />
          ))}

          {/* Hover guide */}
          {hoverIdx != null && (
            <line x1={xFor(hoverIdx)} y1={M.top} x2={xFor(hoverIdx)} y2={M.top + plotH} style={{ stroke: muted }} strokeWidth={1} opacity={0.4} />
          )}

          {/* Series lines */}
          {seriesKeys.map((s) => (
            <path
              key={s}
              d={pathFor(s)}
              fill="none"
              style={{ stroke: SERIE_META[s].color }}
              strokeWidth={1.75}
              strokeLinejoin="round"
              strokeLinecap="round"
              strokeDasharray={SERIE_META[s].dashed ? '5 3' : undefined}
            />
          ))}

          {/* Series points */}
          {seriesKeys.map((s) =>
            points.map((pt, i) => {
              const v = valOf(pt, s)
              if (v == null) return null
              const isCur = pt.isCurrent
              const isHover = i === hoverIdx
              return (
                <circle
                  key={`${s}-${i}`}
                  cx={xFor(i)}
                  cy={yFor(v)}
                  r={isHover ? 4 : isCur ? 3.5 : 2.25}
                  style={{ fill: SERIE_META[s].color }}
                  stroke={isCur ? accent : 'white'}
                  strokeWidth={isCur ? 2 : isHover ? 1.5 : 0.75}
                />
              )
            }),
          )}
        </svg>
      )}

      {/* Empty-data overlay (axes drawn, but no measured values) */}
      {ready && !hasData && (
        <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground italic px-6 text-center">
          Aucune mesure disponible pour ce paramètre.
        </div>
      )}

      {/* Tooltip */}
      {ready && hasData && hoverIdx != null && (() => {
        const pt = points[hoverIdx]
        const x = xFor(hoverIdx)
        const flip = x > width / 2
        return (
          <div
            className="absolute z-10 pointer-events-none rounded-md border bg-white shadow-md px-2.5 py-1.5 text-xs min-w-[150px]"
            style={{
              top: M.top,
              left: flip ? undefined : Math.min(x + 10, width - 8),
              right: flip ? Math.min(width - x + 10, width - 8) : undefined,
            }}
          >
            <div className="font-medium truncate">{pt.primary}</div>
            {!!pt.secondary && <div className="text-[10px] text-muted-foreground truncate">{pt.secondary}</div>}
            <div className="text-[10px] text-muted-foreground mb-1">{trendDateLabel(pt.date)}</div>
            {seriesKeys.map((s) => {
              const v = valOf(pt, s)
              return (
                <div key={s} className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full flex-shrink-0" style={{ background: SERIE_META[s].color }} />
                  <span className="text-muted-foreground">{SERIE_META[s].label}</span>
                  <span className="ml-auto tabular-nums font-medium">{v != null ? fmtNum(v, decimals) : '—'}</span>
                </div>
              )
            })}
          </div>
        )
      })()}
    </div>
  )
}

// ── Center: Récapitulatif + Pièces ───────────────────────

function RecapSection({ detail, rouge }: { detail: SuiviLotDetail; rouge: boolean }) {
  return (
    <div className="flex-1 min-h-0 overflow-auto space-y-4 scrollbar-transparent pr-1">
      {/* Prochaines étapes: first, seen as soon as the lot opens (Vincent 2026-11-27). */}
      {detail.etape && (
        <CycleCard
          etape={detail.etape}
          prealables={detail.prealables ?? []}
          etapes={detail.prealables_detail}
          attendu={detail.attendu}
          clients={detail.clients_rc ?? []}
          relance={detail.relance_client}
          relanceEnnoblisseur={detail.relance_ennoblisseur}
          rcEnRetard={rouge}
        />
      )}

      {/* Récapitulatif */}
      <div className="rounded-xl border bg-card shadow-sm p-4">
        <div className="flex items-center gap-2 mb-3">
          <ClipboardCheck className="h-4 w-4 text-accent" />
          <h2 className="text-sm font-semibold">Récapitulatif de la commande</h2>
        </div>
        {/* Two orders meet on a lot: the sous-traitant order we placed, and the
            client order it serves. They carry same-named fields (both have a
            "Commande N°"), so each gets its own bounded panel rather than being
            interleaved in one flat list — the panel header disambiguates, which
            also lets every field keep its short, natural label.

            Deliberately NOT repeated here: `lot` and `reference`. They are the
            detail header's H1 and subtitle two lines above; listing them again
            was pure duplication and it left the client column short by two
            rows. Dropping them balances the panels at 3 rows each. */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <RecapGroup icon={Factory} title="Commande sous-traitant">
            <RecapField label="Date commande" value={detail.date_commande ? formatHfsqlDate(detail.date_commande) : '—'} />
            <RecapField
              label="Commande N°"
              value={detail.IDcommande_sous_traitant ? String(detail.IDcommande_sous_traitant) : '—'}
              mono
              // The old path redirects to Ennoblissement or Tricotage by the order's type.
              to={detail.IDcommande_sous_traitant ? `/sous-traitants/commandes?commande=${detail.IDcommande_sous_traitant}` : undefined}
              toTitle="Ouvrir la commande dans Sous-traitants"
            />
            <RecapField label="Coloris" value={detail.coloris || '—'} />
          </RecapGroup>

          {/* Absorbed from the former "Client" sidebar tab (removed — it only
              duplicated the client name already shown here). */}
          <RecapGroup icon={Building2} title={detail.clients.length > 1 ? 'Commandes client' : 'Commande client'}>
            {detail.clients.length > 0 ? (
              <div className="divide-y divide-border/40">
                {detail.clients.map((c) => (
                  <div key={c.IDcommande_client} className="py-1.5 first:pt-0 last:pb-0">
                    <RecapField label="Client final" value={c.nom || '—'} />
                    <RecapField
                      label="Commande N°"
                      value={c.numero ? String(c.numero) : '—'}
                      mono
                      to={c.IDcommande_client ? `/clients/commandes?commande=${c.IDcommande_client}` : undefined}
                      toTitle="Ouvrir la commande dans Clients › Commandes"
                    />
                    <RecapField label="Réf. client" value={c.ref_client || '—'} />
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground italic">Aucune commande client rattachée</p>
            )}
          </RecapGroup>
        </div>
        {/* commande_sous_traitant.commentaire — the note on the order WE placed,
            nothing client-side. Full width because comments are multi-line and
            would be cramped inside a half-width panel, so the label has to name
            its owner itself (the panel grouping above can't). */}
        {!!detail.commentaire?.trim() && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-border/50 bg-zinc-50/70 p-3">
            <MessageSquare className="h-3.5 w-3.5 text-muted-foreground/60 flex-shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">
                Commentaire · commande sous-traitant
              </p>
              <p className="text-sm whitespace-pre-line mt-0.5">{detail.commentaire}</p>
            </div>
          </div>
        )}
        {/* Spec banner — the lot's target values, so it keeps a divider above:
            it belongs to the lot, not to either order panel. */}
        <div className={cn('mt-3 pt-3 border-t border-border/50 grid grid-cols-2 gap-2', SPEC_COLS[7 + (detail.controles?.mesures?.malterre?.allongement ? 2 : 0) + (laizeUtileDemandee(detail) ? 1 : 0)])}>
          <SpecStat label="Laize" value={fmtNum(detail.laize_demandee)} />
          {/* Laize utile (#1448): only on the references that ask it, on either side. */}
          {laizeUtileDemandee(detail) && <SpecStat label="Laize utile" value={bornesTexte(detail.laize_utile_tolerance, 'cm')} />}
          <SpecStat label="Poids" value={fmtNum(detail.poids_demande)} />
          <SpecStat label="Freinte" value={fmtNum(detail.freinte_demandee * 100, 0)} suffix="%" />
          <SpecStat label="Rendement" value={fmtNum(detail.rendement_demande, 2)} highlight />
          <SpecStat label="Stab H" value={fmtNum(detail.stabH_demandee)} />
          <SpecStat label="Stab L" value={fmtNum(detail.stabL_demandee)} />
          <SpecStat label="Vrillage" value={`≤ ${fmtNum(detail.vrillage_max ?? 5)}`} suffix=" %" />
          {/* Allongement H / L (2026-11-10): only on the references that ask it. */}
          {detail.controles?.mesures?.malterre?.allongement && (
            <>
              <SpecStat label="Allong. H" value={bornesTexte(detail.allongement_tolerance?.h)} />
              <SpecStat label="Allong. L" value={bornesTexte(detail.allongement_tolerance?.l)} />
            </>
          )}
        </div>
      </div>

      <PiecesDuLot detail={detail} />

      <ReprisesCard reprises={detail.reprises ?? []} />
    </div>
  )
}

/** The lot's rolls. A lot reworked goes through passes (2026-12-10): an earlier
 *  pass lists the rolls its reprise took back, as they left and as they came
 *  back (a reprise often changes the métrage). The rolls themselves keep their
 *  physical length now; this is the trace (API PasseLot.pieces). */
function PiecesDuLot({ detail }: { detail: SuiviLotDetail }) {
  const [passeVue, setPasseVue] = useState<number | null>(null)
  useEffect(() => { setPasseVue(null) }, [detail.IDsuivilot])
  const passes = detail.passes ?? []
  const courante = Math.max(detail.reprises?.length ?? 0, passes.length ? passes[passes.length - 1].passe + 1 : 0)
  const vue = passes.find((p) => p.passe === passeVue) ?? null
  const choix = passes.length ? [...passes.map((p) => p.passe), courante] : []
  return (
      <div className="rounded-xl border bg-card shadow-sm overflow-hidden">
        <div className="flex items-center gap-2 p-4 pb-2">
          <Package className="h-4 w-4 text-accent" />
          <h2 className="text-sm font-semibold">Pièces du lot</h2>
          {detail.rendement_mini != null && detail.rendement_maxi != null && (
            <span className="text-[11px] text-muted-foreground">
              Rdt conforme : {fmtNum(detail.rendement_mini, 2)} – {fmtNum(detail.rendement_maxi, 2)}
            </span>
          )}
          <Badge variant="secondary" className="text-xs ml-auto">{vue ? vue.pieces?.length ?? 0 : detail.pieces.length}</Badge>
        </div>
        {choix.length > 1 && (
          <div className="flex flex-wrap gap-1 px-4 pb-2">
            {choix.map((n) => {
              const active = vue ? vue.passe === n : n === courante
              return (
                <button
                  key={n}
                  type="button"
                  onClick={() => setPasseVue(n === courante ? null : n)}
                  className={cn(
                    'px-2 py-1 text-xs rounded-md transition-colors',
                    active ? 'bg-accent text-accent-foreground shadow-sm font-medium' : 'text-muted-foreground hover:bg-accent/10',
                  )}
                >
                  {libellePasse(n)}
                </button>
              )
            })}
          </div>
        )}
        {vue ? (
          <PiecesPasseTable passe={vue} mini={detail.rendement_mini} maxi={detail.rendement_maxi} />
        ) : detail.pieces.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-muted-foreground italic">Aucune pièce reçue</p>
        ) : (
          <div className="px-2 pb-2">
            <table className="w-full text-sm" style={{ tableLayout: 'fixed' }}>
              {/* No Magasin column (Vincent 2026-11-27): the lot's pieces are where its dyer delivered them. */}
              <colgroup>
                <col style={{ width: '26%' }} />
                <col style={{ width: '17%' }} />
                <col style={{ width: '17%' }} />
                <col style={{ width: '20%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '10%' }} />
              </colgroup>
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-muted-foreground border-b border-border/60">
                  <th className="px-2 py-2 text-left font-semibold">Numéro</th>
                  <th className="px-2 py-2 text-right font-semibold">Poids</th>
                  <th className="px-2 py-2 text-right font-semibold">Métrage</th>
                  <th className="px-2 py-2 text-right font-semibold">Rdt</th>
                  <th className="px-2 py-2 text-center font-semibold">Conforme</th>
                  <th className="px-2 py-2 text-center font-semibold">Qualité</th>
                </tr>
              </thead>
              <tbody>
                {detail.pieces.map((p) => (
                  <tr key={p.IDstock_fini} className="border-b border-border/40">
                    <td className="px-2 py-1.5" title={p.numero}>
                      {/* The fini roll's icon, as in every list of rolls (components/stock/RollTable.tsx). */}
                      <span className="flex items-center gap-2 min-w-0">
                        <span title="Fini" className="inline-flex flex-shrink-0"><FiniRollIcon className="h-4 w-4 text-green-700" /></span>
                        <span className="truncate">{p.numero}</span>
                      </span>
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{fmtNum(p.poids, 2)}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{fmtNum(p.metrage, 2)}</td>
                    <td className={cn(
                      'px-2 py-1.5 text-right tabular-nums',
                      p.valid === true && 'text-green-600 font-medium',
                      p.valid === false && 'text-destructive font-medium',
                    )}>
                      {p.rdt != null ? fmtNum(p.rdt, 2) : '—'}
                    </td>
                    <td className="px-2 py-1.5">
                      {p.valid == null ? (
                        <span className="block text-center text-muted-foreground">—</span>
                      ) : p.valid ? (
                        <CheckCircle2 className="h-4 w-4 text-green-600 mx-auto" aria-label="Conforme" />
                      ) : (
                        <AlertTriangle className="h-4 w-4 text-destructive mx-auto" aria-label="Non conforme" />
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      <div className="flex justify-center">
                        <QualityHistoryCell numero={p.numero} quality={p.quality} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="text-xs font-semibold border-t border-border/60">
                  <td className="px-2 py-2 text-muted-foreground">Total</td>
                  <td className="px-2 py-2 text-right tabular-nums">
                    {fmtNum(detail.pieces.reduce((s, p) => s + (p.poids || 0), 0), 2)} Kg
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums">
                    {fmtNum(detail.pieces.reduce((s, p) => s + (p.metrage || 0), 0), 2)} Ml
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-accent whitespace-nowrap">
                    <span className="mr-2 font-normal text-muted-foreground">Moyenne</span>
                    {detail.moyenne_rdt != null ? fmtNum(detail.moyenne_rdt, 2) : '—'}
                  </td>
                  <td />
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

  )
}

/** An earlier pass's rolls: before → after the reprise, read-only. */
function PiecesPasseTable({ passe, mini, maxi }: { passe: PasseLot; mini: number | null; maxi: number | null }) {
  const pieces = passe.pieces ?? []
  if (pieces.length === 0) return <p className="px-4 pb-4 text-sm text-muted-foreground italic">Aucune pièce enregistrée pour cette passe</p>
  const rdt = (m: number, p: number) => (p > 0 ? m / p : null)
  const ok = (r: number | null) => (r == null || mini == null || maxi == null ? null : r >= mini && r <= maxi)
  const avantPassage = (v: number, apres: number | null, d: number, unite: string) => (
    <>
      {fmtNum(v, d)}
      {apres != null && apres !== v && <span className="text-muted-foreground"> → <span className="text-foreground font-medium">{fmtNum(apres, d)}</span>{unite}</span>}
    </>
  )
  const somme = (f: (x: PiecePasse) => number) => pieces.reduce((s, x) => s + f(x), 0)
  const revenus = pieces.filter((x) => x.metrageApres != null)
  const ecart = revenus.reduce((s, x) => s + (x.metrageApres! - x.metrage), 0)
  return (
    <div className="px-2 pb-2">
      <p className="px-2 pb-1 text-[11px] text-muted-foreground italic">
        Avant la reprise{passe.finLe ? ` du ${passe.finLe.split('-').reverse().join('/')}` : ''} → au retour.
      </p>
      <table className="w-full text-sm" style={{ tableLayout: 'fixed' }}>
        <colgroup>
          <col style={{ width: '24%' }} />
          <col style={{ width: '24%' }} />
          <col style={{ width: '24%' }} />
          <col style={{ width: '14%' }} />
          <col style={{ width: '14%' }} />
        </colgroup>
        <thead>
          <tr className="text-[11px] uppercase tracking-wide text-muted-foreground border-b border-border/60">
            <th className="px-2 py-2 text-left font-semibold">Numéro</th>
            <th className="px-2 py-2 text-right font-semibold">Poids</th>
            <th className="px-2 py-2 text-right font-semibold">Métrage</th>
            <th className="px-2 py-2 text-right font-semibold">Rdt</th>
            <th className="px-2 py-2 text-right font-semibold">Écart Ml</th>
          </tr>
        </thead>
        <tbody>
          {pieces.map((x) => {
            const r = rdt(x.metrage, x.poids)
            const v = ok(r)
            return (
              <tr key={x.idstock_fini} className="border-b border-border/40">
                <td className="px-2 py-1.5" title={x.numero}>
                  <span className="flex items-center gap-2 min-w-0">
                    <span title="Fini" className="inline-flex flex-shrink-0"><FiniRollIcon className="h-4 w-4 text-green-700" /></span>
                    <span className="truncate">{x.numero}</span>
                  </span>
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums">{avantPassage(x.poids, x.poidsApres, 2, '')}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{avantPassage(x.metrage, x.metrageApres, 2, '')}</td>
                <td className={cn('px-2 py-1.5 text-right tabular-nums', v === true && 'text-green-600 font-medium', v === false && 'text-destructive font-medium')}>
                  {r != null ? fmtNum(r, 2) : '—'}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums text-muted-foreground">
                  {x.metrageApres == null ? <span title="Pas encore revenue">…</span> : x.metrageApres === x.metrage ? '0' : `${x.metrageApres > x.metrage ? '+' : '−'}${fmtNum(Math.abs(x.metrageApres - x.metrage), 2)}`}
                </td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr className="text-xs font-semibold border-t border-border/60">
            <td className="px-2 py-2 text-muted-foreground">Total</td>
            <td className="px-2 py-2 text-right tabular-nums">{fmtNum(somme((x) => x.poids), 2)} Kg</td>
            <td className="px-2 py-2 text-right tabular-nums">{fmtNum(somme((x) => x.metrage), 2)} Ml</td>
            <td />
            <td className="px-2 py-2 text-right tabular-nums">{revenus.length ? `${ecart > 0 ? '+' : ecart < 0 ? '−' : ''}${fmtNum(Math.abs(ecart), 2)} Ml` : '—'}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/** One of the récapitulatif's two order panels. Bounding each order in its own
 *  surface is what makes the two "Commande N°" rows unambiguous at a glance —
 *  a bare divider between columns wasn't enough. */
function RecapGroup({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon
  title: string
  children: React.ReactNode
}) {
  return (
    <div className="rounded-lg border border-border/50 bg-zinc-50/70 p-3">
      <div className="flex items-center gap-1.5 pb-2 mb-2 border-b border-border/40">
        <Icon className="h-3.5 w-3.5 text-muted-foreground/70 flex-shrink-0" />
        <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold truncate">
          {title}
        </p>
      </div>
      <div className="space-y-1.5">{children}</div>
    </div>
  )
}

/** Label left / value right. No per-row rule: inside a bounded panel the
 *  ledger lines just added noise, and the panel border already does the
 *  containing. `mono` gives ids tabular figures so they align. */
function RecapField({ label, value, mono, to, toTitle }: { label: string; value: string; mono?: boolean; to?: string; toTitle?: string }) {
  const cls = cn('text-sm text-right truncate font-medium', mono && 'tabular-nums')
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-xs text-muted-foreground flex-shrink-0">{label}</span>
      {to ? (
        <Link to={to} className={cn(cls, 'text-accent hover:underline')} title={toTitle ?? value}>{value}</Link>
      ) : (
        <span className={cls} title={value}>{value}</span>
      )}
    </div>
  )
}

/** « 85 – 95 », « ≥ 85 », « ≤ 95 » from a fiche's min · max (0 = no bound); « — » without any. */
function bornesTexte(t?: { min: number; max: number }, unite = '%'): string {
  const min = t && t.min > 0 ? t.min : null
  const max = t && t.max > 0 ? t.max : null
  const f = (x: number) => fmtNum(x, Number.isInteger(x) ? 0 : 1)
  if (min != null && max != null) return `${f(min)} – ${f(max)} ${unite}`
  if (min != null) return `≥ ${f(min)} ${unite}`
  if (max != null) return `≤ ${f(max)} ${unite}`
  return '—'
}

function SpecStat({ label, value, suffix, highlight }: { label: string; value: string; suffix?: string; highlight?: boolean }) {
  return (
    <div className={cn('rounded-md border px-2 py-1.5 text-center', highlight ? 'border-accent/40 bg-accent/[0.05]' : 'border-border/60 bg-zinc-50')}>
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={cn('text-sm font-semibold tabular-nums', highlight && 'text-accent')}>
        {value || '0'}{suffix ?? ''}
      </div>
    </div>
  )
}

function EmptyDetailState() {
  return (
    <div className="flex-1 flex flex-col items-center justify-center text-center">
      <div className="icon-box-gold h-16 w-16 flex items-center justify-center rounded-xl mb-4">
        <ShieldCheck className="h-8 w-8" />
      </div>
      <p className="text-sm text-muted-foreground">Sélectionnez un lot pour afficher son suivi qualité.</p>
    </div>
  )
}

// ── Right sidebar (tabs + status footer) ─────────────────

function LotSidebar({
  detail,
  isEditing,
  edit,
  canManage,
  peutSansControle,
  onEditField,
  activeTab,
  onTabChange,
  onEtatChange,
  etatChanging,
  onGeste,
  cycleError,
}: {
  detail: SuiviLotDetail
  isEditing: boolean
  edit: EditState | null
  canManage: boolean
  peutSansControle: boolean
  onEditField: <K extends keyof EditState>(key: K, value: string) => void
  activeTab: 'controles' | 'documents' | 'actions' | 'journal'
  onTabChange: (t: 'controles' | 'documents' | 'actions' | 'journal') => void
  onEtatChange: (e: Etat) => void
  etatChanging: boolean
  onGeste: (g: GesteLot) => void
  /** A refused gesture (e.g. « Valider » with something left to do). */
  cycleError: string | null
}) {
  const tabs = [
    { key: 'controles' as const, label: 'Contrôles', icon: Ruler },
    { key: 'documents' as const, label: 'Documents', icon: FileText },
    // Conformité vs the standing quality instructions attached to this lot's
    // sst line in Qualité › Actions.
    { key: 'actions' as const, label: 'Actions', icon: ClipboardCheck },
    // Who did what on the lot and when, with « Prochaines étapes » on top (2026-11-10).
    { key: 'journal' as const, label: 'Journal', icon: History },
  ]
  // NB: there is deliberately no "Client" tab. It only ever held the client
  // name (already in the récapitulatif), the client order N° and the réf.
  // client — all three now live in the récapitulatif. Four tabs is also the
  // most that fits the w-96 sidebar; adding a fifth overflowed it.
  const currentEtat = etatOf(detail.IDetatLot)

  return (
    <div className="w-96 flex-shrink-0 flex flex-col gap-3 min-h-0">
      <div className="flex-1 min-h-0 rounded-xl border flex flex-col overflow-hidden bg-zinc-100/80">
        <div className="flex border-b p-1 gap-1 rounded-t-xl bg-zinc-200/50">
          {tabs.map((t) => {
            const Icon = t.icon
            const active = activeTab === t.key
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => onTabChange(t.key)}
                title={t.label}
                className={cn(
                  // min-w-0 lets a tab shrink below its label width and the
                  // label truncate instead of pushing the row past the w-96
                  // panel (what happened when a 5th tab was added). The icon
                  // stays flex-shrink-0 so a squeezed tab is still identifiable.
                  'flex-1 min-w-0 flex items-center justify-center gap-1.5 px-2 py-2 text-xs font-medium rounded-md transition-colors',
                  active ? 'bg-accent text-accent-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent/10',
                )}
              >
                <Icon className="h-3.5 w-3.5 flex-shrink-0" />
                <span className="truncate">{t.label}</span>
              </button>
            )
          })}
        </div>
        <div className="flex-1 overflow-y-auto p-3 space-y-3 scrollbar-transparent">
          {activeTab === 'controles' && <ControlesTab detail={detail} isEditing={isEditing} edit={edit} onEditField={onEditField} />}
          {activeTab === 'documents' && <DocumentsTab commandeId={detail.IDcommande_sous_traitant} />}
          {activeTab === 'actions' && <ActionsQualiteTab lotId={detail.IDsuivilot} canManage={canManage} />}
          {activeTab === 'journal' && (
            <JournalLotTab lotId={detail.IDsuivilot} />
          )}
        </div>
      </div>

      {detail.etape ? (
        <LotCycleFooter
          etape={detail.etape}
          prealables={detail.prealables ?? []}
          recu={detail.recu ?? true}
          canManage={canManage}
          peutSansControle={peutSansControle}
          isChanging={etatChanging}
          disabled={isEditing}
          onGeste={onGeste}
        />
      ) : currentEtat && (
        <EtatFooter
          current={currentEtat}
          canManage={canManage}
          onChange={onEtatChange}
          isChanging={etatChanging}
          disabled={isEditing}
        />
      )}
      {cycleError && (
        <div className="flex-shrink-0 flex items-start gap-2 text-xs text-destructive px-1">
          <AlertCircle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" /><span>{cycleError}</span>
        </div>
      )}
    </div>
  )
}

// ── Actions qualité tab ──────────────────────────────────
//
// The mentions (automatic sst-order comments) from Qualité › Actions that apply
// to this lot's ligne_commande_sous_traitant, each with its conformité verdict.
// Verdicts write immediately — they're standalone judgements, not part of the
// Contrôles form, so they follow the lot-état precedent rather than edit mode.

/** A person's verdict on the lot (per lot since 2026-11-03); null = à juger. */
type LotConformite = 'conforme' | 'non_conforme'

interface LotActionRow {
  IDmention_qualite: number
  IDaction_qualite: number
  action_titre: string
  action_description: string
  action_termine: 0 | 1
  mention: string
  conformite: LotConformite | null
  par: string | null
  /** 'YYYY-MM-DDTHH:MM' */
  le: string | null
  /** false ⇒ listed only because a verdict already exists (action closed since,
   *  or the line no longer matches). Read-only history, not a live instruction. */
  applicable: boolean
}

const LOT_CONFORMITE_CHOICES: { key: LotConformite; label: string; active: string }[] = [
  { key: 'conforme', label: 'Conforme', active: 'bg-emerald-600 text-white border-emerald-600' },
  { key: 'non_conforme', label: 'Non conforme', active: 'bg-red-600 text-white border-red-600' },
]

function ActionsQualiteTab({ lotId, canManage }: { lotId: number; canManage: boolean }) {
  const queryClient = useQueryClient()
  const queryKey = ['suivi-lot-actions', lotId]

  const { data, isLoading, isError } = useQuery<LotActionRow[]>({
    queryKey,
    queryFn: () => apiFetch(`/suivi-lots/${lotId}/actions`),
  })

  const [pendingId, setPendingId] = useState<number | null>(null)

  const setMut = useMutation({
    mutationFn: ({ mentionId, conformite }: { mentionId: number; conformite: LotConformite | null }) =>
      apiFetch(`/suivi-lots/${lotId}/actions/${mentionId}`, {
        method: 'PUT',
        body: JSON.stringify({ conformite }),
      }),
    onMutate: ({ mentionId }) => setPendingId(mentionId),
    onSettled: () => setPendingId(null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey })
      // A verdict lifts (or sets back) a blocker of « Valider le lot » (lib/actions-lot.ts).
      queryClient.invalidateQueries({ queryKey: ['suivi-lot', lotId] })
      queryClient.invalidateQueries({ queryKey: ['suivi-lots'] })
      // The Actions screen shows these verdicts aggregated — keep it honest.
      queryClient.invalidateQueries({ queryKey: ['actions-qualite'] })
      queryClient.invalidateQueries({ queryKey: ['action-qualite'] })
    },
  })

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-accent" />
      </div>
    )
  }
  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center py-10 text-destructive">
        <AlertCircle className="h-8 w-8 mb-2" />
        <p className="text-sm">Erreur de chargement</p>
      </div>
    )
  }
  if (!data || data.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-10 text-muted-foreground">
        <ClipboardCheck className="h-12 w-12 mb-3 opacity-40" />
        <p className="text-sm">Aucune action qualité</p>
        <p className="text-xs mt-1 text-center px-4">
          Aucune mention de Qualité › Actions ne correspond à cette commande.
        </p>
      </div>
    )
  }

  return (
    <>
      {data.map((row) => {
        const busy = pendingId === row.IDmention_qualite && setMut.isPending
        return (
          <div
            key={row.IDmention_qualite}
            className={cn(
              'p-3 rounded-lg border bg-card shadow-sm',
              !row.applicable && 'opacity-70',
            )}
          >
            <div className="flex items-start gap-2">
              <ClipboardCheck className="h-3.5 w-3.5 text-accent flex-shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold truncate">
                  {row.action_titre.trim() || `Action N° ${row.IDaction_qualite}`}
                </p>
                {!row.applicable && (
                  <p className="text-[10px] text-muted-foreground italic mt-0.5">
                    {row.action_termine === 1
                      ? 'Action terminée — contrôle conservé pour historique'
                      : 'Ne correspond plus à cette commande — historique'}
                  </p>
                )}
              </div>
            </div>

            {!!row.mention.trim() && (
              <div className="flex items-start gap-1.5 mt-2">
                <MessageSquare className="h-3 w-3 text-muted-foreground/50 flex-shrink-0 mt-0.5" />
                <p className="text-[11px] text-muted-foreground italic whitespace-pre-line">
                  {row.mention.trim()}
                </p>
              </div>
            )}

            <div className="flex gap-1 mt-2.5">
              {LOT_CONFORMITE_CHOICES.map((c) => {
                const active = row.conformite === c.key
                return (
                  <button
                    key={c.key}
                    type="button"
                    disabled={!canManage || busy}
                    // Two answers only; a click on the active one takes it back (à juger).
                    onClick={() => setMut.mutate({ mentionId: row.IDmention_qualite, conformite: active ? null : c.key })}
                    title={active ? 'Annuler ce verdict' : undefined}
                    className={cn(
                      'flex-1 px-2 py-1 text-[11px] rounded-md border transition-colors',
                      active
                        ? `${c.active} font-medium shadow-sm`
                        : 'border-input text-muted-foreground hover:bg-accent/10',
                      (!canManage || busy) && 'opacity-60 cursor-not-allowed',
                    )}
                  >
                    {busy && active ? '…' : c.label}
                  </button>
                )
              })}
            </div>
            {row.conformite && (
              <p className="text-[11px] text-muted-foreground mt-1.5">
                {`Jugé${row.par ? ` par ${row.par}` : ''}${row.le ? ` le ${formatHfsqlDate(row.le.slice(0, 10).replace(/-/g, ''))}` : ''}`}
              </p>
            )}
          </div>
        )
      })}
    </>
  )
}

// ── Contrôles tab ────────────────────────────────────────

/** Static class names, so Tailwind sees them. */
const SPEC_COLS: Record<number, string> = { 7: 'sm:grid-cols-7', 8: 'sm:grid-cols-8', 9: 'sm:grid-cols-9', 10: 'sm:grid-cols-10' }

/** Does the lot's reference ask the laize utile (#1448) of either side? */
function laizeUtileDemandee(d: SuiviLotDetail): boolean {
  const m = d.controles?.mesures
  return !!(m?.ennoblisseur?.laizeUtile || m?.malterre?.laizeUtile)
}

const editCardClass = 'border-l-4 border-l-accent/70 bg-accent/[0.03]'

type ConformKind = 'laize' | 'laizeUtile' | 'poids' | 'stabH' | 'stabL' | 'rendement'

// A measurement's tolerance: a min/max band. `null` on a bound means "not
// defined" (legacy stores 0 for undefined bounds — treat <=0 as absent). Stab
// measurements only carry a lower bound (≥ min), so `max` stays null.
interface Tolerance {
  min: number | null
  max: number | null
}

// Resolve the tolerance band for a measurement from the ref_fini bounds (laize/
// poids/stab) or the per-lot rendement bounds. <=0 bounds are dropped to null.
function resolveTolerance(kind: ConformKind, b: RefBounds | undefined, rdt: Tolerance | undefined): Tolerance {
  const pos = (n: number | null | undefined): number | null => (n != null && n > 0 ? n : null)
  // Symmetric band from a single ±figure: -5 → [-5, +5]. Returns the empty band
  // when undefined (0).
  const sym = (n: number | null | undefined): Tolerance => {
    const a = n != null ? Math.abs(n) : 0
    return a > 0 ? { min: -a, max: a } : { min: null, max: null }
  }
  switch (kind) {
    case 'laize': return { min: pos(b?.laize_min), max: pos(b?.laize_max) }
    case 'laizeUtile': return { min: pos(b?.laize_utile_min), max: pos(b?.laize_utile_max) }
    case 'poids': return { min: pos(b?.poids_min), max: pos(b?.poids_max) }
    // Stab is a symmetric tolerance: the ref_fini stores a single figure (e.g.
    // -5) meaning the fabric may move ±5% — mostly shrink, occasionally stretch.
    // A measurement is conform when it lands in [-|x|, +|x|].
    case 'stabH': return sym(b?.stab_hauteur)
    case 'stabL': return sym(b?.stab_largeur)
    case 'rendement': return { min: pos(rdt?.min), max: pos(rdt?.max) }
  }
}

// Conformité d'une mesure vs sa tolérance. Returns null when there's nothing to
// flag: no bound defined, or value not entered (0).
function checkConform(val: number, t: Tolerance, zeroIsValue = false): boolean | null {
  if (t.min == null && t.max == null) return null
  // 0 = control not made yet (no marker), except on a stabilité where 0 is an
  // ultra-stable matter (#1358). Negative stab readings are shrinkage.
  if (val === 0 && !zeroIsValue) return null
  if (t.min != null && val < t.min) return false
  if (t.max != null && val > t.max) return false
  return true
}

function ConformMarker({ conform }: { conform: boolean | null }) {
  if (conform == null) return null
  return conform ? (
    <CheckCircle2 className="h-4 w-4 text-green-600 flex-shrink-0" aria-label="Conforme" />
  ) : (
    <AlertTriangle className="h-4 w-4 text-destructive flex-shrink-0" aria-label="Non conforme" />
  )
}

// Tolerance gauge: a track showing the acceptable band. Two-bound measurements
// (laize, poids) show a min→max band; stab shows a 0-centered ±band. The
// measured value is a needle — green inside tolerance, red outside, grey when
// not yet measured. Bound labels sit under the band edges. Updates live as the
// value is typed in edit mode. Returns null when no bound is defined.
function ToleranceGauge({ value, tol, conform, dec, zeroIsValue }: { value: number; tol: Tolerance; conform: boolean | null; dec: number; zeroIsValue?: boolean }) {
  if (tol.min == null && tol.max == null) return null
  const hasMax = tol.max != null
  const lo = tol.min ?? 0
  const hi = tol.max ?? lo

  // Display domain pads the band so the needle stays visible on/just past an edge.
  let domainLo: number
  let domainHi: number
  if (hasMax) {
    const pad = Math.max((hi - lo) * 0.3, lo * 0.05, 1)
    domainLo = lo - pad
    domainHi = hi + pad
  } else {
    // ≥min threshold: keep the threshold around the lower third of the track.
    const span = Math.max(Math.abs(value - lo), lo * 0.4, 1)
    domainLo = Math.max(lo - span, 0)
    domainHi = lo + span * 1.5
  }
  const range = Math.max(domainHi - domainLo, 1e-6)
  const pct = (v: number) => Math.min(100, Math.max(0, ((v - domainLo) / range) * 100))

  const bandStart = pct(lo)
  const bandEnd = hasMax ? pct(hi) : 100
  const valuePos = pct(value)
  // 0 = control not made yet, so no needle. Any non-zero reading shows —
  // including negative stab values (shrinkage).
  const centered = hasMax && lo < 0 && hi > 0
  const showNeedle = zeroIsValue ? conform !== null : value !== 0
  const needleColor = conform === false ? 'bg-destructive' : conform === true ? 'bg-green-600' : 'bg-zinc-400'

  return (
    <div className="w-full">
      <div className="relative h-1.5 rounded-full bg-zinc-200">
        {/* Acceptable band */}
        <div
          className="absolute inset-y-0 rounded-full bg-green-500/30"
          style={{ left: `${bandStart}%`, right: `${100 - bandEnd}%` }}
        />
        {/* Band-edge ticks */}
        <div className="absolute top-1/2 h-2 w-px -translate-x-1/2 -translate-y-1/2 bg-green-600/40" style={{ left: `${bandStart}%` }} />
        {hasMax && (
          <div className="absolute top-1/2 h-2 w-px -translate-x-1/2 -translate-y-1/2 bg-green-600/40" style={{ left: `${bandEnd}%` }} />
        )}
        {/* Center (0) tick on symmetric bands — the neutral, no-deformation point */}
        {centered && (
          <div className="absolute top-1/2 h-1.5 w-px -translate-x-1/2 -translate-y-1/2 bg-zinc-400" style={{ left: `${pct(0)}%` }} />
        )}
        {/* Value needle */}
        {showNeedle && (
          <div
            className={cn('absolute top-1/2 h-3 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-card', needleColor)}
            style={{ left: `${valuePos}%` }}
          />
        )}
      </div>
      {/* Bound labels under the band edges */}
      <div className="relative mt-1 h-3 text-[10px] tabular-nums text-muted-foreground">
        {hasMax ? (
          <>
            <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${bandStart}%` }}>{fmtNum(lo, dec)}</span>
            {centered && (
              <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${pct(0)}%` }}>0</span>
            )}
            <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${bandEnd}%` }}>
              {centered ? `+${fmtNum(hi, dec)}` : fmtNum(hi, dec)}
            </span>
          </>
        ) : (
          <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${bandStart}%` }}>≥ {fmtNum(lo, dec)}</span>
        )}
      </div>
    </div>
  )
}

/** A lot reworked at the dyer goes through PASSES (Vincent 2026-12-10, API
 *  lib/reprises.ts): « 1re passe », then « Reprise 1 »… The current pass is
 *  the lot's own fields, editable as always; an earlier pass is read-only, the
 *  same two cards on the values its reprise kept. The row of passes shows only
 *  once the lot has one to look back on. */
function ControlesTab(props: {
  detail: SuiviLotDetail
  isEditing: boolean
  edit: EditState | null
  onEditField: <K extends keyof EditState>(key: K, value: string) => void
}) {
  const { detail, isEditing } = props
  const [passeVue, setPasseVue] = useState<number | null>(null)
  useEffect(() => { setPasseVue(null) }, [detail.IDsuivilot])
  const passes = detail.passes ?? []
  const courante = Math.max(detail.reprises?.length ?? 0, passes.length ? passes[passes.length - 1].passe + 1 : 0)
  const vue = isEditing ? null : passes.find((p) => p.passe === passeVue) ?? null
  if (passes.length === 0) return <ControlesCartes {...props} />
  const choix = [...passes.map((p) => p.passe), courante]
  return (
    <>
      <div className="flex flex-wrap gap-1">
        {choix.map((n) => {
          const active = vue ? vue.passe === n : n === courante
          return (
            <button
              key={n}
              type="button"
              disabled={isEditing && n !== courante}
              onClick={() => setPasseVue(n === courante ? null : n)}
              className={cn(
                'px-2 py-1 text-xs rounded-md transition-colors flex-grow basis-[calc(33.333%-0.25rem)] disabled:opacity-40 disabled:cursor-not-allowed',
                active ? 'bg-accent text-accent-foreground shadow-sm font-medium' : 'text-muted-foreground hover:bg-accent/10',
              )}
            >
              {libellePasse(n)}
            </button>
          )
        })}
      </div>
      {vue ? (
        <>
          <p className="text-[11px] text-muted-foreground italic px-1">
            Mesures avant la reprise{vue.finLe ? ` du ${vue.finLe.split('-').reverse().join('/')}` : ''}.
          </p>
          <ControlesCartes {...props} detail={detailDePasse(detail, vue)} isEditing={false} passeAnterieure />
        </>
      ) : (
        <ControlesCartes {...props} />
      )}
    </>
  )
}

/** The lot as it read during an earlier pass: its measures replaced by the pass's. */
function detailDePasse(d: SuiviLotDetail, p: PasseLot): SuiviLotDetail {
  const m = p.mesures
  return {
    ...d,
    laize_sst: m.laize_sst, laizeUtile_sst: m.laizeutile_sst, poids_sst: m.poids_sst,
    stabH_sst: m.stabh_sst, stabL_sst: m.stabl_sst, vrillage_sst: m.vrillage_sst,
    laize_tirelle: m.laize_tirelle, laizeUtile_tirelle: m.laizeutile_tirelle, poids_tirelle: m.poids_tirelle,
    stabH_tirelle: m.stabh_tirelle, stabL_tirelle: m.stabl_tirelle, vrillage_tirelle: m.vrillage_tirelle,
    allongementH_tirelle: m.allongementh_tirelle, allongementL_tirelle: m.allongementl_tirelle,
    coloris_tirelle: m.coloris_tirelle,
    labo: null,
  }
}

function ControlesCartes({
  detail,
  isEditing,
  edit,
  onEditField,
  passeAnterieure = false,
}: {
  detail: SuiviLotDetail
  isEditing: boolean
  edit: EditState | null
  onEditField: <K extends keyof EditState>(key: K, value: string) => void
  /** An earlier pass: only its two measure cards, the lot's observations belong to the current one. */
  passeAnterieure?: boolean
}) {
  // Only flag conformity when a ref_fini is attached (otherwise there's nothing
  // to compare against and stab would falsely flag any shrinkage as non-conforme).
  const bounds = detail.reference && detail.ref_bounds
    ? { ...detail.ref_bounds, laize_utile_min: detail.laize_utile_tolerance?.min ?? 0, laize_utile_max: detail.laize_utile_tolerance?.max ?? 0 }
    : undefined
  const controles = detail.controles ?? { ennoblisseur: true, malterre: true }
  const vrillageMax = detail.vrillage_max ?? 5
  /** Does one side hold any measure? (0 is empty for laize / poids / stab, a value for vrillage.) */
  const aDesValeurs = (cote: 'sst' | 'tirelle') =>
    [detail[`laize_${cote}`], detail[`poids_${cote}`], detail[`stabH_${cote}`], detail[`stabL_${cote}`]].some((v) => Number(v) !== 0)
    || detail[`vrillage_${cote}`] != null
    || Number(detail[`laizeUtile_${cote}`] ?? 0) !== 0
    || (cote === 'tirelle' && (detail.allongementH_tirelle != null || detail.allongementL_tirelle != null))
  // The allongement (Malterre only, off by default): shown when the reference
  // asks it, or when the lot already holds a value.
  const allongementDemande = !!controles.mesures?.malterre?.allongement
  const voirAllongement = allongementDemande || detail.allongementH_tirelle != null || detail.allongementL_tirelle != null
  const tolAllong = detail.allongement_tolerance
  /** A measure the reference does not ask of a side has no line on that side
   *  (the chip of the card names it), unless the lot holds a value for it — the
   *  lab tablet's rule (Vincent 2026-11-24, ref 1731: no dyer vrillage). */
  const voir = (cote: 'sst' | 'tirelle', mesure: 'laize' | 'laizeUtile' | 'poids' | 'stabilites' | 'vrillage') => {
    const qui = cote === 'sst' ? 'ennoblisseur' : 'malterre'
    // The laize utile (#1448) is off by default: shown only when the reference
    // asks it, or when the lot holds one.
    if (mesure === 'laizeUtile') return (controles[qui] && !!controles.mesures?.[qui]?.laizeUtile) || Number(detail[`laizeUtile_${cote}`] ?? 0) !== 0
    if (controles[qui] && controles.mesures?.[qui]?.[mesure] !== false) return true
    if (mesure === 'stabilites') return detail[`stabH_${cote}`] != null || detail[`stabL_${cote}`] != null
    if (mesure === 'vrillage') return detail[`vrillage_${cote}`] != null
    return Number(detail[`${mesure}_${cote}`]) !== 0
  }
  return (
    <>
      {/* Sous-Traitant */}
      <SidebarCard title="Sous-Traitant" icon={<Factory className="h-3.5 w-3.5 text-accent" />} highlight={isEditing} aside={<SansControle qui="ennoblisseur" asked={controles.ennoblisseur} mesures={controles.mesures?.ennoblisseur} />}>
        <CarteSansValeur.Provider value={!aDesValeurs('sst')}>
        {voir('sst', 'laize') && <KVNum label="Laize HT" titre="Laize hors tout" field="laize_sst" detailVal={detail.laize_sst} conformKind="laize" bounds={bounds} isEditing={isEditing} edit={edit} onEditField={onEditField} />}
        {voir('sst', 'laizeUtile') && <KVNum label="Laize utile" field="laizeUtile_sst" detailVal={detail.laizeUtile_sst ?? 0} conformKind="laizeUtile" bounds={bounds} isEditing={isEditing} edit={edit} onEditField={onEditField} />}
        {voir('sst', 'poids') && <KVNum label="Poids" field="poids_sst" detailVal={detail.poids_sst} conformKind="poids" bounds={bounds} isEditing={isEditing} edit={edit} onEditField={onEditField} />}
        {voir('sst', 'stabilites') && (
          <>
            <KVNum label="Stab H" field="stabH_sst" detailVal={detail.stabH_sst} conformKind="stabH" bounds={bounds} zeroIsValue isEditing={isEditing} edit={edit} onEditField={onEditField} />
            <KVNum label="Stab L" field="stabL_sst" detailVal={detail.stabL_sst} conformKind="stabL" bounds={bounds} zeroIsValue isEditing={isEditing} edit={edit} onEditField={onEditField} />
          </>
        )}
        {voir('sst', 'vrillage') && <KVVrillage label="Vrillage" field="vrillage_sst" detailVal={detail.vrillage_sst ?? null} max={vrillageMax} isEditing={isEditing} edit={edit} onEditField={onEditField} />}
        </CarteSansValeur.Provider>
      </SidebarCard>

      {/* Tirelle */}
      <SidebarCard title="Tirelle" icon={<Ruler className="h-3.5 w-3.5 text-accent" />} highlight={isEditing} aside={<SansControle qui="Malterre" asked={controles.malterre} mesures={controles.mesures?.malterre} />}>
        <CarteSansValeur.Provider value={!aDesValeurs('tirelle')}>
        {voir('tirelle', 'laize') && <KVNum label="Laize HT" titre="Laize hors tout" field="laize_tirelle" detailVal={detail.laize_tirelle} conformKind="laize" bounds={bounds} isEditing={isEditing} edit={edit} onEditField={onEditField} />}
        {voir('tirelle', 'laizeUtile') && <KVNum label="Laize utile" field="laizeUtile_tirelle" detailVal={detail.laizeUtile_tirelle ?? 0} conformKind="laizeUtile" bounds={bounds} isEditing={isEditing} edit={edit} onEditField={onEditField} />}
        {voir('tirelle', 'poids') && <KVNum label="Poids" field="poids_tirelle" detailVal={detail.poids_tirelle} conformKind="poids" bounds={bounds} isEditing={isEditing} edit={edit} onEditField={onEditField} />}
        {voir('tirelle', 'stabilites') && (
          <>
            <KVNum label="Stab H" field="stabH_tirelle" detailVal={detail.stabH_tirelle} conformKind="stabH" bounds={bounds} zeroIsValue isEditing={isEditing} edit={edit} onEditField={onEditField} />
            <KVNum label="Stab L" field="stabL_tirelle" detailVal={detail.stabL_tirelle} conformKind="stabL" bounds={bounds} zeroIsValue isEditing={isEditing} edit={edit} onEditField={onEditField} />
          </>
        )}
        {voir('tirelle', 'vrillage') && <KVVrillage label="Vrillage" field="vrillage_tirelle" detailVal={detail.vrillage_tirelle ?? null} max={vrillageMax} isEditing={isEditing} edit={edit} onEditField={onEditField} />}
        {voirAllongement && (
          <>
            <KVAllongement label="Allong. H" titre="Allongement en hauteur" field="allongementH_tirelle" detailVal={detail.allongementH_tirelle ?? null} tol={tolAllong?.h} isEditing={isEditing} edit={edit} onEditField={onEditField} />
            <KVAllongement label="Allong. L" titre="Allongement en largeur" field="allongementL_tirelle" detailVal={detail.allongementL_tirelle ?? null} tol={tolAllong?.l} isEditing={isEditing} edit={edit} onEditField={onEditField} />
          </>
        )}
        {detail.coloris_controle && (detail.coloris_controle.demande || detail.coloris_controle.est_rond0) && (
          <KVColoris controle={detail.coloris_controle} detailVal={detail.coloris_tirelle ?? null} isEditing={isEditing} edit={edit} onEditField={onEditField} />
        )}
        {detail.labo && (
          <KV
            label="Labo"
            value={
              <span className="text-xs font-medium text-muted-foreground">
                {detail.labo.libelle}
              </span>
            }
          />
        )}
        </CarteSansValeur.Provider>
      </SidebarCard>

      {/* Observations + emplacement + archivage */}
      {!passeAnterieure && <SidebarCard title="Observations" icon={<ClipboardCheck className="h-3.5 w-3.5 text-accent" />} highlight={isEditing}>
        {isEditing && edit ? (
          <textarea
            rows={4}
            value={edit.observations}
            onChange={(e) => onEditField('observations', e.target.value)}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
          />
        ) : detail.observations?.trim() ? (
          <p className="text-sm text-muted-foreground whitespace-pre-line">{detail.observations}</p>
        ) : (
          <p className="text-sm text-muted-foreground italic">Aucune observation</p>
        )}
        <div className="mt-3 space-y-1.5">
          <KV
            label="Emplacement"
            value={
              isEditing && edit ? (
                <BoiteTirellePicker valeur={edit.emplacement_tirelle} onChange={(b) => onEditField('emplacement_tirelle', b)} />
              ) : (
                <BoiteTirelleValeur valeur={detail.emplacement_tirelle} />
              )
            }
          />
        </div>
      </SidebarCard>}
    </>
  )
}

function SidebarCard({ title, icon, highlight, aside, children }: { title: string; icon: React.ReactNode; highlight?: boolean; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className={cn('rounded-lg border bg-card p-3 shadow-sm', highlight && editCardClass)}>
      <div className="flex items-center gap-2 mb-2">
        {icon}
        <h3 className="text-sm font-semibold">{title}</h3>
        {aside}
      </div>
      <div className="space-y-1.5">{children}</div>
    </div>
  )
}

/** Neutral chip: the lot's reference does not ask this control (Finis ›
 *  Références › Informations) — nothing to measure, nothing to chase. */
function SansControle({ qui, asked, mesures }: {
  qui: string
  asked: boolean
  mesures?: { laize: boolean; laizeUtile?: boolean; poids: boolean; stabilites: boolean; vrillage?: boolean }
}) {
  // A side asked with every measure: nothing to say. Some measures off (#1345):
  // name them, e.g. « Sans stabilités (réf.) » on a bord côte.
  const absentes = asked && mesures
    ? ([['laize', 'laize hors tout'], ['poids', 'poids'], ['stabilites', 'stabilités'], ['vrillage', 'vrillage']] as const).filter(([k]) => mesures[k] === false).map(([, l]) => l)
    : []
  if (asked && absentes.length === 0) return null
  const quoi = asked ? absentes.join(', ') : `contrôle ${qui}`
  return (
    <span
      className="ml-auto rounded-full border border-border/60 bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
      title={asked
        ? `La référence ne demande pas ${absentes.length > 1 ? 'ces mesures' : 'cette mesure'} au contrôle ${qui} (Finis › Références › Informations) : ${absentes.length > 1 ? 'elles ne sont' : 'elle n’est'} jamais attendue${absentes.length > 1 ? 's' : ''}.`
        : `La référence ne demande pas de contrôle ${qui} (Finis › Références › Informations) : aucune mesure n’est attendue.`}
    >
      Sans {quoi} (réf.)
    </span>
  )
}

function KV({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 min-h-[1.75rem]">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-sm text-right truncate">{value}</span>
    </div>
  )
}

function KVNum({
  label,
  field,
  detailVal,
  dec = 0,
  isEditing,
  edit,
  onEditField,
  conformKind,
  bounds,
  rdtBounds,
  zeroIsValue,
  titre,
}: {
  label: string
  /** The full name on hover, when the label is shortened (« Laize HT »). */
  titre?: string
  field: keyof EditState
  /** null = not measured. */
  detailVal: number | null
  dec?: number
  isEditing: boolean
  edit: EditState | null
  onEditField: <K extends keyof EditState>(key: K, value: string) => void
  conformKind?: ConformKind
  bounds?: RefBounds
  rdtBounds?: Tolerance
  /** The stabilités: 0 is a measure, only null / empty is « not measured » (#1358). */
  zeroIsValue?: boolean
}) {
  // Conformity is computed off the live value: the edited string while editing,
  // the saved value otherwise — so the marker + gauge update as the user types.
  const raw = isEditing && edit ? edit[field].trim().replace(',', '.') : null
  const lu: number | null = raw === null ? detailVal : raw === '' || isNaN(Number(raw)) ? null : Number(raw)
  // Laize / poids / rendement: 0 means empty.
  const currentVal: number | null = lu === 0 && !zeroIsValue ? null : lu
  const tol = conformKind ? resolveTolerance(conformKind, bounds, rdtBounds) : null
  const conform = tol && currentVal !== null ? checkConform(currentVal, tol, zeroIsValue) : null
  const affiche = detailVal === null || (detailVal === 0 && !zeroIsValue) ? '' : fmtNum(detailVal, dec)
  return (
    <MesureRow
      label={label}
      titre={titre}
      gauge={tol && <ToleranceGauge value={currentVal ?? 0} tol={tol} conform={conform} dec={dec} zeroIsValue={zeroIsValue} />}
      schema={conformKind && conformKind !== 'rendement' ? conformKind : undefined}
      isEditing={isEditing && !!edit}
    >
      <MarkerSlot conform={conform} />
      {isEditing && edit ? (
        <input
          type="number"
          step="any"
          value={edit[field]}
          onChange={(e) => onEditField(field, e.target.value)}
          className="h-7 px-2 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring text-right w-[72px] tabular-nums"
        />
      ) : (
        <span className="tabular-nums text-sm">{affiche}</span>
      )}
    </MesureRow>
  )
}

/** One measure on one line: label | tolerance gauge | marker + value (Vincent
 *  2026-11-02 — the label used to sit above the gauge, a line per measure lost).
 *  Aligned on the gauge's bar: label and value are nudged so their text centre
 *  meets the bar, the bound labels hang under the bar. */
/** The conformity marker in a fixed-width slot, empty when there is none, so
 *  the values of a card line up on their left edge. */
function MarkerSlot({ conform }: { conform: boolean | null }) {
  return <span className="w-4 flex-shrink-0 inline-flex justify-center"><ConformMarker conform={conform} /></span>
}

/** True inside a card with no value at all (view mode): the value slot then
 *  collapses and every gauge starts right after its label (Vincent 2026-11-02). */
const CarteSansValeur = createContext(false)

function MesureRow({ label, titre, gauge, isEditing, schema, children }: { label: string; titre?: string; gauge: React.ReactNode; isEditing: boolean; schema?: SchemaKind; children: React.ReactNode }) {
  const sansValeur = useContext(CarteSansValeur) && !isEditing
  return (
    <div className="flex items-start gap-2 min-h-[1.75rem]">
      <LabelMesure label={label} titre={titre} aide={schema && <SchemaControle kind={schema} />} />
      {/* The value sits between the label and the gauge, so every gauge runs to
          the card's edge whether the lot is measured or not (Vincent 2026-11-02). */}
      {!sansValeur && (
        // Left-aligned: the marker has its own fixed slot and every value starts
        // at the same x, whatever its width (Vincent 2026-11-03).
        <span className={cn('flex-shrink-0 inline-flex items-center justify-start gap-1.5', isEditing ? 'w-[96px] -mt-1.5' : 'w-[58px] -mt-0.5')}>
          {children}
        </span>
      )}
      <div className="flex-1 min-w-0 pt-[5px] pl-1">{gauge}</div>
    </div>
  )
}

/** A measure's label. With `aide`, hovering it explains the measure (the
 *  drawing): on the TITLE, not the gauge — the title is what one wonders about,
 *  and the gauge stays free while typing (Vincent 2026-11-02). Dotted underline
 *  + help cursor say it can be hovered. */
function LabelMesure({ label, titre, aide }: { label: string; titre?: string; aide?: React.ReactNode }) {
  const cls = 'text-xs leading-4 text-muted-foreground whitespace-nowrap'
  if (!aide) return <span className={cn('w-[60px] flex-shrink-0', cls)} title={titre}>{label}</span>
  return (
    // flex: the Tooltip's inline-flex wrapper would otherwise sit on the text
    // baseline of a taller line box and push the label 6 px under its value.
    <span className="w-[60px] flex-shrink-0 flex">
      <Tooltip side="left" content={aide}>
        <span className={cn(cls, 'cursor-pointer underline decoration-dotted decoration-muted-foreground/50 underline-offset-2')}>{label}</span>
      </Tooltip>
    </span>
  )
}

/** A vrillage measure (LIVA #1332): a % ≥ 0, conforme up to `max` included.
 *  Unlike KVNum, 0 is a measure (perfect) and empty means « not measured ». */
function KVVrillage({
  label,
  field,
  detailVal,
  max,
  isEditing,
  edit,
  onEditField,
}: {
  label: string
  field: 'vrillage_sst' | 'vrillage_tirelle'
  detailVal: number | null
  max: number
  isEditing: boolean
  edit: EditState | null
  onEditField: <K extends keyof EditState>(key: K, value: string) => void
}) {
  const raw = isEditing && edit ? edit[field].trim().replace(',', '.') : null
  const currentVal: number | null = raw === null ? detailVal : raw === '' || isNaN(Number(raw)) ? null : Number(raw)
  const conform = currentVal === null ? null : currentVal <= max
  return (
    <MesureRow
      label={label}
      gauge={<ToleranceGauge value={currentVal ?? 0} tol={{ min: 0, max }} conform={conform} dec={0} zeroIsValue />}
      schema="vrillage"
      isEditing={isEditing && !!edit}
    >
          <MarkerSlot conform={conform} />
          {isEditing && edit ? (
            <span className="inline-flex items-center gap-1">
              <input
                type="number"
                step="any"
                min={0}
                inputMode="decimal"
                value={edit[field]}
                // A vrillage is never negative: the minus sign is not accepted.
                onChange={(e) => onEditField(field, e.target.value.replace(/-/g, ''))}
                onKeyDown={(e) => { if (e.key === '-') e.preventDefault() }}
                className="h-7 px-2 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring text-right w-[56px] tabular-nums"
              />
              <span className="text-xs text-muted-foreground">%</span>
            </span>
          ) : (
            <span className="tabular-nums text-sm">{detailVal === null ? '' : `${fmtNum(detailVal, Number.isInteger(detailVal) ? 0 : 1)} %`}</span>
          )}
    </MesureRow>
  )
}

/** An allongement measure (2026-11-10, lib/allongement.ts): Laetitia stretches a
 *  10 cm strip beside a ruler, 19 cm = 90 %. A % >= 0 where 0 is a measure and
 *  empty is « not measured »; conforme inside the fiche's min · max (0 = no bound). */
function KVAllongement({
  label,
  titre,
  field,
  detailVal,
  tol,
  isEditing,
  edit,
  onEditField,
}: {
  label: string
  titre: string
  field: 'allongementH_tirelle' | 'allongementL_tirelle'
  detailVal: number | null
  tol?: { min: number; max: number }
  isEditing: boolean
  edit: EditState | null
  onEditField: <K extends keyof EditState>(key: K, value: string) => void
}) {
  const raw = isEditing && edit ? edit[field].trim().replace(',', '.') : null
  const currentVal: number | null = raw === null ? detailVal : raw === '' || isNaN(Number(raw)) ? null : Number(raw)
  const bande: Tolerance = { min: tol && tol.min > 0 ? tol.min : null, max: tol && tol.max > 0 ? tol.max : null }
  const conform = currentVal === null ? null : checkConform(currentVal, bande, true)
  return (
    <MesureRow
      label={label}
      titre={titre}
      gauge={<ToleranceGauge value={currentVal ?? 0} tol={bande} conform={conform} dec={0} zeroIsValue />}
      isEditing={isEditing && !!edit}
    >
      <MarkerSlot conform={conform} />
      {isEditing && edit ? (
        <span className="inline-flex items-center gap-1">
          <input
            type="number"
            step="any"
            min={0}
            inputMode="decimal"
            value={edit[field]}
            // An allongement is never negative: the minus sign is not accepted.
            onChange={(e) => onEditField(field, e.target.value.replace(/-/g, ''))}
            onKeyDown={(e) => { if (e.key === '-') e.preventDefault() }}
            className="h-7 px-2 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring text-right w-[56px] tabular-nums"
          />
          <span className="text-xs text-muted-foreground">%</span>
        </span>
      ) : (
        <span className="tabular-nums text-sm whitespace-nowrap">{detailVal === null ? '' : `${fmtNum(detailVal, Number.isInteger(detailVal) ? 0 : 1)} %`}</span>
      )}
    </MesureRow>
  )
}

/** Malterre's coloris check (LIVA #1332): Laetitia's round of the tirelle
 *  against the rond 0 of the ref + coloris in the binder — Conforme or Écart,
 *  the why in the observations. The rond 0 lot owes nothing: its round IS the
 *  reference. Hover: the drawing + the binder as ETM sees it. */
function KVColoris({
  controle,
  detailVal,
  isEditing,
  edit,
  onEditField,
}: {
  controle: ColorisControle
  detailVal: 'conforme' | 'ecart' | null
  isEditing: boolean
  edit: EditState | null
  onEditField: <K extends keyof EditState>(key: K, value: string) => void
}) {
  const current = isEditing && edit ? (edit.coloris_tirelle || null) : detailVal
  const sansValeur = useContext(CarteSansValeur) && !(isEditing && !!edit)
  const r0 = controle.rond0
  const classeur = (
    <div className="w-[220px]">
      <SchemaControle kind="coloris" />
      <p className="mt-1 text-[11px] font-normal">
        {r0
          ? `Rond 0 : lot ${r0.lot || '—'}${r0.date ? ` du ${formatHfsqlDate(r0.date.replace(/-/g, ''))}` : ''}`
          : 'Rond 0 inconnu (coloris du lot non renseigné).'}
      </p>
      {controle.historique.length > 0 && (
        <div className="mt-2 border-t border-border/60 pt-1.5 space-y-0.5">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">Derniers lots</p>
          {controle.historique.map((h) => (
            <div key={h.idsuivilot} className="flex items-center justify-between gap-2 text-[11px] font-normal">
              <span className="tabular-nums truncate">
                {h.lot || '—'}
                {h.idsuivilot === r0?.idsuivilot && <span className="ml-1 text-amber-700 font-medium">rond 0</span>}
              </span>
              <span className={cn(
                h.verdict === 'conforme' && 'text-green-700',
                h.verdict === 'ecart' && 'text-destructive',
                !h.verdict && 'text-muted-foreground',
              )}>
                {h.verdict === 'conforme' ? 'Conforme' : h.verdict === 'ecart' ? 'Écart' : '—'}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
  return (
    <>
      {/* Same line as the measures: label | verdict centred under the gauges. */}
      <div className="w-full flex items-center gap-2 min-h-[1.75rem]">
        <LabelMesure label="Coloris" aide={classeur} />
        {/* Empty value slot, as wide as the measures', so the verdict centres on the gauges above. */}
        {!sansValeur && <span className={cn('flex-shrink-0', isEditing ? 'w-[96px]' : 'w-[58px]')} />}
        <div className="flex-1 min-w-0 pl-1 flex justify-center">
        {controle.est_rond0 ? (
          <span className="text-xs text-amber-700 font-medium">Rond 0 de la réf. - coloris</span>
        ) : (
          <>
            {isEditing && edit ? (
              <span className="flex-shrink-0 inline-flex rounded-md border border-input bg-white overflow-hidden">
                {([['conforme', 'Conforme'], ['ecart', 'Écart']] as const).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    // A second click on the active choice clears it (not compared yet).
                    onClick={() => onEditField('coloris_tirelle', edit.coloris_tirelle === k ? '' : k)}
                    className={cn(
                      'px-2.5 h-7 text-xs transition-colors',
                      k === 'ecart' && 'border-l border-input',
                      edit.coloris_tirelle === k
                        ? (k === 'conforme' ? 'bg-green-600 text-white font-medium' : 'bg-destructive text-white font-medium')
                        : 'text-muted-foreground hover:bg-accent/10',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </span>
            ) : current ? (
              <span className="flex-shrink-0 inline-flex items-center gap-1.5 text-sm">
                <ConformMarker conform={current === 'conforme'} />
                {current === 'conforme' ? 'Conforme' : 'Écart'}
              </span>
            ) : (
              <span className="flex-shrink-0 text-xs italic text-muted-foreground">à comparer</span>
            )}
          </>
        )}
        </div>
      </div>
    </>
  )
}

// ── Documents tab (read-only, reuses commande-sst endpoints) ──

function DocumentsTab({ commandeId }: { commandeId: number }) {
  const [viewDoc, setViewDoc] = useState<DocRow | null>(null)
  const { data: docs, isLoading } = useQuery({
    queryKey: ['suivi-lot-docs', commandeId],
    queryFn: () => apiFetch<DocRow[]>(`/commandes-sous-traitant/${commandeId}/documents`),
    enabled: commandeId > 0,
  })

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-6">
        <Loader2 className="h-5 w-5 animate-spin text-accent" />
      </div>
    )
  }
  if (!docs || docs.length === 0) {
    return <p className="text-sm text-muted-foreground italic">Aucun document</p>
  }
  return (
    <>
      {docs.map((d) => (
        <button
          key={d.IDged}
          type="button"
          onClick={() => setViewDoc(d)}
          className="w-full text-left p-3 rounded-lg border bg-card shadow-sm cursor-pointer hover:border-accent/40 transition-colors"
        >
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-accent flex-shrink-0" />
            <span className="text-sm font-medium truncate flex-1">{d.nom || `Document #${d.IDged}`}</span>
          </div>
          {!!d.type_nom && <p className="text-[11px] text-muted-foreground mt-1 ml-6">{d.type_nom}</p>}
          {!!d.commentaire?.trim() && <p className="text-[11px] text-muted-foreground mt-0.5 ml-6 truncate">{d.commentaire}</p>}
        </button>
      ))}
      <DocViewDialog doc={viewDoc} commandeId={commandeId} onClose={() => setViewDoc(null)} />
    </>
  )
}

function DocViewDialog({ doc, commandeId, onClose }: { doc: DocRow | null; commandeId: number; onClose: () => void }) {
  const [fichierOk, setFichierOk] = useState<boolean | null>(null)
  const url = doc ? `${API_URL}/commandes-sous-traitant/${commandeId}/documents/${doc.IDged}/fichier` : ''

  useEffect(() => {
    if (!doc) { setFichierOk(null); return }
    let cancelled = false
    fetch(url, { method: 'HEAD', credentials: 'include' })
      .then((r) => { if (!cancelled) setFichierOk(r.ok) })
      .catch(() => { if (!cancelled) setFichierOk(false) })
    return () => { cancelled = true }
  }, [doc, url])

  if (!doc) return null
  return (
    <Dialog open={!!doc} onOpenChange={() => onClose()}>
      {fichierOk ? (
        <div className="relative z-50 w-[60vw] max-w-3xl h-[90vh]" onClick={(e) => e.stopPropagation()}>
          <iframe src={`${url}#view=FitH`} className="w-full h-full rounded-lg" title={doc.nom ?? 'Document'} />
        </div>
      ) : (
        <DialogContent className="max-w-sm" onClose={onClose}>
          <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
            <FileText className="h-12 w-12 opacity-30 mb-2" />
            <p className="text-sm">{fichierOk === null ? 'Chargement…' : 'Aucun document attaché'}</p>
          </div>
        </DialogContent>
      )}
    </Dialog>
  )
}

// ── Roll quality history (icon + hover tooltip on a piece row) ──────

// One hue per quality stage so the user reads the source at a glance.
const QUALITY_SOURCE_META: Record<string, { dot: string; text: string }> = {
  Tricotage: { dot: 'bg-amber-500', text: 'text-amber-700' },
  'Défaut tricotage': { dot: 'bg-amber-600', text: 'text-amber-800' },
  Ennoblisseur: { dot: 'bg-sky-500', text: 'text-sky-700' },
  'Contrôle fini': { dot: 'bg-teal-500', text: 'text-teal-700' },
}

function QualityHistoryCell({ numero, quality }: { numero: string; quality: QualityEntry[] }) {
  if (quality.length === 0) return null
  // Any "Défaut*" entry → flag the icon as a defect (amber triangle), else a comment bubble.
  const hasDefaut = quality.some((q) => q.source.toLowerCase().startsWith('défaut'))
  const Icon = hasDefaut ? AlertTriangle : MessageSquare
  return (
    <Tooltip
      side="left"
      content={
        <div className="w-64 space-y-2 py-0.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Historique qualité — {numero}
          </p>
          <ul className="space-y-1.5">
            {quality.map((q, i) => {
              const meta = QUALITY_SOURCE_META[q.source] ?? { dot: 'bg-zinc-400', text: 'text-zinc-600' }
              return (
                <li key={i} className="flex gap-1.5">
                  <span className={cn('mt-1 h-1.5 w-1.5 rounded-full flex-shrink-0', meta.dot)} />
                  <div className="min-w-0">
                    <span className={cn('text-[11px] font-semibold', meta.text)}>{q.source}</span>
                    {!!q.author && <span className="text-[11px] text-muted-foreground"> · {q.author}</span>}
                    <p className="text-xs text-foreground whitespace-pre-line break-words">{q.text}</p>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      }
    >
      <Icon className={cn('h-3.5 w-3.5 cursor-pointer', hasDefaut ? 'text-amber-600' : 'text-accent')} aria-label="Historique qualité" />
    </Tooltip>
  )
}

// ── Client tab ───────────────────────────────────────────

// ── Reprises (lib/reprises.ts on the API) ────────────────
//
// A reprise is data since 2026-10-12: the lot keeps the dyer's number, each
// return to the dyer is a row (who, when, why, back when). Historical ones
// come from the old « R » suffixes, undated.

function fmtDateHeure(iso: string | null): string {
  if (!iso) return ''
  const [d, h] = iso.split('T')
  const [y, m, j] = d.split('-')
  return h ? `${j}/${m}/${y} ${h}` : `${j}/${m}/${y}`
}

function ReprisesCard({ reprises }: { reprises: RepriseLot[] }) {
  if (reprises.length === 0) return null
  return (
    <div className="rounded-xl border bg-card shadow-sm p-4">
      <div className="flex items-center gap-2 mb-3">
        <RotateCcw className="h-4 w-4 text-accent" />
        <h2 className="text-sm font-semibold">Reprises chez l’ennoblisseur</h2>
        <Badge variant="secondary" className="text-xs ml-auto">{reprises.length}</Badge>
      </div>
      <div className="space-y-2">
        {reprises.map((r) => {
          const ouverte = r.statut === 'ouverte'
          return (
            <div
              key={r.id}
              className={cn(
                'rounded-lg border-l-4 border border-border/60 bg-zinc-100/80 p-3',
                ouverte ? 'border-l-orange-500/60' : 'border-l-border',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className={cn('h-7 w-7 rounded-md flex items-center justify-center flex-shrink-0', ouverte ? 'bg-orange-500/10' : 'bg-muted')}>
                    <RotateCcw className={cn('h-3.5 w-3.5', ouverte ? 'text-orange-600' : 'text-muted-foreground')} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">Reprise {r.rang}</p>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {r.rouleaux} rouleau{r.rouleaux > 1 ? 'x' : ''}
                      {r.origine === 'historique' && r.lot_saisi ? ` · saisie « ${r.lot_saisi} » avant ETM` : ''}
                    </p>
                  </div>
                </div>
                {ouverte
                  ? <Badge variant="outline" className="text-[10px] py-0 border-orange-200 bg-orange-100 text-orange-800">Chez l’ennoblisseur</Badge>
                  : <Badge variant="outline" className="text-[10px] py-0">Revenue</Badge>}
              </div>
              {r.motif?.trim() && (
                <div className="flex items-start gap-1.5 mt-2 ml-9">
                  <MessageSquare className="h-3 w-3 text-muted-foreground/50 flex-shrink-0 mt-0.5" />
                  <p className="text-[11px] text-muted-foreground italic">{r.motif.trim()}</p>
                </div>
              )}
              <div className="flex items-center gap-3 mt-2 ml-9 text-[11px] text-muted-foreground flex-wrap">
                {r.origine === 'historique'
                  ? <span>Date inconnue (lot suffixé à la main)</span>
                  : (
                    <>
                      {r.envoye_le && <span>Envoyée le {fmtDateHeure(r.envoye_le)}{r.envoye_par ? ` par ${r.envoye_par}` : ''}</span>}
                      {r.retour_le && <span>Revenue le {fmtDateHeure(r.retour_le)}{r.retour_par ? ` par ${r.retour_par}` : ''}</span>}
                    </>
                  )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

interface SansControlePayload {
  motif: string
  rouleaux: Array<{ id: number; second_choix: boolean; observations: string }>
}

type ChoixRouleau = { second_choix: boolean; observations: string }

/** « Valider sans contrôle » (LIVA #1419): a lot no control will come for
 *  (unusable, settled with the dyer). The motif goes to the Journal; each roll
 *  still in stock is proposed in 2e choix, with its own note. */
function ValiderSansControleDialog({
  open, lot, pieces, isPending, error, onCancel, onConfirm,
}: {
  open: boolean
  lot: string
  pieces: PieceRow[]
  isPending: boolean
  error: string | null
  onCancel: () => void
  onConfirm: (p: SansControlePayload) => void
}) {
  const enStock = useMemo(() => pieces.filter((p) => !p.expedie), [pieces])
  const [motif, setMotif] = useState('')
  const [rouleaux, setRouleaux] = useState<Record<number, ChoixRouleau>>({})
  useEffect(() => {
    if (!open) return
    setMotif('')
    setRouleaux(Object.fromEntries(enStock.map((p) => [p.IDstock_fini, { second_choix: true, observations: p.observations ?? '' }])))
    // Reset only when the dialog opens: a background refetch must not wipe what is typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const choix = (p: PieceRow): ChoixRouleau => rouleaux[p.IDstock_fini] ?? { second_choix: true, observations: p.observations ?? '' }
  const maj = (p: PieceRow, patch: Partial<ChoixRouleau>) =>
    setRouleaux((prev) => ({ ...prev, [p.IDstock_fini]: { ...choix(p), ...prev[p.IDstock_fini], ...patch } }))
  const tous2e = enStock.length > 0 && enStock.every((p) => choix(p).second_choix)

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !isPending) onCancel() }}>
      <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto" onClose={onCancel}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldOff className="h-5 w-5 text-accent" />
            Valider le lot {lot} sans contrôle
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Motif</label>
            <textarea
              value={motif}
              onChange={(e) => setMotif(e.target.value)}
              rows={2}
              autoFocus
              placeholder="Lot inutilisable, accord avec l’ennoblisseur…"
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
            />
          </div>
          {enStock.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-muted-foreground">Rouleaux</label>
                <button
                  type="button"
                  onClick={() => enStock.forEach((p) => maj(p, { second_choix: !tous2e }))}
                  className="text-xs text-accent hover:underline"
                >
                  {tous2e ? 'Aucun en 2e choix' : 'Tous en 2e choix'}
                </button>
              </div>
              {enStock.map((p) => {
                const r = choix(p)
                return (
                  <div key={p.IDstock_fini} className="rounded-lg border border-border/60 bg-zinc-100/80 p-2.5 space-y-2">
                    <div className="flex items-center gap-3">
                      <span className="text-sm font-medium tabular-nums">{p.numero}</span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {fmtNum(p.metrage, 1)} Ml · {fmtNum(p.poids, 1)} Kg
                      </span>
                      <span className="ml-auto text-xs text-muted-foreground">2e choix</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={r.second_choix}
                        title={r.second_choix ? 'Rouleau en 2e choix' : 'Rouleau en 1er choix'}
                        onClick={() => maj(p, { second_choix: !r.second_choix })}
                        className={cn(
                          'relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors',
                          'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                          r.second_choix ? 'bg-accent shadow-inner' : 'bg-zinc-300 hover:bg-zinc-400/80',
                        )}
                      >
                        <span className={cn(
                          'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-200 ease-out',
                          r.second_choix ? 'translate-x-[18px]' : 'translate-x-0.5',
                        )} />
                      </button>
                    </div>
                    <input
                      type="text"
                      value={r.observations}
                      onChange={(e) => maj(p, { observations: e.target.value })}
                      placeholder="Commentaire, défauts…"
                      className="w-full h-8 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                  </div>
                )
              })}
            </div>
          )}
          {error && (
            <div className="flex items-start gap-2 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" /><span>{error}</span>
            </div>
          )}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={onCancel} disabled={isPending}>Annuler</Button>
          <Button
            onClick={() => onConfirm({
              motif: motif.trim(),
              rouleaux: enStock.map((p) => ({ id: p.IDstock_fini, ...choix(p) })),
            })}
            disabled={!motif.trim() || isPending}
          >
            {isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />}
            Valider
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** « Reprendre »: the motif is asked before the lot goes back to the dyer. */
function RepriseMotifDialog({
  open, lot, isPending, error, initialMotif = '', avecNature = false, initialNature = 'rame', onCancel, onConfirm,
}: {
  open: boolean
  lot: string
  isPending: boolean
  error: string | null
  /** A refused soumission pre-fills the client's reason. */
  initialMotif?: string
  /** Ask whether the lot goes back on the stenter or back to the dye (LIVA #1313):
   *  only where the client checks the coloris — a re-dye asks it again. */
  avecNature?: boolean
  initialNature?: 'rame' | 'teinture'
  onCancel: () => void
  onConfirm: (motif: string, nature: 'rame' | 'teinture') => void
}) {
  const [motif, setMotif] = useState('')
  const [nature, setNature] = useState<'rame' | 'teinture'>('rame')
  useEffect(() => { if (open) { setMotif(initialMotif); setNature(initialNature) } }, [open, initialMotif, initialNature])
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !isPending) onCancel() }}>
      <DialogContent className="max-w-md" onClose={onCancel}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RotateCcw className="h-5 w-5 text-accent" />
            Reprendre le lot {lot}
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          {avecNature && (
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Le lot repart</label>
              <div className="flex gap-1">
                {([['rame', 'En rame'], ['teinture', 'En teinture']] as const).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setNature(k)}
                    className={cn(
                      'flex-1 px-2 py-1.5 text-xs rounded-md border transition-colors',
                      nature === k
                        ? 'bg-accent text-accent-foreground border-accent shadow-sm font-medium'
                        : 'text-muted-foreground border-border hover:bg-accent/10',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {nature === 'teinture' && (
                <p className="text-[11px] text-muted-foreground">Le coloris sera soumis à nouveau au client au retour du lot.</p>
              )}
            </div>
          )}
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Motif de la reprise</label>
            <textarea
              value={motif}
              onChange={(e) => setMotif(e.target.value)}
              rows={3}
              autoFocus
              placeholder="Teinte hors tolérance, laize trop étroite…"
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
            />
          </div>
          <p className="text-[11px] text-muted-foreground">
            Les rouleaux du lot encore en stock partent en reprise. Les contrôles reprennent sur une nouvelle passe, la précédente reste consultable.
          </p>
          {error && (
            <div className="flex items-start gap-2 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" /><span>{error}</span>
            </div>
          )}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={onCancel} disabled={isPending}>Annuler</Button>
          <Button onClick={() => onConfirm(motif.trim(), avecNature ? nature : 'rame')} disabled={!motif.trim() || isPending}>
            {isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5 mr-1.5" />}
            Reprendre
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ── Status footer (multi-state état pill) ────────────────

// Action verbs for the two manual transitions (target état → verb).
const ETAT_ACTION_LABEL: Record<3 | 2, string> = { 3: 'Valider', 2: 'Reprendre' }

function EtatFooter({
  current,
  canManage,
  onChange,
  isChanging,
  disabled,
}: {
  current: Etat
  canManage: boolean
  onChange: (next: Etat) => void
  isChanging: boolean
  disabled: boolean
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const meta = ETAT_META[current]
  const Icon = meta.icon

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  useEffect(() => {
    if (disabled || !canManage) setMenuOpen(false)
  }, [disabled, canManage])

  return (
    <div ref={rootRef} className="flex-shrink-0 relative">
      <div className={cn('rounded-xl border shadow-sm overflow-hidden flex items-stretch h-11', meta.solidBg)}>
        <div className="flex items-center gap-2 px-3 flex-1 text-white min-w-0">
          <Icon className="h-4 w-4 flex-shrink-0" />
          <span className="text-sm font-bold uppercase tracking-wide truncate">{meta.label}</span>
        </div>
        {/* Read-only for non-responsables: pill only, no verdict control. */}
        {canManage && (
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            disabled={disabled || isChanging}
            title="Changer le statut"
            className="px-3.5 bg-white/15 hover:bg-white/25 active:bg-white/30 disabled:bg-white/5 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-semibold border-l border-white/25 flex items-center gap-1.5 transition-colors"
          >
            {isChanging ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ChevronUp className={cn('h-3.5 w-3.5 transition-transform', menuOpen && 'rotate-180')} />}
            Changer
          </button>
        )}
      </div>
      {canManage && menuOpen && (
        <div className="absolute bottom-full right-0 mb-1 w-full min-w-[220px] rounded-lg border bg-white shadow-lg overflow-hidden z-50">
          {ETAT_ACTIONS.map((s) => {
            const m = ETAT_META[s]
            const active = current === s // already in this state → non-actionable
            const SIcon = m.icon
            return (
              <button
                key={s}
                type="button"
                disabled={active}
                onClick={() => {
                  if (!active) onChange(s)
                  setMenuOpen(false)
                }}
                className={cn(
                  'w-full flex items-center gap-2 px-3 py-2 text-sm text-left transition-colors',
                  active ? 'bg-accent/10 text-accent cursor-default' : 'hover:bg-zinc-100',
                )}
              >
                <SIcon className={cn('h-4 w-4', active ? 'text-accent' : m.iconColor)} />
                {ETAT_ACTION_LABEL[s as 3 | 2]}
                {active && <CheckCircle2 className="h-4 w-4 ml-auto text-accent" />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
