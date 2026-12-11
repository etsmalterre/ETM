// Sous-traitants / Commandes — Phase 1.
//
// Mirrors `FilsCommandes.tsx` for the master-detail / sidebar / unsaved-guard
// machinery. Specific to this screen:
//   - header status is `est_soldee` BOOLEAN (not commande_fil's `etat` int)
//   - per-line status is the legacy string `sstatut` — Phase 1 binary toggle
//     maps to the literal values 'En_Cours' / 'Terminé'
//   - lines reference ref_ecru / colori_ecru (Phase 1 = ennoblisseur flow)
//   - no mode_paiement / echeance fields (don't exist on the entity)
//   - line drawer is the "pièces" drawer:
//       * affecter: link existing stock_ecru (tombé-de-métier rolls) to the line
//       * réception: record stock_fini rolls returned dyed
//   - "Délai initial" indicator on each line when date_delai !== date_livraison
//   - Phase 1 gates create + line CRUD to **Ennoblisseur** sous-traitants only;
//     existing non-ennoblisseur commandes remain readable.

import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { FacturesCommande } from '@/components/sst/FacturesCommande'
import { JournalListe, type EntreeJournal } from '@/components/qualite/JournalLot'
import { DelaiQuestion, type DelaiCycle } from '@/components/sst/DelaiQuestion'
import { MailMenuButton, type MailChoix } from '@/components/email/MailMenuButton'
import { createPortal } from 'react-dom'
import { useQuery, useMutation, useQueryClient, useInfiniteQuery, type InfiniteData } from '@tanstack/react-query'
import { UnsavedChangesDialog } from '@/components/shared/UnsavedChangesDialog'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { useUnsavedGuard } from '@/hooks/useUnsavedGuard'
import {
  ShoppingCart,
  Building2,
  Search,
  Layers,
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
  AlertTriangle,
  CheckCircle2,
  Clock,
  History,
  Package,
  Link2,
  Unlink,
  Printer,
  Send,
  FileText,
  Upload,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  RotateCcw,
  Truck,
  HelpCircle,
  Mail,
  Hourglass,
  Scissors,
  BellRing,
  Factory,
  Merge,
  Spline,
  BadgeEuro,
  Cog,
  Users,
  Gift,
} from 'lucide-react'
import { UrgenceChoix, UrgenceEnCours, UrgenceMail, URGENCE_VIDE, jjmmIso, urgenceSaisieManque, useGesteUrgence, type MailUrgence, type UrgenceLigne, type UrgenceSaisie } from '@/components/sst/Urgence'
import { UrgenceIcon } from '@/components/sst/UrgenceIcon'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Tooltip } from '@/components/ui/tooltip'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { PopoverSelect, SearchableCombobox } from '@/components/ui/popover-select'
import { MasterDetailLayout } from '@/components/layout/MasterDetailLayout'
import { useResponsiveLayout } from '@/hooks/useResponsiveLayout'
import { FiniRollIcon } from '@/components/icons/FiniRollIcon'
import { TmRollIcon } from '@/components/icons/TmRollIcon'
import { BobineIcon } from '@/components/icons/BobineIcon'
import { HorsRefBadge, type FilHorsRef } from '@/components/shared/HorsRef'
import { TricobotMascot } from '@/components/icons/TricobotMascot'
import { lireReception, ouvertes, tricobotAttend, TricobotAvatar, useCompteursTricobot, useSaisiesTricobot, type CompteurTricobot, type SaisieTricobot } from '@/components/tricobot/SaisiesTricobot'
import { TricobotPriseEnMain } from '@/components/tricobot/TricobotPriseEnMain'
import { CaseACocher, RollTable } from '@/components/stock/RollTable'
import { ClientReservationBadge } from '@/components/stock/ClientReservationBadge'
import { ReservationsTricotage, type LectureTricotage } from '@/components/commandes/ReservationsTricotage'
import { EtatPill } from '@/lib/etat-stock-fini'
import { RollDefautsIcon, RollObservationsIcon, defautsFini, observationsFini } from '@/components/stock/RollNoteIcons'
import { SendEmailDialog } from '@/components/email/SendEmailDialog'
import { RepriseBadge } from '@/lib/etat-stock-fini'
import { RollNotes } from '@/components/shared/RollNotes'
import { useHasPermission } from '@/contexts/PermissionsContext'
import {
  ML_NON_FACTURES_PERMISSION,
  MlNonFacturesInputs,
  MlNonFacturesMention,
  erreurMlNonFactures,
  parseMlNonFactures,
  saveMlNonFactures,
} from '@/components/shared/MlNonFactures'
import { cn } from '@/lib/utils'
import { LineStat, SOULIGNE_INFO } from '@/components/commandes/LineStat'
import { DelaiField } from '@/components/commandes/DelaiField'
import { formatHfsqlDate, hfsqlDateToInput, inputDateToHfsql } from '@/lib/dates'
import { mergedNumero, splitMergedNumero } from '@/lib/roll-merge'
import { childNumero, cutBase, nextCutIndex } from '@/lib/roll-cut'
import { bonificationDesDefauts, lireDefauts } from '@/lib/bonification'
import { fmtNum } from '@/lib/format'
import { apiFetch, API_URL } from '@/lib/api'
import { invalidateCommandeClientCaches, invalidateLotQualityCaches, invalidateSstCommandeCaches, invalidateStockCaches, STOCK_QUERY_FRESHNESS } from '@/lib/cache-sync'
import { postEmail } from '@/lib/email'
import { sstTypeTagClasses } from '@/lib/sst-type'
import { pruneSelection } from '@/lib/transfert-picker'
import { SmartSearchInput, filterRowsByTags, type SearchTagDef } from '@/components/stock/SmartSearchInput'
import { LotsFilPicker, couvertureFils, type ChoixLots, type FilALancer } from '@/components/fils/LotsFilPicker'
import { RappelButton } from '@/components/rappels/RappelButton'

// ── Constants ──────────────────────────────────────────

const TYPE_ENNOBLISSEUR = 'Ennoblisseur'
const SSTATUT_OPEN = 'En_Cours'
const SSTATUT_DONE = 'Terminé'

const TYPE_TRICOTEUR = 'Tricoteur'

function isLineDone(sstatut: string | null | undefined): boolean {
  return (sstatut ?? '').trim() === SSTATUT_DONE
}

// ── Types ──────────────────────────────────────────────

interface CommandeListRow {
  IDcommande_sous_traitant: number
  IDsous_traitant: number
  date_commande: string | null
  est_soldee: number | null
  /** Computed phase (server-derived). See PhasePill / SST_PHASE_META. */
  phase: SstPhase
  sous_traitant_nom: string
  sous_traitant_type: string | null
  total_eur: number
  total_qte: number
  nb_lignes: number
  earliest_delivery: string | null
  /** Most recent bon-de-commande send date for this commande (envoi_email
   *  IDtype_doc=13), as "YYYY-MM-DD" or null. Fallback anchor for the
   *  `attente_delai` urgency frame when `date_notif` is unset. */
  bon_envoye_at: string | null
  /** Relance date (`commande_sous_traitant.date_notif`, HFSQL YYYYMMDD or
   *  null). Primary anchor for the `attente_delai` urgency frame — see
   *  `attenteDelaiUrgency`. */
  date_notif: string | null
  /** Tricotage only: the late frame computed by the API (lib/sst-tricotage.ts).
   *  No kg gauge on the card (Vincent 2026-11-16): the ennoblissement card. */
  urgence?: 'late' | 'soon' | null
  /** What to do on a red / amber card, in a few words (API lib/raison-commande-sst.ts). */
  raison?: string | null
  /** An urgency asked of the sous-traitant on a line (API lib/urgence-sst.ts): its answer is awaited,
   *  or it is ours to chase (the card is then red). */
  urgence_demandee?: 'attente' | 'a_relancer' | null
  /** A line still to deliver was passed « en urgence », answered or not (the siren, bottom-right of the card). */
  urgente?: boolean
  /** Ennoblissement only: whose move, chase date, open lots and their step. */
  main?: MainCycle | null
  relance?: string | null
  solde?: boolean
  lots?: LotCycle[]
}

/** Ennoblissement: an order's cycle (API lib/cycle-ennoblissement.ts). */
type MainCycle = 'teinturier' | 'nous' | 'client'
type EtapeLot =
  | 'coloris_soumis' | 'reteinture' | 'ok_ramer_a_envoyer' | 'en_rame' | 'coloris_a_soumettre'
  | 'attente_mesures' | 'attente_tirelle' | 'a_soumettre' | 'soumis' | 'refuse_client' | 'rc_a_envoyer' | 'a_valider' | 'en_reprise' | 'valide'
interface LotCycle {
  lot: string
  idsuivilot: number
  etape: EtapeLot
  main: MainCycle | null
  relance: string | null
  /** Working days at the step / the days it gets (5 for the controls); null = no clock. */
  jours?: number | null
  delai?: number | null
}
/** « Reprise du lot MA109438 » / « Reprise des lots MA1 et MA2 ». */
function libelleReprise(lots: string[]): string {
  return lots.length > 1 ? `Reprise des lots ${lots.join(' et ')}` : `Reprise du lot ${lots[0] ?? ''}`
}
interface CycleCommande {
  urgence: 'late' | 'soon' | null
  main: MainCycle | null
  relance: string | null
  solde: boolean
  lots: LotCycle[]
  /** The dyer holds the order past its délai: « Relancer le délai dépassé » is offered (API lib/relance-retard-sst.ts). */
  delaiDepasse?: boolean
  /** attente_delai only: the délai question (API lib/delai-sst.ts, LIVA #1314). */
  delai?: DelaiCycle
  /** En traitement (or a solde at the dyer): bon → earliest open délai. */
  traitement?: TraitementCycle
}
interface TraitementCycle {
  depuis: string | null
  delai: string
  autres: string[]
  /** One entry per working day from the bon to the sortie: who held the hand
   *  (API calendrierTraitement). client = waiting for a coloris answer,
   *  client_prevu = the days left until the relance day chosen at the send. */
  jours: ('sst' | 'client' | 'client_prevu' | 'avenir')[]
  /** The coloris answer still waited from the client. */
  attente: { lot: string; depuis: string; jours: number; fin: string; reponduLe: string | null } | null
  /** Working days the client held its coloris answer (2026-12-09: all of them, given
   *  back to the dyer): its own delay, never the dyer's. */
  retardClient: number
  /** …the part no report has put on the délai yet. */
  resteClient: number
  /** The délai pushed by that part ('YYYY-MM-DD'). */
  sortie: string
  joursClient: number
  joursSst: number
  joursRestants: number
}

/** Tricotage: where the order stands inside its status (API etapeTricotage). */
interface EtapeTricotage {
  /** Circulaire lines by where they stand. */
  lignes: { sans_fil: number; a_lancer: number; en_tricotage: number; livrees: number }
  /** Earliest délai of a line not yet delivered ('YYYY-MM-DD'), and the working days left to it. */
  delai: string | null
  joursRestants: number | null
  autres: string[]
  /** Since when the knitter's time runs, and the working days since. */
  depuis: string | null
  joursDepuis: number | null
  /** En tricotage with a délai: the working days from the order to the délai, and those behind us. */
  joursTotal: number
  joursEcoules: number
  /** Attente délai: the day the knitter is chased, and the question as the dyers' card draws it. */
  relance: string | null
  question: DelaiCycle | null
}

interface LigneCommande {
  IDligne_commande_sous_traitant: number
  IDcommande_sous_traitant: number
  type: number | null
  IDreference: number | null
  IDColoris: number | null
  quantite: number | null
  unite: number | null
  prix: number | null
  date_livraison: string | null
  /** the sous-traitant's engagement: the FIRST délai the line got, frozen (LIVA #1364) */
  date_delai: string | null
  /** working days the current délai is behind the engagement, in the sous-traitant's calendar */
  retard_jours?: number | null
  /** every time the délai was pushed back, oldest first (motif + who it is due to) */
  reports_delai?: { le: string; ancien: string; nouveau: string; motif: string; imputable: 'sous_traitant' | 'malterre' | 'client'; par: string | null }[]
  /** working days of the reports due to the client (late coloris answers), out of retard_jours */
  retard_client_jours?: number
  /** Knitting line: the urgency asked of the knitter, awaited or answered; null without one */
  urgence?: UrgenceLigne | null
  date_reception: string | null
  commentaire: string | null
  sstatut: string | null
  num_facture: string | null
  ref_label: string | null
  ref_kind: 'ecru' | 'fini' | 'fil' | 'rectiligne' | null
  /** Rectiligne lines only (type 4, cols / bandes — LIVA #1185):
   *  ref_rectiligne.designation (« col 38x9 cm BIO »). */
  ref_designation?: string | null
  // `ref_fini.rendement` in Ml/kg — used to compute "Ml potentiel" =
  // total_kg_ecru_lie × rendement once écru rolls are attached. 0 means
  // either not a fini line or the catalog has no rendement on file.
  ref_rendement?: number
  colori_reference: string | null
  // Drawer-fed per-line aggregates. The line's actual € total is
  // `total_kg_ecru_lie × prix` (the user-entered prix is €/Kg, applied to
  // the real attached weight, not the nominal qty in Ml).
  nb_ecru_lies?: number
  total_kg_ecru_lie?: number
  nb_fini_recu?: number
  total_metrage_fini_recu?: number
  /** 'YYYYMMDD' once every écru handed to the dyer came back dyed: the line is
   *  delivered, its délai stops alerting (API lib/ligne-sst-livree.ts). */
  livree_le?: string | null
  /** A lot of the line is back at the dyer for a reprise: the line is no longer
   *  delivered (`livree_le` null) and its délai alerts again, like any délai
   *  (LIVA #1377). `motif` starts the report that pushes it. */
  reprise?: { lots: string[]; motif: string | null }
  /** Per-lot breakdown of the received fini rolls (empty lot groups under
   *  ''). Feeds the "Ml reçus" tooltip in the totals footer. */
  fini_lots?: Array<{ lot: string; nb: number; metrage: number }>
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
  IDcommande_sous_traitant: number
  IDsous_traitant: number
  /** Tricotage: the knitter holds the order past a délai — « Relancer le délai dépassé » is offered. */
  delai_depasse?: boolean
  /** A passed délai the partner still holds: each working day since, chased or not, our latest relance
   *  and the day one is due (API lib/relance-retard-sst.ts). Null while no délai is passed. */
  relance_retard?: RelanceRetard | null
  /** Tricotage: working days this knitter gets to answer an urgency (API lib/urgence-sst.ts) */
  urgence_reponse_jours?: number
  date_commande: string | null
  est_soldee: number | null
  commentaire: string | null
  journal: string | null
  IDadresse_sous_traitant: number | null
  IDadresse_livraison: number | null
  sous_traitant_nom: string
  sous_traitant_tel: string | null
  sous_traitant_type: string | null
  sous_traitant_IDtype_sst: number
  adresse_sous_traitant: AdresseLite | null
  adresse_livraison: AdresseLite | null
  lignes: LigneCommande[]
  /** For whom the matter is meant — client(s), don or stock — read through the
   *  pieces (API lib/affectations-sst.ts). */
  affectations?: AffectationSst[]
  /** True when this commande's sous-traitant has rows in
   *  `tranche_tarif_ennoblissement`. Drives the read-only lock on the
   *  prix input — suppliers without a catalog (e.g. FRANCE TEINTURE)
   *  keep manual prix entry instead. */
  auto_pricing_enabled?: boolean
  /** Which menu the order belongs to (its sous-traitant's type). */
  famille: SstFamille
  /** Ennoblissement only: the order's cycle. */
  cycle?: CycleCommande
  /** Tricotage only: the late frame and where the order stands inside its
   *  status (API lib/sst-tricotage.ts). */
  urgence?: 'late' | 'soon' | null
  tricotage?: EtapeTricotage
  /** Computed phase (server-derived). See PhasePill / SST_PHASE_META. */
  phase: SstPhase
  /** Most recent bon-de-commande send date (envoi_email IDtype_doc=13),
   *  "YYYY-MM-DD" or null. Drives the "Attente depuis X jours" label on
   *  Attente_Delai lines, and is the fallback urgency anchor. */
  bon_envoye_at: string | null
  /** Relance date (`date_notif`, HFSQL YYYYMMDD or null). Editable in the
   *  Info tab; primary anchor for the Attente_Delai urgency colour. */
  date_notif: string | null
  /** Set only when this sst targets Tricotage Malterre (the sister
   *  company). Carries the mirrored TRM `commande_client` row + a
   *  produced-rolls tally derived from stock_ecru.IDref_commande_source
   *  pointing at this sst's lines. Null on every other ennoblisseur /
   *  external tricoteur / confectionneur. */
  trm_mirror: TrmMirror | null
}

interface TrmMirror {
  IDcommande_client: number
  numero: number | null
  date_commande: string | null       // HFSQL YYYYMMDD
  ref_client: string | null
  est_soldee: number                 // 0/1
  rolls_produced: number
  poids_produced_kg: number
}

interface SousTraitantLite {
  IDsous_traitant: number
  nom: string
  tel: string | null
  IDtype_sst: number | null
  type: string | null
}

interface RefFiniLookup {
  IDref_fini: number
  ref_fini: string
  designation: string
}

/** A rectiligne reference as listed by GET /references-rectiligne. */
interface RefRectiligneLookup {
  IDref_rectiligne: number
  reference: string
  designation: string
  prix: number
  unite: number
}

/** sst line TYPE of a rectiligne line (cols / bandes, only ever ordered from
 *  Tricotage Malterre — lib/sst-line-kind.ts on the API). */
const LINE_TYPE_RECTILIGNE = 4
/** The sister-company knitter — the one sst offering rectiligne lines. */
const TRICOTAGE_MALTERRE_ID = 1

interface RefEcruLookup {
  IDref_ecru: number
  ref_ecru: string
  designation: string
  /** ref_ecru.prix (€/kg). Used to auto-fill the tricoteur line prix when
   *  the user picks a ref — the backend would default it anyway, but
   *  showing the value in the form makes the cost visible up front. */
  prix: number
}

interface AdresseLookup extends AdresseLite {
  est_defaut: number
  est_defaut_facturation: number
  est_defaut_livraison: number
}

interface MagasinLite {
  IDmagasin: number
  nom: string
}

// Pieces drawer payload
/** Quality defect logged in the legacy `defaut_qualite` table. Multiple
 *  defects can be recorded per écru roll. The combo of `description`
 *  (precise human-readable) + `type_defaut` (category) + `taille_cm`
 *  size lets the UI render each defect as a structured red bullet
 *  inside the defect banner. */
interface DefautQualite {
  IDdefaut_qualite: number
  description: string | null
  type_defaut: string | null
  taille_cm: number | null
}

interface StockEcruLite {
  IDstock_ecru: number
  numero: string | null
  lot: string | null
  poids: number | null
  metrage: number | null
  IDref_ecru: number
  IDcolori_ecru: number
  IDmagasin: number
  IDordre_fabrication: number
  date_saisie: string | null
  /** Textile industry quality flag — >0 means the roll is downgraded
   *  ("second choix"). Surfaced as a destructive badge on the card. */
  second_choix: number | null
  /** Free-text inspection note captured by the visiteur (qualité
   *  inspector). Rendered as an italic line under the card. */
  observations: string | null
  /** Structured defects from `defaut_qualite` — rendered inside the
   *  red "Défaut" banner alongside `observations`. */
  defects?: DefautQualite[]
  // Customer reservation — populated only on linked rolls. See server-side
  // comment on the same field for the full join chain.
  IDligne_commande_client?: number
  client_nom?: string | null
  /** N° of the client order the roll is reserved to (LIVA #1258). */
  commande_numero?: number | null
  /** The reservation is for another article/coloris than this dyer line (LIVA #1261). */
  reservation_hors_teinture?: boolean
  /** Yarns its TRM OF knitted off the reference's sheet (« hors réf »). */
  hors_ref?: FilHorsRef[]
}
interface StockFiniLite {
  IDstock_fini: number
  numero: string | null
  lot: string | null
  poids: number | null
  metrage: number | null
  IDref_fini: number
  IDColoris: number
  IDstock_ecru: number
  IDmagasin: number
  date_saisie: string | null
  /** Grouped roll (LIVA #1149): every écru piece the dyer joined into this
   *  roll, in order, with the matching numeros. Empty on a plain roll. */
  source_ecru_ids?: number[]
  source_numeros?: string[]
  /** Same semantic as on écru — >0 = second choix. */
  second_choix: number | null
  /** Visiteur's note at reception. */
  observations: string | null
  /** Ennoblisseur's note (separate from the visiteur's). Surfaced as a
   *  second italic line so the source of each comment stays clear. */
  observation_sst: string | null
  /** The knitter's notes on the source écru piece(s) (#1424), read by the API. */
  observations_tricoteur?: string | null
  defauts_tricoteur?: string | null
  /** Défauts + bonification (LIVA #1449, API lib/bonification.ts). */
  nb_defauts?: number
  bonification_ml?: number
  /** « Ml non facturés » + motif (components/shared/MlNonFactures). */
  ml_non_factures?: number | string | null
  ml_non_factures_motif?: string | null
  /** Workflow state — labels from etat_stock_fini:
   *    1=En Contrôle, 2=En Reprise, 3=Validé, 4=Expédié, 5=Attente de décision. */
  IDetat_stock_fini: number | null
  /** Resolved client name when the fini is reserved to a client order —
   *  inherited from the source écru's `IDligne_commande_client` at
   *  reception time. Shown as a `Building2` badge on the card. */
  client_nom?: string | null
  commande_numero?: number | null
  /** The roll's lot on Qualité › Suivi lots (0 = no sheet). */
  idsuivilot?: number
  /** Inherited from its écru piece(s) (« hors réf »). */
  hors_ref?: FilHorsRef[]
  /** Reprises at the dyer this roll went through (lib/reprises.ts). */
  reprises?: number
}
interface PiecesPayload {
  ecruLinked: StockEcruLite[]
  ecruAvailable: StockEcruLite[]
  finiReceived: StockFiniLite[]
  /** The line's `prix` (€/Kg) after any auto-recalc triggered by the
   *  link/unlink mutation that produced this payload. Mirrors what the
   *  server-side `recalcLignePrix` just wrote to HFSQL. Used to patch the
   *  commande detail React Query cache so the LineCard re-renders with
   *  the new value without a full refetch. */
  prix: number
  /** Grouped rolls (LIVA #1149) can be recorded on this server — false while
   *  the `stock_fini_source` table is not declared; the reception dialog then
   *  hides « Fusionner ». */
  fusion_disponible?: boolean
}

// Read-only payload for the tricoteur (type=1) line drawer. Mirrors the
// server's GET /:id/lignes/:lid/pieces-fil response. The drawer shows two
// tabs: Réception (écru produced by the knitter, affected to this line)
// and Stock fil (every yarn roll of this ref_fil — full availability
// view, no filter on coloris/fournisseur/magasin).
interface StockFilLite {
  IDstock_fil: number
  IDref_fil: number
  IDcolori_fil: number | null
  IDfournisseur: number | null
  IDMagasin: number | null
  IDref_fil_commande: number | null
  stock: number | null
  lot: string | null
  lot_frs: string | null
  emplacement: string | null
  date_entree: string | null
  ref_fil_reference?: string | null
  colori_reference?: string | null
  fournisseur_nom?: string | null
  magasin_nom?: string | null
  /** Kg of this lot planned for the line the day the yarn was affected
   *  (asso_fil_lignecmdsst). > 0 = the lot feeds the line. */
  affecte_kg?: number
  /** Yarn kg of this lot the line still needs: what it has left to knit ×
   *  the yarn's share ÷ (1 − freinte). 0 on a lot that does not feed it. */
  besoin_kg?: number
}


interface TricoteurAffectationRow {
  IDasso_fil_ligneCmdSST: number
  IDstock_fil: number
  IDligne_commande_sous_traitant: number
  quantite: number
}

interface TricoteurCompositionPair {
  IDref_fil: number
  IDcolori_fil: number
  pourcentage: number
  ref_fil_reference: string | null
  colori_reference: string | null
}

interface TricoteurPiecesPayload {
  ecruProduced: StockEcruLite[]
  stockFil: StockFilLite[]
  /** The line's quantite (kg of écru to produce). Surfaced so buttons can
   *  show "Affecter (1234 kg)" without a separate detail fetch. */
  targetQtyKg: number
  /** Active asso_fil_lignecmdsst rows for this line. When non-empty, the
   *  Stock fil tab shows "Désaffecter" instead of Affecter/Finir. */
  affectations: TricoteurAffectationRow[]
  /** Required composition pairs for this line's écru — every pair must
   *  have at least one selected lot before Affecter/Finir enable. */
  compositionPairs: TricoteurCompositionPair[]
  /** Who the line knits for and what it still has to knit. */
  lecture?: LectureTricotage | null
  /** The line has no coloris — no composition to cover until one is chosen
   *  (LIVA #1215). */
  coloris_manquant?: boolean
  /** Reception facts (LIVA #1411): the knitter brings its yarn (no yarn of ours to affect before
   *  receiving), and where a roll lands — Malterre or a dyer, the delivery place by default. */
  reception?: {
    filDuTricoteur: boolean
    lieuDemande: boolean
    lieuDefaut: number
    lieux: Array<{ id: number; nom: string }>
  }
}

// ── Shared styling ─────────────────────────────────────

const inputClass = 'w-full h-8 px-2.5 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring'
const editSectionClass = 'border-l-4 border-l-accent/70 bg-accent/[0.03]'

// Build a PopoverSelect option for an adresse: name on top + collapsed
// "street · cp ville · pays" descriptor below so the user can verify the
// pick at a glance from the dropdown.
function adresseOption(a: AdresseLookup) {
  const street = [a.adresse1, a.adresse2, a.adresse3].filter((s) => !!s && s.trim()).join(' · ')
  const cityLine = [a.cp, a.ville].filter((s) => !!s && s.toString().trim()).join(' ')
  const descLines = [street, cityLine, a.pays || '']
    .map((s) => (s ?? '').trim())
    .filter((s) => s.length > 0)
  return {
    id: a.IDadresse,
    primary: a.nom || `Adresse #${a.IDadresse}`,
    secondary: a.ville ?? undefined,
    description: descLines.length > 0 ? descLines.join('\n') : undefined,
  }
}

// ── Status helpers ─────────────────────────────────────

/** Computed phase, served by the API in the list + detail responses.
 *  Replaces the old binary "en cours / terminée" pill — derived from
 *  est_soldee + stock_fini.IDetat_stock_fini + envoi_email history + line
 *  sstatut state machine (Non_Envoye → Attente_Delai → En_Cours). See
 *  `commandes-sous-traitant.ts` `computePhase` for the server logic. */
export type SstPhase =
  | 'non_envoye'
  | 'attente_delai'
  | 'en_cours'
  | 'en_controle'
  | 'soumis'
  | 'en_reprise'
  | 'trm_soldee'
  | 'terminee'
  // Sous-traitants › Tricotage only (API lib/sst-tricotage.ts).
  | 'fil_a_affecter'
  | 'a_lancer'
  | 'en_tricotage'
  // Sous-traitants › Ennoblissement (API lib/cycle-ennoblissement.ts).
  | 'en_teinture'
  | 'a_cloturer'

/** Sous-traitants › Ennoblissement (dyers, and every non-knitter) or
 *  › Tricotage (tricoteurs): one screen, two menus, each with its own
 *  statuses (2026-10-11). */
export type SstFamille = 'ennoblissement' | 'tricotage'

/** Filter keys accepted by the list endpoint. The toggle bar exposes only
 *  the macro buckets ('open' / 'terminee' / 'all'); sub-phase narrowing
 *  happens via the search bar (server matches phase keywords). The full
 *  SstPhase set is still accepted so a phase keyword can fall through. */
export type StatusFilter = SstPhase | 'all' | 'open'

const SST_PHASE_META: Record<SstPhase, {
  label: string
  icon: typeof Clock
  /** Solid background + border, white text. Shared by the StatusFooter
   *  band and the left-list card pill so the two always match (§29.8). */
  solid: string
}> = {
  non_envoye:    { label: 'À envoyer',         icon: Mail,         solid: 'bg-slate-500 border-slate-500' },
  attente_delai: { label: 'Attente délai',     icon: Hourglass,    solid: 'bg-yellow-500 border-yellow-500' },
  en_cours:      { label: 'En cours',          icon: Clock,        solid: 'bg-primary border-primary' },
  en_controle:   { label: 'En contrôle',       icon: Eye,          solid: 'bg-amber-500 border-amber-500' },
  soumis:        { label: 'Soumis au client',  icon: Send,         solid: 'bg-violet-500 border-violet-500' },
  en_reprise:    { label: 'En reprise',        icon: RotateCcw,    solid: 'bg-orange-500 border-orange-500' },
  // Tricotage Malterre closed its mirror of this order: the knitting is done
  // and every roll shipped. ETM checks reception + deadlines, then clôtures
  // its own order (LIVA #1100, 2026-09-02).
  trm_soldee:    { label: 'Soldée par TRM',    icon: Factory,      solid: 'bg-teal-600 border-teal-600' },
  terminee:      { label: 'Terminée',          icon: CheckCircle2, solid: 'bg-success border-success' },
  // Tricotage: ETM must assign the yarn before TRM can create an OF (#1159),
  // then TRM launches and knits.
  fil_a_affecter: { label: 'Fil à affecter',   icon: Link2,        solid: 'bg-slate-500 border-slate-500' },
  a_lancer:       { label: 'À lancer',         icon: Hourglass,    solid: 'bg-yellow-500 border-yellow-500' },
  en_tricotage:   { label: 'En tricotage',     icon: Cog,          solid: 'bg-primary border-primary' },
  // Ennoblissement: the dyer works, lots come back, everything validated.
  // « En traitement », not « teinture »: a dyer also washes only (2026-10-22).
  en_teinture:    { label: 'En traitement',    icon: Clock,        solid: 'bg-primary border-primary' },
  // en_controle (above) also serves Ennoblissement: a lot still open, its detail on
  // Qualité › Suivi lots (« En réception » merged into it, 2026-11-02).
  a_cloturer:     { label: 'À clôturer',       icon: CheckCircle2, solid: 'bg-teal-600 border-teal-600' },
}

/** Lot steps, coloured by whose move it is: dyer sky, client violet, us navy (never amber,
 *  2026-12-02: the code of Qualité › Suivi lots, components/qualite/LotCycle.tsx).
 *  `attente`: the two control steps carry an hourglass, which says « attente ». */
const ETAPE_LOT_META: Record<EtapeLot, { label: string; classes: string; attente?: boolean }> = {
  // Before the stenter: the coloris soumission (LIVA #1313).
  coloris_soumis:  { label: 'Coloris soumis',  classes: 'bg-violet-100 text-violet-800 border-violet-200' },
  reteinture:      { label: 'En reteinture',   classes: 'bg-sky-100 text-sky-800 border-sky-200' },
  ok_ramer_a_envoyer: { label: 'Coloris validé, à transmettre', classes: 'bg-primary/10 text-primary border-primary/20' },
  en_rame:         { label: 'En rame',         classes: 'bg-sky-100 text-sky-800 border-sky-200', attente: true },
  coloris_a_soumettre: { label: 'Coloris à soumettre', classes: 'bg-primary/10 text-primary border-primary/20' },
  attente_mesures: { label: 'Contrôle ennoblisseur', classes: 'bg-sky-100 text-sky-800 border-sky-200', attente: true },
  attente_tirelle: { label: 'Contrôle Malterre', classes: 'bg-primary/10 text-primary border-primary/20', attente: true },
  en_reprise:      { label: 'En reprise',      classes: 'bg-orange-100 text-orange-800 border-orange-200' },
  soumis:          { label: 'Stabilités soumises', classes: 'bg-violet-100 text-violet-800 border-violet-200' },
  a_soumettre:     { label: 'Stabilités à soumettre', classes: 'bg-primary/10 text-primary border-primary/20' },
  refuse_client:   { label: 'Refusé par le client', classes: 'bg-red-100 text-red-700 border-red-200' },
  rc_a_envoyer:    { label: 'Rapport à envoyer', classes: 'bg-primary/10 text-primary border-primary/20' },
  a_valider:       { label: 'À valider',       classes: 'bg-primary/10 text-primary border-primary/20' },
  valide:          { label: 'Validé',          classes: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
}

function EtapeLotPill({ etape, compact, prefix, children }: { etape: EtapeLot; compact?: boolean; prefix?: string; children?: React.ReactNode }) {
  const m = ETAPE_LOT_META[etape]
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full border text-[10px] font-medium whitespace-nowrap', compact ? 'px-1.5 py-0' : 'px-2 py-0.5', m.classes)}>
      {m.attente && <Hourglass className="h-2.5 w-2.5 flex-shrink-0" />}
      {prefix}{m.label}
      {children}
    </span>
  )
}

/** Search-bar tags (as on Clients › Commandes): the order's phase only — a lot's
 *  step is Qualité › Suivi lots' business (Vincent 2026-11-02). Only the tags some
 *  loaded order carries are offered. */
function commandeTags(rows: CommandeListRow[], famille: SstFamille): SearchTagDef<CommandeListRow>[] {
  const phases = (Object.keys(SST_PHASE_META) as SstPhase[]).map((phase): SearchTagDef<CommandeListRow> => {
    const predicate = (r: CommandeListRow) => r.phase === phase
    return {
      key: `phase:${phase}`,
      label: phaseMeta(phase, famille).label,
      renderPill: (trailing) => <PhasePill phase={phase} famille={famille}>{trailing}</PhasePill>,
      count: rows.filter(predicate).length,
      predicate,
    }
  })
  return phases
}

/** A phase's pill meta. Both menus now share their labels (« À envoyer »
 *  since the Ennoblissement cycle, 2026-10-11); kept as the one entry point. */
function phaseMeta(phase: SstPhase | null | undefined, _famille: SstFamille) {
  return SST_PHASE_META[phase ?? 'en_cours']
}

function PhasePill({ phase, famille, className, children }: { phase: SstPhase | null | undefined; famille: SstFamille; className?: string; children?: React.ReactNode }) {
  const meta = phaseMeta(phase, famille)
  const Icon = meta.icon
  return (
    <Badge variant="outline" className={cn('text-[10px] py-0 gap-1 border text-white', meta.solid, className)}>
      <Icon className="h-2.5 w-2.5" />
      {meta.label}
      {children}
    </Badge>
  )
}

/** The card's late frame: Tricotage gets it from the API (its rule lives in
 *  lib/sst-tricotage.ts), Ennoblissement computes it here. */
function rowUrgency(row: CommandeListRow): 'late' | 'soon' | null {
  if (row.urgence !== undefined) return row.urgence
  return row.phase === 'attente_delai'
    ? attenteDelaiUrgency(row.date_notif, row.bon_envoye_at)
    : deliveryUrgency(row.earliest_delivery, row.est_soldee)
}

function deliveryUrgency(earliestHfsql: string | null, est_soldee: number | null): 'late' | 'soon' | null {
  if (est_soldee === 1) return null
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

/** Working days (Mon-Fri, holidays not counted) a YYYYMMDD deadline is past today, 0 when it is
 *  today or ahead: the working day after the deadline is 1. */
function joursOuvresDepasses(hfsql: string): number {
  if (!/^\d{8}$/.test(hfsql)) return 0
  const d = new Date(Number(hfsql.slice(0, 4)), Number(hfsql.slice(4, 6)) - 1, Number(hfsql.slice(6, 8)))
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  let n = 0
  while (d < today) {
    d.setDate(d.getDate() + 1)
    const dow = d.getDay()
    if (dow !== 0 && dow !== 6) n++
  }
  return n
}

/** A copy of `base` advanced by `n` working days (Sat/Sun skipped).
 *  French bank holidays are intentionally NOT considered — they vary per
 *  year and per company. Result is normalised to midnight. */
function addWorkingDays(base: Date, n: number): Date {
  const r = new Date(base.getFullYear(), base.getMonth(), base.getDate())
  let added = 0
  while (added < n) {
    r.setDate(r.getDate() + 1)
    const dow = r.getDay()
    if (dow !== 0 && dow !== 6) added++
  }
  return r
}

/** Urgency frame for commandes in `attente_delai`, anchored on the
 *  `date_notif` relance date: red on the relance day and after, no frame
 *  earlier (never amber, Vincent 2026-12-01). When
 *  `date_notif` is unset (legacy commandes), the relance date falls back
 *  to the bon de commande send date + 3 working days. Returns null when
 *  neither anchor is known.
 *
 *  dateNotifHfsql: "YYYYMMDD" relance date, or null.
 *  isoSentDay: "YYYY-MM-DD" (envoi_email.DATE truncated), fallback anchor. */
function attenteDelaiUrgency(
  dateNotifHfsql: string | null,
  isoSentDay: string | null,
): 'late' | 'soon' | null {
  let notif: Date | null = null
  if (dateNotifHfsql && /^\d{8}$/.test(dateNotifHfsql)) {
    notif = new Date(
      Number(dateNotifHfsql.slice(0, 4)),
      Number(dateNotifHfsql.slice(4, 6)) - 1,
      Number(dateNotifHfsql.slice(6, 8)),
    )
    notif.setHours(0, 0, 0, 0)
  } else if (isoSentDay && /^\d{4}-\d{2}-\d{2}$/.test(isoSentDay)) {
    const sent = new Date(
      Number(isoSentDay.slice(0, 4)),
      Number(isoSentDay.slice(5, 7)) - 1,
      Number(isoSentDay.slice(8, 10)),
    )
    notif = addWorkingDays(sent, 3)
  }
  if (!notif) return null
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  if (notif.getTime() <= today.getTime()) return 'late'
  return null
}

/** Whole days elapsed since the bon de commande was sent. `isoDay` is
 *  "YYYY-MM-DD" (envoi_email.DATE truncated). Returns null when no send
 *  date is known, or a clamped count >= 0 otherwise. */
function attenteDelaiDays(isoDay: string | null): number | null {
  if (!isoDay || !/^\d{4}-\d{2}-\d{2}$/.test(isoDay)) return null
  const y = Number(isoDay.slice(0, 4))
  const m = Number(isoDay.slice(5, 7)) - 1
  const d = Number(isoDay.slice(8, 10))
  const sent = new Date(y, m, d)
  sent.setHours(0, 0, 0, 0)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return Math.max(0, Math.round((today.getTime() - sent.getTime()) / 86_400_000))
}

function lineEtatColors(sstatut: string | null) {
  if (isLineDone(sstatut)) {
    return {
      border: 'border-l-green-500/60',
      iconBg: 'bg-green-500/10',
      iconColor: 'text-green-600',
    }
  }
  const s = (sstatut ?? '').trim()
  // Non envoyé — slate (neutral, "nothing has happened yet"). Mirrors
  // SST_PHASE_META.non_envoye so the header pill and the line card share
  // the same hue.
  if (s === 'Non_Envoye') {
    return {
      border: 'border-l-slate-400/60',
      iconBg: 'bg-slate-400/10',
      iconColor: 'text-slate-600',
    }
  }
  // Attente délai — yellow (distinct from the en_controle amber).
  if (s === 'Attente_Delai') {
    return {
      border: 'border-l-yellow-500/60',
      iconBg: 'bg-yellow-500/10',
      iconColor: 'text-yellow-700',
    }
  }
  // En_Cours and any other legacy "open" value — blue, matches the
  // primary phase pill.
  return {
    border: 'border-l-blue-500/60',
    iconBg: 'bg-blue-500/10',
    iconColor: 'text-blue-600',
  }
}

function isEnnoblisseurType(type: string | null): boolean {
  if (!type) return false
  return type.trim().toLowerCase() === TYPE_ENNOBLISSEUR.toLowerCase()
}

// Sous-traitant type chip colours live in the shared module (see mps_designer
// §36) so Commandes and Gestion stay visually identical.

// Debounce a fast-changing value (typically a search input). Returns the
// last value that has been stable for `delay` ms. Used to throttle the
// commandes list refetch while the user is still typing.
function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(t)
  }, [value, delay])
  return debounced
}

// ── Main Page ──────────────────────────────────────────

export function SousTraitantsCommandes({ famille }: { famille: SstFamille }) {
  const queryClient = useQueryClient()
  const { isStacked } = useResponsiveLayout()
  // Deep link /sous-traitants/<famille>?commande=<IDcommande_sous_traitant>
  // (the Superviseur's mail) arrives with the order selected — the detail loads
  // by id even when the order is past the first list page. Consumed once below.
  const [searchParams, setSearchParams] = useSearchParams()
  const linkedCommandeId = (() => {
    const raw = parseInt(searchParams.get('commande') ?? '', 10)
    return isNaN(raw) || raw <= 0 ? null : raw
  })()
  const [selectedId, setSelectedId] = useState<number | null>(linkedCommandeId)
  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('open')
  useEffect(() => {
    if (searchParams.has('commande')) {
      const next = new URLSearchParams(searchParams)
      next.delete('commande')
      setSearchParams(next, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Compact pills (right of the search bar) narrow the open list to
  // attente_delai commandes whose bon de commande is overdue. They are
  // independent toggles — both off means no narrowing, either on hides the
  // rest. When at least one is on the underlying query switches to
  // `attente_delai`; the loaded rows are then further pruned client-side to
  // match the selected urgency bucket(s).
  const [urgencyLateOn, setUrgencyLateOn] = useState(false)
  // Red only (Vincent 2026-12-01): one counter pill, no amber.
  const urgencyFilterActive = urgencyLateOn
  // Search-bar tag (a phase, or a lot step on Ennoblissement): one at a time.
  const [activeTags, setActiveTags] = useState<string[]>([])
  const [isEditing, setIsEditing] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [piecesDrawerLineId, setPiecesDrawerLineId] = useState<number | null>(null)
  const [emailModalOpen, setEmailModalOpen] = useState(false)
  // A relance leaves from the header's mail button (Vincent 2026-11-27, as on Suivi lots): the
  // délai's (the whole order) or an urgency's (one line). `t` = when it was opened.
  const [relanceDelaiMail, setRelanceDelaiMail] = useState<{ articles: string; t: number } | null>(null)
  const [relanceUrgenceMail, setRelanceUrgenceMail] = useState<MailUrgence | null>(null)
  const [relanceRetardMail, setRelanceRetardMail] = useState<{ articles: string; t: number } | null>(null)
  const [autoEditForId, setAutoEditForId] = useState<number | null>(null)
  const [deleteCommandeConfirmOpen, setDeleteCommandeConfirmOpen] = useState(false)
  // The server's refusal (409 on an order TRM has started work on) —
  // shown in the confirm dialog; a mute spinner was LIVA #1184.
  const [deleteCommandeError, setDeleteCommandeError] = useState<string | null>(null)

  // Edit-mode draft state
  const [editDateCommande, setEditDateCommande] = useState('')
  const [editCommentaire, setEditCommentaire] = useState('')
  const [editJournal, setEditJournal] = useState('')
  const [editIDAdresseSousTraitant, setEditIDAdresseSousTraitant] = useState<number>(0)
  const [editIDAdresseLivraison, setEditIDAdresseLivraison] = useState<number>(0)

  const originalDraftRef = useRef<{
    dateCommande: string
    commentaire: string
    journal: string
    IDadresseSt: number
    IDadresseLiv: number
  } | null>(null)

  // The commande id the current draft was snapshotted from. A header save MUST
  // target this id — never the live `selectedId` — so that if the selection
  // drifts mid-edit (e.g. a list refetch / filter change) the draft can't be
  // written onto a different commande. This is the guard against the
  // sst-9 comment-leak bug (a note typed on one commande landing on another).
  const editingIdRef = useRef<number | null>(null)

  const [linesDirty, setLinesDirty] = useState(false)

  // Keyset-paginated list. The first fetch returns the 100 most recent
  // commandes for the current statusFilter; each subsequent fetch passes
  // the last-seen IDcommande_sous_traitant as `before_id`. Solves the
  // "click 'terminé' → wait forever" problem on this multi-thousand-row
  // table by capping the wire payload at 100 rows per round-trip.
  //
  // When the user types in the search box, we debounce the input (300 ms)
  // and route the query through the same `useInfiniteQuery` but with `q`
  // baked into the key + URL. The backend bypasses pagination for that
  // case so the search scans every matching commande, not just the loaded
  // page. The single page returned is treated as the "last" page (no
  // `getNextPageParam` cursor), so the infinite-scroll logic naturally
  // disables itself while searching.
  const COMMANDES_PAGE_SIZE = 100
  const debouncedSearch = useDebouncedValue(searchQuery.trim(), 200)
  const isSearching = debouncedSearch.length > 0
  // When a pill is on, send `urgency_in=...` to the API so it narrows the
  // result set to matching open commandes across every phase (the rule
  // matches the per-row frame color). The statusFilter stays as the user
  // selected — `terminee` + urgency yields nothing, which the
  // pill/toggle-bar cross-clear UX prevents.
  const urgencyQuery = urgencyFilterActive
    ? '&urgency_in=late'
    : ''
  const {
    data: commandesPages,
    isLoading,
    isError,
    error,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery<CommandeListRow[], Error>({
    queryKey: ['commandes-sst', famille, statusFilter, debouncedSearch, urgencyQuery],
    queryFn: async ({ pageParam }) => {
      if (isSearching) {
        return apiFetch(
          `/commandes-sous-traitant?famille=${famille}&status=${statusFilter}&q=${encodeURIComponent(debouncedSearch)}${urgencyQuery}`,
        )
      }
      const cursor = typeof pageParam === 'number' && pageParam > 0
        ? `&before_id=${pageParam}` : ''
      return apiFetch(
        `/commandes-sous-traitant?famille=${famille}&status=${statusFilter}&limit=${COMMANDES_PAGE_SIZE}${cursor}${urgencyQuery}`,
      )
    },
    initialPageParam: 0,
    // While searching, the backend always returns the complete set in one
    // page — never request more. Otherwise a short page (<100) signals
    // end-of-list and a full page advances the cursor to the last id.
    getNextPageParam: (lastPage) => {
      if (isSearching) return undefined
      if (!lastPage || lastPage.length < COMMANDES_PAGE_SIZE) return undefined
      const last = lastPage[lastPage.length - 1]
      return last?.IDcommande_sous_traitant ?? undefined
    },
    // Arriving on the screen re-reads the list (#1178): sst orders are also
    // created by the legacy WinDev app and by other users' sessions, which
    // nothing in this browser can invalidate. Cached pages render meanwhile.
    ...STOCK_QUERY_FRESHNESS,
  })
  // Tricobot waiting on an order makes it red (claude_doc/agents_autonomie.md §6).
  const { data: compteursTricobotPage } = useCompteursTricobot(famille === 'ennoblissement')
  const commandes = useMemo<CommandeListRow[] | undefined>(
    () => {
      const flat = commandesPages?.pages.flatMap((p) => p)
      if (!flat) return undefined
      // No urgency pill on → leave the server's ID-DESC order alone.
      if (!urgencyFilterActive) return flat
      // Pills on → server already returned only urgent rows; resort so red
      // (`late`) sits above amber (`soon`), then by ID DESC inside a band.
      const urgencyOf = (r: CommandeListRow) => (tricobotAttend(compteursTricobotPage?.[r.IDcommande_sous_traitant]) ? 'late' : rowUrgency(r))
      const rank = (u: 'late' | 'soon' | null) => (u === 'late' ? 0 : u === 'soon' ? 1 : 2)
      return [...flat].sort((a, b) => {
        const ra = rank(urgencyOf(a))
        const rb = rank(urgencyOf(b))
        if (ra !== rb) return ra - rb
        return b.IDcommande_sous_traitant - a.IDcommande_sous_traitant
      })
    },
    [commandesPages, urgencyFilterActive, compteursTricobotPage],
  )

  // A deep-linked order must also show selected in the LEFT list, not only in
  // the detail: scroll its card into view once the list holds it; when the
  // loaded list doesn't (closed order, past the first page), search for its
  // number across every status so it appears selected (2026-10-05, links from
  // Sous-traitants › Factures).
  const deepLinkRef = useRef<number | null>(linkedCommandeId)
  const deepLinkSearchedRef = useRef(false)
  useEffect(() => {
    const id = deepLinkRef.current
    if (id === null || !commandes || isLoading) return
    // After switching to the search, wait for ITS results (the input is debounced).
    if (deepLinkSearchedRef.current && debouncedSearch !== String(id)) return
    if (commandes.some((c) => c.IDcommande_sous_traitant === id)) {
      deepLinkRef.current = null
      requestAnimationFrame(() => document.querySelector(`[data-sst-commande="${id}"]`)?.scrollIntoView({ block: 'center' }))
      return
    }
    if (deepLinkSearchedRef.current) { deepLinkRef.current = null; return }
    deepLinkSearchedRef.current = true
    setStatusFilter('all')
    setSearchQuery(String(id))
  }, [commandes, isLoading, debouncedSearch])

  // Urgency counts — drives the two header pills (number of open commandes
  // currently rendering red / amber across every phase). Polled separately
  // from the list so flipping filters doesn't refetch the counters; the
  // 30 s stale window keeps them live without hammering the API.
  const { data: urgencyCounts } = useQuery<{ late: number; soon: number }>({
    queryKey: ['commandes-sst-urgency-counts', famille],
    queryFn: () => apiFetch(`/commandes-sous-traitant/urgency-counts?famille=${famille}`),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  })

  const { data: detail, isLoading: detailLoading } = useQuery<CommandeDetail>({
    queryKey: ['commande-sst', selectedId],
    queryFn: () => apiFetch(`/commandes-sous-traitant/${selectedId}`),
    enabled: selectedId !== null,
  })

  // Auto-select the first row whenever the list filter changes (initial
  // load, status filter switch, or search query update). When the new
  // filter yields zero rows, clear the selection so the detail panel
  // shows its "aucune commande sélectionnée" placeholder.
  //
  // The ref guards against re-triggering on unrelated re-renders — once
  // we've snapped to the first row for a given (statusFilter, search)
  // pair, the user can click any other row without us yanking them back.
  // A deep link pre-applies the initial key so the first load keeps the linked
  // order instead of snapping to the first row.
  // The red / amber pills narrow the list too: switching one on lands on the first order of the
  // narrowed list (Vincent 2026-11-10), like a status or a search.
  const lastAppliedListKey = useRef<string | undefined>(linkedCommandeId !== null ? 'open||' : undefined)
  useEffect(() => {
    if (commandes === undefined) return
    // Never yank the selection out from under an in-progress edit — that would
    // leave isEditing=true with the draft pointing at a different row. Defer
    // until edit mode ends (isEditing is in the dep list).
    if (isEditing) return
    const key = `${statusFilter}|${debouncedSearch}|${urgencyQuery}`
    if (lastAppliedListKey.current === key) return
    lastAppliedListKey.current = key
    // Stacked mode (phone): a null selection IS the list view — never
    // auto-jump into the first row's detail.
    setSelectedId(!isStacked && commandes.length > 0 ? commandes[0].IDcommande_sous_traitant : null)
  }, [commandes, statusFilter, debouncedSearch, urgencyQuery, isEditing, isStacked])

  // Reset the pieces drawer when the active commande changes — avoids stale
  // drawer state leaking into the next commande's lines.
  useEffect(() => {
    setPiecesDrawerLineId(null)
  }, [selectedId])

  const invalidateAll = useCallback(() => {
    // Réception creates a suivilot, reprise re-syncs its état — both surface on
    // Qualité › Suivi des lots, so refresh both screens (not just this one).
    invalidateLotQualityCaches(queryClient)
    // A réception, or a roll corrected, judges Tricobot's BL on the line (API receptionFaite, rouleauCorrige).
    queryClient.invalidateQueries({ queryKey: ['tricobot-saisies'] })
  }, [queryClient])

  const startEdit = useCallback(() => {
    if (!detail) return
    const snapshot = {
      dateCommande: hfsqlDateToInput(detail.date_commande),
      commentaire: detail.commentaire?.trim() ?? '',
      journal: detail.journal?.trim() ?? '',
      IDadresseSt: detail.IDadresse_sous_traitant ?? 0,
      IDadresseLiv: detail.IDadresse_livraison ?? 0,
    }
    setEditDateCommande(snapshot.dateCommande)
    setEditCommentaire(snapshot.commentaire)
    setEditJournal(snapshot.journal)
    setEditIDAdresseSousTraitant(snapshot.IDadresseSt)
    setEditIDAdresseLivraison(snapshot.IDadresseLiv)
    originalDraftRef.current = snapshot
    editingIdRef.current = detail.IDcommande_sous_traitant
    setPiecesDrawerLineId(null)
    setIsEditing(true)
  }, [detail])

  // Clear all header-draft state when leaving edit mode. `editCommentaire` (and
  // the rest) are sticky page state — without this they survive across
  // commandes and can leak into the next save.
  const resetEditDraft = useCallback(() => {
    setEditDateCommande('')
    setEditCommentaire('')
    setEditJournal('')
    setEditIDAdresseSousTraitant(0)
    setEditIDAdresseLivraison(0)
    originalDraftRef.current = null
    editingIdRef.current = null
  }, [])

  const cancelEdit = useCallback(() => { setIsEditing(false); resetEditDraft() }, [resetEditDraft])

  const isDirty = useMemo(() => {
    if (!isEditing) return false
    const o = originalDraftRef.current
    if (!o) return false
    if (editDateCommande !== o.dateCommande) return true
    if (editCommentaire !== o.commentaire) return true
    if (editJournal !== o.journal) return true
    if (editIDAdresseSousTraitant !== o.IDadresseSt) return true
    if (editIDAdresseLivraison !== o.IDadresseLiv) return true
    if (linesDirty) return true
    return false
  }, [isEditing, editDateCommande, editCommentaire, editJournal, editIDAdresseSousTraitant, editIDAdresseLivraison, linesDirty])

  const saveHeaderMut = useMutation({
    // Target the pinned edited id, not the live selectedId — guards against a
    // mid-edit selection drift writing this draft onto a different commande.
    mutationFn: () => apiFetch(`/commandes-sous-traitant/${editingIdRef.current ?? selectedId}`, {
      method: 'PUT',
      body: JSON.stringify({
        date_commande: inputDateToHfsql(editDateCommande),
        commentaire: editCommentaire,
        journal: editJournal,
        IDadresse_sous_traitant: editIDAdresseSousTraitant || 0,
        IDadresse_livraison: editIDAdresseLivraison || 0,
      }),
    }),
    onSuccess: () => { invalidateAll(); setIsEditing(false); resetEditDraft() },
  })

  const deleteMut = useMutation({
    mutationFn: (id: number) => apiFetch(`/commandes-sous-traitant/${id}`, { method: 'DELETE' }),
    onSuccess: (_data, deletedId) => {
      // The list cache is now an `InfiniteData<CommandeListRow[]>`. Flatten
      // its pages to find the next-best row to auto-select once the current
      // one is gone.
      const cached = queryClient.getQueryData<InfiniteData<CommandeListRow[]>>(['commandes-sst', famille, statusFilter])
      const flat = cached?.pages.flatMap((p) => p) ?? []
      const remaining = flat.filter((c) => c.IDcommande_sous_traitant !== deletedId)
      queryClient.invalidateQueries({ queryKey: ['commandes-sst'] })
      invalidateStockCaches(queryClient) // affected rolls and yarn lots go back to the free pool
      setIsEditing(false)
      setDeleteCommandeConfirmOpen(false)
      setDeleteCommandeError(null)
      setSelectedId(remaining.length > 0 ? remaining[0].IDcommande_sous_traitant : null)
    },
    onError: (err: any) => {
      const body = (err && typeof err === 'object' && 'body' in err) ? (err as any).body : null
      setDeleteCommandeError(body?.message ?? 'La suppression a échoué (erreur serveur).')
    },
  })

  // Auto-enter edit mode after create
  useEffect(() => {
    if (autoEditForId !== null && detail?.IDcommande_sous_traitant === autoEditForId) {
      startEdit()
      setAutoEditForId(null)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoEditForId, detail])

  const guard = useUnsavedGuard({
    isDirty,
    save: async () => { await saveHeaderMut.mutateAsync() },
    onDiscard: () => { setIsEditing(false) },
  })

  const toggleEtatMut = useMutation({
    mutationFn: (newEtat: number) => apiFetch(`/commandes-sous-traitant/${selectedId}/etat`, {
      method: 'PUT',
      body: JSON.stringify({ est_soldee: newEtat }),
    }),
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
      setSelectedId(null)
      // Switching to "Terminées" deselects the urgency pills: an attente-
      // délai bucket is by definition open work, so the two would conflict.
      if (s === 'terminee') {
        setUrgencyLateOn(false)
      }
    })
  }, [guard])

  // Clicking a pill while "Terminées" is the active toggle bumps the bar
  // back to "En cours" before applying the pill — the operator clearly
  // wants to look at open work.
  const handleToggleUrgencyLate = useCallback(() => {
    if (statusFilter === 'terminee') setStatusFilter('open')
    setUrgencyLateOn((v) => !v)
  }, [statusFilter])

  // Server-side search now does the heavy lifting (debounced 200 ms, hits
  // SQL via the catalog-cache in `sst-search-cache.ts`). No client-side
  // pre-filter — that used to flicker, filtering the previous response
  // against the current keystroke while the new fetch was in flight.
  const filtered = commandes ?? []
  // Tags are counted over the list WITHOUT the free text: the text typed to find
  // a tag (« récep ») also searches server-side and would leave none to offer. So
  // the last unsearched list is kept while a search is running.
  const [tagRows, setTagRows] = useState<CommandeListRow[]>([])
  useEffect(() => {
    if (!isSearching && commandes) setTagRows(commandes)
  }, [isSearching, commandes])
  const tags = useMemo(() => commandeTags(tagRows, famille), [tagRows, famille])
  const visibleRows = filterRowsByTags(filtered, activeTags, tags)

  return (
    <>
      <MasterDetailLayout
        list={
          <CommandeList
            famille={famille}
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
            statusFilter={statusFilter}
            onStatusFilterChange={handleStatusFilterChange}
            attenteDelaiLate={urgencyCounts?.late ?? 0}
            urgencyLateOn={urgencyLateOn}
            onToggleUrgencyLate={handleToggleUrgencyLate}
            onNew={() => setCreateOpen(true)}
            isEditing={isEditing}
            hasNextPage={!!hasNextPage}
            onLoadMore={() => { if (hasNextPage && !isFetchingNextPage) fetchNextPage() }}
            isFetchingNextPage={isFetchingNextPage}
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
                window.open(`${API_URL}/commandes-sous-traitant/${selectedId}/pdf`, '_blank')
              }
            }}
            mails={detail ? mailsCommande(detail, {
              bon: () => setEmailModalOpen(true),
              delai: (articles) => setRelanceDelaiMail({ articles, t: Date.now() }),
              retard: (articles) => setRelanceRetardMail({ articles, t: Date.now() }),
              urgence: (ligneId, article) => setRelanceUrgenceMail({ ligneId, geste: 'relance', article, t: Date.now() }),
            }) : []}
            editDateCommande={editDateCommande}
            onEditDateCommandeChange={setEditDateCommande}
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
            piecesDrawerLineId={piecesDrawerLineId}
            onOpenPiecesDrawer={setPiecesDrawerLineId}
          />
        }
        sidebar={selectedId !== null ? (
          <DetailSidebar
            commande={detail ?? null}
            isLoading={detailLoading}
            isEditing={isEditing}
            editCommentaire={editCommentaire}
            onEditCommentaireChange={setEditCommentaire}
            editJournal={editJournal}
            onEditJournalChange={setEditJournal}
            editIDAdresseSousTraitant={editIDAdresseSousTraitant}
            onEditIDAdresseSousTraitantChange={setEditIDAdresseSousTraitant}
            editIDAdresseLivraison={editIDAdresseLivraison}
            onEditIDAdresseLivraisonChange={setEditIDAdresseLivraison}
            onToggleEtat={() => toggleEtatMut.mutate(detail?.est_soldee === 1 ? 0 : 1)}
            isTogglingEtat={toggleEtatMut.isPending}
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
        famille={famille}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(newId) => {
          setCreateOpen(false)
          queryClient.invalidateQueries({ queryKey: ['commandes-sst'] })
          // New commandes start at phase=non_envoye → the 'open' macro
          // filter already covers it, but make the switch explicit so a
          // user who had picked 'Terminées' before creating doesn't lose
          // sight of the freshly-created row.
          setStatusFilter('open')
          setSelectedId(newId)
          setAutoEditForId(newId)
        }}
      />

      <ConfirmDialog
        open={deleteCommandeConfirmOpen}
        title="Supprimer la commande"
        description="Cette action supprimera la commande, toutes ses lignes et libérera les rouleaux écru affectés. Elle est irréversible."
        confirmLabel="Supprimer"
        isPending={deleteMut.isPending}
        error={deleteCommandeError}
        onCancel={() => { setDeleteCommandeConfirmOpen(false); setDeleteCommandeError(null) }}
        onConfirm={() => { if (selectedId !== null) deleteMut.mutate(selectedId) }}
      />

      {selectedId !== null && (
        <SendEmailDialog
          open={emailModalOpen}
          onClose={() => setEmailModalOpen(false)}
          contextLabel={detail?.sous_traitant_nom ?? undefined}
          queryKey={['commande-sst-email-defaults', selectedId]}
          loadDefaults={() => apiFetch(`/commandes-sous-traitant/${selectedId}/email-defaults`)}
          pdfUrl={`${API_URL}/commandes-sous-traitant/${selectedId}/pdf`}
          pdfAttachmentLabel={`commande-sous-traitant-${selectedId}.pdf`}
          onSend={async (p) => {
            await postEmail(`${API_URL}/commandes-sous-traitant/${selectedId}/email`, p, { includeAttachPdf: true })
            // Server-side, sending the bon de commande flips every
            // Non_Envoye line to Attente_Delai AND logs an envoi_email
            // row (IDtype_doc=13). Invalidate the queries the UI reads
            // those signals from so the phase pill, the left-list card,
            // and the historique tab all refresh without a manual reload.
            queryClient.invalidateQueries({ queryKey: ['commande-sst', selectedId] })
            queryClient.invalidateQueries({ queryKey: ['commandes-sst'] })
            queryClient.invalidateQueries({ queryKey: ['commande-sst-journal', selectedId] })
          }}
        />
      )}

      {/* « Relancer la demande de délai »: the mail IS the relance (API noterRelance at the send). */}
      {selectedId !== null && relanceDelaiMail && (
        <SendEmailDialog
          open
          onClose={() => setRelanceDelaiMail(null)}
          title="Relancer la demande de délai"
          contextLabel={detail?.sous_traitant_nom ?? undefined}
          queryKey={['commande-sst-relance-delai-email', selectedId, relanceDelaiMail.t]}
          loadDefaults={() => apiFetch(`/commandes-sous-traitant/${selectedId}/delai/relance/email-defaults?articles=${encodeURIComponent(relanceDelaiMail.articles)}`)}
          pdfUrl={`${API_URL}/commandes-sous-traitant/${selectedId}/pdf`}
          pdfAttachmentLabel={`commande-sous-traitant-${selectedId}.pdf`}
          onSend={async (p) => {
            await postEmail(`${API_URL}/commandes-sous-traitant/${selectedId}/delai/relance/email`, p, { includeAttachPdf: true })
            // The order is calm again until the next chase day; the Journal tells the relance.
            invalidateSstCommandeCaches(queryClient)
            queryClient.invalidateQueries({ queryKey: ['commande-sst-journal', selectedId] })
          }}
        />
      )}
      {/* « Relancer le délai dépassé »: a new délai is wanted; may leave every working day until it comes. */}
      {selectedId !== null && relanceRetardMail && (
        <SendEmailDialog
          open
          onClose={() => setRelanceRetardMail(null)}
          title="Relancer le délai dépassé"
          contextLabel={detail?.sous_traitant_nom ?? undefined}
          queryKey={['commande-sst-relance-retard-email', selectedId, relanceRetardMail.t]}
          loadDefaults={() => apiFetch(`/commandes-sous-traitant/${selectedId}/delai/retard/email-defaults?articles=${encodeURIComponent(relanceRetardMail.articles)}`)}
          pdfUrl={`${API_URL}/commandes-sous-traitant/${selectedId}/pdf`}
          pdfAttachmentLabel={`commande-sous-traitant-${selectedId}.pdf`}
          onSend={async (p) => {
            await postEmail(`${API_URL}/commandes-sous-traitant/${selectedId}/delai/retard/email`, p, { includeAttachPdf: true })
            // Calm until the next working day, here, on its lots « en rame » and on the client lines that wait.
            invalidateSstCommandeCaches(queryClient)
            invalidateLotQualityCaches(queryClient)
            invalidateCommandeClientCaches(queryClient)
            queryClient.invalidateQueries({ queryKey: ['commande-sst-journal', selectedId] })
          }}
        />
      )}
      {/* « Relancer la demande d'urgence »: same, on the urgency's own clock. */}
      {selectedId !== null && (
        <UrgenceMail
          commandeId={selectedId} mail={relanceUrgenceMail}
          contextLabel={detail?.sous_traitant_nom ?? undefined} onClose={() => setRelanceUrgenceMail(null)}
        />
      )}

    </>
  )
}

// ── Left Panel: List ───────────────────────────────────

function CommandeList({
  famille,
  rows, isLoading, isError, error,
  selectedId, onSelect,
  searchQuery, onSearchChange,
  tags, activeTags, onActiveTagsChange,
  statusFilter, onStatusFilterChange,
  attenteDelaiLate,
  urgencyLateOn,
  onToggleUrgencyLate,
  onNew, isEditing,
  hasNextPage, onLoadMore, isFetchingNextPage,
}: {
  famille: SstFamille
  rows: CommandeListRow[]
  isLoading: boolean
  isError: boolean
  error: Error | null
  selectedId: number | null
  onSelect: (id: number) => void
  searchQuery: string
  onSearchChange: (q: string) => void
  tags: SearchTagDef<CommandeListRow>[]
  activeTags: string[]
  onActiveTagsChange: (keys: string[]) => void
  statusFilter: StatusFilter
  onStatusFilterChange: (s: StatusFilter) => void
  /** Count of open `attente_delai` commandes whose bon de commande was
   *  sent 3+ days ago — shown as the red pill in the header. 0 hides it. */
  attenteDelaiLate: number
  urgencyLateOn: boolean
  onToggleUrgencyLate: () => void
  onNew: () => void
  isEditing: boolean
  /** True while the backend has more rows behind the current cursor. */
  hasNextPage: boolean
  /** Trigger the next page fetch. Caller debounces. */
  onLoadMore: () => void
  /** True while the next page is currently in-flight. */
  isFetchingNextPage: boolean
}) {
  // What Tricobot proposed or asked on each order (Flux Ennoblisseur › BL, claude_doc/agents_autonomie.md).
  const { data: compteursTricobot } = useCompteursTricobot(famille === 'ennoblissement')
  // IntersectionObserver-driven infinite scroll. The sentinel sits at the
  // bottom of the list's scroll container; the moment it enters the
  // viewport we call `onLoadMore`. The observer's `root` is the scroll
  // container itself (not the page viewport) — otherwise the sentinel
  // never intersects because the surrounding scroll-area clips it.
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const root = scrollRef.current
    const sentinel = sentinelRef.current
    if (!root || !sentinel || !hasNextPage) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onLoadMore()
      },
      { root, rootMargin: '200px 0px 200px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasNextPage, onLoadMore, rows.length])
  return (
    <div data-tricobot-liste className="flex flex-col h-full rounded-lg border shadow-sm bg-zinc-100/80">
      <div className="p-3 border-b rounded-t-lg bg-zinc-200/50 space-y-2">
        <div className="flex items-center gap-2">
          <SmartSearchInput<never, CommandeListRow>
            className="flex-1 min-w-0"
            value={searchQuery}
            onValueChange={onSearchChange}
            tags={tags}
            activeTags={activeTags}
            onActiveTagsChange={onActiveTagsChange}
            placeholder="Rechercher (n°, sous-traitant, référence, coloris...)"
            chipPlaceholder="Rechercher…"
          />
          {/* Attente Délai urgency pills. Number-only, sit flush to the
              right of the search input, each pill an independent toggle.
              Hidden individually when their bucket is empty. */}
          {attenteDelaiLate > 0 && (
            <button
              type="button"
              onClick={onToggleUrgencyLate}
              aria-pressed={urgencyLateOn}
              className={cn(
                'h-7 min-w-[1.75rem] px-1.5 inline-flex items-center justify-center rounded-md text-xs font-semibold tabular-nums border transition-colors flex-shrink-0',
                urgencyLateOn
                  ? 'bg-red-500 text-white border-red-500 shadow-sm'
                  : 'bg-red-500/10 text-red-700 border-red-500/30 hover:bg-red-500/20'
              )}
            >
              {attenteDelaiLate}
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {([
            { key: 'open',     label: 'En cours' },
            { key: 'terminee', label: 'Terminées' },
            { key: 'all',      label: 'Toutes' },
          ] as const).map((opt) => (
            <button
              key={opt.key}
              onClick={() => onStatusFilterChange(opt.key)}
              className={cn(
                'px-2 py-1 text-xs rounded-md transition-colors flex-grow basis-[calc(33.333%-0.25rem)]',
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

      <div ref={scrollRef} className="flex-1 overflow-auto p-3 space-y-2 scrollbar-transparent">
        {isLoading ? (
          <div className="flex items-center justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>
        ) : isError ? (
          <div className="flex flex-col items-center justify-center py-8 text-destructive">
            <AlertCircle className="h-6 w-6 mb-2" />
            <p className="text-sm">{error?.message || 'Erreur'}</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
            <Building2 className="h-12 w-12 mb-3 opacity-50" />
            <p className="text-sm">Aucune commande</p>
          </div>
        ) : rows.map((row) => {
          const isSelected = selectedId === row.IDcommande_sous_traitant
          // `attente_delai` cards measure urgency from the `date_notif`
          // relance date (amber the day before, red on the day and after).
          // All other open phases keep using the earliest-delivery deadline.
          // Tricobot waiting on the order is a Malterre action now: red, like any red card.
          const urgency = tricobotAttend(compteursTricobot?.[row.IDcommande_sous_traitant]) ? 'late' : rowUrgency(row)
          // What to do on a red / amber card: the API's own text (lib/raison-commande-sst.ts), the ONE
          // copy of the rule, also read by the notification centre.
          const raison = urgency ? (row.raison ?? null) : null
          const raisonEl = raison && (
            <p className={cn('text-xs font-medium mt-0.5 truncate', urgency === 'late' ? 'text-red-600' : 'text-amber-700')}>{raison}</p>
          )
          const selectedRingClass =
            urgency === 'late' ? 'border-red-500 ring-1 ring-red-500'
            : urgency === 'soon' ? 'border-amber-500 ring-1 ring-amber-500'
            : 'border-zinc-400 ring-1 ring-zinc-400'
          const hoverClass =
            urgency === 'late' ? 'border-border hover:border-red-500/50'
            : urgency === 'soon' ? 'border-border hover:border-amber-500/50'
            : 'border-border hover:border-zinc-400/60'
          return (
            <div
              key={row.IDcommande_sous_traitant}
              data-sst-commande={row.IDcommande_sous_traitant}
              onClick={() => onSelect(row.IDcommande_sous_traitant)}
              className={cn(
                'p-3 border rounded-lg cursor-pointer transition-all bg-white',
                isSelected ? selectedRingClass : hoverClass,
                urgency === 'late' && 'shadow-[inset_4px_0_0_0_rgb(239_68_68)]',
                urgency === 'soon' && 'shadow-[inset_4px_0_0_0_rgb(245_158_11)]'
              )}
            >
              {/* Tricobot waiting on the order: his round takes the icon's
                  place, left of the number and the sous-traitant. */}
              {tricobotAttend(compteursTricobot?.[row.IDcommande_sous_traitant]) ? (
                <div className="flex items-center gap-2.5">
                  <TricobotAvatar c={compteursTricobot?.[row.IDcommande_sous_traitant]} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm">N° {row.IDcommande_sous_traitant}</span>
                      <PhasePill phase={row.phase} famille={famille} className="ml-auto" />
                    </div>
                    <p className="text-xs text-muted-foreground mt-1 truncate">{row.sous_traitant_nom || '—'}</p>
                    {raisonEl}
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2">
                    <Building2 className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                    <span className="font-medium text-sm">N° {row.IDcommande_sous_traitant}</span>
                    <TricobotAvatar c={compteursTricobot?.[row.IDcommande_sous_traitant]} />
                    <PhasePill phase={row.phase} famille={famille} className="ml-auto" />
                  </div>
                  <p className="text-xs text-muted-foreground mt-1 truncate">{row.sous_traitant_nom || '—'}</p>
                  {raisonEl}
                </>
              )}
              <div className="flex items-center gap-2 mt-1 text-[11px] text-muted-foreground">
                {row.date_commande && <span>{formatHfsqlDate(row.date_commande)}</span>}
                {/* No type chip: the menu (Ennoblissement / Tricotage) already says it. */}
                {row.total_eur > 0 && (
                  <span className="ml-auto px-1.5 py-0.5 rounded bg-zinc-200/80 font-medium tabular-nums">
                    {fmtNum(row.total_eur)} €
                  </span>
                )}
                {/* Passed « en urgence » (API lib/urgence-sst.ts): the bare siren, bottom-right corner. */}
                {row.urgente && (
                  <span className={cn('flex', !(row.total_eur > 0) && 'ml-auto')}>
                    <UrgenceIcon className="h-4 w-4" title="Passée en urgence" />
                  </span>
                )}
              </div>
            </div>
          )
        })}
        {/* Bottom sentinel — invisible div that triggers `onLoadMore` when
            scrolled into view. Rendered only when there are still pages to
            fetch. The spinner below it appears while the new page is on
            the wire so the user knows progress is happening. */}
        {hasNextPage && !isLoading && !isError && rows.length > 0 && (
          <>
            <div ref={sentinelRef} aria-hidden="true" className="h-1" />
            {isFetchingNextPage && (
              <div className="flex items-center justify-center py-3 text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            )}
          </>
        )}
      </div>

      <div className="p-3 border-t text-xs text-muted-foreground flex items-center justify-between rounded-b-lg bg-zinc-200/50">
        <span>
          {rows.length} commande{rows.length !== 1 ? 's' : ''}
          {hasNextPage && <span className="text-muted-foreground/70"> (faire défiler pour charger plus)</span>}
        </span>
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
  editDateCommande, onEditDateCommandeChange,
}: {
  commande: CommandeDetail | null
  isLoading: boolean
  isEditing: boolean
  editDateCommande: string
  onEditDateCommandeChange: (v: string) => void
  onStartEdit: () => void
  onCancelEdit: () => void
  onSave: () => void
  isSaving: boolean
  onDelete: () => void
  onPrintClick: () => void
  /** Every mail the order can send now, from the one mail button (mailsCommande). */
  mails: MailChoix[]
}) {
  if (!commande && !isLoading) return null

  return (
    <div className="flex-shrink-0 pt-0.5">
      <div className="flex items-center gap-3">
        <div className={cn('h-11 w-11 rounded-lg flex items-center justify-center', isEditing ? 'bg-accent/15' : 'icon-box-gold')}>
          <Building2 className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          {isLoading ? (
            <div className="h-8 w-48 bg-muted animate-pulse rounded" />
          ) : (
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-heading font-bold tracking-tight truncate">
                N° {commande?.IDcommande_sous_traitant}
                <span className="text-muted-foreground font-normal"> · {commande?.sous_traitant_nom || '—'}</span>
              </h1>
              <div className="flex items-center gap-2 flex-shrink-0">
                {!!commande?.sous_traitant_type && (
                  // Hue-per-type chip (sstTypeTagClasses, shared with
                  // Sous-traitants › Gestion). Use a span with the helper's
                  // classes rather than the secondary Badge so the colour is
                  // type-aware.
                  <span className={cn(
                    'px-2 py-0.5 rounded text-xs font-medium',
                    sstTypeTagClasses(commande.sous_traitant_type),
                  )}>
                    {commande.sous_traitant_type}
                  </span>
                )}
                {/* The order date lives here only (the sidebar's Sous-traitant /
                    Type / Date card was dropped as a repeat of this title). */}
                {isEditing ? (
                  <input
                    type="date"
                    value={editDateCommande}
                    onChange={(e) => onEditDateCommandeChange(e.target.value)}
                    title="Date de commande"
                    className="h-7 px-2 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                ) : commande?.date_commande && (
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
                <RappelButton type="commande_sst" id={commande.IDcommande_sous_traitant} titre={`Commande N° ${commande.IDcommande_sous_traitant}`} />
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
  commande, isLoading, hasSelection, isEditing, onMutationSuccess, onLinesDirtyChange, piecesDrawerLineId, onOpenPiecesDrawer,
}: {
  commande: CommandeDetail | null
  isLoading: boolean
  hasSelection: boolean
  isEditing: boolean
  onMutationSuccess: () => void
  onLinesDirtyChange: (dirty: boolean) => void
  piecesDrawerLineId: number | null
  onOpenPiecesDrawer: (lineId: number | null) => void
}) {
  if (!hasSelection) return (
    <div className="flex-1 flex items-center justify-center">
      <div className="text-center space-y-3">
        <div className="icon-box-gold h-16 w-16 mx-auto"><Building2 className="h-8 w-8" /></div>
        <p className="text-muted-foreground text-sm">Aucune commande sélectionnée</p>
      </div>
    </div>
  )
  if (isLoading) return <div className="flex-1 flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
  if (!commande) return null

  // Nominal projection (qty × prix) and actual (attached kg × prix). The
  // line cards show both; the footer surfaces the actual € total because
  // that's what will actually be billed.
  const totalQte = commande.lignes.reduce((s, l) => s + (l.quantite != null ? Number(l.quantite) : 0), 0)
  const totalKgEcru = commande.lignes.reduce((s, l) => s + (Number(l.total_kg_ecru_lie) || 0), 0)
  const totalMetrageFini = commande.lignes.reduce((s, l) => s + (Number(l.total_metrage_fini_recu) || 0), 0)
  // Per-line € total branches by type:
  //   - tricoteur (type=1): line.quantite is already in kg of écru ordered;
  //     total = quantite × prix (€/kg). Knowable up front.
  //   - ennoblisseur (type=2) / écru (type=0): total = attached_kg × prix
  //     because quantite is in Ml, not kg — multiply by Ml × €/kg is unitless
  //     garbage. The bill comes from the real shipped écru weight.
  const totalEurReal = commande.lignes.reduce((s, l) => {
    const prix = Number(l.prix) || 0
    // Tricoteur (kg) and rectiligne (pieces) lines are priced per ordered unit.
    if (l.type === 1 || l.type === LINE_TYPE_RECTILIGNE) return s + ((Number(l.quantite) || 0) * prix)
    return s + ((Number(l.total_kg_ecru_lie) || 0) * prix)
  }, 0)

  return (
    <LignesSection
      commande={commande}
      isEditing={isEditing}
      totalQte={totalQte}
      totalKgEcru={totalKgEcru}
      totalMetrageFini={totalMetrageFini}
      totalEurReal={totalEurReal}
      onMutationSuccess={onMutationSuccess}
      onLinesDirtyChange={onLinesDirtyChange}
      piecesDrawerLineId={piecesDrawerLineId}
      onOpenPiecesDrawer={onOpenPiecesDrawer}
    />
  )
}

// ── Center: Lignes Section ─────────────────────────────

function LignesSection({
  commande, isEditing, totalQte, totalKgEcru, totalMetrageFini, totalEurReal,
  onMutationSuccess, onLinesDirtyChange, piecesDrawerLineId, onOpenPiecesDrawer,
}: {
  commande: CommandeDetail
  isEditing: boolean
  totalQte: number
  totalKgEcru: number
  totalMetrageFini: number
  totalEurReal: number
  onMutationSuccess: () => void
  onLinesDirtyChange: (dirty: boolean) => void
  piecesDrawerLineId: number | null
  onOpenPiecesDrawer: (lineId: number | null) => void
}) {
  const queryClient = useQueryClient()
  const [editingLineId, setEditingLineId] = useState<number | null>(null)
  const [showLineForm, setShowLineForm] = useState(false)
  // A BL Tricobot proposes (or asks about): the roll-by-roll réception opened
  // from his bubble, and the aide whose rolls were just received by hand.
  const [receptionBl, setReceptionBl] = useState<SaisieTricobot | null>(null)
  const [receptionFaitePour, setReceptionFaitePour] = useState<number | null>(null)
  // Tricobot's revue (claude_doc/agents_autonomie.md §6): while some of his
  // saisies wait, only the lines he wrote stay lit, the rest is greyed.
  const { data: saisiesTricobot } = useSaisiesTricobot(commande.IDcommande_sous_traitant)
  const saisiesOuvertes = ouvertes(saisiesTricobot)
  const enRevue = !isEditing && saisiesOuvertes.some((x) => x.statut === 'a_revoir')
  const lignesTricobot = new Set(saisiesOuvertes.map((x) => x.idligne))
  const [deleteLineConfirmId, setDeleteLineConfirmId] = useState<number | null>(null)
  /** a new knitting line born « en urgence » (off by default: an order names no date) */
  const [urgenceForm, setUrgenceForm] = useState<UrgenceSaisie>(URGENCE_VIDE)
  /** the mail that tells the sous-traitant, opened pre-filled once an urgency is asked or given up */
  const [urgenceMail, setUrgenceMail] = useState<MailUrgence | null>(null)
  const articleDe = (l: LigneCommande) => `${l.ref_label || '—'}${l.colori_reference ? ` - ${l.colori_reference}` : ''}`
  const [deleteLineError, setDeleteLineError] = useState<string | null>(null)
  // For ennoblisseur lines, IDreference holds an IDref_fini (the desired
  // dyed/finished reference). The drawer maps fini → écru via ref_fini.IDref_ecru
  // when offering compatible greige rolls.
  const [lineForm, setLineForm] = useState({
    IDreference: 0,
    IDColoris: 0,
    quantite: '',
    prix: '',
    date_livraison: '',
  })
  // A délai pushed later than the one given is a report (LIVA #1364): why, and who it is due to.
  const [reportForm, setReportForm] = useState<{ motif: string; imputable: ImputableDelai | null }>({ motif: '', imputable: null })
  // Circulaire (écru, type 1) or rectiligne (cols / bandes, type 4) — the
  // legacy line editor's SEL_TypeRef, offered only on a Tricotage Malterre
  // order. Fixed by the line once it exists (a line never changes catalog).
  const [lineKind, setLineKind] = useState<'circulaire' | 'rectiligne'>('circulaire')
  // Lots a new Tricotage Malterre knit line goes out with (LotsFilPicker,
  // API lib/lancement-tricotage.ts: no line leaves without all its yarn).
  const [choixLots, setChoixLots] = useState<ChoixLots>({})

  // Per-lot breakdown of received fini rolls merged across all lines —
  // feeds the "Ml reçus" tooltip in the totals footer.
  const finiLotsMerged = useMemo(() => {
    const map = new Map<string, { lot: string; nb: number; metrage: number }>()
    for (const l of commande.lignes) {
      for (const fl of l.fini_lots ?? []) {
        const key = fl.lot.trim()
        const acc = map.get(key) ?? { lot: key, nb: 0, metrage: 0 }
        acc.nb += fl.nb
        acc.metrage += fl.metrage
        map.set(key, acc)
      }
    }
    return Array.from(map.values()).sort((a, b) => a.lot.localeCompare(b.lot))
  }, [commande.lignes])

  const linesLocked = commande.est_soldee === 1
  const isEnnoblisseur = isEnnoblisseurType(commande.sous_traitant_type)
  const isTricoteur = (commande.sous_traitant_type ?? '').trim().toLowerCase() === TYPE_TRICOTEUR.toLowerCase()
  // Phase 2: both ennoblisseur and tricoteur can edit lines from ETM.
  // Other sst types (confectionneur, autre) still defer to legacy.
  const linesEditable = isEnnoblisseur || isTricoteur
  const isTrm = commande.IDsous_traitant === TRICOTAGE_MALTERRE_ID
  const formKind: 'fini' | 'ecru' | 'rectiligne' = lineKind === 'rectiligne' ? 'rectiligne' : isTricoteur ? 'ecru' : 'fini'
  const filALancer = isTrm && formKind === 'ecru' && showLineForm
  const { data: lotsFil, isLoading: lotsFilLoading } = useQuery<{ applicable: boolean; yarns: FilALancer[] }>({
    queryKey: ['commande-sst-lots-fil', commande.IDcommande_sous_traitant, lineForm.IDreference, lineForm.IDColoris],
    queryFn: () => apiFetch(`/commandes-sous-traitant/${commande.IDcommande_sous_traitant}/lots-fil?ref_ecru=${lineForm.IDreference}&coloris=${lineForm.IDColoris}`),
    enabled: filALancer && lineForm.IDreference > 0 && lineForm.IDColoris > 0,
    // Lots move on TRM Fils › Stock and with every other launch.
    staleTime: 0,
  })
  // Another écru or coloris knits other yarns, another quantity needs other
  // lots: the ticks start over (hand ticks hold until one of them changes).
  useEffect(() => { setChoixLots({}) }, [lineForm.IDreference, lineForm.IDColoris, lineForm.quantite])
  const quantiteForm = Number(lineForm.quantite) || 0
  const filForm = couvertureFils(lotsFil?.yarns ?? [], quantiteForm, choixLots)

  useEffect(() => {
    if (!isEditing || linesLocked) {
      setEditingLineId(null)
      setShowLineForm(false)
    }
  }, [isEditing, linesLocked])

  useEffect(() => {
    onLinesDirtyChange(showLineForm || editingLineId !== null)
  }, [showLineForm, editingLineId, onLinesDirtyChange])

  // Line picker source — ref_fini for ennoblisseur, ref_ecru for tricoteur.
  // We keep two parallel React-Query hooks; only one fetches per commande.
  // Archived references are not offered, except the ones this order's lines
  // already carry (they must still show in the line form).
  const refsDesLignes = useMemo(
    () => Array.from(new Set(commande.lignes.map((l) => Number(l.IDreference) || 0).filter((x) => x > 0))).sort((a, b) => a - b).join(','),
    [commande.lignes],
  )
  const { data: refFiniLookup } = useQuery<RefFiniLookup[]>({
    queryKey: ['commande-sst-refs-fini', refsDesLignes],
    queryFn: () => apiFetch(`/commandes-sous-traitant/lookups/refs-fini?garder=${refsDesLignes}`),
    enabled: isEditing && isEnnoblisseur,
  })
  const { data: refEcruLookup } = useQuery<RefEcruLookup[]>({
    queryKey: ['commande-sst-refs-ecru-list', refsDesLignes],
    queryFn: () => apiFetch(`/commandes-sous-traitant/lookups/refs-ecru-list?garder=${refsDesLignes}`),
    enabled: isEditing && isTricoteur,
  })
  // Non-archived rectiligne references — the legacy combo's `archivé = 0`.
  const { data: refRectiligneLookup } = useQuery<RefRectiligneLookup[]>({
    queryKey: ['refs-rectiligne', 'en_cours'],
    queryFn: () => apiFetch('/references-rectiligne?archived=0'),
    enabled: isEditing && isTrm,
  })

  const createLineMut = useMutation({
    mutationFn: () => apiFetch(`/commandes-sous-traitant/${commande.IDcommande_sous_traitant}/lignes`, {
      method: 'POST',
      body: JSON.stringify({
        // Tricoteur lines store an IDref_ecru + IDcolori_ecru; ennoblisseur
        // lines store an IDref_fini + IDref_fini_colori. The backend gates
        // type/unite/prix-default on the parent sst's IDtype_sst, but we
        // pass them explicitly here for symmetry / future-proofing.
        // Rectiligne (type 4): the server takes the unit from the reference
        // and defaults the price to ref_rectiligne.prix when none is sent.
        ...(formKind === 'rectiligne'
          ? {
              type: LINE_TYPE_RECTILIGNE,
              ...(lineForm.prix.trim() !== '' ? { prix: Number(lineForm.prix) || 0 } : {}),
            }
          : {
              type: isTricoteur ? 1 : 2,
              prix: Number(lineForm.prix) || 0,
              unite: isTricoteur ? 1 : 0,  // 1=kg (tricoteur), 0=Ml (ennoblisseur)
            }),
        IDreference: lineForm.IDreference,
        IDColoris: lineForm.IDColoris,
        quantite: Number(lineForm.quantite) || 0,
        // Tricotage Malterre gives its délai itself: no date is typed on its line.
        ...(isTrm ? {} : { date_livraison: inputDateToHfsql(lineForm.date_livraison) }),
        // The one date we may ask a sous-traitant: an urgency's (API lib/urgence-sst.ts).
        ...(urgenceForm.active ? { urgence: { date_souhaitee: urgenceForm.date } } : {}),
        ...(filALancer ? { lots: filForm.lots } : {}),
      }),
    }),
    onSuccess: () => { onMutationSuccess(); resetLineForm() },
  })

  const updateLineMut = useMutation({
    mutationFn: async (lineId: number) => {
      await apiFetch(`/commandes-sous-traitant/lignes/${lineId}`, {
        method: 'PUT',
        body: JSON.stringify({
          IDreference: lineForm.IDreference,
          IDColoris: lineForm.IDColoris,
          quantite: Number(lineForm.quantite) || 0,
          prix: Number(lineForm.prix) || 0,
          ...(sansDateTrm ? {} : { date_livraison: inputDateToHfsql(lineForm.date_livraison) }),
          ...(reportEnCours ? { report: { motif: reportForm.motif.trim(), imputable: reportForm.imputable } } : {}),
        }),
      })
      // « Passer en urgence », beside the date: asked once the line is saved (API lib/urgence-sst.ts).
      if (urgenceEdition) {
        await apiFetch(`/commandes-sous-traitant/${commande.IDcommande_sous_traitant}/lignes/${lineId}/urgence`, {
          method: 'POST', body: JSON.stringify({ date_souhaitee: urgenceForm.date }),
        })
      }
    },
    onSuccess: (_r, lineId) => {
      // An urgency holds the client lines that wait for this knitting: their screen reads it too.
      // And the sous-traitant must be told: its mail opens, pre-filled.
      if (urgenceEdition) {
        invalidateCommandeClientCaches(queryClient)
        const l = commande.lignes.find((x) => x.IDligne_commande_sous_traitant === lineId)
        if (l) setUrgenceMail({ ligneId: lineId, geste: 'demande', article: articleDe(l), t: Date.now() })
      }
      onMutationSuccess(); setEditingLineId(null); resetLineForm()
    },
    // The line may be saved while the urgency was refused: show the fresh line behind the message.
    onError: () => { onMutationSuccess() },
  })

  const deleteLineMut = useMutation({
    mutationFn: (lineId: number) => apiFetch(`/commandes-sous-traitant/lignes/${lineId}`, { method: 'DELETE' }),
    onSuccess: () => { setDeleteLineError(null); onMutationSuccess() },
    // 409 `trm_production_started` when TRM already has an OF on the mirror
    // line — show the reason instead of a mute spinner (LIVA #1184).
    onError: (err: any) => {
      const body = (err && typeof err === 'object' && 'body' in err) ? (err as any).body : null
      setDeleteLineError(body?.message ?? 'La suppression a échoué (erreur serveur).')
    },
  })

  const resetLineForm = () => {
    setLineForm({ IDreference: 0, IDColoris: 0, quantite: '', prix: '', date_livraison: '' })
    setReportForm({ motif: '', imputable: null })
    setUrgenceForm(URGENCE_VIDE)
    setChoixLots({})
    setShowLineForm(false)
    createLineMut.reset()
    updateLineMut.reset()
  }

  // The line being edited and the date it already holds (its délai, else its engagement):
  // a later date is a report (LIVA #1364).
  const editingLine = editingLineId !== null ? commande.lignes.find((x) => x.IDligne_commande_sous_traitant === editingLineId) ?? null : null
  const delaiDonne = editingLine ? dateDonnee(editingLine) : ''
  // Tricotage Malterre, no délai on the line yet (a new line, or one TRM has not answered):
  // the form has no date — the délai is TRM's to give, on its own screen; to press it, an urgency.
  const sansDateTrm = isTrm && (editingLine ? !editingLine.date_livraison : true)
  const nouveauDelai = inputDateToHfsql(lineForm.date_livraison)
  const reportEnCours = !sansDateTrm && !!delaiDonne && /^\d{8}$/.test(nouveauDelai) && nouveauDelai > delaiDonne

  // Every line names a reference and a coloris (LIVA #1215) — the server
  // refuses otherwise; the button says why before the user tries.
  const lineSaveBlockedReason = lineForm.IDreference === 0
    ? 'Choisissez une référence'
    : lineForm.IDColoris === 0
      ? 'Choisissez un coloris'
      : null
  // « Passer en urgence » lives in the line's edit dialog, beside the date (Vincent 2026-11-16: it
  // is exceptional, not a link on every card). Offered on a knitter's or a dyer's line that awaits
  // no answer.
  const quiUrgence = quiSousTraitant(commande)
  const retirerUrgence = useGesteUrgence(commande.IDcommande_sous_traitant)
  const urgenceEnAttente = !!editingLine?.urgence && editingLine.urgence.etat !== 'repondue'
  const urgenceOfferte = linesEditable && !!editingLine && !urgenceEnAttente
  const urgenceEdition = urgenceOfferte && urgenceForm.active
  // The date wished comes before the délai the form holds (the line's, or the one being typed).
  const delaiFormIso = !sansDateTrm && /^\d{4}-\d{2}-\d{2}$/.test(lineForm.date_livraison) ? lineForm.date_livraison : null
  const editLineBlockedReason = lineSaveBlockedReason
    ?? (reportEnCours && (!reportForm.imputable || !reportForm.motif.trim())
      ? 'Indiquez pourquoi le délai est repoussé et à qui c’est dû'
      : null)
    ?? (urgenceOfferte ? urgenceSaisieManque(urgenceForm, delaiFormIso) : null)
  // A new knit line at Tricotage Malterre also needs all its yarn; « urgente », its date.
  const newLineBlockedReason = lineSaveBlockedReason
    ?? urgenceSaisieManque(urgenceForm, !isTrm && /^\d{4}-\d{2}-\d{2}$/.test(lineForm.date_livraison) ? lineForm.date_livraison : null)
    ?? (filALancer && !(quantiteForm > 0)
      ? 'Saisissez la quantité'
      : filALancer && !filForm.couvert
        ? 'Choisissez des lots qui couvrent tout le fil de la ligne'
        : null)

  // HFSQL stores quantites as float32 — round-trip via String() leaks digits
  // like "36,20000076293945". Format to a clean decimal for the input.
  const fmtNumberInput = (v: number | null | undefined): string => {
    if (v == null) return ''
    const n = Number(v)
    if (Number.isNaN(n)) return ''
    // Up to 2 decimals, trim trailing zeros and a dangling dot.
    return n.toFixed(2).replace(/\.?0+$/, '')
  }

  const startEditLine = (l: LigneCommande) => {
    setShowLineForm(false)
    setEditingLineId(l.IDligne_commande_sous_traitant)
    setLineKind(l.type === LINE_TYPE_RECTILIGNE ? 'rectiligne' : 'circulaire')
    setLineForm({
      IDreference: l.IDreference ?? 0,
      IDColoris: l.IDColoris ?? 0,
      quantite: fmtNumberInput(l.quantite),
      prix: fmtNumberInput(l.prix),
      date_livraison: hfsqlDateToInput(l.date_livraison),
    })
    // The client's late coloris answer is known: a report of this line's délai starts as its own.
    const t = commande.cycle?.traitement
    if (t && t.resteClient > 0 && l.date_livraison === t.delai.replace(/-/g, '')) {
      setReportForm({ imputable: 'client', motif: `Réponse coloris du client : ${t.resteClient} j ouvré${t.resteClient > 1 ? 's' : ''} pour répondre` })
    } else if (l.reprise) {
      // A lot of the line is in reprise: pushing the délai is the expected gesture, its
      // motif starts as the reprise's. Who it is due to stays the person's call.
      setReportForm({ imputable: null, motif: `${libelleReprise(l.reprise.lots)}${l.reprise.motif ? ` : ${l.reprise.motif}` : ''}` })
    }
  }

  const startAddLine = () => {
    setEditingLineId(null)
    setLineKind('circulaire')
    setLineForm({ IDreference: 0, IDColoris: 0, quantite: '', prix: '', date_livraison: '' })
    setShowLineForm(true)
  }

  // Line drawer is mounted when the user clicks a supported line:
  //   • type=2 (ennoblisseur / fini) → PiecesDrawer (linkable écru +
  //     fini reception, full Phase 1 flow).
  //   • type=1 (tricoteur / fil) → TricoteurDrawer (read-only Phase 2
  //     pass: Réception + Stock fil tabs).
  // Other types are not yet wired up — clicking those lines is a no-op.
  const drawerOpen = piecesDrawerLineId !== null && !isEditing
  const drawerLigne = drawerOpen
    ? commande.lignes.find((l) => l.IDligne_commande_sous_traitant === piecesDrawerLineId) ?? null
    : null
  const drawerKind: 'ennoblisseur' | 'tricoteur' | null = (() => {
    if (!drawerLigne) return null
    if (drawerLigne.type === 2) return 'ennoblisseur'
    if (drawerLigne.type === 1) return 'tricoteur'
    return null
  })()
  const drawerMounted = drawerOpen && drawerLigne !== null && drawerKind !== null

  // Order quantity unit for the totals footer — kg when every line is
  // tricoteur (type=1, output écru weight), Ml when every line is
  // ennoblisseur (type=2, output fabric meterage). Mixed commandes
  // shouldn't happen today; fall back to Ml (the historical default).
  const commandeTotalUnit: 'kg' | 'Ml' | 'U' =
    commande.lignes.length > 0 && commande.lignes.every((l) => l.type === LINE_TYPE_RECTILIGNE) ? 'U'
      : commande.lignes.length > 0 && commande.lignes.every((l) => l.type === 1) ? 'kg' : 'Ml'

  return (
    <>
      <div className="flex-1 min-h-0 flex flex-col">
        <div
          className={cn(
            'overflow-auto space-y-2 p-1 scrollbar-transparent',
            drawerMounted ? 'flex-shrink-0 max-h-[40%]' : 'flex-1 min-h-0'
          )}
        >
          {enRevue && (
            <TricobotPriseEnMain
              key={commande.IDcommande_sous_traitant}
              saisies={saisiesOuvertes}
              libelle={(x) => {
                const l = commande.lignes.find((y) => y.IDligne_commande_sous_traitant === x.idligne)
                return l ? [l.ref_label, l.colori_reference].filter(Boolean).join(' - ') : x.idligne ? `Ligne ${x.idligne}` : 'Commande'
              }}
              // Validating a BL receives its rolls: the stock and the line's pieces moved.
              onChanged={() => {
                invalidateStockCaches(queryClient)
                queryClient.invalidateQueries({ queryKey: ['commande-sst-pieces', commande.IDcommande_sous_traitant] })
                onMutationSuccess()
              }}
              onReception={setReceptionBl}
              receptionFaitePour={receptionFaitePour}
            />
          )}
          {receptionBl && (
            <ReceptionBlTricobot
              commande={commande}
              saisie={receptionBl}
              onClose={() => setReceptionBl(null)}
              onDone={() => {
                // An aide: what is left is « avais-je raison de demander ? ».
                if (receptionBl.decision === 'aide') setReceptionFaitePour(receptionBl.id)
                setReceptionBl(null)
                onMutationSuccess()
              }}
            />
          )}
          {commande.lignes.length === 0 && !showLineForm ? (
            <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
              <FiniRollIcon className="h-12 w-12 mb-3 opacity-40" />
              <p className="text-sm">Aucune ligne</p>
              {isEditing && !linesLocked && linesEditable && (
                <Button variant="outline" size="sm" className="mt-3" onClick={startAddLine}>
                  <Plus className="h-3.5 w-3.5 mr-1.5" />Ajouter une ligne
                </Button>
              )}
              {isEditing && !linesLocked && !linesEditable && (
                <p className="text-[11px] text-muted-foreground italic mt-3 max-w-xs text-center">
                  L'ajout de ligne n'est disponible pour ce type de sous-traitant qu'à partir de la phase 2.
                </p>
              )}
            </div>
          ) : (
            commande.lignes.map((l) => {
              const parTricobot = lignesTricobot.has(l.IDligne_commande_sous_traitant)
              return (
                <div
                  key={l.IDligne_commande_sous_traitant}
                  className="relative rounded-lg"
                  data-tricobot-ligne={parTricobot ? l.IDligne_commande_sous_traitant : undefined}
                >
                {parTricobot && !enRevue && (
                  <span className="absolute right-2 top-2 z-10" title="BL réceptionné seul par Tricobot"><TricobotMascot className="h-7 w-7" /></span>
                )}
                <LineCard
                  line={l}
                  isEditing={isEditing}
                  linesLocked={linesLocked}
                  isEnnoblisseur={isEnnoblisseur}
                  linesEditable={linesEditable}
                  isDrawerOpen={piecesDrawerLineId === l.IDligne_commande_sous_traitant}
                  bonEnvoyeAt={commande.bon_envoye_at}
                  dateNotif={commande.date_notif}
                  cycleUrgence={commande.cycle ? commande.cycle.urgence : undefined}
                  traitement={commande.cycle?.traitement}
                  relanceRetard={commande.relance_retard ?? null}
                  onEdit={() => startEditLine(l)}
                  onDelete={() => setDeleteLineConfirmId(l.IDligne_commande_sous_traitant)}
                  onOpenDrawer={onOpenPiecesDrawer}
                />
                </div>
              )
            })
          )}

          {/* Add / edit a line: a dialog, like Clients › Commandes (Vincent 2026-11-10 — the inline
              form in the list was « moche et non standard »). */}
          <LigneSstDialog
            open={isEditing && !linesLocked && linesEditable && showLineForm}
            titre="Nouvelle ligne"
            large={filALancer}
            onSave={() => createLineMut.mutate()}
            onCancel={resetLineForm}
            isSaving={createLineMut.isPending}
            saveBlockedReason={newLineBlockedReason}
            error={mutationMessage(createLineMut.error)}
          >
              {isTrm && (
                <LineKindSwitch
                  value={lineKind}
                  onChange={(k) => {
                    setLineKind(k)
                    setLineForm((f) => ({ ...f, IDreference: 0, IDColoris: 0, prix: '' }))
                    setChoixLots({})
                  }}
                />
              )}
              <LineFormFields
                form={lineForm}
                setForm={setLineForm}
                kind={formKind}
                refsFini={refFiniLookup ?? []}
                refsEcru={refEcruLookup ?? []}
                refsRectiligne={refRectiligneLookup ?? []}
                editable={true}
                autoPricing={isTricoteur ? false : commande.auto_pricing_enabled}
                sansDate={sansDateTrm}
              />
              {!sansDateTrm && <EngagementDelai delaiDonne="" nouveau={nouveauDelai} engagement={null} report={reportForm} setReport={setReportForm} />}
              {/* An order names no date; pressed, it asks one (API lib/urgence-sst.ts). */}
              {linesEditable && (
                <div className="rounded-lg border border-border/60 bg-card px-3 py-2.5">
                  <UrgenceChoix
                    value={urgenceForm} onChange={setUrgenceForm} disabled={createLineMut.isPending} qui={quiUrgence}
                    avant={!isTrm && /^\d{4}-\d{2}-\d{2}$/.test(lineForm.date_livraison) ? lineForm.date_livraison : null}
                  />
                </div>
              )}
              {filALancer && lineForm.IDreference > 0 && lineForm.IDColoris > 0 && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">
                    Lots de fil de la ligne — stock chez Tricotage Malterre <span className="text-destructive">*</span>
                  </label>
                  {lotsFilLoading ? (
                    <div className="h-16 bg-muted animate-pulse rounded-md" />
                  ) : (
                    <LotsFilPicker
                      yarns={lotsFil?.yarns ?? []}
                      kgCommande={quantiteForm}
                      choix={choixLots}
                      onChoix={setChoixLots}
                      magasinNom="Tricotage Malterre"
                      disabled={createLineMut.isPending}
                    />
                  )}
                </div>
              )}
          </LigneSstDialog>
          <LigneSstDialog
            open={isEditing && editingLine !== null}
            titre="Modifier la ligne"
            sousTitre={editingLine ? [editingLine.ref_label, editingLine.colori_reference].filter(Boolean).join(' - ') : undefined}
            onSave={() => { if (editingLine) updateLineMut.mutate(editingLine.IDligne_commande_sous_traitant) }}
            onCancel={() => { setEditingLineId(null); resetLineForm() }}
            isSaving={updateLineMut.isPending}
            saveBlockedReason={editLineBlockedReason}
            error={mutationMessage(updateLineMut.error)}
          >
            <LineFormFields
              form={lineForm}
              setForm={setLineForm}
              kind={formKind}
              refsFini={refFiniLookup ?? []}
              refsEcru={refEcruLookup ?? []}
              refsRectiligne={refRectiligneLookup ?? []}
              editable={linesEditable}
              autoPricing={isTricoteur ? false : commande.auto_pricing_enabled}
              engagement={editingLine?.date_delai}
              sansDate={sansDateTrm}
            />
            {!sansDateTrm && (
              <EngagementDelai
                delaiDonne={delaiDonne}
                nouveau={nouveauDelai}
                engagement={editingLine?.date_delai}
                report={reportForm}
                setReport={setReportForm}
              />
            )}
            {/* Beside the date: the one way to ask the knitter for a date (API lib/urgence-sst.ts). */}
            {urgenceOfferte && (
              <div className="rounded-lg border border-border/60 bg-card px-3 py-2.5">
                <UrgenceChoix
                  value={urgenceForm} onChange={setUrgenceForm} disabled={updateLineMut.isPending}
                  qui={quiUrgence} libelle="Passer en urgence" avant={delaiFormIso}
                />
              </div>
            )}
            {/* An urgency already on the line: said here, with the one way to give it up. */}
            {editingLine?.urgence && (
              <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                <UrgenceIcon className="mt-0.5" />
                <span>
                  {urgenceEnAttente ? 'Urgence demandée' : 'Déjà passée en urgence'} le {jjmmIso(editingLine.urgence.demandeeLe)}
                  {editingLine.urgence.dateSouhaitee ? `, souhaitée pour le ${jjmmIso(editingLine.urgence.dateSouhaitee)}` : ''}
                  {urgenceEnAttente ? '.' : ' : le sous-traitant a répondu.'}
                  {' '}
                  {/* The sous-traitant cannot: its délai stands, the urgency is over (no mail: it said so). */}
                  {urgenceEnAttente && (
                    <>
                      <button
                        type="button" disabled={retirerUrgence.isPending}
                        onClick={() => retirerUrgence.mutate({ ligneId: editingLine.IDligne_commande_sous_traitant, geste: 'refus' }, {
                          onSuccess: () => { onMutationSuccess(); setEditingLineId(null); resetLineForm() },
                        })}
                        title={`${quiUrgence.charAt(0).toUpperCase()}${quiUrgence.slice(1)} ne peut pas livrer plus tôt : ${editingLine.urgence.delaiAvant ? `son délai du ${jjmmIso(editingLine.urgence.delaiAvant)} est maintenu` : 'son délai reste à donner'}, la ligne n’est plus marquée urgente`}
                        className="font-medium underline underline-offset-2 hover:text-foreground cursor-pointer disabled:opacity-50"
                      >
                        Urgence refusée
                      </button>
                      {' · '}
                    </>
                  )}
                  <button
                    type="button" disabled={retirerUrgence.isPending}
                    onClick={() => retirerUrgence.mutate({ ligneId: editingLine.IDligne_commande_sous_traitant, geste: 'levee' }, {
                      onSuccess: () => {
                        // Given up: the sous-traitant is told too (it was pressed), then back to the order.
                        setUrgenceMail({ ligneId: editingLine.IDligne_commande_sous_traitant, geste: 'levee', article: articleDe(editingLine), t: Date.now() })
                        onMutationSuccess(); setEditingLineId(null); resetLineForm()
                      },
                    })}
                    title="Nous y renonçons : la ligne n’est plus marquée urgente"
                    className="font-medium underline underline-offset-2 hover:text-foreground cursor-pointer disabled:opacity-50"
                  >
                    Retirer l’urgence
                  </button>
                </span>
              </p>
            )}
          </LigneSstDialog>

          {isEditing && !linesLocked && linesEditable && commande.lignes.length > 0 && !showLineForm && editingLineId === null && (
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

        {drawerMounted && drawerLigne && (
          <div className="flex-1 min-h-0 flex flex-col mt-3 rounded-lg border border-border/60 overflow-hidden bg-zinc-50/80 animate-in slide-in-from-bottom-4 fade-in-0 duration-200">
            {drawerKind === 'ennoblisseur' && (
              <PiecesDrawer
                commandeId={commande.IDcommande_sous_traitant}
                sousTraitantNom={commande.sous_traitant_nom}
                ligne={drawerLigne}
                commandeSoldee={commande.est_soldee === 1}
                onClose={() => onOpenPiecesDrawer(null)}
                onSuccess={onMutationSuccess}
              />
            )}
            {drawerKind === 'tricoteur' && (
              <TricoteurDrawer
                commandeId={commande.IDcommande_sous_traitant}
                ligne={drawerLigne}
                commandeSoldee={commande.est_soldee === 1}
                onClose={() => onOpenPiecesDrawer(null)}
              />
            )}
          </div>
        )}

        {commande.lignes.length > 0 && (
          <div className="flex-shrink-0 mt-3 pt-3 border-t border-border/60 flex items-center justify-between text-sm font-medium">
            <span className="text-muted-foreground text-xs uppercase tracking-wide">
              Total · {commande.lignes.length} ligne{commande.lignes.length > 1 ? 's' : ''}
            </span>
            <div className="flex items-center gap-4 tabular-nums">
              <span className="text-muted-foreground text-xs">Prévu {fmtNum(totalQte, commandeTotalUnit === 'U' ? 0 : 1)} {commandeTotalUnit}</span>
              {totalKgEcru > 0 && (
                <span className="text-muted-foreground text-xs">
                  · {fmtNum(totalKgEcru, 1)} kg affectés
                </span>
              )}
              {totalMetrageFini > 0 && (
                finiLotsMerged.length > 0 ? (
                  <Tooltip
                    side="top"
                    content={
                      <div className="space-y-1.5 py-0.5">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground whitespace-nowrap">
                          Métrage reçu par lot
                        </p>
                        <ul className="space-y-1">
                          {finiLotsMerged.map((fl) => (
                            <li key={fl.lot || '__sans_lot'} className="flex items-baseline justify-between gap-4 whitespace-nowrap">
                              <span className="font-medium">{fl.lot ? `Lot ${fl.lot}` : 'Sans lot'}</span>
                              <span className="text-muted-foreground tabular-nums">
                                {fl.nb} rouleau{fl.nb > 1 ? 'x' : ''} · {fmtNum(fl.metrage, 1)} Ml
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    }
                  >
                    <span className="text-green-700 text-xs inline-flex items-center gap-1 cursor-pointer">
                      · {fmtNum(totalMetrageFini, 1)} Ml reçus
                      <FiniRollIcon className="h-3.5 w-3.5" />
                    </span>
                  </Tooltip>
                ) : (
                  <span className="text-green-700 text-xs">
                    · {fmtNum(totalMetrageFini, 1)} Ml reçus
                  </span>
                )
              )}
              <span className="text-accent text-base">{fmtNum(totalEurReal, 2)} €</span>
            </div>
          </div>
        )}
      </div>

      <UrgenceMail
        commandeId={commande.IDcommande_sous_traitant} mail={urgenceMail}
        contextLabel={commande.sous_traitant_nom ?? undefined} onClose={() => setUrgenceMail(null)}
      />

      <ConfirmDialog
        open={deleteLineConfirmId !== null}
        title="Supprimer la ligne"
        description="Cette ligne sera supprimée et les rouleaux écru affectés seront libérés."
        confirmLabel="Supprimer"
        isPending={deleteLineMut.isPending}
        error={deleteLineError}
        onCancel={() => { setDeleteLineConfirmId(null); setDeleteLineError(null) }}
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
  line, isEditing, linesLocked, isEnnoblisseur, linesEditable, isDrawerOpen, bonEnvoyeAt, dateNotif, cycleUrgence, traitement, relanceRetard, onEdit, onDelete, onOpenDrawer,
}: {
  line: LigneCommande
  /** Knitting order, view mode: opens the urgency dialog of the line (ask, chase, give up). Absent =
   *  the gesture is not offered (the urgency already asked still shows). */
  isEditing: boolean
  linesLocked: boolean
  isEnnoblisseur: boolean
  /** Commande-level bon-de-commande send date ("YYYY-MM-DD" or null),
   *  used to show "Attente depuis X jours" on an Attente_Delai line. */
  bonEnvoyeAt: string | null
  /** Commande-level relance date (`date_notif`, HFSQL YYYYMMDD or null),
   *  drives the Attente_Delai urgency colour. */
  dateNotif: string | null
  /** Ennoblissement: the order's urgency from its délai cycle (lib/delai-sst.ts).
   *  When present it colours the line, and the count lives in the side panel
   *  (« Délai attendu depuis … · N jours ouvrés », 2026-11-02). */
  cycleUrgence?: 'late' | 'soon' | null
  /** The order's « en traitement » facts: applied to the line whose délai it follows. */
  traitement?: TraitementCycle
  /** The order's passed délai already chased: the corner says so, neutral until it is due again. */
  relanceRetard?: RelanceRetard | null
  /** True when the parent commande's sst supports inline line editing in
   *  ETM (ennoblisseur OR tricoteur). Drives the per-card edit/delete
   *  affordances regardless of which exact type. */
  linesEditable: boolean
  isDrawerOpen: boolean
  onEdit: () => void
  onDelete: () => void
  onOpenDrawer: (lineId: number | null) => void
}) {
  const { border, iconBg, iconColor } = lineEtatColors(line.sstatut)
  const prix = Number(line.prix) || 0
  const qty = Number(line.quantite) || 0
  const totalKgEcru = Number(line.total_kg_ecru_lie) || 0
  const totalMetrageFini = Number(line.total_metrage_fini_recu) || 0
  // Actual € total. Branches by line type:
  //   - tricoteur (type=1): quantite IS the ordered kg of écru, so
  //     total = qty × prix is the correct line € from the start.
  //   - ennoblisseur (type=2) / écru (type=0): quantite is in Ml, can't
  //     be multiplied directly with €/kg; total = attached_écru_kg × prix.
  //     Falls back to 0 (and the line € row is hidden) until at least one
  //     roll is linked.
  const isRecti = line.type === LINE_TYPE_RECTILIGNE
  const totalEur = line.type === 1 || isRecti ? qty * prix : totalKgEcru * prix
  // Ml potentiel = kg écru affecté × rendement (Ml/kg from ref_fini).
  // A pre-réception estimate of how much fini the order should yield, used
  // to flag under/over-orders before the worker even starts dyeing.
  const rendement = Number(line.ref_rendement) || 0
  const mlPotentiel = totalKgEcru > 0 && rendement > 0 ? totalKgEcru * rendement : 0
  // Tolerance bands vs the ordered Ml. Green is "ideal yield" (between qty
  // and +5%), amber is "within tolerance" (qty-5% to qty+10% but outside the
  // green sweet spot), red is everything else. null = undecidable (no qty
  // or no rendement).
  //
  // Comparison is done on values rounded to 1 decimal (the display
  // precision) so the colour always matches what the user reads on the
  // card. Without this, e.g. potentiel=38.38 vs qty=38.40 — both shown as
  // "38,4 Ml" — falls into the amber band by 0.02 Ml of float noise, even
  // though the user reads two identical numbers and expects green.
  const potentielStatus: 'green' | 'amber' | 'red' | null = (() => {
    if (qty <= 0 || mlPotentiel <= 0) return null
    const pR = Math.round(mlPotentiel * 10) / 10
    const qR = Math.round(qty * 10) / 10
    if (qR <= 0) return null
    if (pR >= qR && pR <= qR * 1.05) return 'green'
    if (pR > qR * 0.95 && pR < qR * 1.10) return 'amber'
    return 'red'
  })()
  // Drawer is mounted for both ennoblisseur (type=2, full flow) and
  // tricoteur (type=1, read-only Réception + Stock fil tabs). Other line
  // types aren't wired up — keep them non-clickable.
  const drawerAvailable = line.type === 2 || line.type === 1
  const clickable = !isEditing && drawerAvailable
  // Order quantity unit is type-dependent: tricoteur lines are ordered in
  // kg of écru to produce; ennoblisseur (and legacy écru) lines are in Ml
  // of finished fabric. See [[project-sst-line-polymorphic]].
  // Rectiligne lines (cols / bandes) count pieces, priced per piece.
  const qtyUnit = isRecti ? 'U' : line.type === 1 ? 'kg' : 'Ml'

  const dateDelaiRaw = line.date_delai && /^\d{8}$/.test(line.date_delai) ? line.date_delai : ''
  const dateLivRaw = line.date_livraison && /^\d{8}$/.test(line.date_livraison) ? line.date_livraison : ''
  // Attente délai: bon de commande sent, no délai confirmed yet. The line
  // shows how long we've been waiting instead of a délai.
  const isAttenteDelai = (line.sstatut ?? '').trim() === 'Attente_Delai'
  const attenteDays = isAttenteDelai ? attenteDelaiDays(bonEnvoyeAt) : null
  // Delivered (every écru back dyed, Vincent 2026-11-03): the lot is « En contrôle » on its own clock,
  // the délai no longer alerts. A rectiligne line's sstatut never moves (legacy parity), so the closed
  // order is its only « done » signal.
  const livreeLe = line.livree_le && /^\d{8}$/.test(line.livree_le) ? line.livree_le : ''
  const lineDone = isLineDone(line.sstatut) || (isRecti && linesLocked) || !!livreeLe
  const retard = Number(line.retard_jours) || 0
  const TypeIcon = isRecti ? Spline : line.type === 1 ? TmRollIcon : FiniRollIcon
  const typeLabel = isRecti ? 'Rectiligne' : line.type === 1 ? 'Tricotage' : 'Ennoblissement'
  // The gauge: what came back against what was ordered — fini Ml at the dyer, écru kg at the knitter.
  const fait = line.type === 1 ? totalKgEcru : totalMetrageFini
  const faitPct = qty > 0 ? Math.min(100, (fait / qty) * 100) : 0

  // The délai, in the card's top-right corner (Vincent 2026-11-11: under the figures its extra
  // lines pushed the whole stat row down): label + date on one line, ONE status line under it —
  // the sous-traitant's engagement (LIVA #1364), a report only moves it later (the hover lists them).
  const delaiCoin: React.ReactNode = dateLivRaw ? (() => {
    // A coloris soumission at the client (Vincent 2026-11-11): the hand is the client's, the
    // délai no longer alerts on the dyer; its days beyond 5 push the date the dyer is expected.
    const suivi = traitement && !lineDone && traitement.delai.replace(/-/g, '') === dateLivRaw ? traitement : null
    const attente = suivi?.attente ?? null
    const attendu = suivi && suivi.resteClient > 0 ? suivi.sortie.replace(/-/g, '') : dateLivRaw
    const urgencyBrute = attente ? null : deliveryUrgency(attendu, lineDone ? 1 : 0)
    // Past it, in working days like « Prochaines étapes » (the API's count when the order's
    // « en traitement » follows this line, weekdays otherwise).
    const overdue = urgencyBrute === 'late'
      ? (suivi && suivi.joursRestants < 0 ? -suivi.joursRestants : joursOuvresDepasses(attendu))
      : 0
    // Chased today (Vincent 2026-12-01): nothing to do before the next relance day, so neutral (§41).
    const relance = overdue >= 1 && relanceRetard && retardRelance(relanceRetard) ? relanceRetard : null
    const urgency = relance ? null : urgencyBrute
    const retardClient = Math.max(Number(line.retard_client_jours) || 0, suivi?.retardClient ?? 0)
    const jjmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
    // A lot of the line is back at the dyer (LIVA #1377): the délai alerts like any
    // other; while it is not past, the line says why it is not « livrée ».
    const reprise = !lineDone ? line.reprise ?? null : null
    return (
      <Tooltip side="top" content={
        <DelaiSstDetail delai={dateLivRaw} engagement={dateDelaiRaw} retard={retard} retardClient={retardClient} livreeLe={livreeLe}
          depasse={!livreeLe ? overdue : 0} reports={line.reports_delai ?? []} />
      }>
        <div>
          <p className="flex items-baseline justify-end gap-2">
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">Délai</span>
            <span className={cn('text-sm font-semibold tabular-nums', SOULIGNE_INFO, urgency === 'late' ? 'text-red-600' : urgency === 'soon' ? 'text-amber-600' : undefined)}>
              {formatHfsqlDate(dateLivRaw)}
            </span>
          </p>
          {(livreeLe || attente || overdue >= 1 || reprise || retard > 0 || retardClient > 0) && (
            <p className="mt-0.5 flex items-center justify-end gap-1.5 text-[11px] whitespace-nowrap">
              {livreeLe ? (
                <span className="inline-flex items-center gap-1 text-green-700">
                  <CheckCircle2 className="h-3 w-3" />Livrée le {formatHfsqlDate(livreeLe)}
                </span>
              ) : attente ? (
                cycleUrgence === 'late'
                  ? <span className="font-medium text-red-600">Relancer le client : coloris soumis le {jjmm(attente.depuis)}</span>
                  : <span className="inline-flex items-center gap-1 text-violet-700"><Send className="h-3 w-3" />Coloris chez le client depuis le {jjmm(attente.depuis)}</span>
              ) : overdue >= 1 && relance ? (
                <span className="text-muted-foreground">
                  Dépassé de {overdue} j ouvré{overdue > 1 ? 's' : ''} · relancé le {quandRelance(relance.derniere!.le).slice(0, 5)}
                </span>
              ) : overdue >= 1 ? (
                <span className="font-medium text-red-600">Dépassé de {overdue} j ouvré{overdue > 1 ? 's' : ''} : relancer</span>
              ) : reprise ? (
                <span className="inline-flex items-center gap-1 text-muted-foreground"><RotateCcw className="h-3 w-3" />{libelleReprise(reprise.lots)}</span>
              ) : null}
              {retard > 0 && dateDelaiRaw && (
                <span className="font-medium text-red-600" title={`Engagement initial : ${formatHfsqlDate(dateDelaiRaw)}`}>
                  {(livreeLe || attente || overdue >= 1 || reprise) && <span className="text-muted-foreground font-normal">· </span>}
                  {livreeLe || attente || overdue >= 1 || reprise ? `retard ${retard} j` : `Retard ${retard} j sur l’engagement du ${formatHfsqlDate(dateDelaiRaw)}`}
                </span>
              )}
              {retardClient > 0 && (
                <span className="font-medium text-violet-700" title="Jours ouvrés pris par le client pour répondre au coloris : son retard, pas celui du sous-traitant">
                  {(livreeLe || attente || overdue >= 1 || reprise || retard > 0) && <span className="text-muted-foreground font-normal">· </span>}
                  client +{retardClient} j
                </span>
              )}
            </p>
          )}
        </div>
      </Tooltip>
    )
  })() : isAttenteDelai ? (() => {
    // Bon de commande sent, no délai confirmed yet. Colour mirrors the card urgency frame.
    const urgency = cycleUrgence !== undefined ? cycleUrgence : attenteDelaiUrgency(dateNotif, bonEnvoyeAt)
    const label = cycleUrgence !== undefined
      ? (cycleUrgence === 'late' ? 'À relancer' : 'En attente')
      : attenteDays ? `Attente ${attenteDays} j` : 'En attente'
    return (
      <div>
        <p className="flex items-baseline justify-end gap-2">
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">Délai</span>
          <span className={cn('inline-flex items-center gap-1 text-sm font-semibold', urgency === 'late' ? 'text-red-600' : urgency === 'soon' ? 'text-amber-600' : 'text-muted-foreground')}>
            <Hourglass className="h-3 w-3 self-center" />{label}
          </span>
        </p>
      </div>
    )
  })() : null

  // The urgency asked of the knitter on the line (API lib/urgence-sst.ts, Vincent 2026-11-16): the
  // siren says the line was pressed, and stays once answered until it is delivered. A plain mention:
  // its clock and its gestures are a row of « Prochaines étapes » (UrgenceEnCours), asking and giving
  // up live in the line's edit dialog. Red only when the answer is overdue.
  const urgenceLigne = !lineDone ? line.urgence ?? null : null
  const urgenceCoin: React.ReactNode = urgenceLigne ? (
    <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] whitespace-nowrap">
      <UrgenceIcon />
      <span className={cn('font-medium', urgenceLigne.etat === 'a_relancer' && 'text-red-600')}>
        Urgent{urgenceLigne.dateSouhaitee ? ` · souhaité le ${jjmmIso(urgenceLigne.dateSouhaitee)}` : ''}
        {urgenceLigne.etat === 'a_relancer' ? ' : relancer' : ''}
      </span>
    </p>
  ) : null

  return (
    <div
      className={cn(
        'group rounded-lg border-l-4 border border-border/60 bg-zinc-100/80 p-3.5',
        border,
        clickable && 'cursor-pointer hover:bg-zinc-100 hover:border-accent/40 transition-colors',
        isDrawerOpen && 'ring-1 ring-accent bg-accent/[0.06] border-accent/50'
      )}
      onClick={clickable ? () => onOpenDrawer(isDrawerOpen ? null : line.IDligne_commande_sous_traitant) : undefined}
    >
      {/* Top row: icon, « REF - coloris », edit affordances — the client line card's header
          (Clients › Commandes), so both line cards read alike (Vincent 2026-11-10). */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 min-w-0">
          <div title={typeLabel} className={cn('h-10 w-10 rounded-lg flex items-center justify-center flex-shrink-0', iconBg)}>
            <TypeIcon className={cn('h-[22px] w-[22px]', iconColor)} />
          </div>
          <div className="min-w-0">
            <p className="text-base font-semibold truncate">
              {line.ref_label || '—'}
              {line.colori_reference ? <span className="font-normal text-muted-foreground"> - {line.colori_reference}</span> : null}
            </p>
            {isRecti && line.ref_designation && (
              <p className="text-[11px] text-muted-foreground truncate">Rectiligne · {line.ref_designation}</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {(delaiCoin || urgenceCoin) && (
            <div className="flex flex-col items-end text-right" data-tricobot-cible={line.IDligne_commande_sous_traitant}>{delaiCoin}{urgenceCoin}</div>
          )}
          {isEditing && !linesLocked && (
            <div className="flex gap-0.5">
              {linesEditable && (
                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={(e) => { e.stopPropagation(); onEdit() }}>
                  <Pencil className="h-3 w-3" />
                </Button>
              )}
              <Button variant="ghost" size="icon" className="h-6 w-6 text-destructive hover:text-destructive" onClick={(e) => { e.stopPropagation(); onDelete() }}>
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Stat row: Commandé · Affecté · Reçu · Prix u. · Montant (the délai sits in the top-right corner). */}
      <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-1.5">
        <LineStat label="Commandé" value={qty > 0 ? `${fmtNum(qty, isRecti ? 0 : 1)} ${qtyUnit}` : '—'} />
        {/* Affecté: the écru linked to the line. At the dyer, its potential Ml (kg × rendement) against
            the ordered Ml (green ideal, amber tolerance, red off); at the knitter, the rolls produced. */}
        {totalKgEcru > 0 && (
          <LineStat
            label={line.type === 1 ? 'Tricoté' : 'Affecté'}
            value={mlPotentiel > 0 ? (
              // At the dyer the line is read in Ml: the potential Ml shows, the kg behind it on hover.
              <Tooltip side="top" content={
                <div className="w-max min-w-[240px] py-1 font-normal text-xs tabular-nums space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-primary/70">Écru affecté</p>
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">Poids</span><span className="font-semibold">{fmtNum(totalKgEcru, 1)} kg</span></div>
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">× rendement</span><span>{fmtNum(rendement, 2)} Ml/kg</span></div>
                  <div className="flex justify-between gap-4 pt-1 border-t border-border/60"><span className="text-muted-foreground">= potentiel</span><span className="font-semibold">~ {fmtNum(mlPotentiel, 1)} Ml</span></div>
                </div>
              }>
                <span className={cn(
                  SOULIGNE_INFO,
                  potentielStatus === 'green' && 'text-green-700',
                  potentielStatus === 'amber' && 'text-amber-600',
                  potentielStatus === 'red' && 'text-red-600',
                )}>
                  ~ {fmtNum(mlPotentiel, 1)} Ml
                </span>
              </Tooltip>
            ) : (
              <span className="inline-flex items-baseline gap-1.5">
                {fmtNum(totalKgEcru, 1)} kg
                {line.type === 1 && Number(line.nb_ecru_lies) > 0 && (
                  <span className="font-normal text-muted-foreground">· {line.nb_ecru_lies} rouleau{Number(line.nb_ecru_lies) > 1 ? 'x' : ''}</span>
                )}
              </span>
            )}
          />
        )}
        {/* Reçu: fini back from the dyer. The gap to the order means something only once the line is
            delivered (every écru back); before that a half delivery is normal, the gauge says it. */}
        {totalMetrageFini > 0 && (
          <LineStat
            label="Reçu"
            value={
              <span className="inline-flex items-baseline gap-1.5">
                {fmtNum(totalMetrageFini, 1)} Ml
                {livreeLe && qty > 0 && (() => {
                  const diffPct = (totalMetrageFini - qty) / qty * 100
                  return (
                    <span className={Math.abs(diffPct) <= 5 ? 'text-green-700' : 'text-red-600'} title={`Commandé : ${fmtNum(qty, 1)} Ml`}>
                      {diffPct >= 0 ? '+' : '−'}{fmtNum(Math.abs(diffPct), 1)} %
                    </span>
                  )
                })()}
              </span>
            }
          />
        )}
        {prix > 0 && (
          <LineStat
            label="Prix u."
            value={
              isRecti ? `${fmtNum(prix, 2)} €/U` : (
                <PrixBreakdownInfo commandeId={line.IDcommande_sous_traitant} ligneId={line.IDligne_commande_sous_traitant}>
                  {fmtNum(prix, 2)} €/Kg
                </PrixBreakdownInfo>
              )
            }
          />
        )}
        {totalEur > 0 && <LineStat label="Montant" value={`${fmtNum(totalEur, 2)} €`} />}

      </div>

      {/* Progress gauge, like the client line's: what came back against the order. */}
      {!isRecti && qty > 0 && (line.type === 1 || line.type === 2) && (
        <div className="mt-2.5 flex items-center gap-2">
          <div className="h-1.5 flex-1 rounded-full bg-zinc-200 overflow-hidden">
            <div
              className={cn('h-full rounded-full transition-all', faitPct >= 99.9 || livreeLe ? 'bg-green-500' : 'bg-accent')}
              style={{ width: `${livreeLe ? 100 : faitPct}%` }}
            />
          </div>
          <span className="text-xs text-muted-foreground tabular-nums flex-shrink-0">
            {line.type === 1 ? 'Tricoté' : 'Reçu'} {fmtNum(fait, 1)} / {fmtNum(qty, 1)} {qtyUnit}
          </span>
        </div>
      )}
    </div>
  )
}

/** The délai's hover: the date, where it stands against the sous-traitant's engagement (LIVA #1364),
 *  and every report with its motif and who it is due to — the same card language as a client line's
 *  « Prête le » hover (Clients › Commandes, DelaiLigneDetail). */
function DelaiSstDetail({ delai, engagement, retard, retardClient = 0, livreeLe, depasse, reports }: {
  /** YYYYMMDD the current délai */
  delai: string
  /** YYYYMMDD the first délai given, '' when unknown */
  engagement: string
  /** working days the délai is behind the engagement, the client's days aside */
  retard: number
  /** working days the client took beyond its 5 to answer a coloris */
  retardClient?: number
  /** YYYYMMDD the day every écru came back, '' while not delivered */
  livreeLe: string
  /** calendar days past the délai, 0 when not past */
  depasse: number
  reports: NonNullable<LigneCommande['reports_delai']>
}) {
  const jj = (d: string) => formatHfsqlDate(d)
  const leJour = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? '' : d.toLocaleDateString('fr-FR') }
  return (
    <div className="w-max min-w-[260px] max-w-[360px] py-1 font-normal">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-primary/70">Délai</p>
      <p className="text-sm font-semibold tabular-nums">{jj(delai)}</p>
      {livreeLe ? (
        <p className="text-xs text-green-700">Livrée le {jj(livreeLe)}</p>
      ) : depasse >= 1 ? (
        <p className="text-xs font-medium text-red-600">Dépassé de {depasse} jour{depasse > 1 ? 's' : ''} : à relancer</p>
      ) : null}

      <div className="mt-2 pt-2 border-t border-border/60 space-y-1 text-xs tabular-nums">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-muted-foreground">Engagement initial</span>
          <span className="font-semibold">{engagement ? jj(engagement) : '—'}</span>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-muted-foreground">Retard sur l’engagement</span>
          <span className={cn('font-semibold', retard > 0 ? 'text-red-600' : 'text-green-700')}>
            {retard > 0 ? `${retard} j ouvré${retard > 1 ? 's' : ''}` : 'Aucun'}
          </span>
        </div>
        {retardClient > 0 && (
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">Réponse coloris du client</span>
            <span className="font-semibold text-violet-700">+{retardClient} j ouvré{retardClient > 1 ? 's' : ''}</span>
          </div>
        )}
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
                  <span className="font-semibold">{jj(r.ancien).slice(0, 5)} → {jj(r.nouveau).slice(0, 5)}</span>
                  <span className={cn('rounded-full border px-1.5 py-0 text-[10px] font-medium',
                    r.imputable === 'malterre' ? 'border-amber-500/30 bg-amber-500/10 text-amber-800'
                      : r.imputable === 'client' ? 'border-violet-500/25 bg-violet-500/10 text-violet-700'
                        : 'border-sky-500/25 bg-sky-500/10 text-sky-700')}>
                    {r.imputable === 'malterre' ? 'Dû à Malterre' : r.imputable === 'client' ? 'Dû au client' : 'Dû au sous-traitant'}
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

// ── Prix unit. tooltip — breakdown of the auto-calc ────

interface PrixBreakdownData {
  enabled: true
  sst_nom: string
  teinture_nom: string | null
  traitement_names: Record<string, string>
  breakdown: {
    IDsous_traitant: number
    xPoids: number
    rendement: number
    avec_teinture: number
    IDteinture: number
    matel_multiplier: number
    base:
      | { kind: 'combination'; IDtranche: number; covered: number[]; raw_prix: number; applied_prix: number }
      | { kind: 'dye-only'; IDtranche: number; IDteinture: number; raw_prix: number; applied_prix: number }
      | null
    treatments: Array<{
      IDtraitement: number
      IDtranche: number
      raw_prix: number
      applied_prix: number
      matel_applied: boolean
    }>
    unpriced_treatments: number[]
    total: number
  }
}
type PrixBreakdownResponse = PrixBreakdownData | { enabled: false; reason: string }

/** The unit price, dotted-underlined: its hover breaks the auto-calc down (the dotted underline says
 *  « there is a detail », the app's convention instead of an « i » icon, Vincent 2026-11-10). */
function PrixBreakdownInfo({ commandeId, ligneId, children }: { commandeId: number; ligneId: number; children: React.ReactNode }) {
  const [hovering, setHovering] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  // Position the portal popover above the icon — fixed coordinates from
  // the trigger's bounding rect. We compute on hover-in (not on every
  // render) so it stays anchored even if a parent container scrolls.
  useEffect(() => {
    if (!hovering) { setPos(null); return }
    const el = triggerRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    // Open above the icon, horizontally aligned to its left edge so the
    // 280px popover doesn't overflow the right side of narrow cards.
    setPos({ top: r.top - 8, left: r.left })
  }, [hovering])

  const { data, isLoading } = useQuery<PrixBreakdownResponse>({
    queryKey: ['commande-sst-prix-breakdown', commandeId, ligneId],
    queryFn: () => apiFetch(`/commandes-sous-traitant/${commandeId}/lignes/${ligneId}/prix-breakdown`),
    enabled: hovering,
    staleTime: 30_000,
  })

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onMouseEnter={() => setHovering(true)}
        onMouseLeave={() => setHovering(false)}
        onFocus={() => setHovering(true)}
        onBlur={() => setHovering(false)}
        onClick={(e) => e.stopPropagation()}
        className={cn(SOULIGNE_INFO, 'cursor-pointer font-semibold tabular-nums')}
        aria-label="Voir le détail du calcul"
      >
        {children}
      </button>
      {hovering && pos && createPortal(
        <div
          style={{ position: 'fixed', top: pos.top, left: pos.left, transform: 'translateY(-100%)' }}
          className="z-50 w-[300px] rounded-md border bg-popover shadow-lg p-3 text-[11px] text-popover-foreground animate-in fade-in-0 zoom-in-95 pointer-events-none"
          role="tooltip"
        >
          <PrixBreakdownContent data={data} isLoading={isLoading} />
        </div>,
        document.body,
      )}
    </>
  )
}

function PrixBreakdownContent({ data, isLoading }: { data: PrixBreakdownResponse | undefined; isLoading: boolean }) {
  if (isLoading || !data) {
    return <p className="text-muted-foreground">Chargement…</p>
  }
  if (!data.enabled) {
    const reasons: Record<string, string> = {
      'not-ennoblisseur': 'Ligne non-ennoblisseur (saisie manuelle).',
      'no-tariff-data': 'Aucun tarif catalogue pour ce sous-traitant — prix saisi manuellement.',
      'no-weight': 'Aucun rouleau écru affecté.',
    }
    return <p className="text-muted-foreground italic">{reasons[data.reason] ?? 'Calcul indisponible.'}</p>
  }
  const { sst_nom, teinture_nom, traitement_names, breakdown: bd } = data
  const showMatelLine = bd.matel_multiplier !== 1
  return (
    <div className="space-y-2 tabular-nums">
      {/* Header: sst + weight + (matel multiplier when applicable) */}
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-border/60">
        <span className="font-semibold text-foreground">{sst_nom}</span>
        <span className="text-muted-foreground">{fmtNum(bd.xPoids, 1)} kg</span>
      </div>
      {showMatelLine && (
        <div className="flex items-center justify-between text-muted-foreground">
          <span>Multiplicateur Matel</span>
          <span>rendement {fmtNum(bd.rendement, 2)} → ×{fmtNum(bd.matel_multiplier, 2)}</span>
        </div>
      )}
      {/* Base price */}
      {!!bd.base && (
        <div>
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground/80">Base</p>
          {bd.base.kind === 'dye-only' && (
            <div className="flex items-center justify-between mt-0.5">
              <span className="text-foreground">{teinture_nom ?? `Teinture #${bd.base.IDteinture}`}</span>
              <span className="text-foreground font-medium">
                {bd.base.raw_prix === bd.base.applied_prix
                  ? `${fmtNum(bd.base.raw_prix, 2)} €`
                  : `${fmtNum(bd.base.raw_prix, 2)} × ${fmtNum(bd.matel_multiplier, 2)} = ${fmtNum(bd.base.applied_prix, 2)} €`}
              </span>
            </div>
          )}
          {bd.base.kind === 'combination' && (
            <div className="flex items-start justify-between mt-0.5 gap-2">
              <span className="text-foreground">
                Combinaison ({bd.base.covered.map((id) => traitement_names[id] || `#${id}`).join(', ')})
              </span>
              <span className="text-foreground font-medium flex-shrink-0">{fmtNum(bd.base.applied_prix, 2)} €</span>
            </div>
          )}
        </div>
      )}
      {/* Remaining treatments */}
      {bd.treatments.length > 0 && (
        <div>
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground/80">Traitements</p>
          <div className="space-y-0.5 mt-0.5">
            {bd.treatments.map((t) => (
              <div key={t.IDtraitement} className="flex items-center justify-between">
                <span className="text-foreground">
                  {traitement_names[t.IDtraitement] || `#${t.IDtraitement}`}
                  {t.matel_applied && (
                    <span className="ml-1 text-[9px] uppercase tracking-wide text-accent">×Matel</span>
                  )}
                </span>
                <span className="text-foreground font-medium">
                  {t.matel_applied
                    ? `${fmtNum(t.raw_prix, 2)} × ${fmtNum(bd.matel_multiplier, 2)} = ${fmtNum(t.applied_prix, 2)} €`
                    : `${fmtNum(t.applied_prix, 2)} €`}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {/* Unpriced — shouldn't usually happen but worth surfacing for catalog gaps */}
      {bd.unpriced_treatments.length > 0 && (
        <p className="text-[10px] text-amber-700 italic">
          Tarif manquant pour : {bd.unpriced_treatments.map((id) => traitement_names[id] || `#${id}`).join(', ')}
        </p>
      )}
      {/* Total */}
      <div className="flex items-center justify-between pt-1.5 border-t border-border/60">
        <span className="font-semibold text-foreground">Total</span>
        <span className="font-semibold text-foreground">{fmtNum(bd.total, 2)} €/Kg</span>
      </div>
    </div>
  )
}

// ── Pieces drawer (ennoblisseur-only) ──────────────────

function PiecesDrawer({
  commandeId, sousTraitantNom, ligne, commandeSoldee, onClose, onSuccess,
}: {
  commandeId: number
  /** Used in the LinkEcruDialog subtitle so the operator sees which sst's
   *  magasin the listed rolls belong to ("disponibles chez MATEL"). */
  sousTraitantNom: string | null | undefined
  ligne: LigneCommande
  /** True when the parent commande is `est_soldee = 1` (terminée). In
   *  that state the drawer is read-only: we hide the "+ Affecter" and
   *  "+ Réceptionner" trigger buttons so the user can't mutate a closed
   *  commande's pieces. (The detail-header status footer is the only
   *  legitimate path back to en-cours.) */
  commandeSoldee: boolean
  onClose: () => void
  onSuccess: () => void
}) {
  const queryClient = useQueryClient()
  const queryKey = ['commande-sst-pieces', commandeId, ligne.IDligne_commande_sous_traitant] as const

  const { data, isLoading, isError } = useQuery<PiecesPayload>({
    queryKey,
    queryFn: () => apiFetch(`/commandes-sous-traitant/${commandeId}/lignes/${ligne.IDligne_commande_sous_traitant}/pieces`),
  })

  // Patch the commande detail cache so the LineCard re-renders with the
  // freshly-recalculated prix without waiting for a refetch. The parent's
  // `onSuccess()` callback still fires after, which invalidates the detail
  // query — so if the patch ever drifts from server truth, the next
  // refetch corrects it.
  const patchLinePrix = (newPrix: number) => {
    queryClient.setQueryData<CommandeDetail | undefined>(['commande-sst', commandeId], (old) => {
      if (!old) return old
      return {
        ...old,
        lignes: old.lignes.map((l) =>
          l.IDligne_commande_sous_traitant === ligne.IDligne_commande_sous_traitant
            ? { ...l, prix: newPrix }
            : l,
        ),
      }
    })
  }

  const linkEcruMut = useMutation({
    mutationFn: (stockEcruId: number) => apiFetch(
      `/commandes-sous-traitant/${commandeId}/lignes/${ligne.IDligne_commande_sous_traitant}/pieces/ecru/${stockEcruId}`,
      { method: 'PUT' }
    ),
    onSuccess: (payload: PiecesPayload) => {
      queryClient.setQueryData(queryKey, payload)
      patchLinePrix(payload.prix)
      // Affecting an écru piece to a dyeing order sets
      // stock_ecru.IDref_commande_affectation — it leaves the pool Tombé
      // Métier › Stock lists as available.
      invalidateStockCaches(queryClient)
      onSuccess()
    },
  })

  const unlinkEcruMut = useMutation({
    mutationFn: (stockEcruId: number) => apiFetch(
      `/commandes-sous-traitant/${commandeId}/lignes/${ligne.IDligne_commande_sous_traitant}/pieces/ecru/${stockEcruId}`,
      { method: 'DELETE' }
    ),
    onSuccess: (payload: PiecesPayload) => {
      queryClient.setQueryData(queryKey, payload)
      patchLinePrix(payload.prix)
      invalidateStockCaches(queryClient) // the piece returns to the free pool
      onSuccess()
    },
  })

  const editFiniMut = useMutation({
    // The pencil saves the roll's fields (PATCH) then its « Ml non facturés »
    // (their own route, journal and lock once invoiced), each only if changed.
    mutationFn: async ({ stockFiniId, mlNf, ...changes }: { stockFiniId: number } & FiniRollChanges) => {
      let payload: PiecesPayload | null = null
      if (Object.keys(changes).length > 0) {
        payload = await apiFetch<PiecesPayload>(
          `/commandes-sous-traitant/${commandeId}/lignes/${ligne.IDligne_commande_sous_traitant}/pieces/fini/${stockFiniId}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(changes),
          },
        )
      }
      if (mlNf) await saveMlNonFactures(stockFiniId, mlNf.ml, mlNf.motif, 'rouleau')
      return payload
    },
    onSuccess: (payload: PiecesPayload | null, vars) => {
      if (payload) queryClient.setQueryData(queryKey, payload)
      if (vars.mlNf) queryClient.invalidateQueries({ queryKey })
      // « Corriger la réception » can change a roll's lot / poids / métrage.
      invalidateStockCaches(queryClient)
      onSuccess()
    },
  })

  const [editFiniTarget, setEditFiniTarget] = useState<StockFiniLite | null>(null)
  const [showLinkEcruDialog, setShowLinkEcruDialog] = useState(false)
  const [activeTab, setActiveTab] = useState<'affectes' | 'reception'>('reception')
  // Multi-select on linked écru rolls drives the batch-reception dialog.
  // Selection persists across tab switches but resets when the drawer
  // remounts on a different ligne (state lives in PiecesDrawer scope).
  // `lastSelectedEcruIdRef` is the anchor for Shift+click range selection
  // — set on every plain click, kept stable across Shift+clicks (matches
  // the OS file-manager behaviour the user expects).
  const [selectedEcruIds, setSelectedEcruIds] = useState<Set<number>>(new Set())
  const [showBatchReception, setShowBatchReception] = useState(false)
  const lastSelectedEcruIdRef = useRef<number | null>(null)
  // Mirror of the affectés multi-select for the reception tab: rolls « en
  // reprise » received back in batch via the reprise mode of
  // BatchReceptionDialog (lib/reprises.ts on the API). A reprise is OPENED on
  // Qualité › Suivi lots only, for the whole lot (LIVA #1384): the Lot cell
  // links there.
  const [selectedFiniIds, setSelectedFiniIds] = useState<Set<number>>(new Set())
  const [showBatchReprise, setShowBatchReprise] = useState(false)
  const lastSelectedFiniIdRef = useRef<number | null>(null)

  const ecruLinked = useMemo(
    () => (data?.ecruLinked ?? []).slice().sort(byNumeroAsc),
    [data?.ecruLinked],
  )

  const finiRecus = data?.finiReceived
  // Écru already turned into a fini roll — directly (`IDstock_ecru`) or as a
  // component of a grouped roll (LIVA #1149). Never selectable for a new
  // reception: neither by click, nor « Tout sélectionner », nor a Shift range.
  const ecruIdsWithFini = useMemo(
    () => new Set((finiRecus ?? []).flatMap((f) => [Number(f.IDstock_ecru), ...(f.source_ecru_ids ?? [])]).filter((id) => id > 0)),
    [finiRecus],
  )

  const handleEcruClick = useCallback((id: number, shiftKey: boolean) => {
    // §44: the range runs over the SELECTABLE rows only. Until 2026-10-06 it ran
    // over every affected écru: a Shift range 3550/1 → 3550/15 on order 8990
    // swept in 3550/2, received on 21/09, which got received a second time
    // (with the 21/09 BL values) while 3550/16 was left out.
    const ids = ecruLinked.filter((r) => !ecruIdsWithFini.has(r.IDstock_ecru)).map((r) => r.IDstock_ecru)
    const anchor = lastSelectedEcruIdRef.current
    if (shiftKey && anchor !== null && anchor !== id) {
      const a = ids.indexOf(anchor)
      const b = ids.indexOf(id)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        setSelectedEcruIds((prev) => {
          const next = new Set(prev)
          for (let i = lo; i <= hi; i++) next.add(ids[i])
          return next
        })
        return
      }
    }
    // Plain click — toggle this row and become the new anchor.
    setSelectedEcruIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    lastSelectedEcruIdRef.current = id
  }, [ecruLinked, ecruIdsWithFini])
  const ecruAvailable = data?.ecruAvailable ?? []
  const finiReceived = useMemo(
    () => (data?.finiReceived ?? []).slice().sort(byNumeroAsc),
    [data?.finiReceived],
  )

  // The one batch of this tab: rolls « En reprise » are received back. Only
  // they can be ticked (§44: the range runs over the selectable rows).
  const finiEnReprise = (r: StockFiniLite) => Number(r.IDetat_stock_fini) === 2
  const aReceptionner = useMemo(() => finiReceived.filter(finiEnReprise), [finiReceived])

  const handleFiniClick = useCallback((id: number, shiftKey: boolean) => {
    const ids = aReceptionner.map((r) => r.IDstock_fini)
    const anchor = lastSelectedFiniIdRef.current
    if (shiftKey && anchor !== null && anchor !== id) {
      const a = ids.indexOf(anchor)
      const b = ids.indexOf(id)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        setSelectedFiniIds((prev) => {
          const next = new Set(prev)
          for (let i = lo; i <= hi; i++) next.add(ids[i])
          return next
        })
        return
      }
    }
    setSelectedFiniIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    lastSelectedFiniIdRef.current = id
  }, [aReceptionner])
  // Only what is still « en reprise » counts: a roll received back leaves the selection.
  const repriseChoisie = aReceptionner.filter((r) => selectedFiniIds.has(r.IDstock_fini))

  // Roll-up still used by the "Affectés" section header below the tab bar.
  const totalKgAffectes = ecruLinked.reduce((s, r) => s + (Number(r.poids) || 0), 0)
  const totalMlReception = finiReceived.reduce((s, r) => s + (Number(r.metrage) || 0), 0)

  const tabs = [
    { key: 'reception' as const, label: 'Réception', icon: FiniRollIcon },
    { key: 'affectes' as const, label: 'Affectés', icon: TmRollIcon },
  ]

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden bg-zinc-100/80">
      {/* Tab strip — gold-pill active state matches the right DetailSidebar. */}
      <div className="flex-shrink-0 flex items-center border-b bg-zinc-200/50 p-1 gap-1">
        {tabs.map((t) => {
          const Icon = t.icon
          const active = activeTab === t.key
          return (
            <button
              key={t.key}
              type="button"
              data-tricobot-lecture
              onClick={() => setActiveTab(t.key)}
              className={cn(
                'flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer',
                active
                  ? 'bg-accent text-accent-foreground shadow-sm'
                  : 'text-muted-foreground hover:bg-accent/10',
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          )
        })}
        <div className="ml-auto flex items-center gap-1 pr-1">
          {!commandeSoldee && activeTab === 'affectes' && selectedEcruIds.size > 0 && (
            <Button
              variant="gold"
              size="sm"
              className="h-7 px-2.5 text-[11px]"
              onClick={() => setShowBatchReception(true)}
            >
              Réceptionner ({selectedEcruIds.size})
            </Button>
          )}
          {!commandeSoldee && activeTab === 'reception' && repriseChoisie.length > 0 && (
            <Button
              variant="gold"
              size="sm"
              className="h-7 px-2.5 text-[11px]"
              onClick={() => setShowBatchReprise(true)}
              title="Saisir le retour de reprise de ces rouleaux (BL de l’ennoblisseur)"
            >
              <RotateCcw className="h-3 w-3 mr-1" />
              Réceptionner la reprise ({repriseChoisie.length})
            </Button>
          )}
          <Button variant="ghost" size="icon" onClick={onClose} className="h-7 w-7" title="Fermer">
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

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

        {!isLoading && !isError && activeTab === 'affectes' && (() => {
          // Per-écru lock: only the rolls that have a fini linked back
          // via `stock_fini.IDstock_ecru` — or merged into a grouped roll
          // (`source_ecru_ids`, LIVA #1149) — are considered "received".
          // Those rolls hide their unlink button AND can't be selected
          // for a new reception (no duplicate fini per écru). Other
          // linked rolls remain fully interactive.
          const selectableEcrus = ecruLinked.filter((r) => !ecruIdsWithFini.has(r.IDstock_ecru))
          const allSelected = selectableEcrus.length > 0 && selectableEcrus.every((r) => selectedEcruIds.has(r.IDstock_ecru))
          const selectAll = () => setSelectedEcruIds(new Set(selectableEcrus.map((r) => r.IDstock_ecru)))
          const clearSelection = () => setSelectedEcruIds(new Set())
          return (
          <>
            {/* Linked écru rolls */}
            <section>
              <div className="relative flex items-center justify-between mb-1.5">
                <h3 className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold truncate">
                  Tombé métier — affectés ({ecruLinked.length}{ecruLinked.length > 0 ? ` · ${fmtNum(totalKgAffectes, 1)} kg` : ''})
                </h3>
                {!commandeSoldee && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-[11px] text-accent hover:text-accent hover:bg-accent/10"
                    onClick={() => setShowLinkEcruDialog(true)}
                  >
                    <Plus className="h-3 w-3 mr-1" />
                    Affecter
                  </Button>
                )}
              </div>
              {ecruLinked.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">Aucun rouleau affecté.</p>
              ) : (
                // The shared roll table (components/stock/RollTable, same as
                // Clients › Commandes): one line per écru, its notes as hover icons.
                <RollTable
                  rolls={ecruLinked.map((r) => ({ ...r, id: r.IDstock_ecru }))}
                  kind="ecru"
                  selection={commandeSoldee ? undefined : {
                    selected: selectedEcruIds,
                    onToggle: handleEcruClick,
                    blockedReason: (r) => (ecruIdsWithFini.has(r.id) ? 'Déjà réceptionné' : undefined),
                    allTitle: 'Tout sélectionner pour réceptionner',
                    onToggleAll: allSelected ? clearSelection : selectAll,
                  }}
                  numeroExtra={(r) => (
                    <>
                      <HorsRefBadge fils={r.hors_ref} />
                    </>
                  )}
                  // Where the écru stands on this line, at the far right like the
                  // finis' état: received (it came back dyed) or nothing yet.
                  etat={(r) => (ecruIdsWithFini.has(r.id) ? <EtatPill libelle="Reçu" /> : null)}
                  columns={[
                    { key: 'entre', header: 'Entré le', cell: (r) => (r.date_saisie ? formatHfsqlDate(r.date_saisie) : '') },
                    {
                      // Who the piece is promised to; a reservation is managed on the
                      // client order (no release from here since 2026-11-04: none left
                      // that misfits in prod, the routes refuse new ones, #1261). The
                      // badge still turns red if one ever reappears.
                      key: 'client', header: 'Client', cell: (r) => {
                        const received = ecruIdsWithFini.has(r.id)
                        return (
                          <ClientReservationBadge
                            clientNom={r.client_nom}
                            commandeNumero={r.commande_numero}
                            misfit={!received && !!r.reservation_hors_teinture}
                          />
                        )
                      },
                    },
                  ]}
                  notes={(r) => (
                    <>
                      <RollObservationsIcon text={r.observations} />
                      <RollDefautsIcon secondChoix={Number(r.second_choix) > 0} text={texteDefauts(r.defects)} />
                    </>
                  )}
                  action={(r) => (commandeSoldee || ecruIdsWithFini.has(r.id) ? null : (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-destructive hover:text-destructive flex-shrink-0"
                      onClick={(e) => { e.stopPropagation(); unlinkEcruMut.mutate(r.id) }}
                      disabled={unlinkEcruMut.isPending && unlinkEcruMut.variables === r.id}
                      title="Retirer ce rouleau de l'affectation"
                    >
                      {unlinkEcruMut.isPending && unlinkEcruMut.variables === r.id
                        ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Unlink className="h-3.5 w-3.5" />}
                    </Button>
                  ))}
                />
              )}
            </section>
            {showLinkEcruDialog && (
              <LinkEcruDialog
                available={ecruAvailable}
                sousTraitantNom={sousTraitantNom}
                onBulkLink={async (ids) => {
                  for (const id of ids) {
                    await linkEcruMut.mutateAsync(id)
                  }
                }}
                onClose={() => setShowLinkEcruDialog(false)}
              />
            )}
          </>
          )
        })()}

        {!isLoading && !isError && activeTab === 'reception' && (() => {
          const recusLe = [...new Set(finiReceived.map((r) => r.date_saisie).filter((d): d is string => !!d))]
          return (
          <>
            {/* Réceptions finis */}
            <section>
              <div className="flex items-center justify-between mb-1.5">
                <h3 className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">
                  Rouleaux finis reçus ({finiReceived.length}{finiReceived.length > 0 ? ` · ${fmtNum(totalMlReception, 1)} Ml` : ''})
                  {recusLe.length === 1 && <span className="normal-case tracking-normal font-normal"> · reçus le {formatHfsqlDate(recusLe[0])}</span>}
                </h3>
                {!commandeSoldee && finiReceived.length === 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-[11px] text-muted-foreground hover:bg-accent/10"
                    onClick={() => setActiveTab('affectes')}
                  >
                    Sélectionner dans Affectés →
                  </Button>
                )}
              </div>
              {finiReceived.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">Aucun rouleau reçu pour le moment.</p>
              ) : (
                // The shared roll table; défaut and observations as the usual hover icons.
                <RollTable
                  rolls={finiReceived.map((r) => ({ ...r, id: r.IDstock_fini }))}
                  kind="fini"
                  // Ticks only while a reprise is to receive back, and only on its rolls.
                  selection={commandeSoldee || aReceptionner.length === 0 ? undefined : {
                    selected: selectedFiniIds,
                    onToggle: handleFiniClick,
                    blockedReason: (r) => (finiEnReprise(r) ? undefined : ''),
                    allTitle: 'Tout sélectionner pour réceptionner la reprise',
                    onToggleAll: () => {
                      const tous = repriseChoisie.length === aReceptionner.length
                      setSelectedFiniIds(tous ? new Set() : new Set(aReceptionner.map((r) => r.IDstock_fini)))
                      lastSelectedFiniIdRef.current = tous ? null : (aReceptionner.at(-1)?.IDstock_fini ?? null)
                    },
                  }}
                  // The lot's gestures (reprise, validation) are on its sheet.
                  lotCell={(r) => (r.lot && (r.idsuivilot ?? 0) > 0 ? (
                    <Link
                      to={`/qualite/suivi-lots?lot=${r.idsuivilot}&statut=tous`}
                      onClick={(e) => e.stopPropagation()}
                      className="text-accent hover:underline"
                      title="Ouvrir le lot dans Qualité › Suivi lots"
                    >
                      {r.lot}
                    </Link>
                  ) : (r.lot || '—'))}
                  numeroExtra={(r) => (
                    <>
                      <RepriseBadge nombre={r.reprises} enReprise={Number(r.IDetat_stock_fini) === 2} />
                      <HorsRefBadge fils={r.hors_ref} />
                      {(r.source_numeros?.length ?? 0) > 1 && (
                        <span title={`Fusion de ${r.source_numeros!.length} pièces : ${r.source_numeros!.join(' · ')}`} className="inline-flex flex-shrink-0">
                          <Merge className="h-3 w-3 text-accent" />
                        </span>
                      )}
                    </>
                  )}
                  columns={[
                    // A date that varies on this line (several lots) is a column; one date is said by the title.
                    ...(recusLe.length > 1 ? [{ key: 'recu', header: 'Reçu le', cell: (r: StockFiniLite) => (r.date_saisie ? formatHfsqlDate(r.date_saisie) : '') }] : []),
                    { key: 'client', header: 'Client', cell: (r: StockFiniLite) => <ClientReservationBadge clientNom={r.client_nom} commandeNumero={r.commande_numero} /> },
                  ]}
                  etat={(r) => <EtatPill libelle={ETAT_FINI_META[Number(r.IDetat_stock_fini) || 0]?.label ?? null} />}
                  notes={(r) => {
                    const nf = Number(r.ml_non_factures) || 0
                    return (
                      <>
                        {nf > 0 && (
                          <span title={`${fmtNum(nf, 1)} Ml non facturés${r.ml_non_factures_motif ? ` (${r.ml_non_factures_motif})` : ''}`}
                            className="h-6 w-6 rounded-md flex items-center justify-center flex-shrink-0 border border-amber-300 bg-amber-50 text-amber-600">
                            <BadgeEuro className="h-3.5 w-3.5" />
                          </span>
                        )}
                        <RollObservationsIcon sources={observationsFini(r)} />
                        <RollDefautsIcon secondChoix={Number(r.second_choix) > 0} sources={defautsFini(r)} />
                      </>
                    )
                  }}
                  action={(r) => (commandeSoldee ? null : (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-muted-foreground hover:text-accent flex-shrink-0"
                      onClick={(e) => { e.stopPropagation(); setEditFiniTarget(r) }}
                      title="Modifier les observations / corriger la réception"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                  ))}
                />
              )}
            </section>
          </>
          )
        })()}
      </div>

      {editFiniTarget && (
        <EditFiniRollDialog
          roll={editFiniTarget}
          isPending={editFiniMut.isPending}
          onCancel={() => { setEditFiniTarget(null); editFiniMut.reset() }}
          error={mutationMessage(editFiniMut.error)}
          onSave={(changes) => {
            editFiniMut.mutate(
              { stockFiniId: editFiniTarget.IDstock_fini, ...changes },
              { onSuccess: () => setEditFiniTarget(null) },
            )
          }}
        />
      )}
      {showBatchReception && (
        <BatchReceptionDialog
          commandeId={commandeId}
          ligne={ligne}
          fusionEnabled={data?.fusion_disponible === true}
          ecruRolls={ecruLinked.filter((r) => selectedEcruIds.has(r.IDstock_ecru))}
          onClose={() => setShowBatchReception(false)}
          onSuccess={(payload) => {
            queryClient.setQueryData(queryKey, payload)
            // Réception CREATES stock_fini rows — Finis › Stock has never seen
            // these rolls, so its cached list cannot contain them.
            invalidateStockCaches(queryClient)
            onSuccess()
            setShowBatchReception(false)
            setSelectedEcruIds(new Set())
            setActiveTab('reception')
          }}
        />
      )}
      {showBatchReprise && (
        <BatchReceptionDialog
          mode="reprise"
          commandeId={commandeId}
          ligne={ligne}
          finiRolls={repriseChoisie}
          numerosExistants={finiReceived.map((r) => r.numero ?? '')}
          onClose={() => setShowBatchReprise(false)}
          onSuccess={(payload) => {
            queryClient.setQueryData(queryKey, payload)
            invalidateStockCaches(queryClient) // a reprise sends rolls back out
            onSuccess()
            setShowBatchReprise(false)
            setSelectedFiniIds(new Set())
            lastSelectedFiniIdRef.current = null
          }}
        />
      )}
    </div>
  )
}

// Tricoteur drawer (line.type === 1). Three tabs:
//   • Réservations — who the line knits for: the client lines holding a
//     share of it, what each already received, what goes to stock.
//   • Réception — stock_ecru rolls produced for this line. "+ Créer rouleau"
//     button opens the TricoteurReceptionDialog.
//   • Stock fil — every stock_fil row whose (IDref_fil, IDcolori_fil)
//     appears in composition_ecru for the line's IDref_ecru + IDcolori_ecru.
//     Multi-select to drive Affecter / Finir le lot X / Désaffecter.
function TricoteurDrawer({
  commandeId, ligne, commandeSoldee, onClose,
}: {
  commandeId: number
  ligne: LigneCommande
  /** True when the parent commande is `est_soldee = 1` (terminée). In
   *  that state the drawer is read-only: no lot selection, no Affecter /
   *  Finir / Désaffecter buttons, no "+ Créer rouleau" affordance. Matches
   *  the ennoblisseur PiecesDrawer's `commandeSoldee` semantics. */
  commandeSoldee: boolean
  onClose: () => void
}) {
  const queryKey = ['commande-sst-pieces-fil', commandeId, ligne.IDligne_commande_sous_traitant] as const
  const queryClient = useQueryClient()

  const { data, isLoading, isError } = useQuery<TricoteurPiecesPayload>({
    queryKey,
    queryFn: () => apiFetch(`/commandes-sous-traitant/${commandeId}/lignes/${ligne.IDligne_commande_sous_traitant}/pieces-fil`),
  })

  const [activeTab, setActiveTab] = useState<'reservations' | 'reception' | 'stock-fil'>('reservations')
  const [selectedLotIds, setSelectedLotIds] = useState<Set<number>>(new Set())
  const [planError, setPlanError] = useState<string | null>(null)
  const [showDesaffecterConfirm, setShowDesaffecterConfirm] = useState(false)
  const [showReceptionDialog, setShowReceptionDialog] = useState(false)

  const ecruProduced = data?.ecruProduced ?? []
  const stockFil = data?.stockFil ?? []
  const affectations = data?.affectations ?? []
  const targetQtyKg = data?.targetQtyKg ?? 0
  const compositionPairs = data?.compositionPairs ?? []
  const totalKgReception = ecruProduced.reduce((s, r) => s + (Number(r.poids) || 0), 0)
  const totalKgStock = stockFil.reduce((s, r) => s + (Number(r.stock) || 0), 0)
  const hasAffectations = affectations.length > 0
  // The knitter brings its yarn (Chamatex, LIVA #1411): rolls are received without our yarn, and
  // once one is, our yarn has no place on the line.
  const filDuTricoteur = !!data?.reception?.filDuTricoteur
  const filTricoteurRecu = filDuTricoteur && ecruProduced.length > 0

  // Plain click toggles the lot and becomes the anchor; Shift+click applies the
  // range from the anchor, in the table's order (mps_designer §44).
  const lastSelectedLotIdRef = useRef<number | null>(null)
  const toggleLot = useCallback((id: number, shiftKey: boolean) => {
    setPlanError(null)
    const ids = stockFil.map((r) => r.IDstock_fil)
    const anchor = lastSelectedLotIdRef.current
    if (shiftKey && anchor !== null && anchor !== id) {
      const a = ids.indexOf(anchor)
      const b = ids.indexOf(id)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        setSelectedLotIds((prev) => {
          const next = new Set(prev)
          const deselect = prev.has(id)
          for (let i = lo; i <= hi; i++) {
            if (deselect) next.delete(ids[i]); else next.add(ids[i])
          }
          return next
        })
        return
      }
    }
    setSelectedLotIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
    lastSelectedLotIdRef.current = id
  }, [stockFil])

  // Coverage — every required composition pair must have at least one
  // selected lot in the same (IDref_fil, IDcolori_fil) bucket. Without
  // full coverage we hide the Affecter / Finir buttons entirely (per
  // legacy UX). `missingPairs` drives the hint banner.
  const { coveredAll, missingPairs, limitingLotLabel } = useMemo(() => {
    if (compositionPairs.length === 0) {
      return { coveredAll: false, missingPairs: [] as TricoteurCompositionPair[], limitingLotLabel: null as string | null }
    }
    const selected = stockFil.filter((r) => selectedLotIds.has(r.IDstock_fil))
    const bucketKey = (rf: number, cf: number) => `${rf}:${cf}`
    const lotsByBucket = new Map<string, StockFilLite[]>()
    for (const l of selected) {
      const k = bucketKey(l.IDref_fil, l.IDcolori_fil ?? 0)
      const arr = lotsByBucket.get(k) ?? []
      arr.push(l)
      lotsByBucket.set(k, arr)
    }
    const missing: TricoteurCompositionPair[] = []
    for (const p of compositionPairs) {
      const k = bucketKey(p.IDref_fil, p.IDcolori_fil)
      if ((lotsByBucket.get(k) ?? []).length === 0) missing.push(p)
    }
    const covered = missing.length === 0

    // Limiting lot — match the server algorithm exactly: producible =
    // stock_sum_in_bucket / (pourcentage / 100); pick the smallest, then
    // the oldest lot in that bucket by date_entree.
    let label: string | null = null
    if (covered) {
      let smallestProducible = Infinity
      let smallestBucketLots: StockFilLite[] = []
      for (const p of compositionPairs) {
        const k = bucketKey(p.IDref_fil, p.IDcolori_fil)
        const bucket = lotsByBucket.get(k) ?? []
        const sum = bucket.reduce((s, l) => s + (Number(l.stock) || 0), 0)
        const pct = p.pourcentage / 100
        if (pct <= 0) continue
        const producible = sum / pct
        if (producible < smallestProducible) {
          smallestProducible = producible
          smallestBucketLots = bucket
        }
      }
      smallestBucketLots.sort((a, b) => (a.date_entree || '').localeCompare(b.date_entree || ''))
      label = smallestBucketLots[0]?.lot ?? null
    }
    return { coveredAll: covered, missingPairs: missing, limitingLotLabel: label }
  }, [selectedLotIds, stockFil, compositionPairs])

  const affecterMut = useMutation({
    mutationFn: (mode: 'standard' | 'finir') => apiFetch(
      `/commandes-sous-traitant/${commandeId}/lignes/${ligne.IDligne_commande_sous_traitant}/affecter`,
      {
        method: 'POST',
        body: JSON.stringify({ stockFilIds: Array.from(selectedLotIds), mode }),
      },
    ),
    onSuccess: (resp: any) => {
      setSelectedLotIds(new Set())
      lastSelectedLotIdRef.current = null
      setPlanError(null)
      if (resp?.payload) queryClient.setQueryData(queryKey, resp.payload)
      // Refresh the parent detail too (line qty may have changed in 'finir' mode).
      queryClient.invalidateQueries({ queryKey: ['commande-sst', commandeId] })
      // Affecting yarn lots writes stock_fil.IDref_fil_commande / consumption.
      invalidateStockCaches(queryClient)
    },
    onError: (err: any) => {
      // Server responses: { error: 'plan_invalid', messages: [...] } or
      // { error: 'affectations_exist', message: '...' }.
      const body = (err && typeof err === 'object' && 'body' in err) ? (err as any).body : null
      if (body?.messages?.length) setPlanError(body.messages.join(' '))
      else if (body?.message) setPlanError(body.message)
      else setPlanError('Erreur lors de l\'affectation.')
    },
  })

  const desaffecterMut = useMutation({
    mutationFn: () => apiFetch(
      `/commandes-sous-traitant/${commandeId}/lignes/${ligne.IDligne_commande_sous_traitant}/affectations`,
      { method: 'DELETE' },
    ),
    onSuccess: (resp: any) => {
      setSelectedLotIds(new Set())
      lastSelectedLotIdRef.current = null
      setPlanError(null)
      setShowDesaffecterConfirm(false)
      if (resp?.payload) queryClient.setQueryData(queryKey, resp.payload)
      invalidateStockCaches(queryClient) // the yarn lots go back to free stock
    },
    onError: (err: any) => {
      const body = (err && typeof err === 'object' && 'body' in err) ? (err as any).body : null
      setPlanError(body?.message ?? 'Erreur lors de la désaffectation.')
      setShowDesaffecterConfirm(false)
    },
  })

  const tabs = [
    { key: 'reservations' as const, label: 'Réservations', icon: Users },
    { key: 'reception' as const, label: 'Réception', icon: TmRollIcon },
    { key: 'stock-fil' as const, label: 'Stock fil', icon: BobineIcon },
  ]

  // Every write affordance is gated on `!commandeSoldee` — a terminée
  // commande is read-only (the backend also refuses writes via
  // refuseIfTerminee, but hiding the buttons keeps the UI honest).
  const canAffect = !commandeSoldee && !hasAffectations && !filTricoteurRecu && coveredAll && targetQtyKg > 0
  const canFinir = !commandeSoldee && !hasAffectations && !filTricoteurRecu && coveredAll && limitingLotLabel != null

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden bg-zinc-100/80">
      {/* Tab strip — gold-pill active state matches PiecesDrawer. */}
      <div className="flex-shrink-0 flex items-center border-b bg-zinc-200/50 p-1 gap-1">
        {tabs.map((t) => {
          const Icon = t.icon
          const active = activeTab === t.key
          return (
            <button
              key={t.key}
              type="button"
              data-tricobot-lecture
              onClick={() => setActiveTab(t.key)}
              className={cn(
                'flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer',
                active
                  ? 'bg-accent text-accent-foreground shadow-sm'
                  : 'text-muted-foreground hover:bg-accent/10',
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t.label}</span>
            </button>
          )
        })}
        <div className="ml-auto flex items-center gap-1 pr-1">
          {activeTab === 'reception' && (hasAffectations || filDuTricoteur) && !commandeSoldee && (
            <Button
              variant="gold"
              size="sm"
              className="h-7 px-2.5 text-[11px]"
              onClick={() => setShowReceptionDialog(true)}
            >
              <Plus className="h-3.5 w-3.5 mr-1" />
              Créer rouleau
            </Button>
          )}
          {activeTab === 'stock-fil' && canAffect && (
            <Button
              variant="gold"
              size="sm"
              className="h-7 px-2.5 text-[11px]"
              disabled={affecterMut.isPending}
              onClick={() => affecterMut.mutate('standard')}
            >
              Affecter ({fmtNum(targetQtyKg, 1)} kg)
            </Button>
          )}
          {activeTab === 'stock-fil' && canFinir && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-[11px]"
              disabled={affecterMut.isPending}
              onClick={() => affecterMut.mutate('finir')}
              title="Calcule la quantité maximum produisible en consommant entièrement le lot le plus limitant des lots sélectionnés."
            >
              Finir le lot {limitingLotLabel}
            </Button>
          )}
          {activeTab === 'stock-fil' && hasAffectations && !commandeSoldee && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2.5 text-[11px] text-destructive hover:text-destructive hover:bg-destructive/10"
              disabled={desaffecterMut.isPending}
              onClick={() => setShowDesaffecterConfirm(true)}
            >
              <Unlink className="h-3.5 w-3.5 mr-1" />
              Désaffecter
            </Button>
          )}
          <Button variant="ghost" size="icon" onClick={onClose} className="h-7 w-7" title="Fermer">
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2 scrollbar-transparent">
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

        {planError && (
          <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            {planError}
          </div>
        )}

        {!isLoading && !isError && activeTab === 'reservations' && (
          <ReservationsTricotage lecture={data?.lecture ?? null} />
        )}

        {!isLoading && !isError && activeTab === 'reception' && (
          <>
            <div className="flex items-center justify-between mb-1.5">
              <h3 className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">
                {ecruProduced.length === 0
                  ? 'Aucune réception'
                  : `${ecruProduced.length} rouleau${ecruProduced.length > 1 ? 'x' : ''} · ${fmtNum(totalKgReception, 1)} kg`}
              </h3>
            </div>
            {ecruProduced.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
                <TmRollIcon className="h-12 w-12 mb-2 opacity-40" />
                <p className="text-sm">Aucune réception pour cette ligne</p>
              </div>
            ) : (
              // The shared roll table (components/stock/RollTable), as in the
              // ennoblisseur drawer: one line per écru, its notes as hover icons.
              <RollTable
                rolls={ecruProduced.map((r) => ({ ...r, id: r.IDstock_ecru }))}
                kind="ecru"
                numeroExtra={(r) => <HorsRefBadge fils={r.hors_ref} />}
                columns={[
                  { key: 'entre', header: 'Entré le', cell: (r) => (r.date_saisie ? formatHfsqlDate(r.date_saisie) : '') },
                  {
                    key: 'client',
                    header: 'Client',
                    cell: (r) => <ClientReservationBadge clientNom={r.client_nom} commandeNumero={r.commande_numero} />,
                  },
                ]}
                notes={(r) => (
                  <>
                    <RollObservationsIcon text={r.observations} />
                    <RollDefautsIcon secondChoix={Number(r.second_choix) > 0} text={texteDefauts(r.defects)} />
                  </>
                )}
              />
            )}
          </>
        )}

        {!isLoading && !isError && activeTab === 'stock-fil' && (
          <>
            {!!data?.coloris_manquant && (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-900 flex items-start gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 text-amber-600 flex-shrink-0 mt-px" />
                <span>
                  Cette ligne n'a pas de coloris : la composition à couvrir en dépend.
                  Modifiez la ligne pour choisir le coloris avant d'affecter du fil.
                </span>
              </div>
            )}
            {!commandeSoldee && !hasAffectations && compositionPairs.length > 0 && missingPairs.length > 0 && (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-900">
                <p className="font-medium mb-1">Composition à couvrir :</p>
                <ul className="space-y-0.5">
                  {compositionPairs.map((p) => {
                    const stillMissing = missingPairs.some(
                      (m) => m.IDref_fil === p.IDref_fil && m.IDcolori_fil === p.IDcolori_fil,
                    )
                    const label = `${p.ref_fil_reference ?? `#${p.IDref_fil}`}${p.colori_reference ? ` · ${p.colori_reference}` : ''} (${p.pourcentage}%)`
                    return (
                      <li key={`${p.IDref_fil}:${p.IDcolori_fil}`} className="flex items-center gap-1.5">
                        {stillMissing ? (
                          <AlertCircle className="h-3 w-3 text-amber-600 flex-shrink-0" />
                        ) : (
                          <Check className="h-3 w-3 text-green-600 flex-shrink-0" />
                        )}
                        <span className={cn(stillMissing ? 'text-amber-900' : 'text-green-700 line-through')}>{label}</span>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
            <div className="flex items-center justify-between mb-1.5">
              <h3 className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">
                {stockFil.length === 0
                  ? 'Aucun stock pour cette référence'
                  : `${stockFil.length} bobine${stockFil.length > 1 ? 's' : ''} · ${fmtNum(totalKgStock, 1)} kg`}
              </h3>
              {hasAffectations && (
                <span className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold"
                  title="Le fil que la commande doit encore tirer de ses lots : ce qui reste à tricoter × la part du fil ÷ (1 − freinte)">
                  Reste à tricoter · {fmtNum(stockFil.reduce((s, r) => s + (Number(r.besoin_kg) || 0), 0), 1)} kg de fil
                </span>
              )}
            </div>
            {stockFil.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
                <BobineIcon className="h-12 w-12 mb-2 opacity-40" />
                <p className="text-sm">Aucun stock disponible</p>
              </div>
            ) : (
              <StockFilTable
                rows={stockFil}
                selectable={!commandeSoldee && !hasAffectations}
                selected={selectedLotIds}
                onToggle={toggleLot}
              />
            )}
          </>
        )}
      </div>

      <ConfirmDialog
        open={showDesaffecterConfirm}
        title="Désaffecter les lots"
        description="Cette action retire toutes les affectations de fil pour cette ligne. Elle est sans effet sur les rouleaux déjà produits."
        confirmLabel="Désaffecter"
        isPending={desaffecterMut.isPending}
        onCancel={() => setShowDesaffecterConfirm(false)}
        onConfirm={() => desaffecterMut.mutate()}
      />

      {showReceptionDialog && (
        <TricoteurReceptionDialog
          commandeId={commandeId}
          ligneId={ligne.IDligne_commande_sous_traitant}
          lieux={data?.reception?.lieux ?? []}
          lieuDefaut={data?.reception?.lieuDefaut ?? 0}
          avecLieu={!!data?.reception?.lieuDemande}
          onClose={() => setShowReceptionDialog(false)}
          onSuccess={(payload) => {
            queryClient.setQueryData(queryKey, payload)
            // The line card's « Affecté » kg is the same tally (#1138) —
            // refresh the parent detail so it moves with the drawer.
            queryClient.invalidateQueries({ queryKey: ['commande-sst', commandeId] })
            // Tricoteur réception CREATES stock_ecru rows (tombés de métier).
            invalidateStockCaches(queryClient)
            setShowReceptionDialog(false)
            setActiveTab('reception')
          }}
        />
      )}
    </div>
  )
}

// The yarn lots of a knitting line as a table — same look as the shared roll
// table of the Réception tab (components/stock/RollTable): light-navy header,
// one line per lot, nothing truncated (scrolls sideways). Beside each lot's
// stock, what the line still needs of it (« Reste à tricoter ») — never the kg
// planned the day the yarn was affected, which no longer says anything once
// the knitting has started (order 9147: 2 752 kg « affectés » on a lot of
// 1 690 kg). No supplier lot number nor emplacement here (Vincent
// 2026-11-13): they are read on Fils › Stock.
function StockFilTable({
  rows, selectable, selected, onToggle,
}: {
  rows: StockFilLite[]
  /** When true, a row toggles selection on click and a tick leads it. False
   *  when affectations already exist (the buttons switch to Désaffecter;
   *  selection becomes irrelevant) or the order is closed. */
  selectable: boolean
  selected: Set<number>
  /** shiftKey: the caller's §44 range handler. */
  onToggle: (id: number, shiftKey: boolean) => void
}) {
  const avecBesoin = rows.some((r) => (Number(r.affecte_kg) || 0) > 0)
  const th = 'px-2.5 py-2 font-semibold whitespace-nowrap'
  const td = 'px-2.5 py-1.5 whitespace-nowrap'
  return (
    <div className="rounded-lg border border-border/60 bg-card shadow-sm overflow-x-auto scrollbar-transparent">
      <table className="w-full text-xs">
        <thead className="bg-primary/10 border-b border-primary/10">
          <tr className="text-[10px] uppercase tracking-wide text-primary/80">
            {selectable && <th className="px-2.5 py-2 w-10" />}
            <th className={cn(th, 'text-left')}>Fil</th>
            <th className={cn(th, 'text-left')}>Lot</th>
            <th className={cn(th, 'text-right')}>Stock</th>
            {avecBesoin && (
              <th className={cn(th, 'text-right')} title="Le fil que la commande doit encore tirer de ce lot">Reste à tricoter</th>
            )}
            <th className={cn(th, 'pl-5 text-left')}>Fournisseur</th>
            <th className={cn(th, 'text-left')}>Magasin</th>
            <th className={cn(th, 'text-left')}>Entré le</th>
            <th className="px-2.5 py-2 w-full" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const coche = selectable && selected.has(row.IDstock_fil)
            const alimente = (Number(row.affecte_kg) || 0) > 0
            const besoinKg = Number(row.besoin_kg) || 0
            return (
              <tr
                key={row.IDstock_fil}
                onClick={selectable ? (e) => onToggle(row.IDstock_fil, e.shiftKey) : undefined}
                className={cn(
                  'border-b border-border/40 last:border-0',
                  selectable && 'cursor-pointer select-none',
                  coche ? 'bg-accent/10' : selectable && 'hover:bg-accent/5',
                )}
              >
                {selectable && (
                  <td className="px-2.5 py-1.5 text-center">
                    <CaseACocher etat={coche ? 'oui' : 'non'} />
                  </td>
                )}
                <td className={td}>
                  <span className="flex items-center gap-2 font-medium">
                    <BobineIcon className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                    <span>
                      {row.ref_fil_reference || `Ref #${row.IDref_fil}`}
                      {row.colori_reference ? ` - ${row.colori_reference}` : ''}
                    </span>
                  </span>
                </td>
                <td className={cn(td, 'tabular-nums')}>{row.lot || '—'}</td>
                <td className={cn(td, 'text-right tabular-nums')}>
                  {Number(row.stock) > 0 ? `${fmtNum(Number(row.stock), 1)} kg` : '—'}
                </td>
                {avecBesoin && (
                  <td className={cn(td, 'text-right tabular-nums font-medium')}>
                    {alimente ? `${fmtNum(besoinKg, 1)} kg` : ''}
                  </td>
                )}
                <td className={cn(td, 'pl-5 text-muted-foreground')}>{row.fournisseur_nom || '—'}</td>
                <td className={cn(td, 'text-muted-foreground')}>{row.magasin_nom || '—'}</td>
                <td className={cn(td, 'text-muted-foreground tabular-nums')}>
                  {row.date_entree ? formatHfsqlDate(row.date_entree) : '—'}
                </td>
                <td className={td} />
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

// Reception dialog for tricoteur lines — creates stock_ecru rolls one at
// a time. Modeled on the ennoblisseur BatchReceptionDialog: gold-gradient
// header + accent-edge editor card + zinc-tinted bottom list + zinc-tinted
// footer (see mps_designer §18 + §32 for the shared shapes). Differences
// vs the ennoblisseur dialog:
//   - Rolls are CREATED from scratch (vs ennoblisseur transforming pre-
//     selected écru rolls). Starts with 1 empty draft; user clicks
//     "Ajouter un rouleau" to extend.
//   - No metrage (tricoteur deliveries are weight-based).
//   - No "défaut ennoblisseur" textarea — only one observations field
//     plus a second_choix flag.
//   - No Tricobot autofill, no "reprise" mode.
function TricoteurReceptionDialog({
  commandeId, ligneId, lieux, lieuDefaut, avecLieu, onClose, onSuccess,
}: {
  commandeId: number
  ligneId: number
  /** where a roll can land (Malterre, the dyers) and where it lands by default (LIVA #1411) */
  lieux: Array<{ id: number; nom: string }>
  lieuDefaut: number
  /** an external knitter: the place is asked (TRM's rolls always reach the factory) */
  avecLieu: boolean
  onClose: () => void
  onSuccess: (payload: TricoteurPiecesPayload) => void
}) {
  interface RollDraft {
    numero: string
    lot: string
    poids: string  // kept as string for the controlled input; parsed on save
    observations: string
    second_choix: boolean
  }
  const blank = (): RollDraft => ({ numero: '', lot: '', poids: '', observations: '', second_choix: false })
  const [rolls, setRolls] = useState<RollDraft[]>(() => [blank()])
  const [currentIdx, setCurrentIdx] = useState(0)
  const [visitedKeys, setVisitedKeys] = useState<Set<number>>(() => new Set([0]))
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [doneCount, setDoneCount] = useState(0)
  const [lieu, setLieu] = useState(lieuDefaut)

  const current = rolls[currentIdx] ?? blank()
  const canPrev = currentIdx > 0
  const canNext = currentIdx < rolls.length - 1
  const canSubmit = rolls.length > 0 && !submitting

  const updateCurrent = (patch: Partial<RollDraft>) => {
    setRolls((prev) => prev.map((r, i) => (i === currentIdx ? { ...r, ...patch } : r)))
  }

  // Sticky-lot carryover on navigation: if destination has empty lot AND
  // current has one, inherit. Matches the ennoblisseur dialog's behaviour.
  const goTo = (next: number) => {
    if (next < 0 || next >= rolls.length) return
    setRolls((prev) => {
      const dest = prev[next]
      const src = prev[currentIdx]
      if (dest && src && dest.lot.trim() === '' && src.lot.trim() !== '') {
        return prev.map((r, i) => (i === next ? { ...r, lot: src.lot } : r))
      }
      return prev
    })
    setVisitedKeys((prev) => {
      if (prev.has(next)) return prev
      const nextSet = new Set(prev); nextSet.add(next); return nextSet
    })
    setCurrentIdx(next)
  }

  const addRoll = () => {
    setRolls((prev) => {
      const lastLot = prev[currentIdx]?.lot ?? ''
      return [...prev, { ...blank(), lot: lastLot }]
    })
    setCurrentIdx(rolls.length)
    setVisitedKeys((prev) => { const n = new Set(prev); n.add(rolls.length); return n })
  }

  const removeRoll = (idx: number) => {
    if (rolls.length === 1) return
    setRolls((prev) => prev.filter((_, i) => i !== idx))
    setCurrentIdx((prev) => Math.max(0, Math.min(prev, rolls.length - 2)))
  }

  const validateRoll = (r: RollDraft): string | null => {
    if (r.numero.trim().length === 0) return 'Le numéro est obligatoire.'
    const poids = Number(r.poids.replace(',', '.'))
    if (!isFinite(poids) || poids <= 0) return 'Le poids doit être supérieur à 0.'
    return null
  }

  const handleSubmit = async () => {
    setError(null)
    setSubmitting(true)
    setDoneCount(0)
    // Validate first; jump to the first invalid roll on failure.
    for (let i = 0; i < rolls.length; i++) {
      const err = validateRoll(rolls[i])
      if (err) {
        setCurrentIdx(i)
        setError(`Rouleau ${i + 1} : ${err}`)
        setSubmitting(false)
        return
      }
    }
    // The same number twice in one reception is a typing slip (LIVA #1421).
    const vus = new Map<string, number>()
    for (let i = 0; i < rolls.length; i++) {
      const numero = rolls[i].numero.trim()
      const premier = vus.get(numero)
      if (premier !== undefined) {
        setCurrentIdx(i)
        setError(`Rouleau ${i + 1} : le numéro ${numero} est déjà saisi au rouleau ${premier + 1}.`)
        setSubmitting(false)
        return
      }
      vus.set(numero, i)
    }
    let lastPayload: TricoteurPiecesPayload | null = null
    for (let i = 0; i < rolls.length; i++) {
      const r = rolls[i]
      try {
        const resp = await apiFetch<{ ok: boolean; payload: TricoteurPiecesPayload }>(
          `/commandes-sous-traitant/${commandeId}/lignes/${ligneId}/pieces-fil/rolls`,
          {
            method: 'POST',
            body: JSON.stringify({
              numero: r.numero.trim(),
              lot: r.lot.trim() || undefined,
              poids: Number(r.poids.replace(',', '.')),
              observations: r.observations.trim() || undefined,
              second_choix: r.second_choix ? 1 : 0,
              ...(avecLieu ? { IDmagasin: lieu } : {}),
            }),
          },
        )
        if (resp?.payload) lastPayload = resp.payload
        setDoneCount((n) => n + 1)
      } catch (err: any) {
        const body = (err && typeof err === 'object' && 'body' in err) ? (err as any).body : null
        const message = body?.message ?? body?.error ?? (err instanceof Error ? err.message : 'erreur serveur')
        // The rolls before it are created: keep only the ones left, so « Créer » again does not
        // send them a second time (LIVA #1421).
        if (i > 0) {
          setRolls(rolls.slice(i))
          setCurrentIdx(0)
          setVisitedKeys(new Set([0]))
          setError(`${i} rouleau${i > 1 ? 'x' : ''} créé${i > 1 ? 's' : ''}. Rouleau ${r.numero.trim()} : ${message}`)
        } else {
          setError(`Rouleau ${i + 1} : ${message}`)
        }
        setSubmitting(false)
        return
      }
    }
    setSubmitting(false)
    if (lastPayload) onSuccess(lastPayload)
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !submitting) onClose() }}>
      <DialogContent
        className="max-w-3xl w-[92vw] h-[88vh] flex flex-col p-0 overflow-hidden"
        onClose={submitting ? undefined : onClose}
      >
        {/* Header — gold gradient + icon box, mirrors BatchReceptionDialog. */}
        <div className="flex-shrink-0 px-6 pt-4 pb-3 border-b bg-gradient-to-r from-gold/25 via-gold/10 to-transparent flex items-start gap-3">
          <div className="h-10 w-10 rounded-lg icon-box-gold flex items-center justify-center flex-shrink-0">
            <TmRollIcon className="h-6 w-6" />
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-heading font-bold tracking-tight truncate">
              Créer {rolls.length > 1 ? `${rolls.length} rouleaux` : 'un rouleau'} écru
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
              Rouleau {currentIdx + 1} sur {rolls.length}
            </p>
          </div>
        </div>

        {/* Where the knitter delivered (LIVA #1411): one place for the whole delivery. */}
        {avecLieu && lieux.length > 0 && (
          <div className="flex-shrink-0 px-6 pt-4 flex items-center gap-2">
            <MapPin className="h-4 w-4 text-accent flex-shrink-0" />
            <span className="text-sm font-medium">Livré chez</span>
            <PopoverSelect
              size="sm"
              hideEmpty
              widthClass="w-[260px]"
              options={lieux.map((l) => ({ id: l.id, primary: l.nom }))}
              value={lieu}
              onChange={setLieu}
              disabled={submitting}
            />
          </div>
        )}

        {/* Editor card — gold-edge accent, mirrors the ennoblisseur card. */}
        <div className="flex-shrink-0 px-6 pt-4">
          <div className="rounded-lg border-l-4 border-l-accent/70 border border-border/60 bg-accent/[0.03] p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="h-7 w-7 rounded-md bg-zinc-100 flex items-center justify-center flex-shrink-0">
                  <TmRollIcon className="h-4 w-4 text-muted-foreground" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate">
                    {current.numero.trim() || <span className="text-muted-foreground italic">Rouleau {currentIdx + 1}</span>}
                  </p>
                  {current.lot.trim().length > 0 && (
                    <p className="text-[10px] text-muted-foreground mt-0.5">lot {current.lot}</p>
                  )}
                </div>
              </div>
              {rolls.length > 1 && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-destructive hover:text-destructive"
                  onClick={() => removeRoll(currentIdx)}
                  disabled={submitting}
                  title="Retirer ce rouleau"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <LabeledInput
                label="N° rouleau"
                value={current.numero}
                onChange={(v) => updateCurrent({ numero: v })}
                autoFocus
              />
              <LabeledInput
                label="Lot"
                value={current.lot}
                onChange={(v) => updateCurrent({ lot: v })}
                helper="Reporté aux rouleaux suivants."
              />
              <LabeledInput
                label="Poids (kg)"
                type="number"
                value={current.poids}
                onChange={(v) => updateCurrent({ poids: v })}
              />
            </div>

            <div className="grid grid-cols-[1fr_auto] gap-2 items-start">
              <div className="space-y-1">
                <label className="text-[10px] font-medium text-blue-700 flex items-center gap-1">
                  <MessageSquare className="h-3 w-3" />
                  Observations
                </label>
                <textarea
                  value={current.observations}
                  onChange={(e) => updateCurrent({ observations: e.target.value })}
                  rows={2}
                  className="w-full rounded-md border border-blue-300 bg-white ring-1 ring-blue-100 px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-400 resize-none"
                />
              </div>
              <label className="flex items-center gap-2 px-2 py-1.5 rounded-md border border-border/60 bg-white cursor-pointer select-none whitespace-nowrap mt-[18px]">
                <Checkbox
                  checked={current.second_choix}
                  onCheckedChange={(c) => updateCurrent({ second_choix: !!c })}
                />
                <span className="text-xs font-medium">2<sup>e</sup> choix</span>
              </label>
            </div>

            <div className="flex items-center justify-between pt-1">
              <Button variant="outline" size="sm" onClick={() => goTo(currentIdx - 1)} disabled={!canPrev || submitting}>
                <ChevronLeft className="h-4 w-4 mr-1" /> Précédent
              </Button>
              <Button variant="outline" size="sm" onClick={() => goTo(currentIdx + 1)} disabled={!canNext || submitting}>
                Suivant <ChevronRight className="h-4 w-4 ml-1" />
              </Button>
            </div>
          </div>
        </div>

        {/* Bottom roll list — compact summary, click-to-jump.
            Includes "+ Ajouter un rouleau" trailing card. */}
        <div className="flex-1 min-h-0 flex flex-col border-t mt-4 bg-zinc-100/80">
          <div className="flex-shrink-0 px-6 pt-3 pb-1.5 flex items-center justify-between">
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">
              Aperçu des {rolls.length} rouleau{rolls.length > 1 ? 'x' : ''}
            </p>
            <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px] text-accent hover:text-accent hover:bg-accent/10" onClick={addRoll} disabled={submitting}>
              <Plus className="h-3 w-3 mr-1" />
              Ajouter un rouleau
            </Button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-3 space-y-1 scrollbar-transparent">
            {rolls.map((r, i) => {
              const isCurrent = i === currentIdx
              const isVisited = visitedKeys.has(i)
              const hasObs = r.observations.trim().length > 0
              const hasPoids = Number(r.poids.replace(',', '.')) > 0
              const hasNumero = r.numero.trim().length > 0
              const hasData = hasNumero || hasPoids || r.lot.trim().length > 0 || hasObs
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => goTo(i)}
                  className={cn(
                    'w-full rounded-md border bg-card p-2 text-left text-xs flex items-center gap-2 transition-colors',
                    isCurrent
                      ? 'border-accent ring-1 ring-accent shadow-[inset_3px_0_0_0_rgb(242_184_10)]'
                      : 'border-border/60 hover:border-accent/40',
                  )}
                >
                  <div className={cn(
                    'h-5 w-5 rounded-full flex items-center justify-center flex-shrink-0 text-[10px] font-semibold tabular-nums',
                    isCurrent ? 'bg-accent text-accent-foreground'
                      : hasNumero && hasPoids ? 'bg-accent/15 text-accent'
                      : isVisited ? 'bg-zinc-200 text-foreground'
                      : 'bg-zinc-100 text-muted-foreground',
                  )}>
                    {hasNumero && hasPoids && !isCurrent ? <Check className="h-3 w-3" /> : i + 1}
                  </div>
                  <span className="font-semibold truncate flex-shrink-0 max-w-[140px]">
                    {r.numero.trim() || <span className="italic text-muted-foreground">— en attente</span>}
                  </span>
                  <div className="flex items-center gap-2 tabular-nums text-muted-foreground min-w-0 flex-1 truncate">
                    {r.lot.trim() && <span className="truncate">lot {r.lot}</span>}
                    {hasPoids && <span>· {fmtNum(Number(r.poids.replace(',', '.')), 1)} kg</span>}
                    {!hasData && <span className="italic">— en attente</span>}
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    {r.second_choix && (
                      <span className="text-[9px] font-bold uppercase tracking-wide text-red-700 bg-red-500/10 border border-red-500/30 rounded px-1 py-0.5">2<sup>e</sup></span>
                    )}
                    {hasObs && <MessageSquare className="h-3 w-3 text-blue-600" />}
                  </div>
                </button>
              )
            })}
          </div>
        </div>

        {/* Footer — zinc bar with error banner + actions. */}
        <div className="flex-shrink-0 px-6 py-3 border-t bg-zinc-200/50">
          {!!error && (
            <div className="mb-2 flex items-start gap-1.5 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
              <span className="break-all">{error}</span>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose} disabled={submitting}>Annuler</Button>
            <Button onClick={handleSubmit} disabled={!canSubmit}>
              {submitting
                ? `Enregistrement... (${doneCount}/${rolls.length})`
                : `Créer ${rolls.length > 1 ? `${rolls.length} rouleaux` : 'le rouleau'}`}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** An écru's visitage defects as one text (the hover icon's tooltip). */
function texteDefauts(defects: StockEcruLite['defects']): string {
  return (defects ?? [])
    .map((d) => (d.description ?? '').trim() || [(d.type_defaut ?? '').trim(), Number(d.taille_cm) > 0 ? `${d.taille_cm} cm` : ''].filter(Boolean).join(' '))
    .filter(Boolean)
    .join('\n')
}

function EcruRollRow({
  roll, action, onAction, isBusy, hideAction,
  selectable = false, selected = false, onSelectToggle, received = false,
}: {
  roll: StockEcruLite
  action: 'link' | 'unlink'
  onAction: () => void
  isBusy: boolean
  /** When true, the action button is omitted entirely. Used for linked
   *  écru rolls that already have a received fini — at that point the
   *  affectation is locked. */
  hideAction?: boolean
  /** When true, the row gets a leading checkbox and the whole card body
   *  toggles selection on click. Used in the Affectés tab to drive the
   *  batch-reception dialog. `shiftKey` is forwarded so the caller can
   *  implement Shift+click range selection. */
  selectable?: boolean
  selected?: boolean
  onSelectToggle?: (shiftKey?: boolean) => void
  /** True when this écru has already produced a stock_fini reception on
   *  the current line. Renders a green "Reçu" tag and visually mutes the
   *  card so the user can see it's done. The card is also non-selectable
   *  and the unlink action is hidden — both governed by the caller via
   *  `selectable={false}` + `hideAction`. */
  received?: boolean
}) {
  return (
    <div
      onClick={selectable ? (e) => onSelectToggle?.(e.shiftKey) : undefined}
      className={cn(
        'group rounded-lg border bg-card shadow-sm p-3 transition-colors select-none',
        selectable && 'cursor-pointer hover:border-accent/40',
        received && 'bg-green-500/[0.04] border-green-500/30',
        selected ? 'border-accent ring-1 ring-accent/40 bg-accent/[0.03]' : !received && 'border-border/60',
      )}
    >
      <div className="flex items-center gap-3">
        {selectable && (
          <Checkbox
            checked={selected}
            onClick={(e) => { e.stopPropagation(); onSelectToggle?.(e.shiftKey) }}
            className="flex-shrink-0"
          />
        )}
        <div className="h-10 w-10 rounded-md bg-zinc-100 flex items-center justify-center flex-shrink-0">
          <TmRollIcon className="h-7 w-7 text-muted-foreground" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={cn('text-sm font-semibold truncate', received && 'text-muted-foreground')}>
              {roll.numero || `#${roll.IDstock_ecru}`}
            </span>
            {roll.lot && (
              <span className="text-xs text-muted-foreground truncate">· lot {roll.lot}</span>
            )}
            <HorsRefBadge fils={roll.hors_ref} />
            {received && (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-green-700 bg-green-500/10 border border-green-500/30 rounded px-1.5 py-0.5">
                <Check className="h-3 w-3" />
                Reçu
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 mt-1 text-[11px] text-muted-foreground tabular-nums">
            {Number(roll.poids) > 0 && (
              <span className="font-medium text-foreground">{fmtNum(Number(roll.poids), 1)} kg</span>
            )}
            {Number(roll.metrage) > 0 && (
              <span>{fmtNum(Number(roll.metrage), 1)} Ml</span>
            )}
            {roll.date_saisie && (
              <span>entré {formatHfsqlDate(roll.date_saisie)}</span>
            )}
          </div>
        </div>
        {/* Client-reservation tag — sits at the right end of the header
            row, just left of the action button. */}
        <ClientReservationBadge
          clientNom={roll.client_nom}
          commandeNumero={roll.commande_numero}
          misfit={!received && !!roll.reservation_hors_teinture}
        />
        {!hideAction && (
          action === 'unlink' ? (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-destructive hover:text-destructive flex-shrink-0"
              onClick={(e) => { e.stopPropagation(); onAction() }}
              disabled={isBusy}
              title="Retirer ce rouleau de l'affectation"
            >
              {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Unlink className="h-3.5 w-3.5" />}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="default"
              onClick={(e) => { e.stopPropagation(); onAction() }}
              disabled={isBusy}
              className="flex-shrink-0"
            >
              {isBusy ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Link2 className="h-3.5 w-3.5 mr-1.5" />}
              Affecter
            </Button>
          )
        )}
      </div>
      {/* Notes / defect banner — lives in a separate block below the
          header so its presence never affects the centring of the
          widgets above. Indented `ml-[52px]` (icon box h-10 = 40px + the
          parent flex's gap-3 = 12px) so it lines up with the title text. */}
      <div className="ml-[52px]">
        <RollNotes
          secondChoix={Number(roll.second_choix) > 0}
          observations={[
            { label: null, text: roll.observations?.trim() ?? '' },
          ]}
          defects={roll.defects}
        />
      </div>
    </div>
  )
}

// RollNotes (blue observation / red défaut banners) moved to the shared
// component — also consumed by the Clients/Commandes affectation drawer.

/** Color-coded etat_stock_fini badge. Labels mirror the legacy table:
 *    1=En Contrôle, 2=En Reprise, 3=Validé, 4=Expédié, 5=Attente de décision.
 *  Renders nothing for null / unknown values so older rolls don't get a
 *  misleading default. */
const ETAT_FINI_META: Record<number, { label: string; icon: typeof Check; classes: string }> = {
  1: { label: 'En contrôle',   icon: Eye,         classes: 'bg-amber-500/10 text-amber-700 border-amber-500/30' },
  2: { label: 'En reprise',    icon: RotateCcw,   classes: 'bg-orange-500/10 text-orange-700 border-orange-500/30' },
  3: { label: 'Validé',        icon: CheckCircle2, classes: 'bg-green-500/10 text-green-700 border-green-500/30' },
  4: { label: 'Expédié',       icon: Truck,       classes: 'bg-blue-500/10 text-blue-700 border-blue-500/30' },
  5: { label: 'Attente',       icon: HelpCircle,  classes: 'bg-zinc-300/40 text-muted-foreground border-zinc-400/30' },
}


/** What the roll dialog may change (PATCH …/pieces/fini/:id). */
interface FiniRollChanges {
  observations?: string
  observation_sst?: string
  lot?: string
  poids?: number
  metrage?: number
  /** Défauts + bonification (LIVA #1449): both or neither. */
  nb_defauts?: number
  bonification_ml?: number
  /** « Ml non facturés » + motif, saved through their own route. */
  mlNf?: { ml: string; motif: string }
}

function EditFiniRollDialog({
  roll, isPending, error, onCancel, onSave,
}: {
  roll: StockFiniLite
  isPending: boolean
  error?: string | null
  onCancel: () => void
  onSave: (changes: FiniRollChanges) => void
}) {
  // Edit modal for a received fini roll. Mirrors the colour language of
  // RollNotes: blue = commentaire (visiteur → client), red = défaut
  // (ennoblisseur's report). « Corriger la réception » fixes a typo in the
  // lot / poids / métrage of a roll still in control — never a reprise
  // (lib/reprises.ts: on 2026-10-12 « Reprendre » was used only to fix a
  // mistyped lot). Not on a roll shipped or at the dyer.
  const [observations, setObservations] = useState(roll.observations ?? '')
  const [observationSst, setObservationSst] = useState(roll.observation_sst ?? '')
  const corrigeable = Number(roll.IDetat_stock_fini) !== 4 && Number(roll.IDetat_stock_fini) !== 2
  const [lot, setLot] = useState(roll.lot ?? '')
  const [poids, setPoids] = useState(Number(roll.poids) > 0 ? String(roll.poids) : '')
  const [metrage, setMetrage] = useState(Number(roll.metrage) > 0 ? String(roll.metrage) : '')
  const num = (v: string) => Number(v.replace(',', '.'))
  // Défauts + bonification (LIVA #1449): empty = what the defect note reads
  // (placeholder); a figure typed or read by Tricobot that differs from the
  // note starts filled.
  const nbAvant = Number(roll.nb_defauts) || 0
  const bonifAvant = Number(roll.bonification_ml) || 0
  const luAvant = lireDefauts(roll.observation_sst ?? '')
  const saisiAvant = nbAvant !== luAvant.nbDefauts || Math.abs(bonifAvant - luAvant.bonificationMl) > 0.001
  const [defauts, setDefauts] = useState(saisiAvant ? String(nbAvant) : '')
  const [bonif, setBonif] = useState(saisiAvant ? String(bonifAvant).replace('.', ',') : '')
  const bonifRow = { observation_sst: observationSst, defauts, bonif } as BatchReceptionRow
  // « Ml non facturés »: the € button next to the métrage, as at the reception.
  const canEditMlNf = useHasPermission(ML_NON_FACTURES_PERMISSION)
  const nfAvant = Number(roll.ml_non_factures) || 0
  const [mlNf, setMlNf] = useState(nfAvant > 0 ? String(nfAvant).replace('.', ',') : '')
  const [mlNfMotif, setMlNfMotif] = useState(roll.ml_non_factures_motif ?? '')
  const [mlNfOuvert, setMlNfOuvert] = useState(nfAvant > 0)

  const changes: FiniRollChanges = {}
  if ((observations ?? '') !== (roll.observations ?? '')) changes.observations = observations
  if ((observationSst ?? '') !== (roll.observation_sst ?? '')) changes.observation_sst = observationSst
  if (corrigeable) {
    if (lot.trim() !== (roll.lot ?? '').trim()) changes.lot = lot.trim()
    if (poids.trim() && num(poids) !== Number(roll.poids)) changes.poids = num(poids)
    if (metrage.trim() && num(metrage) !== Number(roll.metrage)) changes.metrage = num(metrage)
  }
  {
    const b = bonificationAffichee(bonifRow)
    if (changes.observation_sst !== undefined || b.nb !== nbAvant || Math.abs(b.ml - bonifAvant) > 0.001) {
      changes.nb_defauts = b.nb
      changes.bonification_ml = b.ml
    }
  }
  const metrageFinal = changes.metrage ?? (Number(roll.metrage) || 0)
  const mlNfErreur = canEditMlNf ? erreurMlNonFactures(mlNf, mlNfMotif, metrageFinal) : null
  if (canEditMlNf && (parseMlNonFactures(mlNf) !== nfAvant
    || (nfAvant > 0 && mlNfMotif.trim() !== (roll.ml_non_factures_motif ?? '').trim()))) {
    changes.mlNf = { ml: mlNf, motif: mlNfMotif }
  }
  const invalide = !!mlNfErreur || (changes.lot !== undefined && !changes.lot)
    || (changes.poids !== undefined && !(changes.poids >= 0))
    || (changes.metrage !== undefined && !(changes.metrage >= 0))
  const dirty = Object.keys(changes).length > 0
  const mlNfRempli = parseMlNonFactures(mlNf) > 0
  const mlNfBouton = canEditMlNf ? (
    <button
      type="button"
      onClick={() => setMlNfOuvert((o) => !o || mlNfRempli)}
      title={mlNfRempli ? 'Ml non facturés' : 'Ne pas facturer des Ml (le métrage reste le métrage réel)'}
      className={cn(
        'h-8 w-8 flex-shrink-0 rounded-md flex items-center justify-center transition-colors cursor-pointer border',
        mlNfRempli
          ? 'border-amber-300 bg-amber-50 text-amber-600 hover:bg-amber-100'
          : mlNfOuvert
            ? 'border-amber-300 bg-white text-amber-600'
            : 'border-input bg-white text-muted-foreground hover:text-amber-600 hover:bg-amber-50',
      )}
    >
      <BadgeEuro className="h-4 w-4" />
    </button>
  ) : null
  const inputClass = 'w-full h-8 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !isPending) onCancel() }}>
      <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto" onClose={onCancel}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FiniRollIcon className="h-6 w-6 text-accent" />
            Rouleau fini · {roll.numero || `#${roll.IDstock_fini}`}
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          {corrigeable && (
            <div className="rounded-lg border border-border/60 bg-zinc-100/80 p-3 space-y-2">
              <p className="text-xs font-semibold flex items-center gap-1.5">
                <Pencil className="h-3.5 w-3.5 text-accent" />Corriger la réception
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Lot</label>
                  <input value={lot} onChange={(e) => setLot(e.target.value)} className={inputClass} />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Poids (kg)</label>
                  <input value={poids} onChange={(e) => setPoids(e.target.value)} inputMode="decimal" className={cn(inputClass, 'text-right tabular-nums')} />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Métrage (Ml)</label>
                  <div className="flex items-center gap-1.5">
                    <input value={metrage} onChange={(e) => setMetrage(e.target.value)} inputMode="decimal" className={cn(inputClass, 'text-right tabular-nums')} />
                    {mlNfBouton}
                  </div>
                </div>
              </div>
            </div>
          )}
          {!corrigeable && canEditMlNf && !mlNfOuvert && (
            <div className="flex justify-end">{mlNfBouton}</div>
          )}
          {canEditMlNf ? mlNfOuvert && (
            <div className="rounded-md border border-amber-300/60 bg-amber-50/50 px-2.5 py-2 space-y-1">
              <label className="text-[11px] font-medium text-amber-800 flex items-center gap-1">
                <BadgeEuro className="h-3.5 w-3.5" />
                Ml non facturés : le métrage reste le métrage réel
              </label>
              <MlNonFacturesInputs compact ml={mlNf} motif={mlNfMotif} onMl={setMlNf} onMotif={setMlNfMotif} />
            </div>
          ) : nfAvant > 0 ? (
            <MlNonFacturesMention ml={nfAvant} motif={roll.ml_non_factures_motif ?? ''} />
          ) : null}
          <div className="space-y-1">
            <label className="text-xs font-medium text-blue-700 flex items-center gap-1.5">
              <MessageSquare className="h-3.5 w-3.5" />
              Commentaire (visible par le client)
            </label>
            <textarea
              value={observations}
              onChange={(e) => setObservations(e.target.value)}
              rows={3}
              autoFocus={!corrigeable}
              className="w-full rounded-md border border-blue-300 bg-blue-50/40 px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 resize-y"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-red-700 flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5" />
              Défaut signalé par l'ennoblisseur
            </label>
            <textarea
              value={observationSst}
              onChange={(e) => setObservationSst(e.target.value)}
              rows={3}
              className="w-full rounded-md border border-red-300 bg-red-50/40 px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-red-400 resize-y"
            />
            <BonificationInputs row={bonifRow} onChange={(p) => {
              if (p.defauts !== undefined) setDefauts(p.defauts)
              if (p.bonif !== undefined) setBonif(p.bonif)
            }} />
          </div>
          {mlNfErreur && parseMlNonFactures(mlNf) > 0 && (
            <p className="text-xs text-destructive">{mlNfErreur}</p>
          )}
          {error && (
            <div className="flex items-start gap-2 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" /><span>{error}</span>
            </div>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onCancel} disabled={isPending}>Annuler</Button>
          <Button onClick={() => onSave(changes)} disabled={!dirty || invalide || isPending}>
            {isPending ? 'Enregistrement...' : 'Enregistrer'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Batch reception: one stock_fini row per selected écru (two when the
 *  écru is split — see the Couper en deux note below).
 *
 *  Layout — wizard pattern:
 *    - Header band (gold gradient)
 *    - Batch fields (Référence fini + Magasin, apply to all rolls)
 *    - Editor card for the CURRENT roll (Lot / Poids / Métrage + blue
 *      Commentaire + red Défaut textareas + Précédent / Suivant nav)
 *    - Compact list of all rolls at the bottom — each summarises its
 *      entered data, the active row is gold-ringed, click-to-jump
 *    - Footer with Annuler + Réceptionner
 *
 *  Sticky lot carryover: clicking Suivant onto a fresh roll pre-fills
 *  its `lot` field with the current roll's `lot` so the user doesn't
 *  re-type the same value on a batch with one shared lot number. The
 *  carryover never overrides a roll that's been visited before.
 *
 *  Submit fires sequential POSTs to /pieces/fini. If one fails, the
 *  earlier successes stay persisted and the dialog stops on the error
 *  so the user can fix and retry the remainder.
 *
 *  Couper (decision Vincent 2026-10-06, replaces the side-by-side « Couper
 *  en deux » toggle): the dyer sometimes returns one roll cut into several
 *  physical pieces. « Couper » appends a piece to the wizard right after
 *  the roll — `<numero>-1`, `<numero>-2`, … — and each piece is an ordinary
 *  step with its own lot / poids / métrage / notes / Ml non facturés. All
 *  pieces point at the same source écru; when their weights add up to more
 *  than the écru weight an orange warning shows, never a block (the dyed
 *  roll is often heavier: 26 of 109 cut écru since 2025). In create mode
 *  every piece POSTs; in reprise mode the existing stock_fini row is PATCHed
 *  into piece 1 (renamed) and the others POST as new rows keeping the
 *  original's écru / coloris / magasin. Matches legacy FEN_Coupe_Fini.
 *  Tricobot cuts by itself when the BL lists `<numero>-1`, `<numero>-2`.
 */
/** A BL Tricobot read for the line (GET /tricobot/bls): written, or left to
 *  a person by a blocking check (`bloque`, his reasons in `motifs`). */
interface TricobotBl {
  runId: string
  luLe: string
  ennoblisseur: string | null
  bordereau: string
  commande: string
  bloque: boolean
  motifs: string[]
  pieces: Array<{ numero: string; poids: number | null; metrage: number | null; observations: string }>
  fichiers: Array<{ n: number; nom: string }>
}

/** A BL piece numero → the écru numeros it names (« 3510/11+3510/2 », a cut
 *  « 3545/26-1 » names 3545/26): how a BL is matched to the dialog's rolls. */
function numerosEcruDuBl(numero: string): string[] {
  return numero.split('+').map((n) => n.trim().replace(/-\d+$/, '')).filter(Boolean)
}

/** « MATEL 109547A, lu le 03/11 à 11:41 ». */
function libelleBl(bl: TricobotBl): string {
  const lu = new Date(bl.luLe)
  const quand = Number.isNaN(lu.getTime())
    ? ''
    : `, lu le ${lu.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })} à ${lu.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
  return `${bl.ennoblisseur ? `${bl.ennoblisseur} ` : ''}${bl.bordereau || '(numéro illisible)'}${quand}`
}

/** Tricobot's reasoning on a BL he did not write: amber (§41: ours to do now,
 *  type the rolls by hand; nothing is late, so never red). */
function TricobotBlBloqueNote({ bl, explication, onExplication }: {
  bl: TricobotBl
  /** What the person tells Tricobot about this BL (sent with the réception). */
  explication: string
  onExplication: (v: string) => void
}) {
  return (
    <div className="rounded-lg border-l-4 border-l-amber-500 border border-amber-500/30 bg-amber-50 p-3 shadow-sm text-xs leading-snug text-amber-900">
      <div className="flex items-start gap-2">
        <TricobotMascot className="h-6 w-6 flex-shrink-0" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-semibold">J'ai lu le BL {libelleBl(bl)}, mais je ne l'ai pas saisi :</p>
          <ul className="list-disc pl-4">
            {bl.motifs.map((m) => <li key={m}>{m}</li>)}
          </ul>
          {bl.pieces.length > 0 && (
            <p className="text-amber-800/90 tabular-nums">
              Sur le BL :{' '}
              {bl.pieces
                .map((p) => [
                  p.numero || '?',
                  p.poids != null ? `${fmtNum(p.poids, 1)} kg` : null,
                  p.metrage != null ? `${fmtNum(p.metrage, 1)} m` : null,
                  p.observations ? `« ${p.observations} »` : null,
                ].filter(Boolean).join(' '))
                .join(' · ')}
            </p>
          )}
          <p className="font-semibold">Saisis ces rouleaux à la main.</p>
          {/* A lesson, not a score: blocking was right; the next version of
              the agent is written from what people explain here. */}
          <input
            type="text"
            value={explication}
            onChange={(e) => onExplication(e.target.value)}
            placeholder="Tu peux m'expliquer ce cas ? (facultatif) Ex. : coupe de 86 m demandée, la tirelle est sur l'autre pièce"
            className="mt-1 w-full h-7 px-2 text-xs rounded-md border border-amber-500/30 bg-white text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
      </div>
    </div>
  )
}

/** The roll-by-roll réception opened from Tricobot's bubble on a BL
 *  (« Modifier », on a saisie and on an aide): the BL's rolls among the line's
 *  tombés de métier still to receive — every one of them when the BL names
 *  none (a number he could not match). */
function ReceptionBlTricobot({ commande, saisie, onClose, onDone }: {
  commande: CommandeDetail
  saisie: SaisieTricobot
  onClose: () => void
  onDone: () => void
}) {
  const queryClient = useQueryClient()
  const commandeId = commande.IDcommande_sous_traitant
  // A BL he could not put on a line: the order's only line, else none.
  const ligne = commande.lignes.find((l) => l.IDligne_commande_sous_traitant === saisie.idligne)
    ?? (commande.lignes.length === 1 ? commande.lignes[0] : null)
  const queryKey = ['commande-sst-pieces', commandeId, ligne?.IDligne_commande_sous_traitant ?? 0] as const
  const { data, isError } = useQuery<PiecesPayload>({
    queryKey,
    queryFn: () => apiFetch(`/commandes-sous-traitant/${commandeId}/lignes/${ligne!.IDligne_commande_sous_traitant}/pieces`),
    enabled: !!ligne,
    staleTime: 0,
  })
  const recus = new Set((data?.finiReceived ?? []).flatMap((x) => [Number(x.IDstock_ecru), ...(x.source_ecru_ids ?? [])]).filter((id) => id > 0))
  const aRecevoir = (data?.ecruLinked ?? []).filter((r) => !recus.has(r.IDstock_ecru))
  const numeros = new Set((lireReception(saisie.proposition)?.pieces ?? []).flatMap((p) => numerosEcruDuBl(p.numero)))
  const duBl = aRecevoir.filter((r) => numeros.has((r.numero ?? '').trim()))
  const ecruRolls = duBl.length > 0 ? duBl : aRecevoir
  const impossible = !ligne
    ? 'Je ne sais pas sur quelle ligne de la commande réceptionner ce BL : ouvre la ligne concernée, onglet « Affectés », et réceptionne ses rouleaux de là.'
    : isError
      ? 'Les pièces de la ligne n’ont pas pu être chargées.'
      : data && ecruRolls.length === 0
        ? 'Il ne reste aucun tombé de métier à réceptionner sur cette ligne.'
        : null
  if (impossible) {
    return (
      <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
        <DialogContent className="max-w-md" onClose={onClose}>
          <DialogHeader><DialogTitle className="flex items-center gap-2"><TricobotMascot className="h-6 w-6" />Réception du BL</DialogTitle></DialogHeader>
          <p className="mt-4 text-sm text-muted-foreground">{impossible}</p>
          <DialogFooter className="mt-4"><Button variant="outline" onClick={onClose}>Fermer</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }
  if (!ligne || !data) return null
  return (
    <BatchReceptionDialog
      commandeId={commandeId}
      ligne={ligne}
      fusionEnabled={data.fusion_disponible === true}
      ecruRolls={ecruRolls}
      ouvrirEnEdition
      propositionTricobot={saisie.decision === 'aide' ? lireReception(saisie.proposition) : null}
      onClose={onClose}
      onSuccess={(payload) => {
        queryClient.setQueryData(queryKey, payload)
        invalidateStockCaches(queryClient) // the réception creates stock_fini rows
        onDone()
      }}
    />
  )
}

/** The two figures under the dyer's defect note: placeholders = what the
 *  note reads, a typed value replaces it. */
function BonificationInputs({ row, onChange }: {
  row: BatchReceptionRow
  onChange: (patch: Partial<BatchReceptionRow>) => void
}) {
  const lu = lireDefauts(row.observation_sst)
  const cls = 'h-6 w-14 px-1.5 text-xs text-right tabular-nums rounded-md border border-red-200 bg-white focus:outline-none focus:ring-2 focus:ring-red-400 placeholder:text-muted-foreground'
  const title = '10 cm par défaut ou coupe, la longueur d\'un défaut long (charte France Tissu Maille). Lu sur le défaut signalé ; saisissez pour corriger.'
  return (
    <div className="flex items-center gap-2 text-[10px] text-red-700" title={title}>
      <label className="flex items-center gap-1">
        Défauts
        <input value={row.defauts} inputMode="numeric" placeholder={String(lu.nbDefauts)}
          onChange={(e) => onChange({ defauts: e.target.value })} className={cls} />
      </label>
      <label className="flex items-center gap-1">
        Bonif. (Ml)
        <input value={row.bonif} inputMode="decimal" placeholder={fmtNum(lu.bonificationMl, 2)}
          onChange={(e) => onChange({ bonif: e.target.value })} className={cls} />
      </label>
    </div>
  )
}

interface BatchReceptionRow {
  lot: string
  poids: string
  metrage: string
  observations: string
  observation_sst: string
  /** « Ml non facturés » of this roll / piece + motif: the métrage stays the
   *  dyer's figure, this part is not billed to the client. */
  mlNf: string
  mlNfMotif: string
  /** Défauts / bonification typed (LIVA #1449). Both empty = read from
   *  `observation_sst` by the API (shown here as placeholders). */
  defauts: string
  bonif: string
}

/** What the reception sends for the défauts / bonification: nothing when
 *  neither is typed (the API reads the dyer's observation), both otherwise. */
function bonificationBody(row: BatchReceptionRow): Record<string, number> {
  const d = row.defauts.trim(); const b = row.bonif.trim()
  if (d === '' && b === '') return {}
  const lu = lireDefauts(row.observation_sst)
  const n = d === '' ? lu.nbDefauts : Number(d)
  const ml = b === '' ? lu.bonificationMl : Number(b.replace(',', '.'))
  return { nb_defauts: Number.isFinite(n) ? Math.max(0, Math.round(n)) : lu.nbDefauts, bonification_ml: Number.isFinite(ml) ? Math.max(0, ml) : lu.bonificationMl }
}

/** What the reception will record for a roll: the typed figures, else the
 *  reading of the dyer's observation (same rule as the API). */
function bonificationAffichee(row: BatchReceptionRow | undefined): { nb: number; ml: number } {
  if (!row) return { nb: 0, ml: 0 }
  const b = bonificationBody(row)
  if (b.nb_defauts !== undefined) return { nb: b.nb_defauts, ml: b.bonification_ml }
  const lu = lireDefauts(row.observation_sst)
  return { nb: lu.nbDefauts, ml: lu.bonificationMl }
}

type BatchReceptionProps = {
  commandeId: number
  ligne: LigneCommande
  onClose: () => void
  onSuccess: (payload: PiecesPayload) => void
  /** « Fusionner » (LIVA #1149) is offered only when the server can record a
   *  grouped roll (`PiecesPayload.fusion_disponible`). */
  fusionEnabled?: boolean
  /** Opened from Tricobot's bubble to correct his BL: land on the roll-by-roll
   *  editor, his values filled, instead of the recap (already read in the bubble). */
  ouvrirEnEdition?: boolean
  /** A BL Tricobot asked about (nothing pre-filled in the database): what he
   *  read, filled into the rolls like a pre-fill so the person corrects it. */
  propositionTricobot?: { lot: string; pieces: Array<{ numero: string; poids: number | null; metrage: number | null; observations: string; defauts_ponctuels?: number; defauts_longs?: unknown }> } | null
} & (
  | { mode?: 'create'; ecruRolls: StockEcruLite[]; finiRolls?: undefined; numerosExistants?: undefined }
  | {
      mode: 'reprise'
      finiRolls: StockFiniLite[]
      ecruRolls?: undefined
      /** Every fini numero of the line — the « Couper » preview's next free
       *  suffix (the server recomputes it on write). */
      numerosExistants: string[]
    }
)

// Natural ascending comparator by roll numéro — "3377/1, 3377/2, 3377/22"
// (numeric collation handles the /N suffix, not lexicographic). Shared by the
// reception dialog, the Affectés list, and the Réception list.
function byNumeroAsc(a: { numero: string | null }, b: { numero: string | null }): number {
  return (a.numero ?? '').localeCompare(b.numero ?? '', undefined, { numeric: true, sensitivity: 'base' })
}

/** Lower-case, accent-stripped, trimmed — the comparison key for the
 *  client-side picker search (numero and lot are ASCII in practice, the
 *  fold is for whatever the user types). */
function foldSearch(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

function BatchReceptionDialog(props: BatchReceptionProps) {
  const { commandeId, ligne, onClose, onSuccess } = props
  const queryClient = useQueryClient()
  const isReprise = props.mode === 'reprise'
  // « Ml non facturés » typed next to the métrage, so the métrage Tricobot
  // read stays the roll's real length (decision Vincent 2026-10-06).
  const canEditMlNf = useHasPermission(ML_NON_FACTURES_PERMISSION)
  // Rolls whose « Ml non facturés » panel the user opened with the € button
  // next to the métrage. A roll that already carries some keeps it open.
  const [mlNfOuverts, setMlNfOuverts] = useState<Set<number>>(new Set())
  // Grouped rolls: create mode only, and only when the server has the table.
  const canMerge = !isReprise && props.fusionEnabled === true

  // Type-narrowed locals: TS can't follow `isReprise` back to the
  // discriminated union, so we resolve the arrays once via the mode
  // discriminator and pass the narrowed values through the rest of the
  // component. The "off" array is `[]` and never read.
  const ecruRolls: StockEcruLite[] = props.mode === 'reprise' ? [] : props.ecruRolls
  const finiRolls: StockFiniLite[] = props.mode === 'reprise' ? props.finiRolls : []

  // In create mode we iterate over écru rolls (one fini row per écru); in
  // reprise mode we iterate over the existing fini rolls and PATCH them.
  // The wizard, sticky-lot carryover, and submit progress all key on the
  // same "row id" (écru id for create, fini id for reprise).
  type WizardRoll = {
    id: number
    numero: string | null
    lot: string | null
    poidsRef: number | null
    /** Grouped roll (LIVA #1149): the écru pieces merged into this one
     *  physical roll, leader first. Undefined on a plain roll. */
    members?: Array<{ id: number; numero: string | null; poidsRef: number | null }>
    /** Cut roll: the id of the roll this piece comes from (piece 1 keeps
     *  that id, the others carry a negative synthetic id), its rank and the
     *  number of pieces. Undefined on an uncut roll. */
    cutOf?: number
    piece?: number
    pieceCount?: number
    /** Numero of the roll before the cut (pieces are `<base>-N`). */
    baseNumero?: string
  }
  const baseRolls: WizardRoll[] = (
    isReprise
      ? finiRolls.map((r) => ({
          id: r.IDstock_fini, numero: r.numero, lot: r.lot, poidsRef: Number(r.poids) || null,
        }))
      : ecruRolls.map((r) => ({
          id: r.IDstock_ecru, numero: r.numero, lot: r.lot, poidsRef: Number(r.poids) || null,
        }))
  ).sort(byNumeroAsc)

  // Fusionner (LIVA #1149, create mode only): the dyer sometimes joins two
  // écru pieces into ONE dyed roll — the BL prints `3510/11+3510/2`, one
  // weight, one length, both tags on the roll. `groups` maps a leader écru
  // id to its ordered member ids (leader first, then in the order the user —
  // or the BL — named them). Members leave the wizard list; the leader's
  // step edits the whole roll and POSTs once with `IDstock_ecru_sources`.
  const [groups, setGroups] = useState<Record<number, number[]>>({})
  // The preview row whose « Fusionner avec … » button is hovered: it and the
  // current roll get a dashed gold outline, so the two pieces about to become
  // one roll are seen before the click.
  const [fusionSurvol, setFusionSurvol] = useState<number | null>(null)
  const memberOf = new Map<number, number>()
  for (const [leaderKey, members] of Object.entries(groups)) {
    const leader = Number(leaderKey)
    for (const m of members) if (m !== leader) memberOf.set(m, leader)
  }
  const baseById = new Map(baseRolls.map((r) => [r.id, r]))

  // Couper: `cuts` maps a roll id to the synthetic ids of its extra pieces,
  // in order (pieces 2, 3, …); piece 1 keeps the roll's own id, so its
  // values and Tricobot's fill carry over. Synthetic ids are negative and
  // never reused, so a removed piece's row can't leak into a new one.
  const [cuts, setCuts] = useState<Record<number, number[]>>({})
  const nextPieceId = useRef(-1)
  const newPieceId = () => nextPieceId.current--

  /** The wizard steps for a given merge + cut state: one step per fini roll
   *  that will be received (a cut roll expands into its pieces). */
  const buildSteps = (g: Record<number, number[]>, c: Record<number, number[]>): WizardRoll[] => {
    const hidden = new Set<number>()
    for (const [leaderKey, members] of Object.entries(g)) {
      for (const m of members) if (m !== Number(leaderKey)) hidden.add(m)
    }
    const out: WizardRoll[] = []
    // Reprise numbering = the stock cut rule (#1135): the roll keeps its
    // numero, each added piece takes the next free `<base>-N`; `used` grows
    // as pieces are numbered so two cut rolls of one base never collide.
    const used = isReprise ? [...(props.numerosExistants ?? [])] : []
    for (const r of baseRolls) {
      if (hidden.has(r.id)) continue
      const memberIds = g[r.id]
      if (memberIds && memberIds.length >= 2) {
        const members = memberIds
          .map((id) => baseById.get(id))
          .filter((m): m is WizardRoll => !!m)
          .map((m) => ({ id: m.id, numero: m.numero, poidsRef: m.poidsRef }))
        const poidsRef = members.reduce((s, m) => s + (m.poidsRef ?? 0), 0)
        out.push({
          ...r,
          numero: mergedNumero(members.map((m) => m.numero || `#${m.id}`)),
          poidsRef: poidsRef > 0 ? Math.round(poidsRef * 10) / 10 : null,
          members,
        })
        continue
      }
      const extras = c[r.id] ?? []
      if (extras.length === 0) { out.push(r); continue }
      const pieceCount = extras.length + 1
      if (isReprise) {
        const own = (r.numero || `#${r.id}`).trim()
        const base = cutBase(own)
        out.push({ ...r, cutOf: r.id, piece: 1, pieceCount, baseNumero: own })
        extras.forEach((id, k) => {
          const numero = childNumero(base, nextCutIndex(base, used))
          used.push(numero)
          out.push({ ...r, id, numero, cutOf: r.id, piece: k + 2, pieceCount, baseNumero: own })
        })
        continue
      }
      // Reception of an écru: `<numero>-1`, `-2`, … (legacy FEN_Coupe_Fini).
      // Trimmed to 18 so `<base>-N` fits the 20-char stock_fini.numero.
      const baseNumero = (r.numero || `#${r.id}`).slice(0, 18)
      ;[r.id, ...extras].forEach((id, k) => {
        out.push({ ...r, id, numero: `${baseNumero}-${k + 1}`, cutOf: r.id, piece: k + 1, pieceCount, baseNumero })
      })
    }
    return out
  }
  const rolls: WizardRoll[] = buildSteps(groups, cuts)

  // Référence fini and Magasin are no longer user-editable here; both
  // default once and apply to the whole batch. IDref_fini is taken from
  // the ennoblisseur line's target ref; IDmagasin stays 0 (server-side
  // default behaviour is preserved).
  const idRefFini = Number(ligne.IDreference) || 0
  const idMagasin = 0

  const [rows, setRows] = useState<Record<number, BatchReceptionRow>>(() => {
    const initial: Record<number, BatchReceptionRow> = {}
    if (isReprise) {
      // Pre-fill from the existing stock_fini values — the visiteur edits
      // them and submits, which PATCHes each row and resets the etat back
      // to 1 (En contrôle) server-side.
      for (const r of finiRolls) {
        const poids = Number(r.poids)
        const metrage = Number(r.metrage)
        initial[r.IDstock_fini] = {
          lot: (r.lot ?? '').trim(),
          poids: poids > 0 ? poids.toFixed(1) : '',
          metrage: metrage > 0 ? metrage.toFixed(1) : '',
          observations: r.observations ?? '',
          observation_sst: r.observation_sst ?? '',
          mlNf: Number(r.ml_non_factures) > 0 ? String(Number(r.ml_non_factures)) : '',
          mlNfMotif: r.ml_non_factures_motif ?? '',
          ...(() => {
            const lu = lireDefauts(r.observation_sst)
            const nb = Number(r.nb_defauts) || 0; const ml = Number(r.bonification_ml) || 0
            return nb === lu.nbDefauts && ml === lu.bonificationMl
              ? { defauts: '', bonif: '' }
              : { defauts: String(nb), bonif: String(ml).replace('.', ',') }
          })(),
        }
      }
    } else {
      for (const r of ecruRolls) {
        const ecruPoids = Number(r.poids)
        initial[r.IDstock_ecru] = {
          lot: '',
          // Format to 1 decimal — HFSQL stores poids as float and the
          // ODBC bridge surfaces values like 4.800000190734863. Match the
          // Tricobot autofill formatting so the field never shows the
          // floating-point tail.
          poids: ecruPoids > 0 ? ecruPoids.toFixed(1) : '',
          metrage: '',
          observations: '',
          observation_sst: '',
          mlNf: '',
          mlNfMotif: '',
          defauts: '',
          bonif: '',
        }
      }
    }
    return initial
  })

  // Wizard state: which roll is in the top editor, and which rolls have
  // been visited (drives sticky-lot carryover — we only pre-fill the lot
  // on a fresh roll, never on one the user already touched).
  const [currentIndex, setCurrentIndex] = useState(0)
  const [visited, setVisited] = useState<Set<number>>(() => {
    const first = rolls[0]?.id
    return first !== undefined ? new Set([first]) : new Set()
  })

  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [doneCount, setDoneCount] = useState(0)

  // Direct ref into the métrage input so the "Suivant" button can punt focus
  // straight there — the operator's hands then stay on the keyboard for the
  // dominant case (type lot → tab → type metrage → click Suivant → type
  // next metrage → …).
  const metrageInputRef = useRef<HTMLInputElement | null>(null)
  const focusMetrageNextTick = () => {
    // queueMicrotask runs after React commits the rerender from setCurrentIndex
    // but before paint, so the new row's value is in the DOM by the time
    // .focus() + .select() fires.
    queueMicrotask(() => {
      const el = metrageInputRef.current
      if (!el) return
      el.focus()
      el.select()
    })
  }

  // Tricobot autofill state. `idle` → wave image, clickable.
  // `loading` → wave image, spinner overlay, disabled. `done` → thumb-up
  // image, locked. `tricobotMessage` is a short status line shown below
  // the title for either success ("N rouleaux remplis…") or failure.
  const [tricobotState, setTricobotState] = useState<'idle' | 'loading' | 'done'>('idle')
  const [tricobotMessage, setTricobotMessage] = useState<string | null>(null)
  // Whether `tricobotMessage` is a failure/empty result — drives the red
  // text. A "found nothing" result still sets state='done' (the run did
  // complete), so the colour can't key off `tricobotState`.
  const [tricobotMsgError, setTricobotMsgError] = useState(false)
  // Rolls Tricobot filled on his last run (his tile says « rien saisi » at 0).
  const [tricobotRempli, setTricobotRempli] = useState(0)
  // Écru numeros still unfilled once Tricobot ran (null before): a blocked BL
  // naming one of them shows his reasoning instead of « aucun rouleau »
  // (LIVA #1347).
  const [numerosRestants, setNumerosRestants] = useState<Set<string> | null>(null)
  // Tricobot is the first way BLs are keyed (2026-11-04): the dialog runs him
  // on open and lands on his proposal (« recap », one table, one button);
  // « Éditer la réception » opens the roll-by-roll editor. Nothing read →
  // straight to the editor.
  const [vue, setVue] = useState<'chargement' | 'recap' | 'edition'>('chargement')
  // The BLs Tricobot read for this line, shown beside the rolls (§32 viewer).
  const blsQuery = useQuery({
    queryKey: ['tricobot-bls', ligne.IDligne_commande_sous_traitant],
    queryFn: () => apiFetch<{ bls: TricobotBl[] }>(`/tricobot/bls?ligneId=${ligne.IDligne_commande_sous_traitant}`),
    staleTime: 0,
  })
  const [blActif, setBlActif] = useState<string | null>(null)
  // What the person explains to Tricobot about a BL he left to them, by run.
  const [explicationsBl, setExplicationsBl] = useState<Record<string, string>>({})
  // What Tricobot wrote into each roll (« Former Tricobot », 2026-10-02):
  // received unchanged = he read the BL right; any value the person changes
  // is a correction sent back to the BL Ennoblisseur agent on submit
  // (PUT /tricobot/bl-reception). Only the values he actually filled.
  const [tricobotFill, setTricobotFill] = useState<Record<number, {
    piece: string; lot: string; poids?: string; metrage?: string; observation_sst?: string
    /** The roll's defects he read (BL v6, #1449): count and bonification, as pre-filled. */
    defauts?: string; bonif?: string
  }>>({})
  const [tricobotPourquoi, setTricobotPourquoi] = useState('')
  const tricobotCorrections = useMemo(() => {
    const out: Array<{ lot: string; texte: string }> = []
    const nombre = (a: string | undefined, b: string) => a !== undefined && Math.abs(Number(a) - Number(b.replace(',', '.'))) > 0.05
    for (const [idKey, f] of Object.entries(tricobotFill)) {
      const row = rows[Number(idKey)]
      if (!row) continue
      if (f.lot && f.lot.toUpperCase().replace(/\s+/g, '') !== row.lot.toUpperCase().replace(/\s+/g, '')) out.push({ lot: f.lot, texte: `${f.piece} lot ${f.lot} → ${row.lot || '(vide)'}` })
      // A roll the person cut after Tricobot read it whole is their
      // decision, not a misread weight (a piece the BL itself lists is read
      // per piece and stays comparable).
      const coupeParLaPersonne = (cuts[Number(idKey)]?.length ?? 0) > 0 && !/-\d+$/.test(f.piece)
      if (!coupeParLaPersonne && nombre(f.poids, row.poids)) out.push({ lot: f.lot, texte: `${f.piece} poids ${f.poids} → ${row.poids || '(vide)'} kg` })
      if (!coupeParLaPersonne && nombre(f.metrage, row.metrage)) out.push({ lot: f.lot, texte: `${f.piece} métrage ${f.metrage} → ${row.metrage || '(vide)'} Ml` })
      if (f.observation_sst !== undefined && f.observation_sst !== row.observation_sst.trim()) out.push({ lot: f.lot, texte: `${f.piece} observation « ${f.observation_sst} » → « ${row.observation_sst.trim()} »` })
      // His reading of the defects (v6): what the reception records against what he pre-filled.
      if (f.defauts !== undefined && f.bonif !== undefined) {
        const recu = bonificationAffichee(row)
        if (Math.abs(recu.nb - Number(f.defauts)) > 0 || Math.abs(recu.ml - Number(f.bonif.replace(',', '.'))) > 0.005) {
          out.push({ lot: f.lot, texte: `${f.piece} défauts ${f.defauts} (${f.bonif} Ml) → ${recu.nb} (${String(recu.ml).replace('.', ',')} Ml)` })
        }
      }
    }
    return out
  }, [tricobotFill, rows, cuts])

  // Merging shrinks the list: keep the pointer inside it.
  const safeIndex = Math.min(currentIndex, Math.max(0, rolls.length - 1))
  const current = rolls[safeIndex]
  const currentRow = current ? rows[current.id] : null
  const canPrev = safeIndex > 0
  const canNext = safeIndex < rolls.length - 1

  /** Index of step `id` in the wizard list a merge / cut state would produce. */
  const indexIn = (id: number, g: Record<number, number[]>, c: Record<number, number[]>): number =>
    Math.max(0, buildSteps(g, c).findIndex((s) => s.id === id))

  /** Merge `ids` (plain rolls or leaders of other groups) into the roll
   *  `leaderId`, in the given order. The leader's step keeps its lot / notes;
   *  its weight becomes the écru sum (the dyer's figure overwrites it), and a
   *  cut on either side is dropped — a joined roll is one roll. */
  const mergeInto = (leaderId: number, ids: number[]) => {
    if (!canMerge) return
    const targets = ids.filter((id) => id !== leaderId && baseById.has(id))
    if (targets.length === 0) return
    const nextGroups: Record<number, number[]> = { ...groups }
    const members = [...(nextGroups[leaderId] ?? [leaderId])]
    for (const id of targets) {
      const absorbed = nextGroups[id] ?? [id]
      delete nextGroups[id]
      for (const m of absorbed) if (!members.includes(m)) members.push(m)
    }
    nextGroups[leaderId] = members
    const poidsSum = members.reduce((s, id) => s + (baseById.get(id)?.poidsRef ?? 0), 0)
    const nextCuts = { ...cuts }
    for (const m of members) delete nextCuts[m]
    setGroups(nextGroups)
    setCuts(nextCuts)
    setRows((prev) => ({
      ...prev,
      [leaderId]: {
        ...prev[leaderId],
        poids: poidsSum > 0 ? poidsSum.toFixed(1) : prev[leaderId]?.poids ?? '',
      },
    }))
    setVisited((prev) => new Set(prev).add(leaderId))
    setCurrentIndex(indexIn(leaderId, nextGroups, nextCuts))
  }

  /** Couper: append a piece after the last piece of roll `rollId` and open
   *  it. The new piece starts with the roll's lot and empty measures. */
  const cutRoll = (rollId: number) => {
    const id = newPieceId()
    const nextCuts = { ...cuts, [rollId]: [...(cuts[rollId] ?? []), id] }
    setCuts(nextCuts)
    setRows((prev) => ({
      ...prev,
      [id]: {
        lot: prev[rollId]?.lot ?? '', poids: '', metrage: '',
        observations: '', observation_sst: '', mlNf: '', mlNfMotif: '', defauts: '', bonif: '',
      },
    }))
    setVisited((prev) => new Set(prev).add(id))
    setCurrentIndex(indexIn(id, groups, nextCuts))
    focusMetrageNextTick()
  }

  /** Remove an added piece (never piece 1, which is the roll itself). The
   *  pieces after it move up a number; the last one removed restores the
   *  roll's own numero. */
  const removePiece = (rollId: number, pieceId: number) => {
    const extras = (cuts[rollId] ?? []).filter((id) => id !== pieceId)
    const nextCuts = { ...cuts }
    if (extras.length > 0) nextCuts[rollId] = extras; else delete nextCuts[rollId]
    setCuts(nextCuts)
    setRows((prev) => {
      const next = { ...prev }
      delete next[pieceId]
      return next
    })
    setMlNfOuverts((prev) => {
      const next = new Set(prev)
      next.delete(pieceId)
      return next
    })
    setCurrentIndex(indexIn(rollId, groups, nextCuts))
  }

  /** Undo a merge: the members come back as their own steps, the leader's
   *  weight returns to its own écru weight. */
  const ungroup = (leaderId: number) => {
    const memberIds = groups[leaderId]
    if (!memberIds) return
    const nextGroups: Record<number, number[]> = { ...groups }
    delete nextGroups[leaderId]
    const own = baseById.get(leaderId)?.poidsRef ?? 0
    setGroups(nextGroups)
    setRows((prev) => ({
      ...prev,
      [leaderId]: { ...prev[leaderId], poids: own > 0 ? own.toFixed(1) : '' },
    }))
    setCurrentIndex(indexIn(leaderId, nextGroups, cuts))
  }

  /** Click on a preview row. Plain click = jump to that step. Ctrl/⌘+click
   *  (or the row's checkbox) = merge that roll into the CURRENT one. Maj+click
   *  = merge every roll between the current step and the clicked one, in list
   *  order (§44 range idiom; the current step is the anchor). */
  const handlePreviewClick = (wizardIndex: number, ecruId: number, mods: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    // A piece of a cut roll is not a whole piece: it never merges.
    if (!current || !canMerge || wizardIndex === safeIndex || current.cutOf !== undefined
      || rolls[wizardIndex]?.cutOf !== undefined) { goTo(wizardIndex); return }
    if (mods.shiftKey) {
      const [lo, hi] = wizardIndex < safeIndex ? [wizardIndex, safeIndex] : [safeIndex, wizardIndex]
      const ids = rolls.slice(lo, hi + 1).filter((r) => r.cutOf === undefined).map((r) => r.id).filter((id) => id !== current.id)
      mergeInto(current.id, ids)
      return
    }
    if (mods.ctrlKey || mods.metaKey) {
      mergeInto(current.id, [ecruId])
      return
    }
    goTo(wizardIndex)
  }

  // Fini-level preview: one entry per stock_fini row that will be created
  // (or PATCHed in reprise) — the wizard steps themselves, a cut roll being
  // one step per piece — so the bottom list shows the operator exactly the
  // rolls they'll receive (3 écru with one cut → 4 finis).
  // `wizardIndex` points back at the editor step the entry belongs to.
  type FiniPreview = {
    key: string
    wizardIndex: number
    /** The step id (écru id, fini id in reprise, synthetic id of a piece). */
    ecruId: number
    numero: string
    lot: string
    poids: number
    metrage: number
    complete: boolean
    hasObs: boolean
    hasDef: boolean
    /** Rank of the piece in a cut roll (0 = uncut). */
    piece: number
    /** Number of écru pieces merged into this roll (0 = plain roll). */
    merged: number
    /** The cut roll's pieces weigh more than the écru (warning only). */
    tropLourd: boolean
    /** « hors réf » yarns of the écru piece(s) this roll comes from. */
    horsRef: FilHorsRef[]
  }

  // Couper: the pieces of a roll should not weigh more than the écru they
  // came from — an orange warning, never a block (a dyed roll is often
  // heavier than its écru: 26 of the 109 cut écru received since 2025).
  // Reprise compares with the roll's current weight.
  type PoidsCoupe = { reference: number; total: number; numero: string }
  const poidsCoupes = new Map<number, PoidsCoupe>()
  for (const r of rolls) {
    if (r.cutOf === undefined) continue
    const acc = poidsCoupes.get(r.cutOf) ?? { reference: r.poidsRef ?? 0, total: 0, numero: r.baseNumero ?? '' }
    acc.total += Number(rows[r.id]?.poids) || 0
    poidsCoupes.set(r.cutOf, acc)
  }
  const coupeTropLourde = (cutOf: number | undefined): PoidsCoupe | null => {
    if (cutOf === undefined) return null
    const c = poidsCoupes.get(cutOf)
    return c && c.reference > 0 && c.total > c.reference + 0.05 ? c : null
  }
  const coupesTropLourdes = [...poidsCoupes.values()].filter((c) => c.reference > 0 && c.total > c.reference + 0.05)

  // « Hors réf » per source écru (cut pieces read their roll, a merged roll
  // the union of its components; reprise rows carry their own).
  const horsRefById = new Map<number, FilHorsRef[]>(
    isReprise
      ? finiRolls.map((r) => [r.IDstock_fini, r.hors_ref ?? []])
      : ecruRolls.map((r) => [r.IDstock_ecru, r.hors_ref ?? []]),
  )
  const horsRefOf = (r: { id: number; cutOf?: number; members?: Array<{ id: number }> }): FilHorsRef[] => {
    const ids = r.members?.map((m) => m.id) ?? [r.cutOf ?? r.id]
    const out: FilHorsRef[] = []
    for (const id of ids) {
      for (const f of horsRefById.get(id) ?? []) {
        if (!out.some((x) => x.IDref_fil === f.IDref_fil && x.IDcolori_fil === f.IDcolori_fil)) out.push(f)
      }
    }
    return out
  }

  const finiPreview: FiniPreview[] = []
  rolls.forEach((r, i) => {
    const row = rows[r.id]
    if (!row) return
    const lot = (row.lot ?? '').trim()
    finiPreview.push({
      key: `${r.id}`, wizardIndex: i, ecruId: r.id, numero: r.numero || `#${r.id}`,
      lot, poids: Number(row.poids) || 0, metrage: Number(row.metrage) || 0,
      complete: lot.length > 0 && Number(row.metrage) > 0,
      hasObs: (row.observations ?? '').trim().length > 0,
      hasDef: (row.observation_sst ?? '').trim().length > 0,
      piece: r.piece ?? 0,
      merged: r.members?.length ?? 0,
      tropLourd: coupeTropLourde(r.cutOf) !== null,
      horsRef: horsRefOf(r),
    })
  })
  // Every fini must have a non-empty lot AND a positive metrage before the
  // operator can submit. Without this guard the server happily accepts
  // stock_fini rows with metrage=0 / empty lot, which is invisible at the
  // create call but breaks downstream Soumission-Lot eligibility (the lot
  // key is the join column) and the suivilot insert.
  const finiCount = finiPreview.length
  const completeCount = finiPreview.reduce((n, e) => n + (e.complete ? 1 : 0), 0)
  const allRowsComplete = finiCount > 0 && completeCount === finiCount
  const totalMetrage = finiPreview.reduce((s, e) => s + e.metrage, 0)
  const totalBonification = Math.round(finiPreview.reduce((s, e) => s + bonificationAffichee(rows[e.ecruId]).ml, 0) * 100) / 100
  // « Ml non facturés »: same rule as the API (≤ the roll or piece métrage,
  // a motif when > 0). The first bad roll blocks submit.
  const mlNfErreur = (() => {
    for (const r of rolls) {
      const row = rows[r.id]
      if (!row) continue
      const e = erreurMlNonFactures(row.mlNf, row.mlNfMotif, Number(row.metrage) || 0)
      if (e) return `${r.numero || `Rouleau ${r.id}`} — ${e}`
    }
    return null
  })()
  const canSubmit = idRefFini > 0 && rolls.length > 0 && !submitting && allRowsComplete && !mlNfErreur

  const updateCurrent = (patch: Partial<BatchReceptionRow>) => {
    if (!current) return
    setRows((prev) => ({ ...prev, [current.id]: { ...prev[current.id], ...patch } }))
  }

  // Move to a different roll index. Sticky lot carryover: if the
  // destination roll has an empty lot, inherit the current roll's lot
  // value as a default. A roll that's been edited (its lot is non-empty)
  // never gets overridden — the user's typed value always wins.
  const goTo = (next: number) => {
    if (next < 0 || next >= rolls.length) return
    const target = rolls[next]
    if (current && target.id !== current.id) {
      setRows((prev) => {
        const carry = (prev[current.id]?.lot ?? '').trim()
        const targetLot = (prev[target.id]?.lot ?? '').trim()
        if (carry.length === 0 || targetLot.length > 0) return prev
        return {
          ...prev,
          [target.id]: { ...prev[target.id], lot: carry },
        }
      })
    }
    setVisited((prev) => {
      if (prev.has(target.id)) return prev
      const nextSet = new Set(prev)
      nextSet.add(target.id)
      return nextSet
    })
    setCurrentIndex(next)
  }

  // Tricobot autofill. Fetches rows from data_bl_tricotbot for this
  // ligne, matches each row to a wizard roll by `num_piece === numero`
  // (écru numero in create mode, fini numero in reprise — a reprise
  // sends the same physical rolls back to the sst, and the corrected
  // BL Tricobot parses lists those same piece numbers), and overwrites
  // that roll's lot/poids/metrage/defaut. Only non-empty BL values
  // overwrite: in reprise the fields are pre-filled from the existing
  // stock_fini row and a hole in the BL must not wipe them. The user's
  // blue Commentaire is left untouched (it's a manual note to the
  // customer, not on the BL).
  const handleTricobotClick = async () => {
    if (tricobotState !== 'idle') return
    setTricobotState('loading')
    setTricobotMessage(null)
    setTricobotMsgError(false)
    try {
      const data = await apiFetch<Array<{
        IDdata_bl_tricotbot: number
        lot: string | null
        poids: number | null
        metrage: number | null
        observation: string | null
        num_piece: string | null
        /** The roll's defects as Tricobot read them (#1449, from v6), null before. */
        nb_defauts?: number | null
        bonification_ml?: number | string | null
      }>>(
        `/commandes-sous-traitant/${commandeId}/lignes/${ligne.IDligne_commande_sous_traitant}/tricobot`,
      )
      const byNumero = new Map<string, typeof data[number]>()
      for (const r of data) {
        const np = (r.num_piece ?? '').trim()
        if (np) byNumero.set(np, r)
      }
      // A BL he asked about wrote no pre-fill: « Modifier » still starts from
      // what he read (his proposal in the bubble), never from empty rolls.
      for (const p of props.propositionTricobot?.pieces ?? []) {
        const np = p.numero.trim()
        if (np && !byNumero.has(np)) {
          const d = bonificationDesDefauts(p.defauts_ponctuels, p.defauts_longs)
          byNumero.set(np, {
            IDdata_bl_tricotbot: 0, lot: props.propositionTricobot!.lot, poids: p.poids, metrage: p.metrage, observation: p.observations, num_piece: np,
            nb_defauts: d?.nbDefauts ?? null, bonification_ml: d?.bonificationMl ?? null,
          })
        }
      }
      // Grouped rolls on the BL (`3510/11+3510/2`, LIVA #1149): when every
      // printed component is an écru of this batch, form the group the way
      // the dyer wrote it (first piece leads) and fill the leader's step.
      const matches: Array<{ rollId: number; hit: typeof data[number] }> = []
      let nextGroups: Record<number, number[]> = groups
      if (canMerge) {
        const ecruByNumero = new Map<string, number>()
        for (const r of baseRolls) {
          const np = (r.numero ?? '').trim()
          if (np) ecruByNumero.set(np, r.id)
        }
        for (const [np, hit] of byNumero) {
          const parts = splitMergedNumero(np)
          if (parts.length < 2) continue
          const ids = parts.map((p) => ecruByNumero.get(p) ?? 0)
          if (ids.some((id) => id === 0)) continue
          const [leader, ...others] = ids
          const merged: Record<number, number[]> = { ...nextGroups }
          const members = [...(merged[leader] ?? [leader])]
          for (const id of others) {
            const absorbed = merged[id] ?? [id]
            delete merged[id]
            for (const m of absorbed) if (!members.includes(m)) members.push(m)
          }
          merged[leader] = members
          nextGroups = merged
          matches.push({ rollId: leader, hit })
        }
        if (nextGroups !== groups) {
          const hidden = new Set<number>()
          for (const [leaderKey, members] of Object.entries(nextGroups)) {
            const leader = Number(leaderKey)
            for (const m of members) if (m !== leader) hidden.add(m)
          }
          setGroups(nextGroups)
          setRows((prev) => {
            const next = { ...prev }
            for (const [leaderKey, members] of Object.entries(nextGroups)) {
              const leader = Number(leaderKey)
              const poidsSum = members.reduce((s, id) => s + (baseById.get(id)?.poidsRef ?? 0), 0)
              next[leader] = {
                ...next[leader],
                poids: poidsSum > 0 ? poidsSum.toFixed(1) : next[leader]?.poids ?? '',
              }
            }
            return next
          })
          // A joined roll is one roll: drop any cut on its pieces.
          setCuts((prev) => {
            const next = { ...prev }
            for (const members of Object.values(nextGroups)) for (const m of members) delete next[m]
            return next
          })
          setCurrentIndex((i) => {
            const visible = baseRolls.filter((r) => !hidden.has(r.id))
            return Math.min(i, Math.max(0, visible.length - 1))
          })
        }
      }
      // Count matches synchronously — the setRows updater below runs
      // lazily, so reading a `filled++` from inside it would still be 0
      // when we build the status message.
      const grouped = new Set(matches.map((m) => m.rollId))
      const hiddenNow = new Set<number>()
      for (const [leaderKey, members] of Object.entries(nextGroups)) {
        const leader = Number(leaderKey)
        for (const m of members) if (m !== leader) hiddenNow.add(m)
      }
      // A roll the BL lists as pieces (`3571/1-1`, `3571/1-2`, …) is cut by
      // Tricobot himself: one piece per BL line, in the BL's order of N.
      // An exact match on the whole roll wins over pieces.
      const nextCuts: Record<number, number[]> = { ...cuts }
      for (const members of Object.values(nextGroups)) for (const m of members) delete nextCuts[m]
      const newPieces: number[] = []
      const matchedRolls = new Set<number>(grouped)
      for (const r of baseRolls) {
        if (hiddenNow.has(r.id) || grouped.has(r.id)) continue
        const np = (r.numero ?? '').trim()
        if (!np) continue
        const hit = byNumero.get(np)
        if (hit) { matches.push({ rollId: r.id, hit }); matchedRolls.add(r.id); continue }
        const pieces = [...byNumero.entries()]
          .filter(([key]) => key.startsWith(`${np}-`) && /^\d+$/.test(key.slice(np.length + 1)))
          .sort(([a], [b]) => Number(a.slice(np.length + 1)) - Number(b.slice(np.length + 1)))
        if (pieces.length === 0) continue
        const extras = [...(nextCuts[r.id] ?? [])]
        while (extras.length < pieces.length - 1) {
          const id = newPieceId()
          extras.push(id)
          newPieces.push(id)
        }
        if (extras.length > 0) nextCuts[r.id] = extras
        pieces.forEach(([, pieceHit], k) => matches.push({ rollId: k === 0 ? r.id : extras[k - 1], hit: pieceHit }))
        matchedRolls.add(r.id)
      }
      setCuts(nextCuts)
      const filled = matchedRolls.size
      const fill: typeof tricobotFill = {}
      for (const { rollId, hit } of matches) {
        const poidsNum = Number(hit.poids)
        const metrageNum = Number(hit.metrage)
        fill[rollId] = {
          piece: (hit.num_piece ?? '').trim(),
          lot: (hit.lot ?? '').trim(),
          ...(poidsNum > 0 ? { poids: poidsNum.toFixed(1) } : {}),
          ...(metrageNum > 0 ? { metrage: metrageNum.toFixed(1) } : {}),
          ...((hit.observation ?? '').trim() ? { observation_sst: (hit.observation ?? '').trim() } : {}),
          ...(hit.nb_defauts != null && hit.bonification_ml != null
            ? { defauts: String(hit.nb_defauts), bonif: String(Number(hit.bonification_ml)).replace('.', ',') }
            : {}),
        }
      }
      setTricobotFill(fill)
      if (filled > 0) {
        setRows((prev) => {
          const next = { ...prev }
          for (const id of newPieces) {
            next[id] = { lot: '', poids: '', metrage: '', observations: '', observation_sst: '', mlNf: '', mlNfMotif: '', defauts: '', bonif: '' }
          }
          for (const { rollId, hit } of matches) {
            const poidsNum = Number(hit.poids)
            const metrageNum = Number(hit.metrage)
            const lotVal = (hit.lot ?? '').trim()
            const obsVal = (hit.observation ?? '').trim()
            next[rollId] = {
              ...next[rollId],
              lot: lotVal || next[rollId].lot,
              poids: poidsNum > 0 ? poidsNum.toFixed(1) : next[rollId].poids,
              metrage: metrageNum > 0 ? metrageNum.toFixed(1) : next[rollId].metrage,
              observation_sst: obsVal || next[rollId].observation_sst,
              // What Tricobot read (#1449): shown as typed, correctable.
              ...(hit.nb_defauts != null && hit.bonification_ml != null
                ? { defauts: String(hit.nb_defauts), bonif: String(Number(hit.bonification_ml)).replace('.', ',') }
                : {}),
            }
          }
          return next
        })
      }
      setTricobotState('done')
      // Counted in tombés de métier: a roll cut into pieces is one roll found.
      const total = baseRolls.length - hiddenNow.size
      const missing = total - filled
      // Rolls still unfilled: a blocked BL naming one of them explains why.
      setNumerosRestants(new Set(
        baseRolls
          .filter((r) => !hiddenNow.has(r.id) && !matchedRolls.has(r.id))
          .map((r) => (r.numero ?? '').trim())
          .filter(Boolean),
      ))
      setTricobotRempli(filled)
      setVue((v) => (v === 'chargement' ? (filled > 0 && !props.ouvrirEnEdition ? 'recap' : 'edition') : v))
      setTricobotMsgError(filled === 0)
      setTricobotMessage(
        filled === 0
          ? `Tricobot n'a trouvé aucun rouleau correspondant dans la base.`
          : missing === 0
            ? `Tricobot a trouvé les ${filled} rouleaux`
            : `Tricobot a trouvé ${filled} rouleau${filled > 1 ? 'x' : ''} sur ${total} · ${missing} restant${missing > 1 ? 's' : ''} à compléter manuellement`,
      )
    } catch (err) {
      setTricobotState('idle')
      setTricobotMsgError(true)
      setTricobotMessage(err instanceof Error ? err.message : 'Erreur Tricobot')
      setVue((v) => (v === 'chargement' ? 'edition' : v))
    }
  }

  // Tricobot runs once on open (the ref survives StrictMode's double effect).
  const tricobotLance = useRef(false)
  useEffect(() => {
    if (tricobotLance.current) return
    tricobotLance.current = true
    void handleTricobotClick()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleSubmit = async () => {
    setError(null)
    setSubmitting(true)
    setDoneCount(0)
    let lastPayload: PiecesPayload | null = null
    const num = (v: string) => {
      const x = Number(v)
      return isNaN(x) ? 0 : x
    }
    try {
      // « Ml non facturés » travel with each roll / piece, only from whoever
      // holds the right — the API 403s otherwise.
      const mlNfBody = (row: BatchReceptionRow) => canEditMlNf && parseMlNonFactures(row.mlNf) > 0
        ? { ml_non_factures: parseMlNonFactures(row.mlNf), ml_non_factures_motif: row.mlNfMotif.trim() }
        : {}
      const postFini = async (body: Record<string, unknown>) =>
        apiFetch<PiecesPayload>(
          `/commandes-sous-traitant/${commandeId}/lignes/${ligne.IDligne_commande_sous_traitant}/pieces/fini`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
        )
      if (isReprise) {
        // Reprise: PATCH each fini roll with the edited values. The server
        // resets IDetat_stock_fini back to 1 (En contrôle) so the visiteur
        // can re-validate after the correction.
        //
        // Couper: the sst sometimes returns a reprise roll cut into pieces.
        // Stock rule (#1135): the existing row KEEPS its numero (same PATCH);
        // every other piece POSTs as a new stock_fini row numbered by the
        // server (`numero_coupe_de` → next free `<base>-N`), carrying the
        // original's source écru plus explicit coloris/magasin overrides.
        const finiById = new Map(finiRolls.map((f) => [f.IDstock_fini, f]))
        for (const step of rolls) {
          const row = rows[step.id]
          const f = finiById.get(step.cutOf ?? step.id)
          if (!row || !f) continue
          if (step.cutOf === undefined || step.piece === 1) {
            lastPayload = await apiFetch<PiecesPayload>(
              `/commandes-sous-traitant/${commandeId}/lignes/${ligne.IDligne_commande_sous_traitant}/pieces/fini/${f.IDstock_fini}`,
              {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  lot: row.lot,
                  poids: num(row.poids),
                  metrage: num(row.metrage),
                  observations: row.observations,
                  observation_sst: row.observation_sst,
                  ...bonificationBody(row),
                  // Reset to En contrôle for re-validation.
                  IDetat_stock_fini: 1,
                }),
              },
            )
            // Ml non facturés changed on a re-received roll: its own journaled route.
            const nfAvant = Number(f.ml_non_factures) || 0
            if (canEditMlNf && (parseMlNonFactures(row.mlNf) !== nfAvant
              || (nfAvant > 0 && row.mlNfMotif.trim() !== (f.ml_non_factures_motif ?? '').trim()))) {
              await saveMlNonFactures(f.IDstock_fini, row.mlNf, row.mlNfMotif, 'rouleau')
            }
          } else {
            lastPayload = await postFini({
              numero: step.numero, // preview only — the server numbers it
              numero_coupe_de: f.IDstock_fini,
              lot: row.lot,
              poids: num(row.poids),
              metrage: num(row.metrage),
              IDstock_ecru: f.IDstock_ecru || 0,
              IDref_fini: f.IDref_fini || idRefFini,
              IDColoris: f.IDColoris || 0,
              IDmagasin: f.IDmagasin || 0,
              observations: row.observations,
              observation_sst: row.observation_sst,
              ...mlNfBody(row),
              ...bonificationBody(row),
            })
          }
          setDoneCount((n) => n + 1)
        }
      } else {
        for (const step of rolls) {
          const row = rows[step.id]
          if (!row) continue
          const body: Record<string, unknown> = {
            lot: row.lot,
            // Every piece of a cut roll points at the same source écru.
            IDstock_ecru: step.cutOf ?? step.id,
            IDref_fini: idRefFini,
            IDmagasin: idMagasin || 0,
            observations: row.observations,
            observation_sst: row.observation_sst,
            // `<base>-N` already fits (base trimmed to 18) for a piece.
            numero: (step.numero || `#${step.id}`).slice(0, 20),
            poids: num(row.poids),
            metrage: num(row.metrage),
            ...mlNfBody(row),
            ...bonificationBody(row),
          }
          // Fusionner: several écru → ONE fini roll numbered as the dyer
          // prints it; the server records every component in
          // stock_fini_source so each piece reads as consumed.
          if (step.members) body.IDstock_ecru_sources = step.members.map((m) => m.id)
          lastPayload = await postFini(body)
          setDoneCount((n) => n + 1)
        }
      }
      // Tricobot's feedback, per BL lot he read. Best effort: the rolls are
      // received, a lost feedback must never look like a failed réception.
      const lotsLus = [...new Set(Object.values(tricobotFill).map((f) => f.lot).filter(Boolean))]
      if (lotsLus.length > 0) {
        apiFetch('/tricobot/bl-reception', {
          method: 'PUT',
          body: JSON.stringify({
            ligneId: ligne.IDligne_commande_sous_traitant,
            lots: lotsLus.map((lot) => ({ lot, corrections: tricobotCorrections.filter((c) => c.lot === lot).map((c) => c.texte) })),
            commentaire: tricobotPourquoi.trim(),
          }),
        })
          // The réception judged his BL point waiting on the order: its card and bubble follow.
          .then(() => {
            queryClient.invalidateQueries({ queryKey: ['tricobot-saisies'] })
            queryClient.invalidateQueries({ queryKey: ['commandes-sst-urgency-counts'] })
            queryClient.invalidateQueries({ queryKey: ['commandes-sst'] })
          })
          .catch((e) => console.warn('[tricobot] feedback not recorded', e))
      }
      // What the person explained about a BL Tricobot left to them: a lesson
      // on that run (no score). Best effort, like the feedback above.
      for (const [runId, texte] of Object.entries(explicationsBl)) {
        if (!texte.trim()) continue
        apiFetch('/tricobot/bl-explication', {
          method: 'POST',
          body: JSON.stringify({ ligneId: ligne.IDligne_commande_sous_traitant, runId, commentaire: texte.trim() }),
        }).catch((e) => console.warn('[tricobot] explanation not recorded', e))
      }
      if (lastPayload) onSuccess(lastPayload)
    } catch (err) {
      // The server's French message when it refuses (e.g. « piece_deja_recue »), not « API 409 ».
      const msg = (err as { body?: { message?: string } }).body?.message
      setError(msg ?? (err instanceof Error ? err.message : 'Erreur'))
    } finally {
      setSubmitting(false)
    }
  }

  if (!current || !currentRow) return null

  // « Ml non facturés »: a € button right of the métrage opens the panel; grey while empty, amber once filled — a filled roll
  // keeps its panel open so the value is never hidden.
  // The current piece's cut weighs more than its écru (warning only).
  const coupeCourante = coupeTropLourde(current.cutOf)
  const mlNfRempli = parseMlNonFactures(currentRow.mlNf) > 0
  const mlNfVisible = mlNfRempli || mlNfOuverts.has(current.id)
  const mlNfButton = canEditMlNf ? (
    <button
      type="button"
      onClick={() => setMlNfOuverts((prev) => {
        const next = new Set(prev)
        if (next.has(current.id)) next.delete(current.id); else next.add(current.id)
        return next
      })}
      title={mlNfRempli ? 'Ml non facturés' : 'Saisir des Ml non facturés (le métrage reste le métrage réel)'}
      className={cn(
        'h-8 w-8 flex-shrink-0 rounded-md flex items-center justify-center transition-colors cursor-pointer border',
        mlNfRempli
          ? 'border-amber-300 bg-amber-50 text-amber-600 hover:bg-amber-100'
          : mlNfVisible
            ? 'border-amber-300 bg-white text-amber-600'
            : 'border-input bg-white text-muted-foreground hover:text-amber-600 hover:bg-amber-50',
      )}
    >
      <BadgeEuro className="h-4 w-4" />
    </button>
  ) : null

  // ── BLs beside the rolls ──
  // Only the BLs naming one of the dialog's rolls (a line receives several lots
  // over time; an older lot's BL is not this réception's).
  const numerosDuDialog = new Set(baseRolls.flatMap((r) => numerosEcruDuBl(r.numero ?? '')))
  const blsDuLot = (blsQuery.data?.bls ?? []).filter((b) =>
    b.pieces.some((pc) => numerosEcruDuBl(pc.numero).some((n) => numerosDuDialog.has(n))))
  const restantsBase = numerosRestants ? new Set([...numerosRestants].flatMap(numerosEcruDuBl)) : null
  const blsBloques = restantsBase
    ? blsDuLot.filter((b) => b.bloque && b.pieces.some((pc) => numerosEcruDuBl(pc.numero).some((n) => restantsBase.has(n))))
    : []
  const docsBl = blsDuLot.flatMap((b) => b.fichiers.map((f) => ({ key: `${b.runId}:${f.n}`, bl: b, fichier: f })))
  const docActif = docsBl.find((d) => d.key === blActif) ?? docsBl[0] ?? null
  // « Aucun rouleau » says nothing a blocked BL's reasoning does not say better.
  const messageTricobot = tricobotMsgError && blsBloques.length > 0 ? null : tricobotMessage
  const article = [ligne.ref_label, ligne.colori_reference].filter(Boolean).join(' - ')

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !submitting) onClose() }}>
      {/* §18.D banded dialog: navy band, zinc body, zinc footer. Left: the
          rolls (Tricobot's proposal, or the roll-by-roll editor); right: the
          BL as Tricobot read it, like the email dialog's preview (§32). */}
      <DialogContent className="max-w-6xl w-[94vw] h-[88vh] p-0 border-0 bg-primary overflow-hidden flex flex-col">
        <div className="flex-shrink-0 flex items-center gap-2.5 border-b-2 border-gold bg-primary px-4 py-2.5 rounded-t-lg">
          <div className="h-8 w-8 flex-shrink-0 rounded-lg flex items-center justify-center shadow-sm bg-gold text-gold-foreground">
            <FiniRollIcon className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-heading font-bold tracking-tight truncate text-primary-foreground">
              {isReprise
                ? `Réceptionner la reprise · ${finiCount} rouleau${finiCount > 1 ? 'x' : ''}`
                : `Réceptionner ${finiCount} rouleau${finiCount > 1 ? 'x' : ''}`}
            </h2>
            <p className="text-xs text-white/70 truncate tabular-nums">
              {article}
            </p>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-white/80 hover:bg-white/15 hover:text-white"
              title="Fermer"
              onClick={onClose}
              disabled={submitting}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="flex-1 min-h-0 flex bg-zinc-100">
          {/* ── Left: the rolls ── */}
          <div className="flex-1 min-w-0 flex flex-col md:border-r md:border-border/60">
            {(!!messageTricobot || blsBloques.length > 0) && (
              <div className="flex-shrink-0 px-4 pt-4 space-y-2">
                {/* Tricobot speaks next to what he says (his tile left the band,
                    2026-11-04); a failed run is retried from here. */}
                {!!messageTricobot && (
                  // Same speech as Former Tricobot (TricobotRetour.tsx): the
                  // mascot, his words in a bubble pointing at him.
                  <div className="flex items-end gap-2.5">
                    <TricobotMascot className="h-14 w-14 flex-shrink-0 -mb-1" />
                    <div className={cn(
                      // Raised to his head, not his feet: the corner points at his mouth.
                      'min-w-0 flex-1 mb-6 rounded-xl rounded-bl-none border px-3 py-2 flex items-center gap-2',
                      tricobotMsgError ? 'border-destructive/30 bg-destructive/5' : 'border-green-600/25 bg-green-50',
                    )}>
                      <p className={cn('text-sm font-medium', tricobotMsgError ? 'text-destructive' : 'text-green-800')}>
                        {messageTricobot}
                      </p>
                      {tricobotState === 'idle' && (
                        <Button variant="outline" size="sm" className="h-7 px-2 text-xs ml-auto bg-white" onClick={handleTricobotClick}>
                          <RotateCcw className="h-3.5 w-3.5 mr-1" />Relancer Tricobot
                        </Button>
                      )}
                    </div>
                  </div>
                )}
                {blsBloques.map((b) => (
                  <TricobotBlBloqueNote
                    key={b.runId}
                    bl={b}
                    explication={explicationsBl[b.runId] ?? ''}
                    onExplication={(v) => setExplicationsBl((prev) => ({ ...prev, [b.runId]: v }))}
                  />
                ))}
              </div>
            )}

            {vue === 'chargement' && (
              <div className="flex-1 flex flex-col items-center justify-center gap-2 text-muted-foreground">
                <Loader2 className="h-8 w-8 animate-spin text-accent" />
                <p className="text-sm">Tricobot lit le BL…</p>
              </div>
            )}

            {vue === 'recap' && (
              <div className="flex-1 min-h-0 flex flex-col px-4 pt-4 pb-3 gap-2">
                {/* Same header line in both views: one gold button that switches
                    role at the same place (Éditer / Terminer l'édition). */}
                <div className="flex-shrink-0 flex items-center gap-2 min-h-9">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">
                    {finiCount} rouleau{finiCount > 1 ? 'x' : ''} à réceptionner
                  </p>
                  <Button
                    variant="gold"
                    size="sm"
                    className="ml-auto"
                    onClick={() => setVue('edition')}
                    title="Parcourir et modifier les rouleaux un par un"
                  >
                    <Pencil className="h-3.5 w-3.5 mr-1.5" />Éditer la réception
                  </Button>
                </div>
                <div className="flex-1 min-h-0 overflow-auto scrollbar-transparent">
                  {/* The shared roll table (same as the drawer and Clients ›
                      Commandes); a row opens that roll in the editor. */}
                  <RollTable
                    rolls={finiPreview.map((e) => ({ ...e, id: e.ecruId, numero: e.numero, lot: e.lot || null }))}
                    kind="fini"
                    onRowClick={(e) => { goTo(e.wizardIndex); setVue('edition') }}
                    numeroExtra={(e) => (
                      <>
                        {e.piece > 0 && <span title="Pièce d'une coupe" className="inline-flex flex-shrink-0"><Scissors className="h-3 w-3 text-accent" /></span>}
                        {e.merged > 0 && <span title={`${e.merged} pièces fusionnées`} className="inline-flex flex-shrink-0"><Merge className="h-3 w-3 text-accent" /></span>}
                        <HorsRefBadge fils={e.horsRef} />
                      </>
                    )}
                    columns={[{
                      key: 'defaut', header: 'Défaut / commentaire', cell: (e) => {
                        const row = rows[e.ecruId]
                        const defaut = row?.observation_sst.trim() ?? ''
                        const obs = row?.observations.trim() ?? ''
                        const bonif = bonificationAffichee(row)
                        return (
                          <span className="flex flex-col gap-0.5 min-w-0">
                            {!!defaut && (
                              <span className="flex items-center gap-1 text-red-700 min-w-0" title={defaut}>
                                <AlertTriangle className="h-3 w-3 flex-shrink-0" /><span className="truncate">{defaut}</span>
                              </span>
                            )}
                            {/* Défauts + bonification (#1449): information, never red. */}
                            {(bonif.nb > 0 || bonif.ml > 0) && (
                              <span className="pl-4 text-[11px] text-muted-foreground tabular-nums" title="10 cm par défaut, la longueur d'un défaut long (charte France Tissu Maille)">
                                {bonif.nb} défaut{bonif.nb > 1 ? 's' : ''} · bonif. {fmtNum(bonif.ml, 2)} Ml
                              </span>
                            )}
                            {!!obs && (
                              <span className="flex items-center gap-1 text-blue-700 min-w-0" title={obs}>
                                <MessageSquare className="h-3 w-3 flex-shrink-0" /><span className="truncate">{obs}</span>
                              </span>
                            )}
                          </span>
                        )
                      },
                    }]}
                    action={(e) => (e.complete
                      ? <span title="Rouleau complet"><CheckCircle2 className="h-4 w-4 text-green-600" /></span>
                      : <span title="Lot et métrage requis"><AlertCircle className="h-4 w-4 text-amber-600" /></span>)}
                  />
                </div>
              </div>
            )}

            {vue === 'edition' && (<>
            {/* « Terminer l'édition » saves nothing (« Réceptionner » does):
                it goes back to the table, so it never reads « Valider ». No
                table to go back to when Tricobot filled nothing. */}
            <div className="flex-shrink-0 px-4 pt-4 flex items-center gap-2 min-h-9">
              <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold tabular-nums">
                {Object.keys(tricobotFill).length > 0 ? 'Édition · ' : ''}rouleau {safeIndex + 1} / {rolls.length}
              </p>
              {Object.keys(tricobotFill).length > 0 && (
                <>
                  <Badge className="bg-accent text-accent-foreground gap-1 shadow-sm text-[10px] py-0">
                    <Pencil className="h-3 w-3" />Mode édition
                  </Badge>
                  <Button
                    variant="gold"
                    size="sm"
                    className="ml-auto"
                    onClick={() => setVue('recap')}
                    title="Revenir au tableau des rouleaux (rien n'est enregistré avant « Réceptionner »)"
                  >
                    <Check className="h-3.5 w-3.5 mr-1.5" />Terminer l'édition
                  </Button>
                </>
              )}
            </div>
        {/* Batch fields */}
        {/* Editor card for the current roll. Référence fini + Magasin are
            no longer surfaced as user inputs — `idRefFini` defaults to
            `ligne.IDreference` (the line's target ref) and `idMagasin`
            stays 0; both apply implicitly to every reception in the batch. */}
        <div className="flex-shrink-0 px-4 pt-2">
          <div className="rounded-lg border-l-4 border-l-accent/70 border border-border/60 bg-card p-3 shadow-sm space-y-3">
            {/* One header line: the roll, its écru facts, its actions, and the
                ‹ N / M › navigation (Entrée in the métrage = next roll). */}
            <div className="flex items-center gap-2 min-w-0">
              <div className={cn(
                'h-7 w-7 rounded-md flex items-center justify-center flex-shrink-0',
                current.members ? 'bg-accent/15' : 'bg-zinc-100',
              )}>
                {current.members
                  ? <Merge className="h-4 w-4 text-accent" />
                  : <TmRollIcon className="h-4 w-4 text-muted-foreground" />}
              </div>
              <div className="min-w-0 flex-1 flex items-baseline gap-1.5">
                <span className="text-sm font-semibold truncate flex-shrink-0 max-w-[55%]">
                  {current.numero || `#${current.id}`}
                </span>
                <span className={cn(
                  'text-[11px] tabular-nums truncate',
                  current.cutOf !== undefined && coupeCourante ? 'text-amber-700 font-medium' : 'text-muted-foreground',
                )}>
                  {current.members
                    // Grouped roll: the pieces the dyer joined + the écru sum,
                    // which the BL weight should match to the 100 g.
                    ? `${current.members.length} pièces : ${current.members.map((m) => m.numero || `#${m.id}`).join(' + ')}${current.poidsRef ? ` · écru ${fmtNum(current.poidsRef, 1)} kg` : ''}`
                    : current.cutOf !== undefined
                      // A piece of a cut roll: which piece, and how the pieces'
                      // weights add up against the roll they come from.
                      ? `pièce ${current.piece}/${current.pieceCount} de ${current.baseNumero}${current.poidsRef ? ` · ${fmtNum(poidsCoupes.get(current.cutOf)?.total ?? 0, 1)} / ${fmtNum(current.poidsRef, 1)} kg ${isReprise ? 'rouleau' : 'écru'}` : ''}`
                      : [
                          current.lot ? `lot ${isReprise ? 'actuel' : 'écru'} ${current.lot}` : null,
                          current.poidsRef ? `${isReprise ? 'actuel' : 'écru'} ${fmtNum(current.poidsRef, 1)} kg` : null,
                        ].filter(Boolean).join(' · ')}
                </span>
              </div>
              {current.cutOf !== undefined && (current.piece ?? 1) > 1 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive flex-shrink-0"
                  onClick={() => removePiece(current.cutOf!, current.id)}
                  title="Retirer cette pièce de la coupe"
                >
                  <X className="h-3.5 w-3.5 mr-1" />
                  Retirer
                </Button>
              )}
              {current.members && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive flex-shrink-0"
                  onClick={() => ungroup(current.id)}
                  title="Annuler la fusion : chaque pièce redevient un rouleau"
                >
                  <X className="h-3.5 w-3.5 mr-1" />
                  Séparer
                </Button>
              )}
              {/* Couper appends a piece of this roll to the list (`<numero>-1`,
                  `-2`, …), each piece then an ordinary step. Create mode POSTs
                  every piece; reprise PATCHes the existing roll into piece 1
                  and POSTs the others (see handleSubmit). A joined roll is one
                  roll: no cut on a group. */}
              {!current.members && (
                <button
                  type="button"
                  onClick={() => cutRoll(current.cutOf ?? current.id)}
                  title={current.cutOf !== undefined
                    ? `Ajouter une pièce à ${current.baseNumero}`
                    : "Le rouleau a été coupé par l'ennoblisseur : ajouter une pièce à la liste"}
                  className="flex items-center gap-1.5 h-7 flex-shrink-0 rounded-md border border-border/60 bg-white px-2 text-xs font-medium text-muted-foreground transition-colors hover:border-accent/40 hover:text-accent"
                >
                  <Scissors className="h-3.5 w-3.5" />
                  {current.cutOf !== undefined ? 'Ajouter une pièce' : 'Couper'}
                </button>
              )}
              {rolls.length > 1 && (
                <div className="flex items-center gap-0.5 flex-shrink-0 pl-1 border-l border-border/60">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    onClick={() => { goTo(safeIndex - 1); focusMetrageNextTick() }}
                    disabled={!canPrev}
                    title="Rouleau précédent"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <span className="text-xs tabular-nums text-muted-foreground min-w-[2.5rem] text-center">
                    {safeIndex + 1} / {rolls.length}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    onClick={() => { goTo(safeIndex + 1); focusMetrageNextTick() }}
                    disabled={!canNext}
                    title="Rouleau suivant (Entrée dans le métrage)"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              )}
            </div>

            {/* Lot, poids, métrage on one line: the three figures of the BL. */}
            <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2">
              <LabeledInput
                label="Lot"
                value={currentRow.lot}
                onChange={(v) => updateCurrent({ lot: v })}
                autoFocus
              />
              <LabeledInput
                label="Poids (kg)"
                type="number"
                value={currentRow.poids}
                onChange={(v) => updateCurrent({ poids: v })}
              />
              <div className="flex items-end gap-1.5">
                <div className="flex-1 min-w-0">
                  <LabeledInput
                    label="Métrage (Ml)"
                    type="number"
                    value={currentRow.metrage}
                    onChange={(v) => updateCurrent({ metrage: v })}
                    inputRef={metrageInputRef}
                    onEnter={canNext ? () => { goTo(safeIndex + 1); focusMetrageNextTick() } : undefined}
                  />
                </div>
                {mlNfButton}
              </div>
            </div>

            {/* The pieces of a cut roll weigh more than its écru: warn,
                never block (the dyed roll is often heavier). */}
            {coupeCourante && (
              <p className="flex items-start gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
                <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
                <span>
                  Les pièces de {coupeCourante.numero} pèsent {fmtNum(coupeCourante.total, 1)} kg
                  pour {fmtNum(coupeCourante.reference, 1)} kg {isReprise ? 'de rouleau' : "d'écru"} : vérifiez les poids.
                </span>
              </p>
            )}

            {/* Ml non facturés — opened by the € button. Keep the métrage the
                dyer measured; type here what the client will not pay. */}
            {canEditMlNf ? mlNfVisible && (
              <div className="rounded-md border border-amber-300/60 bg-amber-50/50 px-2.5 py-2 space-y-1">
                <label className="text-[10px] font-medium text-amber-800 flex items-center gap-1">
                  <BadgeEuro className="h-3 w-3" />
                  Ml non facturés : le métrage reste le métrage réel
                </label>
                <MlNonFacturesInputs
                  compact
                  ml={currentRow.mlNf}
                  motif={currentRow.mlNfMotif}
                  onMl={(v) => updateCurrent({ mlNf: v })}
                  onMotif={(v) => updateCurrent({ mlNfMotif: v })}
                />
              </div>
            ) : parseMlNonFactures(currentRow.mlNf) > 0 ? (
              <MlNonFacturesMention ml={parseMlNonFactures(currentRow.mlNf)} motif={currentRow.mlNfMotif} />
            ) : null}

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[10px] font-medium text-blue-700 flex items-center gap-1">
                  <MessageSquare className="h-3 w-3" />
                  Commentaire (visible par le client)
                </label>
                <textarea
                  value={currentRow.observations}
                  onChange={(e) => updateCurrent({ observations: e.target.value })}
                  rows={2}
                  className="w-full rounded-md border border-blue-300 bg-white ring-1 ring-blue-100 px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-400 resize-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-medium text-red-700 flex items-center gap-1">
                  <AlertTriangle className="h-3 w-3" />
                  Défaut signalé par l'ennoblisseur
                </label>
                <textarea
                  value={currentRow.observation_sst}
                  onChange={(e) => updateCurrent({ observation_sst: e.target.value })}
                  rows={2}
                  className="w-full rounded-md border border-red-300 bg-white ring-1 ring-red-100 px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-red-400 resize-none"
                />
                {/* Défauts + bonification (LIVA #1449): read from the note above
                    (charte France Tissu Maille), typed only to correct it. */}
                <BonificationInputs row={currentRow} onChange={updateCurrent} />
              </div>
            </div>
          </div>
        </div>

        {/* Bottom roll list — compact summary, click-to-jump */}
        <div className="flex-1 min-h-0 flex flex-col border-t border-border/60 mt-4">
          <div className="flex-shrink-0 px-4 pt-3 pb-0.5 flex items-center justify-between gap-2">
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">
              {finiCount > 1 ? `Les ${finiCount} rouleaux finis` : 'Le rouleau fini'}
            </p>
            {canMerge && rolls.length > 1 && (
              <p className="text-[10px] text-muted-foreground truncate" title="L'ennoblisseur a cousu plusieurs pièces en un seul rouleau : fusionnez-les pour saisir un seul poids et un seul métrage.">
                Ctrl + clic ou Maj + clic pour fusionner des pièces en un rouleau
              </p>
            )}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-4 pt-1 pb-3 space-y-1 scrollbar-transparent">
            {finiPreview.map((e, idx) => {
              const isCurrent = e.wizardIndex === safeIndex
              const isVisited = visited.has(e.ecruId)
              const hasData =
                e.lot.length > 0 || e.metrage > 0 || e.hasObs || e.hasDef
              // A row can be merged INTO the current step when it is another
              // step of a create batch (a piece of a cut roll is not a whole piece).
              const mergeable = canMerge && !isCurrent && e.piece === 0 && current?.cutOf === undefined && !!current
              return (
                <div
                  key={e.key}
                  role="button"
                  tabIndex={0}
                  onClick={(ev) => handlePreviewClick(e.wizardIndex, e.ecruId, ev)}
                  onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); goTo(e.wizardIndex) } }}
                  title={mergeable ? 'Clic : ouvrir · Ctrl + clic : fusionner avec le rouleau en cours · Maj + clic : fusionner la plage' : undefined}
                  className={cn(
                    'group/row w-full rounded-md border bg-card p-2 text-left text-xs flex items-center gap-2 transition-colors cursor-pointer select-none',
                    isCurrent
                      ? 'border-accent ring-1 ring-accent shadow-[inset_3px_0_0_0_rgb(242_184_10)]'
                      : 'border-border/60 hover:border-accent/40',
                    fusionSurvol !== null && (isCurrent || e.ecruId === fusionSurvol)
                      && 'outline-dashed outline-2 outline-offset-2 outline-accent',
                  )}
                >
                  <div className={cn(
                    'h-5 w-5 rounded-full flex items-center justify-center flex-shrink-0 text-[10px] font-semibold tabular-nums',
                    isCurrent ? 'bg-accent text-accent-foreground'
                      : e.complete ? 'bg-accent/15 text-accent'
                      : isVisited ? 'bg-zinc-200 text-foreground'
                      : 'bg-zinc-100 text-muted-foreground'
                  )}>
                    {e.complete && !isCurrent ? <Check className="h-3 w-3" /> : idx + 1}
                  </div>
                  <span className="font-semibold truncate flex-shrink-0 max-w-[170px] flex items-center gap-1">
                    {e.piece > 0 && (
                      <Scissors className="h-3 w-3 text-accent flex-shrink-0" />
                    )}
                    {e.merged > 0 && (
                      <Merge className="h-3 w-3 text-accent flex-shrink-0" />
                    )}
                    {e.numero}
                  </span>
                  <div className="flex items-center gap-2 tabular-nums text-muted-foreground min-w-0 flex-1 truncate">
                    {e.merged > 0 && <span className="text-accent">{e.merged} pièces</span>}
                    {e.lot && <span className="truncate">{e.merged > 0 ? '· ' : ''}lot {e.lot}</span>}
                    {e.poids > 0 && (
                      <span className={cn(e.tropLourd && 'text-amber-700 font-medium')} title={e.tropLourd ? "Les pièces de cette coupe pèsent plus que l'écru" : undefined}>
                        · {fmtNum(e.poids, 1)} kg
                      </span>
                    )}
                    {e.metrage > 0 && <span>· {fmtNum(e.metrage, 1)} Ml</span>}
                    {!hasData && e.merged === 0 && <span className="italic">· en attente</span>}
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <HorsRefBadge fils={e.horsRef} />
                    {e.hasObs && <MessageSquare className="h-3 w-3 text-blue-600" />}
                    {e.hasDef && <AlertTriangle className="h-3 w-3 text-red-600" />}
                    {e.merged > 0 && (
                      <button
                        type="button"
                        onClick={(ev) => { ev.stopPropagation(); ungroup(e.ecruId) }}
                        title="Annuler la fusion"
                        className="h-5 w-5 rounded flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                    {mergeable && (
                      // The mouse / touch way to Ctrl + clic: names the roll it
                      // merges into, and outlines both while hovered.
                      <button
                        type="button"
                        onClick={(ev) => { ev.stopPropagation(); setFusionSurvol(null); mergeInto(current!.id, [e.ecruId]) }}
                        onMouseEnter={() => setFusionSurvol(e.ecruId)}
                        onMouseLeave={() => setFusionSurvol(null)}
                        onFocus={() => setFusionSurvol(e.ecruId)}
                        onBlur={() => setFusionSurvol(null)}
                        title={`Fusionner avec ${current!.numero || 'le rouleau en cours'}`}
                        aria-label={`Fusionner avec ${current!.numero || 'le rouleau en cours'}`}
                        className="h-6 w-6 flex-shrink-0 rounded-md flex items-center justify-center text-muted-foreground opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 transition-all hover:bg-accent/10 hover:text-accent"
                      >
                        <Merge className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
            </>)}
          </div>

          {/* ── Right: the BL Tricobot read (hidden below md, the rolls win) ── */}
          <div className="hidden md:flex w-[46%] flex-shrink-0 flex-col bg-zinc-200/50">
            {docsBl.length > 1 && (
              <div className="flex-shrink-0 flex flex-wrap gap-1 border-b border-border/60 p-1">
                {docsBl.map((d) => (
                  <button
                    key={d.key}
                    type="button"
                    onClick={() => setBlActif(d.key)}
                    className={cn(
                      'flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer',
                      d.key === docActif?.key ? 'bg-accent text-accent-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent/10',
                    )}
                  >
                    <FileText className="h-3.5 w-3.5" />
                    BL {d.bl.bordereau || '?'}{d.bl.fichiers.length > 1 ? ` (${d.fichier.n + 1})` : ''}
                  </button>
                ))}
              </div>
            )}
            {docActif ? (
              <>
                <div className="flex-shrink-0 px-3 py-2 text-xs text-muted-foreground flex items-center gap-1.5 min-w-0">
                  <FileText className="h-3.5 w-3.5 flex-shrink-0" />
                  <span className="truncate">BL {libelleBl(docActif.bl)}</span>
                  {docActif.bl.bloque && (
                    <span className="ml-auto flex-shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 py-0 text-[10px] font-medium text-amber-800">
                      non saisi par Tricobot
                    </span>
                  )}
                </div>
                <div className="flex-1 min-h-0 mx-3 mb-3 rounded-lg border border-border/60 bg-zinc-50 overflow-hidden">
                  <iframe
                    key={docActif.key}
                    src={`${API_URL}/tricobot/bl-pdf?ligneId=${ligne.IDligne_commande_sous_traitant}&runId=${encodeURIComponent(docActif.bl.runId)}&n=${docActif.fichier.n}#view=FitH`}
                    className="w-full h-full"
                    title={`BL ${docActif.bl.bordereau}`}
                  />
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center gap-2 text-muted-foreground px-6 text-center">
                {blsQuery.isLoading
                  ? <Loader2 className="h-6 w-6 animate-spin text-accent" />
                  : <>
                      <FileText className="h-12 w-12 opacity-30" />
                      <p className="text-sm">Aucun BL lu par Tricobot pour ces rouleaux</p>
                    </>}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex-shrink-0 px-4 py-3 border-t border-border/60 bg-zinc-200 rounded-b-lg">
          {tricobotCorrections.length > 0 && (
            <div className="mb-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-[11px]">
              <div className="flex items-start gap-1.5">
                <TricobotMascot className="h-5 w-5 flex-shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-destructive">
                    Vous corrigez Tricobot sur {tricobotCorrections.length} valeur{tricobotCorrections.length > 1 ? 's' : ''} — il s’en servira pour s’améliorer.
                  </p>
                  <p className="text-muted-foreground truncate" title={tricobotCorrections.map((c) => c.texte).join('\n')}>
                    {tricobotCorrections.map((c) => c.texte).join(' · ')}
                  </p>
                  <input
                    type="text"
                    value={tricobotPourquoi}
                    onChange={(e) => setTricobotPourquoi(e.target.value)}
                    placeholder="Pourquoi ? (facultatif) — ex. le BL MATEL donne le poids brut"
                    className="mt-1.5 w-full h-7 px-2 text-xs rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                </div>
              </div>
            </div>
          )}
          {!!error && (
            <div className="mb-2 flex items-start gap-1.5 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
              <span className="break-all">{error}</span>
            </div>
          )}
          {!!mlNfErreur && (
            <div className="mb-2 flex items-start gap-1.5 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
              <span>{mlNfErreur}</span>
            </div>
          )}
          {/* Warning only — the réception stays possible. */}
          {coupesTropLourdes.length > 0 && (
            <div className="mb-2 flex items-start gap-1.5 text-xs text-amber-700">
              <AlertTriangle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
              <span>
                Pièces plus lourdes que {isReprise ? 'le rouleau' : "l'écru"} :{' '}
                {coupesTropLourdes.map((c) => `${c.numero} (${fmtNum(c.total, 1)} / ${fmtNum(c.reference, 1)} kg)`).join(', ')}
              </span>
            </div>
          )}
          <div className="flex items-center gap-3">
            <div className="flex flex-col items-start text-xs tabular-nums leading-tight">
              <span className="font-semibold">
                Total : {fmtNum(totalMetrage, 1)} Ml
                {totalBonification > 0 && (
                  <span className="font-normal text-muted-foreground"> dont {fmtNum(totalBonification, 2)} Ml de bonification</span>
                )}
              </span>
              <span className={cn(
                'text-[11px]',
                allRowsComplete ? 'text-muted-foreground' : 'text-amber-700',
              )}>
                {completeCount} / {finiCount} rouleau{finiCount > 1 ? 'x' : ''} complet{completeCount > 1 ? 's' : ''}
              </span>
            </div>
            <div className="ml-auto flex gap-2">
              <Button variant="outline" onClick={onClose} disabled={submitting}>Annuler</Button>
              <Button
                onClick={handleSubmit}
                disabled={!canSubmit}
                title={!allRowsComplete ? 'Chaque rouleau doit avoir un lot et un métrage' : undefined}
              >
                {submitting
                  ? `Enregistrement... (${doneCount}/${finiCount})`
                  : isReprise
                    ? `Réceptionner la reprise · ${finiCount} rouleau${finiCount > 1 ? 'x' : ''}`
                    : `Réceptionner ${finiCount} rouleau${finiCount > 1 ? 'x' : ''}`}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// Picker dialog for the "+ Affecter" affordance on the Affectés section of
// the ennoblisseur PiecesDrawer. Lets the user multi-select compatible
// écru rolls from `ecruAvailable` and link them in one batch via
// `onBulkLink`. The parent's `linkEcruMut` is invoked once per id (small
// N — operators typically pick 1-5 rolls at a time).
function LinkEcruDialog({
  available, sousTraitantNom, onBulkLink, onClose,
}: {
  available: StockEcruLite[]
  /** Sst name appended to the subtitle ("disponibles chez MATEL"). The
   *  picker is scoped to rolls whose IDmagasin equals this sst's id, so
   *  surfacing the name avoids ambiguity ("64 disponibles … where?"). */
  sousTraitantNom: string | null | undefined
  onBulkLink: (ids: number[]) => Promise<void>
  onClose: () => void
}) {
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Anchor for Shift+click range selection (same pattern as PiecesDrawer's
  // Affectés tab — lastSelectedEcruIdRef). Set on every plain click, kept
  // stable across Shift+clicks so the range always extends from the same
  // anchor (OS file-manager convention).
  const lastSelectedRef = useRef<number | null>(null)
  // Free-text search over the piece number and the lot (#1140). The API
  // returns the COMPLETE list of unaffected rolls at the magasin (no cap),
  // so a client-side filter is exact here — unlike the transfer picker,
  // whose /available is capped at 200 rows and must search server-side.
  const [search, setSearch] = useState('')

  // Pieces in ascending numero order, numeric-aware ("3570/8" < "3570/10"),
  // instead of the API's date_saisie DESC — the operator reads OF numbers,
  // and mixed OFs made the list unusable to scan (#1140).
  const sorted = useMemo(() => available.slice().sort(byNumeroAsc), [available])
  // A piece reserved for another article than this dyeing is refused by the
  // route (#1261): greyed here with the way out, instead of a failed click.
  const bloquee = (r: StockEcruLite): string | undefined => (r.reservation_hors_teinture
    ? `Réservée à ${r.client_nom ?? 'un client'}${r.commande_numero ? ` (commande N° ${r.commande_numero})` : ''} pour un autre article ou coloris : retirez la réservation depuis la commande client`
    : undefined)
  // Pieces reserved for another article are hidden by default (they cannot
  // be affected here until the client order releases them); a tick shows
  // them, greyed (decision Vincent 2026-11-04, like Transferts' 2e choix #1119).
  const [voirReserveesAilleurs, setVoirReserveesAilleurs] = useState(false)
  const nbReserveesAilleurs = useMemo(() => sorted.filter((r) => !!r.reservation_hors_teinture).length, [sorted])
  const visible = useMemo(() => {
    const base = voirReserveesAilleurs ? sorted : sorted.filter((r) => !r.reservation_hors_teinture)
    const q = foldSearch(search)
    if (!q) return base
    return base.filter((r) =>
      foldSearch(r.numero ?? '').includes(q) || foldSearch(r.lot ?? '').includes(q),
    )
  }, [sorted, search, voirReserveesAilleurs])

  // The selection is always a subset of the rows on screen (#1120 rule,
  // shared with the transfer picker): narrowing the search drops the
  // rolls that left the list, so the footer count and Affecter never
  // carry rolls the user no longer sees. pruneSelection returns the same
  // Set when nothing changed, so this never loops.
  const choisissables = useMemo(() => visible.filter((r) => !bloquee(r)), [visible])
  useEffect(() => {
    setSelected((prev) => pruneSelection(prev, choisissables.map((r) => r.IDstock_ecru)))
  }, [choisissables])

  const totalKg = visible
    .filter((r) => selected.has(r.IDstock_ecru))
    .reduce((s, r) => s + (Number(r.poids) || 0), 0)
  const allSelected = choisissables.length > 0 && choisissables.every((r) => selected.has(r.IDstock_ecru))

  const selectAll = () => {
    setSelected(new Set(choisissables.map((r) => r.IDstock_ecru)))
    lastSelectedRef.current = choisissables[choisissables.length - 1]?.IDstock_ecru ?? null
  }
  const clearSelection = () => {
    setSelected(new Set())
    lastSelectedRef.current = null
  }

  const handleToggle = (id: number, shiftKey: boolean) => {
    // A range runs over the pickable rows only (§44).
    const ids = choisissables.map((r) => r.IDstock_ecru)
    const anchor = lastSelectedRef.current
    // Shift+click: extend the selection from the anchor to the clicked row.
    // The anchor stays put so successive Shift+clicks keep the range based
    // on the original starting point — matches OS file-manager behaviour.
    if (shiftKey && anchor !== null && anchor !== id) {
      const a = ids.indexOf(anchor)
      const b = ids.indexOf(id)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        setSelected((prev) => {
          const next = new Set(prev)
          const deselect = prev.has(id) // clicked end already selected → clear the range (§44)
          for (let i = lo; i <= hi; i++) { if (deselect) next.delete(ids[i]); else next.add(ids[i]) }
          return next
        })
        return
      }
    }
    // Plain click — toggle and become the new anchor.
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
    lastSelectedRef.current = id
  }

  const handleSubmit = async () => {
    setError(null)
    setBusy(true)
    try {
      await onBulkLink(Array.from(selected))
      onClose()
    } catch (e: any) {
      // The server's French reason (e.g. a piece reserved for another
      // article, LIVA #1261) beats « API 409 ».
      setError(e?.body?.message ?? (e instanceof Error ? e.message : 'Erreur'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      {/* §18.D banded dialog (navy band, zinc body, zinc footer) over the
          shared roll table, like the réception dialog. */}
      <DialogContent className="max-w-3xl w-[92vw] h-[80vh] p-0 border-0 bg-primary overflow-hidden flex flex-col">
        <div className="flex-shrink-0 flex items-center gap-2.5 border-b-2 border-gold bg-primary px-4 py-2.5 rounded-t-lg">
          <div className="h-8 w-8 flex-shrink-0 rounded-lg flex items-center justify-center shadow-sm bg-gold text-gold-foreground">
            <TmRollIcon className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-heading font-bold tracking-tight truncate text-primary-foreground">
              Affecter des rouleaux écru
            </h2>
            <p className="text-xs text-white/70 truncate tabular-nums">
              {available.length - nbReserveesAilleurs} rouleau{available.length - nbReserveesAilleurs > 1 ? 'x' : ''} disponible{available.length - nbReserveesAilleurs > 1 ? 's' : ''}
              {sousTraitantNom && ` chez ${sousTraitantNom}`}
              {nbReserveesAilleurs > 0 && ` · ${nbReserveesAilleurs} réservé${nbReserveesAilleurs > 1 ? 's' : ''} à un autre article`}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 flex-shrink-0 text-white/80 hover:bg-white/15 hover:text-white"
            title="Fermer"
            onClick={onClose}
            disabled={busy}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 min-h-0 flex flex-col bg-zinc-100">
          {available.length > 0 && (
            // The same search the transfer picker opens on: a piece number
            // typed here finds its row instead of being scrolled for.
            <div className="flex-shrink-0 px-4 pt-4 pb-2 flex items-center gap-3">
              <div className="relative flex-1 min-w-0">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Rechercher un n° de pièce ou un lot…"
                  autoFocus
                  disabled={busy}
                  className="w-full h-9 pl-9 pr-3 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
              {nbReserveesAilleurs > 0 && (
                <label className="flex items-center gap-2 text-sm cursor-pointer select-none flex-shrink-0">
                  <input
                    type="checkbox"
                    checked={voirReserveesAilleurs}
                    onChange={(e) => setVoirReserveesAilleurs(e.target.checked)}
                    className="h-4 w-4 rounded border-input text-accent focus:ring-2 focus:ring-ring cursor-pointer"
                  />
                  <span>Afficher les {nbReserveesAilleurs} réservés à un autre article</span>
                </label>
              )}
            </div>
          )}

          <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-4 pt-1 scrollbar-transparent">
            {available.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                <TmRollIcon className="h-12 w-12 mb-2 opacity-40" />
                <p className="text-sm">Aucun rouleau écru disponible pour cette référence</p>
              </div>
            ) : visible.length === 0 && search.trim() === '' ? (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground text-center">
                <TmRollIcon className="h-12 w-12 mb-2 opacity-40" />
                <p className="text-sm">Aucun rouleau affectable : les {nbReserveesAilleurs} présents sont réservés à un autre article</p>
              </div>
            ) : visible.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                <Search className="h-12 w-12 mb-2 opacity-40" />
                <p className="text-sm">Aucun rouleau ne correspond à « {search.trim()} »</p>
              </div>
            ) : (
              <RollTable
                rolls={visible.map((r) => ({ ...r, id: r.IDstock_ecru }))}
                kind="ecru"
                selection={busy ? undefined : {
                  selected,
                  onToggle: handleToggle,
                  onToggleAll: allSelected ? clearSelection : selectAll,
                  allTitle: 'Tout sélectionner',
                  blockedReason: bloquee,
                }}
                numeroExtra={(r) => <HorsRefBadge fils={r.hors_ref} />}
                columns={[
                  { key: 'entre', header: 'Entré le', cell: (r) => (r.date_saisie ? formatHfsqlDate(r.date_saisie) : '') },
                  {
                    key: 'client', header: 'Client', cell: (r) => (
                      <ClientReservationBadge clientNom={r.client_nom} commandeNumero={r.commande_numero} misfit={!!r.reservation_hors_teinture} />
                    ),
                  },
                ]}
                notes={(r) => (
                  <>
                    <RollObservationsIcon text={r.observations} />
                    <RollDefautsIcon secondChoix={Number(r.second_choix) > 0} text={texteDefauts(r.defects)} />
                  </>
                )}
              />
            )}
          </div>
        </div>

        <div className="flex-shrink-0 flex items-center gap-3 border-t border-border/60 bg-zinc-200 px-4 py-3 rounded-b-lg">
          <div className="min-w-0 text-xs tabular-nums">
            {!!error ? (
              <span className="flex items-start gap-1.5 text-destructive">
                <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
                <span className="break-all">{error}</span>
              </span>
            ) : selected.size > 0 ? (
              <span className="font-semibold">{selected.size} sélectionné{selected.size > 1 ? 's' : ''} · {fmtNum(totalKg, 1)} kg</span>
            ) : search.trim() !== '' ? (
              <span className="text-muted-foreground">{visible.length} affiché{visible.length > 1 ? 's' : ''}</span>
            ) : null}
          </div>
          <div className="ml-auto flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>Annuler</Button>
            <Button onClick={handleSubmit} disabled={busy || selected.size === 0}>
              {busy ? (
                <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Affectation…</>
              ) : (
                <><Link2 className="h-3.5 w-3.5 mr-1.5" />Affecter {selected.size > 0 ? `${selected.size} rouleau${selected.size > 1 ? 'x' : ''}` : ''}</>
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ── Line form fields ──────────────────────────────────

/** Circulaire / Rectiligne segmented choice on a new Tricotage Malterre line
 *  (legacy SEL_TypeRef). Same gold-pill language as the list filters. */
function LineKindSwitch({ value, onChange }: {
  value: 'circulaire' | 'rectiligne'
  onChange: (v: 'circulaire' | 'rectiligne') => void
}) {
  return (
    <div className="flex gap-1">
      {([['circulaire', 'Circulaire (tombé métier)'], ['rectiligne', 'Rectiligne (cols, bandes)']] as const).map(([k, label]) => (
        <button
          key={k}
          type="button"
          onClick={() => { if (k !== value) onChange(k) }}
          className={cn(
            'flex-1 px-2 py-1 text-xs rounded-md transition-colors',
            value === k ? 'bg-accent text-accent-foreground shadow-sm font-medium' : 'text-muted-foreground hover:bg-accent/10',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

// ── The sous-traitant's délai is an engagement (LIVA #1364) ──────────────

type ImputableDelai = 'sous_traitant' | 'malterre' | 'client'
const IMPUTABLES_DELAI: { id: ImputableDelai; label: string }[] = [
  { id: 'sous_traitant', label: 'Sous-traitant' },
  { id: 'malterre', label: 'Malterre' },
  // A coloris answer that took the client more than its 5 working days (Vincent 2026-11-11).
  { id: 'client', label: 'Client' },
]

/** The date a line already holds: its délai, else its engagement (a cleared date). YYYYMMDD or ''. */
function dateDonnee(l: Pick<LigneCommande, 'date_livraison' | 'date_delai'>): string {
  const ok = (v: string | null | undefined) => (v && /^\d{8}$/.test(v) ? v : '')
  return ok(l.date_livraison) || ok(l.date_delai)
}

/** Under the line form's date: the first délai given is an engagement (said once, when it is
 *  being given); a later one is a report — why, and who it is due to (same shape as a client
 *  line's report, ClientsCommandes). An earlier date still to come is the sous-traitant announcing
 *  it will deliver sooner: accepted, nothing to say (Vincent 2026-11-27; the engagement shown under
 *  the date stays). An earlier date of today or past is refused by the API (Vincent 2026-11-10: a
 *  delivery ahead of the délai is read on the reception) except to correct a date given the same
 *  day; said here before the save, the API has the last word. */
function EngagementDelai({ delaiDonne, nouveau, engagement, report, setReport }: {
  /** YYYYMMDD the date the line holds, '' for none (a new line) */
  delaiDonne: string
  /** YYYYMMDD the date typed, '' for none */
  nouveau: string
  /** YYYYMMDD the engagement, when it differs from the current délai */
  engagement: string | null | undefined
  report: { motif: string; imputable: ImputableDelai | null }
  setReport: (r: { motif: string; imputable: ImputableDelai | null }) => void
}) {
  const saisi = /^\d{8}$/.test(nouveau)
  if (!delaiDonne) {
    return saisi ? (
      <p className="flex items-start gap-1.5 text-xs font-medium text-amber-700">
        <Info className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
        Ce délai est un engagement du sous-traitant : le repousser ensuite demandera un motif.
      </p>
    ) : null
  }
  if (saisi && nouveau < delaiDonne) {
    const t = new Date()
    const aujourdhui = `${t.getFullYear()}${String(t.getMonth() + 1).padStart(2, '0')}${String(t.getDate()).padStart(2, '0')}`
    if (nouveau > aujourdhui) return null
    return (
      <p className="flex items-start gap-1.5 text-xs font-medium text-red-700">
        <Info className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
        Le délai du {formatHfsqlDate(delaiDonne)} ne s’avance qu’à une date à venir (sauf pour corriger une saisie du jour). Une livraison en avance se lit à la réception.
      </p>
    )
  }
  if (!saisi || nouveau <= delaiDonne) return null
  return (
    <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-3 space-y-2">
      <p className="text-xs text-amber-800">
        Le délai du {formatHfsqlDate(delaiDonne)} était donné : pourquoi est-il repoussé, et à qui le report est-il dû ?
      </p>
      <div className="flex gap-1">
        {IMPUTABLES_DELAI.map((i) => (
          <button key={i.id} type="button" onClick={() => setReport({ ...report, imputable: i.id })}
            className={cn('px-3 py-1 rounded-md text-xs font-medium border transition-colors',
              report.imputable === i.id ? 'bg-accent text-accent-foreground border-accent' : 'bg-white border-input text-muted-foreground hover:text-foreground')}>
            {i.label}
          </button>
        ))}
      </div>
      <input value={report.motif} onChange={(e) => setReport({ ...report, motif: e.target.value })}
        placeholder="Motif du report (ex. : retard teinture, fil arrivé en retard, réponse coloris du client…)"
        className="w-full h-8 px-2.5 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring" />
    </div>
  )
}

function LineFormFields({
  form, setForm, kind, refsFini, refsEcru, refsRectiligne = [], editable, autoPricing, engagement, sansDate,
}: {
  /** Tricotage Malterre before it gave its délai: no date to type, TRM gives it. */
  sansDate?: boolean
  form: { IDreference: number; IDColoris: number; quantite: string; prix: string; date_livraison: string }
  /** YYYYMMDD the sous-traitant's engagement on the line being edited (LIVA #1364) */
  engagement?: string | null
  setForm: (f: typeof form) => void
  /** Which catalog the line uses:
   *  - 'fini' → ref_fini + ref_fini_colori (ennoblisseur)
   *  - 'ecru' → ref_ecru + colori_ecru   (tricoteur — line spec is the
   *             output écru the knitter must produce, see
   *             [[project-sst-line-polymorphic]]) */
  kind: 'fini' | 'ecru' | 'rectiligne'
  refsFini: RefFiniLookup[]
  refsEcru: RefEcruLookup[]
  /** 'rectiligne' → ref_rectiligne + coloris_rectiligne (cols / bandes). */
  refsRectiligne?: RefRectiligneLookup[]
  editable: boolean
  /** When true, the Prix input is read-only (ennoblisseur auto-pricing).
   *  When false, the field is editable — tricoteur defaults the price from
   *  ref_ecru.prix on selection but the user can override. */
  autoPricing?: boolean
}) {
  const isEcru = kind === 'ecru'
  const isRecti = kind === 'rectiligne'
  const prixDisabled = kind === 'fini' && autoPricing !== false

  // Coloris options — different table per kind. For a fini the API picks the
  // catalog itself (ref_fini_colori when dyed, the écru's colori_ecru when
  // wash-only, LIVA #1158) and returns `id` = what IDColoris stores.
  const { data: coloriFiniOptions } = useQuery<Array<{ id: number; reference: string; catalog: 'ref_fini_colori' | 'colori_ecru' }>>({
    queryKey: ['commande-sst-colori-fini', form.IDreference],
    queryFn: () => apiFetch(`/commandes-sous-traitant/lookups/colori-fini?ref_fini=${form.IDreference}`),
    enabled: kind === 'fini' && editable && form.IDreference > 0,
  })
  const { data: coloriRectiOptions } = useQuery<Array<{ IDcoloris_rectiligne: number; coloris: string }>>({
    queryKey: ['rectiligne-coloris', form.IDreference],
    queryFn: () => apiFetch(`/references-rectiligne/lookups/coloris?ref=${form.IDreference}`),
    enabled: isRecti && editable && form.IDreference > 0,
  })
  const rectiRef = isRecti ? refsRectiligne.find((r) => r.IDref_rectiligne === form.IDreference) : undefined
  const rectiUnit = rectiRef ? ({ 1: 'Kg', 3: 'Ml', 5: 'm²' } as Record<number, string>)[rectiRef.unite] ?? 'U' : 'U'
  const { data: coloriEcruOptions } = useQuery<Array<{ IDcolori_ecru: number; reference: string }>>({
    queryKey: ['commande-sst-colori-ecru', form.IDreference],
    queryFn: () => apiFetch(`/commandes-sous-traitant/lookups/colori-ecru?ref_ecru=${form.IDreference}`),
    enabled: isEcru && editable && form.IDreference > 0,
  })

  const coloriOpts = isRecti
    ? (coloriRectiOptions ?? []).map((c) => ({ id: c.IDcoloris_rectiligne, primary: c.coloris }))
    : isEcru
    ? (coloriEcruOptions ?? []).map((c) => ({ id: c.IDcolori_ecru, primary: c.reference }))
    : (coloriFiniOptions ?? []).map((c) => ({ id: c.id, primary: c.reference }))
  // Only claim "no coloris" once the lookup has actually answered.
  const colorisLoaded = (isRecti ? coloriRectiOptions : isEcru ? coloriEcruOptions : coloriFiniOptions) !== undefined

  // Rectiligne: the reference brings its price per piece (legacy behaviour);
  // a reference change always re-reads it — the old price belonged to the old ref.
  const handleRectiPick = (id: number) => {
    const ref = refsRectiligne.find((r) => r.IDref_rectiligne === id)
    setForm({ ...form, IDreference: id, IDColoris: 0, prix: ref && ref.prix > 0 ? String(ref.prix) : '' })
  }

  // When picking a ref_ecru, auto-fill prix from the catalog value so the
  // user sees the unit cost up front. They can still override before save.
  const handleEcruPick = (id: number) => {
    const ref = refsEcru.find((r) => r.IDref_ecru === id)
    const nextPrix = ref && ref.prix > 0 && (form.prix === '' || form.prix === '0') ? String(ref.prix) : form.prix
    setForm({ ...form, IDreference: id, IDColoris: 0, prix: nextPrix })
  }

  return (
    <>
      <div className="space-y-1">
        <label className="text-xs font-medium text-muted-foreground">
          {isRecti ? 'Référence rectiligne' : isEcru ? 'Référence écru' : 'Référence fini'}
        </label>
        {isRecti ? (
          <SearchableCombobox<RefRectiligneLookup>
            options={refsRectiligne}
            value={form.IDreference}
            onChange={handleRectiPick}
            getId={(r) => r.IDref_rectiligne}
            getPrimary={(r) => r.reference}
            getSecondary={(r) => r.designation || null}
            disabled={!editable}
            placeholder="Choisir un col / une bande"
          />
        ) : isEcru ? (
          <SearchableCombobox<RefEcruLookup>
            options={refsEcru}
            value={form.IDreference}
            onChange={handleEcruPick}
            getId={(r) => r.IDref_ecru}
            getPrimary={(r) => r.ref_ecru}
            getSecondary={(r) => r.designation || null}
            disabled={!editable}
            placeholder="Choisir une référence écru"
          />
        ) : (
          <SearchableCombobox<RefFiniLookup>
            options={refsFini}
            value={form.IDreference}
            onChange={(id) => setForm({ ...form, IDreference: id, IDColoris: 0 })}
            getId={(r) => r.IDref_fini}
            getPrimary={(r) => r.ref_fini}
            getSecondary={(r) => r.designation || null}
            disabled={!editable}
            placeholder="Choisir une référence fini"
          />
        )}
      </div>
      <div className="space-y-1">
        {/* Required on every line (LIVA #1215): the coloris decides the
            yarns to affect and the finish to deliver. No « Aucun » row. */}
        <label className="text-xs font-medium text-muted-foreground">
          Coloris <span className="text-destructive">*</span>
        </label>
        <PopoverSelect
          options={coloriOpts}
          value={form.IDColoris}
          onChange={(id) => setForm({ ...form, IDColoris: id })}
          disabled={!editable || form.IDreference === 0}
          hideEmpty
          emptyLabel={form.IDreference === 0 ? '— Choisir une référence d\'abord —' : '— Choisir un coloris —'}
        />
        {editable && form.IDreference > 0 && colorisLoaded && coloriOpts.length === 0 && (
          <p className="text-[10px] text-destructive">
            Cette référence n'a aucun coloris : créez-en un dans Références avant de la commander.
          </p>
        )}
        {kind === 'fini' && (
          <p className="text-[10px] text-muted-foreground">
            Le tombé métier écru à envoyer est sélectionné dans le tiroir « pièces ».
          </p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <LabeledInput
          label={isRecti ? `Quantité (${rectiUnit})` : isEcru ? 'Quantité (kg)' : 'Quantité (Ml)'}
          type="number"
          value={form.quantite}
          onChange={(v) => setForm({ ...form, quantite: v })}
        />
        {/* Prix is server-managed only for ennoblisseur lines with tariff
            data (`auto_pricing_enabled`). Tricoteur lines default the value
            from ref_ecru.prix but the field stays editable. */}
        <LabeledInput
          label={isRecti ? `Prix (€/${rectiUnit})` : 'Prix (€/Kg)'}
          type="number"
          value={form.prix}
          onChange={(v) => setForm({ ...form, prix: v })}
          disabled={prixDisabled}
          helper={prixDisabled ? 'Calculé automatiquement à partir des rouleaux affectés.' : undefined}
        />
      </div>
      {sansDate ? (
        <p className="text-[11px] text-muted-foreground">
          Pas de date à saisir : Tricotage Malterre donne son délai depuis son écran Commandes, sous 1 jour ouvré.
        </p>
      ) : (
        <DelaiField value={form.date_livraison} engagement={engagement} onChange={(v) => setForm({ ...form, date_livraison: v })} />
      )}
    </>
  )
}

// ── Right Panel: Sidebar with Tabs ─────────────────────

type SidebarTab = 'info' | 'adresses' | 'docs' | 'journal'

function DetailSidebar({
  commande, isLoading, isEditing,
  editCommentaire, onEditCommentaireChange,
  editJournal, onEditJournalChange,
  editIDAdresseSousTraitant, onEditIDAdresseSousTraitantChange,
  editIDAdresseLivraison, onEditIDAdresseLivraisonChange,
  onToggleEtat, isTogglingEtat,
}: {
  commande: CommandeDetail | null
  isLoading: boolean
  isEditing: boolean
  editCommentaire: string
  onEditCommentaireChange: (v: string) => void
  editJournal: string
  onEditJournalChange: (v: string) => void
  editIDAdresseSousTraitant: number
  onEditIDAdresseSousTraitantChange: (v: number) => void
  editIDAdresseLivraison: number
  onEditIDAdresseLivraisonChange: (v: number) => void
  onToggleEtat: () => void
  isTogglingEtat: boolean
}) {
  const [activeTab, setActiveTab] = useState<SidebarTab>('info')

  const { data: adresses } = useQuery<AdresseLookup[]>({
    queryKey: ['commande-sst-adresses', commande?.IDsous_traitant],
    queryFn: () => apiFetch(`/commandes-sous-traitant/lookups/adresses?sous_traitant=${commande?.IDsous_traitant}`),
    enabled: isEditing && !!commande?.IDsous_traitant,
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

  // « Journal » (ex « Historique », Vincent 2026-11-10): the next steps on top,
  // then what was done on the order and its lots, by whom and when. The free
  // text « journal » column stays a section of the Info tab.
  const tabs: { key: SidebarTab; label: string; icon: React.ElementType }[] = [
    { key: 'info', label: 'Info', icon: Info },
    { key: 'adresses', label: 'Adresses', icon: MapPin },
    { key: 'docs', label: 'Docs', icon: FileText },
    { key: 'journal', label: 'Journal', icon: History },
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
                data-tricobot-lecture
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
              editCommentaire={editCommentaire}
              onEditCommentaireChange={onEditCommentaireChange}
              editJournal={editJournal}
              onEditJournalChange={onEditJournalChange}
            />
          )}
          {activeTab === 'adresses' && (
            <AdressesTab
              commande={commande}
              isEditing={isEditing}
              adresses={adresses ?? []}
              editIDAdresseSousTraitant={editIDAdresseSousTraitant}
              onEditIDAdresseSousTraitantChange={onEditIDAdresseSousTraitantChange}
              editIDAdresseLivraison={editIDAdresseLivraison}
              onEditIDAdresseLivraisonChange={onEditIDAdresseLivraisonChange}
            />
          )}
          {activeTab === 'docs' && (
            <>
              {/* The dyer invoices billing this order (agent Factures Ennoblisseur, LIVA #1255). */}
              <FacturesCommande commandeId={commande.IDcommande_sous_traitant} />
              <DocsTab commande={commande} isEditing={isEditing} />
            </>
          )}
          {activeTab === 'journal' && (
            <JournalTab commande={commande} />
          )}
        </div>
      </div>
      <StatusFooter
        phase={commande.phase}
        famille={commande.famille}
        est_soldee={commande.est_soldee}
        onToggle={onToggleEtat}
        isToggling={isTogglingEtat}
        disabled={isEditing}
      />
    </div>
  )
}

// ── Sidebar Status Footer ──────────────────────────────

function StatusFooter({
  phase, famille, est_soldee, onToggle, isToggling, disabled,
}: {
  famille: SstFamille
  /** Computed phase from the detail response. Drives the colored pill. */
  phase: SstPhase | null | undefined
  /** Still required: the Clôturer / Rouvrir button toggles est_soldee
   *  directly — it remains the only write gate. */
  est_soldee: number | null
  onToggle: () => void
  isToggling: boolean
  disabled: boolean
}) {
  const isTerminee = est_soldee === 1
  const meta = phaseMeta(phase, famille)
  const Icon = meta.icon
  const actionLabel = isTerminee ? 'Rouvrir' : 'Clôturer'
  const ActionIcon = isTerminee ? Clock : CheckCircle2

  // Footer chrome: solid band coloured by the computed phase. Phase →
  // colour: en_cours=primary blue, en_controle=amber, soumis=violet,
  // en_reprise=orange, trm_soldee=teal, terminée=success green. White text
  // on top.
  return (
    <div
      className={cn(
        'flex-shrink-0 rounded-xl border shadow-sm overflow-hidden flex items-stretch h-11',
        meta.solid,
      )}
    >
      <div className="flex items-center gap-2 px-3 flex-1 text-white min-w-0">
        <Icon className="h-4 w-4 flex-shrink-0" />
        <span className="text-sm font-bold uppercase tracking-wide truncate">{meta.label}</span>
      </div>
      <button
        type="button"
        onClick={onToggle}
        disabled={disabled || isToggling}
        title={isTerminee ? 'Marquer en cours' : 'Marquer terminée'}
        className="px-3.5 bg-white/15 hover:bg-white/25 active:bg-white/30 disabled:bg-white/5 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-semibold border-l border-white/25 flex items-center gap-1.5 transition-colors"
      >
        <ActionIcon className="h-3.5 w-3.5" />
        {actionLabel}
      </button>
    </div>
  )
}

// ── Sidebar Tab: Info ──────────────────────────────────

// ── TRM mirror card ────────────────────────────────────
// Shown in the Info tab when the sst targets Tricotage Malterre (the sister
// knitter). Status-only — Soldée / En cours derived from the mirrored
// `commande_client.est_soldee` (server gates on IDsous_traitant=1).
interface AffectationSst {
  kind: 'client' | 'stock' | 'don'
  IDclient: number
  nom: string
  commandes: Array<{ IDcommande_client: number; numero: string | null }>
  pieces: number
  poids: number
  metrage: number
}

/** For whom the order's matter is meant: each client holding pieces of it
 *  (with its orders, which open Clients › Commandes), don, or stock. Read-only:
 *  the reservations are made from the client line and the « Affectés » tab. */
function AffectationsCard({ affectations }: { affectations: AffectationSst[] }) {
  return (
    <div className="p-3 rounded-lg border bg-card shadow-sm">
      <p className="text-xs font-semibold text-muted-foreground mb-2 flex items-center gap-1.5">
        <Users className="h-3.5 w-3.5 text-accent" />Affectations
      </p>
      <div className="space-y-2">
        {affectations.map((a) => {
          const Icon = a.kind === 'client' ? Building2 : a.kind === 'don' ? Gift : Package
          const quantite = a.pieces > 0
            ? `${a.pieces} pièce${a.pieces > 1 ? 's' : ''} · ${fmtNum(a.poids, 1)} kg`
            : a.kind === 'client' ? 'Aucune pièce affectée' : 'Aucune commande client'
          return (
            <div key={`${a.kind}-${a.IDclient}`} className="flex items-start gap-2">
              <Icon className={cn('h-3.5 w-3.5 mt-0.5 flex-shrink-0', a.kind === 'client' ? 'text-accent' : 'text-muted-foreground')} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className={cn('text-sm truncate', a.kind === 'client' ? 'font-medium' : 'text-muted-foreground')} title={a.nom}>
                    {a.nom || '—'}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums flex-shrink-0">{quantite}</span>
                </div>
                {a.commandes.length > 0 && (
                  <div className="text-[11px] text-muted-foreground flex flex-wrap gap-x-1.5">
                    {a.commandes.map((c) => (
                      <Link
                        key={c.IDcommande_client}
                        to={`/clients/commandes?commande=${c.IDcommande_client}`}
                        className="text-accent-blue hover:underline tabular-nums"
                        title="Ouvrir la commande client"
                      >
                        Cde {c.numero ?? c.IDcommande_client}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function TrmMirrorCard({ mirror, sstOpen }: { mirror: TrmMirror; sstOpen: boolean }) {
  const soldée = mirror.est_soldee === 1
  return (
    <div className="p-3 rounded-lg border bg-card shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
          <Factory className="h-3.5 w-3.5 text-accent" />Commande TRM
        </span>
        <Badge
          variant="outline"
          className={cn(
            'text-[10px] font-semibold uppercase tracking-wide',
            soldée
              ? 'border-green-500/40 bg-green-50 text-green-700'
              : 'border-primary/30 bg-primary/5 text-primary',
          )}
        >
          {soldée ? 'Soldée' : 'En cours'}
        </Badge>
      </div>
      {/* TRM solders its side only once every OF is terminé and every roll
          shipped (its API enforces it). It never closes this order: that
          is ETM's call, after checking what arrived. */}
      {soldée && sstOpen && (
        <p className="mt-2 text-[11px] text-muted-foreground">
          Tricotage Malterre a soldé sa commande : tous ses OF sont terminés et
          tous ses rouleaux expédiés. Vérifiez les réceptions et les délais,
          puis clôturez cette commande.
        </p>
      )}
    </div>
  )
}

/**
 * Standing quality instructions that apply to this order's lines, owned by
 * Qualité › Actions. Purely derived — nothing is stored on the commande — so
 * the card is read-only here and renders nothing when there's no match.
 * The same endpoint feeds the MENTIONS QUALITÉ block on the bon de commande
 * PDF, so screen and print can't drift.
 */
function MentionsQualiteCard({ commandeId }: { commandeId: number }) {
  const { data } = useQuery<{
    texts: string[]
    lignes: Array<{
      IDligne_commande_sous_traitant: number
      mentions: Array<{
        IDmention_qualite: number
        IDaction_qualite: number
        action_titre: string
        mention: string
      }>
    }>
  }>({
    queryKey: ['commande-sst-mentions-qualite', commandeId],
    queryFn: () => apiFetch(`/commandes-sous-traitant/${commandeId}/mentions-qualite`),
    enabled: commandeId > 0,
  })

  // Dedupe to the order level: several lines routinely match the same mention
  // and repeating it would just be noise.
  const rows = useMemo(() => {
    const seen = new Set<number>()
    const out: Array<{ id: number; action_titre: string; mention: string }> = []
    for (const l of data?.lignes ?? []) {
      for (const m of l.mentions) {
        if (seen.has(m.IDmention_qualite)) continue
        seen.add(m.IDmention_qualite)
        out.push({ id: m.IDmention_qualite, action_titre: m.action_titre, mention: m.mention })
      }
    }
    return out
  }, [data])

  if (rows.length === 0) return null

  return (
    <div className="p-3 rounded-lg border bg-card shadow-sm border-l-4 border-l-red-500/60">
      <p className="text-xs font-semibold text-muted-foreground mb-2 flex items-center gap-1.5">
        <AlertTriangle className="h-3.5 w-3.5 text-red-600" />
        Mentions qualité
      </p>
      <p className="text-[10px] text-muted-foreground mb-2 italic">
        Ajoutées automatiquement au bon de commande. Se modifient dans Qualité › Actions.
      </p>
      <div className="space-y-2">
        {rows.map((r) => (
          <div key={r.id} className="rounded-md bg-red-50 border border-red-200 p-2">
            {!!r.action_titre.trim() && (
              <p className="text-[10px] font-semibold text-red-800 uppercase tracking-wide">
                {r.action_titre.trim()}
              </p>
            )}
            <p className="text-xs text-foreground whitespace-pre-line mt-0.5">{r.mention.trim()}</p>
          </div>
        ))}
      </div>
    </div>
  )
}

interface RelanceRetard {
  /** One entry per working day since our latest relance (its day included; since the day after the
   *  délai while never chased), today last; `du` = a relance was due that day (red). */
  jours: { jour: string; du: boolean }[]
  /** Our latest relance of this passed délai, null when never chased since. */
  derniere: { le: string; par: string | null } | null
  /** 'YYYY-MM-DD': the working day a relance is due (today or past = red). */
  prochaine: string
}

/** A local date as 'YYYY-MM-DD'. */
function isoLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** True while our latest relance of a passed délai calms it (the next chase day has not come). */
function retardRelance(r: RelanceRetard | null | undefined): boolean {
  return !!r?.derniere && r.prochaine > isoLocal(new Date())
}

/** When the relance left: « 01/12 à 08:09 ». */
function quandRelance(le: string): string {
  const d = new Date(le)
  return `${d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
}

/** « Prochaines étapes », a passed délai the partner still holds (Vincent 2026-12-01, order 9120):
 *  a process of its own under the main block, like an urgency awaited — a new délai is waited and
 *  we chase it every working day. The bar starts on the day we relanced: grey while the relance
 *  holds (the partner's time), red from the working day it is due again (time lost, §41). Under it one short line (Vincent: « Relancé le 01/12 » suffices),
 *  the hour and the sender in its hover. */
function RetardBloc({ retard }: { retard: RelanceRetard }) {
  const now = new Date()
  const today = isoLocal(now)
  const due = retard.prochaine <= today
  const n = retard.jours.length
  const jjmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
  const derniere = retard.derniere
  return (
    <div className="mt-3 pt-3 border-t border-border/60">
      <div className="flex items-center gap-2 text-sm">
        <Hourglass className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium">Nouveau délai attendu</span>
      </div>
      {n > 0 && (
        <div className={cn('mt-1.5 flex', n > 40 ? 'gap-px' : 'gap-1')}>
          {retard.jours.map((j) => (
            <div
              key={j.jour}
              title={j.du ? `${jjmm(j.jour)} : relance à faire` : `${jjmm(j.jour)} : relancé, attente de la réponse`}
              className={cn('h-1.5 flex-1 rounded-full', j.du ? 'bg-red-500' : 'bg-zinc-300')}
            />
          ))}
        </div>
      )}
      {due ? (
        <p className="mt-1 text-xs font-medium text-red-700">Relancer le délai dépassé</p>
      ) : derniere && (
        <p className="mt-1 text-xs text-muted-foreground" title={`${quandRelance(derniere.le)}${derniere.par ? ` par ${derniere.par}` : ''}`}>
          Relancé le {quandRelance(derniere.le).slice(0, 5)}
        </p>
      )}
    </div>
  )
}

/** Ennoblissement « Prochaines étapes » (top of the Info tab since 2026-11-16, of the
 *  Journal tab before; drawn like the
 *  lot's card on Suivi lots, Vincent 2026-11-10): while the délai is asked, how
 *  long since the demand against the days the dyer gets (« Repousser » moves the
 *  échéance), red once the relance is due (lib/delai-sst.ts, LIVA #1314); then
 *  the open lots with their step, each linked to Qualité › Suivi lots where it
 *  turns red. No other date (Vincent 2026-11-03): the délai is each LINE's. The
 *  history (relances, reports) is the Journal's. Never a typed date. */
function CycleCard({ commande, cycle, isEditing }: {
  commande: CommandeDetail
  cycle: CycleCommande
  isEditing: boolean
}) {
  const attenteDelai = commande.phase === 'attente_delai' && !!cycle.delai
  const traitement = !attenteDelai ? cycle.traitement ?? null : null
  // An urgency asked of the dyer and still awaited: its own row, under the dyeing and the lots.
  const urgences = lignesUrgentesDe(commande).length > 0
  if (!attenteDelai && !traitement && cycle.lots.length === 0 && !urgences) return null
  const delai = cycle.delai
  // §41: the colour is the API's (relance due = red), never recomputed here.
  const niveau = !attenteDelai && !traitement ? null : cycle.urgence === 'late' ? 'rouge' : cycle.urgence === 'soon' ? 'ambre' : null
  return (
    <div className={cn(
      'rounded-xl border bg-card shadow-sm p-4 border-l-4',
      niveau === 'rouge' ? 'border-l-red-500' : niveau === 'ambre' ? 'border-l-amber-500' : 'border-l-border',
    )}>
      {attenteDelai && delai && (attenteToutePressee(commande) ? (
        <AttenteDelaiPressee qui={quiSousTraitant(commande)} />
      ) : (
        <AttenteDelaiBloc
          commandeId={commande.IDcommande_sous_traitant} delai={delai} niveau={niveau} relance={cycle.relance}
          qui="l’ennoblisseur" deQui="de l’ennoblisseur" disabled={isEditing}
        />
      ))}
      {traitement && <TraitementBloc traitement={traitement} niveau={niveau} solde={cycle.solde} mainClient={cycle.main === 'client'} retardAPart={!!commande.relance_retard} />}
      {traitement && commande.relance_retard && <RetardBloc retard={commande.relance_retard} />}
      {cycle.lots.length > 0 && (
        <div className={cn('space-y-2.5', (attenteDelai || traitement) && 'mt-3 pt-3 border-t border-border/60')}>
          <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Lots en cours</p>
          {cycle.lots.map((l) => <LotEnCours key={`${l.lot}-${l.idsuivilot}`} lot={l} />)}
        </div>
      )}
      <UrgencesEnCours commande={commande} seul={!attenteDelai && !traitement && cycle.lots.length === 0} />
    </div>
  )
}

/** « Attente délai » in the Prochaines étapes card, for a dyer and a knitter alike:
 *  the working days since the délai was asked against the days the partner gets
 *  (one segment each), the chase date — red once it has come and nobody chased —
 *  and the two gestures « Relancer » / « Repousser » (lib/delai-sst.ts). */
function AttenteDelaiBloc({ commandeId, delai, niveau, relance, qui, deQui, disabled, children }: {
  commandeId: number
  delai: DelaiCycle
  niveau: 'rouge' | 'ambre' | null
  /** 'YYYY-MM-DD' the day it is ours to chase. */
  relance: string | null
  /** « l’ennoblisseur », « Tricotage Malterre »… as the object of « Relancer ». */
  qui: string
  /** …and after « Délai attendu ». */
  deQui: string
  disabled: boolean
  /** An extra line under the chase date (the date we asked for). */
  children?: React.ReactNode
}) {
  const jours = delai.joursDepuisDemande ?? null
  const accordes = delai.joursAccordes ?? null
  const jauge = jours !== null && accordes !== null && accordes > 0
  const retard = jauge ? jours - accordes : 0
  return (
    <>
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 flex-shrink-0 rounded-lg flex items-center justify-center bg-zinc-100">
          <Hourglass className="h-5 w-5 text-amber-600" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold leading-snug">Attente délai</p>
        </div>
        {jours !== null && jours >= 0 && (
          <div className="flex-shrink-0 text-right">
            <p className={cn(
              'text-2xl font-bold tabular-nums leading-none',
              niveau === 'rouge' ? 'text-red-600' : niveau === 'ambre' ? 'text-amber-600' : 'text-foreground',
            )}>
              {jours} j
            </p>
            {jauge && <p className="text-[11px] text-muted-foreground mt-0.5">sur {accordes} j ouvré{accordes > 1 ? 's' : ''}</p>}
          </div>
        )}
      </div>
      {jauge && (
        <div className="mt-3">
          <div className="flex gap-1">
            {Array.from({ length: accordes }, (_, i) => (
              <div
                key={i}
                className={cn(
                  'h-2 flex-1 rounded-full',
                  i >= jours ? 'bg-zinc-200'
                    : niveau === 'rouge' ? 'bg-red-500' : niveau === 'ambre' ? 'bg-amber-500' : 'bg-sky-500',
                )}
              />
            ))}
          </div>
        </div>
      )}
      <p className={cn(
        'mt-1.5 text-xs',
        niveau === 'rouge' ? 'text-red-700 font-medium' : niveau === 'ambre' ? 'text-amber-700 font-medium' : 'text-muted-foreground',
      )}>
        {niveau === 'rouge'
          ? `Relancer ${qui}${retard > 0 ? ` : ${retard} j de retard` : ''}`
          : relance ? `Relance le ${formatHfsqlDate(relance.replace(/-/g, ''))}` : `Délai attendu ${deQui}`}
      </p>
      {children}
      <div className="mt-3">
        <DelaiQuestion commandeId={commandeId} delai={delai} disabled={disabled} />
      </div>
    </>
  )
}

/** One open lot of the Prochaines étapes card: its step, and where it stands in the
 *  days the step gets — the Suivi lots card's segments and thresholds (« en contrôle »
 *  = 5 working days from the reception; red once used up — never amber here, 2026-12-01),
 *  so the lot reads the same here and where it is handled. No clock (en reprise,
 *  reteinture) = the pill alone. */
function LotEnCours({ lot: l }: { lot: LotCycle }) {
  const jours = l.jours ?? null
  const delai = l.delai ?? null
  const mesure = jours !== null && delai !== null && delai > 0
  const niveau = mesure && jours >= delai ? 'rouge' : null
  const retard = mesure ? jours - delai : 0
  const qui = l.main === 'nous' ? null : l.main === 'client' ? 'le client' : 'l’ennoblisseur'
  return (
    <div>
      <div className="flex items-center gap-2 text-sm">
        {l.idsuivilot > 0 ? (
          <Link to={`/qualite/suivi-lots?lot=${l.idsuivilot}&statut=en_cours`} className="font-medium tabular-nums text-accent hover:underline" title="Ouvrir le lot dans Qualité › Suivi lots">
            {l.lot}
          </Link>
        ) : (
          <span className="font-medium tabular-nums">{l.lot}</span>
        )}
        <EtapeLotPill etape={l.etape} />
        {mesure && (
          <span className="ml-auto flex-shrink-0 text-xs tabular-nums text-muted-foreground">
            <span className={cn('text-sm font-bold', niveau === 'rouge' ? 'text-red-600' : 'text-foreground')}>{jours} j</span>
            {' '}sur {delai}
          </span>
        )}
      </div>
      {mesure && (
        <>
          <div className="mt-1.5 flex gap-1">
            {Array.from({ length: delai }, (_, i) => (
              <div key={i} className={cn(
                'h-1.5 flex-1 rounded-full',
                i >= jours ? 'bg-zinc-200' : niveau === 'rouge' ? 'bg-red-500'
                  : l.main === 'client' ? 'bg-violet-500' : 'bg-sky-500',
              )} />
            ))}
          </div>
          {niveau && (
            <p className="mt-1 text-xs font-medium text-red-700">
              {`${qui ? `Relancer ${qui}` : 'À traiter'}${retard > 0 ? ` : ${retard} j de retard` : ' aujourd’hui'}`}
            </p>
          )}
        </>
      )}
    </div>
  )
}

/** « En traitement » in the Prochaines étapes card (Vincent 2026-11-11): the
 *  dyer's time from the bon de commande to the earliest open line's délai, one
 *  segment per working day coloured by WHO HELD THE HAND — sky the dyer, violet
 *  the client answering a coloris soumission (the dyed matter waits at the dyer;
 *  pale violet = the days left until the relance day chosen at the send), grey the
 *  days to come. Every day the client held the answer is its own delay (2026-12-09):
 *  printed, and the date the dyer is expected slides by as much. Read from facts (API calendrierTraitement), nothing typed.
 *  Colour = the order's own (API urgenceCommande, the list card's); the délai
 *  stays each line's — later lines are only named. No Ml: the line cards carry
 *  what came back. */
function TraitementBloc({ traitement, niveau, solde, mainClient, retardAPart }: {
  traitement: TraitementCycle
  /** The passed délai has its own bar (RetardBloc): the dyer's days keep their colour, the red is there. */
  retardAPart?: boolean
  niveau: 'rouge' | 'ambre' | null
  solde: boolean
  /** The order waits on the client (a coloris answer): the chase is the client's. */
  mainClient: boolean
}) {
  const { jours, attente, joursRestants: restants } = traitement
  const jjmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
  const teinte = niveau === 'rouge' ? 'red' : niveau === 'ambre' ? 'amber' : null
  // A dyer's alert tints the dyer's days; the client's days stay violet whoever is chased.
  const sstClass = retardAPart ? 'bg-sky-500' : !mainClient && teinte === 'red' ? 'bg-red-500' : !mainClient && teinte === 'amber' ? 'bg-amber-500' : 'bg-sky-500'
  const segClass = (j: TraitementCycle['jours'][number]) =>
    j === 'client' ? 'bg-violet-500' : j === 'client_prevu' ? 'bg-violet-200' : j === 'sst' ? sstClass : 'bg-zinc-200'
  const titreJour = (j: TraitementCycle['jours'][number]) =>
    j === 'client' ? 'Chez le client (réponse coloris)' : j === 'client_prevu' ? 'Réponse du client attendue' : j === 'sst' ? 'Chez l’ennoblisseur' : 'À venir'
  const clientVu = traitement.joursClient > 0 || !!attente
  return (
    <>
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 flex-shrink-0 rounded-lg flex items-center justify-center bg-zinc-100">
          {attente ? <Send className="h-5 w-5 text-violet-600" /> : <Clock className="h-5 w-5 text-primary" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold leading-snug">{solde ? 'Solde chez l’ennoblisseur' : 'En traitement'}</p>
          <p className="text-xs text-muted-foreground">
            Sortie prévue le {formatHfsqlDate(traitement.sortie.replace(/-/g, ''))}
          </p>
        </div>
        <div className="flex-shrink-0 text-right">
          <p className={cn(
            'text-2xl font-bold tabular-nums leading-none',
            teinte === 'red' ? 'text-red-600' : teinte === 'amber' ? 'text-amber-600' : 'text-foreground',
          )}>
            {restants >= 0 ? `J-${restants}` : `+${-restants} j`}
          </p>
          <p className="text-[11px] text-muted-foreground mt-0.5">{restants >= 0 ? 'jours ouvrés' : 'de retard'}</p>
        </div>
      </div>
      {jours.length > 0 && (
        <div className="mt-3">
          <div className={cn('flex', jours.length > 40 ? 'gap-px' : 'gap-0.5')}>
            {jours.map((j, i) => (
              <div key={i} title={titreJour(j)} className={cn('h-2 flex-1 rounded-full', segClass(j))} />
            ))}
          </div>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
            <span className="inline-flex items-center gap-1">
              <span className={cn('h-1.5 w-1.5 rounded-full', sstClass)} />Ennoblisseur {traitement.joursSst} j
            </span>
            {clientVu && (
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-violet-500" />Client {traitement.joursClient} j
                {attente && !attente.reponduLe && <span>· relance le {jjmm(attente.fin)}</span>}
              </span>
            )}
          </p>
        </div>
      )}
      {(() => {
        const texte = attente
          ? teinte === 'red' ? `Relancer le client : réponse coloris attendue depuis le ${jjmm(attente.depuis)}`
            : teinte === 'amber' ? 'Dernier jour demain : relancer le client pour le coloris'
              : null
          // The dyer's délai (the day before, or past: « +N j de retard »): the action is printed on
          // the list card and in the line's délai corner — not a third time here (Vincent 2026-11-11).
          : null
        const autres = traitement.autres.length > 0
        if (!texte && !autres) return null
        return (
          <div className="mt-1.5 space-y-0.5 text-xs">
            {texte && (
              <p className={cn(teinte === 'red' ? 'text-red-700 font-medium' : 'text-amber-700 font-medium')}>{texte}</p>
            )}
            {autres && (
              <p className="text-muted-foreground">
                + {traitement.autres.length} {traitement.autres.length > 1 ? 'autres lignes' : 'autre ligne'} au {traitement.autres.map(jjmm).join(', ')}
              </p>
            )}
          </div>
        )
      })()}
    </>
  )
}

function InfoTab({
  commande, isEditing,
  editCommentaire, onEditCommentaireChange,
  editJournal, onEditJournalChange,
}: {
  commande: CommandeDetail
  isEditing: boolean
  editCommentaire: string
  onEditCommentaireChange: (v: string) => void
  editJournal: string
  onEditJournalChange: (v: string) => void
}) {
  return (
    <div className="space-y-3">
      {/* Where the order stands, first thing on the tab that opens by default
          (Vincent 2026-11-16: one glance tells the situation; it sat on top of the
          Journal tab since 2026-11-10). It carries the relance date and its two
          gestures, so the bare « Relance » date field that stood here is gone:
          a date typed there moved the échéance without a motif. */}
      <ProchainesEtapes commande={commande} isEditing={isEditing} />

      {/* TRM mirror — visible only when the sst targets Tricotage Malterre.
          Surfaces the sister-company commande_client's status + produced
          rolls without leaving the sst screen. */}
      {!!commande.trm_mirror && <TrmMirrorCard mirror={commande.trm_mirror} sstOpen={commande.est_soldee !== 1} />}

      {commande.affectations && <AffectationsCard affectations={commande.affectations} />}

      <div className={cn('p-3 rounded-lg border bg-card shadow-sm', isEditing && editSectionClass)}>
        <p className="text-xs font-semibold text-muted-foreground mb-2 flex items-center gap-1.5">
          <MessageSquare className="h-3.5 w-3.5" />Commentaire
        </p>
        {isEditing ? (
          <textarea
            value={editCommentaire}
            onChange={(e) => onEditCommentaireChange(e.target.value)}
            rows={4}
            className="w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
          />
        ) : commande.commentaire?.trim() ? (
          <p className="text-sm text-muted-foreground whitespace-pre-line">{commande.commentaire.trim()}</p>
        ) : (
          <p className="text-sm text-muted-foreground italic">Aucun commentaire</p>
        )}
      </div>

      {/* Mentions qualité — read-only, derived from Qualité › Actions. Sits
          right under the commentaire because both answer "what does the sst
          get told?", but stays a separate card: the commentaire is this
          order's one-off note, these are standing quality instructions that
          also print on the bon de commande. */}
      <MentionsQualiteCard commandeId={commande.IDcommande_sous_traitant} />

      {/* Journal — moved here from its own tab. Same content as the legacy
          `JournalTab` rendered inline so commentaire and journal sit side
          by side in one scroll. */}
      <div className={cn('p-3 rounded-lg border bg-card shadow-sm', isEditing && editSectionClass)}>
        <p className="text-xs font-semibold text-muted-foreground mb-2 flex items-center gap-1.5">
          <BookOpen className="h-3.5 w-3.5" />Journal
        </p>
        {isEditing ? (
          <textarea
            value={editJournal}
            onChange={(e) => onEditJournalChange(e.target.value)}
            rows={12}
            placeholder="Entrées de journal..."
            className="w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y font-mono"
          />
        ) : commande.journal?.trim() ? (
          <p className="text-sm text-muted-foreground whitespace-pre-line font-mono">{commande.journal.trim()}</p>
        ) : (
          <p className="text-sm text-muted-foreground italic">Aucune entrée de journal</p>
        )}
      </div>
    </div>
  )
}

// ── Sidebar Tab: Adresses ──────────────────────────────

function AdressesTab({
  commande, isEditing, adresses,
  editIDAdresseSousTraitant, onEditIDAdresseSousTraitantChange,
  editIDAdresseLivraison, onEditIDAdresseLivraisonChange,
}: {
  commande: CommandeDetail
  isEditing: boolean
  adresses: AdresseLookup[]
  editIDAdresseSousTraitant: number
  onEditIDAdresseSousTraitantChange: (v: number) => void
  editIDAdresseLivraison: number
  onEditIDAdresseLivraisonChange: (v: number) => void
}) {
  return (
    <div className="space-y-3">
      <AdresseCard
        label="Sous-traitant"
        adresse={commande.adresse_sous_traitant}
        isEditing={isEditing}
        options={adresses}
        selectedId={editIDAdresseSousTraitant}
        onSelect={onEditIDAdresseSousTraitantChange}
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
            Choisir une adresse {label.toLowerCase()}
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
}

interface TypeDoc {
  IDtype_doc: number
  nom: string
}

/** Who an urgency is asked of, as the sentences name it: the sous-traitant by its name
 *  (« Tricotage Malterre », « MATEL »), else its trade. */
function quiSousTraitant(commande: { sous_traitant_nom?: string | null; famille?: SstFamille }): string {
  return (commande.sous_traitant_nom ?? '').trim() || (commande.famille === 'tricotage' ? 'le tricoteur' : 'l’ennoblisseur')
}

/** The lines of an order whose urgency still awaits an answer (API lib/urgence-sst.ts). */
function lignesUrgentesDe(commande: CommandeDetail): LigneCommande[] {
  if (commande.phase === 'terminee' || commande.phase === 'trm_soldee') return []
  return commande.lignes.filter((l) => !!l.urgence && l.urgence.etat !== 'repondue' && !l.livree_le)
}

/** True when the sous-traitant owes its délai AND was asked for a date on every line still without
 *  one: the same question, on the urgency's clock — the card then draws ONE bar, the urgency's, with
 *  its own gestures (the délai's « Relancer » would not answer the urgency). */
function attenteToutePressee(commande: CommandeDetail): boolean {
  const urgentes = lignesUrgentesDe(commande)
  const sansDelai = commande.lignes.filter((l) => !l.date_livraison && !l.livree_le)
  return commande.phase === 'attente_delai' && sansDelai.length > 0 && sansDelai.every((l) => urgentes.includes(l))
}

/** « REF - coloris » of a line. */
function articleLigne(l: LigneCommande): string {
  return `${l.ref_label || '—'}${l.colori_reference ? ` - ${l.colori_reference}` : ''}`
}

/** Every mail an order can send now, for its ONE header mail button (mps_designer §42, Vincent
 *  2026-11-27: the relances left the « Prochaines étapes » card for it, as on Suivi lots): the bon
 *  de commande, always; « Relancer la demande de délai » while the sous-traitant owes its délai
 *  (not when that délai is asked through an urgency on every undated line: one question, the
 *  urgency's); « Relancer le délai dépassé » while the partner holds the order past its délai (a
 *  new délai is wanted: every working day until it comes, API lib/relance-retard-sst.ts);
 *  « Relancer la demande d'urgence » for each line whose urgency awaits its answer.
 *  §41: red = the chase day has come (the API's dates, the card's own colour). */
function mailsCommande(commande: CommandeDetail, ouvrir: {
  bon: () => void
  /** `articles`: the lines still without a délai, named in the mail. */
  delai: (articles: string) => void
  /** `articles`: the lines whose délai has passed. */
  retard: (articles: string) => void
  urgence: (ligneId: number, article: string) => void
}): MailChoix[] {
  const mails: MailChoix[] = [{ key: 'bon', label: 'Envoyer le bon de commande', icon: FileText, onSelect: ouvrir.bon }]
  const d = new Date()
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  if (commande.phase === 'attente_delai' && !attenteToutePressee(commande)) {
    const relance = (commande.famille === 'tricotage' ? commande.tricotage?.relance : commande.cycle?.relance) ?? null
    const sansDelai = commande.lignes.filter((l) => !l.date_livraison && !l.livree_le).map(articleLigne)
    mails.push({
      key: 'relance_delai', label: 'Relancer la demande de délai', icon: BellRing,
      niveau: relance && relance <= today ? 'rouge' : null,
      onSelect: () => ouvrir.delai([...new Set(sansDelai)].join(', ')),
    })
  }
  const tricotage = commande.famille === 'tricotage'
  if (tricotage ? commande.delai_depasse : commande.cycle?.delaiDepasse) {
    const jour = today.replace(/-/g, '')
    const ouvertes = commande.lignes.filter((l) => !!l.date_livraison && !l.livree_le)
    // A line due today is not late yet: the délai is the partner's whole day.
    const enRetard = ouvertes.filter((l) => l.date_livraison!.replace(/-/g, '').slice(0, 8) < jour)
    mails.push({
      key: 'relance_retard', label: 'Relancer le délai dépassé', icon: BellRing,
      // Chased today: the card is calm (the API's colour), the mail stays offered.
      niveau: (tricotage ? commande.urgence : commande.cycle?.urgence) === 'late' ? 'rouge' : null,
      onSelect: () => ouvrir.retard([...new Set((enRetard.length > 0 ? enRetard : ouvertes).map(articleLigne))].join(', ')),
    })
  }
  const urgentes = lignesUrgentesDe(commande)
  for (const l of urgentes) {
    mails.push({
      key: `relance_urgence_${l.IDligne_commande_sous_traitant}`,
      label: `Relancer la demande d’urgence${urgentes.length > 1 ? ` · ${articleLigne(l)}` : ''}`,
      icon: BellRing,
      niveau: l.urgence?.etat === 'a_relancer' ? 'rouge' : null,
      onSelect: () => ouvrir.urgence(l.IDligne_commande_sous_traitant, articleLigne(l)),
    })
  }
  return mails
}

/** « Attente délai » when the délai is asked through an urgency: the title alone, the urgency's
 *  row below carries the clock. */
function AttenteDelaiPressee({ qui }: { qui: string }) {
  return (
    <div className="flex items-center gap-3">
      <div className="h-10 w-10 flex-shrink-0 rounded-lg flex items-center justify-center bg-zinc-100">
        <Hourglass className="h-5 w-5 text-amber-600" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-base font-semibold leading-snug">Attente délai</p>
        <p className="text-xs text-muted-foreground">Délai attendu de {qui}, demandé en urgence</p>
      </div>
    </div>
  )
}

/** The urgencies awaiting an answer, one row each (UrgenceEnCours): a process beside the knitting or
 *  the dyeing, with its own clock and chase (Vincent 2026-11-16), like the open lots of a dyer's
 *  order; its relance is a mail of the header's mail button (mailsCommande). `seul`: nothing is
 *  drawn above it in the card (no divider). */
function UrgencesEnCours({ commande, seul }: { commande: CommandeDetail; seul?: boolean }) {
  const lignes = lignesUrgentesDe(commande)
  if (lignes.length === 0) return null
  return (
    <div className={cn('space-y-2.5', !seul && 'mt-3 pt-3 border-t border-border/60')}>
      {lignes.map((l) => (
        <UrgenceEnCours
          key={l.IDligne_commande_sous_traitant}
          urgence={l.urgence!}
          article={commande.lignes.length > 1 ? articleLigne(l) : null}
          qui={quiSousTraitant(commande)}
        />
      ))}
    </div>
  )
}

/** Tricotage « Prochaines étapes » (top of the Info tab, Vincent 2026-11-16):
 *  where the order stands INSIDE its status, drawn like the ennoblissement card
 *  (`CycleCard`). The status comes first with what it waits for; then, by status:
 *  the working days since the order while nothing is launched; while it knits,
 *  « Sortie prévue le … », J-N and the dyer's « En traitement » segments — one
 *  per working day from the order to the délai, the days behind us coloured;
 *  the dyers' « Attente délai » block while the knitter owes its délai;
 *  the check to make once TRM has soldé. No kg here (Vincent 2026-11-16): the
 *  line cards carry them. A status is the order's most advanced line, so the
 *  lines are counted by where each one stands.
 *  Colour = the order's own (API urgenceTricotage, the list card's), never
 *  recomputed here; facts from API etapeTricotage, nothing typed. */
function TricotageCard({ commande, etape, isEditing }: { commande: CommandeDetail; etape: EtapeTricotage; isEditing: boolean }) {
  const phase = commande.phase
  const meta = SST_PHASE_META[phase]
  // While it knits: the clock of the dyer's « En traitement » card (Vincent 2026-11-16) —
  // both count the partner's days to its sortie. The status pill keeps its own icon.
  const Icon = phase === 'en_tricotage' ? Clock : meta.icon
  const niveau = commande.urgence === 'late' ? 'rouge' : commande.urgence === 'soon' ? 'ambre' : null
  const date = (iso: string) => formatHfsqlDate(iso.replace(/-/g, ''))
  const jjmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
  const { lignes } = etape
  const nbLignes = lignes.sans_fil + lignes.a_lancer + lignes.en_tricotage + lignes.livrees
  const pl = (n: number, un: string, plusieurs: string) => `${n} ${n > 1 ? plusieurs : un}`
  // « Sortie prévue le », the dyer card's words (Vincent 2026-11-16).
  const delaiTexte = etape.delai ? `Sortie prévue le ${date(etape.delai)}` : 'Délai en attente'
  // Urgencies asked of the knitter and still awaiting an answer: their own rows, below.
  const trm = commande.IDsous_traitant === TRICOTAGE_MALTERRE_ID
  const urgencesEnCours = <UrgencesEnCours commande={commande} />
  const avantTricotage = phase === 'fil_a_affecter' || phase === 'a_lancer'
  const enTricotage = phase === 'en_tricotage'

  const sousTitre =
    phase === 'fil_a_affecter' ? (lignes.sans_fil > 0
      ? `${pl(lignes.sans_fil, 'ligne', 'lignes')} sans fil : TRM ne peut pas créer l’OF`
      : 'Aucune ligne à tricoter : en ajouter une')
    : phase === 'a_lancer' ? 'Fil affecté : OF à créer par Tricotage Malterre'
    : phase === 'trm_soldee' ? 'Tout est tricoté et expédié : vérifier la réception, puis clôturer'
    : phase === 'non_envoye' ? 'Bon de commande à envoyer au tricoteur'
    : delaiTexte

  // The figure: days left to the délai while it knits, days waited before.
  const chiffre = enTricotage
    ? (etape.joursRestants === null ? null : {
      valeur: etape.joursRestants >= 0 ? `J-${etape.joursRestants}` : `+${-etape.joursRestants} j`,
      legende: etape.joursRestants >= 0 ? 'jours ouvrés' : 'de retard',
      teinte: true,
    })
    : (avantTricotage || phase === 'non_envoye') && etape.joursDepuis !== null
      ? { valeur: `${etape.joursDepuis} j`, legende: 'ouvrés depuis la commande', teinte: false }
      : null

  // The knitter's days, as on the dyer's « En traitement »: an alert tints the days behind us.
  const segments = enTricotage ? etape.joursTotal : 0
  // A passed délai has its own bar (RetardBloc): the red lives there, the knitter's days stay sky.
  const jourClass = commande.relance_retard ? 'bg-sky-500' : niveau === 'rouge' ? 'bg-red-500' : niveau === 'ambre' ? 'bg-amber-500' : 'bg-sky-500'

  const stades = [
    lignes.livrees > 0 && { texte: pl(lignes.livrees, 'livrée', 'livrées') },
    lignes.en_tricotage > 0 && { texte: `${lignes.en_tricotage} en tricotage` },
    lignes.a_lancer > 0 && { texte: `${lignes.a_lancer} à lancer` },
    // A line without yarn under « En tricotage » is ours to settle: said plainly.
    lignes.sans_fil > 0 && { texte: `${lignes.sans_fil} sans fil`, fort: enTricotage },
  ].filter((s): s is { texte: string; fort?: boolean } => !!s)
  const montrerLignes = nbLignes >= 2 && (avantTricotage || enTricotage)
  const colore = niveau === 'rouge' ? 'text-red-700 font-medium' : niveau === 'ambre' ? 'text-amber-700 font-medium' : 'text-muted-foreground'
  const cadre = cn(
    'rounded-xl border bg-card shadow-sm p-4 border-l-4',
    niveau === 'rouge' ? 'border-l-red-500' : niveau === 'ambre' ? 'border-l-amber-500' : 'border-l-border',
  )

  // Attente délai: the dyers' block, same gestures. Tricotage Malterre gets no bon de
  // commande: the order itself asks, one working day to answer (Vincent 2026-11-16).
  if (phase === 'attente_delai' && etape.question) {
    return (
      <div className={cadre}>
        {attenteToutePressee(commande) ? (
          <AttenteDelaiPressee qui={quiSousTraitant(commande)} />
        ) : (
          <AttenteDelaiBloc
            commandeId={commande.IDcommande_sous_traitant} delai={etape.question} niveau={niveau} relance={etape.relance}
            qui={trm ? 'Tricotage Malterre' : 'le tricoteur'} deQui={trm ? 'de Tricotage Malterre' : 'du tricoteur'} disabled={isEditing}
          />
        )}
        {urgencesEnCours}
      </div>
    )
  }

  return (
    <div className={cadre}>
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 flex-shrink-0 rounded-lg flex items-center justify-center bg-zinc-100">
          <Icon className={cn('h-5 w-5', enTricotage ? 'text-primary' : phase === 'trm_soldee' ? 'text-teal-600' : 'text-amber-600')} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold leading-snug">{meta.label}</p>
          <p className="text-xs text-muted-foreground">{sousTitre}</p>
        </div>
        {chiffre && (
          <div className="flex-shrink-0 text-right">
            <p className={cn(
              'text-2xl font-bold tabular-nums leading-none',
              chiffre.teinte && niveau === 'rouge' ? 'text-red-600' : chiffre.teinte && niveau === 'ambre' ? 'text-amber-600' : 'text-foreground',
            )}>
              {chiffre.valeur}
            </p>
            <p className="text-[11px] text-muted-foreground mt-0.5">{chiffre.legende}</p>
          </div>
        )}
      </div>
      {segments > 0 && (
        <div className="mt-3">
          <div className={cn('flex', segments > 40 ? 'gap-px' : 'gap-0.5')}>
            {Array.from({ length: segments }, (_, i) => (
              <div
                key={i}
                title={i < etape.joursEcoules ? 'Chez le tricoteur' : 'À venir'}
                className={cn('h-2 flex-1 rounded-full', i < etape.joursEcoules ? jourClass : 'bg-zinc-200')}
              />
            ))}
          </div>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
            <span className="inline-flex items-center gap-1">
              <span className={cn('h-1.5 w-1.5 rounded-full', jourClass)} />Tricoteur {etape.joursEcoules} j
            </span>
          </p>
        </div>
      )}
      {(avantTricotage || montrerLignes || (enTricotage && etape.autres.length > 0)) && (
        <div className={cn('space-y-0.5 text-xs', segments > 0 ? 'mt-1.5' : 'mt-3')}>
          {/* Nothing launched yet: the délai is what colours the card. */}
          {avantTricotage && <p className={etape.delai ? colore : 'text-muted-foreground'}>{delaiTexte}</p>}
          {montrerLignes && (
            <p className="text-muted-foreground">
              {nbLignes} lignes :{' '}
              {stades.map((s, i) => (
                <span key={s.texte} className={cn(s.fort && 'font-medium text-foreground')}>{i > 0 && <span className="font-normal text-muted-foreground"> · </span>}{s.texte}</span>
              ))}
            </p>
          )}
          {enTricotage && etape.autres.length > 0 && (
            <p className="text-muted-foreground">
              + {etape.autres.length} {etape.autres.length > 1 ? 'autres sorties' : 'autre sortie'} au {etape.autres.map(jjmm).join(', ')}
            </p>
          )}
        </div>
      )}
      {enTricotage && commande.relance_retard && <RetardBloc retard={commande.relance_retard} />}
      {/* Beside the knitting: the urgency asked, on its own clock. */}
      {urgencesEnCours}
    </div>
  )
}

// ── Journal tab ─────────────────────────────────────────
// lib/journal-commande-sst.ts: the order's gestures + every lot's journal.

/** « Prochaines étapes »: where the order stands inside its status and what is
 *  awaited next — the dyer's cycle card, or the knitter's. On top of the Info tab.
 *  Nothing on an order with nothing left to follow. */
function ProchainesEtapes({ commande, isEditing }: { commande: CommandeDetail; isEditing: boolean }) {
  const cycle = commande.cycle && (commande.phase === 'attente_delai' || !!commande.cycle.traitement || commande.cycle.lots.length > 0
    || lignesUrgentesDe(commande).length > 0)
    ? commande.cycle : null
  // Tricotage: its own card (nothing left to do once terminée).
  const tricotage = commande.famille === 'tricotage' && commande.phase !== 'terminee' ? commande.tricotage ?? null : null
  if (!cycle && !tricotage) return null
  return (
    <section className="space-y-1.5">
      <h3 className="text-[10px] font-semibold uppercase tracking-wide text-primary/70 px-0.5">Prochaines étapes</h3>
      {cycle && <CycleCard commande={commande} cycle={cycle} isEditing={isEditing} />}
      {tricotage && <TricotageCard commande={commande} etape={tricotage} isEditing={isEditing} />}
    </section>
  )
}

function JournalTab({ commande }: { commande: CommandeDetail }) {
  const commandeId = commande.IDcommande_sous_traitant
  const { data, isLoading, error } = useQuery({
    queryKey: ['commande-sst-journal', commandeId],
    queryFn: () => apiFetch<{ entrees: EntreeJournal[] }>(`/commandes-sous-traitant/${commandeId}/journal`),
    // Suivi lots and the reception write it from other screens.
    staleTime: 0,
    refetchOnMount: 'always',
  })
  return <JournalListe entrees={data?.entrees ?? []} isLoading={isLoading} error={error} />
}

function DocsTab({ commande, isEditing }: { commande: CommandeDetail; isEditing: boolean }) {
  const queryClient = useQueryClient()
  const commandeId = commande.IDcommande_sous_traitant
  const docsQueryKey = ['commande-sst-docs', commandeId] as const

  const { data, isLoading, error } = useQuery<GedDocument[]>({
    queryKey: docsQueryKey,
    queryFn: () => apiFetch(`/commandes-sous-traitant/${commandeId}/documents`),
  })

  const [viewDoc, setViewDoc] = useState<GedDocument | null>(null)
  const [editingDoc, setEditingDoc] = useState<GedDocument | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [deleteDocConfirm, setDeleteDocConfirm] = useState<GedDocument | null>(null)

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: docsQueryKey })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, commandeId])

  const deleteMut = useMutation({
    mutationFn: (idged: number) =>
      apiFetch(`/commandes-sous-traitant/${commandeId}/documents/${idged}`, { method: 'DELETE' }),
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
            Bons de retour ennoblisseur, soumissions, factures et autres documents apparaîtront ici.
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
                  {isEditing && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-destructive hover:text-destructive opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                      onClick={(e) => { e.stopPropagation(); setDeleteDocConfirm(doc) }}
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

      <DocViewDialog commandeId={commandeId} doc={viewDoc} onClose={() => setViewDoc(null)} />
      <DocCreateEditDialog
        open={createOpen || editingDoc !== null}
        commandeId={commandeId}
        doc={editingDoc}
        onClose={() => { setCreateOpen(false); setEditingDoc(null) }}
        onSuccess={() => { setCreateOpen(false); setEditingDoc(null); invalidate() }}
      />

      <ConfirmDialog
        open={deleteDocConfirm !== null}
        title="Supprimer le document"
        description={deleteDocConfirm ? `« ${deleteDocConfirm.nom?.trim() || `Document #${deleteDocConfirm.IDged}`} » sera supprimé définitivement.` : undefined}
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

function DocCreateEditDialog({
  open, commandeId, doc, onClose, onSuccess,
}: {
  open: boolean
  commandeId: number
  doc: GedDocument | null
  onClose: () => void
  onSuccess: () => void
}) {
  const isNew = doc === null
  const [nom, setNom] = useState('')
  const [idTypeDoc, setIdTypeDoc] = useState<number>(0)
  const [commentaire, setCommentaire] = useState('')
  const [newFile, setNewFile] = useState<File | null>(null)
  const [newFileUrl, setNewFileUrl] = useState<string | null>(null)
  const [removeFichier, setRemoveFichier] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { data: typeDocs } = useQuery<TypeDoc[]>({
    queryKey: ['commande-sst-types-doc'],
    queryFn: () => apiFetch('/commandes-sous-traitant/lookups/type-doc'),
    enabled: open,
  })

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
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, doc?.IDged])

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

      const url = isNew
        ? `${API_URL}/commandes-sous-traitant/${commandeId}/documents`
        : `${API_URL}/commandes-sous-traitant/${commandeId}/documents/${doc!.IDged}`
      const method = isNew ? 'POST' : 'PUT'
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

  const previewUrl = newFileUrl
    ? newFileUrl
    : !isNew && !removeFichier && doc
      ? `${API_URL}/commandes-sous-traitant/${commandeId}/documents/${doc.IDged}/fichier#view=FitH`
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
            {!!error && (
              <div className="flex items-start gap-1.5 text-xs text-destructive">
                <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
                <span className="break-all">{error}</span>
              </div>
            )}
          </div>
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
                  /* No `accept` filter — documents can be any file type; lets the
                   * Windows picker show all files by default. */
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
    fetch(`${API_URL}/commandes-sous-traitant/${commandeId}/documents/${doc.IDged}/fichier`, {
      method: 'HEAD',
      credentials: 'include',
    })
      .then((r) => setFichierOk(r.ok))
      .catch(() => setFichierOk(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.IDged, commandeId])

  if (!doc) return null

  return (
    <Dialog open={!!doc} onOpenChange={() => onClose()}>
      {fichierOk ? (
        <div className="relative z-50 w-[60vw] max-w-3xl h-[95vh]" onClick={(e) => e.stopPropagation()}>
          <iframe
            src={`${API_URL}/commandes-sous-traitant/${commandeId}/documents/${doc.IDged}/fichier#view=FitH`}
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

// ── Create Dialog (the menu's sous-traitant type) ──────

function CreateCommandeDialog({
  famille, open, onClose, onCreated,
}: {
  famille: SstFamille
  open: boolean
  onClose: () => void
  onCreated: (newId: number) => void
}) {
  // The menu decides the type: Ennoblissement creates for dyers, Tricotage for
  // knitters; an order of the other type would land in the other menu.
  const typeSst = famille === 'tricotage' ? TYPE_TRICOTEUR : TYPE_ENNOBLISSEUR
  const [sousTraitantId, setSousTraitantId] = useState<number>(0)
  const [dateCommande, setDateCommande] = useState<string>(() => new Date().toISOString().slice(0, 10))
  const [adresseStId, setAdresseStId] = useState<number>(0)
  const [adresseLivId, setAdresseLivId] = useState<number>(0)
  const [commentaire, setCommentaire] = useState('')

  // Sous-traitants list filtered by the picked type.
  const { data: sousTraitants } = useQuery<SousTraitantLite[]>({
    queryKey: ['create-cmd-sst-sous-traitants', typeSst],
    queryFn: () => apiFetch(`/commandes-sous-traitant/lookups/sous-traitants?type=${typeSst.toLowerCase()}`),
    enabled: open && !!typeSst,
  })
  const { data: adresses } = useQuery<AdresseLookup[]>({
    queryKey: ['create-cmd-sst-adresses', sousTraitantId],
    queryFn: () => apiFetch(`/commandes-sous-traitant/lookups/adresses?sous_traitant=${sousTraitantId}`),
    enabled: open && sousTraitantId > 0,
  })

  useEffect(() => {
    if (!adresses) return
    const defaultSt = adresses.find((a) => a.est_defaut) ?? adresses[0]
    const defaultLiv = adresses.find((a) => a.est_defaut_livraison) ?? adresses.find((a) => a.est_defaut) ?? adresses[0]
    setAdresseStId(defaultSt?.IDadresse ?? 0)
    setAdresseLivId(defaultLiv?.IDadresse ?? 0)
  }, [adresses])

  useEffect(() => {
    if (!open) {
      setSousTraitantId(0)
      setDateCommande(new Date().toISOString().slice(0, 10))
      setAdresseStId(0)
      setAdresseLivId(0)
      setCommentaire('')
    }
  }, [open])

  const createMut = useMutation({
    mutationFn: () => apiFetch('/commandes-sous-traitant', {
      method: 'POST',
      body: JSON.stringify({
        IDsous_traitant: sousTraitantId,
        date_commande: inputDateToHfsql(dateCommande),
        IDadresse_sous_traitant: adresseStId || 0,
        IDadresse_livraison: adresseLivId || 0,
        commentaire,
      }),
    }),
    onSuccess: (data: { IDcommande_sous_traitant: number }) => onCreated(data.IDcommande_sous_traitant),
  })

  const canSave = sousTraitantId > 0 && dateCommande.length > 0

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-md" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShoppingCart className="h-5 w-5 text-accent" />
            {famille === 'tricotage' ? 'Nouvelle commande de tricotage' : 'Nouvelle commande d’ennoblissement'}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">{famille === 'tricotage' ? 'Tricoteur' : 'Ennoblisseur'}</label>
            <PopoverSelect
              options={(sousTraitants ?? []).map((s) => ({
                id: s.IDsous_traitant,
                primary: s.nom ?? `#${s.IDsous_traitant}`,
              }))}
              value={sousTraitantId}
              onChange={setSousTraitantId}
              disabled={!typeSst}
              emptyLabel="— Choisir —"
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
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Adresse sous-traitant</label>
            <PopoverSelect
              options={(adresses ?? []).map(adresseOption)}
              value={adresseStId}
              onChange={setAdresseStId}
              disabled={!adresses?.length}
              // Once the sous-traitant has at least one address, force the
              // user to pick one — no "—" escape hatch.
              hideEmpty={(adresses?.length ?? 0) > 0}
              emptyLabel="—"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Adresse livraison</label>
            <PopoverSelect
              options={(adresses ?? []).map(adresseOption)}
              value={adresseLivId}
              onChange={setAdresseLivId}
              disabled={!adresses?.length}
              hideEmpty={(adresses?.length ?? 0) > 0}
              emptyLabel="—"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Commentaire</label>
            <textarea
              value={commentaire}
              onChange={(e) => setCommentaire(e.target.value)}
              rows={3}
              className="w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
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
  label, value, onChange, type = 'text', autoFocus, disabled, helper, inputRef, onEnter,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  type?: string
  autoFocus?: boolean
  /** When true the input becomes read-only and styled muted. Used by
   *  fields whose value is computed by the server (e.g. ennoblisseur prix
   *  driven by `recalcLignePrix`). */
  disabled?: boolean
  /** Optional secondary text rendered under a disabled input to explain
   *  why the field is locked. */
  helper?: string
  /** Optional ref to the underlying input element. Used by callers that
   *  need programmatic focus (e.g. BatchReceptionDialog's Suivant button
   *  jumps focus straight into the metrage field). */
  inputRef?: React.Ref<HTMLInputElement>
  /** Enter in the field (the réception's métrage: next roll). */
  onEnter?: () => void
}) {
  return (
    <div className="space-y-1">
      <label className="text-xs font-medium text-muted-foreground">{label}</label>
      <input
        ref={inputRef}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoFocus={autoFocus}
        onKeyDown={onEnter ? (e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter() } } : undefined}
        autoComplete="off"
        data-form-type="other"
        data-lpignore="true"
        disabled={disabled}
        className={cn(inputClass, disabled && 'bg-muted text-muted-foreground cursor-not-allowed')}
      />
      {disabled && helper && (
        <p className="text-[10px] text-muted-foreground italic">{helper}</p>
      )}
    </div>
  )
}

/** The server's French `message` from a failed mutation (`apiFetch` carries
 *  the JSON body as `err.body`), or a generic line when there is none. */
function mutationMessage(err: unknown): string | null {
  if (!err) return null
  const body = (err && typeof err === 'object' && 'body' in err) ? (err as { body?: { message?: string } }).body : null
  return body?.message ?? "L'enregistrement a échoué (erreur serveur)."
}

/** The line form, add or edit: a §18.A dialog like the client order's line dialog. */
function LigneSstDialog({
  open, titre, sousTitre, large, children, onSave, onCancel, isSaving, saveBlockedReason, error,
}: {
  open: boolean
  titre: string
  /** « REF - coloris » of the line being edited */
  sousTitre?: string
  /** wider: the yarn lots picker of a new Tricotage Malterre line */
  large?: boolean
  children: React.ReactNode
  onSave: () => void
  onCancel: () => void
  isSaving: boolean
  /** When set, Enregistrer is disabled and this explains why (its title). */
  saveBlockedReason?: string | null
  /** Server refusal to show above the buttons. */
  error?: string | null
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !isSaving) onCancel() }}>
      <DialogContent className={cn(large ? 'max-w-2xl' : 'max-w-lg', 'max-h-[90dvh] overflow-y-auto')} onClose={onCancel}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Layers className="h-5 w-5 text-accent" />
            {titre}
          </DialogTitle>
          {sousTitre && <p className="text-xs text-muted-foreground pl-7">{sousTitre}</p>}
        </DialogHeader>
        <div className="mt-4 space-y-3">
          {children}
          {error && (
            <div className="flex items-start gap-1.5 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onCancel} disabled={isSaving}>Annuler</Button>
          <Button onClick={onSave} disabled={isSaving || !!saveBlockedReason} title={saveBlockedReason ?? undefined}>
            {isSaving ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
